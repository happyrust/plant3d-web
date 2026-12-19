import { rectsOverlap } from '../geometry/screenGeometry';

import { convexQuadsOverlap, shiftGlyphsInLayout } from './declutterPolicy';
import { compactAngle } from './pipeAngle';
import { pipeObstacles } from './pipeObstacles';
import { separatePipeReadings } from './pipeReadings';
import { refitPipeTags } from './pipeTags';
import { noteOffsets, labelsOf, onScreen, strokesOf, touches, type Context, type Input } from './shared/pipeGeometry';

import type { PlannedTag, TagObstacles } from './tagBillboard';
import type { LayoutResult, ScreenRect } from '../types';

/** A small projected angle can have three text runs at the legibility floor.
 * Expand the spacing only where they overlap and keep each note on its
 * original side of the value. The caller places the result as a single unit. */
function spaceDirections(
  group: LayoutResult[], ctx: Context, free?: (note: LayoutResult) => boolean, limit = 8,
): LayoutResult[] | undefined {
  const angle = group[0]!;
  const occupied = labelsOf(angle, ctx);
  const spaced = [angle];
  for (const note of group.slice(1)) {
    const glyph = note.primitives.find(p => p.kind === 'glyph-run');
    if (!glyph) return;
    const fits = (item: LayoutResult) => labelsOf(item, ctx).every(label =>
      occupied.every(other => !convexQuadsOverlap(other.quad, label.quad, ctx.theme.labelPaddingPx)));
    let next = note;
    if (!fits(note) || (free && !free(note))) {
      const a = angle.labelBounds;
      const b = note.labelBounds;
      const dx = b.x + b.width / 2 - (a.x + a.width / 2);
      const dy = b.y + b.height / 2 - (a.y + a.height / 2);
      for (const [x, y] of noteOffsets(glyph.capHeightPx, glyph.rotationRad ?? 0, limit)) {
        if ((dx + x) * dx + (dy + y) * dy < 0) continue;
        const moved = shiftGlyphsInLayout(note, x, y);
        if (!fits(moved) || (free && !free(moved))) continue;
        next = moved;
        break;
      }
      if (next === note) return;
    }
    occupied.push(...labelsOf(next, ctx));
    spaced.push(next);
  }
  return spaced;
}

/** Once leaders are known, fit the movable notes, then retry blocked tags.
 * Neither stage moves the fixed angle legs, arc, reference points or model. */
export function placePipeCaptions(
  inputs: readonly Input[], visible: readonly LayoutResult[], tags: readonly PlannedTag[],
  ctx: Context, viewport: ScreenRect, obstacles: TagObstacles,
): readonly LayoutResult[] {
  const angles: number[] = [];
  const skew: number[] = [];
  const notesByGroup = new Map<string, number[]>();
  for (const [index, layout] of visible.entries()) {
    if (!layout.primitives.length) continue;
    const input = inputs[index]!;
    const hint = 'pipe3d' in input ? input.pipe3d : undefined;
    if (hint === 'skew') skew.push(index);
    const declutter = layout.derived.declutter;
    if (!declutter?.movable || !declutter.group) continue;
    if (hint === 'angle') angles.push(index);
    else {
      const notes = notesByGroup.get(declutter.group) ?? [];
      notes.push(index);
      notesByGroup.set(declutter.group, notes);
    }
  }

  const grid = pipeObstacles(inputs, visible, ctx, viewport);
  const { layouts, byId, width, pad, register, replace, conflicts } = grid;
  for (const [i, item] of visible.entries()) if (item.primitives.length) register(item, i);

  const obstructedByControl = (m: LayoutResult) =>
    obstacles.overlays?.some(o => rectsOverlap(o, m.labelBounds));

  function fitNotes(indices: number[], pass: 'group' | 'spacing' = 'group') {
    const space = pass === 'spacing';
    const group = indices.map(index => layouts[index]!);
    const first = group[0]!;
    const glyph = first.primitives.find(p => p.kind === 'glyph-run');
    if (!glyph) return;
    const visibleHere = (m: LayoutResult) => rectsOverlap(m.labelBounds, viewport);
    if (!group.some(visibleHere) && group.length === 1) return;
    if (space && first.scenePrimitives.some(p => p.kind === 'scene-line' && p.part === 'leader')) return;

    const ignore = new Set(group);
    const own = [...strokesOf(first)];
    const blocked = (m: LayoutResult) => obstructedByControl(m)
      || conflicts(m, ignore, space ? 'cut' : 'residual').size > 0
      || own.length > 0 && labelsOf(m, ctx).some(label => own.some(line => touches(line, label, space ? pad : width)));
    const free = (m: LayoutResult) => onScreen(m.labelBounds, viewport) && !blocked(m);
    const commit = (items: LayoutResult[]) => items.forEach((item, n) => {
      if (item !== group[n]) replace(indices[n]!, item);
    });
    // A value several rows away from its arc needs a leader to disambiguate it.
    const detached = (m: LayoutResult) => !onScreen(m.labelBounds, viewport)
      || Math.hypot(...(m.derived.declutter?.shiftPx ?? [0, 0])) > 6 * glyph.capHeightPx;
    const apart = (m: LayoutResult) => {
      const a = first.labelBounds, b = m.labelBounds;
      return Math.hypot(Math.max(0, a.x - b.x - b.width, b.x - a.x - a.width),
        Math.max(0, a.y - b.y - b.height, b.y - a.y - a.height)) > 2 * glyph.capHeightPx;
    };
    const needsLeader = group.length > 1 && (group.some(detached)
      || (glyph.styleRole === 'selected' && group.some(apart)));
    if (!space && needsLeader) {
      const compact = compactAngle(group, ctx, viewport, grid, ignore, obstacles.overlays);
      if (compact) return commit(compact);
    }
    const base = space ? spaceDirections(group, ctx) : group;
    if (!base || (space && base.every((m, i) => m === group[i]))) return;
    let limit = group.length === 1 ? 16 : 8;
    if (space) {
      // Try the nearest spacing first, then a placement around obstacles.
      // Only move the value if no independent spacing will fit both notes.
      if (base.every((item, i) => item === group[i] || free(item))) return commit(base);
      const extent = Math.max(...base.map(item => Math.max(item.labelBounds.width, item.labelBounds.height)));
      limit = Math.min(16, Math.max(8, Math.ceil(extent / glyph.capHeightPx)));
      const fitted = spaceDirections(group, ctx, free, limit);
      if (fitted) return commit(fitted);
    } else if (!base.some(blocked)) return;

    for (const shift of noteOffsets(glyph.capHeightPx, glyph.rotationRad ?? 0, limit)) {
      const moved = base.map(item => shiftGlyphsInLayout(item, ...shift));
      if (moved.every(free)) return commit(moved);
    }
    // A rigid group may be wider than the remaining space. Re-space each
    // direction on its original side of the value, committing only a full fit.
    if (!space && group.length > 1) {
      if (free(first)) {
        const fit = spaceDirections(group, ctx, free, 14);
        if (fit) return commit(fit);
      }
      for (const shift of noteOffsets(glyph.capHeightPx, glyph.rotationRad ?? 0, 14)) {
        const value = shiftGlyphsInLayout(first, ...shift);
        if (!free(value)) continue;
        const fit = spaceDirections([value, ...group.slice(1)], ctx, free, 14);
        if (fit) return commit(fit);
        break;
      }
    }
    if (group.length > 1 && !needsLeader) {
      const compact = compactAngle(group, ctx, viewport, grid, ignore, obstacles.overlays);
      if (compact) commit(compact);
    }
  }
  const groups = angles.sort(byId).map(i => {
    const key = layouts[i]!.derived.declutter?.group;
    return [i, ...((key && notesByGroup.get(key)) || []).sort(byId)];
  });
  for (const group of groups) fitNotes(group);
  for (const i of skew.sort(byId)) fitNotes([i]);

  refitPipeTags(tags, grid, viewport, obstacles);

  // Preserve final tag locations and leaders while spreading direction notes.
  for (const group of groups) if (group.length > 1) fitNotes(group, 'spacing');
  separatePipeReadings(inputs, grid, ctx, viewport);
  // The reading pass can free an arc previously covered by a linear value.
  for (const indices of groups) {
    if (indices.length < 2) continue;
    const members = indices.map(i => layouts[i]!);
    const conflict = members.some((m,i) => members.slice(i+1).some(n => rectsOverlap(m.labelBounds,n.labelBounds)));
    if (!conflict && members.every(m => onScreen(m.labelBounds, viewport) && !obstructedByControl(m))) continue;
    const fitted = compactAngle(members, ctx, viewport, grid, new Set(members), obstacles.overlays, true);
    fitted?.forEach((item, n) => replace(indices[n]!, item));
  }
  refitPipeTags(tags, grid, viewport, obstacles, true);
  return layouts;
}
