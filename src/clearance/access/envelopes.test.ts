import { describe, expect, it } from 'vitest';

import { screen } from './accessQuery';
import { accessRecord, checkedOutcome, poseBounds, sweep, type Plan } from './envelopes';
import { pathSpace } from './pathSpace';

import type { SpatialNearbyItem } from '@/api/genModelV1Api';

const defaults: Plan = { mode:'wheel', origin:[1000,1000,900], axis:[1,0,0], width:200, length:50, height:100,
  travel:500, extra:0, reach:300, start:0, angle:90, path:[[0,0,0],[2000,0,0],[2000,2000,0]] };
const candidate = (refno: string, min: [number,number,number], max:[number,number,number]): SpatialNearbyItem =>
  ({ refno, noun:'WALL', dbnum:7, name:null, distance:0, within_radius:true, aabb:{ min, max } });

describe('操作和检修试算',()=>{
  it('手轮圆柱轴与 P3 对齐。行程从基准面开始，操作余量按每侧扩张',()=>{
    const [wheel]=sweep(defaults).poses;
    expect(poseBounds(wheel!).min.toArray()).toEqual([975,900,800]);
    const [stem]=sweep({...defaults,mode:'stem',extra:20}).poses;
    expect(stem!.size_mm).toEqual([590,240,240]);
    expect(poseBounds(stem!).max.toArray()).toEqual([1570,1120,1020]);
    expect(sweep({...defaults,mode:'extract'}).poses[0]!.center_mm[0]).toBe(1275);
    expect(sweep({...defaults,mode:'lift',axis:[0,0,1]}).poses[0]!.center_mm[2]).toBe(1175);
  });
  it('手柄与门板覆盖起始角、中间角和反向终点，门板从铰链底端起',()=>{
    const result=sweep({...defaults,mode:'cabinet',axis:[0,0,1],angle:-90});
    expect(result.poses).toHaveLength(31);
    expect(result.sampled).toBe(true);
    expect(result.labels.at(-1)).toBe('-90°');
    expect(result.poses[0]!.center_mm[2]).toBe(950);
    expect(result.poses[15]!.center_mm).not.toEqual(result.poses[0]!.center_mm);
    expect(sweep({...defaults,mode:'handle'}).poses[0]!.center_mm[0]).toBe(1000);
  });
  it('排除自身，保留最近障碍物与设计米坐标。旧服务不签发完整结论',()=>{
    const {poses}=sweep(defaults);
    const result=screen(poses,[candidate('1_3',[1000,900,800],[1300,1000,900]),candidate('1_4',[1045,800,600],[1400,1200,1300])],90,new Set(['1_3']),false);
    expect(result.hits).toHaveLength(1);
    expect(result.complete).toBe(false);
    expect(result.hits[0]?.distance_mm).toBe(20);
    const record = accessRecord(result,result.hits[0]!,poses,'手轮');
    expect(record.source).toBe('access-envelope');
    expect('labelAnchor' in record.layout && record.layout.labelAnchor[0]).toBeCloseTo(1.045, 6);
  });
  it('拒绝非有限值、垂直路径、重复点和零方向',()=>{
    for(const plan of [{...defaults,axis:[0,0,0]},{...defaults,angle:NaN},{...defaults,mode:'path',path:[[0,0,0],[0,0,55]]},
      {...defaults,mode:'path',path:[[1,2,3],[1,2,3]]},{...defaults,width:0}]) expect(()=>sweep(plan as Plan)).toThrow();
  });
  it('通道包含转弯并识别左右两侧同时缩窄及上部横梁',()=>{
    const {poses}=sweep({...defaults,mode:'path',width:1000,height:2200});
    expect(poses).toHaveLength(3);
    const rows=pathSpace(poses,[candidate('1_2',[100,-500,0],[400,-300,2150]),
      candidate('1_3',[250,200,100],[500,600,1100]),candidate('1_4',[700,-200,1850],[800,210,2350])]);
    expect(rows[0]!.height).toBe(1850);
    expect(rows[1]!.width).toBe(1000);
    expect(pathSpace(poses,[candidate('1_2',[100,-500,0],[400,-300,2150]),candidate('1_3',[250,200,100],[500,600,1100])])[0]!.width).toBe(500);
  });
  it('拒绝迟到的姿态、伪造距离、已排除构件或错误覆盖',()=>{
    const hit={refno:'1_3',noun:'WALL',pose:0,distance_mm:5,intersects:false,source_point_mm:[1,2,3] as [number,number,number],target_point_mm:[1,2,8] as [number,number,number],model_sesno:2};
    const data={method:'mesh-poses' as const,unit:'mm' as const,skipped:0,checked:1,truncated:false,complete:true,hits:[hit]};
    expect(checkedOutcome(data,1,10,new Set())).toEqual(data);
    expect(()=>checkedOutcome(data,1,10,new Set(['1_3']))).toThrow();
    expect(()=>checkedOutcome({...data,skipped:1},1,10,new Set())).toThrow();
    expect(()=>checkedOutcome({...data,hits:[{...hit,pose:1}]},1,10,new Set())).toThrow();
    expect(()=>checkedOutcome({...data,hits:[{...hit,distance_mm:9}]},1,10,new Set())).toThrow();
  });
});
