import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from '@playwright/test';

const capture = process.env.AMS_REPLAY_CAPTURE;
const assets = process.env.AMS_REPLAY_MESHES;

test('AMS SITE · 按真实历史清单和网格核对每个显示会话', async ({ page }) => {
  test.skip(!capture || !assets, '需要 Rust ams_capture_frames 输出和同次生成的网格目录');
  test.setTimeout(3_600_000);
  const read = (name: string) => JSON.parse(readFileSync(path.join(capture!, name + '.json'), 'utf8'));
  const timeline = read('versions');
  const refno = timeline.refno.replace('/', '_');
  const selected = process.env.AMS_REPLAY_STEPS?.split(',').map(Number);
  const versions = timeline.versions.filter((v: { sesno: number }) => !selected || selected.includes(v.sesno));
  const attributeFile = process.env.AMS_REPLAY_ATTRIBUTES;
  const attributes = attributeFile ? JSON.parse(readFileSync(attributeFile, 'utf8').replace(/^\uFEFF/, '')) : { entries: [] };
  const rows: number[] = [...new Set<number>([
    ...versions.map((v: { sesno: number }) => v.sesno),
    ...attributes.entries.map((v: { sesno: number }) => v.sesno).filter((n: number) => !selected || selected.includes(n)),
  ])].sort((a, b) => a - b);
  for (const n of rows) {
    expect(existsSync(path.join(capture!, 'tree-' + n + '.json')), '请用新版 ams_capture_frames 重新导出会话 ' + n + ' 的历史树').toBe(true);
  }
  const errors: string[] = [];
  const stats: Record<string, unknown>[] = [];
  const cachedBodies = new Map<string, { instances: { source_refno: string; mesh_id: string }[]; tubes: { container_refno: string; source_refno: string; mesh_id: string }[] }>();
  const metrics: string[] = [];
  const maps = new Map<number, Record<string, string>>();
  const files = (sesno: number) => {
    if (!maps.has(sesno)) maps.set(sesno, read('objects-' + sesno));
    return maps.get(sesno)!;
  };
  const node = { dbnum: timeline.dbnum, noun: timeline.noun, refno: timeline.refno, unit_root: null, truncated: false };
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket('**/api/v1/ws*', () => {});
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const { pathname, searchParams: q } = new URL(route.request().url());
    const api = pathname.replace('/api/v1/', '');
    const json = (body: unknown) => route.fulfill({ json: body });
    if (api === 'health') return json({ status: 'ok', project: 'AvevaMarineSample' });
    if (api === 'dbnums') return json({ dbnums: [{ dbnum: 8000, ref0s: [24384] }] });
    if (api === 'tree/roots') return json({ project: 'AvevaMarineSample', mdb: 'ALL', nodes: [{ ...node, name: '/AMS', children_count: 1 }] });
    if (api === 'tree/children') return json({ nodes: q.get('refno') === node.refno ? [{ noun: 'BRAN', refno: '24384/23257', children_count: 0 }] : [] });
    if (api === 'tree/ancestors') return json({ refnos: [node.refno] });
    if (api === 'element/versions') return json({ ...node, versions: [] });
    if (api === 'node/versions') return json({ ...timeline, versions });
    if (api === 'element/attributes-at') {
      const sampleDir = process.env.AMS_ATTRIBUTE_SAMPLES;
      const element = q.get('refno')?.split('/').at(-1);
      const real = sampleDir && path.join(sampleDir, element + '-' + q.get('sesno') + '.json');
      if (real && existsSync(real)) return json(JSON.parse(readFileSync(real, 'utf8').replace(/^\uFEFF/,'')));
      const m = read('manifest-' + q.get('sesno'));
      return json({ ...node, refno: q.get('refno'), sesno: m.sesno, exists: m.exists, attributes: [] });
    }
    if (api === 'element/attribute-history') return json({ ...node, ...attributes,
      entries: attributes.entries.filter((v: { sesno: number }) => !selected || selected.includes(v.sesno)) });
    if (api === 'node/diff-summary') {
      if (process.env.AMS_SUMMARIES && q.get('a') === '643' && q.get('b') === '645') {
        return json(JSON.parse(readFileSync(path.join(process.env.AMS_SUMMARIES, 'diff-643.json'), 'utf8').replace(/^\uFEFF/,'')));
      }
      return json({ ...node, groups: [], units: {}, elements: {}, scope: 'subtree' });
    }
    if (api === 'element/attribute-diff') return json({ ...node, changes: [], kind: 'unchanged' });
    const sesno = Number(q.get('sesno'));
    if (api === 'node/history-level') return route.fulfill({ status: 404, body: '' });
    if (api === 'node/history-tree') {
      const tree = read('tree-' + sesno);
      expect(q.get('revision')).toBe(tree.revision);
      return json(tree);
    }
    if (api === 'node/history-manifest') {
      const m = read('manifest-' + sesno);
      const base = Number(q.get('base_sesno')) || null;
      if (base !== m.base_sesno) {
        // Arbitrary seeks can only reuse a recorded body when its digest is identical.
        m.base_sesno = base;
        for (const unit of m.units) unit.reuse_base = base && files(base)[unit.unit_refno] === files(sesno)[unit.unit_refno];
      }
      return json(m);
    }
    if (api === 'model/history/geometry' || api === 'model/history/geometry/batch') {
      const batch = api.endsWith('/batch');
      const req = batch ? route.request().postDataJSON() : {
        dbnum: Number(q.get('dbnum')), sesno, unit_refnos: [q.get('unit_refno')], manifest_revision: q.get('manifest_revision'),
      };
      const at = req.sesno;
      const manifest = read('manifest-' + at);
      if (req.dbnum !== timeline.dbnum || req.manifest_revision !== manifest.revision
        || req.unit_refnos.length < 1 || req.unit_refnos.length > 16) {
        errors.push('invalid geometry request @' + at);
        return route.abort();
      }
      const items = [];
      for (const id of req.unit_refnos) {
        const unit = id.replace('/', '_');
        const stored = files(at)[unit];
        if (!stored) { errors.push('missing ' + unit + '@' + at); return route.abort(); }
        const body = read(stored.slice(0, -5));
        // The export deduplicates identical geometry across saves by content.
        items.push({ ...body, sesno: at });
      }
      return json(batch ? { items } : items[0]);
    }
    // The capture contains individual .mesh bodies. Use the single-file fallback.
    if (api === 'meshes/batch') return route.fulfill({ status: 404, json: {} });
    if (api.startsWith('meshes/')) {
      const file = path.join(assets!, path.basename(api));
      if (!existsSync(file)) { errors.push('mesh ' + api); return route.abort(); }
      return route.fulfill({ path: file, contentType: 'application/octet-stream' });
    }
    if (api === 'tasks' || api === '/api/review/tasks') return json({ tasks: [] });
    if (api === '/api/users/me') return json({ user_id: 'SJ', name: '测试', role: 'sj' });
    if (api === '/api/auth/token') return json({ token: 'test' });
    if (api.startsWith('/api/users')) return json([]);
    return json({});
  });
  const bar = page.getByTestId('history-playback');
  const btn = (s: string) => page.getByTestId('replay-' + s);
  const wait = async (n: number) => {
    await expect.poll(async () => {
      if (await bar.getByRole('alert').count()) throw new Error((await bar.getByRole('alert').innerText()) + errors.slice(0, 3));
      if (await btn('confirm').isVisible()) await btn('confirm').click();
      return Number(await bar.getAttribute('data-displayed', { timeout: 60000 }));
    }, { timeout: 150_000, intervals: [50, 150, 300] }).toBe(n);
  };
  await page.goto('/?model_source=gen-model-v1&output_project=AvevaMarineSample&unit_refno=' + refno + '&scope=subtree&playback=1&cursor=' + rows[0]);
  const start = Date.now();
  await wait(rows[0]!);
  const audit = async (n: number) => {
    const observed = await page.evaluate(() => {
      type Layer = {getVisibleObjectIds(): string[]; getStats(): {totalObjects: number}};
      const layers = (window as unknown as {__dtxShowDbnumExtraLayers:Layer[]}).__dtxShowDbnumExtraLayers;
      const ids = layers.flatMap(l => l.getVisibleObjectIds()).filter(id => id.startsWith('unit-browse:'));
      return { ids: [...new Set(ids.map(id => id.split(':').at(-2)))].sort(), count: ids.length, layers: layers.length };
    });
    const expected = new Set<string>();
    for (const file of Object.values(files(n))) {
      if (!cachedBodies.has(file)) cachedBodies.set(file, read(file.slice(0,-5)));
      const g = cachedBodies.get(file)!;
      for (const row of g.instances) if (row.mesh_id) expected.add(row.source_refno.replace('/','_'));
      for (const row of g.tubes) if (row.mesh_id) expected.add((row.container_refno || row.source_refno).replace('/','_'));
    }
    const visible = new Set(observed.ids);
    const missing = [...expected].filter(id => !visible.has(id));
    const extra = observed.ids.filter(id => !id || !expected.has(id));
    stats.push({ sesno:n, count: observed.count, layers: observed.layers, visible: observed.ids.length, expected:expected.size,
      missing:missing.slice(0,15), extra:extra.slice(0,15), elapsed:Date.now()-start });
    writeFileSync(test.info().outputPath('audit.json'),JSON.stringify(stats));
    if (missing.length || extra.length) metrics.push(n + ': ' + missing.length + ' missing, ' + extra.length + ' extra');
    if (n === rows[0] || n === rows.at(-1) || [10,626,630,643,645].includes(n)) {
      await page.screenshot({ path: test.info().outputPath('ams-' + n + '.png') });
    }
  };
  await audit(rows[0]!);
  await expect(bar).toHaveAttribute('data-count', String(rows.length));
  if (process.env.AMS_REPLAY_SCRUB === '1') {
    const track = btn('track');
    const box = (await track.boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 8, y);
    await page.mouse.down();
    const samples = await page.evaluateHandle(() => {
      const points: number[] = [];
      const draw = () => { points.push(performance.now()); requestAnimationFrame(draw); };
      requestAnimationFrame(draw);
      return points;
    });
    for (let i = 0; i <= 90; i++) {
      await page.mouse.move(box.x + 8 + ((box.width - 16) * i / 90), y);
      await page.waitForTimeout(24);
    }
    await page.mouse.up();
    await wait(rows.at(-1)!);
    const frameTimes = await samples.jsonValue();
    writeFileSync(test.info().outputPath('drag.json'), JSON.stringify(frameTimes));
    await audit(rows.at(-1)!);
    const timings = [];
    for (const n of [643,645,643,645,643,645]) {
      const index = rows.indexOf(n);
      const start = await track.evaluate((el, index) => {
        const started = performance.now();
        (el as HTMLInputElement).value = String(index);
        el.dispatchEvent(new Event('input', {bubbles:true}));
        el.dispatchEvent(new Event('change', {bubbles:true}));
        return started;
      }, index);
      const end = await page.evaluate(n => new Promise<number>((resolve, reject) => {
        const started = performance.now();
        const measure = () => {
          const session = document.querySelector('[data-testid="history-playback"]')?.getAttribute('data-displayed');
          if (session === String(n)) return requestAnimationFrame(() => resolve(performance.now()));
          if (performance.now() - started > 90000) return reject(new Error('回放未就绪'));
          requestAnimationFrame(measure);
        };
        measure();
      }), n);
      timings.push({ sesno:n, elapsed: end - start });
    }
    writeFileSync(test.info().outputPath('cached.json'),JSON.stringify(timings));
    await btn('pin-b').click();
    await track.evaluate((el, index) => {
      (el as HTMLInputElement).value = String(index);
      el.dispatchEvent(new Event('input', {bubbles:true}));
      el.dispatchEvent(new Event('change', {bubbles:true}));
    },rows.indexOf(643));
    await wait(643);
    await btn('pin-a').click();
    await btn('compare').click();
    await expect(page.getByTestId('model-unit-compare-summary')).toBeVisible({timeout:90000});
    await page.getByTestId('model-unit-compare-split-mode').click();
    await expect(page.getByTestId('viewer-model-unit-split-overlay')).toBeVisible();
    await page.screenshot({path:test.info().outputPath('compare.png')});
    await btn('return').click();
    await wait(643);
    await expect(btn('track')).toBeVisible();
    await expect.poll(async () => page.evaluate(() => (window as unknown as {__dtxShowDbnumExtraLayers:{getVisibleObjectIds():string[]}[]})
      .__dtxShowDbnumExtraLayers.some(layer => layer.getVisibleObjectIds().some(id => id.includes('24384_26497')))), {timeout:60000}).toBe(true);
    await audit(643);
    await btn('share').click();
    await expect.poll(() => new URL(page.url()).searchParams.get('playback')).toBe('1');
    await expect.poll(() => new URL(page.url()).searchParams.get('cursor')).toBe('643');
    await btn('exit').click();
    await expect(bar).toHaveCount(0);
    await page.reload();
    await wait(643);
    await expect(bar).toHaveAttribute('data-playing','false');
    await expect(btn('pin-a')).toContainText('643');
    await expect(btn('pin-b')).toContainText('645');
    await btn('exit').click();
    await expect(bar).toHaveCount(0);
    expect(metrics).toEqual([]);
    expect(errors.slice(0,5)).toEqual([]);
    return;
  }
  if (process.env.AMS_REPLAY_CONTINUOUS === '1') {
    // Capture each actual DOM commit, including any repeated or skipped sesno.
    await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="history-playback"]')!;
      type Sample = { sesno: number; at: number; heap?: number; layers: number; objects: number; textures?: number; geometries?: number };
      const stage = window as unknown as {
        playbackSamples: Sample[];
        __dtxViewer:{ renderer:{ info:{memory:{textures:number; geometries:number}} }};
        __dtxShowDbnumExtraLayers:{getVisibleObjectIds():string[]}[];
      };
      const samples = stage.playbackSamples = [] as Sample[];
      const record = () => {
        const sesno = Number(bar.getAttribute('data-displayed'));
        if (samples.at(-1)?.sesno === sesno) return;
        const layers = stage.__dtxShowDbnumExtraLayers;
        samples.push({ sesno, at: performance.now(), layers: layers.length, objects: layers.reduce((n, l) => n + l.getVisibleObjectIds().length, 0),
          heap: (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize,
          ...stage.__dtxViewer.renderer.info.memory });
      };
      new MutationObserver(record).observe(bar, {attributes:true,attributeFilter:['data-displayed']});
      record();
    });
    await btn('play').click();
    const sample = () => page.evaluate(() => (window as unknown as {playbackSamples: {sesno:number; at:number; layers:number; objects:number}[]}).playbackSamples);
    const started = Date.now();
    await expect.poll(async () => {
      if (await bar.getByRole('alert').count()) throw new Error(await bar.getByRole('alert').innerText());
      const seen = await sample();
      writeFileSync(test.info().outputPath('continuous.json'), JSON.stringify(seen));
      return seen.at(-1)?.sesno;
    }, { timeout: 1_600_000, intervals:[900,2000,5000] }).toBe(rows.at(-1));
    await expect(bar).toHaveAttribute('data-playing','false');
    const seen = await sample();
    expect(seen.map(s=>s.sesno)).toEqual(rows);
    expect(seen.every(s=>s.layers === 1)).toBe(true);
    await audit(rows.at(-1)!);
    // Run a continuous stability check including interactive seeks after the last frame.
    const soak = Number(process.env.AMS_REPLAY_SOAK_MS || 0);
    let k = 0;
    while (Date.now() - started < soak) {
      const index = rows.length - 1 - (k++ % Math.min(32, rows.length));
      await btn('track').evaluate((el,n) => {
        (el as HTMLInputElement).value = String(n);
        el.dispatchEvent(new Event('input',{bubbles:true}));
        el.dispatchEvent(new Event('change',{bubbles:true}));
      }, index);
      await wait(rows[index]!);
      if (k % 10 === 0) writeFileSync(test.info().outputPath('soak.json'), JSON.stringify(await sample()));
    }
    writeFileSync(test.info().outputPath('soak.json'), JSON.stringify(await sample()));
    await btn('exit').click();
    await expect(bar).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => (window as unknown as {__dtxShowDbnumExtraLayers:unknown[]}).__dtxShowDbnumExtraLayers.length)).toBe(0);
    expect(errors.slice(0,5)).toEqual([]);
    expect(metrics.slice(0,5)).toEqual([]);
    return;
  }
  for (const n of rows.slice(1)) {
    await btn('next').click();
    await wait(n);
    await audit(n);
  }
  await btn('first').click();
  await wait(rows[0]!);
  await audit(rows[0]!);
  if (rows.length > 2) {
    await btn('speed').selectOption('4');
    await btn('play').click();
    await expect(bar).toHaveAttribute('data-playing', 'true');
    await expect.poll(async () => Number(await bar.getAttribute('data-displayed')), { timeout: 40_000 }).not.toBe(rows[0]);
    await btn('play').click();
    await expect(bar).toHaveAttribute('data-playing', 'false');
  }
  await btn('exit').click();
  await expect(bar).toHaveCount(0);
  expect(errors.slice(0,5)).toEqual([]);
  expect(metrics.slice(0,5)).toEqual([]);
});
