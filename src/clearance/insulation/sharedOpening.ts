import { Vector3 } from 'three';

import { segmentPoints, type Position, type Tube } from './insulation';

export type Aperture={boundary?:readonly (readonly number[])[];entry?:readonly number[];exit?:readonly number[];od:number};
export function sharedOpening(hole:Aperture,other:Tube,sourceLayer:number){
  const points=hole.boundary;
  if(!points?.length || points.length<8 || points.length%2 || !hole.entry || !hole.exit
    || ![...points,hole.entry,hole.exit].every(p=>p.length===3&&p.every(Number.isFinite)))return;
  const count=points.length/2;
  const ring=points.slice(0,count).map(v=>new Vector3().fromArray(v));
  const origin=ring[0]!,normal=new Vector3().fromArray(points[count]!).sub(origin);
  const depth=normal.length();
  if(depth<=0.05)return;
  normal.normalize();
  const direction=other.end.clone().sub(other.start);
  const dot=direction.dot(normal);
  if(Math.abs(dot)<0.05)return;
  const t=origin.clone().sub(other.start).dot(normal)/dot;
  const end=t+depth/dot;
  if(Math.min(t,end)<=0||Math.max(t,end)>=1)return;
  const a=other.start.clone().addScaledVector(direction,t),b=other.start.clone().addScaledVector(direction,end);
  const center=ring.reduce((sum,p)=>sum.add(p),new Vector3()).divideScalar(count);
  for(const [i,p] of ring.entries()){
    const inward=normal.clone().cross(ring[(i+1)%count]!.clone().sub(p)).normalize();
    if(inward.dot(center.clone().sub(p))<0)inward.negate();
    if([a,b].some(x=>inward.dot(x.clone().sub(p))<=0.05))return;
  }
  const {x,y}=segmentPoints(new Vector3().fromArray(hole.entry),new Vector3().fromArray(hole.exit),a,b);
  const bare=x.distanceTo(y)-hole.od/2-other.radius;
  const gap=bare-sourceLayer-other.insulation.mm;
  const dir=y.clone().sub(x).normalize();
  const from=x.addScaledVector(dir,hole.od/2+sourceLayer).multiplyScalar(0.001).toArray() as Position;
  const to=y.addScaledVector(dir,-other.radius-other.insulation.mm).multiplyScalar(0.001).toArray() as Position;
  return {gap,bare,from,to};
}
