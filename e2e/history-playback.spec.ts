import { expect, test, type Page } from '@playwright/test';

async function fixture(page: Page) {
  const reads: string[] = [];
  const timeline = [5, 626, 630, 643, 645].map((sesno, index) => ({
    sesno, session_time: new Date(1700000000000 + index * 3600000).toISOString(),
    self_impact: index ? null : 'mesh', element_impact: index ? null : 'mesh',
    units_changed: index === 3 ? 0 : 1, impact: index === 3 ? 'noop' : 'mesh',
  }));
  const node = { dbnum: 8000, refno: '24384/22399', noun: 'SITE', unit_root: null, truncated: false };
  const units = ['24384_23257', '24384_26496'];
  let fail = false;
  await page.routeWebSocket('**/api/v1/ws*', () => {});
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const { pathname, searchParams: q } = new URL(route.request().url());
    const path = pathname.replace('/api/v1/', '');
    const send = (json: unknown) => route.fulfill({ json });
    if (path === 'tasks') return send({ tasks: [] });
    if (path === 'health') return send({ status: 'ok', project: 'AvevaMarineSample' });
    if (path === 'dbnums') return send({ dbnums: [{ dbnum: 8000, ref0s: [24384] }] });
    if (path === 'tree/roots') return send({ project: 'AvevaMarineSample', mdb: 'ALL', nodes: [{ ...node, name: '/SITE', children_count: 2 }] });
    if (path === 'tree/children') return send({ nodes: q.get('refno') === node.refno ? [{ noun: 'BRAN', refno: '24384/23257', children_count: 0 }] : [] });
    if (path === 'tree/ancestors') return send({ refnos: [node.refno] });
    if (path === 'element/attribute-history') return send({ ...node, entries: [] });
    if (path === 'element/versions') return send({ ...node, versions: timeline.slice(0, 1) });
    if (path === 'node/versions') return send({ ...node, scope: 'subtree', versions: timeline });
    if (path === 'node/diff-summary') return send({ ...node, a: Number(q.get('a')), b: Number(q.get('b')), groups: [], scope: 'subtree',
      units: { changed: 1, unchanged: 1, total: 2, complete: true }, elements: { added: 0, deleted: 1, modified: 0, noop: 0 } });
    const sesno = Number(q.get('sesno'));
    if (path === 'element/attributes-at') return send({ ...node, sesno, refno: q.get('refno'), exists: true, attributes: [] });
    if (path === 'node/history-tree') {
      expect(q.get('revision')).toBe('r1');
      return send({ ...node, sesno, revision: 'r1', previous: sesno - 1, changes: [],
        nodes: [{ refno: node.refno, parent: null, noun: 'SITE', name: '/SITE', unit: null }] });
    }
    if (path === 'node/history-manifest') {
      const roots = sesno === 645 || sesno === 5 ? units.slice(0, 1) : units;
      if (fail && sesno === 630) return route.fulfill({ status: 503, json: { error: { code: 'SOURCE_CHANGED', message: '数据版本已变化' } } });
      return send({ ...node, sesno, base_sesno: q.has('base_sesno') ? Number(q.get('base_sesno')) : null,
        session_time: timeline.find(t => t.sesno === sesno)?.session_time, user: 'AMS', comment: '保存',
        exists: true, complete: true, revision: 'r1', next_offset: null, total: roots.length, confirm_threshold: 20,
        units: roots.map((unit_refno, i) => ({ unit_refno, noun: 'BRAN', owner: node.refno, reuse_base: i === 1 })) });
    }
    if (path === 'model/history/geometry') {
      expect(q.get('manifest_revision')).toBe('r1');
      const unit = q.get('unit_refno')!.replace('/', '_');
      reads.push(unit + '@' + sesno);
      const x = unit === units[1] ? 2 : sesno >= 630 ? 1 : 0;
      const id = unit === units[1] ? 26497 : 23262;
      return send({ dbnum: 8000, unit_refno: unit, sesno, geometryKey: unit + '-' + x,
        instances: [{ source_refno: '24384_' + id, generic: 'VALV', mesh_id: '1',
          anc: [id, Number(unit.split('_')[1]), 22399].map(n => 24384 * 2 ** 32 + n),
          world_transform: { translation: [x,0,0], rotation: [0,0,0,1], scale: [0.7,0.7,0.7] } }], tubes: [] });
    }
    if (path === '/api/users/me') return send({ user_id: 'SJ', name: '测试', role: 'sj' });
    if (path === '/api/auth/token') return send({ token: 'test' });
    if (path === '/api/review/tasks') return send({ tasks: [] });
    if (path.startsWith('/api/users')) return send([]);
    return send({});
  });
  return { reads, setFailure(value: boolean) { fail = value; } };
}

test('空视口进入 SITE 回放，逐帧、拖动、错误重试、A/B 往返与释放', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  const data = await fixture(page);
  const btn = (s: string) => page.getByTestId('replay-' + s);
  const bar = page.getByTestId('history-playback');
  const wait = (n: number) => expect(bar).toHaveAttribute('data-displayed', String(n), { timeout: 25_000 });
  const current = () => page.evaluate(() => {
    type View = { __dtxShowDbnumExtraLayers: { getVisibleObjectIds(): string[] }[] };
    return (window as unknown as View).__dtxShowDbnumExtraLayers.flatMap(l => l.getVisibleObjectIds()).filter(id => id.includes('unit-browse')).sort();
  });
  await page.goto('/?model_source=gen-model-v1&output_project=AvevaMarineSample&dtx_units=m&unit_refno=24384_22399&cursor=5&scope=subtree&playback=1');
  await wait(5);
  await expect(bar).toHaveAttribute('data-count','5');
  expect(await current()).toHaveLength(1);
  data.setFailure(true);
  await btn('next').click();
  await wait(626);
  await btn('pin-a').click();
  await btn('next').click();
  await expect(bar.getByRole('alert')).toBeVisible();
  await wait(626);
  expect(await current()).toHaveLength(2);
  data.setFailure(false);
  await btn('retry').click();
  await wait(630);
  await btn('pin-b').click();
  await btn('compare').click();
  await expect(page.getByTestId('model-unit-compare-summary')).toBeVisible();
  await btn('return').click();
  await wait(630);
  await expect.poll(current).toHaveLength(2);
  await btn('speed').selectOption('4');
  await btn('play').click();
  await wait(645);
  await expect(bar).toHaveAttribute('data-playing','false');
  expect(await current()).toHaveLength(1);
  await btn('track').press('ArrowLeft');
  await wait(643);
  expect(await current()).toHaveLength(2);
  await page.screenshot({ path: test.info().outputPath('replay.png') });
  await btn('exit').click();
  await expect(bar).toHaveCount(0);
  expect(await current()).toHaveLength(0);
  expect(errors).toEqual([]);
});
