import { Vector3 } from 'three';

import type { SegmentInsulation, SpatialCenterlineResponse, SpatialCenterlineSegment, SpatialPosition } from '@/api/genModelV1Api';
import type { ExternalDimensionRecord } from '@/dimension';

import { toRefnoKey } from '@/utils/refnoKey';

export type Thickness = Readonly<{ mm: number; source: string }>;
export type Mode = 'bare' | 'auto' | 'manual' | 'mesh' | 'coating';
export type Position = [number, number, number];
export type InsulatedReading = Readonly<{
  id: string;
  label: string;
  source: string;
  target: string;
  from: Position;
  to: Position;
  bareMm: number | null;
  gapMm: number;
  basis: '直管名义间隔' | '连排截面' | '结构名义间隔' | '管端下界' | '指定实体净距' | '管件外扩下界' | '孔壁名义间隔' | '共孔管间下界' | '套管余量下界' | '整件网格净距' | '外伸复核外扩下界';
  trial: boolean;
  evidence: string;
  modelRefs?: readonly string[];
  mesh?: { source:string; target:string; sourceSession:number; targetSession:number };
}>;

export type Input = { mode: 'bare' | 'auto' } | { mode: 'manual'; mm: number };
export type LineVersion = NonNullable<SpatialCenterlineResponse['source_version']>;
export type Tube = {
  segment: SpatialCenterlineSegment;
  start: Vector3;
  end: Vector3;
  radius: number;
  insulation: Thickness;
};
export type Run = { branch: string; tubes: Tube[]; skipped: number; version: LineVersion };

export function manualThickness(text: string): number | undefined {
  if (!/^\d+(?:\.\d{1,3})?$/.test(text.trim())) return;
  const mm = Number(text);
  if (mm <= 1000) return mm;
}

export function readThickness(value?: SegmentInsulation | null): Thickness | undefined {
  if (!value || typeof value.source !== 'string' || !value.source.trim()) return;
  const mm = value.thickness_mm;
  if (value.kind === 'bare') return mm === 0 ? { mm: 0, source: value.source } : undefined;
  if (value.kind !== 'catalogue' && value.kind !== 'attribute') return;
  if (typeof mm === 'number' && Number.isFinite(mm) && mm > 0 && mm <= 1000) return { mm, source: value.source };
}

export function catalogueInsulation(value: SegmentInsulation | null | undefined, version?: LineVersion | null) {
  if (!version || (value?.kind === 'catalogue' && !version.databases.some(d => d.db_type === 'CATA'))) return;
  return readThickness(value);
}

const vector = (p: SpatialPosition) => new Vector3(p.x, p.y, p.z);
export const metres = (p: Vector3): Position => p.clone().multiplyScalar(0.001).toArray();

export function sameSessions(a: LineVersion, b: LineVersion): boolean {
  const db = new Map(a.databases.map(row => [row.dbnum, row]));
  return b.databases.every(row => {
    const found = db.get(row.dbnum);
    return !found || found.sesno === row.sesno && found.db_type === row.db_type;
  });
}

export function verifiedRun(line: SpatialCenterlineResponse, branch: string, input: Input): Run {
  const v = line.source_version;
  if (!v || toRefnoKey(line.refno) !== branch || v.dbnum !== line.dbnum || !Number.isSafeInteger(v.dbnum)
    || !Number.isSafeInteger(v.sesno) || v.sesno < 0 || !Array.isArray(v.databases)
    || !v.databases.every(d => d && Number.isSafeInteger(d.dbnum) && d.dbnum > 0 && Number.isSafeInteger(d.sesno)
      && d.sesno >= 0 && typeof d.db_type === 'string' && d.db_type.trim())
    || !v.databases.some(d => d.dbnum === v.dbnum && d.sesno === v.sesno && d.db_type === 'DESI')
    || new Set(v.databases.map(d => d.dbnum)).size !== v.databases.length
    || !Array.isArray(line.segments) || line.segment_count !== line.segments.length) {
    throw new Error('支管 ' + branch + ' 的管轴、归属或版本不完整，请刷新。');
  }
  if (input.mode === 'manual' && (!Number.isFinite(input.mm) || input.mm < 0 || input.mm > 1000)) {
    throw new Error('保温厚度需在 0 至 1000 mm 范围内。');
  }
  const tubes: Tube[] = [];
  let skipped = 0;
  const seen = new Set<number>();
  for (const s of line.segments) {
    if (!s.implicit && s.noun !== 'TUBI') continue;
    if (s.implicit !== true || s.noun !== 'TUBI' || !s.refno?.includes('~')
      || !Number.isSafeInteger(s.order) || s.order < 0 || seen.has(s.order)) throw new Error('直管段身份无法核实。');
    seen.add(s.order);
    const ins = input.mode === 'manual' ? { mm: input.mm, source: '手填试算' }
      : input.mode === 'bare' ? { mm: 0, source: '按裸管' } : catalogueInsulation(s.insulation, v);
    const od = s.outside_diameter_mm;
    if (!ins || !od || !Number.isFinite(od) || od <= 0 || s.diameter_evidence?.source !== 'catalogue'
      || od !== s.diameter_evidence.catalogue_od_mm || !s.start || !s.end
      || ![s.start.x, s.start.y, s.start.z, s.end.x, s.end.y, s.end.z, s.length_mm].every(Number.isFinite)
      || s.length_mm <= 0 || vector(s.start).distanceToSquared(vector(s.end)) <= 1e-12
      || Math.abs(vector(s.start).distanceTo(vector(s.end)) - s.length_mm) > 0.5) {
      skipped++;
      continue;
    }
    tubes.push({ segment: s, start: vector(s.start), end: vector(s.end), radius: od / 2, insulation: ins });
  }
  return { branch, version: v, tubes, skipped };
}

export function segmentPoints(a: Vector3, b: Vector3, c: Vector3, d: Vector3) {
  const u = b.clone().sub(a), v = d.clone().sub(c), w = a.clone().sub(c);
  const uu = u.lengthSq(), vv = v.lengthSq(), uv = u.dot(v), uw = u.dot(w), vw = v.dot(w);
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  if (uu === 0) return { x: a.clone(), y: c.clone().addScaledVector(v, vv ? clamp(vw / vv) : 0), end: true };
  const det = u.clone().cross(v).lengthSq();
  let t = det > 1e-20 * uu * vv ? clamp((uv * vw - vv * uw) / det)
    : clamp((Math.max(0, Math.min(-uw, uv - uw)) + Math.min(uu, Math.max(-uw, uv - uw))) / (2 * uu));
  const s = vv > 0 ? clamp((uv * t + vw) / vv) : 0;
  t = clamp((uv * s - uw) / uu);
  return {
    x: a.clone().addScaledVector(u, t), y: c.clone().addScaledVector(v, s),
    end: Math.min(t, s, 1 - t, 1 - s) <= 1e-9,
  };
}

export function evidence(run: Run, tube: Tube) {
  const v = run.version;
  return run.branch + ' · ' + tube.segment.refno + ' · ' + v.dbnum + '@' + v.sesno
    + ' · 外径 ' + tube.radius * 2 + ' mm · 保温 ' + tube.insulation.mm + ' mm（' + tube.insulation.source + '）';
}

export function pairReading(a: Run, b: Run, trial: boolean, section?: {
  left: Tube; right: Tube; x: Vector3; y: Vector3; key: string;
}): InsulatedReading | undefined {
  if (!sameSessions(a.version, b.version)) throw new Error('两侧保温读取版本不一致，请刷新。');
  let best: InsulatedReading | undefined;
  for (const ta of section ? [section.left] : a.tubes) {
    for (const tb of section ? [section.right] : b.tubes) {
      const { x, y, end } = section ? { ...section, end: false } : segmentPoints(ta.start, ta.end, tb.start, tb.end);
      const bareMm = x.distanceTo(y) - ta.radius - tb.radius;
      const gapMm = bareMm - ta.insulation.mm - tb.insulation.mm;
      if (best && gapMm >= best.gapMm) continue;
      const dir = y.clone().sub(x).normalize();
      best = {
        id: [a.branch, b.branch, ta.segment.order, tb.segment.order, section?.key ?? 'segments'].join(':'),
        modelRefs: [ta.segment.refno, tb.segment.refno],
        source: a.branch, target: b.branch, label: a.branch + ' ↔ ' + b.branch, trial,
        from: metres(x.clone().addScaledVector(dir, ta.radius + ta.insulation.mm)),
        to: metres(y.clone().addScaledVector(dir, -tb.radius - tb.insulation.mm)),
        basis: section ? '连排截面' : end ? '管端下界' : '直管名义间隔',
        gapMm, bareMm, evidence: [evidence(a, ta), evidence(b, tb)].join('；'),
      };
    }
  }
  return best;
}

export function displayReading(row: InsulatedReading, mm: number) {
  return row.basis.endsWith('下界') ? Math.floor(mm * 100) / 100 : mm;
}

export function readingText(row: InsulatedReading) {
  const value = displayReading(row, row.gapMm);
  return (row.trial ? '试算 · ' : '') + row.basis + ' ' + value.toFixed(2) + ' mm' + (value < 0.01 ? ' · 需复核' : '');
}

export function readingDimension(row: InsulatedReading, source: ExternalDimensionRecord['source']): ExternalDimensionRecord {
  const label = readingText(row);
  const target: Position = [(row.from[0] + row.to[0]) / 2, (row.from[1] + row.to[1]) / 2, (row.from[2] + row.to[2]) / 2];
  return {
    id: row.id, source, modelRefs: [row.source, row.target, ...(row.modelRefs ?? []), ...(row.mesh ? [row.mesh.source, row.mesh.target] : [])], sourceLabel: row.label + ' · ' + label, role: 'external-reference', category: 'annotation',
    layout: {
      id: row.id, role: 'external-reference', labelPinned: false, formattedLabel: label, labelAnchor: target,
      lines: row.gapMm > 0 && row.from.some((v, i) => v !== row.to[i]) ? [{ from: row.from, to: row.to, part: 'dimension' }] : [], arrowLines: [],
      tag: { target, style: 'card', dot: true, lines: [{ text: label }, { text: row.label }] },
    },
  };
}
