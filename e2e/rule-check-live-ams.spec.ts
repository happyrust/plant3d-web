import fs from 'node:fs/promises';
import path from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import {
  normalizeSpatialResponse,
  type AttrRuleCheckResponse,
  type BranRunAllResponse,
  type RoomRuleCheckResponse,
  type SpatialRuleCheckResponse,
} from '../src/api/ruleCheckApi';

import type { RuleCheckExportPayload } from '../src/utils/ruleCheckExport';

/**
 * 三维规范校验工作台真机联调端到端验收（happyrust/plant3d-web#207 + happyrust/gen-model#410）。
 *
 * 默认离线 CI 下自动跳过；设置环境变量 `RULE_CHECK_LIVE_URL=http://127.0.0.1:8032`
 * 时，Playwright 通过前端原生 `?gm_backend=` 参数驱动真实 Chrome 直连在线 `aios-database`
 * （AvevaMarineSample），逐条验证 #207 的四项验收口径并留存真机截图。
 *
 * 注意：运行时请指定独立 `PLAYWRIGHT_PORT`（如 `3117`）与 `VITE_BACKEND_URL=http://127.0.0.1:8032`，
 * 避免 `reuseExistingServer` 复用到本机其它工作树残留的旧版 Vite 实例。
 */

const LIVE_URL = process.env.RULE_CHECK_LIVE_URL?.replace(/\/+$/, '') ?? '';
const SCREENSHOT_DIR = process.env.RULE_CHECK_SCREENSHOT_DIR ?? '';
const AMS_HVAC_SITE_SCOPE = '24381/46775';

test.use({
  video: 'off',
  viewport: { width: 1480, height: 940 },
});

test.afterEach(async ({ page }) => {
  await page.goto('about:blank').catch(() => {});
});

async function saveScreenshotIfConfigured(page: Page, filename: string): Promise<void> {
  if (!SCREENSHOT_DIR) return;
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({
    path: path.join(SCREENSHOT_DIR, filename),
    fullPage: false,
  });
}

async function ensureSettingsOpen(page: Page): Promise<void> {
  const settings = page.getByTestId('rule-check-settings');
  if (await settings.isVisible()) return;
  await page.getByTestId('rule-check-settings-summary').click();
  await expect(settings).toBeVisible();
}

async function openLiveRuleCheckWorkbench(page: Page): Promise<string[]> {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  const targetUrl = `/?output_project=AvevaMarineSample&gm_backend=${encodeURIComponent(LIVE_URL)}`;
  await page.goto(targetUrl, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[title="三维校审导航"]').first()).toBeVisible({ timeout: 30_000 });

  await page.getByRole('tab', { name: '空间计算' }).or(page.getByText('空间计算', { exact: true })).first().click();
  await page.getByRole('button', { name: /规范校验/ }).first().click();

  await expect(page.getByTestId('rule-check-total-count')).toHaveText('143 条', { timeout: 25_000 });
  await ensureSettingsOpen(page);
  return pageErrors;
}

test.describe('AvevaMarineSample 真机联调端到端验收 (#207)', () => {
  test.skip(!LIVE_URL, '未设置 RULE_CHECK_LIVE_URL，跳过真机联调 E2E');

  test('加载真机 143 条规则与 #419 关系徽标，并不勾精确复核验证默认空间净距行为', async ({ page }) => {
    test.setTimeout(180_000);
    const pageErrors = await openLiveRuleCheckWorkbench(page);

    // 验证四引擎真实目录计数（82 + 19 + 21 + 21 = 143）及 #419 等价/相近关系徽标
    const settings = page.getByTestId('rule-check-settings');
    await expect(settings).toContainText('82');
    await expect(settings).toContainText('19');
    await expect(settings).toContainText('21');

    const relationBadges = page.getByTestId('rule-check-catalog-relation');
    await expect(relationBadges.first()).toBeVisible();
    const relationTexts = await relationBadges.allTextContents();
    expect(relationTexts.some((t) => t.includes('≡ layout-023'))).toBe(true);
    expect(relationTexts.some((t) => t.includes('≈ hyd-001-2'))).toBe(true);

    // 切到「空间净距」引擎，填入 AMS 真实 SITE /1CAM-HVACHB（24381/46775），保持「精确复核」默认关闭
    await settings.getByTestId('rule-check-engine-select').selectOption('spatial');
    await expect(page.getByTestId('rule-check-precise-input')).not.toBeChecked();
    await page.getByTestId('rule-check-site-zone-scope-input').fill(AMS_HVAC_SITE_SCOPE);

    const spatialRespPromise = page.waitForResponse(
      (res) => res.url().includes('/api/v1/rule-check/quick-run') && res.status() === 200,
      { timeout: 120_000 },
    );
    await page.getByTestId('rule-check-run-btn').click();
    const spatialResp = await spatialRespPromise;
    const liveRun = (await spatialResp.json()).spatial as SpatialRuleCheckResponse;

    await expect(page.getByTestId('rule-check-overview')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('rule-check-progress')).toHaveCount(0, { timeout: 30_000 });

    // 默认未开精确复核：不显示精确复核汇总行，也不渲染「精算 / 估算」口径徽标
    expect(liveRun.precise ?? false).toBe(false);
    await expect(page.getByTestId('rule-check-precise-summary')).toHaveCount(0);
    await expect(page.getByTestId('rule-check-accuracy-badge')).toHaveCount(0);
    await expect(page.locator('[data-category]').first()).toBeVisible();
    await expect(page.getByTestId('rule-check-location')).toHaveCount(0);

    await saveScreenshotIfConfigured(page, '01-live-ams-default-spatial.png');
    expect(pageErrors).toEqual([]);
  });

  test('精确复核对齐汇总、分类诊断与单项精算证据', async ({ page }) => {
    test.setTimeout(180_000);
    const pageErrors = await openLiveRuleCheckWorkbench(page);

    const settings = page.getByTestId('rule-check-settings');
    await settings.getByTestId('rule-check-engine-select').selectOption('spatial');
    await page.getByTestId('rule-check-site-zone-scope-input').fill(AMS_HVAC_SITE_SCOPE);
    await page.getByTestId('rule-check-precise-toggle').click();
    await expect(page.getByTestId('rule-check-precise-input')).toBeChecked();

    const spatialRespPromise = page.waitForResponse(
      (res) => res.url().includes('/api/v1/rule-check/quick-run') && res.status() === 200,
      { timeout: 140_000 },
    );
    await page.getByTestId('rule-check-run-btn').click();
    const spatialResp = await spatialRespPromise;
    const liveRun = (await spatialResp.json()).spatial as SpatialRuleCheckResponse;
    const normalized = normalizeSpatialResponse(liveRun, { precise: true, scope: [AMS_HVAC_SITE_SCOPE] });

    await page.getByTestId('rule-check-warnings-toggle').click();
    await expect(page.getByTestId('rule-check-precise-summary')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('rule-check-progress')).toHaveCount(0, { timeout: 30_000 });

    expect(liveRun.precise).toBe(true);
    const refinable = normalized.results.filter((r) => r.precise?.refinable);
    expect(refinable.length).toBeGreaterThan(0);
    const stats = refinable.reduce(
      (acc, r) => ({
        aabbFindings: acc.aabbFindings + r.precise!.aabbFindings,
        cleared: acc.cleared + r.precise!.cleared,
        dedupMerged: acc.dedupMerged + r.precise!.dedupMerged,
        kept: acc.kept + r.precise!.kept,
      }),
      { aabbFindings: 0, cleared: 0, dedupMerged: 0, kept: 0 },
    );

    // 未精算的接头需独立复核，不能计入剔除数。
    expect(stats.aabbFindings).toBeGreaterThanOrEqual(stats.cleared + stats.dedupMerged + stats.kept);
    expect(stats.cleared).toBeLessThanOrEqual(refinable.reduce((sum, row) => sum + row.precise!.exact, 0));

    // 概览统计行与后端汇总数字逐项一致
    const summaryText = (await page.getByTestId('rule-check-precise-summary').textContent()) ?? '';
    expect(summaryText).toContain(`估算 ${stats.aabbFindings}`);
    expect(summaryText).toContain(`精算剔除 ${stats.cleared}`);
    expect(summaryText).toContain(`保留 ${stats.kept}`);
    if (stats.dedupMerged > 0) {
      expect(summaryText).toContain(`合并 ${stats.dedupMerged}`);
    }

    // 分类页保留所有有检出的规则，含等价关系中的次要规则。
    await expect(page.getByTestId('rule-check-accuracy-badge')).toHaveCount(0);
    for (const rule of refinable) {
      const p = rule.precise!;
      expect(p.aabbFindings).toBeGreaterThanOrEqual(p.cleared + p.dedupMerged + p.kept);
      if (rule.violationTotal === 0) continue;
      const category = page.getByTestId('rule-check-category-' + rule.id);
      await expect(category).toBeVisible();
      await category.click();
      const stats = page.getByTestId('rule-check-group-precise');
      await expect(stats).toContainText('估算 ' + p.aabbFindings);
      await expect(stats).toContainText('精算剔除 ' + p.cleared);
      await expect(stats).toContainText('保留 ' + p.kept);
      await page.getByTestId('rule-check-back').click();
    }
    const exactRule = normalized.results.find(r => r.violations.some(v => v.accuracy === 'exact'));
    expect(exactRule).toBeDefined();
    await page.getByTestId('rule-check-category-' + exactRule!.id).click();
    const exact = exactRule!.violations.findIndex(v => v.accuracy === 'exact');
    if (exact > 0) {
      await page.getByTestId('rule-check-position').click();
      await page.getByLabel('问题序号').fill(String(exact + 1));
      await page.getByLabel('问题序号').press('Enter');
    }
    await expect(page.getByTestId('rule-check-accuracy-badge')).toHaveText('网格精算');
    if (exactRule!.violations[exact]?.witness) await expect(page.getByTestId('rule-check-witness')).toBeVisible();

    await saveScreenshotIfConfigured(page, '02-live-ams-precise-grouped.png');
    expect(pageErrors).toEqual([]);
  });

  test('BRAN 选「全项目」跑真机全量汇总，且违规行展示所在 BRAN', async ({ page }) => {
    test.setTimeout(120_000);
    const pageErrors = await openLiveRuleCheckWorkbench(page);

    const settings = page.getByTestId('rule-check-settings');
    await settings.getByTestId('rule-check-engine-select').selectOption('bran');
    await page.getByTestId('rule-check-bran-scope-all').click();

    const branRespPromise = page.waitForResponse(
      (res) => res.url().includes('/api/v1/rule-check/quick-run') && res.status() === 200,
      { timeout: 90_000 },
    );
    await page.getByTestId('rule-check-run-btn').click();
    const branResp = await branRespPromise;
    const branRun = (await branResp.json()).bran as BranRunAllResponse;

    await page.getByTestId('rule-check-warnings-toggle').click();
    await expect(page.getByTestId('rule-check-bran-all-summary')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('rule-check-progress')).toHaveCount(0, { timeout: 30_000 });

    // AMS 的发布包覆盖不同专业库，按当前项目的索引总数核对，空索引必须失败。
    const audit = await page.request.get(LIVE_URL + '/api/v1/rule-check/readiness-audit');
    expect(audit.ok()).toBe(true);
    const branchCount = (await audit.json()).checks.find(
      (check: { code: string }) => check.code === 'missing_db_branches',
    )?.details.tube_branch_count;
    expect(branchCount).toBeGreaterThan(0);
    expect(branRun.brans_total).toBe(branchCount);
    expect(branRun.brans_checked + (branRun.brans_skipped ?? 0) + (branRun.brans_missing_db ?? 0)
      + branRun.brans_failed).toBe(branchCount);
    expect(branRun.brans_failed).toBe(0);

    // 验证概览区「全项目 BRAN」汇总行与后端一致（含 #416 缺依赖库拆分）
    const branSummaryText = (await page.getByTestId('rule-check-bran-all-summary').textContent()) ?? '';
    expect(branSummaryText).toContain('全项目管道');
    expect(branSummaryText).toContain(`已检 ${branRun.brans_checked} / ${branRun.brans_total} 根`);
    expect(branSummaryText).toContain('读取失败 0 根');
    if ((branRun.brans_missing_db ?? 0) > 0) {
      expect(branSummaryText).toContain(`缺依赖库 ${branRun.brans_missing_db} 根`);
    }

    const category = page.locator('[data-category]').first();
    await expect(category).toBeVisible();
    await expect(category).not.toContainText('管道分支 ');
    await category.click();
    await expect(page.getByTestId('rule-check-location')).toContainText(/管道分支\s+\d+[/_]\d+/);

    await saveScreenshotIfConfigured(page, '03-live-ams-bran-run-all.png');
    expect(pageErrors).toEqual([]);
  });

  test('房间语义引擎跑真机全量房间，展示诊断信息并支持 JSON 导出', async ({ page }) => {
    test.setTimeout(120_000);
    const pageErrors = await openLiveRuleCheckWorkbench(page);

    const settings = page.getByTestId('rule-check-settings');
    await settings.getByTestId('rule-check-engine-select').selectOption('rooms');

    const roomsRespPromise = page.waitForResponse(
      (res) => res.url().includes('/api/v1/rule-check/quick-run') && res.status() === 200,
      { timeout: 90_000 },
    );
    await page.getByTestId('rule-check-run-btn').click();
    const roomsResp = await roomsRespPromise;
    const roomsRun = (await roomsResp.json()).rooms as RoomRuleCheckResponse;

    await expect(page.getByTestId('rule-check-overview')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('rule-check-progress')).toHaveCount(0, { timeout: 30_000 });
    expect(roomsRun.rules_run).toBe(21);
    expect(roomsRun.diagnostics?.rooms_total ?? roomsRun.room_count).toBeGreaterThan(0);

    const totalRoomViolations = roomsRun.results.reduce((sum, r) => sum + r.violation_total, 0);
    if (totalRoomViolations === 0) {
      await page.getByTestId('rule-check-warnings-toggle').click();
      await expect(page.getByTestId('rule-check-room-diagnostics')).toBeVisible({ timeout: 15_000 });
    } else {
      await expect(page.locator('[data-category]')).toHaveCount(roomsRun.results.filter(r => r.violation_total > 0).length);
    }

    await page.getByTestId('rule-check-export-toggle').click();
    const [jsonDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('rule-check-export-json-btn').click(),
    ]);
    const jsonPath = await jsonDownload.path();
    expect(jsonPath).toBeTruthy();
    const exported = JSON.parse(await fs.readFile(jsonPath!, 'utf-8')) as RuleCheckExportPayload;
    expect(exported.batches.some((b) => b.engine === 'rooms')).toBe(true);
    if (roomsRun.diagnostics) {
      expect(exported.summary.roomDiagnostics?.roomsTotal).toBe(roomsRun.diagnostics.rooms_total);
    }

    await saveScreenshotIfConfigured(page, '04-live-ams-rooms.png');
    expect(pageErrors).toEqual([]);
  });

  test('属性与火灾分区引擎跑真机全量校验并支持 JSON 导出', async ({ page }) => {
    test.setTimeout(150_000);
    const pageErrors = await openLiveRuleCheckWorkbench(page);

    const settings = page.getByTestId('rule-check-settings');
    await settings.getByTestId('rule-check-engine-select').selectOption('attrs');

    const attrsRespPromise = page.waitForResponse(
      (res) => res.url().includes('/api/v1/rule-check/quick-run') && res.status() === 200,
      { timeout: 120_000 },
    );
    await page.getByTestId('rule-check-run-btn').click();
    const attrsResp = await attrsRespPromise;
    const attrsRun = (await attrsResp.json()).attrs as AttrRuleCheckResponse;

    await expect(page.getByTestId('rule-check-overview')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('rule-check-progress')).toHaveCount(0, { timeout: 30_000 });
    expect(attrsRun.rules_run).toBe(21);
    const attrTotal = attrsRun.results.reduce((sum, r) => sum + r.violation_total, 0);
    expect(attrTotal).toBeGreaterThan(0);
    await expect(page.locator('[data-category]')).toHaveCount(attrsRun.results.filter(r => r.violation_total > 0).length);
    await page.getByTestId('rule-check-export-toggle').click();

    const [jsonDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('rule-check-export-json-btn').click(),
    ]);
    const jsonPath = await jsonDownload.path();
    expect(jsonPath).toBeTruthy();
    const exported = JSON.parse(await fs.readFile(jsonPath!, 'utf-8')) as RuleCheckExportPayload;
    expect(exported.batches.some((b) => b.engine === 'attrs')).toBe(true);
    expect(exported.summary.totalReported).toBeGreaterThan(0);

    await saveScreenshotIfConfigured(page, '05-live-ams-attrs.png');
    expect(pageErrors).toEqual([]);
  });

  test('正式批次支持翻页、三维定位、全量报告和历史恢复', async ({ page }) => {
    test.setTimeout(180_000);
    const errors = await openLiveRuleCheckWorkbench(page);
    await page.getByTestId('rule-check-engine-select').selectOption('spatial');
    await page.getByTestId('rule-check-catalog-search').fill('layout-001');
    await page.getByTestId('rule-check-catalog-row').filter({ hasText: 'layout-001' }).first().click();
    await page.getByTestId('rule-check-mode-formal').click();
    const [submitted] = await Promise.all([
      page.waitForResponse((resp) => resp.url().endsWith('/rule-check/runs') && resp.request().method() === 'POST'),
      page.getByTestId('rule-check-run-btn').click(),
    ]);
    expect(submitted.status()).toBe(202);
    const { run_id: id } = await submitted.json();
    const category = page.getByTestId('rule-check-category-layout-001');
    await expect(category).toBeVisible({ timeout: 90_000 });
    await expect(page.getByTestId('rule-check-formal-batch')).toContainText(id);
    const position = page.getByTestId('rule-check-position');
    await category.click();
    await expect(position).toContainText('1 /');
    await expect(page.getByTestId('rule-check-finding')).toHaveAttribute('data-violation-key', id + ':0');
    await expect.poll(() => page.evaluate(async () => {
      // @ts-expect-error browser-side Vite import
      const viewer = (await import('/src/composables/useViewerContext.ts')).useViewerContext().viewerRef.value;
      return viewer?.scene?.getLoadedRefnos?.().length ?? 0;
    }), { timeout: 45_000 }).toBeGreaterThan(0);
    await saveScreenshotIfConfigured(page, '06-formal-focus.png');
    await position.click();
    await page.getByLabel('问题序号').fill('201');
    await page.getByLabel('问题序号').press('Enter');
    await expect(position).toContainText('201 /');
    await expect(page.getByTestId('rule-check-finding')).toHaveAttribute('data-violation-key', id + ':200');
    await page.getByTestId('rule-check-back').click();
    await page.getByTestId('rule-check-export-toggle').click();
    const file = async (format: string) => {
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 30_000 }),
        page.getByTestId('rule-check-report-' + format).click(),
      ]);
      expect(await download.failure()).toBeNull();
      return fs.readFile((await download.path())!, 'utf8');
    };
    const report = JSON.parse(await file('json'));
    expect(report.run.run_id).toBe(id);
    expect(report.run.summary.details_complete).toBe(true);
    expect(report.run.summary.total_findings).toBeGreaterThan(500);
    expect(report.findings).toHaveLength(report.run.summary.total_findings);
    expect(report.findings.every((row: { seq: number; run_id: string }, i: number) => row.seq === i && row.run_id === id)).toBe(true);
    const csv = await file('csv');
    expect(csv).toContain(id);
    expect(csv).toContain(report.findings.at(-1).fingerprint);
    await page.getByTestId('rule-check-history-tab').click();
    await page.getByTestId('rule-check-history-' + id).click();
    await expect(category).toBeVisible();
    await expect(page.getByTestId('rule-check-detail')).toHaveCount(0);
    await category.click();
    await expect(position).toContainText('1 /');
    await expect(page.getByTestId('rule-check-finding')).toHaveAttribute('data-violation-key', id + ':0');
    expect(errors).toEqual([]);
  });
});
