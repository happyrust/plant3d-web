// Run from the web checkout with the JSON produced by ams_large_history.
// This isolates the real Vue component and adapter. It never contacts a live API.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, realpath, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import vue from '@vitejs/plugin-vue';
import { build } from 'vite';

import { chromium } from '@playwright/test';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
const evidence = process.env.AMS_LARGE_CAPTURE;
assert(evidence && path.isAbsolute(evidence), 'Set AMS_LARGE_CAPTURE to the absolute AMS large tree export directory');
const folder = await realpath(evidence);
const output = await realpath(process.env.AMS_LARGE_OUTPUT ?? folder);
if (process.platform === 'win32') {
  for (const dir of [root, output, await realpath(tmpdir())]) {
    assert(!/^c:/i.test(dir), 'Choose a workspace, temporary directory and output outside C:');
  }
}
const work = await mkdtemp(path.join(output, 'tree-browser-'));
const read = async name => JSON.parse(await readFile(path.join(folder, name + '.json'), 'utf8'));
const sites = await read('site-audit');
assert(sites.length > 0);
const slash = file => file.replaceAll('\\', '/');
const query = slash(require.resolve('@tanstack/vue-query')).replace(/\.cjs$/, '.js');
await writeFile(path.join(work, 'index.html'), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>AMS 历史树</title><style>*{box-sizing:border-box}body{margin:0;background:#e7eff6;font-family:system-ui}#app{height:96vh;width:460px;margin:2vh auto}</style><div id="app"></div><script type="module" src="/entry.ts"></script></html>');
await writeFile(path.join(work, 'entry.ts'), [
  'import { VueQueryPlugin } from ' + JSON.stringify(query),
  'import { createApp, h, shallowRef, nextTick } from \'vue\'',
  'import HistoricalTree from \'@/components/model-tree/HistoricalTree.vue\'',
  'import { createGenModelV1ModelVersionSource } from \'@/model-source/genModelV1/versionSource\'',
  'const frame = shallowRef(null)',
  'const source = createGenModelV1ModelVersionSource({',
  '  async historyTree(req, {signal}) {',
  '    const res = await fetch(\'/saved?\' + new URLSearchParams(req), {signal})',
  '    if (!res.ok) throw new Error(\'Bad page\')',
  '    return res.json()',
  '  }',
  '})',
  'const app = createApp({setup: () => () => frame.value ? h(HistoricalTree, {frame: frame.value}) : null})',
  'app.use(VueQueryPlugin).mount(\'#app\')',
  'window.openTree = async req => {',
  '  const start = performance.now()',
  '  const tree = await source.historyTree({...req,lazy:true}, new AbortController().signal)',
  '  frame.value = {source, manifest:{...req,exists:true,units:[],confirmThreshold:20},tree,pause(){}}',
  '  await nextTick()',
  '  return {count: tree.nodes.length, total: tree.totalNodes, ms: Math.round(performance.now()-start)}',
  '}',
  'window.closeTree = () => { frame.value = null }',
].join('\n'));

const dist = path.join(work, 'dist');
await mkdir(dist);
await build({
  configFile: false, publicDir: false, root: work, cacheDir: path.join(work, 'vite'), mode: 'production',
  resolve: { alias: { '@': slash(path.join(root, 'src')), vue: slash(path.join(root, 'node_modules/vue/dist/vue.esm-bundler.js')) } },
  plugins: [vue()], build: { outDir: dist, emptyOutDir: false, reportCompressedSize: false },
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
});
const browser = await chromium.launch({
  headless: true, executablePath: process.env.PW_EXECUTABLE || undefined,
  args: ['--disable-breakpad', '--disable-crash-reporter', '--disable-background-networking',
    '--disk-cache-dir=' + path.join(work, 'cache'), '--crash-dumps-dir=' + path.join(work, 'dumps')],
});
const results = [];
try {
  for (const item of sites) {
    assert(/^\d+_\d+$/.test(item.root));
    const tree = await read('tree-' + item.root);
    assert.equal(tree.nodes.length, item.nodes);
    assert.equal(tree.refno, item.root);
    assert.equal(tree.dbnum, item.db);
    assert.equal(tree.sesno, item.session);
    assert(tree.nodes.length > 4096);
    const page = await browser.newPage({ viewport: { width: 940, height: 780 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let calls = 0;
    const branches = [];
    const offsets = new Set();
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.hostname !== 'ams.invalid') return route.abort();
      if (url.pathname !== '/saved') {
        const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
        if (file !== 'index.html' && !/^assets\/[\w.-]+$/.test(file)) return route.abort();
        return route.fulfill({ path: path.join(dist, file) });
      }
      const q = url.searchParams;
      assert.equal(q.get('revision'), tree.revision);
      assert.equal(q.get('refno'), tree.refno);
      assert.equal(Number(q.get('sesno')), tree.sesno);
      const parent = q.get('parentRefno');
      const offset = Number(q.get('offset') || 0);
      if (parent) branches.push(parent);
      else offsets.add(offset);
      const nodes = parent ? tree.nodes.filter(n => n.parent === parent) : tree.nodes;
      const changes = parent ? [] : tree.changes;
      const end = offset + 4096;
      calls++;
      await route.fulfill({ json: { ...tree, offset, total: nodes.length, total_changes: changes.length, parent_refno: parent,
        next_offset: end < Math.max(nodes.length, changes.length) ? end : null,
        nodes: nodes.slice(offset, end), changes: changes.slice(offset, end) } });
    });
    await page.goto('http://ams.invalid/');
    await page.waitForFunction(() => !!window.openTree);
    const initial = await page.evaluate(req => window.openTree(req), {
      dbnum: tree.dbnum, sesno: tree.sesno, refno: tree.refno, revision: tree.revision,
    });
    const panel = page.getByTestId('history-tree');
    const settled = () => panel.locator('.pair[role=status]').waitFor({ state: 'hidden' });
    await panel.waitFor();
    await settled();
    assert.equal(initial.count, 4096);
    assert.equal(initial.total, tree.nodes.length);
    const parent = tree.nodes.find(n => n.parent === tree.refno && n.has_children);
    assert(parent);
    await page.getByTestId('history-node-' + parent.refno).locator('.toggle').click();
    await settled();
    assert(branches.includes(parent.refno));
    assert.equal(offsets.size, 1);
    const last = tree.nodes.at(-1);
    const start = Date.now();
    await page.getByRole('searchbox').fill('=' + last.refno.replace('_', '/'));
    const match = page.getByTestId('history-node-' + last.refno);
    await match.waitFor({ timeout: 90000 });
    await settled();
    assert.equal(await match.getAttribute('data-parent'), last.parent);
    assert.equal(offsets.size, item.pages);
    assert.equal(await panel.getByRole('alert').count(), 0);
    const searchMs = Date.now() - start;
    await page.screenshot({ path: path.join(output, 'site-' + item.root + '.png') });
    await page.evaluate(() => window.closeTree());
    await panel.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    results.push({ root: item.root, first: initial.count, nodes: initial.total, initial_ms: initial.ms,
      expand_calls: branches.length, requests: calls, search_ms: searchMs, last: last.refno, closed: true });
    await page.close();
  }
  await writeFile(path.join(output, 'ui.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results));
} finally {
  await browser.close();
}
