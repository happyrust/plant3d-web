<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue';

import { Vector3 } from 'three';

import { insulationHistory } from './history';
import { readRun, refKey } from './insulatedPairs';
import InsulatedResults from './InsulatedResults.vue';
import { evidence, manualThickness, metres, sameSessions, type InsulatedReading, type LineVersion } from './insulation';
import { sharedOpening, sharedSleeve, type Aperture, type SleeveInterval } from './sharedOpening';
import { checkExtensions, type VerifiedPeer } from './sleeveExtension';

import { measurementSceneRevision } from '@/clearance/stores/measurementSceneState';
import { subscribeGenModelV1GenerationChange } from '@/model-source/genModelV1/serviceLifecycle';

type Sleeve = SleeveInterval & { fitSession?: number; id: string; fit: string; segment: string; pipeOd: number; sleeveId: number; eccentricity: number; cosine: number; center: readonly number[] };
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
const verifiedPeers = shallowRef<VerifiedPeer[]>([]);
const extensions = shallowRef<InsulatedReading[]>([]);
const extensionMessage = shallowRef('');
const extensionRequest = shallowRef<AbortController>();
const displayedRows = computed(() => [...rows.value, ...extensions.value]);
function cancelExtensions() {
  extensionRequest.value?.abort();
  extensionRequest.value=undefined;
  extensionMessage.value='';
  extensions.value=[];
}
onBeforeUnmount(cancelExtensions);
async function probeExtensions(){
  cancelExtensions();
  if(!verifiedPeers.value.length)return;
  const token=new AbortController();
  extensionRequest.value=token;
  try{
    const batch=await checkExtensions(props.branch,props.version.sesno,verifiedPeers.value,selected.value,props.manual,token.signal);
    if(token.signal.aborted)return;
    extensions.value=batch.rows;
    extensionMessage.value=batch.notes.join(' ') || '已按整根支管和套管网格复核，包括外伸段、弯头及附件。';
    insulationHistory.save(JSON.stringify(['extensions',props.branch,props.version.sesno,selected.value,props.manual,
      verifiedPeers.value.map(p=>[p.id,p.sleeve.fit])]),'套管外伸段与弯头',batch.rows,batch.notes);
  }catch(e){
    if(!token.signal.aborted)extensionMessage.value=e instanceof Error?e.message:'外伸复核失败。';
  }finally{
    if(extensionRequest.value===token)extensionRequest.value=undefined;
  }
}
const message = shallowRef('');
const busy = shallowRef(false);
const kind = computed(() => props.sleeves.length ? '套管' : '孔壁');
const source = computed(() => props.sleeves.length ? props.sleeves : props.passages);
const selected = computed(() => props.sleeves.length && props.manual.trim() ? 'manual' : mode.value);
onBeforeUnmount(subscribeGenModelV1GenerationChange(() => {
  mode.value='bare';peers.value='';allowance.value=seal.value='0';rows.value=[];cancelExtensions();verifiedPeers.value=[];
}));
watch([source, () => props.branch, () => props.version, measurementSceneRevision, insulationHistory.revision], () => {
  mode.value = 'bare';
  input.value = '';
  peers.value='';allowance.value=seal.value='0';
}, { flush: 'sync' });

watch([source, selected, input, allowance, seal, peers, () => props.manual, () => props.branch, () => props.version], async (_, __, cleanup) => {
  cancelExtensions();
  verifiedPeers.value=[];
  rows.value = [];
  busy.value = false;
  message.value = '';
  const choice = selected.value;
  const deduct=reserve.value;
  if(deduct===undefined){message.value='请核对施工预留量，单项范围 0 至 1000 mm。';return;}
  if (props.sleeves.length && props.manual.trim() && !deduct && !peers.value.trim()) return;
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
    const verified: VerifiedPeer[] = [];
    for (const item of source.value) {
      if ('kind' in item && item.kind === '弧墙') continue;
      const tube = run.tubes.filter(t => t.segment.refno === item.segment);
      const t = tube[0];
      if (!t || tube.length !== 1 || t.radius * 2 !== ('fit' in item ? item.pipeOd : item.od)) continue;
      if ('fit' in item && (!(item.cosine > 0 && item.cosine <= 1.000001) || !Number.isFinite(item.eccentricity)
        || !Number.isFinite(item.sleeveId))) continue;
      const context = {
        id: 'insulated-passages:' + choice + ':' + item.id, source: props.branch, target: 'fit' in item ? item.fit : item.wall,
        modelRefs: [item.segment], evidence: evidence(run, t), trial: manual,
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
      for(const item of source.value){
        if('kind' in item && item.kind==='弧墙')continue;
        const tubes=run.tubes.filter(t=>t.segment.refno===item.segment && t.radius*2===('fit' in item?item.pipeOd:item.od));
        const own=tubes[0];
        if(!own || tubes.length!==1)continue;
        for(const t of neighbour.tubes){
          const gap='fit' in item ? sharedSleeve(item,t,own.insulation.mm) : sharedOpening(item,t,own.insulation.mm);
          if(!gap)continue;
          if('fit' in item)verified.push({id:peer,session:neighbour.version.sesno,sleeve:item});
          const location='fit' in item?'套管 '+item.fit:'孔 '+item.wall;
          const partial='full' in gap && !gap.full;
          if(partial)message.value+=' '+peer+' 只按墙内直段算管间下界，未贯穿套管全长。外伸段需结合整件网格复核。';
          readings.push({id:['peer',item.id,peer,t.segment.order].join(':'),label:props.branch+' ↔ '+peer+' · '+location,
            modelRefs:[own.segment.refno,t.segment.refno,'fit' in item?item.fit:item.wall],source:props.branch,target:peer,trial:true,basis:'共孔管间下界',gapMm:gap.gap,bareMm:gap.bare,from:gap.from,to:gap.to,
            evidence:evidence(run,own)+' · '+evidence(neighbour,t)+' · '+location+' · 仅按墙内有限轴段核算'+(partial?' · 外伸部分待核实':'')});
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
    if(controller.signal.aborted)return;
    rows.value = readings;
    verifiedPeers.value=verified;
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
    <label class="choice">保温后{{ kind }}复核
      <select v-model="mode" :disabled="sleeves.length > 0 && !!manual.trim()">
        <option value="bare">裸管</option>
        <option value="auto">按管段读取</option>
        <option v-if="!sleeves.length" value="manual">手填试算</option>
      </select>
    </label>
    <input v-if="selected === 'manual' && !sleeves.length" v-model="input" inputmode="decimal" aria-label="预留孔保温厚度" placeholder="保温厚度 mm" />
    <p v-if="sleeves.length && manual.trim()" class="text-slate-600">清空下方手填厚度后可按管段读取。</p>
    <label class="peers">共孔支管编号
      <input v-model.lazy="peers" data-testid="shared-branch" placeholder="可选，多个以逗号分隔" />
      <small>只核对墙内两根直管之间的余量，手填厚度同时适用各管。</small>
    </label>
    <details>
      <summary>安装及封堵预留（单侧 mm）</summary>
      <label>安装公差 <input v-model="allowance" inputmode="decimal" /></label>
      <label>封堵厚度 <input v-model="seal" inputmode="decimal" /></label>
      <p>沿最小间隔方向扣减，结果仅供试算。扣减前读数见计算来源。</p>
    </details>
    <div v-if="busy">正在核对管段…</div>
    <div v-if="message" role="status">{{ message }}</div>
    <div v-if="verifiedPeers.length" class="extension">
      <button v-if="extensionRequest" type="button" @click="cancelExtensions">取消外伸复核</button>
      <button v-else type="button" data-testid="check-extensions" @click="probeExtensions">复核套管外伸段与弯头</button>
      <p>按整件网格测量。手填时双管各外扩一次，管件保温不明时保留网格原值。</p>
      <p v-if="extensionMessage" role="status">{{ extensionMessage }}</p>
    </div>
    <InsulatedResults v-if="rows.length" :rows="displayedRows" source="insulated-passages" :displayed="true" />
  </section>
</template>

<style scoped>
.extension{padding:6px 0;line-height:1.5}.extension button{border:1px solid #93b4c9;border-radius:4px;padding:4px;color:#125582}
.choice,.peers{display:block;margin-bottom:8px}
.peers input{display:block;box-sizing:border-box;width:100%;margin:4px 0;padding:5px 7px;border:1px solid #b8cadb;border-radius:4px}
.peers small{display:block;color:#47647d;line-height:1.5}
[role=status]{margin:6px 0;color:#90520c;overflow-wrap:anywhere}
</style>
