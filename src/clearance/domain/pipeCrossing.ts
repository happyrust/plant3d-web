import type { SpatialCenterlineResponse, SpatialPosition, SurfaceClearanceResponse } from '@/api/genModelV1Api';

import { toRefnoKey } from '@/utils/refnoKey';

function localTube(
  line: SpatialCenterlineResponse | undefined,
  refno: string,
  sesno: number | null,
  point: SpatialPosition,
  toleranceMm: number,
) {
  if (!line || !Array.isArray(line.segments) || line.segment_count !== line.segments.length || !Number.isSafeInteger(sesno) || !Number.isSafeInteger(line.dbnum)
    || line.source_version?.sesno !== sesno || line.source_version.dbnum !== line.dbnum
    || toRefnoKey(line.refno) !== toRefnoKey(refno)) return null;
  let match: { refno: string; x: number; y: number; z: number } | null = null;
  for (const s of line.segments) {
    if (s?.implicit !== true || s.noun !== 'TUBI' || !s.refno || !s.start || !s.end) continue;
    if (![s.start.x, s.start.y, s.start.z, s.end.x, s.end.y, s.end.z].every(Number.isFinite)) return null;
    const od = s.outside_diameter_mm;
    if (!od || !Number.isFinite(od) || od <= 0 || s.diameter_evidence?.source !== 'catalogue'
      || od !== s.diameter_evidence.catalogue_od_mm) continue;
    const dx = s.end.x - s.start.x, dy = s.end.y - s.start.y, dz = s.end.z - s.start.z;
    const length = Math.hypot(dx, dy, dz);
    if (!(length > 2 * toleranceMm)) continue;
    const x = dx / length, y = dy / length, z = dz / length;
    const px = point.x - s.start.x, py = point.y - s.start.y, pz = point.z - s.start.z;
    const along = px * x + py * y + pz * z;
    if (!(along > toleranceMm && along < length - toleranceMm)) continue;
    const radial = Math.hypot(px - x * along, py - y * along, pz - z * along);
    if (!(Math.abs(radial - od / 2) <= toleranceMm)) continue;
    if (match) return null;
    match = { refno: s.refno, x, y, z };
  }
  return match;
}

export type PipeCrossing = Readonly<{ angleDeg: number; sourceSegment: string; targetSegment: string }>;

export function pipeCrossing(
  response: SurfaceClearanceResponse,
  source: SpatialCenterlineResponse | undefined,
  target: SpatialCenterlineResponse | undefined,
): PipeCrossing | null {
  const { result, model, error_bound_mm: tolerance } = response;
  if (!response.success || response.method !== 'surface_to_surface' || response.accuracy_class !== 'exact-surface'
    || response.unit !== 'mm' || response.source.noun !== 'BRAN' || response.target.noun !== 'BRAN'
    || !result || result.intersects || !(result.distance_mm > 0) || result.witness !== 'closest-points' || result.target_leaf_noun !== 'TUBI'
    || !model || !Number.isFinite(tolerance) || tolerance < 0 || tolerance > 0.5
    || toRefnoKey(result.source_leaf_refno) !== toRefnoKey(response.source.refno)
    || toRefnoKey(result.target_leaf_refno) !== toRefnoKey(response.target.refno)) return null;
  const a = localTube(source, response.source.refno, model.source_sesno, result.source_point, tolerance);
  const b = localTube(target, response.target.refno, model.target_sesno, result.target_point, tolerance);
  if (!a || !b) return null;
  const sin = Math.hypot(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
  const cos = Math.abs(a.x * b.x + a.y * b.y + a.z * b.z);
  return { angleDeg: Math.atan2(sin, cos) * 180 / Math.PI, sourceSegment: a.refno, targetSegment: b.refno };
}
