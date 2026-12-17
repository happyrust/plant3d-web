<script setup lang="ts">
import { computed, reactive, ref } from 'vue';

import { useMeasurementAidStore } from '@/composables/useMeasurementAidStore';
import { useToolStore, type Vec3 } from '@/composables/useToolStore';
import { useXeokitMeasurementStyleStore } from '@/composables/useXeokitMeasurementStyleStore';
import {
  DEFAULT_AID_PLANE_SIZE_M,
  aidDisplayName,
  type AidGeometryFailure,
  type AidGeometryResult,
  type AidLineAnchor,
  type AidVec3,
  type MeasurementAid,
} from '@/measurement/aids/designAid';
import { MEASUREMENT_PICK_FILTER_LABELS } from '@/measurement/pick/pickLayerModel';

/**
 * 会话设计辅助（E3D Design Aids 的最小实现，方案 2026-09-12 §7 Q3）：
 * 新建辅助线（两点 / 位置 + 方向 + 长度，对应 `gphlineedit.pmlfrm`）与辅助面
 * （位置 + 法向 + 尺寸 / 过三点，对应 `gphplaneedit.pmlfrm`），列出、显隐、删除。
 * 输入按 E3D `!!distanceFmt` 用 mm，存进内核时换成设计 World 米。
 */
const aidStore = useMeasurementAidStore();
const toolStore = useToolStore();
const measurementStyle = useXeokitMeasurementStyleStore();

type Xyz = { x: string; y: string; z: string };

const emptyXyz = (): Xyz => ({ x: '', y: '', z: '' });

const lineMode = ref<'two-points' | 'direction'>('two-points');
const lineForm = reactive({
  start: emptyXyz(),
  end: emptyXyz(),
  position: emptyXyz(),
  anchor: 'start' as AidLineAnchor,
  direction: { x: '0', y: '0', z: '1' } as Xyz,
  lengthMm: '1000',
  description: '',
});

const planeMode = ref<'normal' | 'three-points'>('normal');
const planeForm = reactive({
  position: emptyXyz(),
  normal: { x: '0', y: '0', z: '1' } as Xyz,
  p1: emptyXyz(),
  p2: emptyXyz(),
  p3: emptyXyz(),
  xSizeMm: String(DEFAULT_AID_PLANE_SIZE_M * 1000),
  ySizeMm: String(DEFAULT_AID_PLANE_SIZE_M * 1000),
  description: '',
});

const lineError = ref<string | null>(null);
const planeError = ref<string | null>(null);

const aids = computed(() => aidStore.aids.value);
const aidFilterActive = computed(() => measurementStyle.state.measurementPickLayer.filter === 'aid');

function parseXyzMm(input: Xyz): AidVec3 | null {
  const values = [input.x, input.y, input.z].map((raw) => Number(String(raw).trim()));
  if (values.some((value) => !Number.isFinite(value)) || [input.x, input.y, input.z].some((raw) => String(raw).trim() === '')) {
    return null;
  }
  return [values[0]! / 1000, values[1]! / 1000, values[2]! / 1000];
}

function parseXyzUnitless(input: Xyz): AidVec3 | null {
  const values = [input.x, input.y, input.z].map((raw) => Number(String(raw).trim()));
  if (values.some((value) => !Number.isFinite(value))) return null;
  return [values[0]!, values[1]!, values[2]!];
}

function parseMm(raw: string): number | null {
  const value = Number(String(raw).trim());
  return Number.isFinite(value) ? value / 1000 : null;
}

const FAILURE_TEXT: Readonly<Record<AidGeometryFailure, string>> = {
  'non-finite-input': '请输入有效数字',
  'zero-length-line': '两点不能重合，长度和方向不能为零',
  'degenerate-normal': '法向不能为零，三点不能共线',
  'non-positive-size': '面尺寸必须大于 0',
};

function reportResult(result: AidGeometryResult<MeasurementAid>, target: typeof lineError): boolean {
  if (result.ok) {
    target.value = null;
    return true;
  }
  target.value = FAILURE_TEXT[result.reason];
  return false;
}

function xyzFromMetres(point: Vec3 | readonly number[] | undefined): Xyz {
  if (!point) return emptyXyz();
  const mm = (value: number): string => String(Number((value * 1000).toFixed(3)));
  return { x: mm(point[0]!), y: mm(point[1]!), z: mm(point[2]!) };
}

/** 最近一条距离测量（按创建时间），两点是设计 World 米。 */
const latestDistance = computed(() => {
  const records = toolStore.xeokitDistanceMeasurements.value;
  if (records.length === 0) return null;
  return records.reduce((latest, record) => (record.createdAt > latest.createdAt ? record : latest), records[0]!);
});

const latestAngle = computed(() => {
  const records = toolStore.xeokitAngleMeasurements.value;
  if (records.length === 0) return null;
  return records.reduce((latest, record) => (record.createdAt > latest.createdAt ? record : latest), records[0]!);
});

function fillLineFromLatestDistance(): void {
  const record = latestDistance.value;
  if (!record?.origin.designWorldPos || !record.target.designWorldPos) return;
  lineMode.value = 'two-points';
  Object.assign(lineForm.start, xyzFromMetres(record.origin.designWorldPos));
  Object.assign(lineForm.end, xyzFromMetres(record.target.designWorldPos));
}

function fillPlaneFromLatestAngle(): void {
  const record = latestAngle.value;
  if (!record?.origin.designWorldPos || !record.corner.designWorldPos || !record.target.designWorldPos) return;
  planeMode.value = 'three-points';
  Object.assign(planeForm.p1, xyzFromMetres(record.corner.designWorldPos));
  Object.assign(planeForm.p2, xyzFromMetres(record.origin.designWorldPos));
  Object.assign(planeForm.p3, xyzFromMetres(record.target.designWorldPos));
}

function fillPlaneFromLatestDistance(): void {
  const record = latestDistance.value;
  if (!record?.origin.designWorldPos || !record.target.designWorldPos) return;
  planeMode.value = 'normal';
  Object.assign(planeForm.position, xyzFromMetres(record.origin.designWorldPos));
  const [ox, oy, oz] = record.origin.designWorldPos;
  const [tx, ty, tz] = record.target.designWorldPos;
  const round = (value: number): string => String(Number(value.toFixed(6)));
  Object.assign(planeForm.normal, { x: round(tx - ox), y: round(ty - oy), z: round(tz - oz) });
}

function createLine(): void {
  const description = lineForm.description;
  if (lineMode.value === 'two-points') {
    const start = parseXyzMm(lineForm.start);
    const end = parseXyzMm(lineForm.end);
    if (!start || !end) {
      lineError.value = FAILURE_TEXT['non-finite-input'];
      return;
    }
    if (reportResult(aidStore.addLine({ start, end, description }), lineError)) lineForm.description = '';
    return;
  }
  const position = parseXyzMm(lineForm.position);
  const direction = parseXyzUnitless(lineForm.direction);
  const length = parseMm(lineForm.lengthMm);
  if (!position || !direction || length === null) {
    lineError.value = FAILURE_TEXT['non-finite-input'];
    return;
  }
  const result = aidStore.addLineFromDirection({ position, anchor: lineForm.anchor, direction, length, description });
  if (reportResult(result, lineError)) lineForm.description = '';
}

function createPlane(): void {
  const description = planeForm.description;
  const xSize = parseMm(planeForm.xSizeMm);
  const ySize = parseMm(planeForm.ySizeMm);
  if (xSize === null || ySize === null) {
    planeError.value = FAILURE_TEXT['non-finite-input'];
    return;
  }
  if (planeMode.value === 'normal') {
    const position = parseXyzMm(planeForm.position);
    const zDir = parseXyzUnitless(planeForm.normal);
    if (!position || !zDir) {
      planeError.value = FAILURE_TEXT['non-finite-input'];
      return;
    }
    if (reportResult(aidStore.addPlane({ position, zDir, xSize, ySize, description }), planeError)) planeForm.description = '';
    return;
  }
  const p1 = parseXyzMm(planeForm.p1);
  const p2 = parseXyzMm(planeForm.p2);
  const p3 = parseXyzMm(planeForm.p3);
  if (!p1 || !p2 || !p3) {
    planeError.value = FAILURE_TEXT['non-finite-input'];
    return;
  }
  if (reportResult(aidStore.addPlaneFromThreePoints({ p1, p2, p3, xSize, ySize, description }), planeError)) planeForm.description = '';
}

function formatMm(value: number): string {
  return `${Number((value * 1000).toFixed(1))}`;
}

function formatPoint(point: AidVec3): string {
  return `东 ${formatMm(point[0])} 北 ${formatMm(point[1])} 上 ${formatMm(point[2])}`;
}

function formatDirection(direction: AidVec3): string {
  const round = (value: number): string => String(Number(value.toFixed(4)));
  return `(${round(direction[0])}, ${round(direction[1])}, ${round(direction[2])})`;
}

function aidSummary(aid: MeasurementAid): string {
  if (aid.kind === 'line') {
    const length = Math.hypot(aid.end[0] - aid.start[0], aid.end[1] - aid.start[1], aid.end[2] - aid.start[2]);
    return `${formatPoint(aid.start)} → ${formatPoint(aid.end)} · 长 ${formatMm(length)} mm`;
  }
  return `位置 ${formatPoint(aid.position)} · 法向 ${formatDirection(aid.zDir)} · ${formatMm(aid.xSize)} × ${formatMm(aid.ySize)} mm`;
}

function useAidFilter(): void {
  measurementStyle.updateMeasurementPickLayer({ filter: 'aid' });
}
</script>

<template>
  <details class="m-fold" data-testid="measurement-aid-panel">
    <summary>
      辅助线与辅助面
      <span class="m-subtle" data-testid="measurement-aid-count">{{ aids.length }} 条</span>
    </summary>
    <div class="m-section">
      <div class="m-row m-between">
        <span>拾取对象 · {{ MEASUREMENT_PICK_FILTER_LABELS[measurementStyle.state.measurementPickLayer.filter] }}</span>
        <button v-if="!aidFilterActive" type="button" data-testid="measurement-aid-use-filter" @click="useAidFilter">
          拾取辅助线面
        </button>
      </div>
      <p class="m-help">仅本次使用。世界坐标按东、北、上填写，单位为毫米。</p>
      <details class="m-inline-fold" data-testid="measurement-aid-line-form">
        <summary>新建辅助线</summary>
        <div class="m-stack">
          <div class="m-row">
            <label class="m-check">
              <input v-model="lineMode"
                type="radio"
                value="two-points"
                data-testid="measurement-aid-line-mode-two-points" />
              <span>两点</span>
            </label>
            <label class="m-check">
              <input v-model="lineMode"
                type="radio"
                value="direction"
                data-testid="measurement-aid-line-mode-direction" />
              <span>位置、方向和长度</span>
            </label>
          </div>

          <template v-if="lineMode === 'two-points'">
            <div class="aid-grid">
              <span>起点</span>
              <input v-model="lineForm.start.x"
                data-testid="measurement-aid-line-start-x"
                type="number"
                step="any"
                placeholder="东"
                aria-label="辅助线起点 东" />
              <input v-model="lineForm.start.y"
                data-testid="measurement-aid-line-start-y"
                type="number"
                step="any"
                placeholder="北"
                aria-label="辅助线起点 北" />
              <input v-model="lineForm.start.z"
                data-testid="measurement-aid-line-start-z"
                type="number"
                step="any"
                placeholder="上"
                aria-label="辅助线起点 上" />
              <span>终点</span>
              <input v-model="lineForm.end.x"
                data-testid="measurement-aid-line-end-x"
                type="number"
                step="any"
                placeholder="东"
                aria-label="辅助线终点 东" />
              <input v-model="lineForm.end.y"
                data-testid="measurement-aid-line-end-y"
                type="number"
                step="any"
                placeholder="北"
                aria-label="辅助线终点 北" />
              <input v-model="lineForm.end.z"
                data-testid="measurement-aid-line-end-z"
                type="number"
                step="any"
                placeholder="上"
                aria-label="辅助线终点 上" />
            </div>
            <button type="button"
              data-testid="measurement-aid-line-fill-distance"
              :disabled="!latestDistance"
              @click="fillLineFromLatestDistance">
              沿用上次测距的两点
            </button>
          </template>
          <template v-else>
            <div class="aid-grid">
              <span>位置</span>
              <input v-model="lineForm.position.x"
                data-testid="measurement-aid-line-position-x"
                type="number"
                step="any"
                placeholder="东"
                aria-label="辅助线位置 东" />
              <input v-model="lineForm.position.y"
                data-testid="measurement-aid-line-position-y"
                type="number"
                step="any"
                placeholder="北"
                aria-label="辅助线位置 北" />
              <input v-model="lineForm.position.z"
                data-testid="measurement-aid-line-position-z"
                type="number"
                step="any"
                placeholder="上"
                aria-label="辅助线位置 上" />
              <span>方向</span>
              <input v-model="lineForm.direction.x"
                data-testid="measurement-aid-line-direction-x"
                type="number"
                step="any"
                placeholder="东"
                aria-label="辅助线方向 东" />
              <input v-model="lineForm.direction.y"
                data-testid="measurement-aid-line-direction-y"
                type="number"
                step="any"
                placeholder="北"
                aria-label="辅助线方向 北" />
              <input v-model="lineForm.direction.z"
                data-testid="measurement-aid-line-direction-z"
                type="number"
                step="any"
                placeholder="上"
                aria-label="辅助线方向 上" />
            </div>
            <div class="aid-size">
              <label>
                <span>定位点</span>
                <select v-model="lineForm.anchor" data-testid="measurement-aid-line-anchor">
                  <option value="start">起点</option>
                  <option value="mid">中点</option>
                  <option value="end">终点</option>
                </select>
              </label>
              <label>
                <span>长度 (mm)</span>
                <input v-model="lineForm.lengthMm"
                  data-testid="measurement-aid-line-length"
                  type="number"
                  step="any"
                  min="0" />
              </label>
            </div>
          </template>

          <div class="m-input">
            <input v-model="lineForm.description"
              aria-label="辅助线名称"
              data-testid="measurement-aid-line-description"
              type="text"
              placeholder="辅助线名称（可选）" />
            <button type="button"
              class="m-primary shrink-0"
              data-testid="measurement-aid-line-create"
              @click="createLine">
              新建辅助线
            </button>
          </div>
          <div v-if="lineError" role="alert" class="m-error" data-testid="measurement-aid-line-error">
            {{ lineError }}
          </div>
        </div>
      </details>
      <details class="m-inline-fold" data-testid="measurement-aid-plane-form">
        <summary>新建辅助面</summary>
        <div class="m-stack">
          <div class="m-row">
            <label class="m-check">
              <input v-model="planeMode" type="radio" value="normal" data-testid="measurement-aid-plane-mode-normal" />
              <span>位置和法向</span>
            </label>
            <label class="m-check">
              <input v-model="planeMode"
                type="radio"
                value="three-points"
                data-testid="measurement-aid-plane-mode-three-points" />
              <span>过三点</span>
            </label>
          </div>

          <template v-if="planeMode === 'normal'">
            <div class="aid-grid">
              <span>位置</span>
              <input v-model="planeForm.position.x"
                data-testid="measurement-aid-plane-position-x"
                type="number"
                step="any"
                placeholder="东"
                aria-label="辅助面位置 东" />
              <input v-model="planeForm.position.y"
                data-testid="measurement-aid-plane-position-y"
                type="number"
                step="any"
                placeholder="北"
                aria-label="辅助面位置 北" />
              <input v-model="planeForm.position.z"
                data-testid="measurement-aid-plane-position-z"
                type="number"
                step="any"
                placeholder="上"
                aria-label="辅助面位置 上" />
              <span>法向</span>
              <input v-model="planeForm.normal.x"
                data-testid="measurement-aid-plane-normal-x"
                type="number"
                step="any"
                placeholder="东"
                aria-label="辅助面法向 东" />
              <input v-model="planeForm.normal.y"
                data-testid="measurement-aid-plane-normal-y"
                type="number"
                step="any"
                placeholder="北"
                aria-label="辅助面法向 北" />
              <input v-model="planeForm.normal.z"
                data-testid="measurement-aid-plane-normal-z"
                type="number"
                step="any"
                placeholder="上"
                aria-label="辅助面法向 上" />
            </div>
            <button type="button"
              data-testid="measurement-aid-plane-fill-distance"
              :disabled="!latestDistance"
              @click="fillPlaneFromLatestDistance">
              沿用上次测距的起点和方向
            </button>
          </template>
          <template v-else>
            <div class="aid-grid">
              <span>点 1</span>
              <input v-model="planeForm.p1.x"
                data-testid="measurement-aid-plane-p1-x"
                type="number"
                step="any"
                placeholder="东"
                aria-label="辅助面点 1 东" />
              <input v-model="planeForm.p1.y"
                data-testid="measurement-aid-plane-p1-y"
                type="number"
                step="any"
                placeholder="北"
                aria-label="辅助面点 1 北" />
              <input v-model="planeForm.p1.z"
                data-testid="measurement-aid-plane-p1-z"
                type="number"
                step="any"
                placeholder="上"
                aria-label="辅助面点 1 上" />
              <span>点 2</span>
              <input v-model="planeForm.p2.x"
                data-testid="measurement-aid-plane-p2-x"
                type="number"
                step="any"
                placeholder="东"
                aria-label="辅助面点 2 东" />
              <input v-model="planeForm.p2.y"
                data-testid="measurement-aid-plane-p2-y"
                type="number"
                step="any"
                placeholder="北"
                aria-label="辅助面点 2 北" />
              <input v-model="planeForm.p2.z"
                data-testid="measurement-aid-plane-p2-z"
                type="number"
                step="any"
                placeholder="上"
                aria-label="辅助面点 2 上" />
              <span>点 3</span>
              <input v-model="planeForm.p3.x"
                data-testid="measurement-aid-plane-p3-x"
                type="number"
                step="any"
                placeholder="东"
                aria-label="辅助面点 3 东" />
              <input v-model="planeForm.p3.y"
                data-testid="measurement-aid-plane-p3-y"
                type="number"
                step="any"
                placeholder="北"
                aria-label="辅助面点 3 北" />
              <input v-model="planeForm.p3.z"
                data-testid="measurement-aid-plane-p3-z"
                type="number"
                step="any"
                placeholder="上"
                aria-label="辅助面点 3 上" />
            </div>
            <button type="button"
              data-testid="measurement-aid-plane-fill-angle"
              :disabled="!latestAngle"
              @click="fillPlaneFromLatestAngle">
              沿用上次测角的三点（顶点在前）
            </button>
          </template>

          <div class="aid-size">
            <label>
              <span>X 尺寸 (mm)</span>
              <input v-model="planeForm.xSizeMm"
                data-testid="measurement-aid-plane-x-size"
                type="number"
                step="any"
                min="0" />
            </label>
            <label>
              <span>Y 尺寸 (mm)</span>
              <input v-model="planeForm.ySizeMm"
                data-testid="measurement-aid-plane-y-size"
                type="number"
                step="any"
                min="0" />
            </label>
          </div>
          <div class="m-input">
            <input v-model="planeForm.description"
              aria-label="辅助面名称"
              data-testid="measurement-aid-plane-description"
              type="text"
              placeholder="辅助面名称（可选）" />
            <button type="button"
              class="m-primary shrink-0"
              data-testid="measurement-aid-plane-create"
              @click="createPlane">
              新建辅助面
            </button>
          </div>
          <div v-if="planeError" role="alert" class="m-error" data-testid="measurement-aid-plane-error">
            {{ planeError }}
          </div>
        </div>
      </details>
      <details class="m-inline-fold">
        <summary>拾取方式</summary>
        <p class="m-help">就近捕捉取近端，选面取射线交点。垂距和求交按无限延伸计算。</p>
      </details>
    </div>
    <div v-if="aids.length" class="m-heading">
      <span>辅助线和面</span>
      <button type="button" class="m-plain" data-testid="measurement-aid-clear" @click="aidStore.clear()">清空</button>
    </div>
    <p v-else class="m-section m-subtle" data-testid="measurement-aid-empty">暂无辅助线和面</p>
    <div v-for="aid in aids" :key="aid.id" :data-testid="'measurement-aid-row-' + aid.number" class="m-result">
      <div class="m-row">
        <strong class="m-grow">{{ aidDisplayName(aid) }}</strong>
        <label class="m-check">
          <input type="checkbox"
            :data-testid="'measurement-aid-visible-' + aid.number"
            :checked="aid.visible"
            @change="aidStore.setVisible(aid.id, ($event.target as HTMLInputElement).checked)" />
          显示
        </label>
        <button type="button"
          class="m-plain"
          :data-testid="'measurement-aid-remove-' + aid.number"
          @click="aidStore.remove(aid.id)">
          删除
        </button>
      </div>
      <div class="m-help" :data-testid="'measurement-aid-summary-' + aid.number">
        {{ aidSummary(aid) }}
      </div>
    </div>
  </details>
</template>

<style scoped lang="scss">
.aid-grid, .aid-size {
  display: grid;
  gap: 4px;
  align-items: center;
}
.aid-grid { grid-template-columns: 30px repeat(3, minmax(0, 1fr)); }
.aid-size { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.aid-grid input { padding-inline: 2px; appearance: textfield; }
.aid-grid input::-webkit-inner-spin-button { appearance: none; }
</style>
