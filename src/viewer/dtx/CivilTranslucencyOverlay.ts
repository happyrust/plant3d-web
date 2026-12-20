import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  EdgesGeometry,
  Group,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  type Scene,
} from 'three';

import {
  clampCivilTranslucentOpacity,
  DEFAULT_CIVIL_TRANSLUCENCY_CONFIG,
  type CivilTranslucentRole,
} from './civilTranslucency';

import type { DTXLayer } from '@/utils/three/dtx/DTXLayer';

const EDGE_THRESHOLD_ANGLE = 20;
const GLOBAL_OPACITY_RATIO = 0.78;
const NOOP_RAYCAST = (): void => {};

type CachedGeoBundle = {
  fillGeo: BufferGeometry;
  edgeGeo: EdgesGeometry;
  refCount: number;
};

type OverlayEntry = {
  objectId: string;
  geoHash: string;
  role: CivilTranslucentRole;
  fillMesh: Mesh;
  edgeLines: LineSegments;
  matrixElements: Float64Array;
};

function matricesEqual16(a: Float64Array, b: readonly number[]): boolean {
  for (let i = 0; i < 16; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export type CivilTranslucencyOverlaySnapshot = {
  activeCount: number;
  selectedCount: number;
  globalCount: number;
  cachedGeoCount: number;
  opacity: number;
  visible: boolean;
};

/**
 * 土建半透明玻璃壳体叠加层：
 * - 独立持有按 `geoHash` 引用计数的 `BufferGeometry` + `EdgesGeometry` 缓存，避免复用 `DTXLayer` 的 128 上限 LRU 缓存导致几何被提前释放；
 * - 仅使用 4 套共享材质（全局未选中 / 选中 × 填充 / 轮廓线），角色切换时原地换材质；
 * - `raycast` 置空，不遮挡真实 DTX 拾取；`sglHandle: true, sglEdges: false` 不干扰 SGL 边线与伪阴影。
 */
export class CivilTranslucencyOverlay {
  readonly rootGroup: Group;

  private readonly _globalFillMat: MeshBasicMaterial;
  private readonly _globalEdgeMat: LineBasicMaterial;
  private readonly _routeFillMat: MeshBasicMaterial;
  private readonly _selectedFillMat: MeshBasicMaterial;
  private readonly _selectedEdgeMat: LineBasicMaterial;

  private readonly _geoCache = new Map<string, CachedGeoBundle>();
  private readonly _entries = new Map<string, OverlayEntry>();
  private readonly _tmpMatrix = new Matrix4();
  private readonly _lastGlobalMatrix = new Float64Array(16);
  private _opacity: number;

  constructor(initialOpacity = DEFAULT_CIVIL_TRANSLUCENCY_CONFIG.opacity) {
    this._opacity = clampCivilTranslucentOpacity(initialOpacity);

    this.rootGroup = new Group();
    this.rootGroup.name = 'CivilTranslucencyOverlayRoot';
    this.rootGroup.matrixAutoUpdate = false;

    this._globalFillMat = new MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: clampCivilTranslucentOpacity(this._opacity * GLOBAL_OPACITY_RATIO),
      depthWrite: false,
      depthTest: true,
      side: DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });

    this._routeFillMat = this._globalFillMat.clone();
    this._globalEdgeMat = new LineBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
      depthTest: true,
    });

    this._selectedFillMat = new MeshBasicMaterial({
      color: 0x4db8ff,
      transparent: true,
      opacity: this._opacity,
      depthWrite: false,
      depthTest: true,
      side: DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });

    this._selectedEdgeMat = new LineBasicMaterial({
      color: 0xbbe6ff,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      depthTest: true,
    });
  }

  attach(scene: Scene, globalModelMatrix?: Matrix4): void {
    if (this.rootGroup.parent !== scene) {
      scene.add(this.rootGroup);
    }
    if (globalModelMatrix) {
      this.syncGlobalMatrix(globalModelMatrix);
    }
  }

  syncGlobalMatrix(globalModelMatrix: Matrix4): void {
    if (matricesEqual16(this._lastGlobalMatrix, globalModelMatrix.elements)) return;
    this._lastGlobalMatrix.set(globalModelMatrix.elements);
    this.rootGroup.matrix.copy(globalModelMatrix);
    this.rootGroup.updateMatrixWorld(true);
  }

  setVisible(visible: boolean): void {
    this.rootGroup.visible = visible;
  }

  setRouteOpacity(opacity: number): void {
    this._routeFillMat.opacity = clampCivilTranslucentOpacity(opacity);
  }

  setOpacity(opacity: number): void {
    const clamped = clampCivilTranslucentOpacity(opacity);
    this._opacity = clamped;
    this._selectedFillMat.opacity = clamped;
    this._globalFillMat.opacity = clampCivilTranslucentOpacity(clamped * GLOBAL_OPACITY_RATIO);
  }

  isActiveObjectId(objectId: string): boolean {
    return this._entries.has(objectId);
  }

  getActiveObjectIds(): string[] {
    return Array.from(this._entries.keys());
  }

  getSnapshot(): CivilTranslucencyOverlaySnapshot {
    let selectedCount = 0;
    let globalCount = 0;
    for (const entry of this._entries.values()) {
      if (entry.role === 'selected') selectedCount++;
      else globalCount++;
    }
    return {
      activeCount: this._entries.size,
      selectedCount,
      globalCount,
      cachedGeoCount: this._geoCache.size,
      opacity: this._opacity,
      visible: this.rootGroup.visible,
    };
  }

  /**
   * 按目标角色映射差量同步叠加层对象，返回激活对象集或角色是否发生变更。
   */
  sync(dtxLayer: DTXLayer, desiredRoles: ReadonlyMap<string, CivilTranslucentRole>): boolean {
    this.syncGlobalMatrix(dtxLayer.getGlobalModelMatrix());

    const activeDesired = new Map<string, { role: CivilTranslucentRole; geoHash: string }>();
    for (const [objectId, role] of desiredRoles.entries()) {
      if (!dtxLayer.hasObject(objectId) || !dtxLayer.isObjectVisible(objectId)) continue;
      const obj = dtxLayer.getObject(objectId);
      if (!obj) continue;
      activeDesired.set(objectId, { role, geoHash: obj.geoHash });
    }

    let changed = false;

    for (const [objectId, entry] of Array.from(this._entries.entries())) {
      const next = activeDesired.get(objectId);
      if (!next || next.geoHash !== entry.geoHash) {
        this._removeEntry(objectId, entry);
        changed = true;
      }
    }

    for (const [objectId, next] of activeDesired.entries()) {
      const existing = this._entries.get(objectId);
      const localMat = dtxLayer.getObjectMatrix(objectId, this._tmpMatrix);
      if (!localMat) continue;

      if (existing) {
        if (existing.role !== next.role) {
          existing.role = next.role;
          existing.fillMesh.material = this._fillMaterialFor(next.role);
          existing.edgeLines.material = this._edgeMaterialFor(next.role);
          changed = true;
        }
        if (!matricesEqual16(existing.matrixElements, localMat.elements)) {
          existing.matrixElements.set(localMat.elements);
          existing.fillMesh.matrix.copy(localMat);
          existing.fillMesh.matrixWorldNeedsUpdate = true;
          existing.edgeLines.matrix.copy(localMat);
          existing.edgeLines.matrixWorldNeedsUpdate = true;
        }
        continue;
      }

      const bundle = this._acquireGeometryBundle(dtxLayer, next.geoHash);
      if (!bundle) continue;

      const fillMesh = new Mesh(bundle.fillGeo, this._fillMaterialFor(next.role));
      fillMesh.matrixAutoUpdate = false;
      fillMesh.frustumCulled = false;
      fillMesh.matrix.copy(localMat);
      fillMesh.matrixWorldNeedsUpdate = true;
      fillMesh.renderOrder = 850;
      fillMesh.raycast = NOOP_RAYCAST;
      fillMesh.name = `civil_fill_${objectId}`;
      fillMesh.userData = {
        isCivilTranslucentOverlay: true,
        sglHandle: true,
        sglEdges: false,
        objectId,
      };

      const edgeLines = new LineSegments(bundle.edgeGeo, this._edgeMaterialFor(next.role));
      edgeLines.matrixAutoUpdate = false;
      edgeLines.frustumCulled = false;
      edgeLines.matrix.copy(localMat);
      edgeLines.matrixWorldNeedsUpdate = true;
      edgeLines.renderOrder = 851;
      edgeLines.raycast = NOOP_RAYCAST;
      edgeLines.name = `civil_edge_${objectId}`;
      edgeLines.userData = {
        isCivilTranslucentOverlay: true,
        sglHandle: true,
        sglEdges: false,
        objectId,
      };

      this.rootGroup.add(fillMesh, edgeLines);
      this._entries.set(objectId, {
        objectId,
        geoHash: next.geoHash,
        role: next.role,
        fillMesh,
        edgeLines,
        matrixElements: new Float64Array(localMat.elements),
      });
      changed = true;
    }

    if (changed) {
      this.rootGroup.updateMatrixWorld(true);
    }
    return changed;
  }

  clear(): void {
    for (const [objectId, entry] of Array.from(this._entries.entries())) {
      this._removeEntry(objectId, entry);
    }
  }

  dispose(): void {
    this.clear();
    if (this.rootGroup.parent) {
      this.rootGroup.parent.remove(this.rootGroup);
    }
    for (const bundle of this._geoCache.values()) {
      bundle.fillGeo.dispose();
      bundle.edgeGeo.dispose();
    }
    this._geoCache.clear();
    this._routeFillMat.dispose();
    this._globalFillMat.dispose();
    this._globalEdgeMat.dispose();
    this._selectedFillMat.dispose();
    this._selectedEdgeMat.dispose();
  }

  private _fillMaterialFor(role: CivilTranslucentRole): MeshBasicMaterial {
    if (role === 'route') return this._routeFillMat;
    return role === 'selected' ? this._selectedFillMat : this._globalFillMat;
  }

  private _edgeMaterialFor(role: CivilTranslucentRole): LineBasicMaterial {
    return role === 'selected' ? this._selectedEdgeMat : this._globalEdgeMat;
  }

  private _acquireGeometryBundle(dtxLayer: DTXLayer, geoHash: string): CachedGeoBundle | null {
    const existing = this._geoCache.get(geoHash);
    if (existing) {
      existing.refCount++;
      return existing;
    }

    const slice = dtxLayer.getGeometryRawSlice(geoHash);
    if (!slice || slice.positions.length < 9 || slice.positions.length % 3 !== 0 || slice.indices.length < 3) {
      return null;
    }
    const vertexCount = slice.positions.length / 3;
    for (let i = 0; i < slice.positions.length; i++) {
      if (!Number.isFinite(slice.positions[i])) return null;
    }
    for (let i = 0; i < slice.indices.length; i++) {
      const idx = slice.indices[i]!;
      if (!Number.isFinite(idx) || idx < 0 || idx >= vertexCount) return null;
    }

    const fillGeo = new BufferGeometry();
    fillGeo.setAttribute('position', new BufferAttribute(slice.positions.slice(), 3));
    fillGeo.setIndex(new BufferAttribute(slice.indices.slice(), 1));
    fillGeo.computeBoundingBox();
    fillGeo.computeBoundingSphere();

    const edgeGeo = new EdgesGeometry(fillGeo, EDGE_THRESHOLD_ANGLE);
    const created: CachedGeoBundle = {
      fillGeo,
      edgeGeo,
      refCount: 1,
    };
    this._geoCache.set(geoHash, created);
    return created;
  }

  private _releaseGeometryBundle(geoHash: string): void {
    const bundle = this._geoCache.get(geoHash);
    if (!bundle) return;
    bundle.refCount--;
    if (bundle.refCount <= 0) {
      this._geoCache.delete(geoHash);
      bundle.fillGeo.dispose();
      bundle.edgeGeo.dispose();
    }
  }

  private _removeEntry(objectId: string, entry: OverlayEntry): void {
    this.rootGroup.remove(entry.fillMesh, entry.edgeLines);
    this._entries.delete(objectId);
    this._releaseGeometryBundle(entry.geoHash);
  }
}
