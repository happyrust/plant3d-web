import { measurePairs, refKey } from '../insulation/insulatedPairs';

import { rank, type Report, type Result } from './report';

import {genModelV1SpatialRoomTree} from '@/api/genModelV1Api';
import {getRuleCheckFindings,hasCompleteRuleEvidence,type CheckRunRecord} from '@/api/ruleCheckRuns';

export const refs=(input:string)=>[...new Set(input.trim().split(/[,，\s]+/).filter(Boolean).map(refKey))];
export async function scan(inputs:string[],rooms:boolean,radius:number,insulated:boolean,signal:AbortSignal,progress:(s:string)=>void){
  const sources=new Map<string,Set<string>>();
  const notes=new Set<string>();
  const rows=new Map<string,Result>();
  if(!inputs.length||!(radius>0&&radius<=100000))throw new Error('请选择范围并输入有效半径。');
  for(const ref of inputs){
    if(!rooms){sources.set(ref,new Set());continue;}
    progress('读取房间 '+ref);
    const tree=await genModelV1SpatialRoomTree(ref,{},undefined,{signal});
    signal.throwIfAborted();
    if(tree.rooms.length!==1 || refKey(tree.rooms[0]!.refno)!==ref)throw new Error('房间范围与请求不一致。');
    if(tree.truncated_candidates || tree.total_tube_count===undefined || tree.tubes_truncated===true || tree.spatial_state!=='ready' || tree.room_status.unresolved || tree.room_status.library_alignment_current===false) notes.add(ref+' 房间或管段覆盖不完整');
    for(const room of tree.rooms){
      for(const spec of room.specs)for(const group of spec.unit_types)for(const unit of group.units){
        if(unit.noun!=='BRAN')continue;
        const key=refKey(unit.refno);
        if(!sources.has(key)) sources.set(key,new Set());
        sources.get(key)!.add(room.room_num);
      }
    }
  }
  if(!sources.size)notes.add('范围内没有可核实的支管');
  let i=0;
  for(const [source,names] of sources){
    signal.throwIfAborted();
    progress('周边复核 '+(++i)+' / '+sources.size);
    const mode=insulated?'auto':'bare';
    try{
      const batch=await measurePairs({branches:[source],radius},[{mode},{mode}],signal);
      for(const note of batch.notes)notes.add(source+' · '+note);
      for(const r of batch.rows){
        const key=[r.source,r.target].sort().join('|');
        const old=rows.get(key);
        const group=[...new Set([...(old?.rooms??[]),...names])];
        if(old && (old.actual??Infinity)<=r.gapMm){old.rooms=group;continue;}
        rows.set(key,{key,source:r.source,target:r.target,actual:r.gapMm,rooms:group,
          method:r.basis,detail:r.evidence,status:batch.notes.some(n=>!n.startsWith('已排除相连的'))||r.basis==='管端下界'?'待复核':'试算',rule:'周边排查'});
      }
    }catch(e){
      signal.throwIfAborted();
      notes.add(source+' '+(e instanceof Error?e.message:'读取失败'));
    }
  }
  return {rows:rank([...rows.values()]),coverage:[...notes]};
}

export async function readReport(run:CheckRunRecord,signal:AbortSignal):Promise<Report>{
  if(!['completed','degraded'].includes(run.status))throw new Error('批次尚未完成。');
  const coverage=hasCompleteRuleEvidence(run)?[]:['证据不完整，不能判断已消除'];
  if(!run.rule_pack_checksum || !run.watermarks?.length)coverage.push('缺少规则版本或模型水位');
  for(const row of run.summary.rule_results??[]){
    for(const reason of row.reason_codes??[])coverage.push(row.rule_id+' · '+reason);
  }
  const rows:Result[]=[];
  const seen=new Set<number>();
  const counts=new Map<string,number>();
  let expected:number|undefined;
  for(;;){
    const page=await getRuleCheckFindings(run.run_id,rows.length,{signal,identity:{project:run.project,mdb:run.mdb,namespace:run.namespace}});
    signal.throwIfAborted();
    if(page.run_id!==run.run_id||page.offset!==rows.length||!Number.isSafeInteger(page.total)||page.total<rows.length+page.items.length)throw new Error('批次分页不一致。');
    if(expected!==undefined && page.total!==expected)throw new Error('批次明细在读取期间发生变化。');
    expected=page.total;
    for(const item of page.items){
      if(seen.has(item.seq)||item.run_id!==run.run_id)throw new Error('存在重复或错版记录。');
      seen.add(item.seq);
      if(!item.fingerprint || !item.rule_id || !item.source_refno)throw new Error('批次记录缺少规则、构件或问题指纹。');
      const n=counts.get(item.fingerprint)??0;
      counts.set(item.fingerprint,n+1);
      rows.push({key:item.fingerprint+'#'+n,source:item.source_refno,target:item.target_refno??'',rule:item.rule_id,actual:item.measured_mm,
        limit:item.threshold_mm,margin:item.margin_mm,method:item.accuracy??item.engine,status:item.kind==='pending_review'?'待复核':'违规',
        run:item.run_id,seq:item.seq,rooms:item.room_num?[item.room_num]:[],detail:[item.detail,item.reason,item.effective_requirement,
          item.witness?JSON.stringify(item.witness):''].filter(Boolean).join(' · ')});
    }
    if(rows.length===page.total)break;
    if(!page.items.length)throw new Error('批次明细缺页，请重试。');
  }
  if(run.summary.total_findings!==rows.length)coverage.push('批次统计与明细条数不同');
  return {project:JSON.stringify([run.project,run.mdb,run.namespace]),scope:JSON.stringify([run.scope,run.engines,run.rules,run.attr_refnos,run.bran_refno,run.precise,run.respect_scope]),
    version:'规则包 '+run.rule_pack_revision+' '+(run.rule_pack_checksum??''),generated:run.created_at,coverage,rows:rank(rows)};
}
