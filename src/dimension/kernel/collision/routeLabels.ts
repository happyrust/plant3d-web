import { moveLabel } from './resolveLabelCollisions';

import type { LayoutResult, ScreenRect, Vec2 } from '../types';

export type RoutePriority = { rank: number; distance: number };
export type RouteLabels = {
  targets: ReadonlyMap<string, RoutePriority>;
  offsets: Map<string, Vec2>;
  folded: Set<string>;
};
function intersects(a: ScreenRect, b: ScreenRect) {
  return a.x < b.x + b.width + 5 && b.x < a.x + a.width + 5
    && a.y < b.y + b.height + 5 && b.y < a.y + a.height + 5;
}
function finite(b: ScreenRect) {
  return [b.x, b.y, b.width, b.height].every(Number.isFinite) && b.width > 0 && b.height > 0;
}
// Use the actual screen-space ink rectangle and the arrow tips, in CSS pixels.
export function placeRouteLabels(layouts: readonly LayoutResult[], viewport: ScreenRect,
  options?: RouteLabels, overlays: readonly ScreenRect[] = [],
  interactions?: ReadonlyMap<string, string>): readonly LayoutResult[] {
  if (!options) return layouts;
  const { targets, offsets, folded } = options;
  folded.clear();
  const result = layouts.slice();
  const occupied = overlays.filter(finite);
  const arrows: ScreenRect[] = [];
  const strokes: {from: Vec2; to: Vec2}[] = [];
  const todo: { i: number; p: RoutePriority }[] = [];
  for (const [i, l] of layouts.entries()) {
    const original = targets.get(l.dimensionId);
    const picked = interactions?.get(l.dimensionId);
    const p = original && (picked === 'selected' || picked === 'hovered') ? { ...original, rank: 0 } : original;
    if (p && l.primitives.length && finite(l.labelBounds)) todo.push({ i, p });
    if (!p && l.derived.formattedLabel && finite(l.labelBounds)) occupied.push(l.labelBounds);
    for (const line of l.primitives) {
      if (line.kind !== 'line') continue;
      if (line.part !== 'arrow') {
        if (line.part === 'dimension' || line.part === 'extension') strokes.push(line);
        continue;
      }
      const [x, y] = line.from;
      const [u, v] = line.to;
      arrows.push({ x: Math.min(x,u), y: Math.min(y,v), width: Math.abs(u-x)+1, height: Math.abs(v-y)+1 });
    }
  }
  const cuts = (b: ScreenRect) => strokes.some(({from:[x,y], to:[u,v]}) => {
    if (Math.max(x,u)<b.x || Math.min(x,u)>b.x+b.width || Math.max(y,v)<b.y || Math.min(y,v)>b.y+b.height) return false;
    const a=(u-x)*(b.y-y)-(v-y)*(b.x-x);
    const h=(u-x)*b.height, w=(v-y)*b.width;
    return Math.min(a,a+h,a-w,a+h-w)<=0 && Math.max(a,a+h,a-w,a+h-w)>=0;
  });
  todo.sort((a,b) => a.p.rank-b.p.rank || a.p.distance-b.p.distance
    || layouts[a.i]!.dimensionId.localeCompare(layouts[b.i]!.dimensionId));
  for (const {i,p} of todo) {
    const l = layouts[i]!;
    const box = l.labelBounds;
    if (!intersects(box,viewport) && p.rank !== 0) {
      folded.add(l.dimensionId);
      result[i] = { ...l, primitives: [], scenePrimitives: [], hitRegions: [],
        labelBounds: { x: 0, y: 0, width: 0, height: 0 }, derived: { ...l.derived, formattedLabel: '' } };
      continue;
    }
    const valid = (dx: number,dy: number) => {
      const b = {...box, x:box.x+dx, y:box.y+dy};
      return b.x >= 5 && b.y >= 5 && b.x + b.width <= viewport.width-5 && b.y + b.height <= viewport.height-5
        && !occupied.some(o=>intersects(b,o)) && !arrows.some(o=>intersects(b,o)) && !cuts(b);
    };
    const old = offsets.get(l.dimensionId);
    let best: Vec2 | undefined = old && valid(...old) ? old : undefined;
    if (!best && valid(0,0)) best = [0,0];
    const glyph = l.primitives.find(g=>g.kind==='glyph-run');
    const a = glyph?.kind==='glyph-run' ? glyph.rotationRad ?? 0 : 0;
    const dx = Math.cos(a), dy = Math.sin(a);
    const limit = p.rank <= 1 ? 12 : 6;
    for (let v=1; !best && v<=limit; ++v) {
      const t = v*22;
      const candidates:Vec2[]=[[dx*t,dy*t],[-dx*t,-dy*t],[-dy*t,dx*t],[dy*t,-dx*t],
        [0,-t],[0,t],[t,0],[-t,0],[t,t],[-t,-t],[t,-t],[-t,t]];
      best = candidates.find(o=>valid(...o));
    }
    if (!best && p.rank===0) {
      for(let y=8; !best && y+box.height<viewport.height;y+=16) {
        for(let x=8; x+box.width<viewport.width;x+=24) {
          if (valid(x-box.x,y-box.y)) { best=[x-box.x,y-box.y]; break; }
        }
      }
    }
    if (!best) {
      folded.add(l.dimensionId);
      result[i]={ ...l, primitives:[], scenePrimitives:[],hitRegions:[],
        labelBounds:{x:0,y:0,width:0,height:0}, derived:{...l.derived,formattedLabel:''} };
      continue;
    }
    offsets.set(l.dimensionId,best);
    const placed = best[0] || best[1] ? moveLabel(l,best) : l;
    result[i] = placed;
    occupied.push(placed.labelBounds);
  }
  return result;
}
