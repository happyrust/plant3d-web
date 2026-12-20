import { pipeRowPairKey, pipeRowValueText, PIPE_ROW_NOMINAL_CONTACT_TOLERANCE_MM } from './pipeRowRecords';

import type { ClearanceRecord } from '../domain/clearanceRecord';
import type { ExternalDimensionRecord, Vec3 } from '@/dimension';

export type Metric = 'gap' | 'center' | 'both';

/** 同一管对按区段匹配。缺外径允许回退到仍可见的中心距，绝不还原用户隐藏的读数。 */
export function pipeRowReadings(records: readonly ClearanceRecord[], metric: Metric) {
  const centers = new Map<string, ClearanceRecord>();
  const gaps = new Map<string, ClearanceRecord>();
  for (const r of records) {
    const key = pipeRowPairKey(r);
    if (key) (r.pipeRow?.metric === 'center-distance' ? centers : gaps).set(key, r);
  }
  const missing = (key: string) => gaps.get(key)?.pipeRow?.signedGapM === null;
  const included = (record: ClearanceRecord) => {
    const pair = pipeRowPairKey(record);
    if (!pair || metric === 'both') return true;
    if (metric === 'center') return record.pipeRow?.metric === 'center-distance';
    return record.pipeRow?.metric === 'derived-gap' || missing(pair);
  };
  return { centers, gaps, missing, included };
}

export function pipeRowNote(id: string, text: string, at: Vec3, warning: boolean, modelRefs: string[]): ExternalDimensionRecord {
  const role = warning ? 'invalid' : 'external';
  return {
    id, source: 'clearance', pipeRow: true, modelRefs, sourceLabel: text, role, category: 'annotation',
    layout: { id, role, labelPinned: true, textHalo: true, labelPresentation: 'above',
      formattedLabel: text, lines: [], labelAnchor: at, arrowLines: [],
      markers: [{ at, shape: 'circle', radiusPx: 4 }] },
  };
}

export function readingStatus(record: ClearanceRecord) {
  return record.status === 'stale' ? '（过期）' : record.status === 'failed' ? '（重算失败，旧值）' : '';
}

/** 没有真实可画的表面间隔时，保留截面处的工程提示，绝不伪造相交点。 */
export function pipeRowWarning(record: ClearanceRecord, center: ClearanceRecord | undefined, refs: string[]) {
  const row = record.pipeRow;
  if (!row || row.metric !== 'derived-gap' || record.snapshot) return;
  if (row.signedGapM === null && center?.snapshot) return;
  if (row.signedGapM !== null && row.signedGapM * 1000 > PIPE_ROW_NOMINAL_CONTACT_TOLERANCE_MM) return;
  return pipeRowNote('clearance:' + record.id, readingStatus(record) + pipeRowValueText(record), row.section.point, true, refs);
}
