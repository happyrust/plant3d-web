<script setup lang="ts">
import {computed,onBeforeUnmount,onMounted,ref,watch} from 'vue';

import {genModelV1Health} from '@/api/genModelV1Api';
import {getAuthToken,readClearanceFavorites,saveClearanceFavorites} from '@/api/reviewApi';
import {useUserStore} from '@/composables/useUserStore';
import {useViewerContext} from '@/composables/useViewerContext';
import {getOutputProjectFromUrl,onCurrentProjectPathChange} from '@/lib/currentProject';
import {subscribeGenModelV1GenerationChange} from '@/model-source/genModelV1/serviceLifecycle';

type Favorite={id:string;name:string;kind:string;params:string;camera?:number[]};
type Cache={revision:number;items:Favorite[];dirty:boolean};
const props=defineProps<{kind:string;params:string}>();
const emit=defineEmits<{apply:[params:string]}>();
const {viewerRef}=useViewerContext();
const {currentUserId}=useUserStore();
const project=ref(getOutputProjectFromUrl()??''),mdb=ref(''),name=ref(''),note=ref('');
const key=computed(()=>JSON.stringify(['clearance-v2',project.value,mdb.value,currentUserId.value]));
const data=ref<Cache>({revision:0,items:[],dirty:false});
const list=computed(()=>data.value.items.filter(i=>i.kind===props.kind));
let epoch=0;
const syncing=ref(false);
function valid(x:Favorite){return x&&typeof x.id==='string'&&typeof x.name==='string'&&typeof x.kind==='string'&&typeof x.params==='string'
  && (!x.camera||Array.isArray(x.camera)&&x.camera.length===9&&x.camera.every(Number.isFinite));}
function write(){
  try{localStorage.setItem(key.value,JSON.stringify(data.value));}catch{note.value='本机空间不足，收藏未保存。';}
}
function restore(){
  data.value={revision:0,items:[],dirty:false};
  try{
    const c=JSON.parse(localStorage.getItem(key.value)??'null') as Cache|null;
    if(c&&Array.isArray(c.items)&&c.items.every(valid)&&Number.isSafeInteger(c.revision))data.value=c;
  }catch{note.value='无法读取本机收藏';}
}
async function sync(){
  if(!currentUserId.value||syncing.value)return;
  const generation=epoch;
  syncing.value=true;
  try{
    if(!getAuthToken()||!navigator.onLine||!mdb.value){note.value='仅保存在本机，登录并联网后同步。';return;}
    const remote=await readClearanceFavorites(mdb.value);
    if(generation!==epoch)return;
    const items=JSON.parse(remote.payload||'[]') as Favorite[];
    if(!Array.isArray(items)||!items.every(valid))throw new Error('远端收藏无效');
    if(data.value.dirty){
      if(remote.revision!==data.value.revision){
        const local=data.value.items.filter(x=>!items.some(y=>JSON.stringify(y)===JSON.stringify(x)))
          .map(x=>({...x,id:crypto.randomUUID(),name:x.name+'（本机副本）'}));
        data.value={items:[...items,...local],dirty:true,revision:remote.revision};
        note.value='其他设备有更新，已保留两份。请核对后再次同步。';write();return;
      }
      const result=await saveClearanceFavorites(mdb.value,remote.revision,JSON.stringify(data.value.items));
      if(generation!==epoch)return;
      data.value.revision=result.revision;data.value.dirty=false;
    }else data.value={revision:remote.revision,items,dirty:false};
    note.value='个人收藏已同步。';write();
  }catch{if(generation===epoch)note.value='同步未完成，保留本机记录，请稍后重试。';}
  finally{if(generation===epoch)syncing.value=false;}
}
async function init(){
  const generation=++epoch;
  syncing.value=false;note.value='';name.value='';
  const identity=JSON.stringify(['clearance-identity',getOutputProjectFromUrl(),currentUserId.value]);
  project.value=getOutputProjectFromUrl()??'';
  try{mdb.value=localStorage.getItem(identity)??'';}catch{mdb.value='';}
  restore();
  try{
    const h=await genModelV1Health({timeoutMs:5000});
    if(generation!==epoch)return;
    if(h.mdb&&h.project&&h.namespace){
      mdb.value=JSON.stringify([h.project,h.mdb,h.namespace]);
      localStorage.setItem(identity,mdb.value);restore();
    }
    await sync();
  }catch{if(generation===epoch)note.value='离线收藏，仅本人可见。';}
}
function add(){
  if(!currentUserId.value||!name.value.trim()||syncing.value||!mdb.value)return;
  const view=viewerRef.value?.__dtxViewer;
  const camera=view?[...view.camera.position.toArray(),...view.controls.target.toArray(),...view.camera.up.toArray()]:undefined;
  data.value.items.unshift({id:crypto.randomUUID(),name:name.value.trim(),kind:props.kind,params:props.params,camera});
  data.value.dirty=true;write();name.value='';void sync();
}
function remove(id:string){data.value.items=data.value.items.filter(i=>i.id!==id);data.value.dirty=true;write();void sync();}
function apply(item:Favorite){
  emit('apply',item.params);
  const view=viewerRef.value?.__dtxViewer;
  if(item.camera&&view){
    view.camera.position.fromArray(item.camera);view.controls.target.fromArray(item.camera,3);view.camera.up.fromArray(item.camera,6);
    view.controls.update();viewerRef.value?.requestRender?.();
  }
  note.value='已恢复参数与视角，请按当前模型重新检查。';
}
const off=subscribeGenModelV1GenerationChange(init),unsub=onCurrentProjectPathChange(init);
watch(currentUserId,init);
onMounted(()=>{void init();window.addEventListener('online',init);});
onBeforeUnmount(()=>{epoch++;off();unsub();window.removeEventListener('online',init);});
</script>

<template>
  <details class="favorites">
    <summary>我的收藏（{{ list.length }}）</summary>
    <template v-if="currentUserId">
      <input v-model="name" maxlength="80" placeholder="检查组合名称" />
      <button :disabled="syncing||!name.trim()||!mdb" @click="add">收藏参数和视角</button>
      <button :disabled="syncing" @click="sync">同步</button>
      <p role="status">{{ note }}</p>
      <div v-for="f in list" :key="f.id"><button @click="apply(f)">{{ f.name }}</button><button :disabled="syncing" @click="remove(f.id)">移除</button></div>
    </template>
    <p v-else>请登录后使用个人收藏。</p>
  </details>
</template>

<style scoped>
.favorites{margin:10px 0;border-top:1px solid #d0dce5;padding:8px 0;font-size:13px}button,input{padding:4px 7px;border:1px solid #c5d6de;border-radius:4px;margin:2px;max-width:100%;overflow-wrap:anywhere}
</style>
