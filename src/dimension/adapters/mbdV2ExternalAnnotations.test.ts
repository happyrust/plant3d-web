import { describe, expect, it } from 'vitest';

import envelopeFieldsFixture from '../../fixtures/mbd-v2/envelope-fields.json';
import fullCoverageFixture from '../../fixtures/mbd-v2/full-coverage.json';
import liveIsodimFixture from '../../fixtures/mbd-v2/live-isodim-24381-145018.json';
import cliLinearFixture from '../../fixtures/mbd-v2/rs-mbd-cli-linear.json';
import translationFixture
  from '../../fixtures/mbd-v2/source-to-design-translation.json';
import { DEFAULT_DIMENSION_FORMAT } from '../kernel/format';
import { stablePlaneBasis } from '../kernel/geometry/planeBasis';
import { createTestFont, createTestProjector, roundNumbers } from '../kernel/testUtils';
import { SOLVESPACE_DIMENSION_THEME } from '../kernel/theme';
import { layoutViewport } from '../kernel/viewport/layoutViewport';

import { parseMbdV2PipeData } from './mbdV2Contract';
import { mbdV2ToExternalRecords } from './mbdV2ExternalAnnotations';
import {
  externalDimensionCategory,
  externalLayoutAuthority,
  normalizeExternalDimension,
} from './normalizeExternalDimensions';

import type { MbdPrimitive, MbdV2AngleDim, MbdV2AnnotationType, MbdV2PipeData } from './mbdV2Contract';
import type { ExternalDimensionRecord } from './normalizeExternalDimensions';
import type {
  ExplicitLayoutInput,
  LayoutResult,
  SceneLine,
  ScenePath,
  ScreenGlyphRun,
  ScreenLine,
  ScreenPath,
} from '../kernel/types';

function fixtureData(): MbdV2PipeData {
  // Mapper-only future-kind coverage. This hand-authored fixture is not a
  // V2 wire-contract authority; the parser contract uses the Rust fixture.
  return fullCoverageFixture as unknown as MbdV2PipeData;
}

function explicitLayout(
  result: ReturnType<typeof mbdV2ToExternalRecords>,
  id: string,
): ExplicitLayoutInput {
  const record = result.records.find(item => item.id === id);
  if (!record) throw new Error(`record ${id} not mapped`);
  return record.layout as ExplicitLayoutInput;
}

describe('mbdV2ToExternalRecords', () => {
  it('maps every primitive kind of the V2 contract', () => {
    const result = mbdV2ToExternalRecords(fixtureData());

    // `leader-1` starts on `label-1` and travels inside that record (see
    // "pairs a label with the leader that starts on it").
    expect(result.records.map(record => record.id)).toEqual([
      'dim-segment-1',
      'dim-ref-2',
      'angle-1',
      'label-1',
      'aid-line-1',
      'aid-arc-1',
      'aid-circle-1',
      'aid-point-1',
      'aid-text-1',
      'weld-shop-1',
      'weld-field-2',
      'slope-1',
    ]);
    expect(result.skipped).toEqual([]);
    expect(result.records.every(record => record.source === 'mbd')).toBe(true);
  });

  it('declares solver layout authority on every record (S1: the solver placed the labels)', () => {
    const result = mbdV2ToExternalRecords(fixtureData());

    expect(result.records.every(record => record.layoutAuthority === 'solver')).toBe(true);
    expect(result.records.every(record => externalLayoutAuthority(record) === 'solver')).toBe(true);
    // The kernel still receives the decision as `labelPinned`.
    expect(result.records.every(record => normalizeExternalDimension(record).labelPinned)).toBe(true);
  });

  it('categorises dimensions vs annotation primitives (ADR 0041)', () => {
    const result = mbdV2ToExternalRecords(fixtureData());
    const byCategory = new Map(
      result.records.map(record => [
        record.id,
        externalDimensionCategory(record),
      ]),
    );

    expect(byCategory.get('dim-segment-1')).toBe('dimension');
    expect(byCategory.get('dim-ref-2')).toBe('dimension');
    expect(byCategory.get('angle-1')).toBe('dimension');
    for (const id of [
      'label-1',
      'aid-line-1',
      'aid-arc-1',
      'aid-circle-1',
      'aid-point-1',
      'aid-text-1',
      'weld-shop-1',
      'weld-field-2',
      'slope-1',
    ]) {
      expect(byCategory.get(id)).toBe('annotation');
    }
  });

  it('opts only the pipe skew component text into late placement', () => {
    const data = fixtureData();
    const id = 'pipe:isoline:0:skew:x-text';
    const skew: MbdPrimitive = { kind: 'aid_text', id, text: 'X:416', position: [0.2, 0.5, 0] };
    const primitives = [skew, { ...skew, id: 'ordinary-note' }];
    const pipe = mbdV2ToExternalRecords({ ...data, annotation_type: 'em4_pipe', primitives });
    expect(explicitLayout(pipe, id).pipe3d).toBe('skew');
    expect(explicitLayout(pipe, 'ordinary-note').pipe3d).toBeUndefined();
    const support = mbdV2ToExternalRecords({ ...data, annotation_type: 'em4_supp', primitives });
    expect(explicitLayout(support, id).pipe3d).toBeUndefined();
  });

  it('maps arc frames onto the kernel arc, re-basing the start angle (ADR 0055)', () => {
    const result = mbdV2ToExternalRecords(fixtureData());
    const expectVec3Close = (
      actual: readonly [number, number, number] | undefined,
      expected: readonly [number, number, number],
    ): void => {
      expect(actual).toBeDefined();
      expect(actual![0]).toBeCloseTo(expected[0], 9);
      expect(actual![1]).toBeCloseTo(expected[1], 9);
      expect(actual![2]).toBeCloseTo(expected[2], 9);
    };
    // Kernel basis for normal +Z: u = -Y, v = +X (planeBasis.referenceAxis → X).
    const basis = stablePlaneBasis([0, 0, 1])!;
    const pointAt = (center: readonly number[], r: number, angle: number) => [
      center[0]! + basis.u[0] * Math.cos(angle) * r + basis.v[0] * Math.sin(angle) * r,
      center[1]! + basis.u[1] * Math.cos(angle) * r + basis.v[1] * Math.sin(angle) * r,
      center[2]! + basis.u[2] * Math.cos(angle) * r + basis.v[2] * Math.sin(angle) * r,
    ] as const;

    // angle_dim: arc from x_axis (+X) sweeping 90° towards +Y, two legs, value text along the arc.
    const angle = explicitLayout(result, 'angle-1');
    expect(angle.formattedLabel).toBe('90°');
    expect(angle.pipe3d).toBe('angle');
    const support = mbdV2ToExternalRecords({ ...fixtureData(), annotation_type: 'em4_supp' });
    expect(explicitLayout(support, 'angle-1').pipe3d).toBeUndefined();
    expect(angle.labelAnchor).toEqual([1.4, 0.15, 0]);
    expect(angle.lines.map(line => line.part)).toEqual(['extension', 'extension']);
    expect(angle.arcs).toHaveLength(1);
    const arc = angle.arcs![0]!;
    expect(arc.part).toBe('dimension');
    expect(arc.radiusM).toBeCloseTo(0.2, 12);
    expectVec3Close(arc.normal, [0, 0, 1]);
    expectVec3Close(pointAt(arc.center, arc.radiusM, arc.startAngle!), [1.45, 0, 0]);
    expectVec3Close(pointAt(arc.center, arc.radiusM, arc.endAngle!), [1.25, 0.2, 0]);
    expect(arc.endAngle! - arc.startAngle!).toBeCloseTo(Math.PI / 2, 12);
    // Counter-clockwise tangent at the 45° midpoint.
    expectVec3Close(angle.labelAlong, [-Math.SQRT1_2, Math.SQRT1_2, 0]);
    // No text plane: one run, the same in both presentations (CT-15 keeps it so).
    expect(angle).not.toHaveProperty('labelBlock');
    expect(angle).not.toHaveProperty('label3d');

    // aid_arc: x_axis +Y is not the kernel's u, so the start angle is re-based; style survives.
    const aidArc = explicitLayout(result, 'aid-arc-1');
    const half = aidArc.arcs![0]!;
    expect(half.part).toBe('arc');
    expect(half.style).toBe('dashed');
    expectVec3Close(pointAt(half.center, half.radiusM, half.startAngle!), [0.5, 0.6, 0]);
    expectVec3Close(pointAt(half.center, half.radiusM, half.endAngle!), [0.5, 0.4, 0]);
    // Sweeping 180° from +Y about +Z passes through -X.
    expectVec3Close(
      pointAt(half.center, half.radiusM, (half.startAngle! + half.endAngle!) / 2),
      [0.4, 0.5, 0],
    );
    expectVec3Close(aidArc.labelAnchor, [0.5, 0.6, 0]);
    expect(aidArc.formattedLabel).toBe('');

    // aid_circle: no angles → closed, anchored at its centre.
    const circle = explicitLayout(result, 'aid-circle-1');
    expect(circle.arcs).toHaveLength(1);
    const full = circle.arcs![0]!;
    expect(full).toMatchObject({ center: [0.9, 0.3, 0], normal: [0, 0, 1], part: 'arc' });
    expect(full.radiusM).toBeCloseTo(0.05, 12);
    expect(full.startAngle).toBeUndefined();
    expect(full.endAngle).toBeUndefined();
    expect(circle.labelAnchor).toEqual([0.9, 0.3, 0]);
  });

  it('diagnoses arc frames whose axes collapse instead of dropping them', () => {
    const data = fixtureData();
    const arc = data.primitives.find(primitive => primitive.kind === 'aid_arc');
    if (!arc || arc.kind !== 'aid_arc') throw new Error('aid_arc fixture missing');
    const result = mbdV2ToExternalRecords({
      ...data,
      primitives: [{ ...arc, id: 'arc-parallel', x_axis: arc.normal }],
    });

    expect(result.records).toEqual([]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]?.id).toBe('arc-parallel');
    expect(result.skipped[0]?.reason).toContain('辅助圆弧');
    expect(result.skipped[0]?.reason).toContain('平行');
    expect(result.skipped[0]?.reason).toContain('建不出弧的平面');

    // #135 样本 24383_97932：安装角度弧半径约 1e-13 mm，与远离原点的圆心相加后被浮点吞成 0
    const tinyAngle = mbdV2ToExternalRecords({
      ...data,
      branch_refno: '24383_97932',
      input_refno: '24383_97932',
      primitives: [{
        kind: 'angle_dim',
        id: '24383_97932:isoline:0:angle:0',
        function: '安装角度',
        text: '45°',
        center: [12000, -8500, 3400],
        x_axis: [1, 0, 0],
        normal: [0, 0, 1],
        radius: 1e-13,
        start_angle_deg: 0,
        sweep_angle_deg: 45,
        leg_lines: [],
        label_anchor: [12000, -8500, 3400],
      }],
    });
    expect(tinyAngle.records).toEqual([]);
    expect(tinyAngle.skipped).toHaveLength(1);
    expect(tinyAngle.skipped[0]?.reason).toContain('安装角度');
    expect(tinyAngle.skipped[0]?.reason).toContain('弧半径太小');
    expect(tinyAngle.skipped[0]?.reason).toContain('建不出弧的平面');
  });

  it('maps linear dims with superset geometry and reference role', () => {
    const result = mbdV2ToExternalRecords(fixtureData());

    const rich = explicitLayout(result, 'dim-segment-1');
    expect(rich.formattedLabel).toBe('1250');
    expect(rich.labelAnchor).toEqual([0.625, 0.2, 0]);
    expect(rich.lines.map(line => line.part)).toEqual([
      'dimension',
      'extension',
      'extension',
    ]);
    // The dimension value runs along its own dimension line.
    expect(rich.labelAlong).toEqual([1.25, 0, 0]);
    // The contract's arrow strokes are source geometry and enter the layout
    // 1:1 (ADR 0048 / 0056); no filled heads are generated beside them.
    expect(rich.arrowLines).toEqual([
      { from: [0, 0.15, 0], to: [0.05, 0.13, 0] },
      { from: [1.25, 0.15, 0], to: [1.2, 0.17, 0] },
    ]);
    expect(rich.arrows).toBeUndefined();

    const reference = result.records.find(record => record.id === 'dim-ref-2')!;
    expect(reference.role).toBe('external-reference');
    const referenceLayout = reference.layout as ExplicitLayoutInput;
    expect(referenceLayout.labelAnchor).toEqual([0, 0.4, 0]);
  });

  it('falls back to screen-scaled filled heads when the source carries no arrow strokes', () => {
    const result = mbdV2ToExternalRecords(fixtureData());

    // `dim-ref-2` has `arrow_lines: []` (older payload rows and hand-authored
    // data look the same), so the kernel draws its own heads at both ends.
    const layout = explicitLayout(result, 'dim-ref-2');
    expect(layout.arrowLines).toEqual([]);
    expect(layout.arrows).toEqual([
      { tip: [0, 0, 0], towards: [0, 0.8, 0] },
      { tip: [0, 0.8, 0], towards: [0, 0, 0] },
    ]);
  });

  it('normalizes rs-mbd source millimetres before entering the registry', () => {
    const parsed = parseMbdV2PipeData(cliLinearFixture);
    if (!parsed.ok) throw new Error(parsed.error);

    const layout = explicitLayout(
      mbdV2ToExternalRecords(parsed.data),
      'linear-small-dimension:isoline:0:member:T-SMALL',
    );

    expect(layout.lines[0]).toMatchObject({
      from: [0, -0.5, 0],
      to: [0.08, -0.5, 0],
    });
    expect(layout.labelAnchor).toEqual([0.116, -0.5, 0]);
    // sub_kind "small": the solver's own strokes already point both wings
    // outwards (24 mm wings at cheight 25), so no `outside` flag is derived.
    expect(layout.arrows).toBeUndefined();
    expect(roundNumbers(layout.arrowLines)).toEqual([
      { from: [0, -0.5, 0], to: [-0.024, -0.507, 0] },
      { from: [0, -0.5, 0], to: [-0.024, -0.493, 0] },
      { from: [0.08, -0.5, 0], to: [0.104, -0.507, 0] },
      { from: [0.08, -0.5, 0], to: [0.104, -0.493, 0] },
    ]);
  });

  it('applies source_to_design as a column-major matrix (translation pin)', () => {
    // T(10,20,30)·Rz(90°)·S(0.001) serialized column-major (THREE
    // Matrix4.fromArray layout: translation in elements 12-14). A row-major
    // producer would effectively send the transpose and land every point
    // elsewhere, so these assertions pin the cross-repo convention.
    const parsed = parseMbdV2PipeData(translationFixture);
    if (!parsed.ok) throw new Error(parsed.error);

    const layout = explicitLayout(
      mbdV2ToExternalRecords(parsed.data),
      'trans-1',
    );
    const expectVec3Close = (
      actual: readonly [number, number, number],
      expected: readonly [number, number, number],
    ): void => {
      expect(actual[0]).toBeCloseTo(expected[0], 9);
      expect(actual[1]).toBeCloseTo(expected[1], 9);
      expect(actual[2]).toBeCloseTo(expected[2], 9);
    };

    const [dimension, extension] = layout.lines;
    expectVec3Close(dimension!.from, [8, 21, 33]);
    expectVec3Close(dimension!.to, [8, 22, 33]);
    expectVec3Close(extension!.from, [9, 21, 33]);
    expectVec3Close(extension!.to, [8, 21, 33]);
    expectVec3Close(layout.labelAnchor, [8, 21.5, 33]);

    // Arc frames: the centre is a point (translated), the axes are directions
    // (rotated only: x_axis E → N), the radius picks up the 0.001 scale.
    const arcLayout = explicitLayout(mbdV2ToExternalRecords(parsed.data), 'trans-arc');
    const arc = arcLayout.arcs![0]!;
    expectVec3Close(arc.center, [8, 21, 33]);
    expectVec3Close(arc.normal, [0, 0, 1]);
    expect(arc.radiusM).toBeCloseTo(0.5, 9);
    expect(arc.endAngle! - arc.startAngle!).toBeCloseTo(Math.PI / 2, 9);
    // Start point = centre + rotated x_axis · radius; the anchor sits there too.
    expectVec3Close(arcLayout.labelAnchor, [8, 21.5, 33]);
    const basis = stablePlaneBasis(arc.normal)!;
    const start = arc.startAngle!;
    expectVec3Close([
      arc.center[0] + basis.u[0] * Math.cos(start) * arc.radiusM + basis.v[0] * Math.sin(start) * arc.radiusM,
      arc.center[1] + basis.u[1] * Math.cos(start) * arc.radiusM + basis.v[1] * Math.sin(start) * arc.radiusM,
      arc.center[2] + basis.u[2] * Math.cos(start) * arc.radiusM + basis.v[2] * Math.sin(start) * arc.radiusM,
    ], [8, 21.5, 33]);
  });

  it('keeps tag, aid and slope text viewport-horizontal when no text_dir is declared', () => {
    const result = mbdV2ToExternalRecords(fixtureData());

    // Every producer before T4.3 omits `text_dir`: no baseline reaches the
    // kernel. The lines after the first are rows of the label's own block,
    // not runs with a baseline of their own, and no text plane comes along.
    for (const id of ['label-1', 'aid-text-1', 'slope-1']) {
      const layout = explicitLayout(result, id);
      expect(layout.labelAlong).toBeUndefined();
      expect(layout.texts).toBeUndefined();
      expect(layout.labelBlock?.up).toBeUndefined();
    }
  });

  it('runs tag, aid and slope text along a declared text_dir, rotated by source_to_design (T4.3)', () => {
    const parsed = parseMbdV2PipeData(translationFixture);
    if (!parsed.ok) throw new Error(parsed.error);
    const expectVec3Close = (
      actual: readonly [number, number, number] | undefined,
      expected: readonly [number, number, number],
    ): void => {
      expect(actual).toBeDefined();
      expect(actual![0]).toBeCloseTo(expected[0], 9);
      expect(actual![1]).toBeCloseTo(expected[1], 9);
      expect(actual![2]).toBeCloseTo(expected[2], 9);
    };

    // T(10,20,30)·Rz(90°)·S(0.001): a direction is rotated only — E → N — and
    // comes out unit length whatever its source length; translation and the
    // 0.001 scale never reach it.
    const result = mbdV2ToExternalRecords({
      ...parsed.data,
      primitives: [
        { kind: 'label', id: 'tag', text: 'X 1\nY 2', position: [0, 0, 0], text_dir: [1, 0, 0] },
        { kind: 'aid_text', id: 'aid', text: 'A:0\nB:1', position: [0, 0, 0], text_dir: [0, 0, 2000] },
        {
          kind: 'slope_mark',
          id: 'slope',
          text: '1:100',
          start: [0, 0, 0],
          end: [1000, 0, 0],
          text_dir: [0, 1, 0],
        },
      ],
    });
    expect(result.skipped).toEqual([]);

    const tag = explicitLayout(result, 'tag');
    expectVec3Close(tag.labelAlong, [0, 1, 0]);
    // The second line is a row of the same block, so it reads along the
    // label's own baseline and carries none of its own (no `text_up`: no plane).
    expect(tag.labelBlock).toEqual({ rows: ['Y 2'], lineAdvance: 1.2 });
    expect(tag.texts).toBeUndefined();
    // The billboard spec is untouched: a tag body is always screen-facing.
    expect(tag.tag).toMatchObject({ style: 'card', lines: [{ text: 'X 1' }, { text: 'Y 2' }] });

    const aid = explicitLayout(result, 'aid');
    expectVec3Close(aid.labelAlong, [0, 0, 1]);
    expect(aid.labelBlock).toEqual({ rows: ['B:1'], lineAdvance: 1.2 });

    const slope = explicitLayout(result, 'slope');
    expectVec3Close(slope.labelAlong, [-1, 0, 0]);
    // The slope line itself keeps following the geometry, not the text.
    expectVec3Close(slope.lines[0]!.from, [10, 20, 30]);
    expectVec3Close(slope.lines[0]!.to, [10, 21, 30]);

    // A `design_m` payload takes the direction as is, normalised.
    const designSpace = mbdV2ToExternalRecords({
      ...fixtureData(),
      meta: { geometry_space: 'design_m', notes: [] },
      primitives: [
        { kind: 'aid_text', id: 'aid', text: 'EL +1', position: [0, 0, 0], text_dir: [3, 4, 0] },
      ],
    });
    expectVec3Close(explicitLayout(designSpace, 'aid').labelAlong, [0.6, 0.8, 0]);

    // A transform that flattens the direction (zero Z scale) loses the
    // baseline, not the primitive: that text falls back to viewport-horizontal.
    const flattened = mbdV2ToExternalRecords({
      ...parsed.data,
      meta: {
        ...parsed.data.meta,
        source_to_design: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
      },
      primitives: [
        { kind: 'aid_text', id: 'aid', text: 'EL +1', position: [0, 0, 0], text_dir: [0, 0, 1] },
      ],
    });
    expect(flattened.skipped).toEqual([]);
    expect(explicitLayout(flattened, 'aid').labelAlong).toBeUndefined();
  });

  it('lays a multi-line label out as one block centred on its position (ruling 8)', () => {
    const layout = explicitLayout(mbdV2ToExternalRecords(fixtureData()), 'label-1');

    // The first line is the label's text and the anchor stays the solver's
    // position — the centre of the whole block under ruling 8, no longer the
    // first line's spot. No text plane declared: the kernel stacks on screen.
    expect(layout.formattedLabel).toBe('BRAN /24381-145712');
    expect(layout.labelAnchor).toEqual([1.4, 0.3, 0]);
    expect(layout.labelBlock).toEqual({ rows: ['DN100 PSPEC A1A'], lineAdvance: 1.2 });
    expect(layout.texts).toBeUndefined();
  });

  describe('multi-line text blocks (ruling 8)', () => {
    const expectVec3Close = (
      actual: readonly [number, number, number] | undefined,
      expected: readonly [number, number, number],
    ): void => {
      expect(actual).toBeDefined();
      expect(actual![0]).toBeCloseTo(expected[0], 9);
      expect(actual![1]).toBeCloseTo(expected[1], 9);
      expect(actual![2]).toBeCloseTo(expected[2], 9);
    };
    const designSpace = (primitives: MbdV2PipeData['primitives']): MbdV2PipeData => ({
      ...fixtureData(),
      meta: { geometry_space: 'design_m', notes: [] },
      primitives,
    });

    it('keeps single-line text a plain label, text plane or not', () => {
      const result = mbdV2ToExternalRecords(designSpace([
        { kind: 'label', id: 'name', text: 'V-101', position: [0, 0, 0], text_dir: [1, 0, 0], text_up: [0, 0, 1] },
        { kind: 'aid_text', id: 'plate', text: 't=10', position: [0, 0, 0], text_dir: [1, 0, 0], text_up: [0, 0, 1] },
        { kind: 'aid_text', id: 'trailing', text: 'EL +1\n', position: [0, 0, 0] },
      ]));

      for (const id of ['name', 'plate', 'trailing']) {
        const layout = explicitLayout(result, id);
        expect(layout).not.toHaveProperty('labelBlock');
        expect(layout.texts).toBeUndefined();
      }
      expect(explicitLayout(result, 'trailing').formattedLabel).toBe('EL +1');
    });

    it('stacks two and three lines along the declared text plane (envelope fixture)', () => {
      const parsed = parseMbdV2PipeData(envelopeFieldsFixture, { strict: true });
      if (!parsed.ok) throw new Error(parsed.error);
      const pipeTag = parsed.data.primitives.find(primitive => primitive.kind === 'label');
      if (!pipeTag || pipeTag.kind !== 'label') throw new Error('label fixture missing');
      const result = mbdV2ToExternalRecords({
        ...parsed.data,
        primitives: [
          pipeTag,
          { ...pipeTag, id: 'three-lines', text: 'DN25\nPE +3050\n1RHR0008' },
          { kind: 'aid_text', id: 'aid-three', text: 'X 1\nY 2\nPE 3', position: [10600, 5000, 3060], text_dir: [1, 0, 0], text_up: [0, 0, 1] },
        ],
      });

      // 「管道信息」 on a support: text in the vertical XZ plane, 18 mm high.
      const twoLines = explicitLayout(result, pipeTag.id);
      expect(twoLines.formattedLabel).toBe('DN25');
      expectVec3Close(twoLines.labelAnchor, [10.25, 5, 3.4]);
      expectVec3Close(twoLines.labelAlong, [1, 0, 0]);
      expect(twoLines.textHeightM).toBeCloseTo(0.018, 12);
      expect(twoLines.labelBlock?.rows).toEqual(['PE +3050']);
      expect(twoLines.labelBlock?.lineAdvance).toBe(1.2);
      expectVec3Close(twoLines.labelBlock?.up, [0, 0, 1]);

      const threeLines = explicitLayout(result, 'three-lines');
      expect(threeLines.formattedLabel).toBe('DN25');
      expect(threeLines.labelBlock?.rows).toEqual(['PE +3050', '1RHR0008']);
      expectVec3Close(threeLines.labelAnchor, [10.25, 5, 3.4]);

      // `aid_text` takes the same path; it has no height of its own, so the
      // payload-wide 25 mm.
      const aid = explicitLayout(result, 'aid-three');
      expect(aid.labelBlock?.rows).toEqual(['Y 2', 'PE 3']);
      expectVec3Close(aid.labelBlock?.up, [0, 0, 1]);
      expect(aid.textHeightM).toBeCloseTo(0.025, 12);
    });

    it('takes text_up through source_to_design and squares it against text_dir', () => {
      // T(10,20,30)·Rz(90°)·S(0.001): a direction is rotated only (E → N).
      const parsed = parseMbdV2PipeData(translationFixture);
      if (!parsed.ok) throw new Error(parsed.error);
      const block = (id: string, frame: Readonly<{ text_dir?: [number, number, number]; text_up: [number, number, number] }>) => ({
        kind: 'label' as const, id, text: 'X 1\nY 2', position: [0, 0, 0] as const, ...frame,
      });
      const result = mbdV2ToExternalRecords({
        ...parsed.data,
        primitives: [
          block('square', { text_dir: [1, 0, 0], text_up: [0, 0, 1] }),
          block('rotated-up', { text_dir: [0, 0, 1], text_up: [0, 1, 0] }),
          // Leaning 45° towards the baseline: only the part across it counts.
          block('leaning', { text_dir: [1, 0, 0], text_up: [1, 0, 1] }),
          // Along the baseline: no plane left, the block stacks on screen.
          block('parallel', { text_dir: [1, 0, 0], text_up: [2, 0, 0] }),
          // No baseline to square against: the up as declared, unit length.
          block('up-only', { text_up: [0, 3, 0] }),
        ],
      });
      expect(result.skipped).toEqual([]);

      expectVec3Close(explicitLayout(result, 'square').labelBlock?.up, [0, 0, 1]);
      expectVec3Close(explicitLayout(result, 'rotated-up').labelBlock?.up, [-1, 0, 0]);
      expectVec3Close(explicitLayout(result, 'leaning').labelBlock?.up, [0, 0, 1]);
      expect(explicitLayout(result, 'parallel').labelBlock).toEqual({ rows: ['Y 2'], lineAdvance: 1.2 });
      expectVec3Close(explicitLayout(result, 'up-only').labelBlock?.up, [-1, 0, 0]);
      // The block's centre is the position, translated like any point.
      expectVec3Close(explicitLayout(result, 'square').labelAnchor, [10, 20, 30]);
    });

    it('draws a planar block centred on its position with its rows along text_up', () => {
      // A wall label turned 30° in the XY plane, facing the test camera:
      // 150 mm text projects to 15 px at 100 px/m (inside the 11–18 px clamp),
      // so the kernel lands every row on the solver's own point.
      const cos30 = Math.cos(Math.PI / 6);
      const sin30 = Math.sin(Math.PI / 6);
      const position = [0.5, 0.5, 0] as const;
      const up = [-sin30, cos30, 0] as const;
      const result = mbdV2ToExternalRecords(designSpace([
        {
          kind: 'aid_text', id: 'wall', text: 'X 1\nY 2\nPE 3', position,
          text_dir: [cos30, sin30, 0], text_up: up, text_height_mm: 150,
        },
        {
          kind: 'aid_text', id: 'wall-two', text: 'X 1\nY 2', position: [1, 1, 0],
          text_dir: [cos30, sin30, 0], text_up: up, text_height_mm: 150,
        },
      ]));
      const batch = layoutViewport(
        result.records.map(normalizeExternalDimension),
        {
          projector: createTestProjector(),
          font: createTestFont(),
          theme: SOLVESPACE_DIMENSION_THEME,
          format: DEFAULT_DIMENSION_FORMAT,
        },
        new Map(),
      );
      const screen = (point: readonly [number, number, number]): readonly [number, number] =>
        [200 + point[0] * 100, 200 - point[1] * 100];
      const glyphRuns = (id: string): ScreenGlyphRun[] => batch.layouts
        .find(layout => layout.dimensionId === id)!
        .primitives
        .filter((primitive): primitive is ScreenGlyphRun => primitive.kind === 'glyph-run');
      const expectRows = (id: string, centre: readonly [number, number, number], count: number): void => {
        const rows = glyphRuns(id).map(({ bounds }) =>
          [bounds.x + bounds.width / 2, bounds.y + bounds.height / 2] as const);
        expect(rows).toHaveLength(count);
        rows.forEach((row, k) => {
          // position + up · ((n − 1)/2 − k) · 1.2 · 0.15 m
          const along = ((count - 1) / 2 - k) * 1.2 * 0.15;
          const expected = screen([centre[0] + up[0] * along, centre[1] + up[1] * along, 0]);
          expect(row[0]).toBeCloseTo(expected[0], 6);
          expect(row[1]).toBeCloseTo(expected[1], 6);
        });
        // Symmetric about the position: the first and last rows mirror each other.
        const centreScreen = screen(centre);
        expect(rows[0]![0] + rows[count - 1]![0]).toBeCloseTo(2 * centreScreen[0], 6);
        expect(rows[0]![1] + rows[count - 1]![1]).toBeCloseTo(2 * centreScreen[1], 6);
      };
      expectRows('wall', position, 3);
      expectRows('wall-two', [1, 1, 0], 2);

      // The label box covers every row, not just the first.
      const wall = batch.layouts.find(layout => layout.dimensionId === 'wall')!;
      for (const { bounds } of glyphRuns('wall')) {
        expect(wall.labelBounds.x).toBeLessThanOrEqual(bounds.x);
        expect(wall.labelBounds.y).toBeLessThanOrEqual(bounds.y);
        expect(wall.labelBounds.x + wall.labelBounds.width).toBeGreaterThanOrEqual(bounds.x + bounds.width);
        expect(wall.labelBounds.y + wall.labelBounds.height).toBeGreaterThanOrEqual(bounds.y + bounds.height);
      }
    });

    it('leaves a billboard tag to lay its card rows out itself', () => {
      // The default 3D presentation turns a label into a screen-facing card
      // whose rows are body-local: the flat block changes nothing there.
      const label = {
        kind: 'label' as const, id: 'card', text: 'X 1\nY 2\nPE 3', position: [0.5, 0.5, 0] as const,
        text_dir: [1, 0, 0] as const, text_up: [0, 1, 0] as const,
      };
      const records = mbdV2ToExternalRecords(designSpace([label])).records;
      const context = {
        projector: createTestProjector(),
        font: createTestFont(),
        theme: SOLVESPACE_DIMENSION_THEME,
        format: DEFAULT_DIMENSION_FORMAT,
      };
      const withBlock = records.map(normalizeExternalDimension);
      expect((withBlock[0] as ExplicitLayoutInput).labelBlock).toBeDefined();
      const withoutBlock = withBlock.map((input) => {
        const { labelBlock: _labelBlock, ...rest } = input as ExplicitLayoutInput;
        return rest;
      });
      const card = layoutViewport(withBlock, context, new Map()).layouts;
      expect(card[0]!.derived.tag).toBeDefined();
      expect(card).toEqual(layoutViewport(withoutBlock, context, new Map()).layouts);
    });
  });

  it('pairs a label with the leader that starts on it and presents the pair as a billboard tag', () => {
    const data = fixtureData();
    const result = mbdV2ToExternalRecords(data);

    // `leader-1` starts at `label-1`'s position (ids follow no convention
    // here, so the pairing is geometric): one record carries the text, the
    // solver's leader as its flat presentation and the billboard spec.
    const label = explicitLayout(result, 'label-1');
    expect(result.records.some(record => record.id === 'leader-1')).toBe(false);
    expect(label.lines).toEqual([{ from: [1.4, 0.3, 0], to: [1.25, 0, 0], part: 'leader' }]);
    expect(label.formattedLabel).toBe('BRAN /24381-145712');
    expect(label.tag).toEqual({
      // Not a coordinate block → a framed name.
      style: 'frame',
      lines: [{ text: 'BRAN /24381-145712' }, { text: 'DN100 PSPEC A1A' }],
      target: [1.25, 0, 0],
    });
    expect(label.lod).toBeUndefined();

    // A leader that starts nowhere near a label stays its own record; a
    // leader is spent on one label only.
    const loose = mbdV2ToExternalRecords({
      ...data,
      primitives: [
        { kind: 'label', id: 'tag-a', text: 'A', position: [0, 0, 0] },
        { kind: 'label', id: 'tag-b', text: 'B', position: [0, 0, 0] },
        { kind: 'leader_line', id: 'shared', start: [0, 0, 0], end: [0, -1, 0] },
        { kind: 'leader_line', id: 'loose', start: [5, 5, 5], end: [6, 5, 5] },
      ],
    });
    expect(loose.records.map(record => record.id)).toEqual(['tag-a', 'tag-b', 'loose']);
    expect(explicitLayout(loose, 'tag-a').tag?.target).toEqual([0, -1, 0]);
    expect(explicitLayout(loose, 'tag-b').tag?.target).toBeUndefined();
    expect(explicitLayout(loose, 'tag-b').lines).toEqual([]);
    expect(explicitLayout(loose, 'loose').lines).toEqual([
      { from: [5, 5, 5], to: [6, 5, 5], part: 'leader' },
    ]);
    expect(loose.skipped).toEqual([]);
  });

  it('classifies plant-mbd tags into cards, frames and pills with the drawing LOD', () => {
    const data = fixtureData();
    // One running dimension rooted at the open end P = (0,0,0) and at Q = (1,0,0);
    // a second one shares Q with a third, so Q is an inner connection.
    const dimension = (id: string, from: readonly [number, number, number], to: readonly [number, number, number]) => ({
      kind: 'linear_dim' as const,
      id,
      start: [from[0], from[1] + 0.1, from[2]] as const,
      end: [to[0], to[1] + 0.1, to[2]] as const,
      text: '1000',
      sub_kind: 'main',
      extension_lines: [
        { from, to: [from[0], from[1] + 0.1, from[2]] as const },
        { from: to, to: [to[0], to[1] + 0.1, to[2]] as const },
      ],
      arrow_lines: [],
      label_anchor: [(from[0] + to[0]) / 2, from[1] + 0.1, from[2]] as const,
    });
    const result = mbdV2ToExternalRecords({
      ...data,
      primitives: [
        dimension('d-1', [0, 0, 0], [1, 0, 0]),
        dimension('d-2', [1, 0, 0], [1, 1, 0]),
        { kind: 'label', id: 'b:isoline:0:tag:connection:Head', text: 'X 1516\nY 8157\nPE 13293', position: [-0.1, 0.2, 0] },
        { kind: 'leader_line', id: 'b:isoline:0:tag:connection:Head:leader', start: [-0.1, 0.2, 0], end: [0, 0, 0] },
        { kind: 'label', id: 'b:isoline:1:tag:connection:mid', text: 'X 1\nY 2\nPE 3', position: [1.1, 0.2, 0] },
        { kind: 'leader_line', id: 'b:isoline:1:tag:connection:mid:leader', start: [1.1, 0.2, 0], end: [1, 0, 0] },
        { kind: 'label', id: 'b:isoline:0:tag:elbo:r1', text: '89.75°\nPE +13301', position: [0.5, 0.3, 0] },
        { kind: 'leader_line', id: 'b:isoline:0:tag:elbo:r1:leader', start: [0.5, 0.3, 0], end: [0.5, 0, 0] },
        { kind: 'label', id: 'b:isoline:2:tag:bend:r3', text: '10°\n弯曲半径:51.50\nPE -6250', position: [0.8, 0.3, 0] },
        { kind: 'leader_line', id: 'b:isoline:2:tag:bend:r3:leader', start: [0.8, 0.3, 0], end: [0.8, 0, 0] },
        { kind: 'label', id: 'b:isoline:1:tag:name:r2', text: 'Copy-of-1RCS002VP', position: [1.2, 0.5, 0] },
        { kind: 'leader_line', id: 'b:isoline:1:tag:name:r2:leader', start: [1.2, 0.5, 0], end: [1, 0.5, 0] },
        { kind: 'label', id: 'b:tag:branch-name', text: 'Copy', position: [0.5, -0.3, 0] },
        { kind: 'leader_line', id: 'b:tag:branch-name:leader', start: [0.5, -0.3, 0], end: [0.5, 0, 0] },
      ],
    });
    expect(result.skipped).toEqual([]);
    expect(result.records.filter(record => record.id.endsWith(':leader'))).toEqual([]);

    // End-point coordinate block: a card with a dot, standing off along the
    // pipe out of its open end (P is rooted by exactly one dimension: away = P − Q).
    const head = explicitLayout(result, 'b:isoline:0:tag:connection:Head');
    expect(head.tag).toEqual({
      style: 'card',
      lines: [{ text: 'X 1516' }, { text: 'Y 8157' }, { text: 'PE 13293' }],
      target: [0, 0, 0],
      away: [-1, 0, 0],
      dot: true,
    });
    expect(head.lod).toBeUndefined();
    // A connection inside the branch (rooted by two dimensions) has no single
    // outward direction; the component it sits at is the tag's subject (a
    // branch end has none — see `head.tag` above).
    const mid = explicitLayout(result, 'b:isoline:1:tag:connection:mid');
    expect(mid.tag?.away).toBeUndefined();
    expect(mid.tag?.subject).toBe('mid');

    // Elbow tag: a pill from mid range on, the angle only on a close-up.
    const elbow = explicitLayout(result, 'b:isoline:0:tag:elbo:r1');
    expect(elbow.tag).toEqual({
      style: 'pill',
      lines: [{ text: '89.75°', detail: true }, { text: 'PE +13301' }],
      target: [0.5, 0, 0],
      subject: 'r1',
    });
    expect(elbow.lod).toEqual({ tier: 'secondary' });

    // Bend tag: the same note about a direction change, presented the same
    // way — a pill from mid range on, the angle and the bend radius only on a
    // close-up (2026-09-14; it used to read as a coordinate-block card with
    // no LOD because of its `PE` line).
    const bend = explicitLayout(result, 'b:isoline:2:tag:bend:r3');
    expect(bend.tag).toEqual({
      style: 'pill',
      lines: [{ text: '10°', detail: true }, { text: '弯曲半径:51.50', detail: true }, { text: 'PE -6250' }],
      target: [0.8, 0, 0],
      subject: 'r3',
    });
    expect(bend.lod).toEqual({ tier: 'secondary' });

    // Component name: framed, always shown, naming the component.
    const name = explicitLayout(result, 'b:isoline:1:tag:name:r2');
    expect(name.tag).toMatchObject({ style: 'frame', lines: [{ text: 'Copy-of-1RCS002VP' }], subject: 'r2' });
    expect(name.tag?.dot).toBeUndefined();
    expect(name.lod).toBeUndefined();

    // Branch name: close-up detail, names no component.
    const branch = explicitLayout(result, 'b:tag:branch-name');
    expect(branch.tag?.style).toBe('pill');
    expect(branch.tag?.subject).toBeUndefined();
    expect(branch.lod).toEqual({ tier: 'detail' });
  });

  it('names the component of every plant-mbd tag kind that ends in a refno as the tag\'s subject', () => {
    // bend / atta / elevation / tee tags were classified by text only and
    // probed like refno-less cards until 2026-09-14 (BRAN 24381_105520:
    // `PE +3980` behind a tube run stayed bright; a support name tag faded
    // because of the support's own geometry).
    const data = fixtureData();
    const result = mbdV2ToExternalRecords({
      ...data,
      primitives: [
        { kind: 'label', id: 'b:isoline:0:tag:bend:24381_105522', text: '90°\n弯曲半径:28.50\nPE +5820', position: [0, 0, 0] },
        { kind: 'label', id: 'b:isoline:0:tag:atta:24383_75127', text: 'R520.067-BV', position: [1, 0, 0] },
        { kind: 'label', id: 'b:isoline:17:tag:elevation:24381_105538', text: 'PE +4065', position: [2, 0, 0] },
        { kind: 'label', id: 'b:isoline:18:tag:tee:24381_105541', text: 'PE +3795', position: [3, 0, 0] },
        { kind: 'label', id: 'b:isoline:0:tag:connection:Head', text: 'X 1\nY 2\nPE 3', position: [4, 0, 0] },
        { kind: 'label', id: 'b:tag:branch-name', text: 'Copy', position: [5, 0, 0] },
      ],
    });

    expect(explicitLayout(result, 'b:isoline:0:tag:bend:24381_105522').tag).toMatchObject({ style: 'pill', subject: '24381_105522' });
    expect(explicitLayout(result, 'b:isoline:0:tag:atta:24383_75127').tag).toMatchObject({ style: 'frame', subject: '24383_75127' });
    // A level change along the run and the elevation at a tee are the same
    // elevation note as an elbow's `PE` line: a pill from mid range on, its
    // one line primary (2026-09-14; they used to read as coordinate cards).
    const elevation = explicitLayout(result, 'b:isoline:17:tag:elevation:24381_105538');
    expect(elevation.tag).toEqual({ style: 'pill', lines: [{ text: 'PE +4065' }], subject: '24381_105538' });
    expect(elevation.lod).toEqual({ tier: 'secondary' });
    const tee = explicitLayout(result, 'b:isoline:18:tag:tee:24381_105541');
    expect(tee.tag).toEqual({ style: 'pill', lines: [{ text: 'PE +3795' }], subject: '24381_105541' });
    expect(tee.lod).toEqual({ tier: 'secondary' });
    expect(explicitLayout(result, 'b:isoline:0:tag:connection:Head').tag?.subject).toBeUndefined();
    expect(explicitLayout(result, 'b:tag:branch-name').tag?.subject).toBeUndefined();
  });

  it('names the WELD component of a plant-mbd weld mark as the record\'s subject', () => {
    // The mark sits at the WELD's origin on the bore axis, inside the bead
    // the model draws for it and inside the pipe wall; without the refno
    // every weld mark fades in inspection (27 / 27, BRAN 24381_146979).
    const data = fixtureData();
    const result = mbdV2ToExternalRecords({
      ...data,
      primitives: [
        { kind: 'weld_mark', id: '24381_146979:isoline:0:weld:mark:24381_146980', position: [0, 0, 0], weld_type: 'field' },
        { kind: 'weld_mark', id: '24381_146979:isoline:1:weld:mark:24381_146984', position: [1, 0, 0], weld_type: 'shop' },
        { kind: 'weld_mark', id: 'other-producer-weld', position: [2, 0, 0], weld_type: 'shop' },
      ],
    });

    expect(explicitLayout(result, '24381_146979:isoline:0:weld:mark:24381_146980').subject).toBe('24381_146980');
    expect(explicitLayout(result, '24381_146979:isoline:1:weld:mark:24381_146984').subject).toBe('24381_146984');
    expect(explicitLayout(result, 'other-producer-weld').subject).toBeUndefined();
  });

  it('takes a declared object_refno as the subject before reading the id (T4.4)', () => {
    const result = mbdV2ToExternalRecords({
      ...fixtureData(),
      primitives: [
        // Declared: wins over the id convention …
        { kind: 'label', id: 'b:isoline:0:tag:elbo:r1', text: '90°\nPE +1', position: [0, 0, 0], object_refno: '24381_105522' },
        { kind: 'weld_mark', id: 'b:isoline:0:weld:mark:24381_146980', position: [1, 0, 0], object_refno: '24381_146999' },
        // … names an object the id does not carry (another producer's ids, a
        // branch end, the branch name) …
        { kind: 'label', id: 'other-producer-tag', text: 'V-101', position: [2, 0, 0], object_refno: '24381_105530' },
        { kind: 'weld_mark', id: 'other-producer-weld', position: [3, 0, 0], object_refno: '24381_147000' },
        { kind: 'label', id: 'b:isoline:0:tag:connection:Head', text: 'X 1\nY 2\nPE 3', position: [4, 0, 0], object_refno: '24381_105540' },
        { kind: 'label', id: 'b:tag:branch-name', text: 'Copy', position: [5, 0, 0], object_refno: '24381_105500' },
        // … and not declared keeps the plant-mbd id convention (regression).
        { kind: 'label', id: 'b:isoline:1:tag:name:r2', text: 'N', position: [6, 0, 0] },
        { kind: 'weld_mark', id: 'b:isoline:1:weld:mark:24381_146984', position: [7, 0, 0] },
        // A dimension's object is not an occlusion subject: its value text
        // stands in free space and is probed plainly, whatever the producer
        // declares (the jump-to-component consumer is a separate carrier).
        {
          kind: 'linear_dim', id: 'dim-with-object', start: [0, 0, 0], end: [1, 0, 0], text: '1000',
          extension_lines: [], arrow_lines: [], label_anchor: [0.5, 0, 0], object_refno: '24381_105522',
        },
      ],
    });

    expect(explicitLayout(result, 'b:isoline:0:tag:elbo:r1').tag?.subject).toBe('24381_105522');
    expect(explicitLayout(result, 'b:isoline:0:weld:mark:24381_146980').subject).toBe('24381_146999');
    expect(explicitLayout(result, 'other-producer-tag').tag?.subject).toBe('24381_105530');
    expect(explicitLayout(result, 'other-producer-weld').subject).toBe('24381_147000');
    expect(explicitLayout(result, 'b:isoline:0:tag:connection:Head').tag?.subject).toBe('24381_105540');
    expect(explicitLayout(result, 'b:tag:branch-name').tag).toMatchObject({ style: 'pill', subject: '24381_105500' });
    expect(explicitLayout(result, 'b:isoline:1:tag:name:r2').tag?.subject).toBe('r2');
    expect(explicitLayout(result, 'b:isoline:1:weld:mark:24381_146984').subject).toBe('24381_146984');
    expect(explicitLayout(result, 'dim-with-object').subject).toBeUndefined();
  });

  it('marks slopes and skew aids as close-up detail', () => {
    const data = fixtureData();
    const result = mbdV2ToExternalRecords({
      ...data,
      primitives: [
        { kind: 'slope_mark', id: 'b:isoline:0:slope:mark:a~b', text: 'slope 0.4%', start: [0, 0, 0], end: [1, 0.004, 0] },
        { kind: 'aid_line', id: 'b:isoline:0:slope:rise:a~b', start: [0, 0, 0], end: [0, 0.1, 0] },
        { kind: 'aid_text', id: 'b:isoline:4:skew:x-text', text: 'X:2002', position: [0, 0, 0] },
        { kind: 'aid_line', id: 'b:isoline:4:skew:x', start: [0, 0, 0], end: [1, 0, 0] },
        { kind: 'aid_line', id: 'plain-aid', start: [0, 0, 0], end: [1, 0, 0] },
        { kind: 'aid_text', id: 'plain-text', text: 'EL +1', position: [0, 0, 0] },
      ],
    });
    expect(explicitLayout(result, 'b:isoline:0:slope:mark:a~b').pipe3d).toBe('slope');
    expect(explicitLayout(result, 'b:isoline:0:slope:rise:a~b').pipe3d).toBeUndefined();
    expect(explicitLayout(result, 'plain-text').pipe3d).toBeUndefined();
    for (const id of ['b:isoline:0:slope:mark:a~b', 'b:isoline:0:slope:rise:a~b', 'b:isoline:4:skew:x-text', 'b:isoline:4:skew:x']) {
      expect(explicitLayout(result, id).lod).toEqual({ tier: 'detail' });
    }
    for (const id of ['plain-aid', 'plain-text']) {
      expect(explicitLayout(result, id).lod).toBeUndefined();
    }
  });

  it('declutters an installation angle and its two direction notes as one group', () => {
    const data = fixtureData();
    const angle = data.primitives.find(primitive => primitive.kind === 'angle_dim')!;
    const result = mbdV2ToExternalRecords({
      ...data,
      primitives: [
        { ...angle, id: 'b:isoline:0:angle:m:0' },
        { kind: 'aid_text', id: 'b:isoline:0:angle:m:0:dirtext1', text: '-X', position: [0, 0, 0] },
        { kind: 'aid_text', id: 'b:isoline:0:angle:m:0:dirtext2', text: '-X 44.5° Y', position: [0, 0, 0] },
        { kind: 'aid_text', id: 'plain-text', text: 'EL +1', position: [0, 0, 0] },
      ],
    });
    for (const id of ['b:isoline:0:angle:m:0', 'b:isoline:0:angle:m:0:dirtext1', 'b:isoline:0:angle:m:0:dirtext2']) {
      expect(explicitLayout(result, id).declutter).toEqual({ rank: 500, group: 'b:isoline:0:angle:m:0', movable: true });
      // The value and its notes only stand apart near true scale: the whole group is close-up detail.
      expect(explicitLayout(result, id).lod).toEqual({ tier: 'detail' });
    }
    expect(explicitLayout(result, 'plain-text').declutter).toBeUndefined();
    expect(explicitLayout(result, 'plain-text').lod).toBeUndefined();
  });

  it('assembles weld and slope symbols from kernel primitives (ADR 0042)', () => {
    const result = mbdV2ToExternalRecords(fixtureData());

    const shop = explicitLayout(result, 'weld-shop-1');
    expect(shop.markers).toEqual([
      { at: [0.3, 0, 0], shape: 'circle', radiusPx: 5 },
    ]);

    const field = explicitLayout(result, 'weld-field-2');
    expect(field.markers).toEqual([
      { at: [0.9, 0, 0], shape: 'circle', radiusPx: 5 },
      { at: [0.9, 0, 0], shape: 'cross', radiusPx: 5 },
    ]);
    // Fixture ids carry no WELD refno: probed plainly by the inspection pass.
    expect(shop.subject).toBeUndefined();
    expect(field.subject).toBeUndefined();

    const slope = explicitLayout(result, 'slope-1');
    expect(slope.formattedLabel).toBe('i=1.0%');
    expect(slope.lines).toHaveLength(1);
    expect(slope.arrowLines).toHaveLength(2);

    const aidLine = explicitLayout(result, 'aid-line-1');
    expect(aidLine.lines[0]).toMatchObject({ style: 'dash-dot' });

    const aidPoint = explicitLayout(result, 'aid-point-1');
    expect(aidPoint.markers).toEqual([
      { at: [0.5, 0, 0], shape: 'cross' },
    ]);
  });

  it('skips duplicate primitive ids instead of throwing downstream', () => {
    const data = fixtureData();
    const duplicated: MbdV2PipeData = {
      ...data,
      primitives: [
        data.primitives[0]!,
        data.primitives[0]!,
      ],
    };

    const result = mbdV2ToExternalRecords(duplicated);

    expect(result.records).toHaveLength(1);
    expect(result.skipped).toEqual([
      {
        id: 'dim-segment-1',
        reason: 'Duplicate primitive id within MBD payload',
      },
    ]);
  });

  it('carries the group cheight into every record as a Design Space text height', () => {
    const parsed = parseMbdV2PipeData(cliLinearFixture);
    if (!parsed.ok) throw new Error(parsed.error);
    // source_mm payload with S(0.001): 27 mm → 0.027 m on every record (S2).
    const withCheight = mbdV2ToExternalRecords({
      ...parsed.data,
      meta: { ...parsed.data.meta, cheight_mm: 27 },
    });
    expect(withCheight.records).not.toHaveLength(0);
    for (const record of withCheight.records) {
      expect((record.layout as ExplicitLayoutInput).textHeightM).toBeCloseTo(0.027, 12);
    }

    // No cheight (or null): the kernel keeps its fixed text height.
    const withoutCheight = mbdV2ToExternalRecords({
      ...parsed.data,
      meta: { ...parsed.data.meta, cheight_mm: null },
    });
    for (const record of withoutCheight.records) {
      expect((record.layout as ExplicitLayoutInput).textHeightM).toBeUndefined();
    }

    // design_m payload still declares the height in millimetres.
    const designSpace = mbdV2ToExternalRecords({
      ...fixtureData(),
      meta: { geometry_space: 'design_m', notes: [], cheight_mm: 27 },
    });
    expect((designSpace.records[0]!.layout as ExplicitLayoutInput).textHeightM)
      .toBeCloseTo(0.027, 12);
  });

  it('lets a single aid_text override the group text height with its own', () => {
    const parsed = parseMbdV2PipeData(cliLinearFixture);
    if (!parsed.ok) throw new Error(parsed.error);
    // source_mm payload with S(0.001): 12.5 mm → 0.0125 m, 27 mm → 0.027 m.
    const result = mbdV2ToExternalRecords({
      ...parsed.data,
      primitives: [
        { kind: 'aid_text', id: 'dir-text', text: 'A:0', position: [0, 0, 0], text_height_mm: 12.5 },
        { kind: 'aid_text', id: 'plain-text', text: 'EL +1', position: [0, 0, 0] },
      ],
      meta: { ...parsed.data.meta, cheight_mm: 27 },
    });

    // The declared height wins over the group height, per record.
    expect(explicitLayout(result, 'dir-text').textHeightM).toBeCloseTo(0.0125, 12);
    // A record without its own height keeps following the group (regression).
    expect(explicitLayout(result, 'plain-text').textHeightM).toBeCloseTo(0.027, 12);
    // Different heights in one payload prove the override is per record.
    expect(explicitLayout(result, 'dir-text').textHeightM)
      .not.toBe(explicitLayout(result, 'plain-text').textHeightM);
  });

  it('keeps the group text height when no aid_text declares its own', () => {
    const parsed = parseMbdV2PipeData(cliLinearFixture);
    if (!parsed.ok) throw new Error(parsed.error);
    const result = mbdV2ToExternalRecords({
      ...parsed.data,
      primitives: [
        { kind: 'aid_text', id: 'plain-text', text: 'EL +1', position: [0, 0, 0] },
      ],
      meta: { ...parsed.data.meta, cheight_mm: 27 },
    });

    expect(explicitLayout(result, 'plain-text').textHeightM).toBeCloseTo(0.027, 12);

    // Without a group height there is still nothing to hang (unchanged).
    const withoutGroup = mbdV2ToExternalRecords({
      ...parsed.data,
      primitives: [
        { kind: 'aid_text', id: 'plain-text', text: 'EL +1', position: [0, 0, 0] },
      ],
      meta: { ...parsed.data.meta, cheight_mm: null },
    });
    expect(explicitLayout(withoutGroup, 'plain-text').textHeightM).toBeUndefined();
  });

  describe('envelope fields (#103 M1-3)', () => {
    function envelopeData(): MbdV2PipeData {
      const parsed = parseMbdV2PipeData(envelopeFieldsFixture, { strict: true });
      if (!parsed.ok) throw new Error(parsed.error);
      return parsed.data;
    }
    const SEG_0 = '24383_91813:chain:0:seg:0';
    const SEG_1 = '24383_91813:chain:0:seg:1';
    const PIPE_TAG = '24383_91813:tag:pipe:24383_91816';
    const PLATE_TEXT = '24383_91813:plate:24383_91817:thickness';
    const ANGLE = '24383_91813:angle:24383_91818';
    const ANGLE_IN_PLANE = '24383_91813:angle:24383_91819';
    const SLOPE = '24383_91813:slope:24383_91816';

    it('preserves the source category, chain and segment order including zero', () => {
      const result = mbdV2ToExternalRecords(envelopeData());

      // The leader travels inside its label's record, as on pipe payloads.
      expect(result.records.map(record => record.id))
        .toEqual([SEG_0, SEG_1, PIPE_TAG, PLATE_TEXT, ANGLE, ANGLE_IN_PLANE, SLOPE]);
      expect(result.skipped).toEqual([]);
      const record = (id: string) => result.records.find(item => item.id === id)!;
      expect(record(SEG_0)).toMatchObject({ mbdFunction: '一级尺寸', chainId: '24383_91813:chain:0', chainSeq: 0 });
      expect(record(PIPE_TAG)).toMatchObject({ mbdFunction: '管道信息' });
      expect(record(ANGLE)).toMatchObject({ mbdFunction: '二级尺寸' });
      expect(record(ANGLE_IN_PLANE)).toMatchObject({ mbdFunction: '二级尺寸' });
      // Both segments of the chain share its id; the second declares no category.
      expect(record(SEG_1).chainId).toBe('24383_91813:chain:0');
      expect(record(SEG_1).chainSeq).toBe(1);
      // Nothing undeclared shows up, not even as an `undefined` key.
      for (const id of [SEG_1, PLATE_TEXT, SLOPE]) expect(record(id)).not.toHaveProperty('mbdFunction');
      for (const id of [PIPE_TAG, PLATE_TEXT, ANGLE, ANGLE_IN_PLANE, SLOPE]) {
        expect(record(id)).not.toHaveProperty('chainId');
        expect(record(id)).not.toHaveProperty('chainSeq');
      }
    });

    it('takes a declared text_height_mm before the payload-wide group height', () => {
      // source_mm with S(0.001); meta.cheight_mm 25 → 0.025 m for every record without its own height.
      const result = mbdV2ToExternalRecords(envelopeData());
      const height = (id: string) => explicitLayout(result, id).textHeightM;

      expect(height(SEG_0)).toBeCloseTo(0.02, 12);
      expect(height(PIPE_TAG)).toBeCloseTo(0.018, 12);
      expect(height(ANGLE)).toBeCloseTo(0.015, 12);
      expect(height(ANGLE_IN_PLANE)).toBeCloseTo(0.015, 12);
      expect(height(SLOPE)).toBeCloseTo(0.0125, 12);
      expect(height(SEG_1)).toBeCloseTo(0.025, 12);
      expect(height(PLATE_TEXT)).toBeCloseTo(0.025, 12);
    });

    it('puts a declared text_height_mm above the isoline height without moving the 3D rows', () => {
      const parsed = parseMbdV2PipeData(cliLinearFixture);
      if (!parsed.ok) throw new Error(parsed.error);
      // A support package: a pipe package reads the primitive layer from aid_text only (below).
      const source = parsed.data.primitives[0]!;
      if (source.kind !== 'linear_dim') throw new Error('linear_dim fixture missing');
      // 532.4 mm extension lines over isoline 0's 500 mm surface: two 1.2·13.5 mm
      // row steps out (the T4.2 / T4.6 case above). Read with a 40 mm step it
      // would round to row 1.
      const outerRow = {
        ...source,
        sub_kind: 'main',
        isoline_idx: 0,
        start: [0, -532.4, 0] as const,
        end: [80, -532.4, 0] as const,
        label_anchor: [40, -532.4, 0] as const,
        extension_lines: [
          { from: [0, 0, 0] as const, to: [0, -532.4, 0] as const },
          { from: [80, 0, 0] as const, to: [80, -532.4, 0] as const },
        ],
      };
      const tag = { kind: 'label' as const, text: 'X 1', position: [40, -500, 0] as const, isoline_idx: 0 };
      const result = mbdV2ToExternalRecords({
        ...parsed.data,
        annotation_type: 'em4_supp',
        meta: {
          ...parsed.data.meta,
          cheight_mm: 27,
          isolines: [{ index: 0, members: ['24381_145018'], cheight_mm: 13.5, od_mm: 500 }],
        },
        primitives: [
          { ...source, isoline_idx: 0 },
          { ...outerRow, id: 'outer-group' },
          { ...outerRow, id: 'outer-own', text_height_mm: 40 },
          { ...tag, id: 'tag-group' },
          { ...tag, id: 'tag-own', text_height_mm: 40 },
        ],
      });

      expect(explicitLayout(result, 'outer-group').textHeightM).toBeCloseTo(0.0135, 12);
      expect(explicitLayout(result, 'outer-own').textHeightM).toBeCloseTo(0.04, 12);
      // The rows are the solver's group spacing, whatever the text declares.
      expect(explicitLayout(result, 'outer-group').dimension3d!.row).toBe(2);
      expect(explicitLayout(result, 'outer-own').dimension3d!.row).toBe(2);
      expect(explicitLayout(result, 'tag-group').textHeightM).toBeCloseTo(0.0135, 12);
      expect(explicitLayout(result, 'tag-own').textHeightM).toBeCloseTo(0.04, 12);
    });

    it('leaves a live pipe payload without the new record fields and on its group height', () => {
      const parsed = parseMbdV2PipeData(liveIsodimFixture);
      if (!parsed.ok) throw new Error(parsed.error);
      const result = mbdV2ToExternalRecords(parsed.data);

      expect(result.skipped).toEqual([]);
      expect(result.records).toHaveLength(63);
      for (const record of result.records) {
        expect(record).not.toHaveProperty('mbdFunction');
        expect(record).not.toHaveProperty('chainId');
        // meta.cheight_mm 27 through S(0.001); no primitive declares its own height.
        expect((record.layout as ExplicitLayoutInput).textHeightM).toBeCloseTo(0.027, 12);
      }
    });

    /** The primitive with its own text height, on the kinds the contract defines one for. */
    const withTextHeight = (primitive: MbdPrimitive, millimetres: number): MbdPrimitive => {
      switch (primitive.kind) {
        case 'linear_dim':
        case 'angle_dim':
        case 'label':
        case 'aid_text':
        case 'slope_mark':
          return { ...primitive, text_height_mm: millimetres };
        default:
          return primitive;
      }
    };

    it('reads a pipe package\'s own text heights from aid_text only (ADR 0071)', () => {
      // design_m, meta.cheight_mm 100 → 0.1 m for the group; 40 mm → 0.04 m declared.
      const data = fixtureData();
      const primitives = data.primitives.map(primitive => withTextHeight(primitive, 40));
      const heightsIn = (annotationType?: MbdV2AnnotationType) => {
        const result = mbdV2ToExternalRecords({
          ...data,
          ...(annotationType ? { annotation_type: annotationType } : {}),
          primitives,
        });
        expect(result.skipped).toEqual([]);
        return (id: string) => explicitLayout(result, id).textHeightM;
      };
      const ownHeightIds = ['dim-segment-1', 'dim-ref-2', 'angle-1', 'label-1', 'slope-1'];

      for (const annotationType of [undefined, 'em4_pipe', 'em9_pipe'] as const) {
        const height = heightsIn(annotationType);
        // The installation-angle direction notes keep their half height.
        expect(height('aid-text-1'), `${annotationType} aid-text-1`).toBeCloseTo(0.04, 12);
        for (const id of ownHeightIds) expect(height(id), `${annotationType} ${id}`).toBeCloseTo(0.1, 12);
      }
      for (const annotationType of ['em4_supp', 'civil', 'em4_equi'] as const) {
        const height = heightsIn(annotationType);
        for (const id of [...ownHeightIds, 'aid-text-1']) {
          expect(height(id), `${annotationType} ${id}`).toBeCloseTo(0.04, 12);
        }
      }
    });

    /**
     * CT-9：求解器给管道图元补齐信封字段——PML FUNCTION、LINDIM 尺寸链与归属节点、逐图元字高（管道名称
     * 3 倍直段字高，其余就是直段字高）——之后，管道包的记录除透传的链号与段序外逐条不变：字高、LOD、
     * 摆位、文字都原样，类别也不进记录（面板照旧按直段分组）。
     */
    it('maps a pipe payload stamped with every envelope field exactly like the bare one (CT-9)', () => {
      const parsed = parseMbdV2PipeData(liveIsodimFixture);
      if (!parsed.ok) throw new Error(parsed.error);
      const live = parsed.data;
      const isolineOf = (id: string): number | undefined => {
        const match = /:isoline:(\d+):/.exec(id);
        return match ? Number(match[1]) : undefined;
      };
      // The capture predates the isoline table; the solver's current shape carries one,
      // here with isoline heights apart from the payload-wide 27 mm.
      const tabled: MbdV2PipeData = {
        ...live,
        meta: {
          ...live.meta,
          isolines: Array.from({ length: 11 }, (_, index) => ({
            index, members: [], cheight_mm: 20 + index, od_mm: 114.3,
          })),
        },
        primitives: live.primitives.map((primitive) => {
          const index = isolineOf(primitive.id);
          return index === undefined ? primitive : { ...primitive, isoline_idx: index };
        }),
      };
      // EM4PIPE values of the plant-mbd field dictionary, by each primitive's plant-mbd id.
      const functionRules: readonly (readonly [RegExp, string])[] = [
        [/:(?:main|atta):/, '尺寸'],
        [/:skew:/, '尺寸'],
        [/:slope:/, '坡度'],
        [/:tag:connection:/, '连接信息'],
        [/:tag:elbo:/, '弯头信息'],
        [/:tag:name:/, '位号'],
        [/:tag:branch-name/, '管道名称'],
      ];
      const stamp = (data: MbdV2PipeData): MbdV2PipeData => {
        const payloadHeight = data.meta.cheight_mm;
        if (typeof payloadHeight !== 'number') throw new Error('payload cheight missing');
        const isolineHeights = new Map((data.meta.isolines ?? []).map(isoline => [isoline.index, isoline.cheight_mm]));
        const chainSeqs = new Map<string, number>();
        return {
          ...data,
          primitives: data.primitives.map((primitive) => {
            const rule = functionRules.find(([pattern]) => pattern.test(primitive.id));
            if (!rule) throw new Error(`no pipe function for ${primitive.id}`);
            const chainId = `${data.branch_refno}:chain:${isolineOf(primitive.id) ?? 'bran'}`;
            const chainSeq = chainSeqs.get(chainId) ?? 0;
            chainSeqs.set(chainId, chainSeq + 1);
            const isolineHeight = (primitive.isoline_idx === undefined
              ? undefined
              : isolineHeights.get(primitive.isoline_idx)) ?? payloadHeight;
            return withTextHeight({
              ...primitive,
              function: rule[1],
              chain_id: chainId,
              chain_seq: chainSeq,
              node_refnos: (primitive.id.match(/\d+_\d+/g) ?? []).slice(1),
            }, rule[1] === '管道名称' ? 3 * isolineHeight : isolineHeight);
          }),
        };
      };

      for (const base of [live, tabled]) {
        const bare = mbdV2ToExternalRecords(base);
        expect(bare.skipped).toEqual([]);
        const stamped = stamp(base);
        // Every stamped field is legal, strict mode included.
        expect(parseMbdV2PipeData(stamped, { strict: true }).ok).toBe(true);
        for (const annotationType of [undefined, 'em4_pipe', 'em9_pipe'] as const) {
          const result = mbdV2ToExternalRecords({
            ...stamped,
            ...(annotationType ? { annotation_type: annotationType } : {}),
          });
          expect(result.skipped).toEqual([]);
          // Chain metadata survives, but does not alter grouping or geometry.
          expect(result.records.every(record => record.chainId?.startsWith('24381_145018:chain:'))).toBe(true);
          expect(result.records.some(record => 'mbdFunction' in record)).toBe(false);
          expect(
            result.records.map(({ chainId: _chainId, chainSeq: _chainSeq, mbd: _mbd, ...record }) => record),
            `${base === tabled ? 'tabled' : 'live'} / ${annotationType}`,
          ).toStrictEqual(bare.records.map(({ mbd: _mbd, ...record }) => record));
        }
      }

      // Not vacuous: the tabled records do follow their isoline (24 mm on isoline 4), and the
      // same stamp in a support package takes the name's own height and the categories.
      expect(explicitLayout(mbdV2ToExternalRecords(tabled), '24381_145018:isoline:4:main:24381_145023--24381_145025')
        .textHeightM).toBeCloseTo(0.024, 12);
      const asSupport = mbdV2ToExternalRecords({ ...stamp(live), annotation_type: 'em4_supp' });
      expect(explicitLayout(asSupport, '24381_145018:tag:branch-name').textHeightM).toBeCloseTo(0.081, 12);
      expect(asSupport.records.every(record => record.mbdFunction !== undefined)).toBe(true);
    });
  });

  /**
   * #103 CT-15：`angle_dim` 带文字平面（`text_dir` / `text_up`）时，平贴呈现（`mbd_3d=0`）按它排角度字——
   * 沿 `text_dir`、多行沿 `text_up` 叠放；缺省三维呈现靠 `label3d` 仍沿弧写一整行，与不带文字平面时相同。
   */
  describe('angle text plane (#103 CT-15)', () => {
    const expectVec3Close = (
      actual: readonly [number, number, number] | undefined,
      expected: readonly [number, number, number],
    ): void => {
      expect(actual).toBeDefined();
      expect(actual![0]).toBeCloseTo(expected[0], 9);
      expect(actual![1]).toBeCloseTo(expected[1], 9);
      expect(actual![2]).toBeCloseTo(expected[2], 9);
    };
    // In the XY plane the test camera faces: +X sweeping 90° towards +Y, so the
    // arc runs along (−1, 1, 0)/√2 at mid-sweep.
    const angle = (
      id: string,
      overrides: Partial<Pick<MbdV2AngleDim, 'text' | 'text_dir' | 'text_up'>> = {},
    ): MbdV2AngleDim => ({
      kind: 'angle_dim',
      id,
      text: '30°',
      center: [0.5, 0.5, 0],
      x_axis: [1, 0, 0],
      normal: [0, 0, 1],
      radius: 0.2,
      start_angle_deg: 0,
      sweep_angle_deg: 90,
      leg_lines: [],
      label_anchor: [0.6, 0.6, 0],
      ...overrides,
    });
    const ALONG_ARC = [-Math.SQRT1_2, Math.SQRT1_2, 0] as const;
    const mapped = (primitives: MbdV2PipeData['primitives']) => mbdV2ToExternalRecords({
      ...fixtureData(),
      meta: { geometry_space: 'design_m', notes: [] },
      primitives,
    });

    it('lays the value out along text_dir, stacks it along text_up and keeps the arc run for 3D', () => {
      const result = mapped([
        angle('both', { text: '30°\nA', text_dir: [1, 0, 0], text_up: [0, 1, 0] }),
        angle('dir-only', { text_dir: [2, 0, 0] }),
        angle('up-only', { text: '30°\nA', text_up: [0, 1, 0] }),
      ]);
      expect(result.skipped).toEqual([]);

      const both = explicitLayout(result, 'both');
      expect(both.formattedLabel).toBe('30°');
      expectVec3Close(both.labelAlong, [1, 0, 0]);
      expect(both.labelBlock?.rows).toEqual(['A']);
      expectVec3Close(both.labelBlock?.up, [0, 1, 0]);
      // The 3D run is the label as it was before the plane: the whole text along the arc.
      expect(both.label3d?.text).toBe('30°\nA');
      expectVec3Close(both.label3d?.along, ALONG_ARC);

      const dirOnly = explicitLayout(result, 'dir-only');
      expect(dirOnly.formattedLabel).toBe('30°');
      expectVec3Close(dirOnly.labelAlong, [1, 0, 0]);
      expect(dirOnly).not.toHaveProperty('labelBlock');
      expect(dirOnly.label3d?.text).toBe('30°');

      // No baseline declared: the value keeps running along the arc, and the
      // rows step along text_up squared against it (radially out at mid-sweep).
      const upOnly = explicitLayout(result, 'up-only');
      expectVec3Close(upOnly.labelAlong, ALONG_ARC);
      expectVec3Close(upOnly.labelBlock?.up, [Math.SQRT1_2, Math.SQRT1_2, 0]);
      expectVec3Close(upOnly.label3d?.along, ALONG_ARC);
    });

    it('reads the fixture angle\'s text plane in the vertical XZ plane (envelope-fields.json)', () => {
      const parsed = parseMbdV2PipeData(envelopeFieldsFixture, { strict: true });
      if (!parsed.ok) throw new Error(parsed.error);
      const result = mbdV2ToExternalRecords(parsed.data);
      const inPlane = explicitLayout(result, '24383_91813:angle:24383_91819');

      expect(inPlane.formattedLabel).toBe('30°');
      expectVec3Close(inPlane.labelAlong, [1, 0, 0]);
      expect(inPlane).not.toHaveProperty('labelBlock');
      // 30° from +X towards +Z about −Y: the arc runs along (−sin 15°, 0, cos 15°) at mid-sweep.
      expect(inPlane.label3d?.text).toBe('30°');
      expectVec3Close(inPlane.label3d?.along, [-Math.sin(Math.PI / 12), 0, Math.cos(Math.PI / 12)]);
      // The fixture's other angle declares no plane: one run along its arc, as before.
      expect(explicitLayout(result, '24383_91813:angle:24383_91818')).not.toHaveProperty('label3d');
    });

    it('draws the default 3D value as without a plane, and in the plane once mbd_3d=0 strips label3d', () => {
      const context = {
        projector: createTestProjector(),
        font: createTestFont(),
        theme: SOLVESPACE_DIMENSION_THEME,
        format: DEFAULT_DIMENSION_FORMAT,
      };
      const layoutOf = (record: ExternalDimensionRecord): LayoutResult =>
        layoutViewport([normalizeExternalDimension(record)], context, new Map()).layouts[0]!;
      const glyphRuns = (layout: LayoutResult): ScreenGlyphRun[] => layout.primitives.filter(
        (primitive): primitive is ScreenGlyphRun => primitive.kind === 'glyph-run',
      );
      const plain = mapped([angle('angle')]).records[0]!;
      const planar = mapped([angle('angle', { text_dir: [1, 0, 0], text_up: [0, 1, 0] })]).records[0]!;

      // Default presentation: the very layout of the angle without a plane, its
      // value along the arc (45° on screen).
      expect(layoutOf(planar)).toEqual(layoutOf(plain));
      const arcRuns = glyphRuns(layoutOf(planar));
      expect(arcRuns.map(run => run.text)).toEqual(['30°']);
      expect(Math.abs(Math.abs(arcRuns[0]!.rotationRad ?? 0) - Math.PI / 4)).toBeLessThan(1e-9);

      // `mbd_3d=0` strips `label3d` (useMbdExternalSync): the value reads level, along text_dir.
      const { label3d: _label3d, ...flat } = planar.layout as ExplicitLayoutInput;
      const flatRuns = glyphRuns(layoutOf({ ...planar, layout: flat }));
      expect(flatRuns.map(run => run.text)).toEqual(['30°']);
      expect(Math.abs(flatRuns[0]!.rotationRad ?? 0)).toBeLessThan(1e-9);
    });
  });

  it('tags linear dimensions with level-of-detail hints from sub_kind', () => {
    const parsed = parseMbdV2PipeData(cliLinearFixture);
    if (!parsed.ok) throw new Error(parsed.error);
    const source = parsed.data.primitives[0]!;
    if (source.kind !== 'linear_dim') throw new Error('linear_dim fixture missing');
    const result = mbdV2ToExternalRecords({
      ...parsed.data,
      annotation_type: 'em4_pipe',
      meta: { ...parsed.data.meta, cheight_mm: 27 },
      primitives: [
        { ...source, id: 'main-1', sub_kind: 'main' },
        { ...source, id: 'atta-1', sub_kind: 'atta' },
        { ...source, id: 'small-1', sub_kind: 'small' },
        { kind: 'label', id: 'tag-1', text: 'PIPE', position: [0, 0, 0] },
      ],
    });

    // Main running dimensions: primary, hidden only when too short to read.
    expect(explicitLayout(result, 'main-1').lod).toEqual({ tier: 'primary', hideShort: true });
    // ATTA sub-dimensions drop out on a plant-wide view.
    expect(explicitLayout(result, 'atta-1').lod).toEqual({ tier: 'secondary', hideShort: true });
    expect(explicitLayout(result, 'atta-1').pipe3d).toBe('dimension');
    expect(explicitLayout(result, 'atta-1').pipeAttaOnly).toBeUndefined();
    const supports = mbdV2ToExternalRecords({
      ...parsed.data,
      annotation_type: 'em4_pipe',
      meta: { ...parsed.data.meta, cheight_mm: 27 },
      primitives: [
        { ...source, id: 'support-1', sub_kind: 'atta' },
        { ...source, id: 'support-2', sub_kind: 'atta' },
        { kind: 'label', id: 'tag-1', text: 'PIPE', position: [0, 0, 0] },
      ],
    });
    for (const id of ['support-1', 'support-2']) {
      expect(explicitLayout(supports, id)).toMatchObject({
        pipeAttaOnly: true, pipe3d: 'dimension', lod: { tier: 'secondary', hideShort: true },
      });
    }
    expect(explicitLayout(supports, 'tag-1').pipeAttaOnly).toBeUndefined();
    // Small dims already carry their text outside the line: never hide them for length.
    expect(explicitLayout(result, 'small-1').lod).toEqual({ tier: 'primary', hideShort: false });
    // Non-dimension primitives carry no LOD hint (the kind filter handles them).
    expect(explicitLayout(result, 'tag-1').lod).toBeUndefined();
  });

  describe('non-pipe level of detail from the PML function (#103)', () => {
    const kernelContext = (pixelsPerMetre = 100) => ({
      projector: createTestProjector(pixelsPerMetre),
      font: createTestFont(),
      theme: SOLVESPACE_DIMENSION_THEME,
      format: DEFAULT_DIMENSION_FORMAT,
    });
    const dimension = (id: string, mbdFunction: string) => ({
      kind: 'linear_dim' as const,
      id,
      function: mbdFunction,
      start: [0, 0, 0] as const,
      end: [1, 0, 0] as const,
      text: '1000',
      extension_lines: [],
      arrow_lines: [],
      label_anchor: [0.5, 0, 0] as const,
    });

    it('gives equipment records the tier of their function, the leader travelling with its label', () => {
      const data = fixtureData();
      const angle = data.primitives.find(primitive => primitive.kind === 'angle_dim')!;
      const result = mbdV2ToExternalRecords({
        ...data,
        annotation_type: 'em4_equi',
        primitives: [
          { kind: 'label', id: 'e:equi:name', function: '设备信息', text: 'P-101', position: [0, 1, 0] },
          { kind: 'leader_line', id: 'e:equi:name:leader', function: '设备信息', start: [0, 1, 0], end: [0, 0, 0] },
          { kind: 'label', id: 'e:equi:coords', function: '设备坐标', text: 'X +2000\nY +3000\nPE +1000', position: [0, 2, 0] },
          { kind: 'label', id: 'e:locate:ns:civil', function: '定位墙体', text: 'W101', position: [3, 0, 0] },
          { kind: 'label', id: 'e:locate:floor:civil:el', function: '楼板标高', text: 'EL. 0.500m', position: [0, -1, 0] },
          { ...dimension('e:locate:ns', '定位尺寸'), end: [3, 0, 0], label_anchor: [1.5, 0, 0] },
          { kind: 'aid_text', id: 'e:locate:ns:dirtext', function: '标注方向', text: 'N 2.00453 W', position: [1.5, 0.2, 0] },
          { ...angle, id: 'e:equi:rotation', function: '偏转角度' },
          { kind: 'aid_text', id: 'e:equi:rotation:dirtext1', function: '偏转角度', text: 'Y84.3°X', position: [0.2, 0.2, 0] },
          { kind: 'aid_line', id: 'e:equi:rotation:axis', function: '偏转角度', start: [0, 0, 0], end: [0, 0.5, 0] },
          // Outside this type's vocabulary (a pipe value), and no function at all: primary, as before.
          { kind: 'label', id: 'e:manual', function: '连接信息', text: 'PE +1', position: [5, 0, 0] },
          { kind: 'label', id: 'e:plain', text: 'NOTE', position: [6, 0, 0] },
        ],
      });
      expect(result.skipped).toEqual([]);
      const lod = (id: string) => explicitLayout(result, id).lod;

      // Identity: always drawn; the leader travels inside its label's record.
      expect(lod('e:equi:name')).toBeUndefined();
      expect(result.records.some(record => record.id === 'e:equi:name:leader')).toBe(false);
      expect(explicitLayout(result, 'e:equi:name').lines).toEqual([{ from: [0, 1, 0], to: [0, 0, 0], part: 'leader' }]);
      // Mid range: the coordinate block, the wall name, the floor elevation.
      for (const id of ['e:equi:coords', 'e:locate:ns:civil', 'e:locate:floor:civil:el']) {
        expect(lod(id), id).toEqual({ tier: 'secondary' });
      }
      // The locating dimension stays a primary chain and keeps its short-line rule.
      expect(lod('e:locate:ns')).toEqual({ tier: 'primary', hideShort: true });
      // Close-up: the direction note and the whole rotation group, still one declutter group.
      for (const id of ['e:locate:ns:dirtext', 'e:equi:rotation', 'e:equi:rotation:dirtext1', 'e:equi:rotation:axis']) {
        expect(lod(id), id).toEqual({ tier: 'detail' });
      }
      expect(explicitLayout(result, 'e:equi:rotation:dirtext1').declutter)
        .toEqual({ rank: 500, group: 'e:equi:rotation', movable: true });
      expect(explicitLayout(result, 'e:locate:ns:dirtext').declutter)
        .toEqual({ rank: 0, parentId: 'e:locate:ns' });
      expect(lod('e:manual')).toBeUndefined();
      expect(lod('e:plain')).toBeUndefined();
    });

    it('splits the civil 尺寸标注 by kind and gives support, wall and floor records their tiers', () => {
      const data = fixtureData();
      const angle = data.primitives.find(primitive => primitive.kind === 'angle_dim')!;
      const civil = mbdV2ToExternalRecords({
        ...data,
        annotation_type: 'civil',
        primitives: [
          dimension('c:edge:0:g0:0', '尺寸标注'),
          { kind: 'label', id: 'c:member:m1:xdis:A', function: '尺寸标注', text: '315', position: [0, 1, 0] },
          { kind: 'leader_line', id: 'c:member:m1:xdis:A:leader', function: '尺寸标注', start: [0, 1, 0], end: [0, 0.5, 0] },
          dimension('c:member:m1:dim:A:0:g0:0', '孔洞尺寸'),
          { kind: 'label', id: 'c:name:A', function: '名称', text: 'W41', position: [2, 0, 0] },
          { kind: 'label', id: 'c:thick:A', function: '厚度', text: '300', position: [3, 0, 0] },
          { kind: 'aid_circle', id: 'c:thick:A:circle1', function: '厚度', center: [3, 0, 0], normal: [0, 0, 1], radius: 0.1 },
          { kind: 'aid_line', id: 'c:origin:A:x', function: '局部坐标系', start: [4, 0, 0], end: [4.5, 0, 0] },
          // A leader with no label of its own in the payload: its own record, its function's tier.
          { kind: 'leader_line', id: 'c:el:A:bottom:leader', function: '标高', start: [5, 1, 0], end: [5, 0, 0] },
        ],
      });
      expect(civil.skipped).toEqual([]);
      const lod = (id: string) => explicitLayout(civil, id).lod;
      expect(lod('c:edge:0:g0:0')).toEqual({ tier: 'primary', hideShort: true });
      expect(lod('c:member:m1:xdis:A')).toEqual({ tier: 'detail' });
      expect(civil.records.some(record => record.id === 'c:member:m1:xdis:A:leader')).toBe(false);
      expect(lod('c:member:m1:dim:A:0:g0:0')).toEqual({ tier: 'detail', hideShort: true });
      expect(lod('c:name:A')).toBeUndefined();
      expect(lod('c:thick:A')).toEqual({ tier: 'secondary' });
      expect(lod('c:thick:A:circle1')).toEqual({ tier: 'secondary' });
      expect(lod('c:origin:A:x')).toEqual({ tier: 'detail' });
      expect(lod('c:el:A:bottom:leader')).toEqual({ tier: 'secondary' });

      const support = mbdV2ToExternalRecords({
        ...data,
        annotation_type: 'em4_supp',
        primitives: [
          dimension('s:dim:0:0:0', '二级尺寸'),
          { ...dimension('s:dim:1:0:0', '一级尺寸'), sub_kind: 'small' },
          { ...angle, id: 's:angle:0', function: '螺栓孔角度' },
          { kind: 'aid_text', id: 's:dim:7:0:0:plus', function: '调整焊附加长度', text: ' +50', position: [0.5, 0.1, 0] },
        ],
      });
      expect(explicitLayout(support, 's:dim:0:0:0').lod).toEqual({ tier: 'secondary', hideShort: true });
      expect(explicitLayout(support, 's:dim:1:0:0').lod).toEqual({ tier: 'primary', hideShort: false });
      expect(explicitLayout(support, 's:angle:0').lod).toEqual({ tier: 'secondary' });
      expect(explicitLayout(support, 's:dim:7:0:0:plus').lod).toBeUndefined();

      // The hand-authored envelope fixture (em9_pipe_supp): 二级尺寸 is registered for that type,
      // 管道信息 (an EM4 support value) is not and stays primary.
      const envelope = parseMbdV2PipeData(envelopeFieldsFixture, { strict: true });
      if (!envelope.ok) throw new Error(envelope.error);
      const mapped = mbdV2ToExternalRecords(envelope.data);
      expect(explicitLayout(mapped, '24383_91813:angle:24383_91818').lod).toEqual({ tier: 'secondary' });
      expect(explicitLayout(mapped, '24383_91813:tag:pipe:24383_91816').lod).toBeUndefined();
      expect(explicitLayout(mapped, '24383_91813:chain:0:seg:0').lod).toEqual({ tier: 'primary', hideShort: true });
    });

    it('keeps pipe records on their own tiers byte for byte, whatever function they declare', () => {
      const parsed = parseMbdV2PipeData(liveIsodimFixture);
      if (!parsed.ok) throw new Error(parsed.error);
      const live = parsed.data;
      const layouts = (payload: MbdV2PipeData) =>
        mbdV2ToExternalRecords(payload).records.map(record => record.layout);
      const baseline = layouts(live);
      // The live BRAN has every pipe tier: cards and frames without one, main and ATTA rows,
      // elbow pills, the branch name and the slopes.
      const tiers = new Set(baseline.map(layout => (layout as ExplicitLayoutInput).lod?.tier ?? 'none'));
      expect([...tiers].sort()).toEqual(['detail', 'none', 'primary', 'secondary']);
      for (const stamp of ['偏转角度', '名称', '设备坐标']) {
        const primitives = live.primitives.map(primitive => ({ ...primitive, function: stamp }));
        for (const annotationType of [undefined, 'em4_pipe', 'em9_pipe'] as const) {
          expect(
            layouts({ ...live, primitives, ...(annotationType ? { annotation_type: annotationType } : {}) }),
            `${stamp} / ${annotationType}`,
          ).toStrictEqual(baseline);
        }
      }
      // The same stamp does take effect in a non-pipe package, so the comparison is not vacuous.
      const asEquipment = mbdV2ToExternalRecords({
        ...live,
        annotation_type: 'em4_equi',
        primitives: live.primitives.map(primitive => ({ ...primitive, function: '偏转角度' })),
      });
      expect(asEquipment.records.every(record => (record.layout as ExplicitLayoutInput).lod?.tier === 'detail'))
        .toBe(true);
    });

    it('hides a close-up note on a far view and draws it once its own text reads full size', () => {
      const records = mbdV2ToExternalRecords({
        ...fixtureData(),
        annotation_type: 'em4_equi',
        primitives: [
          { kind: 'label', id: 'e:equi:name', function: '设备信息', text: 'P-101', position: [0, 0.5, 0], text_height_mm: 350 },
          { kind: 'leader_line', id: 'e:equi:name:leader', function: '设备信息', start: [0, 0.5, 0], end: [0, 0, 0] },
          {
            kind: 'label', id: 'e:equi:coords', function: '设备坐标', text: 'X +2000\nY +3000\nPE +1000',
            position: [0.5, 0.5, 0], text_height_mm: 350,
          },
          { kind: 'aid_text', id: 'e:locate:ns:dirtext', function: '标注方向', text: 'N 2 W', position: [-0.5, 0, 0], text_height_mm: 70 },
        ],
      }).records.map(normalizeExternalDimension);
      const layoutAt = (pixelsPerMetre: number) => {
        const { layouts } = layoutViewport(records, kernelContext(pixelsPerMetre), new Map());
        return (id: string) => layouts.find(layout => layout.dimensionId === id)!;
      };
      // 100 px/m: the 70 mm note projects to 7 px and is not drawn blown up to the 11 px floor.
      // The name stays, and so does the coordinate block: the default theme gates `secondary` at 0 px.
      const far = layoutAt(100);
      expect(far('e:locate:ns:dirtext').derived.lodHidden).toBe('detail-far');
      expect(far('e:locate:ns:dirtext').primitives).toEqual([]);
      for (const id of ['e:equi:name', 'e:equi:coords']) {
        expect(far(id).derived.lodHidden, id).toBeUndefined();
        expect(far(id).primitives.length, id).toBeGreaterThan(0);
      }
      // 300 px/m: 21 px, at or above the 18 px close-up gate.
      const near = layoutAt(300);
      expect(near('e:locate:ns:dirtext').derived.lodHidden).toBeUndefined();
      expect(near('e:locate:ns:dirtext').primitives.length).toBeGreaterThan(0);
    });
  });

  it('starts a flat multi-line label\'s leader at the edge of its text block (mbd_3d=0)', () => {
    const result = mbdV2ToExternalRecords({
      ...fixtureData(),
      annotation_type: 'em4_supp',
      primitives: [
        {
          kind: 'label', id: 's:support:label:0', function: '管道信息', text: 'A\nhp\nAhA',
          position: [0, 0.5, 0], text_dir: [1, 0, 0], text_up: [0, 1, 0],
        },
        { kind: 'leader_line', id: 's:support:label:0:leader', function: '管道信息', start: [0, 0.5, 0], end: [0, -0.5, 0] },
      ],
    });
    // `mbd_3d=0` strips the billboard spec; the record keeps the solver's leader from the block centre.
    const { tag: _tag, ...flat } = explicitLayout(result, 's:support:label:0');
    expect(flat.lines).toEqual([{ from: [0, 0.5, 0], to: [0, -0.5, 0], part: 'leader' }]);
    const [layout] = layoutViewport(
      [flat],
      {
        projector: createTestProjector(),
        font: createTestFont(),
        theme: SOLVESPACE_DIMENSION_THEME,
        format: DEFAULT_DIMENSION_FORMAT,
      },
      new Map(),
    ).layouts;
    const leader = layout!.primitives.find(
      (primitive): primitive is ScreenLine => primitive.kind === 'line' && primitive.part === 'leader',
    )!;
    // Block centre (200, 150) straight down to the target (200, 250): the drawn leader starts on
    // the block's box, below the last of the three rows, and still ends on the target.
    const rows = layout!.primitives.filter(
      (primitive): primitive is ScreenGlyphRun => primitive.kind === 'glyph-run',
    );
    expect(rows).toHaveLength(3);
    expect(leader.from[0]).toBeCloseTo(200, 9);
    expect(leader.from[1]).toBeCloseTo(layout!.labelBounds.y + layout!.labelBounds.height, 9);
    for (const { bounds } of rows) expect(leader.from[1]).toBeGreaterThan(bounds.y + bounds.height);
    expect(leader.to).toEqual([200, 250]);
  });

  // plant-mbd 给具名元件名标签的名字行画 PML 位号方框：四条 aid_line `<标签 id>:frame:0..3`
  // （类别「位号」），按 drawframe 在世界坐标里围住求解器字高的名字行。测试相机 100 px/m：
  // 标签位置 [0.5, 0.5, 0] 投到 (250, 150)，引线终点 [0.5, −0.5, 0] 投到 (250, 250)。
  describe('位号 frame (#103)', () => {
    const NAME = 'b:isoline:2:tag:name:V1';
    const CHEIGHT_M = 0.017;
    const position = [0.5, 0.5, 0] as const;
    const payload = (primitives: MbdV2PipeData['primitives']): MbdV2PipeData => ({
      ...fixtureData(),
      meta: { geometry_space: 'design_m', notes: [], cheight_mm: CHEIGHT_M * 1000 },
      primitives,
    });
    const nameTag = {
      kind: 'label' as const, id: NAME, object_refno: 'V1', isoline_idx: 2, text: 'V-1001',
      position, text_dir: [1, 0, 0] as const, text_up: [0, 1, 0] as const,
    };
    const leader = {
      kind: 'leader_line' as const, id: `${NAME}:leader`, object_refno: 'V1', isoline_idx: 2,
      start: position, end: [0.5, -0.5, 0] as const,
    };
    /**
     * The solver's frame round a one-row label at `centre` (plant-mbd `line_frame`): bottom,
     * right, top, left; left / right / bottom ch/10 off the text box, top ch/10 under it.
     */
    const frameLines = (labelId: string, centre: readonly [number, number, number], halfWidth: number) => {
      const left = centre[0] - halfWidth - CHEIGHT_M / 10;
      const right = centre[0] + halfWidth + CHEIGHT_M / 10;
      const bottom = centre[1] - CHEIGHT_M / 2 - CHEIGHT_M / 10;
      const top = bottom + CHEIGHT_M;
      const corners = [[left, bottom], [right, bottom], [right, top], [left, top]] as const;
      return corners.map((corner, k) => ({
        kind: 'aid_line' as const,
        id: `${labelId}:frame:${k}`,
        object_refno: 'V1',
        isoline_idx: 2,
        function: '位号',
        start: [corner[0], corner[1], centre[2]] as const,
        end: [corners[(k + 1) % 4]![0], corners[(k + 1) % 4]![1], centre[2]] as const,
      }));
    };
    const framedTag = [nameTag, leader, ...frameLines(NAME, position, 0.05)];
    const inputsOf = (primitives: MbdV2PipeData['primitives']): ExplicitLayoutInput[] =>
      mbdV2ToExternalRecords(payload(primitives)).records
        .map(record => normalizeExternalDimension(record) as ExplicitLayoutInput);
    const layoutsOf = (inputs: readonly ExplicitLayoutInput[]) => layoutViewport(
      inputs,
      {
        projector: createTestProjector(),
        font: createTestFont(),
        theme: SOLVESPACE_DIMENSION_THEME,
        format: DEFAULT_DIMENSION_FORMAT,
      },
      new Map(),
    ).layouts;

    it('folds the four frame lines into their name tag instead of keeping them as records', () => {
      const result = mbdV2ToExternalRecords(payload([
        ...framedTag,
        // A frame line whose label is not in the payload, and an aid line framing nothing.
        frameLines('b:isoline:3:tag:name:GONE', [2, 0.5, 0], 0.05)[0]!,
        { kind: 'aid_line', id: 'b:isoline:2:flow:0', start: [0, 0, 0], end: [0.1, 0, 0] },
        // A tag the solver does not frame.
        { kind: 'label', id: 'b:isoline:2:tag:elevation:V1', text: 'PE +1500', position: [1, 0.5, 0] },
      ]));
      expect(result.skipped).toEqual([]);
      expect(result.records.map(record => record.id)).toEqual([
        NAME,
        'b:isoline:3:tag:name:GONE:frame:0',
        'b:isoline:2:flow:0',
        'b:isoline:2:tag:elevation:V1',
      ]);
      const name = explicitLayout(result, NAME);
      expect(name.labelFrame).toEqual({ row: 0 });
      // The record keeps only the leader as its flat geometry; the frame is drawn round the text.
      expect(name.lines).toEqual([{ from: [0.5, 0.5, 0], to: [0.5, -0.5, 0], part: 'leader' }]);
      expect(name.tag).toMatchObject({ style: 'frame', subject: 'V1' });
      expect(explicitLayout(result, 'b:isoline:2:tag:elevation:V1')).not.toHaveProperty('labelFrame');
      expect(explicitLayout(result, 'b:isoline:3:tag:name:GONE:frame:0').lines).toHaveLength(1);

      // A payload from before the frames maps as it did.
      const live = parseMbdV2PipeData(liveIsodimFixture);
      if (!live.ok) throw new Error(live.error);
      expect(mbdV2ToExternalRecords(live.data).records.some(record => 'labelFrame' in record.layout))
        .toBe(false);
    });

    it('draws no frame lines in the default 3D presentation: the framed body is the box', () => {
      const [framed] = layoutsOf(inputsOf(framedTag));
      const [unframed] = layoutsOf(inputsOf([nameTag, leader]));
      expect(framed!.derived.tag).toBeDefined();
      expect(framed).toEqual(unframed);
      // One box, the billboard body's border; every other stroke is the leader.
      expect(framed!.scenePrimitives.filter(
        (primitive): primitive is ScenePath => primitive.kind === 'scene-path',
      )).toMatchObject([{ part: 'tag', closed: true, tone: 'tag-frame' }]);
      expect(framed!.scenePrimitives
        .filter((primitive): primitive is SceneLine => primitive.kind === 'scene-line')
        .map(primitive => primitive.part)).toEqual(['leader']);
    });

    it('draws the frame round the name row as drawn in the flat presentation (mbd_3d=0)', () => {
      // `mbd_3d=0` strips the billboard spec. The 17 mm text projects to 1.7 px and draws at the
      // 11 px floor, so a frame at the solver's size would be 1.7 px tall round 11 px text.
      const [layout] = layoutsOf(inputsOf(framedTag).map(({ tag: _tag, ...flat }) => flat));
      const glyph = layout!.primitives.find(
        (primitive): primitive is ScreenGlyphRun => primitive.kind === 'glyph-run',
      )!;
      expect(glyph.capHeightPx).toBe(SOLVESPACE_DIMENSION_THEME.sourceTextHeightMinPx);
      const frames = layout!.primitives.filter(
        (primitive): primitive is ScreenPath => primitive.kind === 'path' && primitive.part === 'tag',
      );
      expect(frames).toHaveLength(1);
      // A tenth of the drawn cap height clear of the drawn glyph box, on every side.
      const clearance = glyph.capHeightPx / 10;
      const { x, y, width, height } = glyph.bounds;
      const expected = [
        [x - clearance, y - clearance],
        [x + width + clearance, y - clearance],
        [x + width + clearance, y + height + clearance],
        [x - clearance, y + height + clearance],
      ];
      frames[0]!.points.forEach((point, index) => {
        expect(point[0]).toBeCloseTo(expected[index]![0]!, 9);
        expect(point[1]).toBeCloseTo(expected[index]![1]!, 9);
      });
      // The leader leaves from the frame's bottom edge and still ends on the pipe; the
      // solver's four lines are not drawn.
      const lines = layout!.primitives.filter(
        (primitive): primitive is ScreenLine => primitive.kind === 'line',
      );
      expect(lines.map(line => line.part)).toEqual(['leader']);
      expect(lines[0]!.from[0]).toBeCloseTo(250, 9);
      expect(lines[0]!.from[1]).toBeCloseTo(y + height + clearance, 9);
      expect(lines[0]!.to).toEqual([250, 250]);
    });
  });

  it('produces records the shared kernel can lay out end to end', () => {
    const result = mbdV2ToExternalRecords(fixtureData());
    const batch = layoutViewport(
      result.records.map(normalizeExternalDimension),
      {
        projector: createTestProjector(),
        font: createTestFont(),
        theme: SOLVESPACE_DIMENSION_THEME,
        format: DEFAULT_DIMENSION_FORMAT,
      },
      new Map(),
    );

    expect(batch.layouts).toHaveLength(result.records.length);
    const weldLayout = batch.layouts.find(
      layout => layout.dimensionId === 'weld-field-2',
    )!;
    // Every MBD record is solver-placed, dimensions included (QW1, 2026-09-12).
    expect(
      batch.layouts.find(layout => layout.dimensionId === 'dim-segment-1')
        ?.labelPinned,
    ).toBe(true);
    expect(weldLayout.labelPinned).toBe(true);
    expect(
      weldLayout.primitives.filter(primitive => primitive.kind === 'marker'),
    ).toHaveLength(2);
  });

  it('carries rs-mbd arrow strokes to the viewport as arrow lines at the legibility floor', () => {
    const parsed = parseMbdV2PipeData(cliLinearFixture);
    if (!parsed.ok) throw new Error(parsed.error);
    const result = mbdV2ToExternalRecords(parsed.data);
    const layout = layoutViewport(
      result.records.map(normalizeExternalDimension),
      {
        // 24 mm wings project to 2.5 px at 100 px/m: well under the floor.
        projector: createTestProjector(),
        font: createTestFont(),
        theme: SOLVESPACE_DIMENSION_THEME,
        format: DEFAULT_DIMENSION_FORMAT,
      },
      new Map(),
    ).layouts.find(
      item => item.dimensionId === 'linear-small-dimension:isoline:0:member:T-SMALL',
    )!;

    const wings = layout.primitives.filter(
      primitive => primitive.kind === 'line' && primitive.part === 'arrow',
    );
    expect(wings).toHaveLength(4);
    for (const wing of wings) {
      if (wing.kind !== 'line') throw new Error('unreachable');
      expect(Math.hypot(wing.to[0] - wing.from[0], wing.to[1] - wing.from[1]))
        .toBeCloseTo(SOLVESPACE_DIMENSION_THEME.arrowLineMinLengthPx, 9);
    }
    // Small dimension: wings open away from the dimension line on both ends
    // (tip x = 200 / 208 px; wing bases lie outside that span).
    expect(wings.filter(wing => wing.kind === 'line' && wing.to[0] < 200)).toHaveLength(2);
    expect(wings.filter(wing => wing.kind === 'line' && wing.to[0] > 208)).toHaveLength(2);
    expect(layout.scenePrimitives.some(primitive => primitive.kind === 'scene-triangle')).toBe(false);
  });

  it('keeps overlapping MBD dimension labels on their solver anchors instead of decluttering them', () => {
    const data = fixtureData();
    const source = data.primitives.find(
      primitive => primitive.kind === 'linear_dim',
    );
    if (!source) throw new Error('linear_dim fixture missing');
    const context = {
      projector: createTestProjector(),
      font: createTestFont(),
      theme: SOLVESPACE_DIMENSION_THEME,
      format: DEFAULT_DIMENSION_FORMAT,
    };
    const layoutsOf = (payload: MbdV2PipeData) => layoutViewport(
      mbdV2ToExternalRecords(payload).records.map(normalizeExternalDimension),
      context,
      new Map(),
    ).layouts;

    // Flat presentation (no group cheight): same `label_anchor` → same label
    // box. The Web kernel must not push either copy away from the solver's
    // placement …
    const flat = layoutsOf({
      ...data,
      meta: { ...data.meta, cheight_mm: null },
      primitives: [source, { ...source, id: `${source.id}-copy` }],
    });
    expect(flat.every(layout => layout.labelPinned)).toBe(true);
    expect(flat[1]!.labelBounds).toEqual(flat[0]!.labelBounds);
    // … nor invent a leader line to a relocated label.
    for (const layout of flat) {
      expect(layout.primitives.some(
        primitive => primitive.kind === 'line' && primitive.part === 'leader',
      )).toBe(false);
    }

    // 3D presentation (ADR 0057 revised #141): the winner stays on its
    // preferred anchor, a colliding copy shifts to a non-overlapping 3D
    // candidate first, and once every candidate is occupied any extra copy is
    // elided (`lodHidden = 'overlap'`); companion `+50` notes follow their host.
    const alone = layoutsOf({ ...data, primitives: [source] });
    const pair = layoutsOf({
      ...data,
      primitives: [source, { ...source, id: `${source.id}-copy` }],
    });
    expect(pair[0]!.labelBounds).toEqual(alone[0]!.labelBounds);
    expect(pair[0]!.derived.lodHidden).toBeUndefined();
    expect(pair[1]!.derived.lodHidden).toBeUndefined();
    expect(pair[1]!.primitives.length).toBeGreaterThan(0);
    const box0 = pair[0]!.labelBounds;
    const box1 = pair[1]!.labelBounds;
    const overlaps = box0.x < box1.x + box1.width && box0.x + box0.width > box1.x
      && box0.y < box1.y + box1.height && box0.y + box1.height > box1.y;
    expect(overlaps).toBe(false);
    expect(pair.every(layout => layout.labelPinned)).toBe(true);

    // Exhausting every candidate still elides the remaining copies (`overlap`),
    // and an adjustweld `+50` attached to an elided host hides with its host.
    const doomedAnchor: readonly [number, number, number] = [
      source.label_anchor[0] + 0.001,
      source.label_anchor[1],
      source.label_anchor[2],
    ];
    const copies = Array.from({ length: 16 }, (_, idx) => ({
      ...source,
      id: `${source.id}-c${String(idx).padStart(2, '0')}`,
      label_anchor: idx === 15 ? doomedAnchor : source.label_anchor,
    }));
    const adjustWeld = {
      kind: 'aid_text' as const,
      id: '24383_76302:isoline:0:adjustweld:24383_76303',
      function: '调整焊附加长度',
      text: ' +50',
      position: doomedAnchor,
      isoline_idx: source.isoline_idx,
    };
    const crowded = layoutsOf({
      ...data,
      primitives: [...copies, adjustWeld],
    });
    const lastHost = crowded.find(l => l.dimensionId === `${source.id}-c15`)!;
    const weldLayout = crowded.find(l => l.dimensionId === adjustWeld.id)!;
    expect(lastHost.derived.lodHidden).toBe('overlap');
    expect(weldLayout.derived.lodHidden).toBe('overlap');
    expect(weldLayout.primitives).toEqual([]);
  });

  it('derives the 3D presentation from the extension lines when the group declares cheight', () => {
    const parsed = parseMbdV2PipeData(cliLinearFixture);
    if (!parsed.ok) throw new Error(parsed.error);
    const source = parsed.data.primitives[0]!;
    if (source.kind !== 'linear_dim') throw new Error('linear_dim fixture missing');
    // Solver rows are 1.2·cheight apart: a second dimension one row further
    // out shares the same pipe points.
    const outerRow = {
      ...source,
      id: 'main-row-1',
      sub_kind: 'main',
      start: [0, -532.4, 0] as const,
      end: [80, -532.4, 0] as const,
      label_anchor: [40, -532.4, 0] as const,
      extension_lines: [
        { from: [0, 0, 0] as const, to: [0, -532.4, 0] as const },
        { from: [80, 0, 0] as const, to: [80, -532.4, 0] as const },
      ],
    };
    const result = mbdV2ToExternalRecords({
      ...parsed.data,
      meta: { ...parsed.data.meta, cheight_mm: 27 },
      primitives: [source, outerRow],
    });

    // Pipe points are the extension lines' `from`, the standoff direction
    // their direction (solver `dim_dir`), the surface distance the group's
    // innermost row (500 mm → 0.5 m), all in Design Space.
    const small = explicitLayout(result, source.id).dimension3d!;
    expect(roundNumbers(small)).toEqual({
      from: [0, 0, 0],
      to: [0.08, 0, 0],
      direction: [0, -1, 0],
      surfaceM: 0.5,
      row: 0,
      // `small`: the solver put the text past the end (label_anchor x = 116 > 80).
      outside: 'end',
    });
    const outer = explicitLayout(result, 'main-row-1').dimension3d!;
    expect(outer.row).toBe(1);
    expect(outer.outside).toBeUndefined();
    expect(roundNumbers(outer.direction)).toEqual([0, -1, 0]);

    // The flat geometry is still there for the `mbd_3d=0` fallback.
    expect(explicitLayout(result, source.id).lines).toHaveLength(3);
    expect(explicitLayout(result, source.id).arrowLines).toHaveLength(4);

    // No group cheight → no 3D presentation; likewise without two extension lines.
    const withoutCheight = mbdV2ToExternalRecords(parsed.data);
    expect(explicitLayout(withoutCheight, source.id).dimension3d).toBeUndefined();
    const bare = mbdV2ToExternalRecords({
      ...parsed.data,
      meta: { ...parsed.data.meta, cheight_mm: 27 },
      primitives: [source, { ...source, id: 'no-extensions', extension_lines: [] }],
    });
    expect(explicitLayout(bare, source.id).dimension3d).toBeDefined();
    expect(explicitLayout(bare, 'no-extensions').dimension3d).toBeUndefined();
  });

  it('takes the isoline cheight before the payload-wide one for text height and 3D row spacing (T4.2 / T4.6)', () => {
    const parsed = parseMbdV2PipeData(cliLinearFixture);
    if (!parsed.ok) throw new Error(parsed.error);
    const source = parsed.data.primitives[0]!;
    if (source.kind !== 'linear_dim') throw new Error('linear_dim fixture missing');
    // One row further out than `source` (500 mm extension lines): 532.4 mm is
    // one 1.2·27 step past the surface under the payload-wide cheight, two
    // 1.2·13.5 steps under isoline 0's.
    const outerRow = {
      ...source,
      id: 'outer',
      sub_kind: 'main',
      start: [0, -532.4, 0] as const,
      end: [80, -532.4, 0] as const,
      label_anchor: [40, -532.4, 0] as const,
      extension_lines: [
        { from: [0, 0, 0] as const, to: [0, -532.4, 0] as const },
        { from: [80, 0, 0] as const, to: [80, -532.4, 0] as const },
      ],
    };
    // source_mm payload with S(0.001): 27 mm → 0.027 m, 13.5 mm → 0.0135 m,
    // 54 mm → 0.054 m. Isoline 3 is tabled without members; 1 / 2 are not
    // tabled at all (plant-mbd skips bags without a direction).
    const meta = {
      ...parsed.data.meta,
      cheight_mm: 27,
      isolines: [
        { index: 0, members: ['24381_145018'], cheight_mm: 13.5, od_mm: 500 },
        { index: 3, members: [], cheight_mm: 54, od_mm: 500 },
      ],
    };
    const result = mbdV2ToExternalRecords({
      ...parsed.data,
      meta,
      primitives: [
        { ...source, id: 'dim-isoline-0', isoline_idx: 0 },
        { ...source, id: 'dim-isoline-3', isoline_idx: 3 },
        { ...source, id: 'dim-dangling', isoline_idx: 9 },
        { ...source, id: 'dim-unplaced' },
        { ...outerRow, id: 'outer-isoline-0', isoline_idx: 0 },
        { ...outerRow, id: 'outer-unplaced' },
        { kind: 'weld_mark', id: 'weld-isoline-0', position: [0, 0, 0], isoline_idx: 0 },
        { kind: 'aid_text', id: 'text-isoline-0', text: 'EL +1', position: [0, 0, 0], isoline_idx: 0 },
        {
          kind: 'aid_text', id: 'own-height', text: 'A:0', position: [0, 0, 0],
          text_height_mm: 12.5, isoline_idx: 3,
        },
      ],
    });

    // Isoline layer: every kind in a tabled isoline takes that isoline's height.
    expect(explicitLayout(result, 'dim-isoline-0').textHeightM).toBeCloseTo(0.0135, 12);
    expect(explicitLayout(result, 'dim-isoline-3').textHeightM).toBeCloseTo(0.054, 12);
    expect(explicitLayout(result, 'weld-isoline-0').textHeightM).toBeCloseTo(0.0135, 12);
    expect(explicitLayout(result, 'text-isoline-0').textHeightM).toBeCloseTo(0.0135, 12);
    // Payload layer: no isoline_idx, or one the table does not know (not an error).
    expect(explicitLayout(result, 'dim-unplaced').textHeightM).toBeCloseTo(0.027, 12);
    expect(explicitLayout(result, 'dim-dangling').textHeightM).toBeCloseTo(0.027, 12);
    // Primitive layer still wins over the isoline's.
    expect(explicitLayout(result, 'own-height').textHeightM).toBeCloseTo(0.0125, 12);

    // The record carries its isoline for the panel's grouping (W3-6): the
    // declared index as is (a dangling one included), no field without one.
    const isolineIndexOf = (id: string) => result.records.find(item => item.id === id)?.isolineIndex;
    expect(isolineIndexOf('dim-isoline-0')).toBe(0);
    expect(isolineIndexOf('weld-isoline-0')).toBe(0);
    expect(isolineIndexOf('own-height')).toBe(3);
    expect(isolineIndexOf('dim-dangling')).toBe(9);
    expect(result.records.find(item => item.id === 'dim-unplaced')).not.toHaveProperty('isolineIndex');

    // The 3D row is read back with the same height: 32.4 mm past the surface
    // is row 1 at the payload-wide step, row 2 at isoline 0's; the surface
    // itself stays the branch-wide lower quartile (500 mm → 0.5 m).
    expect(explicitLayout(result, 'outer-unplaced').dimension3d!.row).toBe(1);
    expect(explicitLayout(result, 'outer-isoline-0').dimension3d!.row).toBe(2);
    expect(explicitLayout(result, 'dim-isoline-0').dimension3d!.row).toBe(0);
    expect(explicitLayout(result, 'outer-isoline-0').dimension3d!.surfaceM).toBeCloseTo(0.5, 12);

    // The table alone is enough for a tabled record (height and 3D
    // presentation); an untabled one still has nothing to hang.
    const tableOnly = mbdV2ToExternalRecords({
      ...parsed.data,
      meta: { ...meta, cheight_mm: null },
      primitives: [
        { ...source, id: 'dim-isoline-0', isoline_idx: 0 },
        { ...source, id: 'dim-unplaced' },
        { ...outerRow, id: 'outer-isoline-0', isoline_idx: 0 },
        { ...outerRow, id: 'outer-unplaced' },
      ],
    });
    expect(explicitLayout(tableOnly, 'outer-isoline-0').textHeightM).toBeCloseTo(0.0135, 12);
    expect(explicitLayout(tableOnly, 'outer-isoline-0').dimension3d!.row).toBe(2);
    expect(explicitLayout(tableOnly, 'outer-unplaced').textHeightM).toBeUndefined();
    expect(explicitLayout(tableOnly, 'outer-unplaced').dimension3d).toBeUndefined();

    // The table's od_mm is the solver's own innermost-row offset for that
    // isoline, so its records read the surface from it (467.6 mm → 0.4676 m)
    // while untabled ones keep the branch-wide quartile (0.5 m).
    const ownSurface = mbdV2ToExternalRecords({
      ...parsed.data,
      meta: {
        ...meta,
        isolines: [{ index: 0, members: ['24381_145018'], cheight_mm: 13.5, od_mm: 467.6 }],
      },
      primitives: [
        { ...source, id: 'dim-isoline-0', isoline_idx: 0 },
        { ...source, id: 'dim-unplaced' },
        { ...outerRow, id: 'outer-isoline-0', isoline_idx: 0 },
        { ...outerRow, id: 'outer-unplaced' },
      ],
    });
    expect(explicitLayout(ownSurface, 'outer-isoline-0').dimension3d!.surfaceM).toBeCloseTo(0.4676, 12);
    expect(explicitLayout(ownSurface, 'outer-isoline-0').dimension3d!.row).toBe(4);
    expect(explicitLayout(ownSurface, 'dim-isoline-0').dimension3d!.row).toBe(2);
    expect(explicitLayout(ownSurface, 'outer-unplaced').dimension3d!.surfaceM).toBeCloseTo(0.5, 12);
    expect(explicitLayout(ownSurface, 'outer-unplaced').dimension3d!.row).toBe(1);
  });

  it('attaches neither polar nor polarObstacle: pipe labels arrive already placed by the solver', () => {
    const parsed = parseMbdV2PipeData(cliLinearFixture);
    if (!parsed.ok) throw new Error(parsed.error);
    const source = parsed.data.primitives[0]!;
    if (source.kind !== 'linear_dim') throw new Error('linear_dim fixture missing');
    // Every fact the retired front-end opt-in read is here: one isoline shared by a
    // linear_dim, a label and an aid_text, with its od_mm and its declared axis.
    const result = mbdV2ToExternalRecords({
      ...parsed.data,
      meta: {
        ...parsed.data.meta,
        isolines: [{
          index: 0, members: ['m'], cheight_mm: 13.5, od_mm: 500,
          axis: { from: [0, 0, 0] as const, to: [80, 0, 0] as const },
        }],
      },
      primitives: [
        { ...source, isoline_idx: 0 },
        { kind: 'label', id: 'tag-on-isoline', text: 'X 1', position: [40, -500, 0], isoline_idx: 0 },
        { kind: 'aid_text', id: 'aid-on-isoline', text: 'X: 12', position: [40, -500, 0], isoline_idx: 0 },
      ],
    });

    expect(result.records.map(record => record.id)).toEqual([source.id, 'tag-on-isoline', 'aid-on-isoline']);
    for (const record of result.records) {
      expect(record.layout).not.toHaveProperty('polar');
      expect(record.layout).not.toHaveProperty('polarObstacle');
    }
  });
});

describe('pipe end references', () => {
  function ends(tail: readonly [number, number, number] = [4, 6, 3]): MbdV2PipeData {
    return {
      ...fixtureData(), annotation_type: 'em4_pipe', issues: [],
      meta: {
        geometry_space: 'source_mm', notes: [],
        source_to_design: [0.001, 0, 0, 0, 0, 0.001, 0, 0, 0, 0, 0.001, 0, 30, 80, 1, 1],
      },
      primitives: [
        { kind: 'label', id: 'a:tag:connection:Head', text: 'Head', position: [50, 0, 0] },
        { kind: 'leader_line', id: 'a:tag:connection:Head:leader', start: [50, 0, 0], end: [1, 2, 3] },
        { kind: 'label', id: 'b:tag:connection:Tail', text: 'Tail', position: [80, 0, 0] },
        { kind: 'leader_line', id: 'b:tag:connection:Tail:leader', start: [80, 0, 0], end: tail },
      ],
    };
  }

  it('uses the distance between source targets, independent of order, transform, and label locations', () => {
    const data = ends();
    const result = mbdV2ToExternalRecords({ ...data, primitives: [...data.primitives].reverse() });
    expect(result.pipeReference).toEqual({ kind: 'chord', distanceMm: 5 });
    const tail = explicitLayout(result, 'b:tag:connection:Tail');
    expect(tail.formattedLabel).toBe('Tail');
    expect(tail.tag!.lines).toEqual([{ text: 'Tail' }, { text: '端点直距 5.00 mm' }]);
    expect(explicitLayout(result, 'a:tag:connection:Head').tag!.lines).toEqual([{ text: 'Head' }]);
    expect(result.records).toHaveLength(2);
  });

  it('distinguishes coincident targets from an explicitly unset endpoint, preserving the source card', () => {
    const data = ends([1, 2, 3]);
    expect(mbdV2ToExternalRecords(data).pipeReference).toEqual({ kind: 'coincident' });
    for (const input of [data, ends([0, 0, 0])]) {
      const result = mbdV2ToExternalRecords({
        ...input, issues: [
          { id: 'missing', category: 'data', severity: 'warning', rule_id: 'tag.end_at_origin', message: 'unset' },
        ],
      });
      expect(result.pipeReference).toEqual({ kind: 'unset' });
      expect(explicitLayout(result, 'b:tag:connection:Tail').tag!.lines).toEqual([{ text: 'Tail' }]);
    }
  });

  it('does not estimate a length for missing, duplicate or proximity-only leaders', () => {
    const data = ends();
    for (const primitives of [
      data.primitives.slice(0, 3),
      [...data.primitives, data.primitives[3]!],
      [...data.primitives, { ...data.primitives[0]!, id: 'b:tag:connection:Head' }],
      [...data.primitives.slice(0, 3), { ...data.primitives[3]!, id: 'loose' }],
    ]) {
      const result = mbdV2ToExternalRecords({ ...data, primitives });
      expect(result.pipeReference).toEqual({ kind: 'ambiguous' });
      expect(explicitLayout(result, 'b:tag:connection:Tail').tag!.lines).toHaveLength(1);
    }
  });

  it('keeps empty packages, design-space inputs, non-pipes and real dimensions outside the fallback', () => {
    const data = ends();
    for (const input of [
      { ...data, primitives: [] },
      { ...data, meta: { geometry_space: 'design_m' as const, notes: [] } },
      { ...data, annotation_type: 'em4_equi' as const },
      { ...data, primitives: [...data.primitives, ...fixtureData().primitives] },
    ]) expect(mbdV2ToExternalRecords(input).pipeReference).toBeUndefined();
  });
});
