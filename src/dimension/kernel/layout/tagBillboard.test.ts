import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_DIMENSION_FORMAT } from '../format';
import { rectPolygonOverlapArea, rectsOverlapArea, segmentLengthInsideRect } from '../geometry/obstacleGeometry';
import { createTestFont, createTestProjector } from '../testUtils';
import { SOLVESPACE_DIMENSION_THEME } from '../theme';
import { layoutViewport } from '../viewport/layoutViewport';

import { layoutExplicit } from './explicit';
import {
  collectTagObstacles,
  dimensionStrokes,
  isTagBillboardPlan,
  placeTagBillboards,
  planTagBillboard,
  projectObstacleOutline,
  tagObstacleRegion,
} from './tagBillboard';

import type { ScreenPolygon } from '../geometry/obstacleGeometry';
import type {
  ExplicitLayoutInput,
  ExplicitTagInput,
  InteractionState,
  LayoutObstacleSource,
  LayoutResult,
  SceneFill,
  SceneGlyphRun,
  SceneLine,
  ScenePath,
  ScreenLine,
  ScreenPath,
  ScreenRect,
  Vec2,
  Vec3,
} from '../types';
import type { LayoutContext } from './context';

const rules = SOLVESPACE_DIMENSION_THEME.tag;

// End-point coordinate block: the solver put the text at (−0.1, 0.2) with a
// leader down to the pipe end at the origin; the pipe runs in from +X.
const spec: ExplicitTagInput = {
  style: 'card',
  lines: [{ text: 'A' }, { text: 'hp' }],
  target: [0, 0, 0],
  away: [-1, 0, 0],
  dot: true,
};

const input: ExplicitLayoutInput = {
  id: 'tag',
  role: 'external',
  labelPinned: true,
  formattedLabel: 'A',
  lines: [{ from: [-0.1, 0.2, 0], to: [0, 0, 0], part: 'leader' }],
  labelAnchor: [-0.1, 0.2, 0],
  arrowLines: [],
  texts: [{ text: 'hp', anchor: [-0.1, 0.2, 0], stackIndex: 1 }],
  textHeightM: 0.027,
  tag: spec,
};

function context(pixelsPerMetre = 100): LayoutContext {
  return {
    projector: createTestProjector(pixelsPerMetre),
    font: createTestFont(),
    theme: SOLVESPACE_DIMENSION_THEME,
    format: DEFAULT_DIMENSION_FORMAT,
    interaction: 'normal',
  };
}

/**
 * The tag at its preferred position, no other labels considered — the thin
 * wrapper the kernel used to export; kept here so the per-tag cases below
 * keep reading as before. Production goes through `layoutViewport`.
 */
function layoutTagBillboard(
  input: ExplicitLayoutInput,
  spec: ExplicitTagInput,
  context: LayoutContext,
): LayoutResult {
  const planned = planTagBillboard(input, spec, context);
  return isTagBillboardPlan(planned) ? planned.materialize(0) : planned;
}

function fills(result: ReturnType<typeof layoutTagBillboard>): SceneFill[] {
  return result.scenePrimitives.filter(
    (primitive): primitive is SceneFill => primitive.kind === 'scene-fill',
  );
}

function glyphs(result: ReturnType<typeof layoutTagBillboard>): SceneGlyphRun[] {
  return result.scenePrimitives.filter(
    (primitive): primitive is SceneGlyphRun => primitive.kind === 'scene-glyph-run',
  );
}

describe('layoutTagBillboard', () => {
  it('sizes a card from its lines, hangs it off the target away from the pipe and leads to its edge', () => {
    const font = createTestFont();
    const result = layoutTagBillboard(input, spec, context());
    const cap = rules.textHeightPx;
    const advance = cap * rules.lineAdvance;
    const width = Math.max(font.getWidth(cap, 'A'), font.getWidth(cap, 'hp')) + 2 * rules.paddingPx;
    const height = 2 * advance + 2 * rules.paddingPx;

    // Body: the target projects to (200, 200); `away` (−X) blended with the
    // upward bias gives the direction (−1, −1)/√2, the standoff adds the
    // size-dependent share.
    const body = result.derived.tag!.body;
    expect(body.width).toBeCloseTo(width, 9);
    expect(body.height).toBeCloseTo(height, 9);
    const standoff = rules.standoffPx.card + rules.standoffSizeRatio * Math.max(width, height);
    const centre = [body.x + body.width / 2, body.y + body.height / 2];
    expect(centre[0]).toBeCloseTo(200 - standoff / Math.SQRT2, 6);
    expect(centre[1]).toBeCloseTo(200 - standoff / Math.SQRT2, 6);
    expect(result.derived.tag!.candidate).toBe(0);
    expect(result.derived.tag!.subject).toBeUndefined();
    expect(result.derived.formattedLabel).toBe('A');
    // The component the tag names rides along for the inspection pass.
    const named = layoutTagBillboard(input, { ...spec, subject: '24381_145035' }, context());
    expect(named.derived.tag!.subject).toBe('24381_145035');
    expect(result.labelBounds).toEqual({
      x: body.x - 2, y: body.y - 2, width: body.width + 4, height: body.height + 4,
    });

    // Every vertex hangs off the 3D target with a screen offset: the body
    // fill's first outline point sits on the body's left edge.
    const [bodyFill, dot] = fills(result);
    expect(bodyFill!.tone).toBe('tag-fill');
    expect(bodyFill!.points.every(point => point.anchor === spec.target)).toBe(true);
    expect(bodyFill!.points[0]!.offsetPx[0] + 200).toBeCloseTo(body.x, 9);
    expect(bodyFill!.points.length).toBe(4 * 5);
    // Card border in the border tone over the same outline; dot on the target.
    const border = result.scenePrimitives.find(
      (primitive): primitive is ScenePath => primitive.kind === 'scene-path',
    )!;
    expect(border.tone).toBe('tag-border');
    expect(border.closed).toBe(true);
    expect(border.points).toEqual(bodyFill!.points);
    expect(dot!.tone).toBe('tag-leader');
    expect(dot!.points).toHaveLength(12);
    expect(Math.hypot(...dot!.points[0]!.offsetPx)).toBeCloseTo(rules.dotRadiusPx, 9);

    // Leader from the target to the point where the line to the body centre
    // meets the body: here the bottom-right corner region → bottom edge or
    // right edge, whichever comes first.
    const leader = result.scenePrimitives.find(
      (primitive): primitive is SceneLine => primitive.kind === 'scene-line' && primitive.part === 'leader',
    )!;
    expect(leader.tone).toBe('tag-leader');
    expect(leader.from).toEqual({ anchor: [0, 0, 0], offsetPx: [0, 0] });
    const end: readonly [number, number] = [leader.to.offsetPx[0] + 200, leader.to.offsetPx[1] + 200];
    const onRight = Math.abs(end[0] - (body.x + body.width)) < 1e-6;
    const onBottom = Math.abs(end[1] - (body.y + body.height)) < 1e-6;
    expect(onRight || onBottom).toBe(true);

    // Lines are left-aligned inside the padding, one advance apart.
    const runs = glyphs(result);
    expect(runs.map(run => run.text)).toEqual(['A', 'hp']);
    expect(runs.every(run => run.tone === 'tag-text' && run.capHeightPx === cap)).toBe(true);
    for (const [row, run] of runs.entries()) {
      const centreX = run.at.offsetPx[0] + 200;
      const centreY = run.at.offsetPx[1] + 200;
      expect(centreX - font.getWidth(cap, run.text) / 2).toBeCloseTo(body.x + rules.paddingPx, 9);
      expect(centreY).toBeCloseTo(body.y + rules.paddingPx + advance * (row + 0.5), 9);
    }

    // Snapshot: one closed path per fill / border, one line, two glyph runs;
    // hit regions are the body and the leader.
    const paths = result.primitives.filter((primitive): primitive is ScreenPath => primitive.kind === 'path');
    expect(paths).toHaveLength(3);
    expect(paths[0]!.tone).toBe('tag-fill');
    expect(result.hitRegions.map(region => region.part)).toEqual(['leader', 'label']);
    expect(result.labelPinned).toBe(true);
  });

  it('falls back to the solver leader direction and draws frames and pills', () => {
    // No `away`: the solver placed the text up-left of the target.
    const frame = layoutTagBillboard(
      { ...input, tag: { ...spec, style: 'frame', away: undefined, dot: undefined } },
      { ...spec, style: 'frame', away: undefined, dot: undefined },
      context(),
    );
    const body = frame.derived.tag!.body;
    expect(body.x + body.width / 2).toBeLessThan(200);
    expect(body.y + body.height / 2).toBeLessThan(200);
    expect(fills(frame)).toHaveLength(1);
    expect(frame.scenePrimitives.find(primitive => primitive.kind === 'scene-path')!.tone).toBe('tag-frame');

    // A pill has no border, muted text, its own text height and semicircular ends.
    const pillSpec: ExplicitTagInput = { style: 'pill', lines: [{ text: 'A' }], target: [0, 0, 0] };
    const pill = layoutTagBillboard({ ...input, tag: pillSpec }, pillSpec, context());
    expect(pill.scenePrimitives.some(primitive => primitive.kind === 'scene-path')).toBe(false);
    expect(glyphs(pill)[0]).toMatchObject({ tone: 'tag-muted-text', capHeightPx: rules.pillTextHeightPx });
    expect(pill.derived.tag!.body.height).toBeCloseTo(
      rules.pillTextHeightPx * rules.lineAdvance + 2 * rules.pillPaddingPx,
      9,
    );
    expect(fills(pill)[0]!.points).toHaveLength(4 * 7);
    // Closer to its anchor than a card.
    const pillCentre = pill.derived.tag!.body;
    expect(Math.hypot(pillCentre.x + pillCentre.width / 2 - 200, pillCentre.y + pillCentre.height / 2 - 200))
      .toBeLessThan(rules.standoffPx.card);
  });

  it('keeps every row of a multi-row pill inside its semicircular ends', () => {
    // One row: the plain padding already clears the arcs.
    const one: ExplicitTagInput = { style: 'pill', lines: [{ text: 'A' }], target: [0, 0, 0] };
    const oneBody = layoutTagBillboard({ ...input, tag: one }, one, context()).derived.tag!.body;
    expect(oneBody.width).toBeCloseTo(createTestFont().getWidth(rules.pillTextHeightPx, 'A') + 2 * rules.pillPaddingPx, 9);

    // Three rows (a bend's angle / radius / elevation, 2026-09-14): the end
    // radius is the body half-height, so at the plain padding the first
    // row's cap corner would sit outside the arc; the side padding grows to
    // the arc's inset at that cap line and every glyph run starts there.
    const three: ExplicitTagInput = { style: 'pill', lines: [{ text: 'A' }, { text: 'hp' }, { text: 'hp' }], target: [0, 0, 0] };
    const result = layoutTagBillboard({ ...input, tag: three }, three, context());
    const body = result.derived.tag!.body;
    const advance = rules.pillTextHeightPx * rules.lineAdvance;
    const radius = body.height / 2;
    const capTop = rules.pillPaddingPx + (advance - rules.pillTextHeightPx) / 2;
    const inset = radius - Math.sqrt(radius * radius - (radius - capTop) ** 2);
    expect(inset).toBeGreaterThan(rules.pillPaddingPx);
    expect(body.width).toBeCloseTo(createTestFont().getWidth(rules.pillTextHeightPx, 'hp') + 2 * inset, 9);
    // Each row is left-aligned at the side padding (its centre sits half its
    // width in from there); the rows themselves keep the plain vertical
    // padding. The target projects to (200, 200).
    const runs = glyphs(result);
    expect(runs).toHaveLength(3);
    const widths = ['A', 'hp', 'hp'].map(text => createTestFont().getWidth(rules.pillTextHeightPx, text));
    runs.forEach((run, row) => {
      const [dx, dy] = run.at.offsetPx;
      expect(200 + dx - widths[row]! / 2).toBeCloseTo(body.x + inset, 9);
      expect(200 + dy).toBeCloseTo(body.y + rules.pillPaddingPx + advance * (row + 0.5), 9);
    });
  });

  it('plans nothing for a tag whose anchor is out of the frustum and ignores a solver position that is', () => {
    // Test projector: depth = Z, drawn within [−1, 1]. Every vertex of the
    // body hangs off the anchor, so with the anchor behind the camera the
    // painter clips the whole tag — the snapshot must not park a mirrored
    // body on screen (a close-up inside the pipe, 2026-09-14).
    const behind: ExplicitTagInput = { ...spec, target: [0, 0, 2] };
    const gone = layoutTagBillboard({ ...input, tag: behind }, behind, context());
    expect(gone.primitives).toEqual([]);
    expect(gone.derived.tag).toBeUndefined();
    expect(gone.derived.lodHidden).toBeUndefined();

    // The solver's own label position only steers the preferred direction:
    // behind the camera it is ignored and the tag stands straight up.
    const upright = layoutTagBillboard(
      { ...input, labelAnchor: [-0.1, 0.2, 2], tag: { ...spec, away: undefined } },
      { ...spec, away: undefined },
      context(),
    );
    const body = upright.derived.tag!.body;
    expect(upright.primitives.length).toBeGreaterThan(0);
    expect(body.x + body.width / 2).toBeCloseTo(200, 6);
    expect(body.y + body.height / 2).toBeLessThan(200);
  });

  it('centres a tag without a leader target on the solver position', () => {
    const bare: ExplicitTagInput = { style: 'card', lines: [{ text: 'A' }] };
    const result = layoutTagBillboard({ ...input, tag: bare }, bare, context());
    const body = result.derived.tag!.body;
    // labelAnchor (−0.1, 0.2) → (190, 180).
    expect(body.x + body.width / 2).toBeCloseTo(190, 9);
    expect(body.y + body.height / 2).toBeCloseTo(180, 9);
    expect(result.scenePrimitives.some(primitive => primitive.kind === 'scene-line')).toBe(false);
    expect(result.hitRegions.map(region => region.part)).toEqual(['label']);
  });

  it('applies the three-tier level of detail to tags and their lines', () => {
    const elbow: ExplicitTagInput = {
      style: 'pill',
      lines: [{ text: 'A', detail: true }, { text: 'hp' }],
      target: [0, 0, 0],
    };
    const secondary: ExplicitLayoutInput = { ...input, tag: elbow, lod: { tier: 'secondary' } };
    // 2026-10-29：secondary 的显示门槛与字号下限分离，默认主题不再按投影隐藏，
    // 所以 far 也出图，只是 detail 行被 closeUp 挡掉。
    const far = layoutTagBillboard(secondary, elbow, context());
    expect(far.derived.lodHidden).toBeUndefined();
    expect(glyphs(far).map(run => run.text)).toEqual(['hp']);
    // 门槛仍可生效：给主题一个正数 lodSecondaryMinPx 就恢复消隐。
    const gatedTheme = {
      ...SOLVESPACE_DIMENSION_THEME,
      lodSecondaryMinPx: 11,
    };
    expect(layoutTagBillboard(secondary, elbow, { ...context(), theme: gatedTheme }).derived)
      .toEqual({ formattedLabel: 'A', lodHidden: 'secondary-far' });
    // Mid range (500 px/m → 13.5 px): shown, primary lines only.
    const mid = layoutTagBillboard(secondary, elbow, context(500));
    expect(glyphs(mid).map(run => run.text)).toEqual(['hp']);
    expect(mid.derived.formattedLabel).toBe('hp');
    // Close-up (1000 px/m → 27 px ≥ 18 px): every line.
    expect(glyphs(layoutTagBillboard(secondary, elbow, context(1000))).map(run => run.text)).toEqual(['A', 'hp']);

    // Detail tier: hidden until the close-up.
    const detail: ExplicitLayoutInput = { ...input, tag: elbow, lod: { tier: 'detail' } };
    expect(layoutTagBillboard(detail, elbow, context(500)).derived.lodHidden).toBe('detail-far');
    expect(layoutTagBillboard(detail, elbow, context(1000)).derived.lodHidden).toBeUndefined();

    // Without a LOD hint (or the `mbd_lod=0` switch) everything shows at any distance.
    const always: ExplicitLayoutInput = { ...input, tag: elbow, lod: undefined };
    expect(glyphs(layoutTagBillboard(always, elbow, context())).map(run => run.text)).toEqual(['A', 'hp']);
  });

  it('plans candidates fanning out around the preferred direction, on-screen ones first', () => {
    const planned = planTagBillboard(input, spec, context());
    if (!isTagBillboardPlan(planned)) throw new Error('expected a plan');
    // 10 angles × 4 rings.
    expect(planned.candidates).toHaveLength(40);
    expect(planned.priority).toBe(0);
    // The leading `onScreen` candidates (margin included) lie whole inside the
    // 400 × 400 viewport, none of the rest does: the near ring fits, the outer
    // rings mostly leave it.
    const inside = (rect: ScreenRect): boolean =>
      rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= 400 && rect.y + rect.height <= 400;
    expect(planned.onScreen).toBeGreaterThan(0);
    expect(planned.onScreen).toBeLessThan(planned.candidates.length);
    expect(planned.candidates.slice(0, planned.onScreen).every(inside)).toBe(true);
    expect(planned.candidates.slice(planned.onScreen).some(inside)).toBe(false);
    const preferred = planned.materialize(0);
    const alternative = planned.materialize(1);
    expect(alternative.derived.tag!.candidate).toBe(1);
    expect(alternative.derived.tag!.body).not.toEqual(preferred.derived.tag!.body);
    expect(alternative.labelBounds).toEqual(planned.candidates[1]);
    // Same target, same text: only the offsets move.
    expect(fills(alternative)[0]!.points[0]!.anchor).toEqual([0, 0, 0]);
    expect(glyphs(alternative).map(run => run.text)).toEqual(['A', 'hp']);

    // A target at the top-left corner of the viewport: the preferred
    // direction leaves the screen, so an on-screen candidate is tried first.
    const cornered: ExplicitTagInput = { ...spec, target: [-1.9, 1.9, 0] };
    const corneredPlan = planTagBillboard(
      { ...input, tag: cornered, labelAnchor: [-1.95, 1.95, 0] },
      cornered,
      context(),
    );
    if (!isTagBillboardPlan(corneredPlan)) throw new Error('expected a plan');
    const first = corneredPlan.candidates[0]!;
    expect(first.x).toBeGreaterThanOrEqual(0);
    expect(first.y).toBeGreaterThanOrEqual(0);
  });

  it('is reached through layoutViewport and honours interaction roles', () => {
    const hovered = layoutViewport(
      [input],
      context(),
      new Map<string, InteractionState>([[input.id, 'hovered']]),
    ).layouts[0]!;
    expect(hovered.scenePrimitives.length).toBeGreaterThan(0);
    expect(hovered.scenePrimitives.every(primitive => primitive.styleRole === 'hovered')).toBe(true);
    // Without the tag the same record takes the flat path: text at the
    // solver position, the leader from where it leaves the text box (it
    // starts on the label) to the target.
    const { tag: _tag, ...flat } = input;
    const flatResult = layoutExplicit(flat, context());
    expect(flatResult.scenePrimitives.some(primitive => primitive.kind === 'scene-fill')).toBe(false);
    const flatLeader = flatResult.primitives.find(
      (primitive): primitive is ScreenLine => primitive.kind === 'line' && primitive.part === 'leader',
    )!;
    // (190, 180) → (200, 200) leaves the padded box of the narrow 'A' through its right edge.
    const box = flatResult.labelBounds;
    expect(flatLeader.from[0]).toBeCloseTo(box.x + box.width, 9);
    expect(flatLeader.from[1]).toBeCloseTo(180 + (box.x + box.width - 190) * 2, 9);
    expect(flatLeader.to).toEqual([200, 200]);
  });

  it('keeps a billboard leader from the target to the body edge, outside the flat leader clipping', () => {
    // The record carries the solver's leader from the label position, the
    // shape the flat path now clips at the label box; the billboard draws its
    // own leader instead and never takes that path.
    expect(input.lines).toEqual([{ from: input.labelAnchor, to: spec.target, part: 'leader' }]);
    const layout = layoutViewport([input], context(), new Map()).layouts[0]!;
    const body = layout.derived.tag!.body;
    const leaders = layout.primitives.filter(
      (primitive): primitive is ScreenLine => primitive.kind === 'line' && primitive.part === 'leader',
    );
    expect(leaders).toHaveLength(1);
    // From the target itself (the solver label position (190, 180) plays no part) …
    expect(leaders[0]!.from).toEqual([200, 200]);
    const sceneLeader = layout.scenePrimitives.find(
      (primitive): primitive is SceneLine => primitive.kind === 'scene-line' && primitive.part === 'leader',
    )!;
    expect(sceneLeader.from).toEqual({ anchor: [0, 0, 0], offsetPx: [0, 0] });
    // … to the body's edge, exactly as the plan materializes it on its own.
    const [x, y] = leaders[0]!.to;
    const onSide = Math.abs(x - body.x) < 1e-6 || Math.abs(x - (body.x + body.width)) < 1e-6;
    const onTopOrBottom = Math.abs(y - body.y) < 1e-6 || Math.abs(y - (body.y + body.height)) < 1e-6;
    expect(onSide || onTopOrBottom).toBe(true);
    expect(layout.primitives).toEqual(layoutTagBillboard(input, spec, context()).primitives);
  });

  it('reveals a pipe name when zooming to the pipe end of a long leader', () => {
    const tag: ExplicitTagInput = { style: 'pill', lines: [{ text: 'LV' }], target: [0, 0, 0] };
    const name: ExplicitLayoutInput = {
      ...input, labelAnchor: [0, 7.2, 0], textHeightM: 0.008, tag, lod: { tier: 'detail' }, pipe3d: 'tag',
    };
    const far = context(100);
    const close: LayoutContext = {
      ...far,
      projector: {
        ...far.projector,
        worldPerPixelAt(point: Vec3) {
          return point[1] === 0 ? 0.0002 : 0.01;
        },
      },
    };
    expect(layoutTagBillboard(name, tag, far).derived.lodHidden).toBe('detail-far');
    const visible = layoutTagBillboard(name, tag, close);
    expect(glyphs(visible).map(run => run.text)).toEqual(['LV']);
    expect(visible.scenePrimitives.find(p => p.kind === 'scene-line')).toMatchObject({
      from: { anchor: tag.target }, to: { anchor: tag.target },
    });
    // Other annotation families keep their existing close-up gate.
    expect(layoutTagBillboard({ ...name, pipe3d: undefined }, tag, close).derived.lodHidden).toBe('detail-far');
  });

  it('#138 reveals sub-millimetre detail cards (0.59 mm text, including long-leader offsets) on close-up outside camera.near while keeping mid/far views hidden', () => {
    // Reproduces 24381_38695 member 24381_38940 (0.5928 mm detail cards) at near = 0.1 m (~10,000 px/m).
    const tinyCard: ExplicitLayoutInput = {
      ...input,
      textHeightM: 0.0005928,
      lod: { tier: 'detail' },
    };

    // Mid-view (1,000 px/m) and pre-close-up (5,000 px/m = 0.2 mm/px -> 10 px < 18 px): still hidden!
    const mid = planTagBillboard(tinyCard, spec, context(1000));
    expect(!isTagBillboardPlan(mid) && mid.derived.lodHidden).toBe('detail-far');
    const medium = planTagBillboard(tinyCard, spec, context(5000));
    expect(!isTagBillboardPlan(medium) && medium.derived.lodHidden).toBe('detail-far');

    // Close-up outside camera.near = 0.1 m (10,000 px/m = 0.1 mm/px -> 20 px >= 18 px): drawn!
    const closeUp = planTagBillboard(tinyCard, spec, context(10000));
    expect(isTagBillboardPlan(closeUp)).toBe(true);

    // Long-leader tiny tag (e.g. 24381_5191 ydis:B where labelAnchor sits 1.23 m away from target):
    // focusing camera on `spec.target` (worldPerPixelAt(target) = 0.0001 m/px while labelAnchor is far = 0.0015 m/px)
    // still reveals the card when focused on its hanging anchor.
    const baseCtx = context(10000);
    const depthAwareCtx: LayoutContext = {
      ...baseCtx,
      projector: {
        ...baseCtx.projector,
        worldPerPixelAt(point: Vec3) {
          return Math.hypot(point[0], point[1], point[2]) < 0.01 ? 0.0001 : 0.0015;
        },
      },
    };
    const longLeaderCard: ExplicitLayoutInput = {
      ...tinyCard,
      labelAnchor: [0, 1.23, 0],
    };
    expect(isTagBillboardPlan(planTagBillboard(longLeaderCard, spec, depthAwareCtx))).toBe(true);
  });
});

describe('placeTagBillboards', () => {
  it('moves a tag to its first free candidate, clear of labels and of tags placed before it', () => {
    const ctx = context();
    const planA = planTagBillboard({ ...input, id: 'a' }, spec, ctx);
    const planB = planTagBillboard({ ...input, id: 'b' }, spec, ctx);
    if (!isTagBillboardPlan(planA) || !isTagBillboardPlan(planB)) throw new Error('expected plans');
    const placeholder = (id: string) => ({
      dimensionId: id,
      scenePrimitives: [],
      primitives: [],
      hitRegions: [],
      labelBounds: { x: 0, y: 0, width: 0, height: 0 },
      labelPinned: true,
      derived: { formattedLabel: 'A' },
    });
    // A visible dimension value sitting exactly where the preferred body goes.
    const preferred = planA.candidates[0]!;
    const obstacle = {
      ...placeholder('dim'),
      primitives: [{ kind: 'line' as const, from: [0, 0] as const, to: [1, 1] as const, part: 'dimension' as const, styleRole: 'external' }],
      labelBounds: preferred,
    };

    const placed = placeTagBillboards(
      [obstacle, placeholder('a'), placeholder('b')],
      [
        { index: 1, id: 'a', plan: planA },
        { index: 2, id: 'b', plan: planB },
      ],
    );
    expect(placed[0]).toBe(obstacle);
    // `a` skips the blocked preferred position; `b` (same spec) must not land on `a` either.
    expect(placed[1]!.derived.tag!.candidate).toBe(1);
    expect(placed[2]!.derived.tag!.candidate).toBe(2);
    const bodyA = placed[1]!.labelBounds;
    const bodyB = placed[2]!.labelBounds;
    expect(bodyA.x < bodyB.x + bodyB.width && bodyA.x + bodyA.width > bodyB.x
      && bodyA.y < bodyB.y + bodyB.height && bodyA.y + bodyA.height > bodyB.y).toBe(false);

    // Pills yield to cards regardless of input order; ids break ties; the
    // same input yields the same placement. A leaderless pill whose solver
    // position is the centre of the card's preferred body wants the same
    // spot: the card keeps it, the pill moves.
    const cardBody = planA.materialize(0).derived.tag!.body;
    const pillSpec: ExplicitTagInput = { style: 'pill', lines: [{ text: 'A' }] };
    const pillPlan = planTagBillboard(
      {
        ...input,
        id: 'p',
        tag: pillSpec,
        labelAnchor: [
          (cardBody.x + cardBody.width / 2 - 200) / 100,
          (200 - (cardBody.y + cardBody.height / 2)) / 100,
          0,
        ],
      },
      pillSpec,
      ctx,
    );
    if (!isTagBillboardPlan(pillPlan)) throw new Error('expected plan');
    const run = () => placeTagBillboards(
      [placeholder('p'), placeholder('a')],
      [{ index: 0, id: 'p', plan: pillPlan }, { index: 1, id: 'a', plan: planA }],
    );
    const first = run();
    expect(first[1]!.derived.tag!.candidate).toBe(0);
    expect(first[0]!.derived.tag!.candidate).toBeGreaterThan(0);
    expect(run()).toEqual(first);

    // Nothing to place: the batch comes back untouched.
    expect(placeTagBillboards([obstacle], [])).toEqual([obstacle]);
  });

  const placeholder = (id: string): LayoutResult => ({
    dimensionId: id,
    scenePrimitives: [],
    primitives: [],
    hitRegions: [],
    labelBounds: { x: 0, y: 0, width: 0, height: 0 },
    labelPinned: true,
    derived: { formattedLabel: 'A' },
  });
  const rectPolygon = (rect: ScreenRect): ScreenPolygon => [
    [rect.x, rect.y],
    [rect.x + rect.width, rect.y],
    [rect.x + rect.width, rect.y + rect.height],
    [rect.x, rect.y + rect.height],
  ];

  it('keeps a tag clear of component boxes and dimension strokes', () => {
    const plan = planTagBillboard(input, spec, context());
    if (!isTagBillboardPlan(plan)) throw new Error('expected plan');
    const preferred = plan.candidates[0]!;

    // A component box (projected outline) exactly under the preferred body.
    const box = rectPolygon(preferred);
    const [overBox] = placeTagBillboards(
      [placeholder('tag')],
      [{ index: 0, id: 'tag', plan }],
      { polygons: [box] },
    );
    expect(overBox!.derived.tag!.candidate).toBeGreaterThan(0);
    expect(rectPolygonOverlapArea(overBox!.labelBounds, box)).toBe(0);

    // A dimension stroke running through the preferred body.
    const centreY = preferred.y + preferred.height / 2;
    const stroke = {
      from: [preferred.x - 10, centreY] as Vec2,
      to: [preferred.x + preferred.width + 10, centreY] as Vec2,
    };
    const [overStroke] = placeTagBillboards(
      [placeholder('tag')],
      [{ index: 0, id: 'tag', plan }],
      { segments: [stroke] },
    );
    expect(overStroke!.derived.tag!.candidate).toBeGreaterThan(0);
    expect(segmentLengthInsideRect(stroke, overStroke!.labelBounds)).toBe(0);

    // A stroke that only runs along the body's edge is not an intrusion.
    const alongEdge = {
      from: [preferred.x - 10, preferred.y] as Vec2,
      to: [preferred.x + preferred.width + 10, preferred.y] as Vec2,
    };
    const [touched] = placeTagBillboards(
      [placeholder('tag')],
      [{ index: 0, id: 'tag', plan }],
      { segments: [alongEdge] },
    );
    expect(touched!.derived.tag!.candidate).toBe(0);

    // A viewport overlay (axis gizmo) over the preferred body.
    const [underOverlay] = placeTagBillboards(
      [placeholder('tag')],
      [{ index: 0, id: 'tag', plan }],
      { overlays: [preferred] },
    );
    expect(underOverlay!.derived.tag!.candidate).toBeGreaterThan(0);
    expect(rectsOverlapArea(underOverlay!.labelBounds, preferred)).toBe(0);
  });

  it('takes the least intruding candidate when none is clear, values weighing more than boxes', () => {
    const plan = planTagBillboard(input, spec, context());
    if (!isTagBillboardPlan(plan)) throw new Error('expected plan');
    // A box under the whole viewport: every candidate covers the same box area …
    const everywhere = rectPolygon({ x: -1000, y: -1000, width: 3000, height: 3000 });
    const [tied] = placeTagBillboards(
      [placeholder('tag')],
      [{ index: 0, id: 'tag', plan }],
      { polygons: [everywhere] },
    );
    // … so the preferred position stands.
    expect(tied!.derived.tag!.candidate).toBe(0);

    // A dimension value over half of the preferred body tips the balance to
    // the next candidate, which is no worse on the box.
    const preferred = plan.candidates[0]!;
    const value: LayoutResult = {
      ...placeholder('dim'),
      primitives: [{ kind: 'line', from: [0, 0], to: [1, 1], part: 'dimension', styleRole: 'external' }],
      labelBounds: { ...preferred, width: preferred.width / 2 },
    };
    const [, moved] = placeTagBillboards(
      [value, placeholder('tag')],
      [{ index: 1, id: 'tag', plan }],
      { polygons: [everywhere] },
    );
    expect(moved!.derived.tag!.candidate).toBe(1);

    // An overlay weighs like a value: the same half-body overlay tips it too.
    const [underOverlay] = placeTagBillboards(
      [placeholder('tag')],
      [{ index: 0, id: 'tag', plan }],
      { polygons: [everywhere], overlays: [{ ...preferred, width: preferred.width / 2 }] },
    );
    expect(underOverlay!.derived.tag!.candidate).toBe(1);
  });

  it('never leaves the screen to dodge an obstacle while it has a candidate on it', () => {
    const plan = planTagBillboard(input, spec, context());
    if (!isTagBillboardPlan(plan)) throw new Error('expected plan');
    // The whole viewport is one component box: every on-screen candidate is
    // covered in full, the off-screen ones only in part …
    const viewport = rectPolygon({ x: 0, y: 0, width: 400, height: 400 });
    const [placed] = placeTagBillboards(
      [placeholder('tag')],
      [{ index: 0, id: 'tag', plan }],
      { polygons: [viewport] },
    );
    // … yet the tag stays whole on screen, at its preferred position (a tie
    // among the on-screen candidates).
    expect(placed!.derived.tag!.candidate).toBe(0);
    expect(plan.onScreen).toBeGreaterThan(0);

    // An anchor far off screen has no on-screen candidate, so all of them compete.
    const gone: ExplicitTagInput = { ...spec, target: [-9, 0, 0] };
    const offPlan = planTagBillboard({ ...input, tag: gone, labelAnchor: [-9.1, 0.2, 0] }, gone, context());
    if (!isTagBillboardPlan(offPlan)) throw new Error('expected plan');
    expect(offPlan.onScreen).toBe(0);
    const [off] = placeTagBillboards(
      [placeholder('tag')],
      [{ index: 0, id: 'tag', plan: offPlan }],
      { polygons: [rectPolygon(offPlan.candidates[0]!)] },
    );
    expect(off!.derived.tag!.candidate).toBe(1);
  });

  it('leads out of a box that swallows the near rings instead of sitting on the component', () => {
    // A wide viewport keeps the outer rings on screen; the anchor still projects to (200, 200).
    const wide: LayoutContext = {
      ...context(),
      projector: { ...createTestProjector(), widthCssPx: 2000, heightCssPx: 2000 },
    };
    const plan = planTagBillboard(input, spec, wide);
    if (!isTagBillboardPlan(plan)) throw new Error('expected plan');
    const { body } = plan.materialize(0).derived.tag!;
    const standoff = rules.standoffPx.card + rules.standoffSizeRatio * Math.max(body.width, body.height);
    const diagonal = Math.hypot(body.width, body.height);
    // A component box (a valve filling the view) covering everything up to
    // and including the second ring's bodies, right of and below the anchor
    // as well as the whole area left of / above it.
    const box = rectPolygon({
      x: -1000,
      y: -1000,
      width: 1200 + 1.6 * standoff + diagonal,
      height: 1200 + 1.6 * standoff + diagonal,
    });
    const [placed] = placeTagBillboards(
      [placeholder('tag')],
      [{ index: 0, id: 'tag', plan }],
      { polygons: [box] },
    );
    const chosen = placed!.derived.tag!.body;
    expect(rectPolygonOverlapArea(placed!.labelBounds, box)).toBe(0);
    // The first clear position is on the third ring, straight right of the anchor.
    expect(chosen.x + chosen.width / 2 - 200).toBeCloseTo(2.4 * standoff, 6);
    expect(chosen.y + chosen.height / 2 - 200).toBeCloseTo(0, 6);
    expect(placed!.derived.tag!.candidate).toBeLessThan(plan.onScreen);
    expect(plan.rings[placed!.derived.tag!.candidate]).toBe(2);
  });

  it('stays on the nearest ring when blocked everywhere under the first-ring fallback', () => {
    const wide: LayoutContext = {
      ...context(),
      projector: { ...createTestProjector(), widthCssPx: 2000, heightCssPx: 2000 },
    };
    const plan = planTagBillboard(input, spec, wide);
    if (!isTagBillboardPlan(plan)) throw new Error('expected plan');
    const { body } = plan.materialize(0).derived.tag!;
    const standoff = rules.standoffPx.card + rules.standoffSizeRatio * Math.max(body.width, body.height);
    // A box whose edge cuts through the outermost ring's bodies, plus a value
    // on the preferred body: no candidate is clear, the least covered ones
    // are on the outer ring (half out of the box), the preferred position is
    // the worst.
    const box = rectPolygon({ x: -1000, y: -1000, width: 1200 + 3.4 * standoff, height: 1200 + 3.4 * standoff });
    const value: LayoutResult = {
      ...placeholder('dim'),
      primitives: [{ kind: 'line', from: [0, 0], to: [1, 1], part: 'dimension', styleRole: 'external' }],
      labelBounds: plan.candidates[0]!,
    };
    const [, anywhere] = placeTagBillboards([value, placeholder('tag')], [{ index: 1, id: 'tag', plan }], { polygons: [box] });
    expect(plan.rings[anywhere!.derived.tag!.candidate]).toBeGreaterThan(0);

    const nearOnly = planTagBillboard(
      input,
      spec,
      { ...wide, theme: { ...wide.theme, tag: { ...wide.theme.tag, blockedFallback: 'first-ring' } } },
    );
    if (!isTagBillboardPlan(nearOnly)) throw new Error('expected plan');
    expect(nearOnly.blockedFallback).toBe('first-ring');
    const [, near] = placeTagBillboards([value, placeholder('tag')], [{ index: 1, id: 'tag', plan: nearOnly }], { polygons: [box] });
    const chosen = near!.derived.tag!.candidate;
    expect(nearOnly.rings[chosen]).toBe(0);
    // … and still not the one under the value: the least intruding of the ring.
    expect(chosen).not.toBe(0);
    const centre = near!.derived.tag!.body;
    expect(Math.hypot(centre.x + centre.width / 2 - 200, centre.y + centre.height / 2 - 200)).toBeCloseTo(standoff, 6);

    // A clear candidate still wins outright under either policy.
    const [clear] = placeTagBillboards([placeholder('tag')], [{ index: 0, id: 'tag', plan: nearOnly }]);
    expect(clear!.derived.tag!.candidate).toBe(0);
  });

  it('places a dense view on the screen grid exactly as a full scan does', () => {
    let state = 11;
    const next = (): number => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 0x100000000;
    };
    const ctx = context();
    const styles: ExplicitTagInput['style'][] = ['card', 'frame', 'pill'];
    const values: LayoutResult[] = Array.from({ length: 120 }, (_, index) => ({
      ...placeholder(`dim${index}`),
      primitives: [{ kind: 'line', from: [0, 0], to: [1, 1], part: 'dimension', styleRole: 'external' }],
      labelBounds: { x: next() * 440 - 20, y: next() * 440 - 20, width: 10 + next() * 50, height: 8 + next() * 10 },
    }));
    const planned = Array.from({ length: 60 }, (_, index) => {
      const target: Vec3 = [next() * 4 - 2, next() * 4 - 2, 0];
      const style = styles[index % styles.length]!;
      const tagSpec: ExplicitTagInput = style === 'card'
        ? { ...spec, target }
        : { style, lines: [{ text: `T${index}` }] };
      const plan = planTagBillboard(
        { ...input, id: `t${index}`, tag: tagSpec, labelAnchor: [target[0] - 0.1, target[1] + 0.2, 0] },
        tagSpec,
        ctx,
      );
      if (!isTagBillboardPlan(plan)) throw new Error('expected plan');
      return { index: values.length + index, id: `t${index}`, plan };
    });
    const segments = Array.from({ length: 400 }, () => {
      const from: Vec2 = [next() * 500 - 50, next() * 500 - 50];
      const long = next() < 0.05;
      const to: Vec2 = long
        ? [from[0] + (next() - 0.5) * 1e7, from[1] + (next() - 0.5) * 1e7]
        : [from[0] + (next() - 0.5) * 80, from[1] + (next() - 0.5) * 80];
      return { from, to };
    });
    const obstacles = {
      segments,
      polygons: [rectPolygon({ x: 150, y: 150, width: 60, height: 40 })],
      overlays: [{ x: 300, y: 0, width: 100, height: 100 }],
    };
    const layouts = [...values, ...planned.map(tag => placeholder(tag.id))];

    const scanned = placeTagBillboards(layouts, planned, obstacles);
    const gridded = placeTagBillboards(layouts, planned, { ...obstacles, viewport: { x: 0, y: 0, width: 400, height: 400 } });
    expect(gridded).toEqual(scanned);
    // Dense enough that most tags had to move off their preferred position.
    const moved = scanned.filter(layout => (layout.derived.tag?.candidate ?? 0) > 0);
    expect(moved.length).toBeGreaterThan(planned.length / 2);

    // Reference: every score summed in full over everything, same choice rules.
    const labels = values.map(value => value.labelBounds);
    const expected = new Map<string, number>();
    const order = [...planned].sort((a, b) => a.plan.priority - b.plan.priority || (a.id < b.id ? -1 : 1));
    for (const tag of order) {
      const full = (candidate: ScreenRect): number => {
        let score = 0;
        for (const label of labels) score += rules.intrusionWeights.label * rectsOverlapArea(candidate, label);
        for (const overlay of obstacles.overlays) score += rules.intrusionWeights.overlay * rectsOverlapArea(candidate, overlay);
        for (const segment of segments) {
          score += rules.intrusionWeights.stroke * rules.strokeBandPx * segmentLengthInsideRect(segment, candidate);
        }
        for (const box of obstacles.polygons) score += rules.intrusionWeights.box * rectPolygonOverlapArea(candidate, box);
        return score;
      };
      const considered = tag.plan.candidates.slice(0, tag.plan.onScreen || tag.plan.candidates.length);
      let best = -1;
      let bestScore = Number.POSITIVE_INFINITY;
      let bestNear = -1;
      let bestNearScore = Number.POSITIVE_INFINITY;
      for (const [index, candidate] of considered.entries()) {
        const score = full(candidate);
        if (score === 0) {
          best = index;
          bestScore = 0;
          break;
        }
        if (score < bestScore - rules.intrusionTiePx2) [best, bestScore] = [index, score];
        if (tag.plan.rings[index] === 0 && score < bestNearScore - rules.intrusionTiePx2) {
          [bestNear, bestNearScore] = [index, score];
        }
      }
      if (bestScore !== 0 && tag.plan.blockedFallback === 'first-ring' && bestNear >= 0) best = bestNear;
      expected.set(tag.id, Math.max(0, best));
      labels.push(tag.plan.candidates[Math.max(0, best)]!);
    }
    for (const tag of planned) {
      expect(gridded[tag.index]!.derived.tag!.candidate, tag.id).toBe(expected.get(tag.id));
    }
  });

  it('leads a leaderless tag pushed off its own position back to it', () => {
    const pillSpec: ExplicitTagInput = { style: 'pill', lines: [{ text: 'R230' }] };
    const plan = planTagBillboard({ ...input, id: 'room', tag: pillSpec, labelAnchor: [0, 0, 0] }, pillSpec, context());
    if (!isTagBillboardPlan(plan)) throw new Error('expected plan');
    const leaders = (layout: LayoutResult) => layout.primitives.filter(
      (primitive): primitive is ScreenLine => primitive.kind === 'line' && primitive.part === 'leader',
    );

    const [free] = placeTagBillboards([placeholder('room')], [{ index: 0, id: 'room', plan }]);
    expect(free!.derived.tag!.candidate).toBe(0);
    expect(leaders(free!)).toEqual([]);

    // A value label on the room point itself pushes the pill to a ring.
    const value: LayoutResult = {
      ...placeholder('dim'),
      primitives: [{ kind: 'line', from: [0, 0], to: [1, 1], part: 'dimension', styleRole: 'external' }],
      labelBounds: plan.candidates[0]!,
    };
    const [, moved] = placeTagBillboards([value, placeholder('room')], [{ index: 1, id: 'room', plan }]);
    expect(moved!.derived.tag!.candidate).toBeGreaterThan(0);
    const [leader] = leaders(moved!);
    expect(leader).toBeDefined();
    expect(leader!.from[0]).toBeCloseTo(200, 6);
    expect(leader!.from[1]).toBeCloseTo(200, 6);
  });
});

describe('tag obstacles', () => {
  it('asks for component boxes in the region the candidates unproject to, around the anchor depth', () => {
    const projector = createTestProjector();
    const plan = planTagBillboard(input, spec, context());
    if (!isTagBillboardPlan(plan)) throw new Error('expected plan');
    const region = tagObstacleRegion([plan], projector)!;
    expect(region).not.toBeNull();
    const { envelope } = plan;
    // Test projector: x = 200 + X·100, y = 200 − Y·100, depth = Z, forward −Z.
    expect(region.min[0]).toBeCloseTo((envelope.x - 200) / 100, 9);
    expect(region.max[0]).toBeCloseTo((envelope.x + envelope.width - 200) / 100, 9);
    expect(region.min[1]).toBeCloseTo((200 - envelope.y - envelope.height) / 100, 9);
    expect(region.max[1]).toBeCloseTo((200 - envelope.y) / 100, 9);
    const reach = Math.hypot(envelope.width, envelope.height) / 100;
    expect(region.min[2]).toBeCloseTo(-reach, 9);
    expect(region.max[2]).toBeCloseTo(reach, 9);
    // The anchor itself is inside.
    expect(region.min[0]).toBeLessThan(0);
    expect(region.max[0]).toBeGreaterThan(0);

    expect(tagObstacleRegion([], projector)).toBeNull();
  });

  it('projects a box to the convex hull of its corners and drops boxes it cannot place on screen', () => {
    const projector = createTestProjector();
    const corners = (min: readonly number[], max: readonly number[]) =>
      [0, 1].flatMap(i => [0, 1].flatMap(j => [0, 1].map(k =>
        [i ? max[0]! : min[0]!, j ? max[1]! : min[1]!, k ? max[2]! : min[2]!] as const)));
    const hull = projectObstacleOutline({ corners: corners([-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]) }, projector)!;
    expect(hull).toHaveLength(4);
    expect(rectPolygonOverlapArea({ x: 150, y: 150, width: 100, height: 100 }, hull)).toBe(10000);
    // Beyond the far plane (depth > 1) / behind the camera: unusable.
    expect(projectObstacleOutline({ corners: corners([0, 0, 0], [1, 1, 2]) }, projector)).toBeNull();
    // No area on screen.
    expect(projectObstacleOutline({ corners: [[0, 0, 0], [1, 1, 0], [2, 2, 0]] }, projector)).toBeNull();
    expect(projectObstacleOutline({ corners: [] }, projector)).toBeNull();
  });

  it('collects the strokes of the other layouts and the projected boxes the host reports', () => {
    const strokes: LayoutResult = {
      dimensionId: 'dim',
      scenePrimitives: [],
      primitives: [
        { kind: 'line', from: [0, 0], to: [10, 0], part: 'dimension', styleRole: 'external' },
        { kind: 'path', points: [[0, 0], [10, 0], [10, 10]], closed: true, part: 'arrow', styleRole: 'external' },
        { kind: 'path', points: [[0, 0], [10, 0], [10, 10]], closed: false, part: 'arc', styleRole: 'external' },
        { kind: 'marker', at: [5, 5], shape: 'circle', radiusPx: 3, part: 'marker', styleRole: 'external' },
        {
          kind: 'glyph-run', text: '1', origin: [0, 0], capHeightPx: 10,
          bounds: { x: 0, y: 0, width: 5, height: 10 }, styleRole: 'external',
        },
      ],
      hitRegions: [],
      labelBounds: { x: 0, y: 0, width: 5, height: 10 },
      labelPinned: true,
      derived: { formattedLabel: '1' },
    };
    // Line 1 + closed triangle 3 + open path 2; glyphs and markers are not strokes.
    expect(dimensionStrokes([strokes])).toHaveLength(6);

    const projector = createTestProjector();
    const plan = planTagBillboard(input, spec, context());
    if (!isTagBillboardPlan(plan)) throw new Error('expected plan');
    const tagSlot: LayoutResult = {
      ...strokes,
      dimensionId: 'tag',
      primitives: [{ kind: 'line', from: [0, 0], to: [1, 1], part: 'leader', styleRole: 'external' }],
    };
    const gizmo: ScreenRect = { x: 300, y: 0, width: 100, height: 100 };
    const source: LayoutObstacleSource = {
      query: vi.fn(() => [
        { corners: [[-0.5, -0.5, -0.5], [0.5, 0.5, 0.5], [0.5, -0.5, 0], [-0.5, 0.5, 0]] as const },
        { corners: [[0, 0, 5], [1, 1, 5], [1, 0, 5]] as const }, // beyond the far plane
      ]),
      overlays: vi.fn(() => [gizmo, { x: 0, y: 0, width: 0, height: 40 }]), // the flat one is no obstacle
    };
    const planned = [{ index: 1, id: 'tag', plan }];
    const obstacles = collectTagObstacles([strokes, tagSlot], planned, projector, source);
    // The tag's own slot contributes no strokes.
    expect(obstacles.segments).toHaveLength(6);
    expect(obstacles.polygons).toHaveLength(1);
    expect(obstacles.overlays).toEqual([gizmo]);
    const viewport = { x: 0, y: 0, width: 400, height: 400 };
    expect(obstacles.viewport).toEqual(viewport);
    expect(source.query).toHaveBeenCalledTimes(1);
    expect(source.query).toHaveBeenCalledWith(tagObstacleRegion([plan], projector));

    // A host with overlays only is never asked for a region.
    const overlaysOnly: LayoutObstacleSource = { overlays: () => [gizmo] };
    expect(collectTagObstacles([strokes, tagSlot], planned, projector, overlaysOnly)).toEqual({
      polygons: [],
      segments: dimensionStrokes([strokes]),
      overlays: [gizmo],
      viewport,
    });

    // Without a host source: strokes only. Nothing planned: nothing to collect.
    expect(collectTagObstacles([strokes, tagSlot], planned, projector)).toEqual({
      polygons: [],
      segments: dimensionStrokes([strokes]),
      overlays: [],
      viewport,
    });
    expect(collectTagObstacles([strokes], [], projector, source)).toEqual({});
  });
});

it('跨端分支名样例按靠近相机的管端恢复', async () => {
  const { leader } = (await import('@/fixtures/lod.json')).default;
  const tag: ExplicitTagInput = { style: 'pill', lines: [{ text: leader.text }], target: [0, 0, 0] };
  const name: ExplicitLayoutInput = {
    ...input, labelAnchor: [0, 7.2, 0], textHeightM: leader.heightMm / 1000, tag,
    lod: { tier: 'detail' }, pipe3d: 'tag',
  };
  const far = context(1000 / leader.mmPerPixel);
  const near = { ...far, projector: { ...far.projector, worldPerPixelAt(p: Vec3) {
    return (p[1] === 0 ? leader.targetMmPerPixel : leader.mmPerPixel) / 1000;
  } } };
  expect(glyphs(layoutTagBillboard(name, tag, near)).map(g => g.text)).toEqual([leader.text]);
});
