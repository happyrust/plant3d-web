import {expect,it} from 'vitest';

import {Vector3} from 'three';

import {sharedOpening} from './sharedOpening';

import type {Tube} from './insulation';

it('同一凸孔的两根管按墙内轴线计算，孔外、盲端和错向都排除',()=>{
  const hole={od:100,entry:[0,0,0],exit:[100,0,0],boundary:[0,100].flatMap(x=>[[x,-300,-300],[x,300,-300],[x,300,300],[x,-300,300]])};
  const tube={radius:25,insulation:{mm:10},start:new Vector3(-100,200,0),end:new Vector3(200,200,0)} as Tube;
  expect(sharedOpening(hole,tube,20)).toMatchObject({bare:125,gap:95});
  expect(sharedOpening(hole,{...tube,end:new Vector3(50,200,0)},0)).toBeUndefined();
  expect(sharedOpening(hole,{...tube,start:new Vector3(-100,400,0),end:new Vector3(200,400,0)},0)).toBeUndefined();
});
