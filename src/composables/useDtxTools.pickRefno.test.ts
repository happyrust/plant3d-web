import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';

import { Vector3 } from 'three';

import { createRectAnnotationRecordFromObb, isDtxInteractionReady, resolveTextAnnotationMarkerClickAction, resolveTextAnnotationMarkerDoubleClickAction, resolveTextAnnotationMarkerSingleClickAction } from './dtxTools/annotationRecords';
import { computeCloudLayout, buildCloudBillboardPolyline } from './dtxTools/cloudGeometry';
import { buildPickRefnoCandidates, buildPickTubeCandidates, isSamePickAnchor, isSamePickCandidateSequence, isTubePickFilter, nextPickCandidateIndex, resolveBoxPickRefnos, resolvePickedRefnoForFilter } from './dtxTools/pickCandidates';
import { useDtxTools } from './useDtxTools';
import { useToolStore } from './useToolStore';

import type { Obb } from './useToolStore';

import { present } from '@/testing/present';

vi.mock('@/composables/useSelectionStore', () => ({
  useSelectionStore: () => ({
    selectedRefno: ref<string | null>(null),
    selectedRefnos: ref<string[]>([]),
    propertiesLoading: ref(false),
    propertiesError: ref(null),
    propertiesData: ref(null),
    fullName: ref(null),
    loadProperties: vi.fn(),
    clearSelection: vi.fn(),
    setSelectedRefno: vi.fn(),
    setSelectedRefnos: vi.fn(),
  }),
}));

describe('resolvePickedRefnoForFilter', () => {
  beforeEach(() => {
    // no-op: pure function tests only
  });

  it('点到 TUBI 且 noun 缺失时，仍尝试回溯 owner BRAN', () => {
    const findNoun = () => null;
    const findOwner = (refno: string) => refno === 'tubi_1' ? 'bran_1' : null;

    expect(resolvePickedRefnoForFilter('tubi_1', ['BRAN'], findNoun, findOwner)).toBe('bran_1');
  });

  it('owner refno 可解析但 owner noun 缺失时，仍应通过 BRAN 过滤', () => {
    const findNoun = (refno: string) => refno === 'tubi_3' ? 'TUBI' : null;
    const findOwner = (refno: string) => refno === 'tubi_3' ? 'bran_4' : null;

    expect(resolvePickedRefnoForFilter('tubi_3', ['BRAN'], findNoun, findOwner)).toBe('bran_4');
  });

  it('点到 TUBI 且无法回溯 owner BRAN 时，返回 null', () => {
    const findNoun = () => null;
    const findOwner = () => null;

    expect(resolvePickedRefnoForFilter('tubi_2', ['BRAN'], findNoun, findOwner)).toBeNull();
  });

  it('直接点到 BRAN 时，应保留当前 refno', () => {
    const findNoun = (refno: string) => refno === 'bran_3' ? 'BRAN' : null;
    const findOwner = () => 'bran_should_not_be_used';

    expect(resolvePickedRefnoForFilter('bran_3', ['BRAN'], findNoun, findOwner)).toBe('bran_3');
  });
});

describe('resolveBoxPickRefnos', () => {
  it('无 noun 过滤时原样返回框选结果', () => {
    expect(resolveBoxPickRefnos(['a', 'b'], [], () => null)).toEqual({
      kind: 'ok',
      refnos: ['a', 'b'],
    });
  });

  it('部分 noun 可解析时，只保留命中过滤的构件', () => {
    const findNoun = (refno: string) => (refno === 'bran_1' ? 'BRAN' : refno === 'valv_1' ? 'VALV' : null);

    expect(resolveBoxPickRefnos(['bran_1', 'valv_1', 'unknown_1'], ['BRAN'], findNoun)).toEqual({
      kind: 'ok',
      refnos: ['bran_1'],
    });
  });

  it('只查到所属管道时仍按首次命中顺序去重，其他筛选不查管道', () => {
    const findBran = vi.fn((refno: string) => refno === 'bend' ? 'pipe' : null);
    expect(resolveBoxPickRefnos(['bend', 'bend'], ['BRAN'], () => null, findBran)).toEqual({
      kind: 'ok', refnos: ['pipe'],
    });
    findBran.mockClear();
    expect(resolveBoxPickRefnos(['bend'], ['WALL'], () => 'BEND', findBran)).toEqual({
      kind: 'ok', refnos: [],
    });
    expect(findBran).not.toHaveBeenCalled();
  });

  it('一个 noun 都解析不出来时报告类型缓存未就绪，而不是返回空集', () => {
    expect(resolveBoxPickRefnos(['a', 'b'], ['BRAN'], () => null)).toEqual({
      kind: 'noun_unavailable',
    });
  });

  it('框选本身为空时不算类型缓存未就绪', () => {
    expect(resolveBoxPickRefnos([], ['BRAN'], () => null)).toEqual({
      kind: 'ok',
      refnos: [],
    });
  });
});

describe('buildPickRefnoCandidates', () => {
  const passthrough = (refno: string) => refno;

  it('按距离由近到远排列光标射线上的重叠构件', () => {
    const candidates = buildPickRefnoCandidates(
      [
        { entityId: 'C', objectId: 'o:C:0', distance: 30 },
        { entityId: 'A', objectId: 'o:A:0', distance: 5 },
        { entityId: 'B', objectId: 'o:B:0', distance: 12 },
      ],
      [],
      passthrough,
    );

    expect(candidates.map((c) => c.refno)).toEqual(['A', 'B', 'C']);
  });

  it('同一 refno 的多次命中只保留最靠前的一次', () => {
    const candidates = buildPickRefnoCandidates(
      [
        { entityId: 'TUBI-2', objectId: 'o:TUBI-2:0', distance: 20 },
        { entityId: 'TUBI-1', objectId: 'o:TUBI-1:0', distance: 8 },
      ],
      ['BRAN'],
      () => 'BRAN-1',
    );

    expect(candidates).toEqual([
      { refno: 'BRAN-1', hitRefno: 'TUBI-1', distance: 8 },
    ]);
  });

  it('过滤不通过的命中直接丢弃，不占用轮换位', () => {
    const candidates = buildPickRefnoCandidates(
      [
        { entityId: 'STRUCT', objectId: 'o:STRUCT:0', distance: 3 },
        { entityId: 'PIPE', objectId: 'o:PIPE:0', distance: 9 },
      ],
      ['BRAN'],
      (refno) => (refno === 'PIPE' ? 'BRAN-1' : null),
    );

    expect(candidates.map((c) => c.refno)).toEqual(['BRAN-1']);
  });

  it('保留命中的子构件 refno，供目标本身无几何时兜底高亮', () => {
    const candidates = buildPickRefnoCandidates(
      [{ entityId: 'TUBI-9', objectId: 'o:TUBI-9:0', distance: 4 }],
      ['BRAN'],
      () => 'BRAN-9',
    );

    expect(candidates[0]).toEqual({ refno: 'BRAN-9', hitRefno: 'TUBI-9', distance: 4 });
  });
});

describe('buildPickTubeCandidates', () => {
  it('按场景对象认直段身份键：一个键只留最靠前的命中，没有直段身份的命中（管件）不进候选', () => {
    const keys: Record<string, string> = { 'o:B1:3': 'B1#F1-E1#0', 'o:B1:4': 'B1#E1-B1#0' };
    const candidates = buildPickTubeCandidates(
      [
        { entityId: 'B1', objectId: 'o:B1:4', distance: 30 },
        { entityId: 'F1', objectId: 'o:F1:0', distance: 2 },
        { entityId: 'B1', objectId: 'o:B1:3', distance: 12 },
        { entityId: 'B1', objectId: 'o:B1:3', distance: 9 },
      ],
      (objectId) => keys[objectId] ?? null,
    );

    expect(candidates).toEqual([
      { refno: 'B1#F1-E1#0', hitRefno: 'B1', distance: 9 },
      { refno: 'B1#E1-B1#0', hitRefno: 'B1', distance: 30 },
    ]);
    expect(isTubePickFilter(['TUBI'])).toBe(true);
    expect(isTubePickFilter(['BRAN'])).toBe(false);
  });
});

describe('nextPickCandidateIndex', () => {
  it('正向轮换到末尾后回到第一个', () => {
    expect(nextPickCandidateIndex(0, 3)).toBe(1);
    expect(nextPickCandidateIndex(2, 3)).toBe(0);
  });

  it('反向轮换（Shift+Tab）从第一个回到末尾', () => {
    expect(nextPickCandidateIndex(0, 3, -1)).toBe(2);
    expect(nextPickCandidateIndex(2, 3, -1)).toBe(1);
  });

  it('没有候选时固定返回 0', () => {
    expect(nextPickCandidateIndex(5, 0)).toBe(0);
  });
});

describe('isSamePickAnchor', () => {
  it('落在容差内视为原地重复点击', () => {
    expect(isSamePickAnchor({ x: 100, y: 100 }, { x: 103, y: 104 })).toBe(true);
  });

  it('超出容差视为新的一次拾取', () => {
    expect(isSamePickAnchor({ x: 100, y: 100 }, { x: 120, y: 100 })).toBe(false);
  });

  it('没有上一次锚点时不视为重复点击', () => {
    expect(isSamePickAnchor(null, { x: 0, y: 0 })).toBe(false);
  });
});

describe('isSamePickCandidateSequence', () => {
  const candidate = (refno: string, distance: number) => ({ refno, hitRefno: refno, distance });

  it('refno 顺序一致时认为仍是同一批候选', () => {
    expect(isSamePickCandidateSequence(
      [candidate('A', 1), candidate('B', 2)],
      [candidate('A', 1.01), candidate('B', 2.02)],
    )).toBe(true);
  });

  it('相机转动导致候选换人时不再轮换，而是重新拾取', () => {
    expect(isSamePickCandidateSequence(
      [candidate('A', 1), candidate('B', 2)],
      [candidate('B', 1), candidate('A', 2)],
    )).toBe(false);
    expect(isSamePickCandidateSequence(
      [candidate('A', 1)],
      [candidate('A', 1), candidate('B', 2)],
    )).toBe(false);
  });
});

describe('createRectAnnotationRecordFromObb', () => {
  it('creates an OBB-backed rectangle annotation anchored at the OBB center', () => {
    const obb: Obb = {
      center: [5, 6, 7],
      axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
      halfSize: [2, 3, 4],
      corners: [
        [3, 3, 3], [7, 3, 3], [7, 9, 3], [3, 9, 3],
        [3, 3, 11], [7, 3, 11], [7, 9, 11], [3, 9, 11],
      ],
    };

    const record = createRectAnnotationRecordFromObb({
      id: 'rect-1',
      objectIds: ['bran_1'],
      refnos: ['bran_1'],
      obb,
      title: '矩形批注 1',
      description: 'demo',
      createdAt: 123,
    });

    expect(record.objectIds).toEqual(['bran_1']);
    expect(record.refnos).toEqual(['bran_1']);
    expect(record.obb).toEqual(obb);
    expect(record.anchorWorldPos).toEqual([5, 6, 7]);
    expect(record.leaderEndWorldPos?.[0]).toBeCloseTo(8.500357124637429);
    expect(record.leaderEndWorldPos?.[1]).toBeCloseTo(9.500357124637429);
    expect(record.leaderEndWorldPos?.[2]).toBeCloseTo(9.423324163210527);
    expect(record.visible).toBe(true);
    expect(record.title).toBe('矩形批注 1');
  });
});

describe('computeCloudLayout', () => {
  it('keeps cloud size fixed in screen space and positions label off the cloud body', () => {
    const layout = computeCloudLayout(
      { x: 100, y: 80, visible: true, ndcZ: 0.2 },
      { x: 40, y: -10 },
      { width: 120, height: 60 },
    );

    expect(layout.markerX).toBe(140);
    expect(layout.markerY).toBe(70);
    expect(layout.cloudCenterX).toBe(140);
    expect(layout.cloudCenterY).toBe(70);
    expect(layout.labelX).toBe(218);
    expect(layout.labelY).toBe(70);
    expect(layout.labelAlign).toBe('left');
  });

  it('falls back to a stable default offset and clamps oversized marquee dimensions', () => {
    const layout = computeCloudLayout(
      { x: 160, y: 90, visible: true, ndcZ: 0.3 },
      undefined,
      { width: 400, height: 12 },
    );

    expect(layout.markerX).toBe(296);
    expect(layout.markerY).toBe(48);
    expect(layout.cloudCenterX).toBe(296);
    expect(layout.cloudCenterY).toBe(48);
    expect(layout.labelX).toBe(424);
    expect(layout.labelY).toBe(48);
    expect(layout.labelAlign).toBe('left');
  });

  it('supports left-side labels when the cloud is offset left of the anchor', () => {
    const layout = computeCloudLayout(
      { x: 200, y: 120, visible: true, ndcZ: 0.1 },
      { x: -50, y: 20 },
      { width: 100, height: 50 },
    );

    expect(layout.labelAlign).toBe('right');
    expect(layout.cloudCenterX).toBe(150);
    expect(layout.cloudCenterY).toBe(140);
    expect(layout.labelX).toBe(82);
    expect(layout.labelY).toBe(140);
  });

  it('buildCloudBillboardPolyline produces a closed rect-like wavy polygon', () => {
    const anchor = new Vector3(0, 0, 0);
    const right = new Vector3(1, 0, 0);
    const up = new Vector3(0, 1, 0);
    const points = buildCloudBillboardPolyline(anchor, right, up, 120, 60, 16);

    expect(points.length).toBe((16 * 4 + 2) * 3);
    expect(points.length % 3).toBe(0);

    // 标成三元组：逐点取值，缺了当场失败，也免去下标访问的 undefined。
    const first: [number, number, number] = [present(points[0]), present(points[1]), present(points[2])];
    const last: [number, number, number] = [
      present(points[points.length - 3]),
      present(points[points.length - 2]),
      present(points[points.length - 1]),
    ];
    expect(last[0]).toBeCloseTo(first[0]);
    expect(last[1]).toBeCloseTo(first[1]);
    expect(last[2]).toBeCloseTo(first[2]);

    const xs = points.filter((_, index) => index % 3 === 0);
    const ys = points.filter((_, index) => index % 3 === 1);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);

    expect(minX).toBeLessThan(-58);
    expect(maxX).toBeGreaterThan(58);
    expect(minY).toBeLessThan(-28);
    expect(maxY).toBeGreaterThan(28);
    expect(maxX - minX).toBeGreaterThan(120);
    expect(maxY - minY).toBeGreaterThan(60);
  });

  it('buildCloudBillboardPolyline applies minimum rectangle size protection in fallback scenarios', () => {
    const anchor = new Vector3(0, 0, 0);
    const right = new Vector3(1, 0, 0);
    const up = new Vector3(0, 1, 0);
    const points = buildCloudBillboardPolyline(anchor, right, up, 1, 1, 16);

    const xs = points.filter((_, index) => index % 3 === 0);
    const ys = points.filter((_, index) => index % 3 === 1);
    const spanX = Math.max(...xs) - Math.min(...xs);
    const spanY = Math.max(...ys) - Math.min(...ys);

    expect(spanX).toBeGreaterThanOrEqual(12);
    expect(spanY).toBeGreaterThanOrEqual(12);
  });

});

describe('resolveTextAnnotationMarkerClickAction', () => {
  it('已最小化的文字批注水滴图钉，单击后应恢复展开并保持选中', () => {
    const result = resolveTextAnnotationMarkerSingleClickAction(true);

    expect(result.activate).toBe(true);
    expect(result.nextCollapsed).toBe(false);
    expect(result.nextState).toBeNull();
  });

  it('已展开的文字批注图钉，单击只选中不收起', () => {
    const result = resolveTextAnnotationMarkerSingleClickAction(false);

    expect(result.activate).toBe(true);
    expect(result.nextCollapsed).toBeNull();
    expect(result.nextState).toBeNull();
  });

  it('已展开的文字批注图钉，双击后收起', () => {
    const result = resolveTextAnnotationMarkerDoubleClickAction(false);

    expect(result.activate).toBe(true);
    expect(result.nextCollapsed).toBe(true);
    expect(result.nextState).toBeNull();
  });

  it('已收起的文字批注图钉，双击后展开', () => {
    const result = resolveTextAnnotationMarkerDoubleClickAction(true);

    expect(result.activate).toBe(true);
    expect(result.nextCollapsed).toBe(false);
    expect(result.nextState).toBeNull();
  });

  it('兼容旧 helper 名称时仍按单击语义处理，不把二次点击当详情入口', () => {
    const result = resolveTextAnnotationMarkerClickAction(
      { annotationId: 'anno-1', timestamp: 1000 },
      'anno-1',
      1100,
      false,
    );

    expect(result.activate).toBe(true);
    expect(result.nextCollapsed).toBeNull();
    expect(result.nextState).toBeNull();
  });
});

describe('isDtxInteractionReady', () => {
  it('当统计信息里 totalObjects 已大于 0 时，即使 compiled 仍为 false 也应允许交互', () => {
    const layer = {
      objectCount: 0,
      getVisibleObjectIds: () => [],
      getStats: () => ({
        totalVertices: 1024,
        totalIndices: 2048,
        totalObjects: 12,
        uniqueGeometries: 4,
        uniqueMaterials: 2,
        compiled: false,
      }),
    };

    expect(isDtxInteractionReady(layer as any)).toBe(true);
  });

  it('当对象已注册但 compiled 仍为 false 时，仍应允许交互工具进入 ready', () => {
    const layer = {
      objectCount: 3,
      getVisibleObjectIds: () => ['o:demo:0'],
      getStats: () => ({
        totalVertices: 0,
        totalIndices: 0,
        totalObjects: 0,
        uniqueGeometries: 1,
        uniqueMaterials: 1,
        compiled: false,
      }),
    };

    expect(isDtxInteractionReady(layer as any)).toBe(true);
  });

  it('当既未编译也没有任何对象时，应保持 not ready', () => {
    const layer = {
      objectCount: 0,
      getVisibleObjectIds: () => [],
      getStats: () => ({
        totalVertices: 0,
        totalIndices: 0,
        totalObjects: 0,
        uniqueGeometries: 0,
        uniqueMaterials: 0,
        compiled: false,
      }),
    };

    expect(isDtxInteractionReady(layer as any)).toBe(false);
  });
});

describe('useDtxTools.ready', () => {
  it('当 DTXLayer 只发生内部统计变化时，需要显式刷新 ready 状态', async () => {
    const layerState = {
      compiled: false,
      totalObjects: 0,
      objectCount: 0,
      visibleObjectIds: [] as string[],
    };
    const layer = {
      get objectCount() {
        return layerState.objectCount;
      },
      getVisibleObjectIds: () => layerState.visibleObjectIds,
      getStats: () => ({
        totalVertices: 0,
        totalIndices: 0,
        totalObjects: layerState.totalObjects,
        uniqueGeometries: 0,
        uniqueMaterials: 0,
        compiled: layerState.compiled,
      }),
    };
    const store = useToolStore();
    store.clearAll();

    const tools = useDtxTools({
      dtxViewerRef: ref(null),
      dtxLayerRef: ref(layer as any),
      selectionRef: ref(null),
      overlayContainerRef: ref(null),
      store,
      compatViewerRef: ref(null),
      requestRender: null,
    });

    expect(tools.ready.value).toBe(false);

    layerState.totalObjects = 8;
    layerState.objectCount = 8;
    layerState.visibleObjectIds = ['o:7997_demo:0'];

    await nextTick();
    expect(tools.ready.value).toBe(false);

    tools.refreshReadyState();
    await nextTick();

    expect(tools.ready.value).toBe(true);
  });
});
