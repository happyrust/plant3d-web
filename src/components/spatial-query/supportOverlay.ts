import { Box3, Vector3 } from 'three';

import type { DisplayRow } from './supportReadings';
import type { Point } from '@/api/supportSpatial';
import type { DtxCompatViewer } from '@/viewer/dtx/DtxCompatViewer';

const mm = (p: Point) => new Vector3(...p);
export function focusSupport(viewer: DtxCompatViewer, row: DisplayRow) {
  const scene = viewer.scene;
  const prior = [...scene.selectedObjectIds];
  const ids = [...new Set([...row.refs, ...(scene.getSubtreeRefnos?.(row.refs) || [])])];
  scene.ensureRefnos(ids);
  if (prior.length) scene.setObjectsSelected(prior, false);
  scene.setObjectsSelected(ids, true);
  const selected = [...scene.selectedObjectIds];
  const m = viewer.__dtxLayer.getGlobalModelMatrix();
  const { camera, controls } = viewer.__dtxViewer;
  const snapshot = { position: camera.position.clone(), target: controls.target.clone(), up: camera.up.clone() };
  const bounds = new Box3();
  for (const mark of row.marks) {
    bounds.expandByPoint(mm(mark.a));
    if (mark.b) bounds.expandByPoint(mm(mark.b));
  }
  if (!bounds.isEmpty()) {
    // 保持被量区段近似水平，调节视距时同时考虑视口宽高比和测点跨度。
    const span = bounds.getSize(new Vector3());
    const middle = bounds.getCenter(new Vector3());
    const direction = new Vector3(1, -1.25, 0.72);
    const longest = row.marks
      .filter((m) => m.b)
      .sort((a, b) => mm(b.a).distanceToSquared(mm(b.b!)) - mm(a.a).distanceToSquared(mm(a.b!)))[0];
    if (longest?.b) {
      const delta = mm(longest.b).sub(mm(longest.a));
      if (row.kind === 'span' && row.marks.length >= 2) {
        const l = row.marks[0]!,
          r = row.marks[1]!;
        if (l.b && r.b) delta.copy(mm(r.b).sub(mm(l.b)));
      } else if (row.kind === 'span' && longest.label.startsWith('左')) delta.negate();
      if (row.kind === 'span' || row.kind === 'clamp') {
        if (Math.hypot(delta.x, delta.y) > 0.1) {
          direction.set(delta.y, -delta.x, 0).normalize();
          direction.z = 0.48;
        }
      }
    }
    if (row.kind === 'position' && row.marks.length === 1 && !longest) direction.set(1.4, 1.2, 0.7);
    if (row.kind === 'offset') direction.set(0.55, -1, 0.88);
    if (row.kind === 'panel') direction.set(1.35, -0.53, 0.8);
    if (row.kind === 'panel') middle.z += 255;
    if (row.kind === 'position' && row.marks.length === 1 && !longest) middle.z -= 55;
    const spanRadius =
      row.kind === 'panel'
        ? 535
        : row.kind === 'clamp'
          ? 280
          : row.kind === 'position'
            ? 265
            : row.kind === 'offset'
              ? 540
              : 450;
    const extent = Math.max(spanRadius, span.length() * 0.66);
    const scale = new Vector3().setFromMatrixScale(m).x;
    const distance = (extent * scale) / (Math.tan((camera.fov * Math.PI) / 360) * Math.min(1, camera.aspect));
    viewer.cameraFlight.cancel();
    controls.target.copy(middle.applyMatrix4(m));
    camera.up.set(0, 0, 1).transformDirection(m);
    camera.position.copy(controls.target).addScaledVector(direction.transformDirection(m), distance);
    camera.lookAt(controls.target);
    controls.update();
    viewer.requestRender?.();
  }
  return () => {
    viewer.cameraFlight.cancel();
    camera.up.copy(snapshot.up);
    controls.target.copy(snapshot.target);
    camera.position.copy(snapshot.position);
    camera.lookAt(controls.target);
    controls.update();
    viewer.requestRender?.();
    if (
      scene.selectedObjectIds.length === selected.length &&
      scene.selectedObjectIds.every((k) => selected.includes(k))
    ) {
      scene.setObjectsSelected(ids, false);
      if (prior.length) scene.setObjectsSelected(prior, true);
    }
  };
}

// 专用只读 SVG 叠层。跟随 DTX 实际变换，避免把场景重心偏移重复应用到毫米端点。
export function supportOverlay(v: DtxCompatViewer, container: HTMLElement | null, row: DisplayRow) {
  const host = container ?? v.__dtxViewer.renderer.domElement.parentElement;
  if (!host) throw Error('三维视口未就绪');
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.dataset.supportOverlay = 'true';
  svg.setAttribute('aria-hidden', 'true');
  svg.style.cssText =
    'position:absolute;inset:0;width:100%;height:100%;overflow:hidden;pointer-events:none;z-index:4';
  host.append(svg);
  const shapes = row.marks.map((mark) => {
    const g = document.createElementNS(ns, 'g');
    svg.append(g);
    const make = <K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string>) => {
      const el = document.createElementNS(ns, name);
      for (const [k, val] of Object.entries(attrs)) el.setAttribute(k, val);
      g.append(el);
      return el;
    };
    const color = mark.review ? '#9e4900' : '#006454';
    const path = make('path', {
      stroke: color,
      'stroke-width': '2.5',
      fill: 'none',
      'stroke-dasharray': mark.review ? '7 4' : 'none',
    });
    const dots = [0, 1].map(() => make('circle', { r: '4.5', fill: color, stroke: '#fff', 'stroke-width': '2' }));
    if (!mark.b) dots[1]!.style.display = 'none';
    const bg = make('rect', { fill: mark.review ? '#fff3d9' : '#e2fff6', stroke: color, rx: '5', height: '25' });
    const text = make('text', {
      fill: color,
      'font-size': '13',
      'font-weight': '650',
      'text-anchor': 'middle',
      'dominant-baseline': 'central',
    });
    text.textContent = (mark.review ? '待复核 · ' : '') + mark.label;
    const width = Math.ceil(text.getComputedTextLength()) + 18;
    bg.setAttribute('width', String(width));
    return { mark, g, path, dots, bg, text, width };
  });
  let raf = 0,
    signature = '';
  function paint() {
    if (!svg.isConnected) return;
    raf = requestAnimationFrame(paint);
    const w = host!.clientWidth,
      h = host!.clientHeight,
      cam = v.__dtxViewer.camera,
      m = v.__dtxLayer.getGlobalModelMatrix();
    const sig = [w, h, ...m.elements, ...cam.matrixWorldInverse.elements, ...cam.projectionMatrix.elements].join(
      ',',
    );
    if (!w || !h || signature === sig) return;
    signature = sig;
    const project = (p: Point) => {
      const q = mm(p).applyMatrix4(m).project(cam);
      return { x: ((q.x + 1) * w) / 2, y: ((1 - q.y) * h) / 2, z: q.z };
    };
    const used: { x: number; y: number; w: number }[] = [];
    for (const { mark, g, path, dots, bg, text, width } of shapes) {
      const a = project(mark.a),
        b = mark.b ? project(mark.b) : a;
      if (
        [a, b].some((p) => !Number.isFinite(p.x + p.y + p.z) || p.z < -1 || p.z > 1) ||
        Math.max(a.x, b.x) < 0 ||
        Math.max(a.y, b.y) < 0 ||
        Math.min(a.x, b.x) > w ||
        Math.min(a.y, b.y) > h
      ) {
        g.style.display = 'none';
        continue;
      }
      g.style.display = '';
      const x = Math.max(width / 2 + 4, Math.min(w - width / 2 - 4, (a.x + b.x) / 2 + (mark.b ? 0 : 48)));
      let y = Math.max(17, Math.min(h - 17, (a.y + b.y) / 2 - 32));
      while (used.some((t) => Math.abs(t.y - y) < 28 && Math.abs(t.x - x) < (width + t.w) / 2 + 5) && y < h - 46)
        y += 29;
      used.push({ x, y, w: width });
      path.setAttribute(
        'd',
        'M ' +
          a.x +
          ' ' +
          a.y +
          ' L ' +
          b.x +
          ' ' +
          b.y +
          ' M ' +
          (a.x + b.x) / 2 +
          ' ' +
          (a.y + b.y) / 2 +
          ' L ' +
          x +
          ' ' +
          y,
      );
      [a, b].forEach((p, i) => {
        dots[i]!.setAttribute('cx', String(p.x));
        dots[i]!.setAttribute('cy', String(p.y));
      });
      bg.setAttribute('x', String(x - width / 2));
      bg.setAttribute('y', String(y - 12.5));
      text.setAttribute('x', String(x));
      text.setAttribute('y', String(y));
    }
  }
  paint();
  return () => {
    cancelAnimationFrame(raf);
    svg.remove();
  };
}
