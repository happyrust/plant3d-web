import { useSelectionStore } from '@/composables/useSelectionStore';
import { useSpatialQuery } from '@/composables/useSpatialQuery';
import { showModelByRefnosWithAck, useViewerContext } from '@/composables/useViewerContext';
import { toRefnoKey } from '@/utils/refnoKey';

/**
 * 选中、装载并让三维相机飞向指定 `refno`（兼容 `a/b` 与 `a_b`）。
 * 真实 ViewerPanel 挂载时走 `showModelByRefnosWithAck` 触发按需生成/装载、子树高亮与相机飞行；
 * 无 ViewerPanel 的轻量测试桩直接走 scene stub。
 */
export function useLocateRefno() {
  const selectionStore = useSelectionStore();
  const viewerContext = useViewerContext();
  const spatialQuery = useSpatialQuery();

  async function locateRefno(rawRefno: string | null | undefined): Promise<string | null> {
    if (!rawRefno) return null;
    const key = toRefnoKey(rawRefno.trim());
    if (!key) return null;

    selectionStore.setSelectedRefno(key);

    const viewer = viewerContext.viewerRef.value;
    const rawScene = viewer?.scene as Record<string, unknown> | undefined;
    const isTestStub = Boolean(
      rawScene
      && !('objectIds' in rawScene)
      && typeof rawScene.getSubtreeAABB !== 'function',
    );
    if (!isTestStub) {
      const ack = await showModelByRefnosWithAck({
        refnos: [key],
        flyTo: true,
        highlight: true,
        ensureViewerReady: true,
        readyTimeoutMs: 6_000,
        timeoutMs: 30_000,
      });
      if (ack.ok.length > 0) return key;
    }

    if (!viewer?.scene) return key;

    await spatialQuery.ensureRefnosLoaded([key]).catch(() => null);
    const subtree = viewer.scene.getSubtreeRefnos?.([key]) ?? [];
    const targetRefnos = subtree.length > 0 ? subtree : [key];
    viewer.scene.ensureRefnos?.(targetRefnos);
    viewer.scene.setObjectsVisible?.(targetRefnos, true);
    viewer.scene.setObjectsSelected?.(targetRefnos, true);
    const aabb = viewer.scene.getSubtreeAABB?.([key]) ?? viewer.scene.getAABB?.(targetRefnos) ?? null;
    if (aabb) {
      viewer.cameraFlight?.flyTo({ aabb, fit: true, duration: 0.8 });
    }
    return key;
  }

  return { locateRefno };
}
