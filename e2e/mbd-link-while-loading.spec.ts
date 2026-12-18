import { expect, test } from '@playwright/test';

import type { DimensionSystem } from '../src/dimension';

test.skip(process.env.PIPE_DISTANCE_LIVE_AMS !== '1', '需要 AMS 工程及真实模型服务');
test.use({ viewport: { width: 1920, height: 1080 } });

for (const [refno, query] of [['24383_91813', '44.5°'], ['24381_145018', '坡度']] as const) {
  test('线框晚到时保留已定位的管道标注 ' + refno, async ({ page }) => {
    test.setTimeout(150_000);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let pending = false;
    await page.route('**/api/v1/model/lines*', async route => {
      pending = true;
      await gate;
      await route.continue();
    });
    const read = () => page.evaluate(() => {
      const w = window as unknown as {
        __viewerContext?: { dimensionSystem: { value: DimensionSystem | null } };
        __dtxLayer?: { getStats(): { totalObjects: number } };
        __dtxLastMultiBranLoad?: { refnos: string[] };
      };
      const s = w.__viewerContext?.dimensionSystem.value;
      const id = s?.viewport.getSelection();
      return {
        loaded: w.__dtxLastMultiBranLoad?.refnos ?? [],
        objects: w.__dtxLayer?.getStats().totalObjects ?? 0,
        selected: id,
        focused: s?.viewport.getPipeFocus()?.selected,
        exported: !!id && s?.exportSvg().includes('data-dimension-id="' + id + '"'),
      };
    });
    let selected: string | null = null;
    try {
      await page.goto('/?output_project=AvevaMarineSample&model_source=gen-model-v1&show_refno='
        + refno + '&show_refno_select=0&mbd_refno=' + refno, { waitUntil: 'domcontentloaded' });
      await expect.poll(async () => pending && (await read()).objects > 0, { timeout: 80_000 }).toBe(true);
      const panel = page.getByTestId('mbd-pipes');
      if (!await panel.isVisible()) {
        await page.getByText('视图', { exact: true }).first().click();
        await page.getByRole('button', { name: '尺寸标注' }).first().click();
      }
      await panel.getByTestId('mbd-pipes-toggle').click();
      await panel.getByRole('searchbox').fill(query);
      await panel.locator('[data-pipe="' + refno + '"] button.summary').click();
      const first = panel.locator('[data-pipe-item]').first();
      selected = await first.getAttribute('data-pipe-item');
      expect(selected).toBeTruthy();
      await first.click();
      await expect.poll(read).toMatchObject({ selected, focused: selected, exported: true, loaded: [] });
    } finally {
      release();
    }
    await expect.poll(async () => (await read()).loaded, { timeout: 45_000 }).toContain(refno);
    await page.evaluate(() => new Promise<void>(done => {
      let frames = 0;
      const tick = () => ++frames >= 5 ? done() : requestAnimationFrame(tick);
      requestAnimationFrame(tick);
    }));
    expect(await read()).toMatchObject({ selected, focused: selected, exported: true });
  });
}
