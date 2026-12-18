import { lerp3 } from '../vec';

import { intervalInQuad } from './inkQuad';

import type { ViewportProjector } from '../projector';
import type { ExplicitDimension3dInput, Vec2, Vec3 } from '../types';

export const MIN_PIPE_SPAN_PX = 20;

export type PipeProjection = {
  a: Vec2; b: Vec2; start: Vec3; end: Vec3;
  chainId?: string; chainSeq?: number;
  at: Vec3; span: number; cutStart: boolean; cutEnd: boolean;
};

/** Clip depth before the perspective divide, then measure only the visible run in CSS pixels. */
export function projectPipeSegment(d: Pick<ExplicitDimension3dInput, 'from' | 'to'>, p: ViewportProjector): PipeProjection | undefined {
  let start = d.from, end = d.to;
  let a = p.project(start), b = p.project(end);
  const behindStart = !(Math.abs(a.depth) <= 1), behindEnd = !(Math.abs(b.depth) <= 1);
  if (behindStart || behindEnd) {
    const depths = p.clipDepth ? p.clipDepth(start, end) : clipDepth(a.depth, b.depth, 1, 1);
    if (!depths) return;
    if (behindStart) start = lerp3(d.from, d.to, depths[0]);
    if (behindEnd) end = lerp3(d.from, d.to, depths[1]);
    a = p.project(start);
    b = p.project(end);
  }
  if (!Number.isFinite(a.x + a.y + b.x + b.y)) return;
  const w = p.widthCssPx, h = p.heightCssPx;
  const from: Vec2 = [a.x, a.y], to: Vec2 = [b.x, b.y];
  const interval = intervalInQuad({ from, to }, [[0, 0], [w, 0], [w, h], [0, h]], 0);
  if (!interval) return;
  const [lo, hi] = interval;
  const cutStart = lo > 0 || behindStart;
  const cutEnd = hi < 1 || behindEnd;
  const point = (t: number): Vec2 => [a.x + t * (b.x - a.x), a.y + t * (b.y - a.y)];
  const span = Math.hypot(a.x - b.x, a.y - b.y) * (hi - lo);
  const mid = (lo + hi) / 2;
  const anchor = (t: number) => {
    const [x, y] = point(t);
    return p.unproject({ x, y, depth: a.depth + t * (b.depth - a.depth) });
  };
  const at = behindStart || behindEnd
    ? anchor(mid)
    : lerp3(start, end, 0.5);
  // Keep genuine endpoints as anchors when only the screen rectangle clips a line.
  // At the near plane use a visible 3D anchor to avoid very large pixel offsets.
  if (behindStart) start = anchor(lo);
  if (behindEnd) end = anchor(hi);
  return { a: point(lo), b: point(hi), start, end, span, at, cutStart, cutEnd };
}

/** Solve -w <= z <= w for the original segment parameter, including a crossing of the camera plane. */
export function clipDepth(za: number, zb: number, wa: number, wb: number): [number, number] | null {
  let lo = 0, hi = 1;
  for (const sign of [-1, 1]) {
    const a = wa + sign * za, b = wb + sign * zb;
    if (a < 0 && b < 0) return null;
    if (a < 0) lo = Math.max(lo, a / (a - b));
    if (b < 0) hi = Math.min(hi, a / (a - b));
  }
  if (!(hi > lo)) return null;
  // Stay just inside the clip planes so rounding cannot clip the marker again.
  const inset = (hi - lo) * 1e-7;
  return [lo > 0 ? lo + inset : 0, hi < 1 ? hi - inset : 1];
}
