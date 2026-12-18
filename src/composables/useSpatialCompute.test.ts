import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createSpatialComputeStore,
  normalizeBranComputeRefno,
  resetSpatialComputeStore,
} from './useSpatialCompute';

import { spatialComputeMissingRefnos } from '@/clearance/stores/measurementSceneState';

vi.mock('@/composables/useViewerContext', () => ({
  useViewerContext: () => ({
    viewerRef: { value: null },
  }),
}));

vi.mock('@/composables/useSelectionStore', async () => {
  const { ref } = await import('vue');
  // 「跟随选中」的 watch 要真 ref 才触发；探针导出给用例直接改选中。
  const selectedRefno = ref<string | null>(null);
  return {
    useSelectionStore: () => ({ selectedRefno }),
    __selectedRefno: selectedRefno,
  };
});

describe('useSpatialCompute BRAN nearest clearance', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetSpatialComputeStore();
  });

  afterEach(() => {
    spatialComputeMissingRefnos.value = new Set();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetSpatialComputeStore();
  });

  it('exposes BRAN scenario with BRAN labels and defaults', () => {
    const store = createSpatialComputeStore();
    store.setActiveScenario('branNearestClearance');

    expect(store.currentScenarioMeta.value.title).toContain('管道与结构净距');
    expect(store.currentScenarioMeta.value.sourceLabel).toBe('管道编号');
    expect(store.currentScenarioMeta.value.sourceHelp).not.toContain('SUPPO');
    expect(store.currentScenarioState.value.suppoRefno).toBe('24381_145018');
    expect(store.currentScenarioState.value.searchRadius).toBe('5000');
    // 目标类型白名单默认结构类（墙/柱/梁/楼板），可编辑；facet 仍由 noun_counts 生成；输入侧另有噪声类型排除。
    expect(store.currentScenarioMeta.value.fields).toEqual(['searchRadius', 'targetNouns', 'verticalNouns', 'excludeNouns']);
    expect(store.currentScenarioState.value.targetNouns).toBe('WALL,PANE,GWALL,STWALL,FLOOR,COLU,SCTN,GENSEC');
    // 垂直距口径默认楼板：Z 向高差而非三维最近距；面板可改，留空全按最近距。
    expect(store.currentScenarioState.value.verticalNouns).toBe('FLOOR');
    expect(store.currentScenarioState.value.excludeNouns).toBe('WELD,ATTA');
    expect(store.currentScenarioState.value.nounFacets).toEqual([]);
    expect(store.currentScenarioMeta.value.endpoint).toBe('/api/v1/spatial/nearest-clearance');
  });

  it('BRAN 净距是唯一场景（旧后端 /api/space/* 的六个支架场景 2026-09-20 随 legacy 退役），走 gen-model-v1 端点', () => {
    const store = createSpatialComputeStore();

    expect(store.scenarioList.map((item) => item.key)).toEqual(['branNearestClearance']);
    expect(store.scenarioList[0]?.endpoint).toBe('/api/v1/spatial/nearest-clearance');
    expect(store.activeScenario.value).toBe('branNearestClearance');
    expect(store.currentSummary.value).toBe('请输入管道编号');
  });

  /** `group_by=noun` 的响应：一桶一类，桶内按距离升序，`noun_counts` 是截断前计数。 */
  function nounCandidate(refno: string, noun: string, distance: number, segmentOrder: number) {
    return {
      refno,
      noun,
      distance_mm: distance,
      intersects: distance === 0,
      nearest: {
        source_segment_refno: `24381_1450${segmentOrder}`,
        source_segment_order: segmentOrder,
        source_point: { x: 1, y: 2, z: 3 },
        target_point: { x: 4, y: 5, z: 6 },
        vector: { dx: 3, dy: 3, dz: 3 },
      },
      annotation: { start_point: { x: 1, y: 2, z: 3 }, end_point: { x: 4, y: 5, z: 6 }, label_mm: distance },
    };
  }

  const nounGroupedResponse = {
    success: true,
    nearest_by_group: [
      { group: 'WALL', nouns: ['WALL'], candidates: [nounCandidate('24381_1', 'WALL', 1200.4, 3), nounCandidate('24381_11', 'WALL', 2600, 5)] },
      { group: 'COLU', nouns: ['COLU'], candidates: [nounCandidate('24381_2', 'COLU', 0, 4)] },
      { group: 'SCTN', nouns: ['SCTN'], candidates: [nounCandidate('24381_3', 'SCTN', 830, 5), nounCandidate('24381_31', 'SCTN', 910, 5), nounCandidate('24381_32', 'SCTN', 1500, 6)] },
    ],
    noun_counts: { WALL: 3, COLU: 1, SCTN: 7 },
    excluded_self_members: 37,
  };

  it('submits group_by=noun (default structural target_nouns whitelist, exclude_nouns, max_per_group) and builds the noun facet from noun_counts', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(nounGroupedResponse), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const store = createSpatialComputeStore();
    const state = store.scenarios.branNearestClearance;
    state.suppoRefno = 'pe:<24381/145018>';

    await store.submitScenario('branNearestClearance');

    const url = new URL(String(fetchMock.mock.calls[0]?.[0]), 'http://localhost');
    expect(url.pathname).toBe('/api/v1/spatial/nearest-clearance');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      source_mode: 'bran_centerline',
      source_refno: '24381/145018',
      group_by: 'noun',
      target_nouns: 'WALL,PANE,GWALL,STWALL,FLOOR,COLU,SCTN,GENSEC',
      vertical_nouns: 'FLOOR',
      structural_angle_deg: '5',
      exclude_nouns: 'WELD,ATTA',
      radius: '5000',
      scope: 'all_loaded',
      max_per_group: '3',
      surface: 'true',
    });
    expect(state.error).toBe('');

    // facet：桶序（最近距离序）、count 取截断前计数、全部默认勾选
    expect(state.nounFacets).toEqual([
      { noun: 'WALL', count: 3, selected: true },
      { noun: 'COLU', count: 1, selected: true },
      { noun: 'SCTN', count: 7, selected: true },
    ]);
    expect(state.excludedSelfMembers).toBe(37);

    // 表：勾选类型的全部候选（2 + 1 + 3）；每类只有最近 1 条 drawn
    expect(state.resultRows).toHaveLength(6);
    expect(state.resultRows.map((row) => [row.refno, row.drawn])).toEqual([
      ['24381_1', true], ['24381_11', false],
      ['24381_2', true],
      ['24381_3', true], ['24381_31', false], ['24381_32', false],
    ]);
    expect(state.resultRows[0]).toEqual(expect.objectContaining({
      noun: 'WALL',
      targetGroup: 'WALL',
      distanceMm: 1200.4,
      sourceSegmentRefno: '24381_14503',
      sourceSegmentOrder: 3,
      candidateKey: 'WALL:24381_1',
      label: '管表面到包围盒估算 · 管段 24381_14503#3',
    }));
    expect(state.resultRows[2]).toMatchObject({
      intersects: true, confirmedIntersection: false, label: '管表面到包围盒估算 · 管段 24381_14504#4',
    });

    // 三维标注候选 = 每类最近 1 条，index 是桶内位置
    expect(state.annotationCandidates.map((item) => [item.targetGroup, item.candidate.refno, item.index])).toEqual([
      ['WALL', '24381_1', 0],
      ['COLU', '24381_2', 0],
      ['SCTN', '24381_3', 0],
    ]);
    expect(state.annotationCandidates[0]?.candidate.annotation?.label_mm).toBe(1200.4);
  });

  /** 一个 `Response` 的 body 只能读一次：连发两次的用例每次都要造新的。 */
  const freshNounGroupedResponse = () => new Response(JSON.stringify(nounGroupedResponse), { status: 200 });

  it('preflights BRAN cloud results atomically and detaches them from later response mutation', async () => {
    const store = createSpatialComputeStore();
    vi.stubGlobal('fetch', vi.fn().mockImplementation(freshNounGroupedResponse));
    await store.submitScenario('branNearestClearance');
    const before = store.scenarios.branNearestClearance.resultRows.map(row => row.label);
    const snapshot = store.captureSnapshot();
    expect(() => store.prepareSnapshotRestore({ ...snapshot, candidateProvenance: { broken: {} } })).toThrow();
    expect(store.scenarios.branNearestClearance.resultRows.map(row => row.label)).toEqual(before);
    const apply = store.prepareSnapshotRestore({
      ...snapshot,
      warnings: ['已恢复本机结果，模型版本未核实；请重新查询或精算后验收。', '模型缺少网格'],
    });
    snapshot.branGroups.length = 0;
    apply();
    expect(store.scenarios.branNearestClearance.resultRows).toHaveLength(6);
    expect(store.scenarios.branNearestClearance.resultRows[0]?.label).toContain('过期');
    const warnings = store.scenarios.branNearestClearance.warnings;
    expect(warnings.filter(warning => warning.startsWith('已恢复本机结果，'))).toHaveLength(1);
    expect(warnings).toContain('模型缺少网格');
    store.dispose();
  });

  it('restores BRAN selections and annotations as stale without crossing project contexts', async () => {
    const values = new Map<string, string>();
    const local = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
    const store = createSpatialComputeStore();
    store.bindPersistence('A', local);
    vi.stubGlobal('fetch', vi.fn().mockImplementation(freshNounGroupedResponse));
    await store.submitScenario('branNearestClearance');
    const keys = [...store.scenarios.branNearestClearance.drawnCandidateKeys];
    store.bindPersistence('B', local);
    expect(store.scenarios.branNearestClearance.branGroups).toEqual([]);
    store.bindPersistence('A', local);
    expect(store.scenarios.branNearestClearance.resultRows).toHaveLength(6);
    // 打开页面不自动绘制历史 BRAN 净距：结果行保留，标注需用户逐条手动开启。
    expect(keys.length).toBeGreaterThan(0);
    expect(store.scenarios.branNearestClearance.drawnCandidateKeys).toEqual([]);
    expect(store.scenarios.branNearestClearance.annotationCandidates).toEqual([]);
    expect(store.scenarios.branNearestClearance.resultRows.every(row => !row.drawn)).toBe(true);
    expect(store.scenarios.branNearestClearance.resultRows[0]?.label).toContain('过期');
    store.bindPersistence('history', local, false);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await store.submitScenario('branNearestClearance');
    expect(fetchMock).not.toHaveBeenCalled();
    store.dispose();
  });

  it('persists auto-follow toggle and range distance with the snapshot; old snapshots read defaults', async () => {
    const values = new Map<string, string>();
    const local = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
    const fetchMock = vi.fn().mockImplementation(freshNounGroupedResponse);
    vi.stubGlobal('fetch', fetchMock);
    const store = createSpatialComputeStore({ resolveOwnerBran: () => null });
    store.bindPersistence('A', local);
    await store.submitScenario();
    store.setAutoFollowSelection(true);
    store.branRangeDistance.value = '3000';

    const snapshot = store.captureSnapshot();
    expect(snapshot.autoFollowSelection).toBe(true);
    expect(snapshot.rangeDistanceMm).toBe(3000);

    // 旧快照缺两格：不抛错、按缺省读（false / '5000'）
    const legacy = { ...snapshot } as Record<string, unknown>;
    delete legacy.autoFollowSelection;
    delete legacy.rangeDistanceMm;
    store.prepareSnapshotRestore(legacy)();
    expect(store.autoFollowSelection.value).toBe(false);
    expect(store.branRangeDistance.value).toBe('5000');

    store.setAutoFollowSelection(true);
    store.branRangeDistance.value = '3000';
    store.prepareSnapshotRestore(snapshot)();
    expect(store.autoFollowSelection.value).toBe(true);
    expect(store.branRangeDistance.value).toBe('3000');
    // 恢复不触发查询：fetch 仍只有 submit 那一次
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 型不对的两格照样打回
    expect(() => store.prepareSnapshotRestore({ ...snapshot, autoFollowSelection: 'yes' })).toThrow('格式无效');
    expect(() => store.prepareSnapshotRestore({ ...snapshot, rangeDistanceMm: 0 })).toThrow('格式无效');
    store.dispose();
  });

  it('只改跟随开关或显示范围也立即保存，编辑中的非法半径不冲掉上次有效值', () => {
    let raw = '';
    const store = createSpatialComputeStore({ resolveOwnerBran: () => null });
    store.bindPersistence('A', { getItem: () => null, setItem: (_, value) => { raw = value; } });
    store.setAutoFollowSelection(true);
    expect(JSON.parse(raw).data.autoFollowSelection).toBe(true);
    store.branRangeDistance.value = '800';
    expect(JSON.parse(raw).data.rangeDistanceMm).toBe(800);
    for (const invalid of ['', '-1', 'NaN', '100001']) {
      store.branRangeDistance.value = invalid;
      expect(JSON.parse(raw).data.rangeDistanceMm).toBe(800);
    }
    store.setAutoFollowSelection(false);
    expect(JSON.parse(raw).data.autoFollowSelection).toBe(false);
    store.dispose();
  });

  it('恢复查询表单只接受已知输入字段，忽略旧数据夹带的运行状态', () => {
    const store = createSpatialComputeStore();
    const saved = store.captureSnapshot();
    store.prepareSnapshotRestore({
      ...saved,
      inputs: { ...saved.inputs, loading: true, refiningKeys: ['old'], error: 'old' },
    })();
    expect(store.currentScenarioState.value).toMatchObject({ loading: false, refiningKeys: [], error: '' });
    store.dispose();
  });

  it('兼容数字输入框写入的旧版半径和角度，后续只保存字符串', async () => {
    const store = createSpatialComputeStore();
    vi.stubGlobal('fetch', vi.fn().mockImplementation(freshNounGroupedResponse));
    await store.submitScenario();
    const state = store.currentScenarioState.value;
    Object.assign(state, { structuralAngleDeg: 7.5, searchRadius: 4300 });
    const current = store.captureSnapshot();
    expect(current.inputs).toMatchObject({ structuralAngleDeg: '7.5', searchRadius: '4300' });
    const legacy = { ...current, inputs: { ...current.inputs, structuralAngleDeg: 0, searchRadius: 3200 } };
    store.prepareSnapshotRestore(legacy)();
    expect(state).toMatchObject({ structuralAngleDeg: '0', searchRadius: '3200' });
    expect(state.resultRows).toHaveLength(6);
    expect(legacy.inputs.searchRadius).toBe(3200);
    expect(() => store.prepareSnapshotRestore({ ...legacy, inputs: { ...legacy.inputs, searchRadius: null } })).toThrow();
    store.dispose();
  });

  it('rejects missing precision metadata and keeps the original snapshot intact', async () => {
    const values = new Map<string, string>();
    const local = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
    const store = createSpatialComputeStore();
    store.bindPersistence('A', local);
    vi.stubGlobal('fetch', vi.fn().mockImplementation(freshNounGroupedResponse));
    await store.submitScenario('branNearestClearance');
    store.detachPersistence();
    const key = 'plant3d-bran-clearance-v1:A';
    const broken = JSON.parse(values.get(key)!);
    broken.data.candidateProvenance['WALL:24381_1'] = {};
    const raw = JSON.stringify(broken);
    values.set(key, raw);
    store.bindPersistence('A', local);
    expect(store.persistenceError.value).toContain('精度');
    expect(store.persistRecords()).toBe(false);
    expect(values.get(key)).toBe(raw);
    store.dispose();
  });

  it.each(['wall', 'column'] as const)('queries the independent %s structure preset group and preserves warnings', async (category) => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ ...nounGroupedResponse, warnings: ['unclassified sections'] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const store = createSpatialComputeStore();
    store.currentScenarioState.value.structureCategory = category;
    store.currentScenarioState.value.structuralAngleDeg = '3';
    await store.submitScenario();
    const query = new URL(String(fetchMock.mock.calls[0]?.[0]), 'http://localhost').searchParams;
    expect(query.get('group_by')).toBe('target_groups');
    expect(query.get('target_groups')).toBe(category);
    expect(query.get('structural_angle_deg')).toBe('3');
    expect(store.currentScenarioState.value.warnings).toEqual(['unclassified sections']);
  });

  it.each([
    ['beam', 'SCTN,GENSEC,BEAM'],
    ['slab', 'FLOOR,SLAB'],
  ] as const)('maps %s category to group_by=noun + target_nouns=%s for backend contract compatibility', async (category, expectedNouns) => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ ...nounGroupedResponse, warnings: ['mapped'] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const store = createSpatialComputeStore();
    store.currentScenarioState.value.structureCategory = category;
    await store.submitScenario();
    const query = new URL(String(fetchMock.mock.calls[0]?.[0]), 'http://localhost').searchParams;
    expect(query.get('group_by')).toBe('noun');
    expect(query.get('target_groups')).toBeNull();
    expect(query.get('target_nouns')).toBe(expectedNouns);
    expect(store.currentScenarioState.value.warnings).toEqual(['mapped']);
  });

  it('tolerates minor floating-point rounding drift (<= 1e-3 mm) between label_mm and distance_mm during snapshot restore', async () => {
    const store = createSpatialComputeStore();
    vi.stubGlobal('fetch', vi.fn().mockImplementation(freshNounGroupedResponse));
    await store.submitScenario('branNearestClearance');
    const snapshot = store.captureSnapshot() as {
      branGroups: { candidates: { distance_mm: number; annotation: { label_mm: number } }[] }[];
    };
    snapshot.branGroups[0]!.candidates[0]!.annotation.label_mm =
      snapshot.branGroups[0]!.candidates[0]!.distance_mm + 0.0004;
    expect(() => store.prepareSnapshotRestore(snapshot)).not.toThrow();

    snapshot.branGroups[0]!.candidates[0]!.annotation.label_mm =
      snapshot.branGroups[0]!.candidates[0]!.distance_mm + 0.01;
    expect(() => store.prepareSnapshotRestore(snapshot)).toThrow('管道净距结果或世界坐标无效');
    store.dispose();
  });

  it('指定结构类别时不发 target_nouns（类别本身就是目标），留空白名单回到半径内全类型', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => freshNounGroupedResponse());
    vi.stubGlobal('fetch', fetchMock);
    const store = createSpatialComputeStore();
    const state = store.scenarios.branNearestClearance;

    state.structureCategory = 'wall';
    await store.submitScenario();
    let query = new URL(String(fetchMock.mock.calls[0]?.[0]), 'http://localhost').searchParams;
    expect(query.get('group_by')).toBe('target_groups');
    expect(query.get('target_groups')).toBe('wall');
    expect(query.get('target_nouns')).toBeNull();

    // 回到「指定类型集合」但清空白名单：不再带 target_nouns → 半径内全类型
    state.structureCategory = 'all';
    state.targetNouns = '  ';
    await store.submitScenario();
    query = new URL(String(fetchMock.mock.calls[1]?.[0]), 'http://localhost').searchParams;
    expect(query.get('group_by')).toBe('noun');
    expect(query.get('target_nouns')).toBeNull();

    // 自定义白名单原样发出（逗号分隔、去空白）
    state.targetNouns = 'WALL, SCTN,, FLOOR';
    await store.submitScenario();
    query = new URL(String(fetchMock.mock.calls[2]?.[0]), 'http://localhost').searchParams;
    expect(query.get('target_nouns')).toBe('WALL,SCTN,FLOOR');
    store.dispose();
  });

  const surfaceResponse = (target = '24381/1') => ({
    source: { refno: '24381/145018' }, target: { refno: target },
    success: true, unit: 'mm', method: 'surface_to_surface', accuracy_class: 'exact-surface', error_bound_mm: 0.5, warnings: [],
    result: { distance_mm: 600, intersects: false, witness: 'closest-points',
      source_leaf_refno: '24381/145019', source_point: { x: 100, y: 0, z: 0 }, target_point: { x: 100, y: 600, z: 0 } },
  });

  function responseFor(input: RequestInfo | URL) {
    return surfaceResponse(new URL(String(input), 'http://localhost').searchParams.get('target_refno')!);
  }

  it('在途修改查询条件后不再提交旧查询及精算结果', async () => {
    const fetchMock = vi.fn().mockImplementationOnce(async () => freshNounGroupedResponse())
      .mockImplementationOnce(async () => freshNounGroupedResponse())
      .mockImplementationOnce(async () => Response.json(surfaceResponse()));
    vi.stubGlobal('fetch', fetchMock);
    const store = createSpatialComputeStore();
    const state = store.currentScenarioState.value;
    const pending = store.submitScenario();
    state.excludeNouns = 'WELD';
    await pending;
    expect(state.error).toContain('重新计算');
    expect(state.resultRows).toHaveLength(0);
    await store.submitScenario();
    const task = store.refineAllListedCandidates(1);
    state.verticalNouns = 'WALL';
    await task;
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(state.candidateProvenance).toEqual({});
    expect(state.refiningKeys).toEqual([]);
    store.dispose();
  });

  it('refines using the queried source, updates both points and distance, and preserves the annotation key', async () => {
    const fetchMock = vi.fn().mockImplementationOnce(async () => freshNounGroupedResponse())
      .mockImplementationOnce(async () => new Response(JSON.stringify(surfaceResponse()), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const store = createSpatialComputeStore();
    await store.submitScenario();
    store.currentScenarioState.value.suppoRefno = 'changed_input';
    await store.refineBranCandidate('WALL:24381_1');
    const query = new URL(String(fetchMock.mock.calls[1]?.[0]), 'http://localhost').searchParams;
    expect(query.get('source_refno')).toBe('24381/145018');
    expect(query.get('target_kind')).toBe('any');
    expect(store.currentScenarioState.value.resultRows[0]).toMatchObject({ candidateKey: 'WALL:24381_1', distanceMm: 600, drawn: true });
    expect(store.currentScenarioState.value.resultRows[0]?.label).toContain('实体外表面净距');
    expect(store.currentScenarioState.value.resultRows[0]?.positionText).toContain('墙面最近点');
    expect(store.currentScenarioState.value.resultRows[0]?.positionText).toContain('Y 600.0');
    expect(store.currentScenarioState.value.annotationCandidates[0]).toMatchObject({
      provenance: { method: 'surface-to-surface', accuracyClass: 'exact-surface' },
      candidate: { annotation: { label_mm: 600, start_point: { x: 100, y: 0, z: 0 }, end_point: { x: 100, y: 600, z: 0 } } },
    });
    expect(store.currentScenarioState.value.refiningKeys).toEqual([]);
  });

  it('垂直口径候选（楼板类）行标签带「垂直高差」，精算发 vertical=1 并验收垂直 witness', async () => {
    const verticalResponse = {
      ...nounGroupedResponse,
      nearest_by_group: [
        {
          group: 'FLOOR', nouns: ['FLOOR'],
          candidates: [{
            ...nounCandidate('24381_40', 'FLOOR', 1188, 2),
            vertical: true,
            annotation: { start_point: { x: 5, y: 5, z: 100 }, end_point: { x: 5, y: 5, z: 1288 }, label_mm: 1188 },
          }],
        },
        { group: 'WALL', nouns: ['WALL'], candidates: [nounCandidate('24381_1', 'WALL', 1200.4, 3)] },
      ],
      noun_counts: { FLOOR: 2, WALL: 3 },
    };
    const verticalSurface = () => ({
      ...surfaceResponse('24381/40'),
      result: { ...surfaceResponse().result, vertical: true, witness: 'vertical-ray', distance_mm: 607 },
    });
    const fetchMock = vi.fn()
      .mockImplementationOnce(async () => new Response(JSON.stringify(verticalResponse), { status: 200 }))
      .mockImplementation(async () => new Response(JSON.stringify(verticalSurface()), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const store = createSpatialComputeStore();
    await store.submitScenario();

    const floorRow = store.currentScenarioState.value.resultRows.find(row => row.noun === 'FLOOR');
    expect(floorRow?.label).toContain('垂直高差');
    const wallRow = store.currentScenarioState.value.resultRows.find(row => row.noun === 'WALL');
    expect(wallRow?.label).not.toContain('垂直高差');

    // 楼板精算带 vertical=1，「vertical-ray」witness 正常采纳
    await store.refineBranCandidate('FLOOR:24381_40');
    const floorQuery = new URL(String(fetchMock.mock.calls[1]?.[0]), 'http://localhost').searchParams;
    expect(floorQuery.get('vertical')).toBe('true');
    expect(store.currentScenarioState.value.error).toBe('');
    expect(store.currentScenarioState.value.candidateProvenance['FLOOR:24381_40']?.method).toBe('surface-to-surface');
    expect(store.currentScenarioState.value.resultRows.find(row => row.noun === 'FLOOR')?.positionText).toBeUndefined();

    // 墙候选的精算不带 vertical
    await store.refineBranCandidate('WALL:24381_1');
    const wallQuery = new URL(String(fetchMock.mock.calls[2]?.[0]), 'http://localhost').searchParams;
    expect(wallQuery.get('vertical')).toBeNull();
  });

  it.each([
    ['vertical-ray', 'exact-surface', '网格精算'],
    ['vertical-ray-miss', 'approximate-bounds', '射线未命中'],
    ['vertical-aabb', 'approximate-bounds', '两侧包围盒'],
  ] as const)('垂直距 %s 的方法、精度、告警和重测资格在恢复后仍可辨认', async (witness, accuracyClass, label) => {
    const key = 'FLOOR:24381_40';
    const floor = { ...nounCandidate('24381_40', 'FLOOR', 1188, 2), vertical: true };
    const nearest = { success: true, nearest_by_group: [{ group: 'FLOOR', candidates: [floor] }], noun_counts: { FLOOR: 1 } };
    const response = {
      ...surfaceResponse('24381/40'), warnings: ['本条后端提示'],
      result: { ...surfaceResponse().result, vertical: true, witness, target_point: { x: 100, y: 0, z: 600 } },
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(nearest)).mockResolvedValueOnce(Response.json(response)));
    const store = createSpatialComputeStore();
    await store.submitScenario();
    await store.refineBranCandidate(key);
    const state = store.currentScenarioState.value;
    const approximate = witness !== 'vertical-ray';
    expect(state.error).toBe('');
    expect(state.resultRows[0]).toMatchObject({ approximate, warnings: expect.arrayContaining(['本条后端提示']) });
    expect(state.resultRows[0]?.label).toContain(label);
    if (approximate) expect(state.resultRows[0]?.positionText).toBeUndefined();
    else expect(state.resultRows[0]?.positionText).toContain('板底 Z 600.0');
    expect(store.refinableKeys('drawn')).toEqual(approximate ? [key] : []);
    const saved = store.captureSnapshot();
    store.prepareSnapshotRestore(saved)();
    expect(state.candidateProvenance[key]).toMatchObject({
      status: 'stale', witness, accuracyClass, warnings: expect.arrayContaining(['本条后端提示']),
    });
    expect(state.resultRows[0]?.label).toContain(label);
    expect(state.resultRows[0]?.positionText).toBeUndefined();
    expect(store.refinableKeys('drawn')).toEqual([key]);
    if (approximate) {
      expect(state.resultRows[0]?.label).not.toContain('网格精算');
      expect(state.resultRows[0]?.warnings?.join(' ')).toContain(label);
      saved.candidateProvenance[key]!.method = 'surface-to-surface';
      saved.candidateProvenance[key]!.accuracyClass = 'exact-surface';
      expect(() => store.prepareSnapshotRestore(saved)).toThrow('见证');
    } else {
      delete saved.candidateProvenance[key]!.witness;
      store.prepareSnapshotRestore(saved)();
      expect(state.resultRows[0]?.label).toContain('精度待核实');
      expect(state.resultRows[0]?.approximate).toBe(true);
    }
    store.dispose();
  });

  it('非垂直候选收到垂直 witness 时拒绝采纳（口径不一致保留估算）', async () => {
    const sneaky = {
      ...surfaceResponse(),
      result: { ...surfaceResponse().result, vertical: true, witness: 'vertical-ray' },
    };
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce(async () => freshNounGroupedResponse())
      .mockImplementationOnce(async () => new Response(JSON.stringify(sneaky), { status: 200 })));
    const store = createSpatialComputeStore();
    await store.submitScenario();
    await store.refineBranCandidate('WALL:24381_1');
    expect(store.currentScenarioState.value.resultRows[0]?.distanceMm).toBe(1200.4);
    expect(store.currentScenarioState.value.candidateProvenance['WALL:24381_1']).toBeUndefined();
    expect(store.currentScenarioState.value.error).toContain('保留包围盒估算');
  });

  it('accepts true mesh intersection (witness=aabb-overlap-center with intersects=true, distance_mm=0) and re-sorts group candidates by refined distance (D2a)', async () => {
    const intersectResponse = {
      ...surfaceResponse('24381/2'),
      result: {
        distance_mm: 0,
        intersects: true,
        witness: 'aabb-overlap-center',
        source_leaf_refno: '24381/145020',
        source_point: { x: 50, y: 50, z: 50 },
        target_point: { x: 50, y: 50, z: 50 },
      },
    };
    const farSurfaceResponse = {
      ...surfaceResponse(),
      result: {
        distance_mm: 2950,
        intersects: false,
        witness: 'closest-points',
        source_leaf_refno: '24381/145019',
        source_point: { x: 0, y: 0, z: 0 },
        target_point: { x: 0, y: 2950, z: 0 },
      },
    };
    const fetchMock = vi.fn()
      .mockImplementationOnce(async () => freshNounGroupedResponse())
      .mockImplementationOnce(async () => new Response(JSON.stringify(intersectResponse), { status: 200 }))
      .mockImplementationOnce(async () => new Response(JSON.stringify(farSurfaceResponse), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const store = createSpatialComputeStore();
    await store.submitScenario();

    // COLU:24381_2 精算证实真网格相交：靶心取 aabb-overlap-center 见证点
    await store.refineBranCandidate('COLU:24381_2');
    expect(store.currentScenarioState.value.error).toBe('');
    const confirmed = store.currentScenarioState.value.annotationCandidates.find(item => item.targetGroup === 'COLU')!;
    expect(confirmed.provenance).toMatchObject({ method: 'surface-to-surface', witness: 'aabb-overlap-center' });
    expect(confirmed.candidate.annotation).toEqual({
      start_point: intersectResponse.result.source_point, end_point: intersectResponse.result.target_point, label_mm: 0,
    });
    expect(store.currentScenarioState.value.resultRows.find(row => row.noun === 'COLU')).toMatchObject({
      confirmedIntersection: true, label: expect.stringContaining('近似定位'),
    });

    store.markBranCandidatesStale(info => info.candidateKey === 'COLU:24381_2');
    expect(store.currentScenarioState.value.resultRows.find(row => row.noun === 'COLU')).toMatchObject({
      confirmedIntersection: false, label: expect.stringContaining('过期'),
    });

    // WALL:24381_1 精算距离变为 2950mm（大于同桶 WALL:24381_11 的 2600mm）→ 桶内按升序重排，24381_11 排到 24381_1 前面
    await store.refineBranCandidate('WALL:24381_1');
    const wallRows = store.currentScenarioState.value.resultRows.filter(row => row.targetGroup === 'WALL');
    expect(wallRows.map(row => [row.refno, row.distanceMm])).toEqual([
      ['24381_11', 2600],
      ['24381_1', 2950],
    ]);
    expect(store.currentScenarioState.value.annotationCandidates.find(item => item.targetGroup === 'WALL')?.index).toBe(1);
  });

  it('keeps rows whose refined exact distance exceeds queried radius and marks exceedsRadius', async () => {
    const farExactResponse = {
      ...surfaceResponse(),
      result: {
        distance_mm: 9767.7,
        intersects: false,
        witness: 'closest-points',
        source_leaf_refno: '24381/145019',
        source_point: { x: 0, y: 0, z: 0 },
        target_point: { x: 9767.7, y: 0, z: 0 },
      },
    };
    const inRadiusResponse = {
      ...surfaceResponse('24381/2'),
      result: {
        distance_mm: 4999.9,
        intersects: false,
        witness: 'closest-points',
        source_leaf_refno: '24381/145019',
        source_point: { x: 0, y: 0, z: 0 },
        target_point: { x: 4999.9, y: 0, z: 0 },
      },
    };
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce(async () => freshNounGroupedResponse())
      .mockImplementationOnce(async () => new Response(JSON.stringify(farExactResponse), { status: 200 }))
      .mockImplementationOnce(async () => new Response(JSON.stringify(inRadiusResponse), { status: 200 })));
    const store = createSpatialComputeStore();
    store.scenarios.branNearestClearance.searchRadius = '5000';
    await store.submitScenario();
    expect(store.currentScenarioState.value.resultRows[0]?.exceedsRadius).toBe(false);

    await store.refineBranCandidate('WALL:24381_1');
    const farRow = store.currentScenarioState.value.resultRows.find((r) => r.candidateKey === 'WALL:24381_1');
    expect(farRow?.distanceMm).toBe(9767.7);
    expect(farRow?.exceedsRadius).toBe(true);

    await store.refineBranCandidate('COLU:24381_2');
    const inRadiusRow = store.currentScenarioState.value.resultRows.find((r) => r.candidateKey === 'COLU:24381_2');
    expect(inRadiusRow?.exceedsRadius).toBe(false);

    const snap = store.captureSnapshot() as Record<string, unknown>;
    expect(snap.queriedRadius).toBe(5000);
    const { queriedRadius: _legacyOmit, ...legacySnap } = snap;
    const restored = createSpatialComputeStore();
    restored.prepareSnapshotRestore(legacySnap)();
    expect(restored.scenarios.branNearestClearance.resultRows.find((r) => r.candidateKey === 'WALL:24381_1')?.exceedsRadius).toBe(true);

    const nullRadiusStore = createSpatialComputeStore();
    const emptySnap = nullRadiusStore.captureSnapshot() as Record<string, unknown>;
    expect(emptySnap.queriedRadius).toBeNull();
    const nullRestored = createSpatialComputeStore();
    nullRestored.prepareSnapshotRestore(emptySnap)();
    expect(nullRestored.scenarios.branNearestClearance.queriedRadius).toBeNull();

    const { queriedRadius: _legacyEmptyOmit, ...legacyEmptySnap } = emptySnap;
    const legacyEmptyRestored = createSpatialComputeStore();
    legacyEmptyRestored.prepareSnapshotRestore(legacyEmptySnap)();
    expect(legacyEmptyRestored.scenarios.branNearestClearance.queriedRadius).toBeNull();
    expect(legacyEmptyRestored.scenarios.branNearestClearance.searchRadius).toBe(nullRadiusStore.scenarios.branNearestClearance.searchRadius);
  });

  it.each(['placeholder', 'invalid-distance', 'invalid-point', 'too-large-error', 'no-result'])('retains estimates when refinement returns %s', async (reason) => {
    const response = surfaceResponse();
    if (reason === 'placeholder') response.result.witness = 'aabb-overlap-center';
    if (reason === 'invalid-distance') response.result.distance_mm = -1;
    if (reason === 'invalid-point') response.result.source_point.x = NaN;
    if (reason === 'too-large-error') response.error_bound_mm = 11;
    const data = reason === 'no-result' ? { ...response, result: null } : response;
    vi.stubGlobal('fetch', vi.fn().mockImplementationOnce(async () => freshNounGroupedResponse())
      .mockImplementationOnce(async () => new Response(JSON.stringify(data), { status: 200 })));
    const store = createSpatialComputeStore();
    await store.submitScenario();
    await store.refineBranCandidate('WALL:24381_1');
    expect(store.currentScenarioState.value.resultRows[0]?.distanceMm).toBe(1200.4);
    expect(store.currentScenarioState.value.candidateProvenance['WALL:24381_1']).toBeUndefined();
    expect(store.currentScenarioState.value.error).toContain('保留包围盒估算');
  });

  it('discards refinement after reset and prevents duplicate pair requests', async () => {
    let resolve!: (response: Response) => void;
    const fetchMock = vi.fn().mockImplementationOnce(async () => freshNounGroupedResponse())
      .mockImplementationOnce(() => new Promise<Response>((done) => { resolve = done; }));
    vi.stubGlobal('fetch', fetchMock);
    const store = createSpatialComputeStore();
    await store.submitScenario();
    const pending = store.refineBranCandidate('WALL:24381_1');
    await store.refineBranCandidate('WALL:24381_1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    store.resetScenario();
    resolve(new Response(JSON.stringify(surfaceResponse()), { status: 200 }));
    await pending;
    expect(store.currentScenarioState.value.resultRows).toEqual([]);
    expect(store.currentScenarioState.value.warnings).toEqual([]);
  });

  it('粗查会话与几何版本分开核对，精算任一侧回退都保留旧值，再次粗查也不清除同一对的版本', async () => {
    const key = 'WALL:24381_1';
    const nearest = () => Response.json({ ...nounGroupedResponse, model_version: { dbnum: 7997, sesno: 523 } });
    const surface = (source: number, target: number, distance: number) => Response.json({
      ...surfaceResponse(), model: { source_sesno: source, target_sesno: target },
      result: { ...surfaceResponse().result, distance_mm: distance, target_point: { x: 100, y: distance, z: 0 } },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(nearest()).mockResolvedValueOnce(surface(16, 40, 200))
      .mockResolvedValueOnce(surface(15, 41, 100)).mockResolvedValueOnce(surface(17, 39, 110))
      .mockResolvedValueOnce(surface(17, 41, 250)).mockResolvedValueOnce(nearest()).mockResolvedValueOnce(surface(16, 41, 260)));
    const store = createSpatialComputeStore();
    const state = store.currentScenarioState.value;
    await store.submitScenario();
    await store.refineBranCandidate(key);
    expect(state.error).toBe('');
    for (let i = 0; i < 2; i++) {
      await store.refineBranCandidate(key);
      expect(state.error).toContain('版本过旧');
      expect(state.resultRows[0]?.distanceMm).toBe(200);
    }
    await store.refineBranCandidate(key);
    expect(state.resultRows[0]?.distanceMm).toBe(250);
    expect(state.error).toBe('');
    await store.submitScenario();
    await store.refineBranCandidate(key);
    expect(state.error).toContain('版本过旧');
    expect(state.resultRows[0]?.approximate).toBe(true);
    store.dispose();
  });

  it('同一目标更换分组后拒绝旧版本和相交距离矛盾的回包', async () => {
    const store = createSpatialComputeStore();
    const state = store.currentScenarioState.value;
    const wall = nounGroupedResponse.nearest_by_group.find(group => group.group === 'WALL')!;
    const exact = (sesno: number, intersects = false) => Response.json({
      ...surfaceResponse(), model: { source_sesno: sesno, target_sesno: 7 },
      result: { ...surfaceResponse().result, intersects },
    });
    vi.stubGlobal('fetch', vi.fn().mockImplementationOnce(freshNounGroupedResponse)
      .mockResolvedValueOnce(exact(10))
      .mockResolvedValueOnce(Response.json({ ...nounGroupedResponse, nearest_by_group: [{ ...wall, group: 'wall' }] }))
      .mockResolvedValueOnce(exact(9)).mockResolvedValueOnce(exact(11, true)));
    await store.submitScenario();
    await store.refineBranCandidate('WALL:24381_1');
    expect(state.error).toBe('');
    state.structureCategory = 'wall';
    await store.submitScenario();
    await store.refineBranCandidate('wall:24381_1');
    expect(state.error).toContain('版本过旧');
    await store.refineBranCandidate('wall:24381_1');
    expect(state.error).toContain('无法精算');
    expect(state.resultRows[0]?.confirmedIntersection).toBeFalsy();
    store.dispose();
  });

  it('连续取最新使在途重测分别作废，旧请求收尾不清新请求或未变候选', async () => {
    const key = 'WALL:24381_1';
    const replies: (() => void)[] = [];
    vi.stubGlobal('fetch', vi.fn().mockImplementationOnce(freshNounGroupedResponse)
      .mockImplementation((url: string) => new Promise<Response>(resolve => { replies.push(() => resolve(Response.json(responseFor(url)))); })));
    const store = createSpatialComputeStore();
    await store.submitScenario();
    const state = store.currentScenarioState.value;
    const first = store.refineBranCandidate(key);
    const other = store.refineBranCandidate('SCTN:24381_3');
    const mark = () => store.markBranCandidatesStale(info => info.candidateKey === key);
    expect(mark()).toEqual([key]);
    const second = store.refineBranCandidate(key);
    expect(mark()).toEqual([]);
    const third = store.refineBranCandidate(key);
    replies.slice(0, 3).forEach(resolve => resolve());
    await Promise.all([first, other, second]);
    expect(state.candidateProvenance[key]?.status).toBe('stale');
    expect(state.candidateProvenance['SCTN:24381_3']?.status).toBe('current');
    expect(state.refiningKeys).toEqual([key]);
    replies[3]!();
    await third;
    expect(state.candidateProvenance[key]?.status).toBe('current');
    expect(state.refiningKeys).toEqual([]);
    store.dispose();
  });

  it('精算列表覆盖已勾选桶的未标注项，跳过排队期间撤下的目标，允许重测已过期精算', async () => {
    let release!: () => void;
    const fetchMock = vi.fn().mockImplementationOnce(freshNounGroupedResponse)
      .mockImplementationOnce(() => new Promise<Response>(resolve => { release = () => resolve(Response.json(surfaceResponse())); }))
      .mockImplementation((url: string) => Response.json(responseFor(url)));
    vi.stubGlobal('fetch', fetchMock);
    const store = createSpatialComputeStore();
    await store.submitScenario();
    store.toggleBranNounFacet('SCTN');
    const state = store.currentScenarioState.value;
    const drawn = [...state.drawnCandidateKeys];
    expect(store.refinableKeys('listed')).toHaveLength(3);
    const pending = store.refineAllListedCandidates(1);
    spatialComputeMissingRefnos.value = new Set(['24381_2']);
    store.markBranCandidatesStale(info => info.candidateRefno === '24381_2');
    release();
    await pending;
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(state.candidateProvenance['WALL:24381_11']?.accuracyClass).toBe('exact-surface');
    expect(state.drawnCandidateKeys).toEqual(drawn);
    expect(store.refinableKeys('listed')).toEqual([]);
    store.markBranCandidatesStale(info => info.candidateRefno === '24381_1');
    await store.refineAllDrawnCandidates();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(state.candidateProvenance['WALL:24381_1']?.status).toBe('current');
    expect(state.candidateProvenance['COLU:24381_2']?.status).toBe('stale');
    store.dispose();
  });

  it('refine-all upgrades every drawn candidate, honoring the concurrency cap', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const refineCalls: string[] = [];
    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/nearest-clearance')) return freshNounGroupedResponse();
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      refineCalls.push(new URL(url, 'http://localhost').searchParams.get('target_refno') ?? '');
      await new Promise((resolve) => setTimeout(resolve, 0));
      inFlight -= 1;
      return Response.json(responseFor(input));
    });
    vi.stubGlobal('fetch', fetchMock);
    const store = createSpatialComputeStore();
    await store.submitScenario();

    await store.refineAllDrawnCandidates(2);

    expect(maxInFlight).toBeLessThanOrEqual(2);
    expect(refineCalls.sort()).toEqual(['24381/1', '24381/2', '24381/3'].sort());
    expect(store.refineAllProgress).toEqual({ done: 3, total: 3 });
    expect(store.refiningAll.value).toBe(false);
    for (const item of store.currentScenarioState.value.annotationCandidates) {
      expect(item.provenance?.method).toBe('surface-to-surface');
    }
  });

  it('refine-all skips already-refined candidates and a second run is a no-op', async () => {
    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) =>
      String(input).includes('/nearest-clearance')
        ? freshNounGroupedResponse()
        : Response.json(responseFor(input)));
    vi.stubGlobal('fetch', fetchMock);
    const store = createSpatialComputeStore();
    await store.submitScenario();
    await store.refineBranCandidate('WALL:24381_1');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await store.refineAllDrawnCandidates();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(store.refineAllProgress).toEqual({ done: 2, total: 2 });

    await store.refineAllDrawnCandidates();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('refine-all stops the queue on cancel and on reset', async () => {
    for (const stop of ['cancel', 'reset'] as const) {
      const resolvers: (() => void)[] = [];
      const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) =>
        String(input).includes('/nearest-clearance')
          ? freshNounGroupedResponse()
          : new Promise<Response>((done) => { resolvers.push(() => done(new Response(JSON.stringify(surfaceResponse()), { status: 200 }))); }));
      vi.stubGlobal('fetch', fetchMock);
      const store = createSpatialComputeStore();
      await store.submitScenario();

      const pending = store.refineAllDrawnCandidates(1);
      while (resolvers.length === 0) await new Promise((resolve) => setTimeout(resolve, 0));
      resolvers[0]!();
      if (stop === 'cancel') store.cancelRefineAllDrawn();
      else store.resetScenario();
      await pending;

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(store.refineAllProgress.done).toBe(1);
      expect(store.refineAllProgress.total).toBe(3);
      expect(store.refiningAll.value).toBe(false);
      store.dispose();
    }
  });

  it('切换查询后旧批次的结束回调不改写新批次进度或开关', async () => {
    const replies: (() => void)[] = [];
    vi.stubGlobal('fetch', vi.fn((url: RequestInfo | URL) => String(url).includes('/nearest-clearance')
      ? freshNounGroupedResponse()
      : new Promise<Response>(resolve => { replies.push(() => resolve(Response.json(surfaceResponse()))); })));
    const store = createSpatialComputeStore();
    await store.submitScenario();
    const first = store.refineAllDrawnCandidates(1);
    await store.submitScenario();
    const second = store.refineAllListedCandidates(1);
    replies[0]!();
    await first;
    expect(store.refiningAll.value).toBe(true);
    expect(store.refineAllProgress).toEqual({ done: 0, total: 6 });
    store.cancelRefineAllDrawn();
    replies[1]!();
    await second;
    expect(store.refiningAll.value).toBe(false);
    expect(store.refineAllProgress.done).toBe(1);
    store.dispose();
  });

  it('typed exclude_nouns are trimmed and sent; empty field sends none', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => freshNounGroupedResponse());
    vi.stubGlobal('fetch', fetchMock);
    const store = createSpatialComputeStore();
    const state = store.scenarios.branNearestClearance;

    state.excludeNouns = ' weld , TUBI,';
    await store.submitScenario('branNearestClearance');
    expect(new URL(String(fetchMock.mock.calls[0]?.[0]), 'http://localhost').searchParams.get('exclude_nouns')).toBe('weld,TUBI');

    state.excludeNouns = '';
    await store.submitScenario('branNearestClearance');
    expect(new URL(String(fetchMock.mock.calls[1]?.[0]), 'http://localhost').searchParams.has('exclude_nouns')).toBe(false);
  });

  it('unchecking a noun facet drops that bucket from rows and annotations without refetching; re-checking restores it', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(nounGroupedResponse), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const store = createSpatialComputeStore();
    const state = store.scenarios.branNearestClearance;
    await store.submitScenario('branNearestClearance');

    store.toggleBranNounFacet('SCTN');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(state.nounFacets.find((facet) => facet.noun === 'SCTN')?.selected).toBe(false);
    expect(state.resultRows.map((row) => row.noun)).toEqual(['WALL', 'WALL', 'COLU']);
    expect(state.annotationCandidates.map((item) => item.targetGroup)).toEqual(['WALL', 'COLU']);

    store.setAllBranNounFacets(false);
    expect(state.resultRows).toEqual([]);
    expect(state.annotationCandidates).toEqual([]);
    // 分桶原文还在，勾回来不用重新请求
    expect(state.branGroups).toHaveLength(3);

    store.setAllBranNounFacets(true);
    expect(state.resultRows).toHaveLength(6);
    expect(state.annotationCandidates).toHaveLength(3);
    // 未知类型忽略
    store.toggleBranNounFacet('NOPE');
    expect(state.annotationCandidates).toHaveLength(3);
  });

  it('per-candidate draw toggle adds / removes a dimension candidate; a hidden bucket keeps its toggles but does not draw', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => freshNounGroupedResponse());
    vi.stubGlobal('fetch', fetchMock);
    const store = createSpatialComputeStore();
    const state = store.scenarios.branNearestClearance;
    await store.submitScenario('branNearestClearance');

    store.toggleBranCandidateDrawn('SCTN:24381_31');
    expect(state.resultRows.find((row) => row.refno === '24381_31')?.drawn).toBe(true);
    expect(state.annotationCandidates.map((item) => [item.candidate.refno, item.index])).toEqual([
      ['24381_1', 0], ['24381_2', 0], ['24381_3', 0], ['24381_31', 1],
    ]);

    store.toggleBranCandidateDrawn('SCTN:24381_3');
    expect(state.annotationCandidates.map((item) => item.candidate.refno)).toEqual(['24381_1', '24381_2', '24381_31']);

    store.toggleBranNounFacet('SCTN');
    expect(state.annotationCandidates.map((item) => item.candidate.refno)).toEqual(['24381_1', '24381_2']);
    store.toggleBranNounFacet('SCTN');
    expect(state.annotationCandidates.map((item) => item.candidate.refno)).toEqual(['24381_1', '24381_2', '24381_31']);

    // 重新计算：facet 与标注开关回到默认（全选、每类最近 1 条）
    await store.submitScenario('branNearestClearance');
    expect(state.drawnCandidateKeys).toEqual(['WALL:24381_1', 'COLU:24381_2', 'SCTN:24381_3']);
    expect(state.annotationCandidates).toHaveLength(3);
  });

  describe('clearance contract (#65)', () => {
    const v1Envelope = (overrides: Record<string, unknown> = {}) => ({
      ...nounGroupedResponse,
      unit: 'mm',
      distance_method: 'centerline_surface_aabb_clearance_mm',
      accuracy_class: 'approximate-aabb',
      model_version: { dbnum: 24381, sesno: 812 },
      truncated_candidates: false,
      warnings: ['approximate_aabb: 目标侧按包围盒量距'],
      ...overrides,
    });

    it('surfaces approximate / truncated warnings as degraded labels', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(v1Envelope({
        truncated_candidates: true,
        warnings: ['approximate_aabb: 目标侧按包围盒量距', 'truncated_candidates: 超过扫描上限', 'other: note'],
      })), { status: 200 })));
      const store = createSpatialComputeStore();
      await store.submitScenario('branNearestClearance');
      expect(store.currentScenarioState.value.error).toBe('');
      expect(store.currentWarningSummary.value.degraded).toHaveLength(2);
      expect(store.currentWarningSummary.value.other).toEqual(['other: note']);
      store.dispose();
    });

    it('rejects a v1 response that labels box distances as exact', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(v1Envelope({
        accuracy_class: 'exact-surface',
      })), { status: 200 })));
      const store = createSpatialComputeStore();
      await store.submitScenario('branNearestClearance');
      const state = store.scenarios.branNearestClearance;
      expect(state.error).toBe('净距精度信息有误');
      expect(state.resultRows).toEqual([]);
      store.dispose();
    });

    it('drops an answer from an older model session than one already shown for the same BRAN', async () => {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(new Response(JSON.stringify(v1Envelope()), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify(v1Envelope({ model_version: { dbnum: 24381, sesno: 811 } })), { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);
      const store = createSpatialComputeStore();
      const state = store.scenarios.branNearestClearance;
      await store.submitScenario('branNearestClearance');
      expect(state.resultRows.length).toBeGreaterThan(0);
      await store.submitScenario('branNearestClearance');
      expect(state.error).toContain('已忽略旧版结果');
      expect(state.resultRows).toEqual([]);
      store.dispose();
    });

    it('aborts the in-flight query when a newer one starts', async () => {
      const signals: AbortSignal[] = [];
      let resolveB!: (value: Response) => void;
      const fetchMock = vi.fn()
        .mockImplementationOnce((_url: string, init: RequestInit) => {
          signals.push(init.signal!);
          return new Promise<Response>((_, reject) => {
            init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          });
        })
        .mockImplementationOnce((_url: string, init: RequestInit) => {
          signals.push(init.signal!);
          return new Promise<Response>((resolve) => { resolveB = resolve; });
        });
      vi.stubGlobal('fetch', fetchMock);
      const store = createSpatialComputeStore();
      const state = store.scenarios.branNearestClearance;
      const requestA = store.submitScenario('branNearestClearance');
      await vi.waitFor(() => expect(signals).toHaveLength(1));
      const requestB = store.submitScenario('branNearestClearance');
      await vi.waitFor(() => expect(signals).toHaveLength(2));
      expect(signals[0]!.aborted).toBe(true);
      resolveB(new Response(JSON.stringify(v1Envelope()), { status: 200 }));
      await Promise.all([requestA, requestB]);
      expect(state.error).toBe('');
      expect(state.resultRows.length).toBeGreaterThan(0);
      store.dispose();
    });
  });

  it('also supports legacy object-shaped nearest_by_group responses', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        success: true,
        nearest_by_group: {
          wall: [{
            refno: '24381_3',
            noun: 'STWALL',
            distance_mm: 99,
          }],
        },
      }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);
    const store = createSpatialComputeStore();

    await store.submitScenario('branNearestClearance');

    const state = store.scenarios.branNearestClearance;
    expect(state.resultRows).toEqual([
      expect.objectContaining({
        refno: '24381_3',
        noun: 'STWALL',
        targetGroup: 'wall',
        distanceMm: 99,
        drawn: true,
      }),
    ]);
    expect(state.annotationCandidates[0]?.targetGroup).toBe('wall');
    // 老响应没有 noun_counts：count 退回桶内条数
    expect(state.nounFacets).toEqual([{ noun: 'wall', count: 1, selected: true }]);
  });

  it('parses success false as nearest-clearance error and clears stale payloads', async () => {
    const responses = [
      { success: true, nearest_by_group: { wall: [{ refno: 'old', noun: 'WALL', distance_mm: 1 }] } },
      { success: false, error: 'missing BRAN centerline data' },
    ];
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(responses[0]), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(responses[1]), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const store = createSpatialComputeStore();
    const state = store.scenarios.branNearestClearance;

    await store.submitScenario('branNearestClearance');
    expect(state.resultRows).toHaveLength(1);
    expect(state.annotationCandidates).toHaveLength(1);

    await store.submitScenario('branNearestClearance');
    expect(state.error).toBe('缺少管道中心线');
    expect(state.resultRows).toEqual([]);
    expect(state.annotationCandidates).toEqual([]);
  });

  it('does not allow an older slower response to overwrite newer rows', async () => {
    let resolveA!: (value: Response) => void;
    let resolveB!: (value: Response) => void;
    const fetchMock = vi.fn()
      .mockReturnValueOnce(new Promise<Response>((resolve) => { resolveA = resolve; }))
      .mockReturnValueOnce(new Promise<Response>((resolve) => { resolveB = resolve; }));
    vi.stubGlobal('fetch', fetchMock);
    const store = createSpatialComputeStore();
    const state = store.scenarios.branNearestClearance;

    const requestA = store.submitScenario('branNearestClearance');
    const requestB = store.submitScenario('branNearestClearance');
    resolveB(new Response(JSON.stringify({
      success: true,
      nearest_by_group: { column: [{ refno: 'new', noun: 'COLU', distance_mm: 2 }] },
    }), { status: 200 }));
    await requestB;
    resolveA(new Response(JSON.stringify({
      success: true,
      nearest_by_group: { wall: [{ refno: 'old', noun: 'WALL', distance_mm: 1 }] },
    }), { status: 200 }));
    await requestA;

    expect(state.resultRows).toHaveLength(1);
    expect(state.resultRows[0]?.refno).toBe('new');
    expect(state.annotationCandidates[0]?.candidate.refno).toBe('new');
  });

  describe('gen-model-v1 source routes to /api/v1/spatial/nearest-clearance', () => {
    const v1Candidate = (refno: string, noun: string, distance: number) => ({
      refno,
      noun,
      dbnum: 24381,
      distance_mm: distance,
      intersects: distance === 0,
      aabb: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
      nearest: {
        source_segment_refno: '24381_145019~24381_145020',
        source_segment_order: 2,
        source_point: { x: 1, y: 2, z: 3 },
        target_point: { x: 4, y: 5, z: 6 },
        vector: { dx: 3, dy: 3, dz: 3 },
      },
      annotation: { start_point: { x: 1, y: 2, z: 3 }, end_point: { x: 4, y: 5, z: 6 }, label_mm: distance },
    });

    const v1Response = {
      success: true,
      source: {
        kind: 'bran_centerline',
        refno: '24381_145018',
        dbnum: 24381,
        aabb: null,
        segment_count: 12,
        centerline_bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 9, y: 9, z: 9 } },
        outside_diameter_mm: null,
      },
      distance_method: 'centerline_aabb_clearance_mm',
      unit: 'mm',
      query_bbox: null,
      resolved_filters: {
        target_nouns: [],
        target_groups: [],
        group_by: 'noun',
        structural_angle_deg: '5',
        exclude_nouns: ['ATTA', 'WELD'],
        scope: 'all_loaded',
        dbnums: null,
        radius: 1500,
        max_per_group: 3,
        include_self: false,
        surface: false,
      },
      nearest_by_group: [
        { group: 'WALL', nouns: ['WALL'], candidates: [v1Candidate('24381_7', 'WALL', 812.5), v1Candidate('24381_8', 'WALL', 1499)] },
        { group: 'SCTN', nouns: ['SCTN'], candidates: [v1Candidate('24381_9', 'SCTN', 830)] },
      ],
      noun_counts: { WALL: 3, SCTN: 7 },
      excluded_self_members: 5,
      warnings: [],
      spatial_state: 'ready',
      coverage: 'global-tree',
    };

    it('sends the panel fields as v1 query params (refno as a/b, group_by=noun, max_per_group) and builds the facet', async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(v1Response), { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);
      const store = createSpatialComputeStore();
      const state = store.scenarios.branNearestClearance;
      state.suppoRefno = 'pe:<24381/145018>';
      state.searchRadius = '1500';

      await store.submitScenario('branNearestClearance');

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const url = new URL(String(fetchMock.mock.calls[0]?.[0]), 'http://localhost');
      expect(url.pathname).toBe('/api/v1/spatial/nearest-clearance');
      expect(Object.fromEntries(url.searchParams)).toEqual({
        source_refno: '24381/145018',
        source_mode: 'bran_centerline',
        group_by: 'noun',
        target_nouns: 'WALL,PANE,GWALL,STWALL,FLOOR,COLU,SCTN,GENSEC',
        vertical_nouns: 'FLOOR',
        structural_angle_deg: '5',
        exclude_nouns: 'WELD,ATTA',
        radius: '1500',
        scope: 'all_loaded',
        max_per_group: '3',
        surface: 'true',
      });
      expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('GET');

      expect(state.error).toBe('');
      expect(state.nounFacets).toEqual([
        { noun: 'WALL', count: 3, selected: true },
        { noun: 'SCTN', count: 7, selected: true },
      ]);
      expect(state.excludedSelfMembers).toBe(5);
      expect(state.resultRows.map((row) => [row.refno, row.noun, row.drawn])).toEqual([
        ['24381_7', 'WALL', true],
        ['24381_8', 'WALL', false],
        ['24381_9', 'SCTN', true],
      ]);
      expect(state.resultRows[0]).toEqual(expect.objectContaining({
        targetGroup: 'WALL',
        distanceMm: 812.5,
        sourceSegmentRefno: '24381_145019~24381_145020',
        sourceSegmentOrder: 2,
      }));
      expect(state.annotationCandidates.map((item) => item.candidate.refno)).toEqual(['24381_7', '24381_9']);
      expect(state.annotationCandidates[0]?.candidate.annotation?.label_mm).toBe(812.5);
      expect(JSON.parse(state.responseText)).toMatchObject({ noun_counts: { WALL: 3, SCTN: 7 }, excluded_self_members: 5 });
    });

    it('surfaces the v1 error envelope message (422: source is not a BRAN) and clears stale rows', async () => {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(new Response(JSON.stringify(v1Response), { status: 200 }))
        .mockResolvedValueOnce(new Response(
          JSON.stringify({ code: 'precondition', message: '24381_145018 不是 BRAN，不能按中心线量距', detail: null }),
          { status: 422, headers: { 'Content-Type': 'application/json' } },
        ));
      vi.stubGlobal('fetch', fetchMock);
      const store = createSpatialComputeStore();
      const state = store.scenarios.branNearestClearance;

      await store.submitScenario('branNearestClearance');
      expect(state.resultRows).toHaveLength(3);
      expect(state.nounFacets).toHaveLength(2);

      await store.submitScenario('branNearestClearance');
      expect(state.error).toBe('24381_145018 不是管道分支，无法沿中心线测量');
      expect(state.resultRows).toEqual([]);
      expect(state.annotationCandidates).toEqual([]);
      expect(state.nounFacets).toEqual([]);
      expect(state.branGroups).toEqual([]);
      expect(state.responseText).toBe('');
      expect(state.loading).toBe(false);
    });

    it('warns when requested vertical_nouns are not echoed in resolved_filters, and stays silent when echoed or empty', async () => {
      const responseWithoutVertical = {
        ...v1Response,
        resolved_filters: { ...v1Response.resolved_filters },
      };
      const responseWithVertical = {
        ...v1Response,
        resolved_filters: { ...v1Response.resolved_filters, vertical_nouns: ['FLOOR'] },
      };
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(new Response(JSON.stringify(responseWithoutVertical), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify(responseWithVertical), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify(responseWithoutVertical), { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);

      const store = createSpatialComputeStore();
      const state = store.scenarios.branNearestClearance;
      state.suppoRefno = '24381_145018';
      state.verticalNouns = 'FLOOR';

      await store.submitScenario('branNearestClearance');
      expect(state.warnings.some((w) => w.includes('未按高差计算') && w.includes('FLOOR'))).toBe(true);

      await store.submitScenario('branNearestClearance');
      expect(state.warnings.some((w) => w.includes('未按高差计算'))).toBe(false);

      state.verticalNouns = '';
      await store.submitScenario('branNearestClearance');
      expect(state.warnings.some((w) => w.includes('未按高差计算'))).toBe(false);
    });

    it('deduplicates repeated vertical_nouns tokens when omitted from resolved_filters', async () => {
      const responseWithoutVertical = {
        ...v1Response,
        resolved_filters: { ...v1Response.resolved_filters },
      };
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(new Response(JSON.stringify(responseWithoutVertical), { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);

      const store = createSpatialComputeStore();
      const state = store.scenarios.branNearestClearance;
      state.suppoRefno = '24381_145018';
      state.verticalNouns = 'FLOOR, floor';

      await store.submitScenario('branNearestClearance');
      const warn = state.warnings.find((w) => w.includes('未按高差计算'));
      expect(warn).toBe('FLOOR 未按高差计算，仍采用三维最近距');
    });
  });

  it('normalizes BRAN refno inputs for compute state', () => {
    expect(normalizeBranComputeRefno('24381_145018')).toBe('24381_145018');
    expect(normalizeBranComputeRefno('24381/145018')).toBe('24381_145018');
    expect(normalizeBranComputeRefno('<24381/145018>')).toBe('24381_145018');
    expect(normalizeBranComputeRefno('=24381,145018')).toBe('24381_145018');
  });
});

describe('useSpatialCompute 跟随选中自动计算（autoFollowSelection）', () => {
  /** createSpatialComputeStore 直连出来的 store 不走单例 reset，逐一 dispose 才不串用例。 */
  const createdStores: ReturnType<typeof createSpatialComputeStore>[] = [];

  beforeEach(() => {
    vi.restoreAllMocks();
    resetSpatialComputeStore();
    createdStores.length = 0;
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const store of createdStores.splice(0)) store.dispose();
    (await selectedRefnoProbe()).value = null;
    resetSpatialComputeStore();
  });

  function makeStore(options: Parameters<typeof createSpatialComputeStore>[0]) {
    const store = createSpatialComputeStore(options);
    createdStores.push(store);
    return store;
  }

  async function selectedRefnoProbe(): Promise<{ value: string | null }> {
    const module = await import('@/composables/useSelectionStore');
    return (module as unknown as { __selectedRefno: { value: string | null } }).__selectedRefno;
  }

  /** 每次调用新建 Response——同一个 body 只能消费一次。 */
  function stubAutoFetch() {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify(autoResponse), { status: 200 })));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  function autoCandidate(refno: string, noun: string, distance: number) {
    return {
      refno,
      noun,
      distance_mm: distance,
      intersects: false,
      nearest: {
        source_segment_refno: '24381_145001',
        source_segment_order: 1,
        source_point: { x: 0, y: 0, z: 0 },
        target_point: { x: 1, y: 0, z: 0 },
        vector: { dx: 1, dy: 0, dz: 0 },
      },
      annotation: { start_point: { x: 0, y: 0, z: 0 }, end_point: { x: 1, y: 0, z: 0 }, label_mm: distance },
    };
  }

  const autoResponse = {
    success: true,
    nearest_by_group: [
      { group: 'WALL', nouns: ['WALL'], candidates: [autoCandidate('24381_1', 'WALL', 1200)] },
      { group: 'SCTN', nouns: ['SCTN'], candidates: [autoCandidate('24381_3', 'SCTN', 830)] },
    ],
    noun_counts: { WALL: 1, SCTN: 1 },
    excluded_self_members: 0,
  };

  it('打开开关且当前选中是管件：解到所属 BRAN 立即查询，默认标注每类最近一条', async () => {
    const fetchMock = stubAutoFetch();
    const selected = await selectedRefnoProbe();
    selected.value = '24381_777';
    const store = makeStore({
      resolveOwnerBran: (refno) => (refno === '24381_777' ? '24381_145018' : null),
      autoFollowDebounceMs: 0,
    });

    store.setAutoFollowSelection(true);

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]), 'http://localhost');
    expect(url.pathname).toBe('/api/v1/spatial/nearest-clearance');
    expect(url.searchParams.get('source_refno')).toBe('24381/145018');
    const state = store.scenarios.branNearestClearance;
    expect(state.suppoRefno).toBe('24381_145018');
    expect(state.queriedSourceRefno).toBe('24381_145018');
    // 每类默认画最近 1 条 → annotationCandidates 各桶 1 条
    expect(state.drawnCandidateKeys).toEqual(['WALL:24381_1', 'SCTN:24381_3']);
    expect(state.annotationCandidates).toHaveLength(2);
  });

  it('自动跟随失败后再次选择同一管道可以重试', async () => {
    const selected = await selectedRefnoProbe();
    const fetchMock = stubAutoFetch().mockRejectedValueOnce(new Error('offline'));
    const store = makeStore({ resolveOwnerBran: refno => refno, autoFollowDebounceMs: 0 });
    selected.value = '24381_145018';
    store.setAutoFollowSelection(true);
    await vi.waitFor(() => expect(store.currentScenarioState.value.error).not.toBe(''));
    selected.value = null;
    selected.value = '24381_145018';
    await vi.waitFor(() => expect(store.currentScenarioState.value.queriedSourceRefno).toBe('24381_145018'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('开着开关时：同一根 BRAN 的构件不重复查，非 BRAN 不清结果，换 BRAN 才重查', async () => {
    const fetchMock = stubAutoFetch();
    const selected = await selectedRefnoProbe();
    const branOf: Record<string, string | null> = {
      pipe_a: '24381_145018',
      pipe_a2: '24381_145018',
      pipe_b: '24381_999999',
      wall_1: null,
    };
    const store = makeStore({
      resolveOwnerBran: (refno) => branOf[refno] ?? null,
      autoFollowDebounceMs: 0,
    });
    store.setAutoFollowSelection(true);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(fetchMock).not.toHaveBeenCalled();

    selected.value = 'pipe_a';
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(store.scenarios.branNearestClearance.queriedSourceRefno).toBe('24381_145018');

    selected.value = 'pipe_a2';
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    selected.value = 'wall_1';
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(store.scenarios.branNearestClearance.resultRows.length).toBeGreaterThan(0);

    selected.value = 'pipe_b';
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const url = new URL(String(fetchMock.mock.calls[1]?.[0]), 'http://localhost');
    expect(url.searchParams.get('source_refno')).toBe('24381/999999');
    await vi.waitFor(() => expect(store.scenarios.branNearestClearance.queriedSourceRefno).toBe('24381_999999'));
  });

  it('关掉开关后选中 BRAN 不再自动查询', async () => {
    const fetchMock = stubAutoFetch();
    const selected = await selectedRefnoProbe();
    const store = makeStore({
      resolveOwnerBran: (refno) => (refno.startsWith('pipe') ? '24381_145018' : null),
      autoFollowDebounceMs: 0,
    });
    store.setAutoFollowSelection(true);
    selected.value = 'pipe_a';
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    store.setAutoFollowSelection(false);
    selected.value = 'pipe_b';
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('新批次实例加载使结果失效：自动模式静默重刷（锚定 queriedSourceRefno），手动模式/有精算记录保留', async () => {
    const fetchMock = stubAutoFetch();
    const selected = await selectedRefnoProbe();
    const store = makeStore({
      resolveOwnerBran: (refno) => (refno.startsWith('pipe') ? '24381_145018' : null),
      autoFollowDebounceMs: 0,
    });
    store.currentScenarioState.value.structureCategory = 'wall';
    store.currentScenarioState.value.searchRadius = '800';
    store.setAutoFollowSelection(true);
    selected.value = 'pipe_a';
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(store.scenarios.branNearestClearance.resultRows.length).toBeGreaterThan(0));

    // 无关增量加载：自动 + 全估算 → 重置后按「产生结果的 BRAN」重刷——
    // 当前选中是目标构件（非 BRAN）时按 selectedRefno 解析会静默放弃、结果永久丢失
    selected.value = 'wall_1';
    await new Promise(resolve => setTimeout(resolve, 10)); // 等选中 watcher 冲刷完再触发加载回调
    expect(store.handleInstancesLoaded()).toBe(false);
    expect(store.handleInstancesLoaded()).toBe(false);
    expect(store.scenarios.branNearestClearance.resultRows).toHaveLength(0);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('source_refno=24381%2F145018');
    const params = new URL(String(fetchMock.mock.calls[1]?.[0]), 'http://localhost').searchParams;
    expect(params.get('target_groups')).toBe('wall');
    expect(params.get('radius')).toBe('800');
    await vi.waitFor(() => expect(store.scenarios.branNearestClearance.resultRows.length).toBeGreaterThan(0));

    // 手动模式 + 已有结果：增量加载保留成果（spec T2：切 BRAN / 执行计算 / 切项目才重置）
    store.setAutoFollowSelection(false);
    expect(store.handleInstancesLoaded()).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(store.scenarios.branNearestClearance.resultRows.length).toBeGreaterThan(0);
  });

  it.each(['关闭', '清空', '切换模型', '切换项目'])('%s 时同时取消防抖和已经开始的异步归属解析', async action => {
    const fetchMock = stubAutoFetch();
    const selected = await selectedRefnoProbe();
    selected.value = 'pipe_a';
    let resolve!: (value: string) => void;
    const resolver = vi.fn(() => new Promise<string>(done => { resolve = done; }));
    const store = makeStore({ resolveOwnerBran: resolver, autoFollowDebounceMs: 0 });
    const stop = () => {
      if (action === '关闭') store.setAutoFollowSelection(false);
      if (action === '清空') store.resetScenario();
      if (action === '切换模型') store.handleModelChanged();
      if (action === '切换项目') store.bindPersistence('B', null);
    };
    store.setAutoFollowSelection(true);
    stop();
    resolve('24381_145018');
    await new Promise(done => setTimeout(done, 10));
    expect(fetchMock).not.toHaveBeenCalled();
    selected.value = null;
    store.setAutoFollowSelection(true);
    selected.value = 'pipe_b';
    if (action === '切换项目') store.bindPersistence('C', null);
    else stop();
    await new Promise(done => setTimeout(done, 10));
    expect(resolver).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('自动模式 + 已有精算记录：增量加载不主动清空（T2 spec）', async () => {
    const fetchMock = stubAutoFetch();
    const selected = await selectedRefnoProbe();
    const store = makeStore({
      resolveOwnerBran: (refno) => (refno.startsWith('pipe') ? '24381_145018' : null),
      autoFollowDebounceMs: 0,
    });
    store.setAutoFollowSelection(true);
    selected.value = 'pipe_a';
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(store.scenarios.branNearestClearance.resultRows.length).toBeGreaterThan(0));

    const state = store.scenarios.branNearestClearance;
    state.candidateProvenance['WALL:24381_1'] = {
      method: 'surface-to-surface',
      accuracyClass: 'exact-surface',
      status: 'current',
    };
    expect(store.handleInstancesLoaded()).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(state.resultRows.length).toBeGreaterThan(0);
    expect(state.candidateProvenance['WALL:24381_1']).toBeDefined();
  });

  it('suppressAutoFollowOnce 连已排队的防抖提交一并取消', async () => {
    const fetchMock = stubAutoFetch();
    const selected = await selectedRefnoProbe();
    const store = makeStore({
      resolveOwnerBran: (refno) => (refno.startsWith('pipe') ? '24381_145018' : null),
      autoFollowDebounceMs: 30,
    });
    store.setAutoFollowSelection(true);

    // 选中 pipe_a 已排队防抖提交 → 武装 suppress 再选目标：排队提交被取消、suppress 消费本次
    selected.value = 'pipe_a';
    store.suppressAutoFollowOnce('wall_1');
    selected.value = 'wall_1';
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('runWithPreservedResults 期间触发 handleInstancesLoaded 不清空当前结果（F2），suppressAutoFollowOnce 抑制单次跳转选中重查（D1a）', async () => {
    const fetchMock = stubAutoFetch();
    const selected = await selectedRefnoProbe();
    const store = makeStore({
      resolveOwnerBran: (refno) => (refno === 'pipe_neighbor' ? '24381_999999' : '24381_145018'),
      autoFollowDebounceMs: 0,
    });
    store.setAutoFollowSelection(true);
    selected.value = 'pipe_a';
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(store.scenarios.branNearestClearance.resultRows.length).toBeGreaterThan(0);

    // 按需补装几何期间触发 handleInstancesLoaded：结果保留、不重发请求
    await store.runWithPreservedResults(async () => {
      store.handleInstancesLoaded();
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(store.scenarios.branNearestClearance.resultRows.length).toBeGreaterThan(0);

    // 结果行跳转到邻管管件 pipe_neighbor：suppressAutoFollowOnce 抑制本次切换，源 BRAN 保持 24381_145018
    store.suppressAutoFollowOnce('pipe_neighbor');
    selected.value = 'pipe_neighbor';
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(store.scenarios.branNearestClearance.queriedSourceRefno).toBe('24381_145018');
  });

  it('换模型：旧 BRAN 净距结果与标注候选一并作废、不按旧 BRAN 自动重查（P1）', async () => {
    const fetchMock = stubAutoFetch();
    const selected = await selectedRefnoProbe();
    const store = makeStore({
      resolveOwnerBran: (refno) => (refno.startsWith('pipe') ? '24381_145018' : null),
      autoFollowDebounceMs: 0,
    });
    store.setAutoFollowSelection(true);
    selected.value = 'pipe_a';
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(store.scenarios.branNearestClearance.resultRows.length).toBeGreaterThan(0));

    const state = store.scenarios.branNearestClearance;
    state.candidateProvenance['WALL:24381_1'] = {
      method: 'surface-to-surface',
      accuracyClass: 'exact-surface',
      status: 'current',
    };

    // 换模型（dbno 变了）：旧结果属于另一个模型 → 硬作废，不按旧 BRAN 自动重查
    spatialComputeMissingRefnos.value = new Set(['24381_1']);
    expect(store.handleModelChanged()).toBe(false);
    expect(store.isBranTargetMissing('24381_1')).toBe(false);
    expect(state.resultRows).toEqual([]);
    expect(state.annotationCandidates).toEqual([]);
    expect(state.branGroups).toEqual([]);
    expect(state.drawnCandidateKeys).toEqual([]);
    expect(state.candidateProvenance).toEqual({});
    expect(state.queriedSourceRefno).toBe('');

    // 不重发请求：旧 BRAN 在新模型里未必存在
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('换工程（modelProjectChanged）才作废结果；补装别的库的实例按增量处理、结果保留', async () => {
    const fetchMock = stubAutoFetch();
    const selected = await selectedRefnoProbe();
    const store = makeStore({
      resolveOwnerBran: (refno) => (refno.startsWith('pipe') ? '24381_145018' : null),
      autoFollowDebounceMs: 0,
    });
    store.setAutoFollowSelection(true);
    selected.value = 'pipe_a';
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(store.scenarios.branNearestClearance.resultRows.length).toBeGreaterThan(0));
    const state = store.scenarios.branNearestClearance;

    // 按需补装几何 / 另一个库（dbno）的实例被装进来：净距结果仍有效，不作废
    // （手动模式下增量补装只刷新标注、不动结果行——spec T2）
    store.setAutoFollowSelection(false);
    expect(store.handleInstancesLoaded()).toBe(true);
    expect(state.resultRows.length).toBeGreaterThan(0);

    // 换工程（工程路径变了，含 dbnum 目录）→ modelProjectChanged → 硬作废
    window.dispatchEvent(new CustomEvent('modelProjectChanged', { detail: {} }));
    expect(state.resultRows).toEqual([]);
    expect(state.annotationCandidates).toEqual([]);
    expect(state.queriedSourceRefno).toBe('');
  });
});

/**
 * #63 之前这里还有两组 describe：三维点选写进 BRAN 结果（`recordInteractiveBranClearance` /
 * `recordBranParallelSpacing`）。那条收尾路径已退役——交互式管-管/管-结构净距改写 ClearanceStore
 * （`useDtxTools.objectMeasure.test.ts` 管着新的记录形状与整组替换语义），这些函数连同候选构造器一并摘除。
 */
