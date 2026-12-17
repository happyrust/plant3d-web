import { glyphQuad, glyphStrokes, inkInterval, intervalInQuad } from '../../geometry/inkQuad';
import { polygonBounds } from '../../geometry/obstacleGeometry';
import { createRectGrid, RECT_GRID_CELL_PX } from '../../geometry/rectGrid';
import { isClippedPrimitive, isSceneVertexVisible } from '../../geometry/sceneGeometry';
import { EPSILON } from '../../vec';
import { convexQuadsOverlap } from '../declutterPolicy';

import { rectCorners } from './screen';

import type { ScreenQuad } from '../../geometry/homography';
import type { ScreenSegment } from '../../geometry/obstacleGeometry';
import type {
  Vec2, ExplicitLayoutInput, LayoutResult, NormalizedDimensionInput, SceneLine, ScreenGlyphRun, ScreenLinePart, ScreenRect,
} from '../../types';
import type { LayoutContext } from '../context';

export type Context = Omit<LayoutContext, 'interaction'>;
export type Input = ExplicitLayoutInput | NormalizedDimensionInput;
export type Label = {
  owner: LayoutResult;
  quad: ScreenQuad;
  bounds: ScreenRect;
  glyph?: ScreenGlyphRun;
  ink?: readonly ScreenSegment[];
};

/** Trace only the captions that contain a protected tag endpoint. Opaque
 * tag bodies always occupy the whole box, including the space between letters. */
export function leaderInkInterval(line: ScreenSegment, label: Label, ctx: Context) {
  if (!label.glyph) return null;
  label.ink ??= glyphStrokes(ctx.font, label.glyph);
  return inkInterval(line, label.ink, strokePadding(ctx));
}

export function onScreen(box: ScreenRect, viewport: ScreenRect): boolean {
  return box.x >= viewport.x && box.y >= viewport.y
    && box.x + box.width <= viewport.x + viewport.width
    && box.y + box.height <= viewport.y + viewport.height;
}

/** A pipe angle moves its captions as a group. Its arc and legs are fixed. */
export function allowsPipeCuts(input: Input, part: ScreenLinePart): boolean {
  if (!('pipe3d' in input)) return false;
  return input.pipe3d === 'dimension' || input.pipe3d === 'slope' || input.pipe3d === 'tag'
    || (input.pipe3d === 'angle' && part === 'leader');
}

function cuttable(line: SceneLine): boolean {
  return line.part === 'dimension' || line.part === 'leader' || line.part === 'extension';
}

export type Stroke = ScreenSegment & {
  part: ScreenLinePart;
  // A filled arrow projects to three edge hit regions. Keep the face for
  // clearance, including a small label entirely inside a large arrow.
  face?: ScreenQuad;
  source?: SceneLine;
};

/** Traverse the scene and its projected snapshot in lockstep (LayoutResult). */
export function* projectedItems(layout: LayoutResult) {
  let index = 0;
  for (const item of layout.scenePrimitives) {
    const screen = layout.primitives[index]!;
    index += item.kind === 'scene-triangle' ? 3 : 1;
    let stroke: Stroke | undefined;
    if (screen.kind === 'line' && !isClippedPrimitive(screen)) {
      if (item.kind === 'scene-triangle') {
        const edge = layout.primitives[index - 1]!;
        if (edge.kind === 'line') {
          // Repeating the last vertex gives the triangle the same separating axes.
          stroke = { ...screen, face: [screen.from, screen.to, edge.from, edge.from] };
        }
      } else if (item.kind === 'scene-line') {
        stroke = { ...screen, source: cuttable(item) ? item : undefined };
      }
    }
    yield { item, screen, stroke };
  }
}

export function* strokesOf(layout: LayoutResult): Iterable<Stroke> {
  for (const { screen, stroke } of projectedItems(layout)) {
    if (stroke) yield stroke;
    if (screen.kind !== 'path' || screen.part !== 'dimension' || isClippedPrimitive(screen)) continue;
    for (let i = 1; i < screen.points.length; i++) {
      yield { from: screen.points[i - 1]!, to: screen.points[i]!, part: screen.part };
    }
  }
}

export function strokeBounds(stroke: Stroke): ScreenRect {
  return stroke.face ? polygonBounds(stroke.face) : lineBounds(stroke);
}

export function touches(stroke: Stroke, label: Label, margin: number): boolean {
  return stroke.face
    ? convexQuadsOverlap(stroke.face, label.quad, margin)
    : intervalInQuad(stroke, label.quad, margin) !== null;
}

/** A clipped end is not the source vertex. Cutting there would move the endpoint on reprojection. */
export function canOpenGap(
  line: SceneLine, interval: readonly [number, number], ctx: Context,
): boolean {
  return interval[0] > EPSILON && interval[1] < 1 - EPSILON
    && isSceneVertexVisible(line.from, ctx.projector) && isSceneVertexVisible(line.to, ctx.projector);
}

export function blocks(stroke: Stroke, label: Label, margin: number, ctx: Context): boolean {
  if (!stroke.source) return touches(stroke, label, margin);
  const interval = intervalInQuad(stroke, label.quad, margin);
  return interval !== null && !canOpenGap(stroke.source, interval, ctx);
}

export function labelsOf(owner: LayoutResult, ctx: Context): Label[] {
  const body = owner.derived.tag?.body;
  if (body) return [{ owner, quad: rectCorners(body), bounds: body }];
  const labels: Label[] = [];
  for (const glyph of owner.primitives) {
    if (glyph.kind !== 'glyph-run' || !glyph.text || isClippedPrimitive(glyph)) continue;
    const quad = glyphQuad(glyph, ctx.font);
    const bounds = polygonBounds(quad);
    if (bounds.width > 0 && bounds.height > 0) labels.push({ owner, quad, bounds, glyph });
  }
  return labels;
}

function lineBounds({ from, to }: ScreenSegment): ScreenRect {
  return {
    x: Math.min(from[0], to[0]), y: Math.min(from[1], to[1]),
    width: Math.abs(to[0] - from[0]), height: Math.abs(to[1] - from[1]),
  };
}

export function screenIndex<T>(viewport: ScreenRect) {
  // The clearance passes query glyphs and arrowheads, much smaller than
  // the hit-test grid's typical regions. Keep the same closed extents.
  const grid = createRectGrid(viewport, RECT_GRID_CELL_PX / 2);
  const entries: T[] = [];
  return {
    add(entry: T, box: ScreenRect) {
      grid.insert(entries.length, box.x, box.y, box.x + box.width, box.y + box.height);
      entries.push(entry);
    },
    *near(box: ScreenRect) {
      for (const id of grid.query(box.x, box.y, box.x + box.width, box.y + box.height)) yield entries[id]!;
    },
  };
}

export function strokePadding({ theme }: Context): number {
  return (theme.dimension3d.textStrokeWidthPx + theme.dimensionStrokeWidthPx) / 2;
}

export function inkPadding(ctx: Context): number {
  return ctx.theme.dimension3d.textHaloWidthPx + strokePadding(ctx);
}

export function withConflicts(layout: LayoutResult, ids: Set<string>): LayoutResult {
  return ids.size === 0 ? layout : {
    ...layout, derived: { ...layout.derived, pipeConflicts: [...ids].sort() },
  };
}

// Start perpendicular to the reading direction, testing opposite sides
// in pairs. Step by half a cap height, with a bounded search radius.
export function* noteOffsets(height: number, rotation: number, limit = 8): Iterable<Vec2> {
  for (let step = 0.5; step <= limit; step += 0.5) {
    for (let i = 0; i < 16; i++) {
      const theta = rotation + Math.PI / 2 + Math.PI * (i % 2 + Math.floor(i / 2) / 8);
      yield [step * height * Math.cos(theta), step * height * Math.sin(theta)];
    }
  }
}

// Search the entire usable area including the four edges. Bound the
// number of slots even for very small labels on large viewports.
export function scanViewport(
  viewport: ScreenRect, box: Pick<ScreenRect, 'width' | 'height'>, step: number, visit: (x: number, y: number) => void,
) {
  const dx = viewport.width - box.width, dy = viewport.height - box.height;
  const cols = Math.max(1, Math.ceil(dx / step)), rows = Math.max(1, Math.ceil(dy / step));
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++) visit(viewport.x + dx * i / cols, viewport.y + dy * j / rows);
  }
}
