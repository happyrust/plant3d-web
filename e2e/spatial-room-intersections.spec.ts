import { expect, test, type Page } from '@playwright/test';

import { FIXTURE, fillCenter, openSpatialUiPage, readStoreState, setRadiusMeters, waitForSettled } from './helpers/spatialQueryGenModelV1';

test.use({ serviceWorkers: 'block', video: 'off' });

// 离线回放后端 R320 网格测试的相邻两个半径。测试用房间拓扑和构件树相互独立。
const center = { x: 5400, y: 4700, z: 300, source: 'position' };
const room = { refno: '7997_320', room_num: 'R320', name: '/1RX-RM03-R320', intersects_range: true, count: 0, tube_count: 0, specs: [] };

// 合成一间有构件的房间，验证筛选不会把另一间的构件操作带到仅相交的结果中。
const component = { refno: FIXTURE.leafValv, noun: 'VALV', distance: 200 };
const occupied = {
  refno: '7997_321', room_num: 'R321', name: '/1RX-RM03-R321', count: 1, tube_count: 0,
  specs: [{
    spec_value: 3, count: 1, tube_count: 0, others: { count: 0, by_noun: [] },
    unit_types: [{
      noun: 'BRAN', count: 1, tube_count: 0, units: [{
        refno: FIXTURE.bran, noun: 'BRAN', name: '支管', count: 1, tube_count: 0,
        min_distance: component.distance, elements: [component], tubes: [],
      }],
    }],
  }],
};

async function replay(page: Page, origin: string, mixed = false) {
  const queries: URL[] = [];
  const user = { id: '1', username: 'tester', name: '设计员', role: 'designer' };
  let legacy = false;
  function response(url: URL) {
    const { pathname: path, searchParams: params } = url;
    if (path.endsWith('/health')) return { status: 'ok', spatial_tree: { state: 'ready_empty' } };
    if (path.endsWith('/dbnums')) return { dbnums: [{ dbnum: FIXTURE.dbnum, ref0s: [24381, 7997], dbtype: 'DESI' }] };
    if (path.endsWith('/tree/roots')) return { source: 'direct', project: FIXTURE.project, mdb: 'MARINE', nodes: [] };
    if (path.endsWith('/tree/ancestors')) return { source: 'direct', refnos: [room.refno] };
    if (path.endsWith('/users/me')) return { success: true, user };
    if (path.includes('/api/users')) return { success: true, users: [user] };
    if (path.endsWith('/tasks')) return { success: true, tasks: [], total: 0 };
    if (path.endsWith('/spatial/rooms')) return { rooms: [], status: 'ready' };
    if (path.endsWith('/spatial/negative-nouns')) return { nouns: [] };
    if (path.endsWith('/element/attributes')) {
      return { source: 'direct', refno: '7997/320', noun: 'FRMW', dbnum: FIXTURE.dbnum, complete: true, attributes: [] };
    }
    if (!path.includes('/spatial/nearby')) return {};
    queries.push(url);
    const radius = Number(params.get('radius'));
    const count = mixed ? 1 : 0;
    const common = {
      center, radius, shape: 'sphere', total_count: count, match_revision: [radius, count].join('-'),
      spatial_state: mixed ? 'ready' : 'ready_empty', coverage: 'global-tree', truncated_candidates: false, candidate_count: count, candidate_cap: 200000,
    };
    if (!path.endsWith('/tree')) {
      return { ...common, results: mixed ? [component] : [], returned_count: count, per_page: 1, page: 1, has_more: false,
        groups: [], spec_groups: [], filter_options: { nouns: [], spec_values: [] } };
    }
    const enabled = !legacy && params.get('include_intersecting_rooms') === '1';
    const rooms = [...(mixed ? [occupied] : []), ...(enabled && radius >= 10456 ? [room] : [])];
    return {
      ...common, tree_revision: [radius, enabled].join('-'), rooms, room_intersections: enabled ? 'complete' : undefined,
      total_tube_count: 0, tubes_truncated: false, leaves_inline: true, leaf_count: count, leaf_cap: 5000, delivery_unit_types: mixed ? ['BRAN'] : [],
      room_status: { rooms: rooms.map(({ refno, room_num }) => ({ refno, room_num })), source: 'memory', matched: count, unresolved: 0, definition_version: 'fixture', library_alignment_current: null },
    };
  }
  await page.routeWebSocket(url => url.origin.replace(/^ws/, 'http') !== origin, ws => ws.close());
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (/^\/(api|gm|files)\//.test(url.pathname)) return route.fulfill({ json: response(url) });
    return url.origin === origin && route.request().method() === 'GET' ? route.continue() : route.abort();
  });
  return { queries, useOldService: () => { legacy = true; } };
}

for (const mode of ['range', 'distance'] as const) {
  test((mode === 'range' ? '查看范围' : '查看周边物项') + '可以单独查看相交房间，构件集合不变', async ({ page, baseURL }) => {
    if (mode === 'distance') await page.setViewportSize({ width: 320, height: 640 });
    const origin = new URL(baseURL!).origin;
    const { queries, useOldService } = await replay(page, origin);
    const { pageErrors } = await openSpatialUiPage(page, { withModel: false, mode, extraParams: { gm_backend: origin } });
    const drawer = page.getByTestId('spatial-query-drawer');
    const flag = page.getByTestId('spatial-include-intersecting-rooms');
    const row = page.getByTestId('spatial-tree-intersection');
    const submit = async (meters: number) => {
      await setRadiusMeters(page, meters);
      const tree = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/spatial/nearby/tree'));
      await page.getByTestId('spatial-radius-input').press('Enter');
      const params = new URL((await tree).url()).searchParams;
      await waitForSettled(page);
      expect(params.get('radius')).toBe(String(Math.round(meters * 1000)));
      expect(['x', 'y', 'z'].map(key => Number(params.get(key)))).toEqual([center.x, center.y, center.z]);
      return params.get('include_intersecting_rooms');
    };

    await fillCenter(page, center, { source: mode === 'range' ? '手输坐标' : '通过坐标' });
    await expect(flag).not.toBeChecked();
    expect(await submit(10.456)).toBeNull();
    await expect(row).toHaveCount(0);
    await flag.check();
    await expect(page.getByTestId('spatial-intersections-pending')).toBeVisible();
    expect(await submit(10.455)).toBe('1');
    await expect(page.getByTestId('spatial-tree')).toContainText('没有相交房间');
    expect(await submit(10.456)).toBe('1');
    await expect(row).toContainText('R320');
    await expect(page.getByTestId('spatial-tree-summary')).toContainText('1 间房 · 0 个专业 · 0 个最小交付单元');
    await expect(page.getByTestId('spatial-summary')).toContainText('0 个构件');
    await expect(page.getByTestId('spatial-load-unloaded')).toHaveCount(0);
    await expect(page.getByTestId('spatial-tree-toggle')).toHaveCount(0);
    expect(await readStoreState(page)).toMatchObject({ total: 0, items: [], fullMatchesCount: 0 });
    expect(await drawer.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const scroll = el.querySelector('.query-scroll')!;
      return rect.left >= 0 && rect.right <= window.innerWidth && scroll.scrollWidth <= scroll.clientWidth;
    })).toBe(true);

    const attributes = page.waitForRequest(req => new URL(req.url()).pathname.endsWith('/element/attributes'));
    await row.press('Enter');
    expect((await attributes).postDataJSON()).toMatchObject({ refno: '7997/320' });
    await expect(row).toHaveAttribute('aria-current', 'true');
    await page.getByTestId('spatial-view-list').click();
    await expect(flag).toHaveCount(0);
    await expect(row).toHaveCount(0);
    await page.getByTestId('spatial-view-tree').click();
    await expect(flag).toBeChecked();
    await expect(row).toHaveCount(1);
    useOldService();
    expect(await submit(11)).toBe('1');
    await expect(drawer).toContainText('未返回相交房间');
    await expect(row).toHaveCount(0);
    expect(queries.filter(url => !url.pathname.endsWith('/tree') && url.searchParams.has('include_intersecting_rooms'))).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
}

test('混合结果筛选时保留房间属性，取消筛选恢复原专业、单元和构件操作', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const { queries } = await replay(page, origin, true);
  const { pageErrors } = await openSpatialUiPage(page, { withModel: false, mode: 'range', extraParams: { gm_backend: origin } });
  const byId = (id: string) => page.getByTestId('spatial-' + id);
  await fillCenter(page, center, { source: '手输坐标' });
  await byId('include-intersecting-rooms').check();
  await setRadiusMeters(page, 10.456);
  await byId('submit').click();
  await expect(byId('tree-summary')).toContainText('2 间房 · 1 个专业 · 1 个最小交付单元');
  await expect(byId('tree-unit')).toHaveAttribute('data-refno', FIXTURE.bran);
  await expect(byId('load-unloaded')).toBeEnabled();
  const before = await readStoreState(page);
  expect(before).toMatchObject({ total: 1, items: [{ refno: component.refno }], fullMatchesCount: 1 });
  const reads = queries.length;
  await page.getByTestId('copy-refnos-menu').click();
  await expect(page.getByTestId('copy-refnos-options')).toBeVisible();
  await byId('tree-intersection-filter').check();
  await expect(byId('tree-room')).toHaveCount(1);
  await expect(byId('tree-intersection')).toContainText('R320');
  await expect(byId('result-actions')).toContainText('当前显示 1 间');
  await expect(byId('load-unloaded')).toHaveCount(0);
  await expect(page.getByTestId('copy-refnos-menu')).toHaveCount(0);
  await expect(byId('query-drawer').getByLabel('隔离结果', { exact: true })).toHaveCount(0);
  await byId('tree-intersection-filter').uncheck();
  await expect(byId('tree-room')).toHaveCount(2);
  await expect(page.getByTestId('copy-refnos-options')).toHaveCount(0);
  await byId('tree-search').fill('=7997/320');
  await expect(byId('tree-room')).toHaveCount(1);
  await expect(byId('load-unloaded')).toHaveCount(0);
  await byId('tree-search').press('Escape');
  await expect(byId('tree-unit')).toHaveAttribute('data-refno', FIXTURE.bran);
  await expect(byId('load-unloaded')).toBeEnabled();
  expect(await readStoreState(page)).toEqual(before);
  expect(queries).toHaveLength(reads);
  expect(pageErrors).toEqual([]);
});
