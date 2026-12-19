import { Ray, Raycaster, Vector2, Vector3 } from 'three';

import { manualGap, type SupportMesh, type SupportPoint } from './supportClearance';

import type { DtxCompatViewer } from '@/viewer/dtx/DtxCompatViewer';

export function selectedSupportPlane(ray: Ray, station: SupportPoint, parts: readonly SupportMesh[]) {
  let picked: { part: string; distance: number; point: Vector3; normal: Vector3 } | undefined;
  const point = new Vector3();
  for (const part of parts) for (const t of part.triangles) {
    if (!ray.intersectTriangle(t.a, t.b, t.c, false, point)) continue;
    const distance = point.distanceTo(ray.origin);
    if (!picked || distance < picked.distance) {
      picked = { part: part.key, distance, point: point.clone(), normal: t.getNormal(new Vector3()) };
    }
  }
  if (!picked || Math.abs(picked.normal.z) < 0.99999 || picked.point.z >= station.point[2]) return;
  const level = picked.point.z;
  const [x, y] = station.point;
  const below = new Vector3(x, y, level);
  const supported = parts.some(p => p.key === picked!.part && p.triangles.some(t =>
    [t.a,t.b,t.c].every(v => Math.abs(v.z-level) < 0.05) && t.containsPoint(below)));
  if (!supported) return;
  const row = manualGap(station, level);
  if (!row) return;
  return { ...row, id: row.id + ':picked:' + picked.part, target: picked.part, kind: '管底至点选水平面' };
}

export function pickPlane(viewer: DtxCompatViewer, station: SupportPoint, parts: readonly SupportMesh[],
  done: (value: ReturnType<typeof selectedSupportPlane>) => void) {
  const { canvas, camera } = viewer.__dtxViewer;
  const cursor = canvas.style.cursor;
  const finish = () => {
    canvas.removeEventListener('pointerdown', click, true);
    window.removeEventListener('keydown', cancel);
    canvas.style.cursor = cursor;
  };
  function cancel(e: KeyboardEvent) {
    if (e.key === 'Escape') { finish(); done(undefined); }
  }
  function click(e: PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    finish();
    const rect = canvas.getBoundingClientRect();
    const matrix = viewer.__dtxLayer.getGlobalModelMatrix();
    if (!rect.width || !rect.height || !matrix.determinant()) return done(undefined);
    const caster = new Raycaster();
    caster.setFromCamera(new Vector2(2 * (e.clientX-rect.left)/rect.width-1, 1-2*(e.clientY-rect.top)/rect.height),camera);
    done(selectedSupportPlane(caster.ray.applyMatrix4(matrix.clone().invert()),station,parts));
  }
  canvas.style.cursor = 'crosshair';
  canvas.addEventListener('pointerdown',click,true);
  window.addEventListener('keydown',cancel);
  return finish;
}
