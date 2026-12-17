import {
  polygonBounds, rectPolygonOverlapArea, segmentLengthInsideRect, segmentsCross, type ScreenSegment,
} from '../geometry/obstacleGeometry';
import { expandRect, rectsOverlap } from '../geometry/screenGeometry';

import { onScreen, scanViewport } from './shared/pipeGeometry';
import { tagPlacementOrder, type PlannedTag, type TagObstacles } from './tagBillboard';

import type { pipeObstacles } from './pipeObstacles';
import type { LayoutResult, ScreenLine, ScreenRect, Vec2 } from '../types';

type Grid = ReturnType<typeof pipeObstacles>;
const centre = (box: ScreenRect): Vec2 => [box.x + box.width / 2, box.y + box.height / 2];
const leader = (item: LayoutResult) => item.primitives.find(
  (p): p is ScreenLine => p.kind === 'line' && p.part === 'leader',
);

/** Recheck only the tags actually drawn, after the angle and skew notes
 * have moved. Never trade a clear model or reading for a shorter leader. */
export function refitPipeTags(
  tags: readonly PlannedTag[], grid: Grid, viewport: ScreenRect, obstacles: TagObstacles, finish = false,
) {
  const { layouts, replace, conflicts, crossesLabel, pad, blockedBody, blockedLeader } = grid;
  const ordered = tagPlacementOrder(tags.filter(({ index, plan }) => {
    const layout = layouts[index]!;
    return plan.pipeLeader && plan.onScreen && layout.derived.tag && rectsOverlap(layout.labelBounds, viewport);
  }));
  if (!ordered.length) return;
  const polygons = (obstacles.polygons ?? []).map(polygon => ({ polygon, bounds: polygonBounds(polygon) }));
  // Every intersection has non-negative area. A candidate already
  // over budget cannot win, even in a dense bundle of overlapping boxes.
  function covered(box: ScreenRect, limit = Infinity, nearby = polygons) {
    let area = 0;
    for (const { polygon, bounds } of nearby) {
      if (!rectsOverlap(bounds, box)) continue;
      area += rectPolygonOverlapArea(box, polygon);
      if (area > limit) break;
    }
    return area;
  }
  const outside = (box: ScreenRect) => !onScreen(box, viewport) || obstacles.overlays?.some(o => rectsOverlap(o, box));
  const blocked = (layout: LayoutResult, ignore: Set<LayoutResult>) =>
    conflicts(layout, ignore, 'residual').size || crossesLabel(layout, ignore, pad, 'owner', 0).size;
  const leaders = new Map<number, ScreenSegment>();
  const track = (index: number, item: LayoutResult) => {
    const line = leader(item);
    if (line) leaders.set(index, line);
    else leaders.delete(index);
  };
  for (const { index } of ordered) track(index, layouts[index]!);

  function crossings(index: number, line: ScreenSegment, partner?: number) {
    let count = 0;
    for (const [other, segment] of leaders) {
      if (other !== index && other !== partner && segmentsCross(line, segment)) count++;
    }
    return count;
  }

  // Minimise crossings without changing a target or covering any more
  // of the model. A long nameplate can often stay where it is by using
  // a different point on its straight edge, away from rounded corners.
  function reconnect({ index, plan }: PlannedTag) {
    const item = layouts[index]!;
    const original = leaders.get(index);
    const { pipeEdges, pipeAt, pipeLeaderAt } = plan;
    if (!original || !pipeEdges || !pipeAt || !pipeLeaderAt) return;
    let count = crossings(index, original);
    if (!count) return;
    const ignore = new Set([item]);
    const box = item.labelBounds;
    const body = item.derived.tag!.body;
    const limit = covered(box);
    const { from, to } = original;
    let cost = Infinity;
    let best: LayoutResult | undefined;
    const tryAt = (dx: number, dy: number) => {
      const distance = Math.hypot(dx, dy);
      if (!count && distance >= cost) return;
      const bounds = { ...box, x: box.x + dx, y: box.y + dy };
      const moved = { ...body, x: body.x + dx, y: body.y + dy };
      if (distance && (outside(bounds) || blockedBody(moved, item, ignore)
        || covered(bounds, limit) > limit)) return;
      const point = centre(bounds);
      const test = (edge: Vec2) => {
        const ray = { from, to: edge };
        const change = distance + Math.hypot(to[0] - edge[0], to[1] - edge[1]);
        if (!count && change >= cost) return;
        const next = crossings(index, ray);
        if (next > count || (next === count && (!best || change >= cost)) || blockedLeader(ray, ignore)) return;
        const candidate = pipeAt(point, edge);
        if (blocked(candidate, ignore)) return;
        count = next;
        cost = change;
        best = candidate;
      };
      const direct = pipeLeaderAt(point);
      if (!direct) return;
      if (distance) test(direct.to);
      for (const edge of pipeEdges(moved)) {
        const ux = edge.to[0] - edge.from[0], uy = edge.to[1] - edge.from[1];
        const steps = Math.max(1, Math.min(24, Math.ceil(Math.hypot(ux, uy) / pad)));
        for (let i = 0; i <= steps; i++) test([edge.from[0] + ux * i / steps, edge.from[1] + uy * i / steps]);
      }
    };
    tryAt(0, 0);
    // Sample nearby positions first, in 16 directions and up to one body width.
    const stepPx = Math.max(1, pad);
    for (let d = stepPx; d < Math.max(body.width, body.height, 48) && d < 120; d += stepPx) {
      if (!count && d >= cost) break;
      for (let i = 0; i < 16; i++) tryAt(Math.cos(Math.PI * i / 8) * d, Math.sin(Math.PI * i / 8) * d);
    }
    if (count) {
      const step = Math.max(Math.min(body.width, body.height) / 3, Math.max(viewport.width, viewport.height) / 56);
      scanViewport(viewport, box, step, (x, y) => tryAt(x - box.x, y - box.y));
    }
    if (best) {
      replace(index, best);
      track(index, best);
    }
  }

  const unresolved = new Set<number>();
  for (const { index, plan } of ordered) {
    const initial = layouts[index]!;
    const current = initial.derived.tag!.candidate;
    const ignore = new Set([initial]);
    const inset = (initial.labelBounds.width - initial.derived.tag!.body.width) / 2;
    const original = leaders.get(index);
    const needsSpace = blocked(initial, ignore);
    let count = needsSpace ? Infinity : original ? crossings(index, original) : 0;
    if (!count) continue;
    // A bounding volume may include empty space. Only a blocked reading
    // takes priority over the original amount of model clearance.
    const nearby = polygons.filter(p => rectsOverlap(p.bounds, plan.envelope));
    const maxArea = needsSpace ? Infinity : covered(initial.labelBounds);
    let best: number | undefined;
    let area = Infinity;
    let length = Infinity;
    for (let i = 0; i < plan.onScreen; i++) {
      if (i === current) continue;
      if (plan.blockedFallback === 'first-ring' && plan.rings[i] !== plan.rings[current]) continue;
      const box = plan.candidates[i]!;
      if (outside(box)) continue;
      const line = plan.pipeLeader?.(i);
      if (!line && original) continue;
      const next = line ? crossings(index, line) : 0;
      if (next > count || (best === undefined && !needsSpace && next === count)) continue;
      if (blockedBody(expandRect(box, -inset), initial, ignore)) continue;
      const occupied = covered(box, next === count ? area : maxArea, nearby);
      const distance = line ? Math.hypot(line.from[0] - line.to[0], line.from[1] - line.to[1]) : 0;
      if (occupied > maxArea || (next === count && (occupied > area
        || (occupied === area && distance >= length)))) continue;
      if (line && blockedLeader(line, ignore)) continue;
      best = i;
      area = occupied;
      length = distance;
      count = next;
    }
    if (best !== undefined) {
      const item = plan.materialize(best);
      if (blocked(item, ignore)) {
        if (needsSpace) unresolved.add(index);
        continue;
      }
      replace(index, item);
      track(index, item);
    } else if (needsSpace) unresolved.add(index);
  }

  // Two full cards can occupy each other's only clear slot. Exchange their
  // centres atomically, checking both actual sizes and every other leader.
  function exchange(a: PlannedTag, b: PlannedTag, u: ScreenSegment, v: ScreenSegment) {
    if (!a.plan.pipeAt || !b.plan.pipeAt) return false;
    const left = layouts[a.index]!, right = layouts[b.index]!;
    const x = a.plan.pipeAt(centre(right.labelBounds));
    const y = b.plan.pipeAt(centre(left.labelBounds));
    const l = leader(x), r = leader(y);
    if (!l || !r || segmentsCross(l, r) || outside(x.labelBounds) || outside(y.labelBounds)
      || rectsOverlap(x.labelBounds, y.labelBounds)
      || segmentLengthInsideRect(l, y.labelBounds) || segmentLengthInsideRect(r, x.labelBounds)) return false;
    const others = (line: ScreenSegment) => crossings(a.index, line, b.index);
    const ignore = new Set([left, right]);
    if (others(l) + others(r) > others(u) + others(v) || blocked(x, ignore) || blocked(y, ignore)
      || covered(x.labelBounds) + covered(y.labelBounds) > covered(left.labelBounds) + covered(right.labelBounds)) return false;
    replace(a.index, x);
    replace(b.index, y);
    leaders.set(a.index, l);
    leaders.set(b.index, r);
    return true;
  }

  for (const a of ordered) {
    const { index, plan } = a;
    const line = leaders.get(index);
    if (!plan.pipeAt || !plan.pipeLeaderAt) continue;
    const initial = layouts[index]!;
    const ignore = new Set([initial]);
    const crossed = line && crossings(index, line);
    const obstructed = unresolved.has(index) && blocked(initial, ignore);
    if (!crossed && !obstructed) continue;
    if (line && crossed && ordered.some(b => {
      const other = leaders.get(b.index);
      return other && segmentsCross(line, other) && exchange(a, b, line, other);
    })) continue;
    // Prefer nearby slots. When all are occupied, search between rings
    // and along the viewport edges. An intersection costs less than a
    // hidden reading. A clear tag may only move to reduce crossings.
    const limit = obstructed ? Infinity : covered(initial.labelBounds);
    const { width, height } = initial.labelBounds;
    const margin = width - initial.derived.tag!.body.width;
    let best: Vec2 | undefined;
    let count = obstructed ? Infinity : crossed!;
    let area = Infinity;
    let length = Infinity;
    const consider = (x: number, y: number) => {
      const box = { x, y, width, height };
      if (outside(box)) return;
      const point = centre(box);
      const ray = plan.pipeLeaderAt!(point);
      if (!ray) return;
      const next = crossings(index, ray);
      if (next > count || (next === count && !best)) return;
      const distance = Math.hypot(ray.from[0] - ray.to[0], ray.from[1] - ray.to[1]);
      if (next === count && !area && distance >= length) return;
      if (blockedBody(expandRect(box, -margin / 2), initial, ignore)) return;
      const occupied = covered(box, next === count ? area : limit);
      if (occupied > limit || (next === count && (occupied > area
        || (occupied === area && distance >= length)))) return;
      if (blockedLeader(ray, ignore)) return;
      best = point;
      count = next;
      length = distance;
      area = occupied;
    };
    for (let i = 0; i < plan.onScreen && count; i++) {
      const { x, y } = plan.candidates[i]!;
      consider(x + width + margin, y);
      consider(x - width - margin, y);
      consider(x, y + height + margin);
      consider(x, y - height - margin);
    }
    if (count && line) {
      // A tight bundle may leave only a narrow exit from the target.
      // Move along this ray before trying other directions.
      const [x, y] = centre(initial.labelBounds);
      const dx = x - line.from[0], dy = y - line.from[1];
      const lengthPx = Math.hypot(dx, dy);
      const step = Math.max(1, margin / 2);
      for (let d = step; d < Math.max(width, height); d += step) {
        for (const sign of [1, -1]) {
          const k = sign * d / lengthPx;
          consider(initial.labelBounds.x + k * dx, initial.labelBounds.y + k * dy);
        }
      }
    }
    if (count) {
      const dx = viewport.width - width, dy = viewport.height - height;
      const { x, y } = initial.labelBounds;
      consider(viewport.x, y);
      consider(viewport.x + dx, y);
      consider(x, viewport.y);
      consider(x, viewport.y + dy);
      const step = Math.max(Math.min(width, height) / 3, Math.max(dx, dy) / 64);
      scanViewport(viewport, initial.labelBounds, step, consider);
    }
    if (best) {
      const item = plan.pipeAt(best);
      if (blocked(item, ignore)) continue;
      replace(index, item);
      track(index, item);
    }
  }
  if (finish) for (const a of ordered) reconnect(a);
}
