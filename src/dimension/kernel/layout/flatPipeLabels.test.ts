import { describe, expect, it } from 'vitest';

import { DEFAULT_DIMENSION_FORMAT } from '../format';
import { createTestFont, createTestProjector } from '../testUtils';
import { SOLVESPACE_DIMENSION_THEME } from '../theme';
import { layoutViewport } from '../viewport/layoutViewport';

import type { ExplicitLayoutInput } from '../types';

function label(id: string, key: string, x: number, rank: number): ExplicitLayoutInput {
  return { id, role: 'external', formattedLabel: 'A', labelPinned: true, labelAnchor: [x, 0, 0],
    lines: [], arrowLines: [], flatPipe: { key, rank } };
}

const render = (rows: ExplicitLayoutInput[], selected?: string) =>
  layoutViewport(rows, { projector: createTestProjector(), font: createTestFont(),
    format: DEFAULT_DIMENSION_FORMAT, theme: SOLVESPACE_DIMENSION_THEME },
  selected ? new Map([[selected,'selected']]) : new Map()).layouts;

describe('管道原位分级', () => {
  it('主尺寸优先，焊口号和焊点成组恢复，取消后可复现原视图', () => {
    const items = [label('weld', 'joint', 1, 2), label('number', 'joint', 0, 2), label('dim', 'dim', 0, 5)];
    const base = render(items);
    expect(base.map(row => row.derived.lodHidden)).toEqual(['overlap','overlap',undefined]);
    expect(base[0]!.hitRegions).toEqual([]);
    expect(base[1]!.scenePrimitives).toEqual([]);
    const focused = render(items, 'weld');
    expect(focused.map(row => row.derived.lodHidden)).toEqual([undefined,undefined,'overlap']);
    expect(focused[1]!.derived.formattedLabel).toBe('A');
    expect(render(items)).toEqual(base);
  });

  it('附加长度和主读数一并收纳，关闭时保留原图，其他专业不受影响', () => {
    const items = [label('main','main',0,5), label('small','small',0,3),
      label('plus','small',1,1), {...label('other','other',0,1),flatPipe:undefined}];
    expect(render(items).map(row=>row.derived.lodHidden)).toEqual([undefined,'overlap','overlap',undefined]);
    const all = render(items.map(item=>({...item,flatPipe:undefined})));
    expect(all.every(row=>row.primitives.length>0)).toBe(true);
    expect(all[0]!.labelBounds).toEqual(render(items)[0]!.labelBounds);
  });
});
