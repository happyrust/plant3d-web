import fs from 'node:fs/promises';
import path from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import type { ClearanceRecord } from '../src/clearance/domain/clearanceRecord';
import type { DimensionSystem } from '../src/dimension';
import type { Box3, Camera, Matrix4, Vector3 } from 'three';

// 仅供已连接真实 AvevaMarineSample 的前端运行。用屏幕坐标操作，场景接口只读。
const branchA = '24381_146830';
const branchB = '24381_146810';
const entry = '/?output_project=AvevaMarineSample&model_source=gen-model-v1';
const evidence = process.env.PIPE_DISTANCE_EVIDENCE_DIR;
const drawer = (page: Page) => page.getByTestId('pipe-distance-drawer');
const rows = (page: Page) => page.getByTestId('pipe-distance-result');
const action = (page: Page, name: string) => drawer(page).getByRole('button', { name, exact: true });

type LiveWindow = typeof window & {
  __dtxLayer: {
    getAllObjectIds(): string[];
    isObjectVisible(id: string): boolean;
    getObjectOpacity(id: string): number | null;
    getStats(): { totalObjects: number };
    getObjectBoundingBox(id: string): Box3;
    getGlobalModelMatrix(): Matrix4;
    closestPointToObject(id: string, point: Vector3): { distance: number } | null;
  };
  __dtxViewer: { camera: Camera; canvas: HTMLCanvasElement };
  __viewerContext: { dimensionSystem: { value: Pick<DimensionSystem, 'viewport'> } };
  __plant3dPipeDistanceE2E: { getSnapshot(): {
    selectedBranRefnos: string[];
    selectedTubeKeys: string[];
    detectError: string | null;
    nearbyGroup: { sourceRefno: string; radiusMm: number; candidateRefnos: string[]; records: ClearanceRecord[] } | null;
    visibleResults: ClearanceRecord[];
    results: ClearanceRecord[];
  } };
};

test.skip(process.env.PIPE_DISTANCE_LIVE_AMS !== '1', '需使用 AMS 真实数据源');
test.use({ viewport: { width: 1520, height: 960 }, locale: 'zh-CN', video: 'off' });
test.setTimeout(120_000);

async function save(name: string, data: unknown) {
  if (evidence) await fs.writeFile(path.join(evidence, name + '.json'), JSON.stringify(data, null, 2));
}

async function capture(page: Page, name: string) {
  if (evidence) await page.screenshot({ path: path.join(evidence, name + '.png') });
}

function snapshot(page: Page) {
  return page.evaluate(() => (window as LiveWindow).__plant3dPipeDistanceE2E.getSnapshot());
}

function dimensions(page: Page) {
  return page.evaluate(() => {
    const api = window as LiveWindow;
    const canvas = api.__dtxViewer.canvas.getBoundingClientRect();
    const { viewport } = api.__viewerContext.dimensionSystem.value;
    // 管道自动标注也会随测量显示。只排除注册为 MBD 的图元，保留测量、净距和未注册的标签。
    return viewport.getLayouts()
      .filter(({ dimensionId }) => viewport.externalRegistry.visibleRecord(dimensionId)?.source !== 'mbd')
      .flatMap(({ labelBounds: box, primitives, derived }) => {
        const glyph = primitives.find(p => p.kind === 'glyph-run');
        if (!glyph || !box.width || !derived.formattedLabel) return [];
        // 斜向数字的外接矩形含空白。把箭头顶点转回文字坐标，检查实际字框。
        const bounds = glyph.unrotatedBounds ?? glyph.bounds;
        const [cx, cy] = glyph.rotationCenter ?? [0, 0];
        const cos = Math.cos(glyph.rotationRad ?? 0);
        const sin = Math.sin(glyph.rotationRad ?? 0);
        const arrows = primitives.flatMap(p => p.kind === 'line' && p.part === 'arrow' ? [p.from, p.to] : []);
        const overlaps = arrows.filter(([x, y]) => {
          const flatX = cx + (x - cx) * cos + (y - cy) * sin;
          const flatY = cy - (x - cx) * sin + (y - cy) * cos;
          return flatX > bounds.x && flatX < bounds.x + bounds.width
            && flatY > bounds.y && flatY < bounds.y + bounds.height;
        });
        return [{
          text: derived.formattedLabel,
          arrowOverlaps: overlaps.length,
          left: canvas.left + box.x,
          right: canvas.left + box.x + box.width,
          top: canvas.top + box.y,
          bottom: canvas.top + box.y + box.height,
          canvasTop: canvas.top,
          canvasBottom: canvas.bottom,
          canvasRight: canvas.right,
        }];
      });
  });
}

function sceneState(page: Page) {
  return page.evaluate(() => {
    const layer = (window as LiveWindow).__dtxLayer;
    return layer.getAllObjectIds().sort().map(id => ({
      id,
      refno: id.split(':')[1]!,
      visible: layer.isObjectVisible(id),
      opacity: layer.getObjectOpacity(id),
    }));
  });
}

async function checkNearbyIsolation(page: Page, hits: ClearanceRecord[]) {
  // 这根直管距源管 769.3 mm，应淡化。500 mm 内的阀门、弯管等实际最近构件应保留实体。
  const outside = '24381_146105';
  const keep = new Set([branchA, ...hits.map(r => r.provenance.target.segmentRefno!)]);
  // 周边列表先返回，命中的管道随后补装。等它们可见后再记录对照管加载前的场景。
  await expect.poll(async () => {
    const visible = new Set((await sceneState(page)).filter(o => o.visible).map(o => o.refno));
    return [...keep].filter(refno => !visible.has(refno));
  }).toEqual([]);
  const initialIds = new Set((await sceneState(page)).map(o => o.id));
  await searchAndShow(page, '24381/146105', outside, true);
  await expect.poll(async () => (await sceneState(page)).some(o => o.refno === outside && o.visible)).toBe(true);
  await locate(page, 0, 33);
  const before = await sceneState(page);
  const control = before.filter(o => !initialIds.has(o.id));
  expect(control).toHaveLength(18);
  const isolate = page.getByTestId('pipe-distance-nearby-isolate');
  await expect(isolate).toHaveAttribute('aria-pressed', 'false');
  await isolate.click();
  await expect(isolate).toHaveAttribute('aria-pressed', 'true');
  await expect(isolate).toHaveText('恢复场景');
  await expect.poll(async () => (await sceneState(page)).filter(o => o.refno === outside && o.visible && o.opacity! < 1).length)
    .toBeGreaterThan(0);
  const isolated = await sceneState(page);
  await save('isolation', { before, isolated });
  expect(isolated.filter(o => initialIds.has(o.id))).toEqual(before.filter(o => initialIds.has(o.id)));
  expect(isolated.filter(o => o.visible && o.opacity! < 1).map(o => o.id)).toEqual(control.map(o => o.id));
  await expect(page.getByText('已加载 18 个模型对象', { exact: true })).toBeHidden();
  await capture(page, '08-isolated');
  expect([...keep].filter(refno => !isolated.some(o => o.refno === refno && o.visible && o.opacity === 1))).toEqual([]);
  await isolate.click();
  await expect(isolate).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => sceneState(page)).toEqual(before);
  await capture(page, '09-restored');
  await isolate.click();
  await expect.poll(async () => (await sceneState(page)).filter(o => o.refno === outside && o.opacity! < 1).length)
    .toBeGreaterThan(0);
  await drawer(page).getByTitle('关闭管道距离').click();
  await expect.poll(() => sceneState(page)).toEqual(before);
  await save('isolation', { before, isolated, afterClose: await sceneState(page) });
}

async function waitForModel(page: Page, count: number) {
  await page.waitForFunction(n => (window as LiveWindow).__dtxLayer?.getStats().totalObjects === n, count);
}

async function openPair(page: Page) {
  await page.goto(entry + '&show_refno=' + branchA + ',' + branchB + '&show_refno_select=0', { waitUntil: 'domcontentloaded' });
  await waitForModel(page, 30);
}

async function command(page: Page, id = 'panel.pipeDistance') {
  await page.locator('[data-ribbon-tab="measurement"]:visible').first().click();
  await page.locator('[data-command="' + id + '"]:visible').first().click();
  if (id === 'panel.pipeDistance') {
    await expect(drawer(page)).toBeVisible();
    if (await action(page, '清空选择').isVisible()) await action(page, '清空选择').click();
  }
}

// 按当前相机投影两根管道各自最长的直段。树加载和链接加载的对象序号及相机位置不同。
function straightSegments(page: Page) {
  return page.evaluate(refnos => {
    const { __dtxLayer: layer, __dtxViewer: viewer } = window as LiveWindow;
    const canvas = viewer.canvas.getBoundingClientRect();
    return refnos.map(refno => {
      const boxes = layer.getAllObjectIds().filter(id => id.startsWith('o:' + refno + ':'))
        .map(id => layer.getObjectBoundingBox(id));
      const length = (box: Box3) => box.min.distanceTo(box.max);
      const box = boxes.sort((a, b) => length(b) - length(a))[0]!;
      const p = box.getCenter(box.min.clone()).project(viewer.camera);
      return { x: Math.round(canvas.left + canvas.width * (1 + p.x) / 2), y: Math.round(canvas.top + canvas.height * (1 - p.y) / 2) };
    });
  }, [branchA, branchB]);
}

async function clickSegments(page: Page, unit?: '根' | '段') {
  // poll 首次立即执行。让两次投影至少跨过一个轮询间隔，避免在相机飞行的同一帧误判稳定。
  let previous: Awaited<ReturnType<typeof straightSegments>> = [];
  await expect.poll(async () => {
    const current = await straightSegments(page);
    const stable = JSON.stringify(current) === JSON.stringify(previous);
    previous = current;
    return stable;
  }, { intervals: [300] }).toBe(true);
  for (const [index, point] of previous.entries()) {
    await page.mouse.move(point.x, point.y, { steps: 5 });
    await page.mouse.click(point.x, point.y, { delay: 85 });
    if (unit) await expect(page.getByTestId('pipe-distance-picking')).toContainText('本次已选 ' + (index + 1) + ' ' + unit);
    else if (!index) await expect(page.locator('body')).toContainText('请选择另一根管道');
  }
  if (unit) await page.keyboard.press('Enter');
}

async function searchAndShow(page: Page, keyword: string, refno: string, doubleClick: boolean) {
  await page.getByTestId('model-tree-name-input').fill(keyword);
  const hit = page.getByTestId('model-tree-search-results').getByRole('button').first();
  if (doubleClick) await hit.dblclick();
  else await hit.click();
  const eye = page.locator('[data-refno="' + refno + '"]').getByTestId('model-tree-eye');
  await expect(eye).toHaveAccessibleName('显示模型');
  await eye.click();
  await expect(eye).toHaveAccessibleName('隐藏模型');
}

async function locate(page: Page, index: number, ...values: number[]) {
  const row = rows(page).nth(index);
  await row.getByTitle('定位', { exact: true }).click();
  await expect(row).toHaveAttribute('data-drawn', 'true');
  await page.mouse.move(20, 20);
  // 视角飞行用时 800 ms，补装周边管道后还会再次定位。等相机和标注都稳定再检查。
  const start = Date.now();
  const panel = (await drawer(page).boundingBox())!;
  const expected = values.slice().sort((a, b) => a - b);
  let previous: Awaited<ReturnType<typeof dimensions>> = [];
  let stableSince = start;
  await expect.poll(async () => {
    const labels = (await dimensions(page)).sort((a, b) => parseFloat(a.text) - parseFloat(b.text));
    const stable = labels.length === previous.length && labels.every((label, i) => {
      const last = previous[i]!;
      return label.text === last.text && Math.abs(label.left - last.left) < 0.5 && Math.abs(label.top - last.top) < 0.5;
    });
    previous = labels;
    if (!stable) stableSince = Date.now();
    return Date.now() - start > 800 && Date.now() - stableSince > 350
      && labels.length === expected.length && labels.every((label, i) =>
      parseFloat(label.text) === expected[i] && label.left > panel.x + panel.width
        && label.right <= label.canvasRight && label.top >= label.canvasTop && label.bottom <= label.canvasBottom);
  }, { intervals: [200, 300, 400, 500] }).toBe(true);
  await save('layout-' + values.join('-'), { labels: previous, panel });
  expect(previous.filter(l => l.arrowOverlaps)).toEqual([]);
  const label = previous.find(l => parseFloat(l.text) === values[0])!;
  await page.mouse.move((label.left + label.right) / 2, (label.top + label.bottom) / 2);
  const tooltip = page.getByTestId('dimension-hover-tooltip');
  await expect(tooltip).toContainText(label.text);
  await page.mouse.move(20, 20);
  await expect(tooltip).toBeHidden();
}

const errors: string[] = [];
const requests: { path: string; status: number; lod: string | null }[] = [];
test.beforeEach(async ({ page }) => {
  if (evidence) await fs.mkdir(evidence, { recursive: true });
  errors.length = requests.length = 0;
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    const url = new URL(response.url());
    if (/^\/api\/v1\/(spatial|model|meshes|tree|search|element)\b/.test(url.pathname)) {
      requests.push({ path: url.pathname, status: response.status(), lod: url.searchParams.get('lod') });
    }
  });
});

test.afterEach(async ({ page }, info) => {
  await save(info.title.split(' ')[0] + '-requests', { requests, errors });
  await page.goto('about:blank');
  expect(errors).toEqual([]);
  expect(requests).toContainEqual(expect.objectContaining({ path: '/api/v1/model/records', status: 200 }));
  expect(requests.filter(r => r.status >= 400 && !(r.status === 404 && r.lod === '1' && r.path.includes('/meshes/')))).toEqual([]);
});

test('AMS-01 从空树定位两根管道，核对外表面净距、周边净距及单条标注', async ({ page }) => {
  await page.goto(entry, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('model-tree-row').first()).toBeVisible();
  await searchAndShow(page, '24381/146830', branchA, true);
  await waitForModel(page, 15);
  await searchAndShow(page, '=24381/146810', branchB, false);
  await waitForModel(page, 30);
  await command(page);
  await action(page, '点选').click();
  await clickSegments(page, '根');
  await expect(drawer(page)).toContainText('已选 2 根管道');
  await capture(page, '01-selected');
  await page.getByTestId('pipe-distance-detect').click();
  await expect(rows(page)).toHaveCount(1);
  const pair = await snapshot(page);
  await save('pairSnapshot', pair);
  expect(pair.detectError).toBeNull();
  expect(pair.selectedBranRefnos).toEqual([branchA, branchB]);
  expect(pair.visibleResults[0]!.provenance.method).toBe('surface-to-surface');
  expect(pair.visibleResults[0]!.snapshot!.distanceM * 1000).toBeCloseTo(184.495, 2);
  await page.setViewportSize({ width: 1366, height: 768 });
  await rows(page).first().getByText('测量依据').click();
  await expect(rows(page).first().locator('details p')).toContainText('184.5 mm');
  await locate(page, 0, 184);
  await capture(page, '02-surface');
  await drawer(page).getByTitle('移除管道 ' + branchB).click();
  await action(page, '检测周边净距').click();
  await expect(page.getByTestId('pipe-distance-nearby-group')).toBeVisible({ timeout: 45_000 });
  const nearby = await snapshot(page);
  await save('nearbySnapshot', nearby);
  await expect(rows(page)).toHaveCount(15);
  const crossing = rows(page).filter({ hasText: '24381_144960' });
  await expect(crossing.getByTestId('pipe-local-angle')).toContainText('89.93°');
  await expect(rows(page).filter({ hasText: '24381_145870' }).getByTestId('pipe-local-angle')).toHaveCount(0);
  await crossing.getByText('测量依据').click();
  await expect(crossing.locator('details p')).toContainText('24381_146833~24381_146836');
  await expect(crossing.locator('details p')).toContainText('目标相对源点高差');
  await capture(page, '03-crossing');
  await crossing.getByText('测量依据').click();
  await expect(page.getByTestId('pipe-distance-notice')).toContainText('2 对超出 500 mm；1 对相连，不计净距');
  expect(nearby.detectError).toBeNull();
  expect(nearby.nearbyGroup).toMatchObject({ sourceRefno: branchA, radiusMm: 500 });
  expect(nearby.nearbyGroup!.candidateRefnos).toHaveLength(18);
  expect(nearby.nearbyGroup!.records).toHaveLength(15);
  expect(nearby.nearbyGroup!.records.every(r => r.snapshot!.distanceM <= 0.5 && r.provenance.method === 'surface-to-surface')).toBe(true);
  await expect.poll(async () => (await dimensions(page)).length).toBe(15);
  await page.getByTestId('pipe-distance-only-active').check();
  await expect(rows(page).first()).toContainText('24381_145870');
  await rows(page).first().getByText('测量依据').click();
  await expect(rows(page).first().locator('details p')).toContainText('32.7 mm');
  await locate(page, 0, 33);
  await capture(page, '03-nearby');
  const second = parseFloat(await rows(page).nth(1).locator('strong').innerText());
  await locate(page, 1, second);
  await capture(page, '04-switch');
  const first = rows(page).first();
  await first.getByTitle('隐藏该条标注').click();
  await expect(first).toHaveAttribute('data-hidden', 'true');
  await first.getByTitle('定位', { exact: true }).click();
  await expect(first).toHaveAttribute('data-drawn', 'true');
  await expect.poll(async () => (await dimensions(page)).length).toBe(0);
  await first.getByTitle('显示该条标注').click();
  await expect.poll(async () => (await dimensions(page)).map(l => parseFloat(l.text))).toEqual([33]);
  await checkNearbyIsolation(page, nearby.nearbyGroup!.records);
  await expect.poll(async () => (await dimensions(page)).length).toBe(15);
});

test('AMS-02 框选整管去重，点选直段核对名义间隔和中心距', async ({ page }) => {
  await openPair(page);
  await command(page);
  await action(page, '框选').click();
  await page.mouse.move(369, 297);
  await page.mouse.down();
  await page.mouse.move(1194, 820, { steps: 15 });
  await page.mouse.up();
  await expect(drawer(page)).toContainText('已选 2 根管道');
  expect((await snapshot(page)).selectedBranRefnos.sort()).toEqual([branchB, branchA]);
  await capture(page, '05-box');
  await action(page, '清空选择').click();
  await action(page, '连排相邻').click();
  await action(page, '直段').click();
  await action(page, '点选').click();
  await clickSegments(page, '段');
  await page.getByTestId('pipe-row-both-metrics').getByRole('checkbox').check();
  await expect(rows(page)).toHaveCount(2);
  const row = await snapshot(page);
  await save('rowSnapshot', row);
  expect(row.selectedTubeKeys).toHaveLength(2);
  const mm = (metric: string) => row.results.find(r => r.pipeRow?.metric === metric)!.snapshot!.distanceM * 1000;
  expect(mm('derived-gap')).toBeCloseTo(184.494, 2);
  expect(mm('center-distance')).toBeCloseTo(205.794, 2);
  const common = page.getByTestId('pipe-row-common');
  await common.locator(':scope > summary').click();
  await expect(common).toContainText('中心跨度 205.8 mm');
  await expect(common).toContainText('名义外宽 227.1 mm');
  await expect(common).toContainText('最小名义间隔 184.5 mm');
  const levels = common.getByTestId('pipe-section-levels');
  await levels.locator('summary').click();
  await expect(levels).toContainText('中心 Z 24237.9');
  await expect(levels).toContainText('目录外径 21.3');
  await expect(levels).toContainText('管底 Z 24227.3');
  await expect(levels).toContainText('管顶 Z 24248.6');
  await capture(page, '06-levels');
  await levels.locator('summary').click();
  await common.getByRole('button', { name: '定位最小名义间隔' }).click();
  await capture(page, '06-section');
  await common.locator(':scope > summary').click();
  await rows(page).first().getByText('测量依据').click();
  await expect(rows(page).first().locator('details p')).toContainText('205.8 mm');
  await locate(page, 0, 206, 184);
  await capture(page, '06-row');

  // 缩窄画布后，左侧面板应收起，定位到的两条标注仍可直接查看。
  await page.setViewportSize({ width: 1120, height: 720 });
  await expect.poll(async () => page.evaluate(() => {
    const canvas = (window as LiveWindow).__dtxViewer.canvas.getBoundingClientRect();
    return canvas.right - document.querySelector('[data-testid="pipe-distance-drawer"]')!.getBoundingClientRect().right;
  })).toBeLessThan(300);
  await rows(page).first().getByTitle('定位', { exact: true }).click();
  await expect(drawer(page).getByTitle('展开管道距离')).toBeVisible();
  await page.mouse.move(20, 20);
  const header = (await drawer(page).boundingBox())!;
  const start = Date.now();
  await expect.poll(async () => {
    const labels = await dimensions(page);
    return Date.now() - start > 1000 && labels.length === 2
      && labels.every(l => !l.arrowOverlaps && l.top > header.y + header.height && l.bottom < l.canvasBottom
        && l.left >= header.x && l.right <= l.canvasRight);
  }).toBe(true);
  await save('layout-narrow', { labels: await dimensions(page), header });
  await capture(page, '10-narrow');
  await drawer(page).getByTitle('展开管道距离').click();
  await expect(rows(page)).toHaveCount(2);
});

test('AMS-03 用管间中心距测量整根管，保留五对平行直段的尺寸', async ({ page }) => {
  await openPair(page);
  await command(page, 'measurement.pipe_to_pipe');
  await clickSegments(page);
  await expect(page.locator('body')).toContainText(/5 对平行直段，最小中心距 206\s*mm/);
  await expect.poll(async () => (await dimensions(page)).map(l => parseFloat(l.text)).sort((a, b) => a - b))
    .toEqual([206, 207, 208, 339, 2143]);
  await page.mouse.move(20, 20);
  await expect(page.getByText('已加载 30 个模型对象', { exact: true })).toBeHidden();
  const labels = await dimensions(page);
  await save('centerDimensions', labels);
  expect(labels).toHaveLength(5);
  expect(labels.filter(label => label.arrowOverlaps)).toEqual([]);
  await capture(page, '07-center');
});

test('AMS-04 直接点一根直管检测周边，定位最近阀门', async ({ page }) => {
  await openPair(page);
  await command(page);
  await action(page, '点选').click();
  await expect(page.getByText('已加载 30 个模型对象', { exact: true })).toBeHidden();
  const [a] = await straightSegments(page);
  await page.mouse.click(a!.x, a!.y, { delay: 85 });
  await expect(page.getByTestId('pipe-distance-picking')).toContainText('本次已选 1 根');
  await page.keyboard.press('Enter');
  await action(page, '检测周边净距').click();
  await expect(rows(page)).toHaveCount(15, { timeout: 45_000 });
  const { nearbyGroup, detectError } = await snapshot(page);
  expect(detectError).toBeNull();
  expect(nearbyGroup).toMatchObject({ sourceRefno: branchA, radiusMm: 500 });
  await save('singleNearby', nearbyGroup);
  await expect(rows(page).first()).toContainText('24381_145870');
  await page.getByTestId('pipe-distance-only-active').check();
  await rows(page).first().getByText('测量依据').click();
  await locate(page, 0, 33);
  await capture(page, '12-single');
});

// 将已保存的设计坐标还原到场景坐标，独立核对两个端点是否在各自的三角网上。
async function componentEvidence(page: Page) {
  return page.evaluate(refnos => {
    const layer = (window as LiveWindow).__dtxLayer;
    const key = Object.keys(localStorage).find(k => k.startsWith('plant3d-clearance-v1:'));
    if (!key) return null;
    const { records } = JSON.parse(localStorage.getItem(key)!) as { records: ClearanceRecord[] };
    const record = records.find(r => r.inputs.sourceRefno === refnos[0] && r.inputs.targetRefno === refnos[1]);
    if (!record?.snapshot) return null;
    const matrix = layer.getGlobalModelMatrix();
    const ends = [record.snapshot.sourcePoint, record.snapshot.targetPoint];
    const witnesses = refnos.map((refno, i) => {
      const size = (id: string) => {
        const box = layer.getObjectBoundingBox(id);
        return box.min.distanceTo(box.max);
      };
      const id = layer.getAllObjectIds().filter(id => id.startsWith('o:' + refno + ':'))
        .sort((a, b) => size(b) - size(a))[0]!;
      const scale = layer.getObjectBoundingBox(id).min.clone().setFromMatrixScale(matrix);
      const scene = scale.clone().fromArray(ends[i]!).divide(scale).applyMatrix4(matrix);
      const closest = layer.closestPointToObject(id, scene)!;
      return { id, point: scene.toArray(), residualMm: closest.distance * 1000 };
    });
    return { record, witnesses };
  }, [branchA, branchB]);
}

test('AMS-05 构件最近点的两端都落在实际管壁，保留估算标记和两个编号', async ({ page }) => {
  await openPair(page);
  await command(page, 'measurement.object_to_object');
  await expect(page.getByText('已加载 30 个模型对象', { exact: true })).toBeHidden();
  const panel = page.getByTestId('object-measure-drawer');
  const points = await straightSegments(page);
  for (const { x, y } of points) await page.mouse.click(x, y, { delay: 85 });
  await page.mouse.move(20, 20);
  await expect(panel).toContainText('估算距离');
  await expect(panel).toContainText(branchA);
  await expect(panel).toContainText(branchB);
  await expect(panel).not.toContainText('等待选择');
  await expect.poll(async () => (await dimensions(page)).map(l => l.text)).toEqual([expect.stringMatching(/^≈184\s*mm$/)]);
  await expect.poll(() => componentEvidence(page)).not.toBeNull();
  const result = (await componentEvidence(page))!;
  await save('component', result);
  expect(result.record.provenance.method).toBe('sampled-object');
  expect(result.record.provenance.accuracyClass).toBe('approximate-sampled');
  expect(result.record.snapshot!.distanceM * 1000).toBeCloseTo(184.495, 2);
  for (const witness of result.witnesses) expect(witness.residualMm).toBeLessThan(0.001);
  await capture(page, '13-component');
  await page.mouse.click(points[0]!.x, points[0]!.y, { delay: 85 });
  await expect(panel).toContainText('请选择第二个构件');
  await expect(panel).not.toContainText(branchB);
  await panel.getByRole('button', { name: '重置选择' }).click();
  await expect(panel).not.toContainText(branchA);
});

test('AMS-06 不预加载连接点，连续点两根管测轴线距离，分量按需显示', async ({ page }) => {
  await openPair(page);
  await command(page, 'measurement.shortest');
  await expect(page.getByText('已加载 30 个模型对象', { exact: true })).toBeHidden();
  const axes = page.getByTestId('measurement-shortest-axis-toggle');
  await expect(axes).not.toBeChecked();
  const points = await straightSegments(page);
  for (const { x, y } of points) await page.mouse.click(x, y, { delay: 50 });
  await page.mouse.move(20, 20);
  await expect(page.getByTestId('measurement-shortest-info')).toHaveText('平行直管轴线，起点取首次拾取位置', { timeout: 20_000 });
  await expect(page.getByTestId('measurement-result-row-distance')).toContainText(/206\s*mm/);
  await expect(page.locator('[data-testid^="measurement-result-row-offset-"]')).toHaveCount(3);
  await expect(page.locator('[data-testid^="measurement-summary-"]')).toHaveCount(1);
  await expect(page.locator('body')).not.toContainText(/P-Point|TUBI 轴线|BEND P/);
  await expect.poll(async () => (await dimensions(page)).map(l => l.text)).toEqual([expect.stringMatching(/^206\s*mm$/)]);
  const main = await dimensions(page);
  expect(main[0]!.arrowOverlaps).toBe(0);
  await expect(page.getByText('选第二项（线）', { exact: true })).toBeHidden();
  await capture(page, '14-shortest');
  await axes.check();
  await expect.poll(async () => (await dimensions(page)).length).toBe(4);
  await save('shortest', { points, main, withAxes: await dimensions(page) });
  await axes.uncheck();
  await expect.poll(async () => (await dimensions(page)).length).toBe(1);
  await expect(page.getByTestId('measurement-result-row-distance')).toContainText(/206\s*mm/);
});

type MeasurementScene = {
  __dtxLayer: {
    getAllObjectIds(): string[];
    setAllVisible(visible: boolean): void;
    setObjectsVisible(ids: string[], visible: boolean): void;
  };
  __viewerContext: {
    viewerRef: { value: { scene: { setObjectsVisible(ids: string[], visible: boolean): void }; requestRender(): void } };
    dimensionSystem: {value: DimensionSystem};
  };
};

async function setSceneVisibility(page: Page, key: string, visible: boolean) {
  await page.evaluate(({key,visible})=>{
    const {__viewerContext:context,__dtxLayer:layer}=window as unknown as MeasurementScene;
    const viewer=context.viewerRef.value;
    if(key==='all')layer.setAllVisible(visible);
    else if(key.startsWith('o:'))layer.setObjectsVisible([key],visible);
    else viewer.scene.setObjectsVisible([key],visible);
    viewer.requestRender();
  },{key,visible});
}

function linkedDimensions(page:Page, source:string) {
  return page.evaluate(source=>{
    const {viewport,externalRegistry:registry}=(window as unknown as MeasurementScene).__viewerContext.dimensionSystem.value;
    const items=registry.snapshot.records.filter(r=>r.source===source);
    const ids=new Set(items.map(r=>r.id));
    return {
      records:items.map(r=>({id:r.id,refs:r.modelRefs})),
      visible:registry.snapshot.visibleRecords.filter(r=>ids.has(r.id)).map(r=>r.id),
      drawn:viewport.getLayouts().filter(r=>ids.has(r.dimensionId)).map(r=>r.dimensionId),
      manual:[...registry.snapshot.hiddenIds].filter(id=>ids.has(id)),
      selected:viewport.getSelection(),
    };
  },source);
}

test('AMS-07 隐藏任一端时收起净距、落点和选中，全部恢复时保留手动隐藏', async ({page},info)=>{
  await openPair(page);
  await command(page);
  await action(page, '点选').click();
  await clickSegments(page,'根');
  await page.getByTestId('pipe-distance-detect').click();
  await expect(rows(page)).toHaveCount(1);
  const state=()=>linkedDimensions(page,'clearance');
  await expect.poll(async()=>(await state()).drawn.length).toBeGreaterThanOrEqual(2);
  const before=await state();
  const reading=before.visible.find(id=>!id.includes('surface-end-points'))!;
  expect(before.records.find(row=>row.id===reading)?.refs).toEqual(expect.arrayContaining([branchA,branchB]));
  await page.evaluate(id=>{
    (window as unknown as MeasurementScene).__viewerContext.dimensionSystem.value.viewport.setSelection(id);
  },reading);
  await page.screenshot({path:info.outputPath('visible.png')});
  await setSceneVisibility(page,branchA,false);
  await expect.poll(async()=>(await state()).drawn).toEqual([]);
  const hidden=await state();
  expect(hidden.records).toEqual(before.records);
  expect(hidden.visible).toEqual([]);
  expect(hidden.selected).not.toBe(reading);
  expect(hidden.manual).toEqual([]);
  await page.screenshot({path:info.outputPath('hidden.png')});
  await setSceneVisibility(page,branchB,false);
  await setSceneVisibility(page,branchA,true);
  await expect.poll(async()=>(await state()).visible).toEqual([]);
  await setSceneVisibility(page,branchB,true);
  await expect.poll(async()=>(await state()).drawn).toEqual(before.drawn);
  await page.screenshot({path:info.outputPath('restored.png')});
  await setSceneVisibility(page,'all',false);
  await expect.poll(async()=>(await state()).drawn).toEqual([]);
  await page.evaluate(id=>(window as unknown as MeasurementScene).__viewerContext.dimensionSystem.value.externalRegistry.setHidden(id,true),reading);
  await setSceneVisibility(page,'all',true);
  await expect.poll(async()=>(await state()).manual).toEqual([reading]);
  await expect.poll(async()=>(await state()).visible).not.toContain(reading);
  await page.evaluate(id=>(window as unknown as MeasurementScene).__viewerContext.dimensionSystem.value.externalRegistry.setHidden(id,false),reading);
  await expect.poll(async()=>(await state()).drawn).toEqual(before.drawn);
  await fs.writeFile(info.outputPath('model-visibility.json'),JSON.stringify({before,hidden,restored:await state()},null,2));
});

test('AMS-08 轴线距离及三条分量线跟随拾取模型显隐，重现后保持原值',async({page},info)=>{
  await openPair(page);
  await command(page,'measurement.shortest');
  const points=await straightSegments(page);
  for(const {x,y} of points)await page.mouse.click(x,y,{delay:50});
  await page.mouse.move(20,20);
  await expect(page.getByTestId('measurement-result-row-distance')).toContainText(/206\s*mm/);
  await page.getByTestId('measurement-shortest-axis-toggle').check();
  const state=()=>linkedDimensions(page,'xeokit-measurement');
  await expect.poll(async()=>(await state()).drawn.length).toBe(4);
  const before=await state();
  await setSceneVisibility(page,branchA,false);
  await expect.poll(async()=>(await state()).drawn).toEqual([]);
  const hidden=await state();
  expect(hidden.records).toEqual(before.records);
  await setSceneVisibility(page,branchA,true);
  await expect.poll(async()=>(await state()).drawn).toEqual(before.drawn);
  await expect(page.getByTestId('measurement-result-row-distance')).toContainText(/206\s*mm/);
  await fs.writeFile(info.outputPath('axes-visibility.json'),JSON.stringify({before,hidden,restored:await state()},null,2));
});
