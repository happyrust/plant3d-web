import { expect, test, type Page } from '@playwright/test';

import type { DimensionSystem } from '../src/dimension';

const refs = ['24381_106191', '24381_106285', '24381_106326'];
type Scene = typeof window & {
  __dtxLayer: {
    getAllObjectIds(): string[];
    getVisibleObjectIds(): string[];
    setObjectsVisible(ids: string[], value: boolean): void;
  };
  __viewerContext: { dimensionSystem: { value: Pick<DimensionSystem, 'viewport' | 'exportSvg'> } };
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

test('排管间距与 MBD 可分别勾选，切换显隐不重测，重新打开沿用勾选', async ({ page }, testInfo) => {
  let reads = 0;
  let mbdRequests = 0;
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (/\/api\/mbd\/v2\/(?:objects?|pipe)(?:\/|$)/.test(path)) mbdRequests++;
    if (path.endsWith('/spatial/centerline')) reads++;
  });
  const panel = await openRows(page, ['24383_66551', '24383_66735', '24383_66741', '24383_66534']);
  await expect(panel).toContainText('1 排 · 3 处间隔', modelReady);
  await panel.getByRole('button', { name: '定位', exact: true }).first().click();
  const rows = panel.getByLabel('排管间距', { exact: true });
  const mbd = panel.getByLabel('MBD 标注', { exact: true });
  const layers = () => page.evaluate(() => {
    const { viewport } = (window as Scene).__viewerContext.dimensionSystem.value;
    const labels = viewport.getLayouts().filter(r => r.primitives.length && r.derived.formattedLabel && r.labelBounds?.width);
    // 查询全部登记记录。visibleRecord 在切换时会立刻隐藏，画布却可能还停留在前一帧。
    const records = new Map(viewport.externalRegistry.snapshot.records.map(record => [record.id, record]));
    const source = (id: string) => records.get(id)?.source;
    return {
      hasMbd: labels.some(r => source(r.dimensionId) === 'mbd'),
      gaps: labels.filter(r => records.get(r.dimensionId)?.pipeRow)
        .map(r => r.derived.formattedLabel?.replace(/\s/g, '')).sort(),
    };
  });
  const gaps = ['190mm', '286mm', '303mm'];
  await expect(rows).toBeChecked();
  await expect(mbd).toBeChecked();
  await expect.poll(layers, modelReady).toEqual({ hasMbd: true, gaps });
  // 定位飞行结束后再比较同一视角下的四种组合。
  await expect.poll(async () => {
    const before = await page.evaluate(() => {
      const { viewport } = (window as Scene).__viewerContext.dimensionSystem.value;
      return viewport.getLayouts().filter(x => x.dimensionId.startsWith('clearance:piperow:')).map(x => x.labelBounds);
    });
    return page.evaluate(async initial => {
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const { viewport } = (window as Scene).__viewerContext.dimensionSystem.value;
      const after = viewport.getLayouts().filter(x => x.dimensionId.startsWith('clearance:piperow:')).map(x => x.labelBounds);
      return after.length === 3 && JSON.stringify(initial) === JSON.stringify(after);
    }, before);
  }, { intervals: [250, 350, 500] }).toBe(true);
  const initial = reads;
  const initialMbd = mbdRequests;
  const capture = async (name: string) => {
    const clip = await page.evaluate(async () => {
      const viewer = (window as Scene & { __dtxViewer: { canvas: HTMLCanvasElement } }).__dtxViewer;
      // 布局更新后等待 WebGL 画布和面板提交到同一画面。
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      return viewer.canvas.getBoundingClientRect().toJSON();
    });
    await page.screenshot({ path: testInfo.outputPath(name + '.png'), clip, animations: 'disabled' });
  };
  await capture('both-visible');
  await mbd.uncheck();
  await expect.poll(layers).toEqual({ hasMbd: false, gaps });
  await capture('rows-only');
  await rows.uncheck();
  await expect.poll(layers).toEqual({ hasMbd: false, gaps: [] });
  await capture('both-off');
  await expect(panel).toContainText('286 mm');
  await mbd.check();
  await expect.poll(layers).toEqual({ hasMbd: true, gaps: [] });
  await capture('mbd-only');
  await rows.check();
  await panel.getByTestId('pipe-row-mbd-kinds').locator('summary').click();
  const length = panel.locator('[data-mbd-kind="linear_dim"]');
  const visibleLengths = () => page.evaluate(() => {
    const { viewport } = (window as Scene).__viewerContext.dimensionSystem.value;
    return viewport.getLayouts().filter(layout => {
      const record = viewport.externalRegistry.visibleRecord(layout.dimensionId);
      return record?.source === 'mbd' && layout.primitives.length && layout.labelBounds?.width
        && ['989.2', '535', '450', '250', '150'].includes(String(layout.derived.formattedLabel).trim());
    }).length;
  });
  await expect.poll(visibleLengths).toBeGreaterThan(0);
  await length.uncheck();
  await expect(length).not.toBeChecked();
  // 长度尺寸关闭后，仍勾选的位号、引线等标注独立显示。
  await expect.poll(visibleLengths, modelReady).toBe(0);
  await expect.poll(layers, modelReady).toEqual({ hasMbd: true, gaps });
  await capture('no-length');
  await mbd.uncheck();
  await expect.poll(layers).toEqual({ hasMbd: false, gaps });
  await mbd.check();
  await expect(length).not.toBeChecked();
  await expect.poll(layers).toEqual({ hasMbd: true, gaps });
  await expect.poll(visibleLengths).toBe(0);
  await length.check();
  await expect.poll(visibleLengths, modelReady).toBeGreaterThan(0);
  await expect.poll(layers, modelReady).toEqual({ hasMbd: true, gaps });
  await capture('mbd-kinds');
  // 通过真实注册表执行单条隐藏，再从 UI 关闭、恢复类别。
  const hiddenLengthId = await page.evaluate(() => {
    const { viewport } = (window as Scene).__viewerContext.dimensionSystem.value;
    const registry = viewport.externalRegistry;
    const row = viewport.getLayouts().find(layout => {
      const rec = registry.visibleRecord(layout.dimensionId);
      return rec?.source === 'mbd' && rec.mbdKind === 'linear_dim' && layout.labelBounds?.width;
    });
    if (!row) throw new Error('未找到可见的 MBD 长度尺寸');
    registry.setHidden(row.dimensionId, true);
    return row.dimensionId;
  });
  const hiddenState = () => page.evaluate(id => {
    const { viewport, exportSvg } = (window as Scene).__viewerContext.dimensionSystem.value;
    const registry = viewport.externalRegistry;
    const svg = new DOMParser().parseFromString(exportSvg(), 'image/svg+xml');
    const exported = [...svg.querySelectorAll('[data-dimension-id]')].some(item =>
      item.getAttribute('data-dimension-id') === id && item.childElementCount > 0);
    return {
      exported,
      known: registry.snapshot.records.some(record => record.id === id),
      hidden: registry.isHidden(id),
      drawn: viewport.getLayouts().some(layout => layout.dimensionId === id && !!layout.primitives.length),
      pickable: !!registry.visibleRecord(id),
    };
  }, hiddenLengthId);
  const suppressed = { known: true, hidden: true, drawn: false, pickable: false, exported: false };
  await expect.poll(hiddenState).toEqual(suppressed);
  await length.uncheck();
  await expect.poll(visibleLengths).toBe(0);
  await length.check();
  await expect.poll(visibleLengths).toBeGreaterThan(0);
  await expect.poll(hiddenState).toEqual(suppressed);
  await expect.poll(layers).toEqual({ hasMbd: true, gaps });
  await capture('hidden-after-kind-roundtrip');
  await page.evaluate(id => (window as Scene).__viewerContext.dimensionSystem.value.viewport.externalRegistry.setHidden(id, false),
    hiddenLengthId);
  await expect.poll(hiddenState).toEqual({ known: true, hidden: false, drawn: true, pickable: true, exported: true });
  expect(reads).toBe(initial);
  expect(mbdRequests).toBe(initialMbd);
  console.log('分类与显隐新增请求', JSON.stringify({ centerline: reads - initial, mbd: mbdRequests - initialMbd, initialMbd }));
  await testInfo.attach('显隐与分类切换期间新增请求', { body: JSON.stringify({
    centerline: reads - initial, mbd: mbdRequests - initialMbd, initialMbd,
  }), contentType: 'application/json' });
  await panel.getByRole('button', { name: '保留此排', exact: true }).first().click();
  await rows.uncheck();
  await panel.getByTitle('关闭排管标注').click();
  await expect.poll(layers).toEqual({ hasMbd: true, gaps: [] });
  const reopen = page.locator('[data-command="panel.pipeRows"]:visible').first();
  if (!await reopen.isVisible()) await page.locator('[data-ribbon-tab="measurement"]:visible').first().click();
  await reopen.click({ timeout: 10_000 });
  await expect(panel).toContainText('1 排 · 3 处间隔', modelReady);
  await expect(rows).not.toBeChecked();
  await expect(mbd).toBeChecked();
  await rows.check();
  await panel.getByRole('button', { name: '定位', exact: true }).first().click();
  await expect.poll(layers).toEqual({ hasMbd: true, gaps });
});
