<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue';

import { Vector3 } from 'three';

import { insulationHistory } from './history';
import { readRun, refKey } from './insulatedPairs';
import InsulatedResults from './InsulatedResults.vue';
import { evidence, manualThickness, metres, sameSessions, type InsulatedReading, type LineVersion } from './insulation';
import { sharedOpening, type Aperture } from './sharedOpening';

import { measurementSceneRevision } from '@/clearance/stores/measurementSceneState';
import { subscribeGenModelV1GenerationChange } from '@/model-source/genModelV1/serviceLifecycle';

type Sleeve = { id: string; fit: string; segment: string; pipeOd: number; sleeveId: number; eccentricity: number; cosine: number; center: readonly number[] };
type Passage = { id: string; kind: '弧墙' } | Aperture & {
  id: string; kind: '矩形孔' | '圆孔'; wall: string; segment: string; od: number; gap: number;
  pipe: readonly number[]; rim: readonly number[]; center: readonly number[];
};
const props = defineProps<{ branch: string; version: { dbnum: number; sesno: number; databases: readonly LineVersion['databases'][number][] };
  sleeves: readonly Sleeve[]; passages: readonly Passage[]; manual: string }>();
const mode = shallowRef<'bare' | 'auto' | 'manual'>('bare');
const input = shallowRef('');
const allowance = shallowRef('0');
const seal = shallowRef('0');
const peers=shallowRef('');
const reserve = computed(()=>{
  const a=manualThickness(allowance.value),b=manualThickness(seal.value);
  return a===undefined || b===undefined ? undefined : a+b;
});
const rows = shallowRef<InsulatedReading[]>([]);
const message = shallowRef('');
const busy = shallowRef(false);
const kind = computed(() => props.sleeves.length ? '套管' : '孔壁');
const source = computed(() => props.sleeves.length ? props.sleeves : props.passages);
const selected = computed(() => props.sleeves.length && props.manual.trim() ? 'manual' : mode.value);
onBeforeUnmount(subscribeGenModelV1GenerationChange(() => {
  mode.value='bare';peers.value='';allowance.value=seal.value='0';rows.value=[];
}));
watch([source, () => props.branch, () => props.version, () => props.manual, measurementSceneRevision, insulationHistory.revision], () => {
  mode.value = 'bare';
  input.value = '';
  peers.value='';allowance.value=seal.value='0';
}, { flush: 'sync' });

watch([source, selected, input, allowance, seal, peers, () => props.manual], async (_, __, cleanup) => {
  rows.value = [];
  busy.value = false;
  message.value = '';
  const choice = selected.value;
  const deduct=reserve.value;
  if(deduct===undefined){message.value='请核对施工预留量，单项范围 0 至 1000 mm。';return;}
  if (props.sleeves.length && props.manual.trim() && !deduct) return;
  if (choice === 'bare' && !deduct && !peers.value.trim()) return;
  const manual = choice === 'manual';
  const mm = manual ? manualThickness(props.sleeves.length ? props.manual : input.value) : undefined;
  if (manual && mm === undefined) {
    message.value = '请输入 0 至 1000 mm 的厚度，最多三位小数。';
    return;
  }
  const controller = new AbortController();
  cleanup(() => controller.abort());
  busy.value = true;
  try {
    const { run } = await readRun(props.branch, manual ? { mode: 'manual', mm: mm! } : { mode: choice }, controller.signal);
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
    const wallCount=readings.length;
    const others=[...new Set(peers.value.split(/[,，\s]+/).filter(Boolean).map(refKey))];
    if(others.length>32)throw new Error('最多同时核对 32 根共孔管。');
    for(const peer of others){
      if(peer===props.branch)continue;
      const {run:neighbour}=await readRun(peer,manual?{mode:'manual',mm:mm!}:{mode:choice},controller.signal);
      if(!sameSessions(run.version,neighbour.version))throw new Error('共孔管版本不一致');
      const before=readings.length;
      for(const item of props.passages){
        if(item.kind==='弧墙')continue;
        const own=run.tubes.find(t=>t.segment.refno===item.segment&&t.radius*2===item.od);
        if(!own)continue;
        for(const t of neighbour.tubes){
          const gap=sharedOpening(item,t,own.insulation.mm);
          if(gap)readings.push({id:['peer',item.id,peer,t.segment.order].join(':'),label:props.branch+' ↔ '+peer,
            source:props.branch,target:peer,trial:true,basis:'共孔管间下界',gapMm:gap.gap,bareMm:gap.bare,from:gap.from,to:gap.to,
            evidence:evidence(run,own)+' · '+evidence(neighbour,t)+' · 按墙内有限轴段核算'});
        }
      }
      if(before===readings.length||neighbour.skipped)message.value+=' '+peer+' 未找到同孔直管或存在未核实段。';
    }
    if(deduct>0) {
      for(const [i,row] of readings.entries())if(row.basis!=='共孔管间下界')readings[i]={...row,id:row.id+':reserve',trial:true,
        gapMm:row.gapMm-deduct,from:row.to,
        label:row.label+' · 扣预留后',
        evidence:row.evidence+' · 扣减前 '+row.gapMm.toFixed(2)+' mm · 安装公差 '+allowance.value+' mm · 封堵 '+seal.value+' mm'};
    }
    if (wallCount !== source.value.length) message.value += '部分管段的厚度、外径或身份无法核实，已跳过。';
    rows.value = readings;
    insulationHistory.save(JSON.stringify(['passages', props.branch, choice, mm, allowance.value, seal.value, peers.value, source.value.map(i => i.id)]),
      kind.value + (manual || deduct>0 ? ' · 手填试算' : ' · 按管段读取'), readings, message.value ? [message.value] : []);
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
    <input v-if="selected === 'manual' && !sleeves.length" v-model="input" inputmode="decimal" aria-label="预留孔保温厚度" placeholder="保温厚度 mm" />
    <p v-if="sleeves.length && manual.trim()" class="text-slate-600">清空下方手填厚度后可按管段读取。</p>
    <label v-if="!sleeves.length">共孔支管编号
      <input v-model.lazy="peers" placeholder="可选，多个以逗号分隔" />
      <small>核对其他穿过同一孔洞的直段，手填厚度同时适用各管。</small>
    </label>
    <details>
      <summary>安装及封堵预留（单侧 mm）</summary>
      <label>安装公差 <input v-model="allowance" inputmode="decimal" /></label>
      <label>封堵厚度 <input v-model="seal" inputmode="decimal" /></label>
      <p>沿最小间隔方向扣减，结果仅供试算。扣减前读数见计算来源。</p>
    </details>
    <div v-if="busy">正在核对管段…</div>
    <div v-if="message" role="status">{{ message }}</div>
    <InsulatedResults v-if="rows.length" :rows="rows" source="insulated-passages" :displayed="true" />
  </section>
</template>
