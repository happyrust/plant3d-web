import fs from 'node:fs/promises';
import path from 'node:path';

import { expect, test, type Page, type Response } from '@playwright/test';

/**
 * 名称口径增量更新（ADR-098）与待删除接替（#94 + #138）真实 AMS Chrome 验收 E2E。
 *
 * 仅在设置 `NAME_DIFF_LIVE_URL`（如 `http://127.0.0.1:3122/?output_project=AvevaMarineSample&model_source=gen-model-v1&gm_backend=http://127.0.0.1:8032`）时运行；
 * 常规离线 CI / 本地无参跑时自动 skip。
 */

const LIVE_URL = process.env.NAME_DIFF_LIVE_URL?.trim() || '';
const SHOTS_DIR = process.env.NAME_DIFF_SHOTS_DIR?.trim()
  || path.resolve(process.cwd(), 'test-results', 'name-diff-ams-shots');

type HttpNotice = {
  url: string;
  status: number;
};

type ShowModelDebugWindow = Window & {
  __dtxShowModelByRefnos?: {
    status?: string;
    ok?: string[];
    fail?: { refno: string; error: string | null }[];
    error?: string | null;
  };
};

test.use({
  viewport: { width: 1440, height: 900 },
  video: 'off',
});
test.describe.configure({ timeout: 180_000 });

async function saveShot(page: Page, filename: string) {
  await fs.mkdir(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS_DIR, filename), fullPage: false });
}

function isExpectedHttpNotice(res: Response): boolean {
  const status = res.status();
  const url = res.url();
  if (status === 401 && url.includes('/api/users')) return true;
  if (status === 404 && url.includes('lod=')) return true;
  if (status === 404 && url.includes('/api/v1/mesh')) return true;
  // worktree junction 到主仓 node_modules 时 Vite fs.allow 会拦截跨目录静态字体
  if (status === 403 && url.includes('/@fs/') && url.includes('node_modules')) return true;
  return false;
}

async function waitForShowModelDone(page: Page, expectedRefno: string) {
  await expect.poll(
    () => page.evaluate((target) => {
      const state = (window as ShowModelDebugWindow).__dtxShowModelByRefnos;
      if (!state || state.status !== 'done') return null;
      return state.ok?.includes(target) ? 'ok' : `fail:${JSON.stringify(state.fail ?? [])}`;
    }, expectedRefno),
    { timeout: 25_000 },
  ).toBe('ok');
  await page.waitForTimeout(1200);
  // 等待短暂的「加载 1 个几何实例」提示自动消失，避免遮挡截图内容
  await page.getByText(/加载 \d+ 个几何实例/).first().waitFor({ state: 'hidden', timeout: 8_000 }).catch(() => {});
}

test.afterEach(async ({ page }) => {
  await page.goto('about:blank').catch(() => {});
});

test('AMS 真实环境验收：按名称两会话/提资基准、提资读取清单、类别筛选、待删除接替筛选与三维定位', async ({ page }) => {
  test.skip(!LIVE_URL, 'Set NAME_DIFF_LIVE_URL to run live AMS name-diff acceptance');

  const pageErrors: string[] = [];
  const unexpectedHttp: HttpNotice[] = [];
  const expectedHttpNotices: HttpNotice[] = [];

  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('response', (res) => {
    const status = res.status();
    if (status < 400) return;
    const notice = { url: res.url(), status };
    if (isExpectedHttpNotice(res)) {
      expectedHttpNotices.push(notice);
    } else {
      unexpectedHttp.push(notice);
    }
  });

  await page.goto(LIVE_URL, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[title="三维校审导航"]').first()).toBeVisible({ timeout: 45_000 });
  await page.getByRole('button', { name: '待删除', exact: true }).waitFor({ state: 'visible', timeout: 30_000 });

  // 关掉底部闲置「控制台」页签，让三维视口与「增量记录」有充足纵向空间
  const consoleCloseBtn = page.locator('.dv-tab', { hasText: '控制台' }).locator('.dv-default-tab-action').first();
  if (await consoleCloseBtn.isVisible().catch(() => false)) {
    await consoleCloseBtn.click();
  }

  // Flow A：任务 → 增量记录 → 按名称，跑 dbnum=8000 会话 500 → 1214
  await page.getByRole('tab', { name: '任务' }).or(page.getByText('任务', { exact: true })).first().click();
  await page.getByRole('button', { name: /增量记录/ }).first().click();

  await expect(page.getByTestId('increment-mode-name')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('increment-mode-name').click();
  await expect(page.getByTestId('name-diff-view')).toBeVisible();

  await page.getByTestId('name-diff-input-db').fill('8000');
  await page.getByTestId('name-diff-input-a').fill('500');
  await page.getByTestId('name-diff-input-b').fill('1214');
  await page.getByTestId('name-diff-submit').click();

  await expect(page.getByTestId('name-diff-summary')).toContainText('新增 5', { timeout: 30_000 });
  await expect(page.getByTestId('name-diff-submit')).toBeEnabled({ timeout: 20_000 });
  await expect(page.getByTestId('name-diff-summary')).toContainText('修改 4');
  await expect(page.getByTestId('name-diff-summary')).toContainText('删除 1');
  await expect(page.getByTestId('name-diff-baseline')).toContainText('会话 500');
  await expect(page.getByTestId('name-diff-rules')).toContainText('提资读取清单');
  await expect(page.getByTestId('name-diff-row').first()).toBeVisible();
  await page.locator('button:has-text("刷新")').locator('..').locator('.animate-spin').waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {});
  await saveShot(page, '01-name-diff-two-session.png');

  // 切到「修改」，定位 EQUI /1-LNR-Q005-PJ 并展开其 POS 属性差异
  await page.getByTestId('name-diff-cat-modified').click();
  await expect(page.getByTestId('name-diff-cat-modified')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('name-diff-submit')).toBeEnabled({ timeout: 20_000 });
  await expect(page.getByTestId('name-diff-row')).toHaveCount(4, { timeout: 15_000 });
  await page.getByTestId('name-diff-row').nth(1).click();
  await expect(page.getByTestId('name-diff-row-detail')).toContainText('POS');
  await page.getByTestId('name-diff-locate').nth(1).click();
  await waitForShowModelDone(page, '24384_24776');
  await page.getByTestId('name-diff-add-selection').click();
  await expect(page.getByTestId('name-diff-input-scope')).toHaveValue('24384_24776');
  await page.getByTestId('name-diff-input-scope').fill('');
  await expect(page.getByTestId('name-diff-row-detail')).toBeVisible();
  const detailBox = await page.getByTestId('name-diff-row-detail').boundingBox();
  if (detailBox && detailBox.y + detailBox.height >= 870) {
    await page.getByTestId('name-diff-view').evaluate((el, delta) => {
      el.scrollTop += delta;
    }, Math.ceil(detailBox.y + detailBox.height - 855));
  }
  const settledDetailBox = await page.getByTestId('name-diff-row-detail').boundingBox();
  expect(settledDetailBox).not.toBeNull();
  expect(settledDetailBox!.y + settledDetailBox!.height).toBeLessThan(880);
  await saveShot(page, '02-name-diff-detail-and-locate.png');

  // 切到「未修改」（自动传 unchanged=all），等加载彻底完成后测试本地关键词过滤
  await page.getByTestId('name-diff-cat-unchanged').click();
  await expect(page.getByTestId('name-diff-cat-unchanged')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('name-diff-submit')).toBeEnabled({ timeout: 25_000 });
  await expect(page.getByTestId('name-diff-row').filter({ hasText: 'CSV' }).first()).toBeVisible({ timeout: 15_000 });
  const beforeSearchCount = await page.getByTestId('name-diff-row').count();
  await page.getByTestId('name-diff-search').fill('CSV');
  await expect(page.getByTestId('name-diff-row').first()).toContainText('CSV');
  expect(await page.getByTestId('name-diff-row').count()).toBeLessThan(beforeSearchCount);
  await saveShot(page, '03-name-diff-unchanged-search.png');
  await page.getByTestId('name-diff-search').fill('');

  // Flow B：清空 a / b 走缺省提资基准（published）
  await page.getByTestId('name-diff-cat-all').click();
  await page.getByTestId('name-diff-input-a').fill('');
  await page.getByTestId('name-diff-input-b').fill('');
  await page.getByTestId('name-diff-submit').click();

  await expect(page.getByTestId('name-diff-baseline')).toContainText('目标应用水位会话 1214', { timeout: 30_000 });
  await expect(page.getByTestId('name-diff-submit')).toBeEnabled({ timeout: 20_000 });
  await expect(page.getByTestId('name-diff-baseline')).toContainText('提资会话号');
  await expect(page.getByTestId('name-diff-baseline')).toContainText('接替旧单元');
  await expect(page.getByTestId('name-diff-summary')).toContainText('从未提资');
  await expect(page.getByTestId('name-diff-row').first()).toBeVisible();
  await saveShot(page, '04-name-diff-published-baseline.png');

  // Flow C：模型树「待删除」页签（#94 + #138 接替状态、筛选与定位接替件）
  await page.getByRole('button', { name: '待删除', exact: true }).click();
  await expect(page.getByTestId('pending-deletes-panel')).toBeVisible();
  await expect(page.getByTestId('pending-deletes-status')).toContainText('共 3 条', { timeout: 15_000 });
  await expect(page.getByTestId('pending-deletes-status')).toContainText('已被接替 1 条');

  await page.getByTestId('pending-deletes-toggle').first().click();
  await page.getByTestId('pending-deletes-toggle').nth(1).click();

  await expect(page.getByTestId('pending-deletes-reason')).toHaveCount(3, { timeout: 15_000 });
  await expect(page.getByTestId('pending-deletes-superseded')).toHaveCount(1);
  await saveShot(page, '05-pending-deletes-all.png');

  // 「未接替」筛选应只剩 2 行
  await page.getByTestId('pending-deletes-filter-active').click();
  await expect(page.getByTestId('pending-deletes-reason')).toHaveCount(2, { timeout: 15_000 });
  await expect(page.getByTestId('pending-deletes-superseded')).toHaveCount(0);

  // 「已被接替」筛选应只剩 1 行（/C-IY-1R330-A），点「定位接替件」装载并在三维视口高亮 24384_22402
  await page.getByTestId('pending-deletes-filter-superseded').click();
  await expect(page.getByTestId('pending-deletes-reason')).toHaveCount(1, { timeout: 15_000 });
  await expect(page.getByTestId('pending-deletes-row').last()).toContainText('/C-IY-1R330-A');
  await page.getByTestId('pending-deletes-locate-replacement').first().click();
  await waitForShowModelDone(page, '24384_22402');
  await page.getByTestId('name-diff-add-selection').click();
  await expect(page.getByTestId('name-diff-input-scope')).toHaveValue('24384_22402', { timeout: 10_000 });
  await page.getByTestId('name-diff-input-scope').fill('');
  await saveShot(page, '06-pending-deletes-superseded-locate.png');

  test.info().annotations.push({
    type: 'expected-http-notices',
    description: JSON.stringify(expectedHttpNotices),
  });
  expect(unexpectedHttp).toEqual([]);
  expect(pageErrors).toEqual([]);
});
