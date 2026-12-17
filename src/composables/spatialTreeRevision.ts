import type { SpatialTreeRead, SpatialTreeResult } from '@/api/genModelSpatialApi';
import type { SpatialQueryFullMatchSet } from '@/types/spatialQuery';

import { toRefnoKey } from '@/utils/refnoKey';

export class SpatialRevisionError extends Error {
  constructor(message = '查询期间模型已变化，请重新查询') {
    super(message);
  }
}

export function assertMatchRevision(a: string | undefined, b: string | undefined): void {
  if (a !== b) throw new SpatialRevisionError();
}

function groupIndex(tree: SpatialTreeResult) {
  const groups = new Map<string, {
    selector: string;
    count: number;
    tubeCount?: number;
    elements?: { refno: string }[];
    tubes?: { from: string; to: string; ordinal: number }[];
  }>();
  for (const room of tree.rooms) for (const spec of room.specs) {
    const path = room.refno + '|' + spec.spec_value + '|';
    for (const type of spec.unit_types) for (const unit of type.units) {
      groups.set(path + type.noun + '|' + unit.refno, {
        selector: 'unit:' + unit.refno, count: unit.count, tubeCount: unit.tube_count,
        elements: unit.elements, tubes: unit.tubes,
      });
    }
    for (const group of spec.others.by_noun) {
      groups.set(path + 'other|' + group.noun, {
        selector: 'other_noun:' + group.noun, count: group.count, elements: group.elements,
      });
    }
  }
  return groups;
}

function sameMembers<T>(a: T[] | undefined, b: T[] | undefined, key: (item: T) => string) {
  if (!a || !b || a === b) return true;
  const keys = new Set(a.map(key));
  return a.length === b.length && keys.size === a.length && b.every(item => keys.delete(key(item)));
}

/** 外层计数变化时，即使分组恰好相同也不能复用旧的整房目标。 */
function sameGroups(a: SpatialTreeResult, b: SpatialTreeResult) {
  if (a.rooms.length !== b.rooms.length) return false;
  const rooms = new Map(a.rooms.map(room => [room.refno, room]));
  return b.rooms.every(room => {
    const prev = rooms.get(room.refno);
    if (!prev || prev.intersects_range !== room.intersects_range || prev.count !== room.count || prev.tube_count !== room.tube_count
      || prev.room_num !== room.room_num || prev.specs.length !== room.specs.length) return false;
    return room.specs.every(spec => {
      const old = prev.specs.find(s => s.spec_value === spec.spec_value);
      return old && old.count === spec.count && old.tube_count === spec.tube_count
        && old.others.count === spec.others.count && old.unit_types.length === spec.unit_types.length
        && spec.unit_types.every(type => old.unit_types.some(t =>
          t.noun === type.noun && t.count === type.count && t.tube_count === type.tube_count));
    });
  });
}

/** 补读始终带完整骨架。按批次取数时，同一选择器的跨房明细必须在同一批返回。 */
export function assertCompatibleTree(initial: SpatialTreeResult, partial: SpatialTreeResult, only: SpatialTreeRead,
  pageBySelector?: Map<string, number>): void {
  assertMatchRevision(initial.match_revision, partial.match_revision);
  assertMatchRevision(initial.tree_revision, partial.tree_revision);
  if ((initial !== partial && !sameGroups(initial, partial))
    || initial.room_intersections !== partial.room_intersections
    || initial.truncated_candidates !== partial.truncated_candidates || initial.tubes_truncated !== partial.tubes_truncated
    || initial.total_count !== partial.total_count || initial.total_tube_count !== partial.total_tube_count
    || initial.leaf_count !== partial.leaf_count || initial.room_status?.definition_version !== partial.room_status?.definition_version
    || ('leafPage' in only && partial.leaf_pages !== undefined && initial.leaf_pages !== partial.leaf_pages)) throw new SpatialRevisionError();

  const requested = 'leafPage' in only ? 'leaf_page:' + only.leafPage
    : 'unit' in only ? 'unit:' + only.unit : 'other_noun:' + only.otherNoun;
  const missing = () => new Error('未能获取全部房间明细，请重试');
  if ('leafPage' in only && initial.leaf_pages !== undefined && partial.leaf_pages === undefined) throw missing();
  if (partial.inlined && partial.inlined !== requested) throw missing();
  const known = groupIndex(initial);
  const incoming = initial === partial ? known : groupIndex(partial);
  if (incoming.size !== known.size) throw new SpatialRevisionError();
  const supplied = new Set<string>();
  for (const [path, group] of incoming) {
    const old = known.get(path);
    if (!old || old.count !== group.count || old.tubeCount !== group.tubeCount
      || !sameMembers(old.elements, group.elements, item => item.refno)
      || !sameMembers(old.tubes, group.tubes, t => t.from + '-' + t.to + '#' + t.ordinal)) {
      throw new SpatialRevisionError();
    }
    if (group.elements && (group.elements.length !== group.count
      || new Set(group.elements.map(item => item.refno)).size !== group.count
      || (group.tubes && new Set(group.tubes.map(t => t.from + '-' + t.to + '#' + t.ordinal)).size !== group.tubes.length)
      || (group.tubeCount !== undefined && (group.tubes?.length ?? 0) !== group.tubeCount))) throw missing();
    if ((partial.leaves_inline || group.selector === requested) && !group.elements) throw missing();
    if (group.elements && ('leafPage' in only || group.selector === requested)) supplied.add(group.selector);
  }
  if (!supplied.size && (partial.leaf_count || !('leafPage' in only))) throw missing();
  if (pageBySelector && 'leafPage' in only && partial.leaf_pages !== undefined) {
    for (const group of incoming.values()) {
      if (!supplied.has(group.selector)) continue;
      const previous = pageBySelector.get(group.selector);
      if (!group.elements || (previous !== undefined && previous !== only.leafPage)) throw missing();
    }
    for (const key of supplied) pageBySelector.set(key, only.leafPage);
  }
}

/** 编号、专业和实际返回的明细必须相符。没有版本号的旧构建也能核对已知成员。 */
export function membershipOf(full: SpatialQueryFullMatchSet) {
  const all = new Set(full.refnos);
  if (!full.truncated && all.size !== full.total) throw new SpatialRevisionError();
  for (const refs of Object.values(full.byDbnum)) {
    if (refs.some(id => !all.has(id))) throw new SpatialRevisionError();
  }
  const specs = new Map<string, number>();
  for (const [spec, refs] of Object.entries(full.bySpecValue)) {
    for (const id of refs) {
      if (!all.has(id) || (specs.has(id) && specs.get(id) !== Number(spec))) throw new SpatialRevisionError();
      specs.set(id, Number(spec));
    }
  }
  return (refno: string, spec: number) => {
    const key = toRefnoKey(refno);
    if ((!full.truncated && !all.has(key)) || (specs.has(key) && specs.get(key) !== spec)) {
      throw new SpatialRevisionError();
    }
  };
}
