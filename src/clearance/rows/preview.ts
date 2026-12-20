import { clearanceModelRefs } from '../adapters/clearanceExternalDimensions';
import { pipeRowPairKey, pipeRowValueText } from '../adapters/pipeRowRecords';

import type { RowFinding } from './inspection';
import type { ClearanceRecord } from '../domain/clearanceRecord';
import type { ExternalDimensionRecord, Vec3 } from '@/dimension';

export type Metric = 'gap' | 'center' | 'both';
export type RowPreview = { records: ClearanceRecord[]; mask: Set<string>; notes: ExternalDimensionRecord[] };
export type ResultRow = RowFinding & { records: ClearanceRecord[] };

export function shown(records: ClearanceRecord[], metric: Metric) {
  const missing = new Set(records.filter(r => r.pipeRow?.metric === 'derived-gap' && r.pipeRow.signedGapM === null)
    .map(pipeRowPairKey));
  return records.filter(r => metric === 'both' || (metric === 'center'
    ? r.pipeRow?.metric === 'center-distance'
    : r.pipeRow?.metric === 'derived-gap' || missing.has(pipeRowPairKey(r))));
}

function note(id: string, text: string, at: Vec3, warning: boolean, modelRefs: string[]): ExternalDimensionRecord {
  const role = warning ? 'invalid' : 'external';
  return {
    id, source: 'clearance', pipeRow: true, modelRefs, sourceLabel: text, role, category: 'annotation',
    layout: { id, role, labelPinned: true, textHalo: true, labelPresentation: 'above',
      formattedLabel: text, lines: [], labelAnchor: at, arrowLines: [],
      markers: [{ at, shape: 'circle', radiusPx: 4 }] },
  };
}

export function previewRows(
  rows: ResultRow[], visible: (key: string) => boolean, metric: Metric, compact: Set<string>,
): RowPreview {
  const mask = new Set<string>();
  const records: ClearanceRecord[] = [];
  const notes: ExternalDimensionRecord[] = [];
  for (const row of rows) {
    if (row.state !== 'ready') continue;
    for (const r of row.records) mask.add(r.id);
    if (!visible(row.group.key)) continue;
    const selected = shown(row.records, metric);
    if (compact.has(row.group.key) && row.group.pairs.length > 1) {
      const p = row.group.section.origin;
      const min = row.group.commonSection?.minGapMm;
      const prefix = row.group.commonSection?.estimated ? '≈' : '';
      const suffix = metric === 'center' || min == null ? '' : ' · 最小间隔 ' + prefix + Math.round(min) + 'mm';
      notes.push(note('clearance:summary:' + row.group.key, row.group.members.length + ' 根' + suffix,
        [p.x / 1000, p.y / 1000, p.z / 1000], false, row.records.flatMap(clearanceModelRefs)));
      continue;
    }
    for (const record of selected) {
      if (record.snapshot) records.push(record);
      else if (record.pipeRow?.signedGapM != null) {
        notes.push(note('clearance:' + record.id, pipeRowValueText(record), record.pipeRow.section.point, true, clearanceModelRefs(record)));
      }
    }
  }
  return { mask, records, notes };
}
