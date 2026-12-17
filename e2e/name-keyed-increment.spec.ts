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
        duplicates: [],
        same_name_elsewhere: [],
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

  await page.route('**/api/v1/datacenter/deletes/tree**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        total: 2,
        unassigned: 0,
        superseded: 1,
        unassigned_superseded: 0,
        sites: [{
          site_refno: '24381/2',
          site_name: '/1PTU-PIPE',
          site_deleted: false,
          count: 2,
          superseded_count: 1,
          zones: [{
            zone_refno: '24381/5',
            zone_name: '/1PTU-PIPE-Z1',
            zone_deleted: false,
            count: 2,
            superseded_count: 1,
          }],
        }],
      }),
    }),
  );

  const pageRequests: URL[] = [];
  await page.route('**/api/v1/datacenter/deletes?*', (route) => {
    const url = new URL(route.request().url());
    pageRequests.push(url);
    const superseded = url.searchParams.get('superseded');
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
    ].filter((row) => superseded === null || String(row.superseded) === superseded);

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

  await expect(page.getByTestId('pending-deletes-status')).toContainText('1 个站点');
  // 展开 SITE 和 ZONE
  await page.getByTestId('pending-deletes-toggle').first().click();
  await page.getByTestId('pending-deletes-toggle').nth(1).click();

  await expect(page.getByTestId('pending-deletes-superseded')).toHaveCount(1);

  const unit = page.getByTestId('pending-deletes-row').filter({ hasText: '/A-OLD' });
  await expect(unit).toContainText('管道分支');
  await expect(unit).toHaveAttribute('title', /构件编号 24381\/31/);
  await installViewerStub(page);
  await page.getByTestId('pending-deletes-locate-replacement').first().click();
  await expect.poll(() => page.evaluate(() => (window as AppModuleWindow).__nameDiffFlownTo)).toEqual([100, 200, 300, 500, 600, 700]);

  await page.getByTestId('pending-deletes-filter-active').click();
  await expect.poll(() => pageRequests.at(-1)?.searchParams.get('superseded')).toBe('false');
  await expect(page.getByTestId('pending-deletes-superseded')).toHaveCount(0);

  await page.getByTestId('pending-deletes-filter-superseded').click();
  await expect.poll(() => pageRequests.at(-1)?.searchParams.get('superseded')).toBe('true');
  await expect(page.getByTestId('pending-deletes-superseded')).toHaveCount(1);

  expect(pageErrors).toEqual([]);
});

test('增量筛选按保存时间、SITE、名称和交付单元查看，翻页固定会话', async ({ page }) => {
  await page.setViewportSize({ width: 1540, height: 1000 });
  await setupBaseOfflineRoutes(page);
  const queries: URLSearchParams[] = [];
  const batch = { dbnum: 8000, start_sesno: 8, end_sesno: 12, status: 'applied' };
  const applied = { kind: 'data_batch', state: 'partial', ...batch, result: { batch } };
  await page.route('**/api/v1/tasks**', route => route.fulfill({ json: { tasks: [
    { ...applied, task_id: 'partial' },
    { ...applied, task_id: 'init', state: 'succeeded', start_sesno: 1 },
    { ...applied, task_id: 'model', state: 'succeeded', detail: { intent: 'model_only' } },
    { ...applied, task_id: 'skip', state: 'succeeded', result: { batch: { ...batch, status: 'skipped' } } },
  ] } }));
  await page.route('**/api/v1/dbnums**', route => route.fulfill({ json: { dbnums: [
    { dbnum: 8001, db_type: 'DESI' }, { dbnum: 8000, db_type: 'DESI' },
    { dbnum: 123, db_type: 'CATA' }, { dbnum: 456, db_type: 'DESI', not_in_project: true },
  ] } }));
  await page.route('**/api/v1/increment-view**', async (route) => {
    const q = new URL(route.request().url()).searchParams;
    queries.push(q);
    const byName = q.get('by_name') === 'true';
    const byUnit = q.get('by_unit') === 'true';
    const next = q.get('cursor') === '100';
    const item = {
      name: byUnit ? '/EQ-A' : '/BOX-A', noun: byUnit ? 'EQUI' : 'BOX', category: 'modified',
      old_refno: '8000/10', new_refno: '8000/10', reasons: ['尺寸变化'],
    };
    return route.fulfill({ json: {
      dbnum: 8000, a: 7, b: 12, by_name: byName, by_unit: byUnit,
      sites: [
        { refno: '8000/1', name: '/SITE-A' },
        { refno: '8000/2', name: '/SITE-A', paired_refno: '8000/1' },
        { refno: '8000/3', name: '/NEW', previous_name: '/OLD' },
      ], first_save: '2026-12-02T03:00:00Z', last_save: '2026-12-02T03:30:00Z',
      total: byName ? 1 : 101, added: 0, deleted: 0, modified: byName ? 1 : 101,
      hidden_renumbered: byName ? 2 : 0, unassigned: 0, warnings: [],
      ...(q.get('ignore_coordinate_roundoff') === 'true' ? { hidden_coordinate_roundoff: 1 } : {}),
      items: byName ? [item] : next ? [{ ...item, name: '/LAST' }] : Array.from({ length: 100 }, (_, i) => ({ ...item, name: item.name + i })),
      next_cursor: next || byName ? null : 100,
    } });
  });
  await page.goto('/?output_project=AvevaMarineSample', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[title="三维校审导航"]').first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole('tab', { name: '任务' }).or(page.getByText('任务', { exact: true })).first().click();
  await page.getByRole('button', { name: /增量记录/ }).first().click();
  await page.getByTestId('increment-mode-filter').click();
  const view = page.getByRole('region', { name: '增量筛选' });
  await expect(view.locator('#iv-dbs option')).toHaveCount(2);
  await expect(view.locator('#iv-dbs option').first()).toHaveAttribute('value', '8000');
  await expect(view.locator('#iv-dbs option').last()).toHaveAttribute('value', '8001');
  await view.getByLabel('DB 号').fill('8000');
  await view.getByLabel('SITE 节点').fill('/SITE-A');
  const nameFilter = view.getByLabel('按名称');
  await expect(view.getByLabel('保存窗口').locator('option')).toHaveCount(2);
  await nameFilter.check();
  await expect(view.locator('tbody tr')).toHaveCount(1);
  await expect(view.locator('tbody')).toContainText('/EQ-A');
  await expect(view.getByLabel('按最小交付单元查看')).toBeDisabled();
  expect(queries).toHaveLength(1);
  expect(Object.fromEntries(queries[0])).toMatchObject({
    dbnum: '8000', site: '/SITE-A', by_name: 'true', by_unit: 'true', from: '8', b: '12',
  });
  await nameFilter.uncheck();
  await expect(view).toContainText('101 个构件');
  expect(queries).toHaveLength(2);
  expect(Object.fromEntries(queries[1])).toMatchObject({ a: '7', b: '12', by_name: 'false', by_unit: 'false' });
  await view.getByRole('button', { name: /修改筛选/ }).click();
  queries.length = 0;
  await view.getByLabel('开始时间').fill('2026-12-03T00:00');
  await view.getByLabel('结束时间').fill('2026-12-01T00:00');
  await view.getByRole('button', { name: '查询' }).click();
  await expect(view.getByRole('alert')).toContainText('开始时间必须早于结束时间');
  expect(queries).toHaveLength(0);
  await view.getByLabel('开始时间').fill('2026-12-01T00:00');
  await view.getByLabel('结束时间').fill('2026-12-03T00:00');
  await view.getByRole('button', { name: '查询' }).click();
  await expect(view.locator('tbody tr')).toHaveCount(100);
  await expect(view.locator('.iv-summary .iv-pager')).toBeVisible();
  await expect(view.locator('tbody tr').first()).toBeInViewport();
  await expect(view.locator('#iv-sites option')).toHaveCount(4);
  await expect(view.locator('#iv-sites option[value="/SITE-A"]')).toHaveText('同名两端 8000/1 → 8000/2');
  await expect(view.locator('#iv-sites option[value="8000/3"]')).toHaveText('/OLD → /NEW');
  expect(queries[0].get('site')).toBe('/SITE-A');
  expect(queries[0].get('since')).toBe(await page.evaluate(() => new Date('2026-12-01T00:00').toISOString()));
  expect(queries[0].get('until')).toBe(await page.evaluate(() => new Date('2026-12-03T00:00').toISOString()));
  await view.getByRole('button', { name: '下一页' }).click();
  await expect(view.locator('tbody')).toContainText('/LAST');
  expect(queries[1].get('cursor')).toBe('100');
  expect(queries[1].get('a')).toBe('7');
  expect(queries[1].get('b')).toBe('12');
  expect(queries[1].has('since')).toBe(false);
  await view.getByLabel('按名称').check();
  await expect(view.locator('tbody tr')).toHaveCount(1);
  await expect(view.locator('tbody')).not.toContainText('/BOX-A');
  await expect(view).toContainText('已隐藏纯换号 2 条');
  const unit = view.getByLabel('按最小交付单元查看');
  await expect(unit).toBeChecked();
  await expect(unit).toBeDisabled();
  await expect(view.locator('tbody')).toContainText('/EQ-A');
  await expect(view).toContainText('1 个交付单元');
  await installViewerStub(page);
  await view.getByTitle('在三维视图中定位').click();
  await expect.poll(() => page.evaluate(() => (window as AppModuleWindow).__nameDiffFlownTo)).toEqual([100, 200, 300, 500, 600, 700]);
  await view.getByLabel('按名称').uncheck();
  await expect(unit).toBeEnabled();
  await expect(unit).not.toBeChecked();
  await expect(view).toContainText('101 个构件');
  await unit.check();
  await expect(view).toContainText('101 个交付单元');
  await view.getByLabel('按名称').check();
  await expect(view).toContainText('1 个交付单元');
  await view.getByLabel('按名称').uncheck();
  await expect(unit).toBeChecked();
  await expect(view).toContainText('101 个交付单元');
  await expect(view).not.toContainText('已隐藏纯换号');
  await view.getByLabel('按最小交付单元查看').uncheck();
  await expect(view).toContainText('101 个构件');
  expect(queries.slice(2).map(q => [q.get('by_name'), q.get('by_unit'), q.get('cursor')])).toEqual([
    ['true', 'true', '0'], ['false', 'false', '0'], ['false', 'true', '0'],
    ['true', 'true', '0'], ['false', 'true', '0'], ['false', 'false', '0'],
  ]);
  await page.route('**/api/v1/increment-view**', async route => {
    await route.fulfill({ json: { dbnum: 8000, a: 7, b: 13, by_name: true, by_unit: true, items: [], sites: [], warnings: [] } });
  }, { times: 1 });
  await view.getByLabel('按名称').check();
  await expect(view.getByRole('alert')).toContainText('筛选条件不一致');
  await expect(view.locator('tbody')).toHaveCount(0);
  await view.getByLabel('保存窗口').selectOption({ label: '最近一次保存' });
  await expect(view).toContainText('1 个交付单元');
  await expect(view.getByLabel('开始时间')).toHaveValue('');
  await expect(view.getByLabel('结束时间')).toHaveValue('');
  expect(queries.at(-1)?.has('since')).toBe(false);
  expect(queries.at(-1)?.has('until')).toBe(false);
  expect(queries.at(-1)?.has('a')).toBe(false);
  const roundoff = view.getByLabel('忽略坐标尾差');
  await expect(roundoff).not.toBeChecked();
  await roundoff.check();
  await expect(view).toContainText('已隐藏坐标尾差 1 条');
  await expect(view).toContainText('已隐藏纯换号 2 条');
  expect(Object.fromEntries(queries.at(-1)!)).toMatchObject({
    a: '7', b: '12', ignore_coordinate_roundoff: 'true', by_unit: 'true', cursor: '0',
  });
  await roundoff.uncheck();
  await expect(view).toContainText('1 个交付单元');
  await expect(view).not.toContainText('已隐藏坐标尾差');
  expect(queries.at(-1)?.has('ignore_coordinate_roundoff')).toBe(false);
  const edit = view.getByRole('button', { name: /修改筛选/ });
  await expect(edit).toBeVisible();
  await edit.click();
  await expect(view.getByLabel('SITE 节点')).toHaveValue('/SITE-A');
  const windowChoice = view.getByLabel('保存窗口');
  await expect(windowChoice.locator('option')).toHaveText(['最近一次保存', '跟随最近已入库批次', '批次 8 – 12 · 数据已入库，任务部分完成']);
  await windowChoice.selectOption({ label: '批次 8 – 12 · 数据已入库，任务部分完成' });
  await expect(view).toContainText('1 个交付单元');
  expect(queries.at(-1)?.get('from')).toBe('8');
  expect(queries.at(-1)?.get('b')).toBe('12');
  expect(queries.at(-1)?.has('a')).toBe(false);
  await edit.click();
  await view.getByLabel('DB 号').fill('8001');
  await expect(view.getByLabel('SITE 节点')).toHaveValue('');
  await expect(view.locator('tbody')).toHaveCount(0);
  await view.getByLabel('DB 号').fill('8000');
  await view.getByLabel('SITE 节点').fill('/SITE-A');
  await view.getByRole('button', { name: '查询' }).click();
  await expect(view.locator('tbody')).toContainText('/EQ-A');
  await page.evaluate(async () => {
    const path = '/src/model-source/genModelV1/serviceLifecycle.ts';
    const lifecycle = await import(/* @vite-ignore */ (window as AppModuleWindow).__appModuleUrl?.(path) ?? path);
    lifecycle.observeGenModelV1Health({ status: 'ok', started_at: 'first' }, 'sample');
    lifecycle.observeGenModelV1Health({ status: 'ok', started_at: 'second' }, 'sample');
  });
  await expect(view.getByRole('alert')).toContainText('模型服务已切换或重启');
  await expect(view.getByLabel('DB 号')).toHaveValue('');
  await expect(view.getByLabel('SITE 节点')).toHaveValue('');
  await expect(view.locator('tbody')).toHaveCount(0);
  await view.getByLabel('DB 号').fill('8000');
  await expect(unit).toBeDisabled();
  await view.getByRole('button', { name: '查询' }).click();
  await expect(view.locator('tbody')).toContainText('/EQ-A');
  expect(queries.at(-1)?.has('a')).toBe(false);
  expect(queries.at(-1)?.get('from')).toBe('8');
  expect(queries.at(-1)?.get('b')).toBe('12');
  expect(queries.at(-1)?.has('site')).toBe(false);

  await edit.click();
  await page.route('**/api/v1/increment-view**', route => route.fulfill({ json: {
    dbnum: 8000, a: null, b: null, by_name: true, by_unit: true,
    sites: [], items: [], total: 0, added: 0, deleted: 0, modified: 0,
    warnings: ['首次保存没有前一会话，仅作为比较基准'],
  } }), { times: 1 });
  await view.getByLabel('结束时间').fill('2000-01-01T00:00');
  await view.getByRole('button', { name: '查询' }).click();
  await expect(view.getByText('所选范围没有可比较的保存记录')).toBeVisible();
  await expect(view.getByText(/首次保存没有前一会话/)).toBeVisible();
  await expect(view.getByLabel('结束时间')).toBeVisible();
});
