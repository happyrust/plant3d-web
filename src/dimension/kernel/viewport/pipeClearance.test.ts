import { describe, expect, it } from 'vitest';

import { layoutResultsToSvg } from '../../export/svgOverlay';
import { DEFAULT_DIMENSION_FORMAT } from '../format';
import { glyphQuad, intervalInQuad } from '../geometry/inkQuad';
import { segmentLengthInsideRect, segmentsCross } from '../geometry/obstacleGeometry';
import { projectScenePrimitives } from '../geometry/sceneGeometry';
import { makeCenteredGlyphRun, rectsOverlap } from '../geometry/screenGeometry';
import { createTestFont, createTestProjector } from '../testUtils';
import { SOLVESPACE_DIMENSION_THEME } from '../theme';

import { layoutViewport, reprojectLayouts } from './layoutViewport';

import type { ViewportProjector } from '../projector';
import type { ExplicitLayoutInput, LayoutResult, SceneLine, ScreenLine, Vec3 } from '../types';

const ctx = {
  projector: createTestProjector(),
  font: createTestFont(),
  theme: SOLVESPACE_DIMENSION_THEME,
  format: DEFAULT_DIMENSION_FORMAT,
};

function note(id: string, labelAnchor: Vec3 = [0, 0, 0]): ExplicitLayoutInput {
  return {
    id, role: 'external', labelPinned: true, formattedLabel: 'AAAAAA',
    labelAnchor, lines: [], arrowLines: [],
  };
}

function pipeLine(id: string, from: Vec3, to: Vec3): ExplicitLayoutInput {
  return {
    ...note(id), formattedLabel: '', pipe3d: 'dimension',
    lines: [{ from, to, part: 'dimension' }],
  };
}

const run = (inputs: readonly ExplicitLayoutInput[]) => layoutViewport(inputs, ctx, new Map());
const lines = (layout: LayoutResult) => layout.primitives.filter(
  (p): p is ScreenLine => p.kind === 'line',
);
const crossing = pipeLine('line', [-1, 0, 0], [1, 0, 0]);

function perspective(eyeX: number): ViewportProjector {
  return {
    ...ctx.projector,
    project([x, y, z]) {
      return { x: 200 + 200 * (x - eyeX) / (2 - z), y: 200 - 200 * y / (2 - z), depth: z / (2 - z) };
    },
    unproject({ x, y, depth }) {
      const z = 2 * depth / (1 + depth);
      return [eyeX + (x - 200) * (2 - z) / 200, (200 - y) * (2 - z) / 200, z];
    },
    worldPerPixelAt: point => (2 - point[2]) / 200,
  };
}

describe('3D pipe annotation clearance', () => {
  it('keeps slope arrows, moves the text away from the value and restores the slope shaft', () => {
    const slope: ExplicitLayoutInput = {
      ...note('slope'), pipe3d: 'slope', formattedLabel: 'slope 0.5%',
      lines: [{ from: [-0.1, 0, 0], to: [0.1, 0, 0], part: 'dimension' }],
      arrowLines: [{ from: [0.1, 0, 0], to: [0, 0.05, 0] }],
    };
    const valueNote = note('value', [0, 0.19, 0]);
    const [value, mark] = run([valueNote, slope]).layouts;
    expect(mark!.derived.formattedLabel).toBe('slope 0.5%');
    expect(rectsOverlap(mark!.labelBounds, value!.labelBounds)).toBe(false);
    expect(lines(mark!).some(line => line.part === 'dimension')).toBe(true);
    expect(lines(mark!).find(line => line.part === 'arrow')?.from).toEqual([210, 200]);
    expect(reprojectLayouts([mark!], ctx).layouts[0]!.primitives).toEqual(mark!.primitives);
    expect(run([slope, valueNote]).layouts[0]).toEqual(mark);
    // A short shaft completely hidden under its original caption cannot
    // safely reappear through an immovable reading after that caption moves.
    const [protectedMark, fixed] = run([slope, note('fixed')]).layouts;
    expect(rectsOverlap(protectedMark!.labelBounds, fixed!.labelBounds)).toBe(false);
    expect(lines(protectedMark!).map(line => line.part)).toEqual(['arrow']);
  });

  it('tries a different 3D placement before cutting a crossing stroke, moving the companion too', () => {
    const main: ExplicitLayoutInput = {
      ...note('main'), pipe3d: 'dimension',
      dimension3d: { from: [-1, 0, 0], to: [1, 0, 0], direction: [0, 1, 0], surfaceM: 0, row: 0 },
    };
    const extra: ExplicitLayoutInput = {
      ...note('extra', [0, 0.6, 0]), declutter: { parentId: 'main', rank: 0 },
    };
    const before = run([main, extra]).layouts;
    const other = pipeLine('nearby', [0, 0.1, 0], [0, 0.55, 0]);
    const [value, child, stroke] = run([main, extra, other]).layouts;
    expect(value!.derived.declutter?.shiftPx).toBeDefined();
    expect(lines(stroke!)).toHaveLength(1);
    expect(segmentLengthInsideRect(lines(stroke!)[0]!, value!.labelBounds)).toBe(0);
    expect(child!.labelBounds.x - before[1]!.labelBounds.x)
      .toBeCloseTo(value!.labelBounds.x - before[0]!.labelBounds.x);
    expect(value!.scenePrimitives.filter(p => p.kind === 'scene-triangle')).toHaveLength(2);
  });

  it('lifts a row when its arrow covers a fixed value even if its own reading is clear', () => {
    const main: ExplicitLayoutInput = {
      ...note('main'), pipe3d: 'dimension',
      dimension3d: { from: [-1, 0, 0], to: [1, 0, 0], direction: [0, 1, 0], surfaceM: 0, row: 0 },
    };
    const original = run([main]).layouts[0]!;
    const [x, y] = lines(original).find(p => p.part === 'arrow')!.from;
    const anchor = ctx.projector.unproject({ x, y, depth: 0 });
    const [row, value] = run([main, note('protected', anchor)]).layouts;
    expect(rectsOverlap(original.labelBounds, value!.labelBounds)).toBe(false);
    expect(row!.derived.declutter?.shiftPx).toBeDefined();
    expect(row!.scenePrimitives.filter(p => p.kind === 'scene-triangle')).toHaveLength(2);
    expect(row!.derived.pipeConflicts).toBeUndefined();
    for (const arrow of lines(row!).filter(p => p.part === 'arrow')) {
      expect(segmentLengthInsideRect(arrow, value!.labelBounds)).toBe(0);
    }
    expect(lines(row!).filter(p => p.part === 'extension').map(p => p.from))
      .toEqual(expect.arrayContaining(lines(original).filter(p => p.part === 'extension').map(p => p.from)));
  });

  describe('two rows behind fixed lines', () => {
    function row(id: string, halfLength: number, y: number): ExplicitLayoutInput {
      return {
        ...note(id), pipe3d: 'dimension',
        dimension3d: {
          from: [-halfLength, y, 0], to: [halfLength, y, 0], direction: [0, 1, 0], surfaceM: 0, row: 0,
        },
      };
    }
    function fixed(y: number): ExplicitLayoutInput {
      const { pipe3d: _hint, ...rail } = pipeLine(String(y), [-1.9, y, 0], [1.9, y, 0]);
      return rail;
    }

    const short = row('short', 0.2, 0);
    const long = row('long', 0.5, 0.35);
    const child: ExplicitLayoutInput = {
      ...note('child', [-1, 0.5, 0]), formattedLabel: 'A', declutter: { rank: 0, parentId: short.id },
    };
    const rails = [0.25, 0.45, 0.65, 0.85].map(fixed);

    it('fits both values above the last line, keeping the companion and the original measurement points', () => {
      const batch = run([short, long, child, ...rails]);
      const [a, b, extra] = batch.layouts;
      const top = lines(batch.layouts.at(-1)!)[0]!.from[1];
      const original = run([short, long]).layouts;
      for (const [i, layout] of [a!, b!].entries()) {
        expect(layout.labelBounds.y + layout.labelBounds.height).toBeLessThan(top);
        expect(layout.scenePrimitives.filter(p => p.kind === 'scene-triangle')).toHaveLength(2);
        const starts = (l: LayoutResult) => lines(l).filter(p => p.part === 'extension').map(p => p.from);
        expect(starts(layout)).toEqual(starts(original[i]!));
      }
      expect(rectsOverlap(a!.labelBounds, b!.labelBounds)).toBe(false);
      expect(extra!.derived.declutter?.shiftPx).toEqual(a!.derived.declutter?.shiftPx);
      expect(run([long, short, child, ...rails]).layouts.slice(0, 3)).toEqual([b, a, extra]);
    });

    it('keeps leaders attached in design space, with matching hits and SVG after zooming', () => {
      const [outside, inside] = run([short, long, ...rails]).layouts;
      const leaders = (l: LayoutResult) => lines(l).filter(p => p.part === 'leader');
      expect(leaders(inside!)).toHaveLength(1);
      const elbows = outside!.scenePrimitives.filter(
        (p): p is SceneLine => p.kind === 'scene-line' && p.part === 'leader',
      );
      expect(elbows).toHaveLength(2);
      expect(elbows[0]!.to).toEqual(elbows[1]!.from);
      for (const { from, to } of elbows) {
        expect(from.offsetPx).toEqual([0, 0]);
        expect(to.offsetPx).toEqual([0, 0]);
      }
      const projector = createTestProjector(125);
      const zoom = reprojectLayouts([outside!], { ...ctx, projector });
      const [leg, end] = leaders(zoom.layouts[0]!);
      expect(leg!.to).toEqual(end!.from);
      expect(lines(zoom.layouts[0]!).filter(p => p.part === 'dimension').map(p => p.to)).toContainEqual(leg!.from);
      expect(zoom.hitIndex.hitTest([leg!.from[0], (leg!.from[1] + leg!.to[1]) / 2], 0))
        .toMatchObject({ dimensionId: short.id, part: 'leader' });
      const svg = layoutResultsToSvg(zoom.layouts, ctx.font, ctx.theme, {
        viewport: projector, formatPolicy: ctx.format, exportedAt: 0,
      });
      const exported = new DOMParser().parseFromString(svg, 'image/svg+xml').querySelectorAll('[data-part="leader"]');
      expect(exported).toHaveLength(2);
      expect(Number(exported[0]!.getAttribute('x1'))).toBe(Number(leg!.from[0].toFixed(3)));
      expect(Number(exported[1]!.getAttribute('y2'))).toBe(Number(end!.to[1].toFixed(3)));
    });

    it('clears a fixed reading when the neighbouring rows leave no space below the last line', () => {
      const original = run([short]).layouts[0]!;
      const { x, y, width, height } = original.labelBounds;
      const fixedValue = note('fixed', ctx.projector.unproject({ x: x + width / 2, y: y + height / 2, depth: 0 }));
      const inputs = [short, fixedValue, ...rails, fixed(1.05)];
      const [moved, locked] = run(inputs).layouts;
      expect(moved!.primitives.length).toBeGreaterThan(0);
      expect(locked!).toEqual(run([fixedValue]).layouts[0]);
      expect(rectsOverlap(locked!.labelBounds, moved!.labelBounds)).toBe(false);
      expect(moved!.labelBounds.y + moved!.labelBounds.height).toBeLessThan(95);
      expect(lines(moved!).filter(p => p.part === 'extension').map(p => p.from))
        .toEqual(expect.arrayContaining(lines(original).filter(p => p.part === 'extension').map(p => p.from)));
    });

    it('does not commit a partial move or hide a reading when there is no room', () => {
      const initial = run([short, long, child]).layouts;
      const blocked = run([short, long, child, ...rails, fixed(1.05)]).layouts;
      expect(blocked.slice(0, 3)).toEqual(initial);
      expect(initial.every(l => l.primitives.length > 0)).toBe(true);
    });
  });

  it('keeps a clipped stroke continuous and moves the value instead', () => {
    const main: ExplicitLayoutInput = {
      ...note('main'), pipe3d: 'dimension',
      dimension3d: { from: [-0.2, 0, 0], to: [0.2, 0, 0], direction: [0, 1, 0], surfaceM: 0, row: 0 },
    };
    const clipped = pipeLine('clipped', [-1.9, 0.25, 0], [3.6, 0.25, 1.2]);
    const [value, beam] = run([main, clipped]).layouts;
    expect(lines(beam!)).toHaveLength(1);
    expect(beam!.scenePrimitives[0]).toMatchObject({ to: { anchor: clipped.lines[0]!.to } });
    expect(beam!.derived.pipeConflicts).toBeUndefined();
    expect(value!.derived.declutter?.shiftPx).toBeDefined();
  });

  it('opens only the interior of a pipe extension through its own reading', () => {
    const value: ExplicitLayoutInput = {
      ...note('value'), pipe3d: 'dimension',
      lines: [{ from: [-1, 0, 0], to: [1, 0, 0], part: 'extension' }],
    };
    const batch = run([value]);
    const pieces = lines(batch.layouts[0]!);
    expect(pieces).toHaveLength(2);
    expect(pieces[0]!.from).toEqual([100, 200]);
    expect(pieces[1]!.to).toEqual([300, 200]);
    expect(batch.hitIndex.hitTest([200, 200], 0)?.part).toBe('label');
    const { pipe3d: _hint, ...flat } = value;
    expect(lines(run([flat]).layouts[0]!)).toHaveLength(1);
  });

  it('moves the angle and its direction notes together, leaving the legs and arc intact', () => {
    const declutter = { rank: 500, group: 'angle', movable: true };
    const angle: ExplicitLayoutInput = {
      ...note('angle', [0, 0.7, 0]), declutter, formattedLabel: 'AA', pipe3d: 'angle',
      lines: [
        { from: [0, -0.5, 0], to: [-0.8, 0, 0], part: 'extension' },
        { from: [0, -0.5, 0], to: [0.8, 0, 0], part: 'extension' },
      ],
      arcs: [{ center: [0, -0.5, 0], normal: [0, 0, 1], radiusM: 0.5, startAngle: 1, endAngle: 2, part: 'dimension' }],
    };
    const left = { ...note('left', [-0.8, 0, 0]), declutter, formattedLabel: 'A' };
    const right = { ...note('right', [0.8, 0, 0]), declutter, formattedLabel: 'AA' };
    const { pipe3d: _hint, ...plain } = angle;
    const original = run([plain, left, right, crossing]).layouts;
    const moved = run([angle, left, right]).layouts;
    const shift = moved[0]!.derived.declutter?.shiftPx;
    expect(shift).toBeDefined();
    for (const [i, member] of moved.entries()) {
      expect(original[i]!.derived.declutter?.shiftPx).toBeUndefined();
      expect(member.derived.declutter?.shiftPx).toEqual(shift);
      expect(member.primitives.filter(p => p.kind !== 'glyph-run'))
        .toEqual(original[i]!.primitives.filter(p => p.kind !== 'glyph-run'));
      expect(member.primitives).toEqual(projectScenePrimitives(member.scenePrimitives, ctx.projector, ctx.font));
    }
  });

  it('spaces overlapping direction notes within a pipe angle, independent of input order', () => {
    const declutter = { rank: 500, group: 'angle', movable: true };
    const value: ExplicitLayoutInput = {
      ...note('angle'), declutter, formattedLabel: 'AA', pipe3d: 'angle',
      arcs: [{ center: [0, -1, 0], normal: [0, 0, 1], radiusM: 0.4, startAngle: 0, endAngle: 1, part: 'dimension' }],
    };
    const a = { ...note('one', [0, 0.03, 0]), declutter };
    const b = { ...note('two', [0, -0.03, 0]), declutter };
    const { pipe3d: _hint, ...plain } = value;
    const base = run([plain, a, b]).layouts;
    expect(rectsOverlap(base[1]!.labelBounds, base[2]!.labelBounds)).toBe(true);
    const batch = run([value, a, b]);
    const [angle, upper, lower] = batch.layouts;
    expect(angle).toEqual(base[0]);
    expect(upper!.labelBounds.y + upper!.labelBounds.height).toBeLessThanOrEqual(angle!.labelBounds.y);
    expect(angle!.labelBounds.y + angle!.labelBounds.height).toBeLessThanOrEqual(lower!.labelBounds.y);
    expect(run([b, value, a]).layouts).toEqual([lower, angle, upper]);
    const projected = reprojectLayouts(batch.layouts, ctx);
    for (const [i, layout] of batch.layouts.entries()) {
      const { x, y, width, height } = layout.labelBounds;
      expect(projected.layouts[i]!.primitives).toEqual(layout.primitives);
      expect(projected.hitIndex.hitTest([x + width / 2, y + height / 2], 0)?.dimensionId).toBe(layout.dimensionId);
    }
  });

  it('keeps the whole angle group when a direction note has nowhere to fit', () => {
    const declutter = { rank: 500, group: 'angle', movable: true };
    const angle: ExplicitLayoutInput = { ...note('angle'), declutter, pipe3d: 'angle' };
    const first = { ...note('one'), declutter };
    const second = { ...note('two'), declutter, formattedLabel: 'A'.repeat(150) };
    const { pipe3d: _hint, ...plain } = angle;
    expect(run([angle, first, second]).layouts).toEqual(run([plain, first, second]).layouts);
  });

  it('separates the angle value from its own arc without trimming it', () => {
    const angle: ExplicitLayoutInput = {
      ...note('angle', [0, -0.5, 0]), pipe3d: 'angle', formattedLabel: 'AA',
      declutter: { rank: 500, group: 'angle', movable: true },
      arcs: [{ center: [0, 0, 0], normal: [0, 0, 1], radiusM: 0.5, startAngle: -0.4, endAngle: 0.4, part: 'dimension' }],
    };
    const { pipe3d: _hint, ...plain } = angle;
    const layout = run([angle]).layouts[0]!;
    expect(layout.derived.declutter?.shiftPx).toBeDefined();
    expect(layout.scenePrimitives[0]).toEqual(run([plain]).layouts[0]!.scenePrimitives[0]);
    expect(layout.primitives[0]?.kind).toBe('path');
  });

  it('cuts around overlapping labels once and uses the visible pieces for hits, reprojection and SVG', () => {
    const batch = run([crossing, note('left'), note('right', [0.1, 0, 0])]);
    const layout = batch.layouts[0]!;
    const pieces = lines(layout);
    expect(pieces).toHaveLength(2);
    expect(pieces[0]!.from).toEqual([100, 200]);
    expect(pieces[1]!.to).toEqual([300, 200]);
    expect(pieces[0]!.to[0]).toBeLessThan(190);
    expect(pieces[1]!.from[0]).toBeGreaterThan(220);
    expect(layout.primitives).toEqual(projectScenePrimitives(layout.scenePrimitives, ctx.projector, ctx.font));
    const projected = reprojectLayouts([layout], ctx);
    expect(projected.hitIndex.hitTest([200, 200], 0)).toBeNull();
    expect(projected.hitIndex.hitTest([130, 200], 0)?.dimensionId).toBe('line');
    expect(batch.hitIndex.hitTest([200, 200], 0)?.part).toBe('label');
    const svg = layoutResultsToSvg([layout], ctx.font, ctx.theme, {
      viewport: ctx.projector, formatPolicy: ctx.format, exportedAt: 0,
    });
    expect(svg.match(/data-part="dimension"/g)).toHaveLength(2);
  });

  it('preserves a stroke whose anchor is inside the text, with a diagnostic, and leaves flat inputs alone', () => {
    const short = pipeLine('short', [0, 0, 0], [0.05, 0, 0]);
    const [layout] = run([short, note('value')]).layouts;
    expect(lines(layout!)).toHaveLength(1);
    expect(layout!.derived.pipeConflicts).toEqual(['value']);
    const { pipe3d: _hint, ...flat } = crossing;
    expect(run([flat, note('value')]).layouts[0]).toEqual(run([flat]).layouts[0]);
  });

  it('rejects a leader crossing an earlier label and avoids an earlier leader with the next body', () => {
    const card: ExplicitLayoutInput = {
      ...note('card', [0, 1, 0]), pipe3d: 'tag',
      tag: { target: [0, 0, 0], style: 'card', lines: [{ text: 'AA' }] },
    };
    const [fixed, placed] = run([note('value', [0, 0.5, 0]), card]).layouts;
    expect(segmentLengthInsideRect(lines(placed!)[0]!, fixed!.labelBounds)).toBe(0);
    const pill: ExplicitLayoutInput = {
      ...note('pill', [0, 0.5, 0]), pipe3d: 'tag',
      tag: { style: 'pill', lines: [{ text: 'AA' }] },
    };
    const [first, next] = run([card, pill]).layouts;
    expect(segmentLengthInsideRect(lines(first!)[0]!, next!.labelBounds)).toBe(0);
    expect(next!.derived.tag!.candidate).toBeGreaterThan(0);
  });

  it('uses the projected glyph shape, leaving strokes in a rotated label’s empty corners alone', () => {
    const glyph = makeCenteredGlyphRun(ctx.font, 'AAAAAA', [200, 200], 20, 'external');
    const rotated = glyphQuad({
      ...glyph, rotationCenter: [200, 200], rotationRad: Math.PI / 4,
      unrotatedBounds: { x: 160, y: 190, width: 80, height: 20 },
      bounds: { x: 164, y: 164, width: 72, height: 72 },
    }, ctx.font);
    expect(intervalInQuad({ from: [168, 221], to: [180, 221] }, rotated, 1)).toBeNull();
    expect(intervalInQuad({ from: [150, 200], to: [250, 200] }, rotated, 0)).not.toBeNull();
    // A cap-height unit projects as (20u, -20v) / (1 + 0.2u), relative to the baseline.
    const quad = glyphQuad({
      ...glyph, perspective: [[200, 200], [200 + 20 / 1.2, 200], [200 + 20 / 1.2, 200 - 20 / 1.2], [200, 180]],
    }, ctx.font);
    const half = ctx.font.getWidth(1, glyph.text) / 2;
    expect(quad[0][0]).toBeCloseTo(200 - half * 20 / (1 - 0.2 * half));
    expect(quad[2][1]).toBeCloseTo(200 - 20 * ctx.font.ascender / ctx.font.capHeight / (1 + 0.2 * half));
    const interval = intervalInQuad({ from: [150, 200], to: [250, 200] }, quad, 0)!;
    expect(interval[0]).toBeCloseTo((quad[0][0] - 150) / 100);
    expect(interval[1]).toBeCloseTo((quad[1][0] - 150) / 100);
  });

  it('keeps cut points on the world line while the camera moves and exports the reprojected hits', () => {
    const line = pipeLine('perspective', [-1, 0, -0.5], [1, 0, 0.5]);
    const batch = layoutViewport([line, note('value')], { ...ctx, projector: perspective(0) }, new Map());
    const cut = batch.layouts[0]!;
    const pieces = cut.scenePrimitives.filter(p => p.kind === 'scene-line');
    expect(pieces).toHaveLength(2);
    for (const vertex of [pieces[0]!.to, pieces[1]!.from]) {
      expect(vertex.anchor[2]).toBeCloseTo(vertex.anchor[0] * 0.5, 8);
      expect(vertex.offsetPx).toEqual([0, 0]);
    }
    const projector = perspective(0.2);
    const after = reprojectLayouts([cut], { ...ctx, projector });
    expect(after.hitIndex.hitTest([180, 200], 0)).toBeNull();
    expect(after.hitIndex.hitTest([128, 200], 0)?.dimensionId).toBe(line.id);
    const svg = layoutResultsToSvg(after.layouts, ctx.font, ctx.theme, {
      viewport: projector, formatPolicy: ctx.format, exportedAt: 0,
    });
    const exported = new DOMParser().parseFromString(svg, 'image/svg+xml').querySelectorAll('line');
    expect(exported).toHaveLength(2);
    for (const [i, part] of lines(after.layouts[0]!).entries()) {
      expect(Number(exported[i]!.getAttribute('x1'))).toBeCloseTo(part.from[0], 3);
      expect(Number(exported[i]!.getAttribute('x2'))).toBeCloseTo(part.to[0], 3);
    }
  });

  it('separates crossing leaders without reassigning their targets or changing the pick and export geometry', () => {
    const card = (id: string, side: number): ExplicitLayoutInput => ({
      ...note(id, [-side, 0, 0]), pipe3d: 'tag',
      tag: { target: [side * 0.35, 0, 0], style: 'card', lines: [{ text: 'AA' }] },
    });
    const left = card('left', -1), right = card('right', 1);
    const ray = (layout: LayoutResult) => lines(layout).find(p => p.part === 'leader')!;
    const alone = (input: ExplicitLayoutInput) => ray(run([input]).layouts[0]!);
    expect(segmentsCross(alone(left), alone(right))).toBe(true);
    const batch = run([left, right]);
    const [a, b] = batch.layouts;
    expect(segmentsCross(ray(a!), ray(b!))).toBe(false);
    expect(ray(a!).from).toEqual([165, 200]);
    expect(ray(b!).from).toEqual([235, 200]);
    expect(run([right, left]).layouts.slice().reverse()).toEqual(batch.layouts);
    for (const item of batch.layouts) {
      const { x, y, width, height } = item.derived.tag!.body;
      expect(batch.hitIndex.hitTest([x + width / 2, y + height / 2], 0)?.dimensionId).toBe(item.dimensionId);
    }
    expect(layoutResultsToSvg(batch.layouts, ctx.font, ctx.theme, {
      viewport: ctx.projector, formatPolicy: ctx.format, exportedAt: 0,
    }).match(/data-part="leader"/g)).toHaveLength(2);
  });

  it('opens a gap in one locked crossing leader and preserves the pick and export geometry', () => {
    const card = (id: string, side: number): ExplicitLayoutInput => ({
      ...note(id, [-side, 0, 0]), pipe3d: 'tag',
      tag: { target: [side * 0.35, 0, 0], style: 'card', lines: [{ text: 'AA' }] },
    });
    const tag = { ...ctx.theme.tag, candidateAnglesDeg: [0], candidateDistanceScales: [1] };
    const locked = (a: ExplicitLayoutInput, b: ExplicitLayoutInput) =>
      layoutViewport([a, b], { ...ctx, theme: { ...ctx.theme, tag } }, new Map());
    const a = card('left', -1), b = card('right', 1);
    const batch = locked(a, b);
    expect(locked(b, a).layouts.slice().reverse()).toEqual(batch.layouts);
    const [left, right] = batch.layouts;
    expect(lines(left!)[0]!.from).toEqual([165, 200]);
    expect(lines(right!)[0]!.from).toEqual([235, 200]);
    const full = batch.layouts.find(l => lines(l).length === 1)!;
    const split = batch.layouts.find(l => lines(l).length === 2)!;
    expect(split).toBeDefined();
    expect(lines(split).every(p => !segmentsCross(p, lines(full)[0]!))).toBe(true);
    expect(batch.hitIndex.hitTest([200, 165], 0)?.dimensionId).toBe(full.dimensionId);
    const half = reprojectLayouts([split], ctx);
    expect(half.hitIndex.hitTest([200, 165], 0)).toBeNull();
    expect(layoutResultsToSvg(batch.layouts, ctx.font, ctx.theme, {
      viewport: ctx.projector, formatPolicy: ctx.format, exportedAt: 0,
    }).match(/data-part="leader"/g)).toHaveLength(3);
    for (const side of [0, 0.01]) {
      expect(locked(card('a', side), card('b', -side)).layouts.flatMap(lines)).toHaveLength(2);
    }
  });

  it('keeps cut leader pieces on their common billboard anchor across a zoom', () => {
    const card: ExplicitLayoutInput = {
      ...note('card', [0, 1, 0]), pipe3d: 'tag',
      tag: { target: [0, 0, 0], style: 'card', lines: [{ text: 'AA' }] },
    };
    const tag = { ...ctx.theme.tag, candidateAnglesDeg: [0], candidateDistanceScales: [1] };
    const batch = layoutViewport([note('value', [0, 0.5, 0]), card],
      { ...ctx, theme: { ...ctx.theme, tag } }, new Map());
    const layout = batch.layouts[1]!;
    expect(lines(layout)).toHaveLength(2);
    for (const line of layout.scenePrimitives.filter(p => p.kind === 'scene-line')) {
      expect(line.from.anchor).toEqual(card.tag!.target);
      expect(line.to.anchor).toEqual(card.tag!.target);
    }
    const zoom = reprojectLayouts([layout], { ...ctx, projector: createTestProjector(160) });
    expect(lines(zoom.layouts[0]!)).toEqual(lines(layout));
    expect(zoom.hitIndex.hitTest([200, 150], 0)).toBeNull();
    expect(zoom.hitIndex.hitTest([200, 190], 0)?.part).toBe('leader');
  });

  it('separates tags along the viewport edge when only one off-screen anchor candidate fits', () => {
    const frame: ExplicitLayoutInput = {
      ...note('a'), pipe3d: 'tag',
      tag: { target: [0, 2.2, 0], style: 'frame', lines: [{ text: 'AA' }] },
    };
    const tag = {
      ...ctx.theme.tag, candidateAnglesDeg: [0], candidateDistanceScales: [1],
      upwardBias: { ...ctx.theme.tag.upwardBias, frame: 0 },
    };
    const tags = ['b', 'a', 'c', 'd'].map(id => ({ ...frame, id }));
    const layouts = layoutViewport(tags,
      { ...ctx, theme: { ...ctx.theme, tag } }, new Map()).layouts;
    const [b, a] = layouts;
    for (const [i, layout] of layouts.entries()) {
      expect(layout.labelBounds.y).toBeCloseTo(a!.labelBounds.y);
      for (const other of layouts.slice(i + 1)) {
        expect(rectsOverlap(layout.derived.tag!.body, other.derived.tag!.body)).toBe(false);
      }
    }
    expect(a!.derived.tag?.candidate).toBe(0);
    expect(b!.derived.tag?.candidate).toBeGreaterThan(0);
    expect(rectsOverlap(a!.derived.tag!.body, b!.derived.tag!.body)).toBe(false);
    expect(b!.labelBounds.y).toBeGreaterThan(0);
    expect(b!.labelBounds.y).toBeCloseTo(a!.labelBounds.y);
  });

  describe('leaders starting inside a value frame', () => {
    const tag: ExplicitLayoutInput = {
      ...note('tag', [0, 1, 0]), pipe3d: 'tag',
      tag: { target: [0, 0, 0], style: 'card', lines: [{ text: 'AA' }] },
    };
    const caption = { ...note('caption'), formattedLabel: 'A   A' };
    const place = (value: ExplicitLayoutInput, angles: number[], overlay = false) => {
      const rules = { ...ctx.theme.tag, candidateAnglesDeg: angles, candidateDistanceScales: [1] };
      return layoutViewport([value, tag], { ...ctx, theme: { ...ctx.theme, tag: rules } }, new Map(),
        overlay ? { obstacles: { overlays: () => [{ x: 175, y: 50, width: 50, height: 90 }] } } : {});
    };

    it('keeps the target and clears just the ink when only one tag location is available', () => {
      const batch = place(caption, [90]);
      const placed = batch.layouts[1]!;
      const pieces = lines(placed);
      expect(pieces).toHaveLength(2);
      expect(pieces[0]!.from).toEqual([200, 200]);
      expect(pieces[0]!.to[0]).toBeGreaterThan(203);
      expect(pieces[1]!.from[0]).toBeGreaterThan(211);
      expect(pieces[1]!.to[0]).toBeCloseTo(placed.derived.tag!.body.x);
      expect(placed.derived.pipeConflicts).toBeUndefined();
      const zoom = reprojectLayouts([placed], { ...ctx, projector: createTestProjector(160) });
      expect(lines(zoom.layouts[0]!)).toEqual(pieces);
      expect(zoom.hitIndex.hitTest([209, 200], 0)).toBeNull();
      expect(zoom.hitIndex.hitTest([205, 200], 0)?.part).toBe('leader');
    });

    it('leaves a continuous leader and a diagnostic when a gap would erase the anchor', () => {
      const placed = place({ ...caption, formattedLabel: 'AAAAAA' }, [90]).layouts[1]!;
      expect(lines(placed)).toHaveLength(1);
      expect(lines(placed)[0]!.from).toEqual([200, 200]);
      expect(placed.derived.pipeConflicts).toEqual([caption.id]);
    });

    it('turns through whitespace in a rotated caption and respects fixed overlays', () => {
      const vertical: ExplicitLayoutInput = { ...caption, labelAlong: [0, 1, 0] };
      const placed = place(vertical, [0, 90]).layouts[1]!;
      expect(lines(placed)).toHaveLength(1);
      expect(lines(placed)[0]!.to[1]).toBeCloseTo(200);
      expect(placed.derived.pipeConflicts).toBeUndefined();
      const blocked = place(caption, [90, 0], true).layouts[1]!;
      expect(blocked.derived.tag!.body.x).toBeGreaterThan(250);
      expect(lines(blocked)).toHaveLength(2);
    });

    it('moves only the pipe skew caption after the leader is placed', () => {
      const skew: ExplicitLayoutInput = { ...caption, pipe3d: 'skew', labelAlong: [0, 1, 0] };
      const [moved, placed] = place(skew, [0]).layouts;
      const { pipe3d: _hint, ...unchanged } = skew;
      const fixed = place(unchanged, [0]).layouts[0]!;
      expect(fixed).toEqual(run([unchanged]).layouts[0]);
      expect(moved!.labelBounds).not.toEqual(fixed.labelBounds);
      expect(moved!.primitives).toEqual(projectScenePrimitives(moved!.scenePrimitives, ctx.projector, ctx.font));
      expect(moved!.scenePrimitives[0]).toMatchObject({ at: { anchor: caption.labelAnchor } });
      expect(placed!.derived.pipeConflicts).toBeUndefined();
      expect(lines(placed!)[0]!.from).toEqual([200, 200]);
    });
  });

  it('preserves the existing flat hit policy for an empty caption during a camera move', () => {
    const { pipe3d: _hint, ...flat } = crossing;
    const laidOut = run([flat]).layouts[0]!;
    expect(reprojectLayouts([laidOut], ctx).layouts[0]!.hitRegions).toEqual(laidOut.hitRegions);
  });
});

describe('3D pipe reading visibility', () => {
  function runOf(id: string, pipeSubject: string, length: number, y = 0, x = 0, z = 0): ExplicitLayoutInput {
    return {
      ...note(id), pipeSubject, pipe3d: 'dimension', lod: { tier: 'primary', hideShort: true },
      dimension3d: { from: [x, y, z], to: [x + length, y, z], direction: [0, 1, 0], surfaceM: 0, row: 0 },
    };
  }

  const visible = (inputs: ExplicitLayoutInput[]) => run(inputs).layouts
    .filter(row => row.primitives.length).map(row => row.dimensionId).sort();

  it('keeps a primary value on each short pipe using ownership and a stable tie break, even for opaque ids', () => {
    const a = runOf('a', 'first', 0.05, -1);
    const b = runOf('b', 'first', 0.05, -0.5);
    const c = runOf('c', 'second', 0.03, 0.6);
    const shorter = runOf('short', 'first', 0.02);
    expect(visible([b, c, a, shorter])).toEqual(['a', 'c']);
    expect(visible([shorter, a, c, b])).toEqual(['a', 'c']);
    expect(visible([c, a, runOf('long', 'first', 1)])).toEqual(['c', 'long']);
    expect(visible([shorter, b])).toEqual(['b']);
    const zoom = layoutViewport([a, shorter], { ...ctx, projector: createTestProjector(1000) }, new Map());
    expect(zoom.layouts.every(row => row.primitives.length)).toBe(true);
  });

  it('keeps visible readings in frame when the solver row is too high and the first choice overlaps', () => {
    const high = runOf('high', 'a', 0.7);
    const raised = { ...high, dimension3d: { ...high.dimension3d!, row: 34 } };
    const rows = [raised, ...Array.from({ length: 9 }, (_, i) => runOf('row' + i, String(i), 0.7))];
    const batch = run(rows);
    for (const layout of batch.layouts) {
      expect(layout.primitives.length, layout.dimensionId).toBeGreaterThan(0);
      expect(layout.labelBounds.y, layout.dimensionId).toBeGreaterThanOrEqual(0);
      expect(layout.labelBounds.y + layout.labelBounds.height).toBeLessThanOrEqual(ctx.projector.heightCssPx);
    }
    expect(visible([...rows].reverse())).toEqual(rows.map(r => r.id).sort());
  });

  it('recovers a clipped outer row even when its own branch already has a visible value', () => {
    const low = runOf('low', 'p', 0.7, -0.8);
    const high = runOf('high', 'p', 0.7, 0.4);
    const outer = { ...high, dimension3d: { ...high.dimension3d!, row: 34 } };
    const inputs = [low, outer];
    const batch = run(inputs);
    expect(run([...inputs].reverse()).layouts.slice().reverse()).toEqual(batch.layouts);
    for (const layout of batch.layouts) {
      const b = layout.labelBounds;
      expect(b.y).toBeGreaterThanOrEqual(0);
      expect(b.y + b.height).toBeLessThanOrEqual(ctx.projector.heightCssPx);
      expect(layout.scenePrimitives.filter(p => p.kind === 'scene-triangle')).toHaveLength(2);
      expect(batch.hitIndex.hitTest([b.x + b.width / 2, b.y + b.height / 2], 0)?.dimensionId).toBe(layout.dimensionId);
    }
  });

  it('keeps the longest visible support dimension only on branches with no other kind of length', () => {
    const support = (id: string, length: number, y: number): ExplicitLayoutInput => ({
      ...runOf(id, 'only', length, y), pipeAttaOnly: true,
      lod: { tier: 'secondary', hideShort: true },
    });
    const short = support('short', 0.02, -1);
    const long = support('long', 0.06, 0);
    const other = { ...support('nearby', 0.7, 0), pipeSubject: 'other', pipeAttaOnly: undefined };
    const mixed = { ...long, id: 'mixed', pipeSubject: 'mixed', pipeAttaOnly: undefined };
    const far = { ...long, textHeightM: 0.001 };
    const outside = { ...runOf('outside', 'only', 0.8, 0, 5), pipeAttaOnly: true, lod: long.lod };
    for (const row of [long, far]) {
      const batch = run([short, row, other, mixed, outside]);
      const restored = batch.layouts[1]!;
      expect(restored.derived.declutter?.rank).toBeLessThan(1000);
      expect(restored.primitives.find(p => p.kind === 'glyph-run')?.text).toBe(row.formattedLabel);
      expect(restored.scenePrimitives.filter(p => p.kind === 'scene-triangle')).toHaveLength(2);
      expect(visible([mixed, other, row, short])).toEqual(['long', 'nearby']);
      expect(batch.layouts[0]!.derived.lodHidden).toBe('short-line');
      expect(batch.layouts[3]!.derived.lodHidden).toBe('short-line');
    }
  });

  it('promotes a short or high secondary row on the selected pipe alongside a longer visible reading', () => {
    const long = runOf('long', 'p', 1, -0.6);
    const short = runOf('short', 'p', 0.00655);
    const selected = new Map([['short', 'selected']] as const);
    for (const row of [short, {
      ...short, lod: { tier: 'secondary' as const, hideShort: true },
      dimension3d: { ...short.dimension3d!, row: 34 },
    }]) {
      const inputs = [long, row];
      expect(run(inputs).layouts[1]!.derived.lodHidden).toBe('short-line');
      const batch = layoutViewport(inputs, ctx, selected);
      const reading = batch.layouts[1]!;
      expect(reading.derived.lodHidden).toBeUndefined();
      expect(reading.scenePrimitives.filter(p => p.kind === 'scene-triangle')).toHaveLength(2);
      const b = reading.labelBounds;
      expect(b.y).toBeGreaterThanOrEqual(0);
      expect(batch.hitIndex.hitTest([b.x + b.width / 2, b.y + b.height / 2], 0)?.dimensionId).toBe(row.id);
      expect(batch.layouts[0]!.primitives.length).toBeGreaterThan(0);
      expect(visible(inputs)).toEqual(['long']);
    }
    const flat: ExplicitLayoutInput = { ...short, pipe3d: undefined, dimension3d: undefined,
      lines: [{ from: [0, 0, 0], to: [0.00655, 0, 0], part: 'dimension' }] };
    expect(layoutViewport([flat], ctx, selected).layouts[0]!.derived.lodHidden).toBe('short-line');
  });

  it('promotes a selected angle with its own directions, or a slope, without revealing other detail', () => {
    const detail = { textHeightM: 0.001, lod: { tier: 'detail' as const } };
    const declutter = { rank: 500, group: 'turn', movable: true };
    const angle: ExplicitLayoutInput = {
      ...note('turn'), ...detail, pipe3d: 'angle', declutter,
      arcs: [{ center: [0, 0, 0], normal: [0, 0, 1], radiusM: 0.4, startAngle: 0, endAngle: 1, part: 'dimension' }],
    };
    const dir = { ...note('dir', [0, 0.5, 0]), ...detail, declutter };
    const slope: ExplicitLayoutInput = { ...note('slope', [0, -0.6, 0]), ...detail, pipe3d: 'slope' };
    const inputs = [dir, angle, slope, { ...note('other'), ...detail }];
    const draw = (id: string) => layoutViewport(inputs, ctx, new Map([[id, 'selected']])).layouts
      .filter(row => row.primitives.length).map(row => row.dimensionId);
    expect(visible(inputs)).toEqual([]);
    expect(draw(angle.id)).toEqual(['dir', 'turn']);
    expect(draw(slope.id)).toEqual(['slope']);
    expect(draw('other')).toEqual([]);
  });

  it('excludes secondary, unowned, flat, invisible, and end-on spans from recovery', () => {
    const main = runOf('main', 'p', 0.03);
    const { pipe3d: _hint, ...other } = main;
    const inputs: ExplicitLayoutInput[] = [
      runOf('behind', 'p', 0.1, 0, 0, 2),
      runOf('outside', 'p', 0.1, 0, 3),
      { ...main, id: 'end-on', dimension3d: { ...main.dimension3d!, to: [0, 0, 0.4] } },
      { ...main, id: 'secondary', pipeSubject: 'secondary', lod: { tier: 'secondary', hideShort: true } },
      { ...other, id: 'non-pipe' },
      runOf('unowned:isoline:1', '', 0.05),
    ];
    expect(visible(inputs)).toEqual([]);
    expect(visible([main, ...inputs])).toEqual(['main']);
    const flat = { ...other, dimension3d: undefined, lines: [{ from: [0, 0, 0], to: [0.01, 0, 0], part: 'dimension' }] } as const;
    expect(run([flat]).layouts[0]!.derived.lodHidden).toBe('short-line');
  });

  it('caps a large visible row and both heads together, preserving the value and secondary rank', () => {
    const row = { ...runOf('s', 's', 2, -0.6, -1), textHeightM: 0.64, lod: { tier: 'secondary' as const } };
    const [layout] = run([row]).layouts;
    const glyph = layout!.primitives.find(p => p.kind === 'glyph-run')!;
    expect(glyph.text).toBe(row.formattedLabel);
    expect(glyph.capHeightPx).toBeCloseTo(ctx.theme.sourceTextHeightMaxPx);
    expect(layout!.derived.declutter!.rank).toBeLessThan(1000);
    expect(layout!.scenePrimitives.filter(p => p.kind === 'scene-triangle')).toHaveLength(2);
    const child = { ...note('child', [0, -1.5, 0]), declutter: { rank: 0, parentId: row.id } };
    const [compound] = run([row, child]).layouts;
    expect(compound!.primitives.find(p => p.kind === 'glyph-run')!.capHeightPx).toBeCloseTo(64);
    // A compound row cannot be resized as a unit. Its arrows should still
    // stay legible even when the true-size caption lies outside the view.
    const heads = compound!.scenePrimitives.filter(p => p.kind === 'scene-triangle');
    expect(heads).toHaveLength(2);
    const maxPx = ctx.theme.dimension3d.arrowLengthH * ctx.theme.sourceTextHeightMaxPx;
    const shaft = compound!.scenePrimitives.find(p => p.kind === 'scene-line' && p.part === 'dimension');
    if (shaft?.kind !== 'scene-line') throw new Error('Missing dimension shaft');
    expect(heads.map(head => head.points[0].anchor)).toEqual([shaft.from.anchor, shaft.to.anchor]);
    for (const head of heads) {
      const [tip, a, b] = head.points.map(p => ctx.projector.project(p.anchor));
      expect(Math.hypot((a!.x + b!.x) / 2 - tip!.x, (a!.y + b!.y) / 2 - tip!.y)).toBeCloseTo(maxPx);
    }
  });

  it('keeps the angle, directions and leader together on zoom without trimming either leg', () => {
    const declutter = { rank: 500, group: 'turn', movable: true };
    const main: ExplicitLayoutInput = {
      ...note('turn', [2.4, 0, 0]), pipe3d: 'angle', declutter,
      lines: [
        { from: [0, 0, 0], to: [0.8, 0, 0], part: 'extension' },
        { from: [0, 0, 0], to: [0, 0.8, 0], part: 'extension' },
      ],
      arcs: [{ center: [0, 0, 0], normal: [0, 0, 1], radiusM: 0.5, startAngle: 0, endAngle: 1, part: 'dimension' }],
    };
    const first = { ...note('dir1', [2.1, 0, 0]), declutter };
    const last = { ...note('dir2', [2.2, 0, 0]), declutter };
    const batch = run([main, first, last]);
    const angle = batch.layouts[0]!;
    expect(lines(angle).filter(l => l.part === 'extension')).toHaveLength(2);
    const leader = angle.scenePrimitives.find((p): p is SceneLine => p.kind === 'scene-line' && p.part === 'leader');
    expect(leader).toBeDefined();
    expect(run([last, first, main]).layouts).toEqual([...batch.layouts].reverse());
    const other = reprojectLayouts(batch.layouts, { ...ctx, projector: createTestProjector(120) });
    for (const item of [batch, other]) {
      for (const [i, row] of item.layouts.entries()) {
        const b = row.labelBounds;
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width).toBeLessThanOrEqual(400);
        if (i) expect(rectsOverlap(item.layouts[i - 1]!.labelBounds, b)).toBe(false);
        expect(item.hitIndex.hitTest([b.x + b.width / 2, b.y + b.height / 2], 0)?.dimensionId).toBe(row.dimensionId);
        expect(row.scenePrimitives.find(p => p.kind === 'scene-glyph-run')!.at.anchor).toEqual(leader!.from.anchor);
      }
    }
    const svg = layoutResultsToSvg(other.layouts, ctx.font, ctx.theme, {
      viewport: createTestProjector(120), formatPolicy: ctx.format, exportedAt: 0,
    });
    expect(svg).toContain('data-part="leader"');
    expect(svg).toContain('data-dimension-id="dir1"');
  });

  it('keeps an angle and both directions in the remaining corner between fixed overlays', () => {
    const declutter = { rank: 500, group: 'turn', movable: true };
    const main: ExplicitLayoutInput = {
      ...note('turn', [6, 0, 0]), pipe3d: 'angle', declutter, formattedLabel: '45°',
      arcs: [{ center: [1.1, 1, 0], normal: [0, 0, 1], radiusM: 0.4, startAngle: 0, endAngle: 1, part: 'dimension' }],
    };
    const first = { ...note('dir1', [6, 0, 0]), declutter, formattedLabel: '-Z' };
    const last = { ...note('dir2', [6, 0, 0]), declutter, formattedLabel: '-X 26.6° -Y 45° -Z' };
    const inputs = [main, first, last];
    const overlays = [
      { x: 0, y: 0, width: 400, height: 285 },
      { x: 130, y: 285, width: 270, height: 115 },
    ];
    const batch = layoutViewport(inputs, ctx, new Map(), { obstacles: { overlays: () => overlays } });
    expect(lines(batch.layouts[0]!).some(l => l.part === 'leader')).toBe(true);
    for (const [i, row] of batch.layouts.entries()) {
      const b = row.labelBounds;
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.y + b.height).toBeLessThanOrEqual(ctx.projector.heightCssPx);
      expect(b.x + b.width).toBeLessThanOrEqual(130);
      expect(b.y).toBeGreaterThanOrEqual(285);
      if (i) expect(rectsOverlap(batch.layouts[i - 1]!.labelBounds, b)).toBe(false);
      expect(row.primitives.find(p => p.kind === 'glyph-run')?.text).toBe(inputs[i]!.formattedLabel);
      expect(batch.hitIndex.hitTest([b.x + b.width / 2, b.y + b.height / 2], 0)?.dimensionId).toBe(row.dimensionId);
    }
  });

  it('counts the interior of a solid arrow even with a repeated final vertex', () => {
    const c = [10, 10] as const;
    const face = [[0, 0], [20, 0], c, c] as const;
    expect(intervalInQuad({ from: [8, 2], to: [12, 2] }, face, 0)).toEqual([0, 1]);
    expect(intervalInQuad({ from: [0, 8], to: [2, 8] }, face, 0)).toBeNull();
  });
});

describe('pipe overview', () => {
  const tags: ExplicitLayoutInput[] = Array.from({ length: 18 }, (_, index) => ({
    ...note('tag-' + index), pipe3d: 'tag', canGroup: true, pipeSubject: String(index % 3),
    tag: { target: [(index % 3 - 1) / 8, 0, 0], style: 'card', lines: [{ text: 'AAAA' }] },
  }));
  const reference: ExplicitLayoutInput = {
    ...tags[0]!, id: 'reference', tag: { ...tags[0]!.tag!, pipeReference: true },
  };
  const inputs = [...tags, reference];
  const foldedIds = (layouts: readonly LayoutResult[]) => layouts
    .filter(l => l.derived.lodHidden === 'dense-tag').map(l => l.dimensionId).sort();

  it('preserves references, single-pipe views and explicitly expanded tags', () => {
    const folded = foldedIds(run(inputs).layouts);
    expect(folded.length).toBeGreaterThan(0);
    expect(folded).not.toContain(reference.id);
    expect(foldedIds(run([...inputs].reverse()).layouts)).toEqual(folded);
    expect(foldedIds(run(inputs.map(t => ({ ...t, pipeSubject: 'same' }))).layouts)).toEqual([]);
    expect(foldedIds(run(inputs.map(t => ({ ...t, canGroup: false }))).layouts)).toEqual([]);
  });

  it('reduces padding on a crowded single branch without folding readings or shrinking text', () => {
    const text = 'A'.repeat(16);
    const cards = tags.map(t => ({
      ...t, pipeSubject: 'single', tag: { ...t.tag!, lines: [{ text }] },
    }));
    const original = run([cards[0]!]).layouts[0]!.derived.tag!.body;
    const compact = run(cards);
    const expanded = run(cards.map(t => ({ ...t, canGroup: false })));
    const selected = layoutViewport(cards, ctx, new Map([[cards[0]!.id, 'selected']]));
    expect(selected.layouts[0]!.derived.tag!.body.height).toBeCloseTo(original.height);
    for (const [i, item] of compact.layouts.entries()) {
      expect(item.derived.tag!.body.height).toBeLessThan(original.height);
      expect(expanded.layouts[i]!.derived.tag!.body.height).toBeCloseTo(original.height);
      const glyph = item.primitives.find(p => p.kind === 'glyph-run');
      expect(glyph).toMatchObject({ text, capHeightPx: ctx.theme.tag.textHeightPx });
      const anchor = ctx.projector.project(cards[i]!.tag!.target!);
      expect(lines(item)[0]!.from).toEqual([anchor.x, anchor.y]);
    }
  });

  it('packs only adjacent X/Y rows on crowded reference cards, retaining every line and leader target', () => {
    const text = ['A', 'X 1', 'Y 2', 'PE 3', 'A'.repeat(30)];
    const refs: ExplicitLayoutInput[] = Array.from({ length: 6 }, (_, i) => ({
      ...reference, id: 'ref' + i, pipeSubject: String(i),
      tag: { ...reference.tag!, target: [(i % 3 - 1) * 0.8, i < 3 ? 0.45 : -0.45, 0],
        lines: text.map(value => ({ text: value })) },
    }));
    const batch = run(refs);
    const expanded = run(refs.map(t => ({ ...t, canGroup: false })));
    const original = run([refs[0]!]).layouts[0]!.derived.tag!.body;
    const selected = layoutViewport(refs, ctx, new Map([['ref0', 'selected']]));
    expect(selected.layouts[0]!.derived.tag!.body.height).toBe(original.height);
    const svg = layoutResultsToSvg(batch.layouts, ctx.font, ctx.theme, {
      viewport: ctx.projector, formatPolicy: ctx.format, exportedAt: 0,
    });
    for (const [i, item] of batch.layouts.entries()) {
      const b = item.derived.tag!.body;
      expect(expanded.layouts[i]!.derived.tag!.body.height).toBe(original.height);
      expect(b.height).toBeLessThan(original.height);
      const glyphs = item.primitives.filter(p => p.kind === 'glyph-run');
      expect(glyphs.map(g => g.text)).toEqual(text);
      expect(glyphs.every(g => g.capHeightPx === ctx.theme.tag.textHeightPx)).toBe(true);
      expect(glyphs[0]!.bounds.y).toBeLessThan(glyphs[1]!.bounds.y);
      expect(glyphs[1]!.bounds.y).toBeCloseTo(glyphs[2]!.bounds.y);
      expect(glyphs[1]!.bounds.x + glyphs[1]!.bounds.width).toBeLessThan(glyphs[2]!.bounds.x);
      const source = refs[i]!.tag!.target!;
      const target = ctx.projector.project(source);
      expect(lines(item)[0]!.from).toEqual([target.x, target.y]);
      expect(batch.hitIndex.hitTest([b.x + b.width / 2, b.y + b.height / 2], 0)?.dimensionId).toBe(item.dimensionId);
      expect(svg).toContain('data-dimension-id="' + item.dimensionId + '"');
    }
  });

  it('folds drawing, picking and SVG together and reveals a selected tag until deselected', () => {
    const initial = run(inputs);
    const id = foldedIds(initial.layouts)[0]!;
    const tag = initial.layouts.find(l => l.dimensionId === id)!;
    expect(tag.primitives).toEqual([]);
    expect(tag.scenePrimitives).toEqual([]);
    expect(tag.hitRegions).toEqual([]);
    const svg = (layouts: readonly LayoutResult[]) => layoutResultsToSvg(layouts, ctx.font, ctx.theme, {
      viewport: ctx.projector, formatPolicy: ctx.format, exportedAt: 0,
    });
    expect(svg(initial.layouts)).not.toContain('data-dimension-id="' + id + '"');
    const active = layoutViewport(inputs, ctx, new Map([[id, 'selected']]));
    const b = active.layouts.find(l => l.dimensionId === id)!.derived.tag!.body;
    expect(active.hitIndex.hitTest([b.x + b.width / 2, b.y + b.height / 2], 0)?.dimensionId).toBe(id);
    expect(svg(active.layouts)).toContain('data-dimension-id="' + id + '"');
    expect(foldedIds(run(inputs).layouts)).toContain(id);
  });
});

it('keeps a selected slope clear of its own arrow and restores its short shaft', () => {
  const input: ExplicitLayoutInput = {
    ...note('slope'), pipe3d: 'slope', formattedLabel: 'slope -2.1%',
    lines: [{ from: [-0.1, 0, 0], to: [0.1, 0, 0], part: 'dimension' }],
    arrowLines: [{ from: [0.1, 0, 0], to: [0, 0.03, 0] }, { from: [0.1, 0, 0], to: [0, -0.03, 0] }],
  };
  const layout = layoutViewport([input], ctx, new Map([['slope', 'selected']])).layouts[0]!;
  expect(lines(layout).some(l => l.part === 'dimension')).toBe(true);
  const glyph = layout.primitives.find(p => p.kind === 'glyph-run')!;
  expect(glyph.text).toBe('slope -2.1%');
  for (const stroke of lines(layout)) expect(intervalInQuad(stroke, glyphQuad(glyph, ctx.font), 4)).toBeNull();
});

it('places a slope beside its shaft with an external leader in a shallow viewport', () => {
  const original = createTestProjector();
  const narrow = {
    ...ctx,
    projector: {
      ...original, heightCssPx: 34,
      project: (p: Vec3) => ({ ...original.project(p), y: 17 - p[1] * 100 }),
      unproject: ({ x, y, depth }: { x: number; y: number; depth: number }): Vec3 =>
        [(x - 200) / 100, (17 - y) / 100, depth],
    },
  };
  const slope: ExplicitLayoutInput = {
    ...note('slope'), pipe3d: 'slope', formattedLabel: 'slope -2.1%',
    lines: [{ from: [-0.1, 0, 0], to: [0.1, 0, 0], part: 'dimension' }],
    arrowLines: [{ from: [0.1, 0, 0], to: [0, 0.04, 0] }, { from: [0.1, 0, 0], to: [0, -0.04, 0] }],
  };
  const batch = layoutViewport([slope], narrow, new Map([['slope', 'selected']]));
  const result = batch.layouts[0]!;
  const b = result.labelBounds;
  expect(lines(result).map(line => line.part)).toContain('leader');
  expect(lines(result).filter(line => line.part === 'arrow')).toHaveLength(2);
  expect(lines(result).some(line => line.part === 'dimension')).toBe(true);
  expect(b.y).toBeGreaterThanOrEqual(0);
  expect(b.y + b.height).toBeLessThanOrEqual(34);
  const glyph = result.primitives.find(p => p.kind === 'glyph-run')!;
  for (const line of lines(result)) expect(intervalInQuad(line, glyphQuad(glyph, ctx.font), 4)).toBeNull();
  expect(batch.hitIndex.hitTest([b.x + b.width / 2, b.y + b.height / 2], 0)?.dimensionId).toBe('slope');
  expect(reprojectLayouts([result], narrow).layouts[0]!.primitives).toEqual(result.primitives);
});

it('跨端 LOD 样例中仅有的短主尺寸能恢复为可读数值', async () => {
  const { short } = (await import('@/fixtures/lod.json')).default;
  const half = short.lengthMm / 2000;
  const input: ExplicitLayoutInput = {
    ...note('only', [0, 0.02, 0]), formattedLabel: short.text, textHeightM: short.heightMm / 1000,
    pipeSubject: 'p', pipe3d: 'dimension', lod: { tier: 'primary', hideShort: true },
    dimension3d: { from: [-half, 0, 0], to: [half, 0, 0], direction: [0, 1, 0], row: 0, surfaceM: 0 },
  };
  const context = { ...ctx, projector: createTestProjector(1000 / short.mmPerPixel) };
  const result = layoutViewport([input], context, new Map()).layouts[0]!;
  expect(result.primitives.find(p => p.kind === 'glyph-run')?.text).toBe(short.text);
});
