import { expect, test } from '@playwright/test';

// 在含 AMS 真实模型的已初始化服务上运行。历史会话夹具与当前服务的板件集合不同。
test.skip(process.env.SUPPORT_SPATIAL_AMS !== '1', '需要 AMS 模型服务');
test.use({ viewport: { width: 1670, height: 1020 }, locale: 'zh-CN', video: 'off' });
test.setTimeout(150_000);

for (const [scenario, source, shown, field] of [
  ['support-position', '24383_90540', '24383_90540', 'beam.free_end'],
  ['support-position', '24383_86739', '24383_86739', 'box.start'],
  ['support-panel', '24383_89904', '24383_89904', 'panel_refno'],
  ['support-panel-offset', '24383_88342', '24383_88342', 'vector'],
  ['pcla-component', '24383_69029', '24383_69029,24383_68351', 'segment_refno'],
  ['support-span', '24383_86525', '24383_86525,24383_86510,24383_86540,24383_101003', 'bran_refno'],
] as const) {
  test('支架计算 · ' + scenario + ' · ' + source, async ({ page }) => {
    await page.goto('/?gm_backend=/gm&output_project=AvevaMarineSample&model_source=gen-model-v1&show_refno_select=0&show_refno=' + shown, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-ribbon-tab="space_calc"]:visible').first().click();
    await page.locator('[data-command="panel.supportCompute"]:visible').first().click();
    const panel = page.getByTestId('support-panel');
    await expect(panel).toBeVisible();
    await panel.getByTestId('support-operation').selectOption(scenario);
    await page.locator('#support-source').fill(source);
    if (field === 'box.start') await panel.getByTestId('support-type').selectOption('S2');
    const remote = page.waitForResponse(r => {
      const url = new URL(r.url());
      return url.pathname.endsWith('/spatial/' + scenario) && url.searchParams.get('result_mode') === 'review';
    });
    await panel.getByTestId('support-run').click();
    const response = await remote;
    expect(response.status()).toBe(200);
    const data = await response.json();
    expect(data.source_refno).toBe(source);
    const records = [...data.results, ...data.candidates];
    const box = panel.getByTestId('support-results');
    await expect(box).toContainText('已确认 ' + data.results.length);
    await expect(box).toContainText('待复核 ' + data.candidates.length);
    if (!records.length) {
      expect(scenario).toMatch(/^support-panel/);
      await expect(box).toContainText(data.partial ? '暂时无法判断' : '未匹配到对象');
      await expect(page.locator('svg[data-support-overlay]')).toHaveCount(0);
      return;
    }
    if (scenario === 'support-position') expect(records[0].anchor_kind).toBe(field);
    else expect(records[0]).toHaveProperty(field);
    if (scenario === 'support-span') {
      expect(records[0].left.distance_mm).toBeCloseTo(1100, 1);
      expect(records[0].right.distance_mm).toBeCloseTo(1600, 1);
    }
    const overlay = page.locator('svg[data-support-overlay]');
    await expect(overlay).toHaveCount(1, { timeout: 60000 });
    await expect(overlay.locator('text').first()).toBeVisible();
    if (records[0].confidence === 'review' && scenario !== 'support-position') {
      await expect(box.locator('article.current')).toHaveClass(/pending/);
    }
    await box.getByRole('button', { name: '隐藏标注' }).click();
    await expect(overlay).toHaveCount(0);
    await box.getByRole('button', { name: '显示标注' }).click();
    await expect(overlay).toHaveCount(1);
    await box.getByRole('button', { name: '淡化其他' }).click();
    await box.getByRole('button', { name: '恢复场景' }).click();
    await expect(overlay).toHaveCount(0);
    await box.getByTestId('support-locate').first().click();
    await expect(overlay).toHaveCount(1, { timeout: 60000 });
    await page.locator('#support-source').fill('24383_89905');
    await expect(overlay).toHaveCount(0);
    await expect(box).toHaveCount(0);
    await page.getByRole('button', { name: '整管净距', exact: true }).click();
    await expect(page.getByTestId('bran-compute-run')).toBeVisible();
  });
}
