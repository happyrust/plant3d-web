import { expect, test, type Page } from '@playwright/test';

import type { DimensionSystem } from '../src/dimension';

const refs = ['24381_106191', '24381_106285', '24381_106326'];
type Scene = typeof window & {
  __dtxLayer: {
    getAllObjectIds(): string[];
    getVisibleObjectIds(): string[];
    setObjectsVisible(ids: string[], value: boolean): void;
  };
  __viewerContext: { dimensionSystem: { value: Pick<DimensionSystem, 'viewport'> } };
};

test.skip(process.env.PIPE_DISTANCE_LIVE_AMS !== '1', '需要 AvevaMarineSample 的真实模型');
test.use({ viewport: { width: 1536, height: 920 }, locale: 'zh-CN', video: 'off' });
test.setTimeout(150_000);
const modelReady = { timeout: 60_000 };

async function readouts(page: Page) {
  return page.evaluate(() => (window as Scene).__viewerContext.dimensionSystem.value.viewport.getLayouts()
    .filter(layout => layout.dimensionId.startsWith('clearance:piperow:') && layout.primitives.length)
    .map(layout => layout.derived.formattedLabel?.replace(/\s/g, '')).sort());
}

async function openRows(page: Page, branches: string[]) {
  await page.goto('/?gm_backend=/gm&output_project=AvevaMarineSample&model_source=gen-model-v1&show_refno='
    + branches.join(',') + '&show_refno_select=0', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(ids => ids.every(id => (window as Scene).__dtxLayer?.getVisibleObjectIds()
    .some(object => object.includes(id))), branches);
  await page.locator('[data-ribbon-tab="measurement"]:visible').first().click();
  await page.locator('[data-command="panel.pipeRows"]:visible').first().click();
  const panel = page.getByTestId('pipe-row-panel');
  await expect(panel).toBeVisible();
  return panel;
}

test('三根显示管道自动标注、切换读数、隔离还原与保留去重', async ({ page }) => {
  const panel = await openRows(page, refs);
  const action = (name: string) => panel.getByRole('button', { name, exact: true }).first();
  await expect(panel).toContainText('1 排 · 2 处间隔', modelReady);
  await expect(panel).toContainText('共同区段 744 mm');
  await action('定位').click();
  await expect.poll(() => readouts(page)).toEqual(['806mm', '80mm']);
  await action('同时显示').click();
  await expect.poll(() => readouts(page)).toEqual(['806mm','80mm','816mm','90mm']);
  const visible = () => page.evaluate(() => (window as Scene).__dtxLayer.getVisibleObjectIds().sort());
  const before = await visible();
  await action('隔离').click();
  await action('恢复场景').click();
  await expect.poll(visible).toEqual(before);
  await action('隐藏').click();
  await expect.poll(() => readouts(page)).toEqual([]);
  await action('显示').click();
  await action('保留此排').click();
  await expect(action('已保留')).toBeDisabled();
  await expect.poll(() => readouts(page)).toHaveLength(4);
  await panel.getByLabel('跟随场景').check();
  const toggle = (value: boolean) => page.evaluate(({ refno, value }) => {
    const layer = (window as Scene).__dtxLayer;
    layer.setObjectsVisible(layer.getAllObjectIds().filter(id => id.includes(refno)), value);
  }, { refno: refs[0]!, value });
  await toggle(false);
  await expect(panel).toContainText('已检查 2 / 2 根 BRAN');
  await expect.poll(() => readouts(page)).toEqual([]);
  await toggle(true);
  await expect(panel).toContainText('1 排 · 2 处间隔', modelReady);
  await action('定位').click();
  await expect.poll(() => readouts(page)).toHaveLength(4);
  await panel.getByTitle('关闭排管标注').click();
  await expect.poll(() => readouts(page)).toEqual(['806mm','80mm']);
});

test('跟随显隐仅查新增 BRAN，隐藏后恢复，未保留的预览随关闭移除', async ({ page }) => {
  let count = 0;
  page.on('request', req => { if (new URL(req.url()).pathname.endsWith('/spatial/centerline')) count++; });
  const panel = await openRows(page, refs);
  await expect(panel).toContainText('1 排 · 2 处间隔', modelReady);
  const requests = count;
  await panel.getByLabel('跟随场景').check();
  const setVisible = (value: boolean) => page.evaluate(({ value, refno }) => {
    const layer = (window as Scene).__dtxLayer;
    layer.setObjectsVisible(layer.getAllObjectIds().filter(id => id.includes(refno)), value);
  }, { value, refno: refs[0]! });
  await setVisible(false);
  await expect(panel).toContainText('已检查 2 / 2 根 BRAN');
  await expect(panel).toContainText('不足三个不同 BRAN', modelReady);
  await expect.poll(() => readouts(page)).toEqual([]);
  await setVisible(true);
  await expect(panel).toContainText('1 排 · 2 处间隔', modelReady);
  expect(count).toBe(requests);
  await panel.getByTitle('关闭排管标注').click();
  await expect.poll(() => readouts(page)).toEqual([]);
});

test('两管只列候选，显式选择后直接量距', async ({ page }) => {
  const panel = await openRows(page, ['24381_146830','24381_146810']);
  await expect(panel).toContainText('不足三个不同 BRAN', modelReady);
  await panel.getByRole('button', { name: '检查这组管道' }).first().click();
  await expect(panel).toContainText('选中整管');
  await expect(panel).toContainText('184 mm', modelReady);
});

test('四根同排只标三处相邻间隔', async ({ page }, testInfo) => {
  const panel = await openRows(page, ['24383_66551', '24383_66735', '24383_66741', '24383_66534']);
  await expect(panel).toContainText('1 排 · 3 处间隔', modelReady);
  await expect(panel).toContainText('共同区段 342 mm');
  await panel.getByRole('button', { name: '定位', exact: true }).first().click();
  await expect.poll(() => readouts(page)).toEqual(['190mm', '286mm', '303mm']);
  await panel.getByRole('button', { name: '同时显示', exact: true }).click();
  await expect.poll(() => readouts(page)).toHaveLength(6);
  await testInfo.attach('四管同排', { body: await page.screenshot(), contentType: 'image/png' });
});
