import { watch, type Ref, type WatchStopHandle } from 'vue';

import type { RowPreview } from '../rows/preview';
import type { ClearanceRecord } from '@/clearance/domain/clearanceRecord';
import type { ExternalDimensionRecord } from '@/dimension';

import {
  CLEARANCE_EXTERNAL_SOURCE,
  clearanceRecordsToExternalDimensions,
} from '@/clearance/adapters/clearanceExternalDimensions';

/** 只用到尺寸系统的这一格，便于测试用假对象。 */
export type ClearanceDimensionSink = Readonly<{
  replaceExternalSource(source: 'clearance', records: readonly ExternalDimensionRecord[]): void;
  viewport?: Readonly<{
    getSelection?: () => string | null;
    setSelection(id: string | null): void;
  }>;
}>;

/**
 * store 里可见的 Clearance 记录 → 外部尺寸源 `clearance`（09-11 PR1.1 第 4 条：外部尺寸源只负责画）。
 * watch 记录 / 开关 / 尺寸系统 / 连排口径显示，任一变化整源替换。
 */
export function useClearanceDimensionSync(
  dimensionSystemRef: Ref<ClearanceDimensionSink | null>,
  clearanceStore: {
    visibleRecords: Readonly<Ref<readonly ClearanceRecord[]>>;
    showAnnotations: Readonly<Ref<boolean>>;
    activeId?: Ref<string | null>;
  },
  requestRender?: () => void,
  display: Readonly<{
    rowPreview?: Ref<RowPreview | null>;
    pipeRowBothMetrics?: Ref<boolean>;
    pipeRowKeyPoints?: Ref<boolean>;
    showIntersectionMarkers?: Ref<boolean>;
    surfaceEndMarkers?: Ref<boolean>;
  }> = {},
) {
  let lastSkipped = 0;

  function sync() {
    const system = dimensionSystemRef.value;
    if (!system) return;
    const preview = display.rowPreview?.value;
    if (!clearanceStore.showAnnotations.value && !preview) {
      system.replaceExternalSource(CLEARANCE_EXTERNAL_SOURCE, []);
      requestRender?.();
      return;
    }
    const persisted = clearanceStore.showAnnotations.value ? clearanceStore.visibleRecords.value : [];
    const result = clearanceRecordsToExternalDimensions(preview
      ? persisted.filter(r => !preview.mask.has(r.id)) : persisted, {
      pipeRowBothMetrics: display.pipeRowBothMetrics?.value ?? false,
      pipeRowKeyPoints: display.pipeRowKeyPoints?.value ?? false,
      showIntersectionMarkers: display.showIntersectionMarkers?.value ?? false,
      surfaceEndMarkers: display.surfaceEndMarkers?.value ?? false,
    });
    // 本轮预览和已保留记录共享一份外部尺寸源。显式统一偏移，连续尺寸不逐条交错。
    const temporary = preview ? clearanceRecordsToExternalDimensions(preview.records, {
      pipeRowMetric: preview.metric, offsetM: 0.24, showIntersectionMarkers: true,
    }).records : [];
    const projected = new Map(result.records.map(item => [item.id, item]));
    for (const item of temporary) projected.set(item.id, item);
    for (const note of preview?.notes ?? []) projected.set(note.id, note);
    system.replaceExternalSource(CLEARANCE_EXTERNAL_SOURCE, [...projected.values()]);
    if (result.skipped.length !== lastSkipped) {
      lastSkipped = result.skipped.length;
      if (result.skipped.length > 0 && import.meta.env.DEV) {
        console.debug('[clearance] records without a drawable dimension', result.skipped);
      }
    }
    requestRender?.();
  }

  function clear() {
    dimensionSystemRef.value?.replaceExternalSource(CLEARANCE_EXTERNAL_SOURCE, []);
    requestRender?.();
  }

  const stop: WatchStopHandle = watch(
    [dimensionSystemRef, clearanceStore.visibleRecords, clearanceStore.showAnnotations,
      () => display.pipeRowBothMetrics?.value, () => display.pipeRowKeyPoints?.value, () => display.rowPreview?.value],
    sync,
    { deep: true, immediate: true },
  );

  const stopActiveSync = clearanceStore.activeId
    ? watch(
      [dimensionSystemRef, clearanceStore.activeId],
      ([system, activeId]) => {
        if (!system?.viewport) return;
        if (activeId) {
          system.viewport.setSelection(`${CLEARANCE_EXTERNAL_SOURCE}:${activeId}`);
          return;
        }
        const current = system.viewport.getSelection?.();
        if (current === undefined || (current !== null && current.startsWith(`${CLEARANCE_EXTERNAL_SOURCE}:`))) {
          system.viewport.setSelection(null);
        }
      },
      { immediate: true },
    )
    : null;

  return {
    sync,
    clear,
    stop: () => {
      stop();
      stopActiveSync?.();
    },
  };
}
