import { projectedGlyphStrokes } from '../geometry/inkQuad';
import {
  convexHull,
  polygonBounds,
  rectPolygonOverlapArea,
  rectsOverlapArea,
  segmentLengthInsideRect,
  segmentsCross,
  type ScreenPolygon,
  type ScreenSegment,
} from '../geometry/obstacleGeometry';
import { createRectGrid } from '../geometry/rectGrid';
import {
  isSceneVertexVisible,
  makeSceneLine,
  projectScenePrimitives,
  projectSceneVertex,
  sceneFill,
  sceneGlyph,
  scenePath,
  sceneVertex,
} from '../geometry/sceneGeometry';
import {
  expandRect,
  makeLineHitRegion,
  rectsOverlap,
} from '../geometry/screenGeometry';
import { resolveDimensionStyleRole, SOLVESPACE_DIMENSION_THEME } from '../theme';
import { add3, EPSILON, scale3, tryNormalize3 } from '../vec';

import { emptyLayout } from './linear';
import {
  LOD_EFFECTIVE_SOURCE_TEXT_MIN_M,
  lodProjectedSourceTextHeightPx,
  lodTierHiddenReason,
} from './shared/lod';

import type { LffFont } from '../glyph/lffParser';
import type { ViewportProjector } from '../projector';
import type { DimensionTheme } from '../theme';
import type {
  DesignBox,
  ExplicitLayoutInput,
  ExplicitLodHiddenReason,
  ExplicitTagInput,
  ExplicitTagStyle,
  HitRegion,
  LayoutObstacle,
  LayoutObstacleSource,
  LayoutResult,
  ScenePrimitive,
  SceneTone,
  SceneVertex,
  ScreenLine,
  ScreenRect,
  Vec2,
  Vec3,
} from '../types';
import type { LayoutContext } from './context';

/**
 * A billboard tag laid out up to its placement: the body size and every
 * candidate position are known, the primitives are built on demand for the
 * candidate the viewport picks. `materialize(0)` is the preferred position.
 */
export type TagBillboardPlan = Readonly<{
  /** Body rectangles (screen, with the collision margin) per candidate, preferred first. */
  candidates: readonly ScreenRect[];
  /** Ring (standoff step, 0 = nearest) each candidate lies on, same order. */
  rings: readonly number[];
  /**
   * How many leading candidates lie whole inside the viewport; 0 when none
   * does (anchor near or beyond the edge). The placement pass never lets a
   * tag leave the screen to dodge an obstacle while it has such a candidate.
   */
  onScreen: number;
  /** Where the tag goes when every candidate intrudes (`theme.tag.blockedFallback`). */
  blockedFallback: 'least-intrusion' | 'first-ring';
  /** Screen rectangle every candidate lies in. */
  envelope: ScreenRect;
  /** Design Space point the body hangs off (leader target or solver position). */
  anchor: Vec3;
  /** Placement order among tags on one view: lower goes first (cards, then frames, then pills). */
  priority: number;
  /** Same segment for scoring, drawing and registering a placed pipe leader. */
  pipeLeader?: (candidate: number) => ScreenSegment | null;
  /** Preserve the anchor and the tag's own size when exchanging crossed leaders. */
  pipeAt?: (centre: Vec2, edge?: Vec2) => LayoutResult;
  /** Straight portions of the outline facing the anchor, excluding rounded corners. */
  pipeEdges?: (body: ScreenRect) => ScreenSegment[];
  pipeLeaderAt?: (centre: Vec2) => ScreenSegment | null;
  materialize(candidate: number): LayoutResult;
}>;

/**
 * What a tag body must not cover besides other labels: model components
 * (their projected bounding boxes, as convex screen polygons), dimension
 * strokes (dimension / extension lines, arrowheads) on screen, and the
 * viewport's fixed overlays (an axis gizmo) as screen rectangles. Built by
 * `collectTagObstacles` for a view; empty = labels only.
 */
export type TagObstacles = Readonly<{
  polygons?: readonly ScreenPolygon[];
  segments?: readonly ScreenSegment[];
  overlays?: readonly ScreenRect[];
  /**
   * The view's screen rectangle. With it labels and strokes are looked up on
   * a screen grid instead of scanned per candidate; the placement is the same.
   */
  viewport?: ScreenRect;
}>;

// Candidate angles / rings, the `away` probe length, the body margin and the
// intrusion weights live in `theme.tag` (T1.5); only the tessellation counts
// and the style ordering below stay local.
/** Corner subdivision of the rounded body; a pill's semicircles get more. */
const CORNER_SEGMENTS = 4;
const PILL_CORNER_SEGMENTS = 6;
const DOT_SEGMENTS = 12;

const STYLE_PRIORITY: Readonly<Record<ExplicitTagStyle, number>> = {
  card: 0,
  frame: 1,
  pill: 2,
};

function normalize2(vector: Vec2): Vec2 | null {
  const length = Math.hypot(vector[0], vector[1]);
  return length > EPSILON ? [vector[0] / length, vector[1] / length] : null;
}

function rotate2(vector: Vec2, degrees: number): Vec2 {
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [
    vector[0] * cos - vector[1] * sin,
    vector[0] * sin + vector[1] * cos,
  ];
}

/**
 * Outline of a `width × height` rounded rectangle with its top-left corner at
 * the origin, clockwise on screen (y down), as a convex polygon.
 */
function roundedRectOutline(
  width: number,
  height: number,
  radius: number,
  segmentsPerCorner: number,
): Vec2[] {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  if (r <= EPSILON) {
    return [[0, 0], [width, 0], [width, height], [0, height]];
  }
  const corners: readonly Readonly<{ center: Vec2; from: number }>[] = [
    { center: [r, r], from: Math.PI },
    { center: [width - r, r], from: 1.5 * Math.PI },
    { center: [width - r, height - r], from: 0 },
    { center: [r, height - r], from: 0.5 * Math.PI },
  ];
  const points: Vec2[] = [];
  for (const corner of corners) {
    for (let step = 0; step <= segmentsPerCorner; step += 1) {
      const angle = corner.from + (step / segmentsPerCorner) * (Math.PI / 2);
      points.push([
        corner.center[0] + r * Math.cos(angle),
        corner.center[1] + r * Math.sin(angle),
      ]);
    }
  }
  return points;
}

/** Point where the segment `from → centre` leaves the rectangle centred on `centre`. */
function rectEdgeTowards(
  from: Vec2,
  centre: Vec2,
  halfWidth: number,
  halfHeight: number,
): Vec2 | null {
  const dx = centre[0] - from[0];
  const dy = centre[1] - from[1];
  const tx = Math.abs(dx) > EPSILON ? halfWidth / Math.abs(dx) : Number.POSITIVE_INFINITY;
  const ty = Math.abs(dy) > EPSILON ? halfHeight / Math.abs(dy) : Number.POSITIVE_INFINITY;
  const t = Math.min(tx, ty);
  // `from` inside the body (or on it): nothing to lead to.
  if (!Number.isFinite(t) || t >= 1) return null;
  return [centre[0] - dx * t, centre[1] - dy * t];
}

function rectInside(rect: ScreenRect, width: number, height: number): boolean {
  return rect.x >= 0 && rect.y >= 0
    && rect.x + rect.width <= width && rect.y + rect.height <= height;
}

/**
 * How far a pill's semicircular end (radius `radius` = body height / 2)
 * reaches into the body at `fromTopPx` below the top edge: the side padding
 * a text row whose cap line starts there needs to stay inside the arc. Zero
 * at mid-height, `radius` at the very top / bottom.
 */
function pillEndInsetPx(radius: number, fromTopPx: number): number {
  const dy = radius - fromTopPx;
  return radius - Math.sqrt(Math.max(0, radius * radius - dy * dy));
}

function unionRects(rects: readonly ScreenRect[]): ScreenRect {
  const minX = Math.min(...rects.map(rect => rect.x));
  const minY = Math.min(...rects.map(rect => rect.y));
  const maxX = Math.max(...rects.map(rect => rect.x + rect.width));
  const maxY = Math.max(...rects.map(rect => rect.y + rect.height));
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * Plan a billboard tag (reference drawing style, 2026-09-12; design target
 * `docs/design/mbd-annotation-mockup-2026-09-12/README.md` rule 6).
 *
 * - The body is a screen-sized card / frame / pill sized from its text
 *   lines (`theme.tag`), so it reads the same at every camera distance.
 * - It hangs off the leader target (or the solver's label position when
 *   there is none): the preferred direction is the pipe's `away` direction
 *   when the source knows it, else the solver's own leader direction, both
 *   blended with an upward bias so tags sit above the pipe like drawing
 *   call-outs; further candidates fan out around that direction and then
 *   ring by ring at longer standoffs, and positions inside the viewport are
 *   tried first.
 * - A leader runs from the target to the nearest body edge, with a dot on
 *   the target when asked for.
 * - Level of detail: `secondary` / `detail` tiers follow the source text
 *   height like every other explicit input; lines flagged `detail` only
 *   appear on a close-up.
 *
 * Returns the finished (hidden / degenerate) layout when there is nothing to
 * place, otherwise a plan the viewport's placement pass materializes.
 */
export function planTagBillboard(
  input: ExplicitLayoutInput,
  spec: ExplicitTagInput,
  context: LayoutContext,
  compact = false,
): TagBillboardPlan | LayoutResult {
  const { theme, projector, font } = context;
  const rules = theme.tag;
  const styleRole = resolveDimensionStyleRole(input.role, context.interaction);
  const hidden = (reason: ExplicitLodHiddenReason): LayoutResult =>
    emptyLayout(input.id, input.labelPinned, input.formattedLabel, reason);
  const empty = (): LayoutResult => emptyLayout(input.id, input.labelPinned, input.formattedLabel);

  // Every vertex of the tag hangs off `anchor3`. Keying LOD on `anchor3`
  // rather than `input.labelAnchor` ensures a tag with a long leader (e.g. a
  // 2.46 m wall-edge offset whose solver text midpoint sits > 1 m from the
  // target) can actually appear when the camera focuses on `anchor3` (#138).
  const anchor3 = spec.target ?? input.labelAnchor;
  const labelScale = projector.worldPerPixelAt(input.labelAnchor);
  const tiny = input.textHeightM !== undefined && input.textHeightM > 0
    && input.textHeightM < LOD_EFFECTIVE_SOURCE_TEXT_MIN_M;
  const pipeDetail = input.pipe3d === 'tag' && input.lod?.tier === 'detail';
  const metresPerPixel = (tiny || pipeDetail) && anchor3 !== input.labelAnchor
    ? Math.min(labelScale, projector.worldPerPixelAt(anchor3))
    : labelScale;
  const projectedPx = lodProjectedSourceTextHeightPx(input.textHeightM, metresPerPixel);
  const tierHidden = input.lod ? lodTierHiddenReason(input.lod, projectedPx, theme) : null;
  const selectedPipeTag = input.pipe3d === 'tag' && context.interaction === 'selected';
  if (tierHidden && !selectedPipeTag) return hidden(tierHidden);
  // `closeUp` follows the same gate as the detail tier itself, so a tag never
  // shows its detail lines at a distance where detail records are still
  // elided (2026-10-29).
  const closeUp = selectedPipeTag || !input.lod || projectedPx === null || projectedPx >= theme.lodDetailMinPx;
  const lines = spec.lines
    .filter(line => closeUp || !line.detail)
    .map(line => line.text)
    .filter(text => text.length > 0);
  if (lines.length === 0) return input.lod ? hidden('detail-far') : empty();

  // With `anchor3` out of the frustum (behind the camera on a close-up) the
  // painter clips the whole body, so the snapshot must not park a mirrored
  // body on screen either.
  if (!isSceneVertexVisible(sceneVertex(anchor3), projector)) return empty();
  const anchor = projectSceneVertex(sceneVertex(anchor3), projector);
  // The solver's label position only steers the preferred direction; behind
  // the camera it would point the wrong way, so it is ignored there.
  const solverLabel = isSceneVertexVisible(sceneVertex(input.labelAnchor), projector)
    ? projectSceneVertex(sceneVertex(input.labelAnchor), projector)
    : anchor;
  if (![...anchor, ...solverLabel].every(Number.isFinite)) return empty();

  // Body size from the text.
  const pill = spec.style === 'pill';
  const capHeightPx = pill ? rules.pillTextHeightPx : rules.textHeightPx;
  const paddingPx = pill || compact ? rules.pillPaddingPx : rules.paddingPx;
  const advancePx = compact ? Math.min(capHeightPx * rules.lineAdvance, capHeightPx + paddingPx) : capHeightPx * rules.lineAdvance;
  const lineWidths = lines.map(text => font.getWidth(capHeightPx, text));
  const available = Math.max(...lineWidths);
  const offsets: Vec2[] = [];
  let lineCount = 0;
  let used = available;
  for (const [i, w] of lineWidths.entries()) {
    const beside = compact && i > 0 && /^X\s/.test(lines[i - 1]!) && /^Y\s/.test(lines[i]!)
      && used + capHeightPx + w <= available;
    if (!beside) lineCount++;
    const left = beside ? used + capHeightPx : 0;
    offsets.push([left + w / 2, paddingPx + advancePx * (lineCount - 0.5)]);
    used = left + w;
  }
  const height = lineCount * advancePx + 2 * paddingPx;
  // A pill's ends are semicircles of radius height / 2, so on a body of two
  // or more rows the first and last rows' cap corners would sit outside the
  // arcs at the plain padding (three rows: 6 px out); the side padding grows
  // to the arc's inset at the outermost row's cap line instead.
  const sidePaddingPx = pill
    ? Math.max(paddingPx, pillEndInsetPx(height / 2, paddingPx + (advancePx - capHeightPx) / 2))
    : paddingPx;
  const width = available + 2 * sidePaddingPx;

  // Preferred direction on screen.
  let base: Vec2 | null = null;
  if (spec.target && spec.away) {
    const away = tryNormalize3(spec.away);
    const probeM = projector.worldPerPixelAt(spec.target) * rules.awayProbePx;
    if (away && Number.isFinite(probeM) && probeM > 0) {
      const probe = projectSceneVertex(
        sceneVertex(add3(spec.target, scale3(away, probeM))),
        projector,
      );
      base = normalize2([probe[0] - anchor[0], probe[1] - anchor[1]]);
    }
  }
  if (!base && spec.target) {
    base = normalize2([solverLabel[0] - anchor[0], solverLabel[1] - anchor[1]]);
  }
  base ??= [0, -1];
  const direction = normalize2([base[0], base[1] - rules.upwardBias[spec.style]]) ?? [0, -1];
  const standoff = rules.standoffPx[spec.style] + rules.standoffSizeRatio * Math.max(width, height);

  const bodyAt = (centre: Vec2): ScreenRect => ({
    x: centre[0] - width / 2,
    y: centre[1] - height / 2,
    width,
    height,
  });
  // A leaderless tag's own position counts as the nearest ring.
  const centres: { centre: Vec2; ring: number; own: boolean }[] = spec.target
    ? []
    : [{ centre: anchor, ring: 0, own: true }];
  const scales = input.pipe3d === 'tag' && rules.candidateDistanceScales.length > 1
    && anchor[0] >= 0 && anchor[0] <= projector.widthCssPx
    && anchor[1] >= 0 && anchor[1] <= projector.heightCssPx
    ? [...rules.candidateDistanceScales, rules.candidateDistanceScales.at(-1)! + 1.2]
    : rules.candidateDistanceScales;
  const addRays = (angles: readonly number[]) => {
    for (const [ring, scale] of scales.entries()) {
      for (const angle of angles) {
        const turned = rotate2(direction, angle);
        centres.push({
          centre: [
            anchor[0] + turned[0] * standoff * scale,
            anchor[1] + turned[1] * standoff * scale,
          ],
          ring,
          own: false,
        });
      }
    }
  };
  addRays(rules.candidateAnglesDeg);
  // A reference may be a branch's only reading. Fill the gaps between
  // the usual rays after trying the preferred directions on every ring.
  const flexible = input.pipe3d === 'tag' && scales.length > 1;
  if (flexible && spec.pipeReference) {
    const preferred = new Set(rules.candidateAnglesDeg.map(angle => (angle % 360 + 360) % 360));
    const extra = Array.from({ length: 36 }, (_, i) => i * 10);
    addRays(extra.filter(angle => !preferred.has(angle)));
  }
  const bodies = centres.map(({ centre, ring, own }) => ({ body: bodyAt(centre), ring, own }));
  // Stable partition: positions that keep the whole body — margin included,
  // since that is the rectangle the placement pass reasons about — on
  // screen first.
  const onScreen = (body: ScreenRect): boolean => rectInside(
    expandRect(body, rules.bodyMarginPx),
    projector.widthCssPx,
    projector.heightCssPx,
  );
  const onScreenBodies = bodies.filter(({ body }) => onScreen(body));
  // An off-screen anchor may only have one usable direction. Give a
  // visible callout more room along its edge without pulling remote
  // annotations into the viewport.
  const nearX = anchor[0] < width || anchor[0] > projector.widthCssPx - width;
  const nearY = anchor[1] < height || anchor[1] > projector.heightCssPx - height;
  if (input.pipe3d === 'tag' && onScreenBodies.length && (nearX || nearY)) {
    const margin = rules.bodyMarginPx + 2;
    const stepX = width + 2 * margin;
    const stepY = height + 2 * margin;
    const left = Math.max(margin, Math.min(projector.widthCssPx - width - margin, anchor[0] - width / 2));
    const top = Math.max(margin, Math.min(projector.heightCssPx - height - margin, anchor[1] - height / 2));
    const ring = scales.length;
    const add = (x: number, y: number) => {
      const body = { x, y, width, height };
      if (onScreen(body)) onScreenBodies.push({ body, ring, own: false });
    };
    // Prefer the nearest usable row along the edge. Preserve its initial
    // standoff from the anchor before opening more rows towards the model.
    const first = onScreenBodies[0]!.body;
    const offsets = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6];
    for (const delta of offsets) {
      if (nearY) add(first.x + delta * stepX, first.y);
      if (nearX) add(first.x, first.y + delta * stepY);
    }
    for (const delta of offsets) {
      for (let level = 0; level < 5; level++) {
        if (nearY) add(left + delta * stepX / 2, anchor[1] < height ? margin + level * stepY
          : projector.heightCssPx - margin - height - level * stepY);
        if (nearX) add(anchor[0] < width ? margin + level * stepX
          : projector.widthCssPx - margin - width - level * stepX, top + delta * stepY / 2);
      }
    }
  }
  const ordered = [
    ...onScreenBodies,
    ...bodies.filter(({ body }) => !onScreen(body)),
  ];
  const candidates = ordered.map(({ body }) => expandRect(body, rules.bodyMarginPx));
  const rings = ordered.map(({ ring }) => ring);
  const envelope = unionRects(candidates);

  const radius = pill ? height / 2 : rules.cornerRadiusPx;
  const outline = roundedRectOutline(
    width,
    height,
    radius,
    pill ? PILL_CORNER_SEGMENTS : CORNER_SEGMENTS,
  );
  const textTone: SceneTone = pill ? 'tag-muted-text' : 'tag-text';
  const borderTone: SceneTone | null = spec.style === 'card'
    ? 'tag-border'
    : spec.style === 'frame' ? 'tag-frame' : null;

  const connect = (body: ScreenRect, own: boolean): ScreenSegment | null => {
    if (!spec.target && own) return null;
    const centre: Vec2 = [body.x + width / 2, body.y + height / 2];
    const edge = rectEdgeTowards(anchor, centre, width / 2, height / 2);
    return edge && Math.hypot(edge[0] - anchor[0], edge[1] - anchor[1]) > rules.bodyMarginPx
      ? { from: anchor, to: edge }
      : null;
  };

  const leaderAt = (index: number) => connect(ordered[index]!.body, ordered[index]!.own);
  const materialize = (candidate: number, adjacent?: ScreenRect, edge?: Vec2): LayoutResult => {
    const index = Math.min(Math.max(0, candidate), ordered.length - 1);
    const body = adjacent ?? ordered[index]!.body;
    // Every vertex hangs off the 3D anchor with a screen offset, so the whole
    // tag follows the anchor rigidly as the camera moves between layouts.
    const at = (screen: Vec2): SceneVertex =>
      sceneVertex(anchor3, [screen[0] - anchor[0], screen[1] - anchor[1]]);
    const bodyPoint = (local: Vec2): Vec2 => [body.x + local[0], body.y + local[1]];
    const primitives: ScenePrimitive[] = [];
    const outlineVertices = outline.map(point => at(bodyPoint(point)));
    primitives.push(sceneFill(outlineVertices, 'tag', styleRole, 'tag-fill'));
    if (borderTone) {
      primitives.push(scenePath(outlineVertices, true, 'tag', styleRole, undefined, borderTone));
    }
    // A leaderless tag pushed off its own position leads back to it, or a
    // displaced room number reads as belonging somewhere else.
    const leader = edge ? { from: anchor, to: edge } : adjacent ? connect(adjacent, false) : leaderAt(index);
    if (leader) {
      if (spec.dot) {
        primitives.push(sceneFill(
          Array.from({ length: DOT_SEGMENTS }, (_, step) => {
            const angle = (step / DOT_SEGMENTS) * Math.PI * 2;
            return sceneVertex(anchor3, [
              Math.cos(angle) * rules.dotRadiusPx,
              Math.sin(angle) * rules.dotRadiusPx,
            ]);
          }),
          'tag',
          styleRole,
          'tag-leader',
        ));
      }
      primitives.push(makeSceneLine(
        sceneVertex(anchor3),
        at(leader.to),
        'leader',
        styleRole,
        undefined,
        'tag-leader',
      ));
    }
    lines.forEach((text, row) => {
      primitives.push(sceneGlyph(
        text,
        at(bodyPoint([sidePaddingPx + offsets[row]![0], offsets[row]![1]])),
        capHeightPx,
        styleRole,
        0,
        textTone,
      ));
    });

    const projected = projectScenePrimitives(primitives, projector, font);
    const leaders = projected.filter(
      (primitive): primitive is ScreenLine => primitive.kind === 'line' && primitive.part === 'leader',
    );
    const hitRegions: HitRegion[] = [
      ...leaders.map(leader => makeLineHitRegion(leader, theme.dimensionStrokeWidthPx)),
      { kind: 'rect', rect: body, part: 'label' },
    ];
    return {
      dimensionId: input.id,
      scenePrimitives: primitives,
      primitives: projected,
      hitRegions,
      labelBounds: adjacent ? expandRect(body, rules.bodyMarginPx) : candidates[index]!,
      labelPinned: input.labelPinned,
      derived: {
        formattedLabel: lines[0]!,
        tag: {
          candidate: adjacent ? -1 : index,
          body,
          ...(spec.subject ? { subject: spec.subject } : {}),
        },
      },
    };
  };

  return {
    candidates,
    rings,
    onScreen: onScreenBodies.length,
    blockedFallback: rules.blockedFallback,
    envelope,
    anchor: anchor3,
    priority: STYLE_PRIORITY[spec.style],
    ...(input.pipe3d === 'tag' ? { pipeLeader: leaderAt } : {}),
    ...(flexible && rules.blockedFallback !== 'first-ring'
      ? {
        pipeAt: (centre: Vec2, edge?: Vec2) => materialize(0, bodyAt(centre), edge),
        pipeEdges: ({ x, y }: ScreenRect) => {
          const edges: ScreenSegment[] = [];
          const dx = anchor[0] - x, dy = anchor[1] - y;
          if (width > 2 * radius && (dy < -rules.bodyMarginPx || dy > height + rules.bodyMarginPx)) {
            const row = dy < 0 ? y : y + height;
            edges.push({ from: [x + radius, row], to: [x + width - radius, row] });
          }
          if (height > 2 * radius && (dx < -rules.bodyMarginPx || dx > width + rules.bodyMarginPx)) {
            const col = dx < 0 ? x : x + width;
            edges.push({ from: [col, y + radius], to: [col, y + height - radius] });
          }
          return edges;
        },
        pipeLeaderAt: (centre: Vec2) => connect(bodyAt(centre), false),
      } : {}),
    materialize,
  };
}

export function isTagBillboardPlan(
  value: TagBillboardPlan | LayoutResult,
): value is TagBillboardPlan {
  return 'materialize' in value;
}

/** A planned tag and the slot it holds in the view's layout batch. */
export type PlannedTag = Readonly<{
  index: number;
  id: string;
  plan: TagBillboardPlan;
  /** Dense pipe overview. Mandatory tags are placed before optional context. */
  overview?: 'required' | 'optional';
  order?: number;
  coverage?: number;
}>;

export function tagPlacementOrder(planned: readonly PlannedTag[]) {
  return [...planned].sort((a, b) =>
    (a.order ?? 0) - (b.order ?? 0)
    || a.plan.priority - b.plan.priority
    || compareIds(a.id, b.id)
    || a.index - b.index);
}

function pointInside([x, y]: Vec2, box: ScreenRect): boolean {
  return x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;
}

// A leader starting inside an existing 3D value cannot be cut at its target.
// Score these rare candidates against actual glyph strokes to find a way out
// between characters. Cache the strokes only for affected values in this view.
function leaderThroughValue(layout: LayoutResult, font: LffFont) {
  const ink: ScreenSegment[] = [];
  for (const glyph of layout.primitives) {
    if (glyph.kind !== 'glyph-run' || !glyph.perspective) continue;
    for (const stroke of projectedGlyphStrokes(font, glyph.text, glyph.perspective)) ink.push(stroke);
  }
  return (leader: ScreenSegment) => ink.some(line => segmentsCross(leader, line));
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Design Space box the host should search for component boxes: for every
 * plan, the candidate envelope unprojected onto the anchor's depth plane and
 * pushed towards / away from the camera by the envelope's diagonal, so the
 * components a body could end up over — and those just in front of them —
 * are in. Null when no plan projects to a finite region.
 */
export function tagObstacleRegion(
  plans: readonly TagBillboardPlan[],
  projector: ViewportProjector,
): DesignBox | null {
  const min: [number, number, number] = [
    Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY,
  ];
  const max: [number, number, number] = [
    Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY,
  ];
  let any = false;
  for (const plan of plans) {
    const anchor = projector.project(plan.anchor);
    const metresPerPixel = projector.worldPerPixelAt(plan.anchor);
    // A pipe may occupy a free gap beyond the last candidate ring.
    // Include that search area when asking the host for model geometry.
    const envelope = plan.pipeAt && plan.onScreen
      ? unionRects([plan.envelope, { x: 0, y: 0, width: projector.widthCssPx, height: projector.heightCssPx }])
      : plan.envelope;
    const reachM = Math.hypot(envelope.width, envelope.height) * metresPerPixel;
    if (!Number.isFinite(anchor.depth) || !Number.isFinite(reachM)) continue;
    const corners: Vec2[] = [
      [envelope.x, envelope.y],
      [envelope.x + envelope.width, envelope.y],
      [envelope.x + envelope.width, envelope.y + envelope.height],
      [envelope.x, envelope.y + envelope.height],
    ];
    const points: Vec3[] = [];
    for (const corner of corners) {
      const onPlane = projector.unproject({ x: corner[0], y: corner[1], depth: anchor.depth });
      points.push(
        add3(onPlane, scale3(projector.forward, -reachM)),
        add3(onPlane, scale3(projector.forward, reachM)),
      );
    }
    if (!points.every(point => point.every(Number.isFinite))) continue;
    for (const point of points) {
      for (const axis of [0, 1, 2] as const) {
        min[axis] = Math.min(min[axis], point[axis]);
        max[axis] = Math.max(max[axis], point[axis]);
      }
    }
    any = true;
  }
  return any ? { min, max } : null;
}

/**
 * Screen outline (convex hull) of an obstacle's projected corners; null when
 * the box has no area on screen or reaches behind the camera / beyond the far
 * plane, where a projection is meaningless.
 */
export function projectObstacleOutline(
  obstacle: LayoutObstacle,
  projector: ViewportProjector,
): ScreenPolygon | null {
  const points: Vec2[] = [];
  for (const corner of obstacle.corners) {
    const screen = projector.project(corner);
    if (!Number.isFinite(screen.x) || !Number.isFinite(screen.y)) return null;
    if (!Number.isFinite(screen.depth) || screen.depth > 1) return null;
    points.push([screen.x, screen.y]);
  }
  const hull = convexHull(points);
  return hull.length >= 3 ? hull : null;
}

/**
 * The strokes of the given layouts on screen — every projected line and
 * path: dimension / extension / projection lines, leaders, arcs, arrowhead
 * edges — as segments a tag body keeps clear of. Glyph runs are not strokes
 * (values are covered by `labelBounds`), nor are markers.
 */
export function dimensionStrokes(layouts: readonly LayoutResult[]): ScreenSegment[] {
  const segments: ScreenSegment[] = [];
  for (const layout of layouts) {
    for (const primitive of layout.primitives) {
      if (primitive.kind === 'line') {
        segments.push({ from: primitive.from, to: primitive.to });
      } else if (primitive.kind === 'path') {
        const { points } = primitive;
        for (let index = 1; index < points.length; index += 1) {
          segments.push({ from: points[index - 1]!, to: points[index]! });
        }
        if (primitive.closed && points.length > 2) {
          segments.push({ from: points[points.length - 1]!, to: points[0]! });
        }
      }
    }
  }
  return segments;
}

/**
 * Everything besides labels the tags of one view keep clear of: the strokes
 * of every other layout in the batch, and — when the host can answer — the
 * component boxes found around the tags (`tagObstacleRegion`), projected to
 * their screen outlines, and the viewport's fixed overlays (those with an
 * area).
 */
export function collectTagObstacles(
  layouts: readonly LayoutResult[],
  planned: readonly PlannedTag[],
  projector: ViewportProjector,
  source?: LayoutObstacleSource,
): TagObstacles {
  if (planned.length === 0) return {};
  const plannedIndices = new Set(planned.map(tag => tag.index));
  const segments = dimensionStrokes(layouts.filter((_, index) => !plannedIndices.has(index)));
  const region = source?.query ? tagObstacleRegion(planned.map(tag => tag.plan), projector) : null;
  const polygons: ScreenPolygon[] = [];
  if (source?.query && region) {
    for (const obstacle of source.query(region)) {
      const outline = projectObstacleOutline(obstacle, projector);
      if (outline) polygons.push(outline);
    }
  }
  const overlays = (source?.overlays?.() ?? []).filter(rect => rect.width > 0 && rect.height > 0);
  const viewport = { x: 0, y: 0, width: projector.widthCssPx, height: projector.heightCssPx };
  return { polygons, segments, overlays, viewport };
}

/**
 * Placement pass for the tags of one view. Obstacles are every other visible
 * label (dimension values, flat annotations), the projected component boxes,
 * dimension strokes and viewport overlays the viewport hands in, and the tags
 * already placed. Tags are placed one by one — cards, then frames, then
 * pills, ties by id — each taking its first candidate clear of everything;
 * when no candidate is clear, the one that intrudes least wins (weighted
 * covered area: labels, tags and overlays over strokes over component
 * boxes), earlier candidates on a tie — on any ring, or on the nearest ring
 * only under `theme.tag.blockedFallback = 'first-ring'`. A
 * tag with candidates whole on screen only competes among those: leaving the
 * screen (a clipped body) is never the way round an obstacle. The same view
 * always yields the same placement.
 */
export function placeTagBillboards(
  layouts: readonly LayoutResult[],
  planned: readonly PlannedTag[],
  obstacles: TagObstacles = {},
  rules: DimensionTheme['tag'] = SOLVESPACE_DIMENSION_THEME.tag,
  font?: LffFont,
): readonly LayoutResult[] {
  if (planned.length === 0) return layouts;
  const plannedIndices = new Set(planned.map(tag => tag.index));
  // A dense view has hundreds of tags, dozens of candidates each and
  // thousands of stroke segments, so labels and strokes are looked up per
  // candidate on the grid. A lookup answers in input order and whatever it
  // leaves out covers nothing, so every score adds up as a full scan would.
  // Extents go in as the overlap tests compute them: a rectangle's far edge
  // as `x + width`, a segment's from its end points.
  const viewport = obstacles.viewport ?? null;
  const labels: ScreenRect[] = [];
  const fixedLabels: LayoutResult[] = [];
  const valueTests = new Map<number, ReturnType<typeof leaderThroughValue>>();
  const labelGrid = createRectGrid(viewport);
  const addLabel = (rect: ScreenRect): void => {
    labelGrid.insert(labels.length, rect.x, rect.y, rect.x + rect.width, rect.y + rect.height);
    labels.push(rect);
  };
  for (const [index, layout] of layouts.entries()) {
    if (plannedIndices.has(index)) continue;
    if (layout.primitives.length === 0 || layout.derived.formattedLabel.length === 0) continue;
    fixedLabels.push(layout);
    addLabel(layout.labelBounds);
  }
  const boxes = (obstacles.polygons ?? []).map(polygon => ({ polygon, bounds: polygonBounds(polygon) }));
  const segments = [...(obstacles.segments ?? [])];
  const initialStrokes = segments.length;
  const strokeExtents = segments.map(({ from, to }) => [
    Math.min(from[0], to[0]),
    Math.min(from[1], to[1]),
    Math.max(from[0], to[0]),
    Math.max(from[1], to[1]),
  ] as const);
  const strokeGrid = createRectGrid(viewport);
  strokeExtents.forEach(([minX, minY, maxX, maxY], index) => strokeGrid.insert(index, minX, minY, maxX, maxY));
  const overlays = obstacles.overlays ?? [];
  const results = [...layouts];
  let used = 0;
  for (const tag of tagPlacementOrder(planned)) {
    const { envelope } = tag.plan;
    const optional = tag.overview === 'optional';
    const coverage = tag.coverage ?? 0;
    const fold = () => {
      const item = layouts[tag.index]!;
      results[tag.index] = emptyLayout(tag.id, item.labelPinned, item.derived.formattedLabel, 'dense-tag');
    };
    if (optional && used + coverage > 1) {
      fold();
      continue;
    }
    const nearBoxes = boxes.filter(box => rectsOverlap(box.bounds, envelope));
    const nearOverlays = overlays.filter(overlay => rectsOverlap(overlay, envelope));
    // Every term is non-negative, so a positive running score at or past
    // `cutoff` can no longer change the choice and the rest is skipped.
    const intrusion = (candidate: ScreenRect, position: number, cutoff: number): number => {
      const settled = (score: number): boolean => score > 0 && score >= cutoff;
      const right = candidate.x + candidate.width;
      const bottom = candidate.y + candidate.height;
      let score = 0;
      for (const index of labelGrid.query(candidate.x, candidate.y, right, bottom)) {
        const area = rectsOverlapArea(candidate, labels[index]!);
        if (optional && area) return Infinity;
        score += rules.intrusionWeights.label * area;
      }
      if (settled(score)) return score;
      const leader = tag.plan.pipeLeader?.(position);
      if (leader) {
        const { from, to } = leader;
        for (const index of labelGrid.query(
          Math.min(from[0], to[0]), Math.min(from[1], to[1]),
          Math.max(from[0], to[0]), Math.max(from[1], to[1]),
        )) {
          if (optional && segmentLengthInsideRect(leader, labels[index]!) > 0) return Infinity;
          // Preserve the body first. A crossing through the interior of a
          // leader can still be cleared after every tag has been placed.
          const box = labels[index]!;
          const value = fixedLabels[index];
          if (font && value && pointInside(from, box)) {
            const hits = valueTests.get(index) ?? leaderThroughValue(value, font);
            valueTests.set(index, hits);
            if (hits(leader)) score += rules.intrusionWeights.label * rules.textHeightPx ** 2;
          }
          score += rules.intrusionWeights.stroke * rules.leaderWidthPx
            * segmentLengthInsideRect(leader, box);
          if (settled(score)) return score;
        }
        for (const index of strokeGrid.query(
          Math.min(from[0], to[0]), Math.min(from[1], to[1]),
          Math.max(from[0], to[0]), Math.max(from[1], to[1]),
        )) {
          if (index < initialStrokes || !segmentsCross(leader, segments[index]!)) continue;
          if (optional) return Infinity;
          // Reserve a text-height corridor over one card standoff in
          // dense views. Outside them, favour a clear ray on the same ring.
          const span = tag.overview ? rules.standoffPx.card : rules.textHeightPx;
          score += rules.intrusionWeights.stroke * rules.textHeightPx * span;
        }
      }
      for (const overlay of nearOverlays) {
        if (optional && rectsOverlap(overlay, candidate)) return Infinity;
        score += rules.intrusionWeights.overlay * rectsOverlapArea(candidate, overlay);
      }
      if (settled(score)) return score;
      for (const index of strokeGrid.query(candidate.x, candidate.y, right, bottom)) {
        if (index >= initialStrokes && !tag.plan.pipeLeader) continue;
        const [minX, minY, maxX, maxY] = strokeExtents[index]!;
        if (minX > right || maxX < candidate.x || minY > bottom || maxY < candidate.y) continue;
        const stroke = segments[index]!;
        if (optional && segmentLengthInsideRect(stroke, candidate) > 0) return Infinity;
        const endpoint = tag.plan.pipeLeader && (
          pointInside(stroke.from, candidate) || pointInside(stroke.to, candidate)
        );
        score += (endpoint ? rules.intrusionWeights.label : rules.intrusionWeights.stroke)
          * rules.strokeBandPx * segmentLengthInsideRect(stroke, candidate);
        if (settled(score)) return score;
      }
      for (const box of nearBoxes) {
        score += rules.intrusionWeights.box * rectPolygonOverlapArea(candidate, box.polygon);
        if (settled(score)) return score;
      }
      return score;
    };
    const considered = tag.plan.onScreen > 0
      ? tag.plan.candidates.slice(0, tag.plan.onScreen)
      : tag.plan.candidates;
    let best = -1;
    let bestScore = Number.POSITIVE_INFINITY;
    let bestNear = -1;
    let bestNearScore = Number.POSITIVE_INFINITY;
    for (const [index, candidate] of considered.entries()) {
      const cutoff = Math.max(
        bestScore,
        tag.plan.rings[index] === 0 ? bestNearScore : Number.NEGATIVE_INFINITY,
      ) - rules.intrusionTiePx2;
      const score = intrusion(candidate, index, cutoff);
      if (score === 0) {
        best = index;
        bestScore = 0;
        break;
      }
      if (score < bestScore - rules.intrusionTiePx2) {
        bestScore = score;
        best = index;
      }
      if (tag.plan.rings[index] === 0 && score < bestNearScore - rules.intrusionTiePx2) {
        bestNearScore = score;
        bestNear = index;
      }
    }
    // Nothing clear: `first-ring` keeps the tag on its nearest ring (short
    // leader, overlap accepted) as long as that ring has a candidate to
    // consider; `least-intrusion` takes the least covered one anywhere.
    if (bestScore !== 0 && tag.plan.blockedFallback === 'first-ring' && bestNear >= 0) {
      best = bestNear;
    }
    if (optional && best < 0) {
      fold();
      continue;
    }
    used += coverage;
    const result = tag.plan.materialize(Math.max(0, best));
    results[tag.index] = result;
    addLabel(result.labelBounds);
    const leader = tag.plan.pipeLeader?.(Math.max(0, best));
    if (leader) {
      const { from, to } = leader;
      const bounds = [
        Math.min(from[0], to[0]), Math.min(from[1], to[1]),
        Math.max(from[0], to[0]), Math.max(from[1], to[1]),
      ] as const;
      strokeGrid.insert(segments.length, ...bounds);
      segments.push(leader);
      strokeExtents.push(bounds);
    }
  }
  return results;
}
