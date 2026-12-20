import { expect, it } from 'vitest';

import { Vector3 } from 'three';

import { motionMatrix, pathPose, pathSteps, rotationInput, tracedCenter } from './rigidMotion';
import { validatePreview, type Comparison } from './translationPath';

import type { XYZ } from '../access/envelopes';

const origin:XYZ=[0,0,0];
it('绕指定轴旋转后再平移，整圈、反向和停在同一位置的转折都按累计角度回放',()=>{
  const path=rotationInput('10,20,30','0,0,2','360,-90',[origin,origin]);
  const nodes=[origin,origin,origin];
  const lengths=pathSteps(nodes,path,50);
  expect(lengths[1]).toBeCloseTo(100*Math.PI);
  const middle=pathPose(nodes,lengths[1]!/2,path,50);
  expect(middle.degrees).toBeCloseTo(180);
  const p=new Vector3(60,20,30);
  expect(p.clone().applyMatrix4(motionMatrix([5,0,0],path,middle.degrees)).distanceTo(new Vector3(-35,20,30))).toBeLessThan(1e-6);
  expect(tracedCenter(p,nodes,path).at(-1)!.distanceTo(new Vector3(10,-30,30))).toBeLessThan(1e-6);
  expect(()=>pathPose(nodes,NaN,path,50)).toThrow();
});
it('拒绝无方向、角度数量不全、非法值和相邻重复姿态',()=>{
  for(const [axis,angle] of [['0,0,0','90'],['0,0,1',''],['0,0,1','1,2'],['0,0,1','0'],['0,0,1','3601']]){
    expect(()=>rotationInput('0,0,0',axis!,angle!,[origin])).toThrow();
  }
});
it('拒绝旧服务忽略旋转或返回错误角度、里程、方向',()=>{
  const base={source:'1_1',target:'1_2',sessions:[1,1],distance_mm:10,remaining_mm:10,intersects:false,points_mm:[origin,[10,0,0]]};
  const rotation=rotationInput('0,0,0','0,0,1','360',[origin]);
  const minimum={...base,delta_mm:origin,angle_deg:0,fraction:0,travel_mm:0,segment:0};
  const path={rotation,method:'mesh-rigid-bounds',status:'separated',radius_bound_mm:10,translation_mm:0,
    travel_metric:'point-travel-upper-bound',lower_mm:8,length_mm:20*Math.PI,tolerance_mm:0.5,samples:10,
    unresolved:0,budget_exhausted:false,minimum,first_hit:null,first_possible_mm:null,waypoints_mm:[origin,origin]};
  const data={before:base,after:base,trial:true,unit:'mm',path,delta_mm:origin} as Comparison;
  expect(validatePreview(data,origin,[0,0],[],rotation)).toBe(data);
  for(const bad of [{rotation:undefined},{method:'mesh-translation-bounds'},{radius_bound_mm:0},{minimum:{...minimum,angle_deg:45}},
    {rotation:{...rotation,axis:[0,0,-1]}},{length_mm:0}]){
    expect(()=>validatePreview({...data,path:{...path,...bad}} as Comparison,origin,[0,0],[],rotation)).toThrow();
  }
});
