<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue';

import { Plane, Raycaster, Vector2, Vector3 } from 'three';

import { checkAccess, walkwayCandidates } from './accessQuery';
import { checkRotation } from './continuous';
import { accessRecord, modes, sweep, type Mode, type Outcome, type Plan, type Sweep, type XYZ } from './envelopes';
import { faceEnvelope, showEnvelope } from './overlay';
import PathProfile from './PathProfile.vue';
import { pathSpace, type Bottleneck, type PathLimit } from './pathSpace';
import { key, readBase } from './presets';

import { measurementSceneRevision } from '@/clearance/stores/measurementSceneState';
import ClearanceRuleActions from '@/components/rule-check/ClearanceRuleActions.vue';
import { getGlobalSelectedRefno } from '@/composables/useSelectionStore';
import { useViewerContext } from '@/composables/useViewerContext';
import { subscribeGenModelV1GenerationChange } from '@/model-source/genModelV1/serviceLifecycle';

const { dimensionSystem, viewerRef, modelUnitCompareActive } = useViewerContext();
const props = defineProps<{ kind: 'valve' | 'equipment' | 'path' }>();
const choices: Record<'valve' | 'equipment' | 'path', Mode[]> = { valve:['wheel','handle','stem'], equipment:['extract','lift','cabinet','box','cylinder'], path:['path'] };
const plan = reactive<Plan>({ mode:choices[props.kind][0]!, origin:[0,0,0], axis: props.kind === 'valve' ? [0,0,1] : [1,0,0],
  width:props.kind === 'path' ? 600 : 200, height:props.kind === 'path' ? 2200 : 300, length:300, travel:600, angle:90, start:0, extra:0, reach:250, path:[] });
const source=ref(getGlobalSelectedRefno() ?? ''), exclude=ref(''), pathText=ref('');
const equipmentParts=ref<string[]>([]);
const movingParts=computed({
  get:()=>exclude.value.split(/[,，\s]+/).filter(Boolean),
  set:(ids:string[])=>{exclude.value=ids.join(', ');},
});
const pathKind=ref('普通通行');
const pathUses=['普通通行','检修通行','疏散通道'];
const templates: {name:string;mode:Mode;note:string}[]=[
  {name:'泵或电机抽出',mode:'extract',note:'选联轴器拆卸后的抽出端面。固定机座、地脚与管线必须保留。'},
  {name:'换热器抽芯',mode:'extract',note:'以管板外侧为基准。行程计入管束抽出长度和检修余量。'},
  {name:'滤芯上拆',mode:'lift',note:'从滤芯底面起算，核对盖板、上方管线和吊点。'},
  {name:'执行机构拆卸',mode:'lift',note:'先核对阀杆方向，固定阀体与相邻手轮应保留。'},
  {name:'仪表柜开门',mode:'cabinet',note:'选择铰链下端，核对门宽、门厚、开启方向和摆角。'},
  {name:'正面操作区',mode:'box',note:'核对目录 P80 及朝向，按项目规则填写人员操作空间。'},
  {name:'圆柱抽出区',mode:'cylinder',note:'从底面中心起算，长度填检查区域总长。'},
];
const templateId=ref(-1);
function applyTemplate(){
  const template=templates[templateId.value];
  if(!template)return;
  clear();equipmentParts.value=[];exclude.value='';
  plan.mode=template.mode;
  plan.axis=template.mode==='lift'||template.mode==='cabinet'?[0,0,1]:[1,0,0];
  originHint.value='请核实基准和尺寸。数值未从设备规格推断。';
}
const operationHint=computed(()=>({
  extract:'泵、电机或换热器沿轴抽出。以设备端面中心为基准，长度不含行程。',
  lift:'滤芯、执行机构向上拆卸。以底面中心为基准，长度不含行程。',
  stem:'以阀杆初始端面中心为基准，沿阀杆方向伸出。',
  wheel:'以手轮中心为基准，轴向长度取轮缘厚度。直径和厚度须核对。',
  handle:'以转轴中点为基准。长度取转轴至手柄末端的距离。',
  cabinet:'以门铰链下端为基准，长度取门扇展开宽度，轴方向沿铰链。',
  path:'选取已建通道 BOX，或按下方地面标高绘制临时路径。',
  box:'以检修区起始面中心为基准，沿轴方向延伸。',
  cylinder:'以底面中心为基准，沿轴方向延伸。',
})[plan.mode]);
const coordinateFields=computed<('origin'|'axis')[]>(()=>plan.mode==='path'?['origin']:['origin','axis']);
const pending=ref(false), message=ref(''), originHint=ref('尺寸为试算输入，请按图纸核对。');
const result=shallowRef<Outcome>(), preview=shallowRef<Sweep>(), widths=shallowRef<Bottleneck[]>([]);
const selected=ref<number>(), focusIndex=ref(0);
const round=computed(()=>['stem','wheel','cylinder'].includes(plan.mode));
const swinging=computed(()=>['handle','cabinet'].includes(plan.mode));
const path=computed(()=>plan.mode==='path');
const moving=computed(()=>['lift','extract','stem'].includes(plan.mode));
const rules = computed(()=>props.kind==='valve'?['layout-003','layout-007','layout-008','hyd-003-1']:path.value?['layout-020','layout-027','layout-028']:['inst-020']);
const pathTargets=shallowRef<string[]>([]);
let request:AbortController|undefined, removePreview:(()=>void)|undefined, restore:(()=>void)|undefined;
let activeId: string | undefined;
function clear(system=dimensionSystem.value) {
  request?.abort();
  request=undefined;
  pending.value=false;
  removePreview?.();removePreview=undefined;
  if (activeId && system) {
    if (system.viewport.getSelection()===activeId) system.viewport.setSelection(null);
    system.replaceExternalSource('access-envelope',[]);
  }
  activeId=undefined;
  restore?.();restore=undefined;
  hasRestore.value=false;
  preview.value=undefined;
  selected.value=undefined;
  result.value=undefined;
  widths.value=[];pathTargets.value=[];
  message.value='';
  focusIndex.value=0;
}
const hasRestore=ref(false);
const drawing=ref(false);
let stopDrawing: (()=>void)|undefined;
function finishDrawing(){
  stopDrawing?.();
  stopDrawing=undefined;
  drawing.value=false;
}
function drawPath(){
  if(drawing.value){finishDrawing();return;}
  const viewer=viewerRef.value;
  if(!viewer||!Number.isFinite(plan.origin[2])){message.value='请先填写有效地面标高';return;}
  clear();
  const { canvas, camera }=viewer.__dtxViewer;
  const cursor=canvas.style.cursor;
  canvas.style.cursor='crosshair';
  drawing.value=true;
  function addPoint(e:PointerEvent){
    if(e.button!==0||!viewer)return;
    e.preventDefault();e.stopImmediatePropagation();
    const box=canvas.getBoundingClientRect();
    const ray=new Raycaster();
    ray.setFromCamera(new Vector2((e.clientX-box.left)*2/box.width-1,1-(e.clientY-box.top)*2/box.height),camera);
    const transform=viewer.__dtxLayer.getGlobalModelMatrix();
    const plane=new Plane(new Vector3(0,0,1),-plan.origin[2]).applyMatrix4(transform);
    const hit=ray.ray.intersectPlane(plane,new Vector3());
    if(!hit){message.value='当前视线与地面无交点，请旋转视角';return;}
    const mm=hit.applyMatrix4(transform.clone().invert());
    pathText.value+=(pathText.value.trim()?'\n':'')+[mm.x,mm.y,plan.origin[2]].map(n=>Number(n.toFixed(3))).join(', ');
    try{
      const pts=pathPoints();
      if(pts.length>=2){preview.value=sweep({...plan,path:pts});draw(null);}
    }catch(err){message.value=error(err);}
  }
  const cancel=(e:KeyboardEvent)=>{if(e.key==='Escape')finishDrawing();};
  canvas.addEventListener('pointerdown',addPoint,true);
  window.addEventListener('keydown',cancel);
  stopDrawing=()=>{
    canvas.style.cursor=cursor;
    canvas.removeEventListener('pointerdown',addPoint,true);
    window.removeEventListener('keydown',cancel);
  };
}
const unsubscribe=subscribeGenModelV1GenerationChange(()=>{finishDrawing();clear();originHint.value='模型已更新，请重新读取基准。';});
onBeforeUnmount(()=>{unsubscribe();finishDrawing();clear();});
watch([dimensionSystem, viewerRef, modelUnitCompareActive, measurementSceneRevision],(_, [old])=>{finishDrawing();clear(old);},{flush:'sync'});
watch([source,exclude,pathText,plan,pathKind],()=>clear(),{deep:true,flush:'sync'});
watch(source,()=>{equipmentParts.value=[];exclude.value='';originHint.value='构件已变化，请重新读取，或按手动基准试算。';});
watch(()=>plan.mode,mode=>{
  equipmentParts.value=[];exclude.value='';
  if (mode==='lift'||mode==='cabinet') plan.axis=[0,0,1];
  originHint.value='请重新核对起点、方向和尺寸。';
});

const error=(e:unknown)=>e instanceof Error?e.message:'读取失败，请重试。';
function begin(){
  finishDrawing();clear();pending.value=true;
  request=new AbortController();
  return request;
}
function end(token:AbortController){
  if(token===request){request=undefined;pending.value=false;}
}
async function load() {
  const token=begin();
  try{
    const data=await readBase(key(source.value),plan.mode,token.signal);
    if(token.signal.aborted)return;
    end(token);
    plan.origin=data.origin;plan.axis=data.axis;
    if(data.width)plan.width=data.width;
    if(data.height)plan.height=data.height;
    if(data.travel)plan.travel=data.travel;
    if(data.path.length)pathText.value=data.path.map(p=>p.join(', ')).join('\n');
    equipmentParts.value=data.parts;
    exclude.value=data.exclude.join(', ');
    originHint.value=data.hint+' 库 '+data.version.dbnum+'@'+data.version.sesno;
  }catch(e){if(!token.signal.aborted)message.value=error(e);}
  finally{end(token);}
}
function pathPoints():XYZ[]{
  return pathText.value.trim().split(/\n|[；;]/).filter(s=>s.trim()).map(row=>{
    const point=row.trim().split(/[，,\s]+/).map(Number);
    if(point.length!==3||!point.every(Number.isFinite))throw new Error('路径每行填写一组 XYZ，单位 mm');
    return point as XYZ;
  });
}
function draw(index: number | null, conflict=false) {
  removePreview?.();
  if(viewerRef.value && preview.value) removePreview=showEnvelope(viewerRef.value,preview.value.poses,index,conflict,
    [source.value, result.value?.hits[selected.value ?? -1]?.refno ?? '']);
}
async function run() {
  const token=begin();
  try{
    const id=source.value.trim()?key(source.value):'';
    const omitted=[...new Set(exclude.value.split(/[,，\s]+/).filter(Boolean).map(key))];
    if(omitted.length>128)throw new Error('一次最多排除 128 个随动件');
    const batch=sweep({...plan,path:path.value?pathPoints():[]});
    preview.value=batch;
    draw(null);
    const motion=batch.sampled?await checkRotation({...plan,origin:[...plan.origin],axis:[...plan.axis]},id,omitted,token.signal):undefined;
    const answer=motion?.result??await checkAccess(batch.poses,plan.reach,id,omitted,token.signal);
    if(token.signal.aborted)return;
    if(motion){
      preview.value=motion.batch;
      message.value=motion.first?'最早已检出干涉姿态 '+motion.first:
        motion.unresolved?'仍有 '+motion.unresolved+' 个运动区间待复核。':'已按姿态间最大位移逐区间排查接触。';
    }
    if(token.signal.aborted)return;
    if(path.value){
      const scan=await walkwayCandidates(batch.poses,new Set([...omitted,id]),token.signal);
      if(token.signal.aborted)return;
      const tubeBoxes=(answer.tube_bounds??[]).map(({refno,min,max})=>({refno,aabb:{min,max}}));
      const candidates=[...tubeBoxes,...scan.items];
      widths.value=pathSpace(batch.poses,candidates);
      pathTargets.value=[...new Set([...answer.hits.map(h=>h.refno),...candidates.map(i=>key(i.refno))])];
      if(scan.truncated)answer.complete=false;
      if(scan.truncated)message.value='通道候选未取全，截面仅供参考。';
    }
    result.value=answer;
    if(answer.hits.length)locate(0,false);
  }catch(e){if(!token.signal.aborted){clear();message.value=error(e);}}
  finally{end(token);}
}
function locate(i:number,focus=true) {
  const batch=preview.value, answer=result.value, system=dimensionSystem.value;
  const hit=answer?.hits[i];
  if(!batch||!hit||!answer||!system)return;
  selected.value=i;
  focusIndex.value=hit.pose;
  draw(hit.pose,hit.intersects);
  const record=accessRecord(answer,hit,batch.poses,batch.labels[hit.pose]!);
  system.replaceExternalSource('access-envelope',[{ ...record, modelRefs: [source.value, hit.refno].filter(Boolean) }]);
  activeId=record.id;
  if(focus){
    system.viewport.setSelection(record.id);
    system.focusExternalDimension(record.id);
  }
}
function section(index:number,limit:PathLimit){
  const viewer=viewerRef.value, p=preview.value?.poses[index];
  if(!viewer||!p)return;
  if(restore)restore();
  focusIndex.value=index;
  draw(index);
  restore=faceEnvelope(viewer,{...p,center_mm:limit.at,size_mm:[1,p.size_mm[1],p.size_mm[2]]});
  hasRestore.value=true;
}
function face(){
  const viewer=viewerRef.value, p=preview.value?.poses[focusIndex.value];
  if(!viewer||!p)return;
  if(restore){restore();restore=undefined;}else restore=faceEnvelope(viewer,p);
  hasRestore.value=!!restore;
}
function save(){
  const data=result.value;
  if(!data)return;
  const rows=[['试算类型','来源构件','限制构件','距离 mm','状态','姿态','计算方式','覆盖','目标会话','操作余量 mm','检查参数（设计 mm）'],
    ...data.hits.map(h=>[path.value?pathKind.value:modes[plan.mode],source.value,h.refno,String(h.distance_mm),h.intersects?'可能侵入':'试算',preview.value!.labels[h.pose]!,data.method,data.complete?'已查索引候选':'不完整',String(h.model_sesno ?? ''),String(plan.extra),JSON.stringify(preview.value!.poses[h.pose])])];
  rows.push(['检查摘要',source.value,'','',data.hits.length?'已列命中':'未命中，不能直接判定通过','',data.method,
    data.complete?'已查索引候选':'不完整','',String(plan.extra),JSON.stringify({plan,path:path.value?pathPoints():[],exclude:exclude.value,
      skipped:data.skipped,truncated:data.truncated,reasons:data.reasons,motionBoundMm:preview.value?.motionBoundMm,message:message.value})]);
  for(const w of widths.value){
    for(const [label,gap,limit] of [['截面净宽',w.width,w],['中心线净高',w.height,w.heightLimit]] as const){
      rows.push([label,source.value,limit?.obstacle??'',String(gap),'截面估算',preview.value!.labels[w.index]!,'包围盒投影','仅供复核','','',
        JSON.stringify({offsetMm:limit?.offset,pointMm:limit?.at,connected:w.connected})]);
    }
  }
  const content=rows.map(row=>row.map(v=>'"'+v.replace(/"/g,'""')+'"').join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob(['\uFEFF'+content],{type:'text/csv;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download='空间试算.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
</script>

<template>
  <section class="access" data-testid="access-panel">
    <h3>{{ kind==='valve'?'阀门操作':kind==='path'?'通道净空':'设备检修' }} <small>试验 · 设计坐标 mm</small></h3>
    <p v-if="modelUnitCompareActive">请先退出历史版本对比。</p>
    <template v-else>
      <template v-if="kind==='equipment'">
        <label>检修场景<select v-model.number="templateId" @change="applyTemplate">
          <option :value="-1">自定义</option>
          <option v-for="(item,i) in templates" :key="item.name" :value="i">{{ item.name }}</option>
        </select></label>
        <p v-if="templates[templateId]">{{ templates[templateId]?.note }}</p>
      </template>
      <label v-if="!path">检查类型<select v-model="plan.mode" data-testid="access-mode" @change="templateId=-1">
        <option v-for="m in choices[kind]" :key="m" :value="m">{{ modes[m] }}</option>
      </select></label>
      <label v-else>用途<select v-model="pathKind"><option v-for="usage in pathUses" :key="usage">{{ usage }}</option></select></label>
      <label>来源编号<input v-model="source" data-testid="access-id" placeholder="可留空，手动试算" /></label>
      <div class="actions">
        <button @click="source=getGlobalSelectedRefno() ?? ''">读取选中</button>
        <button :disabled="!source||pending" data-testid="access-base" @click="load">{{ path?'读取通道 BOX':'读取模型基准' }}</button>
      </div>
      <p>{{ operationHint }}</p>
      <p>{{ originHint }}</p>
      <template v-if="path">
        <span>地面路径 XYZ · 每行一个点</span>
        <textarea v-model="pathText" rows="4" placeholder="0, 0, 0&#10;3000, 0, 0" data-testid="access-path" />
        <div class="actions">
          <button data-testid="access-draw" @click="drawPath">{{ drawing?'结束绘制':'在三维中绘制' }}</button>
          <button @click="pathText=pathText.trim().split('\n').slice(0,-1).join('\n')">撤回末点</button>
          <button @click="pathText='';finishDrawing()">清空路径</button>
        </div>
        <p v-if="drawing">在三维视图点选路径。地面标高取基准点 Z，按 Esc 结束。</p>
        <button @click="pathText+=(pathText.trim()?'\n':'')+plan.origin.join(', ')">追加下方基准点</button>
        <p>宽高按通行用途调整。可输入坡道或踏步行走线。斜段按外包盒初筛，竖向净高请复核网格截面。</p>
      </template>
      <div v-for="field in coordinateFields" :key="field" class="coords">
        <span>{{ field==='origin'?(plan.mode==='wheel'?'手轮中心':'基准点'):'轴方向' }}</span>
        <input v-for="(_,i) in plan[field]" :key="i" v-model.number="plan[field][i]" type="number" step="any"
          :aria-label="field+'-'+'XYZ'[i]" />
      </div>
      <p v-if="swinging">填转轴位置与方向。零度沿轴线的横向，正角度按右手定则。</p>
      <div class="sizes">
        <label v-if="!path">{{ round?'轴向长度':'长度' }}<input v-model.number="plan.length" type="number" min="0" step="any" /></label>
        <label>{{ round?'直径':swinging?'厚度':'宽度' }}<input v-model.number="plan.width" type="number" min="0" step="any" /></label>
        <label v-if="!round">高度<input v-model.number="plan.height" type="number" min="0" step="any" /></label>
        <label v-if="moving">抽出或升降行程<input v-model.number="plan.travel" type="number" min="0" step="any" /></label>
        <label v-if="swinging">起始角 °<input v-model.number="plan.start" type="number" step="any" /></label>
        <label v-if="swinging">摆角 °<input v-model.number="plan.angle" type="number" step="any" /></label>
        <label v-if="!path">操作余量<input v-model.number="plan.extra" type="number" min="0" step="any" /></label>
        <label>周边搜索余量<input v-model.number="plan.reach" type="number" min="0" max="10000" step="any" /></label>
      </div>
      <details>
        <summary>排除来源与随动件</summary>
        <p>已排除来源编号。其他编号用逗号分隔，固定障碍物请勿排除。</p>
        <div v-if="equipmentParts.length" class="max-h-32 overflow-auto">
          <label v-for="part in equipmentParts" :key="part">
            <input v-model="movingParts" type="checkbox" :value="part" />随动 {{ part }}
          </label>
        </div>
        <textarea v-model="exclude" rows="2" aria-label="随动件编号" />
      </details>
      <div class="actions">
        <button class="primary" :disabled="pending" data-testid="access-run" @click="run">预览并检查</button>
        <button v-if="preview||pending" data-testid="access-clear" @click="finishDrawing();clear()">{{ pending?'取消':'收起' }}</button>
        <button v-if="preview" @click="face">{{ hasRestore?'返回原视角':'正视截面' }}</button>
      </div>
      <p v-if="pending" role="status">正在核对空间范围…</p>
      <p v-if="message" role="alert" class="warn">{{ message }}</p>
      <template v-if="result && preview">
        <div class="evidence" data-testid="access-result">
          <strong>{{ result.method==='aabb-screen'?'旧服务 · 包围盒初筛':'实体网格试算' }}</strong>
          <p>检查 {{ result.checked }} 项，命中 {{ result.hits.length }} 项。{{ result.skipped }} 项不可核实。</p>
          <p v-if="!result.complete" class="warn">覆盖不完整{{ result.truncated?'，候选已截断':'' }}。请复核。</p>
          <p v-for="reason in result.reasons" :key="reason">{{ reason }}</p>
          <p v-if="preview.sampled">运动采样最大偏差 {{ preview.motionBoundMm?.toFixed(2) }} mm，低于此余量的间隙需连续复核。</p>
          <label v-if="preview.sampled">姿态 {{ preview.labels[focusIndex] }}
            <input v-model.number="focusIndex" type="range" min="0" :max="preview.poses.length-1" @input="draw(Number(($event.target as HTMLInputElement).value))" />
          </label>
          <p>手动参数仅供试算。未命中不能判定符合规范。</p>
        </div>
        <div v-for="w in widths" :key="w.index" class="section-result">
          <strong>{{ preview.labels[w.index] }} · 截面估算</strong>
          <p>最窄连续宽 {{ w.width.toFixed(1) }} mm，中心线净高 {{ w.height.toFixed(1) }} mm</p>
          <p v-if="!w.connected" class="warn">本段未找到贯通全高的连续间隙。</p>
          <p v-if="w.obstacle">最窄处距段首 {{ w.offset.toFixed(1) }} mm · {{ w.obstacle }}</p>
          <button @click="section(w.index,w)">查看净宽截面</button>
          <PathProfile :pose="preview.poses[w.index]!" :limit="w" :targets="pathTargets" @locate="section(w.index,$event)" />
          <template v-if="w.heightLimit">
            <p>最低处距段首 {{ w.heightLimit.offset.toFixed(1) }} mm · {{ w.heightLimit.obstacle }}</p>
            <button @click="section(w.index,w.heightLimit)">查看净高截面</button>
          </template>
        </div>
        <button v-for="(hit,i) in result.hits" :key="hit.refno" class="hit" :aria-pressed="selected===i"
          :class="hit.intersects ? 'risk' : ''" data-testid="access-hit" @click="locate(i)">
          {{ hit.refno }} · {{ hit.noun }} · {{ hit.intersects?'可能侵入':hit.distance_mm.toFixed(2)+' mm' }}
          <span>{{ preview.labels[hit.pose] }}</span>
          <span v-if="!hit.intersects && hit.distance_mm <= (preview.motionBoundMm??0)" class="warn">姿态间可能干涉</span>
        </button>
        <ClearanceRuleActions v-if="source && selected!==undefined && result.hits[selected]"
          :source="source" :target="result.hits[selected]?.refno" :basis="'trial'" :label="modes[plan.mode]"
          :measured-mm="path ? undefined : result.hits[selected]?.distance_mm"
          :point-mm="result.hits[selected]?.target_point_mm ?? undefined" :rule-ids="rules" />
        <button @click="save">导出试算 CSV</button>
      </template>
    </template>
  </section>
</template>

<style scoped>
.access {height:100%;overflow:auto;padding:12px;font-size:12px;color:#253f54;background:#f7fafc;display:flex;flex-direction:column;gap:10px}
.access>* { flex-shrink:0 }
h3 {font-size:15px;font-weight:650;color:#123e5e;display:flex;align-items:center;justify-content:space-between}
small {font-size:11px;font-weight:400;color:#526678}
p {line-height:1.6;overflow-wrap:anywhere}
label,.coords {display:grid;grid-template-columns:88px minmax(0,1fr);gap:6px;align-items:center}
.coords {grid-template-columns:56px repeat(3,minmax(0,1fr))}
input,select,textarea,button {border:1px solid #bdcdd9;border-radius:5px;padding:5px;min-width:0;max-width:100%;font:inherit;background:white}
input,select,textarea {width:100%;font-variant-numeric:tabular-nums}
textarea {resize:vertical}
button,summary {cursor:pointer;color:#125582}
button:hover,button[aria-pressed=true] {background:#e3f3ff;border-color:#125582}
button:disabled {opacity:.6;cursor:default}
.actions {display:flex;flex-wrap:wrap;gap:5px}
.primary {color:white;background:#125582;border-color:#125582}
.primary:hover {background:#16476a}
.sizes {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
.sizes label {display:flex;align-items:flex-start;flex-direction:column;gap:2px}
.evidence,.section-result {padding:8px;border:1px solid #cddce6;background:white;border-radius:6px}
.hit {display:flex;justify-content:space-between;gap:4px;text-align:left;overflow-wrap:anywhere}
.hit span {color:#667c90}
.risk {color:#a62424}
.warn {color:#905309}
</style>
