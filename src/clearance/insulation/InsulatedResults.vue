<script setup lang="ts">
import { defineAsyncComponent, onBeforeUnmount, shallowRef, watch } from 'vue';

import { displayReading, readingDimension, readingText, type InsulatedReading } from './insulation';

import { useViewerContext } from '@/composables/useViewerContext';

const ClearanceRuleActions = defineAsyncComponent(() => import('@/components/rule-check/ClearanceRuleActions.vue').then(module => module.default));
const props = defineProps<{
  rows: readonly InsulatedReading[];
  source: 'insulated-pipes' | 'insulated-structure' | 'insulated-passages';
  displayed: boolean;
}>();
const { dimensionSystem } = useViewerContext();
const active = shallowRef('');
const error = shallowRef('');

function clear(system = dimensionSystem.value) {
  if (active.value && system) {
    if (system.viewport.getSelection() === active.value) system.viewport.setSelection(null);
    system.replaceExternalSource(props.source, []);
  }
  active.value = '';
  error.value = '';
}

function select(row: InsulatedReading, fly: boolean) {
  const system = dimensionSystem.value;
  if (!system || props.displayed === false) return;
  error.value = '';
  if (row.id !== active.value) {
    system.replaceExternalSource(props.source, [readingDimension(row, props.source)]);
    active.value = row.id;
  }
  if (!fly) return;
  if (!system.externalRegistry.visibleRecord(row.id)) {
    error.value = '请先恢复这条标注。';
    return;
  }
  system.viewport.setSelection(row.id);
  if (!system.focusExternalDimension(row.id)) error.value = '当前视口无法定位，请检查模型是否加载。';
}

watch([() => props.rows, dimensionSystem, () => props.displayed], ([rows], previous) => {
  clear(previous?.[1]);
  if (rows[0]) select(rows[0], false);
}, { immediate: true, flush: 'post' });
onBeforeUnmount(() => clear());
</script>

<template>
  <div class="mt-1 text-xs tabular-nums">
    <p v-if="error" class="text-amber-800" role="status">{{ error }}</p>
    <div class="max-h-60 overflow-auto">
      <div v-for="row in rows" :key="row.id" class="my-1 rounded border border-slate-200 bg-white p-1">
        <button type="button" class="reading" :class="{ 'bg-sky-50': active === row.id }"
          :data-insulated-result="row.id" :aria-pressed="active === row.id" :disabled="displayed === false" @click="select(row, true)">
          <strong :class="row.gapMm < 0.01 ? 'text-amber-800' : 'text-sky-900'">{{ readingText(row) }}</strong>
          <span class="block break-all">{{ row.label }}</span>
          <span v-if="row.bareMm !== null">同处裸管 {{ displayReading(row, row.bareMm).toFixed(2) }} mm</span>
        </button>
        <details class="break-all text-slate-600">
          <summary class="cursor-pointer">计算来源</summary>{{ row.evidence }}
        </details>
        <ClearanceRuleActions v-if="active === row.id && source !== 'insulated-passages'"
          :source="row.source" :target="row.target" :label="row.basis" :measured-mm="row.gapMm"
          :basis="row.trial ? 'trial' : row.basis === '指定实体净距' ? 'mesh' : row.basis === '管端下界' ? 'estimate' : 'nominal'"
          :point-mm="row.from.map(value => value * 1000)"
          :rule-ids="source === 'insulated-pipes' ? ['layout-005', 'hyd-001-4', 'hyd-001-5'] : ['layout-001', 'hyd-001-2']" />
      </div>
    </div>
  </div>
</template>

<style scoped>
button.reading {
  display: flex;
  width: 100%;
  height: auto;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 5px 8px;
  white-space: normal;
  line-height: 1.45;
  overflow-wrap: anywhere;
  text-align: left;
}
button.reading[aria-pressed="true"] { border-color: #125582; color: #125582; }
</style>
