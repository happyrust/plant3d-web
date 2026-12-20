import {
  BoxGeometry, CylinderGeometry, EdgesGeometry, Group, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial,
  Matrix4, Vector3, type BufferGeometry,
} from 'three';

import { poseMatrix, type Pose } from './envelopes';

import type { DtxCompatViewer } from '@/viewer/dtx/DtxCompatViewer';

export function showEnvelope(viewer: DtxCompatViewer, poses: Pose[], selected: number | null, conflict: boolean, refs: readonly string[] = []) {
  const root = new Group();
  root.name = '工程净空试算';
  const global = viewer.__dtxLayer.getGlobalModelMatrix();
  root.matrixAutoUpdate = false;
  root.matrix.copy(global);
  const resources: (BufferGeometry | MeshBasicMaterial | LineBasicMaterial)[] = [];
  for (const [index, p] of poses.entries()) {
    const [length, width, height] = p.size_mm;
    const current = selected === index;
    const fill = current && conflict ? '#b91c1c' : current ? '#bf6b10' : '#125582';
    const geometry = p.shape === 'cylinder'
      ? new CylinderGeometry(width / 2, width / 2, length, 48).rotateZ(-Math.PI / 2)
      : new BoxGeometry(length, width, height);
    geometry.applyMatrix4(poseMatrix(p));
    const material = new MeshBasicMaterial({ color: fill, transparent: true, opacity: current ? 0.32 : poses.length > 8 ? 0.045 : 0.18, depthWrite: false });
    const object = new Mesh(geometry, material);
    object.raycast = () => undefined;
    root.add(object);
    resources.push(geometry, material);
    if (current || index === 0 || index === poses.length - 1 || poses.length <= 8) {
      const edges = new EdgesGeometry(geometry, 15);
      const line = new LineBasicMaterial({ color: fill, depthTest: false, transparent: true, opacity: 0.9 });
      const outline = new LineSegments(edges, line);
      outline.raycast = () => undefined;
      outline.renderOrder = 100;
      root.add(outline);
      resources.push(line, edges);
    }
  }
  const release = viewer.scene?.followMeasurementVisibility?.(refs, show => { root.visible = show; });
  viewer.__dtxViewer.scene.add(root);
  viewer.requestRender?.();
  return () => {
    release?.();
    root.removeFromParent();
    for (const item of resources) item.dispose();
    viewer.requestRender?.();
  };
}

export function faceEnvelope(viewer: DtxCompatViewer, pose: Pose) {
  const { camera, controls } = viewer.__dtxViewer;
  const m = new Matrix4().multiplyMatrices(viewer.__dtxLayer.getGlobalModelMatrix(), poseMatrix(pose));
  const p = new Vector3().setFromMatrixPosition(m);
  const depth = Math.max(...pose.size_mm) * new Vector3().setFromMatrixScale(m).x;
  const old = { position: camera.position.clone(), up: camera.up.clone(), target: controls.target.clone() };
  viewer.cameraFlight.cancel();
  controls.target.copy(p);
  camera.up.set(0, 0, 1).transformDirection(m);
  camera.position.copy(p).addScaledVector(new Vector3(1,0,0).transformDirection(m), depth * 1.6 / Math.min(1, camera.aspect));
  camera.lookAt(p);
  controls.update();
  viewer.requestRender?.();
  return () => {
    viewer.cameraFlight.cancel();
    controls.target.copy(old.target);
    camera.up.copy(old.up);
    camera.position.copy(old.position);
    camera.lookAt(old.target);
    controls.update();
    viewer.requestRender?.();
  };
}
