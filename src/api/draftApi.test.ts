import { describe, expect, it, vi } from 'vitest';

import {
  buildDraftSvgUrl,
  buildDraftThumbnailUrl,
  fetchDraftSheetDetail,
  fetchDraftSheets,
  formatDraftApiError,
  toDraftRefnoPathSegment,
} from './draftApi';

import { GenModelV1ApiError } from '@/api/genModelV1Api';

const BASE = 'http://gm.test:18022';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('draftApi', () => {
  it('normalizes slash and underscore refnos into path segments and builds SVG/thumbnail URLs', () => {
    expect(toDraftRefnoPathSegment('2013287971/14844')).toBe('2013287971_14844');
    expect(toDraftRefnoPathSegment('=2013287971_14844')).toBe('2013287971_14844');
    expect(() => toDraftRefnoPathSegment('   ')).toThrow();

    expect(buildDraftSvgUrl('2013287971/14844', { theme: 'cad_dark', download: true }, BASE)).toBe(
      `${BASE}/api/v1/draft/sheets/2013287971_14844/svg?theme=cad_dark&download=true`,
    );
    expect(buildDraftThumbnailUrl('2013287971/14844', BASE)).toBe(
      `${BASE}/api/v1/draft/sheets/2013287971_14844/thumbnail`,
    );
  });

  it('fetches sheet list and passes optional query parameters', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(200, {
        project: 'AvevaMarineSample',
        mdb: 'ALL',
        total: 1,
        sheets: [
          {
            refno: '2013287971/14844',
            refno_key: '2013287971_14844',
            name: '/AMS-HULL-F206-006',
            owner_name: '/AMS-HULL',
            owner_noun: 'DRWG',
            title: 'Deck Plan',
            width_mm: 841,
            height_mm: 594,
            has_picture: true,
            has_thumbnail: true,
          },
        ],
        notice: null,
      }),
    );

    const res = await fetchDraftSheets({
      q: 'F206',
      owner: 'AMS-HULL',
      refresh: true,
      baseUrl: BASE,
      fetchImpl,
    });

    expect(res.total).toBe(1);
    expect(res.sheets[0]?.name).toBe('/AMS-HULL-F206-006');
    const firstCall = fetchImpl.mock.calls[0];
    expect(firstCall).toBeDefined();
    const calledUrl = firstCall?.[0];
    expect(String(calledUrl)).toContain('/api/v1/draft/sheets?');
    expect(String(calledUrl)).toContain('q=F206');
    expect(String(calledUrl)).toContain('owner=AMS-HULL');
    expect(String(calledUrl)).toContain('refresh=true');
  });

  it('fetches sheet detail with theme and check query', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(200, {
        refno: '2013287971/14844',
        refno_key: '2013287971_14844',
        name: '/AMS-HULL-F206-006',
        owner_name: '/AMS-HULL',
        title: '',
        width_mm: 841,
        height_mm: 594,
        theme: 'cad_dark',
        svg: '<svg viewBox="0 0 841 594"></svg>',
        layers: [],
        elements: [],
        warnings: [],
        check: null,
      }),
    );

    const detail = await fetchDraftSheetDetail('2013287971/14844', {
      theme: 'cad_dark',
      check: false,
      baseUrl: BASE,
      fetchImpl,
    });

    expect(detail.theme).toBe('cad_dark');
    const firstCall = fetchImpl.mock.calls[0];
    expect(firstCall).toBeDefined();
    const calledUrl = firstCall?.[0];
    expect(String(calledUrl)).toBe(
      `${BASE}/api/v1/draft/sheets/2013287971_14844?theme=cad_dark&check=false`,
    );
  });

  it('degrades bare 404 into a clear unsupported-endpoint message', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response('Not Found', { status: 404 }));

    await expect(fetchDraftSheets({ baseUrl: BASE, fetchImpl })).rejects.toThrow(
      /暂不支持 \/api\/v1\/draft/,
    );
    expect(
      formatDraftApiError(
        new GenModelV1ApiError({
          code: 'not_found',
          status: 404,
          path: '/api/v1/draft/sheets',
          message: 'Not Found',
          hasEnvelope: false,
        }),
      ),
    ).toContain('/api/v1/draft');
  });
});
