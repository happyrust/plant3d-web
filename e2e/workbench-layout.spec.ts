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
  if (path.endsWith('/tree/nouns')) {
    return { nouns: [site, zone, pipes[0]!, node(15, 'BRAN', '/B1', 0)].map(({ noun }) => ({ noun, count: 1 })) };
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
  await page.getByLabel('切换到功能区菜单').click();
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
  await expect(page.getByRole('button', { name: '展开 站点 AREA-100' })).toBeInViewport();
  await expect(page.getByTitle('底部面板', { exact: true })).toHaveAttribute('aria-pressed', 'false');

  await page.getByRole('button', { name: '展开 站点 AREA-100' }).click();
  const zone = page.getByRole('button', { name: '展开 区域 100-PIPING' });
  await expect(zone).toBeVisible();
  for (let i = 0; i < 2; i++) {
    await resetLayout(page);
    await expect(zone).toBeInViewport();
    await expect.poll(leftEdge).toBe(272);
    expect(await canvas?.evaluate((el) => el.isConnected)).toBe(true);
  }
});

test('模型树支持中文和代码筛选，保留工程名称和实际类型', async ({ page }) => {
  await expect(page.getByTestId('model-tree-tabs').getByRole('button')).toHaveText(['设计层级', '房间', '工程结构', '待删除']);
  await expect(page.getByTestId('model-tree-source-switch').getByRole('button')).toHaveText(['文件', '数据库']);
  const filter = page.getByTestId('model-tree-filter-trigger');
  await filter.click();
  const input = page.getByTestId('model-tree-type-input');
  const option = page.getByTestId('model-tree-type-option');
  await expect(option).toHaveCount(4);
  await input.fill('管');
  await input.press('Enter');
  await expect(input).toHaveValue('管');
  await expect(option).toHaveCount(2);
  await input.fill('管道');
  await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
  await expect(input).toHaveValue('管道');
  await input.press('Enter');
  await expect(input).toHaveValue('');
  await expect(filter).toHaveAttribute('title', /类型：管道$/);
  await input.fill('pipe');
  await expect(option).toHaveCount(1);
  await expect(option).toContainText('管道');
  await expect(option).toHaveAttribute('title', 'PIPE');
  await expect(option.getByRole('checkbox')).toBeChecked();
  await filter.click();
  await page.getByTestId('model-tree-name-input').fill('101');
  const result = page.getByTestId('model-tree-search-results').getByRole('button').first();
  await expect(result).toContainText('100-P-101-A');
  await expect(result).toContainText('管道');
  await expect(result).toContainText('8000');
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
  await expect(page.getByRole('button', { name: '展开 站点 AREA-100' })).toBeInViewport();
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
  await page.getByLabel('切换到功能区菜单').click();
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

test('颜色配置和管理在默认侧栏可直接编辑，值和文件字段保持兼容', async ({ page }) => {
  await page.locator('[data-ribbon-tab="view"]:visible').click();
  await page.locator('[data-command="panel.materialConfig"]:visible').click();
  const colors = page.getByTestId('material-panel');
  await expect(colors).toBeVisible();
  await expectNoHorizontalScroll(colors);
  await colors.getByLabel('筛选构件类型').fill('box');
  const box = colors.getByRole('button', { name: '箱体', exact: true });
  await expect(box).toHaveAttribute('title', '箱体（BOX）');
  await colors.getByLabel('筛选构件类型').fill('箱体');
  await box.click();
  await expect(colors.getByText('箱体（BOX）', { exact: true })).toBeVisible();
  await colors.getByLabel('粗糙度', { exact: true }).fill('0.62');
  await expect(colors.getByLabel('粗糙度滑块')).toHaveValue('0.62');
  await colors.getByRole('button', { name: '保存', exact: true }).click();
  await expect(colors.getByRole('status')).toHaveText('已保存到本机');
  const download = page.waitForEvent('download');
  await colors.getByRole('button', { name: '导出', exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('model-display.config.json');
  const content = await (await file.createReadStream()).toArray();
  expect(JSON.parse(Buffer.concat(content).toString()).materialConfigs.BOX.roughness).toBe(0.62);
  await colors.getByRole('button', { name: '主题配色' }).click();
  await colors.getByLabel('上级构件类型代码').fill('BRAN');
  await colors.getByRole('button', { name: '添加', exact: true }).click();
  await expect(colors.getByRole('group', { name: '上级构件类型' })).toContainText('分支');
  await expect(colors.getByLabel('不透明度', { exact: true })).toBeVisible();
  await expect(colors).not.toContainText(/Material Types|Owner|NEW NOUN|Apply|Save|Export/);
  await expectNoHorizontalScroll(colors);
  await page.locator('[data-ribbon-tab="view"]:visible').click();
  await page.locator('[data-command="panel.manager"]:visible').click();
  const manager = page.getByTestId('tool-manager-panel');
  await expect(manager.getByRole('combobox', { name: '显示单位' })).toBeVisible();
  await manager.getByRole('button', { name: '刷新视角' }).click();
  await expect(manager).toContainText('相机位置');
  await expect(manager).not.toContainText(/position:|recenter|auto-fit|unit_info/);
  await manager.getByText('导出测量与批注', { exact: true }).click();
  await expect(manager.getByLabel('导出内容')).toBeVisible();
  await expectNoHorizontalScroll(manager);
  for (const fold of await manager.locator('summary').all()) {
    await fold.click();
    await expectNoHorizontalScroll(manager);
  }
});

test('批注和渲染共用右栏，预览随线宽变化，预设可恢复', async ({ page }) => {
  const viewer = page.locator('canvas.viewer');
  const width = (await viewer.boundingBox())!.width;
  await page.locator('[data-ribbon-tab="settings"]:visible').click();
  await page.locator('[data-command="annotation.settings"]:visible').click();
  const style = page.getByTestId('annotation-style-panel');
  await expect(style).toBeVisible();
  await style.getByRole('radio', { name: /三维包围盒/ }).check();
  await style.getByRole('button', { name: '醒目' }).click();
  const preview = style.getByTestId('annotation-style-preview-line-text');
  await expect(preview).toBeVisible();
  await expect(style.getByTestId('annotation-style-preset-bold')).toHaveAttribute('aria-pressed', 'true');
  await style.locator('details[open]').getByLabel('主线宽度').fill('7');
  await expect(preview).toHaveCSS('height', '7px');
  await expect(style.getByTestId('annotation-style-preset-bold')).toHaveAttribute('aria-pressed', 'false');
  await style.getByText('包围盒批注', { exact: true }).click();
  await style.getByRole('button', { name: '恢复默认引线' }).click();
  await expect(style.getByRole('radio', { name: /三维包围盒/ })).toBeChecked();
  await expect(style).not.toContainText(/OBB|AABB|Halo/);
  await expectNoHorizontalScroll(style);
  await page.locator('[data-ribbon-tab="settings"]:visible').click();
  await page.locator('[data-command="settings.renderMode"]:visible').click();
  const render = page.getByTestId('render-mode-settings-panel');
  await expect(render).toBeVisible();
  await expect(style).toBeHidden();
  await expect.poll(async () => (await viewer.boundingBox())?.width).toBe(width);
  await render.getByRole('button', { name: '标准', exact: true }).click();
  const edges = render.getByTestId('render-mode-effect-hlr');
  await expect(edges).toBeDisabled();
  await render.getByRole('button', { name: 'E3D 外观' }).click();
  await render.getByTestId('render-mode-preset-e3d31-factory').check();
  await edges.uncheck();
  await expect(render.getByTestId('render-mode-url-hint')).toBeHidden();
  await render.getByText('链接参数').click();
  await expect(render.getByTestId('render-mode-url-hint')).toContainText('dtx_look_hlr=0');
  await render.getByRole('button', { name: '恢复预设' }).click();
  await expect(edges).toBeChecked();
  await expectNoHorizontalScroll(render);
});

test('关联房间显示中文停用提示，拖到边缘后缩小窗口仍可关闭', async ({ page }) => {
  await page.route('**/element/rooms?*', (route) => route.fulfill({ json: {
    status: 'disabled', reason: 'room_membership=false', memberships: [],
  } }));
  await page.getByRole('button', { name: '展开 站点 AREA-100' }).click();
  await page.getByRole('button', { name: '展开 区域 100-PIPING' }).click();
  const row = page.getByTestId('model-tree-row').filter({ hasText: '管道 100-P-101-A' });
  await row.click({ button: 'right' });
  await page.getByTestId('model-tree-view-rooms').click();
  const dialog = page.getByRole('dialog', { name: '关联房间' });
  await expect(dialog).toContainText('未启用房间归属计算');
  await expect(dialog).not.toContainText('room_membership');
  await dialog.getByText('关联房间', { exact: true }).hover();
  await page.mouse.down();
  const viewport = page.viewportSize()!;
  await page.mouse.move(viewport.width - 2, viewport.height - 2, { steps: 5 });
  await page.mouse.up();
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 320, height: 480 });
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await expectNoHorizontalScroll(dialog);
  await dialog.getByRole('button', { name: '关闭关联房间' }).click();
  await expect(dialog).toBeHidden();
});

test('展开模型树，按值筛选属性，再检索管线和清除过滤', async ({ page }) => {
  await page.getByRole('button', { name: '展开 站点 AREA-100' }).click();
  await page.getByRole('button', { name: '展开 区域 100-PIPING' }).click();
  const pipe = page.getByTestId('model-tree-row').filter({ hasText: '管道 100-P-101-A' });
  await pipe.click();
  const inspector = page.getByTestId('properties-panel');
  await expect(inspector.getByText('150 mm')).toBeVisible();
  const filter = inspector.getByLabel('筛选属性名称或值');
  const bore = inspector.getByRole('rowheader', { name: '公称通径' });
  await expect(bore).toHaveAttribute('title', 'BORE');
  await filter.fill('通径');
  await expect(inspector.getByText('150 mm')).toBeVisible();
  await filter.fill('bore');
  await expect(bore).toBeVisible();
  await filter.fill('管道');
  await expect(inspector.locator('[data-attr-key="TYPE"]')).toContainText('管道');
  await filter.fill('PIPE');
  await expect(inspector.locator('[data-attr-key="TYPE"]')).toContainText('管道');
  await filter.fill('冷却水');
  await expect(inspector.getByRole('rowheader', { name: '描述' })).toHaveAttribute('title', 'DESC');
  await expect(bore).toBeHidden();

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

test('搜索管道后属性和添加所选使用同一条管道的唯一分支', async ({ page }) => {
  await page.route('**/api/v1/tree/children*', async (route) => {
    const url = new URL(route.request().url());
    const id = url.searchParams.get('refno')?.replace('/', '_');
    const children = id === zone.refno
      ? pipes.map(pipe => ({ ...pipe, children_count: 1 }))
      : pipes.flatMap((pipe, i) => pipe.refno === id ? [node(16 + i, 'BRAN', pipe.name + '/B1', 0, pipe.refno)] : []);
    if (!children.length) return route.fallback();
    await route.fulfill({ json: { source: 'direct', parent: id, view: 'resolved', nodes: children } });
  });
  await page.route('**/api/v1/tree/ancestors*', async route => {
    const id = new URL(route.request().url()).searchParams.get('refno')?.replace('/', '_');
    if (id !== '8000_16' && id !== '8000_17') return route.fallback();
    await route.fulfill({ json: { source: 'direct', refnos: [id, id.replace('_1', '_'), zone.refno, site.refno] } });
  });
  await page.route('**/api/v1/element/attributes*', async route => {
    const refno = String(route.request().postDataJSON().refno).replace('/', '_');
    const name = pipes[refno.endsWith('7') ? 1 : 0]!.name;
    const noun = refno.startsWith('8000_1') ? 'BRAN' : 'PIPE';
    const values = { NAME: noun === 'PIPE' ? name : name + '/B1', NOUN: noun, BORE: refno === '8000_7' ? '250 mm' : '150 mm' };
    await route.fulfill({ json: { source: 'direct', refno: refno.replace('_', '/'), noun, dbnum: 8000, complete: true,
      attributes: Object.entries(values).map(([key, value]) => ({
        name: key, value_type: 'TEXT', display: value, value, is_unset: false, editable: false, is_uda: false,
      })) } });
  });
  await page.getByRole('button', { name: '展开 站点 AREA-100' }).click();
  await page.getByRole('button', { name: '展开 区域 100-PIPING' }).click();
  await page.locator('[data-tree-index][data-refno="8000_6"]').click();
  const inspector = page.getByTestId('properties-panel');
  await expect(inspector).toContainText('150 mm');
  const search = page.getByTestId('model-tree-name-input');
  const results = page.getByTestId('model-tree-search-results');
  await search.fill('101');
  await results.getByRole('button').filter({ hasText: '101-B' }).press('Enter');
  await expect(page.locator('[data-tree-index][data-selected="true"]')).toHaveAttribute('data-refno', '8000_7');
  await expect(inspector).toContainText('250 mm');
  await openInspection(page, 'initiateReview');
  const form = page.locator('[data-panel="initiateReview"]');
  await form.getByRole('button', { name: '添加所选' }).click();
  await expect(form).toContainText('8000_17');
  await expect(form).not.toContainText('8000_16');
  await page.locator('.dv-tab').filter({ hasText: '属性' }).first().click();
  await search.fill('101');
  await results.getByRole('button').filter({ hasText: '101-A' }).click();
  await expect(inspector).toContainText('150 mm');
});

test('搜索的旧路径加载结束后不会覆盖后点的构件', async ({ page }) => {
  await page.getByRole('button', { name: '展开 站点 AREA-100' }).click();
  await page.getByRole('button', { name: '展开 区域 100-PIPING' }).click();
  const matchB = (url: URL) => url.pathname.endsWith('/tree/ancestors') &&
    url.searchParams.get('refno')?.replace('/', '_') === '8000_7';
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(matchB, async route => {
    await gate;
    await route.fulfill({ json: offlineResponse(new URL(route.request().url())) });
  });
  const requested = page.waitForRequest(req => matchB(new URL(req.url())));
  const responded = page.waitForResponse(res => matchB(new URL(res.url())));
  try {
    await page.getByTestId('model-tree-name-input').fill('101');
    await page.getByTestId('model-tree-search-results').getByRole('button').filter({ hasText: '101-B' }).press('Enter');
    await requested;
    await page.locator('[data-tree-index][data-refno="8000_6"]').click();
  } finally {
    release();
  }
  await responded;
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.locator('[data-tree-index][data-selected="true"]')).toHaveAttribute('data-refno', '8000_6');
  await expect(page.getByTestId('properties-panel')).toContainText('8000_6');
});

test('默认入口在连接期间显示状态并可重新连接', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/v1/health*', async route => {
    await gate;
    await route.fulfill({ json: { status: 'ok', project: 'AvevaMarineSample', tree_state: 'ready' } });
  }, { times: 1 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  try {
    const pending = page.getByTestId('project-bootstrap-loading');
    await expect(pending.getByRole('status')).toContainText('正在连接模型服务');
    await expect(pending.getByRole('button', { name: '重新连接' })).toBeEnabled();
  } finally {
    release();
  }
  await expect(page.getByTestId('project-bootstrap-loading')).toBeHidden();
  await expect(page.getByTestId('model-tree-tabs')).toBeVisible();
});

test('模型树支持键选与上下文菜单，收起侧栏不保留隐藏焦点', async ({ page }) => {
  const tree = page.getByRole('tree', { name: '设计层级' });
  const rows = tree.getByRole('treeitem');
  await rows.first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(rows.nth(2)).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(2)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(rows.nth(3)).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(3)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('properties-panel')).toContainText('8000_6');
  await page.keyboard.press('Shift+F10');
  const menu = page.locator('[data-model-tree-context-menu]');
  await expect(menu.locator('button').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(rows.nth(3)).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await expectSides(page, false, false);
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.closest('.dv-groupview')?.clientWidth)).not.toBe(0);
  }
});

test('校审向导允许在目标输入框输入，退出后焦点回到入口', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const guide = page.getByRole('button', { name: '三维校审导航' });
  await guide.click();
  const next = page.getByRole('button', { name: '下一步', exact: true });
  await page.locator('[data-ribbon-tab="review"]').click();
  await next.click();
  await expect(page.locator('.onboarding-tooltip')).toContainText('2 /');
  await next.click();
  await expect(page.locator('.onboarding-tooltip')).toContainText('PMS');
  const input = page.getByLabel('数据包名称');
  await input.click();
  await page.keyboard.type('PIPE-A');
  await expect(input).toHaveValue('PIPE-A');
  await page.keyboard.press('Escape');
  await expect(page.locator('.onboarding-root')).toBeHidden();
  await expect(guide).toBeFocused();
});

test('流转历史限制焦点并在退出时恢复，隐藏提交入口不参与导航', async ({ page }) => {
  await openInspection(page, 'initiateReview');
  await expect(page.getByTestId('initiate-submit-trigger')).toHaveCount(0);
  await openInspection(page, 'resubmissionTasks');
  const trigger = page.getByRole('button', { name: '流转历史' });
  await trigger.press('Enter');
  const dialog = page.getByRole('dialog', { name: '供水管线校核' });
  await expect(dialog).toBeVisible();
  for (const key of ['Shift+Tab', 'Tab', 'Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    await expect(dialog.locator(':focus')).toHaveCount(1);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test.describe('触摸工作台', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test('收起两侧后，测量按钮不会被隐藏的树拦截', async ({ page }) => {
    await page.getByTitle('左侧面板', { exact: true }).tap();
    await page.getByRole('button', { name: '展开 站点 AREA-100' }).tap();
    await page.getByRole('button', { name: '展开 区域 100-PIPING' }).tap();
    await page.getByText('管道 100-P-101-A', { exact: true }).tap();
    const right = page.getByTitle('右侧面板', { exact: true });
    await right.tap();
    await expect(page.getByTestId('properties-panel')).toContainText('150 mm');
    await right.tap();
    await expectSides(page, false, false);
    await page.getByRole('group', { name: '三维工具' }).getByRole('button', { name: '测量', exact: true }).tap();
    await page.getByTestId('left-measure-menu').getByRole('button', { name: '距离', exact: true }).tap();
    await expect(page.getByTestId('measurement-overlay-settings-trigger')).toBeVisible();
  });

  test('从帮助进入校审向导会打开紧凑菜单', async ({ page }) => {
    await page.getByRole('button', { name: '主菜单' }).tap();
    await page.locator('[data-ribbon-tab="help"]').tap();
    await page.getByRole('button', { name: '校审导航', exact: true }).tap();
    await expect(page.locator('[data-ribbon-tab="review"]')).toBeInViewport();
    await page.locator('[data-ribbon-tab="review"]').tap();
    await page.getByRole('button', { name: '下一步' }).tap();
    await expect(page.locator('.onboarding-tooltip')).toContainText('2 /');
    await page.getByRole('button', { name: '下一步' }).tap();
    await page.getByLabel('数据包名称').tap();
    await expect(page.getByLabel('数据包名称')).toBeFocused();
  });
});

test('RVM 独立页短窗口可展开节点，子节点失败可重试，窄屏可看结果', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 540 });
  await page.route('**/api/v1/tree/children*', route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.goto('/?page=rvm-check');
  const siteButton = page.getByRole('button', { name: /展开.*AREA-100/ });
  await siteButton.click();
  await expect(page.getByRole('button', { name: /SITE.*AREA-100/ })).toBeVisible();
  await page.getByRole('button', { name: '重试' }).click();
  await page.getByRole('button', { name: /展开.*100-PIPING/ }).click();
  await expect(page.getByRole('button', { name: /PIPE.*101-B/ })).toBeVisible();
  await expect(page.locator('.rvm-tree button:empty')).toHaveCount(0);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 568 });
    const result = page.getByRole('region', { name: '核对结果' });
    await result.scrollIntoViewIfNeeded();
    await expect(result).toBeInViewport({ ratio: 0.95 });
    expect(await result.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
});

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
  await page.route('**/rule-check/quick-run', route => {
    const request = route.request();
    const { rules, precise } = request.postDataJSON();
    const url = new URL(request.url());
    url.searchParams.set('rules', rules.join(','));
    url.searchParams.set('precise', precise ? '1' : '0');
    return route.fulfill({ json: {
      spatial: ruleCheckResponse(url),
      summary: { verdict: 'violated', details_complete: true, total_findings: 2, rules_run: rules.length },
      warnings: [], readiness_status: 'passed',
    } });
  });
  const request = page.waitForRequest(req => new URL(req.url()).pathname.endsWith('/rule-check/quick-run'));
  await page.getByTestId('rule-check-run-btn').click();
  expect((await request).postDataJSON()).toMatchObject({ engines: ['spatial'], rules: ['W-02'], precise: true });
  await expect(page.getByTestId('rule-check-precise-summary')).toContainText('精确复核');
  const category = page.getByTestId('rule-check-category-W-02');
  await expect(page.locator('[data-category]')).toHaveCount(1);
  await expect(category).toContainText('支架净距');
  await expect(category).not.toContainText('8000_7');
  const filters = page.getByTestId('rule-check-filter-toggle');
  const search = page.getByTestId('rule-check-result-search');
  await search.fill('支架');
  await category.click();
  const detail = page.getByTestId('rule-check-detail');
  await expect(detail).toContainText('支架净距');
  await expect(page.getByTestId('rule-check-position')).toContainText('1 / 2');
  await expect(page.getByTestId('rule-check-location')).toContainText('8000_6');
  await dragRightPanel(page, 222);
  await expectNoHorizontalScroll(page.locator('[data-panel="ruleCheck"]'));
  await page.getByTestId('rule-check-next').click();
  await expect(page.getByTestId('rule-check-position')).toContainText('2 / 2');
  await expect(page.getByTestId('rule-check-location')).toContainText('8000_7');
  await page.getByTestId('rule-check-back').click();
  await expect(filters).toHaveAccessibleName(/筛选结果/);
  await expect.poll(async () => {
    const boxes = await Promise.all([search, filters].map((control) => control.boundingBox()));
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
  await expect(search).toHaveValue('支架');
  await expect(category).toBeVisible();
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

async function openCheckerTasks(page: Page, openReview = true) {
  await page.route(/\/users\/me(?:\?|$)/, (route) => route.fulfill({ json: { success: true, user: checker } }));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('.viewer-panel-container')).toBeVisible();
  const review = page.locator('[data-panel="review"]');
  if (openReview) {
    await openInspection(page, 'review');
    await expect(review).toBeVisible();
  }
  await openInspection(page, 'reviewerTasks');
  const list = page.locator('[data-panel="reviewerTasks"]');
  await expect(list).toBeVisible();
  return { list, review };
}

test('校审页尚未打开时从待办进入，收起右栏后不再自动弹出', async ({ page }) => {
  const { list, review } = await openCheckerTasks(page, false);
  await expect(review).toHaveCount(0);
  await list.getByRole('button', { name: '打开校审', exact: true }).click();
  await expect(review).toBeVisible();
  await expect(review).toContainText('泵组接口校核');
  await expect(list).toBeHidden();
  await page.setViewportSize({ width: 320, height: 480 });
  await expectSides(page, false, false);
  await expect(page.locator('.viewer-panel-container')).toHaveCSS('width', '320px');
  await page.setViewportSize({ width: 1440, height: 900 });
  await expectSides(page, true, true);
  await expect(review).toBeVisible();
  await expect(review).toContainText('泵组接口校核');
});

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

function visibleDimensionLabels(page: Page) {
  return page.evaluate(() => {
    type Layout = { labelBounds?: { width: number }; primitives: unknown[]; derived: { formattedLabel: string } };
    const { __viewerContext } = window as Window & {
      __viewerContext: { dimensionSystem: { value: { viewport: { getLayouts(): Layout[] } } } };
    };
    return __viewerContext.dimensionSystem.value.viewport.getLayouts()
      .filter((layout) => layout.labelBounds && layout.labelBounds.width > 0 && layout.primitives.length > 0)
      .map((layout) => layout.derived.formattedLabel).sort();
  });
}

async function startMeasurement(page: Page, name: string) {
  const tools = page.getByRole('group', { name: '三维工具' });
  await tools.getByRole('button', { name: '测量', exact: true }).click();
  const menu = page.getByTestId('left-measure-menu');
  await menu.getByRole('button', { name, exact: true }).click();
  await expect(menu).toBeHidden();
}

test('测量菜单与功能区一致，Esc 分层关闭捕捉设置，标高与高差共用基准', async ({ page }) => {
  const bar = page.getByTestId('measurement-overlay-bar');
  const panel = page.getByTestId('measurement-panel');
  await startMeasurement(page, '距离');
  await expect(bar).toBeInViewport({ ratio: 1 });
  await expect(panel).toBeVisible();
  const trigger = page.getByTestId('measurement-overlay-settings-trigger');
  await trigger.click();
  const settings = page.getByTestId('measurement-overlay-settings-popover');
  await expect(settings).toBeVisible();
  await expect(settings.getByTestId('measurement-overlay-source-picker')).toContainText('连接点');
  await expect(settings.getByTestId('measurement-overlay-pick-type-snap')).toHaveText('就近捕捉');
  await expect(settings.getByTestId('measurement-overlay-pick-filter-graphics')).toHaveText('网格');
  await expect(settings).not.toContainText(/P-Point|Item 原点|Graphics|Snap|E3D|Fraction/);
  const status = page.getByTestId('measurement-overlay-status');
  await expect(status).toHaveAttribute('title', /选择起点/);
  await expect(status).not.toHaveAttribute('title', /Snap|Cursor|Fraction/);
  await expect(panel.getByTestId('measurement-wrt-mode').locator('option')).toHaveText([
    '世界坐标系', '当前构件', '上级构件', '指定构件',
  ]);
  await page.getByTestId('measurement-overlay-mode-free').click();
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(bar).toBeVisible();

  await startMeasurement(page, '点标高');
  const datum = page.getByTestId('measurement-elevation-datum');
  await datum.fill('3.75');
  await datum.press('Tab');
  await startMeasurement(page, '高差');
  await expect(datum).toHaveValue('3.75');
  await panel.getByRole('button', { name: '归零' }).click();
  await expect(datum).toHaveValue('0');
  await panel.getByTestId('measurement-mode-measure_angle').click();
  await expect(bar).toContainText('角度');
  await expectNoHorizontalScroll(panel);

  await startMeasurement(page, '构件最近点');
  await expect(bar).toBeHidden();
  const object = page.getByTestId('object-measure-drawer');
  await expect(object).toBeVisible();
  await object.getByRole('button', { name: '结束测量' }).click();
  await expect(object).toBeHidden();
  const wizard = page.getByTestId('measurement-wizard');
  for (const name of ['点到面', '管间中心距', '管道至墙柱净距']) {
    await startMeasurement(page, name);
    await expect(wizard).toBeInViewport({ ratio: 1 });
    await expect(wizard.getByRole('status')).not.toBeEmpty();
    await expect(wizard.getByRole('status')).not.toContainText(/BRAN|TUBI|refno|测量：/);
    await wizard.getByRole('button', { name: '取消测量' }).click();
    await expect(wizard).toBeHidden();
  }
});

test('最短距离入口可在画布和功能区互切，方式、选中状态与提示一致', async ({ page }) => {
  const status = page.getByTestId('measurement-overlay-status');
  const variant = page.getByTestId('measurement-distance-variant');
  const menu = page.getByTestId('left-measure-menu');
  await startMeasurement(page, '最短距离');
  await expect(variant).toHaveValue('shortest');
  await expect(status.locator('strong')).toHaveText('最短距离');
  await expect(status.locator('span')).toHaveText('1/2 选择第一项');
  await expect(status).toHaveAttribute('title', /点、线或面/);
  await expect(status.locator('span').evaluate(el => el.scrollWidth <= el.clientWidth)).resolves.toBe(true);
  await page.getByRole('group', { name: '三维工具' }).getByRole('button', { name: '测量', exact: true }).click();
  await expect(menu.getByRole('button', { name: '最短距离', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(menu.getByRole('button', { name: '距离', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await menu.getByRole('button', { name: '距离', exact: true }).click();
  await expect(variant).toHaveValue('point-to-point');
  await expect(status).toContainText('选择起点');
  await page.locator('[data-ribbon-tab="measurement"]').click();
  await page.locator('[data-command="measurement.shortest"]:visible').first().click();
  await expect(variant).toHaveValue('shortest');
  await expect(status).toContainText('选择第一项');
  await page.getByTestId('measurement-overlay-settings-trigger').click();
  await page.getByTestId('measurement-overlay-mode-free').click();
  await expect(page.getByTestId('measurement-overlay-continuous')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByTestId('measurement-result-keep-toggle').uncheck();
  const canvas = page.locator('canvas.viewer');
  const { width, height } = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: width / 2 - 15, y: height / 2 - 55 } });
  await expect(status.locator('span')).toHaveText('2/2 选择第二项');
  const hint = page.getByTestId('viewer-tool-hint');
  await expect(hint).toContainText('已选 模型表面点');
  await expect(hint).not.toContainText(/已选.*已选|Snap|Mesh Pick Point|P-Point/);
  await canvas.click({ position: { x: width / 2 + 156, y: height / 2 - 70 } });
  await expect(page.getByTestId('measurement-result-row-distance')).toContainText(/\d+mm/);
  await expect(page.getByTestId('measurement-shortest-info')).toHaveText('两个模型表面点');
  await expect(page.getByTestId('measurement-result-points')).toHaveCount(0);
  const persist = page.getByTestId('measurement-result-persist-now');
  await expect(persist).toBeVisible();
  await variant.selectOption('point-to-point');
  await expect(persist).toHaveCount(0);
  await variant.selectOption('shortest');
  await persist.click();
  await expect(persist).toHaveCount(0);
  await expect(page.locator('[data-testid^="measurement-summary-"]')).toContainText('最短距离 两个模型表面点');
  await variant.selectOption('point-to-point');
  await expect(page.getByTestId('measurement-shortest-info')).toHaveCount(0);
  await expect(page.getByTestId('measurement-result-row-distance')).toHaveCount(0);
  await expect(status.locator('strong')).toHaveText('距离');
  await expect(status).toContainText('选择起点');
  await page.locator('[data-ribbon-tab="measurement"]').click();
  await page.locator('[data-command="measurement.distance"]:visible').first().click();
  await expect(status).toBeHidden();
});

test('三点角度在结果、记录和画布使用相同单位，切换两线夹角不沿用三点结果', async ({ page }) => {
  await startMeasurement(page, '角度');
  await page.getByTestId('measurement-overlay-settings-trigger').click();
  await page.getByTestId('measurement-overlay-mode-free').click();
  await page.keyboard.press('Escape');
  const canvas = page.locator('canvas.viewer');
  const { width, height } = (await canvas.boundingBox())!;
  for (const [x, y] of [[-15, -55], [156, -70], [14, 64]] as const) {
    await canvas.click({ position: { x: width / 2 + x, y: height / 2 + y } });
  }
  const inspector = page.getByTestId('measurement-result-inspector');
  const value = inspector.getByTestId('measurement-result-row-angle').locator('dd');
  const summary = page.locator('[data-testid^="measurement-summary-"]');
  const angleUnit = inspector.getByTestId('measurement-angle-unit');
  for (const [unit, suffix] of [['default', '°'], ['radians', ' rad'], ['gradians', ' gon']] as const) {
    await angleUnit.selectOption(unit);
    await expect(value).toContainText(suffix);
    const number = (await value.innerText()).split('\n')[0]!.trim();
    await expect(summary.locator('strong')).toHaveText(number);
    await expect.poll(() => visibleDimensionLabels(page)).toEqual([number]);
  }
  await expect(summary.locator('dt')).toHaveText(['度分秒', '第一边方向', '第二边方向']);
  const variant = inspector.getByTestId('measurement-angle-variant');
  await variant.selectOption('two-line');
  await expect(inspector.getByTestId('measurement-angle-result')).toBeHidden();
  await expect(page.getByTestId('measurement-overlay-status')).toContainText('两线夹角');
  await variant.selectOption('three-point');
  await expect(value).toContainText(' gon');
  await expectNoHorizontalScroll(page.getByTestId('measurement-panel'));
});

test('垂距模式切换厘米后，结果、记录与可见标注同步，隐藏时不留分量线', async ({ page }) => {
  await startMeasurement(page, '距离');
  await page.getByTestId('measurement-result-perpendicular-toggle').check();
  await expect(page.getByTestId('measurement-overlay-status').locator('strong')).toHaveText('垂距');
  await page.getByTestId('measurement-overlay-settings-trigger').click();
  await page.getByTestId('measurement-overlay-mode-free').click();
  await page.keyboard.press('Escape');
  const canvas = page.locator('canvas.viewer');
  const { width, height } = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: width / 2 - 15, y: height / 2 - 55 } });
  await canvas.click({ position: { x: width / 2 + 156, y: height / 2 - 70 } });
  const inspector = page.getByTestId('measurement-result-inspector');
  const result = (key: string) => inspector.getByTestId('measurement-result-row-' + key).locator('dd');
  await expect(result('distance')).toContainText(/\d+mm/);
  await expect(inspector.getByTestId('measurement-perpendicular-info')).toContainText('按两点距离计算');
  await expect(inspector.getByTestId('measurement-result-points')).toHaveCount(0);
  await inspector.getByTestId('measurement-unit-system').selectOption('metric');
  await inspector.getByTestId('measurement-display-unit').selectOption('CM');
  await expect(inspector.locator('option:checked')).toContainText(['两点距离', '公制', '厘米 cm', '世界坐标系']);
  await expect(result('distance')).toContainText(/\d+cm/);
  const values = await Promise.all(['distance', 'vertical', 'horizontal'].map(async key =>
    (await result(key).innerText()).match(/[\d.]+cm/)![0]!));
  const summary = page.locator('[data-testid^="measurement-summary-"]');
  await expect(summary.getByRole('button')).toHaveText('垂距测量');
  await expect(summary.locator('strong')).toHaveText(values[0]!);
  await expect(summary.locator('dt')).toHaveText(['垂直距离', '水平距离']);
  await expect(summary.locator('dd')).toHaveText(values.slice(1));
  await expect(summary).toContainText('目标点');
  const labels = values.map(value => value.replace('cm', ' cm')).sort();
  await expect.poll(() => visibleDimensionLabels(page)).toEqual(labels);
  const visibility = page.locator('[data-testid^="measurement-visibility-button-"]');
  await visibility.click();
  await expect.poll(() => visibleDimensionLabels(page)).toEqual([]);
  await visibility.click();
  await expect.poll(() => visibleDimensionLabels(page)).toEqual(labels);
  await expectNoHorizontalScroll(page.getByTestId('measurement-panel'));
});

test('在演示模型上实测两点距离，退出后仍可在两点之间悬停读取尺寸', async ({ page }) => {
  await startMeasurement(page, '距离');
  await page.getByTestId('measurement-overlay-settings-trigger').click();
  await page.getByTestId('measurement-overlay-mode-free').click();
  await expect(page.getByTestId('measurement-overlay-source-mesh')).toBeChecked();
  await expect(page.getByTestId('measurement-overlay-pick-type-exact')).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');

  // 14 个固定演示几何体中，两段圆柱朝向观察者的表面。取点以画布中心为基准。
  const canvas = page.locator('canvas.viewer');
  const box = (await canvas.boundingBox())!;
  const first = { x: box.width / 2 - 15, y: box.height / 2 - 55 };
  const last = { x: box.width / 2 + 156, y: box.height / 2 - 70 };
  await canvas.hover({ position: first });
  await expect(page.getByText('可拾取点', { exact: true })).toBeVisible();
  await canvas.click({ position: first });
  await expect(page.getByTestId('measurement-overlay-status')).toContainText('选择终点');
  await canvas.click({ position: last });
  const distance = page.getByTestId('measurement-result-row-distance').locator('dd');
  await expect(distance).toContainText(/\d+mm/);
  const value = (await distance.innerText()).match(/(\d+)mm/)![1]!;
  await expect(distance).toContainText('近似（精度未知）');
  await expect(page.getByTestId('measurement-distance-warnings')).toHaveText('未记录计算方法');
  await page.getByTestId('measurement-overlay-exit').click();

  // 直接在连线中点向上偏移一个标注高度，避免仅验证侧栏有数值、实际尺寸线却落在画布外。
  await canvas.hover({ position: { x: (first.x + last.x) / 2, y: (first.y + last.y) / 2 - 10 } });
  const tooltip = page.getByTestId('dimension-hover-tooltip');
  await expect(tooltip).toContainText(value + ' mm');
  await expect(tooltip).toContainText('距离测量');

  const middle = { x: (first.x + last.x) / 2, y: (first.y + last.y) / 2 - 10 };
  await canvas.click({ position: middle, button: 'right' });
  const unitMenu = page.getByTestId('measurement-menu-change-unit');
  await expect(unitMenu).toContainText('全局单位');
  await expect(unitMenu.getByTestId('measurement-menu-unit-mm')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await startMeasurement(page, '距离');
  await page.getByTestId('measurement-unit-system').selectOption('metric');
  await page.getByTestId('measurement-display-unit').selectOption('CM');
  await page.getByTestId('measurement-overlay-exit').click();
  await canvas.click({ position: middle, button: 'right' });
  await expect(unitMenu).toContainText('距离单位');
  await expect(unitMenu.getByTestId('measurement-menu-unit-cm')).toHaveAttribute('aria-pressed', 'true');
  await unitMenu.getByTestId('measurement-menu-unit-m').click();
  await expect.poll(() => visibleDimensionLabels(page)).toContain(String(Number(value) / 1000) + ' m');
  await page.keyboard.press('Escape');
  await startMeasurement(page, '距离');
  await expect(page.getByTestId('measurement-display-unit')).toHaveValue('METRE');
  await page.getByTestId('measurement-unit-system').selectOption('default');
  await expect.poll(() => visibleDimensionLabels(page)).toContain(value + ' mm');
});

test('悬停管道距离时，同一管对的提示随重测和隐藏更新', async ({ page }) => {
  await startMeasurement(page, '管道距离');
  const replacePair = (distance: number) => page.evaluate(mm => {
    const api = (window as Window & { __plant3dPipeDistanceE2E: { setDebugResults(rows: unknown[]): void } }).__plant3dPipeDistanceE2E;
    api.setDebugResults([{
      id: 'pair', pipeA: '8000_6', pipeB: '8000_7', distance: mm, measurementKind: 'surface',
      start: [0, 0, 0], end: [mm, 0, 0], designPoints: { start: [0, 0, 0], end: [mm, 0, 0] },
    }]);
  }, distance);
  const row = page.getByTestId('pipe-distance-result');
  const tooltip = page.getByTestId('dimension-hover-tooltip');
  await replacePair(125);
  await expect.poll(() => visibleDimensionLabels(page)).toContain('125mm');
  await row.hover();
  await expect(tooltip).toContainText('125mm');
  await replacePair(350);
  await expect.poll(() => visibleDimensionLabels(page)).toContain('350mm');
  await expect(tooltip).toContainText('350mm');
  await row.getByTitle('隐藏该条标注').click();
  await expect(tooltip).toBeHidden();
});

test('管道距离切换连排、点选、框选和结构净距，单条显隐和筛选保持独立', async ({ page }) => {
  await startMeasurement(page, '距离');
  await startMeasurement(page, '管道距离');
  const drawer = page.getByTestId('pipe-distance-drawer');
  await expect(page.getByTestId('measurement-overlay-bar')).toBeHidden();
  await expect(drawer).toBeInViewport({ ratio: 1 });
  await drawer.getByRole('button', { name: '连排相邻' }).click();
  await drawer.getByRole('button', { name: '直段', exact: true }).click();
  await page.getByTestId('pipe-row-min-common').fill('320');
  await drawer.getByRole('button', { name: '管底对齐' }).click();
  await expect(page.getByTestId('pipe-row-fallback-normal')).toBeVisible();
  await drawer.getByRole('button', { name: '点选', exact: true }).click();
  const picking = page.getByTestId('pipe-distance-picking');
  await expect(picking).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(picking).toBeHidden();
  await expect(page.getByTestId('pipe-row-min-common')).toHaveValue('320');
  await drawer.getByRole('button', { name: '框选', exact: true }).click();
  await picking.getByRole('button', { name: /取消/ }).click();
  await expect(picking).toBeHidden();
  await drawer.getByRole('button', { name: '所有管对' }).click();
  await page.evaluate(() => {
    const api = (window as Window & { __plant3dPipeDistanceE2E?: { setDebugResults(rows: unknown[]): void } }).__plant3dPipeDistanceE2E!;
    api.setDebugResults([125, 350].map((distance, i) => ({
      id: 'pair-' + i, pipeA: '8000_6', pipeB: '8000_' + (7 + i), distance, measurementKind: 'surface',
      start: [0, 0, 0], end: [distance, 0, 0], designPoints: { start: [0, 0, 0], end: [distance, 0, 0] },
    })));
  });
  const results = page.getByTestId('pipe-distance-result');
  await expect(results).toHaveCount(2);
  const evidence = results.first().getByText('测量依据', { exact: true });
  const detail = results.first().locator('.pipe-detail');
  await expect(detail).toBeHidden();
  await evidence.click();
  await expect(detail).toBeVisible();
  await expect(detail).toContainText(/\S/);
  await expectNoHorizontalScroll(drawer);
  await evidence.click();
  await expect(detail).toBeHidden();
  await results.first().getByTitle('隐藏该条标注').click();
  await expect(drawer).toContainText('已隐藏 1 条标注');
  await drawer.getByLabel(/仅看 ≥/).fill('200');
  await expect(results).toHaveCount(1);
  await expect(results).toContainText('350');
  await drawer.getByRole('button', { name: '重置筛选' }).click();
  await expect(results).toHaveCount(2);
  await expect(drawer.getByTitle('隐藏该条标注')).toHaveCount(2);
  await drawer.getByTitle('收起管道距离').click();
  await expect(results.first()).toBeHidden();
  await drawer.getByTitle('展开管道距离').click();
  await expect(results.first()).toBeVisible();
  await expectNoHorizontalScroll(drawer);
  await drawer.getByTitle('关闭管道距离').click();
  await startMeasurement(page, '结构净距');
  const structure = page.getByTestId('bran-clearance-panel');
  await expect(structure).toBeVisible();
  await structure.getByLabel('管道编号').fill('8000/6');
  await structure.getByTestId('structure-category').selectOption('column');
  await expect(structure.getByTestId('structural-angle')).toBeVisible();
  await structure.getByTestId('bran-jump-pipe-nearby').click();
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText('已选 1 根管道');
  await expectNoHorizontalScroll(structure);
});

test('结构净距切换单条标注时，画布保留其余估算尺寸，恢复后数值一致', async ({ page }) => {
  const candidate = (refno: string, noun: string, dx: number, dy: number) => {
    const a = { x: dx ? -750 : -1250, y: dy ? -650 : -1250, z: 0 };
    const b = { x: a.x + dx, y: a.y + dy, z: 0 };
    const distance = Math.hypot(dx, dy);
    return {
      group: noun, nouns: [noun], candidates: [{
        refno, noun, distance_mm: distance, intersects: false,
        nearest: {
          source_segment_refno: '8000_15', source_segment_order: 1, source_point: a, target_point: b,
          vector: { dx, dy, dz: 0 },
        },
        annotation: { start_point: a, end_point: b, label_mm: distance },
      }],
    };
  };
  await page.route('**/spatial/nearest-clearance**', (route) => route.fulfill({ json: {
    success: true, noun_counts: { WALL: 1, SCTN: 1 }, excluded_self_members: 2,
    nearest_by_group: [candidate('8000_52', 'WALL', 1500, 0), candidate('8000_56', 'SCTN', 0, 1400)],
  } }));
  await startMeasurement(page, '结构净距');
  const panel = page.getByTestId('bran-clearance-panel');
  await panel.getByLabel('管道编号').fill('8000/15');
  await panel.getByTestId('bran-compute-run').click();
  const rows = panel.getByTestId('bran-result-row');
  await expect(rows).toHaveCount(2);
  await expect(panel.getByTestId('bran-noun-chip-WALL')).toContainText('墙体');
  const wall = rows.filter({ hasText: '墙体' });
  await expect(wall.getByTitle('WALL')).toBeVisible();
  await expect(wall).toContainText('1500');
  await expect(rows.filter({ hasText: '型钢' })).toContainText('1400');
  const visibleDimensions = () => visibleDimensionLabels(page);
  const both = ['型钢 ≈1400 mm', '墙体 ≈1500 mm'];
  await expect.poll(visibleDimensions).toEqual(both);
  const range = panel.getByTestId('bran-range-block');
  await range.locator('summary').click();
  await expect(range.getByTestId('bran-range-distance')).toBeVisible();
  await expect(range.getByTestId('bran-range-show')).toBeInViewport();
  await expectNoHorizontalScroll(panel);
  await range.locator('summary').click();
  await expect(range.getByTestId('bran-range-distance')).toBeHidden();
  await wall.getByRole('button', { name: '已标注', exact: true }).click();
  await expect.poll(visibleDimensions).toEqual(['型钢 ≈1400 mm']);
  await wall.getByRole('button', { name: '标注', exact: true }).click();
  await expect.poll(visibleDimensions).toEqual(both);
  await expectNoHorizontalScroll(panel);
});

test('构件至墙净距显示源构件，切换管道点选时互不干扰', async ({ page }) => {
  await page.getByRole('button', { name: '展开 站点 AREA-100' }).click();
  await page.getByRole('button', { name: '展开 区域 100-PIPING' }).click();
  await page.getByTestId('model-tree-row').filter({ hasText: '管道 100-P-101-A' }).click();
  await startMeasurement(page, '构件至墙净距');
  const picker = page.getByTestId('wall-clearance-picker');
  await expect(picker).toBeInViewport({ ratio: 1 });
  await expect(picker).toContainText('源构件 8000_6');
  await expect(picker.getByRole('button', { name: '确认' })).toBeDisabled();
  await expect(page.getByText(/请点选一堵墙/)).toHaveCount(0);
  await startMeasurement(page, '管道距离');
  await expect(picker).toBeHidden();
  const drawer = page.getByTestId('pipe-distance-drawer');
  await drawer.getByRole('button', { name: '点选', exact: true }).click();
  await expect(page.getByTestId('pipe-distance-picking')).toBeVisible();
  await expect(picker).toBeHidden();
  await startMeasurement(page, '构件至墙净距');
  await expect(drawer).toBeHidden();
  await expect(picker).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
});

test('空间查询切换与拾取可取消，拖动再缩小窗口不丢失参数和操作入口', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 600 });
  await startMeasurement(page, '管道距离');
  await page.getByRole('group', { name: '三维工具' }).getByRole('button', { name: '空间查询' }).click();
  const drawer = page.getByTestId('spatial-query-drawer');
  await expect(page.getByTestId('pipe-distance-drawer')).toBeHidden();
  await drawer.getByTestId('spatial-mode-distance').click();
  await drawer.getByRole('button', { name: '通过坐标' }).click();
  await drawer.getByLabel('X', { exact: true }).fill('145.5');
  await drawer.getByRole('button', { name: '10 m', exact: true }).click();
  await expect(drawer.getByLabel(/查询半径/)).toHaveValue('10');
  await drawer.getByTestId('spatial-mode-range').click();
  await drawer.getByRole('button', { name: '手输坐标' }).click();
  await drawer.getByRole('button', { name: '拾取中心' }).click();
  await expect(page.getByTestId('spatial-query-cancel-pick')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(drawer.getByLabel('X', { exact: true })).toHaveValue('145.5');
  await drawer.getByTestId('spatial-view-list').click();
  await drawer.getByTestId('spatial-advanced-toggle').click();
  await drawer.getByTestId('spatial-page-limit').fill('25');
  await drawer.getByTestId('spatial-query-mini-toggle').click();
  const header = drawer.locator('header');
  await header.hover();
  await page.mouse.down();
  await page.mouse.move(1010, 550, { steps: 6 });
  await page.mouse.up();
  await expect(drawer).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 320, height: 480 });
  await drawer.getByTestId('spatial-query-mini-expand').click();
  await expect(drawer).toBeInViewport({ ratio: 1 });
  await expect(drawer.getByTestId('spatial-page-limit')).toHaveValue('25');
  await expectNoHorizontalScroll(drawer);
  await drawer.getByRole('button', { name: '拾取中心' }).click();
  await page.getByTestId('spatial-query-cancel-pick').click();
  await drawer.getByRole('button', { name: '关闭空间查询' }).click();
  await expect(drawer).toBeHidden();
  await startMeasurement(page, '点到面');
  await expect(page.getByTestId('measurement-wizard')).toBeVisible();
});

test('窄画布的测量工具条、捕捉末项和管道选择不被方向球遮挡', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await startMeasurement(page, '距离');
  await expect(page.getByTestId('measurement-panel')).toBeHidden();
  const bar = page.getByTestId('measurement-overlay-bar');
  await expect(bar).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 320, height: 480 });
  await startMeasurement(page, '最短距离');
  const prompt = page.getByTestId('measurement-overlay-status').locator('span');
  await expect(prompt).toHaveText('1/2 选择第一项');
  await expect(prompt.evaluate(el => el.scrollWidth <= el.clientWidth)).resolves.toBe(true);
  await startMeasurement(page, '距离');
  await page.getByTestId('measurement-overlay-settings-trigger').click();
  const settings = page.getByTestId('measurement-overlay-settings-popover');
  await expectNoHorizontalScroll(settings);
  await settings.getByTestId('measurement-overlay-continuous').check();
  await page.keyboard.press('Escape');
  await page.getByTestId('measurement-overlay-exit').click();
  await expect(bar).toBeHidden();
  await startMeasurement(page, '管道距离');
  const drawer = page.getByTestId('pipe-distance-drawer');
  await drawer.getByRole('button', { name: '连排相邻' }).click();
  await expectNoHorizontalScroll(drawer);
  await drawer.getByTitle('收起管道距离').click();
  await drawer.getByTitle('展开管道距离').click();
  await drawer.getByRole('button', { name: '点选', exact: true }).click();
  await expect(page.getByTestId('pipe-distance-picking')).toBeInViewport({ ratio: 1 });
  await startMeasurement(page, '角度');
  await expect(drawer).toBeHidden();
  await expect(bar).toContainText('角度');
});
