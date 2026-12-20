import { computed, reactive, ref, watch, type Ref } from 'vue';

import { Box3, Matrix4, Vector3 } from 'three';

import type {
  FetchNegativeNounsFn,
  QueryNearbyByPositionFn,
  QueryNearbyByRefnoFn,
  QueryNearbyRefnosFn,
  QuerySpatialIndexFn,
  SpatialNearbyParams as ApiSpatialNearbyParams,
  SpatialNearbyResult as ApiSpatialNearbyResult,
  SpatialQueryResult as ApiSpatialQueryResult,
  SpatialQueryResultItem as ApiSpatialQueryResultItem,
  SpatialQuerySortParam,
  SpatialRoomsResult as ApiSpatialRoomsResult,
  SpatialTreeLeafNode,
  SpatialTreeLeafSelector,
  SpatialTreeRead,
  SpatialTreeResult,
  SpatialTreeTubeNode,
  SpatialTreeUnitNode,
} from '@/api/genModelSpatialApi';
import type { AttributeSource } from '@/model-source/ports';
import type { DtxCompatViewer } from '@/viewer/dtx/DtxCompatViewer';

import { isGenModelV1ApiError } from '@/api/genModelV1Api';
import { sceneCompanionsOf } from '@/composables/deliveryUnitScene';
import { confirmAdditionalModels, LARGE_BATCH_LOAD_CONFIRM_THRESHOLD, spatialSceneBatch } from '@/composables/spatialBatch';
import {
  assertCompatibleTree,
  assertMatchRevision,
  branUnitRefnosCoveredBy,
  filterTreeLeaves,
  forEachTreeLeaf,
  fullMatchesFromTree,
  mergeTreeLeaves,
  SpatialRevisionError,
  treeLeafKey,
  treeNodeLeavesInline,
  treeToNearbyResult,
  tubeKey,
} from '@/composables/spatialTree';
import { membershipOf } from '@/composables/spatialTreeRevision';
import { ensureDbMetaInfoLoaded, getDbnumByRefno, tryGetDbnumByRefno } from '@/composables/useDbMetaInfo';
import {
  findNounByRefnoAcrossAllDbnos,
  findSpecValueByRefnoAcrossAllDbnos,
  isDtxTubeSegmentHidden,
  loadDtxAabbProxyRefnos,
  loadDbnoInstancesForVisibleRefnosDtx,
} from '@/composables/useDbnoInstancesDtxLoader';
import { enterRoomView, exitRoomView } from '@/composables/useRoomClip';
import { useSelectionStore } from '@/composables/useSelectionStore';
import { useToolStore } from '@/composables/useToolStore';
import { showModelByRefnosWithAck, useViewerContext, waitForViewerReady } from '@/composables/useViewerContext';
import { getModelSource } from '@/model-source';
import {
  type SpatialQueryAabb,
  type SpatialQueryCapabilities,
  type SpatialQueryCenterSource,
  type SpatialQueryDbnumGroupCount,
  type SpatialQueryDraft,
  type SpatialQueryFilterOptions,
  type SpatialQueryFilters,
  type SpatialQueryFullMatchSet,
  type SpatialQueryGroupDimension,
  type SpatialQueryMode,
  type SpatialQueryPoint,
  type SpatialTreeExpansion,
  type SpatialQueryRequest,
  type SpatialQueryResultGroup,
  type SpatialQueryResultItem,
  type SpatialQueryResultSet,
  type SpatialQueryRoomOption,
  type SpatialQueryRoomSelection,
  type SpatialQueryRoomsStatus,
  type SpatialQueryRoomStatus,
  type SpatialQueryServerCenter,
  type SpatialQueryShape,
  type SpatialQuerySortBy,
  type SpatialResultView,
  type SpatialQueryStatus,
} from '@/types/spatialQuery';
import { getSpecValueName } from '@/types/spec';
import { modelOperationError } from '@/utils/modelOperationError';
import { nounLabel } from '@/utils/propertyDisplay';
import { beginCameraIntent } from '@/viewer/camera/cameraIntent';

type ViewerLike = {
  scene: {
    objects: Record<string, { id: string; visible?: boolean; aabb?: [number, number, number, number, number, number] }>;
    objectIds: string[];
    selectedObjectIds: string[];
    getLoadedRefnos?: () => string[];
    getAABB: (refnos: string[]) => [number, number, number, number, number, number] | null;
    /** 目标含子树的并集盒（`DtxCompatScene.getSubtreeAABB`）；旧查看器 / 测试桩没有它时退回 `getAABB`。 */
    getSubtreeAABB?: (refnos: string[]) => [number, number, number, number, number, number] | null;
    setObjectsVisible: (refnos: string[], visible: boolean) => void;
    setObjectsSelected: (refnos: string[], selected: boolean) => void;
    setObjectsXRayed: (refnos: string[], xrayed: boolean) => void;
    ensureRefnos: (refnos: string[]) => void;
    /** 逐段眼睛（T4，`DtxCompatScene.setTubeSegmentsVisible`）：回真正作用到了的直段键；旧查看器 / 测试桩没有它时直段眼睛不可用。 */
    setTubeSegmentsVisible?: (keys: string[], visible: boolean) => string[];
    /** null 表示这段直管未加载，false 表示已加载但不可见。 */
    isTubeSegmentVisible?: (key: string) => boolean | null;
  };
  cameraFlight: {
    flyTo: (options: { aabb?: [number, number, number, number, number, number] | null; duration?: number; fit?: boolean }) => void;
  };
};

type ViewerRuntimeLike = ViewerLike & {
  __dtxLayer?: unknown;
  __dtxAfterInstancesLoaded?: (dbno: number, loadedRefnos: string[], options?: { autoFit?: boolean }) => void;
};

type Aabb6 = [number, number, number, number, number, number];

/** `DTXLayer.getGlobalModelMatrix()` 的最小形状（列主序 16 元素）；测试桩只需给这一个方法。 */
type DtxLayerMatrixSource = {
  getGlobalModelMatrix?: () => { elements: ArrayLike<number> } | null | undefined;
};

type SelectionLike = {
  selectedRefno: Ref<string | null>;
  /** 写全局选中（属性面板 / 模型树跟着走），与查看器点选同一条路（`ViewerPanel` 拾取 → `setSelectedRefno`）；测试桩可不给。 */
  setSelectedRefno?: (refno: string | null) => void;
};

type ToolStoreLike = {
  toolMode?: Readonly<Ref<string>>;
  pickedQueryCenter: Ref<{ entityId: string; worldPos: [number, number, number] } | null>;
  setToolMode: (mode: string) => void;
  setPickedQueryCenter: (value: { entityId: string; worldPos: [number, number, number] } | null) => void;
};

type BatchLoadOptions = {
  signal?: AbortSignal;
  flyTo?: boolean;
  /** 结果自带的 refno → dbnum（gen-model-v1 服务端直接给）；有它就不再按 refno 查库号，缺失的才 `getDbnumByRefno` */
  dbnumByRefno?: ReadonlyMap<string, number>;
};

type BatchLoadResult = {
  ok: string[];
  fail: { refno: string; error: string | null }[];
};

type BatchLoadRefnosFn = (refnos: string[], options?: BatchLoadOptions) => Promise<BatchLoadResult>;

/**
 * 四个取数点都可注入（测试 / 宿主替换）；不注入时一律经 `getModelSource().spatial` 取——
 * legacy 下与直接调 `genModelSpatialApi.ts` 逐字相同，gen-model-v1 下由其适配器接 `/api/v1/spatial/*`
 * （plan 2026-09-13 空间范围查询 P2 立端口、P3 接 v1）。函数签名保持旧 API 便捷函数的形状，既有调用方 / 用例不改。
 */
type SpatialQueryStoreOptions = {
  viewerRef?: Ref<ViewerLike | null>;
  selection?: SelectionLike;
  toolStore?: ToolStoreLike;
  queryNearbyByPosition?: QueryNearbyByPositionFn;
  queryNearbyByRefno?: QueryNearbyByRefnoFn;
  queryNearbyRefnos?: QueryNearbyRefnosFn;
  querySpatialIndex?: QuerySpatialIndexFn;
  fetchNegativeNouns?: FetchNegativeNounsFn;
  /** 在册房间清单（`SpatialSource.rooms()`，ADR 0067）；不注入经 `getModelSource().spatial.rooms()` */
  fetchRooms?: () => Promise<ApiSpatialRoomsResult>;
  /** 某构件所在房间（`SpatialSource.roomsOf()`）；不注入经 `getModelSource().spatial.roomsOf()` */
  roomsOf?: (refno: string) => Promise<string[]>;
  /** 房间层级树（`SpatialSource.tree()`，ADR 0068）；不注入经 `getModelSource().spatial.tree()` */
  fetchTree?: (params: ApiSpatialNearbyParams, only?: SpatialTreeRead) => Promise<SpatialTreeResult>;
  createRequestId?: () => string;
  batchLoadRefnos?: BatchLoadRefnosFn;
  /**
   * 「管件带直段」（2026-09-21，`deliveryUnitScene.ts`）：一批结果构件 + 树里被整个盖住的 BRAN 单元 → 场景里还该跟着一起
   * 显隐 / 隔离的 refno（BRAN 自己——直管挂在这儿——+ 记录缓存里它的全部构件）。缺省 `sceneCompanionsOf`（只读记录缓存）；测试注桩。
   */
  sceneCompanions?: (refnos: string[], branUnitRefnos: string[]) => string[];
};

/** 各模式的默认排序：范围查询更关心分专业浏览，距离查询更关心由近及远。 */
const DEFAULT_SORT_BY_MODE: Record<SpatialQueryMode, SpatialQuerySortBy> = {
  range: 'specThenDistance',
  distance: 'distanceAsc',
};

function createDefaultDraft(): SpatialQueryDraft {
  return {
    mode: 'distance',
    resultView: 'tree',
    includeIntersectingRooms: false,
    rangeCenterSource: 'selected',
    distanceCenterSource: 'refno',
    refno: '',
    center: { x: 0, y: 0, z: 0 },
    radius: 5000,
    shape: 'sphere',
    nounText: '',
    keyword: '',
    onlyLoaded: false,
    onlyVisible: false,
    includeNegative: false,
    specValues: [],
    rooms: [],
    limit: 100,
    sortBy: DEFAULT_SORT_BY_MODE.distance,
  };
}

/**
 * 负实体 noun 运行时注册表。
 *
 * 唯一事实源在服务端（rs-core TOTAL_NEG_NOUN_NAMES，经
 * `/api/sqlite-spatial/negative-nouns` 暴露）；前端不再自带硬编码清单，
 * 避免两边各改一份导致本地/服务端过滤口径漂移。
 * 查询响应里的 `filter_options.is_negative` 作为增量补充：
 * 端点偶发不可用时，注册表仍能随响应逐步学习。
 */
const negativeNounRegistry = new Set<string>();
let negativeNounsFetched = false;
let negativeNounsFetching: Promise<void> | null = null;

function registerNegativeNoun(noun: string): void {
  const normalized = noun.trim().toUpperCase();
  if (normalized) {
    negativeNounRegistry.add(normalized);
  }
}

function isNegativeNoun(noun: string): boolean {
  return negativeNounRegistry.has(noun.trim().toUpperCase());
}

async function ensureNegativeNounsLoaded(fetcher: FetchNegativeNounsFn): Promise<void> {
  if (negativeNounsFetched) return;
  negativeNounsFetching ??= (async () => {
    try {
      const resp = await fetcher();
      if (resp.success) {
        resp.nouns.forEach(registerNegativeNoun);
        negativeNounsFetched = true;
      }
    } catch {
      // 端点不可用时靠 filter_options.is_negative 增量学习兜底，下次查询重试
    } finally {
      negativeNounsFetching = null;
    }
  })();
  await negativeNounsFetching;
}

/** 测试用：清掉进程内的负实体注册表与「已拉过清单」标记，让下一次查询重新走 `negativeNouns()`。 */
export function __resetNegativeNounRegistryForTests(): void {
  negativeNounRegistry.clear();
  negativeNounsFetched = false;
  negativeNounsFetching = null;
}

function learnNegativeNounsFromFilterOptions(
  options: ApiSpatialQueryResult['filter_options'] | null | undefined,
): void {
  for (const option of options?.nouns ?? []) {
    if (option.is_negative) {
      registerNegativeNoun(option.value);
    }
  }
}

export type SpatialQueryUrlConfig = {
  refno: string;
  radius: number;
  shape: SpatialQueryShape;
  autorun: boolean;
};

type SpatialQueryUrlStore = {
  draft: SpatialQueryDraft;
  setMode: (mode: SpatialQueryMode) => void;
  resetQuery?: () => void;
};

type SpatialQueryDrawerOpenFn = (
  mode?: SpatialQueryMode,
  options?: { useSelection?: boolean; autoSubmit?: boolean },
) => void;

const SPATIAL_RADIUS_METERS_TO_MM = 1000;
/** 服务端半径硬上限 100 m（sqlite_spatial_api MAX_CLEARANCE_RADIUS_MM，v1 同口径）：抽屉、URL、请求三处都按它钳。 */
export const SPATIAL_RADIUS_MAX_MM = 100 * SPATIAL_RADIUS_METERS_TO_MM;
/** 「每页数量」缺省；草稿里填空 / 非正数时请求按它发，不让 `per_page=` 空着出门。 */
const DEFAULT_PAGE_LIMIT = 100;

function clampRadiusMm(radius: number): number {
  return Math.min(radius, SPATIAL_RADIUS_MAX_MM);
}

/** 草稿里的「每页数量」是不是能直接发的正整数（`v-model.number` 清空会写进 `''`）。 */
function isValidPageLimit(limit: unknown): limit is number {
  return typeof limit === 'number' && Number.isInteger(limit) && limit >= 1;
}

function normalizePageLimit(limit: unknown): number {
  return isValidPageLimit(limit) ? limit : DEFAULT_PAGE_LIMIT;
}

function normalizeUrlRefno(refno: string): string {
  return String(refno || '').trim().replace(/\//g, '_');
}

function isTruthyFlag(raw: string | null | undefined): boolean {
  const value = String(raw ?? '').trim().toLowerCase();
  return value === '1' || value === 'true' || value === 'yes';
}

function toSearchParams(search: string | URLSearchParams): URLSearchParams {
  if (search instanceof URLSearchParams) return search;
  const normalized = search.startsWith('?') ? search.slice(1) : search;
  return new URLSearchParams(normalized);
}

export function parseSpatialQueryUrlParams(search: string | URLSearchParams): SpatialQueryUrlConfig | null {
  const params = toSearchParams(search);
  const refno = normalizeUrlRefno(params.get('spatial_refno') || '');
  if (!refno) return null;

  const rawRadius = Number(params.get('spatial_radius'));
  if (!Number.isFinite(rawRadius) || rawRadius <= 0) return null;
  const radiusUnit = String(params.get('spatial_radius_unit') || '').trim().toLowerCase();
  // 与抽屉 `setRadiusMeters` 同一道钳位：URL 给 500 m 直接发会被服务端 400，钳到 100 m 后草稿与面板也显示 100 m
  const radius = clampRadiusMm(radiusUnit === 'm' || radiusUnit === 'meter' || radiusUnit === 'meters'
    ? Math.round(rawRadius * SPATIAL_RADIUS_METERS_TO_MM)
    : rawRadius);

  const rawShape = String(params.get('spatial_shape') || 'sphere').trim().toLowerCase();
  const shape: SpatialQueryShape = rawShape === 'cube' ? 'cube' : 'sphere';

  return {
    refno,
    radius,
    shape,
    autorun: isTruthyFlag(params.get('spatial_autorun')),
  };
}

export function applySpatialQueryUrlConfig(store: SpatialQueryUrlStore, config: SpatialQueryUrlConfig): void {
  store.resetQuery?.();
  store.setMode('distance');
  store.draft.distanceCenterSource = 'refno';
  store.draft.refno = config.refno;
  store.draft.radius = config.radius;
  store.draft.shape = config.shape;
}

export function initializeSpatialQueryFromUrl(
  search: string | URLSearchParams,
  store: SpatialQueryUrlStore,
  openDrawer: SpatialQueryDrawerOpenFn,
): boolean {
  const config = parseSpatialQueryUrlParams(search);
  if (!config) return false;

  applySpatialQueryUrlConfig(store, config);
  openDrawer('distance', {
    useSelection: false,
    autoSubmit: config.autorun,
  });
  return true;
}

function normalizeNounText(nounText: string): string[] {
  return nounText
    .split(',')
    .map((item) => item.trim().toUpperCase())
    .filter(Boolean);
}

function aabbToCenter(aabb: [number, number, number, number, number, number]): SpatialQueryPoint {
  return {
    x: (aabb[0] + aabb[3]) / 2,
    y: (aabb[1] + aabb[4]) / 2,
    z: (aabb[2] + aabb[5]) / 2,
  };
}

function aabbToStruct(aabb: [number, number, number, number, number, number] | undefined | null): SpatialQueryAabb | null {
  if (!aabb) return null;
  return {
    min: { x: aabb[0], y: aabb[1], z: aabb[2] },
    max: { x: aabb[3], y: aabb[4], z: aabb[5] },
  };
}

function bboxToAabb6(bbox: SpatialQueryAabb | null | undefined): [number, number, number, number, number, number] | null {
  if (!bbox) return null;
  return [bbox.min.x, bbox.min.y, bbox.min.z, bbox.max.x, bbox.max.y, bbox.max.z];
}

function isFiniteAabb6(aabb: [number, number, number, number, number, number] | null | undefined): boolean {
  if (!aabb) return false;
  return aabb.every((value) => Number.isFinite(value))
    && aabb[3] >= aabb[0]
    && aabb[4] >= aabb[1]
    && aabb[5] >= aabb[2];
}

/**
 * 场景坐标 ↔ E3D 世界 mm 的换算。
 *
 * 查看器里的一切几何读数（`scene.getAABB`、拾取 `hit.worldPos`）都在 `DTXLayer` 全局矩阵**之后**的场景坐标里——
 * 缺省 `modelUnit=mm` 时该矩阵是 0.001 缩放 + 以首个加载模型盒中心重心化（`ViewerPanel.vue::applyDtxGlobalTransformOnce`），
 * 也就是「米、已平移」；而 `/api/v1/spatial/*`、旧 `sqlite-spatial` 以及 `draft.center` 一律是 E3D 世界 mm。
 * 两边不换算，「当前选中 / 拾取中心」就会把 `(-0.3, 0, -0.6)` 当 mm 发出去、落到 E3D 原点旁边
 * （plan 2026-09-13 空间范围查询 §7 第 6 步核出的 B4）。
 *
 * 约定：`draft.center`、请求、结果项的 `position` / `bbox` / `distance` 全部是 mm；只在读查看器（→ mm）与
 * 写查看器（飞行、代理盒 → 场景）两个边界换算。矩阵缺失或为单位阵时两套坐标相同，换算是恒等。
 */
export type SceneWorldTransform = {
  /** 全局矩阵是否为单位阵（或根本没有）。 */
  identity: boolean;
  pointToWorldMm: (point: SpatialQueryPoint) => SpatialQueryPoint;
  pointToScene: (point: SpatialQueryPoint) => SpatialQueryPoint;
  aabbToWorldMm: (aabb: Aabb6) => Aabb6;
  aabbToScene: (aabb: Aabb6) => Aabb6;
};

const IDENTITY_SCENE_WORLD_TRANSFORM: SceneWorldTransform = {
  identity: true,
  pointToWorldMm: (point) => ({ ...point }),
  pointToScene: (point) => ({ ...point }),
  aabbToWorldMm: (aabb) => [...aabb] as Aabb6,
  aabbToScene: (aabb) => [...aabb] as Aabb6,
};

function isIdentityMatrixElements(elements: ArrayLike<number>): boolean {
  if (elements.length !== 16) return false;
  for (let i = 0; i < 16; i += 1) {
    const expected = i % 5 === 0 ? 1 : 0;
    if (Math.abs(elements[i]! - expected) > 1e-12) return false;
  }
  return true;
}

function transformPoint(point: SpatialQueryPoint, matrix: Matrix4): SpatialQueryPoint {
  const v = new Vector3(point.x, point.y, point.z).applyMatrix4(matrix);
  return { x: v.x, y: v.y, z: v.z };
}

function transformAabb(aabb: Aabb6, matrix: Matrix4): Aabb6 {
  const box = new Box3(new Vector3(aabb[0], aabb[1], aabb[2]), new Vector3(aabb[3], aabb[4], aabb[5])).applyMatrix4(matrix);
  return [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z];
}

/** 从查看器上挂的 `__dtxLayer` 读全局矩阵；读不到、非法或不可逆都退回恒等换算。 */
export function resolveSceneWorldTransform(viewer: ViewerLike | null | undefined): SceneWorldTransform {
  const layer = (viewer as ViewerRuntimeLike | null | undefined)?.__dtxLayer as DtxLayerMatrixSource | null | undefined;
  const elements = layer?.getGlobalModelMatrix?.()?.elements;
  if (!elements || elements.length !== 16 || isIdentityMatrixElements(elements)) {
    return IDENTITY_SCENE_WORLD_TRANSFORM;
  }
  const values = Array.from(elements);
  if (values.some((value) => !Number.isFinite(value))) {
    return IDENTITY_SCENE_WORLD_TRANSFORM;
  }
  const toScene = new Matrix4().fromArray(values);
  if (toScene.determinant() === 0) {
    return IDENTITY_SCENE_WORLD_TRANSFORM;
  }
  const toWorldMm = toScene.clone().invert();
  return {
    identity: false,
    pointToWorldMm: (point) => transformPoint(point, toWorldMm),
    pointToScene: (point) => transformPoint(point, toScene),
    aabbToWorldMm: (aabb) => transformAabb(aabb, toWorldMm),
    aabbToScene: (aabb) => transformAabb(aabb, toScene),
  };
}

function hasRenderableSpatialResult(viewer: ViewerRuntimeLike, refno: string): boolean {
  const normalized = normalizeRefno(refno);
  if (!normalized) return false;

  const sceneAabb = viewer.scene.getAABB([normalized]);
  if (isFiniteAabb6(sceneAabb)) return true;

  const objectAabb = viewer.scene.objects[normalized]?.aabb;
  return isFiniteAabb6(objectAabb);
}

function axisGap(point: number, min: number, max: number): number {
  if (point < min) return min - point;
  if (point > max) return point - max;
  return 0;
}

// 与后端 sqlite_spatial_api.rs 的 aabb_min_distance 口径保持一致：
// 用候选 AABB 到查询点的“最近表面距离”，而非中心到中心距离。
// 否则长管 / 大设备会因为中心较远而在球形查询中被本地误排除，
// 且本地（已加载）与服务端（未加载）结果的距离 / 排序口径会不一致。
function aabbMinDistanceToPoint(
  aabb: [number, number, number, number, number, number],
  point: SpatialQueryPoint,
): number {
  const dx = axisGap(point.x, aabb[0], aabb[3]);
  const dy = axisGap(point.y, aabb[1], aabb[4]);
  const dz = axisGap(point.z, aabb[2], aabb[5]);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function includesKeyword(refno: string, noun: string, keyword: string): boolean {
  if (!keyword) return true;
  const needle = keyword.trim().toLowerCase();
  if (!needle) return true;
  return refno.toLowerCase().includes(needle) || noun.toLowerCase().includes(needle)
    || nounLabel(noun).toLowerCase().includes(needle);
}

function toSpecName(specValue: number): string {
  return getSpecValueName(specValue);
}

function createRequestId(): string {
  return `spatial-query-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeRefno(refno: string): string {
  return String(refno || '').trim().replace(/\//g, '_');
}

function uniqStrings(list: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const value = normalizeRefno(raw);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function chunkBySize<T>(items: T[], size: number): T[][] {
  if (items.length === 0) return [];
  const safeSize = Math.max(1, Math.floor(size));
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += safeSize) {
    chunks.push(items.slice(start, start + safeSize));
  }
  return chunks;
}

function resolveLoadedRefnos(viewer: ViewerLike): string[] {
  const primary = typeof viewer.scene.getLoadedRefnos === 'function'
    ? viewer.scene.getLoadedRefnos()
    : viewer.scene.objectIds.slice();
  const withAabb = Object.keys(viewer.scene.objects || {}).filter((refno) => {
    return Array.isArray(viewer.scene.objects[refno]?.aabb);
  });
  return uniqStrings([...primary, ...withAabb]);
}

function sortItems(items: SpatialQueryResultItem[], sortBy: SpatialQuerySortBy): SpatialQueryResultItem[] {
  const copy = items.slice();

  if (sortBy === 'nameAsc') {
    return copy.sort((a, b) => String(a.name || a.refno).localeCompare(String(b.name || b.refno)));
  }

  if (sortBy === 'specThenDistance') {
    return copy.sort((a, b) => {
      if (a.specValue !== b.specValue) return a.specValue - b.specValue;
      return (a.distance ?? Number.MAX_SAFE_INTEGER) - (b.distance ?? Number.MAX_SAFE_INTEGER);
    });
  }

  return copy.sort((a, b) => (a.distance ?? Number.MAX_SAFE_INTEGER) - (b.distance ?? Number.MAX_SAFE_INTEGER));
}

const SORT_BY_TO_SERVER_PARAM: Record<SpatialQuerySortBy, SpatialQuerySortParam> = {
  distanceAsc: 'distance',
  nameAsc: 'name',
  specThenDistance: 'spec_distance',
};

/** 跨页批量操作的按钮清单，全集截断 / 取不到的提示里点名它们受影响。 */
const BATCH_ACTIONS_LABEL = '批量操作和分组操作';

/**
 * 按专业分组。
 *
 * `count` 取服务端给的全量命中计数，`items` 只有当前页——
 * 用页内条数当计数会让「共 N 项」和分组小计对不上。
 */
function buildGroups(
  items: SpatialQueryResultItem[],
  globalCounts?: Map<number, number> | null,
): SpatialQueryResultGroup[] {
  const grouped = new Map<number, SpatialQueryResultItem[]>();
  for (const item of items) {
    const list = grouped.get(item.specValue) ?? [];
    list.push(item);
    grouped.set(item.specValue, list);
  }

  // 全量命中里存在、但当前页没有条目的专业也要成组，否则翻页时整组
  // 从分组列表里消失，分组小计和「共 N 项」对不上。
  if (globalCounts) {
    for (const specValue of globalCounts.keys()) {
      if (!grouped.has(specValue)) {
        grouped.set(specValue, []);
      }
    }
  }

  return Array.from(grouped.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([specValue, groupedItems]) => ({
      specValue,
      specName: toSpecName(specValue),
      count: globalCounts?.get(specValue) ?? groupedItems.length,
      items: groupedItems,
    }));
}

function toGlobalGroupCounts(serverResp: ApiSpatialQueryResult | null): Map<number, number> | null {
  if (!serverResp?.groups) return null;
  return new Map(serverResp.groups.map((group) => [group.spec_value, group.count]));
}

/** 服务端给的按专业全量计数 + 本地独有命中逐条加一；服务端没给分组（v1 / 纯本地）回 null，`buildGroups` 退回按页内条目数。 */
function mergeSpecGroupCounts(
  serverResp: ApiSpatialQueryResult | null,
  extraItems: SpatialQueryResultItem[],
): Map<number, number> | null {
  const counts = toGlobalGroupCounts(serverResp);
  if (!counts) return null;
  for (const item of extraItems) {
    counts.set(item.specValue, (counts.get(item.specValue) ?? 0) + 1);
  }
  return counts;
}

/**
 * 查询失败的错误文本。gen-model-v1 的 503 `spatial_not_ready`（树在加载 / 重建）一类可重试错误带 `Retry-After`，
 * 换算成秒附在后面，让人知道该等多久再点；服务端消息里已经写了「重试」的不重复。
 */
function formatQueryError(err: unknown): string {
  const message = modelOperationError(err, '空间查询失败，请稍后重试');
  if (!isGenModelV1ApiError(err) || !err.isRetryable || /重试/.test(message)) return message;
  const seconds = err.retryAfterMs ? Math.max(1, Math.ceil(err.retryAfterMs / 1000)) : null;
  return seconds ? `${message}（约 ${seconds} 秒后可重试）` : `${message}（稍后重试）`;
}

function makeFilters(draft: SpatialQueryDraft): SpatialQueryFilters {
  return {
    nouns: normalizeNounText(draft.nounText),
    keyword: draft.keyword.trim(),
    onlyLoaded: draft.onlyLoaded,
    onlyVisible: draft.onlyVisible,
    includeNegative: draft.includeNegative,
    specValues: draft.specValues.slice(),
    rooms: uniqStrings(draft.rooms.map((room) => room.refno)),
  };
}

/** 请求带了房间过滤：归属只有服务端判得出，本地扫描的独有命中不能追加、纯本地路径也走不了。 */
function hasRoomFilter(request: SpatialQueryRequest): boolean {
  return request.filters.rooms.length > 0;
}

function normalizeServerRoomStatus(raw: ApiSpatialQueryResult['room_status'] | null | undefined): SpatialQueryRoomStatus | null {
  if (!raw) return null;
  return {
    rooms: (raw.rooms ?? []).map((room) => ({ refno: normalizeRefno(room.refno), roomNum: room.room_num })),
    source: raw.source,
    matched: raw.matched,
    unresolved: raw.unresolved,
    definitionVersion: raw.definition_version ?? null,
    libraryAlignmentCurrent: typeof raw.library_alignment_current === 'boolean' ? raw.library_alignment_current : null,
  };
}

function toRoomOption(room: ApiSpatialRoomsResult['rooms'][number]): SpatialQueryRoomOption {
  return {
    refno: normalizeRefno(room.refno),
    roomNum: room.room_num,
    name: room.name ?? null,
    dbnum: typeof room.dbnum === 'number' ? room.dbnum : null,
    panelCount: room.panel_count,
    ...(Array.isArray(room.panel_refnos)
      ? { panelRefnos: room.panel_refnos.map((refno) => normalizeRefno(refno)) }
      : {}),
  };
}

/** 手输的房间号：逗号 / 空格 / 分号分开、去重（大小写不敏感比较在调用方做，房间号本身按服务端原样显示）。 */
function splitRoomNumbers(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/[,，;；\s]+/)) {
    const value = raw.trim();
    const key = value.toUpperCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

/** 距离查询里以 refno 为源的两档：按源包围盒量距（`refno`）或沿 BRAN 真实中心线走廊量距（`bran_centerline`）。 */
function isRefnoCenterSource(source: SpatialQueryCenterSource): source is 'refno' | 'bran_centerline' {
  return source === 'refno' || source === 'bran_centerline';
}

function shouldIncludeSelf(draft: SpatialQueryDraft): boolean | undefined {
  if (draft.mode === 'distance' && isRefnoCenterSource(draft.distanceCenterSource)) {
    return false;
  }
  return undefined;
}

function parseRequestMode(draft: SpatialQueryDraft): { centerSource: SpatialQueryCenterSource; sortBy: SpatialQuerySortBy } {
  const sortBy = draft.sortBy ?? DEFAULT_SORT_BY_MODE[draft.mode];
  if (draft.mode === 'range') {
    return { centerSource: draft.rangeCenterSource, sortBy };
  }
  return { centerSource: draft.distanceCenterSource, sortBy };
}

/**
 * 客户端过滤。
 *
 * 关键字默认不在这里判定：服务端已经在分页前按 refno / noun / name 匹配过，
 * 而客户端拿不到 name，再滤一遍会把靠名称命中的结果误删。
 * 只有拿不到服务端结果的兜底路径才需要 `applyKeyword`。
 */
function matchFilters(
  item: { refno: string; noun: string; specValue: number; loaded: boolean; visible: boolean },
  filters: SpatialQueryFilters,
  options: { applyKeyword?: boolean } = {},
): boolean {
  if ((filters.onlyLoaded || filters.onlyVisible) && !item.loaded) return false;
  if (filters.onlyVisible && !item.visible) return false;
  if (!filters.includeNegative && isNegativeNoun(item.noun)) return false;
  if (filters.nouns.length > 0 && !filters.nouns.includes(item.noun.toUpperCase())) return false;
  if (filters.specValues.length > 0 && !filters.specValues.includes(item.specValue)) return false;
  if (options.applyKeyword && !includesKeyword(item.refno, item.noun, filters.keyword)) return false;
  return true;
}

function toSpatialItemFromApi(item: ApiSpatialQueryResultItem, loaded: boolean, visible: boolean): SpatialQueryResultItem {
  const bbox = item.aabb ? {
    min: { x: item.aabb.min.x, y: item.aabb.min.y, z: item.aabb.min.z },
    max: { x: item.aabb.max.x, y: item.aabb.max.y, z: item.aabb.max.z },
  } : null;
  const position = bbox ? aabbToCenter([
    bbox.min.x, bbox.min.y, bbox.min.z,
    bbox.max.x, bbox.max.y, bbox.max.z,
  ]) : null;

  return {
    refno: item.refno,
    noun: item.noun || 'UNKNOWN',
    specValue: item.spec_value ?? 0,
    specName: toSpecName(item.spec_value ?? 0),
    dbnum: typeof item.dbnum === 'number' ? item.dbnum : null,
    distance: typeof item.distance === 'number' ? item.distance : null,
    loaded,
    visible,
    matchedBy: loaded ? 'merged' : 'server-spatial-index',
    position,
    bbox,
    name: item.name?.trim() || item.refno,
    sourceModel: null,
  };
}

function normalizeServerCenter(center: ApiSpatialQueryResult['center'] | undefined): SpatialQueryServerCenter | null {
  if (!center) return null;
  return {
    x: center.x,
    y: center.y,
    z: center.z,
    source: center.source,
    refno: center.refno,
  };
}

function normalizeServerShape(shape: ApiSpatialQueryResult['shape'] | undefined): SpatialQueryShape | string | null {
  return shape ?? null;
}

function queryBBoxFromResponse(serverResp: ApiSpatialQueryResult | null): SpatialQueryAabb | null {
  return serverResp?.query_bbox
    ? {
      min: { ...serverResp.query_bbox.min },
      max: { ...serverResp.query_bbox.max },
    }
    : null;
}

function normalizeServerFilterOptions(serverResp: ApiSpatialQueryResult | null): SpatialQueryFilterOptions | null {
  const raw = serverResp?.filter_options;
  if (!raw) return null;
  return {
    nouns: raw.nouns.map((option) => ({
      value: option.value,
      count: option.count,
      isNegative: Boolean(option.is_negative),
    })),
    specValues: raw.spec_values.map((option) => ({
      value: option.value,
      count: option.count,
      label: toSpecName(option.value),
    })),
    includeNegative: Boolean(raw.include_negative),
  };
}

function syncResultSetSummary(current: SpatialQueryResultSet): SpatialQueryResultSet {
  // 顺序由服务端在分页前决定，这里不再重排，否则页内顺序会和分页切分口径冲突。
  const items = current.items;
  const total = Math.max(current.total, items.length);
  // 重新提交时沿用上一轮的全量分组计数：条目的专业不会因为显隐/加载而改变。
  const globalCounts = new Map(current.groups.map((group) => [group.specValue, group.count]));
  return {
    ...current,
    items,
    total,
    returnedCount: current.returnedCount,
    // 页数在合并时按服务端全量算好（本地独有命中只追加在第 1 页，不算进页数），这里不按 total 重算
    totalPages: Math.max(1, current.totalPages),
    loadedCount: items.filter((item) => item.loaded).length,
    unloadedCount: items.filter((item) => !item.loaded).length,
    groups: buildGroups(items, globalCounts),
  };
}

/** 服务端给的按库全量计数 + 本地独有命中（有库号的）逐条加一；没有服务端分组时按条目自建。 */
function mergeDbnumGroups(
  serverGroups: ApiSpatialQueryResult['dbnum_groups'] | null | undefined,
  extraItems: SpatialQueryResultItem[],
): SpatialQueryDbnumGroupCount[] | null {
  if (!serverGroups && extraItems.every((item) => typeof item.dbnum !== 'number')) return null;
  const counts = new Map<number, number>((serverGroups ?? []).map((group) => [group.dbnum, group.count]));
  for (const item of extraItems) {
    if (typeof item.dbnum !== 'number') continue;
    counts.set(item.dbnum, (counts.get(item.dbnum) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([dbnum, count]) => ({ dbnum, count }));
}

async function loadRefnosBySource(
  viewer: ViewerRuntimeLike,
  dtxLayer: unknown,
  dbno: number,
  refnos: string[],
  isCurrent: () => boolean,
  flyTo?: boolean,
): Promise<{ ok: string[]; missing: string[] }> {
  const ok: string[] = [];
  const missing: string[] = [];

  for (const batch of chunkBySize(refnos, 1000)) {
    const result = await loadDbnoInstancesForVisibleRefnosDtx(dtxLayer as any, dbno, batch, {
      lodAssetKey: 'L1',
      debug: false,
      dataSource: 'gen-model-v1',
    });
    if (!isCurrent()) break;
    // 跨库补装结构时保持管道视角，不能让大楼板把当前测点缩到角落。
    if (flyTo === false) viewer.__dtxAfterInstancesLoaded?.(dbno, batch, { autoFit: false });
    else viewer.__dtxAfterInstancesLoaded?.(dbno, batch);
    if (!isCurrent()) break;
    const missingSet = new Set(result.missingRefnos.map((item) => normalizeRefno(item)));
    for (const refno of batch) {
      if (missingSet.has(refno)) {
        missing.push(refno);
      } else {
        ok.push(refno);
      }
    }
  }
  return { ok, missing };
}

async function batchLoadSpatialQueryRefnos(
  viewerRef: Ref<ViewerLike | null>,
  refnos: string[],
  options: BatchLoadOptions & { isCurrent?: () => boolean; branRoots?: string[] } = {},
): Promise<BatchLoadResult> {
  const isCurrent = () => !options.signal?.aborted && (options.isCurrent?.() ?? true);
  const viewer = viewerRef.value as ViewerRuntimeLike | null;
  const normalizedRefnos = uniqStrings(refnos);
  if (normalizedRefnos.length === 0) {
    return { ok: [], fail: [] };
  }
  if (!viewer) {
    return {
      ok: [],
      fail: normalizedRefnos.map((refno) => ({ refno, error: '查看器未就绪' })),
    };
  }

  const dtxLayer = viewer.__dtxLayer;
  if (!dtxLayer) {
    return {
      ok: [],
      fail: normalizedRefnos.map((refno) => ({ refno, error: '模型图层未就绪，无法批量加载' })),
    };
  }

  const failMap = new Map<string, string | null>();
  const groupedByDbno = new Map<number, string[]>();
  // 经 DTX 加载链走 `records.instanceEntriesByRefnos`（内部 ensure → records），缺失就是「没有可渲染几何」；
  // legacy 的 parquet 优先 / 旧后端 SSE 批量生成两条路 2026-09-20 退役。

  try {
    await ensureDbMetaInfoLoaded();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: [],
      fail: normalizedRefnos.map((refno) => ({ refno, error: message })),
    };
  }

  if (!isCurrent()) return { ok: [], fail: [] };
  for (const refno of normalizedRefnos) {
    try {
      // 结果自带 dbnum（v1 服务端直接给）优先，缺失才按 refno 查库号
      const dbno = options.dbnumByRefno?.get(refno) ?? getDbnumByRefno(refno);
      const list = groupedByDbno.get(dbno) ?? [];
      list.push(refno);
      groupedByDbno.set(dbno, list);
    } catch (error) {
      failMap.set(refno, error instanceof Error ? error.message : String(error));
    }
  }

  const ok: string[] = [];
  const loadedByDbno = new Map<number, string[]>();
  for (const [dbno, group] of groupedByDbno) {
    if (!isCurrent()) return { ok: [], fail: [] };
    try {
      const result = await loadRefnosBySource(viewer, dtxLayer, dbno, group, isCurrent, options.flyTo);
      if (!isCurrent()) return { ok: [], fail: [] };
      for (const key of result.missing) failMap.set(key, '加载模型失败');
      loadedByDbno.set(dbno, result.ok);
      if (result.ok.length === 0) continue;
      viewer.scene.ensureRefnos(result.ok);
      viewer.scene.setObjectsVisible(result.ok, true);
      for (const key of result.ok) ok.push(key);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      group.forEach((refno) => failMap.set(refno, message));
    }
  }

  // 首批全部分块落地后再查缓存，防止提前补装后一块的目标。新发现的管件沿用同根的库号。
  if (!isCurrent()) return { ok: [], fail: [] };
  const seen = new Set([...normalizedRefnos, ...resolveLoadedRefnos(viewer)]);
  const extraByDbno = new Map<number, string[]>();
  const roots = new Set(options.branRoots);
  let extraCount = 0;
  for (const [dbno, keys] of loadedByDbno) {
    const units = groupedByDbno.get(dbno)?.filter(key => roots.has(key));
    const extra = sceneCompanionsOf(keys, units).filter(key => !seen.has(key));
    if (!extra.length) continue;
    for (const key of extra) seen.add(key);
    extraByDbno.set(dbno, extra);
    extraCount += extra.length;
  }
  if (extraCount && (normalizedRefnos.length + extraCount <= LARGE_BATCH_LOAD_CONFIRM_THRESHOLD
    || await confirmAdditionalModels(normalizedRefnos.length, extraCount, options.signal))) {
    for (const [dbno, extra] of extraByDbno) {
      if (!isCurrent()) break;
      try {
        const result = await loadRefnosBySource(viewer, dtxLayer, dbno, extra, isCurrent, options.flyTo);
        if (!isCurrent()) break;
        if (result.ok.length > 0) {
          viewer.scene.ensureRefnos(result.ok);
          viewer.scene.setObjectsVisible(result.ok, true);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        for (const key of extra) failMap.set(key, message);
      }
    }
  }

  return {
    ok,
    fail: Array.from(failMap, ([refno, error]) => ({ refno, error })),
  };
}

async function loadSpatialQueryAabbProxies(
  viewer: ViewerRuntimeLike,
  items: SpatialQueryResultItem[],
  options: BatchLoadOptions & { isCurrent?: () => boolean } = {},
): Promise<BatchLoadResult> {
  const normalizedItems = items
    .map((item) => ({
      item,
      refno: normalizeRefno(item.refno),
      aabb: item.bbox
        ? {
          min: [item.bbox.min.x, item.bbox.min.y, item.bbox.min.z],
          max: [item.bbox.max.x, item.bbox.max.y, item.bbox.max.z],
        }
        : null,
    }))
    .filter((entry) => !!entry.refno);
  if (normalizedItems.length === 0) {
    return { ok: [], fail: [] };
  }

  const dtxLayer = viewer.__dtxLayer;
  if (!dtxLayer) {
    return {
      ok: [],
      fail: normalizedItems.map(({ refno }) => ({ refno, error: '模型图层未就绪，无法生成代理模型' })),
    };
  }

  try {
    await ensureDbMetaInfoLoaded();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: [],
      fail: normalizedItems.map(({ refno }) => ({ refno, error: message })),
    };
  }

  if (options.isCurrent && !options.isCurrent()) return { ok: [], fail: [] };
  const groupedByDbno = new Map<number, typeof normalizedItems>();
  const fail: { refno: string; error: string | null }[] = [];

  for (const entry of normalizedItems) {
    if (!entry.aabb) {
      fail.push({ refno: entry.refno, error: '缺少构件包围盒，无法生成代理模型' });
      continue;
    }
    try {
      const dbno = getDbnumByRefno(entry.refno);
      const group = groupedByDbno.get(dbno) ?? [];
      group.push(entry);
      groupedByDbno.set(dbno, group);
    } catch (error) {
      fail.push({ refno: entry.refno, error: error instanceof Error ? error.message : String(error) });
    }
  }

  const okSet = new Set<string>();

  for (const [dbno, group] of groupedByDbno.entries()) {
    const proxyResult = loadDtxAabbProxyRefnos(
      dtxLayer as Parameters<typeof loadDtxAabbProxyRefnos>[0],
      dbno,
      group.map(({ item, refno, aabb }) => ({
        refno,
        noun: item.noun,
        specValue: item.specValue,
        aabb,
      })),
    );

    const loaded = uniqStrings(proxyResult.loadedRefnos);
    if (loaded.length > 0) {
      (viewer.scene.ensureRefnos as (refnos: string[], opts?: { computeAabb?: boolean }) => void)(loaded, { computeAabb: true });
      // 代理盒本身按 mm 写进 DTXLayer（渲染时再乘全局矩阵）；这里缓存到 scene.objects 的盒要与 `getAABB` 同一套场景坐标。
      const transform = resolveSceneWorldTransform(viewer);
      for (const refno of loaded) {
        const matched = group.find((entry) => entry.refno === refno);
        const aabb6 = bboxToAabb6(matched?.item.bbox);
        if (aabb6 && viewer.scene.objects[refno]) {
          viewer.scene.objects[refno]!.aabb = transform.aabbToScene(aabb6);
        }
      }
      viewer.scene.setObjectsVisible(loaded, true);
      viewer.__dtxAfterInstancesLoaded?.(dbno, loaded);
      loaded.forEach((refno) => okSet.add(refno));
    }

    for (const refno of proxyResult.missingRefnos) {
      fail.push({ refno, error: '构件包围盒无效，无法生成代理模型' });
    }
  }

  const ok = uniqStrings(Array.from(okSet));
  if (options.flyTo && ok.length > 0) {
    const aabb = viewer.scene.getAABB(ok);
    if (aabb) {
      viewer.cameraFlight.flyTo({ aabb, fit: true, duration: 0.8 });
    }
  }

  return {
    ok,
    fail: fail.filter((item) => !okSet.has(item.refno)),
  };
}

export function createSpatialQueryStore(options: SpatialQueryStoreOptions = {}) {
  const viewerRef = options.viewerRef ?? useViewerContext().viewerRef;
  const selection = options.selection ?? useSelectionStore();
  const toolStore = options.toolStore ?? useToolStore();
  // 数据源按调用时刻解析（`getModelSource()` 每次读 URL 开关），不在建 store 时钉死
  const spatialSource = () => getModelSource().spatial;
  let queryId = 0;
  let queryController: AbortController | undefined;
  let readController: AbortController | undefined;
  function stopQuery() {
    queryController?.abort();
    readController?.abort();
    queryController = readController = undefined;
  }
  function beginQuery() {
    queryId += 1;
    stopQuery();
    queryController = new AbortController();
    readController = new AbortController();
    resetLeafRequests();
    return queryId;
  }
  const queryNearbyPosition: QueryNearbyByPositionFn = options.queryNearbyByPosition
    ?? ((x, y, z, radius, nearbyOptions) => spatialSource().nearby({ x, y, z, radius, ...nearbyOptions, signal: readController?.signal }));
  const queryNearbyRefno: QueryNearbyByRefnoFn = options.queryNearbyByRefno
    ?? ((refno, radius, nearbyOptions) => spatialSource().nearby({ refno, radius, ...nearbyOptions, signal: readController?.signal }));
  const fetchNearbyRefnos: QueryNearbyRefnosFn = options.queryNearbyRefnos
    ?? ((params) => spatialSource().nearbyRefnos({ ...params, signal: readController?.signal }));
  const negativeNounsFetcher: FetchNegativeNounsFn = options.fetchNegativeNouns
    ?? (() => spatialSource().negativeNouns());
  const fetchRooms: () => Promise<ApiSpatialRoomsResult> = options.fetchRooms ?? (() => spatialSource().rooms());
  const roomsOfSource: (refno: string) => Promise<string[]> = options.roomsOf ?? ((refno) => spatialSource().roomsOf(refno));
  const fetchTree: NonNullable<SpatialQueryStoreOptions['fetchTree']> = options.fetchTree
    ?? ((params, only) => spatialSource().tree({ ...params, signal: readController?.signal }, only));
  /** 当前源的空间查询能力；没有专业维度的源抽屉收起专业 UI、改按库分组；不认房间的源收起房间块 */
  const spatialCapabilities = computed<SpatialQueryCapabilities>(() => ({
    specValues: spatialSource().capabilities.specValues,
    rooms: spatialSource().capabilities.rooms,
    branCenterline: spatialSource().capabilities.branCenterline,
    keywordMatchesName: spatialSource().capabilities.keywordMatchesName,
    nameSortExact: spatialSource().capabilities.nameSortExact,
    tree: spatialSource().capabilities.tree,
  }));
  const nextRequestId = options.createRequestId ?? createRequestId;
  const batchLoadRefnos = options.batchLoadRefnos ?? ((refnos: string[], loadOptions?: BatchLoadOptions) => {
    return batchLoadSpatialQueryRefnos(viewerRef, refnos, loadOptions);
  });
  const sceneCompanions = options.sceneCompanions ?? sceneCompanionsOf;

  const draft = reactive<SpatialQueryDraft>(createDefaultDraft());
  const status = ref<SpatialQueryStatus>('idle');
  // 同一选择器一次会补齐所有房间。以请求对象隔开新旧结果，避免旧回包覆盖新树。
  const pendingLeaves = new Map<string, SpatialQueryRequest>();
  const treeLeafErrors = ref(new Map<string, string>());
  function resetLeafRequests() {
    pendingLeaves.clear();
    treeLeafErrors.value.clear();
  }
  const useTree = computed(() => spatialCapabilities.value.tree && draft.resultView !== 'list');
  const error = ref<string | null>(null);
  const resultSet = ref<SpatialQueryResultSet | null>(null);
  const activeResultRefno = ref<string | null>(null);
  /** 在册房间清单（`SpatialSource.rooms()`）与房间体制状态；抽屉打开时 `loadRoomOptions()` 拉一次（ADR 0067，Q4 / Q5）。 */
  const roomOptions = ref<SpatialQueryRoomOption[]>([]);
  const roomsStatus = ref<SpatialQueryRoomsStatus>({ status: 'idle', reason: null });
  let roomOptionsSeq = 0;
  /**
   * 结果分组维度（Q11）：两维都在时缺省按专业、可切按库；没有专业维度的源只能按库。
   * 不放进 draft：它只管结果区怎么画，不进请求、不随「重置」清。
   */
  const groupDimension = ref<SpatialQueryGroupDimension>(spatialCapabilities.value.specValues ? 'spec' : 'dbnum');
  /**
   * 「当前选中」选中的是 PIPE / ZONE 这类自身与成员都没加载几何的 owner 时，查看器解不出盒；这里记下它的 refno，
   * 提交时改发 `refno=` 让服务端按子树盒解中心（口径同距离查询 refno 模式：到源盒表面量距、默认剔自身子树），
   * 服务端 `center` 回来再写回 `draft.center` 并清掉。有盒的选中、拾取、手输都会清掉它。
   */
  const selectedCenterRefno = ref<string | null>(null);

  // 切模式时把排序拉回该模式的默认口径，用户在当前模式内的手动选择保持不变。
  // 用 watch 而不是只在 setMode 里改，是因为直接给 draft.mode 赋值同样要生效；
  // sync 保证紧接着提交的查询读到的已经是新默认值。
  // 范围查询默认「按专业」，但当前源没有专业维度（gen-model-v1）时退到由近及远。
  watch(
    () => draft.mode,
    (mode) => {
      const preferred = DEFAULT_SORT_BY_MODE[mode];
      draft.sortBy = preferred === 'specThenDistance' && !spatialCapabilities.value.specValues ? 'distanceAsc' : preferred;
    },
    { flush: 'sync' },
  );

  /** 拾取到的 `worldPos` 是 three 场景坐标（已乘 DTX 全局矩阵），进 `draft.center` 前换回 E3D mm。 */
  function pickedWorldPosToCenterMm(worldPos: [number, number, number]): SpatialQueryPoint {
    return resolveSceneWorldTransform(viewerRef.value).pointToWorldMm({
      x: worldPos[0],
      y: worldPos[1],
      z: worldPos[2],
    });
  }

  watch(
    () => toolStore.pickedQueryCenter.value,
    (picked) => {
      if (!picked) return;
      draft.center = pickedWorldPosToCenterMm(picked.worldPos);
      draft.rangeCenterSource = 'pick';
      selectedCenterRefno.value = null;
    },
    { deep: true }
  );

  // 中心不再来自「当前选中」时，待服务端解析的 refno 就作废
  watch(
    () => [draft.mode, draft.rangeCenterSource] as const,
    ([mode, rangeCenterSource]) => {
      if (mode !== 'range' || rangeCenterSource !== 'selected') {
        selectedCenterRefno.value = null;
      }
    },
  );

  // 源换成没有专业维度的，分组只能按库；换回来保持用户的选择（缺省专业）。
  watch(
    () => spatialCapabilities.value.specValues,
    (specValues) => {
      if (!specValues) groupDimension.value = 'dbnum';
    },
    { flush: 'sync' },
  );

  function setGroupDimension(dimension: SpatialQueryGroupDimension) {
    groupDimension.value = dimension === 'spec' && !spatialCapabilities.value.specValues ? 'dbnum' : dimension;
  }

  /**
   * 拉在册房间清单。源不认房间（legacy）直接标 `unsupported`、不打后端；拉失败标 `error` 并保留上一份清单。
   * `force` 为 false 时已经 ready / degraded 就不重拉（抽屉每次打开都会调一次）。
   */
  async function loadRoomOptions(options: { force?: boolean } = {}): Promise<SpatialQueryRoomsStatus> {
    if (!spatialCapabilities.value.rooms) {
      roomOptions.value = [];
      roomsStatus.value = { status: 'unsupported', reason: '当前数据源没有房间过滤' };
      return roomsStatus.value;
    }
    const settled = roomsStatus.value.status === 'ready' || roomsStatus.value.status === 'degraded';
    if (settled && !options.force) return roomsStatus.value;
    roomOptionsSeq += 1;
    const seq = roomOptionsSeq;
    roomsStatus.value = { status: 'loading', reason: null };
    try {
      const resp = await fetchRooms();
      // 期间又来了一次（源切换 / 强刷）：这一份作废，以后到的那份为准
      if (seq !== roomOptionsSeq) return roomsStatus.value;
      if (!resp.success) {
        roomsStatus.value = { status: 'error', reason: modelOperationError(resp.error, '无法获取房间清单') };
        return roomsStatus.value;
      }
      roomOptions.value = (resp.rooms ?? []).map(toRoomOption);
      roomsStatus.value = { status: resp.status, reason: resp.reason ?? null };
    } catch (err) {
      if (seq !== roomOptionsSeq) return roomsStatus.value;
      roomsStatus.value = { status: 'error', reason: modelOperationError(err, '无法获取房间清单') };
    }
    return roomsStatus.value;
  }

  function roomSelectionFromOption(option: SpatialQueryRoomOption): SpatialQueryRoomSelection {
    return { refno: option.refno, roomNum: option.roomNum, name: option.name };
  }

  /** 加进已选房间（按 refno 去重）；回真正新加的那几条。 */
  function addRooms(selections: SpatialQueryRoomSelection[]): SpatialQueryRoomSelection[] {
    const added: SpatialQueryRoomSelection[] = [];
    for (const selection of selections) {
      const refno = normalizeRefno(selection.refno);
      if (!refno || draft.rooms.some((room) => room.refno === refno)) continue;
      const next = { refno, roomNum: selection.roomNum, name: selection.name };
      draft.rooms.push(next);
      added.push(next);
    }
    return added;
  }

  function removeRoom(refno: string) {
    const normalized = normalizeRefno(refno);
    draft.rooms = draft.rooms.filter((room) => room.refno !== normalized);
  }

  function clearRooms() {
    draft.rooms = [];
  }

  /**
   * 手输房间号 → 对着在册清单精确匹配（大小写不敏感）成 refno（Q12）：同号多间**全加上**，调用方据 `duplicated` 提示；
   * 清单里没有的房间号回在 `missing` 里。清单还没拉就先拉一次。
   */
  async function addRoomsByNumber(text: string): Promise<{
    added: SpatialQueryRoomSelection[];
    missing: string[];
    duplicated: string[];
  }> {
    const numbers = splitRoomNumbers(text);
    if (numbers.length === 0) return { added: [], missing: [], duplicated: [] };
    await loadRoomOptions();
    const missing: string[] = [];
    const duplicated: string[] = [];
    const matched: SpatialQueryRoomSelection[] = [];
    for (const number of numbers) {
      const hits = roomOptions.value.filter((option) => option.roomNum.toUpperCase() === number.toUpperCase());
      if (hits.length === 0) {
        missing.push(number);
        continue;
      }
      if (hits.length > 1) duplicated.push(number);
      matched.push(...hits.map(roomSelectionFromOption));
    }
    return { added: addRooms(matched), missing, duplicated };
  }

  /**
   * 「当前选中构件所在房间」（Q4 (c)）：查看器 / 模型树当前选中 → `roomsOf` → 加进已选房间。
   * 房间号 / 名字从在册清单补，清单里没有（不在册的房间不会出现在清单里）就只显示 refno。
   */
  async function applySelectedRefnoRooms(): Promise<{ refno: string | null; added: SpatialQueryRoomSelection[]; error: string | null }> {
    const viewer = viewerRef.value;
    const selectedRefno = selection.selectedRefno.value || viewer?.scene.selectedObjectIds[0] || null;
    if (!selectedRefno) {
      return { refno: null, added: [], error: '请先选中一个模型' };
    }
    const refno = normalizeRefno(selectedRefno);
    try {
      const [rooms] = await Promise.all([roomsOfSource(refno), loadRoomOptions()]);
      if (rooms.length === 0) {
        return { refno, added: [], error: `${refno} 暂无所属房间` };
      }
      const selections = rooms.map((roomRefno) => {
        const normalized = normalizeRefno(roomRefno);
        const option = roomOptions.value.find((candidate) => candidate.refno === normalized);
        return option ? roomSelectionFromOption(option) : { refno: normalized, roomNum: '', name: null };
      });
      return { refno, added: addRooms(selections), error: null };
    } catch (err) {
      return { refno, added: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** 结果区「房间列表」用：某构件所在房间 refno（两源都答得出）。 */
  function roomsOf(refno: string): Promise<string[]> {
    return roomsOfSource(normalizeRefno(refno));
  }

  /**
   * 房间元素的属性（名称 / TYPE / DESC），走当前源的属性端口——改前抽屉直接打旧后端 `pdmsGetUiAttr`，v1 源下那台没起就每个房间一次失败请求。
   * 在册清单里有的房间先用清单的名字，这里只补 TYPE / DESC。
   */
  function roomAttributes(refno: string): ReturnType<AttributeSource['uiAttr']> {
    return getModelSource().attributes.uiAttr(normalizeRefno(refno));
  }

  /** 「每页数量」填空 / 非正整数时不让提交（请求侧另有缺省兜底，这里是让用户看见按钮灰掉、去补那一格）。 */
  const hasValidPageLimit = computed(() => isValidPageLimit(draft.limit));

  const canSubmit = computed(() => {
    if (!useTree.value && !hasValidPageLimit.value) return false;
    if (!Number.isFinite(draft.radius) || draft.radius <= 0) return false;
    if (draft.mode === 'range' && draft.rangeCenterSource === 'selected') return true;
    if (draft.mode === 'range' && draft.rangeCenterSource === 'pick') return Boolean(toolStore.pickedQueryCenter.value);
    if (draft.mode === 'distance' && isRefnoCenterSource(draft.distanceCenterSource)) {
      return draft.refno.trim().length > 0;
    }
    return Number.isFinite(draft.center.x) && Number.isFinite(draft.center.y) && Number.isFinite(draft.center.z);
  });

  function resetQuery() {
    cancelPickCenter();
    clearResults();
    Object.assign(draft, createDefaultDraft());
    status.value = 'idle';
    error.value = null;
    selectedCenterRefno.value = null;
  }

  function clearResults() {
    queryId += 1;
    stopQuery();
    resetLeafRequests();
    status.value = 'idle';
    error.value = null;
    resultSet.value = null;
    activeResultRefno.value = null;
  }

  function commitResultSet(next: SpatialQueryResultSet | null) {
    if (next?.request !== resultSet.value?.request) resetLeafRequests();
    resultSet.value = next ? syncResultSetSummary(next) : null;
  }

  function setMode(mode: SpatialQueryMode) {
    draft.mode = mode;
  }

  function applyCurrentSelection() {
    const viewer = viewerRef.value;
    if (!viewer) {
      error.value = '查看器未就绪';
      return;
    }
    const selectedRefno = selection.selectedRefno.value || viewer.scene.selectedObjectIds[0] || null;
    if (!selectedRefno) {
      error.value = '请先选中一个模型';
      return;
    }
    // 选中的是 BRAN 这类 owner 时，它自己的对象只有隐含管子（成员各有 refno）；服务端 refno 模式的 `refno_aabb_center`
    // 是子树并集盒（spec §4.13），这里同口径取子树盒，没有该方法的查看器退回 `getAABB`（叶子构件两者相同）。
    const aabb = viewer.scene.getSubtreeAABB?.([selectedRefno]) ?? viewer.scene.getAABB([selectedRefno]);
    if (!aabb) {
      // 自身与成员都没加载几何（PIPE / ZONE 这类 owner、或还没显示的构件）：查看器解不出盒，改由服务端按 refno 解中心
      selectedCenterRefno.value = normalizeRefno(selectedRefno);
      draft.rangeCenterSource = 'selected';
      draft.refno = selectedRefno;
      error.value = null;
      return;
    }
    // 盒是场景坐标；`draft.center` 一律 mm。
    draft.center = resolveSceneWorldTransform(viewer).pointToWorldMm(aabbToCenter(aabb));
    draft.rangeCenterSource = 'selected';
    draft.refno = selectedRefno;
    selectedCenterRefno.value = null;
    error.value = null;
  }

  const pickingCenter = computed(() => toolStore.toolMode?.value === 'pick_query_center');

  // 只有拾取成功才由 pickedQueryCenter 的监听切换起点。取消时原输入和上一个拾取点都保留。
  function startPickCenter() {
    error.value = null;
    toolStore.setToolMode('pick_query_center');
  }

  function cancelPickCenter() {
    if (pickingCenter.value) toolStore.setToolMode('none');
  }

  function normalizeRequestFromCenter(center: SpatialQueryPoint, centerSource: SpatialQueryCenterSource): SpatialQueryRequest {
    const filters = makeFilters(draft);
    const { sortBy } = parseRequestMode(draft);
    return {
      mode: draft.mode,
      resultView: useTree.value ? 'tree' : 'list',
      ...(draft.includeIntersectingRooms ? { includeIntersectingRooms: true } : {}),
      centerSource,
      center: { ...center },
      // 半径钳到服务端上限、每页数量补缺省：草稿可能来自 URL / 宿主脚本 / 被清空的输入框，请求不带坏值出门
      radius: clampRadiusMm(draft.radius),
      shape: draft.shape,
      filters,
      limit: normalizePageLimit(draft.limit),
      sortBy,
      refno: draft.mode === 'distance' && isRefnoCenterSource(draft.distanceCenterSource) ? draft.refno.trim() || undefined : undefined,
      includeSelf: shouldIncludeSelf(draft),
    };
  }

  function queryLocal(viewer: ViewerLike, request: SpatialQueryRequest): SpatialQueryResultItem[] {
    const refnos = resolveLoadedRefnos(viewer);
    const results: SpatialQueryResultItem[] = [];
    // 查看器盒是场景坐标，请求中心是 mm：盒先换回 mm，距离 / 相交才与服务端同口径。
    const transform = resolveSceneWorldTransform(viewer);
    const radius = request.radius;
    const minx = request.center.x - radius;
    const miny = request.center.y - radius;
    const minz = request.center.z - radius;
    const maxx = request.center.x + radius;
    const maxy = request.center.y + radius;
    const maxz = request.center.z + radius;

    for (const refno of refnos) {
      // refno 模式（含「当前选中」没盒时的 refno 兜底）默认剔除源构件自身
      if (request.refno && request.includeSelf === false && normalizeRefno(refno) === normalizeRefno(request.refno)) {
        continue;
      }
      const sceneAabb = viewer.scene.getAABB([refno]) || viewer.scene.objects[refno]?.aabb || null;
      if (!sceneAabb) continue;
      const aabb = transform.aabbToWorldMm(sceneAabb);
      const center = aabbToCenter(aabb);
      const distance = aabbMinDistanceToPoint(aabb, request.center);
      const intersectsCube =
        aabb[3] >= minx && aabb[0] <= maxx &&
        aabb[4] >= miny && aabb[1] <= maxy &&
        aabb[5] >= minz && aabb[2] <= maxz;
      const intersectsSphere = distance <= radius;
      const matchShape = request.shape === 'cube' ? intersectsCube : intersectsSphere;
      if (!matchShape) continue;

      const noun = findNounByRefnoAcrossAllDbnos(refno)
        || (viewer.scene.objects as Record<string, { noun?: string } | undefined>)[refno]?.noun
        || 'UNKNOWN';
      const specValue = findSpecValueByRefnoAcrossAllDbnos(refno) ?? 0;
      const visible = viewer.scene.objects[refno]?.visible !== false;
      const item = {
        refno,
        noun,
        specValue,
        loaded: true,
        visible,
      };
      if (!matchFilters(item, request.filters)) continue;

      results.push({
        refno,
        noun,
        specValue,
        specName: toSpecName(specValue),
        // 库号供 gen-model-v1 下按库分组 / 批量加载分桶；db_meta 没加载时为 null，抽屉归「库未知」
        dbnum: tryGetDbnumByRefno(refno),
        distance,
        loaded: true,
        visible,
        matchedBy: 'viewer-local',
        position: center,
        bbox: aabbToStruct(aabb),
        name: refno,
        sourceModel: null,
      });
    }

    return results;
  }

  /** 查看器里该 refno 此刻是否可见；没有这个对象（未加载 / 占位）按可见算，与结果项的缺省一致。 */
  function isViewerObjectVisible(viewer: ViewerLike, refno: string): boolean {
    return viewer.scene.objects[refno]?.visible !== false;
  }

  type MergeResultsOptions = {
    /** 有翻页时先取回的完整命中集合；用来判定「本地命中、但服务端整个命中集合里都没有」。 */
    fullMatches?: SpatialQueryFullMatchSet | null;
    /**
     * 有翻页却没拿到全集（`nearbyRefnos` 失败）：批量操作会退回只作用于当前页，要在结果里说出来；
     * 没翻页时本页就是全集，不算这一档。
     */
    fullMatchesUnavailable?: boolean;
    /** 查看器里某 refno 当前是否可见；不给则一律按可见。 */
    isVisible?: (refno: string) => boolean;
    /** 当前源 `sort=name` 是不是真按名称排全集（`SpatialQueryCapabilities.nameSortExact`）；不是就在结果里提示。 */
    nameSortExact?: boolean;
  };

  /**
   * 有翻页时先取回的完整命中集合并进本地独有命中：`refnos` 补上本页条目（含本地独有），
   * 按库 / 按专业的分桶也各加一份，「仅显示本库 / 加载本专业」才带得上它们。
   */
  function extendFullMatches(
    full: SpatialQueryFullMatchSet,
    pageItems: SpatialQueryResultItem[],
    localOnlyItems: SpatialQueryResultItem[],
  ): SpatialQueryFullMatchSet {
    // 截断时只能确认返回的编号。本页仍可单独操作，不能借翻页扩大跨页范围。
    if (full.truncated) return full;
    const refnos = uniqStrings([...full.refnos, ...pageItems.map((item) => item.refno)]);
    if (localOnlyItems.length === 0 && refnos.length === full.refnos.length) return full;
    const byDbnum: Record<string, string[]> = { ...full.byDbnum };
    const bySpecValue: Record<string, string[]> = { ...full.bySpecValue };
    for (const item of localOnlyItems) {
      if (typeof item.dbnum === 'number') {
        byDbnum[String(item.dbnum)] = uniqStrings([...(byDbnum[String(item.dbnum)] ?? []), item.refno]);
      }
      bySpecValue[String(item.specValue)] = uniqStrings([...(bySpecValue[String(item.specValue)] ?? []), item.refno]);
    }
    return { ...full, refnos, byDbnum, bySpecValue, total: full.total + localOnlyItems.length };
  }

  function mergeResults(
    request: SpatialQueryRequest,
    localItems: SpatialQueryResultItem[],
    serverResp: ApiSpatialQueryResult | null,
    viewerLoadedRefnos?: Set<string> | null,
    options: MergeResultsOptions = {},
  ): SpatialQueryResultSet {
    const merged = new Map<string, SpatialQueryResultItem>();
    // loaded 以查看器实际加载集为准。本地扫描结果只是「检索形状内命中」的
    // 子集：refno 模式服务端按源 AABB 表面量距离、本地按中心点量，已加载
    // 但落在两种口径差集里的构件若用 localItems 判定会被误标成未加载。
    const loadedRefnos = viewerLoadedRefnos ?? new Set(localItems.map((item) => item.refno));
    const isVisible = options.isVisible ?? (() => true);
    const warnings: string[] = [];
    const localByRefno = new Map(localItems.map((item) => [item.refno, item]));
    const serverResults = serverResp?.results ?? [];
    const page = Math.max(1, Math.floor(serverResp?.page ?? 1));
    const perPage = Math.max(1, Math.floor(serverResp?.per_page ?? request.limit));
    const hasMore = Boolean(serverResp?.has_more ?? serverResp?.truncated ?? false);
    /**
     * 本地命中、但服务端整个命中集合里都没有的已加载构件（v1 树里没有 TUBI，索引也可能落后于场景）。
     * 服务端为准、本地补漏：只在第 1 页按本地排序追加在服务端条目之后，不算进服务端的页数。
     */
    const localOnlyItems: SpatialQueryResultItem[] = [];

    if (serverResp) {
      if (hasMore) {
        warnings.push('还有更多结果，请翻页查看');
      } else if (serverResp.truncated || serverResp.truncated_results) {
        warnings.push('服务端结果已按当前页数量返回');
      }
      if (serverResp.truncated_candidates) {
        warnings.push('候选已达上限，结果可能不完整');
      }
      if (serverResp.truncated_results) {
        warnings.push('结果已达上限，请缩小半径或增加筛选条件');
      }
      // refno 路由的请求（距离查询 refno / 中心线、「当前选中」无盒兜底）中心要服务端解，「仅看已加载 / 仅看当前可见」
      // 只能在服务端分页之后于本页内后筛：服务端不知道这两项，总数与页数按它的全量计
      if (request.resultView !== 'tree' && (request.filters.onlyLoaded || request.filters.onlyVisible)) {
        warnings.push('加载和可见性筛选仅限本页，总数和页数不变');
      }
      // 「按名称」在 gen-model-v1 只为本页补名字，全集按 noun / refno 近似排（spec §4.13）：顺序不是名称序，说出来
      if (request.sortBy === 'nameAsc' && options.nameSortExact === false) {
        warnings.push('仅本页补全名称，跨页按类型和编号排序');
      }
      // 房间过滤下（ADR 0067）归属只有服务端判得出：本地扫描的独有命中不追加（下面按 hasRoomFilter 跳过），说一句
      if (hasRoomFilter(request) && (request.filters.onlyLoaded || request.filters.onlyVisible)) {
        warnings.push('房间筛选仅含已在服务端登记的构件');
      }
      // 全集有服务端上限（v1 result_cap 100000 / legacy 中心线一页 10000），超出时跨页批量操作只动取到的这部分；
      // 全集取不到（接口失败）时退回只动当前页——两种都要说，否则「全部隐藏」静默地少动一批
      if (options.fullMatches?.truncated) {
        const full = options.fullMatches;
        const capText = typeof full.cap === 'number' && full.cap > 0 ? `，服务端上限 ${full.cap}` : '';
        warnings.push(`仅获取 ${full.refnos.length} / ${full.total} 项${capText}；${BATCH_ACTIONS_LABEL}仅限已获取项`);
      } else if (options.fullMatchesUnavailable) {
        warnings.push(request.resultView === 'tree'
          ? '未取全编号，批量操作和复制仅限已读取的构件'
          : '未取全编号，批量操作和复制仅限本页');
      }
      // 服务端的非致命问题（中心线模式成员表取不到 → 结果可能混入 BRAN 自身构件）原样带给用户
      for (const warning of serverResp.warnings ?? []) {
        warnings.push(warning);
      }

      for (const raw of serverResults) {
        // refno 模式服务端已经剔掉源自身；中心线模式走的 `/query` 还没有这一步，源 BRAN 会以 0 距离回来，这里兜一道。
        // 它的 TUBI / 成员构件在这里认不出来，仍靠服务端。
        if (request.refno && request.includeSelf === false && normalizeRefno(raw.refno) === normalizeRefno(request.refno)) {
          continue;
        }
        const existing = localByRefno.get(raw.refno);
        const loaded = loadedRefnos.has(raw.refno);
        // 可见性直读查看器：本地扫描已按「仅看当前可见」把隐藏构件剔出 localItems，从 existing 推会缺省成「可见」而漏过过滤；
        // 没加载的构件查看器里没有对象，沿用缺省「可见」
        const visible = existing?.visible ?? (loaded ? isVisible(raw.refno) : true);
        const normalized = toSpatialItemFromApi(raw, loaded, visible);

        if (existing) {
          merged.set(raw.refno, {
            ...normalized,
            ...existing,
            noun: existing.noun !== 'UNKNOWN' ? existing.noun : normalized.noun,
            specValue: existing.specValue !== 0 ? existing.specValue : normalized.specValue,
            specName: existing.specValue !== 0 ? existing.specName : normalized.specName,
            // 库号以服务端为准（v1 直接给），本地按 refno 查 db_meta 的只在服务端没给时兜底
            dbnum: normalized.dbnum ?? existing.dbnum ?? null,
            // 本地扫描拿不到构件名称，只能回退成 refno；名称一律以服务端为准
            name: normalized.name,
            // 距离同样以服务端为准：排序发生在服务端，refno 模式下服务端按
            // 源 AABB 表面量距离而本地按中心点量，混用会让距离列非单调。
            distance: normalized.distance ?? existing.distance,
            matchedBy: 'merged',
            bbox: existing.bbox ?? normalized.bbox,
            position: existing.position ?? normalized.position,
            loaded: true,
          });
          continue;
        }

        if (!matchFilters({
          refno: normalized.refno,
          noun: normalized.noun,
          specValue: normalized.specValue,
          loaded: normalized.loaded,
          visible: normalized.visible,
        }, request.filters)) {
          continue;
        }

        merged.set(raw.refno, normalized);
      }

      // 本地独有命中：要能证明它不在服务端整个命中集合里——没翻页时本页就是全集；有翻页要看先取回的全集，
      // 取不到就不追加（否则它可能在第 3 页再出现一次）。只追加在第 1 页。关键字服务端没替它判过，这里补上。
      // 带房间过滤时一条都不追加：本地扫描判不了房间归属，追加进来的就是没过房间条件的（ADR 0067）。
      const serverRefnos = new Set(serverResults.map((raw) => raw.refno));
      const fullRefnos = options.fullMatches ? new Set(options.fullMatches.refnos) : null;
      // Refno 查询由服务端按源物项子树排除自身，不能把这些成员作为本地独有项再添回来。
      if (page === 1 && !options.fullMatches?.truncated && (!hasMore || fullRefnos) && !hasRoomFilter(request) && !isRefnoRoutedRequest(request)) {
        for (const item of localItems) {
          if (serverRefnos.has(item.refno) || fullRefnos?.has(item.refno)) continue;
          if (!includesKeyword(item.refno, item.noun, request.filters.keyword)) continue;
          localOnlyItems.push(item);
        }
      }
    } else {
      // 没有服务端结果时关键字无人判定，这里补上
      for (const item of localItems) {
        if (!includesKeyword(item.refno, item.noun, request.filters.keyword)) continue;
        merged.set(item.refno, item);
      }
    }

    // 有服务端结果时沿用其顺序（已按 sort 在分页前排好），本地独有命中按同一排序口径接在后面；
    // 纯本地路径（「仅看已加载 / 仅看当前可见」、无服务端）在前端排序，且不分页——本地扫描一次给全。
    const mergedItems = Array.from(merged.values());
    const items = serverResp
      ? [...mergedItems, ...sortItems(localOnlyItems, request.sortBy)]
      : sortItems(mergedItems, request.sortBy);
    const inferredTotal = hasMore ? Math.max(mergedItems.length, page * perPage + 1) : mergedItems.length;
    // 服务端口径的总数管页数；对用户显示的「共 N 项」再加上本地独有命中
    const serverTotal = Math.max(serverResp?.total_count ?? inferredTotal, mergedItems.length);
    const total = serverResp ? serverTotal + localOnlyItems.length : items.length;
    const loadedCount = items.filter((item) => item.loaded).length;
    const unloadedCount = items.length - loadedCount;
    const serverCenter = normalizeServerCenter(serverResp?.center);

    return {
      request,
      ...(serverResp?.match_revision ? { matchRevision: serverResp.match_revision } : {}),
      items,
      fullMatches: options.fullMatches ? extendFullMatches(options.fullMatches, items, localOnlyItems) : null,
      filterOptions: normalizeServerFilterOptions(serverResp),
      center: serverCenter,
      queryBBox: queryBBoxFromResponse(serverResp),
      serverRadius: typeof serverResp?.radius === 'number' ? serverResp.radius : null,
      serverShape: normalizeServerShape(serverResp?.shape),
      truncatedCandidates: Boolean(serverResp?.truncated_candidates ?? false),
      truncatedResults: Boolean(serverResp?.truncated_results ?? false),
      candidateCount: typeof serverResp?.candidate_count === 'number' ? serverResp.candidate_count : null,
      candidateCap: typeof serverResp?.candidate_cap === 'number' ? serverResp.candidate_cap : null,
      resultCap: typeof serverResp?.result_cap === 'number' ? serverResp.result_cap : null,
      page,
      perPage,
      returnedCount: items.length,
      totalPages: serverResp ? Math.max(1, Math.ceil(serverTotal / perPage)) : 1,
      hasMore,
      total,
      loadedCount,
      unloadedCount,
      truncated: Boolean(hasMore || serverResp?.truncated || serverResp?.truncated_candidates || serverResp?.truncated_results),
      warnings,
      groups: buildGroups(items, mergeSpecGroupCounts(serverResp, localOnlyItems)),
      dbnumGroups: serverResp ? mergeDbnumGroups(serverResp.dbnum_groups, localOnlyItems) : mergeDbnumGroups(null, items),
      coverage: serverResp?.coverage ?? null,
      roomStatus: normalizeServerRoomStatus(serverResp?.room_status),
      localOnly: !serverResp,
    };
  }

  /** 房间过滤只在有房间时才带这一格：老用例对请求参数做精确断言，没给就不多一个键。 */
  function roomsParam(request: SpatialQueryRequest): Pick<ApiSpatialNearbyParams, 'rooms'> {
    return hasRoomFilter(request) ? { rooms: request.filters.rooms.join(',') } : {};
  }

  function toNearbyParams(request: SpatialQueryRequest): ApiSpatialNearbyParams {
    const base = {
      radius: request.radius,
      shape: request.shape,
      nouns: request.filters.nouns.length > 0 ? request.filters.nouns.join(',') : undefined,
      spec_values: request.filters.specValues.length > 0 ? request.filters.specValues.join(',') : undefined,
      keyword: request.filters.keyword || undefined,
      sort: SORT_BY_TO_SERVER_PARAM[request.sortBy],
      include_negative: request.filters.includeNegative,
      ...roomsParam(request),
    };

    if (isRefnoRoutedRequest(request)) {
      return {
        ...base,
        refno: request.refno,
        include_self: request.includeSelf ?? false,
        ...centerlineSourceMode(request),
      };
    }

    return {
      ...base,
      x: request.center.x,
      y: request.center.y,
      z: request.center.z,
    };
  }

  /** 「沿管道中心线」那一档要多带 `source_mode`；其余请求一个字段都不多给，老用例的参数断言原样成立。 */
  function centerlineSourceMode(request: SpatialQueryRequest): Pick<ApiSpatialNearbyParams, 'source_mode'> {
    return request.centerSource === 'bran_centerline' ? { source_mode: 'bran_centerline' } : {};
  }

  /**
   * 走服务端 refno 模式的请求：距离查询「通过 Refno」/「沿管道中心线」，以及范围查询「当前选中」在查看器
   * 解不出盒时的兜底（`resolveRequest` 给它带上 `refno`）。「手输坐标 / 拾取」永远是点模式，即使草稿里残留着 refno。
   */
  function isRefnoRoutedRequest(request: SpatialQueryRequest): request is SpatialQueryRequest & { refno: string } {
    return !!request.refno && (isRefnoCenterSource(request.centerSource) || request.centerSource === 'selected');
  }

  /**
   * 取回完整命中集合：批量操作按它作用于整个结果集，合并时也靠它判「本地命中、但服务端整个集合里都没有」。
   * 只在结果有翻页时才打（没翻页当前页就是全集）；取不到不影响本次查询，批量操作回退到当前页。
   */
  async function fetchFullMatchSet(request: SpatialQueryRequest): Promise<SpatialQueryFullMatchSet | null> {
    try {
      const resp = await fetchNearbyRefnos(toNearbyParams(request));
      if (!resp.success) return null;
      const normalizeGroups = (groups: Record<string, string[]> = {}) => Object.fromEntries(
        Object.entries(groups).map(([key, ids]) => [key, uniqStrings(ids)]),
      );
      const full = {
        ...(resp.match_revision ? { matchRevision: resp.match_revision } : {}),
        refnos: uniqStrings(resp.refnos),
        byDbnum: normalizeGroups(resp.by_dbnum),
        bySpecValue: normalizeGroups(resp.by_spec_value),
        total: resp.total_count,
        truncated: Boolean(resp.truncated),
        cap: typeof resp.cap === 'number' && Number.isFinite(resp.cap) ? resp.cap : null,
      };
      return full.truncated ? filterSceneMatches(full, () => true) : full;
    } catch {
      return null;
    }
  }

  /** `refnos`：树节点动作直接给它名下的构件（ADR 0068），不再按专业 / 库取 */
  type BatchScope = { specValue?: number; dbnum?: number; refnos?: string[] };
  /**
   * 批量操作跨不跨页：`all` = 整个命中集合（取不到全集时退回当前页），「只加载未加载」、分组按钮、全部显示、隔离用它——
   * 它们的语义都是「结果里的全部」；`current` = 只动当前页列出的条目，只有「加载当前页」用它——摘要行的「当前页 N 项」数的就是这一页。
   * 改前「加载当前页」也走全集，1387 项的结果点下去会把全集拉下来（plan 2026-09-13 空间范围查询 §7 联调记录）。
   */
  type BatchPages = 'current' | 'all';

  /** 批量操作的作用域：缺省整个命中集合、取不到时回退当前页，`pages: 'current'` 只取当前页；可按专业（legacy）或按库（gen-model-v1）取一组。 */
  function resolveBatchRefnos(options: BatchScope & { pages?: BatchPages } = {}): string[] {
    // 显式给的 refno 不依赖结果集——BRAN 净距的「X 光查看」等入口没有经过空间查询也要能隔离
    if (options.refnos) return uniqStrings(options.refnos);
    const current = resultSet.value;
    if (!current) return [];

    const full = options.pages === 'current' ? null : current.fullMatches;
    if (full) {
      if (typeof options.specValue === 'number') {
        const grouped = full.bySpecValue[String(options.specValue)];
        if (grouped) return uniqStrings(grouped);
      } else if (typeof options.dbnum === 'number') {
        const grouped = full.byDbnum[String(options.dbnum)];
        if (grouped) return uniqStrings(grouped);
      } else {
        return uniqStrings(full.refnos);
      }
      if (full.truncated) return [];
    }

    return uniqStrings(current.items
      .filter((item) => typeof options.specValue !== 'number' || item.specValue === options.specValue)
      .filter((item) => typeof options.dbnum !== 'number' || item.dbnum === options.dbnum)
      .map((item) => item.refno));
  }

  /**
   * 管件带直段（2026-09-21，`deliveryUnitScene.ts`）：一批要显隐 / 隔离的结果 refno，连同它们所属 BRAN 的整体——BRAN 自己的 refno
   * （gen-model 把隐式直管全挂在这儿，树上不列）+ 记录缓存里这一根的其余构件（范围外、树上没列的）。属主按记录缓存认；树态下再把
   * 动作整个盖住的 BRAN 单元也算上（单元下的构件可能都没几何记录，靠属主认不出）。`all` = 「结果里的全部」那一档还带上树里全部 BRAN 单元。
   * 结果项自己的 loaded / visible 计数不含这些伴随 refno——它们不是命中。
   */
  function withCompanions(refnos: string[], scope: 'given' | 'all' = 'given', coveredRefnos: string[] = refnos): string[] {
    return spatialSceneBatch(resultSet.value, refnos, scope, coveredRefnos, sceneCompanions).refnos;
  }

  /** 结果自带的 refno → dbnum（v1 服务端给的），连同全集的 by_dbnum 一起交给批量加载，省掉逐个查库号。 */
  function collectDbnumHints(items: SpatialQueryResultItem[]): Map<string, number> {
    const hints = new Map<string, number>();
    for (const [dbnum, refnos] of Object.entries(resultSet.value?.fullMatches?.byDbnum ?? {})) {
      const parsed = Number(dbnum);
      if (!Number.isFinite(parsed)) continue;
      for (const refno of refnos) hints.set(normalizeRefno(refno), parsed);
    }
    for (const item of items) {
      if (typeof item.dbnum === 'number') hints.set(normalizeRefno(item.refno), item.dbnum);
    }
    return hints;
  }

  async function resolveRequest(): Promise<{ request: SpatialQueryRequest }> {
    status.value = 'resolving-center';
    if (!Number.isFinite(draft.radius) || draft.radius <= 0) throw new Error('请输入大于 0 的查询半径');
    const centerSource = parseRequestMode(draft).centerSource;

    if (draft.mode === 'distance' && isRefnoCenterSource(centerSource)) {
      const refno = draft.refno.trim();
      if (!refno) {
        throw new Error(centerSource === 'bran_centerline' ? '请输入起始管道编号' : '请输入起始构件编号');
      }
      // 抽屉在没有这一档能力时不画按钮；URL / 旧草稿残留下来的选择在这里拦住，别发一个服务端不认的请求
      if (centerSource === 'bran_centerline' && !spatialSource().capabilities.branCenterline) {
        throw new Error('当前数据源不支持沿管道中心线查询');
      }
      return { request: normalizeRequestFromCenter(draft.center, centerSource) };
    }

    if (centerSource === 'selected') {
      applyCurrentSelection();
      if (error.value) throw new Error(error.value);
      const request = normalizeRequestFromCenter(draft.center, centerSource);
      if (selectedCenterRefno.value) {
        // 查看器没盒：发 refno 让服务端按子树盒解中心（方案 3 作兜底，用户 2026-09-14 拍板）；口径同距离查询 refno 模式
        return { request: { ...request, refno: selectedCenterRefno.value, includeSelf: false } };
      }
      return { request };
    }

    if (centerSource === 'pick') {
      const picked = toolStore.pickedQueryCenter.value;
      if (!picked) {
        throw new Error('请先拾取查询中心点');
      }
      draft.center = pickedWorldPosToCenterMm(picked.worldPos);
      return { request: normalizeRequestFromCenter(draft.center, centerSource) };
    }

    if (![draft.center.x, draft.center.y, draft.center.z].every(Number.isFinite)) {
      throw new Error('请填写有效的 X、Y、Z 坐标');
    }
    return { request: normalizeRequestFromCenter(draft.center, centerSource) };
  }

  /** `perPage` 只有树态拿 facet 那一发覆盖成 1（ADR 0068）；平铺态一律按草稿的每页数。 */
  async function querySpatialServer(request: SpatialQueryRequest, page: number, perPage?: number): Promise<ApiSpatialNearbyResult> {
    const serverOptions = {
      nouns: request.filters.nouns.length > 0 ? request.filters.nouns.join(',') : undefined,
      spec_values: request.filters.specValues.length > 0 ? request.filters.specValues.join(',') : undefined,
      keyword: request.filters.keyword || undefined,
      sort: SORT_BY_TO_SERVER_PARAM[request.sortBy],
      page,
      per_page: perPage ?? request.limit,
      shape: request.shape,
      include_negative: request.filters.includeNegative,
      ...roomsParam(request),
    };

    if (isRefnoRoutedRequest(request)) {
      return queryNearbyRefno(request.refno, request.radius, {
        include_self: request.includeSelf ?? false,
        nouns: serverOptions.nouns,
        spec_values: serverOptions.spec_values,
        keyword: serverOptions.keyword,
        sort: serverOptions.sort,
        page: serverOptions.page,
        per_page: serverOptions.per_page,
        shape: serverOptions.shape,
        include_negative: serverOptions.include_negative,
        ...roomsParam(request),
        ...centerlineSourceMode(request),
      });
    }
    return queryNearbyPosition(request.center.x, request.center.y, request.center.z, request.radius, serverOptions);
  }

  /**
   * 「仅看已加载 / 仅看当前可见」= 结果 ⊆ 查看器已加载集，点模式下本地扫描对它是完备的：不打服务端、不分页、前端排序。
   * 改前这两项叠在服务端分页之后后筛：勾「仅看已加载」查 1387 项，摘要「共 1387 项，当前页 3 项」、70 页里大半页是空的。
   * refno 路由的请求（距离查询 refno / 中心线、「当前选中」无盒兜底）中心要服务端解，仍走服务端 + 本页后筛（合并时给出提示）。
   * 带房间过滤的请求同样走服务端：房间归属只有服务端判得出（ADR 0067）。
   */
  function isLocalOnlyRequest(request: SpatialQueryRequest): boolean {
    return (request.filters.onlyLoaded || request.filters.onlyVisible)
      && !isRefnoRoutedRequest(request)
      && !hasRoomFilter(request);
  }

  type RunQueryOptions = {
    id: number;
    page: number;
    /** 服务端解出的 center 是否写回草稿：「执行空间查询」写；翻页 / 改排序沿用旧请求，不碰草稿 */
    syncDraft: boolean;
    previous?: SpatialQueryResultSet;
    resumeExpansion?: SpatialTreeExpansion;
  };

  /** 只把已解出的中心同步给仍在使用同一起点的输入，查询期间用户可以继续编辑。 */
  function resolveServerCenter(request: SpatialQueryRequest, center: SpatialQueryServerCenter | null, syncDraft: boolean) {
    if (!center) return request;
    const { x, y, z } = center;
    if (syncDraft && draft.mode === request.mode && parseRequestMode(draft).centerSource === request.centerSource
      && (!request.refno || normalizeRefno(draft.refno) === normalizeRefno(request.refno))
      && draft.center.x === request.center.x && draft.center.y === request.center.y && draft.center.z === request.center.z) {
      draft.center = { x, y, z };
      if (request.centerSource === 'selected') selectedCenterRefno.value = null;
    }
    return { ...request, center: { x, y, z } };
  }

  /** 服务器按全部命中分页，批量操作和复制仍只针对符合当前场景筛选的构件。 */
  function filterSceneMatches(full: SpatialQueryFullMatchSet, keep: (refno: string) => boolean): SpatialQueryFullMatchSet {
    const refnos = full.refnos.filter(keep);
    const included = new Set(refnos);
    const filterGroups = (groups: Record<string, string[]>) => Object.fromEntries(
      Object.entries(groups).map(([key, ids]) => [key, ids.filter(id => included.has(id))]),
    );
    return { ...full, refnos, byDbnum: filterGroups(full.byDbnum), bySpecValue: filterGroups(full.bySpecValue),
      total: full.truncated ? full.total : refnos.length };
  }

  function checkSnapshot(
    response: ApiSpatialQueryResult,
    full: SpatialQueryFullMatchSet | null,
    previous?: SpatialQueryResultSet,
  ) {
    if (previous && !previous.localOnly) assertMatchRevision(previous.matchRevision, response.match_revision);
    if (!full) return;
    assertMatchRevision(response.match_revision, full.matchRevision);
    if (response.total_count !== undefined && response.total_count !== full.total) throw new SpatialRevisionError();
    const check = membershipOf(full);
    for (const row of response.results ?? []) check(row.refno, row.spec_value);
  }

  /** 每次操作最多重新读取一次。冲突后撤回旧结果，防止在重读期间误用旧编号。 */
  async function runQuery(request: SpatialQueryRequest, options: RunQueryOptions): Promise<void> {
    try {
      await runQueryOnce(request, options);
    } catch (err) {
      if (options.id !== queryId || !(err instanceof SpatialRevisionError)) throw err;
      commitResultSet(null);
      // 只撤销这一轮并发取数。外层的范围显示和加载确认仍属于同一次提交。
      readController?.abort();
      readController = new AbortController();
      await runQueryOnce(request, { ...options, previous: undefined });
    }
  }

  /** 一次查询的主体：本地扫描 / 服务端 / 全集 / 合并 / 落结果集。失败抛出，由调用方决定清不清旧结果。 */
  async function runQueryOnce(request: SpatialQueryRequest, options: RunQueryOptions): Promise<void> {
    const viewer = viewerRef.value;

    // 负实体判定依赖服务端清单；失败不阻断查询（响应里的 is_negative 兜底）。
    await ensureNegativeNounsLoaded(negativeNounsFetcher);

    if (options.id !== queryId) return;
    const wantsTree = request.resultView === 'tree';
    if (isLocalOnlyRequest(request) && !wantsTree) {
      status.value = 'querying-local';
      const localItems = viewer ? queryLocal(viewer, request) : [];
      status.value = 'merging-results';
      commitResultSet(mergeResults(request, localItems, null, viewer ? new Set(resolveLoadedRefnos(viewer)) : null));
      status.value = 'ready';
      return;
    }

    status.value = 'querying-server';
    // 两种模式都以命中构件的全部归属构树。rooms 只在用户指定房间时用于筛选。
    if (wantsTree) {
      const handled = await runTreeQuery(request, options, viewer);
      if (handled || options.id !== queryId) return;
    }
    if (wantsTree) request = { ...request, resultView: 'list' };
    const serverResp = await querySpatialServer(request, options.page);
    if (options.id !== queryId) return;
    if (!serverResp.success) {
      throw new Error(serverResp.error || '空间查询失败');
    }

    learnNegativeNounsFromFilterOptions(serverResp.filter_options);

    // 末页同样需要跨页全集，否则翻到最后一页时「全部命中」会突然缩到这一页。
    const paginated = options.page > 1 || Boolean(serverResp.has_more ?? serverResp.truncated ?? false);
    let fullMatches = paginated ? await fetchFullMatchSet(request) : null;
    if (options.id !== queryId) return;
    checkSnapshot(serverResp, fullMatches, options.previous);
    const authoritativeRequest = resolveServerCenter(request, normalizeServerCenter(serverResp.center), options.syncDraft);

    // 本地扫描按「中心点 + 半径」画球 / 方，中心线模式的源是一条走廊、服务端也不回 center，
    // 拿草稿里残留的中心去扫只会混进一批不相干的「本地命中」；这一档以服务端为准，loaded 标记走 viewerLoadedRefnos。
    let localItems: SpatialQueryResultItem[] = [];
    if (viewer && request.centerSource !== 'bran_centerline') {
      status.value = 'querying-local';
      localItems = queryLocal(viewer, authoritativeRequest);
    }

    status.value = 'merging-results';
    const viewerLoadedRefnos = viewer ? new Set(resolveLoadedRefnos(viewer)) : null;
    if (fullMatches && (request.filters.onlyLoaded || request.filters.onlyVisible)) {
      fullMatches = filterSceneMatches(fullMatches, refno => Boolean(viewerLoadedRefnos?.has(refno)
        && (!request.filters.onlyVisible || (viewer && isViewerObjectVisible(viewer, refno)))));
    }
    const result = mergeResults(authoritativeRequest, localItems, serverResp, viewerLoadedRefnos, {
      fullMatches,
      fullMatchesUnavailable: paginated && !fullMatches,
      isVisible: viewer ? (refno) => isViewerObjectVisible(viewer, refno) : undefined,
      nameSortExact: spatialSource().capabilities.nameSortExact,
    });
    if (wantsTree) {
      result.warnings.unshift('服务端不支持房间层级，已切换为构件列表。');
      draft.resultView = 'list';
    }
    commitResultSet(result);
    status.value = 'ready';
  }

  function treeParams(request: SpatialQueryRequest): ApiSpatialNearbyParams {
    return {
      ...toNearbyParams(request),
      ...(request.includeIntersectingRooms ? { include_intersecting_rooms: true } : {}),
    };
  }

  /** 场景状态只在查看器里可知。按完整单元分批补齐，旧版服务忽略 leaf_page 时才逐组取。 */
  async function completeSceneTree(initial: SpatialTreeResult, params: ApiSpatialNearbyParams, id: number) {
    const pending: SpatialTreeRead[] = [];
    const pageBySelector = new Map<string, number>();
    if (initial.leaf_pages !== undefined) {
      if (!Number.isSafeInteger(initial.leaf_pages) || initial.leaf_pages < 1 || initial.leaf_pages > initial.leaf_count) {
        throw new Error('房间明细分页有误，请重新查询');
      }
      assertCompatibleTree(initial, initial, { leafPage: 1 }, pageBySelector);
      for (let page = 2; page <= initial.leaf_pages; page++) pending.push({ leafPage: page });
    } else {
      const selectors = new Map<string, SpatialTreeLeafSelector>();
      for (const room of initial.rooms) for (const spec of room.specs) {
        for (const group of spec.unit_types) for (const unit of group.units) {
          if (!unit.elements) selectors.set('unit:' + unit.refno, { unit: unit.refno });
        }
        for (const group of spec.others.by_noun) {
          if (!group.elements) selectors.set('noun:' + group.noun, { otherNoun: group.noun });
        }
      }
      pending.push(...selectors.values());
    }

    let tree = initial;
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(3, pending.length) }, async () => {
      while (id === queryId && next < pending.length) {
        const selector = pending[next++]!;
        try {
          const partial = await fetchTree(params, selector);
          if (id !== queryId) return;
          if (!partial.success) throw new Error(partial.error || '无法读取房间明细');
          assertCompatibleTree(tree, partial, selector, pageBySelector);
          tree = mergeTreeLeaves(tree, partial);
        } catch (error) {
          next = pending.length;
          throw error;
        }
      }
    }));
    if (id === queryId && tree.rooms.some(node => !treeNodeLeavesInline({ kind: 'room', node }))) {
      throw new Error('未能获取全部房间明细，请重新查询');
    }
    return tree;
  }

  /**
   * 树态的一次查询（ADR 0068）：树路由与同参 `nearby`（只取 1 条，拿 facet 计数 / 按库分组）并行；树的叶子摊平成一页交给
   * `mergeResults`（loaded / visible / warnings 原样），`total` = 树的去重数、不分页；叶子内联时整树就是全集，未内联另取
   * `nearby/refnos`。树路由不成功（旧构建 404 / 服务端没这条）回 `false`，调用方退回平铺分组。
   */
  async function runTreeQuery(request: SpatialQueryRequest, options: RunQueryOptions, viewer: ViewerLike | null): Promise<boolean> {
    const params = treeParams(request);
    const filterScene = request.filters.onlyLoaded || request.filters.onlyVisible;
    const loaded = filterScene ? new Set(viewer ? resolveLoadedRefnos(viewer) : []) : null;
    const [initialTree, facets] = await Promise.all([
      loaded?.size ? fetchTree(params, { leafPage: 1 }) : fetchTree(params),
      querySpatialServer(request, 1, 1).catch(() => null),
    ]);
    if (options.id !== queryId) return true;
    let treeResp = initialTree;
    if (!treeResp.success) {
      // 房间体制不可用 / 中心没盒这类是真错误（nearby 也会同样失败），直接抛；「源 / 构建没有这条路由」才退回平铺
      if (!treeResp.unsupported) {
        throw new Error(treeResp.error || '无法读取房间层级，请重试');
      }
      if (request.mode === 'range') {
        throw new Error(treeResp.error || '暂不支持房间层级，请切换到构件列表');
      }
      return false;
    }
    if (treeResp.leaves_inline) assertCompatibleTree(treeResp, treeResp, { leafPage: 1 });
    if (facets?.success) assertMatchRevision(treeResp.match_revision, facets.match_revision);
    if (options.previous?.tree) assertMatchRevision(options.previous.tree.tree_revision, treeResp.tree_revision);
    if (loaded) {
      if (!treeResp.leaves_inline && loaded.size) {
        treeResp = await completeSceneTree(treeResp, params, options.id);
        if (options.id !== queryId) return true;
        if (!treeResp.match_revision) {
          const rawMatches = await fetchFullMatchSet(request);
          if (options.id !== queryId) return true;
          checkSnapshot(treeToNearbyResult(treeResp, request.sortBy, null), rawMatches);
        }
      }
      treeResp = filterTreeLeaves(treeResp,
        (refno) => loaded.has(refno) && (!request.filters.onlyVisible || Boolean(viewer && isViewerObjectVisible(viewer, refno))),
        (key) => {
          const visible = viewer?.scene.isTubeSegmentVisible?.(key);
          return request.filters.onlyVisible ? visible === true : visible != null;
        },
      );
    }
    if (facets?.success) {
      learnNegativeNounsFromFilterOptions(facets.filter_options);
    }
    // 冲突重读先把原组与最新骨架一起校验，确认一致后才允许操作新结果。
    const resume = options.resumeExpansion;
    let leafError: string | undefined;
    if (resume && !treeResp.leaves_inline) {
      try {
        const partial = await fetchTree(params, resume.selector);
        if (options.id !== queryId) return true;
        if (!partial.success) throw new Error(partial.error || '无法读取该组构件');
        assertCompatibleTree(treeResp, partial, resume.selector);
        treeResp = mergeTreeLeaves(treeResp, partial);
      } catch (err) {
        if (options.id !== queryId) return true;
        if (err instanceof SpatialRevisionError) throw err;
        leafError = formatQueryError(err);
      }
    }
    const serverResp = treeToNearbyResult(treeResp, request.sortBy, facets?.success ? facets : null);
    const fullMatches = treeResp.leaves_inline ? fullMatchesFromTree(treeResp) : await fetchFullMatchSet(request);
    if (options.id !== queryId) return true;
    checkSnapshot(serverResp, fullMatches, options.previous);
    const authoritativeRequest = resolveServerCenter(request, normalizeServerCenter(serverResp.center), options.syncDraft);
    status.value = 'merging-results';
    const viewerLoadedRefnos = viewer ? new Set(resolveLoadedRefnos(viewer)) : null;
    const merged = mergeResults(authoritativeRequest, [], serverResp, viewerLoadedRefnos, {
      fullMatches,
      fullMatchesUnavailable: !treeResp.leaves_inline && !fullMatches,
      isVisible: viewer ? (refno) => isViewerObjectVisible(viewer, refno) : undefined,
    });
    if (!treeResp.leaves_inline) {
      merged.warnings.push(`共 ${treeResp.leaf_count} 行明细（含直管，跨房分计），超过 ${treeResp.leaf_cap} 行。展开分组查看明细。`);
    }
    if (request.includeIntersectingRooms && !initialTree.room_intersections) {
      merged.warnings.push('服务端未返回相交房间，当前只显示命中构件所在的房间。请升级服务端后重试。');
    }
    if (!initialTree.tree_revision && !initialTree.leaves_inline) {
      merged.warnings.push('服务端未提供模型版本。已核对房间结构和可用编号，模型更新后请重新查询。');
    }
    commitResultSet({ ...merged, tree: treeResp, page: 1, totalPages: 1, hasMore: false, resumeExpansion: resume });
    if (resume && leafError) treeLeafErrors.value.set(treeLeafKey(resume.selector), leafError);
    status.value = 'ready';
    return true;
  }

  /**
   * 叶子未内联时，按选择器（单元 refno / 其他构件里的一个 noun）把那一组的构件补进树里；补进来的构件同时并进 `items`
   * （loaded / visible 按查看器算），节点动作与行动作才有东西可动。失败只标记该选择器，可原地重试。
   */
  async function expandTreeLeaves(only: SpatialTreeLeafSelector, path: Omit<SpatialTreeExpansion, 'selector'> = {}): Promise<void> {
    const id = queryId;
    const current = resultSet.value;
    if (!current?.tree) return;
    const key = treeLeafKey(only);
    if (pendingLeaves.get(key) === current.request) return;
    pendingLeaves.set(key, current.request);
    treeLeafErrors.value.delete(key);
    try {
      const partial = await fetchTree(treeParams(current.request), only);
      if (!partial.success) {
        throw new Error(partial.error || '无法读取该组构件');
      }
      const latest = resultSet.value;
      if (id !== queryId || !latest?.tree || latest.request !== current.request) return;
      assertCompatibleTree(latest.tree, partial, only);
      const tree = mergeTreeLeaves(latest.tree, partial);
      const check = latest.fullMatches ? membershipOf(latest.fullMatches) : null;
      const viewer = viewerRef.value;
      const loadedRefnos = viewer ? new Set(resolveLoadedRefnos(viewer)) : new Set<string>();
      const known = new Set(latest.items.map((item) => item.refno));
      const added: SpatialQueryResultItem[] = [];
      forEachTreeLeaf(partial, (leaf, specValue) => {
        check?.(leaf.refno, specValue);
        if (known.has(leaf.refno)) return;
        known.add(leaf.refno);
        const loaded = loadedRefnos.has(leaf.refno);
        added.push(toSpatialItemFromApi(
          { refno: leaf.refno, noun: leaf.noun, spec_value: specValue, distance: leaf.distance },
          loaded,
          loaded && viewer ? isViewerObjectVisible(viewer, leaf.refno) : true,
        ));
      });
      commitResultSet({ ...latest, tree, items: [...latest.items, ...added] });
    } catch (err) {
      if (id !== queryId || resultSet.value?.request !== current.request) return;
      if (!(err instanceof SpatialRevisionError)) {
        treeLeafErrors.value.set(key, formatQueryError(err));
        return;
      }
      const freshId = beginQuery();
      commitResultSet(null);
      activeResultRefno.value = null;
      error.value = null;
      try {
        await runQueryOnce(current.request, {
          id: freshId, page: 1, syncDraft: false, resumeExpansion: { selector: only, ...path },
        });
      } catch (refreshError) {
        if (freshId !== queryId) return;
        clearResults();
        error.value = formatQueryError(refreshError);
        status.value = 'error';
      }
    } finally {
      if (pendingLeaves.get(key) === current.request) pendingLeaves.delete(key);
    }
  }

  /**
   * 直段行（方案 B，D5 (i) 只读 + 定位）：点一段直管 = 选中它所属的 BRAN（全局选中 + 查看器高亮，属性面板跟着切到 BRAN），
   * 相机按服务端给的直段世界盒（mm → 场景坐标）飞过去。不加载模型、不改显隐——直管挂在 BRAN 自己的 refno 上、随单元级动作走，
   * 逐段显隐要对象级状态（T4 另议）。查看器没就绪就只写全局选中。
   */
  async function focusTreeTube(unit: SpatialTreeUnitNode, tube: SpatialTreeTubeNode): Promise<void> {
    const id = queryId;
    selection.setSelectedRefno?.(unit.refno);
    const ready = await waitForViewerReady({ timeoutMs: 4_000, viewerRef: viewerRef as Ref<unknown | null> });
    const viewer = viewerRef.value;
    if (id !== queryId || !ready || !viewer) return;
    const previous = viewer.scene.selectedObjectIds.slice();
    if (previous.length > 0) {
      viewer.scene.setObjectsSelected(previous, false);
    }
    viewer.scene.ensureRefnos([unit.refno]);
    viewer.scene.setObjectsSelected([unit.refno], true);
    const [min, max] = [tube.aabb?.min, tube.aabb?.max];
    const aabb6: Aabb6 | null = min && max ? [min[0], min[1], min[2], max[0], max[1], max[2]] : null;
    if (!isFiniteAabb6(aabb6)) return;
    // 直段盒是服务端给的权威盒，直接飞；但要走同一套意图登记，否则晚到的批量加载会把它拽走。
    beginCameraIntent();
    viewer.cameraFlight.flyTo({ aabb: resolveSceneWorldTransform(viewer).aabbToScene(aabb6!), fit: true, duration: 0.8 });
  }

  /**
   * 直段行的眼睛（方案 B T4「逐段眼睛」）：只显 / 隐场景里**那一段**直管对象（`DtxCompatScene.setTubeSegmentsVisible`，按
   * `tubeKey(BRAN, 段)` 找对象；对象级、不进 refno 状态表，也不进 `resultSet.items`——直段不是构件）。所属 BRAN 的 refno 级动作
   * （构件眼睛、全部显 / 隐、只显 / 隔离…）一来整条覆盖、这层清空。对象没装进场景（BRAN 未加载 / 老服务端没给 `tube`）什么都不做，
   * 回 `'tube-not-loaded'`（调用方提示先加载）；查看器没有这一档能力回 `'unsupported'`。
   */
  function toggleTreeTubeVisible(unit: SpatialTreeUnitNode, tube: SpatialTreeTubeNode): 'applied' | 'tube-not-loaded' | 'unsupported' {
    const viewer = viewerRef.value;
    if (!viewer?.scene.setTubeSegmentsVisible) return 'unsupported';
    const key = tubeKey(unit.refno, tube);
    const applied = viewer.scene.setTubeSegmentsVisible([key], isDtxTubeSegmentHidden(key));
    return applied.length > 0 ? 'applied' : 'tube-not-loaded';
  }

  /** 「执行空间查询」：按当前草稿重解中心再查；失败清掉旧结果（旧结果对应的不是这份草稿）。 */
  async function submitQuery(page = 1) {
    const id = beginQuery();
    error.value = null;
    activeResultRefno.value = null;

    try {
      const { request } = await resolveRequest();
      if (id === queryId) await runQuery(request, { id, page, syncDraft: true });
    } catch (err) {
      if (id !== queryId) return;
      clearResults();
      error.value = formatQueryError(err);
      status.value = 'error';
    }
  }

  /**
   * 翻页 / 改排序：沿用上一次结果的请求（已解出的中心、refno、过滤条件），不重解中心、不碰草稿。
   * 改前每次都重跑 `applyCurrentSelection`：用户在查看器里换了选中再点「下一页」，第 2 页的中心就成了新选中的、
   * 「共 N 项」也随之换掉；点空白清掉选中再翻页直接报「请先选中一个模型」并把第 1 页清空。
   * 失败（翻第 2 页撞上 503 `spatial_not_ready` / 网络抖动）保留旧结果，只显示错误条。
   */
  async function requeryResults(options: { page?: number; sortBy?: SpatialQuerySortBy; resultView?: SpatialResultView } = {}) {
    const current = resultSet.value;
    if (!current) {
      await submitQuery(options.page ?? 1);
      return;
    }
    const request: SpatialQueryRequest = {
      ...current.request,
      resultView: options.resultView ?? current.request.resultView,
      sortBy: options.sortBy ?? current.request.sortBy,
    };
    error.value = null;
    activeResultRefno.value = null;

    const id = beginQuery();
    try {
      await runQuery(request, { id, page: options.page ?? 1, syncDraft: false, previous: current });
    } catch (err) {
      if (id !== queryId) return;
      if (err instanceof SpatialRevisionError) clearResults();
      if (options.resultView) draft.resultView = current.tree ? 'tree' : 'list';
      if (options.sortBy) draft.sortBy = current.request.sortBy;
      error.value = formatQueryError(err);
      status.value = 'error';
    }
  }

  async function ensureResultLoaded(item: SpatialQueryResultItem, isCurrent: () => boolean): Promise<void> {
    if (item.loaded) return;
    const requestId = nextRequestId();
    const result = await showModelByRefnosWithAck({
      refnos: [item.refno],
      flyTo: false,
      requestId,
      timeoutMs: 10_000,
      ensureViewerReady: true,
      viewerRef: viewerRef as Ref<unknown | null>,
    });
    if (!isCurrent()) return;
    if (result.error || result.fail.length > 0 || result.ok.length === 0) {
      throw new Error(result.error || result.fail[0]?.error || `模型加载失败（${item.refno}）`);
    }

    const currentItem = resultSet.value?.items.find((entry) => entry.refno === item.refno);
    if (currentItem) {
      currentItem.loaded = true;
      currentItem.visible = true;
    }
    if (resultSet.value) {
      commitResultSet(resultSet.value);
    }
  }

  async function activateResult(item: SpatialQueryResultItem) {
    const id = queryId;
    const request = resultSet.value?.request;
    const isCurrent = () => id === queryId && request === resultSet.value?.request;
    const ready = await waitForViewerReady({ timeoutMs: 4_000, viewerRef: viewerRef as Ref<unknown | null> });
    const viewer = viewerRef.value;
    if (!isCurrent()) return;
    if (!ready || !viewer) {
      error.value = '查看器未就绪';
      status.value = 'error';
      return;
    }

    try {
      status.value = 'loading-model-for-result';
      try {
        await ensureResultLoaded(item, isCurrent);
        if (!isCurrent()) return;
        if (!hasRenderableSpatialResult(viewer as ViewerRuntimeLike, item.refno)) {
          const proxyResult = await loadSpatialQueryAabbProxies(viewer as ViewerRuntimeLike, [item], { isCurrent });
          if (proxyResult.ok.length === 0) {
            throw new Error(proxyResult.fail[0]?.error || `模型加载失败（${item.refno}）`);
          }
        }
      } catch (loadError) {
        if (!isCurrent()) return;
        const proxyResult = await loadSpatialQueryAabbProxies(viewer as ViewerRuntimeLike, [item], { isCurrent });
        if (proxyResult.ok.length === 0) {
          throw loadError;
        }
      }

      if (!isCurrent()) return;
      status.value = 'flying-to-result';
      const previous = viewer.scene.selectedObjectIds.slice();
      if (previous.length > 0) {
        viewer.scene.setObjectsSelected(previous, false);
      }
      // 与查看器点选同一条路：全局选中也写，属性面板 / 模型树跟着走（改前只改查看器高亮）
      selection.setSelectedRefno?.(item.refno);
      viewer.scene.ensureRefnos([item.refno]);
      viewer.scene.setObjectsVisible([item.refno], true);
      viewer.scene.setObjectsSelected([item.refno], true);

      // 场景里拿不到盒时退回结果项的 bbox（mm），飞行前换到场景坐标。
      const fallbackAabb = bboxToAabb6(item.bbox);
      const aabb = viewer.scene.getAABB([item.refno])
        ?? (fallbackAabb ? resolveSceneWorldTransform(viewer).aabbToScene(fallbackAabb) : null);
      if (aabb) {
        viewer.cameraFlight.flyTo({ aabb, fit: true, duration: 0.8 });
      }

      activeResultRefno.value = item.refno;
      const currentItem = resultSet.value?.items.find((entry) => entry.refno === item.refno);
      if (currentItem) {
        currentItem.loaded = true;
        currentItem.visible = true;
      }
      if (resultSet.value) {
        commitResultSet(resultSet.value);
      }
      status.value = 'ready';
    } catch (err) {
      if (!isCurrent()) return;
      error.value = modelOperationError(err, '模型加载失败');
      status.value = 'error';
    }
  }

  function pickResultItems(options: LoadResultsOptions) {
    const hits = resolveBatchRefnos(options);
    const all = options.pages !== 'current' && !options.refnos && options.specValue == null && options.dbnum == null;
    const scene = spatialSceneBatch(resultSet.value, hits, all ? 'all' : 'given', hits, sceneCompanions);
    const byRefno = new Map((resultSet.value?.items ?? []).map((item) => [normalizeRefno(item.refno), item]));
    const loadedRefnos = new Set(viewerRef.value ? resolveLoadedRefnos(viewerRef.value) : []);
    for (const [refno, item] of byRefno) {
      if (item.loaded) loadedRefnos.add(refno);
    }
    const wanted = (refno: string) => !options.onlyUnloaded || !loadedRefnos.has(refno);
    const targets = hits.filter(wanted).map((refno) => {
      const existing = byRefno.get(refno);
      if (existing) return existing;

      // 全集里的跨页项没有明细，补一个最小可用的占位项供批量加载使用。
      return {
        refno,
        noun: 'UNKNOWN',
        specValue: options.specValue ?? 0,
        specName: toSpecName(options.specValue ?? 0),
        dbnum: options.dbnum ?? null,
        distance: null,
        loaded: loadedRefnos.has(refno),
        visible: false,
        matchedBy: 'server-spatial-index',
        name: refno,
        position: null,
        bbox: null,
        sourceModel: null,
      } satisfies SpatialQueryResultItem;
    });
    return { targets, refnos: scene.refnos.filter(wanted), branRoots: scene.roots };
  }

  type LoadResultsOptions = { signal?: AbortSignal; onlyUnloaded?: boolean; flyTo?: boolean; pages?: BatchPages } & BatchScope;

  /**
   * `loadResults(options)` 会去加载多少个模型——与它同一套取法（全集 / 当前页、按库 / 按专业、只算未加载），
   * 供抽屉在跨页的大批量加载前先弹确认（「只加载未加载」、分组「加载本库 / 本专业」超过阈值时显示数量，用户 2026-09-14 拍板）。
   */
  function countLoadTargets(options: LoadResultsOptions = {}): number {
    return pickResultItems(options).refnos.length;
  }

  async function loadResults(options: LoadResultsOptions = {}) {
    const id = queryId;
    const request = resultSet.value?.request;
    const sameQuery = () => queryId === id && resultSet.value?.request === request;
    const isCurrent = () => sameQuery() && !options.signal?.aborted;
    if (!isCurrent()) return;
    const { targets, refnos, branRoots } = pickResultItems(options);
    if (refnos.length === 0) {
      status.value = 'ready';
      return;
    }

    try {
      error.value = null;
      status.value = 'loading-results-batch';
      const dbnumByRefno = collectDbnumHints(targets);
      const loadOptions = {
        flyTo: options.flyTo, isCurrent, branRoots, signal: options.signal ?? queryController?.signal,
        ...(dbnumByRefno.size > 0 ? { dbnumByRefno } : {}),
      };
      const result = await batchLoadRefnos(refnos, loadOptions);
      if (!isCurrent()) return;
      const okSet = new Set(result.ok.map((item) => normalizeRefno(item)));
      const viewer = viewerRef.value as ViewerRuntimeLike | null;
      const targetRefnos = new Set(targets.map((item) => normalizeRefno(item.refno)));
      const failed = result.fail.filter((item) => {
        const refno = normalizeRefno(item.refno);
        if (targetRefnos.has(refno) || !viewer) return true;
        const cache = getModelSource().records;
        return Boolean(cache.peek(refno)?.length)
          || !cache.leavesOfRoot(refno).some((leaf) => leaf !== refno && hasRenderableSpatialResult(viewer, leaf));
      });
      const failSet = new Set(failed.map((item) => normalizeRefno(item.refno)));
      let unresolvedFail = failed;

      if (viewer && okSet.size > 0) {
        const fakeOkTargets = targets.filter((item) => {
          const refno = normalizeRefno(item.refno);
          return okSet.has(refno) && !hasRenderableSpatialResult(viewer, refno);
        });
        if (fakeOkTargets.length > 0) {
          const proxyResult = await loadSpatialQueryAabbProxies(
            viewer,
            fakeOkTargets,
            { flyTo: false, isCurrent },
          );
          if (!isCurrent()) return;
          proxyResult.ok.forEach((refno) => okSet.add(normalizeRefno(refno)));
          const proxyOkSet = new Set(proxyResult.ok.map((refno) => normalizeRefno(refno)));
          for (const target of fakeOkTargets) {
            const refno = normalizeRefno(target.refno);
            if (!proxyOkSet.has(refno)) {
              okSet.delete(refno);
            }
          }
          unresolvedFail = [
            ...unresolvedFail,
            ...proxyResult.fail,
            ...fakeOkTargets
              .filter((target) => !proxyOkSet.has(normalizeRefno(target.refno)))
              .map((target) => ({
                refno: normalizeRefno(target.refno),
                error: `模型加载完成但未生成可见对象: ${normalizeRefno(target.refno)}`,
              })),
          ];
        }
      }

      if (failSet.size > 0) {
        if (viewer) {
          const proxyResult = await loadSpatialQueryAabbProxies(
            viewer,
            targets.filter((item) => failSet.has(normalizeRefno(item.refno))),
            { flyTo: false, isCurrent },
          );
          if (!isCurrent()) return;
          proxyResult.ok.forEach((refno) => okSet.add(normalizeRefno(refno)));
          const proxyOkSet = new Set(proxyResult.ok.map((refno) => normalizeRefno(refno)));
          unresolvedFail = [
            ...failed.filter((item) => !proxyOkSet.has(normalizeRefno(item.refno))),
            ...proxyResult.fail,
          ].filter((item, index, list) => {
            const refno = normalizeRefno(item.refno);
            return !!refno && list.findIndex((candidate) => normalizeRefno(candidate.refno) === refno) === index;
          });
        }
      }

      unresolvedFail = unresolvedFail.filter((item, index, list) => {
        const refno = normalizeRefno(item.refno);
        return !!refno
          && !okSet.has(refno)
          && list.findIndex((candidate) => normalizeRefno(candidate.refno) === refno) === index;
      });

      if (isCurrent() && viewer && options.flyTo && okSet.size > 0) {
        const flyTargets = Array.from(okSet).filter((refno) => hasRenderableSpatialResult(viewer, refno));
        const aabb = flyTargets.length ? viewer.scene.getAABB(flyTargets.slice(0, 5000)) : null;
        if (aabb) {
          viewer.cameraFlight.flyTo({ aabb, fit: true, duration: 0.8 });
        }
      }

      if (!isCurrent()) return;
      if (resultSet.value) {
        for (const item of resultSet.value.items) {
          if (okSet.has(normalizeRefno(item.refno))) {
            item.loaded = true;
            item.visible = true;
          }
        }
        commitResultSet(resultSet.value);
      }

      if (unresolvedFail.length > 0) {
        error.value = unresolvedFail.length === 1
          ? modelOperationError(unresolvedFail[0]?.error, `模型 ${unresolvedFail[0]?.refno} 加载失败`)
          : `有 ${unresolvedFail.length} 个模型加载失败`;
      }

      status.value = 'ready';
    } catch (err) {
      if (!isCurrent()) return;
      error.value = modelOperationError(err, '模型加载失败');
      status.value = 'error';
    } finally {
      if (options.signal?.aborted && sameQuery() && status.value === 'loading-results-batch') status.value = 'ready';
    }
  }

  /**
   * 确保这些 refno 的几何已装进查看器（「X 光查看 / 仅显示」的保实体集用：
   * 只给没加载的对象标可见是画不出来的）。全部已在场景里时直接返回——不碰加载链，
   * 也就不会触发 `__dtxAfterInstancesLoaded` 的重置+重查（那会把调用方的查看模式带进
   * 「清空 → 回填」的循环里）。
   */
  async function ensureRefnosLoaded(refnos: string[], signal?: AbortSignal): Promise<BatchLoadResult> {
    const wanted = withCompanions(uniqStrings(refnos), 'given', []);
    const viewer = viewerRef.value;
    if (!viewer || wanted.length === 0) return { ok: wanted, fail: [] };
    const loaded = new Set(resolveLoadedRefnos(viewer).map((item) => normalizeRefno(item)));
    const missing = wanted.filter((refno) => !loaded.has(refno));
    if (missing.length === 0) return { ok: wanted, fail: [] };
    const result = await batchLoadRefnos(missing, { flyTo: false, signal });
    const okSet = new Set(result.ok.map((item) => normalizeRefno(item)));
    const failSet = new Set(result.fail.map((item) => normalizeRefno(item.refno)));
    return {
      ok: [...okSet, ...wanted.filter((refno) => !failSet.has(refno) && loaded.has(refno))],
      fail: result.fail,
    };
  }

  /**
   * 结果区显隐 / 隔离动过的构件在**第一次**被动之前的可见性：「恢复场景」按它把「全部隐藏 / 仅显示本库」隐掉的构件放回来，
   * 不只清 X-Ray（教程 §7 写的是「恢复所有构件原始显示状态」）。连着做几步也只记最初那一份；恢复后清空。
   */
  const visibilitySnapshot = new Map<string, boolean>();

  function snapshotVisibility(viewer: ViewerLike, refnos: string[]): void {
    for (const refno of refnos) {
      if (visibilitySnapshot.has(refno)) continue;
      visibilitySnapshot.set(refno, isViewerObjectVisible(viewer, refno));
    }
  }

  function toggleResultVisible(item: SpatialQueryResultItem) {
    const viewer = viewerRef.value;
    if (!viewer) return;
    snapshotVisibility(viewer, [item.refno]);
    const nextVisible = !item.visible;
    viewer.scene.setObjectsVisible([item.refno], nextVisible);
    item.visible = nextVisible;
  }

  function setAllResultsVisible(visible: boolean) {
    const viewer = viewerRef.value;
    const items = resultSet.value?.items ?? [];
    const refnos = withCompanions(resolveBatchRefnos(), 'all');
    if (!viewer || refnos.length === 0) return;
    snapshotVisibility(viewer, refnos);
    viewer.scene.setObjectsVisible(refnos, visible);
    const changed = new Set(refnos);
    for (const item of items) {
      if (changed.has(item.refno)) item.visible = visible;
    }
    if (resultSet.value) {
      commitResultSet(resultSet.value);
    }
  }

  /**
   * 「隔离结果」：命中集合实体显示、其余 X-Ray。`keepRefnos` 额外保实体——「BRAN 中心线范围显示」把源 BRAN
   * 自己留在实体侧（它不是命中：`include_self=false`），不然参考管被半透明化看不见。
   */
  function isolateResults(keepRefnos: string[] = []) {
    const viewer = viewerRef.value;
    const items = resultSet.value?.items ?? [];
    const request = resultSet.value?.request;
    const keepIds = uniqStrings(keepRefnos);
    const source = request?.centerSource === 'bran_centerline' ? normalizeRefno(request.refno ?? '') : '';
    const sourceRoots = source && keepIds.includes(source) ? [source] : [];
    const extraKeep = keepIds.length ? [...keepIds, ...sceneCompanions(keepIds, sourceRoots)] : [];
    const keep = uniqStrings([...withCompanions(resolveBatchRefnos(), 'all'), ...extraKeep]);
    if (!viewer || keep.length === 0) return;
    snapshotVisibility(viewer, keep);
    const all = viewer.scene.objectIds.slice();
    if (all.length > 0) {
      viewer.scene.setObjectsXRayed(all, true);
    }
    viewer.scene.setObjectsXRayed(keep, false);
    viewer.scene.setObjectsVisible(keep, true);
    const changed = new Set(keep);
    for (const item of items) {
      if (changed.has(item.refno)) item.visible = true;
    }
    if (resultSet.value) {
      commitResultSet(resultSet.value);
    }
  }

  /** 「恢复场景」：清掉隔离的 X-Ray，并把结果区显隐 / 隔离动过的构件放回动之前的可见性。 */
  function restoreScene() {
    exitRoomView({ keepIsolation: true });
    const viewer = viewerRef.value;
    if (!viewer) return;
    const all = viewer.scene.objectIds.slice();
    if (all.length > 0) {
      viewer.scene.setObjectsXRayed(all, false);
    }
    if (visibilitySnapshot.size === 0) return;

    const show: string[] = [];
    const hide: string[] = [];
    for (const [refno, visible] of visibilitySnapshot) {
      (visible ? show : hide).push(refno);
    }
    if (show.length > 0) {
      viewer.scene.setObjectsVisible(show, true);
    }
    if (hide.length > 0) {
      viewer.scene.setObjectsVisible(hide, false);
    }
    for (const item of resultSet.value?.items ?? []) {
      const original = visibilitySnapshot.get(item.refno);
      if (original !== undefined) {
        item.visible = original;
      }
    }
    visibilitySnapshot.clear();
    if (resultSet.value) {
      commitResultSet(resultSet.value);
    }
  }

  /** 只改变实际发送给场景的目标，保留截断范围外本页条目的原始显隐状态。 */
  function showOnlyBatch(scope: BatchScope) {
    const viewer = viewerRef.value;
    const show = withCompanions(resolveBatchRefnos(scope));
    if (!viewer || !show.length) return;
    const showSet = new Set(show);
    const hide = withCompanions(resolveBatchRefnos(), 'all').filter(refno => !showSet.has(refno));
    snapshotVisibility(viewer, [...show, ...hide]);
    viewer.scene.setObjectsVisible(show, true);
    if (hide.length) viewer.scene.setObjectsVisible(hide, false);
    const hideSet = new Set(hide);
    for (const item of resultSet.value?.items ?? []) {
      if (showSet.has(item.refno)) item.visible = true;
      else if (hideSet.has(item.refno)) item.visible = false;
    }
    if (resultSet.value) commitResultSet(resultSet.value);
  }

  function showOnlySpecGroup(specValue: number) {
    showOnlyBatch({ specValue });
  }

  function showOnlyDbnumGroup(dbnum: number) {
    showOnlyBatch({ dbnum });
  }

  function showOnlyRefnos(refnos: string[]) {
    showOnlyBatch({ refnos });
  }

  /** 树节点的「隔离」（ADR 0068）：场景里其余全部 X-Ray，只有这些构件实体显示——管件连所属 BRAN 的直段一起留实体；单间在册房间且有 `panelRefnos` 时进入房间直段截断视图。 */
  function isolateRefnos(refnos: string[]) {
    const viewer = viewerRef.value;
    const items = resultSet.value?.items ?? [];
    const tree = resultSet.value?.tree ?? null;
    if (viewer && tree && tree.rooms.length === 1) {
      const roomNode = tree.rooms[0]!;
      const roomOpt = roomOptions.value.find((opt) => opt.refno === normalizeRefno(roomNode.refno));
      if (Array.isArray(roomOpt?.panelRefnos) && roomOpt.panelRefnos.length > 0) {
        const coveredUnits = branUnitRefnosCoveredBy(tree, refnos);
        snapshotVisibility(viewer, withCompanions(resolveBatchRefnos({ refnos })));
        void enterRoomView({
          roomRefno: roomNode.refno,
          roomNum: roomNode.room_num || roomOpt.roomNum,
          roomName: roomNode.name ?? roomOpt.name ?? null,
          panelRefnos: roomOpt.panelRefnos,
          memberRefnos: resolveBatchRefnos({ refnos }),
          tubeCarriers: coveredUnits,
          // 这里的 viewer 在测试里可能是 ViewerLike 桩；enterRoomView 只用到两者共有的 scene 接口，运行时就是 DtxCompatViewer。
          viewer: viewer as DtxCompatViewer,
          companionsOf: (members, units) => sceneCompanions([...members], [...units]),
        });
        return;
      }
    }
    exitRoomView({ keepIsolation: true });
    const keep = withCompanions(resolveBatchRefnos({ refnos }));
    if (!viewer || keep.length === 0) return;
    snapshotVisibility(viewer, keep);
    const all = viewer.scene.objectIds.slice();
    if (all.length > 0) {
      viewer.scene.setObjectsXRayed(all, true);
    }
    viewer.scene.setObjectsXRayed(keep, false);
    viewer.scene.setObjectsVisible(keep, true);
    const keepSet = new Set(keep);
    items.forEach((item) => {
      if (keepSet.has(item.refno)) item.visible = true;
    });
    if (resultSet.value) {
      commitResultSet(resultSet.value);
    }
  }

  /**
   * 场景级「仅显示」：只留这些构件可见（实体、不 X-Ray），场景其余全部隐藏——与 `isolateRefnos` 的
   * 「其余半透明」相对，也不要求有结果集（BRAN 净距的「仅显示最近目标」等入口直接给 refno）。
   * 管件连所属 BRAN 的直段一起留可见；先清 X-Ray 是为了从半透明状态切过来时可见的都是实体。
   */
  function showOnlySceneObjects(refnos: string[]) {
    const viewer = viewerRef.value;
    const items = resultSet.value?.items ?? [];
    const keep = withCompanions(resolveBatchRefnos({ refnos }));
    if (!viewer || keep.length === 0) return;
    const keepSet = new Set(keep);
    const all = viewer.scene.objectIds.slice();
    const hide = all.filter((id) => !keepSet.has(id));
    snapshotVisibility(viewer, all);
    if (all.length > 0) {
      viewer.scene.setObjectsXRayed(all, false);
    }
    viewer.scene.setObjectsVisible(keep, true);
    if (hide.length > 0) {
      viewer.scene.setObjectsVisible(hide, false);
    }
    items.forEach((item) => {
      item.visible = keepSet.has(item.refno);
    });
    if (resultSet.value) {
      commitResultSet(resultSet.value);
    }
  }

  return {
    draft,
    status,
    error,
    resultSet,
    activeResultRefno,
    selectedCenterRefno,
    canSubmit,
    hasValidPageLimit,
    spatialCapabilities,
    roomOptions,
    roomsStatus,
    groupDimension,
    setGroupDimension,
    loadRoomOptions,
    addRooms,
    removeRoom,
    clearRooms,
    addRoomsByNumber,
    applySelectedRefnoRooms,
    roomsOf,
    roomAttributes,
    setMode,
    applyCurrentSelection,
    startPickCenter,
    pickingCenter,
    cancelPickCenter,
    submitQuery,
    currentQuerySignal: () => queryController?.signal,
    requeryResults,
    resetQuery,
    clearResults,
    activateResult,
    countLoadTargets,
    loadResults,
    ensureRefnosLoaded,
    showOnlySpecGroup,
    showOnlyDbnumGroup,
    showOnlyRefnos,
    showOnlySceneObjects,
    isolateRefnos,
    expandTreeLeaves,
    treeLeafErrors,
    focusTreeTube,
    toggleTreeTubeVisible,
    toggleResultVisible,
    setAllResultsVisible,
    isolateResults,
    restoreScene,
  };
}

let sharedSpatialQueryStore: ReturnType<typeof createSpatialQueryStore> | null = null;

export function useSpatialQuery() {
  if (!sharedSpatialQueryStore) {
    sharedSpatialQueryStore = createSpatialQueryStore();
  }
  return sharedSpatialQueryStore;
}
