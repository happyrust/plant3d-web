import { cross3 as cross, dot3, sub3 as minus, tryNormalize3 } from '../kernel/vec';

import type { MbdPrimitive, MbdV2AnnotationType, MbdV2Vec3 } from './mbdV2Contract';
import type { ExternalDimensionRecord } from './normalizeExternalDimensions';

export type InspectionPlane = Readonly<{
  center: MbdV2Vec3;
  normal: MbdV2Vec3;
  radiusM: number;
}>;

export type MbdInspection = Readonly<{
  type: MbdV2AnnotationType;
  kind: MbdPrimitive['kind'];
  component?: string;
  face?: string;
  axis?: 'X' | 'Y' | '极角';
  roomPoint?: string;
  coordinateGroup?: string;
  nodes: readonly string[];
  points?: readonly [MbdV2Vec3, MbdV2Vec3];
  plane?: InspectionPlane;
}>;

type Point = MbdV2Vec3;

function unit(a: Point): Point | undefined {
  return tryNormalize3(a) ?? undefined;
}

function planeForLine(start: Point, end: Point, label: Point, up?: Point,
  points?: readonly [Point, Point]): InspectionPlane | undefined {
  const axis = unit(minus(end, start));
  if (!axis) return;
  const normal = (up && unit(cross(axis, up))) ?? (points &&
    (unit(cross(axis, minus(start, points[0]))) ?? unit(cross(axis, minus(end, points[1])))));
  if (!normal) return;
  const center: Point = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2, (start[2] + end[2]) / 2];
  const radiusM = Math.max(...[start, end, label, ...(points ?? [])].map(p => Math.hypot(...minus(p, center))));
  return Number.isFinite(radiusM) && radiusM > 0 ? { center, normal, radiusM } : undefined;
}

/** 点只取延长线的源端。标注线本身会外移，不能拿它的两端当测点。 */
export function inspectMbdPrimitive(
  type: MbdV2AnnotationType,
  p: MbdPrimitive,
  point: (v: Point) => Point,
): MbdInspection {
  const face = type === 'civil' ? /:member:[^:]+:(xdis|ydis|dim|mark|no):([A-Z]|F\d+)(?::|$)/.exec(p.id) : null;
  const room = type === 'arch' ? /^(.+:room:\d+:\d+)(?::el:(?:up|down)(?::(?:letter|circle))?)?$/.exec(p.id) : null;
  const mount = type === 'em9_inst_supp' ? /^(.+:support:coord:\d+(?::floor)?):(?:name|xyz)$/.exec(p.id) : null;
  const base: MbdInspection = {
    ...(face ? { face: face[2] } : {}),
    ...(face?.[1] === 'xdis' && p.kind === 'label' ? { axis: p.text.endsWith('°') ? '极角' : 'X' } : {}),
    ...(face?.[1] === 'ydis' && p.kind === 'label' ? { axis: 'Y' } : {}),
    ...(room ? { roomPoint: room[1] } : {}),
    ...(mount ? { coordinateGroup: mount[1] } : {}),
    type, kind: p.kind, component: p.object_refno,
    nodes: [...new Set([...(p.node_refnos ?? []), ...(p.object_refno ? [p.object_refno] : [])])],
  };
  if ((p.kind === 'label' || p.kind === 'aid_text') && p.text_dir && p.text_up) {
    const zero = point([0, 0, 0]);
    const normal = unit(cross(minus(point(p.text_dir), zero), minus(point(p.text_up), zero)));
    if (!normal) return base;
    const height = p.text_height_mm ? p.text_height_mm / 1000 : 0;
    const radiusM = Math.max(0.05, height * Math.max(4, ...p.text.split('\n').map(line => line.length)));
    return { ...base, plane: { center: point(p.position), normal, radiusM } };
  }
  if (p.kind !== 'linear_dim') return base;
  const [first, second] = p.extension_lines ?? [];
  const points = first && second ? [point(first.from), point(second.from)] as const : undefined;
  const up = p.text_up ? unit(minus(point(p.text_up), point([0, 0, 0]))) : undefined;
  return { ...base, points, plane: planeForLine(point(p.start), point(p.end), point(p.label_anchor), up, points) };
}

export function formatMeasurementPoint(p: Point): string {
  return p.map(n => String(Number((n * 1000).toFixed(2)))).join(' / ');
}

/** 正视包含全链。半径覆盖每一段及其外伸文字、延长线，不按选中的短段单独取景。 */
export function inspectionPlaneForChain(selected: InspectionPlane,
  chain: readonly InspectionPlane[]): InspectionPlane {
  if (chain.length < 2) return selected;
  const planes = chain.filter(p => Math.abs(dot3(selected.normal, p.normal)) >= 0.99999);
  if (planes.length < 2) return selected;
  const centers = planes.map(p => p.center);
  const middle = (i: 0 | 1 | 2) => {
    let lo = Infinity; let hi = -Infinity;
    for (const center of centers) {
      lo = Math.min(lo, center[i]);
      hi = Math.max(hi, center[i]);
    }
    return (lo + hi) / 2;
  };
  const center: Point = [middle(0), middle(1), middle(2)];
  let radiusM = 0;
  for (const plane of planes) {
    radiusM = Math.max(radiusM, plane.radiusM + Math.hypot(...minus(plane.center, center)));
  }
  return { center, radiusM, normal: selected.normal };
}

/** 屏幕字高设有下限，近似重合的支架附加长度随主读数一起呈现，原包仍分开。 */
export function inspectionLayouts(records: readonly ExternalDimensionRecord[]): readonly ExternalDimensionRecord[] {
  const byId = new Map(records.map(r => [r.id, r]));
  const related = new Map<string, string>();
  for (const r of records) {
    if (r.source !== 'mbd' || !r.mbdInspection?.type.endsWith('_supp') ||
        r.mbdFunction !== '调整焊附加长度' || !r.id.endsWith(':plus') || !('lines' in r.layout)) continue;
    const parent = byId.get(r.id.slice(0, -5));
    if (!parent || parent.source !== 'mbd' || parent.mbdSubjectRefno !== r.mbdSubjectRefno ||
        parent.mbdInspection?.kind !== 'linear_dim' || !('lines' in parent.layout)) continue;
    if (!/^\s*\+\s*\d+(?:\.\d+)?\s*$/.test(r.layout.formattedLabel)) continue;
    related.set(parent.id, r.id);
  }
  if (!related.size) return records;
  const consumed = new Set(related.values());
  return records.flatMap<ExternalDimensionRecord>(r => {
    if (consumed.has(r.id)) return [];
    const id = related.get(r.id);
    const extra = id && byId.get(id);
    if (!extra || !('lines' in r.layout) || !('lines' in extra.layout)) return [r];
    const formattedLabel = r.layout.formattedLabel + '  ' + extra.layout.formattedLabel.trim();
    return [{ ...r, layout: { ...r.layout, formattedLabel } }];
  });
}
