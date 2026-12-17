import { readFileSync } from 'node:fs';

import { afterEach, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import { createSpatialComputeStore } from './useSpatialCompute';

import type { BranNearestClearanceResponse } from '@/api/genModelSpatialApi';
import type { SurfaceClearanceResponse } from '@/api/genModelV1Api';

const archive = 'docs/verification/2026-12-03-clearance-auto-measure/raw/exp-ab';
type Sample = {
  nearest_clearance_default: BranNearestClearanceResponse;
  nearest_clearance_max100: BranNearestClearanceResponse;
  pairs: { targetRefno: string; intersectsExact: boolean; raw_surface_clearance: SurfaceClearanceResponse }[];
};

const stores: ReturnType<typeof createSpatialComputeStore>[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.dispose();
  vi.unstubAllGlobals();
});

async function setup(source: string) {
  const sample: Sample = JSON.parse(readFileSync(`${archive}/${source}.json`, 'utf8'));
  const targets = new Map(sample.pairs.map(pair => [pair.targetRefno, pair.raw_surface_clearance]));
  const calls: string[] = [];
  const limits: number[] = [];
  const send = vi.fn(async (input: string) => {
    const url = new URL(input, 'https://example.invalid');
    if (url.pathname.endsWith('/nearest-clearance')) {
      const limit = Number(url.searchParams.get('max_per_group'));
      limits.push(limit);
      return Response.json(limit === 100 ? sample.nearest_clearance_max100 : sample.nearest_clearance_default);
    }
    const target = url.searchParams.get('target_refno')!.replace('/', '_');
    calls.push(target);
    return Response.json(targets.get(target));
  });
  vi.stubGlobal('fetch', send);
  const store = createSpatialComputeStore({ selection: { selectedRefno: ref(null) } });
  stores.push(store);
  const state = store.currentScenarioState.value;
  state.suppoRefno = source;
  await store.submitScenario();
  expect(state.error).toBe('');
  return { store, state, sample, calls, limits, send };
}

it.each([
  ['24381_144872', 18, 2, 41, 9],
  ['24381_145018', 12, 4, 22, 6],
] as const)('扩展 %s 的零值并列项，保留手工标注且不重复精算', async (source, initial, known, expanded, total) => {
  const { store, state, sample, calls, limits } = await setup(source);
  store.toggleBranCandidateDrawn(state.drawnCandidateKeys[0]!);
  const drawn = [...state.drawnCandidateKeys];
  const hits = () => state.resultRows.filter(row => row.confirmedIntersection).map(row => row.refno).sort();
  await store.refineAllListedCandidates();
  expect(calls).toHaveLength(initial);
  expect(hits()).toHaveLength(known);
  await store.expandAndRefine();
  expect(state.error).toBe('');
  expect(limits).toEqual([3, 100]);
  expect(calls).toHaveLength(expanded);
  expect(new Set(calls).size).toBe(expanded);
  expect(state.drawnCandidateKeys).toEqual(drawn);
  expect(hits()).toHaveLength(total);
  expect(hits()).toEqual(sample.pairs.filter(pair => pair.intersectsExact).map(pair => pair.targetRefno).sort());
  expect(state.limitedGroups).toEqual(source === '24381_144872' ? ['PANE'] : []);
  await store.expandAndRefine();
  expect(calls).toHaveLength(expanded);
});

it.each(['取消', '清空', '修改条件', '版本变更'])('%s后不合并扩展结果', async action => {
  const { store, state, sample, calls, send } = await setup('24381_145018');
  let resolve!: (value: Response) => void;
  send.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const task = store.expandAndRefine();
  if (action === '取消') store.cancelRefineAllDrawn();
  if (action === '清空') store.resetScenario();
  if (action === '修改条件') state.structureCategory = 'slab';
  if (action === '版本变更') sample.nearest_clearance_max100.model_version = { dbnum: 7997, sesno: 99999 };
  resolve(Response.json(sample.nearest_clearance_max100));
  await task;
  expect(state.resultRows).toHaveLength(action === '清空' ? 0 : 12);
  expect(calls).toHaveLength(0);
  expect(store.expanding.value).toBe(false);
});

it('只重试失败项，保留未勾选的类型', async () => {
  const { store, state, sample, send, calls } = await setup('24381_145018');
  store.toggleBranNounFacet('WALL');
  sample.nearest_clearance_max100.truncated_candidates = true;
  send.mockResolvedValueOnce(Response.json(sample.nearest_clearance_max100)).mockRejectedValueOnce(new Error('offline'));
  await store.expandAndRefine();
  expect(state.coverageUnknown).toBe(true);
  expect(state.failedKeys).toHaveLength(1);
  const count = calls.length;
  await store.refineAllListedCandidates();
  expect(state.failedKeys).toHaveLength(0);
  expect(calls).toHaveLength(count + 1);
  expect(state.resultRows.every(row => row.noun !== 'WALL')).toBe(true);
});

it('已有精算失败后撤下确认状态，重试后恢复', async () => {
  const { store, state, send } = await setup('24381_145018');
  await store.refineAllListedCandidates();
  const hit = state.resultRows.find(row => row.confirmedIntersection)!;
  const key = hit.candidateKey!;
  send.mockRejectedValueOnce(new Error('offline'));
  await store.refineBranCandidate(key);
  expect(state.failedKeys).toEqual([key]);
  expect(state.candidateProvenance[key]?.status).toBe('stale');
  expect(state.resultRows.some(row => row.candidateKey === key && row.confirmedIntersection)).toBe(false);
  await store.refineAllListedCandidates();
  expect(state.failedKeys).toEqual([]);
  expect(state.candidateProvenance[key]?.status).toBe('current');
});

it('切换到同一编号的新查询后，旧的扩展回包不合并', async () => {
  const { store, state, sample, calls, send } = await setup('24381_145018');
  let resolve!: (value: Response) => void;
  send.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const task = store.expandAndRefine();
  await store.submitScenario();
  resolve(Response.json(sample.nearest_clearance_max100));
  await task;
  expect(state.resultRows).toHaveLength(12);
  expect(calls).toHaveLength(0);
  expect(store.canExpand.value).toBe(true);
});

it('目标包围盒外的相交点不能成为已核实的零距', async () => {
  const { store, state, sample, send } = await setup('24381_145018');
  const target = state.resultRows.find(row => sample.pairs.some(pair => pair.targetRefno === row.refno && pair.intersectsExact))!;
  const response = sample.pairs.find(pair => pair.targetRefno === target.refno)!.raw_surface_clearance;
  const point = { x: 0, y: 0, z: 0.5 };
  send.mockResolvedValueOnce(Response.json({ ...response, result: { ...response.result, source_point: point, target_point: point } }));
  await store.refineBranCandidate(target.candidateKey!);
  expect(state.error).toContain('超出模型边界');
  expect(state.failedKeys).toContain(target.candidateKey);
  expect(state.resultRows.find(row => row.refno === target.refno)?.confirmedIntersection).toBe(false);
  await store.refineBranCandidate(target.candidateKey!);
  expect(state.resultRows.find(row => row.refno === target.refno)?.confirmedIntersection).toBe(true);
});
