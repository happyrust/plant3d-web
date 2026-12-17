import { polygonBounds } from '../../geometry/obstacleGeometry';
import { isClippedPrimitive, projectScenePrimitives } from '../../geometry/sceneGeometry';
import {
  expandRect,
  makeGlyphHitRegion,
  makeLineHitRegion,
  makeMarkerHitRegion,
  makePathHitRegions,
} from '../../geometry/screenGeometry';

import type { HitRegion, LayoutResult, ScreenRect } from '../../types';
import type { LayoutContext } from '../context';

/** Hit regions and export geometry follow the same scene strokes as the GPU. */
export function projectLayoutSnapshot(
  layout: LayoutResult,
  { projector, font, theme }: Pick<LayoutContext, 'projector' | 'font' | 'theme'>,
): LayoutResult {
  if (layout.scenePrimitives.length === 0) return layout;
  const primitives = projectScenePrimitives(layout.scenePrimitives, projector, font);
  const hitRegions: HitRegion[] = [];
  const tag = layout.derived.tag;
  let body: ScreenRect | undefined;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const primitive of primitives) {
    if (isClippedPrimitive(primitive)) continue;
    if (primitive.kind === 'line') {
      hitRegions.push(makeLineHitRegion(primitive, theme.dimensionStrokeWidthPx));
    } else if (primitive.kind === 'path') {
      if (tag && primitive.tone === 'tag-fill') body = polygonBounds(primitive.points);
      if (!tag) hitRegions.push(...makePathHitRegions(primitive, theme.dimensionStrokeWidthPx));
    } else if (primitive.kind === 'marker') {
      hitRegions.push(makeMarkerHitRegion(primitive));
    } else if (!tag) {
      hitRegions.push(makeGlyphHitRegion(primitive));
      const rect = primitive.bounds;
      left = Math.min(left, rect.x);
      top = Math.min(top, rect.y);
      right = Math.max(right, rect.x + rect.width);
      bottom = Math.max(bottom, rect.y + rect.height);
    }
  }
  if (body) hitRegions.push({ kind: 'rect', rect: body, part: 'label' });
  const empty = { x: 0, y: 0, width: 0, height: 0 };
  const labelBounds = body
    ? expandRect(body, theme.tag.bodyMarginPx)
    : Number.isFinite(left)
      ? expandRect({ x: left, y: top, width: right - left, height: bottom - top }, theme.labelPaddingPx / 2)
      : empty;
  return {
    ...layout, primitives, hitRegions, labelBounds,
    derived: tag ? { ...layout.derived, tag: { ...tag, body: body ?? empty } } : layout.derived,
  };
}
