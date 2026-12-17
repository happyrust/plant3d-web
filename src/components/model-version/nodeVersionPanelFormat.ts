import type { ModelNodeDiffRow, ModelVersionImpactKind } from '@/model-source';
import type { AttributeNetDiffView } from '@/utils/nodeVersionTimeline';

/** 差异摘要里有变的一行 + 它所属的单元（面板 `changedElementRows` 拼的，属性对比 tab 列的） */
export type ChangedElementRow = ModelNodeDiffRow & { unitRefno: string | null; unitNoun: string | null };

/**
 * 节点版本面板（`ModelUnitVersionComparePanel` 与它拆出来的三个子组件）共用的显示口径：徽章文案 / 配色、净差去向、成员差一句话。
 * 只出字与 class，不碰状态。行上那颗徽章显示哪一列（`timelineRowImpact` / `timelineRowAttributeOnly`）在 `utils/nodeVersionTimeline`。
 */

export function impactLabel(impact: ModelVersionImpactKind | null): string {
  switch (impact) {
    case 'mesh': return '几何';
    case 'placement': return '位置';
    case 'delivery': return '交付';
    case 'tombstone': return '已删除';
    case 'noop': return '几何未变';
    default: return '未变';
  }
}

export function impactClass(impact: ModelVersionImpactKind | null): string {
  switch (impact) {
    case 'mesh': return 'bg-amber-100 text-amber-700';
    case 'placement': return 'bg-blue-100 text-blue-700';
    case 'delivery': return 'bg-emerald-100 text-emerald-700';
    case 'tombstone': return 'bg-rose-100 text-rose-700';
    case 'noop': return 'bg-slate-100 text-slate-600';
    default: return 'bg-slate-100 text-slate-500';
  }
}

export const STATUS_LABEL: Record<string, string> = { added: '新增', deleted: '删除', modified: '修改', unchanged: '未变', noop: '几何未变' };
export const STATUS_CLASS: Record<string, string> = {
  added: 'bg-emerald-100 text-emerald-700',
  deleted: 'bg-rose-100 text-rose-700',
  modified: 'bg-amber-100 text-amber-700',
  unchanged: 'bg-slate-100 text-slate-600',
  noop: 'bg-slate-100 text-slate-600',
};

/** 属性净差的去向（服务端 `kind`）：created = A 侧不存在，deleted = B 侧不存在 */
export const DIFF_KIND_LABEL: Record<string, string> = { created: '新增', modified: '修改', deleted: '已删除', unchanged: '无变化' };
export const DIFF_KIND_CLASS: Record<string, string> = {
  created: 'bg-emerald-100 text-emerald-700',
  modified: 'bg-amber-100 text-amber-700',
  deleted: 'bg-rose-100 text-rose-700',
  unchanged: 'bg-slate-100 text-slate-600',
};

/** 成员表两端真差的一句话：`新增 n · 移除 m · 重排` */
export function membersText(members: NonNullable<AttributeNetDiffView['members']>): string {
  const parts: string[] = [];
  if (members.added.length) parts.push(`新增 ${members.added.length}（${members.added.slice(0, 3).join('、')}${members.added.length > 3 ? '…' : ''}）`);
  if (members.removed.length) parts.push(`移除 ${members.removed.length}（${members.removed.slice(0, 3).join('、')}${members.removed.length > 3 ? '…' : ''}）`);
  if (members.reordered) parts.push('重排');
  return parts.join(' · ');
}

/** 一格净差的取数口径，写在表底：服务端两端直接读终态，还是旧服务端下折出来的 */
export function diffSourceText(view: AttributeNetDiffView): string {
  return view.source === 'server'
    ? '按两版的属性值对比，仅列出差异。'
    : '按历史记录汇总，成员与所属对象仅标记是否变更。';
}
