import { afterEach, describe, expect, it, vi } from 'vitest';

import { Box3, Color, Matrix4, PerspectiveCamera, Raycaster, Vector2, Vector3 } from 'three';

import { createModelUnitCompareController, fitComparisonOverview, type BrowseFrameDetail, type ModelUnitCompareHost } from './modelUnitCompareController';

import type { ModelVersion } from '@/model-source';
import type { DTXLayer } from '@/utils/three/dtx';
import type { DtxViewer } from '@/viewer/dtx/DtxViewer';

import {
  MODEL_UNIT_VERSION_COMPARE_STATE_EVENT,
  type ModelUnitGeometryDiff,
  type ModelUnitVersionCompareOpenDetail,
  type ModelUnitVersionCompareRuntimeState,
  type ModelUnitVersionSide,
} from '@/utils/modelUnitVersionCompare';

/**
 * `modelUnitCompareController`（版本对比审核计划 P2-2 从 ViewerPanel 抽出）用假 host / 假图层跑完整条路：
 * open 装两侧并着色、环境藏目标、相机对框、运行态发布；clear 还显隐 / 相机 / 图层；切 A-B / 只看差异 / 分屏的守卫；
 * 事件路由；装到一半作废；定位；隔离图层拾取与「钉到那一版」。渲染本身（scissor pass）要 WebGL，不在这里。
 */

type FakeObject = { id: string; visible: boolean; box: Box3; material?: unknown };
class FakeLayer {
  objects = new Map<string, FakeObject>();
  disposed = false;
  hits = new Map<string, number>();
  constructor(objectIds: string[] = [], box = new Box3(new Vector3(0, 0, 0), new Vector3(1, 1, 1))) {
    for (const id of objectIds) this.objects.set(id, { id, visible: true, box: box.clone() });
  }
  getAllObjectIds(): string[] { return [...this.objects.keys()]; }
  getVisibleObjectIds(): string[] { return [...this.objects.values()].filter((o) => o.visible).map((o) => o.id); }
  isObjectVisible(id: string): boolean { return this.objects.get(id)?.visible ?? false; }
  setObjectVisible(id: string, visible: boolean): void { const o = this.objects.get(id); if (o) o.visible = visible; }
  setObjectsVisible(ids: string[], visible: boolean): void { for (const id of ids) this.setObjectVisible(id, visible); }
  setAllVisible(visible: boolean): void { for (const o of this.objects.values()) o.visible = visible; }
  getObjectBoundingBoxInto(id: string, target: Box3): Box3 | null { const o = this.objects.get(id); return o ? target.copy(o.box) : null; }
  getObjectLocalBoxAndWorldMatrixInto(): boolean { return false; }
  getBoundingBox(): Box3 | null {
    const box = new Box3();
    for (const o of this.objects.values()) box.union(o.box);
    return box.isEmpty() ? null : box;
  }
  raycastObject(id: string): { distance: number } | null {
    const o = this.objects.get(id);
    if (!o || !o.visible) return null;
    const distance = this.hits.get(id);
    return distance === undefined ? null : { distance };
  }
  setObjectMaterial(id: string, material: unknown): void { const o = this.objects.get(id); if (o) o.material = material; }
  getObjectColor(): Color { return new Color(0xff00ff); }
  dispose(): void { this.disposed = true; }
  removeObjects(ids: string[]): number { return ids.filter((id) => this.objects.delete(id)).length; }
  recompile(): void {}
  asLayer(): DTXLayer { return this as unknown as DTXLayer; }
}

function fakeViewer(): DtxViewer & { flyTo: ReturnType<typeof vi.fn>; fitClipPlanesToBox: ReturnType<typeof vi.fn> } {
  const camera = new PerspectiveCamera(50, 2, 0.1, 1000);
  camera.position.set(10, 10, 10);
  const target = new Vector3(0, 0, 0);
  return {
    camera,
    controls: { target, enabled: true, update: vi.fn() },
    cancelFlyTo: vi.fn(),
    renderer: {
      getContext: () => null,
      getSize: (v: Vector2) => v.set(800, 400),
      setScissorTest: vi.fn(),
      setViewport: vi.fn(),
      setScissor: vi.fn(),
      render: vi.fn(),
    },
    scene: {},
    flyTo: vi.fn(),
    fitClipPlanesToBox: vi.fn(),
  } as unknown as DtxViewer & { flyTo: ReturnType<typeof vi.fn>; fitClipPlanesToBox: ReturnType<typeof vi.fn> };
}

function version(sesno: number, impactKind: ModelVersion['impactKind'] = 'mesh'): ModelVersion {
  return { dbnum: 8000, unitRefno: '1_1', unitNoun: 'BRAN', sesno, sessionTime: null, impactKind };
}

function side(sesno: number, refnos: string[], impactKind: ModelVersion['impactKind'] = 'mesh'): ModelUnitVersionSide {
  return { version: version(sesno, impactKind), sesno, refnos, entries: new Map(refnos.map((refno) => [refno, []])) };
}

const ROWS: ModelUnitGeometryDiff[] = [
  { refno: '1_2', noun: 'FTUB', status: 'modified' },
  { refno: '1_3', noun: 'FTUB', status: 'unchanged' },
  { refno: '1_4', noun: 'ELBO', status: 'deleted' },
];

function detailOf(overrides: Partial<ModelUnitVersionCompareOpenDetail> = {}): ModelUnitVersionCompareOpenDetail {
  return {
    action: 'open',
    dbnum: 8000,
    unitRefno: '1_1',
    before: side(10, ['1_2', '1_3', '1_4']),
    after: side(20, ['1_2', '1_3']),
    refnos: ['1_2', '1_3', '1_4'],
    rows: ROWS,
    ...overrides,
  };
}

type Harness = ReturnType<typeof harness>;
function harness(options: { isDev?: boolean; loadedObjects?: (prefix: string) => number } = {}) {
  const viewer = fakeViewer();
  const primary = new FakeLayer(['o:1_2:0', 'o:1_3:0', 'o:1_4:0', 'o:9_9:0']);
  primary.setObjectVisible('o:1_3:0', false);
  const created: FakeLayer[] = [];
  const forgotten: FakeLayer[] = [];
  const attached: FakeLayer[] = [];
  const toasts: string[] = [];
  const selection = {
    pin: false,
    label: undefined as string | undefined,
    deleted: false,
    refno: null as string | null,
    clearSelection: vi.fn(),
    setSelectedRefno: vi.fn(),
    setSelectedDeletedRefno: vi.fn(),
    setSelectedRefnoAtVersion: vi.fn(),
  };
  const host: ModelUnitCompareHost = {
    viewer: () => viewer,
    primaryLayer: () => primary.asLayer(),
    createLayer: () => { const layer = new FakeLayer(); created.push(layer); return layer.asLayer(); },
    attachLayer: (layer) => { attached.push(layer as unknown as FakeLayer); },
    forgetLayer: (layer) => { forgotten.push(layer as unknown as FakeLayer); },
    loadInstances: vi.fn(async (layer, _dbnum, refnos, loadOptions) => {
      const fake = layer as unknown as FakeLayer;
      const prefix = loadOptions.objectIdPrefix;
      if (!prefix) return { loadedObjects: refnos.length }; // 环境重取
      if (loadOptions.replaceExistingObjects) fake.removeObjects(fake.getAllObjectIds().filter((id) => id.startsWith(`${prefix}:`)));
      const count = options.loadedObjects?.(prefix) ?? refnos.length;
      for (const refno of refnos.slice(0, count)) fake.objects.set(`${prefix}:${refno}:0`, { id: `${prefix}:${refno}:0`, visible: true, box: new Box3(new Vector3(0, 0, 0), new Vector3(2, 2, 2)) });
      return { loadedObjects: count };
    }),
    resolve: {
      refnoByObjectId: (_dbnum, objectId) => objectId.split(':')[1] ?? null,
      objectIdsByRefno: (_dbnum, refno) => primary.getAllObjectIds().filter((id) => id.startsWith(`o:${refno}:`)),
      objectIdsByUnitRefno: (_dbnum, unitRefno) => (unitRefno === '1_1' ? ['o:1_2:0', 'o:1_3:0', 'o:1_4:0'] : []),
    },
    normalizeRefno: (raw) => String(raw ?? '').trim().replace('/', '_'),
    requestRender: vi.fn(),
    toast: (message) => { toasts.push(message); },
    beforeSplit: vi.fn(),
    fitToBox: vi.fn(),
    renderOverlay: vi.fn(),
    onClear: vi.fn(),
    selection: {
      clearSelection: selection.clearSelection,
      setSelectedRefno: selection.setSelectedRefno,
      setSelectedDeletedRefno: selection.setSelectedDeletedRefno,
      setSelectedRefnoAtVersion: selection.setSelectedRefnoAtVersion,
      hasVersionPin: () => selection.pin,
      versionLabel: () => selection.label,
      selectedIsDeleted: () => selection.deleted,
      selectedRefno: () => selection.refno,
    },
    isDev: options.isDev ?? false,
  };
  const published: (ModelUnitVersionCompareRuntimeState | null)[] = [];
  const onState = (event: Event) => published.push((event as CustomEvent<ModelUnitVersionCompareRuntimeState | null>).detail);
  window.addEventListener(MODEL_UNIT_VERSION_COMPARE_STATE_EVENT, onState);
  const controller = createModelUnitCompareController(host);
  return {
    viewer, primary, created, forgotten, attached, toasts, selection, host, controller, published,
    teardown: () => { controller.dispose(); window.removeEventListener(MODEL_UNIT_VERSION_COMPARE_STATE_EVENT, onState); },
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('modelUnitCompareController', () => {
  let current: Harness | null = null;
  afterEach(() => { current?.teardown(); current = null; });

  it('open：重取环境保持显隐、藏掉目标单元、两侧各装一层并按四态着色、相机对框、ready 态带 splitOutline，运行态发布到 window', async () => {
    const h = current = harness({ isDev: true });
    const detail = detailOf();
    await h.controller.open(detail);
    await flush();

    const state = h.controller.state.value!;
    expect(state.status).toBe('ready');
    expect(state.activeSide).toBe('after');
    expect(state.viewMode).toBe('single');
    expect(state.diffOnly).toBe(false);
    expect(state.environment).toEqual({ loadedRefnos: 4, refreshing: false });
    expect(state.splitOutline).toEqual({ compositor: true, renderer: null });
    expect(h.controller.statusCounts.value).toEqual({ added: 0, deleted: 1, modified: 1, unchanged: 1 });
    // 环境：已加载的 4 个 refno 重取一遍（forceReload）；之前藏着的 1_3 仍藏着、目标单元三件全藏、环境 9_9 还在
    const loads = (h.host.loadInstances as ReturnType<typeof vi.fn>).mock.calls;
    expect(loads[0]![3]).toEqual({ forceReloadRefnos: ['1_2', '1_3', '1_4', '9_9'], replaceExistingObjects: true });
    expect(h.primary.isObjectVisible('o:1_2:0')).toBe(false);
    expect(h.primary.isObjectVisible('o:1_4:0')).toBe(false);
    expect(h.primary.isObjectVisible('o:9_9:0')).toBe(true);
    // 两层：A 三件（含被删的 1_4）、B 两件；按 rows 上色，unchanged 的进「只看差异」要藏的桶
    expect(h.created).toHaveLength(2);
    const [a, b] = h.created as [FakeLayer, FakeLayer];
    expect(a.getAllObjectIds()).toEqual(['unit-compare:a:1_2:0', 'unit-compare:a:1_3:0', 'unit-compare:a:1_4:0']);
    expect(b.getAllObjectIds()).toEqual(['unit-compare:b:1_2:0', 'unit-compare:b:1_3:0']);
    expect(a.objects.get('unit-compare:a:1_4:0')!.material).toBeTruthy();
    expect(h.attached).toEqual([a, b]);
    // 缺省显 B：A 层整层关、B 层开
    expect(a.getVisibleObjectIds()).toEqual([]);
    expect(b.getVisibleObjectIds()).toEqual(['unit-compare:b:1_2:0', 'unit-compare:b:1_3:0']);
    expect(h.host.fitToBox).toHaveBeenCalledTimes(1);
    // dev 钩子（e2e 读的那些数字）
    const hook = (window as unknown as { __modelUnitVersionCompare?: Record<string, unknown> }).__modelUnitVersionCompare!;
    expect(hook).toMatchObject({ unitRefno: '1_1', beforeSesno: 10, afterSesno: 20, beforeObjects: 3, afterObjects: 2, activeSide: 'after', hiddenWhenDiffOnly: { before: 1, after: 1 } });
    // 运行态发布：loading → ready 至少各一发，最后一发是 ready 的副本
    expect(h.published.length).toBeGreaterThanOrEqual(2);
    expect(h.published.at(-1)?.status).toBe('ready');
  });

  it('tombstone 的那一侧不装几何；某一侧装出 0 件 → error 态 + toast，本轮图层放掉、环境显隐还回去', async () => {
    const h = current = harness();
    await h.controller.open(detailOf({ after: side(20, [], 'tombstone') }));
    expect(h.controller.state.value?.status).toBe('ready');
    const loads = (h.host.loadInstances as ReturnType<typeof vi.fn>).mock.calls.filter((call) => call[3]?.objectIdPrefix);
    expect(loads.map((call) => call[3].objectIdPrefix)).toEqual(['unit-compare:a']);
    h.controller.clear();

    const failing = current = harness({ loadedObjects: (prefix) => (prefix === 'unit-compare:a' ? 0 : 3) });
    h.teardown();
    await failing.controller.open(detailOf());
    const state = failing.controller.state.value!;
    expect(state.status).toBe('error');
    expect(state.error).toBe('版本 A（10）没有可显示的几何对象');
    expect(failing.toasts).toEqual(['最小交付单元版本加载失败：版本 A（10）没有可显示的几何对象']);
    expect(failing.created.every((layer) => layer.disposed)).toBe(true);
    expect(failing.forgotten).toHaveLength(2);
    // 目标单元的显隐按打开前还回去（1_3 本来就藏着）
    expect(failing.primary.isObjectVisible('o:1_2:0')).toBe(true);
    expect(failing.primary.isObjectVisible('o:1_3:0')).toBe(false);
  });

  it('clear：先让视口放掉校审持有的那份、还显隐 / 相机、放图层、清钉在某一版的选中；runId 递增', async () => {
    const h = current = harness();
    await h.controller.open(detailOf());
    const runBefore = h.controller.runId;
    h.controller.focus('1_4');
    h.viewer.camera.position.set(99, 99, 99);
    h.selection.pin = true;
    h.controller.clear();

    expect(h.viewer.cancelFlyTo).toHaveBeenCalledOnce();
    expect(h.host.onClear).toHaveBeenCalledTimes(2); // open 开头的 clear() + 这一次
    expect(h.controller.runId).toBe(runBefore + 1);
    expect(h.controller.state.value).toBeNull();
    expect(h.created.every((layer) => layer.disposed)).toBe(true);
    expect(h.primary.isObjectVisible('o:1_2:0')).toBe(true);
    expect(h.primary.isObjectVisible('o:1_4:0')).toBe(true);
    expect(h.viewer.camera.position.toArray()).toEqual([10, 10, 10]);
    expect(h.selection.clearSelection).toHaveBeenCalledTimes(1);
    await flush();
    expect(h.published.at(-1)).toBeNull();
  });

  it('清理也恢复 B 之后才新增、进入时按整单元隐藏的构件', async () => {
    const h = current = harness();
    await h.controller.open(detailOf({ before: side(10, ['1_2', '1_3']), rows: ROWS.slice(0, 2) }));
    expect(h.primary.isObjectVisible('o:1_4:0')).toBe(false);
    await h.controller.refreshEnvironment();
    h.controller.clear();
    expect(h.primary.isObjectVisible('o:1_4:0')).toBe(true);
    expect(h.primary.isObjectVisible('o:1_3:0')).toBe(false);
  });

  it('部分网格缺失时提示具体的版本和构件，不把不完整的图层标为就绪', async () => {
    const h = current = harness();
    const load = h.host.loadInstances;
    h.host.loadInstances = async (...args) => ({
      ...await load(...args), missingRefnos: args[3].objectIdPrefix === 'unit-compare:b' ? ['1_2'] : [],
    });
    await h.controller.open(detailOf());
    expect(h.controller.state.value?.status).toBe('error');
    expect(h.toasts[0]).toMatch(/版本 B.*1_2/);
    expect(h.primary.isObjectVisible('o:1_2:0')).toBe(true);
  });

  it('setSide / setDiffOnly / setViewMode：没 ready 不动；ready 后切 A 开 A 层关 B 层，只看差异藏 unchanged，切分屏先收工具', async () => {
    const h = current = harness();
    h.controller.setSide('before');
    h.controller.setViewMode('split');
    expect(h.host.beforeSplit).not.toHaveBeenCalled();
    await h.controller.open(detailOf());
    const [a, b] = h.created as [FakeLayer, FakeLayer];

    h.controller.setSide('before');
    expect(h.controller.state.value?.activeSide).toBe('before');
    expect(a.getVisibleObjectIds()).toHaveLength(3);
    expect(b.getVisibleObjectIds()).toEqual([]);

    h.controller.setDiffOnly(true);
    expect(h.controller.state.value?.diffOnly).toBe(true);
    expect(a.getVisibleObjectIds()).toEqual(['unit-compare:a:1_2:0', 'unit-compare:a:1_4:0']);
    h.controller.setDiffOnly(true); // 同值不重复
    h.controller.setDiffOnly(false);
    expect(a.getVisibleObjectIds()).toHaveLength(3);

    expect(h.controller.isSplitReady()).toBe(false);
    h.controller.setViewMode('split');
    expect(h.host.beforeSplit).toHaveBeenCalledTimes(1);
    expect(h.controller.state.value?.viewMode).toBe('split');
    expect(h.controller.isSplitReady()).toBe(true);
    h.controller.setViewMode('single');
    expect(h.host.beforeSplit).toHaveBeenCalledTimes(1);
  });

  it('handleEvent：close / focus / set-* / refresh-environment / request-state 各走各的，其余当 open', async () => {
    const h = current = harness();
    const event = (detail: unknown) => new CustomEvent('x', { detail });
    h.controller.handleEvent(event({ action: 'request-state' }));
    expect(h.published.at(-1)).toBeNull();
    h.controller.handleEvent(event(detailOf()));
    await flush();
    await flush();
    expect(h.controller.state.value?.status).toBe('ready');
    h.controller.handleEvent(event({ action: 'set-side', side: 'before' }));
    expect(h.controller.state.value?.activeSide).toBe('before');
    h.controller.handleEvent(event({ action: 'set-view-mode', viewMode: 'split' }));
    expect(h.controller.state.value?.viewMode).toBe('split');
    h.controller.handleEvent(event({ action: 'set-diff-only', diffOnly: true }));
    expect(h.controller.state.value?.diffOnly).toBe(true);
    h.controller.handleEvent(event({ action: 'close' }));
    expect(h.controller.state.value).toBeNull();
  });

  it('open 到一半 shouldApply 变假 → 悄悄收掉（state 为 null、图层放掉、不报错不 toast）；新的 open 作废旧的那轮', async () => {
    const h = current = harness();
    let apply = true;
    const first = h.controller.open(detailOf(), { shouldApply: () => apply });
    apply = false;
    await first;
    expect(h.controller.state.value).toBeNull();
    expect(h.toasts).toEqual([]);
    expect(h.created.every((layer) => layer.disposed)).toBe(true);

    const slow = detailOf({ before: side(11, ['1_2']), after: side(21, ['1_2']) });
    const fast = detailOf();
    const slowOpen = h.controller.open(slow);
    const fastOpen = h.controller.open(fast);
    await Promise.all([slowOpen, fastOpen]);
    // 留下的是后一轮（A 10 → B 20），先一轮（11 → 21）作废
    expect(h.controller.state.value?.detail.before.sesno).toBe(fast.before.sesno);
    expect(h.controller.state.value?.detail.after.sesno).toBe(fast.after.sesno);
    expect(h.controller.state.value?.status).toBe('ready');
    // 作废的那一轮建的两层已放掉，只剩活着的两层
    expect(h.created.filter((layer) => !layer.disposed)).toHaveLength(2);
  });

  it('focus：隔离图层里找到就飞过去并普通选中；rows 里 deleted 的按「已删除」登记；已登记过的幽灵不覆盖；回落主图层的普通选中；哪儿都没有相机不动', async () => {
    const h = current = harness();
    await h.controller.open(detailOf());
    // 两侧都有的 modified 行：普通选中
    h.controller.focus('1/2');
    expect(h.viewer.flyTo).toHaveBeenCalledTimes(1);
    expect(h.selection.setSelectedRefno).toHaveBeenCalledWith('1_2');
    expect(h.selection.setSelectedDeletedRefno).not.toHaveBeenCalled();

    // rows 里 deleted 的行（只在 A 层有）：按「已删除」登记，不走普通选中——否则属性面板去拉当前会话、404 红条
    h.controller.focus('1/4');
    expect(h.viewer.flyTo).toHaveBeenCalledTimes(2);
    expect(h.selection.setSelectedDeletedRefno).toHaveBeenCalledWith('1_4');
    expect(h.selection.setSelectedRefno).toHaveBeenCalledTimes(1);

    // 树差异模式已按「已删除」登记过的（含 B 版之后才被删的新增 / 修改）：两种选中都不再调，相机照飞
    h.selection.deleted = true;
    h.selection.refno = '1_4';
    h.controller.focus('1_4');
    expect(h.viewer.flyTo).toHaveBeenCalledTimes(3);
    expect(h.selection.setSelectedRefno).toHaveBeenCalledTimes(1);
    expect(h.selection.setSelectedDeletedRefno).toHaveBeenCalledTimes(1);
    h.selection.refno = '1_2';
    h.controller.focus('1_2');
    expect(h.selection.setSelectedRefno).toHaveBeenCalledTimes(1);
    expect(h.selection.setSelectedDeletedRefno).toHaveBeenCalledTimes(1);
    h.selection.deleted = false;
    h.selection.refno = null;

    // 不在 A / B 里、主图层里有 → 回落主图层、普通选中（它一定在当前会话里）
    h.controller.focus('9_9');
    expect(h.viewer.flyTo).toHaveBeenCalledTimes(5);
    expect(h.selection.setSelectedRefno).toHaveBeenLastCalledWith('9_9');

    h.controller.focus('7_7');
    expect(h.viewer.flyTo).toHaveBeenCalledTimes(5);
  });

  it('focus 切侧：单视口里几何只在一侧有而当前显示另一侧 → 顺手切到那一侧；两侧都有不切；分屏不切；回落主图层不切', async () => {
    const h = current = harness();
    await h.controller.open(detailOf());
    const [a, b] = h.created as [FakeLayer, FakeLayer];
    expect(h.controller.state.value?.activeSide).toBe('after');

    // 被删的 1_4 只在 A 层：缺省显 B → 切到 A（A 层开、B 层关），dev 钩子没开不报错
    h.controller.focus('1_4');
    expect(h.controller.state.value?.activeSide).toBe('before');
    expect(a.getVisibleObjectIds()).toHaveLength(3);
    expect(b.getVisibleObjectIds()).toEqual([]);
    // 两侧都有的 1_2：留在当前侧
    h.controller.focus('1_2');
    expect(h.controller.state.value?.activeSide).toBe('before');
    // 新增的只在 B 层：从 A 切回 B
    b.objects.set('unit-compare:b:1_5:0', { id: 'unit-compare:b:1_5:0', visible: false, box: new Box3(new Vector3(3, 3, 3), new Vector3(4, 4, 4)) });
    h.controller.focus('1_5');
    expect(h.controller.state.value?.activeSide).toBe('after');
    expect(b.isObjectVisible('unit-compare:b:1_5:0')).toBe(true);
    // 回落主图层的环境构件：与 A / B 无关，不切
    h.controller.focus('9_9');
    expect(h.controller.state.value?.activeSide).toBe('after');

    // 分屏两侧都画着：只在 A 层的也不切
    h.controller.setViewMode('split');
    h.controller.focus('1_4');
    expect(h.viewer.flyTo).toHaveBeenCalledTimes(5);
    expect(h.controller.state.value?.activeSide).toBe('after');
  });

  it('focus 整单元被删（B 侧 tombstone）：单元根与成员都按「已删除」登记并切到 A；多单元只看它自己那一组的 B 侧', async () => {
    const h = current = harness();
    const deletedRows: ModelUnitGeometryDiff[] = [
      { refno: '1_2', noun: 'FTUB', status: 'deleted' },
      { refno: '1_3', noun: 'FTUB', status: 'deleted' },
      { refno: '1_4', noun: 'ELBO', status: 'deleted' },
    ];
    await h.controller.open(detailOf({ after: side(20, [], 'tombstone'), rows: deletedRows }));
    expect(h.controller.state.value?.activeSide).toBe('after');
    // 单元根 1_1 不在 rows 里、自己没几何：按它那个单元的 B 侧 tombstone 认作已删除，并起 A 层成员飞过去，切到 A
    h.controller.focus('1/1');
    expect(h.viewer.flyTo).toHaveBeenCalledTimes(1);
    expect(h.selection.setSelectedDeletedRefno).toHaveBeenLastCalledWith('1_1');
    expect(h.selection.setSelectedRefno).not.toHaveBeenCalled();
    expect(h.controller.state.value?.activeSide).toBe('before');
    // 成员行 deleted：同样登记为已删除
    h.controller.focus('1_3');
    expect(h.selection.setSelectedDeletedRefno).toHaveBeenLastCalledWith('1_3');
    expect(h.selection.setSelectedRefno).not.toHaveBeenCalled();

    // 多单元：1_1 两版都在（单元根不算删除、普通选中），2_1 的 B 侧 tombstone（单元根按已删除登记）
    const unit1 = { unitRefno: '1_1', unitNoun: 'BRAN', before: side(10, ['1_2', '1_3', '1_4']), after: side(20, ['1_2', '1_3']), rows: ROWS };
    const unit2 = { unitRefno: '2_1', unitNoun: 'EQUI', before: side(10, ['2_2']), after: side(20, [], 'tombstone'), rows: [{ refno: '2_2', noun: 'SUBE', status: 'deleted' as const }] };
    await h.controller.open(detailOf({
      unitRefno: '0_0',
      before: side(10, [...unit1.before.refnos, ...unit2.before.refnos]),
      after: side(20, [...unit1.after.refnos, ...unit2.after.refnos]),
      refnos: ['1_2', '1_3', '1_4', '2_2'],
      rows: [...unit1.rows, ...unit2.rows],
      units: [unit1, unit2],
    }));
    h.controller.focus('1_1');
    expect(h.selection.setSelectedRefno).toHaveBeenLastCalledWith('1_1');
    expect(h.controller.state.value?.activeSide).toBe('after');
    h.controller.focus('2_1');
    expect(h.selection.setSelectedDeletedRefno).toHaveBeenLastCalledWith('2_1');
    expect(h.selection.setSelectedRefno).toHaveBeenCalledTimes(1);
    expect(h.controller.state.value?.activeSide).toBe('before');
  });

  it('focus 单元根：它自己没有几何对象时退一步飞到那个单元在 A / B 层的整体包围盒；多单元只并它自己那一组；容器 / 关掉对比后不动相机', async () => {
    const h = current = harness();
    await h.controller.open(detailOf());
    const [a, b] = h.created as [FakeLayer, FakeLayer];
    a.objects.get('unit-compare:a:1_4:0')!.box = new Box3(new Vector3(-5, -5, -5), new Vector3(-3, -3, -3));
    // 单元根 1_1 在 A / B / 主图层里都没有自己的对象 → 并起成员：A 的 1_2 / 1_3 / 1_4 + B 的 1_2 / 1_3
    h.controller.focus('1/1');
    expect(h.viewer.flyTo).toHaveBeenCalledTimes(1);
    expect(h.selection.setSelectedRefno).toHaveBeenLastCalledWith('1_1');
    const unitBox = (h.viewer.fitClipPlanesToBox.mock.calls.at(-1) as [Box3])[0];
    expect(unitBox.min.toArray()).toEqual([-5, -5, -5]);
    expect(unitBox.max.toArray()).toEqual([2, 2, 2]);
    // 整单元被删（B 侧 tombstone）时单元根那一行已按「已删除」登记过：照旧不覆盖选中，但相机飞过去
    h.selection.deleted = true;
    h.selection.refno = '1_1';
    h.controller.focus('1_1');
    expect(h.viewer.flyTo).toHaveBeenCalledTimes(2);
    expect(h.selection.setSelectedRefno).toHaveBeenCalledTimes(1);
    h.selection.deleted = false;
    h.selection.refno = null;

    // 多单元一次装载：容器 0_0 下 1_1 与 2_1 两组；定位 2_1 只并它那一组的成员，容器自己既不是单元根也没几何 → 不动
    const unit1 = { unitRefno: '1_1', unitNoun: 'BRAN', before: side(10, ['1_2', '1_3', '1_4']), after: side(20, ['1_2', '1_3']), rows: ROWS };
    const unit2 = { unitRefno: '2_1', unitNoun: 'EQUI', before: side(10, ['2_2']), after: side(20, ['2_2', '2_3']), rows: [{ refno: '2_3', noun: 'SUBE', status: 'added' as const }] };
    await h.controller.open(detailOf({
      unitRefno: '0_0',
      before: side(10, [...unit1.before.refnos, ...unit2.before.refnos]),
      after: side(20, [...unit1.after.refnos, ...unit2.after.refnos]),
      refnos: ['1_2', '1_3', '1_4', '2_2', '2_3'],
      rows: [...unit1.rows, ...unit2.rows],
      units: [unit1, unit2],
    }));
    const [, , a2, b2] = h.created as [FakeLayer, FakeLayer, FakeLayer, FakeLayer];
    b2.objects.get('unit-compare:b:2_3:0')!.box = new Box3(new Vector3(10, 10, 10), new Vector3(12, 12, 12));
    a2.objects.get('unit-compare:a:1_4:0')!.box = new Box3(new Vector3(-5, -5, -5), new Vector3(-3, -3, -3));
    h.controller.focus('2_1');
    expect(h.viewer.flyTo).toHaveBeenCalledTimes(3);
    const unit2Box = (h.viewer.fitClipPlanesToBox.mock.calls.at(-1) as [Box3])[0];
    expect(unit2Box.min.toArray()).toEqual([0, 0, 0]);
    expect(unit2Box.max.toArray()).toEqual([12, 12, 12]);
    h.controller.focus('1_1');
    const unit1Box = (h.viewer.fitClipPlanesToBox.mock.calls.at(-1) as [Box3])[0];
    expect(unit1Box.min.toArray()).toEqual([-5, -5, -5]);
    expect(unit1Box.max.toArray()).toEqual([2, 2, 2]);
    h.controller.focus('0_0');
    expect(h.viewer.flyTo).toHaveBeenCalledTimes(4);

    h.controller.clear();
    h.controller.focus('1_1');
    expect(h.viewer.flyTo).toHaveBeenCalledTimes(4);
  });

  it('pickObject 按那一侧的隔离图层 CPU 拾取最近命中（拾非当前侧时临时开那一侧、测完复位）；selectObject 带 attributesAt 就钉到那一版', async () => {
    const attributesAt = vi.fn(async () => ({ refno: '1_2', exists: true, attributes: [] }));
    const h = current = harness();
    await h.controller.open(detailOf({ attributesAt: attributesAt as unknown as ModelUnitVersionCompareOpenDetail['attributesAt'] }));
    const [a, b] = h.created as [FakeLayer, FakeLayer];
    b.hits.set('unit-compare:b:1_2:0', 5);
    b.hits.set('unit-compare:b:1_3:0', 3);
    a.hits.set('unit-compare:a:1_4:0', 7);
    const ray = new Raycaster(new Vector3(0.5, 0.5, -10), new Vector3(0, 0, 1));

    const pickB = h.controller.pickObject(ray, 'after');
    expect(pickB).toEqual({ objectId: 'unit-compare:b:1_3:0', refno: '1_3', side: 'after', distance: 3 });
    // 当前显 B：拾 A 要临时开 A 层，测完 A 层仍关着
    const pickA = h.controller.pickObject(ray, 'before');
    expect(pickA?.refno).toBe('1_4');
    expect(a.getVisibleObjectIds()).toEqual([]);
    expect(b.getVisibleObjectIds()).toHaveLength(2);

    h.controller.selectObject(pickA!);
    expect(h.selection.setSelectedRefnoAtVersion).toHaveBeenCalledWith('1_4', expect.objectContaining({ sesno: 10, label: 'A' }));
    h.controller.selectObject(pickB!);
    expect(h.selection.setSelectedRefnoAtVersion).toHaveBeenLastCalledWith('1_3', expect.objectContaining({ sesno: 20, label: 'B' }));
    expect(h.selection.setSelectedRefno).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // 拖动浏览（tasks.md 14.8）
  // -------------------------------------------------------------------------

  function browseFrame(sesno: number, geometryKey: string | null, refnos = ['1_2', '1_3']): BrowseFrameDetail {
    return {
      dbnum: 8000,
      sesno,
      sessionTime: `2026-09-${String(sesno).padStart(2, '0')}T00:00:00+00:00`,
      units: [{ unitRefno: '1_1', geometryKey, entries: new Map(refnos.map((refno) => [refno, []])) }],
    };
  }

  function historyHarness() {
    const h = current = harness();
    h.selection.setSelectedRefnoAtVersion.mockImplementation((refno, pin) => {
      Object.assign(h.selection, { refno, pin: true, label: pin.label });
    });
    h.selection.setSelectedRefno.mockImplementation((refno) => {
      Object.assign(h.selection, { refno, pin: false, label: undefined });
    });
    h.selection.clearSelection.mockImplementation(() => {
      Object.assign(h.selection, { refno: null, pin: false, label: undefined });
    });
    const pin = () => h.selection.setSelectedRefnoAtVersion.mock.calls.at(-1)?.[1];
    const tree = (refno: string) => {
      const selected = vi.fn();
      h.controller.handleEvent(new CustomEvent('select', { detail: { action: 'select-history', refno, selected } }));
      return selected.mock.calls.length;
    };
    return { ...h, pin, tree };
  }

  it('树选中、列表定位与分屏拾取保持同一版本，只对环境构件查询当前会话', async () => {
    const h = historyHarness();
    const attributesAt = vi.fn(async (side: string) => ({ sesno: side === 'before' ? 10 : 20, exists: true, noun: 'ELBO', attributes: [] }));
    await h.controller.open(detailOf({ attributesAt }));
    expect(h.tree('1/2')).toBe(1);
    expect(h.pin()).toMatchObject({ label: 'B', sesno: 20, unitRefno: '1_1', dbnum: 8000 });
    h.controller.setSide('before');
    expect(h.pin()).toMatchObject({ label: 'A', sesno: 10 });
    h.controller.setViewMode('split');
    h.controller.selectObject({ refno: '1_2', side: 'after', objectId: 'unit-compare:b:1_2:0', distance: 1 });
    h.controller.focus('1_2');
    expect(h.pin()).toMatchObject({ label: 'B', sesno: 20 });
    const signal = new AbortController().signal;
    await h.pin().load(signal);
    expect(attributesAt).toHaveBeenCalledWith('after', '1_2', signal);
    h.controller.setViewMode('single');
    expect(h.pin()).toMatchObject({ label: 'A', sesno: 10 });
    h.controller.setSide('after');
    h.controller.focus('1_4');
    expect(h.controller.state.value?.activeSide).toBe('before');
    expect(h.pin()).toMatchObject({ label: 'A', sesno: 10 });
    expect(h.selection.setSelectedDeletedRefno).not.toHaveBeenCalled();
    expect(h.tree('9_9')).toBe(0);
    h.controller.focus('9_9');
    expect(h.selection.pin).toBe(false);
    expect(h.selection.refno).toBe('9_9');
    h.controller.setSide('after');
    expect(h.selection.pin).toBe(false);
  });

  it('窄画布从回放进入对比后，左右两格都能看到设备的完整包围盒', async () => {
    const h = current = harness();
    const { camera, renderer } = h.viewer;
    renderer.getSize = target => target.set(477, 969);
    camera.fov = 30;
    camera.aspect = 477 / 969;
    camera.up.set(0, 0, 1);
    camera.zoom = 1.25;
    await h.controller.open(detailOf());
    const box = new Box3(new Vector3(497500, 499000, 0), new Vector3(502500, 501000, 2800));
    fitComparisonOverview(h.viewer, box);
    const [eye, center, options] = h.viewer.flyTo.mock.calls.at(-1)!;
    expect(options).toEqual({ duration: 0 });
    camera.position.copy(eye);
    camera.lookAt(center);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    const bounds: number[] = [];
    vi.spyOn(renderer, 'render').mockImplementation(() => {
      for (const x of [box.min.x, box.max.x]) {
        for (const y of [box.min.y, box.max.y]) {
          for (const z of [box.min.z, box.max.z]) {
            const p = new Vector3(x, y, z).project(camera);
            bounds.push(Math.max(Math.abs(p.x), Math.abs(p.y)));
          }
        }
      }
    });
    h.controller.setViewMode('split');
    expect(h.controller.renderSplitScene(h.viewer, null)).toBe(true);
    expect(bounds).toHaveLength(16);
    expect(Math.max(...bounds)).toBeLessThan(0.95);
  });

  it.each([400, 401, 1200])('分屏在 %i 像素宽画布保留横向取景，左右拾取和绘制重合', async (width) => {
    const h = current = harness();
    const { camera, renderer } = h.viewer;
    const height = 860;
    renderer.getSize = target => target.set(width, height);
    await h.controller.open(detailOf());
    h.controller.setViewMode('split');
    camera.position.set(0, 0, 10);
    camera.lookAt(0, 0, 0);
    camera.aspect = width / height;
    camera.zoom = 1.25;
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    const original = camera.projectionMatrix.clone();
    const point = new Vector3(0.75, 0.5, 0).unproject(camera);
    const canvas = document.createElement('canvas');
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, width / 2, height / 2);
    const views: Vector3[] = [];
    vi.spyOn(renderer, 'render').mockImplementation(() => {
      views.push(point.clone().project(camera));
    });
    expect(h.controller.renderSplitScene(h.viewer, null)).toBe(true);
    expect(views).toHaveLength(2);
    expect(camera.projectionMatrix.equals(original)).toBe(true);
    for (const [i, ndc] of views.entries()) {
      expect(ndc.x).toBeCloseTo(0.75, 6);
      const divider = Math.floor(width / 2);
      const passWidth = i === 0 ? divider : width - divider;
      const x = (i === 0 ? 0 : divider) + (ndc.x + 1) * passWidth / 2;
      const y = (1 - ndc.y) * height / 2;
      const pick = h.controller.splitRay(new Vector2(x / 2, y / 2), canvas, h.viewer);
      expect(pick?.side).toBe(i === 0 ? 'before' : 'after');
      expect(pick!.raycaster.ray.distanceToPoint(point)).toBeLessThan(1e-6);
      expect(camera.projectionMatrix.equals(original)).toBe(true);
      expect(camera.zoom).toBe(1.25);
    }
    h.controller.setViewMode('single');
    const single = h.controller.splitRay(new Vector2(width * 0.875 / 2, height * 0.25 / 2), canvas, h.viewer);
    expect(single!.raycaster.ray.distanceToPoint(point)).toBeLessThan(1e-6);
  });

  it('分屏渲染出错时恢复原投影、缩放和单屏模式', async () => {
    const h = current = harness();
    await h.controller.open(detailOf());
    h.controller.setViewMode('split');
    const { camera, renderer } = h.viewer;
    camera.zoom = 1.75;
    camera.updateProjectionMatrix();
    const before = camera.projectionMatrix.clone();
    vi.spyOn(renderer, 'render').mockImplementationOnce(() => { throw new Error('render interrupted'); });
    expect(h.controller.renderSplitScene(h.viewer, null)).toBe(false);
    expect(h.controller.isSplitReady()).toBe(false);
    expect(camera.zoom).toBe(1.75);
    expect(camera.projectionMatrix.equals(before)).toBe(true);
  });

  it.each(['single', 'split'] as const)('%s 窄视口定位后，整个包围盒都在可见范围内', async (mode) => {
    const h = current = harness();
    const { camera, renderer } = h.viewer;
    camera.fov = 30;
    camera.zoom = 1.25;
    camera.up.set(0, 0, 1);
    renderer.getSize = (target) => target.set(401, 860);
    await h.controller.open(detailOf());
    h.controller.setViewMode(mode);
    const box = h.created[0]!.objects.get('unit-compare:a:1_4:0')!.box;
    box.set(new Vector3(-1000, -600, -400), new Vector3(1000, 600, 400));
    h.controller.focus('1_4');
    const [eye, center] = h.viewer.flyTo.mock.calls[0] as [Vector3, Vector3];
    camera.position.copy(eye);
    camera.aspect = (mode === 'single' ? 401 : 200) / 860;
    camera.lookAt(center);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    for (const x of [box.min.x, box.max.x]) {
      for (const y of [box.min.y, box.max.y]) {
        for (const z of [box.min.z, box.max.z]) {
          const ndc = new Vector3(x, y, z).project(camera);
          expect(Math.max(Math.abs(ndc.x), Math.abs(ndc.y))).toBeLessThan(0.95);
          expect(Math.abs(ndc.z)).toBeLessThan(1);
        }
      }
    }
  });

  it('删除行定位优先恢复 A 侧的网格包围盒，不能飞到环境中同编号的对象', async () => {
    const h = historyHarness();
    const attributesAt = vi.fn();
    await h.controller.open(detailOf({ attributesAt }));
    const before = h.created[0]!;
    before.objects.get('unit-compare:a:1_4:0')!.box.makeEmpty();
    Object.assign(before, {
      getObjectLocalBoxAndWorldMatrixInto: (id: string, local: Box3, world: Matrix4) => {
        if (id !== 'unit-compare:a:1_4:0') return false;
        local.set(new Vector3(-1, -2, -3), new Vector3(1, 2, 3));
        world.makeTranslation(12, 20, 30);
        return true;
      },
    });
    h.controller.focus('1_4');
    expect(h.viewer.flyTo).toHaveBeenCalledWith(expect.anything(), new Vector3(12, 20, 30), expect.anything());
    expect(h.controller.state.value?.activeSide).toBe('before');
    expect(h.pin()).toMatchObject({ label: 'A', sesno: 10 });
    expect(h.selection.setSelectedRefno).not.toHaveBeenCalled();
  });

  it('构件从单元一改挂到单元二，单元一的定位不包含 B 侧已改挂的位置', async () => {
    const h = historyHarness();
    const detail = detailOf({ attributesAt: vi.fn(), unitRefno: '0_0', units: [
      { unitRefno: '1_1', unitNoun: 'BRAN', before: side(10, ['1_2']), after: side(20, [], 'tombstone'), rows: [] },
      { unitRefno: '2_1', unitNoun: 'BRAN', before: side(10, []), after: side(20, ['1_2']), rows: [] },
    ] });
    await h.controller.open(detail);
    h.created[1]!.objects.get('unit-compare:b:1_2:0')!.box.translate(new Vector3(100, 0, 0));
    h.controller.focus('1_1');
    expect(h.viewer.flyTo).toHaveBeenCalledWith(expect.anything(), new Vector3(1, 1, 1), expect.anything());
    expect(h.controller.state.value?.activeSide).toBe('before');
    h.controller.setViewMode('split');
    const locate = (unitRefno: string, side: string) => h.controller.handleEvent(new CustomEvent('focus', {
      detail: { action: 'focus', refno: '1_2', unitRefno, side },
    }));
    locate('2_1', 'after');
    expect(h.viewer.flyTo).toHaveBeenLastCalledWith(expect.anything(), new Vector3(101, 1, 1), expect.anything());
    expect(h.pin()).toMatchObject({ label: 'B', unitRefno: '2_1' });
    locate('1_1', 'before');
    expect(h.pin()).toMatchObject({ label: 'A', unitRefno: '1_1' });
    locate('3_1', 'before');
    expect(h.viewer.flyTo).toHaveBeenCalledTimes(3);
    expect(h.toasts.at(-1)).toContain('3_1');
  });

  it('历史包围盒无效时保留相机及选中，告知用户，不能用同名当前构件替代', async () => {
    const h = historyHarness();
    await h.controller.open(detailOf({ attributesAt: vi.fn() }));
    const box = h.created[0]!.objects.get('unit-compare:a:1_4:0')!.box;
    for (const invalid of [new Box3(), new Box3(new Vector3(), new Vector3()), new Box3(new Vector3(NaN, 0, 0), new Vector3(1, 1, 1))]) {
      box.copy(invalid);
      h.controller.focus('1_4');
      expect(h.viewer.flyTo).not.toHaveBeenCalled();
      expect(h.viewer.fitClipPlanesToBox).not.toHaveBeenCalled();
      expect(h.selection.setSelectedRefno).not.toHaveBeenCalled();
      expect(h.selection.setSelectedRefnoAtVersion).not.toHaveBeenCalled();
      expect(h.controller.state.value?.activeSide).toBe('after');
      expect(h.toasts.at(-1)).toContain('1_4');
    }
  });

  it('只看差异时定位未变构件会显示该构件，定位差异构件则保留筛选', async () => {
    const h = historyHarness();
    await h.controller.open(detailOf({ attributesAt: vi.fn() }));
    h.controller.setDiffOnly(true);
    h.controller.focus('1_4');
    expect(h.controller.state.value?.diffOnly).toBe(true);
    h.controller.focus('1_3');
    expect(h.controller.state.value?.diffOnly).toBe(false);
    expect(h.created[0]!.isObjectVisible('unit-compare:a:1_3:0')).toBe(true);
    expect(h.pin()).toMatchObject({ label: 'A', sesno: 10 });
  });

  it('改挂构件按实际单元归属取属性，换钉后同一构件更新为新的会话', async () => {
    const h = historyHarness();
    const attributesAt = vi.fn(async () => ({ sesno: 12, exists: true, noun: 'VALV', attributes: [] }));
    const detail = detailOf({ attributesAt, unitRefno: '0_0', units: [
      { unitRefno: '1_1', unitNoun: 'BRAN', before: side(10, ['1_2']), after: side(20, []), rows: [] },
      { unitRefno: '2_1', unitNoun: 'BRAN', before: side(10, []), after: side(20, ['1_2']), rows: [] },
    ] });
    await h.controller.open(detail);
    h.controller.focus('1_2');
    expect(h.pin()).toMatchObject({ unitRefno: '2_1', label: 'B' });
    h.controller.setSide('before');
    expect(h.pin()).toMatchObject({ unitRefno: '1_1', label: 'A' });
    const next = detailOf({ attributesAt, before: side(12, ['1_2']) });
    await h.controller.replaceSide('before', next.before, next);
    expect(h.pin()).toMatchObject({ unitRefno: '1_1', label: 'A', sesno: 12 });
    await h.pin().load();
    expect(attributesAt).toHaveBeenCalledWith('before', '1_2', undefined);
  });

  it('单版浏览按已装入的帧拾取，等待时保持上一版，同几何换会话也要更新属性，缺失与退出能清理', async () => {
    const h = historyHarness();
    const frame = (sesno: number) => ({ ...browseFrame(sesno, 'same'),
      attributesAt: vi.fn(async () => ({ sesno, exists: true, noun: 'VALV', attributes: [] })),
    });
    const a = frame(10);
    const b = frame(12);
    h.controller.browseEnter({ dbnum: 8000, unitRefnos: ['1_1'], focusRefno: '1_2' });
    await h.controller.browseShow(a);
    expect(h.pin()).toMatchObject({ label: '浏览', sesno: 10, unitRefno: '1_1', dbnum: 8000 });
    const layer = h.created[0]!;
    layer.hits.set('unit-browse:1_1:1_2:0', 4);
    const ray = new Raycaster(new Vector3(0.5, 0.5, -10), new Vector3(0, 0, 1));
    h.controller.browsePending(12);
    const picked = h.controller.pickObject(ray, 'browse');
    expect(picked).toMatchObject({ side: 'browse', refno: '1_2', distance: 4 });
    h.controller.selectObject(picked!);
    await h.pin().load();
    expect(a.attributesAt).toHaveBeenCalledOnce();
    expect(h.pin().sesno).toBe(10);
    await h.controller.browseShow(b);
    expect(h.host.loadInstances).toHaveBeenCalledOnce();
    expect(h.pin().sesno).toBe(12);
    await h.pin().load();
    expect(b.attributesAt).toHaveBeenCalledOnce();
    h.controller.browseMissing(15, 'deleted');
    expect(h.pin().sesno).toBe(15);
    expect(await h.pin().load()).toMatchObject({ success: false, error_message: expect.stringContaining('15') });
    expect(h.controller.pickObject(ray, 'browse')).toBeNull();
    await h.controller.browseShow(a);
    expect(h.pin().sesno).toBe(10);
    h.controller.browseExit();
    expect(h.selection.pin).toBe(false);
    expect(h.tree('1_2')).toBe(0);
  });

  it('历史图层装载失败不把当前模型当作历史显示，重试可以恢复选中', async () => {
    const h = historyHarness();
    h.controller.browseEnter({ dbnum: 8000, unitRefnos: ['1_1'], focusRefno: '1_2' });
    const frame = { ...browseFrame(12, 'retry'), attributesAt: vi.fn() };
    vi.mocked(h.host.loadInstances).mockRejectedValueOnce(new Error('几何加载失败'));
    await expect(h.controller.browseShow(frame)).rejects.toThrow('几何加载失败');
    expect(h.primary.isObjectVisible('o:1_2:0')).toBe(false);
    expect(h.selection.pin).toBe(false);
    await h.controller.browseShow(frame);
    expect(h.pin()).toMatchObject({ sesno: 12, label: '浏览' });
    expect(h.host.loadInstances).toHaveBeenCalledTimes(2);
    await h.controller.browseShow({ ...frame, sesno: 15, units: [] });
    expect(h.selection.pin).toBe(false);
    expect(h.primary.isObjectVisible('o:1_2:0')).toBe(true);
  });

  it('换帧失败撤下旧模型与属性，等待下一次加载时不把失败会话当成已显示', async () => {
    const h = historyHarness();
    h.controller.browseEnter({ dbnum: 8000, unitRefnos: ['1_1'], focusRefno: '1_2' });
    await h.controller.browseShow({ ...browseFrame(10, 'old'), attributesAt: vi.fn() });
    expect(h.pin().sesno).toBe(10);
    vi.mocked(h.host.loadInstances).mockRejectedValueOnce(new Error('换帧失败'));
    const frame = { ...browseFrame(12, 'next'), attributesAt: vi.fn() };
    await expect(h.controller.browseShow(frame)).rejects.toThrow('换帧失败');
    expect(h.selection.pin).toBe(false);
    expect(h.controller.browse.value.sesno).toBeNull();
    expect(h.created[0]!.getVisibleObjectIds()).toEqual([]);
    h.controller.browsePending(12);
    expect(h.controller.browse.value.badge).not.toContain('仍显示');
    await h.controller.browseShow(frame);
    expect(h.pin().sesno).toBe(12);
  });

  it('子树部分单元取数或装载失败时只显示成功的历史对象，不露出失败单元的当前模型', async () => {
    const h = historyHarness();
    h.controller.browseEnter({ dbnum: 8000, unitRefnos: [] });
    const frame = browseFrame(10, 'a');
    const other = { unitRefno: '2_1', geometryKey: 'b', entries: new Map([['2_2', []]]) };
    const partial = { ...frame, units: [other], unavailableUnitRefnos: ['1_1'], attributesAt: vi.fn() };
    await h.controller.browseShow(partial);
    expect(h.primary.isObjectVisible('o:1_2:0')).toBe(false);
    expect(h.tree('1_2')).toBe(0);
    expect(h.tree('2_2')).toBe(1);
    vi.mocked(h.host.loadInstances).mockRejectedValueOnce(new Error('几何损坏'));
    const next = { ...frame, sesno: 12, units: [other, ...frame.units], attributesAt: vi.fn() };
    await expect(h.controller.browseShow(next)).resolves.toEqual({ failures: ['几何损坏'] });
    expect(h.pin()).toMatchObject({ sesno: 12, unitRefno: '2_1' });
    expect(h.primary.isObjectVisible('o:1_2:0')).toBe(false);
    expect(h.controller.browse.value.installed).toEqual([{ unitRefno: '2_1', geometryKey: 'b' }]);
    await h.controller.browseShow(next);
    expect(h.controller.browse.value.installed).toHaveLength(2);
    h.controller.browseExit();
    expect(h.primary.isObjectVisible('o:1_2:0')).toBe(true);
  });

  it('浏览中点选环境构件后，游标变化不覆盖环境选中', async () => {
    const h = historyHarness();
    h.controller.browseEnter({ dbnum: 8000, unitRefnos: ['1_1'] });
    const attributesAt = vi.fn();
    await h.controller.browseShow({ ...browseFrame(10, 'same'), attributesAt });
    expect(h.tree('1_2')).toBe(1);
    expect(h.tree('9_9')).toBe(0);
    h.selection.setSelectedRefno('9_9');
    await h.controller.browseShow({ ...browseFrame(12, 'same'), attributesAt });
    h.controller.browseExit();
    expect(h.selection.refno).toBe('9_9');
    expect(h.selection.setSelectedRefnoAtVersion).toHaveBeenCalledOnce();
  });

  it('browseEnter：只隐藏环境中该单元的对象、装一层隔离图层；首帧 fit 一次，之后不动相机（R3.1、3.9）', async () => {
    const h = current = harness();
    const cameraBefore = h.viewer.camera.position.clone();

    h.controller.browseEnter({ dbnum: 8000, unitRefnos: ['1/1'] });

    // 只藏 1_1 那三个构件，环境里的 9_9 不动
    expect(h.primary.isObjectVisible('o:1_2:0')).toBe(false);
    expect(h.primary.isObjectVisible('o:1_3:0')).toBe(false);
    expect(h.primary.isObjectVisible('o:1_4:0')).toBe(false);
    expect(h.primary.isObjectVisible('o:9_9:0')).toBe(true);
    expect(h.controller.browse.value.active).toBe(true);
    expect(h.controller.browse.value.unitRefnos).toEqual(['1_1']);

    await h.controller.browseShow(browseFrame(10, 'g:aaa'));
    expect(h.host.fitToBox).toHaveBeenCalledTimes(1);
    const fitted = h.viewer.camera.position.clone();
    expect(fitted.equals(cameraBefore)).toBe(true); // 假 fitToBox 不动相机，这里只确认它被调过

    await h.controller.browseShow(browseFrame(12, 'g:bbb'));
    // 第二次不 fit：相机由用户自己控
    expect(h.host.fitToBox).toHaveBeenCalledTimes(1);
    expect(h.controller.browse.value.sesno).toBe(12);
  });

  it('渐进预览取消时释放临时图层，完整提交不重复装载', async () => {
    const h = current = harness();
    const frame = browseFrame(10, 'g:preview');
    h.controller.browseEnter({ dbnum: frame.dbnum, unitRefnos: [] });
    const abort = new AbortController();
    expect(await h.controller.browsePreview!(frame, abort.signal)).toBe(true);
    expect(h.controller.browse.value.sesno).toBeNull();
    const discarded = h.created.at(-1)!;
    abort.abort();
    expect(h.forgotten).toContain(discarded);
    expect(h.controller.browse.value.sesno).toBeNull();
    const final = new AbortController();
    expect(await h.controller.browsePreview!(frame, final.signal)).toBe(true);
    const installed = h.created.at(-1)!;
    await h.controller.browseShow(frame, { replaySignal: final.signal });
    expect(h.controller.browse.value.sesno).toBe(10);
    expect(h.host.loadInstances).toHaveBeenCalledTimes(2);
    final.abort();
    expect(h.forgotten).not.toContain(installed);
    h.controller.browseExit();
    expect(h.forgotten).toContain(installed);
  });

  it('browseShow：geometryKey 相同不重装几何，只改角标（R3.8）', async () => {
    const h = current = harness();
    h.controller.browseEnter({ dbnum: 8000, unitRefnos: ['1_1'] });
    const loadCalls = () => (h.host.loadInstances as ReturnType<typeof vi.fn>).mock.calls.filter((call) => {
      const options = call[3] as { objectIdPrefix?: string };
      return !!options?.objectIdPrefix?.startsWith('unit-browse:');
    }).length;

    await h.controller.browseShow(browseFrame(10, 'g:same'));
    expect(loadCalls()).toBe(1);

    // 只改了属性的一版：摘要相同 → 一个对象都不重装
    await h.controller.browseShow(browseFrame(12, 'g:same'));
    expect(loadCalls()).toBe(1);
    expect(h.controller.browse.value.sesno).toBe(12);
    expect(h.controller.browse.value.installed).toEqual([{ unitRefno: '1_1', geometryKey: 'g:same' }]);

    // 摘要变了 → 重装一次
    await h.controller.browseShow(browseFrame(15, 'g:other'));
    expect(loadCalls()).toBe(2);
  });

  it('browseMissing：清图层但环境同单元保持隐藏（R3.11）', async () => {
    const h = current = harness();
    h.controller.browseEnter({ dbnum: 8000, unitRefnos: ['1_1'] });
    await h.controller.browseShow(browseFrame(10, 'g:aaa'));

    h.controller.browseMissing(12, 'deleted');

    const layer = h.created[0]!;
    expect(layer.getVisibleObjectIds()).toEqual([]);
    expect(h.controller.browse.value.missingReason).toBe('deleted');
    expect(h.controller.browse.value.sesno).toBe(12);
    // 环境里那些单元不因为「这一版没有」而露出来
    expect(h.primary.isObjectVisible('o:1_2:0')).toBe(false);
  });

  it('切帧撤掉已删除对象，回到最新时撤掉历史层内容并恢复环境原始显隐', async () => {
    const h = current = harness();
    h.controller.browseEnter({ dbnum: 8000, unitRefnos: ['1_1'] });
    await h.controller.browseShow(browseFrame(10, 'g1', ['1_2']));
    await h.controller.browseShow(browseFrame(11, 'g2', ['1_4']));
    expect(h.created[0]!.getVisibleObjectIds()).toEqual(['unit-browse:1_1:1_4:0']);
    await h.controller.browseShow({ ...browseFrame(20, null), units: [] });
    expect(h.created[0]!.getVisibleObjectIds()).toEqual([]);
    expect(h.primary.getVisibleObjectIds()).toEqual(['o:1_2:0', 'o:1_4:0', 'o:9_9:0']);
    expect(h.controller.browse.value.installed).toEqual([]);
    await h.controller.browseShow(browseFrame(10, 'g1', ['1_2']));
    expect(h.primary.isObjectVisible('o:1_4:0')).toBe(false);
    expect(h.created[0]!.getVisibleObjectIds()).toEqual(['unit-browse:1_1:1_2:0']);
  });

  it('browseExit：卸图层、恢复环境显隐与相机、清角标（R3.14）', async () => {
    const h = current = harness();
    const cameraBefore = h.viewer.camera.position.clone();
    const targetBefore = h.viewer.controls.target.clone();
    h.controller.browseEnter({ dbnum: 8000, unitRefnos: ['1_1'] });
    await h.controller.browseShow(browseFrame(10, 'g:aaa'));
    h.controller.browseBadge('浏览 · sesno 10');
    // 模拟视口被用户拖过：退出要还回进入时的相机
    h.viewer.camera.position.set(99, 99, 99);
    h.viewer.controls.target.set(50, 50, 50);

    h.controller.browseExit();

    expect(h.forgotten).toHaveLength(1);
    expect((h.created[0] as FakeLayer).disposed).toBe(true);
    // 1_2 / 1_4 进入前是显示的，1_3 进入前就是隐藏的：各还各的
    expect(h.primary.isObjectVisible('o:1_2:0')).toBe(true);
    expect(h.primary.isObjectVisible('o:1_3:0')).toBe(false);
    expect(h.primary.isObjectVisible('o:1_4:0')).toBe(true);
    expect(h.viewer.camera.position.equals(cameraBefore)).toBe(true);
    expect(h.viewer.controls.target.equals(targetBefore)).toBe(true);
    expect(h.controller.browse.value).toMatchObject({ active: false, sesno: null, badge: '' });
  });

  it('browseShow 带 focusRefno：只让该构件可见（R9.5）', async () => {
    const h = current = harness();
    h.controller.browseEnter({ dbnum: 8000, unitRefnos: ['1_1'], focusRefno: '1_2' });
    await h.controller.browseShow(browseFrame(10, 'g:aaa'));

    const layer = h.created[0]!;
    expect(layer.isObjectVisible('unit-browse:1_1:1_2:0')).toBe(true);
    expect(layer.isObjectVisible('unit-browse:1_1:1_3:0')).toBe(false);
  });

  it('replaceSide：只重装那一侧，另一侧的对象不重建（R5.8）', async () => {
    const h = current = harness();
    await h.controller.open(detailOf());
    const [a, b] = h.created as [FakeLayer, FakeLayer];
    const bObjectsBefore = b.getAllObjectIds().slice();
    const loadCallsBefore = (h.host.loadInstances as ReturnType<typeof vi.fn>).mock.calls.length;

    const next = detailOf({ before: side(12, ['1_2']), rows: [
      { refno: '1_2', noun: 'FTUB', status: 'unchanged' },
      { refno: '1_3', noun: 'FTUB', status: 'added' },
    ] });
    h.controller.setDiffOnly(true);
    await h.controller.replaceSide('before', next.before, next);

    const browseCalls = (h.host.loadInstances as ReturnType<typeof vi.fn>).mock.calls.slice(loadCallsBefore);
    expect(browseCalls).toHaveLength(1);
    expect((browseCalls[0]![3] as { objectIdPrefix?: string }).objectIdPrefix).toBe('unit-compare:a');
    // B 侧一个对象都没动
    expect(b.getAllObjectIds()).toEqual(bObjectsBefore);
    // A 侧换了新的一版：1_2 装进去了
    expect(a.disposed).toBe(true);
    expect(h.created[2]!.getAllObjectIds()).toEqual(['unit-compare:a:1_2:0']);
    expect(b.getVisibleObjectIds()).toEqual(['unit-compare:b:1_3:0']);
    expect(h.controller.state.value!.detail.before.sesno).toBe(12);
    expect(h.controller.statusCounts.value).toEqual({ added: 1, deleted: 0, modified: 0, unchanged: 1 });
  });

  it('新钉仍在等待历史数据时，已经过期的单侧装载不能进场', async () => {
    const h = current = harness();
    expect(await h.controller.open(detailOf())).toBe(true);
    let latest = true;
    const pending = h.controller.replaceSide('before', side(12, ['1_2']), undefined, () => latest);
    latest = false;
    await pending;
    expect(h.controller.state.value!.detail.before.sesno).toBe(10);
    expect(h.created[0]!.disposed).toBe(false);
    expect(h.created[2]!.disposed).toBe(true);
  });

  it('换钉失败或被下一次替换取消，未完成的图层不会覆盖就绪结果', async () => {
    const h = current = harness();
    await h.controller.open(detailOf());
    const original = h.host.loadInstances;
    h.host.loadInstances = async () => ({ loadedObjects: 1, missingRefnos: ['1_4'] });
    await expect(h.controller.replaceSide('before', side(12, ['1_4']))).rejects.toThrow('1_4');
    expect(h.controller.state.value!.detail.before.sesno).toBe(10);
    expect(h.created[0]!.disposed).toBe(false);
    expect(h.created[2]!.disposed).toBe(true);

    let finish!: () => void;
    h.host.loadInstances = async (...args) => {
      await new Promise<void>((resolve) => { finish = resolve; });
      return original(...args);
    };
    const slow = h.controller.replaceSide('before', side(13, ['1_2']));
    h.host.loadInstances = original;
    await h.controller.replaceSide('before', side(15, ['1_3']));
    finish();
    await slow;
    expect(h.controller.state.value!.detail.before.sesno).toBe(15);
    expect(h.created[3]!.disposed).toBe(true);
    expect(h.created.filter((layer) => !layer.disposed)).toEqual([h.created[1], h.created[4]]);
  });

  it('子树浏览只隐藏当前帧内的单元，空帧单元仍隐藏最新几何', async () => {
    const h = current = harness();
    const resolve = h.host.resolve.objectIdsByUnitRefno;
    h.host.resolve.objectIdsByUnitRefno = (dbnum, root) => root === '9_1' ? ['o:9_9:0'] : resolve(dbnum, root);
    h.controller.browseEnter({ dbnum: 8000, unitRefnos: [] });
    await h.controller.browseShow(browseFrame(10, 'g:old'));
    expect(h.primary.getVisibleObjectIds()).toEqual(['o:9_9:0']);
    await h.controller.browseShow({ ...browseFrame(15, null), units: [{ unitRefno: '9_1', geometryKey: null, entries: new Map() }] });
    expect(h.primary.getVisibleObjectIds()).toEqual(['o:1_2:0', 'o:1_4:0']);
    expect(h.created[0]!.getAllObjectIds()).toEqual([]);
    h.controller.browseExit();
    expect(h.primary.getVisibleObjectIds()).toEqual(['o:1_2:0', 'o:1_4:0', 'o:9_9:0']);
  });

  it('clear 时浏览还开着：先收浏览再放对比图层，避免同一层被 dispose 两次', async () => {
    const h = current = harness();
    h.controller.browseEnter({ dbnum: 8000, unitRefnos: ['1_1'] });
    await h.controller.browseShow(browseFrame(10, 'g:aaa'));

    h.controller.clear();

    expect(h.forgotten).toHaveLength(1);
    expect(h.controller.browse.value.active).toBe(false);
    expect(h.primary.isObjectVisible('o:1_2:0')).toBe(true);
  });
});
