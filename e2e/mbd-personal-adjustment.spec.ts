import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

const base = '/?dtx_demo=primitives&dtx_demo_count=1&model_source=legacy&project_id=mbd-qa&mbd_refno=';
const fixtureRoot = process.env.MBD_GOLDEN_DIR;
const cases = [
  ['equipment-two-walls-floor', 'em4_equi', 'EM4 设备'],
  ['equipment-curved-wall', 'em9_equi', 'EM9 设备'],
  ['support-em4-plate-holes', 'em4_supp', 'EM4 支架'],
  ['support-em9-minimal', 'em9_pipe_supp', 'EM9 仪表管支架'],
  ['support-em9-rack-wall', 'em9_inst_supp', 'EM9 仪表支架'],
  ['civil-stwall-opening', 'civil', '土建结构'],
  ['arch-floor-door-trench', 'arch', '建筑'],
  ['24383_76191', 'em4_pipe', 'EM4 管道'],
  ['24381_145480', 'em9_pipe', 'EM9 仪表管'],
] as const;

function load([name, kind]: typeof cases[number]) {
  const { data } = JSON.parse(readFileSync(resolve(fixtureRoot!, name + '.json'), 'utf8'));
  data.input_refno = data.branch_refno;
  data.subject ??= { noun: 'BRAN', refno: data.branch_refno };
  data.annotation_type ??= kind;
  data.meta.source_version = { dbnum: 1, sesno: 1, databases: [{ dbnum: 1, sesno: 1, db_type: 'DESI' }] };
  return data;
}

async function open(page: Page) {
  await page.getByText('三维查看器', { exact: true }).first().click();
  await page.waitForFunction(() => (window as any).__viewerContext?.dimensionSystem?.value
    ?.externalRegistry.snapshot.records.length > 0);
  const pane = page.locator('[aria-label="个人标注调整"]');
  const tab = page.locator('.dv-tab').getByText('尺寸标注', { exact: true });
  if (!await pane.isVisible()) {
    if (await tab.isVisible()) {
      await tab.click();
    } else {
      await page.getByText('视图', { exact: true }).first().click();
      if (await tab.isVisible()) await tab.click();
      else await page.getByRole('button', { name: '尺寸标注' }).first().click();
    }
  }
  const toggle = pane.locator('button.toggle');
  await expect(toggle).toBeVisible();
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  return pane;
}

test.describe('MBD 九类求解器回放', () => {
  test.skip(!fixtureRoot, '设置 MBD_GOLDEN_DIR 指向 plant-mbd/fixtures/golden');
  test.setTimeout(150_000);
  test('切换九类主体、聚焦并导出同一视口 SVG', async ({ page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', err => errors.push(err.message));
    let current = load(cases[0]);
    await page.route('**/api/mbd/v2/**', route => route.fulfill({ json: current }));
    await page.goto(base + current.branch_refno, { waitUntil: 'domcontentloaded' });
    const pane = await open(page);
    for (const record of cases) {
      current = load(record);
      const id = current.branch_refno;
      if (record !== cases[0]) await page.evaluate(refno => {
        const url = new URL(location.href);
        url.searchParams.set('mbd_refno', refno);
        history.pushState({}, '', url);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }, id);
      await expect(pane.locator('button.toggle')).toContainText(record[2]);
      const count = await page.evaluate(refno => {
        const system = (window as any).__viewerContext.dimensionSystem.value;
        const records = system.externalRegistry.snapshot.records.filter((r: any) => r.mbdSubjectRefno === refno);
        const target = records.find((r: any) => r.chainId) ?? records[0];
        if (target) system.focusExternalDimension(target.id);
        return { external: records.length, personal: system.document.state.records.length };
      }, id);
      expect(count.external).toBeGreaterThan(0);
      expect(count.personal).toBe(0);
      await expect.poll(() => page.evaluate(() =>
        (window as any).__viewerContext.dimensionSystem.value.exportSvg().includes('data-dimension-id'))).toBe(true);
      await page.locator('canvas.viewer').first().screenshot({ path: info.outputPath(record[1] + '.png') });
    }
    expect(errors).toEqual([]);
  });

  test('设备基准、拒绝过期预览、个人存储和导出', async ({ page }, info) => {
    const data = load(cases[0]);
    const requests: any[] = [];
    await page.route('**/api/mbd/v2/**', async route => {
      if (route.request().method() === 'POST') {
        const input = route.request().postDataJSON();
        requests.push(input);
        if (input.wall_refnos?.includes('7_7')) return route.fulfill({ status: 409, json: { code: 'conflict' } });
      }
      await route.fulfill({ json: data });
    });
    await page.goto(base + data.branch_refno, { waitUntil: 'domcontentloaded' });
    const pane = await open(page);
    const action = (name: string) => pane.getByRole('button', { name, exact: true });
    const state = () => page.evaluate(() => {
      const s = (window as any).__viewerContext.dimensionSystem.value;
      return [s.externalRegistry.snapshot.records.filter((r: any) => r.id.endsWith(':personal:note')).length,
        s.document.state.records.length];
    });
    await pane.getByPlaceholder('X, Y, Z').fill('2.1,3.2,1');
    await pane.getByPlaceholder('编号用逗号分隔').fill('9200_21,9200_22');
    await pane.getByPlaceholder('保留自动读数').fill('设备坐标复核');
    await action('应用预览').click();
    await expect.poll(state).toEqual([1, 0]);
    expect(requests[0]).toMatchObject({ base_point_design_m: [2.1, 3.2, 1], wall_refnos: ['9200_21', '9200_22'] });
    await action('撤销').click();
    await expect.poll(state).toEqual([0, 0]);
    await action('重做').click();
    await expect.poll(state).toEqual([1, 0]);
    await action('保存个人调整').click();
    await expect(pane).toContainText('已保存至当前浏览器');
    await pane.getByPlaceholder('编号用逗号分隔').fill('7_7');
    await action('应用预览').click();
    await expect(pane).toContainText('模型版本已变化');
    expect(await state()).toEqual([1, 0]);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await open(page);
    await expect(pane).toContainText('已恢复个人调整');
    await expect(pane.getByPlaceholder('保留自动读数')).toHaveValue('设备坐标复核');
    await page.evaluate(() => (window as any).__viewerContext.dimensionSystem.value.focusExternalDimension('9200_3:locate:ns'));
    await expect.poll(() => page.evaluate(() => (window as any).__viewerContext.dimensionSystem.value
      .exportSvg().includes('9200_3:locate:ns'))).toBe(true);
    const download = page.waitForEvent('download');
    await action('导出 PNG').click();
    const image = await download;
    await image.saveAs(info.outputPath('personal.png'));
    expect(await image.failure()).toBeNull();
    await action('恢复自动').click();
    await expect.poll(state).toEqual([0, 0]);
    await action('保存个人调整').click();
    await expect(pane).toContainText('已保存至当前浏览器');
  });
});

test.describe('支架尺寸核对', () => {
  test.skip(!fixtureRoot, '设置 MBD_GOLDEN_DIR 指向 plant-mbd/fixtures/golden');
  test.setTimeout(100_000);
  test('板孔测点、链段单独查看、角度正视与切换支架', async ({ page }, info) => {
    const plate = load(cases[2]);
    const rack = load(cases[4]);
    await page.route('**/api/mbd/v2/**', route => route.fulfill({ json: {
      items: [plate, rack].map(data => ({ refno: data.subject.refno, ok: true, data })),
    } }));
    await page.goto(base + '9303_1,9205_1', { waitUntil: 'domcontentloaded' });
    const personal = await open(page);
    await personal.locator('button.toggle').click();
    const box = page.getByTestId('mbd-inspection');
    await box.locator('.heading').click();
    const group = (name: string) => box.locator('[data-inspect-group="' + name + '"]');
    const visible = () => page.evaluate(() => (window as any).__viewerContext.dimensionSystem.value
      .externalRegistry.snapshot.visibleRecords.filter((r: any) => r.source === 'mbd')
      .map((r: any) => [r.mbdSubjectRefno, r.mbdFunction, r.id]));
    const detail = page.getByTestId('mbd-measurement-detail');
    await expect(group('二级尺寸')).toContainText('13');
    const all = await visible();
    await group('一级尺寸').click();
    await page.getByTestId('mbd-inspect-visibility').click();
    const partial = await visible();
    expect(partial.length).toBe(all.length - 3);
    expect(partial.filter((r: string[]) => r[0] === '9205_1' && r[1] === '一级尺寸')).toHaveLength(2);
    await group('二级尺寸').click();
    await box.getByRole('searchbox').fill('=9303/11');
    await expect(box.locator('.row').first()).toContainText('9303_11');
    await box.getByRole('searchbox').fill('150');
    await box.locator('.row').last().click();
    await expect(detail).toContainText('同链 2 段');
    await expect(detail).toContainText('0 / 150 / -16');
    await detail.getByText('只看本链').click();
    expect(await visible()).toHaveLength(2);
    await detail.getByText('正视平面').click();
    await expect(detail).toContainText('返回原视角');
    await detail.getByText('返回原视角').click();
    await detail.getByRole('button', { name: '定位第1段' }).click();
    await expect(detail).toContainText('0 / -150 / -16');
    await page.getByTestId('mbd-release-inspection').click();
    expect(await visible()).toEqual(partial);
    await box.getByRole('searchbox').fill('');
    await group('螺栓孔角度').click();
    await box.locator('.row').first().click();
    await expect(detail).toContainText('120°');
    await detail.getByText('只看此项').click();
    await detail.getByText('正视平面').click();
    expect(await visible()).toHaveLength(1);
    await page.screenshot({ path: info.outputPath('bolt-angle.png') });
    await box.locator('select').selectOption('9205_1');
    await expect(box).toContainText('EM9 仪表支架');
    expect(await visible()).toEqual(partial);
    await group('定位尺寸').click();
    await expect(box.locator('.row')).toHaveCount(2);
    await expect(box.locator('.rows')).toContainText('201.5');
    await expect(box.locator('.rows')).toContainText('1500');
    await personal.locator('button.toggle').click();
    await expect(personal.getByLabel('当前标注对象')).toHaveValue('9205_1');
  });
});

test('4 mm 支架板厚正视后仍在视口内，SVG 保留当前项，退出恢复全套', async ({ page }) => {
  const data = JSON.parse(readFileSync(new URL('../src/fixtures/mbd-v2/support-short-plate.json', import.meta.url), 'utf8'));
  await page.route('**/api/mbd/v2/**', route => route.fulfill({ json: data }));
  await page.goto(base + data.branch_refno, { waitUntil: 'domcontentloaded' });
  const personal = await open(page);
  await personal.locator('button.toggle').click();
  const box = page.getByTestId('mbd-inspection');
  await box.locator('.heading').click();
  await box.locator('[data-inspect-group="二级尺寸"]').click();
  await box.locator('.row').first().click();
  const detail = page.getByTestId('mbd-measurement-detail');
  await expect(detail).toContainText('二级尺寸 · 4');
  await expect(detail).toContainText('24383_69044');
  await detail.getByText('只看此项').click();
  await detail.getByText('正视平面').click();
  await expect.poll(() => page.evaluate(([id, other]) => {
    const ctx = (window as any).__viewerContext;
    const s = ctx.dimensionSystem.value;
    const { clientWidth: w, clientHeight: h } = ctx.viewerRef.value.__dtxViewer.canvas;
    const item = s.viewport.getLayouts().find((r: any) => r.dimensionId === id);
    const b = item?.labelBounds;
    const svg = s.exportSvg();
    return !!b && b.width > 0 && b.height > 0 && b.x >= 0 && b.x + b.width <= w
      && b.y >= 0 && b.y + b.height <= h && !item.derived.lodHidden && svg.includes(id) && !svg.includes(other);
  }, [data.primitives[0].id, data.primitives[1].id])).toBe(true);
  await box.locator('.heading').click();
  await expect.poll(() => page.evaluate(() => (window as any).__viewerContext.dimensionSystem.value
    .externalRegistry.snapshot.visibleRecords.filter((r: any) => r.source === 'mbd').length)).toBe(3);
});

test('支架附加长度随主尺寸成组，隐藏主尺寸不留下孤立文字', async ({ page }) => {
  test.skip(!fixtureRoot, '需要 plant-mbd 的工艺支架回归样例');
  const { data } = JSON.parse(readFileSync(resolve(fixtureRoot!, 'support-em4-frame.json'), 'utf8'));
  data.input_refno = data.subject.refno;
  await page.route('**/api/mbd/v2/**', route => route.fulfill({ json: data }));
  await page.goto(base + data.subject.refno, { waitUntil: 'domcontentloaded' });
  const personal = await open(page);
  await personal.locator('button.toggle').click();
  const box = page.getByTestId('mbd-inspection');
  await box.locator('.heading').click();
  await box.locator('[data-inspect-group="一级尺寸"]').click();
  await box.locator('.row').filter({ hasText: '1200' }).first().click();
  const detail = page.getByTestId('mbd-measurement-detail');
  await expect(detail).toContainText('1200 +50');
  await page.getByTestId('mbd-only-chain').click();
  await detail.getByText('正视平面').click();
  await expect.poll(() => page.evaluate(() => {
    const s = (window as any).__viewerContext.dimensionSystem.value;
    const layer = s.viewport.getLayouts().find((l: any) => l.dimensionId === s.viewport.getSelection());
    return layer?.derived.formattedLabel?.replace(/\s+/g, ' ');
  })).toBe('1200 +50');
  await page.getByTestId('mbd-release-inspection').click();
  await page.getByTestId('mbd-inspect-visibility').click();
  await box.locator('[data-inspect-group="调整焊附加长度"]').click();
  await expect(box).toContainText('请先显示所属主尺寸');
  await expect(box.locator('.row').first()).toBeDisabled();
});

test.describe('构件分面与成组核对', () => {
  test.skip(!fixtureRoot, '需要 MBD_GOLDEN_DIR');
  test.setTimeout(120_000);
  test('墙孔分面、房间标高和仪表支架坐标', async ({ page }) => {
    const packages = [cases[5], cases[6], cases[4]].map(load);
    await page.route('**/api/mbd/v2/**', route => route.fulfill({json: {
      items: packages.map(data => ({refno:data.subject.refno,ok:true,data})),
    }}));
    await page.goto(base + packages.map(data => data.subject.refno).join(','),{waitUntil:'domcontentloaded'});
    const personal = await open(page);
    await personal.locator('button.toggle').click();
    const box = page.getByTestId('mbd-inspection');
    await box.locator('.heading').click();
    const find = box.getByRole('searchbox');
    const rows = box.locator('.rows');
    const detail = page.getByTestId('mbd-measurement-detail');
    const svg = () => page.evaluate(() => (window as any).__viewerContext.dimensionSystem.value.exportSvg());
    const ids = () => page.evaluate(() => (window as any).__viewerContext.dimensionSystem.value.externalRegistry
      .snapshot.visibleRecords.filter((r:any) => r.source === 'mbd').map((r:any) => r.id));
    const initial = await ids();
    await box.locator('[data-inspect-group="尺寸标注"]').click();
    await find.fill('=9200/10');
    for (const [side, x] of [['A','2000'],['B','4000']] as const) {
      await box.getByLabel('构件所在面').selectOption(side);
      await expect(rows.locator('.row')).toHaveCount(2);
      await rows.getByText(x,{exact:true}).click();
      await expect(detail).toContainText(side+' 面 X');
      await expect(detail).toContainText('Y · 1500');
      await detail.getByText('正视平面').click();
      await expect.poll(svg).toContain('9200_1:member:9200_10:xdis:'+side);
      await detail.getByText('返回原视角').click();
    }
    await box.getByLabel('核对对象').selectOption('9700_1');
    await expect(rows).toContainText('W01-M1021');
    await expect(rows).toContainText('2000');
    await expect(rows).toContainText('300');
    await find.fill('R101');
    await rows.locator('.row strong').filter({hasText:/^R101$/}).click();
    await expect(detail).toContainText('建筑标高');
    await detail.getByText('只看本房间').click();
    await expect.poll(ids).toHaveLength(7);
    await expect.poll(svg).toContain('9700_1:room:0:0:el:up');
    await page.getByTestId('mbd-release-inspection').click();
    await expect.poll(ids).toEqual(initial);
    await box.getByLabel('核对对象').selectOption('9205_1');
    await find.fill('PE +1000');
    await expect(rows.locator('.row')).toHaveCount(1);
    await rows.locator('.row').click();
    await expect(detail).toContainText('Y +403');
    await expect(detail).toContainText('R50 吊板');
    await detail.getByText('只看安装信息').click();
    await expect.poll(ids).toHaveLength(2);
    await expect.poll(svg).toContain('9205_1:support:coord:1:xyz');
  });
});

test.describe('AMS 楼板与密集支架回放', () => {
  const dir = process.env.MBD_REPLAY_DIR;
  test.skip(!dir, '设置 MBD_REPLAY_DIR 指向本地五库导出目录');
  for (const flat of [false,true]) {
    test('收纳与选择同一房间的标高，退出后恢复 ' + (flat ? '平贴' : '三维'), async ({page},info) => {
      const data = JSON.parse(readFileSync(resolve(dir!,'24381_38695.json'),'utf8'));
      await page.route('**/api/mbd/v2/**',route=>route.fulfill({json:data}));
      await page.setViewportSize({width:1920,height:1080});
      await page.goto(base + data.branch_refno + (flat ? '&mbd_3d=0' : ''),{waitUntil:'domcontentloaded'});
      const personal=await open(page);
      await personal.locator('button.toggle').click();
      const box=page.getByTestId('mbd-inspection');
      await box.locator('.heading').click();
      const fit=box.getByRole('button',{name:'定位整套'});
      await fit.click();
      const stats=()=>page.evaluate(()=>{
        const s=(window as any).__viewerContext.dimensionSystem.value;
        const rows=s.viewport.getLayouts().filter((r:any)=>r.dimensionId.includes(':room:0:0'));
        const svg=s.exportSvg();
        return {count:rows.length,hidden:rows.filter((r:any)=>r.derived.lodHidden).length,
          active:rows.filter((r:any)=>r.primitives.length>0 && svg.includes(r.dimensionId)).length};
      });
      await expect.poll(stats).toEqual({count:7,hidden:6,active:1});
      await box.getByRole('searchbox').fill('R210');
      await expect(box.locator('.rows')).toContainText('已收纳');
      await box.locator('[data-inspect-id$=":room:0:0:el:down"]').click();
      await expect.poll(stats).toEqual({count:7,hidden:0,active:7});
      await expect(page.getByTestId('mbd-related')).toContainText('R210');
      await page.getByTestId('mbd-only-chain').click();
      await expect.poll(stats).toEqual({count:7,hidden:0,active:7});
      await page.screenshot({path:info.outputPath('room.png')});
      await fit.click();
      await expect.poll(stats).toEqual({count:7,hidden:6,active:1});
    });
  }
  test('仅有细节的楼板能从面板恢复读数并导出', async ({page},info) => {
    const data = JSON.parse(readFileSync(resolve(dir!,'24381_37326.json'),'utf8'));
    await page.route('**/api/mbd/v2/**',route=>route.fulfill({json:data}));
    await page.goto(base+data.branch_refno,{waitUntil:'domcontentloaded'});
    const personal = await open(page);
    await personal.locator('button.toggle').click();
    const box = page.getByTestId('mbd-inspection');
    await box.locator('.heading').click();
    await box.getByRole('button',{name:'定位整套'}).click();
    await expect(box).toContainText('当前视距已收纳全部读数');
    const row = box.locator('.rows .row').first();
    const id = await row.getAttribute('data-inspect-id');
    await row.click();
    await expect.poll(()=>page.evaluate(id=>{
      const s=(window as any).__viewerContext.dimensionSystem.value;
      const r=s.viewport.getLayouts().find((x:any)=>x.dimensionId===id);
      return !!(r?.primitives.length && !r.derived.lodHidden && s.exportSvg().includes(id));
    },id)).toBe(true);
    await page.screenshot({path:info.outputPath('recovered.png')});
    await page.evaluate(()=>{
      const url=new URL(location.href);
      url.searchParams.set('mbd_lod','0');
      history.pushState({},'',url);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect.poll(()=>page.evaluate(()=>{
      const s=(window as any).__viewerContext.dimensionSystem.value;
      return s.externalRegistry.snapshot.records.filter((r:any)=>r.source==='mbd'
        && (r.layout.lod || r.layout.floorLabel || r.layout.supportChain)).length;
    })).toBe(0);
  });
  test('一级和二级尺寸均能选回，视口和导出包含同链全部可读段',async({page},info)=>{
    const data=JSON.parse(readFileSync(resolve(dir!,'24383_69936.json'),'utf8'));
    await page.route('**/api/mbd/v2/**',route=>route.fulfill({json:data}));
    await page.goto(base+data.branch_refno,{waitUntil:'domcontentloaded'});
    const personal=await open(page);
    await personal.locator('button.toggle').click();
    const box=page.getByTestId('mbd-inspection');
    await box.locator('.heading').click();
    const fit=box.getByRole('button',{name:'定位整套'});
    for (const kind of ['一级尺寸','二级尺寸']) {
      await fit.click();
      await box.locator('[data-inspect-group="'+kind+'"]').click();
      const row=box.locator('.row').filter({hasText:'已收纳'}).first();
      await expect(row).toBeVisible();
      const id=await row.getAttribute('data-inspect-id');
      const chain=data.primitives.find((r:any)=>r.id===id).chain_id;
      const segments=data.primitives.filter((r:any)=>r.chain_id===chain).map((r:any)=>r.id);
      await row.click();
      await page.getByTestId('mbd-only-chain').click();
      await page.getByTestId('mbd-measurement-detail').getByText('正视平面').click();
      await expect.poll(()=>page.evaluate(ids=>{
        const s=(window as any).__viewerContext.dimensionSystem.value;
        const svg=s.exportSvg();
        const rect=document.querySelector('canvas.viewer')!.getBoundingClientRect();
        return s.viewport.getLayouts().filter((r:any)=>ids.includes(r.dimensionId) && r.primitives.length
          && !r.derived.lodHidden && svg.includes(r.dimensionId) && r.labelBounds.x>=0 && r.labelBounds.y>=0
          && r.labelBounds.x+r.labelBounds.width<=rect.width && r.labelBounds.y+r.labelBounds.height<=rect.height).length;
      },segments)).toBe(segments.length);
      await page.screenshot({path:info.outputPath(kind+'.png')});
      await page.getByTestId('mbd-release-inspection').click();
    }
  });
});

test('平贴管道可逐个选回重叠读数并导出，关闭分级后恢复全部记录', async ({page},info) => {
  const dir = process.env.MBD_REPLAY_DIR;
  test.skip(!dir,'设置 MBD_REPLAY_DIR 指向本地 AMS 标注包');
  test.setTimeout(150_000);
  const data = JSON.parse(readFileSync(resolve(dir!, '24381_145480.json'), 'utf8'));
  await page.route('**/api/mbd/v2/**', route => route.fulfill({json:data}));
  await page.setViewportSize({width:1920,height:1080});
  await page.goto(base+data.branch_refno+'&mbd_3d=0',{waitUntil:'domcontentloaded'});
  const personal = await open(page);
  await personal.locator('button.toggle').click();
  await page.evaluate(refno => (window as any).__viewerContext.dimensionSystem.value.focusMbdSubject(refno), data.branch_refno);
  const snapshot = () => page.evaluate(() => {
    const s = (window as any).__viewerContext.dimensionSystem.value;
    const all = s.externalRegistry.snapshot.records.filter((r:any) => r.source === 'mbd');
    const keys = new Set(all.map((r:any)=>r.id));
    const layouts = s.viewport.getLayouts().filter((r:any) => keys.has(r.dimensionId));
    const hidden = layouts.filter((r:any)=>r.derived.lodHidden==='overlap' && r.derived.formattedLabel.trim());
    return { ids:hidden.map((r:any)=>r.dimensionId).sort(), total:all.length,
      flat:all.filter((r:any)=>r.layout.flatPipe).length, user:s.document.state.records.length };
  });
  await expect.poll(async ()=>(await snapshot()).ids.length).toBeGreaterThan(3);
  await page.waitForTimeout(700);
  const before = await snapshot();
  expect(before.flat).toBe(before.total);
  const errors = await page.evaluate(async ids=>{
    const s=(window as any).__viewerContext.dimensionSystem.value;
    const missing:string[]=[];
    const frame=(id:string|null)=>new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(()=>{ off(); reject(Error('布局未更新')); },4000);
      const off=s.viewport.subscribeLayouts(()=>{ off();clearTimeout(timer);resolve(); });
      s.viewport.setSelection(id);
    });
    for (const id of ids) {
      await frame(id);
      const row=s.viewport.getLayouts().find((x:any)=>x.dimensionId===id);
      const svg=new DOMParser().parseFromString(s.exportSvg(),'image/svg+xml');
      const included=[...svg.querySelectorAll('[data-dimension-id]')].some(e=>e.getAttribute('data-dimension-id')===id);
      if (!row || row.derived.lodHidden || !row.primitives.length || !included) missing.push(id);
    }
    await frame(null);
    return missing;
  },before.ids as string[]);
  console.log('逐项恢复',before.ids.length,'失败',errors.length);
  expect(errors).toEqual([]);
  await expect.poll(snapshot).toEqual(before);
  await page.screenshot({path:info.outputPath('flat-overview.png')});
  const lod=page.getByTestId('mbd-lod-enabled');
  await expect(lod).toBeChecked();
  await lod.uncheck();
  await expect.poll(async()=> (await snapshot()).flat).toBe(0);
  expect(await snapshot()).toMatchObject({total:before.total,user:0});
  await lod.check();
  await expect.poll(snapshot).toEqual(before);
});
