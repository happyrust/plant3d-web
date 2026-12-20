import type { QueryScope } from './routeSettings';
import type { ExternalDimensionRecord } from '@/dimension';

import { genModelV1Fetch, genModelV1Health } from '@/api/genModelV1Api';

export const categories = { wall: '墙', column: '柱', beam: '梁', above: '上方楼板', below: '下方楼板', unclassified: '类别待核实' };
export type Kind = keyof typeof categories;
type Point = [number, number, number];
export type Reading = {
  classification_basis?: { site: string | null; zone: string | null; source: string; axis_from_vertical_deg: number | null };
  pending_reason?: string | null;
  kind: Kind; target: string; noun: string; spec: number; pending: boolean;
  distance_mm: number; from: Point; to: Point; intersects: boolean; witness: string;
};
export type Reference = Pick<Reading, 'kind' | 'spec' | 'pending' | 'target'>;
export type Segment = {
  references?: Reference[];
  key: string; order: number; noun: string; start: Point; end: Point;
  warnings: string[]; readings: Reading[]; excluded: number;
};
export type Page = {
  scope?: QueryScope; model_snapshot?: string;
  skipped_members?: string[];
  coverage?: { complete: boolean; measured_segments: number; unavailable_segments: number; clipped: boolean };
  unit: 'mm'; phase: 'preview' | 'exact'; branch: string; snapshot: string;
  offset: number; next: number | null; total: number; truncated: boolean;
  segments: Segment[]; warnings: string[];
};
export type Report = { version?: string; skipped?: string[]; branch: string; segments: Segment[]; done: number; warnings: string[]; truncated: boolean };
export type Row = { index: number; id: string; reading: Reading; exact: boolean };
const point = (p: number[]) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
const validId = (s: string) => /^\d+[_/]\d+$/.test(s);
const key = (s: string) => s.replace('/', '_');
export async function supportsBranchStructure(signal: AbortSignal) {
  const h = await genModelV1Health({ signal });
  return h.capabilities?.branch_structure_clearance === true;
}
export function checkPage(p: Page, offset: number, preview?: Page) {
  const end = offset + p.segments.length;
  if (p.unit !== 'mm' || !validId(p.branch) || !p.snapshot || !Number.isSafeInteger(p.total)
      || p.total < 1 || !p.segments.length || p.offset !== offset || end > p.total
      || typeof p.truncated !== 'boolean' || !Array.isArray(p.warnings)
      || (preview ? p.phase !== 'exact' || p.snapshot !== preview.snapshot || p.branch !== preview.branch
        || p.total !== preview.total || p.next !== (end < p.total ? end : null)
        : p.phase !== 'preview' || p.total !== end || p.next !== 0)) throw Error('管段版本或进度不一致，请重算');
  const keys = new Set<string>();
  for (const [i, s] of p.segments.entries()) {
    const prev = preview?.segments[i + offset];
    if (!s.key || keys.has(s.key) || !point(s.start) || !point(s.end) || !Array.isArray(s.warnings)
        || (prev && (s.key !== prev.key || s.order !== prev.order))) throw Error('管段身份不一致');
    keys.add(s.key);
    if (s.references && (!Array.isArray(s.references) || s.references.some(r => !validId(r.target)
      || !Object.prototype.hasOwnProperty.call(categories, r.kind) || ![0, 5, 6].includes(r.spec)
      || r.pending !== (r.spec === 0 || r.kind === 'unclassified')))) throw Error('沿线参照模型数据无效');
    for (const r of s.readings) {
      if (typeof r.intersects !== 'boolean' || !Object.prototype.hasOwnProperty.call(categories, r.kind) || !validId(r.target) || !point(r.from) || !point(r.to)
          || !Number.isFinite(r.distance_mm) || r.distance_mm < 0 || typeof r.pending !== 'boolean'
          || ![0, 5, 6].includes(r.spec) || r.pending !== (r.spec === 0 || r.kind === 'unclassified')
          || (r.intersects && r.distance_mm !== 0) || (preview
        ? !['vertical-projection', 'closest-points', 'aabb-overlap-center'].includes(r.witness)
        : r.witness !== 'bounds')) {
        throw Error('沿线净距数据无效');
      }
    }
  }
}
export async function calculate(source: string, radius: number, angle: number, signal: AbortSignal, publish: (v: Report) => void, scope?: QueryScope) {
  if (!validId(source) || !(radius > 0 && radius <= 100000) || !(angle >= 0 && angle <= 45)) {
    throw Error('请填写有效编号、0 至 100000 mm 的正半径和 0 至 45 度的容差');
  }
  const read = (offset: number, preview?: Page) => genModelV1Fetch<Page>('/api/v1/spatial/branch-structure-clearance', {
    method: 'POST', signal, timeoutMs: 90000, body: {
      source_refno: preview?.branch ?? source, radius_mm: radius, angle_deg: angle,
      ...scope,
      phase: preview ? 'exact' : 'preview', offset, snapshot: preview?.snapshot,
    },
  });
  const verify = (p: Page) => {
    if (!scope) return;
    if (!p.scope && scope.measure_kinds.length === 6 && scope.disciplines.length === 3) return;
    if (!p.scope || p.scope.measure_kinds.join() !== scope.measure_kinds.join()
      || p.scope.disciplines.join() !== scope.disciplines.join()) {
      throw Error('模型服务未应用专业或测量范围，请升级服务后重算');
    }
  };
  const first = await read(0);
  signal.throwIfAborted();
  checkPage(first, 0);
  verify(first);
  let report: Report = { version: first.model_snapshot ?? first.snapshot, branch: key(first.branch), done: 0, segments: first.segments, skipped: first.skipped_members, warnings: first.warnings, truncated: first.truncated };
  publish(report);
  let next = first.next;
  while (next !== null) {
    signal.throwIfAborted();
    const page = await read(next, first);
    signal.throwIfAborted();
    checkPage(page, next, first);
    verify(page);
    const segments = report.segments.slice();
    segments.splice(next, page.segments.length, ...page.segments);
    report = { ...report, done: next + page.segments.length, segments, truncated: report.truncated || page.truncated,
      warnings: [...new Set([...report.warnings, ...page.warnings])] };
    publish(report);
    next = page.next;
  }
}
export function displayRows(report: Report, kinds: Kind[], merge: boolean) {
  const out: Row[] = [];
  const last = new Map<string, { i: number; position: number }>();
  for (const [i, s] of report.segments.entries()) {
    for (const reading of s.readings) {
      if (!kinds.includes(reading.kind)) continue;
      const exact = i < report.done && !report.truncated && s.warnings.length === 0;
      const group = [reading.kind, key(reading.target), reading.pending, exact, reading.intersects].join(':');
      const row = { index: i, reading, exact, id: ['branch-structure', report.branch, s.key, reading.kind, key(reading.target)].join(':') };
      const existing = last.get(group);
      if (merge && existing && existing.i + 1 === i && !reading.intersects) {
        existing.i = i;
        if (reading.distance_mm < out[existing.position]!.reading.distance_mm) out[existing.position] = row;
      } else {
        last.set(group, { i, position: out.length });
        out.push(row);
      }
    }
  }
  return out;
}
export function label({ reading: r, exact }: Row) {
  const prefix = exact ? '' : r.witness === 'bounds' ? '≈' : '覆盖不全 ';
  const distance = r.intersects ? '相交' : prefix + r.distance_mm.toFixed(2) + ' mm';
  return [r.pending && r.kind !== 'unclassified' ? '待核实' : '', categories[r.kind], distance].filter(Boolean).join(' ');
}
const metres = (p: Point): Point => [p[0] / 1000, p[1] / 1000, p[2] / 1000];
export function dimension(row: Row): ExternalDimensionRecord {
  const { id, reading: r, exact } = row;
  const text = label(row);
  const role = r.intersects ? 'invalid' : !exact || r.pending ? 'approximate' : 'external';
  const common = { id, source: 'branch-structure' as const, sourceLabel: text + ' ' + r.target };
  const a = metres(r.from);
  const b = metres(r.to);
  if (r.intersects || r.distance_mm === 0) {
    return { ...common, role, category: 'annotation', layout: {
      id, role, textHalo: true, labelPinned: true, labelPresentation: 'above', formattedLabel: text,
      labelAnchor: a, lines: [], arrowLines: [], markers: [{ at: a, shape: 'cross' }],
    } };
  }
  return { ...common, role, layout: {
    id, kind: 'linear', role, textHalo: true, labelPinned: false, authoritativeText: text, a, b,
    placement: { side: row.index % 2 ? -1 : 1, offsetM: 0.25 + (row.index % 4) * 0.15, labelT: 0.5 },
  } };
}

export function detail(r: Reading): string {
  const b = r.classification_basis;
  const angle = b?.axis_from_vertical_deg;
  return [r.noun, r.spec === 5 ? '土建' : r.spec === 6 ? '结构' : '专业未知', b?.site && 'SITE ' + b.site,
    b?.zone && 'ZONE ' + b.zone, b?.source, typeof angle === 'number' && '距竖直 ' + angle.toFixed(2) + '°',
    r.pending_reason, r.witness === 'aabb-overlap-center' && '重叠盒中心仅供定位'].filter(Boolean).join(' · ');
}
export function priorities(rows: Row[], focus: string | null) {
  const mins = new Map<Kind, number>();
  for (const {reading:r,exact} of rows) if (exact && !r.pending) mins.set(r.kind,Math.min(mins.get(r.kind) ?? Infinity,r.distance_mm));
  return new Map(rows.map(row => {
    const r = row.reading;
    const rank = row.id === focus ? 0 : r.intersects || (!row.exact && r.witness !== 'bounds') ? 1
      : !row.exact ? 5 : r.pending ? 4 : mins.get(r.kind) === r.distance_mm ? 2 : 3;
    return [row.id,{rank,distance:r.distance_mm}] as const;
  }));
}
