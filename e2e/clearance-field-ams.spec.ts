import { readFile } from 'node:fs/promises';

import { expect, test, type Page } from '@playwright/test';

test.skip(process.env.PIPE_DISTANCE_LIVE_AMS !== '1', '需要本机 AMS 及三维标注服务');
test.use({ viewport: { width: 1620, height: 990 }, locale: 'zh-CN', video: 'off' });
test.setTimeout(180_000);

async function loadModel(page: Page, ids: string, mbd = '') {
  await page.goto('/?output_project=AvevaMarineSample&model_source=gen-model-v1&show_refno=' + ids
    + '&show_refno_select=0' + (mbd ? '&mbd_refno=' + mbd : ''), {waitUntil:'domcontentloaded'});
  await page.waitForFunction(() => {
    const app = window as Window & { __viewerContext?: {dimensionSystem?: {value?: unknown}} };
    return !!app.__viewerContext?.dimensionSystem?.value;
  }, null, {timeout:60_000});
}

test('AMS 组合套管只按实际贯穿范围核实共孔管对', async ({page}, info) => {
  await loadModel(page, '24381_104659,24381_104073,17496_116731','24381_104659');
  const toggle = page.getByTestId('mbd-pipes-toggle');
  if (!await toggle.isVisible()) {
    await page.getByText('视图', {exact:true}).first().click();
    await page.getByRole('button',{name:'尺寸标注'}).first().click();
  }
  await expect(toggle).toBeVisible({timeout:55_000});
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  const branch = page.locator('[data-pipe="24381_104659"] .branch .summary').first();
  if (await branch.getAttribute('aria-expanded') !== 'true') await branch.click();
  await page.getByTestId('sleeve-check').click();
  await expect(page.locator('[data-sleeve*="17496_138000"]').first()).toContainText('70.19 mm',{timeout:75_000});
  const box=page.getByTestId('passage-insulation');
  const peer=box.getByTestId('shared-branch');
  await peer.fill('24381_104073');
  await peer.press('Tab');
  await expect(box).toContainText('共孔管间下界 20.43 mm',{timeout:30_000});
  await expect(box).toContainText('未贯穿套管全长');
  await box.screenshot({path:info.outputPath('shared-panel.png')});
  await box.getByTestId('check-extensions').click();
  await expect(box).toContainText('整件网格净距 26.56 mm',{timeout:40_000});
  await expect(box).toContainText('整件网格净距 24.47 mm');
  await expect(box).toContainText('整件网格净距 15.25 mm');
  await expect(box).toContainText('外伸段');
  await expect(box).toContainText('共孔之外');
  await box.locator('[data-insulated-result^="extension:"]').nth(1).scrollIntoViewIfNeeded();
  await box.screenshot({path:info.outputPath('extension.png')});
  await page.getByTestId('sleeve-insulation').fill('10');
  await expect(box).toContainText('共孔管间下界 0.43 mm',{timeout:30_000});
  await expect(box).toContainText('同处裸管 20.43 mm');
  await box.screenshot({path:info.outputPath('shared-manual.png')});
  await expect(box.locator('[data-insulated-result^="extension:"]')).toHaveCount(0);
  await box.getByTestId('check-extensions').click();
  await expect(box).toContainText('外伸复核外扩下界 16.56 mm',{timeout:40_000});
  await expect(box).toContainText('外伸复核外扩下界 -4.75 mm');
  await box.locator('[data-insulated-result^="extension:"]').last().scrollIntoViewIfNeeded();
  await box.screenshot({path:info.outputPath('extension-manual.png')});
});

test('AMS 独立保温实体保留同版来源并拦截再次外扩', async ({page},info) => {
  await loadModel(page,'24381_109889,24381_109900');
  await page.locator('[data-ribbon-tab="measurement"]:visible').first().click();
  await page.locator('[data-command="panel.pipeDistance"]:visible').first().click();
  const panel=page.getByTestId('insulation-panel').first();
  await panel.locator('summary').first().click();
  for(const mode of ['mesh','coating']){
    await panel.getByTestId('insulation-mode').selectOption(mode);
    await panel.getByTestId('insulation-mesh-source').fill('24381_109889');
    await panel.getByTestId('insulation-mesh-target').fill('24381_109900');
    await panel.getByTestId('insulation-run').click();
    if(mode==='mesh'){
      await expect(panel).toContainText('指定实体净距 4501.00 mm',{timeout:35_000});
      await panel.getByText('计算来源',{exact:true}).first().click();
      await expect(panel).toContainText('属主 24381_109881 7997@74');
      await panel.screenshot({path:info.outputPath('mesh-panel.png')});
    }else{
      await expect(panel).toContainText('避免重复扣减',{timeout:35_000});
      await expect(panel.locator('[data-insulated-result]')).toHaveCount(0);
    }
  }
});

test('AMS 折线绕行和中途接触的 JSON 证据与面板一致', async ({page}, info) => {
  test.skip(process.env.CLEARANCE_PATH_LIVE_AMS !== '1','需要路径试算接口');
  const bridge=process.env.CLEARANCE_PATH_TEST_BASE;
  if(bridge){
    const endpoint=new URL(bridge);
    if(!['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname)) throw new Error('路径验证仅用于本机只读测试服务');
    await page.route('**/api/v1/spatial/clearance-preview*',async route=>{
      const req=route.request();
      const res=await page.request.post(new URL(new URL(req.url()).pathname,endpoint).toString(),
        {data:req.postDataJSON(),timeout:90000});
      await route.fulfill({response:res});
    });
  }
  await loadModel(page,'24381_146830,24381_146810');
  await page.waitForFunction(() => {
    const scene = window as Window & { __dtxLayer?: {getStats(): {totalObjects:number}} };
    return (scene.__dtxLayer?.getStats().totalObjects ?? 0) >= 15;
  }, null, {timeout:60_000});
  await page.locator('[data-ribbon-tab="measurement"]:visible').first().click();
  await page.locator('[data-command="access.preview"]:visible').first().click();
  const preview=page.locator('section.preview');
  await preview.locator('textarea').nth(0).fill('24381_146830');
  await preview.locator('textarea').nth(1).fill('24381_146810');
  const x=preview.locator('input[type=number]').nth(1);
  await preview.locator('details.route summary').click();
  await x.fill('225');
  await x.press('Enter');
  await expect(preview).toContainText('调整后',{timeout:50_000});
  const via=preview.getByLabel('中间位移');
  await via.fill('0,0,100\n225,0,100');
  const run=preview.getByTestId('preview-route'),result=preview.getByTestId('route-result');
  await expect(run).toBeEnabled();
  const safeResponse=page.waitForResponse(r=>r.url().includes('/spatial/clearance-preview') &&
    Array.isArray(r.request().postDataJSON()?.path_via_mm),{timeout:90_000});
  await run.click();
  expect((await safeResponse).status()).toBe(200);
  await expect(result).toContainText('425.00 mm',{timeout:15_000});
  await expect(result).toContainText('183.98 mm');
  await expect(result).toContainText('184.49 mm');
  await result.getByRole('button',{name:'查看终点'}).click();
  await expect(result).toContainText('225.00 / 0.00 / 0.00');
  await expect(preview).toContainText('青色为平移副本',{timeout:30_000});
  await page.screenshot({path:info.outputPath('path-safe.png')});
  await x.fill('0');
  await x.press('Enter');
  await expect(preview).toContainText('调整后',{timeout:50_000});
  await via.fill('0,0,-200');
  await run.click();
  await expect(result).toContainText('已检出接触',{timeout:90_000});
  await expect(result).toContainText('400.00 mm');
  await expect(preview).toContainText('青色为平移副本',{timeout:30_000});
  await result.getByRole('button',{name:'定位接触'}).click();
  const [file]=await Promise.all([page.waitForEvent('download'),preview.getByTestId('path-export').click()]);
  const path=info.outputPath('path-export.json');
  await file.saveAs(path);
  const evidence=JSON.parse(await readFile(path,'utf8')).result;
  expect(evidence.before.distance_mm).toBeCloseTo(184.4945,2);
  expect(evidence.after).toEqual(evidence.before);
  expect(evidence.path.status).toBe('contact');
  expect(evidence.path.first_hit.intersects).toBe(true);
  expect(evidence.path.first_hit.travel_mm).toBeGreaterThan(180);
  expect(evidence.path.first_hit.travel_mm).toBeLessThan(200);
  expect(evidence.path.first_possible_mm).toBeLessThanOrEqual(evidence.path.first_hit.travel_mm);
  await page.screenshot({path:info.outputPath('path-contact.png')});
  await via.fill('0,0,0');
  await run.click();
  await expect(preview).toContainText('不可重复');
  await expect(result).toHaveCount(0);
  await preview.getByRole('button',{name:'重置',exact:true}).click();
  await expect(via).toHaveValue('');
  await preview.getByTestId('use-rotation').check();
  await preview.getByLabel('旋转中心',{exact:true}).fill('7842,10980,24130');
  await preview.getByLabel('旋转轴方向').fill('1,0,0');
  await preview.getByLabel('累计角度',{exact:true}).fill('360');
  await run.click();
  await expect(result).toContainText('材料点行程上界',{timeout:90_000});
  await expect(preview).toContainText('青色为旋转移位副本',{timeout:30_000});
  await result.getByRole('button',{name:'查看终点'}).click();
  await expect(result).toContainText('360.000°');
  await result.getByRole('button',{name:'定位可能接触'}).click();
  await expect(result).toContainText(/当前角度 5\.5/);
  await result.getByRole('button',{name:'定位最小值'}).click();
  await expect(result).toContainText(/当前角度 5\.60/);
  const [motion]=await Promise.all([page.waitForEvent('download'),preview.getByTestId('path-export').click()]);
  const rotationPath=info.outputPath('rotation.json');
  await motion.saveAs(rotationPath);
  const swing=JSON.parse(await readFile(rotationPath,'utf8')).result;
  expect(swing.path.method).toBe('mesh-rigid-bounds');
  expect(swing.path.rotation.angles_deg).toEqual([360]);
  expect(swing.path.translation_mm).toBe(0);
  expect(swing.before).toEqual(swing.after);
  expect(swing.path.status).toBe('contact');
  expect(swing.path.first_hit.angle_deg).toBeGreaterThan(0);
  expect(swing.path.first_hit.angle_deg).toBeLessThan(360);
  await result.scrollIntoViewIfNeeded();
  await page.screenshot({path:info.outputPath('rotation.png')});
  await preview.getByLabel('旋转轴方向').fill('0,0,0');
  await run.click();
  await expect(preview).toContainText('方向不能为零');
  await expect(result).toHaveCount(0);
});
