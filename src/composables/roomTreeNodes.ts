/**
 * 模型树「房间」页签的节点模型（ADR 0068；plan `docs/plans/2026-09-20-spatial-room-hierarchy-tree-plan.md` §4.5，2026-09-21 改法）：
 * 根是 `GET /spatial/rooms` 的在册房间按「厂房 → 楼层 → 房间」三级分组（缺省归入 `未知厂房` / `未知楼层`）；展开一间房把 `rooms/{refno}/tree` 那棵 房间 → 专业 → 最小交付单元类型 → 单元 → 构件
 * （专业下另有「其他构件」按 noun 分）展成带 parent / children 的节点表，行组件沿用 `ModelTreeRow`（`name` / `type` / `refno`）。
 *
 * 节点 id：`room:<房间 refno>`、`spec:<房间>:<spec_value>`、`utype:<房间>:<spec_value>:<NOUN>`、`others:<房间>:<spec_value>`、
 * `unit:<房间>:<单元 refno>`、`onoun:<房间>:<spec_value>:<NOUN>`、构件 `elem:<房间>:<refno>`、直段 `tube:<房间>:<单元>#<from>-<to>#<ordinal>`。
 * 构件 / 单元的场景对象键放在 `refno`（`a_b`），显隐 / 选中 / 定位按它作用；分组节点是合成 id、没有场景对象，勾选状态由子构件推导。
 * 同一构件在两间房下各有一个节点（id 带房间），与抽屉树态「跨房构件两间房下都出现」一致。纯函数，不碰 Vue。
 *
 * 直段行（方案 B，2026-09-22；服务端 `tubes=1`）：BRAN 单元的构件行之后再列它的直段——没有 refno、不是构件，`refnosUnder` /
 * `pendingLeafNodesUnder` / `branUnitRefnosUnder` 都跳过它；点行选中所属 BRAN、聚焦按直段盒飞；眼睛是逐段的（T4，
 * `useRoomTree.setVisible` 按 `tubeKey` 只动那一段直管对象），单元级动作一来整条覆盖。
 */
import type {
  SpatialRoomOption,
  SpatialTreeLeafNode,
  SpatialTreeLeafSelector,
  SpatialTreeResult,
  SpatialTreeRoomNode,
  SpatialTreeTubeNode,
  SpatialTreeUnitNode,
} from '@/api/genModelSpatialApi';

import { countPhrase, formatTubeLength, tubeKey, tubeLabel } from '@/composables/spatialTree';
import { getSpecValueName } from '@/types/spec';

export type RoomTreeNodeKind = 'building' | 'floor' | 'room' | 'spec' | 'unitType' | 'unit' | 'others' | 'otherNoun' | 'element' | 'tube';

export const UNKNOWN_BUILDING = '未知厂房';
export const UNKNOWN_FLOOR = '未知楼层';

export type ParsedRoomGroup = {
  building: string;
  floor: string;
};

/**
 * 按房间号里的第一个点号（`.` 或 `·`）分割：点号前为厂房，点号后前两个 ASCII 数字为楼层；
 * 任一段缺失或格式不符时分别回退为 `未知厂房` / `未知楼层`，保证所有房间都挂在「厂房 → 楼层 → 房间」下。
 */
export function parseRoomNumGroup(roomNum: string): ParsedRoomGroup {
  const trimmed = roomNum.trim();
  const dotIdx = trimmed.search(/[·.]/);
  if (dotIdx < 0) {
    return { building: UNKNOWN_BUILDING, floor: UNKNOWN_FLOOR };
  }
  const building = trimmed.slice(0, dotIdx).trim() || UNKNOWN_BUILDING;
  const after = trimmed.slice(dotIdx + 1).trim();
  const floorMatch = after.match(/^(\d{2})/);
  return {
    building,
    floor: floorMatch ? floorMatch[1]! : UNKNOWN_FLOOR,
  };
}

export type RoomTreeNode = {
  id: string;
  kind: RoomTreeNodeKind;
  parentId: string | null;
  childrenIds: string[];
  /** 行上画的名字（`ModelTreeRow.name`）；分组节点把计数拼在尾巴上 */
  name: string;
  /** `ModelTreeRow.type`：房间 `ROOM`（SITE 图标）、单元 / 构件 / noun 组用 noun、专业与「其他构件」为空（无图标、不加前缀） */
  type: string;
  /** 场景对象键 `a_b`：只有单元与构件有 */
  refno?: string;
  /** 所属房间 refno（`a_b`） */
  roomRefno: string;
  /** 该节点下按 refno 去重的构件数（房间根在树取回前为 null） */
  count: number | null;
  /** 该节点的叶子是否都已内联；未内联的单元 / noun 组第一次展开或动作前先按 `leafSelector` 补 */
  leavesInline: boolean;
  leafSelector?: SpatialTreeLeafSelector;
  /** 构件 / 单元到房间盒的距离（mm）；单元是最近成员距离 */
  distance?: number;
  /** 构件属于 ≥ 2 间在册房间时服务端给的房间数 */
  sharedRooms?: number;
  /** 悬停全文 */
  title: string;
  /** 直段行才有：所属 BRAN 单元的 refno（点行 = 选中它）与服务端给的那段直管（`aabb` 定位用） */
  tube?: { unitRefno: string; tube: SpatialTreeTubeNode };
};

export const ROOM_NODE_PREFIX = 'room:';

export function buildingNodeId(building: string): string {
  return `bldg:${encodeURIComponent(building)}`;
}
export function floorNodeId(building: string, floor: string): string {
  return `floor:${encodeURIComponent(building)}:${encodeURIComponent(floor)}`;
}
export function isGroupContainerKind(kind: RoomTreeNodeKind | undefined): boolean {
  return kind === 'building' || kind === 'floor';
}
export function roomNodeId(roomRefno: string): string {
  return `${ROOM_NODE_PREFIX}${roomRefno}`;
}
export function specNodeId(roomRefno: string, specValue: number): string {
  return `spec:${roomRefno}:${specValue}`;
}
export function unitTypeNodeId(roomRefno: string, specValue: number, noun: string): string {
  return `utype:${roomRefno}:${specValue}:${noun}`;
}
export function othersNodeId(roomRefno: string, specValue: number): string {
  return `others:${roomRefno}:${specValue}`;
}
export function unitNodeId(roomRefno: string, unitRefno: string): string {
  return `unit:${roomRefno}:${unitRefno}`;
}
export function otherNounNodeId(roomRefno: string, specValue: number, noun: string): string {
  return `onoun:${roomRefno}:${specValue}:${noun}`;
}
export function elementNodeId(roomRefno: string, refno: string): string {
  return `elem:${roomRefno}:${refno}`;
}
/** 直段行：`tube:<房间>:<单元>#<from>-<to>#<ordinal>`（`tubeKey`，与服务端四元组同一身份）。 */
export function tubeNodeId(roomRefno: string, unitRefno: string, tube: Pick<SpatialTreeTubeNode, 'from' | 'to' | 'ordinal'>): string {
  return `tube:${roomRefno}:${tubeKey(unitRefno, tube)}`;
}

/** 任一节点 id 所属的房间 refno；不是本页签的 id 回 null。 */
export function roomRefnoOfNodeId(id: string): string | null {
  const parts = id.split(':');
  if (parts.length < 2) return null;
  const kind = parts[0];
  if (kind === 'room' || kind === 'spec' || kind === 'utype' || kind === 'others' || kind === 'unit' || kind === 'onoun' || kind === 'elem' || kind === 'tube') {
    return parts[1] || null;
  }
  return null;
}

export function isRoomNodeId(id: string): boolean {
  return id.startsWith(ROOM_NODE_PREFIX);
}

/** 从根到 `id` 的父链（不含自身），靠节点表的 `parentId` 走；节点不在表里回空。 */
export function ancestorsOf(id: string, nodes: Record<string, RoomTreeNode>): string[] {
  const out: string[] = [];
  const seen = new Set<string>([id]);
  let cur = nodes[id]?.parentId ?? null;
  while (cur && !seen.has(cur)) {
    if (!nodes[cur]) break;
    out.unshift(cur);
    seen.add(cur);
    cur = nodes[cur]!.parentId ?? null;
  }
  return out;
}

/** 房间行的名字：仅显示房号（· N 个构件（· M 段直管），树取回后才有）；构件名称留在悬停提示与搜索中。 */
function roomLabel(roomNum: string, count: number | null, tubeCount?: number): string {
  const parts = [roomNum.trim()];
  if (typeof count === 'number') parts.push(countPhrase(count, tubeCount));
  return parts.filter(Boolean).join(' · ');
}

export function isRoomEmpty(room: SpatialRoomOption): boolean {
  return room.panel_count === 0 || room.member_count === 0;
}

/**
 * 在册房间清单里的一间 → 页签根节点（树未取回：`count` null、`childrenIds` 空、`leavesInline` false 表示还要取）。
 * `panel_count === 0` 或 `member_count === 0` 的在册房在源模型里没有有效构件：直接标成叶子（`count: 0`、`leavesInline`），
 * 不给展开钮、不发请求（2026-10-16）。
 */
export function roomRootNode(room: SpatialRoomOption): RoomTreeNode {
  const roomRefno = room.refno;
  const noPanels = room.panel_count === 0;
  const noMembers = room.member_count === 0;
  const empty = noPanels || noMembers;
  const resolvedRoomNum = room.room_num.trim() || roomRefno;
  const resolvedName = room.name?.trim() || null;
  const group = parseRoomNumGroup(room.room_num);
  return {
    id: roomNodeId(roomRefno),
    kind: 'room',
    parentId: floorNodeId(group.building, group.floor),
    childrenIds: [],
    name: noPanels
      ? [resolvedRoomNum, '空房'].filter(Boolean).join(' · ')
      : noMembers
        ? [resolvedRoomNum, '0 个构件'].filter(Boolean).join(' · ')
        : roomLabel(resolvedRoomNum, null),
    type: 'ROOM',
    refno: roomRefno,
    roomRefno,
    count: empty ? 0 : null,
    leavesInline: empty,
    title: [
      resolvedRoomNum,
      resolvedName,
      resolvedRoomNum === roomRefno ? null : roomRefno,
      room.dbnum != null ? `库 ${room.dbnum}` : null,
      noPanels
        ? '空房间（无边界面板）'
        : noMembers
          ? `${room.panel_count} 块面板 · 0 个构件`
          : typeof room.member_count === 'number'
            ? `${room.panel_count} 块面板 · ${room.member_count} 个构件`
            : `${room.panel_count} 块面板`,
    ].filter(Boolean).join(' · '),
  };
}

export type RoomHierarchy = {
  /** 顶层节点 id：厂房节点（自然序，未知厂房排最后） */
  rootIds: string[];
  nodes: Record<string, RoomTreeNode>;
  hasGroups: boolean;
};

function compareGroupLabel(a: string, b: string, unknownLabel?: string): number {
  if (unknownLabel && a !== b) {
    if (a === unknownLabel) return 1;
    if (b === unknownLabel) return -1;
  }
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0);
}

export function compareBuildingLabel(a: string, b: string): number {
  return compareGroupLabel(a, b, UNKNOWN_BUILDING);
}

export function compareFloorLabel(a: string, b: string): number {
  return compareGroupLabel(a, b, UNKNOWN_FLOOR);
}

/**
 * 把过滤后的在册房间按「厂房 → 楼层 → 房间」分组；没有厂房/楼层信息的归到 `未知厂房` / `未知楼层` 并排在末尾。
 */
export function buildRoomHierarchy(rooms: SpatialRoomOption[]): RoomHierarchy {
  type FloorBucket = { floor: string; roomIds: string[] };
  type BuildingBucket = { building: string; floors: Map<string, FloorBucket>; roomCount: number };

  const buildingMap = new Map<string, BuildingBucket>();

  for (const room of rooms) {
    const group = parseRoomNumGroup(room.room_num);
    let bBucket = buildingMap.get(group.building);
    if (!bBucket) {
      bBucket = { building: group.building, floors: new Map(), roomCount: 0 };
      buildingMap.set(group.building, bBucket);
    }
    bBucket.roomCount += 1;
    let fBucket = bBucket.floors.get(group.floor);
    if (!fBucket) {
      fBucket = { floor: group.floor, roomIds: [] };
      bBucket.floors.set(group.floor, fBucket);
    }
    fBucket.roomIds.push(roomNodeId(room.refno));
  }

  const sortedBuildings = Array.from(buildingMap.values()).sort((a, b) => compareBuildingLabel(a.building, b.building));
  const buildingIds: string[] = [];
  const nodes: Record<string, RoomTreeNode> = {};

  for (const bBucket of sortedBuildings) {
    const bId = buildingNodeId(bBucket.building);
    const sortedFloors = Array.from(bBucket.floors.values()).sort((a, b) => compareFloorLabel(a.floor, b.floor));
    const floorIds: string[] = [];

    for (const fBucket of sortedFloors) {
      const fId = floorNodeId(bBucket.building, fBucket.floor);
      floorIds.push(fId);
      nodes[fId] = {
        id: fId,
        kind: 'floor',
        parentId: bId,
        childrenIds: fBucket.roomIds,
        name: fBucket.floor,
        type: '',
        roomRefno: '',
        count: null,
        leavesInline: true,
        title: `共计 ${fBucket.roomIds.length} 个房间`,
      };
    }

    buildingIds.push(bId);
    nodes[bId] = {
      id: bId,
      kind: 'building',
      parentId: null,
      childrenIds: floorIds,
      name: bBucket.building,
      type: '',
      roomRefno: '',
      count: null,
      leavesInline: true,
      title: `共计 ${bBucket.roomCount} 个房间`,
    };
  }

  return {
    rootIds: buildingIds,
    nodes,
    hasGroups: buildingIds.length > 0,
  };
}

function formatDistance(mm: number): string {
  const meters = mm / 1000;
  if (Math.abs(meters - Math.round(meters)) < 0.0001) return `${Math.round(meters)} m`;
  return `${meters.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')} m`;
}

function leafNode(roomRefno: string, parentId: string, leaf: SpatialTreeLeafNode): RoomTreeNode {
  return {
    id: elementNodeId(roomRefno, leaf.refno),
    kind: 'element',
    parentId,
    childrenIds: [],
    name: leaf.refno,
    type: leaf.noun,
    refno: leaf.refno,
    roomRefno,
    count: 1,
    leavesInline: true,
    distance: leaf.distance,
    ...(typeof leaf.shared_rooms === 'number' ? { sharedRooms: leaf.shared_rooms } : {}),
    title: [leaf.refno, leaf.noun, formatDistance(leaf.distance), typeof leaf.shared_rooms === 'number' ? `跨 ${leaf.shared_rooms} 房` : null]
      .filter(Boolean).join(' · '),
  };
}

function unitNode(roomRefno: string, parentId: string, unit: SpatialTreeUnitNode): RoomTreeNode {
  const inline = Array.isArray(unit.elements);
  const tubeTail = unit.tube_count ? ` · ${unit.tube_count} 段直管` : '';
  return {
    id: unitNodeId(roomRefno, unit.refno),
    kind: 'unit',
    parentId,
    childrenIds: [],
    name: `${unit.name || unit.refno} · ${unit.count}${tubeTail}`,
    type: unit.noun,
    refno: unit.refno,
    roomRefno,
    count: unit.count,
    leavesInline: inline,
    ...(inline ? {} : { leafSelector: { unit: unit.refno } }),
    distance: unit.min_distance,
    title: [unit.name, `${unit.noun} ${unit.refno}`, `最近 ${formatDistance(unit.min_distance)}`, countPhrase(unit.count, unit.tube_count)].filter(Boolean).join(' · '),
  };
}

/**
 * 直段行（方案 B，D5 (i)）：`ModelTreeRow` 按「NOUN NAME」画，所以 `type: 'TUBI'`、`name` 是「REDU → BEND · 141 mm」（无效直管尾加「无效」）
 * ——行上读作「TUBI REDU → BEND · 141 mm」。没有 refno（不是场景对象、不进任何 refno 集），`count: 0`（不是构件）。
 */
function tubeNode(roomRefno: string, parentId: string, unitRefno: string, tube: SpatialTreeTubeNode): RoomTreeNode {
  const invalid = tube.invalid ? ' · 无效' : '';
  const shared = typeof tube.shared_rooms === 'number' && tube.shared_rooms > 1 ? `跨 ${tube.shared_rooms} 房` : null;
  return {
    id: tubeNodeId(roomRefno, unitRefno, tube),
    kind: 'tube',
    parentId,
    childrenIds: [],
    name: `${tubeLabel(tube)} · ${formatTubeLength(tube.length)}${invalid}`,
    type: 'TUBI',
    roomRefno,
    count: 0,
    leavesInline: true,
    distance: tube.distance,
    ...(typeof tube.shared_rooms === 'number' ? { sharedRooms: tube.shared_rooms } : {}),
    title: [
      `直管 ${tubeLabel(tube)}`,
      formatTubeLength(tube.length),
      `距 ${formatDistance(tube.distance)}`,
      `${tube.from} → ${tube.to}`,
      tube.ordinal > 0 ? `第 ${tube.ordinal + 1} 段` : null,
      tube.invalid ? '无效直管' : null,
      shared,
      `所属管道分支 ${unitRefno}`,
    ].filter(Boolean).join(' · '),
    tube: { unitRefno, tube },
  };
}

/**
 * 把一间房的 `rooms/{refno}/tree` 响应展成节点表：根是 `room:<refno>`（名字带构件数），下面 专业 → 单元类型 → 单元 → 构件 与
 * 专业 → 其他构件 → noun 组 → 构件。响应里 `rooms[]` 不止一条时只取 refno 相同的那条（契约恒一条）。
 * 回 `null` 表示响应里没有这间房。
 */
export function flattenRoomTree(roomRefno: string, tree: SpatialTreeResult, root: SpatialRoomOption | null): Record<string, RoomTreeNode> | null {
  const room: SpatialTreeRoomNode | undefined = tree.rooms.find((entry) => entry.refno === roomRefno);
  if (!room) return null;

  const nodes: Record<string, RoomTreeNode> = {};
  // 只有计数的骨架仍可浏览，场景动作要等子分组与明细都到齐。
  function hasAllChildren(node: RoomTreeNode): boolean {
    let count = 0;
    for (const id of node.childrenIds) {
      const child = nodes[id]!;
      if (!child.leavesInline) return false;
      count += child.count ?? 0;
    }
    return count === node.count;
  }

  const rootId = roomNodeId(roomRefno);
  const resolvedRoomNum = room.room_num.trim() || root?.room_num.trim() || roomRefno;
  const resolvedName = room.name?.trim() || root?.name?.trim() || null;
  const group = parseRoomNumGroup(root?.room_num ?? room.room_num);
  const roomNode: RoomTreeNode = {
    id: rootId,
    kind: 'room',
    parentId: floorNodeId(group.building, group.floor),
    childrenIds: [],
    name: roomLabel(resolvedRoomNum, room.count, room.tube_count),
    type: 'ROOM',
    refno: roomRefno,
    roomRefno,
    count: room.count,
    leavesInline: false,
    title: [
      resolvedRoomNum,
      resolvedName,
      resolvedRoomNum === roomRefno ? null : roomRefno,
      countPhrase(room.count, room.tube_count),
      tree.leaves_inline ? null : `构件 ${tree.leaf_count} 个放置 > 上限 ${tree.leaf_cap}，按单元展开时再取`,
    ].filter(Boolean).join(' · '),
  };
  nodes[rootId] = roomNode;

  for (const spec of room.specs) {
    const specId = specNodeId(roomRefno, spec.spec_value);
    const specNode: RoomTreeNode = {
      id: specId,
      kind: 'spec',
      parentId: rootId,
      childrenIds: [],
      name: `${getSpecValueName(spec.spec_value)} · ${spec.count}`,
      type: '',
      roomRefno,
      count: spec.count,
      leavesInline: false,
      title: `${getSpecValueName(spec.spec_value)} · 专业 ${spec.spec_value} · ${countPhrase(spec.count, spec.tube_count)}`,
    };
    nodes[specId] = specNode;
    roomNode.childrenIds.push(specId);

    for (const group of spec.unit_types) {
      const groupId = unitTypeNodeId(roomRefno, spec.spec_value, group.noun);
      const groupNode: RoomTreeNode = {
        id: groupId,
        kind: 'unitType',
        parentId: specId,
        childrenIds: [],
        name: `${group.noun} · ${group.units.length} 个单元 · ${group.count}`,
        type: group.noun,
        roomRefno,
        count: group.count,
        leavesInline: false,
        title: `${group.noun} · ${group.units.length} 个最小交付单元 · ${countPhrase(group.count, group.tube_count)}`,
      };
      nodes[groupId] = groupNode;
      specNode.childrenIds.push(groupId);

      for (const unit of group.units) {
        const node = unitNode(roomRefno, groupId, unit);
        nodes[node.id] = node;
        groupNode.childrenIds.push(node.id);
        for (const leaf of unit.elements ?? []) {
          const child = leafNode(roomRefno, node.id, leaf);
          nodes[child.id] = child;
          node.childrenIds.push(child.id);
        }
        // 直段行（方案 B）：构件行之后；`tubes` 与 `elements` 一起来、一起缺
        for (const tube of unit.tubes ?? []) {
          const child = tubeNode(roomRefno, node.id, unit.refno, tube);
          nodes[child.id] = child;
          node.childrenIds.push(child.id);
        }
      }
      groupNode.leavesInline = hasAllChildren(groupNode);
    }

    if (spec.others.count > 0 || spec.others.by_noun.length > 0) {
      const othersId = othersNodeId(roomRefno, spec.spec_value);
      const othersNode: RoomTreeNode = {
        id: othersId,
        kind: 'others',
        parentId: specId,
        childrenIds: [],
        name: `其他构件 · ${spec.others.count}`,
        type: '',
        roomRefno,
        count: spec.others.count,
        leavesInline: false,
        title: `其他构件 · 不属任何最小交付单元的构件，按 noun 分 · ${spec.others.count} 个`,
      };
      nodes[othersId] = othersNode;
      specNode.childrenIds.push(othersId);

      for (const group of spec.others.by_noun) {
        const inline = Array.isArray(group.elements);
        const groupId = otherNounNodeId(roomRefno, spec.spec_value, group.noun);
        const groupNode: RoomTreeNode = {
          id: groupId,
          kind: 'otherNoun',
          parentId: othersId,
          childrenIds: [],
          name: `${group.noun} · ${group.count}`,
          type: group.noun,
          roomRefno,
          count: group.count,
          leavesInline: inline,
          ...(inline ? {} : { leafSelector: { otherNoun: group.noun } }),
          distance: group.min_distance,
          title: `${group.noun} · ${group.count} 个构件 · 最近 ${formatDistance(group.min_distance)}`,
        };
        nodes[groupId] = groupNode;
        othersNode.childrenIds.push(groupId);
        for (const leaf of group.elements ?? []) {
          const child = leafNode(roomRefno, groupId, leaf);
          nodes[child.id] = child;
          groupNode.childrenIds.push(child.id);
        }
      }
      othersNode.leavesInline = hasAllChildren(othersNode);
    }
    specNode.leavesInline = hasAllChildren(specNode);
  }

  roomNode.leavesInline = !tree.truncated_candidates && !tree.tubes_truncated && hasAllChildren(roomNode);
  return nodes;
}

/** 节点下已知的全部构件 refno（去重）；叶子未内联的部分不在里面——调用方先 `ensureLeaves`。 */
export function refnosUnder(id: string, nodes: Record<string, RoomTreeNode>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const stack = [id];
  const visited = new Set<string>();
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const node = nodes[cur];
    if (!node) continue;
    if (node.kind === 'element' && node.refno && !seen.has(node.refno)) {
      seen.add(node.refno);
      out.push(node.refno);
    }
    for (let i = node.childrenIds.length - 1; i >= 0; i--) stack.push(node.childrenIds[i]!);
  }
  return out;
}

/**
 * 节点下（含自身）的 BRAN 单元 refno（去重）。直管挂在 BRAN 自己的 refno 上（`deliveryUnitScene.ts`），单元级及以上的
 * 显隐 / 隔离要把它们一起带上；构件行不经这里。HANG / EQUI 单元没有直管，不给。
 */
export function branUnitRefnosUnder(id: string, nodes: Record<string, RoomTreeNode>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const stack = [id];
  const visited = new Set<string>();
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const node = nodes[cur];
    if (!node) continue;
    if (node.kind === 'unit' && node.type === 'BRAN' && node.refno && !seen.has(node.refno)) {
      seen.add(node.refno);
      out.push(node.refno);
      continue;
    }
    for (let i = node.childrenIds.length - 1; i >= 0; i--) stack.push(node.childrenIds[i]!);
  }
  return out;
}

/** 节点下还没内联叶子的单元 / noun 组（要先按各自的选择器补一次才有全部 refno）。 */
export function pendingLeafNodesUnder(id: string, nodes: Record<string, RoomTreeNode>): RoomTreeNode[] {
  const out: RoomTreeNode[] = [];
  const stack = [id];
  const visited = new Set<string>();
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const node = nodes[cur];
    if (!node) continue;
    if ((node.kind === 'unit' || node.kind === 'otherNoun') && !node.leavesInline && node.leafSelector) out.push(node);
    for (const child of node.childrenIds) stack.push(child);
  }
  return out;
}
