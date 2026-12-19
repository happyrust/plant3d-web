import { Ray, Vector3, type Triangle } from 'three';

import type { closedMesh, wallFacePair } from './wallFaces';
import type { Vec3 } from '../kernel/types';

type Body = NonNullable<ReturnType<typeof closedMesh>>;
type Straight = NonNullable<ReturnType<typeof wallFacePair>>;
type Probe = { point: Vec3; normal: Vec3 };
type Passage = { entry: Vec3; exit: Vec3; center: Vec3; probes: Probe[] };
export type OpeningPass = Passage & { kind: '矩形孔' | '圆孔'; clearances?:number[]; width: number; height: number; gap: number; rim: Vec3; pipe: Vec3; boundary: Vec3[] };
export type ArcPass = Passage & { kind: '弧墙'; length: number; thickness: number };

const eps = 0.05; // 设计毫米，容纳单精度网格的坐标舍入
const key = (p: Vector3) => p.toArray().join(',');
const corners = (t: Triangle) => [t.a, t.b, t.c];
const average = (v: Vector3[]) => v.reduce((a, b) => a.add(b), new Vector3()).divideScalar(v.length);

function outlines(side: readonly Triangle[]) {
  const edges = new Map<string, [Vector3, Vector3]>();
  for (const tri of side) {
    const v = corners(tri);
    for (let i = 0; i < 3; i++) {
      const p = v[i]!, q = v[(i + 1) % 3]!;
      const id = [key(p), key(q)].sort().join('|');
      if (!edges.delete(id)) edges.set(id, [p, q]);
    }
  }
  const graph = new Map<string, Vector3[]>();
  for (const [a, b] of edges.values()) {
    for (const [p, q] of [[a, b], [b, a]] as const) {
      const row = graph.get(key(p)) ?? [];
      row.push(q);
      graph.set(key(p), row);
    }
  }
  const loops: Vector3[][] = [];
  for (const [first] of edges.values()) {
    if (!graph.has(key(first))) continue;
    const ring: Vector3[] = [];
    let current = first;
    do {
      const neighbours = graph.get(key(current));
      if (neighbours?.length !== 2) return [];
      graph.delete(key(current));
      ring.push(current);
      const next = neighbours.find(p => graph.has(key(p)));
      if (!next && !neighbours.some(p => p.equals(first))) return [];
      current = next ?? first;
    } while (!first.equals(current));
    if (ring.length < 3) return [];
    loops.push(ring);
  }
  return loops;
}

function profile(ring: Vector3[], axis: Vector3) {
  if (ring.length !== 4 && (ring.length < 8 || ring.length > 512)) return;
  const center = average(ring);
  const sides = ring.map((p, i) => {
    const q = ring[(i + 1) % ring.length]!;
    const edge = q.clone().sub(p);
    const normal = axis.clone().cross(edge).normalize();
    if (normal.dot(center.clone().sub(p)) < 0) normal.negate();
    const distance = (v: Vector3) => normal.dot(v.clone().sub(p));
    return { p, q, normal, distance, span: edge.length() };
  });
  if (sides.some(s => s.span < eps || ring.some(v => s.distance(v) < -eps))) return;
  if (ring.length === 4) {
    if (sides.some((s, i) => Math.abs(s.normal.dot(sides[(i + 1) % 4]!.normal)) > 1e-4
      || Math.abs(s.span - sides[(i + 2) % 4]!.span) > eps)) return;
    const [a, b] = sides;
    const horizontal = Math.abs(a!.normal.z) > Math.abs(b!.normal.z);
    return { kind: '矩形孔' as const, width: horizontal ? a!.span : b!.span, height: horizontal ? b!.span : a!.span, sides };
  }
  const radius = ring[0]!.distanceTo(center);
  if (sides.some(s => Math.abs(s.p.distanceTo(center) - radius) > eps || Math.abs(s.span - sides[0]!.span) > eps)) return;
  return { kind: '圆孔' as const, width: 2 * radius, height: 2 * radius, sides };
}

export function openingProfiles(wall: Straight) {
  const { faces, axis, across, rest } = wall;
  const back = outlines(faces[1]!);
  const result = [];
  for (const ring of outlines(faces[0]!)) {
    const profileData = profile(ring, axis);
    if (!profileData) continue;
    const other = ring.map(v => v.clone().addScaledVector(axis, across.span));
    if (!back.some(loop => loop.length === ring.length && other.every(v => loop.some(q => v.distanceTo(q) < eps)))) continue;
    // 两侧同形仍可能是实心外轮廓或盲孔。逐边要求侧壁朝向孔内，并拒绝任何侵入孔道的三角面。
    const { sides } = profileData;
    const probes: Probe[] = [];
    let valid = true;
    for (const side of sides) {
      const patch = rest.filter(tri => tri.getNormal(new Vector3()).dot(side.normal) > 0.99999
        && corners(tri).every(v => Math.abs(side.distance(v)) < eps
          && sides.every(s => s.distance(v) >= -eps)));
      const area = patch.reduce((sum, tri) => sum + tri.getArea(), 0);
      if (!patch.length || Math.abs(area / side.span - across.span) > eps) { valid = false; break; }
      const witness = patch.reduce((a, b) => a.getArea() >= b.getArea() ? a : b);
      probes.push({ point: witness.getMidpoint(new Vector3()).toArray(), normal: side.normal.toArray() });
    }
    if (!valid) continue;
    if (rest.some(tri => sides.every(s => corners(tri).some(v => s.distance(v) > eps)))) continue;
    const origin = average(ring);
    if (faces[0]!.some(tri => tri.containsPoint(origin))) continue;
    const boundary = [...ring, ...other].map(v => v.toArray());
    result.push({ ...profileData, probes, boundary, axis, across });
  }
  return result;
}

export function openingPass(hole: ReturnType<typeof openingProfiles>[number], from: Vec3, to: Vec3, od: number): OpeningPass | undefined {
  const { axis, across, sides, kind, width, height, boundary } = hole;
  const a = new Vector3(...from), b = new Vector3(...to);
  const x = a.dot(axis), y = b.dot(axis);
  if (!(od > 0) || !Number.isFinite(od) || !(Math.min(x, y) < across.min - eps && Math.max(x, y) > across.max + eps)) return;
  const cut = (z: number) => a.clone().lerp(b, (z - x) / (y - x));
  const entry = cut(x < y ? across.min : across.max), exit = cut(x < y ? across.max : across.min);
  const delta = b.clone().sub(a);
  let gap = Infinity, index = 0;
  let rim: Vector3 | undefined, onAxis: Vector3 | undefined;
  const length = delta.length();
  if (!Number.isFinite(length)) return;
  const ray = new Ray(a, delta.clone().normalize());
  for (const [i, s] of sides.entries()) {
    const offset = Math.min(s.distance(entry), s.distance(exit));
    if (offset <= eps) return;
    // 轴线贯穿凸直孔时，到每块侧壁的最短线可在其四条边上取得（平行时也取边界）。
    const p = s.p.clone().addScaledVector(axis, across.span);
    const q = s.q.clone().addScaledVector(axis, across.span);
    for (const [v, w] of [[s.p, s.q], [p, q], [s.p, p], [s.q, q]] as const) {
      const foot = new Vector3(), edge = new Vector3();
      const d = Math.sqrt(Math.max(0, ray.distanceSqToSegment(v, w, foot, edge)));
      if (d - od / 2 >= gap) continue;
      gap = d - od / 2;
      index = i;
      rim = edge;
      onAxis = foot;
    }
  }
  if (!Number.isFinite(gap) || !onAxis || !rim || onAxis.distanceTo(a) < eps || onAxis.distanceTo(a) >= length - eps) return;
  const pipe = onAxis.clone().addScaledVector(rim.clone().sub(onAxis).normalize(), od / 2);
  // 沿墙面局部横向和竖向量取两端截面的圆柱投影外包络。
  const right=new Vector3(0,0,1).cross(axis).normalize();
  const up=axis.clone().cross(right).normalize();
  const unit=delta.clone().normalize();
  const clearances=right.lengthSq()<0.5 ? undefined : [right.clone().negate(),right,up,up.clone().negate()].map(direction=>{
    const edge=Math.min(...sides.flatMap(side=>{
      const approach=-direction.dot(side.normal);
      return approach>1e-8?[Math.min(side.distance(entry),side.distance(exit))/approach]:[];
    }));
    const extent=od/2*Math.hypot(1,direction.dot(unit)/unit.dot(axis));
    return edge-extent;
  });
  return { kind, width, height, gap, clearances, boundary, rim: rim.toArray(), pipe: pipe.toArray(), entry: entry.toArray(), exit: exit.toArray(),
    center: entry.clone().lerp(exit, 0.5).toArray(), probes: [hole.probes[index]!, hole.probes[(index + Math.floor(sides.length / 2)) % sides.length]!] };
}

export function ringWall(body: Body, center: Vec3, thickness: number, height: number) {
  const radius = (p: Vector3) => Math.hypot(p.x - center[0], p.y - center[1]);
  if (![...center, thickness, height].every(Number.isFinite) || thickness <= eps || height <= eps) return;
  let low = Infinity, high = -Infinity;
  for (const v of body.vertices) { low = Math.min(low, v.z); high = Math.max(high, v.z); }
  if (Math.abs(high - low - height) > eps) return;
  const ends = body.vertices.filter(v => v.z < low + eps || v.z > high - eps);
  const inner = ends.reduce((v, p) => Math.min(v, radius(p)), Infinity), outer = inner + thickness;
  if (inner < eps || ends.some(p => Math.min(Math.abs(radius(p) - inner), Math.abs(radius(p) - outer)) > eps)) return;
  for (const z of [low, high]) {
    for (const r of [inner, outer]) {
      const points = ends.filter(p => Math.abs(p.z - z) < eps && Math.abs(radius(p) - r) < eps);
      if (new Set(points.map(key)).size < 3) return;
    }
  }
  // 孔边裁切会在弦面中插入顶点。用上下边界的同一条弦核对面，排除端面和孔壁。
  function onChord(pt: Vector3, normal: Vector3, r: number) {
    for (const z of [low, high]) {
      let before = false, after = false;
      for (const v of ends) {
        if (Math.abs(v.z - z) > eps || Math.abs(radius(v) - r) > eps) continue;
        const offset = v.clone().sub(pt);
        if (Math.abs(offset.dot(normal)) > eps) continue;
        const along = offset.x * normal.y - offset.y * normal.x;
        if (along < -eps) before = true;
        if (along > eps) after = true;
      }
      if (!before || !after) return false;
    }
    return true;
  }
  function pass(from: Vec3, to: Vec3): ArcPass | undefined {
    const start = new Vector3(...from), end = new Vector3(...to);
    const length = start.distanceTo(end);
    if (!Number.isFinite(length) || length <= eps) return;
    const ray = new Ray(start, end.clone().sub(start).normalize());
    const hits: { p: Vector3; normal: Vector3; side: number; distance: number }[] = [];
    for (const t of body.triangles) {
      const pt = ray.intersectTriangle(t.a, t.b, t.c, false, new Vector3());
      if (!pt) continue;
      const d = pt.distanceTo(start);
      if (d > length + eps) continue;
      if (d <= eps || d >= length - eps || pt.z <= low + eps || pt.z >= high - eps) return;
      const normal = t.getNormal(new Vector3());
      const radial = new Vector3(pt.x - center[0], pt.y - center[1], 0).normalize();
      const side = Math.sign(normal.dot(radial));
      if (Math.abs(normal.z) > 0.0001 || Math.abs(normal.dot(radial)) < 0.98
        || !onChord(pt, normal, side > 0 ? outer : inner)) return;
      const same = hits.find(h => h.p.distanceTo(pt) < eps);
      if (same && same.normal.dot(normal) < 0.99999) return;
      if (!same) hits.push({ p: pt, normal, side, distance: d });
    }
    hits.sort((a, b) => a.distance - b.distance);
    const [a, b] = hits;
    if (hits.length !== 2 || !a || !b || a.side === b.side || a.normal.dot(ray.direction) >= -0.001 || b.normal.dot(ray.direction) <= 0.001) return;
    return { kind: '弧墙', thickness, length: b.distance - a.distance, entry: a.p.toArray(), exit: b.p.toArray(),
      center: a.p.clone().lerp(b.p, 0.5).toArray(), probes: hits.map(h => ({ point: h.p.toArray(), normal: h.normal.toArray() })) };
  }
  return { pass };
}
