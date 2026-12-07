import { describe, expect, it } from 'vitest';

import {
  applyLayerVisibility,
  applySelectedHighlight,
  extractHitMeta,
  fitTransform,
  groupSheetsByOwner,
  normalizeDraftRefno,
  parseSvgViewBox,
  sanitizeDraftSvg,
  zoomAtPoint,
} from './draftViewport';

describe('draftViewport', () => {
  it('normalizes refnos and rejects zero/invalid strings', () => {
    expect(normalizeDraftRefno('=2013287971_14844')).toEqual({
      refno: '2013287971/14844',
      refnoKey: '2013287971_14844',
    });
    expect(normalizeDraftRefno('pe:17496/10')).toEqual({
      refno: '17496/10',
      refnoKey: '17496_10',
    });
    expect(normalizeDraftRefno('0/10')).toEqual({ refno: null, refnoKey: null });
    expect(normalizeDraftRefno('10/0')).toEqual({ refno: null, refnoKey: null });
    expect(normalizeDraftRefno('0/0')).toEqual({ refno: null, refnoKey: null });
    expect(normalizeDraftRefno('bad')).toEqual({ refno: null, refnoKey: null });
  });

  it('computes fitTransform and preserves world anchor in zoomAtPoint', () => {
    const vb = { minX: 0, minY: 0, width: 841, height: 594 };
    const t = fitTransform(vb, 900, 650, 20);
    expect(t.scale).toBeCloseTo(Math.min(860 / 841, 610 / 594));
    expect(t.x).toBeGreaterThanOrEqual(0);
    expect(t.y).toBeGreaterThanOrEqual(0);

    const worldXBefore = (300 - t.x) / t.scale;
    const worldYBefore = (200 - t.y) / t.scale;
    const zoomed = zoomAtPoint(t, 2, 300, 200);
    const worldXAfter = (300 - zoomed.x) / zoomed.scale;
    const worldYAfter = (200 - zoomed.y) / zoomed.scale;
    expect(worldXAfter).toBeCloseTo(worldXBefore, 6);
    expect(worldYAfter).toBeCloseTo(worldYBefore, 6);
  });

  it('sanitizes SVG, strips scripts/handlers, toggles layers, highlights selection, and extracts hit meta', () => {
    const raw = `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 841 594" onload="alert(1)">
        <script>window.pwned = true;</script>
        <g class="draft-layer" data-layer-id="view_1">
          <path d="M 0 0 L 10 10" data-refno="2013287971/14850" data-noun="LDIM" data-name="/DIM-1" onclick="evil()" />
          <text x="10" y="20" data-refno="2013287971/14851" data-noun="TEXP" data-name="">R25</text>
        </g>
      </svg>
    `;
    const svg = sanitizeDraftSvg(raw);
    expect(svg).not.toBeNull();
    if (!svg) return;

    expect(svg.querySelector('script')).toBeNull();
    expect(svg.hasAttribute('onload')).toBe(false);
    expect(svg.querySelector('path')?.hasAttribute('onclick')).toBe(false);
    expect(parseSvgViewBox(svg)).toEqual({ minX: 0, minY: 0, width: 841, height: 594 });

    applyLayerVisibility(svg, { view_1: false });
    expect((svg.querySelector('.draft-layer') as SVGGElement).style.display).toBe('none');
    applyLayerVisibility(svg, { view_1: true });
    expect((svg.querySelector('.draft-layer') as SVGGElement).style.display).toBe('');

    const matched = applySelectedHighlight(svg, '2013287971_14850');
    expect(matched).toBe(1);
    expect(svg.querySelector('path')?.classList.contains('draft-selected')).toBe(true);

    const textEl = svg.querySelector('text');
    const hit = extractHitMeta(textEl, svg);
    expect(hit).toEqual({
      refno: '2013287971/14851',
      refnoKey: '2013287971_14851',
      noun: 'TEXP',
      name: null,
      text: 'R25',
      layerId: 'view_1',
    });
  });

  it('rejects non-svg namespaces and strips animate/style/obfuscated href payloads', () => {
    expect(sanitizeDraftSvg('<div xmlns="http://www.w3.org/1999/xhtml">bad</div>')).toBeNull();

    const hostile = `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
        <style>body { display: none; }</style>
        <animate attributeName="x" from="0" to="10" dur="1s" />
        <a href="java&#x09;script:alert(1)"><text x="1" y="1">bad</text></a>
        <a xlink:href="vbscript:msgbox(1)" xmlns:xlink="http://www.w3.org/1999/xlink"><text x="2" y="2">vb</text></a>
        <image href="https://evil.test/track.png" />
        <image id="ok-img" href="data:image/png;base64,iVBORw0KGgo=" />
      </svg>
    `;
    const svg = sanitizeDraftSvg(hostile);
    expect(svg).not.toBeNull();
    if (!svg) return;
    expect(svg.querySelector('style')).toBeNull();
    expect(svg.querySelector('animate')).toBeNull();
    for (const link of svg.querySelectorAll('a')) {
      expect(link.hasAttribute('href')).toBe(false);
      expect(link.hasAttribute('xlink:href')).toBe(false);
    }
    expect(svg.querySelector('image:not(#ok-img)')?.hasAttribute('href')).toBe(false);
    expect(svg.querySelector('#ok-img')?.getAttribute('href')).toBe('data:image/png;base64,iVBORw0KGgo=');
  });

  it('groups sheets by owner while preserving fallback label', () => {
    const groups = groupSheetsByOwner([
      {
        refno: '1/1',
        refno_key: '1_1',
        name: 'S1',
        owner_name: '/DRWG-A',
        owner_noun: 'DRWG',
        title: '',
        width_mm: 841,
        height_mm: 594,
        has_picture: true,
        has_thumbnail: false,
      },
      {
        refno: '1/2',
        refno_key: '1_2',
        name: 'S2',
        owner_name: '',
        owner_noun: 'DRWG',
        title: '',
        width_mm: 841,
        height_mm: 594,
        has_picture: false,
        has_thumbnail: false,
      },
      {
        refno: '1/3',
        refno_key: '1_3',
        name: 'S3',
        owner_name: '/DRWG-A',
        owner_noun: 'DRWG',
        title: '',
        width_mm: 841,
        height_mm: 594,
        has_picture: true,
        has_thumbnail: false,
      },
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.ownerName).toBe('/DRWG-A');
    expect(groups[0]?.items).toHaveLength(2);
    expect(groups[1]?.ownerName).toBe('(未分组)');
  });
});
