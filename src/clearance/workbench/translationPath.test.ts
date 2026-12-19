import {expect,it} from 'vitest';

import {pathInputs,routeOffset,validatePreview,type Comparison} from './translationPath';

const base={source:'1/1',target:'1/2',sessions:[1,2],distance_mm:80,remaining_mm:80,intersects:false,points_mm:[[0,0,0],[80,0,0]]};
const p={...base,distance_mm:0,remaining_mm:0,intersects:true,points_mm:null,delta_mm:[80,0,0],fraction:0.4,travel_mm:80,segment:0};
const report={trial:true,unit:'mm',delta_mm:[200,0,0],before:base,after:base,path:{
  status:'contact',method:'mesh-translation-bounds',waypoints_mm:[[0,0,0],[200,0,0]],samples:21,length_mm:200,tolerance_mm:0.5,
  lower_mm:-0.5,unresolved:1,budget_exhausted:false,minimum:p,first_hit:p,first_possible_mm:79.5,
}} as Comparison;
it('路径输入为原位相对位移，允许折返，拒绝空字段和重复姿态',()=>{
  expect(pathInputs('0, 0, 100\n225 0 100',[225,0,0])).toEqual([[0,0,100],[225,0,100]]);
  expect(pathInputs('100，20，0',[0,0,0])).toHaveLength(1);
  for(const raw of ['1,,0','0,0,0','1,2,3','1e10,2,3','Infinity,0,1','1,2','1 1 1\n'.repeat(17)])
    expect(()=>pathInputs(raw,[1,2,3])).toThrow();
});
it('两端有间隙时保留中途碰撞证据，拒绝错版和错误下界',()=>{
  expect(validatePreview(report,[200,0,0],[0,0],[]).path?.first_hit?.travel_mm).toBe(80);
  const endpoint={...report,path:undefined};
  expect(validatePreview(endpoint,[200,0,0],[0,0])).toBe(endpoint);
  expect(()=>validatePreview(endpoint,[200,0,0],[0,0],[])).toThrow('只支持终点');
  for(const bad of [{lower_mm:3},{status:'separated'},{samples:0},{first_possible_mm:100},{minimum:{...p,travel_mm:85}},
    {waypoints_mm:[[0,0,0],[199,0,0]]}]) expect(()=>validatePreview({...report,path:{...report.path,...bad}} as Comparison,[200,0,0],[0,0],[])).toThrow();
});

it('按行程插值沿折线移动，不抄近路',()=>{
  const nodes: [number,number,number][]=[[0,0,0],[0,0,100],[225,0,100],[225,0,0]];
  expect(routeOffset(nodes,125)).toEqual([25,0,100]);
  expect(routeOffset(nodes,425)).toEqual([225,0,0]);
});

it('不接收跨版本测点、相互矛盾的接触结论或未经请求的路径',()=>{
  expect(()=>validatePreview({...report,after:{...report.after,sessions:[5,2]}},[200,0,0],[0,0],[])).toThrow();
  expect(()=>validatePreview(report,[200,0,0],[0,0])).toThrow();
  expect(()=>validatePreview({...report,path:{...report.path!,status:'unresolved',first_hit:null}},[200,0,0],[0,0],[])).toThrow();
  expect(()=>validatePreview(report,[200,0,0],[NaN,0],[])).toThrow();
});
