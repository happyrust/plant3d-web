import { describe, expect, it, vi } from 'vitest';

import * as THREE from 'three';

import { LineOverlayLayer } from './lineOverlayLayer';

import type { DecodedLineGroup } from '@/model-source/genModelV1/modelLines';

function group(
  rootKey: string,
  dbno: number,
  kind: DecodedLineGroup['kind'],
  points: number[],
): DecodedLineGroup {
  return {
    rootKey,
    rootRaw: rootKey.replace('_', '/'),
    dbnum: dbno,
    kind,
    entryCount: 1,
    segmentCount: points.length / 6,
    worldBounds: [
      [0, 0, 0],
      [1000, 1000, 1000],
    ],
    points: new Float32Array(points),
  };
}

describe('LineOverlayLayer (Three.js batched LineSegments)', () => {
  it('batches segments by (dbno, rootKey, kind), applies D1 default visibility, and disables raycast', () => {
    const scene = new THREE.Scene();
    const layer = new LineOverlayLayer();
    layer.addToScene(scene);

    const segs = layer.setRootLines(250212, '250212_1', [
      group('250212_1', 250212, 'terrain', [0, 0, 0, 1000, 0, 0]),
      group('250212_1', 250212, 'terrain', [0, 1000, 0, 1000, 1000, 0]),
      group('250212_1', 250212, 'centreline', [0, 0, 0, 0, 0, 500]),
    ]);
    expect(segs).toBe(3);
    expect(layer.getStats()).toEqual({ rootCount: 1, batchCount: 2, totalSegments: 3 });

    const children = layer.group.children as THREE.LineSegments[];
    const terrainObj = children.find((c) => c.userData.kind === 'terrain')!;
    const clObj = children.find((c) => c.userData.kind === 'centreline')!;
    expect(terrainObj.visible).toBe(true);
    expect(clObj.visible).toBe(false);
    expect(terrainObj.userData.excludeFromXray).toBe(true);

    // 禁用 raycast：射线穿透线框不命中任何对象
    const raycaster = new THREE.Raycaster(new THREE.Vector3(500, 0, 100), new THREE.Vector3(0, 0, -1));
    expect(raycaster.intersectObject(layer.group, true)).toEqual([]);

    // 切换图层开关与单根显隐联动
    layer.setKindVisible('centreline', true);
    expect(clObj.visible).toBe(true);
    layer.setRootVisible(250212, '250212_1', false);
    expect(terrainObj.visible).toBe(false);
    expect(clObj.visible).toBe(false);
    layer.setRootVisible(250212, '250212_1', true);
    expect(terrainObj.visible).toBe(true);
    expect(clObj.visible).toBe(true);

    layer.dispose();
  });

  it('strictly disposes BufferGeometry on removeRoot, removeDbno, and dispose without GPU leaks', () => {
    const layer = new LineOverlayLayer();
    layer.setRootLines(251007, '251007_12', [
      group('251007_12', 251007, 'grid', [0, 0, 0, 100, 0, 0]),
    ]);
    layer.setRootLines(250212, '250212_1', [
      group('250212_1', 250212, 'terrain', [0, 0, 0, 0, 100, 0]),
    ]);

    const geoms = (layer.group.children as THREE.LineSegments[]).map((c) => c.geometry);
    const spies = geoms.map((g) => vi.spyOn(g, 'dispose'));

    layer.removeRoot(251007, '251007_12');
    expect(spies[0]).toHaveBeenCalledTimes(1);
    expect(spies[1]).toHaveBeenCalledTimes(0);
    expect(layer.hasRoot(251007, '251007_12')).toBe(false);
    expect(layer.hasRoot(250212, '250212_1')).toBe(true);

    layer.removeDbno(250212);
    expect(spies[1]).toHaveBeenCalledTimes(1);
    expect(layer.getStats()).toEqual({ rootCount: 0, batchCount: 0, totalSegments: 0 });

    layer.dispose();
  });

  it('syncs globalModelMatrix (mm -> m + recenter) with DTXLayer', () => {
    const layer = new LineOverlayLayer();
    layer.setRootLines(251007, '251007_12', [
      group('251007_12', 251007, 'grid', [1000, 2000, 3000, 5000, 6000, 7000]),
    ]);
    const m = new THREE.Matrix4().makeScale(0.001, 0.001, 0.001);
    m.setPosition(-1, -2, -3);
    layer.setGlobalModelMatrix(m);
    expect(layer.getGlobalModelMatrix().elements).toEqual(m.elements);
    const raw = layer.getRawBoundingBox();
    expect(raw.min.toArray()).toEqual([1000, 2000, 3000]);
    expect(raw.max.toArray()).toEqual([5000, 6000, 7000]);
    const world = layer.getWorldBoundingBox();
    expect(world.min.x).toBeCloseTo(0, 5);
    expect(world.max.x).toBeCloseTo(4, 5);
    layer.dispose();
  });
});
