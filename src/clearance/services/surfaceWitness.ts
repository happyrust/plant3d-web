import type { BranNearestClearanceAabb } from '@/api/genModelSpatialApi';
import type { ModelBoundsResponse, SurfaceClearanceResponse } from '@/api/genModelV1Api';

import { genModelV1ModelBounds } from '@/api/genModelV1Api';
import { normalizeClearanceRefno } from '@/clearance/domain/clearanceRecord';

export class SurfaceWitnessError extends Error {}

export type ModelBox = Readonly<{ min: readonly number[]; max: readonly number[] }>;

function modelBox(bounds: ModelBoundsResponse | undefined, refno: string): ModelBox | null {
  if (!bounds || !bounds.refno || bounds.model_count === 0 || bounds.stale === true || bounds.scope !== 'subtree'
    || normalizeClearanceRefno(bounds.refno) !== normalizeClearanceRefno(refno)) return null;
  const { min_mm: min, max_mm: max } = bounds;
  if (![min, max].every(v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))
    || min.some((value, i) => value > max[i]!)) return null;
  return { min, max };
}

function checkPoint(point: { x: number; y: number; z: number }, box: ModelBox, tolerance: number) {
  if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 10 || !point || ![point.x, point.y, point.z].every(Number.isFinite)) {
    throw new SurfaceWitnessError('相交点或误差界无效，请重新测量。');
  }
  if ([point.x, point.y, point.z].some((v, i) => v < box.min[i]! - tolerance || v > box.max[i]! + tolerance)) {
    throw new SurfaceWitnessError('相交点超出模型边界，请核对模型版本后重新测量。');
  }
}

/** 粗查已有目标包围盒，不再发起边界请求。竖向射线有独立见证语义。 */
export function checkCandidateWitness(response: SurfaceClearanceResponse, box?: BranNearestClearanceAabb) {
  const hit = response.result;
  if (!hit?.intersects || hit.witness !== 'aabb-overlap-center' || !box?.min || !box?.max) return;
  const min = [box.min.x, box.min.y, box.min.z];
  const max = [box.max.x, box.max.y, box.max.z];
  if (![...min, ...max].every(Number.isFinite) || min.some((v, i) => v > max[i]!)) return;
  checkPoint(hit.target_point, { min, max }, response.error_bound_mm);
}

/** 只在本轮计算内共享边界，避免跨模型或跨查询复用。 */
export function createPipeBoundsReader(load = genModelV1ModelBounds) {
  const pending = new Map<string, Promise<ModelBox | null>>();
  return (refno: string) => {
    const key = normalizeClearanceRefno(refno);
    let request = pending.get(key);
    if (!request) {
      request = Promise.resolve().then(() => load(key)).then(bounds => modelBox(bounds, key)).catch(() => null);
      pending.set(key, request);
    }
    return request;
  };
}

/** 两根管的网格包围盒重叠中心必须同时落在各自的模型边界内。 */
export async function checkPipeIntersection(response: SurfaceClearanceResponse, bounds: ReturnType<typeof createPipeBoundsReader>) {
  const hit = response.result;
  if (!hit?.intersects || hit.witness !== 'aabb-overlap-center'
    || response.source.noun !== 'BRAN' || response.target.noun !== 'BRAN') return;
  const [source, target] = await Promise.all([bounds(response.source.refno), bounds(response.target.refno)]);
  for (const box of [source, target]) {
    if (!box) continue;
    checkPoint(hit.source_point, box, response.error_bound_mm);
    checkPoint(hit.target_point, box, response.error_bound_mm);
  }
  if (!source || !target) throw new SurfaceWitnessError('无法核实管道相交点的模型边界，请稍后重测。');
}
