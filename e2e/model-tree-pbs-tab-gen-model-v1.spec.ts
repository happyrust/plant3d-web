/**
 * 模型树「PBS」页签与部署面板「PBS 树」卡片 · gen-model-v1 真机回归（gen-model 计划 `.planning/2026-11-25-pbs-tree` Phase 8）。
 *
 * ① 切到「PBS」页签：沿服务端的树逐层展开到最深一层（每层都等 `pbs/children` 那一发）；根行与最深一层的父行行尾是服务端给的
 *   「构件 N」（`element_cnt`）；三个页签互斥；整页刷新仍停在 PBS。
 * ② 点构件行：选中这一行（全局选中就是它的 refno）；右键「加载模型」：三维里装上它、相机飞过去。
 * ③ 构件行右键「查看关联房间」：开关联房间浮窗；点它的一条归属，再点「在『房间』页签查看全部」→ 切到房间页签、那间房被选中。
 * ⑥ 眼睛与隔离：整枝加载一段路（构件数 3–200 的祖先），它下面一层点眼睛隐藏 / 再点显示；右键隔离只留这一枝，取消隔离复原。
 * ④ 部署面板「PBS 树」分区：卡片读出上次回执与六段阶段条；触发重建（二次确认 3 s）→ PBS 页签进「重建中」→
 *   跑完卡片落回「上次完成 / 上次失败」，页签不刷新就重新取回树。
 * ⑤ 房间行右键「查看所属房间」：切到房间页签、那间房被选中（树里没有房间节点就跳过）。
 *
 * ② ③ 用 `PBS_E2E_ELEMENT_REFNO`（缺省 `24383_101197`，AvevaMarineSample 的 CAP 1，有房间归属）：`ancestors` 回得到根就走真树；
 * 回不到根时（房间段没写出行的库，构件挂在不存在的房间 / 专业节点下），把它能上溯到的最高节点补进页面收到的
 * `pbs/roots`——只改这一发，往下的展开、选中、装模型、飞行、房间归属都走真接口。树里没有它就退回从根找到的第一个构件。
 *
 * 前置：gen-model 在 `GEN_MODEL_V1_BASE_URL`（与房间页签同一份探测），带 `/api/v1/pbs/*`，PBS 树生成过且此刻没在重建；不满足整文件跳过。
 * ④ 会真跑一次全量重建（AvevaMarineSample 约 3.5 分钟，先清后建），只在给了 `PBS_E2E_REBUILD=1` 时跑——别对着别人在用的库跑。
 * 跑法：`PLAYWRIGHT_PORT=3111 GEN_MODEL_V1_BASE_URL=http://127.0.0.1:8023 PBS_E2E_REBUILD=1 npx playwright test e2e/model-tree-pbs-tab-gen-model-v1.spec.ts --workers=1`。
 */
import { expect, test, type Locator, type Page } from '@playwright/test';

import { GEN_MODEL_BASE, openSpatialUiPage, probeGenModelForSpatialUi, sceneOverview } from './helpers/spatialQueryGenModelV1';

test.setTimeout(300_000);
/** 录屏关掉的理由见 `dtx-camera-focus-intent.spec.ts`（本机没装 ffmpeg，收尾会挂满超时） */
test.use({ video: 'off' });

const ELEMENT_REFNO = process.env.PBS_E2E_ELEMENT_REFNO || '24383_101197';

type PbsNode = {
  id: string;
  name: string;
  noun: string | null;
  refno: string | null;
  children_cnt: number;
  /** 旧版后端没有这一格 */
  element_cnt?: number;
  kind: 'fixed' | 'room' | 'element';
};

type AppModuleWindow = Window & { __appModuleUrl?: (path: string) => string };

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(`${GEN_MODEL_BASE}${path}`);
  expect(response.ok, `${path} HTTP ${response.status}`).toBe(true);
  return await response.json() as T;
}

const fetchRoots = () => getJson<{ nodes: PbsNode[]; rebuilding?: boolean }>('/api/v1/pbs/roots');
const fetchChildren = (id: string) => getJson<{ nodes: PbsNode[] }>(`/api/v1/pbs/children?parent=${encodeURIComponent(id)}`);

/** 从根深度优先走服务端的树：走得到构件就返回到第一个构件的整条路，否则返回最深的一条；取数有上限。 */
async function liveTreePath(): Promise<{ path: PbsNode[]; reachesElement: boolean }> {
  let budget = 60;
  let deepest: PbsNode[] = [];
  const dfs = async (level: PbsNode[], path: PbsNode[]): Promise<PbsNode[] | null> => {
    const element = level.find((node) => node.kind === 'element');
    if (element) return [...path, element];
    for (const node of level) {
      const here = [...path, node];
      if (here.length > deepest.length) deepest = here;
      if (node.children_cnt === 0) continue;
      budget -= 1;
      if (budget < 0) return null;
      const found = await dfs((await fetchChildren(node.id)).nodes, here);
      if (found) return found;
    }
    return null;
  };
  const found = await dfs((await fetchRoots()).nodes, []);
  return found ? { path: found, reachesElement: true } : { path: deepest, reachesElement: false };
}

/** 从根深度优先找第一个房间节点，回根 → 房间的整条路；只穿过骨架节点，取数有上限，找不到回空数组。 */
async function liveRoomPath(): Promise<PbsNode[]> {
  let budget = 60;
  const dfs = async (level: PbsNode[], path: PbsNode[]): Promise<PbsNode[] | null> => {
    const room = level.find((node) => node.kind === 'room');
    if (room) return [...path, room];
    for (const node of level.filter((item) => item.kind === 'fixed' && item.children_cnt > 0)) {
      budget -= 1;
      if (budget < 0) return null;
      const found = await dfs((await fetchChildren(node.id)).nodes, [...path, node]);
      if (found) return found;
    }
    return null;
  };
  return (await dfs((await fetchRoots()).nodes, [])) ?? [];
}

/**
 * ② ③ 用的构件与它的路（最后一个是构件）。先取 `ELEMENT_REFNO` 的 `ancestors`：回到根就是真树上的路；
 * 没回到根时 `spliced` 为真，路的第一个节点不是根，要经 {@link spliceIntoRoots} 补进根层。树里没有它就用从根找到的第一个构件。
 */
async function elementPath(): Promise<{ path: PbsNode[]; spliced: boolean }> {
  const response = await fetch(`${GEN_MODEL_BASE}/api/v1/pbs/ancestors?refno=${encodeURIComponent(ELEMENT_REFNO)}`);
  if (response.ok) {
    const body = await response.json() as { path: PbsNode[]; complete: boolean };
    if (body.path.length > 0) return { path: body.path, spliced: !body.complete };
  }
  const live = await liveTreePath();
  return { path: live.reachesElement ? live.path : [], spliced: false };
}

/** 行上的名字：点 / 右键点它——行尾是眼睛、行首是展开钮，点名字只选中这一行。 */
const pbsRowName = (page: Page, id: string) => page.getByTestId(`pbs-tree-row-${id}`).getByTestId('model-tree-row').locator('.truncate').first();

/** 全局选中的 refno；这一构建取不到 `useSelectionStore` 模块（生产构建只有打包后的产物）时回 undefined。 */
async function globalSelectedRefno(page: Page): Promise<string | null | undefined> {
  return page.evaluate(() =>
    import((window as AppModuleWindow).__appModuleUrl?.('/src/composables/useSelectionStore.ts') ?? '/src/composables/useSelectionStore.ts')
      .then((mod) => mod.getGlobalSelectedRefno() as string | null)
      .catch(() => undefined));
}

/** 场景里一个对象的显隐 / XRAY；还没装进场景回 null。 */
async function objectState(page: Page, refno: string): Promise<{ visible: boolean; xrayed: boolean } | null> {
  return page.evaluate((id) => {
    const scene = (window as unknown as {
      __xeokitViewer: { scene: { objects: Record<string, { visible?: boolean; xrayed?: boolean } | undefined> } };
    }).__xeokitViewer.scene;
    const state = scene.objects[id];
    return state ? { visible: state.visible !== false, xrayed: state.xrayed === true } : null;
  }, refno);
}

/** 把一个真实节点补进页面收到的 `pbs/roots`（状态码与其余字段照服务端原样）。 */
async function spliceIntoRoots(page: Page, node: PbsNode): Promise<void> {
  await page.route((url) => url.pathname.endsWith('/api/v1/pbs/roots'), async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { nodes: PbsNode[] };
    // 体变长了，原样的 content-length 会把新体截断
    const headers = { ...response.headers() };
    delete headers['content-length'];
    await route.fulfill({ status: response.status(), headers, json: { ...body, nodes: [...body.nodes, node] } });
  });
}

/** 服务端给这个构件算出的第一条有房间的归属（`e3d.room.lookup`，与关联房间浮窗同一个口）。 */
async function firstRoomOf(refno: string): Promise<{ refno: string; num: string } | null> {
  const response = await fetch(`${GEN_MODEL_BASE}/api/v1/query`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tool: 'e3d.room.lookup', arguments: { refno: refno.replace(/_/g, '/') } }),
  });
  if (!response.ok) return null;
  const body = await response.json() as { result?: { memberships?: { room_refno?: string | null; room_num?: string | null }[] } };
  const hit = body.result?.memberships?.find((membership) => membership.room_refno && membership.room_num);
  return hit ? { refno: hit.room_refno!.replace(/\//g, '_'), num: hit.room_num! } : null;
}

const pbsRow = (page: Page, id: string) => page.getByTestId(`pbs-tree-row-${id}`);

/** 树体是虚拟列表（只渲染视口附近的行）：要找的行不在 DOM 里就把树体往下滚半屏再找。沿路展开时下一层
 *  总在刚点开的那一行下面，半屏一步又小于 overscan，往下找不会错过。 */
async function revealRow(page: Page, id: string): Promise<Locator> {
  const row = pbsRow(page, id);
  const body = page.getByTestId('pbs-tree-body');
  await expect(async () => {
    if ((await row.count()) === 0) {
      await body.evaluate((element) => { element.scrollTop += element.clientHeight / 2; });
    }
    await expect(row).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 60_000 });
  await row.scrollIntoViewIfNeeded();
  return row;
}

/** 打开页面（不带模型）、确保模型树面板在前台、切到「PBS」页签。 */
async function openPbsTab(page: Page): Promise<string[]> {
  const { pageErrors } = await openSpatialUiPage(page, { mode: null, withModel: false });
  const tab = page.getByTestId('model-tree-tab-pbs');
  if (!(await tab.isVisible().catch(() => false))) {
    await page.evaluate(() =>
      import((window as AppModuleWindow).__appModuleUrl?.('/src/composables/useDockApi.ts') ?? '/src/composables/useDockApi.ts')
        .then((mod) => mod.ensurePanelAndActivate('modelTree')));
  }
  await expect(tab).toBeVisible({ timeout: 30_000 });
  await tab.click();
  await expect(page.getByTestId('pbs-tree-panel')).toBeVisible();
  return pageErrors;
}

/** 沿着路逐层点开（最后一个不点），每层等 `pbs/children` 那一发回 200。 */
async function expandAlong(page: Page, path: PbsNode[]): Promise<void> {
  for (const node of path.slice(0, -1)) {
    const row = await revealRow(page, node.id);
    const pending = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname.endsWith('/api/v1/pbs/children') && url.searchParams.get('parent') === node.id;
    }, { timeout: 60_000 });
    await row.locator('button').first().click();
    expect((await pending).status(), `pbs/children?parent=${node.id}`).toBe(200);
  }
}

/** ② ③ 的前半：必要时先补根，开页切到 PBS 页签，沿路展开到构件行。 */
async function openAtElement(page: Page, path: PbsNode[], spliced: boolean): Promise<string[]> {
  if (spliced) {
    await spliceIntoRoots(page, path[0]!);
    test.info().annotations.push({ type: 'pbs-roots-spliced', description: `根下走不到构件：${path[0]!.id}（${path[0]!.name}）补进了 pbs/roots` });
  }
  const pageErrors = await openPbsTab(page);
  await expandAlong(page, path);
  await revealRow(page, path[path.length - 1]!.id);
  return pageErrors;
}

async function cameraPosition(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const position = (window as unknown as { __dtxViewer?: { camera: { position: { toArray(): number[] } } } }).__dtxViewer?.camera.position;
    if (!position) throw new Error('__dtxViewer.camera 不在 window 上');
    return position.toArray();
  });
}

test.beforeEach(async () => {
  const reason = await probeGenModelForSpatialUi();
  test.skip(reason !== null, reason ?? '');
  const health = await getJson<{ pbs?: { status: string } }>('/api/v1/health');
  test.skip(!health.pbs, '服务没有 /health.pbs（旧版本，没有 PBS 树）');
  test.skip(health.pbs?.status === 'running', 'PBS 树正在重建');
  const roots = await fetchRoots();
  test.skip(roots.nodes.length === 0, 'PBS 树还没生成过');
});

test('切到「PBS」页签：逐层展开到最深一层，行尾是构件数；三个页签互斥；整页刷新仍停在 PBS；无 pageerror', async ({ page }) => {
  const { path } = await liveTreePath();
  const pageErrors = await openPbsTab(page);
  const root = path[0]!;
  if (typeof root.element_cnt === 'number') {
    await expect(pbsRow(page, root.id).getByText(`构件 ${root.element_cnt}`, { exact: true })).toBeVisible();
  }

  await expandAlong(page, path);
  const last = path[path.length - 1]!;
  await revealRow(page, last.id);
  await expect(pbsRow(page, last.id)).toContainText(last.name.replace(/^\//, '').slice(0, 8));
  const parent = path[path.length - 2];
  if (parent && typeof parent.element_cnt === 'number') {
    await expect(pbsRow(page, parent.id).getByText(`构件 ${parent.element_cnt}`, { exact: true })).toBeVisible();
  }
  await expect(page.getByTestId('room-tree-panel')).toBeHidden();
  await page.screenshot({ path: test.info().outputPath('pbs-tab-expanded.png') });

  await page.getByTestId('model-tree-tab-room').click();
  await expect(page.getByTestId('pbs-tree-panel')).toBeHidden();
  await expect(page.getByTestId('room-tree-panel')).toBeVisible();
  await page.getByTestId('model-tree-tab-pbs').click();
  await expect(page.getByTestId('pbs-tree-panel')).toBeVisible();
  await expect(page.getByTestId('room-tree-panel')).toBeHidden();

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('canvas', { timeout: 60_000 });
  await expect(page.getByTestId('pbs-tree-panel')).toBeVisible({ timeout: 60_000 });
  await expect(pbsRow(page, path[0]!.id)).toBeVisible({ timeout: 60_000 });
  expect(pageErrors).toEqual([]);
});

test('点构件行：选中这一行（全局选中就是它的 refno）；右键「加载模型」：三维里装上它、相机飞过去', async ({ page }) => {
  const { path, spliced } = await elementPath();
  test.skip(path.length === 0, `PBS 树里取不到构件（根下没有，${ELEMENT_REFNO} 也不在树里）`);
  const element = path[path.length - 1]!;
  const pageErrors = await openAtElement(page, path, spliced);

  await pbsRowName(page, element.id).click();
  await expect(pbsRow(page, element.id).getByTestId('model-tree-row')).toHaveAttribute('data-selected', 'true');
  if ((await globalSelectedRefno(page)) === undefined) {
    test.info().annotations.push({ type: 'global-selection', description: '这一构建取不到 useSelectionStore 模块：只核对了行的选中样式' });
  } else {
    await expect.poll(() => globalSelectedRefno(page), { timeout: 30_000 }).toBe(element.refno);
  }

  const before = await cameraPosition(page);
  await pbsRowName(page, element.id).click({ button: 'right' });
  await page.getByTestId('pbs-tree-load-models').click();
  await expect.poll(async () => (await sceneOverview(page)).loadedRefnos.includes(element.refno!), {
    timeout: 180_000,
    intervals: [1000, 2000, 5000],
  }).toBe(true);
  await expect.poll(async () => {
    const now = await cameraPosition(page);
    return Math.hypot(...now.map((value, index) => value - (before[index] ?? 0)));
  }, { timeout: 30_000 }).toBeGreaterThan(1);
  await page.screenshot({ path: test.info().outputPath('pbs-element-located.png') });
  expect(pageErrors).toEqual([]);
});

test('构件行右键「查看关联房间」：开关联房间浮窗，点归属再「在『房间』页签查看全部」→ 切到房间页签、那间房选中', async ({ page }) => {
  const { path, spliced } = await elementPath();
  test.skip(path.length === 0, `PBS 树里取不到构件（根下没有，${ELEMENT_REFNO} 也不在树里）`);
  const element = path[path.length - 1]!;
  const room = await firstRoomOf(element.refno!);
  test.skip(room === null, `${element.refno} 没有落在在册房间里的归属`);
  await openAtElement(page, path, spliced);

  await pbsRowName(page, element.id).click({ button: 'right' });
  await page.getByTestId('pbs-tree-view-rooms').click();
  const dialog = page.getByTestId('room-info-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(element.refno!);
  await dialog.locator('button', { hasText: room!.num }).first().click({ timeout: 60_000 });
  await page.getByTestId('room-info-view-in-tree').click({ timeout: 60_000 });
  await page.screenshot({ path: test.info().outputPath('pbs-room-info.png') });

  await expect(page.getByTestId('room-tree-panel')).toBeVisible();
  await expect(page.getByTestId('pbs-tree-panel')).toBeHidden();
  await expect(page.getByTestId('room-tree-panel').locator(`[data-testid="model-tree-row"][data-refno="${room!.refno}"]`))
    .toHaveAttribute('data-selected', 'true', { timeout: 60_000 });
  await page.screenshot({ path: test.info().outputPath('pbs-room-tab-revealed.png') });
});

test('眼睛隐藏 / 显示整枝；右键隔离只留这一枝、取消隔离复原', async ({ page }) => {
  const { path, spliced } = await elementPath();
  test.skip(path.length === 0, `PBS 树里取不到构件（根下没有，${ELEMENT_REFNO} 也不在树里）`);
  // 整枝加载路上最近的一个「构件数 3–200」的节点（不弹「加载数量较多」），眨眼 / 隔离它下面那一层，场景里才有枝外的对象
  let scopeIndex = -1;
  for (let index = path.length - 2; index >= 0; index -= 1) {
    const node = path[index]!;
    const total = (node.element_cnt ?? 0) + (node.kind === 'element' ? 1 : 0);
    if (total >= 3 && total <= 200) {
      scopeIndex = index;
      break;
    }
  }
  test.skip(scopeIndex < 0, '路上没有构件数 3–200 的节点可以整枝加载');
  const scope = path[scopeIndex]!;
  const branch = path[scopeIndex + 1]!;
  const element = path[path.length - 1]!;
  const pageErrors = await openAtElement(page, path, spliced);

  await pbsRow(page, scope.id).scrollIntoViewIfNeeded();
  await pbsRowName(page, scope.id).click({ button: 'right' });
  await page.getByTestId('pbs-tree-load-models').click();
  await expect.poll(async () => (await sceneOverview(page)).loadedRefnos.includes(element.refno!), {
    timeout: 180_000,
    intervals: [1000, 2000, 5000],
  }).toBe(true);

  const branchEye = pbsRow(page, branch.id).getByTestId('model-tree-eye');
  await branchEye.click();
  await expect.poll(() => objectState(page, element.refno!)).toMatchObject({ visible: false });
  await expect(pbsRow(page, element.id).getByTestId('model-tree-eye')).toHaveClass(/text-destructive/);
  await branchEye.click();
  await expect.poll(() => objectState(page, element.refno!)).toMatchObject({ visible: true });

  await pbsRowName(page, branch.id).click({ button: 'right' });
  await page.getByTestId('pbs-tree-isolate').click();
  await expect.poll(async () => (await sceneOverview(page)).xrayedIds.length, { timeout: 30_000 }).toBeGreaterThan(0);
  await expect.poll(() => objectState(page, element.refno!)).toMatchObject({ xrayed: false });
  await page.screenshot({ path: test.info().outputPath('pbs-isolated.png') });

  await pbsRowName(page, branch.id).click({ button: 'right' });
  await page.getByTestId('pbs-tree-clear-isolation').click();
  await expect.poll(async () => (await sceneOverview(page)).xrayedIds.length, { timeout: 30_000 }).toBe(0);
  expect(pageErrors).toEqual([]);
});

test('部署面板「PBS 树」：卡片读出上次回执；触发重建后页签进「重建中」，跑完卡片落回结局、页签自动取回', async ({ page }) => {
  test.skip(process.env.PBS_E2E_REBUILD !== '1', '会真跑一次全量重建：给 PBS_E2E_REBUILD=1 才跑');
  test.setTimeout(600_000);
  const roots = await fetchRoots();
  const root = roots.nodes[0]!;
  const pageErrors = await openPbsTab(page);
  await expect(pbsRow(page, root.id)).toBeVisible({ timeout: 60_000 });

  await page.evaluate(() => window.dispatchEvent(new CustomEvent('openProjectRedeploy')));
  await page.getByTestId('redeploy-section-pbs').click();
  await expect(page.getByTestId('pbs-rebuild-card')).toBeVisible();
  const status = page.getByTestId('pbs-rebuild-status');
  await expect(status).toHaveText(/上次完成|上次失败/, { timeout: 30_000 });
  await expect(page.getByTestId('pbs-rebuild-receipt')).toContainText('节点');
  await expect(page.getByTestId('pbs-rebuild-stages').locator('li')).toHaveCount(6);
  await page.screenshot({ path: test.info().outputPath('pbs-card-before.png') });

  await page.getByTestId('pbs-rebuild-start').click();
  const submit = page.getByTestId('pbs-rebuild-submit');
  await expect(submit).toBeDisabled();
  await expect(submit).toBeEnabled({ timeout: 6_000 });
  await submit.click();
  await expect(status).toHaveText('重建中', { timeout: 15_000 });
  await expect(page.getByTestId('pbs-tree-rebuilding')).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: test.info().outputPath('pbs-card-running.png') });

  await expect(status).toHaveText(/上次完成|上次失败/, { timeout: 480_000 });
  await page.screenshot({ path: test.info().outputPath('pbs-card-after.png') });
  await expect(pbsRow(page, root.id)).toBeVisible({ timeout: 60_000 });
  expect(pageErrors).toEqual([]);
});

test('房间行右键「查看所属房间」：切到房间页签、那间房选中', async ({ page }) => {
  const path = await liveRoomPath();
  test.skip(path.length === 0, 'PBS 树里从根走不到房间节点（房间段没写出行）');
  const room = path[path.length - 1]!;
  const pageErrors = await openPbsTab(page);
  await expandAlong(page, path);
  await revealRow(page, room.id);

  await pbsRowName(page, room.id).click({ button: 'right' });
  await page.getByTestId('pbs-tree-view-room').click();
  await expect(page.getByTestId('room-tree-panel')).toBeVisible();
  await expect(page.getByTestId('pbs-tree-panel')).toBeHidden();
  await expect(page.getByTestId('room-tree-panel').locator(`[data-testid="model-tree-row"][data-refno="${room.refno}"]`))
    .toHaveAttribute('data-selected', 'true', { timeout: 60_000 });
  await page.screenshot({ path: test.info().outputPath('pbs-room-row-revealed.png') });
  expect(pageErrors).toEqual([]);
});
