import { intervalInQuad } from '../geometry/inkQuad';
import { segmentsCross, type ScreenSegment } from '../geometry/obstacleGeometry';
import { isClippedPrimitive, sceneVertex, sceneVertexAtScreen } from '../geometry/sceneGeometry';
import { expandRect, rectsOverlap } from '../geometry/screenGeometry';
import { EPSILON, lerp3 } from '../vec';

import {
  allowsPipeCuts, canOpenGap, inkPadding, labelsOf, leaderInkInterval, projectedItems, screenIndex,
  strokeBounds, strokePadding, touches, withConflicts,
  type Context, type Input, type Label,
} from './shared/pipeGeometry';
import { projectLayoutSnapshot } from './shared/projectLayoutSnapshot';

import type { LayoutResult, SceneLine, ScenePrimitive, SceneVertex, ScreenLine, ScreenRect, Vec2 } from '../types';

/** Billboard leaders share a single anchor. World strokes use interpolated NDC depth. */
function cutVertex(line: SceneLine, screen: ScreenLine, t: number, { projector }: Context): SceneVertex {
  const point: Vec2 = [
    screen.from[0] + t * (screen.to[0] - screen.from[0]),
    screen.from[1] + t * (screen.to[1] - screen.from[1]),
  ];
  const { from, to } = line;
  if (from.anchor === to.anchor) return sceneVertexAtScreen(from.anchor, point, projector);
  if (from.offsetPx[0] || from.offsetPx[1] || to.offsetPx[0] || to.offsetPx[1]) {
    return sceneVertexAtScreen(lerp3(from.anchor, to.anchor, t), point, projector);
  }
  const near = projector.project(from.anchor).depth;
  const far = projector.project(to.anchor).depth;
  const anchor = projector.unproject({ x: point[0], y: point[1], depth: near + t * (far - near) });
  return anchor.every(Number.isFinite)
    ? sceneVertex(anchor)
    : sceneVertexAtScreen(lerp3(from.anchor, to.anchor, t), point, projector);
}

/** A small drafting break separates two leaders only when neither tag
 * could move. Leave the shorter line intact and protect both endpoints. */
function leaderGaps(
  inputs: readonly Input[], layouts: readonly LayoutResult[], pad: number, viewport: ScreenRect,
) {
  type Ray = ScreenSegment & { id: string; length: number; line: ScreenLine };
  const rays = screenIndex<Ray>(viewport);
  const gaps = new Map<ScreenLine, (readonly [number, number])[]>();
  for (const [i, input] of inputs.entries()) {
    if (!('pipe3d' in input) || input.pipe3d !== 'tag') continue;
    for (const line of layouts[i]!.primitives) {
      if (line.kind !== 'line' || line.part !== 'leader' || isClippedPrimitive(line)) continue;
      const { from, to } = line;
      const bounds = strokeBounds(line);
      const current = { id: input.id, from, to, line, length: Math.hypot(to[0] - from[0], to[1] - from[1]) };
      for (const previous of rays.near(bounds)) {
        if (!segmentsCross(current, previous)) continue;
        const longer = current.length > previous.length
          || (current.length === previous.length && current.id > previous.id);
        split(longer ? current : previous, longer ? previous : current);
      }
      rays.add(current, bounds);
    }
  }
  return gaps;

  function split(a: Ray, b: Ray) {
    const ax = a.to[0] - a.from[0], ay = a.to[1] - a.from[1];
    const bx = b.to[0] - b.from[0], by = b.to[1] - b.from[1];
    const dx = b.from[0] - a.from[0], dy = b.from[1] - a.from[1];
    const det = ax * by - ay * bx;
    if (Math.abs(det) < EPSILON) return;
    const t = (dx * by - dy * bx) / det;
    const u = (dx * ay - dy * ax) / det;
    const x = a.from[0] + t * ax, y = a.from[1] + t * ay;
    if (x < viewport.x || x > viewport.x + viewport.width || y < viewport.y || y > viewport.y + viewport.height) return;
    // Project the clearance onto the line, capping the gap at shallow angles.
    const gap = pad * Math.min(2, a.length * b.length / Math.abs(det));
    const ray = Math.min(t, 1 - t) * a.length > gap + pad ? a : b;
    const at = ray === a ? t : u;
    if (Math.min(at, 1 - at) * ray.length <= gap + pad) return;
    const cuts = gaps.get(ray.line) ?? [];
    cuts.push([at - gap / ray.length, at + gap / ray.length]);
    gaps.set(ray.line, cuts);
  }
}

/** Break only interior spans. Never erase a tip, target, complete short line or arrow. */
export function clearPipeText(
  inputs: readonly Input[], layouts: readonly LayoutResult[], ctx: Context, viewport: ScreenRect,
): readonly LayoutResult[] {
  const labels = screenIndex<Label>(viewport);
  const pad = inkPadding(ctx);
  const width = strokePadding(ctx);
  const gaps = leaderGaps(inputs, layouts, pad, viewport);
  for (const owner of layouts) {
    for (const label of labelsOf(owner, ctx)) {
      if (rectsOverlap(label.bounds, viewport)) labels.add(label, expandRect(label.bounds, pad));
    }
  }
  return layouts.map((layout, i) => {
    const input = inputs[i]!;
    if (!('pipe3d' in input) || !input.pipe3d || !layout.primitives.length) return layout;
    const conflicts = new Set(layout.derived.pipeConflicts);
    const scene: ScenePrimitive[] = [];
    for (const { item, screen: line, stroke } of projectedItems(layout)) {
      if (stroke?.part === 'arrow') {
        for (const label of labels.near(strokeBounds(stroke))) {
          if (label.owner !== layout && touches(stroke, label, 0)) conflicts.add(label.owner.dimensionId);
        }
      }
      if (!stroke?.source || !allowsPipeCuts(input, stroke.part) || item.kind !== 'scene-line' || line.kind !== 'line') {
        scene.push(item);
        continue;
      }
      const cuts: (readonly [number, number])[] = gaps.get(line) ?? [];
      for (const label of labels.near(strokeBounds(stroke))) {
        // An extension can cross its own value in an oblique view.
        if (label.owner === layout && line.part !== 'extension') continue;
        if (!intervalInQuad(line, label.quad, width)) continue;
        const interval = intervalInQuad(line, label.quad, pad);
        if (!interval) continue;
        if (canOpenGap(stroke.source, interval, ctx)) {
          cuts.push(interval);
          continue;
        }
        // A tag target may be in whitespace inside the text box. Cut at
        // the ink only if both visible ends can still span the clearance.
        if (layout.derived.tag && line.part === 'leader' && label.glyph) {
          const ink = leaderInkInterval(line, label, ctx);
          if (!ink) continue;
          const length = Math.hypot(line.to[0] - line.from[0], line.to[1] - line.from[1]);
          if (Math.min(ink[0], 1 - ink[1]) * length > pad && canOpenGap(stroke.source, ink, ctx)) {
            cuts.push(ink);
            continue;
          }
        }
        conflicts.add(label.owner.dimensionId);
      }
      if (!cuts.length) {
        scene.push(item);
        continue;
      }
      let cursor = 0;
      const span = (start: number, end: number): SceneLine => ({
        ...item,
        from: start === 0 ? item.from : cutVertex(item, line, start, ctx),
        to: end === 1 ? item.to : cutVertex(item, line, end, ctx),
      });
      for (const [start, end] of cuts.sort((a, b) => a[0] - b[0])) {
        if (start > cursor + EPSILON) scene.push(span(cursor, start));
        cursor = Math.max(cursor, end);
      }
      scene.push(span(cursor, 1));
    }
    const result = scene.length === layout.scenePrimitives.length
      ? layout
      : projectLayoutSnapshot({ ...layout, scenePrimitives: scene }, ctx);
    return withConflicts(result, conflicts);
  });
}
