import { intervalInQuad } from '../geometry/inkQuad';
import {
  convexHull, rectPolygonOverlapArea, segmentLengthInsideRect, segmentsCross, type ScreenSegment,
} from '../geometry/obstacleGeometry';
import { MIN_PIPE_SPAN_PX, projectPipeSegment, type PipeProjection } from '../geometry/pipeProjection';
import { makeFilledSceneArrow, makeSceneLine, projectSceneVertex, sceneGlyph, sceneVertexAtScreen } from '../geometry/sceneGeometry';
import { rectsOverlap } from '../geometry/screenGeometry';
import { add2, dot2, scale2, sub2 } from '../vec';

import { emptyLayout } from './linear';
import { labelsOf, onScreen, strokesOf, touches, type Context, type Input } from './shared/pipeGeometry';
import { projectLayoutSnapshot } from './shared/projectLayoutSnapshot';
import { rectCorners } from './shared/screen';

import type {
  ExplicitDimension3dInput, LayoutObstacleSource, LayoutResult, ScenePrimitive, ScreenRect, Vec2, Vec3,
} from '../types';

type Reading = PipeProjection & {
  id: string; spec: ExplicitDimension3dInput; text: string;
  axis: Vec2; radius: number; rank: number;
};
type Space = { labels: ScreenRect[]; strokes: ScreenSegment[] };

// Shared witness lines can meet a baseline at the measured end. Only reject
// a crossing that is interior to both strokes, not a joint in a chain.
function crossesInside(a: ScreenSegment, b: ScreenSegment): boolean {
  if (!segmentsCross(a, b)) return false;
  const u = sub2(a.to, a.from), v = sub2(b.to, b.from), d = sub2(b.from, a.from);
  const det = u[0] * v[1] - u[1] * v[0];
  const t = (d[0] * v[1] - d[1] * v[0]) / det;
  const z = (d[0] * u[1] - d[1] * u[0]) / det;
  return Math.min(t, 1 - t) * length(u) > 3 && Math.min(z, 1 - z) * length(v) > 3;
}
type Proposal = { layout: LayoutResult; score: number; space: Space };

const length = (v: Vec2) => Math.hypot(v[0], v[1]);
const offset = (p: Vec2, direction: Vec2, delta: number) => add2(p, scale2(direction, delta));

function reading(input: Input, ctx: Context, rank: number, projection?: PipeProjection): Reading | undefined {
  if (!('dimension3d' in input) || !input.dimension3d || !input.formattedLabel) return;
  const spec = input.dimension3d;
  const segment = projection ?? projectPipeSegment(spec, ctx.projector);
  if (!segment) return;
  const { a, b, span, at } = segment;
  const radius = spec.surfaceM / ctx.projector.worldPerPixelAt(at);
  const axis: Vec2 = span > 0 ? scale2(sub2(b, a), 1 / span) : [1, 0];
  return { ...segment, id: input.id, spec, text: input.formattedLabel, axis, radius, rank };
}

// The clipped point is never a new measurement endpoint.
function readingGlyphs(r: Reading, center: Vec2, height: number, angle: number, role: string, ctx: Context) {
  const whole = r.cutStart && r.cutEnd;
  const label = whole ? ctx.font.getWidth(height, '整段') + 10 : 0;
  const along: Vec2 = [Math.cos(angle), Math.sin(angle)];
  const glyph = (text: string, shift: number) => sceneGlyph(text,
    sceneVertexAtScreen(r.at, offset(center, along, shift), ctx.projector), height, role, angle, undefined, true);
  const runs = [glyph(r.text, label / 2)];
  if (whole) runs.push(glyph('整段', -(ctx.font.getWidth(height, r.text) + 10) / 2));
  return runs;
}

function widthOf(r: Reading, height: number, ctx: Context) {
  return ctx.font.getWidth(height, r.text) + (r.cutStart && r.cutEnd ? ctx.font.getWidth(height, '整段') + 10 : 0);
}

function singleLeader(r: Reading, height: number, role: string, ctx: Context, viewport: ScreenRect, space: Space) {
  const tip = scale2(add2(r.a, r.b), 0.5);
  const width = widthOf(r, height, ctx);
  const at = (pos: Vec2) => sceneVertexAtScreen(r.at, pos, ctx.projector);
  for (const gap of [32, 64, 100, 148]) {
    for (const dy of [-1, 1]) for (const dx of [1, -1]) {
      const end: Vec2 = [tip[0] + dx * gap, tip[1] + dy * gap];
      const center: Vec2 = [end[0] + dx * (width / 2 + 9), end[1]];
      const scene = [
        makeSceneLine(at(tip), at(end), 'leader', role),
        makeFilledSceneArrow(at(tip), sub2(end, tip), 10, 15, role),
        ...readingGlyphs(r, center, height, 0, role, ctx),
      ];
      const layout = projectLayoutSnapshot({ ...emptyLayout(r.id, true, r.text), scenePrimitives: scene }, ctx);
      const box = layout.labelBounds;
      if (!box.width || !onScreen(box, viewport) || space.labels.some(b => rectsOverlap(b, box)
        || segmentLengthInsideRect({ from: tip, to: end }, b))) continue;
      if (space.strokes.some(line => segmentLengthInsideRect(line, box)
        || crossesInside({ from: tip, to: end }, line))) continue;
      return layout;
    }
  }
  return emptyLayout(r.id, true, r.text, 'pipe-density');
}

// Group only adjacent endpoints. Two nearby parallel branches must never share a baseline.
function groupRows(rows: Reading[]) {
  const pending = new Set(rows);
  const groups: Reading[][] = [];
  for (const first of pending) {
    const group = [first];
    pending.delete(first);
    for (const row of group) {
      for (const other of pending) {
        if (Math.abs(dot2(first.axis, other.axis)) < 0.985) continue;
        if (row.chainId && other.chainId && row.chainId !== other.chainId) continue;
        if (row.chainId && row.chainId === other.chainId && row.chainSeq != null && other.chainSeq != null
          && Math.abs(row.chainSeq - other.chainSeq) > 1) continue;
        const adjacent = [row.spec.from, row.spec.to].some(point =>
          [other.spec.from, other.spec.to].some(p => Math.hypot(p[0] - point[0], p[1] - point[1], p[2] - point[2]) < 1e-4));
        if (!adjacent) continue;
        group.push(other);
        pending.delete(other);
      }
    }
    groups.push(group.sort((a, b) => a.rank === 0 || b.rank === 0 ? a.rank - b.rank
      : (a.chainSeq ?? a.rank) - (b.chainSeq ?? b.rank) || a.rank - b.rank));
  }
  return groups;
}

function modelFootprints(rows: Reading[], ctx: Context, obstacles?: LayoutObstacleSource) {
  if (!rows.length || !obstacles?.query) return [];
  const points = rows.flatMap(r => [r.spec.from, r.spec.to]);
  const margin = Math.max(...points.map(p => ctx.projector.worldPerPixelAt(p))) * 180;
  const limit = (sign: number): Vec3 => {
    const bound = (i: number) => sign * (Math.max(...points.map(p => sign * p[i]!)) + margin);
    return [bound(0), bound(1), bound(2)];
  };
  return obstacles.query({ min: limit(-1), max: limit(1) }).map(box => convexHull(box.corners
    .map(p => ctx.projector.project(p)).filter(p => p.depth >= -1 && p.depth <= 1)
    .map(({ x, y }): Vec2 => [x, y]))).filter(poly => poly.length >= 3);
}

/** Screen offsets hang from each measured end. The source points and the text never change. */
function propose(
  r: Reading, axis: Vec2, normal: Vec2, level: number, height: number, role: string,
  ctx: Context, viewport: ScreenRect, space: Space, bodies: ReturnType<typeof modelFootprints>,
): Proposal | undefined {
  const { text, a, b } = r;
  const sign = Math.sign(dot2(r.axis, axis));
  const along = scale2(axis, sign);
  const p = offset(a, normal, level - dot2(a, normal));
  const q = offset(b, normal, level - dot2(b, normal));
  const width = widthOf(r, height, ctx);
  const arrow = Math.min(height * 0.65, 13);
  const outside = length(sub2(q, p)) < width + 2 * arrow + 10;
  const start = sceneVertexAtScreen(r.start, p, ctx.projector);
  const end = sceneVertexAtScreen(r.end, q, ctx.projector);
  const base: ScenePrimitive[] = [makeSceneLine(start, end, 'dimension', role)];
  for (const [at, original, tip, direction, cut] of [
    [r.start, a, p, 1, r.cutStart], [r.end, b, q, -1, r.cutEnd],
  ] as const) {
    if (cut) {
      const toward = scale2(along, direction);
      for (const gap of [8, 14]) {
        const mid = offset(tip, toward, gap);
        base.push(makeSceneLine(
          sceneVertexAtScreen(at, offset(offset(mid, normal, -5), toward, -3), ctx.projector),
          sceneVertexAtScreen(at, offset(offset(mid, normal, 5), toward, 3), ctx.projector), 'dimension', role));
      }
      continue;
    }
    const point = sceneVertexAtScreen(at, tip, ctx.projector);
    if (role === 'pipe-selected') {
      base.push({
        kind: 'scene-marker', at: sceneVertexAtScreen(at, original, ctx.projector),
        shape: 'circle', radiusPx: 4, part: 'pipe-endpoint', styleRole: role,
      });
    }
    const inset = Math.min(r.radius + 3, Math.max(0, dot2(sub2(tip, original), normal) - 24));
    base.push(makeSceneLine(sceneVertexAtScreen(at, offset(original, normal, inset), ctx.projector),
      sceneVertexAtScreen(at, offset(tip, normal, 6), ctx.projector), 'extension', role));
    base.push(makeFilledSceneArrow(point, scale2(along, direction * (outside ? -1 : 1)), arrow, 15, role));
    if (outside) base.push(makeSceneLine(point,
      sceneVertexAtScreen(at, offset(tip, along, -direction * (arrow + 8)), ctx.projector), 'dimension', role));
  }
  // Reject an obstructed baseline once, before trying every text position.
  for (const item of base) {
    if (!space.strokes.length && !space.labels.length) break;
    if (item.kind !== 'scene-line') continue;
    const line = { from: projectSceneVertex(item.from, ctx.projector), to: projectSceneVertex(item.to, ctx.projector) };
    if (space.strokes.some(other => crossesInside(line, other))
      || space.labels.some(box => segmentLengthInsideRect(line, box))) return;
  }
  // Under perspective the midpoint of the projected endpoints may be well
  // outside the viewport even when the measured pipe fills the screen.
  const interval = intervalInQuad({ from: p, to: q }, rectCorners(viewport), 0);
  if (!interval) return;
  const projected = sub2(q, p);
  const mid = add2(p, scale2(projected, (interval[0] + interval[1]) / 2));
  const rotation = Math.atan2(axis[1], axis[0]);
  const gap = height * 0.95 + 5;
  const options: { at: Vec2; angle: number; leader?: Vec2 }[] = [];
  if (!outside) {
    const visibleLength = length(projected) * (interval[1] - interval[0]);
    for (const t of [0, 0.18, -0.18]) {
      options.push({ at: offset(offset(mid, along, visibleLength * t), normal, gap), angle: rotation });
    }
  }
  for (const [tip, dir] of [[q, 1], [p, -1]] as const) {
    const extension = offset(tip, along, dir * (arrow + width / 2 + 6));
    options.push({ at: offset(extension, normal, gap), angle: rotation, leader: outside ? undefined : tip });
  }
  if (outside || interval[0] > 0 || interval[1] < 1) {
    const foot = offset(p, along, Math.max(0, Math.min(length(sub2(p, q)),
      dot2(sub2([viewport.width / 2, viewport.height / 2], p), along))));
    for (const dx of [0, width / 2 + 15, -width / 2 - 15]) {
      const at = offset(foot, normal, gap + 30);
      options.push({ at: [at[0] + dx, at[1]], angle: 0, leader: foot });
    }
  }
  let best: Proposal | undefined;
  for (const [index, placement] of options.entries()) {
    const { at, angle, leader } = placement;
    const anchor = r.at;
    const scene = base.slice();
    if (leader) {
      const delta = sub2(at, leader);
      const tail = offset(at, delta, -Math.min(0.9, (height + 6) / length(delta)));
      if (space.strokes.some(line => crossesInside({ from: leader, to: tail }, line))) continue;
      scene.push(makeSceneLine(sceneVertexAtScreen(anchor, leader, ctx.projector),
        sceneVertexAtScreen(anchor, tail, ctx.projector), 'leader', role));
    }
    scene.push(...readingGlyphs(r, at, height, angle, role, ctx));
    const layout = projectLayoutSnapshot({
      ...emptyLayout(r.id, true, text), scenePrimitives: scene,
    }, ctx);
    const box = layout.labelBounds;
    if (!onScreen(box, viewport) || !box.width || space.labels.some(o => rectsOverlap(o, box))) continue;
    const strokes = [...strokesOf(layout)];
    if (strokes.some(line => space.labels.some(o => segmentLengthInsideRect(line, o)))) continue;
    if (space.strokes.some(line => segmentLengthInsideRect(line, box))) continue;
    // A rotated glyph's bounding rectangle can contain its own shaft. Test its ink frame.
    const occupied = labelsOf(layout, ctx);
    if (!occupied.length || occupied.some(label => strokes.some(line => touches(line, label, 2)))) continue;
    const covered = bodies.reduce((area, polygon) => area + rectPolygonOverlapArea(box, polygon), 0);
    const score = index * 5 + 100 * covered / (box.width * box.height);
    if (!best || score < best.score) best = { layout, score, space: {
      labels: [...space.labels, box], strokes: [...space.strokes, ...strokes],
    } };
    if (!score || (best && best.score <= (index + 1) * 5)) break;
  }
  return best;
}

export function focusedPipeRows(
  inputs: readonly Input[], priority: readonly string[], layouts: readonly LayoutResult[],
  ctx: Context, viewport: ScreenRect, single: boolean, obstacles?: LayoutObstacleSource,
  projections?: ReadonlyMap<string, PipeProjection>,
): readonly LayoutResult[] {
  const indices = new Map(inputs.map((r, i) => [r.id, i]));
  const rows: Reading[] = [];
  for (const [rank, id] of priority.entries()) {
    const i = indices.get(id);
    if (i === undefined) continue;
    const row = reading(inputs[i]!, ctx, rank, projections?.get(id));
    if (row) rows.push(row);
  }
  if (!rows.length) return layouts;

  const output = [...layouts];
  let space: Space = { labels: [...(obstacles?.overlays?.() ?? [])], strokes: [] };
  const pendingRows = new Set(rows.map(row => row.id));
  for (const item of layouts) {
    if (pendingRows.has(item.dimensionId)) continue;
    if (item.labelBounds.width) space.labels.push(item.labelBounds);
    space.strokes.push(...strokesOf(item));
  }
  const height = single ? 21 : 16;
  const role = single ? 'pipe-selected' : 'pipe';
  // An explicit engineering filter can keep several short dimensions.
  // Reserve each accepted callout before placing another in the same frame.
  const regular = rows.filter(row => row.span >= MIN_PIPE_SPAN_PX);
  for (const row of rows) {
    if (row.span >= MIN_PIPE_SPAN_PX) continue;
    const layout = singleLeader(row, height, role, ctx, viewport, space);
    output[indices.get(row.id)!] = layout;
    if (!layout.primitives.length) continue;
    space.labels.push(layout.labelBounds);
    space.strokes.push(...strokesOf(layout));
  }
  if (!regular.length) return output;
  const bodies = modelFootprints(regular, ctx, obstacles);
  for (const group of groupRows(regular)) {
    const first = group[0]!;
    const axis = first.axis[0] < -1e-6 || (Math.abs(first.axis[0]) < 1e-6 && first.axis[1] > 0)
      ? scale2(first.axis, -1) : first.axis;

    let best: { items: LayoutResult[]; score: number; space: Space } | undefined;
    for (const extra of [0, 32, 66, 108]) {
      for (const side of [1, -1]) {
        const normal: Vec2 = [axis[1] * side, -axis[0] * side];
        const level = Math.max(...group.map(row => Math.max(dot2(row.a, normal), dot2(row.b, normal)) + row.radius))
          + (single ? 52 : 40) + extra;
        let score = extra * 0.25;
        let slot = space;
        const items: LayoutResult[] = [];
        for (const r of group) {
          const candidate = propose(r, axis, normal, level, height, role, ctx, viewport, slot, bodies);
          if (!candidate) {
            if (r.rank === 0) break;
            continue;
          }
          items.push(candidate.layout);
          score += candidate.score;
          slot = candidate.space;
        }
        if (items.length && (!best || items.length > best.items.length || (items.length === best.items.length && score < best.score))) {
          best = { items, score, space: slot };
        }
      }
      if (best?.items.length === group.length && best.score <= extra * 0.25 + 8) break;
    }
    // Large pipe surfaces can fill the viewport at close range. Only if the
    // outside row has no fit, draw a shorter extension over the model.
    if (!best?.items.length && !output.some(item => priority.includes(item.dimensionId) && item.primitives.length)) {
      const r = first;
      for (const side of [1, -1]) {
        const normal: Vec2 = [axis[1] * side, -axis[0] * side];
        const level = Math.max(dot2(r.a, normal), dot2(r.b, normal)) + 48;
        const candidate = propose(r, axis, normal, level, height, role, ctx, viewport, space, bodies);
        if (candidate && (!best?.items.length || candidate.score < best.score)) {
          best = { items: [candidate.layout], score: candidate.score, space: candidate.space };
        }
      }
    }
    if (!best?.items.length && first.rank === 0) {
      const fallback = singleLeader(first, height, role, ctx, viewport, space);
      if (fallback.primitives.length) {
        best = { items: [fallback], score: 0, space: {
          labels: [...space.labels, fallback.labelBounds], strokes: [...space.strokes, ...strokesOf(fallback)],
        } };
      }
    }
    if (best) space = best.space;
    for (const row of group) {
      output[indices.get(row.id)!] = best?.items.find(item => item.dimensionId === row.id)
        ?? emptyLayout(row.id, true, row.text, 'pipe-density');
    }
  }
  return output;
}
