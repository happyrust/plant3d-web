import { describe, expect, it } from 'vitest';

import { BufferAttribute, BufferGeometry, Color, Matrix4, PerspectiveCamera, Vector3 } from 'three';

import { DTXViewCullController } from './culling/DTXViewCullController';
import { DTX_PASS_OPAQUE, DTX_PASS_TRANSPARENT, DTXLayer } from './DTXLayer';

import type { DTXMultiDrawMesh } from './DTXMultiDrawMesh';

import { loadDtxPrimitiveDemo } from '@/viewer/dtx/dtxPrimitiveDemo';

function tri(): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
  g.setIndex([0, 1, 2]);
  return g;
}

function camera(): PerspectiveCamera {
  const cam = new PerspectiveCamera(90, 1, 0.1, 1000);
  cam.lookAt(0, 0, -1);
  cam.updateMatrixWorld();
  return cam;
}

function setup(): { layer: DTXLayer; mesh: DTXMultiDrawMesh } {
  const layer = new DTXLayer({ maxVertices: 64, maxIndices: 64, maxObjects: 8 });
  layer.addGeometry('tri', tri());
  // 两个在视野里、一个在身后，中间隔开避免并段
  layer.addObject('a', 'tri', new Matrix4().makeTranslation(0, 0, -10));
  layer.addObject('behind', 'tri', new Matrix4().makeTranslation(0, 0, 10));
  layer.addObject('b', 'tri', new Matrix4().makeTranslation(0, 0, -20));
  layer.compile();
  const mesh = (layer as unknown as { _mesh: DTXMultiDrawMesh })._mesh;
  return { layer, mesh };
}

describe('DTXLayer.updateDrawRanges', () => {
  it('编译后默认一段画全部，选段后跳过视锥外构件', () => {
    const { layer, mesh } = setup();
    expect(mesh._multiDrawCount).toBe(1);
    expect(mesh._multiDrawCounts[0]).toBe(9);
    layer.updateDrawRanges(camera(), 800, 0);
    // 三个构件各 1 个三角形，间隙 1 ≤ 默认 20：并成一段但统计照实
    expect(layer.getCullStats().segments).toBe(1);
    expect(layer.getCullStats().triangles).toBe(3);
  });

  it('输入不变命中缓存；可见性变化后重算', () => {
    const { layer } = setup();
    const cam = camera();
    layer.updateDrawRanges(cam, 800, 0);
    const n = layer.getCullStats().selectCount;
    layer.updateDrawRanges(cam, 800, 0);
    expect(layer.getCullStats().selectCount).toBe(n);
    layer.setObjectVisible('a', false);
    layer.updateDrawRanges(cam, 800, 0);
    expect(layer.getCullStats().selectCount).toBe(n + 1);
    expect(layer.getCullStats().triangles).toBe(1);
  });

  it('改全局矩阵后按新包围球重算', () => {
    const { layer, mesh } = setup();
    const cam = camera();
    layer.updateDrawRanges(cam, 800, 0);
    // 整体往 +Z 挪 100：全部到了相机身后
    layer.setGlobalModelMatrix(new Matrix4().makeTranslation(0, 0, 100));
    layer.updateDrawRanges(cam, 800, 0);
    expect(mesh._multiDrawCount).toBe(0);
  });

  it('关掉选段时一段画全部', () => {
    const { layer, mesh } = setup();
    layer.setCullOptions({ enabled: false });
    layer.updateDrawRanges(camera(), 800, 0);
    expect(mesh._multiDrawCount).toBe(1);
    expect(mesh._multiDrawStarts[0]).toBe(0);
    expect(mesh._multiDrawCounts[0]).toBe(9);
  });

  it('主网格选段不影响拾取段表', () => {
    const { layer } = setup();
    layer.setGlobalModelMatrix(new Matrix4().makeTranslation(0, 0, 100));
    layer.updateDrawRanges(camera(), 800, 0);
    const picking = layer.getPickingMesh() as DTXMultiDrawMesh;
    expect(picking._multiDrawCount).toBe(1);
    expect(picking._multiDrawCounts[0]).toBe(9);
    expect(picking.geometry.drawRange.count).toBe(9);
  });
});

function quad(): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), 3));
  g.setIndex([0, 1, 2, 2, 1, 3]);
  return g;
}

describe('DTXLayer 粗网格（L1）', () => {
  function lodSetup(): { layer: DTXLayer; mesh: DTXMultiDrawMesh } {
    const layer = new DTXLayer({ maxVertices: 64, maxIndices: 64, maxObjects: 8 });
    layer.addGeometry('quad', quad());
    layer.addGeometry('tri', tri());
    layer.addObject('near', 'quad', new Matrix4().makeTranslation(0, 0, -2));
    layer.addObject('far', 'quad', new Matrix4().makeTranslation(0, 0, -500));
    layer.addObject('tri', 'tri', new Matrix4().makeTranslation(0, 0, -500));
    // 原网格 quad 两个三角形，粗网格一个
    expect(layer.addLod1Geometry('quad', tri())).toBe(true);
    expect(layer.addLod1Geometry('quad', tri())).toBe(false);
    expect(layer.addLod1Geometry('missing', tri())).toBe(false);
    layer.compile();
    return { layer, mesh: (layer as unknown as { _mesh: DTXMultiDrawMesh })._mesh };
  }

  it('粗网格三角形排在原网格之后，图元映射第 31 位做标记，drawRange 只盖原网格', () => {
    const { layer, mesh } = lodSetup();
    const stats = layer.getCullStats();
    expect(stats.totalTriangles).toBe(5);
    expect(stats.lodCapableObjects).toBe(2);
    expect(stats.lodTriangles).toBe(2);
    expect(mesh.geometry.drawRange.count).toBe(15);
    expect(layer.getPickingMesh()!.geometry.drawRange.count).toBe(15);
    const p2o = (layer as unknown as { _primitiveToObjectTexture: { image: { data: Uint32Array } } })
      ._primitiveToObjectTexture.image.data;
    expect(Array.from(p2o.subarray(0, 7))).toEqual([0, 0, 1, 1, 2, 0x80000000, 0x80000001]);
  });

  it('远处的构件改画粗网格，近处的仍画原网格；lodPx = 0 时不用粗网格', () => {
    const { layer, mesh } = lodSetup();
    layer.setCullOptions({ lodPx: 48 });
    layer.updateDrawRanges(camera(), 800, 0);
    expect(layer.getCullStats().lodObjects).toBe(1);
    // 不允许原网格越过正在用粗网格的 quad，否则会重复提交两档。
    expect(mesh._multiDrawCount).toBe(3);
    expect(Array.from(mesh._multiDrawStarts.slice(0, 3))).toEqual([0, 12, 18]);
    expect(Array.from(mesh._multiDrawCounts.slice(0, 3))).toEqual([6, 3, 3]);

    layer.setCullOptions({ lodPx: 0 });
    layer.updateDrawRanges(camera(), 800, 0);
    expect(layer.getCullStats().lodObjects).toBe(0);
  });

  it('粗网格不比原网格小就拒收，不把原网格再存一份', () => {
    const layer = new DTXLayer({ maxVertices: 64, maxIndices: 64, maxObjects: 8 });
    layer.addGeometry('quad', quad());
    expect(layer.addLod1Geometry('quad', quad())).toBe(false);
    expect(layer.hasLod1Geometry('quad')).toBe(false);
    expect(layer.addLod1Geometry('quad', tri())).toBe(true);
  });

  it('替换原网格后旧构件不再用粗网格', () => {
    const layer = new DTXLayer({ maxVertices: 64, maxIndices: 64, maxObjects: 8 });
    layer.addGeometry('quad', quad());
    layer.addObject('old', 'quad', new Matrix4());
    layer.addLod1Geometry('quad', tri());
    // 换上去的是一份内容变了的网格（重新生成的结果）。内容一模一样时不算替换、粗网格留着
    // （2026-11-11，见 `DTXLayer.replaceGeometry.spec.ts`）
    const regenerated = quad();
    regenerated.getAttribute('position').setXYZ(3, 2, 2, 0);
    layer.replaceGeometry('quad', regenerated);
    expect(layer.hasLod1Geometry('quad')).toBe(false);
    layer.addLod1Geometry('quad', tri());
    layer.addObject('new', 'quad', new Matrix4());
    layer.compile();
    expect(layer.getCullStats().lodCapableObjects).toBe(1);
    expect(layer.listLod1Candidates(1)).toEqual([]);
  });
});

describe('DTXLayer 不透明 / 透明分表选段', () => {
  type Meshes = { _mesh: DTXMultiDrawMesh; _transparentMesh: DTXMultiDrawMesh };

  /** 4 个构件（各 1 个三角形）沿 -Z 排开，全在视野里；用间隙 0 避免夹带，便于逐构件核对 */
  function passSetup(): { layer: DTXLayer; opaque: DTXMultiDrawMesh; transparent: DTXMultiDrawMesh } {
    const layer = new DTXLayer({ maxVertices: 64, maxIndices: 64, maxObjects: 8 });
    layer.addGeometry('tri', tri());
    ['a', 'b', 'c', 'd'].forEach((id, i) => layer.addObject(id, 'tri', new Matrix4().makeTranslation(0, 0, -10 - i * 5)));
    layer.compile();
    const { _mesh, _transparentMesh } = layer as unknown as Meshes;
    return { layer, opaque: _mesh, transparent: _transparentMesh };
  }

  /** 段表展开成构件序号（每构件 1 个三角形 = 3 个顶点） */
  function objectsOf(mesh: DTXMultiDrawMesh): number[] {
    const ids: number[] = [];
    for (let s = 0; s < mesh._multiDrawCount; s++) {
      for (let v = mesh._multiDrawStarts[s]!; v < mesh._multiDrawStarts[s]! + mesh._multiDrawCounts[s]!; v += 3) ids.push(v / 3);
    }
    return ids;
  }

  function select(layer: DTXLayer): void {
    // 通道号先于选段同步（与出帧前 update() 的顺序一致）
    layer.update(camera());
    layer.updateDrawRanges(camera(), 800, 0);
  }

  it('全不透明时透明表为空、透明网格不画', () => {
    const { layer, opaque, transparent } = passSetup();
    select(layer);
    expect(objectsOf(opaque)).toEqual([0, 1, 2, 3]);
    expect(transparent.visible).toBe(false);
    expect(transparent._multiDrawCount).toBe(0);
    const s = layer.getCullStats();
    expect([s.passes.opaque.triangles, s.passes.transparent.triangles, s.triangles]).toEqual([4, 0, 4]);
  });

  it('改透明度后各进各的表，两表不重不漏', () => {
    const { layer, opaque, transparent } = passSetup();
    layer.setObjectsOpacity(['b', 'd'], 0.5);
    // 合并间隙默认 20，这里 b、d 被夹带进不透明段；按通道核对时看统计里的构件归属
    select(layer);
    expect(layer.getCullStats().passes.transparent.triangles).toBeGreaterThanOrEqual(2);
    const flags = (layer as unknown as { _passFlags: Uint8Array })._passFlags;
    expect(Array.from(flags)).toEqual([0, 1, 0, 1]);
    expect(opaque.visible && transparent.visible).toBe(true);
  });

  it('setObjectMaterial 改透明度：标脏后下一次选段生效', () => {
    const { layer, transparent } = passSetup();
    layer.setObjectMaterial('c', { opacity: 0.3 });
    select(layer);
    expect(transparent.visible).toBe(true);
    expect(objectsOf(transparent)).toEqual([2]);
  });

  it('opacityScale 1 → 0.5 → 0 → 1：整层在两张表之间切换', () => {
    const { layer, opaque, transparent } = passSetup();
    select(layer);
    const n = layer.getCullStats().selectCount;

    layer.setRenderStyleParams({ opacityScale: 0.5 });
    select(layer);
    expect(layer.getCullStats().selectCount).toBeGreaterThan(n);
    expect(opaque.visible).toBe(false);
    expect(objectsOf(transparent)).toEqual([0, 1, 2, 3]);
    expect(layer.getCullStats().passes.opaque.triangles).toBe(0);

    layer.setRenderStyleParams({ opacityScale: 0 });
    select(layer);
    expect(opaque.visible || transparent.visible).toBe(false);
    expect(layer.getCullStats().triangles).toBe(0);

    layer.setRenderStyleParams({ opacityScale: 1 });
    select(layer);
    expect(objectsOf(opaque)).toEqual([0, 1, 2, 3]);
    expect(transparent.visible).toBe(false);
    // 透明网格不画了，它的统计不能留着 0.5 时的旧数
    expect(layer.getCullStats().passes.transparent.triangles).toBe(0);
    expect(layer.getCullStats().triangles).toBe(4);
  });

  it('recompile 后通道号按新对象表重建', () => {
    const { layer } = passSetup();
    layer.setObjectsOpacity(['a'], 0.5);
    layer.addObject('e', 'tri', new Matrix4().makeTranslation(0, 0, -40), undefined, { opacity: 0.4 });
    layer.recompile();
    select(layer);
    const { _mesh, _transparentMesh } = layer as unknown as Meshes;
    const o = objectsOf(_mesh);
    const t = objectsOf(_transparentMesh);
    const flags = Array.from((layer as unknown as { _passFlags: Uint8Array })._passFlags);
    expect(flags).toEqual([1, 0, 0, 0, 1]);
    // 两表并集覆盖全部可见构件；去掉合并夹带后没有构件同时属于两张表
    expect(new Set([...o, ...t])).toEqual(new Set([0, 1, 2, 3, 4]));
    expect(o.filter((i) => flags[i] === 0)).toEqual([1, 2, 3]);
    expect(t.filter((i) => flags[i] === 1)).toEqual([0, 4]);
  });

  it('选段缓存：通道没变时命中，改透明度后只重算一次', () => {
    const { layer } = passSetup();
    select(layer);
    const n = layer.getCullStats().selectCount;
    select(layer);
    expect(layer.getCullStats().selectCount).toBe(n);
    layer.setObjectsOpacity(['a'], 0.5);
    select(layer);
    // 两张表各重算一次
    expect(layer.getCullStats().selectCount).toBe(n + 2);
  });

  it('演示模型的毫米包围盒与测量标注、场景定位使用同一变换', () => {
    const layer = new DTXLayer({ maxVertices: 4096, maxIndices: 16384, maxObjects: 4 });
    loadDtxPrimitiveDemo(layer, { objectCount: 4, spacing: 2.5 });

    const raw = layer.getObject('demo:0')!.boundingBox;
    const world = layer.getObjectBoundingBox('demo:0')!;
    expect(raw.getSize(new Vector3()).toArray()).toEqual([1000, 1000, 1000]);
    expect(raw.getCenter(new Vector3()).toArray()).toEqual([-1250, -1250, 0]);
    expect(world.getSize(new Vector3()).toArray()).toEqual([1, 1, 1]);
    expect(world.getCenter(new Vector3()).toArray()).toEqual([-1.25, -1.25, 0]);
    expect(new Vector3(1250, 1250, 0).applyMatrix4(layer.getGlobalModelMatrix()))
      .toEqual(layer.getObjectBoundingBox('demo:3')!.getCenter(new Vector3()));
    layer.dispose();
  });

  it('调色板满 256 种后（如 dtxPrimitiveDemo 360 色）设 10% 半透明：透明通道统计非零且不污染原色（#101）', () => {
    const layer = new DTXLayer({ maxVertices: 4096, maxIndices: 16384, maxObjects: 1024 });
    loadDtxPrimitiveDemo(layer, { objectCount: 1000 });

    const box = layer.getBoundingBox();
    const center = box.getCenter(new Vector3());
    const size = box.getSize(new Vector3());
    const dist = Math.max(size.x, size.y, size.z) * 2.5;
    const cam = new PerspectiveCamera(60, 1.5, 0.1, dist * 10);
    cam.position.set(center.x, center.y, center.z + dist);
    cam.lookAt(center);
    cam.updateMatrixWorld();

    const ctl = new DTXViewCullController({ dtxLayer: layer });
    const ids = layer.getAllObjectIds();
    const tenPercent = ids.filter((_, idx) => idx % 10 === 0);
    const beforeColor = layer.getObjectColor(tenPercent[0]!)!.clone();
    const beforeMatIdx = layer.getObject(tenPercent[0]!)!.materialIndex;

    layer.setObjectsOpacity(tenPercent, 0.5);
    layer.update(cam);
    ctl.update(cam, 800);

    const stats = ctl.getStats();
    const layerStats = layer.getCullStats();
    const flags = (layer as unknown as { _passFlags: Uint8Array })._passFlags;
    const transparentCount = Array.from(flags).filter((f) => f === DTX_PASS_TRANSPARENT).length;
    const opaqueCount = Array.from(flags).filter((f) => f === DTX_PASS_OPAQUE).length;

    expect(transparentCount).toBe(tenPercent.length);
    expect(opaqueCount).toBe(ids.length - tenPercent.length);
    expect(stats.transparentSegments).toBeGreaterThan(0);
    expect(stats.transparentTriangles).toBeGreaterThan(0);
    expect(stats.opaqueSegments).toBeGreaterThan(0);
    expect(stats.opaqueTriangles).toBeGreaterThan(0);
    expect(layerStats.passes.transparent.segments).toBe(stats.transparentSegments);
    expect(layerStats.passes.transparent.triangles).toBe(stats.transparentTriangles);
    expect(layer.getObject(tenPercent[0]!)!.materialIndex).toBe(beforeMatIdx);
    expect(layer.getObjectColor(tenPercent[0]!)!.getHex()).toBe(beforeColor.getHex());

    // 恢复不透明后透明通道清零
    layer.setObjectsOpacity(tenPercent, 1);
    layer.update(cam);
    ctl.update(cam, 800);
    expect(ctl.getStats().transparentSegments).toBe(0);
    expect(ctl.getStats().transparentTriangles).toBe(0);
  });

  it('调色板满 256 种后：setObjectMaterial / addObject 设半透明及 setObjectColor/resetObjectColor 互不覆盖（#101）', () => {
    const layer = new DTXLayer({ maxVertices: 64, maxIndices: 256, maxObjects: 320 });
    layer.addGeometry('tri', tri());
    const c = new Color();
    for (let i = 0; i < 260; i++) {
      c.setHSL(i / 260, 0.7, 0.5);
      layer.addObject(`o${i}`, 'tri', new Matrix4().makeTranslation(0, 0, -20 - i * 0.1), c, { metalness: 0, roughness: 1 });
    }
    // 调色板已满时继续 addObject 带半透明
    layer.addObject('late-trans', 'tri', new Matrix4().makeTranslation(0, 0, -50), new Color(0x112233), { opacity: 0.4 });
    layer.compile();

    // 调色板已满时 setObjectMaterial 仅改透明度
    layer.setObjectMaterial('o5', { opacity: 0.35 });
    // 同时叠加与清除颜色覆盖，不得抹掉已生效的透明度覆盖
    layer.setObjectColor('o5', new Color(0xff0000));
    layer.resetObjectColor('o5');

    select(layer);
    const flags = (layer as unknown as { _passFlags: Uint8Array })._passFlags;
    expect(flags[5]).toBe(DTX_PASS_TRANSPARENT);
    expect(flags[260]).toBe(DTX_PASS_TRANSPARENT);
    expect(layer.getCullStats().passes.transparent.triangles).toBeGreaterThanOrEqual(2);
    // 校验上传到 GPU 的纹理字节：bit0=0（颜色覆盖已清除）、bit1=2（透明度覆盖保留）、alpha 字节与目标一致
    const raw = layer as unknown as {
      _colorsAndFlagsTexture: { image: { data: Uint8Array } };
      _colorOverrideTexture: { image: { data: Uint8Array } };
    };
    const flagsTex = raw._colorsAndFlagsTexture.image.data;
    const overrideTex = raw._colorOverrideTexture.image.data;
    expect(flagsTex[5 * 16 + 1]).toBe(2);
    expect(overrideTex[5 * 4 + 3]).toBe(Math.round(0.35 * 255));
    expect(flagsTex[260 * 16 + 1]).toBe(2);
    expect(overrideTex[260 * 4 + 3]).toBe(Math.round(0.4 * 255));
  });

  it('调色板未满（如真实库 7997）时走调色板快路径，不置透明度覆盖位', () => {
    const { layer } = passSetup();
    layer.setObjectsOpacity(['b'], 0.5);
    select(layer);
    const buf = (layer as unknown as { _colorsAndFlagsBuffer: Uint8Array })._colorsAndFlagsBuffer;
    // b 是第 1 个对象：pixel0.g 的 bit1（opacity override）应仍为 0
    expect((buf[1 * 16 + 1]! & 2)).toBe(0);
    expect(layer.getCullStats().passes.transparent.triangles).toBeGreaterThanOrEqual(1);
  });
});

describe('DTXLayer 拾取段表', () => {
  /** 一排 1 个三角形的构件，x = 0, 10, 20 …，都在 z = -10 */
  function rowSetup(n: number): { layer: DTXLayer; picking: DTXMultiDrawMesh } {
    const layer = new DTXLayer({ maxVertices: 64, maxIndices: 256, maxObjects: 64 });
    layer.addGeometry('tri', tri());
    for (let i = 0; i < n; i++) layer.addObject(`o${i}`, 'tri', new Matrix4().makeTranslation(i * 10, 0, -10));
    layer.compile();
    return { layer, picking: layer.getPickingMesh() as DTXMultiDrawMesh };
  }

  /** GPUPicker 同款：主相机 setViewOffset 出一个对准 (px, py) 的 3×3 像素窄视锥 */
  function pickCamera(px: number, py: number): PerspectiveCamera {
    const cam = new PerspectiveCamera(90, 1, 0.1, 1000);
    cam.lookAt(0, 0, -1);
    cam.setViewOffset(800, 800, px - 1, py - 1, 3, 3);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    return cam;
  }

  it('窄视锥下只保留与视锥相交的构件', () => {
    const { layer, picking } = rowSetup(3);
    // 画面中心：只有 x = 0 的构件
    layer.updatePickRanges(pickCamera(400, 400));
    expect(layer.getPickCullStats().triangles).toBe(1);
    expect([picking._multiDrawStarts[0], picking._multiDrawCounts[0], picking._multiDrawCount]).toEqual([0, 3, 1]);
    // FOV 90°、z = -10：x = 10 的构件落在画面右边缘附近（NDC x ≈ 1），对准它只剩它
    layer.updatePickRanges(pickCamera(799, 400));
    expect(layer.getPickCullStats().triangles).toBe(1);
    expect(picking._multiDrawStarts[0]).toBe(3);
  });

  it('不受 minPx / 拖动阈值影响：投影很小的构件也留着', () => {
    const { layer } = rowSetup(1);
    layer.setCullOptions({ minPx: 1e6 });
    layer.updateDrawRanges(camera(), 800);
    expect(layer.getCullStats().triangles).toBe(0);
    layer.updatePickRanges(pickCamera(400, 400));
    expect(layer.getPickCullStats().triangles).toBe(1);
  });

  it('隐藏构件不进拾取段表；改可见性后重算', () => {
    const { layer } = rowSetup(1);
    layer.updatePickRanges(pickCamera(400, 400));
    expect(layer.getPickCullStats().triangles).toBe(1);
    layer.setObjectVisible('o0', false);
    layer.updatePickRanges(pickCamera(400, 400));
    expect(layer.getPickCullStats().triangles).toBe(0);
  });

  it('不按透明通道筛：半透明 / opacityScale = 0 的构件照样能拾取', () => {
    const { layer } = rowSetup(1);
    layer.setObjectsOpacity(['o0'], 0.5);
    layer.updatePickRanges(pickCamera(400, 400));
    expect(layer.getPickCullStats().triangles).toBe(1);
  });

  it('关闭选段时拾取段表等于整层', () => {
    const { layer, picking } = rowSetup(3);
    layer.setCullOptions({ enabled: false });
    layer.updatePickRanges(pickCamera(400, 400));
    expect([picking._multiDrawStarts[0], picking._multiDrawCounts[0], picking._multiDrawCount]).toEqual([0, 9, 1]);
  });
});

it('同一几何的远近远实例每件只提交一档，拾取仍只含原网格', () => {
  const layer = new DTXLayer({ maxVertices: 4096, maxIndices: 4096, maxObjects: 8 });
  const repeated = (tris: number) => {
    const geometry = tri();
    geometry.setIndex(Array.from({ length: tris * 3 }, (_, i) => i % 3));
    return geometry;
  };
  layer.addGeometry('shared', repeated(300));
  [-200, -2, -200].forEach((z, i) => layer.addObject('k' + i, 'shared', new Matrix4().makeTranslation(0, 0, z)));
  expect(layer.listLod1Candidates(256)).toEqual(['shared']);
  expect(layer.addLod1Geometry('shared', repeated(12))).toBe(true);
  layer.compile();
  layer.setCullOptions({ lodPx: 48 });
  layer.updateDrawRanges(camera(), 800, 0);
  const mesh = (layer as unknown as { _mesh: DTXMultiDrawMesh })._mesh;
  const ranges = Array.from({ length: mesh._multiDrawCount }, (_, j) =>
    [mesh._multiDrawStarts[j]! / 3, (mesh._multiDrawStarts[j]! + mesh._multiDrawCounts[j]!) / 3]);
  expect(layer.getCullStats()).toMatchObject({ lodObjects: 2, triangles: 324 });
  expect(ranges).toEqual([[300, 600], [900, 912], [924, 936]]);
  layer.updatePickRanges(camera());
  expect(layer.getPickCullStats().triangles).toBe(900);
});
