import { Matrix4, Plane, Triangle, Vector3 } from 'three';

import {poseMatrix,type Pose,type XYZ} from './envelopes';

import {genModelV1ModelBounds} from '@/api/genModelV1Api';
import {getModelSource} from '@/model-source';
import {composeInstanceMatrix} from '@/model-source/genModelV1/instanceMapping';
import {collectRecordsByAncestor} from '@/model-source/genModelV1/modelRecords';
import {parseMeshGeometry} from '@/utils/parseMeshGeometry';
import {toRefnoKey} from '@/utils/refnoKey';

export type Section={station:number;width:number;height:number;point:XYZ;ceiling:XYZ;left:string;right:string;above:string};
export type Face={ref:string;tri:Triangle};
type Pair=[Vector3,Vector3];

// 在截面内将线段裁到步行净高带，再将同一障碍的投影合并。分离壳体的并集取保守跨度。
function clip(a:Vector3,b:Vector3,h:number):Pair|undefined{
  if(Math.min(a.z,b.z)>=h || Math.max(a.z,b.z)<=0)return;
  const at=(p:Vector3,q:Vector3)=>p.z>=0&&p.z<=h?p:p.clone().lerp(q,((p.z<0?0:h)-p.z)/(q.z-p.z));
  return [at(a,b),at(b,a)];
}

export function walkingFrame(pose:Pose) {
  const axis=new Vector3(...pose.axis).normalize();
  const horizontal=Math.hypot(axis.x,axis.y);
  const height=pose.size_mm[2]/horizontal;
  const length=pose.size_mm[0]-Math.abs(axis.z)*height;
  if(pose.shape!=='box'||!Number.isFinite(height)||length<=0)throw new Error('通道截面无效');
  const m=poseMatrix(pose);
  m.elements[8]=0;m.elements[9]=0;m.elements[10]=1;
  return {length,height,m};
}

export function sectionAt(pose:Pose,faces:Face[],station:number):Section{
  const {length,height,m}=walkingFrame(pose);
  const width=pose.size_mm[1];
  if(!Number.isFinite(station)||station<0||station>length)throw new Error('截面里程超出范围');
  const inverse=m.clone().invert(),x=station-length/2;
  const point=(y:number,z:number):XYZ=>new Vector3(x,y,z-height/2).applyMatrix4(m).toArray();
  const obstacles=new Map<string,[number,number]>();
  let head=height,above='';
  const plane=new Plane(new Vector3(1,0,0),-x);
  for(const {tri,ref} of faces){
    const v=[tri.a,tri.b,tri.c].map(q=>q.clone().applyMatrix4(inverse));
    const hits:Vector3[]=[];
    for(let i=0;i<3;i++){
      const a=v[i]!,b=v[(i+1)%3]!,da=plane.distanceToPoint(a),db=plane.distanceToPoint(b);
      if(Math.abs(da)<1e-6) hits.push(a.clone());
      else if(da*db<0)hits.push(a.clone().lerp(b,da/(da-db)));
    }
    for(const p of hits)p.z+=height/2;
    for(let i=1;i<hits.length;i++){
      const pair=clip(hits[0]!,hits[i]!,height);
      if(!pair)continue;
      const [a,b]=pair;
      const min=Math.min(a.y,b.y),max=Math.max(a.y,b.y);
      if(max<=-width/2||min>=width/2)continue;
      const span=obstacles.get(ref)??[Infinity,-Infinity];
      obstacles.set(ref,[Math.min(span[0],min),Math.max(span[1],max)]);
      if(min<=0&&max>=0){
        const z=max===min?Math.min(a.z,b.z):a.z-a.y*(b.z-a.z)/(b.y-a.y);
        if(z<head){head=z;above=ref;}
      }
    }
  }
  let lo=-width/2,best=0,y=0,left='',right='',last='';
  for(const [id,[a,b]] of [...obstacles].sort((a,b)=>a[1][0]-b[1][0])){
    if(a-lo>best){best=a-lo;y=(lo+a)/2;left=last;right=id;}
    if(b>lo){last=id;lo=b;}
  }
  if(width/2-lo>best){best=width/2-lo;y=(lo+width/2)/2;left=last;right='';}
  return {station,width:best,height:head,point:point(y,0),ceiling:point(0,head),left,right,above};
}

export async function readFaces(refs:string[],signal:AbortSignal){
  const faces:Face[]=[],missing:string[]=[];
  let exceeded=refs.length>64;
  for(const ref of refs.slice(0,64)){
    signal.throwIfAborted();
    try{
      const [data,bounds]=await Promise.all([collectRecordsByAncestor(ref,{signal}),genModelV1ModelBounds(ref,{signal})]);
      if(data.pending.length||data.truncatedRoots.length||Object.keys(data.errors).length||!data.items.length
        ||bounds.publication_status!=='current'||bounds.stale!==false||toRefnoKey(bounds.refno)!==ref
        ||!bounds.record_source_sessions?.length||bounds.model_count!==data.items.length)throw new Error();
      const batch:Face[]=[];
      for(const body of data.items){
        if(!body.world_trans||!body.insts.length)throw new Error();
        for(const inst of body.insts){
          signal.throwIfAborted();
          if(!inst.transform||inst.is_invalid_tubi||!inst.geo_hash)throw new Error();
          const res=await fetch(getModelSource().meshes.meshUrl(inst.geo_hash,''),{signal});
          const mesh=res.ok&&parseMeshGeometry(await res.arrayBuffer());
          if(!mesh||!mesh.indices.length||mesh.indices.length%3)throw new Error();
          if(mesh.indices.length/3+batch.length+faces.length>150000){exceeded=true;throw new Error();}
          const m=new Matrix4().fromArray(composeInstanceMatrix(body.world_trans,inst.transform));
          if(!m.elements.every(Number.isFinite)||!m.determinant())throw new Error();
          const vertex=(i:number)=>{
            const index=mesh.indices[i]!;
            const v=new Vector3().fromArray(mesh.positions,index*3).applyMatrix4(m);
            if(!v.toArray().every(Number.isFinite))throw new Error();
            return v;
          };
          for(let i=0;i<mesh.indices.length;i+=3){
            const tri=new Triangle(vertex(i),vertex(i+1),vertex(i+2));
            if(tri.getArea()>0)batch.push({ref:toRefnoKey(body.refno),tri});
          }
        }
      }
      if(!batch.length)throw new Error();
      for(const face of batch)faces.push(face);
    }catch{signal.throwIfAborted();missing.push(ref);}
  }
  return {faces,missing,exceeded};
}
