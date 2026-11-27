/**
 * 独立于 `DTXLayer` 的 E3D 3D 线框渲染层（2026-11-27 全链路线框计划 Phase 5 Task 5.2）。
 *
 * 硬约束：
 * - 按 `(dbno, rootKey, LineKind)` 合批生成单个 `THREE.LineSegments`（1px，单 Draw Call）；
 * - 与 `DTXLayer` 共享同一份 `globalModelMatrix`（E3D 毫米 → 设计世界米 + recenter 严格对齐）；
 * - 禁用 `raycast`（不参与拾取、框选、悬停高亮与 X 光材质替换）；
 * - 隐藏 / 卸载 / 重载 / 销毁时严格 `BufferGeometry.dispose()`，零 GPU 缓冲泄漏。
 */
import * as THREE from 'three';

import {
  MODEL_LINE_KINDS,
  MODEL_LINE_KIND_COLORS,
  createDefaultLineKindVisibility,
  type LineKindVisibility,
  type ModelLineKind,
} from '@/api/genModelV1Api';
import type { DecodedLineGroup } from '@/model-source/genModelV1/modelLines';

const NOOP_RAYCAST: THREE.Object3D['raycast'] = () => {};

type RootBucket = {
  dbno: number;
  rootKey: string;
  visible: boolean;
  meshes: Map<ModelLineKind, THREE.LineSegments>;
  totalSegments: number;
};

export type LineOverlayStats = {
  rootCount: number;
  batchCount: number;
  totalSegments: number;
};

export class LineOverlayLayer {
  readonly group: THREE.Group;
  private readonly materials: Record<ModelLineKind, THREE.LineBasicMaterial>;
  private readonly visibility: LineKindVisibility;
  private readonly roots = new Map<string, RootBucket>();
  private disposed = false;

  constructor(initialVisibility?: Partial<LineKindVisibility>) {
    this.group = new THREE.Group();
    this.group.name = 'E3dLineOverlayLayer';
    this.group.matrixAutoUpdate = false;
    this.group.matrix.identity();
    this.group.matrixWorldNeedsUpdate = true;
    this.group.userData = {
      isE3dLineOverlay: true,
      excludeFromXray: true,
    };

    this.visibility = {
      ...createDefaultLineKindVisibility(),
      ...(initialVisibility ?? {}),
    };

    this.materials = {
      grid: this.makeMaterial('grid'),
      drafting_aid: this.makeMaterial('drafting_aid'),
      terrain: this.makeMaterial('terrain'),
      node: this.makeMaterial('node'),
      centreline: this.makeMaterial('centreline'),
    };
  }

  private makeMaterial(kind: ModelLineKind): THREE.LineBasicMaterial {
    return new THREE.LineBasicMaterial({
      color: MODEL_LINE_KIND_COLORS[kind],
      linewidth: 1,
      transparent: false,
      depthTest: true,
      depthWrite: false,
    });
  }

  private static bucketKey(dbno: number, rootKey: string): string {
    return `${dbno}:${rootKey}`;
  }

  addToScene(scene: THREE.Scene): void {
    if (this.group.parent !== scene) {
      scene.add(this.group);
    }
  }

  removeFromScene(): void {
    this.group.parent?.remove(this.group);
  }

  /** 同步 `DTXLayer.getGlobalModelMatrix()`（mm → m 缩放与 recenter 居中）。 */
  setGlobalModelMatrix(matrix: THREE.Matrix4): void {
    this.group.matrixAutoUpdate = false;
    this.group.matrix.copy(matrix);
    this.group.matrixWorldNeedsUpdate = true;
  }

  getGlobalModelMatrix(): THREE.Matrix4 {
    return this.group.matrix.clone();
  }

  /** 返回当前全部已加载线段的原始（E3D 毫米）包围盒；无有效线段时返回空 Box3。 */
  getRawBoundingBox(): THREE.Box3 {
    const box = new THREE.Box3();
    for (const bucket of this.roots.values()) {
      for (const seg of bucket.meshes.values()) {
        if (!seg.geometry.boundingBox) seg.geometry.computeBoundingBox();
        if (seg.geometry.boundingBox && !seg.geometry.boundingBox.isEmpty()) {
          box.union(seg.geometry.boundingBox);
        }
      }
    }
    return box;
  }

  /** 返回应用 `globalModelMatrix` 后的设计世界坐标包围盒（供纯线框根自动居中与相机取景）。 */
  getWorldBoundingBox(): THREE.Box3 {
    const raw = this.getRawBoundingBox();
    if (raw.isEmpty()) return raw;
    return raw.applyMatrix4(this.group.matrix);
  }

  getKindVisibility(): LineKindVisibility {
    return { ...this.visibility };
  }

  setKindVisible(kind: ModelLineKind, visible: boolean): void {
    if (this.visibility[kind] === visible) return;
    this.visibility[kind] = visible;
    for (const bucket of this.roots.values()) {
      const seg = bucket.meshes.get(kind);
      if (seg) {
        seg.visible = bucket.visible && visible;
      }
    }
  }

  /** 替换 `(dbno, rootKey)` 下的全部 3D 线框，按 `kind` 合批建单 `THREE.LineSegments`。 */
  setRootLines(dbno: number, rootKey: string, groups: readonly DecodedLineGroup[]): number {
    if (this.disposed) return 0;
    const key = LineOverlayLayer.bucketKey(dbno, rootKey);
    const prevVisible = this.roots.get(key)?.visible ?? true;
    this.removeRoot(dbno, rootKey);

    if (groups.length === 0) return 0;

    // 按 LineKind 聚合同一根名下的全部线段
    const byKind = new Map<ModelLineKind, { chunks: Float32Array[]; totalFloats: number }>();
    for (const g of groups) {
      if (g.points.length < 6) continue;
      let acc = byKind.get(g.kind);
      if (!acc) {
        acc = { chunks: [], totalFloats: 0 };
        byKind.set(g.kind, acc);
      }
      acc.chunks.push(g.points);
      acc.totalFloats += g.points.length;
    }

    if (byKind.size === 0) return 0;

    const meshes = new Map<ModelLineKind, THREE.LineSegments>();
    let totalSegments = 0;

    for (const [kind, acc] of byKind) {
      const merged =
        acc.chunks.length === 1
          ? acc.chunks[0]!
          : (() => {
              const out = new Float32Array(acc.totalFloats);
              let off = 0;
              for (const c of acc.chunks) {
                out.set(c, off);
                off += c.length;
              }
              return out;
            })();
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(merged, 3));
      geom.computeBoundingBox();
      geom.computeBoundingSphere();

      const seg = new THREE.LineSegments(geom, this.materials[kind]);
      seg.name = `e3d-lines:${dbno}:${rootKey}:${kind}`;
      seg.frustumCulled = true;
      seg.renderOrder = 2;
      seg.visible = prevVisible && this.visibility[kind];
      // 禁用 raycast：线框绝不参与拾取、选中、悬停或 X 光材质替换
      seg.raycast = NOOP_RAYCAST;
      seg.userData = {
        isE3dLineOverlay: true,
        excludeFromXray: true,
        dbno,
        rootKey,
        kind,
      };
      this.group.add(seg);
      meshes.set(kind, seg);
      totalSegments += Math.floor(merged.length / 6);
    }

    this.roots.set(key, {
      dbno,
      rootKey,
      visible: prevVisible,
      meshes,
      totalSegments,
    });
    return totalSegments;
  }

  hasRoot(dbno: number, rootKey: string): boolean {
    return this.roots.has(LineOverlayLayer.bucketKey(dbno, rootKey));
  }

  setRootVisible(dbno: number, rootKey: string, visible: boolean): void {
    const bucket = this.roots.get(LineOverlayLayer.bucketKey(dbno, rootKey));
    if (!bucket) return;
    bucket.visible = visible;
    for (const [kind, seg] of bucket.meshes) {
      seg.visible = visible && this.visibility[kind];
    }
  }

  removeRoot(dbno: number, rootKey: string): void {
    const key = LineOverlayLayer.bucketKey(dbno, rootKey);
    const bucket = this.roots.get(key);
    if (!bucket) return;
    for (const seg of bucket.meshes.values()) {
      this.group.remove(seg);
      seg.geometry.dispose();
    }
    bucket.meshes.clear();
    this.roots.delete(key);
  }

  removeDbno(dbno: number): void {
    const targets: string[] = [];
    for (const bucket of this.roots.values()) {
      if (bucket.dbno === dbno) targets.push(bucket.rootKey);
    }
    for (const rootKey of targets) {
      this.removeRoot(dbno, rootKey);
    }
  }

  clear(): void {
    for (const bucket of this.roots.values()) {
      for (const seg of bucket.meshes.values()) {
        this.group.remove(seg);
        seg.geometry.dispose();
      }
      bucket.meshes.clear();
    }
    this.roots.clear();
  }

  getStats(): LineOverlayStats {
    let batchCount = 0;
    let totalSegments = 0;
    for (const bucket of this.roots.values()) {
      batchCount += bucket.meshes.size;
      totalSegments += bucket.totalSegments;
    }
    return {
      rootCount: this.roots.size,
      batchCount,
      totalSegments,
    };
  }

  dispose(): void {
    this.clear();
    this.removeFromScene();
    for (const kind of MODEL_LINE_KINDS) {
      this.materials[kind].dispose();
    }
    this.disposed = true;
  }
}
