import { Matrix4, Ray, Triangle, Vector3 } from 'three';

import type { Vec3 } from '../kernel/types';
import type { ParsedMeshGeometry } from '@/utils/parseMeshGeometry';

export type WallPass = Readonly<{ entry: Vec3; exit: Vec3; center: Vec3; normal: Vec3 }>;

const toleranceMm = 0.02;
const finite = (p: Vec3) => p.length === 3 && p.every(Number.isFinite);

function extent(vertices: Vector3[], axis: Vector3) {
  let min = Infinity;
  let max = -Infinity;
  for (const v of vertices) {
    const s = v.dot(axis);
    min = Math.min(min, s);
    max = Math.max(max, s);
  }
  return { min, max, span: max - min };
}

export function closedMesh(mesh: ParsedMeshGeometry, matrix: readonly number[]) {
  if (matrix.length !== 16 || !matrix.every(Number.isFinite)
    || matrix[3] || matrix[7] || matrix[11] || matrix[15] !== 1) return;
  const transform = new Matrix4().fromArray(matrix);
  const { positions, indices } = mesh;
  if (!transform.determinant() || !positions.length || positions.length % 3 || !indices.length || indices.length % 3) return;

  const vertices: Vector3[] = [];
  const ids = new Map<string, number>();
  const keys: number[] = [];
  for (let i = 0; i < positions.length; i += 3) {
    const point = new Vector3().fromArray(positions, i);
    const key = point.toArray().join(',');
    if (!ids.has(key)) ids.set(key, ids.size);
    keys.push(ids.get(key)!);
    vertices.push(point.applyMatrix4(transform));
    if (!finite(point.toArray())) return;
  }

  // .mesh 可按面拆点，闭合性须按几何边核对。
  const edges = new Map<number, number>();
  const triangles: Triangle[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    const a = vertices[indices[i]!], b = vertices[indices[i + 1]!], c = vertices[indices[i + 2]!];
    if (!a || !b || !c) return;
    const tri = new Triangle(a, b, c);
    const area = tri.getArea();
    if (!Number.isFinite(area) || area <= 0) return;
    triangles.push(tri);
    for (let j = 0; j < 3; j++) {
      const u = keys[indices[i + j]!]!, v = keys[indices[i + (j + 1) % 3]!]!;
      const key = Math.min(u, v) * ids.size + Math.max(u, v);
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  for (const count of edges.values()) if (count !== 2) return;
  return { triangles, vertices };
}

export function wallFacePair(mesh: ParsedMeshGeometry, matrix: readonly number[]) {
  const body = closedMesh(mesh, matrix);
  if (!body) return;
  const { vertices, triangles } = body;
  const directions = new Map<number, { axis: Vector3; area: number; largest: number }>();
  let verticalArea = 0;
  for (const tri of triangles) {
    const area = tri.getArea();
    const normal = tri.getNormal(new Vector3());
    if (Math.abs(normal.z) > 1e-5) continue;
    verticalArea += area;
    const key = Math.round(Math.atan2(normal.y, normal.x) * 10000 / Math.PI) % 10000;
    const bin = (key + 10000) % 10000;
    const group = directions.get(bin) ?? { axis: normal, area: 0, largest: 0 };
    group.area += area;
    if (area > group.largest) {
      group.largest = area;
      group.axis = normal;
    }
    directions.set(bin, group);
  }
  const main = [...directions.values()].sort((a, b) => b.area - a.area)[0];
  if (!main) return;
  const axis = main.axis.setZ(0).normalize();
  const across = extent(vertices, axis);
  const length = extent(vertices, new Vector3(-axis.y, axis.x, 0)).span;
  const height = extent(vertices, new Vector3(0, 0, 1)).span;
  if (across.span <= toleranceMm || length <= across.span + toleranceMm) return;

  // 局部平行的弧墙切片不构成双面直墙。两个支撑面各自都应覆盖大半墙幅。
  const faces: Triangle[][] = [[], []];
  const rest: Triangle[] = [];
  for (const tri of triangles) {
    const { min, max } = extent([tri.a, tri.b, tri.c], axis);
    if (max - across.min <= toleranceMm) faces[0]!.push(tri);
    else if (across.max - min <= toleranceMm) faces[1]!.push(tri);
    else rest.push(tri);
  }
  const areas = faces.map(side => side.reduce((sum, tri) => sum + tri.getArea(), 0));
  if (Math.min(...areas) <= length * height / 2 || areas[0]! + areas[1]! <= verticalArea / 2) return;

  function intersect(start: Vec3, end: Vec3): WallPass | undefined {
    if (!finite(start) || !finite(end)) return;
    const origin = new Vector3(...start);
    const target = new Vector3(...end);
    const x = origin.dot(axis), y = target.dot(axis);
    if (Math.min(x, y) >= across.min - toleranceMm || Math.max(x, y) <= across.max + toleranceMm) return;
    const ray = new Ray(origin, target.sub(origin).normalize());
    const hit = new Vector3();
    for (const { a, b, c } of rest) {
      if (ray.intersectTriangle(a, b, c, false, hit)
        || ray.distanceSqToSegment(a, b) <= toleranceMm ** 2
        || ray.distanceSqToSegment(b, c) <= toleranceMm ** 2
        || ray.distanceSqToSegment(c, a) <= toleranceMm ** 2) return;
    }
    const [entry, exit] = faces.map(side => {
      const p = new Vector3();
      return side.some(t => ray.intersectTriangle(t.a, t.b, t.c, false, p)) ? p : undefined;
    });
    if (!entry || !exit) return;
    const normal = axis.clone().multiplyScalar(x < y ? -1 : 1).toArray();
    const center = entry.clone().lerp(exit, 0.5).toArray();
    return { entry: (x < y ? entry : exit).toArray(), exit: (x < y ? exit : entry).toArray(), normal, center };
  }
  return { intersect, axis, across, faces, rest };
}
