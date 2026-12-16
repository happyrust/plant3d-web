/**
 * 空间查询抽屉 · gen-model-v1 源真机回归。
 *
 * 由 plan `docs/plans/2026-09-13-spatial-range-query-gen-model-v1-memory-tree-plan.md` §7
 * 「功能测试记录（2026-09-14 01:30）」那批 `%TEMP%\spatial-ui-*.mjs` 脚本（32 项自动检查 + headed 补核的「拾取中心」）
 * 整理而来，用例逐条对应那份记录：手输坐标 / 形状 / 排序、翻页、过滤、当前选中（BRAN 子树盒 · 叶子 · owner 兜底）、
 * 结果动作（全部显示 / 隔离 / 恢复 / 眼睛 / 飞行 / 复制 / 加载未加载）、大数量确认框、距离查询、错误路径、URL 入口、拾取中心。
 *
 * 2026-09-20 PR-B2（plan `2026-09-20-spatial-room-hierarchy-tree-plan.md` §4.4）把结果区剪辑成一排图标：动作按 `aria-label` 找
 * （「全部显示」等名字不变）；「加载当前页」并进「加载未加载」（平铺态只补本页，`data-testid="spatial-load-unloaded"`）；
 * 「复制 Refno」点开二选（本页 / 全部）；构件行单行 `spatial-result-row`；查询中心并进摘要第二行；覆盖面提示缩成一句、全文在 title。
 *
 * 数量断言一律**取自服务端响应**而不写死（记录里的 16 / 1387 项是当时那棵 54 979 条的树给的；换台服务数字就不同）：
 * 翻页 / 确认框这类要「结果够多」的用例在结果不够时 `test.skip` 说明原因。
 *
 * 前置：gen-model 在 `GEN_MODEL_V1_BASE_URL`（缺省 `http://127.0.0.1:8022`）、空间树 ready、服务认得 AvevaMarineSample（7997）；
 * 页面走 Playwright `baseURL` 的 Vite dev server。不满足就整文件跳过。想轻一点：`--workers=1`；「拾取中心」只在 `--headed` 下跑。
 *
 * 状态：**2026-09-20 真机跑过一遍**——dev `:3111` + `:8027`（`gen-model-model-cache@805170bd4` release、mem 档、`room_membership=true`、
 * 7997 整库 ensure 后 61 807 条），`--workers=1` 下 9 passed / 1 skipped（拾取中心要 `--headed`）。当天顺手修的三处不是功能问题：
 * 裸 `import('/src/…')` 在 HMR 过的 dev 上另起模块实例（改经 `__appModuleUrl`）、Windows 剪贴板 CRLF、
 * 树里同一 refno 多条条目时 store 按 refno 去重（比对按去重后的集合）。记录见
 * `docs/verification/spatial-query-room-discipline-2026-09-20/README.md` §3。
 */
import { expect, test } from '@playwright/test';

import {
  FIXTURE,
  GEN_MODEL_BASE,
  errorBanner,
  expandAdvanced,
  expandResults,
  expectPointClose,
  expectedRowOrder,
  fetchGenerationRootRefnos,
  fetchServerCenter,
  fillCenter,
  nextNearby,
  openCopyRefnosMenu,
  openSpatialUiPage,
  paramPoint,
  probeGenModelForSpatialUi,
  readNearby,
  readStoreState,
  readSummary,
  resultRow,
  resultRowRefnos,
  sceneObjectStates,
  sceneOverview,
  selectRefno,
  setPageLimit,
  setRadiusMeters,
  submitAndCapture,
  toSlashRefno,
  waitForSettled,
  type NearbyResponseBody,
} from './helpers/spatialQueryGenModelV1';

test.setTimeout(300_000);

test.beforeEach(async () => {
  const reason = await probeGenModelForSpatialUi();
  test.skip(reason !== null, reason ?? '');
});

/** 服务端页里的 refno（v1 一律 `a_b`）。 */
function serverRefnos(body: NearbyResponseBody): string[] {
  return (body.results ?? []).map((item) => item.refno);
}

test('范围 · 手输坐标：球形 2 m 发 x/y/z + shape + per_page，摘要与行序对得上服务端页，v1 源有覆盖面提示、专业筛选 / 房间块 / 「按专业」在（ADR 0067）；立方体 ≥ 球形；排序参数透传：按距离非降、按专业发 spec_distance 且页内 spec_value 非降', async ({ page }) => {
  const { pageErrors } = await openSpatialUiPage(page, { mode: 'range' });
  const center = await fetchServerCenter(FIXTURE.bran);
  expect(center, `nearby?refno=${toSlashRefno(FIXTURE.bran)} 应给出 refno_aabb_center`).not.toBeNull();

  await fillCenter(page, center!);
  await setRadiusMeters(page, 2);
  await setPageLimit(page, 20);

  const sphere = await submitAndCapture(page);
  expect(sphere.status).toBe(200);
  expectPointClose(paramPoint(sphere.params), center!, 0.01);
  expect(sphere.params.get('radius')).toBe('2000');
  expect(sphere.params.get('shape')).toBe('sphere');
  expect(sphere.params.get('per_page')).toBe('20');
  expect(sphere.params.get('page')).toBe('1');
  expect(sphere.params.has('refno')).toBe(false);
  expect(sphere.body.total_count ?? 0).toBeGreaterThan(0);

  // 摘要 = 服务端 total_count + 本地独有项（已加载但树里没有的 TUBI，P5 追加在第 1 页末尾）
  const summary = await readSummary(page);
  const store = await readStoreState(page);
  const viewerLocal = store.items.filter((item) => item.matchedBy === 'viewer-local');
  expect(summary.total).toBe((sphere.body.total_count ?? 0) + viewerLocal.length);
  expect(summary.currentPage).toBe((sphere.body.returned_count ?? 0) + viewerLocal.length);
  // 多盒构件在服务端分页前取最近的一个，列表每行对应一个构件，查看器独有项排在最后。
  expect(sphere.params.get('dedup_refno')).toBe('true');
  const serverPageUnique = [...new Set(serverRefnos(sphere.body))];
  expect(serverPageUnique).toHaveLength(sphere.body.returned_count!);
  expect(store.items.slice(0, serverPageUnique.length).map((item) => item.refno)).toEqual(serverPageUnique);

  await expandResults(page);
  expect(await resultRowRefnos(page)).toEqual(expectedRowOrder(store.items));
  await expect(page.getByTestId('spatial-coverage-hint')).toBeVisible();

  // 立方体：边长 2r 的盒包住同半径的球，命中只多不少
  await expandAdvanced(page);
  // ADR 0067（2026-09-20）：v1 源也有专业维度（服务端按 SITE 名派生）与房间过滤块——此前这里断言两者**不存在**。
  // 房间块画不画只看源认不认（v1 认）；服务端此刻能不能（room_membership 开关 / 模型就绪）是块里的一句话，不在这里断言。
  await expect(page.getByTestId('spec-filter')).toBeVisible();
  await expect(page.getByTestId('room-filter')).toHaveCount(1);
  await expect(page.getByTestId('spatial-sort-specThenDistance')).toBeVisible();
  await page.getByRole('button', { name: '立方体', exact: true }).click();
  const cube = await submitAndCapture(page, (params) => params.get('shape') === 'cube');
  expect(cube.status).toBe(200);
  expect(cube.body.total_count ?? 0).toBeGreaterThanOrEqual(sphere.body.total_count ?? 0);
  await expandAdvanced(page);
  await page.getByRole('button', { name: '球形', exact: true }).click();

  // 改排序：已有结果时立刻沿用同一请求重查（P1），只换 sort
  const byName = nextNearby(page, (params) => params.get('sort') === 'name');
  await page.getByTestId('spatial-sort-nameAsc').click();
  expect((await byName).status).toBe(200);
  // v1 只为本页补名字、全集按 Noun / Refno 近似排：按钮下方有提示
  await expect(page.getByTestId('spatial-sort-name-hint')).toBeVisible();

  const byDistance = nextNearby(page, (params) => params.get('sort') === 'distance');
  await page.getByTestId('spatial-sort-distanceAsc').click();
  const distances = ((await byDistance).body.results ?? []).map((item) => item.distance);
  for (let i = 1; i < distances.length; i += 1) {
    expect(distances[i]!, `距离序第 ${i} 项`).toBeGreaterThanOrEqual(distances[i - 1]!);
  }
  await expect(page.getByTestId('spatial-sort-name-hint')).toHaveCount(0);

  // 「按专业」：适配器同名直通 sort=spec_distance（2026-09-20 起服务端认这一档），页内 spec_value 非降、同专业内距离非降
  const bySpec = nextNearby(page, (params) => params.get('sort') === 'spec_distance');
  await page.getByTestId('spatial-sort-specThenDistance').click();
  const specPage = (await bySpec).body.results ?? [];
  for (let i = 1; i < specPage.length; i += 1) {
    const prev = specPage[i - 1]!;
    const next = specPage[i]!;
    expect(next.spec_value ?? 0, `专业序第 ${i} 项`).toBeGreaterThanOrEqual(prev.spec_value ?? 0);
    if ((next.spec_value ?? 0) === (prev.spec_value ?? 0)) {
      expect(next.distance, `同专业第 ${i} 项按距离`).toBeGreaterThanOrEqual(prev.distance);
    }
  }
  await page.getByTestId('spatial-sort-distanceAsc').click();

  await expect(errorBanner(page)).toHaveCount(0);
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

type TreeTubeBody = { ordinal: number; from: string; to: string; from_noun: string; to_noun: string; distance: number; length: number; invalid: boolean };
type TreeUnitBody = { refno: string; noun: string; name: string | null; count: number; tube_count?: number; elements?: { refno: string }[]; tubes?: TreeTubeBody[] };
type TreeResponseBody = {
  total_count: number;
  total_tube_count?: number;
  leaves_inline: boolean;
  rooms: { refno: string; count: number; tube_count?: number; specs: { spec_value: number; unit_types: { noun: string; units: TreeUnitBody[] }[] }[] }[];
};

for (const mode of ['range', 'distance'] as const) {
  test(`房间层级树 · ${mode} 不选房间，输入距离直接列房间与单元，跨房去重且无逐项反查`, async ({ page }) => {
    const { pageErrors } = await openSpatialUiPage(page, { mode, withModel: false });
    const room = '24381_35580';
    const center = await fetchServerCenter(room);
    test.skip(!center, '样例房间 R432 尚未生成');
    if (mode === 'range') await fillCenter(page, center!);
    else await page.getByTestId('spatial-refno-input').fill(room);
    const lookups: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.endsWith('/element/rooms')) lookups.push(request.url());
    });
    const pending = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/spatial/nearby/tree'), { timeout: 60_000 });
    await setRadiusMeters(page, 0.5);
    await page.getByTestId('spatial-radius-input').press('Enter');
    const response = await pending;
    expect(response.status()).toBe(200);
    const params = new URL(response.url()).searchParams;
    expect(params.has('rooms')).toBe(false);
    expect(params.get('radius')).toBe('500');
    if (mode === 'distance') {
      expect(params.get('refno')).toBe(toSlashRefno(room));
      expect(params.get('include_self')).toBe('false');
    } else expectPointClose(paramPoint(params), center!, 0.01);
    const tree = await response.json() as TreeResponseBody;
    await waitForSettled(page);
    const realRooms = tree.rooms.filter((r) => r.refno !== 'unassigned' && r.count > 0);
    const units = new Set(tree.rooms.flatMap((r) => r.specs.flatMap((s) => s.unit_types.flatMap((g) => g.units.map((u) => u.refno)))));
    expect(realRooms.length).toBeGreaterThan(0);
    expect(units.size).toBeGreaterThan(0);
    await expect(page.getByTestId('spatial-tree-summary')).toContainText(`${realRooms.length} 间房`);
    await expect(page.getByTestId('spatial-tree-summary')).toContainText(`${units.size} 个最小交付单元`);
    await expect(page.getByTestId('spatial-summary')).toContainText(`共 ${tree.total_count} 项`);
    await expect(page.getByTestId('spatial-tree-room')).toHaveCount(tree.rooms.length);
    const store = await readStoreState(page);
    expect(store.fullMatchesCount).toBe(tree.total_count);
    expect(lookups).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
}

test('沿 BRAN 中心线查看周边，按中心线走廊归房且可以搜索和展开单元', async ({ page }) => {
  const { pageErrors } = await openSpatialUiPage(page, { mode: 'distance', withModel: false });
  await page.getByTestId('distance-source-bran-centerline').click();
  await page.getByTestId('spatial-refno-input').fill(FIXTURE.bran);
  await setRadiusMeters(page, 1);
  const pending = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/spatial/nearby/tree'));
  await page.getByTestId('spatial-submit').click();
  const response = await pending;
  expect(response.status()).toBe(200);
  const params = new URL(response.url()).searchParams;
  expect(params.get('source_mode')).toBe('bran_centerline');
  expect(params.get('refno')).toBe(toSlashRefno(FIXTURE.bran));
  expect(params.get('radius')).toBe('1000');
  expect(params.has('rooms')).toBe(false);
  const tree = await response.json() as TreeResponseBody;
  await waitForSettled(page);
  await expect(page.getByTestId('spatial-origin-edit')).toContainText('BRAN 中心线');
  await expect(page.getByTestId('spatial-summary')).toContainText(`共 ${tree.total_count} 项`);
  const room = tree.rooms.find(r => r.refno !== 'unassigned' && r.specs.some(spec => spec.unit_types.length));
  expect(room).toBeDefined();
  const search = page.getByTestId('spatial-tree-search');
  await search.fill(room!.refno);
  const row = page.locator(`[data-testid="spatial-tree-room"][data-room-refno="${room!.refno}"]`);
  await expect(row).toBeVisible();
  const type = row.getByTestId('spatial-tree-unit-type').first();
  const toggle = type.getByTestId('spatial-tree-toggle').first();
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  const unit = type.getByTestId('spatial-tree-unit').first();
  await unit.getByTestId('spatial-tree-toggle').first().click();
  await expect(unit.getByTestId('spatial-tree-leaf').first()).toBeVisible();
  const more = unit.getByTestId('spatial-tree-more').first();
  await more.press('Enter');
  const load = unit.getByTestId('spatial-tree-node-load');
  await load.press('Escape');
  await expect(more).toBeFocused();
  await expect(load).toHaveCount(0);
  await search.press('Escape');
  await expect(search).toHaveValue('');
  expect(pageErrors).toEqual([]);
});

test('大范围按需展开，失败可以重试，跨房单元共享明细，空场景过滤不逐组取数', async ({ page }) => {
  const { pageErrors } = await openSpatialUiPage(page, { mode: 'distance', withModel: false });
  const room = '24381_35580';
  await page.getByTestId('spatial-refno-input').fill(room);
  await setRadiusMeters(page, 3.5);
  const calls: URLSearchParams[] = [];
  let failFirst = true;
  await page.route('**/spatial/nearby/tree?*', async route => {
    const params = new URL(route.request().url()).searchParams;
    calls.push(params);
    if (params.has('unit') && failFirst) {
      failFirst = false;
      await route.fulfill({ status: 503, json: { code: 'spatial_not_ready', message: '空间索引更新中' } });
    } else await route.continue();
  });
  const pending = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/spatial/nearby/tree'));
  await page.getByTestId('spatial-submit').click();
  const response = await pending;
  expect(response.status()).toBe(200);
  const tree = await response.json() as TreeResponseBody;
  await waitForSettled(page);
  test.skip(tree.leaves_inline, '当前样例范围未超过明细上限');
  const state = await readStoreState(page);
  expect(state.items).toHaveLength(0);
  expect(state.fullMatchesCount).toBe(tree.total_count);
  const first = page.getByTestId('spatial-tree-room').first();
  const group = first.getByTestId('spatial-tree-unit-type').first();
  const expand = async (node: typeof group) => {
    const toggle = node.getByTestId('spatial-tree-toggle').first();
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  };
  await expand(group);
  const unit = group.getByTestId('spatial-tree-unit').first();
  const refno = (await unit.getAttribute('data-refno'))!;
  await expand(unit);
  const retry = unit.getByTestId('spatial-tree-retry');
  await expect(retry).toBeVisible();
  await expect(errorBanner(page)).toHaveCount(0);
  await retry.click();
  await expect(unit.getByTestId('spatial-tree-leaf').first()).toBeVisible({ timeout: 60_000 });
  await expect(retry).toHaveCount(0);
  const firstRoom = await first.getAttribute('data-room-refno');
  const other = tree.rooms.find(r => r.refno !== firstRoom && r.specs.some(spec => spec.unit_types.some(t => t.units.some(u => u.refno === refno))));
  if (other) {
    const parent = page.locator('[data-testid="spatial-tree-room"][data-room-refno="' + other.refno + '"]');
    await expand(parent);
    const spec = other.specs.find(s => s.unit_types.some(t => t.units.some(u => u.refno === refno)))!;
    const type = spec.unit_types.find(t => t.units.some(u => u.refno === refno))!;
    const target = parent.locator('[data-spec-value="' + spec.spec_value + '"] [data-noun="' + type.noun + '"]').first();
    await expand(target);
    const shared = target.locator('[data-testid="spatial-tree-unit"][data-refno="' + refno + '"]');
    await expand(shared);
    await expect(shared.getByTestId('spatial-tree-leaf')).toHaveCount(type.units.find(u => u.refno === refno)!.count);
  }
  await unit.getByTestId('spatial-tree-toggle').click();
  await expand(unit);
  expect(calls.filter(params => params.has('unit')).map(params => params.get('unit'))).toEqual([toSlashRefno(refno), toSlashRefno(refno)]);
  await expandAdvanced(page);
  await page.getByLabel('仅看已加载').check();
  await page.getByTestId('spatial-submit').click();
  await waitForSettled(page);
  await expect(page.getByTestId('spatial-tree')).toContainText('当前范围内没有命中的构件');
  expect(calls).toHaveLength(4);
  expect(pageErrors).toEqual([]);
});

test('展开时换版只重读一次，保留点击的路径和未提交半径', async ({ page }) => {
  const { pageErrors } = await openSpatialUiPage(page, { mode: 'distance', withModel: false });
  await page.getByTestId('spatial-refno-input').fill('24381_35580');
  await setRadiusMeters(page, 3.5);
  const calls: URLSearchParams[] = [];
  let conflicts = 1;
  await page.route('**/spatial/nearby/tree?*', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    calls.push(params);
    if (!params.has('unit') || conflicts === 0) return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    conflicts--;
    await route.fulfill({ response, json: { ...body, tree_revision: 'different' } });
  });
  await page.getByTestId('spatial-submit').click();
  await waitForSettled(page);
  const first = page.getByTestId('spatial-tree-room').first();
  const group = first.getByTestId('spatial-tree-unit-type').first();
  const toggle = group.getByTestId('spatial-tree-toggle').first();
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  const unit = group.getByTestId('spatial-tree-unit').first();
  const id = (await unit.getAttribute('data-refno'))!;
  const large = (await readStoreState(page)).items.length === 0;
  test.skip(!large, '当前样例未超过明细上限');
  await setRadiusMeters(page, 7.1);
  await unit.getByTestId('spatial-tree-toggle').first().click();
  await expect.poll(() => calls.length, { timeout: 60_000 }).toBe(4);
  await waitForSettled(page);
  await expect(unit.getByTestId('spatial-tree-leaf').first()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('spatial-radius-input')).toHaveValue('7.1');
  await test.info().attach('query-reloaded', { body: await page.getByTestId('spatial-query-drawer').screenshot(), contentType: 'image/png' });
  expect(calls.map(p => p.get('unit'))).toEqual([null, toSlashRefno(id), null, toSlashRefno(id)]);
  expect(calls.map(p => p.get('radius'))).toEqual(['3500', '3500', '3500', '3500']);

  // 连续两次冲突时，旧树与批量操作权限一起撤回。
  conflicts = 2;
  await setRadiusMeters(page, 3.5);
  await page.getByTestId('spatial-submit').click();
  await waitForSettled(page);
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  await unit.getByTestId('spatial-tree-toggle').first().click();
  await expect(page.getByRole('alert').filter({ hasText: '模型已变化' })).toBeVisible({ timeout: 60_000 });
  await test.info().attach('query-revision-conflict', { body: await page.getByTestId('spatial-query-drawer').screenshot(), contentType: 'image/png' });
  await expect(page.getByTestId('spatial-result-actions')).toHaveCount(0);
  expect(calls).toHaveLength(8);
  expect(pageErrors).toEqual([]);
});

test('同一物项区分旧版缺路由、无包围盒和房间体系不可用', async ({ page }) => {
  const { pageErrors } = await openSpatialUiPage(page, { mode: 'distance', withModel: false });
  await page.getByTestId('spatial-refno-input').fill('24381_35580');
  await setRadiusMeters(page, 0.5);
  const errors = [
    { status: 404, json: { code: 'not_found', message: '构件没有包围盒' } },
    { status: 422, json: { code: 'precondition', message: '房间未就绪', detail: { reason: 'rooms_unavailable', status: 'initializing' } } },
    { status: 405, body: '' },
    { status: 404, body: '' },
  ];
  await page.route('**/spatial/nearby/tree?*', route => route.fulfill(errors.shift()!));
  const submit = async () => {
    await page.getByTestId('spatial-submit').click();
    await waitForSettled(page);
  };
  const drawer = page.getByTestId('spatial-query-drawer');
  await submit();
  await expect(drawer.getByRole('alert')).toContainText('请先显示该构件');
  await test.info().attach('geometry-missing', { body: await drawer.screenshot(), contentType: 'image/png' });
  await submit();
  await expect(drawer.getByRole('alert')).toContainText('initializing');
  await submit();
  await expect(page.getByTestId('spatial-view-list')).toHaveAttribute('aria-pressed', 'true');
  await expandResults(page);
  await expect(drawer).toContainText('已切换为构件列表');
  await test.info().attach('route-fallback', { body: await drawer.screenshot(), contentType: 'image/png' });
  await page.getByTestId('spatial-mode-range').click();
  await fillCenter(page, { x: -6379.57, y: -11350.16, z: 5030 });
  await page.getByTestId('spatial-view-tree').click();
  if (errors.length) await submit();
  await expect(drawer.getByRole('alert')).toContainText('请切换到构件列表');
  await test.info().attach('route-missing', { body: await drawer.screenshot(), contentType: 'image/png' });
  expect(errors).toHaveLength(0);
  expect(pageErrors).toEqual([]);
});

test('320 像素下负数坐标和操作按钮完整可见，键盘输入可执行查询', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 670 });
  const { pageErrors } = await openSpatialUiPage(page, { mode: 'range', withModel: false });
  await fillCenter(page, { x: -6379.57, y: -11350.16, z: 5030 });
  await setRadiusMeters(page, 0.5);
  const drawer = page.getByTestId('spatial-query-drawer');
  for (const field of await drawer.locator('input[type="number"]').all()) {
    expect(await field.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
  await page.getByTestId('spatial-radius-input').press('Enter');
  await expect(page.getByTestId('spatial-tree-summary')).toBeVisible({ timeout: 60_000 });
  expect(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const more = page.getByTestId('spatial-tree-more').first();
  await more.press('Enter');
  await page.getByTestId('spatial-tree-node-load').first().press('Escape');
  await expect(more).toBeFocused();
  expect(pageErrors).toEqual([]);
});

test('R432 隐藏命中构件后保留跨房直管，隐藏末段后才为空', async ({ page }) => {
  const { pageErrors } = await openSpatialUiPage(page, { mode: 'range', withModel: false });
  await fillCenter(page, { x: -6379.57, y: -11350.16, z: 5030 });
  await setRadiusMeters(page, 0.5);
  const submit = async () => {
    const pending = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/spatial/nearby/tree'));
    await page.getByTestId('spatial-submit').click();
    const response = await pending;
    expect(response.ok()).toBe(true);
    await waitForSettled(page);
    return await response.json() as TreeResponseBody;
  };
  const tree = await submit();
  const units = tree.rooms.flatMap(room => room.specs.flatMap(spec => spec.unit_types.flatMap(t => t.units)));
  const keys = [...new Set(units.flatMap(unit => (unit.tubes ?? []).map(t => unit.refno + '#' + t.from + '-' + t.to + '#' + t.ordinal)))];
  test.skip(!keys.length || !tree.leaves_inline, '当前样例没有内联直段');
  expect(keys.length).toBe(tree.total_tube_count);
  const hits = (await readStoreState(page)).items.map(item => item.refno);
  expect(hits.length).toBe(tree.total_count);
  await page.getByTestId('spatial-load-unloaded').click();
  const confirm = page.getByRole('button', { name: /^加载 \d+ 个$/ });
  if (await confirm.isVisible()) await confirm.click();
  type TubeWindow = Window & { __xeokitViewer: { scene: {
    setObjectsVisible: (ids: string[], visible: boolean) => void;
    isTubeSegmentVisible: (key: string) => boolean | null;
  } } };
  const visibleKeys = () => page.evaluate(ids => ids.filter(k =>
    (window as unknown as TubeWindow).__xeokitViewer.scene.isTubeSegmentVisible(k)), keys);
  await expect.poll(visibleKeys, { timeout: 90_000 }).toEqual(keys);
  await waitForSettled(page);
  await page.evaluate(ids => (window as unknown as TubeWindow).__xeokitViewer.scene.setObjectsVisible(ids, false), hits);
  expect(await visibleKeys()).toEqual(keys);
  await expandAdvanced(page);
  await page.getByLabel('仅看当前可见').check();
  await submit();
  await expect(page.getByTestId('spatial-summary')).toContainText('0 个构件 · ' + keys.length + ' 段直管');
  await expect(page.getByTestId('spatial-load-unloaded')).toBeDisabled();
  await expect(page.getByTestId('copy-refnos-menu')).toBeDisabled();
  expect((await readStoreState(page)).fullMatchesCount).toBe(0);
  const rooms = tree.rooms.filter(room => room.tube_count);
  await expect(page.getByTestId('spatial-tree-room')).toHaveCount(rooms.length);
  for (const key of keys) {
    const root = key.split('#')[0]!;
    const room = rooms.find(r => r.specs.some(s => s.unit_types.some(t => t.units.some(u => u.refno === root && u.tube_count))))!;
    const parent = page.locator('[data-testid="spatial-tree-room"][data-room-refno="' + room.refno + '"]');
    const toggle = parent.getByTestId('spatial-tree-toggle').first();
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    const unit = parent.locator('[data-testid="spatial-tree-unit"][data-refno="' + root + '"]');
    const open = unit.getByTestId('spatial-tree-toggle').first();
    if (await open.getAttribute('aria-expanded') === 'false') await open.click();
    const row = unit.locator('[data-tube-key="' + key + '"]');
    await expect(row.getByTestId('spatial-tree-tube-locate')).toBeEnabled();
    if (key === keys[0]) await test.info().attach('tubes-only', { body: await page.getByTestId('spatial-query-drawer').screenshot(), contentType: 'image/png' });
    await row.getByTestId('spatial-tree-tube-visibility').click();
    await expect.poll(visibleKeys).not.toContain(key);
    await submit();
    const count = (await visibleKeys()).length;
    if (count) await expect(page.getByTestId('spatial-summary')).toContainText(count + ' 段直管');
  }
  await expect(page.getByTestId('spatial-tree')).toContainText('当前范围内没有命中的构件');
  expect(pageErrors).toEqual([]);
});

test('大范围只看已加载时分批读取，计数与场景一致，切换列表和翻页不逐项查房', async ({ page }) => {
  const { pageErrors } = await openSpatialUiPage(page, { mode: 'range' });
  const calls: URLSearchParams[] = [];
  const lookups: string[] = [];
  page.on('request', request => {
    const u = new URL(request.url());
    if (u.pathname.endsWith('/spatial/nearby/tree')) calls.push(u.searchParams);
    if (u.pathname.endsWith('/element/rooms')) lookups.push(u.pathname);
  });
  const center = (await fetchServerCenter(FIXTURE.bran))!;
  await fillCenter(page, center);
  await setRadiusMeters(page, 8.5);
  await expandAdvanced(page);
  await page.getByLabel('仅看已加载').check();
  const pending = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/spatial/nearby/tree'), { timeout: 90_000 });
  await page.getByTestId('spatial-submit').click();
  const first = await pending;
  expect(first.status()).toBe(200);
  const body = await first.json() as TreeResponseBody & { leaf_pages?: number };
  test.skip(body.leaves_inline || !body.leaf_pages, '当前服务或数据没有触发批量读取');
  await waitForSettled(page);
  expect(calls.map(p => p.get('leaf_page')).sort()).toEqual(Array.from({ length: body.leaf_pages! }, (_, i) => String(i + 1)).sort());
  const loaded = await readStoreState(page);
  expect(loaded.items.length).toBeGreaterThan(0);
  expect(loaded.items.every(item => item.loaded)).toBe(true);
  expect(loaded.fullMatchesCount).toBe(loaded.items.length);
  await expect(page.getByTestId('spatial-summary')).toContainText('共 ' + loaded.items.length + ' 项');
  await expandAdvanced(page);
  await page.getByLabel('仅看已加载').uncheck();
  await setRadiusMeters(page, 3);
  await page.getByTestId('spatial-submit').click();
  await waitForSettled(page);
  await page.getByTestId('spatial-radius-input').fill('0.2');
  await page.getByTestId('spatial-view-list').click();
  await waitForSettled(page);
  await expect(page.getByTestId('spatial-room-list-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('spatial-radius-input')).toHaveValue('0.2');
  const next = page.getByTestId('spatial-result-page-next');
  await expect(next).toBeEnabled();
  const second = nextNearby(page, params => params.get('page') === '2');
  await next.click();
  expect((await second).params.get('radius')).toBe('3000');
  await waitForSettled(page);
  await page.getByTestId('spatial-view-tree').click();
  await waitForSettled(page);
  expect(calls.at(-1)?.get('radius')).toBe('3000');
  await expect(page.getByTestId('spatial-radius-input')).toHaveValue('0.2');
  expect(lookups).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('房间层级树 · 直段行（方案 B）：选了房间的查询打 nearby/tree 且恒带 tubes=1；BRAN 单元行尾「N 段直管」、展开后构件行之后的直段行数 = 响应里该单元 tubes.length、无效段带小标；摘要带「M 段直管」；点直段行 = 全局选中所属 BRAN；逐段眼睛（T4）：未加载先提示，单元「加载」后只藏那一段（scene.isTubeSegmentVisible）、单元「仅显示」整条覆盖清掉逐段隐藏；老服务端（响应没有 total_tube_count）整条用例跳过', async ({ page }) => {
  const room = '24381_35580';
  const { pageErrors } = await openSpatialUiPage(page, { mode: 'range' });
  const center = await fetchServerCenter(room);
  test.skip(center === null, `nearby?refno=${toSlashRefno(room)} 没给出中心（房间 R432 不在这台服务上）`);

  await fillCenter(page, center!);
  await setRadiusMeters(page, 3);
  await expandAdvanced(page);
  await expect(page.getByTestId('room-filter')).toHaveCount(1);
  const roomInput = page.getByTestId('room-search-input');
  test.skip(!(await roomInput.isEnabled().catch(() => false)), '房间过滤此刻不可用（房间体制未就绪）');
  await roomInput.fill('R432');
  await roomInput.press('Enter');
  await expect(page.locator('[data-testid="room-chip"][data-room-refno="24381_35580"]')).toBeVisible();

  const pendingTree = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/api/v1/spatial/nearby/tree') && !new URL(response.url()).searchParams.has('unit'), { timeout: 60_000 });
  await page.getByRole('button', { name: '执行空间查询', exact: true }).click();
  const treeResponse = await pendingTree;
  expect(treeResponse.status()).toBe(200);
  const treeUrl = new URL(treeResponse.url());
  expect(treeUrl.searchParams.get('tubes'), '两条树路由恒带 tubes=1').toBe('1');
  expect(treeUrl.searchParams.get('rooms'), 'v1 请求里 refno 一律 a/b').toBe(toSlashRefno(room));
  const tree = await treeResponse.json() as TreeResponseBody;
  await waitForSettled(page);
  test.skip(typeof tree.total_tube_count !== 'number', '服务端不认 tubes=1（老构建），树里没有直段信息');

  await expandResults(page);
  await expect(page.getByTestId('spatial-tree-panel')).toBeVisible({ timeout: 30_000 });
  // 直管与去重构件数分别计数。
  if ((tree.total_tube_count ?? 0) > 0) {
    await expect(page.getByTestId('spatial-summary')).toContainText(`共 ${tree.total_count} 项（去重） · ${tree.total_tube_count} 段直管`);
  }

  // 找一个带直段、叶子已内联的 BRAN 单元
  const roomNode = tree.rooms.find((entry) => entry.refno === room) ?? tree.rooms[0]!;
  const withTubes = roomNode.specs.flatMap((spec) => spec.unit_types.filter((group) => group.noun === 'BRAN').flatMap((group) => group.units))
    .find((unit) => (unit.tubes?.length ?? 0) > 0 && Array.isArray(unit.elements));
  test.skip(!withTubes, '响应里没有带直段的 BRAN 单元（或叶子未内联）');
  const unit = withTubes!;
  const branchType = page.locator('[data-testid="spatial-tree-unit-type"][data-noun="BRAN"]').first().getByTestId('spatial-tree-toggle').first();
  if ((await branchType.getAttribute('aria-expanded')) === 'false') await branchType.click();
  const unitEl = page.locator(`[data-testid="spatial-tree-panel"] [data-testid="spatial-tree-unit"][data-refno="${unit.refno}"]`).first();
  await expect(unitEl).toBeVisible();
  await expect(unitEl.getByTestId('spatial-tree-tube-count').first()).toHaveText(`${unit.tube_count} 段直管`);
  await unitEl.getByTestId('spatial-tree-toggle').first().click();
  const leafRows = unitEl.locator('[data-testid="spatial-tree-leaf"]');
  const tubeRows = unitEl.locator('[data-testid="spatial-tree-tube-row"]');
  await expect(leafRows).toHaveCount(unit.elements!.length);
  await expect(tubeRows).toHaveCount(unit.tubes!.length);
  // 构件行在前、直段行在后；行文字「直管 A → B 长度」；无效段带小标
  const firstTube = unit.tubes![0]!;
  await expect(tubeRows.first()).toContainText(`${firstTube.from_noun} → ${firstTube.to_noun}`);
  expect(await tubeRows.first().evaluate((el, leafCount) => {
    const leaves = el.parentElement!.parentElement!.querySelectorAll('[data-testid="spatial-tree-leaf"]');
    return leaves.length === leafCount && !!leaves[leafCount - 1] && (leaves[leafCount - 1]!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  }, unit.elements!.length), '直段行排在构件行之后').toBe(true);
  const invalidCount = unit.tubes!.filter((tube) => tube.invalid).length;
  await expect(unitEl.locator('[data-testid="spatial-tree-tube-invalid"]')).toHaveCount(invalidCount);
  // 直段行的眼睛是自己的一颗（逐段），不是构件行那颗；BRAN 没加载时 data-tube-loaded=false
  await expect(tubeRows.first().locator('[data-testid="spatial-tree-leaf-visibility"]')).toHaveCount(0);
  const firstEye = tubeRows.first().getByTestId('spatial-tree-tube-visibility');
  await expect(firstEye).toHaveCount(1);
  await expect(tubeRows.first()).toHaveAttribute('data-tube-loaded', 'false');

  // 点直段行：全局选中 = 所属 BRAN
  await tubeRows.first().locator('button[title]').first().click();
  await expect.poll(() => page.evaluate(() =>
    import((window as Window & { __appModuleUrl?: (path: string) => string }).__appModuleUrl?.('/src/composables/useSelectionStore.ts') ?? '/src/composables/useSelectionStore.ts')
      .then((mod) => mod.getGlobalSelectedRefno() as string | null)), { timeout: 10_000 }).toBe(unit.refno);

  // 逐段眼睛（T4）：身份键 = tubeKey(BRAN, 段)，与 model/records 记录一级的 tube 同一个四元组
  const tubeKey = `${unit.refno}#${firstTube.from}-${firstTube.to}#${firstTube.ordinal}`;
  type TubeWindow = Window & {
    __appModuleUrl?: (path: string) => string;
    __xeokitViewer: { scene: { objects: Record<string, { visible?: boolean } | undefined>; isTubeSegmentVisible?: (key: string) => boolean | null } };
  };
  const tubeState = () => page.evaluate(async (key) => {
    const w = window as unknown as TubeWindow;
    const mod = await import(w.__appModuleUrl?.('/src/composables/useDbnoInstancesDtxLoader.ts') ?? '/src/composables/useDbnoInstancesDtxLoader.ts');
    return {
      loaded: mod.isDtxTubeSegmentLoadedAcrossAllDbnos(key) as boolean,
      hidden: mod.isDtxTubeSegmentHidden(key) as boolean,
      sceneVisible: w.__xeokitViewer.scene.isTubeSegmentVisible?.(key) ?? null,
    };
  }, tubeKey);
  // 未加载：点眼睛 → 提示先加载所属 BRAN，什么都没藏
  await firstEye.click();
  await expect(page.getByText('这段直管还没装进场景').first()).toBeVisible({ timeout: 10_000 });
  expect(await tubeState()).toEqual({ loaded: false, hidden: false, sceneVisible: null });

  // 单元「加载」→ 整条 BRAN 进场景（服务端 T2 起 records 带 tube，加载链据此登记直段键）→ 行变 data-tube-loaded=true
  const openUnitActions = () => unitEl.getByTestId('spatial-tree-more').first().click();
  await openUnitActions();
  await unitEl.getByTestId('spatial-tree-node-load').first().click();
  const confirm = page.getByRole('button', { name: /^加载 \d+ 个$/ });
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
  await expect.poll(async () => (await tubeState()).loaded, { timeout: 240_000, intervals: [1000, 2000, 5000] }).toBe(true);
  await expect(tubeRows.first()).toHaveAttribute('data-tube-loaded', 'true', { timeout: 10_000 });
  expect((await tubeState()).sceneVisible, '刚装进来：这一段可见').toBe(true);

  // 点眼睛：只这一段隐（data-tube-hidden、scene.isTubeSegmentVisible=false），所属 BRAN 的 refno 状态不动；再点回来
  await firstEye.click();
  await expect(tubeRows.first()).toHaveAttribute('data-tube-hidden', 'true', { timeout: 10_000 });
  expect(await tubeState()).toEqual({ loaded: true, hidden: true, sceneVisible: false });
  expect(await page.evaluate((refno) => {
    const object = (window as unknown as TubeWindow).__xeokitViewer.scene.objects[refno];
    return object ? object.visible !== false : null;
  }, unit.refno), '所属 BRAN 的 refno 级状态不动').not.toBe(false);
  if (unit.tubes!.length > 1) {
    const second = unit.tubes![1]!;
    expect((await page.evaluate((key) => (window as unknown as TubeWindow).__xeokitViewer.scene.isTubeSegmentVisible?.(key) ?? null,
      `${unit.refno}#${second.from}-${second.to}#${second.ordinal}`)), '同一 BRAN 的别的段不受影响').toBe(true);
  }
  await firstEye.click();
  await expect(tubeRows.first()).not.toHaveAttribute('data-tube-hidden', 'true', { timeout: 10_000 });
  expect((await tubeState()).sceneVisible).toBe(true);

  // 再藏一段，然后单元「仅显示」（refno 级）：整条 BRAN 照 refno 走，逐段隐藏被清掉、这一段跟着亮回来
  await firstEye.click();
  await expect(tubeRows.first()).toHaveAttribute('data-tube-hidden', 'true', { timeout: 10_000 });
  await openUnitActions();
  await unitEl.getByTestId('spatial-tree-node-show-only').first().click();
  await expect(tubeRows.first()).not.toHaveAttribute('data-tube-hidden', 'true', { timeout: 10_000 });
  expect(await tubeState()).toEqual({ loaded: true, hidden: false, sceneVisible: true });
  const restore = page.getByRole('button', { name: '恢复场景', exact: true });
  if (await restore.isVisible().catch(() => false)) await restore.click();

  // “仅看当前可见”要按具体管段过滤，隐藏一段不会让同一单元的其他明细消失。
  await firstEye.click();
  await expect.poll(async () => (await tubeState()).sceneVisible).toBe(false);
  await expandAdvanced(page);
  await page.getByLabel('仅看当前可见').check();
  const filtered = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/spatial/nearby/tree'));
  await page.getByTestId('spatial-submit').click();
  expect((await filtered).status()).toBe(200);
  await waitForSettled(page);
  await expect(unitEl).toBeVisible();
  await unitEl.getByTestId('spatial-tree-toggle').first().click();
  const remaining = await tubeRows.evaluateAll(rows => rows.map(row => row.getAttribute('data-tube-key')));
  expect(remaining).not.toContain(tubeKey);
  const visibleKeys = await page.evaluate(keys => keys.filter(key =>
    (window as unknown as TubeWindow).__xeokitViewer.scene.isTubeSegmentVisible?.(key) === true,
  ), unit.tubes!.map(t => `${unit.refno}#${t.from}-${t.to}#${t.ordinal}`));
  expect(remaining).toEqual(visibleKeys);
  await expect(leafRows.first()).toBeVisible();

  await expect(errorBanner(page)).toHaveCount(0);
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

test('翻页：下一页发 page=2、首条换了、总数不变；上一页回到 page=1 首条复原', async ({ page }) => {
  const { pageErrors } = await openSpatialUiPage(page, { mode: 'range' });
  const center = (await fetchServerCenter(FIXTURE.bran))!;
  await fillCenter(page, center);
  await setRadiusMeters(page, 5);
  await setPageLimit(page, 5);

  const first = await submitAndCapture(page);
  expect(first.status).toBe(200);
  test.skip(!first.body.has_more, `5 m 内只有 ${first.body.total_count} 项，不够翻页`);
  const firstSummary = await readSummary(page);
  const firstRefnos = serverRefnos(first.body);
  // 第 1 页的「共 N 项」= 服务端 total_count + 本地独有项（P5 只追加在第 1 页）
  const firstLocal = (await readStoreState(page)).items.filter((item) => item.matchedBy === 'viewer-local').length;
  expect(firstSummary.total).toBe((first.body.total_count ?? 0) + firstLocal);

  await expandResults(page);
  const next = nextNearby(page, (params) => params.get('page') === '2');
  await page.getByTestId('spatial-result-page-next').click();
  const second = await next;
  expect(second.status).toBe(200);
  expect(second.params.get('per_page')).toBe('5');
  expectPointClose(paramPoint(second.params), center, 0.01);
  expect(serverRefnos(second.body).some(refno => firstRefnos.includes(refno))).toBe(false);
  // 服务端总数不变；第 2 页不再追加本地独有项，摘要就是服务端的数
  expect(second.body.total_count).toBe(first.body.total_count);
  expect((await readSummary(page)).total).toBe(second.body.total_count);
  await expect(page.getByText(/第 2 \/ \d+ 页/)).toBeVisible();

  const prev = nextNearby(page, (params) => params.get('page') === '1');
  await page.getByTestId('spatial-result-page-prev').click();
  const back = await prev;
  expect(serverRefnos(back.body)).toEqual(firstRefnos);
  await expect(page.getByText(/第 1 \/ \d+ 页/)).toBeVisible();

  await expect(errorBanner(page)).toHaveCount(0);
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

test('过滤：Noun 类型透传且 total_count = filter_options 里该 noun 的计数；关键字只命中含它的 refno；「显示负实体」翻 include_negative', async ({ page }) => {
  const { pageErrors } = await openSpatialUiPage(page, { mode: 'range' });
  const center = (await fetchServerCenter(FIXTURE.bran))!;
  await fillCenter(page, center);
  await setRadiusMeters(page, 5);
  await setPageLimit(page, 20);

  const baseline = await submitAndCapture(page);
  expect(baseline.status).toBe(200);
  expect(baseline.params.get('include_negative')).toBe('false');
  expect(baseline.params.has('nouns')).toBe(false);
  expect(baseline.params.has('keyword')).toBe(false);
  const total = baseline.body.total_count ?? 0;
  const nounOptions = (baseline.body.filter_options?.nouns ?? []).filter((noun) => noun.count > 0 && noun.count < total);
  test.skip(nounOptions.length === 0, '5 m 内只有一种 noun，过滤前后没差别可断');
  const noun = nounOptions.sort((a, b) => b.count - a.count)[0]!;

  await expandAdvanced(page);
  await page.getByLabel('Noun 类型（逗号分隔）').fill(noun.value.toLowerCase());
  const filtered = await submitAndCapture(page, (params) => params.has('nouns'));
  expect(filtered.params.get('nouns')).toBe(noun.value);
  expect(filtered.body.total_count).toBe(noun.count);
  expect((filtered.body.results ?? []).every((item) => item.noun.toUpperCase() === noun.value.toUpperCase())).toBe(true);
  expect(filtered.body.total_count!).toBeLessThan(total);

  await expandAdvanced(page);
  await page.getByLabel('Noun 类型（逗号分隔）').fill('');
  const target = serverRefnos(baseline.body)[0]!;
  await page.getByTestId('spatial-keyword-input').fill(target);
  const keyword = await submitAndCapture(page, (params) => params.get('keyword') === target);
  expect(keyword.params.has('nouns')).toBe(false);
  expect(serverRefnos(keyword.body)).toContain(target);
  expect(serverRefnos(keyword.body).every((refno) => refno.includes(target))).toBe(true);

  await expandAdvanced(page);
  await page.getByTestId('spatial-keyword-input').fill('');
  await page.getByTestId('include-negative-checkbox').check();
  const negative = await submitAndCapture(page, (params) => params.get('include_negative') === 'true');
  expect(negative.status).toBe(200);
  expect(negative.params.has('keyword')).toBe(false);

  await expect(errorBanner(page)).toHaveCount(0);
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

test('当前选中：BRAN 取子树盒中心 = 服务端 refno_aabb_center；叶子 VALV 同理；没加载几何的 PIPE 走 refno 兜底由服务端解中心，解完摘要回到坐标', async ({ page }) => {
  const { pageErrors } = await openSpatialUiPage(page, { mode: 'range' });
  await setRadiusMeters(page, 1);
  await setPageLimit(page, 20);
  await page.getByRole('button', { name: '当前选中', exact: true }).click();

  // BRAN：查看器 getSubtreeAABB（自己的隐含管子 ∪ 成员）= 服务端子树并集盒（plan §7 B4 追查后 `11d21e8`）
  const branCenter = (await fetchServerCenter(FIXTURE.bran))!;
  await selectRefno(page, FIXTURE.bran);
  await page.getByRole('button', { name: '使用当前选中', exact: true }).click();
  let store = await readStoreState(page);
  expect(store.selectedCenterRefno).toBeNull();
  expectPointClose(store.center, branCenter, 1);
  const branQuery = await submitAndCapture(page);
  expect(branQuery.status).toBe(200);
  expect(branQuery.params.has('refno')).toBe(false);
  expectPointClose(paramPoint(branQuery.params), branCenter, 1);
  expect(branQuery.params.get('radius')).toBe('1000');

  // 叶子：只有自己一个对象，两边的盒就是同一个
  const valvCenter = await fetchServerCenter(FIXTURE.leafValv);
  expect(valvCenter, `VALV ${FIXTURE.leafValv} 应在服务端空间树里`).not.toBeNull();
  await selectRefno(page, FIXTURE.leafValv);
  await page.getByRole('button', { name: '使用当前选中', exact: true }).click();
  store = await readStoreState(page);
  expectPointClose(store.center, valvCenter!, 1);

  // owner 兜底：PIPE 自身与成员都没加载几何 → 记 refno，摘要说明，提交发 refno= 让服务端解中心（方案 3，`12ac0f7`）
  await selectRefno(page, FIXTURE.ownerPipe);
  await page.getByRole('button', { name: '使用当前选中', exact: true }).click();
  await expect(page.getByText(`${FIXTURE.ownerPipe} · 未加载几何，查询时由服务端解中心`)).toBeVisible();
  store = await readStoreState(page);
  expect(store.selectedCenterRefno).toBe(FIXTURE.ownerPipe);

  const pipeQuery = await submitAndCapture(page, (params) => params.has('refno'));
  expect(pipeQuery.status).toBe(200);
  expect(pipeQuery.params.get('refno')).toBe(toSlashRefno(FIXTURE.ownerPipe));
  expect(pipeQuery.params.get('include_self')).toBe('false');
  expect(pipeQuery.params.has('x')).toBe(false);
  expect(pipeQuery.body.center?.source).toBe('refno_aabb_center');
  // 服务端 center 写回草稿、标记清掉，摘要改显示坐标
  await expect(page.getByText('未加载几何，查询时由服务端解中心')).toHaveCount(0);
  store = await readStoreState(page);
  expect(store.selectedCenterRefno).toBeNull();
  expectPointClose(store.center, pipeQuery.body.center!, 0.01);
  await readSummary(page);

  await expect(errorBanner(page)).toHaveCount(0);
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

test('结果动作（一排图标）：全部显示 → 结果全可见；隔离 → 其余 X-Ray；恢复 → X-Ray 清零；单行眼睛；飞行定位选中目标；复制 Refno 二选「本页」；加载未加载把本页未加载清零；旧文字按钮不在；全程无错误横幅', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const { pageErrors } = await openSpatialUiPage(page, { mode: 'range' });
  const center = (await fetchServerCenter(FIXTURE.bran))!;
  await fillCenter(page, center);
  await setRadiusMeters(page, 2);
  await setPageLimit(page, 100);

  const query = await submitAndCapture(page);
  expect(query.status).toBe(200);
  const summary = await readSummary(page);
  expect(summary.total).toBeGreaterThan(0);

  // PR-B2 剪辑：动作是一排带 title 的图标，不展开结果就在标题区；旧的文字按钮一个不留
  const actions = page.getByTestId('spatial-result-actions');
  await expect(actions).toBeVisible();
  expect(await actions.locator('button').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')))).toEqual([
    '加载未加载（本页）', '全部显示', '全部隐藏', '隔离结果', '恢复场景', '复制 Refno', '清空',
  ]);
  for (const gone of ['加载当前页', '只加载未加载', '复制当前页 Refno', '复制已返回 Refno']) {
    await expect(page.getByRole('button', { name: gone, exact: true })).toHaveCount(0);
  }
  await expandResults(page);

  const items = (await readStoreState(page)).items;
  const refnos = items.map((item) => item.refno);
  const resultSet = new Set(refnos);

  // 构件行单行：每条一行 `spatial-result-row`，refno 在 `data-refno` 上；名字 / refno / noun / 距离进 title（行上不再有「已加载 / 未加载」chip）
  const firstRow = resultRow(page, refnos[0]!);
  await expect(firstRow).toBeVisible();
  const firstTitle = (await firstRow.locator('button[title]').first().getAttribute('title')) ?? '';
  expect(firstTitle, 'title 应带 refno').toContain(refnos[0]!);
  expect(firstTitle, 'title 应带距离').toMatch(/\d m/);
  await expect(firstRow).not.toContainText(/已加载|未加载/);

  // 全部显示：每个结果 refno 在场景里都有对象且可见
  await page.getByRole('button', { name: '全部显示', exact: true }).click();
  await expect.poll(async () => {
    const states = await sceneObjectStates(page, refnos);
    return refnos.every((refno) => states[refno]!.present && states[refno]!.visible);
  }, { timeout: 30_000 }).toBe(true);

  // 隔离结果：结果自己不 X-Ray；命中管件所属 BRAN 的整体——BRAN 自己的 refno（隐式直管 TUBI 全挂在它名下；服务端索引不收它，
  // 但它已加载、盒在半径内时会以 viewer-local 进结果）+ 它范围外的其余管件——跟着留实体（管件带直段，2026-09-21，ADR 0068 追记）；此外的对象全部 X-Ray
  const branMembers = await fetchGenerationRootRefnos(FIXTURE.bran);
  expect(refnos.some((refno) => refno !== FIXTURE.bran && branMembers.has(refno)), '2 m 内应命中夹具 BRAN 自己的管件').toBe(true);
  await page.getByRole('button', { name: '隔离结果', exact: true }).click();
  await expect.poll(async () => {
    const overview = await sceneOverview(page);
    const xrayed = new Set(overview.xrayedIds);
    const companions = overview.objectIds.filter((id) => !resultSet.has(id) && branMembers.has(id));
    const others = overview.objectIds.filter((id) => !resultSet.has(id) && !branMembers.has(id));
    return refnos.every((refno) => !xrayed.has(refno))
      && overview.objectIds.includes(FIXTURE.bran) && !xrayed.has(FIXTURE.bran)
      && companions.every((id) => !xrayed.has(id))
      && others.length > 0 && others.every((id) => xrayed.has(id));
  }, { timeout: 15_000 }).toBe(true);

  // 恢复场景：X-Ray 清零
  await page.getByRole('button', { name: '恢复场景', exact: true }).click();
  await expect.poll(async () => (await sceneOverview(page)).xrayedIds.length, { timeout: 15_000 }).toBe(0);

  // 单行眼睛：隐藏一项再放回
  const loadedItem = items.find((item) => item.loaded) ?? items[0]!;
  const row = resultRow(page, loadedItem.refno);
  await row.getByTitle('隐藏').click();
  await expect.poll(async () => (await sceneObjectStates(page, [loadedItem.refno]))[loadedItem.refno]!.visible).toBe(false);
  await row.getByTitle('显示').click();
  await expect.poll(async () => (await sceneObjectStates(page, [loadedItem.refno]))[loadedItem.refno]!.visible).toBe(true);

  // 飞行定位：目标被选中且可见
  await page.locator(`[data-testid="locate-spatial-result"][data-refno="${loadedItem.refno}"]`).click();
  await expect.poll(async () => {
    const state = (await sceneObjectStates(page, [loadedItem.refno]))[loadedItem.refno]!;
    return state.selected && state.visible;
  }, { timeout: 30_000 }).toBe(true);

  // 复制 Refno → 二选「本页」：剪贴板一行一个，按 store 里当前页的顺序（服务端页序 + 末尾的本地独有项；`copyCurrentPageRefnos` 取
  // `pagedResultItems`，不是分组后的 DOM 顺序——按专业分组时两者不同），条数与结果区行数相同；菜单点完收起
  const rows = await resultRowRefnos(page);
  const copyMenu = await openCopyRefnosMenu(page);
  await expect(copyMenu.currentPage).toContainText('本页');
  await expect(copyMenu.currentPage).toContainText(String(rows.length));
  await copyMenu.currentPage.click();
  await expect(page.getByText(`已复制 ${rows.length} 个当前页 Refno`)).toBeVisible();
  await expect(page.getByTestId('copy-refnos-options')).toHaveCount(0);
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  // Windows 上 Chrome 剪贴板回读的是 CRLF
  const copied = clipboard.split(/\r?\n/);
  expect(copied).toEqual(refnos);
  expect([...copied].sort()).toEqual([...rows].sort());

  // 加载未加载（平铺态 = 本页）：这一页的未加载全部补上；2 m 内一页凑不到 > 200 个待加载，不弹确认
  await page.getByTestId('spatial-load-unloaded').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(async () => (await readSummary(page)).unloaded, { timeout: 180_000, intervals: [1000, 2000, 5000] }).toBe(0);
  const after = await readSummary(page);
  // 「已加载」按 store 里的条目数（按 refno 去重）算；摘要的「当前页 N 项」是服务端 returned_count，树里同一 refno 有多条条目时
  // 两个数不相等（2026-09-20 :8027 上 37 vs 22，见 docs/verification/spatial-query-room-discipline-2026-09-20 的顺手发现），不是没加载完
  expect(after.loaded).toBe((await readStoreState(page)).items.length);

  await expect(errorBanner(page)).toHaveCount(0);
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

test('大数量确认：「加载未加载」（平铺态 = 本页）超过 200 项先弹确认框并显示数量；取消后不发 ensure / records、摘要不变', async ({ page }) => {
  const { pageErrors } = await openSpatialUiPage(page, { mode: 'range' });
  const center = (await fetchServerCenter(FIXTURE.bran))!;
  await fillCenter(page, center);
  await setRadiusMeters(page, 100);
  // PR-B2 起「加载未加载」在平铺态只补本页：要凑出 > 200 个待加载得把每页数量开大（上限 1000）
  await setPageLimit(page, 1000);

  const query = await submitAndCapture(page);
  expect(query.status).toBe(200);
  const summary = await readSummary(page);
  test.skip(summary.unloaded <= 200, `100 m 内一页 ${summary.currentPage} 项、未加载 ${summary.unloaded}，凑不出 > 200 个待加载`);
  const fullCount = (await readStoreState(page)).fullMatchesCount;

  const loadRequests: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (/\/api\/v1\/(model\/ensure|model\/records|meshes\/)/.test(url) || /\/api\/v1\/dbnums\/\d+\/model\//.test(url)) {
      loadRequests.push(url);
    }
  });

  await page.getByTestId('spatial-load-unloaded').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('加载数量较多');
  const message = (await dialog.textContent()) ?? '';
  expect(message).toContain('「加载未加载」将加载');
  const matched = message.match(/将加载 (\d+) 个模型（超过 200 个）/);
  expect(matched, `确认框正文应带数量：${message}`).toBeTruthy();
  const count = Number(matched![1]);
  expect(count).toBeGreaterThan(200);
  // 数量 = 本页未加载数（按 store 条目去重后算，与摘要同源）；取回了全集时也不会超过全集
  expect(count).toBe(summary.unloaded);
  if (fullCount !== null) expect(count).toBeLessThanOrEqual(fullCount);
  await expect(dialog.getByRole('button', { name: `加载 ${count} 个` })).toBeVisible();
  await test.info().attach('load-confirmation', { body: await dialog.screenshot(), contentType: 'image/png' });

  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.waitForTimeout(1_500);
  expect(loadRequests, loadRequests.join('\n')).toEqual([]);
  expect(await readSummary(page)).toEqual(summary);

  await expect(errorBanner(page)).toHaveCount(0);
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

test('距离 · 通过 Refno：发 refno= + include_self=false，中心行给 refno_aabb_center，结果不含源构件，每行带净距标注按钮；通过坐标走点模式', async ({ page }) => {
  const { pageErrors } = await openSpatialUiPage(page, { mode: 'distance' });
  await page.getByRole('button', { name: '通过 Refno', exact: true }).click();
  await page.getByPlaceholder(/例如：24381_100818/).fill(FIXTURE.bran);
  await setRadiusMeters(page, 5);
  await setPageLimit(page, 20);

  const byRefno = await submitAndCapture(page, (params) => params.has('refno'));
  expect(byRefno.status).toBe(200);
  expect(byRefno.params.get('refno')).toBe(toSlashRefno(FIXTURE.bran));
  expect(byRefno.params.get('include_self')).toBe('false');
  expect(byRefno.params.has('x')).toBe(false);
  expect(byRefno.body.center?.source).toBe('refno_aabb_center');
  const summary = await readSummary(page);
  expect(summary.total).toBeGreaterThan(0);

  await expandResults(page);
  const centerRow = page.getByTestId('spatial-result-center');
  await expect(centerRow).toContainText('refno_aabb_center');
  await expect(centerRow).toContainText(FIXTURE.bran);
  await expect(centerRow).toContainText(`中心 ${byRefno.body.center!.x.toFixed(0)}, ${byRefno.body.center!.y.toFixed(0)}, ${byRefno.body.center!.z.toFixed(0)}`);
  const rows = await resultRowRefnos(page);
  expect(rows).not.toContain(FIXTURE.bran);
  expect(serverRefnos(byRefno.body)).not.toContain(FIXTURE.bran);
  await expect(page.locator('[data-testid="spatial-result-group"] button[title="净距标注"]')).toHaveCount(rows.length);

  // 通过坐标：点模式，发 x/y/z 不发 refno
  const center = byRefno.body.center!;
  await fillCenter(page, center, { source: '通过坐标' });
  const byPoint = await submitAndCapture(page, (params) => params.has('x'));
  expect(byPoint.status).toBe(200);
  expect(byPoint.params.has('refno')).toBe(false);
  expectPointClose(paramPoint(byPoint.params), center, 0.01);
  expect(byPoint.body.center?.source).toBe('position');

  await expect(errorBanner(page)).toHaveCount(0);
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

test('错误路径：树里没有的 refno 折成「…还没生成过模型」提示；refno 为空时「执行空间查询」禁用；整轮无 pageerror', async ({ page }) => {
  const { pageErrors } = await openSpatialUiPage(page, { mode: 'distance', withModel: false });
  await page.getByRole('button', { name: '通过 Refno', exact: true }).click();
  const refnoInput = page.getByPlaceholder(/例如：24381_100818/);
  await refnoInput.fill(FIXTURE.missing);
  await setRadiusMeters(page, 5);

  const missing = await submitAndCapture(page, (params) => params.get('refno') === toSlashRefno(FIXTURE.missing));
  expect(missing.status).toBe(404);
  await expect(page.getByText(`构件 ${FIXTURE.missing} 还没有生成过模型，空间索引里没有它的包围盒；请先显示该构件，再按距离查询`)).toBeVisible();

  await refnoInput.fill('');
  await expect(page.getByRole('button', { name: '执行空间查询', exact: true })).toBeDisabled();
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

test('URL 入口：spatial_refno + spatial_radius(m) + spatial_autorun 自动打开抽屉并按 refno / 2000 mm 发一次查询', async ({ page }) => {
  const pending = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/api/v1/spatial/nearby') && url.searchParams.get('refno') === toSlashRefno(FIXTURE.bran);
  }, { timeout: 120_000 });
  const { pageErrors } = await openSpatialUiPage(page, {
    mode: null,
    withModel: false,
    extraParams: {
      spatial_refno: FIXTURE.bran,
      spatial_radius: '2',
      spatial_radius_unit: 'm',
      spatial_autorun: '1',
    },
  });

  const autorun = await readNearby(await pending);
  await waitForSettled(page);
  expect(autorun.status).toBe(200);
  expect(autorun.params.get('radius')).toBe('2000');
  expect(autorun.params.get('shape')).toBe('sphere');
  await expect(page.getByRole('button', { name: '执行空间查询', exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('spatial-tree-panel')).toBeVisible();
  await expect(page.getByTestId('spatial-origin-edit')).toContainText(FIXTURE.bran);
  await page.getByTestId('spatial-origin-edit').click();
  await expect(page.getByPlaceholder(/例如：24381_100818/)).toHaveValue(FIXTURE.bran);

  await expect(errorBanner(page)).toHaveCount(0);
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

test('拾取中心（仅 headed）：点到构件表面后摘要换成拾取点，查 1 m 的请求中心就是它，被点的构件在结果里且距离 0', async ({ page }) => {
  test.skip(test.info().project.use.headless !== false, 'headless SwiftShader 下拾取无命中（plan §7 01:38 记录），要 --headed 跑');
  const { pageErrors } = await openSpatialUiPage(page, { mode: 'range' });
  await setRadiusMeters(page, 1);
  await setPageLimit(page, 20);
  await page.getByRole('button', { name: '拾取中心', exact: true }).click();

  const canvas = page.locator('canvas').first();
  const box = (await canvas.boundingBox())!;
  // 从 BRAN 端部的阀门和画布中心附近开始采样。隐含管子的归属是 BRAN，不能用来验证叶子零距离。
  const fractions = [0.5, 0.4, 0.6, 0.3, 0.7];
  const samples = [{ x: box.width * 0.34, y: box.height * 0.49 },
    ...fractions.flatMap((fy) => fractions.map((fx) => ({ x: box.width * fx, y: box.height * fy })))];
  const prompt = page.getByTestId('spatial-pick-prompt');
  await expect(prompt).toBeVisible();
  await expect(page.getByTestId('spatial-query-drawer')).toBeHidden();
  const readPicked = () => page.evaluate(() =>
    import((window as Window & { __appModuleUrl?: (path: string) => string }).__appModuleUrl?.('/src/composables/useToolStore.ts') ?? '/src/composables/useToolStore.ts').then((mod) => (mod.useToolStore().pickedQueryCenter.value ?? null) as { entityId: string } | null),
  );
  const hits: string[] = [];
  let pickedRefno: string | null = null;
  for (const position of samples) {
    await canvas.click({ position });
    if (await prompt.isVisible()) continue;
    const picked = await readPicked();
    if (!picked) continue;
    const refno = picked.entityId.startsWith('o:') ? picked.entityId.split(':')[1]! : picked.entityId;
    hits.push(refno);
    if (toSlashRefno(refno) !== toSlashRefno(FIXTURE.bran) && await fetchServerCenter(refno, { waitMs: 0 })) {
      pickedRefno = refno;
      break;
    }
    await page.getByRole('button', { name: '拾取中心', exact: true }).click();
    await expect(prompt).toBeVisible();
  }
  expect(pickedRefno, `${samples.length} 个采样点没点到服务端认得的构件（命中过：${hits.join(', ') || '无'}）`).not.toBeNull();

  const store = await readStoreState(page);
  expect(store.rangeCenterSource).toBe('pick');
  expect(Math.hypot(store.center.x, store.center.y, store.center.z)).toBeGreaterThan(0);

  const query = await submitAndCapture(page);
  expect(query.status).toBe(200);
  expectPointClose(paramPoint(query.params), store.center, 0.01);
  expect(query.params.get('radius')).toBe('1000');

  // 表面点落在该构件盒内 → 服务端距离 0；同距的别的构件可能排前面，看全集
  const params = new URLSearchParams({ x: String(store.center.x), y: String(store.center.y), z: String(store.center.z), radius: '1000', per_page: '1000' });
  const full = await (await fetch(`${GEN_MODEL_BASE}/api/v1/spatial/nearby?${params.toString()}`)).json() as NearbyResponseBody;
  const hit = (full.results ?? []).find((item) => item.refno === pickedRefno);
  expect(hit, `被拾取的 ${pickedRefno} 应在 1 m 结果里`).toBeTruthy();
  // 表面点落在盒上 / 盒内：盒到点的表面距离为 0，留 1 mm 给浮点
  expect(hit!.distance).toBeLessThanOrEqual(1);

  await expect(errorBanner(page)).toHaveCount(0);
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});
