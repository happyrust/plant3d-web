import { ref, shallowRef } from 'vue';

import { Box3, BufferAttribute, BufferGeometry, Color, CylinderGeometry, Matrix4, SphereGeometry } from 'three';

import { parseTubeKey, tubeKey } from '@/composables/spatialTree';
import { useDisplayThemeStore, type DisplayTheme } from '@/composables/useDisplayThemeStore';
import { getModelSource, type MeshSource } from '@/model-source';
import { type InstanceEntry } from '@/utils/instances/instanceManifest';
import { parseMeshGeometryResult } from '@/utils/parseMeshGeometry';
import { toRefnoKey } from '@/utils/refnoKey';
import { DTXLayer } from '@/utils/three/dtx';
import {
  buildHiddenNounSet,
  buildHiddenRefnoSet,
  loadModelDisplayConfig,
  normalizeNounKey,
  normalizeRefnoKey,
  resolveInvalidTubiMaterial,
  resolveMaterialWithTheme,
  type ModelDisplayConfig,
} from '@/utils/three/dtx/materialConfig';

type LoaderOptions = {
  lodAssetKey?: string // "L1"
  debug?: boolean
  forceReloadRefnos?: string[]
  /** 隐藏 refno 现有对象并用本次结果替换，避免强制重载后新旧模型叠加。 */
  replaceExistingObjects?: boolean
  /** 即使 geoHash 未变化也重新拉取网格，用于显式模型重建。 */
  forceRefreshGeometries?: boolean
  /**
   * 数据源：只剩 `'gen-model-v1'`（gen-model `/api/v1`，按祖先查 records，ADR 0069）；
   * legacy 的 `'parquet'` / `'backend'` 两档 2026-09-20 退役。调用方自带 `instanceEntriesByRefno`
   * （版本对比的 A/B 几何由模型来源端口取好后钉入）时不经数据源。
   */
  dataSource?: 'gen-model-v1'
  includeOwnedTubings?: boolean
  /** 透传给模型来源的 `instanceEntriesByRefnos`（`InstanceEntryQueryOptions.expectedRootRefno`）。 */
  expectedRootRefno?: string
  /** 使用独立运行时索引，避免版本对比对象污染当前模型的 refno 映射。 */
  isolated?: boolean
  /** 隔离对象的 ID 前缀，用于区分版本侧。 */
  objectIdPrefix?: string
  /** 本批不把 CPU 侧对象上传到 GPU。一次显示的中间批用它，避免每批都按整个场景重编。 */
  recompile?: boolean
  /** 调用方已取好的实例表（版本对比的 A/B 几何，`ModelVersionGeometry.entries`），供多图层复用。 */
  instanceEntriesByRefno?: Map<string, InstanceEntry[]>
  /**
   * 叫停（加载中可以停，方案 2026-11-10 第三轮）：abort 之后不再发新的网格请求，已经发出去的让它回来；
   * 对象还没开始往图层里加就收手——什么都不加、什么都不记，结果里 `cancelled: true`。对象已经在加的这一批加完为止。
   */
  signal?: AbortSignal
  /** 这一批取网格的进度，只给状态条用（见 {@link MeshProgressListener}）。这一批没有要装的构件时不报 */
  onMeshProgress?: MeshProgressListener
}

/**
 * 取网格的进度：真要去取的网格数定下来时先报一次 `(0, total)`（都已经在缓存里就是 `(0, 0)`），之后每个网格有了结果报一次
 * `(done, total)`——取不到的也算。被叫停时不保证报到 `total`（还没轮到的可能不再取，也就不再报）。回调自己抛错不影响取网格。
 */
export type MeshProgressListener = (done: number, total: number) => void

/** 取一个网格的结局。`cancelled` = 调用方叫停了、这一个没有去取：不是取不到，什么都不记。 */
type GeometryOutcome = { status: 'ok' | 'not_found' | 'error' | 'cancelled'; notFoundNew: boolean };

const CANCELLED_GEOMETRY: GeometryOutcome = { status: 'cancelled', notFoundNew: false };

export type DtxMissingBreakdown = {
  noGeoRowsRefnos: string[]
  mesh404Refnos: string[]
  mesh404GeoHashes: string[]
}

export type DtxAabbProxyEntry = {
  refno: string
  noun?: string | null
  specValue?: number | null
  aabb: { min: number[]; max: number[] } | null
}

/**
 * 一次装载的几何来源身份（2026-09-14 云线范围体方案 §15 ③ / P0）：只记不用，供批注创建时填
 * `regionV1.source.modelSnapshotId`。拿不到身份就 `null`——gen-model-v1 records 回包带 `snapshot_epoch` /
 * `session_vector`，但 `src/model-source` 适配层尚未透传，先留空（legacy parquet 的 `${dbno}:parquet:${generated_at}` 已随其退役）。
 */
export type DtxLoadSourceStamp = {
  dataSource: 'gen-model-v1' | 'aabb-proxy'
  /** 目前一律 `null`（见上） */
  modelSnapshotId: string | null
  generatedAt: string | null
  loadedAt: number
}

type DbnoRuntimeCache = {
  loadedRefnos: Set<string>
  loadedGeoHash: Set<string>
  geometryByGeoHash: Map<string, BufferGeometry>
  /** 记录曾经 404 的 geoHash；用于触发按 refno 的自动生成，并在后续 forceReload 时重新拉取 GLB */
  notFoundGeoHash: Set<string>
  failedGeoHash: Set<string>
  loadingGeoHash: Map<string, Promise<unknown>>
  objectCounter: number
  refnoToObjectIds: Map<string, string[]>
  objectIdToRefno: Map<string, string>
  objectIdToSpecValue: Map<string, number | null>
  /** 每个对象槽对应的几何 hash + 实例矩阵指纹（不含自增 objectCounter），供取最新比对构件是否真发生了位移或几何重算 */
  objectIdToInstanceSig: Map<string, string>
  /** 每个对象槽的 4×4 实例矩阵（DTX 毫米局部系 16 元数组），供取最新后点对点测量按刚体/仿射变换一键重测 */
  objectIdToMatrix: Map<string, number[]>
  refnoTransform: Map<string, number[]>
  refnoToNoun: Map<string, string>
  refnoToOwnerNoun: Map<string, string>
  refnoToOwnerRefno: Map<string, string>
  refnoToSpecValue: Map<string, number | null>
  /** 画成告警色的无效直管对象（gen-model `is_invalid_tubi`）；重刷材质时保住告警色 */
  invalidTubiObjectIds: Set<string>
  /** 直管对象（noun `TUBI` / gen-model `is_tubi`）：测量拾取层按它把对象当 E3D TUBING 拾成轴线 */
  tubiObjectIds: Set<string>
  /**
   * 直段身份键 `tubeKey(BRAN, {from, to, ordinal})` → 直管对象 id（方案 B T4「逐段眼睛」）：`model/records` 的管身记录带 `tube`
   * （服务端 T2 起）才登得进来；房间层级树的直段行拿同一个键找到场景里那一段。老服务端下是空表。
   */
  tubeObjectIdByKey: Map<string, string>
  /** 上表的反向：替换 / 回滚时按对象把键一起收掉 */
  objectIdToTubeKey: Map<string, string>
  /** refno → 最近一次把它装进场景的那批加载的来源身份（只记不用，见 `DtxLoadSourceStamp`） */
  refnoLoadSource: Map<string, DtxLoadSourceStamp>
}

const cachesByDbno = new Map<number, DbnoRuntimeCache>();

/**
 * 逐段眼睛的对象级显隐覆盖（方案 B T4，plan `2026-09-21-room-tree-tube-segments-plan.md` §3.2 F5）：被单独藏起来的直段身份键。
 * **不进 refno 状态表**（`DtxCompatScene.objects`）——它只是对象一级的一层覆盖：refno 级动作（`setObjectsVisible(BRAN)`、
 * 显隐回放）一来整条 BRAN 照 refno 状态走，这一层随之清掉（`clearDtxTubeSegmentOverrides`）。整份换新以便 `computed` / 模板跟着变。
 */
const hiddenTubeKeys = shallowRef<ReadonlySet<string>>(new Set());

/** 当前被单独藏起来的直段身份键（只读；改用 `markDtxTubeSegmentsHidden` / `clearDtxTubeSegmentOverrides`）。 */
export const dtxHiddenTubeKeys = hiddenTubeKeys;

/** 这一段直管是否被逐段眼睛单独藏起来了（响应式：在 `computed` / 模板里读会跟着变）。 */
export function isDtxTubeSegmentHidden(key: string): boolean {
  return hiddenTubeKeys.value.has(key);
}

/** 记下 / 取消一批直段的单独隐藏。只改这层覆盖，不碰场景——场景那一笔由 `DtxCompatScene.setTubeSegmentsVisible` 一起做。 */
export function markDtxTubeSegmentsHidden(keys: string[], hidden: boolean): void {
  if (keys.length === 0) return;
  const next = new Set(hiddenTubeKeys.value);
  let changed = false;
  for (const key of keys) {
    if (!key) continue;
    if (hidden ? !next.has(key) : next.has(key)) {
      if (hidden) next.add(key); else next.delete(key);
      changed = true;
    }
  }
  if (changed) hiddenTubeKeys.value = next;
}

/**
 * refno 级显隐作用到这些 BRAN 之后调用：它们名下直段的单独隐藏全部作废（整条 BRAN 已按 refno 状态统一显 / 隐）。
 * 键形如 `<BRAN refno>#<from>-<to>#<ordinal>`，按 `<refno>#` 前缀收。
 */
export function clearDtxTubeSegmentOverrides(refnos: string[]): void {
  if (refnos.length === 0 || hiddenTubeKeys.value.size === 0) return;
  const prefixes = refnos
    .map((refno) => normalizeRefnoKey(String(refno ?? '')))
    .filter((refno) => !!refno)
    .map((refno) => `${refno}#`);
  if (prefixes.length === 0) return;
  const next = new Set<string>();
  let changed = false;
  for (const key of hiddenTubeKeys.value) {
    if (prefixes.some((prefix) => key.startsWith(prefix))) changed = true;
    else next.add(key);
  }
  if (changed) hiddenTubeKeys.value = next;
}

/** 直段身份键 → 场景对象 id（跨库；没装进来的键跳过）。 */
export function resolveDtxTubeObjectIdsByKeys(keys: string[]): string[] {
  const out: string[] = [];
  for (const key of keys) {
    if (!key) continue;
    for (const cache of cachesByDbno.values()) {
      const objectId = cache.tubeObjectIdByKey?.get(key);
      if (objectId) {
        out.push(objectId);
        break;
      }
    }
  }
  return out;
}

/** 这一段直管的对象是否已在场景里（所属 BRAN 装过且服务端给了 `tube`）。读 `dtxLoaderRevision` 可让 `computed` 跟着装载刷新。 */
export function isDtxTubeSegmentLoadedAcrossAllDbnos(key: string): boolean {
  if (!key) return false;
  for (const cache of cachesByDbno.values()) {
    if (cache.tubeObjectIdByKey?.has(key)) return true;
  }
  return false;
}

/** 场景对象 → 它的直段身份键（跨库）；不是直管、或服务端没给 `tube` 回 null。按直段拾取用。 */
export function resolveDtxTubeKeyByObjectId(objectId: string): string | null {
  if (!objectId) return null;
  for (const cache of cachesByDbno.values()) {
    const key = cache.objectIdToTubeKey?.get(objectId);
    if (key) return key;
  }
  return null;
}

/** 连排检查也要看到没有直段键的旧数据，避免把它两侧的管误作邻管。 */
export function* sceneTubeObjects() {
  for (const cache of cachesByDbno.values()) {
    for (const objectId of cache.tubiObjectIds) {
      const carrier = cache.objectIdToRefno.get(objectId) ?? '';
      const owner = cache.refnoToOwnerRefno.get(carrier) || carrier;
      yield {
        objectId, carrier, owner, key: cache.objectIdToTubeKey.get(objectId),
        noun: cache.refnoToOwnerNoun.get(carrier) || cache.refnoToNoun.get(owner),
        invalid: cache.invalidTubiObjectIds.has(objectId),
      };
    }
  }
}

/** 场景里全部带直段身份的直管对象（跨库）。按直段框选用。 */
export function listDtxTubeObjects(): { key: string; objectId: string }[] {
  const out: { key: string; objectId: string }[] = [];
  for (const cache of cachesByDbno.values()) {
    for (const [key, objectId] of cache.tubeObjectIdByKey ?? []) out.push({ key, objectId });
  }
  return out;
}

/**
 * 网页验收 `compare_key` 里的参考号，与 gen-model `canonical_refno` 相同：有斜杠就留下，否则下划线改成斜杠。
 * 整条 `tube:` / `path:` 键不再过 `refnoKey`。
 */
export function slashRefnoForCompare(value: string): string {
  const trimmed = String(value ?? '').trim().replace(/^=/, '');
  if (!trimmed) return '';
  if (trimmed.includes('/')) return trimmed;
  return trimmed.replace(/_/g, '/');
}

/**
 * 隐式管段的逐件键：`tube:<属主参考号>#<FTUBE n>`。
 * `ftubeOrdinal` 是 E3D 默认名 `FTUBE n` 的 n，从 1 起；不是 `uniforms.tube.ordinal`（那是同 `(from, to)` 内的 `route_ordinal`，从 0 起）。
 */
export function webTubeCompareKey(ownerRefno: string, ftubeOrdinal: number): string {
  if (!Number.isInteger(ftubeOrdinal) || ftubeOrdinal < 1) {
    throw new RangeError(`FTUBE 序号从 1 起，得到 ${String(ftubeOrdinal)}`);
  }
  const owner = slashRefnoForCompare(ownerRefno);
  if (!owner) throw new RangeError('隐式管段缺少属主参考号');
  return `tube:${owner}#${ftubeOrdinal}`;
}

/**
 * 给同一属主下的隐式管段排 `FTUBE n`。
 *
 * 次序与 `rvm_baseline` 读 `tubi_relate` 的次序一致：leave 在「属主自己，然后成员表」里的位置，其次 `route_ordinal`。
 * 属主自己排在最前（头管段的 leave 是 BRAN / HANG）。`routeOrdinal` 是同 `(from, to)` 内从 0 起的槽位，不是返回值。
 * 返回值与入参逐项对齐，从 1 起。成员表没覆盖到的 leave 排在最后，再按槽位和原来的先后稳定排序。
 */
export function assignFtubeOrdinals(
  ownerRefno: string,
  memberRefnos: readonly string[],
  tubes: readonly { from: string; routeOrdinal: number }[],
): number[] {
  const rank = new Map<string, number>();
  const owner = toRefnoKey(ownerRefno);
  if (owner) rank.set(owner, 0);
  let next = 1;
  for (const member of memberRefnos) {
    const key = toRefnoKey(member);
    if (!key || rank.has(key)) continue;
    rank.set(key, next);
    next += 1;
  }
  const decorated = tubes.map((tube, index) => ({
    index,
    leave: rank.get(toRefnoKey(tube.from)) ?? Number.MAX_SAFE_INTEGER,
    slot: Number.isInteger(tube.routeOrdinal) ? tube.routeOrdinal : 0,
  }));
  decorated.sort((a, b) => a.leave - b.leave || a.slot - b.slot || a.index - b.index);
  const ordinals = new Array<number>(tubes.length);
  decorated.forEach((item, at) => {
    ordinals[item.index] = at + 1;
  });
  return ordinals;
}

export type ImplicitTubeIdentity = {
  /** 属主 BRAN / HANG，归一成 `a_b` */
  ownerRefno: string;
  from: string;
  to: string;
  /** 同 `(from, to)` 内的 `route_ordinal`，从 0 起 */
  routeOrdinal: number;
};

/** 这个场景对象若是带直段身份的隐式管段，返回四元组；否则 null。不改场景。 */
export function describeDtxImplicitTube(dbno: number, objectId: string): ImplicitTubeIdentity | null {
  const key = cachesByDbno.get(dbno)?.objectIdToTubeKey?.get(objectId);
  if (!key) return null;
  const parsed = parseTubeKey(key);
  if (!parsed) return null;
  return {
    ownerRefno: parsed.unitRefno,
    from: parsed.from,
    to: parsed.to,
    routeOrdinal: parsed.ordinal,
  };
}

type SceneBounds = {
  isEmpty(): boolean;
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
};

type SceneBoundsLayer = {
  getObjectBoundingBox?: (objectId: string) => SceneBounds | null;
  isObjectVisible?: (objectId: string) => boolean;
};

function unionCompareBox(left: number[], right: number[]): number[] {
  const out = left.slice();
  for (let axis = 0; axis < 3; axis += 1) {
    out[axis] = Math.min(out[axis]!, right[axis]!);
    out[axis + 3] = Math.max(out[axis + 3]!, right[axis + 3]!);
  }
  return out;
}

function membersOfOwner(
  membersByOwner: Readonly<Record<string, readonly string[]>>,
  owner: string,
): readonly string[] {
  return membersByOwner[owner]
    ?? membersByOwner[toRefnoKey(owner)]
    ?? membersByOwner[slashRefnoForCompare(owner)]
    ?? [];
}

/**
 * 调试 / 验收读取：同一库里隐式管段的逐件世界包围盒，键是 `tube:<属主>#<FTUBE n>`。
 * 只读场景，不改对象归属、显隐或绘制。看不见的段不收。`sceneToMm` 与 `readScene` 一样，把场景单位乘成毫米。
 * `membersByOwner` 是属主 → 成员表（属主自己不要写进去）。没给成员表时，leave 不是属主的段只按槽位和装入先后排。
 */
export function collectImplicitTubeCompareBoxes(
  layer: SceneBoundsLayer,
  dbno: number,
  membersByOwner: Readonly<Record<string, readonly string[]>> = {},
  sceneToMm = 1000,
): Record<string, number[]> {
  const cache = cachesByDbno.get(dbno);
  if (!cache || !layer?.getObjectBoundingBox) return {};
  const byOwner = new Map<string, { objectId: string; from: string; routeOrdinal: number }[]>();
  for (const [objectId, key] of cache.objectIdToTubeKey ?? []) {
    const parsed = parseTubeKey(key);
    if (!parsed) continue;
    const list = byOwner.get(parsed.unitRefno) ?? [];
    list.push({ objectId, from: parsed.from, routeOrdinal: parsed.ordinal });
    byOwner.set(parsed.unitRefno, list);
  }
  const out: Record<string, number[]> = {};
  for (const [owner, tubes] of byOwner) {
    const ordinals = assignFtubeOrdinals(owner, membersOfOwner(membersByOwner, owner), tubes);
    tubes.forEach((tube, index) => {
      if (layer.isObjectVisible && !layer.isObjectVisible(tube.objectId)) return;
      const bounds = layer.getObjectBoundingBox?.(tube.objectId) ?? null;
      if (!bounds || bounds.isEmpty()) return;
      const box = [bounds.min.x, bounds.min.y, bounds.min.z, bounds.max.x, bounds.max.y, bounds.max.z]
        .map((value) => value * sceneToMm);
      const compareKey = webTubeCompareKey(owner, ordinals[index]!);
      const existing = out[compareKey];
      out[compareKey] = existing ? unionCompareBox(existing, box) : box;
    });
  }
  return out;
}

/**
 * 给定一批直管载体（`BRAN` / `HANG`）refno，返回已装入场景的全部直管（`TUBI`）对象及其所属载体与直段身份键。
 * 供房间视图直段截断（`useRoomClip`）按分支扫描候选直管。
 */
export function resolveDtxTubiObjectsForCarriers(
  carrierRefnos: Iterable<string>,
): { objectId: string; carrierRefno: string; tubeKey: string | null }[] {
  const out: { objectId: string; carrierRefno: string; tubeKey: string | null }[] = [];
  const seenObjects = new Set<string>();
  for (const rawRefno of carrierRefnos) {
    const candidates = refnoKeyCandidates(rawRefno);
    const normalizedCarrier = normalizeRefnoKey(rawRefno);
    for (const cache of cachesByDbno.values()) {
      for (const candidate of candidates) {
        const objectIds = cache.refnoToObjectIds.get(candidate);
        if (!objectIds || objectIds.length === 0) continue;
        for (const objectId of objectIds) {
          if (seenObjects.has(objectId)) continue;
          if (!cache.tubiObjectIds.has(objectId)) continue;
          seenObjects.add(objectId);
          out.push({
            objectId,
            carrierRefno: normalizedCarrier || candidate,
            tubeKey: cache.objectIdToTubeKey?.get(objectId) ?? null,
          });
        }
      }
    }
  }
  return out;
}

/**
 * 给定一批构件 / 面板 `refno`，返回每个 `refno`（归一化 `a_b`）在场景中对应的全部 `DTXLayer` `objectId`。
 */
export function resolveDtxObjectIdsByRefnos(refnos: Iterable<string>): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const rawRefno of refnos) {
    const normalized = normalizeRefnoKey(rawRefno);
    if (!normalized) continue;
    const candidates = refnoKeyCandidates(rawRefno);
    const matched = new Set<string>();
    for (const cache of cachesByDbno.values()) {
      for (const candidate of candidates) {
        const objectIds = cache.refnoToObjectIds.get(candidate);
        if (!objectIds) continue;
        for (const id of objectIds) matched.add(id);
      }
    }
    if (matched.size > 0) {
      result.set(normalized, Array.from(matched));
    }
  }
  return result;
}
const AABB_PROXY_GEO_HASH = '__spatial_query_aabb_proxy_box';

/**
 * 单块网格文件的取回超时。
 *
 * 裸 `fetch` 没有超时：连接挂住时 Promise 永不 settle，而它被挂在
 * `cache.loadingGeoHash` 上，同一 geoHash 的后续调用全部 `await pending` 一起卡死，
 * 表现为「视口一直在转、一帧都不出」且没有任何错误可查。本机冷读一块网格通常几十毫秒，
 * 8 s 足够覆盖慢盘与首次解析。
 */
const MESH_FETCH_TIMEOUT_MS = 8_000;

/**
 * 原网格的打包取（方案 2026-11-10 A4；gen-model 规范 §4.11.4）：数据源给了 `meshes.batch` 且此刻可用时回它，否则回 `null`
 * ——旧后端没有那条路由，照旧按 `meshUrl` 逐个取。
 */
function availableMeshBatch(): NonNullable<MeshSource['batch']> | null {
  try {
    const batch = getModelSource().meshes?.batch;
    return batch && batch.available() ? batch : null;
  } catch {
    return null;
  }
}

/** 打包模式下被源退回来逐个取的键，同时在飞的上限：与不打包时的并发数相同，单个网格的时限从真正发出请求起算。 */
const SINGLE_MESH_FALLBACK_CONCURRENCY = 8;
let singleMeshFallbackInFlight = 0;
const singleMeshFallbackWaiters: (() => void)[] = [];

async function acquireSingleMeshFallbackSlot(): Promise<() => void> {
  if (singleMeshFallbackInFlight >= SINGLE_MESH_FALLBACK_CONCURRENCY) {
    await new Promise<void>((resolve) => { singleMeshFallbackWaiters.push(resolve); });
  } else {
    singleMeshFallbackInFlight += 1;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    // 有人在等就把这一格直接交给他，占用数不变
    const next = singleMeshFallbackWaiters.shift();
    if (next) next();
    else singleMeshFallbackInFlight -= 1;
  };
}

/**
 * 每个图层里「取回超时、先放了兜底盒子」的 geoHash。几何缓存按 dbno 共用、图层各装各的：
 * 重拉成功后，挂着盒子的图层要各自换掉——`addGeometry` 见键已存在会直接返回旧句柄，盒子换不掉。
 */
const timeoutBoxesByLayer = new WeakMap<DTXLayer, Set<string>>();

function hasTimeoutBox(dtxLayer: DTXLayer, geoHash: string): boolean {
  return timeoutBoxesByLayer.get(dtxLayer)?.has(geoHash) === true;
}

/** 超时：图层里还没有这个键才放兜底盒子（`addObject` 要求几何已登记），记下来等重拉成功后替换 */
function installTimeoutBox(dtxLayer: DTXLayer, geoHash: string): void {
  if (dtxLayer.hasGeometry(geoHash)) return;
  dtxLayer.addGeometry(geoHash, getUnitBoxGeometry());
  let boxes = timeoutBoxesByLayer.get(dtxLayer);
  if (!boxes) {
    boxes = new Set();
    timeoutBoxesByLayer.set(dtxLayer, boxes);
  }
  boxes.add(geoHash);
}

// ========== 显示用粗网格（L1）补拉 ==========

/** 原网格少于这么多三角形不拉粗网格（与 gen-model 的 LOD1_MIN_SOURCE_TRIANGLES 同值：服务端也不产） */
export const DTX_LOD1_MIN_SOURCE_TRIANGLES = 256;
const LOD1_FETCH_CONCURRENCY = 6;
/** 装载停下来这么久才补拉：装载是一批批来的，每批都补会让图层反复 recompile */
const LOD1_BACKFILL_IDLE_MS = 300;

/** 粗网格按内容键跨图层共用；null = 服务端没有（404 / 解析失败 / 不比原网格小），负缓存到下次 invalidate */
const lod1GeometryByGeoHash = new Map<string, BufferGeometry | null>();
const lod1Loading = new Map<string, Promise<Lod1FetchOutcome>>();
const lod1Backfill = new WeakMap<DTXLayer, { timer: ReturnType<typeof setTimeout> | null; running: boolean; again: boolean }>();
let lod1Config: { enabled: boolean; onApplied?: (layer: DTXLayer, stats: DtxLod1BackfillStats) => void } = { enabled: false };

/** 原网格的体积（取回时记下），粗网格回来时据此判断是不是真的更小；内容键，跨库 / 跨图层共用 */
const originalMeshSizeByGeoHash = new Map<string, { bytes: number; indexCount: number }>();

/**
 * 不认 `?lod=1` 的服务端照样 200 回原网格：一块都没装上、却已有这么多块与原网格逐字节等大时，
 * 本会话不再补拉（直到 `invalidateDtxLoaderCaches`），免得把场景里每块大网格再下载一遍。
 */
const LOD1_SAME_AS_ORIGINAL_LIMIT = 4;
const LOD1_NOT_FOUND_LIMIT = 6;
let lod1ServedAsOriginal = false;
let lod1UnsupportedBy404 = false;

type Lod1FetchOutcome = { geometry: BufferGeometry | null; sameAsOriginal: boolean; notFound: boolean };

export type DtxLod1BackfillStats = {
  candidates: number;
  installed: number;
  missing: number;
  fetchMs: number;
  recompileMs: number;
};

/** 开关粗网格补拉（默认关）；`onApplied` 在某个图层补完并 recompile 后调用，调用方据此重绘 */
export function configureDtxLod1Backfill(config: {
  enabled: boolean;
  onApplied?: (layer: DTXLayer, stats: DtxLod1BackfillStats) => void;
}): void {
  lod1Config = { ...config };
}

function fetchLod1Geometry(geoHash: string, url: string): Promise<Lod1FetchOutcome> {
  if (lod1GeometryByGeoHash.has(geoHash)) {
    return Promise.resolve({ geometry: lod1GeometryByGeoHash.get(geoHash)!, sameAsOriginal: false, notFound: false });
  }
  const pending = lod1Loading.get(geoHash);
  if (pending) return pending;
  const task = (async (): Promise<Lod1FetchOutcome> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), MESH_FETCH_TIMEOUT_MS);
    const original = originalMeshSizeByGeoHash.get(geoHash);
    const absent = (sameAsOriginal = false, notFound = false): Lod1FetchOutcome => {
      lod1GeometryByGeoHash.set(geoHash, null);
      return { geometry: null, sameAsOriginal, notFound };
    };
    try {
      const resp = await fetch(url, { signal: controller.signal });
      // 404 = 这个键没有粗网格（太小或省不够）；其他错误同样回落原网格，不重试
      if (!resp.ok) return absent(false, resp.status === 404);
      const declaredBytes = Number(resp.headers?.get?.('content-length') ?? Number.NaN);
      if (original && Number.isFinite(declaredBytes) && declaredBytes >= original.bytes) {
        // 响应头已经说明不比原网格小：正文不下载
        controller.abort();
        return absent(declaredBytes === original.bytes);
      }
      const buffer = await resp.arrayBuffer();
      const parsed = parseMeshGeometryResult(buffer, url);
      if (!parsed.ok) return absent();
      if (original && parsed.data.indices.length >= original.indexCount) {
        return absent(buffer.byteLength === original.bytes);
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(parsed.data.positions, 3));
      if (parsed.data.normals && parsed.data.normals.length > 0) {
        g.setAttribute('normal', new BufferAttribute(parsed.data.normals, 3));
      }
      g.setIndex(new BufferAttribute(parsed.data.indices, 1));
      lod1GeometryByGeoHash.set(geoHash, g);
      return { geometry: g, sameAsOriginal: false, notFound: false };
    } catch {
      // 超时 / 网络错误：不记负缓存，下次补拉再试
      return { geometry: null, sameAsOriginal: false, notFound: false };
    } finally {
      clearTimeout(timer);
      lod1Loading.delete(geoHash);
    }
  })();
  lod1Loading.set(geoHash, task);
  return task;
}

/**
 * 给图层里够大的原网格补拉粗网格，全部到齐后 recompile 一次。没有粗网格接口的源、或开关关着时什么都不做。
 * 返回 null 表示没跑（关着 / 没候选）。
 */
export async function backfillDtxLod1Geometries(dtxLayer: DTXLayer): Promise<DtxLod1BackfillStats | null> {
  const urlOf = getModelSource().meshes.lod1MeshUrl;
  if (!lod1Config.enabled || !urlOf || lod1ServedAsOriginal || lod1UnsupportedBy404) return null;
  const candidates = dtxLayer.listLod1Candidates(DTX_LOD1_MIN_SOURCE_TRIANGLES)
    .filter((h) => lod1GeometryByGeoHash.get(h) !== null);
  if (candidates.length === 0) return null;

  const t0 = performance.now();
  const queue = candidates.slice();
  const fetched = new Map<string, BufferGeometry>();
  let missing = 0;
  let sameAsOriginal = 0;
  let notFound404 = 0;
  await Promise.all(Array.from({ length: Math.min(LOD1_FETCH_CONCURRENCY, queue.length) }, async () => {
    while (queue.length > 0 && !lod1ServedAsOriginal && !lod1UnsupportedBy404) {
      const geoHash = queue.pop()!;
      let url: string;
      try {
        url = urlOf(geoHash);
      } catch {
        lod1GeometryByGeoHash.set(geoHash, null);
        missing++;
        continue;
      }
      const outcome = await fetchLod1Geometry(geoHash, url);
      if (outcome.geometry) {
        fetched.set(geoHash, outcome.geometry);
        continue;
      }
      missing++;
      if (outcome.sameAsOriginal) sameAsOriginal++;
      if (outcome.notFound) notFound404++;
      if (!lod1ServedAsOriginal && fetched.size === 0 && sameAsOriginal >= LOD1_SAME_AS_ORIGINAL_LIMIT) {
        lod1ServedAsOriginal = true;
        console.info(`[dtx][lod1] 服务端对 ?lod=1 回的是原网格（${sameAsOriginal} 块逐字节等大），本会话不再补拉粗网格`);
      }
      if (!lod1UnsupportedBy404 && fetched.size === 0 && notFound404 >= LOD1_NOT_FOUND_LIMIT) {
        lod1UnsupportedBy404 = true;
        console.info(`[dtx][lod1] 服务端对 ?lod=1 连续返回 404（${notFound404} 块均缺失），本会话不再补拉粗网格`);
      }
    }
  }));
  const fetchMs = performance.now() - t0;

  let installed = 0;
  for (const [geoHash, g] of fetched) {
    // 拉的这段时间里原网格可能被替换 / 图层被清：addLod1Geometry 自己会拒
    if (dtxLayer.addLod1Geometry(geoHash, g)) installed++;
  }
  let recompileMs = 0;
  if (installed > 0) {
    const t1 = performance.now();
    dtxLayer.recompile();
    recompileMs = performance.now() - t1;
  }
  const stats = { candidates: candidates.length, installed, missing, fetchMs, recompileMs };
  if (installed > 0) lod1Config.onApplied?.(dtxLayer, stats);
  return stats;
}

let lod1HoldCount = 0;
const lod1DeferredLayers = new Set<DTXLayer>();

/**
 * 一段连续装载（如整库显示）期间暂停补拉，返回的函数解除。补拉的请求与 recompile 会和装载抢网络与主线程，
 * 批与批之间的空闲又常常超过 {@link LOD1_BACKFILL_IDLE_MS}；整段装完再补一次更省。可嵌套，最后一个解除时补拉。
 */
export function holdDtxLod1Backfill(): () => void {
  lod1HoldCount++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    lod1HoldCount--;
    if (lod1HoldCount > 0) return;
    const layers = Array.from(lod1DeferredLayers);
    lod1DeferredLayers.clear();
    for (const layer of layers) scheduleLod1Backfill(layer);
  };
}

/** 装载停下 {@link LOD1_BACKFILL_IDLE_MS} 后补拉；补拉进行中又来了新装载，补完再跑一轮 */
function scheduleLod1Backfill(dtxLayer: DTXLayer): void {
  if (!lod1Config.enabled || lod1ServedAsOriginal || lod1UnsupportedBy404 || !getModelSource().meshes.lod1MeshUrl) return;
  if (lod1HoldCount > 0) {
    lod1DeferredLayers.add(dtxLayer);
    return;
  }
  let state = lod1Backfill.get(dtxLayer);
  if (!state) {
    state = { timer: null, running: false, again: false };
    lod1Backfill.set(dtxLayer, state);
  }
  const s = state;
  if (s.running) {
    s.again = true;
    return;
  }
  if (s.timer) clearTimeout(s.timer);
  s.timer = setTimeout(() => {
    s.timer = null;
    if (lod1HoldCount > 0) {
      lod1DeferredLayers.add(dtxLayer);
      return;
    }
    s.running = true;
    backfillDtxLod1Geometries(dtxLayer)
      .catch((error) => console.warn('[dtx][lod1] 粗网格补拉失败，继续用原网格', error))
      .finally(() => {
        s.running = false;
        if (s.again) {
          s.again = false;
          scheduleLod1Backfill(dtxLayer);
        }
      });
  }, LOD1_BACKFILL_IDLE_MS);
}

/** 装入取到的几何；强制刷新、或图层里挂着超时盒子时替换 */
function installGeometry(dtxLayer: DTXLayer, geoHash: string, geometry: BufferGeometry, replace = false): void {
  const boxes = timeoutBoxesByLayer.get(dtxLayer);
  if (replace || boxes?.has(geoHash)) {
    boxes?.delete(geoHash);
    dtxLayer.replaceGeometry(geoHash, geometry);
    return;
  }
  dtxLayer.addGeometry(geoHash, geometry);
}

/**
 * 运行时索引的修订号：每完成一批实例加载 / 替换（含版本切换重载）就 +1。
 * 只增不减，供批注关联解析（ADR-0050）等消费方 `watch` 后重算，
 * 省得它们各自去猜「模型什么时候装完了」。
 */
export const dtxLoaderRevision = ref(0);

function bumpDtxLoaderRevision(): void {
  dtxLoaderRevision.value += 1;
}

/** refno 的两种写法（`=24381/145018` 与 `24381_145018`）都试一遍，命中任一即算。 */
function refnoKeyCandidates(refno: string): string[] {
  const raw = String(refno ?? '').trim();
  if (!raw) return [];
  const out = new Set<string>([raw]);
  const noEq = raw.replace(/^=/, '');
  out.add(noEq);
  // 全量替换候选：与下游键同一口径（toRefnoKey 换所有 `/`）；多写法都试一遍只扩大命中范围。
  out.add(toRefnoKey(raw));
  out.add(toRefnoKey(noEq));
  out.add(normalizeRefnoKey(raw));
  return [...out].filter(Boolean);
}

function formatMatrixNumber(value: number): string {
  const rounded = Math.abs(value) < 1e-7 ? 0 : Math.round(value * 1e4) / 1e4;
  return String(rounded);
}

function formatDtxInstanceSignature(geoHash: string, matrixElements: ArrayLike<number>): string {
  const nums: string[] = [];
  for (let i = 0; i < 16; i += 1) {
    nums.push(formatMatrixNumber(Number(matrixElements[i] ?? 0)));
  }
  return `${geoHash}:${nums.join(',')}`;
}

/** 跨库：该 refno（或其名下成员，针对 EQUI / BRAN 等单元键）的几何是否已装进场景。 */
export function isDtxRefnoLoadedAcrossAllDbnos(refno: string): boolean {
  const keys = refnoKeyCandidates(refno);
  if (keys.length === 0) return false;
  for (const cache of cachesByDbno.values()) {
    for (const key of keys) {
      if (cache.loadedRefnos.has(key)) return true;
    }
    for (const key of keys) {
      for (const [leaf, ids] of cache.refnoToObjectIds) {
        if (ids.length > 0 && isUnderUnit(cache, leaf, key)) return true;
      }
    }
  }
  return false;
}

/**
 * 跨库：提取构件（含单元名下已装子件）的实时几何 + 实例变换指纹；场景中无其对象时回 `null`。
 * 指纹不带自增 `objectId`，因此同一构件在「取最新」整库重载后若位置与几何均未变化，前后指纹严格相等。
 */
export function getDtxRefnoInstanceSignatureAcrossAllDbnos(refno: string): string | null {
  const keys = refnoKeyCandidates(refno);
  if (keys.length === 0) return null;
  const parts: string[] = [];
  for (const cache of cachesByDbno.values()) {
    const matchedLeaves = new Set<string>();
    for (const key of keys) {
      for (const [leaf, ids] of cache.refnoToObjectIds) {
        if (ids.length === 0 || matchedLeaves.has(leaf)) continue;
        if (leaf === key || isUnderUnit(cache, leaf, key)) {
          matchedLeaves.add(leaf);
          for (const objectId of ids) {
            const sig = cache.objectIdToInstanceSig?.get(objectId) ?? objectId;
            parts.push(`${leaf}@${sig}`);
          }
        }
      }
    }
  }
  if (parts.length === 0) return null;
  parts.sort();
  return parts.join('|');
}

/**
 * 跨库：取构件自身（或其名下按键名升序首个已装子件）的 4×4 实例矩阵（DTX 毫米系 16 元数组）；不在场景中时回 `null`。
 */
export function getDtxRefnoPrimaryMatrixAcrossAllDbnos(refno: string): number[] | null {
  const keys = refnoKeyCandidates(refno);
  if (keys.length === 0) return null;
  for (const cache of cachesByDbno.values()) {
    for (const key of keys) {
      const ownIds = cache.refnoToObjectIds.get(key) ?? [];
      for (const id of ownIds) {
        const mat = cache.objectIdToMatrix?.get(id);
        if (mat && mat.length === 16) return [...mat];
      }
    }
    const childLeaves: string[] = [];
    for (const key of keys) {
      for (const [leaf, ids] of cache.refnoToObjectIds) {
        if (ids.length > 0 && isUnderUnit(cache, leaf, key)) childLeaves.push(leaf);
      }
    }
    childLeaves.sort();
    for (const leaf of childLeaves) {
      for (const id of cache.refnoToObjectIds.get(leaf) ?? []) {
        const mat = cache.objectIdToMatrix?.get(id);
        if (mat && mat.length === 16) return [...mat];
      }
    }
  }
  return null;
}

/** 跨库：运行时索引是否认识该 refno（noun 已登记），与几何是否加载无关。 */
export function isDtxRefnoKnownAcrossAllDbnos(refno: string): boolean {
  const keys = refnoKeyCandidates(refno);
  if (keys.length === 0) return false;
  for (const cache of cachesByDbno.values()) {
    for (const key of keys) {
      if (cache.refnoToNoun.has(key)) return true;
    }
  }
  return false;
}

/**
 * DTXLayer 已 dispose、场景对象随之消失时调用：清掉按 dbno 记的全部运行时缓存与逐段隐藏覆盖。
 * 否则新层上的装载会把每个 refno 判成「已加载」整批跳过，画布空白（ViewerPanel 重挂复现，2026-10-17）。
 */
export function invalidateDtxLoaderCaches(): void {
  cachesByDbno.clear();
  lod1GeometryByGeoHash.clear();
  lod1DeferredLayers.clear();
  originalMeshSizeByGeoHash.clear();
  lod1ServedAsOriginal = false;
  lod1UnsupportedBy404 = false;
  hiddenTubeKeys.value = new Set();
  bumpDtxLoaderRevision();
}

function createRuntimeCache(): DbnoRuntimeCache {
  return {
    loadedRefnos: new Set(),
    loadedGeoHash: new Set(),
    geometryByGeoHash: new Map(),
    notFoundGeoHash: new Set(),
    failedGeoHash: new Set(),
    loadingGeoHash: new Map(),
    objectCounter: 0,
    refnoToObjectIds: new Map(),
    objectIdToRefno: new Map(),
    objectIdToSpecValue: new Map(),
    objectIdToInstanceSig: new Map(),
    objectIdToMatrix: new Map(),
    refnoTransform: new Map(),
    refnoToNoun: new Map(),
    refnoToOwnerNoun: new Map(),
    refnoToOwnerRefno: new Map(),
    refnoToSpecValue: new Map(),
    invalidTubiObjectIds: new Set(),
    tubiObjectIds: new Set(),
    tubeObjectIdByKey: new Map(),
    objectIdToTubeKey: new Map(),
    refnoLoadSource: new Map(),
  };
}

function getCache(dbno: number): DbnoRuntimeCache {
  const existing = cachesByDbno.get(dbno);
  if (existing) {
    if (!existing.objectIdToSpecValue) existing.objectIdToSpecValue = new Map();
    if (!existing.objectIdToInstanceSig) existing.objectIdToInstanceSig = new Map();
    if (!existing.objectIdToMatrix) existing.objectIdToMatrix = new Map();
    if (!existing.geometryByGeoHash) existing.geometryByGeoHash = new Map();
    if (!existing.failedGeoHash) existing.failedGeoHash = new Set();
    if (!existing.invalidTubiObjectIds) existing.invalidTubiObjectIds = new Set();
    if (!existing.tubiObjectIds) existing.tubiObjectIds = new Set();
    if (!existing.tubeObjectIdByKey) existing.tubeObjectIdByKey = new Map();
    if (!existing.objectIdToTubeKey) existing.objectIdToTubeKey = new Map();
    if (!existing.refnoLoadSource) existing.refnoLoadSource = new Map();
    return existing;
  }
  const created = createRuntimeCache();
  cachesByDbno.set(dbno, created);
  return created;
}

function createFallbackBoxGeometry(): BufferGeometry {
  const positions = new Float32Array([
    -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5,
    -0.5, -0.5, -0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5, -0.5, -0.5,
    -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, -0.5,
    -0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, -0.5, 0.5, -0.5, -0.5, 0.5,
    0.5, -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5,
    -0.5, -0.5, -0.5, -0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5, -0.5,
  ]);
  const indices = new Uint32Array([
    0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7,
    8, 9, 10, 8, 10, 11, 12, 13, 14, 12, 14, 15,
    16, 17, 18, 16, 18, 19, 20, 21, 22, 20, 22, 23,
  ]);
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(positions, 3));
  g.setIndex(new BufferAttribute(indices, 1));
  g.computeVertexNormals();
  g.computeBoundingBox();
  return g;
}

let cachedUnitBoxGeometry: BufferGeometry | null = null;
function getUnitBoxGeometry(): BufferGeometry {
  if (cachedUnitBoxGeometry) return cachedUnitBoxGeometry;
  cachedUnitBoxGeometry = createFallbackBoxGeometry();
  return cachedUnitBoxGeometry;
}

let cachedUnitTubiGeometry: BufferGeometry | null = null;

/**
 * TUBI 几何体兜底：单位圆柱（对齐后端常用约定：z=[0..1]）。
 *
 * 说明：部分数据集的 instances_{dbno}.json 里，tubings[].geo_hash 会是 `tubi_{refno}`，但后端并不输出对应 GLB。
 * 此处直接用程序生成的单位圆柱承接（几何由 transform 缩放/旋转/平移到位）。
 */
function getUnitTubiGeometry(): BufferGeometry {
  if (cachedUnitTubiGeometry) return cachedUnitTubiGeometry;

  // three.js CylinderGeometry 默认沿 Y 轴、中心在原点、高度=1。
  // 我们把它旋转到 Z 轴，并整体平移到 z=[0..1] 区间。
  const g = new CylinderGeometry(0.5, 0.5, 1, 16, 1, false);
  g.rotateX(Math.PI / 2);
  g.translate(0, 0, 0.5);
  g.computeBoundingBox();

  cachedUnitTubiGeometry = g;
  return g;
}

let cachedUnitSphereGeometry: BufferGeometry | null = null;
function getUnitSphereGeometry(): BufferGeometry {
  if (cachedUnitSphereGeometry) return cachedUnitSphereGeometry;
  const g = new SphereGeometry(0.5, 16, 12);
  g.computeBoundingBox();
  cachedUnitSphereGeometry = g;
  return g;
}

function parseSpecValue(rawSpecValue: unknown): number | null {
  if (typeof rawSpecValue === 'number') {
    return Number.isFinite(rawSpecValue) ? rawSpecValue : null;
  }
  if (typeof rawSpecValue === 'string') {
    const trimmed = rawSpecValue.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

async function ensureGeometryForGeoHash(
  dtxLayer: DTXLayer,
  dbno: number,
  geoHash: string,
  lodAssetKey: string,
  debug: boolean,
  options: {
    forceRetryNotFound?: boolean
    forceRefresh?: boolean
    /** 原网格先向它要（打包取）；不给就按 `meshUrl` 逐个取 */
    viaBatch?: NonNullable<MeshSource['batch']> | null
    /** 叫停：还没发出去的不再发 */
    signal?: AbortSignal
  } = {}
): Promise<GeometryOutcome> {
  const cache = getCache(dbno);
  const wasNotFound = cache.notFoundGeoHash.has(geoHash);
  const wasFailed = cache.failedGeoHash.has(geoHash);
  const forceRetryNotFound = options.forceRetryNotFound === true;
  const forceRefresh = options.forceRefresh === true;
  const cachedGeometry = cache.geometryByGeoHash.get(geoHash);
  if (
    !forceRefresh
    && cache.loadedGeoHash.has(geoHash)
    && !(forceRetryNotFound && (wasNotFound || wasFailed))
  ) {
    if (cachedGeometry && (!dtxLayer.hasGeometry(geoHash) || hasTimeoutBox(dtxLayer, geoHash))) {
      installGeometry(dtxLayer, geoHash, cachedGeometry);
    }
    if (dtxLayer.hasGeometry(geoHash)) {
      return {
        status: wasNotFound ? 'not_found' : wasFailed ? 'error' : 'ok',
        notFoundNew: false,
      };
    }
  }
  // 已加载且非 404：无需再拉取
  if (!forceRefresh && cache.loadedGeoHash.has(geoHash) && !wasNotFound && !wasFailed && dtxLayer.hasGeometry(geoHash)) {
    return { status: 'ok', notFoundNew: false };
  }
  const pending = cache.loadingGeoHash.get(geoHash);
  if (pending) {
    const awaited = await pending as GeometryOutcome | undefined;
    if (awaited?.status === 'cancelled') {
      // 等的那一轮是被叫停的，不是没取到：自己没被叫停就自己取一遍（不拿兜底盒子顶）
      if (options.signal?.aborted) return CANCELLED_GEOMETRY;
      return ensureGeometryForGeoHash(dtxLayer, dbno, geoHash, lodAssetKey, debug, options);
    }
    const resolvedGeometry = cache.geometryByGeoHash.get(geoHash);
    if (!cache.loadedGeoHash.has(geoHash)) {
      // 等的那一轮超时了（其他结局都会记已加载）：这个图层同样先放盒子
      installTimeoutBox(dtxLayer, geoHash);
    } else if (resolvedGeometry && (!dtxLayer.hasGeometry(geoHash) || hasTimeoutBox(dtxLayer, geoHash))) {
      installGeometry(dtxLayer, geoHash, resolvedGeometry);
    }
    return {
      status: cache.notFoundGeoHash.has(geoHash)
        ? 'not_found'
        : cache.failedGeoHash.has(geoHash)
          ? 'error'
          : 'ok',
      notFoundNew: false,
    };
  }
  // 已经叫停：不开新的一轮
  if (options.signal?.aborted) return CANCELLED_GEOMETRY;

  const task = (async (): Promise<GeometryOutcome> => {
    // 基础几何体（后端约定 geo_hash = 1/2/3），直接在前端生成，避免无意义的 GLB 请求。
    const basic = String(geoHash).trim();
    if (basic === '1') {
      const geometry = getUnitBoxGeometry();
      dtxLayer.addGeometry(geoHash, geometry);
      cache.geometryByGeoHash.set(geoHash, geometry);
      cache.loadedGeoHash.add(geoHash);
      cache.notFoundGeoHash.delete(geoHash);
      cache.failedGeoHash.delete(geoHash);
      return { status: 'ok' as const, notFoundNew: false };
    }
    if (basic === '2') {
      // CYLINDER/TUBI 在后端均使用 2，统一用单位圆柱承接
      const geometry = getUnitTubiGeometry();
      dtxLayer.addGeometry(geoHash, geometry);
      cache.geometryByGeoHash.set(geoHash, geometry);
      cache.loadedGeoHash.add(geoHash);
      cache.notFoundGeoHash.delete(geoHash);
      cache.failedGeoHash.delete(geoHash);
      return { status: 'ok' as const, notFoundNew: false };
    }
    if (basic === '3') {
      const geometry = getUnitSphereGeometry();
      dtxLayer.addGeometry(geoHash, geometry);
      cache.geometryByGeoHash.set(geoHash, geometry);
      cache.loadedGeoHash.add(geoHash);
      cache.notFoundGeoHash.delete(geoHash);
      cache.failedGeoHash.delete(geoHash);
      return { status: 'ok' as const, notFoundNew: false };
    }

    // 约定：tubi_* 属于“虚拟管段几何”（unit cylinder），不走 glb 下载。
    // 这样可避免大量 404 噪音，并确保“管道只有标注不见模型”的场景可直接显示。
    if (geoHash.startsWith('tubi_') || geoHash.startsWith('t_')) {
      const geometry = getUnitTubiGeometry();
      dtxLayer.addGeometry(geoHash, geometry);
      cache.geometryByGeoHash.set(geoHash, geometry);
      cache.loadedGeoHash.add(geoHash);
      cache.notFoundGeoHash.delete(geoHash);
      cache.failedGeoHash.delete(geoHash);
      return { status: 'ok' as const, notFoundNew: false };
    }

    // URL 模板由数据源给：gen-model-v1 = `/api/v1/meshes/{hash}.mesh`（rkyv 原样直连，2026-09-09 拍板；
    // legacy 的 `/files/meshes/lod_{L}/{hash}_{L}.glb` 与 GLB 解析 2026-09-20 一并退役）。
    const meshUrl = getModelSource().meshes.meshUrl(geoHash, lodAssetKey);
    let geometry: BufferGeometry | null = null;
    let notFound = false;
    let notFoundNew = false;
    let timedOut = false;

    /** `.mesh` 的原样字节 → 几何（解不出回 `null`）。两条取数的路（打包取、逐个取）拿到的字节相同，都从这里过。 */
    const buildGeometry = (meshData: ArrayBuffer): BufferGeometry | null => {
      const parseResult = parseMeshGeometryResult(meshData, meshUrl);
      if (!parseResult.ok) {
        console.error('[dtx][instances-json] mesh validation failed', {
          geoHash,
          meshUrl,
          error: parseResult.error.message,
          issue: parseResult.error.issue,
        });
        return null;
      }
      const parsed = parseResult.data;
      originalMeshSizeByGeoHash.set(geoHash, { bytes: meshData.byteLength, indexCount: parsed.indices.length });
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(parsed.positions, 3));
      if (parsed.normals && parsed.normals.length > 0) {
        g.setAttribute('normal', new BufferAttribute(parsed.normals, 3));
      }
      g.setIndex(new BufferAttribute(parsed.indices, 1));
      g.computeBoundingBox();
      return g;
    };

    // 打包取（方案 A4）：调用方（`ensureGeometriesForGeoHashes`）确认数据源此刻给得了才会要。源自己攒批、限并发；
    // 回 `single` 的键（旧后端、这一次没读出来、流断了）落到下面逐个取。
    let batched: Awaited<ReturnType<NonNullable<MeshSource['batch']>['request']>> | null = null;
    if (options.viaBatch) {
      try {
        batched = await options.viaBatch.request(geoHash, options.signal ? { signal: options.signal } : undefined);
      } catch {
        batched = null;
      }
    }
    if (batched?.kind === 'mesh') {
      geometry = buildGeometry(batched.data);
    } else if (batched?.kind === 'missing') {
      notFound = true;
      notFoundNew = !cache.notFoundGeoHash.has(geoHash);
      cache.notFoundGeoHash.add(geoHash);
    } else {
      // 叫停了（打包取把还没发的键退了回来，或排队等并发闸的时候被叫停）：不逐个取，也不记「取不到」
      if (options.signal?.aborted) return CANCELLED_GEOMETRY;
      // 逐个取。打包模式下退回来的键过一道并发闸：成百上千个键同时退回时不能一起发，
      // 否则排在浏览器连接队列里的请求会被下面的时限误杀。
      const releaseSlot = options.viaBatch ? await acquireSingleMeshFallbackSlot() : null;
      if (options.signal?.aborted) {
        releaseSlot?.();
        return CANCELLED_GEOMETRY;
      }
      // 必须带超时与 abort：裸 `fetch` 在连接挂住时**永久等待**，而这个 Promise 会挂在
      // `cache.loadingGeoHash` 上，同一 geoHash 的后续调用全部 `await pending` 一起卡死
      // ——表现为「浏览/对比一直在转、一帧都不出」，且没有任何错误可查。
      // 超时按「单块网格」给：本机冷读 mesh 通常几十毫秒，8 s 足够覆盖慢盘与首次解析。
      // 计时要盖到读完响应体：响应头到了、体卡住一样会永久等待；同一个 signal 会让 `arrayBuffer()` 一起 reject。
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), MESH_FETCH_TIMEOUT_MS);
      try {
        const resp = await fetch(meshUrl, { signal: controller.signal });
        if (resp.status === 404) {
          notFound = true;
          notFoundNew = !cache.notFoundGeoHash.has(geoHash);
          cache.notFoundGeoHash.add(geoHash);
        }
        if (!resp.ok && resp.status !== 404) {
          console.error('[dtx][instances-json] mesh request failed', {
            geoHash,
            meshUrl,
            status: resp.status,
            statusText: resp.statusText,
          });
        }
        if (resp.ok) geometry = buildGeometry(await resp.arrayBuffer());
      } catch (e) {
        if (controller.signal.aborted) {
          timedOut = true;
          console.warn('[dtx][instances-json] mesh 取回超时，先用兜底盒子，下次装载重拉', {
            geoHash,
            meshUrl,
            timeoutMs: MESH_FETCH_TIMEOUT_MS,
          });
        } else if (debug) {
          console.warn('[dtx][instances-json] load mesh failed', { geoHash, meshUrl, e });
        }
      } finally {
        clearTimeout(timer);
        releaseSlot?.();
      }
    }

    if (geometry) {
      installGeometry(dtxLayer, geoHash, geometry, forceRefresh);
      cache.geometryByGeoHash.set(geoHash, geometry);
      cache.loadedGeoHash.add(geoHash);
      cache.notFoundGeoHash.delete(geoHash);
      cache.failedGeoHash.delete(geoHash);
      return { status: 'ok' as const, notFoundNew: false };
    }

    if (timedOut) {
      // 超时只说明这一次没取到：不记已加载、不动已缓存的几何，下次装载重拉；
      // 记 failed，同时在等的调用才会拿到 'error'（替换装载据此保留旧对象）。
      installTimeoutBox(dtxLayer, geoHash);
      cache.failedGeoHash.add(geoHash);
      return { status: 'error' as const, notFoundNew: false };
    }

    // 404 或解析失败：用兜底盒子承接，避免完全不可见；同时保留 notFound 标记，便于后续生成后重拉 GLB。
    const fallbackGeometry = getUnitBoxGeometry();
    dtxLayer.addGeometry(geoHash, fallbackGeometry);
    cache.geometryByGeoHash.set(geoHash, fallbackGeometry);
    cache.loadedGeoHash.add(geoHash);
    cache.failedGeoHash.add(geoHash);
    return { status: notFound ? ('not_found' as const) : ('error' as const), notFoundNew };
  })();

  cache.loadingGeoHash.set(geoHash, task);
  try {
    return await task;
  } finally {
    cache.loadingGeoHash.delete(geoHash);
  }
}

async function ensureGeometriesForGeoHashes(
  dtxLayer: DTXLayer,
  dbno: number,
  geoHashes: string[],
  lodAssetKey: string,
  debug: boolean,
  options: {
    concurrency?: number
    forceRetryNotFound?: boolean
    forceRefresh?: boolean
    collectAllFailures?: boolean
    /** 叫停：还没发出去的网格不再发；调用方回来之后自己看 `signal.aborted` */
    signal?: AbortSignal
    onProgress?: MeshProgressListener
  } = {}
): Promise<string[]> {
  const cache = getCache(dbno);
  const forceRetryNotFound = options.forceRetryNotFound === true;
  const forceRefresh = options.forceRefresh === true;
  const signal = options.signal;
  const unique = Array.from(new Set(geoHashes)).filter((h) => {
    if (!h) return false;
    if (forceRefresh) return true;
    if (!dtxLayer.hasGeometry(h)) return true;
    if (!cache.loadedGeoHash.has(h)) return true;
    // 别的图层已重拉成功、这个图层还挂着超时盒子：照样进 `ensureGeometryForGeoHash`，在那里换成缓存里的几何
    if (hasTimeoutBox(dtxLayer, h)) return true;
    // 对曾经 404 的几何体：允许重试拉取（用于生成完成后的 forceReload）。
    return forceRetryNotFound && (cache.notFoundGeoHash.has(h) || cache.failedGeoHash.has(h));
  });
  const reportProgress = (done: number) => {
    if (!options.onProgress) return;
    try {
      options.onProgress(done, unique.length);
    } catch {
      // 进度只是给人看的：回调出错不影响取网格
    }
  };
  reportProgress(0);
  if (unique.length === 0) return [];

  const missing = new Set<string>();
  let settled = 0;
  const noteOutcome = (geoHash: string, res: GeometryOutcome) => {
    settled += 1;
    reportProgress(settled);
    // 被叫停的不是取不到
    if (res.status === 'cancelled') return;
    if (
      (options.collectAllFailures && res.status !== 'ok')
      || (res.status === 'not_found' && res.notFoundNew)
    ) {
      missing.add(geoHash);
    }
  };

  // 打包取可用：要取的键在同一拍里全交出去，由数据源攒批、限并发（一批 256 个上下、同时 3–4 批）。
  // 逐个等的话源手里永远只有几个键，攒不成批。
  const batch = availableMeshBatch();
  if (batch) {
    await Promise.all(unique.map(async (geoHash) => {
      noteOutcome(geoHash, await ensureGeometryForGeoHash(dtxLayer, dbno, geoHash, lodAssetKey, debug, {
        forceRetryNotFound,
        forceRefresh,
        viaBatch: batch,
        signal,
      }));
    }));
    return Array.from(missing);
  }

  const queue = unique.slice();
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 8, queue.length));

  const workers = Array.from({ length: concurrency }, async () => {
    while (queue.length > 0) {
      // 叫停：手里这一个回来之后不再取下一个
      if (signal?.aborted) return;
      const geoHash = queue.pop();
      if (!geoHash) continue;
      noteOutcome(geoHash, await ensureGeometryForGeoHash(dtxLayer, dbno, geoHash, lodAssetKey, debug, {
        forceRetryNotFound,
        forceRefresh,
        signal,
      }));
    }
  });

  await Promise.all(workers);
  return Array.from(missing);
}

/**
 * 记录还在翻页时先把这一页的网格拉进图层缓存，装载阶段直接命中。`signal`：叫停之后不再发新的网格请求。
 * `onProgress`：这一页取网格的进度；第一次（报总数）在这个函数返回之前就报了。
 */
export function prefetchDtxGeometries(
  dtxLayer: DTXLayer,
  dbno: number,
  geoHashes: string[],
  lodAssetKey = 'L1',
  signal?: AbortSignal,
  onProgress?: MeshProgressListener,
): Promise<string[]> {
  return ensureGeometriesForGeoHashes(dtxLayer, dbno, geoHashes, lodAssetKey, false, { concurrency: 4, signal, onProgress });
}

export function resolveDtxObjectIdsByRefno(dbno: number, refno: string): string[] {
  const cache = cachesByDbno.get(dbno);
  const key = toRefnoKey(refno);
  return cache?.refnoToObjectIds.get(key) ?? [];
}

/** 沿 `refnoToOwnerRefno` 往上走，`refno` 自己或它的某个属主就是 `root` 时为 true。 */
function isUnderUnit(cache: DbnoRuntimeCache, refno: string, root: string): boolean {
  let current = refno;
  const visited = new Set<string>();
  while (current && !visited.has(current)) {
    if (current === root) return true;
    visited.add(current);
    current = cache.refnoToOwnerRefno.get(current) || '';
  }
  return false;
}

export function resolveDtxObjectIdsByUnitRefno(dbno: number, unitRefno: string): string[] {
  const cache = cachesByDbno.get(dbno);
  const root = normalizeRefnoKey(String(unitRefno ?? ''));
  if (!cache || !root) return [];
  const objectIds = new Set<string>();
  for (const [refno, ids] of cache.refnoToObjectIds) {
    if (!isUnderUnit(cache, refno, root)) continue;
    for (const objectId of ids) objectIds.add(objectId);
  }
  return [...objectIds];
}

/**
 * `resolveDtxObjectIdsByUnitRefno` 的 refno 版：装了对象、且 owner 链落到 `unitRefno` 的 refno（含单元自己——隐含管子
 * TUBI 挂在 BRAN 名下时 BRAN 键也算）。校审单按单元（BRAN / HANG / EQUI …）显隐时要拿这份清单：单元键自己多半
 * 一个对象都没有，几何在成员（ELBO / VALV / BEND / STRT …）名下（#84）。
 */
export function resolveDtxRefnosByUnitRefno(dbno: number, unitRefno: string): string[] {
  const cache = cachesByDbno.get(dbno);
  const root = normalizeRefnoKey(String(unitRefno ?? ''));
  if (!cache || !root) return [];
  const out: string[] = [];
  for (const [refno, ids] of cache.refnoToObjectIds) {
    if (ids.length === 0) continue;
    if (isUnderUnit(cache, refno, root)) out.push(refno);
  }
  return out;
}

/**
 * 把一批 refno 的旧对象从场景撤下：隐藏、收掉直段身份键，运行时索引里不再算已加载。与 `replaceExistingObjects`
 * 对旧对象的处理同一套，只是不装新的——数据批次删掉的构件不会出现在重载后的记录里，replace 碰不到它们。
 * 返回真正撤掉的 refno（本来就不在索引里的不算）。
 *
 * 和 replace 的区别：replace 紧接着会重新登记同一个 refno，残留会被覆盖；evict 没有后半段，所以这里必须把
 * refno 与这批对象在**所有**运行时索引里的痕迹一起清掉，否则 `isDtxRefnoKnownAcrossAllDbnos` 仍把它当成
 * 「认识的构件」，批注绑定会把它判成「在库未装」而不是缺失。
 *
 * `release`（2026-11-11）：不只是隐藏，把这些对象真的从图层里拿掉并重编一次（`DTXLayer.removeObjects`）。
 * 加载中途叫停时把已经画出来的收回去、重载后撤掉被删的成员都用它——只隐藏的话对象槽只增不减。
 * 调用方之后要让依赖对象表的派生索引（拾取用的空间索引等）跟着刷新（查看器的 `__dtxAfterInstancesLoaded`）。
 */
export function evictDtxRefnos(
  dtxLayer: DTXLayer,
  dbno: number,
  refnos: Iterable<string>,
  options: { release?: boolean } = {},
): string[] {
  const cache = cachesByDbno.get(dbno);
  if (!cache) return [];
  const release = options.release === true;
  const released: string[] = [];
  const evicted: string[] = [];
  const seen = new Set<string>();
  for (const raw of refnos) {
    const refno = normalizeRefnoKey(String(raw ?? ''));
    if (!refno || seen.has(refno)) continue;
    seen.add(refno);
    const objectIds = cache.refnoToObjectIds.get(refno) ?? [];
    if (objectIds.length === 0 && !cache.loadedRefnos.has(refno)) continue;
    if (release) released.push(...objectIds);
    else if (objectIds.length > 0) dtxLayer.setObjectsVisible(objectIds, false);
    for (const objectId of objectIds) {
      const key = cache.objectIdToTubeKey.get(objectId);
      if (key !== undefined) {
        cache.objectIdToTubeKey.delete(objectId);
        if (cache.tubeObjectIdByKey.get(key) === objectId) cache.tubeObjectIdByKey.delete(key);
      }
      // 按对象记的索引：对象已经不显示，留着会让 noun 计数、属性值与直管候选继续把旧对象算进去
      cache.objectIdToRefno.delete(objectId);
      cache.objectIdToSpecValue.delete(objectId);
      cache.objectIdToInstanceSig.delete(objectId);
      cache.objectIdToMatrix.delete(objectId);
      cache.invalidTubiObjectIds.delete(objectId);
      cache.tubiObjectIds.delete(objectId);
    }
    // 按 refno 记的索引：`isDtxRefnoKnownAcrossAllDbnos` 只看 refnoToNoun，这里不清就会一直返回 true
    cache.refnoToObjectIds.set(refno, []);
    cache.loadedRefnos.delete(refno);
    cache.refnoLoadSource.delete(refno);
    cache.refnoToNoun.delete(refno);
    cache.refnoToOwnerNoun.delete(refno);
    cache.refnoTransform.delete(refno);
    cache.refnoToSpecValue.delete(refno);
    // `refnoToOwnerRefno` 是「子件 → 生成根」的一跳边（见 model-source/genModelV1/instanceMapping.ts 与
    // modelRecordSource.ts：记的是生成根，不是直接属主）。所以删掉被撤 refno 自己的条目只影响它自己，
    // 不会断掉任何子孙的属主链。**如果将来改成记直接属主，这里必须改成「只清叶子」**，否则会静默断链。
    cache.refnoToOwnerRefno.delete(refno);
    evicted.push(refno);
  }
  // 对象表变了（下标往前挪）：GPU 纹理按下标排，拿掉之后当场重编
  if (released.length > 0 && dtxLayer.removeObjects(released) > 0) dtxLayer.recompile();
  if (evicted.length > 0) bumpDtxLoaderRevision();
  return evicted;
}

export function isDtxRefnoLoaded(dbno: number, refno: string): boolean {
  const cache = cachesByDbno.get(dbno);
  if (!cache) return false;
  const key = toRefnoKey(refno);
  return cache.loadedRefnos.has(key);
}

export function hasDtxDbnoCache(dbno: number): boolean {
  return cachesByDbno.has(dbno);
}

/** 该 refno 最近一次被装进场景时的几何来源身份；没装过（或缓存里没有该 dbno）返回 `null`。 */
export function getDtxRefnoLoadSource(dbno: number, refno: string): DtxLoadSourceStamp | null {
  const cache = cachesByDbno.get(dbno);
  if (!cache) return null;
  for (const key of refnoKeyCandidates(refno)) {
    const stamp = cache.refnoLoadSource.get(key);
    if (stamp) return stamp;
  }
  return null;
}

/** `getDtxRefnoLoadSource` 的跨库版本：gen-model-v1 源下调用方常常拿不到 dbno。 */
export function getDtxRefnoLoadSourceAcrossAllDbnos(refno: string): DtxLoadSourceStamp | null {
  const keys = refnoKeyCandidates(refno);
  if (keys.length === 0) return null;
  for (const cache of cachesByDbno.values()) {
    for (const key of keys) {
      const stamp = cache.refnoLoadSource.get(key);
      if (stamp) return stamp;
    }
  }
  return null;
}

export function resolveDtxRefnoByObjectId(dbno: number, objectId: string): string | null {
  const cache = cachesByDbno.get(dbno);
  return cache?.objectIdToRefno.get(objectId) ?? null;
}

/** 该对象是否是直管（noun `TUBI` / gen-model `is_tubi`）：测量拾取层把它当 E3D TUBING 拾成轴线。 */
export function isDtxTubiObject(dbno: number, objectId: string): boolean {
  return cachesByDbno.get(dbno)?.tubiObjectIds.has(objectId) ?? false;
}

/** `isDtxTubiObject` 的跨库版本：gen-model-v1 源下调用方常常拿不到 dbno。 */
export function isDtxTubiObjectAcrossAllDbnos(objectId: string): boolean {
  for (const cache of cachesByDbno.values()) {
    if (cache.tubiObjectIds?.has(objectId)) return true;
  }
  return false;
}

/**
 * 同一 refno（BRAN / HANG）下已登记的全部直管对象 id（`o:<refno>:<n>`），跨库。
 * 测量拾取层把 ATTA 处断开的两段直管按 E3D `EDGTUBING.line` 合成一条轴线时，用它找另一段。
 */
export function listDtxTubiObjectIdsForRefno(refno: string): string[] {
  const prefix = `o:${String(refno ?? '').trim().replace(/\//g, '_')}:`;
  if (prefix.length <= 3) return [];
  const out: string[] = [];
  for (const cache of cachesByDbno.values()) {
    for (const objectId of cache.tubiObjectIds ?? []) {
      if (objectId.startsWith(prefix)) out.push(objectId);
    }
  }
  return out;
}

export function getDtxRefnoTransform(dbno: number, refno: string): number[] | undefined {
  const cache = cachesByDbno.get(dbno);
  return cache?.refnoTransform.get(refno);
}

export function resolveDtxNounByRefno(dbno: number, refno: string): string | null {
  const cache = cachesByDbno.get(dbno);
  return cache?.refnoToNoun.get(refno) ?? null;
}

/** 遍历所有已加载的 dbno 缓存，查找 refno 对应的 noun 类型 */
export function findNounByRefnoAcrossAllDbnos(refno: string): string | null {
  const key = normalizeRefnoKey(String(refno ?? ''));
  for (const cache of cachesByDbno.values()) {
    const noun = cache.refnoToNoun.get(refno) ?? (key ? cache.refnoToNoun.get(key) : undefined);
    if (noun) return noun;
  }
  return null;
}

/** 遍历所有已加载的 dbno 缓存，查找 refno 对应的属主 noun 类型。 */
export function findOwnerNounByRefnoAcrossAllDbnos(refno: string): string | null {
  const key = normalizeRefnoKey(String(refno ?? ''));
  for (const cache of cachesByDbno.values()) {
    const ownerNoun = cache.refnoToOwnerNoun.get(refno) ?? (key ? cache.refnoToOwnerNoun.get(key) : undefined);
    if (ownerNoun) return ownerNoun;
  }
  return null;
}

/** 列出所有已加载且至少有一个场景对象的 refno 中满足谓词的去重集合。 */
export function listLoadedRefnosMatchingAcrossAllDbnos(
  predicate: (meta: { refno: string; noun: string | null; ownerNoun: string | null }) => boolean,
): string[] {
  const matched: string[] = [];
  const seen = new Set<string>();
  for (const cache of cachesByDbno.values()) {
    for (const [refno, ids] of cache.refnoToObjectIds.entries()) {
      if (ids.length === 0) continue;
      const key = normalizeRefnoKey(refno);
      if (!key || seen.has(key)) continue;
      const noun = cache.refnoToNoun.get(refno) ?? cache.refnoToNoun.get(key) ?? null;
      const ownerNoun = cache.refnoToOwnerNoun.get(refno) ?? cache.refnoToOwnerNoun.get(key) ?? null;
      if (predicate({ refno: key, noun, ownerNoun })) {
        seen.add(key);
        matched.push(key);
      }
    }
  }
  return matched;
}

export function findSpecValueByRefnoAcrossAllDbnos(refno: string): number | null {
  for (const cache of cachesByDbno.values()) {
    const specValue = cache.refnoToSpecValue.get(refno);
    if (typeof specValue === 'number') return specValue;
  }
  return null;
}

/** 查找元件所属的 BRAN/HANG refno */
export function findOwnerRefnoByTubi(childRefno: string): string | null {
  // 优先使用缓存的 owner_refno
  for (const cache of cachesByDbno.values()) {
    const ownerRefno = cache.refnoToOwnerRefno.get(childRefno);
    if (ownerRefno) {
      const ownerNoun = cache.refnoToNoun.get(ownerRefno);
      if (ownerNoun === 'BRAN' || ownerNoun === 'HANG') return ownerRefno;
    }
  }
  // 旧的多段编号只按完整层级回退。普通 a_b 的数字前缀不能推断归属，框选时也无需扫描整库。
  const rootEnd = childRefno.indexOf('_');
  for (let i = childRefno.lastIndexOf('_'); i > rootEnd; i = childRefno.lastIndexOf('_', i - 1)) {
    const parent = childRefno.slice(0, i);
    const noun = findNounByRefnoAcrossAllDbnos(parent);
    if (noun === 'BRAN' || noun === 'HANG') return parent;
  }
  return null;
}

/**
 * 构件所属的 BRAN refno（跨库）。先看缓存里它的 `owner_noun` / `owner_refno`——gen-model-v1 的 `owner_refno` 是**生成根**，
 * 管件的生成根就是 BRAN，BRAN 自己的隐式直管（`o:<bran>:n`）owner 也是它自己；再看它本身是不是 BRAN（legacy 里 BRAN 有自己的记录）；
 * 最后退回 `findOwnerRefnoByTubi` 的 owner / 前缀匹配。只认 BRAN（HANG 不算：中心线接口只接 BRAN）。
 */
export function findOwnerBranRefnoAcrossAllDbnos(refno: string): string | null {
  const key = normalizeRefnoKey(String(refno ?? ''));
  if (!key) return null;
  for (const cache of cachesByDbno.values()) {
    const ownerNoun = normalizeNounKey(cache.refnoToOwnerNoun.get(key) || '');
    const ownerRefno = cache.refnoToOwnerRefno.get(key);
    if (ownerRefno && ownerNoun === 'BRAN') return ownerRefno;
  }
  if (normalizeNounKey(findNounByRefnoAcrossAllDbnos(key) || '') === 'BRAN') return key;
  const owner = findOwnerRefnoByTubi(key);
  return owner && normalizeNounKey(findNounByRefnoAcrossAllDbnos(owner) || '') !== 'HANG' ? owner : null;
}

export function resolveDtxOwnerNounByRefno(dbno: number, refno: string): string | null {
  const cache = cachesByDbno.get(dbno);
  return cache?.refnoToOwnerNoun.get(refno) ?? null;
}

export function getDtxNounCounts(dbno: number): { noun: string; count: number }[] {
  const cache = cachesByDbno.get(dbno);
  if (!cache) return [];
  const counts = new Map<string, number>();
  for (const noun of cache.refnoToNoun.values()) {
    const key = normalizeNounKey(noun);
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return Array.from(counts.entries()).map(([noun, count]) => ({ noun, count }));
}

export function applyMaterialConfigToLoadedDtx(
  dtxLayer: DTXLayer,
  dbno: number,
  config: ModelDisplayConfig,
  theme: DisplayTheme = 'default',
): { updatedObjects: number; updatedObjectIds: string[] } {
  const cache = cachesByDbno.get(dbno);
  if (!cache) return { updatedObjects: 0, updatedObjectIds: [] };

  const hiddenNouns = buildHiddenNounSet(config);
  const hiddenRefnos = buildHiddenRefnoSet(config);
  let updatedObjects = 0;
  const updatedObjectIds: string[] = [];

  for (const [refno, objectIds] of cache.refnoToObjectIds.entries()) {
    const refnoKey = normalizeRefnoKey(refno);
    const noun = normalizeNounKey(cache.refnoToNoun.get(refno) || '');
    const ownerNoun = normalizeNounKey(cache.refnoToOwnerNoun.get(refno) || '');
    const isHidden = hiddenRefnos.has(refnoKey) || (noun && hiddenNouns.has(noun));

    for (const objectId of objectIds) {
      const objectSpecValue = cache.objectIdToSpecValue.get(objectId) ?? cache.refnoToSpecValue.get(refno) ?? null;
      // 无效直管保持告警色，不跟主题 / 专业色走
      const resolved = cache.invalidTubiObjectIds?.has(objectId)
        ? resolveInvalidTubiMaterial(config, refnoKey)
        : resolveMaterialWithTheme(config, refnoKey, noun, ownerNoun, theme, objectSpecValue);
      if (isHidden || resolved.hidden) {
        dtxLayer.setObjectVisible(objectId, false);
        continue;
      }
      dtxLayer.setObjectVisible(objectId, true);
      dtxLayer.setObjectMaterial(objectId, {
        color: resolved.color,
        metalness: resolved.metalness,
        roughness: resolved.roughness,
        opacity: resolved.opacity,
      });
      updatedObjects++;
      updatedObjectIds.push(objectId);
    }
  }

  return { updatedObjects, updatedObjectIds };
}

function normalizeAabbProxy(aabb: DtxAabbProxyEntry['aabb']): { min: [number, number, number]; max: [number, number, number] } | null {
  if (!aabb || !Array.isArray(aabb.min) || !Array.isArray(aabb.max)) return null;
  const values = [
    Number(aabb.min[0]), Number(aabb.min[1]), Number(aabb.min[2]),
    Number(aabb.max[0]), Number(aabb.max[1]), Number(aabb.max[2]),
  ];
  if (values.some((value) => !Number.isFinite(value))) return null;

  return {
    min: [
      Math.min(values[0]!, values[3]!),
      Math.min(values[1]!, values[4]!),
      Math.min(values[2]!, values[5]!),
    ],
    max: [
      Math.max(values[0]!, values[3]!),
      Math.max(values[1]!, values[4]!),
      Math.max(values[2]!, values[5]!),
    ],
  };
}

export function loadDtxAabbProxyRefnos(
  dtxLayer: DTXLayer,
  dbno: number,
  entries: DtxAabbProxyEntry[],
): { loadedRefnos: string[]; missingRefnos: string[]; loadedObjects: number; skippedObjects: number } {
  const normalizedEntries = entries
    .map((entry) => ({
      ...entry,
      refno: normalizeRefnoKey(entry.refno),
      normalizedAabb: normalizeAabbProxy(entry.aabb),
    }))
    .filter((entry) => !!entry.refno);

  if (normalizedEntries.length === 0) {
    return { loadedRefnos: [], missingRefnos: [], loadedObjects: 0, skippedObjects: 0 };
  }

  const cache = getCache(dbno);
  dtxLayer.addGeometry(AABB_PROXY_GEO_HASH, getUnitBoxGeometry());
  cache.loadedGeoHash.add(AABB_PROXY_GEO_HASH);

  const loadedRefnos: string[] = [];
  const missingRefnos: string[] = [];
  let loadedObjects = 0;
  let skippedObjects = 0;
  const sourceStamp: DtxLoadSourceStamp = {
    dataSource: 'aabb-proxy',
    modelSnapshotId: null,
    generatedAt: null,
    loadedAt: Date.now(),
  };

  for (const entry of normalizedEntries) {
    const refno = entry.refno;
    const aabb = entry.normalizedAabb;
    if (!aabb) {
      missingRefnos.push(refno);
      continue;
    }

    const sizeX = Math.max(aabb.max[0] - aabb.min[0], 1);
    const sizeY = Math.max(aabb.max[1] - aabb.min[1], 1);
    const sizeZ = Math.max(aabb.max[2] - aabb.min[2], 1);
    const centerX = (aabb.min[0] + aabb.max[0]) / 2;
    const centerY = (aabb.min[1] + aabb.max[1]) / 2;
    const centerZ = (aabb.min[2] + aabb.max[2]) / 2;

    const objectId = `o:${refno}:spatial-proxy`;
    const matrix = new Matrix4().makeScale(sizeX, sizeY, sizeZ);
    matrix.setPosition(centerX, centerY, centerZ);

    if (!dtxLayer.hasObject(objectId)) {
      dtxLayer.addObject(
        objectId,
        AABB_PROXY_GEO_HASH,
        matrix,
        new Color(0x14b8a6),
        { metalness: 0.05, roughness: 0.78, opacity: 0.38 },
        { min: aabb.min, max: aabb.max },
      );
      loadedObjects++;
    } else {
      skippedObjects++;
    }

    const existingObjectIds = cache.refnoToObjectIds.get(refno) ?? [];
    if (!existingObjectIds.includes(objectId)) {
      cache.refnoToObjectIds.set(refno, [...existingObjectIds, objectId]);
    }
    cache.objectIdToRefno.set(objectId, refno);
    cache.objectIdToSpecValue.set(objectId, parseSpecValue(entry.specValue));
    cache.objectIdToInstanceSig.set(objectId, formatDtxInstanceSignature(AABB_PROXY_GEO_HASH, matrix.elements));
    cache.objectIdToMatrix.set(objectId, matrix.toArray());
    cache.refnoTransform.set(refno, matrix.toArray());
    cache.refnoToNoun.set(refno, normalizeNounKey(entry.noun || '') || 'AABB_PROXY');
    if (!cache.refnoToSpecValue.has(refno)) {
      cache.refnoToSpecValue.set(refno, parseSpecValue(entry.specValue));
    }
    cache.loadedRefnos.add(refno);
    cache.refnoLoadSource.set(refno, sourceStamp);
    loadedRefnos.push(refno);
  }

  if (loadedObjects > 0) {
    dtxLayer.recompile();
  }
  if (loadedRefnos.length > 0) bumpDtxLoaderRevision();

  return {
    loadedRefnos: Array.from(new Set(loadedRefnos)),
    missingRefnos: Array.from(new Set(missingRefnos)),
    loadedObjects,
    skippedObjects,
  };
}

export async function loadDbnoInstancesForVisibleRefnosDtx(
  dtxLayer: DTXLayer,
  dbno: number,
  refnos: string[],
  options: LoaderOptions = {}
): Promise<{
  loadedRefnos: number
  skippedRefnos: number
  loadedObjects: number
  /** 这次画成告警色的无效直管对象数（gen-model `is_invalid_tubi`；legacy 源永远 0） */
  invalidTubiObjects?: number
  missingRefnos: string[]
  missingBreakdown: DtxMissingBreakdown
  sceneBoundingBox: Box3
  /** 调用方叫停了（`options.signal`）：对象还没开始加就收手，这一次什么都没装 */
  cancelled?: boolean
  /**
   * 这一次新装进场景的构件键（`a_b`）：请求里原来没装、这次装上的，以及对象被挂到名下的属主（直段挂到 BRAN）。
   * 原来就在场景里、被跳过的不在这里。加载中途叫停时，调用方据此把这次画出来的收回去。
   */
  loadedRefnoKeys?: string[]
}> {
  const debug = options.debug === true;
  const lodAssetKey = options.lodAssetKey || 'L1';
  const forceReloadSet = options.forceReloadRefnos && options.forceReloadRefnos.length > 0
    ? new Set(options.forceReloadRefnos)
    : null;
  const createEmptyMissingBreakdown = (): DtxMissingBreakdown => ({
    noGeoRowsRefnos: [],
    mesh404Refnos: [],
    mesh404GeoHashes: [],
  });

  if (refnos.length === 0) {
    return {
      loadedRefnos: 0,
      skippedRefnos: 0,
      loadedObjects: 0,
      missingRefnos: [],
      missingBreakdown: createEmptyMissingBreakdown(),
      sceneBoundingBox: dtxLayer.getBoundingBox(),
    };
  }

  const cache = options.isolated === true ? createRuntimeCache() : getCache(dbno);
  const objectIdPrefix = options.objectIdPrefix?.trim() || 'o';
  const normalizedRefnos = refnos
    .map((r) => normalizeRefnoKey(String(r ?? '')))
    .filter((r) => !!r);
  const normalizedForceReload = forceReloadSet
    ? new Set(Array.from(forceReloadSet).map((r) => normalizeRefnoKey(String(r ?? ''))).filter((r) => !!r))
    : null;
  const replaceExistingObjects = options.replaceExistingObjects === true;
  const forceRefreshGeometries = options.forceRefreshGeometries === true;

  const toLoad = Array.from(new Set(normalizedRefnos))
    .filter((r) => (normalizedForceReload && normalizedForceReload.has(r)) || !cache.loadedRefnos.has(r));
  if (toLoad.length === 0) {
    return {
      loadedRefnos: 0,
      skippedRefnos: refnos.length,
      loadedObjects: 0,
      missingRefnos: [],
      missingBreakdown: createEmptyMissingBreakdown(),
      sceneBoundingBox: dtxLayer.getBoundingBox(),
    };
  }

  // 叫停：对象开始往图层里加之前的每一步之后都看一眼；收手时什么都没加、什么都没记
  const signal = options.signal;
  const cancelledResult = () => ({
    loadedRefnos: 0,
    skippedRefnos: 0,
    loadedObjects: 0,
    missingRefnos: [],
    missingBreakdown: createEmptyMissingBreakdown(),
    sceneBoundingBox: dtxLayer.getBoundingBox(),
    cancelled: true,
    loadedRefnoKeys: [],
  });
  if (signal?.aborted) return cancelledResult();

  const displayConfig = await loadModelDisplayConfig();
  if (signal?.aborted) return cancelledResult();
  const hiddenNouns = buildHiddenNounSet(displayConfig);
  const hiddenRefnos = buildHiddenRefnoSet(displayConfig);

  const { currentTheme } = useDisplayThemeStore();
  const currentLoadTheme: DisplayTheme = currentTheme.value;

  // 实例表：调用方自带的优先，否则经数据源端口向 gen-model-v1 取（ensure → records）
  let index: Map<string, InstanceEntry[]>;

  if (options.instanceEntriesByRefno) {
    index = options.instanceEntriesByRefno;
  } else {
    index = await getModelSource().records.instanceEntriesByRefnos(dbno, toLoad, {
      debug,
      forceRefresh: normalizedForceReload !== null,
      includeOwnedTubings: options.includeOwnedTubings,
      expectedRootRefno: options.expectedRootRefno,
    });
    if (debug) console.log('[dtx][instances] using gen-model-v1', { dbno, refnos: toLoad.length, indexSize: index.size });
    if (signal?.aborted) return cancelledResult();
  }

  const sourceStamp: DtxLoadSourceStamp = {
    dataSource: 'gen-model-v1',
    modelSnapshotId: null,
    generatedAt: null,
    loadedAt: Date.now(),
  };

  let loadedObjects = 0;
  let invalidTubiObjects = 0;
  const missingRefnos: string[] = [];
  const noGeoRowsRefnos = new Set<string>();
  const mesh404Refnos = new Set<string>();
  const mesh404GeoHashes = new Set<string>();

  // 预取本次需要的所有几何体（并发 + 去重），避免在实例循环中串行 await
  const neededGeoHashes = new Set<string>();
  const geoHashToRefnos = new Map<string, Set<string>>();
  for (const refno of toLoad) {
    // 隐藏 refno：不预取几何体，也不参与“缺失 mesh -> 触发生成”逻辑。
    if (hiddenRefnos.has(refno)) continue;
    const insts = index.get(refno) || [];
    for (const inst of insts) {
      const geoHash = String((inst as any).geo_hash || '');
      if (!geoHash) continue;
      neededGeoHashes.add(geoHash);
      let set = geoHashToRefnos.get(geoHash);
      if (!set) {
        set = new Set<string>();
        geoHashToRefnos.set(geoHash, set);
      }
      set.add(refno);
    }
  }
  const missingGeoHashes = await ensureGeometriesForGeoHashes(dtxLayer, dbno, Array.from(neededGeoHashes), lodAssetKey, debug, {
    concurrency: 8,
    forceRetryNotFound: normalizedForceReload !== null || options.isolated === true,
    forceRefresh: forceRefreshGeometries,
    collectAllFailures: replaceExistingObjects || options.isolated === true,
    signal,
    onProgress: options.onMeshProgress,
  });
  // 取网格的时候被叫停：取到的留在图层里（下次不用再取），对象不加
  if (signal?.aborted) return cancelledResult();
  if (missingGeoHashes.length > 0) {
    const extraMissing = new Set<string>();
    for (const gh of missingGeoHashes) {
      mesh404GeoHashes.add(gh);
      const owners = geoHashToRefnos.get(gh);
      if (!owners) continue;
      for (const r of owners) extraMissing.add(r);
    }
    if (extraMissing.size > 0) {
      // 将“mesh 404”映射为“缺失 refno”，交由上层触发 SSE 生成并 forceReload。
      const existing = new Set<string>(missingRefnos);
      for (const r of extraMissing) {
        mesh404Refnos.add(r);
        if (!existing.has(r)) {
          missingRefnos.push(r);
          existing.add(r);
        }
      }
    }
  }

  // 替换必须等实例与几何全部取得后才隐藏旧对象；刷新失败时保留旧环境。
  if (replaceExistingObjects && missingGeoHashes.length > 0) {
    throw new Error(`替换模型所需几何不完整: ${missingGeoHashes.join(', ')}`);
  }
  const replacementSnapshot = replaceExistingObjects
    ? {
      objectCount: dtxLayer.getAllObjectIds().length,
      visibility: new Map(
        dtxLayer.getAllObjectIds().map((objectId) => [objectId, dtxLayer.isObjectVisible(objectId)]),
      ),
      objectCounter: cache.objectCounter,
      refnoToObjectIds: new Map(
        [...cache.refnoToObjectIds].map(([refno, objectIds]) => [refno, [...objectIds]]),
      ),
      objectIdToRefno: new Map(cache.objectIdToRefno),
      objectIdToSpecValue: new Map(cache.objectIdToSpecValue),
      objectIdToInstanceSig: new Map(cache.objectIdToInstanceSig),
      objectIdToMatrix: new Map(
        [...cache.objectIdToMatrix].map(([objectId, elements]) => [objectId, [...elements]]),
      ),
      refnoTransform: new Map(
        [...cache.refnoTransform].map(([refno, transform]) => [refno, [...transform]]),
      ),
      refnoToNoun: new Map(cache.refnoToNoun),
      refnoToOwnerNoun: new Map(cache.refnoToOwnerNoun),
      refnoToOwnerRefno: new Map(cache.refnoToOwnerRefno),
      refnoToSpecValue: new Map(cache.refnoToSpecValue),
      loadedRefnos: new Set(cache.loadedRefnos),
      invalidTubiObjectIds: new Set(cache.invalidTubiObjectIds),
      tubiObjectIds: new Set(cache.tubiObjectIds),
      tubeObjectIdByKey: new Map(cache.tubeObjectIdByKey),
      objectIdToTubeKey: new Map(cache.objectIdToTubeKey),
      refnoLoadSource: new Map(cache.refnoLoadSource),
    }
    : null;
  /** 整套替换时退场的旧对象：新对象都加上、重编过了之后从图层里拿掉（见下） */
  const replacedObjectIds: string[] = [];
  /** 这一次新装进来的构件键（含对象被挂到名下的属主） */
  const newlyLoadedKeys = new Set<string>();
  const markLoaded = (key: string): void => {
    if (!cache.loadedRefnos.has(key)) newlyLoadedKeys.add(key);
    cache.loadedRefnos.add(key);
  };
  /** 本次重载已写入最新变换的键（跨属主映射如 TUBI → BRAN 时也刷新旧变换，但不被同批后续实例覆盖首条） */
  const refreshedTransformKeys = new Set<string>();
  if (replaceExistingObjects) {
    // 隔离层每次新建索引，不能从这份空索引找旧对象。前缀标识整个单元或版本侧，
    // 还要撤掉新版本已不存在的构件。追加期间 ID 必须与旧对象互异，否则回滚也找不回旧槽。
    if (options.isolated && options.objectIdPrefix) {
      for (const objectId of dtxLayer.getAllObjectIds()) {
        if (!objectId.startsWith(`${objectIdPrefix}:`)) continue;
        replacedObjectIds.push(objectId);
        const suffix = Number(objectId.slice(objectId.lastIndexOf(':') + 1));
        if (Number.isSafeInteger(suffix)) cache.objectCounter = Math.max(cache.objectCounter, suffix + 1);
      }
      dtxLayer.setObjectsVisible(replacedObjectIds, false);
    }
    for (const refno of toLoad) {
      const previousObjectIds = cache.refnoToObjectIds.get(refno) ?? [];
      if (previousObjectIds.length > 0) {
        dtxLayer.setObjectsVisible(previousObjectIds, false);
        replacedObjectIds.push(...previousObjectIds);
      }
      // 旧对象退场，它们的直段身份键一起收掉（新对象登记时再建）
      for (const objectId of previousObjectIds) {
        const key = cache.objectIdToTubeKey.get(objectId);
        if (key === undefined) continue;
        cache.objectIdToTubeKey.delete(objectId);
        if (cache.tubeObjectIdByKey.get(key) === objectId) cache.tubeObjectIdByKey.delete(key);
      }
      cache.refnoToObjectIds.set(refno, []);
      cache.loadedRefnos.delete(refno);
      cache.refnoLoadSource.delete(refno);
      cache.refnoTransform.delete(refno);
    }
  }

  try {
    for (const refnoKey of toLoad) {
      if (hiddenRefnos.has(refnoKey)) {
        markLoaded(refnoKey);
        cache.refnoLoadSource.set(refnoKey, sourceStamp);
        cache.refnoToObjectIds.set(refnoKey, []);
        continue;
      }

      const insts = index.get(refnoKey) || [];
      if (insts.length === 0) {
        noGeoRowsRefnos.add(refnoKey);
        if (!missingRefnos.includes(refnoKey)) missingRefnos.push(refnoKey);
        continue;
      }

      const bucketHasOwnGeometry = insts.some((inst) => {
        const geoHash = String((inst as any).geo_hash || '');
        if (!geoHash) return false;
        const actualRefnoKey = normalizeRefnoKey(String((inst as any).uniforms?.refno || refnoKey));
        const noun = normalizeNounKey((inst as any).uniforms?.noun || (inst as any)._noun || '');
        return actualRefnoKey === refnoKey && noun !== 'TUBI';
      });

      const objectIdsByMappedRefno = new Map<string, string[]>();
      let refnoNoun = '';

      for (const inst of insts) {
        const geoHash = String((inst as any).geo_hash || '');
        if (!geoHash) continue;

        // 检查 matrix 数据是否有效（跳过包含 null 的数据）
        const matrixData = (inst as any).matrix;
        if (!matrixData || !Array.isArray(matrixData) || matrixData.length !== 16) {
          continue;
        }
        // 检查 matrix 数组中是否包含 null 或 undefined
        if (matrixData.some((v: any) => v === null || v === undefined || typeof v !== 'number')) {
          continue;
        }
        const matrix = new Matrix4().fromArray(matrixData);

        const noun = normalizeNounKey((inst as any).uniforms?.noun || (inst as any)._noun || '');
        const specValue = parseSpecValue((inst as any).uniforms?.spec_value);
        const actualRefnoKey = normalizeRefnoKey(String((inst as any).uniforms?.refno || refnoKey)) || refnoKey;
        if (noun && !refnoNoun) {
          refnoNoun = noun;
        }
        if (noun && hiddenNouns.has(noun)) {
          continue;
        }
        const ownerRefFromUniforms = normalizeRefnoKey(String((inst as any).uniforms?.owner_refno || ''));

        // 某些 fitting（如 ELBO）自身已有几何时，还会混入同 refno 的 TUBI。
        // 若直接挂在 fitting 下，选择/高亮会连带直管；若直接丢弃，BRAN 只剩 fittings 变成碎点。
        // 有独立 BRAN/HANG owner 时：保留绘制，但把 object 挂到 owner_refno。
        // 无独立 owner 时：保持旧行为跳过，避免污染 fitting 选择。
        if (bucketHasOwnGeometry && noun === 'TUBI' && actualRefnoKey === refnoKey) {
          if (!ownerRefFromUniforms || ownerRefFromUniforms === actualRefnoKey) {
            continue;
          }
        }

        const instOwnerNoun = (() => {
          const raw = normalizeNounKey((inst as any).uniforms?.owner_noun || '');
          if (raw) return raw;
          // TUBI 只可能属于 BRAN/HANG，从已加载 cache 推断或 fallback 为 BRAN
          if (noun === 'TUBI') {
            return (ownerRefFromUniforms && cache.refnoToNoun.get(ownerRefFromUniforms)) || 'BRAN';
          }
          return raw;
        })();
        // 无效直管（gen-model is_invalid_tubi）画告警色实体，其余照主题走；隐藏规则两边一样
        const invalidTubi = (inst as any).uniforms?.is_invalid_tubi === true;
        const resolved = invalidTubi
          ? resolveInvalidTubiMaterial(displayConfig, refnoKey)
          : resolveMaterialWithTheme(displayConfig, refnoKey, noun, instOwnerNoun, currentLoadTheme, specValue);
        if (resolved.hidden) {
          continue;
        }

        const mappedRefnoKey = (() => {
          if (
            bucketHasOwnGeometry
          && noun === 'TUBI'
          && actualRefnoKey === refnoKey
          && ownerRefFromUniforms
          && ownerRefFromUniforms !== actualRefnoKey
          ) {
            return ownerRefFromUniforms;
          }
          if (bucketHasOwnGeometry && actualRefnoKey !== refnoKey) {
            return actualRefnoKey;
          }
          return refnoKey;
        })();
        const objectId = `${objectIdPrefix}:${mappedRefnoKey}:${cache.objectCounter++}`;

        // 获取预计算的 AABB（如果 instances.json 中提供了）
        const precomputedAabb = (inst as any).aabb ?? null;

        dtxLayer.addObject(
          objectId,
          geoHash,
          matrix,
          resolved.color,
          {
            metalness: resolved.metalness,
            roughness: resolved.roughness,
            opacity: resolved.opacity,
          },
          precomputedAabb // 传递预计算的 AABB
        );

        const mappedObjectIds = objectIdsByMappedRefno.get(mappedRefnoKey) ?? [];
        mappedObjectIds.push(objectId);
        objectIdsByMappedRefno.set(mappedRefnoKey, mappedObjectIds);
        cache.objectIdToRefno.set(objectId, mappedRefnoKey);
        cache.objectIdToSpecValue.set(objectId, specValue);
        cache.objectIdToInstanceSig.set(objectId, formatDtxInstanceSignature(geoHash, matrix.elements));
        cache.objectIdToMatrix.set(objectId, matrix.toArray());
        if (invalidTubi) {
          cache.invalidTubiObjectIds.add(objectId);
          invalidTubiObjects++;
        }
        if (noun === 'TUBI' || (inst as any).uniforms?.is_tubi === true) {
          cache.tubiObjectIds.add(objectId);
          // 直段身份（服务端 T2 起 `model/records` 记录一级的 tube，经 instanceMapping 折进 uniforms.tube）：
          // 键 = tubeKey(容器 BRAN = 记录的 refno, from, to, ordinal)，与房间层级树 tubes=1 的直段行同一个键（逐段眼睛，T4）。
          const tubeIdentity = (inst as any).uniforms?.tube as { ordinal?: unknown; from?: unknown; to?: unknown } | undefined;
          if (
            tubeIdentity
            && typeof tubeIdentity.from === 'string' && tubeIdentity.from
            && typeof tubeIdentity.to === 'string' && tubeIdentity.to
            && Number.isInteger(tubeIdentity.ordinal)
          ) {
            const key = tubeKey(actualRefnoKey, {
              from: normalizeRefnoKey(tubeIdentity.from) || tubeIdentity.from,
              to: normalizeRefnoKey(tubeIdentity.to) || tubeIdentity.to,
              ordinal: tubeIdentity.ordinal as number,
            });
            cache.tubeObjectIdByKey.set(key, objectId);
            cache.objectIdToTubeKey.set(objectId, key);
          }
        }
        loadedObjects++;

        const refnoTransform = (inst as any).refno_transform;
        if (Array.isArray(refnoTransform) && refnoTransform.length === 16) {
        // 检查 refnoTransform 数组中是否包含 null 或 undefined
          const hasInvalidValue = refnoTransform.some((v: any) => v === null || v === undefined || typeof v !== 'number');
          if (!hasInvalidValue && (!cache.refnoTransform.has(mappedRefnoKey) || (replaceExistingObjects && !refreshedTransformKeys.has(mappedRefnoKey)))) {
            cache.refnoTransform.set(mappedRefnoKey, refnoTransform as number[]);
            refreshedTransformKeys.add(mappedRefnoKey);
          }
        }
        if (noun && !cache.refnoToNoun.has(mappedRefnoKey)) {
          cache.refnoToNoun.set(mappedRefnoKey, noun);
        }
        if (instOwnerNoun && !cache.refnoToOwnerNoun.has(mappedRefnoKey)) {
          cache.refnoToOwnerNoun.set(mappedRefnoKey, instOwnerNoun);
        }
        const ownerRef = normalizeRefnoKey(String((inst as any).uniforms?.owner_refno || ''));
        if (ownerRef && !cache.refnoToOwnerRefno.has(mappedRefnoKey)) {
          cache.refnoToOwnerRefno.set(mappedRefnoKey, ownerRef);
        }
        if (!cache.refnoToSpecValue.has(mappedRefnoKey)) {
          cache.refnoToSpecValue.set(mappedRefnoKey, specValue);
        }
        markLoaded(mappedRefnoKey);
        cache.refnoLoadSource.set(mappedRefnoKey, sourceStamp);
      }

      for (const [mappedRefnoKey, objectIds] of objectIdsByMappedRefno.entries()) {
        if (objectIds.length === 0) continue;
        const existingObjectIds = cache.refnoToObjectIds.get(mappedRefnoKey) ?? [];
        cache.refnoToObjectIds.set(mappedRefnoKey, [...existingObjectIds, ...objectIds]);
      }
      if (refnoNoun) {
        cache.refnoToNoun.set(refnoKey, refnoNoun);
      }
      const firstInst = insts[0];
      let ownerNoun = normalizeNounKey((firstInst as any)?.uniforms?.owner_noun || '');
      const ownerRef = normalizeRefnoKey(String((firstInst as any)?.uniforms?.owner_refno || ''));
      // TUBI 一定属于 BRAN/HANG，从 cache 推断或 fallback 为 BRAN
      if (!ownerNoun && refnoNoun === 'TUBI') {
        ownerNoun = (ownerRef && cache.refnoToNoun.get(ownerRef)) || 'BRAN';
      }
      if (ownerNoun && !cache.refnoToOwnerNoun.has(refnoKey)) {
        cache.refnoToOwnerNoun.set(refnoKey, ownerNoun);
      }
      if (ownerRef && !cache.refnoToOwnerRefno.has(refnoKey)) {
        cache.refnoToOwnerRefno.set(refnoKey, ownerRef);
      }
      const rawSpecValue = (firstInst as any)?.uniforms?.spec_value;
      const firstSpecValue = parseSpecValue(rawSpecValue);
      if (!cache.refnoToSpecValue.has(refnoKey)) {
        cache.refnoToSpecValue.set(refnoKey, firstSpecValue);
      }
      markLoaded(refnoKey);
      cache.refnoLoadSource.set(refnoKey, sourceStamp);
    }

    // 增量追加后重建 GPU 资源（1000 objects 级别可接受）
    if (loadedObjects > 0 && options.recompile !== false) {
      dtxLayer.recompile();
      scheduleLod1Backfill(dtxLayer);
    }
  } catch (error) {
    if (replacementSnapshot) {
      try {
        dtxLayer.rollbackObjectsAddedAfter(replacementSnapshot.objectCount);
      } catch (rollbackError) {
        if (debug) console.warn('[dtx][instances] rollback appended objects failed', rollbackError);
      }
      for (const [objectId, visible] of replacementSnapshot.visibility) {
        dtxLayer.setObjectVisible(objectId, visible);
      }
      cache.objectCounter = replacementSnapshot.objectCounter;
      cache.refnoToObjectIds = replacementSnapshot.refnoToObjectIds;
      cache.objectIdToRefno = replacementSnapshot.objectIdToRefno;
      cache.objectIdToSpecValue = replacementSnapshot.objectIdToSpecValue;
      cache.objectIdToInstanceSig = replacementSnapshot.objectIdToInstanceSig;
      cache.objectIdToMatrix = replacementSnapshot.objectIdToMatrix;
      cache.refnoTransform = replacementSnapshot.refnoTransform;
      cache.refnoToNoun = replacementSnapshot.refnoToNoun;
      cache.refnoToOwnerNoun = replacementSnapshot.refnoToOwnerNoun;
      cache.refnoToOwnerRefno = replacementSnapshot.refnoToOwnerRefno;
      cache.refnoToSpecValue = replacementSnapshot.refnoToSpecValue;
      cache.loadedRefnos = replacementSnapshot.loadedRefnos;
      cache.invalidTubiObjectIds = replacementSnapshot.invalidTubiObjectIds;
      cache.tubiObjectIds = replacementSnapshot.tubiObjectIds;
      cache.tubeObjectIdByKey = replacementSnapshot.tubeObjectIdByKey;
      cache.objectIdToTubeKey = replacementSnapshot.objectIdToTubeKey;
      cache.refnoLoadSource = replacementSnapshot.refnoLoadSource;
      try {
        dtxLayer.recompile();
      } catch {
        // 保留原异常；旧对象显隐与索引已恢复。
      }
    }
    throw error;
  }

  // 整套替换：新对象已经加上、重编也过了（上面出错的话已经回滚成旧的那一套），这时候才把退场的旧对象真的从图层里
  // 拿掉（2026-11-11）。原来只是隐藏，同一个节点每重载一次对象槽就多出一份。拿掉之后对象下标往前挪，要再重编一次——
  // 放在回滚保护之外：旧对象拿掉之后就回不到旧快照了，所以先确认新的那一套立得住。
  if (replacedObjectIds.length > 0) {
    for (const objectId of replacedObjectIds) {
      cache.objectIdToRefno.delete(objectId);
      cache.objectIdToSpecValue.delete(objectId);
      cache.objectIdToInstanceSig.delete(objectId);
      cache.objectIdToMatrix.delete(objectId);
      cache.invalidTubiObjectIds.delete(objectId);
      cache.tubiObjectIds.delete(objectId);
    }
    if (dtxLayer.removeObjects(replacedObjectIds) > 0) {
      dtxLayer.recompile();
      scheduleLod1Backfill(dtxLayer);
    }
  }

  // 一批实例装完（含 replaceExistingObjects 的版本切换重载）→ 运行时索引修订 +1，
  // 批注关联解析等消费方据此重算；抛错路径不 bump（索引已回滚到旧快照）。
  // 版本对比的隔离图层（`isolated`）装进的是另一张独立索引，主模型没变，不该让批注重解析一遍。
  if (toLoad.length > 0 && options.isolated !== true) bumpDtxLoaderRevision();

  return {
    loadedRefnos: toLoad.length,
    skippedRefnos: refnos.length - toLoad.length,
    loadedObjects,
    invalidTubiObjects,
    missingRefnos,
    missingBreakdown: {
      noGeoRowsRefnos: Array.from(noGeoRowsRefnos),
      mesh404Refnos: Array.from(mesh404Refnos),
      mesh404GeoHashes: Array.from(mesh404GeoHashes),
    },
    sceneBoundingBox: dtxLayer.getBoundingBox(),
    loadedRefnoKeys: Array.from(newlyLoadedKeys),
  };
}
