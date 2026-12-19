import { expect, it } from 'vitest';

import { reconcile, validCache, validList } from './favoriteCache';

const a = {id:'one',name:'甲',kind:'preview',params:'{}'};
const b = {...a,id:'two',kind:'workbench',name:'乙'};
it('断网时删除、另一设备新增、远端删除都按最近成功同步的快照处理', () => {
  const c = {...a,id:'local'};
  const updated = reconcile({revision:1,baseline:[a,b],items:[b,c],dirty:true},[a,{...b,id:'remote'}],2);
  expect(updated.items.map(x => x.id)).toEqual(['remote','local']);
  expect(updated.dirty).toBe(true);
  expect(reconcile(updated,updated.baseline!,2)).toBe(updated);
});
it('同一收藏并发修改才产生独立副本，不重复复制其他设备的记录', () => {
  const local = {revision:2,baseline:[a],items:[{...a,name:'我的版本'}],dirty:true};
  const result = reconcile(local,[{...a,name:'另一版本'}, b],3);
  expect(result.items.map(x => x.name)).toEqual(['另一版本','乙','我的版本（本机副本）']);
  expect(result.items[2]?.id).not.toBe(a.id);
  expect(reconcile({...result,dirty:false},[],4).items).toEqual([]);
  expect(() => reconcile(result,[],1)).toThrow();
});
it('拒绝无效版本、重复编号、错误视角和过大列表', () => {
  expect(validCache({revision:-1,items:[a],dirty:false})).toBe(false);
  expect(validList([a,a])).toBe(false);
  expect(validList([{...a,camera:[NaN]}])).toBe(false);
  expect(validList(Array.from({length:501},(_,i)=>({...a,id:String(i)})))).toBe(false);
});
