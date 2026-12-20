import { describe,expect,it,vi } from 'vitest';

import { Matrix4, Vector3 } from 'three';

import { checkedOutcome, sweep, type Plan } from './envelopes';
import { pathSpace } from './pathSpace';
import { readBase } from './presets';

import type { SpatialNearbyItem } from '@/api/genModelV1Api';

vi.mock('@/dimension',()=>({ valveDirections:vi.fn() }));
vi.mock('@/model-source/genModelV1/modelRecords',()=>({collectRecordsByAncestor:async()=>({
  pending:[],truncatedRoots:[],errors:{},items:[{refno:'1_2',generic:'BOX'},{refno:'1_3',generic:'CYLI'}]
})}));
vi.mock('@/api/genModelV1Api',()=>({
  genModelV1ElementAttributes: async()=>({refno:'1_1',noun:'EQUI',complete:true,dbnum:1,sesno:4,attributes:[]}),
  genModelV1ElementPtset: async()=>({refno:'1_1',noun:'EQUI',source:'e3d-model',unit:'mm',dbnum:1,points:[],
    source_version:{dbnum:1,sesno:4,databases:[{dbnum:1,sesno:4,db_type:'DESI'}]},world_transform:new Matrix4().toArray()})
}));
const plan: Plan={mode:'path',origin:[0,0,0],axis:[0,0,1],width:1000,height:2200,length:1000,travel:100,angle:90,start:0,extra:0,reach:50,path:[[0,0,0],[5000,0,0]]};
const block=(refno:string,min:number[],max:number[])=>({refno,aabb:{min,max}} as SpatialNearbyItem);
describe('工程净空边界',()=>{
  it('最窄和最低位置各自定位到真实障碍',()=>{
    const [row]=pathSpace(sweep(plan).poses,[block('1_1',[500,-500,0],[1000,-75,2200]),block('1_2',[500,75,0],[1000,500,2200]),block('1_3',[3600,-50,1600],[4000,50,2200])]);
    expect(row).toMatchObject({width:150,height:1600,offset:750,heightLimit:{offset:3800,obstacle:'1_3',at:[3800,0,1600]}});
  });
  it('设备子件保留为障碍，只有确认随动的部件可以排除',async()=>{
    const base=await readBase('1_1','extract',new AbortController().signal);
    expect(base.exclude).toEqual([]);
    expect(base).toMatchObject({parts:['1_2','1_3']});
  });
  it('旋转覆盖半径900处位于1.5度的细杆',()=>{
    const batch=sweep({...plan,mode:'handle',width:10,height:25});
    const theta=Math.PI/120,rod=new Vector3(900*Math.cos(theta),900*Math.sin(theta),0);
    const distances=batch.poses.map(p=>{
      const v=rod.clone().sub(new Vector3(...p.center_mm)),axis=new Vector3(...p.axis);
      return Math.hypot(Math.max(0,Math.abs(v.dot(axis))-p.size_mm[0]/2),Math.max(0,Math.abs(v.dot(new Vector3(-axis.y,axis.x,0)))-p.size_mm[1]/2));
    });
    expect(Math.min(...distances)).toBeLessThan(3);
  });
  it('没有会话的命中不能签发完整结果',()=>{
    expect(()=>checkedOutcome({method:'mesh-poses',unit:'mm',complete:true,skipped:0,checked:1,truncated:false,hits:[
      {refno:'1_1',noun:'WALL',intersects:true,distance_mm:0,model_sesno:null,source_point_mm:null,target_point_mm:null,pose:0}
    ]},1,50,new Set())).toThrow();
  });
});

describe('运动区间复核',()=>{
  it('细分离散姿态之间的空隙并确认首次碰撞',async()=>{
    const {checkRotation}=await import('./continuous');
    const probe=vi.fn(async(poses:ReturnType<typeof sweep>['poses'])=>{
      let index=0, gap=Infinity;
      const theta=Math.PI/120;
      for (const [i,p] of poses.entries()){
        const angle=Math.atan2(p.axis[1],p.axis[0]);
        const d=Math.max(0,Math.abs(900*Math.sin(angle-theta))-8);
        if(d<gap){gap=d;index=i;}
      }
      return {method:'mesh-poses' as const,unit:'mm' as const,checked:1,complete:true,skipped:0,truncated:false,
        hits:[{refno:'1_2',noun:'WALL',pose:index,distance_mm:gap,model_sesno:4,intersects:gap===0,source_point_mm:null,target_point_mm:null}]};
    });
    const r=await checkRotation({...plan,mode:'handle',width:10,height:25,angle:3},'',[],new AbortController().signal,probe);
    expect(r.first).toBeDefined();
    expect(r.result.hits[0]?.intersects).toBe(true);
    expect(probe.mock.calls.length).toBeGreaterThan(1);
    expect(probe.mock.calls.length).toBeLessThanOrEqual(32);
  });
  it('旧服务和不完整覆盖都不证明安全',async()=>{
    const {checkRotation}=await import('./continuous');
    const r=await checkRotation({...plan,mode:'cabinet'},'',[],new AbortController().signal,async()=>({
      method:'aabb-screen',unit:'mm',checked:0,complete:false,skipped:0,truncated:false,hits:[]}));
    expect(r.unresolved).toBe(1);
    expect(r.result.complete).toBe(false);
  });
});

it('左右错开的空隙不能证明整个通道贯通',()=>{
  const [row]=pathSpace(sweep(plan).poses,[
    block('1_1',[0,-500,0],[2500,100,2200]),
    block('1_2',[2500,-100,0],[5000,500,2200]),
  ]);
  expect(row).toMatchObject({connected:false,width:400});
});

it('排除的直管不参与截面计算，反向盒与错版响应被拒绝',()=>{
  const body={method:'mesh-poses' as const,unit:'mm' as const,checked:1,skipped:0,complete:true,truncated:false,hits:[]};
  const tube={refno:'1_2',min:[1,2,3] as [number,number,number],max:[4,5,6] as [number,number,number]};
  expect(checkedOutcome({...body,tube_bounds:[tube]},1,10,new Set()).tube_bounds).toHaveLength(1);
  expect(()=>checkedOutcome({...body,tube_bounds:[tube]},1,10,new Set(['1_2']))).toThrow();
  expect(()=>checkedOutcome({...body,tube_bounds:[{...tube,max:[0,0,0]}]},1,10,new Set())).toThrow();
  expect(()=>checkedOutcome({...body,reasons:['缺少直管']},1,10,new Set())).toThrow();
});
