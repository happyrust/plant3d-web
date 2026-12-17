<script setup lang="ts">
import { computed, nextTick, ref, watch, type ComponentPublicInstance, type Ref } from 'vue';

import { useClearanceStore } from '@/clearance/stores/useClearanceStore';
import MeasurementAidPanel from '@/components/tools/MeasurementAidPanel.vue';
import MeasurementDatum from '@/components/tools/MeasurementDatum.vue';
import MeasurementResultInspector from '@/components/tools/MeasurementResultInspector.vue';
import {
  computationWarningsText,
  measurementMethodBadge,
} from '@/composables/measurementMethodLabel';
import { useConfirmDialogStore } from '@/composables/useConfirmDialogStore';
import { useGetWorkMeasurementSync } from '@/composables/useGetWorkMeasurementSync';
import {
  MEASUREMENT_PICK_SOURCE_LABELS,
  clampMeasurementPickThreshold,
  type MeasurementPickSourceId,
} from '@/composables/useMeasurementPickSources';
import { useMeasurementReferenceFrameStore } from '@/composables/useMeasurementReferenceFrameStore';
import { usePipeDistanceStore } from '@/composables/usePipeDistanceStore';
import {
  type MeasurementRecord,
  type XeokitMeasurementRecord,
  useToolStore,
} from '@/composables/useToolStore';
import { useUnitSettingsStore } from '@/composables/useUnitSettingsStore';
import { useViewerContext } from '@/composables/useViewerContext';
import { useXeokitMeasurementStyleStore } from '@/composables/useXeokitMeasurementStyleStore';
import { resolveMeasurementDistanceFormat } from '@/measurement/units/measurementUnits';
import { emitCommand } from '@/ribbon/commandBus';
import { emitToast } from '@/ribbon/toastBus';
import {
  buildAngleSummary,
  buildDistanceSummary,
  formatMeasurementRecordLabel,
  formatMeasurementSummary,
} from '@/utils/xeokitMeasurementFormat';

type ToolsApi = {
  ready: Ref<boolean>;
  statusText: Ref<string>;
  flyToMeasurement: (id: string) => void;
  removeMeasurement: (id: string) => void;
};

const props = defineProps<{
  tools: ToolsApi;
}>();

const store = useToolStore();
const clearanceStore = useClearanceStore();
const pipeDistanceStore = usePipeDistanceStore();
const getWorkMeasurementSync = useGetWorkMeasurementSync();
const ctx = useViewerContext();

function measurementStaleOf(id: string) {
  void getWorkMeasurementSync.measurementStaleById?.value;
  return getWorkMeasurementSync.getMeasurementStale?.(id) ?? null;
}

function remeasure(id: string) {
  const result = getWorkMeasurementSync.remeasureMeasurement(id, {
    getGlobalMatrix: () => ctx.viewerRef.value?.__dtxLayer?.getGlobalModelMatrix().elements.slice() ?? null,
  });
  if (!result.ok) {
    emitToast({ message: result.reason, level: 'warning' });
  }
}
const xeokitTools = computed(() => ctx.xeokitMeasurementTools.value);
const measurementStyle = useXeokitMeasurementStyleStore();
const measurementReferenceFrame = useMeasurementReferenceFrameStore();
const unitSettings = useUnitSettingsStore();
const confirmDialog = useConfirmDialogStore();
const measurementRowEls = ref(new Map<string, HTMLElement>());
const measurementPickSourceRows: { id: MeasurementPickSourceId; description: string }[] = [
  { id: 'ptset', description: '绿色标记表示连接点。' },
  { id: 'mesh_pick_point', description: '取光标与模型表面的交点。' },
  { id: 'position', description: '构件坐标原点可能偏离端点或几何中心。' },
  { id: 'primitive_key_point', description: '选“型材线”可取端点或中点。' },
  { id: 'mesh_graphics', description: '选“网格”可取边或面。' },
  { id: 'tubing_axis', description: '选“常用”或“构件”可捕捉直管轴线。' },
  { id: 'design_aid', description: '选“辅助线面”可拾取本次绘制的线和面。' },
  { id: 'design_point', description: '选“常用”或“连接点”可取本级和上级构件的设计点。' },
];

const modes = [
  { mode: 'measure_distance', label: '距离' },
  { mode: 'measure_elevation_point', label: '点标高' },
  { mode: 'measure_elevation_delta', label: '高差' },
  { mode: 'measure_angle', label: '角度' },
] as const;

const isElevationMode = computed(() => store.toolMode.value === 'xeokit_measure_elevation_point'
  || store.toolMode.value === 'xeokit_measure_elevation_delta');

const isXeokitMode = computed(() => {
  return (
    store.toolMode.value === 'xeokit_measure_distance' ||
    store.toolMode.value === 'xeokit_measure_angle' ||
    store.toolMode.value === 'xeokit_measure_elevation_point' ||
    store.toolMode.value === 'xeokit_measure_elevation_delta'
  );
});

// 两组记录分别由各自的工具管理。退出取点后仍可查看、定位和隐藏已有结果。
const recordSource = ref<'xeokit' | 'classic'>('classic');
const hasXeokit = computed(() => !!xeokitTools.value && store.allXeokitMeasurements.value.length > 0);
const hasClassic = computed(() => store.measurements.value.length > 0);
watch([isXeokitMode, hasXeokit, hasClassic, store.toolMode], ([active, hasPoints, hasNearest, mode]) => {
  if (active || (hasPoints && !hasNearest)) recordSource.value = 'xeokit';
  else if (!hasPoints || mode.startsWith('measure_')) recordSource.value = 'classic';
}, { immediate: true });
const showXeokit = computed(() => recordSource.value === 'xeokit');
const canSwitchSource = computed(() => isXeokitMode.value ? hasClassic.value : hasXeokit.value && hasClassic.value);

const sorted = computed<(MeasurementRecord | XeokitMeasurementRecord)[]>(() => {
  const records = showXeokit.value
    ? [...store.allXeokitMeasurements.value]
    : [...store.measurements.value];
  return records.sort((a, b) => b.createdAt - a.createdAt);
});

const isMeasurementReady = computed(() => {
  return isXeokitMode.value
    ? (xeokitTools.value?.ready.value ?? false)
    : props.tools.ready.value;
});

const measurementStatusText = computed(() => ctx.viewerError.value || '等待模型加载…');

const selectedMeasurementId = computed(() =>
  showXeokit.value ? store.activeXeokitMeasurementId.value : store.activeMeasurementId.value,
);
const hasAnyMeasurements = computed(() => sorted.value.length > 0);
const hasHiddenMeasurements = computed(() => sorted.value.some((item) => !item.visible));
const allVisibilityLabel = computed(() => (
  hasHiddenMeasurements.value ? '全部显示' : '全部隐藏'
));
const canShowStyleSettings = computed(() => !!xeokitTools.value);
const activeDistanceAxes = computed(() => measurementReferenceFrame.axisLabels.value.join('/'));
const activeWrtLabel = computed(() => measurementReferenceFrame.resolvedLabel.value);
const showDistanceAxes = computed(() => measurementStyle.state.distanceMeasureVariant === 'shortest'
  ? measurementStyle.state.shortestShowAxisBreakdown : measurementStyle.state.distanceShowAxisBreakdown);
const distanceStylePreview = computed(() => {
  const items: string[] = [];
  if (measurementStyle.state.distanceKeepDimensions) items.push('保留历史尺寸');
  if (measurementStyle.state.distanceShowTotalLabel) items.push('总长标签');
  if (measurementStyle.state.distanceShowMarkers) items.push('端点');
  if (showDistanceAxes.value) {
    items.push(`${activeWrtLabel.value} ${activeDistanceAxes.value} 分量`);
  }
  return items.length > 0 ? items.join(' · ') : '仅保留主线';
});
const angleStylePreview = computed(() => {
  const items: string[] = [];
  if (measurementStyle.state.angleShowLabel) items.push('角度标签');
  if (measurementStyle.state.angleShowMarkers) items.push('端点');
  return items.length > 0 ? items.join(' · ') : '仅保留角度连线';
});
const elevationPointStylePreview = computed(() => {
  const items: string[] = [];
  if (measurementStyle.state.elevationPointShowAbsoluteLabel) items.push('绝对标高');
  if (measurementStyle.state.elevationPointShowRelativeLabel) items.push('相对基准');
  if (measurementStyle.state.elevationPointShowMarker) items.push('点标记');
  if (measurementStyle.state.elevationPointShowLeader) items.push('引线');
  return items.length > 0 ? items.join(' · ') : '隐藏标高内容';
});
const elevationDeltaStylePreview = computed(() => {
  const items: string[] = [];
  if (measurementStyle.state.elevationDeltaShowEndpointLabels) items.push('起终点标高');
  if (measurementStyle.state.elevationDeltaShowDeltaLabel) items.push('高差标签');
  if (measurementStyle.state.elevationDeltaShowVerticalGuide) items.push('竖向辅助线');
  if (measurementStyle.state.elevationDeltaShowMarkers) items.push('端点');
  return items.length > 0 ? items.join(' · ') : '隐藏标注内容';
});
function isApproximateMeasurement(record: MeasurementRecord | XeokitMeasurementRecord): boolean {
  return 'approximate' in record && Boolean(record.approximate);
}

/**
 * 近似徽章的说实话版（#59）：有 provenance 按 method 显示「估算最近距离 / 估算轴线距离 /
 * 中心线至包围盒距离 / 外表面净距」等真话；没有 provenance 的旧记录落回笼统「近似」。
 * 返回 '' 表示不挂徽章（精确方法不需要警示标）。
 */
function methodBadgeText(record: MeasurementRecord | XeokitMeasurementRecord): string {
  return measurementMethodBadge(record.provenance) || (isApproximateMeasurement(record) ? '近似' : '');
}

function measurementWarningsText(record: MeasurementRecord | XeokitMeasurementRecord): string {
  return computationWarningsText(record.provenance?.warnings);
}

const distanceFormat = computed(() => resolveMeasurementDistanceFormat(measurementStyle.state.measurementUnits, {
  unit: unitSettings.displayUnit.value,
  precision: unitSettings.precision.value,
}));

const recordRows = computed(() => {
  const unit = unitSettings.displayUnit.value;
  const precision = unitSettings.precision.value;
  const options = {
    referenceFrame: measurementReferenceFrame.resolvedFrame.value,
    angleUnits: measurementStyle.state.measurementAngleUnits,
    distanceFormat: showXeokit.value ? distanceFormat.value : undefined,
  };
  return sorted.value.map(record => ({
    record,
    label: formatMeasurementRecordLabel(record),
    summary: record.kind === 'distance'
      ? buildDistanceSummary(record, unit, precision, {
        ...options,
        showAxisBreakdown: 'shortest' in record && record.shortest
          ? measurementStyle.state.shortestShowAxisBreakdown : measurementStyle.state.distanceShowAxisBreakdown,
      })
      : record.kind === 'angle'
        ? buildAngleSummary(record, options)
        : { value: null, components: [], sources: [formatMeasurementSummary(record, unit, precision, options)] },
  }));
});

function getVisibilityActionLabel(visible: boolean): string {
  return visible ? '隐藏' : '恢复显示';
}

// Vue 的模板 ref 回调签名是 `Element | ComponentPublicInstance | null`（v-for 里传的是组件/元素实例）。
// 原实现只把 HTMLElement 收进表、其余 delete，这里把入参放宽到同一联合类型，
// 再走同一个 `instanceof HTMLElement` 判定，行为不变。
function setMeasurementRowRef(
  id: string,
  el: Element | ComponentPublicInstance | null,
) {
  if (el instanceof HTMLElement) {
    measurementRowEls.value.set(id, el);
    return;
  }
  measurementRowEls.value.delete(id);
}

function setMode(mode: 'none' | 'measure_distance' | 'measure_angle' | 'measure_elevation_point' | 'measure_elevation_delta') {
  if (!isXeokitMode.value && store.toolMode.value === mode) {
    store.setToolMode('none');
    return;
  }

  if (mode === 'none') {
    if (isXeokitMode.value) {
      xeokitTools.value?.deactivate();
      return;
    }
    store.setToolMode('none');
    return;
  }

  const nextMode =
    mode === 'measure_distance'
      ? 'xeokit_measure_distance'
      : mode === 'measure_angle'
        ? 'xeokit_measure_angle'
        : mode === 'measure_elevation_point'
          ? 'xeokit_measure_elevation_point'
          : 'xeokit_measure_elevation_delta';
  if (xeokitTools.value) {
    xeokitTools.value.activate(nextMode);
    return;
  }

  store.setToolMode(nextMode);
}

function toggleVisible(id: string, current: boolean) {
  if (showXeokit.value) {
    store.updateXeokitMeasurementVisible(id, !current);
    return;
  }
  store.updateMeasurementVisible(id, !current);
}

function toggleAllVisible() {
  const visible = hasHiddenMeasurements.value;
  if (showXeokit.value) {
    xeokitTools.value?.setAllMeasurementsVisible(visible);
    return;
  }
  for (const item of sorted.value) {
    store.updateMeasurementVisible(item.id, visible);
  }
}

function remove(id: string) {
  if (showXeokit.value) {
    xeokitTools.value?.removeMeasurement(id);
    return;
  }
  props.tools.removeMeasurement(id);
}

function fly(id: string) {
  if (showXeokit.value) {
    xeokitTools.value?.flyToMeasurement(id);
    return;
  }
  props.tools.flyToMeasurement(id);
}

function syncSelectedMeasurement(id: string | null) {
  const annotationSystem = ctx.annotationSystem.value;
  if (!annotationSystem) return;

  try {
    if (id) {
      if (showXeokit.value) {
        annotationSystem.selectAnnotation(`xmeas_${id}`);
      } else {
        annotationSystem.selectAnnotation(`meas_${id}`);
      }
      return;
    }

    if (
      annotationSystem.selectedId.value?.startsWith('xmeas_') ||
      annotationSystem.selectedId.value?.startsWith('meas_')
    ) {
      annotationSystem.selectAnnotation(null);
    }
  } catch {
    // ignore
  }
}

function selectMeasurement(id: string) {
  if (showXeokit.value) {
    store.activeXeokitMeasurementId.value = id;
    return;
  }
  store.activeMeasurementId.value = id;
}

async function clearMeasurements() {
  if (!hasAnyMeasurements.value) return;
  const useXeokit = showXeokit.value;
  const range = canSwitchSource.value ? (useXeokit ? '点选测量' : '其他测量') : '全部测量';
  const confirmed = await confirmDialog.open({
    title: '清空' + range,
    message: `确认删除 ${sorted.value.length} 条测量记录？删除后无法恢复。`,
    confirmText: '清空',
  });
  if (!confirmed || useXeokit !== showXeokit.value) return;

  if (showXeokit.value) {
    xeokitTools.value?.clearMeasurements();
    return;
  }
  store.clearMeasurements();
}

function openPipeDistanceTool(): void {
  emitCommand('panel.pipeDistance.open');
}

function startPipeToPipeSpacingTool(): void {
  emitCommand('measurement.pipe_to_pipe');
}

function updateMeasurementStyle(
  key:
    | 'distanceShowTotalLabel'
    | 'distanceKeepDimensions'
    | 'distanceShowMarkers'
    | 'distanceShowAxisBreakdown'
    | 'angleShowLabel'
    | 'angleShowMarkers'
    | 'elevationPointShowAbsoluteLabel'
    | 'elevationPointShowRelativeLabel'
    | 'elevationPointShowMarker'
    | 'elevationPointShowLeader'
    | 'elevationDeltaShowEndpointLabels'
    | 'elevationDeltaShowDeltaLabel'
    | 'elevationDeltaShowVerticalGuide'
    | 'elevationDeltaShowMarkers',
  checked: boolean,
) {
  measurementStyle.updateStyle({ [key]: checked });
}

function updateMeasurementPickSource(
  source: MeasurementPickSourceId,
  key: 'show' | 'snap',
  checked: boolean,
): void {
  measurementStyle.updateMeasurementPickSource(source, { [key]: checked });
}

function updateMeasurementPickSourceThreshold(source: MeasurementPickSourceId, raw: string): void {
  const clamped = clampMeasurementPickThreshold(raw);
  measurementStyle.updateMeasurementPickSource(source, { thresholdPx: clamped });
}

function resetMeasurementStyle() {
  measurementStyle.resetStyle();
}

watch(
  [selectedMeasurementId, showXeokit],
  ([id]) => {
    syncSelectedMeasurement(id);
    if (!id) return;
    nextTick(() => {
      measurementRowEls.value.get(id)?.scrollIntoView?.({
        block: 'nearest',
        inline: 'nearest',
      });
    });
  },
  { immediate: true },
);
</script>

<template>
  <div class="measure-pane m-dock" data-testid="measurement-panel">
    <div class="m-section">
      <div class="m-switch" role="group" aria-label="测量方式">
        <button v-for="entry in modes"
          :key="entry.mode"
          type="button"
          :data-testid="'measurement-mode-' + entry.mode"
          :disabled="!isMeasurementReady"
          :aria-pressed="store.toolMode.value === 'xeokit_' + entry.mode || store.toolMode.value === entry.mode"
          @click="setMode(entry.mode)">
          {{ entry.label }}
        </button>
        <button type="button" :disabled="!store.toolMode.value.includes('measure')" @click="setMode('none')">
          退出
        </button>
      </div>
      <p v-if="ctx.viewerError.value || !isMeasurementReady" class="m-warning" role="status">
        {{ measurementStatusText }}
      </p>
    </div>

    <MeasurementDatum v-if="isElevationMode" />
    <MeasurementResultInspector v-if="isXeokitMode" :persist-draft-result="xeokitTools?.persistDraftResult" />

    <div class="m-section" data-testid="measurement-pipe-distance-card">
      <div class="m-row m-between">
        <strong>管道测量</strong>
        <span class="m-subtle">
          已选
          <span data-testid="measurement-pipe-distance-selected-count">
            {{ pipeDistanceStore.selectedBranRefnos.value.length }}
          </span>
          根
        </span>
      </div>
      <div class="m-actions">
        <button type="button"
          data-testid="measurement-open-pipe-distance"
          title="检测管道外表面净距或连排间距"
          @click="openPipeDistanceTool">
          管道净距
        </button>
        <button type="button"
          data-testid="measurement-start-pipe-to-pipe"
          title="选择两根管道，测量平行直段中心距"
          @click="startPipeToPipeSpacingTool">
          管间中心距
        </button>
        <button type="button" data-testid="measurement-open-structure" @click="emitCommand('panel.spatialCompute')">
          结构净距
        </button>
      </div>
      <div v-if="
             pipeDistanceStore.isDetecting.value ||
               pipeDistanceStore.detectError.value ||
               pipeDistanceStore.results.value.length
           "
        class="m-row m-between"
        role="status">
        <span data-testid="measurement-pipe-distance-status" class="m-help">
          <template v-if="pipeDistanceStore.isDetecting.value">正在检测管道间净距</template>
          <span v-else-if="pipeDistanceStore.detectError.value" class="m-error">
            {{ pipeDistanceStore.detectError.value }}
          </span>
          <template v-else>
            已生成
            <span data-testid="measurement-pipe-distance-result-count">
              {{ pipeDistanceStore.results.value.length }}
            </span>
            条净距结果
          </template>
        </span>
      </div>
      <label class="m-check" title="净距相关构件保持实体显示">
        <input v-model="clearanceStore.xrayUnrelatedModels.value"
          type="checkbox"
          data-testid="measurement-clearance-xray-unrelated" />
        淡化其他构件
      </label>
    </div>

    <MeasurementAidPanel v-if="isXeokitMode" />
    <details v-if="canShowStyleSettings" class="m-fold">
      <summary>捕捉设置</summary>
      <div class="m-section" data-testid="measurement-style-snap-section">
        <div class="m-help">捕捉范围以像素计，可单独设置显示和捕捉。</div>
        <div>
          <table class="source-grid" aria-label="测量点显示与捕捉">
            <thead>
              <tr>
                <th>对象</th>
                <th>显示</th>
                <th>捕捉</th>
                <th>范围</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in measurementPickSourceRows" :key="row.id">
                <td>
                  <details>
                    <summary>{{ MEASUREMENT_PICK_SOURCE_LABELS[row.id] }}</summary>
                    <p class="m-help">{{ row.description }}</p>
                  </details>
                </td>
                <td>
                  <input :data-testid="`measurement-source-${row.id}-show`"
                    :aria-label="MEASUREMENT_PICK_SOURCE_LABELS[row.id] + '显示'"
                    type="checkbox"
                    :checked="measurementStyle.state.measurementPickSources[row.id].show"
                    @change="updateMeasurementPickSource(row.id, 'show', ($event.target as HTMLInputElement).checked)" />
                </td>
                <td>
                  <input :data-testid="`measurement-source-${row.id}-snap`"
                    :aria-label="MEASUREMENT_PICK_SOURCE_LABELS[row.id] + '捕捉'"
                    type="checkbox"
                    :checked="measurementStyle.state.measurementPickSources[row.id].snap"
                    @change="updateMeasurementPickSource(row.id, 'snap', ($event.target as HTMLInputElement).checked)" />
                </td>
                <td>
                  <input :data-testid="`measurement-source-${row.id}-threshold`"
                    :aria-label="MEASUREMENT_PICK_SOURCE_LABELS[row.id] + '捕捉范围，像素'"
                    type="number"
                    min="4"
                    max="40"
                    step="1"
                    :disabled="!measurementStyle.state.measurementPickSources[row.id].snap"
                    :value="measurementStyle.state.measurementPickSources[row.id].thresholdPx"
                    @change="updateMeasurementPickSourceThreshold(row.id, ($event.target as HTMLInputElement).value)" />
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </details>
    <details class="m-fold">
      <summary>{{ isElevationMode ? '标注样式' : '标注样式与基准' }}</summary>
      <MeasurementDatum v-if="!isElevationMode" />
      <template v-if="canShowStyleSettings">
        <div class="m-section" data-testid="measurement-style-distance-section">
          <div class="m-row m-between">
            <div>长度测量</div>
            <button type="button" data-testid="measurement-style-reset" @click="resetMeasurementStyle">恢复默认</button>
          </div>
          <div class="m-help">切换参考系会重算结果，测量点不变。</div>
          <div class="m-help" data-testid="measurement-style-distance-preview">{{ distanceStylePreview }}</div>
          <div class="m-row">
            <label class="m-check">
              <input data-testid="measurement-style-distance-keep"
                type="checkbox"
                :checked="measurementStyle.state.distanceKeepDimensions"
                @change="updateMeasurementStyle('distanceKeepDimensions', ($event.target as HTMLInputElement).checked)" />
              <span>保留已完成尺寸</span>
            </label>
            <label class="m-check">
              <input data-testid="measurement-style-distance-total-label"
                type="checkbox"
                :checked="measurementStyle.state.distanceShowTotalLabel"
                @change="updateMeasurementStyle('distanceShowTotalLabel', ($event.target as HTMLInputElement).checked)" />
              <span>显示总长标签</span>
            </label>
            <label class="m-check">
              <input data-testid="measurement-style-distance-markers"
                type="checkbox"
                :checked="measurementStyle.state.distanceShowMarkers"
                @change="updateMeasurementStyle('distanceShowMarkers', ($event.target as HTMLInputElement).checked)" />
              <span>显示端点</span>
            </label>
            <label v-if="measurementStyle.state.distanceMeasureVariant !== 'shortest'" class="m-check">
              <input data-testid="measurement-style-distance-axis"
                type="checkbox"
                :checked="measurementStyle.state.distanceShowAxisBreakdown"
                @change="updateMeasurementStyle('distanceShowAxisBreakdown', ($event.target as HTMLInputElement).checked)" />
              <span>显示 {{ activeWrtLabel }} {{ activeDistanceAxes }} 分量</span>
            </label>
          </div>
        </div>

        <div class="m-section" data-testid="measurement-style-angle-section">
          <div>角度测量</div>
          <div class="m-help" data-testid="measurement-style-angle-preview">{{ angleStylePreview }}</div>
          <div class="m-row">
            <label class="m-check">
              <input data-testid="measurement-style-angle-label"
                type="checkbox"
                :checked="measurementStyle.state.angleShowLabel"
                @change="updateMeasurementStyle('angleShowLabel', ($event.target as HTMLInputElement).checked)" />
              <span>显示角度标签</span>
            </label>
            <label class="m-check">
              <input data-testid="measurement-style-angle-markers"
                type="checkbox"
                :checked="measurementStyle.state.angleShowMarkers"
                @change="updateMeasurementStyle('angleShowMarkers', ($event.target as HTMLInputElement).checked)" />
              <span>显示端点</span>
            </label>
          </div>
        </div>

        <div class="m-section">
          <div>点标高</div>
          <div class="m-help">{{ elevationPointStylePreview }}</div>
          <div class="m-row">
            <label class="m-check">
              <input type="checkbox"
                :checked="measurementStyle.state.elevationPointShowAbsoluteLabel"
                @change="updateMeasurementStyle('elevationPointShowAbsoluteLabel', ($event.target as HTMLInputElement).checked)" />
              <span>显示绝对标高</span>
            </label>
            <label class="m-check">
              <input type="checkbox"
                :checked="measurementStyle.state.elevationPointShowRelativeLabel"
                @change="updateMeasurementStyle('elevationPointShowRelativeLabel', ($event.target as HTMLInputElement).checked)" />
              <span>显示相对标高</span>
            </label>
            <label class="m-check">
              <input type="checkbox"
                :checked="measurementStyle.state.elevationPointShowMarker"
                @change="updateMeasurementStyle('elevationPointShowMarker', ($event.target as HTMLInputElement).checked)" />
              <span>显示点标记</span>
            </label>
            <label class="m-check">
              <input type="checkbox"
                :checked="measurementStyle.state.elevationPointShowLeader"
                @change="updateMeasurementStyle('elevationPointShowLeader', ($event.target as HTMLInputElement).checked)" />
              <span>显示引线</span>
            </label>
          </div>
        </div>

        <div class="m-section">
          <div>高差</div>
          <div class="m-help">{{ elevationDeltaStylePreview }}</div>
          <div class="m-row">
            <label class="m-check">
              <input type="checkbox"
                :checked="measurementStyle.state.elevationDeltaShowEndpointLabels"
                @change="updateMeasurementStyle('elevationDeltaShowEndpointLabels', ($event.target as HTMLInputElement).checked)" />
              <span>显示起终点标高</span>
            </label>
            <label class="m-check">
              <input type="checkbox"
                :checked="measurementStyle.state.elevationDeltaShowDeltaLabel"
                @change="updateMeasurementStyle('elevationDeltaShowDeltaLabel', ($event.target as HTMLInputElement).checked)" />
              <span>显示高差标签</span>
            </label>
            <label class="m-check">
              <input type="checkbox"
                :checked="measurementStyle.state.elevationDeltaShowVerticalGuide"
                @change="updateMeasurementStyle('elevationDeltaShowVerticalGuide', ($event.target as HTMLInputElement).checked)" />
              <span>显示竖向辅助线</span>
            </label>
            <label class="m-check">
              <input type="checkbox"
                :checked="measurementStyle.state.elevationDeltaShowMarkers"
                @change="updateMeasurementStyle('elevationDeltaShowMarkers', ($event.target as HTMLInputElement).checked)" />
              <span>显示端点</span>
            </label>
          </div>
        </div>
      </template>
    </details>
    <div class="m-heading">
      <span>
        测量记录
        <span class="m-subtle">{{ sorted.length }}</span>
      </span>
      <div v-show="hasAnyMeasurements" class="m-row">
        <button type="button"
          class="m-link"
          data-testid="measurement-toggle-all-visible"
          :disabled="!hasAnyMeasurements"
          @click="toggleAllVisible">
          {{ allVisibilityLabel }}
        </button>
        <button type="button"
          class="m-plain"
          data-testid="measurement-clear-all"
          :disabled="!hasAnyMeasurements"
          @click="clearMeasurements()">
          清空测量
        </button>
      </div>
    </div>
    <div v-if="canSwitchSource" class="m-section">
      <div class="m-switch">
        <button type="button"
          data-testid="measurement-source-points"
          :aria-pressed="showXeokit"
          @click="recordSource = 'xeokit'">
          点选测量 ({{ store.allXeokitMeasurements.value.length }})
        </button>
        <button type="button"
          data-testid="measurement-source-other"
          :aria-pressed="!showXeokit"
          @click="recordSource = 'classic'">
          其他测量 ({{ store.measurements.value.length }})
        </button>
      </div>
    </div>
    <p v-if="!sorted.length" class="m-section m-help">
      {{ isXeokitMode ? '暂无测量记录' : '选择测量方式后，在模型上取点。' }}
    </p>
    <div v-for="{ record: m, label, summary } in recordRows"
      :key="m.id"
      :ref="(el) => setMeasurementRowRef(m.id, el)"
      class="m-result measurement-record"
      :data-testid="`measurement-row-${m.id}`"
      :data-selected="selectedMeasurementId === m.id ? 'true' : 'false'"
      @click="selectMeasurement(m.id)">
      <div class="m-stack record-content">
        <div :data-testid="`measurement-summary-${m.id}`" class="record-summary">
          <div class="m-row">
            <button type="button"
              class="m-plain record-type"
              :aria-pressed="selectedMeasurementId === m.id"
              :aria-label="'选择' + label + '记录 ' + m.id">
              {{ label }}
            </button>
            <span v-if="selectedMeasurementId === m.id"
              class="m-link"
              :data-testid="`measurement-selected-badge-${m.id}`">
              已选中
            </span>
            <span class="m-subtle" :data-testid="`measurement-visibility-badge-${m.id}`">
              {{ m.visible ? '显示中' : '已隐藏' }}
            </span>
            <strong v-if="summary.value" class="m-value" :data-testid="`measurement-value-${m.id}`">
              {{ summary.value }}
            </strong>
          </div>
          <dl v-if="summary.components.length" class="record-components">
            <div v-for="part in summary.components" :key="part.label">
              <dt>{{ part.label }}</dt>
              <dd>{{ part.valueText }}</dd>
            </div>
          </dl>
          <div v-for="(source, i) in summary.sources" :key="i" class="m-subtle">{{ source }}</div>
        </div>
        <div v-if="methodBadgeText(m) || measurementStaleOf(m.id) || measurementWarningsText(m)" class="m-row m-warning">
          <span v-if="methodBadgeText(m)" :data-testid="`measurement-approximate-badge-${m.id}`">
            {{ methodBadgeText(m) }}
          </span>
          <span v-if="measurementStaleOf(m.id)" :data-testid="`measurement-stale-badge-${m.id}`">
            {{ measurementStaleOf(m.id)!.reason }}
          </span>
          <span v-if="measurementWarningsText(m)" :data-testid="`measurement-warnings-${m.id}`">
            {{ measurementWarningsText(m) }}
          </span>
        </div>
        <details class="m-inline-fold" @click.stop>
          <summary>{{ new Date(m.createdAt).toLocaleString() }}</summary>
          ID {{ m.id }}
        </details>
        <div class="m-actions">
          <button v-if="measurementStaleOf(m.id)?.canRemeasure"
            type="button"
            :data-testid="`measurement-remeasure-button-${m.id}`"
            title="按最新模型重测"
            @click.stop="remeasure(m.id)">
            重测
          </button>

          <button type="button"
            :data-testid="`measurement-fly-button-${m.id}`"
            :aria-label="'定位' + label + '记录 ' + m.id"
            @click.stop="fly(m.id)">
            定位
          </button>

          <button type="button"
            :data-testid="`measurement-visibility-button-${m.id}`"
            @click.stop="toggleVisible(m.id, m.visible)">
            {{ getVisibilityActionLabel(m.visible) }}
          </button>

          <button type="button" @click.stop="remove(m.id)">删除</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.measurement-record { cursor: pointer; }
.measurement-record[data-selected='true'] { background: var(--workbench-selected); }
.measurement-record .record-content { gap: 5px; }
.record-summary {
  display: grid;
  gap: 3px;
  .m-value { margin-inline-start: auto; }
  .record-type { font-weight: 600; margin-inline-start: -4px; }
}
.record-components {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 76px), 1fr));
  gap: 3px 6px;
  dt { color: var(--m-muted); }
}
.source-grid {
  width: 100%;
  table-layout: fixed;
  border-collapse: collapse;
  th, td { padding: 4px 1px; border-bottom: 1px solid var(--m-line); text-align: center; }
  th { font-weight: 500; color: var(--m-muted); }
  :is(td,th):first-child { text-align: left; }
  :is(th,td):nth-child(2), :is(th,td):nth-child(3) { width: 34px; }
  :is(th,td):last-child { width: 60px; }
  summary { cursor: pointer; }
}
</style>
