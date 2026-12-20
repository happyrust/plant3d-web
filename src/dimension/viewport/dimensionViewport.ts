import { Scene } from 'three';

import { inspectionLayouts } from '../adapters/mbdInspection';
import { normalizeExternalDimension } from '../adapters/normalizeExternalDimensions';
import { normalizeUserDimension } from '../adapters/normalizeUserDimensions';
import { emptyLayout } from '../kernel/layout/linear';
import { resolveDimensionStyleRole } from '../kernel/theme';
import { layoutViewport, reprojectLayouts, type ViewportLayoutBatch } from '../kernel/viewport/layoutViewport';
import { ExternalDimensionRegistry } from '../services/externalDimensionRegistry';

import {
  DimensionViewportScheduler,
  type DimensionViewportDirtyReason,
} from './invalidation';
import { PIPE_DISPLAY_POLICY, PipeFocus, type PipeFocusState } from './pipeDisplayPolicy';
import { ThreeSceneDimensionPainter } from './scenePainter';

import type { SceneDimensionPaintJob } from './scenePainter';
import type { ExternalDimensionRecord } from '../adapters/normalizeExternalDimensions';
import type { DimensionDocumentState } from '../domain/document';
import type { UserDimensionRecord, Vec3 as DomainVec3 } from '../domain/types';
import type { DimensionFormatPolicy } from '../kernel/format';
import type { LffFont } from '../kernel/glyph/lffParser';
import type { HitTarget } from '../kernel/hit/hitIndex';
import type { ViewportProjector } from '../kernel/projector';
import type { DimensionTheme } from '../kernel/theme';
import type {
  DimensionDisplayMode,
  ExplicitLayoutInput,
  InteractionState,
  LayoutObstacleSource,
  LayoutPrimitive,
  LayoutResult,
  NormalizedDimensionInput,
  OcclusionSource,
  ScenePrimitive,
  Vec2,
} from '../kernel/types';
import type { Camera, Matrix4, WebGLRenderer } from 'three';

/**
 * 一帧的来源（W4-1 口径）：`layout` = 跑了全量 `layoutViewport` + `scenePainter.paint`；
 * `style` = 只改交互样式的增量帧（`updateStyles`，必要时退回整幅 paint）；`camera` = 仅相机
 * 失效且 projector 未换，布局与画面都没动，只补一次 `requestRender()`。
 */
export type DimensionFrameKind = 'layout' | 'style' | 'camera';

/**
 * `onFrame` 的分解。三种 `kind` 都满足 `layoutMs + paintMs === 整帧`，但 `paintMs` 的含义
 * 随 `kind` 变：`layout` 帧是 `scenePainter.paint` 本身；`style` / `camera` 帧是整帧（后者
 * 根本没画）。要比画家成本只看 `kind === 'layout'`；要数全量布局帧按 `kind` 判，不要按
 * `layoutMs > 0`（极快的全量帧会测得 0）。`kind` 可选只为兑容只传两个耗时的调用方；
 * 视口自己总是写。
 */
export type DimensionFrameBreakdown = Readonly<{
  layoutMs: number;
  paintMs: number;
  kind?: DimensionFrameKind;
}>;

/**
 * 相机连续运动时的重排节流下限（W4-1）。绕轨脚本每帧都调
 * `notifyViewerChanged()`，若每次相机变化都全量重排，一帧都排不完；若只等
 * 静止 80 ms，运动中一次都不重排，标签就按旧投影摆放、帧耗时也完全不可观测。
 */
const CAMERA_MOTION_LAYOUT_INTERVAL_MS = 100;

function subtract(a: DomainVec3, b: DomainVec3): DomainVec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

/**
 * 每帧愿意花在线顶点写入上的段数预算（§11.17）。
 *
 * 实测（热缓存、1920×1080 dpr2、Ryzen 9 7950X）单段约 **0.34 µs**，所以
 * 47 000 段 ≈ 16 ms，正好一个 60 fps 帧。取 40 000 留出余量给同帧的布局、
 * 三角与填充通道。
 *
 * 这是**算法结构**而不是可调参数：它由「一帧 16 ms」与「单段 0.34 µs」两个
 * 事实决定，换机器会变的是那个 µs 数，不是这里的分母。真要按机器自适应，
 * 得在运行时量 `advance()` 的实测耗时做闭环，那是另一条活（§11.17 末尾）。
 */
const SEGMENT_BUDGET_PER_FRAME = 40_000;

/**
 * 按段数预算决定每帧写多少条布局（§11.17）。
 *
 * 为什么不用记录数：19 206 条记录里每条段数从 0 到 371 不等，98 % 的段来自
 * 字形 run。按记录数切批会让「一批」的成本相差三个数量级——`ceil(n/3)` 在
 * 310 BRAN 上量到单批 153 ms，按段预算切则是 15 ms。
 *
 * 一条记录都不写会让 `advance` 永远推进不了，所以至少 1 条。总段数在预算内
 * 时一次写完（`layouts.length`），不额外引入帧延迟。
 */
function batchLayoutsFor(
  painter: Readonly<{ segmentCounts: (layouts: readonly LayoutResult[]) => readonly number[] }>,
  layouts: readonly LayoutResult[],
  segmentBudget: number,
): number {
  if (layouts.length <= 1) return Math.max(1, layouts.length);
  const counts = painter.segmentCounts(layouts);
  let budget = 0;
  let used = 0;
  for (const count of counts) {
    if (budget > 0 && used + count > segmentBudget) break;
    used += count;
    budget += 1;
  }
  // 单条记录的段数就可能超过整帧预算（371 段/条的上限还远低于 4 万，但
  // 极端合成场景可以更大）：那种情况也要写它，否则永远推进不了。
  return Math.max(1, budget);
}

function addScaled(
  origin: DomainVec3,
  direction: DomainVec3,
  scale: number,
): DomainVec3 {
  return [
    origin[0] + direction[0] * scale,
    origin[1] + direction[1] * scale,
    origin[2] + direction[2] * scale,
  ];
}

function dot(a: DomainVec3, b: DomainVec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function length(vector: DomainVec3): number {
  return Math.sqrt(dot(vector, vector));
}

function axisVector(record: Extract<
  UserDimensionRecord,
  { kind: 'projected' }
>): DomainVec3 {
  if (record.axis.kind === 'semantic-direction') return record.axis.snapshot;
  if (record.axis.axis === 'x') return [1, 0, 0];
  if (record.axis.axis === 'y') return [0, 1, 0];
  return [0, 0, 1];
}

function cross(a: DomainVec3, b: DomainVec3): DomainVec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function unit(vector: DomainVec3): DomainVec3 | null {
  const vectorLength = length(vector);
  return vectorLength > 1e-12
    ? [vector[0] / vectorLength, vector[1] / vectorLength, vector[2] / vectorLength]
    : null;
}

/**
 * 线性 / 投影尺寸的设计空间放置（#75）：光标射线交到记录定下的尺寸平面上，交点相对基线的
 * 沿线参数是 `labelT`、垂直于尺寸线的有符号距离是 `offsetM` / `side`。射线与平面平行（侧看）
 * 时交不出，返回 null，由调用方退回屏幕法。
 */
export function linearPlacementOnPlane(
  baseline: Readonly<{ a: DomainVec3; b: DomainVec3 }>,
  plane: Readonly<{ normal: DomainVec3; dimensionDirection: DomainVec3 }>,
  ray: Readonly<{ origin: DomainVec3; direction: DomainVec3 }>,
): Readonly<{ offsetM: number; labelT: number; side: 1 | -1 }> | null {
  const normal = unit(plane.normal);
  const along = unit(plane.dimensionDirection);
  const rayDirection = unit(ray.direction);
  if (!normal || !along || !rayDirection) return null;
  const denominator = dot(rayDirection, normal);
  if (Math.abs(denominator) < 1e-6) return null;
  const t = dot(subtract(baseline.a, ray.origin), normal) / denominator;
  if (!Number.isFinite(t)) return null;
  const hit = addScaled(ray.origin, rayDirection, t);
  const relative = subtract(hit, baseline.a);
  const span = dot(subtract(baseline.b, baseline.a), along);
  if (Math.abs(span) < 1e-12) return null;
  const offsetDirection = unit(cross(normal, along));
  if (!offsetDirection) return null;
  const signed = dot(relative, offsetDirection);
  return {
    offsetM: Math.abs(signed),
    labelT: dot(relative, along) / span,
    side: signed >= 0 ? 1 : -1,
  };
}

function restyleLayout(
  result: LayoutResult,
  styleRole: string,
): LayoutResult {
  const restyle = <T extends Readonly<{ styleRole: string }>>(
    primitive: T,
  ): T => ({ ...primitive, styleRole }) as T;
  return {
    ...result,
    scenePrimitives: result.scenePrimitives.map(
      primitive => restyle(primitive) as ScenePrimitive,
    ),
    primitives: result.primitives.map(
      primitive => restyle(primitive) as LayoutPrimitive,
    ),
  };
}

type DimensionViewportBaseInput = Readonly<{
  font: LffFont;
  theme: DimensionTheme;
  format: DimensionFormatPolicy;
  requestFrame: (callback: FrameRequestCallback) => number;
  cancelFrame: (id: number) => void;
  onFrame?: (durationMs: number, breakdown: DimensionFrameBreakdown) => void;
  /** Model component boxes billboard tags keep clear of; omitted = none known. */
  obstacles?: LayoutObstacleSource;
  /**
   * Ray-cast seam for the inspection display mode; omitted = inspection
   * fades nothing (every record paints at its visible alpha).
   */
  occlusion?: OcclusionSource;
  /**
   * 每帧写多少段的预算（§11.17）。缺省 `SEGMENT_BUDGET_PER_FRAME`。
   *
   * 生产上不该改：它由「一帧 16 ms」与「单段 0.34 µs」两个事实决定。留这个
   * 口子是给测试显式钉住分帧契约——测试构造的文档只有十几条记录、总段数远
   * 小于真实预算，按真实预算会一批写完，那三条「必须跨帧」的用例就测不到
   * 它们要测的东西了。
   */
  segmentBudgetPerFrame?: number;
  /**
   * 相机连续运动时两次**全量重排**之间的最小间隔（W4-1）。缺省
   * `CAMERA_MOTION_LAYOUT_INTERVAL_MS`。
   *
   * 真实间隔取 `max(本值, 上次全量布局成本 × 2)`：固定间隔在重场景下会让每
   * 次重排都被下一次相机变化顶掉，分帧永远写不完、画面停在旧内容上。留这个
   * 口子是给测试显式钉住节流契约，生产上不该改。
   */
  cameraMotionLayoutIntervalMs?: number;
  onReturnToPipe?: (subject: string) => void;
}>;

export type DimensionViewportInput = DimensionViewportBaseInput & Readonly<{
  requestRender: () => void;
}>;

type DisplayFrame = ViewportLayoutBatch & Readonly<{
  pipeFocus?: PipeFocusState;
  projector: ViewportProjector;
  theme: DimensionTheme;
  format: DimensionFormatPolicy;
  displayMode: DimensionDisplayMode;
}>;

export class DimensionViewport {
  /**
   * The overlay's own scene. It is not part of the host scene graph: the
   * host draws it with `renderOverlay` after its frame (ADR 0064).
   */
  readonly overlayScene = new Scene();
  private readonly scenePainter: ThreeSceneDimensionPainter;
  private readonly scheduler: DimensionViewportScheduler;
  private modelVisible?: (key: string) => boolean;
  private userDocument?: DimensionDocumentState;
  private hiddenUsers = new Set<string>();
  private normalizedUsers: readonly NormalizedDimensionInput[] = [];
  private normalizedExternal: readonly (
    | NormalizedDimensionInput
    | ExplicitLayoutInput
  )[] = [];
  private projector: ViewportProjector | null = null;
  private preview: NormalizedDimensionInput | null = null;
  private selectionId: string | null = null;
  private hoverId: string | null = null;
  private readonly selectionListeners = new Set<
    (dimensionId: string | null) => void
  >();
  private readonly hoverListeners = new Set<
    (dimensionId: string | null) => void
  >();
  private readonly layoutListeners = new Set<
    (layouts: readonly LayoutResult[]) => void
  >();
  readonly externalRegistry = new ExternalDimensionRegistry();
  private readonly unsubscribeExternal: () => void;
  /** 后台布局只由绘制作业持有。几何、投影、命中和导出设置在 finish 时一起发布。 */
  private frame: DisplayFrame | null = null;
  // 上一次真正跑 layoutViewport 时使用的 projector；projector 在构造时
  // 快照了相机与 designToWorld，实例相同即投影未变，纯 camera 失效可复用布局。
  private lastLayoutProjector: ViewportProjector | null = null;
  private theme: DimensionTheme;
  private format: DimensionFormatPolicy;
  private displayMode: DimensionDisplayMode = 'engineering';
  private readonly focus = new PipeFocus();
  private switchTimer: ReturnType<typeof setTimeout> | null = null;
  private cameraSettleTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * 上一次全量布局的完成时刻与实测成本（W4-1）。`setProjector` 用它们决定
   * 这次相机变化是「重排」还是「只重绘」，成本取 `layoutMs + paintMs`（分帧
   * 时是全部批次的总耗时，见 `startBatchedPaint` 的 `report`）。
   */
  private lastFullLayoutAtMs = 0;
  private lastFullLayoutCostMs = 0;
  /**
   * 上一次**放行**全量布局的时刻（W4-1）。节流判据必须用它，不能用
   * `lastFullLayoutAtMs`：后者要等布局真正跑完（一帧 rAF + 布局 + 绘制，真实
   * 房间 20～30 ms）才更新，而这段时间里 `setProjector` 会被再调一次——那时
   * 「距上次完成」已超过间隔，判据重复放行，实际重排频率比下限高约 20 %
   * （实测 600 帧放行 120 次，而 100 ms 下限只允许约 100 次）。
   *
   * 记录**放行**时刻就没有这个窗口：放行即占位，下一次必须等满间隔。
   */
  private lastCameraLayoutGrantedAtMs = 0;
  private readonly pendingStyleIds = new Set<string>();
  /**
   * 分帧 paint 进行中（W5-5）。新几何写在画家的后台线缓冲里，屏幕上始终是
   * 上一次完整的一帧，所以这期间宿主照常渲染；`finish()` 时才换上新帧。
   */
  private painting = false;
  private paintFrameId: number | null = null;
  /** 在飞的分帧作业（W5-5）；新布局到来时作废它、按新布局重新分帧。 */
  private pendingPaint: Readonly<{
    job: SceneDimensionPaintJob;
    batchLayouts: number;
    finish: () => void;
  }> | null = null;
  /** 分帧期间暂存悬停和选中变化，等新几何发布后重放。 */
  private readonly deferredReasons = new Set<DimensionViewportDirtyReason>();
  private disposed = false;

  constructor(private readonly input: DimensionViewportInput) {
    this.theme = input.theme;
    this.format = input.format;
    this.overlayScene.name = 'dimension-overlay-scene';
    this.scenePainter = new ThreeSceneDimensionPainter(this.overlayScene, input.font);
    this.scheduler = new DimensionViewportScheduler({
      requestFrame: input.requestFrame,
      cancelFrame: input.cancelFrame,
      onFrame: reasons => this.render(reasons),
    });
    this.unsubscribeExternal = this.externalRegistry.subscribe(snapshot => {
      const { visibleRecords } = snapshot;
      const withdrawn = (id: string) => !this.externalRegistry.visibleRecord(id)
        && (snapshot.locationBlocks.has(id) || this.normalizedExternal.some(item => item.id === id));
      if (this.selectionId && withdrawn(this.selectionId)) this.setSelection(null);
      if (this.hoverId && withdrawn(this.hoverId)) this.setHover(null);
      const previous = this.focus.subject(this.selectionId);
      this.focus.update(snapshot);
      if (previous && previous !== this.focus.subject(this.selectionId)) this.setSelection(null);
      this.cancelSwitch();
      if (!visibleRecords.length && !this.normalizedExternal.length) return;
      this.normalizedExternal = (this.externalRegistry.isInspecting()
        ? inspectionLayouts(visibleRecords) : visibleRecords).map(normalizeExternalDimension);
      this.invalidate('external');
    });
  }

  /**
   * Draws the dimension overlay over the frame the host has just rendered
   * — after its post-processing (outline, FXAA, tone mapping, sRGB output)
   * — with the same camera (ADR 0064). Nothing of the frame is cleared;
   * only the depth buffer is, which the stroke passes use to paint every
   * pixel once (ADR 0062) and which no model depth must reach. The renderer
   * is left as it was found.
   */
  renderOverlay(renderer: WebGLRenderer, camera: Camera): void {
    if (this.disposed) return;
    // 分帧写入中也照画：新几何在后台缓冲，屏幕上的是上一次完整的一帧。以前
    // 这里要把剩余批次同步写完（310 BRAN 的房间一卡约 460 ms），现在不用了。
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    try {
      renderer.clearDepth();
      renderer.render(this.overlayScene, camera);
    } finally {
      renderer.autoClear = autoClear;
    }
  }

  syncModelVisibility(visible: (key: string) => boolean): void {
    if (this.disposed) return;
    this.modelVisible = visible;
    this.externalRegistry.syncModelVisibility(visible);
    if (this.userDocument && this.userDocument.records.some(record =>
      this.hiddenUsers.has(record.id) !== this.hiddenByScene(record))) this.setDocument(this.userDocument);
  }

  private hiddenByScene(record: DimensionDocumentState['records'][number]): boolean {
    const visible = this.modelVisible;
    if (!visible) return false;
    const anchors = record.kind === 'chain' ? record.anchors :
      record.kind === 'angular' ? [record.vertex, record.rayA, record.rayB] :
        record.kind === 'radial' ? [record.center, record.rim] : [record.a, record.b];
    const direction = record.kind === 'projected' ? record.axis : record.kind === 'radial' ? record.normal : undefined;
    const keys = anchors.flatMap(({ semanticRef }) => [
      semanticRef?.refno,
      semanticRef?.candidateId?.startsWith('mesh:o:') ? semanticRef.candidateId.slice(5) : undefined,
    ]);
    if (direction?.kind === 'semantic-direction') keys.push(direction.semanticRef.refno);
    return keys.some(key => key && !visible(key));
  }

  setDocument(state: DimensionDocumentState): void {
    this.userDocument = state;
    this.hiddenUsers = new Set(state.records.filter(record => this.hiddenByScene(record)).map(record => record.id));
    if (this.selectionId && this.hiddenUsers.has(this.selectionId)) this.setSelection(null);
    if (this.hoverId && this.hiddenUsers.has(this.hoverId)) this.setHover(null);
    this.normalizedUsers = state.records
      .filter(record => !this.hiddenUsers.has(record.id))
      .map(normalizeUserDimension)
      .filter((record): record is NormalizedDimensionInput => record !== null);
    this.invalidate('document');
  }

  setExternalDimensions(records: readonly ExternalDimensionRecord[]): void {
    if (!this.disposed) this.externalRegistry.replaceAll(records);
  }

  setProjector(projector: ViewportProjector): void {
    const previous = this.projector;
    this.projector = projector;
    this.scenePainter.resize(
      projector.widthCssPx,
      projector.heightCssPx,
      projector.dpr,
    );
    const sizeChanged = (
      !previous
      || previous.widthCssPx !== projector.widthCssPx
      || previous.heightCssPx !== projector.heightCssPx
    );
    if (this.focus.exits(projector)) {
      // Invalidate the pending near frame before its next paint slice.
      this.pendingPaint?.job.cancel();
      this.pendingPaint = null;
      this.painting = false;
      this.grantCameraLayout();
      return;
    }
    if (sizeChanged) this.invalidate('size');
    if (!previous || previous.dpr !== projector.dpr) this.invalidate('dpr');

    if (
      !previous
      || sizeChanged
      || (!this.frame?.layouts.length && !this.painting)
    ) {
      this.grantCameraLayout();
      return;
    }
    // 相机连续运动（绕轨、拖拽、飞行动画）时，不是每次变化都值得全量重排：
    // 重排一次的成本在真实房间里能到几百毫秒，每帧都排就一帧也排不完，画面
    // 反而停在旧内容上。但也不能像旧实现那样只等静止——那样运动中标签一直
    // 按旧投影摆放，帧耗时也完全不可观测。折中：按实测成本降频。
    //
    // 间隔取 `max(下限, 上次成本 × 2)`：保证一次重排至少占有它自己耗时两倍
    // 的时间窗口，成本高的场景自动降到接近「只在静止时重排」。分帧进行中放行
    // 的这次重排会作废在飞的作业、按新相机重新分帧（屏幕上一直是上一帧）。
    const intervalMs = Math.max(
      this.input.cameraMotionLayoutIntervalMs ?? CAMERA_MOTION_LAYOUT_INTERVAL_MS,
      this.lastFullLayoutCostMs * 2,
    );
    if (this.routeLabels || performance.now() - this.lastCameraLayoutGrantedAtMs >= intervalMs) {
      this.grantCameraLayout();
      return;
    }
    this.input.requestRender?.();
    if (this.cameraSettleTimer !== null) {
      clearTimeout(this.cameraSettleTimer);
    }
    this.cameraSettleTimer = setTimeout(() => {
      this.cameraSettleTimer = null;
      this.invalidate('camera');
    }, this.focus.enabled ? PIPE_DISPLAY_POLICY.settleMs : 80);
  }

  /**
   * 放行一次全量布局：记下放行时刻（节流判据的基准，见
   * `lastCameraLayoutGrantedAtMs`）、清掉静止兜底定时器，然后失效。
   */
  private grantCameraLayout(): void {
    this.lastCameraLayoutGrantedAtMs = performance.now();
    if (this.cameraSettleTimer !== null) {
      clearTimeout(this.cameraSettleTimer);
      this.cameraSettleTimer = null;
    }
    this.invalidate('camera');
  }

  setDesignToWorld(matrix: Matrix4): void {
    this.scenePainter.setDesignToWorld(matrix);
    this.input.requestRender?.();
  }

  setTheme(theme: DimensionTheme): void {
    this.theme = theme;
    this.invalidate('theme');
  }

  setFormat(format: DimensionFormatPolicy): void {
    this.format = format;
    this.invalidate('format');
  }

  /**
   * Engineering (default) paints every dimension in full; inspection runs
   * the occlusion pass on the next full layout and fades the records that
   * sit behind model geometry (S4, 2026-09-13). Switching re-lays out, so
   * the flags always belong to the current camera.
   */
  setDisplayMode(mode: DimensionDisplayMode): void {
    if (this.displayMode === mode) return;
    this.displayMode = mode;
    this.invalidate('display-mode');
  }

  getDisplayMode(): DimensionDisplayMode {
    return this.displayMode;
  }

  getPipeFocus(): PipeFocusState | null {
    return this.frame?.pipeFocus ?? null;
  }

  private cancelSwitch(): void {
    if (this.switchTimer !== null) clearTimeout(this.switchTimer);
    this.switchTimer = null;
  }

  leavePipeSegment(): boolean {
    const subject = this.focus.subject(this.selectionId);
    if (!subject) return false;
    this.setSelection(null);
    if (this.projector && this.focus.needsFit(subject, this.projector)) this.input.onReturnToPipe?.(subject);
    return true;
  }

  activateDimension(id: string): void {
    if (!this.focus.has(id)) return this.setSelection(id);
    const parent = this.focus.parent(id);
    if (parent === this.selectionId) this.leavePipeSegment();
    else this.setSelection(parent);
  }

  pickPipe(refno: string, point: Vec2): boolean {
    const p = this.projector;
    if (!p || this.getPipeFocus()?.mode === 'far' || !this.focus.enabled) return false;
    const hit = this.focus.pick(refno, point, p);
    if (!hit) return false;
    if (hit.id) this.activateDimension(hit.id);
    else {
      this.leavePipeSegment();
      this.focus.pin(hit.subject);
      this.invalidate('external');
    }
    return true;
  }

  setSelection(id: string | null): void {
    if (id && (this.hiddenUsers.has(id) || this.externalRegistry.isHiddenByModel(id))) return;
    if (this.selectionId === id) return;
    const subject = this.focus.subject(id);
    if (subject) this.focus.pin(subject);
    // Pipe selection can reveal a short reading, direction notes or a
    // folded tag. Both transitions change geometry and the hit index.
    const needsLayout = !!this.routeLabels && (!!id && this.routeLabels.targets.has(id)
      || !!this.selectionId && this.routeLabels.targets.has(this.selectionId)) || this.focus.has(id) || this.focus.has(this.selectionId) || [id, this.selectionId].some(key => {
      const record = key ? this.externalRegistry.visibleRecord(key) : undefined;
      if (record?.mbdInspection || (record && 'flatPipe' in record.layout && record.layout.flatPipe)) return true;
      const layout = record?.layout;
      return layout && 'pipe3d' in layout && (layout.pipe3d === 'dimension' || layout.pipe3d === 'angle'
        || layout.pipe3d && (layout.canGroup || layout.lod));
    });
    if (this.selectionId) this.pendingStyleIds.add(this.selectionId);
    if (id) this.pendingStyleIds.add(id);
    this.selectionId = id;
    this.selectionListeners.forEach(listener => listener(id));
    this.invalidate(needsLayout ? 'external' : 'interaction');
  }

  getSelection(): string | null {
    return this.selectionId;
  }

  subscribeSelection(
    listener: (dimensionId: string | null) => void,
  ): () => void {
    this.selectionListeners.add(listener);
    return () => this.selectionListeners.delete(listener);
  }

  /**
   * Fires when a full layout is published (camera, document, external source,
   * theme…) with the new `getLayouts()` batch — the seam UI uses to read
   * per-frame outcomes such as `derived.lodHidden`. Style-only restyles do
   * not fire; they never change what a layout contains.
   */
  subscribeLayouts(
    listener: (layouts: readonly LayoutResult[]) => void,
  ): () => void {
    this.layoutListeners.add(listener);
    return () => this.layoutListeners.delete(listener);
  }

  setHover(id: string | null): void {
    if (id && (this.hiddenUsers.has(id) || this.externalRegistry.isHiddenByModel(id))) return;
    if (this.hoverId === id) return;
    if (this.hoverId) this.pendingStyleIds.add(this.hoverId);
    if (id) this.pendingStyleIds.add(id);
    this.hoverId = id;
    this.hoverListeners.forEach(listener => listener(id));
    this.invalidate('interaction');
  }

  getHover(): string | null {
    return this.hoverId;
  }

  subscribeHover(
    listener: (dimensionId: string | null) => void,
  ): () => void {
    this.hoverListeners.add(listener);
    return () => this.hoverListeners.delete(listener);
  }

  setPreview(input: NormalizedDimensionInput | null): void {
    this.preview = input;
    this.invalidate('preview');
  }

  setExternalHidden(id: string, hidden: boolean): void {
    if (!this.disposed) this.externalRegistry.setHidden(id, hidden);
  }

  isExternalHidden(id: string): boolean {
    return this.externalRegistry.isHidden(id);
  }

  invalidate(reason: DimensionViewportDirtyReason): void {
    if (this.disposed) return;
    this.scheduler.invalidate(reason);
  }

  /** 相机变化时只在首次读取时重投已发布几何，同一投影下的后续命中直接复用索引。 */
  getDisplayFrame(): DisplayFrame | null {
    const { frame, projector } = this;
    if (!frame || !projector || frame.projector === projector) return frame;
    this.frame = {
      ...frame,
      ...reprojectLayouts(frame.layouts, { projector, font: this.input.font, theme: frame.theme }),
      projector,
    };
    return this.frame;
  }

  hitTest(point: Vec2, tolerancePx: number): HitTarget | null {
    const hit = this.getDisplayFrame()?.hitIndex.hitTest(point, tolerancePx);
    if (!hit || this.hiddenUsers.has(hit.dimensionId) || this.externalRegistry.isHiddenByModel(hit.dimensionId)) return null;
    return hit;
  }

  private routeLabels?: import('../kernel/collision/routeLabels').RouteLabels;

  setRouteLabels(targets: ReadonlyMap<string, { rank: number; distance: number }> | undefined): void {
    const offsets = this.routeLabels?.offsets ?? new Map();
    for (const id of offsets.keys()) if (!targets?.has(id)) offsets.delete(id);
    this.routeLabels = targets ? { targets, offsets, folded: new Set() } : undefined;
    this.invalidate('external');
  }

  foldedRouteLabels(): string[] {
    return [...(this.routeLabels?.folded ?? [])];
  }

  getLayouts(): readonly LayoutResult[] {
    return this.getDisplayFrame()?.layouts ?? [];
  }

  getCanvas(): HTMLCanvasElement | null {
    return null;
  }

  flushProjection(): void {
    if (!this.projector || this.disposed) return;
    if (this.cameraSettleTimer !== null) {
      clearTimeout(this.cameraSettleTimer);
      this.cameraSettleTimer = null;
    }
    // 强制通道也算一次放行（W4-1）：调用方（指针按下、基线采集）要的是「就按
    // 当前投影同步一次」，紧接着的相机变化不该立刻再排一次。
    this.lastCameraLayoutGrantedAtMs = performance.now();
    this.render(new Set(['camera']));
  }

  /** 当帧相机视向（设计系）；还没有投影时为 null。只给交互定尺寸平面与做视向校验，不入库。 */
  viewDirection(): DomainVec3 | null {
    return this.projector ? [...this.projector.forward] as DomainVec3 : null;
  }

  placementAtScreen(
    record: UserDimensionRecord,
    screen: Readonly<{ x: number; y: number }>,
  ): UserDimensionRecord['placement'] | null {
    const projector = this.projector;
    if (!projector) return null;

    if (record.kind === 'chain') {
      const first = record.anchors[0];
      const last = record.anchors[record.anchors.length - 1];
      if (!first || !last) return null;
      return this.placementAtScreen({
        ...record,
        kind: 'linear',
        a: first,
        b: last,
      }, screen);
    }

    if (record.kind === 'linear' || record.kind === 'projected') {
      const a = record.a.snapshot;
      const b = record.b.snapshot;
      if (!a || !b) return null;
      const baselineA = a;
      let baselineB = b;
      if (record.kind === 'projected') {
        const rawAxis = axisVector(record);
        const axisLength = length(rawAxis);
        if (axisLength <= 1e-12) return null;
        const axis: DomainVec3 = [
          rawAxis[0] / axisLength,
          rawAxis[1] / axisLength,
          rawAxis[2] / axisLength,
        ];
        baselineB = addScaled(a, axis, dot(subtract(b, a), axis));
      }
      const directions = record.directions;
      if (
        directions?.source === 'explicit'
        && directions.dimensionPlane
        && directions.dimensionDirection
      ) {
        const origin = projector.unproject({ x: screen.x, y: screen.y, depth: -1 });
        const far = projector.unproject({ x: screen.x, y: screen.y, depth: 1 });
        const onPlane = linearPlacementOnPlane(
          { a: baselineA, b: baselineB },
          {
            normal: directions.dimensionPlane.normal,
            dimensionDirection: directions.dimensionDirection,
          },
          { origin, direction: subtract(far, origin) },
        );
        if (onPlane) return onPlane;
      }
      const projectedA = projector.project(baselineA);
      const projectedB = projector.project(baselineB);
      const dx = projectedB.x - projectedA.x;
      const dy = projectedB.y - projectedA.y;
      const lineLengthSq = dx * dx + dy * dy;
      if (lineLengthSq <= 1e-9) return null;
      const cursorX = screen.x - projectedA.x;
      const cursorY = screen.y - projectedA.y;
      const labelT = (cursorX * dx + cursorY * dy) / lineLengthSq;
      const signedDistancePx =
        (dx * cursorY - dy * cursorX) / Math.sqrt(lineLengthSq);
      const midpoint: DomainVec3 = [
        (baselineA[0] + baselineB[0]) / 2,
        (baselineA[1] + baselineB[1]) / 2,
        (baselineA[2] + baselineB[2]) / 2,
      ];
      return {
        offsetM: Math.abs(signedDistancePx)
          * projector.worldPerPixelAt(midpoint),
        labelT,
        side: signedDistancePx >= 0 ? 1 : -1,
      };
    }

    if (record.kind === 'angular') {
      const vertex = record.vertex.snapshot;
      if (!vertex) return null;
      const projected = projector.project(vertex);
      const distancePx = Math.hypot(
        screen.x - projected.x,
        screen.y - projected.y,
      );
      return {
        ...record.placement,
        radiusM: distancePx * projector.worldPerPixelAt(vertex),
      };
    }

    const center = record.center.snapshot;
    const rim = record.rim.snapshot;
    if (!center || !rim) return null;
    const centerScreen = projector.project(center);
    const label = projector.unproject({
      x: screen.x,
      y: screen.y,
      depth: centerScreen.depth,
    });
    const leaderDirection = subtract(label, center);
    const leaderLength = length(leaderDirection);
    if (leaderLength <= 1e-12) return null;
    return {
      leaderDirection,
      labelDistanceM: Math.max(0, leaderLength - length(subtract(rim, center))),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.scheduler.dispose();
    if (this.paintFrameId !== null) {
      this.input.cancelFrame(this.paintFrameId);
      this.paintFrameId = null;
    }
    this.painting = false;
    this.pendingPaint = null;
    this.deferredReasons.clear();
    if (this.cameraSettleTimer !== null) {
      clearTimeout(this.cameraSettleTimer);
      this.cameraSettleTimer = null;
    }
    this.cancelSwitch();
    this.scenePainter.dispose();
    this.frame = null;
    this.userDocument = undefined;
    this.modelVisible = undefined;
    this.hiddenUsers.clear();
    this.normalizedUsers = [];
    this.normalizedExternal = [];
    this.selectionListeners.clear();
    this.hoverListeners.clear();
    this.layoutListeners.clear();
    this.projector = null;
    this.lastLayoutProjector = null;
    this.lastFullLayoutAtMs = 0;
    this.lastFullLayoutCostMs = 0;
    this.lastCameraLayoutGrantedAtMs = 0;
    this.preview = null;
    this.unsubscribeExternal();
    this.externalRegistry.clear();
    this.pendingStyleIds.clear();
    this.disposed = true;
  }

  private render(reasons: ReadonlySet<DimensionViewportDirtyReason>): void {
    if (!this.projector) return;
    // 分帧写入中只攒样式更新（见 `deferredReasons`），收尾时重放。其它原因——
    // 相机放行了新布局、文档 / 主题 / 尺寸变了——直接往下走：全量布局会作废
    // 在飞的作业、按新状态重新分帧，屏幕上一直是上一次完整的一帧。
    if (this.painting && [...reasons].every(reason => reason === 'interaction')) {
      for (const reason of reasons) this.deferredReasons.add(reason);
      return;
    }
    const startedAt = performance.now();
    if (
      this.frame
      && reasons.size === 1
      && reasons.has('interaction')
      && this.pendingStyleIds.size > 0
      && this.frame.layouts.length > 0
    ) {
      const inputById = new Map(
        [
          ...this.normalizedUsers,
          ...this.normalizedExternal,
          ...(this.preview ? [this.preview] : []),
        ].map(input => [input.id, input] as const),
      );
      const layouts = this.frame.layouts.map((layout) => {
        if (!this.pendingStyleIds.has(layout.dimensionId)) return layout;
        const source = inputById.get(layout.dimensionId);
        if (!source) return layout;
        const interaction: InteractionState =
          layout.dimensionId === this.selectionId
            ? 'selected'
            : layout.dimensionId === this.hoverId
              ? 'hovered'
              : 'normal';
        return restyleLayout(
          layout,
          this.frame?.pipeFocus?.subject && this.focus.has(layout.dimensionId) && 'dimension3d' in source && source.dimension3d
            ? interaction === 'hovered' ? 'hovered' : interaction === 'selected' ? 'pipe-selected' : 'pipe'
            : resolveDimensionStyleRole(source.role, interaction),
        );
      });
      const styleIds = new Set(this.pendingStyleIds);
      this.pendingStyleIds.clear();
      const { theme, displayMode } = this.frame;
      if (!this.scenePainter.updateStyles(layouts, theme, styleIds, displayMode)) {
        this.scenePainter.paint(layouts, theme, displayMode);
      }
      this.frame = { ...this.frame, layouts };
      this.input.requestRender?.();
      const completedAt = performance.now();
      this.input.onFrame?.(completedAt - startedAt, {
        layoutMs: 0,
        paintMs: completedAt - startedAt,
        kind: 'style',
      });
      return;
    }
    // 仅 'camera' 失效且 projector 实例未变（如纯指针按下触发的
    // flushProjection）时，布局结果必然与上次全量一致：跳过 layoutViewport，
    // 已绘制内容与当前 layouts/theme/displayMode 也保持一致，无需重绘，
    // 只补一次重绘请求并按增量分支同样的方式上报帧耗（`kind: 'camera'` 标明这帧没画）。
    if (
      reasons.size === 1
      && reasons.has('camera')
      && this.lastLayoutProjector === this.projector
      && (this.painting || this.frame?.layouts.length)
    ) {
      this.input.requestRender?.();
      const completedAt = performance.now();
      this.input.onFrame?.(completedAt - startedAt, {
        layoutMs: 0,
        paintMs: completedAt - startedAt,
        kind: 'camera',
      });
      return;
    }
    const inputs = [
      ...this.normalizedUsers,
      ...this.normalizedExternal,
      ...(this.preview ? [this.preview] : []),
    ];
    const interactions = new Map<string, InteractionState>();
    if (this.hoverId) interactions.set(this.hoverId, 'hovered');
    if (this.selectionId) interactions.set(this.selectionId, 'selected');

    this.cancelSwitch();
    const decision = this.focus.enabled
      ? this.focus.decide(this.projector, this.selectionId, startedAt, this.input.occlusion)
      : undefined;
    if (decision?.retryIn) {
      this.switchTimer = setTimeout(() => {
        this.switchTimer = null;
        if (!this.disposed) this.invalidate('external');
      }, Math.ceil(decision.retryIn));
    }
    if (decision && !decision.state.selected && this.focus.has(this.selectionId)) this.setSelection(null);
    const selected = this.selectionId && this.externalRegistry.visibleRecord(this.selectionId);
    const review = selected && selected.mbdInspection;
    const flat = selected && 'flatPipe' in selected.layout && selected.layout.flatPipe;
    const projector = this.projector;
    const layout = () => {
      const visible = decision ? inputs.filter(item => !decision.hidden.has(item.id)).map(item =>
        decision.reveal.has(item.id) && 'lines' in item ? { ...item, lod: undefined, canGroup: false } : item) : inputs;
      const revealed = review || flat ? visible.map(item => {
        if (!('lines' in item)) return item;
        if (flat && item.flatPipe?.key === flat.key) return { ...item, lod: undefined };
        if (!review) return item;
        const room = item.floorLabel;
        const sameChain = selected && selected.chainId && item.supportChain?.key === selected.chainId;
        if (item.id !== this.selectionId && !sameChain && !(review.roomPoint && room && 'point' in room && room.point === review.roomPoint)) return item;
        return { ...item, lod: undefined, canGroup: false };
      }) : visible;
      return layoutViewport(revealed, {
        projector,
        font: this.input.font,
        theme: this.theme,
        format: this.format,
      }, interactions, {
        pipePriority: decision?.priority,
        pipeProjections: decision?.projections,
        obstacles: this.input.obstacles,
        routeLabels: this.routeLabels,
        occlusion: this.input.occlusion,
        displayMode: this.displayMode,
      });
    };
    let batch = layout();
    if (decision && !decision.state.selected && decision.reveal.size) {
      const conflict = batch.layouts.some(l => l.derived.pipeConflicts?.length);
      const lostLength = batch.layouts.some(l => l.derived.lodHidden === 'pipe-density'
        && decision.priority.includes(l.dimensionId) && !decision.reveal.has(l.dimensionId));
      if (conflict || lostLength) {
        for (const id of decision.reveal) decision.hidden.set(id, 'pipe-density');
        batch = layout();
      }
    }
    const layoutCompletedAt = performance.now();
    this.lastLayoutProjector = this.projector;
    this.pendingStyleIds.clear();
    let next = 0;
    const layouts = decision ? inputs.map(item => {
      const reason = decision.hidden.get(item.id);
      return reason ? emptyLayout(item.id, item.labelPinned, 'formattedLabel' in item ? item.formattedLabel : '', reason)
        : batch.layouts[next++]!;
    }) : batch.layouts;
    this.startBatchedPaint({
      ...batch, layouts, pipeFocus: decision?.state,
      projector: this.projector, theme: this.theme, format: this.format, displayMode: this.displayMode,
    }, startedAt, layoutCompletedAt);
  }

  /**
   * 把这一批布局的绘制拆到若干帧（W5-5）。每帧往画家的后台线缓冲写一批，
   * 写完才 `finish()` 换上屏幕并 `requestRender()`；期间屏幕上是上一次完整的
   * 一帧，宿主照常渲染，不会有半成品上屏。
   *
   * 批大小按**段数预算**算，不按记录数（§11.17）。旧实现取 `ceil(layouts / 3)`，
   * 那个常数是在「2k 记录」口径下试出来的；真实房间里有 MBD 的 BRAN 数中位数
   * 19、p90 66、最大 310，310 个 BRAN 展开成 19 206 条记录 / 133 万段，按
   * `ceil(n/3)` 切是每批 6 402 条 / 单批 153 ms——三帧不但没摊平，反而每帧都
   * 卡 10 个刷新周期。
   *
   * 记录数不是成本单位：同一批 19 206 条记录里，每条段数从 0 到 371 不等，
   * 98 % 的段来自字形 run。实测（热缓存、1920×1080 dpr2、Ryzen 9 7950X）单批
   * 耗时与段数成正比，约 0.34 µs/段，所以按 `SEGMENT_BUDGET_PER_FRAME` 切能把
   * 单批压在 16 ms 内，与记录数无关。
   *
   * 布局很少时退化成一次写完，不额外引入帧延迟。
   *
   * `onFrame` 在**最后一批写完后**才上报，`paintMs` 是首帧起点到最后一批的
   * 总耗时——不是第一批的耗时。分帧把成本摊到多帧，但 W4-1 的 recorder 要的
   * 是「这次全量绘制总共花了多少」，报第一批会让基线低估数倍。
   */
  private startBatchedPaint(frame: DisplayFrame, frameStartedAt: number, layoutCompletedAt: number): void {
    // 上一次分帧还没写完就又来了新布局：旧作业必须作废，否则两批会交错
    // 写同一块缓冲，顶点顺序就乱了。取消不动已发布几何，所以安全。
    if (this.paintFrameId !== null) {
      this.input.cancelFrame(this.paintFrameId);
      this.paintFrameId = null;
    }
    // cancelFrame 未必拦得住已入队的旧回调（宿主可能是 rAF + 已入队）；
    // 把旧作业本身作废，它的 advance/finish 从此是 no-op，跑进来也写不
    // 进新作业的缓冲。必须在 pendingPaint 置空前拿到旧作业。
    this.pendingPaint?.job.cancel();
    this.painting = false;
    this.pendingPaint = null;
    // 旧作业作废时它攒下的失效原因不必重放：本次调用本身就是一次新的全量
    // 布局，那些原因已被满足。
    this.deferredReasons.clear();
    const { layouts, theme, displayMode } = frame;
    const job = this.scenePainter.paintAsync(layouts, theme, displayMode);
    const report = (): void => {
      const completedAt = performance.now();
      const layoutMs = layoutCompletedAt - frameStartedAt;
      const paintMs = completedAt - layoutCompletedAt;
      // 节流判据（W4-1）的输入：这次全量布局真正花了多少。分帧时 `paintMs`
      // 是全部批次的总耗时，所以 19 206 条记录的场景报的是 ≈540 ms 而不是
      // 第一批的 16 ms——间隔才会按真实成本放大。
      this.lastFullLayoutAtMs = completedAt;
      this.lastFullLayoutCostMs = layoutMs + paintMs;
      this.input.onFrame?.(completedAt - frameStartedAt, {
        layoutMs,
        paintMs,
        kind: 'layout',
      });
    };
    const finish = (): void => {
      job.finish();
      this.painting = false;
      this.pendingPaint = null;
      this.frame = frame;
      this.replayDeferredReasons();
      this.input.requestRender();
      report();
      if (this.layoutListeners.size > 0) {
        const published = this.getLayouts();
        this.layoutListeners.forEach(listener => listener(published));
      }
    };
    if (job.remaining() === 0) {
      finish();
      return;
    }
    const batchLayouts = batchLayoutsFor(
      this.scenePainter,
      layouts,
      this.input.segmentBudgetPerFrame ?? SEGMENT_BUDGET_PER_FRAME,
    );
    this.painting = true;
    this.pendingPaint = { job, batchLayouts, finish };
    const step = (): void => {
      // 旧作业被顶替后，它已入队的回调仍可能跑到：那种回调不得把新作业
      // 刚登记的帧 id 抹掉，也不得继续推进旧作业的写入进度。
      if (this.pendingPaint?.job !== job) return;
      this.paintFrameId = null;
      if (this.disposed) return;
      let done = false;
      try {
        done = job.advance(batchLayouts);
      } catch (error) {
        // advance 抛出时若什么都不做，paintFrameId 已空而 painting 停在
        // true：render() 永远早退、renderOverlay 每帧重抛，尺寸层永久冻结。
        // 作废作业、复位状态机、重放攒下的失效原因并请求重绘；异常本身不
        // 吞（留一条带上下文的日志），也不向上抛——宿主的 rAF 回调每帧
        // 抛一次会让整个 viewer 停摆。
        console.error(
          `[DimensionViewport] batched paint advance() threw; abandoning job (${layouts.length} layouts)`,
          error,
        );
        job.cancel();
        this.lastLayoutProjector = null;
        this.painting = false;
        this.pendingPaint = null;
        this.replayDeferredReasons();
        this.input.requestRender();
        return;
      }
      if (!done) {
        this.paintFrameId = this.input.requestFrame(step);
        return;
      }
      finish();
    };
    this.paintFrameId = this.input.requestFrame(step);
  }

  /**
   * 分帧收尾：把期间到达的失效原因放回 scheduler，让它们真正重跑一次布局
   * （W5-5）。没有它们，分帧期间改主题 / 换文档 / 动相机都会静默丢失。
   */
  private replayDeferredReasons(): void {
    if (this.deferredReasons.size === 0) return;
    const reasons = [...this.deferredReasons];
    this.deferredReasons.clear();
    for (const reason of reasons) this.invalidate(reason);
  }
}
