import { expect, test, type Page } from '@playwright/test';

const backend = process.env.AMS_REPLAY_LIVE_URL;
const dbnum = 8000;
const site = '24384_22399';
const ttySite = process.env.AMS_REPLAY_SITE?.trim().replace('/', '_');
const base = () => (backend ?? '').replace(/\/$/, '') + '/api/v1/';
const key = (ref: string) => ref.replace('/', '_');

async function read<T>(path: string): Promise<T> {
  const response = await fetch(base() + path);
  if (!response.ok) throw new Error(path.split('?')[0] + ' HTTP ' + response.status);
  return response.json();
}

type PageData = { refno: string; dbnum: number; sesno: number; revision: string;
  total: number; next_offset: number | null; complete: boolean; units: { unit_refno: string; reuse_base: boolean }[] };

async function membership(sesno: number, previous?: PageData): Promise<PageData> {
  const units: PageData['units'] = [];
  let revision = previous?.revision;
  for (;;) {
    const params = new URLSearchParams({ dbnum: String(dbnum), refno: site, sesno: String(sesno), offset: String(units.length), limit: '200' });
    if (revision) params.set('revision', revision);
    if (previous) params.set('base_sesno', String(previous.sesno));
    const page = await read<PageData>('node/history-manifest?' + params);
    revision ??= page.revision;
    expect(revision).toBeTruthy();
    expect(page).toMatchObject({ revision, dbnum, sesno, complete: true });
    expect(key(page.refno)).toBe(site);
    units.push(...page.units);
    if (page.next_offset === null) {
      expect(units.length).toBe(page.total);
      expect(new Set(units.map(unit => key(unit.unit_refno))).size).toBe(page.total);
      return { ...page, units };
    }
    expect(page.next_offset).toBe(units.length);
    expect(page.units.length).toBeGreaterThan(0);
  }
}

function observe(page: Page) {
  const errors: string[] = [];
  const counts = new Map<string, number>();
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', response => {
    const url = new URL(response.url());
    if (!response.url().startsWith(base())) return;
    const path = url.pathname.slice('/api/v1/'.length);
    if (['node/history-manifest', 'model/history/geometry', 'element/attributes-at'].includes(path)) {
      counts.set(path, (counts.get(path) ?? 0) + 1);
      if (![200, 304, 503].includes(response.status())) errors.push(path + ' HTTP ' + response.status());
      if (path === 'model/history/geometry' && !url.searchParams.has('manifest_revision')) errors.push('geometry without revision');
    }
  });
  return { errors, counts };
}

async function openReplay(page: Page, refno: string, cursor: number) {
  const { errors, counts } = observe(page);
  const bar = page.getByTestId('history-playback');
  const button = (id: string) => page.getByTestId('replay-' + id);
  const params = new URLSearchParams({
    output_project: 'AvevaMarineSample', model_source: 'gen-model-v1', gm_backend: backend!,
    unit_refno: refno, scope: 'subtree', cursor: String(cursor), playback: '1',
  });
  const [model, history] = await Promise.all([
    read<{ versions: { sesno: number }[]; truncated: boolean }>('node/versions?scope=subtree&include_attributes=true&dbnum=8000&refno=' + refno + '&limit=5000'),
    read<{ entries: { sesno: number }[]; truncated: boolean }>('element/attribute-history?dbnum=8000&refno=' + refno + '&limit=5000'),
  ]);
  expect(model.truncated || history.truncated).toBe(false);
  const chain = [...new Set([...model.versions, ...history.entries].map(v => v.sesno))].sort((x, y) => x - y);
  const wait = async (s: number) => {
    await expect.poll(async () => {
      const alert = bar.getByRole('alert');
      if (await alert.isVisible()) throw new Error(await alert.innerText());
      return bar.getAttribute('data-displayed', { timeout: 15_000 });
    }, { timeout: 280_000, intervals: [100, 200, 500, 1000] }).toBe(String(s));
  };
  const seek = async (s: number) => {
    const index = chain.indexOf(s);
    expect(index).toBeGreaterThanOrEqual(0);
    await button('track').evaluate((el, i) => {
      (el as HTMLInputElement).value = String(i);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, index);
    await wait(s);
  };
  const split = async () => {
    await button('pin-b').click();
    await button('compare').click();
    await expect(page.getByTestId('model-unit-compare-summary')).toBeVisible({ timeout: 120_000 });
    await page.getByTestId('model-unit-compare-split-mode').click();
    await expect(page.getByTestId('viewer-model-unit-split-overlay')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('split.png') });
  };
  await page.goto('/?' + params.toString(), { waitUntil: 'domcontentloaded' });
  await expect(bar).toBeVisible({ timeout: 150_000 });
  await expect(bar).toHaveAttribute('data-count', String(chain.length));
  return { errors, counts, bar, button, chain, wait, seek, split };
}

// DTX stores each object's translation in design coordinates, before the viewer's
// scene transform. A split pass hides the inactive side between draws.
function positions(page: Page, side?: 'a' | 'b') {
  return page.evaluate(side => {
    type Layer = {
      getAllObjectIds(): string[];
      getVisibleObjectIds(): string[];
      getObjectMatrix(id: string): { elements: number[] } | null;
    };
    const layers = (window as unknown as { __dtxShowDbnumExtraLayers: Layer[] }).__dtxShowDbnumExtraLayers;
    const prefix = side ? 'unit-compare:' + side + ':' : 'unit-browse:';
    return layers.flatMap(layer => {
      const ids = side ? layer.getAllObjectIds() : layer.getVisibleObjectIds();
      return ids.filter(id => id.startsWith(prefix)).map(id => {
        const xyz = layer.getObjectMatrix(id)?.elements.slice(12, 15);
        const refno = id.split(':').at(-2);
        if (!refno || xyz?.length !== 3 || !xyz.every(Number.isFinite)) throw new Error('无效历史对象 ' + id);
        return { refno, xyz };
      });
    }).sort((a, b) => a.refno.localeCompare(b.refno) || a.xyz.join().localeCompare(b.xyz.join()));
  }, side);
}

/** Find the moved column from the rendered pixels, independently of the pick ray. */
async function pickTtyColumns(page: Page, refno: string, added: number, moved: number) {
  const canvas = page.locator('canvas.viewer').first();
  const sample = async () => {
    const png = (await canvas.screenshot({ scale: 'css' })).toString('base64');
    return page.evaluate(async data => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + data;
      await image.decode();
      const buffer = document.createElement('canvas');
      buffer.width = image.naturalWidth;
      buffer.height = image.naturalHeight;
      const { width, height } = buffer;
      const context = buffer.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, width, height).data;
      const mid = Math.floor(width / 2);
      return ([[0, mid], [mid, width]] as const).map(([left, right]) => {
        let count = 0, sumX = 0, sumY = 0, min: number = right, max: number = left;
        // Only the column is amber in this fixture. Exclude legends and controls.
        for (let y = Math.floor(height * 0.2); y < height * 0.8; y++) {
          for (let x = left; x < right; x++) {
            const at = (y * width + x) * 4;
            const r = pixels[at]!, g = pixels[at + 1]!, b = pixels[at + 2]!;
            if (r < 160 || r < g * 1.16 || g < 90 || g <= b * 1.7 || b > 114) continue;
            min = Math.min(min, x);
            max = Math.max(max, x);
            sumX += x;
            sumY += y;
            count++;
          }
        }
        return { count, inset: Math.min(min - left, right - max - 1),
          x: sumX / (count || 1), y: sumY / (count || 1) };
      });
    }, png);
  };
  let points: Awaited<ReturnType<typeof sample>> = [];
  await expect.poll(async () => {
    points = await sample();
    return points.every(c => c.count > 70 && c.inset > 2);
  }, { message: '分屏两侧应完整显示移动前后的立柱', timeout: 15_000 }).toBe(true);
  const bounds = await canvas.boundingBox();
  if (!bounds) throw new Error('没有可见的三维画布');
  for (const [index, side, session] of [[0, 'A', added], [1, 'B', moved]] as const) {
    const point = points[index]!;
    await page.mouse.click(bounds.x + point.x, bounds.y + point.y);
    await expect(page.getByTestId('properties-panel')).toContainText(refno);
    await expect(page.getByTestId('properties-version-pin-notice')).toContainText(side + ' · ' + session);
    await page.screenshot({ path: test.info().outputPath('picked-' + side + '.png') });
  }
}

test.describe('AMS · 真实服务历史回放', () => {
  test.skip(!backend, '需指定本机 AMS_REPLAY_LIVE_URL，本用例不使用响应替身');
  test.beforeEach(async () => {
    test.setTimeout(900_000);
    expect(new URL(backend!).hostname).toMatch(/^(127\.0\.0\.1|localhost)$/);
    const health = await read<{project: string; in_memory_db: boolean; build_id: string}>('health');
    expect(health).toMatchObject({ project: 'AvevaMarineSample', in_memory_db: false });
    test.info().annotations.push({ type:'build', description:health.build_id });
  });

  test('跨页清单、失效数据版本、删除前后及非单元保存会话几何', async () => {
    const a = await membership(643);
    const b = await membership(645, a);
    const deleted = '24384_26496';
    expect(a.units.some(u => key(u.unit_refno) === deleted)).toBe(true);
    expect(b.units.some(u => key(u.unit_refno) === deleted)).toBe(false);
    expect(b.units.some(u => u.reuse_base)).toBe(true);
    const stale = await fetch(base()+'node/history-manifest?dbnum=8000&refno='+site+'&sesno=645&revision=invalid');
    expect(stale.status).toBe(503);
    expect(await stale.json()).toMatchObject({ code: 'SOURCE_CHANGED' });
    const url = base()+'model/history/geometry?dbnum=8000&unit_refno=24384_23257&sesno=643&manifest_revision='+a.revision;
    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ sesno:643, dbnum, stats:{failed:0} });
    const etag = res.headers.get('etag');
    expect(etag).toBeTruthy();
    const hit = await fetch(url,{headers:{'If-None-Match':etag!}});
    expect(hit.status).toBe(304);
    expect(hit.headers.get('x-sesno')).toBe('643');
    console.log('AMS manifest', a.total, b.total, 'reuse', b.units.filter(u=>u.reuse_base).length);
  });

  test('SITE 连续播放和反复拖动十分钟后释放历史图层与属性绑定', async ({ page }) => {
    const duration = Number(process.env.AMS_REPLAY_LIVE_SOAK_MS || 0);
    test.skip(duration < 600_000, '需指定至少十分钟的 AMS_REPLAY_LIVE_SOAK_MS');
    test.setTimeout(duration + 600_000);
    const url = new URLSearchParams({ output_project: 'AvevaMarineSample', model_source: 'gen-model-v1',
      gm_backend: backend!, unit_refno: '24384_22399', scope: 'subtree', cursor: '15', playback: '1' });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      const frames: { sesno: number; result: string }[] = [];
      Object.assign(window, { replayAudit: frames });
      window.addEventListener('plant3d:history-replay-metrics', event => {
        const { sesno, result } = (event as CustomEvent).detail;
        frames.push({ sesno, result });
      });
    });
    await page.goto('/?' + url.toString(), { waitUntil: 'domcontentloaded' });
    const bar = page.getByTestId('history-playback');
    const tree = page.getByTestId('history-tree');
    await bar.getByTestId('replay-confirm').click({ timeout: 200_000 });
    await expect(tree).toHaveAttribute('data-loaded', '15', { timeout: 200_000 });
    await tree.getByTestId('tree-changes').click();
    await tree.getByTestId('history-change-24384_24776').click();
    await expect(page.getByTestId('properties-version-pin-notice')).toContainText('15');
    const count = Number(await bar.getAttribute('data-count'));
    expect(count).toBe(499);
    await bar.getByTestId('replay-speed').selectOption('4');
    const countReplayLayers = () => page.evaluate(() => {
      const layers = (window as unknown as { __dtxShowDbnumExtraLayers: { getVisibleObjectIds(): string[] }[] }).__dtxShowDbnumExtraLayers;
      return { layers: layers.length, objects: layers.flatMap(l => l.getVisibleObjectIds()).filter(id => id.startsWith('unit-browse:')).length };
    });
    const started = Date.now();
    let scrubs = 0;
    while (Date.now() - started < duration) {
      if ((await bar.getAttribute('data-playing')) !== 'true') await bar.getByTestId('replay-play').click();
      await page.waitForTimeout(6000);
      await bar.getByTestId('replay-track').evaluate((el, index) => {
        for (const value of [index + 2, index + 1, index]) {
          (el as HTMLInputElement).value = String(value);
          for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true }));
        }
      }, [2, 3, 60, 170, 310, 480][scrubs % 6]!);
      await expect.poll(async () => {
        const at = await bar.getAttribute('data-displayed');
        const expected = await bar.getByTestId('replay-track').getAttribute('aria-valuetext');
        return !!at && expected === '会话 ' + at && (await tree.getAttribute('data-loaded')) === at;
      }, { timeout: 170_000 }).toBe(true);
      expect(await bar.getByRole('alert').count()).toBe(0);
      expect(await countReplayLayers()).toMatchObject({ layers: 1 });
      scrubs++;
    }
    const metrics = await page.evaluate(() => (window as unknown as { replayAudit: { sesno: number; result: string }[] }).replayAudit);
    const displayed = metrics.filter(row => row.result === 'displayed');
    const report = { elapsed: Date.now() - started, scrubs, frames: displayed.length, cancelled: metrics.filter(row => row.result === 'cancelled').length, errors };
    console.log('AMS live soak', JSON.stringify(report));
    expect(scrubs).toBeGreaterThan(5);
    expect(displayed.length).toBeGreaterThan(scrubs);
    await bar.getByTestId('replay-exit').click();
    await expect(bar).toHaveCount(0);
    await expect(tree).toHaveCount(0);
    await expect.poll(countReplayLayers).toEqual({ layers: 0, objects: 0 });
    await expect(page.getByTestId('properties-version-pin-notice')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('空视口进入 SITE、播放暂停、拖动、A/B 分屏、还原和退出', async ({ page }) => {
    const manifest = await membership(643);
    const { errors, counts, bar, button, chain, wait, seek, split } = await openReplay(page, site, 643);
    const state = () => page.evaluate(() => {
      type View = { __dtxShowDbnumExtraLayers:{getVisibleObjectIds():string[]}[] };
      const layers=(window as unknown as View).__dtxShowDbnumExtraLayers;
      const ids = layers.flatMap(layer=>layer.getVisibleObjectIds()).filter(id=>id.startsWith('unit-browse:'));
      return { count:ids.length, members:new Set(ids.map(id=>id.split(':').at(-2))).size,
        deleted:ids.some(id=>id.includes(':24384_26497:')), layers:layers.length };
    });
    await expect(button('confirm')).toBeVisible({timeout:65_000});
    await button('confirm').click();
    await wait(643);
    const start = await state();
    expect(start.deleted).toBe(true);
    await expect(bar).toContainText(String(manifest.total)+' 个单元');
    await page.screenshot({path:test.info().outputPath('before.png')});
    await button('pin-a').click();
    await seek(645);
    const after=await state();
    expect(after.deleted).toBe(false);
    expect(after.members).toBeLessThan(start.members);
    await split();
    await button('return').click();
    await wait(645);
    await expect.poll(state,{timeout:80_000}).toEqual(after);
    await seek(626);
    await button('play').click();
    await expect.poll(async()=>Number(await bar.getAttribute('data-displayed')),{timeout:80_000}).toBeGreaterThan(626);
    await button('play').click();
    await expect(bar).toHaveAttribute('data-playing','false');
    await seek(630);
    await page.screenshot({path:test.info().outputPath('paused.png')});
    await button('exit').click();
    await expect(bar).toHaveCount(0);
    await expect.poll(state).toMatchObject({ layers:0,count:0 });
    console.log('AMS live',JSON.stringify({start,after,ticks:chain.length,requests:Object.fromEntries(counts),errors}));
    expect(counts.get('node/history-manifest')).toBeGreaterThan(1);
    expect(counts.get('model/history/geometry')).toBeGreaterThanOrEqual(manifest.total);
    expect(errors).toEqual([]);
  });

  test('TTY 新建 SITE · 底座、加柱、移动、复位及跨会话对比', async ({ page }) => {
    test.skip(!ttySite, '设置 AMS_REPLAY_SITE 和 AMS_REPLAY_SESSIONS（底座,加柱,移动,复位）');
    expect(ttySite).toMatch(/^\d+_\d+$/);
    const sessions = (process.env.AMS_REPLAY_SESSIONS ?? '').split(',').map(Number);
    expect(sessions, '需按顺序给出四次实际保存的会话号').toHaveLength(4);
    expect(sessions.every((n, i) => Number.isSafeInteger(n) && n > (sessions[i - 1] ?? 0))).toBe(true);
    const [created, added, moved, reset] = sessions as [number, number, number, number];
    // TTY 宏保存的尺寸和坐标以毫米计。用宏的已知位置独立核对三维结果。
    const baseCenter = [500000, 500000, 200];
    const left = [498500, 500000, 1600];
    const right = [501500, 500000, 1600];
    const { errors, counts, bar, button, chain, wait, seek, split } = await openReplay(page, ttySite!, created);
    expect(chain).toEqual(expect.arrayContaining(sessions));
    await wait(created);
    const baseObjects = await positions(page);
    expect(baseObjects).toHaveLength(1);
    expect(baseObjects[0]?.xyz).toEqual(baseCenter);
    await page.screenshot({ path: test.info().outputPath('base.png') });

    await button('speed').selectOption('0.5');
    await button('play').click();
    await wait(added);
    await expect(bar).toHaveAttribute('data-playing', 'true');
    await button('play').click();
    await expect(bar).toHaveAttribute('data-playing', 'false');
    await expect(bar).toHaveAttribute('data-displayed', String(added));
    const assembled = await positions(page);
    expect(assembled).toEqual(expect.arrayContaining(baseObjects));
    expect(assembled).toHaveLength(2);
    const column = assembled.find(item => item.refno !== baseObjects[0]?.refno);
    expect(column?.xyz).toEqual(left);
    await page.screenshot({ path: test.info().outputPath('assembled.png') });
    await button('pin-a').click();
    await seek(moved);
    const shifted = await positions(page);
    expect(shifted.map(o => o.refno)).toEqual(assembled.map(o => o.refno));
    expect(shifted).toEqual(expect.arrayContaining([
      ...baseObjects, { refno: column?.refno, xyz: right },
    ]));
    await expect(button('delta')).toContainText(/修改\s+[1-9]/);
    await page.screenshot({ path: test.info().outputPath('moved.png') });

    await split();
    await expect(page.getByTestId('model-unit-compare-summary')).toContainText(/修改\s+[1-9]/);
    expect(await positions(page, 'a')).toEqual(assembled);
    expect(await positions(page, 'b')).toEqual(shifted);
    if (!column) throw new Error('加柱后未找到立柱');
    await pickTtyColumns(page, column.refno, added, moved);
    await button('return').click();
    await wait(moved);
    await expect.poll(() => positions(page), { timeout: 80_000 }).toEqual(shifted);
    await seek(reset);
    expect(await positions(page)).toEqual(assembled);
    await page.screenshot({ path: test.info().outputPath('reset.png') });
    await seek(moved);
    expect(await positions(page)).toEqual(shifted);
    await seek(created);
    expect(await positions(page)).toEqual(baseObjects);
    await button('play').click();
    await wait(reset);
    expect(await positions(page)).toEqual(assembled);
    await button('exit').click();
    await expect(bar).toHaveCount(0);
    await expect.poll(() => positions(page)).toEqual([]);
    const report = { site: ttySite, sessions, chain, baseObjects, assembled, shifted, requests: Object.fromEntries(counts), errors };
    await test.info().attach('tty-history.json', { body: JSON.stringify(report, null, 2), contentType: 'application/json' });
    console.log('AMS TTY', JSON.stringify(report));
    expect(counts.get('node/history-manifest')).toBeGreaterThanOrEqual(sessions.length);
    expect(counts.get('model/history/geometry')).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  test('TTY 模型树入口、回放链接与重新进入', async ({ page }) => {
    const name = process.env.AMS_REPLAY_SITE_NAME?.trim().replace(/^\//, '');
    test.skip(!ttySite || !name, '指定 AMS_REPLAY_SITE、AMS_REPLAY_SITE_NAME 和四个 AMS_REPLAY_SESSIONS');
    const sessions = (process.env.AMS_REPLAY_SESSIONS ?? '').split(',').map(Number);
    expect(sessions).toHaveLength(4);
    const [created, , moved] = sessions as [number, number, number, number];
    const { bar, button, wait, seek, errors } = await openReplay(page, ttySite!, created);
    await wait(created);
    await button('exit').click();
    await expect(bar).toHaveCount(0);
    // 同名元素也出现在属性表，只有左侧站点行提供模型树菜单。
    await page.getByText('站点 ' + name, { exact: true }).first().click({ button: 'right' });
    const entry = page.getByTestId('model-tree-history-playback');
    await expect(entry).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('tree-menu.png') });
    await entry.click();
    await expect(bar).toHaveAttribute('data-count', String(sessions.length));
    await seek(moved);
    const before = await positions(page);
    expect(before).toHaveLength(2);
    await button('share').click();
    await expect.poll(() => new URL(page.url()).searchParams.get('cursor')).toBe(String(moved));
    const link = new URL(page.url());
    expect(link.searchParams.get('unit_refno')).toBe(ttySite);
    expect(link.searchParams.get('playback')).toBe('1');
    await page.goto('about:blank');
    await page.goto(link.href, { waitUntil: 'domcontentloaded' });
    await wait(moved);
    await expect.poll(() => positions(page)).toEqual(before);
    await page.screenshot({ path: test.info().outputPath('restored-link.png') });
    await button('exit').click();
    await expect(bar).toHaveCount(0);
    await expect.poll(() => positions(page)).toEqual([]);
    expect(errors).toEqual([]);
  });
});
