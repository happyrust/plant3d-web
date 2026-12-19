import { checkAccess } from './accessQuery';
import { sweep, type Hit, type Outcome, type Plan, type Sweep } from './envelopes';

type Sample = { batch: Sweep; result: Outcome; start: number; end: number };
export type MotionReport = { batch: Sweep; result: Outcome; unresolved: number; tolerance: number; first?: string };

// 距离随刚体位移的变化不超过位移上界。只细分仍有穿越可能的角区间。
export async function checkRotation(plan: Plan, source:string, excluded:string[], signal:AbortSignal,
  query = checkAccess):Promise<MotionReport> {
  const pending = [{start:0,end:1}];
  const samples:Sample[]=[];
  const best = new Map<string,{item:Hit;position:number;sample:Sample}>();
  let unresolved=0, first=Infinity, checked=0, skipped=0, truncated=false, tolerance=0;
  const notes=new Set<string>(), sessions=new Map<string,number|null>();
  const maxQueries=32;
  while (pending.length && samples.length<maxQueries) {
    signal.throwIfAborted();
    const {start,end}=pending.pop()!;
    if(start>=first) continue;
    const offset=plan.start+start*plan.angle;
    const batch=sweep({...plan,start:offset%360,angle:(end-start)*plan.angle});
    batch.labels=batch.poses.map((_,i)=>(offset+(end-start)*plan.angle*i/(batch.poses.length-1)).toFixed(3)+'°');
    const bound=batch.motionBoundMm!;
    const radius=Math.min(10000,Math.ceil(plan.reach+bound+0.5));
    const result=await query(batch.poses,radius,source,excluded,signal);
    signal.throwIfAborted();
    const sample={batch,result,start,end};
    samples.push(sample);
    checked+=result.checked;
    skipped+=result.skipped;
    truncated ||= result.truncated;
    for(const r of result.reasons??[])notes.add(r);
    let minimum=Infinity;
    for(const item of result.hits){
      if(sessions.has(item.refno) && sessions.get(item.refno)!==item.model_sesno) throw new Error('运动检查期间模型版本已变化，请重试。');
      sessions.set(item.refno,item.model_sesno);
      const position=start+(end-start)*item.pose/(batch.poses.length-1);
      const old=best.get(item.refno);
      if(!old || item.distance_mm<old.item.distance_mm || (item.intersects && (!old.item.intersects||position<old.position))) {
        best.set(item.refno,{item,position,sample});
      }
      if(item.intersects && result.method==='mesh-poses') first=Math.min(first,position);
      minimum=Math.min(minimum,item.distance_mm);
    }
    if(result.method!=='mesh-poses'||!result.complete||bound+0.5>radius) {
      unresolved++;
      tolerance=Math.max(tolerance,bound);
      continue;
    }
    if(minimum>bound+0.5 || start===first){tolerance=Math.max(tolerance,bound);continue;}
    if(bound<=0.25 || end-start<1e-7) {
      if(!result.hits.some(h=>h.intersects))unresolved++;
      tolerance=Math.max(tolerance,bound);
      continue;
    }
    const middle=(start+end)/2;
    pending.push({start:middle,end},{start,end:middle});
  }
  unresolved+=pending.filter(p=>p.start<first).length;
  const initial=samples[0]!;
  const combined:Sweep={...initial.batch,poses:initial.batch.poses.slice(),labels:initial.batch.labels.slice()};
  const hits:Hit[]=[];
  for(const {item,sample} of best.values()){
    let pose=item.pose;
    if(sample!==initial) {
      pose=combined.poses.length;
      combined.poses.push(sample.batch.poses[item.pose]!);
      combined.labels.push(sample.batch.labels[item.pose]!);
    }
    hits.push({...item,pose});
  }
  hits.sort((a,b)=>a.distance_mm-b.distance_mm || a.refno.localeCompare(b.refno));
  if(unresolved)notes.add('部分旋转区间无法排除接触，不能确认安全。');
  if(Number.isFinite(first))notes.add('已发现干涉，首次命中仅代表已核实的姿态。');
  return {batch:combined,unresolved,tolerance,
    first:Number.isFinite(first)?(plan.start+first*plan.angle).toFixed(3)+'°':undefined,
    result:{...initial.result,hits,checked,skipped,truncated,reasons:[...notes],
      complete:!unresolved && !truncated && !skipped && !Number.isFinite(first)}};
}
