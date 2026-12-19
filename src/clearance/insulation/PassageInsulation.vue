<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue';

import { Vector3 } from 'three';

import { insulationHistory } from './history';
import { readRun } from './insulatedPairs';
import InsulatedResults from './InsulatedResults.vue';
import { evidence, manualThickness, metres, sameSessions, type InsulatedReading, type LineVersion } from './insulation';

import { measurementSceneRevision } from '@/clearance/stores/measurementSceneState';
import { subscribeGenModelV1GenerationChange } from '@/model-source/genModelV1/serviceLifecycle';

type Sleeve = { id: string; fit: string; segment: string; pipeOd: number; sleeveId: number; eccentricity: number; cosine: number; center: readonly number[] };
type Passage = { id: string; kind: '弧墙' } | {
  id: string; kind: '矩形孔' | '圆孔'; wall: string; segment: string; od: number; gap: number;
  pipe: readonly number[]; rim: readonly number[]; center: readonly number[];
};
const props = defineProps<{ branch: string; version: { dbnum: number; sesno: number; databases: readonly LineVersion['databases'][number][] };
  sleeves: readonly Sleeve[]; passages: readonly Passage[]; manual: string }>();
const mode = shallowRef<'bare' | 'auto' | 'manual'>('bare');
const input = shallowRef('');
const rows = shallowRef<InsulatedReading[]>([]);
const message = shallowRef('');
const busy = shallowRef(false);
const kind = computed(() => props.sleeves.length ? '套管' : '孔壁');
const source = computed(() => props.sleeves.length ? props.sleeves : props.passages);
const selected = computed(() => props.sleeves.length && props.manual.trim() ? 'bare' : mode.value);
onBeforeUnmount(subscribeGenModelV1GenerationChange(() => { mode.value = 'bare'; }));
watch([source, () => props.branch, () => props.version, () => props.manual, measurementSceneRevision, insulationHistory.revision], () => {
  mode.value = 'bare';
  input.value = '';
}, { flush: 'sync' });

watch([source, selected, input], async (_, __, cleanup) => {
  rows.value = [];
  busy.value = false;
  message.value = '';
  const choice = selected.value;
  if (choice === 'bare') return;
  const manual = choice === 'manual';
  const mm = manual ? manualThickness(input.value) : undefined;
  if (manual && mm === undefined) {
    message.value = '请输入 0 至 1000 mm 的厚度，最多三位小数。';
    return;
  }
  const controller = new AbortController();
  cleanup(() => controller.abort());
  busy.value = true;
  try {
    const { run } = await readRun(props.branch, manual ? { mode: 'manual', mm: mm! } : { mode: 'auto' }, controller.signal);
    if (controller.signal.aborted) return;
    if (!props.version.databases?.length || run.version.dbnum !== props.version.dbnum || run.version.sesno !== props.version.sesno
      || !sameSessions({ ...props.version, databases: [...props.version.databases] }, run.version)) throw new Error('保温与穿墙核验版本不一致。');
    const readings: InsulatedReading[] = [];
    for (const item of source.value) {
      if ('kind' in item && item.kind === '弧墙') continue;
      const tube = run.tubes.filter(t => t.segment.refno === item.segment);
      const t = tube[0];
      if (!t || tube.length !== 1 || t.radius * 2 !== ('fit' in item ? item.pipeOd : item.od)) continue;
      if ('fit' in item && (!(item.cosine > 0 && item.cosine <= 1.000001) || !Number.isFinite(item.eccentricity)
        || !Number.isFinite(item.sleeveId))) continue;
      const context = {
        id: 'insulated-passages:' + choice + ':' + item.id, source: props.branch, target: 'fit' in item ? item.fit : item.wall,
        evidence: evidence(run, t), trial: manual,
      };
      const center = metres(new Vector3().fromArray(item.center));
      if ('fit' in item) {
        const bareMm = item.sleeveId / 2 - item.eccentricity - t.radius / item.cosine;
        readings.push({ ...context, bareMm, gapMm: bareMm - t.insulation.mm / item.cosine, basis: '套管余量下界',
          from: center, to: center, label: '套管 ' + item.fit });
      } else {
        const rim = new Vector3().fromArray(item.rim), pipe = new Vector3().fromArray(item.pipe);
        const gapMm = item.gap - t.insulation.mm;
        const outer = pipe.clone().addScaledVector(rim.clone().sub(pipe).normalize(), t.insulation.mm);
        readings.push({ ...context, basis: '孔壁名义间隔', label: item.kind + ' ' + item.wall,
          bareMm: item.gap, gapMm, from: gapMm > 0 ? metres(outer) : center, to: gapMm > 0 ? metres(rim) : center });
      }
    }
    if (readings.length !== source.value.length) message.value = '部分管段的厚度、外径或身份无法核实，已跳过。';
    rows.value = readings;
    insulationHistory.save(JSON.stringify(['passages', props.branch, choice, mm, source.value.map(i => i.id)]),
      kind.value + (manual ? ' · 手填试算' : ' · 按管段读取'), readings, message.value ? [message.value] : []);
  } catch (error) {
    if (!controller.signal.aborted) message.value = error instanceof Error ? error.message : '保温读取失败。';
  } finally {
    if (!controller.signal.aborted) busy.value = false;
  }
}, { flush: 'sync' });
</script>

<template>
  <section class="my-1 rounded border border-slate-200 p-2" data-testid="passage-insulation">
    <label>保温后{{ kind }}复核
      <select v-model="mode" :disabled="sleeves.length > 0 && !!manual.trim()">
        <option value="bare">裸管</option>
        <option value="auto">按管段读取</option>
        <option v-if="!sleeves.length" value="manual">手填试算</option>
      </select>
    </label>
    <input v-if="selected === 'manual'" v-model="input" inputmode="decimal" aria-label="预留孔保温厚度" placeholder="保温厚度 mm" />
    <p v-if="sleeves.length && manual.trim()" class="text-slate-600">清空下方手填厚度后可按管段读取。</p>
    <div v-if="busy">正在核对管段…</div>
    <div v-if="message" role="status">{{ message }}</div>
    <InsulatedResults v-if="rows.length" :rows="rows" source="insulated-passages" :displayed="true" />
  </section>
</template>
