import { expect, test } from '@playwright/test';

test('正对安装角平面后可恢复原相机，尺寸与方向文字不变', async ({ page }) => {
  test.setTimeout(120_000);
  const id = '24381_1:isoline:0:angle:24381_2:0';
  const angle = {
    id, kind: 'angle_dim', sub_kind: 'tilt', text: '89.99°',
    center: [0, 0, 0], normal: [0, 0, 1], x_axis: [1, 0, 0],
    radius: 0.2, start_angle_deg: 0, sweep_angle_deg: 89.99, label_anchor: [0.17, 0.17, 0],
    leg_lines: [
      { from: [0, 0, 0], to: [0.24, 0, 0] },
      { from: [0, 0, 0], to: [0.000042, 0.24, 0] },
    ],
  };
  const notes = [
    { id: id + ':dirtext1', kind: 'aid_text', text: 'X', position: [0.26, 0, 0] },
    { id: id + ':dirtext2', kind: 'aid_text', text: 'Y', position: [0, 0.26, 0] },
  ];
  const payload = {
    version: 'v2', input_refno: '24381_1', branch_refno: '24381_1',
    meta: { geometry_space: 'design_m', notes: [] }, issues: [], primitives: [angle, ...notes],
  };
  await page.route(/\/api\/mbd\/v2\/(?:object|pipe)\//, route => route.fulfill({ json: payload }));
  await page.goto('/?dtx_demo=primitives&dtx_demo_count=1&model_source=legacy&mbd_refno=24381_1');
  await page.getByText('三维查看器', { exact: true }).click();
  await page.getByText('视图', { exact: true }).first().click();
  await page.getByRole('button', { name: '尺寸标注' }).first().click();
  await page.getByTestId('mbd-pipes-toggle').click();
  await page.locator('[data-pipe="24381_1"] button.summary').click();
  const toggle = page.getByTestId('mbd-angle-plane');
  await expect(toggle).toHaveCount(0);
  await page.locator('[data-pipe-item="' + id + '"]').click();
  const readView = () => page.evaluate(ids => {
    const system = (window as any).__viewerContext.dimensionSystem.value;
    const viewer = (window as any).__dtxViewer;
    const frame = system.viewport.getDisplayFrame();
    const svg = system.exportSvg();
    return {
      eye: viewer.camera.position.toArray() as number[],
      target: viewer.controls.target.toArray() as number[],
      alignment: Math.abs(frame.projector.forward[2]),
      selected: system.viewport.getSelection(),
      drawn: ids.every(key => svg.includes('data-dimension-id="' + key + '"')),
    };
  }, payload.primitives.map(p => p.id));
  await expect.poll(async () => (await readView()).drawn).toBe(true);
  const before = await readView();
  expect(before.alignment).toBeLessThan(0.99);
  await expect(toggle).toHaveText('正对角度平面');
  await toggle.click();
  await expect(toggle).toHaveText('返回原视角');
  await expect.poll(async () => (await readView()).alignment).toBeCloseTo(1, 7);
  expect(await readView()).toMatchObject({ selected: id, drawn: true });
  await toggle.click();
  await expect.poll(async () => (await readView()).alignment).toBeCloseTo(before.alignment, 7);
  const restored = await readView();
  for (const key of ['eye', 'target'] as const) {
    restored[key].forEach((value, index) => expect(value).toBeCloseTo(before[key][index]!, 7));
  }
  expect(restored).toMatchObject({ selected: id, drawn: true });
  await page.keyboard.press('Escape');
  await expect(toggle).toHaveCount(0);
});
