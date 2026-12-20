<script setup lang="ts">
import {computed,onBeforeUnmount,onMounted,ref,watch} from 'vue';

import { reconcile, validCache, validList, type Cache, type Favorite } from './favoriteCache';

import {genModelV1Health} from '@/api/genModelV1Api';
import {authVerifyToken,getAuthToken,readClearanceFavorites,saveClearanceFavorites} from '@/api/reviewApi';
import {useUserStore} from '@/composables/useUserStore';
import {useViewerContext} from '@/composables/useViewerContext';
import {getOutputProjectFromUrl,onCurrentProjectPathChange} from '@/lib/currentProject';
import {subscribeGenModelV1GenerationChange} from '@/model-source/genModelV1/serviceLifecycle';

const props=defineProps<{kind:string;params:string}>();
const emit=defineEmits<{apply:[params:string]}>();
const {viewerRef}=useViewerContext();
const {currentUserId}=useUserStore();
const project=ref(getOutputProjectFromUrl()??''),mdb=ref(''),name=ref(''),note=ref('');
const account=ref('');
const key=computed(()=>JSON.stringify(['clearance-v3',account.value,project.value,mdb.value,currentUserId.value]));
const data=ref<Cache>({revision:0,items:[],dirty:false});
const list=computed(()=>data.value.items.filter(i=>i.kind===props.kind));
let epoch=0;
const syncing=ref(false);
let boundToken:string|null=null;
async function sessionKey(token:string){
  // 缓存只与上次在线验证的同一会话关联，不保存令牌副本。
  if (!globalThis.crypto?.subtle) return;
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
function write(){
  try{localStorage.setItem(key.value,JSON.stringify(data.value));}catch{note.value='本机空间不足，收藏未保存。';}
}
function restore(){
  data.value={revision:0,items:[],dirty:false};
  try{
    const c=JSON.parse(localStorage.getItem(key.value)??'null') as Cache|null;
    if(validCache(c))data.value=c;
  }catch{note.value='无法读取本机收藏';}
}
function identityKey(session:string){
  return JSON.stringify(['clearance-identity-v3',project.value,currentUserId.value,session]);
}
function editable(){
  return !!currentUserId.value && !!mdb.value && !!account.value && !syncing.value && boundToken!==null && getAuthToken()===boundToken;
}
async function sync(verifiedToken?:string){
  if(boundToken!==getAuthToken()){await init();return;}
  if(!editable())return;
  const generation=epoch;
  syncing.value=true;
  try{
    const token=getAuthToken();
    if(!token||!navigator.onLine){note.value='仅保存在本机，登录并联网后同步。';return;}
    if(token!==verifiedToken){
      const verified=await authVerifyToken(token);
      if(generation!==epoch || getAuthToken()!==token)return;
      const claims=verified.data?.claims;
      if(!verified.data?.valid || !claims || claims.userId!==currentUserId.value || claims.projectId!==account.value){
        data.value={revision:0,items:[],dirty:false};
        mdb.value=account.value='';
        note.value='请核对登录账号和校审项目，已暂停同步。';return;
      }
    }
    const remote=await readClearanceFavorites(mdb.value);
    if(generation!==epoch || getAuthToken()!==token)return;
    const items=JSON.parse(remote.payload) as Favorite[];
    const merged=reconcile(data.value,items,remote.revision);
    if(data.value.dirty && remote.revision!==data.value.revision){
      data.value=merged;
      note.value='其他设备有更新，已合并并保留冲突副本。请核对后再次同步。';write();return;
    }
    if(merged.dirty){
      const result=await saveClearanceFavorites(mdb.value,remote.revision,JSON.stringify(merged.items));
      if(generation!==epoch || getAuthToken()!==token)return;
      if(result.revision!==remote.revision+1 || result.payload!==JSON.stringify(merged.items))throw new Error('服务返回的修订与本机不一致');
      data.value={items:merged.items,dirty:false,revision:result.revision};
    }else data.value=merged;
    note.value='个人收藏已同步。';write();
  }catch(e){
    if(generation===epoch)note.value=e instanceof Error && e.message.startsWith('合并后')?e.message:'同步未完成，保留本机记录，请稍后重试。';
  }finally{if(generation===epoch)syncing.value=false;}
}
async function init(){
  const generation=++epoch;
  syncing.value=false;note.value='';name.value='';
  project.value=getOutputProjectFromUrl()??'';
  mdb.value=account.value='';boundToken=null;
  data.value={revision:0,items:[],dirty:false};
  if(!currentUserId.value)return;
  try{
    const token=getAuthToken();
    if(!token){note.value='登录后可使用个人收藏。';return;}
    if(!navigator.onLine)throw new Error('offline');
    const [h,verified]=await Promise.all([genModelV1Health({timeoutMs:5000}),authVerifyToken(token)]);
    if(generation!==epoch || getAuthToken()!==token)return;
    const claims=verified.data?.claims;
    if(!verified.data?.valid || !claims || claims.userId!==currentUserId.value || !claims.projectId
      || !h.mdb || !h.project || !h.namespace || project.value && h.project!==project.value){
      note.value='无法确认当前账号和工程范围，已暂停同步。';return;
    }
    const session=await sessionKey(token);
    if(generation!==epoch || getAuthToken()!==token)return;
    boundToken=token;
    account.value=claims.projectId;
    mdb.value=JSON.stringify([h.project,h.mdb,h.namespace]);
    restore();
    try{if(session)localStorage.setItem(identityKey(session),JSON.stringify([account.value,mdb.value]));}catch{note.value='无法保存本机身份。';}
    await sync(token);
  }catch{
    if(generation!==epoch)return;
    try{
      const token=getAuthToken();
      const session=token && await sessionKey(token);
      if(generation!==epoch || getAuthToken()!==token)return;
      const identity=session && JSON.parse(localStorage.getItem(identityKey(session))??'null');
      if(!navigator.onLine && token && Array.isArray(identity) && identity.length===2
        && identity.every(x=>typeof x==='string'&&x)){
        boundToken=token;account.value=identity[0];mdb.value=identity[1];restore();
      }
    }catch{note.value='无法读取本机记录。';return;}
    note.value=mdb.value?'离线模式，联网后同步。':'暂时无法确认身份或工程，请联网重试。';
  }
}
function modify(items:Favorite[]){
  if(!editable())return;
  if(!validList(items)||new TextEncoder().encode(JSON.stringify(items)).length>524288){
    note.value='收藏最多 500 条，总大小不得超过 512 KiB。';return;
  }
  data.value={revision:data.value.revision,items,dirty:true,baseline:data.value.baseline??data.value.items};
  write();name.value='';void sync();
}
function add(){
  if(!currentUserId.value||!name.value.trim()||syncing.value||!mdb.value)return;
  const view=viewerRef.value?.__dtxViewer;
  const camera=view?[...view.camera.position.toArray(),...view.controls.target.toArray(),...view.camera.up.toArray()]:undefined;
  modify([{id:crypto.randomUUID(),name:name.value.trim(),kind:props.kind,params:props.params,camera},...data.value.items]);
}
function remove(id:string){modify(data.value.items.filter(i=>i.id!==id));}
function apply(item:Favorite){
  if(boundToken!==getAuthToken()){void init();return;}
  emit('apply',item.params);
  const view=viewerRef.value?.__dtxViewer;
  if(item.camera&&view){
    view.camera.position.fromArray(item.camera);view.controls.target.fromArray(item.camera,3);view.camera.up.fromArray(item.camera,6);
    view.controls.update();viewerRef.value?.requestRender?.();
  }
  note.value='已恢复参数与视角，请按当前模型重新检查。';
}
const off=subscribeGenModelV1GenerationChange(init),unsub=onCurrentProjectPathChange(init);
watch(currentUserId,init,{flush:'sync'});
function storageChanged(event:StorageEvent){
  if(!event.key || event.key==='review_auth_token')void init();
}
onMounted(()=>{void init();window.addEventListener('online',init);window.addEventListener('storage',storageChanged);});
onBeforeUnmount(()=>{epoch++;off();unsub();window.removeEventListener('online',init);window.removeEventListener('storage',storageChanged);});
</script>

<template>
  <details class="favorites">
    <summary>我的收藏（{{ list.length }}）</summary>
    <template v-if="currentUserId">
      <input v-model="name" maxlength="80" placeholder="检查组合名称" />
      <button :disabled="syncing||!name.trim()||!mdb" @click="add">收藏参数和视角</button>
      <button :disabled="syncing" @click="mdb?sync():init()">同步</button>
      <p role="status">{{ note }}</p>
      <div v-for="f in list" :key="f.id"><button @click="apply(f)">{{ f.name }}</button><button :disabled="syncing" @click="remove(f.id)">移除</button></div>
    </template>
    <p v-else>请登录后使用个人收藏。</p>
  </details>
</template>

<style scoped>
.favorites{margin:10px 0;border-top:1px solid #d0dce5;padding:8px 0;font-size:13px}button,input{padding:4px 7px;border:1px solid #c5d6de;border-radius:4px;margin:2px;max-width:100%;overflow-wrap:anywhere}
</style>
