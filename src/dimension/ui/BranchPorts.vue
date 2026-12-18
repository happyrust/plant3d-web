<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue';

import { branchPorts, portDimension, portLabel, type BranchPort } from '../adapters/branchPort';

import { genModelV1ElementPtset } from '@/api/genModelV1Api';
import { useMbdDiagnosticsStore } from '@/composables/useMbdDiagnosticsStore';
import { useViewerContext } from '@/composables/useViewerContext';
import { toRefnoKey } from '@/utils/refnoKey';

const props = defineProps<{ branch: string }>();
const { dimensionSystem } = useViewerContext();
const { snapshot } = useMbdDiagnosticsStore();
const source = computed(() => snapshot.value.sources.find(s => !s.loadError && !s.deduplicatedInto
  && !s.deleted && toRefnoKey(s.subject?.refno ?? s.refno) === props.branch));
const ports = shallowRef<BranchPort[]>([]);
const status = shallowRef('');
const busy = shallowRef(false);
let request: AbortController | undefined;

function reset(system = dimensionSystem.value) {
  request?.abort();
  request = undefined;
  busy.value = false;
  status.value = '';
  if (system && ports.value.length) {
    if (ports.value.some(port => port.id === system.viewport.getSelection())) system.viewport.setSelection(null);
    system.replaceExternalSource('branch-port', []);
  }
  ports.value = [];
}
watch([source, dimensionSystem], (_, [, previous]) => reset(previous));
onBeforeUnmount(() => reset());

async function load() {
  reset();
  const version = source.value?.sourceVersion;
  const system = dimensionSystem.value;
  if (!version || !system) return;
  const controller = new AbortController();
  request = controller;
  busy.value = true;
  try {
    const data = await genModelV1ElementPtset({ refno: props.branch, includeMembers: true }, { signal: controller.signal });
    if (controller.signal.aborted || dimensionSystem.value !== system || version !== source.value?.sourceVersion) return;
    const result = branchPorts(props.branch, version, data);
    ports.value = result.ports;
    system.replaceExternalSource('branch-port', ports.value.map(portDimension));
    status.value = result.skipped ? result.skipped + ' 个支口缺少可靠的轴线或目录点，已跳过。'
      : !ports.value.length ? '没有三通或支管座。' : '';
  } catch (error) {
    if (!controller.signal.aborted) status.value = error instanceof Error ? error.message : '目录点读取失败';
  } finally {
    if (request === controller) busy.value = false;
  }
}

function locate(port: BranchPort) {
  const system = dimensionSystem.value;
  if (!system || !system.externalRegistry.visibleRecord(port.id)) {
    status.value = '请先在标注列表恢复该支口。';
    return;
  }
  system.viewport.setSelection(port.id);
  if (!system.focusExternalDimension(port.id)) status.value = '当前视口无法定位此支口。';
}
</script>

<template>
  <section v-if="source?.sourceVersion" class="ports" data-testid="branch-ports">
    <button type="button" :disabled="busy" @click="load">{{ busy ? '核对目录点…' : '标注三通与支管座' }}</button>
    <button v-if="ports.length" type="button" @click="reset()">收起支口</button>
    <p v-if="status" role="status">{{ status }}</p>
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
