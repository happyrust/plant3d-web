import { expect, test, type Locator, type Page } from '@playwright/test';

test.use({ video: 'off', viewport: { width: 1440, height: 900 } });

function node(id: number, noun: string, name: string, children: number, owner = '') {
  return { refno: '8000_' + id, noun, name, owner, order: id, children_count: children, dbnum: 8000 };
}

const site = node(1, 'SITE', '/AREA-100', 1);
const zone = node(2, 'ZONE', '/100-PIPING', 2, site.refno);
const pipes = ['A', 'B'].map((suffix, i) => node(i + 6, 'PIPE', '/100-P-101-' + suffix, 0, zone.refno));

const designer = { id: 'user1', username: 'designer', name: '王设计', role: 'designer' };
const checker = { id: 'user2', username: 'checker', name: '周校对', role: 'proofreader' };
const tasks = ['rejected', 'submitted'].map((status, i) => ({
  id: 'task-' + i, formId: 'JXS-100' + i, title: i ? '泵组接口校核' : '供水管线校核',
  status, priority: 'high', requesterId: designer.id, requesterName: designer.name,
  checkerId: checker.id, checkerName: checker.name, currentNode: i ? 'jd' : 'sj',
  returnReason: i ? undefined : '检查与相邻管线的距离', workflowHistory: [], attachments: [],
  createdAt: 1797206400000, updatedAt: 1797213600000, modelName: 'AvevaMarineSample',
  components: pipes.map((p) => ({ id: p.refno, refNo: p.refno, name: p.name, type: p.noun })),
}));

const spatialRules = ['管线净距', '支架净距', '风管净距'].map((title, i) => ({
  id: 'W-0' + (i + 1), discipline: i === 2 ? '通风' : '水工', title, issue: 101 + i,
  requirement: '外缘间距 ≥ 100 mm', threshold_mm: 100, unit: 'mm', precise_refinable: true,
}));

function ruleCheckResponse(url: URL) {
  const { pathname, searchParams } = url;
  if (pathname.endsWith('/rules')) return pathname.endsWith('/rule-check/rules') ? spatialRules : [];
  const ids = searchParams.get('rules')?.split(',');
  const precise = searchParams.get('precise') === '1';
  const results = spatialRules.filter((rule) => !ids || ids.includes(rule.id)).map((rule) => ({
    ...rule, checked_pairs: 2, source_items: 1, target_items: 2, warnings: [], violation_total: 2, truncated: false,
    precise: precise && { refinable: true, aabb_findings: 2, candidates: 2, exact: 2, unavailable: 0, cleared: 0, kept: 2 },
    violations: [6, 7].map((id) => ({
      source: { refno: '8000_' + id, noun: 'PIPE' }, target: { refno: '8000_8', noun: 'PIPE' },
      highlight_refnos: ['8000_' + id, '8000_8'], measured_mm: 70 + id, threshold_mm: 100, margin_mm: id - 30,
      accuracy: precise ? 'exact-surface' : 'aabb', exact_surface_mm: precise ? 70 + id : undefined,
    })),
  }));
  return { tree_state: 'ready', precise, precise_status: precise ? 'full' : undefined, results, rules_run: results.length, elapsed_ms: 8, warnings: [] };
}

function offlineResponse(url: URL) {
  const path = url.pathname;
  const refno = url.searchParams.get('refno')?.replace('/', '_');
  if (path.endsWith('/health')) return { status: 'ok', tree_state: 'ready' };
  if (path.endsWith('/dbnums')) return { dbnums: [8000] };
  if (path.includes('/rule-check/')) return ruleCheckResponse(url);
  if (path.endsWith('/tasks')) return { success: true, tasks, total: tasks.length };
  if (path.endsWith('/users/me')) return { success: true, user: designer };
  if (path.endsWith('/users/reviewers')) return { success: true, users: [checker] };
  if (path.endsWith('/users')) return { success: true, users: [designer, checker] };
  if (path.endsWith('/annotation-states')) return { success: true, states: [], items: [] };
  if (path.includes('/comments/by-annotation/')) return { success: true, comments: [] };
  const task = tasks.find((t) => path.split('/').includes(t.id));
  if (task) {
    if (path.endsWith('/workflow')) {
      return { success: true, task_id: task.id, current_node: task.currentNode, status: task.status, history: [] };
    }
    if (path.includes('/records/by-task/')) {
      const refno = pipes[0]!.refno.replace('_', '/');
      const mark = {
        id: 'mark1', taskId: task.id, formId: task.formId, entityId: refno, refno, refnos: [refno],
        worldPos: [0, 0, 0], visible: true, glyph: '1', title: '复核安装净距', description: '核对外缘间距',
        severity: 'principle', authorId: checker.id, createdAt: task.updatedAt, collapsed: false,
        bindings: ['anchor', 'member'].map((role) => ({ refno, role, createdAt: task.updatedAt })),
      };
      return {
        success: true, records: [{
          id: 'review1', taskId: task.id, formId: task.formId, confirmedAt: task.updatedAt,
          currentNode: 'jd', operatorId: checker.id, annotations: [mark], cloudAnnotations: [], rectAnnotations: [], measurements: [],
        }],
      };
    }
    return { success: true, task };
  }
  if (path.endsWith('/tree/roots')) {
    return { source: 'direct', project: 'AvevaMarineSample', mdb: 'MARINE', nodes: url.search.includes('GPWL') ? [] : [site] };
  }
  if (path.endsWith('/tree/children')) {
    const nodes = refno === site.refno ? [zone] : refno === zone.refno ? pipes : [];
    return { source: 'direct', parent: url.searchParams.get('refno'), view: 'resolved', nodes };
  }
  if (path.endsWith('/tree/ancestors')) return { source: 'direct', refnos: [refno, zone.refno, site.refno] };
  if (path.endsWith('/search')) {
    const items = pipes.map((pipe) => ({ ...pipe, refno: pipe.refno.replace('_', '/') }));
    return { source: 'direct', epoch: 1, session_vector: [], items, total: items.length, truncated: false, next_cursor: null };
  }
  if (path.endsWith('/element/attributes')) {
    const values = { NAME: '/100-P-101-A', TYPE: 'PIPE', DESC: '冷却水供水管线', BORE: '150 mm' };
    return {
      source: 'direct', refno: '8000/6', noun: 'PIPE', dbnum: 8000, complete: true,
      attributes: Object.entries(values).map(([name, value]) => ({
        name, value_type: 'TEXT', display: value, value, is_unset: false, editable: false, is_uda: false,
      })),
    };
  }
  return {};
}

test.beforeEach(async ({ page }) => {
  await page.routeWebSocket(/\/(?:api|gm|ws)\b/, (ws) => ws.close());
  await page.route(
    (url) => url.pathname.startsWith('/api/') || url.pathname.startsWith('/gm/api/'),
    (route) => route.fulfill({ json: offlineResponse(new URL(route.request().url())) }),
  );
  await page.goto('/?dtx_demo=primitives&dtx_demo_count=14&output_project=AvevaMarineSample', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.viewer-panel-container')).toBeVisible();
});

test.afterEach(async ({ page }) => {
  await page.goto('about:blank');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

async function resetLayout(page: Page) {
  await page.locator('[data-ribbon-tab="view"]').click();
  await page.getByRole('button', { name: '重置布局' }).click();
}

async function expectSides(page: Page, left: boolean, right: boolean) {
  await expect(page.getByTitle('左侧面板', { exact: true })).toHaveAttribute('aria-pressed', String(left));
  await expect(page.getByTitle('右侧面板', { exact: true })).toHaveAttribute('aria-pressed', String(right));
}

test('首帧与菜单切换时，画布始终贴合工具栏和状态栏', async ({ page }) => {
  await page.addInitScript(() => {
    const frames: number[][] = [];
    (window as Window & { canvasEdges?: number[][] }).canvasEdges = frames;
    const observer = new ResizeObserver(() => {
      const bar = document.querySelector('.ribbon-app-bar');
      const dock = document.querySelector('.dockview-container');
      const canvas = document.querySelector('canvas.viewer');
      const status = document.querySelector('[data-testid="app-status-bar"]');
      if (!bar || !dock || !canvas || !status || !canvas.clientHeight) return;
      frames.push([
        bar.getBoundingClientRect().bottom, dock.getBoundingClientRect().top,
        canvas.getBoundingClientRect().bottom, status.getBoundingClientRect().top,
      ]);
    });
    const watch = new MutationObserver(() => {
      const canvas = document.querySelector('canvas.viewer');
      if (!canvas) return;
      observer.observe(canvas);
      watch.disconnect();
    });
    watch.observe(document, { childList: true, subtree: true });
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  const edges = () => page.evaluate(() => (window as Window & { canvasEdges: number[][] }).canvasEdges);
  await expect.poll(async () => (await edges()).length).toBeGreaterThan(0);
  await page.getByLabel('切换到 Ribbon 菜单').click();
  await expect.poll(async () => (await edges()).at(-1)?.[0]).toBe(128);
  await page.locator('.ribbon-collapse-btn').click();
  await expect.poll(async () => (await edges()).at(-1)?.[0]).toBe(40);
  for (const [bar, dock, canvas, status] of await edges()) {
    expect(dock).toBe(bar);
    expect(canvas).toBe(status);
  }
});

test('拖动分栏后保留宽度，自动收起、手动关闭和重置布局互不干扰', async ({ page }) => {
  const viewer = page.locator('.viewer-panel-container');
  const leftEdge = () => viewer.evaluate((el) => Math.round(el.getBoundingClientRect().left));
  await expectSides(page, true, true);
  await expect.poll(leftEdge).toBe(272);
  const sash = page.locator('.dv-sash.dv-enabled').first();
  await sash.hover();
  await page.mouse.down();
  await page.mouse.move(340, 450, { steps: 8 });
  await page.mouse.up();
  await expect.poll(leftEdge).toBeGreaterThan(320);
  const draggedWidth = await leftEdge();

  await page.setViewportSize({ width: 900, height: 800 });
  await expectSides(page, true, false);
  await expect.poll(leftEdge).toBe(draggedWidth);
  await page.setViewportSize({ width: 390, height: 800 });
  await expectSides(page, false, false);
  await expect(viewer).toHaveCSS('width', '390px');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(viewer).toHaveCSS('width', '390px');
  await page.setViewportSize({ width: 1440, height: 900 });
  await expectSides(page, true, true);
  await expect.poll(leftEdge).toBe(draggedWidth);

  await page.getByTitle('左侧面板', { exact: true }).click();
  await expectSides(page, false, true);
  await page.setViewportSize({ width: 390, height: 800 });
  await expectSides(page, false, false);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expectSides(page, false, true);
  await page.getByTitle('底部面板', { exact: true }).click();
  await expect(page.getByTitle('底部面板', { exact: true })).toHaveAttribute('aria-pressed', 'true');
  const canvas = await viewer.locator('canvas').first().elementHandle();
  await resetLayout(page);
  await expectSides(page, true, true);
  await expect.poll(leftEdge).toBe(272);
  await expect(viewer.locator('canvas').first()).toBeInViewport();
  expect(await canvas?.evaluate((el) => el.isConnected)).toBe(true);
  await expect(page.getByRole('button', { name: '展开 SITE AREA-100' })).toBeInViewport();
  await expect(page.getByTitle('底部面板', { exact: true })).toHaveAttribute('aria-pressed', 'false');

  await page.getByRole('button', { name: '展开 SITE AREA-100' }).click();
  const zone = page.getByRole('button', { name: '展开 ZONE 100-PIPING' });
  await expect(zone).toBeVisible();
  for (let i = 0; i < 2; i++) {
    await resetLayout(page);
    await expect(zone).toBeInViewport();
    await expect.poll(leftEdge).toBe(272);
    expect(await canvas?.evaluate((el) => el.isConnected)).toBe(true);
  }
});

for (const side of ['左', '右'] as const) {
  test(side + '侧宽栏在压缩、刷新和窄屏开关后仍能恢复原宽', async ({ page }) => {
    const viewer = page.locator('.viewer-panel-container');
    const toggle = page.getByTitle(side + '侧面板', { exact: true });
    const resize = (width: number) => page.setViewportSize({ width, height: 820 });
    const sideWidth = () => viewer.evaluate((el, isLeft) => {
      const rect = el.getBoundingClientRect();
      return Math.round(isLeft ? rect.left : window.innerWidth - rect.right);
    }, side === '左');

    await expectSides(page, true, true);
    const sashes = page.locator('.dv-sash.dv-enabled');
    await (side === '左' ? sashes.first() : sashes.last()).hover();
    await page.mouse.down();
    await page.mouse.move(side === '左' ? 650 : 790, 405, { steps: 10 });
    await page.mouse.up();
    await expect.poll(sideWidth).toBeGreaterThan(630);
    const dragged = await sideWidth();

    await resize(1050);
    await expect(viewer).toHaveCSS('width', '420px');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(viewer).toHaveCSS('width', '420px');
    await resize(1440);
    await expect.poll(sideWidth).toBe(dragged);

    await resize(side === '左' ? 700 : 1050);
    await expect(viewer).toHaveCSS('width', '420px');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    await expect(viewer).toHaveCSS('width', '420px');
    await resize(390);
    await expectSides(page, false, false);
    await toggle.click();
    await expect.poll(sideWidth).toBe(280);
    await resize(320);
    await expect.poll(sideWidth).toBe(220);
    await resize(1440);
    await expectSides(page, true, true);
    await expect.poll(sideWidth).toBe(dragged);
  });
}

test('重置布局收回弹出的查看器，保留同一块 WebGL 画布', async ({ page }) => {
  const viewer = page.locator('.viewer-panel-container');
  const canvas = await viewer.locator('canvas').first().elementHandle();
  await page.locator('.dv-tab').filter({ hasText: '三维查看器' }).click();
  await page.locator('[data-ribbon-tab="view"]').click();
  const pending = page.waitForEvent('popup');
  await page.getByRole('button', { name: '弹出', exact: true }).click();
  const popup = await pending;
  await expect(popup.locator('.viewer-panel-container')).toBeVisible();
  await resetLayout(page);
  await expect.poll(() => popup.isClosed()).toBe(true);
  await expect(viewer.locator('canvas').first()).toBeInViewport();
  expect(await canvas?.evaluate((el) => el.isConnected)).toBe(true);
  await expect(page.getByRole('button', { name: '展开 SITE AREA-100' })).toBeInViewport();
  await expectSides(page, true, true);
});

test('窄屏侧栏互斥，主菜单和视图弹层均可关闭', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await expectSides(page, false, false);
  await page.getByTitle('左侧面板', { exact: true }).click();
  await expectSides(page, true, false);
  await page.getByTitle('右侧面板', { exact: true }).click();
  await expectSides(page, false, true);
  await page.getByTitle('右侧面板', { exact: true }).click();
  await expectSides(page, false, false);

  const menu = page.getByRole('button', { name: '主菜单' });
  await menu.click();
  await page.locator('[data-ribbon-tab="view"]').click();
  const reset = page.getByRole('button', { name: '重置布局' });
  await expect(reset).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 320, height: 480 });
  await reset.scrollIntoViewIfNeeded();
  await expect(reset).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 390, height: 780 });
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
  await page.getByLabel('切换到 Ribbon 菜单').click();
  await page.getByLabel('功能区选项卡').selectOption('view');
  await page.getByLabel('切换到普通菜单').click();
  await page.getByRole('group', { name: '三维工具' }).getByRole('button', { name: '测量' }).click();
  await expect(page.getByTestId('left-measure-menu')).toBeInViewport();
  await page.getByRole('button', { name: '视图设置' }).click();
  await expect(page.getByTestId('left-measure-menu')).toBeHidden();
  await expect(page.getByTestId('left-settings-popup')).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('left-settings-popup')).toBeHidden();
});

test('展开模型树，按值筛选属性，再检索管线和清除过滤', async ({ page }) => {
  await page.getByRole('button', { name: '展开 SITE AREA-100' }).click();
  await page.getByRole('button', { name: '展开 ZONE 100-PIPING' }).click();
  const pipe = page.getByTestId('model-tree-row').filter({ hasText: 'PIPE 100-P-101-A' });
  await pipe.click();
  const inspector = page.getByTestId('properties-panel');
  await expect(inspector.getByText('150 mm')).toBeVisible();
  await inspector.getByLabel('筛选属性名称或值').fill('冷却水');
  await expect(inspector.getByText('DESC')).toBeVisible();
  await expect(inspector.getByText('BORE')).toBeHidden();

  await page.getByTestId('model-tree-name-input').fill('100-P-101');
  const hits = page.getByTestId('model-tree-search-results');
  await expect(hits).toContainText('100-P-101-A');
  await expect(hits).toContainText('100-P-101-B');
  await page.getByTestId('model-tree-clear-filters').click();
  await expect(hits).toBeHidden();
  await expect(pipe).toBeVisible();
});

async function openInspection(page: Page, panel: string) {
  const tab = panel === 'ruleCheck' ? 'space_calc' : 'review';
  await page.locator('[data-ribbon-tab="' + tab + '"]').click();
  await page.locator('[data-command="panel.' + panel + '"]:visible').first().click();
}

async function expectNoHorizontalScroll(panel: Locator) {
  await expect(panel).toBeVisible();
  await expect.poll(() => panel.evaluate((root) => [root, ...root.querySelectorAll('*')]
    .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 2 && ['scroll', 'auto'].includes(getComputedStyle(el).overflowX))
    .map((el) => el.getAttribute('data-testid') || el.className))).toEqual([]);
}

async function dragRightPanel(page: Page, width: number) {
  await page.locator('.dv-sash.dv-enabled').last().hover();
  await page.mouse.down();
  await page.mouse.move(page.viewportSize()!.width - width, 370, { steps: 8 });
  await page.mouse.up();
}

test('规范校验在宽窄栏间保留引擎与专业，键盘勾选后仅复核选中规则', async ({ page }) => {
  await openInspection(page, 'ruleCheck');
  const engine = page.getByTestId('rule-check-engine-select');
  const discipline = page.getByTestId('rule-check-discipline-select');
  const rows = page.getByTestId('rule-check-catalog-row');
  await expect(rows).toHaveCount(3);
  await engine.selectOption('spatial');
  await discipline.selectOption('水工');
  await expect(rows).toHaveCount(2);
  await dragRightPanel(page, 570);
  await expect(engine).toBeHidden();
  const engines = page.getByRole('group', { name: '校验引擎' });
  const disciplines = page.getByRole('group', { name: '校验专业' });
  await expect(engines.getByRole('button', { name: /空间净距/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(disciplines.getByRole('button', { name: /水工/ })).toHaveAttribute('aria-pressed', 'true');
  await disciplines.getByRole('button', { name: /全专业/ }).click();
  await dragRightPanel(page, 280);
  await expect(engine).toHaveValue('spatial');
  await expect(discipline).toHaveValue('all');
  await page.getByTestId('rule-check-catalog-search').fill('支架');
  await expect(rows).toHaveCount(1);
  await rows.press('Space');
  await expect(rows).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('rule-check-catalog-search').clear();
  await page.getByTestId('rule-check-precise-input').check();
  const request = page.waitForRequest((req) => new URL(req.url()).pathname.endsWith('/rule-check/run'));
  await page.getByTestId('rule-check-run-btn').click();
  const params = new URL((await request).url()).searchParams;
  expect(params.get('rules')).toBe('W-02');
  expect(params.get('precise')).toBe('1');
  await expect(page.getByTestId('rule-check-precise-summary')).toContainText('精确复核');
  const violations = page.getByTestId('rule-check-violation-row');
  await expect(violations).toHaveCount(2);
  await page.getByTestId('rule-check-result-search').fill('8000_7');
  await expect(violations).toHaveCount(1);
  await violations.click();
  await expect(page.getByTestId('rule-check-violation-details')).toContainText('支架净距');
  await dragRightPanel(page, 222);
  const filters = page.getByTestId('rule-check-filter-toggle');
  const search = page.getByTestId('rule-check-result-search');
  const group = page.getByTestId('rule-check-group-toggle-btn');
  await expect(filters).toHaveAccessibleName(/筛选结果/);
  await expect.poll(async () => {
    const boxes = await Promise.all([search, filters, group].map((control) => control.boundingBox()));
    const centers = boxes.map((box) => box!.y + box!.height / 2);
    return Math.max(...centers) - Math.min(...centers);
  }).toBeLessThan(2);
  await filters.click();
  await expect(page.getByTestId('rule-check-filter-tray')).toBeVisible();
  const toggle = page.getByTitle('右侧面板', { exact: true });
  await toggle.click();
  await expectSides(page, true, false);
  await toggle.click();
  await expectSides(page, true, true);
  await expect(search).toHaveValue('8000_7');
  await expect(page.getByTestId('rule-check-violation-details')).toContainText('支架净距');
  await expect(page.getByTestId('rule-check-filter-tray')).toBeVisible();
  await expectNoHorizontalScroll(page.locator('[data-panel="ruleCheck"]'));
});

test('短窗口先显示规则目录，展开设置后调整宽度仍保留选择', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 555 });
  await dragRightPanel(page, 222);
  await openInspection(page, 'ruleCheck');
  const panel = page.locator('[data-panel="ruleCheck"]');
  await expect(panel.getByTestId('rule-check-catalog-row').first()).toBeInViewport({ ratio: 1 });
  await panel.getByTestId('rule-check-settings-summary').click();
  await panel.getByTestId('rule-check-engine-select').selectOption('spatial');
  await dragRightPanel(page, 280);
  await expect(panel.getByTestId('rule-check-engine-select')).toHaveValue('spatial');
  await expectNoHorizontalScroll(panel);
});

test('首次出现页签下拉菜单和缩窄侧栏时，当前校审页签和关闭按钮完整可见', async ({ page }) => {
  await openInspection(page, 'review');
  await openInspection(page, 'initiateReview');
  await openInspection(page, 'resubmissionTasks');
  const active = page.locator('.dv-tab.dv-active-tab').filter({ hasText: '批注处理' });
  const dropdown = page.locator('.dv-tabs-overflow-dropdown-root');
  await expect(dropdown).toBeVisible();
  await expect(active).toBeInViewport({ ratio: 0.99 });
  await expect(active.locator('.dv-default-tab-action')).toBeInViewport({ ratio: 1 });
  await dragRightPanel(page, 440);
  await expect(dropdown).toBeHidden();
  await dragRightPanel(page, 220);
  await expect(dropdown).toBeVisible();
  await expect(active).toBeInViewport({ ratio: 0.99 });
  await expect(active.locator('.dv-default-tab-action')).toBeInViewport({ ratio: 1 });
});

test('发起编校审在短窗口仍可编辑，批注处理能展开、填原因和收起', async ({ page }) => {
  await openInspection(page, 'initiateReview');
  await page.setViewportSize({ width: 1280, height: 540 });
  const form = page.locator('[data-panel="initiateReview"]');
  await form.getByLabel('数据包名称').fill('冷却水系统');
  await form.getByLabel('编校审说明').fill('检查检修空间');
  const submit = form.locator('[data-guide="submit-btn"]');
  await submit.scrollIntoViewIfNeeded();
  await expect(submit).toBeInViewport({ ratio: 1 });
  await expect(submit).toBeDisabled();
  await expectNoHorizontalScroll(form);
  await openInspection(page, 'resubmissionTasks');
  const panel = page.locator('[data-panel="designer-comment-handling"]');
  const row = panel.locator('[data-testid^="annotation-table-row-"]').filter({ hasText: '复核安装净距' });
  await expect(row).toBeInViewport({ ratio: 0.5 });
  await panel.getByRole('button', { name: '流转历史' }).click();
  const dialog = page.getByRole('dialog', { name: '供水管线校核' });
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await expect(dialog).toContainText('检查与相邻管线的距离');
  const attachment = dialog.getByTestId('associated-files-list');
  await attachment.scrollIntoViewIfNeeded();
  await expect(attachment).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByTestId('dialog-close')).toBeInViewport({ ratio: 1 });
  await expectNoHorizontalScroll(dialog);
  await dialog.getByTestId('dialog-close').click();
  await expect(dialog).toBeHidden();
  await row.click();
  await panel.getByTestId('annotation-decision-wont-fix').click();
  const save = panel.getByTestId('annotation-decision-submit');
  await expect(save).toBeDisabled();
  await panel.getByTestId('annotation-decision-note').fill('已核对模型净距');
  await expect(save).toBeEnabled();
  await save.scrollIntoViewIfNeeded();
  await expect(save).toBeInViewport({ ratio: 1 });
  await expectNoHorizontalScroll(panel);
  await panel.getByTestId('annotation-detail-close').click();
  await expect(save).toBeHidden();
  await expect(row).toBeVisible();
});

async function openCheckerTasks(page: Page) {
  await page.route(/\/users\/me(?:\?|$)/, (route) => route.fulfill({ json: { success: true, user: checker } }));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('.viewer-panel-container')).toBeVisible();
  await openInspection(page, 'review');
  const review = page.locator('[data-panel="review"]');
  await expect(review).toBeVisible();
  await openInspection(page, 'reviewerTasks');
  const list = page.locator('[data-panel="reviewerTasks"]');
  await expect(list).toBeVisible();
  return { list, review };
}

test('校对人从待办筛选发起人，拖动并改写批注，按 Esc 退出备注', async ({ page }) => {
  const { list, review } = await openCheckerTasks(page);
  const query = list.getByLabel('搜索任务名称或发起人');
  await query.fill('其他人');
  await expect(list.getByText('泵组接口校核')).toBeHidden();
  await query.fill(designer.name);
  await expect(list.getByText('泵组接口校核')).toBeVisible();
  await list.getByRole('button', { name: '打开校审', exact: true }).click();
  await expect(review).toBeVisible();
  await expect(review).toContainText('泵组接口校核');
  await expect(review.getByTestId('review-archive-toggle')).toBeVisible();
  const exportButton = review.getByTestId('annotation-table-export');
  const pending = review.getByTestId('annotation-table-summary-pending');
  await expect(exportButton).toHaveAccessibleName('导出 CSV');
  await expect(pending).toBeVisible();
  await expect.poll(async () => {
    const row = (await pending.boundingBox())!;
    const button = (await exportButton.boundingBox())!;
    return Math.abs(row.y + row.height / 2 - button.y - button.height / 2);
  }).toBeLessThan(2);
  await expectNoHorizontalScroll(review);
  const confirmation = page.getByTestId('review-confirmation');
  await expect(confirmation).toContainText('已保存证据');
  await expect.poll(async () => (await confirmation.boundingBox())!.height).toBeLessThanOrEqual(40);
  await expect(confirmation.getByRole('button', { name: '确认完成' })).toBeHidden();
  const label = page.locator('.dtx-anno-label');
  const handle = label.locator('[data-role="annotation-drag-handle"]');
  await expect(handle).toBeInViewport({ ratio: 1 });
  const initial = (await handle.boundingBox())!;
  await handle.hover();
  await page.mouse.down();
  await page.mouse.move(initial.x + initial.width / 2 + 130, initial.y + 45, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await handle.boundingBox())?.x).toBeGreaterThan(initial.x + 100);
  const title = label.getByLabel('批注标题', { exact: true });
  await title.fill('复核泵组安装净距');
  await title.blur();
  await expect(review).toContainText('复核泵组安装净距');

  await expect(confirmation).toContainText('待保存证据');
  await expect(confirmation.getByRole('button', { name: '确认完成' })).toBeEnabled();
  await expect(confirmation).toBeInViewport({ ratio: 1 });
  expect((await confirmation.boundingBox())!.height).toBeLessThan(140);
  const note = confirmation.getByLabel('确认备注');
  const edit = confirmation.getByRole('button', { name: '备注' });
  const sideNote = review.getByLabel('确认备注');
  await sideNote.fill('泵组间距');
  await edit.click();
  await expect(note).toBeFocused();
  await expect(note).toHaveValue('泵组间距');
  await note.fill('核实现场尺寸');
  await expect(sideNote).toHaveValue('核实现场尺寸');
  await note.press('Escape');
  await expect(note).toBeHidden();
  await expect(sideNote).toHaveValue('泵组间距');
  await expect(edit).toBeFocused();

  await edit.click();
  await note.fill('初步记录');
  await sideNote.fill('以现场复测为准');
  await expect(note).toHaveValue('以现场复测为准');
  await note.fill('临时修改');
  for (const key of ['Enter', 'Escape']) {
    await note.dispatchEvent('keydown', { key, isComposing: true });
    await note.dispatchEvent('keyup', { key });
    await expect(note).toBeFocused();
    await expect(sideNote).toHaveValue('临时修改');
    await expect(confirmation.getByRole('button', { name: '确认完成' })).toBeEnabled();
  }
  await note.press('Escape');
  await expect(sideNote).toHaveValue('以现场复测为准');
  await expect(edit).toBeFocused();

  const records = /\/review\/records(?:\?|$)/;
  await page.route(records, (route) => route.fulfill({ status: 503, json: { message: '保存服务暂时不可用' } }));
  const request = page.waitForRequest((req) => req.method() === 'POST' && records.test(req.url()));
  await confirmation.getByRole('button', { name: '确认完成' }).click();
  expect((await request).postDataJSON()).toMatchObject({ note: '以现场复测为准' });
  await expect(confirmation.getByRole('alert')).toBeVisible();
  await expect(sideNote).toHaveValue('以现场复测为准');
  await edit.click();
  await expect(note).toHaveValue('以现场复测为准');
});

test('极窄画布上证据摘要和保存操作可用，展开画布后恢复计数和备注', async ({ page }) => {
  const { list, review } = await openCheckerTasks(page);
  await list.getByRole('button', { name: '打开校审', exact: true }).click();
  const confirmation = page.getByTestId('review-confirmation');
  const toggle = page.getByTitle('右侧面板', { exact: true });
  const label = page.locator('.dtx-anno-label').getByLabel('批注标题', { exact: true });
  const note = confirmation.getByLabel('确认备注');
  await expect(review.getByTestId('review-archive-toggle')).toBeVisible();
  await expect(review).toContainText('泵组接口校核');
  await expect(confirmation).toContainText('已保存证据');
  await page.setViewportSize({ width: 320, height: 480 });
  await expectSides(page, false, false);
  await toggle.click();
  await expectSides(page, false, true);
  await expect.poll(async () => (await confirmation.boundingBox())!.height).toBeLessThanOrEqual(56);
  await expect(confirmation.getByRole('button', { name: '关闭校审模式' })).toBeInViewport({ ratio: 1 });
  await expectNoHorizontalScroll(confirmation);
  await toggle.click();
  await expectSides(page, false, false);
  await expect(label).toBeVisible();
  await label.fill('复核净距');
  await label.blur();
  await toggle.click();
  await expect(confirmation.getByRole('button', { name: '确认完成' })).toBeInViewport({ ratio: 1 });
  await expectNoHorizontalScroll(confirmation);
  await confirmation.getByRole('button', { name: '备注' }).click();
  await expect(note).toBeFocused();
  await note.fill('检查结果');
  await expect(note).toBeInViewport({ ratio: 1 });
  await expectNoHorizontalScroll(confirmation);
  await expect(confirmation.getByRole('button', { name: '确认完成' })).toBeInViewport({ ratio: 1 });
  await toggle.click();
  await expect(note).toHaveValue('检查结果');
  await expect(confirmation.getByText('批注 1', { exact: true })).toBeVisible();
  await expectNoHorizontalScroll(confirmation);
});

test('批注菜单避让画布边缘，云线拾取保留备注并逐层退出', async ({ page }) => {
  const { list } = await openCheckerTasks(page);
  await list.getByRole('button', { name: '打开校审', exact: true }).click();
  const canvas = page.locator('.viewer-panel-container');
  await page.locator('.dtx-anno-label').getByLabel('批注标题', { exact: true }).click();
  const more = page.getByTestId('annotation-overlay-more');
  const drawer = page.getByTestId('annotation-overlay-drawer');
  async function expectWithinCanvas(popup: Locator) {
    await expect(popup).toBeVisible();
    await expect.poll(async () => {
      const bounds = (await canvas.boundingBox())!;
      const box = (await popup.boundingBox())!;
      return Math.min(box.x - bounds.x, box.y - bounds.y,
        bounds.x + bounds.width - box.x - box.width,
        bounds.y + bounds.height - box.y - box.height);
    }).toBeGreaterThanOrEqual(6);
  }
  for (const [trigger, menu] of [
    [page.getByRole('button', { name: '批注颜色', exact: true }), page.getByTestId('annotation-color-picker-popover')],
    [page.getByTestId('annotation-overlay-toolbar-severity-trigger'), page.getByTestId('annotation-overlay-toolbar-severity-menu')],
    [more, drawer],
  ] as const) {
    await trigger.click();
    await expectWithinCanvas(menu);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
  }

  const grip = page.getByTestId('annotation-overlay-drag-handle');
  const bounds = (await canvas.boundingBox())!;
  await grip.hover();
  await page.mouse.down();
  await page.mouse.move(bounds.x + 9, bounds.y + bounds.height - 20, { steps: 10 });
  await page.mouse.up();
  await more.click();
  await expect(drawer).toHaveAttribute('data-side', 'top');
  await expectWithinCanvas(drawer);
  await page.keyboard.press('Escape');

  await page.setViewportSize({ width: 390, height: 740 });
  const cloud = page.getByTestId('annotation-overlay-mode-cloud');
  await cloud.click();
  await page.setViewportSize({ width: 320, height: 480 });
  const pick = page.getByTestId('annotation-cloud-target-pick');
  const clear = page.getByTestId('annotation-cloud-target-clear');
  await expect(pick).toBeVisible();
  await expect.poll(async () => Math.abs((await pick.boundingBox())!.y - (await clear.boundingBox())!.y)).toBeLessThan(3);
  await more.click();
  await expectWithinCanvas(drawer);
  const last = drawer.getByTestId('annotation-overlay-batch-severity-clear');
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(cloud).toHaveAttribute('aria-pressed', 'true');

  const confirmation = page.getByTestId('review-confirmation');
  await confirmation.getByRole('button', { name: '备注' }).click();
  const note = confirmation.getByLabel('确认备注');
  await note.fill('复核泵组间距');
  await pick.click();
  const picking = page.getByTestId('annotation-cloud-picking');
  await expect(picking).toContainText('点选元件');
  await expect(confirmation).toBeHidden();
  await expect(more).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(cloud).toHaveAttribute('aria-pressed', 'true');
  await expect(note).toHaveValue('复核泵组间距');
  await page.getByTestId('annotation-cloud-level-branch').click();
  await page.getByTestId('annotation-cloud-target-box').click();
  await expect(picking).toContainText('拖动框选分支');
  await picking.getByRole('button', { name: '取消' }).click();
  await expect(cloud).toHaveAttribute('aria-pressed', 'true');
  await expect(note).toHaveValue('复核泵组间距');
  await expectNoHorizontalScroll(page.getByTestId('annotation-overlay-root'));
});
