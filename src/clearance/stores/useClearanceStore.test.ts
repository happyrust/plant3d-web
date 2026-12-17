import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useClearanceStore } from './useClearanceStore';

import type { SurfaceClearanceResponse } from '@/api/genModelV1Api';

import { createClearanceRecord } from '@/clearance/domain/clearanceRecord';
import { createClearanceService, type ClearanceService } from '@/clearance/services/clearanceService';
import {
  boxToStraightWallResponse,
  elboToCurvedWallResponse,
} from '@/clearance/testing/surfaceClearanceFixtures';
import { accuracyClassForMethod, createComputationProvenance } from '@/measurement/domain/computationProvenance';

const AT = new Date('2026-09-17T12:00:00.000Z');

function serviceReturning(responses: SurfaceClearanceResponse[], clock = { now: AT }): ClearanceService {
  const queue = [...responses];
  return createClearanceService({
    fetchSurfaceClearance: vi.fn(async () => {
      const next = queue.shift();
      if (!next) throw new Error('no more fixtures');
      return next;
    }),
    now: () => clock.now,
  });
}

describe('useClearanceStore', () => {
  beforeEach(() => {
    useClearanceStore().detachPersistence();
    useClearanceStore().clearRecords();
  });
  afterEach(() => { useClearanceStore().detachPersistence(); });

  it.each([9, 11])('未知版本不覆盖上次可信的会话 10，重测会话 %i', async version => {
    const store = useClearanceStore();
    const service = serviceReturning([10, null, version].map(source_sesno => ({
      ...boxToStraightWallResponse(), model: { source_sesno, target_sesno: 7 },
    })));
    const run = () => store.compute({ sourceRefno: '24384_24830', targetRefno: '17496_105812' }, { service });
    expect((await run())?.modelVersion.sourceSesno).toBe(10);
    expect((await run())?.modelVersion.sourceSesno).toBeNull();
    const last = await run();
    if (version === 9) expect(last).toBeNull();
    else expect(last?.modelVersion.sourceSesno).toBe(11);
  });

  function memoryStorage() {
    const data = new Map<string, string>();
    return { data, getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
  }

  it('persists result snapshots and visibility per scope, restores as stale, and isolates projects/tasks/versions', async () => {
    const storage = memoryStorage();
    const store = useClearanceStore();
    store.bindPersistence('project-A/task-A/node-SJ/626-630', storage);
    const record = await store.compute({ sourceRefno: '24384_22582', targetRefno: '17496_105912' }, { service: serviceReturning([elboToCurvedWallResponse()]) });
    store.setHidden(record!.id, true);
    store.showAnnotations.value = false;
    expect(store.persistenceLabel.value).toContain('本机已保存');
    expect(JSON.parse(storage.data.get('plant3d-clearance-v1:project-A/task-A/node-SJ/626-630')!).records[0].modelVersion).toEqual(record!.modelVersion);
    store.bindPersistence('project-B/task-A/node-SJ/626-630', storage);
    expect(store.records.value).toEqual([]);
    store.bindPersistence('project-A/task-A/node-SJ/626-630', storage);
    expect(store.records.value).toHaveLength(1);
    expect(store.records.value[0]?.status).toBe('stale');
    expect(store.records.value[0]?.snapshot).toEqual(record!.snapshot);
    expect(store.activeId.value).toBe(record!.id);
    expect(store.hiddenIds.value.has(record!.id)).toBe(true);
    expect(store.showAnnotations.value).toBe(false);
    expect(store.persistenceLabel.value).toContain('请重算');
    store.bindPersistence('project-A/task-A/node-SJ/627-631', storage);
    expect(store.records.value).toEqual([]);
  });

  it('does not draw restored records on open until the user turns annotations on, and keeps the saved preference', async () => {
    const storage = memoryStorage();
    const store = useClearanceStore();
    const key = 'plant3d-clearance-v1:restore-hidden';
    store.bindPersistence('restore-hidden', storage);
    await store.compute({ sourceRefno: '24384_22582', targetRefno: '17496_105912' }, { service: serviceReturning([elboToCurvedWallResponse()]) });
    expect(store.showAnnotations.value).toBe(true);
    store.bindPersistence('restore-other', storage);
    store.bindPersistence('restore-hidden', storage);
    expect(store.records.value).toHaveLength(1);
    expect(store.showAnnotations.value).toBe(false);
    expect(store.showAnnotationsPreference.value).toBe(true);
    store.persistRecords();
    expect(JSON.parse(storage.data.get(key)!).showAnnotations).toBe(true);
    store.showAnnotations.value = true;
    expect(store.showAnnotations.value).toBe(true);
    expect(store.visibleRecords.value).toHaveLength(1);
  });

  it('preflights a detached cloud snapshot without clearing a draft or accepting later response changes', async () => {
    const store = useClearanceStore();
    const record = await store.compute({ sourceRefno: '24384_22582', targetRefno: '17496_105912' }, { service: serviceReturning([elboToCurvedWallResponse()]) });
    const snapshot = store.captureSnapshot();
    expect(() => store.prepareSnapshotRestore({ ...snapshot, records: [{ ...snapshot.records[0], id: 'wrong' }] })).toThrow();
    expect(store.records.value[0]).toBe(record);
    const apply = store.prepareSnapshotRestore(snapshot);
    snapshot.records.length = 0;
    expect(store.records.value[0]?.status).toBe('current');
    apply();
    expect(store.records.value).toHaveLength(1);
    expect(store.records.value[0]?.status).toBe('stale');
  });

  it('keeps corrupt persisted data intact and does not label rejected data as saved', async () => {
    const storage = memoryStorage();
    const scope = 'corrupt-test';
    storage.data.set(`plant3d-clearance-v1:${scope}`, '{not json');
    const store = useClearanceStore();
    store.bindPersistence(scope, storage);
    expect(store.persistenceError.value).not.toBeNull();
    await store.compute({ sourceRefno: '24384_22582', targetRefno: '17496_105912' }, { service: serviceReturning([elboToCurvedWallResponse()]) });
    expect(storage.data.get(`plant3d-clearance-v1:${scope}`)).toBe('{not json');
    expect(store.persistenceLabel.value).toContain('未覆盖');
  });

  it('retains unsaved records across scope switches when local storage is full, then allows retry', async () => {
    const storage = memoryStorage();
    const store = useClearanceStore();
    const blocked = { getItem: storage.getItem, setItem: () => { throw new Error('quota'); } };
    store.bindPersistence('quota-test', blocked);
    const record = await store.compute({ sourceRefno: '24384_22582', targetRefno: '17496_105912' }, { service: serviceReturning([elboToCurvedWallResponse()]) });
    expect(store.persistenceError.value).toBe('quota');
    expect(store.persistenceLabel.value).toContain('保存失败');
    store.bindPersistence('quota-other', storage);
    expect(store.records.value).toEqual([]);
    store.bindPersistence('quota-test', storage);
    expect(store.records.value[0]?.snapshot).toEqual(record!.snapshot);
    expect(store.persistRecords()).toBe(true);
    expect(store.persistenceError.value).toBeNull();
  });

  it('rejects a persisted envelope copied from another context', () => {
    const storage = memoryStorage();
    storage.data.set('plant3d-clearance-v1:context-B', JSON.stringify({ version: 1, scope: 'context-A', records: [], hiddenIds: [], activeId: null, showAnnotations: true }));
    const store = useClearanceStore();
    store.bindPersistence('context-B', storage);
    expect(store.persistenceError.value).toContain('上下文不匹配');
    expect(store.persistRecords()).toBe(false);
  });

  it('discards an in-flight response after changing scope or clearing records', async () => {
    const storage = memoryStorage();
    const store = useClearanceStore();
    store.bindPersistence('slow-A', storage);
    let resolve!: (value: SurfaceClearanceResponse) => void;
    const service = createClearanceService({ fetchSurfaceClearance: () => new Promise(done => { resolve = done; }) });
    const pending = store.compute({ sourceRefno: '24384_22582', targetRefno: '17496_105912' }, { service });
    store.bindPersistence('slow-B', storage);
    resolve(elboToCurvedWallResponse());
    expect(await pending).toBeNull();
    expect(store.records.value).toEqual([]);
    const second = store.compute({ sourceRefno: '24384_22582', targetRefno: '17496_105912' }, { service });
    store.clearRecords();
    resolve(elboToCurvedWallResponse());
    expect(await second).toBeNull();
    expect(store.records.value).toEqual([]);
  });

  it('blocks current-mesh calculations in historical comparison contexts', async () => {
    const store = useClearanceStore();
    const compute = vi.fn(serviceReturning([elboToCurvedWallResponse()]).compute);
    const service = { ...serviceReturning([]), compute, computeComponentToWall: compute };
    store.bindPersistence('historical-626-630', memoryStorage(), false);
    expect(await store.compute({ sourceRefno: '1_2', targetRefno: '1_3' }, { service })).toBeNull();
    expect(compute).not.toHaveBeenCalled();
    expect(store.lastError.value).toContain('历史版本');
  });

  it('keeps the latest same-pair response and reports busy until all current-context requests settle', async () => {
    const store = useClearanceStore();
    const resolvers: ((response: SurfaceClearanceResponse) => void)[] = [];
    const service = createClearanceService({ fetchSurfaceClearance: () => new Promise(done => { resolvers.push(done); }) });
    const input = { sourceRefno: '24384_22582', targetRefno: '17496_105912' };
    const older = store.compute(input, { service });
    const newer = store.compute(input, { service });
    const response = elboToCurvedWallResponse();
    resolvers[1]!({ ...response, result: { ...response.result!, distance_mm: 70 } });
    expect((await newer)?.snapshot?.distanceM).toBe(0.07);
    expect(store.isComputing.value).toBe(true);
    resolvers[0]!(response);
    expect(await older).toBeNull();
    expect(store.records.value[0]?.snapshot?.distanceM).toBe(0.07);
    expect(store.isComputing.value).toBe(false);
  });

  it.each(['remove', 'stale', 'missing', 'session'] as const)('在途重测遇到 %s 后不能回写或覆盖后续重测', async (action) => {
    const store = useClearanceStore();
    const input = { sourceRefno: '24384_22582', targetRefno: '17496_105912' };
    const response = elboToCurvedWallResponse();
    const initial = (await store.compute(input, { service: serviceReturning([response]) }))!;
    const resolvers: ((response: SurfaceClearanceResponse) => void)[] = [];
    const service = createClearanceService({ fetchSurfaceClearance: () => new Promise(done => { resolvers.push(done); }) });
    const pending = store.recompute(initial.id, { service });
    if (action === 'remove') store.removeRecord(initial.id);
    if (action === 'stale') store.markStale([initial.id]);
    if (action === 'missing') store.markMissingInScene([initial.id]);
    if (action === 'session') store.markStaleByModelSesno({ [input.targetRefno]: 730 });
    resolvers[0]!(response);
    expect(await pending).toBeNull();
    expect(store.findRecord(initial.id)?.status).toBe(action === 'remove' ? undefined : 'stale');
    expect(Boolean(store.getMissingReason(initial.id))).toBe(action === 'missing');
    expect(store.isComputing.value).toBe(false);
    expect(store.pendingPairs()).toEqual([]);
    if (action !== 'stale') return;

    const older = store.recompute(initial.id, { service });
    store.markStale([initial.id]);
    const latest = store.recompute(initial.id, { service });
    resolvers[1]!(response);
    expect(await older).toBeNull();
    expect(store.isComputing.value).toBe(true);
    resolvers[2]!(response);
    expect((await latest)?.status).toBe('current');
  });

  it('独立核对源和目标版本，拒绝旧响应并保留快照', async () => {
    const store = useClearanceStore();
    const input = { sourceRefno: '24384_22582', targetRefno: '17496_105912' };
    const base = elboToCurvedWallResponse();
    const version = (source: number, target: number) => ({
      ...base, model: { ...base.model, source_sesno: source, target_sesno: target },
    });
    const service = serviceReturning([version(16, 40), version(15, 41), version(17, 39), version(17, 41)]);
    const record = (await store.compute(input, { service }))!;
    expect(await store.recompute(record.id, { service })).toBeNull();
    expect(await store.recompute(record.id, { service })).toBeNull();
    expect(store.findRecord(record.id)).toEqual(record);
    expect((await store.recompute(record.id, { service }))?.modelVersion).toEqual({ sourceSesno: 17, targetSesno: 41 });
  });

  it('跨项目、快照恢复和解绑都清除运行时缺失原因，同作用域重复绑定保留', async () => {
    const store = useClearanceStore();
    const storage = memoryStorage();
    const input = { sourceRefno: '24384_22582', targetRefno: '17496_105912' };
    const service = serviceReturning(Array.from({ length: 3 }, () => elboToCurvedWallResponse()));
    store.bindPersistence('B', storage);
    const { id } = (await store.compute(input, { service }))!;
    const snapshot = store.captureSnapshot();
    store.bindPersistence('A', storage);
    await store.compute(input, { service });
    store.markMissingInScene([id]);
    store.bindPersistence('A', storage);
    expect(store.getMissingReason(id)).toBeTruthy();
    store.bindPersistence('B', storage);
    expect(store.getMissingReason(id)).toBeNull();
    expect((await store.recompute(id, { service }))?.status).toBe('current');
    store.markMissingInScene([id]);
    store.prepareSnapshotRestore(snapshot)();
    expect(store.getMissingReason(id)).toBeNull();
    store.markMissingInScene([id]);
    store.detachPersistence();
    expect(store.getMissingReason(id)).toBeNull();
  });

  it('invalidates a pending calculation as soon as historical mode starts, before its detail is available', async () => {
    const store = useClearanceStore();
    const storage = memoryStorage();
    store.bindPersistence('same-scope-loading', storage);
    let resolve!: (value: SurfaceClearanceResponse) => void;
    const service = createClearanceService({ fetchSurfaceClearance: () => new Promise(done => { resolve = done; }) });
    const pending = store.compute({ sourceRefno: '24384_22582', targetRefno: '17496_105912' }, { service });
    store.bindPersistence('same-scope-loading', storage, false);
    resolve(elboToCurvedWallResponse());
    expect(await pending).toBeNull();
    expect(store.records.value).toEqual([]);
  });

  it('compute upserts one record per input pair, activates it and unhides it', async () => {
    const store = useClearanceStore();
    const service = serviceReturning([elboToCurvedWallResponse(), boxToStraightWallResponse()]);

    const first = await store.compute({ sourceRefno: '24384_22582', targetRefno: '17496_105912' }, { service });
    expect(first?.id).toBe('clearance:24384_22582:17496_105912');
    expect(store.records.value).toHaveLength(1);
    expect(store.activeId.value).toBe(first?.id);
    expect(store.isComputing.value).toBe(false);
    expect(store.lastError.value).toBeNull();

    store.toggleHidden(first!.id);
    expect(store.visibleRecords.value).toHaveLength(0);

    const second = await store.compute({ sourceRefno: '24384_24830', targetRefno: '17496_105812' }, { service, activate: false });
    expect(store.records.value).toHaveLength(2);
    expect(store.activeId.value).toBe(first?.id);
    expect(store.visibleRecords.value.map(record => record.id)).toEqual([second!.id]);
    expect(store.activeRecord.value?.id).toBe(first?.id);
  });

  it('recompute overwrites the snapshot but keeps createdAt and current status', async () => {
    const store = useClearanceStore();
    const clock = { now: AT };
    const service = serviceReturning([
      elboToCurvedWallResponse(),
      elboToCurvedWallResponse({ result: { ...elboToCurvedWallResponse().result!, distance_mm: 70 } }),
    ], clock);
    const first = await store.compute({ sourceRefno: '24384_22582', targetRefno: '17496_105912' }, { service });
    store.markStale([first!.id]);
    expect(store.findRecord(first!.id)?.status).toBe('stale');

    clock.now = new Date('2026-09-17T13:00:00.000Z');
    const again = await store.recompute(first!.id, { service });
    expect(store.records.value).toHaveLength(1);
    expect(again?.snapshot?.distanceM).toBeCloseTo(0.07, 9);
    expect(again?.status).toBe('current');
    expect(again?.createdAt).toBe(AT.toISOString());
    expect(again?.computedAt).toBe(clock.now.toISOString());
  });

  it('a failed compute keeps the previous snapshot, marks it failed and records the error', async () => {
    const store = useClearanceStore();
    const ok = serviceReturning([elboToCurvedWallResponse()]);
    const first = await store.compute({ sourceRefno: '24384_22582', targetRefno: '17496_105912' }, { service: ok });

    const failing = createClearanceService({
      fetchSurfaceClearance: vi.fn(async () => {
        throw new Error('404 not_found: no_model_mesh');
      }),
    });
    const result = await store.recompute(first!.id, { service: failing });
    expect(result).toBeNull();
    expect(store.lastError.value).toMatch(/no_model_mesh/);
    const record = store.findRecord(first!.id);
    expect(record?.status).toBe('failed');
    expect(record?.snapshot?.distanceM).toBeCloseTo(0.06443, 9);

    const fresh = await store.compute({ sourceRefno: '1_2', targetRefno: '1_3' }, { service: failing });
    expect(fresh).toBeNull();
    expect(store.records.value).toHaveLength(1);
  });

  it('markStaleByModelSesno only touches records whose known side changed', async () => {
    const store = useClearanceStore();
    const service = serviceReturning([elboToCurvedWallResponse(), boxToStraightWallResponse()]);
    const a = await store.compute({ sourceRefno: '24384_22582', targetRefno: '17496_105912' }, { service });
    const b = await store.compute({ sourceRefno: '24384_24830', targetRefno: '17496_105812' }, { service });

    expect(store.markStaleByModelSesno({ '17496_105912': 729 })).toEqual([]);
    expect(store.markStaleByModelSesno({ '17496_105912': 730, '24384_24830': 586 })).toEqual([a!.id]);
    expect(store.findRecord(a!.id)?.status).toBe('stale');
    expect(store.findRecord(b!.id)?.status).toBe('current');
    expect(store.markStaleByModelSesno({ '17496_105912': 731 })).toEqual([]);
  });

  it('markStaleByModelSesno falls back to provenance operand refno for anchor-input records', () => {
    const store = useClearanceStore();
    // 连排 / 交互式平行直段记录：inputs 是直段锚点（`a_b~c_d`），实体级 refno 在 provenance operand
    const record = createClearanceRecord({
      id: 'piperow:center:center-distance:24381_1001~0_1:24381_1002~0_1@0-5000',
      kind: 'component-to-component',
      inputs: { sourceRefno: '24381_1001~0_1', targetRefno: '24381_1002~0_1', targetKind: 'any' },
      sourceNoun: 'BRAN',
      targetNoun: 'BRAN',
      provenance: createComputationProvenance({
        method: 'pipe-row-center-distance',
        accuracyClass: accuracyClassForMethod('pipe-row-center-distance'),
        coordinateSpace: 'design-world',
        sourceModelVersion: 'sesno:10',
        source: { entityId: '24381_1001', refno: '24381_1001', segmentRefno: '24381_1001~0_1' },
        target: { entityId: '24381_1002', refno: '24381_1002', segmentRefno: '24381_1002~0_1' },
        warnings: [],
      }),
      snapshot: {
        distanceM: 0.3,
        intersects: false,
        sourcePoint: [0, 0, 0],
        targetPoint: [0, 0.3, 0],
        vector: [0, 0.3, 0],
        sourceLeafRefno: '24381_1001~0_1',
        targetLeafRefno: '24381_1002~0_1',
        targetLeafNoun: 'BRAN',
        targetFace: null,
        perpendicular: null,
        witness: 'closest-points',
      },
      pipeRow: {
        alignMode: 'center',
        metric: 'center-distance',
        signedGapM: null,
        section: { point: [0, 0, 0], normal: [1, 0, 0], axialStartM: 0, axialEndM: 5 },
        rowGroupId: 'row:24381_1001~0_1|24381_1002~0_1@0-5000:center',
        sourceOd: { odM: 0.1, evidence: 'catalogue' },
        targetOd: { odM: 0.1, evidence: 'catalogue' },
      },
      modelVersion: { sourceSesno: 10, targetSesno: 20 },
      status: 'current',
      sourceAnnotation: null,
      computedAt: AT.toISOString(),
    });
    store.upsertRecord(record);

    // 锚点键查不到（调用方按实体 refno 给 sesno）；BRAN 键能查到并命中 stale
    expect(store.markStaleByModelSesno({ '24381_1001': 10 })).toEqual([]);
    expect(store.markStaleByModelSesno({ '24381_1002': 21 })).toEqual([record.id]);
    expect(store.findRecord(record.id)?.status).toBe('stale');
  });

  it('连排记录不走整构件净距重算：recompute 拒绝并指明去处，不调服务、记录不动', async () => {
    const store = useClearanceStore();
    const record = createClearanceRecord({
      id: 'piperow:center:derived-gap:24381_1001~0_1:24381_1002~0_1@0.0-5000.0',
      kind: 'component-to-component',
      inputs: { sourceRefno: '24381_1001~0_1', targetRefno: '24381_1002~0_1', targetKind: 'any' },
      sourceNoun: 'BRAN',
      targetNoun: 'BRAN',
      provenance: createComputationProvenance({
        method: 'pipe-row-derived-gap',
        accuracyClass: accuracyClassForMethod('pipe-row-derived-gap'),
        coordinateSpace: 'design-world',
        source: { entityId: '24381_1001', refno: '24381_1001', segmentRefno: '24381_1001~0_1' },
        target: { entityId: '24381_1002', refno: '24381_1002', segmentRefno: '24381_1002~0_1' },
      }),
      snapshot: null,
      pipeRow: {
        alignMode: 'center',
        metric: 'derived-gap',
        signedGapM: -0.002,
        section: { point: [2.5, 0.15, 0], normal: [1, 0, 0], axialStartM: 0, axialEndM: 5 },
        rowGroupId: 'row:24381_1001~0_1|24381_1002~0_1@0.0-5000.0:center',
        sourceOd: { odM: 0.1143, evidence: 'catalogue' },
        targetOd: { odM: 0.1897, evidence: 'catalogue' },
      },
      modelVersion: { sourceSesno: null, targetSesno: null },
      computedAt: AT.toISOString(),
    });
    store.upsertRecord(record);
    const fetchSurfaceClearance = vi.fn();
    expect(await store.recompute(record.id, { service: createClearanceService({ fetchSurfaceClearance }) })).toBeNull();
    expect(fetchSurfaceClearance).not.toHaveBeenCalled();
    expect(store.lastError.value).toContain('连排相邻');
    expect(store.records.value).toHaveLength(1);
    expect(store.findRecord(record.id)?.status).toBe('current');

    const parallelRecord = createClearanceRecord({
      id: 'clearance:24381_1001~0_1:24381_1002~0_1:any:free',
      kind: 'component-to-component',
      inputs: { sourceRefno: '24381_1001~0_1', targetRefno: '24381_1002~0_1', targetKind: 'any' },
      sourceNoun: 'BRAN',
      targetNoun: 'BRAN',
      provenance: createComputationProvenance({
        method: 'parallel-centerline',
        accuracyClass: accuracyClassForMethod('parallel-centerline'),
        coordinateSpace: 'design-world',
        source: { entityId: '24381_1001', refno: '24381_1001', segmentRefno: '24381_1001~0_1' },
        target: { entityId: '24381_1002', refno: '24381_1002', segmentRefno: '24381_1002~0_1' },
      }),
      snapshot: null,
      modelVersion: { sourceSesno: null, targetSesno: null },
      computedAt: AT.toISOString(),
    });
    store.upsertRecord(parallelRecord);
    expect(await store.recompute(parallelRecord.id, { service: createClearanceService({ fetchSurfaceClearance }) })).toBeNull();
    expect(fetchSurfaceClearance).not.toHaveBeenCalled();
    expect(store.lastError.value).toContain('管-管');
  });

  it('persists and restores mixed surface clearance and piperow records, and supports review clearance snapshot capture/restore', async () => {
    const storage = memoryStorage();
    const store = useClearanceStore();
    store.bindPersistence('mixed-piperow-scope', storage);

    const surfaceRecord = await store.compute(
      { sourceRefno: '24384_22582', targetRefno: '17496_105912' },
      { service: serviceReturning([elboToCurvedWallResponse()]) },
    );
    const pipeRowRecord = createClearanceRecord({
      id: 'piperow:center:derived-gap:24381_1001~0_1:24381_1002~0_1@14463.2-15065.4',
      kind: 'component-to-component',
      inputs: { sourceRefno: '24381_1001~0_1', targetRefno: '24381_1002~0_1', targetKind: 'any' },
      sourceNoun: 'BRAN',
      targetNoun: 'BRAN',
      provenance: createComputationProvenance({
        method: 'pipe-row-derived-gap',
        accuracyClass: accuracyClassForMethod('pipe-row-derived-gap'),
        coordinateSpace: 'design-world',
        source: { entityId: '24381_1001', refno: '24381_1001', segmentRefno: '24381_1001~0_1' },
        target: { entityId: '24381_1002', refno: '24381_1002', segmentRefno: '24381_1002~0_1' },
      }),
      snapshot: {
        distanceM: 0.8963,
        intersects: false,
        sourcePoint: [1, 2, 3],
        targetPoint: [1, 2.8963, 3],
        vector: [0, 0.8963, 0],
        sourceLeafRefno: '24381_1001~0_1',
        targetLeafRefno: '24381_1002~0_1',
        targetLeafNoun: 'TUBI',
        targetFace: null,
        perpendicular: null,
        witness: 'closest-points',
      },
      pipeRow: {
        alignMode: 'center',
        metric: 'derived-gap',
        signedGapM: 0.8963,
        section: { point: [1, 2.45, 3], normal: [1, 0, 0], axialStartM: 14.4632, axialEndM: 15.0654 },
        rowGroupId: 'row:24381_1001~0_1|24381_1002~0_1@14463.2-15065.4:center',
        sourceOd: { odM: 0.1143, evidence: 'catalogue' },
        targetOd: { odM: 0.1143, evidence: 'catalogue' },
      },
      modelVersion: { sourceSesno: 10, targetSesno: 10 },
      computedAt: AT.toISOString(),
    });
    store.upsertRecord(pipeRowRecord);
    expect(store.records.value).toHaveLength(2);

    // 切换 scope 再切回，验证 bindPersistence 能无报错完整恢复两条记录
    store.bindPersistence('other-scope', storage);
    expect(store.records.value).toEqual([]);
    store.bindPersistence('mixed-piperow-scope', storage);
    expect(store.persistenceError.value).toBeNull();
    expect(store.records.value.map(r => r.id)).toEqual([surfaceRecord!.id, pipeRowRecord.id]);
    expect(store.records.value.every(r => r.status === 'stale')).toBe(true);

    // 验证 prepareSnapshotRestore 对合法 piperow ID 放行、对篡改或重复 ID 拒绝
    const snapshot = store.captureSnapshot();
    const apply = store.prepareSnapshotRestore(snapshot);
    apply();
    expect(store.records.value).toHaveLength(2);

    expect(() => store.prepareSnapshotRestore({
      ...snapshot,
      records: [
        snapshot.records[0],
        { ...snapshot.records[1], id: 'piperow:bottom:derived-gap:24381_1001~0_1:24381_1002~0_1@14463.2-15065.4' },
      ],
    })).toThrow('净距记录标识重复或不匹配');

    expect(() => store.prepareSnapshotRestore({
      ...snapshot,
      records: [snapshot.records[1], snapshot.records[1]],
    })).toThrow('净距记录标识重复或不匹配');
  });

  it('failed recompute preserves restoredHidden gate and recompute forwards original optional compute params', async () => {
    const storage = memoryStorage();
    const store = useClearanceStore();
    store.bindPersistence('recompute-opts-scope', storage);

    const fetchSurfaceClearance = vi.fn(async () => elboToCurvedWallResponse());
    const service = createClearanceService({ fetchSurfaceClearance, now: () => AT });
    const record = await store.compute(
      { sourceRefno: '24384_22582', targetRefno: '17496_105912', perpendicular: false, maxDistanceMm: 2500 },
      { service },
    );
    expect(fetchSurfaceClearance).toHaveBeenLastCalledWith(
      expect.objectContaining({ perpendicular: false, maxDistanceMm: 2500 }),
      undefined,
    );

    // 重算应保留并透传 perpendicular / maxDistanceMm
    await store.recompute(record!.id, { service });
    expect(fetchSurfaceClearance).toHaveBeenLastCalledWith(
      expect.objectContaining({ perpendicular: false, maxDistanceMm: 2500 }),
      undefined,
    );

    // 模拟本机恢复后的默认隐藏闸门：重算失败时不应意外解除 restoredHidden
    store.bindPersistence('other-scope', storage);
    store.bindPersistence('recompute-opts-scope', storage);
    expect(store.showAnnotations.value).toBe(false);
    const failing = createClearanceService({
      fetchSurfaceClearance: vi.fn(async () => {
        throw new Error('network down');
      }),
    });
    expect(await store.recompute(record!.id, { service: failing })).toBeNull();
    expect(store.findRecord(record!.id)?.status).toBe('failed');
    expect(store.showAnnotations.value).toBe(false);
  });

  it('xrayUnrelatedModels defaults to false and toggles cleanly without affecting review snapshot shape', () => {
    const store = useClearanceStore();
    store.setXrayUnrelatedModels(false);
    expect(store.xrayUnrelatedModels.value).toBe(false);
    store.setXrayUnrelatedModels(true);
    expect(store.xrayUnrelatedModels.value).toBe(true);
    const snapshot = store.captureSnapshot() as Record<string, unknown>;
    expect('xrayUnrelatedModels' in snapshot).toBe(false);
    store.setXrayUnrelatedModels(false);
  });

  it('removeRecord drops active / hidden bookkeeping and clearRecords resets everything', async () => {
    const store = useClearanceStore();
    const service = serviceReturning([elboToCurvedWallResponse()]);
    const record = await store.compute({ sourceRefno: '24384_22582', targetRefno: '17496_105912' }, { service });
    store.setHidden(record!.id, true);
    store.removeRecord(record!.id);
    expect(store.records.value).toHaveLength(0);
    expect(store.activeId.value).toBeNull();
    expect(store.hiddenIds.value.size).toBe(0);
    store.setActive('missing');
    expect(store.activeId.value).toBeNull();
  });
});
