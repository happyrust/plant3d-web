import { describe, expect, it } from 'vitest';

import { CLIPPED_SCREEN_POINT } from '../kernel/geometry/sceneGeometry';
import { LffFont } from '../kernel/glyph/lffParser';
import { SOLVESPACE_DIMENSION_THEME } from '../kernel/theme';

import { layoutResultsToSvg } from './svgOverlay';

import type { DimensionExportMetadata } from './svgOverlay';
import type { LayoutResult, SceneVertex, Vec3 } from '../kernel/types';

const METADATA: DimensionExportMetadata = {
  formatPolicy: {
    lengthUnit: 'mm',
    lengthDecimals: 2,
    angleDecimals: 2,
    approximatePrefix: '~',
    stalePrefix: 'STALE ',
  },
  viewport: { widthCssPx: 800, heightCssPx: 600, dpr: 2 },
  exportedAt: 123,
};

const ANCHOR: Vec3 = [0, 0, 0];
const vertex = (offsetPx: readonly [number, number]): SceneVertex => ({
  anchor: ANCHOR,
  offsetPx,
});

const FONT = LffFont.fromText([
  '# LetterSpacing: 1',
  '# WordSpacing: 4',
  '[0041] A',
  '0,0;1,10;2,0',
  '',
  '[0068] h',
  '0,0;0,12;2,12',
  '',
  '[0070] p',
  '0,-3;0,7;2,7',
  '',
  '[fffd] replacement',
  '0,0;1,10',
  '',
].join('\n'));

describe('layoutResultsToSvg', () => {
  it('serializes lines and LFF glyph paths without platform text', () => {
    const svg = layoutResultsToSvg(
      [{
        dimensionId: 'dimension<&1',
        scenePrimitives: [],
        primitives: [
          {
            kind: 'line',
            from: [1, 2],
            to: [3, 4],
            part: 'dimension',
            styleRole: 'normal',
          },
          {
            kind: 'glyph-run',
            text: 'A',
            origin: [10, 20],
            capHeightPx: 12,
            bounds: { x: 10, y: 8, width: 3, height: 12 },
            styleRole: 'selected',
          },
        ],
        hitRegions: [],
        labelBounds: { x: 10, y: 8, width: 3, height: 12 },
        labelPinned: false,
        derived: { formattedLabel: 'A' },
      }],
      FONT,
      SOLVESPACE_DIMENSION_THEME,
      {
        formatPolicy: {
          lengthUnit: 'mm',
          lengthDecimals: 2,
          angleDecimals: 2,
          approximatePrefix: '~',
          stalePrefix: 'STALE ',
        },
        viewport: { widthCssPx: 800, heightCssPx: 600, dpr: 2 },
        exportedAt: 123,
      },
    );

    expect(svg).toContain('<svg');
    expect(svg).toContain('<line');
    expect(svg).toContain('<path');
    expect(svg).toContain('dimension&lt;&amp;1');
    expect(svg).toContain('&quot;exportedAt&quot;:123');
    expect(svg).not.toContain('<text');
  });

  it.each(['normal', 'external', 'external-reference', 'approximate'] as const)(
    'defaults measurement lines and labels to pipe blue for %s while respecting text overrides',
    (styleRole) => {
      const bounds = { x: 10, y: 8, width: 3, height: 12 };
      const layout: LayoutResult = {
        dimensionId: 'measurement',
        scenePrimitives: [],
        primitives: [
          { kind: 'line', from: [1, 2], to: [3, 4], part: 'dimension', styleRole },
          { kind: 'glyph-run', text: 'A', origin: [10, 20], capHeightPx: 12, bounds, styleRole },
        ],
        hitRegions: [],
        labelBounds: bounds,
        labelPinned: false,
        derived: { formattedLabel: 'A' },
      };
      const svg = layoutResultsToSvg([layout], FONT, SOLVESPACE_DIMENSION_THEME, METADATA);
      expect(svg).toMatch(/<line [^>]*stroke="#125582"/);
      expect(svg).toMatch(/<path [^>]*data-part="label"[^>]*stroke="#125582"/);
      const custom = layoutResultsToSvg([layout], FONT, {
        ...SOLVESPACE_DIMENSION_THEME,
        textColors: { [styleRole]: '#314159' },
      }, METADATA);
      expect(custom).toMatch(/<line [^>]*stroke="#125582"/);
      expect(custom).toMatch(/<path [^>]*data-part="label"[^>]*stroke="#314159"/);
    },
  );

  it('serializes paths, markers, and per-primitive dash styles', () => {
    const svg = layoutResultsToSvg(
      [{
        dimensionId: 'annotation-1',
        scenePrimitives: [],
        primitives: [
          {
            kind: 'path',
            points: [[10, 10], [20, 10], [20, 20]],
            closed: true,
            part: 'arc',
            styleRole: 'external',
          },
          {
            kind: 'marker',
            at: [30, 30],
            shape: 'circle',
            radiusPx: 4,
            part: 'marker',
            styleRole: 'external',
          },
          {
            kind: 'marker',
            at: [40, 40],
            shape: 'cross',
            radiusPx: 3,
            part: 'marker',
            styleRole: 'external',
          },
          {
            kind: 'line',
            from: [1, 1],
            to: [9, 1],
            part: 'leader',
            styleRole: 'external',
            lineStyle: 'dash-dot',
          },
        ],
        hitRegions: [],
        labelBounds: { x: 0, y: 0, width: 0, height: 0 },
        labelPinned: true,
        derived: { formattedLabel: '' },
      }],
      FONT,
      SOLVESPACE_DIMENSION_THEME,
      {
        formatPolicy: {
          lengthUnit: 'mm',
          lengthDecimals: 2,
          angleDecimals: 2,
          approximatePrefix: '~',
          stalePrefix: 'STALE ',
        },
        viewport: { widthCssPx: 800, heightCssPx: 600, dpr: 2 },
        exportedAt: 123,
      },
    );

    expect(svg).toContain('<path d="M 10 10 L 20 10 L 20 20 Z" data-part="arc"');
    expect(svg).toContain('<circle cx="30" cy="30" r="4" data-part="marker"');
    expect(svg).toContain('M 37 40 L 43 40 M 40 37 L 40 43');
    expect(svg).toContain('stroke-dasharray="8 3 2 3"');
    expect(svg.match(/<path[^>]*data-part="arc"/g)).toHaveLength(1);
  });

  it('paints a filled arrowhead as one filled triangle, not three edges', () => {
    // A `scene-triangle` projects to its three edges; walked in step with the
    // scene primitives, the export fills the triangle like the painter does.
    const layout: LayoutResult = {
      dimensionId: 'dim-3d',
      scenePrimitives: [
        {
          kind: 'scene-line',
          from: vertex([10, 10]),
          to: vertex([60, 10]),
          part: 'dimension',
          styleRole: 'external',
        },
        {
          kind: 'scene-triangle',
          points: [vertex([10, 10]), vertex([20, 15]), vertex([20, 5])],
          part: 'arrow',
          styleRole: 'external',
        },
      ],
      primitives: [
        { kind: 'line', from: [10, 10], to: [60, 10], part: 'dimension', styleRole: 'external' },
        { kind: 'line', from: [10, 10], to: [20, 15], part: 'arrow', styleRole: 'external' },
        { kind: 'line', from: [20, 15], to: [20, 5], part: 'arrow', styleRole: 'external' },
        { kind: 'line', from: [20, 5], to: [10, 10], part: 'arrow', styleRole: 'external' },
      ],
      hitRegions: [],
      labelBounds: { x: 0, y: 0, width: 0, height: 0 },
      labelPinned: true,
      derived: { formattedLabel: '' },
    };
    const svg = layoutResultsToSvg([layout], FONT, SOLVESPACE_DIMENSION_THEME, METADATA);

    expect(svg).toContain(
      '<path d="M 10 10 L 20 15 L 20 5 Z" data-part="arrow" stroke="none" stroke-width="0" fill="#125582"',
    );
    expect(svg).not.toContain('data-part="arrow" stroke="#');
    expect(svg.match(/<line /g)).toHaveLength(1);
  });

  it('keeps source arrow strokes (open wings) as strokes', () => {
    const layout: LayoutResult = {
      dimensionId: 'dim-flat',
      scenePrimitives: [
        { kind: 'scene-line', from: vertex([10, 10]), to: vertex([18, 13]), part: 'arrow', styleRole: 'external' },
        { kind: 'scene-line', from: vertex([10, 10]), to: vertex([18, 7]), part: 'arrow', styleRole: 'external' },
      ],
      primitives: [
        { kind: 'line', from: [10, 10], to: [18, 13], part: 'arrow', styleRole: 'external' },
        { kind: 'line', from: [10, 10], to: [18, 7], part: 'arrow', styleRole: 'external' },
      ],
      hitRegions: [],
      labelBounds: { x: 0, y: 0, width: 0, height: 0 },
      labelPinned: true,
      derived: { formattedLabel: '' },
    };
    const svg = layoutResultsToSvg([layout], FONT, SOLVESPACE_DIMENSION_THEME, METADATA);

    expect(svg.match(/<line [^>]*data-part="arrow"/g)).toHaveLength(2);
    expect(svg).not.toContain('fill="#');
  });

  it('exports 3D text through its frame homography with a halo underneath', () => {
    // Frame: 10 px cap height, baseline centred at (100, 100), y up.
    // 'A' traces (−0.1, 0) → (0, −1) → (0.1, 0) in cap heights.
    const layout: LayoutResult = {
      dimensionId: 'dim-3d-text',
      scenePrimitives: [],
      primitives: [{
        kind: 'glyph-run',
        text: 'A',
        origin: [99, 100],
        capHeightPx: 10,
        bounds: { x: 99, y: 88, width: 2, height: 15 },
        styleRole: 'external',
        rotationRad: 0.3,
        rotationCenter: [100, 95],
        perspective: [[100, 100], [110, 100], [110, 90], [100, 90]],
      }],
      hitRegions: [],
      labelBounds: { x: 99, y: 88, width: 2, height: 15 },
      labelPinned: true,
      derived: { formattedLabel: 'A' },
    };
    const svg = layoutResultsToSvg([layout], FONT, SOLVESPACE_DIMENSION_THEME, METADATA);

    const { dimension3d } = SOLVESPACE_DIMENSION_THEME;
    const d = 'd="M 99 100 L 100 90 M 100 90 L 101 100"';
    expect(svg).toContain(
      `<path ${d} data-part="label-halo" data-text-plane="3d" stroke="${dimension3d.textHaloColor}" stroke-width="${dimension3d.textStrokeWidthPx + 2 * dimension3d.textHaloWidthPx}"`,
    );
    expect(svg).toContain(
      `<path ${d} data-part="label" data-text-plane="3d" stroke="#125582" stroke-width="${dimension3d.textStrokeWidthPx}"`,
    );
    // The halo is painted first, the glyph strokes on top; the view-plane
    // approximation (rotation) is not used.
    expect(svg.indexOf('data-part="label-halo"')).toBeLessThan(svg.indexOf('data-part="label" '));
    expect(svg).not.toContain('transform="rotate');
    expect(svg).not.toContain('<text');
  });

  it('foreshortens 3D text like the viewport when the frame is in perspective', () => {
    // Trapezoid frame: the top edge (v = 1) is narrower than the baseline.
    const layout: LayoutResult = {
      dimensionId: 'dim-3d-text-perspective',
      scenePrimitives: [],
      primitives: [{
        kind: 'glyph-run',
        text: 'A',
        origin: [99, 100],
        capHeightPx: 10,
        bounds: { x: 99, y: 88, width: 2, height: 15 },
        styleRole: 'external',
        perspective: [[100, 100], [120, 100], [115, 90], [105, 90]],
      }],
      hitRegions: [],
      labelBounds: { x: 99, y: 88, width: 2, height: 15 },
      labelPinned: true,
      derived: { formattedLabel: 'A' },
    };
    const svg = layoutResultsToSvg([layout], FONT, SOLVESPACE_DIMENSION_THEME, METADATA);

    // The apex (u = 0, v = 1) is the frame's (0, 1) corner exactly; the feet
    // stay on the 20 px baseline (v = 0 ⇒ y = 100) ±2 px from its centre —
    // the glyph is 20 px wide at its feet and converges to the narrower top.
    const label = /<path d="([^"]+)" data-part="label" data-text-plane="3d"/.exec(svg);
    expect(label).not.toBeNull();
    expect(label![1]).toBe('M 98 100 L 105 90 M 105 90 L 102 100');
  });

  it.each(['dense-tag', 'pipe-far', 'pipe-other', 'pipe-single', 'pipe-density', 'pipe-detail', 'short-line'] as const)(
    'omits hidden pipe items from SVG (%s)', lodHidden => {
      const folded: LayoutResult = {
        dimensionId: 'folded-tag', scenePrimitives: [], primitives: [], hitRegions: [],
        labelBounds: { x: 0, y: 0, width: 0, height: 0 }, labelPinned: true,
        derived: { formattedLabel: 'A', lodHidden },
      };
      const svg = layoutResultsToSvg([folded], FONT, SOLVESPACE_DIMENSION_THEME, METADATA);
      expect(svg).not.toContain('folded-tag');
      expect(svg).toContain('<metadata>');
    });

  it('skips the empty stand-ins of primitives the GPU clipped', () => {
    // A snapshot in step with its scene primitives (line, arrowhead, glyph
    // run) where every one of them was clipped: nothing is drawn, the group
    // stays.
    const layout: LayoutResult = {
      dimensionId: 'clipped',
      scenePrimitives: [
        { kind: 'scene-line', from: vertex([0, 0]), to: vertex([1, 0]), part: 'dimension', styleRole: 'normal' },
        { kind: 'scene-triangle', points: [vertex([0, 0]), vertex([1, 1]), vertex([1, -1])], part: 'arrow', styleRole: 'normal' },
        { kind: 'scene-glyph-run', text: 'A', at: vertex([0, 0]), capHeightPx: 12, rotationRad: 0, styleRole: 'normal' },
      ],
      primitives: [
        { kind: 'line', from: CLIPPED_SCREEN_POINT, to: CLIPPED_SCREEN_POINT, part: 'dimension', styleRole: 'normal' },
        { kind: 'line', from: CLIPPED_SCREEN_POINT, to: CLIPPED_SCREEN_POINT, part: 'arrow', styleRole: 'normal' },
        { kind: 'line', from: CLIPPED_SCREEN_POINT, to: CLIPPED_SCREEN_POINT, part: 'arrow', styleRole: 'normal' },
        { kind: 'line', from: CLIPPED_SCREEN_POINT, to: CLIPPED_SCREEN_POINT, part: 'arrow', styleRole: 'normal' },
        {
          kind: 'glyph-run',
          text: 'A',
          origin: CLIPPED_SCREEN_POINT,
          capHeightPx: 12,
          bounds: { x: CLIPPED_SCREEN_POINT[0], y: CLIPPED_SCREEN_POINT[1], width: 0, height: 0 },
          styleRole: 'normal',
        },
      ],
      hitRegions: [],
      labelBounds: { x: CLIPPED_SCREEN_POINT[0], y: CLIPPED_SCREEN_POINT[1], width: 0, height: 0 },
      labelPinned: false,
      derived: { formattedLabel: 'A' },
    };

    const svg = layoutResultsToSvg([layout], FONT, SOLVESPACE_DIMENSION_THEME, METADATA);

    expect(svg).toContain('<g data-dimension-id="clipped"></g>');
    expect(svg).not.toContain('<line');
    expect(svg).not.toContain('<path');
    expect(svg).not.toContain('-1000000');
  });

  it('keeps the authored geometry and dash pattern when the document display unit changes', () => {
    const line: LayoutResult = {
      dimensionId: 'mbd:line',
      scenePrimitives: [],
      primitives: [{ kind: 'line', from: [20, 40], to: [270, 40],
        part: 'dimension', styleRole: 'external', lineStyle: 'dashed' }],
      hitRegions: [],
      labelBounds: { x: 0, y: 0, width: 0, height: 0 },
      labelPinned: true,
      derived: { formattedLabel: '250' },
    };
    const render = (lengthUnit: 'mm' | 'in') => layoutResultsToSvg([line], FONT, SOLVESPACE_DIMENSION_THEME,
      { ...METADATA, formatPolicy: { ...METADATA.formatPolicy, lengthUnit } });
    const mm = render('mm');
    const inches = render('in');
    expect(mm).toContain('&quot;lengthUnit&quot;:&quot;mm&quot;');
    expect(inches).toContain('&quot;lengthUnit&quot;:&quot;in&quot;');
    expect(mm).toContain('data-dimension-id="mbd:line"');
    expect(mm).toContain('stroke-dasharray=');
    expect(mm.slice(mm.indexOf('</metadata>'))).toBe(inches.slice(inches.indexOf('</metadata>')));
  });

  it('rejects invalid viewport dimensions', () => {
    expect(() => layoutResultsToSvg([], FONT, SOLVESPACE_DIMENSION_THEME, {
      formatPolicy: {
        lengthUnit: 'mm',
        lengthDecimals: 2,
        angleDecimals: 2,
        approximatePrefix: '~',
        stalePrefix: 'STALE ',
      },
      viewport: { widthCssPx: 0, heightCssPx: 600, dpr: 1 },
      exportedAt: 123,
    })).toThrow('SVG viewport dimensions must be positive');
  });
});
