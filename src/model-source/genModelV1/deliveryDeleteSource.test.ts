import { describe, expect, it, vi } from 'vitest';

import { createGenModelV1DeliveryDeleteSource, type DeliveryDeleteApi } from './deliveryDeleteSource';

import {
  genModelV1DatacenterDeletes,
  genModelV1DatacenterDeleteTree,
  type DatacenterDeletesResponse,
  type DatacenterDeleteTreeResponse,
} from '@/api/genModelV1Api';

/**
 * 交付删除记录的取数（gen-model #94，spec §4.14 / §4.14.1）：树与分页两条路由的查询串、`a/b ⇄ a_b` 互译、
 * 「未归属区域」走 `unassigned=true`、认不出 SITE 的那一组原样保留 `null`。
 */

const BASE = 'http://gm.test:8022';

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

const TREE: DatacenterDeleteTreeResponse = {
  total: 9,
  unassigned: 2,
  superseded: 1,
  unassigned_superseded: 0,
  nouns: ['BRAN', 'EQUI'],
  sites: [
    {
      site_refno: '24381/2',
      site_name: '/1PTU-PIPE',
      site_deleted: false,
      count: 5,
      superseded_count: 1,
      zones: [
        { zone_refno: '24381/5', zone_name: '/1PTU-PIPE-Z1', zone_deleted: false, count: 3, superseded_count: 1 },
        { zone_refno: '24381/6', zone_name: '/1PTU-PIPE-Z2', zone_deleted: true, count: 2, superseded_count: 0 },
      ],
    },
    {
      site_refno: null,
      site_name: null,
      site_deleted: false,
      count: 2,
      superseded_count: 0,
      zones: [{ zone_refno: '24381/99', zone_name: null, zone_deleted: false, count: 2, superseded_count: 0 }],
    },
  ],
};

const PAGE: DatacenterDeletesResponse = {
  items: [{
    refno: '24381/31',
    name: '/A-OLD',
    type: 'BRAN',
    zone_refno: '24381/5',
    dbnum: 7997,
    sesno: 12,
    sesno_time: '2026-09-22T02:00:00+00:00',
    reason: 'renamed',
    published: true,
    published_status: 'Insert',
    superseded: true,
    superseded_by: '24381/931',
  }, {
    refno: '24381/71',
    name: '/E-1',
    type: 'EQUI',
    zone_refno: null,
    dbnum: 7997,
    sesno: 17,
    sesno_time: null,
    reason: 'deleted',
    published: true,
    published_status: null,
    superseded: false,
    superseded_by: null,
  }],
  total: 2,
  start: 0,
  limit: 200,
  has_more: false,
};

describe('genModelV1DatacenterDeleteTree / genModelV1DatacenterDeletes 的查询串', () => {
  it('树带 dbnum / reason / q / noun；分页按 ZONE 时 refno 转成 a/b', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(TREE));
    await genModelV1DatacenterDeleteTree({ dbnum: 7997, reason: 'renamed', q: '/C-CO', noun: 'BRAN' }, { baseUrl: BASE, fetchImpl });
    const treeUrl = new URL(String(fetchImpl.mock.calls[0]![0]));
    expect(treeUrl.pathname).toBe('/api/v1/datacenter/deletes/tree');
    expect(Object.fromEntries(treeUrl.searchParams)).toEqual({ dbnum: '7997', reason: 'renamed', q: '/C-CO', noun: 'BRAN' });

    const pageFetch = vi.fn<typeof fetch>(async () => jsonResponse(PAGE));
    await genModelV1DatacenterDeletes({ zoneRefno: '24381_5', q: '/C-CO', noun: 'BRAN', start: 200, limit: 200 }, { baseUrl: BASE, fetchImpl: pageFetch });
    const pageUrl = new URL(String(pageFetch.mock.calls[0]![0]));
    expect(pageUrl.pathname).toBe('/api/v1/datacenter/deletes');
    expect(Object.fromEntries(pageUrl.searchParams)).toEqual({ zone_refno: '24381/5', q: '/C-CO', noun: 'BRAN', start: '200', limit: '200' });
  });

  it('「未归属区域」带 unassigned=true、不带 zone_refno，并透传 superseded 过滤', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(PAGE));
    await genModelV1DatacenterDeletes(
      { unassigned: true, superseded: false, start: 0, limit: 200 },
      { baseUrl: BASE, fetchImpl },
    );
    const url = new URL(String(fetchImpl.mock.calls[0]![0]));
    expect(url.searchParams.get('unassigned')).toBe('true');
    expect(url.searchParams.get('superseded')).toBe('false');
    expect(url.searchParams.has('zone_refno')).toBe(false);
  });
});

describe('createGenModelV1DeliveryDeleteSource', () => {
  function stubApi() {
    const api: DeliveryDeleteApi = {
      tree: vi.fn(async () => TREE),
      deletes: vi.fn(async () => PAGE),
    };
    return api;
  }

  it('树：refno 全换成 a_b，认不出 SITE 的那一组保留 null，墓碑与接替计数原样带出', async () => {
    const source = createGenModelV1DeliveryDeleteSource({ api: stubApi() });
    const tree = await source.tree();
    expect(tree.total).toBe(9);
    expect(tree.unassigned).toBe(2);
    expect(tree.superseded).toBe(1);
    expect(tree.unassignedSuperseded).toBe(0);
    expect(tree.sites[0]).toEqual({
      siteRefno: '24381_2',
      siteName: '/1PTU-PIPE',
      siteDeleted: false,
      count: 5,
      supersededCount: 1,
      zones: [
        { zoneRefno: '24381_5', zoneName: '/1PTU-PIPE-Z1', zoneDeleted: false, count: 3, supersededCount: 1 },
        { zoneRefno: '24381_6', zoneName: '/1PTU-PIPE-Z2', zoneDeleted: true, count: 2, supersededCount: 0 },
      ],
    });
    expect(tree.sites[1]).toMatchObject({ siteRefno: null, siteName: null, zones: [{ zoneRefno: '24381_99', zoneName: null }] });
  });

  it('单元：按 ZONE 透传 zoneRefno、按未归属传 unassigned；行的 refno / zone / supersededBy 换成 a_b', async () => {
    const api = stubApi();
    const source = createGenModelV1DeliveryDeleteSource({ api });
    const page = await source.records({ zoneRefno: '24381_5' }, { start: 0, limit: 200 }, { reason: 'renamed', superseded: true });
    expect(api.deletes).toHaveBeenLastCalledWith(
      { reason: 'renamed', superseded: true, zoneRefno: '24381_5', start: 0, limit: 200 },
      { signal: undefined },
    );
    expect(page.items[0]).toEqual({
      refno: '24381_31',
      name: '/A-OLD',
      type: 'BRAN',
      zoneRefno: '24381_5',
      dbnum: 7997,
      sesno: 12,
      sesnoTime: '2026-09-22T02:00:00+00:00',
      reason: 'renamed',
      superseded: true,
      supersededBy: '24381_931',
    });
    expect(page.items[1]).toMatchObject({
      refno: '24381_71',
      zoneRefno: null,
      sesnoTime: null,
      superseded: false,
      supersededBy: null,
    });
    expect({ total: page.total, start: page.start, hasMore: page.hasMore }).toEqual({ total: 2, start: 0, hasMore: false });

    await source.records({ unassigned: true }, { start: 200, limit: 200 });
    expect(api.deletes).toHaveBeenLastCalledWith({ unassigned: true, start: 200, limit: 200 }, { signal: undefined });
  });
});
