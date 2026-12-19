<script setup lang="ts">
import {computed,onBeforeUnmount,ref,shallowRef,watch} from 'vue';

import {readFaces,sectionAt,walkingFrame,type Section} from './sectionGeometry';

import type {Pose} from './envelopes';
import type {Bottleneck,PathLimit} from './pathSpace';

const props=defineProps<{pose:Pose;limit:Bottleneck;targets:string[]}>();
const emit=defineEmits<{locate:[limit:PathLimit]}>();
const busy=ref(false),note=ref(''),rows=shallowRef<Section[]>([]);
let job:AbortController|undefined;
function reset(){job?.abort();job=undefined;busy.value=false;note.value='';rows.value=[];}
watch(()=>props.pose,reset);
onBeforeUnmount(reset);
const narrow=computed(()=>[...rows.value].sort((a,b)=>a.width-b.width)[0]);
const low=computed(()=>[...rows.value].sort((a,b)=>a.height-b.height)[0]);
const frame=computed(()=>walkingFrame(props.pose));
const curve=(k:'width'|'height')=>rows.value.map(r=>[r.station*300/frame.value.length,95-90*r[k]/(k==='width'?props.pose.size_mm[1]:frame.value.height)].join(',')).join(' ');
async function check(){
  reset();const controller=new AbortController();job=controller;busy.value=true;
  try{
    const result=await readFaces(props.targets,controller.signal);
    controller.signal.throwIfAborted();
    if(!result.faces.length)throw new Error('未取得可核实的障碍物网格。');
    const length=frame.value.length;
    const count=Math.max(2,Math.min(48,Math.ceil(length/200)));
    const steps=new Set([props.limit.offset,props.limit.heightLimit?.offset??0,...Array.from({length:count+1},(_,i)=>length*(i/count))]);
    const profile:Section[]=[];
    for(const x of [...steps].filter(v=>v>=0&&v<=length).sort((a,b)=>a-b)){
      await new Promise<void>(r=>requestAnimationFrame(()=>r()));
      controller.signal.throwIfAborted();
      profile.push(sectionAt(props.pose,result.faces,x));
    }
    rows.value=profile;
    note.value=(result.exceeded?'超出网格预算。':'')+(result.missing.length?'未核实 '+result.missing.join('、')+'。':'')+
      profile.length+' 个截面，按已读取的三角面投影估算，可能遗漏截面之间和封闭体内部的障碍。';
  }catch(e){if(!controller.signal.aborted)note.value=e instanceof Error?e.message:'读取网格失败';}
  finally{if(job===controller)busy.value=false;}
}
</script>

<template>
  <div class="profile">
    <button v-if="!busy" :disabled="!targets.length" @click="check">复核网格截面</button>
    <button v-else @click="reset">取消截面复核</button>
    <p v-if="note">{{ note }}</p>
    <template v-if="narrow&&low">
      <svg viewBox="0 0 300 100" aria-label="通道纵向截面分布，宽度为蓝色，净高为橙色">
        <polyline :points="curve('width')" stroke="#125582" fill="none" stroke-width="2" />
        <polyline :points="curve('height')" stroke="#b55d00" fill="none" stroke-width="2" />
      </svg>
      <button @click="emit('locate',{at:narrow.point,offset:narrow.station,obstacle:narrow.left})">
        蓝 · 净宽 {{ narrow.width.toFixed(1) }} mm · {{ narrow.station.toFixed(1) }} mm 处 {{ narrow.left }} {{ narrow.right }}
      </button>
      <button @click="emit('locate',{at:low.ceiling,offset:low.station,obstacle:low.above})">
        橙 · 净高 {{ low.height.toFixed(1) }} mm · {{ low.station.toFixed(1) }} mm 处 {{ low.above }}
      </button>
    </template>
  </div>
</template>

<style scoped>
.profile{font-size:12px;overflow-wrap:anywhere}.profile button{display:block;margin-top:5px;border:1px solid #b8cdd9;padding:5px 8px;background:white;color:#125582;border-radius:4px;text-align:left}.profile svg{display:block;width:100%;background:#f0f5f9}
</style>
