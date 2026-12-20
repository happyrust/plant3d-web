import type {
  ExternalDimensionMappingResult,
  ExternalDimensionRecord,
} from './normalizeExternalDimensions';
import type { Vec3 } from '../domain/types';
import type { BranNearestClearanceAnnotationCandidate } from '@/composables/useSpatialCompute';

import {
  branAnnotationPointsMm,
  isApproximateBranClearance,
  isConfirmedIntersection,
  validBranPoint,
  verticalFallbackLabel,
} from '@/clearance/adapters/branClearanceEvidence';
import { nounLabel } from '@/utils/propertyDisplay';

function idPart(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'unknown';
}

/**
 * 一条 BRAN 净距候选画出来的 external 尺寸 id——面板行 ↔ 三维标注联动要拿同一个 id
 * （行悬停高亮尺寸、点击行飞向净距段），规则必须只此一处。
 * 基于稳定的业务键（targetGroup + refno + 可选 variant）生成，不依赖数组下标，避免精算后重排导致 ID 漂移。
 */
export function branClearanceDimensionId(targetGroup: string, refno: string, variant?: string): string {
  const base = `bran-clearance:${idPart(targetGroup)}:${idPart(refno)}`;
  const variantText = typeof variant === 'string' ? variant.trim() : '';
  return variantText ? `${base}:${idPart(variantText)}` : base;
}

/**
 * 反解净距尺寸 id 里的目标 refno（`bran-clearance:<group>:<refno>` 或带 variant / 旧序号的 4 段格式）——
 * 三维里点中净距标注时选中目标构件用；不是这个来源的 id 返回 null。
 */
export function branClearanceTargetRefno(dimensionId: string | null | undefined): string | null {
  if (!dimensionId) return null;
  const parts = dimensionId.split(':');
  if ((parts.length !== 3 && parts.length !== 4) || parts[0] !== 'bran-clearance') return null;
  if (!parts[1]) return null;
  return parts[2] && parts[2] !== 'unknown' ? parts[2] : null;
}

/**
 * 同屏多条净距尺寸若全用同一偏移位会互相压字（密集 BRAN 下一批目标的净距方向本来就差不多）——
 * 按候选序号交错 side/offsetM/labelT 把标签错开，每 8 条一轮。
 */
const STAGGERED_PLACEMENTS: readonly Readonly<{ offsetM: number; labelT: number; side: 1 | -1 }>[] = [
  { side: 1, offsetM: 0.5, labelT: 0.5 },
  { side: -1, offsetM: 0.5, labelT: 0.5 },
  { side: 1, offsetM: 0.9, labelT: 0.35 },
  { side: -1, offsetM: 0.9, labelT: 0.65 },
  { side: 1, offsetM: 1.3, labelT: 0.65 },
  { side: -1, offsetM: 1.3, labelT: 0.35 },
  { side: 1, offsetM: 1.7, labelT: 0.5 },
  { side: -1, offsetM: 1.7, labelT: 0.5 },
];

function point(value: unknown): Vec3 | null {
  return validBranPoint(value) ? [value.x, value.y, value.z] : null;
}

/** BRAN v1 快照与接口均为 E3D 世界毫米，设计空间同原点，无场景重定位平移。 */
function branPointToDesignMetres([x, y, z]: Vec3): Vec3 {
  return [x / 1000, y / 1000, z / 1000];
}

/** 来源标签的后缀：估算候选标「估算」，两条 BRAN 平行直段的中心距标明它量的是轴线间距、不是到包围盒的净距。 */
function sourceLabelSuffix(item: BranNearestClearanceAnnotationCandidate): string {
  const fallback = verticalFallbackLabel(item.candidate, item.provenance);
  if (fallback) return `（${fallback}）`;
  switch (item.provenance?.method) {
    case 'sampled-object':
      return '（估算）';
    case 'parallel-centerline':
      return '（平行直段中心距）';
    case 'surface-to-surface':
      return '（实体外表面净距）';
    default:
      return '（管表面到包围盒估算）';
  }
}

/** 过期候选优先标为 invalid，其余候选按精度区分估算与精确尺寸。 */
function resolveBranCandidateRole(
  item: BranNearestClearanceAnnotationCandidate,
  approximate: boolean,
): ExternalDimensionRecord['role'] {
  if (item.provenance?.status === 'stale') return 'invalid';
  if (approximate) return 'approximate';
  return 'external';
}

export type BranExternalDimensionOptions = Readonly<{
  /** 对精算确认的真相交（`surface-to-surface + intersects`）也在 3D 视口输出碰撞点靶心标记，而非静默跳过。 */
  showConfirmedIntersectionMarkers?: boolean;
}>;

/**
 * BRAN 净距候选 → 只读 external 线性尺寸（与「测量」工具同一形态：a→b 尺寸线 + 线上值字）。
 * `annotation` 两端点是 **E3D 世界 mm**（两个后端、三维点选写进来的估算候选都是），
 * 在此统一换算为设计空间米。尺寸文字带目标类型（「墙体 ≈465 mm」）——
 * 自动标注的意义就是「距离哪些类型最近」，类型必须在线上直接可读。
 * 网格采样估算的候选（`provenance.accuracyClass = approximate-sampled`）值前带「≈」，
 * 来源标签带「估算」——近似值不得以精确净距的样子呈现（2026-09-11 收敛计划 D2）；
 * 平行直段中心距（`parallel-centerline / exact-centerline`）精确到中心线本身，文字不带「≈」，来源标签注明口径。
 */
export function branClearanceToExternalDimensions(
  candidates: readonly BranNearestClearanceAnnotationCandidate[],
  millimetresToDesignMetres: (point: Vec3) => Vec3 = branPointToDesignMetres,
  options: BranExternalDimensionOptions = {},
): ExternalDimensionMappingResult {
  const records: ExternalDimensionRecord[] = [];
  const skipped: { id: string; reason: string }[] = [];
  for (const item of candidates) {
    const id = branClearanceDimensionId(item.targetGroup, item.candidate.refno, item.candidate.variant);
    const modelRefs = [item.candidate.refno, item.candidate.nearest?.source_segment_refno]
      .filter((ref): ref is string => !!ref);
    const points = branAnnotationPointsMm(item.candidate, item.provenance);
    const start = point(points.start);
    const end = point(points.end);
    if (!start || !end) {
      skipped.push({ id, reason: 'Missing finite annotation start/end point' });
      continue;
    }
    const fallback = verticalFallbackLabel(item.candidate, item.provenance);
    const approximate = isApproximateBranClearance(item.candidate, item.provenance);
    const role = resolveBranCandidateRole(item, approximate);
    const labelMm = Number(item.candidate.annotation?.label_mm);
    const groupLabel = nounLabel(item.targetGroup);
    const sourceLabel = `${groupLabel} ${item.candidate.refno}${sourceLabelSuffix(item)}`;
    // 垂直距口径（楼板类）：线上标「垂直」与三维最近距区分开。
    const verticalMark = fallback || item.candidate.vertical === true ? '垂直' : '';
    const staleMark = item.provenance?.status === 'stale' ? '（过期）' : '';
    // 精算确认的真相交（surface-to-surface + intersects）：不画 0mm 尺寸线；
    // 开启 showConfirmedIntersectionMarkers 时输出显式碰撞靶心标记 ⊗ + 抬升的「相交」标签，默认进 skipped。
    if (isConfirmedIntersection(item.candidate, item.provenance)) {
      if (options.showConfirmedIntersectionMarkers) {
        const at = millimetresToDesignMetres(start);
        records.push({
          id,
          source: 'bran-clearance', modelRefs,
          sourceLabel,
          role: 'invalid',
          category: 'annotation',
          layout: {
            id,
            role: 'invalid',
            labelPinned: true,
            textHalo: true,
            labelPresentation: 'above',
            formattedLabel: `${groupLabel} ${verticalMark}${staleMark}相交`,
            lines: [],
            labelAnchor: at,
            arrowLines: [],
            markers: [
              { at, shape: 'cross' },
              { at, shape: 'circle', radiusPx: 6 },
            ],
          },
        });
        continue;
      }
      skipped.push({ id, reason: 'Confirmed intersecting pair has no drawable clearance line' });
      continue;
    }
    const spanMm = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2]);
    if (item.candidate.intersects === true && (spanMm <= 1e-3 || fallback)) {
      const at = millimetresToDesignMetres(start);
      records.push({
        id,
        source: 'bran-clearance', modelRefs,
        sourceLabel,
        role,
        category: 'annotation',
        layout: {
          id,
          role,
          labelPinned: true,
          textHalo: true,
          labelPresentation: 'above',
          formattedLabel: `${groupLabel} ${verticalMark}${staleMark}可能相交`,
          lines: [],
          labelAnchor: at,
          arrowLines: [],
          markers: [{ at, shape: 'cross' }],
        },
      });
      continue;
    }
    records.push({
      id,
      source: 'bran-clearance', modelRefs,
      sourceLabel,
      role,
      layout: {
        id,
        kind: 'linear',
        role,
        labelPinned: false,
        textHalo: true,
        ...(Number.isFinite(labelMm)
          ? { authoritativeText: `${groupLabel} ${verticalMark}${staleMark}${approximate ? '≈' : ''}${Math.round(labelMm)} mm` }
          : {}),
        a: millimetresToDesignMetres(start),
        b: millimetresToDesignMetres(end),
        placement: STAGGERED_PLACEMENTS[records.length % STAGGERED_PLACEMENTS.length]!,
      },
    });
  }
  return { records, skipped };
}
