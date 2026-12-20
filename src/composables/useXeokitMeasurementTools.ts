import { computed, ref, watch, type Ref } from 'vue';

import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Group,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Raycaster,
  Vector2,
  Vector3,
  type Camera,
  type Object3D,
} from 'three';

import {
  designLengthToScene as dtxDesignLengthToScene,
  designMetersToSceneWorld as dtxDesignMetersToSceneWorld,
  sceneDirectionToDesign as dtxSceneDirectionToDesign,
  sceneWorldToDesignMeters as dtxSceneWorldToDesignMeters,
} from './dtxDesignCoordinates';
import { getCachedElementArcRadius, requestElementArcRadius } from './elementArcRadiusCache';
import {
  formatMeasurementSnapLabel,
  measurementDisplayLabel,
  getCachedNounForRefno,
  requestNounForRefno,
} from './measurementSnapLabel';
import {
  getDtxRefnoTransform,
  isDtxTubiObject,
  isDtxTubiObjectAcrossAllDbnos,
  listDtxTubiObjectIdsForRefno,
  resolveDtxNounByRefno,
  resolveDtxObjectIdsByRefno,
} from './useDbnoInstancesDtxLoader';
import { useGetWorkMeasurementSync } from './useGetWorkMeasurementSync';
import { useMeasurementAidStore } from './useMeasurementAidStore';
import {
  MEASUREMENT_PICK_SOURCE_IDS,
  MEASUREMENT_PICK_SOURCE_LABELS,
  attachPlineSegments,
  buildDesignAidCandidates as buildDesignAidPickCandidates,
  buildDesignPointCandidates as buildDesignPointPickCandidates,
  buildGraphicsPickCandidates,
  buildPlineLineCandidates,
  buildPositionPickCandidate,
  buildTubingAxisCandidate,
  resolveMeasurementPickCandidates,
  sourceNeedsHoverData,
  type MeasurementPickCandidate,
  type MeasurementPickPlane,
  type MeasurementPickSegment,
  type MeasurementPickSourceId,
  type MeasurementPickSourceSettings,
  type PlineSignificantSnapPoint,
  type ProjectedMeasurementPickCandidate,
} from './useMeasurementPickSources';
import { projectToCanvas, usePtsetSnap } from './usePtsetSnap';
import { usePtsetVisualizationThree } from './usePtsetVisualizationThree';
import { useUnitSettingsStore } from './useUnitSettingsStore';
import { useXeokitMeasurementStyleStore } from './useXeokitMeasurementStyleStore';
import { getXeokitOverlayPalette } from './xeokitMeasurementUi';

import type { UseAnnotationThreeReturn } from './useAnnotationThree';
import type { PtsetChildrenResponse, PtsetResponse } from '@/api/genModelPdmsAttrApi';
import type { DimensionSystem, ExternalDimensionRecord } from '@/dimension';
import type { MeasurementAngleUnitSelection } from '@/measurement/units/measurementAngleUnits';
import type { PlineSnapPointCandidate, PrimitiveKeyPointCandidate, PrimitiveKeypointsResult } from '@/model-source/ports';
import type { DTXLayer, DTXSelectionController } from '@/utils/three/dtx';
import type { DtxCompatViewer } from '@/viewer/dtx/DtxCompatViewer';
import type { DtxViewer } from '@/viewer/dtx/DtxViewer';

import { getDbnumByRefno } from '@/composables/useDbMetaInfo';
import {
  useToolStore,
  type MeasurementDraftResult,
  type MeasurementPoint,
  type PerpendicularMeasurementInfo,
  type ShortestMeasurementInfo,
  type Vec3,
  type XeokitAngleDraft,
  type XeokitAngleMeasurementRecord,
  type XeokitDistanceDraft,
  type XeokitDistanceMeasurementRecord,
  type XeokitElevationDeltaDraft,
  type XeokitElevationDeltaMeasurementRecord,
  type XeokitElevationPointMeasurementRecord,
  type XeokitMarkerRole,
  type XeokitMeasurementRecord,
} from '@/composables/useToolStore';
import { aidPlaneCorners, type AidVec3 } from '@/measurement/aids/designAid';
import {
  buildPerpendicularAidPlan,
  type PerpendicularAidLeg,
} from '@/measurement/aids/perpendicularAidPlan';
import {
  buildWorldDistanceAidPlan,
  type WorldDistanceAidPart,
} from '@/measurement/aids/worldDistanceAidPlan';
import {
  createComputationProvenance,
  type ComputationOperandRef,
  type ComputationProvenance,
} from '@/measurement/domain/computationProvenance';
import {
  designPointHostChain,
  loadDesignPointsOfHost,
  type DesignPointHost,
  type DesignPointNounCache,
  type LoadedDesignPoint,
} from '@/measurement/dpoint/designPointLoader';
import {
  analyseMeshGraphics,
  type MeshGraphicsFeatures,
} from '@/measurement/graphics/meshFeatureGraphics';
import { elementArcFromPPoints, elementHasE3dArc, elementHasE3dFilletArc } from '@/measurement/kernel/elementArc';
import {
  elementHasE3dLine,
  elementLineAcceptsLocalBounds,
  elementLineBoundsRule,
  elementLineFromPPoints,
} from '@/measurement/kernel/elementLine';
import {
  EMPTY_INTERSECT_SESSION,
  advanceIntersectPick,
  intersectOperandFromGeometry,
  intersectPickOrdinal,
  type IntersectOperand,
  type IntersectPickSession,
} from '@/measurement/kernel/intersectPickSession';
import {
  buildLineAngle,
  lineAngleArmEnd,
  lineAngleOperandFromGeometry,
  type LineAngleLineOperand,
  type LineAngleReferenceOperand,
  type LineAngleValues,
} from '@/measurement/kernel/lineAngle';
import { computePerpendicularDistance } from '@/measurement/kernel/perpendicularDistance';
import { resolvePerpendicularTarget } from '@/measurement/kernel/perpendicularTargetProvider';
import {
  derivePickPosition,
  isWithinSegmentExtent,
  lineRayControlPoint,
  rayPlaneIntersection,
  type PickDerivationType,
  type PickGeometry,
  type PickRay,
  type PickVec3,
} from '@/measurement/kernel/pickDerivation';
import { buildShortestDistance, type ShortestOperand } from '@/measurement/kernel/shortestDistance';
import { buildThreePointAngle } from '@/measurement/kernel/threePointAngle';
import { measurementModelRefs } from '@/measurement/modelRefs';
import {
  formatMeasurementPrompt,
  measurementPickFilterAdmits,
  measurementPickTypePromptToken,
  type MeasurementPickFeature,
  type MeasurementPickLayerConfig,
  type MeasurementPickTypeId,
  type MeasurementPromptInput,
} from '@/measurement/pick/pickLayerModel';
import {
  isTubingPassThroughPoint,
  mergeTubingAxisAcrossPassThrough,
  refineTubingAxisEnds,
  tubingAxisFromBounds,
  tubingEndTolerance,
  type TubingAxis,
  type TubingAxisEndPoint,
  type TubingAxisPiece,
  type TubingVec3,
} from '@/measurement/tubing/tubingAxis';
import {
  formatMeasurementLengthMeters,
  measurementDefaultDistanceFormat,
  resolveMeasurementDistanceFormat,
  type MeasurementDistanceFormat,
} from '@/measurement/units/measurementUnits';
import { getModelSource } from '@/model-source';
import { createSemanticPointVersionTracker } from '@/model-source/semanticPointVersion';
import { emitToast, type ToastLevel } from '@/ribbon/toastBus';
import { worldPerPixelAt } from '@/utils/three/annotation/utils/solvespaceLike';
import { DTXOverlayHighlighter } from '@/utils/three/dtx/selection/DTXOverlayHighlighter';
import {
  angleMeasurementText,
  computeDistanceMeasurementResult,
  formatMeasurementRecordLabel,
  getMeasurementPointElevation,
} from '@/utils/xeokitMeasurementFormat';
import { resolvePickThroughCivilHit } from '@/viewer/dtx/civilTranslucency';

/**
 * E3D `gphmeasure.setPerpendicularMeasure`：ARC 未设 → `!!alert.warning('Cannot draw dimension line.
 * Perpendicular distance is 0')`，尺寸重置、命令回 start（golden G4-04 / MD §36）。
 */
export const PERPENDICULAR_ZERO_DISTANCE_MESSAGE =
  '垂距为 0，请重选起点';

type ClickTracker = {
  down: { x: number; y: number } | null;
  moved: boolean;
};

type PickHit = {
  entityId: string;
  worldPos: Vector3;
  objectId: string;
  source: MeasurementPickSourceId;
  candidateId?: string;
  refno?: string | null;
  label?: string | null;
  /** 点源自带的轴向 / 圆面几何（场景坐标），Perpendicular to 用来推导目标线 / 面。 */
  direction?: Vector3;
  circle?: Readonly<{ center: Vector3; rim: Vector3; normal: Vector3 }>;
  arc?: Readonly<{ center: Vector3; rim: Vector3; normal: Vector3 }>;
  /** 线 / 面候选自带的几何（场景坐标）：Graphics 边、PLINE 线；Graphics 面。 */
  segment?: MeasurementPickSegment;
  plane?: MeasurementPickPlane;
  /** 拾中元素作为 Intersect / Perpendicular 操作数时的线（E3D `edgTypes.attribute(noun).line()`：P1 → P2，场景坐标）。 */
  elementLine?: MeasurementPickSegment;
  /** 拾中元素（ELBO / BEND）的中心线弧（E3D `arc()` = fillet(P1, POS, P2)，场景坐标）：Perpendicular 目标 = 弧所在平面。 */
  elementArc?: Readonly<{ center: Vector3; rim: Vector3; normal: Vector3 }>;
  /** 网格表面命中的三角形（场景坐标），Graphics 面候选由它派生。 */
  triangle?: readonly [Vector3, Vector3, Vector3];
  pixelDistance?: number;
  sourcePriority?: number;
  /**
   * E3D 拾取类型派生（Mid-Point / Fraction / Proportion / Distance / Cursor）改写了
   * 候选位置时记录：`from` 是候选原位置（场景坐标），`worldPos` 已是派生后的位置。
   */
  derived?: Readonly<{ pickType: MeasurementPickTypeId; from: Vector3 }>;
  /** `worldPos` 由精确几何算出（求交的交点等），不是拾中的那个网格表面点——进 `sourceInfo.exact`，不标近似。 */
  exactPosition?: boolean;
};
export type MeasurementViewerSnapCandidate = Readonly<{
  id: string;
  source: MeasurementPickSourceId;
  sceneWorld: Vec3;
  refno?: string;
  label?: string;
  distancePx: number;
  direction?: Vec3;
  circle?: Readonly<{ center: Vec3; rim: Vec3; normal: Vec3 }>;
  arc?: Readonly<{ center: Vec3; rim: Vec3; normal: Vec3 }>;
}>;
type PtsetPickResult = {
  /** 等待高优先级连接点或关键点时，当前命中的直管轴线。 */
  pendingTubeAxis?: boolean;
  hit: PickHit | null;
  preview: PickHit | null;
  surfaceRefno: string | null;
  source: MeasurementPickSourceId | null;
  reason: string | null;
};
type PtsetLoadState = 'debouncing' | 'loading' | 'ready' | 'empty' | 'error';

const XEOKIT_PREFIX = 'xmeas_';
export const DIMENSION_XEOKIT_PREFIX = 'xeokit-measurement:';
const CLICK_TOLERANCE = 20;
/** 会话设计辅助的线色（E3D aid 缺省是一种醒目色；Web 取品红，区别于 Graphics 黄 / TUBING 青）。 */
const DESIGN_AID_COLOR = 0xd946ef;
/** 拾中的设计辅助高亮（比线色更亮）。 */
const DESIGN_AID_HIGHLIGHT_COLOR = 0xf0abfc;

function nowId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function vec3ToTuple(v: Vector3): Vec3 {
  return [v.x, v.y, v.z];
}

function tupleToVector(v: Vec3 | PickVec3): Vector3 {
  return new Vector3(v[0], v[1], v[2]);
}

/**
 * 场景↔设计坐标换算已抽到 `@/composables/dtxDesignCoordinates`（#58：DTX 测量/净距
 * 迁移共用同一套矩阵数学）。这里保留同名薄封装，调用点不用跟着改签名。
 */
function sceneWorldToDesignMeters(world: Vector3, dtxLayerRef: Ref<DTXLayer | null>): Vector3 {
  return dtxSceneWorldToDesignMeters(world, dtxLayerRef);
}

function designMetersToSceneWorld(design: Vector3, dtxLayerRef: Ref<DTXLayer | null>): Vector3 {
  return dtxDesignMetersToSceneWorld(design, dtxLayerRef);
}

function sceneDirectionToDesign(
  origin: Vector3,
  direction: Vector3,
  dtxLayerRef: Ref<DTXLayer | null>,
): Vector3 {
  return dtxSceneDirectionToDesign(origin, direction, dtxLayerRef);
}

function designLengthToScene(meters: number, dtxLayerRef: Ref<DTXLayer | null>): number {
  return dtxDesignLengthToScene(meters, dtxLayerRef);
}

function getCanvasPos(canvas: HTMLCanvasElement, e: PointerEvent): Vector2 {
  const rect = canvas.getBoundingClientRect();
  return new Vector2(e.clientX - rect.left, e.clientY - rect.top);
}

function aabbFromPoints(points: Vec3[]): [number, number, number, number, number, number] | null {
  if (points.length === 0) return null;
  const box = new Box3();
  for (const point of points) {
    box.expandByPoint(tupleToVector(point));
  }
  if (box.isEmpty()) return null;
  return [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z];
}

function isAngleDraft(record: XeokitMeasurementRecord): record is XeokitAngleDraft {
  return record.kind === 'angle' && 'stage' in record;
}

/**
 * 尺寸图形上的长度文字。走测量会话的 Units 选择（E3D 把 `measureFormat` 交给
 * `GPHDIMENSION.format`，画出来的尺寸与结果表同一套格式）；数值与单位之间留一个空格。
 */
function formatDistance(meters: number, format: MeasurementDistanceFormat): string {
  return formatMeasurementLengthMeters(meters, format, { separator: ' ' });
}

function distance(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function toDesignPoint(
  point: MeasurementPoint,
  fallback?: (point: Vec3) => readonly [number, number, number],
): readonly [number, number, number] {
  return point.designWorldPos ?? fallback?.(point.worldPos) ?? point.worldPos;
}

function xeokitMeasurementToExternalRecord(
  rec: XeokitMeasurementRecord,
  format: MeasurementDistanceFormat,
  angleUnits: MeasurementAngleUnitSelection,
  sceneWorldToDesignMetres?: (point: Vec3) => readonly [number, number, number],
  isDraft = false,
  showDirectLinearDimension = true,
  stalePrefix = '',
): ExternalDimensionRecord | null {
  const id = `${DIMENSION_XEOKIT_PREFIX}${rec.id}`;
  const sourceLabel = formatMeasurementRecordLabel(rec) + (isDraft ? '预览' : '');

  if (rec.kind === 'distance') {
    // Picking keeps its rubber-band preview regardless of the completed-result
    // display option. For completed results this flag is the actual E3D
    // "Show linear dimension" behavior, not a persistence switch.
    if (!isDraft && !showDirectLinearDimension) return null;
    const a = toDesignPoint(rec.origin, sceneWorldToDesignMetres);
    const b = toDesignPoint(rec.target, sceneWorldToDesignMetres);
    return {
      id,
      source: 'xeokit-measurement',
      sourceLabel,
      role: 'external',
      layout: {
        id,
        kind: 'linear',
        role: 'external',
        labelPinned: false,
        authoritativeText: `${stalePrefix}${formatDistance(distance(a, b), format)}`,
        a,
        b,
        placement: { offsetM: 0.2, labelT: 0.5, side: 1 },
      },
    };
  }

  if (rec.kind === 'angle') {
    const angle = angleMeasurementText(rec, angleUnits);
    return {
      id,
      source: 'xeokit-measurement',
      sourceLabel,
      role: 'external',
      layout: {
        id,
        kind: 'angular',
        role: 'external',
        labelPinned: false,
        ...(angle ? { authoritativeText: stalePrefix + angle } : {}),
        vertex: toDesignPoint(rec.corner, sceneWorldToDesignMetres),
        rayA: toDesignPoint(rec.origin, sceneWorldToDesignMetres),
        rayB: toDesignPoint(rec.target, sceneWorldToDesignMetres),
        placement: { radiusM: 0.5, labelT: 0.5, arcChoice: 'minor' },
      },
    };
  }

  if (rec.kind === 'elevation_delta') {
    const a = toDesignPoint(rec.origin, sceneWorldToDesignMetres);
    const b = toDesignPoint(rec.target, sceneWorldToDesignMetres);
    return {
      id,
      source: 'xeokit-measurement',
      sourceLabel,
      role: 'external',
      layout: {
        id,
        kind: 'linear',
        role: 'external',
        labelPinned: false,
        authoritativeText: `${stalePrefix}${formatDistance(rec.deltaElevation, format)}`,
        a,
        b,
        placement: { offsetM: 0.2, labelT: 0.5, side: 1 },
      },
    };
  }

  const at = toDesignPoint(rec.point, sceneWorldToDesignMetres);
  return {
    id,
    source: 'xeokit-measurement',
    sourceLabel,
    role: 'external',
    category: 'annotation',
    layout: {
      id,
      role: 'external',
      labelPinned: false,
      formattedLabel: `${stalePrefix}${formatDistance(rec.absoluteElevation, format)}`,
      lines: [],
      labelAnchor: at,
      arrowLines: [],
      markers: [{ at, shape: 'circle', radiusPx: 4 }],
      texts: [{
        text: `REL ${formatDistance(rec.relativeElevation, format)}`,
        anchor: at,
        stackIndex: 1,
      }],
    },
  };
}

function worldDistanceAidPartToExternalRecord(
  part: Extract<WorldDistanceAidPart, { kind: 'axis' }>,
  format: MeasurementDistanceFormat,
): ExternalDimensionRecord {
  const labelAnchor: Vec3 = [
    (part.from[0] + part.to[0]) / 2,
    (part.from[1] + part.to[1]) / 2,
    (part.from[2] + part.to[2]) / 2,
  ];
  const labelAlong: Vec3 = [
    part.to[0] - part.from[0],
    part.to[1] - part.from[1],
    part.to[2] - part.from[2],
  ];
  const axisLabel = part.axis.toUpperCase();
  return {
    id: part.id,
    source: 'xeokit-measurement',
    sourceLabel: `世界坐标系 ${axisLabel} 分量`,
    role: 'external',
    category: 'annotation',
    layout: {
      id: part.id,
      role: 'external',
      labelPinned: false,
      formattedLabel: `${axisLabel} ${formatDistance(part.valueM, format)}`,
      lines: [{
        from: part.from,
        to: part.to,
        part: 'projection',
      }],
      labelAnchor,
      labelAlong,
      arrowLines: [],
    },
  };
}

/**
 * E3D 垂距尺寸的 Vertical / Horizontal 腿：`draw(REAL, ARC)` 只标长度，不带轴字母。
 */
function perpendicularAidLegToExternalRecord(
  leg: PerpendicularAidLeg,
  format: MeasurementDistanceFormat,
): ExternalDimensionRecord {
  const labelAnchor: Vec3 = [
    (leg.from[0] + leg.to[0]) / 2,
    (leg.from[1] + leg.to[1]) / 2,
    (leg.from[2] + leg.to[2]) / 2,
  ];
  const labelAlong: Vec3 = [
    leg.to[0] - leg.from[0],
    leg.to[1] - leg.from[1],
    leg.to[2] - leg.from[2],
  ];
  return {
    id: leg.id,
    source: 'xeokit-measurement',
    sourceLabel: leg.kind === 'vertical' ? '垂距 · 垂直分量' : '垂距 · 水平分量',
    role: 'external',
    category: 'annotation',
    layout: {
      id: leg.id,
      role: 'external',
      labelPinned: false,
      formattedLabel: formatDistance(leg.valueM, format),
      lines: [{
        from: leg.from,
        to: leg.to,
        part: 'projection',
      }],
      labelAnchor,
      labelAlong,
      arrowLines: [],
    },
  };
}

export function useXeokitMeasurementTools(options: {
  dtxViewerRef: Ref<DtxViewer | null>;
  dtxLayerRef: Ref<DTXLayer | null>;
  selectionRef: Ref<DTXSelectionController | null>;
  overlayContainerRef: Ref<HTMLElement | null>;
  annotationSystemRef?: Ref<UseAnnotationThreeReturn | null>;
  getDimensionSystem?: () => DimensionSystem | null | undefined;
  sceneWorldToDesignMetres?: (point: Vec3) => readonly [number, number, number];
  store: ReturnType<typeof useToolStore>;
  compatViewerRef: Ref<DtxCompatViewer | null>;
  requestRender?: (() => void) | null;
  suppressStoreMeasurements?: boolean;
  /**
   * 该 DTX 对象是否是直管（E3D TUBING）。默认查 `useDbnoInstancesDtxLoader` 的直管登记
   * （noun `TUBI` / gen-model `is_tubi`）；测试注入。
   */
  isTubingObject?: (objectId: string, refno: string | null) => boolean;
  /**
   * 同一构件（refno）下全部直管对象的 id。ATTA 处断开的两段直管要按 E3D `EDGTUBING.line`
   * 跳过 ATTA 合成一条轴线时用它找另一段。默认查 `useDbnoInstancesDtxLoader` 的直管登记；测试注入。
   */
  listTubingObjectIds?: (refno: string) => readonly string[];
}) {
  const {
    dtxViewerRef,
    dtxLayerRef,
    selectionRef,
    overlayContainerRef,
    compatViewerRef,
    store,
  } = options;
  const requestRender = options.requestRender ?? null;
  const suppressStoreMeasurements = options.suppressStoreMeasurements === true;
  const isTubingObject = options.isTubingObject ?? ((objectId: string, refno: string | null): boolean => {
    try {
      if (refno && isDtxTubiObject(getDbnumByRefno(refno), objectId)) return true;
    } catch {
      // dbno 不可知（gen-model-v1 源）：走跨库查找。
    }
    try {
      return isDtxTubiObjectAcrossAllDbnos(objectId);
    } catch {
      return false;
    }
  });
  const listTubingObjectIds = options.listTubingObjectIds ?? ((refno: string): readonly string[] => {
    try {
      return listDtxTubiObjectIdsForRefno(refno);
    } catch {
      return [];
    }
  });
  const measurementStyle = useXeokitMeasurementStyleStore();
  const unitSettings = useUnitSettingsStore();
  /** 会话设计辅助（E3D `!!aidNumbers` 里的 GPHLINE / GPHPLANE）：Aid 过滤器的点源，画在场景里。 */
  const measurementAids = useMeasurementAidStore();
  /**
   * 测量关键点（P-Point / 成员 P-Point / 基本体关键点）一律经模型数据源端口取：
   * `legacy` 是 parquet + `:3100` API（与 2026-09-12 之前内联的取数逐字相同），`gen-model-v1` 是
   * `POST /api/v1/element/ptset`。每次调用时取当前源（同 `useDbnoInstancesDtxLoader`），改 URL 开关刷新即切。
   */
  const keypointSource = () => getModelSource().keypoints;

  const readyRevision = ref(0);
  const clickTracker = ref<ClickTracker>({ down: null, moved: false });
  /** 当前 hover 捕捉目标（命令条 Snap 目标名数据源）。 */
  const hoverSnapTarget = ref<{ label: string | null; refno: string | null } | null>(null);
  let hoverMarkerEl: HTMLDivElement | null = null;
  let pointerLensEl: HTMLDivElement | null = null;
  const hoverPickCandidateGroup = new Group();
  hoverPickCandidateGroup.name = 'measurement-hover-pick-candidates';
  hoverPickCandidateGroup.renderOrder = 985;
  hoverPickCandidateGroup.matrixAutoUpdate = false;
  /** 会话设计辅助的图形（E3D `GPHLINE.draw` / `GPHPLANE.draw`）：线段、面的矩形框 + 法向短线。 */
  const designAidGroup = new Group();
  designAidGroup.name = 'measurement-design-aids';
  designAidGroup.renderOrder = 984;
  designAidGroup.matrixAutoUpdate = false;
  let renderedDesignAidKey: string | null = null;

  // ── 关键点(ptset) hover 显示 + 吸附 ───────────────────────────────────
  // hover 构件时按 refno 防抖拉取其关键点：候选用于吸附，并以轻量十字显示；
  // 取点时把表面交点吸附到最近关键点。
  const ptsetSnap = usePtsetSnap({
    getGlobalModelMatrix: () => dtxLayerRef.value?.getGlobalModelMatrix?.() ?? null,
  });
  // 复用 ptset 渲染器作为测量态轻量显示层：仅显示十字，关闭标签/箭头。
  const ptsetHoverViz = usePtsetVisualizationThree(dtxViewerRef, overlayContainerRef, {
    requestRender,
    getGlobalModelMatrix: () => dtxLayerRef.value?.getGlobalModelMatrix?.() ?? null,
  });
  ptsetHoverViz.setLabelsVisible(false);
  ptsetHoverViz.setArrowsVisible(false);

  /** P-Point 十字按屏幕像素定尺寸：渲染循环每帧调用（相机动了就重算）。 */
  function updateMarkerScales(): void {
    ptsetHoverViz.updateMarkerScales();
  }

  const requestedPtsetRefnos = new Set<string>();
  const semanticPointVersions = createSemanticPointVersionTracker();
  const ptsetResponseByRefno = new Map<string, PtsetResponse>();
  const ptsetErrorByRefno = new Map<string, string>();
  const ptsetLoadStateByRefno = new Map<string, PtsetLoadState>();
  /** hover 根构件自身无 P-Point 时回落到直属子构件的映射（如 BRAN → 成员）。 */
  const ptsetChildRefnosByOwner = new Map<string, string[]>();
  const requestedPrimitiveKeypointRefnos = new Set<string>();
  const loadingPrimitiveKeypointRefnos = new Set<string>();
  const primitiveKeypointsByRefno = new Map<string, PrimitiveKeyPointCandidate[]>();
  /** 同一构件 PLINE 的 Significant Snap 分段点（SCTN 的 FITT / SJOI / SUBJ / SNOD，世界系 mm），与上表同时填。 */
  const plineSnapPointsByRefno = new Map<string, PlineSnapPointCandidate[]>();
  const primitiveKeypointErrorByRefno = new Map<string, string>();
  const pickPointMessage = ref<string | null>(null);
  /**
   * E3D `!!alert.warning / error` 一级的拾取告警：写进 `pickPointMessage`（提示条第二行）之外再发一条 toast——
   * 提示条那一行会被下一次悬停的命中 / 未命中原因盖掉，模态告警的对应物得有个不随光标走的出口。
   */
  function raiseMeasurementAlert(message: string, level: ToastLevel = 'warning'): void {
    pickPointMessage.value = message;
    emitToast({ message, level });
  }
  let hoverFetchTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingHoverRefno: string | null = null;
  let currentHoverRefno: string | null = null;
  let shownPtsetKey: string | null = null;
  const lockedMeasurementRefnos = new Set<string>();
  const lockedMeasurementXrayRefnos = new Set<string>();
  const temporaryXrayRefnos = new Set<string>();
  /** 测量 hover 构件线框描边（E3D 捕捉时高亮元素的口径）。 */
  let hoverOutlineHighlighter: DTXOverlayHighlighter | null = null;
  let hoverOutlineRefno: string | null = null;

  function ensureHoverOutlineHighlighter(): DTXOverlayHighlighter | null {
    const viewer = dtxViewerRef.value;
    const layer = dtxLayerRef.value;
    if (!viewer?.scene || typeof layer?.getObjectGeometryData !== 'function') {
      return null;
    }
    if (!hoverOutlineHighlighter) {
      hoverOutlineHighlighter = new DTXOverlayHighlighter(viewer.scene, {
        showFill: false,
        edgeColor: 0x38bdf8,
        edgeOpacity: 0.95,
        edgeLineWidth: 1.5,
      });
      hoverOutlineHighlighter.setGeometryGetter(
        (objectId) => layer.getObjectGeometryData(objectId),
      );
    }
    const canvas = viewer.canvas as HTMLCanvasElement | undefined;
    if (canvas) {
      hoverOutlineHighlighter.setResolution(
        canvas.clientWidth || canvas.width,
        canvas.clientHeight || canvas.height,
      );
    }
    return hoverOutlineHighlighter;
  }

  function hoverOutlineObjectIds(refno: string): string[] {
    try {
      const dbno = getDbnumByRefno(refno);
      const ids = resolveDtxObjectIdsByRefno(dbno, refno);
      if (ids.length > 0) return ids;
    } catch {
      // dbnum 未知时回落前缀扫描
    }
    const layer = dtxLayerRef.value;
    if (typeof layer?.getAllObjectIds !== 'function') return [];
    const prefix = `o:${refno}:`;
    return layer.getAllObjectIds().filter((objectId: string) =>
      objectId === refno || objectId.startsWith(prefix));
  }

  function updateHoverOutline(refno: string | null): void {
    if (refno === hoverOutlineRefno) return;
    hoverOutlineRefno = refno;
    const outline = ensureHoverOutlineHighlighter();
    if (!outline) return;
    outline.setHighlightedObjects(refno ? hoverOutlineObjectIds(refno) : []);
    requestRender?.();
  }

  function ensureHoverPickCandidateGroupAttached(): void {
    const viewer = dtxViewerRef.value;
    if (!viewer?.scene) return;
    if (hoverPickCandidateGroup.parent !== viewer.scene) {
      try { hoverPickCandidateGroup.parent?.remove(hoverPickCandidateGroup); } catch { /* ignore */ }
      viewer.scene.add(hoverPickCandidateGroup);
    }
  }

  function clearHoverPickCandidates(): void {
    for (const child of [...hoverPickCandidateGroup.children]) {
      hoverPickCandidateGroup.remove(child);
      const line = child as LineSegments;
      try { line.geometry?.dispose(); } catch { /* ignore */ }
      try {
        const material = line.material;
        if (Array.isArray(material)) {
          for (const item of material) item.dispose();
        } else {
          material?.dispose();
        }
      } catch { /* ignore */ }
    }
    requestRender?.();
  }

  function sourceCandidateColor(source: MeasurementPickSourceId): number {
    if (source === 'position') return 0xa855f7;
    if (source === 'mesh_pick_point') return 0x38bdf8;
    if (source === 'primitive_key_point') return 0xf97316;
    if (source === 'mesh_graphics') return 0xfacc15;
    if (source === 'tubing_axis') return 0x2dd4bf;
    if (source === 'design_aid') return DESIGN_AID_HIGHLIGHT_COLOR;
    if (source === 'design_point') return 0x60a5fa;
    return 0x22c55e;
  }

  /**
   * E3D `pickdetail` 高亮拾中的图形细节：Graphics 边画整条边，Graphics 面画共面片的轮廓；
   * TUBING 画整条管身轴线。只画当前胜出的候选（E3D 也只高亮拾中的那一个细节）。
   */
  function createGraphicsDetailHighlight(hit: ProjectedMeasurementPickCandidate): LineSegments | null {
    const segments: readonly MeasurementPickSegment[] = hit.plane?.outline?.length
      ? hit.plane.outline
      : hit.segment
        ? [hit.segment]
        : [];
    if (segments.length === 0) return null;
    const positions = new Float32Array(segments.length * 6);
    segments.forEach((segment, index) => {
      positions.set(
        [segment.start.x, segment.start.y, segment.start.z, segment.end.x, segment.end.y, segment.end.z],
        index * 6,
      );
    });
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    const material = new LineBasicMaterial({ color: sourceCandidateColor(hit.source) });
    (material as any).depthTest = false;
    const line = new LineSegments(geometry, material);
    line.renderOrder = hoverPickCandidateGroup.renderOrder;
    line.userData.noPick = true;
    return line;
  }

  /**
   * 候选点标记：面向相机的屏幕 "+"（两笔），臂长固定像素——世界定尺寸的旧画法
   * 近景下会铺满视图（臂长 0.38 m）。每 pointermove 随候选重建，相机移动期间的
   * 尺寸 / 朝向在下一次移动时刷新。
   */
  function createCandidateCross(pos: Vector3, source: MeasurementPickSourceId): LineSegments | null {
    const viewer = dtxViewerRef.value;
    const camera = viewer?.camera;
    const canvas = viewer?.canvas;
    const w = canvas?.clientWidth ?? 0;
    const h = canvas?.clientHeight ?? 0;
    if (!camera || w <= 0 || h <= 0) return null;
    const wpp = worldPerPixelAt(camera, pos, w, h);
    if (!Number.isFinite(wpp) || wpp <= 0) return null;
    const armPx = source === 'mesh_pick_point' ? 6 : 10;
    const arm = armPx * wpp;
    const right = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const up = new Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    const positions = [
      pos.x - right.x * arm, pos.y - right.y * arm, pos.z - right.z * arm,
      pos.x + right.x * arm, pos.y + right.y * arm, pos.z + right.z * arm,
      pos.x - up.x * arm, pos.y - up.y * arm, pos.z - up.z * arm,
      pos.x + up.x * arm, pos.y + up.y * arm, pos.z + up.z * arm,
    ];
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
    geometry.setIndex(new BufferAttribute(new Uint16Array([0, 1, 2, 3]), 1));
    const material = new LineBasicMaterial({ color: sourceCandidateColor(source) });
    (material as any).depthTest = false;
    const line = new LineSegments(geometry, material);
    line.renderOrder = hoverPickCandidateGroup.renderOrder;
    line.userData.noPick = true;
    return line;
  }

  function showHoverPickCandidates(
    candidates: readonly ProjectedMeasurementPickCandidate[],
    hit: ProjectedMeasurementPickCandidate | null = null,
  ): void {
    clearHoverPickCandidates();
    ensureHoverPickCandidateGroupAttached();
    if (!hoverPickCandidateGroup.parent) return;
    for (const candidate of candidates) {
      if (candidate.source === 'ptset') continue;
      const cross = createCandidateCross(candidate.worldPos, candidate.source);
      if (cross) hoverPickCandidateGroup.add(cross);
    }
    if (hit?.source === 'mesh_graphics' || hit?.source === 'tubing_axis' || hit?.source === 'design_aid') {
      const detail = createGraphicsDetailHighlight(hit);
      if (detail) hoverPickCandidateGroup.add(detail);
    }
    requestRender?.();
  }

  function disposeLineObject(child: Object3D): void {
    const line = child as LineSegments;
    try { line.geometry?.dispose(); } catch { /* ignore */ }
    try {
      const material = line.material;
      if (Array.isArray(material)) {
        for (const item of material) item.dispose();
      } else {
        material?.dispose();
      }
    } catch { /* ignore */ }
  }

  function clearDesignAidGraphics(): void {
    for (const child of [...designAidGroup.children]) {
      designAidGroup.remove(child);
      disposeLineObject(child);
    }
    renderedDesignAidKey = null;
  }

  /**
   * 画会话设计辅助（E3D `GPHLINE.draw`：一条线；`GPHPLANE.draw`：矩形四边 + 法向短线）。
   * 几何存的是设计 World（米），按当前全局模型矩阵换到场景坐标；辅助集合或矩阵变了才重画。
   * 法向短线 E3D 只画 1 mm，这里画到矩形短边的 10%，为的是屏幕上看得见方向（Web 取舍）。
   */
  function renderDesignAids(): void {
    const viewer = dtxViewerRef.value;
    if (!viewer?.scene) return;
    if (designAidGroup.parent !== viewer.scene) {
      try { designAidGroup.parent?.remove(designAidGroup); } catch { /* ignore */ }
      viewer.scene.add(designAidGroup);
      renderedDesignAidKey = null;
    }
    const matrix = dtxLayerRef.value?.getGlobalModelMatrix?.() ?? null;
    const key = `${measurementAids.revision.value}|${matrix ? matrix.elements.join(',') : 'identity'}`;
    if (key === renderedDesignAidKey) return;
    for (const child of [...designAidGroup.children]) {
      designAidGroup.remove(child);
      disposeLineObject(child);
    }
    renderedDesignAidKey = key;
    const toScene = (point: AidVec3): Vector3 => designMetersToSceneWorld(tupleToVector(point), dtxLayerRef);
    const segments: number[] = [];
    for (const aid of measurementAids.visibleAids.value) {
      if (aid.kind === 'line') {
        const start = toScene(aid.start);
        const end = toScene(aid.end);
        segments.push(start.x, start.y, start.z, end.x, end.y, end.z);
        continue;
      }
      const corners = aidPlaneCorners(aid).map(toScene);
      corners.forEach((corner, index) => {
        const next = corners[(index + 1) % corners.length]!;
        segments.push(corner.x, corner.y, corner.z, next.x, next.y, next.z);
      });
      const stubLength = Math.min(aid.xSize, aid.ySize) * 0.1;
      const centre = toScene(aid.position);
      const tip = toScene([
        aid.position[0] + aid.zDir[0] * stubLength,
        aid.position[1] + aid.zDir[1] * stubLength,
        aid.position[2] + aid.zDir[2] * stubLength,
      ]);
      segments.push(centre.x, centre.y, centre.z, tip.x, tip.y, tip.z);
    }
    if (segments.length > 0) {
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(new Float32Array(segments), 3));
      const material = new LineBasicMaterial({ color: DESIGN_AID_COLOR });
      (material as any).depthTest = false;
      const line = new LineSegments(geometry, material);
      line.renderOrder = designAidGroup.renderOrder;
      line.userData.noPick = true;
      designAidGroup.add(line);
    }
    requestRender?.();
  }

  function refnoFromObjectId(objectId: string | null | undefined): string | null {
    if (!objectId || !objectId.startsWith('o:')) return null;
    const parts = objectId.split(':');
    return parts.length >= 3 ? (parts[1] ?? null) : null;
  }

  function renderMeasurementPtsets(hoverRefno: string | null): void {
    if (!measurementStyle.state.measurementPickSources.ptset.show) {
      if (shownPtsetKey !== null) {
        ptsetHoverViz.clearVisualization();
        shownPtsetKey = null;
      }
      return;
    }

    const roots = Array.from(new Set([
      ...lockedMeasurementRefnos,
      ...(hoverRefno ? [hoverRefno] : []),
    ]));
    // 根构件（如 BRAN）本身无点时展开到其直属子构件的点集。
    const refnos = Array.from(new Set(roots.flatMap((refno) => [
      refno,
      ...(ptsetChildRefnosByOwner.get(refno) ?? []),
    ])));
    const entries = refnos
      .map((refno) => ({ refno, resp: ptsetResponseByRefno.get(refno) }))
      .filter((entry): entry is { refno: string; resp: PtsetResponse } =>
        !!entry.resp?.success && entry.resp.ptset.length > 0,
      );
    const key = entries.map((entry) => entry.refno).join('|');
    if (key === shownPtsetKey) return;
    // noUncheckedIndexedAccess：`entries[0]` 带 undefined；上方已判空，这里再窄化一次。
    const [firstEntry, ...restEntries] = entries;
    if (!firstEntry) {
      ptsetHoverViz.clearVisualization();
      shownPtsetKey = null;
      return;
    }
    ptsetHoverViz.renderPtset(firstEntry.refno, firstEntry.resp);
    for (const entry of restEntries) {
      ptsetHoverViz.appendPtset(entry.refno, entry.resp, { setCurrent: false });
    }
    ptsetHoverViz.setVisible(true);
    shownPtsetKey = key;
  }

  function showHoverPtset(refno: string | null): void {
    renderMeasurementPtsets(refno);
  }

  function clearHoverPtset(): void {
    if (hoverFetchTimer !== null) {
      clearTimeout(hoverFetchTimer);
      hoverFetchTimer = null;
    }
    if (pendingHoverRefno && ptsetLoadStateByRefno.get(pendingHoverRefno) === 'debouncing') {
      ptsetLoadStateByRefno.delete(pendingHoverRefno);
    }
    pendingHoverRefno = null;
    currentHoverRefno = null;
    pickPointMessage.value = null;
    if (shownPtsetKey !== null) {
      ptsetHoverViz.clearVisualization();
      shownPtsetKey = null;
    }
  }

  function scheduleHoverPtsetFetch(refno: string | null): void {
    if (!sourceNeedsHoverData(measurementStyle.state.measurementPickSources.ptset) || !refno) return;
    if (pendingHoverRefno === refno || requestedPtsetRefnos.has(refno) || ptsetSnap.hasCandidates(refno)) return;
    if (
      pendingHoverRefno
      && pendingHoverRefno !== refno
      && ptsetLoadStateByRefno.get(pendingHoverRefno) === 'debouncing'
    ) {
      ptsetLoadStateByRefno.delete(pendingHoverRefno);
    }
    pendingHoverRefno = refno;
    ptsetLoadStateByRefno.set(refno, 'debouncing');
    if (hoverFetchTimer !== null) clearTimeout(hoverFetchTimer);
    hoverFetchTimer = setTimeout(fetchPendingPtset, 80);
  }

  function fetchPendingPtset(): void {
    if (hoverFetchTimer !== null) clearTimeout(hoverFetchTimer);
    hoverFetchTimer = null;
    const r = pendingHoverRefno;
    pendingHoverRefno = null;
    if (!r || requestedPtsetRefnos.has(r)) return;
    if (ptsetSnap.hasCandidates(r)) {
      ptsetLoadStateByRefno.set(r, 'ready');
      return;
    }
    requestedPtsetRefnos.add(r);
    ptsetLoadStateByRefno.set(r, 'loading');
    // dbnum 仅 legacy parquet 路径需要；db_meta 不可用（如未导出 db_meta_info.json）
    // 时回落 dbno=0 走后端 ptset API，不再静默放弃关键点显示。gen-model-v1 源不看它。
    let dbno = 0;
    try {
      dbno = getDbnumByRefno(r);
    } catch {
      dbno = 0;
    }
    queryPtsetForMeasurement(dbno, r)
      .then(async (resp) => {
        if (resp?.success && resp.ptset.length > 0) {
          ptsetResponseByRefno.set(r, resp);
          ptsetErrorByRefno.delete(r);
          ptsetSnap.upsertCandidates(r, resp);
          ptsetLoadStateByRefno.set(r, 'ready');
          if (currentHoverRefno === r || lockedMeasurementRefnos.has(r)) {
            showHoverPtset(currentHoverRefno);
          }
          requestRender?.();
          return;
        }
        // 根级构件（如 BRAN）自身无 P-Point：回落直属子构件的点集，
        // hover 分支即显示成员关键点（E3D 元素级捕捉的等价口径）。
        const childRefnos = await fetchChildrenPtsets(r, dbno);
        if (childRefnos.length > 0) {
          ptsetChildRefnosByOwner.set(r, childRefnos);
          ptsetErrorByRefno.delete(r);
          ptsetLoadStateByRefno.set(r, 'ready');
          if (currentHoverRefno === r || lockedMeasurementRefnos.has(r)) {
            showHoverPtset(currentHoverRefno);
          }
          requestRender?.();
          return;
        }
        ptsetErrorByRefno.set(r, resp?.error_message || '此构件没有连接点');
        ptsetLoadStateByRefno.set(r, 'empty');
        requestRender?.();
      })
      .catch((error) => {
        ptsetErrorByRefno.set(r, error instanceof Error ? error.message : String(error));
        ptsetLoadStateByRefno.set(r, 'error');
        requestRender?.();
      })
      .finally(resumeTubePicks);
  }

  /** 拉取直属子构件的 P-Point 并登记为吸附/显示候选；返回有点的子 refno。 */
  async function fetchChildrenPtsets(ownerRefno: string, dbno: number): Promise<string[]> {
    let response: PtsetChildrenResponse | null = null;
    try {
      response = await keypointSource().memberPtsets(dbno, ownerRefno);
    } catch {
      return [];
    }
    const childRefnos: string[] = [];
    for (const item of response?.results ?? []) {
      const childRefno = String(item.refno || item.input_refno || '').trim().replace(/\//g, '_');
      if (!childRefno || !item.success || item.ptset.length === 0) continue;
      const childResp: PtsetResponse = {
        success: true,
        refno: childRefno,
        noun: item.noun ?? null,
        ptset: item.ptset,
        world_transform: item.world_transform ?? null,
        unit_info: item.unit_info ?? null,
      };
      ptsetResponseByRefno.set(childRefno, childResp);
      ptsetSnap.upsertCandidates(childRefno, childResp);
      childRefnos.push(childRefno);
    }
    return childRefnos;
  }

  /** 同库会话变了（#66）：按旧 `dbnum:sesno` 缓存的语义点全部作废，下次 hover / 重绑定重新拉。 */
  function evictSemanticRefno(refno: string): void {
    requestedPtsetRefnos.delete(refno);
    ptsetResponseByRefno.delete(refno);
    ptsetErrorByRefno.delete(refno);
    ptsetLoadStateByRefno.delete(refno);
    ptsetChildRefnosByOwner.delete(refno);
    requestedPrimitiveKeypointRefnos.delete(refno);
    primitiveKeypointsByRefno.delete(refno);
    plineSnapPointsByRefno.delete(refno);
    primitiveKeypointErrorByRefno.delete(refno);
    ptsetSnap.remove(refno);
  }

  function observeSemanticVersion(refno: string, key: string | null | undefined): void {
    for (const stale of semanticPointVersions.observe(refno, key)) evictSemanticRefno(stale);
  }

  async function queryPtsetForMeasurement(dbno: number, refno: string): Promise<PtsetResponse> {
    const response = await keypointSource().ptset(dbno, refno);
    observeSemanticVersion(refno, response.source_version_key);
    return response;
  }

  /** 基本体 + PLINE 语义关键点：候选、失败原因与 PLINE 的 Significant Snap 分段点一起回，调用方决定提示。 */
  async function queryPrimitiveKeypointsForMeasurement(
    dbno: number,
    refno: string,
  ): Promise<PrimitiveKeypointsResult> {
    const result = await keypointSource().primitiveKeypoints(dbno, refno);
    observeSemanticVersion(refno, result.sourceVersionKey);
    return result;
  }

  /** 管身 ARRIVE / LEAVE 语义点（#62）：老服务端或非管道构件给空，不挡基本体关键点。 */
  async function queryTubiEndpointsForMeasurement(
    dbno: number,
    refno: string,
  ): Promise<PrimitiveKeyPointCandidate[]> {
    const source = keypointSource();
    if (!source.tubiEndpoints) return [];
    try {
      const result = await source.tubiEndpoints(dbno, refno);
      observeSemanticVersion(refno, result.sourceVersionKey);
      return result.items;
    } catch {
      return [];
    }
  }

  function isPtsetPickPending(refno: string | null): boolean {
    if (!refno || !measurementStyle.state.measurementPickSources.ptset.snap) return false;
    // 仅 E3D 模式拦截 pending：自由表面模式允许直接落表面点。
    if (measurementStyle.state.measurementPickMode !== 'e3d') return false;
    const state = ptsetLoadStateByRefno.get(refno);
    return state === 'debouncing' || state === 'loading';
  }

  function refnoFromMeasurementPoint(point: MeasurementPoint | null | undefined): string | null {
    const sourceRefno = String(point?.sourceInfo?.refno ?? '').trim();
    if (sourceRefno) return sourceRefno.replace(/\//g, '_');
    return refnoFromObjectId(point?.entityId);
  }

  function xrayRefnoFromMeasurementPoint(point: MeasurementPoint | null | undefined): string | null {
    if (point?.sourceInfo?.source !== 'ptset') return null;
    return refnoFromMeasurementPoint(point);
  }

  function xrayRefnoFromPickHit(hit: PickHit | null | undefined): string | null {
    if (hit?.source !== 'ptset') return null;
    return String(hit.refno || refnoFromObjectId(hit.objectId) || '').trim() || null;
  }

  function addLockedMeasurementPoint(point: MeasurementPoint): void {
    const refno = refnoFromMeasurementPoint(point);
    if (!refno) return;
    lockedMeasurementRefnos.add(refno);
    const xrayRefno = xrayRefnoFromMeasurementPoint(point);
    if (xrayRefno) lockedMeasurementXrayRefnos.add(xrayRefno);
    scheduleHoverPtsetFetch(refno);
    renderMeasurementPtsets(currentHoverRefno);
  }

  function updateTemporaryXray(refnos: (string | null | undefined)[]): void {
    const compat = compatViewerRef.value;
    if (!compat?.scene) return;

    const next = new Set(refnos.map((refno) => String(refno || '').trim()).filter(Boolean));
    for (const refno of Array.from(temporaryXrayRefnos)) {
      if (next.has(refno)) continue;
      compat.scene.setObjectsXRayed([refno], false);
      temporaryXrayRefnos.delete(refno);
    }

    for (const refno of next) {
      const wasXRayed = compat.scene.objects?.[refno]?.xrayed === true;
      if (!wasXRayed) {
        temporaryXrayRefnos.add(refno);
      }
      compat.scene.setObjectsXRayed([refno], true);
    }
    requestRender?.();
  }

  function syncMeasurementVisualAssists(hoverRefno: string | null, hit: PickHit | null = null): void {
    updateTemporaryXray([...lockedMeasurementXrayRefnos, xrayRefnoFromPickHit(hit)]);
    updateHoverOutline(hoverRefno);
    renderMeasurementPtsets(hoverRefno);
  }

  function clearMeasurementVisualAssists(): void {
    cancelTubePicks();
    const compat = compatViewerRef.value;
    if (compat?.scene && temporaryXrayRefnos.size > 0) {
      compat.scene.setObjectsXRayed(Array.from(temporaryXrayRefnos), false);
    }
    temporaryXrayRefnos.clear();
    lockedMeasurementRefnos.clear();
    lockedMeasurementXrayRefnos.clear();
    updateHoverOutline(null);
    clearHoverPtset();
    requestRender?.();
  }

  /**
   * 连续测量链节点保持：只清掉与下一段起点无关的锁定/X-ray 辅助态，
   * 避免「全清再重锁」导致 P-Point 十字与构件透明态闪断。
   */
  function retainMeasurementVisualAssistsFor(point: MeasurementPoint): void {
    const keepRefno = refnoFromMeasurementPoint(point);
    const keepXrayRefno = xrayRefnoFromMeasurementPoint(point);
    for (const refno of Array.from(lockedMeasurementRefnos)) {
      if (refno !== keepRefno) lockedMeasurementRefnos.delete(refno);
    }
    for (const refno of Array.from(lockedMeasurementXrayRefnos)) {
      if (refno !== keepXrayRefno) lockedMeasurementXrayRefnos.delete(refno);
    }
    updateTemporaryXray([...lockedMeasurementXrayRefnos]);
    renderMeasurementPtsets(currentHoverRefno);
  }

  function ensurePrimitiveKeypointsForRefno(refno: string | null): void {
    if (!sourceNeedsHoverData(measurementStyle.state.measurementPickSources.primitive_key_point) || !refno) return;
    if (requestedPrimitiveKeypointRefnos.has(refno) || primitiveKeypointsByRefno.has(refno)) return;

    requestedPrimitiveKeypointRefnos.add(refno);
    loadingPrimitiveKeypointRefnos.add(refno);
    let dbno: number;
    try {
      dbno = getDbnumByRefno(refno);
    } catch (error) {
      primitiveKeypointErrorByRefno.set(refno, error instanceof Error ? error.message : String(error));
      loadingPrimitiveKeypointRefnos.delete(refno);
      return;
    }

    Promise.all([
      queryPrimitiveKeypointsForMeasurement(dbno, refno),
      queryTubiEndpointsForMeasurement(dbno, refno),
    ])
      .then(([{ items: primitiveItems, errors, plineSnapPoints }, tubiItems]) => {
        const items = [...primitiveItems, ...tubiItems];
        primitiveKeypointsByRefno.set(refno, items);
        plineSnapPointsByRefno.set(refno, plineSnapPoints ?? []);
        if (items.length > 0) {
          primitiveKeypointErrorByRefno.delete(refno);
        } else {
          primitiveKeypointErrorByRefno.set(
            refno,
            errors.join('；') || '此构件没有几何关键点',
          );
        }
        requestRender?.();
      })
      .catch((error) => {
        primitiveKeypointErrorByRefno.set(refno, error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        loadingPrimitiveKeypointRefnos.delete(refno);
        resumeTubePicks();
      });
  }

  function ptsetMissReason(refno: string | null): string {
    if (!measurementStyle.state.measurementPickSources.ptset.snap) {
      return '连接点捕捉已关闭';
    }
    if (!refno) return '请将光标移到构件上';
    const error = ptsetErrorByRefno.get(refno);
    if (error) return error;
    if (!requestedPtsetRefnos.has(refno)) return '正在读取连接点…';
    if (!ptsetSnap.hasCandidates(refno)) return '此构件没有可用连接点';
    return '请靠近连接点再单击';
  }

  function primitiveKeypointMissReason(refno: string | null): string {
    if (!measurementStyle.state.measurementPickSources.primitive_key_point.snap) {
      return '几何关键点捕捉已关闭';
    }
    if (!refno) return '请将光标移到构件上';
    if (loadingPrimitiveKeypointRefnos.has(refno)) {
      return '正在读取几何关键点…';
    }
    const error = primitiveKeypointErrorByRefno.get(refno);
    if (error) return error;
    if (!requestedPrimitiveKeypointRefnos.has(refno)) {
      return '正在读取几何关键点…';
    }
    if ((primitiveKeypointsByRefno.get(refno)?.length ?? 0) === 0) {
      return '此构件没有可用的几何关键点';
    }
    return '请靠近几何关键点再单击';
  }

  /** E3D 特征类：每个点源可能给出的候选特征（拾取过滤器按它判断点源此刻能否参与）。 */
  const SOURCE_FEATURES: Readonly<Record<MeasurementPickSourceId, readonly MeasurementPickFeature[]>> = {
    ptset: ['ppoint'],
    position: ['element'],
    primitive_key_point: ['element', 'pline'],
    mesh_pick_point: ['surface'],
    mesh_graphics: ['graphics-line', 'graphics-plane'],
    tubing_axis: ['tubing'],
    design_aid: ['aid'],
    design_point: ['dpoint'],
  };

  /** 已开捕捉、且当前拾取过滤器 × 拾取类型放行其特征的点源（E3D：过滤器不放行的点源等于没开）。 */
  function enabledSnapSources(): MeasurementPickSourceId[] {
    const layer = measurementStyle.state.measurementPickLayer;
    return MEASUREMENT_PICK_SOURCE_IDS.filter((id) => (
      measurementStyle.state.measurementPickSources[id]?.snap
      && SOURCE_FEATURES[id].some((feature) => measurementPickFilterAdmits(layer.filter, layer.pickType, feature))
    ));
  }

  function sourceLabels(sources: readonly MeasurementPickSourceId[]): string {
    return sources.map((id) => MEASUREMENT_PICK_SOURCE_LABELS[id]).join(' / ');
  }

  function activeSnapSourceText(): string {
    const sources = enabledSnapSources();
    return sources.length > 0 ? sourceLabels(sources) : '未启用捕捉点源';
  }

  function buildMissReason(refno: string | null): string {
    const sources = enabledSnapSources();
    if (sources.length === 0) return '未启用任何测量点源捕捉';
    if (sources.includes('ptset')) return ptsetMissReason(refno);
    if (sources.includes('primitive_key_point')) return primitiveKeypointMissReason(refno);

    const unavailable = sources.filter((source) => (
      source === 'position' || source === 'primitive_key_point'
    ));
    if (unavailable.length > 0) {
      return `已启用的点源当前没有可用候选：${sourceLabels(unavailable)}`;
    }

    return `未捕捉到${sourceLabels(sources)}`;
  }

  function buildPtsetCandidates(): MeasurementPickCandidate[] {
    const setting = measurementStyle.state.measurementPickSources.ptset;
    if (!sourceNeedsHoverData(setting)) return [];
    // ponytail: scan only the hover-loaded cache; add a screen-space index if profiling shows this grows large.
    return ptsetSnap.getCandidates().map((candidate) => ({
      id: `ptset:${candidate.refno}#${candidate.number}`,
      source: 'ptset',
      entityId: `ptset:${candidate.refno}#${candidate.number}`,
      objectId: `o:${candidate.refno}:ptset`,
      worldPos: new Vector3(candidate.worldPos[0], candidate.worldPos[1], candidate.worldPos[2]),
      label: `P-Point #${candidate.number}`,
      // P-point 方向 = E3D PPOINT 轴线（Perpendicular to 的 LINE provider）。
      ...(candidate.sceneDir ? { direction: new Vector3(...candidate.sceneDir) } : {}),
    }));
  }

  function buildMeshPickCandidate(base: PickHit | null): MeasurementPickCandidate[] {
    if (!base) return [];
    const setting = measurementStyle.state.measurementPickSources.mesh_pick_point;
    if (!sourceNeedsHoverData(setting)) return [];
    return [{
      id: `mesh:${base.objectId}`,
      source: 'mesh_pick_point',
      entityId: base.entityId,
      objectId: base.objectId,
      worldPos: base.worldPos.clone(),
      label: MEASUREMENT_PICK_SOURCE_LABELS.mesh_pick_point,
    }];
  }

  function buildPositionCandidates(base: PickHit | null, refno: string | null): MeasurementPickCandidate[] {
    if (!base || !refno) return [];
    const setting = measurementStyle.state.measurementPickSources.position;
    if (!sourceNeedsHoverData(setting)) return [];

    let transform: number[] | undefined;
    try {
      const dbno = getDbnumByRefno(refno);
      transform = getDtxRefnoTransform(dbno, refno);
    } catch {
      return [];
    }

    const candidate = buildPositionPickCandidate({
      refno,
      objectId: base.objectId,
      transform,
      globalModelMatrix: dtxLayerRef.value?.getGlobalModelMatrix?.() ?? null,
    });
    return candidate ? [candidate] : [];
  }

  function primitiveKeyPointCandidates(
    refno: string,
    objectId: string,
  ): MeasurementPickCandidate[] {
    const globalModelMatrix = dtxLayerRef.value?.getGlobalModelMatrix?.() ?? null;
    const mapped: MeasurementPickCandidate[] = (primitiveKeypointsByRefno.get(refno) ?? []).map((candidate) => {
      const worldPos = new Vector3(candidate.world[0], candidate.world[1], candidate.world[2]);
      if (globalModelMatrix) worldPos.applyMatrix4(globalModelMatrix);
      const direction = candidate.dir
        ? new Vector3(...candidate.dir)
        : null;
      if (direction && globalModelMatrix) {
        direction.transformDirection(globalModelMatrix);
      }
      const circularGeometry = (
        geometry: PrimitiveKeyPointCandidate['circle'],
      ) => {
        if (!geometry) return null;
        const center = new Vector3(...geometry.center);
        const rim = new Vector3(...geometry.rim);
        const normal = new Vector3(...geometry.normal);
        if (globalModelMatrix) {
          center.applyMatrix4(globalModelMatrix);
          rim.applyMatrix4(globalModelMatrix);
          normal.transformDirection(globalModelMatrix);
        }
        return { center, rim, normal };
      };
      const circle = circularGeometry(candidate.circle);
      const arc = circularGeometry(candidate.arc);
      const plineCut = candidate.plineCut
        ? new Vector3(candidate.plineCut[0], candidate.plineCut[1], candidate.plineCut[2])
        : null;
      if (plineCut && globalModelMatrix) plineCut.applyMatrix4(globalModelMatrix);
      return {
        id: candidate.id,
        source: 'primitive_key_point' as const,
        entityId: candidate.id,
        objectId,
        worldPos,
        label: candidate.label
          ?? `${MEASUREMENT_PICK_SOURCE_LABELS.primitive_key_point} #${candidate.keypointIndex}`,
        // E3D 拾取过滤器的特征类：PLINE 点是 Pline，其余基本体关键点是 Element 显著点。
        feature: candidate.kind.startsWith('pline') ? 'pline' as const : 'element' as const,
        ...(direction ? { direction } : {}),
        ...(circle ? { circle } : {}),
        ...(arc ? { arc } : {}),
        ...(plineCut ? { plineCut } : {}),
      };
    });
    // E3D Pick Settings「Sections & Walls」：Pline End Position（cut）与 Significant Snap Points 三档。
    const layer = measurementStyle.state.measurementPickLayer;
    const snapPoints: PlineSignificantSnapPoint[] = (plineSnapPointsByRefno.get(refno) ?? []).map((point) => {
      const worldPos = new Vector3(point.world[0], point.world[1], point.world[2]);
      if (globalModelMatrix) worldPos.applyMatrix4(globalModelMatrix);
      return { kind: point.kind, worldPos, label: point.label };
    });
    return attachPlineSegments(mapped, {
      cut: layer.plineCut,
      snapPoints,
      significantSnapPoints: layer.significantSnapPoints,
    });
  }

  /**
   * 基本体 / PLINE 关键点候选。PLINE 两端配成线后再加一条**线候选**（控制点 = p-line 上离光标射线最近处，
   * E3D `stdPline` 在 p-line 任意处都能拾中），Snap 由派生取近端、Mid-Point 等沿线。
   */
  function buildPrimitiveKeyPointCandidates(
    base: PickHit | null,
    refno: string | null,
    cursor: Readonly<{ x: number; y: number }>,
    camera: Camera,
    rect: Readonly<{ width: number; height: number }>,
  ): MeasurementPickCandidate[] {
    if (!base || !refno) return [];
    const setting = measurementStyle.state.measurementPickSources.primitive_key_point;
    if (!sourceNeedsHoverData(setting)) return [];
    const points = primitiveKeyPointCandidates(refno, base.objectId);
    if (!(rect.width > 0) || !(rect.height > 0) || !points.some((candidate) => candidate.segment)) return points;
    const raycaster = new Raycaster();
    raycaster.setFromCamera(
      new Vector2((cursor.x / rect.width) * 2 - 1, -(cursor.y / rect.height) * 2 + 1),
      camera,
    );
    return [
      ...points,
      ...buildPlineLineCandidates(points, { origin: raycaster.ray.origin, direction: raycaster.ray.direction }),
    ];
  }

  function candidateToPickHit(candidate: MeasurementPickCandidate | ProjectedMeasurementPickCandidate): PickHit {
    const pixelDistance =
      'pixelDistance' in candidate && Number.isFinite(candidate.pixelDistance)
        ? candidate.pixelDistance
        : undefined;
    return {
      entityId: candidate.entityId,
      objectId: candidate.objectId,
      worldPos: candidate.worldPos.clone(),
      source: candidate.source,
      candidateId: candidate.id,
      refno: refnoFromObjectId(candidate.objectId),
      label: candidate.label,
      ...(candidate.direction ? { direction: candidate.direction.clone() } : {}),
      ...(candidate.circle ? { circle: candidate.circle } : {}),
      ...(candidate.arc ? { arc: candidate.arc } : {}),
      ...(candidate.segment ? { segment: candidate.segment } : {}),
      ...(candidate.plane ? { plane: candidate.plane } : {}),
      ...(candidate.elementLine ? { elementLine: candidate.elementLine } : {}),
      ...(candidate.elementArc ? { elementArc: candidate.elementArc } : {}),
      pixelDistance,
      sourcePriority: measurementStyle.state.measurementPickSources[candidate.source]?.priority,
    };
  }

  /**
   * E3D `EDGTYPES.attribute(fullType).line(item)`：拾中的元素作为 Intersect / Perpendicular-to 操作数时
   * 转成的线——CYLI / NCYL / SLCY / DISH / CONE / SNOU / NOZZ / PYRA 的 handler 都回 P1 → P2（World）。
   * 点从 ptset 缓存取（hover 已按 refno 拉过）；noun 不在表内或缺 P1 / P2 时为 null。
   * 它不改 Snap：E3D 的 ELEMENT `snap()` 对这些元素 `handle any` 回落元素原点。
   */
  function elementLineForRefno(refno: string | null, objectId: string): MeasurementPickSegment | null {
    if (!refno) return null;
    const noun = nounForRefno(refno);
    if (!elementHasE3dLine(noun)) return null;
    const line = elementLineFromPPoints(
      noun,
      ptsetSnap.getCandidates([refno]).map((candidate) => ({
        number: candidate.number,
        position: [candidate.worldPos[0], candidate.worldPos[1], candidate.worldPos[2]] as const,
      })),
    );
    if (line) return { start: new Vector3(...line.start), end: new Vector3(...line.end) };
    // gen-model-v1 的 element/ptset 只解目录 PTSE，设计基本体（CYLI / CONE / DISH / PYRA）没有点。它们在 DTX 里
    // 画在自己的局部帧（CYLI 是单位圆柱实例，其余是局部帧烘好的网格）× 放置矩阵，E3D 的 P1 / P2 就在两端面中心：
    // 截面对中于局部原点时，局部 z 向包围盒范围就是 P1 → P2（同 TUBING 的派生法）；带 XOFF / YOFF 的不对中，不派生。
    if (!elementLineBoundsRule(noun)) return null;
    const axis = tubingAxisForObject(objectId, { acceptBounds: (bounds) => elementLineAcceptsLocalBounds(noun, bounds) });
    return axis ? { start: new Vector3(...axis.start), end: new Vector3(...axis.end) } : null;
  }

  /**
   * E3D `EDGTYPES.attribute(fullType).arc(item)`：ELBO / BEND 没有 `line()`，只有中心线弧
   * `gmfArc.fillet(radius, pPosition[arrive], position, pPosition[leave])`——两条切线从元素原点（`POS`）分别指向
   * P1 / P2，弧与两者相切。点从 ptset 缓存取、角点是同一份点集响应的放置矩阵平移（`ptsetSnap.getOrigin`，同一帧
   * 同一精度）；**半径是输入**，BEND 读 `RADI`、ELBO 读目录 `parameter[2]`（`elementArcRadiusCache`，异步预取，
   * 到货前这里回 null）。noun 不在表内、缺 P1 / P2 / 原点 / 半径或两腿共线时为 null。
   * RTOR / CTOR 的 `arc()` 是过 P1 / P3 / P2 的环面中心圆，不要原点也不要半径（`corner` 为 null 也成）。
   * 只当 Intersect 的 ARC 操作数：Perpendicular 那一路 E3D 只问 `getLine()` / `getPlane()`，弯头与环面两者都没有，
   * 给的是到拾中点的点到点（golden MD §39.3）。Snap 也不受影响。
   */
  function elementArcForRefno(refno: string | null): PickHit['elementArc'] | null {
    if (!refno) return null;
    const noun = nounForRefno(refno);
    if (!elementHasE3dArc(noun)) return null;
    if (elementHasE3dFilletArc(noun)) requestElementArcRadius(refno, noun);
    const corner = ptsetSnap.getOrigin(refno);
    const arc = elementArcFromPPoints(
      noun,
      ptsetSnap.getCandidates([refno]).map((candidate) => ({
        number: candidate.number,
        position: [candidate.worldPos[0], candidate.worldPos[1], candidate.worldPos[2]] as const,
      })),
      corner,
      { radius: elementArcSceneRadius(refno) },
    );
    if (!arc) return null;
    return { center: new Vector3(...arc.center), rim: new Vector3(...arc.start), normal: new Vector3(...arc.normal) };
  }

  /**
   * 缓存里的半径是属性原值（设计 mm），弧的其余几何都在场景系算，这里折成场景长度。
   * 还没取到（或元素没有半径）时回 null——`elementArcFromPPoints` 就不给弧，与 E3D `arc()` 抛错时一样。
   */
  function elementArcSceneRadius(refno: string): number | null {
    const designMm = getCachedElementArcRadius(refno);
    if (designMm === null) return null;
    const scene = designLengthToScene(designMm / 1000, dtxLayerRef);
    return Number.isFinite(scene) && scene > 0 ? scene : null;
  }

  /**
   * 没有候选胜出时，把光标命中的元素当 E3D 的 ELEMENT 拾取转成操作数：只在要线 / 面的场合（Intersect 拾取类型，
   * 或 Perpendicular to 正在等第二点）、元素类过滤器（Any / Element）放行时成立。元素有 `line()` 就给 `elementLine`
   * （Intersect 操作数 / Perpendicular 目标线）；没有 `line()` 只有 `arc()`（ELBO / BEND / RTOR / CTOR）时给
   * `elementArc`（`edgpicktype.pmlobj` 647–680 的 ELEMENT 分支就是 `line()` 不成再 `arc()`）——**只在 Intersect**，
   * Perpendicular 那一路 E3D 给的是点到点（§39.3）。命中点仍是表面点。
   */
  function elementPickAsOperand(base: PickHit, refno: string | null): PickHit | null {
    const layer = measurementStyle.state.measurementPickLayer;
    if (layer.filter !== 'any' && layer.filter !== 'element') return null;
    const perpendicularWaiting = measurementStyle.state.perpendicularTo && store.currentXeokitDistanceDraft.value !== null;
    const wantsOperand = layer.pickType === 'intersect' || perpendicularWaiting;
    if (!wantsOperand) return null;
    const elementLine = elementLineForRefno(refno, base.objectId);
    if (elementLine) {
      return {
        ...base,
        source: 'mesh_pick_point',
        candidateId: `element-line:${refno}`,
        refno,
        label: ELEMENT_LINE_LABEL,
        elementLine,
        sourcePriority: measurementStyle.state.measurementPickSources.position?.priority,
      };
    }
    // 弧只在 Intersect 下是操作数：Perpendicular 那一路 E3D 对 ELBO / BEND / RTOR / CTOR 都给点到点
    // （`getLine()` / `getPlane()` 两档都空，golden MD §39.3），这时拾中的就是普通表面点。
    if (layer.pickType !== 'intersect') return null;
    const elementArc = elementArcForRefno(refno);
    if (!elementArc) return null;
    return {
      ...base,
      source: 'mesh_pick_point',
      candidateId: `element-arc:${refno}`,
      refno,
      label: ELEMENT_ARC_OPERAND_LABEL,
      elementArc,
      sourcePriority: measurementStyle.state.measurementPickSources.position?.priority,
    };
  }

  /**
   * 给同一元素的表面点 / Item 原点候选挂上 `elementLine` / `elementArc`。Any / Element 过滤器 × Intersect 下表面点本不放行
   * （表面点只在 Cursor 类型放行，2026-09-16 起 Any 与 Element 同一口径），但 E3D 在元素类拾取模式下拾中元素任意处
   * 都回 ELEMENT 再 `line()` / `arc()`，所以这时把表面点当元素拾取（特征类 `element`）——元素两者都没有时照样当元素拾中，
   * 交给求交会话按 E3D「Unable to convert item into a line or plane」拒收且不消耗这一击。
   * `elementLine` 由 Perpendicular（`resolvePerpendicularTargetFromHit`，目标线）与 Intersect 共用；
   * `elementArc` 只有 Intersect 消费（`intersectOperandFromHit`），所以只在那时才算——它要取一次目录属性。不改 Snap。
   */
  function attachElementGeometry(candidates: MeasurementPickCandidate[], refno: string | null): MeasurementPickCandidate[] {
    if (candidates.length === 0) return candidates;
    const layer = measurementStyle.state.measurementPickLayer;
    const asElementPick = layer.pickType === 'intersect' && (layer.filter === 'element' || layer.filter === 'any');
    const elementLine = elementLineForRefno(refno, candidates[0]!.objectId);
    const elementArc = elementLine || layer.pickType !== 'intersect' ? null : elementArcForRefno(refno);
    if (!elementLine && !elementArc && !asElementPick) return candidates;
    return candidates.map((candidate) => ({
      ...candidate,
      ...(elementLine ? { elementLine } : {}),
      ...(elementArc ? { elementArc } : {}),
      ...(asElementPick && candidate.source === 'mesh_pick_point' ? { feature: 'element' as const } : {}),
    }));
  }

  /**
   * E3D Graphics 拾取（`stdGraphics` / `pickdetail`）的候选：从光标命中构件的已加载
   * 网格派生绘制边（线候选）与面（平面候选）。网格特征按 objectId + 世界矩阵缓存；
   * 只有拾取过滤器放行 Graphics 特征时才分析（`Any` 按 E3D `stdAny` 不拾细节图形）。
   */
  const GRAPHICS_FEATURE_CACHE_LIMIT = 32;
  const graphicsFeatureCache = new Map<string, MeshGraphicsFeatures>();

  function meshGraphicsFeaturesFor(objectId: string): MeshGraphicsFeatures | null {
    const layer = dtxLayerRef.value;
    const data = layer?.getObjectGeometryData?.(objectId);
    if (!data) return null;
    const matrix = data.matrix.elements;
    const key = `${objectId}|${matrix.map((v) => v.toPrecision(9)).join(',')}`;
    const cached = graphicsFeatureCache.get(key);
    if (cached) {
      graphicsFeatureCache.delete(key);
      graphicsFeatureCache.set(key, cached);
      return cached;
    }
    const position = data.geometry.getAttribute('position');
    if (!position) return null;
    const index = data.geometry.getIndex();
    const features = analyseMeshGraphics({
      positions: position.array as ArrayLike<number>,
      indices: index ? (index.array as ArrayLike<number>) : null,
      matrix,
    });
    graphicsFeatureCache.set(key, features);
    if (graphicsFeatureCache.size > GRAPHICS_FEATURE_CACHE_LIMIT) {
      const oldest = graphicsFeatureCache.keys().next().value;
      if (oldest !== undefined) graphicsFeatureCache.delete(oldest);
    }
    return features;
  }

  function buildGraphicsCandidates(
    base: PickHit | null,
    cursor: Readonly<{ x: number; y: number }>,
    camera: Camera,
    rect: Readonly<{ width: number; height: number }>,
  ): MeasurementPickCandidate[] {
    if (!base || base.source !== 'mesh_pick_point') return [];
    const setting = measurementStyle.state.measurementPickSources.mesh_graphics;
    if (!sourceNeedsHoverData(setting)) return [];
    const layer = measurementStyle.state.measurementPickLayer;
    if (
      !measurementPickFilterAdmits(layer.filter, layer.pickType, 'graphics-line')
      && !measurementPickFilterAdmits(layer.filter, layer.pickType, 'graphics-plane')
    ) {
      return [];
    }
    const features = meshGraphicsFeaturesFor(base.objectId);
    if (!features) return [];
    if (!(rect.width > 0) || !(rect.height > 0)) return [];
    const raycaster = new Raycaster();
    raycaster.setFromCamera(
      new Vector2((cursor.x / rect.width) * 2 - 1, -(cursor.y / rect.height) * 2 + 1),
      camera,
    );
    return buildGraphicsPickCandidates({
      objectId: base.objectId,
      entityId: base.entityId,
      features,
      hitPoint: base.worldPos,
      hitTriangle: base.triangle ?? null,
      ray: { origin: raycaster.ray.origin, direction: raycaster.ray.direction },
      cursor,
      camera,
      rect,
      edgeThresholdPx: setting.thresholdPx,
    });
  }

  /**
   * E3D Aid 过滤器（`stdAid` → `DESIGNAID`）：会话里可见的辅助线 / 面。辅助不依赖光标命中模型
   * （E3D 拾的是画出来的 aid 图形），所以不看 `base`；只在过滤器放行 `aid` 特征时算。
   * 几何在设计 World（米）里求：线取离拾取射线最近处当控制点，面取射线 ∩ 面且落在画出的矩形内。
   */
  function buildDesignAidCandidates(
    canvas: HTMLCanvasElement,
    cursor: Readonly<{ x: number; y: number }>,
  ): MeasurementPickCandidate[] {
    const setting = measurementStyle.state.measurementPickSources.design_aid;
    if (!sourceNeedsHoverData(setting)) return [];
    const layer = measurementStyle.state.measurementPickLayer;
    if (!measurementPickFilterAdmits(layer.filter, layer.pickType, 'aid')) return [];
    const aids = measurementAids.visibleAids.value;
    if (aids.length === 0) return [];
    const ray = designPickRay(canvas, cursor);
    if (!ray) return [];
    return buildDesignAidPickCandidates({
      aids,
      ray,
      toScene: (point) => designMetersToSceneWorld(tupleToVector(point), dtxLayerRef),
    });
  }

  // ── E3D DPOINT：悬停构件属主链上的设计点（DPSE → DPCA / DPCY） ──
  /** 已发起过设计点查询的悬停 refno（叶子）。 */
  const requestedDesignPointRefnos = new Set<string>();
  /** 每个 host（DPSE 属主候选）名下已解出的设计点；空数组 = 查过没有。 */
  const designPointsByHost = new Map<string, LoadedDesignPoint[]>();
  const designPointErrorByHost = new Map<string, string>();
  /** 属主链上各节点的类型（同一 STRU 下换着悬停不同叶子时不再重查属主）。 */
  const designPointNounCache: DesignPointNounCache = new Map();

  /**
   * 悬停到构件时按 E3D 口径找它的设计点：拾中的 `item` 是 DPSE 的属主（EQUI / STRU / FRMW …），
   * 而 Web 悬停给的是有几何的叶子，所以从叶子沿属主链往上到 ZONE 之下逐个 host 查一次
   * （`tree.children` → DPSE → `tree.children` → DPCA / DPCY → `uiAttr` → 属主 `ptset.world_transform`），
   * 结果按 host 缓存；只在设计点点源开着、且拾取过滤器放行 DPOINT（Any / Ppoint）时才查。
   */
  function ensureDesignPointsForRefno(refno: string | null): void {
    if (!refno) return;
    if (!sourceNeedsHoverData(measurementStyle.state.measurementPickSources.design_point)) return;
    const layer = measurementStyle.state.measurementPickLayer;
    if (!measurementPickFilterAdmits(layer.filter, layer.pickType, 'dpoint')) return;
    if (requestedDesignPointRefnos.has(refno)) return;
    requestedDesignPointRefnos.add(refno);
    const source = getModelSource();
    let dbno = 0;
    try {
      dbno = getDbnumByRefno(refno);
    } catch {
      dbno = 0;
    }
    designPointHostChain(refno, source.tree, designPointNounCache)
      .then(async (hosts: DesignPointHost[]) => {
        for (const host of hosts) {
          if (designPointsByHost.has(host.refno)) continue;
          designPointsByHost.set(host.refno, []);
          const result = await loadDesignPointsOfHost(host, {
            tree: source.tree,
            attributes: source.attributes,
            keypoints: source.keypoints,
            dbno,
          });
          designPointsByHost.set(host.refno, [...result.points]);
          if (result.errors.length > 0) designPointErrorByHost.set(host.refno, result.errors.join('；'));
          else designPointErrorByHost.delete(host.refno);
          if (result.points.length > 0) requestRender?.();
        }
      })
      .catch((error: unknown) => {
        designPointErrorByHost.set(refno, error instanceof Error ? error.message : String(error));
      });
  }

  /**
   * E3D DPOINT 候选：缓存里所有 host 的设计点（与 P-Point 一样是全局候选，不看光标落在哪个对象上）。
   * 位置 World mm → 设计米 → 场景；方向同样换到场景系。只在过滤器放行 DPOINT 时给。
   */
  function buildDesignPointCandidates(): MeasurementPickCandidate[] {
    const setting = measurementStyle.state.measurementPickSources.design_point;
    if (!sourceNeedsHoverData(setting)) return [];
    const layer = measurementStyle.state.measurementPickLayer;
    if (!measurementPickFilterAdmits(layer.filter, layer.pickType, 'dpoint')) return [];
    const points: LoadedDesignPoint[] = [];
    for (const list of designPointsByHost.values()) points.push(...list);
    if (points.length === 0) return [];
    return buildDesignPointPickCandidates({
      points,
      toScene: (worldMm) => designMetersToSceneWorld(
        new Vector3(worldMm[0] / 1000, worldMm[1] / 1000, worldMm[2] / 1000),
        dtxLayerRef,
      ),
    });
  }

  /** 元素当 Intersect / Perpendicular 操作数时的线名（E3D `line()` = P1 → P2）；命令条前缀元素类型 → `CYLI 轴线（P1 → P2）`。 */
  const ELEMENT_LINE_LABEL = '轴线（P1 → P2）';
  /** 弧当 Intersect 操作数时拾中的是弧本身 → `ELBO 中心线弧（P1 → P2）`。Perpendicular 不用弧（E3D 给点到点，§39.3）。 */
  const ELEMENT_ARC_OPERAND_LABEL = '中心线弧（P1 → P2）';

  /** 端点校正容差的下限：设计空间 2 mm，换成场景单位（全局模型矩阵可能带缩放）。 */
  const TUBING_END_TOLERANCE_DESIGN_M = 0.002;

  /**
   * E3D TUBING 拾取：光标射线命中直管对象（noun `TUBI` / gen-model `is_tubi`）时，从对象的
   * 局部包围盒 × 放置矩阵派生管身轴线（gen-model 单位圆柱：局部 z ∈ [0, 1]，缩放 (外径, 外径, 长度)），
   * 再把两端吸到 ptset 缓存里邻接构件的 P-Point 上（E3D `EDGTUBING.line` 以 leave / arrive 位置定义
   * 管线，而不是用隐含管长）。产出一条线候选：控制点 = 轴线上离射线最近处（`EDGTUBING.exact`），
   * `segment` = 整条轴线（Snap 取近端、Mid-Point / Fraction / Proportion / Distance 沿线派生、Intersect 转 LINE）。
   * 只在拾取过滤器放行 TUBING（Any / Element）时分析。
   *
   * E3D `EDGTUBING.line` 跳过 ATTA（管线从构件 leave 直到下一个非 ATTA 构件的 arrive），而 gen-model 在每个
   * ATTA 处把直管断成两段对象：拾中段的某一端校正到了 ATTA 的 P-Point 时，把同一构件下与之共线、
   * 端点相接的另一段（们）接上，合成 E3D 那一条线（`mergeTubingAxisAcrossPassThrough`）。
   */
  function buildTubingAxisCandidates(
    base: PickHit | null,
    cursor: Readonly<{ x: number; y: number }>,
    camera: Camera,
    rect: Readonly<{ width: number; height: number }>,
  ): MeasurementPickCandidate[] {
    if (!base || base.source !== 'mesh_pick_point') return [];
    const setting = measurementStyle.state.measurementPickSources.tubing_axis;
    if (!sourceNeedsHoverData(setting)) return [];
    const layer = measurementStyle.state.measurementPickLayer;
    if (!measurementPickFilterAdmits(layer.filter, layer.pickType, 'tubing')) return [];
    const refno = refnoFromObjectId(base.objectId);
    if (!isTubingObject(base.objectId, refno)) return [];
    const axis = tubingAxisForObject(base.objectId);
    if (!axis) return [];
    if (!(rect.width > 0) || !(rect.height > 0)) return [];

    // 邻接 P-Point：ptset 缓存里离轴线两端在容差内的点（hover 分支时成员点集已经在缓存里）。
    // noun 优先取点集响应带回的（ATTA 没有几何、不在 DTX 登记里），再回落 refno → noun 查找。
    const points: TubingAxisEndPoint[] = ptsetSnap.getCandidates().map((candidate) => {
      const noun = candidate.noun ?? nounForRefno(candidate.refno);
      return {
        position: [candidate.worldPos[0], candidate.worldPos[1], candidate.worldPos[2]] as TubingVec3,
        label: `${noun ? `${noun} ` : ''}P-Point #${candidate.number}`,
        noun,
      };
    });
    const origin = designMetersToSceneWorld(new Vector3(0, 0, 0), dtxLayerRef);
    const sceneUnitsPerDesignMetre = designMetersToSceneWorld(new Vector3(1, 0, 0), dtxLayerRef).distanceTo(origin) || 1;
    const minimumTolerance = TUBING_END_TOLERANCE_DESIGN_M * sceneUnitsPerDesignMetre;
    const tolerance = tubingEndTolerance(axis, minimumTolerance);
    const refined = refineTubingAxisEnds(axis, points, tolerance);

    // 某一端落在 ATTA 上才去找同一构件的其它直管段；其余情形不读别的对象的几何。
    const hit: TubingAxisPiece = { id: base.objectId, axis: refined };
    const others: TubingAxisPiece[] = isTubingPassThroughPoint(refined.startPoint) || isTubingPassThroughPoint(refined.endPoint)
      ? (refno ? listTubingObjectIds(refno) : [])
        .filter((objectId) => objectId !== base.objectId)
        .flatMap((objectId) => {
          const pieceAxis = tubingAxisForObject(objectId);
          if (!pieceAxis) return [];
          return [{ id: objectId, axis: refineTubingAxisEnds(pieceAxis, points, tubingEndTolerance(pieceAxis, minimumTolerance)) }];
        })
      : [];
    const merged = mergeTubingAxisAcrossPassThrough(hit, others, { tolerance });

    const raycaster = new Raycaster();
    raycaster.setFromCamera(
      new Vector2((cursor.x / rect.width) * 2 - 1, -(cursor.y / rect.height) * 2 + 1),
      camera,
    );
    const candidate = buildTubingAxisCandidate({
      objectId: base.objectId,
      entityId: base.entityId,
      axis: merged,
      ray: { origin: raycaster.ray.origin, direction: raycaster.ray.direction },
    });
    return candidate ? [candidate] : [];
  }

  /**
   * 直管 / 基本体对象的轴线：局部包围盒 × 放置矩阵（`tubingAxisFromBounds`）；不是已加载对象或几何退化时为 null。
   * `acceptBounds` 先审局部包围盒——不是基本体自己局部帧里的形状（例如烘在世界帧的实体）就不当轴线。
   */
  function tubingAxisForObject(
    objectId: string,
    options?: Readonly<{ acceptBounds?: (bounds: Readonly<{ min: TubingVec3; max: TubingVec3 }>) => boolean }>,
  ): TubingAxis | null {
    const data = dtxLayerRef.value?.getObjectGeometryData?.(objectId);
    if (!data) return null;
    if (!data.geometry.boundingBox) data.geometry.computeBoundingBox();
    const bounds = data.geometry.boundingBox;
    if (!bounds) return null;
    const localBounds = { min: bounds.min.toArray() as unknown as TubingVec3, max: bounds.max.toArray() as unknown as TubingVec3 };
    if (options?.acceptBounds && !options.acceptBounds(localBounds)) return null;
    return tubingAxisFromBounds({ bounds: localBounds, matrix: data.matrix.elements });
  }

  /** 当前 E3D 拾取层（过滤器 × 拾取类型），喂给候选解析做准入。 */
  function pickLayerGate(): Readonly<{ filter: MeasurementPickLayerConfig['filter']; pickType: MeasurementPickTypeId }> {
    const layer = measurementStyle.state.measurementPickLayer;
    return { filter: layer.filter, pickType: layer.pickType };
  }

  /** 光标处的拾取射线，换到设计 World（米）——内核的控制点 / 射线∩面都在这个系里算。 */
  function designPickRay(
    canvas: HTMLCanvasElement,
    cursor: Readonly<{ x: number; y: number }>,
  ): Readonly<{ origin: PickVec3; direction: PickVec3 }> | null {
    const camera = dtxViewerRef.value?.camera;
    if (!camera) return null;
    const rect = canvas.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return null;
    const raycaster = new Raycaster();
    raycaster.setFromCamera(
      new Vector2((cursor.x / rect.width) * 2 - 1, -(cursor.y / rect.height) * 2 + 1),
      camera,
    );
    const origin = raycaster.ray.origin.clone();
    const direction = raycaster.ray.direction.clone();
    if (!Number.isFinite(origin.lengthSq()) || direction.lengthSq() <= 1e-24) return null;
    return {
      origin: vec3ToTuple(sceneWorldToDesignMeters(origin, dtxLayerRef)),
      direction: vec3ToTuple(sceneDirectionToDesign(origin, direction, dtxLayerRef)),
    };
  }

  /**
   * E3D 拾取类型派生（`EDGPICKTYPE.snap / exact / distance / proportion / fraction`，
   * 内核 `derivePickPosition`）：把拾中候选换到设计 World（米）交给内核，再把派生位置
   * 换回场景坐标。点候选只有 Distance 会动（沿 P-Point 方向偏移，E3D `pPosition.offset`）；
   * 线候选（PLINE / TUBING 轴 / 网格边）按拾取射线在线上的控制点派生；Significant Snaps
   * 开着且线带中间显著点时先取控制点所在的那一段（E3D `intermediates`）。
   * Intersect 要两次拾取，流程尚未接入，这里原样放行。派生失败（射线与线平行等）也原样放行。
   */
  function applyPickTypeDerivation(
    hit: PickHit,
    candidate: MeasurementPickCandidate,
    canvas: HTMLCanvasElement,
    cursor: Readonly<{ x: number; y: number }>,
  ): PickHit {
    const layer = measurementStyle.state.measurementPickLayer;
    if (layer.pickType === 'intersect') return hit;
    const kernelType: PickDerivationType = layer.pickType;
    const toDesign = (v: Vector3): PickVec3 => vec3ToTuple(sceneWorldToDesignMeters(v, dtxLayerRef));

    let geometry: PickGeometry;
    const ray = designPickRay(canvas, cursor);
    if (candidate.segment) {
      if (!ray) return hit;
      const segment = selectSignificantSubSegment(candidate.segment, layer.significantSnaps, ray, toDesign);
      geometry = { kind: 'segment', start: toDesign(segment.start), end: toDesign(segment.end) };
    } else if (candidate.plane) {
      // 面候选（Graphics facet）：所有单击拾取类型都回 射线 ∩ 平面（E3D `GRAPHICS` PLANE 分支）。
      if (!ray) return hit;
      geometry = {
        kind: 'plane',
        position: toDesign(candidate.plane.position),
        normal: vec3ToTuple(sceneDirectionToDesign(candidate.plane.position, candidate.plane.normal, dtxLayerRef)),
      };
    } else {
      // 点候选：除 Distance 外所有拾取类型都回它自己（E3D PPOINT / DPOINT / Aid POSITION 口径）。
      if (kernelType !== 'distance') return hit;
      geometry = {
        kind: 'point',
        position: toDesign(hit.worldPos),
        direction: hit.direction
          ? vec3ToTuple(sceneDirectionToDesign(hit.worldPos, hit.direction, dtxLayerRef))
          : null,
      };
    }

    const result = derivePickPosition({
      type: kernelType,
      geometry,
      ray,
      distance: layer.values.distanceMm / 1000,
      fraction: layer.values.fraction,
      proportion: layer.values.proportion,
    });
    if (!result.ok) return hit;

    const worldPos = designMetersToSceneWorld(tupleToVector(result.position), dtxLayerRef);
    if (worldPos.distanceToSquared(hit.worldPos) <= 1e-18) return hit;
    const token = measurementPickTypePromptToken(layer.pickType, layer.values);
    return {
      ...hit,
      worldPos,
      label: hit.label ? `${hit.label} · ${token}` : token,
      derived: { pickType: layer.pickType, from: hit.worldPos.clone() },
    };
  }

  /** 去掉 `applyPickTypeDerivation` 缀在标签后的 ` · <拾取类型>` 记号（当前拾取层的那一个）。 */
  function stripPickTypeToken(label: string): string {
    const layer = measurementStyle.state.measurementPickLayer;
    const suffix = ` · ${measurementPickTypePromptToken(layer.pickType, layer.values)}`;
    return label.endsWith(suffix) ? label.slice(0, -suffix.length) : label;
  }

  // ── E3D Intersect 拾取类型：一个测量点 = 两（三）次子拾取求交 ──
  /** 当前求交会话（设计 World 几何）；`intersectOrdinal` 是 `Intersection[n]` 的 n，响应式给提示条用。 */
  let intersectSession: IntersectPickSession = EMPTY_INTERSECT_SESSION;
  const intersectOrdinal = ref(1);

  function setIntersectSession(next: IntersectPickSession): void {
    intersectSession = next;
    intersectOrdinal.value = intersectPickOrdinal(next);
  }

  function clearIntersectSession(): boolean {
    const hadPending = intersectSession.operands.length > 0;
    setIntersectSession(EMPTY_INTERSECT_SESSION);
    return hadPending;
  }

  function isIntersectPickType(): boolean {
    return measurementStyle.state.measurementPickLayer.pickType === 'intersect';
  }

  /** 这一击拾中的是元素的中心线弧（ELBO / BEND 没有 `line()`）时，它就是 E3D 的 ARC 操作数。 */
  function intersectArcOfHit(hit: PickHit): PickHit['elementArc'] | null {
    if (hit.segment || hit.elementLine || hit.plane || hit.direction) return null;
    return hit.elementArc ?? null;
  }

  /**
   * 把拾中候选的几何换到设计 World，按 `EDGPICKTYPE.intersect` 的分型转成 LINE / PLANE / ARC 操作数。
   * 线候选自己的 `segment` 优先；没有时，拾中的元素按 E3D `edgTypes.attribute(noun).line(item)` 用它的
   * P1 → P2（`elementLine`）当 LINE，`line()` 未设再按 `arc()` 用中心线弧（`elementArc`）当 ARC——这就是
   * E3D 里 ELEMENT 类型的 `intersect()` 分支（`edgpicktype.pmlobj` 631–681）。
   * ARC 的 `picked` 是 E3D 的 `!pick.intersection(!arcPlane)`：拾中这条弧的那次射线落在弧所在平面上的点，
   * 两个交点时按它取近的（同上 891–904）。射线缺席 / 与弧面平行时退回这一击的表面点。
   */
  function intersectOperandFromHit(hit: PickHit, ray: PickRay | null): IntersectOperand | null {
    const toDesign = (v: Vector3): PickVec3 => vec3ToTuple(sceneWorldToDesignMeters(v, dtxLayerRef));
    const toDesignDir = (origin: Vector3, v: Vector3): PickVec3 => vec3ToTuple(sceneDirectionToDesign(origin, v, dtxLayerRef));
    const line = hit.segment ?? hit.elementLine ?? null;
    const elementArc = intersectArcOfHit(hit);
    let arc: Readonly<{ center: PickVec3; normal: PickVec3; radius: number; picked: PickVec3 }> | null = null;
    if (elementArc) {
      const center = toDesign(elementArc.center);
      const normal = toDesignDir(elementArc.center, elementArc.normal);
      const rim = toDesign(elementArc.rim);
      const picked = (ray ? rayPlaneIntersection(ray, { position: center, normal }) : null) ?? toDesign(hit.worldPos);
      arc = { center, normal, radius: Math.hypot(rim[0] - center[0], rim[1] - center[1], rim[2] - center[2]), picked };
    }
    return intersectOperandFromGeometry({
      segment: line ? { start: toDesign(line.start), end: toDesign(line.end) } : null,
      plane: hit.plane
        ? { position: toDesign(hit.plane.position), normal: toDesignDir(hit.plane.position, hit.plane.normal) }
        : null,
      arc,
      position: toDesign(hit.worldPos),
      direction: hit.direction ? toDesignDir(hit.worldPos, hit.direction) : null,
    });
  }

  /**
   * 交点作为测量点：位置换回场景坐标，几何字段清空（E3D 回的是 POSITION，不再带线 / 面）。
   * 交点是**算出来的**，不是拾中的那个表面点——标 `exactPosition`，别因为拾元素用了表面点就把记录写成近似。
   * （裸表面点转不成操作数，元素线 / 中心线弧 / P-Point 向量 / p-line / 设计辅助都是后端给的精确几何；
   * Graphics 的边 / 面来自 DTX 网格，但它们与元素几何分属不同过滤器、混不到一次求交里，且 Web 现在别处也不把它们当近似。）
   */
  function intersectionHit(lastHit: PickHit, position: PickVec3): PickHit {
    const worldPos = designMetersToSceneWorld(tupleToVector(position), dtxLayerRef);
    const {
      direction: _d, circle: _c, arc: _a, segment: _s, plane: _p, triangle: _t, elementLine: _el, elementArc: _ea, ...rest
    } = lastHit;
    return {
      ...rest,
      worldPos,
      label: '交点',
      derived: { pickType: 'intersect', from: lastHit.worldPos.clone() },
      exactPosition: true,
    };
  }

  const INTERSECT_OPERAND_KIND_TEXT = { line: '线', plane: '面', arc: '弧' } as const;

  function intersectPendingText(session: IntersectPickSession): string {
    const items = session.labels.map((label, index) => {
      const kind = session.operands[index]?.kind ?? 'line';
      return `${index + 1}. ${measurementDisplayLabel(label) || '所选项'}（${INTERSECT_OPERAND_KIND_TEXT[kind]}）`;
    });
    return `求交已选 ${items.join('、')}，再选一项`;
  }

  /**
   * Intersect 子拾取（点击）：把这一击转成操作数喂给会话。返回交点命中 = 这一击产生测量点；
   * 返回 null = 还在等下一次子拾取或这一击被拒（原因已写进 pickPointMessage）。
   */
  function consumeIntersectSubPick(hit: PickHit, ray: PickRay | null): PickHit | null {
    // 元素当线 / 弧用时，操作数标签写成它的轴线 / 中心线弧而不是「模型表面点」（E3D 这一击拾的是元素本身）。
    const usesElementLine = !hit.segment && Boolean(hit.elementLine);
    const elementOperandLabel = usesElementLine
      ? ELEMENT_LINE_LABEL
      : intersectArcOfHit(hit) ? ELEMENT_ARC_OPERAND_LABEL : null;
    const label = formatMeasurementSnapLabel({
      label: elementOperandLabel ?? hit.label,
      noun: nounForRefno(hit.refno ?? null),
      refno: hit.refno,
    });
    const step = advanceIntersectPick(intersectSession, intersectOperandFromHit(hit, ray), label);
    setIntersectSession(step.session);
    if (step.status === 'resolved') {
      pickPointMessage.value = null;
      return intersectionHit(hit, step.position);
    }
    if (step.status === 'need-more') {
      pickPointMessage.value = intersectPendingText(step.session);
      return null;
    }
    // 被拒的一击对应 E3D 的 `!!alert.*`：2,870 / 2,874 与「与弧无交点」是 warning（`alert.warning` /
    // `messageFile.warning`），「Unable to convert…」是 `alert.error`——写提示条之外再发 toast（决策 d-343）。
    raiseMeasurementAlert(
      `${step.message}${step.session.operands.length > 0 ? `；${intersectPendingText(step.session)}` : ''}`,
      step.level,
    );
    return null;
  }

  /** Intersect 悬停预览：已有操作数时，用当前悬停项试算交点，成了就把命中挪到交点上（不改会话）。 */
  function previewIntersectHit(hit: PickHit, ray: PickRay | null): PickHit {
    if (intersectSession.operands.length === 0) return hit;
    const step = advanceIntersectPick(intersectSession, intersectOperandFromHit(hit, ray));
    if (step.status !== 'resolved') return hit;
    return { ...intersectionHit(hit, step.position), label: '交点（预览）' };
  }

  // ── E3D「Angle 2 Lines」（`EDGPICKPACKET.measureLineAngleArc`）：两次拾取（线；线或面）出一条 ARC ──
  /** 已选的第一条线（设计 World）；`lineAnglePendingLabel` 响应式给提示条 / 结果卡用。 */
  let lineAnglePending: Readonly<{ operand: LineAngleLineOperand; label: string; hit: PickHit }> | null = null;
  const lineAnglePendingLabel = ref<string | null>(null);

  const LINE_ANGLE_MESSAGES = {
    firstMustBeLine: '请先选一条网格边、型材线或轴线',
    secondNotConvertible: '请再选一条线或一个面',
  } as const;

  function isTwoLineAngleMode(): boolean {
    return store.toolMode.value === 'xeokit_measure_angle'
      && measurementStyle.state.angleMeasureVariant === 'two-line';
  }

  function clearLineAnglePending(): boolean {
    const hadPending = lineAnglePending !== null;
    lineAnglePending = null;
    lineAnglePendingLabel.value = null;
    return hadPending;
  }

  /** 两线夹角的操作数标签：元素当线用时写它的轴线，不写「模型表面点」（同 Intersect）。 */
  function lineAngleOperandLabel(hit: PickHit): string {
    const usesElementLine = !hit.segment && Boolean(hit.elementLine);
    return formatMeasurementSnapLabel({
      label: usesElementLine ? ELEMENT_LINE_LABEL : hit.label,
      noun: nounForRefno(hit.refno ?? null),
      refno: hit.refno,
    }) || MEASUREMENT_PICK_SOURCE_LABELS[hit.source] || '拾中项';
  }

  /**
   * 把这一击换成两线夹角的操作数（设计 World，内核 `lineAngleOperandFromGeometry`）：Graphics 边 / PLINE / 轴线 /
   * 元素 `line()` → LINE，Graphics 面 / Aid 面 → PLANE；**带方向的点**（P-Point / DPOINT）第一击是过该点的线（`getLine()`，同 Intersect），
   * **第二击是过该点、Z 沿其方向的面**（E3D `EDGPOSITIONDATA.getPlane()` 的 PPOINT / DPOINT 分支，同 §29 Perpendicular to 的取法）。
   * 线操作数另带用户拾中的位置（E3D `EDGPOSITIONDATA.position`，决定臂朝哪一侧）。
   */
  function lineAngleOperandFromHit(hit: PickHit, role: 'first' | 'second'): LineAngleReferenceOperand | null {
    const toDesign = (v: Vector3): PickVec3 => vec3ToTuple(sceneWorldToDesignMeters(v, dtxLayerRef));
    const toDesignDir = (origin: Vector3, v: Vector3): PickVec3 => vec3ToTuple(sceneDirectionToDesign(origin, v, dtxLayerRef));
    const line = hit.segment ?? hit.elementLine ?? null;
    return lineAngleOperandFromGeometry({
      segment: line ? { start: toDesign(line.start), end: toDesign(line.end) } : null,
      plane: hit.plane
        ? { position: toDesign(hit.plane.position), normal: toDesignDir(hit.plane.position, hit.plane.normal) }
        : null,
      position: toDesign(hit.worldPos),
      direction: hit.direction ? toDesignDir(hit.worldPos, hit.direction) : null,
      picked: toDesign(hit.worldPos),
    }, role);
  }

  /** 由内核算出的设计 World 位置合成测量点（`worldPos` 换回场景坐标，来源信息沿用那一击）。 */
  function lineAngleMeasurementPoint(hit: PickHit, designPos: PickVec3, label: string | null): MeasurementPoint {
    return {
      entityId: hit.entityId,
      worldPos: vec3ToTuple(designMetersToSceneWorld(tupleToVector(designPos), dtxLayerRef)),
      designWorldPos: [designPos[0], designPos[1], designPos[2]],
      sourceInfo: {
        source: hit.source,
        candidateId: hit.candidateId,
        refno: hit.refno ?? refnoFromObjectId(hit.objectId),
        label,
      },
    };
  }

  function lineAngleFailureText(reason: string): string {
    switch (reason) {
      case 'parallel-lines':
        return '两线平行，请重选第一条线';
      case 'line-parallel-to-plane':
        return '线与面平行且不相交，请重选第一条线';
      default:
        return '无法计算夹角，请重选第一条线';
    }
  }

  /**
   * 两线夹角的一击。第一击必须是线（E3D `stdGraphics('first line')` + `EDGE`），第二击线或面
   * （`'second line or plane'` + `FACET EDGE`）；凑齐就走 `gmfArc.radius2Lines` 落一条角度记录——
   * 弧心 = 交点（异面取第一条线上最近点），两条臂 = 弧半径处的端点，与三点角同一张结果表。
   * 造不出 ARC（平行）时 E3D `alert.error` 后重新从第一击开始，Web 同样丢掉第一条线回第 1 步。
   */
  function handleLineAnglePick(canvas: HTMLCanvasElement, e: PointerEvent, hit: PickHit | null, missOnModelWithoutPick: boolean): void {
    if (!hit) {
      if (missOnModelWithoutPick) {
        updateHoverFeedback(canvas, e, null);
        requestRender?.();
        return;
      }
      // 点空白：放弃已选的第一条线。
      if (clearLineAnglePending()) pickPointMessage.value = null;
      clearHoverFeedback();
      syncFromStore();
      requestRender?.();
      return;
    }
    const operand = lineAngleOperandFromHit(hit, lineAnglePending ? 'second' : 'first');
    const label = lineAngleOperandLabel(hit);
    if (!lineAnglePending) {
      if (!operand || operand.kind !== 'line') {
        pickPointMessage.value = LINE_ANGLE_MESSAGES.firstMustBeLine;
        updateHoverFeedback(canvas, e, hit);
        requestRender?.();
        return;
      }
      lineAnglePending = { operand, label, hit };
      lineAnglePendingLabel.value = label;
      pickPointMessage.value = null;
      updateHoverFeedback(canvas, e, hit);
      requestRender?.();
      return;
    }
    if (!operand) {
      pickPointMessage.value = LINE_ANGLE_MESSAGES.secondNotConvertible;
      updateHoverFeedback(canvas, e, hit);
      requestRender?.();
      return;
    }
    const first = lineAnglePending;
    const built = buildLineAngle(first.operand, operand);
    if (!built.ok) {
      // E3D `gphanglemeasure` 的 `alert.error('An angular dimension could not be constructed …')`。
      clearLineAnglePending();
      clearHoverFeedback();
      raiseMeasurementAlert(lineAngleFailureText(built.reason), 'error');
      syncFromStore();
      requestRender?.();
      return;
    }
    const rec = lineAngleRecord(built.value, first, { hit, label, kind: operand.kind });
    pickPointMessage.value = null;
    clearLineAnglePending();
    store.addXeokitAngleMeasurement(rec);
    syncFromStore();
    updateSelectionBinding(rec.id);
    requestRender?.();
  }

  function lineAngleRecord(
    value: LineAngleValues,
    first: Readonly<{ label: string; hit: PickHit }>,
    second: Readonly<{ hit: PickHit; label: string; kind: 'line' | 'plane' }>,
  ): XeokitAngleMeasurementRecord {
    const rootLabel = value.kind === 'line-plane'
      ? (value.inPlane ? '线在面内' : '线与面的交点')
      : (value.skew ? '异面：第一条线上离第二条最近的点' : '两线交点');
    const corner = lineAngleMeasurementPoint(first.hit, value.root, rootLabel);
    const origin = lineAngleMeasurementPoint(first.hit, lineAngleArmEnd(value, 'first'), first.label);
    const target = lineAngleMeasurementPoint(second.hit, lineAngleArmEnd(value, 'second'), second.label);
    return {
      id: nowId('xang'),
      kind: 'angle',
      origin,
      corner,
      target,
      visible: true,
      approximate: hasApproximatePoint(origin, corner, target),
      createdAt: Date.now(),
      lineAngle: {
        kind: value.kind,
        angleDeg: value.angleDeg,
        direction1: [value.direction1[0], value.direction1[1], value.direction1[2]],
        direction2: [value.direction2[0], value.direction2[1], value.direction2[2]],
        skew: value.skew,
        inPlane: value.inPlane,
        firstLabel: first.label,
        secondLabel: second.kind === 'plane' ? `${second.label}（面）` : second.label,
      },
      sourceAnnotationId: store.activeAnnotationContext.value?.id,
      sourceAnnotationType: store.activeAnnotationContext.value?.type,
    };
  }

  // ── Web 增强「最短距离」（结果卡 Distance 下拉 `Shortest`，决策 d-619）：两次拾取（点 / 线 / 面）出两个 witness ──
  // 不是 E3D parity：E3D 产品里的 Measure Shortest 永远是两拾中点距离（golden MD §32 / §33）；这里落的是
  // `gmfLine.shortest` 里产品进不去的分支（`src/measurement/kernel/shortestDistance.ts`）。
  /** 已选的第一项（设计 World）；`shortestPendingLabel` 响应式给提示条 / 结果卡用。 */
  let shortestPending: Readonly<{ operand: ShortestOperand; label: string; hit: PickHit }> | null = null;
  const shortestPendingLabel = ref<string | null>(null);

  function isShortestDistanceMode(): boolean {
    return store.toolMode.value === 'xeokit_measure_distance'
      && measurementStyle.state.distanceMeasureVariant === 'shortest';
  }

  function clearShortestPending(): boolean {
    const hadPending = shortestPending !== null;
    shortestPending = null;
    shortestPendingLabel.value = null;
    return hadPending;
  }

  /**
   * 把这一击换成最短距离的操作数（设计 World）：带段的（Graphics 边 / PLINE / 元素轴线）→ 无限线，带面的
   * （Graphics 面 / Aid 平面）→ 无限面，其余一律是点——带方向的点（P-Point / 基本体轴）在 E3D `positionData()`
   * 里也是 `position`，不像 Intersect 那样转成过该点的线。线 / 面另带用户拾中的位置（平行时的起点 witness）。
   */
  function shortestOperandFromHit(hit: PickHit): ShortestOperand {
    const toDesign = (v: Vector3): PickVec3 => vec3ToTuple(sceneWorldToDesignMeters(v, dtxLayerRef));
    const toDesignDir = (origin: Vector3, v: Vector3): PickVec3 => vec3ToTuple(sceneDirectionToDesign(origin, v, dtxLayerRef));
    const picked = toDesign(hit.worldPos);
    const line = hit.segment ?? hit.elementLine ?? null;
    if (line) return { kind: 'line', start: toDesign(line.start), end: toDesign(line.end), picked };
    if (hit.plane) {
      return { kind: 'plane', position: toDesign(hit.plane.position), normal: toDesignDir(hit.plane.position, hit.plane.normal), picked };
    }
    return { kind: 'point', position: picked };
  }

  const SHORTEST_KIND_TEXT: Record<ShortestOperand['kind'], string> = { point: '点', line: '线', plane: '面' };

  /** 操作数标签带上它的几何类别，结果卡 / 摘要里一眼看出是点 × 线还是线 × 面。 */
  function shortestOperandLabel(hit: PickHit, operand: ShortestOperand): string {
    return `${lineAngleOperandLabel(hit)}（${SHORTEST_KIND_TEXT[operand.kind]}）`;
  }

  function shortestFailureText(reason: string): string {
    switch (reason) {
      case 'zero-distance':
        return '两项相交或重合，最短距离为 0。请重新选择。';
      case 'zero-length-line':
        return '所选线段长度为 0，请重新选择。';
      case 'degenerate-plane':
        return '无法确定面的法向，请重新选择。';
      default:
        return '无法计算最短距离，请重新选择。';
    }
  }

  /**
   * 最短距离的一击。第一击、第二击都可以是点 / 线 / 面；凑齐就走 `buildShortestDistance` 落一条距离记录——
   * `origin` / `target` = 两个 witness（第一项上的、第二项上的；线 × 面例外：内核照 E3D 856–874 把起点放在线上，
   * 不看拾取顺序），结果表与两点距离同一张。零长（相交 / 重合）不落记录、提示回第 1 步（d-619 第 5 点）。
   */
  function handleShortestPick(canvas: HTMLCanvasElement, e: PointerEvent, hit: PickHit | null, missOnModelWithoutPick: boolean): void {
    if (!hit) {
      if (missOnModelWithoutPick) {
        updateHoverFeedback(canvas, e, null);
        requestRender?.();
        return;
      }
      // 点空白：放弃已选的第一项。
      if (clearShortestPending()) pickPointMessage.value = null;
      clearHoverFeedback();
      syncFromStore();
      requestRender?.();
      return;
    }
    const operand = shortestOperandFromHit(hit);
    const label = shortestOperandLabel(hit, operand);
    if (!shortestPending) {
      shortestPending = { operand, label, hit };
      shortestPendingLabel.value = label;
      pickPointMessage.value = null;
      updateHoverFeedback(canvas, e, hit);
      requestRender?.();
      return;
    }
    const first = shortestPending;
    const built = buildShortestDistance(first.operand, operand);
    if (!built.ok) {
      pickPointMessage.value = shortestFailureText(built.reason);
      clearShortestPending();
      clearHoverFeedback();
      syncFromStore();
      requestRender?.();
      return;
    }
    const startOnSecond = built.value.kind === 'line-plane' && first.operand.kind === 'plane';
    const origin = lineAngleMeasurementPoint(startOnSecond ? hit : first.hit, built.value.start, startOnSecond ? label : first.label);
    const target = lineAngleMeasurementPoint(startOnSecond ? first.hit : hit, built.value.end, startOnSecond ? first.label : label);
    const resultValues = computeDistanceMeasurementResult(origin, target);
    if (!resultValues) {
      pickPointMessage.value = '无法确定最近点的设计坐标，请重新选择。';
      clearShortestPending();
      clearHoverFeedback();
      requestRender?.();
      return;
    }
    const shortest: ShortestMeasurementInfo = {
      kind: built.value.kind,
      firstLabel: first.label,
      secondLabel: label,
      parallel: built.value.parallel,
      skew: built.value.skew,
    };
    const id = nowId('xdist');
    const createdAt = Date.now();
    const approximate = hasApproximatePoint(origin, target);
    const keepMeasurementAnnotation = measurementStyle.state.keepMeasurementAnnotation;
    const result: MeasurementDraftResult = {
      id,
      kind: 'distance',
      origin,
      target,
      ...resultValues,
      approximate,
      createdAt,
      persistedMeasurementId: keepMeasurementAnnotation ? id : null,
      shortest,
    };
    store.setMeasurementDraftResult(result);
    if (keepMeasurementAnnotation) saveDistanceResult(result);
    pickPointMessage.value = null;
    clearShortestPending();
    clearHoverFeedback();
    clearMeasurementVisualAssists();
    syncFromStore();
    if (keepMeasurementAnnotation) updateSelectionBinding(id);
    requestRender?.();
  }

  /**
   * E3D `intermediates`：线带中间显著点（如型材上的接头位置）且 Significant Snaps 开着时，
   * Snap / Distance / Proportion / Fraction 作用在控制点所在的那一小段上，而不是整条线。
   */
  function selectSignificantSubSegment(
    segment: NonNullable<MeasurementPickCandidate['segment']>,
    significantSnaps: boolean,
    ray: Readonly<{ origin: PickVec3; direction: PickVec3 }>,
    toDesign: (v: Vector3) => PickVec3,
  ): Readonly<{ start: Vector3; end: Vector3 }> {
    const intermediates = segment.intermediates ?? [];
    if (!significantSnaps || intermediates.length === 0) return segment;
    const whole = { start: toDesign(segment.start), end: toDesign(segment.end) };
    const control = lineRayControlPoint(whole, ray);
    if (!control) return segment;
    const chain = [segment.start, ...intermediates, segment.end];
    for (let index = 0; index + 1 < chain.length; index += 1) {
      const start = chain[index]!;
      const end = chain[index + 1]!;
      if (isWithinSegmentExtent({ start: toDesign(start), end: toDesign(end) }, control)) {
        return { start, end };
      }
    }
    return segment;
  }

  function measurementPointFromHit(hit: PickHit): MeasurementPoint {
    return {
      entityId: hit.entityId,
      worldPos: vec3ToTuple(hit.worldPos),
      designWorldPos: vec3ToTuple(sceneWorldToDesignMeters(hit.worldPos, dtxLayerRef)),
      sourceInfo: {
        source: hit.source,
        candidateId: hit.candidateId,
        refno: hit.refno ?? refnoFromObjectId(hit.objectId),
        label: hit.label ?? null,
        ...(hit.exactPosition ? { exact: true as const } : {}),
      },
    };
  }

  /**
   * 「近似」= 这个测量点就是拾中的那个网格表面点（DTX float32 顶点插出来的）。
   * 由精确几何算出来的位置（`sourceInfo.exact`，如两条元素线 / 中心线弧求出的交点）不算——
   * 拾中它用的那个表面点只是个把手，与 Perpendicular 的 `exactTarget` 同一口径。
   */
  function hasApproximatePoint(...points: MeasurementPoint[]): boolean {
    return points.some((point) => point.sourceInfo?.source === 'mesh_pick_point' && point.sourceInfo.exact !== true);
  }

  /**
   * 记录级 provenance。统一层 `fromXeokitMeasurement` 读不到 provenance 时一律按 `legacy-unknown` 处理，
   * 投影回来的 `approximate` 恒 true——测量列表那个「近似」chip 因此谁都摘不掉（`mem-259`），哪怕这一轮算出来是精确的。
   * 这里把本轮算到的精度如实写进记录：两端都是语义几何（P-Point / 元素线 / 中心线弧 / 求交出的交点 / p-line / 设计辅助）
   * → `semantic-point-pair`（`exact-semantic`）；有一端是 Graphics 网格特征 → `point-to-triangle-mesh`（`exact-surface`）；
   * 本轮判为近似（裸表面点）就不写，照旧 `legacy-unknown`。三档投影回的 `approximate` 与本轮一致。
   */
  function distanceRecordProvenance(
    origin: MeasurementPoint,
    target: MeasurementPoint,
    approximate: boolean,
  ): ComputationProvenance | null {
    if (approximate) return null;
    const operand = (point: MeasurementPoint): ComputationOperandRef => ({
      entityId: point.entityId,
      ...(point.sourceInfo?.refno ? { refno: point.sourceInfo.refno } : {}),
      ...(point.sourceInfo?.candidateId ? { candidateId: point.sourceInfo.candidateId } : {}),
    });
    const fromMesh = [origin, target].some((point) => point.sourceInfo?.source === 'mesh_graphics');
    return createComputationProvenance({
      method: fromMesh ? 'point-to-triangle-mesh' : 'semantic-point-pair',
      accuracyClass: fromMesh ? 'exact-surface' : 'exact-semantic',
      coordinateSpace: origin.designWorldPos && target.designWorldPos ? 'design-world' : 'scene-world',
      source: operand(origin),
      target: operand(target),
    });
  }

  /**
   * E3D「Perpendicular to」：按第二击点源自带的几何推导目标（轴向 → 无限线、
   * 圆面 → 无限面、否则退化为点），把起点投影到目标得到垂足作为记录的 target。
   * 垂距为 0（起点已在目标上）或几何退化时返回 null，对应 E3D 的
   * "Perpendicular distance is 0" 告警。
   */
  function resolvePerpendicularTargetFromHit(
    origin: MeasurementPoint,
    hit: PickHit,
    picked: MeasurementPoint,
  ): { target: MeasurementPoint; info: PerpendicularMeasurementInfo; exactTarget: boolean } | null {
    const sourceDesign = origin.designWorldPos;
    const pointDesign = picked.designWorldPos;
    if (!sourceDesign || !pointDesign) return null;
    const designDirection = (direction: Vector3): Vec3 => (
      vec3ToTuple(sceneDirectionToDesign(hit.worldPos, direction, dtxLayerRef))
    );
    const designPosition = (position: Vector3): Vec3 => (
      vec3ToTuple(sceneWorldToDesignMeters(position, dtxLayerRef))
    );
    const circular = hit.circle ?? hit.arc ?? null;
    // 拾中的是元素本身（表面点 / Item 原点）且元素有 E3D `line()` 时，目标线 = 它的 P1 → P2，
    // 过 P1 而不是过拾中点（`edgpositiondata.line()` 对 ELEMENT 就是 `edgTypes.attribute(noun).line(item)`）。
    const elementLine = !hit.direction && !hit.plane && !circular && hit.elementLine ? hit.elementLine : null;
    // 元素只有 `arc()`（ELBO / BEND / RTOR / CTOR）时**没有 Perpendicular 目标**：
    // `GMFARC.perpendicularToPoint`（`gmfarc.pmlobj` 1911–1939）只问 `getLine()` → `getPlane()`，从不问 `getArc()`，
    // 而这几张 EDG 对象只定义了 `arc()` 的重载、没有 `.line()` / `.plane()`——E3D 落到最后那一档，给的是
    // 到拾中位置的点到点（跑着的 E3D 实测：ELBO 551.094 mm / CTOR 465.988 mm，垂足 = 拾中点，golden MD §39.3）。
    // 弧只当 Intersect 的操作数（`intersectOperandFromHit`）。
    // E3D DPOINT：`getLine()` 没有 DPOINT 分支（回落到属主元素的 `line()`，EQUI / STRU 没有），
    // `getPlane()` 给「过 dpps、Z is dpdir」的面——设计点的方向在这里是面法向，不是轴线。
    const designPointPlane = hit.source === 'design_point' && hit.direction
      ? { position: pointDesign, normal: designDirection(hit.direction) }
      : null;
    const resolved = resolvePerpendicularTarget({
      point: elementLine ? designPosition(elementLine.start) : pointDesign,
      direction: designPointPlane
        ? null
        : hit.direction
          ? designDirection(hit.direction)
          : elementLine
            ? designDirection(elementLine.end.clone().sub(elementLine.start))
            : null,
      circle: circular
        ? { center: designPosition(circular.center), normal: designDirection(circular.normal) }
        : null,
      plane: designPointPlane
        ?? (hit.plane
          ? { position: designPosition(hit.plane.position), normal: designDirection(hit.plane.normal) }
          : null),
    });
    const result = computePerpendicularDistance(sourceDesign, resolved.target);
    if (!result.ok) return null;

    const baseLabel = picked.sourceInfo?.label ?? null;
    if (resolved.provider === 'point') {
      return {
        target: picked,
        info: { targetKind: 'point', targetLabel: baseLabel },
        exactTarget: false,
      };
    }
    const providerLabel = resolved.provider === 'axis-line'
      ? '轴线'
      : resolved.provider === 'facet-plane'
        ? (designPointPlane ? '法向面' : '所在平面')
        : '圆面';
    // 拾中的候选本身就是一条线（PLINE 线 / Graphics 边 / TUBING 轴线，带 `segment`）时，目标就是它：
    // 标签用候选自己的名字（去掉 Snap / Mid-Point 等派生记号），不再缀「轴线」——E3D `edgsctn.snap → this.line`
    // 的 Perpendicular 目标就是那条 p-line。
    // 设计辅助面同理：E3D `getPlane()` 对 DESIGNAID 返回的就是那张 aid PLANE，目标名就是它自己。
    const lineLabel = (hit.segment && !elementLine && resolved.provider === 'axis-line')
      || (hit.source === 'design_aid' && hit.plane && resolved.provider === 'facet-plane')
      ? stripPickTypeToken(baseLabel ?? MEASUREMENT_PICK_SOURCE_LABELS[hit.source])
      : null;
    // 元素操作数（P1 → P2 线）：目标名是元素类型 + 操作数名，不带拾中它用的表面点。
    const elementOperandLabel = elementLine ? ELEMENT_LINE_LABEL : null;
    const targetLabel = elementOperandLabel
      ? formatMeasurementSnapLabel({ label: elementOperandLabel, noun: nounForRefno(hit.refno ?? null), refno: hit.refno })
      : lineLabel ?? `${baseLabel ?? MEASUREMENT_PICK_SOURCE_LABELS[hit.source]} ${providerLabel}`;
    const footDesign: Vec3 = [result.value.foot[0], result.value.foot[1], result.value.foot[2]];
    const footScene = designMetersToSceneWorld(tupleToVector(footDesign), dtxLayerRef);
    return {
      target: {
        entityId: picked.entityId,
        worldPos: vec3ToTuple(footScene),
        designWorldPos: footDesign,
        sourceInfo: {
          source: picked.sourceInfo?.source ?? hit.source,
          candidateId: picked.sourceInfo?.candidateId,
          refno: picked.sourceInfo?.refno ?? null,
          label: `${targetLabel}垂足`,
        },
      },
      info: { targetKind: resolved.target.kind, targetLabel },
      // 垂足落在元素的 P1 → P2 上（ptset / 放置矩阵给的精确几何）时，拾中它用的那个表面点不再决定「近似」。
      exactTarget: Boolean(elementLine),
    };
  }

  /** 以已有测量点为起点创建新的距离草稿（连续测量 / Repeat 共用）。 */
  function startDistanceDraftFrom(point: MeasurementPoint): void {
    addLockedMeasurementPoint(point);
    store.setCurrentXeokitDistanceDraft({
      id: nowId('xdist'),
      kind: 'distance',
      origin: point,
      target: point,
      visible: true,
      approximate: true,
      createdAt: Date.now(),
    });
  }

  /**
   * E3D Repeat Measure：以「选中优先」的距离测量终点为起点继续下一段；
   * 未选中（或选中的不是距离测量）时优先取临时结果（S3 态，可能未落
   * 持久记录），再回落到 createdAt 最新一条持久记录。
   */
  function repeatLastDistanceMeasurement(): boolean {
    if (suppressStoreMeasurements || isShortestDistanceMode()) return false;
    if (store.toolMode.value !== 'xeokit_measure_distance') return false;
    if (store.currentXeokitDistanceDraft.value) return false;
    const records = store.xeokitDistanceMeasurements.value;
    const activeId = store.activeXeokitMeasurementId.value;
    const active = activeId
      ? records.find((record) => record.id === activeId) ?? null
      : null;
    const latestRecord = records.length > 0
      ? records.reduce((a, b) => (b.createdAt >= a.createdAt ? b : a))
      : null;
    const draftResult = store.measurementDraftResult.value;
    const draftResultIsNewest = draftResult
      && (!latestRecord || draftResult.createdAt >= latestRecord.createdAt);
    const source = active ?? (draftResultIsNewest ? draftResult : latestRecord);
    if (!source) return false;
    startDistanceDraftFrom(source.target);
    syncFromStore();
    requestRender?.();
    return true;
  }

  /**
   * E3D `gphmeasure.clearAids()` = `!!aidNumbers.hide(!this.aidNumber)`：Keep dimensions 关着时
   * 把窗体画过的尺寸图形收起来。Web 用可见性开关，记录本身留着（用户仍可在列表里重新显示）。
   */
  function hideKeptDistanceDimensions(): void {
    if (suppressStoreMeasurements) return;
    for (const measurement of store.xeokitDistanceMeasurements.value) {
      store.updateXeokitMeasurementVisible(measurement.id, false);
    }
  }

  // 临时尺寸、手动保留和自动保留使用相同的几何依据，保持垂足和最近点的含义。
  function distanceRecordFromResult(result: MeasurementDraftResult): XeokitDistanceMeasurementRecord {
    return {
      id: result.id,
      kind: 'distance',
      origin: result.origin,
      target: result.target,
      visible: true,
      approximate: result.approximate,
      createdAt: result.createdAt,
      ...(result.perpendicular ? { perpendicular: result.perpendicular } : {}),
      ...(result.shortest ? { shortest: result.shortest } : {}),
    };
  }

  function saveDistanceResult(result: MeasurementDraftResult): void {
    const provenance = distanceRecordProvenance(result.origin, result.target, result.approximate);
    if (!measurementStyle.state.distanceKeepDimensions) {
      hideKeptDistanceDimensions();
    }
    store.addXeokitDistanceMeasurement({
      ...distanceRecordFromResult(result),
      sourceAnnotationId: store.activeAnnotationContext.value?.id,
      sourceAnnotationType: store.activeAnnotationContext.value?.type,
      ...(provenance ? { provenance } : {}),
    });
  }

  function currentDistanceResult(): MeasurementDraftResult | null {
    const result = store.measurementDraftResult.value;
    if (store.toolMode.value !== 'xeokit_measure_distance' || !result) return null;
    return Boolean(result.shortest) === isShortestDistanceMode() ? result : null;
  }

  function persistDraftResult(): boolean {
    if (suppressStoreMeasurements) return false;
    const result = currentDistanceResult();
    if (!result || result.persistedMeasurementId) return false;
    saveDistanceResult(result);
    store.setMeasurementDraftResult({ ...result, persistedMeasurementId: result.id });
    syncFromStore();
    updateSelectionBinding(result.id);
    requestRender?.();
    return true;
  }

  const currentMeasurement = computed(() => {
    return store.currentXeokitDistanceDraft.value
      ?? store.currentXeokitAngleDraft.value
      ?? store.currentXeokitElevationPointDraft.value
      ?? store.currentXeokitElevationDeltaDraft.value
      ?? null;
  });
  const selectedMeasurement = computed(() => {
    const id = store.activeXeokitMeasurementId.value;
    if (!id) return null;
    return store.allXeokitMeasurements.value.find((item) => item.id === id) ?? null;
  });
  const hasVisibleMeasurements = computed(() => {
    return store.allXeokitMeasurements.value.some((item) => item.visible);
  });
  const hasHiddenMeasurements = computed(() => {
    return store.allXeokitMeasurements.value.some((item) => !item.visible);
  });

  const ready = computed(() => {
    const revision = readyRevision.value;
    void revision;
    if (!dtxViewerRef.value || !dtxLayerRef.value || !selectionRef.value) return false;
    const layer = dtxLayerRef.value as any;
    const totalObjects = Number(layer?._totalObjects ?? layer?.objectCount ?? layer?.getStats?.()?.totalObjects ?? 0);
    return totalObjects > 0;
  });

  /** 元素类型：优先取已加载 DTX 缓存（同步、离线可用），否则等异步 e3d 查询。 */
  function nounForRefno(refno: string | null): string | null {
    if (!refno) return null;
    try {
      const local = resolveDtxNounByRefno(getDbnumByRefno(refno), refno);
      if (local) return local;
    } catch {
      // dbnum 未知时只依赖异步缓存
    }
    // 点集响应随点带回的 noun：没有几何、不在 DTX 登记里的构件（ATTA）只有这里知道它是什么。
    const fromPtset = ptsetResponseByRefno.get(refno.replace(/\//g, '_'))?.noun?.trim();
    if (fromPtset) return fromPtset;
    return getCachedNounForRefno(refno);
  }

  /**
   * 命令条 Snap 目标名（E3D `Snap :VALVE` 口径）：
   * hover 命中时显示「元素类型 + 点源标签」；未命中时回落可捕捉点源列表。
   */
  function currentSnapTargetText(): string {
    const target = hoverSnapTarget.value;
    if (target) {
      const text = formatMeasurementSnapLabel({
        label: target.label,
        noun: nounForRefno(target.refno),
        refno: target.refno,
      });
      if (text) return text;
    }
    return `等待捕捉（${activeSnapSourceText()}）`;
  }

  // E3D 命令提示和中文界面共用拾取状态。界面直接读步骤与目标，避免从命令文本反推状态。
  const promptState = computed(() => {
    const mode = store.toolMode.value;
    if (
      mode !== 'xeokit_measure_distance' &&
      mode !== 'xeokit_measure_angle' &&
      mode !== 'xeokit_measure_elevation_point' &&
      mode !== 'xeokit_measure_elevation_delta'
    ) {
      return '当前非测量模式';
    }
    if (!dtxViewerRef.value) return '三维查看器未初始化';
    if (!dtxLayerRef.value) return '模型图层未就绪';
    if (!selectionRef.value) return '拾取控制器未就绪';
    if (!ready.value) return '等待测量所需模型就绪…';

    if (enabledSnapSources().length === 0) {
      return '测量模式：未启用任何测量点源捕捉';
    }
    const snapText = currentSnapTargetText();

    // E3D `EDGSTATE.prompt()` 结构：`<命令> <步> (<拾取类型>) [Snap] : <目标>`——
    // 括号里是拾取类型（Snap / Cursor / Mid-Point / Distance[d] …），尾巴的 Snap 是
    // Significant Snaps 开着的标志；拾取过滤器不进提示（与 E3D 一致）。
    const layer = measurementStyle.state.measurementPickLayer;
    // Intersect 的 token 带子拾取序号（E3D `Intersection[minor]`）。
    const pickTypeToken = measurementPickTypePromptToken(layer.pickType, layer.values, intersectOrdinal.value);
    const CANCEL_TRAILER = '；点空白取消当前点选';
    const prompt = (
      command: string,
      stepIndex: number,
      stepTotal: number,
      stepHint: string,
      options: { action?: string; previous?: string; positioning?: boolean } = {},
    ) => {
      const { action = stepHint, previous, positioning = true } = options;
      const trailer = stepIndex > 1 ? CANCEL_TRAILER : mode === 'xeokit_measure_elevation_point' ? '，单击完成' : null;
      const input: MeasurementPromptInput = {
        command, stepIndex, stepTotal, stepHint, pickTypeToken,
        significantSnaps: layer.significantSnaps, positioning, target: snapText, trailer,
      };
      return { input, action, previous };
    };

    if (mode === 'xeokit_measure_distance') {
      // Web 增强「最短距离」：两击 `第一项` / `第二项`，点 / 线 / 面都收。
      if (measurementStyle.state.distanceMeasureVariant === 'shortest') {
        return shortestPendingLabel.value
          ? prompt('最短距离', 2, 2, `选择第二项：点 / 线 / 面（第一项：${shortestPendingLabel.value}）`,
            { action: '选择第二项', previous: shortestPendingLabel.value })
          : prompt('最短距离', 1, 2, '选择第一项：点 / 线 / 面', { action: '选择第一项' });
      }
      // E3D：Perpendicular to 时提示变为 "Measure perpendicular distance start / end"。
      const title = measurementStyle.state.perpendicularTo ? '垂距测量' : '距离测量';
      const endHint = measurementStyle.state.perpendicularTo ? '选择目标线 / 面上的点' : '选择终点';
      return store.currentXeokitDistanceDraft.value
        ? prompt(title, 2, 2, endHint)
        : prompt(title, 1, 2, '选择起点');
    }

    if (mode === 'xeokit_measure_angle') {
      // E3D Angle 2 Lines：`Measure angle between lines`，两击 `first line` / `second line or plane`。
      // 它是 `stdGraphics` 拾取（`positioning = false`、EDGPICK 无 prompt）：提示不带 `(token)` 也不带 ` Snap`
      // 尾巴——`Measure angle between lines first line :`（提示矩阵 D1，2026-09-16 拍板）。
      if (measurementStyle.state.angleMeasureVariant === 'two-line') {
        return lineAnglePendingLabel.value
          ? prompt('两线夹角', 2, 2, `选择第二条线或面（第一条：${lineAnglePendingLabel.value}）`,
            { positioning: false, action: '选择第二条线或面', previous: lineAnglePendingLabel.value })
          : prompt('两线夹角', 1, 2, '选择第一条线', { positioning: false });
      }
      const draft = store.currentXeokitAngleDraft.value;
      if (!draft) return prompt('角度测量', 1, 3, '选择角度顶点');
      if (draft.stage === 'finding_first_arm') {
        return prompt('角度测量', 2, 3, '选择第一边点');
      }
      return prompt('角度测量', 3, 3, '选择第二边点');
    }

    if (mode === 'xeokit_measure_elevation_point') {
      return prompt('位置/标高', 1, 1, '选择测量点');
    }

    return store.currentXeokitElevationDeltaDraft.value
      ? prompt('高差测量', 2, 2, '选择终点')
      : prompt('高差测量', 1, 2, '选择起点');
  });

  const statusText = computed(() => {
    const state = promptState.value;
    return typeof state === 'string' ? state : formatMeasurementPrompt(state.input);
  });

  const stepText = computed(() => {
    const state = promptState.value;
    if (typeof state === 'string') return ready.value ? '请开启捕捉' : '未就绪';
    return `${state.input.stepIndex}/${state.input.stepTotal} ${state.action}`;
  });

  const canvasHint = computed(() => {
    const state = promptState.value;
    if (typeof state === 'string') return ready.value ? '' : state;
    const { input, previous } = state;
    const selected = measurementDisplayLabel(previous).replace(/([点线面])（\1）$/, '$1');
    const target = hoverSnapTarget.value ? measurementDisplayLabel(input.target) : '';
    return [
      selected ? `已选 ${selected}` : '',
      target && selected !== target && previous !== input.target ? target : '',
      input.stepIndex > 1 ? '点空白取消' : '',
    ].filter(Boolean).join(' · ');
  });

  function refreshReadyState() {
    readyRevision.value += 1;
  }

  function isActiveMode() {
    return store.toolMode.value === 'xeokit_measure_distance'
      || store.toolMode.value === 'xeokit_measure_angle'
      || store.toolMode.value === 'xeokit_measure_elevation_point'
      || store.toolMode.value === 'xeokit_measure_elevation_delta';
  }

  function pickSurfaceHitWithCivilPickThrough(pos: Vector2) {
    const selection = selectionRef.value;
    if (!selection) return null;
    const primaryHit = selection.pickPoint(pos);
    if (!primaryHit) return null;

    const compat = options.compatViewerRef?.value ?? null;
    const isCivilTranslucentObject = (objectId: string) =>
      Boolean(compat?.scene?.isCivilTranslucentObject?.(objectId));
    if (!isCivilTranslucentObject(primaryHit.objectId) || typeof selection.pickPoints !== 'function') {
      return primaryHit;
    }

    const rayHits = selection.pickPoints(pos);
    const resolvedObjectId = resolvePickThroughCivilHit({
      primaryHit,
      isCivilTranslucentObject,
      queryRayHits: () => rayHits,
    });
    if (resolvedObjectId && resolvedObjectId !== primaryHit.objectId) {
      return rayHits.find((item) => item.objectId === resolvedObjectId) ?? primaryHit;
    }
    return primaryHit;
  }

  function pickModelSurfacePoint(canvas: HTMLCanvasElement, e: PointerEvent): PickHit | null {
    const hit = pickSurfaceHitWithCivilPickThrough(getCanvasPos(canvas, e));
    if (hit) {
      return {
        entityId: hit.objectId,
        objectId: hit.objectId,
        worldPos: hit.point.clone(),
        source: 'mesh_pick_point',
        ...(hit.triangle ? { triangle: hit.triangle } : {}),
      };
    }

    return null;
  }

  function pickAnnotationPoint(canvas: HTMLCanvasElement, e: PointerEvent): PickHit | null {
    const annotationSystem = options.annotationSystemRef?.value ?? null;
    const viewer = dtxViewerRef.value;
    const annotationsMap = annotationSystem?.annotations?.value;
    if (!viewer?.camera || !(annotationsMap instanceof Map) || annotationsMap.size === 0) return null;

    const canvasPos = getCanvasPos(canvas, e);
    const rect = canvas.getBoundingClientRect();
    const ndc = new Vector2((canvasPos.x / rect.width) * 2 - 1, -(canvasPos.y / rect.height) * 2 + 1);
    const raycaster = new Raycaster();
    raycaster.setFromCamera(ndc, viewer.camera);

    const prevThreshold = raycaster.params.Line?.threshold;
    if (raycaster.params.Line) {
      raycaster.params.Line.threshold = 0.1;
    }

    let closest: { entityId: string; worldPos: Vector3; objectId: string; distance: number } | null = null;

    for (const [id, annotation] of annotationsMap.entries()) {
      if (!annotation?.visible) continue;
      if (id.startsWith(XEOKIT_PREFIX)) continue;

      const annotationUserData = (annotation as any).userData as Record<string, unknown> | undefined;
      if (annotationUserData?.pickable === false || annotationUserData?.noPick === true) continue;

      let intersects: { object: { userData?: Record<string, unknown> }; point: Vector3; distance: number }[] = [];
      try {
        intersects = raycaster.intersectObject(annotation as any, true) as {
          object: { userData?: Record<string, unknown> };
          point: Vector3;
          distance: number;
        }[];
      } catch {
        continue;
      }

      for (const hit of intersects) {
        const hitUserData = hit.object?.userData;
        if (hitUserData?.pickable === false || hitUserData?.noPick === true) continue;

        if (!closest || hit.distance < closest.distance) {
          closest = {
            entityId: `annotation:${id}`,
            objectId: id,
            worldPos: hit.point.clone(),
            distance: hit.distance,
          };
        }
        break;
      }
    }

    if (raycaster.params.Line && prevThreshold !== undefined) {
      raycaster.params.Line.threshold = prevThreshold;
    }

    return closest
      ? {
        entityId: closest.entityId,
        objectId: closest.objectId,
        worldPos: closest.worldPos,
        source: 'mesh_pick_point',
        candidateId: `annotation:${closest.objectId}`,
        refno: null,
        label: 'Annotation Pick Point',
      }
      : null;
  }

  function pickSurfacePoint(canvas: HTMLCanvasElement, e: PointerEvent): PtsetPickResult {
    const base = pickModelSurfacePoint(canvas, e) ?? pickAnnotationPoint(canvas, e);
    const surfaceRefno = base ? refnoFromObjectId(base.objectId) : null;
    const ptsetSetting = measurementStyle.state.measurementPickSources.ptset;

    if (sourceNeedsHoverData(ptsetSetting) && surfaceRefno) {
      currentHoverRefno = surfaceRefno;
      scheduleHoverPtsetFetch(surfaceRefno);
      showHoverPtset(ptsetSetting.show ? surfaceRefno : null);
    } else {
      showHoverPtset(null);
    }
    ensurePrimitiveKeypointsForRefno(surfaceRefno);
    ensureDesignPointsForRefno(surfaceRefno);

    if (base?.entityId.startsWith('annotation:')) {
      showHoverPickCandidates([]);
      pickPointMessage.value = null;
      return {
        hit: base,
        preview: null,
        surfaceRefno,
        source: base.source,
        reason: null,
      };
    }

    const camera = dtxViewerRef.value?.camera;
    if (!camera) {
      showHoverPickCandidates([]);
      pickPointMessage.value = '测量相机未就绪';
      return { hit: null, preview: null, surfaceRefno, source: null, reason: pickPointMessage.value };
    }

    const cursor = getCanvasPos(canvas, e);
    const rect = canvas.getBoundingClientRect();
    const rectSize = { width: rect.width, height: rect.height };
    const candidates: MeasurementPickCandidate[] = [
      ...buildPtsetCandidates(),
      ...attachElementGeometry([...buildMeshPickCandidate(base), ...buildPositionCandidates(base, surfaceRefno)], surfaceRefno),
      ...buildPrimitiveKeyPointCandidates(base, surfaceRefno, { x: cursor.x, y: cursor.y }, camera, rectSize),
      ...buildGraphicsCandidates(base, { x: cursor.x, y: cursor.y }, camera, rectSize),
      ...buildTubingAxisCandidates(base, { x: cursor.x, y: cursor.y }, camera, rectSize),
      ...buildDesignAidCandidates(canvas, { x: cursor.x, y: cursor.y }),
      ...buildDesignPointCandidates(),
    ];
    const resolution = resolveMeasurementPickCandidates({
      cursor: { x: cursor.x, y: cursor.y },
      camera,
      rect: rectSize,
      settings: measurementStyle.state.measurementPickSources,
      candidates,
      pickLayer: pickLayerGate(),
    });
    showHoverPickCandidates(resolution.visibleCandidates, resolution.hit);

    const ptsetPending = isPtsetPickPending(surfaceRefno);
    const keypointPending = surfaceRefno
      && measurementStyle.state.measurementPickMode === 'e3d'
      && measurementStyle.state.measurementPickSources.primitive_key_point.snap
      && loadingPrimitiveKeypointRefnos.has(surfaceRefno);
    if (ptsetPending || keypointPending) {
      pickPointMessage.value = ptsetPending ? '正在加载连接点…' : '正在加载几何关键点…';
      return {
        hit: null,
        preview: base,
        surfaceRefno,
        source: null,
        reason: pickPointMessage.value,
        pendingTubeAxis: resolution.hit?.source === 'tubing_axis',
      };
    }

    if (resolution.hit) {
      pickPointMessage.value = null;
      return {
        hit: applyPickTypeDerivation(
          candidateToPickHit(resolution.hit),
          resolution.hit,
          canvas,
          { x: cursor.x, y: cursor.y },
        ),
        preview: null,
        surfaceRefno,
        source: resolution.hit.source,
        reason: null,
      };
    }

    if (!base) {
      // 光标移入空白区是常规操作，保留拾取失败原因，但不在画布上持续显示警告。
      pickPointMessage.value = null;
      return { hit: null, preview: null, surfaceRefno: null, source: null, reason: '请将光标移到构件上' };
    }

    // E3D 元素类拾取：光标落在元素任意处就是拾中元素本身；要它当线 / 面用（Intersect 操作数 / Perpendicular 目标）时，
    // 即便表面点源关着、也没有别的候选，拾中的元素仍按 `edgTypes.attribute(noun).line()` 给 P1 → P2，
    // 或（ELBO / BEND，Perpendicular）按 `arc()` 给中心线弧面。
    const elementOperandPick = elementPickAsOperand(base, surfaceRefno);
    if (elementOperandPick) {
      pickPointMessage.value = null;
      return { hit: elementOperandPick, preview: null, surfaceRefno, source: elementOperandPick.source, reason: null };
    }

    const preview = resolution.visibleCandidates.find((candidate) => (
      candidate.source !== 'ptset'
    ));
    pickPointMessage.value = buildMissReason(surfaceRefno);
    return {
      hit: null,
      preview: preview ? candidateToPickHit(preview) : null,
      surfaceRefno,
      source: null,
      reason: pickPointMessage.value,
    };
  }

  function toDimensionViewerSnapCandidate(
    candidate: MeasurementPickCandidate,
    distancePx: number,
  ): MeasurementViewerSnapCandidate {
    const refno = refnoFromObjectId(candidate.objectId);
    return {
      id: candidate.id,
      source: candidate.source,
      sceneWorld: vec3ToTuple(candidate.worldPos),
      ...(refno ? { refno } : {}),
      ...(candidate.label ? { label: candidate.label } : {}),
      distancePx,
      ...(candidate.direction
        ? { direction: vec3ToTuple(candidate.direction) }
        : {}),
      ...(candidate.circle
        ? {
          circle: {
            center: vec3ToTuple(candidate.circle.center),
            rim: vec3ToTuple(candidate.circle.rim),
            normal: vec3ToTuple(candidate.circle.normal),
          },
        }
        : {}),
      ...(candidate.arc
        ? {
          arc: {
            center: vec3ToTuple(candidate.arc.center),
            rim: vec3ToTuple(candidate.arc.rim),
            normal: vec3ToTuple(candidate.arc.normal),
          },
        }
        : {}),
    };
  }

  async function loadDimensionAnchorCandidates(
    refno: string,
  ): Promise<readonly MeasurementViewerSnapCandidate[]> {
    const normalizedRefno = String(refno || '').trim().replace(/\//g, '_');
    if (!normalizedRefno) return [];
    let dbno = 0;
    try {
      dbno = getDbnumByRefno(normalizedRefno);
    } catch {
      dbno = 0;
    }
    // 重绑定一律按服务端当前版本重拉，不用 hover 缓存：缓存可能是旧会话的坐标（#66）。
    const [response, primitives, tubi] = await Promise.all([
      queryPtsetForMeasurement(dbno, normalizedRefno),
      queryPrimitiveKeypointsForMeasurement(dbno, normalizedRefno).catch(() => null),
      queryTubiEndpointsForMeasurement(dbno, normalizedRefno),
    ]);
    ptsetSnap.remove(normalizedRefno);
    if (response.success && response.ptset.length > 0) {
      ptsetResponseByRefno.set(normalizedRefno, response);
      ptsetSnap.upsertCandidates(normalizedRefno, response);
    } else {
      ptsetResponseByRefno.delete(normalizedRefno);
    }
    primitiveKeypointsByRefno.set(normalizedRefno, [...(primitives?.items ?? []), ...tubi]);
    plineSnapPointsByRefno.set(normalizedRefno, primitives?.plineSnapPoints ?? []);
    const objectId = `o:${normalizedRefno}:0`;
    const ptsetCandidates: MeasurementPickCandidate[] = ptsetSnap
      .getCandidates([normalizedRefno])
      .map(candidate => ({
        id: `ptset:${candidate.refno}#${candidate.number}`,
        source: 'ptset',
        entityId: `ptset:${candidate.refno}#${candidate.number}`,
        objectId,
        worldPos: new Vector3(...candidate.worldPos),
        label: `P-Point #${candidate.number}`,
        ...(candidate.sceneDir ? { direction: new Vector3(...candidate.sceneDir) } : {}),
      }));
    const transform = getDtxRefnoTransform(dbno, normalizedRefno);
    const position = buildPositionPickCandidate({
      refno: normalizedRefno,
      objectId,
      transform,
      globalModelMatrix: dtxLayerRef.value?.getGlobalModelMatrix?.() ?? null,
    });
    return [
      ...ptsetCandidates,
      ...(position ? [position] : []),
      ...primitiveKeyPointCandidates(normalizedRefno, objectId),
    ].map(candidate => toDimensionViewerSnapCandidate(candidate, 0));
  }

  function queryDimensionSnapCandidates(
    canvas: HTMLCanvasElement,
    screen: Readonly<{ x: number; y: number }>,
  ): readonly MeasurementViewerSnapCandidate[] {
    // DTXSelectionController.pickPoint 收 Vector2；直接 new Vector2(x, y) 与传字面量 {x,y}
    // 在实现里只读 .x/.y，等价。
    const picked = pickSurfaceHitWithCivilPickThrough(new Vector2(screen.x, screen.y));
    const base: PickHit | null = picked
      ? {
        entityId: picked.objectId,
        objectId: picked.objectId,
        worldPos: picked.point.clone(),
        source: 'mesh_pick_point',
      }
      : null;
    const surfaceRefno = base ? refnoFromObjectId(base.objectId) : null;
    if (surfaceRefno) {
      currentHoverRefno = surfaceRefno;
      scheduleHoverPtsetFetch(surfaceRefno);
      ensurePrimitiveKeypointsForRefno(surfaceRefno);
    }
    const camera = dtxViewerRef.value?.camera;
    if (!camera) return [];
    const rect = canvas.getBoundingClientRect();
    const candidates: MeasurementPickCandidate[] = [
      ...buildPtsetCandidates(),
      ...buildMeshPickCandidate(base),
      ...buildPositionCandidates(base, surfaceRefno),
      ...buildPrimitiveKeyPointCandidates(base, surfaceRefno, screen, camera, { width: rect.width, height: rect.height }),
    ];
    const settings = Object.fromEntries(
      MEASUREMENT_PICK_SOURCE_IDS.map(id => [
        id,
        {
          ...measurementStyle.state.measurementPickSources[id],
          show: true,
        },
      ]),
    ) as MeasurementPickSourceSettings;
    // 尺寸 SnapPort 是 source-neutral 的候选列表，不做拾取类型派生：过滤器照测量拾取层，表面点按 Cursor 口径放行
    // （Any / Element 在 Snap / Mid-Point 等类型下不放行表面点，那是测量取点的事，不该把尺寸标注的表面候选一起收掉）。
    const gate = pickLayerGate();
    const resolution = resolveMeasurementPickCandidates({
      cursor: screen,
      camera,
      rect: { width: rect.width, height: rect.height },
      settings,
      candidates,
      pickLayer: { filter: gate.filter, pickType: 'exact' },
    });
    return resolution.visibleCandidates.map(candidate =>
      toDimensionViewerSnapCandidate(candidate, candidate.pixelDistance));
  }

  function ensureOverlayElements(): void {
    const container = overlayContainerRef.value;
    if (!container) return;

    if (!hoverMarkerEl) {
      hoverMarkerEl = document.createElement('div');
      hoverMarkerEl.style.position = 'absolute';
      hoverMarkerEl.style.width = '12px';
      hoverMarkerEl.style.height = '12px';
      hoverMarkerEl.style.borderRadius = '999px';
      hoverMarkerEl.style.transform = 'translate(-50%, -50%)';
      hoverMarkerEl.style.pointerEvents = 'none';
      hoverMarkerEl.style.zIndex = '26';
      hoverMarkerEl.style.display = 'none';
      container.appendChild(hoverMarkerEl);
    }

    if (!pointerLensEl) {
      pointerLensEl = document.createElement('div');
      pointerLensEl.style.position = 'absolute';
      pointerLensEl.style.pointerEvents = 'none';
      pointerLensEl.style.zIndex = '27';
      pointerLensEl.style.display = 'none';
      pointerLensEl.style.padding = '4px 6px';
      pointerLensEl.style.borderRadius = '10px';
      pointerLensEl.style.background = 'rgba(15, 23, 42, 0.88)';
      pointerLensEl.style.color = '#f8fafc';
      pointerLensEl.style.fontSize = '10px';
      pointerLensEl.style.lineHeight = '1.35';
      pointerLensEl.style.boxShadow = '0 8px 20px rgba(15, 23, 42, 0.24)';
      pointerLensEl.style.maxWidth = '160px';
      container.appendChild(pointerLensEl);
    }
  }

  function updateOverlayElements(): void {
    ensureOverlayElements();

    const hoverEntityId = store.xeokitHoverState.value?.entityId ?? null;
    const isKeypointSnap = typeof hoverEntityId === 'string' && hoverEntityId.startsWith('ptset:');

    if (hoverMarkerEl) {
      const marker = store.xeokitMarkerState.value;
      if (!marker.visible || !marker.canvasPos) {
        hoverMarkerEl.style.display = 'none';
      } else {
        const palette = getXeokitOverlayPalette(marker.role, marker.snapped, isKeypointSnap);
        hoverMarkerEl.style.display = 'block';
        hoverMarkerEl.style.left = `${marker.canvasPos.x}px`;
        hoverMarkerEl.style.top = `${marker.canvasPos.y}px`;
        hoverMarkerEl.style.border = `2px solid ${palette.markerBorder}`;
        hoverMarkerEl.style.background = palette.markerFill;
      }
    }

    if (pointerLensEl) {
      const lens = store.xeokitPointerLensState.value;
      if (!lens.visible || !lens.canvasPos) {
        pointerLensEl.style.display = 'none';
      } else {
        const palette = getXeokitOverlayPalette(store.xeokitMarkerState.value.role, lens.snapped, isKeypointSnap);
        const overlay = overlayContainerRef.value;
        const rect = overlay?.getBoundingClientRect();
        const flipX = rect ? lens.canvasPos.x > rect.width - 180 : false;
        const flipY = rect ? lens.canvasPos.y > rect.height - 80 : false;
        pointerLensEl.style.display = 'block';
        pointerLensEl.style.left = `${lens.canvasPos.x}px`;
        pointerLensEl.style.top = `${lens.canvasPos.y}px`;
        pointerLensEl.style.transform = `translate(${flipX ? 'calc(-100% - 18px)' : '18px'}, ${flipY ? 'calc(-100% - 18px)' : '18px'})`;
        pointerLensEl.style.border = `1px solid ${palette.lensBorder}`;
        pointerLensEl.innerHTML = `
          <div style="font-weight:700;margin-bottom:2px;color:${palette.lensAccent};">${lens.title}</div>
          <div style="opacity:0.82;">${lens.subtitle}</div>
        `;
      }
    }
  }

  function clearHoverFeedback() {
    clearHoverPickCandidates();
    hoverSnapTarget.value = null;
    store.setXeokitHoverState({
      visible: false,
      snapped: false,
      entityId: null,
      objectId: null,
      worldPos: null,
      canvasPos: null,
    });
    store.setXeokitMarkerState({
      visible: false,
      snapped: false,
      role: 'hover',
      worldPos: null,
      canvasPos: null,
    });
    store.setXeokitPointerLensState({
      visible: false,
      snapped: false,
      title: '',
      subtitle: '',
      canvasPos: null,
    });
    updateOverlayElements();
  }

  function getHoverMarkerRole(): XeokitMarkerRole {
    if (store.toolMode.value === 'xeokit_measure_elevation_point') {
      return 'target';
    }
    if (store.toolMode.value === 'xeokit_measure_elevation_delta') {
      return store.currentXeokitElevationDeltaDraft.value ? 'target' : 'origin';
    }
    if (store.toolMode.value === 'xeokit_measure_angle') {
      // 两线夹角没有「顶点」那一击：第一击是线、第二击是线或面。
      if (measurementStyle.state.angleMeasureVariant === 'two-line') {
        return lineAnglePending ? 'target' : 'origin';
      }
      const stage = store.currentXeokitAngleDraft.value?.stage;
      if (!stage) return 'corner';
      return stage === 'finding_first_arm' ? 'origin' : 'target';
    }
    // 最短距离没有两点草稿：第一击是第一项、第二击是第二项。
    if (isShortestDistanceMode()) {
      return shortestPending ? 'target' : 'origin';
    }
    if (store.currentXeokitDistanceDraft.value) {
      return 'target';
    }
    return 'hover';
  }

  function getPointerLensText(
    snapped: boolean,
    markerRole: XeokitMarkerRole,
    hit: PickHit | null,
  ): { title: string; subtitle: string } {
    const mode = store.toolMode.value;
    if (!snapped) {
      const subtitle = pickPointMessage.value || `未捕捉到${activeSnapSourceText()}`;
      if (mode === 'xeokit_measure_elevation_point') {
        return { title: '等待标高点', subtitle };
      }
      if (isTwoLineAngleMode()) {
        return { title: lineAnglePending ? '等待第二条线或面' : '等待第一条线', subtitle };
      }
      if (isShortestDistanceMode()) {
        return { title: shortestPending ? '等待第二项（点 / 线 / 面）' : '等待第一项（点 / 线 / 面）', subtitle };
      }
      if (mode === 'xeokit_measure_elevation_delta') {
        return {
          title: store.currentXeokitElevationDeltaDraft.value ? '等待终点' : '等待起点',
          subtitle,
        };
      }
      return {
        title: markerRole === 'corner' ? '等待拐点' : markerRole === 'target' ? '等待终点' : '等待测量点',
        subtitle,
      };
    }

    const source = hit?.source ?? null;
    const sourceLabel = source ? MEASUREMENT_PICK_SOURCE_LABELS[source] : '';
    const pickedLabel = measurementDisplayLabel(hit?.label) || sourceLabel;
    // 表面点本身是近似的；拾中元素当线用（P1 → P2 由 ptset / 放置矩阵给出）时那条线是精确几何，不标近似。
    const subtitle = source === 'mesh_pick_point' && hit?.label !== ELEMENT_LINE_LABEL
      ? `${pickedLabel}（近似）`
      : pickedLabel;
    if (mode === 'xeokit_measure_elevation_point') {
      return { title: '锁定标高点', subtitle };
    }
    if (mode === 'xeokit_measure_elevation_delta') {
      return {
        title: store.currentXeokitElevationDeltaDraft.value ? '更新终点' : '锁定起点',
        subtitle,
      };
    }
    if (isTwoLineAngleMode()) {
      // 两线夹角只认线 / 面：给不出线 / 面几何的候选提前说明，免得点下去被拒。
      const convertible = hit ? lineAngleOperandFromHit(hit, lineAnglePending ? 'second' : 'first') : null;
      const usable = lineAnglePending ? convertible !== null : convertible?.kind === 'line';
      return {
        title: usable ? (lineAnglePending ? '选第二条线 / 面' : '选第一条线') : '这一项不是线 / 面',
        subtitle,
      };
    }
    if (isShortestDistanceMode() && hit) {
      // 最短距离什么都收，只提前说明这一击会当点 / 线 / 面用。
      const kindText = SHORTEST_KIND_TEXT[shortestOperandFromHit(hit).kind];
      return {
        title: shortestPending ? `选第二项（${kindText}）` : `选第一项（${kindText}）`,
        subtitle,
      };
    }
    return {
      title: markerRole === 'corner' ? '锁定拐点' : markerRole === 'target' ? '更新终点' : '可拾取点',
      subtitle,
    };
  }

  function updateHoverFeedback(
    canvas: HTMLCanvasElement,
    e: PointerEvent,
    hit: PickHit | null,
    preview: PickHit | null = null,
  ) {
    const canvasPos = getCanvasPos(canvas, e);
    const markerRole = getHoverMarkerRole();
    const displayHit = hit ?? preview;
    const lensText = getPointerLensText(Boolean(hit), markerRole, hit);
    if (hit) {
      const refno = hit.refno ?? refnoFromObjectId(hit.objectId);
      hoverSnapTarget.value = { label: hit.label ?? null, refno };
      // 预取元素类型（VALVE/PIPE/…），命令条 Snap 目标名异步补全。
      requestNounForRefno(refno);
    } else {
      hoverSnapTarget.value = null;
    }
    const markerCanvasPos = (() => {
      if (!displayHit) return { x: canvasPos.x, y: canvasPos.y };
      const camera = dtxViewerRef.value?.camera;
      if (!camera) return { x: canvasPos.x, y: canvasPos.y };
      const rect = canvas.getBoundingClientRect();
      const projected = projectToCanvas(
        [displayHit.worldPos.x, displayHit.worldPos.y, displayHit.worldPos.z],
        camera,
        { width: rect.width, height: rect.height },
      );
      return projected.visible
        ? { x: projected.x, y: projected.y }
        : { x: canvasPos.x, y: canvasPos.y };
    })();

    if (!displayHit) {
      store.setXeokitHoverState({
        visible: false,
        snapped: false,
        entityId: null,
        objectId: null,
        worldPos: null,
        canvasPos: { x: canvasPos.x, y: canvasPos.y },
      });
      store.setXeokitMarkerState({
        visible: false,
        snapped: false,
        role: markerRole,
        worldPos: null,
        canvasPos: markerCanvasPos,
      });
      store.setXeokitPointerLensState({
        visible: false,
        snapped: false,
        title: lensText.title,
        subtitle: lensText.subtitle,
        canvasPos: { x: canvasPos.x, y: canvasPos.y },
      });
      updateOverlayElements();
      return;
    }

    store.setXeokitHoverState({
      visible: true,
      snapped: Boolean(hit),
      entityId: displayHit.entityId,
      objectId: displayHit.objectId,
      worldPos: vec3ToTuple(displayHit.worldPos),
      canvasPos: markerCanvasPos,
    });
    store.setXeokitMarkerState({
      visible: true,
      snapped: Boolean(hit),
      role: markerRole,
      worldPos: vec3ToTuple(displayHit.worldPos),
      canvasPos: markerCanvasPos,
    });
    store.setXeokitPointerLensState({
      visible: Boolean(hit),
      snapped: Boolean(hit),
      title: lensText.title,
      subtitle: lensText.subtitle || displayHit.entityId,
      canvasPos: { x: canvasPos.x, y: canvasPos.y },
    });
    updateOverlayElements();
  }

  function syncFromStore(): void {
    // 设计辅助图形跟着每次同步核对一遍（辅助集合 / 全局模型矩阵没变就是空操作）。
    renderDesignAids();
    const dimensionSystem = options.getDimensionSystem?.() ?? null;
    if (!dimensionSystem) return;
    const getWorkMeasurementSync = useGetWorkMeasurementSync();
    const records: ExternalDimensionRecord[] = [];
    // 距离工具可以单独选择单位。标高和高差与各自的面板一起使用全局单位。
    const globalUnits = { unit: unitSettings.displayUnit.value, precision: unitSettings.precision.value };
    const globalFormat = measurementDefaultDistanceFormat(globalUnits);
    const distanceFormat = resolveMeasurementDistanceFormat(measurementStyle.state.measurementUnits, globalUnits);
    const addRecord = (
      record: XeokitMeasurementRecord,
      isDraft = false,
      showDirectLinearDimension = true,
    ) => {
      // 显隐作用于整条测量，包括直接线关闭后仍可单独显示的分量。
      if (!isDraft && record.visible === false) return;
      const staleEntry = !isDraft ? getWorkMeasurementSync.getMeasurementStale(record.id) : null;
      const stalePrefix = staleEntry ? '（过期）' : '';
      const external = xeokitMeasurementToExternalRecord(
        record,
        record.kind === 'distance' ? distanceFormat : globalFormat,
        measurementStyle.state.measurementAngleUnits,
        options.sceneWorldToDesignMetres,
        isDraft,
        showDirectLinearDimension,
        stalePrefix,
      );
      const modelRefs = measurementModelRefs(record);
      if (external) records.push({ ...external, modelRefs });
      if (
        record.kind === 'distance'
        && !isDraft
        && record.perpendicular
        && measurementStyle.state.distanceShowAxisBreakdown
      ) {
        // E3D 垂距尺寸：不画 World 分量，改画 Vertical / Horizontal 两条腿
        // （golden G4；Vertical 为 0 时只剩直接线）。
        const parentId = `${DIMENSION_XEOKIT_PREFIX}${record.id}`;
        const plan = buildPerpendicularAidPlan({
          parentId,
          foot: toDesignPoint(record.target, options.sceneWorldToDesignMetres),
          source: toDesignPoint(record.origin, options.sceneWorldToDesignMetres),
        });
        for (const leg of plan.legs) {
          records.push({ ...perpendicularAidLegToExternalRecord(leg, distanceFormat), modelRefs });
        }
      } else if (
        record.kind === 'distance'
        && !isDraft
        && (record.shortest ? measurementStyle.state.shortestShowAxisBreakdown : measurementStyle.state.distanceShowAxisBreakdown)
      ) {
        const parentId = `${DIMENSION_XEOKIT_PREFIX}${record.id}`;
        const a = toDesignPoint(record.origin, options.sceneWorldToDesignMetres);
        const b = toDesignPoint(record.target, options.sceneWorldToDesignMetres);
        // 直接斜线由上面的 external 记录负责；这里传真实的 Show linear 只为驱动
        // E3D 的分解闸门（单一正向轴向 + 直线可见时不画分量，golden G2-03）。
        const plan = buildWorldDistanceAidPlan({
          parentId,
          origin: a,
          target: b,
          showDirect: showDirectLinearDimension,
          showOrthogonal: true,
        });
        for (const part of plan.parts) {
          if (part.kind === 'axis') {
            records.push({ ...worldDistanceAidPartToExternalRecord(part, distanceFormat), modelRefs });
          }
        }
      }
    };

    if (!suppressStoreMeasurements) {
      for (const record of store.xeokitDistanceMeasurements.value) {
        addRecord(
          record,
          false,
          measurementStyle.state.showDirectLinearDimension,
        );
      }
      for (const record of store.xeokitAngleMeasurements.value) addRecord(record);
      for (const record of store.xeokitElevationPointMeasurements.value) addRecord(record);
      for (const record of store.xeokitElevationDeltaMeasurements.value) addRecord(record);

      if (isActiveMode()) {
        const draftDistance = store.currentXeokitDistanceDraft.value;
        const draftAngle = store.currentXeokitAngleDraft.value;
        const draftElevationPoint = store.currentXeokitElevationPointDraft.value;
        const draftElevationDelta = store.currentXeokitElevationDeltaDraft.value;
        if (draftDistance) addRecord(draftDistance, true);
        if (draftAngle) addRecord(draftAngle, true);
        if (draftElevationPoint) addRecord(draftElevationPoint, true);
        if (draftElevationDelta) addRecord(draftElevationDelta, true);
      }

      const result = currentDistanceResult();
      if (result && !result.persistedMeasurementId) {
        addRecord(distanceRecordFromResult(result), false, measurementStyle.state.showDirectLinearDimension);
      }
    }

    dimensionSystem.replaceExternalSource('xeokit-measurement', records);
    requestRender?.();
  }

  function updateSelectionBinding(id: string | null): void {
    const dimensionSystem = options.getDimensionSystem?.() ?? null;
    if (!dimensionSystem) return;
    if (id) {
      const current = dimensionSystem.viewport.getSelection();
      if (resolveMeasurementIdFromDimensionId(current) === id) return;
      dimensionSystem.viewport.setSelection(`${DIMENSION_XEOKIT_PREFIX}${id}`);
      return;
    }
    // 清空测量选中时不打断其他来源（用户尺寸 / 批注测量）的选中态。
    const current = dimensionSystem.viewport.getSelection();
    if (current && !current.startsWith(DIMENSION_XEOKIT_PREFIX)) return;
    dimensionSystem.viewport.setSelection(null);
  }

  /**
   * 反向选择绑定：dimension viewport 里点选尺寸图形后，把 xeokit 测量
   * id 回写到 store（P1-6 图形直接点选）。选中非 xeokit 尺寸或取消选中
   * 时清空当前测量选中态，保持视口与面板一致。
   */
  function resolveMeasurementIdFromDimensionId(
    dimensionId: string | null,
  ): string | null {
    if (!dimensionId?.startsWith(DIMENSION_XEOKIT_PREFIX)) return null;
    const id = dimensionId.slice(DIMENSION_XEOKIT_PREFIX.length);
    const child = id.match(/^(.*)::(?:world-axis-[xyz]|perpendicular-(?:vertical|horizontal))$/);
    return child?.[1] || id;
  }

  function handleDimensionSelectionChange(dimensionId: string | null): void {
    const id = resolveMeasurementIdFromDimensionId(dimensionId);
    if (store.activeXeokitMeasurementId.value === id) return;
    store.activeXeokitMeasurementId.value = id;
  }

  function flyToMeasurement(id: string): void {
    const viewer = compatViewerRef.value;
    if (!viewer) return;
    const record = store.allXeokitMeasurements.value.find((item) => item.id === id);
    if (!record) return;
    const points =
      record.kind === 'distance'
        ? [record.origin.worldPos, record.target.worldPos]
        : record.kind === 'angle'
          ? [record.origin.worldPos, record.corner.worldPos, record.target.worldPos]
          : record.kind === 'elevation_point'
            ? [record.point.worldPos]
            : [record.origin.worldPos, record.target.worldPos];
    const aabb = aabbFromPoints(points);
    if (!aabb) return;
    viewer.cameraFlight.flyTo({ aabb, fit: true, duration: 0.8 });
  }

  function removeMeasurement(id: string): void {
    store.removeXeokitMeasurement(id);
    requestRender?.();
  }

  function clearMeasurements(): void {
    store.clearXeokitMeasurements();
    requestRender?.();
  }

  function setMeasurementVisible(id: string, visible: boolean): void {
    store.updateXeokitMeasurementVisible(id, visible);
    requestRender?.();
  }

  function setAllMeasurementsVisible(visible: boolean): void {
    for (const item of store.allXeokitMeasurements.value) {
      store.updateXeokitMeasurementVisible(item.id, visible);
    }
    requestRender?.();
  }

  function activate(mode: 'xeokit_measure_distance' | 'xeokit_measure_angle' | 'xeokit_measure_elevation_point' | 'xeokit_measure_elevation_delta') {
    if (suppressStoreMeasurements) return;
    clearMeasurementVisualAssists();
    clearIntersectSession();
    clearLineAnglePending();
    clearShortestPending();
    store.setMeasurementDetailsDrawerOpen(false);
    store.setToolMode(mode);
  }

  /**
   * ESC 语义分层（r5 §3）：Intersect 子拾取进行中 → 先只放弃已选的线 / 面（E3D
   * "escape to abort the operation"）；草稿进行中 → 取消草稿；无草稿但有临时结果
   * （S3）→ 丢弃临时结果；两者皆无返回 false，由调用方退出测量模式。
   */
  function reset(): boolean {
    if (cancelTubePicks()) {
      clearShortestPending();
      clearHoverFeedback();
      clearMeasurementVisualAssists();
      requestRender?.();
      return true;
    }
    if (clearIntersectSession()) {
      pickPointMessage.value = null;
      clearHoverFeedback();
      requestRender?.();
      return true;
    }
    // 两线夹角已选第一条线 → 先只放弃它（E3D 整包退，Web 与 Intersect 子拾取同一层）。
    if (clearLineAnglePending()) {
      pickPointMessage.value = null;
      clearHoverFeedback();
      requestRender?.();
      return true;
    }
    // 最短距离已选第一项 → 同一层，只放弃它（两击都不进草稿，d-619）。
    if (clearShortestPending()) {
      pickPointMessage.value = null;
      clearHoverFeedback();
      requestRender?.();
      return true;
    }
    const hadDraft = currentMeasurement.value !== null;
    clickTracker.value = { down: null, moved: false };
    store.clearCurrentXeokitDraft();
    clearHoverFeedback();
    clearMeasurementVisualAssists();
    syncFromStore();
    requestRender?.();
    if (hadDraft) return true;
    if (store.measurementDraftResult.value) {
      store.setMeasurementDraftResult(null);
      return true;
    }
    return false;
  }

  /**
   * E3D `gphmeasure.close() → tidy()`：Keep dimensions 关着时关窗把窗体画过的尺寸一并收起，
   * 开着时留在视口里（`keepAidMeasure` 为真则 `tidy()` 什么都不做）。
   */
  function deactivate() {
    reset();
    store.setMeasurementDraftResult(null);
    if (!measurementStyle.state.distanceKeepDimensions) {
      hideKeptDistanceDimensions();
      syncFromStore();
      requestRender?.();
    }
    if (isActiveMode()) {
      store.setToolMode('none');
    }
  }

  function onCanvasPointerDown(_canvas: HTMLCanvasElement, e: PointerEvent) {
    if (suppressStoreMeasurements) return;
    if (!isActiveMode()) return;
    if (e.button !== 0) return;
    clickTracker.value = { down: { x: e.clientX, y: e.clientY }, moved: false };
  }

  function onCanvasPointerMove(canvas: HTMLCanvasElement, e: PointerEvent) {
    if (suppressStoreMeasurements) return;
    if (!isActiveMode()) return;

    const down = clickTracker.value.down;
    if (down) {
      const dx = e.clientX - down.x;
      const dy = e.clientY - down.y;
      if (dx * dx + dy * dy > CLICK_TOLERANCE * CLICK_TOLERANCE) {
        clickTracker.value.moved = true;
      }
    }

    if (!ready.value) {
      clearHoverFeedback();
      syncMeasurementVisualAssists(null, null);
      return;
    }

    const pick = pickSurfacePoint(canvas, e);
    // Intersect：已有子拾取时悬停预览交点位置，否则照常显示候选。
    const hit = pick.hit && isIntersectPickType()
      ? previewIntersectHit(pick.hit, designPickRay(canvas, getCanvasPos(canvas, e)))
      : pick.hit;
    const hoverRefno = pick.surfaceRefno;
    currentHoverRefno = hoverRefno;
    syncMeasurementVisualAssists(hoverRefno, hit);
    updateHoverFeedback(canvas, e, hit, pick.preview);

    if (store.toolMode.value === 'xeokit_measure_elevation_point') {
      if (!hit) {
        store.setCurrentXeokitElevationPointDraft(null);
      } else {
        const point = measurementPointFromHit(hit);
        const absoluteElevation = getMeasurementPointElevation(point);
        const datumElevation = measurementStyle.state.elevationDatum;
        const currentDraft = store.currentXeokitElevationPointDraft.value;
        store.setCurrentXeokitElevationPointDraft({
          id: currentDraft?.id ?? nowId('xelevp'),
          kind: 'elevation_point',
          point,
          absoluteElevation,
          datumElevation,
          relativeElevation: absoluteElevation - datumElevation,
          visible: true,
          approximate: true,
          createdAt: currentDraft?.createdAt ?? Date.now(),
        });
      }
      syncFromStore();
      requestRender?.();
      return;
    }

    if (store.toolMode.value === 'xeokit_measure_distance' && store.currentXeokitDistanceDraft.value) {
      if (!hit) {
        store.setCurrentXeokitDistanceDraft({
          ...store.currentXeokitDistanceDraft.value,
          visible: false,
        });
      } else {
        const target = measurementPointFromHit(hit);
        store.setCurrentXeokitDistanceDraft({
          ...store.currentXeokitDistanceDraft.value,
          target,
          visible: true,
        });
      }
      syncFromStore();
      requestRender?.();
      return;
    }

    const elevationDeltaDraft = store.currentXeokitElevationDeltaDraft.value;
    if (store.toolMode.value === 'xeokit_measure_elevation_delta' && elevationDeltaDraft) {
      if (!hit) {
        store.setCurrentXeokitElevationDeltaDraft({
          ...elevationDeltaDraft,
          visible: false,
        });
      } else {
        const target = measurementPointFromHit(hit);
        const targetElevation = getMeasurementPointElevation(target);
        store.setCurrentXeokitElevationDeltaDraft({
          ...elevationDeltaDraft,
          target,
          targetElevation,
          deltaElevation: targetElevation - elevationDeltaDraft.originElevation,
          datumElevation: measurementStyle.state.elevationDatum,
          visible: true,
        });
      }
      syncFromStore();
      requestRender?.();
      return;
    }

    const angleDraft = store.currentXeokitAngleDraft.value;
    if (store.toolMode.value === 'xeokit_measure_angle' && angleDraft) {
      if (!hit) {
        store.setCurrentXeokitAngleDraft({
          ...angleDraft,
          visible: false,
        });
      } else if (angleDraft.stage === 'finding_first_arm') {
        const point = measurementPointFromHit(hit);
        store.setCurrentXeokitAngleDraft({
          ...angleDraft,
          origin: point,
          visible: true,
        });
      } else {
        const target = measurementPointFromHit(hit);
        store.setCurrentXeokitAngleDraft({
          ...angleDraft,
          target,
          visible: true,
        });
      }
      syncFromStore();
      requestRender?.();
    }
  }

  // 直管轴线需等所属分支的连接点校正。首次点击立即发起查询，按点击顺序处理这一对。
  type TubePick = { canvas: HTMLCanvasElement; event: PointerEvent; refno: string; objectId: string };
  const tubePicks: TubePick[] = [];

  function cancelTubePicks(): boolean {
    if (!tubePicks.length) return false;
    tubePicks.length = 0;
    pickPointMessage.value = null;
    return true;
  }

  function resumeTubePicks(): void {
    while (tubePicks.length) {
      const { canvas, event, refno, objectId } = tubePicks[0]!;
      if (!isShortestDistanceMode() || !ready.value || isIntersectPickType()) {
        cancelTubePicks();
        return;
      }
      if (isPtsetPickPending(refno) || loadingPrimitiveKeypointRefnos.has(refno)) return;
      // 相机或模型在加载期间可能改变，不能把原点击转给其他对象。
      if (pickModelSurfacePoint(canvas, event)?.objectId !== objectId) {
        cancelTubePicks();
        return;
      }
      tubePicks.shift();
      const pick = pickSurfacePoint(canvas, event);
      if (!pick.hit || pick.hit.objectId !== objectId || pick.hit.source !== 'tubing_axis') {
        tubePicks.length = 0;
        pickPointMessage.value = '请重新选择管道轴线';
        return;
      }
      syncMeasurementVisualAssists(pick.surfaceRefno, pick.hit);
      handleShortestPick(canvas, event, pick.hit, false);
    }
  }

  function queueTubePick(canvas: HTMLCanvasElement, event: PointerEvent, pick: PtsetPickResult): boolean {
    if (!isShortestDistanceMode() || isIntersectPickType()) return false;
    const refno = pick.surfaceRefno;
    const objectId = (pick.preview ?? pick.hit)?.objectId;
    if (!refno || !objectId || (!pick.pendingTubeAxis && pick.hit?.source !== 'tubing_axis')) {
      cancelTubePicks();
      return false;
    }
    if (!tubePicks.length && !pick.pendingTubeAxis) return false;
    if (tubePicks.some(p => p.objectId === objectId) || tubePicks.length >= (shortestPending ? 1 : 2)) return true;
    tubePicks.push({ canvas, event, refno, objectId });
    if (pendingHoverRefno === refno) fetchPendingPtset();
    return true;
  }

  function onCanvasPointerUp(canvas: HTMLCanvasElement, e: PointerEvent) {
    if (e.button !== 0) return;
    if (suppressStoreMeasurements) return;
    if (!isActiveMode()) return;
    if (!ready.value) return;

    if (clickTracker.value.moved) {
      clickTracker.value = { down: null, moved: false };
      return;
    }
    clickTracker.value = { down: null, moved: false };

    const pick = pickSurfacePoint(canvas, e);
    if (queueTubePick(canvas, e, pick)) return;
    let hit = pick.hit;
    currentHoverRefno = pick.surfaceRefno;
    if (hit && isIntersectPickType()) {
      // E3D Intersect：这一击是子拾取。凑齐线 / 面 / 弧求出交点才往下走成测量点；否则停在这一步等下一击。
      const resolved = consumeIntersectSubPick(hit, designPickRay(canvas, getCanvasPos(canvas, e)));
      if (!resolved) {
        syncMeasurementVisualAssists(pick.surfaceRefno, hit);
        updateHoverFeedback(canvas, e, hit, pick.preview);
        requestRender?.();
        return;
      }
      hit = resolved;
    }
    syncMeasurementVisualAssists(pick.surfaceRefno, hit);
    const missOnModelWithoutPick = !hit && !!pick.surfaceRefno;
    const toolMode = store.toolMode.value;
    const datumElevation = measurementStyle.state.elevationDatum;

    if (toolMode === 'xeokit_measure_elevation_point') {
      if (!hit) {
        if (missOnModelWithoutPick) {
          updateHoverFeedback(canvas, e, null);
          requestRender?.();
          return;
        }
        store.clearCurrentXeokitDraft();
        clearHoverFeedback();
        syncFromStore();
        requestRender?.();
        return;
      }

      const point = measurementPointFromHit(hit);
      const absoluteElevation = getMeasurementPointElevation(point);
      const draft = store.currentXeokitElevationPointDraft.value ?? {
        id: nowId('xelevp'),
        kind: 'elevation_point' as const,
        point,
        absoluteElevation,
        datumElevation,
        relativeElevation: absoluteElevation - datumElevation,
        visible: true,
        approximate: true as const,
        createdAt: Date.now(),
      };
      const rec: XeokitElevationPointMeasurementRecord = {
        id: draft.id,
        kind: 'elevation_point',
        point,
        absoluteElevation,
        datumElevation,
        relativeElevation: absoluteElevation - datumElevation,
        visible: true,
        approximate: hasApproximatePoint(point),
        createdAt: draft.createdAt,
        sourceAnnotationId: store.activeAnnotationContext.value?.id,
        sourceAnnotationType: store.activeAnnotationContext.value?.type,
      };
      store.addXeokitElevationPointMeasurement(rec);
      store.clearCurrentXeokitDraft();
      syncFromStore();
      updateSelectionBinding(rec.id);
      requestRender?.();
      return;
    }

    if (toolMode === 'xeokit_measure_distance') {
      // Web 增强「最短距离」：不走两点草稿，两击各转成点 / 线 / 面操作数。
      if (isShortestDistanceMode()) {
        handleShortestPick(canvas, e, hit, missOnModelWithoutPick);
        return;
      }
      const draft = store.currentXeokitDistanceDraft.value;
      if (!draft) {
        if (!hit) {
          if (missOnModelWithoutPick) {
            updateHoverFeedback(canvas, e, null);
            requestRender?.();
          }
          return;
        }
        const point = measurementPointFromHit(hit);
        addLockedMeasurementPoint(point);
        const nextDraft: XeokitDistanceDraft = {
          id: nowId('xdist'),
          kind: 'distance',
          origin: point,
          target: point,
          visible: true,
          approximate: true,
          createdAt: Date.now(),
        };
        store.setCurrentXeokitDistanceDraft(nextDraft);
        syncFromStore();
        requestRender?.();
        return;
      }

      if (!hit) {
        if (missOnModelWithoutPick) {
          updateHoverFeedback(canvas, e, null);
          requestRender?.();
          return;
        }
        store.clearCurrentXeokitDraft();
        clearHoverFeedback();
        syncFromStore();
        requestRender?.();
        return;
      }

      const pickedTarget = measurementPointFromHit(hit);
      let target = pickedTarget;
      let perpendicular: PerpendicularMeasurementInfo | undefined;
      let exactTarget = false;
      if (measurementStyle.state.perpendicularTo) {
        const resolved = resolvePerpendicularTargetFromHit(draft.origin, hit, pickedTarget);
        if (!resolved) {
          // E3D：垂距为 0 时 setPerpendicularMeasure 告警并回到 start 态。
          // 先收草稿与辅助态——`clearMeasurementVisualAssists()` → `clearHoverPtset()` 会顺手把 `pickPointMessage`
          // 清掉，告警必须写在它之后，否则在同一个处理函数里就被抹了（golden MD §36）。
          store.clearCurrentXeokitDraft();
          clearMeasurementVisualAssists();
          raiseMeasurementAlert(PERPENDICULAR_ZERO_DISTANCE_MESSAGE, 'warning');
          syncFromStore();
          requestRender?.();
          return;
        }
        target = resolved.target;
        perpendicular = resolved.info;
        exactTarget = resolved.exactTarget;
      }
      const approximate = hasApproximatePoint(draft.origin) || (!exactTarget && hasApproximatePoint(pickedTarget));
      const resultValues = computeDistanceMeasurementResult(draft.origin, target);
      if (!resultValues) {
        pickPointMessage.value = '缺少设计坐标，请重新取点';
        requestRender?.();
        return;
      }
      const keepMeasurementAnnotation = measurementStyle.state.keepMeasurementAnnotation;
      // 第二击始终产出会话结果；是否显示直接斜线、是否保留为 Web 标注
      // 分别由两个独立选项控制。
      const result: MeasurementDraftResult = {
        id: draft.id,
        kind: 'distance',
        origin: draft.origin,
        target,
        ...resultValues,
        approximate,
        createdAt: draft.createdAt,
        persistedMeasurementId: keepMeasurementAnnotation ? draft.id : null,
        ...(perpendicular ? { perpendicular } : {}),
      };
      store.setMeasurementDraftResult(result);
      if (keepMeasurementAnnotation) {
        saveDistanceResult(result);
        store.clearCurrentXeokitDraft();
        if (store.continuousDistanceMeasureEnabled.value) {
          // E3D 连续测量：以刚完成的终点作为下一段起点；链节点辅助态保持不闪断。
          retainMeasurementVisualAssistsFor(target);
          startDistanceDraftFrom(target);
        } else {
          clearMeasurementVisualAssists();
        }
        syncFromStore();
        updateSelectionBinding(result.id);
        requestRender?.();
        return;
      }
      store.clearCurrentXeokitDraft();
      if (store.continuousDistanceMeasureEnabled.value) {
        retainMeasurementVisualAssistsFor(target);
        startDistanceDraftFrom(target);
      } else {
        clearMeasurementVisualAssists();
      }
      syncFromStore();
      requestRender?.();
      return;
    }

    if (toolMode === 'xeokit_measure_elevation_delta') {
      const draft = store.currentXeokitElevationDeltaDraft.value;
      if (!draft) {
        if (!hit) {
          if (missOnModelWithoutPick) {
            updateHoverFeedback(canvas, e, null);
            requestRender?.();
          }
          return;
        }
        const point = measurementPointFromHit(hit);
        const absoluteElevation = getMeasurementPointElevation(point);
        const nextDraft: XeokitElevationDeltaDraft = {
          id: nowId('xelevd'),
          kind: 'elevation_delta',
          origin: point,
          target: point,
          originElevation: absoluteElevation,
          targetElevation: absoluteElevation,
          deltaElevation: 0,
          datumElevation,
          stage: 'finding_target',
          visible: true,
          approximate: true,
          createdAt: Date.now(),
        };
        store.setCurrentXeokitElevationDeltaDraft(nextDraft);
        syncFromStore();
        requestRender?.();
        return;
      }

      if (!hit) {
        if (missOnModelWithoutPick) {
          updateHoverFeedback(canvas, e, null);
          requestRender?.();
          return;
        }
        store.clearCurrentXeokitDraft();
        clearHoverFeedback();
        syncFromStore();
        requestRender?.();
        return;
      }

      const targetPoint = measurementPointFromHit(hit);
      const targetElevation = getMeasurementPointElevation(targetPoint);
      const rec: XeokitElevationDeltaMeasurementRecord = {
        id: draft.id,
        kind: 'elevation_delta',
        origin: draft.origin,
        target: targetPoint,
        originElevation: draft.originElevation,
        targetElevation,
        deltaElevation: targetElevation - draft.originElevation,
        datumElevation,
        visible: true,
        approximate: hasApproximatePoint(draft.origin, targetPoint),
        createdAt: draft.createdAt,
        sourceAnnotationId: store.activeAnnotationContext.value?.id,
        sourceAnnotationType: store.activeAnnotationContext.value?.type,
      };
      store.addXeokitElevationDeltaMeasurement(rec);
      store.clearCurrentXeokitDraft();
      syncFromStore();
      updateSelectionBinding(rec.id);
      requestRender?.();
      return;
    }

    if (toolMode !== 'xeokit_measure_angle') return;
    // E3D Angle 2 Lines：不走三点草稿，两击各转成线 / 面操作数。
    if (isTwoLineAngleMode()) {
      handleLineAnglePick(canvas, e, hit, missOnModelWithoutPick);
      return;
    }
    const draft = store.currentXeokitAngleDraft.value;
    if (!draft) {
      if (!hit) {
        if (missOnModelWithoutPick) {
          updateHoverFeedback(canvas, e, null);
          requestRender?.();
        }
        return;
      }
      const point = measurementPointFromHit(hit);
      const nextDraft: XeokitAngleDraft = {
        id: nowId('xang'),
        kind: 'angle',
        origin: point,
        corner: point,
        target: point,
        stage: 'finding_first_arm',
        visible: true,
        approximate: true,
        createdAt: Date.now(),
      };
      store.setCurrentXeokitAngleDraft(nextDraft);
      syncFromStore();
      requestRender?.();
      return;
    }

    if (!hit) {
      if (missOnModelWithoutPick) {
        updateHoverFeedback(canvas, e, null);
        requestRender?.();
        return;
      }
      store.clearCurrentXeokitDraft();
      clearHoverFeedback();
      syncFromStore();
      requestRender?.();
      return;
    }

    if (draft.stage === 'finding_first_arm') {
      const point = measurementPointFromHit(hit);
      store.setCurrentXeokitAngleDraft({
        ...draft,
        origin: point,
        stage: 'finding_second_arm',
        visible: true,
      });
      syncFromStore();
      requestRender?.();
      return;
    }

    const target = measurementPointFromHit(hit);
    // E3D：三点共线（0° / 180°）或有重合点时 `POSITION.plane()` 报 (2,886) / (2,892)、
    // `radius3PointsNoError` 回未设 ARC，窗体走
    // `alert.error('An angular dimension could not be constructed from the data selected')`
    // 并回到第 1 步（golden G6-03）。Web 这边同样不落记录、把草稿丢掉重新取顶点。
    const built = buildThreePointAngle(
      toDesignPoint(draft.corner, options.sceneWorldToDesignMetres),
      toDesignPoint(draft.origin, options.sceneWorldToDesignMetres),
      toDesignPoint(target, options.sceneWorldToDesignMetres),
    );
    if (!built.ok) {
      store.clearCurrentXeokitDraft();
      clearHoverFeedback();
      // E3D `radius3PointsNoError` 回未设 ARC → 窗体 `alert.error`（golden G6-03）。
      raiseMeasurementAlert(
        built.reason === 'coincident-point'
          ? '测量点重合，请重选顶点'
          : '三点共线，请重选顶点',
        'error',
      );
      syncFromStore();
      requestRender?.();
      return;
    }
    pickPointMessage.value = null;
    const rec: XeokitAngleMeasurementRecord = {
      id: draft.id,
      kind: 'angle',
      origin: draft.origin,
      corner: draft.corner,
      target,
      visible: true,
      approximate: hasApproximatePoint(draft.origin, draft.corner, target),
      createdAt: draft.createdAt,
      sourceAnnotationId: store.activeAnnotationContext.value?.id,
      sourceAnnotationType: store.activeAnnotationContext.value?.type,
    };
    store.addXeokitAngleMeasurement(rec);
    store.clearCurrentXeokitDraft();
    syncFromStore();
    updateSelectionBinding(rec.id);
    requestRender?.();
  }

  function onCanvasPointerCancel(_canvas: HTMLCanvasElement, _e: PointerEvent) {
    clickTracker.value = { down: null, moved: false };
    if (store.toolMode.value === 'xeokit_measure_elevation_point') {
      store.setCurrentXeokitElevationPointDraft(null);
      syncFromStore();
      requestRender?.();
    }
    clearHoverFeedback();
    clearMeasurementVisualAssists();
  }

  function dispose() {
    clearHoverFeedback();
    clearMeasurementVisualAssists();
    clearHoverPickCandidates();
    clearDesignAidGraphics();
    try { hoverOutlineHighlighter?.dispose(); } catch { /* ignore */ }
    hoverOutlineHighlighter = null;
    hoverOutlineRefno = null;
    try { hoverPickCandidateGroup.parent?.remove(hoverPickCandidateGroup); } catch { /* ignore */ }
    try { designAidGroup.parent?.remove(designAidGroup); } catch { /* ignore */ }
    requestedPtsetRefnos.clear();
    ptsetResponseByRefno.clear();
    ptsetErrorByRefno.clear();
    ptsetLoadStateByRefno.clear();
    ptsetChildRefnosByOwner.clear();
    requestedDesignPointRefnos.clear();
    designPointsByHost.clear();
    designPointErrorByHost.clear();
    designPointNounCache.clear();
    ptsetSnap.clear();
    ptsetHoverViz.clearAll();
    if (hoverMarkerEl) {
      hoverMarkerEl.remove();
      hoverMarkerEl = null;
    }
    if (pointerLensEl) {
      pointerLensEl.remove();
      pointerLensEl = null;
    }
  }

  watch(
    () => [
      store.xeokitDistanceMeasurements.value,
      store.xeokitAngleMeasurements.value,
      store.xeokitElevationPointMeasurements.value,
      store.xeokitElevationDeltaMeasurements.value,
      store.measurementDraftResult.value,
      store.toolMode.value,
      store.currentXeokitDistanceDraft.value,
      store.currentXeokitAngleDraft.value,
      store.currentXeokitElevationPointDraft.value,
      store.currentXeokitElevationDeltaDraft.value,
      options.annotationSystemRef?.value ?? null,
      options.getDimensionSystem?.() ?? null,
    ],
    () => {
      syncFromStore();
    },
    { deep: true, immediate: true },
  );

  watch(
    () => store.activeXeokitMeasurementId.value,
    (id) => {
      updateSelectionBinding(id);
    },
  );

  // 切 Angle 3 Points ↔ Angle 2 Lines（E3D 是两个按钮各起一包）：丢掉进行中的三点草稿 / 第一条线。
  watch(
    () => measurementStyle.state.angleMeasureVariant,
    () => {
      if (store.toolMode.value !== 'xeokit_measure_angle') return;
      const hadPending = clearLineAnglePending();
      const hadDraft = store.currentXeokitAngleDraft.value !== null;
      if (hadDraft) store.clearCurrentXeokitDraft();
      if (hadPending || hadDraft) {
        pickPointMessage.value = null;
        clearHoverFeedback();
        syncFromStore();
        requestRender?.();
      }
    },
  );

  watch(
    () => [store.toolMode.value, measurementStyle.state.distanceMeasureVariant, measurementStyle.state.measurementPickMode,
      measurementStyle.state.measurementPickLayer.pickType, measurementStyle.state.measurementPickLayer.filter,
      measurementStyle.state.measurementPickSources.tubing_axis.snap, dtxLayerRef.value],
    () => { cancelTubePicks(); },
    { flush: 'sync' },
  );

  // 切 Point to Point ↔ Shortest（Web 增强，d-619）：丢掉进行中的两点草稿 / 已选的第一项。
  watch(
    () => measurementStyle.state.distanceMeasureVariant,
    () => {
      if (store.toolMode.value !== 'xeokit_measure_distance') return;
      const hadPending = clearShortestPending();
      const hadDraft = store.currentXeokitDistanceDraft.value !== null;
      if (hadDraft) store.clearCurrentXeokitDraft();
      if (hadPending || hadDraft) {
        pickPointMessage.value = null;
        clearHoverFeedback();
        syncFromStore();
        requestRender?.();
      }
    },
  );

  watch(
    () => overlayContainerRef.value,
    () => {
      ensureOverlayElements();
      updateOverlayElements();
    },
    { immediate: true },
  );

  watch(
    () => [store.xeokitMarkerState.value, store.xeokitPointerLensState.value],
    () => {
      updateOverlayElements();
    },
    { deep: true },
  );

  watch(
    () => measurementStyle.state.elevationDatum,
    (datumElevation) => {
      store.syncXeokitElevationDatum(datumElevation);
      syncFromStore();
      requestRender?.();
    },
    { immediate: true },
  );

  watch(
    () => ({
      displayUnit: unitSettings.displayUnit.value,
      precision: unitSettings.precision.value,
      measurementUnits: measurementStyle.state.measurementUnits,
    }),
    () => {
      syncFromStore();
      requestRender?.();
    },
    { deep: true },
  );

  watch(
    () => ({ ...measurementStyle.state }),
    () => {
      if (!measurementStyle.state.measurementPickSources.ptset.show) {
        showHoverPtset(null);
      }
      if (!isActiveMode()) {
        clearHoverPickCandidates();
      }
      syncFromStore();
      requestRender?.();
    },
    { deep: true },
  );

  watch(
    () => useGetWorkMeasurementSync().measurementStaleById.value,
    () => {
      syncFromStore();
      requestRender?.();
    },
  );

  // 勾掉 Keep dimensions 当场收起已画的尺寸（E3D `keepAids()` 回调里直接 `clearAids()`），
  // 不等到下一次测量落地时才收。
  watch(
    () => measurementStyle.state.distanceKeepDimensions,
    (keep) => {
      if (keep) return;
      hideKeptDistanceDimensions();
      syncFromStore();
      requestRender?.();
    },
  );

  // 换拾取类型 / 拾取过滤器就放弃进行中的 Intersect 子拾取（E3D 切 pickType 会重置 numberOfPicks）。
  watch(
    () => [measurementStyle.state.measurementPickLayer.pickType, measurementStyle.state.measurementPickLayer.filter],
    () => {
      if (clearIntersectSession()) {
        pickPointMessage.value = null;
      }
    },
  );

  // 会话设计辅助变了（增删 / 显隐）或 viewer 就绪 / 换模型矩阵时重画 aid 图形（E3D `draw(aidNumber)`）。
  watch(
    () => [measurementAids.revision.value, readyRevision.value, dtxViewerRef.value, dtxLayerRef.value] as const,
    () => {
      renderDesignAids();
    },
    { immediate: true },
  );

  return {
    ready,
    statusText,
    stepText,
    canvasHint,
    /** 拾取失败 / Intersect 子拾取进度等提示（只读）。 */
    pickPointMessage: computed(() => pickPointMessage.value),
    /** 当前悬停捕捉目标（只读）。 */
    hoverSnapTarget: computed(() => hoverSnapTarget.value),
    currentMeasurement,
    selectedMeasurement,
    hasVisibleMeasurements,
    hasHiddenMeasurements,
    refreshReadyState,
    syncFromStore,
    activate,
    deactivate,
    reset,
    flyToMeasurement,
    setMeasurementVisible,
    setAllMeasurementsVisible,
    removeMeasurement,
    clearMeasurements,
    repeatLastDistanceMeasurement,
    persistDraftResult,
    handleDimensionSelectionChange,
    resolveMeasurementIdFromDimensionId,
    onCanvasPointerDown,
    onCanvasPointerMove,
    onCanvasPointerUp,
    onCanvasPointerCancel,
    queryDimensionSnapCandidates,
    loadDimensionAnchorCandidates,
    updateMarkerScales,
    dispose,
  };
}
