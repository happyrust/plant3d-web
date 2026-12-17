<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';

import type { ReferenceFrameErrorCode } from '@/measurement/reference-frame';

import {
  computationWarningsText,
  measurementMethodBadge,
} from '@/composables/measurementMethodLabel';
import {
  formatMeasurementSnapLabel,
  measurementDisplayLabel,
  getCachedNounForRefno,
  requestNounForRefno,
} from '@/composables/measurementSnapLabel';
import {
  useMeasurementReferenceFrameStore,
  type MeasurementReferenceFrameMode,
} from '@/composables/useMeasurementReferenceFrameStore';
import { useToolStore, type MeasurementPoint } from '@/composables/useToolStore';
import { useUnitSettingsStore } from '@/composables/useUnitSettingsStore';
import {
  useXeokitMeasurementStyleStore,
  type AngleMeasureVariant,
  type DistanceMeasureVariant,
} from '@/composables/useXeokitMeasurementStyleStore';
import {
  DEFAULT_MEASUREMENT_ANGLE_DECIMALS,
  MEASUREMENT_ANGLE_UNITS,
  isMeasurementAngleDecimalsValid,
  type MeasurementAngleUnit,
} from '@/measurement/units/measurementAngleUnits';
import {
  measurementDisplayUnitOptions,
  measurementSelectedDisplayUnit,
  resolveMeasurementDistanceFormat,
  type MeasurementDisplayUnit,
  type MeasurementUnitSystem,
} from '@/measurement/units/measurementUnits';
import { formatPdmsRef } from '@/utils/pdmsRefno';
import { nounLabel } from '@/utils/propertyDisplay';
import {
  buildAngleMeasurementResultRows,
  buildDistanceMeasurementResultRows,
  buildPerpendicularMeasurementResultRows,
  buildMeasurementValueText,
  computeDistanceMeasurementResultInFrame,
  formatMeasurementSummary,
  formatPerpendicularMeasurementInfo,
  measurementResultLabel,
  formatShortestMeasurementInfo,
} from '@/utils/xeokitMeasurementFormat';

const props = defineProps<{
  persistDraftResult?: () => boolean;
}>();

const store = useToolStore();
const unitSettings = useUnitSettingsStore();
const measurementStyle = useXeokitMeasurementStyleStore();
const referenceFrame = useMeasurementReferenceFrameStore();

const frameErrorMessages: Record<ReferenceFrameErrorCode, string> = {
  INVALID_WRT_INPUT: '请检查构件编号',
  CURRENT_ELEMENT_UNSET: '请先选择构件',
  CURRENT_ELEMENT_REFNO_INVALID: '当前构件编号无效',
  REFERENCE_ELEMENT_NOT_FOUND: '未找到参考构件',
  OWNER_UNAVAILABLE: '未找到上级构件',
  FRAME_DATA_UNAVAILABLE: '参考系暂不可用，请重试',
  INVALID_FRAME_DATA: '参考系数据无效',
  NON_FINITE_FRAME_DATA: '参考系坐标无效',
  SINGULAR_FRAME_BASIS: '参考轴无法确定',
  LEFT_HANDED_FRAME_BASIS: '不支持左手坐标系',
  NON_ORTHOGONAL_FRAME_BASIS: '参考轴不正交',
  INVALID_TRANSFORM_INPUT: '坐标转换参数无效',
  NON_FINITE_TRANSFORM_INPUT: '坐标值无效',
};

const isAngleMode = computed(() => store.toolMode.value === 'xeokit_measure_angle');
const isPointMode = computed(() => store.toolMode.value === 'xeokit_measure_elevation_point');
const isElevationMode = computed(() => isPointMode.value || store.toolMode.value === 'xeokit_measure_elevation_delta');
const distanceVariant = computed(() => measurementStyle.state.distanceMeasureVariant);
const result = computed(() => {
  if (isAngleMode.value || isElevationMode.value) return null;
  const draft = store.measurementDraftResult.value;
  if (!draft || Boolean(draft.shortest) !== (distanceVariant.value === 'shortest')) return null;
  return draft;
});

const elevation = computed(() => {
  if (!isElevationMode.value) return null;
  const records = isPointMode.value
    ? store.xeokitElevationPointMeasurements.value
    : store.xeokitElevationDeltaMeasurements.value;
  if (!records.length) return null;
  const record = records.reduce((latest, item) => item.createdAt >= latest.createdAt ? item : latest);
  const frame = referenceFrame.resolvedFrame.value;
  const unit = unitSettings.displayUnit.value;
  const precision = unitSettings.precision.value;
  return {
    value: buildMeasurementValueText(record, unit, precision, frame),
    detail: formatMeasurementSummary(record, unit, precision, { referenceFrame: frame }),
    badge: measurementMethodBadge(record.provenance) || (record.approximate ? '近似' : ''),
    warnings: computationWarningsText(record.provenance?.warnings),
  };
});

/**
 * 三点角和两线夹角共用结果表，各自保留最近一次测量。
 */
const angleVariant = computed(() => measurementStyle.state.angleMeasureVariant);
const latestAngleMeasurement = computed(() => {
  if (!isAngleMode.value) return null;
  const twoLines = angleVariant.value === 'two-line';
  const list = store.xeokitAngleMeasurements.value.filter(record => Boolean(record.lineAngle) === twoLines);
  if (list.length === 0) return null;
  return list.reduce((latest, item) => (item.createdAt >= latest.createdAt ? item : latest));
});

/**
 * 结果表上的精度字样必须说实话（#59）：落地记录有 provenance 就按 method
 * 显示（估算最近距离 / 估算轴线距离 / 中心线至包围盒距离 / 外表面净距…），
 * 没有 provenance 的旧记录才落回笼统「近似」。warnings 单独成行跟在数值后，
 * 不替换数值本身。
 */
const draftPersistedRecord = computed(() => {
  const draft = result.value;
  if (!draft?.persistedMeasurementId) return null;
  return (
    store.xeokitDistanceMeasurements.value.find(item => item.id === draft.persistedMeasurementId)
    ?? null
  );
});
const distanceBadgeText = computed(() => {
  const record = draftPersistedRecord.value;
  if (record) {
    return measurementMethodBadge(record.provenance) || (record.approximate ? '近似' : '');
  }
  return result.value?.approximate ? '近似' : '';
});
const distanceWarningsText = computed(() =>
  computationWarningsText(draftPersistedRecord.value?.provenance?.warnings),
);
const angleBadgeText = computed(() => {
  const record = latestAngleMeasurement.value;
  if (!record) return '';
  return measurementMethodBadge(record.provenance) || (record.approximate ? '近似' : '');
});
const angleWarningsText = computed(() =>
  computationWarningsText(latestAngleMeasurement.value?.provenance?.warnings),
);
const angleUnits = computed(() => measurementStyle.state.measurementAngleUnits);
const angleRows = computed(() => {
  const record = latestAngleMeasurement.value;
  if (!record) return [];
  return buildAngleMeasurementResultRows(
    record.corner,
    record.origin,
    record.target,
    referenceFrame.resolvedFrame.value,
    angleUnits.value,
    record.lineAngle ?? null,
    'symbol',
  );
});

const angleUnitLabels: Record<MeasurementAngleUnit, string> = {
  default: '默认（度）',
  degrees: '度 (°)',
  radians: '弧度 (rad)',
  gradians: '百分度 (gon)',
};

const angleVariantOptions: readonly { value: AngleMeasureVariant; label: string }[] = [
  { value: 'three-point', label: '三点角度' },
  { value: 'two-line', label: '两线夹角' },
];
function setAngleVariant(event: Event): void {
  const variant = (event.target as HTMLSelectElement).value as AngleMeasureVariant;
  measurementStyle.updateStyle({ angleMeasureVariant: variant });
}
/** 两线夹角记录的来源摘要：线 × 线 / 线 × 面、两项标签、弧心是交点还是异面最近点。 */
const lineAngleInfo = computed(() => latestAngleMeasurement.value?.lineAngle ?? null);
const lineAngleText = computed(() => {
  const info = lineAngleInfo.value;
  if (!info) return '';
  const pair = info.kind === 'line-plane' ? '线 × 面' : '线 × 线';
  const root = info.kind === 'line-plane'
    ? (info.inPlane ? '线在面内（0°）' : '弧心在线面交点')
    : (info.skew ? '异面线，弧心取第一条线上的最近点' : '弧心在两线交点');
  return `${pair} · ${measurementDisplayLabel(info.firstLabel) || '第一条线'} × ${measurementDisplayLabel(info.secondLabel) || '第二项'} · ${root}`;
});

// E3D Measure Angle 的 Units 框：Unit 四档 + Decimal Places（0–8，越界打回 2 并报错）。
const angleDecimalsDraft = ref(String(measurementStyle.state.measurementAngleUnits.decimalPlaces));
const angleDecimalsError = ref<string | null>(null);
watch(
  () => measurementStyle.state.measurementAngleUnits.decimalPlaces,
  (value) => { angleDecimalsDraft.value = String(value); },
);

function setAngleUnit(event: Event): void {
  const unit = (event.target as HTMLSelectElement).value as MeasurementAngleUnit;
  measurementStyle.updateMeasurementAngleUnits({ unit });
}

function setAngleDecimals(event: Event): void {
  const input = event.target as HTMLInputElement;
  const raw = input.value;
  if (!isMeasurementAngleDecimalsValid(raw)) {
    angleDecimalsError.value = `请输入 0 至 8 的整数。已恢复为 ${DEFAULT_MEASUREMENT_ANGLE_DECIMALS} 位。`;
    measurementStyle.updateMeasurementAngleUnits({ decimalPlaces: DEFAULT_MEASUREMENT_ANGLE_DECIMALS });
    angleDecimalsDraft.value = String(DEFAULT_MEASUREMENT_ANGLE_DECIMALS);
    input.value = angleDecimalsDraft.value;
    return;
  }
  angleDecimalsError.value = null;
  angleDecimalsDraft.value = String(Number(raw));
  input.value = angleDecimalsDraft.value;
  measurementStyle.updateMeasurementAngleUnits({ decimalPlaces: Number(raw) });
}
const interpretedResult = computed(() => {
  if (!result.value) return null;
  return computeDistanceMeasurementResultInFrame(
    result.value.origin,
    result.value.target,
    referenceFrame.resolvedFrame.value,
  ) ?? result.value;
});
// E3D Perpendicular to：结果表换成 Distance / Vertical / Horizontal / Direction，
// 且不随 WRT 重解释（垂距模式下 E3D 的 wrt 控件禁用、方向按 World，golden G4-06）。
const perpendicularInfo = computed(() => result.value?.perpendicular ?? null);

/**
 * Web 增强「最短距离」（决策 `d-619`）：距离入口的第二档，两击拾点 / 线 / 面，结果表照旧，
 * 只多一行说明两端 witness 是怎么来的。E3D 没有这个入口——它的 Measure Shortest 永远是
 * 两拾中点距离（golden MD §32 / §33），所以下拉里不写成 E3D 的按钮名。
 */
const distanceVariantOptions: readonly { value: DistanceMeasureVariant; label: string }[] = [
  { value: 'point-to-point', label: '两点距离' },
  { value: 'shortest', label: '最短距离' },
];
function setDistanceVariant(event: Event): void {
  const variant = (event.target as HTMLSelectElement).value as DistanceMeasureVariant;
  measurementStyle.updateStyle({ distanceMeasureVariant: variant });
}
const shortestInfo = computed(() => result.value?.shortest ?? null);
const shortestText = computed(() => {
  const info = shortestInfo.value;
  return info ? formatShortestMeasurementInfo(info) : '';
});

// E3D Units 框：Unit type × Display Unit 决定这一窗体的 measureFormat；
// Default 档回落到全局单位设置（= E3D 的 !!distanceFmt）。
const unitSelection = computed(() => measurementStyle.state.measurementUnits);
// E3D 还有一档 Imperial，本项目不做（方案 §7 Q4，用户 2026-09-14 拍板）。
const unitSystemOptions: readonly { value: MeasurementUnitSystem; label: string }[] = [
  { value: 'default', label: '默认' },
  { value: 'metric', label: '公制' },
];
const displayUnitLabels: Record<MeasurementDisplayUnit, string> = {
  MM: '毫米 mm',
  CM: '厘米 cm',
  METRE: '米 m',
};
const displayUnitOptions = computed(() => measurementDisplayUnitOptions(unitSelection.value.unitSystem));
const selectedDisplayUnit = computed(() => measurementSelectedDisplayUnit(unitSelection.value));
const distanceFormat = computed(() => resolveMeasurementDistanceFormat(unitSelection.value, {
  unit: unitSettings.displayUnit.value,
  precision: unitSettings.precision.value,
}));

function setUnitSystem(event: Event): void {
  const unitSystem = (event.target as HTMLSelectElement).value as MeasurementUnitSystem;
  measurementStyle.updateMeasurementUnits({ unitSystem });
}

function setDisplayUnit(event: Event): void {
  const displayUnit = (event.target as HTMLSelectElement).value as MeasurementDisplayUnit;
  measurementStyle.updateMeasurementUnits({ displayUnit });
}

const resultRows = computed(() => {
  if (!result.value) return [];
  if (perpendicularInfo.value) {
    return buildPerpendicularMeasurementResultRows(
      result.value.origin,
      result.value.target,
      unitSettings.displayUnit.value,
      unitSettings.precision.value,
      distanceFormat.value,
    );
  }
  return interpretedResult.value
    ? buildDistanceMeasurementResultRows(
      interpretedResult.value,
      unitSettings.displayUnit.value,
      unitSettings.precision.value,
      distanceFormat.value,
    )
    : [];
});

function rowTestId(key: string): string {
  return `measurement-result-row-${key}`;
}

function setShowDirectLinearDimension(checked: boolean): void {
  measurementStyle.updateStyle({ showDirectLinearDimension: checked });
}

function setPerpendicularTo(checked: boolean): void {
  measurementStyle.updateStyle({ perpendicularTo: checked });
}

function setKeepMeasurementAnnotation(checked: boolean): void {
  measurementStyle.updateStyle({ keepMeasurementAnnotation: checked });
}

function persistNow(): void {
  props.persistDraftResult?.();
}

function setWrtMode(event: Event): void {
  const mode = (event.target as HTMLSelectElement).value as MeasurementReferenceFrameMode;
  void referenceFrame.setMode(mode);
}

function setExplicitWrt(event: Event): void {
  referenceFrame.setExplicitRefno((event.target as HTMLInputElement).value);
}

function resolveWrt(event: Event): void {
  if (event instanceof KeyboardEvent && event.isComposing) return;
  if (referenceFrame.isResolving.value || perpendicularInfo.value) return;
  void referenceFrame.resolveCurrent();
}

function pointText(point: MeasurementPoint): string {
  const refno = point.sourceInfo?.refno ?? null;
  if (refno) requestNounForRefno(refno);
  const text = formatMeasurementSnapLabel({
    label: measurementDisplayLabel(point.sourceInfo?.label),
    noun: nounLabel(getCachedNounForRefno(refno)),
    refno,
  });
  return text || formatPdmsRef(point.entityId);
}

const originText = computed(() => (result.value ? pointText(result.value.origin) : ''));
const targetText = computed(() => (result.value ? pointText(result.value.target) : ''));
const angleRootText = computed(() => {
  const record = latestAngleMeasurement.value;
  return record ? pointText(record.corner) : '';
});
const angleFirstText = computed(() => {
  const record = latestAngleMeasurement.value;
  return record ? pointText(record.origin) : '';
});
const angleSecondText = computed(() => {
  const record = latestAngleMeasurement.value;
  return record ? pointText(record.target) : '';
});
const persisted = computed(() => Boolean(result.value?.persistedMeasurementId));

onMounted(() => {
  void referenceFrame.resolveCurrent();
});
</script>

<template>
  <div data-testid="measurement-result-inspector">
    <div class="m-section">
      <div v-if="!isAngleMode && !isElevationMode" data-testid="measurement-units-controls">
        <div class="result-fields">
          <label for="measurement-distance-variant">距离方式</label>
          <select id="measurement-distance-variant"
            data-testid="measurement-distance-variant"
            :value="distanceVariant"
            @change="setDistanceVariant">
            <option v-for="option in distanceVariantOptions" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
          <label for="measurement-unit-system">单位制</label>
          <select id="measurement-unit-system"
            data-testid="measurement-unit-system"
            :value="unitSelection.unitSystem"
            @change="setUnitSystem">
            <option v-for="option in unitSystemOptions" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
          <label for="measurement-display-unit">显示单位</label>
          <select id="measurement-display-unit"
            data-testid="measurement-display-unit"
            :disabled="displayUnitOptions.length === 0"
            :value="selectedDisplayUnit ?? ''"
            @change="setDisplayUnit">
            <option v-if="displayUnitOptions.length === 0" value="">
              全局（{{ unitSettings.displayUnit.value }}）
            </option>
            <option v-for="option in displayUnitOptions" :key="option.token" :value="option.token">
              {{ displayUnitLabels[option.token] }}
            </option>
          </select>
        </div>
      </div>

      <div v-if="isAngleMode" data-testid="measurement-angle-units-controls">
        <div class="result-fields">
          <label for="measurement-angle-variant">角度方式</label>
          <select id="measurement-angle-variant"
            data-testid="measurement-angle-variant"
            :value="angleVariant"
            @change="setAngleVariant">
            <option v-for="option in angleVariantOptions" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
          <label for="measurement-angle-unit">角度单位</label>
          <select id="measurement-angle-unit"
            data-testid="measurement-angle-unit"
            :value="angleUnits.unit"
            @change="setAngleUnit">
            <option v-for="option in MEASUREMENT_ANGLE_UNITS" :key="option.value" :value="option.value">
              {{ angleUnitLabels[option.value] }}
            </option>
          </select>
          <label for="measurement-angle-decimals">小数位数</label>
          <input id="measurement-angle-decimals"
            data-testid="measurement-angle-decimals"
            type="text"
            inputmode="numeric"
            :value="angleDecimalsDraft"
            @change="setAngleDecimals" />
        </div>
        <div v-if="angleDecimalsError" data-testid="measurement-angle-decimals-error" class="m-error" role="alert">
          {{ angleDecimalsError }}
        </div>
      </div>

      <div data-testid="measurement-wrt-controls"
        class="m-stack"
        :aria-disabled="perpendicularInfo ? 'true' : undefined">
        <div class="m-field">
          <label for="measurement-wrt-mode">参考系</label>
          <div class="m-input">
            <select id="measurement-wrt-mode"
              :disabled="!!perpendicularInfo"
              data-testid="measurement-wrt-mode"
              :value="referenceFrame.mode.value"
              @change="setWrtMode">
              <option value="world">世界坐标系</option>
              <option value="current-element">当前构件</option>
              <option value="owner">上级构件</option>
              <option value="explicit-refno">指定构件</option>
            </select>
            <button type="button"
              data-testid="measurement-wrt-apply"
              :disabled="!!perpendicularInfo || referenceFrame.isResolving.value"
              @click="resolveWrt">
              {{ referenceFrame.isResolving.value ? '解析中…' : '重算' }}
            </button>
          </div>
        </div>
        <input v-if="referenceFrame.mode.value === 'explicit-refno'"
          data-testid="measurement-wrt-refno"
          type="text"
          placeholder="构件编号，如 24381/145018"
          aria-label="参考构件编号"
          :disabled="!!perpendicularInfo"
          :value="referenceFrame.explicitRefno.value"
          @input="setExplicitWrt"
          @keydown.enter.prevent="resolveWrt" />
        <div v-if="!perpendicularInfo && !referenceFrame.resolutionError.value && referenceFrame.mode.value !== 'world'"
          class="m-help"
          data-testid="measurement-wrt-status">
          {{ referenceFrame.resolvedLabel.value }} ·
          {{ referenceFrame.axisLabels.value.join('/') }}
        </div>
        <div v-if="!perpendicularInfo && referenceFrame.resolutionError.value"
          data-testid="measurement-wrt-error"
          class="m-error"
          role="alert">
          {{ frameErrorMessages[referenceFrame.resolutionError.value.code] }}。仍使用{{ referenceFrame.resolvedLabel.value }}。
        </div>
      </div>
      <div v-if="!isAngleMode && !isElevationMode" class="measurement-options">
        <label class="m-check">
          <input type="checkbox"
            data-testid="measurement-result-show-direct-toggle"
            :checked="measurementStyle.state.showDirectLinearDimension"
            aria-label="显示直线尺寸"
            @change="setShowDirectLinearDimension(($event.target as HTMLInputElement).checked)" />
          <span>显示直线尺寸</span>
        </label>

        <label v-if="distanceVariant === 'shortest'" class="m-check">
          <input type="checkbox"
            data-testid="measurement-shortest-axis-toggle"
            :checked="measurementStyle.state.shortestShowAxisBreakdown"
            @change="measurementStyle.updateStyle({ shortestShowAxisBreakdown: ($event.target as HTMLInputElement).checked })" />
          <span>标注轴向分量</span>
        </label>
        <label v-else class="m-check">
          <input type="checkbox"
            data-testid="measurement-result-perpendicular-toggle"
            :checked="measurementStyle.state.perpendicularTo"
            title="测量点到轴线或平面的垂直距离"
            @change="setPerpendicularTo(($event.target as HTMLInputElement).checked)" />
          <span>测量垂距</span>
        </label>

        <div class="m-row m-between">
          <label class="m-check">
            <input type="checkbox"
              data-testid="measurement-result-keep-toggle"
              :checked="measurementStyle.state.keepMeasurementAnnotation"
              aria-label="自动保留标注"
              @change="setKeepMeasurementAnnotation(($event.target as HTMLInputElement).checked)" />
            <span>自动保留标注</span>
          </label>
          <button v-if="result && !persisted"
            type="button"
            data-testid="measurement-result-persist-now"
            title="保留本次测量标注"
            @click="persistNow">
            保留本次
          </button>
          <span v-else-if="result">已保留</span>
        </div>
      </div>
    </div>
    <div class="m-heading">
      <span>测量结果</span>
      <span class="m-subtle" data-testid="measurement-wrt-active">
        {{ perpendicularInfo ? '世界坐标系（固定）' : referenceFrame.resolvedLabel.value }}
      </span>
    </div>
    <div class="m-section" aria-live="polite">
      <template v-if="isAngleMode">
        <div v-if="angleRows.length === 0" class="m-help">
          {{ angleVariant === 'two-line' ? '先选线，再选线或面。' : '先选顶点，再在两边各选一点。' }}
        </div>
        <dl v-else data-testid="measurement-angle-result">
          <div v-for="row in angleRows" :key="row.key" :data-testid="rowTestId(row.key)">
            <dt>{{ measurementResultLabel(row) }}</dt>
            <dd>
              {{ row.valueText }}
              <span v-if="row.key === 'angle' && angleBadgeText" data-testid="measurement-angle-accuracy-badge">
                {{ angleBadgeText }}
              </span>
            </dd>
          </div>
          <div v-if="angleWarningsText">
            <dt>提示</dt>
            <dd data-testid="measurement-angle-warnings">
              {{ angleWarningsText }}
            </dd>
          </div>
          <div v-if="lineAngleInfo" class="measurement-source">
            <dt>测量依据</dt>
            <dd data-testid="measurement-angle-line-info">
              {{ lineAngleText }}
            </dd>
          </div>
          <div v-else class="measurement-source">
            <dt>顶点与两边</dt>
            <dd data-testid="measurement-angle-points">
              {{ angleRootText }} → {{ angleFirstText }} / {{ angleSecondText }}
            </dd>
          </div>
        </dl>
      </template>

      <template v-else-if="isElevationMode">
        <div v-if="elevation" data-testid="measurement-elevation-result" class="m-stack">
          <div class="m-row m-between">
            <strong>{{ isPointMode ? '上次标高' : '上次高差' }}</strong>
            <strong class="m-value">{{ elevation.value }}</strong>
          </div>
          <span>{{ elevation.detail }}</span>
          <span v-if="elevation.badge" class="m-warning">{{ elevation.badge }}</span>
          <span v-if="elevation.warnings" class="m-warning">{{ elevation.warnings }}</span>
        </div>
        <p v-else class="m-help">
          {{ isPointMode ? '选一点测标高。' : '选两点测高差。' }}
        </p>
      </template>
      <div v-else-if="!result" class="m-help">
        {{
          distanceVariant === 'shortest'
            ? '任选两项，可选点、线或面。'
            : measurementStyle.state.perpendicularTo
              ? '先选点，再选轴线或平面。未选中线面时按两点测距。'
              : '选择起点和终点。'
        }}
      </div>

      <template v-else>
        <dl>
          <div v-for="row in resultRows" :key="row.key" :data-testid="rowTestId(row.key)">
            <dt>{{ measurementResultLabel(row) }}</dt>
            <dd>
              {{ row.valueText }}
              <span v-if="row.key === 'distance' && distanceBadgeText"
                data-testid="measurement-distance-accuracy-badge">
                {{ distanceBadgeText }}
              </span>
            </dd>
          </div>
          <div v-if="distanceWarningsText">
            <dt>提示</dt>
            <dd data-testid="measurement-distance-warnings">
              {{ distanceWarningsText }}
            </dd>
          </div>
          <div v-if="shortestInfo" class="measurement-source">
            <dt>测量依据</dt>
            <dd data-testid="measurement-shortest-info">{{ shortestText }}</dd>
          </div>
          <div v-else-if="perpendicularInfo" class="measurement-source">
            <dt>测量依据</dt>
            <dd data-testid="measurement-perpendicular-info">{{ formatPerpendicularMeasurementInfo(perpendicularInfo) }}</dd>
          </div>
          <div v-else>
            <dt>起点 → 终点</dt>
            <dd data-testid="measurement-result-points">{{ originText }} → {{ targetText }}</dd>
          </div>
        </dl>
      </template>
    </div>
  </div>
</template>

<style scoped lang="scss">
.result-fields {
  display: grid;
  align-items: center;
  grid-template-columns: minmax(65px, 29%) minmax(0, 1fr);
  gap: 7px 6px;
}
.result-fields label, dt { color: var(--m-muted); }
.measurement-options { display: grid; gap: 3px; }
dl > div {
  display: grid;
  grid-template-columns: minmax(0, 37%) minmax(0, 1fr);
  align-items: baseline;
  padding: 4px 0;
  gap: 6px;
}
dl > div + div { border-top: 1px solid #e4eaf0; }
dd { text-align: right; }
dl > .measurement-source { grid-template-columns: minmax(0, 1fr); gap: 2px; }
.measurement-source dd { text-align: left; }
dd span { display: block; color: #8b4b00; font-weight: 400; font-size: 12px; }
dl > div:first-child dd { color: var(--m-blue); font-size: 15px; font-weight: 600; }
@container measure (max-width: 219px) {
  .result-fields { grid-template-columns: minmax(0, 1fr); gap: 3px; }
}
</style>
