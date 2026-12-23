import type { ScrubVersion } from './tickLayout';
import type { HistoryChangeKey, HistoryTreeChange } from '@/model-source/ports';

export const changeLabels: Record<HistoryTreeChange['kind'], string> = {
  added: '新增', deleted: '删除', entered: '迁入', left: '迁出', reparented: '改挂', modified: '修改', metadata: '仅属性',
};
export type HistoryFilter = { kind: HistoryTreeChange['kind'] | ''; text: string };

export function matchesRecord(item: Pick<HistoryChangeKey, 'refno' | 'name' | 'noun'> & Partial<HistoryChangeKey>, text: string) {
  const q = text.trim().toLowerCase().replace(/^=/, '').replace(/^(\d+)\//, '$1_');
  return !q || [item.refno, item.name, item.noun, ...(item.attributes ?? [])].some(value => value?.toLowerCase().includes(q));
}

export function matchingSessions(rows: ScrubVersion[], filter: HistoryFilter) {
  if (!filter.kind && !filter.text.trim()) return rows;
  return rows.filter(v => v.changeKeys?.some(item => (!filter.kind || filter.kind === item.kind) && matchesRecord(item, filter.text))
    ?? (filter.kind === 'metadata' && !filter.text.trim() && !!v.metadataNodes));
}
