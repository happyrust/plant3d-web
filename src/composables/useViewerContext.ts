import { shallowRef, type Ref, type ShallowRef } from 'vue';

import type { UseAnnotationThreeReturn } from './useAnnotationThree';
import type { useDtxTools } from './useDtxTools';
import type { UsePtsetVisualizationThreeReturn } from './usePtsetVisualizationThree';
import type { useToolStore } from './useToolStore';
import type { useXeokitMeasurementTools } from './useXeokitMeasurementTools';
import type { ReviewModelContext } from '@/components/review/reviewModelContext';
import type { DimensionSystem } from '@/dimension';
import type { DtxCompatViewer } from '@/viewer/dtx/DtxCompatViewer';

export type ViewerContext = {
  viewerRef: ShallowRef<DtxCompatViewer | null>;
  overlayContainerRef: ShallowRef<HTMLElement | null>;
  tools: ShallowRef<ReturnType<typeof useDtxTools> | null>;
  xeokitMeasurementTools: ShallowRef<ReturnType<typeof useXeokitMeasurementTools> | null>;
  store: ShallowRef<ReturnType<typeof useToolStore> | null>;
  viewerError: ShallowRef<string | null>;
  ptsetVis: ShallowRef<UsePtsetVisualizationThreeReturn | null>;
  annotationSystem: ShallowRef<UseAnnotationThreeReturn | null>;
  dimensionSystem: ShallowRef<DimensionSystem | null>;
  ensureReviewModelContext?: ShallowRef<((context: ReviewModelContext, shouldApply: () => boolean) => Promise<void>) | null>;
  /** 三维里正显示历史版本对比（A / B 投影，含装载中和装载失败）。由 ViewerPanel 写入。 */
  modelUnitCompareActive: ShallowRef<boolean>;
};

const globalViewerContext: ViewerContext = {
  viewerRef: shallowRef(null),
  overlayContainerRef: shallowRef(null),
  tools: shallowRef(null),
  xeokitMeasurementTools: shallowRef(null),
  store: shallowRef(null),
  viewerError: shallowRef(null),
  ptsetVis: shallowRef(null),
  annotationSystem: shallowRef(null),
  dimensionSystem: shallowRef(null),
  ensureReviewModelContext: shallowRef(null),
  modelUnitCompareActive: shallowRef(false),
};

export function useViewerContext(): ViewerContext {
  return globalViewerContext;
}

export type WaitForViewerReadyOptions = {
  timeoutMs?: number;
  intervalMs?: number;
  viewerRef?: Ref<unknown | null>;
};

export async function waitForViewerReady(options: WaitForViewerReadyOptions = {}): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? 4000;
  const intervalMs = options.intervalMs ?? 50;
  const viewerRef = options.viewerRef ?? globalViewerContext.viewerRef;
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    if (viewerRef.value) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  return false;
}

export type ShowModelByRefnosFailItem = {
  refno: string;
  error: string | null;
};

export type ShowModelByRefnosResult = {
  ok: string[];
  fail: ShowModelByRefnosFailItem[];
  error: string | null;
  /** `shouldApply` 在加载完成时拒了：模型照常加载，但高亮 / 飞行没做 */
  suppressed?: boolean;
};

export type ShowModelByRefnosOptions = {
  refnos: string[];
  flyTo?: boolean;
  highlight?: boolean;
  requestId?: string;
  timeoutMs?: number;
  ensureViewerReady?: boolean;
  readyTimeoutMs?: number;
  viewerRef?: Ref<unknown | null>;
  /**
   * U0 回执守卫（方案 §3.6「旧 scopeEpoch 的回调不得更新当前任务的高亮 / 相机」）：模型加载完、要动相机 / 高亮 / 选择之前
   * 问一次；返回 false 就只加载不动视口。调用方一般传 `() => draftSession.isTransientReceiptCurrent(stamp)`。
   */
  shouldApply?: () => boolean;
};

export function applyLoadedModelHighlight(options: {
  viewer: DtxCompatViewer;
  refnos: string[];
  flyTo: boolean;
  setSelectedRefnos: (refnos: string[]) => void;
}): boolean {
  const refnos = [...new Set(options.refnos.map((refno) => refno.trim()).filter(Boolean))];
  if (refnos.length === 0) return false;

  const previous = [...options.viewer.scene.selectedObjectIds];
  if (previous.length > 0) options.viewer.scene.setObjectsSelected(previous, false);
  const subtree = options.viewer.scene.getSubtreeRefnos?.(refnos) ?? [];
  const highlightRefnos = subtree.length > 0 ? subtree : refnos;
  options.viewer.scene.ensureRefnos(highlightRefnos);
  options.setSelectedRefnos(refnos);
  options.viewer.scene.setObjectsSelected(highlightRefnos, true);

  const aabb = options.viewer.scene.getSubtreeAABB?.(refnos) ?? options.viewer.scene.getAABB(highlightRefnos);
  if (options.flyTo && aabb) {
    options.viewer.cameraFlight.flyTo({ aabb, duration: 0.8, fit: true });
  }
  return true;
}

function createRequestId(prefix: string): string {
  const randomSuffix = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now()}-${randomSuffix}`;
}

export async function showModelByRefnosWithAck(options: ShowModelByRefnosOptions): Promise<ShowModelByRefnosResult> {
  const {
    refnos,
    flyTo = true,
    highlight = false,
    timeoutMs = 10_000,
    requestId = createRequestId('show-model-by-refnos'),
    ensureViewerReady = true,
    readyTimeoutMs = 4_000,
    viewerRef,
    shouldApply,
  } = options;

  if (!Array.isArray(refnos) || refnos.length === 0) {
    return { ok: [], fail: [], error: '缺少 refnos' };
  }

  if (ensureViewerReady) {
    const ready = await waitForViewerReady({ timeoutMs: readyTimeoutMs, viewerRef });
    if (!ready) {
      return { ok: [], fail: [], error: 'Viewer panel did not become ready in time' };
    }
  }

  if (typeof window === 'undefined') {
    return { ok: [], fail: [], error: 'window is unavailable' };
  }

  return await new Promise<ShowModelByRefnosResult>((resolve) => {
    const onDone = (event: Event) => {
      const detail = (event as CustomEvent<{
        requestId?: string;
        ok?: string[];
        fail?: ShowModelByRefnosFailItem[];
        error?: string | null;
        suppressed?: boolean;
      }>).detail;
      if (detail?.requestId !== requestId) {
        return;
      }
      window.clearTimeout(timeout);
      window.removeEventListener('showModelByRefnosDone', onDone as EventListener);
      resolve({
        ok: Array.isArray(detail?.ok) ? detail.ok : [],
        fail: Array.isArray(detail?.fail) ? detail.fail : [],
        error: detail?.error ?? null,
        ...(detail?.suppressed ? { suppressed: true } : {}),
      });
    };

    const timeout = window.setTimeout(() => {
      window.removeEventListener('showModelByRefnosDone', onDone as EventListener);
      resolve({ ok: [], fail: [], error: 'Viewer load timed out' });
    }, timeoutMs);

    window.addEventListener('showModelByRefnosDone', onDone as EventListener);
    window.dispatchEvent(new CustomEvent('showModelByRefnos', {
      detail: {
        refnos,
        flyTo,
        highlight,
        requestId,
        ...(shouldApply ? { shouldApply } : {}),
      },
    }));
  });
}
