import { convertLength, formatLengthMeters, formatPdmsPos } from './unitFormat';

import type {
  LineAngleMeasurementInfo,
  MeasurementPoint,
  MeasurementRecord,
  PerpendicularMeasurementInfo,
  ShortestMeasurementInfo,
  Vec3,
  XeokitMeasurementRecord,
} from '@/composables/useToolStore';
import type { LengthUnit } from '@/composables/useUnitSettingsStore';

import { measurementDisplayLabel } from '@/composables/measurementSnapLabel';
import { MEASUREMENT_PICK_SOURCE_LABELS } from '@/composables/useMeasurementPickSources';
import { buildThreePointAngle } from '@/measurement/kernel/threePointAngle';
import {
  designPointToFrame,
  designVectorToFrame,
  type ReferenceFrameAxisLabels,
  type ResolvedReferenceFrame,
} from '@/measurement/reference-frame';
import { formatCompassDirection } from '@/measurement/reference-frame/compassDirection';
import {
  DEFAULT_MEASUREMENT_ANGLE_UNIT_SELECTION,
  formatMeasurementAngle,
  formatMeasurementAngleDms,
  type MeasurementAngleUnitSelection,
} from '@/measurement/units/measurementAngleUnits';
import {
  formatMeasurementLengthMeters,
  type MeasurementDistanceFormat,
} from '@/measurement/units/measurementUnits';
import { formatPdmsRef } from '@/utils/pdmsRefno';

type MeasurementLike = MeasurementRecord | XeokitMeasurementRecord;

export function getMeasurementPointElevation(point: MeasurementPoint): number {
  return Number(point.designWorldPos?.[2] ?? point.worldPos?.[2] ?? 0);
}

export function formatSignedLengthMeters(
  valueMeters: number,
  unit: LengthUnit,
  precision: number,
  opts?: { suffix?: boolean },
): string {
  const sign = valueMeters >= 0 ? '+' : '-';
  return `${sign}${formatLengthMeters(Math.abs(valueMeters), unit, precision, opts)}`;
}

export function formatMeasurementKindLabel(kind: MeasurementLike['kind']): string {
  switch (kind) {
    case 'distance':
      return '距离测量';
    case 'angle':
      return '角度测量';
    case 'elevation_point':
      return '点标高';
    case 'elevation_delta':
      return '高差';
  }
}

export function formatMeasurementRecordLabel(record: MeasurementLike): string {
  if (record.kind === 'distance') {
    if ('shortest' in record && record.shortest) return '最短距离';
    if ('perpendicular' in record && record.perpendicular) return '垂距测量';
  }
  if (record.kind === 'angle' && 'lineAngle' in record && record.lineAngle) return '两线夹角';
  return formatMeasurementKindLabel(record.kind);
}

function formatMeasurementPointSource(point: MeasurementPoint): string {
  const source = point.sourceInfo?.source;
  if (!source) return formatMeasurementEntityId(point.entityId);
  const label = MEASUREMENT_PICK_SOURCE_LABELS[source] ?? source;
  const pointLabel = measurementDisplayLabel(point.sourceInfo?.label);
  if (pointLabel === label || pointLabel.startsWith(`${label} `)) return pointLabel;
  if (source === 'mesh_graphics' && /^网格[边面]/.test(pointLabel)) return pointLabel;
  if (source === 'primitive_key_point' && pointLabel.startsWith('型材线')) return pointLabel;
  return pointLabel ? `${label} ${pointLabel}` : label;
}

function formatMeasurementEntityId(entityId: string): string {
  const objectMatch = /^o:([^:]+):\d+$/.exec(entityId);
  return formatPdmsRef(objectMatch?.[1] ?? entityId);
}

function formatMeasurementPoint(point: MeasurementPoint): string {
  const entityText = formatMeasurementEntityId(point.entityId);
  if (!point.sourceInfo) return entityText;
  const sourceText = formatMeasurementPointSource(point);
  return sourceText === point.entityId ? entityText : `${entityText} (${sourceText})`;
}

const SHORTEST_PAIR_LABELS: Readonly<Record<ShortestMeasurementInfo['kind'], string>> = {
  'point-point': '点 × 点',
  'point-line': '点 × 线',
  'point-plane': '点 × 面',
  'line-line': '线 × 线',
  'line-plane': '线 × 面',
  'plane-plane': '面 × 面',
};

/**
 * Web 增强「最短距离」的来源摘要（决策 `d-619`）：几何组合 · 两项标签 · witness 取法。
 * 结果卡的那一行与列表摘要 / 复制值共用这一串，两处口径不会走散。
 */
export function formatShortestMeasurementInfo(info: ShortestMeasurementInfo): string {
  const pair = SHORTEST_PAIR_LABELS[info.kind] ?? '两项';
  const first = measurementDisplayLabel(info.firstLabel).replace(/（[点线面]）$/, '');
  const second = measurementDisplayLabel(info.secondLabel).replace(/（[点线面]）$/, '');
  if (info.kind === 'line-line' && first === '直管轴线' && second === first) {
    if (info.parallel) return '平行直管轴线，起点取首次拾取位置';
    if (info.skew) return '异面直管轴线，取公垂线段';
    return '两条直管轴线';
  }
  const surfacePair = info.kind === 'point-point' && first === '模型表面点' && second === first;
  const items = surfacePair ? '两个模型表面点' : `${first || '第一项'} × ${second || '第二项'}`;
  const witness = info.parallel
    ? '平行，起点取首次拾取位置'
    : info.skew
      ? '异面，取公垂线段'
      : '';
  return [surfacePair ? '' : pair, items, witness].filter(Boolean).join(' · ');
}

// 按行标识显示中文，保留原始轴名与导出格式。
export function measurementResultLabel(row: { key: string; label: string }): string {
  switch (row.key) {
    case 'distance': return '距离';
    case 'vertical': return '垂直距离';
    case 'horizontal': return '水平距离';
    case 'direction': return '方向';
    case 'angle': return '角度';
    case 'dms': return '度分秒';
    case 'direction1': return '第一边方向';
    case 'direction2': return '第二边方向';
    default: return row.label.replace(/^Offset (.+)$/, '$1 分量');
  }
}

function formatResultEntry(row: PerpendicularMeasurementResultRow): string {
  return `${measurementResultLabel(row)} ${row.valueText}`;
}

export function formatPerpendicularMeasurementInfo(info: PerpendicularMeasurementInfo): string {
  const geometry = info.targetKind === 'line'
    ? '点→无限线'
    : info.targetKind === 'plane'
      ? '点→无限面'
      : '无轴线或平面，按两点距离计算';
  return [geometry, measurementDisplayLabel(info.targetLabel)].filter(Boolean).join(' · ');
}

type MeasurementSummaryOptions = {
  showAxisBreakdown?: boolean;
  referenceFrame?: ResolvedReferenceFrame;
  angleUnits?: MeasurementAngleUnitSelection;
  distanceFormat?: MeasurementDistanceFormat;
};

type MeasurementSummary = {
  value: string | null;
  components: { label: string; valueText: string }[];
  sources: string[];
};

/** 保留未换算的端点信息，缺设计坐标的旧记录不补零。 */
export function buildDistanceSummary(
  measurement: Extract<MeasurementLike, { kind: 'distance' }>,
  unit: LengthUnit,
  precision: number,
  opts?: MeasurementSummaryOptions,
): MeasurementSummary {
  const { origin, target } = measurement;
  const perpendicular = 'perpendicular' in measurement ? measurement.perpendicular : null;
  const shortest = 'shortest' in measurement ? measurement.shortest : null;
  // 最短距离记录的两端是最近点，来源应显示实际拾取的两个对象。
  const sources = perpendicular
    ? [
      `垂距 · ${formatPerpendicularMeasurementInfo(perpendicular)}`,
      `源点 ${formatMeasurementPoint(origin)} · ${perpendicular.targetKind === 'point' ? '目标点' : '垂足'} ${formatMeasurementPoint(target)}`,
    ]
    : [shortest
      ? `最短距离 ${formatShortestMeasurementInfo(shortest)}`
      : `起点 ${formatMeasurementPoint(origin)} -> 终点 ${formatMeasurementPoint(target)}`];
  if (!origin.designWorldPos || !target.designWorldPos) return { value: null, components: [], sources };
  let rows: (DistanceMeasurementResultRow | PerpendicularMeasurementResultRow)[];
  if (perpendicular) {
    rows = buildPerpendicularMeasurementResultRows(origin, target, unit, precision, opts?.distanceFormat);
  } else {
    const interpreted = opts?.referenceFrame && computeDistanceMeasurementResultInFrame(origin, target, opts.referenceFrame);
    const result = interpreted ?? computeDistanceMeasurementResult(origin, target);
    rows = result ? buildDistanceMeasurementResultRows(result, unit, precision, opts?.distanceFormat) : [];
  }
  return {
    value: rows.find(row => row.key === 'distance')?.valueText ?? null,
    components: opts?.showAxisBreakdown === false ? [] : rows
      .filter(row => row.key !== 'distance' && row.key !== 'direction')
      .map(row => ({
        label: row.key.startsWith('offset-') ? row.label.replace(/^Offset /, '') : measurementResultLabel(row),
        valueText: row.valueText,
      })),
    sources,
  };
}

type AngleRecord = Extract<MeasurementLike, { kind: 'angle' }>;

function angleResult(
  measurement: AngleRecord,
  opts: MeasurementSummaryOptions | undefined,
  display: 'word' | 'symbol',
) {
  const lineAngle = 'lineAngle' in measurement ? measurement.lineAngle ?? null : null;
  // E3D Angle 2 Lines：两条臂来自拾中的线 / 面，摘要里写的是那两项而不是三个点。
  const points = lineAngle
    ? `两线夹角 ${lineAngle.kind === 'line-plane' ? '线 × 面' : '线 × 线'} · ${measurementDisplayLabel(lineAngle.firstLabel) || '第一条线'} × ${measurementDisplayLabel(lineAngle.secondLabel) || (lineAngle.kind === 'line-plane' ? '面' : '第二条线')}`
    : `起点 ${formatMeasurementPoint(measurement.origin)} -> 顶点 ${formatMeasurementPoint(measurement.corner)} -> 终点 ${formatMeasurementPoint(measurement.target)}`;
  const rows = opts?.referenceFrame
    ? buildAngleMeasurementResultRows(
      measurement.corner,
      measurement.origin,
      measurement.target,
      opts.referenceFrame,
      opts.angleUnits,
      lineAngle,
      display,
    )
    : [];
  return { rows, points };
}

export function buildAngleSummary(measurement: AngleRecord, opts: MeasurementSummaryOptions): MeasurementSummary {
  const { rows, points } = angleResult(measurement, opts, 'symbol');
  return {
    value: rows.find(row => row.key === 'angle')?.valueText ?? null,
    components: rows.filter(row => row.key !== 'angle').map(row => ({
      label: measurementResultLabel(row),
      valueText: row.valueText,
    })),
    sources: [points],
  };
}

export function formatMeasurementSummary(
  measurement: MeasurementLike,
  unit: LengthUnit,
  precision: number,
  opts?: MeasurementSummaryOptions,
): string {
  switch (measurement.kind) {
    case 'distance': {
      const { value, components, sources } = buildDistanceSummary(measurement, unit, precision, opts);
      return [
        ...(value ? [`距离 ${value}`] : []),
        ...components.map(row => `${row.label} ${row.valueText}`),
        ...sources,
      ].join(' · ');
    }
    case 'angle': {
      const { rows, points } = angleResult(measurement, opts, 'symbol');
      if (rows.length === 0) return points;
      return `${rows.map((row) => `${measurementResultLabel(row)} ${row.valueText}`).join(' · ')} · ${points}`;
    }
    case 'elevation_point': {
      const datumElevation = Number.isFinite(measurement.datumElevation)
        ? measurement.datumElevation
        : 0;
      const interpreted = opts?.referenceFrame
        ? computeElevationPointMeasurementResultInFrame(
          measurement.point,
          datumElevation,
          opts.referenceFrame,
        )
        : null;
      const position = interpreted
        ? ` · ${formatFrameName(opts!.referenceFrame!)} ${formatFramePosition(
          interpreted.position,
          interpreted.axisLabels,
          unit,
          precision,
        )}`
        : measurement.point.designWorldPos
          ? ` · World ${formatPdmsPos(measurement.point.designWorldPos, unit, precision)}`
          : '';
      const absoluteElevation = interpreted?.absoluteElevation ?? measurement.absoluteElevation;
      const relativeElevation = interpreted?.relativeElevation ?? measurement.relativeElevation;
      return `点 ${formatMeasurementPointSource(measurement.point)}${position} · 绝对 ${formatSignedLengthMeters(absoluteElevation, unit, precision)} · 相对基准 ${formatSignedLengthMeters(relativeElevation, unit, precision)}`;
    }
    case 'elevation_delta': {
      const interpreted = opts?.referenceFrame
        ? computeElevationDeltaMeasurementResultInFrame(
          measurement.origin,
          measurement.target,
          opts.referenceFrame,
        )
        : null;
      return `起点 ${formatMeasurementPointSource(measurement.origin)} ${formatSignedLengthMeters(interpreted?.originElevation ?? measurement.originElevation, unit, precision)} · 终点 ${formatMeasurementPointSource(measurement.target)} ${formatSignedLengthMeters(interpreted?.targetElevation ?? measurement.targetElevation, unit, precision)} · 高差 ${formatSignedLengthMeters(interpreted?.deltaElevation ?? measurement.deltaElevation, unit, precision)}`;
    }
  }
}

/**
 * P0 仅支持 World 笛卡尔参考系，因此使用中性的 X/Y/Z。
 * E3D 的最终 X/Y/Z、E/N/U 或 U/V/W 文案受 COORD/UQCORD 与 wrt 影响，
 * 应在 ReferenceFrameResolver 落地后由参考系提供，不能在这里假定。
 */
export const DISTANCE_AXIS_LABELS: readonly [string, string, string] = ['X', 'Y', 'Z'];

/**
 * 标准距离结果模型。P0 仅解析 World XYZ；后续由参考系解析器提供
 * E3D COORD/WRT 对应的轴标签和局部分量。
 */
export type DistanceMeasurementResultValues = {
  /** 两点真实三维距离（米，设计坐标）。 */
  distance: number;
  /** Offset：两点偏移在当前参考系下的分量（P0 为 World ΔX/ΔY/ΔZ，米）。 */
  offsets: { frame: 'world'; components: Vec3 };
  /** 两点连线方向单位向量；零距离时为 null。 */
  direction: { vector: Vec3 } | null;
  /** 结果解释参考系；第一阶段只有 world。 */
  wrt: 'world';
};

/**
 * Offset 行的口径：普通帧是带符号的投影分量；GENSEC 帧是**非负**投影（E3D `offsetType()`，golden G3-04
 * `1920.14 / 400.28 / 4430.67mm`），显示时不带符号。
 */
export type DistanceOffsetMode = 'signed' | 'magnitude';

export type DistanceMeasurementFrameResultValues = Readonly<{
  distance: number;
  offsets: Readonly<{ components: Vec3 }>;
  /**
   * Unit direction components expressed in the resolved frame — except for a GENSEC frame,
   * where E3D expresses Direction in World (`gphmeasure.pmlfrm` 396–399, golden G3-04).
   */
  direction: Readonly<{ vector: Vec3 }> | null;
  axisLabels: ReferenceFrameAxisLabels;
  offsetMode: DistanceOffsetMode;
  frame: ResolvedReferenceFrame;
}>;

/** E3D 只对 `hardtype eq 'GENSEC'` 的 wrt 走特殊口径（SCTN 等不算）。 */
export function isGensecReferenceFrame(frame: ResolvedReferenceFrame): boolean {
  return frame.kind === 'element' && frame.noun === 'GENSEC';
}

/** 差向量在一组正交单位轴上的非负投影 |Δ·u| / |Δ·v| / |Δ·w|（E3D GENSEC 的 `offsetType()`）。 */
function projectMagnitudes(delta: Vec3, basis: ResolvedReferenceFrame['basis']): Vec3 {
  const along = (axis: readonly [number, number, number]): number => (
    Math.abs(delta[0] * axis[0] + delta[1] * axis[1] + delta[2] * axis[2])
  );
  return [along(basis.u), along(basis.v), along(basis.w)];
}

export type ElevationPointFrameResultValues = Readonly<{
  position: Vec3;
  absoluteElevation: number;
  relativeElevation: number;
  axisLabels: ReferenceFrameAxisLabels;
  frame: ResolvedReferenceFrame;
}>;

export type ElevationDeltaFrameResultValues = Readonly<{
  originElevation: number;
  targetElevation: number;
  deltaElevation: number;
  verticalAxisLabel: string;
  frame: ResolvedReferenceFrame;
}>;

/** 由起终点设计坐标派生距离结果模型；任一点缺坐标返回 null。 */
export function computeDistanceMeasurementResult(
  origin: MeasurementPoint,
  target: MeasurementPoint,
): DistanceMeasurementResultValues | null {
  const from = measurementPointDesignPos(origin);
  const to = measurementPointDesignPos(target);
  if (!from || !to) return null;
  const components: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const distance = Math.hypot(components[0], components[1], components[2]);
  return {
    distance,
    offsets: { frame: 'world', components },
    direction: distance > 0
      ? {
        vector: [
          components[0] / distance,
          components[1] / distance,
          components[2] / distance,
        ],
      }
      : null,
    wrt: 'world',
  };
}

/**
 * Reinterpret immutable design-world anchors in a resolved WRT frame.
 * The three-dimensional distance is invariant; only components and labels change.
 */
export function computeDistanceMeasurementResultInFrame(
  origin: MeasurementPoint,
  target: MeasurementPoint,
  frame: ResolvedReferenceFrame,
): DistanceMeasurementFrameResultValues | null {
  const from = measurementPointDesignPos(origin);
  const to = measurementPointDesignPos(target);
  if (!from || !to) return null;
  const designDelta: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const projected = designVectorToFrame(frame, designDelta);
  if (!projected.ok) return null;
  const distance = Math.hypot(...designDelta);
  // GENSEC 当 wrt（`gphmeasure.pmlfrm` 396–399 + G3-04）：Offset 是沿**截面标架**（yDir / zDir，不是 ORI）
  // 三根轴的**非负**投影，Direction 按 World 算。截面标架拿不到时退回 ORI 帧的轴。
  const gensec = isGensecReferenceFrame(frame);
  const components: Vec3 = gensec
    ? projectMagnitudes(designDelta, frame.sectionBasis ?? frame.basis)
    : [...projected.value];
  const directionSource: Vec3 = gensec ? designDelta : [...projected.value];
  return {
    distance,
    offsets: { components },
    direction: distance > 0
      ? {
        vector: [
          directionSource[0] / distance,
          directionSource[1] / distance,
          directionSource[2] / distance,
        ],
      }
      : null,
    axisLabels: frame.axisLabels,
    offsetMode: gensec ? 'magnitude' : 'signed',
    frame,
  };
}

export function computeElevationPointMeasurementResultInFrame(
  point: MeasurementPoint,
  datumElevation: number,
  frame: ResolvedReferenceFrame,
): ElevationPointFrameResultValues | null {
  const designPosition = measurementPointDesignPos(point);
  if (!designPosition || !Number.isFinite(datumElevation)) return null;
  const transformed = designPointToFrame(frame, designPosition);
  if (!transformed.ok) return null;
  const position: Vec3 = [...transformed.value];
  return {
    position,
    absoluteElevation: position[2],
    relativeElevation: position[2] - datumElevation,
    axisLabels: frame.axisLabels,
    frame,
  };
}

export function computeElevationDeltaMeasurementResultInFrame(
  origin: MeasurementPoint,
  target: MeasurementPoint,
  frame: ResolvedReferenceFrame,
): ElevationDeltaFrameResultValues | null {
  const from = measurementPointDesignPos(origin);
  const to = measurementPointDesignPos(target);
  if (!from || !to) return null;
  const originResult = designPointToFrame(frame, from);
  const targetResult = designPointToFrame(frame, to);
  if (!originResult.ok || !targetResult.ok) return null;
  return {
    originElevation: originResult.value[2],
    targetElevation: targetResult.value[2],
    deltaElevation: targetResult.value[2] - originResult.value[2],
    verticalAxisLabel: frame.axisLabels[2],
    frame,
  };
}

export type DistanceMeasurementResultRow = Readonly<{
  key: 'distance' | 'offset-x' | 'offset-y' | 'offset-z' | 'direction';
  label: string;
  valueText: string;
}>;

type DistanceMeasurementRowsSource = Readonly<{
  distance: number;
  offsets: Readonly<{ components: readonly [number, number, number] }>;
  direction: Readonly<{ vector: readonly [number, number, number] }> | null;
  axisLabels?: ReferenceFrameAxisLabels;
  /** 不给按 `signed`（World / 普通帧）；GENSEC 帧的结果给 `magnitude`，Offset 不带符号。 */
  offsetMode?: DistanceOffsetMode;
}>;

/**
 * 给定测量会话的 Units 选择时，结果表的长度按它渲染（E3D
 * `gphMeasure.measureFormat`）；不给就沿用调用方的全局显示单位 + 小数位。
 */
function lengthFormatters(
  unit: LengthUnit,
  precision: number,
  format?: MeasurementDistanceFormat | null,
): Readonly<{ plain: (v: number) => string; signed: (v: number) => string }> {
  if (!format) {
    return {
      plain: (v) => formatLengthMeters(v, unit, precision),
      signed: (v) => formatSignedLengthMeters(v, unit, precision),
    };
  }
  return {
    plain: (v) => formatMeasurementLengthMeters(v, format),
    signed: (v) => formatMeasurementLengthMeters(v, format, { signed: true }),
  };
}

/** E3D 标准距离结果的五行结构；P0 的参考系固定为 World XYZ。 */
export function buildDistanceMeasurementResultRows(
  result: DistanceMeasurementRowsSource,
  unit: LengthUnit,
  precision: number,
  format?: MeasurementDistanceFormat | null,
): DistanceMeasurementResultRow[] {
  const [offsetX, offsetY, offsetZ] = result.offsets.components;
  const labels = result.axisLabels ?? DISTANCE_AXIS_LABELS;
  const fmt = lengthFormatters(unit, precision, format);
  // GENSEC 帧的 Offset 是非负投影，E3D 单元格就是 `1920.14mm`，不带符号。
  const offsetText = result.offsetMode === 'magnitude'
    ? (v: number) => fmt.plain(Math.abs(v))
    : fmt.signed;
  const offsetRows: DistanceMeasurementResultRow[] = [
    {
      key: 'offset-x',
      label: `Offset ${labels[0]}`,
      valueText: offsetText(offsetX),
    },
    {
      key: 'offset-y',
      label: `Offset ${labels[1]}`,
      valueText: offsetText(offsetY),
    },
    {
      key: 'offset-z',
      label: `Offset ${labels[2]}`,
      valueText: offsetText(offsetZ),
    },
  ];
  // E3D 的 Direction 是罗盘字串（`DIRECTION.string()`），字母按当前 wrt 帧的三根轴走。
  // E3D 这张表原样带 ` WRT /*` 尾巴（`gphmeasure.pmlfrm` 403 只 `.trim()`，截图 G1-02-result），
  // 用户 2026-09-14 拍板不要——三张表都只出纯罗盘串，wrt 在结果卡顶上另有一格。
  const directionText = result.direction
    ? formatCompassDirection(result.direction.vector)
    : '--';

  return [
    {
      key: 'distance',
      label: 'Distance',
      valueText: fmt.plain(result.distance),
    },
    ...offsetRows,
    {
      key: 'direction',
      label: 'Direction',
      valueText: directionText,
    },
  ];
}

export type AngleMeasurementFrameResultValues = Readonly<{
  angleDeg: number;
  /** root → first 的单位方向，按当前 wrt 帧表达。 */
  direction1: Vec3;
  /** root → second 的单位方向，按当前 wrt 帧表达。 */
  direction2: Vec3;
  axisLabels: ReferenceFrameAxisLabels;
}>;

/**
 * 三点角在当前 wrt 帧下的结果。三点顺序是 E3D 的 root / first / second
 * （Web 草稿里分别是第一击 `corner`、第二击 `origin`、第三击 `target`）。
 * 角度本身与参考系无关（内核只报 minor 角），换帧只换两条臂方向的分量与轴标签。
 * 内核判退化（0° / 180° / 重合点）时回 null —— E3D 那边是 `alert.error`、不出结果。
 */
export function computeThreePointAngleInFrame(
  root: MeasurementPoint,
  first: MeasurementPoint,
  second: MeasurementPoint,
  frame: ResolvedReferenceFrame,
): AngleMeasurementFrameResultValues | null {
  const rootPos = measurementPointDesignPos(root);
  const firstPos = measurementPointDesignPos(first);
  const secondPos = measurementPointDesignPos(second);
  if (!rootPos || !firstPos || !secondPos) return null;
  const built = buildThreePointAngle(rootPos, firstPos, secondPos);
  if (!built.ok) return null;
  return angleValuesInFrame(built.value.angleDeg, built.value.direction1, built.value.direction2, frame);
}

/**
 * E3D「Angle 2 Lines」在当前 wrt 帧下的结果：角度与两条臂方向已由 `buildLineAngle` 记在记录里
 * （`gmfArc.radius2Lines` 的 ARC），这里只把两条臂换到帧里——与三点角同一张表、同一种 Direction
 * 口径（`gphAngleMeasure.setupForm` 对两种 ARC 一视同仁）。
 */
export function computeLineAngleInFrame(
  lineAngle: LineAngleMeasurementInfo,
  frame: ResolvedReferenceFrame,
): AngleMeasurementFrameResultValues | null {
  if (!Number.isFinite(lineAngle.angleDeg)) return null;
  return angleValuesInFrame(lineAngle.angleDeg, lineAngle.direction1, lineAngle.direction2, frame);
}

function angleValuesInFrame(
  angleDeg: number,
  direction1: readonly [number, number, number],
  direction2: readonly [number, number, number],
  frame: ResolvedReferenceFrame,
): AngleMeasurementFrameResultValues | null {
  const projected1 = designVectorToFrame(frame, [...direction1]);
  const projected2 = designVectorToFrame(frame, [...direction2]);
  if (!projected1.ok || !projected2.ok) return null;
  return {
    angleDeg,
    direction1: [...projected1.value],
    direction2: [...projected2.value],
    axisLabels: frame.axisLabels,
  };
}

export type AngleMeasurementResultRow = Readonly<{
  key: 'angle' | 'dms' | 'direction1' | 'direction2';
  label: string;
  valueText: string;
}>;

/**
 * E3D「Measure Angle」结果表的四行（`gphanglemeasure.pmlfrm` 334–342 / 407–410）：
 * `Decimal Angle`（按 Units 框的 Unit 换算 + Decimal Places，数值后面缀单位词）、
 * `DMS`（恒按十进制度截断出度 / 分 / 秒）、`Direction1` / `Direction2`
 * （两条臂的单位方向，按当前 wrt 帧表达，每个数也按 Decimal Places 出）。
 */
export function buildAngleMeasurementResultRows(
  root: MeasurementPoint,
  first: MeasurementPoint,
  second: MeasurementPoint,
  frame: ResolvedReferenceFrame,
  angleUnits: MeasurementAngleUnitSelection = DEFAULT_MEASUREMENT_ANGLE_UNIT_SELECTION,
  /** 两线夹角（E3D Angle 2 Lines）：给了就用记录里的角度与臂方向，不再从三点反推（0° 弧三点内核造不出）。 */
  lineAngle: LineAngleMeasurementInfo | null = null,
  display: 'word' | 'symbol' = 'word',
): AngleMeasurementResultRow[] {
  const values = lineAngle
    ? computeLineAngleInFrame(lineAngle, frame)
    : computeThreePointAngleInFrame(root, first, second, frame);
  if (!values) return [];
  // 两条 Direction 也是罗盘字串，`.before('WRT')` 切掉尾巴（371 / 392）；每个角度再按
  // Decimal Places 走一遍 `!!realFmt`（374–385，留尾零）。
  const directionText = (vector: Vec3): string => formatCompassDirection(vector, {
    decimals: angleUnits.decimalPlaces,
  });
  return [
    {
      key: 'angle',
      label: 'Decimal Angle',
      valueText: formatMeasurementAngle(values.angleDeg, angleUnits, display),
    },
    { key: 'dms', label: 'DMS', valueText: formatMeasurementAngleDms(values.angleDeg) },
    { key: 'direction1', label: 'Direction1', valueText: directionText(values.direction1) },
    { key: 'direction2', label: 'Direction2', valueText: directionText(values.direction2) },
  ];
}

export type PerpendicularMeasurementResultRow = Readonly<{
  key: 'distance' | 'vertical' | 'horizontal' | 'direction';
  label: string;
  valueText: string;
}>;

/**
 * E3D「Perpendicular to」结果的四行结构（`gphmeasure.perpendicularSetup`）：
 * Distance、Vertical = |Δup|（World）、Horizontal = √(Distance² − Vertical²)、
 * Direction 从垂足指向源点并固定按 World 表达（golden G4-06）。
 * `origin` 是源点，`target` 是垂足。
 */
export function buildPerpendicularMeasurementResultRows(
  origin: MeasurementPoint,
  target: MeasurementPoint,
  unit: LengthUnit,
  precision: number,
  format?: MeasurementDistanceFormat | null,
): PerpendicularMeasurementResultRow[] {
  const source = measurementPointDesignPos(origin);
  const foot = measurementPointDesignPos(target);
  if (!source || !foot) return [];
  const delta: Vec3 = [source[0] - foot[0], source[1] - foot[1], source[2] - foot[2]];
  const distance = Math.hypot(delta[0], delta[1], delta[2]);
  const vertical = Math.abs(delta[2]);
  const horizontal = Math.sqrt(Math.max(0, distance * distance - vertical * vertical));
  // 垂距的 Direction 从垂足指向源点，固定按 World 表达（golden G4-06）；
  // 这张表 `.before('WRT')` 切掉尾巴（`gphmeasure.pmlfrm` 666，截图 G4-03）。
  const directionText = distance > 0 ? formatCompassDirection(delta) : '--';
  const fmt = lengthFormatters(unit, precision, format);
  return [
    { key: 'distance', label: 'Distance', valueText: fmt.plain(distance) },
    { key: 'vertical', label: 'Vertical', valueText: fmt.plain(vertical) },
    { key: 'horizontal', label: 'Horizontal', valueText: fmt.plain(horizontal) },
    { key: 'direction', label: 'Direction', valueText: directionText },
  ];
}

function measurementPointDesignPos(point: MeasurementPoint): Vec3 | null {
  const value = point.designWorldPos;
  if (!value || value.length !== 3 || value.some(component => !Number.isFinite(component))) {
    return null;
  }
  return value;
}

/**
 * 三点角的角度值。走的是与结果表同一个内核（`buildThreePointAngle`，golden G6）：
 * 只报 minor 角，0° / 180° / 重合点回 null（E3D 那边这几种造不出 ARC）。
 * 三点顺序 root = `corner`（第一击）、first = `origin`、second = `target`。
 */
function computeAngleDegrees(
  origin: MeasurementPoint,
  corner: MeasurementPoint,
  target: MeasurementPoint,
): number | null {
  const o = measurementPointDesignPos(origin);
  const c = measurementPointDesignPos(corner);
  const t = measurementPointDesignPos(target);
  if (!o || !c || !t) return null;
  const built = buildThreePointAngle(c, o, t);
  return built.ok ? built.value.angleDeg : null;
}

export function angleMeasurementText(
  measurement: AngleRecord,
  angleUnits: MeasurementAngleUnitSelection,
  display: 'word' | 'symbol' = 'symbol',
): string | null {
  const info = 'lineAngle' in measurement ? measurement.lineAngle : null;
  const degrees = info && Number.isFinite(info.angleDeg)
    ? info.angleDeg
    : computeAngleDegrees(measurement.origin, measurement.corner, measurement.target);
  return degrees === null ? null : formatMeasurementAngle(degrees, angleUnits, display);
}

/** 右键菜单「复制值」文本：距离/角度/标高/高差的当前显示值。 */
export function buildMeasurementValueText(
  measurement: MeasurementLike,
  unit: LengthUnit,
  precision: number,
  referenceFrame?: ResolvedReferenceFrame,
  angleUnits: MeasurementAngleUnitSelection = DEFAULT_MEASUREMENT_ANGLE_UNIT_SELECTION,
  distanceFormat?: MeasurementDistanceFormat,
): string | null {
  switch (measurement.kind) {
    case 'distance': {
      const origin = measurement.origin.designWorldPos;
      const target = measurement.target.designWorldPos;
      if (!origin || !target) return null;
      const dx = target[0] - origin[0];
      const dy = target[1] - origin[1];
      const dz = target[2] - origin[2];
      return lengthFormatters(unit, precision, distanceFormat).plain(Math.hypot(dx, dy, dz));
    }
    case 'angle':
      return angleMeasurementText(measurement, angleUnits, 'word');
    case 'elevation_point': {
      const interpreted = referenceFrame
        ? computeElevationPointMeasurementResultInFrame(
          measurement.point,
          Number.isFinite(measurement.datumElevation) ? measurement.datumElevation : 0,
          referenceFrame,
        )
        : null;
      return formatSignedLengthMeters(
        interpreted?.absoluteElevation ?? measurement.absoluteElevation,
        unit,
        precision,
      );
    }
    case 'elevation_delta': {
      const interpreted = referenceFrame
        ? computeElevationDeltaMeasurementResultInFrame(
          measurement.origin,
          measurement.target,
          referenceFrame,
        )
        : null;
      return formatSignedLengthMeters(
        interpreted?.deltaElevation ?? measurement.deltaElevation,
        unit,
        precision,
      );
    }
  }
}

/** 右键菜单「复制分量」文本：距离测量的轴向分量（多行）。 */
export function buildMeasurementComponentsText(
  measurement: MeasurementLike,
  unit: LengthUnit,
  precision: number,
  referenceFrame?: ResolvedReferenceFrame,
  distanceFormat?: MeasurementDistanceFormat,
): string | null {
  if (measurement.kind !== 'distance') return null;
  if ('perpendicular' in measurement && measurement.perpendicular) {
    return buildPerpendicularMeasurementResultRows(
      measurement.origin, measurement.target, unit, precision, distanceFormat,
    ).filter(row => row.key === 'vertical' || row.key === 'horizontal')
      .map(formatResultEntry).join('\n') || null;
  }
  const origin = measurement.origin.designWorldPos;
  const target = measurement.target.designWorldPos;
  if (!origin || !target) return null;
  const interpreted = referenceFrame
    ? computeDistanceMeasurementResultInFrame(
      measurement.origin,
      measurement.target,
      referenceFrame,
    )
    : null;
  const deltas = interpreted?.offsets.components ?? [
    target[0] - origin[0],
    target[1] - origin[1],
    target[2] - origin[2],
  ];
  const labels = interpreted?.axisLabels ?? DISTANCE_AXIS_LABELS;
  const fmt = lengthFormatters(unit, precision, distanceFormat);
  const deltaText = interpreted?.offsetMode === 'magnitude'
    ? (delta: number) => fmt.plain(Math.abs(delta))
    : fmt.signed;
  return deltas
    .map((delta, index) => `${labels[index]} ${deltaText(delta)}`)
    .join('\n');
}

function formatFrameName(frame: ResolvedReferenceFrame): string {
  return frame.kind === 'world' ? '世界坐标系' : `参考构件 ${formatPdmsRef(frame.refno)}`;
}

function formatFramePosition(
  position: Vec3,
  labels: ReferenceFrameAxisLabels,
  unit: LengthUnit,
  precision: number,
): string {
  const digits = Math.max(0, Math.min(6, Math.floor(Number(precision) || 0)));
  return position.map((value, index) => (
    `${labels[index]} ${convertLength(value, 'm', unit).toFixed(digits)}${unit}`
  )).join(' ');
}

export function buildElevationPointLabelLines(input: {
  worldPosition?: Vec3;
  absoluteElevation: number;
  relativeElevation: number;
  unit: LengthUnit;
  precision: number;
  showAbsolute: boolean;
  showRelative: boolean;
}): string[] {
  const lines: string[] = [];
  if (input.worldPosition) {
    lines.push(`World ${formatPdmsPos(input.worldPosition, input.unit, input.precision)}`);
  }
  if (input.showAbsolute) {
    lines.push(`标高 ${formatSignedLengthMeters(input.absoluteElevation, input.unit, input.precision)}`);
  }
  if (input.showRelative) {
    lines.push(`相对基准 ${formatSignedLengthMeters(input.relativeElevation, input.unit, input.precision)}`);
  }
  return lines;
}

export function buildElevationDeltaLabelTexts(input: {
  originElevation: number;
  targetElevation: number;
  deltaElevation: number;
  unit: LengthUnit;
  precision: number;
}): {
  origin: string;
  target: string;
  delta: string;
} {
  return {
    origin: `起 ${formatSignedLengthMeters(input.originElevation, input.unit, input.precision)}`,
    target: `终 ${formatSignedLengthMeters(input.targetElevation, input.unit, input.precision)}`,
    delta: `高差 ${formatSignedLengthMeters(input.deltaElevation, input.unit, input.precision)}`,
  };
}
