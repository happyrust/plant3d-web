import { beforeEach, expect, it, vi } from 'vitest';

import { checkExtensions, type VerifiedPeer } from './sleeveExtension';

const read=vi.hoisted(()=>vi.fn());
vi.mock('./insulatedPairs',()=>({meshReading:read,refKey:(x:string)=>x}));
const peer:VerifiedPeer={id:'1_2',session:74,sleeve:{id:'s',fit:'2_3',segment:'s',fitSession:722,
  center:[0,0,0],length:1600,pipeOd:9.53,sleeveId:150,
  wallInterval:{low:-650,high:650,entry:[-650,0,0],exit:[650,0,0],axis:[1,0,0]}}};
const row=(a:string,b:string)=>({source:a,target:b,gapMm:30,from:[0.78,0,0],to:[0.78,0.03,0],
  mesh:{source:a,target:b,sourceSession:74,targetSession:b==='2_3'?722:74},evidence:'测试网格'});
beforeEach(()=>{read.mockReset().mockImplementation(async (a,b)=>row(a,b));});
it('检查两支管及套管三对网格，按侧扣减且重复段不重复计数',async()=>{
  const batch=await checkExtensions('1_1',74,[peer,peer],'manual','10',new AbortController().signal);
  expect(batch.rows.map(r=>r.gapMm)).toEqual([10,20,20]);
  expect(batch.rows.every(r=>r.trial)).toBe(true);
  expect(batch.rows[1]?.label).toContain('正向外伸段');
  expect(batch.rows[0]?.label).toContain('共孔之外');
  expect(read).toHaveBeenCalledTimes(3);
});
it('不推算未知管件厚度，错版、相交和超界测点分别提示',async()=>{
  read.mockResolvedValueOnce({...row('1_1','2_3'),to:[0.84,0,0]}).mockRejectedValueOnce(new Error('实体相交'));
  const a=await checkExtensions('1_1',74,[peer],'auto','',new AbortController().signal);
  expect(a.notes).toHaveLength(2);
  expect(a.rows[0]?.gapMm).toBe(30);
  expect(a.rows[0]?.evidence).toContain('无法从直管推断');
  const b=await checkExtensions('1_1',73,[peer],'bare','',new AbortController().signal);
  expect(b.rows).toHaveLength(1);
  expect(b.notes).toHaveLength(2);
});
