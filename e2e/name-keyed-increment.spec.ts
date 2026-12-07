import { expect, test, type Page } from '@playwright/test';

/**
 * 名称口径增量更新（ADR-098）与待删除节点接替（#94 + #138）离线 Playwright E2E。
 */

type AppModuleWindow = Window & {
  __appModuleUrl?: (path: string) => string;
  __nameDiffFlownTo?: number[] | null;
};

test.use({ video: 'off' });

test.afterEach(async ({ page }) => {
  await page.goto('about:blank').catch(() => {});
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

async function setupBaseOfflineRoutes(page: Page) {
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

  await page.routeWebSocket(/\/(?:api|gm|ws)\b/, (ws) => {
    ws.close();
  });

  await page.route(
    (url) =>
      url.pathname.startsWith('/api/')
      || url.pathname.startsWith('/gm/api/')
      || ((url.hostname === 'localhost' || url.hostname === '127.0.0.1') && url.port === '8022'),
    (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.includes('/api/v1/health')) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', tree_state: 'ready' }) });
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
    },
  );
}

async function installViewerStub(page: Page) {
  await page.evaluate(async () => {
    const win = window as AppModuleWindow;
    win.__nameDiffFlownTo = null;
    const modUrl = win.__appModuleUrl?.('/src/composables/useViewerContext.ts') ?? '/src/composables/useViewerContext.ts';
    const mod = await import(/* @vite-ignore */ modUrl) as {
      useViewerContext: () => { viewerRef: { value: unknown } };
    };
    mod.useViewerContext().viewerRef.value = {
      scene: {
        ensureRefnos: () => {},
        setObjectsVisible: () => {},
        setObjectsSelected: () => {},
        getAABB: () => [100, 200, 300, 500, 600, 700],
      },
      cameraFlight: {
        flyTo: (opts: { aabb?: number[] }) => {
          win.__nameDiffFlownTo = opts.aabb ?? null;
        },
      },
    };
  });
}

test('增量记录「按名称」：批次切换、提资读取清单、类别筛选、只看换号、提资基准与三维定位', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await setupBaseOfflineRoutes(page);

  await page.route('**/api/v1/tasks**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        tasks: [
          {
            task_id: 'task-db8000',
            kind: 'data_batch',
            state: 'succeeded',
            dbnum: 8000,
            start_sesno: 1170,
            end_sesno: 1171,
            finished_at: '2026-12-01T12:00:00Z',
            result: {
              kind: 'data_batch',
              batch: { status: 'applied', added_elements: 2, modified_elements: 1, deleted_elements: 0 },
              units: [],
            },
          },
        ],
      }),
    }),
  );

  const capturedUrls: URL[] = [];
  await page.route('**/api/v1/name-diff**', (route) => {
    const url = new URL(route.request().url());
    capturedUrls.push(url);
    const cat = url.searchParams.get('category');
    const cursor = url.searchParams.get('cursor');
    const isPublished = !url.searchParams.get('a') && !url.searchParams.get('from');

    const rows = cat === 'unchanged'
      ? [{
        name: '/EQ-PURE-META',
        noun: 'EQUI',
        category: 'unchanged',
        old_refno: '8000/10',
        new_refno: '8000/10',
        renumbered: false,
        never_published: false,
        unit: { refno: '8000/10', noun: 'EQUI', name: '/EQ-PURE-META' },
        changes: [],
        changes_truncated: false,
      }]
      : cursor === '100'
        ? [{
          name: '/PIPE-2',
          noun: 'PIPE',
          category: 'added',
          old_refno: null,
          new_refno: '8000/88',
          renumbered: false,
          never_published: isPublished,
          unit: null,
          unit_scope: 'no_unit',
          changes: [],
          changes_truncated: false,
        }]
        : [
          {
            name: '/BRAN-S',
            noun: 'BRAN',
            category: 'unchanged',
            old_refno: '8000/20',
            new_refno: '8000/40',
            renumbered: true,
            never_published: false,
            unit: { refno: '8000/40', noun: 'BRAN', name: '/BRAN-S' },
            changes: [],
            changes_truncated: false,
          },
          {
            name: '/BOX-A1',
            noun: 'BOX',
            category: 'modified',
            old_refno: '8000/30',
            new_refno: '8000/30',
            renumbered: false,
            never_published: isPublished,
            unit: { refno: '8000/10', noun: 'EQUI', name: '/EQ-A' },
            changes: [{ kind: 'attr', attr: 'DESC', text: 'DESC 由 "" 改为 "CHANGED"' }],
            changes_truncated: false,
          },
        ];

    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        dbnum: 8000,
        baseline: isPublished ? 'published' : 'sessions',
        a: isPublished ? null : 1170,
        target_sesno: 1171,
        rules: {
          auto_name_prefixes: ['/Copy-of-', '/Copy-({n})-of-'],
          pure_metadata: 'manifest',
          read_manifest: { repo: 'happyrust/rs-server', commit: '14368d5', path: 'schema/read_set.json' },
        },
        counts: { added: 1, deleted: 0, modified: 1, unchanged: 5, renumbered: 1, never_published: isPublished ? 1 : 0 },
        units: [{
          refno: '8000/40',
          noun: 'BRAN',
          name: '/BRAN-S',
          category: 'unchanged',
          old_refno: '8000/20',
          new_refno: '8000/40',
          renumbered: true,
          never_published: false,
          renamed_from: null,
          renamed_to: null,
          baseline_sesno: 1170,
          baseline_source: 'superseded_record',
          baseline_problem: null,
          superseded_refno: '8000/20',
          changes: [],
          row_counts: { added: 0, deleted: 0, modified: 0, unchanged: 1 },
        }],
        rows,
        duplicates: [{ name: '/DUP-N', noun: 'BRAN', side: 'target', refnos: ['8000/31', '8000/32'] }],
        same_name_elsewhere: [{ name: '/ELSE-N', noun: 'EQUI', dbnum: 8001, refno: '8001/5' }],
        skipped: { unnamed: 4, auto_named: 2, unnamed_units: 1 },
        truncated: !cat && cursor !== '100',
        next_cursor: !cat && cursor !== '100' ? '100' : null,
        elapsed_ms: 25,
        stats: {
          base_elements: 20,
          target_elements: 21,
          candidates: 3,
          compared: 2,
          index_diff_ms: 4,
          scan_ms: 10,
          compare_ms: 11,
          baseline_groups: isPublished ? 1 : 0,
          non_unit_version_records: 0,
        },
      }),
    });
  });

  await page.goto('/?output_project=AvevaMarineSample', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[title="三维校审导航"]').first()).toBeVisible({ timeout: 30_000 });

  await page.getByRole('tab', { name: '任务' }).or(page.getByText('任务', { exact: true })).first().click();
  await page.getByRole('button', { name: /增量记录/ }).first().click();

  await expect(page.getByTestId('increment-batch-name-diff').first()).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('increment-batch-name-diff').first().click();

  await expect(page.getByTestId('name-diff-view')).toBeVisible();
  await expect(page.getByTestId('name-diff-rules')).toContainText('提资读取清单');
  await expect(page.getByTestId('name-diff-row')).toHaveCount(2);

  // 展开属性变更明细
  await page.getByTestId('name-diff-row').nth(1).click();
  await expect(page.getByTestId('name-diff-row-detail')).toContainText('DESC 由 "" 改为 "CHANGED"');

  // 按类型（noun）筛选 + 展开底部诊断检查 [noun]
  await page.getByTestId('name-diff-noun-filter').selectOption('BOX');
  await expect(page.getByTestId('name-diff-row')).toHaveCount(1);
  await expect(page.getByTestId('name-diff-row').first()).toContainText('/BOX-A1');
  await page.getByTestId('name-diff-noun-filter').selectOption('');
  await expect(page.getByTestId('name-diff-row')).toHaveCount(2);

  await page.getByTestId('name-diff-extras').locator('button').click();
  await expect(page.getByTestId('name-diff-extras')).toContainText('/DUP-N [BRAN]');
  await expect(page.getByTestId('name-diff-extras')).toContainText('/ELSE-N [EQUI]');

  // 仅看换号
  await page.getByTestId('name-diff-renumbered-only').check();
  await expect(page.getByTestId('name-diff-row')).toHaveCount(1);
  await expect(page.getByTestId('name-diff-row').first()).toContainText('/BRAN-S');
  await page.getByTestId('name-diff-renumbered-only').uncheck();

  // 下一页 cursor 翻页
  await page.getByTestId('name-diff-next').click();
  await expect(page.getByTestId('name-diff-row').first()).toContainText('/PIPE-2');
  await page.getByTestId('name-diff-prev').click();
  await expect(page.getByTestId('name-diff-row')).toHaveCount(2);

  // 点「未修改」传 unchanged=all
  await page.getByTestId('name-diff-cat-unchanged').click();
  await expect(page.getByTestId('name-diff-row').first()).toContainText('/EQ-PURE-META');
  expect(capturedUrls.at(-1)?.searchParams.get('unchanged')).toBe('all');

  // 三维定位校验
  await installViewerStub(page);
  await page.getByTestId('name-diff-locate').first().click();
  await expect.poll(() => page.evaluate(() => (window as AppModuleWindow).__nameDiffFlownTo)).toEqual([100, 200, 300, 500, 600, 700]);

  // 手动只填库号走提资基准（published）
  await page.getByTestId('name-diff-input-db').fill('8000');
  await page.getByTestId('name-diff-input-a').fill('');
  await page.getByTestId('name-diff-input-b').fill('');
  await page.getByTestId('name-diff-submit').click();
  await expect(page.getByTestId('name-diff-baseline')).toContainText('目标应用水位会话 1171');
  expect(capturedUrls.at(-1)?.searchParams.has('a')).toBe(false);
  expect(capturedUrls.at(-1)?.searchParams.has('from')).toBe(false);

  expect(pageErrors).toEqual([]);
});

test('模型树「待删除」页签：显示已被接替计数与徽标，支持筛选与三维定位接替件', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await setupBaseOfflineRoutes(page);

  const treeRequests: URL[] = [];
  await page.route('**/api/v1/datacenter/deletes/tree**', (route) => {
    const url = new URL(route.request().url());
    treeRequests.push(url);
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
    const noun = (url.searchParams.get('noun') ?? '').trim().toUpperCase();
    const allItems = [
      { name: '/A-OLD', type: 'BRAN', refno: '24381/31', superseded: true },
      { name: '/B-OLD', type: 'EQUI', refno: '24381/32', superseded: false },
    ].filter((r) => (!q || r.name.toLowerCase().includes(q) || r.refno.includes(q)) && (!noun || r.type === noun));
    const sup = allItems.filter((r) => r.superseded).length;
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        total: allItems.length,
        unassigned: 0,
        superseded: sup,
        unassigned_superseded: 0,
        nouns: ['BRAN', 'EQUI'],
        sites: allItems.length === 0 ? [] : [{
          site_refno: '24381/2',
          site_name: '/1PTU-PIPE',
          site_deleted: false,
          count: allItems.length,
          superseded_count: sup,
          zones: [{
            zone_refno: '24381/5',
            zone_name: '/1PTU-PIPE-Z1',
            zone_deleted: false,
            count: allItems.length,
            superseded_count: sup,
          }],
        }],
      }),
    });
  });

  const pageRequests: URL[] = [];
  await page.route('**/api/v1/datacenter/deletes?*', (route) => {
    const url = new URL(route.request().url());
    pageRequests.push(url);
    const superseded = url.searchParams.get('superseded');
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
    const noun = (url.searchParams.get('noun') ?? '').trim().toUpperCase();
    const items = [
      {
        refno: '24381/31',
        name: '/A-OLD',
        type: 'BRAN',
        zone_refno: '24381/5',
        dbnum: 7997,
        sesno: 12,
        sesno_time: '2026-09-22T02:00:00+00:00',
        reason: 'deleted',
        published: true,
        published_status: 'Insert',
        superseded: true,
        superseded_by: '24381/931',
      },
      {
        refno: '24381/32',
        name: '/B-OLD',
        type: 'EQUI',
        zone_refno: '24381/5',
        dbnum: 7997,
        sesno: 13,
        sesno_time: '2026-09-22T02:05:00+00:00',
        reason: 'renamed',
        published: true,
        published_status: 'Insert',
        superseded: false,
        superseded_by: null,
      },
    ].filter((row) =>
      (superseded === null || String(row.superseded) === superseded)
      && (!q || row.name.toLowerCase().includes(q) || row.refno.includes(q))
      && (!noun || row.type === noun),
    );

    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items, total: items.length, start: 0, limit: 200, has_more: false }),
    });
  });

  await page.goto('/?output_project=AvevaMarineSample', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[title="三维校审导航"]').first()).toBeVisible({ timeout: 30_000 });

  await page.getByRole('button', { name: '待删除', exact: true }).click();
  await expect(page.getByTestId('pending-deletes-panel')).toBeVisible();
  await expect(page.getByTestId('pending-deletes-status')).toContainText('已被接替 1 条');

  // 展开 SITE 和 ZONE
  await page.getByTestId('pending-deletes-toggle').first().click();
  await page.getByTestId('pending-deletes-toggle').nth(1).click();

  await expect(page.getByTestId('pending-deletes-superseded')).toHaveCount(1);

  await installViewerStub(page);
  await page.getByTestId('pending-deletes-locate-replacement').first().click();
  await expect.poll(() => page.evaluate(() => (window as AppModuleWindow).__nameDiffFlownTo)).toEqual([100, 200, 300, 500, 600, 700]);

  await page.getByTestId('pending-deletes-filter-active').click();
  expect(pageRequests.at(-1)?.searchParams.get('superseded')).toBe('false');
  await expect(page.getByTestId('pending-deletes-superseded')).toHaveCount(0);

  await page.getByTestId('pending-deletes-filter-superseded').click();
  expect(pageRequests.at(-1)?.searchParams.get('superseded')).toBe('true');
  await expect(page.getByTestId('pending-deletes-superseded')).toHaveCount(1);

  // 切回全部，按类型与位号关键字整树搜索，并测零结果清空筛选
  await page.getByTestId('pending-deletes-filter-all').click();
  await page.getByTestId('pending-deletes-noun-filter').selectOption('EQUI');
  expect(treeRequests.at(-1)?.searchParams.get('noun')).toBe('EQUI');
  await expect(page.getByTestId('pending-deletes-status')).toContainText('共 1 条待删除');

  await page.getByTestId('pending-deletes-search').fill('NO-MATCH');
  await page.getByTestId('pending-deletes-search').press('Enter');
  await expect(page.getByTestId('pending-deletes-empty')).toBeVisible();
  await expect(page.getByTestId('pending-deletes-toolbar')).toBeVisible();
  await page.getByTestId('pending-deletes-clear-filters').click();
  await expect(page.getByTestId('pending-deletes-status')).toContainText('共 2 条待删除');

  expect(pageErrors).toEqual([]);
});
