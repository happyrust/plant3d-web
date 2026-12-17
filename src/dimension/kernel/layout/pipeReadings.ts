import { glyphQuad, glyphStrokes, inkInterval, intervalInQuad } from '../geometry/inkQuad';
import { polygonBounds } from '../geometry/obstacleGeometry';
import {
  isSceneVertexVisible, makeSceneLine, projectSceneVertex, sceneGlyph, sceneVertex, sceneVertexAtScreen,
} from '../geometry/sceneGeometry';
import { expandRect, makeCenteredGlyphRun, rectsOverlap } from '../geometry/screenGeometry';
import { length3, lerp3, sub3 } from '../vec';

import {
  blocks, labelsOf, noteOffsets, onScreen, touches,
  type Context, type Input, type Label,
} from './shared/pipeGeometry';
import { projectLayoutSnapshot } from './shared/projectLayoutSnapshot';

import type { pipeObstacles } from './pipeObstacles';
import type { LayoutResult, SceneGlyphRun, SceneVertex, ScreenGlyphRun, ScreenRect, Vec2 } from '../types';

type Grid = ReturnType<typeof pipeObstacles>;

// Measure the projected width of one cap-height unit perpendicular to the
// vertical strokes. At less than four stroke widths the counters of 8 close up.
function compressed(glyph: ScreenGlyphRun, ctx: Context) {
  if (!glyph.perspective) return false;
  const [o, x, , y] = glyph.perspective;
  const area = Math.abs((x[0] - o[0]) * (y[1] - o[1]) - (x[1] - o[1]) * (y[0] - o[0]));
  return area < glyph.capHeightPx * 4 * ctx.theme.dimension3d.textStrokeWidthPx;
}

function intersectsInk(label: Label, grid: Grid, ctx: Context) {
  if (!label.glyph) return false;
  for (const { owner, stroke, canCut, managed } of grid.strokes.near(expandRect(label.bounds, grid.width))) {
    if (!grid.current.has(owner) || (!managed && stroke.part === 'dimension')) continue;
    if (!touches(stroke, label, grid.width)) continue;
    const cuttable = canCut && (owner !== label.owner || stroke.part === 'extension');
    if (cuttable && !blocks(stroke, label, grid.pad, ctx)) continue;
    const ink = label.ink ??= glyphStrokes(ctx.font, label.glyph);
    const face = stroke.face;
    if (face ? ink.some(line => intervalInQuad(line, face, ctx.theme.dimension3d.textStrokeWidthPx / 2))
      : inkInterval(stroke, ink, grid.width)) return true;
  }
  return false;
}

// The dimension shaft comes first. Outside arrows have a tail at each end.
function leaderFeet(layout: LayoutResult, glyph: SceneGlyphRun): SceneVertex[] {
  const lines = layout.scenePrimitives.filter(p => p.kind === 'scene-line');
  const leader = lines.find(line => line.part === 'leader');
  if (leader) return [leader.from];
  const [shaft, ...tails] = lines.filter(line => line.part === 'dimension');
  if (!shaft) return [];
  const feet = tails.map(tail => tail.to);
  const distance = (v: SceneVertex) => length3(sub3(v.anchor, glyph.at.anchor));
  feet.sort((a, b) => distance(a) - distance(b));
  for (const t of [0.5, 0.25, 0.75]) feet.push(sceneVertex(lerp3(shaft.from.anchor, shaft.to.anchor, t)));
  return feet;
}

function relocate(label: Label, grid: Grid, ctx: Context, viewport: ScreenRect, moving?: Set<LayoutResult>) {
  const { owner, bounds, glyph } = label;
  const source = owner.scenePrimitives.find(p => p.kind === 'scene-glyph-run');
  const initial = owner.derived.declutter;
  if (!glyph || !source || !initial) return;
  const feet = leaderFeet(owner, source)
    .filter(vertex => isSceneVertexVisible(vertex, ctx.projector))
    .map(vertex => ({ vertex, from: projectSceneVertex(vertex, ctx.projector) }));
  if (!feet.length) return;
  const height = Math.min(ctx.theme.sourceTextHeightMaxPx, Math.max(ctx.theme.dimension3d.textFloorPx, glyph.capHeightPx));
  const angle = moving ? 0 : glyph.rotationRad ?? 0;
  const flat = makeCenteredGlyphRun(ctx.font, glyph.text, [0, 0], height, glyph.styleRole);
  const shape = glyphQuad({ ...flat, rotationRad: angle, rotationCenter: [0, 0], unrotatedBounds: flat.bounds }, ctx.font);
  const local = polygonBounds(shape);
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  for (const [dx, dy] of noteOffsets(height, angle, moving ? 42 : 15)) {
    const x = cx + dx, y = cy + dy;
    const box = { ...local, x: x + local.x, y: y + local.y };
    if (!onScreen(expandRect(box, ctx.theme.labelPaddingPx / 2), viewport)) continue;
    const shift = (v: Vec2): Vec2 => [v[0] + x, v[1] + y];
    const quad = [shift(shape[0]), shift(shape[1]), shift(shape[2]), shift(shape[3])] as const;
    if (grid.occupied({ owner, quad, bounds: box })) continue;
    for (const { vertex, from } of feet) {
      const span = intervalInQuad({ from, to: [x, y] }, quad, grid.pad);
      if (!span || span[0] <= 0) continue;
      const to: Vec2 = [from[0] + span[0] * (x - from[0]), from[1] + span[0] * (y - from[1])];
      const at = (p: Vec2) => sceneVertexAtScreen(vertex.anchor, p, ctx.projector);
      const leader = makeSceneLine(vertex, at(to), 'leader', glyph.styleRole);
      if (grid.crossesReading({ from, to, part: 'leader', source: leader }, owner, moving)) continue;
      const scene = owner.scenePrimitives.filter(p => p !== source && !(p.kind === 'scene-line' && p.part === 'leader'));
      scene.push(leader, sceneGlyph(glyph.text, at([x, y]), height, glyph.styleRole, angle, source.tone, true));
      const shiftPx: Vec2 = [(initial.shiftPx?.[0] ?? 0) + dx, (initial.shiftPx?.[1] ?? 0) + dy];
      const derived = { ...owner.derived, declutter: { ...initial, quad, shiftPx } };
      return projectLayoutSnapshot({ ...owner, derived, scenePrimitives: scene }, ctx);
    }
  }
}

/** Final pass for otherwise unreadable values. A detached reading stays on
 * its shaft's anchor through camera motion. Keep entire compound rows intact. */
export function separatePipeReadings(inputs: readonly Input[], grid: Grid, ctx: Context, viewport: ScreenRect) {
  const { layouts, byId, replace } = grid;
  const parents = new Set<string>();
  for (const layout of layouts) {
    const parent = layout.derived.declutter?.parentId;
    if (parent && layout.primitives.length) parents.add(parent);
  }
  const pending: number[] = [];
  const narrow: number[] = [];
  for (const [i, input] of inputs.entries()) {
    if (!('pipe3d' in input) || input.pipe3d !== 'dimension' || !input.dimension3d) continue;
    const layout = layouts[i]!;
    if (!layout.primitives.length || parents.has(layout.dimensionId) || !rectsOverlap(layout.labelBounds, viewport)) continue;
    const label = labelsOf(layout, ctx)[0];
    if (!label?.glyph) continue;
    if (!onScreen(label.bounds, viewport) || intersectsInk(label, grid, ctx)
      || grid.labelsTouch(layout, new Set([layout]))) pending.push(i);
    else if (compressed(label.glyph, ctx)) narrow.push(i);
  }
  // A leader may leave through another reading only if that reading
  // will move too. Retry without borrowing space if the batch cannot fit.
  const originals = new Map(pending.sort(byId).map(i => [i, layouts[i]!]));
  const moving = new Set(originals.values());
  let borrowed = false;
  for (const [i, original] of originals) {
    moving.delete(original);
    const label = labelsOf(original, ctx)[0]!;
    let next = relocate(label, grid, ctx, viewport);
    if (!next) {
      next = relocate(label, grid, ctx, viewport, moving);
      if (next && moving.size) borrowed = true;
    }
    if (next) replace(i, next);
  }
  if (borrowed && pending.some(i => layouts[i] === originals.get(i))) {
    for (const [i, original] of originals) if (layouts[i] !== original) replace(i, original);
    for (const i of pending) {
      const label = labelsOf(layouts[i]!, ctx)[0]!;
      const next = relocate(label, grid, ctx, viewport) ?? relocate(label, grid, ctx, viewport, new Set());
      if (next) replace(i, next);
    }
  }
  for (const i of narrow.sort(byId)) {
    const next = relocate(labelsOf(layouts[i]!, ctx)[0]!, grid, ctx, viewport);
    if (next) replace(i, next);
  }
}
