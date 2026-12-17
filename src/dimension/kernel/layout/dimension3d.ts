import { stablePerpendicular } from '../geometry/planeBasis';
import {
  isClippedPrimitive,
  makeSceneLine,
  projectScenePrimitives,
  projectSceneVertex,
  projectTextFrameQuad,
  sceneGlyph,
  sceneGlyphInFrame,
  sceneVertex,
} from '../geometry/sceneGeometry';
import {
  makeGlyphHitRegion,
  makeLineHitRegion,
} from '../geometry/screenGeometry';
import { resolveDimensionStyleRole } from '../theme';
import {
  add3,
  cross3,
  dot3,
  EPSILON,
  length3,
  lerp3,
  scale3,
  sub3,
  tryNormalize3,
} from '../vec';

import { registerDeclutterAlternates } from './declutterPolicy';
import { emptyLayout } from './linear';
import {
  lodCloseUpLineScale,
  lodProjectedSourceTextHeightPx,
  lodSecondaryFar,
  lodShortLine,
} from './shared/lod';
import { labelBoundsOf, rectCorners } from './shared/screen';

import type {
  ExplicitDimension3dInput,
  ExplicitLayoutInput,
  ExplicitLodHiddenReason,
  HitRegion,
  LayoutResult,
  SceneGlyphRun,
  ScenePrimitive,
  SceneTextFrame,
  SceneTriangle,
  ScreenGlyphRun,
  ScreenLine,
  ScreenLinePart,
  Vec2,
  Vec3,
} from '../types';
import type { LayoutContext } from './context';

type Quad = readonly [Vec2, Vec2, Vec2, Vec2];

/**
 * View ray through `point` in Design Space, pointing away from the camera.
 * Exact for a perspective camera (the near/far unprojections of the point's
 * own pixel); the camera's forward axis is the fallback when the projector
 * cannot unproject.
 */
function viewDirectionAt(point: Vec3, context: LayoutContext): Vec3 {
  const { projector } = context;
  const screen = projector.project(point);
  const near = projector.unproject({ x: screen.x, y: screen.y, depth: -1 });
  const far = projector.unproject({ x: screen.x, y: screen.y, depth: 1 });
  const ray = sub3(far, near);
  if (!ray.every(Number.isFinite)) return projector.forward;
  return tryNormalize3(ray) ?? projector.forward;
}

/**
 * True-3D presentation of a solver-authored running dimension (reference
 * drawing style, 2026-09-12). Everything is built in Design Space in units of
 * the text height `h = max(source cheight, theme floor · worldPerPixel)`:
 *
 * - the dimension line moves out along the solver's `dim_dir` to
 *   `surface + standoff·h + row·rowSpacing·h`, so it clears the pipe body
 *   and the solver's atta / main rows stay apart at every distance;
 * - extension lines start just outside the pipe surface and overshoot the
 *   dimension line (GB/T 4458.4 / ISO 129-1 drawing convention);
 * - the value text lies in the plane that contains the dimension line and
 *   faces the camera (rotated about the line), reads left → right (vertical
 *   runs read upwards, ISO 129-1 §4.1.1) and sits above the line, not in a
 *   break (ISO 129-1 §5.7.2);
 * - filled arrowheads are triangles in the same plane; when the value does
 *   not fit between them the heads flip outwards and the text moves past one
 *   end (ISO 129-1 §5.7.3 a, PML `sepSmallDim`).
 *
 * The solver's value, segmentation, row and along-line text position are
 * untouched; the contract's own arrow strokes are not drawn here because the
 * line they were attached to has moved. LOD follows the flat presentation
 * (S3); the projected text quad is exported for the pairwise declutter (S1).
 */
export function layoutDimension3d(
  input: ExplicitLayoutInput,
  spec: ExplicitDimension3dInput,
  context: LayoutContext,
  recoverSecondary = false,
): LayoutResult {
  const { theme, projector, font } = context;
  const rules = theme.dimension3d;
  const styleRole = resolveDimensionStyleRole(input.role, context.interaction);
  const label = input.formattedLabel;
  const hidden = (reason: ExplicitLodHiddenReason): LayoutResult =>
    emptyLayout(input.id, input.labelPinned, label, reason);
  const empty = (): LayoutResult => emptyLayout(input.id, input.labelPinned, label);

  const normal = tryNormalize3(spec.direction);
  const axisMid = lerp3(spec.from, spec.to, 0.5);
  const metresPerPixel = projector.worldPerPixelAt(axisMid);
  if (!normal || !Number.isFinite(metresPerPixel) || metresPerPixel <= EPSILON) {
    return empty();
  }

  const sourceHeightM = input.textHeightM !== undefined && input.textHeightM > 0
    ? input.textHeightM
    : 0;
  const lodProjectedPx = lodProjectedSourceTextHeightPx(input.textHeightM, metresPerPixel);
  const h = Math.max(sourceHeightM, rules.textFloorPx * metresPerPixel);
  const idealHeightPx = h / metresPerPixel;

  // Level of detail (S3), same rules as the flat presentation: a secondary
  // (atta) row disappears while the source text height projects below the
  // theme floor; a running dimension disappears once its line is shorter
  // than its own value text.
  // Only the secondary floor applies here (no detail tier for 3D running
  // dimensions); `metresPerPixel` is already finite and positive.
  if (!recoverSecondary && lodSecondaryFar(input.lod, lodProjectedPx, theme)) {
    return hidden('secondary-far');
  }

  const standoff = spec.surfaceM + (rules.standoffH + spec.row * rules.rowSpacingH) * h;
  const lineStart = add3(spec.from, scale3(normal, standoff));
  const lineEnd = add3(spec.to, scale3(normal, standoff));
  const along = tryNormalize3(sub3(lineEnd, lineStart));
  if (!along) return empty();
  const startScreen = projectSceneVertex(sceneVertex(lineStart), projector);
  const endScreen = projectSceneVertex(sceneVertex(lineEnd), projector);
  const lineLengthPx = Math.hypot(
    endScreen[0] - startScreen[0],
    endScreen[1] - startScreen[1],
  );
  const labelWidthPx = font.getWidth(idealHeightPx, label);
  // The short-line rule measures the line against the value at the readable
  // cap, as the flat presentation does (`resolveTextHeightPx`), not at the
  // text's true size: 3D text grows with the zoom exactly like its line, so
  // against the true-size width a dimension shorter than its own value (a
  // 40 mm run under 35 mm text) fails the rule at every distance and can
  // never be brought on screen — level of detail turns into deletion (live
  // sweep, 2026-11-11). Below the cap the two widths are the same, so mid
  // and far views are untouched; on a close-up the line outgrows the capped
  // width and the dimension appears, heads and value outside (`fits` below).
  const lodLabelWidthPx = idealHeightPx > theme.sourceTextHeightMaxPx
    ? font.getWidth(theme.sourceTextHeightMaxPx, label)
    : labelWidthPx;
  const lineScale = lodCloseUpLineScale(input.textHeightM, lodProjectedPx, theme);
  if (
    input.lod?.hideShort
    && label.length > 0
    && lodShortLine(lineLengthPx * lineScale, lodLabelWidthPx, theme, input.lod.tier)
  ) {
    return hidden('short-line');
  }

  // Text plane: contains the dimension line, turned about it to face the
  // camera. `up` is the in-plane direction across the line; its sign and the
  // reading direction are fixed on screen below.
  const mid = lerp3(lineStart, lineEnd, 0.5);
  const view = viewDirectionAt(mid, context);
  const planeNormal = tryNormalize3(sub3(view, scale3(along, dot3(view, along))))
    ?? stablePerpendicular(along);
  if (!planeNormal) return empty();
  let up = tryNormalize3(cross3(planeNormal, along));
  if (!up) return empty();

  const midScreen = projectSceneVertex(sceneVertex(mid), projector);
  const screenDelta = (direction: Vec3): Vec2 => {
    const point = projectSceneVertex(
      sceneVertex(add3(mid, scale3(direction, h))),
      projector,
    );
    return [point[0] - midScreen[0], point[1] - midScreen[1]];
  };
  // Reads left → right; a vertical run reads upwards (ISO 129-1 §4.1.1).
  let reading = along;
  let baseline = screenDelta(reading);
  if (
    baseline[0] < -EPSILON
    || (Math.abs(baseline[0]) <= EPSILON && baseline[1] > 0)
  ) {
    reading = scale3(along, -1);
    baseline = screenDelta(reading);
  }
  // "Above the line" is the baseline turned 90° counter-clockwise on screen.
  const wantUp: Vec2 = [baseline[1], -baseline[0]];
  const upScreen = screenDelta(up);
  if (upScreen[0] * wantUp[0] + upScreen[1] * wantUp[1] < 0) {
    up = scale3(up, -1);
  }
  const baselinePx = Math.hypot(baseline[0], baseline[1]);
  const foreshortened = baselinePx < rules.foreshortenRatio * idealHeightPx;

  const arrowLength = rules.arrowLengthH * h;
  const arrowCapPx = rules.arrowLengthH * theme.sourceTextHeightMaxPx;
  const arrowSlope = Math.tan((theme.arrowHalfAngleDeg * Math.PI) / 180);
  const arrowLengthPx = arrowLength / metresPerPixel;
  const fits = lineLengthPx
    >= labelWidthPx + 2 * arrowLengthPx + rules.outsideClearancePx;
  const defaultOutside: ExplicitDimension3dInput['outside'] = spec.outside
    ?? (label.length > 0 && !fits ? 'end' : undefined);
  const textWidthM = font.getWidth(h, label);
  const segmentLengthM = length3(sub3(lineEnd, lineStart));
  const extensionStart = spec.surfaceM + rules.extensionStartH * h;
  const overshoot = rules.extensionOvershootH * h;
  const tail = arrowLength + rules.outsideTailH * h;
  // Pairwise declutter (S1): main rows beat atta rows, then the longer line
  // per label width wins; `declutterOverlaps` breaks the remaining ties by id.
  const rank = (input.lod?.tier === 'secondary' ? 0 : 1000)
    + lineLengthPx / Math.max(1, labelWidthPx);

  type CandidateSpec = Readonly<{
    outside: ExplicitDimension3dInput['outside'];
    alongOffsetM: number;
    extraTailM: number;
    extraLiftM: number;
    extraGapM?: number;
  }>;

  // The line, both extensions and both heads depend only on the lift and
  // the direction of the heads. Reuse those projections across label positions
  // in a dense search, scoped to this one pass and camera.
  type RowProjection = { scene: ScenePrimitive[]; screen: ScreenLine[] };
  const buildCandidate = (
    cand: CandidateSpec,
    baseGlyphOrigin: Vec2 | null,
    rows?: Map<number, RowProjection>,
  ): Readonly<{ layout: LayoutResult; glyphOrigin: Vec2; clipped: boolean }> => {
    const liftedStart = cand.extraLiftM > 0
      ? add3(lineStart, scale3(normal, cand.extraLiftM))
      : lineStart;
    const liftedEnd = cand.extraLiftM > 0
      ? add3(lineEnd, scale3(normal, cand.extraLiftM))
      : lineEnd;
    const liftedMid = cand.extraLiftM > 0 ? lerp3(liftedStart, liftedEnd, 0.5) : mid;

    const primitives: ScenePrimitive[] = [];
    const line = (from: Vec3, to: Vec3, part: ScreenLinePart): void => {
      primitives.push(makeSceneLine(sceneVertex(from), sceneVertex(to), part, styleRole));
    };
    const inward = cand.outside ? -1 : 1;
    let row = rows?.get(cand.extraLiftM);
    if (row) {
      primitives.push(...row.scene);
    } else {
      line(liftedStart, liftedEnd, 'dimension');
      for (const [pipe, end] of [[spec.from, liftedStart], [spec.to, liftedEnd]] as const) {
        line(
          add3(pipe, scale3(normal, extensionStart)),
          add3(end, scale3(normal, overshoot)),
          'extension',
        );
      }
      // Filled heads in the text plane; `outside` flips them to point inwards
      // from beyond the extension lines and adds the tails they sit on.
      const head = (tip: Vec3, towards: Vec3): SceneTriangle => {
        // Perspective can put one end much closer to the eye than the
        // midpoint used for text sizing. Keep the tip at the true end of the row.
        const cap = input.pipe3d === 'dimension' ? arrowCapPx * projector.worldPerPixelAt(tip) : 0;
        const length = cap > 0 ? Math.min(arrowLength, cap) : arrowLength;
        const arrowHalfWidth = length * arrowSlope;
        const base = add3(tip, scale3(towards, length * inward));
        return {
          kind: 'scene-triangle',
          points: [
            sceneVertex(tip),
            sceneVertex(add3(base, scale3(up, arrowHalfWidth))),
            sceneVertex(add3(base, scale3(up, -arrowHalfWidth))),
          ],
          part: 'arrow',
          styleRole,
        };
      };
      primitives.push(head(liftedStart, along), head(liftedEnd, scale3(along, -1)));
      if (rows) {
        const screen = projectScenePrimitives(primitives, projector, font).filter(p => p.kind === 'line');
        row = { scene: primitives.slice(), screen };
        rows.set(cand.extraLiftM, row);
      }
    }

    let foot = liftedMid;
    let textCentre = liftedMid;
    if (cand.outside) {
      const startTail = cand.outside === 'start' ? tail + cand.extraTailM : tail;
      const endTail = cand.outside === 'end' ? tail + cand.extraTailM : tail;
      const start = add3(liftedStart, scale3(along, -startTail));
      const end = add3(liftedEnd, scale3(along, endTail));
      line(liftedStart, start, 'dimension');
      line(liftedEnd, end, 'dimension');
      foot = cand.outside === 'start' ? start : end;
      const offset = tail + cand.extraTailM + textWidthM / 2;
      textCentre = cand.outside === 'start'
        ? add3(liftedStart, scale3(along, -offset))
        : add3(liftedEnd, scale3(along, offset));
    } else if (cand.alongOffsetM !== 0) {
      textCentre = add3(liftedMid, scale3(along, cand.alongOffsetM));
      foot = textCentre;
    }

    // Keep a detached value connected to the same tail (or its foot on the
    // dimension line). Build the leader in the text plane so it reprojects too.
    if (cand.extraGapM) {
      const rise = scale3(up, cand.extraGapM);
      const elbow = add3(foot, rise);
      line(foot, elbow, 'leader');
      textCentre = add3(textCentre, rise);
      if (cand.outside) line(elbow, textCentre, 'leader');
    }
    const origin = add3(textCentre, scale3(up, rules.textGapH * h));
    let glyphScene: SceneGlyphRun;
    let textQuad: Quad | null = null;
    if (label.length > 0 && !foreshortened) {
      const frame: SceneTextFrame = {
        origin,
        xAxis: scale3(reading, h),
        yAxis: scale3(up, h),
      };
      glyphScene = sceneGlyphInFrame(
        label,
        frame,
        idealHeightPx,
        Math.atan2(baseline[1], baseline[0]),
        styleRole,
      );
      textQuad = projectTextFrameQuad(label, frame, projector, font);
    } else {
      // Edge-on plane: view-plane text at the same anchor, viewport-horizontal
      // (GB/T 4458.4 method 2), capped like any flat source text.
      glyphScene = sceneGlyph(
        label,
        sceneVertex(origin),
        Math.min(idealHeightPx, theme.sourceTextHeightMaxPx),
        styleRole,
      );
    }
    primitives.push(glyphScene);

    const projected = row
      ? [...row.screen, ...projectScenePrimitives(primitives.slice(row.scene.length), projector, font)]
      : projectScenePrimitives(primitives, projector, font);
    const lines = projected.filter((p): p is ScreenLine => p.kind === 'line');
    const glyph = projected.find((p): p is ScreenGlyphRun => p.kind === 'glyph-run')!;
    const hitRegions: HitRegion[] = [
      ...lines.map(item => makeLineHitRegion(item, theme.dimensionStrokeWidthPx)),
      makeGlyphHitRegion(glyph),
    ];
    const shiftPx: Vec2 | undefined = baseGlyphOrigin
      ? [glyph.origin[0] - baseGlyphOrigin[0], glyph.origin[1] - baseGlyphOrigin[1]]
      : undefined;

    return {
      glyphOrigin: glyph.origin,
      clipped: isClippedPrimitive(glyph),
      layout: {
        dimensionId: input.id,
        scenePrimitives: primitives,
        primitives: projected,
        hitRegions,
        labelBounds: labelBoundsOf(glyph, theme),
        labelPinned: input.labelPinned,
        derived: {
          formattedLabel: label,
          ...(label.length > 0
            ? {
              declutter: {
                rank,
                quad: textQuad ?? rectCorners(glyph.bounds),
                ...(shiftPx !== undefined ? { shiftPx } : {}),
              },
            }
            : {}),
        },
      },
    };
  };

  const baseBuilt = buildCandidate(
    { outside: defaultOutside, alongOffsetM: 0, extraTailM: 0, extraLiftM: 0 },
    null,
  );
  if (label.length === 0) {
    return baseBuilt.layout;
  }

  const stepM = textWidthM + 1.2 * h;
  const maxSlide = (segmentLengthM - 2 * arrowLength - textWidthM) / 2 - 0.15 * h;

  // For a protected tip, try both ends before detaching the value. Prefer
  // shorter leaders, then smaller lifts of the dimension line.
  function* densePositions(inkOverlap: boolean): Iterable<CandidateSpec> {
    const first = defaultOutside ?? 'end';
    const sides = [first, first === 'start' ? 'end' : 'start'] as const;
    const offsets = maxSlide > 0 ? [0, maxSlide, -maxSlide] : [0];
    const rowM = rules.rowSpacingH * h;
    // Extra whole rows are reserved for remaining text-on-text contacts.
    const lifts = inkOverlap ? [0, 0.5, 1, 1.5, 2, 3, 4, 5] : [0, 0.5, 1, 1.5, 2];
    for (const gap of [0, 0.5, 1, 1.5]) {
      const extraGapM = gap * rowM;
      for (const lift of lifts) {
        const extraLiftM = lift * rowM;
        if (!defaultOutside) {
          for (const alongOffsetM of offsets) {
            yield { outside: undefined, alongOffsetM, extraTailM: 0, extraLiftM, extraGapM };
          }
        }
        for (const extraTailM of [0, rowM, stepM]) {
          for (const outside of sides) yield { outside, alongOffsetM: 0, extraTailM, extraLiftM, extraGapM };
        }
      }
    }
  }

  function positions(obstacle: 'label' | 'stroke'): CandidateSpec[] {
    const specs: CandidateSpec[] = [];
    if (defaultOutside === undefined) {
      if (maxSlide >= 0.35 * h) {
        specs.push(
          { outside: undefined, alongOffsetM: maxSlide, extraTailM: 0, extraLiftM: 0 },
          { outside: undefined, alongOffsetM: -maxSlide, extraTailM: 0, extraLiftM: 0 },
        );
        if (maxSlide >= 1.2 * h) {
          specs.push(
            { outside: undefined, alongOffsetM: maxSlide * 0.5, extraTailM: 0, extraLiftM: 0 },
            { outside: undefined, alongOffsetM: -maxSlide * 0.5, extraTailM: 0, extraLiftM: 0 },
          );
        }
      }
      if (obstacle === 'stroke') {
        // Keep an internal reading inside its endpoints. A parallel row can
        // cover every position along the line, so try a centred lift first.
        const slides = specs.slice();
        for (const rows of [1, 2]) {
          for (const slide of slides) specs.push({ ...slide, extraLiftM: rows * rules.rowSpacingH * h });
        }
        specs.unshift(
          { outside: undefined, alongOffsetM: 0, extraTailM: 0, extraLiftM: rules.rowSpacingH * h },
          { outside: undefined, alongOffsetM: 0, extraTailM: 0, extraLiftM: 2 * rules.rowSpacingH * h },
        );
      } else {
        specs.push(
          { outside: 'end', alongOffsetM: 0, extraTailM: 0, extraLiftM: 0 },
          { outside: 'start', alongOffsetM: 0, extraTailM: 0, extraLiftM: 0 },
          { outside: 'end', alongOffsetM: 0, extraTailM: stepM, extraLiftM: 0 },
          { outside: 'start', alongOffsetM: 0, extraTailM: stepM, extraLiftM: 0 },
          { outside: undefined, alongOffsetM: 0, extraTailM: 0, extraLiftM: 1.5 * h },
          { outside: undefined, alongOffsetM: 0, extraTailM: 0, extraLiftM: 3.0 * h },
        );
      }
    } else {
      const primarySide: 'start' | 'end' = defaultOutside;
      const oppositeSide: 'start' | 'end' = defaultOutside === 'end' ? 'start' : 'end';
      if (obstacle === 'stroke') {
        // A short dimension has its arrows outside already. Keep the value
        // on the same end and leave the opposite end to the adjacent span.
        specs.push(
          { outside: primarySide, alongOffsetM: 0, extraTailM: 0, extraLiftM: rules.rowSpacingH * h },
          { outside: primarySide, alongOffsetM: 0, extraTailM: stepM, extraLiftM: 0 },
          { outside: primarySide, alongOffsetM: 0, extraTailM: 0, extraLiftM: 2 * rules.rowSpacingH * h },
          { outside: primarySide, alongOffsetM: 0, extraTailM: stepM, extraLiftM: rules.rowSpacingH * h },
          { outside: primarySide, alongOffsetM: 0, extraTailM: 2 * stepM, extraLiftM: 0 },
        );
      } else {
        specs.push(
          { outside: oppositeSide, alongOffsetM: 0, extraTailM: 0, extraLiftM: 0 },
          { outside: primarySide, alongOffsetM: 0, extraTailM: stepM, extraLiftM: 0 },
          { outside: oppositeSide, alongOffsetM: 0, extraTailM: stepM, extraLiftM: 0 },
          { outside: primarySide, alongOffsetM: 0, extraTailM: 2 * stepM, extraLiftM: 0 },
          { outside: oppositeSide, alongOffsetM: 0, extraTailM: 2 * stepM, extraLiftM: 0 },
          { outside: primarySide, alongOffsetM: 0, extraTailM: 0, extraLiftM: 1.6 * h },
          { outside: oppositeSide, alongOffsetM: 0, extraTailM: 0, extraLiftM: 1.6 * h },
          { outside: primarySide, alongOffsetM: 0, extraTailM: stepM, extraLiftM: 1.6 * h },
          { outside: oppositeSide, alongOffsetM: 0, extraTailM: stepM, extraLiftM: 1.6 * h },
          { outside: primarySide, alongOffsetM: 0, extraTailM: 0, extraLiftM: 3.2 * h },
          { outside: oppositeSide, alongOffsetM: 0, extraTailM: 0, extraLiftM: 3.2 * h },
        );
      }
    }
    return specs;
  }

  return registerDeclutterAlternates(baseBuilt.layout, function* (obstacle) {
    const dense = obstacle === 'dense' || obstacle === 'ink-overlap';
    const specs = dense ? densePositions(obstacle === 'ink-overlap') : positions(obstacle);
    const inside = dense ? new Map<number, RowProjection>() : undefined;
    const outside = dense ? new Map<number, RowProjection>() : undefined;
    for (const candidate of specs) {
      const built = buildCandidate(candidate, baseBuilt.glyphOrigin, candidate.outside ? outside : inside);
      if (!built.clipped) yield built.layout;
    }
  });
}
