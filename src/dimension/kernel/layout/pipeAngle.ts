import {
  isSceneVertexVisible, makeSceneLine, projectSceneVertex, sceneGlyph, sceneVertexAtScreen,
} from '../geometry/sceneGeometry';
import { expandRect, makeCenteredGlyphRun, rectsOverlap } from '../geometry/screenGeometry';

import { noteOffsets, onScreen, scanViewport, type Context } from './shared/pipeGeometry';
import { projectLayoutSnapshot } from './shared/projectLayoutSnapshot';
import { rectCorners } from './shared/screen';

import type { pipeObstacles } from './pipeObstacles';
import type { LayoutResult, ScreenRect, Vec2 } from '../types';

/** When the projection cannot separate the directions, stack them under
 * the angle. All rows and the leader share one actual vertex on the arc. */
export function compactAngle(
  group: LayoutResult[], ctx: Context, viewport: ScreenRect, grid: ReturnType<typeof pipeObstacles>,
  ignore: Set<LayoutResult>, overlays: readonly ScreenRect[] = [], fillGaps = false,
): LayoutResult[] | undefined {
  const main = group[0]!;
  const arc = main.scenePrimitives.find(p => p.kind === 'scene-path' && p.part === 'dimension');
  if (arc?.kind !== 'scene-path' || !arc.points.length) return;
  const role = arc.styleRole;
  const targets = [0.5, 0.25, 0.75, 0, 1]
    .map(f => arc.points[Math.round((arc.points.length - 1) * f)]!)
    .filter(t => isSceneVertexVisible(t, ctx.projector))
    .map(vertex => ({ vertex, from: projectSceneVertex(vertex, ctx.projector) }))
    .filter(({ from: [x, y] }) => onScreen({ x, y, width: 0, height: 0 }, viewport));
  if (!targets.length) return;

  const pad = ctx.theme.labelPaddingPx;
  const height = ctx.theme.dimension3d.textFloorPx;
  if (group.some(m => m.scenePrimitives.filter(p => p.kind === 'scene-glyph-run').length !== 1)) return;
  const rows = group.map((layout, index) => {
    const source = layout.scenePrimitives.find(p => p.kind === 'scene-glyph-run')!;
    const size = index ? height : Math.max(height, ctx.theme.textHeightPx);
    const glyph = makeCenteredGlyphRun(ctx.font, source.text, [0, 0], size, source.styleRole);
    return { layout, source, size, bounds: glyph.bounds };
  });
  const w = Math.max(...rows.map(r => r.bounds.width)) + pad;
  const h = rows.reduce((sum, r) => sum + r.bounds.height + pad, 0);
  if (w + 2 * pad > viewport.width || h + 2 * pad > viewport.height) return;

  const { from } = targets[0]!;
  // Bound the search on large screens and avoid long leaders on small views.
  const limit = Math.min(42, Math.hypot(viewport.width, viewport.height) / (2 * height));
  function place(box: ScreenRect) {
    const x = box.x + w / 2;
    if (!onScreen(expandRect(box, pad), viewport) || overlays.some(o => rectsOverlap(o, box))) return;
    if (grid.occupied({ owner: main, quad: rectCorners(box), bounds: box }, ignore)) return;
    for (const { vertex, from: [ax, ay] } of targets) {
      const to: Vec2 = [Math.min(box.x + w, Math.max(box.x, ax)), Math.min(box.y + h, Math.max(box.y, ay))];
      if (Math.hypot(to[0] - ax, to[1] - ay) < pad) continue;
      const at = (point: Vec2) => sceneVertexAtScreen(vertex.anchor, point, ctx.projector);
      const leader = makeSceneLine(vertex, at(to), 'leader', role);
      if (grid.crossesReading({ from: [ax, ay], to, part: 'leader', source: leader }, main, ignore)) continue;
      let top = box.y;
      return rows.map(({ layout, source, size, bounds }, index) => {
        const cy = top + (bounds.height + pad) / 2;
        top += bounds.height + pad;
        const scene = layout.scenePrimitives.filter(p => p.kind !== 'scene-glyph-run');
        if (!index) scene.push(leader);
        const glyph = sceneGlyph(source.text, at([x, cy]), size, source.styleRole, 0, source.tone, true);
        const original = layout.derived.declutter!;
        const b = layout.labelBounds;
        const shiftPx: Vec2 = [
          (original.shiftPx?.[0] ?? 0) + x - b.x - b.width / 2,
          (original.shiftPx?.[1] ?? 0) + cy - b.y - b.height / 2,
        ];
        const quad = rectCorners({ ...bounds, x: x - bounds.width / 2, y: cy - bounds.height / 2 });
        const derived = { ...layout.derived, declutter: { ...original, quad, shiftPx } };
        return projectLayoutSnapshot({ ...layout, scenePrimitives: [...scene, glyph], derived }, ctx);
      });
    }
  }

  for (const [dx, dy] of noteOffsets(height, 0, limit)) {
    const placed = place({ x: from[0] + dx - w / 2, y: from[1] + dy - h / 2, width: w, height: h });
    if (placed) return placed;
  }
  if (!fillGaps) return;
  // A long direction can fit between two search rays on a crowded view.
  // For groups still clipped, find the nearest slot including the margins.
  const area = expandRect(viewport, -pad);
  const step = Math.max(height, Math.max(area.width, area.height) / 80);
  let nearest: LayoutResult[] | undefined;
  let distance = Infinity;
  scanViewport(area, { width: w, height: h }, step, (x, y) => {
    const d = Math.hypot(x + w / 2 - from[0], y + h / 2 - from[1]);
    if (d >= distance) return;
    const placed = place({ x, y, width: w, height: h });
    if (placed) {
      nearest = placed;
      distance = d;
    }
  });
  return nearest;
}
