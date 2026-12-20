import { Vector3 } from 'three';

import { meshReading, refKey } from './insulatedPairs';
import { manualThickness, type InsulatedReading, type Position } from './insulation';

import type { SleeveInterval } from './sharedOpening';

export type SleeveSource = SleeveInterval & {
  id: string; fit: string; segment: string; fitSession?: number;
};
export type VerifiedPeer = {
  id: string;
  session: number;
  sleeve: SleeveSource;
};
export type ExtensionBatch = { rows:InsulatedReading[]; notes:string[] };

function locate(point:Position, sleeve:SleeveSource) {
  const wall=sleeve.wallInterval;
  if (!wall || ![wall.low,wall.high].every(Number.isFinite) || wall.low>=wall.high || !sleeve.length || !Number.isFinite(sleeve.length) || sleeve.length<=0) return;
  const axis=new Vector3().fromArray(wall.axis);
  const center=new Vector3().fromArray(sleeve.center);
  const offset=new Vector3(...point).multiplyScalar(1000).sub(center);
  const depth=offset.dot(axis);
  if (Math.abs(axis.length()-1)>1e-6 || !Number.isFinite(depth) || Math.abs(depth)>sleeve.length/2+0.5) return;
  const radial=offset.projectOnPlane(axis).length();
  if(!Number.isFinite(radial))return;
  return {depth,zone:depth<wall.low-0.5?'负向外伸段':depth>wall.high+0.5?'正向外伸段':'墙内或墙面附近'};
}

export async function checkExtensions(branch:string, session:number, peers:VerifiedPeer[], mode:'auto'|'bare'|'manual',
  manual:string, signal:AbortSignal):Promise<ExtensionBatch>{
  const result:ExtensionBatch={rows:[],notes:[]};
  const layer=mode==='manual'?manualThickness(manual):0;
  if (layer===undefined)throw new Error('请先核对手填保温厚度。');
  const checked=new Set<string>();
  const from=refKey(branch);
  for(const peer of peers){
    const s=peer.sleeve;
    const other=refKey(peer.id), fit=refKey(s.fit);
    if(new Set([from,other,fit]).size!==3)throw new Error('支管与套管编号必须不同。');
    const order:[string,string,number,number|undefined,boolean][]=[
      [from,fit,session,s.fitSession,true],[other,fit,peer.session,s.fitSession,true],
      [from,other,session,peer.session,false],
    ];
    for(const [a,b,left,right,againstSleeve] of order){
      signal.throwIfAborted();
      const key=a+':'+b;
      if(checked.has(key))continue;
      checked.add(key);
      if(checked.size>96){result.notes.push('单次最多复核 96 对实体，请分组检查。');return result;}
      try{
        if(!Number.isSafeInteger(left)||!Number.isSafeInteger(right))throw new Error('缺少构件版本');
        const row=await meshReading(a,b,signal);
        signal.throwIfAborted();
        const mesh=row.mesh;
        if (!mesh || mesh.sourceSession!==left || mesh.targetSession!==right ||
          againstSleeve && mesh.target!==fit)throw new Error('网格测点与套管或支管版本不一致');
        const place=againstSleeve?locate(row.to,s):undefined;
        if (againstSleeve && !place)throw new Error('套管侧测点超出两端范围');
        const space=place ? place.zone+' · 轴向 '+place.depth.toFixed(2)+' mm' : '全支管最近点，可能位于共孔之外';
        const count=againstSleeve?1:2;
        const gap=row.gapMm-count*layer;
        const start=new Vector3(...row.from),end=new Vector3(...row.to);
        const direction=end.clone().sub(start).normalize();
        const expanded=mode==='manual'&&layer>0;
        const text=expanded?'按每根支管最大径向外扩 '+layer+' mm，仅试算':
          mode==='auto'?'管件厚度无法从直管推断，保留原网格净距':'未另扣保温';
        result.rows.push({...row,id:'extension:'+key,trial:true,
          basis:expanded?'外伸复核外扩下界':'整件网格净距',label:a+' ↔ '+b+' · '+space,
          gapMm:gap,bareMm:expanded?row.gapMm:null,
          from:start.addScaledVector(direction,layer/1000).toArray(),
          to:end.addScaledVector(direction,againstSleeve?0:-layer/1000).toArray(),
          evidence:row.evidence.replace(' · 不再扣减保温厚度','')+' · '+space+' · '+text+
            ' · 含弯头和附件，未扣安装及封堵预留，不能代替施工判定'});
      }catch(error){
        signal.throwIfAborted();
        result.notes.push(a+' ↔ '+b+' '+(error instanceof Error?error.message:'无法核实网格'));
      }
    }
  }
  result.rows.sort((x,y)=>x.gapMm-y.gapMm);
  return result;
}
