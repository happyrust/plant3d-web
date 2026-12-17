import { describe, expect, it } from 'vitest';

import { DEFAULT_DIMENSION_FORMAT } from '../format';
import { createTestFont, createTestProjector, roundNumbers } from '../testUtils';
import { SOLVESPACE_DIMENSION_THEME } from '../theme';

import { layoutLinear } from './linear';

import type { NormalizedDimensionInput, ScreenLine } from '../types';
import type { LayoutContext } from './context';

import { present } from '@/testing/present';

const context: LayoutContext = {
  projector: createTestProjector(),
  font: createTestFont(),
  theme: SOLVESPACE_DIMENSION_THEME,
  format: DEFAULT_DIMENSION_FORMAT,
  interaction: 'normal',
};

function input(
  overrides: Partial<Extract<NormalizedDimensionInput, { kind: 'linear' }>> = {},
): Extract<NormalizedDimensionInput, { kind: 'linear' }> {
  return {
    id: 'linear',
    kind: 'linear',
    role: 'normal',
    labelPinned: false,
    a: [0, 0, 0],
    b: [1, 0, 0],
    placement: { offsetM: 0.2, labelT: 0.5, side: 1 },
    ...overrides,
  };
}

describe('layoutLinear', () => {
  it('lays out a centered 1 m horizontal dimension structurally', () => {
    const result = roundNumbers(layoutLinear(input(), context));
    const lines = result.primitives.filter(
      (primitive): primitive is ScreenLine => primitive.kind === 'line',
    );

    expect(result.derived).toEqual({ valueM: 1, formattedLabel: '1000.00' });
    expect(result.labelBounds).toEqual({
      x: 237.55,
      y: 166.25,
      width: 24.9,
      height: 27.5,
    });
    expect(lines.filter((line) => line.part === 'dimension')).toEqual([
      {
        kind: 'line',
        from: [200, 180],
        to: [237.55, 180],
        part: 'dimension',
        styleRole: 'normal',
      },
      {
        kind: 'line',
        from: [262.45, 180],
        to: [300, 180],
        part: 'dimension',
        styleRole: 'normal',
      },
    ]);
    expect(lines.filter((line) => line.part === 'extension')).toEqual([
      {
        kind: 'line',
        from: [200, 200],
        to: [200, 170],
        part: 'extension',
        styleRole: 'normal',
      },
      {
        kind: 'line',
        from: [300, 200],
        to: [300, 170],
        part: 'extension',
        styleRole: 'normal',
      },
    ]);
    expect(result.scenePrimitives.filter(
      primitive => primitive.kind === 'scene-triangle',
    )).toHaveLength(2);
    expect(result.scenePrimitives.find(
      primitive => primitive.kind === 'scene-glyph-run',
    )).toMatchObject({
      at: {
        anchor: [0.5, 0, 0],
        offsetPx: [0, -20],
      },
      rotationRad: 0,
    });
    expect(result.hitRegions).toHaveLength(result.primitives.length);
  });

  it('reverses arrows and adds the outside segment for an outside label', () => {
    const result = roundNumbers(
      layoutLinear(
        input({ placement: { offsetM: 0.2, labelT: 1.5, side: 1 } }),
        context,
      ),
    );
    const lines = result.primitives.filter(
      (primitive): primitive is ScreenLine => primitive.kind === 'line',
    );
    const arrows = lines.filter((line) => line.part === 'arrow');

    expect(lines).toContainEqual({
      kind: 'line',
      from: [300, 180],
      to: [318, 180],
      part: 'dimension',
      styleRole: 'normal',
    });
    const firstArrow = present(arrows[0], 'first arrow line');
    const thirdArrow = present(arrows[2], 'third arrow line');
    expect(present(firstArrow.to[0], 'first arrow to x')).toBeLessThan(
      present(firstArrow.from[0], 'first arrow from x'),
    );
    expect(present(thirdArrow.to[0], 'third arrow to x')).toBeGreaterThan(
      present(thirdArrow.from[0], 'third arrow from x'),
    );
  });

  it('外部短净距把数字移出两端箭头，保留测点和文字命中区', () => {
    const short = input({
      role: 'external', textSource: 'external', authoritativeText: '33mm',
      b: [0.033, 0, 0],
    });
    const layout = layoutLinear(short, context);
    expect(layout.derived.formattedLabel).toBe('33mm');
    const arrows = layout.primitives.filter((p): p is ScreenLine => p.kind === 'line' && p.part === 'arrow');
    expect(arrows[0]!.from).toEqual([200, 180]);
    expect(arrows[3]!.from).toEqual([203.3, 180]);
    expect(arrows[0]!.to[0]).toBeLessThan(200);
    expect(arrows[3]!.to[0]).toBeGreaterThan(203.3);
    expect(layout.labelBounds.x).toBeGreaterThan(arrows[3]!.to[0]);
    expect(layout.hitRegions).toContainEqual(expect.objectContaining({ kind: 'rect', part: 'label' }));
    const tails = layout.primitives.filter((p): p is ScreenLine => p.kind === 'line' && p.part === 'dimension');
    expect(Math.min(...tails.flatMap(line => [line.from[0], line.to[0]]))).toBeLessThan(arrows[0]!.to[0]);
    expect(Math.max(...tails.flatMap(line => [line.from[0], line.to[0]]))).toBeCloseTo(layout.labelBounds.x);
    const zoomed = layoutLinear(short, { ...context, projector: createTestProjector(2000) });
    expect(zoomed.labelBounds.x).toBeGreaterThan(200);
    expect(zoomed.labelBounds.x + zoomed.labelBounds.width).toBeLessThan(266);
  });

  it('外置数字优先留在画布内，竖向与斜向都按尺寸方向避开箭头', () => {
    for (const [dx, dy] of [[1, 0], [0, 1], [0.6, 0.8]] as const) {
      const layout = layoutLinear(input({
        role: 'external', textSource: 'external', authoritativeText: '33mm',
        a: [1.8, 1.8, 0], b: [1.8 + dx * 0.033, 1.8 + dy * 0.033, 0],
        placement: { offsetM: 0, labelT: 0.5, side: 1 },
      }), context);
      const box = layout.labelBounds;
      expect(box.x + box.width).toBeLessThanOrEqual(400);
      expect(box.y).toBeGreaterThanOrEqual(0);
      const along = (box.x + box.width / 2 - 380) * dx - (box.y + box.height / 2 - 20) * dy;
      expect(along).toBeLessThan(-context.theme.arrowLengthPx);
    }
  });

  it('固定标注、用户尺寸和已经外置的文字沿用指定位置', () => {
    const short = input({ b: [0.033, 0, 0] });
    const fixed = input({ ...short, role: 'external', textSource: 'external', authoritativeText: '33mm', labelPinned: true });
    for (const dimension of [short, fixed]) {
      const box = layoutLinear(dimension, context).labelBounds;
      expect(box.x + box.width / 2).toBeCloseTo(201.65);
    }
    const outside = layoutLinear(input({
      ...fixed, labelPinned: false, placement: { offsetM: 0.2, labelT: -10, side: 1 },
    }), context).labelBounds;
    expect(outside.x + outside.width / 2).toBeCloseTo(167);
  });

  it('uses semantic roles unless interaction state overrides them', () => {
    const approximate = layoutLinear(input({ role: 'approximate' }), context);
    const invalid = layoutLinear(input({ role: 'invalid' }), {
      ...context,
      interaction: 'selected',
    });

    expect(approximate.derived.formattedLabel).toBe('~1000.00');
    expect(approximate.primitives.every((primitive) => primitive.styleRole === 'approximate')).toBe(
      true,
    );
    expect(invalid.derived.formattedLabel).toBe('STALE 1000.00');
    expect(invalid.primitives.every((primitive) => primitive.styleRole === 'selected')).toBe(true);
  });

  it('布局前按当帧视向校验：尺寸线与视向平行时不画，给稳定错误码而不是退回几何', () => {
    const endOn = layoutLinear(input({ a: [0, 0, 0], b: [0, 0, 1] }), context);
    expect(endOn.primitives).toEqual([]);
    expect(endOn.derived.validationErrors).toEqual(['DIMENSION_DIRECTION_PARALLEL_VIEW']);
    expect(endOn.derived.formattedLabel).not.toBe('');
    expect(layoutLinear(input(), context).derived).not.toHaveProperty('validationErrors');
  });

  it('#75 给了设计系偏移方向时尺寸线落在尺寸平面里，转相机不改它在设计空间的位置', () => {
    const planar = input({
      placement: { offsetM: 0.2, labelT: 0.5, side: -1 },
      directions: { dimensionDirection: [1, 0, 0], offsetDirection: [0, 1, 0] },
    });
    // 绕设计系 Y 轴转 30° 的正交相机：同一条记录换一个视角。
    const angle = Math.PI / 6;
    const right: [number, number, number] = [Math.cos(angle), 0, -Math.sin(angle)];
    const rotated: LayoutContext = {
      ...context,
      projector: {
        ...createTestProjector(),
        right,
        forward: [-Math.sin(angle), 0, -Math.cos(angle)],
        project: point => ({
          x: 200 + (point[0] * right[0] + point[2] * right[2]) * 100,
          y: 200 - point[1] * 100,
          depth: 0,
        }),
      },
    };
    for (const view of [context, rotated]) {
      const dimensionLines = layoutLinear(planar, view).primitives.filter(
        (primitive): primitive is ScreenLine => primitive.kind === 'line' && primitive.part === 'dimension',
      );
      const start = view.projector.project([0, -0.2, 0]);
      const end = view.projector.project([1, -0.2, 0]);
      expect(roundNumbers(present(dimensionLines[0], 'first dimension line').from)).toEqual(
        roundNumbers([start.x, start.y]),
      );
      expect(roundNumbers(present(dimensionLines.at(-1), 'last dimension line').to)).toEqual(
        roundNumbers([end.x, end.y]),
      );
    }
  });
});
