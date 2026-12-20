import { Box3, Color, Vector3, type Scene } from 'three';

import {
  clampCivilTranslucentOpacity,
  DEFAULT_CIVIL_TRANSLUCENCY_CONFIG,
  isCivilTranslucentElement,
  resolveCivilTranslucentRoles,
  resolveEffectiveDtxOpacity,
  type CivilTranslucencyConfig,
  type CivilTranslucentRole,
} from './civilTranslucency';
import { CivilTranslucencyOverlay } from './CivilTranslucencyOverlay';

import type { DTXLayer, DTXSelectionController } from '@/utils/three/dtx';
import type { DtxViewer } from '@/viewer/dtx/DtxViewer';

import { tryGetDbnumByRefno } from '@/composables/useDbMetaInfo';
import {
  clearDtxTubeSegmentOverrides,
  findNounByRefnoAcrossAllDbnos,
  findOwnerNounByRefnoAcrossAllDbnos,
  hasDtxDbnoCache,
  listLoadedRefnosMatchingAcrossAllDbnos,
  markDtxTubeSegmentsHidden,
  resolveDtxObjectIdsByRefno,
  resolveDtxObjectIdsByUnitRefno,
  resolveDtxRefnosByUnitRefno,
  resolveDtxTubeObjectIdsByKeys,
  listDtxTubeObjects,
} from '@/composables/useDbnoInstancesDtxLoader';
import { toRefnoKey } from '@/utils/refnoKey';

export type Aabb6 = [number, number, number, number, number, number]
export type FlyToSegmentPoints = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
]

function aabbFromBox3(box: Box3): Aabb6 {
  return [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z];
}

/** 把目标投到左侧浮窗以外的视区中心。两端等量平移，保持原来的视角与缩放。 */
export function applyLeftViewportInset(
  position: Vector3,
  target: Vector3,
  camera: DtxViewer['camera'],
  heightPx: number,
  insetPx: number,
): void {
  if (!(insetPx > 0 && heightPx > 0)) return;
  const direction = target.clone().sub(position);
  const halfHeight = direction.length() * Math.tan(camera.getEffectiveFOV() * Math.PI / 360);
  const offset = direction.cross(camera.up).normalize().multiplyScalar(-halfHeight * insetPx / heightPx);
  position.add(offset);
  target.add(offset);
}

export function computeFlyToPositionFromAabb(
  aabb: Aabb6,
  segmentPoints?: FlyToSegmentPoints | null,
): { position: Vector3; target: Vector3 } {
  const [xmin, ymin, zmin, xmax, ymax, zmax] = aabb;
  const center = new Vector3((xmin + xmax) / 2, (ymin + ymax) / 2, (zmin + zmax) / 2);
  const dx = xmax - xmin;
  const dy = ymax - ymin;
  const dz = zmax - zmin;
  const maxDim = Math.max(dx, dy, dz);
  const distance = Math.max(maxDim * 2.5, 5);
  // 若提供了净距线段两端点且水平投影长度有效，沿垂直于线段的水平正交方向放置相机，避免视线与连线共线导致透视压扁
  if (segmentPoints) {
    const [p0, p1] = segmentPoints;
    const segX = p1[0] - p0[0];
    const segZ = p1[2] - p0[2];
    const horizLen = Math.hypot(segX, segZ);
    if (Number.isFinite(horizLen) && horizLen > 1e-3) {
      const nx = -segZ / horizLen;
      const nz = segX / horizLen;
      // 保持正交法向朝向 +X/+Z 半空间，避免相邻管对定位视角 180° 翻转
      const sign = nx + nz < 0 ? -1 : 1;
      const position = new Vector3(
        center.x + distance * 0.95 * nx * sign,
        center.y + distance * 0.55,
        center.z + distance * 0.95 * nz * sign,
      );
      return { position, target: center };
    }
  }
  const position = new Vector3(center.x + distance * 0.8, center.y + distance * 0.6, center.z + distance * 0.8);
  return { position, target: center };
}

export type CivilElementMeta = {
  noun: string | null;
  ownerNoun: string | null;
};

export type CivilTranslucencySnapshot = {
  config: CivilTranslucencyConfig;
  activeObjectCount: number;
  activeObjectIds: string[];
  selectedCount: number;
  globalCount: number;
};

function parseRefnoFromObjectId(objectId: string): string {
  if (objectId.startsWith('o:')) {
    const parts = objectId.split(':');
    const raw = parts.length >= 3 ? String(parts[1] ?? '').trim() : '';
    if (raw) return raw;
  }
  return objectId;
}

function matricesEqual16(a: Float64Array, b: readonly number[]): boolean {
  for (let i = 0; i < 16; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

type CompatObjectState = {
  id: string
  visible: boolean
  selected: boolean
  xrayed: boolean
  aabb?: Aabb6
}

export class DtxCompatScene {
  readonly objects: Record<string, CompatObjectState> = {};
  readonly camera = {
    perspective: {
      near: 0.1,
      far: 1_000_000,
    },
  };

  private _dtxLayer: DTXLayer;
  private _selection: DTXSelectionController | null;
  private _onDirty: (() => void) | null;

  private readonly pipeTints = new Map<string, { object: object; color: Color }>();
  private _fallbackRefnoToObjectIds: Map<string, string[]> | null = null;
  private _fallbackIndexObjectCount = 0;
  /** 兜底索引建到的最后一个对象：图层里对象被拿掉过（重载 / 加载中叫停）就对不上，索引整个重建 */
  private _fallbackIndexLastObjectId: string | null = null;
  private _baseOpacityByObjectId = new Map<string, number>();
  private _appliedOpacityByObjectId = new Map<string, number>();
  private _xrayDimOpacity = 0.2;
  private _routeOpacity = 0.2;
  private _clearanceTargets = new Map<string, 'wall' | 'slab' | 'frame'>();
  private _focusKeepRefnos = new Set<string>();
  private _focusDimOpacity = 0.2;
  private _autoFocusTransparencyEnabled = false;
  private _focusSyncRafId: number | null = null;
  private _measurementXraySeedRefnos: string[] | null = null;
  private _measurementXrayKeepRefnos: Set<string> | null = null;
  private _measurementXrayDimOpacity = 0.2;

  private _resolveCivilElementMeta: (refno: string) => CivilElementMeta;
  private _listLoadedCivilRefnos: () => string[];
  private _civilConfig: CivilTranslucencyConfig = { ...DEFAULT_CIVIL_TRANSLUCENCY_CONFIG };
  private _civilActiveRolesByObjectId = new Map<string, CivilTranslucentRole>();
  private _civilOverlay: CivilTranslucencyOverlay | null = null;
  private _civilOverlayVisible = true;
  private _civilOverlayRevision = 0;
  private _lastSyncedVisibilityRevision = -1;
  private _lastSyncedGlobalMatrix = new Float64Array(16);

  constructor(options: {
    dtxLayer: DTXLayer
    selection?: DTXSelectionController | null
    onDirty?: (() => void) | null
    threeScene?: Scene | null
    resolveCivilElementMeta?: (refno: string) => CivilElementMeta
    listLoadedCivilRefnos?: () => string[]
  }) {
    this._dtxLayer = options.dtxLayer;
    this._selection = options.selection ?? null;
    this._onDirty = options.onDirty ?? null;
    this._resolveCivilElementMeta = options.resolveCivilElementMeta ?? ((refno) => ({
      noun: findNounByRefnoAcrossAllDbnos(refno),
      ownerNoun: findOwnerNounByRefnoAcrossAllDbnos(refno),
    }));
    this._listLoadedCivilRefnos = options.listLoadedCivilRefnos ?? (() => (
      listLoadedRefnosMatchingAcrossAllDbnos((meta) => isCivilTranslucentElement(meta))
    ));
    if (options.threeScene) {
      this._civilOverlay = new CivilTranslucencyOverlay(this._civilConfig.opacity);
      this._civilOverlay.attach(options.threeScene, this._dtxLayer.getGlobalModelMatrix());
    }
  }

  get objectIds(): string[] {
    return Object.keys(this.objects);
  }

  /** Only tint resolved, loaded pipe objects. A review or later user override always wins. */
  setPipeFocus(
    subject: string | null, siblings: readonly string[] = [], nodes?: readonly string[], members: readonly string[] = [],
  ): boolean {
    const layer = this._dtxLayer;
    const targets = new Set<string>();
    if (subject) {
      if (nodes) {
        for (const ref of nodes) for (const id of this._getDtxObjectIds(ref)) targets.add(id);
      } else {
        for (const id of this._getDtxSubtreeObjectIds(subject)) targets.add(id);
        for (const ref of members) for (const id of this._getDtxObjectIds(ref)) targets.add(id);
      }
    }
    const active = new Color(nodes ? '#007076' : '#008e96');
    const muted = new Color('#c6d1db');
    const desired = new Map<string, Color>();
    if (targets.size) {
      for (const ref of siblings) {
        for (const id of this._getDtxSubtreeObjectIds(ref)) desired.set(id, muted);
      }
      for (const id of targets) desired.set(id, active);
    }
    let changed = false;
    for (const [id, tint] of this.pipeTints) {
      const obj = layer.getObject(id);
      const owns = obj && obj === tint.object && obj.hasColorOverride && obj.colorOverride.equals(tint.color);
      if (owns && desired.get(id)?.equals(tint.color) && obj.visible && !obj.selected && !obj.highlighted) continue;
      if (owns) {
        layer.resetObjectColor(id);
        changed = true;
      }
      this.pipeTints.delete(id);
    }
    for (const [id, color] of desired) {
      const obj = layer.getObject(id);
      if (!obj?.visible || obj.selected || obj.highlighted || obj.hasColorOverride) continue;
      layer.setObjectColor(id, color);
      this.pipeTints.set(id, { object: obj, color });
      changed = true;
    }
    if (changed) this._onDirty?.();
    for (const id of targets) {
      if (this.pipeTints.get(id)?.color.equals(active)) return true;
    }
    return false;
  }

  getLoadedRefnos(): string[] {
    const loaded = new Set<string>();
    for (const objectId of this._dtxLayer.getAllObjectIds()) {
      if (typeof objectId !== 'string' || !objectId) continue;
      if (objectId.startsWith('o:')) {
        const parts = objectId.split(':');
        const refno = parts.length >= 3 ? String(parts[1] ?? '').trim() : '';
        if (!refno) continue;
        loaded.add(refno);
        continue;
      }
      loaded.add(objectId);
    }
    return Array.from(loaded);
  }

  get selectedObjectIds(): string[] {
    const out: string[] = [];
    for (const [id, obj] of Object.entries(this.objects)) {
      if (obj.selected) out.push(id);
    }
    return out;
  }

  ensureRefnos(refnos: string[], options?: { computeAabb?: boolean }): void {
    const computeAabb = options?.computeAabb !== false;
    for (const id of refnos) {
      if (!id) continue;
      if (!this.objects[id]) {
        this.objects[id] = { id, visible: true, selected: false, xrayed: false };
      }
      if (computeAabb) {
        const aabb = this._computeRefnoAabb(id);
        if (aabb) {
          this.objects[id]!.aabb = aabb;
        }
      }
    }
  }

  /**
   * 获取 refno 对应的 DTX objectIds（如果未加载则为空）
   */
  private _getDtxObjectIds(refno: string): string[] {
    const normalized = toRefnoKey(refno);
    if (this._dtxLayer.hasObject(normalized)) {
      return [normalized];
    }
    // 仅对 refno-like 的对象尝试解析 dbno；避免把树节点/非 refno id 当作 refno 处理。
    if (!/^\d+_/.test(normalized)) return [];
    const dbno = tryGetDbnumByRefno(normalized);
    if (!dbno) {
      return this._getObjectIdsFromLoadedIndex(normalized);
    }
    const ids = resolveDtxObjectIdsByRefno(dbno, normalized);
    if (ids.length > 0) return ids;

    // 若运行时 cache 存在（即与 loader 同一模块实例），则 resolve 为空意味着该 refno 没有加载任何 objectIds，
    // 不应触发兜底“全量扫描所有 objectIds”（否则点击叶子节点/未加载节点也会卡死）。
    // 兜底扫描只用于 DEV/HMR 下模块实例隔离导致 cachesByDbno 不可见的极端情况。
    if (hasDtxDbnoCache(dbno)) {
      return [];
    }

    // 兜底：避免开发环境下模块实例隔离/缓存不同步导致 resolve 失效
    // objectId 命名规则：o:<refno>:<n>
    return this._getObjectIdsFromLoadedIndex(normalized);
  }

  private _getObjectIdsFromLoadedIndex(refno: string): string[] {
    const objectCount = this._dtxLayer.objectCount;
    if (!this._fallbackRefnoToObjectIds) {
      this._fallbackRefnoToObjectIds = new Map<string, string[]>();
      this._fallbackIndexObjectCount = 0;
    }

    // 增量构建已加载 objectId 的 refno 索引，缺少 db_meta 时也能完成选中/定位。
    // 增量只在「对象只增不减」时成立。图层现在会真的拿掉对象（2026-11-11：重载换下来的旧对象、加载中叫停收回去的），
    // 拿掉之后后面的对象往前挪：上次建到的那个位置上不再是同一个对象，就整个重建。
    const lastIndexedId = this._fallbackIndexObjectCount > 0 && typeof this._dtxLayer.getObjectIdByIndex === 'function'
      ? this._dtxLayer.getObjectIdByIndex(this._fallbackIndexObjectCount - 1)
      : this._fallbackIndexLastObjectId;
    if (objectCount < this._fallbackIndexObjectCount || lastIndexedId !== this._fallbackIndexLastObjectId) {
      this._fallbackRefnoToObjectIds.clear();
      this._fallbackIndexObjectCount = 0;
      this._fallbackIndexLastObjectId = null;
    }
    if (this._fallbackIndexObjectCount !== objectCount) {
      const all = this._dtxLayer.getAllObjectIds();
      if (Array.isArray(all)) {
        this._fallbackIndexLastObjectId = all.length > 0 && typeof all[all.length - 1] === 'string' ? all[all.length - 1]! : null;
        const start = Math.max(0, Math.min(this._fallbackIndexObjectCount, all.length));
        for (let i = start; i < all.length; i++) {
          const objectId = all[i];
          if (typeof objectId !== 'string') continue;
          if (!objectId.startsWith('o:')) continue;
          const parts = objectId.split(':');
          const normalizedRefno = parts.length >= 3 ? String(parts[1] ?? '') : '';
          if (!normalizedRefno) continue;
          const list = this._fallbackRefnoToObjectIds.get(normalizedRefno) || [];
          list.push(objectId);
          this._fallbackRefnoToObjectIds.set(normalizedRefno, list);
        }
      }
      this._fallbackIndexObjectCount = objectCount;
    }

    return this._fallbackRefnoToObjectIds.get(refno) ?? [];
  }

  private _computeRefnoAabb(refno: string): Aabb6 | null {
    const box = new Box3();
    const tmp = new Box3();
    let hasAny = false;

    const objectIds = this._getDtxObjectIds(refno);
    for (const objectId of objectIds) {
      const b = this._dtxLayer.getObjectBoundingBoxInto(objectId, tmp);
      if (!b || b.isEmpty()) continue;
      box.union(b);
      hasAny = true;
    }

    if (!hasAny || box.isEmpty()) return null;
    return aabbFromBox3(box);
  }

  private measurementRevision = 0;
  get measurementVisibilityRevision(): number {
    return this.measurementRevision;
  }

  private tubeVisibility?: { revision: number; count: number; values: Map<string, boolean> };

  /** 同一显隐版本仅在遇到直段时建立一次索引，重名段只要有一段可见就保留。 */
  private measurementSegmentVisible(key: string): boolean {
    const layer = this._dtxLayer;
    const ends = key.split('~').map(token => toRefnoKey(token));
    if (ends.length !== 2 || !ends.every(token => /^\d+_\d+$/.test(token))) return true;
    if (!this.tubeVisibility || this.tubeVisibility.revision !== layer.visibilityRevision
      || this.tubeVisibility.count !== layer.objectCount) {
      const values = new Map<string, boolean>();
      for (const { key: tube, objectId } of listDtxTubeObjects()) {
        const pair = tube.split('#')[1];
        if (!pair || !layer.hasObject(objectId)) continue;
        values.set(pair, !!values.get(pair) || layer.isObjectVisible(objectId));
      }
      this.tubeVisibility = { revision: layer.visibilityRevision, count: layer.objectCount, values };
    }
    const index = this.tubeVisibility.values;
    return index.get(ends.join('-')) ?? index.get(ends.reverse().join('-')) ?? true;
  }

  private readonly measurementFollowers = new Set<(visible: (key: string) => boolean) => void>();

  /** 临时预览不进入尺寸文档，与正式尺寸共用同一份模型可见性。 */
  followMeasurementVisibility(refs: readonly string[], update: (show: boolean) => void): () => void {
    const keys = [...new Set(refs.filter(Boolean))];
    if (!keys.length) return () => {};
    let previous: boolean | undefined;
    const listener = (visible: (key: string) => boolean) => {
      const show = keys.every(visible);
      if (show === previous) return;
      previous = show;
      update(show);
    };
    listener(key => this.isMeasurementRefVisible(key));
    this.measurementFollowers.add(listener);
    return () => this.measurementFollowers.delete(listener);
  }

  syncMeasurementFollowers(visible: (key: string) => boolean): void {
    for (const listener of this.measurementFollowers) listener(visible);
  }

  /** 只用显隐位判断。视锥、距离、透明度和未装载的构件不代表用户隐藏。 */
  isMeasurementRefVisible(raw: string): boolean {
    const layer = this._dtxLayer;
    if (typeof raw !== 'string') return true;
    const key = raw.trim();
    if (key.includes('~')) return this.measurementSegmentVisible(key);
    if (!key) return true;
    if (layer.hasObject(key)) return layer.isObjectVisible(key);
    if (/^\d+_\d+#[^#]+#\d+$/.test(key)) {
      const segment = this.isTubeSegmentVisible(key);
      if (segment !== null) return segment;
    }
    const picked = /^o:([^:]+):/.exec(key)?.[1] ?? /^ptset:([^#]+)/.exec(key)?.[1];
    const refno = toRefnoKey((picked ?? key).replace(/^=/, ''));
    if (!/^\d+_\d+$/.test(refno)) return true;
    const own = this._getDtxObjectIds(refno).filter(id => layer.hasObject(id));
    if (own.length) return own.some(id => layer.isObjectVisible(id));
    if (this.objects[refno]?.visible === false) return false;
    const members = this._getDtxSubtreeObjectIds(refno).filter(id => layer.hasObject(id));
    return !members.length || members.some(id => layer.isObjectVisible(id));
  }

  setObjectsVisible(refnos: string[], visible: boolean): void {
    this.measurementRevision++;
    this.ensureRefnos(refnos, { computeAabb: false });
    const objectIdsToApply = new Set<string>();
    for (const refno of refnos) {
      const st = this.objects[refno];
      if (st) st.visible = visible;

      const objectIds = this._getDtxObjectIds(refno);
      for (const objectId of objectIds) objectIdsToApply.add(objectId);
    }
    if (objectIdsToApply.size > 0) {
      this._dtxLayer.setObjectsVisible(Array.from(objectIdsToApply), visible);
    }
    // refno 级动作是权威：整条 BRAN 的对象都照它走了，名下直段的逐段隐藏（对象级覆盖）随之作废
    clearDtxTubeSegmentOverrides(refnos);
    if (objectIdsToApply.size > 0) {
      this._reconcileTransparencies({ objectIds: objectIdsToApply });
    }
    this._onDirty?.();
  }

  /**
   * 逐段眼睛（方案 B T4，plan `2026-09-21-room-tree-tube-segments-plan.md` §3.2 F5）：按直段身份键
   * `tubeKey(BRAN, {from, to, ordinal})` 显 / 隐**单个直管对象**。对象级、不进 `objects` 的 refno 状态表：
   * `setObjectsVisible(BRAN)` / 显隐回放一来整条 BRAN 照 refno 状态走、这层覆盖清空。没装进场景的键什么都不做，
   * 也不记（等装进来再点）。回真正作用到了的键。
   */
  setTubeSegmentsVisible(keys: string[], visible: boolean): string[] {
    const applied: string[] = [];
    for (const key of keys) {
      if (!key) continue;
      const [objectId] = resolveDtxTubeObjectIdsByKeys([key]);
      if (!objectId) continue;
      this._dtxLayer.setObjectVisible(objectId, visible);
      applied.push(key);
    }
    if (applied.length === 0) return applied;
    markDtxTubeSegmentsHidden(applied, !visible);
    this._onDirty?.();
    return applied;
  }

  /** 这一段直管在场景里是否可见；对象没装进来回 `null`。 */
  isTubeSegmentVisible(key: string): boolean | null {
    const [objectId] = resolveDtxTubeObjectIdsByKeys([key]);
    if (!objectId) return null;
    return this._dtxLayer.isObjectVisible(objectId);
  }

  /**
   * 按直段身份键选中 / 取消选中**单个直管对象**（按直段拾取的高亮）。与逐段眼睛一样是对象级、不进 `objects` 的 refno
   * 状态表——`selectedObjectIds` 里没有它，refno 级选中动作照旧作用于整条 BRAN。回真正作用到了的键。
   */
  setTubeSegmentsSelected(keys: string[], selected: boolean): string[] {
    const applied: string[] = [];
    const objectIds: string[] = [];
    if (!this._selection) return applied;
    for (const key of keys) {
      const [objectId] = key ? resolveDtxTubeObjectIdsByKeys([key]) : [];
      if (!objectId) continue;
      objectIds.push(objectId);
      applied.push(key);
    }
    if (objectIds.length === 0) return applied;
    // 一次一批：选中集把最近一批记作「当前元素」，逐段选会只剩最后一段是当前元素色
    if (selected) this._selection.select(objectIds, true);
    else this._selection.deselect(objectIds);
    this._onDirty?.();
    return applied;
  }

  /** 这一段直管对象的世界包围盒；没装进来回 `null`。 */
  getTubeSegmentAABB(key: string): Aabb6 | null {
    const [objectId] = key ? resolveDtxTubeObjectIdsByKeys([key]) : [];
    const box = objectId ? this._dtxLayer.getObjectBoundingBoxInto(objectId, new Box3()) : null;
    return box && !box.isEmpty() ? aabbFromBox3(box) : null;
  }

  setObjectsSelected(refnos: string[], selected: boolean): void {
    this.ensureRefnos(refnos, { computeAabb: false });
    let changed = false;
    for (const refno of refnos) {
      const st = this.objects[refno];
      if (st && st.selected !== selected) {
        st.selected = selected;
        changed = true;
      }

      if (!this._selection) continue;

      const objectIds = this._getDtxObjectIds(refno);
      if (objectIds.length === 0) continue;

      if (selected) {
        this._selection.select(objectIds, true);
      } else {
        this._selection.deselect(objectIds);
      }
    }
    if (!selected && this._selection && this.selectedObjectIds.length === 0) {
      this._selection.clearSelection();
    }
    if (changed) {
      this._reconcileTransparencies({ refnos });
      this.syncFocusTransparencyFromSelection();
    }
    this._onDirty?.();
  }

  /** 仅显式隔离影响自动检查的范围，选中时的自动淡化不改变范围。 */
  isolationRevision = 0;

  /**
   * XRayed：保持对象可见，仅降低透明度
   * - xrayed=true 视为半透明弱化
   * - xrayed=false 恢复原始透明度
   */
  setObjectsXRayed(refnos: string[], xrayed: boolean): void {
    this.ensureRefnos(refnos, { computeAabb: false });

    if (xrayed) {
      this._cancelFocusTransparencySync();
      this._focusKeepRefnos.clear();
    }

    for (const refno of refnos) {
      const st = this.objects[refno];
      if (st && st.xrayed !== xrayed) {
        st.xrayed = xrayed;
        this.isolationRevision++;
      }
    }

    if (this._hasXRayedObjects()) {
      this._reconcileTransparencies({ refnos });
      this._onDirty?.();
    } else if (this._measurementXrayKeepRefnos && this._measurementXrayKeepRefnos.size > 0) {
      this._flushFocusTransparencySync();
    } else if (this._autoFocusTransparencyEnabled && this.selectedObjectIds.length > 0) {
      this._flushFocusTransparencySync();
    } else {
      this._reconcileTransparencies({ refnos });
      this._onDirty?.();
    }
  }

  /**
   * 在“实例按需加载”场景下回放 refno 的当前状态到 DTXLayer
   * - 避免 load 后默认 visible=true 覆盖用户之前在树上做的显隐/隔离
   */
  applyStateToRefnos(refnos: string[], options?: { computeAabb?: boolean; forceVisible?: boolean }): void {
    if (!refnos || refnos.length === 0) return;

    const computeAabb = options?.computeAabb === true;
    const forceVisible = options?.forceVisible === true;
    this.ensureRefnos(refnos, { computeAabb });

    const toShow = new Set<string>();
    const toHide = new Set<string>();
    const toSelect = new Set<string>();
    /** 显隐真写到了对象上的 refno：它们名下直段的逐段隐藏随之作废（只判 visible 不写的那些不动） */
    const visibilityTouched: string[] = [];

    for (const refno of refnos) {
      const st = this.objects[refno];
      if (!st) continue;
      if (!computeAabb && st.aabb) {
        delete st.aabb;
      }

      const objectIds = this._getDtxObjectIds(refno);
      if (objectIds.length === 0) continue;

      if (!st.visible) {
        for (const objectId of objectIds) toHide.add(objectId);
        visibilityTouched.push(refno);
      } else if (forceVisible) {
        // 仅在明确需要时才强制把对象设为可见（避免对大规模加载造成无意义的写入）
        for (const objectId of objectIds) toShow.add(objectId);
        visibilityTouched.push(refno);
      }

      if (st.selected) {
        for (const objectId of objectIds) toSelect.add(objectId);
      }
    }

    if (toHide.size > 0) this._dtxLayer.setObjectsVisible(Array.from(toHide), false);
    if (toShow.size > 0) this._dtxLayer.setObjectsVisible(Array.from(toShow), true);
    clearDtxTubeSegmentOverrides(visibilityTouched);

    if (this._selection) {
      if (toSelect.size > 0) this._selection.select(Array.from(toSelect), true);
    }

    if (!this._hasXRayedObjects() && this._measurementXraySeedRefnos && this._measurementXrayKeepRefnos) {
      const expanded = this._expandKeepRefnosWithSubtree(this._measurementXraySeedRefnos);
      this._measurementXrayKeepRefnos = expanded;
      this._focusKeepRefnos = new Set(expanded);
    }
    this._reconcileTransparencies({ refnos });

    this._onDirty?.();
  }

  setAutoFocusTransparencyEnabled(enabled: boolean, options?: { dimOpacity?: number }): void {
    if (typeof options?.dimOpacity === 'number' && Number.isFinite(options.dimOpacity)) {
      this._focusDimOpacity = Math.min(1, Math.max(0, options.dimOpacity));
    }

    if (this._autoFocusTransparencyEnabled === enabled) {
      if (enabled) {
        this.syncFocusTransparencyFromSelection({ immediate: true });
      }
      return;
    }

    this._autoFocusTransparencyEnabled = enabled;
    if (!enabled) {
      this.clearFocusTransparency();
      return;
    }

    this.syncFocusTransparencyFromSelection();
  }

  syncFocusTransparencyFromSelection(options?: { immediate?: boolean }): void {
    if (!this._autoFocusTransparencyEnabled) return;
    if (options?.immediate) {
      this._flushFocusTransparencySync();
      return;
    }
    if (this._focusSyncRafId !== null) return;
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      this._flushFocusTransparencySync();
      return;
    }
    this._focusSyncRafId = window.requestAnimationFrame(() => {
      this._focusSyncRafId = null;
      this._flushFocusTransparencySync();
    });
  }

  setFocusDimOpacity(opacity: number): void {
    const nextOpacity = Math.min(1, Math.max(0, opacity));
    if (Math.abs(nextOpacity - this._focusDimOpacity) < 1e-6) return;
    this._focusDimOpacity = nextOpacity;
    if (this._focusKeepRefnos.size > 0) {
      this.applyFocusTransparency(Array.from(this._focusKeepRefnos), { dimOpacity: nextOpacity });
    }
  }

  applyFocusTransparency(keepRefnos: string[], options?: { dimOpacity?: number }): void {
    const nextOpacity =
      typeof options?.dimOpacity === 'number' && Number.isFinite(options.dimOpacity)
        ? Math.min(1, Math.max(0, options.dimOpacity))
        : this._focusDimOpacity;
    this._focusDimOpacity = nextOpacity;

    const uniqueKeepRefnos = Array.from(new Set(keepRefnos.filter((refno) => !!refno)));
    if (uniqueKeepRefnos.length === 0) {
      this.clearFocusTransparency();
      return;
    }

    this.ensureRefnos(uniqueKeepRefnos, { computeAabb: false });
    this._focusKeepRefnos = new Set(uniqueKeepRefnos);
    this._reconcileTransparencies({ full: true });
    this._onDirty?.();
  }

  replayFocusTransparency(refnos: string[]): void {
    if (this._hasXRayedObjects() || !refnos || refnos.length === 0) return;
    const uniqueRefnos = Array.from(new Set(refnos.filter((refno) => !!refno)));
    if (uniqueRefnos.length === 0) return;
    if (this._measurementXraySeedRefnos && this._measurementXrayKeepRefnos) {
      const expanded = this._expandKeepRefnosWithSubtree(this._measurementXraySeedRefnos);
      this._measurementXrayKeepRefnos = expanded;
      this._focusKeepRefnos = new Set(expanded);
      this._reconcileTransparencies({ refnos: uniqueRefnos });
      return;
    }
    if (this._focusKeepRefnos.size === 0) return;
    this._reconcileTransparencies({ refnos: uniqueRefnos });
  }

  reapplyFocusTransparency(): void {
    this.reapplyTransparencyState();
  }

  /**
   * 主题重刷等直接改写材质调色板后调用：清掉缓存的基线不透明度，按当前状态重新落盘全部透明度覆盖与土建玻璃壳体。
   */
  reapplyTransparencyState(options?: { objectIds?: Iterable<string> }): void {
    if (!this._hasXRayedObjects() && this._measurementXrayKeepRefnos && this._measurementXrayKeepRefnos.size > 0) {
      this._focusKeepRefnos = new Set(this._measurementXrayKeepRefnos);
    }

    if (options?.objectIds) {
      const scopedIds = Array.from(options.objectIds);
      for (const objectId of scopedIds) {
        this._baseOpacityByObjectId.delete(objectId);
        this._appliedOpacityByObjectId.delete(objectId);
      }
      this._reconcileTransparencies({ objectIds: scopedIds });
      this._onDirty?.();
      return;
    }

    for (const objectId of Array.from(this._baseOpacityByObjectId.keys())) {
      const current = this._dtxLayer.getObjectOpacity(objectId);
      const applied = this._appliedOpacityByObjectId.get(objectId);
      if (current === null || applied === undefined || Math.abs(current - applied) > 1e-6) {
        this._baseOpacityByObjectId.delete(objectId);
        this._appliedOpacityByObjectId.delete(objectId);
      }
    }
    this._reconcileTransparencies({ full: true });
    this._onDirty?.();
  }

  /** 沿线测量不改动用户的 X 光、隔离与选中状态。 */
  setClearanceTargets(targets: ReadonlyMap<string, 'wall' | 'slab' | 'frame'>, transparency = 80): void {
    this._routeOpacity = 1 - Math.min(95, Math.max(30, transparency)) / 100;
    this._civilOverlay?.setRouteOpacity(this._routeOpacity);
    const changed = new Set([...this._clearanceTargets.keys(), ...targets.keys()]);
    this._clearanceTargets = new Map(targets);
    if (!changed.size) return;
    this._reconcileTransparencies({ refnos: changed });
    this._onDirty?.();
  }

  setCivilTranslucencyConfig(patch: Partial<CivilTranslucencyConfig>): void {
    const next: CivilTranslucencyConfig = {
      globalEnabled: patch.globalEnabled ?? this._civilConfig.globalEnabled,
      selectedEnabled: patch.selectedEnabled ?? this._civilConfig.selectedEnabled,
      opacity:
        typeof patch.opacity === 'number'
          ? clampCivilTranslucentOpacity(patch.opacity)
          : this._civilConfig.opacity,
    };
    const roleRuleChanged =
      next.globalEnabled !== this._civilConfig.globalEnabled
      || next.selectedEnabled !== this._civilConfig.selectedEnabled;
    const opacityChanged = Math.abs(next.opacity - this._civilConfig.opacity) > 1e-6;
    this._civilConfig = next;
    if (opacityChanged) {
      this._civilOverlay?.setOpacity(next.opacity);
    }
    if (roleRuleChanged) {
      this._reconcileTransparencies({ objectIds: [] });
    }
    if (roleRuleChanged || opacityChanged) {
      this._onDirty?.();
    }
  }

  getCivilTranslucencyConfig(): CivilTranslucencyConfig {
    return { ...this._civilConfig };
  }

  setCivilTranslucencyOverlayVisible(visible: boolean): void {
    if (this._civilOverlayVisible === visible) return;
    this._civilOverlayVisible = visible;
    this._civilOverlay?.setVisible(visible);
    this._reconcileTransparencies({ objectIds: [] });
    this._onDirty?.();
  }

  isCivilTranslucentObject(objectId: string): boolean {
    return this._civilActiveRolesByObjectId.has(objectId);
  }

  get civilTranslucencyRevision(): number {
    return this._civilOverlayRevision;
  }

  getCivilTranslucencySnapshot(): CivilTranslucencySnapshot {
    let selectedCount = 0;
    let globalCount = 0;
    for (const role of this._civilActiveRolesByObjectId.values()) {
      if (role === 'selected') selectedCount++;
      else globalCount++;
    }
    return {
      config: { ...this._civilConfig },
      activeObjectCount: this._civilActiveRolesByObjectId.size,
      activeObjectIds: Array.from(this._civilActiveRolesByObjectId.keys()),
      selectedCount,
      globalCount,
    };
  }

  syncCivilTranslucencyOnVisibilityChange(): boolean {
    const visRev = this._dtxLayer.visibilityRevision;
    const globalMat = this._dtxLayer.getGlobalModelMatrix();
    const matrixChanged = !matricesEqual16(this._lastSyncedGlobalMatrix, globalMat.elements);
    if (visRev === this._lastSyncedVisibilityRevision && !matrixChanged) {
      return false;
    }
    this._lastSyncedVisibilityRevision = visRev;
    this._lastSyncedGlobalMatrix.set(globalMat.elements);
    this._reconcileTransparencies({ objectIds: [] });
    return true;
  }

  /**
   * 测量时无关模型 X 光半透明：保留 `keepRefnos`（自动展开已加载子树）为实体，其余已加载构件降为半透明。
   * 不修改 `visible`（不显示原本隐藏的构件）、不修改 `selected`、不影响 GPU 拾取；与显式 `setObjectsXRayed`
   * 隔离（显式 X-ray 存在时不互相覆盖），清除时完整还原每对象原始不透明度。
   */
  setMeasurementXrayKeepRefnos(
    keepRefnos: string[] | null,
    options?: { dimOpacity?: number },
  ): void {
    const uniqueSeeds = Array.from(
      new Set((keepRefnos ?? []).map((refno) => toRefnoKey(refno)).filter(Boolean)),
    );
    if (uniqueSeeds.length === 0) {
      this.clearMeasurementXray();
      return;
    }

    const nextOpacity =
      typeof options?.dimOpacity === 'number' && Number.isFinite(options.dimOpacity)
        ? Math.min(1, Math.max(0, options.dimOpacity))
        : this._measurementXrayDimOpacity;
    const expanded = this._expandKeepRefnosWithSubtree(uniqueSeeds);

    const sameOpacity = Math.abs(nextOpacity - this._measurementXrayDimOpacity) < 1e-6;
    const sameKeep =
      this._measurementXrayKeepRefnos !== null
      && this._measurementXrayKeepRefnos.size === expanded.size
      && Array.from(expanded).every((refno) => this._measurementXrayKeepRefnos!.has(refno));
    this._measurementXraySeedRefnos = uniqueSeeds;
    this._measurementXrayDimOpacity = nextOpacity;
    if (sameOpacity && sameKeep && (this._hasXRayedObjects() || this._appliedOpacityByObjectId.size > 0)) {
      return;
    }

    this._measurementXrayKeepRefnos = expanded;
    if (this._hasXRayedObjects()) return;

    this._cancelFocusTransparencySync();
    this.ensureRefnos(Array.from(expanded), { computeAabb: false });
    this._focusKeepRefnos = new Set(expanded);
    this._reconcileTransparencies({ full: true });
    this._onDirty?.();
  }

  clearMeasurementXray(): void {
    if (this._measurementXrayKeepRefnos === null && this._measurementXraySeedRefnos === null) return;
    this._measurementXraySeedRefnos = null;
    this._measurementXrayKeepRefnos = null;
    if (this._hasXRayedObjects()) return;
    if (this._autoFocusTransparencyEnabled && this.selectedObjectIds.length > 0) {
      this.applyFocusTransparency(this.selectedObjectIds);
      return;
    }
    this.clearFocusTransparency();
  }

  clearFocusTransparency(): void {
    this._cancelFocusTransparencySync();
    if (this._focusKeepRefnos.size === 0 && this._appliedOpacityByObjectId.size === 0) return;
    this._focusKeepRefnos.clear();
    this._reconcileTransparencies({ full: true });
    this._onDirty?.();
  }

  private _expandKeepRefnosWithSubtree(seeds: string[]): Set<string> {
    const out = new Set<string>(seeds);
    for (const refno of this.getSubtreeRefnos(seeds)) {
      if (refno) out.add(refno);
    }
    return out;
  }

  private _flushFocusTransparencySync(): void {
    if (this._hasXRayedObjects()) {
      this._focusKeepRefnos.clear();
      this._reconcileTransparencies({ full: true });
      return;
    }
    if (this._measurementXrayKeepRefnos && this._measurementXrayKeepRefnos.size > 0) {
      this._focusKeepRefnos = new Set(this._measurementXrayKeepRefnos);
      this._reconcileTransparencies({ full: true });
      this._onDirty?.();
      return;
    }
    if (!this._autoFocusTransparencyEnabled) return;
    const selectedRefnos = this.selectedObjectIds;
    if (selectedRefnos.length === 0) {
      this.clearFocusTransparency();
      return;
    }
    this.applyFocusTransparency(selectedRefnos);
  }

  private _cancelFocusTransparencySync(): void {
    if (this._focusSyncRafId === null) return;
    if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(this._focusSyncRafId);
    }
    this._focusSyncRafId = null;
  }

  private _hasXRayedObjects(): boolean {
    for (const obj of Object.values(this.objects)) {
      if (obj.xrayed) return true;
    }
    return false;
  }

  private _isCivilRefno(refno: string): boolean {
    return isCivilTranslucentElement(this._resolveCivilElementMeta(refno));
  }

  private _computeDesiredCivilRoles(): Map<string, CivilTranslucentRole> {
    if (!this._civilOverlayVisible || (!this._civilConfig.globalEnabled && !this._civilConfig.selectedEnabled && !this._clearanceTargets.size)) {
      return new Map();
    }
    const selectedForCivil: string[] = [];
    const selectedSet = new Set<string>();
    for (const rawSelected of this.selectedObjectIds) {
      const selected = toRefnoKey(rawSelected);
      if (!selected) continue;
      const selectedIsCivil = this._isCivilRefno(selected);
      if (selectedIsCivil && !selectedSet.has(selected)) {
        selectedSet.add(selected);
        selectedForCivil.push(selected);
      }
      for (const child of this.getSubtreeRefnos([selected])) {
        if ((selectedIsCivil || this._isCivilRefno(child)) && !selectedSet.has(child)) {
          selectedSet.add(child);
          selectedForCivil.push(child);
        }
      }
    }

    const rolesByRefno = resolveCivilTranslucentRoles({
      config: this._civilConfig,
      loadedCivilRefnos: this._civilConfig.globalEnabled ? this._listLoadedCivilRefnos() : [],
      selectedRefnos: selectedForCivil,
      isCivilRefno: (refno) => selectedSet.has(refno) || this._isCivilRefno(refno),
    });

    if (this._civilOverlay) {
      for (const [id, kind] of this._clearanceTargets) {
        if (kind === 'wall' && rolesByRefno.get(id) !== 'selected') rolesByRefno.set(id, 'route');
      }
    }
    const rolesByObjectId = new Map<string, CivilTranslucentRole>();
    for (const [refno, role] of rolesByRefno.entries()) {
      for (const objectId of this._getDtxObjectIds(refno)) {
        if (!this._dtxLayer.hasObject(objectId) || !this._dtxLayer.isObjectVisible(objectId)) continue;
        const prev = rolesByObjectId.get(objectId);
        if (prev === 'selected') continue;
        rolesByObjectId.set(objectId, role);
      }
    }
    return rolesByObjectId;
  }

  private _reconcileTransparencies(scope?: { refnos?: Iterable<string>; objectIds?: Iterable<string>; full?: boolean }): void {
    const prevCivilObjectIds = Array.from(this._civilActiveRolesByObjectId.keys());
    const desiredCivilRoles = this._computeDesiredCivilRoles();

    let civilSetChanged = desiredCivilRoles.size !== this._civilActiveRolesByObjectId.size;
    if (!civilSetChanged) {
      for (const objectId of desiredCivilRoles.keys()) {
        if (!this._civilActiveRolesByObjectId.has(objectId)) {
          civilSetChanged = true;
          break;
        }
      }
    }

    this._civilActiveRolesByObjectId = desiredCivilRoles;
    this._civilOverlay?.sync(this._dtxLayer, desiredCivilRoles);
    if (civilSetChanged) {
      this._civilOverlayRevision++;
      this._selection?.refreshOutline();
    }

    const candidates = new Set<string>();
    const isFull = scope?.full === true || (!scope?.refnos && !scope?.objectIds);
    if (isFull) {
      for (const objectId of this._dtxLayer.getAllObjectIds()) {
        if (objectId) candidates.add(objectId);
      }
      for (const objectId of this._baseOpacityByObjectId.keys()) {
        candidates.add(objectId);
      }
    } else {
      for (const objectId of prevCivilObjectIds) candidates.add(objectId);
      for (const objectId of desiredCivilRoles.keys()) candidates.add(objectId);
      for (const objectId of scope?.objectIds ?? []) {
        if (objectId) candidates.add(objectId);
      }
      for (const refno of scope?.refnos ?? []) {
        for (const objectId of this._getDtxObjectIds(refno)) {
          candidates.add(objectId);
        }
      }
    }

    const hasAnyExplicitXray = this._hasXRayedObjects();
    const measurementXrayActive =
      !hasAnyExplicitXray && !!this._measurementXrayKeepRefnos && this._measurementXrayKeepRefnos.size > 0;
    const focusTransparencyActive =
      !hasAnyExplicitXray && !measurementXrayActive && this._focusKeepRefnos.size > 0;

    const groupedByOpacity = new Map<number, string[]>();
    const restoredKeys: string[] = [];

    for (const objectId of candidates) {
      if (!this._dtxLayer.hasObject(objectId)) {
        this._baseOpacityByObjectId.delete(objectId);
        this._appliedOpacityByObjectId.delete(objectId);
        continue;
      }

      let baseOpacity = this._baseOpacityByObjectId.get(objectId);
      const hadBaseOpacity = baseOpacity !== undefined;
      if (baseOpacity === undefined) {
        const current = this._dtxLayer.getObjectOpacity(objectId);
        if (current === null) continue;
        baseOpacity = current;
      }

      const refno = parseRefnoFromObjectId(objectId);
      const civilActive = desiredCivilRoles.has(objectId);
      const baseTarget = resolveEffectiveDtxOpacity({
        baseOpacity,
        civilTranslucentActive: civilActive,
        hasAnyExplicitXray,
        explicitXrayed: this.objects[refno]?.xrayed === true,
        explicitXrayDimOpacity: this._xrayDimOpacity,
        measurementXrayActive,
        measurementXrayKept: this._measurementXrayKeepRefnos?.has(refno) ?? false,
        measurementXrayDimOpacity: this._measurementXrayDimOpacity,
        focusTransparencyActive,
        focusKept: this._focusKeepRefnos.has(refno),
        focusDimOpacity: this._focusDimOpacity,
      });

      // 上下楼板可能叠在同一视线上，细长梁柱则需要更实的轮廓。
      const kind = this._clearanceTargets.get(refno);
      const targetOpacity = kind ? Math.min(baseTarget, this._routeOpacity * (kind === 'slab' ? 0.5 : kind === 'wall' ? 1 : 1.9)) : baseTarget;
      const prevApplied = this._appliedOpacityByObjectId.get(objectId) ?? baseOpacity;
      if (Math.abs(prevApplied - targetOpacity) > 1e-6) {
        const batch = groupedByOpacity.get(targetOpacity);
        if (batch) batch.push(objectId);
        else groupedByOpacity.set(targetOpacity, [objectId]);
      }

      if (Math.abs(targetOpacity - baseOpacity) <= 1e-6 && !civilActive) {
        if (hadBaseOpacity) {
          restoredKeys.push(objectId);
        }
      } else {
        if (!hadBaseOpacity) {
          this._baseOpacityByObjectId.set(objectId, baseOpacity);
        }
        this._appliedOpacityByObjectId.set(objectId, targetOpacity);
      }
    }

    for (const [opacity, ids] of groupedByOpacity.entries()) {
      this._dtxLayer.setObjectsOpacity(ids, opacity, { keepColorOverride: true });
    }
    for (const key of restoredKeys) {
      this._baseOpacityByObjectId.delete(key);
      this._appliedOpacityByObjectId.delete(key);
    }

    this._lastSyncedVisibilityRevision = this._dtxLayer.visibilityRevision;
    this._lastSyncedGlobalMatrix.set(this._dtxLayer.getGlobalModelMatrix().elements);
  }

  getAABB(refnos: string[]): Aabb6 | null {
    const box = new Box3();
    const tmp = new Box3();
    let hasAny = false;

    for (const refno of refnos) {
      const objectIds = this._getDtxObjectIds(refno);
      for (const objectId of objectIds) {
        const b = this._dtxLayer.getObjectBoundingBoxInto(objectId, tmp);
        if (!b || b.isEmpty()) continue;
        box.union(b);
        hasAny = true;
      }
      const st = this.objects[refno];
      if (st) {
        const aabb = this._computeRefnoAabb(refno);
        if (aabb) st.aabb = aabb;
      }
    }

    if (!hasAny || box.isEmpty()) return null;
    return aabbFromBox3(box);
  }

  /**
   * 目标**含子树**的并集盒（场景坐标）：并上属于该 refno、以及沿 owner 链能走到该 refno 的全部已加载对象。
   *
   * `getAABB` 只并 `o:<refno>:n` 自己的对象——DTX loader 把隐含管子（TUBI）挂在 owner BRAN 的 refno 下，ELBO / VALV / OLET
   * 等成员各用自己的 refno 建对象，所以 BRAN 的 `getAABB` 只是管子盒（BRAN 24381_145018：管子盒中心与子树盒中心差 295 / 573 mm，
   * 差的正是 VALV 24381_145035 那一块）。gen-model-v1 `/api/v1/spatial/nearby?refno=` 的 `refno_aabb_center` 是子树并集
   * （spec §4.13），空间查询「当前选中」要与它同口径就走这里。成员没加载的不计入——部分加载时仍可能偏，叶子构件两者相同。
   */
  getSubtreeAABB(refnos: string[]): Aabb6 | null {
    const box = new Box3();
    const tmp = new Box3();
    let hasAny = false;

    for (const refno of refnos) {
      for (const objectId of this._getDtxSubtreeObjectIds(refno)) {
        const b = this._dtxLayer.getObjectBoundingBoxInto(objectId, tmp);
        if (!b || b.isEmpty()) continue;
        box.union(b);
        hasAny = true;
      }
    }

    if (!hasAny || box.isEmpty()) return null;
    return aabbFromBox3(box);
  }

  /**
   * 目标**含子树**的已加载 refno 集（`getSubtreeAABB` 的 refno 版）：自己（装了对象才算）+ loader 里 owner 链落到该 refno
   * 的构件。校审单里记的是单元（BRAN / HANG / EQUI …）：几何在成员（ELBO / VALV / BEND / STRT …）名下、只有隐含管子才挂
   * BRAN 自己，单元键多半一个对象都没有——按 refno 显 / 隐整条单元得拿这份清单，只碰单元键会把场景藏空却什么都亮不起来
   * （#84）。`objects` 里只有占位、没装对象的键不算；解不出库号 / 不是 refno 形状只看自己。去重、保持传入顺序。
   */
  getSubtreeRefnos(refnos: string[]): string[] {
    const out = new Set<string>();
    for (const refno of refnos) {
      const normalized = toRefnoKey(refno);
      if (!normalized) continue;
      if (this._getDtxObjectIds(normalized).length > 0) out.add(normalized);
      if (!/^\d+_/.test(normalized)) continue;
      const dbno = tryGetDbnumByRefno(normalized);
      if (!dbno) continue;
      for (const leaf of resolveDtxRefnosByUnitRefno(dbno, normalized)) out.add(leaf);
    }
    return Array.from(out);
  }

  /** `_getDtxObjectIds` 的子树版：自己的对象 + loader 里 owner 链落到该 refno 的对象；解不出库号就只有自己的。 */
  private _getDtxSubtreeObjectIds(refno: string): string[] {
    const own = this._getDtxObjectIds(refno);
    const normalized = toRefnoKey(refno);
    if (!/^\d+_/.test(normalized)) return own;
    const dbno = tryGetDbnumByRefno(normalized);
    if (!dbno) return own;
    const subtree = resolveDtxObjectIdsByUnitRefno(dbno, normalized);
    if (subtree.length === 0) return own;
    return Array.from(new Set([...own, ...subtree]));
  }

  clear(): void {
    this._clearanceTargets.clear();
    this.measurementRevision++;
    this._cancelFocusTransparencySync();
    this._measurementXraySeedRefnos = null;
    this._measurementXrayKeepRefnos = null;
    this._focusKeepRefnos.clear();
    if (this._baseOpacityByObjectId.size > 0) {
      const grouped = new Map<number, string[]>();
      for (const [objectId, baseOpacity] of this._baseOpacityByObjectId.entries()) {
        if (!this._dtxLayer.hasObject(objectId)) continue;
        const applied = this._appliedOpacityByObjectId.get(objectId);
        if (applied !== undefined && Math.abs(applied - baseOpacity) <= 1e-6) continue;
        const batch = grouped.get(baseOpacity);
        if (batch) batch.push(objectId);
        else grouped.set(baseOpacity, [objectId]);
      }
      for (const [opacity, ids] of grouped.entries()) {
        this._dtxLayer.setObjectsOpacity(ids, opacity, { keepColorOverride: true });
      }
    }
    this._baseOpacityByObjectId.clear();
    this._appliedOpacityByObjectId.clear();
    if (this._civilActiveRolesByObjectId.size > 0) {
      this._civilActiveRolesByObjectId.clear();
      this._civilOverlayRevision++;
    }
    this._civilOverlay?.clear();
    for (const id of Object.keys(this.objects)) {
      delete this.objects[id];
    }
    this._selection?.clearSelection();
    this._onDirty?.();
  }

  dispose(): void {
    this._cancelFocusTransparencySync();
    this._civilOverlay?.dispose();
    this._civilOverlay = null;
  }
}

export class DtxCompatViewer {
  readonly __dtxLayer: DTXLayer;
  readonly __dtxViewer: DtxViewer;
  readonly __dtxSelection: DTXSelectionController | null;

  readonly scene: DtxCompatScene;
  readonly requestRender: (() => void) | null;

  readonly cameraFlight: {
    flyTo: (options: {
      aabb?: Aabb6 | number[] | null;
      duration?: number;
      fit?: boolean;
      leftInsetPx?: number;
      segmentPoints?: FlyToSegmentPoints | null;
    }) => void
    jumpTo: (options: {
      aabb?: Aabb6 | number[] | null;
      segmentPoints?: FlyToSegmentPoints | null;
    }) => void
    /** 撤掉在途飞行（相机停在当前帧）。相机意图收口与显式取消都走这里。 */
    cancel: () => void
  };

  constructor(options: {
    dtxViewer: DtxViewer
    dtxLayer: DTXLayer
    selection?: DTXSelectionController | null
    requestRender?: (() => void) | null
  }) {
    this.__dtxViewer = options.dtxViewer;
    this.__dtxLayer = options.dtxLayer;
    this.__dtxSelection = options.selection ?? null;
    this.requestRender = options.requestRender ?? null;

    this.scene = new DtxCompatScene({
      dtxLayer: this.__dtxLayer,
      selection: this.__dtxSelection,
      onDirty: this.requestRender,
      threeScene: this.__dtxViewer.scene,
    });

    const flyToImpl = (
      aabbInput: Aabb6 | number[] | null | undefined,
      durationSeconds?: number,
      segmentPoints?: FlyToSegmentPoints | null,
      leftInsetPx = 0,
    ) => {
      if (!aabbInput) return;
      if (!Array.isArray(aabbInput) || aabbInput.length !== 6) return;
      const aabb = aabbInput as Aabb6;
      // z-fighting Tier 2.1：每次 flyTo 顺便用场景级 AABB 适配 near/far，
      // 而非传入的对象级 aabb，避免远景被裁。空场景时 fitClipPlanesToBox 自身会跳过。
      try {
        const sceneBox = this.__dtxLayer.getBoundingBox?.();
        if (sceneBox) {
          this.__dtxViewer.fitClipPlanesToBox(sceneBox);
        }
      } catch {
        // ignore
      }
      const { position, target } = computeFlyToPositionFromAabb(aabb, segmentPoints);
      if (leftInsetPx > 0) {
        const { camera, canvas } = this.__dtxViewer;
        applyLeftViewportInset(position, target, camera, canvas.clientHeight, leftInsetPx);
      }
      const durationMs =
        typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) ? Math.max(0, durationSeconds) * 1000 : 800;
      this.__dtxViewer.flyTo(position, target, { duration: durationMs });
    };

    this.cameraFlight = {
      flyTo: (options) => {
        void options.fit;
        flyToImpl(options.aabb, options.duration, options.segmentPoints, options.leftInsetPx);
      },
      jumpTo: (options) => {
        flyToImpl(options.aabb as any, 0, options.segmentPoints);
      },
      cancel: () => {
        this.__dtxViewer.cancelFlyTo();
      },
    };
  }
}
