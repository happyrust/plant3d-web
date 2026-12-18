import { describe, expect, it } from 'vitest';

import { DEFAULT_DIMENSION_FORMAT } from '../format';
import { createTestFont, createTestProjector } from '../testUtils';
import { SOLVESPACE_DIMENSION_THEME } from '../theme';
import { layoutViewport } from '../viewport/layoutViewport';

import type { ExplicitLayoutInput } from '../types';

describe('支架同链显隐', () => {
  it('主链优先，选中被收纳的次链恢复所有段，取消后回到原布局', () => {
    const piece = (id:string,key:string,x:number):ExplicitLayoutInput=>({
      id, role:'external', formattedLabel:'A', labelPinned:true, labelAnchor:[x,0,0],
      lines:[], arrowLines:[],supportChain:{key,priority:key==='main'?1:0},
    });
    const inputs = [piece('a','sub',0),piece('b','sub',1),piece('c','main',0)];
    const draw = (picked?:string)=>layoutViewport(inputs,{projector:createTestProjector(),font:createTestFont(),
      format:DEFAULT_DIMENSION_FORMAT,theme:SOLVESPACE_DIMENSION_THEME},
    picked?new Map([[picked,'selected']]):new Map()).layouts.map(row=>row.derived.lodHidden);
    expect(draw()).toEqual(['overlap','overlap',undefined]);
    expect(draw('b')).toEqual([undefined,undefined,'overlap']);
    expect(draw()).toEqual(['overlap','overlap',undefined]);
  });
});
