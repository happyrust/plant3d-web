import { glyphStrokes, inkInterval, intervalInQuad } from '../geometry/inkQuad';
import { expandRect, rectsOverlap } from '../geometry/screenGeometry';
import { EPSILON } from '../vec';

import { convexQuadsOverlap } from './declutterPolicy';
import {
  allowsPipeCuts, blocks, inkPadding, labelsOf, leaderInkInterval, screenIndex, strokeBounds,
  strokePadding, strokesOf, touches,
  type Context, type Input, type Label, type Stroke,
} from './shared/pipeGeometry';
import { rectCorners } from './shared/screen';

import type { ScreenSegment } from '../geometry/obstacleGeometry';
import type { LayoutResult, ScreenRect, Vec2 } from '../types';

// Each pass keeps its own view of the published layouts. Replacing an
// entry invalidates the old geometry in both grids without rebuilding them.
export function pipeObstacles(
  inputs: readonly Input[], visible: readonly LayoutResult[], ctx: Context, viewport: ScreenRect,
) {
  const layouts = [...visible];
  const labels = screenIndex<Label>(viewport);
  const strokes = screenIndex<{ owner: LayoutResult; stroke: Stroke; canCut: boolean; managed: boolean }>(viewport);
  const current = new Set<LayoutResult>();
  // A failed joint move can restore a previously indexed layout. The
  // original entries are still in the grids, so reactivate them just once.
  const indexed = new Map<LayoutResult, Label[]>();
  const fixed = screenIndex<ScreenRect>(viewport);
  const pad = inkPadding(ctx);
  const width = strokePadding(ctx);
  function register(owner: LayoutResult, index: number, arrowOnly = false) {
    const input = inputs[index]!;
    const managed = 'pipe3d' in input && !!input.pipe3d;
    current.add(owner);
    if (!arrowOnly) {
      if (indexed.has(owner)) return;
      const entries = labelsOf(owner, ctx);
      indexed.set(owner, entries);
      for (const label of entries) labels.add(label, label.bounds);
    }
    for (const stroke of strokesOf(owner)) {
      if (arrowOnly && stroke.part !== 'arrow') continue;
      const canCut = allowsPipeCuts(input, stroke.part);
      strokes.add({ owner, stroke, canCut, managed }, strokeBounds(stroke));
    }
  }

  function replace(index: number, layout: LayoutResult) {
    current.delete(layouts[index]!);
    layouts[index] = layout;
    register(layout, index);
  }

  function byId(a: number, b: number) {
    const left = layouts[a]!.dimensionId;
    const right = layouts[b]!.dimensionId;
    return left < right ? -1 : left > right ? 1 : 0;
  }

  function conflicts(
    layout: LayoutResult, ignore: Set<LayoutResult>, mode: 'current' | 'move' | 'cut' | 'residual' = 'current',
    limit = mode === 'cut' ? 1 : mode === 'current' ? Infinity : 0,
    candidates = indexed.get(layout) ?? labelsOf(layout, ctx),
  ) {
    // Initial positions use the unpadded frame. New rows leave space for
    // the halo. A final check ignores gaps we can safely open later.
    const margin = mode === 'current' ? 0
      : mode === 'residual' ? ctx.theme.dimension3d.textStrokeWidthPx : pad;
    const blocked = new Set<string>();
    for (const label of candidates) {
      const { quad, bounds } = label;
      const box = expandRect(bounds, pad);
      for (const target of fixed.near(box)) {
        if (mode === 'current' && !layout.derived.declutter) continue;
        if (rectsOverlap(box, target) && convexQuadsOverlap(quad, rectCorners(target), margin)) {
          blocked.add(layout.dimensionId);
        }
      }
      for (const other of labels.near(box)) {
        if (!current.has(other.owner) || ignore.has(other.owner)) continue;
        if (rectsOverlap(box, other.bounds) && convexQuadsOverlap(quad, other.quad, margin)) {
          blocked.add(other.owner.dimensionId);
          if (blocked.size > limit) return blocked;
        }
      }
      for (const { owner, stroke, canCut } of strokes.near(box)) {
        if (!current.has(owner) || ignore.has(owner)) continue;
        if (mode === 'residual' && canCut && !touches(stroke, label, width)) continue;
        const allowGap = canCut && (mode === 'cut' || mode === 'residual');
        const clearance = mode === 'residual' ? width : margin;
        if (allowGap ? blocks(stroke, label, pad, ctx) : touches(stroke, label, clearance)) {
          blocked.add(owner.dimensionId);
          if (blocked.size > limit) return blocked;
        }
      }
    }
    return blocked;
  }

  // A billboard always claims its opaque body. Reject occupied positions
  // before projecting its border, dot, text and hit regions.
  function blockedBody(bounds: ScreenRect, owner: LayoutResult, ignore: Set<LayoutResult>) {
    const label = { bounds, owner, quad: rectCorners(bounds) };
    return conflicts(owner, ignore, 'residual', 0, [label]).size > 0;
  }

  // Both ends of a billboard leader share one visible scene anchor.
  // Only a label at an endpoint can prevent an interior clearance gap.
  function blockedLeader(line: ScreenSegment, ignore: Set<LayoutResult>) {
    const radius = 2 * pad + EPSILON * Math.hypot(line.to[0] - line.from[0], line.to[1] - line.from[1]);
    function blockedAt([x, y]: Vec2) {
      const box = expandRect({ x, y, width: 0, height: 0 }, radius);
      for (const label of labels.near(box)) {
        if (!current.has(label.owner) || ignore.has(label.owner) || !rectsOverlap(label.bounds, viewport)) continue;
        const interval = intervalInQuad(line, label.quad, pad);
        if (!interval || (interval[0] > EPSILON && interval[1] < 1 - EPSILON)) continue;
        if (!label.glyph || leaderInkInterval(line, label, ctx)) return true;
      }
      return false;
    }
    return blockedAt(line.from) || blockedAt(line.to);
  }

  function crossesLabel(
    layout: LayoutResult, ignore: Set<LayoutResult>, margin = pad,
    key: 'part' | 'owner' = 'part', limit = Infinity,
  ): Set<string> {
    const crossed = new Set<string>();
    for (const stroke of strokesOf(layout)) {
      const box = expandRect(strokeBounds(stroke), pad);
      for (const label of labels.near(box)) {
        if (!current.has(label.owner) || ignore.has(label.owner)) continue;
        // Off-screen captions claim no space. Their leaders can still enter the viewport.
        if (key !== 'part' && !rectsOverlap(label.bounds, viewport)) continue;
        if (!blocks(stroke, label, margin, ctx)) continue;
        if (layout.derived.tag && label.glyph && !leaderInkInterval(stroke, label, ctx)) continue;
        crossed.add(key !== 'part' ? label.owner.dimensionId : `${stroke.part}:${label.owner.dimensionId}`);
        if (crossed.size > limit) return crossed;
      }
    }
    return crossed;
  }

  function labelsTouch(layout: LayoutResult, ignore: Set<LayoutResult>) {
    const margin = ctx.theme.dimension3d.textStrokeWidthPx;
    for (const label of indexed.get(layout) ?? labelsOf(layout, ctx)) {
      for (const other of labels.near(expandRect(label.bounds, margin))) {
        if (!current.has(other.owner) || ignore.has(other.owner)) continue;
        if (!convexQuadsOverlap(label.quad, other.quad, margin)) continue;
        if (!label.glyph || !other.glyph) continue;
        label.ink ??= glyphStrokes(ctx.font, label.glyph);
        const ink = other.ink ??= glyphStrokes(ctx.font, other.glyph);
        if (label.ink.some(line => inkInterval(line, ink, margin))) return true;
      }
    }
    return false;
  }

  function occupied(label: Label, ignore?: Set<LayoutResult>) {
    const box = expandRect(label.bounds, pad);
    for (const other of labels.near(box)) {
      if (!current.has(other.owner) || other.owner === label.owner || ignore?.has(other.owner)) continue;
      if (rectsOverlap(box, other.bounds) && convexQuadsOverlap(label.quad, other.quad, pad)) return true;
    }
    for (const { owner, stroke, canCut } of strokes.near(box)) {
      if (!current.has(owner)) continue;
      if (owner === label.owner && stroke.part === 'leader') continue;
      if (canCut && owner !== label.owner ? blocks(stroke, label, pad, ctx) : touches(stroke, label, pad)) return true;
    }
    return false;
  }

  function crossesReading(stroke: Stroke, layout: LayoutResult, ignore?: Set<LayoutResult>) {
    for (const other of labels.near(expandRect(strokeBounds(stroke), pad))) {
      if (current.has(other.owner) && other.owner !== layout
        && !ignore?.has(other.owner) && blocks(stroke, other, pad, ctx)) return true;
    }
    return false;
  }

  return {
    labels, strokes, layouts, byId, pad, width, current, fixed, register, replace,
    conflicts, crossesLabel, labelsTouch, occupied, crossesReading, blockedBody, blockedLeader,
  };
}
