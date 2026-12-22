import { expect, test } from '@playwright/test';

const origin = process.env.AMS_REPLAY_LIVE_URL;
const site = process.env.AMS_REPLAY_SITE;
const api = (path: string) => origin + '/api/v1/' + path;

test.describe('真实 AMS 历史树', () => {
  test.skip(!origin, '需配置独立 AMS 服务');
  test.beforeEach(() => {
    expect(new URL(origin!).hostname).toMatch(/^(127\.0\.0\.1|localhost)$/);
    test.setTimeout(240_000);
  });

  test('正向、反向和跳转后子节点与当次属性变更跟随已显示会话', async ({ page }) => {
    test.skip(!site || !process.env.AMS_REPLAY_SESSIONS, '需配置 TTY 样本');
    const [created, added, moved, reset] = process.env.AMS_REPLAY_SESSIONS!.split(',').map(Number) as [number, number, number, number];
    const url = new URLSearchParams({ output_project: 'AvevaMarineSample', model_source: 'gen-model-v1', gm_backend: origin!,
      unit_refno: site!, scope: 'subtree', cursor: String(created), playback: '1' });
    const calls: string[] = [];
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('response', r => {
      if (r.url().startsWith(api('node/history-tree'))) calls.push(r.url());
    });
    const bar = page.getByTestId('history-playback');
    const tree = page.getByTestId('history-tree');
    const ready = async (n: number) => {
      await expect(bar).toHaveAttribute('data-displayed', String(n), { timeout: 75_000 });
      await expect(tree).toHaveAttribute('data-loaded', String(n), { timeout: 35_000 });
      await expect(tree).toContainText('会话 ' + n);
    };
    const seek = async (index: number, session: number) => {
      await page.getByTestId('replay-track').evaluate((el, i) => {
        (el as HTMLInputElement).value = String(i);
        for (const action of ['input', 'change']) el.dispatchEvent(new Event(action, { bubbles: true }));
      }, index);
      await ready(session);
    };
    await page.goto('/?' + url.toString(), { waitUntil: 'domcontentloaded' });
    await ready(created);
    await expect(tree.getByText(/-BASE$/)).toBeVisible();
    await expect(tree.getByText(/-POST$/)).toHaveCount(0);
    await expect(tree.getByTestId('history-node-' + site)).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('tree-created.png') });
    await seek(1, added);
    const post = tree.getByText(/-POST$/).first();
    await expect(post).toBeVisible();
    const postRow = tree.locator('.node').filter({ hasText: '-POST' });
    const postId = await postRow.getAttribute('data-refno');
    const eqId = await tree.locator('.node').filter({ hasText: '-EQ' }).getAttribute('data-refno');
    await expect(postRow).toHaveAttribute('data-parent', eqId!);
    await post.click();
    await expect(page.getByTestId('properties-version-pin-notice')).toContainText(String(added));
    await expect(page.getByTestId('properties-panel')).toContainText(postId!);
    await page.getByTestId('replay-pin-a').click();
    await seek(2, moved);
    await expect(page.getByTestId('properties-version-pin-notice')).toContainText(String(moved));
    await page.screenshot({ path: test.info().outputPath('tree-moved.png') });
    await tree.getByTestId('tree-changes').click();
    const change = tree.getByTestId('history-change-' + postId);
    await expect(change).toContainText('修改');
    await change.click();
    await expect(tree.getByTestId('history-change-detail')).toContainText('1500', { timeout: 30_000 });
    await page.screenshot({ path: test.info().outputPath('tree-attributes.png') });
    await seek(3, reset);
    await expect(tree.getByTestId('history-change-detail')).toHaveCount(0);
    await seek(2, moved);
    await change.click();
    await expect(tree.getByTestId('history-change-detail')).toContainText('1500', { timeout: 20_000 });
    await page.getByTestId('replay-pin-b').click();
    await page.getByTestId('replay-compare').click();
    await expect(page.getByTestId('model-unit-compare-summary')).toBeVisible({ timeout: 45_000 });
    await expect(tree).toHaveCount(0);
    await page.getByTestId('replay-return').click();
    await ready(moved);
    await seek(0, created);
    await expect(tree.getByText(/-POST$/)).toHaveCount(0);
    await page.getByTestId('replay-exit').click();
    await expect(tree).toHaveCount(0);
    await expect(page.getByTestId('model-tree-tabs')).toBeVisible();
    expect(calls.length).toBeGreaterThan(3);
    expect(calls.every(url => new URL(url).searchParams.has('revision'))).toBe(true);
    expect(errors).toEqual([]);
  });

  test('跨支管往返改挂在原支管、新支管和共同祖先中分别只记录一次', async ({ request }) => {
    const first = '24384_22402';
    const second = '24384_22404';
    const ftub = '24384_22403';
    for (const root of [first, second, '24384_22401', '24384_22399']) {
      for (const sesno of [221, 222]) {
        const before = sesno === 221 ? first : second;
        const after = sesno === 221 ? second : first;
        const kind = root === before ? 'left' : root === after ? 'entered' : 'reparented';
        const params = new URLSearchParams({ refno: root, dbnum: '8000', sesno: String(sesno) });
        const manifest = await (await request.get(api('node/history-manifest?') + params)).json();
        params.set('revision', manifest.revision);
        const tree = await (await request.get(api('node/history-tree?') + params)).json();
        const match = (item: { refno: string }) => item.refno.replace('/', '_') === ftub;
        expect(tree.previous).toBe(sesno - 1);
        expect(tree.changes.filter(match)).toEqual([
          expect.objectContaining({ kind, before_owner: before, after_owner: after }),
        ]);
        expect(tree.nodes.filter(match)).toEqual(kind === 'left' ? [] : [expect.objectContaining({ parent: after })]);
        const pair = new URLSearchParams({ refno: root, dbnum: '8000', a: String(sesno - 1), b: String(sesno), scope: 'subtree' });
        const summary = await (await request.get(api('node/diff-summary?') + pair)).json();
        const rows = summary.groups.flatMap((g: { rows: { refno: string }[] }) => g.rows).filter(match);
        expect(rows).toEqual([expect.objectContaining({ status: kind === 'left' ? 'deleted' : kind === 'entered' ? 'added' : 'modified' })]);
      }
    }
  });

  test('子节点单独修改 UDA 后可从 SITE 定位、筛选、对照原值，倒放保留历史归属', async ({ page, request }) => {
    test.setTimeout(540_000);
    const root = '24384_22399';
    const url = new URLSearchParams({ output_project: 'AvevaMarineSample', model_source: 'gen-model-v1', gm_backend: origin!,
      unit_refno: root, scope: 'subtree', cursor: '15', playback: '1' });
    const tableUrl = api('node/versions?dbnum=8000&refno=' + root + '&scope=subtree&limit=5000');
    const table = await (await request.get(tableUrl + '&include_attributes=true', { timeout: 180_000 })).json();
    const plain = await (await request.get(tableUrl, { timeout: 180_000 })).json();
    type Row = { sesno: number; attribute_only?: boolean; changed_nodes?: number; metadata_nodes?: number };
    const ids = (r: Row) => r.sesno;
    const bySession = (n: number) => table.versions.find((r: Row) => r.sesno === n);
    expect(table.truncated || plain.truncated).toBe(false);
    // The generator conservatively schedules unknown UDAs. Replay records
    // the direct edit separately, even when the same save triggers a rebuild.
    expect(plain.versions.map(ids)).toEqual(table.versions.map(ids));
    expect(plain.versions.filter((r: Row) => [10, 15].includes(r.sesno))).toMatchObject([
      { sesno: 10, impact: 'mesh', units_changed: 5 },
      { sesno: 15, impact: 'mesh', units_changed: 3 },
    ]);
    expect(table.versions.filter((r: Row) => r.attribute_only).map(ids)).toEqual([10, 15]);
    expect(bySession(15)).toMatchObject({ changed_nodes: 4, metadata_nodes: 4, attribute_only: true, self_impact: null, units_changed: 0 });
    expect(bySession(10)).toMatchObject({ changed_nodes: 8, metadata_nodes: 8, attribute_only: true });
    expect(bySession(221)).toMatchObject({ units_changed: 2, changed_nodes: 3 });
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('response', res => {
      if (!res.url().startsWith(api(''))) return;
      const u = new URL(res.url());
      if (u.pathname.endsWith('history-tree') && !u.searchParams.has('revision')) errors.push('tree without revision');
    });
    const bar = page.getByTestId('history-playback');
    const tree = page.getByTestId('history-tree');
    await page.goto('/?' + url.toString(), { waitUntil: 'domcontentloaded' });
    await expect(bar).toBeVisible({ timeout: 180_000 });
    await expect(bar).toHaveAttribute('data-count', String(table.versions.length));
    await bar.getByTestId('replay-confirm').click({ timeout: 45_000 });
    const ready = async (sesno: number) => {
      await expect(bar).toHaveAttribute('data-displayed', String(sesno), { timeout: 180_000 });
      await expect(tree).toHaveAttribute('data-loaded', String(sesno));
    };
    const seek = async (sesno: number) => {
      const index = table.versions.map(ids).indexOf(sesno);
      expect(index).toBeGreaterThanOrEqual(0);
      await bar.getByTestId('replay-track').evaluate((el, i) => {
        (el as HTMLInputElement).value = String(i);
        for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true }));
      }, index);
      await ready(sesno);
    };
    await ready(15);
    await bar.getByTestId('history-filter').click();
    await bar.getByRole('searchbox').fill('UDA:2902d6e2');
    const saves = bar.getByTestId('history-sessions');
    await expect(saves.locator('option[value="15"]')).toHaveCount(1);
    await saves.selectOption('15');
    await expect(tree.getByTestId('history-changes')).toBeVisible();
    await bar.getByRole('searchbox').clear();
    await bar.getByTestId('history-filter').click();
    await expect(bar.getByTestId('replay-records')).toContainText('4 个节点');
    await tree.getByTestId('tree-changes').click();
    await expect(tree.getByTestId('history-change-' + root)).toHaveCount(0);
    await expect(tree.getByTestId('history-changes')).toContainText('14 → 15');
    const delta = page.waitForResponse(r => r.url().startsWith(api('element/attribute-diff'))
      && new URL(r.url()).searchParams.get('b') === '15');
    await tree.getByTestId('history-change-24384_24776').click();
    const read = await delta;
    expect(new URL(read.url()).searchParams.get('manifest_revision')).toBeTruthy();
    // Other visible fields depend on the schema and project revision.
    // Check the specific change and both pinned saves without dropping extra fields.
    const diff = await read.json();
    expect(diff).toMatchObject({ a: 14, b: 15 });
    expect(diff.changes.filter((field: { name: string }) => field.name === 'UDA:2902d6e2'))
      .toEqual([expect.objectContaining({ name: 'UDA:2902d6e2', before: null, after: 'JS' })]);
    await expect(tree.getByTestId('history-change-detail')).toContainText('未设置 → JS');
    await expect(page.getByTestId('properties-version-pin-notice')).toContainText('15');
    const properties = page.getByTestId('properties-panel');
    await expect(properties).toContainText('24384/24776');
    await expect(properties.getByTestId('properties-diagnostics-hint')).toContainText('属性表不完整');
    await expect(properties).toContainText('JS');
    if (diff.attributes_unavailable) await expect(page.getByTestId('attr-diff-partial')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('site-15-uda.png') });
    await seek(221);
    const checkbox = tree.getByTestId('history-metadata-only');
    await checkbox.check();
    await expect(tree.getByTestId('history-changes')).toContainText('没有匹配变更');
    await checkbox.uncheck();
    const change = tree.getByTestId('history-change-24384_22403');
    await expect(change).toHaveCount(1);
    await expect(change).toContainText('改挂');
    await change.click();
    await expect(tree.getByTestId('history-change-detail')).toContainText('24384_22402 → 24384_22404');
    await expect(tree.getByTestId('history-change-detail')).toContainText('OWNER');
    await expect(page.getByTestId('properties-panel')).toContainText('24384/22404');
    await page.screenshot({ path: test.info().outputPath('site-221-owner.png') });
    await tree.getByRole('button', { name: /^层级/ }).click();
    const search = tree.getByRole('searchbox');
    await search.fill('=24384/22403');
    const tube = tree.getByTestId('history-node-24384_22403');
    await expect(tube).toHaveAttribute('data-parent', '24384_22404');
    await seek(222);
    await expect(tube).toHaveAttribute('data-parent', '24384_22402');
    await expect(page.getByTestId('properties-panel')).toContainText('24384/22402');
    await page.screenshot({ path: test.info().outputPath('site-222-return.png') });
    await seek(221);
    await expect(tube).toHaveAttribute('data-parent', '24384_22404');
    await search.clear();
    await seek(643);
    await tree.getByTestId('tree-changes').click();
    await checkbox.check();
    await tree.getByTestId('history-change-24384_26496').click();
    await expect(tree.getByTestId('history-change-detail')).toContainText('/CODEX_I1_20260928_A → /CODEX_I1_20260928_B');
    await expect(page.getByTestId('properties-panel')).toContainText('/CODEX_I1_20260928_B');
    await page.screenshot({ path: test.info().outputPath('site-643-rename.png') });
    await seek(645);
    await expect(tree.getByTestId('history-change-detail')).toHaveCount(0);
    await expect(page.getByTestId('properties-version-pin-notice')).toHaveCount(0);
    await checkbox.uncheck();
    await tree.getByTestId('history-change-24384_26496').click();
    await tree.getByTestId('history-previous-side').click();
    const prior = await (await request.get(api('node/history-tree?') + new URLSearchParams({
      dbnum: '8000', refno: root, sesno: '645', revision: new URL(read.url()).searchParams.get('manifest_revision')!,
    }))).json();
    expect(prior.previous).toBeGreaterThanOrEqual(643);
    expect(prior.previous).toBeLessThan(645);
    await ready(prior.previous);
    await expect(tree.getByTestId('history-node-24384_26496')).toHaveClass(/selected/);
    await expect(page.getByTestId('properties-version-pin-notice')).toContainText(String(prior.previous));
    await bar.getByTestId('replay-exit').click();
    await expect(tree).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('从原支管直接回放，迁出清除选中项，迁回后可以重新检查', async ({ page, request }) => {
    test.setTimeout(360_000);
    const root = '24384_22402';
    const leaf = '24384_22403';
    const versions = await (await request.get(api('node/versions?dbnum=8000&refno=' + root
      + '&scope=subtree&include_attributes=true&limit=5000'), { timeout: 180_000 })).json();
    const ids = versions.versions.map((r: { sesno: number }) => r.sesno);
    expect(ids).toEqual(expect.arrayContaining([10, 221, 222]));
    const url = new URLSearchParams({ output_project: 'AvevaMarineSample', model_source: 'gen-model-v1', gm_backend: origin!,
      unit_refno: root, scope: 'subtree', cursor: '10', playback: '1' });
    const bar = page.getByTestId('history-playback');
    const tree = page.getByTestId('history-tree');
    const pin = page.getByTestId('properties-version-pin-notice');
    await page.goto('/?' + url.toString(), { waitUntil: 'domcontentloaded' });
    await expect(bar).toHaveAttribute('data-displayed', '10', { timeout: 210_000 });
    await expect(bar).toHaveAttribute('data-count', String(ids.length));
    await tree.getByTestId('history-select-' + leaf).click();
    await expect(pin).toContainText('10');
    await bar.getByTestId('replay-pin-a').click();
    await bar.getByTestId('history-filter').click();
    await bar.getByRole('searchbox').fill('FTUB');
    await tree.getByTestId('history-drill-' + leaf).click();
    await expect(bar).toContainText(leaf, { timeout: 180_000 });
    await expect(bar.getByTestId('history-back')).toBeVisible();
    await bar.getByTestId('history-back').click();
    await expect(bar).toContainText(root);
    await expect(tree).toHaveAttribute('data-loaded', '10');
    await expect(bar.getByRole('searchbox')).toHaveValue('FTUB');
    await expect(bar.getByTestId('replay-pin-a')).toContainText('10');
    await bar.getByTestId('history-filter').click();
    await tree.getByTestId('history-select-' + leaf).click();
    await bar.getByTestId('replay-next').click();
    await expect(tree).toHaveAttribute('data-loaded', '221', { timeout: 40_000 });
    await expect(tree.getByTestId('history-node-' + leaf)).toHaveCount(0);
    await expect(pin).toHaveCount(0);
    await tree.getByTestId('tree-changes').click();
    await tree.getByTestId('history-change-' + leaf).click();
    await expect(tree.getByTestId('history-change-' + leaf)).toContainText('迁出');
    await expect(tree.getByTestId('history-change-detail')).toContainText('OWNER');
    await expect(pin).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('branch-221-left.png') });
    await bar.getByTestId('replay-next').click();
    await expect(tree).toHaveAttribute('data-loaded', '222', { timeout: 40_000 });
    await expect(tree.getByTestId('history-change-' + leaf)).toContainText('迁入');
    await tree.getByTestId('history-change-' + leaf).click();
    await expect(pin).toContainText('222');
    await expect(page.getByTestId('properties-panel')).toContainText('24384/22402');
    await page.screenshot({ path: test.info().outputPath('branch-222-entered.png') });
    await bar.getByTestId('replay-exit').click();
    await expect(tree).toHaveCount(0);
  });

  test('从管线按变更类型查找并保留已选 A/B，进入支管后返回原位置', async ({ page }) => {
    test.setTimeout(420_000);
    const refno = '24384_22401';
    const branch = '24384_22402';
    const url = new URLSearchParams({ output_project: 'AvevaMarineSample', model_source: 'gen-model-v1', gm_backend: origin!,
      unit_refno: refno, scope: 'subtree', cursor: '221', playback: '1' });
    const bar = page.getByTestId('history-playback');
    const tree = page.getByTestId('history-tree');
    await page.goto('/?' + url.toString(), { waitUntil: 'domcontentloaded' });
    const ready = async (at: number) => {
      await expect(bar).toHaveAttribute('data-displayed', String(at), { timeout: 180_000 });
      await expect(tree).toHaveAttribute('data-loaded', String(at));
    };
    await expect(bar).toBeVisible({ timeout: 200_000 });
    await expect.poll(async () => (await bar.getByTestId('replay-confirm').isVisible()) || (await bar.getAttribute('data-displayed')) === '221', { timeout: 180_000 }).toBe(true);
    if (await bar.getByTestId('replay-confirm').isVisible()) await bar.getByTestId('replay-confirm').click();
    await ready(221);
    await bar.getByTestId('replay-pin-a').click();
    await bar.getByTestId('history-filter').click();
    const menu = bar.getByTestId('history-sessions');
    await bar.getByLabel('变更类型', { exact: true }).selectOption('reparented');
    await bar.getByRole('searchbox').fill('=24384/22403');
    await expect(menu.locator('option[value="222"]')).toHaveCount(1);
    await menu.selectOption('222');
    await ready(222);
    await expect(tree.getByTestId('history-change-24384_22403')).toContainText('改挂');
    await bar.getByTestId('replay-pin-b').click();
    await bar.getByRole('searchbox').fill('no-such-refno');
    await expect(bar).toContainText('0 次匹配');
    await expect(menu.locator('option[value="221"]')).toContainText('A');
    await expect(menu.locator('option[value="222"]')).toContainText('B');
    await tree.getByRole('button', { name: /^层级/ }).click();
    await tree.getByTestId('history-drill-' + branch).click();
    await expect(bar).toContainText(branch, { timeout: 175_000 });
    await ready(222);
    await bar.getByTestId('history-back').click();
    await expect(bar).toContainText(refno);
    await expect.poll(async () => (await bar.getByTestId('replay-confirm').isVisible()) || (await bar.getAttribute('data-displayed')) === '222', { timeout: 180_000 }).toBe(true);
    if (await bar.getByTestId('replay-confirm').isVisible()) await bar.getByTestId('replay-confirm').click();
    await ready(222);
    await expect(bar.getByTestId('replay-pin-a')).toContainText('221');
    await expect(bar.getByTestId('replay-pin-b')).toContainText('222');
    await expect(bar.getByRole('searchbox')).toHaveValue('no-such-refno');
    await expect(bar.getByLabel('变更类型', { exact: true })).toHaveValue('reparented');
    await page.screenshot({ path: test.info().outputPath('pipe-preserved-pins.png') });
    await bar.getByTestId('replay-exit').click();
    await expect(tree).toHaveCount(0);
  });

  test('历史树分页与父级展开逐节点一致，续页拒绝换源', async ({ request }) => {
    const params = new URLSearchParams({ dbnum: '8000', refno: '24384_22399', sesno: '15' });
    const manifest = await (await request.get(api('node/history-manifest?') + params)).json();
    params.set('revision', manifest.revision);
    const readTree = async () => {
      const result = await request.get(api('node/history-tree?') + params);
      expect(result.status()).toBe(200);
      return result.json();
    };
    const original = await readTree();
    expect(original.nodes.length).toBeGreaterThan(500);
    const all = [], changes = [];
    params.set('limit', '301');
    for (let n = 0; n < 1000; n++) {
      params.set('offset', String(n * 301));
      const page = await readTree();
      expect(page.revision).toEqual(manifest.revision);
      expect(page.total).toEqual(original.nodes.length);
      all.push(...page.nodes);
      changes.push(...page.changes);
      if (page.next_offset === null) break;
      expect(page.next_offset).toBe((n + 1) * 301);
    }
    expect(all).toEqual(original.nodes);
    expect(changes).toEqual(original.changes);
    const parent = '24384_22399';
    params.set('offset', '0');
    params.set('parent_refno', parent);
    const children = await readTree();
    expect(children.nodes).toEqual(all.filter(n => n.parent === parent));
    expect(children.changes).toEqual([]);
    params.delete('parent_refno');
    params.set('offset', '301');
    params.set('revision', 'stale');
    expect((await request.get(api('node/history-tree?') + params)).status()).toBe(503);
  });

  test('历史树、属性面板和单次保存的属性详情均拒绝失效的数据版本', async ({ request }) => {
    for (const path of [
      'node/history-tree?dbnum=8000&refno=24384_22399&sesno=15&revision=invalid',
      'element/attributes-at?dbnum=8000&refno=24384_24776&sesno=15&manifest_revision=invalid',
      'element/attribute-diff?dbnum=8000&refno=24384_24776&a=14&b=15&manifest_revision=invalid',
    ]) {
      const result = await request.get(api(path));
      expect(result.status()).toBe(503);
      expect(await result.json()).toMatchObject({ code: 'SOURCE_CHANGED' });
    }
  });

  test('删除支管后准确撤下历史成员并保留删除记录，拒绝错版', async ({ request }) => {
    const key = '24384_22399';
    const read = async (s: number) => {
      const params = new URLSearchParams({ refno: key, dbnum: '8000', sesno: String(s) });
      const manifest = await (await request.get(api('node/history-manifest?') + params)).json();
      params.set('revision', manifest.revision);
      const res = await request.get(api('node/history-tree?') + params);
      expect(res.ok()).toBeTruthy();
      return res.json();
    };
    const a = await read(643);
    const b = await read(645);
    const has = (tree: { nodes: { refno: string }[] }, ref: string) => tree.nodes.some(node => node.refno === ref);
    expect(has(a, '24384_26496')).toBe(true);
    expect(has(a, '24384_26497')).toBe(true);
    expect(has(b, '24384_26496')).toBe(false);
    expect(has(b, '24384_26497')).toBe(false);
    expect(b.changes).toEqual(expect.arrayContaining([expect.objectContaining({ refno: '24384_26497', kind: 'deleted' })]));
    const stale = await request.get(api('node/history-tree?dbnum=8000&refno=' + key + '&sesno=645&revision=invalid'));
    expect(stale.status()).toBe(503);
    expect(await stale.json()).toMatchObject({ code: 'SOURCE_CHANGED' });
  });
});
