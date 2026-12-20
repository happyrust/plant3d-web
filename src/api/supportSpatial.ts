import { genModelV1Fetch } from '@/api/genModelV1Api';

export const operations = [
  { key: 'support-position', label: '支架定位' },
  { key: 'support-panel', label: '对应埋板' },
  { key: 'support-panel-offset', label: '埋板偏移' },
  { key: 'pcla-component', label: '管夹管件' },
  { key: 'support-span', label: '托盘跨度' },
] as const;
export type Operation = (typeof operations)[number]['key'];
export type Point = [number, number, number];
export type Query = {
  refno: string;
  suppo_type?: 'S1' | 'S2';
  radius?: number;
  tolerance?: number;
  target_nouns?: string;
};
export type Evidence = { confidence: 'confirmed' | 'review'; reason_codes: string[]; basis: string };
type Endpoint = { refno: string; noun: string; direction: Point; distance_mm: number; hit_point: Point } & Evidence;
export type Location = {
  anchor_point: Point;
  anchor_refno: string;
  anchor_kind: string;
  suppo_type: 'S1' | 'S2';
  distances: Record<'x' | 'y' | 'z', Endpoint | null> | null;
};
export type Panel = {
  panel_refno: string;
  section_refno: string;
  name: string | null;
  panel_center: Point;
  contact_point?: Point;
  identification: string;
  contact_distance_mm: number;
  intersects: boolean;
};
export type Offset = Panel & { vector: Point; anchor_point: Point; anchor_refno: string; anchor_kind: string };
export type Clamp = {
  component_refno: string | null;
  bran_refno: string;
  segment_refno: string;
  clamp_point: Point;
  axis_point: Point;
  distance_mm: number;
  implicit: boolean;
  fit?: {
    opening_mm: number;
    outside_diameter_mm: number;
    axial_overlap: boolean;
    diameter_match: boolean;
    segment_start: Point;
    segment_end: Point;
  };
};
export type Side = Evidence & {
  point: Point;
  support_refno: string;
  distance_mm: number;
  match_method: string;
  gap_mm?: number;
};
export type Span = {
  bran_refno: string;
  support_point: Point;
  match_method: string;
  left: Side | null;
  right: Side | null;
  gap_mm?: number;
};
export type Feature = Evidence & (Location | Panel | Offset | Clamp | Span);
export type ReviewResponse = {
  unit: 'mm';
  result_mode: 'review';
  source_refno: string;
  source: { name: string | null; noun: string };
  source_version: { dbnum: number; sesno: number; databases: { dbnum: number; sesno: number; db_type: string }[] };
  applied: { suppo_type?: string; radius?: number; tolerance?: number; target_nouns?: string[] };
  results: Feature[];
  candidates: Feature[];
  partial: boolean;
  warnings: string[];
};
export function refKey(v: string) {
  return v.trim().replace(/^=/, '').replace('/', '_');
}
export function refText(v: string | null | undefined) {
  return v?.replace(/_/g, '/') || '—';
}
export function validRef(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    /^\d+[_/]\d+$/.test(v) &&
    Number(v.split(/[_/]/)[0]) > 0 &&
    v.split(/[_/]/).every((n) => Number(n) <= 4294967295)
  );
}
export function queryFor(
  key: Operation,
  refno: string,
  kind: 'S1' | 'S2',
  radius: string,
  tolerance: string,
  types: string,
): Query {
  const ref = refKey(refno);
  if (!validRef(ref)) throw Error('请输入有效参考号，例如 24383/86525');
  if (key === 'support-position' && kind === 'S1') return { refno: ref, suppo_type: kind };
  const position = key === 'support-position';
  const raw = position ? radius : tolerance;
  const n = Number(raw);
  if (!raw.trim() || !Number.isFinite(n) || n < 0 || n > 100000 || (position && n === 0)) {
    throw Error(position ? '半径应大于 0 且不超过 100000 mm' : '容差应为 0 至 100000 mm');
  }
  if (!position) return { refno: ref, tolerance: n };
  const targets = types
    .trim()
    .toUpperCase()
    .replace(/，/g, ',')
    .split(',')
    .map((t) => t.trim());
  if (types.trim() && targets.some((t) => !/^[A-Z0-9_]+$/.test(t)))
    throw Error('附加类型请用逗号分隔，例如 BOX,CYLI');
  return {
    refno: ref,
    suppo_type: kind,
    radius: n,
    ...(types.trim() ? { target_nouns: [...new Set(targets)].join(',') } : {}),
  };
}
function requireValue(ok: unknown): asserts ok {
  if (!ok) throw Error('支架计算返回数据不完整，请检查服务版本后重算');
}
function evidence(v: Evidence) {
  requireValue(
    v &&
      ['confirmed', 'review'].includes(v.confidence) &&
      Array.isArray(v.reason_codes) &&
      v.reason_codes.every((s) => typeof s === 'string') &&
      typeof v.basis === 'string' &&
      (v.confidence === 'confirmed') === (v.reason_codes.length === 0),
  );
}
function vec(v: unknown): v is Point {
  return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
}
function distance(p: Point, q: Point, d: number) {
  requireValue(
    vec(p) &&
      vec(q) &&
      Number.isFinite(d) &&
      d >= 0 &&
      Math.abs(Math.hypot(...p.map((n, i) => n - q[i]!)) - d) <= 0.1,
  );
}
function validateFeature(r: Feature, op: Operation, q: Query) {
  evidence(r);
  switch (op) {
    case 'support-position': {
      requireValue(
        'suppo_type' in r && r.suppo_type === q.suppo_type && vec(r.anchor_point) && validRef(r.anchor_refno),
      );
      if (r.suppo_type === 'S1') {
        requireValue(r.distances === null);
        break;
      }
      requireValue(r.distances);
      for (const [i, key] of (['x', 'y', 'z'] as const).entries()) {
        const hit = r.distances[key];
        if (hit === null) continue;
        evidence(hit);
        requireValue(
          validRef(hit.refno) &&
            vec(hit.direction) &&
            Math.abs(hit.direction[i]!) === 1 &&
            hit.direction.every((x, j) => j === i || x === 0) &&
            hit.distance_mm <= q.radius! + 0.001,
        );
        distance(r.anchor_point, hit.hit_point, hit.distance_mm);
        requireValue(
          hit.hit_point.every(
            (c, j) => Math.abs(c - r.anchor_point[j]! - hit.direction[j]! * hit.distance_mm) < 0.1,
          ),
        );
      }
      break;
    }
    case 'support-panel':
    case 'support-panel-offset':
      requireValue(
        'panel_refno' in r &&
          validRef(r.panel_refno) &&
          validRef(r.section_refno) &&
          vec(r.panel_center) &&
          Number.isFinite(r.contact_distance_mm) &&
          r.contact_distance_mm >= 0 &&
          typeof r.intersects === 'boolean' &&
          (r.contact_point == null || vec(r.contact_point)),
      );
      if (r.confidence === 'confirmed') requireValue(r.intersects || r.contact_distance_mm <= 0.00001);
      if (op === 'support-panel-offset') {
        requireValue('vector' in r && vec(r.vector) && vec(r.anchor_point) && validRef(r.anchor_refno));
        requireValue(r.vector.every((v, i) => Math.abs(r.panel_center[i]! - r.anchor_point[i]! - v) < 0.1));
      }
      break;
    case 'pcla-component':
      requireValue(
        'segment_refno' in r &&
          validRef(r.bran_refno) &&
          typeof r.segment_refno === 'string' &&
          (r.component_refno === null || validRef(r.component_refno)),
      );
      distance(r.clamp_point, r.axis_point, r.distance_mm);
      if (r.fit)
        requireValue(
          vec(r.fit.segment_start) &&
            vec(r.fit.segment_end) &&
            Number.isFinite(r.fit.opening_mm) &&
            Number.isFinite(r.fit.outside_diameter_mm),
        );
      if (r.confidence === 'confirmed') requireValue(r.fit?.diameter_match && r.fit.axial_overlap);
      break;
    case 'support-span':
      requireValue('support_point' in r && vec(r.support_point) && validRef(r.bran_refno));
      for (const side of [r.left, r.right]) {
        if (side === null) continue;
        evidence(side);
        requireValue(validRef(side.support_refno));
        distance(r.support_point, side.point, side.distance_mm);
        if (r.confidence === 'confirmed') requireValue(side.confidence === 'confirmed');
      }
      break;
  }
}
export function checkResponse(data: ReviewResponse, op: Operation, q: Query): ReviewResponse {
  if (data?.result_mode !== 'review') throw Error('当前服务未提供复核模式，请升级 gen-model 后重新查询');
  requireValue(
    data.unit === 'mm' &&
      validRef(data.source_refno) &&
      refKey(data.source_refno) === q.refno &&
      data.source?.noun &&
      data.applied &&
      typeof data.partial === 'boolean' &&
      Array.isArray(data.warnings) &&
      data.warnings.every((v) => typeof v === 'string'),
  );
  const v = data.source_version;
  requireValue(
    Array.isArray(v?.databases) &&
      v.databases.some((d) => d.dbnum === v.dbnum && d.sesno === v.sesno) &&
      v.databases.every((d) => Number.isInteger(d.dbnum) && Number.isInteger(d.sesno)),
  );
  for (const k of ['radius', 'suppo_type', 'tolerance'] as const) requireValue(q[k] === data.applied[k]);
  requireValue((q.target_nouns || '') === (data.applied.target_nouns || []).join(','));
  for (const list of ['results', 'candidates'] as const) {
    requireValue(Array.isArray(data[list]));
    for (const r of data[list]) {
      validateFeature(r, op, q);
      requireValue(r.confidence === (list === 'results' ? 'confirmed' : 'review'));
    }
  }
  return data;
}
export async function querySupport(op: Operation, q: Query, signal: AbortSignal) {
  const data = await genModelV1Fetch<ReviewResponse>('/api/v1/spatial/' + op, {
    query: { ...q, result_mode: 'review' },
    cache: 'no-store',
    signal,
  });
  return checkResponse(data, op, q);
}
