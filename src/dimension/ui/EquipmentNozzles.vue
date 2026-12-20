<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue';

import { equipmentNozzles, nozzleDimension, type EquipmentNozzle } from '../adapters/equipmentNozzle';
import { matchesModelSessions } from '../adapters/verifiedDependencies';

import type { MbdDiagnosticsSourceSnapshot } from '@/composables/useMbdDiagnosticsStore';

import { genModelV1ElementPtset } from '@/api/genModelV1Api';
import { mbdPackages, mbdSubjectRefno } from '@/composables/mbdPackages';
import { useMbdDiagnosticsStore } from '@/composables/useMbdDiagnosticsStore';
import { useViewerContext } from '@/composables/useViewerContext';

const { dimensionSystem, modelUnitCompareActive } = useViewerContext();
const { snapshot } = useMbdDiagnosticsStore();
const equipment = computed(() => mbdPackages(snapshot.value.sources).accepted.filter(source =>
  source.subject?.noun === 'EQUI' && (source.annotationType === 'em4_equi' || source.annotationType === 'em9_equi')));
type Check = { refno: string } & (
  | { kind: 'loading'; request: AbortController }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; nozzles: EquipmentNozzle[]; skipped: number; active?: string }
);
const check = shallowRef<Check>();
const notice = shallowRef('');
const xyz = (values: readonly number[], digits: number) => values.map(v => Number(v.toFixed(digits))).join(' / ');

function clear(system = dimensionSystem.value) {
  const old = check.value;
  check.value = undefined;
  notice.value = '';
  if (old?.kind === 'loading') old.request.abort();
  if (system && old?.kind === 'ready' && old.active) {
    if (system.viewport.getSelection() === old.active) system.viewport.setSelection(null);
    system.replaceExternalSource('equipment-nozzle', []);
  }
}
watch([snapshot, dimensionSystem, () => modelUnitCompareActive?.value], (_, [, previous]) => clear(previous), { flush: 'sync' });
onBeforeUnmount(() => clear());

function show(nozzle: EquipmentNozzle, focus: boolean) {
  const current = check.value;
  const system = dimensionSystem.value;
  if (!system || current?.kind !== 'ready') return;
  notice.value = '';
  if (nozzle.id !== current.active) {
    const record = nozzleDimension(nozzle);
    system.replaceExternalSource('equipment-nozzle', [{ ...record, modelRefs: [check.value?.refno ?? '', nozzle.component] }]);
    check.value = { ...current, active: nozzle.id };
  }
  if (!focus) return;
  if (!system.externalRegistry.visibleRecord(nozzle.id)) {
    notice.value = '请先在标注列表恢复该项。';
    return;
  }
  system.viewport.setSelection(nozzle.id);
  if (!system.focusExternalDimension(nozzle.id)) notice.value = '当前视口无法定位该管嘴。';
}

async function toggle(source: MbdDiagnosticsSourceSnapshot) {
  const refno = mbdSubjectRefno(source);
  const close = check.value?.refno === refno;
  clear();
  if (close || !dimensionSystem.value) return;
  const version = source.sourceVersion;
  const sessions = snapshot.value.modelSessionsByDbnum;
  if (!source.designMillimetres || !version || !matchesModelSessions(version, sessions)) {
    check.value = { refno, kind: 'error', message: !source.designMillimetres
      ? '设备坐标系未核实，无法定位管嘴。' : '设备与标注版本未核实，请刷新标注。' };
    return;
  }
  const request = new AbortController();
  check.value = { refno, kind: 'loading', request };
  try {
    const data = await genModelV1ElementPtset({ refno, includeMembers: true }, { signal: request.signal });
    if (request.signal.aborted) return;
    const result = equipmentNozzles(refno, version, data);
    check.value = { refno, kind: 'ready', ...result };
    const first = result.nozzles[0];
    if (first) show(first, false);
  } catch (error) {
    if (!request.signal.aborted) {
      clear();
      check.value = { refno, kind: 'error', message: error instanceof Error ? error.message : '设备目录读取失败。' };
    }
  }
}
</script>

<template>
  <section v-if="equipment.length && !modelUnitCompareActive" data-testid="equipment-nozzles"
    class="mt-2 max-h-64 overflow-y-auto rounded border border-slate-200 bg-white p-2 text-xs tabular-nums">
    <div class="flex flex-wrap gap-1">
      <button v-for="source in equipment" :key="mbdSubjectRefno(source)" type="button"
        :aria-expanded="check?.refno === mbdSubjectRefno(source)" :data-equipment="mbdSubjectRefno(source)"
        class="rounded border border-sky-700 px-2 py-1 text-sky-800 hover:bg-sky-50" @click="toggle(source)">
        {{ check?.refno === mbdSubjectRefno(source) ? (check.kind === 'loading' ? '取消核对' : '收起管嘴') : '管嘴定位' }}
        · {{ mbdSubjectRefno(source) }}
      </button>
    </div>
    <p v-if="check?.kind === 'loading'" role="status">正在核对直属管嘴目录 P1…</p>
    <p v-else-if="check?.kind === 'error'" class="text-amber-800" role="status">{{ check.message }}</p>
    <template v-else-if="check?.kind === 'ready'">
      <p class="my-1 text-slate-600" role="status">
        <template v-if="check.nozzles.length">直属管嘴 {{ check.nozzles.length }} 个可定位。选择一项查看 P1。</template>
        <template v-if="check.skipped">已跳过 {{ check.skipped }} 个无法核实目录 P1 的直属管嘴。</template>
        <template v-else-if="!check.nozzles.length">该设备没有直属管嘴。</template>
      </p>
      <p v-if="notice" class="text-amber-800" role="status">{{ notice }}</p>
      <button v-for="n in check.nozzles" :key="n.id" type="button" :data-nozzle="n.component"
        class="block w-full rounded px-2 py-1 text-left hover:bg-sky-50" :aria-pressed="check.active === n.id"
        :class="check.active === n.id ? 'bg-sky-100 text-sky-900' : 'text-slate-700'" @click="show(n, true)">
        <strong>{{ n.component }}</strong> · 通径 {{ n.bore }} mm
        <span class="block">P1 XYZ {{ xyz(n.point, 2) }} mm</span>
        <span class="block">轴向 XYZ {{ xyz(n.direction, 4) }}</span>
      </button>
    </template>
  </section>
</template>
