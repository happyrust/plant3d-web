import type { ExternalDimensionRecord } from '../adapters/normalizeExternalDimensions';

export type InspectionRow = {
  record: ExternalDimensionRecord;
  name: string;
  value: string;
  component: string;
  subject: string;
  type: string;
  face?: string;
  axis?: string;
  room?: string;
};

const titles: Record<string, string> = {
  linear_dim: '长度尺寸', angle_dim: '角度', label: '标签', aid_text: '辅助文字',
};

export function inspectionRows(records: readonly ExternalDimensionRecord[]): InspectionRow[] {
  const rows: InspectionRow[] = [];
  const rooms = new Map<string, string>();
  for (const record of records) {
    const key = record.mbdInspection?.roomPoint;
    if (key && record.mbdFunction === '房间号' && 'lines' in record.layout) rooms.set(key, record.layout.formattedLabel);
  }
  for (const record of records) {
    const info = record.mbdInspection;
    const subject = record.mbdSubjectRefno;
    if (!info || record.source !== 'mbd' || !subject || !('lines' in record.layout)) continue;
    const value = [record.layout.formattedLabel, ...(record.layout.labelBlock?.rows ?? [])].join('\n').trim();
    if (!value || !titles[info.kind]) continue;
    rows.push({ record, subject, face: info.face, axis: info.axis,
      room: info.roomPoint ? rooms.get(info.roomPoint) : undefined, type: info.type, component: info.component ?? '',
      name: record.mbdFunction || titles[info.kind]!, value });
  }
  const polar = new Set(rows.filter(row => row.axis === '极角').map(row =>
    [row.subject, row.component, row.face].join(':')));
  for (const row of rows) {
    if (row.axis === 'Y' && polar.has([row.subject, row.component, row.face].join(':'))) row.axis = '高度';
  }
  return rows;
}

export function filterRows(rows: readonly InspectionRow[], subject: string, group: string, search: string, face = '') {
  const word = search.trim().toLowerCase();
  const refno = word.replace(/^=/, '').replace('/', '_');
  return rows.filter(r => r.subject === subject && (!face || r.face === face) && (!group || group === r.name) &&
    (!word || r.value.toLowerCase().includes(word) || r.name.includes(word) || r.room?.toLowerCase().includes(word)
      || (!!refno && r.record.mbdInspection!.nodes.some(s => s.replace('/', '_').toLowerCase().includes(refno)))));
}

export function segmentsOf(rows: readonly InspectionRow[], row?: InspectionRow) {
  if (!row?.record.chainId) return [];
  const result = rows.filter(r => r.subject === row.subject && r.record.chainId === row.record.chainId
    && r.record.mbdInspection?.kind === 'linear_dim');
  const seq = result.map(r => r.record.chainSeq);
  if (!seq.includes(undefined) && new Set(seq).size === seq.length) {
    result.sort((a, b) => a.record.chainSeq! - b.record.chainSeq!);
  }
  return result;
}

export function relatedReadings(rows: readonly InspectionRow[], row: InspectionRow) {
  const tag = row.record.mbdInspection;
  if (!tag) return [];
  return rows.filter(other => {
    if (other.subject !== row.subject || other.record.id === row.record.id) return false;
    const next = other.record.mbdInspection;
    if (tag.roomPoint) return next?.roomPoint === tag.roomPoint && next.kind === 'label';
    if (tag.coordinateGroup) return next?.coordinateGroup === tag.coordinateGroup;
    return tag.type === 'civil' && !!tag.face && !!tag.component && tag.component === next?.component
      && next.face === tag.face && !!next.axis;
  });
}
