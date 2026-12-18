import { describe, it, expect } from 'vitest';

import { DEFAULT_DIMENSION_FORMAT } from '../format';
import { createTestFont, createTestProjector } from '../testUtils';
import { SOLVESPACE_DIMENSION_THEME } from '../theme';
import { layoutViewport } from '../viewport/layoutViewport';

import type { FloorLabel } from './architecturalLabels';
import type { ExplicitLayoutInput } from '../types';

function label(id: string, x: number, floorLabel?: FloorLabel): ExplicitLayoutInput {
  return { id, role: 'external', labelPinned: true, formattedLabel: 'A', lines: [],
    labelAnchor: [x,0,0], textHeightM: 0.07, arrowLines: [], floorLabel };
}

function render(inputs: ExplicitLayoutInput[], picked?: string, scale = 100) {
  return layoutViewport(inputs, { projector: createTestProjector(scale), font: createTestFont(),
    theme: SOLVESPACE_DIMENSION_THEME, format: DEFAULT_DIMENSION_FORMAT },
  picked ? new Map([[picked,'selected']]) : new Map());
}
describe('楼板视口分级', () => {
  it('房间号优先，标高数字、字母和圈同进同出，取消选择后恢复', () => {
    const point = 'floor:room:2:0';
    const level = { kind: 'level', point } as const;
    const rows = [label('down',0,level),label('up',0.7,level),label('circle',0.8,level),label('room',0,{kind:'room',point})];
    const before = render(rows);
    expect(before.layouts.map(row => row.derived.lodHidden)).toEqual(['overlap','overlap','overlap',undefined]);
    expect(before.layouts[0]!.hitRegions).toHaveLength(0);
    expect(before.layouts[1]!.scenePrimitives).toHaveLength(0);
    for (const id of ['room','down','up']) {
      const selected = render(rows,id);
      expect(selected.layouts.every(row => row.primitives.length > 0)).toBe(true);
    }
    expect(render(rows).layouts).toEqual(before.layouts);
  });
  it('房间号不按字面归并，局部预算不挤掉其它区，取消收纳提示后全部恢复', () => {
    const walls = [0,0.2,0.4,0.6,0.8,1.75].map((x,i)=>label('wall'+i,x,{kind:'wall'}));
    const inputs = [label('other',0),...walls];
    const batch = render(inputs);
    expect(batch.layouts[0]!.derived.lodHidden).toBeUndefined();
    expect(batch.layouts.at(-1)!.derived.lodHidden).toBeUndefined();
    expect(batch.layouts.filter(row=>row.derived.lodHidden==='dense-tag')).toHaveLength(1);
    expect(render(inputs.map(row=>({...row,floorLabel:undefined}))).layouts.every(row=>row.primitives.length)).toBe(true);
    expect(render(inputs,'wall4').layouts[5]!.primitives.length).toBeGreaterThan(0);
  });
  it('近景恢复标高，隐藏的墙名不参与点选', () => {
    const inputs = [label('wall',0,{kind:'wall'}),label('room',0,{kind:'room',point:'a'}),
      label('level',0.04,{kind:'level',point:'b'})];
    expect(render(inputs).layouts[0]!.hitRegions).toHaveLength(0);
    expect(render(inputs,undefined,900).layouts[2]!.primitives.length).toBeGreaterThan(0);
  });
});
