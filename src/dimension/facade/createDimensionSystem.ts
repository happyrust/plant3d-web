import { GridAnnotationSource } from '../adapters/gridAnnotations';
import { inspectionPlaneForChain } from '../adapters/mbdInspection';
import { externalDimensionBounds } from '../adapters/normalizeExternalDimensions';
import { refreshDocumentAnchors } from '../domain/anchors';
import { createEmptyDimensionDocument } from '../domain/document';
import { layoutResultsToSvg } from '../export/svgOverlay';
import { DimensionPointerController } from '../interaction/pointerController';
import { DEFAULT_DIMENSION_FORMAT } from '../kernel/format';
import { SOLVESPACE_DIMENSION_THEME } from '../kernel/theme';
import { DimensionDocumentSession } from '../services/dimensionDocumentSession';
import { replayPendingCommands } from '../services/replayPendingCommands';
import { DimensionViewport } from '../viewport/dimensionViewport';
import { loadDimensionFont } from '../viewport/loadDimensionFont';
import { createDimensionViewerBindings } from '../viewport/viewerBindings';

import type { ExternalDimensionRecord } from '../adapters/normalizeExternalDimensions';
import type { DimensionCommand } from '../domain/commands';
import type { DimensionDocumentState } from '../domain/document';
import type { DimensionFormatPolicy } from '../kernel/format';
import type { LffFont } from '../kernel/glyph/lffParser';
import type { DimensionTheme } from '../kernel/theme';
import type {
  DesignBox,
  ExplicitArcInput,
  LayoutObstacle,
  LayoutObstacleSource,
  OcclusionProbeHints,
  OcclusionSource,
  ScreenRect,
  Vec3,
} from '../kernel/types';
import type { DimensionAnchorResolver } from '../ports/anchorResolver';
import type {
  DimensionDocumentRepository,
  SaveDimensionDocumentResult,
} from '../ports/repository';
import type { DimensionSnapPort } from '../ports/snapPort';
import type { DimensionCommandJournal } from '../services/commandJournal';
import type { ExternalDimensionRegistry, ExternalDimensionSource } from '../services/externalDimensionRegistry';
import type { ReplayPendingCommandsResult } from '../services/replayPendingCommands';
import type { DimensionFrameBreakdown } from '../viewport/dimensionViewport';
import type { Camera, Matrix4 } from 'three';

/**
 * Everything the dimension system needs to know about the hosting viewer.
 * The adapter answers "what is the viewer state right now"; the host only
 * has to call `notifyViewerChanged()` whenever camera, container size, DPR
 * or the model matrix may have changed. What happens on a change (projector
 * construction, size/DPR diffing, frame coalescing) stays behind this seam.
 */
export type DimensionViewerAdapter = Readonly<{
  getCamera(): Camera | null;
  /** Design Space metres -> scene world (ADR 0008). */
  getDesignToWorld(): Matrix4;
  getSize(): Readonly<{
    widthCssPx: number;
    heightCssPx: number;
    dpr: number;
  }>;
  requestRender(): void;
  /** 用设计坐标包围盒定位，只改变查看器相机。 */
  focusBounds?(bounds: DesignBox): void;
  focusPipeBounds?(bounds: DesignBox): void;
  focusAnnotationPlane?(plane: import('../adapters/mbdInspection').InspectionPlane): (() => boolean) | null;
  focusAnglePlane?(arc: ExplicitArcInput): (() => boolean) | null;
  /**
   * Model component boxes (Design Space corners, any orientation) that
   * intersect `region`, for billboard tags to keep clear of. Optional: a host
   * without one leaves the tags avoiding labels and dimension strokes only.
   */
  queryLayoutObstacles?(region: DesignBox): readonly LayoutObstacle[];
  /**
   * Screen rectangles (CSS px, container origin) of the overlays fixed on
   * the viewport — an axis gizmo, a legend — for billboard tags to keep
   * clear of. Optional: a host without one has no such overlays.
   */
  getLayoutOverlays?(): readonly ScreenRect[];
  /**
   * Whether visible model geometry meets the Design Space segment
   * `from → to` more than `toleranceM` short of `to` — the ray cast the
   * inspection display mode fades occluded dimensions by (S4, 2026-09-13).
   * `hints.subject` names the model element a tag's anchor sits on; that
   * element (and any body enclosing the anchor) must not count. Optional: a
   * host without one never fades anything in inspection mode.
   */
  isSegmentBlocked?(
    from: Vec3,
    to: Vec3,
    toleranceM: number,
    hints?: OcclusionProbeHints,
  ): boolean;
}>;

export type DimensionAnchorRefreshReport = Readonly<{
  /** True when no resolver is configured or nothing had to be resolved. */
  skipped: boolean;
  records: number;
  invalidated: number;
}>;

export type DimensionSystem = Readonly<{
  document: DimensionDocumentSession;
  viewport: DimensionViewport;
  pointer: DimensionPointerController;
  /** Injected snap seam for upcoming creation commands; null until wired. */
  snapPort: DimensionSnapPort | null;
  externalRegistry: ExternalDimensionRegistry;
  /** GRIDPL / GRIDCY 自动标注。绘制列表由宿主喂，视线在每次投影同步时更新。 */
  gridAnnotations: GridAnnotationSource;
  /**
   * Crash-recovery commands found in the journal at composition time.
   * Detected but never auto-replayed (ADR 0034); replay is a caller decision.
   */
  pendingRecoveryCommands: readonly DimensionCommand[];
  hasPendingRecovery(): boolean;
  getRecoveryPreview(): ReplayPendingCommandsResult | null;
  stageRecovery(latest: DimensionDocumentState): ReplayPendingCommandsResult | null;
  acceptRecovery(): ReplayPendingCommandsResult | null;
  discardRecovery(): void;
  persistDocument(
    options?: Readonly<{ preserveHistory?: boolean }>,
  ): Promise<SaveDimensionDocumentResult | null>;
  notifyViewerChanged(): void;
  replaceExternalSource(
    source: ExternalDimensionSource,
    records: readonly ExternalDimensionRecord[],
  ): void;
  exportSvg(exportedAt?: number): string;
  focusExternalDimension(id: string): boolean;
  /** 正视当前 MBD 安装角，返回仅对这条记录有效的一次性视角恢复操作。 */
  focusSelectedAnglePlane(): (() => boolean) | null;
  focusAnnotationPlane?(id: string): (() => boolean) | null;
  focusMbdSubject?(subject: string): boolean;
  focusVisiblePipes(): boolean;
  refreshAnchors(now?: number): Promise<DimensionAnchorRefreshReport>;
  dispose(): void;
}>;

export type CreateDimensionSystemInput = Readonly<{
  /** Viewer canvas that receives pointer events. */
  inputCanvas: HTMLCanvasElement;
  viewer: DimensionViewerAdapter;
  journal: DimensionCommandJournal;
  context: Readonly<{
    documentId: string;
    taskId?: string;
    formId?: string;
  }>;
  repository?: DimensionDocumentRepository;
  snapPort?: DimensionSnapPort;
  anchorResolver?: DimensionAnchorResolver;
  requestFrame: (callback: FrameRequestCallback) => number;
  cancelFrame: (id: number) => void;
  theme?: DimensionTheme;
  format?: DimensionFormatPolicy;
  /**
   * Observation seam: called after every viewport frame with its wall time
   * and the layout / paint split (W4-1 perf baseline). It never influences
   * what the frame does; omitted = nothing is measured.
   */
  onFrame?: (durationMs: number, breakdown: DimensionFrameBreakdown) => void;
  /** Test seam: font loading needs fetch + DecompressionStream in browsers. */
  loadFont?: () => Promise<LffFont>;
}>;

export type CreateDimensionSystemResult =
  | Readonly<{ ok: true; system: DimensionSystem }>
  | Readonly<{
      ok: false;
      stage: 'font' | 'document';
      error: unknown;
    }>;

/**
 * Composition root for the dimension system (ADR 0006, plan 05 Task 1):
 * hydrates the document, loads the glyph font, wires session -> viewport ->
 * pointer -> viewer bindings, and returns one disposable facade. On font or
 * document failure no half-working canvas is mounted.
 */
export async function createDimensionSystem(
  input: CreateDimensionSystemInput,
): Promise<CreateDimensionSystemResult> {
  const [fontResult, documentResult] = await Promise.allSettled([
    (input.loadFont ?? loadDimensionFont)(),
    input.repository
      ? input.repository.load({
        taskId: input.context.taskId,
        formId: input.context.formId,
      })
      : Promise.resolve(createEmptyDimensionDocument(input.context)),
  ]);
  if (fontResult.status === 'rejected') {
    return { ok: false, stage: 'font', error: fontResult.reason };
  }
  if (documentResult.status === 'rejected') {
    return { ok: false, stage: 'document', error: documentResult.reason };
  }
  const font = fontResult.value;
  const initialState = documentResult.value;

  const session = new DimensionDocumentSession({
    initialState,
    journal: input.journal,
  });
  const pendingRecoveryCommands: readonly DimensionCommand[] =
    session.pendingCommands;

  const theme = input.theme ?? SOLVESPACE_DIMENSION_THEME;
  const format = input.format ?? DEFAULT_DIMENSION_FORMAT;
  const queryLayoutObstacles = input.viewer.queryLayoutObstacles?.bind(input.viewer);
  const getLayoutOverlays = input.viewer.getLayoutOverlays?.bind(input.viewer);
  const obstacles: LayoutObstacleSource | undefined = queryLayoutObstacles || getLayoutOverlays
    ? {
      ...(queryLayoutObstacles ? { query: queryLayoutObstacles } : {}),
      ...(getLayoutOverlays ? { overlays: getLayoutOverlays } : {}),
    }
    : undefined;
  const isSegmentBlocked = input.viewer.isSegmentBlocked?.bind(input.viewer);
  const occlusion: OcclusionSource | undefined = isSegmentBlocked
    ? { isSegmentBlocked }
    : undefined;
  // The overlay lives in the viewport's own scene; the host draws it after
  // its frame with `viewport.renderOverlay(renderer, camera)` (ADR 0064).
  const viewport = new DimensionViewport({
    font,
    theme,
    format,
    requestFrame: input.requestFrame,
    cancelFrame: input.cancelFrame,
    requestRender: () => input.viewer.requestRender(),
    onReturnToPipe: subject => {
      const group = externalRegistry.snapshot.visibleRecords.filter(record => record.source === 'mbd'
        && record.mbdSubjectRefno === subject && 'lines' in record.layout
        && (record.layout.dimension3d || record.layout.tag?.pipeReference));
      if (group.length) focusRecords(group, 'measurement');
    },
    ...(obstacles ? { obstacles } : {}),
    ...(occlusion ? { occlusion } : {}),
    ...(input.onFrame ? { onFrame: input.onFrame } : {}),
  });
  viewport.setDocument(session.state);
  const { externalRegistry } = viewport;
  const gridAnnotations = new GridAnnotationSource(records => {
    externalRegistry.replaceSource('grid', records);
  });
  const unsubscribe = session.subscribe(state => viewport.setDocument(state));

  const pointer = new DimensionPointerController({
    canvas: input.inputCanvas,
    viewport,
    applyCommand: command => session.apply(command),
  });

  const bindings = createDimensionViewerBindings({
    enabled: true,
    mainCanvas: input.inputCanvas,
    viewport,
    pointer,
    getCamera: () => input.viewer.getCamera(),
    getDesignToWorld: () => input.viewer.getDesignToWorld(),
    getSize: () => input.viewer.getSize(),
    onView: forward => gridAnnotations.setView({ forward }),
  })!;

  let disposed = false;
  let recoveryBase = initialState;
  let recoveryCommands: readonly DimensionCommand[] | null =
    pendingRecoveryCommands.length > 0 ? pendingRecoveryCommands : null;

  function focusRecords(records: readonly ExternalDimensionRecord[], mode: 'all' | 'measurement' = 'all'): boolean {
    if (disposed || !input.viewer.focusBounds) return false;
    const bounds = externalDimensionBounds(records, mode);
    if (!bounds) return false;
    if (mode === 'measurement' && input.viewer.focusPipeBounds
      && records.some(r => r.source === 'mbd' && 'pipe3d' in r.layout && r.layout.pipe3d)) {
      input.viewer.focusPipeBounds(bounds);
    } else input.viewer.focusBounds(bounds);
    bindings.syncProjector();
    input.viewer.requestRender();
    return true;
  }

  const getRecoveryPreview = (): ReplayPendingCommandsResult | null => {
    if (!recoveryCommands || disposed) return null;
    return replayPendingCommands(recoveryBase, recoveryCommands);
  };

  const refreshAnchors = async (
    now = Date.now(),
  ): Promise<DimensionAnchorRefreshReport> => {
    const resolver = input.anchorResolver;
    const before = session.state;
    if (!resolver || disposed) {
      return { skipped: true, records: before.records.length, invalidated: 0 };
    }
    const after = await refreshDocumentAnchors(before, resolver, now);
    if (after === before || disposed) {
      return { skipped: true, records: before.records.length, invalidated: 0 };
    }
    session.acceptRefreshedState(after);
    const invalidated = after.records.filter(
      (record, index) =>
        record.validity === 'invalid'
        && before.records[index]?.validity !== 'invalid',
    ).length;
    return { skipped: false, records: after.records.length, invalidated };
  };

  return {
    ok: true,
    system: {
      document: session,
      viewport,
      pointer,
      snapPort: input.snapPort ?? null,
      externalRegistry,
      gridAnnotations,
      pendingRecoveryCommands,
      hasPendingRecovery(): boolean {
        return recoveryCommands !== null;
      },
      getRecoveryPreview,
      stageRecovery(latest): ReplayPendingCommandsResult | null {
        if (disposed) return null;
        recoveryBase = latest;
        recoveryCommands = session.pendingCommands;
        return getRecoveryPreview();
      },
      acceptRecovery(): ReplayPendingCommandsResult | null {
        const preview = getRecoveryPreview();
        if (!preview) return null;
        session.acceptReplayedState(preview);
        recoveryCommands = null;
        return preview;
      },
      discardRecovery(): void {
        if (!recoveryCommands || disposed) return;
        session.discardPendingCommands(recoveryBase);
        recoveryCommands = null;
      },
      async persistDocument(options = {}): Promise<SaveDimensionDocumentResult | null> {
        if (!input.repository || disposed) return null;
        const stateToSave = session.state;
        const commandsAtStart = session.pendingCommands;
        const result = await input.repository.save(stateToSave);
        if (!result.ok || disposed) return result;

        const persistedIds = new Set(
          commandsAtStart.map(command => command.commandId),
        );
        const laterCommands = session.pendingCommands.filter(
          command => !persistedIds.has(command.commandId),
        );
        if (session.state === stateToSave && laterCommands.length === 0) {
          session.acceptPersistedState(result.state, options);
          return result;
        }

        const replay = replayPendingCommands(result.state, laterCommands);
        if (replay.rejected.length > 0) {
          return {
            ok: false,
            reason: 'invalid',
            message: 'Commands created during dimension save could not be replayed',
          };
        }
        session.acceptReplayedState(replay, options);
        return result;
      },
      notifyViewerChanged(): void {
        if (disposed) return;
        bindings.syncProjector();
      },
      replaceExternalSource(source, records): void {
        if (disposed) return;
        externalRegistry.replaceSource(source, records);
      },
      focusExternalDimension(id): boolean {
        const candidates = externalRegistry.locationTargets(id);
        const record = candidates.find(item => item.id === id);
        if (!record) return false;
        const focus = (records: readonly ExternalDimensionRecord[]) => {
          if (!focusRecords(records, 'measurement')) return false;
          if (record.source === 'mbd' && record.mbdSubjectRefno && externalRegistry.snapshot.isolatedPipe) {
            externalRegistry.isolatePipe(record.mbdSubjectRefno);
          }
          return true;
        };
        const tag = record.mbdInspection;
        if (tag?.roomPoint || tag?.coordinateGroup) {
          const group = candidates.filter(r =>
            r.source === 'mbd' && r.mbdSubjectRefno === record.mbdSubjectRefno &&
            ((tag.roomPoint && tag.roomPoint === r.mbdInspection?.roomPoint)
            || (tag.coordinateGroup && tag.coordinateGroup === r.mbdInspection?.coordinateGroup)));
          return focus(group);
        }
        const group = record.pipeInfo?.group;
        const related = group ? candidates.filter(r =>
          r.mbdSubjectRefno === record.mbdSubjectRefno && r.pipeInfo?.group === group) : [record];
        return focus(related);
      },
      focusMbdSubject(subject) {
        return focusRecords(externalRegistry.snapshot.visibleRecords.filter(r =>
          r.source === 'mbd' && r.mbdSubjectRefno === subject));
      },
      focusAnnotationPlane(id) {
        if (disposed) return null;
        const record = externalRegistry.visibleRecord(id);
        if (record?.source !== 'mbd' || !record.mbdInspection || !('lines' in record.layout)) return null;
        const shape = record.mbdInspection.kind === 'angle_dim'
          ? record.layout.arcs?.[0] : record.mbdInspection.plane;
        if (!shape) return null;
        const chain = record.chainId ? externalRegistry.snapshot.visibleRecords.flatMap(other =>
          other.mbdSubjectRefno === record.mbdSubjectRefno && other.chainId === record.chainId
          && other.mbdInspection?.plane ? [other.mbdInspection.plane] : []) : [];
        const restore = input.viewer.focusAnnotationPlane?.(inspectionPlaneForChain(shape, chain));
        if (!restore) return null;
        bindings.syncProjector();
        input.viewer.requestRender();
        let pending = true;
        return () => {
          if (!pending || disposed) return false;
          pending = false;
          if (externalRegistry.visibleRecord(id) !== record || !restore()) return false;
          bindings.syncProjector();
          input.viewer.requestRender();
          return true;
        };
      },
      focusSelectedAnglePlane() {
        if (disposed) return null;
        const id = viewport.getSelection();
        const record = id ? externalRegistry.visibleRecord(id) : undefined;
        if (record?.source !== 'mbd' || !('lines' in record.layout) || record.layout.pipe3d !== 'angle') return null;
        const arc = record.layout.arcs?.[0];
        const restore = arc && input.viewer.focusAnglePlane?.(arc);
        if (!restore) return null;
        bindings.syncProjector();
        input.viewer.requestRender();
        let pending = true;
        return () => {
          if (!pending || disposed) return false;
          pending = false;
          if (viewport.getSelection() !== record.id || externalRegistry.visibleRecord(record.id) !== record) return false;
          if (!restore()) return false;
          bindings.syncProjector();
          input.viewer.requestRender();
          return true;
        };
      },
      focusVisiblePipes(): boolean {
        const { visibleRecords, pipeSubjects, isolatedPipe } = externalRegistry.snapshot;
        const pipes = visibleRecords.filter(record => record.source === 'mbd'
          && record.mbdSubjectRefno && pipeSubjects.has(record.mbdSubjectRefno));
        const measurements = pipes.filter(record => 'lines' in record.layout
          && (record.layout.dimension3d || record.layout.tag?.pipeReference));
        if (isolatedPipe && measurements.length) return focusRecords(measurements, 'measurement');
        return focusRecords(pipes);
      },
      exportSvg(exportedAt = Date.now()): string {
        if (disposed) throw new Error('Dimension system is disposed');
        const frame = viewport.getDisplayFrame();
        return layoutResultsToSvg(
          // 保持已发布帧的几何和样式，立即剔除用户刚从核对范围排除的标注。
          frame?.layouts.filter(layout => !externalRegistry.excludedByMbdFilter(layout.dimensionId)) ?? [],
          font,
          frame?.theme ?? theme,
          {
            formatPolicy: frame?.format ?? format,
            displayMode: frame?.displayMode ?? viewport.getDisplayMode(),
            viewport: frame ? {
              widthCssPx: frame.projector.widthCssPx,
              heightCssPx: frame.projector.heightCssPx,
              dpr: frame.projector.dpr,
            } : input.viewer.getSize(),
            exportedAt,
          },
        );
      },
      refreshAnchors,
      dispose(): void {
        if (disposed) return;
        disposed = true;
        gridAnnotations.clear();
        bindings.dispose();
        unsubscribe();
        viewport.dispose();
      },
    },
  };
}
