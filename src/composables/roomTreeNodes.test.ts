import { describe, expect, it } from 'vitest';

import type { SpatialRoomOption, SpatialTreeResult } from '@/api/genModelSpatialApi';

import {
  ancestorsOf,
  branUnitRefnosUnder,
  buildingNodeId,
  buildRoomHierarchy,
  elementNodeId,
  flattenRoomTree,
  floorNodeId,
  isGroupContainerKind,
  isRoomEmpty,
  isRoomNodeId,
  othersNodeId,
  otherNounNodeId,
  parseRoomNumGroup,
  pendingLeafNodesUnder,
  refnosUnder,
  roomNodeId,
  roomRefnoOfNodeId,
  roomRootNode,
  specNodeId,
  UNKNOWN_BUILDING,
  UNKNOWN_FLOOR,
  unitNodeId,
  unitTypeNodeId,
} from '@/composables/roomTreeNodes';

/**
 * 「房间」页签的节点模型（ADR 0068，plan 2026-09-20 spatial-room-hierarchy-tree §4.5）：五层 id 与 parent / children、
 * 名字里的计数、构件 refno 挂在 `refno`、未内联叶子的选择器、按 refno 去重的收集。
 */

const ROOM: SpatialRoomOption = { refno: '24381_35580', room_num: 'R432', name: '/1RX-RM04-R432', dbnum: 7997, panel_count: 6 };

/** R432：spec 0 = 其他构件 PANE 1（内联）；spec 3 = BRAN b1（两条，内联）+ EQUI e1（未内联，count 3）+ 其他构件 GWALL（未内联，count 2）。 */
function roomTree(overrides: Partial<SpatialTreeResult> = {}): SpatialTreeResult {
  return {
    success: true,
    total_count: 7,
    candidate_count: 9,
    truncated_candidates: false,
    candidate_cap: 200000,
    leaves_inline: false,
    leaf_cap: 5000,
    leaf_count: 8,
    inlined: null,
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
      count: 7,
      specs: [
        {
          spec_value: 0,
          count: 1,
          unit_types: [],
          others: { count: 1, by_noun: [{ noun: 'PANE', count: 1, min_distance: 900, elements: [{ refno: '24381_4090', noun: 'PANE', distance: 900 }] }] },
        },
        {
          spec_value: 3,
          count: 6,
          unit_types: [
            { noun: 'BRAN', count: 2, units: [{ refno: '24381_1200', noun: 'BRAN', name: '/B1', count: 2, min_distance: 100, elements: [{ refno: '24381_1240', noun: 'TUBI', distance: 100 }, { refno: '24381_1241', noun: 'ELBO', distance: 200, shared_rooms: 2 }] }] },
            { noun: 'EQUI', count: 3, units: [{ refno: '24381_7000', noun: 'EQUI', name: null, count: 3, min_distance: 1500 }] },
          ],
          others: { count: 2, by_noun: [{ noun: 'GWALL', count: 2, min_distance: 50 }] },
        },
      ],
    }],
    ...overrides,
  };
}

describe('roomTreeNodes', () => {
  it('parseRoomNumGroup：按点号（. 或 ·）前后分割厂房与楼层；无点号或缺失段回退到 未知厂房 / 未知楼层', () => {
    expect(parseRoomNumGroup('UJA10.30001')).toEqual({ building: 'UJA10', floor: '30' });
    expect(parseRoomNumGroup('UJA10·30001')).toEqual({ building: 'UJA10', floor: '30' });
    expect(parseRoomNumGroup('1UX.0101')).toEqual({ building: '1UX', floor: '01' });
    expect(parseRoomNumGroup(' 1RX.0402A ')).toEqual({ building: '1RX', floor: '04' });
    expect(parseRoomNumGroup('2BX.12')).toEqual({ building: '2BX', floor: '12' });
    expect(parseRoomNumGroup('1UX.01.02')).toEqual({ building: '1UX', floor: '01' });
    expect(parseRoomNumGroup('1UX.A')).toEqual({ building: '1UX', floor: UNKNOWN_FLOOR });
    expect(parseRoomNumGroup('1UX.1')).toEqual({ building: '1UX', floor: UNKNOWN_FLOOR });
    expect(parseRoomNumGroup('1UX.')).toEqual({ building: '1UX', floor: UNKNOWN_FLOOR });
    expect(parseRoomNumGroup('R432')).toEqual({ building: UNKNOWN_BUILDING, floor: UNKNOWN_FLOOR });
    expect(parseRoomNumGroup('L509')).toEqual({ building: UNKNOWN_BUILDING, floor: UNKNOWN_FLOOR });
    expect(parseRoomNumGroup('.0101')).toEqual({ building: UNKNOWN_BUILDING, floor: '01' });
    expect(parseRoomNumGroup('')).toEqual({ building: UNKNOWN_BUILDING, floor: UNKNOWN_FLOOR });
  });

  it('id 编排：各层前缀带房间 refno，roomRefnoOfNodeId 能从任一层解回房间；厂房/楼层/别的 id 回 null', () => {
    expect(buildingNodeId('1UX')).toBe('bldg:1UX');
    expect(floorNodeId('1UX', '01')).toBe('floor:1UX:01');
    expect(isGroupContainerKind('building')).toBe(true);
    expect(isGroupContainerKind('floor')).toBe(true);
    expect(isGroupContainerKind('room')).toBe(false);
    expect(roomNodeId('24381_35580')).toBe('room:24381_35580');
    expect(specNodeId('24381_35580', 3)).toBe('spec:24381_35580:3');
    expect(unitTypeNodeId('24381_35580', 3, 'BRAN')).toBe('utype:24381_35580:3:BRAN');
    expect(othersNodeId('24381_35580', 3)).toBe('others:24381_35580:3');
    expect(unitNodeId('24381_35580', '24381_1200')).toBe('unit:24381_35580:24381_1200');
    expect(otherNounNodeId('24381_35580', 3, 'GWALL')).toBe('onoun:24381_35580:3:GWALL');
    expect(elementNodeId('24381_35580', '24381_1240')).toBe('elem:24381_35580:24381_1240');
    for (const id of ['room:24381_35580', 'spec:24381_35580:3', 'utype:24381_35580:3:BRAN', 'others:24381_35580:3', 'unit:24381_35580:24381_1200', 'onoun:24381_35580:3:GWALL', 'elem:24381_35580:24381_1240']) {
      expect(roomRefnoOfNodeId(id)).toBe('24381_35580');
    }
    expect(roomRefnoOfNodeId('bldg:1UX')).toBeNull();
    expect(roomRefnoOfNodeId('floor:1UX:01')).toBeNull();
    expect(roomRefnoOfNodeId('24381_1240')).toBeNull();
    expect(roomRefnoOfNodeId('pdms:x')).toBeNull();
    expect(isRoomNodeId('room:1_2')).toBe(true);
    expect(isRoomNodeId('spec:1_2:0')).toBe(false);
  });

  it('roomRootNode：带点号与无点号房间 parentId 均指向对应楼层节点', () => {
    const node = roomRootNode(ROOM);
    expect(node).toMatchObject({ id: 'room:24381_35580', kind: 'room', parentId: floorNodeId(UNKNOWN_BUILDING, UNKNOWN_FLOOR), childrenIds: [], name: 'R432', type: 'ROOM', refno: '24381_35580', roomRefno: '24381_35580', count: null, leavesInline: false });
    expect(node.title).toBe('R432 · /1RX-RM04-R432 · 24381_35580 · 库 7997 · 6 块面板');
    expect(roomRootNode({ ...ROOM, name: null, dbnum: null }).name).toBe('R432');
    expect(roomRootNode({ ...ROOM, room_num: 'UJA10.30001' }).parentId).toBe('floor:UJA10:30');
    expect(isRoomEmpty(ROOM)).toBe(false);
    expect(isRoomEmpty({ ...ROOM, panel_count: 0 })).toBe(true);
    expect(isRoomEmpty({ ...ROOM, member_count: 0 })).toBe(true);
    const noMembers = roomRootNode({ ...ROOM, room_num: 'UJA10.40009', member_count: 0 });
    expect(noMembers.name).toBe('UJA10.40009 · 0 个构件');
    expect(noMembers.count).toBe(0);
    expect(noMembers.leavesInline).toBe(true);
    expect(noMembers.title).toContain('6 块面板 · 0 个构件');

    const emptyNumNormal = roomRootNode({ ...ROOM, room_num: '' });
    expect(emptyNumNormal.name).toBe('24381_35580');
    expect(emptyNumNormal.title).toBe('24381_35580 · /1RX-RM04-R432 · 库 7997 · 6 块面板');
    expect(roomRootNode({ ...ROOM, room_num: '   ', panel_count: 0 }).name).toBe('24381_35580 · 空房');
    expect(roomRootNode({ ...ROOM, room_num: '   ', member_count: 0 }).name).toBe('24381_35580 · 0 个构件');
  });

  it('buildRoomHierarchy：全量按 厂房 → 楼层 分组并自然序排列，未知厂房 / 未知楼层排最后', () => {
    const rooms: SpatialRoomOption[] = [
      { refno: '1_1', room_num: '10UX.0101', name: null, dbnum: 1, panel_count: 1 },
      { refno: '1_2', room_num: 'UJA10·30001', name: null, dbnum: 1, panel_count: 1 },
      { refno: '1_3', room_num: '1UX.1001', name: null, dbnum: 1, panel_count: 1 },
      { refno: '1_4', room_num: '1UX.0201', name: null, dbnum: 1, panel_count: 1 },
      { refno: '1_5', room_num: '1UX.X', name: null, dbnum: 1, panel_count: 1 },
      { refno: '1_6', room_num: 'R432', name: null, dbnum: 1, panel_count: 1 },
      { refno: '1_7', room_num: '.0101', name: null, dbnum: 1, panel_count: 1 },
    ];
    const hierarchy = buildRoomHierarchy(rooms);
    const unknownB = buildingNodeId(UNKNOWN_BUILDING);
    const unknownF = floorNodeId(UNKNOWN_BUILDING, UNKNOWN_FLOOR);
    expect(hierarchy.hasGroups).toBe(true);
    expect(hierarchy.rootIds).toEqual(['bldg:1UX', 'bldg:10UX', 'bldg:UJA10', unknownB]);
    expect(hierarchy.nodes['bldg:1UX']).toMatchObject({
      kind: 'building',
      type: '',
      name: '1UX · 3 间房',
      childrenIds: ['floor:1UX:02', 'floor:1UX:10', floorNodeId('1UX', UNKNOWN_FLOOR)],
      title: '厂房 1UX · 3 个楼层 · 3 间房',
    });
    expect(hierarchy.nodes['floor:1UX:02']).toMatchObject({
      kind: 'floor',
      parentId: 'bldg:1UX',
      type: '',
      name: '02 · 1 间房',
      childrenIds: ['room:1_4'],
      title: '厂房 1UX · 楼层 02 · 1 间房',
    });
    expect(hierarchy.nodes[unknownB]).toMatchObject({
      kind: 'building',
      childrenIds: [floorNodeId(UNKNOWN_BUILDING, '01'), unknownF],
    });
    expect(hierarchy.nodes[unknownF]).toMatchObject({
      kind: 'floor',
      parentId: unknownB,
      childrenIds: ['room:1_6'],
    });

    const onlyFlat = buildRoomHierarchy([{ refno: '1_6', room_num: 'R432', name: null, dbnum: 1, panel_count: 1 }]);
    expect(onlyFlat.hasGroups).toBe(true);
    expect(onlyFlat.rootIds).toEqual([unknownB]);
    expect(onlyFlat.nodes[unknownF]?.childrenIds).toEqual(['room:1_6']);

    const tieRooms: SpatialRoomOption[] = [
      { refno: '2_1', room_num: 'uja10.30001', name: null, dbnum: 1, panel_count: 1 },
      { refno: '2_2', room_num: 'UJA10.30002', name: null, dbnum: 1, panel_count: 1 },
    ];
    expect(buildRoomHierarchy(tieRooms).rootIds).toEqual(['bldg:UJA10', 'bldg:uja10']);
    expect(buildRoomHierarchy([...tieRooms].reverse()).rootIds).toEqual(['bldg:UJA10', 'bldg:uja10']);
  });

  it('flattenRoomTree：五层 parent / children 对得上，名字带计数，构件 / 单元的 refno 挂在 refno 上，type 给 ModelTreeRow 画图标', () => {
    const nodes = flattenRoomTree('24381_35580', roomTree(), ROOM)!;
    expect(nodes).toBeTruthy();
    const root = nodes['room:24381_35580']!;
    expect(root).toMatchObject({ kind: 'room', name: 'R432 · 7 个构件', count: 7, type: 'ROOM', leavesInline: false });
    expect(root.childrenIds).toEqual(['spec:24381_35580:0', 'spec:24381_35580:3']);
    expect(root.title).toContain('/1RX-RM04-R432');
    expect(root.title).toContain('放置 > 上限 5000');

    const spec0 = nodes['spec:24381_35580:0']!;
    expect(spec0).toMatchObject({ kind: 'spec', parentId: 'room:24381_35580', name: '未知或其他 · 1', type: '', count: 1, leavesInline: true });
    expect(spec0.childrenIds).toEqual(['others:24381_35580:0']);
    expect(nodes['others:24381_35580:0']).toMatchObject({ kind: 'others', parentId: 'spec:24381_35580:0', name: '其他构件 · 1', childrenIds: ['onoun:24381_35580:0:PANE'] });
    expect(nodes['onoun:24381_35580:0:PANE']).toMatchObject({ kind: 'otherNoun', type: 'PANE', name: 'PANE · 1', leavesInline: true, distance: 900, childrenIds: ['elem:24381_35580:24381_4090'] });
    expect(nodes['onoun:24381_35580:0:PANE']!.leafSelector).toBeUndefined();

    const spec3 = nodes['spec:24381_35580:3']!;
    expect(spec3.name).toBe('仪表系统 · 6');
    expect(spec3.leavesInline).toBe(false);
    expect(spec3.childrenIds).toEqual(['utype:24381_35580:3:BRAN', 'utype:24381_35580:3:EQUI', 'others:24381_35580:3']);
    expect(nodes['utype:24381_35580:3:BRAN']).toMatchObject({ kind: 'unitType', type: 'BRAN', name: 'BRAN · 1 个单元 · 2', count: 2, leavesInline: true, childrenIds: ['unit:24381_35580:24381_1200'] });

    const unit = nodes['unit:24381_35580:24381_1200']!;
    expect(unit).toMatchObject({ kind: 'unit', parentId: 'utype:24381_35580:3:BRAN', name: '/B1 · 2', type: 'BRAN', refno: '24381_1200', count: 2, leavesInline: true, distance: 100 });
    expect(unit.childrenIds).toEqual(['elem:24381_35580:24381_1240', 'elem:24381_35580:24381_1241']);
    expect(unit.title).toBe('/B1 · BRAN 24381_1200 · 最近 0.1 m · 2 个构件');

    const leaf = nodes['elem:24381_35580:24381_1241']!;
    expect(leaf).toMatchObject({ kind: 'element', parentId: 'unit:24381_35580:24381_1200', name: '24381_1241', type: 'ELBO', refno: '24381_1241', count: 1, distance: 200, sharedRooms: 2, childrenIds: [] });
    expect(leaf.title).toBe('24381_1241 · ELBO · 0.2 m · 跨 2 房');

    // 未内联：没名字的单元名字用 refno；不带 elements 的单元 / noun 组 leavesInline=false、带选择器、没有子节点
    const equi = nodes['unit:24381_35580:24381_7000']!;
    expect(equi).toMatchObject({ name: '24381_7000 · 3', type: 'EQUI', leavesInline: false, leafSelector: { unit: '24381_7000' }, childrenIds: [] });
    expect(nodes['utype:24381_35580:3:EQUI']!.leavesInline).toBe(false);
    expect(nodes['onoun:24381_35580:3:GWALL']).toMatchObject({ leavesInline: false, leafSelector: { otherNoun: 'GWALL' }, childrenIds: [], count: 2 });

    // 节点总数：1 房 + 2 专业 + 2 单元类型 + 2 其他 + 2 单元 + 2 noun 组 + 3 构件
    expect(Object.keys(nodes)).toHaveLength(14);
    for (const node of Object.values(nodes)) {
      if (!node.parentId || node.kind === 'room') continue;
      expect(nodes[node.parentId]!.childrenIds).toContain(node.id);
    }
    // 带点号房号合上厂房/楼层后祖先链闭合成完整 6 级
    const dottedRoom: SpatialRoomOption = { ...ROOM, room_num: 'UJA10.30001' };
    const dottedNodes = flattenRoomTree('24381_35580', roomTree(), dottedRoom)!;
    const hierarchy = buildRoomHierarchy([dottedRoom]);
    const fullDottedNodes = { ...hierarchy.nodes, ...dottedNodes };
    expect(ancestorsOf('elem:24381_35580:24381_1241', fullDottedNodes)).toEqual([
      'bldg:UJA10',
      'floor:UJA10:30',
      'room:24381_35580',
      'spec:24381_35580:3',
      'utype:24381_35580:3:BRAN',
      'unit:24381_35580:24381_1200',
    ]);

    // 树响应缺 room_num / name 时，name 与 title 均回退到清单 root，双方都空则回退 refno 且不重复拼接
    const strippedTree = roomTree();
    strippedTree.rooms[0]!.room_num = '   ';
    strippedTree.rooms[0]!.name = null;
    const fallbackToRoot = flattenRoomTree('24381_35580', strippedTree, { ...ROOM, room_num: 'UJA10.30001', name: '  /1LR-RM-UJA  ' })!;
    expect(fallbackToRoot['room:24381_35580']!.name).toBe('UJA10.30001 · 7 个构件');
    expect(fallbackToRoot['room:24381_35580']!.title).toContain('UJA10.30001 · /1LR-RM-UJA · 24381_35580 · 7 个构件');

    strippedTree.rooms[0]!.room_num = '';
    strippedTree.rooms[0]!.name = '/1RX-RM04-R432';
    const fallbackToRefno = flattenRoomTree('24381_35580', strippedTree, { ...ROOM, room_num: '  ' })!;
    expect(fallbackToRefno['room:24381_35580']!.name).toBe('24381_35580 · 7 个构件');
    expect(fallbackToRefno['room:24381_35580']!.title).toContain('24381_35580 · /1RX-RM04-R432 · 7 个构件');
  });

  it('flattenRoomTree：响应里没有这间房回 null；rooms[] 只有别的房间时退回第一条（契约恒一条）', () => {
    expect(flattenRoomTree('24381_35580', roomTree({ rooms: [] }), ROOM)).toBeNull();
    const tree = roomTree();
    tree.rooms[0]!.refno = '24381_1407';
    const nodes = flattenRoomTree('24381_35580', tree, ROOM)!;
    expect(nodes['room:24381_35580']).toBeTruthy();
  });

  it('refnosUnder：节点下按 refno 去重的构件（叶子未内联的部分不在）；pendingLeafNodesUnder 列出还要补叶子的单元 / noun 组；ancestorsOf 从根到父', () => {
    const nodes = flattenRoomTree('24381_35580', roomTree(), ROOM)!;
    expect(refnosUnder('room:24381_35580', nodes)).toEqual(['24381_4090', '24381_1240', '24381_1241']);
    expect(refnosUnder('spec:24381_35580:3', nodes)).toEqual(['24381_1240', '24381_1241']);
    expect(refnosUnder('unit:24381_35580:24381_7000', nodes)).toEqual([]);
    expect(refnosUnder('elem:24381_35580:24381_1241', nodes)).toEqual(['24381_1241']);
    expect(refnosUnder('nope', nodes)).toEqual([]);

    expect(pendingLeafNodesUnder('room:24381_35580', nodes).map((node) => node.id).sort()).toEqual(['onoun:24381_35580:3:GWALL', 'unit:24381_35580:24381_7000']);
    expect(pendingLeafNodesUnder('utype:24381_35580:3:BRAN', nodes)).toEqual([]);

    expect(ancestorsOf('elem:24381_35580:24381_1241', nodes)).toEqual(['room:24381_35580', 'spec:24381_35580:3', 'utype:24381_35580:3:BRAN', 'unit:24381_35580:24381_1200']);
    expect(ancestorsOf('room:24381_35580', nodes)).toEqual([]);
    expect(ancestorsOf('nope', nodes)).toEqual([]);
  });

  it('branUnitRefnosUnder（管件带直段）：节点下含自身的 BRAN 单元 refno；EQUI 单元、其他构件、构件行不给', () => {
    const nodes = flattenRoomTree('24381_35580', roomTree(), ROOM)!;
    expect(branUnitRefnosUnder('room:24381_35580', nodes)).toEqual(['24381_1200']);
    expect(branUnitRefnosUnder('spec:24381_35580:3', nodes)).toEqual(['24381_1200']);
    expect(branUnitRefnosUnder('utype:24381_35580:3:BRAN', nodes)).toEqual(['24381_1200']);
    expect(branUnitRefnosUnder('unit:24381_35580:24381_1200', nodes), '单元自己').toEqual(['24381_1200']);
    expect(branUnitRefnosUnder('utype:24381_35580:3:EQUI', nodes), 'EQUI 没有直管').toEqual([]);
    expect(branUnitRefnosUnder('unit:24381_35580:24381_7000', nodes)).toEqual([]);
    expect(branUnitRefnosUnder('elem:24381_35580:24381_1241', nodes), '构件行不扩').toEqual([]);
    expect(branUnitRefnosUnder('others:24381_35580:3', nodes)).toEqual([]);
    expect(branUnitRefnosUnder('nope', nodes)).toEqual([]);
  });

  it('直段行（方案 B）：BRAN 单元的构件行之后吐 tube 节点——id tube:<房>:<单元>#<from>-<to>#<ordinal>、type TUBI、名字「A → B · 长度（· 无效）」、没有 refno、count 0；单元名字尾「M 段直管」、各层 title 带「· M 段直管」；三个 *Under 都跳过它；老服务端没给就没有', () => {
    const withTubes = roomTree({ total_tube_count: 2 });
    const room = withTubes.rooms[0]!;
    room.tube_count = 2;
    room.specs[1]!.tube_count = 2;
    room.specs[1]!.unit_types[0]!.tube_count = 2;
    const b1 = room.specs[1]!.unit_types[0]!.units[0]!;
    b1.tube_count = 2;
    b1.tubes = [
      { ordinal: 0, from: '24381_1200', to: '24381_1240', from_noun: 'BRAN', to_noun: 'TUBI', distance: 100, length: 141.5, aabb: { min: [0, 0, 0], max: [1, 1, 1] }, invalid: false },
      { ordinal: 1, from: '24381_1240', to: '24381_1241', from_noun: 'TUBI', to_noun: 'ELBO', distance: 150, length: 2500, aabb: { min: [1, 0, 0], max: [3, 1, 1] }, invalid: true, shared_rooms: 2 },
    ];
    const nodes = flattenRoomTree('24381_35580', withTubes, ROOM)!;
    const unitId = 'unit:24381_35580:24381_1200';
    const unit = nodes[unitId]!;
    expect(unit.name).toBe('/B1 · 2 · 2 段直管');
    expect(unit.title).toContain('2 个构件 · 2 段直管');
    expect(nodes['room:24381_35580']!.name).toBe('R432 · 7 个构件 · 2 段直管');
    expect(nodes['room:24381_35580']!.title).toContain('/1RX-RM04-R432');
    expect(nodes['spec:24381_35580:3']!.title).toContain('6 个构件 · 2 段直管');
    expect(nodes['utype:24381_35580:3:BRAN']!.title).toContain('2 个构件 · 2 段直管');
    expect(nodes['utype:24381_35580:3:EQUI']!.title, '没给 tube_count 的层只说构件').toBe('EQUI · 1 个最小交付单元 · 3 个构件');

    const tubeIds = ['tube:24381_35580:24381_1200#24381_1200-24381_1240#0', 'tube:24381_35580:24381_1200#24381_1240-24381_1241#1'];
    expect(unit.childrenIds).toEqual(['elem:24381_35580:24381_1240', 'elem:24381_35580:24381_1241', ...tubeIds]);
    const first = nodes[tubeIds[0]!]!;
    expect(first).toMatchObject({ kind: 'tube', parentId: unitId, type: 'TUBI', name: 'BRAN → TUBI · 142 mm', count: 0, leavesInline: true, distance: 100, roomRefno: '24381_35580' });
    expect(first.refno).toBeUndefined();
    expect(first.tube).toEqual({ unitRefno: '24381_1200', tube: b1.tubes[0] });
    expect(first.title).toBe('直管 BRAN → TUBI · 142 mm · 距 0.1 m · 24381_1200 → 24381_1240 · 属 BRAN 24381_1200');
    const second = nodes[tubeIds[1]!]!;
    expect(second.name).toBe('TUBI → ELBO · 2.5 m · 无效');
    expect(second.sharedRooms).toBe(2);
    expect(second.title).toContain('第 2 段 · 无效直管 · 跨 2 房');
    expect(roomRefnoOfNodeId(tubeIds[0]!)).toBe('24381_35580');
    expect(ancestorsOf(tubeIds[0]!, nodes)).toEqual(['room:24381_35580', 'spec:24381_35580:3', 'utype:24381_35580:3:BRAN', unitId]);

    expect(refnosUnder(unitId, nodes), '直段没有 refno').toEqual(['24381_1240', '24381_1241']);
    expect(refnosUnder(tubeIds[0]!, nodes)).toEqual([]);
    expect(branUnitRefnosUnder(tubeIds[0]!, nodes), '直段行不扩到 BRAN').toEqual([]);
    expect(pendingLeafNodesUnder(unitId, nodes)).toEqual([]);

    const legacy = flattenRoomTree('24381_35580', roomTree(), ROOM)!;
    expect(legacy[unitId]!.name).toBe('/B1 · 2');
    expect(legacy[unitId]!.childrenIds).toHaveLength(2);
    expect(Object.values(legacy).some((node) => node.kind === 'tube')).toBe(false);
  });
});
