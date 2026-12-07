import { describe, expect, it, vi } from 'vitest';

import { BoxGeometry, Matrix4, Scene } from 'three';

import { CivilTranslucencyOverlay } from './CivilTranslucencyOverlay';

import type { CivilTranslucentRole } from './civilTranslucency';

import { DTXLayer } from '@/utils/three/dtx/DTXLayer';

describe('CivilTranslucencyOverlay', () => {
  it('supports >130 distinct geoHashes without LRU eviction and frees geometries via refcount', () => {
    const scene = new Scene();
    const layer = new DTXLayer({ maxVertices: 20000, maxIndices: 60000, maxObjects: 200 });
    const desired = new Map<string, CivilTranslucentRole>();

    for (let i = 0; i < 135; i++) {
      const geoHash = `box_${i}`;
      const objectId = `o:100_${i}:0`;
      layer.addGeometry(geoHash, new BoxGeometry(1 + i * 0.01, 1, 1));
      layer.addObject(objectId, geoHash, new Matrix4().makeTranslation(i * 2, 0, 0));
      desired.set(objectId, 'global');
    }

    const overlay = new CivilTranslucencyOverlay(0.22);
    overlay.attach(scene, layer.getGlobalModelMatrix());
    const changed = overlay.sync(layer, desired);

    expect(changed).toBe(true);
    expect(overlay.getSnapshot()).toMatchObject({
      activeCount: 135,
      globalCount: 135,
      selectedCount: 0,
      cachedGeoCount: 135,
    });
    expect(overlay.rootGroup.children).toHaveLength(270);

    overlay.clear();
    expect(overlay.getSnapshot()).toMatchObject({
      activeCount: 0,
      cachedGeoCount: 0,
    });
    expect(overlay.rootGroup.children).toHaveLength(0);
    overlay.dispose();
  });

  it('swaps materials in place when switching between global and selected roles', () => {
    const scene = new Scene();
    const layer = new DTXLayer({ maxVertices: 128, maxIndices: 256, maxObjects: 8 });
    layer.addGeometry('wall_geo', new BoxGeometry(2, 3, 0.2));
    layer.addObject('o:100_1:0', 'wall_geo', new Matrix4());

    const overlay = new CivilTranslucencyOverlay(0.24);
    overlay.attach(scene, layer.getGlobalModelMatrix());

    overlay.sync(layer, new Map([['o:100_1:0', 'global']]));
    const firstFill = overlay.rootGroup.getObjectByName('civil_fill_o:100_1:0') as any;
    const firstEdge = overlay.rootGroup.getObjectByName('civil_edge_o:100_1:0') as any;
    const globalFillMat = firstFill.material;
    const globalEdgeMat = firstEdge.material;
    expect(firstFill.userData).toMatchObject({
      isCivilTranslucentOverlay: true,
      sglHandle: true,
      sglEdges: false,
      objectId: 'o:100_1:0',
    });
    expect(() => firstFill.raycast({} as any, [])).not.toThrow();

    overlay.sync(layer, new Map([['o:100_1:0', 'selected']]));
    expect(overlay.rootGroup.getObjectByName('civil_fill_o:100_1:0')).toBe(firstFill);
    expect(overlay.rootGroup.getObjectByName('civil_edge_o:100_1:0')).toBe(firstEdge);
    expect(firstFill.material).not.toBe(globalFillMat);
    expect(firstEdge.material).not.toBe(globalEdgeMat);
    expect(overlay.getSnapshot()).toMatchObject({
      activeCount: 1,
      selectedCount: 1,
      globalCount: 0,
    });

    overlay.setOpacity(0.5);
    expect(firstFill.material.opacity).toBeCloseTo(0.5, 5);
    expect(globalFillMat.opacity).toBeCloseTo(0.5 * 0.78, 5);

    overlay.sync(layer, new Map([['o:100_1:0', 'global']]));
    expect(firstFill.material).toBe(globalFillMat);
    expect(firstEdge.material).toBe(globalEdgeMat);

    overlay.dispose();
  });

  it('excludes hidden objects and restores them when made visible again', () => {
    const scene = new Scene();
    const layer = new DTXLayer({ maxVertices: 128, maxIndices: 256, maxObjects: 8 });
    layer.addGeometry('wall_geo', new BoxGeometry(2, 3, 0.2));
    layer.addObject('o:100_1:0', 'wall_geo', new Matrix4());

    const overlay = new CivilTranslucencyOverlay();
    overlay.attach(scene, layer.getGlobalModelMatrix());
    const desired = new Map<string, CivilTranslucentRole>([['o:100_1:0', 'selected']]);

    overlay.sync(layer, desired);
    expect(overlay.isActiveObjectId('o:100_1:0')).toBe(true);

    layer.setObjectVisible('o:100_1:0', false);
    overlay.sync(layer, desired);
    expect(overlay.isActiveObjectId('o:100_1:0')).toBe(false);
    expect(overlay.getSnapshot().cachedGeoCount).toBe(0);

    layer.setObjectVisible('o:100_1:0', true);
    overlay.sync(layer, desired);
    expect(overlay.isActiveObjectId('o:100_1:0')).toBe(true);

    const removeSpy = vi.spyOn(scene, 'remove');
    overlay.dispose();
    expect(removeSpy).toHaveBeenCalledWith(overlay.rootGroup);
  });

  it('skips invalid geometry slices with non-finite positions or out-of-bounds indices', () => {
    const scene = new Scene();
    const layer = new DTXLayer({ maxVertices: 128, maxIndices: 256, maxObjects: 8 });
    layer.addGeometry('bad_geo', new BoxGeometry(1, 1, 1));
    layer.addObject('o:100_9:0', 'bad_geo', new Matrix4());

    vi.spyOn(layer, 'getGeometryRawSlice').mockReturnValueOnce({
      positions: new Float32Array([0, 0, 0, Number.NaN, 1, 0, 0, 1, 1]),
      indices: new Uint32Array([0, 1, 2]),
    });

    const overlay = new CivilTranslucencyOverlay();
    overlay.attach(scene, layer.getGlobalModelMatrix());
    const desired = new Map<string, CivilTranslucentRole>([['o:100_9:0', 'selected']]);

    expect(() => overlay.sync(layer, desired)).not.toThrow();
    expect(overlay.getSnapshot().activeCount).toBe(0);

    vi.spyOn(layer, 'getGeometryRawSlice').mockReturnValueOnce({
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 99]),
    });
    expect(() => overlay.sync(layer, desired)).not.toThrow();
    expect(overlay.getSnapshot().activeCount).toBe(0);

    overlay.dispose();
  });
});
