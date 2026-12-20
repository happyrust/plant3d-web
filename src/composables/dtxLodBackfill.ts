import { BufferAttribute, BufferGeometry } from 'three';

import type { DTXLayer } from '@/utils/three/dtx';

import { getModelSource } from '@/model-source';
import { parseMeshGeometryResult } from '@/utils/parseMeshGeometry';

// gen-model ADR-096，当前策略 v1。副本仅用于显示。
export const DTX_LOD1_MIN_SOURCE_TRIANGLES = 256;
const CONCURRENCY = 6;
const IDLE_MS = 300;
const MISS_MS = 300_000;
const COOLDOWN_MS = 30_000;
const MAX_RETRIES = 2;

export type DtxLod1BackfillStats = {
  candidates: number;
  installed: number;
  missing: number;
  fetchMs: number;
  recompileMs: number;
};

type Config = {
  enabled: boolean;
  supported?: boolean;
  project?: string;
  onApplied?: (layer: DTXLayer, stats: DtxLod1BackfillStats) => void;
};

type Result = BufferGeometry | 'absent' | 'original' | 'retry' | 'invalid' | 'cancelled';
type Original = { bytes: number; indexCount: number };
type Pending = {
  abort: AbortController;
  users: Set<DTXLayer>;
  promise: Promise<Result>;
};
type Batch = {
  timer?: ReturnType<typeof setTimeout>;
  wake?: ReturnType<typeof setTimeout>;
  due?: number;
  running: boolean;
  again: boolean;
  unsubscribe: () => void;
};

async function readCopy(url: string, original: Original | undefined, abort: AbortController): Promise<Result> {
  const timer = setTimeout(() => abort.abort(), 8000);
  try {
    const response = await fetch(url, { signal: abort.signal });
    if (!response.ok) {
      if (response.status === 404) return 'absent';
      return response.status >= 500 || response.status === 408 || response.status === 429 ? 'retry' : 'invalid';
    }
    const bytes = Number(response.headers?.get?.('content-length') ?? NaN);
    if (original && bytes >= original.bytes) {
      abort.abort();
      return bytes === original.bytes ? 'original' : 'invalid';
    }
    const buffer = await response.arrayBuffer();
    const parsed = parseMeshGeometryResult(buffer, url);
    if (!parsed.ok || !parsed.data.indices.length) return 'invalid';
    const { positions, indices, normals } = parsed.data;
    if (!positions.every(Number.isFinite) || (normals && !normals.every(Number.isFinite))) return 'invalid';
    if (original && indices.length >= original.indexCount) {
      return original.bytes === buffer.byteLength ? 'original' : 'invalid';
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    if (normals?.length) geometry.setAttribute('normal', new BufferAttribute(normals, 3));
    geometry.setIndex(new BufferAttribute(indices, 1));
    return geometry;
  } catch {
    return 'retry';
  } finally {
    clearTimeout(timer);
  }
}

/** 同一个来源跨图层共用请求额度，某个图层退出时只撤销它独占的请求。 */
class LodSource {
  readonly originals = new Map<string, Original>();
  readonly ready = new Map<string, BufferGeometry>();
  readonly pending = new Map<string, Pending>();
  readonly misses = new Map<string, number>();
  readonly retries = new Map<string, { times: number; after: number }>();
  readonly layers = new Map<DTXLayer, Batch>();
  private readonly waiting: (() => void)[] = [];
  private inUse = 0;
  private supported = false;
  private absent = 0;
  private original = 0;
  pausedUntil = 0;
  reverseProbe = false;

  constructor(readonly id: string) {}

  private async fetch(key: string, url: string, entry: Pending): Promise<Result> {
    if (this.inUse >= CONCURRENCY) await new Promise<void>(resolve => this.waiting.push(resolve));
    else this.inUse++;
    try {
      if (this.pending.get(key) !== entry || this.pausedUntil > Date.now()) return 'cancelled';
      const result = await readCopy(url, this.originals.get(key), entry.abort);
      if (this.pending.get(key) !== entry) return 'cancelled';
      const now = Date.now();
      if (result instanceof BufferGeometry) {
        this.supported = true;
        this.reverseProbe = false;
        this.ready.set(key, result);
        this.retries.delete(key);
        this.absent = this.original = this.pausedUntil = 0;
      } else if (result !== 'cancelled') {
        this.absent = result === 'absent' ? this.absent + 1 : 0;
        this.original = result === 'original' ? this.original + 1 : 0;
        if (result === 'retry') {
          const times = (this.retries.get(key)?.times ?? 0) + 1;
          this.retries.set(key, { times, after: now + (times > MAX_RETRIES ? MISS_MS : 1000 * 2 ** (times - 1)) });
        } else {
          this.misses.set(key, now + MISS_MS);
          this.retries.delete(key);
        }
        if (!this.pausedUntil && ((!this.supported && this.absent >= 6) || this.original >= 4)) {
          this.pausedUntil = now + COOLDOWN_MS;
          console.info('[dtx][lod1] 尚未发现可用副本，30 秒后换键试探');
        }
      }
      return result;
    } finally {
      if (this.pending.get(key) === entry) this.pending.delete(key);
      const next = this.waiting.shift();
      if (next) next();
      else this.inUse--;
    }
  }

  request(layer: DTXLayer, key: string, url: string): Promise<Result> {
    const cached = this.ready.get(key);
    if (cached) return Promise.resolve(cached);
    let entry = this.pending.get(key);
    if (!entry) {
      entry = { users: new Set(), abort: new AbortController(), promise: Promise.resolve('cancelled') };
      this.pending.set(key, entry);
      entry.promise = this.fetch(key, url, entry);
    }
    entry.users.add(layer);
    return entry.promise;
  }

  private withdraw(layer: DTXLayer, key: string): void {
    const entry = this.pending.get(key);
    if (entry && entry.users.delete(layer) && !entry.users.size) {
      this.pending.delete(key);
      entry.abort.abort();
    }
  }

  release(layer: DTXLayer): void {
    const batch = this.layers.get(layer);
    if (!batch) return;
    clearTimeout(batch.timer);
    clearTimeout(batch.wake);
    batch.unsubscribe();
    this.layers.delete(layer);
    deferred.delete(layer);
    for (const key of this.pending.keys()) this.withdraw(layer, key);
  }

  batch(layer: DTXLayer): Batch {
    let batch = this.layers.get(layer);
    if (!batch) {
      const unsubscribe = layer.onLodInvalidated(key => {
        if (key === undefined) this.release(layer);
        else {
          this.withdraw(layer, key);
          this.ready.delete(key);
          this.retries.delete(key);
          this.misses.delete(key);
        }
      });
      batch = { running: false, again: false, unsubscribe };
      this.layers.set(layer, batch);
    }
    return batch;
  }

  resume(): void {
    if (this.pausedUntil && this.pausedUntil <= Date.now()) {
      this.reverseProbe = !this.reverseProbe;
      this.pausedUntil = this.absent = this.original = 0;
    }
  }

  wake(layer: DTXLayer, at: number): void {
    const batch = this.layers.get(layer);
    if (!batch || (batch.due && batch.due <= at)) return;
    clearTimeout(batch.wake);
    batch.due = at;
    batch.wake = setTimeout(() => {
      batch.due = undefined;
      scheduleLod1Backfill(layer);
    }, Math.max(0, at - Date.now()));
  }
}

let config: Config = { enabled: false };
let source: LodSource | undefined;
let holds = 0;
const deferred = new Set<DTXLayer>();

function enabled(): boolean {
  return config.enabled && config.supported !== false;
}

export function resetDtxLod1(): void {
  if (source) for (const layer of source.layers.keys()) source.release(layer);
  source = undefined;
  deferred.clear();
}

function currentSource(): LodSource | undefined {
  const meshes = getModelSource().meshes;
  if (!meshes.lod1MeshUrl) return;
  let id: string;
  try {
    id = JSON.stringify([config.project, meshes.lod1MeshUrl('0'), 'lod1-v1']);
  } catch {
    return;
  }
  if (source?.id !== id) {
    resetDtxLod1();
    source = new LodSource(id);
  }
  return source;
}

export function noteDtxOriginal(key: string, bytes: number, indexCount: number): void {
  currentSource()?.originals.set(key, { bytes, indexCount });
}

export function configureDtxLod1Backfill(next: Config): void {
  const reset = config.project !== next.project || (enabled() && (!next.enabled || next.supported === false));
  if (reset) resetDtxLod1();
  config = { ...next };
}

export async function backfillDtxLod1Geometries(layer: DTXLayer): Promise<DtxLod1BackfillStats | null> {
  if (!enabled() || !layer.canUseLod1()) return null;
  const urlOf = getModelSource().meshes.lod1MeshUrl;
  const session = currentSource();
  if (!session || !urlOf) return null;
  session.resume();
  if (session.pausedUntil) {
    session.batch(layer);
    session.wake(layer, session.pausedUntil);
    return null;
  }
  const now = Date.now();
  const candidates = layer.listLod1Candidates(DTX_LOD1_MIN_SOURCE_TRIANGLES);
  const batch = session.batch(layer);
  const queue = candidates
    .filter(key => {
      if ((session.misses.get(key) ?? 0) > now) return false;
      const retry = session.retries.get(key);
      if (retry && retry.after > now) {
        if (retry.times <= MAX_RETRIES) session.wake(layer, retry.after);
        return false;
      }
      if (retry && retry.times > MAX_RETRIES) session.retries.delete(key);
      session.misses.delete(key);
      return true;
    }).map(key => ({ key, handle: layer.lodOriginal(key) }));
  if (!queue.length) return null;
  // 同一批模型的键通常按库相邻。冷却后从另一端试探，不重复已知缺失的键。
  if (session.reverseProbe) queue.unshift(queue.pop()!);
  const live = () => source === session && session.layers.get(layer) === batch && enabled() && layer.canUseLod1();
  const start = performance.now();
  const fetched = new Map<string, { geometry: BufferGeometry; handle: object | undefined }>();
  let missing = 0;
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    while (live() && cursor < queue.length && !session.pausedUntil) {
      const { key, handle } = queue[cursor++]!;
      if (layer.lodOriginal(key) !== handle) continue;
      let url: string;
      try { url = urlOf(key); } catch { missing++; continue; }
      const result = await session.request(layer, key, url);
      if (!live() || layer.lodOriginal(key) !== handle) continue;
      if (result instanceof BufferGeometry) fetched.set(key, { geometry: result, handle });
      else if (result !== 'cancelled') {
        missing++;
        const retry = session.retries.get(key);
        if (retry && retry.times <= MAX_RETRIES) session.wake(layer, retry.after);
      }
    }
  }));
  if (!live() || currentSource() !== session) return null;
  if (session.pausedUntil) {
    if (cursor < queue.length || candidates.some(key => !session.misses.has(key))) {
      session.wake(layer, session.pausedUntil);
    }
  } else {
    // 不同键的失败时间可能交错，最早一次重试后仍需保留较晚的唤醒。
    for (const key of candidates) {
      const retry = session.retries.get(key);
      if (retry && retry.times <= MAX_RETRIES) session.wake(layer, retry.after);
    }
  }
  const fetchMs = performance.now() - start;
  let installed = 0;
  for (const [key, { geometry, handle }] of fetched) {
    if (layer.lodOriginal(key) === handle && layer.addLod1Geometry(key, geometry)) installed++;
  }
  const compile = performance.now();
  if (installed) layer.recompile();
  const stats = { candidates: queue.length, installed, missing, fetchMs, recompileMs: installed ? performance.now() - compile : 0 };
  if (installed) config.onApplied?.(layer, stats);
  return stats;
}

export function holdDtxLod1Backfill(): () => void {
  holds++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--holds > 0) return;
    for (const layer of deferred) scheduleLod1Backfill(layer);
    deferred.clear();
  };
}

export function scheduleLod1Backfill(layer: DTXLayer): void {
  if (!enabled() || !layer.canUseLod1()) return;
  const session = currentSource();
  if (!session) return;
  const state = session.batch(layer);
  if (holds > 0) { deferred.add(layer); return; }
  if (state.running) { state.again = true; return; }
  clearTimeout(state.timer);
  state.timer = setTimeout(() => {
    state.timer = undefined;
    if (holds > 0) { deferred.add(layer); return; }
    state.running = true;
    backfillDtxLod1Geometries(layer)
      .catch(error => console.warn('[dtx][lod1] 继续使用原网格', error))
      .finally(() => {
        state.running = false;
        if (state.again && session.layers.get(layer) === state) {
          state.again = false;
          scheduleLod1Backfill(layer);
        }
      });
  }, IDLE_MS);
}
