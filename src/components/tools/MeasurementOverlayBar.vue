<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
  type Ref,
} from 'vue';

import {
  ChevronDown,
  ListChecks,
  Trash2,
  X,
} from 'lucide-vue-next';

import { ensurePanelAndActivate } from '@/composables/useDockApi';
import { useToolStore } from '@/composables/useToolStore';
import { useXeokitMeasurementStyleStore } from '@/composables/useXeokitMeasurementStyleStore';
import {
  MEASUREMENT_PICK_FILTER_AVAILABILITY,
  MEASUREMENT_PICK_FILTER_HINTS,
  MEASUREMENT_PICK_FILTER_IDS,
  MEASUREMENT_PICK_FILTER_LABELS,
  MEASUREMENT_PICK_TYPE_AVAILABILITY,
  MEASUREMENT_PICK_TYPE_HINTS,
  MEASUREMENT_PICK_TYPE_IDS,
  MEASUREMENT_PICK_TYPE_INERT_REASON,
  MEASUREMENT_PICK_TYPE_LABELS,
  MEASUREMENT_PICK_TYPE_VALUE_KEY,
  MEASUREMENT_SIGNIFICANT_SNAP_POINT_HINTS,
  MEASUREMENT_SIGNIFICANT_SNAP_POINT_IDS,
  MEASUREMENT_SIGNIFICANT_SNAP_POINT_LABELS,
  measurementPickFilterAdmits,
  measurementPickTypeSelectable,
  type MeasurementPickFilterId,
  type MeasurementPickTypeId,
  type MeasurementPickTypeValues,
  type MeasurementSignificantSnapPointId,
} from '@/measurement/pick/pickLayerModel';

type ToolsApi = {
  ready: Ref<boolean>;
  stepText: Ref<string>;
  removeMeasurement: (id: string) => void;
  deactivate: () => void;
};

const props = defineProps<{
  tools: ToolsApi;
}>();

const store = useToolStore();
const measurementStyle = useXeokitMeasurementStyleStore();
const rootEl = ref<HTMLElement | null>(null);
const settingsTriggerEl = ref<HTMLButtonElement | null>(null);
const settingsPopoverEl = ref<HTMLElement | null>(null);
const settingsOpen = ref(false);

const isVisible = computed(() => {
  return (
    store.toolMode.value === 'xeokit_measure_distance' ||
    store.toolMode.value === 'xeokit_measure_angle' ||
    store.toolMode.value === 'xeokit_measure_elevation_point' ||
    store.toolMode.value === 'xeokit_measure_elevation_delta'
  );
});

const sorted = computed(() => {
  return [...store.allXeokitMeasurements.value].sort((a, b) => b.createdAt - a.createdAt);
});

const activeMeasurement = computed(() => {
  const id = store.activeXeokitMeasurementId.value;
  if (!id) return null;
  return sorted.value.find((item) => item.id === id) ?? null;
});

const modeLabel = computed(() => {
  const labels: Record<string, string> = {
    xeokit_measure_distance: measurementStyle.state.distanceMeasureVariant === 'shortest'
      ? '最短距离'
      : measurementStyle.state.perpendicularTo ? '垂距' : '距离',
    xeokit_measure_angle: measurementStyle.state.angleMeasureVariant === 'two-line' ? '两线夹角' : '角度',
    xeokit_measure_elevation_point: '点标高',
    xeokit_measure_elevation_delta: '高差',
  };
  return labels[store.toolMode.value] ?? '测量';
});

const compactStatusText = computed(() => props.tools.stepText.value);

const pointSetSourceEnabled = computed(() => {
  return measurementStyle.state.measurementPickSources.ptset.snap;
});
const centerPointSourceEnabled = computed(() => {
  return measurementStyle.state.measurementPickSources.position.snap;
});
const meshPointSourceEnabled = computed(() => {
  return measurementStyle.state.measurementPickSources.mesh_pick_point.snap;
});
const supportsContinuousMeasure = computed(() => store.toolMode.value === 'xeokit_measure_distance'
  && measurementStyle.state.distanceMeasureVariant === 'point-to-point');
const continuousMeasureEnabled = computed(() => store.continuousDistanceMeasureEnabled.value);
const pickMode = computed(() => measurementStyle.state.measurementPickMode);
const pickModeLabel = computed(() => pickMode.value === 'e3d' ? '设计捕捉' : '自由表面');
const freeSurfaceWithoutMeshSnap = computed(() => (
  pickMode.value === 'free_surface' && !meshPointSourceEnabled.value
));
/**
 * 表面点捕捉开着，但当前拾取过滤器 × 拾取类型不放行它（Any / Element 只在 Cursor 类型取元素表面点，Pline / Ppoint / Graphics / Aid
 * 从不给表面点，ADR 0060（1 修订））——用户开着开关却拾不到裸表面点，提示一句该切什么。
 */
const surfaceNotAdmitted = computed(() => (
  meshPointSourceEnabled.value
  && !measurementPickFilterAdmits(pickLayer.value.filter, pickLayer.value.pickType, 'surface')
));
const currentActionDisabled = computed(() => !activeMeasurement.value);

function setMeasurementSource(
  source: 'ptset' | 'position' | 'mesh_pick_point',
  checked: boolean,
): void {
  measurementStyle.updateMeasurementPickSource(source, { snap: checked });
}

function setContinuousMeasure(checked: boolean): void {
  store.continuousDistanceMeasureEnabled.value = checked;
}

function setPickMode(mode: 'e3d' | 'free_surface'): void {
  measurementStyle.setMeasurementPickMode(mode);
}

// ── E3D Positioning Control 拾取层：过滤器 × 拾取类型 + Significant Snaps ──
const pickLayer = computed(() => measurementStyle.state.measurementPickLayer);
const pickTypeValueKey = computed<keyof MeasurementPickTypeValues | null>(() => (
  MEASUREMENT_PICK_TYPE_VALUE_KEY[pickLayer.value.pickType] ?? null
));
const PICK_TYPE_VALUE_FIELD: Readonly<Record<keyof MeasurementPickTypeValues, {
  label: string;
  min: number;
  max?: number;
  step: number;
}>> = {
  distanceMm: { label: '距离 (mm)', min: -1e9, step: 1 },
  fraction: { label: '等分段数', min: 1, step: 1 },
  proportion: { label: '比例 0–1', min: 0, max: 1, step: 0.05 },
};
const pickTypeValueField = computed(() => (
  pickTypeValueKey.value ? PICK_TYPE_VALUE_FIELD[pickTypeValueKey.value] : null
));
const pickTypeValue = computed(() => (
  pickTypeValueKey.value ? pickLayer.value.values[pickTypeValueKey.value] : null
));
/**
 * 提示矩阵 D8（2026-09-17 实机 golden MD §40.8）：E3D pad 在 Ppoint / Screen 过滤器下把整排拾取类型按钮置灰
 * （`edgnewpositioning.pmlfrm` 199–201 `active = not inset(5,6)`），类型本身不动、提示照旧带 token；浮条同。
 */
const pickTypeSelectable = computed(() => measurementPickTypeSelectable(pickLayer.value.filter));

const statusTitle = computed(() => {
  const step = props.tools.ready.value && store.toolMode.value === 'xeokit_measure_distance'
      && measurementStyle.state.distanceMeasureVariant === 'shortest'
    ? compactStatusText.value + '（点、线或面）'
    : compactStatusText.value;
  if (!props.tools.ready.value) return step;
  if (store.toolMode.value === 'xeokit_measure_angle' && measurementStyle.state.angleMeasureVariant === 'two-line') {
    return step;
  }
  const { filter, pickType } = pickLayer.value;
  const method = pickTypeSelectable.value ? MEASUREMENT_PICK_TYPE_LABELS[pickType] : '';
  const value = method && pickTypeValue.value != null
    ? ` ${pickTypeValue.value}${pickType === 'distance' ? ' mm' : ''}`
    : '';
  return [step, MEASUREMENT_PICK_FILTER_LABELS[filter], method + value].filter(Boolean).join(' · ');
});

function pickFilterTitle(id: MeasurementPickFilterId): string {
  const availability = MEASUREMENT_PICK_FILTER_AVAILABILITY[id];
  return availability.available
    ? MEASUREMENT_PICK_FILTER_HINTS[id]
    : `${MEASUREMENT_PICK_FILTER_HINTS[id]}——${availability.reason}`;
}

function pickTypeTitle(id: MeasurementPickTypeId): string {
  const availability = MEASUREMENT_PICK_TYPE_AVAILABILITY[id];
  if (!availability.available) return `${MEASUREMENT_PICK_TYPE_HINTS[id]}——${availability.reason}`;
  if (!pickTypeSelectable.value) return `${MEASUREMENT_PICK_TYPE_HINTS[id]}——${MEASUREMENT_PICK_TYPE_INERT_REASON}`;
  return MEASUREMENT_PICK_TYPE_HINTS[id];
}

function setPickFilter(filter: MeasurementPickFilterId): void {
  if (!MEASUREMENT_PICK_FILTER_AVAILABILITY[filter].available) return;
  measurementStyle.updateMeasurementPickLayer({ filter });
}

function setPickType(pickType: MeasurementPickTypeId): void {
  if (!MEASUREMENT_PICK_TYPE_AVAILABILITY[pickType].available) return;
  if (!pickTypeSelectable.value) return;
  measurementStyle.updateMeasurementPickLayer({ pickType });
}

function setPickTypeValue(target: HTMLInputElement): void {
  const key = pickTypeValueKey.value;
  if (!key) return;
  measurementStyle.updateMeasurementPickLayer({ values: { [key]: target.value } as Partial<MeasurementPickTypeValues> });
  // Redisplay what the store kept (E3D `EDGPOSCNTRL.setPickType` 1434 / the dp-0 gadget: typing `2.5`
  // for Fraction shows `3`). `:value` alone would not repaint when the normalised value did not change.
  const kept = pickLayer.value.values[key];
  target.value = Number.isFinite(kept) ? String(kept) : '';
}

function setSignificantSnaps(checked: boolean): void {
  measurementStyle.updateMeasurementPickLayer({ significantSnaps: checked });
}

// ── E3D Pick Settings → Sections & Walls：型材线端点（EDGPLINE.cut）+ Significant Snap Points ──
const PLINE_END_OPTIONS: readonly Readonly<{ id: 'uncut' | 'cut'; cut: boolean; label: string; hint: string }>[] = [
  {
    id: 'uncut',
    cut: false,
    label: '原始端点',
    hint: '取型材线与两端截面的交点',
  },
  {
    id: 'cut',
    cut: true,
    label: '切割端点',
    hint: '取斜切后的端点，平头端不变',
  },
];

function setPlineCut(cut: boolean): void {
  measurementStyle.updateMeasurementPickLayer({ plineCut: cut });
}

function setSignificantSnapPoint(id: MeasurementSignificantSnapPointId, checked: boolean): void {
  measurementStyle.updateMeasurementPickLayer({ significantSnapPoints: { [id]: checked } });
}

async function toggleSettings(): Promise<void> {
  settingsOpen.value = !settingsOpen.value;
  if (!settingsOpen.value) return;
  await nextTick();
  settingsPopoverEl.value?.querySelector<HTMLElement>('button, input')?.focus();
}

function openMeasurementPanel(): void {
  settingsOpen.value = false;
  ensurePanelAndActivate('measurement');
}

function deleteCurrent(): void {
  if (!activeMeasurement.value) return;
  props.tools.removeMeasurement(activeMeasurement.value.id);
}

function exitMeasurement(): void {
  settingsOpen.value = false;
  props.tools.deactivate();
}

function onDocumentPointerDown(event: PointerEvent): void {
  if (!settingsOpen.value) return;
  const target = event.target;
  if (target instanceof Node && !rootEl.value?.contains(target)) {
    settingsOpen.value = false;
  }
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !settingsOpen.value) return;
  event.preventDefault();
  event.stopPropagation();
  settingsOpen.value = false;
  settingsTriggerEl.value?.focus();
}

watch(
  () => sorted.value.length,
  (count) => {
    if (count === 0) {
      store.activeXeokitMeasurementId.value = null;
    }
  },
);

watch(isVisible, (visible) => {
  if (!visible) {
    settingsOpen.value = false;
    return;
  }
  // E3D 口径：测量命令激活时结果窗体随命令打开（Result Inspector 常驻）。
  if (window.innerWidth >= 820) ensurePanelAndActivate('measurement');
}, { immediate: true });

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown, true);
  document.addEventListener('keydown', onDocumentKeydown, true);
});

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown, true);
  document.removeEventListener('keydown', onDocumentKeydown, true);
});
</script>

<template>
  <div v-if="isVisible" ref="rootEl" class="measure-pane measure-overlay" data-testid="measurement-overlay-root">
    <div class="strip-anchor" @pointerdown.stop @wheel.stop>
      <div data-testid="measurement-overlay-bar" class="measure-strip">
        <div data-testid="measurement-overlay-status"
          class="strip-status"
          role="status"
          aria-live="polite"
          :title="statusTitle">
          <strong>{{ modeLabel }}</strong>
          <span class="truncate">{{ compactStatusText }}</span>
        </div>

        <button ref="settingsTriggerEl"
          type="button"
          data-testid="measurement-overlay-settings-trigger"
          class="m-plain relative"
          :aria-expanded="settingsOpen"
          aria-controls="measurement-overlay-settings"
          aria-haspopup="dialog"
          :aria-label="
            freeSurfaceWithoutMeshSnap
              ? `${pickModeLabel}设置，表面点捕捉已关闭`
              : surfaceNotAdmitted
                ? `${pickModeLabel}设置，当前设置无法捕捉表面点`
                : `${pickModeLabel}设置`
          "
          :title="`${pickModeLabel}设置`"
          @click="toggleSettings">
          <span>{{ pickModeLabel }}</span>
          <ChevronDown />
          <span v-if="freeSurfaceWithoutMeshSnap || surfaceNotAdmitted"
            data-testid="measurement-overlay-warning-dot"
            class="warning-dot"
            aria-hidden="true" />
        </button>

        <button type="button"
          data-testid="measurement-overlay-delete-current"
          class="m-icon"
          :disabled="currentActionDisabled"
          title="删除当前测量"
          aria-label="删除当前测量"
          @click="deleteCurrent">
          <Trash2 />
        </button>

        <button type="button"
          data-testid="measurement-overlay-details-toggle"
          class="m-plain"
          :title="`打开测量列表（${sorted.length} 条）`"
          :aria-label="`打开测量列表，共 ${sorted.length} 条`"
          @click="openMeasurementPanel">
          <ListChecks />
          <span>
            {{ sorted.length }}
          </span>
        </button>

        <button type="button"
          data-testid="measurement-overlay-exit"
          class="m-icon"
          title="退出测量"
          aria-label="退出测量"
          @click="exitMeasurement">
          <X />
        </button>
      </div>

      <div v-if="settingsOpen"
        id="measurement-overlay-settings"
        ref="settingsPopoverEl"
        data-testid="measurement-overlay-settings-popover"
        class="pick-popover m-scroll"
        role="dialog"
        aria-label="测量捕捉设置">
        <div data-testid="measurement-overlay-pick-mode" class="m-switch">
          <button type="button"
            data-testid="measurement-overlay-mode-e3d"
            :aria-pressed="pickMode === 'e3d'"
            title="捕捉连接点和构件原点"
            @click="setPickMode('e3d')">
            设计捕捉
          </button>
          <button type="button"
            data-testid="measurement-overlay-mode-free"
            :aria-pressed="pickMode === 'free_surface'"
            title="捕捉模型表面点"
            @click="setPickMode('free_surface')">
            自由表面
          </button>
        </div>

        <div data-testid="measurement-overlay-source-picker" class="m-row m-between">
          <label class="m-check">
            <input type="checkbox"
              data-testid="measurement-overlay-source-ptset"
              :checked="pointSetSourceEnabled"
              aria-label="捕捉连接点"
              @change="setMeasurementSource('ptset', ($event.target as HTMLInputElement).checked)" />
            <span>连接点</span>
          </label>
          <label class="m-check">
            <input type="checkbox"
              data-testid="measurement-overlay-source-position"
              :checked="centerPointSourceEnabled"
              aria-label="捕捉构件原点"
              @change="setMeasurementSource('position', ($event.target as HTMLInputElement).checked)" />
            <span>构件原点</span>
          </label>
          <label class="m-check">
            <input type="checkbox"
              data-testid="measurement-overlay-source-mesh"
              :checked="meshPointSourceEnabled"
              aria-label="捕捉模型表面点"
              @change="setMeasurementSource('mesh_pick_point', ($event.target as HTMLInputElement).checked)" />
            <span>模型表面点</span>
          </label>
        </div>

        <div v-if="freeSurfaceWithoutMeshSnap" data-testid="measurement-overlay-free-surface-hint" class="m-warning">
          请勾选“模型表面点”。
        </div>

        <div v-if="surfaceNotAdmitted" data-testid="measurement-overlay-surface-not-admitted-hint" class="m-warning">
          要捕捉表面点，请将拾取对象改为“屏幕”。
        </div>

        <div data-testid="measurement-overlay-pick-layer" class="m-stack pick-group">
          <div class="m-row m-between">
            <strong>拾取对象</strong>
            <span data-testid="measurement-overlay-pick-layer-summary" class="m-subtle">
              {{ MEASUREMENT_PICK_FILTER_LABELS[pickLayer.filter] }}<template v-if="pickTypeSelectable"> · {{ MEASUREMENT_PICK_TYPE_LABELS[pickLayer.pickType] }}</template>
            </span>
          </div>
          <div class="pick-options" role="radiogroup" aria-label="拾取对象">
            <button v-for="id in MEASUREMENT_PICK_FILTER_IDS"
              :key="id"
              type="button"
              role="radio"
              :data-testid="`measurement-overlay-pick-filter-${id}`"
              :aria-checked="pickLayer.filter === id"
              :disabled="!MEASUREMENT_PICK_FILTER_AVAILABILITY[id].available"
              :title="pickFilterTitle(id)"
              @click="setPickFilter(id)">
              {{ MEASUREMENT_PICK_FILTER_LABELS[id] }}
            </button>
          </div>

          <div class="m-row m-between">
            <strong>拾取方式</strong>

            <span v-if="!pickTypeSelectable"
              data-testid="measurement-overlay-pick-type-inert-hint"
              class="m-help"
              :title="MEASUREMENT_PICK_TYPE_INERT_REASON">
              选择“{{ MEASUREMENT_PICK_FILTER_LABELS[pickLayer.filter] }}”时无需设置
            </span>
          </div>
          <div class="pick-options"
            role="radiogroup"
            aria-label="拾取方式"
            :aria-disabled="!pickTypeSelectable || undefined">
            <button v-for="id in MEASUREMENT_PICK_TYPE_IDS"
              :key="id"
              type="button"
              role="radio"
              :data-testid="`measurement-overlay-pick-type-${id}`"
              :aria-checked="pickLayer.pickType === id"
              :disabled="!MEASUREMENT_PICK_TYPE_AVAILABILITY[id].available || !pickTypeSelectable"
              :title="pickTypeTitle(id)"
              @click="setPickType(id)">
              {{ MEASUREMENT_PICK_TYPE_LABELS[id] }}
            </button>
          </div>

          <label v-if="pickTypeSelectable && pickTypeValueField && pickTypeValueKey" class="m-field">
            <span>{{ pickTypeValueField.label }}</span>
            <input type="number"
              :data-testid="`measurement-overlay-pick-type-value-${pickTypeValueKey}`"
              :value="pickTypeValue"
              :min="pickTypeValueField.min"
              :max="pickTypeValueField.max"
              :step="pickTypeValueField.step"
              :aria-label="pickTypeValueField.label"
              @change="setPickTypeValue($event.target as HTMLInputElement)" />
          </label>

          <label class="m-check">
            <input type="checkbox"
              data-testid="measurement-overlay-significant-snaps"
              :checked="pickLayer.significantSnaps"
              aria-label="捕捉显著点"
              @change="setSignificantSnaps(($event.target as HTMLInputElement).checked)" />
            <span>捕捉显著点</span>
          </label>

          <div data-testid="measurement-overlay-pick-settings-sections" class="m-stack pick-group">
            <strong>型材与墙板</strong>
            <div class="m-field">
              <span title="选择型材线的端点位置">
                型材线端点
              </span>
              <div class="pick-options" role="radiogroup" aria-label="型材线端点">
                <button v-for="option in PLINE_END_OPTIONS"
                  :key="option.id"
                  type="button"
                  role="radio"
                  :data-testid="`measurement-overlay-pline-end-${option.id}`"
                  :aria-checked="pickLayer.plineCut === option.cut"
                  :title="option.hint"
                  @click="setPlineCut(option.cut)">
                  {{ option.label }}
                </button>
              </div>
            </div>
            <div class="point-kinds">
              <span class="m-subtle"
                title="开启显著点捕捉后，按所选类型划分型材线">
                显著点类型
              </span>
              <div class="m-row m-between">
                <label v-for="id in MEASUREMENT_SIGNIFICANT_SNAP_POINT_IDS"
                  :key="id"
                  class="m-check"
                  :title="MEASUREMENT_SIGNIFICANT_SNAP_POINT_HINTS[id]">
                  <input type="checkbox"
                    :data-testid="`measurement-overlay-significant-snap-point-${id}`"
                    :checked="pickLayer.significantSnapPoints[id]"
                    :aria-label="`显著点类型：${MEASUREMENT_SIGNIFICANT_SNAP_POINT_LABELS[id]}`"
                    @change="setSignificantSnapPoint(id, ($event.target as HTMLInputElement).checked)" />
                  <span>{{ MEASUREMENT_SIGNIFICANT_SNAP_POINT_LABELS[id] }}</span>
                </label>
              </div>
            </div>
          </div>
        </div>

        <div class="m-row m-between pick-group">
          <label v-if="supportsContinuousMeasure" class="m-check">
            <input type="checkbox"
              data-testid="measurement-overlay-continuous"
              :checked="continuousMeasureEnabled"
              aria-label="启用连续距离测量"
              @change="setContinuousMeasure(($event.target as HTMLInputElement).checked)" />
            <span>连续测量</span>
          </label>

          <button type="button"
            data-testid="measurement-overlay-more-settings"
            class="m-link"
            @click="openMeasurementPanel">
            打开测量面板
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.measure-overlay {
  position: absolute;
  inset: 8px;
  z-index: 940;
  pointer-events: none;
  background: transparent;
}
.strip-anchor {
  display: flex;
  flex-direction: column;
  width: min(100%, 394px);
  max-height: 100%;
  margin-inline: auto;
  align-items: flex-end;
}
.measure-strip, .pick-popover {
  width: 100%;
  padding: 4px;
  background: white;
  border-radius: 3px;
  box-shadow: 0 2px 9px rgb(21 40 59 / 22%);
  pointer-events: auto;
}
.measure-strip, .strip-status {
  display: flex;
  align-items: center;
  gap: 3px;
}
.measure-strip {
  flex: none;
  button { flex: none; }
  button[aria-expanded='true'] { background: var(--workbench-selected); color: var(--m-blue); }
}
.strip-status {
  flex: 1;
  gap: 8px;
  min-width: 0;
  padding-left: 5px;
  color: var(--m-muted);
  strong { flex: none; color: var(--workbench-ink); }
}
.warning-dot {
  position: absolute;
  right: 0;
  top: 0;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #b85d00;
}
.pick-popover {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: min(100%, 328px);
  padding: 10px;
  margin-top: 5px;
  > * { flex: none; }
}
.pick-options {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(68px, 100%), 1fr));
  gap: 3px;
  button { padding-inline: 1px; }
}
.pick-group { border-top: 1px solid var(--m-line); padding-top: 8px; }
.point-kinds > span { display: block; margin-bottom: 4px; }
@container measure (max-width: 530px) {
  .strip-anchor { margin-inline: 0; width: min(100%, 350px); }
}
@container measure (max-width: 335px) {
  .measure-strip { flex-wrap: wrap; }
  .strip-status { flex-basis: 100%; }
}
</style>
