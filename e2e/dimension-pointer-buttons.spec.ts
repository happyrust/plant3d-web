/** 在 primitives 场景创建同一对端点的可编辑与只读尺寸，验证真实鼠标手势和相机位姿。 */
import { expect, test, type Page } from '@playwright/test';

import { DEMO_URL, waitForDemoReady } from './helpers/cloudOutlineScene';

type Pt = { x: number; y: number };
type Rect = { left: number; top: number; width: number; height: number };
type Pose = { pos: number[]; quat: number[]; target: number[] };
type Button = 'left' | 'right' | 'middle';
type Scene = {
  rect: Rect;
  /** 能拾到模型表面的一点（画布坐标） */
  surface: Pt;
  /** 能拾到模型表面、又不压着尺寸图形的一点 */
  freeSurface: Pt;
  /** 没有模型、没有尺寸图形的一点，离两个标签都远 */
  empty: Pt;
  userId: string;
  base: Pose;
};

const READ_ONLY_ID = 'e2e-read-only';
/** 平移算数：观察中心挪动超过视距的这个比例。空白处同样的右键拖动约 0.12 */
const PAN_MIN = 0.03;
/** 缩放算数：视距变化超过这个比例。空白处同样的中键拖动约 0.06 */
const DOLLY_MIN = 0.02;

/** 长按记旋转中心的门槛是 300ms，留足余量 */
const LONG_PRESS_MS = 700;

const dist = (a: number[], b: number[]): number => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
const px = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y);
const angleDeg = (a: number[], b: number[]): number => {
  const d = Math.abs(a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! + a[3]! * b[3]!);
  return (2 * Math.acos(Math.min(1, d)) * 180) / Math.PI;
};

const readPose = (page: Page): Promise<Pose> => page.evaluate(() => {
  const viewer = (window as any).__dtxViewer;
  return {
    pos: viewer.camera.position.toArray(),
    quat: viewer.camera.quaternion.toArray(),
    target: viewer.controls.target.toArray(),
  };
});

// OrbitControls decays per frame. A fixed delay can leave the previous
// rotation active on software WebGL and contaminate the next drag.
// 软件渲染低帧率时等待惯性衰减，仍要求连续 5 帧通过同一位姿阈值。
async function waitForCameraRest(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const viewer = (window as any).__dtxViewer;
    const q = viewer.camera.quaternion;
    const p = viewer.camera.position;
    const t = viewer.controls.target;
    const state = viewer.__mbdRestProbe;
    const stable = state && state.q.angleTo(q) < 0.000001
      && state.p.distanceToSquared(p) < 1e-10
      && state.t.distanceToSquared(t) < 1e-10;
    viewer.__mbdRestProbe = {
      q: q.clone(), p: p.clone(), t: t.clone(), frames: stable ? state.frames + 1 : 0,
    };
    if (viewer.__mbdRestProbe.frames < 5) return false;
    delete viewer.__mbdRestProbe;
    return true;
  }, null, { polling: 'raf', timeout: 45_000 });
}

/** 把相机摆回去。直接摆的相机尺寸层不知道，手动通知一次；再等惯性和布局停下来 */
async function setPose(page: Page, pose: Pose): Promise<void> {
  await waitForCameraRest(page);
  await page.evaluate((to) => {
    const w = window as any;
    const viewer = w.__dtxViewer;
    viewer.camera.position.fromArray(to.pos);
    viewer.controls.target.fromArray(to.target);
    viewer.controls.update();
    w.__viewerContext.dimensionSystem.value.notifyViewerChanged();
  }, pose);
  await waitForCameraRest(page);
}

const sessionPhase = (page: Page): Promise<string> => page.evaluate(() => {
  const status = (window as any).__viewerContext.dimensionSystem.value.pointer.sessionStatus;
  return status ? `${status.kind}:${status.phase}` : '';
});

const userPlacement = (page: Page): Promise<unknown> => page.evaluate(
  () => (window as any).__viewerContext.dimensionSystem.value.document.state.records[0].placement,
);

const selectedDimension = (page: Page): Promise<string | null> => page.evaluate(
  () => (window as any).__viewerContext.dimensionSystem.value.viewport.getSelection(),
);

/** 场景里选中的构件 */
const selectedObjects = (page: Page): Promise<string[]> => page.evaluate(
  () => [...((window as any).__xeokitViewer?.__dtxSelection?.getSelected() ?? [])],
);

/** 长按记下的旋转中心；没有记是 null */
const rememberedPivot = (page: Page): Promise<number[] | null> => page.evaluate(
  () => (window as any).__dtxPivot.getRememberedPivot()?.toArray() ?? null,
);

/** 在画布上的一点按下再松开，中间不移动。holdMs 超过 300 就是长按 */
async function press(page: Page, rect: Rect, at: Pt, holdMs = 40): Promise<void> {
  const x = rect.left + at.x;
  const y = rect.top + at.y;
  await page.mouse.move(x - 3, y - 3);
  await page.waitForTimeout(80);
  await page.mouse.move(x, y);
  await page.waitForTimeout(150);
  await page.mouse.down();
  await page.waitForTimeout(holdMs);
  await page.mouse.up();
  await page.waitForTimeout(450);
}

/** 这条尺寸的标签中心（画布坐标）和大小，并确认中心那一点命中的就是它的标签 */
async function labelCentre(page: Page, id: string): Promise<Pt & { width: number; height: number }> {
  const label = await page.evaluate((dimensionId) => {
    const system = (window as any).__viewerContext.dimensionSystem.value;
    system.viewport.flushProjection?.();
    const bounds = system.viewport.getLayouts()
      .find((layout: any) => layout.dimensionId === dimensionId)?.labelBounds;
    if (!bounds) return null;
    const centre = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    const hit = system.viewport.hitTest([centre.x, centre.y], 6);
    return { ...centre, width: bounds.width, height: bounds.height, hitId: hit?.dimensionId ?? null, part: hit?.part ?? null };
  }, id);
  expect(label, `尺寸 ${id} 要排出标签`).not.toBeNull();
  expect({ hitId: label!.hitId, part: label!.part }, `标签中心命中的要是 ${id} 的标签`)
    .toEqual({ hitId: id, part: 'label' });
  return { x: label!.x, y: label!.y, width: label!.width, height: label!.height };
}

const overDimension = (page: Page, at: Pt): Promise<boolean> => page.evaluate(([x, y]) => {
  const system = (window as any).__viewerContext.dimensionSystem.value;
  system.viewport.flushProjection?.();
  return system.viewport.hitTest([x, y], 6) !== null;
}, [at.x, at.y] as const);

/** 在 at 按下 button，分 steps 步拖过 delta，松手，等惯性停下；返回相机整体动了多少 */
async function drag(page: Page, rect: Rect, at: Pt, button: Button, delta: [number, number], steps = 15) {
  const x = rect.left + at.x;
  const y = rect.top + at.y;
  await page.mouse.move(x - 3, y - 3);
  await page.waitForTimeout(80);
  await page.mouse.move(x, y);
  await page.waitForTimeout(150);
  await waitForCameraRest(page);
  const before = await readPose(page);
  await page.mouse.down({ button });
  await page.waitForTimeout(60);
  for (let i = 1; i <= steps; i += 1) {
    await page.mouse.move(x + (delta[0] * i) / steps, y + (delta[1] * i) / steps);
    await page.waitForTimeout(24);
  }
  await page.mouse.up({ button });
  await waitForCameraRest(page);
  const end = await readPose(page);
  const viewDistance = dist(before.pos, before.target) || 1;
  return {
    /** 相机转了多少度 */
    rotateDeg: angleDeg(before.quat, end.quat),
    /** 观察中心挪了多少，除以视距 */
    targetShift: dist(before.target, end.target) / viewDistance,
    /** 视距变成了原来的几倍 */
    distRatio: dist(end.pos, end.target) / viewDistance,
  };
}

/** 打开 demo，建一条用户线性尺寸，再登记一条同一对点、摆在另一侧的只读外部尺寸 */
async function openSceneWithDimensions(page: Page): Promise<Scene> {
  await page.goto(DEMO_URL);
  await waitForDemoReady(page);
  await page.waitForFunction(() => Boolean((window as any).__viewerContext?.dimensionSystem?.value));
  await page.locator('[data-ribbon-tab="view"]').first().click();
  await page.locator('[data-command="panel.dimension"]').first().click();
  await expect(page.getByTestId('dimension.create.linear')).toBeVisible();
  // 面板一开画布会缩，等它停下来再扫
  await page.waitForTimeout(800);

  const scan = await page.evaluate(() => {
    type Q = { x: number; y: number };
    const selection = (window as any).__xeokitViewer.__dtxSelection;
    const canvas = document.querySelector('canvas.viewer') as HTMLCanvasElement;
    const rect = canvas.getBoundingClientRect();
    const uncovered = (p: Q) => document.elementFromPoint(rect.left + p.x, rect.top + p.y) === canvas;
    const surface: Q[] = [];
    const empties: Q[] = [];
    const steps = 20;
    for (let j = 3; j <= steps - 3; j += 1) {
      for (let i = 3; i <= steps - 3; i += 1) {
        const p = { x: Math.round((rect.width * i) / steps), y: Math.round((rect.height * j) / steps) };
        if (!uncovered(p)) continue;
        if (selection.pickPoint(p)) surface.push(p); else empties.push(p);
      }
    }
    // 拾点取屏幕上离得最远的一对；放置点取中点沿连线法向偏 70 px，哪一侧没被盖住用哪一侧
    let a = surface[0] ?? null;
    let b = surface[surface.length - 1] ?? null;
    for (const p of surface) {
      for (const q of surface) {
        if (a && b && Math.hypot(p.x - q.x, p.y - q.y) > Math.hypot(a.x - b.x, a.y - b.y)) { a = p; b = q; }
      }
    }
    let place: Q | null = null;
    if (a && b) {
      const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      for (const side of [1, -1]) {
        const candidate = {
          x: Math.round((a.x + b.x) / 2 - ((b.y - a.y) / length) * 70 * side),
          y: Math.round((a.y + b.y) / 2 + ((b.x - a.x) / length) * 70 * side),
        };
        const inside = candidate.x > 0 && candidate.y > 0 && candidate.x < rect.width && candidate.y < rect.height;
        if (inside && uncovered(candidate)) { place = candidate; break; }
      }
    }
    return { rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height }, a, b, place, surface, empties };
  });
  expect(scan.a && scan.b && scan.place, '演示场景里要找得到两个拾点和一个放置点').toBeTruthy();
  const rect = scan.rect;

  await page.getByTestId('dimension.create.linear').click();
  for (const point of [scan.a!, scan.b!, scan.place!]) {
    await page.mouse.click(rect.left + point.x, rect.top + point.y);
    await page.waitForTimeout(350);
  }
  await expect.poll(() => page.evaluate(
    () => (window as any).__viewerContext.dimensionSystem.value.document.state.records.length,
  ), { message: '拾两点再放置，应该建出一条用户尺寸' }).toBe(1);

  const userId = await page.evaluate((readOnlyId) => {
    const system = (window as any).__viewerContext.dimensionSystem.value;
    const record = system.document.state.records[0];
    system.replaceExternalSource('mbd', [{
      id: readOnlyId,
      source: 'mbd',
      sourceLabel: 'MBD',
      role: 'external',
      layout: {
        id: readOnlyId,
        kind: 'linear',
        role: 'external',
        labelPinned: false,
        a: record.a.snapshot,
        b: record.b.snapshot,
        placement: { ...record.placement, side: -record.placement.side },
      },
    }]);
    return record.id as string;
  }, READ_ONLY_ID);
  // 等两个尺寸同时进入已发布帧，避免解码或绘制慢时读到旧帧。
  await page.waitForFunction(([user, external]) => {
    const system = (window as any).__viewerContext.dimensionSystem.value;
    const layouts = system.viewport.getLayouts();
    return [user, external].every(id =>
      layouts.some((l: any) => l.dimensionId === id && l.labelBounds?.width > 0));
  }, [userId, READ_ONLY_ID]);

  const userLabel = await labelCentre(page, userId);
  const readOnlyLabel = await labelCentre(page, READ_ONLY_ID);
  let empty: Pt | null = null;
  for (const point of scan.empties) {
    if (point.x < 120 || point.y < 120 || point.x > rect.width - 260 || point.y > rect.height - 160) continue;
    if (px(point, userLabel) < 220 || px(point, readOnlyLabel) < 220) continue;
    if (await overDimension(page, point)) continue;
    empty = point;
    break;
  }
  expect(empty, '画布上要有一处没有模型、没有尺寸图形的空白').not.toBeNull();

  let freeSurface: Pt | null = null;
  for (const point of scan.surface) {
    if (px(point, userLabel) < 120 || px(point, readOnlyLabel) < 120) continue;
    if (await overDimension(page, point)) continue;
    freeSurface = point;
    break;
  }
  expect(freeSurface, '构件表面要有一处不压尺寸图形的点').not.toBeNull();

  return { rect, surface: scan.a!, freeSurface: freeSurface!, empty: empty!, userId, base: await readPose(page) };
}

test.use({ viewport: { width: 1600, height: 1000 } });
// 真实鼠标输入要一条一条量：同一个文件里的用例不并行，免得互相抢帧
test.describe.configure({ mode: 'default' });

test.describe('尺寸只认主键', () => {
  test('右键拖、中键拖从标签上起：相机照常平移、缩放，用户尺寸的标签不被拖走', async ({ page }) => {
    const scene = await openSceneWithDimensions(page);

    for (const [what, id] of [['只读尺寸', READ_ONLY_ID], ['用户尺寸', scene.userId]] as const) {
      const placementBefore = await userPlacement(page);

      await setPose(page, scene.base);
      const pan = await drag(page, scene.rect, await labelCentre(page, id), 'right', [150, 50]);
      expect(pan.targetShift, `右键从${what}的标签上起拖，相机应该平移`).toBeGreaterThan(PAN_MIN);

      await setPose(page, scene.base);
      const dolly = await drag(page, scene.rect, await labelCentre(page, id), 'middle', [0, 120]);
      expect(Math.abs(dolly.distRatio - 1), `中键从${what}的标签上起拖，相机应该缩放`).toBeGreaterThan(DOLLY_MIN);

      expect(await userPlacement(page), `右键、中键在${what}的标签上拖，用户尺寸的摆放不该变`).toEqual(placementBefore);
      expect(await sessionPhase(page), '右键、中键不该开出尺寸会话').toBe('');
    }

    // 主键照旧：单击只读尺寸的标签选中它，相机不动
    await setPose(page, scene.base);
    const label = await labelCentre(page, READ_ONLY_ID);
    const before = await readPose(page);
    await page.mouse.click(scene.rect.left + label.x, scene.rect.top + label.y);
    await page.waitForTimeout(400);
    expect(await selectedDimension(page), '主键单击标签应该选中这条尺寸').toBe(READ_ONLY_ID);
    const after = await readPose(page);
    expect(dist(before.pos, after.pos) / (dist(before.pos, before.target) || 1), '单击标签相机不该动').toBeLessThan(1e-6);
  });

  test('创建会话进行中：右键、中键单击不算拾点，右键拖、中键拖照常动相机', async ({ page }) => {
    const scene = await openSceneWithDimensions(page);
    const surface = { x: scene.rect.left + scene.surface.x, y: scene.rect.top + scene.surface.y };

    await page.getByTestId('dimension.create.linear').click();
    await expect.poll(() => sessionPhase(page)).toBe('linear:pick-first');

    for (const button of ['right', 'middle'] as const) {
      await page.mouse.click(surface.x, surface.y, { button });
      await page.waitForTimeout(400);
      expect(await sessionPhase(page), `${button} 单击构件表面不该算拾点`).toBe('linear:pick-first');
    }

    await setPose(page, scene.base);
    const pan = await drag(page, scene.rect, scene.empty, 'right', [150, 50]);
    expect(pan.targetShift, '创建中右键拖，相机应该平移').toBeGreaterThan(PAN_MIN);

    await setPose(page, scene.base);
    const dolly = await drag(page, scene.rect, scene.empty, 'middle', [0, 120]);
    expect(Math.abs(dolly.distRatio - 1), '创建中中键拖，相机应该缩放').toBeGreaterThan(DOLLY_MIN);
    expect(await sessionPhase(page), '右键、中键拖动不该推进会话').toBe('linear:pick-first');

    // 主键照旧拾点
    await setPose(page, scene.base);
    await page.mouse.click(surface.x, surface.y);
    await expect.poll(() => sessionPhase(page), { message: '主键单击构件表面应该拾到第一点' }).toBe('linear:pick-second');
    await page.getByTestId('dimension.cancel').click();
    await expect.poll(() => sessionPhase(page)).toBe('');
  });

  test('从空白处左键起拖旋转、光标横穿标签：移动事件一个都不被尺寸层吃掉', async ({ page }) => {
    const scene = await openSceneWithDimensions(page);
    await setPose(page, scene.base);
    const label = await labelCentre(page, READ_ONLY_ID);
    // 起拖点紧挨着标签、又不压着任何尺寸图形：相机一转标签会挪，离得远光标就追不上它。四个方向挑一个空着的
    let approach: { start: Pt; step: Pt } | null = null;
    for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]] as const) {
      const reach = (dx === 0 ? label.height : label.width) / 2 + 14;
      const start = { x: label.x + dx * reach, y: label.y + dy * reach };
      if (await overDimension(page, start)) continue;
      approach = { start, step: { x: -dx * 2, y: -dy * 2 } };
      break;
    }
    expect(approach, '标签旁边要有一处不压尺寸图形的起拖点').not.toBeNull();
    const { start, step } = approach!;

    // 文档上的捕获监听数全部移动；画布上最后注册的监听只数得到尺寸层放过来的
    await page.evaluate(() => {
      const w = window as any;
      w.__e2ePointerMoves = { all: 0, passed: 0, armed: false };
      document.addEventListener('pointermove', () => { if (w.__e2ePointerMoves.armed) w.__e2ePointerMoves.all += 1; }, true);
      (document.querySelector('canvas.viewer') as HTMLCanvasElement)
        .addEventListener('pointermove', () => { if (w.__e2ePointerMoves.armed) w.__e2ePointerMoves.passed += 1; });
    });

    const x = scene.rect.left + start.x;
    const y = scene.rect.top + start.y;
    await page.mouse.move(x - 3, y - 3);
    await page.waitForTimeout(80);
    await page.mouse.move(x, y);
    await page.waitForTimeout(150);
    const before = await readPose(page);
    await page.mouse.down({ button: 'left' });
    await page.waitForTimeout(60);
    await page.evaluate(() => { (window as any).__e2ePointerMoves.armed = true; });
    let stepsOverDimension = 0;
    for (let i = 1; i <= 40; i += 1) {
      const cursor = { x: start.x + step.x * i, y: start.y + step.y * i };
      await page.mouse.move(scene.rect.left + cursor.x, scene.rect.top + cursor.y);
      await page.waitForTimeout(24);
      if (await overDimension(page, cursor)) stepsOverDimension += 1;
    }
    const moves = await page.evaluate(() => ({ ...(window as any).__e2ePointerMoves }));
    await page.mouse.up({ button: 'left' });
    await page.waitForTimeout(400);
    const after = await readPose(page);

    expect(stepsOverDimension, '拖动途中光标要真的压到过尺寸图形，否则这条什么都没量').toBeGreaterThan(0);
    expect(moves.all, '拖动期间应该有移动事件').toBeGreaterThanOrEqual(40);
    expect(moves.passed, '尺寸层没有会话，别人的拖动它不该拦').toBe(moves.all);
    expect(dist(before.pos, after.pos) / (dist(before.pos, before.target) || 1), '相机应该转起来了').toBeGreaterThan(0.05);
  });
});

test.describe('只读标注不拦相机', () => {
  test('在只读标签上按住左键拖：相机照常转，标注不被选中；用户尺寸的标签照旧是拖标签', async ({ page }) => {
    const scene = await openSceneWithDimensions(page);
    await page.evaluate(() => (window as any).__viewerContext.dimensionSystem.value.viewport.setSelection(null));

    await setPose(page, scene.base);
    const fromEmpty = await drag(page, scene.rect, scene.empty, 'left', [150, 50]);
    expect(fromEmpty.rotateDeg, '对照：空白处左键拖，相机应该转').toBeGreaterThan(5);

    await setPose(page, scene.base);
    const fromLabel = await drag(page, scene.rect, await labelCentre(page, READ_ONLY_ID), 'left', [150, 50]);
    expect(fromLabel.rotateDeg, '从只读标签上起拖，相机转的角度应该和从空白处起拖相当').toBeGreaterThan(fromEmpty.rotateDeg * 0.5);
    expect(await selectedDimension(page), '拖动不是单击，不该选中这条标注').toBeNull();
    expect(await sessionPhase(page)).toBe('');

    // 拖得动的照旧：用户尺寸的标签按住拖，标签跟着走，相机不转
    await setPose(page, scene.base);
    const placementBefore = await userPlacement(page);
    const fromUserLabel = await drag(page, scene.rect, await labelCentre(page, scene.userId), 'left', [60, -48]);
    expect(fromUserLabel.rotateDeg, '拖用户尺寸的标签，相机不该转').toBeLessThan(0.01);
    expect(await userPlacement(page), '用户尺寸的标签应该被拖动了').not.toEqual(placementBefore);
  });

  test('单击只读标签：选中它，场景里已有的选中不被清掉；慢一点的单击不动记住的旋转中心', async ({ page }) => {
    const scene = await openSceneWithDimensions(page);

    // 先在构件上长按：记下旋转中心；松手等于一次单击，顺带选中这个构件
    await press(page, scene.rect, scene.freeSurface, LONG_PRESS_MS);
    const remembered = await rememberedPivot(page);
    expect(remembered, '在构件上长按应该记下旋转中心').not.toBeNull();
    const selected = await selectedObjects(page);
    expect(selected, '长按松手应该选中按住的构件').toHaveLength(1);

    for (const [what, holdMs] of [['单击', 40], ['按住 0.7 秒再松手', LONG_PRESS_MS]] as const) {
      await page.evaluate(() => (window as any).__viewerContext.dimensionSystem.value.viewport.setSelection(null));
      await setPose(page, scene.base);
      const before = await readPose(page);
      await press(page, scene.rect, await labelCentre(page, READ_ONLY_ID), holdMs);
      const after = await readPose(page);

      expect(await selectedDimension(page), `${what}只读标签应该选中这条标注`).toBe(READ_ONLY_ID);
      expect(await selectedObjects(page), `${what}只读标签不该触发场景拾取，已有的选中不变`).toEqual(selected);
      expect(await rememberedPivot(page), `${what}只读标签不该记下或取消旋转中心`).toEqual(remembered);
      expect(angleDeg(before.quat, after.quat), `${what}只读标签相机不该转`).toBeLessThan(0.01);
    }
  });

  test('工具模式下照旧：按在只读标签上由尺寸选中并拿走，按住拖相机不转', async ({ page }) => {
    const scene = await openSceneWithDimensions(page);
    await page.evaluate(() => (window as any).__viewerContext.dimensionSystem.value.viewport.setSelection(null));
    await page.evaluate(() => (window as any).__viewerToolStore.setToolMode('xeokit_measure_distance'));
    // 切工具模式会出提示条，画布可能变尺寸：等它停下来，重新量画布
    await page.waitForTimeout(800);
    const rect = await page.evaluate(() => {
      const r = (document.querySelector('canvas.viewer') as HTMLCanvasElement).getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    });
    await setPose(page, scene.base);

    const fromLabel = await drag(page, rect, await labelCentre(page, READ_ONLY_ID), 'left', [150, 50]);
    expect(fromLabel.rotateDeg, '测量态下从只读标签上起拖，相机不该转').toBeLessThan(0.01);
    expect(await selectedDimension(page), '测量态下按在只读标签上，按下时就选中').toBe(READ_ONLY_ID);

    await page.evaluate(() => (window as any).__viewerToolStore.setToolMode('none'));
  });
});
