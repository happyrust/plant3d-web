import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick } from 'vue';

import SpatialComputePanel from './SpatialComputePanel.vue';

import { useClearanceStore } from '@/clearance/stores/useClearanceStore';
import { resetSpatialComputeStore, useSpatialCompute } from '@/composables/useSpatialCompute';

/** viewerContext 桩：行悬停/跳转测试往里塞 viewport 与场景间谍。 */
const viewerContextStub = vi.hoisted(() => ({
  viewerRef: { value: null as unknown },
  dimensionSystem: { value: null as { viewport: { setHover: (id: string | null) => void } } | null },
}));

vi.mock('@/composables/useViewerContext', () => ({
  useViewerContext: () => viewerContextStub,
}));

const selectionStub = vi.hoisted(() => ({
  selectedRefno: { value: '' },
  setSelectedRefno: vi.fn(),
}));

vi.mock('@/composables/useSelectionStore', () => ({
  useSelectionStore: () => selectionStub,
}));

/** 「范围显示」驱动的空间查询 store 桩：draft 真可变，四个动作记调用；结果集/错误可控。 */
const spatialQueryStub = vi.hoisted(() => {
  const draft = {
    mode: '',
    resultView: 'list',
    distanceCenterSource: '',
    refno: '',
    radius: 0,
    nounText: 'stale-noun',
    keyword: 'stale-kw',
    rooms: ['stale-room'],
    specValues: [7],
    includeNegative: true,
    onlyLoaded: true,
    onlyVisible: true,
  };
  return {
    draft,
    resultSet: { value: { items: [{ refno: '24381_9' }] } as { items: { refno: string }[]; request?: { refno: string }; fullMatches?: { refnos: string[] } } },
    error: { value: '' },
    setMode: vi.fn((mode: string) => { draft.mode = mode; }),
    submitQuery: vi.fn(async () => {}),
    loadResults: vi.fn(async (_options: { signal: AbortSignal }) => {}),
    countLoadTargets: vi.fn(() => 1),
    currentQuerySignal: () => undefined,
    isolateResults: vi.fn(),
    isolateRefnos: vi.fn(),
    showOnlySceneObjects: vi.fn(),
    restoreScene: vi.fn(),
    ensureRefnosLoaded: vi.fn(async () => ({ ok: [], fail: [] })),
  };
});

vi.mock('@/composables/useSpatialQuery', () => ({
  useSpatialQuery: () => spatialQueryStub,
  // 恒等场景变换：跳转测试里 mm 端点原样进 aabb
  resolveSceneWorldTransform: () => ({ identity: true, aabbToScene: (aabb: number[]) => aabb }),
}));

function candidate(refno: string, noun: string, distance: number) {
  return {
    refno,
    noun,
    distance_mm: distance,
    intersects: false,
    nearest: {
      source_segment_refno: '24381_145019',
      source_segment_order: 3,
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
    { group: 'WALL', nouns: ['WALL'], candidates: [candidate('24381_1', 'WALL', 1200), candidate('24381_11', 'WALL', 2600)] },
    { group: 'SCTN', nouns: ['SCTN'], candidates: [candidate('24381_3', 'SCTN', 830)] },
  ],
  noun_counts: { WALL: 3, SCTN: 7 },
  excluded_self_members: 37,
};

function mountPanel() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({ render: () => h(SpatialComputePanel) });
  app.mount(host);
  return {
    host,
    unmount: () => {
      app.unmount();
      host.remove();
    },
  };
}

/** `NOUN count|pressed`：noun 与计数是两个相邻 span（模板换行被 Vue 压掉，不能整段读 textContent）。 */
function chipTexts(host: HTMLElement): string[] {
  return Array.from(host.querySelectorAll<HTMLButtonElement>('[data-testid^="bran-noun-chip-"]'))
    .map((chip) => {
      const spans = Array.from(chip.querySelectorAll('span')).map((span) => span.textContent?.trim() ?? '');
      return `${spans.join(' ')}|${chip.getAttribute('aria-pressed')}`;
    });
}

function rowStates(host: HTMLElement): string[] {
  return Array.from(host.querySelectorAll<HTMLElement>('[data-testid="bran-result-row"]'))
    .map((row) => `${row.querySelector('.font-mono')?.textContent?.trim()}|${row.dataset.drawn}`);
}

describe('SpatialComputePanel · BRAN 净距的类型 facet', () => {
  let mounted: ReturnType<typeof mountPanel> | null = null;

  beforeEach(() => {
    resetSpatialComputeStore();
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify(nounGroupedResponse), { status: 200 })));
  });

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
    vi.unstubAllGlobals();
    resetSpatialComputeStore();
  });

  it('扩展核查按预置组内的 NOUN 去重计数，保留截断提示', async () => {
    const response = {
      success: true, truncated_candidates: true, noun_counts: { WALL: 4, PANE: 6 },
      nearest_by_group: [{
        group: 'wall', nouns: ['WALL', 'PANE', 'WALL'],
        candidates: [candidate('24381_1', 'WALL', 10), candidate('24381_2', 'PANE', 20), candidate('24381_3', 'PANE', 30)],
      }],
    };
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Response.json(response)));
    mounted = mountPanel();
    const store = useSpatialCompute();
    store.currentScenarioState.value.structureCategory = 'wall';
    await store.submitScenario();
    await nextTick();
    const coverage = mounted.host.querySelector('[data-testid="bran-clearance-coverage"]')!;
    expect(coverage.textContent).toContain('7 项未列出');
    expect(coverage.textContent).toContain('候选总量未知');
    expect(mounted.host.querySelector<HTMLButtonElement>('[data-testid="bran-expand-refine"]')!.disabled).toBe(false);
    response.nearest_by_group.push({ group: 'extra', nouns: ['PANE'], candidates: [candidate('24381_4', 'PANE', 60)] });
    await store.submitScenario();
    await nextTick();
    expect(mounted.host.querySelector('[data-testid="bran-clearance-coverage"]')!.textContent).toContain('6 项未列出');
    expect(store.currentScenarioState.value.candidateCount).toBe(10);
  });

  it('offers wall/column/beam/slab choices and shows classification and query warnings', async () => {
    mounted = mountPanel();
    const select = mounted.host.querySelector<HTMLSelectElement>('[data-testid="structure-category"]')!;
    expect(Array.from(select.options).map((option) => option.value)).toEqual(['all', 'wall', 'column', 'beam', 'slab']);
    select.value = 'beam';
    select.dispatchEvent(new Event('change'));
    await nextTick();
    expect(useSpatialCompute().currentScenarioState.value.structureCategory).toBe('beam');
    expect(mounted.host.querySelector('[data-testid="structural-angle"]')).not.toBeNull();
    useSpatialCompute().currentScenarioState.value.warnings = ['缺少可靠轴线'];
    await nextTick();
    expect(mounted.host.querySelector('[data-testid="clearance-warnings"]')?.textContent).toContain('缺少可靠轴线');
  });

  it('计算前没有 facet、有 exclude_nouns 输入；计算后 chips 按桶序出现、带截断前计数、全部勾选，行按「已标注」高亮', async () => {
    mounted = mountPanel();
    const { host } = mounted;
    const store = useSpatialCompute();
    store.setActiveScenario('branNearestClearance');
    await nextTick();

    expect(host.querySelector('[data-testid="bran-noun-facet"]')).toBeNull();
    expect(host.querySelector<HTMLInputElement>('[data-testid="bran-exclude-nouns"]')?.value).toBe('WELD,ATTA');
    // 目标组输入框已经不在 BRAN 场景里
    expect(host.textContent).not.toContain('target_groups');

    await store.submitScenario('branNearestClearance');
    await nextTick();

    expect(host.querySelector('[data-testid="bran-noun-facet"]')?.textContent).toContain('半径内 2 类 / 10 个候选');
    expect(host.querySelector('[data-testid="bran-noun-facet"]')?.textContent).toContain('已排除自身构件 37 个');
    expect(chipTexts(host)).toEqual(['墙体 3|true', '型钢 7|true']);
    expect(rowStates(host)).toEqual(['24381_1|true', '24381_11|false', '24381_3|true']);
    expect(host.querySelector('[data-testid="bran-draw-toggle-WALL:24381_1"]')?.textContent?.trim()).toBe('已标注');
    expect(host.querySelector('[data-testid="bran-draw-toggle-WALL:24381_11"]')?.textContent?.trim()).toBe('标注');
  });

  it('射线命中显示管侧与板顶标高，切换条件或模型换版后撤下', async () => {
    mounted = mountPanel();
    const { host } = mounted;
    const store = useSpatialCompute();
    const floor = { ...candidate('24381_40', 'FLOOR', 1188), vertical: true };
    const nearest = { success: true, nearest_by_group: [{ group: 'FLOOR', candidates: [floor] }], noun_counts: { FLOOR: 1 } };
    const refined = {
      source: { refno: '24381/145018' }, target: { refno: '24381/40' },
      success: true, unit: 'mm', method: 'surface_to_surface', accuracy_class: 'exact-surface', error_bound_mm: 0.5, warnings: [],
      result: {
        distance_mm: 4913.756, intersects: false, witness: 'vertical-ray', vertical: true,
        source_leaf_refno: '24381/145019', target_leaf_refno: '24381/40',
        source_point: { x: 100, y: 200, z: 23083.756 }, target_point: { x: 100, y: 200, z: 18170 },
      },
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(nearest)).mockResolvedValueOnce(Response.json(refined)));
    const position = () => host.querySelector('[data-testid="bran-verified-position"]');
    await store.submitScenario();
    await nextTick();
    expect(position()).toBeNull();
    await store.refineBranCandidate('FLOOR:24381_40');
    await nextTick();
    expect(position()?.textContent).toContain('管侧 Z 23083.8 · 板顶 Z 18170.0 · 净高 4913.8');
    const state = store.currentScenarioState.value;
    const saved = state.searchRadius;
    state.searchRadius = '7500';
    await nextTick();
    expect(position()).toBeNull();
    state.searchRadius = saved;
    await nextTick();
    expect(position()).not.toBeNull();
    store.markBranCandidatesStale(() => true);
    await nextTick();
    expect(position()).toBeNull();
  });

  it('精算列表包含未标注的墙，保留标注开关，跳转使用相交见证点', async () => {
    const flyTo = vi.fn();
    viewerContextStub.viewerRef.value = {
      scene: { ensureRefnos: vi.fn(), setObjectsVisible: vi.fn(), setObjectsSelected: vi.fn(), getAABB: vi.fn() },
      cameraFlight: { flyTo },
    };
    const point = { x: 6400, y: -3500, z: 2800 };
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json(nounGroupedResponse)).mockImplementation((url: string) => {
      const hit = new URL(url, 'http://localhost').searchParams.get('target_refno') === '24381/11';
      return Response.json({
        success: true, unit: 'mm', method: 'surface_to_surface', accuracy_class: 'exact-surface', error_bound_mm: 0.5,
        source: { refno: '24381/145018' }, target: { refno: new URL(url, 'http://localhost').searchParams.get('target_refno') },
        warnings: hit ? ['按重叠中心定位'] : [],
        result: {
          distance_mm: hit ? 0 : 200, intersects: hit, witness: hit ? 'aabb-overlap-center' : 'closest-points',
          source_leaf_refno: '24381/145019', source_point: point, target_point: hit ? point : { ...point, z: 3000 },
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    mounted = mountPanel();
    const { host } = mounted;
    const store = useSpatialCompute();
    await store.submitScenario();
    await nextTick();
    expect(host.querySelector('[data-testid="bran-refine-all"]')?.textContent).toContain('精算已标注项 (2)');
    const listed = host.querySelector<HTMLButtonElement>('[data-testid="bran-refine-listed"]')!;
    expect(listed.textContent).toContain('精算列表 (3)');
    const coverage = host.querySelector('[data-testid="bran-clearance-coverage"]')!;
    expect(coverage.textContent).toContain('3 项待核实');
    expect(coverage.textContent).toContain('7 项未列出');
    listed.click();
    await vi.waitFor(() => expect(coverage.textContent).toContain('0 项待核实'));
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(rowStates(host)[0]).toBe('24381_11|false');
    const first = host.querySelector<HTMLElement>('[data-testid="bran-result-row"]')!;
    expect(first.textContent).toContain('相交');
    expect(first.textContent).not.toContain('可能相交');
    expect(first.textContent).toContain('近似定位');
    expect(host.querySelector('[data-testid="clearance-warnings"]')?.textContent).toContain('24381_11 · 按重叠中心定位');
    first.querySelectorAll('button')[2]!.click();
    await vi.waitFor(() => expect(flyTo).toHaveBeenCalledWith({
      aabb: [5900, -4000, 2300, 6900, -3000, 3300], fit: true, duration: 0.8,
    }));
    viewerContextStub.viewerRef.value = null;
  });

  it('点 chip 只在前端过滤：行与标注候选跟着桶进出，fetch 不重发；清空后给出提示；行上的「标注」开关逐条切', async () => {
    mounted = mountPanel();
    const { host } = mounted;
    const store = useSpatialCompute();
    store.setActiveScenario('branNearestClearance');
    await store.submitScenario('branNearestClearance');
    await nextTick();
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(1);

    host.querySelector<HTMLButtonElement>('[data-testid="bran-noun-chip-WALL"]')!.click();
    await nextTick();
    expect(chipTexts(host)).toEqual(['墙体 3|false', '型钢 7|true']);
    expect(rowStates(host)).toEqual(['24381_3|true']);
    expect(store.scenarios.branNearestClearance.annotationCandidates.map((item) => item.candidate.refno)).toEqual(['24381_3']);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    host.querySelector<HTMLButtonElement>('[data-testid="bran-noun-facet-none"]')!.click();
    await nextTick();
    expect(rowStates(host)).toEqual([]);
    expect(host.textContent).toContain('勾选类型查看候选');

    host.querySelector<HTMLButtonElement>('[data-testid="bran-noun-facet-all"]')!.click();
    await nextTick();
    expect(rowStates(host)).toEqual(['24381_1|true', '24381_11|false', '24381_3|true']);

    host.querySelector<HTMLButtonElement>('[data-testid="bran-draw-toggle-WALL:24381_11"]')!.click();
    await nextTick();
    expect(rowStates(host)).toEqual(['24381_1|true', '24381_11|true', '24381_3|true']);
    expect(store.scenarios.branNearestClearance.annotationCandidates.map((item) => item.candidate.refno)).toEqual(['24381_1', '24381_11', '24381_3']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('SpatialComputePanel · BRAN 中心线范围显示', () => {
  let mounted: ReturnType<typeof mountPanel> | null = null;

  beforeEach(() => {
    resetSpatialComputeStore();
    vi.clearAllMocks();
    spatialQueryStub.error.value = '';
    spatialQueryStub.resultSet.value = { items: [{ refno: '24381_9' }] };
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify(nounGroupedResponse), { status: 200 })));
  });

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
    vi.unstubAllGlobals();
    resetSpatialComputeStore();
  });

  it('填范围点「显示范围内模型」：沿 BRAN 中心线查、清掉抽屉残留过滤、加载未加载并隔离（源 BRAN 保实体）', async () => {
    mounted = mountPanel();
    const { host } = mounted;
    const store = useSpatialCompute();
    store.scenarios.branNearestClearance.suppoRefno = '24381/145018';
    store.scenarios.branNearestClearance.queriedSourceRefno = '24381_145018';

    const distance = host.querySelector<HTMLInputElement>('[data-testid="bran-range-distance"]')!;
    distance.value = '3200';
    distance.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('[data-testid="bran-range-show"]')!.click();
    await vi.waitFor(() => expect(spatialQueryStub.isolateResults).toHaveBeenCalledTimes(1));

    expect(spatialQueryStub.setMode).toHaveBeenCalledWith('distance');
    expect(spatialQueryStub.draft.distanceCenterSource).toBe('bran_centerline');
    expect(spatialQueryStub.draft.refno).toBe('24381_145018');
    expect(spatialQueryStub.draft.radius).toBe(3200);
    // 抽屉里残留的过滤不能漏进来
    expect(spatialQueryStub.draft.nounText).toBe('');
    expect(spatialQueryStub.draft.rooms).toEqual([]);
    expect(spatialQueryStub.draft.specValues).toEqual([]);
    expect(spatialQueryStub.draft.onlyLoaded).toBe(false);
    expect(spatialQueryStub.submitQuery).toHaveBeenCalledTimes(1);
    expect(spatialQueryStub.loadResults).toHaveBeenCalledWith(expect.objectContaining({ onlyUnloaded: true, flyTo: true, signal: expect.anything() }));
    expect(spatialQueryStub.isolateResults).toHaveBeenCalledWith(['24381_145018']);
  });

  it('中心线范围等待加载时已切换结果，不能把新结果隔离', async () => {
    let resolve!: () => void;
    spatialQueryStub.loadResults.mockImplementationOnce(() => new Promise<void>(done => { resolve = done; }));
    mounted = mountPanel();
    useSpatialCompute().scenarios.branNearestClearance.suppoRefno = '24381_145018';
    mounted.host.querySelector<HTMLButtonElement>('[data-testid="bran-range-show"]')!.click();
    await vi.waitFor(() => expect(spatialQueryStub.loadResults).toHaveBeenCalled());
    spatialQueryStub.resultSet.value = { items: [{ refno: '24381_11' }], request: { refno: '24381_12' } };
    resolve();
    await vi.waitFor(() => expect(mounted!.host.querySelector<HTMLButtonElement>('[data-testid="bran-range-show"]')!.disabled).toBe(false));
    expect(spatialQueryStub.isolateResults).not.toHaveBeenCalled();
  });

  it('大范围仅返回层级和去重全集时仍加载并隔离命中模型', async () => {
    spatialQueryStub.resultSet.value = { items: [], fullMatches: { refnos: ['24381_9'] } };
    spatialQueryStub.draft.resultView = 'list';
    mounted = mountPanel();
    useSpatialCompute().scenarios.branNearestClearance.suppoRefno = '24381_145018';
    mounted.host.querySelector<HTMLButtonElement>('[data-testid="bran-range-show"]')!.click();
    await vi.waitFor(() => expect(spatialQueryStub.isolateResults).toHaveBeenCalledWith(['24381_145018']));
    expect(spatialQueryStub.draft.resultView).toBe('tree');
    expect(spatialQueryStub.loadResults).toHaveBeenCalledOnce();
  });

  it('没有 BRAN / 非法范围：内联报错且不发查询', async () => {
    mounted = mountPanel();
    const { host } = mounted;
    const store = useSpatialCompute();
    store.scenarios.branNearestClearance.suppoRefno = '';
    store.scenarios.branNearestClearance.queriedSourceRefno = '';

    host.querySelector<HTMLButtonElement>('[data-testid="bran-range-show"]')!.click();
    await nextTick();
    expect(host.querySelector('[data-testid="bran-range-error"]')?.textContent).toContain('请先选择管道');
    expect(spatialQueryStub.submitQuery).not.toHaveBeenCalled();

    store.scenarios.branNearestClearance.suppoRefno = '24381_145018';
    const distance = host.querySelector<HTMLInputElement>('[data-testid="bran-range-distance"]')!;
    distance.value = '0';
    distance.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('[data-testid="bran-range-show"]')!.click();
    await nextTick();
    expect(host.querySelector('[data-testid="bran-range-error"]')?.textContent).toContain('1–100000');
    expect(spatialQueryStub.submitQuery).not.toHaveBeenCalled();
  });

  it('查询报错 / 范围内无构件：显示错误且不加载不隔离；「恢复」调 restoreScene', async () => {
    spatialQueryStub.error.value = '';
    spatialQueryStub.resultSet.value = { items: [] };
    mounted = mountPanel();
    const { host } = mounted;
    useSpatialCompute().scenarios.branNearestClearance.suppoRefno = '24381_145018';

    host.querySelector<HTMLButtonElement>('[data-testid="bran-range-show"]')!.click();
    await vi.waitFor(() => expect(spatialQueryStub.submitQuery).toHaveBeenCalledTimes(1));
    await nextTick();
    expect(host.querySelector('[data-testid="bran-range-error"]')?.textContent).toContain('范围内没有构件');
    expect(spatialQueryStub.loadResults).not.toHaveBeenCalled();
    expect(spatialQueryStub.isolateResults).not.toHaveBeenCalled();

    host.querySelector<HTMLButtonElement>('[data-testid="bran-range-restore"]')!.click();
    await vi.waitFor(() => expect(spatialQueryStub.restoreScene).toHaveBeenCalledTimes(1));
  });
});

describe('SpatialComputePanel · BRAN 净距 淡化其他', () => {
  let mounted: ReturnType<typeof mountPanel> | null = null;

  beforeEach(() => {
    resetSpatialComputeStore();
    vi.clearAllMocks();
    spatialQueryStub.error.value = '';
    spatialQueryStub.resultSet.value = { items: [{ refno: '24381_9' }] };
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify(nounGroupedResponse), { status: 200 })));
  });

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
    vi.unstubAllGlobals();
    resetSpatialComputeStore();
  });

  it('开 X 光：源 BRAN + 已标注目标保实体；标注集变化自动重隔离；再点退出恢复场景', async () => {
    mounted = mountPanel();
    const { host } = mounted;
    const store = useSpatialCompute();
    store.setActiveScenario('branNearestClearance');
    await store.submitScenario('branNearestClearance');
    await nextTick();

    // 默认每类标注最近 1 条：24381_1(WALL) + 24381_3(SCTN)
    const toggle = host.querySelector<HTMLButtonElement>('[data-testid="bran-xray-toggle"]')!;
    expect(toggle.textContent?.trim()).toBe('淡化其他');
    toggle.click();
    await vi.waitFor(() => expect(spatialQueryStub.isolateRefnos).toHaveBeenCalledTimes(1));
    expect(spatialQueryStub.isolateRefnos).toHaveBeenLastCalledWith(['24381_145018', '24381_1', '24381_3']);
    await nextTick();
    expect(toggle.textContent?.trim()).toBe('取消淡化');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    // 取消 SCTN chip → 标注集变小 → 自动按新集重隔离
    host.querySelector<HTMLButtonElement>('[data-testid="bran-noun-chip-SCTN"]')!.click();
    await vi.waitFor(() => expect(spatialQueryStub.isolateRefnos).toHaveBeenCalledTimes(2));
    expect(spatialQueryStub.isolateRefnos).toHaveBeenLastCalledWith(['24381_145018', '24381_1']);

    // 再点退出 → 恢复场景
    toggle.click();
    await vi.waitFor(() => expect(spatialQueryStub.restoreScene).toHaveBeenCalledTimes(1));
    await nextTick();
    expect(toggle.textContent?.trim()).toBe('淡化其他');
  });

  it('X 光开着时标注集清空 → 恢复场景但保留模式；候选回填自动重放；无候选且无模式时按钮禁用', async () => {
    mounted = mountPanel();
    const { host } = mounted;
    const store = useSpatialCompute();
    store.setActiveScenario('branNearestClearance');

    // 没算过 → 按钮常驻但禁用（显眼位置可发现）
    expect(host.querySelector<HTMLButtonElement>('[data-testid="bran-xray-toggle"]')!.disabled).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('[data-testid="bran-only-toggle"]')!.disabled).toBe(true);

    await store.submitScenario('branNearestClearance');
    await nextTick();
    const toggle = host.querySelector<HTMLButtonElement>('[data-testid="bran-xray-toggle"]')!;
    expect(toggle.disabled).toBe(false);
    toggle.click();
    await vi.waitFor(() => expect(spatialQueryStub.isolateRefnos).toHaveBeenCalledTimes(1));

    // 清空全部 facet → 标注集为 0 → 恢复场景，但模式保留（补装几何触发的自动重查会先清再回填）
    host.querySelector<HTMLButtonElement>('[data-testid="bran-noun-facet-none"]')!.click();
    await vi.waitFor(() => expect(spatialQueryStub.restoreScene).toHaveBeenCalledTimes(1));
    await nextTick();
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.disabled).toBe(false);

    // 勾回一类 → 候选回填 → 按当前模式自动重放（SCTN 桶的画出候选是 24381_3）
    host.querySelector<HTMLButtonElement>('[data-testid="bran-noun-chip-SCTN"]')!.click();
    await vi.waitFor(() => expect(spatialQueryStub.isolateRefnos).toHaveBeenCalledTimes(2));
    expect(spatialQueryStub.isolateRefnos).toHaveBeenLastCalledWith(['24381_145018', '24381_3']);
  });

  it('仅显示：同集隐藏其余；从 X 光切过来先恢复再仅显示；再点退出', async () => {
    mounted = mountPanel();
    const { host } = mounted;
    const store = useSpatialCompute();
    store.setActiveScenario('branNearestClearance');
    await store.submitScenario('branNearestClearance');
    await nextTick();

    const xrayBtn = host.querySelector<HTMLButtonElement>('[data-testid="bran-xray-toggle"]')!;
    const onlyBtn = host.querySelector<HTMLButtonElement>('[data-testid="bran-only-toggle"]')!;

    // 先开 X 光，再点「仅显示」→ 先 restoreScene 再按同集仅显示
    xrayBtn.click();
    await vi.waitFor(() => expect(spatialQueryStub.isolateRefnos).toHaveBeenCalledTimes(1));
    onlyBtn.click();
    await vi.waitFor(() => expect(spatialQueryStub.showOnlySceneObjects).toHaveBeenCalledTimes(1));
    expect(spatialQueryStub.restoreScene).toHaveBeenCalledTimes(1);
    expect(spatialQueryStub.showOnlySceneObjects).toHaveBeenLastCalledWith(['24381_145018', '24381_1', '24381_3']);
    await nextTick();
    expect(onlyBtn.textContent?.trim()).toBe('退出仅显示');
    expect(onlyBtn.getAttribute('aria-pressed')).toBe('true');
    expect(xrayBtn.getAttribute('aria-pressed')).toBe('false');

    // 标注集变化 → 按仅显示模式重放（不是 isolateRefnos）
    host.querySelector<HTMLButtonElement>('[data-testid="bran-noun-chip-SCTN"]')!.click();
    await vi.waitFor(() => expect(spatialQueryStub.showOnlySceneObjects).toHaveBeenCalledTimes(2));
    expect(spatialQueryStub.showOnlySceneObjects).toHaveBeenLastCalledWith(['24381_145018', '24381_1']);
    expect(spatialQueryStub.isolateRefnos).toHaveBeenCalledTimes(1);

    // 再点「退出仅显示」→ 恢复场景
    onlyBtn.click();
    await vi.waitFor(() => expect(spatialQueryStub.restoreScene).toHaveBeenCalledTimes(2));
    await nextTick();
    expect(onlyBtn.textContent?.trim()).toBe('仅显示');
  });
});

describe('SpatialComputePanel · 行与三维标注联动', () => {
  let mounted: ReturnType<typeof mountPanel> | null = null;

  beforeEach(() => {
    resetSpatialComputeStore();
    vi.clearAllMocks();
    viewerContextStub.viewerRef.value = null;
    viewerContextStub.dimensionSystem.value = null;
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify(nounGroupedResponse), { status: 200 })));
  });

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
    vi.unstubAllGlobals();
    resetSpatialComputeStore();
  });

  it('悬停已标注行高亮对应净距尺寸，移开清 hover；未标注行不动 viewport', async () => {
    const setHover = vi.fn();
    viewerContextStub.dimensionSystem.value = { viewport: { setHover } };
    mounted = mountPanel();
    const { host } = mounted;
    const store = useSpatialCompute();
    store.setActiveScenario('branNearestClearance');
    await store.submitScenario('branNearestClearance');
    await nextTick();

    const rows = host.querySelectorAll<HTMLElement>('[data-testid="bran-result-row"]');
    // 第一行 24381_1 已标注（WALL 桶稳定 ID）→ 悬停高亮它的尺寸
    rows[0]!.dispatchEvent(new MouseEvent('mouseenter'));
    expect(setHover).toHaveBeenLastCalledWith('bran-clearance:wall:24381_1');
    rows[0]!.dispatchEvent(new MouseEvent('mouseleave'));
    expect(setHover).toHaveBeenLastCalledWith(null);

    // 第二行 24381_11 未标注 → hover 没有任何调用
    setHover.mockClear();
    rows[1]!.dispatchEvent(new MouseEvent('mouseenter'));
    rows[1]!.dispatchEvent(new MouseEvent('mouseleave'));
    expect(setHover).toHaveBeenCalledTimes(2);
    expect(setHover).toHaveBeenNthCalledWith(1, null);
    expect(setHover).toHaveBeenNthCalledWith(2, null);
  });

  it.each(['再跳转', '清空', '换管', '卸载'])('加载第一行时%s，迟到的补装不会再选中或移动镜头', async action => {
    const flyTo = vi.fn();
    const scene = { ensureRefnos: vi.fn(), setObjectsVisible: vi.fn(), setObjectsSelected: vi.fn(), getAABB: vi.fn() };
    viewerContextStub.viewerRef.value = { scene, cameraFlight: { flyTo } };
    mounted = mountPanel();
    const store = useSpatialCompute();
    await store.submitScenario();
    await nextTick();
    let resolve!: () => void;
    spatialQueryStub.ensureRefnosLoaded.mockImplementationOnce(() => new Promise(done => {
      resolve = () => done({ ok: [], fail: [] });
    }));
    const rows = mounted.host.querySelectorAll<HTMLElement>('[data-testid="bran-result-row"]');
    rows[0]!.querySelectorAll('button')[2]!.click();
    if (action === '再跳转') {
      rows[1]!.querySelectorAll('button')[2]!.click();
      await vi.waitFor(() => expect(flyTo).toHaveBeenCalledOnce());
      expect(scene.setObjectsSelected).toHaveBeenCalledWith(['24381_11'], true);
    }
    if (action === '清空') store.resetScenario();
    if (action === '换管') store.currentScenarioState.value.suppoRefno = '24381_9999';
    if (action === '卸载') {
      mounted.unmount();
      mounted = null;
    }
    resolve();
    await new Promise(done => setTimeout(done, 0));
    expect(flyTo).toHaveBeenCalledTimes(action === '再跳转' ? 1 : 0);
    expect(scene.setObjectsSelected).not.toHaveBeenCalledWith(['24381_1'], true);
  });

  it.each(['恢复', '换管', '重算'])('范围显示等待补装时%s，旧查询不能飞行或隔离', async action => {
    let resolve!: () => void;
    spatialQueryStub.loadResults.mockImplementationOnce(() => new Promise<void>(done => { resolve = done; }));
    mounted = mountPanel();
    const store = useSpatialCompute();
    mounted.host.querySelector<HTMLButtonElement>('[data-testid="bran-range-show"]')!.click();
    await vi.waitFor(() => expect(spatialQueryStub.loadResults).toHaveBeenCalled());
    const [options] = spatialQueryStub.loadResults.mock.calls.at(-1)!;
    expect(options.signal.aborted).toBe(false);
    if (action === '恢复') mounted.host.querySelector<HTMLButtonElement>('[data-testid="bran-range-restore"]')!.click();
    if (action === '换管') store.currentScenarioState.value.suppoRefno = '24381_8888';
    if (action === '重算') await store.submitScenario();
    expect(options.signal.aborted).toBe(true);
    resolve();
    await new Promise(done => setTimeout(done, 0));
    expect(spatialQueryStub.isolateResults).not.toHaveBeenCalled();
  });

  it.each(['structureCategory', 'verticalNouns', 'excludeNouns', 'targetNouns', 'structuralAngleDeg'] as const)(
    '修改 %s 后提示重算并禁用旧列表的精算与标注', async field => {
      mounted = mountPanel();
      const store = useSpatialCompute();
      await store.submitScenario();
      const state = store.currentScenarioState.value;
      if (field === 'structureCategory') state.structureCategory = 'slab';
      else state[field] = field === 'structuralAngleDeg' ? '6' : 'COLU';
      await nextTick();
      expect(mounted.host.textContent).toContain('查询条件已变');
      for (const id of ['bran-refine-all', 'bran-refine-WALL:24381_1', 'bran-expand-refine', 'bran-draw-toggle-WALL:24381_1']) {
        expect(mounted.host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.disabled).toBe(true);
      }
    },
  );

  it('「跳转」选中目标并飞到整条净距段（两端留 500mm）而不是构件包围盒', async () => {
    const flyTo = vi.fn();
    const scene = {
      ensureRefnos: vi.fn(),
      setObjectsVisible: vi.fn(),
      setObjectsSelected: vi.fn(),
      getAABB: vi.fn(() => [0, 0, 0, 1, 1, 1]),
    };
    viewerContextStub.viewerRef.value = { scene, cameraFlight: { flyTo } };
    mounted = mountPanel();
    const { host } = mounted;
    const store = useSpatialCompute();
    store.setActiveScenario('branNearestClearance');
    await store.submitScenario('branNearestClearance');
    await nextTick();

    host.querySelector<HTMLElement>('[data-testid="bran-result-row"]')!
      .querySelectorAll('button')[2]!.click();  // 第三颗按钮 = 跳转
    await vi.waitFor(() => expect(flyTo).toHaveBeenCalledTimes(1));

    // 候选段 (1,2,3)→(4,5,6) mm + 500 裕度，恒等场景变换原样进 aabb
    expect(flyTo).toHaveBeenCalledWith({ aabb: [-499, -498, -497, 504, 505, 506], fit: true, duration: 0.8 });
    expect(selectionStub.setSelectedRefno).toHaveBeenCalledWith('24381_1');
    expect(spatialQueryStub.ensureRefnosLoaded).toHaveBeenCalledWith(['24381_1']);
    expect(scene.setObjectsSelected).toHaveBeenCalledWith(['24381_1'], true);

    // 未画出的候选行（第二行 24381_11，drawn=false）点「跳转」同样从 branGroups 取净距段 AABB 并补装几何
    flyTo.mockClear();
    host.querySelectorAll<HTMLElement>('[data-testid="bran-result-row"]')[1]!
      .querySelectorAll('button')[2]!.click();
    await vi.waitFor(() => expect(flyTo).toHaveBeenCalledTimes(1));
    expect(flyTo).toHaveBeenCalledWith({ aabb: [-499, -498, -497, 504, 505, 506], fit: true, duration: 0.8 });
    expect(spatialQueryStub.ensureRefnosLoaded).toHaveBeenLastCalledWith(['24381_11']);
  });

  describe('SpatialComputePanel · 算完定位（T1）', () => {
    let mounted: ReturnType<typeof mountPanel> | null = null;
    const flyTo = vi.fn();
    const ensureRefnos = vi.fn();
    // DTX 的 getAABB 传多个 refno 只回其中一个对象的盒——面板必须逐个取再合并
    const aabbByRefno: Record<string, number[]> = {
      '24381_145018': [0, 0, 0, 10, 10, 10],
      '24381_1': [-4, -2, 1, 2, 3, 5],
      '24381_3': [6, 1, 0, 12, 4, 2],
    };
    const getAABB = vi.fn((refnos: string[]) => aabbByRefno[refnos[0] ?? ''] ?? null);

    beforeEach(() => {
      resetSpatialComputeStore();
      vi.clearAllMocks();
      viewerContextStub.viewerRef.value = null;
      viewerContextStub.dimensionSystem.value = null;
      vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify(nounGroupedResponse), { status: 200 })));
    });

    afterEach(() => {
      mounted?.unmount();
      mounted = null;
      vi.unstubAllGlobals();
      resetSpatialComputeStore();
    });

    it('算完把相机框到「源管道 + 最近目标」的联合包围盒，并选中原管道', async () => {
      viewerContextStub.viewerRef.value = { scene: { ensureRefnos, getAABB }, cameraFlight: { flyTo } };
      mounted = mountPanel();
      const { host } = mounted;
      const store = useSpatialCompute();
      store.setActiveScenario('branNearestClearance');
      store.scenarios.branNearestClearance.suppoRefno = '24381/145018';

    host.querySelector<HTMLButtonElement>('[data-testid="bran-compute-run"]')!.click();
    await vi.waitFor(() => expect(flyTo).toHaveBeenCalledTimes(1));

    // 源 BRAN 整根 + 本次画出的最近目标（WALL 桶第一根、SCTN 桶那根；未画出的 24381_11 不在内）
    // 定位框 = 本次算出的净距段端点（管表面点 + 目标点，E3D 世界 mm，±1500mm 余量）
    expect(flyTo).toHaveBeenCalledWith({ aabb: [-1499, -1498, -1497, 1504, 1505, 1506], fit: true, duration: 0.8 });
    expect(selectionStub.setSelectedRefno).toHaveBeenCalledWith('24381_145018');
    // 几何补装在后台跑，不阻塞定位
    expect(spatialQueryStub.ensureRefnosLoaded).toHaveBeenCalled();
    });

    it('算完自动隔离：源管 + 最近目标实体、其余半透明（按钮变「取消淡化」，可再点退出）', async () => {
      useClearanceStore().setXrayUnrelatedModels(true);
      viewerContextStub.viewerRef.value = { scene: { ensureRefnos, getAABB }, cameraFlight: { flyTo } };
      mounted = mountPanel();
      const { host } = mounted;
      const store = useSpatialCompute();
      store.setActiveScenario('branNearestClearance');
      store.scenarios.branNearestClearance.suppoRefno = '24381/145018';

    host.querySelector<HTMLButtonElement>('[data-testid="bran-compute-run"]')!.click();
    await vi.waitFor(() => expect(spatialQueryStub.isolateRefnos).toHaveBeenCalledTimes(1));
    // 源 BRAN 整根 + 本次画出的最近目标（未画出的 24381_11 不在内）
    expect(spatialQueryStub.isolateRefnos).toHaveBeenCalledWith(['24381_145018', '24381_1', '24381_3']);
    await nextTick();
    expect(host.querySelector('[data-testid="bran-xray-toggle"]')?.textContent?.trim()).toBe('取消淡化');

    // 再点一次退出 → 还原场景、按钮回到「淡化其他」
    host.querySelector<HTMLButtonElement>('[data-testid="bran-xray-toggle"]')!.click();
    await vi.waitFor(() => expect(spatialQueryStub.restoreScene).toHaveBeenCalled());
    expect(host.querySelector('[data-testid="bran-xray-toggle"]')?.textContent?.trim()).toBe('淡化其他');
    });

    it('关闭全局淡化时只定位，仍可手动切换局部淡化', async () => {
      useClearanceStore().setXrayUnrelatedModels(false);
      viewerContextStub.viewerRef.value = { scene: { ensureRefnos, getAABB }, cameraFlight: { flyTo } };
      mounted = mountPanel();
      mounted.host.querySelector<HTMLButtonElement>('[data-testid="bran-compute-run"]')!.click();
      await vi.waitFor(() => expect(flyTo).toHaveBeenCalledTimes(1));
      expect(spatialQueryStub.isolateRefnos).not.toHaveBeenCalled();
      mounted.host.querySelector<HTMLButtonElement>('[data-testid="bran-xray-toggle"]')!.click();
      await vi.waitFor(() => expect(spatialQueryStub.isolateRefnos).toHaveBeenCalledTimes(1));
    });

    it('查询失败时不乱动相机', async () => {
      viewerContextStub.viewerRef.value = { scene: { ensureRefnos, getAABB }, cameraFlight: { flyTo } };
      vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response('{"error":"boom"}', { status: 500 })));
      mounted = mountPanel();
      const { host } = mounted;
      const store = useSpatialCompute();
      store.setActiveScenario('branNearestClearance');
      store.scenarios.branNearestClearance.suppoRefno = '24381/145018';

    host.querySelector<HTMLButtonElement>('[data-testid="bran-compute-run"]')!.click();
    await vi.waitFor(() => expect(store.currentScenarioState.value.error).not.toBe(''));
    expect(flyTo).not.toHaveBeenCalled();
    // 失败就不隔离：场景保持原样
    expect(spatialQueryStub.isolateRefnos).not.toHaveBeenCalled();
    });
  });

  it('包围盒相交的候选给「相交?」徽标和琥珀色距离，行数据带 intersects', async () => {
    const response = {
      ...nounGroupedResponse,
      nearest_by_group: [
        { group: 'WALL', nouns: ['WALL'], candidates: [{ ...candidate('24381_1', 'WALL', 0), intersects: true }] },
      ],
    };
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify(response), { status: 200 })));
    mounted = mountPanel();
    const { host } = mounted;
    const store = useSpatialCompute();
    store.setActiveScenario('branNearestClearance');
    await store.submitScenario('branNearestClearance');
    await nextTick();

    expect(store.currentScenarioState.value.resultRows[0]?.intersects).toBe(true);
    const row = host.querySelector<HTMLElement>('[data-testid="bran-result-row"]')!;
    expect(row.textContent).toContain('可能相交');
    expect(row.querySelector('.m-warning')?.textContent).toContain('≈');
  });

  it('D5 双向跳转：点击「去查周边管道净距 →」把当前 BRAN 带入 usePipeDistanceStore 并触发 panel.pipeDistance.open', async () => {
    const { usePipeDistanceStore } = await import('@/composables/usePipeDistanceStore');
    const { onCommand } = await import('@/ribbon/commandBus');
    const commands: string[] = [];
    const off = onCommand((id) => commands.push(id));
    try {
      mounted = mountPanel();
      const { host } = mounted;
      const store = useSpatialCompute();
      store.setActiveScenario('branNearestClearance');
      store.scenarios.branNearestClearance.suppoRefno = '24381/146830';
      await nextTick();

      const jumpBtn = host.querySelector<HTMLButtonElement>('[data-testid="bran-jump-pipe-nearby"]');
      expect(jumpBtn).not.toBeNull();
      jumpBtn!.click();

      const pipeStore = usePipeDistanceStore();
      expect(pipeStore.detectionMode.value).toBe('all-pairs');
      expect(pipeStore.selectedBranRefnos.value).toEqual(['24381_146830']);
      expect(commands).toContain('panel.pipeDistance.open');

      const scenario = store.scenarios.branNearestClearance;
      scenario.queriedSourceRefno = '24381_146830';
      scenario.suppoRefno = '24381/146831';
      await nextTick();
      expect(jumpBtn!.title).toContain('24381_146831');
      expect(host.textContent).toContain('编号或半径已变');
      jumpBtn!.click();
      expect(pipeStore.selectedBranRefnos.value).toEqual(['24381_146831']);
      expect(scenario.queriedSourceRefno).toBe('24381_146830');
    } finally {
      off();
    }
  });

  it('后端未回显 vertical_nouns 时在警告条渲染提示', async () => {
    const responseWithoutVertical = {
      ...nounGroupedResponse,
      resolved_filters: {
        target_nouns: ['WALL', 'SCTN'],
        group_by: 'noun',
        exclude_nouns: ['ATTA', 'WELD'],
        scope: 'all_loaded',
        radius: 5000,
        max_per_group: 3,
        include_self: false,
        surface: true,
      },
    };
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify(responseWithoutVertical), { status: 200 })));
    mounted = mountPanel();
    const { host } = mounted;
    const store = useSpatialCompute();
    store.setActiveScenario('branNearestClearance');
    store.scenarios.branNearestClearance.verticalNouns = 'FLOOR';
    await store.submitScenario('branNearestClearance');
    await nextTick();

    const warningsEl = host.querySelector<HTMLElement>('[data-testid="clearance-warnings"]');
    expect(warningsEl).not.toBeNull();
    expect(warningsEl!.textContent).toContain('未按高差计算');
    expect(warningsEl!.textContent).toContain('FLOOR');
  });

  it('精算或估算距离超过查询半径时显示「超出半径」徽标，未超出时不显示', async () => {
    const response = {
      ...nounGroupedResponse,
      nearest_by_group: [
        { group: 'WALL', nouns: ['WALL'], candidates: [candidate('24381_1', 'WALL', 9767.7)] },
        { group: 'SCTN', nouns: ['SCTN'], candidates: [candidate('24381_3', 'SCTN', 830)] },
      ],
    };
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify(response), { status: 200 })));
    mounted = mountPanel();
    const { host } = mounted;
    const store = useSpatialCompute();
    store.setActiveScenario('branNearestClearance');
    store.scenarios.branNearestClearance.searchRadius = '5000';
    await store.submitScenario('branNearestClearance');
    await nextTick();

    const rows = host.querySelectorAll<HTMLElement>('[data-testid="bran-result-row"]');
    expect(rows[0]?.querySelector('[data-testid="bran-exceeds-radius-badge"]')?.textContent).toContain('超出半径');
    expect(rows[1]?.querySelector('[data-testid="bran-exceeds-radius-badge"]')).toBeNull();
  });
});
