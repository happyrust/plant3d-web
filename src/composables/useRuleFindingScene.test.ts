import { afterEach, describe, expect, it, vi } from 'vitest';
import { effectScope, shallowRef } from 'vue';

import { Color, Matrix4, PerspectiveCamera, Scene, Vector3 } from 'three';

import { resetRuleCheckOverlayStore } from './useRuleCheckOverlay';
import { useRuleFindingScene } from './useRuleFindingScene';

import type { UnifiedRuleViolation } from '@/api/ruleCheckApi';

const { ensure, context } = vi.hoisted(() => ({
  ensure: vi.fn(), context: { viewerRef: null as unknown },
}));
vi.mock('./useViewerContext', () => ({ useViewerContext: () => context }));
vi.mock('./useSpatialQuery', () => ({ useSpatialQuery: () => ({ ensureRefnosLoaded: ensure }) }));

const hit: UnifiedRuleViolation = {
  engine: 'spatial', ruleId: 'layout-001', key: 'one:42', issue: 1, discipline: '布置', severity: 'violation',
  title: '净距', requirement: '100 mm', sourceLabel: '1/1', targetLabel: '1/2', highlightRefnos: ['1_1', '1_2'],
  detail: '不足', accuracy: 'exact', exactSurfaceMm: 40,
  witness: { source_point: [1, 2, 3], target_point: [41, 2, 3], method: 'exact', intersects: false },
};
function viewerFixture() {
  const camera = new PerspectiveCamera(45, 1, 0.02, 1000);
  camera.position.set(20, 0, 60);
  const target = new Vector3(0, 4, 0);
  const scene = new Scene();
  const objects: Record<string, { visible: boolean; xrayed: boolean; selected: boolean }> = {
    '1_1': { visible: false, xrayed: true, selected: false },
    '1_2': { visible: true, xrayed: false, selected: true },
    '1_3': { visible: true, xrayed: false, selected: false },
  };
  const colors = new Map([['1_2', new Color(0x00ff00)]]);
  const viewer = {
    scene: {
      objects,
      getLoadedRefnos: () => Object.keys(objects),
      setObjectsVisible: (ids: string[], value: boolean) => ids.forEach(i => { objects[i]!.visible = value; }),
      setObjectsXRayed: (ids: string[], value: boolean) => ids.forEach(i => { objects[i]!.xrayed = value; }),
      getAABB: () => [0, 0, 0, 1, 2, 3],
    },
    __dtxLayer: {
      getGlobalModelMatrix: () => new Matrix4().makeScale(0.001, 0.001, 0.001),
      getAllObjectIds: () => Object.keys(objects),
      getObject: (id: string) => ({ hasColorOverride: colors.has(id) }),
      getObjectColor: (id: string) => colors.get(id) ?? new Color(0xaaaaaa),
      setObjectColor: (id: string, color: Color) => colors.set(id, color),
      resetObjectColor: (id: string) => colors.delete(id),
    },
    cameraFlight: { flyTo: vi.fn(() => { camera.position.set(2, 2, 2); target.set(0, 0, 0); camera.far = 500; }) },
    __dtxViewer: { scene, camera, controls: { target }, cancelFlyTo: vi.fn(),
      flyTo: (eye: Vector3, center: Vector3) => { camera.position.copy(eye); target.copy(center); } },
  };
  context.viewerRef = shallowRef(viewer);
  return { colors, objects, viewer, scene, target, camera };
}

describe('finding scene', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    ensure.mockReset();
    resetRuleCheckOverlayStore();
  });

  it('preserves camera, visibility, selection, xray and explicit overrides and removes the measured line', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const { colors, objects, scene, camera, target } = viewerFixture();
    const initial = structuredClone(objects);
    const life = effectScope();
    const api = life.run(useRuleFindingScene)!;
    await api.focus(hit, true);
    const group = scene.getObjectByName('rule-check-witness')!;
    expect(group.children).toHaveLength(3);
    expect(group.scale.x).toBeCloseTo(0.001);
    expect(objects['1_3']?.xrayed).toBe(true);
    expect(objects['1_1']?.visible).toBe(true);
    expect(colors.get('1_2')?.getHexString()).toBe('f97316');
    objects['1_4'] = { visible: true, xrayed: false, selected: false };
    await api.focus({ ...hit, accuracy: 'aabb' });
    expect(scene.children).toHaveLength(0);
    await api.focus({ ...hit, witness: undefined });
    expect(scene.children).toHaveLength(0);
    await api.focus({ ...hit, witness: { ...hit.witness!, target_point: [NaN, 0, 0] } });
    expect(scene.children).toHaveLength(0);
    life.stop();
    expect(camera.position.toArray()).toEqual([20, 0, 60]);
    expect(camera.far).toBe(1000);
    expect(target.toArray()).toEqual([0, 4, 0]);
    expect(objects).toMatchObject(initial);
    expect(objects['1_4']!.visible).toBe(false);
    expect([...colors.keys()]).toEqual(['1_2']);
    expect(colors.get('1_2')!.getHexString()).toBe('00ff00');
  });

  it('supersedes delayed loads and preserves evidence when the viewer cannot display an item', async () => {
    const { colors, viewer } = viewerFixture();
    let resolve!: () => void;
    ensure.mockImplementationOnce(() => new Promise<void>(done => { resolve = done; }));
    const life = effectScope();
    const api = life.run(useRuleFindingScene)!;
    const first = api.focus(hit);
    await api.focus({ ...hit, witness: undefined, highlightRefnos: ['1_3'] });
    resolve();
    await first;
    expect(ensure.mock.calls[0]![1].aborted).toBe(true);
    expect(viewer.cameraFlight.flyTo).toHaveBeenCalledTimes(1);
    expect(colors.has('1_1')).toBe(false);
    expect(colors.has('1_3')).toBe(true);
    ensure.mockRejectedValueOnce(new Error('offline'));
    await api.focus(hit);
    expect(api.notice.value).toContain('仍可查看文字证据');
    expect(colors.has('1_3')).toBe(false);
    life.stop();
  });
});
