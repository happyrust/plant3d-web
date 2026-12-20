import {
  Box3, BufferAttribute, BufferGeometry, DoubleSide, Group, Matrix4, Mesh, MeshBasicMaterial, Vector3,
} from 'three';

import { motionMatrix, type RotationPath } from './rigidMotion';

import type { XYZ } from '../access/envelopes';
import type { DtxCompatViewer } from '@/viewer/dtx/DtxCompatViewer';

import { getModelSource } from '@/model-source';
import { composeInstanceMatrix } from '@/model-source/genModelV1/instanceMapping';
import { collectRecordsByAncestor } from '@/model-source/genModelV1/modelRecords';
import { parseMeshGeometry } from '@/utils/parseMeshGeometry';

/** 只读取现有记录。每次试算独立持有临时几何，不改场景内的原始实例。 */
export async function previewMeshes(viewer: DtxCompatViewer, ids: string[], signal: AbortSignal, targets: readonly string[] = []) {
  const root = new Group(), moving = new Group();
  const material = new MeshBasicMaterial({
    transparent:true, opacity:0.48, side:DoubleSide, color:'#00a4a6', depthWrite:false,
  });
  const cache = new Map<string, BufferGeometry>();
  const bounds = new Box3();
  const frame = viewer.__dtxLayer.getGlobalModelMatrix().clone();
  root.matrixAutoUpdate = false;
  root.matrix.copy(frame);
  root.add(moving);
  root.name = '净空临时移位';
  let release: (() => void) | undefined;
  function dispose() {
    release?.();
    root.removeFromParent();
    for (const geometry of cache.values()) geometry.dispose();
    cache.clear();
    material.dispose();
    viewer.requestRender?.();
  }
  try {
    let bytes = 0;
    const source = getModelSource();
    for (const id of ids) {
      signal.throwIfAborted();
      const records = await collectRecordsByAncestor(id, {signal});
      if (records.pending.length || records.truncatedRoots.length || records.empty.length
        || !records.items.length || Object.keys(records.errors).length) throw new Error('实例记录不全');
      for (const item of records.items) {
        if (!item.insts.length || !item.world_trans) throw new Error('构件几何不全');
        for (const instance of item.insts) {
          const hash = instance.geo_hash;
          if (!hash || instance.is_invalid_tubi || moving.children.length >= 1024) throw new Error('实例缺失或数量过多');
          let geometry = cache.get(hash);
          if (!geometry) {
            const res = await fetch(source.meshes.meshUrl(hash, ''), {signal});
            if (!res.ok) throw new Error('无法读取网格');
            const blob = await res.arrayBuffer();
            bytes += blob.byteLength;
            if (bytes > 64 * 1024 * 1024) throw new Error('模型较大');
            const data = parseMeshGeometry(blob);
            if (!data?.positions.length || !data.indices.length) throw new Error('网格无效');
            geometry = new BufferGeometry();
            cache.set(hash, geometry);
            geometry.setAttribute('position', new BufferAttribute(data.positions, 3));
            geometry.setIndex(new BufferAttribute(data.indices, 1));
            geometry.computeBoundingBox();
          }
          const transform = new Matrix4().fromArray(composeInstanceMatrix(item.world_trans, instance.transform));
          if (!transform.elements.every(Number.isFinite) || !transform.determinant() || !geometry.boundingBox) throw new Error('实例变换无效');
          bounds.union(geometry.boundingBox.clone().applyMatrix4(transform));
          const mesh = new Mesh(geometry, material);
          mesh.matrixAutoUpdate = false;
          mesh.matrix.copy(transform);
          mesh.raycast = () => undefined;
          moving.add(mesh);
        }
      }
    }
    signal.throwIfAborted();
    if (bounds.isEmpty() || ![...bounds.min.toArray(),...bounds.max.toArray()].every(Number.isFinite)) throw new Error('未取得实体边界');
    release = viewer.scene?.followMeasurementVisibility?.([...ids, ...targets], show => { root.visible = show; });
    viewer.__dtxViewer.scene.add(root);
    const move = (offset: XYZ, rotation?: RotationPath, degrees=0) => {
      moving.matrixAutoUpdate=false;
      moving.matrix.copy(motionMatrix(offset,rotation,degrees));
      moving.updateMatrixWorld(true);
      viewer.requestRender?.();
    };
    return { move, dispose, center:bounds.getCenter(new Vector3()), count:moving.children.length };
  } catch (error) {
    dispose();
    throw error;
  }
}
