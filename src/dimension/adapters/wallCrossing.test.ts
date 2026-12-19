import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BoxGeometry } from 'three';

import { crossingDimension, wallCrossings } from './wallCrossing';

const api = vi.hoisted(() => ({
  centerline: vi.fn(), nearby: vi.fn(), records: vi.fn(), surface: vi.fn(), mesh: vi.fn(),
}));
vi.mock('@/api/genModelV1Api', () => ({
  genModelV1SpatialCenterline: api.centerline, genModelV1SpatialNearestClearance: api.nearby,
  genModelV1PointToSurface: api.surface,
}));
vi.mock('@/model-source', () => ({ getModelSource: () => ({ meshes: { meshUrl: () => 'wall.mesh' } }) }));
vi.mock('@/model-source/genModelV1/modelRecords', () => ({ collectRecordsByAncestor: api.records }));
vi.mock('@/utils/parseMeshGeometry', () => ({ parseMeshGeometry: api.mesh }));

const version = { dbnum: 7, sesno: 11, databases: [
  { dbnum: 7, sesno: 11, db_type: 'DESI' }, { dbnum: 8, sesno: 21, db_type: 'DESI' },
] };
const tube = { refno: 'Head~1_2', implicit: true, noun: 'TUBI', order: 0, length_mm: 1200,
  start: { x: 400, y: 40, z: 300 }, end: { x: 1600, y: 40, z: 300 } };
const line = { refno: '1_1', dbnum: 7, source_version: version, segment_count: 1, segments: [tube] };
const wall = { noun: 'STWALL', refno: '2_1', dbnum: 8, intersects: true, distance_mm: 0 };
const near = {
  success: true, unit: 'mm', model_version: { dbnum: 7, sesno: 11 }, spatial_state: 'ready',
  coverage: 'global-tree', truncated_candidates: false, distance_method: 'centerline_aabb_clearance_mm',
  resolved_filters: { surface: false, group_by: 'noun', target_nouns: ['GWALL', 'WALL', 'STWALL'] },
  source: { kind: 'bran_centerline', refno: '1_1', dbnum: 7, segment_count: 1 },
  nearest_by_group: [{ group: 'STWALL', candidates: [wall] }], noun_counts: { STWALL: 1 },
};
const transform = { translation: [0, 0, 0], scale: [1, 1, 1], rotation: [0, 0, 0, 1] };
const body = { refno: '2_1', generic: 'STWALL', world_trans: { ...transform, translation: [1000, 0, 0] },
  insts: [{ transform, geo_hash: 'solid', is_tubi: false }] };
const records = { items: [body], pending: [], truncatedRoots: [], errors: {} };
const face = (sign: number) => ({
  success: true, unit: 'mm', method: 'point_to_surface', accuracy_class: 'exact-surface', error_bound_mm: 0.5,
  model: { target_sesno: 21 }, target: { refno: '2/1', noun: 'STWALL' },
  query_point: { x: 1000 + sign * 105, y: 40, z: 300 },
  result: {
    feature: 'face', target_leaf_refno: '2/1', target_leaf_noun: 'STWALL', distance_mm: 5,
    target_point: { x: 1000 + sign * 100, y: 40, z: 300 }, normal: { x: sign, y: 0, z: 0 },
  },
});
const run = (signal = new AbortController().signal) => wallCrossings('1_1', version, signal);

describe('穿墙中心核验', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.centerline.mockResolvedValue(line);
    api.nearby.mockResolvedValue(near);
    api.records.mockResolvedValue(records);
    const box = new BoxGeometry(200, 3000, 2000);
    api.mesh.mockReturnValue({ positions: box.getAttribute('position').array, indices: box.index!.array });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) })));
    api.surface.mockImplementation(async ({ point }) => face(point.x > 1000 ? 1 : -1));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('逐侧核实同一墙体，入口出口按管段顺序映射为设计米，标牌落在中点', async () => {
    const { crossings, skipped } = await run();
    expect(skipped).toBe(0);
    expect(crossings).toHaveLength(1);
    expect(crossings[0]).toMatchObject({ entry: [900, 40, 300], exit: [1100, 40, 300], center: [1000, 40, 300],
      wall: '2_1', segment: 'Head~1_2', id: 'wall-crossing:1_1:2_1:0' });
    expect(crossingDimension(crossings[0]!)).toMatchObject({
      source: 'branch-port', category: 'annotation',
      layout: { lines: [{ from: [0.9, 0.04, 0.3], to: [1.1, 0.04, 0.3] }], tag: { target: [1, 0.04, 0.3] } },
    });
  });

  it('排除弯头弦线、轴线延长线与仅命中包围盒的管段', async () => {
    for (const s of [{ ...tube, noun: 'ELBO', implicit: false }, { ...tube, end: { ...tube.end, x: 980 }, length_mm: 580 },
      { ...tube, start: { ...tube.start, z: 3000 }, end: { ...tube.end, z: 3000 } }]) {
      api.centerline.mockResolvedValueOnce({ ...line, segments: [s] });
      expect((await run()).crossings).toEqual([]);
    }
    expect(api.surface).not.toHaveBeenCalled();
  });

  it('拒绝过期的设计库、截断候选与不一致的管段长度', async () => {
    api.centerline.mockResolvedValueOnce({ ...line, source_version: { ...version, databases: [
      version.databases[0], { ...version.databases[1], sesno: 20 },
    ] } });
    await expect(run()).rejects.toThrow('版本');
    api.nearby.mockResolvedValueOnce({ ...near, truncated_candidates: true });
    await expect(run()).rejects.toThrow('不完整');
    api.nearby.mockResolvedValueOnce({ ...near, noun_counts: { STWALL: 2 } });
    await expect(run()).rejects.toThrow('不完整');
    api.centerline.mockResolvedValueOnce({ ...line, segments: [{ ...tube, length_mm: 50 }] });
    await expect(run()).rejects.toThrow('轴线');
  });

  it('组计数必须与返回的各类墙体逐项对应，漏组或重复组都不能当作查全', async () => {
    for (const change of [
      { distance_method: 'aabb' },
      { resolved_filters: { ...near.resolved_filters, target_nouns: ['STWALL'] } },
      { noun_counts: { STWALL: 1, WALL: 1 } },
      { nearest_by_group: [] },
      { nearest_by_group: [near.nearest_by_group[0], { group: 'STWALL', candidates: [] }] },
      { nearest_by_group: [{ group: 'STWALL', candidates: [{ ...wall, noun: 'GWALL' }] }] },
      { noun_counts: {} },
      { noun_counts: { STWALL: 0 } },
    ]) {
      api.nearby.mockResolvedValueOnce({ ...near, ...change });
      await expect(run()).rejects.toThrow('不完整');
    }
    expect(api.records).not.toHaveBeenCalled();
  });

  it('完整查询的空组与确实没有墙体的情况不报错', async () => {
    for (const nearest_by_group of [[], [{ group: 'WALL', candidates: [] }]]) {
      api.nearby.mockResolvedValueOnce({ ...near, nearest_by_group, noun_counts: {} });
      await expect(run()).resolves.toEqual({ crossings: [], skipped: 0, unavailable: 0 });
    }
    expect(api.records).not.toHaveBeenCalled();
  });

  it('任意一面来自旧会话、附件、孔边、错坐标或错法向均不标注', async () => {
    const end = face(1);
    for (const invalid of [
      { ...end, model: { target_sesno: 20 } }, { ...end, error_bound_mm: 2 },
      { ...end, result: { ...end.result, feature: 'edge' } },
      { ...end, result: { ...end.result, distance_mm: '5' } },
      { ...end, result: { ...end.result, target_leaf_refno: '2/7' } },
      { ...end, result: { ...end.result, normal: { x: -1, y: 0, z: 0 } } },
      { ...end, result: { ...end.result, target_point: { ...end.result.target_point, x: 1001 } } },
    ]) {
      api.surface.mockResolvedValueOnce(face(-1)).mockResolvedValueOnce(invalid);
      expect(await run()).toEqual({ crossings: [], skipped: 1, unavailable: 0 });
    }
  });

  it('缺网格、实例重叠和不合法变换都不会回退到包围盒', async () => {
    api.mesh.mockReturnValueOnce(null);
    expect(await run()).toEqual({ crossings: [], skipped: 1, unavailable: 1 });
    api.records.mockResolvedValueOnce({ ...records, items: [body, body] });
    expect((await run()).crossings).toEqual([]);
    api.records.mockResolvedValueOnce({ ...records, items: [{ ...body, world_trans: { ...transform, rotation: [0, 0, 0, 0] } }] });
    expect((await run()).crossings).toEqual([]);
  });

  it('墙面复核期间取消时不提交部分结果', async () => {
    const controller = new AbortController();
    api.surface.mockImplementationOnce(async () => {
      controller.abort();
      throw new Error('取消');
    });
    await expect(run(controller.signal)).rejects.toThrow();
  });
});
