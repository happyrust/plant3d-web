import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref, shallowRef } from 'vue';

import { useConfirmDialogStore } from './useConfirmDialogStore';
import { createSpatialQueryStore } from './useSpatialQuery';

import type { SpatialTreeResult } from '@/api/genModelSpatialApi';
import type { GeomInstQuery, V1Transform } from '@/api/genModelV1Api';

import { groupInstanceEntriesByRefno } from '@/model-source/genModelV1/instanceMapping';

const records = vi.hoisted(() => ({
  entries: new Map<string, { uniforms: Record<string, unknown> | null }[]>(),
  leaves: new Map<string, string[]>(),
  peek(refno: string) { return this.entries.get(refno); },
  leavesOfRoot(root: string) { return this.leaves.get(root) ?? []; },
}));

const load = vi.hoisted(() => vi.fn(async (_layer: unknown, _db: number, keys: string[]) => ({
  loadedRefnos: keys, missingRefnos: [] as string[],
})));

vi.mock('@/model-source', () => ({
  getModelSource: () => ({
    records,
    spatial: {
      capabilities: { tree: true, rooms: true, specValues: true },
      negativeNouns: async () => ({ success: true, nouns: [] }),
    },
  }),
}));

vi.mock('@/composables/useDbMetaInfo', () => ({
  ensureDbMetaInfoLoaded: async () => {},
  getDbnumByRefno: () => 7,
  tryGetDbnumByRefno: () => 7,
}));

vi.mock('@/composables/useDbnoInstancesDtxLoader', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/composables/useDbnoInstancesDtxLoader')>(),
  loadDbnoInstancesForVisibleRefnosDtx: load,
}));

/** 一条 BRAN 下一个 ATTA、一段直管，其他行都是 PANE。只多一个 PANE 就能跨过内联上限。 */
function query(rows: number, loaded: string[] = []) {
  const inline = rows <= 5000;
  const panes = Array.from({ length: rows - 2 }, (_, i) => ({ refno: '8_' + (i + 1), noun: 'PANE', distance: 10 }));
  const refnos = ['7_21', ...panes.map(pane => pane.refno)];
  const tree: SpatialTreeResult = {
    success: true, total_count: rows - 1, candidate_count: rows - 1, truncated_candidates: false, candidate_cap: 200000,
    leaf_count: rows, leaf_cap: 5000, leaves_inline: inline, total_tube_count: 1, delivery_unit_types: ['BRAN', 'EQUI'],
    rooms: [{
      refno: '1_1', room_num: 'R1', name: null, count: refnos.length, tube_count: 1,
      specs: [
        {
          spec_value: 1, count: 1, tube_count: 1,
          unit_types: [{
            noun: 'BRAN', count: 1, tube_count: 1,
            units: [{
              refno: '7_20', noun: 'BRAN', name: null, count: 1, min_distance: 0, tube_count: 1,
              elements: inline ? [{ refno: '7_21', noun: 'ATTA', distance: 0 }] : undefined,
              tubes: inline ? [{
                ordinal: 0, from: '7_21', to: '7_23', from_noun: 'ATTA', to_noun: 'ELBO',
                length: 20, distance: 1, invalid: false, aabb: { min: [0, 0, 0], max: [2, 2, 2] },
              }] : undefined,
            }],
          }],
          others: { count: 0, by_noun: [] },
        },
        {
          spec_value: 0, count: panes.length, unit_types: [],
          others: { count: panes.length, by_noun: [{
            noun: 'PANE', count: panes.length, min_distance: 10, elements: inline ? panes : undefined,
          }] },
        },
      ],
    }],
  };
  const full = { success: true, refnos, by_dbnum: {}, by_spec_value: { '1': ['7_21'] }, total_count: refnos.length, truncated: false, cap: 100000 };
  const viewer = {
    __dtxLayer: {},
    scene: {
      objects: {}, objectIds: loaded, selectedObjectIds: [],
      getLoadedRefnos: () => loaded,
      getAABB: (): [number, number, number, number, number, number] => [0, 0, 0, 1, 1, 1],
      ensureRefnos: vi.fn(), setObjectsSelected: vi.fn(), setObjectsXRayed: vi.fn(),
      setObjectsVisible: vi.fn((_ids: string[], _visible: boolean) => {}),
    },
    cameraFlight: { flyTo: vi.fn() },
  };
  const store = createSpatialQueryStore({
    viewerRef: shallowRef(viewer),
    selection: { selectedRefno: ref(null) },
    toolStore: { pickedQueryCenter: ref(null), setToolMode: vi.fn(), setPickedQueryCenter: vi.fn() },
    queryNearbyByPosition: async () => ({ success: true, total_count: refnos.length, results: [] }),
    queryNearbyRefnos: async () => full,
    fetchTree: async () => tree,
  });
  store.setMode('range');
  store.draft.rangeCenterSource = 'coordinates';
  return { store, viewer, tree, full };
}

function sent() {
  return load.mock.calls.flatMap(call => call[2]);
}

function record(refno: string, generic: string): GeomInstQuery {
  const transform: V1Transform = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
  return {
    refno, generic, owner: '7_20', old_refno: null, pts: null, date: null, has_neg: false,
    world_aabb: null, world_trans: transform,
    insts: [{ geo_hash: 'a', transform, is_tubi: generic === 'TUBI', is_invalid_tubi: false }],
  };
}

describe('空间查询批量操作范围', () => {
  beforeEach(() => {
    records.entries.clear();
    records.leaves.clear();
    load.mockReset();
  });

  it.each([5000, 5001])('冷缓存 %i 行，全树首批与显隐都包含 BRAN 根，直段不计为命中', async (rows) => {
    const loaded: string[] = [];
    const { store, viewer, full } = query(rows, loaded);
    loaded.push(...full.refnos.slice(1));
    await store.submitQuery();
    expect(store.status.value).toBe('ready');
    const options = { onlyUnloaded: true };
    const preview = store.countLoadTargets(options);
    load.mockImplementationOnce(async (_layer, _db, keys) => {
      const items = [record('7_21', 'ATTA')];
      if (keys.includes('7_20')) items.push(record('7_20', 'TUBI'));
      const entries = groupInstanceEntriesByRefno(items);
      for (const [key, values] of entries) records.entries.set(key, values);
      records.leaves.set('7_20', [...entries.keys()]);
      return { loadedRefnos: keys, missingRefnos: [] };
    });
    await store.loadResults(options);
    store.setAllResultsVisible(false);
    expect.soft(load.mock.calls[0]?.[2]).toEqual(['7_21', '7_20']);
    expect.soft(preview).toBe(2);
    expect.soft(sent()).toEqual(['7_21', '7_20']);
    expect(viewer.scene.setObjectsVisible.mock.calls.at(-1)?.[0]).toContain('7_20');
    expect(store.resultSet.value?.total).toBe(rows - 1);
    expect(store.resultSet.value?.fullMatches?.refnos).not.toContain('7_20');
  });

  it('已加载的 BRAN 根和构件不重复下发，缓存中其他构件按编号去重', async () => {
    const { store } = query(3, ['7_20', '8_1']);
    records.entries.set('7_21', [{ uniforms: { owner_noun: 'BRAN', owner_refno: '7_20' } }]);
    records.leaves.set('7_20', ['7_20', '7_21', '7_23', '7/23']);
    await store.submitQuery();
    const options = { onlyUnloaded: true };
    expect(store.countLoadTargets(options)).toBe(2);
    await store.loadResults(options);
    expect(sent()).toEqual(['7_21', '7_23']);
  });

  it('EQUI 的 201 个子构件不进加载预估和实际请求', async () => {
    const { store, tree, viewer } = query(2);
    const room = tree.rooms[0]!;
    const spec = room.specs[0]!;
    const type = spec.unit_types[0]!;
    const unit = type.units[0]!;
    tree.total_tube_count = room.tube_count = spec.tube_count = type.tube_count = unit.tube_count = 0;
    tree.leaf_count = 1;
    unit.tubes = [];
    unit.noun = type.noun = 'EQUI';
    unit.refno = '7_500';
    unit.elements = [{ refno: '7_500', noun: 'EQUI', distance: 0 }];
    records.entries.set('7_500', [{ uniforms: { noun: 'EQUI', owner_noun: 'EQUI', owner_refno: '7_500' } }]);
    records.leaves.set('7_500', Array.from({ length: 201 }, (_, i) => '7_' + (510 + i)));
    await store.submitQuery();
    expect(store.countLoadTargets({ onlyUnloaded: true })).toBe(1);
    await store.loadResults({ onlyUnloaded: true });
    expect(sent()).toEqual(['7_500']);
    store.setAllResultsVisible(false);
    expect(viewer.scene.setObjectsVisible).toHaveBeenLastCalledWith(['7_500'], false);
  });

  it('首批返回后，单元类型由树确定，只有管件记录也补装整根', async () => {
    const { store } = query(2);
    await store.submitQuery();
    load.mockImplementationOnce(async () => {
      const items = [record('7_21', 'ATTA'), record('7_23', 'ELBO')];
      for (const [key, values] of groupInstanceEntriesByRefno(items)) records.entries.set(key, values);
      records.leaves.set('7_20', ['7_21', '7_23']);
      return { loadedRefnos: ['7_21'], missingRefnos: ['7_20'] };
    });
    await store.loadResults({ onlyUnloaded: true });
    expect(sent()).toEqual(['7_21', '7_20', '7_23']);
    expect(store.error.value).toBeNull();
  });

  it('完整大树仅剩根未加载时补装根，截断的编号集合不推断未展开单元', async () => {
    const loaded: string[] = [];
    const { store, viewer, full } = query(5001, loaded);
    loaded.push(...full.refnos);
    await store.submitQuery();
    const options = { onlyUnloaded: true };
    expect(store.countLoadTargets(options)).toBe(1);
    await store.loadResults(options);
    expect(sent()).toEqual(['7_20']);
    full.truncated = true;
    full.refnos = full.refnos.slice(1);
    await store.submitQuery();
    expect(store.status.value).toBe('ready');
    expect(store.countLoadTargets(options)).toBe(0);
    store.setAllResultsVisible(false);
    expect(viewer.scene.setObjectsVisible.mock.calls.at(-1)?.[0]).not.toContain('7_20');
  });

  it('显式子集、专业和当前页只带已明确覆盖的单元', async () => {
    const { store } = query(5001);
    await store.submitQuery();
    expect(store.countLoadTargets({ pages: 'current' })).toBe(0);
    expect(store.countLoadTargets({ specValue: 1 })).toBe(1);
    await store.loadResults({ refnos: ['8/1', '8_1'] });
    expect(sent()).toEqual(['8_1']);
  });

  it('一次请求跨过 1000 个编号时，前一块不重复补装下一块已计划的根', async () => {
    const { store } = query(1001);
    await store.submitQuery();
    load.mockImplementationOnce(async (_layer, _db, keys) => {
      records.entries.set('7_21', [{ uniforms: { owner_noun: 'BRAN', owner_refno: '7_20' } }]);
      return { loadedRefnos: keys, missingRefnos: [] };
    });
    await store.loadResults({ onlyUnloaded: true });
    expect(sent()).toHaveLength(1001);
    expect(sent().filter(key => key === '7_20')).toHaveLength(1);
  });

  it('筛选后只剩直段时，构件批量操作没有目标，不合成命中编号', async () => {
    const { store, viewer } = query(2, ['7_20']);
    Object.assign(viewer.scene, { isTubeSegmentVisible: () => true });
    store.draft.onlyVisible = true;
    await store.submitQuery();
    expect(store.resultSet.value?.tree?.total_tube_count).toBe(1);
    store.setAllResultsVisible(false);
    expect(viewer.scene.setObjectsVisible).not.toHaveBeenCalled();
    expect(store.countLoadTargets()).toBe(0);
    expect(store.resultSet.value?.fullMatches?.refnos).toEqual([]);
  });

  it('补装请求失败仍保留首批加载成功的命中项', async () => {
    const { store } = query(2);
    await store.submitQuery();
    load.mockImplementationOnce(async (_layer, _db, keys) => {
      records.entries.set('7_21', [{ uniforms: { owner_noun: 'BRAN', owner_refno: '7_20' } }]);
      records.leaves.set('7_20', [...keys, '7_22']);
      return { loadedRefnos: keys, missingRefnos: [] };
    }).mockRejectedValueOnce(new Error('补装请求失败'));
    await store.loadResults({ onlyUnloaded: true });
    expect(store.resultSet.value?.loadedCount).toBe(1);
    expect(store.error.value).toContain('补装请求失败');
  });

  it.each([false, true])('首批后补装跨过 200 时按新增量确认一次，选择继续=%s', async (confirmed) => {
    const { store } = query(3, ['8_1']);
    const dialog = useConfirmDialogStore();
    const extra = Array.from({ length: 199 }, (_, i) => '7_' + (100 + i));
    await store.submitQuery();
    load.mockImplementationOnce(async (_layer, _db, keys) => {
      records.entries.set('7_21', [{ uniforms: { owner_noun: 'BRAN', owner_refno: '7_20' } }]);
      records.leaves.set('7_20', [...keys, ...extra]);
      return { loadedRefnos: keys, missingRefnos: [] };
    });
    const loading = store.loadResults({ onlyUnloaded: true });
    await vi.waitFor(() => expect(dialog.visible.value).toBe(true), { timeout: 500 });
    expect(sent()).toEqual(['7_21', '7_20']);
    expect(dialog.message.value).toContain('201');
    expect(dialog.confirmText.value).toContain('199');
    dialog.closeConfirm(confirmed);
    await loading;
    expect(sent()).toEqual(['7_21', '7_20', ...(confirmed ? extra : [])]);
    expect(store.resultSet.value?.loadedCount).toBe(2);
    expect(store.status.value).toBe('ready');
    expect(store.error.value).toBeNull();
  });

  it('加载完成只飞一次，包含真实下发的整个 BRAN', async () => {
    const { store, viewer } = query(2);
    await store.submitQuery();
    await store.loadResults({ flyTo: true });
    expect(viewer.cameraFlight.flyTo).toHaveBeenCalledTimes(1);
  });

  it('补装等待确认时换查询，旧确认不继续加载也不飞行', async () => {
    const { store, viewer } = query(2);
    const dialog = useConfirmDialogStore();
    await store.submitQuery();
    load.mockImplementationOnce(async (_layer, _db, keys) => {
      records.entries.set('7_21', [{ uniforms: { owner_noun: 'BRAN', owner_refno: '7_20' } }]);
      records.leaves.set('7_20', Array.from({ length: 199 }, (_, i) => '7_' + (100 + i)));
      return { loadedRefnos: keys, missingRefnos: [] };
    });
    const loading = store.loadResults({ flyTo: true });
    await vi.waitFor(() => expect(dialog.visible.value).toBe(true));
    store.clearResults();
    expect(dialog.visible.value).toBe(false);
    await loading;
    expect(sent()).toEqual(['7_21', '7_20']);
    expect(store.status.value).toBe('idle');
    expect(viewer.cameraFlight.flyTo).not.toHaveBeenCalled();
  });

  it.each(['success', 'failure'])('清空查询后旧批次返回 %s 不改场景、状态或错误', async (outcome) => {
    const { store, viewer } = query(3);
    await store.submitQuery();
    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    load.mockImplementationOnce(async (_layer, _db, keys) => {
      await ready;
      if (outcome === 'failure') throw new Error('上次批量加载失败');
      return { loadedRefnos: keys, missingRefnos: [] };
    });
    const loading = store.loadResults({ flyTo: true });
    await vi.waitFor(() => expect(load).toHaveBeenCalled());
    store.clearResults();
    release();
    await loading;
    expect.soft(store.status.value).toBe('idle');
    expect.soft(store.error.value).toBeNull();
    expect.soft(viewer.cameraFlight.flyTo).not.toHaveBeenCalled();
    expect.soft(viewer.scene.setObjectsSelected).not.toHaveBeenCalled();
    expect.soft(viewer.scene.setObjectsVisible).not.toHaveBeenCalled();
  });
});
