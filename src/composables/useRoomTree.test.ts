import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SpatialRoomsResult, SpatialTreeLeafSelector, SpatialTreeResult } from '@/api/genModelSpatialApi';
import type { SpatialSource } from '@/model-source/ports';
import type { DtxCompatViewer } from '@/viewer/dtx/DtxCompatViewer';

/**
 * 管件带直段（2026-09-21，`deliveryUnitScene.ts`）读的 gen-model 记录缓存：BRAN 24381_1200 的两条在册管件 + 一条房间外的 24381_1242，
 * 直管挂在 BRAN 自己的 refno 上；EQUI 24381_7000 的构件不扩。
 */
const recordMocks = vi.hoisted(() => {
  const BRAN = '24381_1200';
  const owned = new Set(['24381_1240', '24381_1241', '24381_1242']);
  const entry = (refno: string, ownerRefno: string, ownerNoun: string) => ({
    geo_hash: 'g', matrix: [], geo_index: 0, color_index: 0, name_index: 0, site_name_index: 0, lod_mask: 1,
    uniforms: { refno, owner_refno: ownerRefno, owner_noun: ownerNoun },
  });
  return {
    peek: (refno: string) => {
      if (owned.has(refno)) return [entry(refno, BRAN, 'BRAN')];
      if (refno === '24381_7001' || refno === '24381_7002') return [entry(refno, '24381_7000', 'EQUI')];
      return undefined;
    },
    leavesOfRoot: (root: string) => (root === BRAN ? [...owned, BRAN] : []),
  };
});

vi.mock('@/model-source', () => ({
  getModelSource: () => ({ records: recordMocks }),
}));

import { buildingNodeId, floorNodeId, UNKNOWN_BUILDING, UNKNOWN_FLOOR } from '@/composables/roomTreeNodes';
import { useRoomTree } from '@/composables/useRoomTree';

/**
 * 「房间」页签的状态（ADR 0068，plan 2026-09-20 spatial-room-hierarchy-tree §4.5）：在册房间平铺 + 搜索、展开一间房才取树且只取一次、
 * 未内联的单元展开时按选择器补叶子、眼睛作用于节点下全部构件并推导父链勾选、点「显示」同时把构件模型装进场景（`showModels`）、
 * 选中 / 定位 / 隔离只碰场景里已有的对象。
 * 管件带直段：单元级及以上的显隐 / 隔离连所属 BRAN 的整体（BRAN 自己 + 记录缓存里它的全部构件）一起；构件行、定位、选中不扩。
 */

function roomsResult(overrides: Partial<SpatialRoomsResult> = {}): SpatialRoomsResult {
  return {
    success: true,
    status: 'ready',
    reason: null,
    definition_version: 'g1',
    rooms: [
      { refno: '24381_35580', room_num: 'R432', name: '/1RX-RM04-R432', dbnum: 7997, panel_count: 6 },
      { refno: '24381_1407', room_num: 'R143', name: '/1RX-RM01-R143', dbnum: 7997, panel_count: 4 },
      { refno: '24381_9', room_num: 'R43', name: null, dbnum: 7997, panel_count: 1 },
      { refno: '24381_5062', room_num: 'L505', name: '/1LR-RM05-L505', dbnum: 7997, panel_count: 2 },
    ],
    ...overrides,
  };
}

/** R432 的树：BRAN b1 内联两条；EQUI e1 未内联（count 3）。 */
function r432Tree(selector?: SpatialTreeLeafSelector): SpatialTreeResult {
  const equiElements = selector && 'unit' in selector && selector.unit === '24381_7000'
    ? { elements: [{ refno: '24381_7001', noun: 'NOZZ', distance: 1500 }, { refno: '24381_7002', noun: 'NOZZ', distance: 1600 }, { refno: '24381_1241', noun: 'ELBO', distance: 1700 }] }
    : {};
  return {
    success: true,
    total_count: 5,
    candidate_count: 9,
    truncated_candidates: false,
    candidate_cap: 200000,
    leaves_inline: false,
    leaf_cap: 5000,
    leaf_count: 5,
    inlined: selector ? 'unit:24381_7000' : null,
    delivery_unit_types: ['BRAN', 'HANG', 'SUPPO', 'EQUI'],
    center: { x: 1, y: 2, z: 3, source: 'refno_aabb_center' },
    radius: 0,
    shape: 'cube',
    warnings: [],
    coverage: 'global-tree',
    spatial_state: 'ready',
    rooms: [{
      refno: '24381_35580',
      room_num: 'R432',
      name: '/1RX-RM04-R432',
      count: 5,
      specs: [{
        spec_value: 3,
        count: 5,
        unit_types: [
          { noun: 'BRAN', count: 2, units: [{ refno: '24381_1200', noun: 'BRAN', name: '/B1', count: 2, min_distance: 100, elements: [{ refno: '24381_1240', noun: 'TUBI', distance: 100 }, { refno: '24381_1241', noun: 'ELBO', distance: 200 }] }] },
          { noun: 'EQUI', count: 3, units: [{ refno: '24381_7000', noun: 'EQUI', name: '/E1', count: 3, min_distance: 1500, ...equiElements }] },
        ],
        others: { count: 0, by_noun: [] },
      }],
    }],
  };
}

function makeSource(overrides: Partial<SpatialSource> = {}) {
  const rooms = vi.fn(async () => roomsResult());
  const roomTree = vi.fn(async (_refno: string, _options?: unknown, only?: SpatialTreeLeafSelector) => r432Tree(only));
  const source = {
    rooms,
    roomTree,
    nearby: vi.fn(),
    nearbyRefnos: vi.fn(),
    negativeNouns: vi.fn(),
    roomsOf: vi.fn(async () => []),
    tree: vi.fn(),
    capabilities: { specValues: true, branCenterline: true, keywordMatchesName: false, nameSortExact: false, rooms: true, tree: true },
    ...overrides,
  } as unknown as SpatialSource;
  return { source, rooms, roomTree };
}

/**
 * 最小可用的 compat viewer：objects 表 + 显隐 / 选中 / xray / AABB / 飞行都记调用。
 * `loadedTubeKeys`：场景里已有对象的直段身份键——`setTubeSegmentsVisible` 只对它们生效、回作用到的键（与 `DtxCompatScene` 同约定）。
 */
function makeViewer(loaded: string[], loadedTubeKeys = new Set<string>()) {
  const objects: Record<string, { visible: boolean; selected: boolean; xrayed: boolean }> = {};
  for (const id of loaded) objects[id] = { visible: true, selected: false, xrayed: false };
  const scene = {
    objects,
    get objectIds() { return Object.keys(objects); },
    get selectedObjectIds() { return Object.keys(objects).filter((id) => objects[id]!.selected); },
    ensureRefnos: vi.fn(),
    setObjectsVisible: vi.fn((ids: string[], visible: boolean) => { for (const id of ids) if (objects[id]) objects[id]!.visible = visible; }),
    setObjectsSelected: vi.fn((ids: string[], selected: boolean) => { for (const id of ids) if (objects[id]) objects[id]!.selected = selected; }),
    setObjectsXRayed: vi.fn((ids: string[], xrayed: boolean) => { for (const id of ids) if (objects[id]) objects[id]!.xrayed = xrayed; }),
    setTubeSegmentsVisible: vi.fn((keys: string[], _visible: boolean) => keys.filter((key) => loadedTubeKeys.has(key))),
    getAABB: vi.fn((ids: string[]) => [0, 0, 0, ids.length, 1, 1]),
  };
  const cameraFlight = { flyTo: vi.fn() };
  return { scene, cameraFlight } as unknown as DtxCompatViewer;
}

const flush = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

beforeEach(() => {
  // useSceneGraphOps 用 rAF 合批：测试里下一拍执行（同步执行会让它的 rafId 永远非空、之后不再合批）
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { setTimeout(() => cb(0), 0); return 1; });
});

describe('useRoomTree', () => {
  it('loadRoots：无点号房间归入 未知厂房 → 未知楼层，按自然序排；重复调用不重拉', async () => {
    const { source, rooms } = makeSource();
    const tree = useRoomTree({ value: null }, { source: () => source });
    expect(tree.rootsStatus.value.status).toBe('idle');
    await tree.loadRoots();
    expect(rooms).toHaveBeenCalledTimes(1);
    expect(tree.rootsStatus.value).toEqual({ status: 'ready', reason: null, total: 4 });
    expect(tree.hasGroupedRooms.value).toBe(true);
    expect(tree.roots.value.map((room) => room.room_num)).toEqual(['L505', 'R43', 'R143', 'R432']);
    const unknownB = buildingNodeId(UNKNOWN_BUILDING);
    const unknownF = floorNodeId(UNKNOWN_BUILDING, UNKNOWN_FLOOR);
    expect(tree.flatRows.value).toEqual([
      { id: unknownB, name: '未知厂房 · 4 间房', type: '', depth: 0, hasChildren: true },
    ]);
    tree.toggleExpand(unknownB);
    tree.toggleExpand(unknownF);
    expect(tree.flatRows.value).toEqual([
      { id: unknownB, name: '未知厂房 · 4 间房', type: '', depth: 0, hasChildren: true },
      { id: unknownF, name: '未知楼层 · 4 间房', type: '', depth: 1, hasChildren: true },
      { id: 'room:24381_5062', refno: '24381_5062', name: 'L505 · /1LR-RM05-L505', type: 'ROOM', depth: 2, hasChildren: true },
      { id: 'room:24381_9', refno: '24381_9', name: 'R43', type: 'ROOM', depth: 2, hasChildren: true },
      { id: 'room:24381_1407', refno: '24381_1407', name: 'R143 · /1RX-RM01-R143', type: 'ROOM', depth: 2, hasChildren: true },
      { id: 'room:24381_35580', refno: '24381_35580', name: 'R432 · /1RX-RM04-R432', type: 'ROOM', depth: 2, hasChildren: true },
    ]);
    await tree.loadRoots();
    expect(rooms).toHaveBeenCalledTimes(1);
    await tree.loadRoots(true);
    expect(rooms).toHaveBeenCalledTimes(2);
  });

  it('loadRoots：房间体制非 ready 折成 unavailable + 原因（disabled / unsupported / initializing），degraded 算 ready 带原因，取数抛错算 error', async () => {
    const disabled = makeSource({ rooms: vi.fn(async () => roomsResult({ status: 'disabled', reason: 'room_membership=false', rooms: [] })) as unknown as SpatialSource['rooms'] });
    const t1 = useRoomTree({ value: null }, { source: () => disabled.source });
    await t1.loadRoots();
    expect(t1.rootsStatus.value).toEqual({ status: 'unavailable', reason: 'room_membership=false', total: 0 });
    expect(t1.flatRows.value).toEqual([]);

    const unsupported = makeSource({ rooms: vi.fn(async () => roomsResult({ status: 'unsupported', reason: null, rooms: [] })) as unknown as SpatialSource['rooms'] });
    const t2 = useRoomTree({ value: null }, { source: () => unsupported.source });
    await t2.loadRoots();
    expect(t2.rootsStatus.value.status).toBe('unavailable');
    expect(t2.rootsStatus.value.reason).toContain('没有房间接口');

    const degraded = makeSource({ rooms: vi.fn(async () => roomsResult({ status: 'degraded', reason: '2 块面板无几何' })) as unknown as SpatialSource['rooms'] });
    const t3 = useRoomTree({ value: null }, { source: () => degraded.source });
    await t3.loadRoots();
    expect(t3.rootsStatus.value).toEqual({ status: 'ready', reason: '2 块面板无几何', total: 4 });

    const failing = makeSource({ rooms: vi.fn(async () => { throw new Error('boom'); }) as unknown as SpatialSource['rooms'] });
    const t4 = useRoomTree({ value: null }, { source: () => failing.source });
    await t4.loadRoots();
    expect(t4.rootsStatus.value).toEqual({ status: 'error', reason: 'boom', total: 0 });
  });

  it('搜索：无点号房间仍按 未知厂房 → 未知楼层 分组并按房间号 / 名字 / refno（a_b 或 a/b）过滤', async () => {
    const { source } = makeSource();
    const tree = useRoomTree({ value: null }, { source: () => source });
    await tree.loadRoots();
    const unknownB = buildingNodeId(UNKNOWN_BUILDING);
    const unknownF = floorNodeId(UNKNOWN_BUILDING, UNKNOWN_FLOOR);
    tree.setFilter('r43');
    expect(tree.flatRows.value.map((row) => [row.id, row.depth])).toEqual([
      [unknownB, 0],
      [unknownF, 1],
      ['room:24381_9', 2],
      ['room:24381_35580', 2],
    ]);
    tree.setFilter('RM05');
    expect(tree.flatRows.value.filter((row) => row.type === 'ROOM').map((row) => row.id)).toEqual(['room:24381_5062']);
    tree.setFilter('24381/1407');
    expect(tree.flatRows.value.filter((row) => row.type === 'ROOM').map((row) => row.id)).toEqual(['room:24381_1407']);
    tree.setFilter('zzz');
    expect(tree.flatRows.value).toEqual([]);
    expect(tree.roots.value).toHaveLength(4);
    tree.setFilter('');
    expect(tree.flatRows.value.map((row) => row.id)).toEqual([unknownB]);
  });

  it('带点号（. 或 ·）房号按厂房 → 楼层分组，无信息房间归入 未知厂房/未知楼层 排最后，筛选自动展开厂房/楼层并禁用显隐与选中同步', async () => {
    const dotted = roomsResult({
      rooms: [
        { refno: '1_1', room_num: '10UX.0101', name: null, dbnum: 1, panel_count: 1 },
        { refno: '1_2', room_num: '2BX.0102', name: null, dbnum: 1, panel_count: 1 },
        { refno: '1_3', room_num: '1UX.0201', name: null, dbnum: 1, panel_count: 1 },
        { refno: '1_4', room_num: '1UX.0101', name: null, dbnum: 1, panel_count: 1 },
        { refno: '1_6', room_num: 'UJA10·30001', name: null, dbnum: 1, panel_count: 1 },
        { refno: '1_5', room_num: 'R432', name: null, dbnum: 1, panel_count: 1 },
      ],
    });
    const viewer = makeViewer(['1_10']);
    const showModels = vi.fn(async (refnos: string[]) => ({ ok: refnos, fail: [], error: null }));
    const { source, roomTree } = makeSource({ rooms: vi.fn(async () => dotted) as unknown as SpatialSource['rooms'] });
    const tree = useRoomTree({ value: viewer }, { source: () => source, showModels });
    await tree.loadRoots();

    expect(tree.hasGroupedRooms.value).toBe(true);
    expect(tree.flatRows.value.map((r) => [r.id, r.depth, r.name])).toEqual([
      ['bldg:1UX', 0, '1UX · 2 间房'],
      ['bldg:2BX', 0, '2BX · 1 间房'],
      ['bldg:10UX', 0, '10UX · 1 间房'],
      ['bldg:UJA10', 0, 'UJA10 · 1 间房'],
      [buildingNodeId(UNKNOWN_BUILDING), 0, '未知厂房 · 1 间房'],
    ]);

    tree.toggleExpand('bldg:1UX');
    expect(roomTree).not.toHaveBeenCalled();
    expect(tree.flatRows.value.slice(0, 3).map((r) => [r.id, r.depth, r.name])).toEqual([
      ['bldg:1UX', 0, '1UX · 2 间房'],
      ['floor:1UX:01', 1, '01 · 1 间房'],
      ['floor:1UX:02', 1, '02 · 1 间房'],
    ]);

    const click = { metaKey: false, ctrlKey: false, shiftKey: false } as MouseEvent;
    expect(tree.selectByRowIndex(0, click)).toBeNull();
    expect(tree.isRowSelected('bldg:1UX')).toBe(true);
    await flush();
    expect(viewer.scene.setObjectsSelected).not.toHaveBeenCalled();
    expect(await tree.setVisible('bldg:1UX', true)).toBe('applied');
    expect(await tree.setVisible('floor:1UX:01', false)).toBe('applied');
    expect(await tree.collectRefnos('bldg:1UX')).toEqual([]);
    expect(await tree.collectRefnos('floor:1UX:01')).toEqual([]);
    expect(await tree.flyTo('bldg:1UX')).toBe(false);
    expect(await tree.flyTo('floor:1UX:01')).toBe(false);
    await tree.isolateXray('bldg:1UX');
    await tree.isolateXray('floor:1UX:01');
    expect(viewer.scene.setObjectsXRayed).not.toHaveBeenCalled();
    expect(roomTree).not.toHaveBeenCalled();
    expect(showModels).not.toHaveBeenCalled();

    // 搜索态下点击折叠只写临时搜索折叠集，可收起再重展，且不污染搜索前的 expandedIds
    tree.setFilter('1ux');
    expect(tree.isRowExpanded('bldg:1UX')).toBe(true);
    expect(tree.isRowExpanded('floor:1UX:01')).toBe(true);
    expect(tree.isRowExpanded('bldg:2BX')).toBe(false);
    expect(tree.flatRows.value.map((r) => [r.id, r.depth])).toEqual([
      ['bldg:1UX', 0],
      ['floor:1UX:01', 1],
      ['room:1_4', 2],
      ['floor:1UX:02', 1],
      ['room:1_3', 2],
    ]);

    tree.toggleExpand('bldg:1UX');
    expect(tree.isRowExpanded('bldg:1UX')).toBe(false);
    expect(tree.expandedIds.value.has('bldg:1UX')).toBe(true);
    expect(tree.flatRows.value.map((r) => [r.id, r.depth])).toEqual([['bldg:1UX', 0]]);
    tree.toggleExpand('bldg:1UX');
    expect(tree.isRowExpanded('bldg:1UX')).toBe(true);

    tree.setFilter('02');
    expect(tree.expandedIds.value.has('bldg:2BX')).toBe(false);
    tree.toggleExpand('bldg:2BX');
    expect(tree.isRowExpanded('bldg:2BX')).toBe(false);
    expect(tree.expandedIds.value.has('bldg:2BX')).toBe(false);
    expect(tree.flatRows.value.map((r) => [r.id, r.depth])).toEqual([
      ['bldg:1UX', 0],
      ['floor:1UX:02', 1],
      ['room:1_3', 2],
      ['bldg:2BX', 0],
    ]);
    tree.setFilter('');
    expect(tree.isRowExpanded('bldg:1UX')).toBe(true);
    expect(tree.isRowExpanded('bldg:2BX')).toBe(false);
  });

  it('revealRoom 与 revealRefno 对带点号房间自动展开厂房与楼层并滚到对应行', async () => {
    const dotted = roomsResult({
      rooms: [
        { refno: '24381_35580', room_num: 'UJA10.30001', name: '/1LR-R-UJA10.30001', dbnum: 7997, panel_count: 6 },
        { refno: '24381_99999', room_num: '2BX.0102', name: '/1LR-R-2BX.0102', dbnum: 7997, panel_count: 1 },
      ],
    });
    const { source } = makeSource({ rooms: vi.fn(async () => dotted) as unknown as SpatialSource['rooms'] });
    const tree = useRoomTree({ value: null }, { source: () => source });
    await tree.loadRoots();
    const hit = await tree.revealRoom('24381_35580');
    expect(hit).not.toBeNull();
    expect(tree.expandedIds.value.has('bldg:UJA10')).toBe(true);
    expect(tree.expandedIds.value.has('floor:UJA10:30')).toBe(true);
    expect(tree.expandedIds.value.has('room:24381_35580')).toBe(true);
    expect(tree.flatRows.value[hit!.index]?.id).toBe('room:24381_35580');
    expect(tree.flatRows.value[hit!.index]?.depth).toBe(2);

    // 过滤到其他厂房时，revealRefno 仍能记录目标厂房与楼层祖先；清搜索后直接露出命中行
    tree.toggleExpand('bldg:UJA10');
    tree.toggleExpand('floor:UJA10:30');
    tree.setFilter('2BX');
    expect(tree.revealRefno('24381_1241')).toEqual({ id: 'elem:24381_35580:24381_1241', index: -1 });
    expect(tree.expandedIds.value.has('bldg:UJA10')).toBe(true);
    expect(tree.expandedIds.value.has('floor:UJA10:30')).toBe(true);
    tree.setFilter('');
    const clearRow = tree.flatRows.value.find((r) => r.id === 'elem:24381_35580:24381_1241');
    expect(clearRow?.depth).toBe(6);

    // 搜索态下如果用户先把匹配厂房折叠，revealRefno / revealRoom 会重新打开它
    tree.setFilter('UJA10');
    tree.toggleExpand('bldg:UJA10');
    expect(tree.isRowExpanded('bldg:UJA10')).toBe(false);
    const elemHit = tree.revealRefno('24381_1241');
    expect(elemHit?.id).toBe('elem:24381_35580:24381_1241');
    expect(tree.isRowExpanded('bldg:UJA10')).toBe(true);
    expect(tree.flatRows.value[elemHit!.index]?.depth).toBe(6);
  });

  it('展开一间房：只取一次 roomTree，根名字带计数，五层按展开状态进 flatRows；未内联的单元 hasChildren 仍为 true、展开时按 unit= 补叶子并合进树', async () => {
    const { source, roomTree } = makeSource();
    const tree = useRoomTree({ value: null }, { source: () => source });
    await tree.loadRoots();
    tree.toggleExpand(buildingNodeId(UNKNOWN_BUILDING));
    tree.toggleExpand(floorNodeId(UNKNOWN_BUILDING, UNKNOWN_FLOOR));

    tree.toggleExpand('room:24381_35580');
    await flush();
    expect(roomTree).toHaveBeenCalledTimes(1);
    expect(roomTree).toHaveBeenCalledWith('24381_35580');
    expect(tree.isNodeLoading('room:24381_35580')).toBe(false);
    const rows = tree.flatRows.value;
    expect(rows.find((row) => row.id === 'room:24381_35580')!.name).toBe('R432 · /1RX-RM04-R432 · 5 个构件');
    // 根展开只露出专业这一层
    expect(rows.filter((row) => row.depth === 3).map((row) => row.id)).toEqual(['spec:24381_35580:3']);
    expect(rows.some((row) => row.depth === 4)).toBe(false);

    tree.toggleExpand('spec:24381_35580:3');
    tree.toggleExpand('utype:24381_35580:3:EQUI');
    const equiUnit = tree.flatRows.value.find((row) => row.id === 'unit:24381_35580:24381_7000')!;
    expect(equiUnit).toMatchObject({ refno: '24381_7000', name: '/E1 · 3', type: 'EQUI', depth: 5, hasChildren: true });

    // 展开未内联的单元 → roomTree(room, undefined, { unit }) 补叶子；合进树后三条构件挂在它下面
    tree.toggleExpand('unit:24381_35580:24381_7000');
    expect(tree.isNodeLoading('unit:24381_35580:24381_7000')).toBe(true);
    await flush();
    expect(roomTree).toHaveBeenCalledTimes(2);
    expect(roomTree).toHaveBeenLastCalledWith('24381_35580', undefined, { unit: '24381_7000' });
    expect(tree.isNodeLoading('unit:24381_35580:24381_7000')).toBe(false);
    const leaves = tree.flatRows.value.filter((row) => row.depth === 6);
    expect(leaves.map((row) => row.refno)).toEqual(['24381_7001', '24381_7002', '24381_1241']);
    expect(tree.nodesById.value['unit:24381_35580:24381_7000']!.leavesInline).toBe(true);

    // 收起再展开：不再取
    tree.toggleExpand('room:24381_35580');
    expect(tree.flatRows.value).toHaveLength(6);
    tree.toggleExpand('room:24381_35580');
    await flush();
    expect(roomTree).toHaveBeenCalledTimes(2);
    // 展开状态还在：专业 / EQUI / 单元都仍展开
    expect(tree.flatRows.value.filter((row) => row.depth === 6)).toHaveLength(3);
  });

  it('展开一间房失败（空间范围不可用 → success:false）：根不出子节点、nodeError 有一句；再展开一次会重试', async () => {
    const roomTree = vi.fn(async () => ({ ...r432Tree(), success: false, error: '房间 24381_35580 的空间范围不可用（面板几何未就绪）', rooms: [] } as SpatialTreeResult));
    const { source } = makeSource({ roomTree: roomTree as unknown as SpatialSource['roomTree'] });
    const tree = useRoomTree({ value: null }, { source: () => source });
    await tree.loadRoots();
    tree.toggleExpand(buildingNodeId(UNKNOWN_BUILDING));
    tree.toggleExpand(floorNodeId(UNKNOWN_BUILDING, UNKNOWN_FLOOR));
    tree.toggleExpand('room:24381_35580');
    await flush();
    expect(tree.nodeError('room:24381_35580')).toBe('房间 24381_35580 的空间范围不可用（面板几何未就绪）');
    expect(tree.flatRows.value).toHaveLength(6);
    tree.toggleExpand('room:24381_35580');
    tree.toggleExpand('room:24381_35580');
    await flush();
    expect(roomTree).toHaveBeenCalledTimes(2);
  });

  it('无边界面板的在册房（panel_count === 0）：行上标「0 个构件」、是叶子不展开；展开 / 眼睛 / revealRoom 都不发 roomTree、不报错', async () => {
    const empty = { refno: '24381_1280', room_num: 'R131', name: '/1RX-RM01-R131', dbnum: 7997, panel_count: 0 };
    const { source, roomTree } = makeSource({
      rooms: vi.fn(async () => roomsResult({ rooms: [...roomsResult().rooms, empty] })) as unknown as SpatialSource['rooms'],
    });
    const tree = useRoomTree({ value: null }, { source: () => source });
    await tree.loadRoots();
    tree.toggleExpand(buildingNodeId(UNKNOWN_BUILDING));
    tree.toggleExpand(floorNodeId(UNKNOWN_BUILDING, UNKNOWN_FLOOR));
    expect(tree.rootsStatus.value.total).toBe(5);
    const row = tree.flatRows.value.find((r) => r.id === 'room:24381_1280')!;
    expect(row.name).toBe('R131 · /1RX-RM01-R131 · 空房');
    expect(row.hasChildren).toBe(false);
    tree.toggleExpand('room:24381_1280');
    await tree.setVisible('room:24381_1280', true);
    await tree.revealRoom('24381_1280');
    await flush();
    expect(roomTree).not.toHaveBeenCalled();
    expect(tree.nodeError('room:24381_1280')).toBeNull();
  });

  it('revealRoom：清单还在取（页签首开那一发没回）时等它落地再定位，不当成「不在在册清单」', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const rooms = vi.fn(async () => {
      await gate;
      return roomsResult();
    });
    const { source } = makeSource({ rooms: rooms as unknown as SpatialSource['rooms'] });
    const tree = useRoomTree({ value: null }, { source: () => source });
    void tree.loadRoots();
    const revealing = tree.revealRoom('24381_35580');
    release();
    const hit = await revealing;
    expect(rooms).toHaveBeenCalledTimes(1);
    expect(hit?.id).toBe('room:24381_35580');
    expect(tree.flatRows.value[hit!.index]?.id).toBe('room:24381_35580');
    expect(tree.isRowSelected('room:24381_35580')).toBe(true);
  });

  it('眼睛：节点下全部构件（先补齐未内联的）写进场景显隐，勾选整枝改、父链推导 indeterminate / unchecked；setVisible 回 true 只对已加载对象生效；单元级及以上连所属 BRAN 的整体（直段 + 房间外构件）一起；点「显示」把构件模型装进场景、隐藏不触发', async () => {
    const viewer = makeViewer(['24381_1240', '24381_7001']);
    const { source, roomTree } = makeSource();
    const showModels = vi.fn(async (refnos: string[]) => ({ ok: refnos, fail: [], error: null }));
    const tree = useRoomTree({ value: viewer }, { source: () => source, showModels });
    await tree.loadRoots();
    tree.toggleExpand('room:24381_35580');
    await flush();

    // 隐藏 BRAN 单元：两条构件 + BRAN 自己（直管挂在它名下）+ 记录里房间外的 24381_1242 → setObjectsVisible(false)；单元与其下 unchecked、专业 / 房间 indeterminate
    await tree.setVisible('unit:24381_35580:24381_1200', false);
    await flush();
    expect(viewer.scene.setObjectsVisible).toHaveBeenCalledWith(['24381_1240', '24381_1241', '24381_1200', '24381_1242'], false);
    expect(await tree.collectRefnos('unit:24381_35580:24381_1200'), '「加载模型」仍只数节点下列出的构件').toEqual(['24381_1240', '24381_1241']);
    expect(tree.getCheckState('unit:24381_35580:24381_1200')).toBe('unchecked');
    expect(tree.getCheckState('elem:24381_35580:24381_1241')).toBe('unchecked');
    expect(tree.getCheckState('utype:24381_35580:3:BRAN')).toBe('unchecked');
    expect(tree.getCheckState('spec:24381_35580:3')).toBe('indeterminate');
    expect(tree.getCheckState('room:24381_35580')).toBe('indeterminate');
    expect(tree.getCheckState('utype:24381_35580:3:EQUI')).toBe('checked');

    // 隐藏整间房：EQUI 单元的叶子未内联 → 先按 unit= 补，再把四个构件 + BRAN 整体（自己 + 房间外的 1242）都写进去；全树 unchecked
    await tree.setVisible('room:24381_35580', false);
    await flush();
    expect(roomTree).toHaveBeenLastCalledWith('24381_35580', undefined, { unit: '24381_7000' });
    const lastCall = (viewer.scene.setObjectsVisible as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
    expect([...(lastCall[0] as string[])].sort()).toEqual(['24381_1200', '24381_1240', '24381_1241', '24381_1242', '24381_7001', '24381_7002']);
    expect(lastCall[1]).toBe(false);
    expect(tree.getCheckState('room:24381_35580')).toBe('unchecked');
    expect(tree.getCheckState('unit:24381_35580:24381_7000')).toBe('unchecked');
    expect(tree.getCheckState('elem:24381_35580:24381_7002')).toBe('unchecked');

    // 再显示 EQUI 单元：它这一枝 checked，房间回到 indeterminate；它名下混着的 ELBO 24381_1241 是管件 → 所属 BRAN 整体跟着显
    await tree.setVisible('unit:24381_35580:24381_7000', true);
    await flush();
    expect(tree.getCheckState('unit:24381_35580:24381_7000')).toBe('checked');
    expect(viewer.scene.setObjectsVisible).toHaveBeenLastCalledWith(['24381_7001', '24381_7002', '24381_1241', '24381_1200', '24381_1240', '24381_1242'], true);
    expect(tree.getCheckState('utype:24381_35580:3:EQUI')).toBe('checked');
    expect(tree.getCheckState('room:24381_35580')).toBe('indeterminate');

    // 「显示」＝加载对应模型：该单元名下三条构件进加载链（BRAN 伴随不走它——加载按生成根把整条 BRAN 带进来）；上面两次「隐藏」没触发
    expect(showModels).toHaveBeenCalledTimes(1);
    expect(showModels).toHaveBeenLastCalledWith(['24381_7001', '24381_7002', '24381_1241']);
  });

  it('房间根的眼睛：没展开过也先取树（含按 unit= 补叶子）再收构件；点「显示」把全部构件模型装进场景，隐藏不触发加载', async () => {
    const viewer = makeViewer([]);
    const { source, roomTree } = makeSource();
    const showModels = vi.fn(async (refnos: string[]) => ({ ok: refnos, fail: [], error: null }));
    const tree = useRoomTree({ value: viewer }, { source: () => source, showModels });
    await tree.loadRoots();

    // 房间行没展开过：eye 先把房间树取回来，按 unit= 补 EQUI 的叶子后收齐四个构件（1241 在 BRAN / EQUI 下各出现一次，去重）
    await tree.setVisible('room:24381_35580', true);
    await flush();
    expect(roomTree).toHaveBeenCalledTimes(2);
    expect(roomTree).toHaveBeenLastCalledWith('24381_35580', undefined, { unit: '24381_7000' });
    expect(showModels).toHaveBeenCalledTimes(1);
    expect(showModels).toHaveBeenLastCalledWith(['24381_1240', '24381_1241', '24381_7001', '24381_7002']);
    expect(tree.getCheckState('room:24381_35580')).toBe('checked');

    // 隐藏：只写显隐，不再触发加载
    await tree.setVisible('room:24381_35580', false);
    await flush();
    expect(showModels).toHaveBeenCalledTimes(1);
    expect(tree.getCheckState('room:24381_35580')).toBe('unchecked');
  });

  it('选中：单击一行把节点下已知构件选进场景、回唯一的单元 / 构件 refno 给全局选中；分组节点回 null；Ctrl 多选、Shift 连选；定位 / 隔离只碰已加载对象', async () => {
    const viewer = makeViewer(['24381_1240']);
    const { source } = makeSource();
    const tree = useRoomTree({ value: viewer }, { source: () => source });
    await tree.loadRoots();
    tree.toggleExpand(buildingNodeId(UNKNOWN_BUILDING));
    tree.toggleExpand(floorNodeId(UNKNOWN_BUILDING, UNKNOWN_FLOOR));
    tree.toggleExpand('room:24381_35580');
    await flush();
    tree.toggleExpand('spec:24381_35580:3');
    tree.toggleExpand('utype:24381_35580:3:BRAN');
    tree.toggleExpand('unit:24381_35580:24381_1200');
    const rows = tree.flatRows.value;
    const indexOf = (id: string) => rows.findIndex((row) => row.id === id);
    const click = (opts: Partial<MouseEvent> = {}) => ({ metaKey: false, ctrlKey: false, shiftKey: false, ...opts } as MouseEvent);

    expect(tree.selectByRowIndex(indexOf('elem:24381_35580:24381_1240'), click())).toBe('24381_1240');
    expect(tree.isRowSelected('elem:24381_35580:24381_1240')).toBe(true);
    await flush();
    expect(viewer.scene.setObjectsSelected).toHaveBeenLastCalledWith(['24381_1240'], true);
    expect(tree.selectByRowIndex(indexOf('unit:24381_35580:24381_1200'), click())).toBe('24381_1200');
    expect(tree.selectByRowIndex(indexOf('spec:24381_35580:3'), click())).toBeNull();
    expect(tree.selectByRowIndex(indexOf('elem:24381_35580:24381_1241'), click({ ctrlKey: true }))).toBeNull();
    expect(tree.selectedIds.value.size).toBe(2);
    expect(tree.selectByRowIndex(indexOf('room:24381_35580'), click())).toBeNull();
    expect(tree.selectByRowIndex(indexOf('unit:24381_35580:24381_1200'), click({ shiftKey: true }))).toBeNull();
    expect(tree.selectedIds.value.size).toBe(4);

    // 飞行：只有 24381_1240 在场景里 → 按它的 AABB 飞；节点下一个都没加载 → false
    expect(await tree.flyTo('unit:24381_35580:24381_1200')).toBe(true);
    expect(viewer.scene.getAABB).toHaveBeenCalledWith(['24381_1240']);
    expect(viewer.cameraFlight.flyTo).toHaveBeenCalledTimes(1);
    expect(await tree.flyTo('utype:24381_35580:3:EQUI')).toBe(false);

    // 隔离单元：其余 XRAY，留实体的是两条构件 + BRAN 自己（直段）+ 房间外的 1242——管件不悬空
    await tree.isolateXray('unit:24381_35580:24381_1200');
    expect(viewer.scene.setObjectsXRayed).toHaveBeenCalledWith(['24381_1240'], true);
    expect(viewer.scene.setObjectsXRayed).toHaveBeenCalledWith(['24381_1240', '24381_1241', '24381_1200', '24381_1242'], false);
    tree.clearXray();
    expect(viewer.scene.setObjectsXRayed).toHaveBeenLastCalledWith(['24381_1240'], false);

    // 构件行不扩：隔离一个 ELBO 就只留它自己
    await tree.isolateXray('elem:24381_35580:24381_1241');
    expect(viewer.scene.setObjectsXRayed).toHaveBeenLastCalledWith(['24381_1241'], false);
  });

  it('直段行（方案 B）：展开 BRAN 单元后构件行之后进 flatRows、没有子节点；点行回所属 BRAN 的 refno 且场景里选中 BRAN；聚焦按直段盒（mm → 场景）飞、不要求加载；眼睛逐段（T4）：对象没装进来回 tube-not-loaded、装进来只动那一段、勾选与父链跟着变、抽屉藏的段这里也暗；单元级显隐 / 隔离不受影响', async () => {
    const withTubes = r432Tree();
    const b1 = withTubes.rooms[0]!.specs[0]!.unit_types[0]!.units[0]!;
    b1.tube_count = 2;
    b1.tubes = [
      { ordinal: 0, from: '24381_1200', to: '24381_1240', from_noun: 'BRAN', to_noun: 'TUBI', distance: 100, length: 141.5, aabb: { min: [10, 20, 30], max: [11, 21, 31] }, invalid: false },
      { ordinal: 0, from: '24381_1240', to: '24381_1241', from_noun: 'TUBI', to_noun: 'ELBO', distance: 150, length: 2500, aabb: { min: [0, 0, 0], max: [2, 1, 1] }, invalid: true },
    ];
    withTubes.rooms[0]!.tube_count = 2;
    withTubes.total_tube_count = 2;
    /** 场景里已有对象的直段键（DTX 加载链的 tubeObjectIdByKey）与逐段隐藏覆盖表（两个桩，`DtxCompatScene` 真实现里由它维护） */
    const loadedTubeKeys = new Set<string>();
    const hiddenTubeKeys = new Set<string>();
    const viewer = makeViewer(['24381_1240'], loadedTubeKeys);
    const { source } = makeSource({ roomTree: vi.fn(async () => withTubes) as unknown as SpatialSource['roomTree'] });
    const tree = useRoomTree({ value: viewer }, {
      source: () => source,
      tubeSegmentHidden: (key) => hiddenTubeKeys.has(key),
      tubeSegmentLoaded: (key) => loadedTubeKeys.has(key),
    });
    await tree.loadRoots();
    tree.toggleExpand(buildingNodeId(UNKNOWN_BUILDING));
    tree.toggleExpand(floorNodeId(UNKNOWN_BUILDING, UNKNOWN_FLOOR));
    tree.toggleExpand('room:24381_35580');
    await flush();
    tree.toggleExpand('spec:24381_35580:3');
    tree.toggleExpand('utype:24381_35580:3:BRAN');
    tree.toggleExpand('unit:24381_35580:24381_1200');
    const rows = tree.flatRows.value;
    const unitIndex = rows.findIndex((row) => row.id === 'unit:24381_35580:24381_1200');
    const tubeId = 'tube:24381_35580:24381_1200#24381_1200-24381_1240#0';
    expect(rows.slice(unitIndex, unitIndex + 5).map((row) => row.id)).toEqual([
      'unit:24381_35580:24381_1200',
      'elem:24381_35580:24381_1240',
      'elem:24381_35580:24381_1241',
      tubeId,
      'tube:24381_35580:24381_1200#24381_1240-24381_1241#0',
    ]);
    const tubeRow = rows.find((row) => row.id === tubeId)!;
    expect(tubeRow).toMatchObject({ type: 'TUBI', name: 'BRAN → TUBI · 142 mm', hasChildren: false, depth: 6 });
    expect(tubeRow.refno).toBeUndefined();
    expect(rows.find((row) => row.id === 'unit:24381_35580:24381_1200')!.name).toBe('/B1 · 2 · 2 段直管');

    const click = (opts: Partial<MouseEvent> = {}) => ({ metaKey: false, ctrlKey: false, shiftKey: false, ...opts } as MouseEvent);
    expect(tree.selectByRowIndex(rows.indexOf(tubeRow), click()), '点直段行 = 选中所属 BRAN').toBe('24381_1200');
    await flush();
    expect(viewer.scene.setObjectsSelected).toHaveBeenLastCalledWith(['24381_1200'], true);

    // 聚焦：不看场景里有没有对象，按服务端给的直段盒飞（没有 DTX 全局矩阵 → 恒等换算，mm 原样）
    expect(await tree.flyTo(tubeId)).toBe(true);
    expect(viewer.scene.getAABB).not.toHaveBeenCalled();
    expect(viewer.cameraFlight.flyTo).toHaveBeenLastCalledWith({ aabb: [10, 20, 30, 11, 21, 31] });

    // 逐段眼睛（T4）：对象还没装进场景 → 'tube-not-loaded'，不写 refno 级显隐、勾选不变
    const tubeKey1 = '24381_1200#24381_1200-24381_1240#0';
    const tubeKey2 = '24381_1200#24381_1240-24381_1241#0';
    expect(tree.isTubeSegmentLoaded(tubeId)).toBe(false);
    expect(await tree.setVisible(tubeId, false)).toBe('tube-not-loaded');
    expect(viewer.scene.setTubeSegmentsVisible).toHaveBeenLastCalledWith([tubeKey1], false);
    expect(viewer.scene.setObjectsVisible).not.toHaveBeenCalled();
    expect(tree.getCheckState(tubeId)).toBe('checked');

    // 装进来后：只动那一段（scene.setTubeSegmentsVisible），refno 级 setObjectsVisible 一次都不叫；勾选 unchecked、单元与祖先 indeterminate
    loadedTubeKeys.add(tubeKey1).add(tubeKey2);
    expect(tree.isTubeSegmentLoaded(tubeId)).toBe(true);
    expect(await tree.setVisible(tubeId, false)).toBe('applied');
    expect(viewer.scene.setTubeSegmentsVisible).toHaveBeenLastCalledWith([tubeKey1], false);
    expect(viewer.scene.setObjectsVisible).not.toHaveBeenCalled();
    expect(tree.getCheckState(tubeId)).toBe('unchecked');
    expect(tree.getCheckState('unit:24381_35580:24381_1200')).toBe('indeterminate');
    expect(tree.getCheckState('room:24381_35580')).toBe('indeterminate');
    expect(await tree.setVisible(tubeId, true)).toBe('applied');
    expect(viewer.scene.setTubeSegmentsVisible).toHaveBeenLastCalledWith([tubeKey1], true);
    expect(tree.getCheckState(tubeId)).toBe('checked');
    expect(tree.getCheckState('unit:24381_35580:24381_1200')).toBe('checked');

    // 在抽屉里被单独藏起来的段（对象级覆盖表）这里同样画成暗眼睛——两棵树同一份真相
    hiddenTubeKeys.add(tubeKey2);
    expect(tree.getCheckState('tube:24381_35580:24381_1200#24381_1240-24381_1241#0')).toBe('unchecked');
    hiddenTubeKeys.clear();
    expect(tree.getCheckState('tube:24381_35580:24381_1200#24381_1240-24381_1241#0')).toBe('checked');

    // 单元级隔离照旧：构件 + BRAN 自己（直段）+ 房间外构件；直段行不在 refno 集里
    expect(await tree.collectRefnos('unit:24381_35580:24381_1200')).toEqual(['24381_1240', '24381_1241']);
    expect(await tree.collectSceneRefnos('unit:24381_35580:24381_1200')).toEqual(['24381_1240', '24381_1241', '24381_1200', '24381_1242']);
    expect(await tree.collectSceneRefnos(tubeId)).toEqual([]);
  });

  it('sceneCompanions 可注桩：注入的函数收到节点下的构件与 BRAN 单元 refno，回什么就多动什么', async () => {
    const viewer = makeViewer(['24381_1240']);
    const { source } = makeSource();
    const sceneCompanions = vi.fn((_refnos: string[], units: string[]) => units.map((unit) => `${unit}:tubi`));
    const tree = useRoomTree({ value: viewer }, { source: () => source, sceneCompanions });
    await tree.loadRoots();
    tree.toggleExpand('room:24381_35580');
    await flush();
    expect(await tree.collectSceneRefnos('utype:24381_35580:3:BRAN')).toEqual(['24381_1240', '24381_1241', '24381_1200:tubi']);
    expect(sceneCompanions).toHaveBeenLastCalledWith(['24381_1240', '24381_1241'], ['24381_1200']);
    expect(await tree.collectSceneRefnos('elem:24381_35580:24381_1240'), '构件行不问').toEqual(['24381_1240']);
  });

  it('revealRefno（外部选中联动）：refno 在已取过树的房里 → 展开到它、单选它、回 flatRows 下标；a/b 形式也认；单元 refno 落在单元行；没取过树的房 / 不在树里 → null 且不动展开', async () => {
    const { source, roomTree } = makeSource();
    const tree = useRoomTree({ value: null }, { source: () => source });
    await tree.loadRoots();

    // 树还没取：找不到，也不去拉
    expect(tree.revealRefno('24381_1241')).toBeNull();
    expect(roomTree).not.toHaveBeenCalled();

    tree.toggleExpand('room:24381_35580');
    await flush();
    // 只展开了房间这一层；联动要把 专业 → 单元类型 → 单元 一路展开
    const hit = tree.revealRefno('24381/1241');
    expect(hit).not.toBeNull();
    expect(hit!.id).toBe('elem:24381_35580:24381_1241');
    expect(tree.expandedIds.value.has('spec:24381_35580:3')).toBe(true);
    expect(tree.expandedIds.value.has('utype:24381_35580:3:BRAN')).toBe(true);
    expect(tree.expandedIds.value.has('unit:24381_35580:24381_1200')).toBe(true);
    expect(Array.from(tree.selectedIds.value)).toEqual(['elem:24381_35580:24381_1241']);
    expect(tree.flatRows.value[hit!.index]?.id).toBe('elem:24381_35580:24381_1241');
    expect(tree.isRowSelected('elem:24381_35580:24381_1241')).toBe(true);

    // 单元的 refno → 单元行
    const unitHit = tree.revealRefno('24381_7000');
    expect(unitHit?.id).toBe('unit:24381_35580:24381_7000');
    expect(Array.from(tree.selectedIds.value)).toEqual(['unit:24381_35580:24381_7000']);

    // 树里没有的构件：null，选中不变
    expect(tree.revealRefno('1_1')).toBeNull();
    expect(Array.from(tree.selectedIds.value)).toEqual(['unit:24381_35580:24381_7000']);
    expect(roomTree).toHaveBeenCalledTimes(1);
  });

  it('reset：清空清单 / 节点 / 展开 / 勾选，再 loadRoots 重新拉', async () => {
    const { source, rooms } = makeSource();
    const tree = useRoomTree({ value: null }, { source: () => source });
    await tree.loadRoots();
    tree.toggleExpand('room:24381_35580');
    await flush();
    tree.reset();
    expect(tree.flatRows.value).toEqual([]);
    expect(tree.rootsStatus.value.status).toBe('idle');
    await tree.loadRoots(true);
    expect(rooms).toHaveBeenCalledTimes(2);
    expect(rooms).toHaveBeenCalledWith({ memberCounts: true });
    expect(tree.flatRows.value.map((r) => r.id)).toEqual([buildingNodeId(UNKNOWN_BUILDING)]);
  });

  it('过滤空房间 / 厂房 / 楼层 / 重置：对带点号与未知分组测试集过滤、级联、清无效筛选项与搜索折叠态，并在含 BRAN 房时拦截 collectSceneRefnos 容器调用', async () => {
    const initialRooms = roomsResult({
      rooms: [
        { refno: '24381_5112', room_num: 'UJA10.30001', name: '/1LR-R-UJA10.30001', dbnum: 7997, panel_count: 1, member_count: 61 },
        { refno: '24381_5052', room_num: 'UJA10.30002', name: '/1LR-R-UJA10.30002', dbnum: 7997, panel_count: 1, member_count: 15 },
        { refno: '24381_5136', room_num: 'UJA10.40001', name: '/1LR-R-UJA10.40001', dbnum: 7997, panel_count: 1, member_count: 25 },
        { refno: '24381_5028', room_num: 'UJA10.40009', name: '/1LR-R-UJA10.40009', dbnum: 7997, panel_count: 1, member_count: 0 },
        { refno: '24381_5147', room_num: 'UJB20.10001', name: '/1LR-R-UJB20.10001', dbnum: 7997, panel_count: 1, member_count: 165 },
        { refno: '24381_5096', room_num: 'UJB20.20001', name: '/1LR-R-UJB20.20001', dbnum: 7997, panel_count: 0, member_count: 0 },
        { refno: '24381_6001', room_num: 'UJA12·30101', name: '/03UJA12-R-UJA12.30101', dbnum: 7997, panel_count: 1, member_count: 8 },
        { refno: '24381_5110', room_num: 'L509', name: '/1LR-RM05-L509', dbnum: 7997, panel_count: 1, member_count: 61 },
        { refno: '24381_5099', room_num: 'L574', name: '/1LR-RM05-L574', dbnum: 7997, panel_count: 1, member_count: 0 },
      ],
    });
    const treePayload = r432Tree();
    treePayload.rooms[0]!.refno = '24381_5112';
    let currentRooms = initialRooms;
    const { source, roomTree } = makeSource({
      rooms: vi.fn(async () => currentRooms) as unknown as SpatialSource['rooms'],
      roomTree: vi.fn(async () => treePayload) as unknown as SpatialSource['roomTree'],
    });
    const tree = useRoomTree({ value: null }, { source: () => source });
    await tree.loadRoots();

    expect(tree.availableBuildings.value).toEqual(['UJA10', 'UJA12', 'UJB20', UNKNOWN_BUILDING]);
    expect(tree.availableFloors.value).toEqual(['10', '20', '30', '40', UNKNOWN_FLOOR]);
    expect(tree.hasActiveFilters.value).toBe(false);
    expect(tree.filteredRoots.value).toHaveLength(9);

    // 按未知厂房 / 未知楼层筛选能单独命中默认无点号房间
    tree.setBuildingFilter(UNKNOWN_BUILDING);
    expect(tree.availableFloors.value).toEqual([UNKNOWN_FLOOR]);
    expect(tree.flatRows.value.filter((r) => r.type === 'ROOM').map((r) => r.refno)).toEqual(['24381_5110', '24381_5099']);
    tree.setBuildingFilter(null);

    // 过滤空房间：排除 member_count === 0（UJA10.40009 / L574）与 panel_count === 0（UJB20.20001）
    tree.setHideEmpty(true);
    expect(tree.hasActiveFilters.value).toBe(true);
    expect(tree.filteredRoots.value.map((r) => r.room_num)).not.toContain('UJA10.40009');
    expect(tree.filteredRoots.value.map((r) => r.room_num)).not.toContain('UJB20.20001');
    expect(tree.filteredRoots.value.map((r) => r.room_num)).not.toContain('L574');
    expect(tree.filteredRoots.value).toHaveLength(6);

    // 点击空房展开不发 roomTree HTTP
    tree.setHideEmpty(false);
    tree.toggleExpand('room:24381_5028');
    await flush();
    expect(roomTree).not.toHaveBeenCalled();

    // 按楼层筛选：跨厂房筛 30 层（包含 UJA10.30001/30002 与 UJA12·30101）
    tree.setFloorFilter('30');
    expect(tree.flatRows.value.filter((r) => r.type === 'ROOM').map((r) => r.refno)).toEqual([
      '24381_5112', '24381_5052', '24381_6001',
    ]);

    // 切到厂房 UJB20：原来不属 UJB20 的楼层 30 自动清空，楼层候选联动只剩 10 / 20
    tree.setBuildingFilter('UJB20');
    expect(tree.floorFilter.value).toBeNull();
    expect(tree.availableFloors.value).toEqual(['10', '20']);
    expect(tree.flatRows.value.filter((r) => r.type === 'ROOM').map((r) => r.refno)).toEqual([
      '24381_5147', '24381_5096',
    ]);

    // 组合：厂房 UJA10 + 楼层 40 + 过滤空房间 → 只剩 UJA10.40001
    tree.setBuildingFilter('UJA10');
    expect(tree.availableFloors.value).toEqual(['30', '40']);
    tree.setFloorFilter('40');
    tree.setHideEmpty(true);
    expect(tree.flatRows.value.map((r) => [r.id, r.depth])).toEqual([
      ['bldg:UJA10', 0],
      ['floor:UJA10:40', 1],
      ['room:24381_5136', 2],
    ]);

    // revealRoom 命中被过滤条件挡住的空房时清空阻挡条件
    const emptyHit = await tree.revealRoom('24381_5028');
    expect(emptyHit?.id).toBe('room:24381_5028');
    expect(tree.hideEmpty.value).toBe(false);
    expect(tree.buildingFilter.value).toBeNull();
    expect(tree.floorFilter.value).toBeNull();

    // 含已展开 BRAN 房间时，collectSceneRefnos 对厂房/楼层容器仍直接返回 []
    tree.toggleExpand('room:24381_5112');
    await flush();
    expect(await tree.collectSceneRefnos('bldg:UJA10')).toEqual([]);
    expect(await tree.collectSceneRefnos('floor:UJA10:30')).toEqual([]);

    // 重载清单后若已选厂房不再存在，自动清掉无效筛选并同步清空临时搜索折叠态
    tree.setBuildingFilter('UJA10');
    tree.setFloorFilter('40');
    tree.toggleExpand('bldg:UJA10');
    expect(tree.isRowExpanded('bldg:UJA10')).toBe(false);
    currentRooms = roomsResult({
      rooms: [{ refno: '24381_5147', room_num: 'UJB20.10001', name: null, dbnum: 7997, panel_count: 1, member_count: 10 }],
    });
    await tree.loadRoots(true);
    expect(tree.buildingFilter.value).toBeNull();
    expect(tree.floorFilter.value).toBeNull();
    tree.setBuildingFilter('UJB20');
    expect(tree.isRowExpanded('bldg:UJB20')).toBe(true);

    tree.setFilter('UJB');
    tree.setHideEmpty(true);
    tree.clearFilters();
    expect(tree.filterText.value).toBe('');
    expect(tree.hideEmpty.value).toBe(false);
    expect(tree.hasActiveFilters.value).toBe(false);
  });
});
