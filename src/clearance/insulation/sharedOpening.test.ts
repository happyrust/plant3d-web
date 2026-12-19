import {expect,it} from 'vitest';

import {Vector3} from 'three';

import {sharedOpening, sharedSleeve} from './sharedOpening';

import type {Tube} from './insulation';

it('同一凸孔的两根管按墙内轴线计算，孔外、盲端和错向都排除',()=>{
  const hole={od:100,entry:[0,0,0],exit:[100,0,0],boundary:[0,100].flatMap(x=>[[x,-300,-300],[x,300,-300],[x,300,300],[x,-300,300]])};
  const tube={radius:25,insulation:{mm:10},start:new Vector3(-100,200,0),end:new Vector3(200,200,0)} as Tube;
  expect(sharedOpening(hole,tube,20)).toMatchObject({bare:125,gap:95});
  expect(sharedOpening(hole,{...tube,end:new Vector3(50,200,0)},0)).toBeUndefined();
  expect(sharedOpening(hole,{...tube,start:new Vector3(-100,400,0),end:new Vector3(200,400,0)},0)).toBeUndefined();
});

it('共用套管把墙内轴段与全长分开，保温只扣一次', () => {
  const sleeve = {center:[0,0,0],length:1600,sleeveId:150,pipeOd:9.53,
    wallInterval:{axis:[1,0,0],low:-750,high:550,entry:[550,0,0],exit:[-750,0,0]}};
  const tube = {start:new Vector3(-810,30,0),end:new Vector3(600,30,0),radius:4.765,insulation:{mm:10}} as Tube;
  const partial = sharedSleeve(sleeve,tube,10);
  expect(partial?.bare).toBeCloseTo(20.47);
  expect(partial?.gap).toBeCloseTo(0.47);
  expect(partial?.full).toBe(false);
  expect(sharedSleeve(sleeve,{...tube,start:new Vector3(820,30,0),end:tube.start},11)?.full).toBe(true);
  expect(sharedSleeve(sleeve,{...tube,end:new Vector3(540,30,0)},0)).toBeUndefined();
  expect(sharedSleeve(sleeve,{...tube,end:new Vector3(810,140,0)},0)).toBeUndefined();
  expect(sharedSleeve({...sleeve,length:1100},tube,0)).toBeUndefined();
  expect(sharedSleeve({...sleeve,wallInterval:undefined},tube,0)).toBeUndefined();
});
