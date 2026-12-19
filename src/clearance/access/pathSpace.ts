import { Box3, Vector3 } from 'three';

import { poseMatrix, type Pose, type XYZ } from './envelopes';

import type { SpatialNearbyItem } from '@/api/genModelV1Api';

export type PathLimit = { at: XYZ; obstacle: string; offset: number };
export type Bottleneck = PathLimit & { index: number; width: number; height: number; heightLimit?: PathLimit; connected: boolean };
type Block = { low: Vector3; high: Vector3; refno: string };
type Interval = { left: number; right: number; blockers: string[] };

function openings(blocks: Block[], width: number): Interval[] {
  const free: Interval[] = [];
  let left = -width/2, previous = '';
  for (const o of blocks) {
    if (o.low.y > left) free.push({ left, right:o.low.y, blockers:[previous,o.refno].filter(Boolean) });
    if (o.high.y > left) { left = o.high.y; previous = o.refno; }
  }
  if (left < width/2) free.push({ left, right:width/2, blockers:[previous].filter(Boolean) });
  return free;
}

export function pathSpace(poses: Pose[], items: readonly Pick<SpatialNearbyItem, 'refno' | 'aabb'>[]): Bottleneck[] {
  return poses.flatMap((p, index) => {
    const [,width] = p.size_mm;
    if (p.shape !== 'box') return [];
    const local = poseMatrix(p);
    const along=new Vector3(...p.axis).normalize();
    const height=p.size_mm[2]/Math.hypot(along.x,along.y);
    const length=p.size_mm[0]-Math.abs(along.z)*height;
    local.elements[8]=0;local.elements[9]=0;local.elements[10]=1;
    const inverse = local.clone().invert();
    const blocks: Block[] = [];
    const stations = new Set<number>([-length/2,length/2]);
    for (const item of items) {
      const box = new Box3(new Vector3(...item.aabb.min),new Vector3(...item.aabb.max)).applyMatrix4(inverse);
      const { min:low,max:high } = box;
      if (low.x >= length/2 || high.x <= -length/2 || low.y >= width/2 || high.y <= -width/2
        || low.z >= height/2 || high.z <= -height/2) continue;
      blocks.push({low,high,refno:item.refno});
      stations.add(Math.max(low.x,-length/2));
      stations.add(Math.min(high.x,length/2));
    }
    const limit = (x:number,y:number,z:number,ids:string[]):PathLimit => ({
      offset:x+length/2, at:new Vector3(x,y,z-height/2).applyMatrix4(local).toArray(),
      obstacle:[...new Set(ids)].join('、'),
    });
    const cuts = [...stations].sort((a,b)=>a-b);
    let narrow=width,headroom=height,widthLimit=limit(0,0,0,[]),heightLimit:PathLimit|undefined;
    let reachable:Interval[] = [{left:-width/2,right:width/2,blockers:[]}];
    for(let i=1;i<cuts.length;i++){
      const x=(cuts[i-1]!+cuts[i]!)/2;
      const obstacles=blocks.filter(b=>b.low.x<x && x<b.high.x).sort((a,b)=>a.low.y-b.low.y);
      for(const o of obstacles) {
        const clear=Math.max(0,o.low.z+height/2);
        if (o.low.y<=0 && o.high.y>=0 && clear<headroom) {
          headroom=clear;
          heightLimit=limit(x,0,clear,[o.refno]);
        }
      }
      const gaps=openings(obstacles,width);
      reachable=gaps.filter(gap=>reachable.some(prev=>prev.right>gap.left && gap.right>prev.left));
      const widest=gaps.sort((a,b)=>(b.right-b.left)-(a.right-a.left))[0];
      const free=widest ? widest.right-widest.left : 0;
      if (free<narrow) {
        narrow=free;
        widthLimit=limit(x,widest?(widest.left+widest.right)/2:0,0,widest?.blockers??obstacles.map(b=>b.refno));
      }
    }
    return [{index,width:narrow,height:headroom,...widthLimit,heightLimit,connected:reachable.length>0}];
  });
}
