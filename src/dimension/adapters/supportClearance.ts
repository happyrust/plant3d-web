import { Box3, Ray, type Triangle, Vector3 } from 'three';

import { closedMesh } from './wallFaces';

import type { MbdV2Isoline } from './mbdV2Contract';
import type { ExternalDimensionRecord } from './normalizeExternalDimensions';
import type { SupportStation } from './supportSpacing';
import type { Vec3 } from '../kernel/types';
import type { SpatialCenterlineSegment, SpatialPosition } from '@/api/genModelV1Api';
import type { ParsedMeshGeometry } from '@/utils/parseMeshGeometry';

import { toRefnoKey } from '@/utils/refnoKey';

export type SupportPoint = SupportStation & { segment: number; tube?: SpatialCenterlineSegment };
export type SupportMesh = { key: string; noun: string; triangles: Triangle[] };
export type SupportReading = {
  id: string;
  kind: string;
  target: string;
  modelRefs?: readonly string[];
  from: Vec3;
  to: Vec3;
  value: number;
  method: 'axis' | 'mesh' | 'trial';
};
const at = (v: SpatialPosition) => new Vector3(v.x, v.y, v.z);
const onAxisMm = 0.05;

function onTube(point: Vec3, tube: SpatialCenterlineSegment) {
  const a = at(tube.start);
  const dir = at(tube.end).sub(a);
  const length = dir.length();
  if (!Number.isFinite(length) || length <= onAxisMm || !Number.isFinite(tube.length_mm)
    || Math.abs(length - tube.length_mm) > onAxisMm) return false;
  const delta = new Vector3(...point).sub(a);
  const along = delta.dot(dir.normalize());
  return along >= -onAxisMm && along <= length + onAxisMm && delta.cross(dir).length() <= onAxisMm;
}

export function tubeAtStation(station: SupportStation, iso: MbdV2Isoline, tubes: readonly SpatialCenterlineSegment[]) {
  const matches = tubes.filter(t => t.implicit && t.noun === 'TUBI' && iso.members.includes(t.refno) && onTube(station.point, t));
  if (matches.length !== 1 || !iso.axis) return;
  const tube = matches[0]!;
  const axis = new Vector3(...iso.axis.to).sub(new Vector3(...iso.axis.from)).normalize();
  if (at(tube.end).sub(at(tube.start)).normalize().cross(axis).length() > 1e-5) return;
  return tube;
}

function reading(station: SupportPoint, kind: string, target: string, method: SupportReading['method'],
  from: Vec3, to: Vec3, value: number): SupportReading {
  return { modelRefs: [station.hanger, station.attachment, target, station.tube?.refno].filter((ref): ref is string => !!ref),
    id: ['support-clearance',station.attachment,kind,target].join(':'), kind, target, method, from, to, value };
}

export function axisDistances(station: SupportPoint, nouns: ReadonlyMap<string, string>, welds: { key: string; point: Vec3 }[]) {
  const tube = station.tube;
  const rows: SupportReading[] = [];
  if (!tube) return rows;
  const ends = tube.refno.split('~');
  if (ends.length !== 2) return rows;
  const direction = at(tube.end).sub(at(tube.start)).normalize();
  const add = (kind: string, key: string, point: Vec3) => {
    const delta = new Vector3(...point).sub(new Vector3(...station.point)).dot(direction);
    rows.push(reading(station, kind, key, 'axis', station.point, point, Math.abs(delta)));
  };
  ends.forEach((end, index) => {
    const key = toRefnoKey(end);
    const noun = nouns.get(key);
    if (noun === 'TEE' || noun === 'BEND' || noun === 'ELBO') {
      add(noun === 'TEE' ? '三通接口' : '弯头接口', key, at(index ? tube.end : tube.start).toArray());
    }
  });
  for (const weld of welds) if (onTube(weld.point, tube)) add('焊口', weld.key, weld.point);
  return rows;
}

export function supportMesh(key: string, noun: string, mesh: ParsedMeshGeometry, matrix: readonly number[]): SupportMesh | undefined {
  const body = closedMesh(mesh,matrix);
  return body ? { key, noun, triangles: body.triangles } : undefined;
}

function firstHit(ray: Ray, parts: readonly SupportMesh[]) {
  let hit: { distance: number; key: string; point: Vec3; normal: Vector3 } | undefined;
  const temp = new Vector3();
  for (const part of parts) {
    for (const t of part.triangles) {
      if (!ray.intersectTriangle(t.a, t.b, t.c, false, temp)) continue;
      const distance = temp.distanceTo(ray.origin);
      if (hit && distance >= hit.distance) continue;
      hit = { distance, key: part.key, point: temp.toArray(), normal: t.getNormal(new Vector3()) };
    }
  }
  return hit;
}

export function meshSection(station: SupportPoint, pipe: SupportMesh, parts: readonly SupportMesh[]) {
  const rows: SupportReading[] = [];
  const tube = station.tube;
  if (!tube || !onTube(station.point, tube)) return rows;
  const axis = at(tube.end).sub(at(tube.start)).normalize();
  const side = axis.clone().cross(new Vector3(0, 0, 1));
  const add = (kind: string, direction: Vector3) => {
    const ray = new Ray(new Vector3(...station.point), direction);
    const source = firstHit(ray, [pipe]);
    const target = firstHit(ray, parts);
    if (!source || !target || source.distance <= 0 || target.distance <= 0
      || Math.abs(target.normal.dot(direction)) < 0.5 || Math.abs(source.normal.dot(axis)) > 0.01) return;
    rows.push(reading(station, kind, target.key, 'mesh', source.point, target.point, target.distance - source.distance));
  };
  if (side.length() > 0.01) {
    add('管底至下方支承候选面', new Vector3(0, 0, -1));
    add('管顶至上层限制面', new Vector3(0, 0, 1));
    add('侧向一', side.normalize());
    add('侧向二', side.clone().negate());
  } else {
    add('东向', new Vector3(1, 0, 0));
    add('西向', new Vector3(-1, 0, 0));
    add('北向', new Vector3(0, 1, 0));
    add('南向', new Vector3(0, -1, 0));
  }
  return rows;
}

export function manualGap(station: SupportPoint, elevationMm: number) {
  const tube = station.tube;
  const od = tube?.outside_diameter_mm;
  if (!tube || !Number.isFinite(elevationMm) || !od || !Number.isFinite(od) || od <= 0
    || tube.diameter_evidence?.source !== 'catalogue' || tube.diameter_evidence.catalogue_od_mm !== od) return;
  const axis = at(tube.end).sub(at(tube.start)).normalize();
  const horizontal = Math.hypot(axis.x, axis.y);
  if (horizontal <= 0.01) return;
  const [x, y, z] = station.point;
  const bottom = z - od / (2 * horizontal);
  const projection = new Vector3(x,y,bottom).sub(at(tube.start)).dot(axis);
  if (projection <= 0 || projection >= tube.length_mm) return;
  return reading(station, '管底至手填支承面', station.hanger, 'trial',
    [x,y,bottom], [x,y,elevationMm], bottom - elevationMm);
}

export function clearanceLabel(r: SupportReading) {
  const prefix = r.method === 'trial' ? '试算 · ' : '';
  const state = r.method === 'axis' ? '' : Math.abs(r.value) <= 0.5 ? ' · 接触范围，需复核'
    : r.value < 0 ? ' · 疑似干涉' : ' · 有间隙';
  return prefix + r.kind + ' ' + Number(r.value.toFixed(2)) + ' mm' + state;
}

export function supportDimension(row: SupportReading): ExternalDimensionRecord {
  const metres = (p: Vec3): Vec3 => [p[0] / 1000,p[1] / 1000,p[2] / 1000];
  const label = clearanceLabel(row);
  const from = metres(row.from), to = metres(row.to);
  return {
    id: row.id, source: 'support-clearance', modelRefs: row.modelRefs ?? [row.target], sourceLabel: label + ' · ' + row.target,
    category: 'annotation', role: 'external-reference',
    layout: { id: row.id, role: 'external-reference', labelPinned: false, formattedLabel: label,
      lines: Math.abs(row.value) < 1e-6 ? [] : [{ from, to, part: 'dimension' }], arrowLines: [], labelAnchor: to,
      tag: { target: to, style: 'card', dot: true, subject: row.target, lines: [{ text: label }, { text: row.target }] } },
  };
}

/** 两个有限三角面间的最短连线。先排除相交，再核对顶点到面与棱到棱。 */
export function nearestSupport(station: SupportPoint, pipe: SupportMesh, parts: readonly SupportMesh[]) {
  let best: SupportReading | undefined;
  const ray = new Ray();
  const a = new Vector3(), b = new Vector3();
  let smallest = Infinity;
  const compare = (p: Vector3, q: Vector3, key: string) => {
    const distance = p.distanceTo(q);
    if (distance >= smallest) return;
    smallest = distance;
    best = reading(station, '管段至支架最近点', key, 'mesh', p.toArray(), q.toArray(), distance);
  };
  const edges = (t: Triangle, u: Triangle, reverse: boolean, key: string) => {
    const e = [t.a,t.b,t.c];
    const f = [u.a,u.b,u.c];
    for (let i = 0; i < 3; i++) {
      const begin = e[i]!;
      const end = e[(i + 1) % 3]!;
      u.closestPointToPoint(begin,b);
      if (reverse) compare(b,begin,key);
      else compare(begin,b,key);
      ray.origin.copy(begin);
      ray.direction.subVectors(end,begin).normalize();
      const lengthSq = begin.distanceToSquared(end);
      if (ray.intersectTriangle(u.a,u.b,u.c,false,a) && a.distanceToSquared(begin) <= lengthSq) {
        compare(a,a,key);
        return;
      }
      if (reverse) continue;
      for (let j = 0; j < 3; j++) {
        ray.distanceSqToSegment(f[j]!,f[(j + 1) % 3]!,a,b);
        if (a.distanceToSquared(begin) <= lengthSq) compare(a,b,key);
      }
    }
  };
  const pipeBounds = pipe.triangles.map(t => new Box3().setFromPoints([t.a,t.b,t.c]));
  const box = new Box3();
  if (parts.reduce((sum, part) => sum + part.triangles.length, 0) * pipe.triangles.length > 1_000_000) return;
  for (const part of parts) {
    for (const face of part.triangles) {
      box.setFromPoints([face.a,face.b,face.c]);
      for (let i = 0; i < pipe.triangles.length; i++) {
        const p = pipeBounds[i]!;
        if (box.min.x > p.max.x + smallest || box.max.x < p.min.x - smallest
          || box.min.y > p.max.y + smallest || box.max.y < p.min.y - smallest
          || box.min.z > p.max.z + smallest || box.max.z < p.min.z - smallest) continue;
        const tri = pipe.triangles[i]!;
        edges(tri,face,false,part.key);
        edges(face,tri,true,part.key);
        if (smallest === 0) return best;
      }
    }
  }
  return best;
}
