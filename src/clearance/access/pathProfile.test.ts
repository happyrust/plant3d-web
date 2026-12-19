import {expect,it} from 'vitest';

import {Triangle,Vector3} from 'three';

import {sectionAt,walkingFrame} from './sectionGeometry';

import type {Pose} from './envelopes';

const box:Pose={shape:'box',axis:[1,0,0],up:[0,0,1],center_mm:[2500,0,1100],size_mm:[5000,1000,2200]};
it('截面求交在两个不同里程识别侧挡与上部限制，忽略标高以下的面',()=>{
  const faces=[
    {ref:'a',tri:new Triangle(new Vector3(0,-500,0),new Vector3(1500,-500,0),new Vector3(750,-200,2000))},
    {ref:'b',tri:new Triangle(new Vector3(3500,-500,1600),new Vector3(4100,-500,1600),new Vector3(3800,500,1600))},
    {ref:'floor',tri:new Triangle(new Vector3(0,-500,0),new Vector3(5000,-500,0),new Vector3(2500,500,0))},
  ];
  expect(sectionAt(box,faces,750)).toMatchObject({width:700,height:2200,left:'a'});
  expect(sectionAt(box,faces,3800)).toMatchObject({height:1600,above:'b',ceiling:[3800,0,1600]});
  expect(()=>sectionAt(box,faces,5001)).toThrow();
});

it('坡道按行走里程和竖直净高还原截面',()=>{
  const length=Math.hypot(4000,1000),c=4000/length,s=1000/length;
  const ramp:Pose={...box,axis:[c,0,s],center_mm:[2000,0,1600],size_mm:[length+2200*s,1000,2200*c]};
  expect(walkingFrame(ramp).length).toBeCloseTo(length);
  const sample=sectionAt(ramp,[],length/2);
  expect(sample.point[2]).toBeCloseTo(500);
  expect(sample.ceiling[2]).toBeCloseTo(2700);
});
