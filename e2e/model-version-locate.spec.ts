import { expect, test, type Page } from '@playwright/test';

import { observeComparison, readProjectedRefnos, type CompareWindow } from './helpers/modelVersionProjection';

// 固定会话，使用真实的 DTX 图层及内置基本体。接口拦截只在本测试的页面生效。
async function installHistory(page: Page) {
  const currentReads: string[] = [];
  const historicalReads: string[] = [];
  const released: string[] = [];
  const node = { dbnum: 8000, refno: '24384/100', noun: 'ZONE', unit_root: null, truncated: false };
  const versions = [626, 630].map(sesno => ({
    sesno, session_time: sesno === 626 ? '2026-10-01T08:00:00Z' : '2026-10-02T08:00:00Z',
    element_impact: 'mesh', self_impact: 'mesh', impact: 'mesh', units_changed: 2,
  }));
  const deleted = (id: number) => ({ refno: '24384/' + id, noun: 'VALV', status: 'deleted', impact: 'tombstone' });
  const groups = [200, 300].map(id => ({
    unit_root: '24384/' + id, unit_noun: 'BRAN', geometry_changed: true,
    counts: { added: 1, deleted: 2, modified: 0, noop: 0 },
    rows: [deleted(id + 1), deleted(id + 2), { refno: '24384/' + (id + 3), noun: 'VALV', status: 'added', impact: 'mesh' }],
  }));

  await page.routeWebSocket('**/api/v1/ws*', () => {});
  await page.route(url => /^\/api\/(users|auth|review)\b/.test(url.pathname), route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/review/tasks') return route.fulfill({ json: { tasks: [] } });
    if (path === '/api/auth/token') return route.fulfill({ json: { token: 'test' } });
    const user = { user_id: 'SJ', name: '测试', role: 'sj' };
    return route.fulfill({ json: path === '/api/users/me' ? user : [user] });
  });
  await page.route('**/api/v1/**', async route => {
    const req = route.request();
    const { pathname, searchParams } = new URL(req.url());
    const path = pathname.replace('/api/v1/', '');
    const send = (json: unknown) => route.fulfill({ json });
    const body = req.method() === 'POST' && req.postData() ? req.postDataJSON() : {};
    if (path === 'node/model-status') return send({ nodes: [] });
    if (path === 'tasks') return send({ tasks: [], total: 0 });
    if (path === 'health') return send({ status: 'ok' });
    if (path === 'dbnums') return send({ dbnums: [{ dbnum: 8000, ref0s: [24384] }] });
    if (path === 'tree/roots') return send({ project: 'AvevaMarineSample', mdb: 'DEMO', nodes: [{ ...node, name: '/ZONE', children_count: 2 }] });
    if (path === 'tree/children') {
      const owner = searchParams.get('refno');
      if (owner === node.refno) return send({ nodes: groups.map(group => ({ refno: group.unit_root, name: '/BRAN', noun: 'BRAN', children_count: 2 })) });
      const id = Number(owner?.split('/')[1]);
      return send({ nodes: [3, 4].map(offset => ({ refno: '24384/' + (id + offset), noun: 'VALV', children_count: 0 })) });
    }
    if (path === 'tree/ancestors') {
      const refno = searchParams.get('refno') ?? '';
      const id = Number(refno.split('/')[1]);
      return send({ refnos: id === 100 ? [refno] : [...new Set([refno, '24384/' + (id - id % 100), node.refno])] });
    }
    if (path === 'element/versions' || path === 'node/versions') return send({ ...node, versions });
    if (path === 'element/attribute-history') return send({ ...node, entries: [] });
    if (path === 'element/attribute-diff') {
      const refno = searchParams.get('refno');
      const removed = refno === '24384/202';
      return send({
        ...node, refno, a: 626, b: 630, kind: removed ? 'deleted' : 'unchanged',
        changes: removed ? [{ name: 'NAME', before: '/Missing-202', after: null, stamp: false }] : [],
        changed_count: removed ? 1 : 0,
      });
    }
    if (path === 'node/diff-summary') return send({
      ...node, scope: searchParams.get('scope'), a: 626, b: 630, groups,
      units: { changed: 2, unchanged: 0, total: 2, complete: true },
      elements: { added: 2, deleted: 4, modified: 0, noop: 0 },
    });
    if (path === 'model/history/generate') return send({ task_id: body.refno.replace('/', '_') + '@' + body.sesno });
    if (path.startsWith('tasks/')) return send({ state: 'succeeded', result: { snapshot_key: decodeURIComponent(path.slice(6)) } });
    if (path === 'model/history/query') {
      if (body.tool === 'snapshot') return send({ snapshot_key: body.snapshot_key });
      if (body.tool === 'tubes') return send([]);
      const [root, session] = body.snapshot_key.split('@');
      const id = Number(root.split('_')[1]);
      const instance = (child: number, x: number) => ({
        source_refno: '24384_' + child, mesh_id: '1', generic: 'VALV',
        anc: [child, id, 100].map(value => 24384 * 2 ** 32 + value),
        world_transform: { translation: [x, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
      });
      // +2 在差异摘要中存在，但本次快照无它的几何。
      return send([session === '626' ? instance(id + 1, 10) : instance(id + 3, 20), instance(id + 4, 30)]);
    }
    if (path.startsWith('model/history/') && req.method() === 'DELETE') {
      released.push(decodeURIComponent(path.slice('model/history/'.length)));
      return send({ status: 'deleted' });
    }
    if (path === 'element/attributes-at') {
      const sesno = Number(searchParams.get('sesno'));
      const refno = searchParams.get('refno');
      historicalReads.push(refno + '@' + sesno);
      const exists = !refno?.endsWith(sesno === 626 ? '3' : '1');
      return send({
        dbnum: 8000, exists, sesno, refno, noun: 'VALV',
        attributes: exists ? [{ name: 'NAME', value_type: 'string', display: '/Valve-' + sesno }] : [],
      });
    }
    if (path === 'element/attributes') currentReads.push(req.postData() || '');
    return route.fulfill({ status: 404, json: {} });
  });
  return { currentReads, historicalReads, released };
}

type Scene = CompareWindow & {
  __dtxViewer: { controls: { target: { x: number; y: number; z: number } } };
};

test('容器版本对比按单元定位删除和新增构件，缺少历史几何时保留视角和历史属性', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await observeComparison(page);
  const { currentReads, historicalReads, released } = await installHistory(page);
  const control = (id: string) => page.getByTestId('model-unit-compare-' + id);
  const locate = (id: number) => control('element-locate-24384_' + id);
  const scene = () => page.evaluate(() => {
    const { __dtxViewer: viewer, __observedCompare: compare } = window as unknown as Scene;
    const { x, y, z } = viewer.controls.target;
    return { x, y, z, side: compare?.activeSide, mode: compare?.viewMode };
  });
  const pin = page.getByTestId('properties-version-pin-notice');
  await page.goto('/?model_source=gen-model-v1&gm_backend=http%3A%2F%2F127.0.0.1%3A8022&dtx_units=m&output_project=AvevaMarineSample&unit_refno=24384_100&compare_autorun=1');
  await control('scope-subtree').click({ timeout: 60000 });
  await expect(locate(201)).toBeDisabled();
  await control('tab-model').click();
  const { projected } = await readProjectedRefnos(page, async () => {
    await control('run-group-24384_200').click();
    await expect(control('summary')).toContainText('24384_200');
  });
  expect([...projected].sort()).toEqual(['24384_201', '24384_203', '24384_204']);
  await control('tab-attributes').click();
  await expect(locate(301)).toBeDisabled();
  await locate(201).click();
  await expect(pin).toHaveAttribute('data-sesno', '626');
  await expect.poll(() => historicalReads).toContain('24384/201@626');
  await expect.poll(scene).toMatchObject({ side: 'before', x: 10 });
  await expect(page.getByText('/Valve-626', { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('located-a.png') });
  const prior = await scene();
  await locate(202).click();
  const missing = control('element-diff-24384_202');
  await expect(missing).toContainText('没有可定位的历史几何');
  await expect(missing).toContainText('/Missing-202');
  expect(await scene()).toEqual(prior);
  await page.screenshot({ path: test.info().outputPath('missing.png') });
  await expect(pin).toHaveAttribute('data-sesno', '626');
  await control('locate-unit-24384_202').click();
  await expect.poll(scene).toMatchObject({ side: 'before', x: 20 });
  await expect.poll(() => historicalReads).toContain('24384/200@626');
  await expect(control('locate-unit-24384_202')).toHaveCount(0);
  await locate(203).click();
  await expect.poll(scene).toMatchObject({ side: 'after', x: 20 });
  await expect(pin).toHaveAttribute('data-sesno', '630');
  await expect.poll(() => historicalReads).toContain('24384/203@630');
  await control('tab-model').click();
  await control('diff-only').check();
  await control('filters').getByRole('checkbox').check();
  await control('list').getByText('24384_204').click();
  await expect(control('diff-only')).not.toBeChecked();
  await expect.poll(scene).toMatchObject({ side: 'after', x: 30 });
  await control('split-mode').click();
  await control('tab-attributes').click();
  await locate(201).click();
  await expect.poll(scene).toMatchObject({ side: 'after', mode: 'split', x: 10 });
  await expect(page.getByTestId('viewer-model-unit-split-overlay')).toBeVisible();
  await expect(pin).toHaveAttribute('data-sesno', '626');
  await page.screenshot({ path: test.info().outputPath('split-a.png') });
  expect(currentReads.filter(body => body.includes('24384'))).toEqual([]);
  await control('tab-model').click();
  await control('close').click();
  await expect.poll(() => released.slice().sort()).toEqual(['24384_200@626', '24384_200@630']);
  await expect(pin).toHaveCount(0);
  expect(errors).toEqual([]);
});
