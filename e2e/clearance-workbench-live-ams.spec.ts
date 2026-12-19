import { readFile } from 'node:fs/promises';

import { expect, test, type Page } from '@playwright/test';

type ReadyWindow = Window & {
  __viewerContext?: { dimensionSystem?: { value?: unknown } };
  __dtxLayer?: {
    getStats(): { totalObjects: number };
    getAllObjectIds(): string[];
    getObject(id: string): { hasColorOverride: boolean } | undefined;
    getObjectColor(id: string): { getHex(): number } | null;
  };
};

test.skip(process.env.PIPE_DISTANCE_LIVE_AMS !== '1', '需要可读取的 AMS 模型');
test.use({ viewport: { width: 1620, height: 990 }, locale: 'zh-CN', video: 'off' });
test.setTimeout(180_000);

async function open(page: Page, kind: 'preview' | 'workbench') {
  const item = page.locator('[data-command="access.' + kind + '"]:visible').first();
  if (!await item.isVisible()) await page.locator('[data-ribbon-tab="measurement"]:visible').first().click();
  await item.click();
}

function palette(page: Page) {
  return page.evaluate(() => {
    const layer = (window as ReadyWindow).__dtxLayer!;
    return layer.getAllObjectIds().map(id => [id, layer.getObject(id)?.hasColorOverride, layer.getObjectColor(id)?.getHex()]);
  });
}

test('AMS 净空检查工作台可恢复三轴控件、热力图及离线报告', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/?output_project=AvevaMarineSample&model_source=gen-model-v1&show_refno=24381_146830,24381_146810&show_refno_select=0',
    { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => {
    const w = window as ReadyWindow;
    return w.__viewerContext?.dimensionSystem?.value && (w.__dtxLayer?.getStats().totalObjects ?? 0) >= 15;
  }, null, { timeout: 60_000 });
  await open(page, 'preview');
  const preview = page.locator('section.preview');
  await preview.locator('textarea').nth(0).fill('24381_146830');
  await preview.locator('textarea').nth(1).fill('24381_146810');
  const drag = preview.getByTestId('preview-drag');
  await drag.click();
  await expect(drag).toHaveText('收起三轴手柄');
  await preview.locator('input[type=number]').nth(1).fill('225');
  await expect(preview).toContainText('包围盒估算');
  await preview.getByRole('button', { name: '重置', exact: true }).click();
  await expect(drag).toHaveText('三维拖动');
  await expect(preview.locator('input[type=number]').nth(1)).toHaveValue('0');
  await expect(preview.getByTestId('path-export')).toHaveCount(0);
  await open(page, 'workbench');
  const panel = page.getByTestId('clearance-workbench');
  await panel.getByLabel('检查范围').selectOption('pipes');
  await panel.locator('textarea').fill('24381_146830');
  await panel.locator('input[type=checkbox]').first().uncheck();
  await panel.getByRole('button', { name: '开始检查' }).click();
  await expect(panel.locator('button.reading').first()).toBeVisible({ timeout: 90_000 });
  await panel.getByLabel('风险排名条数').selectOption('0');
  const count = await panel.locator('button.reading').count();
  expect(count).toBeGreaterThan(0);
  await panel.locator('button.reading').first().click();
  await panel.getByRole('button', { name: '添加视点截图' }).click();
  await expect(panel).toContainText('已将当前视点加入本次报告');
  const before = await palette(page);
  const heat = panel.getByRole('button', { name: '切换热力图' });
  await heat.click();
  await expect(panel).toContainText(/已着色 [1-9]/);
  expect(await palette(page)).not.toEqual(before);
  await heat.click();
  await expect.poll(() => palette(page)).toEqual(before);
  const download = async (name: string, filename: string) => {
    const [file] = await Promise.all([
      page.waitForEvent('download'), panel.getByRole('button', { name, exact: true }).click(),
    ]);
    const path = info.outputPath(filename);
    await file.saveAs(path);
    return readFile(path, 'utf8');
  };
  const csv = await download('CSV', 'workbench.csv');
  expect(csv.split('\r\n')).toHaveLength(count + 1);
  const doc = await download('离线网页', 'workbench.html');
  const offline = await page.context().newPage();
  try {
    await offline.route('**/*', route => route.abort());
    await offline.setContent(doc);
    await expect(offline.locator('tbody tr')).toHaveCount(count);
    await expect(offline.locator('figure img')).toHaveCount(1);
    await offline.locator('input').fill('NO_SUCH_ITEM');
    await expect(offline.locator('tbody tr:visible')).toHaveCount(0);
    await offline.locator('input').fill('');
    const pdf = await offline.pdf({ path: info.outputPath('workbench.pdf'), preferCSSPageSize: true });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  } finally {
    await offline.close();
  }
  expect(errors).toEqual([]);
});
