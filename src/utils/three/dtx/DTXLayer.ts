/**
 * DTXLayer - Data Texture Layer
 *
 * 借鉴 xeokit 的 DTX 架构，将所有几何体和实例数据打包到 GPU 纹理中，
 * 通过 gl_VertexID + texelFetch 实现单次 draw call 渲染全场景。
 *
 * 核心优化目标：
 *   - 269 个 InstancedMesh2 → 1 个 DTXLayer
 *   - 269 次 draw call → 1-3 次 draw call
 *   - setProgram 开销从 90-165ms 降至 < 5ms
 *
 * @see docs/渲染引擎/DTX数据纹理层技术方案.md
 */

import {
  AmbientLight,
  BufferAttribute,
  BufferGeometry,
  Color,
  CubeTexture,
  DataTexture,
  DirectionalLight,
  FloatType,
  Matrix4,
  Mesh,
  NearestFilter,
  RGBAFormat,
  RGBAIntegerFormat,
  RedIntegerFormat,
  Ray,
  Scene,
  UnsignedByteType,
  UnsignedIntType,
  Vector3,
  WebGLRenderer,
  Box3,
  Sphere,
  Camera,
  Triangle,
  Vector2,
  Vector4
} from 'three';

import {
  createDrawRangeView,
  drawRangeViewFromCamera,
  selectDrawRanges,
  type DrawRangeView
} from './culling/drawRangeSelector';
import { DTXGeometry } from './DTXGeometry';
import { DTXMaterial } from './DTXMaterial';
import { DTXMultiDrawMesh, type DTXDrawRangeBuffers } from './DTXMultiDrawMesh';
import { DTXPickingMaterial } from './DTXPickingMaterial';

import type { SglSceneLightParams } from '@/viewer/e3dLook/sglLookMaterial';

/**
 * DataTexture 背后的类型化数组。@types/three 0.162 把 `image.data` 声明成 Uint8ClampedArray，
 * 运行时就是构造时传进去的那个数组（Float32Array / Uint8Array / Uint32Array），调用方自己指定。
 */
function textureData<T>(texture: DataTexture): T {
  return texture.image.data as unknown as T;
}

// ========== 类型定义 ==========

/**
 * 几何体句柄 - 添加几何体后返回
 */
export type GeometryHandle = {
  geoHash: string;
  vertexBase: number;
  vertexCount: number;
  indexBase: number;
  indexCount: number;
}

/**
 * 对象句柄 - 添加对象后返回
 */
export type ObjectHandle = {
  objectId: string;
  objectIndex: number;
  geoHash: string;
}

/**
 * DTX 对象内部数据
 */
type DTXObject = {
  objectId: string;
  geoHash: string;
  objectIndex: number;
  vertexBase: number;
  indexOffset: number;
  indexCount: number;
  /** 材质调色板索引 */
  materialIndex: number;
  /** 是否使用独立颜色覆盖 */
  hasColorOverride: boolean;
  /** 独立颜色覆盖值 */
  colorOverride: Color;
  opacity: number;
  visible: boolean;
  selected: boolean;
  highlighted: boolean;
  /** 包围盒 (局部) */
  boundingBox: Box3;
  /** 图元偏移 (用于 shader 定位对象属性) */
  primitiveOffset: number;
}

/**
 * PBR 材质参数
 */
export type PBRParams = {
  metalness?: number;
  roughness?: number;
  opacity?: number;
}

export type MaterialParams = {
  color?: Color;
} & PBRParams

/**
 * 材质调色板条目
 */
export type MaterialPaletteEntry = {
  color: Color;
  metalness: number;
  roughness: number;
  opacity: number;
}

/**
 * 材质调色板配置
 */
export type MaterialPaletteConfig = {
  /** 最大材质数量 (默认 256) */
  maxMaterials?: number;
}

/**
 * DTXLayer 配置选项
 */
export type DTXLayerOptions = {
  /** 预估的最大顶点数 */
  maxVertices?: number;
  /** 预估的最大索引数 */
  maxIndices?: number;
  /** 预估的最大对象数 */
  maxObjects?: number;
  /** 是否启用调试模式 */
  debug?: boolean;
  /** 可选：renderer 引用（用于后续扩展，如曝光等） */
  renderer?: WebGLRenderer;
}

// ========== 常量 ==========

function arraysEqual16(a: Float64Array, b: Float64Array): boolean {
  for (let i = 0; i < 16; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** 构件所属渲染通道：与 DTXMaterial 片元着色器的 renderPass 丢弃判据一致（alphaCutoff 0.999、全透明 0.001） */
export const DTX_PASS_OPAQUE = 0;
export const DTX_PASS_TRANSPARENT = 1;
/** 两条通道都不画（a ≤ 0.001） */
export const DTX_PASS_NONE = 2;
type DtxRenderPass = typeof DTX_PASS_OPAQUE | typeof DTX_PASS_TRANSPARENT;

/** `alpha = opacity × opacityScale` */
export function dtxRenderPassOf(alpha: number): number {
  if (alpha >= 0.999) return DTX_PASS_OPAQUE;
  if (alpha > 0.001) return DTX_PASS_TRANSPARENT;
  return DTX_PASS_NONE;
}

type DrawRangeCacheKey = {
  view: Float64Array;
  scale: number;
  visibilityRevision: number;
  passRevision: number;
  minPx: number;
  lodPx: number;
  valid: boolean;
};

function createDrawRangeCacheKey(): DrawRangeCacheKey {
  return { view: new Float64Array(16), scale: Number.NaN, visibilityRevision: -1, passRevision: -1, minPx: -1, lodPx: -1, valid: false };
}

export type DrawRangePassStats = { segments: number; triangles: number; lodObjects: number; lastSelectMs: number };

function createDrawRangePassStats(): DrawRangePassStats {
  return { segments: 0, triangles: 0, lodObjects: 0, lastSelectMs: 0 };
}

function emptyDrawRanges(): DTXDrawRangeBuffers {
  return { starts: new Int32Array(1), counts: new Int32Array(1), count: 0 };
}

/** 位置纹理宽度 */
const POSITIONS_TEXTURE_WIDTH = 1024;
/** 索引纹理宽度 */
const INDICES_TEXTURE_WIDTH = 8192;
/** 对象纹理宽度 */
const OBJECTS_TEXTURE_WIDTH = 512;
/** 每个对象在颜色/标志纹理中占用的像素数 (从8减少到4) */
const PIXELS_PER_OBJECT = 4;
/** 材质调色板最大容量 */
const MAX_MATERIAL_PALETTE_SIZE = 256;
/** colorsAndFlags pixel0.g 覆盖标志位：bit0=颜色覆盖，bit1=透明度覆盖（调色板满 256 种时的独立回退） */
const OVERRIDE_FLAG_COLOR = 1;
const OVERRIDE_FLAG_OPACITY = 2;

function encodeOpacityByte(opacity: number): number {
  const clamped = Math.min(1, Math.max(0, opacity));
  if (clamped >= 0.999) return 255;
  if (clamped <= 0.001) return 0;
  return Math.min(254, Math.max(1, Math.round(clamped * 255)));
}

function opacityNeedsOverride(paletteOpacity: number, targetOpacity: number): boolean {
  return dtxRenderPassOf(paletteOpacity) !== dtxRenderPassOf(targetOpacity)
    || Math.abs(paletteOpacity - targetOpacity) > 0.01;
}

// ========== DTXLayer 类 ==========

/**
 * DTXLayer - 数据纹理层
 *
 * 核心职责：
 * 1. 收集所有几何体数据（positions, indices, normals）
 * 2. 收集所有对象数据（matrices, colors, flags, pbr）
 * 3. 将数据打包到 GPU 纹理
 * 4. 提供单次 draw call 渲染
 */
export class DTXLayer {
  // ========== 几何数据纹理 ==========

  /** 顶点位置纹理 (RGBA32F - Float32 位置) */
  private _positionsTexture: DataTexture | null = null;
  /** 索引纹理 (R32UI) */
  private _indicesTexture: DataTexture | null = null;
  /** 法线纹理 (RGB8) */
  private _normalsTexture: DataTexture | null = null;

  // ========== 实例数据纹理 ==========

  /** 变换矩阵纹理 (RGBA32F, 4行/对象) */
  private _matricesTexture: DataTexture | null = null;
  /** 颜色和标志纹理 (RGBA8UI, 4像素/对象) */
  private _colorsAndFlagsTexture: DataTexture | null = null;
  /** 图元到对象映射纹理 (R32UI, 每图元 1 像素；第 31 位 = 这是粗网格区的图元) */
  private _primitiveToObjectTexture: DataTexture | null = null;
  /** 粗网格区段纹理 (RGBA32UI, 1 像素/对象: primitiveOffset, vertexBase, indexOffset, 0) */
  private _lodTexture: DataTexture | null = null;
  /** 材质调色板纹理 (RGBA32F, 每材质2行: row0=color+metalness, row1=roughness+opacity+padding) */
  private _materialPaletteTexture: DataTexture | null = null;
  /** 颜色覆盖纹理 (RGBA8, 用于独立颜色覆盖) */
  private _colorOverrideTexture: DataTexture | null = null;

  // ========== 几何数据缓冲区 ==========

  /** 顶点位置数据 (Float32, 原始未量化) */
  private _positionsBuffer: Float32Array;
  /** 索引数据 */
  private _indicesBuffer: Uint32Array;
  /** 法线数据 */
  private _normalsBuffer: Float32Array;

  // ========== 实例数据缓冲区 ==========

  /** 矩阵数据 (每对象 16 floats) */
  private _matricesBuffer: Float32Array;
  /** 颜色和标志数据 (每对象 16 bytes = 4 pixels * 4 channels) */
  private _colorsAndFlagsBuffer: Uint8Array;
  /** 颜色覆盖缓冲区 (每对象 4 bytes = RGBA) */
  private _colorOverrideBuffer: Uint8Array;

  // ========== 材质调色板 ==========

  /** 材质调色板: key -> index */
  private _materialPalette = new Map<string, number>();
  /** 材质调色板数据 (每材质 8 floats: r,g,b,metalness,roughness,opacity,0,0) */
  private _materialPaletteBuffer: Float32Array;
  /** 当前材质数量 */
  private _materialCount = 0;
  /** 调色板满告警只打一次，避免 10 万构件 demo 等场景刷屏 */
  private _paletteFullWarned = false;

  // ========== 几何注册表 ==========

  /** 几何体映射: geoHash -> GeometryHandle */
  private _geometries = new Map<string, GeometryHandle>();
  /** Outline 几何体缓存（LRU），避免反复从缓冲区拷贝 */
  private _outlineGeometryCache = new Map<string, BufferGeometry>();
  private _outlineGeometryCacheLimit = 128;
  /** 显示用粗网格（L1）：geoHash -> 句柄 + 追加时那份原网格的 vertexBase（替换后的旧构件不会误用新粗网格） */
  private _lod1Geometries = new Map<string, { handle: GeometryHandle; l0VertexBase: number }>();
  /** 已记录过的无效 outline 几何，避免控制台刷屏 */
  private _invalidOutlineGeoHashes = new Set<string>();
  /** 当前顶点偏移 */
  private _currentVertexOffset = 0;
  /** 当前索引偏移 (对应几何体池) */
  private _currentIndexOffset = 0;
  /** 绘制索引计数 (用于计算全局 primitiveOffset) */
  private _drawIndexCount = 0;
  /** 绘制图元计数 (triangle 数，用于计算 primitiveOffset) */
  private _drawTriangleCount = 0;

  // ========== 对象注册表 ==========

  /** 对象映射: objectId -> DTXObject */
  private _objects = new Map<string, DTXObject>();
  /** 对象索引数组 (用于快速按索引查找) */
  private _objectsArray: DTXObject[] = [];
  /** 当前对象数量 */
  private _objectCount = 0;
  /** 预分配容量上限 */
  private _maxVertices = 0;
  private _maxIndices = 0;
  private _maxObjects = 0;
  /** 对象可见性/结构变更版本（用于上层按需同步边线等派生视图） */
  private _visibilityRevision = 0;

  // ========== 渲染相关 ==========

  /** Three.js 材质（不透明通道） */
  private _material: DTXMaterial | null = null;
  /** Three.js 材质（透明通道） */
  private _transparentMaterial: DTXMaterial | null = null;
  /** Three.js 几何体 */
  private _geometry: DTXGeometry | null = null;
  /** Three.js 网格（不透明通道） */
  private _mesh: DTXMultiDrawMesh | null = null;
  /** Three.js 网格（透明通道） */
  private _transparentMesh: DTXMultiDrawMesh | null = null;
  /** GPU Picking 材质 */
  private _pickingMaterial: DTXPickingMaterial | null = null;
  /** GPU Picking 网格（按拾取相机的窄视锥选段） */
  private _pickingMesh: DTXMultiDrawMesh | null = null;
  /** WebGL 渲染器引用 */
  private _renderer: WebGLRenderer | null = null;
  /** 场景引用 */
  private _scene: Scene | null = null;

  // ========== 灯光缓存（避免每帧 traverse 大场景树） ==========

  private _cachedAmbientLights: AmbientLight[] = [];
  private _cachedDirectionalLights: DirectionalLight[] = [];
  private _lightingCacheDirty = true;

  private _tmpLightPos0 = new Vector3();
  private _tmpTargetPos0 = new Vector3();
  private _tmpLightPos1 = new Vector3();
  private _tmpTargetPos1 = new Vector3();
  private _tmpDir0 = new Vector3(1, 1, 1).normalize();
  private _tmpDir1 = new Vector3(-1, 0.4, -1).normalize();
  private _tmpColor0 = new Color(1, 1, 1);
  private _tmpColor1 = new Color(0, 0, 0);

  // ========== 元数据 ==========

  /** 总顶点数 */
  private _totalVertices = 0;
  /** 总索引数 */
  private _totalIndices = 0;
  /** 总对象数 */
  private _totalObjects = 0;
  /** 是否已编译 */
  private _compiled = false;
  /** 调试模式 */
  private _debug = false;
  /** AABB 不一致回退计数 */
  private _aabbFallbackCount = 0;
  private _aabbFallbackSamples: { objectId: string; sizeRatio: number; centerDistance: number }[] = [];

  /** 全局模型变换（用于整体旋转/平移，默认 identity） */
  private _globalModelMatrix: Matrix4 = new Matrix4();

  // ========== 按构件选段绘制 ==========

  /** 不透明 / 透明通道各一张段表（下标 = DTX_PASS_*）；compile 后默认一段画全部 */
  private _passRanges: [DTXDrawRangeBuffers, DTXDrawRangeBuffers] = [emptyDrawRanges(), emptyDrawRanges()];
  /** 每构件所属通道（DTX_PASS_*），和片元着色器的 renderPass 判据一致；按 _passRevision 懒重建 */
  private _passFlags: Uint8Array = new Uint8Array(0);
  /** 透明度 / opacityScale / 对象表变化时递增 */
  private _passRevision = 0;
  private _passFlagsRevision = -1;
  /** 每构件世界包围球（cx, cy, cz, r，含全局矩阵）；r < 0 表示总是画 */
  private _objSpheres: Float32Array = new Float32Array(0);
  private _objTriStart: Uint32Array = new Uint32Array(0);
  private _objTriCount: Uint32Array = new Uint32Array(0);
  private _objSpheresDirty = true;
  /** 每构件粗网格区段（compile 时排在全部原网格三角形之后）；count = 0 表示没有粗网格 */
  private _objLodStart: Uint32Array = new Uint32Array(0);
  private _objLodCount: Uint32Array = new Uint32Array(0);
  /** 每构件上一次是否画的粗网格（滞回用） */
  private _objLodState: Uint8Array = new Uint8Array(0);
  private _lodTriangleCount = 0;
  /** compile 时的原网格顶点数（编译后再 addObject 而未 recompile 时，_drawIndexCount 会超出 GPU 侧几何） */
  private _compiledDrawIndexCount = 0;
  private _lodObjectCount = 0;
  private _cullEnabled = true;
  private _cullMinPx = 0;
  /** 投影直径小于它（px）且有粗网格的构件改画粗网格；0 = 不用 */
  private _cullLodPx = 0;
  private _multiDrawSupported: boolean | null = null;
  /** 每张段表上一次选段的输入快照（相机、像素换算、可见性 / 通道修订、阈值）与结果统计 */
  private _cullKeys: [DrawRangeCacheKey, DrawRangeCacheKey] = [createDrawRangeCacheKey(), createDrawRangeCacheKey()];
  private _cullStatsByPass: [DrawRangePassStats, DrawRangePassStats] = [createDrawRangePassStats(), createDrawRangePassStats()];
  private _cullView: DrawRangeView = createDrawRangeView();
  private _cullSelectCount = 0;
  /** 拾取网格的段表：只按视锥和可见性裁，不裁小构件、不分通道、不用粗网格 */
  private _pickRanges: DTXDrawRangeBuffers = emptyDrawRanges();
  private _pickKey: DrawRangeCacheKey = createDrawRangeCacheKey();
  private _pickStats: DrawRangePassStats = createDrawRangePassStats();

  // ========== 包围盒 ==========

  private _boundingBox: Box3 = new Box3();
  /** 场景世界包围盒 (用于对外暴露) */
  private _sceneBoundingBox: Box3 = new Box3();
  /** 几何体局部包围盒缓存 */
  private _geometryLocalBBoxes = new Map<string, Box3>();

  // ========== 构造函数 ==========

  constructor(options: DTXLayerOptions = {}) {
    const maxVertices = options.maxVertices || 1000000;
    const maxIndices = options.maxIndices || 3000000;
    const maxObjects = options.maxObjects || 100000;
    this._debug = options.debug || false;
    this._renderer = options.renderer ?? null;
    this._maxVertices = maxVertices;
    this._maxIndices = maxIndices;
    this._maxObjects = maxObjects;

    // 预分配几何数据缓冲区
    this._positionsBuffer = new Float32Array(maxVertices * 3);
    this._indicesBuffer = new Uint32Array(maxIndices);
    this._normalsBuffer = new Float32Array(maxVertices * 3);

    // 预分配实例数据缓冲区
    this._matricesBuffer = new Float32Array(maxObjects * 16);
    this._colorsAndFlagsBuffer = new Uint8Array(maxObjects * 16); // 4 pixels * 4 channels
    this._colorOverrideBuffer = new Uint8Array(maxObjects * 4); // RGBA per object

    // 预分配材质调色板 (每材质 8 floats = 2 pixels of RGBA32F)
    this._materialPaletteBuffer = new Float32Array(MAX_MATERIAL_PALETTE_SIZE * 8);

    if (this._debug) {
      console.log('🏗️ DTXLayer 初始化:', {
        maxVertices,
        maxIndices,
        maxObjects,
        estimatedMemory: `${((maxVertices * 3 * 4 + maxIndices * 4 + maxObjects * (16 * 4 + 32)) / 1024 / 1024).toFixed(2)} MB`
      });
    }
  }

  // ========== 几何体管理 ==========

  /**
   * 添加几何体定义
   * @param geoHash 几何体唯一标识
   * @param geometry Three.js BufferGeometry
   * @returns 几何体句柄
   */
  addGeometry(geoHash: string, geometry: BufferGeometry): GeometryHandle {
    // 检查是否已存在
    if (this._geometries.has(geoHash)) {
      return this._geometries.get(geoHash)!;
    }

    const handle = this._appendGeometryData(geoHash, geometry);
    const { vertexBase, vertexCount } = handle;

    // 计算并缓存几何体局部包围盒（用于对象 world bbox、诊断等）
    const localBBox = new Box3();
    for (let i = 0; i < vertexCount; i++) {
      localBBox.expandByPoint(new Vector3(
        this._positionsBuffer[(vertexBase + i) * 3],
        this._positionsBuffer[(vertexBase + i) * 3 + 1],
        this._positionsBuffer[(vertexBase + i) * 3 + 2]
      ));
    }
    this._geometryLocalBBoxes.set(geoHash, localBBox);

    this._geometries.set(geoHash, handle);

    return handle;
  }

  /**
   * 给已登记的几何追加一份显示用粗网格（L1）。只进位置 / 索引缓冲，不进几何注册表：拾取、描边、测量
   * 读到的仍是原网格。下次 compile 时，引用这份原网格的构件在屏幕上小于 `lodPx` 就改画粗网格。
   * 原网格没登记、已经有粗网格、或这份网格的索引数不少于原网格时返回 false。后一种是旧后端
   * 不认 `?lod=`、把原网格原样返回的情况：收进来等于同一份网格存两遍。
   */
  addLod1Geometry(geoHash: string, geometry: BufferGeometry): boolean {
    const l0 = this._geometries.get(geoHash);
    if (!l0 || this._lod1Geometries.has(geoHash)) return false;
    const indexAttr = geometry.getIndex();
    const coarseIndexCount = indexAttr
      ? indexAttr.count
      : (geometry.getAttribute('position')?.count ?? 0);
    if (!coarseIndexCount || coarseIndexCount >= l0.indexCount) return false;
    const handle = this._appendGeometryData(geoHash, geometry);
    this._lod1Geometries.set(geoHash, { handle, l0VertexBase: l0.vertexBase });
    return true;
  }

  hasLod1Geometry(geoHash: string): boolean {
    return this._lod1Geometries.has(geoHash);
  }

  private readonly _lodInvalidated = new Set<(key?: string) => void>();
  private _lodDisposed = false;

  canUseLod1(): boolean {
    return !this._lodDisposed && this._multiDrawSupported !== false;
  }

  lodOriginal(key: string): Readonly<GeometryHandle> | undefined {
    return this._geometries.get(key);
  }

  onLodInvalidated(listener: (key?: string) => void): () => void {
    this._lodInvalidated.add(listener);
    return () => this._lodInvalidated.delete(listener);
  }

  /** 原网格三角形数不少于 `minTriangles`、还没有粗网格、且有构件在用的几何 */
  listLod1Candidates(minTriangles: number): string[] {
    const scores = new Map<string, number>();
    // 拾取会临时改写 _cullView，优先级只使用主绘制已经发布的矩阵。
    const view = this._objSpheresDirty ? undefined : this._cullKeys.find(k => k.valid)?.view;
    for (const [i, obj] of this._objectsArray.entries()) {
      const key = obj.geoHash;
      const handle = this._geometries.get(key);
      if (!handle || handle.vertexBase !== obj.vertexBase || this._lod1Geometries.has(key)
        || handle.indexCount < minTriangles * 3) continue;
      let visible = !!this._colorsAndFlagsBuffer[i * 16 + 2];
      if (visible && view) {
        const x = this._objSpheres[i * 4]!;
        const y = this._objSpheres[i * 4 + 1]!;
        const z = this._objSpheres[i * 4 + 2]!;
        const w = x * view[3]! + y * view[7]! + z * view[11]! + view[15]!;
        const depth = x * view[2]! + y * view[6]! + z * view[10]! + view[14]!;
        visible = w > 0 && Math.abs(depth) <= w && Math.abs(x * view[0]! + y * view[4]! + z * view[8]! + view[12]!) <= w
          && Math.abs(x * view[1]! + y * view[5]! + z * view[9]! + view[13]!) <= w;
      }
      scores.set(key, (scores.get(key) ?? 0) + (visible ? handle.indexCount : 0));
    }
    return [...scores.keys()].sort((a, b) => scores.get(b)! - scores.get(a)!);
  }

  /** 把几何的顶点 / 法线 / 索引追加进缓冲，返回句柄（不登记） */
  private _appendGeometryData(geoHash: string, geometry: BufferGeometry): GeometryHandle {
    // 获取顶点数据
    const positionAttr = geometry.getAttribute('position');
    let normalAttr = geometry.getAttribute('normal');
    const indexAttr = geometry.getIndex();

    if (!positionAttr) {
      throw new Error(`几何体 ${geoHash} 缺少 position 属性`);
    }

    const vertexCount = positionAttr.count;
    const vertexBase = this._currentVertexOffset;
    this._ensureVertexCapacity(vertexBase + vertexCount);

    // 复制顶点位置
    for (let i = 0; i < vertexCount; i++) {
      const dstOffset = (vertexBase + i) * 3;
      this._positionsBuffer[dstOffset] = positionAttr.getX(i);
      this._positionsBuffer[dstOffset + 1] = positionAttr.getY(i);
      this._positionsBuffer[dstOffset + 2] = positionAttr.getZ(i);
    }

    // 复制法线（若缺失则尝试生成，避免“只有底色/无光照”的观感）
    if (!normalAttr) {
      if (this._debug) {
        console.warn(`⚠️ 几何体 ${geoHash} 缺少 normal 属性，尝试 computeVertexNormals() 生成`);
      }
      geometry.computeVertexNormals();
      normalAttr = geometry.getAttribute('normal');
    }

    if (normalAttr) {
      for (let i = 0; i < vertexCount; i++) {
        const dstOffset = (vertexBase + i) * 3;
        this._normalsBuffer[dstOffset] = normalAttr.getX(i);
        this._normalsBuffer[dstOffset + 1] = normalAttr.getY(i);
        this._normalsBuffer[dstOffset + 2] = normalAttr.getZ(i);
      }
    } else if (this._debug) {
      console.warn(`⚠️ 几何体 ${geoHash} 仍无法获取 normal（将导致光照缺失）`);
    }

    // 复制索引
    let indexCount = 0;
    const indexBase = this._currentIndexOffset;

    if (indexAttr) {
      indexCount = indexAttr.count;
      this._ensureIndexCapacity(indexBase + indexCount);
      let maxIndex = 0;
      let minIndex = Number.POSITIVE_INFINITY;
      for (let i = 0; i < indexCount; i++) {
        // 注意：indicesTexture 存储的是“局部索引”（相对于本几何体的 position），
        // shader 里会使用 vertexBase 做二次偏移得到全局顶点索引。
        const idx = indexAttr.getX(i);
        this._indicesBuffer[indexBase + i] = idx;
        if (this._debug) {
          if (idx > maxIndex) maxIndex = idx;
          if (idx < minIndex) minIndex = idx;
        }
      }

      if (this._debug) {
        // 正常情况下：0 <= index <= vertexCount-1
        if (minIndex < 0 || maxIndex >= vertexCount) {
          console.warn(`⚠️ 几何体 ${geoHash} 的索引疑似不是局部索引（可能已包含顶点偏移）`, {
            vertexCount,
            minIndex,
            maxIndex
          });
        }
      }
    } else {
      // 非索引几何体，生成顺序索引
      indexCount = vertexCount;
      this._ensureIndexCapacity(indexBase + indexCount);
      for (let i = 0; i < indexCount; i++) {
        this._indicesBuffer[indexBase + i] = i;
      }
    }

    // 更新偏移
    this._currentVertexOffset += vertexCount;
    this._currentIndexOffset += indexCount;

    return {
      geoHash,
      vertexBase,
      vertexCount,
      indexBase,
      indexCount
    };
  }

  /**
   * 为相同 geoHash 追加新几何并更新注册表。旧对象仍引用旧 handle，调用方可先将其隐藏；
   * 后续新增对象会使用新 handle，适合显式重新生成后的热替换。
   */
  replaceGeometry(geoHash: string, geometry: BufferGeometry): GeometryHandle {
    // 内容没变（重载时同一个网格又取了一遍）：留着原来那一份，不往缓冲里再追加一遍（2026-11-11；原来每重载一次，
    // 顶点 / 索引缓冲就多出一整份，只增不减）。粗网格也跟着留下，不用重新补。
    const existing = this._geometries.get(geoHash);
    if (existing && this._hasSameGeometryData(existing, geometry)) return existing;
    this._geometries.delete(geoHash);
    // 粗网格跟着旧的原网格走；新原网格的粗网格由调用方重新补
    this._lod1Geometries.delete(geoHash);
    for (const notify of this._lodInvalidated) notify(geoHash);
    return this.addGeometry(geoHash, geometry);
  }

  /** 这份几何和缓冲里登记的那一份是不是逐位相同：顶点、索引；带法线的连法线一起比（不带的由顶点和索引算出来，不用比） */
  private _hasSameGeometryData(handle: GeometryHandle, geometry: BufferGeometry): boolean {
    const positionAttr = geometry.getAttribute('position');
    if (!positionAttr || positionAttr.count !== handle.vertexCount) return false;
    const indexAttr = geometry.getIndex();
    if ((indexAttr ? indexAttr.count : positionAttr.count) !== handle.indexCount) return false;
    const { vertexBase, vertexCount, indexBase, indexCount } = handle;
    const positions = this._positionsBuffer;
    for (let i = 0; i < vertexCount; i++) {
      const offset = (vertexBase + i) * 3;
      if (
        positions[offset] !== positionAttr.getX(i)
        || positions[offset + 1] !== positionAttr.getY(i)
        || positions[offset + 2] !== positionAttr.getZ(i)
      ) return false;
    }
    const indices = this._indicesBuffer;
    for (let i = 0; i < indexCount; i++) {
      // 不带索引的几何在缓冲里存的是顺序索引
      if (indices[indexBase + i] !== (indexAttr ? indexAttr.getX(i) : i)) return false;
    }
    const normalAttr = geometry.getAttribute('normal');
    if (normalAttr) {
      const normals = this._normalsBuffer;
      for (let i = 0; i < vertexCount; i++) {
        const offset = (vertexBase + i) * 3;
        if (
          normals[offset] !== normalAttr.getX(i)
          || normals[offset + 1] !== normalAttr.getY(i)
          || normals[offset + 2] !== normalAttr.getZ(i)
        ) return false;
      }
    }
    return true;
  }

  // ========== 对象管理 ==========

  /**
   * 尝试获取或创建材质调色板条目；调色板已满且无命中时返回 null（调用方保留原材质并走透明度覆盖通道）。
   */
  private _tryGetOrCreateMaterialIndex(
    color: Color,
    metalness: number,
    roughness: number,
    opacity: number,
  ): number | null {
    // 生成材质键 (颜色精度降低到 0-255，PBR 精度降低到 0-100)
    const r = Math.floor(color.r * 255);
    const g = Math.floor(color.g * 255);
    const b = Math.floor(color.b * 255);
    const m = Math.floor(metalness * 100);
    const rg = Math.floor(roughness * 100);
    const a = Math.floor(opacity * 100);
    const key = `${r}_${g}_${b}_${m}_${rg}_${a}`;

    if (this._materialPalette.has(key)) {
      return this._materialPalette.get(key)!;
    }

    if (this._materialCount >= MAX_MATERIAL_PALETTE_SIZE) {
      return null;
    }

    const index = this._materialCount;

    // 存储到调色板缓冲区 (每材质 8 floats)
    const offset = index * 8;
    this._materialPaletteBuffer[offset + 0] = color.r;
    this._materialPaletteBuffer[offset + 1] = color.g;
    this._materialPaletteBuffer[offset + 2] = color.b;
    this._materialPaletteBuffer[offset + 3] = metalness;
    this._materialPaletteBuffer[offset + 4] = roughness;
    this._materialPaletteBuffer[offset + 5] = opacity;
    this._materialPaletteBuffer[offset + 6] = 0;
    this._materialPaletteBuffer[offset + 7] = 0;

    this._materialPalette.set(key, index);
    this._materialCount++;

    if (this._debug && this._materialCount % 10 === 0) {
      console.log(`🎨 材质调色板: ${this._materialCount} 种材质`);
    }

    return index;
  }

  /**
   * 获取或创建材质调色板条目
   * @param color 颜色
   * @param metalness 金属度
   * @param roughness 粗糙度
   * @returns 材质索引
   */
  private _getOrCreateMaterialIndex(color: Color, metalness: number, roughness: number, opacity: number): number {
    const index = this._tryGetOrCreateMaterialIndex(color, metalness, roughness, opacity);
    if (index !== null) return index;

    if (!this._paletteFullWarned) {
      this._paletteFullWarned = true;
      console.warn(`⚠️ 材质调色板已满 (${MAX_MATERIAL_PALETTE_SIZE})，复用最后一个材质`);
    }
    return MAX_MATERIAL_PALETTE_SIZE - 1;
  }

  private _ensureVertexCapacity(requiredVertices: number): void {
    if (requiredVertices <= this._maxVertices) return;
    const nextMax = Math.max(requiredVertices, Math.ceil(Math.max(1, this._maxVertices) * 1.5));

    const nextPositions = new Float32Array(nextMax * 3);
    nextPositions.set(this._positionsBuffer.subarray(0, this._currentVertexOffset * 3));
    this._positionsBuffer = nextPositions;

    const nextNormals = new Float32Array(nextMax * 3);
    nextNormals.set(this._normalsBuffer.subarray(0, this._currentVertexOffset * 3));
    this._normalsBuffer = nextNormals;

    this._maxVertices = nextMax;
    if (this._debug) {
      console.warn(`DTXLayer 顶点容量扩展到 ${nextMax}`);
    }
  }

  private _ensureIndexCapacity(requiredIndices: number): void {
    if (requiredIndices <= this._maxIndices) return;
    const nextMax = Math.max(requiredIndices, Math.ceil(Math.max(1, this._maxIndices) * 1.5));

    const nextIndices = new Uint32Array(nextMax);
    nextIndices.set(this._indicesBuffer.subarray(0, this._currentIndexOffset));
    this._indicesBuffer = nextIndices;

    this._maxIndices = nextMax;
    if (this._debug) {
      console.warn(`DTXLayer 索引容量扩展到 ${nextMax}`);
    }
  }

  private _ensureObjectCapacity(requiredObjects: number): void {
    if (requiredObjects <= this._maxObjects) return;
    const nextMax = Math.max(requiredObjects, Math.ceil(Math.max(1, this._maxObjects) * 1.5));

    const nextMatrices = new Float32Array(nextMax * 16);
    nextMatrices.set(this._matricesBuffer.subarray(0, this._objectCount * 16));
    this._matricesBuffer = nextMatrices;

    const nextColorsAndFlags = new Uint8Array(nextMax * 16);
    nextColorsAndFlags.set(this._colorsAndFlagsBuffer.subarray(0, this._objectCount * 16));
    this._colorsAndFlagsBuffer = nextColorsAndFlags;

    const nextColorOverride = new Uint8Array(nextMax * 4);
    nextColorOverride.set(this._colorOverrideBuffer.subarray(0, this._objectCount * 4));
    this._colorOverrideBuffer = nextColorOverride;

    this._maxObjects = nextMax;
    if (this._debug) {
      console.warn(`DTXLayer 对象容量扩展到 ${nextMax}`);
    }
  }

  /**
   * 添加对象实例
   * @param objectId 对象唯一标识
   * @param geoHash 引用的几何体哈希
   * @param matrix 变换矩阵
   * @param color 颜色
   * @param pbr PBR 参数
   * @param precomputedAabb 预计算的世界空间包围盒（可选，如果提供则跳过计算）
   * @returns 对象句柄
   */
  addObject(
    objectId: string,
    geoHash: string,
    matrix: Matrix4,
    color: Color = new Color(0xffffff),
    pbr: PBRParams = {},
    precomputedAabb?: { min: number[]; max: number[] } | null
  ): ObjectHandle {
    const geoHandle = this._geometries.get(geoHash);
    if (!geoHandle) {
      throw new Error(`未找到几何体 ${geoHash}，请先调用 addGeometry`);
    }

    const objectIndex = this._objectCount;
    this._ensureObjectCapacity(objectIndex + 1);
    const metalness = pbr.metalness ?? 0.5;
    const roughness = pbr.roughness ?? 0.5;
    const opacity = Math.min(1, Math.max(0, pbr.opacity ?? 1));

    // 获取或创建材质调色板索引
    const materialIndex = this._getOrCreateMaterialIndex(color, metalness, roughness, opacity);

    const triangleCount = Math.floor(geoHandle.indexCount / 3);
    const primitiveOffset = this._drawTriangleCount;
    const drawIndexCount = triangleCount * 3;

    // 创建对象数据
    const obj: DTXObject = {
      objectId,
      geoHash,
      objectIndex,
      vertexBase: geoHandle.vertexBase,
      indexOffset: geoHandle.indexBase,
      indexCount: drawIndexCount,
      materialIndex,
      hasColorOverride: false,
      colorOverride: new Color(0xffffff),
      opacity,
      visible: true,
      selected: false,
      highlighted: false,
      boundingBox: new Box3(), // 后面计算
      primitiveOffset
    };

    // 存储矩阵数据
    matrix.toArray(this._matricesBuffer, objectIndex * 16);

    obj.boundingBox.copy(this._resolveObjectBoundingBox(geoHandle, matrix, precomputedAabb, objectId));
    this._sceneBoundingBox.union(obj.boundingBox);

    // 存储颜色/标志数据 (4 pixels * 4 channels = 16 bytes)
    const flagsOffset = objectIndex * 16;

    // pixel 0: [materialIndex, overrideFlags (bit0=color, bit1=opacity), visible, selected]
    const paletteOpacity = this._materialPaletteBuffer[materialIndex * 8 + 5]!;
    const useOpacityOverride = opacityNeedsOverride(paletteOpacity, opacity);
    this._colorsAndFlagsBuffer[flagsOffset + 0] = materialIndex;
    this._colorsAndFlagsBuffer[flagsOffset + 1] = useOpacityOverride ? OVERRIDE_FLAG_OPACITY : 0;
    this._colorsAndFlagsBuffer[flagsOffset + 2] = 1; // visible = true
    this._colorsAndFlagsBuffer[flagsOffset + 3] = 0; // selected = false

    // pixel 1: primitiveOffset (packed as 4 bytes, triangle index)
    this._packUint32(this._colorsAndFlagsBuffer, flagsOffset + 4, primitiveOffset);

    // pixel 2: vertexBase (packed as 4 bytes)
    this._packUint32(this._colorsAndFlagsBuffer, flagsOffset + 8, geoHandle.vertexBase);

    // pixel 3: indexOffset (packed as 4 bytes)
    this._packUint32(this._colorsAndFlagsBuffer, flagsOffset + 12, geoHandle.indexBase);

    // 初始化颜色覆盖为默认值（a 通道在调色板满时承载逐对象透明度）
    const overrideOffset = objectIndex * 4;
    this._colorOverrideBuffer[overrideOffset + 0] = 255;
    this._colorOverrideBuffer[overrideOffset + 1] = 255;
    this._colorOverrideBuffer[overrideOffset + 2] = 255;
    this._colorOverrideBuffer[overrideOffset + 3] = useOpacityOverride ? encodeOpacityByte(opacity) : 255;

    // 注册对象
    this._objects.set(objectId, obj);
    this._objectsArray.push(obj);
    this._objectCount++;
    this._visibilityRevision++;
    this._passRevision++;

    // 累计 drawIndexCount / drawTriangleCount
    this._drawTriangleCount += triangleCount;
    this._drawIndexCount += drawIndexCount;

    return {
      objectId,
      objectIndex,
      geoHash
    };
  }

  /**
   * 将 Uint32 打包到 Uint8Array (big-endian)
   */
  private _packUint32(buffer: Uint8Array, offset: number, value: number): void {
    buffer[offset + 0] = (value >> 24) & 0xFF;
    buffer[offset + 1] = (value >> 16) & 0xFF;
    buffer[offset + 2] = (value >> 8) & 0xFF;
    buffer[offset + 3] = value & 0xFF;
  }

  // ========== 编译 ==========

  private _bboxPoint = new Vector3();

  /**
   * 计算几何体局部包围盒
   */
  private _computeGeometryLocalBBox(handle: GeometryHandle): Box3 {
    const cached = this._geometryLocalBBoxes.get(handle.geoHash);
    if (cached) return cached;

    const bbox = new Box3();
    const point = this._bboxPoint;
    for (let i = 0; i < handle.vertexCount; i++) {
      const idx = (handle.vertexBase + i) * 3;
      point.set(
        this._positionsBuffer[idx]!,
        this._positionsBuffer[idx + 1]!,
        this._positionsBuffer[idx + 2]!,
      );
      bbox.expandByPoint(point);
    }
    this._geometryLocalBBoxes.set(handle.geoHash, bbox);
    return bbox;
  }

  private _computeDynamicObjectBoundingBox(handle: GeometryHandle, matrix: Matrix4): Box3 {
    return this._computeGeometryLocalBBox(handle).clone().applyMatrix4(matrix);
  }

  /**
   * 服务端 world_aabb 有限、非空、尺寸在 1e-6..1e6 米内时直接用它。
   * 否则才按网格顶点算动态盒。
   */
  private _trustedPrecomputedBox(
    aabb?: { min: number[]; max: number[] } | null,
  ): Box3 | null {
    const min = aabb?.min;
    const max = aabb?.max;
    if (!min || !max || min.length < 3 || max.length < 3) return null;
    for (let axis = 0; axis < 3; axis += 1) {
      const lower = min[axis];
      const upper = max[axis];
      if (typeof lower !== 'number' || typeof upper !== 'number') return null;
      if (!Number.isFinite(lower) || !Number.isFinite(upper) || lower > upper) return null;
    }
    const maxDim = Math.max(max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!);
    if (!(maxDim > 1e-6) || maxDim > 1_000_000) return null;
    return new Box3(new Vector3(min[0], min[1], min[2]), new Vector3(max[0], max[1], max[2]));
  }

  private _resolveObjectBoundingBox(
    handle: GeometryHandle,
    matrix: Matrix4,
    precomputedAabb?: { min: number[]; max: number[] } | null,
    objectId?: string
  ): Box3 {
    const trusted = this._trustedPrecomputedBox(precomputedAabb);
    if (trusted) return trusted;
    if (precomputedAabb?.min && precomputedAabb?.max) {
      this._aabbFallbackCount++;
      if (this._debug && this._aabbFallbackSamples.length < 3) {
        this._aabbFallbackSamples.push({
          objectId: objectId ?? '?',
          sizeRatio: 0,
          centerDistance: 0,
        });
      }
    }
    return this._computeDynamicObjectBoundingBox(handle, matrix);
  }

  /**
   * 编译所有数据到 GPU 纹理
   * 在所有几何体和对象添加完成后调用一次
   */
  compile(): void {
    if (this._compiled) {
      console.warn('⚠️ DTXLayer 已编译，跳过');
      return;
    }

    this._totalVertices = this._currentVertexOffset;
    this._totalIndices = this._currentIndexOffset;
    this._totalObjects = this._objectCount;

    if (this._debug) {
      console.log('🔧 DTXLayer 编译:', {
        totalVertices: this._totalVertices,
        totalIndices: this._totalIndices,
        drawIndexCount: this._drawIndexCount,
        totalObjects: this._totalObjects,
        uniqueGeometries: this._geometries.size,
        uniqueMaterials: this._materialCount,
        sceneBBox: this._sceneBoundingBox
      });
      if (this._aabbFallbackCount > 0) {
        console.warn(
          `⚠️ 预计算 AABB 回退: ${this._aabbFallbackCount}/${this._totalObjects} 个对象使用动态包围盒`,
          { samples: this._aabbFallbackSamples },
        );
      }
    }

    // 2. 创建几何数据纹理
    this._createPositionsTexture();
    this._createIndicesTexture();
    this._createNormalsTexture();

    // 3. 创建实例数据纹理
    this._createMatricesTexture();
    this._createColorsAndFlagsTexture();
    this._createColorOverrideTexture();
    this._createMaterialPaletteTexture();
    this._rebuildLodLayout();
    this._createPrimitiveToObjectTexture();
    this._createLodTexture();

    // 4. 按构件选段的区段表（在建网格之前，网格引用同一份段表）
    this._rebuildCullTables();

    // 5. 创建渲染对象
    this._createRenderObjects();

    this._compiled = true;

    if (this._debug) {
      console.log('✅ DTXLayer 编译完成');
    }
  }

  /**
   * 重新编译（用于增量追加对象后的 GPU 资源重建）
   * - 保留 CPU 侧注册表与缓冲区（geometries/objects/颜色覆盖等）
   * - 释放并重建 GPU DataTexture/材质/网格
   * - 若已 addToScene，则会自动替换场景中的 mesh 引用
   */
  recompile(): void {
    const scene = this._scene;

    if (scene && this._mesh) {
      scene.remove(this._mesh);
    }
    if (scene && this._transparentMesh) {
      scene.remove(this._transparentMesh);
    }

    // 释放旧 GPU 资源
    this._positionsTexture?.dispose();
    this._indicesTexture?.dispose();
    this._normalsTexture?.dispose();
    this._matricesTexture?.dispose();
    this._colorsAndFlagsTexture?.dispose();
    this._primitiveToObjectTexture?.dispose();
    this._lodTexture?.dispose();
    this._materialPaletteTexture?.dispose();
    this._colorOverrideTexture?.dispose();

    this._lodTexture = null;
    this._positionsTexture = null;
    this._indicesTexture = null;
    this._normalsTexture = null;
    this._matricesTexture = null;
    this._colorsAndFlagsTexture = null;
    this._primitiveToObjectTexture = null;
    this._materialPaletteTexture = null;
    this._colorOverrideTexture = null;

    this._geometry?.dispose();
    this._material?.dispose();
    this._transparentMaterial?.dispose();
    this._pickingMaterial?.dispose();

    this._geometry = null;
    this._material = null;
    this._transparentMaterial = null;
    this._mesh = null;
    this._transparentMesh = null;
    this._pickingMaterial = null;
    this._pickingMesh = null;

    this._compiled = false;

    // 重新创建纹理与 mesh
    this.compile();

    if (scene) {
      this._scene = scene;
      this._lightingCacheDirty = true;
      if (this._mesh) {
        scene.add(this._mesh);
      }
      if (this._transparentMesh) {
        scene.add(this._transparentMesh);
      }
    }
  }

  /**
   * 获取场景包围盒（用于外部诊断/视口适配）
   */
  getBoundingBox(): Box3 {
    return this._sceneBoundingBox.clone().applyMatrix4(this._globalModelMatrix);
  }

  /**
   * 设置全局模型变换（影响渲染、包围盒查询与 CPU 射线求交）
   * - 在 compile() 前调用：缓存矩阵，编译时注入材质 uniform
   * - 在 compile() 后调用：同步更新材质 uniform
   */
  setGlobalModelMatrix(matrix: Matrix4): void {
    this._globalModelMatrix.copy(matrix);
    this._markObjectSpheresDirty();

    if (this._material) {
      (this._material.uniforms as any).globalModelMatrix.value = this._globalModelMatrix;
    }
    if (this._transparentMaterial) {
      (this._transparentMaterial.uniforms as any).globalModelMatrix.value = this._globalModelMatrix;
    }
    if (this._pickingMaterial) {
      (this._pickingMaterial.uniforms as any).globalModelMatrix.value = this._globalModelMatrix;
    }
  }

  getGlobalModelMatrix(): Matrix4 {
    return this._globalModelMatrix.clone();
  }

  // ========== SGL（AVEVA E3D sglDx11）口径光照 ==========

  /**
   * 切换两条通道材质的光照模型：true = E3D SGL 公式（docs/rendering/e3d-sgl-look-prototype.md），false = 原 PBR。
   * compile() 之前调用会记住，材质建好后再套上。
   */
  setSglLighting(enabled: boolean, params?: Partial<SglSceneLightParams>): void {
    this._sglLightingEnabled = enabled;
    if (params) this._sglLightParams = { ...this._sglLightParams, ...params };
    this._applySglLighting();
  }

  get sglLightingEnabled(): boolean {
    return this._sglLightingEnabled;
  }

  /** 解析环境（天顶 / 地面亮度）与世界上方向（没有立方体贴图时的兜底） */
  setSglEnv(skyLum: number, groundLum: number, up?: Vector3): void {
    this._sglEnv = { skyLum, groundLum, up: up ? up.clone() : this._sglEnv.up };
    for (const m of [this._material, this._transparentMaterial]) {
      m?.setSglEnv(skyLum, groundLum, this._sglEnv.up);
    }
  }

  /**
   * sglDx11 内嵌的环境立方体贴图（`loadSgl31EnvCube()`），SGL 口径的反射项采它；null = 退回天/地兜底。
   * compile() 之前调用会记住，材质建好后再套上。贴图的生命周期由调用方管。
   */
  setSglEnvMap(envMap: CubeTexture | null): void {
    this._sglEnvMap = envMap;
    for (const m of [this._material, this._transparentMaterial]) {
      m?.setSglEnvMap(envMap);
    }
  }

  get sglEnvMap(): CubeTexture | null {
    return this._sglEnvMap;
  }

  private _sglLightingEnabled = false;
  private _sglLightParams: Partial<SglSceneLightParams> = {};
  private _sglEnv: { skyLum: number; groundLum: number; up: Vector3 } = { skyLum: 0.75, groundLum: 0.25, up: new Vector3(0, 0, 1) };
  private _sglEnvMap: CubeTexture | null = null;

  private _applySglLighting(): void {
    for (const m of [this._material, this._transparentMaterial]) {
      if (!m) continue;
      m.setSglLighting(this._sglLightingEnabled);
      m.setSglLightParams(this._sglLightParams);
      m.setSglEnv(this._sglEnv.skyLum, this._sglEnv.groundLum, this._sglEnv.up);
      m.setSglEnvMap(this._sglEnvMap);
    }
  }

  /**
   * 创建顶点位置纹理
   * 使用 Float32 (RGBA32F) 存储，避免全局 16bit 量化在大场景下导致小几何体退化。
   */
  private _createPositionsTexture(): void {
    const width = POSITIONS_TEXTURE_WIDTH;
    const height = Math.ceil(this._totalVertices / width);

    // 使用 RGBA32F 存储 (xyz + padding)
    const data = new Float32Array(width * height * 4);

    for (let i = 0; i < this._totalVertices; i++) {
      const base = i * 3;
      data[i * 4] = this._positionsBuffer[base]!;
      data[i * 4 + 1] = this._positionsBuffer[base + 1]!;
      data[i * 4 + 2] = this._positionsBuffer[base + 2]!;
      data[i * 4 + 3] = 0.0; // padding
    }

    this._positionsTexture = new DataTexture(data, width, height, RGBAFormat, FloatType);
    this._positionsTexture.internalFormat = 'RGBA32F';
    this._positionsTexture.minFilter = NearestFilter;
    this._positionsTexture.magFilter = NearestFilter;
    this._positionsTexture.generateMipmaps = false;
    this._positionsTexture.needsUpdate = true;

    if (this._debug) {
      console.log(`📦 位置纹理: ${width}x${height} (${(data.byteLength / 1024 / 1024).toFixed(2)} MB)`);
    }
  }

  /**
   * 创建索引纹理
   */
  private _createIndicesTexture(): void {
    const width = INDICES_TEXTURE_WIDTH;
    const height = Math.ceil(this._totalIndices / width);

    // 使用 R32UI 存储
    const data = new Uint32Array(width * height);
    data.set(this._indicesBuffer.subarray(0, this._totalIndices));

    this._indicesTexture = new DataTexture(data, width, height, RedIntegerFormat, UnsignedIntType);
    this._indicesTexture.internalFormat = 'R32UI';
    this._indicesTexture.minFilter = NearestFilter;
    this._indicesTexture.magFilter = NearestFilter;
    this._indicesTexture.generateMipmaps = false;
    this._indicesTexture.needsUpdate = true;

    if (this._debug) {
      console.log(`📦 索引纹理: ${width}x${height} (${(data.byteLength / 1024 / 1024).toFixed(2)} MB)`);
    }
  }

  /**
   * 创建法线纹理
   */
  private _createNormalsTexture(): void {
    const width = POSITIONS_TEXTURE_WIDTH;
    const height = Math.ceil(this._totalVertices / width);

    // 使用 RGBA32F 存储 (xyz + padding)
    const data = new Float32Array(width * height * 4);

    for (let i = 0; i < this._totalVertices; i++) {
      data[i * 4] = this._normalsBuffer[i * 3]!;
      data[i * 4 + 1] = this._normalsBuffer[i * 3 + 1]!;
      data[i * 4 + 2] = this._normalsBuffer[i * 3 + 2]!;
      data[i * 4 + 3] = 0.0; // padding
    }

    this._normalsTexture = new DataTexture(data, width, height, RGBAFormat, FloatType);
    this._normalsTexture.internalFormat = 'RGBA32F';
    this._normalsTexture.minFilter = NearestFilter;
    this._normalsTexture.magFilter = NearestFilter;
    this._normalsTexture.generateMipmaps = false;
    this._normalsTexture.needsUpdate = true;

    if (this._debug) {
      console.log(`📦 法线纹理: ${width}x${height}`);
    }
  }

  /**
   * 创建矩阵纹理
   * 每个对象占用 4 行（4x4 矩阵）
   */
  private _createMatricesTexture(): void {
    const width = OBJECTS_TEXTURE_WIDTH;
    const height = Math.ceil(this._totalObjects / width) * 4;

    // 使用 RGBA32F 存储
    const data = new Float32Array(width * height * 4);

    for (let i = 0; i < this._totalObjects; i++) {
      const srcOffset = i * 16;
      const objX = i % width;
      const objY = Math.floor(i / width) * 4;

      // 4 行，每行 4 个 float
      for (let row = 0; row < 4; row++) {
        const dstOffset = ((objY + row) * width + objX) * 4;
        data[dstOffset] = this._matricesBuffer[srcOffset + row * 4]!;
        data[dstOffset + 1] = this._matricesBuffer[srcOffset + row * 4 + 1]!;
        data[dstOffset + 2] = this._matricesBuffer[srcOffset + row * 4 + 2]!;
        data[dstOffset + 3] = this._matricesBuffer[srcOffset + row * 4 + 3]!;
      }
    }

    this._matricesTexture = new DataTexture(data, width, height, RGBAFormat, FloatType);
    this._matricesTexture.internalFormat = 'RGBA32F';
    this._matricesTexture.minFilter = NearestFilter;
    this._matricesTexture.magFilter = NearestFilter;
    this._matricesTexture.generateMipmaps = false;
    this._matricesTexture.needsUpdate = true;

    if (this._debug) {
      console.log(`📦 矩阵纹理: ${width}x${height} (${(data.byteLength / 1024 / 1024).toFixed(2)} MB)`);
    }
  }

  /**
   * 创建颜色和标志纹理
   * 每个对象占用 4 个像素 (材质调色板优化后)
   */
  private _createColorsAndFlagsTexture(): void {
    const pixelsPerRow = OBJECTS_TEXTURE_WIDTH * PIXELS_PER_OBJECT;
    const height = Math.ceil(this._totalObjects / OBJECTS_TEXTURE_WIDTH);

    // 使用 RGBA8UI
    const data = new Uint8Array(pixelsPerRow * height * 4);

    for (let i = 0; i < this._totalObjects; i++) {
      const srcOffset = i * 16; // 4 pixels * 4 channels
      const objX = (i % OBJECTS_TEXTURE_WIDTH) * PIXELS_PER_OBJECT;
      const objY = Math.floor(i / OBJECTS_TEXTURE_WIDTH);

      // 4 个像素
      for (let p = 0; p < PIXELS_PER_OBJECT; p++) {
        const dstOffset = (objY * pixelsPerRow + objX + p) * 4;
        data[dstOffset] = this._colorsAndFlagsBuffer[srcOffset + p * 4]!;
        data[dstOffset + 1] = this._colorsAndFlagsBuffer[srcOffset + p * 4 + 1]!;
        data[dstOffset + 2] = this._colorsAndFlagsBuffer[srcOffset + p * 4 + 2]!;
        data[dstOffset + 3] = this._colorsAndFlagsBuffer[srcOffset + p * 4 + 3]!;
      }
    }

    this._colorsAndFlagsTexture = new DataTexture(
      data,
      pixelsPerRow,
      height,
      RGBAIntegerFormat,
      UnsignedByteType
    );
    this._colorsAndFlagsTexture.internalFormat = 'RGBA8UI';
    this._colorsAndFlagsTexture.minFilter = NearestFilter;
    this._colorsAndFlagsTexture.magFilter = NearestFilter;
    this._colorsAndFlagsTexture.generateMipmaps = false;
    this._colorsAndFlagsTexture.needsUpdate = true;

    if (this._debug) {
      console.log(`📦 颜色/标志纹理: ${pixelsPerRow}x${height} (优化后，每对象 ${PIXELS_PER_OBJECT} 像素)`);
    }
  }

  /**
   * 创建颜色覆盖纹理
   * 用于独立颜色覆盖（选中高亮等场景）
   */
  private _createColorOverrideTexture(): void {
    const width = OBJECTS_TEXTURE_WIDTH;
    const height = Math.ceil(this._totalObjects / width);

    // 使用 RGBA8
    const data = new Uint8Array(width * height * 4);

    for (let i = 0; i < this._totalObjects; i++) {
      const srcOffset = i * 4;
      const dstOffset = i * 4;
      data[dstOffset] = this._colorOverrideBuffer[srcOffset]!;
      data[dstOffset + 1] = this._colorOverrideBuffer[srcOffset + 1]!;
      data[dstOffset + 2] = this._colorOverrideBuffer[srcOffset + 2]!;
      data[dstOffset + 3] = this._colorOverrideBuffer[srcOffset + 3]!;
    }

    this._colorOverrideTexture = new DataTexture(data, width, height, RGBAFormat, UnsignedByteType);
    this._colorOverrideTexture.internalFormat = 'RGBA8';
    this._colorOverrideTexture.minFilter = NearestFilter;
    this._colorOverrideTexture.magFilter = NearestFilter;
    this._colorOverrideTexture.generateMipmaps = false;
    this._colorOverrideTexture.needsUpdate = true;

    if (this._debug) {
      console.log(`📦 颜色覆盖纹理: ${width}x${height}`);
    }
  }

  /**
   * 创建材质调色板纹理
   * 每材质占 2 行: row0=[r,g,b,metalness], row1=[roughness,opacity,0,0]
   */
  private _createMaterialPaletteTexture(): void {
    // 256 材质，每材质 2 行，每行 4 floats
    const width = MAX_MATERIAL_PALETTE_SIZE;
    const height = 2;

    const data = new Float32Array(width * height * 4);

    for (let i = 0; i < this._materialCount; i++) {
      const srcOffset = i * 8;
      // row 0: r, g, b, metalness
      data[i * 4] = this._materialPaletteBuffer[srcOffset + 0]!;
      data[i * 4 + 1] = this._materialPaletteBuffer[srcOffset + 1]!;
      data[i * 4 + 2] = this._materialPaletteBuffer[srcOffset + 2]!;
      data[i * 4 + 3] = this._materialPaletteBuffer[srcOffset + 3]!;
      // row 1: roughness, opacity, 0, 0
      data[width * 4 + i * 4] = this._materialPaletteBuffer[srcOffset + 4]!;
      data[width * 4 + i * 4 + 1] = this._materialPaletteBuffer[srcOffset + 5]!;
      data[width * 4 + i * 4 + 2] = 0;
      data[width * 4 + i * 4 + 3] = 0;
    }

    this._materialPaletteTexture = new DataTexture(data, width, height, RGBAFormat, FloatType);
    this._materialPaletteTexture.internalFormat = 'RGBA32F';
    this._materialPaletteTexture.minFilter = NearestFilter;
    this._materialPaletteTexture.magFilter = NearestFilter;
    this._materialPaletteTexture.generateMipmaps = false;
    this._materialPaletteTexture.needsUpdate = true;

    if (this._debug) {
      console.log(`📦 材质调色板纹理: ${width}x${height} (${this._materialCount} 种材质)`);
    }
  }

  /**
   * 创建图元到对象映射纹理
   */
  private _createPrimitiveToObjectTexture(): void {
    // 按照 drawTriangleCount 生成，每图元 1 像素，不进行压缩以简化 shader 并支持复用；粗网格区接在后面
    const totalTriangles = this._drawTriangleCount + this._lodTriangleCount;
    const width = INDICES_TEXTURE_WIDTH;
    const height = Math.max(1, Math.ceil(totalTriangles / width));

    const data = new Uint32Array(width * height);

    // 为每个对象的图元段设置对应的 objectIndex
    for (const obj of this._objectsArray) {
      const triangleCount = Math.floor(obj.indexCount / 3);
      const start = obj.primitiveOffset;
      const end = start + triangleCount;

      for (let p = start; p < end && p < data.length; p++) {
        data[p] = obj.objectIndex;
      }
    }
    // 粗网格区：第 31 位告诉着色器去 lodTexture 取这个构件的粗网格偏移
    for (let i = 0; i < this._totalObjects; i++) {
      const count = this._objLodCount[i]!;
      if (count === 0) continue;
      const start = this._objLodStart[i]!;
      const tagged = (i | 0x80000000) >>> 0;
      data.fill(tagged, start, Math.min(start + count, data.length));
    }

    this._primitiveToObjectTexture = new DataTexture(
      data,
      width,
      height,
      RedIntegerFormat,
      UnsignedIntType
    );
    this._primitiveToObjectTexture.internalFormat = 'R32UI';
    this._primitiveToObjectTexture.minFilter = NearestFilter;
    this._primitiveToObjectTexture.magFilter = NearestFilter;
    this._primitiveToObjectTexture.generateMipmaps = false;
    this._primitiveToObjectTexture.needsUpdate = true;

    if (this._debug) {
      console.log(`📦 图元映射纹理: ${width}x${height}`);
    }
  }

  /**
   * 粗网格区段排布：引用的原网格有粗网格的构件，按构件顺序把粗网格三角形接在全部原网格三角形之后。
   * 构件实例化的是哪一份原网格看 vertexBase：replaceGeometry 之后，旧构件不该拿新原网格的粗网格。
   */
  private _rebuildLodLayout(): void {
    const n = this._totalObjects;
    this._objLodStart = new Uint32Array(n);
    this._objLodCount = new Uint32Array(n);
    this._objLodState = new Uint8Array(n);
    let cursor = this._drawTriangleCount;
    let objects = 0;
    if (this._lod1Geometries.size > 0) {
      for (let i = 0; i < n; i++) {
        const obj = this._objectsArray[i]!;
        const lod = this._lod1Geometries.get(obj.geoHash);
        if (!lod || lod.l0VertexBase !== obj.vertexBase) continue;
        const count = Math.floor(lod.handle.indexCount / 3);
        if (count === 0) continue;
        this._objLodStart[i] = cursor;
        this._objLodCount[i] = count;
        cursor += count;
        objects++;
      }
    }
    this._lodTriangleCount = cursor - this._drawTriangleCount;
    this._lodObjectCount = objects;
  }

  /** 每构件 1 像素 RGBA32UI：粗网格的 primitiveOffset / vertexBase / indexOffset */
  private _createLodTexture(): void {
    const width = OBJECTS_TEXTURE_WIDTH;
    const height = Math.max(1, Math.ceil(this._totalObjects / width));
    const data = new Uint32Array(width * height * 4);
    for (let i = 0; i < this._totalObjects; i++) {
      if (this._objLodCount[i] === 0) continue;
      const lod = this._lod1Geometries.get(this._objectsArray[i]!.geoHash)!;
      data[i * 4] = this._objLodStart[i]!;
      data[i * 4 + 1] = lod.handle.vertexBase;
      data[i * 4 + 2] = lod.handle.indexBase;
    }
    this._lodTexture = new DataTexture(data, width, height, RGBAIntegerFormat, UnsignedIntType);
    this._lodTexture.internalFormat = 'RGBA32UI';
    this._lodTexture.minFilter = NearestFilter;
    this._lodTexture.magFilter = NearestFilter;
    this._lodTexture.generateMipmaps = false;
    this._lodTexture.needsUpdate = true;
  }

  /**
   * 创建渲染对象 (Material, Geometry, Mesh)
   */
  private _createRenderObjects(): void {
    // 创建不透明通道材质
    this._material = new DTXMaterial({
      positionsTexture: this._positionsTexture,
      indicesTexture: this._indicesTexture,
      normalsTexture: this._normalsTexture,
      matricesTexture: this._matricesTexture,
      colorsAndFlagsTexture: this._colorsAndFlagsTexture,
      primitiveToObjectTexture: this._primitiveToObjectTexture,
      lodTexture: this._lodTexture,
      materialPaletteTexture: this._materialPaletteTexture,
      colorOverrideTexture: this._colorOverrideTexture,
      globalModelMatrix: this._globalModelMatrix,
      positionsTextureWidth: POSITIONS_TEXTURE_WIDTH,
      indicesTextureWidth: INDICES_TEXTURE_WIDTH,
      objectsTextureWidth: OBJECTS_TEXTURE_WIDTH,
      primitiveToObjectTextureWidth: INDICES_TEXTURE_WIDTH,
      renderPass: 1,
      alphaCutoff: 0.999,
      transparent: false,
      depthWrite: true,
      depthTest: true
    });

    // 创建透明通道材质
    this._transparentMaterial = new DTXMaterial({
      positionsTexture: this._positionsTexture,
      indicesTexture: this._indicesTexture,
      normalsTexture: this._normalsTexture,
      matricesTexture: this._matricesTexture,
      colorsAndFlagsTexture: this._colorsAndFlagsTexture,
      primitiveToObjectTexture: this._primitiveToObjectTexture,
      lodTexture: this._lodTexture,
      materialPaletteTexture: this._materialPaletteTexture,
      colorOverrideTexture: this._colorOverrideTexture,
      globalModelMatrix: this._globalModelMatrix,
      positionsTextureWidth: POSITIONS_TEXTURE_WIDTH,
      indicesTextureWidth: INDICES_TEXTURE_WIDTH,
      objectsTextureWidth: OBJECTS_TEXTURE_WIDTH,
      primitiveToObjectTextureWidth: INDICES_TEXTURE_WIDTH,
      renderPass: 2,
      alphaCutoff: 0.999,
      transparent: true,
      depthWrite: false,
      depthTest: true
    });

    // 创建几何体：顶点数 = 原网格 + 粗网格三角形 × 3。drawRange 只盖原网格——拾取网格和不支持 multi_draw 时的
    // 主网格都按它画，粗网格只经多段绘制的段表画到
    this._geometry = new DTXGeometry(this._drawIndexCount + this._lodTriangleCount * 3);
    this._geometry.setDrawRange(0, this._drawIndexCount);
    this._compiledDrawIndexCount = this._drawIndexCount;

    // 创建不透明通道网格（按构件选段，多段绘制）
    this._mesh = new DTXMultiDrawMesh(this._geometry, this._material, this._passRanges[DTX_PASS_OPAQUE]);
    this._mesh.frustumCulled = false; // DTX 自己管理裁剪
    this._mesh.name = 'DTXLayer';
    this._mesh.renderOrder = 0;

    // 创建透明通道网格（与不透明通道共享同一几何，段表只含透明构件）
    this._transparentMesh = new DTXMultiDrawMesh(this._geometry, this._transparentMaterial, this._passRanges[DTX_PASS_TRANSPARENT]);
    this._transparentMesh.frustumCulled = false;
    this._transparentMesh.name = 'DTXLayerTransparent';
    this._transparentMesh.renderOrder = 1;

    // 段表按「实际渲染这一趟的相机」选：分屏 / 描边合成 / E3D 管线各趟 / 截图用的相机或宽高比可能和主相机不同，
    // 输入没变时命中缓存，开销只是比一次矩阵
    const onBeforeRender = (pass: DtxRenderPass) => (renderer: WebGLRenderer, _scene: Scene, camera: Camera) => {
      this._beforeMeshRender(renderer, camera, pass);
    };
    this._mesh.onBeforeRender = onBeforeRender(DTX_PASS_OPAQUE) as Mesh['onBeforeRender'];
    this._transparentMesh.onBeforeRender = onBeforeRender(DTX_PASS_TRANSPARENT) as Mesh['onBeforeRender'];

    // 重建材质后保持已应用的绘制样式参数
    this._applyRenderStyleToMaterials();
    this._syncRenderPassVisibility();
    // compile() 之前设过 SGL 口径的话，材质建好后补上
    this._applySglLighting();

    // 创建 GPU Picking 材质与网格
    this._pickingMaterial = new DTXPickingMaterial({
      positionsTexture: this._positionsTexture,
      indicesTexture: this._indicesTexture,
      matricesTexture: this._matricesTexture,
      colorsAndFlagsTexture: this._colorsAndFlagsTexture,
      primitiveToObjectTexture: this._primitiveToObjectTexture,
      globalModelMatrix: this._globalModelMatrix,
      positionsTextureWidth: POSITIONS_TEXTURE_WIDTH,
      indicesTextureWidth: INDICES_TEXTURE_WIDTH,
      objectsTextureWidth: OBJECTS_TEXTURE_WIDTH,
      primitiveToObjectTextureWidth: INDICES_TEXTURE_WIDTH
    });

    this._pickingMesh = new DTXMultiDrawMesh(this._geometry, this._pickingMaterial, this._pickRanges);
    this._pickingMesh.frustumCulled = false;
    this._pickingMesh.name = 'DTXLayerPicking';
    this._pickingMesh.onBeforeRender = ((renderer: WebGLRenderer, _scene: Scene, camera: Camera) => {
      this._beforePickRender(renderer, camera);
    }) as Mesh['onBeforeRender'];
  }

  private _markPassDirty(): void {
    this._passRevision++;
  }

  /**
   * 按当前透明度重建每构件的通道号，并同步两条通道网格的 visible（没有构件的通道整趟不画）。
   * 口径与着色器一致：置了透明度覆盖位时读 colorOverrideTexture.a，否则读调色板里的透明度。
   */
  private _syncRenderPassVisibility(): void {
    if (this._passFlagsRevision === this._passRevision && this._passFlags.length === this._objectsArray.length) return;
    const n = this._objectsArray.length;
    if (this._passFlags.length !== n) this._passFlags = new Uint8Array(n);
    const flags = this._passFlags;
    const scale = this._styleOpacityScale;
    const palette = this._materialPaletteBuffer;
    const flagsBuf = this._colorsAndFlagsBuffer;
    const overrideBuf = this._colorOverrideBuffer;
    let opaque = 0;
    let transparent = 0;
    for (let i = 0; i < n; i++) {
      const obj = this._objectsArray[i]!;
      const hasOpacityOverride = (flagsBuf[obj.objectIndex * 16 + 1]! & OVERRIDE_FLAG_OPACITY) !== 0;
      const objOpacity = hasOpacityOverride
        ? overrideBuf[obj.objectIndex * 4 + 3]! / 255
        : palette[obj.materialIndex * 8 + 5]!;
      const pass = dtxRenderPassOf(objOpacity * scale);
      flags[i] = pass;
      if (pass === DTX_PASS_OPAQUE) opaque++;
      else if (pass === DTX_PASS_TRANSPARENT) transparent++;
    }
    if (this._mesh) this._mesh.visible = opaque > 0;
    if (this._transparentMesh) this._transparentMesh.visible = transparent > 0;
    this._passFlagsRevision = this._passRevision;
  }

  /** 绘制样式参数（哑光/平涂/透明度缩放）；opacityScale<1 全走透明通道，=0 填充全隐（线框） */
  private _styleSpecularScale = 1;
  private _styleFlatness = 0;
  private _styleOpacityScale = 1;

  setRenderStyleParams(params: {
    specularScale?: number;
    flatness?: number;
    opacityScale?: number;
  }): void {
    if (typeof params.specularScale === 'number' && Number.isFinite(params.specularScale)) {
      this._styleSpecularScale = Math.max(0, params.specularScale);
    }
    if (typeof params.flatness === 'number' && Number.isFinite(params.flatness)) {
      this._styleFlatness = Math.min(1, Math.max(0, params.flatness));
    }
    if (typeof params.opacityScale === 'number' && Number.isFinite(params.opacityScale)) {
      const next = Math.min(1, Math.max(0, params.opacityScale));
      if (next !== this._styleOpacityScale) this._markPassDirty();
      this._styleOpacityScale = next;
    }
    this._applyRenderStyleToMaterials();
    this._syncRenderPassVisibility();
  }

  getRenderStyleParams(): { specularScale: number; flatness: number; opacityScale: number } {
    return {
      specularScale: this._styleSpecularScale,
      flatness: this._styleFlatness,
      opacityScale: this._styleOpacityScale,
    };
  }

  private _applyRenderStyleToMaterials(): void {
    for (const material of [this._material, this._transparentMaterial]) {
      if (!material) continue;
      const uniforms = material.uniforms as {
        specularScale?: { value: number };
        flatness?: { value: number };
        opacityScale?: { value: number };
      };
      if (uniforms.specularScale) uniforms.specularScale.value = this._styleSpecularScale;
      if (uniforms.flatness) uniforms.flatness.value = this._styleFlatness;
      if (uniforms.opacityScale) uniforms.opacityScale.value = this._styleOpacityScale;
    }
  }

  // ========== 按构件选段绘制 ==========

  /**
   * 选段开关与像素阈值。`enabled = false` 时一段画全部（等同改动前）；`minPx > 0` 时跳过屏幕投影直径小于它的构件。
   */
  setCullOptions(options: { enabled?: boolean; minPx?: number; lodPx?: number }): void {
    if (typeof options.enabled === 'boolean') this._cullEnabled = options.enabled;
    if (typeof options.minPx === 'number' && Number.isFinite(options.minPx)) {
      this._cullMinPx = Math.max(0, options.minPx);
    }
    if (typeof options.lodPx === 'number' && Number.isFinite(options.lodPx)) {
      this._cullLodPx = Math.max(0, options.lodPx);
    }
  }

  getCullOptions(): { enabled: boolean; minPx: number; lodPx: number } {
    return { enabled: this._cullEnabled, minPx: this._cullMinPx, lodPx: this._cullLodPx };
  }

  /**
   * 最近一次选段的结果与耗时，供调试面板 / 性能脚本读。顶层的段数 / 三角形数 / 粗网格构件数是两条通道之和
   * （= 这一层实际提交绘制的量），`passes` 里是分通道的值；网格整趟不画的通道记 0。
   */
  getCullStats(): {
    segments: number;
    triangles: number;
    lastSelectMs: number;
    selectCount: number;
    lodObjects: number;
    totalTriangles: number;
    /** 有粗网格的构件数 / 粗网格三角形总数（已编译的） */
    lodCapableObjects: number;
    lodTriangles: number;
    passes: { opaque: DrawRangePassStats; transparent: DrawRangePassStats };
    } {
    // 网格整趟不画时 three 不调 onBeforeRender，那条通道留着的是旧统计
    const live = (stats: DrawRangePassStats, mesh: DTXMultiDrawMesh | null): DrawRangePassStats =>
      mesh && !mesh.visible ? createDrawRangePassStats() : stats;
    const opaque = live(this._cullStatsByPass[DTX_PASS_OPAQUE], this._mesh);
    const transparent = live(this._cullStatsByPass[DTX_PASS_TRANSPARENT], this._transparentMesh);
    return {
      segments: opaque.segments + transparent.segments,
      triangles: opaque.triangles + transparent.triangles,
      lastSelectMs: opaque.lastSelectMs + transparent.lastSelectMs,
      selectCount: this._cullSelectCount,
      lodObjects: opaque.lodObjects + transparent.lodObjects,
      totalTriangles: this._drawTriangleCount,
      lodCapableObjects: this._lodObjectCount,
      lodTriangles: this._lodTriangleCount,
      passes: { opaque: { ...opaque }, transparent: { ...transparent } },
    };
  }

  /**
   * 按相机与视口高度（CSS px）重算两条通道的段表；输入与上次相同则直接返回。网格渲染前也会按当趟相机自动调用，
   * 这里给需要提前算好（或读统计）的调用方用。`minPx` 不传则沿用 `setCullOptions` 的值。
   */
  updateDrawRanges(camera: Camera, viewportHeightPx: number, minPx: number = this._cullMinPx): void {
    if (!this._compiled) return;
    this._updatePassRanges(DTX_PASS_OPAQUE, camera, viewportHeightPx, minPx);
    this._updatePassRanges(DTX_PASS_TRANSPARENT, camera, viewportHeightPx, minPx);
  }

  private _updatePassRanges(pass: DtxRenderPass, camera: Camera, viewportHeightPx: number, minPx: number): void {
    const ranges = this._passRanges[pass];
    const key = this._cullKeys[pass];
    const stats = this._cullStatsByPass[pass];
    this._syncRenderPassVisibility();
    const mesh = pass === DTX_PASS_OPAQUE ? this._mesh : this._transparentMesh;
    if (mesh && !mesh.visible) {
      // 这条通道没有构件，网格整趟跳过；统计记 0，下次有构件时重新选
      ranges.count = 0;
      key.valid = false;
      stats.segments = 0;
      stats.triangles = 0;
      stats.lodObjects = 0;
      return;
    }
    // 编译后又 addObject 但还没 recompile 时，_drawIndexCount 已超出 GPU 侧几何，按已编译的总数画
    const total = this._compiledDrawIndexCount;
    if (!this._cullEnabled || this._totalObjects === 0) {
      ranges.starts[0] = 0;
      ranges.counts[0] = total;
      ranges.count = total > 0 ? 1 : 0;
      key.valid = false;
      stats.segments = ranges.count;
      stats.triangles = total / 3;
      stats.lodObjects = 0;
      return;
    }

    if (this._objSpheresDirty) this._rebuildObjectSpheres();

    const view = drawRangeViewFromCamera(camera, this._cullView);
    // 像素阈值关着时结果与视口高度无关；分屏 / 离屏各趟视口不同也能命中缓存
    const lodPx = this._lodObjectCount > 0 ? this._cullLodPx : 0;
    const pxScale = minPx > 0 || lodPx > 0 ? view.projScaleY * viewportHeightPx : 0;
    if (
      key.valid
      && key.visibilityRevision === this._visibilityRevision
      && key.passRevision === this._passRevision
      && key.minPx === minPx
      && key.lodPx === lodPx
      && key.scale === pxScale
      && arraysEqual16(key.view, view.viewProjection)
    ) {
      return;
    }

    const t0 = performance.now();
    const result = selectDrawRanges(
      {
        objectCount: this._totalObjects,
        spheres: this._objSpheres,
        triStart: this._objTriStart,
        triCount: this._objTriCount,
        visibleFlags: this._colorsAndFlagsBuffer,
        visibleStride: 16,
        visibleOffset: 2,
        view,
        viewportHeightPx,
        minPx,
        lod: lodPx > 0
          ? { triStart: this._objLodStart, triCount: this._objLodCount, minPx: lodPx, state: this._objLodState }
          : undefined,
        passFlags: this._passFlags,
        pass,
      },
      ranges,
    );
    ranges.count = result.segmentCount;

    key.view.set(view.viewProjection);
    key.scale = pxScale;
    key.visibilityRevision = this._visibilityRevision;
    key.passRevision = this._passRevision;
    key.minPx = minPx;
    key.lodPx = lodPx;
    key.valid = true;
    stats.lodObjects = result.lodObjectCount;
    stats.segments = result.segmentCount;
    stats.triangles = result.triangleCount;
    stats.lastSelectMs = performance.now() - t0;
    this._cullSelectCount++;
  }

  private _detectMultiDraw(renderer: WebGLRenderer): boolean {
    if (this._multiDrawSupported === null) {
      this._multiDrawSupported = renderer.extensions.has('WEBGL_multi_draw');
      for (const mesh of [this._mesh, this._transparentMesh, this._pickingMesh]) {
        if (mesh) mesh.multiDrawEnabled = this._multiDrawSupported;
      }
    }
    return this._multiDrawSupported;
  }

  private _beforeMeshRender(renderer: WebGLRenderer, camera: Camera, pass: DtxRenderPass): void {
    if (!this._detectMultiDraw(renderer)) return;
    this._updatePassRanges(pass, camera, this._renderHeightPx(renderer), this._cullMinPx);
  }

  private _beforePickRender(renderer: WebGLRenderer, camera: Camera): void {
    if (!this._detectMultiDraw(renderer)) return;
    this.updatePickRanges(camera);
  }

  /**
   * 按拾取相机重算拾取段表（GPUPicker 每次拾取都新建一个 setViewOffset 窄视锥相机，缓存基本命中不了）。
   * 只裁视锥外和隐藏的构件：拖动中也不裁小构件，不分透明通道（拾取着色器本来就不区分），不画粗网格。
   */
  updatePickRanges(camera: Camera): void {
    if (!this._compiled) return;
    const ranges = this._pickRanges;
    const key = this._pickKey;
    const stats = this._pickStats;
    const total = this._compiledDrawIndexCount;
    if (!this._cullEnabled || this._totalObjects === 0) {
      ranges.starts[0] = 0;
      ranges.counts[0] = total;
      ranges.count = total > 0 ? 1 : 0;
      key.valid = false;
      stats.segments = ranges.count;
      stats.triangles = total / 3;
      return;
    }
    if (this._objSpheresDirty) this._rebuildObjectSpheres();
    const view = drawRangeViewFromCamera(camera, this._cullView);
    if (
      key.valid
      && key.visibilityRevision === this._visibilityRevision
      && arraysEqual16(key.view, view.viewProjection)
    ) {
      return;
    }
    const t0 = performance.now();
    const result = selectDrawRanges(
      {
        objectCount: this._totalObjects,
        spheres: this._objSpheres,
        triStart: this._objTriStart,
        triCount: this._objTriCount,
        visibleFlags: this._colorsAndFlagsBuffer,
        visibleStride: 16,
        visibleOffset: 2,
        view,
        viewportHeightPx: 0,
        minPx: 0,
      },
      ranges,
    );
    ranges.count = result.segmentCount;
    key.view.set(view.viewProjection);
    key.visibilityRevision = this._visibilityRevision;
    key.valid = true;
    stats.segments = result.segmentCount;
    stats.triangles = result.triangleCount;
    stats.lastSelectMs = performance.now() - t0;
  }

  /** 最近一次拾取选段的段数 / 三角形数 / 耗时 */
  getPickCullStats(): DrawRangePassStats {
    return { ...this._pickStats };
  }

  /** 当前这一趟渲染的视口高度（CSS px） */
  private _renderHeightPx(renderer: WebGLRenderer): number {
    if (renderer.getRenderTarget() !== null) {
      // 离屏趟（描边合成 / E3D 管线）都是整幅画布大小，按画布 CSS 高度算，和直出时同一个像素阈值
      return renderer.getSize(this._tmpViewportSize).y;
    }
    // 当前视口是物理像素（分屏时是那一格），换成 CSS px
    renderer.getCurrentViewport(this._tmpViewport);
    return this._tmpViewport.w / (renderer.getPixelRatio() || 1);
  }
  private _markObjectSpheresDirty(): void {
    this._objSpheresDirty = true;
    for (const key of this._cullKeys) key.valid = false;
    this._pickKey.valid = false;
  }

  /** compile 时按对象表重建区段与段表容量；包围球留到第一次选段时再算 */
  private _rebuildCullTables(): void {
    const n = this._totalObjects;
    this._objTriStart = new Uint32Array(n);
    this._objTriCount = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      const obj = this._objectsArray[i]!;
      this._objTriStart[i] = obj.primitiveOffset;
      this._objTriCount[i] = Math.floor(obj.indexCount / 3);
    }
    this._objSpheres = new Float32Array(n * 4);
    const capacity = Math.max(1, n);
    const full = (): DTXDrawRangeBuffers => {
      const ranges: DTXDrawRangeBuffers = {
        starts: new Int32Array(capacity),
        counts: new Int32Array(capacity),
        count: this._drawIndexCount > 0 ? 1 : 0,
      };
      ranges.counts[0] = this._drawIndexCount;
      return ranges;
    };
    this._passRanges = [full(), full()];
    this._pickRanges = full();
    this._multiDrawSupported = null;
    this._markPassDirty();
    this._markObjectSpheresDirty();
  }

  private _rebuildObjectSpheres(): void {
    const n = this._totalObjects;
    const spheres = this._objSpheres;
    const g = this._globalModelMatrix;
    const scale = g.getMaxScaleOnAxis();
    const center = this._tmpSphereCenter;
    const size = this._tmpSphereSize;
    for (let i = 0; i < n; i++) {
      const box = this._objectsArray[i]!.boundingBox;
      const s = i * 4;
      if (box.isEmpty()) {
        spheres[s] = 0;
        spheres[s + 1] = 0;
        spheres[s + 2] = 0;
        spheres[s + 3] = -1;
        continue;
      }
      box.getCenter(center).applyMatrix4(g);
      const r = box.getSize(size).length() * 0.5 * scale;
      spheres[s] = center.x;
      spheres[s + 1] = center.y;
      spheres[s + 2] = center.z;
      spheres[s + 3] = Number.isFinite(r) ? r : -1;
    }
    this._objSpheresDirty = false;
  }

  private _tmpViewport = new Vector4();
  private _tmpViewportSize = new Vector2();
  private _tmpSphereCenter = new Vector3();
  private _tmpSphereSize = new Vector3();

  // ========== 渲染 ==========

  /**
   * 添加到场景
   */
  addToScene(scene: Scene): void {
    if (!this._compiled) {
      throw new Error('请先调用 compile() 编译 DTXLayer');
    }

    this._scene = scene;
    this._lightingCacheDirty = true;
    if (this._mesh) {
      scene.add(this._mesh);
    }
    if (this._transparentMesh) {
      scene.add(this._transparentMesh);
    }
  }

  /**
   * 获取 GPU Picking Mesh
   */
  getPickingMesh(): Mesh | null {
    return this._pickingMesh;
  }

  /**
   * 从场景移除
   */
  removeFromScene(): void {
    if (this._scene && this._mesh) {
      this._scene.remove(this._mesh);
    }
    if (this._scene && this._transparentMesh) {
      this._scene.remove(this._transparentMesh);
    }
    this._scene = null;
    this._lightingCacheDirty = true;
  }

  setRenderer(renderer: WebGLRenderer | null): void {
    this._renderer = renderer;
  }

  /**
   * 更新（每帧调用）
   */
  update(camera: Camera): void {
    // 三大矩阵与 cameraPosition 由 Three.js 自动注入 GLSL 内建 uniform。
    // DTX 的自定义 ShaderMaterial 不接入 three.js lights 系统，需要显式同步场景灯光。
    void camera;
    this._syncLighting();
    // setObjectMaterial 只标脏：在出帧前把网格 visible 补齐（three 在 onBeforeRender 之前就按 visible 剔掉网格）
    this._syncRenderPassVisibility();
  }

  private _syncLighting(): void {
    const materials: DTXMaterial[] = [];
    if (this._material) materials.push(this._material);
    if (this._transparentMaterial) materials.push(this._transparentMaterial);
    if (materials.length === 0) return;
    const scene = this._scene;
    if (!scene) return;

    if (this._lightingCacheDirty) {
      this._refreshLightingCache(scene);
      this._lightingCacheDirty = false;
    } else {
      // 低成本兜底：只扫描 scene.children（避免 traverse），适配灯光动态增删
      this._refreshLightingCacheShallow(scene);
    }

    // 1) AmbientLight：累加（color * intensity）
    let ambientR = 0;
    let ambientG = 0;
    let ambientB = 0;
    for (const a of this._cachedAmbientLights) {
      if (!a.visible) continue;
      const i = a.intensity ?? 0;
      ambientR += a.color.r * i;
      ambientG += a.color.g * i;
      ambientB += a.color.b * i;
    }

    // 2) DirectionalLight：取强度最高的两盏（与 Viewer 当前“主光 + 补光”对齐）
    let best0: DirectionalLight | null = null;
    let best1: DirectionalLight | null = null;
    let best0I = -Infinity;
    let best1I = -Infinity;
    for (const l of this._cachedDirectionalLights) {
      if (!l || !l.visible) continue;
      const i = l.intensity ?? 0;
      if (i >= best0I) {
        best1 = best0;
        best1I = best0I;
        best0 = l;
        best0I = i;
      } else if (i > best1I) {
        best1 = l;
        best1I = i;
      }
    }

    // 默认值：无方向光时保持第二盏为黑
    this._tmpDir0.set(1, 1, 1).normalize();
    this._tmpColor0.setRGB(1, 1, 1);
    this._tmpDir1.set(-1, 0.4, -1).normalize();
    this._tmpColor1.setRGB(0, 0, 0);

    if (best0) {
      // direction 取“从点到光”的方向（用于 dot(N, L)）
      best0.getWorldPosition(this._tmpLightPos0);
      best0.target.getWorldPosition(this._tmpTargetPos0);
      this._tmpDir0.copy(this._tmpLightPos0).sub(this._tmpTargetPos0).normalize();
      this._tmpColor0.copy(best0.color).multiplyScalar(best0.intensity ?? 1);
    }
    if (best1) {
      best1.getWorldPosition(this._tmpLightPos1);
      best1.target.getWorldPosition(this._tmpTargetPos1);
      this._tmpDir1.copy(this._tmpLightPos1).sub(this._tmpTargetPos1).normalize();
      this._tmpColor1.copy(best1.color).multiplyScalar(best1.intensity ?? 1);
    }

    for (const material of materials) {
      const u: any = material.uniforms;
      u.ambientLight.value.set(ambientR, ambientG, ambientB);
      u.lightDirection0.value.copy(this._tmpDir0);
      u.lightColor0.value.set(this._tmpColor0.r, this._tmpColor0.g, this._tmpColor0.b);
      u.lightDirection1.value.copy(this._tmpDir1);
      u.lightColor1.value.set(this._tmpColor1.r, this._tmpColor1.g, this._tmpColor1.b);
    }
  }

  private _refreshLightingCache(scene: Scene): void {
    this._cachedAmbientLights = [];
    this._cachedDirectionalLights = [];

    this._refreshLightingCacheShallow(scene);

    if (this._cachedAmbientLights.length === 0 && this._cachedDirectionalLights.length === 0) {
      scene.traverse((obj: any) => {
        if (obj?.isAmbientLight) this._cachedAmbientLights.push(obj as AmbientLight);
        if (obj?.isDirectionalLight) this._cachedDirectionalLights.push(obj as DirectionalLight);
      });
    }
  }

  private _refreshLightingCacheShallow(scene: Scene): void {
    const amb: AmbientLight[] = [];
    const dir: DirectionalLight[] = [];
    const stack: any[] = [...(scene.children as any[])];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) continue;
      if (node?.isAmbientLight) amb.push(node as AmbientLight);
      if (node?.isDirectionalLight) dir.push(node as DirectionalLight);
      if (Array.isArray(node.children) && node.children.length > 0) {
        stack.push(...node.children);
      }
    }
    this._cachedAmbientLights = amb;
    this._cachedDirectionalLights = dir;
  }

  // ========== 对象属性更新 ==========

  private _getMaterialPaletteEntry(materialIndex: number): MaterialPaletteEntry | null {
    if (materialIndex < 0 || materialIndex >= MAX_MATERIAL_PALETTE_SIZE) return null;
    const offset = materialIndex * 8;
    const r = this._materialPaletteBuffer[offset + 0]!;
    const g = this._materialPaletteBuffer[offset + 1]!;
    const b = this._materialPaletteBuffer[offset + 2]!;
    const metalness = this._materialPaletteBuffer[offset + 3]!;
    const roughness = this._materialPaletteBuffer[offset + 4]!;
    const opacity = this._materialPaletteBuffer[offset + 5]!;
    return {
      color: new Color(r, g, b),
      metalness,
      roughness,
      opacity
    };
  }

  private _syncMaterialPaletteTexture(materialIndex: number): void {
    if (!this._materialPaletteTexture) return;
    if (materialIndex < 0 || materialIndex >= MAX_MATERIAL_PALETTE_SIZE) return;

    const entry = this._getMaterialPaletteEntry(materialIndex);
    if (!entry) return;

    const texData = textureData<Float32Array>(this._materialPaletteTexture);
    const width = MAX_MATERIAL_PALETTE_SIZE;

    // row 0: [r, g, b, metalness]
    const row0 = (0 * width + materialIndex) * 4;
    texData[row0 + 0] = entry.color.r;
    texData[row0 + 1] = entry.color.g;
    texData[row0 + 2] = entry.color.b;
    texData[row0 + 3] = entry.metalness;

    // row 1: [roughness, opacity, 0, 0]
    const row1 = (1 * width + materialIndex) * 4;
    texData[row1 + 0] = entry.roughness;
    texData[row1 + 1] = entry.opacity;
    texData[row1 + 2] = 0;
    texData[row1 + 3] = 0;

    this._materialPaletteTexture.needsUpdate = true;
  }

  /**
   * 设置对象的基础材质（颜色 + PBR 参数），使用材质调色板生效。
   * 默认会清除颜色覆盖标志，使其回到“使用调色板”的渲染路径。
   */
  setObjectMaterial(objectId: string, params: MaterialParams, options: { keepColorOverride?: boolean } = {}): void {
    const obj = this._objects.get(objectId);
    if (!obj) return;

    const current = this._getMaterialPaletteEntry(obj.materialIndex) ?? {
      color: new Color(1, 1, 1),
      metalness: 0.5,
      roughness: 0.5,
      opacity: 1
    };

    const nextColor = params.color ?? current.color;
    const nextMetalness = params.metalness ?? current.metalness;
    const nextRoughness = params.roughness ?? current.roughness;
    const nextOpacity = Math.min(1, Math.max(0, params.opacity ?? obj.opacity));

    const onlyOpacityRequested = params.color === undefined
      && params.metalness === undefined
      && params.roughness === undefined;
    const triedMaterialIndex = this._tryGetOrCreateMaterialIndex(
      nextColor,
      nextMetalness,
      nextRoughness,
      nextOpacity,
    );
    const nextMaterialIndex = triedMaterialIndex !== null
      ? triedMaterialIndex
      : onlyOpacityRequested
        ? obj.materialIndex
        : this._getOrCreateMaterialIndex(nextColor, nextMetalness, nextRoughness, nextOpacity);

    const flagsOffset = obj.objectIndex * 16;
    let colorsTextureChanged = false;

    if (nextMaterialIndex !== obj.materialIndex) {
      obj.materialIndex = nextMaterialIndex;
      this._colorsAndFlagsBuffer[flagsOffset + 0] = nextMaterialIndex;
      colorsTextureChanged = true;
    }

    const paletteOpacity = this._materialPaletteBuffer[obj.materialIndex * 8 + 5]!;
    const useOpacityOverride = triedMaterialIndex === null && opacityNeedsOverride(paletteOpacity, nextOpacity);
    const prevOverrideFlags = this._colorsAndFlagsBuffer[flagsOffset + 1]!;
    let nextOverrideFlags = useOpacityOverride
      ? (prevOverrideFlags | OVERRIDE_FLAG_OPACITY)
      : (prevOverrideFlags & ~OVERRIDE_FLAG_OPACITY);

    if (!options.keepColorOverride) {
      obj.hasColorOverride = false;
      nextOverrideFlags &= ~OVERRIDE_FLAG_COLOR;
    }

    if (nextOverrideFlags !== prevOverrideFlags) {
      this._colorsAndFlagsBuffer[flagsOffset + 1] = nextOverrideFlags;
      colorsTextureChanged = true;
    }

    const nextAlphaByte = useOpacityOverride ? encodeOpacityByte(nextOpacity) : 255;
    const overrideOffset = obj.objectIndex * 4;
    if (this._colorOverrideBuffer[overrideOffset + 3] !== nextAlphaByte) {
      this._colorOverrideBuffer[overrideOffset + 3] = nextAlphaByte;
      if (this._colorOverrideTexture) {
        const width = OBJECTS_TEXTURE_WIDTH;
        const objX = obj.objectIndex % width;
        const objY = Math.floor(obj.objectIndex / width);
        const texData = textureData<Uint8Array>(this._colorOverrideTexture);
        texData[(objY * width + objX) * 4 + 3] = nextAlphaByte;
        this._colorOverrideTexture.needsUpdate = true;
      }
    }

    if (colorsTextureChanged && this._colorsAndFlagsTexture) {
      const pixelsPerRow = OBJECTS_TEXTURE_WIDTH * PIXELS_PER_OBJECT;
      const objX = (obj.objectIndex % OBJECTS_TEXTURE_WIDTH) * PIXELS_PER_OBJECT;
      const objY = Math.floor(obj.objectIndex / OBJECTS_TEXTURE_WIDTH);
      const dstOffset = (objY * pixelsPerRow + objX) * 4;
      const texData = textureData<Uint8Array>(this._colorsAndFlagsTexture);
      texData[dstOffset + 0] = this._colorsAndFlagsBuffer[flagsOffset + 0]!;
      texData[dstOffset + 1] = this._colorsAndFlagsBuffer[flagsOffset + 1]!;
      this._colorsAndFlagsTexture.needsUpdate = true;
    }

    obj.opacity = nextOpacity;
    // 逐构件调用的热路径：只标脏，通道号和网格 visible 在下一次选段 / update 时统一重建
    this._markPassDirty();

    if (triedMaterialIndex !== null) {
      this._syncMaterialPaletteTexture(nextMaterialIndex);
    }
  }

  /**
   * 设置对象颜色（使用颜色覆盖，支持独立颜色）
   */
  setObjectColor(objectId: string, color: Color): void {
    const obj = this._objects.get(objectId);
    if (!obj) return;

    obj.hasColorOverride = true;
    obj.colorOverride.copy(color);

    // 设置 hasColorOverride 位（保留 bit1 透明度覆盖位）
    const flagsOffset = obj.objectIndex * 16;
    const nextFlags = this._colorsAndFlagsBuffer[flagsOffset + 1]! | OVERRIDE_FLAG_COLOR;
    this._colorsAndFlagsBuffer[flagsOffset + 1] = nextFlags;

    // 更新颜色覆盖缓冲区（保留 alpha 通道）
    const overrideOffset = obj.objectIndex * 4;
    const r = Math.floor(color.r * 255);
    const g = Math.floor(color.g * 255);
    const b = Math.floor(color.b * 255);
    this._colorOverrideBuffer[overrideOffset + 0] = r;
    this._colorOverrideBuffer[overrideOffset + 1] = g;
    this._colorOverrideBuffer[overrideOffset + 2] = b;

    // 同步 overrideFlags 到纹理 image.data
    if (this._colorsAndFlagsTexture) {
      const pixelsPerRow = OBJECTS_TEXTURE_WIDTH * PIXELS_PER_OBJECT;
      const objX = (obj.objectIndex % OBJECTS_TEXTURE_WIDTH) * PIXELS_PER_OBJECT;
      const objY = Math.floor(obj.objectIndex / OBJECTS_TEXTURE_WIDTH);
      const dstOffset = (objY * pixelsPerRow + objX) * 4 + 1;
      const texData = textureData<Uint8Array>(this._colorsAndFlagsTexture);
      texData[dstOffset] = nextFlags;
      this._colorsAndFlagsTexture.needsUpdate = true;
    }

    // 同步颜色覆盖数据到纹理 image.data（保留 alpha 通道）
    if (this._colorOverrideTexture) {
      const width = OBJECTS_TEXTURE_WIDTH;
      const objX = obj.objectIndex % width;
      const objY = Math.floor(obj.objectIndex / width);
      const texData = textureData<Uint8Array>(this._colorOverrideTexture);
      const texOffset = (objY * width + objX) * 4;
      texData[texOffset + 0] = r;
      texData[texOffset + 1] = g;
      texData[texOffset + 2] = b;
      this._colorOverrideTexture.needsUpdate = true;
    }
  }

  /**
   * 重置对象颜色（恢复使用材质调色板）
   */
  resetObjectColor(objectId: string): void {
    const obj = this._objects.get(objectId);
    if (!obj) return;

    obj.hasColorOverride = false;

    // 只清除 hasColorOverride 位，保留 bit1 透明度覆盖位
    const flagsOffset = obj.objectIndex * 16;
    const nextFlags = this._colorsAndFlagsBuffer[flagsOffset + 1]! & ~OVERRIDE_FLAG_COLOR;
    this._colorsAndFlagsBuffer[flagsOffset + 1] = nextFlags;

    // 同步 overrideFlags 到纹理 image.data
    if (this._colorsAndFlagsTexture) {
      const pixelsPerRow = OBJECTS_TEXTURE_WIDTH * PIXELS_PER_OBJECT;
      const objX = (obj.objectIndex % OBJECTS_TEXTURE_WIDTH) * PIXELS_PER_OBJECT;
      const objY = Math.floor(obj.objectIndex / OBJECTS_TEXTURE_WIDTH);
      const dstOffset = (objY * pixelsPerRow + objX) * 4 + 1;
      const texData = textureData<Uint8Array>(this._colorsAndFlagsTexture);
      texData[dstOffset] = nextFlags;
      this._colorsAndFlagsTexture.needsUpdate = true;
    }
  }

  /**
   * 设置对象可见性
   */
  setObjectVisible(objectId: string, visible: boolean): void {
    const obj = this._objects.get(objectId);
    if (!obj) return;
    if (obj.visible === visible) return;

    obj.visible = visible;

    const flagsOffset = obj.objectIndex * 16 + 2; // pixel 0, byte 2
    this._colorsAndFlagsBuffer[flagsOffset] = visible ? 1 : 0;

    // 同步更新纹理数据
    if (this._colorsAndFlagsTexture) {
      const pixelsPerRow = OBJECTS_TEXTURE_WIDTH * PIXELS_PER_OBJECT;
      const objX = (obj.objectIndex % OBJECTS_TEXTURE_WIDTH) * PIXELS_PER_OBJECT;
      const objY = Math.floor(obj.objectIndex / OBJECTS_TEXTURE_WIDTH);
      const dstOffset = (objY * pixelsPerRow + objX) * 4 + 2; // pixel 0, byte 2
      const texData = textureData<Uint8Array>(this._colorsAndFlagsTexture);
      texData[dstOffset] = visible ? 1 : 0;
      this._colorsAndFlagsTexture.needsUpdate = true;
    }

    this._visibilityRevision++;
  }

  /**
   * 批量设置对象可见性
   * - 只在最后一次性标记 colorsAndFlagsTexture.needsUpdate，避免大量重复更新
   */
  setObjectsVisible(objectIds: string[], visible: boolean): void {
    if (!objectIds || objectIds.length === 0) return;

    const flag = visible ? 1 : 0;
    let any = false;
    let changed = false;

    let pixelsPerRow = 0;
    let texData: Uint8Array | null = null;
    if (this._colorsAndFlagsTexture) {
      pixelsPerRow = OBJECTS_TEXTURE_WIDTH * PIXELS_PER_OBJECT;
      texData = textureData<Uint8Array>(this._colorsAndFlagsTexture);
    }

    for (const objectId of objectIds) {
      const obj = this._objects.get(objectId);
      if (!obj) continue;
      if (obj.visible === visible) continue;

      obj.visible = visible;
      const bufferOffset = obj.objectIndex * 16 + 2; // pixel 0, byte 2
      this._colorsAndFlagsBuffer[bufferOffset] = flag;

      if (texData) {
        const objX = (obj.objectIndex % OBJECTS_TEXTURE_WIDTH) * PIXELS_PER_OBJECT;
        const objY = Math.floor(obj.objectIndex / OBJECTS_TEXTURE_WIDTH);
        const dstOffset = (objY * pixelsPerRow + objX) * 4 + 2; // pixel 0, byte 2
        texData[dstOffset] = flag;
      }

      any = true;
      changed = true;
    }

    if (any && this._colorsAndFlagsTexture) {
      this._colorsAndFlagsTexture.needsUpdate = true;
    }
    if (changed) {
      this._visibilityRevision++;
    }
  }

  setObjectsOpacity(objectIds: string[], opacity: number, options: { keepColorOverride?: boolean } = {}): void {
    if (!objectIds || objectIds.length === 0) return;

    const nextOpacity = Math.min(1, Math.max(0, opacity));
    const keepColorOverride = options.keepColorOverride !== false;
    const updatedMaterialIndices = new Set<number>();

    let pixelsPerRow = 0;
    let texData: Uint8Array | null = null;
    let colorsTextureChanged = false;
    if (this._colorsAndFlagsTexture) {
      pixelsPerRow = OBJECTS_TEXTURE_WIDTH * PIXELS_PER_OBJECT;
      texData = textureData<Uint8Array>(this._colorsAndFlagsTexture);
    }

    let overrideTexData: Uint8Array | null = null;
    let overrideTextureChanged = false;
    if (this._colorOverrideTexture) {
      overrideTexData = textureData<Uint8Array>(this._colorOverrideTexture);
    }

    let passDirty = false;
    const encodedAlpha = encodeOpacityByte(nextOpacity);

    for (const objectId of objectIds) {
      const obj = this._objects.get(objectId);
      if (!obj) continue;

      const current = this._getMaterialPaletteEntry(obj.materialIndex) ?? {
        color: new Color(1, 1, 1),
        metalness: 0.5,
        roughness: 0.5,
        opacity: obj.opacity,
      };

      const hasOpacityChanged = Math.abs(obj.opacity - nextOpacity) > 1e-6;
      const shouldClearColorOverride = !keepColorOverride && obj.hasColorOverride;
      if (!hasOpacityChanged && !shouldClearColorOverride) continue;

      const triedMaterialIndex = this._tryGetOrCreateMaterialIndex(
        current.color,
        current.metalness,
        current.roughness,
        nextOpacity,
      );

      obj.opacity = nextOpacity;
      if (hasOpacityChanged) passDirty = true;

      const objX = (obj.objectIndex % OBJECTS_TEXTURE_WIDTH) * PIXELS_PER_OBJECT;
      const objY = Math.floor(obj.objectIndex / OBJECTS_TEXTURE_WIDTH);
      const dstOffset = (objY * pixelsPerRow + objX) * 4;
      const flagsOffset = obj.objectIndex * 16;

      if (triedMaterialIndex !== null && triedMaterialIndex !== obj.materialIndex) {
        obj.materialIndex = triedMaterialIndex;
        this._colorsAndFlagsBuffer[flagsOffset + 0] = triedMaterialIndex;
        if (texData) {
          texData[dstOffset + 0] = triedMaterialIndex;
        }
        colorsTextureChanged = true;
      }

      const paletteOpacity = this._materialPaletteBuffer[obj.materialIndex * 8 + 5]!;
      const useOpacityOverride = triedMaterialIndex === null && opacityNeedsOverride(paletteOpacity, nextOpacity);

      const prevFlags = this._colorsAndFlagsBuffer[flagsOffset + 1]!;
      let nextFlags = useOpacityOverride
        ? (prevFlags | OVERRIDE_FLAG_OPACITY)
        : (prevFlags & ~OVERRIDE_FLAG_OPACITY);

      if (shouldClearColorOverride) {
        obj.hasColorOverride = false;
        nextFlags &= ~OVERRIDE_FLAG_COLOR;
      }

      if (nextFlags !== prevFlags) {
        this._colorsAndFlagsBuffer[flagsOffset + 1] = nextFlags;
        if (texData) {
          texData[dstOffset + 1] = nextFlags;
        }
        colorsTextureChanged = true;
      }

      const nextAlphaByte = useOpacityOverride ? encodedAlpha : 255;
      const overrideOffset = obj.objectIndex * 4;
      if (this._colorOverrideBuffer[overrideOffset + 3] !== nextAlphaByte) {
        this._colorOverrideBuffer[overrideOffset + 3] = nextAlphaByte;
        if (overrideTexData) {
          const ovX = obj.objectIndex % OBJECTS_TEXTURE_WIDTH;
          const ovY = Math.floor(obj.objectIndex / OBJECTS_TEXTURE_WIDTH);
          overrideTexData[(ovY * OBJECTS_TEXTURE_WIDTH + ovX) * 4 + 3] = nextAlphaByte;
          overrideTextureChanged = true;
        }
      }

      if (triedMaterialIndex !== null) {
        updatedMaterialIndices.add(triedMaterialIndex);
      }
    }

    if (colorsTextureChanged && this._colorsAndFlagsTexture) {
      this._colorsAndFlagsTexture.needsUpdate = true;
    }

    if (overrideTextureChanged && this._colorOverrideTexture) {
      this._colorOverrideTexture.needsUpdate = true;
    }

    for (const materialIndex of updatedMaterialIndices) {
      this._syncMaterialPaletteTexture(materialIndex);
    }
    if (updatedMaterialIndices.size > 0 || passDirty) this._markPassDirty();
    this._syncRenderPassVisibility();
  }

  /**
   * 批量设置所有对象的可见性
   */
  setAllVisible(visible: boolean): void {
    const flag = visible ? 1 : 0;
    let changed = false;

    // 更新内部缓冲区
    for (const obj of this._objects.values()) {
      if (obj.visible !== visible) {
        changed = true;
      }
      obj.visible = visible;
      const flagsOffset = obj.objectIndex * 16 + 2;
      this._colorsAndFlagsBuffer[flagsOffset] = flag;
    }

    // 同步更新纹理数据
    if (this._colorsAndFlagsTexture) {
      const pixelsPerRow = OBJECTS_TEXTURE_WIDTH * PIXELS_PER_OBJECT;
      const texData = textureData<Uint8Array>(this._colorsAndFlagsTexture);

      for (const obj of this._objects.values()) {
        const objX = (obj.objectIndex % OBJECTS_TEXTURE_WIDTH) * PIXELS_PER_OBJECT;
        const objY = Math.floor(obj.objectIndex / OBJECTS_TEXTURE_WIDTH);
        const dstOffset = (objY * pixelsPerRow + objX) * 4 + 2; // pixel 0, byte 2
        texData[dstOffset] = flag;
      }

      this._colorsAndFlagsTexture.needsUpdate = true;
    }

    if (changed) {
      this._visibilityRevision++;
    }
  }

  /**
   * 设置对象矩阵（PDMS 世界毫米系，不含 `_globalModelMatrix`）：
   * 同步更新 CPU `_matricesBuffer`、GPU `_matricesTexture.image.data`（4 行像素）、对象世界包围盒与可见性修订号。
   */
  setObjectMatrix(objectId: string, matrix: Matrix4): void {
    const obj = this._objects.get(objectId);
    if (!obj) return;

    const srcOffset = obj.objectIndex * 16;
    matrix.toArray(this._matricesBuffer, srcOffset);

    const geoHandle = this._geometries.get(obj.geoHash);
    if (geoHandle) {
      obj.boundingBox.copy(this._computeDynamicObjectBoundingBox(geoHandle, matrix));
    }
    this._markObjectSpheresDirty();

    if (this._matricesTexture) {
      const data = this._matricesTexture.image ? textureData<Float32Array>(this._matricesTexture) : undefined;
      if (data) {
        const width = OBJECTS_TEXTURE_WIDTH;
        const objX = obj.objectIndex % width;
        const objY = Math.floor(obj.objectIndex / width) * 4;
        for (let row = 0; row < 4; row++) {
          const dstOffset = ((objY + row) * width + objX) * 4;
          if (dstOffset + 3 < data.length) {
            data[dstOffset] = this._matricesBuffer[srcOffset + row * 4]!;
            data[dstOffset + 1] = this._matricesBuffer[srcOffset + row * 4 + 1]!;
            data[dstOffset + 2] = this._matricesBuffer[srcOffset + row * 4 + 2]!;
            data[dstOffset + 3] = this._matricesBuffer[srcOffset + row * 4 + 3]!;
          }
        }
      }
      this._matricesTexture.needsUpdate = true;
    }
    this._visibilityRevision++;
  }

  /**
   * 读取对象在 `_matricesBuffer` 中的原始变换矩阵（PDMS 世界毫米系，不含 `_globalModelMatrix`）。
   */
  getObjectMatrix(objectId: string, target: Matrix4 = new Matrix4()): Matrix4 | null {
    const obj = this._objects.get(objectId);
    if (!obj) return null;
    return target.fromArray(this._matricesBuffer, obj.objectIndex * 16);
  }

  /**
   * 零拷贝读取已注册几何体的局部顶点与局部索引切片（供房间体 `panelTriMesh` 与直段 `detectPrism` 使用）。
   */
  getGeometryRawSlice(geoHash: string): { positions: Float32Array; indices: Uint32Array } | null {
    const handle = this._geometries.get(geoHash);
    if (!handle) return null;
    const vStart = handle.vertexBase * 3;
    const vEnd = (handle.vertexBase + handle.vertexCount) * 3;
    const iStart = handle.indexBase;
    const iEnd = handle.indexBase + handle.indexCount;
    return {
      positions: this._positionsBuffer.subarray(vStart, vEnd),
      indices: this._indicesBuffer.subarray(iStart, iEnd),
    };
  }

  // ========== 对象查询 ==========

  /**
   * 通过 objectId 获取对象
   */
  getObject(objectId: string): DTXObject | undefined {
    return this._objects.get(objectId);
  }

  getObjectOpacity(objectId: string): number | null {
    const obj = this._objects.get(objectId);
    return obj ? obj.opacity : null;
  }

  /**
   * 对象当前生效的颜色：有独立覆盖取覆盖值，否则取材质调色板里的基色（与着色器同一份数据）；对象不存在回 null。
   */
  getObjectColor(objectId: string, target: Color = new Color()): Color | null {
    const obj = this._objects.get(objectId);
    if (!obj) return null;
    if (obj.hasColorOverride) return target.copy(obj.colorOverride);
    const offset = obj.materialIndex * 8;
    return target.setRGB(
      this._materialPaletteBuffer[offset + 0] ?? 0,
      this._materialPaletteBuffer[offset + 1] ?? 0,
      this._materialPaletteBuffer[offset + 2] ?? 0,
    );
  }

  /**
   * 获取所有对象 ID
   */
  getAllObjectIds(): string[] {
    return Array.from(this._objects.keys());
  }

  /**
   * 回滚在指定对象数量之后追加的对象。
   *
   * 该操作只允许移除尾部增量，供上层在批量追加或 recompile 失败时恢复事务快照；
   * 调用后应重新编译 GPU 资源。
   */
  rollbackObjectsAddedAfter(existingObjectCount: number): void {
    if (!Number.isInteger(existingObjectCount) || existingObjectCount < 0 || existingObjectCount > this._objectCount) {
      throw new Error(`无效的 DTX 对象回滚位置: ${existingObjectCount}`);
    }
    if (existingObjectCount === this._objectCount) return;

    const previousObjectCount = this._objectCount;
    for (const object of this._objectsArray.slice(existingObjectCount)) {
      this._objects.delete(object.objectId);
    }
    this._objectsArray.length = existingObjectCount;
    this._objectCount = existingObjectCount;
    this._totalObjects = existingObjectCount;

    const lastObject = this._objectsArray.at(-1);
    this._drawTriangleCount = lastObject
      ? lastObject.primitiveOffset + Math.floor(lastObject.indexCount / 3)
      : 0;
    this._drawIndexCount = this._drawTriangleCount * 3;

    this._matricesBuffer.fill(0, existingObjectCount * 16, previousObjectCount * 16);
    this._colorsAndFlagsBuffer.fill(0, existingObjectCount * 16, previousObjectCount * 16);
    this._colorOverrideBuffer.fill(0, existingObjectCount * 4, previousObjectCount * 4);

    this._sceneBoundingBox.makeEmpty();
    for (const object of this._objectsArray) {
      this._sceneBoundingBox.union(object.boundingBox);
    }
    this._visibilityRevision++;
    this._markPassDirty();
  }

  /**
   * 把指定对象从图层里拿掉：真的释放对象槽，不是隐藏。留下的对象按原来的先后往前挪——
   * 下标、图元偏移重新连续，矩阵、颜色 / 标志、颜色覆盖跟着各自的对象走。
   *
   * 用处：整套替换（重载）时旧对象退场、加载中途叫停时把已经画出来的收回去。只隐藏的话，
   * 同一个节点每重载一次对象槽就多出一份（1888 件的 ZONE 重载一次变成 3776 个槽）。
   *
   * 只改 CPU 侧的表：GPU 纹理是按对象下标排的，调用后要 `recompile()`，中间不要让出主线程。
   * 不认识的 id 不理会。回真正拿掉的个数。
   */
  removeObjects(objectIds: Iterable<string>): number {
    const doomed = new Set<DTXObject>();
    for (const objectId of objectIds) {
      const object = this._objects.get(objectId);
      if (object) doomed.add(object);
    }
    if (doomed.size === 0) return 0;

    const previousCount = this._objectCount;
    const kept: DTXObject[] = [];
    let triangleCursor = 0;
    for (const object of this._objectsArray) {
      if (doomed.has(object)) {
        this._objects.delete(object.objectId);
        continue;
      }
      const from = object.objectIndex;
      const to = kept.length;
      if (from !== to) {
        // 往前挪一格以上：源和目的不重叠
        this._matricesBuffer.copyWithin(to * 16, from * 16, from * 16 + 16);
        this._colorsAndFlagsBuffer.copyWithin(to * 16, from * 16, from * 16 + 16);
        this._colorOverrideBuffer.copyWithin(to * 4, from * 4, from * 4 + 4);
        object.objectIndex = to;
      }
      if (object.primitiveOffset !== triangleCursor) {
        object.primitiveOffset = triangleCursor;
        // pixel 1：图元偏移（与 addObject 同一格）
        this._packUint32(this._colorsAndFlagsBuffer, to * 16 + 4, triangleCursor);
      }
      triangleCursor += Math.floor(object.indexCount / 3);
      kept.push(object);
    }
    this._objectsArray = kept;
    this._objectCount = kept.length;
    this._totalObjects = kept.length;
    this._drawTriangleCount = triangleCursor;
    this._drawIndexCount = triangleCursor * 3;

    this._matricesBuffer.fill(0, kept.length * 16, previousCount * 16);
    this._colorsAndFlagsBuffer.fill(0, kept.length * 16, previousCount * 16);
    this._colorOverrideBuffer.fill(0, kept.length * 4, previousCount * 4);

    this._sceneBoundingBox.makeEmpty();
    for (const object of kept) {
      this._sceneBoundingBox.union(object.boundingBox);
    }
    this._visibilityRevision++;
    this._markPassDirty();
    this._markObjectSpheresDirty();
    return doomed.size;
  }

  /**
   * 获取当前可见对象 ID 列表（基于对象 visible 标志）。
   */
  getVisibleObjectIds(): string[] {
    const result: string[] = [];
    for (const [objectId, obj] of this._objects) {
      if (obj.visible) {
        result.push(objectId);
      }
    }
    return result;
  }

  /**
   * 查询指定对象是否可见
   */
  isObjectVisible(objectId: string): boolean {
    const obj = this._objects.get(objectId);
    return !!obj && obj.visible;
  }

  /**
   * 获取对象包围盒
   */
  getObjectBoundingBox(objectId: string): Box3 | null {
    return this.getObjectBoundingBoxInto(objectId, new Box3());
  }

  /**
   * 获取对象包围盒（写入到 target，避免大量 Box3 分配）
   */
  getObjectBoundingBoxInto(objectId: string, target: Box3): Box3 | null {
    const obj = this._objects.get(objectId);
    if (!obj) return null;
    return target.copy(obj.boundingBox).applyMatrix4(this._globalModelMatrix);
  }

  /**
   * 对象的「几何局部盒 + 世界矩阵」这一对（云线空间范围体 2026-09-14 方案 §4.1 / §15 ①）。
   *
   * - `localBox` = 该 geoHash 全顶点扫描出的局部包围盒（`addGeometry` 时缓存于 `_geometryLocalBBoxes`），
   *   **不是** `obj.boundingBox`——后者在服务端给了预算 AABB 且不「可疑」时直接采用预算盒，从它反推角点会与真实变换盒不一致；
   * - `worldMatrix` = `globalModelMatrix × instanceMatrix`，**已含全局矩阵，只乘一次**，调用方不得再乘 `getGlobalModelMatrix()`。
   *
   * 写入调用方传入的 `Box3` / `Matrix4`，零分配、不切 BufferGeometry。返回 false = 对象不存在 / 几何句柄缺失。
   */
  getObjectLocalBoxAndWorldMatrixInto(objectId: string, localBox: Box3, worldMatrix: Matrix4): boolean {
    const obj = this._objects.get(objectId);
    if (!obj) return false;
    let cached = this._geometryLocalBBoxes.get(obj.geoHash);
    if (!cached) {
      const handle = this._geometries.get(obj.geoHash);
      if (!handle) return false;
      cached = this._computeGeometryLocalBBox(handle);
    }
    localBox.copy(cached);
    worldMatrix.fromArray(this._matricesBuffer, obj.objectIndex * 16);
    worldMatrix.premultiply(this._globalModelMatrix);
    return true;
  }

  /**
   * 通过索引获取对象 ID
   */
  getObjectIdByIndex(index: number): string | null {
    const obj = this._objectsArray[index];
    return obj ? obj.objectId : null;
  }

  /**
   * 获取对象的几何体和变换矩阵 (用于 Outline)
   */
  getObjectGeometryData(objectId: string): {
    geometry: BufferGeometry;
    matrix: Matrix4;
  } | null {
    const obj = this._objects.get(objectId);
    if (!obj) return null;

    // 获取几何体句柄
    const geoHandle = this._geometries.get(obj.geoHash);
    if (!geoHandle) return null;

    // 为 Outline 构造“真实几何体”（DTXGeometry 为虚拟属性，无法用于 OutlinePass）
    let geometry = this._outlineGeometryCache.get(obj.geoHash) || null;
    if (geometry) {
      // LRU touch
      this._outlineGeometryCache.delete(obj.geoHash);
      this._outlineGeometryCache.set(obj.geoHash, geometry);
    } else {
      const vStart = geoHandle.vertexBase * 3;
      const vEnd = (geoHandle.vertexBase + geoHandle.vertexCount) * 3;
      const iStart = geoHandle.indexBase;
      const iEnd = geoHandle.indexBase + geoHandle.indexCount;

      const positions = this._positionsBuffer.slice(vStart, vEnd);
      const normals = this._normalsBuffer.slice(vStart, vEnd);
      const indices = this._indicesBuffer.slice(iStart, iEnd);

      if (
        !this._isFiniteTypedArray(positions) ||
        !this._isLocalIndicesValid(indices, geoHandle.vertexCount)
      ) {
        this._warnInvalidOutlineGeometry(obj.geoHash, {
          objectId,
          vertexCount: geoHandle.vertexCount,
          indexCount: geoHandle.indexCount,
        });
        return null;
      }

      geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(positions, 3));
      geometry.setAttribute('normal', new BufferAttribute(normals, 3));
      geometry.setIndex(new BufferAttribute(indices, 1));
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();

      this._outlineGeometryCache.set(obj.geoHash, geometry);
      if (this._outlineGeometryCache.size > this._outlineGeometryCacheLimit) {
        const oldest = this._outlineGeometryCache.entries().next().value as [string, BufferGeometry] | undefined;
        if (oldest) {
          const [oldestKey, oldestGeometry] = oldest;
          this._outlineGeometryCache.delete(oldestKey);
          oldestGeometry.dispose();
        }
      }
    }

    // 从矩阵缓冲区读取变换矩阵
    const matrix = new Matrix4();
    matrix.fromArray(this._matricesBuffer, obj.objectIndex * 16);
    matrix.premultiply(this._globalModelMatrix);

    return {
      geometry,
      matrix
    };
  }

  private _isFiniteTypedArray(values: ArrayLike<number>): boolean {
    for (let i = 0; i < values.length; i++) {
      if (!Number.isFinite(values[i]!)) return false;
    }
    return true;
  }

  private _isLocalIndicesValid(
    indices: ArrayLike<number>,
    vertexCount: number,
  ): boolean {
    for (let i = 0; i < indices.length; i++) {
      const index = Number(indices[i]);
      if (!Number.isInteger(index) || index < 0 || index >= vertexCount) {
        return false;
      }
    }
    return true;
  }

  private _warnInvalidOutlineGeometry(
    geoHash: string,
    context: {
      objectId: string;
      vertexCount: number;
      indexCount: number;
    },
  ): void {
    if (this._invalidOutlineGeoHashes.has(geoHash)) return;
    this._invalidOutlineGeoHashes.add(geoHash);
    console.warn('[DTX] 跳过无效 outline 几何', {
      geoHash,
      ...context,
    });
  }

  /**
   * 🔧 调试：从 GPU DataTexture 反解对象参数，并校验 primitive->object 映射区间
   *
   * 典型用途：debugRefno 下发现“只显示一个部件/像所有图元都映射到同一 object”时，
   * 用本方法确认 primitiveToObjectTexture、colorsAndFlagsTexture 的打包与 shader 解包是否一致。
   */
  debugValidateGpuMappings(
    objectIds: string[],
    options: {
      /** 每个对象区间内采样上限（区间过大时会抽样） */
      maxPrimitiveSamplesPerObject?: number;
      /** primitiveToObjectTexture 区间统计最多输出的 unique 值数量 */
      maxUniqueObjectIndexReport?: number;
      /** 是否打印每个对象的详细对比（否则仅输出异常项） */
      verbose?: boolean;
    } = {}
  ): void {
    // 仅在 DTXLayer debug 模式下启用，避免线上产生额外开销/日志
    if (!this._debug) return;

    const {
      maxPrimitiveSamplesPerObject = 2000,
      maxUniqueObjectIndexReport = 10,
      verbose = true
    } = options;

    if (!this._compiled) {
      console.warn('[DTX][DEBUG] 尚未 compile()，无法进行 GPU 反解诊断');
      return;
    }
    if (!this._colorsAndFlagsTexture || !this._primitiveToObjectTexture) {
      console.warn('[DTX][DEBUG] 缺少 colorsAndFlagsTexture 或 primitiveToObjectTexture');
      return;
    }

    const colorsTexData = textureData<Uint8Array | undefined>(this._colorsAndFlagsTexture);
    const primTexData = textureData<Uint32Array | undefined>(this._primitiveToObjectTexture);
    if (!colorsTexData || !primTexData) {
      console.warn('[DTX][DEBUG] DataTexture.image.data 为空，无法进行 GPU 反解诊断');
      return;
    }

    const colorsTexWidth = OBJECTS_TEXTURE_WIDTH * PIXELS_PER_OBJECT;
    const unpack32 = (offset: number): number => {
      // 与 shader 保持一致：uint unpack32(uvec4 packed) { (r<<24)|(g<<16)|(b<<8)|a }
      const r = colorsTexData[offset] ?? 0;
      const g = colorsTexData[offset + 1] ?? 0;
      const b = colorsTexData[offset + 2] ?? 0;
      const a = colorsTexData[offset + 3] ?? 0;
      return (((r << 24) | (g << 16) | (b << 8) | a) >>> 0);
    };

    const decodeGpuFlagsForObjectIndex = (objectIndex: number) => {
      const objX = (objectIndex % OBJECTS_TEXTURE_WIDTH) * PIXELS_PER_OBJECT;
      const objY = Math.floor(objectIndex / OBJECTS_TEXTURE_WIDTH);
      const base0 = (objY * colorsTexWidth + (objX + 0)) * 4;
      const base1 = (objY * colorsTexWidth + (objX + 1)) * 4;
      const base2 = (objY * colorsTexWidth + (objX + 2)) * 4;
      const base3 = (objY * colorsTexWidth + (objX + 3)) * 4;

      return {
        materialIndex: colorsTexData[base0 + 0] ?? 0,
        hasColorOverride: ((colorsTexData[base0 + 1] ?? 0) & OVERRIDE_FLAG_COLOR) !== 0,
        visibleFlag: colorsTexData[base0 + 2] ?? 0,
        selectedFlag: colorsTexData[base0 + 3] ?? 0,
        primitiveOffset: unpack32(base1),
        vertexBase: unpack32(base2),
        indexOffset: unpack32(base3)
      };
    };

    const problems: Record<string, any>[] = [];
    const summaries: Record<string, any>[] = [];

    for (const objectId of objectIds) {
      const obj = this._objects.get(objectId);
      if (!obj) {
        problems.push({ objectId, error: 'objectId 未注册到 DTXLayer' });
        continue;
      }

      const gpu = decodeGpuFlagsForObjectIndex(obj.objectIndex);
      const cpu = {
        objectIndex: obj.objectIndex,
        geoHash: obj.geoHash,
        primitiveOffset: obj.primitiveOffset,
        vertexBase: obj.vertexBase,
        indexOffset: obj.indexOffset,
        indexCount: obj.indexCount,
        visible: obj.visible,
        materialIndex: obj.materialIndex,
        hasColorOverride: obj.hasColorOverride
      };

      const triangleCount = Math.floor(obj.indexCount / 3);
      const start = obj.primitiveOffset;
      const end = start + triangleCount;
      const segLen = Math.max(0, end - start);

      // 统计 primitiveToObjectTexture 在该对象区间内的 unique objectIndex 分布
      const counts = new Map<number, number>();
      if (segLen > 0) {
        const step = segLen > maxPrimitiveSamplesPerObject
          ? Math.ceil(segLen / maxPrimitiveSamplesPerObject)
          : 1;
        for (let p = start; p < end && p < primTexData.length; p += step) {
          const v = primTexData[p] ?? 0;
          counts.set(v, (counts.get(v) || 0) + 1);
        }
      }

      const topUniques = Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, maxUniqueObjectIndexReport)
        .map(([k, v]) => ({ objectIndex: k, samples: v }));

      const mappingLooksWrong = counts.size > 0 && (counts.size > 1 || !counts.has(obj.objectIndex));

      const mismatch: Record<string, any> = {};
      const checkEq = (key: string, a: any, b: any) => {
        if (a !== b) mismatch[key] = { cpu: a, gpu: b };
      };

      checkEq('materialIndex', cpu.materialIndex, gpu.materialIndex);
      checkEq('hasColorOverride', cpu.hasColorOverride, gpu.hasColorOverride);
      checkEq('visibleFlag', cpu.visible ? 1 : 0, gpu.visibleFlag);
      checkEq('primitiveOffset', cpu.primitiveOffset, gpu.primitiveOffset);
      checkEq('vertexBase', cpu.vertexBase, gpu.vertexBase);
      checkEq('indexOffset', cpu.indexOffset, gpu.indexOffset);

      const summary = {
        objectId,
        geoHash: cpu.geoHash,
        objectIndex: cpu.objectIndex,
        triangleCount,
        primitiveRange: `[${start}, ${end})`,
        primitiveSamples: segLen > 0 ? Math.min(segLen, maxPrimitiveSamplesPerObject) : 0,
        primitiveToObjectTop: topUniques
      };
      summaries.push(summary);

      if (Object.keys(mismatch).length > 0 || mappingLooksWrong) {
        problems.push({
          ...summary,
          flagsMismatch: Object.keys(mismatch).length > 0 ? mismatch : null,
          mappingLooksWrong
        });
      } else if (verbose) {
        // verbose 时也保留正常项，便于对照
        // （不放进 problems，避免误导）
      }
    }

    console.groupCollapsed?.(`[DTX][DEBUG] GPU 映射诊断: objects=${objectIds.length}, problems=${problems.length}`);
    if (verbose) {
      console.log('[DTX][DEBUG] 汇总（每对象 primitiveToObjectTop 为采样统计）:');
      try {
        console.table(summaries);
      } catch {
        console.log(summaries);
      }
    }
    if (problems.length > 0) {
      console.warn('[DTX][DEBUG] 异常项（flagsMismatch / mappingLooksWrong）:');
      try {
        console.table(problems);
      } catch {
        console.warn(problems);
      }
    }
    console.groupEnd?.();
  }

  /**
   * 射线与指定对象求交，返回最近交点与三角形
   */
  raycastObject(
    objectId: string,
    origin: Vector3,
    direction: Vector3
  ): { point: Vector3; distance: number; triangle: [Vector3, Vector3, Vector3] } | null {
    const obj = this._objects.get(objectId);
    if (!obj) return null;
    if (!obj.visible) return null;

    const geoHandle = this._geometries.get(obj.geoHash);
    if (!geoHandle) return null;

    const ray = new Ray(origin, direction);
    const boxHit = new Vector3();
    // 注意：obj.boundingBox 为“对象矩阵”下的 world bbox；全局变换需在求交前应用
    const worldBox = obj.boundingBox.clone().applyMatrix4(this._globalModelMatrix);
    if (!ray.intersectBox(worldBox, boxHit)) {
      return null;
    }

    const matrix = new Matrix4();
    matrix.fromArray(this._matricesBuffer, obj.objectIndex * 16);
    matrix.premultiply(this._globalModelMatrix);

    const tempA = new Vector3();
    const tempB = new Vector3();
    const tempC = new Vector3();
    const tempHit = new Vector3();
    let closestDistance = Infinity;
    let closestPoint: Vector3 | null = null;
    let closestTriangle: [Vector3, Vector3, Vector3] | null = null;

    const indexStart = obj.indexOffset;
    const indexEnd = obj.indexOffset + obj.indexCount;
    const vertexBase = geoHandle.vertexBase;

    for (let i = indexStart; i < indexEnd; i += 3) {
      const ia = this._indicesBuffer[i]!;
      const ib = this._indicesBuffer[i + 1]!;
      const ic = this._indicesBuffer[i + 2]!;

      const aIdx = (vertexBase + ia) * 3;
      const bIdx = (vertexBase + ib) * 3;
      const cIdx = (vertexBase + ic) * 3;

      tempA.set(
        this._positionsBuffer[aIdx]!,
        this._positionsBuffer[aIdx + 1]!,
        this._positionsBuffer[aIdx + 2]!
      ).applyMatrix4(matrix);
      tempB.set(
        this._positionsBuffer[bIdx]!,
        this._positionsBuffer[bIdx + 1]!,
        this._positionsBuffer[bIdx + 2]!
      ).applyMatrix4(matrix);
      tempC.set(
        this._positionsBuffer[cIdx]!,
        this._positionsBuffer[cIdx + 1]!,
        this._positionsBuffer[cIdx + 2]!
      ).applyMatrix4(matrix);

      const hit = ray.intersectTriangle(tempA, tempB, tempC, false, tempHit);
      if (!hit) continue;

      const distance = origin.distanceTo(tempHit);
      if (distance < closestDistance) {
        closestDistance = distance;
        closestPoint = tempHit.clone();
        closestTriangle = [tempA.clone(), tempB.clone(), tempC.clone()];
      }
    }

    if (!closestPoint || !closestTriangle) {
      return null;
    }

    return {
      point: closestPoint,
      distance: closestDistance,
      triangle: closestTriangle
    };
  }

  /**
   * 计算点到指定对象的最近点（用于点到面测量 / 构件最近点采样）
   * - 支持传入 `maxDistance` 上界：先用对象世界 AABB 距离下界剪枝，遍历三角形时再用每三角形 AABB 距离下界剪枝；
   *   剪枝在数学上与全量遍历完全等价（不丢解），显著减少大网格上的 `closestPointToPoint` 调用。
   * - 返回最近点、距离与对应三角形；无解或超出 `maxDistance` 返回 `null`。
   */
  closestPointToObject(
    objectId: string,
    point: Vector3,
    maxDistance?: number,
  ): { point: Vector3; distance: number; triangle: [Vector3, Vector3, Vector3] } | null {
    const hasMaxDistance = typeof maxDistance === 'number' && Number.isFinite(maxDistance) && maxDistance >= 0;
    let bestDistSq = hasMaxDistance ? maxDistance * maxDistance : Infinity;

    const worldBox = this.getObjectBoundingBox(objectId);
    if (worldBox && !worldBox.isEmpty() && worldBox.distanceToPoint(point) ** 2 > bestDistSq) {
      return null;
    }

    const data = this.getObjectGeometryData(objectId);
    if (!data) return null;

    const { geometry, matrix } = data;
    const posAttr = geometry.getAttribute('position') as BufferAttribute | undefined;
    const idxAttr = geometry.getIndex() as BufferAttribute | null;
    if (!posAttr) return null;

    const tri = new Triangle();
    const a = new Vector3();
    const b = new Vector3();
    const c = new Vector3();
    const tmp = new Vector3();

    const px = point.x;
    const py = point.y;
    const pz = point.z;

    let found = false;
    const bestPoint = new Vector3();
    const bestA = new Vector3();
    const bestB = new Vector3();
    const bestC = new Vector3();

    const indexCount = idxAttr ? idxAttr.count : posAttr.count;
    for (let i = 0; i + 2 < indexCount; i += 3) {
      const ia = idxAttr ? idxAttr.getX(i) : i;
      const ib = idxAttr ? idxAttr.getX(i + 1) : i + 1;
      const ic = idxAttr ? idxAttr.getX(i + 2) : i + 2;

      a.fromBufferAttribute(posAttr, ia).applyMatrix4(matrix);
      b.fromBufferAttribute(posAttr, ib).applyMatrix4(matrix);
      c.fromBufferAttribute(posAttr, ic).applyMatrix4(matrix);

      // 三角形 AABB 距离下界剪枝：若点到三角形外接盒的平方距离已超过当前最优，无需执行点到三角形投影
      if (Number.isFinite(bestDistSq)) {
        const minX = a.x < b.x ? (a.x < c.x ? a.x : c.x) : (b.x < c.x ? b.x : c.x);
        const maxX = a.x > b.x ? (a.x > c.x ? a.x : c.x) : (b.x > c.x ? b.x : c.x);
        const dx = px < minX ? minX - px : (px > maxX ? px - maxX : 0);
        const dx2 = dx * dx;
        if (dx2 > bestDistSq) continue;

        const minY = a.y < b.y ? (a.y < c.y ? a.y : c.y) : (b.y < c.y ? b.y : c.y);
        const maxY = a.y > b.y ? (a.y > c.y ? a.y : c.y) : (b.y > c.y ? b.y : c.y);
        const dy = py < minY ? minY - py : (py > maxY ? py - maxY : 0);
        const dxy2 = dx2 + dy * dy;
        if (dxy2 > bestDistSq) continue;

        const minZ = a.z < b.z ? (a.z < c.z ? a.z : c.z) : (b.z < c.z ? b.z : c.z);
        const maxZ = a.z > b.z ? (a.z > c.z ? a.z : c.z) : (b.z > c.z ? b.z : c.z);
        const dz = pz < minZ ? minZ - pz : (pz > maxZ ? pz - maxZ : 0);
        if (dxy2 + dz * dz > bestDistSq) continue;
      }

      tri.set(a, b, c);
      tri.closestPointToPoint(point, tmp);

      const d2 = tmp.distanceToSquared(point);
      if (d2 < bestDistSq || (!found && d2 <= bestDistSq)) {
        found = true;
        bestDistSq = d2;
        bestPoint.copy(tmp);
        bestA.copy(a);
        bestB.copy(b);
        bestC.copy(c);
      }
    }

    if (!found || !Number.isFinite(bestDistSq)) return null;

    return {
      point: bestPoint.clone(),
      distance: Math.sqrt(bestDistSq),
      triangle: [bestA.clone(), bestB.clone(), bestC.clone()],
    };
  }

  /**
   * 获取所有对象及其包围盒 (用于构建 K-D 树)
   */
  getAllObjectsWithBounds(): { objectId: string; boundingBox: Box3 }[] {
    const result: { objectId: string; boundingBox: Box3 }[] = [];
    for (const [objectId, obj] of this._objects) {
      result.push({
        objectId,
        boundingBox: obj.boundingBox.clone().applyMatrix4(this._globalModelMatrix)
      });
    }
    return result;
  }

  /**
   * 收集与 worldBox（场景世界坐标）相交的对象及其**局部**包围盒（未乘全局矩阵，
   * 调用方按需变换）。查询框先变回局部空间，逐对象只做一次 AABB 相交测试、不分配，
   * 整库装载后也能在每次重排版时调用（尺寸系统的标签避让用它取标签周围的构件包围盒）。
   * `visibleOnly` 时跳过隐藏对象；全局矩阵不可逆时返回空。
   */
  collectObjectBoundsIntersecting(
    worldBox: Box3,
    options?: { visibleOnly?: boolean },
  ): { objectId: string; boundingBox: Box3 }[] {
    const result: { objectId: string; boundingBox: Box3 }[] = [];
    if (worldBox.isEmpty() || this._globalModelMatrix.determinant() === 0) return result;
    const localQuery = worldBox.clone().applyMatrix4(this._globalModelMatrix.clone().invert());
    const visibleOnly = options?.visibleOnly === true;
    for (const obj of this._objects.values()) {
      if (visibleOnly && !obj.visible) continue;
      if (obj.boundingBox.isEmpty() || !obj.boundingBox.intersectsBox(localQuery)) continue;
      result.push({ objectId: obj.objectId, boundingBox: obj.boundingBox.clone() });
    }
    return result;
  }

  /**
   * 检查对象是否存在
   */
  hasObject(objectId: string): boolean {
    return this._objects.has(objectId);
  }

  /**
   * 检查几何体是否已经注册到当前 layer。
   */
  hasGeometry(geoHash: string): boolean {
    return this._geometries.has(geoHash);
  }

  /**
   * 获取对象数量
   */
  get objectCount(): number {
    return this._objects.size;
  }

  /**
   * 当前可见性/结构版本号（addObject / setObjectVisible / setObjectsVisible / setAllVisible 会递增）。
   */
  get visibilityRevision(): number {
    return this._visibilityRevision;
  }

  // ========== 统计信息 ==========

  /**
   * 获取统计信息
   */
  getStats(): {
    totalVertices: number;
    totalIndices: number;
    totalObjects: number;
    drawIndexCount: number;
    drawTriangleCount: number;
    maxVertices: number;
    maxIndices: number;
    maxObjects: number;
    uniqueGeometries: number;
    uniqueMaterials: number;
    compiled: boolean;
    } {
    return {
      totalVertices: this._totalVertices,
      totalIndices: this._totalIndices,
      totalObjects: this._totalObjects,
      drawIndexCount: this._drawIndexCount,
      drawTriangleCount: this._drawTriangleCount,
      maxVertices: this._maxVertices,
      maxIndices: this._maxIndices,
      maxObjects: this._maxObjects,
      uniqueGeometries: this._geometries.size,
      uniqueMaterials: this._materialCount,
      compiled: this._compiled
    };
  }

  // getBoundingBox 已移动到上面

  // ========== 资源释放 ==========

  /**
   * 释放资源
   */
  dispose(): void {
    this._lodDisposed = true;
    for (const notify of this._lodInvalidated) notify();
    this._lodInvalidated.clear();
    this.removeFromScene();

    for (const [, geometry] of this._outlineGeometryCache) {
      geometry.dispose();
    }
    this._outlineGeometryCache.clear();

    // 释放纹理
    this._positionsTexture?.dispose();
    this._indicesTexture?.dispose();
    this._normalsTexture?.dispose();
    this._matricesTexture?.dispose();
    this._colorsAndFlagsTexture?.dispose();
    this._primitiveToObjectTexture?.dispose();
    this._lodTexture?.dispose();
    this._materialPaletteTexture?.dispose();
    this._colorOverrideTexture?.dispose();

    // 释放渲染对象
    this._geometry?.dispose();
    this._material?.dispose();
    this._transparentMaterial?.dispose();
    this._pickingMaterial?.dispose();

    // 清理引用
    this._geometries.clear();
    this._lod1Geometries.clear();
    this._objects.clear();
    this._objectsArray = [];
    this._materialPalette.clear();
    this._materialCount = 0;
    this._paletteFullWarned = false;

    if (this._debug) {
      console.log('🗑️ DTXLayer 已释放');
    }
  }
}
