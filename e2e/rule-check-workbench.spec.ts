import fs from 'node:fs/promises';

import { expect, test, type Page } from '@playwright/test';

/**
 * 三维规范校验工作台（#174 + #175）Playwright 端到端回归测试。
 *
 * 通过 Playwright `page.route` 拦截四套 `/api/v1/rule-check/*` 接口，
 * 无需真实后端即可在真实无头浏览器中验证完整交互链路：
 * - Ribbon「空间计算 → 规范校验」打开右侧 Dock 面板
 * - 四引擎目录自动加载、五专业与关键词/#工单号过滤
 * - BRAN refno 与交互有序选集参数规整透传、四引擎并发评测与徽标渲染
 * - 火灾分区红/黄三维着色覆盖层图例与还原
 * - UTF-8 BOM CSV 与 Schema v2 JSON 真实文件下载内容校验
 * - 单引擎 503 容错降级与 BRAN 必填校验错误提示
 */

const SPATIAL_CATALOG = [
  {
    id: 'LAY-189',
    issue: 189,
    discipline: '布置',
    title: '管道与墙体最小净距',
    requirement: '>=500mm',
    threshold_mm: 500,
    unit: 'mm',
  },
  {
    id: 'HYD-315',
    issue: 315,
    discipline: '水工',
    title: '水工管廊净距',
    requirement: '>=300mm',
    threshold_mm: 300,
    unit: 'mm',
  },
];

const BRAN_CATALOG = [
  {
    id: 'INST-225',
    issue: 225,
    discipline: '仪控',
    title: '流量计前后直管段提醒',
    requirement: '>=5D',
    unit: 'mm',
  },
];

const ROOM_CATALOG = [
  {
    id: 'ELEC-250',
    issue: 250,
    discipline: '电气',
    title: '配电室盘前操作通道宽度',
    requirement: '>=1500mm',
    unit: 'mm',
  },
];

const ATTR_CATALOG = [
  {
    id: 'ELEC-282',
    issue: 282,
    discipline: '电气',
    title: '电缆桥架火灾分区红黄高亮',
    requirement: '扩散性红 / 局部性黄',
    unit: '个',
  },
];

type AppModuleWindow = Window & {
  __appModuleUrl?: (path: string) => string;
  __ruleCheckPainted?: Record<string, string>;
  __ruleCheckFlownTo?: number[] | null;
};

test.use({ video: 'off' });

test.afterEach(async ({ page }) => {
  await page.goto('about:blank').catch(() => {});
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

async function openRuleCheckWorkbench(page: Page): Promise<string[]> {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.addInitScript(() => {
    (window as AppModuleWindow).__appModuleUrl = (path: string) => {
      const hit = performance.getEntriesByType('resource').map((entry) => entry.name).find((name) => {
        try {
          return new URL(name).pathname === path;
        } catch {
          return false;
        }
      });
      return hit ?? path;
    };
  });

  // 阻断工作台后台 WebSocket 连接与非规则校验 API 穿透到本机其它在线后端或挂死在离线代理上
  await page.routeWebSocket(/\/(?:api|gm|ws)\b/, (ws) => {
    ws.close();
  });
  // 仅匹配同源 /api/...、/gm/api/... 或直连 :8022，决不能匹配 Vite 源码路径 /src/api/*.ts！
  await page.route(
    (url) =>
      url.pathname.startsWith('/api/')
      || url.pathname.startsWith('/gm/api/')
      || ((url.hostname === 'localhost' || url.hostname === '127.0.0.1') && url.port === '8022'),
    (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.includes('/api/v1/rule-check/')) {
        return route.fallback();
      }
      if (pathname.includes('/api/v1/health')) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
      }
      if (pathname.includes('/api/v1/dbnums')) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ dbnums: [] }) });
      }
      if (pathname.includes('/api/review/')) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tasks: [] }) });
      }
      if (
        pathname.includes('/api/users')
      || pathname.includes('/tree/')
      || pathname.includes('/pbs/')
      || pathname.includes('/roots')
      || pathname.includes('/children')
      ) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) });
    });

  await page.goto('/?output_project=AvevaMarineSample', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[title="三维校审导航"]').first()).toBeVisible({ timeout: 30_000 });

  // 点击 Ribbon「空间计算」页签 →「规范校验」按钮打开右侧 Dock 面板
  await page.getByRole('tab', { name: '空间计算' }).or(page.getByText('空间计算', { exact: true })).first().click();
  await page.getByRole('button', { name: /规范校验/ }).first().click();

  await expect(page.getByTestId('rule-check-total-count')).toBeVisible({ timeout: 15_000 });
  if (!await page.getByTestId('rule-check-settings').isVisible()) {
    await page.getByTestId('rule-check-settings-summary').click();
  }
  return pageErrors;
}

async function mockAllRuleCheckCatalogs(page: Page, options?: { failBran?: boolean }): Promise<void> {
  await page.route('**/api/v1/rule-check/rules*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SPATIAL_CATALOG) }),
  );
  await page.route('**/api/v1/rule-check/bran/rules*', (route) => {
    if (options?.failBran) {
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'bran offline' }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(BRAN_CATALOG) });
  });
  await page.route('**/api/v1/rule-check/rooms/rules*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(ROOM_CATALOG) }),
  );
  await page.route('**/api/v1/rule-check/attrs/rules*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(ATTR_CATALOG) }),
  );
}

test('从 Ribbon 空间计算打开规范校验面板，自动拉取四套引擎目录并支持专业与关键词过滤', async ({ page }) => {
  await mockAllRuleCheckCatalogs(page);
  const pageErrors = await openRuleCheckWorkbench(page);

  await expect(page.getByTestId('rule-check-total-count')).toHaveText('5 条');
  await expect(page.getByText('LAY-189')).toBeVisible();
  await expect(page.getByText('ELEC-282')).toBeVisible();

  // 按专业过滤：电气应仅剩 ELEC-250 与 ELEC-282
  await page.getByTestId('rule-check-discipline-select').selectOption('电气');
  await expect(page.getByText('ELEC-250')).toBeVisible();
  await expect(page.getByText('ELEC-282')).toBeVisible();
  await expect(page.getByText('LAY-189')).toHaveCount(0);

  // 按工单号关键词过滤：#282 应仅剩 ELEC-282
  const searchInput = page.getByTestId('rule-check-catalog-search');
  await searchInput.fill('#282');
  await expect(page.getByText('ELEC-282')).toBeVisible();
  await expect(page.getByText('ELEC-250')).toHaveCount(0);

  expect(pageErrors).toEqual([]);
});
test('新版快速检查单列未测与待复核，正式校验恢复原批次并独立下载完整报告', async ({ page }) => {
  test.setTimeout(120_000);
  await mockAllRuleCheckCatalogs(page);
  const row = SPATIAL_CATALOG[0]!;
  const coverage = { unit: 'source', applicable: 2, checked: 1, unchecked: 1, pending: 1, not_applicable: 0, reasons: { mesh_unavailable: 1 } };
  const assessed = { ...row, coverage, effective_requirement: '≥ 600 mm', engine: 'spatial', verdict: 'partial',
    rule_id: row.id, violation_total: 0, retained_count: 0, truncated: false };
  const summary = { geometry_coverage_version: 1, verdict: 'partial', details_complete: true, total_findings: 0, pending_count: 1,
    rule_results: [assessed], rules_run: 1 };
  const meta = { summary, warnings: [], readiness_status: 'passed', rule_pack_revision: 8, rule_pack_checksum: 'pack8' };
  let quickCount = 0;
  await page.route('**/api/v1/rule-check/quick-run', (route) => {
    quickCount++;
    expect(route.request().postDataJSON()).toMatchObject({ engines: ['spatial'], rules: [row.id], precise: true });
    return route.fulfill({ json: { ...meta, spatial: {
      rules_run: 1, tree_state: 'Ready', elapsed_ms: 14, warnings: [], precise: true, precise_status: 'partial',
      results: [{
        ...assessed, source_items: 2, target_items: 2, violations: [],
        precise: { refinable: true, aabb_findings: 2, candidates: 2, exact: 0, unavailable: 2, cleared: 0, kept: 0 },
        pending_reviews: [{ source_refno: '1/2', target_refno: '1/3', measured_mm: 0, reason: 'mesh_unavailable' }],
      }],
    } } });
  });
  const formal = {
    ...meta, run_id: 'rc-e2e', project: 'AMS', namespace: 'N', mdb: 'M', rules: [row.id],
    engines: ['spatial'], status: 'completed', durable: true, precise: true,
    created_at: '2026-12-17T00:00:00Z', elapsed_ms: 123,
    summary: { ...summary, verdict: 'violated', total_findings: 61, pending_count: 0,
      rule_results: [{ ...assessed, coverage: { ...coverage, checked: 61, applicable: 61, pending: 0, unchecked: 0, reasons: {} },
        verdict: 'violated', violation_total: 61, retained_count: 61, severity_counts: { error: 51, warning: 10 } }] },
  };
  const pages: number[] = [];
  const findings = Array.from({ length: 61 }, (_, seq) => ({
    seq, kind: 'violation', engine: 'spatial', source_refno: `1/${seq}`, target_refno: '2/1', rule_id: row.id,
    run_id: 'rc-e2e', severity: seq % 6 === 1 ? 'warning' : 'error', measured_mm: 501, threshold_mm: 600,
    discipline: row.discipline, detail: `少于 600 mm · ${seq}`, issue: row.issue,
  }));
  let created = 0;
  await page.route('**/api/v1/rule-check/runs**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/report')) {
      expect([...url.searchParams.keys()].sort()).toEqual(['format', 'mdb', 'namespace', 'project']);
      return route.fulfill({ headers: { 'Content-Disposition': 'attachment; filename=report.json' }, json: { run: formal, findings } });
    }
    if (url.pathname.endsWith('/findings')) {
      const offset = Number(url.searchParams.get('offset'));
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        engine: 'spatial', rule_id: row.id, kind: 'violation', severity: 'error', limit: '50',
      });
      pages.push(offset);
      const selected = findings.filter(f => f.severity === 'error');
      return route.fulfill({ json: { total: selected.length, items: selected.slice(offset, offset + 50), offset, limit: 50, run_id: 'rc-e2e' } });
    }
    if (url.pathname.endsWith('/rc-e2e')) return route.fulfill({ json: formal });
    if (route.request().method() === 'POST') {
      created++;
      expect(route.request().postDataJSON()).toMatchObject({ engines: ['spatial'], rules: [row.id] });
      return route.fulfill({ status: 202, json: { ...formal, status: 'queued' } });
    }
    return route.fulfill({ json: { items: [formal], total: 1, offset: 0, limit: 20 } });
  });

  const pageErrors = await openRuleCheckWorkbench(page);
  await page.getByTestId('rule-check-catalog-row').filter({ hasText: row.id }).click();
  await page.getByTestId('rule-check-precise-input').check();
  await page.getByTestId('rule-check-run-btn').click();
  await expect(page.getByTestId('rule-check-pending')).toContainText('待复核 1 对');
  await expect(page.getByTestId('rule-check-all-passed')).toHaveCount(0);
  await page.getByTestId('rule-check-warnings-toggle').click();
  await expect(page.getByTestId('rule-check-precise-summary')).toContainText('已精算 0 对');
  await expect(page.getByTestId('rule-check-precise-summary')).toContainText('精算剔除 0');
  await expect(page.getByText('1/2 ↔ 1/3')).toHaveCount(0);
  await page.getByTestId('rule-check-pending').click();
  const category = page.getByTestId('rule-check-category-' + row.id);
  await category.click();
  await expect(page.getByTestId('rule-check-location')).toContainText('1/2 ↔ 1/3');
  await expect(page.getByTestId('rule-check-evidence')).toContainText('网格不可用');
  await page.getByTestId('rule-check-back').click();
  await page.getByTestId('rule-check-settings-summary').click();
  await page.getByTestId('rule-check-mode-formal').click();
  await page.getByTestId('rule-check-run-btn').click();
  await expect(category).toContainText('61');
  expect(pages).toEqual([]);
  await page.getByTestId('rule-check-warnings-toggle').click();
  await expect(page.getByTestId('rule-check-pack')).toContainText('v8');
  await page.getByTestId('rule-check-filter-toggle').click();
  await page.getByLabel('按严重度筛选').selectOption('violation');
  await page.getByTestId('rule-check-result-search').fill(row.id);
  await expect(category).toContainText('51');
  await category.click();
  const position = page.getByTestId('rule-check-position');
  await expect(page.getByTestId('rule-check-finding')).toHaveAttribute('data-violation-key', 'rc-e2e:0');
  expect(pages).toEqual([0]);
  await position.click();
  await page.getByLabel('问题序号').fill('50');
  await page.getByLabel('问题序号').press('Enter');
  await expect(position).toContainText('50 / 51');
  await expect.poll(() => pages.slice()).toEqual([0, 50]);
  await page.keyboard.press('ArrowDown');
  await expect(position).toContainText('51 / 51');
  await expect(page.getByTestId('rule-check-finding')).toHaveAttribute('data-violation-key', 'rc-e2e:60');
  await expect(page.getByTestId('rule-check-next')).toBeDisabled();
  await page.keyboard.press('ArrowUp');
  await expect(position).toContainText('50 / 51');
  await page.keyboard.press('Escape');
  await expect(category).toBeFocused();
  await expect(page.getByTestId('rule-check-result-search')).toHaveValue(row.id);
  await page.getByTestId('rule-check-export-toggle').click();
  const [summaryFile] = await Promise.all([page.waitForEvent('download'), page.getByTestId('rule-check-export-csv-btn').click()]);
  const summaryCsv = await fs.readFile((await summaryFile.path())!, 'utf8');
  expect(summaryCsv).toContain('规则标题,检出总数');
  expect(summaryCsv).toContain(row.id);
  expect(summaryCsv).toContain('summary_only');
  expect(summaryCsv).not.toContain('1/60');
  const [report] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByTestId('rule-check-report-json').click()]);
  expect(JSON.parse(await fs.readFile((await report.path())!, 'utf8')).findings).toHaveLength(61);
  await page.getByTestId('rule-check-history-tab').click();
  await page.getByTestId('rule-check-history-rc-e2e').click();
  await expect(category).toContainText('61');
  await expect(page.getByTestId('rule-check-finding')).toHaveCount(0);
  expect(pages).toEqual([0, 50]);
  expect(created).toBe(1);
  expect(quickCount).toBe(1);
  expect(pageErrors).toEqual([]);
});

test('四套引擎归类后按项查看位置、证据、红黄着色和当前视图快照', async ({ page }) => {
  await mockAllRuleCheckCatalogs(page);

  await page.route('**/api/v1/rule-check/quick-run', (route) => route.fulfill({ status: 404, body: '' }));
  const capturedUrls: Record<string, URL> = {};

  await page.route('**/api/v1/rule-check/run*', (route) => {
    capturedUrls.spatial = new URL(route.request().url());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        tree_state: 'ready',
        rules_run: 2,
        elapsed_ms: 14,
        warnings: [],
        results: [
          {
            id: 'LAY-189',
            issue: 189,
            discipline: '布置',
            title: '管道与墙体最小净距',
            requirement: '>=500mm',
            unit: 'mm',
            source_items: 4,
            target_items: 2,
            violation_total: 1,
            truncated: false,
            violations: [
              {
                source: { refno: '24381_10', noun: 'PIPE' },
                target: { refno: '24381_20', noun: 'WALL' },
                measured_mm: 240,
                threshold_mm: 500,
                margin_mm: -260,
                highlight_refnos: ['24381_10', '24381_20'],
              },
            ],
          },
        ],
      }),
    });
  });

  await page.route('**/api/v1/rule-check/bran/run*', (route) => {
    capturedUrls.bran = new URL(route.request().url());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        branch_refno: '24381_145018',
        flow_direction: 'forward',
        elem_count: 6,
        rules_run: 1,
        warnings: [],
        results: [
          {
            id: 'INST-225',
            issue: 225,
            discipline: '仪控',
            title: '流量计前后直管段提醒',
            requirement: '>=5D',
            unit: 'mm',
            checked_pairs: 1,
            violation_total: 1,
            truncated: false,
            warnings: [],
            violations: [
              {
                source: { refno: '24381_33', noun: 'INST', order: 2 },
                target: { refno: '24381_34', noun: 'ELBO', order: 3 },
                measured_mm: 180,
                threshold_mm: 300,
                margin_mm: -120,
                severity: 'reminder',
                highlight_refnos: ['24381_33', '24381_34'],
                detail: '直管段偏短，建议人工复核',
              },
            ],
          },
        ],
      }),
    });
  });

  await page.route('**/api/v1/rule-check/rooms/run*', (route) => {
    capturedUrls.rooms = new URL(route.request().url());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        tree_state: 'ready',
        room_count: 2,
        rules_run: 1,
        elapsed_ms: 8,
        warnings: [],
        results: [
          {
            id: 'ELEC-250',
            issue: 250,
            discipline: '电气',
            title: '配电室盘前操作通道宽度',
            requirement: '>=1500mm',
            unit: 'mm',
            rooms_checked: 2,
            violation_total: 1,
            truncated: false,
            violations: [
              {
                room_num: 'R101',
                source_refnos: ['24381_100'],
                target_refnos: ['24381_101'],
                measured_mm: 1150,
                threshold_mm: 1500,
                margin_mm: -350,
                has_column: true,
                highlight_refnos: ['24381_100', '24381_101'],
                detail: '配电室 R101 盘前局部有柱，通道净宽不足',
              },
            ],
          },
        ],
      }),
    });
  });

  await page.route('**/api/v1/rule-check/attrs/run*', (route) => {
    capturedUrls.attrs = new URL(route.request().url());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        tree_state: 'ready',
        rules_run: 1,
        elapsed_ms: 5,
        warnings: [],
        results: [
          {
            id: 'ELEC-282',
            issue: 282,
            discipline: '电气',
            title: '电缆桥架火灾分区红黄高亮',
            requirement: '扩散性红 / 局部性黄',
            checked_items: 2,
            violation_total: 2,
            truncated: false,
            violations: [
              {
                source_refno: '24381_500',
                source_noun: 'CTRAY',
                highlight_color: 'red',
                highlight_refnos: ['24381_500'],
                detail: '穿越扩散性火灾分区边界',
              },
              {
                source_refno: '24381_501',
                source_noun: 'CTRAY',
                highlight_color: 'yellow',
                highlight_refnos: ['24381_501'],
                detail: '处于局部性火灾保护区',
              },
            ],
          },
        ],
      }),
    });
  });

  const pageErrors = await openRuleCheckWorkbench(page);
  await expect(page.getByTestId('rule-check-total-count')).toHaveText('5 条');

  // 填写带斜杠的 BRAN refno 与交互有序选集，验证自动规整为下划线格式
  await page.getByTestId('rule-check-scope-toggle').click();
  await page.getByTestId('rule-check-bran-input').fill('24381/145018');
  await page.getByLabel('选集构件编号（可选）').fill('24381/10, 24381/20');

  await page.getByTestId('rule-check-run-btn').click();

  const rows = page.locator('[data-category]');
  await expect(rows).toHaveCount(4);

  // 验证四引擎均被调用且 refno 规范化正确
  expect(capturedUrls.spatial).toBeDefined();
  expect(capturedUrls.bran?.searchParams.get('refno')).toBe('24381_145018');
  expect(capturedUrls.rooms).toBeDefined();
  expect(capturedUrls.attrs?.searchParams.get('refno')).toBe('24381_10,24381_20');

  await expect(page.getByText('配电室 R101 盘前局部有柱，通道净宽不足')).toHaveCount(0);
  await expect(page.getByTestId('rule-check-detail')).toHaveCount(0);
  await expect(page.getByTestId('rule-check-category-INST-225')).toContainText('提醒');

  // 在浏览器侧注入轻量 DTX 视口桩，使离线无后端场景也能完整验通「定位高亮」「火灾着色」「还原」全链路
  await page.evaluate(async () => {
    const win = window as AppModuleWindow;
    win.__ruleCheckPainted = {};
    win.__ruleCheckFlownTo = null;
    const modUrl = win.__appModuleUrl?.('/src/composables/useViewerContext.ts') ?? '/src/composables/useViewerContext.ts';
    const mod = await import(/* @vite-ignore */ modUrl) as {
      useViewerContext: () => { viewerRef: { value: unknown } };
    };
    mod.useViewerContext().viewerRef.value = {
      __dtxLayer: {
        getAllObjectIds: () => ['o:24381_10:0', 'o:24381_20:0', 'o:24381_500:0', 'o:24381_501:0', 'o:24381_999:0'],
        setObjectColor: (objectId: string, color: { getHexString: () => string }) => {
          win.__ruleCheckPainted![objectId] = `#${color.getHexString()}`;
        },
        resetObjectColor: (objectId: string) => {
          delete win.__ruleCheckPainted![objectId];
        },
      },
      requestRender: () => {},
      scene: {
        objects: {},
        models: {},
        selectedObjectIds: [],
        xrayedObjectIds: [],
        visibleObjectIds: [],
        getLoadedRefnos: () => ['24381_10', '24381_20', '24381_500', '24381_501', '24381_999'],
        getSubtreeRefnos: (refnos: string[]) => refnos,
        ensureRefnos: () => {},
        setObjectsVisible: () => {},
        setObjectsSelected: () => {},
        setObjectsXRayed: () => {},
        setAutoFocusTransparencyEnabled: () => {},
        getAABB: () => [0, 0, 0, 10, 10, 10],
      },
      cameraFlight: {
        flyTo: (opts: { aabb?: number[] }) => {
          win.__ruleCheckFlownTo = opts.aabb ?? null;
        },
      },
    };
  });

  await page.getByTestId('rule-check-category-ELEC-250').click();
  await expect(page.getByTestId('rule-check-location')).toContainText('有柱');
  await expect(page.getByTestId('rule-check-evidence')).toContainText('配电室 R101 盘前局部有柱，通道净宽不足');
  await page.getByTestId('rule-check-back').click();
  await page.getByTestId('rule-check-category-ELEC-282').click();
  await expect(page.getByTestId('rule-check-evidence')).toContainText('扩散性火灾');
  await expect.poll(() => page.evaluate(() => (window as AppModuleWindow).__ruleCheckFlownTo)).toEqual([0, 0, 0, 10, 10, 10]);

  const colors = () => page.evaluate(() => (window as AppModuleWindow).__ruleCheckPainted);
  await expect.poll(colors).toEqual({ 'o:24381_500:0': '#ef4444' });
  await page.getByTestId('rule-check-next').click();
  await expect(page.getByTestId('rule-check-evidence')).toContainText('局部性火灾');
  await expect.poll(colors).toEqual({ 'o:24381_501:0': '#eab308' });
  await page.getByTestId('rule-check-back').click();
  await page.getByTestId('rule-check-export-toggle').click();
  const afterClear = await page.evaluate(() => (window as AppModuleWindow).__ruleCheckPainted);
  expect(afterClear).toEqual({});

  // 验证真实 CSV 文件下载（UTF-8 BOM + 中文列头 + 火灾红黄与有柱字段）
  const [csvDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('rule-check-export-csv-btn').click(),
  ]);
  expect(csvDownload.suggestedFilename()).toMatch(/^rule-check-view-\d{8}-\d{6}\.csv$/);
  const csvPath = await csvDownload.path();
  expect(csvPath).toBeTruthy();
  const csvText = await fs.readFile(csvPath!, 'utf8');
  expect(csvText.startsWith('\uFEFF')).toBe(true);
  expect(csvText).toContain('引擎,规则ID,工单号,专业');
  expect(csvText).toContain('红(扩散性火灾)');
  expect(csvText).toContain('黄(局部性火灾)');
  expect(csvText).toContain(',R101,是,');

  // 验证真实 JSON 文件下载（Schema v2 结构与汇总数）
  const [jsonDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('rule-check-export-json-btn').click(),
  ]);
  expect(jsonDownload.suggestedFilename()).toMatch(/^rule-check-view-\d{8}-\d{6}\.json$/);
  const jsonPath = await jsonDownload.path();
  expect(jsonPath).toBeTruthy();
  const report = JSON.parse(await fs.readFile(jsonPath!, 'utf8')) as {
    schemaVersion: number;
    summary: { firezones: number; reminders: number; totalReported: number };
    violations: unknown[];
  };
  expect(report.schemaVersion).toBe(2);
  expect(report).toMatchObject({ snapshot: { mode: 'quick', status: 'degraded', totalCount: 5, retainedCount: 5, exportedCount: 5 } });
  await expect(page.getByTestId('rule-check-legacy')).toContainText('历史覆盖未知');
  expect(report.summary.firezones).toBe(2);
  expect(report.summary.reminders).toBe(1);
  expect(report.summary.totalReported).toBe(5);
  expect(report.violations).toHaveLength(5);

  // 结果分级快筛（火灾分区 → 2/5）+ 按规则分组折叠与组级定位
  await page.getByTestId('rule-check-result-search').fill('ELEC-282');
  await expect(rows).toHaveCount(1);
  const [view] = await Promise.all([page.waitForEvent('download'), page.getByTestId('rule-check-export-json-btn').click()]);
  const filtered = JSON.parse(await fs.readFile((await view.path())!, 'utf8'));
  expect(filtered.snapshot).toMatchObject({ filters: { keyword: 'ELEC-282' }, totalCount: 5, retainedCount: 5, exportedCount: 2 });
  expect(filtered.violations).toHaveLength(2);
  expect(filtered.results).toHaveLength(1);

  expect(pageErrors).toEqual([]);
});

test('单引擎目录 503 时容错降级加载其余三引擎，阻止运行目录缺失的引擎', async ({ page }) => {
  await mockAllRuleCheckCatalogs(page, { failBran: true });
  const pageErrors = await openRuleCheckWorkbench(page);

  await expect(page.getByTestId('rule-check-total-count')).toHaveText('4 条');
  const notice = page.getByTestId('rule-check-catalog-warnings');
  await expect(notice).toHaveText('管道拓扑规则加载失败');
  await expect(notice).not.toContainText(/BRAN|offline|HTTP/);

  await page.getByTestId('rule-check-engine-select').selectOption('bran');
  await page.getByTestId('rule-check-run-btn').click();
  await expect(page.getByTestId('rule-check-run-error')).toContainText('目录不可用');

  expect(pageErrors).toEqual([]);
});

test('局部火灾分区按完整房间检查，缺面板时显示未查并保留旧批次追溯', async ({ page }) => {
  test.setTimeout(120_000);
  await mockAllRuleCheckCatalogs(page);
  const rule = { ...ATTR_CATALOG[0]!, id: 'elec-042', title: '扩散性火灾分区', issue: 282 };
  await page.route('**/api/v1/rule-check/attrs/rules*', route => route.fulfill({ json: [rule] }));
  const coverage = { unit: 'room', selected_items: 1, checked: 1, unchecked: 1, applicable: 2,
    pending: 0, not_applicable: 0, unchecked_rooms: ['R-B'], reasons: { missing_room_panels: 1 } };
  const row = { ...rule, rule_id: rule.id, engine: 'attrs', checked_items: 1, violation_total: 0,
    coverage, verdict: 'partial', truncated: false, violations: [] };
  const summary = { rules_run: 1, total_findings: 0, details_complete: true, geometry_coverage_version: 1,
    rule_results: [row], verdict: 'partial' };
  await page.route('**/api/v1/rule-check/quick-run', route => {
    expect(route.request().postDataJSON()).toMatchObject({ engines: ['attrs'], attr_refnos: ['12_34'] });
    return route.fulfill({ json: { summary, readiness_status: 'passed', warnings: [],
      attrs: { results: [row], tree_state: 'Ready', rules_run: 1, elapsed_ms: 5, warnings: [] } } });
  });
  const old = { project: 'AMS', mdb: 'M', namespace: 'N', run_id: 'old-04', durable: true, engines: ['attrs'],
    status: 'completed', elapsed_ms: 4, created_at: '2026-12-17T00:00:00Z',
    summary: { ...summary, geometry_coverage_version: undefined, verdict: 'passed', rule_results: [
      { ...row, verdict: 'passed', coverage: { ...coverage, unchecked: 0, applicable: 1, unchecked_rooms: [], reasons: {} } },
    ] } };
  await page.route('**/api/v1/rule-check/runs**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/findings')) return route.fulfill({ json: { run_id: old.run_id, items: [], total: 0, limit: 200, offset: 0 } });
    if (path.endsWith('/old-04')) return route.fulfill({ json: old });
    return route.fulfill({ json: { items: [old], total: 1, limit: 20, offset: 0 } });
  });
  const errors = await openRuleCheckWorkbench(page);
  await page.getByTestId('rule-check-engine-select').selectOption('attrs');
  await page.getByLabel('选集构件编号（可选）').fill('12/34');
  await page.getByTestId('rule-check-run-btn').click();
  await page.getByTestId('rule-check-incomplete-summary').click();
  await page.getByTestId('rule-check-category-' + rule.id).click();
  const info = page.getByTestId('rule-check-coverage');
  for (const part of ['选中桥架 1 件', '实查 1 间', '未查房间 R-B', '房间面板缺失']) await expect(info).toContainText(part);
  await expect(page.getByTestId('rule-check-all-passed')).toHaveCount(0);
  await page.getByTestId('rule-check-history-tab').click();
  const history = page.getByTestId('rule-check-history-old-04');
  await expect(history).toContainText('历史覆盖未知');
  await history.click();
  await expect(page.getByTestId('rule-check-legacy')).toContainText('需重新校验');
  await page.getByTestId('rule-check-export-toggle').click();
  await expect(page.getByTestId('rule-check-report-json')).toBeVisible();
  await expect(page.getByTestId('rule-check-all-passed')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('规则目录可恢复空搜索，键盘进入分类、查看测量差值并返回原焦点', async ({ page }) => {
  await mockAllRuleCheckCatalogs(page);
  const rule = SPATIAL_CATALOG[0]!;
  await page.route('**/api/v1/rule-check/quick-run', route => route.fulfill({ json: {
    summary: { verdict: 'violated', details_complete: true, total_findings: 1, rules_run: 1 },
    readiness_status: 'passed', warnings: [],
    spatial: {
      tree_state: 'ready', warnings: [], rules_run: 1, elapsed_ms: 12,
      results: [{
        ...rule, source_items: 1, target_items: 1, checked_pairs: 1, violation_total: 1, truncated: false,
        coverage: { unit: 'source', applicable: 1, checked: 1, unchecked: 0, pending: 0, not_applicable: 0, reasons: {} },
        verdict: 'violated',
        violations: [{
          source: { refno: '8000_10566', noun: 'PIPE' }, target: { refno: '8000_10573', noun: 'WALL' },
          highlight_refnos: ['8000_10566', '8000_10573'], measured_mm: 423.5, threshold_mm: 500, margin_mm: -76.5,
        }],
      }],
    },
  } }));
  const errors = await openRuleCheckWorkbench(page);
  const panel = page.locator('[data-panel="ruleCheck"]');
  await expect(page.getByTestId('rule-check-selection-hint')).toContainText('跳过 1 条管道规则');
  await page.getByTestId('rule-check-catalog-search').fill('zzzz-no-rule');
  await panel.getByRole('button', { name: '清除目录筛选' }).click();
  await expect(page.getByTestId('rule-check-catalog-row')).toHaveCount(5);
  await page.getByTestId('rule-check-catalog-row').filter({ hasText: rule.id }).press('Space');
  await page.getByTestId('rule-check-run-btn').click();
  const category = page.getByTestId('rule-check-category-' + rule.id);
  const detail = page.getByTestId('rule-check-detail');
  await expect(category).toBeVisible();
  await expect(detail).toHaveCount(0);
  await expect(category).not.toContainText('差 76.5 mm');
  await category.press('Enter');
  await expect(detail).toContainText('管道与墙体最小净距');
  await expect(detail).toContainText('差 76.5 mm');
  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();
  await expect(category).toBeFocused();
  await category.press('Space');
  await expect(detail).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByTestId('rule-check-result-search').fill('not-a-hit');
  await panel.getByRole('button', { name: '清除结果筛选' }).click();
  await expect(page.getByTestId('rule-check-result-search')).toHaveValue('');
  await expect(category).toBeVisible();
  expect(errors).toEqual([]);
});
