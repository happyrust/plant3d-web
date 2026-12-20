import { pathPose, pathSteps, type RotationPath } from './rigidMotion';

import type { XYZ } from '../access/envelopes';

export type PositionReading = {
  source:string; target:string; distance_mm:number; remaining_mm:number;
  intersects:boolean; sessions:number[]; points_mm?:[XYZ,XYZ]|null;
};
export type PathPoint=PositionReading & {
  travel_mm:number; angle_deg?:number; delta_mm:XYZ; segment:number; fraction:number;
};
export type TranslationPath={
  method:'mesh-translation-bounds'|'mesh-rigid-bounds';
  rotation?: RotationPath; radius_bound_mm?:number; translation_mm?:number; travel_metric?:string; status:'contact'|'unresolved'|'separated';
  lower_mm:number; length_mm:number; tolerance_mm:number; samples:number;
  unresolved:number; budget_exhausted:boolean; minimum:PathPoint;
  first_hit:PathPoint|null; first_possible_mm:number|null; waypoints_mm:XYZ[];
};
export type Comparison = {
  unit:string; trial:boolean; before:PositionReading; after:PositionReading;
  path?:TranslationPath; delta_mm:XYZ;
};

function validVector(p:unknown):p is XYZ {
  return Array.isArray(p)&&p.length===3&&p.every(Number.isFinite);
}
function distance(a:XYZ,b:XYZ){
  return Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
}
export function pathInputs(raw:string,end:XYZ,rotating=false){
  const lines=raw.split(/[;；\n]/).map(s=>s.trim()).filter(Boolean);
  if(lines.length>16)throw new Error('最多 16 个中间点，请拆分检查。');
  const via=lines.map((s,i)=>{
    const a=s.split(/[,，]/);
    const cols=a.length===1?s.split(/\s+/):a.map(x=>x.trim());
    if(cols.length!==3||cols.some(v=>!/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(v)))throw new Error('第 '+(i+1)+' 行需要三个有限位移值。');
    return cols.map(Number) as XYZ;
  });
  let prev:XYZ=[0,0,0];
  for(const p of [...via,end]){
    if(!validVector(p)||p.some(n=>Math.abs(n)>1e6)||(!rotating && distance(prev,p)<0.001))throw new Error('每轴位移不超过 1000000 mm，相邻点不可重复。');
    prev=p;
  }
  return via;
}

export function validatePreview(data:Comparison,end:XYZ,layer:number[],via?:XYZ[],rotation?:RotationPath){
  if (!validVector(end) || layer.length !== 2 || !layer.every(v=>Number.isFinite(v) && v>=0 && v<=1000)) {
    throw new Error('位移或保温输入不合法。');
  }
  const versions = new Map<string,number>();
  const pad=layer[0]!+layer[1]!;
  const valid=(v:PositionReading)=>{
    if(!v||![v.source,v.target].every(id=>typeof id==='string'&&/^[1-9]\d*[_/][1-9]\d*$/.test(id))
      ||!Number.isFinite(v.remaining_mm)||!Number.isFinite(v.distance_mm)||v.distance_mm<0
      ||typeof v.intersects!=='boolean'||!Array.isArray(v.sessions)||v.sessions.length!==2
      ||!v.sessions.every(n=>Number.isSafeInteger(n)&&n>=0)
      ||Math.abs(v.remaining_mm+pad-v.distance_mm)>0.1)return false;
    const ids = [v.source,v.target].map(id=>id.replace('/','_'));
    if(ids[0]===ids[1])return false;
    for (const [index,key] of ids.entries()){
      const version = v.sessions[index]!;
      if(versions.has(key) && versions.get(key)!==version)return false;
      versions.set(key,version);
    }
    if(v.intersects)return v.distance_mm===0&&v.points_mm==null;
    const pair=v.points_mm;
    return pair?.length===2&&validVector(pair[0])&&validVector(pair[1])&&Math.abs(distance(pair[0],pair[1])-v.distance_mm)<=0.5;
  };
  if(data?.trial!==true || data.unit!=='mm'||!validVector(data.delta_mm)||distance(data.delta_mm,end)>0.15||
    !valid(data.before)||!valid(data.after))throw new Error('试算结果与位移、测点或版本不一致。');
  if(!via) {
    if(data.path != null || rotation)throw new Error('终点请求收到未请求的路径。');
    return data;
  }
  const r=data.path;
  if(!r)throw new Error('该服务只支持终点试算，请升级后再核实全程。');
  const expected:XYZ[]=[[0,0,0],...via,end];
  if (rotation) {
    const got = r.rotation;
    if (r.method !== 'mesh-rigid-bounds' || r.travel_metric !== 'point-travel-upper-bound'
      || !got || !validVector(got.pivot_mm) || !validVector(got.axis)
      || distance(got.pivot_mm, rotation.pivot_mm)>1e-6 || distance(got.axis,rotation.axis)>1e-8
      || !Array.isArray(got.angles_deg) || got.angles_deg.length !== expected.length-1
      || got.angles_deg.some((a,i)=>!Number.isFinite(a) || Math.abs(a-rotation.angles_deg[i]!)>1e-7)
      || !Number.isFinite(r.radius_bound_mm) || !(r.radius_bound_mm!>0)
      || !Number.isFinite(r.translation_mm)
      || Math.abs(r.translation_mm!-pathSteps(expected).at(-1)!)>0.15*expected.length) {
      throw new Error('服务未核实旋转中心、方向及角度，已撤下结果。');
    }
  } else if (r.rotation || r.method !== 'mesh-translation-bounds') {
    throw new Error('返回的运动类型与请求不符。');
  }
  const at=pathSteps(expected,rotation,r.radius_bound_mm);
  const length=at[at.length-1]!;
  function onPath(p:PathPoint){
    if(!valid(p)||!validVector(p.delta_mm)||!Number.isInteger(p.segment)||p.segment<0||p.segment>=expected.length-1||
      !Number.isFinite(p.fraction)||p.fraction<0||p.fraction>1||!Number.isFinite(p.travel_mm))return false;
    const i=p.segment,x=expected[i]!,y=expected[i+1]!;
    const position=x.map((v,k)=>v+(y[k]!-v)*p.fraction) as XYZ;
    if(!rotation && p.angle_deg!=null && p.angle_deg!==0)return false;
    const start=rotation?.angles_deg[i-1]??0;
    const end=rotation?.angles_deg[i]??0;
    if(rotation && (!Number.isFinite(p.angle_deg)||Math.abs(p.angle_deg!-start-(end-start)*p.fraction)>1e-6))return false;
    return distance(position,p.delta_mm)<=0.15&&Math.abs(p.travel_mm-at[i]!-(at[i+1]!-at[i]!)*p.fraction)<=0.15*expected.length;
  }
  if(!['contact','unresolved','separated'].includes(r.status)||
    !Array.isArray(r.waypoints_mm)||r.waypoints_mm.length!==expected.length||
    r.waypoints_mm.some((p,i)=>!validVector(p)||distance(p,expected[i]!)>0.15)||
    !Number.isFinite(r.length_mm)||r.length_mm<=0||Math.abs(r.length_mm-length)>0.15*expected.length||
    !Number.isSafeInteger(r.samples)||r.samples<expected.length||r.samples>257||
    !Number.isSafeInteger(r.unresolved)||r.unresolved<0||typeof r.budget_exhausted!=='boolean'||
    !Number.isFinite(r.tolerance_mm)||r.tolerance_mm<0||!Number.isFinite(r.lower_mm)||!onPath(r.minimum)||
    r.lower_mm>r.minimum.remaining_mm+0.001||r.minimum.remaining_mm>Math.min(data.before.remaining_mm,data.after.remaining_mm)+0.5||
    (r.status!=='contact' && (r.minimum.remaining_mm<=0 || data.before.remaining_mm<=0 || data.after.remaining_mm<=0))||
    (r.status==='unresolved' && !r.budget_exhausted && (!r.unresolved || r.first_possible_mm===null || r.lower_mm>0))||
    (r.status==='contact' && (r.minimum.remaining_mm>0 || !r.first_hit || r.minimum.remaining_mm>r.first_hit.remaining_mm+0.0001))||
    (r.status==='separated'&&(r.lower_mm<=0||r.budget_exhausted||r.unresolved||r.first_possible_mm!==null))||
    (r.first_possible_mm!==null&&(!Number.isFinite(r.first_possible_mm)||r.first_possible_mm<0||r.first_possible_mm>r.length_mm))||
    (r.status==='contact'?(!r.first_hit||!onPath(r.first_hit)||r.first_hit.remaining_mm>0||r.first_possible_mm===null||
       r.first_possible_mm>r.first_hit.travel_mm):r.first_hit!==null)){
    throw new Error('路径、限制位置或覆盖证据不一致，已撤下结果。');
  }
  return data;
}

/** 以三维累计行程定位，跨折点时沿对应线段插值。 */
export function routeOffset(nodes:XYZ[],travel:number):XYZ {
  return pathPose(nodes,travel).offset;
}
