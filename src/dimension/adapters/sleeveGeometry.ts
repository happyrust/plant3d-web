import { Ray, Vector3, type Triangle } from 'three';

import { closedMesh, type wallFacePair } from './wallFaces';

import type { Vec3 } from '../kernel/types';
import type { ElementAttributesResponse } from '@/api/genModelV1Api';
import type { ParsedMeshGeometry } from '@/utils/parseMeshGeometry';

import { toRefnoKey } from '@/utils/refnoKey';

type StraightWall = NonNullable<ReturnType<typeof wallFacePair>>;
type SleeveSize = { sleeveOd: number; sleeveId: number; wallThickness: number; length: number };
type Envelope = { sleeveId: number; pipeOd: number; eccentricity: number; cosine: number };
const tolerance = 0.05; // mm，允许设计坐标与浮点网格的舍入差
const close = (a: number, b: number) => Math.abs(a - b) <= tolerance;
const vertices = (t: Triangle) => [t.a, t.b, t.c];

export function sleeveSize(data: ElementAttributesResponse, fit: string, wall: string, db: number, session: number): SleeveSize | undefined {
  if (data.source !== 'e3d-io' || !data.complete || data.dbnum !== db || data.sesno !== session
    || data.noun !== 'FITT' || toRefnoKey(data.refno) !== fit) return;
  const value = (name: string) => {
    const rows = data.attributes.filter(a => a.name === name && !a.is_unset);
    return rows.length === 1 ? rows[0]!.value : undefined;
  };
  const owner = value('OWNER'), kind = value('JGOBJBASE'), params = value('DESP');
  if (typeof owner !== 'string' || toRefnoKey(owner) !== wall || typeof kind !== 'string'
    || !/^套管（T）\|[^|]+\|圆形\|/.test(kind) || !Array.isArray(params) || params.length < 6
    || !params.slice(1, 6).every(v => Number.isFinite(v) && v >= 0)) return;
  const [, sleeveOd, thickness, wallThickness, left, right] = params;
  if (!sleeveOd || !thickness || !wallThickness || sleeveOd <= 2 * thickness || thickness <= 2 * tolerance) return;
  return { sleeveOd, sleeveId: sleeveOd - 2 * thickness, wallThickness, length: wallThickness + left + right };
}

function stored(data: ElementAttributesResponse, key: string) {
  const rows = data.attributes.filter(a => a.name === key && !a.is_unset);
  return rows.length === 1 ? rows[0]?.value : undefined;
}

export function sleeveParent(data: ElementAttributesResponse, fit: string, db: number, session: number) {
  if (data.source !== 'e3d-io' || data.complete !== true || data.noun !== 'SBFI'
    || data.dbnum !== db || data.sesno !== session || toRefnoKey(data.refno) !== fit) return;
  const raw = stored(data, 'OWNER');
  const owner = typeof raw === 'string' && toRefnoKey(raw);
  if (owner && owner !== fit && /^[1-9]\d*_[1-9]\d*$/.test(owner)) return owner;
}

/** 组合套管由 CMPF 标识类型，SBFI 给出内外径、壁厚和总长。墙厚独立取自两侧实测平面。 */
export function compoundSleeveSize(data: ElementAttributesResponse, parent: ElementAttributesResponse,
  fit: string, wall: string, db: number, session: number, wallThickness: number): SleeveSize | undefined {
  const owner = sleeveParent(data, fit, db, session);
  if (!owner || owner === wall || parent.source !== 'e3d-io' || parent.complete !== true || parent.noun !== 'CMPF'
    || parent.dbnum !== db || parent.sesno !== session || toRefnoKey(parent.refno) !== owner) return;
  const host = stored(parent, 'OWNER'), kind = stored(parent, 'JGOBJBASE'), params = stored(data, 'DESP');
  if (typeof host !== 'string' || toRefnoKey(host) !== wall || typeof kind !== 'string' || !Array.isArray(params)
    || params.length < 4 || !params.slice(0, 4).every(x => Number.isFinite(x) && x > 0)
    || !Number.isFinite(wallThickness) || wallThickness <= 0) return;
  const match = /^套管（T）\|[Φφ](\d+(?:\.\d+)?)\|圆形\|(\d+(?:\.\d+)?)\*(\d+(?:\.\d+)?)\*(\d+(?:\.\d+)?)$/.exec(kind);
  const [sleeveId, sleeveOd, thickness, length] = params;
  if (!match || !close(sleeveId + 2 * thickness, sleeveOd) || thickness <= 2 * tolerance
    || length + tolerance < wallThickness || ![sleeveId, sleeveOd, sleeveOd, length].every((v, i) => close(v, Number(match[i + 1])))) return;
  return { sleeveId, sleeveOd, length, wallThickness };
}

// 倾斜圆管在端面上的截面是椭圆。两端最大偏心加长半径包住全长内每个截面。
export function radialAllowance(item: Envelope, insulation: number) {
  return item.sleeveId / 2 - item.eccentricity - (item.pipeOd / 2 + insulation) / item.cosine;
}

function radial(p: Vector3, center: Vector3, axis: Vector3) {
  return p.clone().sub(center).projectOnPlane(axis);
}

// 孔边在两面都必须闭合且绕套管轴一周。网格的圆是多边形，不能用包围盒当作通孔。
function hasRim(side: Triangle[], center: Vector3, axis: Vector3, radius: number) {
  // 三角剖分的内部对角线会出现两次，只保留出现一次的边。
  const links = new Map<string, { a: Vector3; b: Vector3; count: number }>();
  for (const t of side) {
    const points = vertices(t);
    for (let i = 0; i < 3; i++) {
      const a = points[i]!, b = points[(i + 1) % 3]!;
      if (!close(radial(a, center, axis).length(), radius) || !close(radial(b, center, axis).length(), radius)) continue;
      const key = [a.toArray().join(','), b.toArray().join(',')].sort().join('|');
      const edge = links.get(key);
      if (edge) edge.count++;
      else links.set(key, { a, b, count: 1 });
    }
  }
  const rim = [...links.values()].filter(e => e.count === 1);
  if (rim.length < 8) return false;
  const steps = new Map<string, Vector3>();
  for (const { a, b } of rim) {
    const u = radial(a, center, axis), v = radial(b, center, axis);
    if (u.angleTo(v) > Math.PI / 4 + 0.001) return false;
    const forward = u.cross(v).dot(axis) > 0;
    const key = (forward ? a : b).toArray().join(',');
    if (steps.has(key)) return false;
    steps.set(key, forward ? b : a);
  }
  const first = rim[0]!.a;
  let p = first, turn = 0;
  while (steps.size) {
    const key = p.toArray().join(',');
    const next = steps.get(key);
    if (!next) return false;
    steps.delete(key);
    turn += radial(p, center, axis).angleTo(radial(next, center, axis));
    p = next;
  }
  return first.equals(p) && Math.abs(turn - Math.PI * 2) < 0.001;
}

function throughHole(wall: StraightWall, center: Vector3, radius: number) {
  const { axis, across, faces, rest } = wall;
  if (!faces.every(face => hasRim(face, center, axis, radius))) return false;
  const origin = center.clone().addScaledVector(axis, across.min - center.dot(axis) - 1);
  const ray = new Ray(origin, axis);
  const point = new Vector3();
  for (const t of rest) {
    if (ray.intersectTriangle(t.a, t.b, t.c, false, point)) return false;
    const v = vertices(t);
    if (v.every(p => close(radial(p, center, axis).length(), radius))) {
      // 封底或跨孔挡板也可能恰好落在同一圈上。
      if (Math.abs(t.getNormal(new Vector3()).dot(axis)) > 0.0001) return false;
      continue;
    }
    if (v.some((p, i) => ray.distanceSqToSegment(p, v[(i + 1) % 3]!) < (radius - tolerance) ** 2)) return false;
  }
  return true;
}

export function checkSleeve(wall: StraightWall, mesh: ParsedMeshGeometry, matrix: readonly number[], size: SleeveSize) {
  const { axis, across } = wall;
  if (!close(across.span, size.wallThickness)) return;
  const shell = closedMesh(mesh, matrix);
  if (!shell) return;
  const lo = new Vector3(Infinity, Infinity, Infinity), hi = lo.clone().negate();
  for (const v of shell.vertices) {
    lo.min(v);
    hi.max(v);
  }
  const center = new Vector3().addVectors(lo, hi).multiplyScalar(0.5);
  const mid = center.dot(axis), half = size.length / 2;
  if (mid - half > across.min + tolerance || mid + half < across.max - tolerance) return;
  const ends: Triangle[][] = [[], []];
  const inner = size.sleeveId / 2, outer = size.sleeveOd / 2;
  const probes: { point: Vec3; normal: Vec3; depth: number }[] = [];
  for (const tri of shell.triangles) {
    const points = vertices(tri);
    const depths = points.map(v => v.dot(axis) - mid);
    const radii = points.map(v => radial(v, center, axis).length());
    if (depths.some(z => Math.abs(z) > half + tolerance) || radii.some(r => !close(r, inner) && !close(r, outer))) return;
    const cap = [-half, half].findIndex(z => depths.every(v => close(v, z)));
    if (cap >= 0) {
      ends[cap]!.push(tri);
      continue;
    }
    const normal = tri.getNormal(new Vector3());
    if (Math.abs(normal.dot(axis)) > 0.0001) return;
    if (radii.every(r => close(r, outer))) continue;
    if (!radii.every(r => close(r, inner))) return;
    const point = tri.getMidpoint(new Vector3());
    if (normal.dot(radial(point, center, axis)) >= 0) return;
    probes.push({ point: point.toArray(), normal: normal.toArray(), depth: point.dot(axis) - mid });
  }
  if (ends.some(end => !hasRim(end, center, axis, inner) || !hasRim(end, center, axis, outer))) return;
  probes.sort((a, b) => a.depth - b.depth);
  const first = probes[0], last = probes[probes.length - 1];
  if (!first || !last || first.depth >= 0 || last.depth <= 0 || !throughHole(wall, center, outer)) return;

  function pass(from: Vec3, to: Vec3, wallOnly = false) {
    const start = new Vector3(...from), end = new Vector3(...to);
    const x = start.dot(axis) - mid, y = end.dot(axis) - mid;
    const low = wallOnly ? across.min - mid : -half;
    const high = wallOnly ? across.max - mid : half;
    if (Math.min(x, y) > low || Math.max(x, y) < high) return;
    const cosine = Math.abs(x - y) / start.distanceTo(end);
    if (!Number.isFinite(cosine) || cosine <= 0) return;
    const cut = (z: number) => start.clone().lerp(end, (z - x) / (y - x));
    const entry = cut(x < y ? low : high), exit = cut(x < y ? high : low);
    const eccentricity = Math.max(radial(entry, center, axis).length(), radial(exit, center, axis).length());
    if (eccentricity >= inner - tolerance) return;
    return { entry: entry.toArray(), exit: exit.toArray(), eccentricity, cosine: Math.min(1, cosine) };
  }
  return { pass, probes: [first, last], center: center.toArray(),
    axis: axis.toArray(), low: across.min - mid, high: across.max - mid };
}
