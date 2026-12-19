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
  return axisGap(new Vector3().fromArray(hole.entry),new Vector3().fromArray(hole.exit),a,b,hole.od/2,sourceLayer,other);
}

function axisGap(left:Vector3,right:Vector3,a:Vector3,b:Vector3,radius:number,sourceLayer:number,other:Tube){
  const {x,y}=segmentPoints(left,right,a,b);
  const bare=x.distanceTo(y)-radius-other.radius;
  const gap=bare-sourceLayer-other.insulation.mm;
  const dir=y.clone().sub(x).normalize();
  const from=x.addScaledVector(dir,radius+sourceLayer).multiplyScalar(0.001).toArray() as Position;
  const to=y.addScaledVector(dir,-other.radius-other.insulation.mm).multiplyScalar(0.001).toArray() as Position;
  return {gap,bare,from,to};
}

export type SleeveInterval = {
  center: readonly number[];
  sleeveId: number;
  pipeOd: number;
  length?: number;
  wallInterval?: {
    axis: readonly number[];
    low: number;
    high: number;
    entry: readonly number[];
    exit: readonly number[];
  };
};

/** 另一根管必须实际穿过墙内的两个端面。超出墙体的套管部分单独说明覆盖。 */
export function sharedSleeve(sleeve: SleeveInterval, other: Tube, sourceLayer: number) {
  const wall = sleeve.wallInterval;
  const length = sleeve.length;
  if (!wall || !length || ![length, wall.low, wall.high, sleeve.sleeveId, sleeve.pipeOd, sourceLayer,
    other.radius, other.insulation.mm].every(Number.isFinite) || !(wall.high > wall.low) || !(length > 0)
    || wall.low < -length / 2 - 0.05 || wall.high > length / 2 + 0.05 || sleeve.sleeveId <= 0
    || sleeve.pipeOd <= 0 || sourceLayer < 0 || other.radius <= 0 || other.insulation.mm < 0
    || ![sleeve.center, wall.axis, wall.entry, wall.exit, other.start.toArray(), other.end.toArray()]
      .every(p => p?.length === 3 && p.every(Number.isFinite))) return;
  const center = new Vector3().fromArray(sleeve.center);
  const axis = new Vector3().fromArray(wall.axis);
  if (Math.abs(axis.length() - 1) > 1e-6) return;
  const along = (v: Vector3) => v.clone().sub(center).dot(axis);
  const inside = (v: Vector3) => v.clone().sub(center).projectOnPlane(axis).length() < sleeve.sleeveId / 2 - 0.05;
  const left = new Vector3().fromArray(wall.entry), right = new Vector3().fromArray(wall.exit);
  if (Math.abs(Math.min(along(left), along(right)) - wall.low) > 0.05
    || Math.abs(Math.max(along(left), along(right)) - wall.high) > 0.05 || !inside(left) || !inside(right)) return;
  const a = along(other.start), b = along(other.end);
  if (Math.min(a, b) > wall.low || Math.max(a, b) < wall.high) return;
  const cut = (z: number) => other.start.clone().lerp(other.end, (z - a) / (b - a));
  const entry = cut(wall.low), exit = cut(wall.high);
  if (!inside(entry) || !inside(exit)) return;
  const full = Math.min(a, b) <= -length / 2 && Math.max(a, b) >= length / 2
    && inside(cut(-length / 2)) && inside(cut(length / 2));
  return { ...axisGap(left, right, entry, exit, sleeve.pipeOd / 2, sourceLayer, other), full };
}
