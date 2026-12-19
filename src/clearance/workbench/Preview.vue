<script setup lang="ts">
import { computed,onBeforeUnmount,ref,shallowRef,watch } from 'vue';

import {Box3,Vector3} from 'three';

import {type Pose,type XYZ} from '../access/envelopes';
import {showEnvelope} from '../access/overlay';

import {dragPreview} from './drag';
import Favorites from './Favorites.vue';
import {refs} from './scan';

import {genModelV1Fetch,isGenModelV1ApiError} from '@/api/genModelV1Api';
import {getGlobalSelectedRefno} from '@/composables/useSelectionStore';
import {useViewerContext} from '@/composables/useViewerContext';
import {subscribeGenModelV1GenerationChange} from '@/model-source/genModelV1/serviceLifecycle';

type Reading={source:string;target:string;distance_mm:number;remaining_mm:number;intersects:boolean;sessions:number[]};
type Pair={unit:string;trial:boolean;before:Reading;after:Reading};
const {viewerRef,modelUnitCompareActive}=useViewerContext();
const source=ref(''),target=ref(''),delta=ref<XYZ>([0,0,0]),layer=ref([0,0]),reach=ref(1000);
const message=ref(''),result=shallowRef<Pair>(),working=ref(false);
let cancel:AbortController|undefined,remove:(()=>void)|undefined;
const handle=shallowRef<ReturnType<typeof dragPreview>>();
function detach(){handle.value?.dispose();handle.value=undefined;}
function drag(){
  if(handle.value){detach();return;}
  if(!viewerRef.value||modelUnitCompareActive.value||!valid.value)return;
  try{
    handle.value=dragPreview(viewerRef.value,refs(source.value),delta.value,d=>{delta.value=d;},()=>void calculate());
    draw();
  }catch(e){message.value=String(e);}
}
const undo=ref<XYZ[]>([[0,0,0]]),cursor=ref(0);
function clear(){
  cancel?.abort();cancel=undefined;remove?.();remove=undefined;result.value=undefined;message.value='';working.value=false;
}
function reset(){detach();undo.value=[[0,0,0]];cursor.value=0;delta.value=[0,0,0];clear();}
const off=subscribeGenModelV1GenerationChange(()=>{source.value='';target.value='';reset();});
onBeforeUnmount(()=>{off();detach();clear();});
watch([source,target,modelUnitCompareActive,viewerRef],reset,{flush:'sync'});
const valid=computed(()=>delta.value.every(v=>Number.isFinite(v)&&Math.abs(v)<=1e6)&&layer.value.every(v=>Number.isFinite(v)&&v>=0&&v<=1000));
function draw(){
  clear();const viewer=viewerRef.value;
  if(!viewer||modelUnitCompareActive.value||!valid.value)return;
  handle.value?.move(delta.value);
  const inverse=viewer.__dtxLayer.getGlobalModelMatrix().clone().invert();
  const bounds=(id:string)=>{
    const v=viewer.scene.getAABB([id,...viewer.scene.getSubtreeRefnos([id])]);
    if(!v||v.length!==6||!Array.from(v).every(Number.isFinite))throw new Error('请先加载所选构件。');
    return new Box3(new Vector3().fromArray(v),new Vector3().fromArray(v,3)).applyMatrix4(inverse);
  };
  const poses:Pose[]=[];
  let gap=Infinity;
  try{
    const targets=refs(target.value).map(bounds);
    for(const id of refs(source.value)){
      const box=bounds(id).translate(new Vector3(...delta.value));
      poses.push({center_mm:box.getCenter(new Vector3()).toArray(),axis:[1,0,0],up:[0,0,1],size_mm:box.getSize(new Vector3()).toArray(),shape:'box'});
      for(const other of targets){
        const p=box.clampPoint(other.getCenter(new Vector3()),new Vector3());
        gap=Math.min(gap,other.distanceToPoint(p));
      }
    }
    if(poses.length)remove=showEnvelope(viewer,poses,null,false);
    if(Number.isFinite(gap))message.value='包围盒估算余量 '+(gap-layer.value[0]!-layer.value[1]!).toFixed(2)+' mm';
  }catch(e){message.value=String(e);}
}
watch([delta,layer],draw,{deep:true,flush:'sync'});
async function calculate(record=true){
  if(!valid.value||modelUnitCompareActive.value)return;
  cancel?.abort();const token=new AbortController();cancel=token;
  working.value=true;result.value=undefined;
  try{
    const a=refs(source.value),b=refs(target.value);
    if(!a.length||!b.length||a.some(id=>b.includes(id)))throw new Error('请选择不重叠的来源与目标。');
    if(record && delta.value.some((x,i)=>x!==undo.value[cursor.value]![i])){
      undo.value.splice(cursor.value+1,Infinity,[...delta.value]);cursor.value++;
    }
    const data=await genModelV1Fetch<Pair>('/api/v1/spatial/clearance-preview',{method:'POST',signal:token.signal,timeoutMs:90000,
      body:{source_refnos:a,target_refnos:b,delta_mm:delta.value,insulation_mm:layer.value}});
    if(token.signal.aborted)return;
    if(!data.trial||data.unit!=='mm'||![data.before,data.after].every(v=>Number.isFinite(v?.remaining_mm)&&Number.isFinite(v.distance_mm)&&v.distance_mm>=0&&v.sessions?.length===2&&v.sessions.every(n=>Number.isSafeInteger(n)&&n>=0)))throw new Error('试算结果缺失测量依据。');
    result.value=data;message.value='仅对指定对象作终点复核，不含移动途中和未选对象。';
  }catch(e){if(!token.signal.aborted)message.value=isGenModelV1ApiError(e)&&e.status===404&&!e.hasEnvelope
    ?'当前服务缺少移位实体复核接口，预览仅为包围盒估算。':String(e);}
  finally{if(cancel===token)working.value=false;}
}
function move(i:number){cursor.value=i;delta.value=[...undo.value[i]!];void calculate(false);}
function applyFavorite(raw:string){
  try{
    const v=JSON.parse(raw);
    if(typeof v.source!=='string'||typeof v.target!=='string'||!Array.isArray(v.delta)||v.delta.length!==3||!v.delta.every(Number.isFinite)||!Array.isArray(v.layer)||v.layer.length!==2||!v.layer.every(Number.isFinite))throw new Error();
    reset();source.value=v.source;target.value=v.target;delta.value=v.delta;layer.value=v.layer;
  }catch{message.value='收藏参数已失效';}
}
</script>

<template>
  <section class="preview">
    <strong>临时平移试算 · 设计坐标 mm</strong>
    <p v-if="modelUnitCompareActive">请先退出历史版本对比。</p>
    <p>拖动三轴手柄或滑块预览移动范围，松开后核实指定实体间距。原模型保持原位。</p>
    <label>来源编号（可多选）<button @click="source=getGlobalSelectedRefno()??''">读取选中</button><textarea v-model="source" rows="2" /></label>
    <label>目标编号（可多选）<button @click="target=getGlobalSelectedRefno()??''">读取选中</button><textarea v-model="target" rows="2" /></label>
    <button :disabled="!source||!valid||modelUnitCompareActive" data-testid="preview-drag" @click="drag">{{ handle?'收起三轴手柄':'三维拖动' }}</button>
    <label>拖动范围 ± <input v-model.number="reach" type="number" min="1" max="1000000" /></label>
    <label v-for="(_,i) in delta" :key="i">{{ 'XYZ'[i] }}
      <input v-model.number="delta[i]" type="range" :min="-reach" :max="reach" step="1" @change="calculate()" />
      <input v-model.number="delta[i]" type="number" step="any" @change="calculate()" />
    </label>
    <p>未建保温时可扣减两侧厚度，已建保温实体请保留 0。</p>
    <label v-for="(_,i) in layer" :key="i">{{ i?'目标':'来源' }}外加保温 <input v-model.number="layer[i]" type="number" min="0" max="1000" @change="calculate()" /></label>
    <button :disabled="!valid||working" @click="calculate()">实体复核</button>
    <button :disabled="!cursor" @click="move(cursor-1)">撤销</button><button :disabled="cursor+1>=undo.length" @click="move(cursor+1)">重做</button>
    <button @click="reset">重置</button>
    <p v-if="!valid">请核对位移与保温厚度。</p>
    <p role="status">{{ working?'复核中…':message }}</p>
    <div v-if="result">
      <p v-for="(r,i) in [result.before,result.after]" :key="i">{{ i?'调整后':'调整前' }} · {{ r.source }} ↔ {{ r.target }}<br />实体 {{ r.distance_mm.toFixed(2) }} mm · 余量 {{ r.remaining_mm.toFixed(2) }} mm {{ r.intersects?'实体相交':'' }}</p>
      <strong>变化 {{ (result.after.remaining_mm-result.before.remaining_mm).toFixed(2) }} mm</strong>
    </div>
    <Favorites kind="preview" :params="JSON.stringify({source,target,delta,layer})" @apply="applyFavorite" />
  </section>
</template>

<style scoped>
.preview{padding:14px;height:100%;overflow:auto;font-size:13px;color:#17384e;line-height:1.7}label{display:block;margin:9px 0}button,input,textarea{border:1px solid #c5d4de;border-radius:4px;padding:4px;margin:2px}textarea{width:100%}input[type=number]{width:92px}input[type=range]{width:44%;accent-color:#125582}strong{color:#125582}
</style>
