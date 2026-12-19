<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue';

import { branchPorts, portDimension, portLabel, valveDimension, valveDirections, type BranchPort, type ValveDirection } from '../adapters/branchPort';
import { spacingDimension, supportSpacings, type SupportSpan } from '../adapters/supportSpacing';
import { matchesModelSessions } from '../adapters/verifiedDependencies';
import { crossingDimension, wallCrossings, type WallCrossing } from '../adapters/wallCrossing';

import { genModelV1ElementAttributes, genModelV1ElementPtset } from '@/api/genModelV1Api';
import { useMbdDiagnosticsStore } from '@/composables/useMbdDiagnosticsStore';
import { useViewerContext } from '@/composables/useViewerContext';
import { toRefnoKey } from '@/utils/refnoKey';

const props = defineProps<{ branch: string }>();
const { dimensionSystem, modelUnitCompareActive } = useViewerContext();
const { snapshot } = useMbdDiagnosticsStore();
const source = computed(() => snapshot.value.sources.find(s => !s.loadError && !s.deduplicatedInto
  && !s.deleted && toRefnoKey(s.subject?.refno ?? s.refno) === props.branch));
type Checks = { ports: BranchPort[]; valves: ValveDirection[]; supports: SupportSpan[]; walls: WallCrossing[] };
type Check = { [K in keyof Checks]: { kind: K; rows: Checks[K] } }[keyof Checks];
const check = shallowRef<Check>();
const ports = computed(() => check.value?.kind === 'ports' ? check.value.rows : []);
const valves = computed(() => check.value?.kind === 'valves' ? check.value.rows : []);
const spans = computed(() => check.value?.kind === 'supports' ? check.value.rows : []);
const crossings = computed(() => check.value?.kind === 'walls' ? check.value.rows : []);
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
  if ((mode === 'supports' || mode === 'walls') && !source.value?.designMillimetres) {
    status.value = '直段与模型的坐标系未核实，无法定位。';
    return;
  }
  const controller = new AbortController();
  request = controller;
  busy.value = mode;
  try {
    if (mode === 'walls') {
      const { crossings: rows, skipped, unavailable } = await wallCrossings(props.branch, version, controller.signal);
      if (controller.signal.aborted) return;
      check.value = { kind: mode, rows };
      system.replaceExternalSource('branch-port', rows.map(crossingDimension));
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
      system.replaceExternalSource('branch-port', result.spans.map(spacingDimension));
      if (result.skipped) status.value = result.skipped + ' 个直段无法核实支吊点归属或坐标，已跳过。';
      else if (!result.spans.length) status.value = '没有同一直段内可核实的成对支吊点。';
      return;
    }
    if (mode === 'valves') {
      const { directions, skipped } = valveDirections(props.branch, version, data);
      check.value = { kind: mode, rows: directions };
      system.replaceExternalSource('branch-port', directions.map(valveDimension));
      if (skipped) status.value = skipped + ' 个阀门的主管轴或 P3 用途无法核实，已跳过。';
      else if (!directions.length) status.value = '这支管道没有阀门。';
      return;
    }
    const result = branchPorts(props.branch, version, data);
    check.value = { kind: mode, rows: result.ports };
    system.replaceExternalSource('branch-port', result.ports.map(portDimension));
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
    <button v-if="crossings.length" type="button" @click="reset()">收起穿墙中心</button>
    <button v-if="busy" type="button" @click="reset()">取消核对</button>
    <button v-if="spans.length" type="button" @click="reset()">收起支吊点</button>
    <button v-if="valves.length" type="button" @click="reset()">收起阀门方向</button>
    <button v-if="ports.length" type="button" @click="reset()">收起支口</button>
    <p v-if="status" role="status">{{ status }}</p>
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
  </section>
</template>

<style scoped>
.ports { padding: 4px 8px; font-size: 12px; color: #475569; }
button { padding: 4px; background: white; border: 1px solid #bae6fd; color: #125582; border-radius: 4px; }
button:hover, button:focus-visible { background: #e0f2fe; }
.port { display: block; width: 100%; margin-top: 4px; text-align: left; }
small { display: block; overflow-wrap: anywhere; font-size: 11px; }
</style>
