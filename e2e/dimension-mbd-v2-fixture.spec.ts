import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, test, type Page } from '@playwright/test';

/**
 * 默认 CI 门禁：用 rs-mbd CLI 真实生成物打通
 * `HTTP 装载 → V2 契约 → source_mm→design_m → externalRegistry → scene painter → SVG`
 * 纵向链路，不依赖 rs-mbd 或任何后端进程（page.route 注入 JSON）。
 * 错误负载走 ADR 0046 原子失败：整包拒绝、清空来源、诊断可见。
 */

const FIXTURE_REFNO = 'linear-small-dimension';
const INVALID_REFNO = 'invalid-angle-dim';
const DIMENSION_ID = 'linear-small-dimension:isoline:0:member:T-SMALL';

const envelope = JSON.parse(readFileSync(
  fileURLToPath(new URL('../src/fixtures/mbd-v2/envelope-fields.json', import.meta.url)),
  'utf8',
)) as { primitives: Record<string, unknown>[]; meta: Record<string, unknown> };

/**
 * 与模型数据源隔离的页面 URL。`dtx_demo=primitives` 让 ViewerPanel 跳过启动时的
 * db_meta_info 预拉：否则默认 `gen-model-v1`（2026-09-09 起）会先向 gen-model 要 dbnums，
 * 无后端 / 快照过期时以 `MDB_SNAPSHOT_STALE` 之类错误终止查看器初始化，尺寸系统根本不会创建。
 * `model_source=legacy` 再把数据源钉住，gen-model 引导不进入本测试。demo 模式不施加全局
 * 变换，designToWorld 仍是 scale(1000)。
 */
const FIXTURE_PAGE_URL = '/?dimension_demo=1&dtx_demo=primitives&dtx_demo_count=1'
  + `&model_source=legacy&mbd_refno=${FIXTURE_REFNO}`;

const fixturePayload = JSON.parse(readFileSync(
  fileURLToPath(new URL('../src/fixtures/mbd-v2/rs-mbd-cli-linear.json', import.meta.url)),
  'utf8',
)) as Record<string, unknown>;

/** 结构合法（HTTP 200）但契约无效：angle_dim 显式几何尚未进入 V2 契约。 */
const invalidAngleDimPayload = {
  version: 'v2',
  input_refno: `fixture:${INVALID_REFNO}`,
  branch_refno: INVALID_REFNO,
  primitives: [{ kind: 'angle_dim', id: 'angle-1', text: '45' }],
  meta: { geometry_space: 'design_m', notes: [] },
  issues: [],
};

/** 页面先打通用端点 `/object`（#103 M7），老后端才回退 `/pipe`；两条路由答同一份 mock。 */
async function routeMbdPipeApi(page: Page): Promise<void> {
  await page.route(/\/api\/mbd\/v2\/(?:pipe|object)\//, async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const body = pathname.endsWith(`/${INVALID_REFNO}`)
      ? invalidAngleDimPayload
      : fixturePayload;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
}

async function waitForDimensionSystem(page: Page): Promise<void> {
  await page.getByText('三维查看器', { exact: true }).click();
  await page.waitForFunction(() => (
    (window as any).__viewerContext?.dimensionSystem?.value
    || typeof (window as any).__dimensionSystemError === 'string'
  ), null, { timeout: 90_000 });
  expect(await page.evaluate(
    () => (window as any).__dimensionSystemError ?? null,
  )).toBeNull();
}

async function switchMbdBranch(page: Page, refno: string): Promise<void> {
  await page.evaluate((nextRefno) => {
    const url = new URL(window.location.href);
    url.searchParams.set('mbd_refno', nextRefno);
    window.history.pushState({}, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, refno);
}

async function mbdRecords(page: Page): Promise<readonly any[]> {
  return page.evaluate(() => (
    (window as any).__viewerContext.dimensionSystem.value
      .externalRegistry.snapshot.records
      .filter((record: any) => record.source === 'mbd')
  ));
}

test('MBD chains keep their source order, focus and visibility across the panel, viewport and SVG', async ({ page }, testInfo) => {
  const [first, second] = envelope.primitives;
  const id = '24383_91813:chain:0:seg:0';
  const next = '24383_91813:chain:0:seg:1';
  const note = `${id}:dirtext`;
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route(/\/api\/mbd\/v2\/object\//, route => route.fulfill({ json: {
    ...envelope,
    primitives: [second, first, { kind: 'aid_text', id: note, text: 'X', position: [10000, 5000, 2700] }],
  } }));
  await page.goto(FIXTURE_PAGE_URL.replace(FIXTURE_REFNO, '24383_91813'));
  await waitForDimensionSystem(page);
  await page.getByText('视图', { exact: true }).click();
  await page.getByRole('button', { name: '尺寸标注' }).click();
  const row = (key: string) => page.locator(`[data-dimension-id="${key}"]`);
  const action = (key: string) => row(key).locator('[data-action="hide-external"]');
  const chain = page.getByTestId('mbd-chain');
  const expectToggleExposed = async () => {
    await expect.poll(() => page.getByTestId('mbd-chain-toggle').evaluate(button => {
      const toolbar = button.closest('[data-testid="dimension-panel-scroll"]')?.firstElementChild;
      const box = button.getBoundingClientRect();
      const center = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return toolbar && box.top >= toolbar.getBoundingClientRect().bottom && button.contains(center);
    })).toBe(true);
  };
  const segment = (key: string) => chain.locator(`[data-chain-segment="${key}"]`);
  const svgContains = (key: string) => page.evaluate(dimensionId =>
    (window as any).__viewerContext.dimensionSystem.value.exportSvg().includes(`data-dimension-id="${dimensionId}"`),
  key);
  await row(id).getByText('只读').click();
  await expect(chain).toHaveCount(0);
  await row(id).getByRole('button', { name: '查看尺寸链' }).press('Enter');
  await expect(chain).toBeVisible();
  await expectToggleExposed();
  await expect(chain.locator('[data-chain-segment]')).toHaveText([/第 1 段.*250/, /第 2 段.*350/]);
  await segment(next).click();
  await expect(segment(next)).toHaveAttribute('aria-current', 'true');
  await expect(row(next)).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => page.evaluate(key => {
    const system = (window as any).__viewerContext.dimensionSystem.value;
    const layout = system.viewport.getLayouts().find((entry: any) => entry.dimensionId === key);
    const rect = layout?.labelBounds;
    const canvas = document.querySelector<HTMLCanvasElement>('canvas.viewer');
    if (!rect || !canvas || rect.width <= 0 || rect.height <= 0) return false;
    const point = [rect.x + rect.width / 2, rect.y + rect.height / 2];
    return point[0]! > 0 && point[1]! > 0 && point[0]! < canvas.clientWidth && point[1]! < canvas.clientHeight
      && system.viewport.hitTest(point, 1)?.dimensionId === key;
  }, next)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('mbd-chain.png') });
  await chain.getByRole('button', { name: '关闭尺寸链' }).click();
  const point = await page.evaluate(key => {
    const viewport = (window as any).__viewerContext.dimensionSystem.value.viewport;
    const layout = viewport.getLayouts().find((entry: any) => entry.dimensionId === key);
    const bounds = layout.labelBounds;
    const canvas = document.querySelector<HTMLCanvasElement>('canvas.viewer')!.getBoundingClientRect();
    return { x: canvas.left + bounds.x + bounds.width / 2, y: canvas.top + bounds.y + bounds.height / 2 };
  }, id);
  await page.mouse.click(point.x, point.y);
  await expect(row(id)).toHaveAttribute('aria-selected', 'true');
  await expect(row(next)).toHaveAttribute('aria-selected', 'false');
  await expect(chain).toHaveCount(0);
  // 已经查看该链时，再次点击同一入口也应滚回尺寸链。
  for (let attempt = 0; attempt < 2; attempt++) {
    await row(id).getByRole('button', { name: '查看尺寸链' }).click();
    await expect(chain).toBeFocused();
    await expectToggleExposed();
  }
  await action(id).click();
  await expect(action(note)).toBeDisabled();
  await expect(action(note)).toHaveText('随主尺寸隐藏');
  await expect.poll(() => svgContains(note)).toBe(false);
  await expect(chain).toContainText('部分隐藏');
  await chain.getByText('临时隐藏整链').click();
  await expect(segment(next)).toBeDisabled();
  await expect.poll(() => svgContains(next)).toBe(false);
  await chain.getByText('临时显示整链').click();
  await expect.poll(() => svgContains(note)).toBe(true);
  await expect.poll(() => svgContains(next)).toBe(true);
  await segment(id).press('Escape');
  await expect(chain).toHaveCount(0);
  await expect(row(id).getByRole('button', { name: '查看尺寸链' })).toBeFocused();
  const appearance = () => page.evaluate(key => {
    const system = (window as any).__viewerContext.dimensionSystem.value;
    const svg = new DOMParser().parseFromString(system.exportSvg(), 'image/svg+xml');
    const group = svg.querySelector(`[data-dimension-id="${key}"]`);
    const lines = system.viewport.overlayScene.getObjectByName('dimension-scene-lines');
    return { opacity: group?.getAttribute('opacity'), transparent: lines.material.transparent };
  }, next);
  await page.getByTestId('mbd-mode-inspection').check();
  await expect.poll(appearance).toEqual({ opacity: '0.65', transparent: true });
  await page.getByTestId('mbd-mode-engineering').check();
  await expect.poll(appearance).toEqual({ opacity: null, transparent: false });
  expect(errors).toEqual([]);
});

test('a long chain opens at its selected segment and can be switched without closing first', async ({ page }) => {
  const primitives = Array.from({ length: 19 }, (_, index) => ({
    kind: 'linear_dim', id: `line-${index}`, chain_id: index < 18 ? 'long' : 'short',
    chain_seq: index < 18 ? index : 0, text: '250',
    start: [index * 250, 0, 0], end: [(index + 1) * 250, 0, 0],
    label_anchor: [index * 250 + 125, 0, 15], extension_lines: [], arrow_lines: [],
  }));
  await page.route(/\/api\/mbd\/v2\/object\//, route => route.fulfill({ json: { ...envelope, primitives } }));
  await page.goto(FIXTURE_PAGE_URL.replace(FIXTURE_REFNO, '24383_91813'));
  await waitForDimensionSystem(page);
  await page.getByText('视图', { exact: true }).click();
  await page.getByRole('button', { name: '尺寸标注' }).click();
  const open = (index: number) =>
    page.locator(`[data-dimension-id="line-${index}"] [data-action="view-mbd-chain"]`).click();
  await open(17);
  const chain = page.getByTestId('mbd-chain');
  await expect(chain.locator('[data-chain-segment]')).toHaveCount(18);
  await expect(chain.locator('[aria-current="true"]')).toBeInViewport({ ratio: 1 });
  await expect(chain.locator('[aria-current="true"]')).toContainText('第 18 段');
  await open(18);
  await expect(chain.locator('[data-chain-segment]')).toHaveCount(1);
  await expect(chain.locator('[aria-current="true"]')).toHaveAttribute('data-chain-segment', 'line-18');
});

test('multiple child inputs keep same-numbered BRAN isolines and diagnostics separate', async ({ page }) => {
  await page.route(/\/api\/mbd\/v2\/objects$/, route => {
    const items = ['3_11', '3_12', '3_21'].map((refno, index) => {
      const owner = index < 2 ? '3_10' : '3_20';
      return { refno, ok: true, data: {
        ...envelope, annotation_type: 'em4_pipe', input_refno: refno, branch_refno: owner,
        subject: { refno: owner, noun: 'BRAN' },
        primitives: [{ ...envelope.primitives[0], id: 'seg', isoline_idx: 0, chain_id: 'chain:0' }],
        meta: { ...envelope.meta, isolines: [{
          index: 0, od_mm: index < 2 ? 114.3 : 60.3, cheight_mm: 25, members: [owner],
        }] },
        issues: index < 2 ? [{ id: 'missing', category: 'data', severity: 'warning',
          message: '不可绘制', rule_id: 'contract.invalid_primitive' }] : [],
      } };
    });
    return route.fulfill({ json: { items } });
  });
  await page.goto(FIXTURE_PAGE_URL.replace(FIXTURE_REFNO, '3_11,3_12,3_21'));
  await waitForDimensionSystem(page);
  await page.getByText('视图', { exact: true }).click();
  await page.getByRole('button', { name: '尺寸标注' }).click();
  await expect(page.getByTestId('mbd-subject-summary')).toContainText('2 个归属对象');
  await expect(page.locator('[data-group^="3_10 直段 0"]')).toContainText('114.3 mm');
  await expect(page.locator('[data-group^="3_20 直段 0"]')).toContainText('60.3 mm');
  await expect(page.getByTestId('mbd-dropped-primitives-summary')).toContainText('拿掉了 1 处');
  await page.getByText('查看归并去向').click();
  await expect(page.locator('[data-testid="mbd-diagnostics-source"][data-refno="3_12"] > summary')).toBeFocused();
  await expect(page.getByTestId('mbd-diagnostics-source').filter({ hasText: '3_12' })).toContainText('已归并至 3_10');
  await page.locator('[data-dimension-id="3_10:seg"] [data-action="view-mbd-chain"]').click();
  await expect(page.locator('[data-chain-segment]')).toHaveCount(1);
  await page.getByTestId('mbd-chain-toggle').click();
  await expect(page.locator('[data-dimension-id="3_20:seg"] [data-action="hide-external"]')).toHaveText('临时隐藏');
});

test('follows visible pipes, promotes hidden readings and folded labels, and restores the overview', async ({ page }, testInfo) => {
  const refs = ['3_101', '3_102'];
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const calls: string[][] = [];
  await page.route(/\/api\/mbd\/v2\/objects$/, async route => {
    const { refnos } = route.request().postDataJSON() as { refnos: string[] };
    calls.push(refnos);
    const items = refnos.map((refno, index) => {
      // A large span tests the far plane with the demo's millimetre scene.
      const x = index * 36000;
      const line = (id: string, len: number, y: number) => ({
        id, kind: 'linear_dim', isoline_idx: 0, text: String(len), text_height_mm: 4,
        start: [x, y, -40], end: [x + len, y, -40], label_anchor: [x + len / 2, y, -40],
        extension_lines: [
          { from: [x, y, 0], to: [x, y, -40] },
          { from: [x + len, y, 0], to: [x + len, y, -40] },
        ],
        arrow_lines: [],
      });
      return { input_refno: refno, ok: true, data: {
        ...envelope, annotation_type: 'em4_pipe', input_refno: refno, branch_refno: refno,
        subject: { refno, noun: 'BRAN' }, issues: [],
        meta: { ...envelope.meta, isolines: [{ index: 0, od_mm: 25, cheight_mm: 4, members: [refno] }] },
        primitives: [line('long', 800, 0), line('short', 6.55, 400),
          ...Array.from({ length: 24 }, (_, i) => ({
            id: 'tag:name:' + i, kind: 'label', text: 'Valve-' + i, position: [x + i, 100, 0],
          }))],
      } };
    });
    await route.fulfill({ json: { items } });
  });

  await page.goto(FIXTURE_PAGE_URL.replace('mbd_refno=' + FIXTURE_REFNO, 'show_refno=' + refs.join(','))
    + '&show_refno_select=0');
  await waitForDimensionSystem(page);
  const pipeCount = () => page.evaluate(() => (
    (window as any).__viewerContext.dimensionSystem.value.externalRegistry.snapshot.pipeSubjects.size
  ));
  await expect.poll(pipeCount).toBe(2);
  expect(calls[0]).toEqual(refs);
  const toggle = page.getByTestId('mbd-pipes-toggle');
  if (!await toggle.isVisible()) {
    await page.getByText('视图', { exact: true }).click();
    await page.getByRole('button', { name: '尺寸标注' }).click();
  }
  await page.getByTestId('mbd-refno-hide').click();
  await expect.poll(pipeCount).toBe(0);
  await page.getByTestId('mbd-follow-model').click();
  await expect.poll(pipeCount).toBe(2);
  await page.evaluate(() => (window as any).__viewerContext.dimensionSystem.value.focusVisiblePipes());
  const readOverview = () => page.evaluate(() => {
    const system = (window as any).__viewerContext.dimensionSystem.value;
    const frame = system.viewport.getDisplayFrame();
    if (!frame) return null;
    const records = system.externalRegistry.snapshot.visibleRecords.filter((r: any) => r.source === 'mbd');
    const layouts = frame.layouts.filter((l: any) => records.some((r: any) => r.id === l.dimensionId));
    return {
      mode: frame.pipeFocus?.mode,
      hidden: layouts.filter((l: any) => l.derived.lodHidden === 'pipe-far').length,
      total: records.length,
      drawn: layouts.some((l: any) => l.primitives.length || l.scenePrimitives.length || l.hitRegions.length),
      exported: records.some((r: any) => system.exportSvg().includes('data-dimension-id="' + r.id + '"')),
    };
  });
  const far = { mode: 'far', hidden: 52, total: 52, drawn: false, exported: false };
  await expect.poll(readOverview).toEqual(far);
  await expect(page.getByTestId('mbd-pipe-focus')).toHaveAttribute('data-mode', 'far');
  await toggle.click();
  const search = page.getByRole('searchbox', { name: '搜索支管编号、读数或标牌' });
  const locate = async (id: string, query: string) => {
    await search.fill(query);
    const branch = page.locator('[data-pipe="' + id.split(':')[0] + '"]');
    const summary = branch.locator('button.summary');
    if (await summary.getAttribute('aria-expanded') !== 'true') await summary.click();
    await branch.locator('[data-pipe-item="' + id + '"]').click();
    await expect.poll(() => page.evaluate(key => {
      const system = (window as any).__viewerContext.dimensionSystem.value;
      const frame = system.viewport.getDisplayFrame();
      const row = frame?.layouts.find((l: any) => l.dimensionId === key);
      if (!row?.primitives.length || system.viewport.getSelection() !== key) return false;
      const b = row.labelBounds;
      return b.x >= 0 && b.y >= 0 && b.x + b.width <= frame.projector.widthCssPx
        && b.y + b.height <= frame.projector.heightCssPx
        && system.viewport.hitTest([b.x + b.width / 2, b.y + b.height / 2], 1)?.dimensionId === key
        && system.exportSvg().includes('data-dimension-id="' + key + '"');
    }, id)).toBe(true);
  };
  await locate('3_101:tag:name:0', '3_101');
  await expect(page.getByTestId('mbd-pipe-focus')).toHaveAttribute('data-mode', 'segment');
  await page.getByTestId('mbd-return-branch').click();
  await expect(page.getByTestId('mbd-pipe-focus')).toHaveAttribute('data-mode', 'branch');
  await locate('3_101:short', '6.55');
  const midpoint = await page.evaluate(() => (window as any).__dtxViewer.controls.target.toArray());
  expect(midpoint[0]).toBeCloseTo(3.275);
  expect(midpoint[1]).toBeCloseTo(400);
  expect(midpoint[2]).toBeCloseTo(0);
  await page.screenshot({ path: testInfo.outputPath('pipe-short-reading.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('mbd-pipe-focus')).toHaveAttribute('data-mode', 'branch');
  await page.locator('[data-isolate="3_101"]').click();
  const shownPipes = () => page.evaluate(() => {
    const registry = (window as any).__viewerContext.dimensionSystem.value.externalRegistry;
    return [...new Set(registry.snapshot.visibleRecords.filter((r: any) => r.source === 'mbd')
      .map((r: any) => r.mbdSubjectRefno))];
  });
  await expect.poll(shownPipes).toEqual(['3_101']);
  await locate('3_102:long', '3/102');
  await expect.poll(shownPipes).toEqual(['3_102']);
  await page.getByTestId('mbd-pipes-restore').click();
  await expect.poll(shownPipes).toEqual(refs);
  await expect.poll(readOverview).toEqual(far);
  expect(errors).toEqual([]);
});

test('CLI linear fixture loads through contract, registry, scene painter, and SVG export', async ({ page }, testInfo) => {
  await routeMbdPipeApi(page);
  const response = page.waitForResponse(candidate => (
    candidate.url().includes(`/api/mbd/v2/object/${FIXTURE_REFNO}`)
  ));
  await page.goto(FIXTURE_PAGE_URL);
  expect((await response).status()).toBe(200);
  await waitForDimensionSystem(page);

  // 恰好一条 mbd 记录，id / 文本 / 设计坐标与适配器单测（M0.1 冻结值）一致。
  await expect.poll(async () => (await mbdRecords(page)).length).toBe(1);
  const record = (await mbdRecords(page))[0];
  expect(record.id).toBe(DIMENSION_ID);
  expect(record.role).toBe('external');
  expect(record.layout.formattedLabel).toBe('80');
  expect(record.layout.lines[0]).toMatchObject({
    from: [0, -0.5, 0],
    to: [0.08, -0.5, 0],
  });
  expect(record.layout.labelAnchor).toEqual([0.116, -0.5, 0]);
  expect(record.layout.arrowLines[0]).toEqual({
    from: [0, -0.5, 0],
    to: [-0.024, -0.507, 0],
  });

  // 只读（ADR 0019 / 0028）：不进用户文档，删除失败，注册表不变。
  const readonly = await page.evaluate((dimensionId) => {
    const system = (window as any).__viewerContext.dimensionSystem.value;
    const before = system.externalRegistry.snapshot.records.length;
    const result = system.document.apply({
      type: 'delete',
      dimensionId,
      commandId: 'e2e-delete-external',
      actorId: 'e2e-admin',
      actorRole: 'admin',
      at: Date.now(),
    });
    return {
      resultOk: result.ok,
      documentContainsExternal: system.document.state.records
        .some((item: any) => item.id === dimensionId),
      registryCountUnchanged:
        system.externalRegistry.snapshot.records.length === before,
    };
  }, DIMENSION_ID);
  expect(readonly.resultOk).toBe(false);
  expect(readonly.documentContainsExternal).toBe(false);
  expect(readonly.registryCountUnchanged).toBe(true);

  // 相机对准 fixture 几何（demo 模式无模型：designToWorld = scale(1000)）。
  await page.evaluate(async () => {
    const system = (window as any).__viewerContext.dimensionSystem.value;
    const records = system.externalRegistry.snapshot.records
      .filter((item: any) => item.source === 'mbd');
    const points: number[][] = [];
    for (const item of records) {
      points.push([...item.layout.labelAnchor]);
      for (const line of [...item.layout.lines, ...item.layout.arrowLines]) {
        points.push([...line.from], [...line.to]);
      }
    }
    const worldPoints = points.map(([x, y, z]) => [x * 1_000, y * 1_000, z * 1_000]);
    const xs = worldPoints.map(point => point[0]!);
    const ys = worldPoints.map(point => point[1]!);
    const zs = worldPoints.map(point => point[2]!);
    const center = [
      (Math.min(...xs) + Math.max(...xs)) / 2,
      (Math.min(...ys) + Math.max(...ys)) / 2,
      (Math.min(...zs) + Math.max(...zs)) / 2,
    ] as const;
    const maxExtent = Math.max(
      Math.max(...xs) - Math.min(...xs),
      Math.max(...ys) - Math.min(...ys),
      Math.max(...zs) - Math.min(...zs),
      1,
    );
    const viewer = (window as any).__dtxViewer;
    viewer.camera.up.set(0, 1, 0);
    viewer.camera.position.set(center[0], center[1], center[2] + maxExtent * 2.2);
    viewer.controls.target.set(...center);
    viewer.controls.update();
    viewer.camera.near = Math.max(maxExtent / 10_000, 0.001);
    viewer.camera.far = maxExtent * 20;
    viewer.camera.updateProjectionMatrix();
    system.notifyViewerChanged();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });

  // 可见布局：标签边界落在视口内，并由 Three 场景画家批处理绘制。
  await expect.poll(() => page.evaluate((dimensionId) => {
    const system = (window as any).__viewerContext.dimensionSystem.value;
    const viewerCanvas = document.querySelector<HTMLCanvasElement>('canvas.viewer');
    if (!viewerCanvas) return false;
    const layout = system.viewport.getLayouts()
      .find((candidate: any) => candidate.dimensionId === dimensionId);
    if (!layout) return false;
    return layout.labelBounds.x >= 0
      && layout.labelBounds.y >= 0
      && layout.labelBounds.x + layout.labelBounds.width <= viewerCanvas.clientWidth
      && layout.labelBounds.y + layout.labelBounds.height <= viewerCanvas.clientHeight;
  }, DIMENSION_ID)).toBe(true);
  await expect.poll(() => page.evaluate(() => {
    // ADR 0064：叠层在 viewport 自己的 scene 里（整帧后单独渲染），不在 __dtxViewer.scene 下。
    const scene = (window as any).__viewerContext.dimensionSystem.value.viewport.overlayScene;
    const group = scene?.getObjectByName?.('dimension-scene-overlay');
    const lineMesh = group?.getObjectByName?.('dimension-scene-lines');
    const arrowMesh = group?.getObjectByName?.('dimension-scene-arrows');
    return Boolean(group?.visible && lineMesh?.visible && arrowMesh?.visible);
  }), { timeout: 30_000 }).toBe(true);

  // 外部尺寸进入同一 SVG 导出布局（线段 + LFF path）。
  const svg = await page.evaluate(() => (
    (window as any).__viewerContext.dimensionSystem.value.exportSvg()
  ));
  expect(svg).toContain(`data-dimension-id="${DIMENSION_ID}"`);
  expect(svg).toContain('data-part="dimension"');
  expect(svg).toContain('data-part="label"');

  // 截图仅作人工审阅附件，不做像素 golden（计划决策 4）。
  const screenshot = await page.screenshot({ fullPage: true });
  await testInfo.attach('mbd-v2-cli-linear-fixture', {
    body: screenshot,
    contentType: 'image/png',
  });
});

test('an invalid injected payload atomically clears the mbd source and surfaces diagnostics', async ({ page }) => {
  await routeMbdPipeApi(page);
  await page.goto(FIXTURE_PAGE_URL);
  await waitForDimensionSystem(page);
  await expect.poll(async () => (await mbdRecords(page)).length).toBe(1);

  // 200 + 含 angle_dim 的负载：契约整包拒绝，不保留旧记录、不显示部分新记录。
  const invalidResponse = page.waitForResponse(candidate => (
    candidate.url().includes(`/api/mbd/v2/object/${INVALID_REFNO}`)
  ));
  await switchMbdBranch(page, INVALID_REFNO);
  expect((await invalidResponse).status()).toBe(200);
  await expect.poll(async () => (await mbdRecords(page)).length).toBe(0);

  // 尺寸面板诊断区显示装载失败原因。「尺寸标注」默认不在 dock，经视图菜单按需打开
  // （panel.dimension → togglePanel；菜单项文字被图标节点拆开，用 role+name 定位）。
  await page.getByText('视图', { exact: true }).click();
  await page.getByRole('button', { name: '尺寸标注' }).click();
  const diagnostics = page.getByTestId('mbd-diagnostics');
  await expect(diagnostics).toBeVisible();
  await diagnostics.locator('summary').click();
  const loadError = page.getByTestId('mbd-load-error');
  await expect(loadError).toBeVisible();
  await expect(loadError).toContainText('装载失败');
  await expect(loadError).toContainText('契约校验未通过');
  await expect(loadError).toContainText('angle-1');

  // 恢复到有效 fixture：来源可重新装载（替换语义）。
  await switchMbdBranch(page, FIXTURE_REFNO);
  await expect.poll(async () => (await mbdRecords(page)).length).toBe(1);
});
