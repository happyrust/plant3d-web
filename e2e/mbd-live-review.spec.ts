import { readFileSync } from 'node:fs';

import { expect, test, type Page } from '@playwright/test';

const backend = process.env.MBD_LIVE;
const project = process.env.MBD_LIVE_PROJECT;
const samples = [
  ['24383_76302', 'em4_pipe'], ['24383_69033', 'em4_supp'], ['24383_76416', 'em4_equi'],
  ['24381_177376', 'em9_pipe'], ['24381_177936', 'em9_pipe_supp'], ['24381_156667', 'em9_equi'],
  ['17496_118364', 'civil'], ['24381_38614', 'arch'], ['24381_37326', 'arch'],
] as const;

async function openPanel(page: Page) {
  await page.getByText('视图', { exact: true }).click();
  await page.getByRole('button', { name: '尺寸标注', exact: true }).click();
  await expect(page.getByTestId('mbd-review')).toContainText('正常 1');
}

async function selected(page: Page) {
  return page.evaluate(() => [...(window as any).__xeokitViewer.scene.selectedObjectIds].sort());
}

async function show(page: Page, ids: string, geometry = ids) {
  const params = new URLSearchParams({
    output_project: project!, show_refno: geometry, show_refno_select: '0', mbd_refno: ids,
    gm_backend: backend!, mbdBackend: backend!,
  });
  await page.goto('/?' + params, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => {
    const w = window as any;
    return w.__viewerContext?.dimensionSystem?.value?.externalRegistry.snapshot.records.some((r: any) => r.mbd)
      && w.__dtxLayer?.getStats()?.compiled && w.__dtxLayer.getStats().totalObjects > 0
      && w.__dtxLastMultiBranLoad;
  }, null, { timeout: 65_000 });
}

async function pointOn(page: Page, id: string) {
  return page.evaluate(target => {
    const sys = (window as any).__viewerContext.dimensionSystem.value;
    sys.viewport.flushProjection();
    const canvas = document.querySelector('canvas.viewer')!;
    const box = canvas.getBoundingClientRect();
    const layout = sys.viewport.getLayouts().find((l: any) => l.dimensionId === target);
    for (const region of layout?.hitRegions ?? []) {
      for (const t of [0.5, 0.25, 0.75]) {
        const x = region.kind === 'rect' ? region.rect.x + t * region.rect.width : region.from[0] * t + region.to[0] * (1 - t);
        const y = region.kind === 'rect' ? region.rect.y + region.rect.height / 2 : region.from[1] * t + region.to[1] * (1 - t);
        if (document.elementFromPoint(box.left + x, box.top + y) === canvas
          && sys.viewport.hitTest([x, y], 6)?.dimensionId === target) return { x: box.left + x, y: box.top + y };
      }
    }
    return null;
  }, id);
}

const pipes = ['24381_145018', '24381_145480', '24383_100028', '24383_76191', '24384_26229', '24381_598'];
const replaceQuery = async (page: Page, values: { mbd_refno?: string; show_refno?: string; mbd_3d?: string }) =>
  page.evaluate(params => {
    const url = new URL(location.href);
    for (const [name, value] of Object.entries(params)) {
      if (value) url.searchParams.set(name, value);
      else url.searchParams.delete(name);
    }
    history.replaceState({}, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, values);
const recordsInScene = (page: Page) => page.evaluate(() => {
  const system = (window as any).__viewerContext.dimensionSystem.value;
  return system.externalRegistry.snapshot.records.filter((r: any) => r.mbd).map((r: any) => r.id);
});

test.describe('AMS 实模与只读标注', () => {
  test.skip(!backend || !project, '需要隔离的 AMS 本地 RocksDB 服务和明确的工程名');
  test.beforeEach(async ({ request }) => {
    const origin = new URL(backend!);
    expect(['localhost', '127.0.0.1', '[::1]']).toContain(origin.hostname);
    expect(origin.origin).toBe(backend);
    expect(process.env.VITE_GEN_MODEL_V1_PROXY_TARGET).toBe(backend);
    const health = await request.get(backend + '/api/v1/health');
    expect(health.ok()).toBe(true);
    expect(await health.json()).toMatchObject({ project, status: 'ok', sul_db: { medium: 'rocksdb' } });
  });

  for (const [id, type] of samples) {
    test(id + ' ' + type + ' 只高亮关联几何并还原原选择', async ({ page, request }, testInfo) => {
      await page.setViewportSize({ width: 1500, height: 960 });
      const failures: string[] = [];
      const meshFallback: string[] = [];
      page.on('pageerror', error => failures.push(error.name));
      page.on('request', req => {
        if (new URL(req.url()).pathname.endsWith('/model/generate')) failures.push('unexpected generation');
      });
      page.on('response', res => {
        const url = new URL(res.url());
        if (res.status() < 400 || !url.pathname.startsWith('/api/')) return;
        if (res.status() === 401 && ['/api/users', '/api/users/reviewers'].includes(url.pathname)) return;
        if (res.status() === 404 && url.pathname.includes('/meshes/') && url.searchParams.get('lod') === '1') {
          meshFallback.push(url.pathname);
        } else failures.push(res.status() + ' ' + url.pathname.split('/').slice(0, 4).join('/'));
      });
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        return ['data:', 'blob:'].includes(url.protocol) || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
          ? route.continue() : route.abort();
      });
      const response = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/mbd/v2/object/' + id));
      const model = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/model/records') && r.request().method() === 'POST');
      await show(page, id);
      const data = await (await response).json();
      const records = await (await model).json();
      const { dbnum, sesno } = data.meta.source_version;
      expect(data.input_refno.replace('/', '_')).toBe(id);
      expect(data.annotation_type).toBe(type);
      expect(records).toMatchObject({ dbnum, complete: true, durable: true, model_source: 'database', truncated: false });
      expect(records.items.length).toBeGreaterThan(0);
      const status = await request.get(backend + '/api/v1/dbnums');
      const watermarks = (await status.json()).dbnums.find((r: any) => r.dbnum === dbnum);
      expect(sesno).toBeGreaterThan(0);
      expect(watermarks).toMatchObject({
        file_latest_sesno: sesno, applied_sesno: sesno, model_sesno: sesno, model_verdict: 'in_sync',
      });
      const state = await request.get(backend + '/api/v1/node/model-status?refno=' + id);
      expect(state.ok()).toBe(true);
      const node = await state.json();
      expect(node.refno.replace('/', '_')).toBe(id);
      expect(node).toMatchObject({
        dbnum, verdict: 'latest', generated_at: { sesno_min: sesno, sesno_max: sesno },
        units: { missing: 0, failed: 0, lagging: 0 },
      });
      expect(node.units.generated).toBeGreaterThan(0);
      expect(node.units.generated).toBe(node.units.total);
      await openPanel(page);
      expect(records.generation_root.replace('/', '_')).toBe(id);
      const initial = await page.evaluate((subject) => {
        const w = window as any;
        const system = w.__viewerContext.dimensionSystem.value;
        const rows = system.externalRegistry.snapshot.records.filter((r: any) => r.mbd?.subject === subject);
        const scene = w.__xeokitViewer.scene;
        const all = scene.getSubtreeRefnos([subject]).filter((m: string) => scene.getAABB([m]));
        const candidate = (r: any) => r.mbd.members.length && r.mbd.members.every((m: string) => scene.getSubtreeAABB([m]));
        const found = subject === '24381_37326'
          ? rows.find((r: any) => r.mbd.sequence === 0 && r.mbd.object === '24381_37327')
          : rows.find((r: any) => candidate(r) && r.mbd.members.length > 1 && r.mbd.sequence != null)
            ?? rows.find(candidate);
        if (!found) return { count: rows.length, all, objects: w.__dtxLayer.getStats().totalObjects };
        const info = found.mbd;
        const targets = new Set<string>();
        for (const member of info.members) {
          if (scene.getAABB([member])) targets.add(member);
          else if (member === subject && (!info.object || info.object === subject)) {
            for (const child of all) targets.add(child);
          }
        }
        const previous = all.find((m: string) => !targets.has(m)) ?? (targets.size > 1 ? all[0] : undefined);
        if (previous) scene.setObjectsSelected([previous], true);
        window.dispatchEvent(new CustomEvent('mbd-focus', { detail: found.id }));
        return { count: rows.length, objects: w.__dtxLayer.getStats().totalObjects, all, id: found.id,
          members: info.members as string[], targets: [...targets], previous: [...scene.selectedObjectIds].sort(),
          resolvedOwner: info.members.length === 1 && info.members[0] === subject && !scene.getAABB([subject]) };
      }, id);
      console.log('AMS', id, type, dbnum, sesno, records.items.length, initial.count, initial.objects,
        initial.all.length, initial.id, initial.members, initial.targets?.length, meshFallback.length);
      expect(initial.count).toBeGreaterThan(0);
      expect(initial.objects).toBeGreaterThan(0);
      expect(initial.all.sort()).toEqual([...new Set(records.items.map((r: any) => r.refno))].sort());
      expect(initial.id).toBeTruthy();
      expect(initial.targets!.length).toBeGreaterThan(0);
      if (id === '24383_69033') expect(initial.targets).toEqual(['24383_69044']);
      if (id === '24383_76416') {
        expect(initial.resolvedOwner).toBe(true);
        expect(initial.targets!.length).toBeGreaterThan(1);
        expect(initial.targets!.sort()).toEqual(initial.all);
      }
      if (id === '24383_76302') expect(initial.targets!.length).toBeGreaterThan(1);
      await expect.poll(() => pointOn(page, initial.id!), { timeout: 8000 }).not.toBeNull();
      // Wait for the camera and the dock width to settle before using the canvas coordinates.
      await page.evaluate(async () => {
        const viewer = (window as any).__dtxViewer;
        let last = '';
        let stable = 0;
        for (let i = 0; i < 120 && stable < 5; i++) {
          await new Promise(requestAnimationFrame);
          const key = [viewer.camera.position.toArray(), viewer.controls.target.toArray(),
            document.querySelector('canvas.viewer')!.getBoundingClientRect().width].join(',');
          stable = key === last ? stable + 1 : 0;
          last = key;
        }
      });
      const point = await pointOn(page, initial.id!);
      expect(point).not.toBeNull();
      await page.mouse.click(point!.x, point!.y);
      const active = page.getByTestId('mbd-active');
      await expect(active).toBeVisible();
      expect(await page.evaluate(() => (window as any).__viewerContext.dimensionSystem.value.viewport.getSelection()))
        .toBe(initial.id);
      for (const member of initial.members!) await expect(active).toContainText(member);
      if (id === '24381_37326') {
        // This floor was baked as one object. Its individual members have no loaded meshes.
        expect(initial.members).toEqual(['24381_37327', '24381_37326']);
        expect(initial.targets).toEqual(['24381_37326']);
        expect(records.items.map((r: any) => r.refno)).toEqual(['24381_37326']);
        await expect(page.getByTestId('mbd-missing-members')).toHaveText('未加载 24381_37327');
      } else {
        await expect(page.getByTestId('mbd-missing-members')).toHaveCount(0);
      }
      await expect(page.getByTestId('mbd-owner-geometry')).toHaveCount(initial.resolvedOwner ? 1 : 0);
      const expected = [...new Set([...initial.previous!, ...initial.targets!])].sort();
      await expect.poll(() => selected(page)).toEqual(expected);
      await active.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath(id + '.png') });
      const download = page.waitForEvent('download');
      await page.getByTestId('mbd-review').getByText('导出摘要').click();
      const summary = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
      expect(summary.records.find((r: any) => r.id === initial.id).members).toEqual(initial.members);
      await page.evaluate(() => {
        const url = new URL(location.href);
        url.searchParams.delete('mbd_refno');
        history.replaceState({}, '', url);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await expect(active).toHaveCount(0);
      await expect.poll(() => selected(page)).toEqual(initial.previous);
      for (const path of new Set(meshFallback)) {
        const original = await request.get(backend + path);
        expect(original.ok()).toBe(true);
        expect((await original.body()).length).toBeGreaterThan(0);
        await original.dispose();
      }
      expect(failures).toEqual([]);
    });
  }

  test('装卸设备时保持标注，子件延迟到达与撤下后重新解析', async ({ page }) => {
    const id = '24383_76416';
    await show(page, id, '24383_69033');
    await openPanel(page);
    await page.evaluate(subject => {
      const sys = (window as any).__viewerContext.dimensionSystem.value;
      const record = sys.externalRegistry.snapshot.records.find((r: any) => r.mbd?.object === subject);
      sys.viewport.setSelection(record.id);
    }, id);
    const missing = page.getByTestId('mbd-missing-members');
    await expect(missing).toContainText(id);
    expect(await selected(page)).toEqual([]);
    await replaceQuery(page, { show_refno: id });
    await expect(page.getByTestId('mbd-owner-geometry')).toContainText(id, { timeout: 30_000 });
    await expect(missing).toHaveCount(0);
    const meshes = await page.evaluate(subject => {
      const scene = (window as any).__xeokitViewer.scene;
      return scene.getSubtreeRefnos([subject]).filter((m: string) => !!scene.getAABB([m])).sort();
    }, id);
    expect(meshes.length).toBeGreaterThan(1);
    await expect.poll(() => selected(page)).toEqual(meshes);
    await replaceQuery(page, { show_refno: '' });
    await expect(missing).toContainText(id, { timeout: 20_000 });
    await expect.poll(() => selected(page)).toEqual([]);
    await expect(page.getByTestId('mbd-owner-geometry')).toHaveCount(0);
  });

  test('六支管跨库同屏，滚轮、视图与十轮增删', async ({ page }) => {
    test.setTimeout(230_000);
    const ids = pipes.join(',');
    await page.setViewportSize({ width: 1280, height: 720 });
    await show(page, ids);
    await expect.poll(() => page.evaluate(() => {
      const w = window as any;
      const sys = w.__viewerContext.dimensionSystem.value;
      return [...new Set(sys.externalRegistry.snapshot.records.filter((r: any) => r.mbd).map((r: any) => r.mbd.input))].sort();
    })).toEqual([...pipes].sort());
    const info = await page.evaluate(branches => {
      const w = window as any;
      const scene = w.__xeokitViewer.scene;
      const groups = w.__dtxLastMultiBranLoad;
      const sys = w.__viewerContext.dimensionSystem.value;
      const target = sys.externalRegistry.snapshot.records.find((r: any) => r.mbd?.input === branches[0] && r.mbd.sequence === 0);
      window.dispatchEvent(new CustomEvent('mbd-focus', { detail: target.id }));
      return { dbs: groups.succeeded.map((u: any) => u.dbno).sort(), failed: groups.failures.length,
        objects: w.__dtxLayer.getStats().totalObjects, sizes: branches.map(id => scene.getSubtreeRefnos([id]).length) };
    }, pipes);
    console.log('six', info);
    expect(info.dbs).toEqual([7997, 7999, 8000]);
    expect(info.failed).toBe(0);
    expect(info.sizes.every(n => n > 0)).toBe(true);
    const idsBefore = await recordsInScene(page);
    const box = await page.locator('canvas.viewer').first().boundingBox();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.evaluate(() => (window as any).__dimensionFrameStats.reset());
    await page.mouse.wheel(0, -260);
    await expect.poll(() => page.evaluate(() => (window as any).__dimensionFrameStats.summary().layoutFrames)).toBeGreaterThan(0);
    const visible = () => page.evaluate(() => {
      const sys = (window as any).__viewerContext.dimensionSystem.value;
      const ids = new Set(sys.externalRegistry.snapshot.records.filter((r: any) => r.mbd).map((r: any) => r.id));
      return sys.viewport.getLayouts().filter((l: any) => ids.has(l.dimensionId) && l.primitives.length).map((l: any) => l.dimensionId).sort();
    });
    await page.waitForTimeout(1500);
    const after = await visible();
    expect(after.length).toBeGreaterThan(0);
    await page.evaluate(() => {
      const sys = (window as any).__viewerContext.dimensionSystem.value;
      sys.notifyViewerChanged();
      sys.viewport.flushProjection();
    });
    expect(await visible()).toEqual(after);
    const measure = () => page.evaluate(() => {
      const system = (window as any).__viewerContext.dimensionSystem.value;
      const registry = system.externalRegistry;
      return { registryListeners: registry.listeners.size, hidden: registry.snapshot.hiddenIds.size,
        viewportListeners: system.viewport.selectionListeners?.size, objects: (window as any).__dtxLayer.getStats().totalObjects };
    });
    const baseline = await measure();
    expect(baseline.registryListeners).toBeGreaterThan(0);
    expect(baseline.viewportListeners).toBeGreaterThan(0);
    for (let i = 0; i < 10; i++) {
      await replaceQuery(page, { mbd_refno: '' });
      await expect.poll(() => recordsInScene(page)).toEqual([]);
      await replaceQuery(page, { mbd_refno: pipes[0] });
      await expect.poll(() => recordsInScene(page).then(rows => rows.length)).toBeGreaterThan(0);
      await replaceQuery(page, { mbd_refno: ids });
      await expect.poll(() => recordsInScene(page)).toEqual(idsBefore);
      expect(await measure()).toEqual(baseline);
    }
    console.log('cycles', idsBefore.length, after.length, baseline);
  });

  test('标签与引线、焊点和反向筛选', async ({ page }) => {
    const root = '24383_76302';
    await show(page, root);
    await openPanel(page);
    const targets = await page.evaluate(() => {
      const w = window as any;
      const sys = w.__viewerContext.dimensionSystem.value;
      const scene = w.__xeokitViewer.scene;
      const available = sys.externalRegistry.snapshot.records.filter((r: any) => r.mbd?.members.length === 1);
      const loaded = (r: any) => !!scene.getAABB([r.mbd.members[0]]);
      const rows = [
        available.find((r: any) => r.mbd.primitiveIds.some((id: string) => id.endsWith(':leader')) && loaded(r)),
        available.find((r: any) => r.id.includes(':weld:mark:') && loaded(r)),
      ];
      return rows.map(r => r ? { id: r.id, member: r.mbd.members[0] } : null);
    });
    console.log('parts', targets);
    expect(targets[0]).toBeTruthy();
    expect(targets[1]).toBeTruthy();
    const opts = page.getByTestId('mbd-review');
    for (const item of targets) {
      await page.evaluate(target => window.dispatchEvent(new CustomEvent('mbd-focus', { detail: target })), item!.id);
      await expect.poll(() => pointOn(page, item!.id)).not.toBeNull();
      const point = await pointOn(page, item!.id);
      await page.mouse.click(point!.x, point!.y);
      await expect(page.getByTestId('mbd-active')).toContainText(item!.member);
      await expect.poll(() => selected(page)).toEqual([item!.member]);
      await page.evaluate(() => (window as any).__viewerContext.dimensionSystem.value.viewport.setSelection(null));
      expect(await selected(page)).toEqual([]);
    }
    await page.evaluate(async member => {
      const modulePath = '/src/composables/useSelectionStore.ts';
      const store = await import(/* @vite-ignore */ modulePath);
      store.setGlobalSelectedRefno(member);
    }, targets[0]!.member);
    await opts.getByRole('checkbox', { name: '与选中构件相关' }).check();
    await expect.poll(() => page.evaluate(id => {
      const registry = (window as any).__viewerContext.dimensionSystem.value.externalRegistry;
      const mbd = registry.snapshot.visibleRecords.filter((r: any) => r.mbd);
      return mbd.length < registry.snapshot.records.length && mbd.some((r: any) => r.id === id);
    }, targets[0]!.id)).toBe(true);
    await opts.getByText('清除筛选').click();
    await expect.poll(() => page.evaluate(() => {
      const snapshot = (window as any).__viewerContext.dimensionSystem.value.externalRegistry.snapshot;
      return snapshot.visibleRecords.length === snapshot.records.length;
    })).toBe(true);
  });

  test('三维与原位平贴输出和同姿态 SVG 一致，核对摘要保留主体会话', async ({ page }) => {
    const id = '24383_76302';
    await show(page, id);
    await openPanel(page);
    const original = await recordsInScene(page);
    for (const flat of [false, true]) {
      if (flat) {
        const got = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/mbd/v2/object/' + id));
        await page.getByTestId('mbd-3d-enabled').uncheck();
        await got;
        await expect(page.getByTestId('mbd-3d-state')).toContainText('原位');
      }
      const mode = flat ? 'engineering' : 'inspection';
      await page.getByTestId('mbd-mode-' + mode).check();
      await expect.poll(() => recordsInScene(page)).toEqual(original);
      const activeFilter = page.getByLabel('按标注功能筛选');
      const value = await activeFilter.evaluate((el: HTMLSelectElement) =>
        [...el.options].find(opt => opt.value.includes('尺寸'))?.value ?? el.options[1]?.value);
      expect(value).toBeTruthy();
      await activeFilter.selectOption(value!);
      await expect.poll(() => page.evaluate(() => {
        const sys = (window as any).__viewerContext.dimensionSystem.value;
        sys.viewport.flushProjection();
        const snap = sys.externalRegistry.snapshot;
        return snap.visibleRecords.length > 0 && snap.visibleRecords.length < snap.records.length;
      })).toBe(true);
      const exported = page.waitForEvent('download');
      await page.getByRole('button', { name: '导出 SVG', exact: true }).click();
      const svg = readFileSync(await (await exported).path(), 'utf8');
      const comparison = await page.evaluate(content => {
        const sys = (window as any).__viewerContext.dimensionSystem.value;
        const xml = new DOMParser().parseFromString(content, 'image/svg+xml');
        const ids = new Set(sys.externalRegistry.snapshot.records.filter((r: any) => r.mbd).map((r: any) => r.id));
        const groups = [...xml.querySelectorAll('g[data-dimension-id]')].filter(g => g.children.length)
          .map(g => g.getAttribute('data-dimension-id')).filter(id => ids.has(id)).sort();
        const visible = sys.viewport.getLayouts().filter((l: any) => ids.has(l.dimensionId) && l.primitives.length)
          .map((l: any) => l.dimensionId).sort();
        return { groups, visible, invalid: !!xml.querySelector('parsererror') || /NaN|Infinity/.test(content) };
      }, svg);
      expect(comparison.invalid).toBe(false);
      expect(comparison.groups.length).toBeGreaterThan(0);
      expect(comparison.groups).toEqual(comparison.visible);
      const event = page.waitForEvent('download');
      await page.getByTestId('mbd-review').getByText('导出摘要').click();
      const summary = JSON.parse(readFileSync(await (await event).path(), 'utf8'));
      expect(summary.display).toMatchObject({ mode, flat });
      expect(summary.filter.category).toBe(value);
      expect(summary.records).toHaveLength(original.length);
      expect(summary.sources[0].version.dbnum).toBe(7999);
      expect(summary.sources[0].version.sesno).toBeGreaterThan(0);
      expect(summary.records.filter((r: any) => r.visibility === '已绘制' || r.visibility === '被模型遮挡')
        .map((r: any) => r.id).sort()).toEqual(comparison.visible);
      await page.getByText('清除筛选', { exact: true }).click();
      console.log('export', mode, flat, comparison.groups.length, value);
    }
  });

  test('已选实模切入版本对比立即清除标注和高亮，退出后恢复最新包', async ({ page }) => {
    const id = '24383_76416';
    await show(page, id);
    await openPanel(page);
    const original = await recordsInScene(page);
    await page.evaluate(subject => {
      const sys = (window as any).__viewerContext.dimensionSystem.value;
      sys.viewport.setSelection(sys.externalRegistry.snapshot.records.find((r: any) => r.mbd?.object === subject).id);
    }, id);
    await expect.poll(() => selected(page).then(ids => ids.length)).toBeGreaterThan(1);
    await page.evaluate(subject => {
      const side = (sesno: number) => ({ version: { dbnum: 7999, unitRefno: subject,
        unitNoun: 'EQUI', sesno, impactKind: 'tombstone' }, sesno, refnos: [], entries: new Map() });
      window.dispatchEvent(new CustomEvent('plant3d:model-unit-version-compare', { cancelable: true, detail: {
        action: 'open', dbnum: 7999, unitRefno: subject, before: side(1), after: side(2),
        refnos: [], rows: [], viewMode: 'split',
      } }));
    }, id);
    await expect(page.getByTestId('mbd-review')).toContainText('已暂停当前 MBD');
    await expect.poll(() => selected(page)).toEqual([]);
    expect(await recordsInScene(page)).toEqual([]);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('plant3d:model-unit-version-compare',
      { detail: { action: 'close' } })));
    await expect.poll(() => recordsInScene(page)).toEqual(original);
    expect(await selected(page)).toEqual([]);
    await expect(page.getByTestId('mbd-active')).toHaveCount(0);
  });

  for (const [root, span, from, to] of [
    ['24383_76302', '24383_76312~24383_76314', '24383_76312', '24383_76314'],
    ['24381_145018', 'Head~24381_145019', '24381_145018', '24381_145019'],
  ] as const) {
    test('坡度只定位唯一隐式管段 ' + root, async ({ page }) => {
      await show(page, root);
      await openPanel(page);
      await page.getByLabel('按标注功能筛选').selectOption('坡度');
      await expect.poll(() => page.evaluate(() => {
        const sys = (window as any).__viewerContext.dimensionSystem.value;
        const rows = sys.externalRegistry.snapshot.visibleRecords.filter((r: any) => r.mbd);
        return rows.length > 0 && rows.every((r: any) => r.mbd.function === '坡度');
      })).toBe(true);
      const probe = await page.evaluate(async ({ root, span, from, to }) => {
        const path = '/src/composables/useDbnoInstancesDtxLoader.ts';
        const loader = await import(/* @vite-ignore */ path);
        const w = window as any;
        const sys = w.__viewerContext.dimensionSystem.value;
        const rows = sys.externalRegistry.snapshot.records.filter((r: any) => r.mbd?.object === span);
        const matching = loader.listDtxTubeObjects().filter((item: any) => item.key.startsWith(root + '#' + from + '-' + to + '#'));
        const mark = rows.find((r: any) => r.id.includes(':slope:mark:'));
        if (!mark) throw new Error('missing slope mark');
        window.dispatchEvent(new CustomEvent('mbd-focus', { detail: mark.id }));
        return { rows: rows.length, mark: mark.id, members: mark.mbd.members, endpoints: mark.mbd.tubeEndpoints, matching };
      }, { root, span, from, to });
      expect(probe.matching).toHaveLength(1);
      expect(probe.rows).toBe(3);
      expect(probe.members).toEqual([]);
      expect(probe.endpoints).toEqual([from, to].filter(id => id !== root));
      const object = probe.matching[0];
      const tubes = () => page.evaluate(async () => {
        const path = '/src/composables/useDbnoInstancesDtxLoader.ts';
        const loader = await import(/* @vite-ignore */ path);
        const selection = (window as any).__xeokitViewer.__dtxSelection;
        return loader.listDtxTubeObjects().filter((t: any) => selection.isSelected(t.objectId)).map((t: any) => t.key);
      });
      expect(await tubes()).toEqual([]);
      console.log('projected', await page.evaluate(id => {
        const sys = (window as any).__viewerContext.dimensionSystem.value;
        sys.viewport.flushProjection();
        const layout = sys.viewport.getLayouts().find((r: any) => r.dimensionId === id);
        const camera = (window as any).__dtxViewer;
        return [layout?.derived.lodHidden, layout?.primitives.length, layout?.hitRegions.length,
          camera.camera.position.distanceTo(camera.controls.target)];
      }, probe.mark));
      await expect.poll(() => pointOn(page, probe.mark), { timeout: 7000 }).not.toBeNull();
      const point = await pointOn(page, probe.mark);
      await page.mouse.click(point!.x, point!.y);
      await expect(page.getByTestId('mbd-tube')).toContainText('已定位到唯一管段');
      await expect(page.getByTestId('mbd-missing-members')).toHaveCount(0);
      expect(await selected(page)).toEqual([]);
      expect(await tubes()).toEqual([object.key]);
      expect(await page.getByTestId('mbd-lod-enabled').isChecked()).toBe(true);
      await page.evaluate(() => (window as any).__viewerContext.dimensionSystem.value.viewport.setSelection(null));
      expect(await tubes()).toEqual([]);
      // The same segment may already have been selected from the room tree.
      await page.evaluate(({ key, mark }) => {
        const w = window as any;
        w.__xeokitViewer.scene.setTubeSegmentsSelected([key], true);
        const viewport = w.__viewerContext.dimensionSystem.value.viewport;
        viewport.setSelection(mark);
        viewport.setSelection(null);
      }, { key: object.key, mark: probe.mark });
      expect(await tubes()).toEqual([object.key]);
      console.log('tube', root, span, probe.endpoints.length, probe.rows, object.key);
    });
  }

  test('六支管在只读标注上拖动时转动视角，保留原标注和模型选择', async ({ page }) => {
    const ids = pipes.join(',');
    await page.setViewportSize({ width: 1280, height: 720 });
    await show(page, ids);
    const target = await page.evaluate(() => {
      const w = window as any;
      const sys = w.__viewerContext.dimensionSystem.value;
      const grouped = new Set(sys.externalRegistry.snapshot.records.filter((r: any) => r.mbd).map((r: any) => r.mbd.input));
      if (grouped.size !== 6) throw Error('Expected all six subjects');
      const id = sys.externalRegistry.snapshot.records.find((r: any) => r.mbd?.input === '24381_145018' && r.mbd.sequence === 0).id;
      window.dispatchEvent(new CustomEvent('mbd-focus', { detail: id }));
      return id;
    });
    await expect.poll(() => pointOn(page, target)).not.toBeNull();
    const beforeIds = await recordsInScene(page);
    const beforeSelection = await selected(page);
    const pos = () => page.evaluate(() => {
      const w = window as any;
      return { dir: w.__dtxViewer.camera.quaternion.toArray(),
        selected: w.__viewerContext.dimensionSystem.value.viewport.getSelection() };
    });
    const point = await pointOn(page, target);
    expect(point).not.toBeNull();
    const before = await pos();
    expect(before.selected).toBeNull();
    await page.mouse.move(point!.x, point!.y);
    await page.mouse.down();
    await page.mouse.move(point!.x + 108, point!.y + 36, { steps: 18 });
    await page.mouse.up();
    await expect.poll(async () => {
      const current = await pos();
      const dot = before.dir.reduce((sum: number, x: number, i: number) => sum + x * current.dir[i], 0);
      return 2 * Math.acos(Math.min(1, Math.abs(dot))) * 180 / Math.PI;
    }).toBeGreaterThan(5);
    expect((await pos()).selected).toBeNull();
    expect(await recordsInScene(page)).toEqual(beforeIds);
    expect(await selected(page)).toEqual(beforeSelection);
    console.log('dragged', target, beforeIds.length);
  });

  test('实模历史两侧与当前标注隔离，退出后重取当前来源', async ({ page }) => {
    test.setTimeout(300_000);
    const id = '24384_23257';
    const params = new URLSearchParams({
      model_source: 'gen-model-v1', gm_backend: backend!, mbdBackend: backend!, output_project: project!,
      unit_refno: id, compare_a: '626', compare_b: '630', compare_autorun: '1', mbd_refno: id,
    });
    const history: number[] = [];
    let cleared = 0;
    let gets = 0;
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.name));
    page.on('response', response => {
      const path = new URL(response.url()).pathname;
      if (path.includes('/model/history/') && response.request().method() === 'DELETE' && response.ok()) cleared++;
      if (path.endsWith('/history/generate') && response.request().method() === 'POST') history.push(response.status());
      if (path.endsWith('/mbd/v2/object/' + id) && response.ok()) gets++;
    });
    await page.goto('/?' + params, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('model-unit-compare-summary')).toBeVisible({ timeout: 180_000 });
    await page.waitForFunction(() => typeof (window as any).__modelUnitVersionCompare?.beforeObjects === 'number',
      null, { timeout: 80_000 });
    const snapshot = () => page.evaluate(() => {
      const w = window as any;
      const sys = w.__viewerContext.dimensionSystem.value;
      const state = w.__modelUnitVersionCompare;
      return {
        count: sys.externalRegistry.snapshot.records.filter((r: any) => r.mbd).length,
        active: sys.viewport.getSelection(), historical: w.__viewerContext.modelUnitCompareActive.value,
        a: state?.beforeObjects, b: state?.afterObjects, mode: state?.viewMode,
      };
    });
    const check = await snapshot();
    console.log('historical', check, history);
    expect(check.a).toBeGreaterThan(0);
    expect(check.b).toBeGreaterThan(0);
    expect(check).toMatchObject({ count: 0, active: null, historical: true });
    const requests = gets;
    await expect(page.getByTestId('model-unit-compare-a')).toHaveAttribute('data-sesno', '626');
    await expect(page.getByTestId('model-unit-compare-b')).toHaveAttribute('data-sesno', '630');
    await page.evaluate(() => {
      for (const side of ['before', 'after']) {
        window.dispatchEvent(new CustomEvent('plant3d:model-unit-version-compare', { detail: { action: 'set-side', side } }));
      }
      window.dispatchEvent(new CustomEvent('plant3d:model-unit-version-compare', { detail: { action: 'set-view-mode', viewMode: 'split' } }));
    });
    await expect.poll(snapshot).toMatchObject({ count: 0, active: null, historical: true, mode: 'split' });
    await expect(page.getByTestId('model-unit-compare-split-summary')).toContainText('左 A · 626');
    await expect(page.getByTestId('model-unit-compare-split-summary')).toContainText('右 B · 630');
    expect(gets).toBe(requests);
    await page.getByTestId('model-unit-compare-close').click();
    await expect.poll(() => recordsInScene(page).then(rows => rows.length), { timeout: 30_000 }).toBeGreaterThan(0);
    await expect.poll(() => cleared, { timeout: 30_000 }).toBe(2);
    expect(history).toHaveLength(2);
    expect(history.every(code => code >= 200 && code < 300)).toBe(true);
    expect(gets).toBeGreaterThan(requests);
    expect(await snapshot()).toMatchObject({ active: null, historical: false });
    expect(errors).toEqual([]);
    console.log('historical restored', (await recordsInScene(page)).length, cleared);
  });

  test('房间树 Ctrl 多选支管并加入 MBD，保留原有输入和多选顺序', async ({ page, request }) => {
    test.setTimeout(180_000);
    const rooms = await (await request.get(backend + '/api/v1/spatial/rooms?member_counts=1')).json();
    expect(rooms.rooms.length).toBeGreaterThan(0);
    type Room = { refno: string; room_num: string; member_count: number };
    type Spec = { spec_value: string; unit_types: { noun: string; units: { refno: string }[] }[] };
    const candidates: Room[] = rooms.rooms.filter((room: Room) => room.member_count >= 10)
      .sort((a: Room, b: Room) => Math.abs(a.member_count - 80) - Math.abs(b.member_count - 80));
    let target: { room: Room; spec: string; units: string[] } | undefined;
    for (const room of candidates.slice(0, 30)) {
      const result = await request.get(backend + '/api/v1/spatial/rooms/' + room.refno + '/tree?leaf_page=1');
      if (!result.ok()) continue;
      const tree = await result.json();
      for (const spec of (tree.rooms[0]?.specs ?? []) as Spec[]) {
        const group = spec.unit_types.find(u => u.noun === 'BRAN' && u.units.length >= 2);
        if (!group) continue;
        const refs = group.units.slice(0, 5).map(u => u.refno);
        const preflight = await request.post(backend + '/api/mbd/v2/objects', { data: { refnos: refs } });
        expect(preflight.ok()).toBe(true);
        const active = (await preflight.json()).items.filter((it: any) => it.ok && it.data?.primitives?.length);
        if (active.length >= 2) {
          target = { room, spec: spec.spec_value, units: active.slice(0, 2).map((it: any) => it.refno) };
          break;
        }
      }
      if (target) break;
    }
    expect(target).toBeTruthy();
    const { room, spec, units } = target!;
    console.log('room candidates', rooms.rooms.length, room.refno, units);
    const original = '24383_76416';
    await show(page, original);
    await page.getByTestId('model-tree-tab-room').click();
    await expect(page.getByTestId('room-tree-status')).toContainText('在册 ' + rooms.rooms.length + ' 间房');
    await page.getByTestId('room-tree-search').fill(room.room_num);
    const row = (id: string) => page.getByTestId('room-tree-body').locator('[data-testid="model-tree-row"][data-refno="' + id + '"]');
    for (const id of [room.refno, 'spec:' + room.refno + ':' + spec, 'utype:' + room.refno + ':' + spec + ':BRAN']) {
      await row(id).locator('button').first().click({ timeout: 15_000 });
    }
    // Click the name, not the expand button. Indentation changes with the room hierarchy.
    const label = (id: string) => row(id).locator('div.truncate').first();
    await label(units[0]!).click();
    await expect(row(units[0]!)).toHaveAttribute('data-selected', 'true');
    await label(units[1]!).click({ modifiers: ['Control'] });
    for (const ref of units) await expect(row(ref)).toHaveAttribute('data-selected', 'true');
    await label(units[0]!).click({ button: 'right' });
    for (const ref of units) await expect(row(ref)).toHaveAttribute('data-selected', 'true');
    const add = page.getByTestId('room-tree-add-mbd-selection');
    await expect(add).toContainText('2');
    const pending = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/mbd/v2/objects'));
    await add.click();
    const batch = await pending;
    expect(batch.ok()).toBe(true);
    const ids = [original, ...units];
    expect(batch.request().postDataJSON().refnos).toEqual(ids);
    const entries = (await batch.json()).items;
    expect(entries.map((item: any) => item.refno)).toEqual(ids);
    console.log('batch statuses', entries.map((item: any) => [item.refno, item.ok, item.data?.primitives?.length]));
    expect(entries.every((item: any) => item.ok && item.data.primitives.length)).toBe(true);
    expect(new URL(page.url()).searchParams.get('mbd_refno')).toEqual(ids.join(','));
    await expect(page.getByTestId('mbd-review')).toContainText('正常 3');
    await expect.poll(() => page.evaluate(() => {
      const sys = (window as any).__viewerContext.dimensionSystem.value;
      return [...new Set(sys.externalRegistry.snapshot.records.filter((r: any) => r.mbd).map((r: any) => r.mbd.input))];
    })).toEqual(ids);
    console.log('room accepted', room.refno, ids, (await recordsInScene(page)).length);
  });
});
