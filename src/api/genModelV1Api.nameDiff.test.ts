import { describe, expect, it, vi } from 'vitest';

import { genModelV1IncrementView, genModelV1NameDiff, type NameDiffReportDto } from '@/api/genModelV1Api';

const BASE = 'http://gm.test:8022';

function makeOkReport(body: Partial<NameDiffReportDto> = {}): Response {
  const payload: NameDiffReportDto = {
    dbnum: 8000,
    baseline: 'sessions',
    a: 787,
    target_sesno: 788,
    rules: {
      auto_name_prefixes: ['/Copy-of-'],
      pure_metadata: 'manifest',
      read_manifest: { repo: 'happyrust/rs-server', commit: '14368d5', path: 'schema/read_set.json' },
    },
    counts: { added: 0, deleted: 0, modified: 0, unchanged: 0, renumbered: 0, never_published: 0 },
    units: [],
    rows: [],
    duplicates: [],
    same_name_elsewhere: [],
    skipped: { unnamed: 0, auto_named: 0, unnamed_units: 0 },
    truncated: false,
    next_cursor: null,
    elapsed_ms: 5,
    stats: {
      base_elements: 0,
      target_elements: 0,
      candidates: 0,
      compared: 0,
      index_diff_ms: 0,
      scan_ms: 0,
      compare_ms: 0,
      baseline_groups: 0,
      non_unit_version_records: 0,
    },
    ...body,
  };
  return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

describe('genModelV1NameDiff', () => {
  it('显式两会话与范围 refno（a_b 转 a/b）+ category + unchanged=all 查询串正确发出', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => makeOkReport());
    await genModelV1NameDiff(
      {
        dbnum: 8000,
        a: 787,
        b: 788,
        refnos: ['24384_26600', '24384/26601'],
        categories: ['modified', 'unchanged'],
        unchanged: 'all',
        rows: true,
        limit: 100,
        cursor: '200',
      },
      { baseUrl: BASE, fetchImpl, identity: { project: 'AvevaMarineSample', mdb: '/ALL' } },
    );
    const url = new URL(String(fetchImpl.mock.calls[0]![0]));
    expect(url.pathname).toBe('/api/v1/name-diff');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      project: 'AvevaMarineSample',
      mdb: '/ALL',
      dbnum: '8000',
      a: '787',
      b: '788',
      refno: '24384/26600,24384/26601',
      category: 'modified,unchanged',
      unchanged: 'all',
      rows: '1',
      limit: '100',
      cursor: '200',
    });
  });

  it('批次窗口入口只发 from+b；缺省提资基准入口只发 dbnum', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => makeOkReport());
    await genModelV1NameDiff({ dbnum: 8000, from: 780, b: 788, rows: false }, { baseUrl: BASE, fetchImpl });
    const windowUrl = new URL(String(fetchImpl.mock.calls[0]![0]));
    expect(Object.fromEntries(windowUrl.searchParams)).toEqual({ dbnum: '8000', from: '780', b: '788', rows: '0' });

    await genModelV1NameDiff({ dbnum: 8000 }, { baseUrl: BASE, fetchImpl });
    const pubUrl = new URL(String(fetchImpl.mock.calls[1]![0]));
    expect(Object.fromEntries(pubUrl.searchParams)).toEqual({ dbnum: '8000' });
  });
});

describe('genModelV1IncrementView', () => {
  it('保留 SITE 原名、时间边界、两种勾选和第 0 页，使用只读请求', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ items: [] }));
    const since = '2026-12-01T00:00:00+08:00';
    const until = '2026-12-02T00:00:00+08:00';
    await genModelV1IncrementView(
      { dbnum: 8000, site: ' /SITE&A ', since, until, by_name: true, by_unit: false, cursor: 0, limit: 100 },
      { baseUrl: BASE, fetchImpl, identity: { project: 'Sample' } },
    );
    const [input, init] = fetchImpl.mock.calls[0]!;
    const url = new URL(String(input));
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store' });
    expect(url.pathname).toBe('/api/v1/increment-view');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      dbnum: '8000', project: 'Sample', site: '/SITE&A', since, until,
      by_name: 'true', by_unit: 'false', cursor: '0', limit: '100',
    });
  });

  it('批次用 from/b，固定会话对用 a/b，空白 SITE 不传', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ items: [] }));
    const common = { dbnum: 8000, site: ' ', b: 31, by_name: false, by_unit: true };
    await genModelV1IncrementView({ ...common, from: 29 }, { baseUrl: BASE, fetchImpl });
    await genModelV1IncrementView({ ...common, a: 25, cursor: 100 }, { baseUrl: BASE, fetchImpl });
    const params = fetchImpl.mock.calls.map(([input]) => Object.fromEntries(new URL(String(input)).searchParams));
    expect(params).toEqual([
      { dbnum: '8000', from: '29', b: '31', by_name: 'false', by_unit: 'true' },
      { dbnum: '8000', a: '25', b: '31', by_name: 'false', by_unit: 'true', cursor: '100' },
    ]);
  });
});
