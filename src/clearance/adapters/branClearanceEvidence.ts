import type { BranNearestClearanceCandidate, SpaceComputePoint } from '@/api/genModelSpatialApi';
import type { ClearanceModelVersion } from '@/clearance/domain/clearanceRecord';

/** v1 本机和校审快照复用查询 DTO。坐标在进入尺寸域时统一转换为设计空间米。 */
export const BRAN_COORDINATE_SPACE = 'e3d-world-mm' as const;

export const BRAN_ACCURACY = {
  'centerline-to-aabb': 'approximate-bounds',
  'sampled-object': 'approximate-sampled',
  'parallel-centerline': 'exact-centerline',
  'surface-to-surface': 'exact-surface',
  'vertical-ray-miss': 'approximate-bounds',
  'vertical-aabb': 'approximate-bounds',
} as const;

export type BranClearanceProvenance = {
  status?: 'current' | 'stale';
  modelVersion?: ClearanceModelVersion;
  sourceLeafRefno?: string;
  targetLeafRefno?: string;
  errorBoundM?: number;
  method: keyof typeof BRAN_ACCURACY;
  accuracyClass: (typeof BRAN_ACCURACY)[keyof typeof BRAN_ACCURACY];
  witness?: string;
  warnings?: string[];
};

export function surfaceMethod(witness: string) {
  if (witness === 'vertical-ray-miss' || witness === 'vertical-aabb') return witness;
  return 'surface-to-surface';
}

export function verticalFallbackLabel(candidate: BranNearestClearanceCandidate, provenance?: BranClearanceProvenance) {
  if (provenance?.method === 'vertical-ray-miss') return '射线未命中，按目标整体标高估算';
  if (provenance?.method === 'vertical-aabb') return '按两侧包围盒估算';
  // 老快照把三种垂直结果都存成 surface-to-surface，无法追认精度。
  if (candidate.vertical && provenance?.method === 'surface-to-surface' && !provenance.witness) return '缺少射线命中证据，精度待核实';
  return '';
}

export function isApproximateBranClearance(candidate: BranNearestClearanceCandidate, provenance?: BranClearanceProvenance) {
  return !provenance || provenance.accuracyClass.startsWith('approximate-') || !!verticalFallbackLabel(candidate, provenance);
}

function hasSurfaceIntersection(candidate: BranNearestClearanceCandidate, provenance?: BranClearanceProvenance) {
  return candidate.intersects === true && candidate.distance_mm === 0 && provenance?.method === 'surface-to-surface'
    && provenance.accuracyClass === 'exact-surface' && !verticalFallbackLabel(candidate, provenance);
}

export function isConfirmedIntersection(candidate: BranNearestClearanceCandidate, provenance?: BranClearanceProvenance) {
  return provenance?.status !== 'stale' && hasSurfaceIntersection(candidate, provenance);
}

export function validBranPoint(point: unknown): point is SpaceComputePoint {
  const p = point as Partial<SpaceComputePoint> | null;
  return !!p && [p.x, p.y, p.z].every(Number.isFinite);
}

/** 旧快照在零长度精算后可能保留估算线。标注和相机必须共同使用精算见证点。 */
export function branAnnotationPointsMm(candidate: BranNearestClearanceCandidate, provenance?: BranClearanceProvenance) {
  const nearest = candidate.nearest;
  if (hasSurfaceIntersection(candidate, provenance) && nearest
    && validBranPoint(nearest.source_point) && validBranPoint(nearest.target_point)) {
    return { start: nearest.source_point, end: nearest.target_point };
  }
  return { start: candidate.annotation?.start_point, end: candidate.annotation?.end_point };
}

/** 施工定位只展示本次网格查询中一致的真实落点。 */
export function branPositionText(candidate: BranNearestClearanceCandidate, provenance?: BranClearanceProvenance) {
  if (provenance?.method !== 'surface-to-surface' || provenance.status !== 'current'
    || provenance.accuracyClass !== 'exact-surface' || candidate.intersects || !candidate.nearest
    || !(candidate.distance_mm > 0) || !Number.isFinite(candidate.distance_mm)) return;
  const { source_point: source, target_point: target } = candidate.nearest;
  if (!validBranPoint(source) || !validBranPoint(target)) return;
  const dx = target.x - source.x, dy = target.y - source.y, dz = target.z - source.z;
  if (provenance.errorBoundM === undefined) return;
  const tolerance = provenance.errorBoundM * 1000;
  if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 0.5
    || Math.abs(Math.hypot(dx, dy, dz) - candidate.distance_mm) > Math.max(0.001, tolerance)) return;
  const xy = (p: SpaceComputePoint) => `X ${p.x.toFixed(1)} · Y ${p.y.toFixed(1)}`;
  const xyz = (p: SpaceComputePoint) => `${xy(p)} · Z ${p.z.toFixed(1)}`;
  if (candidate.vertical) {
    if (provenance.witness !== 'vertical-ray' || Math.hypot(dx, dy) > 0.001 || dz === 0) return;
    const floor = candidate.noun === 'FLOOR';
    const side = floor ? (dz > 0 ? '板底' : '板顶') : '目标面';
    return `${xy(source)} · 管侧 Z ${source.z.toFixed(1)} · ${side} Z ${target.z.toFixed(1)} · 净高 ${Math.abs(dz).toFixed(1)}`;
  }
  if (provenance.witness !== 'closest-points') return;
  const side = ['WALL', 'GWALL', 'STWALL', 'CWALL'].includes(candidate.noun) ? '墙面' : '目标';
  return `管侧最近点 ${xyz(source)}
${side}最近点 ${xyz(target)}`;
}
