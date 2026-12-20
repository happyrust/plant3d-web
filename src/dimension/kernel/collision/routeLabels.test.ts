import { describe, expect, it } from 'vitest';

import { placeRouteLabels, type RouteLabels } from './routeLabels';

import type { LayoutResult } from '../types';

function layout(id: string, x: number, y: number): LayoutResult {
  const box = { x, y, width: 108, height: 19 };
  return {
    dimensionId: id, scenePrimitives: [], labelBounds: box,
    labelPinned: true, derived: { formattedLabel: id },
    primitives: [{ kind: 'line', part: 'arrow', from: [x+4,y+6], to: [x+8,y+2], styleRole: 'normal' }],
    hitRegions: [{ kind: 'rect', part: 'label', rect: box }],
  };
}
describe('沿线净距屏幕排版', () => {
  it.each([100, 200, 500])('%i 条拥挤标注保留优先项，折叠项可追踪', count => {
    const rows = Array.from({ length: count }, (_, i) => layout('r' + i, 170, 125));
    const options: RouteLabels = { targets: new Map(rows.map((r, i) =>
      [r.dimensionId, { rank: i === count - 1 ? 0 : 3, distance: i }])), folded: new Set(), offsets: new Map() };
    const hud = { x: 0, y: 0, width: 125, height: 145 };
    for (const size of [[425,300], [1200,710], [300,200]]) {
      const viewport = { x:0, y:0, width:size[0]!,height:size[1]! };
      const result = placeRouteLabels(rows,viewport,options,[hud]);
      const visible = result.filter(v=>v.primitives.length);
      expect(visible.some(x=>x.dimensionId === 'r'+(count-1))).toBe(true);
      expect(options.folded.size).toBeGreaterThan(0);
      expect(visible.length + options.folded.size).toBe(count);
      const used=[hud];
      for (const v of visible) {
        const b=v.labelBounds;
        expect(used.every(o=>b.x>=o.x+o.width || b.y>=o.y+o.height || b.x+b.width<=o.x || b.y+b.height<=o.y)).toBe(true);
        expect(174>b.x && 174<b.x+b.width && 131>b.y && 131<b.y+b.height).toBe(false);
        used.push(b);
      }
      for(const v of result.filter(x=>options.folded.has(x.dimensionId))) expect(v.hitRegions).toEqual([]);
      expect(placeRouteLabels(rows,viewport,options,[hud]).map(x=>x.labelBounds)).toEqual(result.map(x=>x.labelBounds));
    }
  });
  it('普通尺寸不参与沿线折叠',()=>{
    const origin=[layout('manual',4,40)];
    expect(placeRouteLabels(origin,{ x:0,y:0,width:320,height:240 })).toBe(origin);
  });
});
