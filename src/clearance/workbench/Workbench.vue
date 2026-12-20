<script setup lang="ts">
import { computed,onBeforeUnmount,ref,shallowRef,watch } from 'vue';

import { Color } from 'three';

import Favorites from './Favorites.vue';
import { colors,compare,download,type Report,type Result } from './report';
import {readReport,refs,scan} from './scan';

import { genModelV1Fetch } from '@/api/genModelV1Api';
import {getAuthToken} from '@/api/reviewApi';
import {cancelRuleCheckRun,getRuleCheckRun,listRuleCheckRuns,startRuleCheckRun,type CheckRunRecord} from '@/api/ruleCheckRuns';
import { extractRefnoFromDtxObjectId } from '@/composables/useRuleCheckOverlay';
import { useScreenshot } from '@/composables/useScreenshot';
import { getGlobalSelectedRefno } from '@/composables/useSelectionStore';
import { showModelByRefnosWithAck,useViewerContext } from '@/composables/useViewerContext';
import {onCurrentProjectPathChange,getOutputProjectFromUrl} from '@/lib/currentProject';
import {subscribeGenModelV1GenerationChange} from '@/model-source/genModelV1/serviceLifecycle';
import {emitCommand} from '@/ribbon/commandBus';
import {toRefnoKey} from '@/utils/refnoKey';

const reference=ref(50),warningPct=ref(10);
const mode=ref<'rooms'|'pipes'|'site'|'all'>('rooms');
const input=ref(''),keyword=ref(''),radius=ref(1000),insulated=ref(true),top=ref(50),busy=ref(false),message=ref('');
const runs=shallowRef<CheckRunRecord[]>([]),report=shallowRef<Report>(),base=shallowRef<Report>(),active=shallowRef<Result>();
const { viewerRef,modelUnitCompareActive }=useViewerContext();
let request:AbortController|undefined,restore:(()=>void)|undefined;
const previewRisk=(row:Result)=>{
  if(row.run||!Number.isFinite(row.actual)||!Number.isFinite(reference.value)||reference.value<=0||!Number.isFinite(warningPct.value)||warningPct.value<0)return;
  const gap=row.actual!;
  return gap<reference.value?'低于参考值':gap<=reference.value*(1+warningPct.value/100)?'接近参考值':'高于参考值';
};
function heatColor(row:Result){
  const risk=previewRisk(row);
  if(!risk || row.status==='待复核')return colors[row.status];
  return risk==='低于参考值'?colors['违规']:risk==='接近参考值'?colors['接近阈值']:colors['通过'];
}
const rows=computed(()=>report.value?.rows.filter(r=>[r.rule,r.source,r.target,r.detail,r.status,...(r.rooms??[])].join(' ').includes(keyword.value))??[]);
const visible=computed(()=>top.value?rows.value.slice(0,top.value):rows.value);
const changes=computed(()=>base.value&&report.value?compare(base.value,report.value):[]);
const linked=ref<Record<string,string>>({});
const formal=computed(()=>!!report.value?.version.startsWith('规则包 '));
function reset(){
  request?.abort();request=undefined;busy.value=false;message.value='';restore?.();restore=undefined;active.value=undefined;
}
function clear(){reset();report.value=undefined;base.value=undefined;runs.value=[];linked.value={};}
const off=subscribeGenModelV1GenerationChange(clear),project=onCurrentProjectPathChange(clear);
watch([viewerRef,modelUnitCompareActive],clear);
watch([input,mode,radius,insulated],()=>{reset();report.value=undefined;});
watch([keyword,top,reference,warningPct],()=>{restore?.();restore=undefined;active.value=undefined;});
onBeforeUnmount(()=>{clear();off();project();});
async function execute(fn:(signal:AbortSignal)=>Promise<void>){
  if(busy.value||modelUnitCompareActive.value)return;
  const token=new AbortController();request=token;busy.value=true;message.value='';
  try{await fn(token.signal);}catch(e){if(!token.signal.aborted)message.value=e instanceof Error?e.message:'检查失败，请重试';}
  finally{if(token===request){busy.value=false;request=undefined;}}
}
function replace(data:Report){linked.value={};restore?.();restore=undefined;active.value=undefined;report.value=data;}
function start(){
  void execute(async signal=>{
    const targets=mode.value==='all'?[]:refs(input.value);
    if(mode.value!=='all'&&!targets.length)throw new Error('请指定检查范围。');
    if(mode.value==='site'||mode.value==='all'){
      const started=await startRuleCheckRun({engines:['spatial'],rules:['layout-001','layout-005','hyd-001-2','hyd-001-4','hyd-001-5'],
        scope:targets.length?targets:undefined,precise:true,respect_scope:true,allow_degraded:false},{signal});
      signal.throwIfAborted();
      runs.value=[started,...runs.value];message.value='已启动 '+started.run_id+'，刷新批次查看进度。';
      return;
    }
    const data=await scan(targets,mode.value==='rooms',radius.value,insulated.value,signal,s=>message.value=s);
    signal.throwIfAborted();
    replace({...data,generated:new Date().toISOString(),project:getOutputProjectFromUrl()??'当前项目',
      version:insulated.value?'按段保温':'裸管',scope:[mode.value,...targets,radius.value].join(' ')});
    message.value='周边直管排查完成，正式结论请使用规范校验。';
  });
}
function stopRun(id:string){
  void execute(async signal=>{
    const r=await cancelRuleCheckRun(id,{signal});
    signal.throwIfAborted();
    runs.value=runs.value.map(x=>x.run_id===r.run_id?r:x);
    message.value='已提交取消请求，请刷新查看最终状态。';
  });
}
function history(){
  void execute(async signal=>{const page=await listRuleCheckRuns(0,{signal});signal.throwIfAborted();runs.value=page.items;
    message.value=page.items.length?'最近 '+page.items.length+' 个批次':'没有历史批次';});
}
function selectRun(id:string,baseline=false){
  void execute(async signal=>{
    const run=await getRuleCheckRun(id,{signal});
    const result=await readReport(run,signal);signal.throwIfAborted();
    if(baseline)base.value=result;else replace(result);
  });
}
function heat(){
  if(restore){restore();restore=undefined;message.value='已恢复颜色';return;}
  const viewer=viewerRef.value;if(!viewer)return;
  const layer=viewer.__dtxLayer;
  const previous=new Map<string,Color|null>();
  const priority=new Map<string,string>();
  for(const row of visible.value)for(const id of [row.source,row.target].filter(Boolean).map(toRefnoKey)){
    for(const k of [id,...viewer.scene.getSubtreeRefnos([id])]){
      const key=toRefnoKey(k);
      const tone=heatColor(row);
      const order=[colors.违规,colors.接近阈值,colors.待复核,colors.试算,colors.通过];
      if(!priority.has(key)||order.indexOf(tone)<order.indexOf(priority.get(key)!))priority.set(key,tone);
    }
  }
  restore=()=>{
    for(const [id,color] of previous)if(color)layer.setObjectColor(id,color);else layer.resetObjectColor(id);
    viewer.requestRender?.();
  };
  for(const id of layer.getAllObjectIds()){
    const refno=extractRefnoFromDtxObjectId(id);
    if(!refno)continue;
    const color=priority.get(toRefnoKey(refno));if(!color)continue;
    previous.set(id,layer.getObject(id)?.hasColorOverride?layer.getObjectColor(id)?.clone()??null:null);
    layer.setObjectColor(id,new Color(color));
  }
  if(!previous.size)restore=undefined;
  viewer.requestRender?.();
  message.value=previous.size?'已着色 '+previous.size+' 个已加载对象。':'当前视图尚未加载这些构件，请先点选一条记录定位。';
}
function locate(row:Result){
  active.value=row;
  void execute(async signal=>{
    const res=await showModelByRefnosWithAck({refnos:[row.source,row.target].filter(Boolean).map(toRefnoKey),flyTo:true,highlight:true,shouldApply:()=>!signal.aborted});
    signal.throwIfAborted();if(res.fail.length||res.error)message.value='部分对象无法定位。';
  });
}
function capture(row:Result){
  void execute(async signal=>{
    const img=await useScreenshot().captureToBlob('image/jpeg',0.82);
    if(!img)throw new Error('当前视点无法截图');
    const image=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=reject;reader.readAsDataURL(img);});
    signal.throwIfAborted();row.image=image;message.value='已将当前视点加入本次报告。';
  });
}
function issue(row:Result){
  void execute(async signal=>{
    const token=getAuthToken();if(!token||!row.run||row.seq==null)throw new Error('请登录校审账号。');
    const data=await genModelV1Fetch<{task_id:string}>('/api/v1/rule-check/findings/'+encodeURIComponent(row.run)+'/'+row.seq+'/create-review-issue',
      {signal,method:'POST',headers:{Authorization:'Bearer '+token},body:{create_waiver:false}});
    signal.throwIfAborted();linked.value[row.key]=data.task_id;message.value='已关联校审任务 '+data.task_id;
  });
}
function save(format:'pdf'|'csv'|'html'){
  if(!report.value)return;
  const diff=new Map(changes.value.map(c=>[c.row.key,c]));
  const out=rows.value.map(r=>{const d=diff.get(r.key);
    const risk=previewRisk(r);
    if(risk)return {...r,limit:reference.value,margin:r.actual!-reference.value,detail:r.detail+' · 试算 '+risk+' · 预警 '+warningPct.value+'%'};
    return d?{...r,detail:r.detail+' · '+d.state+' · 原值 '+(d.old?.actual??'—')+' · 变化 '+(d.diff??'—')}:r;});
  for(const d of changes.value){
    if(!d.old || d.old!==d.row || ![d.row.rule,d.row.source,d.row.target,d.row.detail,d.row.status,...(d.row.rooms??[])].join(' ').includes(keyword.value))continue;
    out.push({...d.row,status:'待复核',actual:undefined,margin:undefined,detail:d.state+' · 基线值 '+(d.old.actual??'—')+' · 仅见于基线'});
  }
  try{download({...report.value,rows:out,scope:report.value.scope+' · 筛选 '+(keyword.value||'全部')+' · 总数 '+report.value.rows.length},format);}
  catch(e){message.value=String(e);}
}
function applyFavorite(raw:string){
  try{
    const v=JSON.parse(raw);
    if(!['all','site','pipes','rooms'].includes(v.mode)||typeof v.input!=='string'||!Number.isFinite(v.radius)||typeof v.insulated!=='boolean')throw new Error();
    reset();report.value=undefined;mode.value=v.mode;input.value=v.input;radius.value=v.radius;insulated.value=v.insulated;
  }catch{message.value='收藏范围无效';}
}
</script>

<template>
  <section class="bench" data-testid="clearance-workbench">
    <header>净空检查工作台</header>
    <p v-if="modelUnitCompareActive">请退出模型版本对比。</p>
    <template v-else>
      <div class="bar">
        <select v-model="mode" aria-label="检查范围"><option value="rooms">房间 · 管道排查</option><option value="pipes">支管 · 周边排查</option><option value="site">厂区或分区 · 正式批次</option><option value="all">全项目 · 正式批次</option></select>
        <button v-if="mode!=='all'" @click="input=getGlobalSelectedRefno()??''">读取选中</button>
      </div>
      <textarea v-if="mode!=='all'" v-model="input" placeholder="构件或房间编号，多个用逗号隔开" rows="2" />
      <div v-if="mode==='rooms'||mode==='pipes'" class="bar">
        <label>半径 mm <input v-model.number="radius" type="number" min="1" max="100000" /></label>
        <label><input v-model="insulated" type="checkbox" />按段保温</label>
      </div>
      <div class="bar">
        <button class="primary" :disabled="busy" @click="start">开始检查</button>
        <button :disabled="busy" @click="history">刷新历史批次</button>
        <button @click="emitCommand('panel.ruleCheck')">规范校验</button>
        <button v-if="busy" @click="reset">取消当前读取</button>
      </div>
      <Favorites kind="workbench" :params="JSON.stringify({mode,input,radius,insulated})" @apply="applyFavorite" />
      <p role="status">{{ message }}</p>
      <details v-if="runs.length">
        <summary>批次和基线 · {{ runs.length }}</summary>
        <div v-for="r in runs" :key="r.run_id" class="row">
          {{ r.created_at }} · {{ r.status }} · {{ r.run_id }}
          <button v-if="r.status==='queued'||r.status==='running'" :disabled="busy" @click="stopRun(r.run_id)">取消批次</button>
          <div v-if="r.status==='completed'||r.status==='degraded'" class="bar">
            <button :disabled="busy" @click="selectRun(r.run_id)">读取结果</button>
            <button :disabled="busy" @click="selectRun(r.run_id,true)">设为基线</button>
          </div>
        </div>
      </details>
      <template v-if="report">
        <strong>{{ report.version }} · {{ report.generated }}</strong>
        <details v-if="report.coverage.length"><summary>复核提示 {{ report.coverage.length }} 条</summary><p v-for="s in report.coverage" :key="s">{{ s }}</p></details>
        <div class="bar">
          <input v-model.trim="keyword" placeholder="筛选规则、构件或状态" />
          <select v-model.number="top" aria-label="风险排名条数"><option v-for="n in [10,50,100,0]" :key="n" :value="n">{{ n?'前 '+n+' 项':'全部' }}</option></select>
          <button @click="heat">切换热力图</button>
        </div>
        <div v-if="!formal" class="bar">
          <label>参考净距 mm <input v-model.number="reference" type="number" min="0.01" step="any" /></label>
          <label>预警 % <input v-model.number="warningPct" type="number" min="0" /></label>
          <small>仅供排查。红、橙、绿表示低于、接近、高于参考值，灰色表示待复核。</small>
        </div>
        <div v-else class="bar"><span v-for="(color,name) in colors" :key="name" :style="{color}">● {{ name }}</span></div>
        <p>展示 {{ visible.length }} / {{ rows.length }} 项，导出包含筛选后的全部明细。</p>
        <div class="bar"><button @click="save('csv')">CSV</button><button @click="save('html')">离线网页</button><button @click="save('pdf')">打印 / PDF</button></div>
        <details v-if="base">
          <summary>整改对比 · {{ base.generated }}</summary>
          <p v-for="c in changes" :key="c.row.key">{{ c.row.source }} ↔ {{ c.row.target }} · {{ c.state }} · {{ c.old?.actual??'—' }} → {{ c.old===c.row?'—':(c.row.actual??'—') }} mm</p>
          <button @click="base=undefined">清除基线</button>
        </details>
        <div v-for="r in visible" :key="r.key" class="row">
          <button class="reading" :style="{borderLeftColor:heatColor(r)}" :disabled="busy" @click="locate(r)">
            {{ r.status }} · {{ r.rule }} · {{ r.actual?.toFixed(2)??'—' }} mm<br />{{ r.source }} ↔ {{ r.target }}
          </button>
          <template v-if="active===r">
            <p>{{ r.method }} · {{ r.detail }}</p>
            <button :disabled="busy" @click="capture(r)">添加视点截图</button>
            <button v-if="r.status==='违规' && r.run && r.seq!=null" :disabled="busy||!!linked[r.key]" @click="issue(r)">{{ linked[r.key]||'创建校审问题' }}</button>
          </template>
        </div>
      </template>
    </template>
  </section>
</template>

<style scoped>
.bench{font:13px/1.6 system-ui;color:#18384c;background:#f6f9fb;padding:12px;overflow:auto;height:100%;overflow-wrap:anywhere}
header{font-size:16px;font-weight:650;color:#125582;margin-bottom:12px}
.bar{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:8px 0}
input,textarea,select,button{max-width:100%;border:1px solid #b8cdd9;border-radius:5px;background:white;padding:5px 8px}
textarea,.reading{width:100%;text-align:left}.reading{border-left:4px solid}input[type=number]{width:85px}
button:hover{border-color:#125582}.primary{background:#125582;color:white}button:disabled{opacity:.55}
.row,details{padding:7px 0;border-bottom:1px solid #dbe5eb}summary{cursor:pointer}p{margin:5px 0}
</style>
