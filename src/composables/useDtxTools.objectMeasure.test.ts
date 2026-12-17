import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref, shallowRef } from 'vue';

import { TorusGeometry, BoxGeometry, BufferGeometry, CylinderGeometry, Matrix4, Vector3 } from 'three';

const selectedRefno = ref<string | null>(null);
const selectedRefnos = ref<string[]>([]);

function normalizeRefnos(refnos: (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const refno of refnos) {
    const normalized = String(refno ?? '').trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

const selectionStoreMock = {
  selectedRefno,
  selectedRefnos,
  propertiesLoading: ref(false),
  propertiesError: ref<string | null>(null),
  propertiesData: ref(null),
  fullName: ref(null),
  loadProperties: vi.fn(),
  clearSelection: vi.fn(() => {
    selectedRefnos.value = [];
    selectedRefno.value = null;
  }),
  clearSelectedRefnos: vi.fn(() => {
    selectedRefnos.value = [];
    selectedRefno.value = null;
  }),
  setSelectedRefno: vi.fn((refno: string | null) => {
    const normalized = normalizeRefnos(refno ? [refno] : []);
    selectedRefnos.value = normalized;
    selectedRefno.value = normalized[0] ?? null;
  }),
  setSelectedRefnos: vi.fn((refnos: (string | null | undefined)[], activeRefno?: string | null) => {
    const normalized = normalizeRefnos(refnos);
    selectedRefnos.value = normalized;
    const active = String(activeRefno ?? '').trim();
    selectedRefno.value = active && normalized.includes(active) ? active : normalized[normalized.length - 1] ?? null;
  }),
  isSelected: vi.fn((refno: string) => selectedRefnos.value.includes(String(refno ?? '').trim())),
  toggleSelectedRefno: vi.fn(),
};

vi.mock('@/composables/useSelectionStore', () => ({
  useSelectionStore: () => selectionStoreMock,
}));

/** 管-管间距：点到的构件 → 所属 BRAN，用 DTX 缓存；这里直接给表。 */
const ownerBranByRefno = new Map<string, string>();
/** refno → 已加载 DTX objectId 表（`resolveDtxObjectIdsByRefno` 桩；记录调用的 dbnum 以校验跨库查找）。 */
const objectIdsByRefno = new Map<string, string[]>();
const resolveDtxObjectIdsByRefnoSpy = vi.fn((_dbnum: number, refno: string) => objectIdsByRefno.get(refno) ?? []);
/** refno → 16 位变换矩阵（`getDtxRefnoTransform` 桩；不给回 null）。 */
const refnoTransformByRefno = new Map<string, number[] | null>();
vi.mock('@/composables/useDbMetaInfo', async importOriginal => ({
  ...(await importOriginal<typeof import('@/composables/useDbMetaInfo')>()),
  tryGetDbnumByRefno: (refno: string) => refno.startsWith('24381_') ? 7997 : null,
}));

vi.mock('@/composables/useDbnoInstancesDtxLoader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/composables/useDbnoInstancesDtxLoader')>()),
  findOwnerBranRefnoAcrossAllDbnos: (refno: string) => ownerBranByRefno.get(refno) ?? null,
  resolveDtxObjectIdsByRefno: (dbnum: number, refno: string) => resolveDtxObjectIdsByRefnoSpy(dbnum, refno),
  getDtxRefnoTransform: (_dbnum: number, refno: string) => refnoTransformByRefno.get(refno) ?? null,
}));

/** 两条 BRAN 的中心线（`GET /api/v1/spatial/centerline`）按 refno 给。 */
const centerlineByRefno = new Map<string, unknown>();
const genModelV1SpatialCenterline = vi.fn(async (refno: string) => {
  const line = centerlineByRefno.get(refno.replace('/', '_'));
  if (!line) throw new Error(`no centerline fixture for ${refno}`);
  return line;
});
/** 管-墙/柱的最近候选（`GET /api/v1/spatial/nearest-clearance`）。 */
const genModelV1SpatialNearestClearance = vi.fn(async (_input?: unknown) => ({
  nearest_by_group: [] as { noun: string; candidates: { refno: string; noun: string; distance_mm: number }[] }[],
}));
vi.mock('@/api/genModelV1Api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/genModelV1Api')>()),
  genModelV1SpatialCenterline: (refno: string) => genModelV1SpatialCenterline(refno),
  genModelV1SpatialNearestClearance: (...args: unknown[]) => genModelV1SpatialNearestClearance(...args),
}));

import { computeApproxNearestBetweenObjects } from './dtxTools/pipeMeasureMath';
import { useDtxTools } from './useDtxTools';
import { useToolStore } from './useToolStore';

import { useClearanceStore } from '@/clearance/stores/useClearanceStore';
import { useGetWorkMeasurementSync } from '@/composables/useGetWorkMeasurementSync';
import { DTXLayer } from '@/utils/three/dtx';

function createLayerWithBoxes(distance = 3): DTXLayer {
  const layer = new DTXLayer({
    maxVertices: 4096,
    maxIndices: 4096,
    maxObjects: 16,
  });
  layer.addGeometry('box-a', new BoxGeometry(1, 1, 1));
  layer.addGeometry('box-b', new BoxGeometry(1, 1, 1));
  layer.addGeometry('box-c', new BoxGeometry(1, 1, 1));
  layer.addObject('o:24381_1001:0', 'box-a', new Matrix4().makeTranslation(0, 0, 0));
  layer.addObject('o:24381_1002:0', 'box-b', new Matrix4().makeTranslation(distance, 0, 0));
  layer.addObject('o:24381_1003:0', 'box-c', new Matrix4().makeTranslation(6, 0, 0));
  return layer;
}

function createViewerStub() {
  return {
    scene: {
      add: vi.fn(),
      remove: vi.fn(),
    },
    controls: {
      enabled: true,
    },
    camera: null,
  };
}

function createCanvasStub(): HTMLCanvasElement {
  return {
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width: 100,
      height: 100,
      right: 100,
      bottom: 100,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  } as unknown as HTMLCanvasElement;
}

function createPointerEventStub(): PointerEvent {
  return {
    button: 0,
    clientX: 10,
    clientY: 10,
    pointerId: 1,
  } as PointerEvent;
}

async function flushAsyncToolWork(): Promise<void> {
  await nextTick();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('useDtxTools object measure helpers', () => {
  beforeEach(() => {
    selectedRefnos.value = [];
    selectedRefno.value = null;
    vi.clearAllMocks();
    const store = useToolStore();
    store.clearAll();
    store.setToolMode('none');
    useClearanceStore().clearRecords();
  });

  it('应对两个盒体返回稳定的最近点与距离', () => {
    const layer = createLayerWithBoxes(3);

    const result = computeApproxNearestBetweenObjects(layer, {
      sourceObjectId: 'o:24381_1001:0',
      targetObjectId: 'o:24381_1002:0',
    });

    expect(result).toBeTruthy();
    expect(result?.distance).toBeCloseTo(2, 6);
    expect(result?.sourcePoint[0]).toBeCloseTo(0.5, 6);
    expect(result?.targetPoint[0]).toBeCloseTo(2.5, 6);
    expect(result?.sourcePoint[1]).toBeCloseTo(result?.targetPoint[1] ?? 0, 6);
    expect(result?.sourcePoint[2]).toBeCloseTo(result?.targetPoint[2] ?? 0, 6);
  });

  it('倾斜平行管的两个估算点都在管壁上，包围盒角点和离面拾取点不能缩短间距', () => {
    const layer = new DTXLayer({ maxVertices: 4096, maxIndices: 4096, maxObjects: 16 });
    layer.addGeometry('tube', new CylinderGeometry(0.01, 0.01, 2, 32));
    const angle = 0.01;
    const normal = new Vector3(0, -Math.sin(angle), Math.cos(angle));
    const placement = new Matrix4().makeRotationX(angle);
    layer.addObject('a', 'tube', placement);
    layer.addObject('b', 'tube', placement.clone().setPosition(normal.clone().multiplyScalar(0.2)));

    for (const [sourceObjectId, targetObjectId] of [['a', 'b'], ['b', 'a']] as const) {
      const result = computeApproxNearestBetweenObjects(layer, {
        sourceObjectId, targetObjectId, sourceHitPoint: [0, 0, 0.1],
      })!;
      expect(result.distance).toBeCloseTo(0.18, 6);
      const a = new Vector3(...result.sourcePoint);
      const b = new Vector3(...result.targetPoint);
      expect(layer.closestPointToObject(sourceObjectId, a)?.distance).toBeLessThan(1e-8);
      expect(layer.closestPointToObject(targetObjectId, b)?.distance).toBeLessThan(1e-8);
      expect(a.distanceTo(b)).toBeCloseTo(result.distance, 8);
    }
  });

  it('只有包围盒和拾取点、没有三角面时不能生成距离', () => {
    const layer = createLayerWithBoxes(3);
    const read = layer.getObjectGeometryData.bind(layer);
    vi.spyOn(layer, 'getObjectGeometryData').mockImplementation(id => id.endsWith('1001:0') ? null : read(id));
    expect(computeApproxNearestBetweenObjects(layer, {
      sourceObjectId: 'o:24381_1001:0', targetObjectId: 'o:24381_1002:0', sourceHitPoint: [1, 0, 0],
    })).toBeNull();
  });

  it('同对象或空几何时不返回结果', () => {
    const layer = createLayerWithBoxes(3);

    expect(computeApproxNearestBetweenObjects(layer, {
      sourceObjectId: 'o:24381_1001:0',
      targetObjectId: 'o:24381_1001:0',
    })).toBeNull();

    const emptyLayer = {
      getObjectBoundingBox: vi.fn(() => null),
      getObjectGeometryData: vi.fn(() => ({
        geometry: new BufferGeometry(),
        matrix: new Matrix4(),
      })),
      closestPointToObject: vi.fn(() => null),
    } as unknown as DTXLayer;

    expect(computeApproxNearestBetweenObjects(emptyLayer, {
      sourceObjectId: 'o:empty_a:0',
      targetObjectId: 'o:empty_b:0',
    })).toBeNull();
  });
});

describe('useDtxTools object measure tree flow', () => {
  beforeEach(() => {
    selectedRefnos.value = [];
    selectedRefno.value = null;
    vi.clearAllMocks();
    const store = useToolStore();
    store.clearAll();
    store.setToolMode('none');
    useClearanceStore().clearRecords();
  });

  it('树双选后应自动生成一次测量，并对同一对 refno 去重；reset 后允许再次生成', async () => {
    const store = useToolStore();
    const layer = createLayerWithBoxes(3);
    const tools = useDtxTools({
      dtxViewerRef: ref(createViewerStub() as any),
      dtxLayerRef: shallowRef<DTXLayer | null>(layer),
      selectionRef: ref({} as any),
      overlayContainerRef: ref(null),
      store,
      compatViewerRef: ref(null),
      requestRender: null,
    });

    tools.refreshReadyState();
    store.setToolMode('measure_object_to_object');
    await nextTick();

    selectionStoreMock.setSelectedRefnos(['24381_1001', '24381_1002'], '24381_1002');
    await nextTick();

    // #58：构件最近点归 ClearanceStore（component-to-component / sampled-object），
    // 不再写 classic measurement。
    const clearanceStore = useClearanceStore();
    expect(store.measurements.value).toHaveLength(0);
    expect(clearanceStore.records.value).toHaveLength(1);
    const rec = clearanceStore.records.value[0]!;
    expect(rec.kind).toBe('component-to-component');
    expect(rec.inputs.sourceRefno).toBe('24381_1001');
    expect(rec.inputs.targetRefno).toBe('24381_1002');
    expect(rec.provenance.method).toBe('sampled-object');
    expect(rec.provenance.accuracyClass).toBe('approximate-sampled');
    expect(rec.snapshot?.distanceM).toBeCloseTo(2, 6);
    expect(rec.snapshot?.witness).toBe('closest-points');
    expect(tools.objectToObjectUiState.value).toMatchObject({
      sourceRefno: '24381_1001', targetRefno: '24381_1002', canReset: true,
    });
    expect(tools.objectToObjectUiState.value.statusText).toMatch(/^估算距离 /);

    selectionStoreMock.setSelectedRefnos(['24381_1001', '24381_1002'], '24381_1002');
    await nextTick();
    expect(clearanceStore.records.value).toHaveLength(1);

    tools.cancelMeasurementInteraction();
    selectionStoreMock.setSelectedRefnos([], null);
    await nextTick();
    selectionStoreMock.setSelectedRefnos(['24381_1001', '24381_1002'], '24381_1002');
    await nextTick();

    // 同一对 refno → 同一 clearanceRecordId：重测是重算（upsert），不是再加一条。
    expect(clearanceStore.records.value).toHaveLength(1);
  });

  it('超过两个构件或目标未加载时不生成测量，并给出状态提示', async () => {
    const store = useToolStore();
    const layer = createLayerWithBoxes(3);
    const tools = useDtxTools({
      dtxViewerRef: ref(createViewerStub() as any),
      dtxLayerRef: shallowRef<DTXLayer | null>(layer),
      selectionRef: ref({} as any),
      overlayContainerRef: ref(null),
      store,
      compatViewerRef: ref(null),
      requestRender: null,
    });

    tools.refreshReadyState();
    store.setToolMode('measure_object_to_object');
    await nextTick();

    selectionStoreMock.setSelectedRefnos(['24381_1001', '24381_1002', '24381_1003'], '24381_1003');
    await nextTick();
    expect(useClearanceStore().records.value).toHaveLength(0);
    expect(tools.statusText.value).toBe('该模式仅支持两个构件');

    selectionStoreMock.setSelectedRefnos(['24381_1001', '24381_9999'], '24381_9999');
    await nextTick();
    expect(useClearanceStore().records.value).toHaveLength(0);
    expect(tools.statusText.value).toBe('请先显示这两个构件后再测量');
  });

  /** 点一下（pointer down + up），等异步工具流程跑完。 */
  async function clickOnce(tools: ReturnType<typeof useDtxTools>): Promise<void> {
    const canvas = createCanvasStub();
    const event = createPointerEventStub();
    tools.onCanvasPointerDown(canvas, event);
    tools.onCanvasPointerUp(canvas, event);
    await flushAsyncToolWork();
  }

  /** 两次点选（先第一根管、再第二根），走到 `completePipeToPipeSpacing`。 */
  async function clickTwoPipes(tools: ReturnType<typeof useDtxTools>): Promise<void> {
    await clickOnce(tools);
    await clickOnce(tools);
  }

  function centerlineSegment(refno: string, order: number, start: [number, number, number], end: [number, number, number], noun = 'TUBI') {
    return {
      refno,
      order,
      noun,
      implicit: refno.includes('~'),
      start: { x: start[0], y: start[1], z: start[2] },
      end: { x: end[0], y: end[1], z: end[2] },
      length_mm: Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2]),
      outside_diameter_mm: null,
    };
  }

  /** 两条 BRAN：`24381_1000` 沿 x 直跑 2000；`24381_2000` 与它平行、抬高 600，再拐个弯（那一截配不上）。 */
  function installTwoParallelBrans(): void {
    ownerBranByRefno.clear();
    ownerBranByRefno.set('24381_1001', '24381_1000');
    ownerBranByRefno.set('24381_1002', '24381_2000');
    ownerBranByRefno.set('24381_1003', '24381_2000');
    centerlineByRefno.clear();
    centerlineByRefno.set('24381_1000', {
      refno: '24381_1000', dbnum: 24381, segment_count: 1, outside_diameter_mm: 114.3, centerline_bbox: null, warnings: [],
      segments: [centerlineSegment('Head~24381_1001', 0, [0, 0, 0], [2000, 0, 0])],
    });
    centerlineByRefno.set('24381_2000', {
      refno: '24381_2000', dbnum: 24381, segment_count: 3, outside_diameter_mm: 168.3, centerline_bbox: null, warnings: [],
      segments: [
        centerlineSegment('Head~24381_1002', 0, [500, 0, 600], [2500, 0, 600]),
        centerlineSegment('24381_1002', 1, [2500, 0, 600], [2600, 100, 600], 'ELBO'),
        centerlineSegment('24381_1002~24381_1003', 2, [2600, 100, 600], [2600, 1100, 600]),
      ],
    });
  }

  function createPipeMeasureTools(
    mode: 'measure_pipe_to_pipe' | 'measure_pipe_to_structure',
    hits: { objectId: string; point: Vector3 }[],
    layer = createLayerWithBoxes(3),
  ) {
    const store = useToolStore();
    const tools = useDtxTools({
      dtxViewerRef: ref(createViewerStub() as any),
      dtxLayerRef: shallowRef<DTXLayer | null>(layer),
      selectionRef: ref({
        pickPoint: vi.fn(() => hits.shift() ?? null),
      } as any),
      overlayContainerRef: ref(null),
      store,
      compatViewerRef: ref(null),
      requestRender: null,
    });
    tools.refreshReadyState();
    store.setToolMode(mode);
    return tools;
  }

  function pickParallelPipes() {
    installTwoParallelBrans();
    return createPipeMeasureTools('measure_pipe_to_pipe', [
      { objectId: 'o:24381_1001:0', point: new Vector3() },
      { objectId: 'o:24381_1002:0', point: new Vector3(3, 0, 0) },
    ]);
  }

  it('点测断开的共线直段与空档内的另一根管，不生成虚假中心距', async () => {
    const tools = pickParallelPipes();
    centerlineByRefno.set('24381_1000', {
      refno: '24381_1000', dbnum: 7997, outside_diameter_mm: 114.3, warnings: [],
      segments: [centerlineSegment('Head~24381_1001', 0, [0, 0, 0], [400, 0, 0]),
        centerlineSegment('24381_1004~Tail', 2, [2600, 0, 0], [3000, 0, 0])],
    });
    await nextTick();
    await clickTwoPipes(tools);
    expect(useClearanceStore().records.value).toHaveLength(0);
  });

  it('历史对比时不请求中心线', async () => {
    const clearance = useClearanceStore();
    clearance.bindPersistence('compare', null, false);
    try {
      const tools = pickParallelPipes();
      await nextTick();
      await clickTwoPipes(tools);
      expect(genModelV1SpatialCenterline).not.toHaveBeenCalled();
      expect(clearance.records.value).toHaveLength(0);
    } finally { clearance.detachPersistence(); }
  });

  it.each(['清空', '取最新', '切换作用域', '退出工具'])('%s 后忽略迟到的点测请求', async action => {
    const clearance = useClearanceStore();
    const tools = pickParallelPipes();
    const sync = useGetWorkMeasurementSync();
    const line = centerlineByRefno.get('24381_1000');
    let finish!: () => void;
    centerlineByRefno.set('24381_1000', new Promise(resolve => { finish = () => resolve(line); }));
    try {
      await nextTick();
      await clickTwoPipes(tools);
      expect(genModelV1SpatialCenterline).toHaveBeenCalledTimes(2);
      if (action === '清空') clearance.clearRecords();
      if (action === '取最新') sync.captureBeforeGetWork();
      if (action === '切换作用域') clearance.bindPersistence('new-project', null);
      if (action === '退出工具') useToolStore().setToolMode('none');
      finish();
      await flushAsyncToolWork();
      expect(clearance.records.value).toHaveLength(0);
    } finally {
      sync.resetForTests();
      clearance.detachPersistence();
    }
  });

  it('管-管间距：两次点选解到两条 BRAN，取两条中心线，一对平行直段一条 ClearanceRecord（#63）', async () => {
    installTwoParallelBrans();
    const tools = createPipeMeasureTools('measure_pipe_to_pipe', [
      { objectId: 'o:24381_1001:0', point: new Vector3(0, 0, 0) },
      { objectId: 'o:24381_1002:0', point: new Vector3(3, 0, 0) },
    ]);
    await nextTick();

    await clickOnce(tools);
    expect(tools.statusText.value).toBe('已选管道 24381_1000（点选 24381_1001），请选择另一根管道');
    expect(genModelV1SpatialCenterline).not.toHaveBeenCalled();

    await clickOnce(tools);
    expect(genModelV1SpatialCenterline.mock.calls.map((call) => call[0])).toEqual(['24381_1000', '24381_2000']);
    const records = useClearanceStore().records.value;
    expect(records).toHaveLength(1);
    const record = records[0]!;
    expect(record.kind).toBe('component-to-component');
    // inputs 是两条直段的首段 refno（record id 由 inputs 唯一决定），BRAN refno 在 provenance operand
    expect(record.inputs).toEqual({ sourceRefno: 'Head~24381_1001', targetRefno: 'Head~24381_1002', targetKind: 'any' });
    expect(record.provenance.method).toBe('parallel-centerline');
    expect(record.provenance.accuracyClass).toBe('exact-centerline');
    expect(record.provenance.coordinateSpace).toBe('design-world');
    expect(record.provenance.source).toEqual({ entityId: '24381_1000', refno: '24381_1000', segmentRefno: 'Head~24381_1001' });
    expect(record.provenance.target).toEqual({ entityId: '24381_2000', refno: '24381_2000', segmentRefno: 'Head~24381_1002' });
    expect(record.snapshot?.distanceM).toBeCloseTo(0.6, 9);
    expect(record.snapshot?.intersects).toBe(false);
    expect(record.snapshot?.sourcePoint).toEqual([1.25, 0, 0]);
    expect(record.snapshot?.targetPoint).toEqual([1.25, 0, 0.6]);
    expect(record.snapshot?.vector).toEqual([0, 0, 0.6]);
    expect(record.snapshot?.sourceLeafRefno).toBe('Head~24381_1001');
    expect(record.snapshot?.targetLeafRefno).toBe('Head~24381_1002');
    expect(record.snapshot?.targetLeafNoun).toBe('TUBI');
    expect(record.snapshot?.witness).toBe('closest-points');
    expect(record.derivedDimensionId).toBeNull();
    // 全局默认显示单位为 mm + 0 位小数（E3D 惯例，V2 迁移）；中心线上的中心距是精确值，不标「估算」
    expect(tools.statusText.value).toBe('24381_1000 ↔ 24381_2000，1 对平行直段，中心距 600mm');
    expect(tools.statusText.value).not.toContain('估算');
    expect(tools.statusText.value).not.toContain('尺寸');
  });

  it('超过四对平行直段时，保留全部记录并在状态栏显示含末段在内的最小中心距', async () => {
    installTwoParallelBrans();
    const segments = [600, 500, 400, 300, 200].map((z, i) =>
      centerlineSegment(`24381_${2001 + i}`, i, [500, 0, z], [2500, 0, z]));
    centerlineByRefno.set('24381_2000', {
      refno: '24381_2000', dbnum: 24381, segment_count: segments.length,
      outside_diameter_mm: 168.3, centerline_bbox: null, warnings: [], segments,
    });
    const tools = createPipeMeasureTools('measure_pipe_to_pipe', [
      { objectId: 'o:24381_1001:0', point: new Vector3(0, 0, 0) },
      { objectId: 'o:24381_1002:0', point: new Vector3(3, 0, 0) },
    ]);
    await nextTick();
    await clickTwoPipes(tools);
    expect(useClearanceStore().records.value).toHaveLength(5);
    expect(tools.statusText.value).toContain('5 对平行直段，最小中心距 200mm');
  });

  it('管-管间距：点到不属于 BRAN 的构件、同一条 BRAN 点两次都只提示；没有平行直段清掉旧记录并直说', async () => {
    installTwoParallelBrans();
    // 第二条 BRAN 改成与第一条垂直：没有平行直段
    centerlineByRefno.set('24381_2000', {
      refno: '24381_2000', dbnum: 24381, segment_count: 1, outside_diameter_mm: null, centerline_bbox: null, warnings: [],
      segments: [centerlineSegment('Head~24381_1002', 0, [1000, -500, 600], [1000, 500, 600])],
    });
    const tools = createPipeMeasureTools('measure_pipe_to_pipe', [
      { objectId: 'o:24381_9999:0', point: new Vector3(0, 0, 0) },
      { objectId: 'o:24381_1001:0', point: new Vector3(0, 0, 0) },
      { objectId: 'o:24381_1001:0', point: new Vector3(1, 0, 0) },
      { objectId: 'o:24381_1002:0', point: new Vector3(3, 0, 0) },
    ]);
    await nextTick();
    expect(tools.statusText.value).toBe('选择第一根管道，测量平行直段的中心距。');

    await clickOnce(tools);
    expect(tools.statusText.value).toBe('24381_9999 不属于管道，请选择管件或直管');

    await clickOnce(tools);
    await clickOnce(tools);
    expect(tools.statusText.value).toBe('24381_1001 也属于管道 24381_1000，请选择另一根管道');
    expect(genModelV1SpatialCenterline).not.toHaveBeenCalled();

    await clickOnce(tools);
    expect(genModelV1SpatialCenterline).toHaveBeenCalledTimes(2);
    expect(tools.statusText.value).toBe('24381_1000 ↔ 24381_2000 无平行直段（1 / 1 条直段，容差 0.5°），已清除这对管道的旧记录');
    expect(tools.statusText.value).not.toContain('暂不创建尺寸');
    expect(useClearanceStore().records.value).toHaveLength(0);
  });

  it('管-管间距：同一对 BRAN 再测整组替换（反着点也认作同一对）', async () => {
    installTwoParallelBrans();
    const tools = createPipeMeasureTools('measure_pipe_to_pipe', [
      { objectId: 'o:24381_1001:0', point: new Vector3(0, 0, 0) },
      { objectId: 'o:24381_1002:0', point: new Vector3(3, 0, 0) },
      // 反着点：先 2000 的件、再 1000 的件
      { objectId: 'o:24381_1002:0', point: new Vector3(3, 0, 0) },
      { objectId: 'o:24381_1001:0', point: new Vector3(0, 0, 0) },
    ]);
    await nextTick();

    await clickOnce(tools);
    await clickOnce(tools);
    const first = useClearanceStore().records.value;
    expect(first).toHaveLength(1);
    const firstId = first[0]!.id;

    await clickOnce(tools);
    await clickOnce(tools);
    const second = useClearanceStore().records.value;
    // 整组替换：反着量出来的一对（方向互换 → 另一个 record id）顶替掉上一对，不叠加
    expect(second).toHaveLength(1);
    expect(second[0]!.id).not.toBe(firstId);
    expect(second[0]!.inputs).toEqual({ sourceRefno: 'Head~24381_1002', targetRefno: 'Head~24381_1001', targetKind: 'any' });
    expect(second[0]!.provenance.source.refno).toBe('24381_2000');
    expect(second[0]!.provenance.target.refno).toBe('24381_1000');
  });

  it('管-管间距：中心线接口失败只报状态，不落半成品记录', async () => {
    installTwoParallelBrans();
    genModelV1SpatialCenterline.mockRejectedValueOnce(new Error('centerline 503'));
    const tools = createPipeMeasureTools('measure_pipe_to_pipe', [
      { objectId: 'o:24381_1001:0', point: new Vector3(0, 0, 0) },
      { objectId: 'o:24381_1002:0', point: new Vector3(3, 0, 0) },
    ]);
    await nextTick();

    await clickOnce(tools);
    await clickOnce(tools);
    expect(tools.statusText.value).toBe('中心距计算失败：模型服务异常（503）');
    expect(useClearanceStore().records.value).toHaveLength(0);
  });

  describe('管-墙/柱净距（measure_pipe_to_structure → ClearanceRecord）', () => {
    const PIPE_REFNO = '24381_1001';
    const WALL_REFNO = '24381_5000';

    function createLayerWithWall(): DTXLayer {
      const layer = createLayerWithBoxes(3);
      layer.addGeometry('wall-geo', new BoxGeometry(0.2, 4, 4));
      layer.addObject(`o:${WALL_REFNO}:0`, 'wall-geo', new Matrix4().makeTranslation(4, 0, 0));
      return layer;
    }

    function installPipeToStructure(candidates: { refno: string; noun: string; distance_mm: number; dbnum?: number }[] = [
      { refno: WALL_REFNO, noun: 'WALL', distance_mm: 2000 },
    ]): void {
      objectIdsByRefno.clear();
      refnoTransformByRefno.clear();
      ownerBranByRefno.set(PIPE_REFNO, '24381_1000');
      objectIdsByRefno.set(PIPE_REFNO, [`o:${PIPE_REFNO}:0`]);
      objectIdsByRefno.set(WALL_REFNO, [`o:${WALL_REFNO}:0`]);
      genModelV1SpatialNearestClearance.mockResolvedValue({
        nearest_by_group: [{ noun: 'WALL', candidates }],
      });
    }

    it('成功路径生成 component-to-component 记录（sampled-object / approximate-sampled），不建尺寸', async () => {
      installPipeToStructure();
      const tools = createPipeMeasureTools('measure_pipe_to_structure', [
        { objectId: `o:${PIPE_REFNO}:0`, point: new Vector3(0, 0, 0) },
      ], createLayerWithWall());
      await nextTick();

      await clickOnce(tools);
      expect(genModelV1SpatialNearestClearance).toHaveBeenCalledTimes(1);
      const request = genModelV1SpatialNearestClearance.mock.calls[0]![0] as Record<string, unknown>;
      expect(request.sourceRefno).toBe('24381_1000');
      expect(request.sourceMode).toBe('bran_centerline');
      expect(request.groupBy).toBe('target_groups');
      expect(request.targetGroups).toEqual(['wall', 'column']);
      expect(request.targetNouns).toBeUndefined();

      const records = useClearanceStore().records.value;
      expect(records).toHaveLength(1);
      const record = records[0]!;
      expect(record.kind).toBe('component-to-component');
      expect(record.inputs).toEqual({ sourceRefno: PIPE_REFNO, targetRefno: WALL_REFNO, targetKind: 'any' });
      expect(record.provenance.method).toBe('sampled-object');
      expect(record.provenance.accuracyClass).toBe('approximate-sampled');
      expect(record.provenance.warnings).toEqual([
        { code: 'mesh_sampling', message: '按参考点和网格采样估算，仅供参考' },
      ]);
      expect(record.targetNoun).toBe('WALL');
      expect(record.snapshot?.targetLeafNoun).toBe('WALL');
      expect(record.snapshot?.witness).toBe('closest-points');
      expect(record.snapshot?.distanceM).toBeGreaterThan(0);
      expect(record.derivedDimensionId).toBeNull();
      expect(tools.statusText.value).toContain('估算净距');
      expect(tools.statusText.value).toContain('网格采样');
      expect(tools.statusText.value).not.toContain('画出尺寸');
    });

    it('目标由项目元数据路由，环管中心到柱的距离不参与净距比较', async () => {
      installPipeToStructure([{ refno: WALL_REFNO, noun: 'COLU', distance_mm: 0 }]);
      const layer = new DTXLayer({ maxVertices: 8192, maxIndices: 65536, maxObjects: 16 });
      layer.addGeometry('ring', new TorusGeometry(0.45, 0.05, 20, 96));
      layer.addGeometry('post', new CylinderGeometry(0.05, 0.05, 2, 96).rotateX(Math.PI / 2));
      layer.addObject(`o:${PIPE_REFNO}:0`, 'ring', new Matrix4());
      layer.addObject(`o:${WALL_REFNO}:0`, 'post', new Matrix4());
      const tools = createPipeMeasureTools('measure_pipe_to_structure', [
        { objectId: `o:${PIPE_REFNO}:0`, point: new Vector3(0.5, 0, 0) },
      ], layer);
      await nextTick();
      await clickOnce(tools);
      expect(resolveDtxObjectIdsByRefnoSpy).toHaveBeenCalledWith(7997, WALL_REFNO);
      expect(useClearanceStore().records.value[0]?.snapshot?.distanceM).toBeCloseTo(0.35, 2);
    });

    it('候选为空 / 目标未加载 / 最近点失败：不落记录', async () => {
      installPipeToStructure([]);
      const tools = createPipeMeasureTools('measure_pipe_to_structure', [
        { objectId: `o:${PIPE_REFNO}:0`, point: new Vector3(0, 0, 0) },
        { objectId: `o:${PIPE_REFNO}:0`, point: new Vector3(0, 0, 0) },
        { objectId: `o:${PIPE_REFNO}:0`, point: new Vector3(0, 0, 0) },
      ], createLayerWithWall());
      await nextTick();

      await clickOnce(tools);
      expect(tools.statusText.value).toBe('未找到可用墙/柱候选');
      expect(useClearanceStore().records.value).toHaveLength(0);

      // 候选有，但目标没加载到场景（resolveDtxObjectIdsByRefno 空）
      installPipeToStructure();
      objectIdsByRefno.delete(WALL_REFNO);
      await clickOnce(tools);
      expect(tools.statusText.value).toBe('候选对象未加载到当前场景');
      expect(useClearanceStore().records.value).toHaveLength(0);

      // 目标加载了，但 closestPointToObject 全空 → 最近点计算失败
      installPipeToStructure();
      const layerNoClosest = createLayerWithWall();
      vi.spyOn(layerNoClosest, 'closestPointToObject').mockReturnValue(null);
      const toolsNoGeom = createPipeMeasureTools('measure_pipe_to_structure', [
        { objectId: `o:${PIPE_REFNO}:0`, point: new Vector3(0, 0, 0) },
      ], layerNoClosest);
      await clickOnce(toolsNoGeom);
      expect(toolsNoGeom.statusText.value).toBe('最近点计算失败');
      expect(useClearanceStore().records.value).toHaveLength(0);
    });

    it('支持跨库目标（优先使用响应中的 dbnum）并接受 COLU / SCTN / PANE 候选', async () => {
      const CROSS_DB_COLU = '17496_8800';
      const layer = createLayerWithWall();
      layer.addGeometry('colu-geo', new BoxGeometry(0.4, 0.4, 4));
      layer.addObject(`o:${CROSS_DB_COLU}:0`, 'colu-geo', new Matrix4().makeTranslation(3.5, 0, 0));

      resolveDtxObjectIdsByRefnoSpy.mockClear();
      installPipeToStructure([{ refno: CROSS_DB_COLU, dbnum: 8301, noun: 'COLU', distance_mm: 1500 }]);
      objectIdsByRefno.set(CROSS_DB_COLU, [`o:${CROSS_DB_COLU}:0`]);

      const tools = createPipeMeasureTools('measure_pipe_to_structure', [
        { objectId: `o:${PIPE_REFNO}:0`, point: new Vector3(0, 0, 0) },
      ], layer);
      await nextTick();

      await clickOnce(tools);
      expect(resolveDtxObjectIdsByRefnoSpy).toHaveBeenCalledWith(8301, CROSS_DB_COLU);
      const records = useClearanceStore().records.value;
      expect(records).toHaveLength(1);
      expect(records[0]?.inputs.targetRefno).toBe(CROSS_DB_COLU);
      expect(records[0]?.targetNoun).toBe('COLU');
    });

    it('取消或切换模式后，迟到的管-墙/柱异步回包会被丢弃而不写入记录', async () => {
      installPipeToStructure();
      let resolveReq!: (value: { nearest_by_group: { noun: string; candidates: { refno: string; noun: string; distance_mm: number }[] }[] }) => void;
      genModelV1SpatialNearestClearance.mockImplementationOnce(() => new Promise((resolve) => {
        resolveReq = resolve;
      }));

      const tools = createPipeMeasureTools('measure_pipe_to_structure', [
        { objectId: `o:${PIPE_REFNO}:0`, point: new Vector3(0, 0, 0) },
      ], createLayerWithWall());
      await nextTick();

      const pendingClick = clickOnce(tools);
      // 计算进行中按 ESC / 切出工具
      useToolStore().setToolMode('none');
      await nextTick();

      resolveReq({
        nearest_by_group: [{ noun: 'WALL', candidates: [{ refno: WALL_REFNO, noun: 'WALL', distance_mm: 2000 }] }],
      });
      await pendingClick;
      expect(useClearanceStore().records.value).toHaveLength(0);
    });

    it('ESC 取消 pick_refno / pick_refno_box 应调用 cancelPickRefno 触发 onCancel 并清空 pickedRefnos', async () => {
      const store = useToolStore();
      const tools = createPipeMeasureTools('measure_pipe_to_structure', [], createLayerWithWall());
      store.setToolMode('none');
      await nextTick();

      const onCancelPick = vi.fn();
      store.startPickRefno(['WALL'], vi.fn(), onCancelPick);
      store.addPickedRefno('24381_5000');
      tools.cancelMeasurementInteraction();
      expect(onCancelPick).toHaveBeenCalledTimes(1);
      expect(store.toolMode.value).toBe('none');
      expect(store.pickedRefnos.value).toEqual([]);

      const onCancelBox = vi.fn();
      store.startBoxPickRefno(['BRAN'], vi.fn(), onCancelBox);
      store.addPickedRefno('24381_1000');
      tools.cancelMeasurementInteraction();
      expect(onCancelBox).toHaveBeenCalledTimes(1);
      expect(store.toolMode.value).toBe('none');
      expect(store.pickedRefnos.value).toEqual([]);
    });

    it('DTXLayer.closestPointToObject 带 maxDistance 剪枝时与全量遍历数学等价，超出上界返回 null', () => {
      const layer = createLayerWithWall();
      const queryPoint = new Vector3(0.5, 0.2, -0.3);
      const full = layer.closestPointToObject(`o:${WALL_REFNO}:0`, queryPoint);
      expect(full).not.toBeNull();

      const pruned = layer.closestPointToObject(`o:${WALL_REFNO}:0`, queryPoint, full!.distance + 0.5);
      expect(pruned).not.toBeNull();
      expect(pruned!.distance).toBeCloseTo(full!.distance, 9);
      expect(pruned!.point.distanceTo(full!.point)).toBeLessThan(1e-9);

      const rejected = layer.closestPointToObject(`o:${WALL_REFNO}:0`, queryPoint, full!.distance - 0.1);
      expect(rejected).toBeNull();
    });

    it.each([
      ['nearest-clearance 503', '模型服务异常（503）'],
      ['Failed to fetch', '无法连接模型服务'],
    ])('接口抛错 %s 只报中文状态，不落半成品记录', async (message, reason) => {
      installPipeToStructure();
      genModelV1SpatialNearestClearance.mockRejectedValue(new Error(message));
      const tools = createPipeMeasureTools('measure_pipe_to_structure', [
        { objectId: `o:${PIPE_REFNO}:0`, point: new Vector3(0, 0, 0) },
      ], createLayerWithWall());
      await nextTick();

      await clickOnce(tools);
      expect(tools.statusText.value).toBe(`净距计算失败：${reason}`);
      expect(useClearanceStore().records.value).toHaveLength(0);
    });
  });

});
