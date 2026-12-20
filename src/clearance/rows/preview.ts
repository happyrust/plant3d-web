import { clearanceModelRefs } from '../adapters/clearanceExternalDimensions';
import { pipeRowNote, pipeRowReadings, type Metric } from '../adapters/pipeRowPresentation';

import type { RowFinding } from './inspection';
import type { ClearanceRecord } from '../domain/clearanceRecord';
import type { ExternalDimensionRecord } from '@/dimension';

export type { Metric };
export type RowPreview = { records: ClearanceRecord[]; mask: Set<string>; notes: ExternalDimensionRecord[]; metric: Metric };
export type ResultRow = RowFinding & { records: ClearanceRecord[] };

export function shown(records: readonly ClearanceRecord[], metric: Metric) {
  return records.filter(pipeRowReadings(records, metric).included);
}

export function previewRows(
  rows: ResultRow[], visible: (key: string) => boolean, metric: Metric, compact: Set<string>,
  hidden?: ReadonlySet<string>,
): RowPreview {
  const mask = new Set<string>();
  const records: ClearanceRecord[] = [];
  const notes: ExternalDimensionRecord[] = [];
  for (const row of rows) {
    if (row.state !== 'ready') continue;
    for (const r of row.records) mask.add(r.id);
    if (!visible(row.group.key)) continue;
    const available = hidden?.size ? row.records.filter(r => !hidden.has(r.id)) : row.records;
    // 隐藏一对后不能再用含此对的全排最小值。
    if (compact.has(row.group.key) && row.group.pairs.length > 1 && available.length === row.records.length) {
      const p = row.group.section.origin;
      const min = row.group.commonSection?.minGapMm;
      const prefix = row.group.commonSection?.estimated ? '≈' : '';
      const suffix = metric === 'center' || min == null ? '' : ' · 最小间隔 ' + prefix + Math.round(min) + 'mm';
      notes.push(pipeRowNote('clearance:summary:' + row.group.key, row.group.members.length + ' 根' + suffix,
        [p.x / 1000, p.y / 1000, p.z / 1000], false, row.records.flatMap(clearanceModelRefs)));
      continue;
    }
    records.push(...available);
  }
  return { mask, records, notes, metric };
}
