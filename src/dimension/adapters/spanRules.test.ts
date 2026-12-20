import {expect,it} from 'vitest';

import {parseSpanTable,spanLimit} from './spanRules';

it('逐跨度按外径与工况筛选，未知、重叠、跨版不判定',()=>{
  const table=parseSpanTable('A,钢,水,常温,50,100,3000\nA,钢,水,常温,101,200,4000');
  const input={material:'钢',medium:'水',condition:'常温'};
  expect(spanLimit(table,input,[50,100])?.maxSpan).toBe(3000);
  expect(spanLimit(table,input,[120,80])?.maxSpan).toBe(3000);
  expect(spanLimit(table,input,[undefined])).toBeUndefined();
  expect(spanLimit(table,{...input,medium:'油'},[60])).toBeUndefined();
  expect(spanLimit([...table,table[0]!],input,[60])).toBeUndefined();
  expect(spanLimit([table[0]!,{...table[1]!,revision:'B'}],input,[80,120])).toBeUndefined();
  expect(()=>parseSpanTable('A,钢,水,常温,101,80,4000')).toThrow();
});
