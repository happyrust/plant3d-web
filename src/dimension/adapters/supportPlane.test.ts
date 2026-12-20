import { expect, it } from 'vitest';

import { Ray, Triangle, Vector3 } from 'three';

import { selectedSupportPlane } from './supportPlane';

import type { SupportPoint } from './supportClearance';

it('点选水平支承面只取吊点正下方有限面，不延伸远处横梁',()=>{
  const station={point:[0,0,100],attachment:'1_1',hanger:'1_2',tube:{start:{x:-500,y:0,z:100},end:{x:500,y:0,z:100},length_mm:1000,
    outside_diameter_mm:100,diameter_evidence:{source:'catalogue',catalogue_od_mm:100}}} as unknown as SupportPoint;
  const plate=(x:number,z:number)=>({key:'1_4',noun:'PANE',triangles:[
    new Triangle(new Vector3(x-100,-100,z),new Vector3(x+100,-100,z),new Vector3(x,100,z)),
  ]});
  const ray=(x:number)=>new Ray(new Vector3(x,0,300),new Vector3(0,0,-1));
  expect(selectedSupportPlane(ray(0),station,[plate(0,35)])).toMatchObject({value:15,target:'1_4',method:'trial'});
  expect(selectedSupportPlane(ray(200),station,[plate(200,35)])).toBeUndefined();
  expect(selectedSupportPlane(ray(0),station,[plate(0,110)])).toBeUndefined();
  expect(selectedSupportPlane(ray(0),station,[plate(0,50)])?.value).toBe(0);
});
