import { Box3, Vector3 } from 'three';

import { checkedOutcome, poseBounds, xyz, type Hit, type Outcome, type Pose } from './envelopes';

import { genModelV1Fetch, genModelV1SpatialNearby, type SpatialNearbyItem } from '@/api/genModelV1Api';
import { createGenModelV1GenerationGuard } from '@/model-source/genModelV1/serviceLifecycle';
import { toRefnoKey } from '@/utils/refnoKey';

export function screen(poses: Pose[], candidates: SpatialNearbyItem[], reach: number, excluded: Set<string>, truncated: boolean): Outcome {
  const hits = new Map<string, Hit>();
  const bounds = poses.map(poseBounds);
  let checked = 0, skipped = 0;
  for (const c of candidates) {
    const refno = toRefnoKey(c.refno);
    if (excluded.has(refno)) continue;
    if (!/^\d+_\d+$/.test(refno) || !xyz(c.aabb?.min) || !xyz(c.aabb?.max)) { skipped++; continue; }
    const target = new Box3(new Vector3(...c.aabb.min), new Vector3(...c.aabb.max));
    if (target.isEmpty()) { skipped++; continue; }
    checked++;
    for (const [pose, box] of bounds.entries()) {
      const a = box.clampPoint(target.getCenter(new Vector3()), new Vector3());
      const b = target.clampPoint(a, new Vector3());
      const gap = a.distanceTo(b);
      if (gap > reach || (hits.get(refno)?.distance_mm ?? Infinity) <= gap) continue;
      hits.set(refno, { refno, noun: c.noun, distance_mm: gap, intersects: gap === 0, pose,
        source_point_mm: a.toArray(), target_point_mm: b.toArray(), model_sesno: null });
    }
  }
  return { unit: 'mm', method: 'aabb-screen', checked, skipped, complete: false, truncated,
    hits: [...hits.values()].sort((a,b) => a.distance_mm - b.distance_mm || a.refno.localeCompare(b.refno)) };
}

export async function checkAccess(poses: Pose[], reach: number, source: string, excluded: string[], signal: AbortSignal): Promise<Outcome> {
  const guard = createGenModelV1GenerationGuard(signal);
  const omit = new Set([...excluded, source].filter(Boolean));
  try {
    guard.assertCurrent();
    try {
      const raw = await genModelV1Fetch<Outcome>('/api/v1/spatial/envelope-clearance', {
        method: 'POST', signal: guard.signal, timeoutMs: 90000,
        body: { source_refno: source || null, exclude_refnos: excluded, poses, search_mm: reach },
      });
      guard.assertCurrent();
      const checked = checkedOutcome(raw, poses.length, reach, omit);
      return checked.coverage === 'tree-tubes-projection' ? checked
        : { ...checked, complete:false, reasons:['服务未提供直管和投影覆盖证据'] };
    } catch (e) {
      guard.assertCurrent();
      if ((e as { hasEnvelope?: boolean })?.hasEnvelope || ![404, 405, 501].includes((e as { status?: number })?.status ?? 0)) throw e;
    }
    const all = new Box3();
    for (const p of poses) all.union(poseBounds(p));
    const { x, y, z } = all.getCenter(new Vector3());
    const radius = all.getSize(new Vector3()).length() / 2 + reach;
    if (radius > 100000) throw new Error('范围过大，请拆分路径检查');
    const near = await genModelV1SpatialNearby({ position: { x, y, z }, radius, perPage: 1000 }, { signal: guard.signal });
    guard.assertCurrent();
    if (near.spatial_state !== 'ready' || near.coverage !== 'global-tree' || !Array.isArray(near.results)) throw new Error('模型空间索引尚未就绪');
    return screen(poses, near.results, reach, omit, near.has_more || near.truncated_candidates || near.results.length < near.total_count);
  } finally {
    guard.dispose();
  }
}

export async function walkwayCandidates(poses: Pose[], excluded: Set<string>, signal: AbortSignal) {
  const all = new Box3();
  for (const p of poses) all.union(poseBounds(p));
  const { x, y, z } = all.getCenter(new Vector3());
  const result = await genModelV1SpatialNearby({ position: { x, y, z }, radius: all.getSize(new Vector3()).length() / 2 + 1,
    perPage: 1000 }, { signal });
  if (result.spatial_state !== 'ready' || result.coverage !== 'global-tree') throw new Error('通道空间索引尚未就绪');
  return {
    items: result.results.filter(item => !excluded.has(toRefnoKey(item.refno)) && xyz(item.aabb?.min) && xyz(item.aabb?.max)),
    truncated: result.has_more || result.truncated_candidates || result.results.length < result.total_count,
  };
}
