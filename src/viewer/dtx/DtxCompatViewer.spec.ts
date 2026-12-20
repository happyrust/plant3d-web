import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BoxGeometry, Matrix4, PerspectiveCamera, Scene, Vector3 } from 'three';

import { applyLeftViewportInset, computeFlyToPositionFromAabb, DtxCompatScene } from './DtxCompatViewer';

import { DTXLayer } from '@/utils/three/dtx';

const {
  hasDtxDbnoCacheMock,
  resolveDtxObjectIdsByRefnoMock,
  resolveDtxRefnosByUnitRefnoMock,
  resolveDtxTubeObjectIdsByKeysMock,
  markDtxTubeSegmentsHiddenMock,
  clearDtxTubeSegmentOverridesMock,
  findNounByRefnoAcrossAllDbnosMock,
  findOwnerNounByRefnoAcrossAllDbnosMock,
  listLoadedRefnosMatchingAcrossAllDbnosMock,
  tryGetDbnumByRefnoMock,
} = vi.hoisted(() => ({
  hasDtxDbnoCacheMock: vi.fn(),
  resolveDtxObjectIdsByRefnoMock: vi.fn(),
  resolveDtxRefnosByUnitRefnoMock: vi.fn(),
  resolveDtxTubeObjectIdsByKeysMock: vi.fn(),
  markDtxTubeSegmentsHiddenMock: vi.fn(),
  clearDtxTubeSegmentOverridesMock: vi.fn(),
  findNounByRefnoAcrossAllDbnosMock: vi.fn(),
  findOwnerNounByRefnoAcrossAllDbnosMock: vi.fn(),
  listLoadedRefnosMatchingAcrossAllDbnosMock: vi.fn(),
  tryGetDbnumByRefnoMock: vi.fn(),
}));

vi.mock('@/composables/useDbnoInstancesDtxLoader', () => ({
  listDtxTubeObjects: () => [{key:'100_1#100_10-100_11#0',objectId:'o:100_1:0'}],
  hasDtxDbnoCache: hasDtxDbnoCacheMock,
  resolveDtxObjectIdsByRefno: resolveDtxObjectIdsByRefnoMock,
  resolveDtxObjectIdsByUnitRefno: vi.fn(() => []),
  resolveDtxRefnosByUnitRefno: resolveDtxRefnosByUnitRefnoMock,
  resolveDtxTubeObjectIdsByKeys: resolveDtxTubeObjectIdsByKeysMock,
  markDtxTubeSegmentsHidden: markDtxTubeSegmentsHiddenMock,
  clearDtxTubeSegmentOverrides: clearDtxTubeSegmentOverridesMock,
  findNounByRefnoAcrossAllDbnos: findNounByRefnoAcrossAllDbnosMock,
  findOwnerNounByRefnoAcrossAllDbnos: findOwnerNounByRefnoAcrossAllDbnosMock,
  listLoadedRefnosMatchingAcrossAllDbnos: listLoadedRefnosMatchingAcrossAllDbnosMock,
}));

vi.mock('@/composables/useDbMetaInfo', () => ({
  tryGetDbnumByRefno: tryGetDbnumByRefnoMock,
}));

describe('DtxCompatScene', () => {
  beforeEach(() => {
    hasDtxDbnoCacheMock.mockReset();
    hasDtxDbnoCacheMock.mockReturnValue(false);
    resolveDtxObjectIdsByRefnoMock.mockReset();
    resolveDtxObjectIdsByRefnoMock.mockReturnValue([]);
    resolveDtxRefnosByUnitRefnoMock.mockReset();
    resolveDtxRefnosByUnitRefnoMock.mockReturnValue([]);
    resolveDtxTubeObjectIdsByKeysMock.mockReset();
    resolveDtxTubeObjectIdsByKeysMock.mockReturnValue([]);
    markDtxTubeSegmentsHiddenMock.mockReset();
    clearDtxTubeSegmentOverridesMock.mockReset();
    findNounByRefnoAcrossAllDbnosMock.mockReset();
    findNounByRefnoAcrossAllDbnosMock.mockReturnValue(null);
    findOwnerNounByRefnoAcrossAllDbnosMock.mockReset();
    findOwnerNounByRefnoAcrossAllDbnosMock.mockReturnValue(null);
    listLoadedRefnosMatchingAcrossAllDbnosMock.mockReset();
    listLoadedRefnosMatchingAcrossAllDbnosMock.mockReturnValue([]);
    tryGetDbnumByRefnoMock.mockReset();
    tryGetDbnumByRefnoMock.mockReturnValue(100);
  });

  it('测量读取实际显隐，区分单段、整管、尚未装载及直接操作图层', () => {
    const layer = new DTXLayer({maxVertices:128,maxIndices:256,maxObjects:8});
    layer.addGeometry('box', new BoxGeometry(1,1,1));
    layer.addObject('o:100_1:0','box',new Matrix4());
    layer.addObject('o:100_1:1','box',new Matrix4().makeTranslation(3,0,0));
    const scene = new DtxCompatScene({dtxLayer:layer});
    const shown = (ref: string) => scene.isMeasurementRefVisible(ref);
    resolveDtxTubeObjectIdsByKeysMock.mockReturnValue(['o:100_1:0']);
    expect(shown('100/1')).toBe(true);
    expect(shown('100_88')).toBe(true);
    expect(shown('free')).toBe(true);
    scene.setTubeSegmentsVisible(['100_1#100_10-100_11#0'],false);
    expect(shown('o:100_1:0')).toBe(false);
    expect(shown('100_10~100_11')).toBe(false);
    expect(shown('100_1#100_10-100_11#0')).toBe(false);
    expect(shown('100_1')).toBe(true);
    expect(shown('o:100_1:1')).toBe(true);
    layer.setAllVisible(false);
    expect(shown('100/1')).toBe(false);
    expect(shown('ptset:100_1#3')).toBe(false);
    layer.setAllVisible(true);
    expect(shown('100/1')).toBe(true);
    scene.setObjectsVisible(['100_1'],false);
    expect(shown('100/1')).toBe(false);
    layer.setAllVisible(true);
    expect(shown('100/1')).toBe(true);
    scene.setObjectsVisible(['100_88'],false);
    expect(shown('100_88')).toBe(false);
    layer.dispose();
  });

  it('能从已加载 objectId 推导当前可框选的 refno 列表', () => {
    const layer = new DTXLayer({
      maxVertices: 128,
      maxIndices: 256,
      maxObjects: 8,
    });

    layer.addGeometry('box', new BoxGeometry(1, 1, 1));
    layer.addObject('o:100_1:0', 'box', new Matrix4());
    layer.addObject('o:100_1:1', 'box', new Matrix4().makeTranslation(2, 0, 0));
    layer.addObject('o:100_2:0', 'box', new Matrix4().makeTranslation(4, 0, 0));
    layer.addObject('demo:0', 'box', new Matrix4().makeTranslation(6, 0, 0));

    const scene = new DtxCompatScene({ dtxLayer: layer });

    expect(scene.getLoadedRefnos()).toEqual(['100_1', '100_2', 'demo:0']);
  });

  it('对非 refno 风格 objectId 也能作为可框选目标返回并计算 AABB', () => {
    const layer = new DTXLayer({
      maxVertices: 128,
      maxIndices: 256,
      maxObjects: 8,
    });

    layer.addGeometry('box', new BoxGeometry(1, 1, 1));
    layer.addObject('demo:0', 'box', new Matrix4().makeTranslation(6, 0, 0));

    const scene = new DtxCompatScene({ dtxLayer: layer });

    expect(scene.getLoadedRefnos()).toEqual(['demo:0']);
    expect(scene.getAABB(['demo:0'])).toEqual([5.5, -0.5, -0.5, 6.5, 0.5, 0.5]);
  });

  it('在缺少 db_meta 映射时也能从已加载 objectId 回退解析 refno 选中', () => {
    tryGetDbnumByRefnoMock.mockReturnValue(null);

    const layer = new DTXLayer({
      maxVertices: 128,
      maxIndices: 256,
      maxObjects: 8,
    });

    layer.addGeometry('box', new BoxGeometry(1, 1, 1));
    layer.addObject('o:100_1:0', 'box', new Matrix4());
    layer.addObject('o:100_1:1', 'box', new Matrix4().makeTranslation(2, 0, 0));

    const selection = {
      select: vi.fn(),
      deselect: vi.fn(),
      clearSelection: vi.fn(),
    } as any;

    const scene = new DtxCompatScene({ dtxLayer: layer, selection });

    scene.setObjectsSelected(['100_1'], true);

    expect(scene.selectedObjectIds).toEqual(['100_1']);
    expect(selection.select).toHaveBeenCalledWith(['o:100_1:0', 'o:100_1:1'], true);
    expect(scene.getAABB(['100_1'])).toEqual([-0.5, -0.5, -0.5, 2.5, 0.5, 0.5]);
  });

  it('XRayed 只降低非目标对象透明度，不会隐藏它们', () => {
    const layer = new DTXLayer({
      maxVertices: 128,
      maxIndices: 256,
      maxObjects: 8,
    });

    layer.addGeometry('box', new BoxGeometry(1, 1, 1));
    layer.addObject('o:100_1:0', 'box', new Matrix4());
    layer.addObject('o:100_2:0', 'box', new Matrix4().makeTranslation(4, 0, 0));

    const scene = new DtxCompatScene({ dtxLayer: layer });

    scene.setObjectsXRayed(['100_2'], true);

    expect(scene.objects['100_2']?.xrayed).toBe(true);
    expect(scene.objects['100_2']?.visible).toBe(true);
    expect(layer.isObjectVisible('o:100_2:0')).toBe(true);
    expect(layer.getObjectOpacity('o:100_2:0')).toBeLessThan(1);
    expect(layer.getObjectOpacity('o:100_1:0')).toBe(1);
  });

  it('清除 XRayed 不会把原本隐藏的对象重新显示出来', () => {
    const layer = new DTXLayer({
      maxVertices: 128,
      maxIndices: 256,
      maxObjects: 8,
    });

    layer.addGeometry('box', new BoxGeometry(1, 1, 1));
    layer.addObject('o:100_1:0', 'box', new Matrix4());
    layer.addObject('o:100_2:0', 'box', new Matrix4().makeTranslation(4, 0, 0));

    const scene = new DtxCompatScene({ dtxLayer: layer });

    scene.setObjectsVisible(['100_2'], false);
    scene.setObjectsXRayed(['100_2'], true);
    scene.setObjectsXRayed(['100_2'], false);

    expect(scene.objects['100_2']?.visible).toBe(false);
    expect(scene.objects['100_2']?.xrayed).toBe(false);
    expect(layer.isObjectVisible('o:100_2:0')).toBe(false);
    expect(layer.getObjectOpacity('o:100_2:0')).toBe(1);
  });

  it('按需加载对象会回放 XRayed 透明度，而不是直接隐藏', () => {
    const layer = new DTXLayer({
      maxVertices: 128,
      maxIndices: 256,
      maxObjects: 8,
    });

    layer.addGeometry('box', new BoxGeometry(1, 1, 1));
    layer.addObject('o:100_1:0', 'box', new Matrix4());

    const scene = new DtxCompatScene({ dtxLayer: layer });

    scene.setObjectsXRayed(['100_2'], true);
    layer.addObject('o:100_2:0', 'box', new Matrix4().makeTranslation(4, 0, 0));
    scene.applyStateToRefnos(['100_2'], { forceVisible: true });

    expect(scene.objects['100_2']?.visible).toBe(true);
    expect(scene.objects['100_2']?.xrayed).toBe(true);
    expect(layer.isObjectVisible('o:100_2:0')).toBe(true);
    expect(layer.getObjectOpacity('o:100_2:0')).toBeLessThan(1);
  });

  it('逐段眼睛（方案 B T4）：setTubeSegmentsVisible 按直段键只藏那一个直管对象、不进 refno 状态表、覆盖表只记作用到的键；refno 级 setObjectsVisible / 显隐回放一来整条覆盖并清掉该 BRAN 的覆盖', () => {
    const layer = new DTXLayer({ maxVertices: 256, maxIndices: 512, maxObjects: 8 });
    layer.addGeometry('box', new BoxGeometry(1, 1, 1));
    layer.addObject('o:100_1:0', 'box', new Matrix4());
    layer.addObject('o:100_1:1', 'box', new Matrix4().makeTranslation(2, 0, 0));
    layer.addObject('o:100_1:2', 'box', new Matrix4().makeTranslation(4, 0, 0));
    resolveDtxObjectIdsByRefnoMock.mockImplementation((_dbno: number, refno: string) => (refno === '100_1' ? ['o:100_1:0', 'o:100_1:1', 'o:100_1:2'] : []));
    hasDtxDbnoCacheMock.mockReturnValue(true);
    const index = new Map([['100_1#100_5-100_6#0', 'o:100_1:1'], ['100_1#100_6-100_7#0', 'o:100_1:2']]);
    resolveDtxTubeObjectIdsByKeysMock.mockImplementation((keys: string[]) => keys.map((key) => index.get(key)).filter((id): id is string => !!id));

    const scene = new DtxCompatScene({ dtxLayer: layer });
    scene.ensureRefnos(['100_1'], { computeAabb: false });

    // 藏一段：只那一个对象隐、别的两个照旧；refno 状态仍 visible；覆盖表只记作用到的键（没装进来的键不记）
    expect(scene.setTubeSegmentsVisible(['100_1#100_5-100_6#0', '100_1#nope-x#0'], false)).toEqual(['100_1#100_5-100_6#0']);
    expect(layer.isObjectVisible('o:100_1:1')).toBe(false);
    expect(layer.isObjectVisible('o:100_1:0')).toBe(true);
    expect(layer.isObjectVisible('o:100_1:2')).toBe(true);
    expect(scene.objects['100_1']?.visible).toBe(true);
    expect(markDtxTubeSegmentsHiddenMock).toHaveBeenLastCalledWith(['100_1#100_5-100_6#0'], true);
    expect(scene.isTubeSegmentVisible('100_1#100_5-100_6#0')).toBe(false);
    expect(scene.isTubeSegmentVisible('100_1#100_6-100_7#0')).toBe(true);
    expect(scene.isTubeSegmentVisible('100_1#nope-x#0'), '没装进来的键').toBeNull();
    // 全没装进来：不动、不记
    markDtxTubeSegmentsHiddenMock.mockClear();
    expect(scene.setTubeSegmentsVisible(['100_1#nope-x#0'], false)).toEqual([]);
    expect(markDtxTubeSegmentsHiddenMock).not.toHaveBeenCalled();

    // refno 级显示：整条 BRAN（含被单独藏起来的那段）都亮回来，覆盖按 BRAN 清
    scene.setObjectsVisible(['100_1'], true);
    expect(layer.isObjectVisible('o:100_1:1')).toBe(true);
    expect(clearDtxTubeSegmentOverridesMock).toHaveBeenLastCalledWith(['100_1']);

    // 再藏一段，然后 refno 级隐藏 + 回放（applyStateToRefnos 只对真写了显隐的 refno 清覆盖）
    scene.setTubeSegmentsVisible(['100_1#100_6-100_7#0'], false);
    clearDtxTubeSegmentOverridesMock.mockClear();
    scene.setObjectsVisible(['100_1'], false);
    expect(clearDtxTubeSegmentOverridesMock).toHaveBeenLastCalledWith(['100_1']);
    clearDtxTubeSegmentOverridesMock.mockClear();
    scene.applyStateToRefnos(['100_1']);
    expect(clearDtxTubeSegmentOverridesMock).toHaveBeenLastCalledWith(['100_1']);
    // 可见且不 forceVisible 的回放没写显隐：不清覆盖
    scene.objects['100_1']!.visible = true;
    clearDtxTubeSegmentOverridesMock.mockClear();
    scene.applyStateToRefnos(['100_1']);
    expect(clearDtxTubeSegmentOverridesMock).toHaveBeenLastCalledWith([]);
  });

  it('按直段拾取的高亮：setTubeSegmentsSelected 只选中那一段直管对象、不进 refno 状态表，没装进来的键不动；getTubeSegmentAABB 给那一段的世界盒', () => {
    const layer = new DTXLayer({ maxVertices: 256, maxIndices: 512, maxObjects: 8 });
    layer.addGeometry('box', new BoxGeometry(1, 1, 1));
    layer.addObject('o:100_1:0', 'box', new Matrix4());
    layer.addObject('o:100_1:1', 'box', new Matrix4().makeTranslation(2, 0, 0));
    const index = new Map([['100_1#100_5-100_6#0', 'o:100_1:1'], ['100_1#100_6-100_7#0', 'o:100_1:0']]);
    resolveDtxTubeObjectIdsByKeysMock.mockImplementation((keys: string[]) => keys.map((key) => index.get(key)).filter((id): id is string => !!id));
    const selection = { select: vi.fn(), deselect: vi.fn() };
    const scene = new DtxCompatScene({ dtxLayer: layer, selection: selection as never });

    // 几段一次选中（同一批都是当前元素色），没装进来的键不作用
    expect(scene.setTubeSegmentsSelected(['100_1#100_5-100_6#0', '100_1#nope-x#0', '100_1#100_6-100_7#0'], true))
      .toEqual(['100_1#100_5-100_6#0', '100_1#100_6-100_7#0']);
    expect(selection.select).toHaveBeenCalledTimes(1);
    expect(selection.select).toHaveBeenCalledWith(['o:100_1:1', 'o:100_1:0'], true);
    expect(scene.selectedObjectIds).toEqual([]);
    expect(scene.setTubeSegmentsSelected(['100_1#100_5-100_6#0'], false)).toEqual(['100_1#100_5-100_6#0']);
    expect(selection.deselect).toHaveBeenCalledWith(['o:100_1:1']);
    expect(scene.getTubeSegmentAABB('100_1#100_5-100_6#0')).toEqual([1.5, -0.5, -0.5, 2.5, 0.5, 0.5]);
    expect(scene.getTubeSegmentAABB('100_1#nope-x#0')).toBeNull();
  });

  it('测量 X 光半透明：保留相关构件及子树实体，其余降透明度，不破坏隐藏/选中，清除与增量加载均正确回放', () => {
    const layer = new DTXLayer({ maxVertices: 256, maxIndices: 512, maxObjects: 16 });
    layer.addGeometry('box', new BoxGeometry(1, 1, 1));
    layer.addObject('o:100_1:0', 'box', new Matrix4()); // 相关 BRAN 直管
    layer.addObject('o:100_2:0', 'box', new Matrix4().makeTranslation(2, 0, 0)); // 相关 BRAN 的弯头叶子
    layer.addObject('o:100_3:0', 'box', new Matrix4().makeTranslation(4, 0, 0)); // 无关可见构件
    layer.addObject('o:100_4:0', 'box', new Matrix4().makeTranslation(6, 0, 0)); // 无关但用户原本隐藏的构件

    resolveDtxRefnosByUnitRefnoMock.mockImplementation((_db: number, unit: string) => (
      unit === '100_1' ? ['100_2'] : []
    ));

    const scene = new DtxCompatScene({ dtxLayer: layer });
    scene.setObjectsVisible(['100_4'], false);
    scene.setObjectsSelected(['100_1'], true);

    scene.setMeasurementXrayKeepRefnos(['100_1'], { dimOpacity: 0.18 });
    expect(layer.getObjectOpacity('o:100_1:0')).toBeCloseTo(1, 5);
    expect(layer.getObjectOpacity('o:100_2:0')).toBeCloseTo(1, 5);
    expect(layer.getObjectOpacity('o:100_3:0')).toBeCloseTo(0.18, 2);
    // 原本隐藏的对象保持隐藏
    expect(layer.isObjectVisible('o:100_4:0')).toBe(false);
    // 选中状态保留
    expect(scene.selectedObjectIds).toEqual(['100_1']);

    // 增量装入新无关构件 → 自动同步半透明；装入相关 BRAN 的新叶子 → 保持实体
    layer.addObject('o:100_5:0', 'box', new Matrix4().makeTranslation(8, 0, 0));
    layer.addObject('o:100_6:0', 'box', new Matrix4().makeTranslation(10, 0, 0));
    resolveDtxRefnosByUnitRefnoMock.mockImplementation((_db: number, unit: string) => (
      unit === '100_1' ? ['100_2', '100_6'] : []
    ));
    scene.applyStateToRefnos(['100_5', '100_6']);
    expect(layer.getObjectOpacity('o:100_5:0')).toBeCloseTo(0.18, 2);
    expect(layer.getObjectOpacity('o:100_6:0')).toBeCloseTo(1, 5);

    // 清除测量 X 光 → 完整还原全部不透明度，且原本隐藏的 100_4 仍隐藏
    scene.clearMeasurementXray();
    expect(layer.getObjectOpacity('o:100_3:0')).toBeCloseTo(1, 5);
    expect(layer.getObjectOpacity('o:100_5:0')).toBeCloseTo(1, 5);
    expect(layer.isObjectVisible('o:100_4:0')).toBe(false);
  });

  it('测量 X 光与选中聚焦半透明及显式 X-Ray 和平共存', () => {
    const layer = new DTXLayer({ maxVertices: 256, maxIndices: 512, maxObjects: 8 });
    layer.addGeometry('box', new BoxGeometry(1, 1, 1));
    layer.addObject('o:100_1:0', 'box', new Matrix4());
    layer.addObject('o:100_2:0', 'box', new Matrix4().makeTranslation(2, 0, 0));
    layer.addObject('o:100_3:0', 'box', new Matrix4().makeTranslation(4, 0, 0));

    const scene = new DtxCompatScene({ dtxLayer: layer });
    scene.setObjectsSelected(['100_1'], true);
    scene.setAutoFocusTransparencyEnabled(true, { dimOpacity: 0.3 });
    scene.syncFocusTransparencyFromSelection({ immediate: true });
    expect(layer.getObjectOpacity('o:100_2:0')).toBeCloseTo(0.3, 2);

    // 测量 X 光生效时优先保留测量相关集（100_1 + 100_2），不受选中聚焦覆盖
    scene.setMeasurementXrayKeepRefnos(['100_1', '100_2'], { dimOpacity: 0.15 });
    expect(layer.getObjectOpacity('o:100_2:0')).toBeCloseTo(1, 5);
    expect(layer.getObjectOpacity('o:100_3:0')).toBeCloseTo(0.15, 2);

    // 退出测量 X 光后，自动退回到选中聚焦半透明（只保 100_1，100_2 恢复 0.3）
    scene.clearMeasurementXray();
    expect(layer.getObjectOpacity('o:100_1:0')).toBeCloseTo(1, 5);
    expect(layer.getObjectOpacity('o:100_2:0')).toBeCloseTo(0.3, 2);
  });

  it.each([[814, 630, 338], [968, 822, 338], [968, 822, 0]])(
    '定位后目标投影落在剩余画布中心 %d × %d，左侧遮挡 %d',
    (width, height, inset) => {
      const camera = new PerspectiveCamera(30, width / height, 0.01, 100);
      camera.up.set(0, 0, 1);
      camera.zoom = 1.2;
      camera.updateProjectionMatrix();
      const position = new Vector3(3, -6, 2);
      const target = new Vector3(1, 1, 0);
      const point = target.clone();
      const direction = position.clone().sub(target);
      applyLeftViewportInset(position, target, camera, height, inset);
      expect(position.clone().sub(target).distanceTo(direction)).toBeCloseTo(0, 8);
      camera.position.copy(position);
      camera.lookAt(target);
      camera.updateMatrixWorld();
      point.project(camera);
      expect((point.x + 1) * width / 2).toBeCloseTo((width + inset) / 2, 5);
      expect(point.y).toBeCloseTo(0, 5);
    },
  );

  it('places the camera orthogonally to the clearance segment when segmentPoints are provided', () => {
    const aabb: [number, number, number, number, number, number] = [0, 0, 0, 10, 2, 0];
    const { position, target } = computeFlyToPositionFromAabb(aabb, [
      [0, 1, 0],
      [10, 1, 0],
    ]);
    // 连线沿 X 轴（Z=0），正交方向应沿 +Z（水平 X 偏移为 0），避免视线与连线平行
    expect(target.x).toBeCloseTo(5, 5);
    expect(position.x).toBeCloseTo(5, 5);
    expect(position.z).toBeGreaterThan(10);
  });

  it('updates only newly dimmed objects when measurement X-ray keep set shifts', () => {
    const layer = new DTXLayer({ maxVertices: 256, maxIndices: 512, maxObjects: 8 });
    layer.addGeometry('box', new BoxGeometry(1, 1, 1));
    layer.addObject('o:100_1:0', 'box', new Matrix4());
    layer.addObject('o:100_2:0', 'box', new Matrix4().makeTranslation(2, 0, 0));
    layer.addObject('o:100_3:0', 'box', new Matrix4().makeTranslation(4, 0, 0));

    const scene = new DtxCompatScene({ dtxLayer: layer });
    const spy = vi.spyOn(layer, 'setObjectsOpacity');

    // 初次保留 100_1：100_2 与 100_3 降为 0.2
    scene.setMeasurementXrayKeepRefnos(['100_1'], { dimOpacity: 0.2 });
    expect(spy).toHaveBeenCalledWith(['o:100_2:0', 'o:100_3:0'], 0.2, { keepColorOverride: true });
    spy.mockClear();

    // 切换保留 100_2：100_3 已处于 0.2 不重复更新，仅恢复 100_2 并把 100_1 降为 0.2
    scene.setMeasurementXrayKeepRefnos(['100_2'], { dimOpacity: 0.2 });
    const dimmedCalls = spy.mock.calls.filter((call) => call[1] === 0.2);
    expect(dimmedCalls).toEqual([[['o:100_1:0'], 0.2, { keepColorOverride: true }]]);
  });

  describe('civil translucency mode', () => {
    function setupCivilLayer() {
      const threeScene = new Scene();
      const layer = new DTXLayer({ maxVertices: 512, maxIndices: 1024, maxObjects: 16 });
      layer.addGeometry('box', new BoxGeometry(1, 1, 1));
      layer.addObject('o:100_1:0', 'box', new Matrix4());
      layer.addObject('o:100_2:0', 'box', new Matrix4().makeTranslation(2, 0, 0));
      layer.addObject('o:100_3:0', 'box', new Matrix4().makeTranslation(4, 0, 0));
      layer.addObject('o:100_4:0', 'box', new Matrix4().makeTranslation(6, 0, 0));
      layer.setObjectMaterial('o:100_1:0', { opacity: 0.45 });

      const nouns: Record<string, string> = {
        '100_1': 'PANE',
        '100_2': 'WALL',
        '100_3': 'FLOOR',
        '100_4': 'VALV',
      };
      const selection = {
        select: vi.fn(),
        deselect: vi.fn(),
        clearSelection: vi.fn(),
        refreshOutline: vi.fn(),
      } as any;

      const scene = new DtxCompatScene({
        dtxLayer: layer,
        selection,
        threeScene,
        resolveCivilElementMeta: (refno) => ({ noun: nouns[refno] ?? null, ownerNoun: null }),
        listLoadedCivilRefnos: () => ['100_1', '100_2', '100_3'],
      });
      return { threeScene, layer, selection, scene, nouns };
    }

    it('沿线测量只给命中的墙绘制轮廓，退出恢复原透明度及手动 X 光', () => {
      const { layer, scene } = setupCivilLayer();
      scene.setObjectsXRayed(['100_3'], true);
      const isolation = scene.isolationRevision;
      scene.setClearanceTargets(new Map([['100_1', 'wall'], ['100_2', 'slab'], ['100_3', 'frame']]));
      expect(scene.isCivilTranslucentObject('o:100_1:0')).toBe(true);
      expect(layer.getObjectOpacity('o:100_2:0')).toBeCloseTo(0.1, 2);
      expect(layer.getObjectOpacity('o:100_3:0')).toBeCloseTo(0.2, 2);
      expect(layer.getObjectOpacity('o:100_4:0')).toBeCloseTo(1, 2);
      scene.setClearanceTargets(new Map());
      expect(scene.isCivilTranslucentObject('o:100_1:0')).toBe(false);
      expect(layer.getObjectOpacity('o:100_1:0')).toBeCloseTo(0.45, 2);
      expect(layer.getObjectOpacity('o:100_2:0')).toBeCloseTo(1, 2);
      expect(scene.objects['100_3']?.xrayed).toBe(true);
      expect(scene.isolationRevision).toBe(isolation);
    });

    it('selecting civil PANE/WALL turns it translucent in overlay and deselecting restores original opacity', () => {
      const { threeScene, layer, selection, scene } = setupCivilLayer();

      scene.setObjectsSelected(['100_1', '100_2'], true);
      expect(layer.getObjectOpacity('o:100_1:0')).toBe(0);
      expect(layer.getObjectOpacity('o:100_2:0')).toBe(0);
      expect(layer.isObjectVisible('o:100_1:0')).toBe(true);
      expect(scene.isCivilTranslucentObject('o:100_1:0')).toBe(true);
      expect(scene.isCivilTranslucentObject('o:100_2:0')).toBe(true);
      expect(scene.getCivilTranslucencySnapshot()).toMatchObject({
        activeObjectCount: 2,
        selectedCount: 2,
        globalCount: 0,
      });
      const overlayRoot = threeScene.getObjectByName('CivilTranslucencyOverlayRoot');
      expect(overlayRoot?.children).toHaveLength(4);
      expect(selection.refreshOutline).toHaveBeenCalled();

      scene.setObjectsSelected(['100_1', '100_2'], false);
      expect(layer.getObjectOpacity('o:100_1:0')).toBeCloseTo(0.45, 5);
      expect(layer.getObjectOpacity('o:100_2:0')).toBeCloseTo(1, 5);
      expect(scene.getCivilTranslucencySnapshot().activeObjectCount).toBe(0);
      expect(overlayRoot?.children).toHaveLength(0);
    });

    it('selecting non-civil VALV keeps DTX opaque and skips civil overlay', () => {
      const { layer, scene } = setupCivilLayer();
      scene.setObjectsSelected(['100_4'], true);

      expect(layer.getObjectOpacity('o:100_4:0')).toBeCloseTo(1, 5);
      expect(scene.isCivilTranslucentObject('o:100_4:0')).toBe(false);
      expect(scene.getCivilTranslucencySnapshot().activeObjectCount).toBe(0);
    });

    it('toggles global civil translucency and promotes selected civil objects cleanly', () => {
      const { layer, scene } = setupCivilLayer();

      scene.setCivilTranslucencyConfig({ globalEnabled: true });
      expect(layer.getObjectOpacity('o:100_1:0')).toBe(0);
      expect(layer.getObjectOpacity('o:100_2:0')).toBe(0);
      expect(layer.getObjectOpacity('o:100_3:0')).toBe(0);
      expect(layer.getObjectOpacity('o:100_4:0')).toBeCloseTo(1, 5);
      expect(scene.getCivilTranslucencySnapshot()).toMatchObject({
        activeObjectCount: 3,
        globalCount: 3,
        selectedCount: 0,
      });

      scene.setObjectsSelected(['100_2'], true);
      expect(scene.getCivilTranslucencySnapshot()).toMatchObject({
        activeObjectCount: 3,
        globalCount: 2,
        selectedCount: 1,
      });

      scene.setCivilTranslucencyConfig({ globalEnabled: false });
      expect(layer.getObjectOpacity('o:100_1:0')).toBeCloseTo(0.45, 5);
      expect(layer.getObjectOpacity('o:100_3:0')).toBeCloseTo(1, 5);
      expect(layer.getObjectOpacity('o:100_2:0')).toBe(0);
      expect(scene.getCivilTranslucencySnapshot()).toMatchObject({
        activeObjectCount: 1,
        globalCount: 0,
        selectedCount: 1,
      });
    });

    it('preserves civil translucency across focus transparency, explicit xray, measurement xray, and theme reapply', () => {
      const { layer, scene } = setupCivilLayer();

      scene.setObjectsSelected(['100_2'], true);
      scene.setAutoFocusTransparencyEnabled(true, { dimOpacity: 0.25 });
      scene.syncFocusTransparencyFromSelection({ immediate: true });
      expect(layer.getObjectOpacity('o:100_2:0')).toBe(0);
      expect(layer.getObjectOpacity('o:100_4:0')).toBeCloseTo(0.25, 2);

      scene.setObjectsXRayed(['100_4'], true);
      expect(layer.getObjectOpacity('o:100_2:0')).toBe(0);
      expect(layer.getObjectOpacity('o:100_4:0')).toBeCloseTo(0.2, 2);
      scene.setObjectsXRayed(['100_4'], false);
      expect(layer.getObjectOpacity('o:100_2:0')).toBe(0);
      expect(layer.getObjectOpacity('o:100_4:0')).toBeCloseTo(0.25, 2);

      scene.setMeasurementXrayKeepRefnos(['100_4'], { dimOpacity: 0.15 });
      expect(layer.getObjectOpacity('o:100_2:0')).toBe(0);
      expect(layer.getObjectOpacity('o:100_3:0')).toBeCloseTo(0.15, 2);
      expect(layer.getObjectOpacity('o:100_4:0')).toBeCloseTo(1, 5);

      scene.clearMeasurementXray();
      scene.setAutoFocusTransparencyEnabled(false);
      layer.setObjectMaterial('o:100_1:0', { opacity: 1.0 });
      scene.reapplyTransparencyState();
      expect(layer.getObjectOpacity('o:100_2:0')).toBe(0);
      scene.setObjectsSelected(['100_2'], false);
      expect(layer.getObjectOpacity('o:100_1:0')).toBeCloseTo(1, 5);
    });

    it('removes hidden civil objects from overlay and handles direct setAllVisible via syncCivilTranslucencyOnVisibilityChange', () => {
      const { threeScene, layer, scene } = setupCivilLayer();
      scene.setCivilTranslucencyConfig({ globalEnabled: true });
      expect(scene.getCivilTranslucencySnapshot().activeObjectCount).toBe(3);

      scene.setObjectsVisible(['100_2'], false);
      expect(scene.isCivilTranslucentObject('o:100_2:0')).toBe(false);
      expect(scene.getCivilTranslucencySnapshot().activeObjectCount).toBe(2);

      layer.setAllVisible(false);
      expect(scene.syncCivilTranslucencyOnVisibilityChange()).toBe(true);
      expect(scene.getCivilTranslucencySnapshot().activeObjectCount).toBe(0);
      expect(threeScene.getObjectByName('CivilTranslucencyOverlayRoot')?.children).toHaveLength(0);

      layer.setObjectVisible('o:100_3:0', true);
      expect(scene.syncCivilTranslucencyOnVisibilityChange()).toBe(true);
      expect(scene.isCivilTranslucentObject('o:100_3:0')).toBe(true);
    });

    it('applies global translucency to incrementally loaded civil objects and selected civil subtrees', () => {
      const { layer, scene, nouns } = setupCivilLayer();
      scene.setCivilTranslucencyConfig({ globalEnabled: true });

      layer.addObject('o:100_5:0', 'box', new Matrix4().makeTranslation(8, 0, 0));
      nouns['100_5'] = 'STWALL';
      const loaded = ['100_1', '100_2', '100_3', '100_5'];
      const compatScene = new DtxCompatScene({
        dtxLayer: layer,
        threeScene: new Scene(),
        resolveCivilElementMeta: (refno) => ({ noun: nouns[refno] ?? null, ownerNoun: null }),
        listLoadedCivilRefnos: () => loaded,
      });
      compatScene.setCivilTranslucencyConfig({ globalEnabled: true });
      layer.addObject('o:100_6:0', 'box', new Matrix4().makeTranslation(10, 0, 0));
      nouns['100_6'] = 'GWALL';
      loaded.push('100_6');
      compatScene.applyStateToRefnos(['100_6']);
      expect(compatScene.isCivilTranslucentObject('o:100_6:0')).toBe(true);
      expect(layer.getObjectOpacity('o:100_6:0')).toBe(0);

      layer.addObject('o:100_11:0', 'box', new Matrix4().makeTranslation(12, 0, 0));
      nouns['100_10'] = 'WALL';
      resolveDtxRefnosByUnitRefnoMock.mockImplementation((_db: number, unit: string) => (
        unit === '100_10' ? ['100_11'] : []
      ));
      scene.setObjectsSelected(['100_10'], true);
      expect(scene.isCivilTranslucentObject('o:100_11:0')).toBe(true);
      expect(layer.getObjectOpacity('o:100_11:0')).toBe(0);
    });

    it('clear() restores tracked opacities and clears civil overlay even when globalEnabled is true', () => {
      const { threeScene, layer, scene } = setupCivilLayer();
      scene.setCivilTranslucencyConfig({ globalEnabled: true });
      expect(scene.getCivilTranslucencySnapshot().activeObjectCount).toBe(3);

      scene.clear();
      expect(scene.getCivilTranslucencySnapshot().activeObjectCount).toBe(0);
      expect(threeScene.getObjectByName('CivilTranslucencyOverlayRoot')?.children).toHaveLength(0);
      expect(layer.getObjectOpacity('o:100_1:0')).toBeCloseTo(0.45, 5);
      expect(layer.getObjectOpacity('o:100_2:0')).toBeCloseTo(1, 5);
    });

    it('selecting a non-civil item does not scan unrelated loaded objects', () => {
      const { layer, scene } = setupCivilLayer();
      const getOpacitySpy = vi.spyOn(layer, 'getObjectOpacity');
      getOpacitySpy.mockClear();

      scene.setObjectsSelected(['100_4'], true);
      expect(getOpacitySpy).toHaveBeenCalledTimes(1);
      expect(getOpacitySpy).toHaveBeenCalledWith('o:100_4:0');
    });

    it('restores DTX opacities while suspended by split compare and re-applies glass overlay on exit', () => {
      const { threeScene, layer, scene } = setupCivilLayer();
      scene.setCivilTranslucencyConfig({ globalEnabled: true });
      const overlayRoot = threeScene.getObjectByName('CivilTranslucencyOverlayRoot');

      expect(layer.getObjectOpacity('o:100_1:0')).toBe(0);
      expect(layer.getObjectOpacity('o:100_2:0')).toBe(0);
      expect(overlayRoot?.children).toHaveLength(6);

      scene.setCivilTranslucencyOverlayVisible(false);
      expect(overlayRoot?.visible).toBe(false);
      expect(layer.getObjectOpacity('o:100_1:0')).toBeCloseTo(0.45, 5);
      expect(layer.getObjectOpacity('o:100_2:0')).toBeCloseTo(1, 5);
      expect(scene.isCivilTranslucentObject('o:100_2:0')).toBe(false);

      scene.setCivilTranslucencyOverlayVisible(true);
      expect(overlayRoot?.visible).toBe(true);
      expect(layer.getObjectOpacity('o:100_1:0')).toBe(0);
      expect(layer.getObjectOpacity('o:100_2:0')).toBe(0);
      expect(scene.isCivilTranslucentObject('o:100_2:0')).toBe(true);
    });

    it('preserves untouched civil object baseOpacity on scoped and unscoped reapplyTransparencyState', () => {
      const { layer, scene } = setupCivilLayer();
      scene.setObjectsSelected(['100_1', '100_2'], true);
      expect(layer.getObjectOpacity('o:100_1:0')).toBe(0);
      expect(layer.getObjectOpacity('o:100_2:0')).toBe(0);

      // Theme change updates 100_1 to 0.8 while leaving 100_2 untouched at DTX applied 0
      layer.setObjectMaterial('o:100_1:0', { opacity: 0.8 });
      scene.reapplyTransparencyState({ objectIds: ['o:100_1:0'] });
      expect(layer.getObjectOpacity('o:100_1:0')).toBe(0);

      scene.reapplyTransparencyState();
      scene.setObjectsSelected(['100_1', '100_2'], false);
      expect(layer.getObjectOpacity('o:100_1:0')).toBeCloseTo(0.8, 5);
      expect(layer.getObjectOpacity('o:100_2:0')).toBeCloseTo(1, 5);
    });

    it('skips subtree traversal when both civil translucency toggles are disabled', () => {
      const { scene } = setupCivilLayer();
      scene.setCivilTranslucencyConfig({ globalEnabled: false, selectedEnabled: false });
      const subtreeSpy = vi.spyOn(scene, 'getSubtreeRefnos');
      subtreeSpy.mockClear();

      scene.setObjectsSelected(['100_2'], true);
      expect(subtreeSpy).not.toHaveBeenCalled();
      expect(scene.getCivilTranslucencySnapshot().activeObjectCount).toBe(0);
    });
  });
});
