import { onScopeDispose, ref } from 'vue';

import {
  BufferGeometry, CanvasTexture, Group, Line, LineBasicMaterial, Mesh, MeshBasicMaterial, SphereGeometry,
  Sprite, SpriteMaterial, Vector3,
} from 'three';

import { useRuleCheckOverlay } from './useRuleCheckOverlay';
import { useSpatialQuery } from './useSpatialQuery';
import { useViewerContext } from './useViewerContext';

import type { UnifiedRuleViolation } from '@/api/ruleCheckApi';
import type { DtxCompatViewer } from '@/viewer/dtx/DtxCompatViewer';

import { normalizeRuleRefnoToken } from '@/api/ruleCheckApi';

function drawWitness(viewer: DtxCompatViewer, finding: UnifiedRuleViolation) {
  const witness = finding.witness;
  const dtx = viewer.__dtxViewer;
  if (!witness || finding.engine !== 'spatial' || finding.accuracy !== 'exact' || !dtx?.scene) return;
  const { source_point: start, target_point: end } = witness;
  if (![start, end].every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))) return;
  const group = new Group();
  group.name = 'rule-check-witness';
  const matrix = viewer.__dtxLayer?.getGlobalModelMatrix?.();
  if (!matrix || !matrix.elements.every(Number.isFinite) || !Number.isFinite(matrix.determinant()) || !matrix.determinant()) return;
  group.applyMatrix4(matrix);
  const a = new Vector3(...start);
  const b = new Vector3(...end);
  if (!Number.isFinite(a.distanceTo(b))) return;
  const radius = Math.max(2, Math.min(25, a.distanceTo(b) * 0.025));
  const material = new MeshBasicMaterial({ color: 0xe64826, depthTest: false, depthWrite: false, transparent: true });
  const dot = new SphereGeometry(radius, 14, 10);
  for (const point of [a, b]) {
    const mesh = new Mesh(dot, material);
    mesh.position.copy(point);
    group.add(mesh);
  }
  const line = new Line(new BufferGeometry().setFromPoints([a, b]),
    new LineBasicMaterial({ color: 0xe64826, depthTest: false, depthWrite: false, transparent: true }));
  group.add(line);
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 72;
  const ctx = canvas.getContext('2d');
  let sprite: Sprite | undefined;
  if (ctx) {
    ctx.fillStyle = '#193451';
    ctx.fillRect(0, 0, 320, 72);
    ctx.font = 'bold 32px sans-serif';
    ctx.fillStyle = 'white';
    ctx.textAlign = 'center';
    const distance = finding.exactSurfaceMm != null && Number.isFinite(finding.exactSurfaceMm)
      ? finding.exactSurfaceMm : a.distanceTo(b);
    ctx.fillText(witness.intersects ? '相交' : distance.toFixed(1) + ' mm', 160, 48, 294);
    sprite = new Sprite(new SpriteMaterial({ map: new CanvasTexture(canvas), depthTest: false, depthWrite: false, sizeAttenuation: false }));
    sprite.position.lerpVectors(a, b, 0.5);
    sprite.center.set(0.5, -0.25);
    sprite.scale.set(0.115, 0.026, 1).divide(group.scale);
    group.add(sprite);
  }
  for (const obj of group.children) {
    obj.renderOrder = 10001;
    obj.raycast = () => undefined;
  }
  dtx.scene.add(group);
  viewer.requestRender?.();
  return () => {
    group.removeFromParent();
    material.dispose();
    dot.dispose();
    line.geometry.dispose();
    line.material.dispose();
    sprite?.material.map?.dispose();
    sprite?.material.dispose();
    viewer.requestRender?.();
  };
}

function captureView(viewer: DtxCompatViewer) {
  const scene = viewer.scene;
  const dtx = viewer.__dtxViewer;
  const eye = dtx?.camera.position.clone();
  const target = dtx?.controls.target.clone();
  const lens = dtx && { zoom: dtx.camera.zoom, near: dtx.camera.near, far: dtx.camera.far };
  const loaded = new Set(scene.getLoadedRefnos?.() ?? []);
  const hidden = new Set<string>();
  const xrayed = new Set<string>();
  for (const id of loaded) {
    const obj = scene.objects?.[id];
    if (obj?.visible === false) hidden.add(id);
    if (obj?.xrayed) xrayed.add(id);
  }
  return {
    viewer,
    restore(camera: boolean) {
      if (camera && dtx && eye && target) {
        if (lens) {
          Object.assign(dtx.camera, lens);
          dtx.camera.updateProjectionMatrix();
        }
        dtx.flyTo(eye, target, { duration: 0 });
      }
      const mask = (scene.getLoadedRefnos?.() ?? []).filter(id =>
        (!loaded.has(id) || hidden.has(id)) && scene.objects?.[id]?.visible !== false);
      if (mask.length) scene.setObjectsVisible(mask, false);
      if (xrayed.size) scene.setObjectsXRayed?.([...xrayed], true);
      viewer.requestRender?.();
    },
  };
}

export function useRuleFindingScene() {
  const { viewerRef } = useViewerContext();
  const { ensureRefnosLoaded } = useSpatialQuery();
  const { applyOverlay, clearOverlay } = useRuleCheckOverlay();
  const busy = ref(false);
  const notice = ref('');
  const isolated = ref(false);
  let baseline: ReturnType<typeof captureView> | undefined;
  let removeWitness: (() => void) | undefined;
  let epoch = 0;
  let active: AbortController | undefined;

  function release(final = true) {
    epoch++;
    active?.abort();
    active = undefined;
    busy.value = false;
    isolated.value = false;
    notice.value = '';
    removeWitness?.();
    removeWitness = undefined;
    if (baseline) {
      baseline.viewer.__dtxViewer?.cancelFlyTo?.();
      clearOverlay();
      if (viewerRef.value === baseline.viewer) baseline.restore(final);
      if (final) baseline = undefined;
    }
  }

  async function focus(item: UnifiedRuleViolation, isolate = false) {
    const viewer = viewerRef.value;
    release(baseline?.viewer !== viewer);
    if (!viewer?.scene) {
      notice.value = '三维视图尚未就绪，仍可查看文字证据';
      return;
    }
    const ids = [...new Set(item.highlightRefnos.map(normalizeRuleRefnoToken).filter(Boolean))];
    if (!ids.length) {
      notice.value = '未提供可定位的构件';
      return;
    }
    baseline ??= captureView(viewer);
    const ticket = epoch;
    active = new AbortController();
    const signal = active.signal;
    const stale = () => ticket !== epoch || viewerRef.value !== viewer || signal.aborted;
    busy.value = true;
    try {
      const outcome = await ensureRefnosLoaded(ids, signal);
      if (stale()) return;
      const scene = viewer.scene;
      const failed = new Set((outcome?.fail ?? []).map(x => normalizeRuleRefnoToken(x.refno)));
      const good = ids.filter(id => !failed.has(id));
      scene.ensureRefnos?.(good);
      const available = good.filter(id => scene.getAABB?.([id]) != null);
      if (available.length) {
        scene.setObjectsVisible(available, true);
        const aabb = scene.getAABB(available);
        if (aabb) viewer.cameraFlight.flyTo({ aabb, fit: true, duration: 0.55 });
        const paint = await applyOverlay([{ ...item, highlightRefnos: available }], {
          mode: isolate ? 'isolate' : 'all', xrayOthers: isolate, alreadyLoaded: true,
        });
        if (stale() || paint.cancelled) return;
        isolated.value = isolate;
        if (!paint.paintedObjects) notice.value = '已定位，未找到可高亮的图元';
      }
      if (stale()) return;
      if (available.length === ids.length) removeWitness = drawWitness(viewer, item);
      if (available.length < ids.length) {
        notice.value = '已定位 ' + available.length + ' 件，' + (ids.length - available.length) + ' 件未能加载';
      }
    } catch {
      if (!stale()) notice.value = '定位失败，仍可查看文字证据';
    } finally {
      if (ticket === epoch) busy.value = false;
    }
  }
  onScopeDispose(() => release());
  return { busy, isolated, notice, focus, release };
}
