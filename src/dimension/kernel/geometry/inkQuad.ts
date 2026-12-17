import { traceFramedGlyphRun, traceGlyphRun } from '../glyph/glyphTrace';
import { EPSILON } from '../vec';

import { applyHomography, unitSquareToQuad } from './homography';
import { polygonArea } from './obstacleGeometry';

import type { ScreenQuad } from './homography';
import type { ScreenSegment } from './obstacleGeometry';
import type { LffFont } from '../glyph/lffParser';
import type { ScreenGlyphRun, ScreenRect, Vec2 } from '../types';

/** The SVG path and any test against a value's strokes must see the same projected ink. */
export function projectedGlyphStrokes(font: LffFont, text: string, perspective: ScreenQuad): ScreenSegment[] {
  const map = unitSquareToQuad(perspective);
  // The trace grows down, the frame's v axis grows up.
  const screen = ([u, v]: Vec2) => applyHomography(map, [u, -v]);
  return traceFramedGlyphRun(font, text).map(({ from, to }) => ({ from: screen(from), to: screen(to) }));
}

/** Trace view-plane text about the same centre as the viewport and SVG. */
export function glyphStrokes(font: LffFont, glyph: ScreenGlyphRun): readonly ScreenSegment[] {
  if (glyph.perspective) return projectedGlyphStrokes(font, glyph.text, glyph.perspective);
  const ink = traceGlyphRun(font, glyph);
  if (!glyph.rotationRad || !glyph.rotationCenter) return ink;
  const turn = rotationAround(glyph.rotationCenter, glyph.rotationRad);
  return ink.map(({ from, to }) => ({ from: turn(from), to: turn(to) }));
}

function rotationAround([cx, cy]: Vec2, radians: number) {
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return ([x, y]: Vec2): Vec2 => [
    cx + (x - cx) * cos - (y - cy) * sin,
    cy + (x - cx) * sin + (y - cy) * cos,
  ];
}

/** A degenerate frame or one crossing the eye plane cannot prove separation. */
export function quadBracketsLabel(quad: ScreenQuad, box: ScreenRect): boolean {
  const area = box.width * box.height;
  if (!(area > 0)) return false;
  const ratio = polygonArea(quad) / area;
  return ratio >= 0.05 && ratio <= 1.2;
}

/** Frame coordinates use the same baseline and homography as glyph tracing for SVG. */
export function glyphQuad(glyph: ScreenGlyphRun, font: LffFont): ScreenQuad {
  const { perspective, rotationRad, rotationCenter, unrotatedBounds } = glyph;
  if (perspective) {
    const map = unitSquareToQuad(perspective);
    const half = font.getWidth(1, glyph.text) / 2;
    const top = font.ascender / font.capHeight;
    const bottom = font.descender / font.capHeight;
    const quad: ScreenQuad = [
      applyHomography(map, [-half, bottom]), applyHomography(map, [half, bottom]),
      applyHomography(map, [half, top]), applyHomography(map, [-half, top]),
    ];
    if (quadBracketsLabel(quad, glyph.bounds)) return quad;
  }
  const rotated = !perspective && rotationRad && rotationCenter && unrotatedBounds;
  const { x, y, width, height } = rotated ? unrotatedBounds : glyph.bounds;
  const corners: ScreenQuad = [[x, y], [x + width, y], [x + width, y + height], [x, y + height]];
  if (!rotated) return corners;
  const turn = rotationAround(rotationCenter, rotationRad);
  return [turn(corners[0]), turn(corners[1]), turn(corners[2]), turn(corners[3])];
}

/** Clip the segment against inward half-planes, offset by a CSS-pixel stroke radius. */
export function intervalInQuad(
  { from, to }: ScreenSegment,
  quad: ScreenQuad,
  padding: number,
): readonly [number, number] | null {
  const [a, b, c] = quad;
  const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (Math.abs(area) <= EPSILON) return null;
  const winding = Math.sign(area);
  let entry = 0;
  let exit = 1;
  for (let i = 0; i < 4; i++) {
    const start = quad[i]!;
    const end = quad[(i + 1) % 4]!;
    // A solid arrow is a triangle with a repeated final corner.
    if (start === end) continue;
    const nx = (start[1] - end[1]) * winding;
    const ny = (end[0] - start[0]) * winding;
    const d = nx * (from[0] - start[0]) + ny * (from[1] - start[1]) + padding * Math.hypot(nx, ny);
    const delta = nx * (to[0] - from[0]) + ny * (to[1] - from[1]);
    if (Math.abs(delta) <= EPSILON) {
      if (d <= 0) return null;
    } else if (delta > 0) {
      entry = Math.max(entry, -d / delta);
    } else {
      exit = Math.min(exit, -d / delta);
    }
    if (exit - entry <= EPSILON) return null;
  }
  return [entry, exit];
}

/**
 * One continuous gap between the first and last ink contact. Each stroke
 * has a rectangular middle and two round caps, as in the SVG. The radius
 * accounts for the widths of both the text and the line going through it.
 */
export function inkInterval(
  line: ScreenSegment, ink: readonly ScreenSegment[], radius: number,
): readonly [number, number] | null {
  const vx = line.to[0] - line.from[0];
  const vy = line.to[1] - line.from[1];
  const length = Math.hypot(vx, vy);
  if (length <= EPSILON || radius <= 0) return null;
  let first = 1;
  let last = 0;

  function include(start: number, end: number) {
    if (end <= 0 || start >= 1) return;
    first = Math.min(first, Math.max(0, start));
    last = Math.max(last, Math.min(1, end));
  }

  function includeCap([x, y]: Vec2) {
    const sx = x - line.from[0];
    const sy = y - line.from[1];
    const distance = (vx * sy - vy * sx) / length;
    if (Math.abs(distance) >= radius) return;
    const centre = (sx * vx + sy * vy) / length;
    const halfChord = Math.sqrt(radius ** 2 - distance ** 2);
    include((centre - halfChord) / length, (centre + halfChord) / length);
  }

  // Each stroke is a capsule. Reject disjoint bounds before constructing
  // its normal, corners and cap intersections (especially for two long runs).
  const left = Math.min(line.from[0], line.to[0]) - radius;
  const right = Math.max(line.from[0], line.to[0]) + radius;
  const top = Math.min(line.from[1], line.to[1]) - radius;
  const bottom = Math.max(line.from[1], line.to[1]) + radius;
  for (const { from, to } of ink) {
    if ((from[0] < left && to[0] < left) || (from[0] > right && to[0] > right)
      || (from[1] < top && to[1] < top) || (from[1] > bottom && to[1] > bottom)) continue;
    includeCap(from);
    includeCap(to);
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const size = Math.hypot(dx, dy);
    if (size <= EPSILON) continue;
    const nx = -dy * radius / size;
    const ny = dx * radius / size;
    const span = intervalInQuad(line, [
      [from[0] - nx, from[1] - ny], [to[0] - nx, to[1] - ny],
      [to[0] + nx, to[1] + ny], [from[0] + nx, from[1] + ny],
    ], 0);
    if (span) include(...span);
  }
  return first < last ? [first, last] : null;
}
