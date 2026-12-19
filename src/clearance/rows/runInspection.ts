import { unavailable } from './inspection';

import type { Findings, Inspection, Scope } from './inspection';
import type { SpatialCenterlineResponse } from '@/api/genModelV1Api';

export type Settings = Pick<Inspection, 'minCommon' | 'maxAdjacent'>;
export type ReadLine = (id: string, options: { signal: AbortSignal }) => Promise<SpatialCenterlineResponse>;
export type Solve = (job: Inspection, signal: AbortSignal) => Promise<Findings>;

export function workerSolve(job: Inspection, signal: AbortSignal) {
  return new Promise<Findings>((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL('./inspect.worker.ts', import.meta.url), { type: 'module' });
    function end() {
      worker.terminate();
      signal.removeEventListener('abort', cancel);
    }
    function cancel() { end(); reject(signal.reason); }
    signal.addEventListener('abort', cancel, { once: true });
    worker.onmessage = ({ data }) => {
      end();
      if (data.error) reject(new Error(data.error));
      else resolve(data.findings);
    };
    worker.onerror = event => { end(); reject(new Error(event.message || '排管计算线程未能启动')); };
    try { worker.postMessage(job); } catch (error) { end(); reject(error); }
  });
}

export function inspectionRunner(read: ReadLine, solve: Solve = workerSolve) {
  let current: AbortController | undefined;
  const cache = new Map<string, SpatialCenterlineResponse>();
  function cancel() {
    current?.abort();
    current = undefined;
  }
  function invalidate() { cancel(); cache.clear(); }
  async function run(scope: Scope, settings: Settings, progress: (count: number) => void) {
    cancel();
    current = new AbortController();
    const signal = current.signal;
    const job: Inspection = { kind: scope.kind, holes: [...scope.holes], lines: [], ...settings };
    const versions: Record<string, number | null> = {};
    let cursor = 0;
    let done = 0;
    async function fetchNext() {
      while (cursor < scope.branches.length) {
        signal.throwIfAborted();
        const branch = scope.branches[cursor++]!;
        const ref = branch.refno;
        try {
          const line = cache.get(ref) ?? await read(ref, { signal });
          signal.throwIfAborted();
          const session = line.source_version?.sesno ?? null;
          if (session !== null && Number.isSafeInteger(session) && line.segments?.length
              && line.refno.replace(/\//g, '_') === ref) cache.set(ref, line);
          versions[ref] = session;
          job.lines.push({ branch, line });
        } catch {
          signal.throwIfAborted();
          job.holes.push(...unavailable(branch, '中心线读取失败，请重试'));
        }
        progress(++done);
      }
    }
    try {
      await Promise.all([fetchNext(), fetchNext()]);
      signal.throwIfAborted();
      job.lines.sort((a, b) => a.branch.refno.localeCompare(b.branch.refno));
      const findings = await solve(job, signal);
      signal.throwIfAborted();
      return { ...findings, versions };
    } finally {
      if (current?.signal === signal) current = undefined;
    }
  }
  return { run, cancel, invalidate };
}
