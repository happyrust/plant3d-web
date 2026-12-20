import type { ExternalDimensionRecord as RecordItem } from '../adapters/normalizeExternalDimensions';
import type { LayoutResult } from '../kernel/types';

import { parseTubeKey } from '@/utils/parseTubeKey';
import { toRefnoKey } from '@/utils/refnoKey';

// MBD sends the directed span, without the ordinal used by the geometry service.
// Match only one loaded tube in this branch. Never select both neighbouring components.
export function resolveMbdTube(
  info: Pick<NonNullable<RecordItem['mbd']>, 'object' | 'subject' | 'tubeEndpoints'>,
  loaded: readonly { key: string }[],
) {
  if (!info.tubeEndpoints || !info.subject || !info.object) return null;
  const [from, to] = info.object.split('~');
  const start = from === 'Head' ? info.subject : from;
  const end = to === 'Tail' ? info.subject : to;
  const matches = loaded.filter(({ key }) => {
    const tube = parseTubeKey(key);
    return tube && tube.unitRefno === info.subject && tube.from === start && tube.to === end;
  });
  if (matches.length > 1) return { key: null, reason: '有多段同端点直管，无法确定具体管段' };
  return matches.length ? { key: matches[0]!.key, reason: '' } : { key: null, reason: '未找到对应的已加载直管' };
}

type MbdGeometryScene = {
  getAABB(refnos: string[]): readonly number[] | null;
  getSubtreeRefnos?(refnos: string[]): string[];
};

/** 只解析已加载几何。渲染用的子件不会成为测点，也不参与构件反查。 */
export function resolveMbdGeometry(
  info: { members: readonly string[]; subject?: string | null; object?: string | null },
  scene: MbdGeometryScene | null | undefined,
) {
  const targets = new Set<string>();
  const missing: string[] = [];
  const owners: string[] = [];
  const loaded = (id: string) => {
    try { return scene?.getAABB([id]) != null; }
    catch { return false; } // 场景可能正在卸载
  };
  for (const member of new Set(info.members)) {
    if (loaded(member)) {
      targets.add(member);
      continue;
    }
    let children: string[] = [];
    try { children = scene?.getSubtreeRefnos?.([member]) ?? []; }
    catch { /* 兼容层在卸载过程中可能无法解析属主链 */ }
    const visible = children.filter(id => id !== member && loaded(id));
    if (!visible.length) {
      missing.push(member);
      continue;
    }
    // 支架标注常把整架写作参考节点。主构件是具体零件时不能把其他零件也点亮。
    if (member === info.subject && info.object && info.object !== member && info.members.includes(info.object)) continue;
    owners.push(member);
    for (const id of visible) targets.add(id);
  }
  return { targets: [...targets], missing, owners };
}

export type MbdReviewFilter = Readonly<{
  subject?: string;
  category?: string;
  members?: readonly string[];
  chain?: string;
}>;

function key(record: RecordItem): string | undefined {
  return record.chainId && JSON.stringify([record.mbd?.subject || record.mbd?.input, record.chainId]);
}

export function indexMbd(records: readonly RecordItem[]) {
  const byId = new Map<string, RecordItem>();
  const byMember = new Map<string, Set<string>>();
  const byBranchSubject = new Map<string, Set<string>>();
  const byTubeEndpoint = new Map<string, Set<string>>();
  const chains = new Map<string, RecordItem[]>();
  const subjects = new Set<string>();
  const functions = new Set<string>();
  for (const record of records) {
    if (record.source !== 'mbd') continue;
    byId.set(record.id, record);
    const info = record.mbd;
    if (info?.subject) subjects.add(info.subject);
    if (info?.function) functions.add(info.function);
    if (info?.subjectOnlyBranch && info.subject && info.members.length === 0) {
      const spans = byBranchSubject.get(info.subject) ?? new Set<string>();
      spans.add(record.id);
      byBranchSubject.set(info.subject, spans);
    }
    for (const endpoint of info?.tubeEndpoints ?? []) {
      const ids = byTubeEndpoint.get(endpoint) ?? new Set<string>();
      ids.add(record.id);
      byTubeEndpoint.set(endpoint, ids);
    }
    for (const member of info?.members ?? []) {
      const ids = byMember.get(member) ?? new Set<string>();
      ids.add(record.id);
      byMember.set(member, ids);
    }
    const id = key(record);
    if (id && record.category !== 'annotation') {
      const segments = chains.get(id) ?? [];
      segments.push(record);
      chains.set(id, segments);
    }
  }
  const issues = new Map<string, string>();
  for (const [id, segments] of chains) {
    const seqs = segments.map(r => r.mbd?.sequence);
    if (seqs.some(s => s == null)) issues.set(id, '缺少段序，按来源顺序列出');
    else if (new Set(seqs).size !== seqs.length) issues.set(id, '段序重复，无法确认整链');
    else {
      segments.sort((a, b) => a.mbd!.sequence! - b.mbd!.sequence!);
      if (segments.some((r, i) => r.mbd!.sequence !== i)) issues.set(id, '段序不连续，请检查过滤条件与源包');
    }
  }

  function host(record: RecordItem) {
    return (record.mbd?.companionOf && byId.get(record.mbd.companionOf)) || record;
  }
  function chainOf(record: RecordItem) {
    const id = key(host(record));
    return id ? { id, segments: chains.get(id) ?? [], warning: issues.get(id) } : null;
  }
  function include(filter: MbdReviewFilter): Set<string> {
    const related = new Set<string>();
    for (const member of filter.members ?? []) {
      const refno = toRefnoKey(member);
      for (const id of byMember.get(refno) ?? []) related.add(host(byId.get(id)!).id);
      for (const id of byBranchSubject.get(refno) ?? []) related.add(id);
      for (const id of byTubeEndpoint.get(refno) ?? []) related.add(id);
    }
    const result = new Set<string>();
    for (const record of byId.values()) {
      const main = host(record);
      if (filter.subject && main.mbd?.subject !== filter.subject) continue;
      if (filter.category && main.mbd?.function !== filter.category) continue;
      if (filter.members && !related.has(main.id)) continue;
      if (filter.chain && key(main) !== filter.chain) continue;
      result.add(record.id);
    }
    return result;
  }
  return { byId, byMember, byBranchSubject, byTubeEndpoint, subjects, functions, chainOf, include, host };
}

export function mbdVisibilityReason(layout: LayoutResult | undefined, hidden: boolean) {
  if (hidden) return '已手动隐藏';
  if (!layout) return '未进入当前布局';
  switch (layout.derived.lodHidden) {
    case 'secondary-far':
    case 'detail-far': return '视距过远';
    case 'short-line': return '投影线段过短';
    case 'overlap': return '与其他标注重叠';
  }
  if (layout.derived.occluded) return '被模型遮挡';
  return layout.primitives.length ? '已绘制' : '当前视角不可见';
}
