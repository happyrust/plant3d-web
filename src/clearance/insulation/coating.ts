import { Vector3 } from 'three';

import { manualThickness, type InsulatedReading } from './insulation';

export function coatingReading(bare:InsulatedReading,values:readonly string[]):InsulatedReading {
  const layers=values.map(manualThickness);
  if(values.length!==4 || layers.some(x=>x===undefined) || bare.basis!=='指定实体净距' || bare.trial || bare.bareMm!==null){
    throw new Error('请使用未包覆实体，四项外加尺寸应为 0 至 1000 mm。');
  }
  const [source,sourceTrace,target,targetTrace]=layers as [number,number,number,number];
  const start=new Vector3(...bare.from),end=new Vector3(...bare.to);
  const offset=end.clone().sub(start);
  if(!Number.isFinite(bare.gapMm)||bare.gapMm<=0 || Math.abs(offset.length()*1000-bare.gapMm)>0.5)throw new Error('原始测点不一致');
  const a=source+sourceTrace,b=target+targetTrace;
  const gapMm=bare.gapMm-a-b;
  const dir=offset.normalize();
  return {...bare,id:bare.id+':coating',basis:'管件外扩下界',trial:true,bareMm:bare.gapMm,gapMm,
    from:start.addScaledVector(dir,a/1000).toArray(),to:end.addScaledVector(dir,-b/1000).toArray(),
    evidence:'裸实体最近点 · '+bare.source+' ↔ '+bare.target+' · 源侧保温 / 伴热外凸 '+source+' / '+sourceTrace+
      ' mm · 目标侧 '+target+' / '+targetTrace+' mm · 各向等量外扩，局部伴热仅给出间隔下界 · '+bare.evidence.replace(' · 不再扣减保温厚度','')};
}
