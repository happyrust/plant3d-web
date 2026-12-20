<script setup lang="ts">
import { computed,onBeforeUnmount,ref,shallowRef,watch } from 'vue';

import {Box3,Vector3} from 'three';

import {type Pose,type XYZ} from '../access/envelopes';
import {showEnvelope} from '../access/overlay';

import {dragPreview} from './drag';
import Favorites from './Favorites.vue';
import {previewMeshes} from './previewMeshes';
import { motionMatrix, pathPose, rotationInput } from './rigidMotion';
import {routeOverlay} from './routeOverlay';
import {refs} from './scan';
import { pathInputs, validatePreview, type Comparison } from './translationPath';

import {genModelV1Fetch,isGenModelV1ApiError} from '@/api/genModelV1Api';
import {getGlobalSelectedRefno} from '@/composables/useSelectionStore';
import {useViewerContext} from '@/composables/useViewerContext';
import {getOutputProjectFromUrl} from '@/lib/currentProject';
import {subscribeGenModelV1GenerationChange} from '@/model-source/genModelV1/serviceLifecycle';

const {viewerRef,modelUnitCompareActive}=useViewerContext();
const source=ref(''),target=ref(''),delta=ref<XYZ>([0,0,0]),layer=ref([0,0]),reach=ref(1000);
const message=ref(''),result=shallowRef<Comparison>(),working=ref(false);
const viaText=ref(''),travel=ref(0);
const visualNote=ref('');
const rotating=ref(false),pivotText=ref(''),axisText=ref('0, 0, 1'),angleText=ref('');
function setCenter(){
  const viewer=viewerRef.value;
  if(!viewer)return;
  try{
    const ids=refs(source.value);
    if(!ids.length)throw new Error();
    const bounds=viewer.scene.getAABB([...ids,...viewer.scene.getSubtreeRefnos(ids)]);
    if(!bounds || bounds.length!==6 || !Array.from(bounds).every(Number.isFinite)
      || [0,1,2].some(i=>bounds[i]!>bounds[i+3]!))throw new Error();
    const point=new Vector3().fromArray(bounds).lerp(new Vector3().fromArray(bounds,3),0.5)
      .applyMatrix4(viewer.__dtxLayer.getGlobalModelMatrix().clone().invert());
    pivotText.value=point.toArray().map(x=>x.toFixed(3)).join(', ');
  }catch{message.value='请先显示要旋转的构件，或直接输入设计坐标。';}
}
let calculatedAt='';
let temporary: Awaited<ReturnType<typeof previewMeshes>> | undefined;
async function showMoving(ids:string[], token:AbortController){
  const viewer=viewerRef.value;
  if(!viewer || token.signal.aborted)return;
  try{
    const preview=await previewMeshes(viewer,ids,token.signal,refs(target.value));
    if(token.signal.aborted || cancel!==token || viewerRef.value!==viewer){preview.dispose();return;}
    temporary=preview;
    remove?.();remove=undefined;
    removeRoute?.();removeRoute=undefined;
    temporary.move(at.value,path.value?.rotation,pose.value.degrees);
    if(path.value)removeRoute=routeOverlay(viewer,path.value,preview.center,[...ids,...refs(target.value)]);
    visualNote.value=(path.value?.rotation?'青色为旋转移位副本，共 ':'青色为平移副本，共 ')+preview.count+' 个网格。原模型保持原位。';
  }catch{
    if(!token.signal.aborted)visualNote.value=remove?'实体副本未加载，仅显示包围盒预览。':'未加载三维预览，可查看下方测量证据。';
  }
}
function exportResult(){
  if(!result.value)return;
  const report={
    project:getOutputProjectFromUrl(),generated:calculatedAt,
    scope:'仅已选实体，临时移位，未写回模型。采样最小值不能替代全程下界。',
    source_refnos:refs(source.value),target_refnos:refs(target.value),
    insulation_mm:layer.value,result:result.value,
  };
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));
  link.download='净空移位试算-'+calculatedAt.slice(0,10)+'.json';
  link.click();setTimeout(()=>URL.revokeObjectURL(link.href),3000);
}
let removeRoute:(()=>void)|undefined;
const path=computed(()=>result.value?.path);
const pose=computed(()=>path.value?pathPose(path.value.waypoints_mm,travel.value,path.value.rotation,path.value.radius_bound_mm):{offset:delta.value,degrees:0});
const at=computed(()=>pose.value.offset);
const possiblePose=computed(()=>{
  const row=path.value;
  return row?.rotation && row.first_possible_mm!==null
    ? pathPose(row.waypoints_mm,row.first_possible_mm,row.rotation,row.radius_bound_mm) : undefined;
});
const traceLabel=computed(()=>path.value?.status==='contact'?'已检出接触或余量不足':path.value?.status==='separated'?'已选对象在本次路径中保持间隙':'仍有区间待核实');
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
  temporary?.dispose();temporary=undefined;visualNote.value='';cancel?.abort();cancel=undefined;removeRoute?.();removeRoute=undefined;remove?.();remove=undefined;result.value=undefined;message.value='';working.value=false;
}
function reset(){detach();rotating.value=false;pivotText.value=angleText.value='';axisText.value='0, 0, 1';viaText.value='';travel.value=0;layer.value=[0,0];undo.value=[[0,0,0]];cursor.value=0;delta.value=[0,0,0];clear();}
const off=subscribeGenModelV1GenerationChange(()=>{source.value='';target.value='';reset();});
onBeforeUnmount(()=>{off();detach();clear();});
watch([source,target,modelUnitCompareActive,viewerRef],reset,{flush:'sync'});
const valid=computed(()=>delta.value.every(v=>Number.isFinite(v)&&Math.abs(v)<=1e6)&&layer.value.every(v=>Number.isFinite(v)&&v>=0&&v<=1000));
function draw(){clear();if(!rotating.value)render(delta.value);}
function confirmNumber(event: FocusEvent){
  // 面板按钮自己决定执行或取消，移焦时避免额外启动一次终点查询。
  if(event.relatedTarget instanceof HTMLButtonElement && event.relatedTarget.closest('section.preview'))return;
  void calculate();
}
function render(offset:XYZ){
  if(temporary){temporary.move(offset,path.value?.rotation,pose.value.degrees);return;}
  remove?.();remove=undefined;
  const viewer=viewerRef.value;
  if(!viewer||modelUnitCompareActive.value||!valid.value){
    visualNote.value='未显示三维预览。';return;
  }
  visualNote.value='';
  handle.value?.move(delta.value);
  const inverse=viewer.__dtxLayer.getGlobalModelMatrix().clone().invert();
  const bounds=(id:string)=>{
    const v=viewer.scene.getAABB([id,...viewer.scene.getSubtreeRefnos([id])]);
    if(!v||v.length!==6||!Array.from(v).every(Number.isFinite)||[0,1,2].some(i=>v[i]!>v[i+3]!))throw new Error('请先加载所选构件。');
    return new Box3(new Vector3().fromArray(v),new Vector3().fromArray(v,3)).applyMatrix4(inverse);
  };
  const poses:Pose[]=[];const group=new Box3();
  let gap=Infinity;
  try{
    const targets=refs(target.value).map(bounds);
    for(const id of refs(source.value)){
      const box=bounds(id);group.union(box);box.applyMatrix4(motionMatrix(offset,path.value?.rotation,pose.value.degrees));
      poses.push({center_mm:box.getCenter(new Vector3()).toArray(),axis:[1,0,0],up:[0,0,1],size_mm:box.getSize(new Vector3()).toArray(),shape:'box'});
      for(const other of targets){
        const p=box.clampPoint(other.getCenter(new Vector3()),new Vector3());
        gap=Math.min(gap,other.distanceToPoint(p));
      }
    }
    if(poses.length)remove=showEnvelope(viewer,poses,null,false,[...refs(source.value),...refs(target.value)]);
    if(path.value&&!removeRoute&&!group.isEmpty())removeRoute=routeOverlay(viewer,path.value,group.getCenter(new Vector3()),[...refs(source.value),...refs(target.value)]);
    if(!path.value&&Number.isFinite(gap))message.value='包围盒估算余量 '+(gap-layer.value[0]!-layer.value[1]!).toFixed(2)+' mm';
  }catch(e){visualNote.value='无法显示三维预览。'+String(e);}
}
watch([viaText,rotating,pivotText,axisText,angleText],()=>{if(rotating.value)detach();clear();},{flush:'sync'});
watch(travel,()=>{if(path.value)render(at.value);});
watch([delta,layer],draw,{deep:true,flush:'sync'});
async function calculate(record=true,trace=false){
  if(!valid.value||modelUnitCompareActive.value||rotating.value&&!trace)return;
  clear();if(trace)detach();const token=new AbortController();cancel=token;
  working.value=true;result.value=undefined;
  try{
    const a=refs(source.value),b=refs(target.value);
    if(!a.length||!b.length||a.some(id=>b.includes(id)))throw new Error('请选择不重叠的来源与目标。');
    const via=trace?pathInputs(viaText.value,delta.value,rotating.value):undefined;
    const rotation=rotating.value && via?rotationInput(pivotText.value,axisText.value,angleText.value,[...via,delta.value]):undefined;
    if(record && delta.value.some((x,i)=>x!==undo.value[cursor.value]![i])){
      undo.value.splice(cursor.value+1,Infinity,[...delta.value]);cursor.value++;
    }
    const data=await genModelV1Fetch<Comparison>('/api/v1/spatial/clearance-preview',{method:'POST',signal:token.signal,timeoutMs:90000,
      body:{source_refnos:a,target_refnos:b,delta_mm:delta.value,insulation_mm:layer.value,...(via?{path_via_mm:via}:{}),...(rotation?{rotation}:{})}});
    if(token.signal.aborted)return;
    result.value=validatePreview(data,delta.value,layer.value,via,rotation);
    calculatedAt=new Date().toISOString();
    void showMoving(a,token);
    if(data.path){
      travel.value=(data.path.first_hit??data.path.minimum).travel_mm;
      render(at.value);
      message.value='检验范围限已选对象，红点表示限制姿态的移动组中心。';
    }else{
      render(delta.value);
      message.value='仅对指定对象作终点复核，不含移动途中和未选对象。';
    }
  }catch(e){if(!token.signal.aborted)message.value=isGenModelV1ApiError(e)&&e.status===404&&!e.hasEnvelope
    ?'当前服务缺少移位实体复核接口，预览仅为包围盒估算。':String(e);}
  finally{if(cancel===token)working.value=false;}
}
function move(i:number){cursor.value=i;delta.value=[...undo.value[i]!];if(!rotating.value)void calculate(false);}
function applyFavorite(raw:string){
  try{
    const v=JSON.parse(raw);
    if(typeof v.source!=='string'||typeof v.target!=='string'||!Array.isArray(v.delta)||v.delta.length!==3||!v.delta.every(Number.isFinite)||!Array.isArray(v.layer)||v.layer.length!==2||!v.layer.every(Number.isFinite))throw new Error();
    reset();source.value=v.source;target.value=v.target;viaText.value=typeof v.viaText==='string'?v.viaText:'';delta.value=v.delta;layer.value=v.layer;
    if(v.rotating===true){
      rotating.value=true;
      pivotText.value=typeof v.pivotText==='string'?v.pivotText:'';
      axisText.value=typeof v.axisText==='string'?v.axisText:'';
      angleText.value=typeof v.angleText==='string'?v.angleText:'';
    }
  }catch{message.value='收藏参数已失效';}
}
</script>

<template>
  <section class="preview">
    <strong>临时移位试算 · 设计坐标 mm</strong>
    <p v-if="modelUnitCompareActive">请先退出历史版本对比。</p>
    <p>拖动三轴手柄或滑块预览移动范围，松开后核实指定实体间距。原模型保持原位。</p>
    <label>来源编号（可多选）<button @click="source=getGlobalSelectedRefno()??''">读取选中</button><textarea v-model="source" rows="2" /></label>
    <label>目标编号（可多选）<button @click="target=getGlobalSelectedRefno()??''">读取选中</button><textarea v-model="target" rows="2" /></label>
    <button :disabled="!source||!valid||modelUnitCompareActive||rotating" data-testid="preview-drag" @click="drag">{{ handle?'收起三轴手柄':'三维拖动' }}</button>
    <label>拖动范围 ± <input v-model.number="reach" type="number" min="1" max="1000000" /></label>
    <label v-for="(_,i) in delta" :key="i">{{ 'XYZ'[i] }}
      <input v-model.number="delta[i]" type="range" :min="-reach" :max="reach" step="1" @change="calculate()" />
      <input v-model.number="delta[i]" type="number" step="any" @blur="confirmNumber" @keydown.enter.prevent="calculate()" />
    </label>
    <p>未建保温时可扣减两侧厚度，已建保温实体请保留 0。</p>
    <label v-for="(_,i) in layer" :key="i">{{ i?'目标':'来源' }}外加保温 <input v-model.number="layer[i]" type="number" min="0" max="1000" @blur="confirmNumber" @keydown.enter.prevent="calculate()" /></label>
    <details class="route">
      <summary>拆装路径 · 可选转折点</summary>
      <p>原位为 0，终点取上方 XYZ。每行输入一个相对原位的 XYZ 位移，最多 16 个。留空检查直线移动。</p>
      <textarea v-model="viaText" rows="3" aria-label="中间位移" placeholder="0, 0, 100&#10;225, 0, 100" />
    </details>
    <label class="rotate-toggle"><input v-model="rotating" type="checkbox" data-testid="use-rotation" /> 同步旋转</label>
    <section v-if="rotating" class="route">
      <p>每段按相同比例改变角度和位移。绕设计轴旋转后叠加 XYZ 位移。角度按右手定则，正负方向和整圈都保留。</p>
      <label>旋转中心 XYZ（mm）<input v-model="pivotText" aria-label="旋转中心" placeholder="X, Y, Z" /></label>
      <button :disabled="!source" @click="setCenter">取显示组中心</button>
      <label>旋转轴方向<input v-model="axisText" aria-label="旋转轴方向" /></label>
      <label>累计角度（°）<input v-model="angleText" aria-label="累计角度" placeholder="例如 90, 180" /></label>
      <small>每个中间位移和终点各填一个角度，原位的 0° 不用填。只旋转时，终点 XYZ 保留为零。</small>
    </section>
    <button :disabled="!valid||modelUnitCompareActive||rotating" @click="calculate()">实体复核</button>
    <button :disabled="!valid||modelUnitCompareActive" data-testid="preview-route" @click="calculate(true,true)">检查全程</button>
    <button :disabled="!cursor" @click="move(cursor-1)">撤销</button><button :disabled="cursor+1>=undo.length" @click="move(cursor+1)">重做</button>
    <button @click="reset">重置</button>
    <button v-if="working" @click="clear">取消检查</button>
    <p v-if="!valid">请核对位移与保温厚度。</p>
    <p role="status">{{ working?'复核中…':message }}</p>
    <p v-if="visualNote" class="visual-note">{{ visualNote }}</p>
    <section v-if="path" class="route" data-testid="route-result">
      <strong>{{ traceLabel }}</strong>
      <p v-if="path.rotation">平移 {{ path.translation_mm?.toFixed(2) }} mm · 旋转半径上界 {{ path.radius_bound_mm?.toFixed(2) }} mm</p>
      <p>{{ path.rotation?'材料点行程上界':'总行程' }} {{ path.length_mm.toFixed(2) }} mm · {{ path.samples }} 个姿态</p>
      <p>最小余量下界 {{ (Math.floor(path.lower_mm*100)/100).toFixed(2) }} mm · 已测最小值 {{ path.minimum.remaining_mm.toFixed(2) }} mm</p>
      <p>{{ path.minimum.source }} ↔ {{ path.minimum.target }} · 第 {{ path.minimum.segment+1 }} 段</p>
      <p v-if="path.first_hit">最早检出 {{ path.first_hit.travel_mm.toFixed(2) }} mm <span v-if="path.rotation">· {{ path.first_hit.angle_deg?.toFixed(3) }}°</span> · {{ path.first_hit.source }} ↔ {{ path.first_hit.target }} · {{ path.first_hit.intersects?'网格接触':'外加层余量不足' }}</p>
      <p v-if="path.first_possible_mm!==null">从 {{ (Math.floor(path.first_possible_mm*100)/100).toFixed(2) }} mm<span v-if="possiblePose">（{{ possiblePose.degrees.toFixed(3) }}°）</span> 起不能排除接触。</p>
      <p v-if="path.unresolved||path.budget_exhausted">待核实 {{ path.unresolved }} 个区间。{{ path.budget_exhausted?'已达计算上限，请拆分路径。':'' }}</p>
      <p v-if="path.rotation">下方里程按平移长度与旋转弧长上界累计，仅用于定位姿态。当前角度 {{ pose.degrees.toFixed(3) }}°。</p>
      <label>沿途预览 {{ travel.toFixed(2) }} mm
        <input v-model.number="travel" aria-label="沿途预览" type="range" min="0" :max="path.length_mm" step="any" />
      </label>
      <small>XYZ {{ at.map(x=>x.toFixed(2)).join(' / ') }} mm</small>
      <div>
        <button @click="travel=path.minimum.travel_mm">定位最小值</button>
        <button v-if="path.first_possible_mm!==null" @click="travel=path.first_possible_mm">定位可能接触</button>
        <button v-if="path.first_hit" @click="travel=path.first_hit.travel_mm">定位接触</button>
        <button @click="travel=path.length_mm">查看终点</button>
      </div>
    </section>
    <div v-if="result">
      <p v-for="(r,i) in [result.before,result.after]" :key="i">{{ i?'调整后':'调整前' }} · {{ r.source }} ↔ {{ r.target }}<br />实体 {{ r.distance_mm.toFixed(2) }} mm · 余量 {{ r.remaining_mm.toFixed(2) }} mm {{ r.intersects?'实体相交':'' }}</p>
      <strong>变化 {{ (result.after.remaining_mm-result.before.remaining_mm).toFixed(2) }} mm</strong>
    </div>
    <button v-if="result" data-testid="path-export" @click="exportResult">导出试算证据 JSON</button>
    <Favorites kind="preview" :params="JSON.stringify({source,target,delta,layer,viaText,rotating,pivotText,axisText,angleText})" @apply="applyFavorite" />
  </section>
</template>

<style scoped>
.preview{padding:14px;height:100%;overflow:auto;font-size:13px;color:#17384e;line-height:1.7}label{display:block;margin:9px 0}button,input,textarea{border:1px solid #c5d4de;border-radius:4px;padding:4px;margin:2px}textarea{width:100%}input[type=number]{width:92px}input[type=range]{width:44%;accent-color:#125582}strong{color:#125582}
.route{border:1px solid #b9d2df;background:#f2f7fb;padding:9px;margin:10px 0;border-radius:6px}
.route input{width:100%;box-sizing:border-box}.rotate-toggle{font-weight:600}summary{cursor:pointer}button:disabled{opacity:.5}
</style>
