<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue';

import { branchPorts, portDimension, portLabel, valveDimension, valveDirections, type BranchPort, type ValveDirection } from '../adapters/branchPort';
import { allowanceText, insulationInput, sleeveClearances, sleeveDimension, type SleeveClearance } from '../adapters/sleeveClearance';
import { radialAllowance } from '../adapters/sleeveGeometry';
import { spacingDimension, supportSpacings, type SupportSpan } from '../adapters/supportSpacing';
import { matchesModelSessions } from '../adapters/verifiedDependencies';
import { crossingDimension, wallCrossings, type WallCrossing } from '../adapters/wallCrossing';
import { passageDimension, passageLabel, wallPassages, type WallReading } from '../adapters/wallPassages';

import SupportClearance from './SupportClearance.vue';

import type { ExternalDimensionRecord } from '../adapters/normalizeExternalDimensions';

import { genModelV1ElementAttributes, genModelV1ElementPtset } from '@/api/genModelV1Api';
import PassageInsulation from '@/clearance/insulation/PassageInsulation.vue';
import { useMbdDiagnosticsStore } from '@/composables/useMbdDiagnosticsStore';
import { useViewerContext } from '@/composables/useViewerContext';
import { toRefnoKey } from '@/utils/refnoKey';

const props = defineProps<{ branch: string }>();
const { dimensionSystem, modelUnitCompareActive } = useViewerContext();
const { snapshot } = useMbdDiagnosticsStore();
const source = computed(() => snapshot.value.sources.find(s => !s.loadError && !s.deduplicatedInto
  && !s.deleted && toRefnoKey(s.subject?.refno ?? s.refno) === props.branch));
type Checks = { ports: BranchPort[]; valves: ValveDirection[]; supports: SupportSpan[]; walls: WallCrossing[]; sleeves: SleeveClearance[]; arcs: WallReading[]; openings: WallReading[] };
type Check = { [K in keyof Checks]: { kind: K; rows: Checks[K] } }[keyof Checks];
const check = shallowRef<Check>();
const ports = computed(() => check.value?.kind === 'ports' ? check.value.rows : []);
const valves = computed(() => check.value?.kind === 'valves' ? check.value.rows : []);
const spans = computed(() => check.value?.kind === 'supports' ? check.value.rows : []);
const crossings = computed(() => check.value?.kind === 'walls' ? check.value.rows : []);
const sleeves = computed(() => check.value?.kind === 'sleeves' ? check.value.rows : []);
const passages = computed(() => check.value?.kind === 'arcs' || check.value?.kind === 'openings' ? check.value.rows : []);
const thickness = shallowRef('');
const insulation = computed(() => insulationInput(thickness.value));
function forBranch(record: ExternalDimensionRecord): ExternalDimensionRecord {
  return { ...record, modelRefs: [props.branch, ...(record.modelRefs ?? [])] };
}
function drawSleeves() {
  const system = dimensionSystem.value;
  if (!system || !sleeves.value.length) return;
  const mm = insulation.value;
  if (mm === undefined && sleeves.value.some(row => row.id === system.viewport.getSelection())) system.viewport.setSelection(null);
  system.replaceExternalSource('branch-port', mm === undefined ? [] : sleeves.value.map(row => forBranch(sleeveDimension(row, mm))));
}
watch(thickness, drawSleeves, { flush: 'sync' });
const coordinates = (v: readonly number[]) => v.map(value => value.toFixed(2)).join(' / ');
const status = shallowRef('');
const busy = shallowRef<keyof Checks | null>(null);
let request: AbortController | undefined;

function reset(system = dimensionSystem.value) {
  request?.abort();
  request = undefined;
  busy.value = null;
  status.value = '';
  if (system && check.value?.rows.length) {
    if (check.value.rows.some(row => row.id === system.viewport.getSelection())) system.viewport.setSelection(null);
    system.replaceExternalSource('branch-port', []);
  }
  check.value = undefined;
  thickness.value = '';
}
watch([source, dimensionSystem, () => modelUnitCompareActive?.value, () => snapshot.value.modelSessionsByDbnum, () => props.branch],
  (_, [, previous]) => reset(previous), { flush: 'sync' });
onBeforeUnmount(() => reset());

async function load(mode: keyof Checks) {
  reset();
  const version = source.value?.sourceVersion;
  const system = dimensionSystem.value;
  if (!version || !system) return;
  if (!matchesModelSessions(version, snapshot.value.modelSessionsByDbnum)) {
    status.value = '模型与支管标注版本不一致，请刷新标注。';
    return;
  }
  if ((mode !== 'ports' && mode !== 'valves') && !source.value?.designMillimetres) {
    status.value = '直段与模型的坐标系未核实，无法定位。';
    return;
  }
  const controller = new AbortController();
  request = controller;
  busy.value = mode;
  try {
    if (mode === 'openings' || mode === 'arcs') {
      const { rows, skipped, unavailable } = await wallPassages(mode, props.branch, version, source.value?.isolines ?? [], controller.signal);
      if (controller.signal.aborted) return;
      check.value = { kind: mode, rows };
      system.replaceExternalSource('branch-port', rows.map(passageDimension).map(forBranch));
      status.value = [
        !rows.length && (mode === 'arcs' ? '未核实弧墙双面穿越。' : '未核实无套管通孔。有附件时请用套管复核。'),
        skipped && skipped + ' 面候选墙未核实，已跳过。',
        unavailable && unavailable + ' 面墙读取失败，请重试。',
      ].filter(Boolean).join('');
      return;
    }
    if (mode === 'sleeves') {
      const { rows, skipped, unavailable } = await sleeveClearances(props.branch, version, source.value?.isolines ?? [], controller.signal);
      if (controller.signal.aborted) return;
      check.value = { kind: mode, rows };
      drawSleeves();
      status.value = [
        !rows.length && '未核实贯通的直墙圆套管。',
        skipped && skipped + ' 项缺少双面孔边、版本或管径依据，已跳过。',
        unavailable && unavailable + ' 项读取失败，请重试。',
      ].filter(Boolean).join('');
      return;
    }
    if (mode === 'walls') {
      const { crossings: rows, skipped, unavailable } = await wallCrossings(props.branch, version, controller.signal);
      if (controller.signal.aborted) return;
      check.value = { kind: mode, rows };
      system.replaceExternalSource('branch-port', rows.map(crossingDimension).map(forBranch));
      const messages = [];
      if (!rows.length) messages.push('没有可核实的直墙双面交点。');
      if (skipped > unavailable) messages.push((skipped - unavailable) + ' 个墙体候选未核实双面或版本，已跳过。');
      if (unavailable) messages.push(unavailable + ' 个墙体读取失败，请重试。');
      status.value = messages.join('');
      return;
    }
    const data = await genModelV1ElementPtset({ refno: props.branch, includeMembers: true }, { signal: controller.signal });
    if (controller.signal.aborted || dimensionSystem.value !== system || version !== source.value?.sourceVersion) return;
    if (mode === 'supports') {
      const result = await supportSpacings(props.branch, version, data, source.value?.isolines ?? [],
        key => genModelV1ElementAttributes(key, { signal: controller.signal }), controller.signal);
      if (controller.signal.aborted || system !== dimensionSystem.value || version !== source.value?.sourceVersion) return;
      check.value = { kind: mode, rows: result.spans };
      system.replaceExternalSource('branch-port', result.spans.map(spacingDimension).map(forBranch));
      if (result.skipped) status.value = result.skipped + ' 个直段无法核实支吊点归属或坐标，已跳过。';
      else if (!result.spans.length) status.value = '没有同一直段内可核实的成对支吊点。';
      return;
    }
    if (mode === 'valves') {
      const { directions, skipped } = valveDirections(props.branch, version, data);
      check.value = { kind: mode, rows: directions };
      system.replaceExternalSource('branch-port', directions.map(valveDimension).map(forBranch));
      if (skipped) status.value = skipped + ' 个阀门的主管轴或 P3 用途无法核实，已跳过。';
      else if (!directions.length) status.value = '这支管道没有阀门。';
      return;
    }
    const result = branchPorts(props.branch, version, data);
    check.value = { kind: mode, rows: result.ports };
    system.replaceExternalSource('branch-port', result.ports.map(portDimension).map(forBranch));
    status.value = result.skipped ? result.skipped + ' 个支口缺少可靠的轴线或目录点，已跳过。'
      : !ports.value.length ? '没有三通或支管座。' : '';
  } catch (error) {
    if (!controller.signal.aborted) {
      check.value = undefined;
      status.value = error instanceof Error ? error.message : '工程数据读取失败，请重试。';
    }
  } finally {
    if (request === controller) {
      request = undefined;
      busy.value = null;
    }
  }
}

function locate(port: { id: string }) {
  const system = dimensionSystem.value;
  if (!system || !system.externalRegistry.visibleRecord(port.id)) {
    status.value = '请先在标注列表恢复该项。';
    return;
  }
  system.viewport.setSelection(port.id);
  if (!system.focusExternalDimension(port.id)) status.value = '当前视口无法定位此项。';
}
</script>

<template>
  <section v-if="source?.sourceVersion && !modelUnitCompareActive" class="ports" data-testid="branch-ports">
    <button type="button" :disabled="!!busy" @click="load('ports')">{{ busy === 'ports' ? '核对目录点…' : '标注三通与支管座' }}</button>
    <button type="button" :disabled="!!busy" data-testid="valve-direction" @click="load('valves')">
      {{ busy === 'valves' ? '核对阀门…' : '核对阀门 P3 方向' }}
    </button>
    <button v-if="source.isolines?.length" type="button" :disabled="!!busy" data-testid="support-spacing"
      @click="load('supports')">
      {{ busy === 'supports' ? '核对吊架…' : '支吊点中心距' }}
    </button>
    <button type="button" :disabled="!!busy" data-testid="wall-crossing" @click="load('walls')">
      {{ busy === 'walls' ? '核对墙面…' : '穿墙中心' }}
    </button>
    <button type="button" :disabled="!!busy" data-testid="sleeve-check" @click="load('sleeves')">
      {{ busy === 'sleeves' ? '核对孔边与套管…' : '套管余量' }}
    </button>
    <button type="button" :disabled="!!busy" data-testid="opening-check" @click="load('openings')">
      {{ busy === 'openings' ? '核对孔边…' : '预留孔净距' }}
    </button>
    <button type="button" :disabled="!!busy" data-testid="arc-check" @click="load('arcs')">
      {{ busy === 'arcs' ? '核对内外弧面…' : '弧墙穿越' }}
    </button>
    <button v-if="passages.length" type="button" data-testid="close-passages" @click="reset()">收起穿越标注</button>
    <button v-if="sleeves.length" type="button" @click="reset()">收起套管</button>
    <button v-if="crossings.length" type="button" @click="reset()">收起穿墙中心</button>
    <button v-if="busy" type="button" @click="reset()">取消核对</button>
    <button v-if="spans.length" type="button" @click="reset()">收起支吊点</button>
    <button v-if="valves.length" type="button" @click="reset()">收起阀门方向</button>
    <button v-if="ports.length" type="button" @click="reset()">收起支口</button>
    <p v-if="status" role="status">{{ status }}</p>
    <PassageInsulation v-if="(passages.length && check?.kind === 'openings') || sleeves.length"
      :branch="branch" :version="source.sourceVersion" :passages="passages" :sleeves="sleeves" :manual="thickness" />
    <p v-if="passages.length && check?.kind === 'openings'">按裸管外径量至实际孔壁，圆孔按网格边界计算。未计保温和其他管线，未判定施工合规。</p>
    <p v-else-if="passages.length">按弧墙网格内外面与管轴的交点测量。穿越长度与设计壁厚分别列出，不能据此判断是否预留孔洞。</p>
    <button v-for="row in passages" :key="row.id" type="button" class="port" :data-passage="row.id" @click="locate(row)">
      <strong>{{ row.kind }} · {{ row.wall }} · {{ passageLabel(row) }}</strong>
      <small>管段 {{ row.segment }}</small>
      <small v-if="row.kind === '弧墙'">设计壁厚 {{ row.thickness }} mm</small>
      <template v-else>
        <small v-if="row.kind === '矩形孔'">孔宽 × 高 {{ row.width.toFixed(2) }} × {{ row.height.toFixed(2) }} mm</small>
        <small v-else>孔径约 {{ row.width.toFixed(2) }} mm</small>
        <small v-if="row.clearances">墙面局部左 / 右 / 上 / 下投影余量（mm） {{ row.clearances.map(v=>v.toFixed(2)).join(' / ') }}</small>
        <small>管外径 {{ row.od }} mm</small>
      </template>
      <small>入口 XYZ {{ coordinates(row.entry) }} mm</small>
      <small>出口 XYZ {{ coordinates(row.exit) }} mm</small>
      <small>中点 XYZ {{ coordinates(row.center) }} mm</small>
    </button>
    <template v-if="sleeves.length">
      <p>已核实直墙两侧圆孔与套管内壁。按套管全长的最大偏心和斜穿截面计算名义径向余量下界。</p>
      <label>保温厚度试算（mm）
        <input v-model="thickness" data-testid="sleeve-insulation" type="text" inputmode="decimal"
          class="w-full rounded border border-slate-300 px-2 py-1" placeholder="留空只看裸管" :aria-invalid="insulation === undefined" />
      </label>
      <p v-if="insulation === undefined" role="alert">请输入 0 至 1000 mm，最多三位小数。已暂停显示试算标注。</p>
      <p>手填厚度应用于本次全部结果。显示下界为零或负值时需复核，不能据此判定碰撞或施工合规。</p>
      <button v-for="row in sleeves" :key="row.id" class="port" type="button" :data-sleeve="row.id"
        :disabled="insulation === undefined" @click="locate(row)">
        <strong>套管 {{ row.fit }} · {{ allowanceText(row, 0) }}</strong>
        <small>墙 {{ row.wall }} · 管段 {{ row.segment }}</small>
        <small v-if="row.host">组合套管 {{ row.host }} · 套管实体 {{ row.fit }}</small>
        <small>套管内径 {{ row.sleeveId }} mm · 管外径 {{ row.pipeOd }} mm</small>
        <small>套管长 {{ row.length }} mm · 最大偏心 {{ row.eccentricity.toFixed(2) }} mm</small>
        <small>套管中心 XYZ {{ coordinates(row.center) }} mm</small>
        <strong v-if="insulation">{{ allowanceText(row, insulation) }}</strong>
        <small v-if="insulation !== undefined && radialAllowance(row, insulation) < 0.01" class="text-amber-800">需复核</small>
      </button>
    </template>
    <p v-if="crossings.length">按直管轴穿过墙体实体两侧的交点取中点。设计坐标 XYZ，单位 mm。开孔和净空需另行核验。</p>
    <button v-for="c in crossings" :key="c.id" type="button" class="port" :data-crossing="c.id" @click="locate(c)">
      墙 {{ c.wall }} · 穿墙中心
      <small>管段 {{ c.segment }}</small>
      <small>中点 {{ coordinates(c.center) }}</small>
      <small>入口 {{ coordinates(c.entry) }}</small>
      <small>出口 {{ coordinates(c.exit) }}</small>
    </button>
    <p v-if="spans.length">同一直段上已核实的吊架连接点中心距。支承面净距需另行测量。</p>
    <button v-for="span in spans" :key="span.id" type="button" class="port" :data-support-span="span.id"
      @click="locate(span)">
      直段 {{ span.segment }} · {{ span.distanceMm.toFixed(2) }} mm
      <small>吊架 {{ span.start.hanger }} ↔ {{ span.end.hanger }}</small>
      <small>附件 {{ span.start.attachment }} ↔ {{ span.end.attachment }}</small>
    </button>
    <p v-if="valves.length">方向为设计坐标系单位向量，坐标为 mm。P3 是目录辅助轴，不能据此确定手轮尺寸或开关状态。</p>
    <button v-for="valve in valves" :key="valve.id" type="button" class="port" :data-valve="valve.component"
      @click="locate(valve)">
      阀门 {{ valve.component }}
      <small>方向 XYZ {{ valve.direction.map(n => Number(n.toFixed(4))).join(' / ') }}</small>
      <small>P3 坐标 {{ valve.p3.map(n => n.toFixed(2)).join(' / ') }}</small>
      <small>主管交点 {{ valve.origin.map(n => n.toFixed(2)).join(' / ') }}</small>
    </button>
    <p v-if="ports.length">主管 P2 正向与支口 P3 外向的夹角。设计坐标，单位 mm。核对目录点，未计焊口余量。</p>
    <button v-for="port in ports" :key="port.id" type="button" class="port" :data-port="port.component"
      @click="locate(port)">
      {{ portLabel(port) }} · {{ port.component }}
      <small>P3 中心 XYZ {{ port.port.map(n => n.toFixed(2)).join(' / ') }}</small>
      <small>轴线交点 XYZ {{ port.intersection.map(n => n.toFixed(2)).join(' / ') }}</small>
      <small>P3 通径 {{ port.bore }} mm</small>
    </button>
    <SupportClearance :branch="branch" />
  </section>
</template>

<style scoped>
.ports { padding: 4px 8px; font-size: 12px; color: #475569; }
button { padding: 4px; background: white; border: 1px solid #bae6fd; color: #125582; border-radius: 4px; }
button:hover, button:focus-visible { background: #e0f2fe; }
.port { display: block; width: 100%; margin-top: 4px; text-align: left; }
small { display: block; overflow-wrap: anywhere; font-size: 11px; }
</style>
