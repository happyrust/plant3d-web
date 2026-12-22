import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from '@playwright/test';

const capture = process.env.AMS_FAST_CAPTURE;
const geometry = process.env.AMS_FAST_GEOMETRY;
const assets = process.env.AMS_REPLAY_MESHES;
const read = (folder: string, file: string) => JSON.parse(readFileSync(path.join(folder, file + '.json'), 'utf8'));
type Node = { refno: string; parent: string | null; has_children: boolean; name: string | null; noun: string };
type Layer = { getVisibleObjectIds(): string[] };
const state = () => {
  const layers = (window as unknown as { __dtxShowDbnumExtraLayers: Layer[] }).__dtxShowDbnumExtraLayers ?? [];
  const ids = layers.flatMap(layer => layer.getVisibleObjectIds()).filter(id => id.startsWith('unit-browse:'));
  return { layers: layers.length, objects: ids.length, refs: [...new Set(ids.map(id => id.split(':').at(-2)!))].sort() };
};

for (const db of [7333, 7997, 1112]) {
  test('AMS 首层与渐进几何 ' + db, async ({ page }) => {
    test.skip(!capture || !geometry || !assets, '需要 AMS 真实分层、单元几何与网格导出');
    test.setTimeout(2_400_000);
    const abortEarly = process.env.AMS_ABORT_PREVIEW === '1';
    const legacy = process.env.AMS_LEGACY_GEOMETRY === '1';
    const timeoutOnce = process.env.AMS_TIMEOUT_ONCE === '1' && !legacy;
    let batchRequests = 0;
    let singleRequests = 0;
    let maxBatch = 0;
    const geo = read(geometry!, 'geometry-' + db);
    const root: string = geo.refno;
    const at: number = geo.sesno;
    const tree = read(capture!, 'tree-' + root);
    const nodes = tree.nodes as Node[];
    const units = read(capture!, 'manifest-' + root) as { unit_refno: string }[];
    const ids = new Set(units.map(u => u.unit_refno));
    expect(tree.dbnum).toBe(db);
    expect(at).toBe(tree.sesno);
    expect(geo.errors).toEqual([]);
    expect(geo.captured.length).toBe(units.length);
    const node = { dbnum: db, refno: root.replace('_', '/'), noun: 'SITE', unit_root: null, truncated: false, file_latest_sesno: at };
    const session = { sesno: at, session_time: null, self_impact: 'delivery', impact: 'delivery', element_impact: 'delivery',
      units_changed: units.length, units_touched: units.length, changed_nodes: tree.changes.length };
    const errors: string[] = [];
    const requested = new Set<string>();
    const expected = new Set<string>();
    const started = Date.now();
    let firstQuery = 0;
    let releaseTimeline!: () => void;
    const pausedTimeline = new Promise<void>(resolve => { releaseTimeline = resolve; });
    let releaseManifest!: () => void;
    const pausedManifest = new Promise<void>(resolve => { releaseManifest = resolve; });
    let releaseGeometry!: () => void;
    const pausedGeometry = new Promise<void>(resolve => { releaseGeometry = resolve; });
    let levelReads = 0;
    let firstTick = 0;
    page.on('pageerror', error => errors.push(error.message));
    await page.routeWebSocket('**/api/v1/ws*', () => {});
    await page.route(url => url.pathname.startsWith('/api/'), async route => {
      const { pathname, searchParams: q } = new URL(route.request().url());
      const api = pathname.replace('/api/v1/', '');
      const send = (json: unknown) => route.fulfill({ json });
      if (api === 'health') return send({ status: 'ok', project: 'AvevaMarineSample' });
      if (api === 'dbnums') return send({ dbnums: [{ dbnum: db, ref0s: [Number(root.split('_')[0])] }] });
      if (api === 'tree/roots') return send({ project: 'AvevaMarineSample', mdb: 'ALL', nodes: [{ ...node, name: nodes[0]!.name, children_count: 1 }] });
      if (api === 'tree/children') return send({ nodes: q.get('refno') === node.refno ? [{ ...nodes[1], refno: nodes[1]!.refno.replace('_', '/'), children_count: 1 }] : [] });
      if (api === 'tree/ancestors') return send({ refnos: [node.refno] });
      if (api === 'element/versions') return send({ ...node, versions: [session] });
      if (api === 'node/versions') {
        await pausedTimeline;
        return send({ ...node, scope: 'subtree', versions: [session] });
      }
      if (api === 'element/attribute-history') return send({ ...node, entries: [] });
      if (api === 'element/attributes-at') return send({ ...node, refno: q.get('refno'), sesno: at, exists: true, attributes: [] });
      if (api === 'node/diff-summary') return send({ ...node, groups: [], units: {}, elements: {}, scope: 'subtree' });
      if (api.startsWith('node/history-')) {
        firstQuery ||= Date.now();
        expect(Number(q.get('sesno'))).toBe(at);
        expect(q.get('refno')?.replace('/', '_')).toBe(root);
        if (q.has('revision')) expect(q.get('revision')).toBe(tree.revision);
      }
      const offset = Number(q.get('offset') ?? 0);
      const limit = Number(q.get('limit') ?? 1000);
      const end = offset + limit;
      if (api === 'node/history-level') {
        const parent = q.get('parent_refno')?.replace('/', '_') ?? root;
        const list = nodes.filter(n => n.parent === parent);
        levelReads++;
        if (offset || parent !== root) expect(q.get('revision')).toBe(tree.revision);
        return send({ ...node, sesno: at, root: nodes[0], revision: tree.revision, previous: tree.previous,
          parent_refno: parent, offset, total_children: list.length, children: list.slice(offset, end),
          next_offset: end < list.length ? end : null });
      }
      if (api === 'node/history-manifest') {
        await pausedManifest;
        return send({ ...node, sesno: at, revision: tree.revision, base_sesno: null, exists: true, complete: true, user: '', comment: '',
          session_time: null, confirm_threshold: 20, total: units.length, units: units.slice(offset, end), next_offset: end < units.length ? end : null });
      }
      if (api === 'node/history-tree') {
        const parent = q.get('parent_refno')?.replace('/', '_') ?? null;
        const list = parent ? nodes.filter(n => n.parent === parent) : nodes;
        const changes = parent ? [] : tree.changes;
        return send({ ...tree, parent_refno: parent, offset, total: list.length, total_changes: changes.length,
          nodes: list.slice(offset, end), changes: changes.slice(offset, end), next_offset: end < Math.max(list.length, changes.length) ? end : null });
      }
      if (api === 'model/history/geometry' || api === 'model/history/geometry/batch') {
        const batch = api.endsWith('/batch');
        if (batch) {
          batchRequests++;
          if (legacy) return route.fulfill({ status: 404, body: '' });
          expect(route.request().method()).toBe('POST');
          if (timeoutOnce && batchRequests === 1) {
            return route.fulfill({ status: 504, json: { code: 'HISTORY_QUERY_TIMEOUT', message: 'batch timeout' } });
          }
        } else {
          singleRequests++;
        }
        const req = batch ? route.request().postDataJSON() : {
          dbnum: Number(q.get('dbnum')), sesno: Number(q.get('sesno')),
          unit_refnos: [q.get('unit_refno')], manifest_revision: q.get('manifest_revision'),
        };
        expect(req.dbnum).toBe(db);
        expect(req.sesno).toBe(at);
        expect(req.manifest_revision).toBe(tree.revision);
        const refs: string[] = req.unit_refnos.map((id: string) => id.replace('/', '_'));
        if (batch) {
          maxBatch = Math.max(maxBatch, refs.length);
          expect(refs.length).toBeGreaterThan(0);
          expect(refs.length).toBeLessThanOrEqual(16);
        }
        for (const unit of refs) {
          if (!ids.has(unit) || requested.has(unit)) {
            errors.push('wrong or duplicate unit ' + unit);
            return route.abort();
          }
          requested.add(unit);
        }
        if (requested.size > 8) await pausedGeometry;
        const items = refs.map(unit => {
          const body = read(geometry!, 'geo-' + db + '-' + unit);
          for (const row of body.instances) if (row.mesh_id) expected.add(row.source_refno.replace('/', '_'));
          for (const row of body.tubes) if (row.mesh_id) expected.add((row.container_refno || row.source_refno).replace('/', '_'));
          return body;
        });
        return send(batch ? { items } : items[0]);
      }
      if (api === 'meshes/batch') return route.fulfill({ status: 404, json: {} });
      if (api.startsWith('meshes/')) {
        const file = path.join(assets!, path.basename(api));
        if (!existsSync(file)) { errors.push('missing mesh ' + path.basename(file)); return route.abort(); }
        return route.fulfill({ path: file, contentType: 'application/octet-stream' });
      }
      if (api === 'tasks' || api === '/api/review/tasks') return send({ tasks: [] });
      if (api === '/api/users/me') return send({ user_id: 'SJ', name: '测试', role: 'sj' });
      if (api === '/api/auth/token') return send({ token: 'test' });
      if (api.startsWith('/api/users')) return send([]);
      return send({});
    });
    const treePanel = page.getByTestId('history-tree');
    const player = page.getByTestId('history-playback');
    const check = async () => {
      if (await player.getByRole('alert').count()) throw new Error(await player.getByRole('alert').innerText());
      if (errors.length) throw new Error(errors[0]);
    };
    try {
      await page.goto('/?model_source=gen-model-v1&output_project=AvevaMarineSample&unit_refno=' + root + '&scope=subtree&playback=1&cursor=' + at,
        { waitUntil: 'domcontentloaded' });
      await expect(treePanel).toHaveAttribute('data-preview', String(at), { timeout: 40_000 });
      const parent = nodes.find(n => n.parent === root && n.has_children)!;
      const firstChild = nodes.find(n => n.parent === parent.refno)!;
      await treePanel.getByTestId('history-node-' + parent.refno).locator('.toggle').click();
      await expect(treePanel.getByTestId('history-node-' + firstChild.refno)).toBeVisible();
      expect(requested.size).toBe(0);
      await expect(treePanel.getByTestId('tree-changes')).toBeDisabled();
      const interactive = Date.now() - firstQuery;
      expect(interactive).toBeLessThan(3000);
      console.log('AMS_INTERACTIVE', db, interactive, levelReads, Date.now() - started);
      releaseTimeline();
      await expect(player).toBeVisible();
      releaseManifest();
      if (units.length) {
        await player.getByTestId('replay-confirm').click();
        const confirmed = Date.now();
        await expect.poll(async () => {
          await check();
          return (await page.evaluate(state)).objects;
        }, { timeout: 90_000 }).toBeGreaterThan(0);
        firstTick = Date.now() - confirmed;
        expect(await player.getAttribute('data-displayed')).toBeNull();
        console.log('AMS_FIRST_VISIBLE', db, firstTick, (await page.evaluate(state)).objects);
        await page.screenshot({ path: test.info().outputPath('preview.png') });
        if (abortEarly) {
          await player.getByTestId('replay-exit').click();
          releaseGeometry();
          await expect(player).toHaveCount(0);
          await expect(treePanel).toHaveCount(0);
          await expect.poll(async () => (await page.evaluate(state)).layers).toBe(0);
          await expect(page.getByTestId('properties-version-pin-notice')).toHaveCount(0);
          expect(requested.size).toBeLessThan(units.length);
          expect(errors).toEqual([]);
          return;
        }
      }
      releaseGeometry();
      await expect.poll(async () => {
        await check();
        return player.getAttribute('data-displayed');
      }, { timeout: 2_100_000, intervals: [100, 300, 800, 1500] }).toBe(String(at));
      await expect(treePanel).toHaveAttribute('data-loaded', String(at));
      const full = await page.evaluate(state);
      const visible = new Set(full.refs);
      const stats = { db, root, at, interactive, levelReads, firstTick, elapsed: Date.now() - started,
        legacy, timeoutOnce, batchRequests, singleRequests, maxBatch, requested: requested.size, expected: expected.size, objects: full.objects, refs: full.refs.length, layers: full.layers,
        missing: [...expected].filter(id => !visible.has(id)).slice(0, 10), errors: errors.slice(0, 8) };
      console.log('AMS_FULL', JSON.stringify(stats));
      writeFileSync(test.info().outputPath('result.json'), JSON.stringify(stats));
      expect(requested.size).toBe(units.length);
      if (units.length && timeoutOnce) {
        expect(singleRequests).toBeGreaterThanOrEqual(8);
        expect(maxBatch).toBe(4);
      } else if (units.length && !legacy) {
        expect(maxBatch).toBe(16);
        expect(singleRequests + batchRequests).toBeLessThan(units.length / 10);
      } else if (units.length) {
        expect(singleRequests).toBe(units.length);
        expect(batchRequests).toBe(1);
      } else {
        expect(batchRequests + singleRequests).toBe(0);
      }
      expect(full.objects).toBe(geo.objects);
      await expect(treePanel.getByTestId('history-node-' + firstChild.refno)).toBeVisible();
      expect(full.layers).toBe(expected.size ? 1 : 0);
      if (!units.length) {
        await expect(player).toContainText('没有交付单元');
        await expect(treePanel.getByTestId('tree-changes')).toBeEnabled();
        await treePanel.getByRole('searchbox').fill('=' + nodes.at(-1)!.refno.replace('_', '/'));
        await expect(treePanel.getByTestId('history-node-' + nodes.at(-1)!.refno)).toBeVisible({ timeout: 60_000 });
      }
      expect(full.refs).toEqual([...expected].sort());
      await page.screenshot({ path: test.info().outputPath('complete.png') });
      await player.getByTestId('replay-exit').click();
      await expect(treePanel).toHaveCount(0);
      await expect.poll(async () => (await page.evaluate(state)).layers).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      releaseTimeline();
      releaseManifest();
      releaseGeometry();
    }
  });
}
