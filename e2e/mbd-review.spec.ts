import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

const fixture = JSON.parse(readFileSync(fileURLToPath(
  new URL('../src/fixtures/mbd-v2/envelope-fields.json', import.meta.url),
), 'utf8'));

test('MBD review keeps both members and chain order, retries only failed subjects', async ({ page }) => {
  const requests: string[] = [];
  await page.route(/\/api\/mbd\/v2\//, async route => {
    const name = new URL(route.request().url()).pathname.split('/').pop()!;
    requests.push(name);
    if (name === 'objects') {
      return route.fulfill({ json: { items: [
        { refno: fixture.input_refno, ok: true, data: fixture },
        { refno: '1_2', ok: false, code: 'precondition', status: 422, message: 'failed' },
      ] } });
    }
    return route.fulfill({ json: { ...fixture, input_refno: name } });
  });
  await page.goto('/?dtx_demo=primitives&dtx_demo_count=2&mbd_refno=24383_91813,1_2');
  await page.waitForFunction(() => !!(window as any).__viewerContext?.dimensionSystem?.value);
  await page.getByText('视图', { exact: true }).click();
  await page.getByRole('button', { name: '尺寸标注' }).click();
  const review = page.getByTestId('mbd-review');
  await expect(review).toContainText('失败 1');
  await page.getByTestId('mbd-retry').click();
  await expect(review).toContainText('归并 1');
  expect(requests).toEqual(['objects','1_2']);
  await page.evaluate(() => {
    const system = (window as any).__viewerContext.dimensionSystem.value;
    system.viewport.setSelection(system.externalRegistry.snapshot.records.find((r: any) => r.mbd?.sequence === 0).id);
  });
  const active = page.getByTestId('mbd-active');
  await expect(active).toContainText('24383_91814、24383_91815');
  await active.getByText('查看整链').click();
  await expect(review).toContainText('2 /');
  await active.getByRole('button', { name: /2 · 350/ }).click();
  await expect(active.getByRole('button', { name: /2 · 350/ })).toHaveAttribute('aria-pressed','true');
  await review.getByText('清除筛选').click();
  await review.getByLabel('按标注功能筛选').selectOption('管道信息');
  await expect(review).toContainText('1 /');
  const download = page.waitForEvent('download');
  await review.getByText('导出摘要').click();
  const report = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
  expect(report.filter.category).toBe('管道信息');
  expect(report.records.filter((r: any) => !r.filtered)).toHaveLength(1);
});

test('replays AMS subjects in both presentations, updates on zoom and cleans up every replacement', async ({ page }) => {
  const dir = process.env.MBD_REVIEW_PAYLOAD_DIR;
  test.skip(!dir, 'Requires private payloads from the AMS host sweep');
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  const samples = ['24383_76302', '24381_177376', '24383_69033', '24381_177936',
    '24383_76416', '24381_156667', '17496_118364', '24381_38614'];
  const pipes = ['24381_145018', '24381_145480', '24383_100028', '24383_76191', '24384_26229', '24381_598'];
  const payloads = new Map([...new Set([...samples, ...pipes])].map(id =>
    [id, JSON.parse(readFileSync(dir + '/' + id + '.json', 'utf8'))]));
  expect(new Set(samples.map(id => payloads.get(id).annotation_type)).size).toBe(8);
  await page.route(/\/api\/mbd\/v2\//, async route => {
    if (route.request().method() === 'POST') {
      const ids = route.request().postDataJSON().refnos as string[];
      return route.fulfill({ json: { items: ids.map(refno => ({ refno, ok: true, data: payloads.get(refno) })) } });
    }
    const id = new URL(route.request().url()).pathname.split('/').pop()!;
    return route.fulfill({ json: payloads.get(id) });
  });
  await page.goto('/?dtx_demo=primitives&dtx_demo_count=1');
  await page.waitForFunction(() => !!(window as any).__viewerContext?.dimensionSystem?.value);
  const setInputs = async (ids: string[], flat = false) => {
    await page.evaluate(({ ids, flat }) => {
      const url = new URL(location.href);
      if (ids.length) url.searchParams.set('mbd_refno', ids.join(','));
      else url.searchParams.delete('mbd_refno');
      if (flat) url.searchParams.set('mbd_3d','0');
      else url.searchParams.delete('mbd_3d');
      history.replaceState({}, '', url);
      window.dispatchEvent(new Event('popstate'));
    }, { ids, flat });
    await expect.poll(() => page.evaluate(() => {
      const r = (window as any).__viewerContext.dimensionSystem.value.externalRegistry.snapshot.records;
      return [...new Set(r.filter((row: any) => row.source === 'mbd').map((row: any) => row.mbd.input))].sort();
    })).toEqual([...ids].sort());
  };
  const documentState = () => page.evaluate(() => JSON.stringify(
    (window as any).__viewerContext.dimensionSystem.value.document.state.records,
  ));
  const before = await documentState();
  for (const flat of [false, true]) {
    for (const id of samples) {
      await setInputs([id], flat);
      const count = await page.evaluate(() => {
        const sys = (window as any).__viewerContext.dimensionSystem.value;
        const r = sys.externalRegistry.snapshot.records.filter((row: any) => row.source === 'mbd');
        const target = r.find((row: any) => row.mbd.members.length && row.layout.formattedLabel) ?? r[0];
        window.dispatchEvent(new CustomEvent('mbd-focus', { detail: target.id }));
        sys.viewport.flushProjection();
        return r.length;
      });
      expect(count).toBeGreaterThan(0);
      await page.waitForTimeout(350);
      await expect.poll(() => page.evaluate(() => {
        const sys = (window as any).__viewerContext.dimensionSystem.value;
        const ids = new Set(sys.externalRegistry.snapshot.records.filter((r: any) => r.source === 'mbd').map((r: any) => r.id));
        return sys.viewport.getLayouts().filter((l: any) => ids.has(l.dimensionId) && l.primitives.length > 0).length;
      }), { message: id + (flat ? ' flat' : ' 3d') }).toBeGreaterThan(0);
      await setInputs([]);
    }
  }
  await setInputs(pipes);
  const inspect = async () => page.evaluate(() => {
    const system = (window as any).__viewerContext.dimensionSystem.value;
    const target = system.externalRegistry.snapshot.records.find((r: any) =>
      r.mbd?.input === '24381_145018' && r.mbd.sequence === 0);
    if (!target) throw Error('No first segment');
    window.dispatchEvent(new CustomEvent('mbd-focus', { detail: target.id }));
  });
  await inspect();
  await page.waitForTimeout(650);
  const canvas = page.locator('canvas.viewer').first();
  const box = await canvas.boundingBox();
  if (!box) throw Error('missing viewer');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.evaluate(() => (window as any).__dimensionFrameStats.reset());
  await page.mouse.wheel(0, -300);
  await expect.poll(() => page.evaluate(() => (window as any).__dimensionFrameStats.summary().layoutFrames)).toBeGreaterThan(0);
  await page.waitForTimeout(1200);
  const visible = () => page.evaluate(() => {
    const sys = (window as any).__viewerContext.dimensionSystem.value;
    return sys.viewport.getLayouts().filter((l: any) => l.primitives.length > 0)
      .map((l: any) => l.dimensionId).sort();
  });
  const automatic = await visible();
  expect(automatic.length).toBeGreaterThan(0);
  await page.evaluate(() => {
    const sys = (window as any).__viewerContext.dimensionSystem.value;
    sys.notifyViewerChanged();
    sys.viewport.flushProjection();
  });
  await page.waitForTimeout(400);
  expect(await visible()).toEqual(automatic);
  await setInputs([]);
  expect(await documentState()).toEqual(before);
});

test('filters a multi-owner segment from model selection and restores the full chain', async ({ page }) => {
  await page.route('**/api/mbd/v2/object/*', route => route.fulfill({ json: fixture }));
  await page.goto('/?dtx_demo=primitives&dtx_demo_count=2&mbd_refno=24383_91813');
  await page.waitForFunction(() => !!(window as any).__viewerContext?.dimensionSystem?.value);
  await page.getByText('视图', { exact: true }).click();
  await page.getByRole('button', { name: '尺寸标注' }).click();
  const review = page.getByTestId('mbd-review');
  await expect(review).toContainText('正常 1');
  const setMember = (refno: string | null) => page.evaluate(async (id) => {
    const path = '/src/composables/useSelectionStore.ts';
    const store = await import(/* @vite-ignore */ path);
    store.setGlobalSelectedRefno(id);
  }, refno);
  const visible = () => page.evaluate(() => {
    const sys = (window as any).__viewerContext.dimensionSystem.value;
    return sys.externalRegistry.snapshot.visibleRecords
      .filter((row: any) => row.source === 'mbd').map((row: any) => row.id);
  });
  const initial = await visible();
  expect(initial.length).toBeGreaterThan(2);
  await setMember('24383_91815');
  await review.getByRole('checkbox', { name: '与选中构件相关' }).check();
  await expect.poll(visible).toEqual([fixture.primitives[0].id]);
  await page.evaluate((id: string) => {
    (window as any).__viewerContext.dimensionSystem.value.viewport.setSelection(id);
  }, fixture.primitives[0].id);
  await expect(review.getByTestId('mbd-active')).toContainText('24383_91814、24383_91815');
  await review.getByText('查看整链').click();
  await expect.poll(visible).toEqual(fixture.primitives.slice(0, 2).map((p: { id: string }) => p.id));
  await review.getByText('退出整链').click();
  await expect.poll(visible).toEqual(initial);
  await setMember(null);
  await review.getByRole('checkbox', { name: '与选中构件相关' }).check();
  await expect.poll(visible).toEqual([]);
  await expect(review).toContainText('没有匹配项');
  await review.getByText('清除筛选').click();
  await expect.poll(visible).toEqual(initial);
});

test('isolates branch-level dimensions and explains civil geometry failures in an AMS batch', async ({ page }) => {
  const dir = process.env.MBD_REVIEW_PAYLOAD_DIR;
  test.skip(!dir, 'Requires the private AMS sweep');
  test.setTimeout(125_000);
  const branches = ['24381_104070', '24381_104481'];
  const civil = ['17496_106456', '17496_106500', '17496_117236', '24381_2162', '24381_25747'];
  const inputs = [...branches, ...civil];
  const items = inputs.map(refno => ({
    refno, ok: true, data: JSON.parse(readFileSync(dir + '/' + refno + '.json', 'utf8')),
  }));
  await page.route('**/api/mbd/v2/objects', async route => {
    expect(route.request().postDataJSON().refnos).toEqual(inputs);
    await route.fulfill({ json: { items } });
  });
  await page.goto('/?dtx_demo=primitives&dtx_demo_count=2&mbd_refno=' + inputs.join(','));
  await page.waitForFunction(() => !!(window as any).__viewerContext?.dimensionSystem?.value);
  await page.getByText('视图', { exact: true }).click();
  await page.getByRole('button', { name: '尺寸标注' }).click();
  const review = page.getByTestId('mbd-review');
  await expect(review).toContainText('空包 5');
  await expect(review.getByTestId('mbd-diagnostic-errors')).toContainText('5 个对象含错误诊断');
  const issues = review.getByTestId('mbd-geometry-issues');
  await issues.locator('summary').click();
  await expect(issues.getByRole('listitem')).toHaveCount(5);
  for (const id of civil) await expect(issues).toContainText(id);
  await expect(issues).toContainText('PLOO/LOOP');
  await expect(issues).toContainText('DESP');
  await expect(issues).toContainText('0 个顶点');
  await issues.locator('summary').click();
  const selectBranch = (id: string) => page.evaluate(async refno => {
    const path = '/src/composables/useSelectionStore.ts';
    (await import(/* @vite-ignore */ path)).setGlobalSelectedRefno(refno);
  }, id);
  await selectBranch(branches[0]!);
  await review.getByRole('checkbox', { name: '与选中构件相关' }).check();
  for (const id of branches) {
    await selectBranch(id);
    await expect(review.getByTestId('mbd-branch-matches')).toContainText('1 段');
    await expect.poll(() => page.evaluate(() => {
      const sys = (window as any).__viewerContext.dimensionSystem.value;
      return sys.externalRegistry.snapshot.visibleRecords
        .filter((r: any) => r.mbd?.subjectOnlyBranch).map((r: any) => r.mbd.subject);
    })).toEqual([id]);
    await page.evaluate(() => {
      const sys = (window as any).__viewerContext.dimensionSystem.value;
      const span = sys.externalRegistry.snapshot.visibleRecords.find((r: any) => r.mbd?.subjectOnlyBranch);
      sys.viewport.setSelection(span.id);
    });
    await expect(review.getByTestId('mbd-active')).toContainText(id);
    await expect(review.getByTestId('mbd-branch-only')).toContainText('未声明独立测点构件');
    await expect(review.getByTestId('mbd-missing-members')).toHaveCount(0);
  }
  const saving = page.waitForEvent('download');
  await review.getByText('导出摘要').click();
  const report = JSON.parse(readFileSync(await (await saving).path(), 'utf8'));
  const spans = report.records.filter((r: any) => r.association === 'branch');
  expect(spans).toHaveLength(2);
  expect(spans.every((r: any) => !r.members.length && !r.object)).toBe(true);
  expect(spans.filter((r: any) => !r.filtered).map((r: any) => r.subject)).toEqual([branches[1]]);
  expect(report.sources.filter((source: any) => source.empty)).toHaveLength(5);
});

test('recovers a distant floor without changing filters or manual visibility', async ({ page }) => {
  const dir = process.env.MBD_REVIEW_PAYLOAD_DIR;
  test.skip(!dir, 'Requires the AMS floor payload');
  test.setTimeout(120_000);
  const floor = JSON.parse(readFileSync(dir + '/24381_37326.json', 'utf8'));
  await page.route('**/api/mbd/v2/object/*', route => route.fulfill({ json: floor }));
  await page.setViewportSize({ width: 1440, height: 940 });
  await page.goto('/?dtx_demo=primitives&dtx_demo_count=1&mbd_refno=24381_37326');
  await page.waitForFunction(() => !!(window as any).__viewerContext?.dimensionSystem?.value);
  await page.getByText('视图', { exact: true }).click();
  await page.getByRole('button', { name: '尺寸标注' }).click();
  const review = page.getByTestId('mbd-review');
  await expect(review).toContainText('正常 1');
  const distant = review.getByTestId('mbd-all-hidden-focus');
  await page.evaluate(() => {
    const w = window as any;
    const sys = w.__viewerContext.dimensionSystem.value;
    const record = sys.externalRegistry.snapshot.records.find((r: any) => r.source === 'mbd');
    window.dispatchEvent(new CustomEvent('mbd-focus', { detail: record.id }));
  });
  await page.waitForTimeout(500);
  const stats = () => page.evaluate(() => {
    const sys = (window as any).__viewerContext.dimensionSystem.value;
    const mbd = sys.externalRegistry.snapshot.records.filter((r: any) => r.source === 'mbd');
    const ids = new Set(mbd.map((r: any) => r.id));
    const layouts = sys.viewport.getLayouts().filter((l: any) => ids.has(l.dimensionId));
    return {
      count: mbd.length,
      visible: layouts.filter((l: any) => l.primitives.length > 0).length,
      lod: layouts.filter((l: any) => l.derived.lodHidden).length,
      hidden: [...sys.externalRegistry.snapshot.hiddenIds],
      selected: sys.viewport.getSelection(),
    };
  });
  await expect.poll(async () => (await stats()).visible).toBeGreaterThan(0);
  const start = await stats();
  await page.evaluate(() => {
    const w = window as any;
    const view = w.__dtxViewer;
    const { camera, controls } = view;
    const vec = camera.position.clone().sub(controls.target);
    camera.position.copy(controls.target).addScaledVector(vec.normalize(), 5000);
    if (camera.isOrthographicCamera) camera.zoom = 0.001;
    camera.far = Math.max(camera.far, 20000);
    camera.updateProjectionMatrix();
    controls.update();
    camera.updateMatrixWorld(true);
    const sys = w.__viewerContext.dimensionSystem.value;
    sys.notifyViewerChanged();
    sys.viewport.flushProjection();
  });
  await page.waitForTimeout(650);
  console.log('distant floor', await stats());
  await expect(distant).toBeVisible();
  const far = await stats();
  expect(far.count).toBe(start.count);
  expect(far.lod).toBe(far.count);
  expect(far.visible).toBe(0);
  await distant.getByRole('button', { name: '对焦第一条' }).click();
  await expect.poll(async () => (await stats()).visible).toBeGreaterThan(0);
  await expect(distant).toHaveCount(0);
  const after = await stats();
  console.log('focused floor', after);
  expect(after.count).toBe(far.count);
  expect(after.hidden).toEqual(far.hidden);
  expect(after.selected).toBeTruthy();
  expect(new URL(page.url()).searchParams.has('mbd_lod')).toBe(false);
  await expect(review.getByTestId('mbd-active')).toBeVisible();
});

test('isolates latest annotations in split comparison, including a late response after clearing the selection', async ({ page }) => {
  const id = fixture.input_refno.replace('/', '_');
  let requests = 0;
  let release!: () => void;
  const delay = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/mbd/v2/object/*', async route => {
    const refno = new URL(route.request().url()).pathname.split('/').pop()!;
    requests++;
    if (refno !== id) await delay;
    await route.fulfill({ json: { ...fixture, input_refno: refno } }).catch(() => {});
  });
  await page.goto('/?dtx_demo=primitives&dtx_demo_count=2&mbd_refno=' + id);
  await page.waitForFunction(() => !!(window as any).__viewerContext?.dimensionSystem?.value);
  await page.getByText('视图', { exact: true }).click();
  await page.getByRole('button', { name: '尺寸标注' }).click();
  const review = page.getByTestId('mbd-review');
  await expect(review).toContainText('正常 1');
  const state = () => page.evaluate(() => {
    const w = window as any;
    const sys = w.__viewerContext.dimensionSystem.value;
    return { count: sys.externalRegistry.snapshot.records.filter((r: any) => r.mbd).length,
      active: sys.viewport.getSelection(), comparing: w.__viewerContext.modelUnitCompareActive.value };
  });
  const before = await state();
  expect(before.count).toBeGreaterThan(0);
  const change = (input: string) => page.evaluate(refno => {
    const url = new URL(location.href);
    url.searchParams.set('mbd_refno', refno);
    history.replaceState({}, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, input);
  await page.evaluate(() => {
    const sys = (window as any).__viewerContext.dimensionSystem.value;
    sys.viewport.setSelection(sys.externalRegistry.snapshot.records.find((r: any) => r.mbd).id);
  });
  await expect(page.getByTestId('mbd-active')).toBeVisible();
  await change('1_23');
  await expect.poll(() => requests).toBe(2);
  await page.evaluate(() => {
    // The controller accepts empty sides for deleted units. Only the view transition is exercised here.
    const side = (sesno: number) => ({ version: { dbnum: 7999, unitRefno: '24383_91813',
      unitNoun: 'BRAN', sesno, impactKind: 'tombstone' }, sesno, refnos: [], entries: new Map() });
    window.dispatchEvent(new CustomEvent('plant3d:model-unit-version-compare', { cancelable: true, detail: {
      action: 'open', dbnum: 7999, unitRefno: '24383_91813', before: side(1), after: side(2),
      refnos: [], rows: [], viewMode: 'split',
    } }));
  });
  await expect(review).toContainText('已暂停当前 MBD');
  await expect.poll(state).toEqual({ count: 0, active: null, comparing: true });
  release();
  await change(id);
  await page.evaluate(() => {
    for (const side of ['before', 'after']) {
      window.dispatchEvent(new CustomEvent('plant3d:model-unit-version-compare', { detail: { action: 'set-side', side } }));
    }
  });
  expect(await state()).toEqual({ count: 0, active: null, comparing: true });
  expect(requests).toBe(2);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('plant3d:model-unit-version-compare',
    { detail: { action: 'close' } })));
  await expect.poll(state).toEqual(before);
  expect(requests).toBe(3);
  await expect(page.getByTestId('mbd-active')).toHaveCount(0);
});
