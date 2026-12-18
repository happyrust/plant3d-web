import { intervalInQuad } from '../geometry/inkQuad';
import { makeSceneLine, projectSceneVertex, sceneVertex, sceneVertexAtScreen } from '../geometry/sceneGeometry';
import { expandRect, rectsOverlap } from '../geometry/screenGeometry';

import { convexQuadsOverlap, declutterAlternates, shiftGlyphsInLayout } from './declutterPolicy';
import { pipeObstacles } from './pipeObstacles';
import {
  blocks, inkPadding, labelsOf, onScreen, strokePadding, strokesOf, touches, withConflicts,
  type Context, type Input, type Label,
} from './shared/pipeGeometry';
import { projectLayoutSnapshot } from './shared/projectLayoutSnapshot';

import type { ExplicitLayoutInput, LayoutResult, ScreenRect, Vec2 } from '../types';

type Row = readonly [LayoutResult, ...LayoutResult[]];

// Retain only the first few choices per neighbour. No recursive reflow.
const MAX_NEIGHBOURS = 2;
const MAX_CHOICES_PER_NEIGHBOUR = 10;

function* slopeOffsets({ width, height }: ScreenRect): Iterable<Vec2> {
  yield [0, -height];
  yield [0, height];
  const shifts: Vec2[] = [];
  for (const step of [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6]) {
    for (const y of [-step * height, step * height]) {
      for (const x of [0, -0.25, 0.25, -0.5, 0.5, -1, 1]) if (step !== 1 || x) shifts.push([x * width, y]);
    }
  }
  yield* shifts.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
}

/** Once the slope text leaves the shaft, reinstate the original, untrimmed shaft. */
function restoreShaft(input: ExplicitLayoutInput, layout: LayoutResult, ctx: Context): LayoutResult {
  const shaft = input.lines.find(line => line.part === 'dimension');
  if (!shaft) return layout;
  const scene = layout.scenePrimitives.filter(p => p.kind !== 'scene-line' || p.part !== 'dimension');
  const glyph = scene.find(p => p.kind === 'scene-glyph-run');
  if (!glyph) return layout;
  scene.unshift({
    kind: 'scene-line', from: sceneVertex(shaft.from), to: sceneVertex(shaft.to),
    part: shaft.part, styleRole: glyph.styleRole,
  });
  return projectLayoutSnapshot({ ...layout, scenePrimitives: scene }, ctx);
}

function touchesLabels(layout: LayoutResult, labels: Label[], ctx: Context): boolean {
  const pad = inkPadding(ctx);
  for (const stroke of strokesOf(layout)) {
    if (labels.some(label => blocks(stroke, label, pad, ctx))) return true;
  }
  return false;
}

function hitsOwnEnd(row: LayoutResult, ctx: Context, candidate: boolean): boolean {
  const labels = labelsOf(row, ctx);
  const pad = inkPadding(ctx);
  const width = strokePadding(ctx);
  // Edge-on 3D frames fall back to horizontal text. Its own tail can
  // now pass through the reading even with a gap in the text plane.
  const horizontal = labels.some(l => !l.glyph?.perspective);
  for (const stroke of strokesOf(row)) {
    if (horizontal && (stroke.part === 'leader' || stroke.part === 'dimension')
      && labels.some(l => touches(stroke, l, width))) return true;
    if (stroke.part !== 'extension' && (!candidate || stroke.part !== 'arrow')) continue;
    if (labels.some(l => blocks(stroke, l, pad, ctx) && (candidate || touches(stroke, l, width)))) {
      return true;
    }
  }
  return false;
}

function rowsOverlap(left: Row, right: Row, ctx: Context, pad: number): boolean {
  const a = left.flatMap(m => labelsOf(m, ctx));
  const b = right.flatMap(m => labelsOf(m, ctx));
  return a.some(x => b.some(y => convexQuadsOverlap(x.quad, y.quad, pad)))
    || touchesLabels(left[0], b, ctx) || touchesLabels(right[0], a, ctx);
}

/**
 * Work only on surviving labels. Commit a host and its existing companions together.
 * Replaced layouts stay in the grid but are no longer current, so a move is local.
 */
export function avoidPipeStrokes(
  inputs: readonly Input[], raw: readonly LayoutResult[], visible: readonly LayoutResult[],
  ctx: Context, viewport: ScreenRect, targets: readonly Vec2[],
): readonly LayoutResult[] {
  const {
    layouts, byId, pad, current, fixed, register, replace, conflicts, crossesLabel, labelsTouch, blockedLeader,
  } = pipeObstacles(inputs, visible, ctx, viewport);
  const companions = new Map<string, number[]>();
  const dimensions: number[] = [];
  const slopes: number[] = [];
  const skewed: number[] = [];

  // Only planned tags have visible targets. Hidden LOD tiers claim no space.
  for (const [x, y] of targets) {
    const box = expandRect({ x, y, width: 0, height: 0 }, ctx.theme.tag.dotRadiusPx);
    fixed.add(box, box);
  }
  for (const [i, layout] of visible.entries()) {
    const input = inputs[i]!;
    if (!layout.primitives.length) continue;
    const parent = layout.derived.declutter?.parentId;
    if (parent) {
      const children = companions.get(parent) ?? [];
      children.push(i);
      companions.set(parent, children);
    }
    if ('pipe3d' in input && input.pipe3d === 'skew') skewed.push(i);
    if ('pipe3d' in input && input.pipe3d === 'slope') {
      slopes.push(i);
      const shaft = input.lines.find(line => line.part === 'dimension');
      if (shaft) {
        for (const point of [shaft.from, shaft.to]) {
          const { x, y, depth } = ctx.projector.project(point);
          if (depth < -1 || depth > 1) continue;
          const box = expandRect({ x, y, width: 0, height: 0 }, ctx.theme.dimensionStrokeWidthPx);
          fixed.add(box, box);
        }
      }
      // The arrow remains in the model even when its caption moves.
      register(layout, i, true);
    } else {
      register(layout, i);
      if ('pipe3d' in input && input.pipe3d === 'dimension' && input.dimension3d) dimensions.push(i);
    }
  }

  dimensions.sort((a, b) =>
    (visible[b]!.derived.declutter?.rank ?? 0) - (visible[a]!.derived.declutter?.rank ?? 0) || byId(a, b));
  const children = (i: number) => companions.get(layouts[i]!.dimensionId) ?? [];
  const group = (i: number) => new Set([layouts[i]!, ...children(i).map(j => layouts[j]!)]);

  function commit(i: number, row: Row) {
    replace(i, row[0]);
    children(i).forEach((j, n) => replace(j, row[n + 1]!));
  }

  function* positions(i: number, pass: 'stroke' | 'dense' | 'ink-overlap'): Iterable<Row> {
    const notes = children(i);
    for (const alternate of declutterAlternates(raw[i]!, pass)) {
      const shift = alternate.derived.declutter?.shiftPx;
      if (!shift || !onScreen(alternate.labelBounds, viewport)) continue;
      const moved = notes.map(j => shiftGlyphsInLayout(raw[j]!, ...shift));
      if (moved.some(m => !onScreen(m.labelBounds, viewport))) continue;
      if (moved.length && touchesLabels(alternate, moved.flatMap(m => labelsOf(m, ctx)), ctx)) continue;
      yield [alternate, ...moved];
    }
  }

  for (const i of dimensions) {
    const host = layouts[i]!;
    if (!rectsOverlap(host.labelBounds, viewport)) continue;
    const ignore = group(i);
    const prior = crossesLabel(host, ignore, 0);
    const blocked = [...ignore].some(member => conflicts(member, ignore).size);
    if (!blocked && !prior.size) continue;
    let selected: Row | undefined;
    for (const members of positions(i, 'stroke')) {
      const [alternate] = members;
      if (members.some(m => conflicts(m, ignore, 'cut', 0).size)) continue;
      const next = crossesLabel(alternate, ignore);
      if ([...next].some(id => !prior.has(id))) continue;
      // If only a protected end or arrow is in the way, lifting the whole
      // row must actually clear it. A slide alone cannot help that case.
      if (!blocked && next.size > 0) continue;
      if (members.some(m => conflicts(m, ignore, 'move').size)) {
        selected ??= members;
        continue;
      }
      selected = members;
      break;
    }
    if (selected) commit(i, selected);
  }

  function blockers(row: Row, ignore: Set<LayoutResult>, limit: 0 | 1) {
    const ids = conflicts(row[0], ignore, 'cut', limit);
    for (let n = 1; n < row.length && ids.size <= limit; n++) {
      for (const id of conflicts(row[n]!, ignore, 'cut', limit)) ids.add(id);
    }
    if (ids.size > limit || ids.has(row[0].dimensionId)) return ids;
    for (const id of crossesLabel(row[0], ignore, pad, 'owner', limit)) ids.add(id);
    if (ids.size <= limit && hitsOwnEnd(row[0], ctx, true)) ids.add(row[0].dimensionId);
    return ids;
  }

  // A free placement always wins. If one neighbour blocks the only usable
  // space, try moving both rows before changing either entry in the grid.
  const movable = new Map<string, number>();
  for (const i of dimensions) {
    for (const index of [i, ...children(i)]) movable.set(layouts[index]!.dimensionId, i);
  }
  function clearRow(i: number, ignore: Set<LayoutResult>, pass: 'dense' | 'ink-overlap' = 'dense') {
    const partners = new Map<number, Row[]>();
    for (const row of positions(i, pass)) {
      const ids = blockers(row, ignore, 1);
      if (ids.size === 0) {
        commit(i, row);
        return;
      }
      if (ids.size !== 1) continue;
      const [id] = ids;
      const j = movable.get(id!);
      if (j === undefined || j === i || !rectsOverlap(layouts[j]!.labelBounds, viewport)) continue;
      if (!partners.has(j) && partners.size < MAX_NEIGHBOURS) partners.set(j, []);
      const choices = partners.get(j);
      if (choices && choices.length < MAX_CHOICES_PER_NEIGHBOUR) choices.push(row);
    }
    for (const [j, choices] of partners) {
      const both = new Set([...ignore, ...group(j)]);
      for (const other of positions(j, pass)) {
        if (blockers(other, both, 0).size) continue;
        const fit = choices.find(row => !rowsOverlap(row, other, ctx, pad));
        if (!fit) continue;
        commit(i, fit);
        commit(j, other);
        return;
      }
    }
  }

  for (const i of dimensions) {
    if (!rectsOverlap(layouts[i]!.labelBounds, viewport)) continue;
    const ignore = group(i);
    if ([...ignore].some(m => conflicts(m, ignore, 'residual').size)
      || hitsOwnEnd(layouts[i]!, ctx, false)) clearRow(i, ignore);
  }

  // Projected text can still touch across a narrow gap between two quads.
  // Only those rows and their immediate neighbours get the longer search.
  // A skew caption already touching the row can move in the caption pass.
  const touching = dimensions.filter(i => rectsOverlap(layouts[i]!.labelBounds, viewport)
    && labelsTouch(layouts[i]!, group(i)));
  if (touching.length) {
    for (const i of dimensions) {
      const box = layouts[i]!.labelBounds;
      if (!rectsOverlap(box, viewport)) continue;
      const direct = touching.includes(i);
      if (!direct && !touching.some(j =>
        rectsOverlap(expandRect(layouts[j]!.labelBounds, ctx.theme.labelPaddingPx), box)
        && labelsTouch(layouts[j]!, group(j)))) continue;
      const ignore = group(i);
      if (direct) {
        for (const j of skewed) {
          if (rectsOverlap(layouts[j]!.labelBounds, box)) ignore.add(layouts[j]!);
        }
      }
      clearRow(i, ignore, 'ink-overlap');
    }
  }

  for (const i of slopes.sort(byId)) {
    const slope = visible[i]!;
    const input = inputs[i] as ExplicitLayoutInput;
    current.delete(slope);
    const ignore = new Set<LayoutResult>();
    const blocked = conflicts(slope, ignore);
    // The index excludes this owner. Test its own arrow and the uncut shaft explicitly.
    const restored = restoreShaft(input, slope, ctx);
    const margin = Math.max(pad, strokePadding(ctx) + 4);
    const obscuresShaft = (candidate: LayoutResult) => {
      const labels = labelsOf(candidate, ctx);
      return candidate.primitives.some(p => p.kind === 'line'
        && labels.some(label => intervalInQuad(p, label.quad, margin)));
    };
    if ((blocked.size || obscuresShaft(restored)) && rectsOverlap(slope.labelBounds, viewport)) {
      let fallback: LayoutResult | undefined;
      const original = crossesLabel(slope, ignore, 0);
      // Only the caption changes between candidates. Project the full shaft once,
      // keeping its original visible pieces when restoring it would hit another value.
      const preserve = [...crossesLabel(restored, ignore)].some(id => !original.has(id));
      const base = preserve ? slope : restored;
      let limit = Infinity;
      for (const shift of slopeOffsets(slope.labelBounds)) {
        const distance = Math.hypot(...shift);
        if (distance > limit) break;
        const candidate = shiftGlyphsInLayout(base, ...shift);
        if (!onScreen(candidate.labelBounds, viewport) || obscuresShaft(candidate)
          || conflicts(candidate, ignore, 'cut').size) continue;
        // Keep the note next to its own arrow. Prefer a stroke-free position
        // within half a row of the nearest position needing an interior cut.
        if (!fallback) {
          fallback = candidate;
          limit = distance + slope.labelBounds.height / 2;
        }
        if (!preserve && conflicts(candidate, ignore, 'move').size) continue;
        layouts[i] = candidate;
        break;
      }
      // In a shallow view every vertical shift may clip the caption. Attach
      // a horizontal callout to the tail, leaving the measured direction intact.
      if (layouts[i] === slope && !fallback && !preserve) {
        const shaft = restored.scenePrimitives.find(p => p.kind === 'scene-line' && p.part === 'dimension');
        if (shaft?.kind === 'scene-line') {
          const from = projectSceneVertex(shaft.from, ctx.projector);
          const tip = projectSceneVertex(shaft.to, ctx.projector);
          const side = from[0] <= tip[0] ? -1 : 1;
          const box = restored.labelBounds;
          const cy = Math.max(box.height / 2, Math.min(viewport.height - box.height / 2, from[1]));
          for (const dy of [0, -1, 1, -2, 2]) {
            for (const dir of [side, -side]) {
              const y = cy + dy * box.height;
              const x = from[0] + dir * (box.width / 2 + 32);
              const shifted = shiftGlyphsInLayout(restored, x - box.x - box.width / 2, y - box.y - box.height / 2);
              if (!onScreen(shifted.labelBounds, viewport) || conflicts(shifted, ignore, 'move').size) continue;
              const to: Vec2 = [x - dir * (box.width / 2 + margin), y];
              if (blockedLeader({ from, to }, ignore)) continue;
              // Do not double back through the arrowhead on the opposite side.
              if (dir !== side && dy === 0) continue;
              const leader = makeSceneLine(shaft.from,
                sceneVertexAtScreen(shaft.from.anchor, to, ctx.projector), 'leader', shaft.styleRole);
              const candidate = projectLayoutSnapshot({
                ...shifted, scenePrimitives: [...shifted.scenePrimitives, leader],
              }, ctx);
              if (obscuresShaft(candidate)) continue;
              fallback = candidate;
              break;
            }
            if (fallback) break;
          }
        }
      }
      if (layouts[i] === slope) layouts[i] = fallback ?? withConflicts(slope, blocked);
    }
    register(layouts[i]!, i);
  }
  return layouts;
}
