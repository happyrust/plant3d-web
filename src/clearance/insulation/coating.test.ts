import {expect,it} from 'vitest';

import {coatingReading} from './coating';

import type {InsulatedReading} from './insulation';

it('管件裸网格按两侧保温和伴热外凸下界试算，防止同一记录重复外扩',()=>{
  const raw:InsulatedReading={id:'p',source:'1_1',target:'1_2',from:[0,0,0],to:[0.15,0,0],gapMm:150,bareMm:null,
    trial:false,basis:'指定实体净距',label:'test',evidence:'mesh'};
  const values=['30','12','20','0'];
  const result=coatingReading(raw,values);
  expect(result).toMatchObject({trial:true,gapMm:88,bareMm:150,from:[0.042,0,0]});
  expect(result.to[0]).toBeCloseTo(0.13);
  expect(()=>coatingReading(result,values)).toThrow();
  expect(()=>coatingReading(raw,['0','-3','0','0'])).toThrow();
  expect(raw.from).toEqual([0,0,0]);
});
