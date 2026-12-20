<!-- @ts-nocheck -->
<script setup lang="ts">
import { computed, markRaw, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';

import {
  Aperture,
  Eye,
  EyeClosed,
  EyeOff,
  Focus,
  House,
  Layers,
  Ruler,
  ScanEye,
  Search,
  Settings,
  Square,
  ChevronDown,
  X,
} from 'lucide-vue-next';
import {
  Box3,
  type CubeTexture,
  Matrix4,
  Raycaster,
  Vector2,
  Vector3,
} from 'three';

import type { PtsetResponse } from '@/api/genModelPdmsAttrApi';
import type { RowPreview } from '@/clearance/rows/preview';

import {
  MODEL_LINE_KINDS,
  MODEL_LINE_KIND_LABELS,
  createDefaultLineKindVisibility,
  type LineKindVisibility,
  type ModelLineKind,
} from '@/api/genModelV1Api';
import { fetchMbdV2ObjectData, fetchMbdV2ObjectsData, previewMbdObject } from '@/api/mbdV2Api';
import {
  reviewRecordCreate,
  reviewRecordGetByTaskId,
  type ReviewSnapshotAnnotationPayload,
  type ReviewSnapshotMeasurementPayload,
} from '@/api/reviewApi';
import { useClearanceDimensionSync } from '@/clearance/composables/useClearanceDimensionSync';
import { useClearanceXraySync } from '@/clearance/composables/useClearanceXraySync';
import { useComponentToWallClearance } from '@/clearance/composables/useComponentToWallClearance';
import { type ClearanceRecord } from '@/clearance/domain/clearanceRecord';
import { routeIdentity, storageKey } from '@/clearance/routeSettings';
import PipeRowPanel from '@/clearance/rows/PipeRowPanel.vue';
import { useClearanceStore } from '@/clearance/stores/useClearanceStore';
import {
  createDtxLoadViewportState,
  type DtxAfterInstancesLoadedOptions,
} from '@/components/dock_panels/dtxLoadViewportState';
import {
  formatGroupFailures,
  formatSideEffectFailures,
  mergeRootRefnoWithVisibleRefnos as mergeRefnoEntries,
  planShowRefnoDelta,
  prepareBranLoadPlan,
  rememberableDirectLoadedRefnos,
  resolveShowDbnumOverride,
  runBranLoadPlan,
  type AppliedShowGroup,
} from '@/components/dock_panels/multiBranLoadPlan';
import { bindViewerRightClickMenu } from '@/components/dock_panels/viewerRightClickGesture';
import { resolveViewerToolbarSelection } from '@/components/dock_panels/viewerToolbarSelection';
import ModelGenerationDialog from '@/components/model-generation/ModelGenerationDialog.vue';
import PipeDistanceDrawer from '@/components/pipe-distance/PipeDistanceDrawer.vue';
import ProjectSettingsDialog from '@/components/project/ProjectSettingsDialog.vue';
import RedeployDialog from '@/components/project/RedeployDialog.vue';
import { captureReviewClearanceSnapshot, hasReviewClearanceResults, prepareReviewClearanceRestore, ReviewClearanceConflictError, reviewClearanceSnapshotKey } from '@/components/review/reviewClearanceSnapshot';
import ReviewConfirmation from '@/components/review/ReviewConfirmation.vue';
import { reviewModelContextKey, reviewModelVersionKey, type ReviewModelContext } from '@/components/review/reviewModelContext';
import { loadReviewModelComparison, type LoadedReviewModelComparison } from '@/components/review/reviewModelContextRestore';
import { buildReviewConfirmSnapshotPayload } from '@/components/review/reviewPanelActions';
import RoomViewHudBar from '@/components/room/RoomViewHudBar.vue';
import SpatialQueryDrawer from '@/components/spatial-query/SpatialQueryDrawer.vue';
import AnnotationOverlayBar from '@/components/tools/AnnotationOverlayBar.vue';
import MeasurementContextMenu from '@/components/tools/MeasurementContextMenu.vue';
import MeasurementOverlayBar from '@/components/tools/MeasurementOverlayBar.vue';
import MeasurementWizard from '@/components/tools/MeasurementWizard.vue';
import ObjectMeasureDrawer from '@/components/tools/ObjectMeasureDrawer.vue';
import { resetDtxLod1, scheduleLod1Backfill } from '@/composables/dtxLodBackfill';
import { modelMbdRefnos, useMbdModelTargets } from '@/composables/mbdModelTargets';
import { modelLoadSessionView, requestStopModelLoad } from '@/composables/modelLoadSession';
import { useAnnotationBindingResolve } from '@/composables/useAnnotationBindingResolve';
import { reviewPersistenceScope } from '@/composables/useAnnotationDraftScopeSync';
import { useAnnotationThree } from '@/composables/useAnnotationThree';
import { hasPersistedBackgroundMode, useBackgroundStore } from '@/composables/useBackgroundStore';
import { useConsoleStore } from '@/composables/useConsoleStore';
import { ensureDbMetaInfoLoaded, getDbnumByRefno } from '@/composables/useDbMetaInfo';
import {
  loadDbnoInstancesForVisibleRefnosDtx,
  applyMaterialConfigToLoadedDtx,
  dtxLoaderRevision,
  listDtxTubeObjects,
  evictDtxRefnos,
  configureDtxLod1Backfill,
  invalidateDtxLoaderCaches,
  prefetchDtxGeometries,
  resolveDtxNounByRefno,
  resolveDtxObjectIdsByRefno,
  resolveDtxObjectIdsByUnitRefno,
  resolveDtxRefnoByObjectId,
  resolveDtxRefnosByUnitRefno,
} from '@/composables/useDbnoInstancesDtxLoader';
import { DISPLAY_THEME_PRESETS, isDisplayTheme, useDisplayThemeStore, type DisplayTheme } from '@/composables/useDisplayThemeStore';
import { ensurePanelAndActivate } from '@/composables/useDockApi';
import { useDtxTools } from '@/composables/useDtxTools';
import {
  createGenModelV1LoadedProbe,
  setGenModelV1LoadedProbe,
  startGenModelV1UpdateNotice,
} from '@/composables/useGenModelV1UpdateNotice';
import { useGetWorkMeasurementSync } from '@/composables/useGetWorkMeasurementSync';
import { forgetLoadedNode, resetLoadedNodes, useLoadedNodeStatus } from '@/composables/useLoadedNodeStatus';
import { useMbdDiagnosticsStore } from '@/composables/useMbdDiagnosticsStore';
import {
  createMbdExternalSync,
  type MbdLatestRefreshInput,
} from '@/composables/useMbdExternalSync';
import { MeasurementAnnotationManager } from '@/composables/useMeasurementAnnotation';
import { useMeasurementReferenceFrameStore } from '@/composables/useMeasurementReferenceFrameStore';
import {
  createModelReloadRound,
  forgetLoadedRootInScene,
  useModelGeneration,
} from '@/composables/useModelGeneration';
import {
  captureGetWorkWatermarks,
  forgetGetWorkRoot,
  loadedModelDbnums,
  noteGetWorkRoot,
  probeGetWorkNodeGone,
  readGetWorkMbdRefresh,
  registerGetWorkDerived,
  registerGetWorkScene,
  resetGetWorkRegistry,
} from '@/composables/useModelGetWork';
import { useModelLoadStatus } from '@/composables/useModelLoadStatus';
import { getModelTreeInstance } from '@/composables/useModelTreeStore';
import { usePipeDistanceStore } from '@/composables/usePipeDistanceStore';
import { usePipeInformationStore } from '@/composables/usePipeInformationStore';
import { collectPtsetEntries } from '@/composables/usePtsetVisualizationEntries';
import { usePtsetVisualizationThree } from '@/composables/usePtsetVisualizationThree';
import { useRenderLookStore } from '@/composables/useRenderLookStore';
import {
  getRenderStylePreset,
  RENDER_STYLE_PRESETS,
  useRenderStyleStore,
  type RenderStyle,
} from '@/composables/useRenderStyleStore';
import { useReviewStore } from '@/composables/useReviewStore';
import { notifyRoomClipInstancesLoaded } from '@/composables/useRoomClip';
import { openRoomInfo } from '@/composables/useRoomInfo';
import { useSelectionStore } from '@/composables/useSelectionStore';
import { useSpatialCompute } from '@/composables/useSpatialCompute';
import { initializeSpatialQueryFromUrl, useSpatialQuery } from '@/composables/useSpatialQuery';
import { useToolStore } from '@/composables/useToolStore';
import { dispatchTreeDiffContext } from '@/composables/useTreeVersionDiff';
import { useUnitSettingsStore, type LengthUnit } from '@/composables/useUnitSettingsStore';
import { useUserStore } from '@/composables/useUserStore';
import { applyLoadedModelHighlight, useViewerContext } from '@/composables/useViewerContext';
import { useXeokitMeasurementStyleStore } from '@/composables/useXeokitMeasurementStyleStore';
import {
  DIMENSION_XEOKIT_PREFIX,
  useXeokitMeasurementTools,
} from '@/composables/useXeokitMeasurementTools';
import { createDimensionFrameRecorder } from '@/debug/dimensionFrameStats';
import { activePersonalSession, createPersonalSession, personalCanvas } from '@/dimension';
import { pipeInformationToExternalDimensions } from '@/dimension';
import {
  PIPE_DISPLAY_POLICY,
  branClearanceTargetRefno,
  branClearanceToExternalDimensions,
  canEditUserDimension,
  createAngularEditSession,
  createChainEditSession,
  createDimensionSystem,
  createDtxDimensionViewerAdapter,
  createEmptyDimensionDocument,
  createLinearEditSession,
  createPlacementEditSession,
  createProjectedEditSession,
  createRadialEditSession,
  DtxDimensionAnchorResolver,
  DtxDimensionSnapPort,
  externalDimensionBounds,
  loadArchivedDimensionArchives,
  localDimensionDocumentId,
  LocalStorageDimensionCommandJournal,
  LocalStorageDimensionDocumentRepository,
  migrateLegacyDimensionArchives,
  resolveMbdGeometry,
  resolveMbdTube,
  ReviewDimensionRepository,
  shouldFrameExternalDimensions,
  type DimensionDocumentState,
  type DimensionSystem,
  type ExternalDimensionRecord,
} from '@/dimension';
import { getOutputProjectFromUrl, onCurrentProjectPathChange } from '@/lib/currentProject';
import {
  GLOBAL_UNIT_TO_FORMAT_UNITS,
  UNIT_SHORT_LABELS,
  resolveMeasurementDistanceFormat,
} from '@/measurement/units/measurementUnits';
import { getGenModelV1ModelSource, getModelSource } from '@/model-source';
import { fetchModelLinesForRoots } from '@/model-source/genModelV1/modelLines';
import { mapWithConcurrency } from '@/model-source/genModelV1/modelRecords';
import { subscribeGenModelV1GenerationChange } from '@/model-source/genModelV1/serviceLifecycle';
import { emitCommand, onCommand } from '@/ribbon/commandBus';
import { MEASUREMENT_GROUPS } from '@/ribbon/ribbonConfig';
import { ribbonIcons } from '@/ribbon/ribbonIcons';
import { emitToast } from '@/ribbon/toastBus';
import { modelOperationError } from '@/utils/modelOperationError';
import {
  formatModelUnitVersionTime,
  MODEL_UNIT_GEOMETRY_STATUS_COLORS,
  MODEL_UNIT_GEOMETRY_STATUS_LABELS,
  MODEL_UNIT_VERSION_COMPARE_EVENT,
  modelUnitVersionAbsentNote,
  type ModelUnitGeometryStatus,
  type ModelUnitVersionCompareOpenDetail,
} from '@/utils/modelUnitVersionCompare';
import { toRefnoKey } from '@/utils/refnoKey';
import { parseRefnoList, SHOW_REFNO_PARAM } from '@/utils/refnoListParam';
import { DTXLayer, DTXSelectionController, DTXViewCullController, readViewCullOptions } from '@/utils/three/dtx';
import { bindDynamicPivotToCanvas, createRememberedPivotMarker } from '@/utils/three/dtx/DynamicPivotCanvasBinding';
import { DynamicPivotController } from '@/utils/three/dtx/DynamicPivotController';
import { loadModelDisplayConfig } from '@/utils/three/dtx/materialConfig';
import { DTXOverlayHighlighter } from '@/utils/three/dtx/selection/DTXOverlayHighlighter';
import { LineOverlayLayer } from '@/utils/three/lineOverlayLayer';
import {
  angleMeasurementText,
  buildMeasurementComponentsText,
  buildMeasurementValueText,
} from '@/utils/xeokitMeasurementFormat';
import { beginCameraIntent, currentCameraIntent, isCameraIntentCurrent, supersedeCameraIntents } from '@/viewer/camera/cameraIntent';
import { computeSceneClipPlanes, resolveDynamicCameraNear } from '@/viewer/camera/clipPlanes';
import { flyToScope } from '@/viewer/camera/focusScope';
import {
  CIVIL_TRANSLUCENCY_STORAGE_KEYS,
  clampCivilTranslucentOpacityPercent,
  DEFAULT_CIVIL_TRANSLUCENCY_CONFIG,
  parseCivilTranslucencyConfig,
  resolvePickThroughCivilHit,
} from '@/viewer/dtx/civilTranslucency';
import { CadGrid } from '@/viewer/dtx/dtxCadGrid';
import { DtxCompatViewer } from '@/viewer/dtx/DtxCompatViewer';
import { loadDtxPrimitiveDemo } from '@/viewer/dtx/dtxPrimitiveDemo';
import { clampViewerPixelRatio, DtxViewer, type BackgroundMode } from '@/viewer/dtx/DtxViewer';
import { appendUniqueRefnos } from '@/viewer/dtx/loadedRefnoList';
import { shouldStopShowDbnumLoad } from '@/viewer/dtx/showDbnumLoadPolicy';
import {
  DEFAULT_DRAG_DOWNGRADE_OPTIONS,
  E3D31_HBAO,
  E3D_GRAPHICS_COLOUR_DEFAULTS,
  SGL_LOOK_PRESETS,
  SglLookPipeline,
  applySglLookPresetToPipelineParams,
  createDragDowngradeState,
  createDragPoseTracker,
  frameSampleMs,
  isDragDowngradeEnabled,
  loadSgl31EnvCube,
  probeRefreshMs,
  readDragDowngradeOptions,
  readFrameMetric,
  stepDragDowngrade,
  pdmsColourHex,
  type DragDowngradeOptions,
  type FrameMetric,
  type FrameTiming,
  type SglDowngradeLevel,
  type SglLookPresetId,
} from '@/viewer/e3dLook';
import { createModelUnitCompareController, fitComparisonOverview } from '@/viewer/modelUnitCompareController';
import {
  isVersionBrowseAttach,
  MODEL_VERSION_BROWSE_EVENT,
  respondVersionBrowseApi,
  type VersionBrowseApi,
} from '@/viewer/versionBrowseBridge';

defineProps<{
    params: {
        params: unknown;
        api: unknown;
        containerApi: unknown;
    };
}>();

const containerRef = ref<HTMLDivElement | null>(null);
const mainCanvas = ref<HTMLCanvasElement>();
const overlayContainer = ref<HTMLElement | null>(null);

const store = useToolStore();
const userStore = useUserStore();
const reviewStore = useReviewStore();
const consoleStore = useConsoleStore();
const modelLoadStatus = useModelLoadStatus();
/**
 * 状态条上的「停」（加载中可以停，2026-11-11）：状态条显示的是按节点的加载（`stopKey`），而且那个节点的加载此刻能停。
 * 整库显示、重新生成没有 / 不能停，不出按钮。
 */
const modelLoadStoppable = computed(() => {
  const key = modelLoadStatus.state.value.stopKey;
  return !!key && modelLoadSessionView(key)?.stoppable === true;
});
function stopCurrentModelLoad() {
  const key = modelLoadStatus.state.value.stopKey;
  if (key) requestStopModelLoad(key);
}
const unitSettings = useUnitSettingsStore();
const measurementStyle = useXeokitMeasurementStyleStore();
const measurementReferenceFrame = useMeasurementReferenceFrameStore();
const measurementDistanceFormat = computed(() => resolveMeasurementDistanceFormat(measurementStyle.state.measurementUnits, {
  unit: unitSettings.displayUnit.value,
  precision: unitSettings.precision.value,
}));
const selectionStore = useSelectionStore();
const spatialQueryStore = useSpatialQuery();
const spatialComputeStore = useSpatialCompute();
const viewerContext = useViewerContext();
const backgroundStore = useBackgroundStore();
const displayThemeStore = useDisplayThemeStore();
const renderStyleStore = useRenderStyleStore();
const clearanceStore = useClearanceStore();
const pipeDistanceStore = usePipeDistanceStore();
const pipeInformationStore = usePipeInformationStore();
const mbdDiagnosticsStore = useMbdDiagnosticsStore();

const initError = ref<string | null>(null);

// 渲染循环状态必须早于一切可能同步回调到 requestRender/renderFrame 的 watch 声明（含 dockview 布局恢复路径）
//（如下方 persistence 的 immediate+sync watcher）：组件重挂载（dockview 布局恢复等）时
// 共享模块态还在，回调会在 setup 早期同步执行，声明在后面就是 TDZ ReferenceError。
let rafId: number | null = null;
let needsRender = true;
let isRendering = false;

watch(
  initError,
  (message) => {
    viewerContext.viewerError.value = message;
  },
  { immediate: true }
);

const isDev = import.meta.env.DEV;

function normalizeRefnoKeyLike(raw: string): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const m = s.match(/^(\d+)\s*[\\/_-]\s*(\d+)$/);
  if (!m) return s;
  return `${m[1]}_${m[2]}`;
}

function normalizeCompareRefno(raw: unknown): string {
  return normalizeRefnoKeyLike(String(raw ?? '')) || '';
}

/**
 * 解析 `show_refno`（几何侧按 BRAN 直装，2026-11-02 起支持多值）。
 *
 * 编解码与 `mbd_refno` 同一套（`utils/refnoListParam.ts`）：逗号分隔、归一化、
 * 保序去重。单值 `?show_refno=A` 仍是 `['A']`，旧链接行为不变。
 */
function parseShowRefnos(search: string): readonly string[] {
  return parseRefnoList(search, SHOW_REFNO_PARAM);
}

function getSelectionStoreRefnos(): string[] {
  const rawSelectedRefnos = Array.isArray((selectionStore as any).selectedRefnos?.value)
    ? (selectionStore as any).selectedRefnos.value
    : (selectionStore.selectedRefno.value ? [selectionStore.selectedRefno.value] : []);

  const seen = new Set<string>();
  const out: string[] = [];
  for (const refno of rawSelectedRefnos) {
    const normalized = normalizeRefnoKeyLike(String(refno ?? ''));
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function isTruthyUrlQueryFlag(raw: string | null | undefined): boolean {
  const t = String(raw ?? '').trim().toLowerCase();
  return t === '1' || t === 'true' || t === 'yes';
}

type CameraViewMode = 'cad_weak' | 'cad_flat' | 'normal';

function getCameraFovByMode(mode: CameraViewMode): number {
  switch (mode) {
    case 'cad_flat':
      return 18;
    case 'normal':
      return 45;
    case 'cad_weak':
    default:
      return 30;
  }
}

function clampGlobalEdgeThresholdAngle(value: number): number {
  if (!Number.isFinite(value)) return 20;
  return Math.max(1, Math.min(60, Math.round(value)));
}

function clampFocusDimOpacityPercent(value: number): number {
  if (!Number.isFinite(value)) return 20;
  return Math.max(5, Math.min(100, Math.round(value)));
}

let lastMeasurementScene: unknown;
let lastMeasurementViewport: unknown;
let lastMeasurementRevision = -1;
let lastMeasurementCount = -1;
let lastSceneVisibilityRevision = -1;

function syncMeasurementVisibility(): void {
  const scene = compatViewerRef.value?.scene;
  const layer = dtxLayerRef.value;
  const viewport = dimensionSystem?.viewport;
  if (!scene || !layer || !viewport) return;
  if (scene === lastMeasurementScene && viewport === lastMeasurementViewport &&
    lastSceneVisibilityRevision === scene.measurementVisibilityRevision &&
    lastMeasurementRevision === layer.visibilityRevision && lastMeasurementCount === layer.objectCount) return;
  lastSceneVisibilityRevision = scene.measurementVisibilityRevision;
  lastMeasurementScene = scene;
  lastMeasurementViewport = viewport;
  lastMeasurementRevision = layer.visibilityRevision;
  lastMeasurementCount = layer.objectCount;
  const cache = new Map<string, boolean>();
  const isVisible = (key: string) => {
    const known = cache.get(key);
    if (known !== undefined) return known;
    const visible = scene.isMeasurementRefVisible(key);
    cache.set(key, visible);
    return visible;
  };
  viewport.syncModelVisibility(isVisible);
  scene.syncMeasurementFollowers(isVisible);
}

function syncGlobalEdgeOverlay(force = false): void {
  const dtxLayer = dtxLayerRef.value;
  const overlay = globalEdgeOverlayRef.value;
  if (!dtxLayer || !overlay) return;

  const revision = dtxLayer.visibilityRevision;
  const civilRevision = compatViewerRef.value?.scene.civilTranslucencyRevision ?? 0;
  if (!globalEdgeEnabled.value) {
    overlay.clear();
    lastGlobalEdgeRevision = revision;
    lastGlobalEdgeCivilRevision = civilRevision;
    return;
  }

  if (!force && revision === lastGlobalEdgeRevision && civilRevision === lastGlobalEdgeCivilRevision) return;
  lastGlobalEdgeRevision = revision;
  lastGlobalEdgeCivilRevision = civilRevision;

  const compatScene = compatViewerRef.value?.scene;
  const objectIds = compatScene
    ? dtxLayer.getVisibleObjectIds().filter((id) => !compatScene.isCivilTranslucentObject(id))
    : dtxLayer.getVisibleObjectIds();
  overlay.setHighlightedObjects(objectIds);
}

function applyCameraViewMode(mode: CameraViewMode): void {
  const viewer = dtxViewerRef.value;
  if (!viewer) return;
  const nextFov = getCameraFovByMode(mode);
  if (Math.abs((viewer.camera.fov || 0) - nextFov) < 1e-6) return;
  viewer.camera.fov = nextFov;
  viewer.camera.updateProjectionMatrix();
  requestRender();
}

function applyGlobalEdgeStyle(): void {
  const overlay = globalEdgeOverlayRef.value;
  if (!overlay) return;

  overlay.setStyle({
    showFill: false,
    edgeColor: globalEdgeColor.value,
    edgeOpacity: 1,
    edgeLineWidth: 1,
    edgeThresholdAngle: clampGlobalEdgeThresholdAngle(globalEdgeThresholdAngle.value),
    edgeAlwaysOnTop: false,
  });
  lastGlobalEdgeRevision = -1;
  syncGlobalEdgeOverlay(true);
  requestRender();
}

function onCameraViewModeChange(mode: CameraViewMode): void {
  cameraViewMode.value = mode;
  applyCameraViewMode(mode);
  try {
    localStorage.setItem('dtx_camera_mode', mode);
  } catch {
    // ignore
  }
}

function onGlobalEdgeEnabledChange(enabled: boolean): void {
  globalEdgeEnabled.value = enabled;
  applyGlobalEdgeStyle();
  try {
    localStorage.setItem('dtx_global_edges', enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

/**
 * 把 E3D 外观开关同步到 DTX 材质（光照公式 + 预设的光照常量 + 环境立方体贴图）
 * 与后处理管线（HLR / AO / 背景渐变）。
 */
function applySglLook(): void {
  const enabled = sglLookEnabled.value;
  const preset = SGL_LOOK_PRESETS[sglLookPreset.value];
  for (const layer of getSglDtxLayers()) {
    layer.setSglLighting(enabled, preset.light);
    layer.setSglEnvMap(sglEnvCubeRef.value);
  }
  const pipeline = sglPipelineRef.value;
  if (pipeline) {
    // 预设先把背景色 / 渐变端色写进去，再按面板上的三个子开关覆盖开关位
    applySglLookPresetToPipelineParams(pipeline.params, preset);
    pipeline.params.hlr.enabled = sglLookHlrEnabled.value;
    pipeline.params.ao.enabled = sglLookAoEnabled.value;
    pipeline.params.background.gradient = sglLookGradientEnabled.value;
    pipeline.params.aa.mode = sglLookAaEnabled.value ? 'msaa' : 'none';
  }
  const selection = selectionControllerRef.value;
  if (selection) applySglSelectionStyle(selection, enabled);
  requestRender();
}

/** web 自己的选中口径：整体染成品红 + OutlinePass 粉色描边（E3D 外观关时） */
const WEB_SELECTION_COLOR = 0xff4fd8;
const WEB_HOVER_COLOR = 0xffaa44;
/** E3D 口径（gphcolopt.default）：CE yellow、其余选中 / 悬停 = highlight white，整体染色、没有描边 */
const E3D_CE_COLOUR = pdmsColourHex(E3D_GRAPHICS_COLOUR_DEFAULTS.ce)!;
const E3D_HIGHLIGHT_COLOUR = pdmsColourHex(E3D_GRAPHICS_COLOUR_DEFAULTS.highlight)!;

/**
 * 选中 / CE 高亮跟 E3D 外观联动：开着时最近一次选进来的元素（CE）整体染 yellow、更早追加选中的染 white，
 * 关掉 OutlinePass 描边（E3D 没有描边）；关掉时回到 web 自己的品红 + 描边。
 */
function applySglSelectionStyle(selection: DTXSelectionController, e3d: boolean): void {
  if (e3d) {
    selection.setPrimarySelectionColor(E3D_CE_COLOUR);
    selection.setSelectionColor(E3D_HIGHLIGHT_COLOUR);
    selection.setHighlightColor(E3D_HIGHLIGHT_COLOUR);
    selection.setOutlineEnabled(false);
  } else {
    selection.setPrimarySelectionColor(null);
    selection.setSelectionColor(WEB_SELECTION_COLOR);
    selection.setHighlightColor(WEB_HOVER_COLOR);
    selection.setOutlineEnabled(true);
  }
}

/** E3D 外观开着时主场景走 SGL 管线（HLR / AO / 渐变背景），选中靠染色而不是 OutlinePass 的 composer */
function useSglLookRenderPath(): boolean {
  return sglLookEnabled.value && !!sglPipelineRef.value;
}

function getSglDtxLayers(): DTXLayer[] {
  const primary = dtxLayerRef.value;
  return primary ? [primary, ...showDbnumExtraDtxLayers] : [...showDbnumExtraDtxLayers];
}

/** 切预设：光照常量换掉，四个子开关回到该预设的出厂位（落盘在 store），显示主题联动与管线套用走下面的 watch */
function onSglLookPresetChange(id: SglLookPresetId): void {
  renderLookStore.setPreset(id);
}

function onSglLookEnabledChange(enabled: boolean): void {
  // 与「绘制样式」联动：开 E3D 外观 = 绘制样式 e3d；关掉 = 回工程图。样式已一致时直接写 store
  if (enabled && renderStyleStore.currentStyle.value !== 'e3d') {
    renderStyleStore.setRenderStyle('e3d');
    return;
  }
  if (!enabled && renderStyleStore.currentStyle.value === 'e3d') {
    renderStyleStore.setRenderStyle('engineering');
    return;
  }
  renderLookStore.setEnabled(enabled);
}

const SGL_LOOK_PREV_THEME_KEY = 'dtx_look_prev_theme';

/**
 * E3D 外观与元素颜色联动：开 E3D 外观 / 切预设时把显示主题切到预设的 `displayTheme`（e3dFactory，全 lightgrey），
 * 并记住之前的主题；关 E3D 外观时若主题还是预设那套就切回去。用户在 E3D 外观开着时手动换主题不受影响。
 */
function syncSglLookDisplayTheme(enabled: boolean): void {
  const preset = SGL_LOOK_PRESETS[sglLookPreset.value];
  const current = displayThemeStore.currentTheme.value;
  if (enabled) {
    if (current === preset.displayTheme) return;
    // 记住用户自己选的（非预设）主题，关 E3D 外观时切回去
    if (!isSglLookPresetTheme(current)) safeLsSet(SGL_LOOK_PREV_THEME_KEY, current);
    void onDisplayThemeChange(preset.displayTheme);
    return;
  }
  let prev: string | null = null;
  try {
    prev = localStorage.getItem(SGL_LOOK_PREV_THEME_KEY);
    localStorage.removeItem(SGL_LOOK_PREV_THEME_KEY);
  } catch {
    // ignore
  }
  if (isSglLookPresetTheme(current) && isDisplayTheme(prev) && prev !== current) {
    void onDisplayThemeChange(prev);
  }
}

function isSglLookPresetTheme(theme: string | null): boolean {
  return Object.values(SGL_LOOK_PRESETS).some((p) => p.displayTheme === theme);
}

function onSglLookHlrChange(enabled: boolean): void {
  renderLookStore.setHlr(enabled);
}

function onSglLookAoChange(enabled: boolean): void {
  renderLookStore.setAo(enabled);
}

function onSglLookGradientChange(enabled: boolean): void {
  renderLookStore.setGradient(enabled);
}

function onSglLookAaChange(enabled: boolean): void {
  renderLookStore.setAa(enabled);
}

function onLineKindVisibilityToggle(kind: ModelLineKind): void {
  const next = !lineKindVisibility.value[kind];
  lineKindVisibility.value = { ...lineKindVisibility.value, [kind]: next };
  lineOverlayLayerRef.value?.setKindVisible(kind, next);
  requestRender();
}

/** sglDx11 内嵌的环境立方体贴图：页面里只加载一次，加载完套到所有 DTX 层上 */
function ensureSglEnvCubeLoaded(): void {
  if (sglEnvCubeRef.value || sglEnvCubeLoading) return;
  sglEnvCubeLoading = true;
  loadSgl31EnvCube()
    .then((tex) => {
      sglEnvCubeLoading = false;
      if (sglLookDisposed) {
        tex.dispose();
        return;
      }
      sglEnvCubeRef.value = tex;
      for (const layer of getSglDtxLayers()) layer.setSglEnvMap(tex);
      requestRender();
    })
    .catch((e: unknown) => {
      sglEnvCubeLoading = false;
      console.warn('[ViewerPanel] E3D 环境立方体贴图加载失败，反射退回天/地两段灰度', e);
    });
}

/** 主场景那一笔：E3D 外观开着就走 SGL 后处理管线，否则直出 */
function renderMainScene(dtxViewer: DtxViewer): void {
  const pipeline = sglPipelineRef.value;
  if (sglLookEnabled.value && pipeline) {
    pipeline.render(dtxViewer.scene, dtxViewer.camera, null);
  } else {
    dtxViewer.renderer.render(dtxViewer.scene, dtxViewer.camera);
  }
}

function onGlobalEdgeThresholdInput(value: number | string): void {
  const next = clampGlobalEdgeThresholdAngle(Number(value));
  if (next === globalEdgeThresholdAngle.value) return;
  globalEdgeThresholdAngle.value = next;
  applyGlobalEdgeStyle();
  try {
    localStorage.setItem('dtx_edge_angle', String(next));
  } catch {
    // ignore
  }
}

function onFocusTransparencyEnabledChange(enabled: boolean): void {
  focusTransparencyEnabled.value = enabled;
  compatViewerRef.value?.scene.setAutoFocusTransparencyEnabled(enabled, {
    dimOpacity: focusDimOpacityPercent.value / 100,
  });
  safeLsSet('dtx_focus_transparency', enabled ? '1' : '0');
  requestRender();
}

function onFocusDimOpacityInput(value: number | string): void {
  const next = clampFocusDimOpacityPercent(Number(value));
  if (next === focusDimOpacityPercent.value) return;
  focusDimOpacityPercent.value = next;
  compatViewerRef.value?.scene.setFocusDimOpacity(next / 100);
  safeLsSet('dtx_focus_opacity', String(next));
  requestRender();
}

function applyCivilTranslucencyConfigToScene(): void {
  compatViewerRef.value?.scene.setCivilTranslucencyConfig({
    globalEnabled: civilGlobalTranslucentEnabled.value,
    selectedEnabled: civilSelectedTranslucentEnabled.value,
    opacity: civilTranslucentOpacityPercent.value / 100,
  });
  syncGlobalEdgeOverlay(true);
  requestRender();
}

function onCivilGlobalTranslucentChange(enabled: boolean): void {
  civilGlobalTranslucentEnabled.value = enabled;
  safeLsSet(CIVIL_TRANSLUCENCY_STORAGE_KEYS.globalEnabled, enabled ? '1' : '0');
  applyCivilTranslucencyConfigToScene();
}

function onCivilSelectedTranslucentChange(enabled: boolean): void {
  civilSelectedTranslucentEnabled.value = enabled;
  safeLsSet(CIVIL_TRANSLUCENCY_STORAGE_KEYS.selectedEnabled, enabled ? '1' : '0');
  applyCivilTranslucencyConfigToScene();
}

function onCivilTranslucentOpacityInput(value: number | string): void {
  const next = clampCivilTranslucentOpacityPercent(Number(value));
  if (next === civilTranslucentOpacityPercent.value) return;
  civilTranslucentOpacityPercent.value = next;
  safeLsSet(CIVIL_TRANSLUCENCY_STORAGE_KEYS.opacity, String(next));
  applyCivilTranslucencyConfigToScene();
}

function safeLsGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeLsSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore
  }
}

function isDtxLodDebugEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  const q = new URLSearchParams(window.location.search);
  const raw = q.get('dtx_lod_debug') ?? safeLsGet('dtx_lod_debug') ?? '0';
  return String(raw).trim() === '1';
}

function setDtxLodDebugEnabled(enabled: boolean): void {
  safeLsSet('dtx_lod_debug', enabled ? '1' : '0');
}

const lodDebugVisible = ref(isDev && isDtxLodDebugEnabled());
function closeLodDebugPanel(): void {
  lodDebugVisible.value = false;
  setDtxLodDebugEnabled(false);
}

const lodSettings = ref(readViewCullOptions(new URLSearchParams(window.location.search), { getItem: safeLsGet }));
const multiDrawSupported = ref(false);
function applyLodSettings(reschedule = false) {
  const options = lodSettings.value;
  viewCullControllerRef.value?.setOptions({ ...options, lod: options.lod && multiDrawSupported.value });
  const enabled = options.enabled && options.lod && options.lodPx > 0;
  configureDtxLod1Backfill({
    enabled,
    supported: multiDrawSupported.value,
    project: getOutputProjectFromUrl() || new URLSearchParams(window.location.search).get('project_id') || undefined,
    onApplied: () => requestRender(),
  });
  if (reschedule && enabled && multiDrawSupported.value && dtxLayerRef.value) {
    for (const layer of [dtxLayerRef.value, ...showDbnumExtraDtxLayers]) scheduleLod1Backfill(layer);
  }
}

function changeLodSettings() {
  const options = lodSettings.value;
  if (!Number.isFinite(options.lodPx)) options.lodPx = 48;
  if (!Number.isFinite(options.dragMinPx)) options.dragMinPx = 8;
  options.lodPx = Math.max(0, options.lodPx);
  options.dragMinPx = Math.max(0, options.dragMinPx);
  safeLsSet('dtx_lod', options.lod ? '1' : '0');
  safeLsSet('dtx_lod_px', String(options.lodPx));
  safeLsSet('dtx_cull_drag_px', String(options.dragMinPx));
  applyLodSettings(true);
  requestRender();
}

const toolbarRef = ref<HTMLDivElement | null>(null);
const measureTrigger = ref<HTMLButtonElement | null>(null);
const measureMenuLeft = ref(0);
const measureMenuOpen = ref(false);
const hasSelectedRefno = computed(() => !!selectionStore.selectedRefno.value);
const isMeasureModeActive = computed(() => {
  const mode = store.toolMode.value;
  return (
    mode === 'measure_distance' ||
    mode === 'measure_angle' ||
    mode === 'xeokit_measure_distance' ||
    mode === 'xeokit_measure_angle' ||
    mode === 'xeokit_measure_elevation_point' ||
    mode === 'xeokit_measure_elevation_delta' ||
    mode === 'measure_object_to_object' ||
    mode === 'measure_point_to_object' ||
    mode === 'measure_pipe_to_structure' ||
    mode === 'measure_pipe_to_pipe'
  );
});
const isNearestMeasurementWizardMode = computed(() => {
  const mode = store.toolMode.value;
  return (
    mode === 'measure_point_to_object' ||
    mode === 'measure_pipe_to_structure' ||
    mode === 'measure_pipe_to_pipe'
  );
});
const isXeokitMeasureMode = computed(() => {
  return (
    store.toolMode.value === 'xeokit_measure_distance' ||
    store.toolMode.value === 'xeokit_measure_angle' ||
    store.toolMode.value === 'xeokit_measure_elevation_point' ||
    store.toolMode.value === 'xeokit_measure_elevation_delta'
  );
});
const activeMeasureStatusText = computed(() => {
  if (isXeokitMeasureMode.value) return xeokitMeasurementToolsRef.value?.canvasHint.value ?? '';
  const mode = store.toolMode.value;
  if (isNearestMeasurementWizardMode.value || mode === 'measure_object_to_object') return '';
  if (spatialQueryOpen.value && mode === 'pick_query_center') return '';
  const text = toolsRef.value?.statusText.value ?? '';
  if (componentToWallClearance.picking.value
    || (pipeDistDrawerOpen.value && (mode === 'pick_refno' || mode === 'pick_refno_box'))) {
    return text.match(/光标处[^—]+/)?.[0] ?? '';
  }
  return text;
});
const activeMeasureHoverText = computed(() => {
  // 提示条第二行放拾取消息（E3D `!!alert.*` 对应的告警、求交已选、连接点加载中、
  // 未命中原因……）。它此前只喂给指针透镜的 subtitle，而透镜未吸附时不画——这些话一直没有可见出口（golden MD §36）。
  // 非 xeokit 测量模式没有等价来源：旧代码读 `toolsRef.value?.hoverText`，而 useDtxTools 从未提供该字段，
  // 可选链让它一直静默返回空串。这里直接返回空串，不再留一条永不生效的分支。
  if (!isXeokitMeasureMode.value) return '';
  return xeokitMeasurementToolsRef.value?.pickPointMessage.value ?? '';
});

// 工具栏“设置”弹层
const toolbarSettingsOpen = ref(false);
const spatialQueryOpen = ref(false);
const pipeDistDrawerOpen = ref(false);
const rowPanelOpen = ref(false);
const rowPreview = shallowRef<RowPreview | null>(null);
watch(rowPanelOpen, open => {
  if (!open) { rowPreview.value = null; return; }
  prepareMeasurementDrawer();
  pipeDistDrawerOpen.value = false;
  spatialQueryOpen.value = false;
});
const modelGenerationOpen = ref(false);
// 共用画布左上角。收起前一个窗口只释放它自己的拾取和隔离，保留输入与结果。
function prepareMeasurementDrawer() {
  closeToolbarMenus();
  componentToWallClearance.cancel();
  exitXeokitMeasureMode();
  if (isMeasureModeActive.value) store.setToolMode('none');
}
watch(spatialQueryOpen, (open) => {
  if (!open) return;
  rowPanelOpen.value = false;
  prepareMeasurementDrawer();
  pipeDistDrawerOpen.value = false;
});
watch(pipeDistDrawerOpen, (open) => {
  if (!open) return;
  rowPanelOpen.value = false;
  prepareMeasurementDrawer();
  spatialQueryOpen.value = false;
});
watch(() => store.toolMode.value, mode => {
  if (mode.startsWith('measure_') || mode.startsWith('xeokit_measure_')) {
    spatialQueryOpen.value = false;
    pipeDistDrawerOpen.value = false;
    rowPanelOpen.value = false;
  }
});
const projectRedeployOpen = ref(false);
const projectSettingsOpen = ref(false);

const dtxViewerRef = shallowRef<DtxViewer | null>(null);
const dtxLayerRef = shallowRef<DTXLayer | null>(null);
const lineOverlayLayerRef = shallowRef<LineOverlayLayer | null>(null);
const lineKindVisibility = ref<LineKindVisibility>(createDefaultLineKindVisibility());
const showDbnumExtraDtxLayers: DTXLayer[] = [];
const attachedShowDbnumExtraDtxLayers = new WeakSet<DTXLayer>();
/**
 * 三维版本对比的视口侧（ADR 0065 / 0066；审核计划 P2-2 抽成 `viewer/modelUnitCompareController`）：open / clear / 切 A-B /
 * 只看差异 / 分屏 pass / 隔离图层拾取 / 定位 / 运行态发布都在控制器里，这里只把视口自己的东西（图层怎么建、工具怎么收、相机、
 * 选中 store、校审持有的那份对比）按名字接给它。下面引用的 ref / 函数都在调用时才取值，声明在后面也无妨。
 */
const modelUnitCompare = createModelUnitCompareController({
  viewer: () => dtxViewerRef.value,
  primaryLayer: () => dtxLayerRef.value,
  createLayer: (viewer, primary, detached) => createShowDbnumDtxLayer(viewer, primary, detached),
  isolateEnvironment: () => {
    const primary = dtxLayerRef.value;
    if (!primary) return () => {};
    const active = selectionStore.selectedRefno.value;
    const selection = [...selectionStore.selectedRefnos.value];
    const deleted = selectionStore.selectedIsDeleted.value;
    const visible = getShowDbnumAllLayers(primary).map(layer => ({ layer, ids: layer.getVisibleObjectIds() }));
    for (const { layer } of visible) layer.setAllVisible(false);
    selectionStore.clearSelection();
    return () => {
      for (const { layer, ids } of visible) layer.setObjectsVisible(ids, true);
      if (deleted && active) selectionStore.setSelectedDeletedRefno(active);
      else selectionStore.setSelectedRefnos(selection, active);
      requestRender();
    };
  },
  attachLayer: (layer, viewer) => ensureShowDbnumExtraLayerAttached(layer, viewer),
  forgetLayer: (layer) => {
    const index = showDbnumExtraDtxLayers.indexOf(layer);
    if (index >= 0) showDbnumExtraDtxLayers.splice(index, 1);
    attachedShowDbnumExtraDtxLayers.delete(layer);
  },
  loadInstances: loadDbnoInstancesForVisibleRefnosDtx,
  resolve: {
    refnoByObjectId: resolveDtxRefnoByObjectId,
    objectIdsByRefno: resolveDtxObjectIdsByRefno,
    objectIdsByUnitRefno: resolveDtxObjectIdsByUnitRefno,
  },
  normalizeRefno: normalizeCompareRefno,
  requestRender: () => requestRender(),
  toast: (message) => emitToast({ message, level: 'error' }),
  beforeSplit: () => {
    measureMenuOpen.value = false;
    dimensionSystem?.pointer.pointerCancel();
    toolsRef.value?.cancelMeasurementInteraction?.();
    exitXeokitMeasureMode();
    store.setToolMode('none');
    pivotControllerRef.value?.cancelActiveGesture();
    // 拖框工具会临时禁用 OrbitControls；切到分屏时必须把共享相机的控制权归还。
    if (dtxViewerRef.value) dtxViewerRef.value.controls.enabled = true;
  },
  fitToBox: (viewer, box) => {
    fitComparisonOverview(viewer, box);
    try {
      cadGridRef.value?.fitToBoundingBox(box);
    } catch {
      // 网格适配失败不影响两个精确版本的模型加载与对比。
    }
  },
  renderOverlay: (viewer) => renderDimensionOverlay(viewer),
  onClear: () => {
    if (!restoredReviewComparison) return;
    const held = restoredReviewComparison;
    restoredReviewComparison = null;
    dispatchTreeDiffContext(null);
    void held.release();
  },
  selection: {
    clearSelection: () => selectionStore.clearSelection(),
    setSelectedRefno: (refno) => selectionStore.setSelectedRefno(refno),
    setSelectedDeletedRefno: (refno) => selectionStore.setSelectedDeletedRefno(refno),
    setSelectedRefnoAtVersion: (refno, pin) => selectionStore.setSelectedRefnoAtVersion(refno, pin),
    hasVersionPin: () => selectionStore.selectedVersionPin.value !== null,
    versionLabel: () => selectionStore.selectedVersionPin.value?.label,
    selectedIsDeleted: () => selectionStore.selectedIsDeleted.value,
    selectedRefno: () => selectionStore.selectedRefno.value,
  },
  isDev,
});
const modelUnitCompareState = modelUnitCompare.state;
const historyBrowse = modelUnitCompare.browse;
const clearModelUnitVersionCompare = (restoreCamera = true): void => modelUnitCompare.clear(restoreCamera);
const openModelUnitVersionCompare = modelUnitCompare.open;
const setModelUnitCompareSide = modelUnitCompare.setSide;
const setModelUnitCompareDiffOnly = modelUnitCompare.setDiffOnly;
const setModelUnitCompareViewMode = modelUnitCompare.setViewMode;
const isModelUnitSplitCompareReady = modelUnitCompare.isSplitReady;
const renderModelUnitCompareScene = modelUnitCompare.renderSplitScene;
const splitCompareRay = modelUnitCompare.splitRay;
const pickModelUnitCompareObject = modelUnitCompare.pickObject;
const selectModelUnitCompareObject = modelUnitCompare.selectObject;
const handleModelUnitVersionCompare = modelUnitCompare.handleEvent;
// 对比时主图层拾取选不中 A / B 投影，批注等面板按这个标志拦下只认当前模型的拾取。
watch(() => modelUnitCompareState.value !== null, (active) => {
  viewerContext.modelUnitCompareActive.value = active;
}, { immediate: true, flush: 'sync' });
onUnmounted(() => { viewerContext.modelUnitCompareActive.value = false; });

/**
 * 拖动浏览的接口交接（spec `model-version-timeline-scrub`，tasks.md 15.4）：
 * 面板发 `attach` 时把浏览接口交回去；面板比视口先挂载时，视口挂载后主动广播一次
 * `respond`，让那份早已发出、当时没人听的 `attach` 也能拿到接口。
 */
function handleVersionBrowseEvent(event: Event): void {
  const detail = (event as CustomEvent).detail;
  if (isVersionBrowseAttach(detail)) detail.respond(pendingVersionBrowseApi);
}
const clearanceProject = ref(getOutputProjectFromUrl());
const offClearanceProject = onCurrentProjectPathChange((project) => { clearanceProject.value = project; });
const clearanceStorageContext = computed(() => {
  const params = new URLSearchParams(window.location.search);
  const project = clearanceProject.value || params.get('project_id');
  const task = reviewStore.currentTask.value;
  const comparison = modelUnitCompareState.value?.detail;
  const atomic = reviewPersistenceScope.value;
  const identity = atomic ?? {
    project,
    dbnum: params.get('show_dbnum') || '__all__',
    user: userStore.currentUser.value?.id || 'anonymous',
    draft: null as string | null,
    taskId: task?.id || null,
    formId: task?.formId || null,
    node: task?.currentNode || null,
  };
  return {
    project: identity.project,
    key: JSON.stringify({
      ...identity,
      comparison: comparison ? { dbnum: comparison.dbnum, refno: comparison.unitRefno,
        a: comparison.before.sesno, b: comparison.after.sesno,
        units: comparison.units?.map(unit => [unit.unitRefno, unit.before.sesno, unit.after.sesno]).sort() ?? [] } : null,
    }),
    allowCalculations: modelUnitCompareState.value === null,
  };
});
watch(clearanceStorageContext, (context) => {
  let storage: Storage | null = null;
  try { if (context.project) storage = window.localStorage; } catch { /* 本机存储不可用时保留内存记录 */ }
  routeIdentity.value = storageKey(context.project ?? null, userStore.currentUser.value?.id || 'anonymous');
  clearanceStore.bindPersistence(context.key, storage, context.allowCalculations);
  pipeDistanceStore.bindPersistence(context.key, storage, context.allowCalculations);
  pipeInformationStore.bindPersistence(context.key, storage, context.allowCalculations);
  spatialComputeStore.bindPersistence(context.key, storage, context.allowCalculations);
}, { immediate: true, flush: 'sync' });
function captureReviewModelContext(): ReviewModelContext | null {
  const task = reviewStore.currentTask.value;
  const project = clearanceStorageContext.value.project;
  if (!task?.id || !task.formId || !project) return null;
  const runtime = modelUnitCompareState.value;
  if (runtime && runtime.status !== 'ready') throw new Error('版本对比尚未就绪，不能保存校审版本上下文');
  const detail = runtime?.detail;
  const rawDbnum = new URLSearchParams(window.location.search).get('show_dbnum');
  return { schemaVersion: 1, project, dbnum: rawDbnum ? Number(rawDbnum) : null,
    taskId: task.id, formId: task.formId, node: task.currentNode ?? 'sj',
    comparison: detail ? { dbnum: detail.dbnum, refno: detail.unitRefno, a: detail.before.sesno, b: detail.after.sesno,
      units: detail.units?.map(unit => ({ refno: unit.unitRefno, a: unit.before.sesno, b: unit.after.sesno })) ?? [],
      viewMode: runtime.viewMode, activeSide: runtime.activeSide, diffOnly: runtime.diffOnly ?? false } : null };
}
const offReviewModelContext = reviewStore.bindModelContextProvider(captureReviewModelContext);
const reviewClearanceStores = { component: clearanceStore, pipe: pipeDistanceStore, bran: spatialComputeStore };
const offReviewClearance = reviewStore.bindClearanceSnapshotProvider({
  capture: context => captureReviewClearanceSnapshot(context, reviewClearanceStores),
  prepare: (snapshot, context, resolution) => {
    const current = captureReviewModelContext();
    if (!current || reviewModelVersionKey(current) !== reviewModelVersionKey(context))
      throw new Error('净距恢复期间模型或任务已切换，请重试');
    const applyCloud = prepareReviewClearanceRestore(snapshot, context, reviewClearanceStores);
    const local = captureReviewClearanceSnapshot(snapshot.modelContext, reviewClearanceStores);
    if ((hasReviewClearanceResults(local) || resolution) && reviewClearanceSnapshotKey(local) !== reviewClearanceSnapshotKey(snapshot)) {
      if (!resolution || resolution.localKey !== reviewClearanceSnapshotKey(local) || resolution.cloudKey !== reviewClearanceSnapshotKey(snapshot))
        throw new ReviewClearanceConflictError(local, snapshot, context);
      if (resolution.action === 'keep-local') return () => {};
      if (resolution.backup !== false) {
        // 回放开始前保存整份本机快照；备份失败则不改变场景或结果。
        const storage = window.localStorage;
        storage.setItem(`plant3d-review-clearance-conflict-backup-v1:${clearanceStorageContext.value.key}`,
          JSON.stringify({ schemaVersion: 1, snapshot: local, savedAt: new Date().toISOString() }));
      }
      return applyCloud;
    }
    return applyCloud;
  },
});
let restoredReviewComparison: LoadedReviewModelComparison | null = null;
let openingReviewComparison: ModelUnitVersionCompareOpenDetail | null = null;
let reviewModelRestoreSequence = 0;
let activeReviewModelRestore: { key: string; waiters: (() => boolean)[]; promise: Promise<void> } | null = null;
async function ensureReviewModelContext(context: ReviewModelContext, shouldApply: () => boolean): Promise<void> {
  if (!shouldApply()) return;
  const matchesScope = () => reviewStore.currentTask.value?.id === context.taskId
    && reviewStore.currentTask.value?.formId === context.formId
    && clearanceStorageContext.value.project === context.project
    && (new URLSearchParams(window.location.search).get('show_dbnum') ? Number(new URLSearchParams(window.location.search).get('show_dbnum')) : null) === context.dbnum;
  if (!matchesScope())
    throw new Error('确认记录属于其他项目或模型库，请打开对应项目后重试');
  const key = reviewModelContextKey({ ...context, node: 'sj' });
  // 两个校审面板共用一份查看器；同上下文同时恢复只生成一组历史投影。
  if (activeReviewModelRestore?.key === key) {
    activeReviewModelRestore.waiters.push(shouldApply);
    return activeReviewModelRestore.promise;
  }
  if (!modelUnitCompareState.value || modelUnitCompareState.value.status === 'ready') {
    const current = captureReviewModelContext();
    if (current && reviewModelContextKey({ ...current, node: 'sj' }) === key) return;
  }
  const sequence = ++reviewModelRestoreSequence;
  const attempt = { key, waiters: [shouldApply], promise: Promise.resolve() };
  const live = () => sequence === reviewModelRestoreSequence && matchesScope() && attempt.waiters.some(waiter => waiter());
  const previousRun = modelUnitCompare.runId;
  attempt.promise = (async () => {
    if (!context.comparison) {
      if (live()) clearModelUnitVersionCompare();
      return;
    }
    const loaded = await loadReviewModelComparison(context, getModelSource().versions, () => live() && modelUnitCompare.runId === previousRun);
    let adopted = false;
    try {
      if (!live() || modelUnitCompare.runId !== previousRun) throw new Error('历史模型恢复已取消');
      markRaw(loaded.detail);
      openingReviewComparison = loaded.detail;
      await openModelUnitVersionCompare(loaded.detail, { shouldApply: live, refreshEnvironment: false });
      const state = modelUnitCompareState.value;
      if (!live() || !state || state.detail !== loaded.detail || state.status !== 'ready')
        throw new Error(state?.detail === loaded.detail && state.error ? state.error : '历史模型恢复未完成或已取消');
      setModelUnitCompareSide(context.comparison.activeSide);
      setModelUnitCompareDiffOnly(context.comparison.diffOnly);
      setModelUnitCompareViewMode(context.comparison.viewMode);
      const restored = captureReviewModelContext();
      if (!restored || reviewModelContextKey({ ...restored, node: 'sj' }) !== key)
        throw new Error('历史模型恢复结果与保存版本不一致');
      restoredReviewComparison = loaded;
      adopted = true;
      dispatchTreeDiffContext(loaded.treeContext);
    } finally {
      if (openingReviewComparison === loaded.detail) openingReviewComparison = null;
      if (!adopted) {
        if (modelUnitCompareState.value?.detail === loaded.detail) clearModelUnitVersionCompare(false);
        await loaded.release();
      }
    }
  })().finally(() => { if (activeReviewModelRestore === attempt) activeReviewModelRestore = null; });
  activeReviewModelRestore = attempt;
  return attempt.promise;
}
if (viewerContext.ensureReviewModelContext) viewerContext.ensureReviewModelContext.value = ensureReviewModelContext;
onUnmounted(() => {
  reviewModelRestoreSequence += 1;
  if (viewerContext.ensureReviewModelContext?.value === ensureReviewModelContext) viewerContext.ensureReviewModelContext.value = null;
});
onUnmounted(offReviewModelContext);
onUnmounted(offReviewClearance);
onUnmounted(() => { offClearanceProject(); clearanceStore.detachPersistence(); pipeDistanceStore.detachPersistence(); spatialComputeStore.detachPersistence(); pipeInformationStore.detachPersistence(); });
/** 视口角标 / 图例用：本次对比按「模型几何差异」四态的构件数（与面板徽章同一份 `rows`） */
const modelUnitCompareStatusCounts = modelUnitCompare.statusCounts;
const MODEL_UNIT_COMPARE_LEGEND_ORDER: ModelUnitGeometryStatus[] = ['modified', 'added', 'deleted', 'unchanged'];
function modelUnitCompareStatusCss(status: ModelUnitGeometryStatus): string {
  return `#${MODEL_UNIT_GEOMETRY_STATUS_COLORS[status].toString(16).padStart(6, '0')}`;
}
watch(() => JSON.stringify([reviewStore.currentTask.value?.id ?? null, reviewStore.currentTask.value?.formId ?? null,
  clearanceStorageContext.value.project, new URLSearchParams(window.location.search).get('show_dbnum')]), () => {
  reviewModelRestoreSequence += 1;
  if (restoredReviewComparison || (openingReviewComparison && modelUnitCompareState.value?.detail === openingReviewComparison))
    clearModelUnitVersionCompare(false);
}, { flush: 'sync' });
const selectionControllerRef = shallowRef<DTXSelectionController | null>(null);
const globalEdgeOverlayRef = shallowRef<DTXOverlayHighlighter | null>(null);
const viewCullControllerRef = shallowRef<DTXViewCullController | null>(null);
const pivotControllerRef = shallowRef<DynamicPivotController | null>(null);
// 进入任何工具模式（测量/标注/拾取）时立刻取消待触发的长按计时器，
// 避免 pointerdown 已登记、随后才切到测量模式时拾取点被设成旋转中心。
watch(
  () => store.toolMode.value,
  (mode) => {
    if (mode && mode !== 'none') pivotControllerRef.value?.handleMouseUp();
  }
);
const cadGridRef = shallowRef<CadGrid | null>(null);
const compatViewerRef = shallowRef<DtxCompatViewer | null>(null);

const toolsRef = shallowRef<ReturnType<typeof useDtxTools> | null>(null);
const xeokitMeasurementToolsRef = shallowRef<ReturnType<typeof useXeokitMeasurementTools> | null>(null);
const ptsetVisRef = shallowRef<ReturnType<
    typeof usePtsetVisualizationThree
> | null>(null);
const annotationSystemRef = shallowRef<ReturnType<
    typeof useAnnotationThree
> | null>(null);
const modelGenerationRef = shallowRef<ReturnType<
    typeof useModelGeneration
> | null>(null);
let dimensionSystem: DimensionSystem | null = null;
let offDimensionReviewBinding: (() => void) | null = null;
let offDimensionSelectionBinding: (() => void) | null = null;
let offPipeFocusBinding: (() => void) | null = null;
const pipeFocusHint = ref('');
let offDimensionHoverBinding: (() => void) | null = null;
let offLocalDimensionAutosave: (() => void) | null = null;
/**
 * W4-1 性能基线：dev 下把尺寸视口逐帧耗时挂到 `window.__dimensionFrameStats`
 * （`summary()` / `samples()` / `reset()`），只读观测、不改渲染；生产构建不挂也不记录。
 */
const dimensionFrameRecorder = isDev ? createDimensionFrameRecorder() : null;
const dimensionHoverTooltip = ref<Readonly<{
  x: number;
  y: number;
  label: string;
  valueText: string;
  followPointer: boolean;
}> | null>(null);
let lastDimensionPointerCss: { x: number; y: number } | null = null;
let pointerInsideDimensionCanvas = false;

function updateDimensionHoverTooltip(dimensionId: string | null): void {
  if (!dimensionId || !dimensionSystem) {
    dimensionHoverTooltip.value = null;
    return;
  }
  const external = dimensionSystem.externalRegistry.visibleRecord(dimensionId);
  const layout = dimensionSystem.viewport.getLayouts().find(
    item => item.dimensionId === dimensionId,
  );
  if (!layout) {
    dimensionHoverTooltip.value = null;
    return;
  }
  const valueText = layout.derived.formattedLabel;
  const container = containerRef.value;
  const rect = container?.getBoundingClientRect();
  const labelBounds = layout.labelBounds;
  const hasVisibleBounds = !!labelBounds && labelBounds.width > 0 && labelBounds.height > 0 && !!rect;
  const followPointer = pointerInsideDimensionCanvas && lastDimensionPointerCss !== null;
  if (!hasVisibleBounds && !followPointer) {
    dimensionHoverTooltip.value = null;
    return;
  }
  const anchorX = followPointer
    ? lastDimensionPointerCss!.x
    : Math.min(Math.max(12, labelBounds!.x + labelBounds!.width + 10), Math.max(12, rect!.width - 280));
  const anchorY = followPointer
    ? lastDimensionPointerCss!.y
    : Math.min(Math.max(12, labelBounds!.y - 6), Math.max(12, rect!.height - 64));
  if (external) {
    if (layout.derived.tag && rect && hasVisibleBounds) {
      // A reference card already contains the full value. Keep the inspector
      // out of its body, or omit it when neither side has room.
      const { x, y, width, height } = labelBounds;
      const right = x + width + 12;
      const left = x - 292;
      const beside = right + 280 <= rect.width ? right : left >= 0 ? left : null;
      const below = y + height + 12;
      const above = y - 86;
      const other = below + 74 <= rect.height ? below : above >= 0 ? above : null;
      if (beside === null && other === null) {
        dimensionHoverTooltip.value = null;
        return;
      }
      dimensionHoverTooltip.value = {
        x: beside ?? anchorX, y: beside === null ? other! : Math.min(y, Math.max(0, rect.height - 74)),
        label: external.sourceLabel, valueText, followPointer: false,
      };
      return;
    }
    dimensionHoverTooltip.value = {
      x: anchorX,
      y: anchorY,
      label: external.sourceLabel,
      valueText,
      followPointer,
    };
    return;
  }
  if (valueText) {
    dimensionHoverTooltip.value = {
      x: anchorX,
      y: anchorY,
      label: '用户尺寸',
      valueText,
      followPointer,
    };
    return;
  }
  dimensionHoverTooltip.value = null;
}

function onDimensionHoverPointerMove(ev: PointerEvent): void {
  const container = containerRef.value;
  if (!container) return;
  pointerInsideDimensionCanvas = true;
  const rect = container.getBoundingClientRect();
  lastDimensionPointerCss = {
    x: Math.min(Math.max(12, ev.clientX - rect.left + 14), Math.max(12, rect.width - 280)),
    y: Math.min(Math.max(12, ev.clientY - rect.top + 16), Math.max(12, rect.height - 64)),
  };
  if (dimensionHoverTooltip.value?.followPointer) {
    dimensionHoverTooltip.value = {
      ...dimensionHoverTooltip.value,
      x: lastDimensionPointerCss.x,
      y: lastDimensionPointerCss.y,
    };
  }
}

function onDimensionHoverPointerLeave(): void {
  pointerInsideDimensionCanvas = false;
  lastDimensionPointerCss = null;
  dimensionSystem?.pointer.clearHover();
  dimensionHoverTooltip.value = null;
}
let localDimensionAutosaveTimer: ReturnType<typeof setTimeout> | null = null;
let localDimensionAutosaveRunning = false;
let dimensionMountDisposed = false;
let dimensionInitializationVersion = 0;
const dimensionViewerAdapter = createDtxDimensionViewerAdapter({
  getCamera: () => dtxViewerRef.value?.camera,
  focusWorldAnglePlane: (center, eyeDirection, radius, unitsPerMetre) => {
    const viewer = dtxViewerRef.value;
    const canvas = mainCanvas.value;
    if (!viewer || !canvas || isModelUnitSplitCompareReady()) return null;
    const { camera, controls } = viewer;
    const height = canvas.clientHeight;
    const shortestSide = Math.min(canvas.clientWidth, height);
    if (!shortestSide) return null;
    const focal = height / (2 * Math.tan(camera.getEffectiveFOV() * Math.PI / 360));
    // Keep the arc centred, with space for the legs and both direction notes.
    const distance = Math.min(
      focal * unitsPerMetre / (PIPE_DISPLAY_POLICY.enter * 1.12),
      Math.max(0.1 * unitsPerMetre, radius * focal / (0.24 * shortestSide)),
    );
    if (!Number.isFinite(distance) || distance <= 0) return null;
    const previousEye = camera.position.clone();
    const previousTarget = controls.target.clone();
    const aim = (position: Vector3, target: Vector3) => {
      supersedeCameraIntents();
      const damping = controls.enableDamping;
      controls.enableDamping = false;
      try {
        controls.update();
        viewer.flyTo(position, target, { duration: 0 });
      } finally {
        controls.enableDamping = damping;
      }
      viewer.syncDynamicNearPlane(sceneBaseNearM);
      camera.far = Math.max(camera.far, position.distanceTo(target) + radius);
      camera.updateProjectionMatrix();
    };
    aim(center.clone().addScaledVector(eyeDirection, distance), center);
    return () => {
      if (dtxViewerRef.value !== viewer || isModelUnitSplitCompareReady()) return false;
      aim(previousEye, previousTarget);
      return true;
    };
  },
  focusPipeWorldBounds: (box, unitsPerMetre) => {
    const viewer = dtxViewerRef.value;
    if (!viewer) return;
    supersedeCameraIntents();
    const height = mainCanvas.value?.clientHeight ?? 0;
    const focalLength = height / (2 * Math.tan(viewer.camera.getEffectiveFOV() * Math.PI / 360));
    const maxDistance = focalLength * unitsPerMetre / (PIPE_DISPLAY_POLICY.enter * 1.12);
    const distance = Math.min(maxDistance, Math.max(getBoxDiag(box) * 2.2, unitsPerMetre * 1.6));
    if (!(distance > 0) || !Number.isFinite(distance)) return fitDimensionBox(viewer, box);
    const center = box.getCenter(new Vector3());
    const position = new Vector3(0.7, -1, 0.75).setLength(distance).add(center);
    viewer.flyTo(position, center, { duration: 0 });
    viewer.syncDynamicNearPlane(sceneBaseNearM);
    viewer.camera.far = Math.max(viewer.camera.far, distance + getBoxDiag(box));
    viewer.camera.updateProjectionMatrix();
  },
  focusWorldBounds: box => {
    const viewer = dtxViewerRef.value;
    if (!viewer) return;
    supersedeCameraIntents();
    fitDimensionBox(viewer, box);
  },
  getMillimetresToScene: () => dtxLayerRef.value?.getGlobalModelMatrix(),
  getContainer: () => containerRef.value,
  // 描边羽化按画布的实际像素比算；画布像素比有上限（clampViewerPixelRatio），不能直接读 window.devicePixelRatio
  getDpr: () => dtxViewerRef.value?.renderer.getPixelRatio() ?? clampViewerPixelRatio(window.devicePixelRatio),
  requestRender,
  // 标签 billboard 避让管件包围盒：把标签周围的已加载构件交给尺寸内核。
  getDtxLayer: () => dtxLayerRef.value,
  // 标签也让开视口右上角的坐标 gizmo 覆盖层（屏幕矩形）。
  getOverlayElements: () => [dtxViewerRef.value?.getGizmoElement()],
});

/**
 * 尺寸叠层（标注、标签、文字）在整帧——含 OutlinePass / FXAA / 色调映射与
 * sRGB 输出——之后单独画一遍，直接进 sRGB 画布（ADR 0064）：文字不再被
 * FXAA 抹糊、平色不过 ACES、羽化边按 sRGB 混合。每处画完主场景都要调它。
 */
function renderDimensionOverlay(viewer: DtxViewer): void {
  dimensionSystem?.viewport.renderOverlay(viewer.renderer, viewer.camera);
}

function sceneWorldToDesignMetres(
  point: readonly [number, number, number],
): readonly [number, number, number] {
  const design = new Vector3(...point).applyMatrix4(
    dimensionViewerAdapter.getDesignToWorld().clone().invert(),
  );
  return [design.x, design.y, design.z];
}

function sceneDirectionToDesign(
  direction: readonly [number, number, number],
): readonly [number, number, number] {
  const origin = sceneWorldToDesignMetres([0, 0, 0]);
  const endpoint = sceneWorldToDesignMetres(direction);
  return [
    endpoint[0] - origin[0],
    endpoint[1] - origin[1],
    endpoint[2] - origin[2],
  ];
}

const cameraViewMode = ref<CameraViewMode>('cad_weak');
const globalEdgeEnabled = ref(false);
// E3D 外观（SGL 复刻，docs/rendering/e3d-sgl-look-prototype.md）：光照公式 + 环境立方体贴图 + HLR 边线 + HBAO + 背景渐变
// 预设默认「出厂 E3D 3.1」（边线 / 伪阴影 / 渐变全开，0.7·c + 0.8·env）；「本机真机」对应 2026-09-20 对参的那台（全关、0.5/0.8 Blinn-Phong）
// 状态放在 useRenderLookStore（含 localStorage 落盘），「设置 → 渲染模式」面板与这里的齿轮弹层改的是同一份；
// 改动经下面的 watch 套到 DTX 材质 / 后处理管线 / 选中样式 / 显示主题上。
const renderLookStore = useRenderLookStore();
const sglLookEnabled = renderLookStore.enabled;
const sglLookPreset = renderLookStore.preset;
const sglLookHlrEnabled = renderLookStore.hlr;
const sglLookAoEnabled = renderLookStore.ao;
const sglLookGradientEnabled = renderLookStore.gradient;
const sglLookAaEnabled = renderLookStore.aa;
/** onMounted 里 URL 覆盖 / 首次主题联动跑完之前，watch 不做显示主题联动（那段有自己的「用户没选过主题才联动」规则） */
let sglLookInitDone = false;

// 开关 / 预设变了（无论来自这里的齿轮弹层、「设置 → 渲染模式」面板还是 URL）：元素颜色跟着切显示主题。
// flush: 'sync' 是为了让 onMounted 里 URL 覆盖那一段写 store 时能被 sglLookInitDone 挡住（那段自己决定要不要联动）。
watch(
  [sglLookEnabled, sglLookPreset],
  ([enabled, preset], [prevEnabled, prevPreset]) => {
    if (!sglLookInitDone) return;
    if (enabled !== prevEnabled) {
      syncSglLookDisplayTheme(enabled);
    } else if (enabled && preset !== prevPreset) {
      syncSglLookDisplayTheme(true);
    }
  },
  { flush: 'sync' },
);

// 六个量任一变了就把整套外观重新套到 DTX 层 / 管线 / 选中样式上（切预设一次改五个量，这里合成一次）
watch(
  [sglLookEnabled, sglLookPreset, sglLookHlrEnabled, sglLookAoEnabled, sglLookGradientEnabled, sglLookAaEnabled],
  () => {
    applySglLook();
  },
);

const sglPipelineRef = shallowRef<SglLookPipeline | null>(null);
const sglEnvCubeRef = shallowRef<CubeTexture | null>(null);
let sglEnvCubeLoading = false;
let sglLookDisposed = false;
const globalEdgeThresholdAngle = ref(20);
const globalEdgeColor = ref(0x4b5563);
const focusTransparencyEnabled = ref(false);
const focusDimOpacityPercent = ref(20);
const civilGlobalTranslucentEnabled = ref(DEFAULT_CIVIL_TRANSLUCENCY_CONFIG.globalEnabled);
const civilSelectedTranslucentEnabled = ref(DEFAULT_CIVIL_TRANSLUCENCY_CONFIG.selectedEnabled);
const civilTranslucentOpacityPercent = ref(Math.round(DEFAULT_CIVIL_TRANSLUCENCY_CONFIG.opacity * 100));

let attachedToScene = false;
let shaderPrecompiled = false;
let lastGlobalEdgeRevision = -1;
let lastGlobalEdgeCivilRevision = -1;
let continuousRender = false;
// 交互降画质（E3D 外观管线按实测帧耗时逐级关效果 + 拖动中裁小构件）：
// ?dtx_drag_downgrade=0 或同名 localStorage 项整体关闭；预算 / 倍数 / 起步档 / 样本口径见
// dtx_frame_budget_ms / dtx_downgrade_ratio / dtx_downgrade_warm_ms / dtx_frame_metric
let dragDowngradeEnabled = true;
let dragDowngradeOptions: DragDowngradeOptions = { ...DEFAULT_DRAG_DOWNGRADE_OPTIONS };
let dragDowngradeState = createDragDowngradeState();
/** 当前生效的档位（0 全画质 / 1 关 HLR 与去杂 / 2 只画颜色） */
let dragDowngradeLevel: SglDowngradeLevel = 0;
let frameMetric: FrameMetric = 'interval';
/** 上一帧的出帧记录（见 `frameSampleMs`）；早退、resize 同步出帧、场景重置时清掉，链条断开 */
let lastFrameTiming: FrameTiming | null = null;
/** 已画完的帧数：刷新周期探测期间变了说明出了帧，结果作废 */
let renderedFrameCount = 0;
/** 显示器刷新周期（ms，见 `probeRefreshMs`）；没量到为 null，预算按 dtx_frame_budget_ms 算 */
let displayRefreshMs: number | null = null;
let lastRefreshProbeAt = -Infinity;
let refreshProbeTimer: ReturnType<typeof setTimeout> | null = null;
const REFRESH_PROBE_INTERVAL_MS = 30000;
/** 小构件裁剪当前是否已下发（用于判断恢复的那一帧要不要补画） */
let cullDragApplied = false;
let orbitControlsHeld = false;
let gizmoHeld = false;
let dragDowngradeTimer: ReturnType<typeof setTimeout> | null = null;
let demoMode: 'none' | 'primitives' = 'none';
let demoPrimitiveCount = 1000;
let cadGridEnabled = true;

const dragPoseTracker = createDragPoseTracker();
const lastCameraPos = new Vector3();
const lastCameraTarget = new Vector3();
const tmpProjMatrix = new Matrix4();
let hasLastProjMatrix = false;
const CAMERA_EPS_SQ = 1e-12;
/** 一帧位移 / 视距低于它就算停稳：FOV 30°、800 px 高时约半个像素 */
const DRAG_MOTION_EPS = 3e-4;
let resizeObserver: ResizeObserver | null = null;
let offRibbonCommand: (() => void) | null = null;
let offToolsInput: (() => void) | null = null;
let offXeokitToolsInput: (() => void) | null = null;
let offPtsetWatch: (() => void) | null = null;
let offBranClearanceWatch: (() => void) | null = null;
let offShowModelByRefnos: (() => void) | null = null;
let offModelUnitVersionCompare: (() => void) | null = null;
let offVersionBrowse: (() => void) | null = null;
/** 已就位的浏览接口：面板可能比视口先挂载，来 attach 时立刻回话 */
let pendingVersionBrowseApi: VersionBrowseApi | null = null;
let offOpenSpatialQuery: (() => void) | null = null;
let offOpenModelGeneration: (() => void) | null = null;
let offOpenProjectDialogs: (() => void) | null = null;
let offControlsChange: (() => void) | null = null;
let offPivotEvents: (() => void) | null = null;
let offGizmoEvents: (() => void) | null = null;
let offDocPointerDown: (() => void) | null = null;
let offKeydown: (() => void) | null = null;
let offAnnotationInteraction: (() => void) | null = null;
let offViewerRightClickMenu: (() => void) | null = null;
let offAnnotationVectorTextRebuilt: (() => void) | null = null;
let annotationVectorTextRebuildCount = 0;

const dtxLoadViewportState = createDtxLoadViewportState();
let activeDbno: number | null = null;

const SHOW_DBNUM_DTX_LAYER_OPTIONS = {
  maxVertices: 2000000,
  maxIndices: 6000000,
  maxObjects: 260000,
};
const SHOW_DBNUM_LOAD_BATCH_SIZE = 100;
const SHOW_DBNUM_LAYER_MAX_OBJECTS = 180000;
const SHOW_DBNUM_LAYER_MAX_TRIANGLES = 32000000;

watch(
  () => [compatViewerRef.value, selectionStore.selectedRefno.value, selectionStore.selectedRefnos.value.join('|')] as const,
  () => {
    const compat = compatViewerRef.value;
    if (!compat || demoMode === 'primitives') return;

    const nextSelectedRefnos = getSelectionStoreRefnos();
    const nextSet = new Set(nextSelectedRefnos);
    const currentSelectedRefnos = compat.scene.selectedObjectIds
      .map((refno) => normalizeRefnoKeyLike(refno))
      .filter((refno): refno is string => !!refno);
    const currentSet = new Set(currentSelectedRefnos);

    const toDeselect = currentSelectedRefnos.filter((refno) => !nextSet.has(refno));
    const toSelect = nextSelectedRefnos.filter((refno) => !currentSet.has(refno));
    if (toDeselect.length === 0 && toSelect.length === 0) return;

    if (toDeselect.length > 0) {
      compat.scene.setObjectsSelected(toDeselect, false);
    }
    if (toSelect.length > 0) {
      compat.scene.ensureRefnos(toSelect, { computeAabb: false });
      compat.scene.setObjectsSelected(toSelect, true);
    }
    requestRender();
  },
  { immediate: true }
);

function readDtxScaleConfigFromUrl(): {
    scale: number;
    recenter: boolean;
    clip: boolean;
    autoFitOnLoad: boolean;
    } {
  const urlParams = new URLSearchParams(window.location.search);
  const units = String(urlParams.get('dtx_units') || '').trim().toLowerCase();
  const scaleStr = String(urlParams.get('dtx_scale') || '').trim();

  // 约定：
  // - dtx_scale=0.001 明确指定缩放
  // - dtx_units=mm => scale=0.001
  // - dtx_units=m/raw => scale=1
  // - 默认：按 mm 处理（scale=0.001），以缓解 z-fighting/大坐标精度问题
  // 一期新增：若 URL 未显式指定，则从设置读取 modelUnit 作为默认来源。
  let scale = unitSettings.modelUnit.value === 'mm' ? 0.001 : 1;
  if (units === 'm' || units === 'raw') scale = 1;
  if (units === 'mm') scale = 0.001;
  if (scaleStr) {
    const v = Number(scaleStr);
    if (Number.isFinite(v) && v > 0) scale = v;
  }

  const recenterParam = urlParams.get('dtx_recenter');
  const recenter =
        recenterParam === null ? unitSettings.recenter.value : recenterParam !== '0';
  const clipParam = urlParams.get('dtx_clip');
  const clip = clipParam === null ? unitSettings.clip.value : clipParam !== '0';

  const autoFitOnLoad = unitSettings.autoFitOnLoad.value;

  return { scale, recenter, clip, autoFitOnLoad };
}

function getDefaultCadGridSizeByUnit(modelUnit: string): number {
  switch (modelUnit) {
    case 'mm':
      return 100;
    case 'm':
      return 100;
    case 'raw':
      return 100000;
    default:
      return 100;
  }
}

type DtxFocusBoxResult = {
  box: Box3;
  source: 'full' | 'robust';
  objectCount: number;
  keptObjectCount: number;
  fullDiag: number;
  focusDiag: number;
}

function getBoxDiag(box: Box3): number {
  if (!box || box.isEmpty()) return 0;
  const size = new Vector3();
  box.getSize(size);
  return size.length();
}

function medianValue(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)] ?? 0;
}

function computeDtxFocusBox(dtxLayer: DTXLayer): DtxFocusBoxResult | null {
  const fullBox = dtxLayer.getBoundingBox();
  if (!fullBox || fullBox.isEmpty()) return null;

  const fullDiag = getBoxDiag(fullBox);
  const objectIds =
    typeof (dtxLayer as any).getVisibleObjectIds === 'function'
      ? (dtxLayer as any).getVisibleObjectIds()
      : (dtxLayer as any).getAllObjectIds?.() ?? [];

  if (!Array.isArray(objectIds) || objectIds.length < 30) {
    return {
      box: fullBox,
      source: 'full',
      objectCount: objectIds?.length ?? 0,
      keptObjectCount: objectIds?.length ?? 0,
      fullDiag,
      focusDiag: fullDiag,
    };
  }

  const items: { id: string; box: Box3; center: Vector3; distance: number }[] = [];
  for (const id of objectIds) {
    const box = dtxLayer.getObjectBoundingBox(String(id));
    if (!box || box.isEmpty()) continue;
    const center = new Vector3();
    box.getCenter(center);
    if (!Number.isFinite(center.x) || !Number.isFinite(center.y) || !Number.isFinite(center.z)) continue;
    items.push({ id: String(id), box, center, distance: 0 });
  }

  if (items.length < 30) {
    return {
      box: fullBox,
      source: 'full',
      objectCount: items.length,
      keptObjectCount: items.length,
      fullDiag,
      focusDiag: fullDiag,
    };
  }

  const medianCenter = new Vector3(
    medianValue(items.map((item) => item.center.x)),
    medianValue(items.map((item) => item.center.y)),
    medianValue(items.map((item) => item.center.z)),
  );
  for (const item of items) {
    item.distance = item.center.distanceTo(medianCenter);
  }

  const keepCount = Math.max(30, Math.ceil(items.length * 0.98));
  const kept = items
    .slice()
    .sort((a, b) => a.distance - b.distance)
    .slice(0, keepCount);

  const robustBox = new Box3();
  for (const item of kept) {
    robustBox.union(item.box);
  }
  if (robustBox.isEmpty()) {
    return {
      box: fullBox,
      source: 'full',
      objectCount: items.length,
      keptObjectCount: items.length,
      fullDiag,
      focusDiag: fullDiag,
    };
  }

  const focusDiag = getBoxDiag(robustBox);
  const shouldUseRobust =
    focusDiag > 0 &&
    fullDiag / focusDiag >= 3 &&
    kept.length < items.length;

  return {
    box: shouldUseRobust ? robustBox : fullBox,
    source: shouldUseRobust ? 'robust' : 'full',
    objectCount: items.length,
    keptObjectCount: shouldUseRobust ? kept.length : items.length,
    fullDiag,
    focusDiag: shouldUseRobust ? focusDiag : fullDiag,
  };
}

/** 标注可能大于已加载的模型，毫米场景下全景观察距离甚至会超过原有远裁剪面。 */
function fitDimensionBox(viewer: DtxViewer, box: Box3): void {
  fitDtxViewerToBox(viewer, box, 0);
  viewer.syncDynamicNearPlane(sceneBaseNearM);
  const distance = viewer.camera.position.distanceTo(viewer.controls.target);
  const far = distance + getBoxDiag(box);
  if (Number.isFinite(far) && far > viewer.camera.far) {
    viewer.camera.far = far;
    viewer.camera.updateProjectionMatrix();
  }
}

function fitDtxViewerToBox(dtxViewer: DtxViewer, box: Box3, duration = 0, minimumDistance = 5): void {
  if (!box || box.isEmpty()) return;
  const center = new Vector3();
  const size = new Vector3();
  box.getCenter(center);
  box.getSize(size);
  const maxDim = Math.max(size.x, size.y, size.z);
  const distance = Math.max(maxDim * 2.5, minimumDistance);
  const position = new Vector3(
    center.x + distance * 0.8,
    center.y + distance * 0.6,
    center.z + distance * 0.8,
  );
  dtxViewer.flyTo(position, center, { duration });
}

function fitDtxViewerToFocusBox(dtxViewer: DtxViewer, dtxLayer: DTXLayer, duration = 0): DtxFocusBoxResult | null {
  const focus = computeDtxFocusBox(dtxLayer);
  if (!focus) return null;
  if (focus.source === 'robust') {
    console.info('[ViewerPanel] DTX auto-fit 使用鲁棒包围盒', {
      objectCount: focus.objectCount,
      keptObjectCount: focus.keptObjectCount,
      fullDiag: focus.fullDiag,
      focusDiag: focus.focusDiag,
    });
  }
  fitDtxViewerToBox(dtxViewer, focus.box, duration);
  return focus;
}

function applyDtxGlobalTransformOnce(_dbno: number, dtxLayer: DTXLayer): void {
  const { scale, recenter } = readDtxScaleConfigFromUrl();
  if (!dtxLoadViewportState.shouldApplyGlobalTransform({ scale, recenter })) return;

  // 注意：DTXLayer.getBoundingBox() 会应用 globalModelMatrix。
  // 因此在首次归一化时，先临时置为 identity 再取“原始（mm）bbox”。
  const prevMatrix = dtxLayer.getGlobalModelMatrix();
  dtxLayer.setGlobalModelMatrix(new Matrix4());
  let rawBox = dtxLayer.getBoundingBox();
  if (rawBox.isEmpty()) {
    const lineRaw = lineOverlayLayerRef.value?.getRawBoundingBox();
    if (lineRaw && !lineRaw.isEmpty()) {
      rawBox = lineRaw;
    } else {
      // 兜底：避免因 bbox 不可用导致把矩阵永久置为 identity
      dtxLayer.setGlobalModelMatrix(prevMatrix);
      return;
    }
  }

  const centerMm = new Vector3();
  rawBox.getCenter(centerMm);

  const m = new Matrix4();
  if (scale !== 1) {
    m.makeScale(scale, scale, scale);
  }
  if (recenter) {
    m.setPosition(
      -centerMm.x * scale,
      -centerMm.y * scale,
      -centerMm.z * scale,
    );
  }
  dtxLayer.setGlobalModelMatrix(m);
  lineOverlayLayerRef.value?.setGlobalModelMatrix(m);
  dimensionSystem?.notifyViewerChanged();

  dtxLoadViewportState.markGlobalTransformApplied({ scale, recenter });
}

function fitToDtxLayerBBoxOnce(
  dbno: number,
  dtxViewer: DtxViewer,
  dtxLayer: DTXLayer,
  options?: { autoFit?: boolean; loadedCount?: number },
): void {
  const config = readDtxScaleConfigFromUrl();
  if (!dtxLoadViewportState.shouldAutoFit(dbno, config, options)) return;

  const box = dtxLayer.getBoundingBox();
  if (!box || box.isEmpty()) return;

  fitDtxViewerToFocusBox(dtxViewer, dtxLayer, 0);
  dtxLoadViewportState.markAutoFitApplied(dbno, config);
}

function computeMbdWorldBoundsBox(system: DimensionSystem | null, id?: string): Box3 | null {
  if (!system) return null;
  const records = system.externalRegistry.snapshot.records.filter(record => record.source === 'mbd' && (!id || record.id === id));
  if (records.length === 0) return null;
  const bounds = externalDimensionBounds(records);
  if (!bounds) return null;
  const box = new Box3(new Vector3(...bounds.min), new Vector3(...bounds.max))
    .applyMatrix4(dimensionViewerAdapter.getDesignToWorld());
  return box.isEmpty() ? null : box;
}

let sceneBaseNearM = 0.5;

function applyDtxCameraClipByLayerBBox(dtxViewer: DtxViewer, dtxLayer: DTXLayer): boolean {
  const { clip } = readDtxScaleConfigFromUrl();
  if (!clip) return false;

  const modelBox = dtxLayer.getBoundingBox();
  const mbdBox = computeMbdWorldBoundsBox(dimensionSystem);
  if (modelBox.isEmpty() && !mbdBox) return false;

  const modelDiagM = modelBox.isEmpty() ? 0 : getBoxDiag(modelBox);
  let combinedDiagM: number | null = null;
  if (mbdBox) {
    const combinedBox = modelBox.isEmpty() ? mbdBox.clone() : modelBox.clone().union(mbdBox);
    combinedDiagM = getBoxDiag(combinedBox);
  }

  const basePlanes = computeSceneClipPlanes({
    modelDiagM,
    combinedDiagM,
  });
  sceneBaseNearM = basePlanes.near;
  dtxViewer.setBaseNearPlane(sceneBaseNearM);
  const cameraDistanceM = dtxViewer.camera.position.distanceTo(dtxViewer.controls.target);
  const nextNear = resolveDynamicCameraNear(sceneBaseNearM, cameraDistanceM);
  // 保持已经对准的外部标注在裁剪面内，包括仅切换显示选项时。
  const nextFar = mbdBox
    ? Math.max(basePlanes.far, dtxViewer.camera.position.distanceTo(mbdBox.getCenter(new Vector3())) + getBoxDiag(mbdBox))
    : basePlanes.far;
  const changed = dtxViewer.camera.near !== nextNear || dtxViewer.camera.far !== nextFar;
  if (changed) {
    dtxViewer.camera.near = nextNear;
    dtxViewer.camera.far = nextFar;
    dtxViewer.camera.updateProjectionMatrix();
    syncDragProjectionBaseline(dtxViewer);
  }
  return changed;
}

// 设置变更时，按需重算：全局矩阵、裁剪、网格与拾取索引（避免单位切换后不一致）。
watch(
  () => [
    unitSettings.modelUnit.value,
    unitSettings.recenter.value,
    unitSettings.clip.value,
  ],
  () => {
    const dtxViewer = dtxViewerRef.value;
    const dtxLayer = dtxLayerRef.value;
    if (!dtxViewer || !dtxLayer || activeDbno === null) return;

    try {
      applyDtxGlobalTransformOnce(activeDbno, dtxLayer);
    } catch (e) {
      console.warn('[ViewerPanel] DTX 全局变换应用失败', e);
    }

    try {
      selectionControllerRef.value?.refreshSpatialIndex();
    } catch {
      // ignore
    }

    try {
      viewCullControllerRef.value?.refreshSpatialIndex();
    } catch {
      // ignore
    }

    try {
      // 单位 / 重定位 / 裁剪变了只是全局矩阵变了，没有新实例：不带 refno 列表，只让房间视图同步矩阵、重隐面板。
      notifyRoomClipInstancesLoaded();
    } catch {
      // ignore
    }

    try {
      cadGridRef.value?.fitToBoundingBox(dtxLayer.getBoundingBox());
    } catch {
      // ignore
    }

    try {
      applyDtxCameraClipByLayerBBox(dtxViewer, dtxLayer);
    } catch (e) {
      console.warn('[ViewerPanel] 相机裁剪面自适应失败', e);
    }

    requestRender();
  },
  { immediate: true },
);

// 模型单位/重心变更会改变全局矩阵（scale/translation），为避免既有标注错位，一期采取安全策略：有数据时自动清空。
watch(
  () => [unitSettings.modelUnit.value, unitSettings.recenter.value],
  ([nextUnit, nextRecenter], [prevUnit, prevRecenter]) => {
    if (prevUnit === undefined) return;
    if (nextUnit === prevUnit && nextRecenter === prevRecenter) return;
    if (activeDbno === null) return;

    const hasMarks =
            (store.measurements.value?.length ?? 0) > 0 ||
            (store.annotations.value?.length ?? 0) > 0 ||
            (store.cloudAnnotations.value?.length ?? 0) > 0 ||
            (store.rectAnnotations.value?.length ?? 0) > 0 ||
            (store.obbAnnotations.value?.length ?? 0) > 0;

    const hasPtset = (ptsetVisRef.value?.visualObjects.value?.size ?? 0) > 0;
    const hasBranClearance =
      (spatialComputeStore.scenarios.branNearestClearance.annotationCandidates.length ?? 0) > 0;

    if (!hasMarks && !hasPtset && !hasBranClearance) return;

    try {
      store.clearAll();
      ptsetVisRef.value?.clearAll();
      clearBranClearanceAnnotations();
      emitToast({
        message: '单位或重心已变更。为避免错位，已清空测量、批注、点集和管道净距标注。',
      });
    } catch {
      // ignore
    }
    requestRender();
  },
);

function applyBackground(mode: BackgroundMode): void {
  const viewer = dtxViewerRef.value;
  if (!viewer) return;
  const preset = backgroundStore.getPreset(mode);
  if (mode === 'skybox') {
    viewer.loadCrossSkybox('/texture/skybox.png');
  } else if (preset.topColor === preset.bottomColor) {
    viewer.setSolidBackground(preset.topColor);
  } else {
    viewer.setGradientBackground(preset.topColor, preset.bottomColor);
  }
  requestRender();
}

function onBackgroundChange(mode: BackgroundMode): void {
  backgroundStore.setMode(mode);
  applyBackground(mode);
}

function onDisplayThemeChange(theme: DisplayTheme): void {
  displayThemeStore.setDisplayTheme(theme);
}

/**
 * 应用整套绘制样式：
 * - `e3d` → E3D 真复刻（SglLookPipeline：SGL 光照 + 环境立方体贴图 + HLR 边线 + HBAO 伪阴影 + 渐变背景），
 *   样式层的近似参数不下发；
 * - 其余 → 关 SGL 外观回 PBR，再下发样式的着色/灯光/边线/背景（边线/背景沿用各自的持久化通道）。
 */
function applyRenderStyle(mode: RenderStyle): void {
  if (mode === 'e3d') {
    renderLookStore.setEnabled(true);
    requestRender();
    return;
  }
  const preset = getRenderStylePreset(mode);
  if (renderLookStore.enabled.value) {
    renderLookStore.setEnabled(false);
  }
  dtxLayerRef.value?.setRenderStyleParams({
    specularScale: preset.specularScale,
    flatness: preset.flatness,
    opacityScale: preset.opacityScale,
  });
  dtxViewerRef.value?.setDefaultLightLevels(preset.lighting);
  globalEdgeColor.value = preset.edges.color;
  onGlobalEdgeEnabledChange(preset.edges.enabled);
  onGlobalEdgeThresholdInput(preset.edges.thresholdAngle);
  if (preset.background) {
    onBackgroundChange(preset.background);
  }
  requestRender();
}

function onRenderStyleChange(mode: RenderStyle): void {
  renderStyleStore.setRenderStyle(mode);
}

// 绘制样式唯一应用路径：弹层按钮与 ribbon「设置 → 绘制样式」（DockLayout 持久化）都只改 store
watch(renderStyleStore.currentStyle, (mode) => {
  applyRenderStyle(mode);
});

// 显示主题落到已装载模型的唯一路径：弹层按钮与 ribbon「设置 → 模型显示」（DockLayout 持久化）
// 都只改 store，这里 watch 后统一重算材质
watch(displayThemeStore.currentTheme, async (theme) => {
  const layer = dtxLayerRef.value;
  if (!layer || activeDbno === null) return;
  const config = await loadModelDisplayConfig();
  const result = applyMaterialConfigToLoadedDtx(layer, activeDbno, config, theme);
  compatViewerRef.value?.scene.reapplyTransparencyState({ objectIds: result.updatedObjectIds });
  requestRender();
});

function toastNeedSelection(): void {
  emitToast({ message: '请先选择对象' });
}

function getToolbarSelection() {
  return resolveViewerToolbarSelection({
    selectedRefno: selectionStore.selectedRefno.value,
    sceneSelectedObjectIds: compatViewerRef.value?.scene.selectedObjectIds ?? [],
  });
}

/**
 * 递归收集子孙 refno（最多 3 层、200 个），用于组节点的显示/隐藏/定位
 */
async function collectDescendantRefnos(rootRefno: string, maxDepth = 3, maxTotal = 200): Promise<string[]> {
  const result: string[] = [];
  const queue: { refno: string; depth: number }[] = [{ refno: rootRefno, depth: 0 }];
  const visited = new Set<string>();

  while (queue.length > 0 && result.length < maxTotal) {
    const item = queue.shift()!;
    if (visited.has(item.refno)) continue;
    visited.add(item.refno);

    result.push(item.refno);

    if (item.depth >= maxDepth) continue;

    try {
      const resp = await getModelSource().tree.children(item.refno, 200);
      if (resp.success && resp.children) {
        for (const child of resp.children) {
          const childRefno = toRefnoKey(child.refno);
          if (childRefno && !visited.has(childRefno)) {
            queue.push({ refno: childRefno, depth: item.depth + 1 });
          }
        }
      }
    } catch {
      // ignore children fetch errors
    }
  }

  return result;
}

async function getTargetRefnos(refno: string): Promise<string[]> {
  let targetRefnos = [refno];
  try {
    const resp = await getModelSource().tree.visibleInsts(refno);
    if (resp.success && resp.refnos && resp.refnos.length > 0) {
      targetRefnos = resp.refnos.map(r => String(r));
    }
  } catch {
    // ignore e3dGetVisibleInsts errors
  }

  // 检查当前 refnos 在 DTX 层是否有实际渲染对象
  const compat = compatViewerRef.value;
  if (compat) {
    const aabb = compat.scene.getAABB(targetRefnos);
    if (!aabb) {
      // DTX 层无对象 → 递归收集子孙 refno
      const descendants = await collectDescendantRefnos(refno);
      if (descendants.length > 1) {
        targetRefnos = descendants;
      }
    }
  }

  return targetRefnos;
}

function finiteNumberAttr(attrs: Record<string, unknown>, key: string): number | null {
  const raw = attrs[key];
  const value = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(value) ? value : null;
}

async function describeNoGeometryReason(refno: string): Promise<string | null> {
  try {
    const resp = await getModelSource().attributes.uiAttr(refno);
    if (!resp.success || !resp.attrs) return null;

    const type = String(resp.attrs.TYPE || '').trim().toUpperCase();
    if (type !== 'BOX') return null;

    const xlen = finiteNumberAttr(resp.attrs, 'XLEN');
    const ylen = finiteNumberAttr(resp.attrs, 'YLEN');
    const zlen = finiteNumberAttr(resp.attrs, 'ZLEN');
    if (xlen === null || ylen === null || zlen === null) return null;

    const isZeroSize = [xlen, ylen, zlen].every((value) => Math.abs(value) <= Number.EPSILON);
    if (!isZeroSize) return null;

    return `该 BOX 尺寸为 0（XLEN=${xlen}, YLEN=${ylen}, ZLEN=${zlen}），生成阶段不会写入 inst_relate/geo_relate，因此没有可绘制模型`;
  } catch {
    return null;
  }
}

async function hideSelected(): Promise<void> {
  const selection = getToolbarSelection();
  if (selection.sceneSelectedRefnos.length === 0 && !selection.primaryRefno) {
    toastNeedSelection();
    return;
  }

  const targetRefnos =
    selection.sceneSelectedRefnos.length > 0
      ? selection.sceneSelectedRefnos
      : await getTargetRefnos(selection.primaryRefno!);

  const compat = compatViewerRef.value;
  if (!compat) return;
  compat.scene.setObjectsVisible(targetRefnos, false);
  requestRender();
}

async function showSelected(): Promise<void> {
  const selection = getToolbarSelection();
  if (selection.sceneSelectedRefnos.length === 0 && !selection.primaryRefno) {
    toastNeedSelection();
    return;
  }

  const targetRefnos =
    selection.sceneSelectedRefnos.length > 0
      ? selection.sceneSelectedRefnos
      : await getTargetRefnos(selection.primaryRefno!);

  // 按需加载模型
  if (modelGenerationRef.value && selection.primaryRefno) {
    await modelGenerationRef.value.showModelByRefno(selection.primaryRefno, { flyTo: false });
  }

  const compat = compatViewerRef.value;
  if (!compat) return;
  compat.scene.setObjectsVisible(targetRefnos, true);
  requestRender();
}

function hasActiveXrayMode(): boolean {
  const compat = compatViewerRef.value;
  if (!compat) return false;
  for (const obj of Object.values(compat.scene.objects)) {
    if (obj.xrayed) return true;
  }
  return false;
}

async function toggleXraySelected(): Promise<void> {
  const compat = compatViewerRef.value;
  if (!compat) return;

  if (hasActiveXrayMode()) {
    const all = compat.scene.objectIds;
    if (all.length > 0) {
      compat.scene.setObjectsXRayed(all, false);
    }
    requestRender();
    return;
  }

  const selection = getToolbarSelection();
  if (selection.sceneSelectedRefnos.length === 0 && !selection.primaryRefno) {
    toastNeedSelection();
    return;
  }

  const targetRefnos =
    selection.sceneSelectedRefnos.length > 0
      ? selection.sceneSelectedRefnos
      : await getTargetRefnos(selection.primaryRefno!);

  if (modelGenerationRef.value && selection.primaryRefno) {
    await modelGenerationRef.value.showModelByRefno(selection.primaryRefno, { flyTo: false });
  }

  const all = compat.scene.objectIds;
  if (all.length > 0) {
    compat.scene.setObjectsXRayed(all, true);
  }
  if (targetRefnos.length > 0) {
    compat.scene.setObjectsXRayed(targetRefnos, false);
    compat.scene.setObjectsVisible(targetRefnos, true);
  }
  requestRender();
}

function hideAll(): void {
  const dtxLayer = dtxLayerRef.value;
  if (!dtxLayer) return;
  dtxLayer.setAllVisible(false);
  requestRender();
}

async function locateShowSelected(): Promise<void> {
  const selection = getToolbarSelection();
  if (selection.sceneSelectedRefnos.length === 0 && !selection.primaryRefno) {
    toastNeedSelection();
    return;
  }

  const targetRefnos =
    selection.sceneSelectedRefnos.length > 0
      ? selection.sceneSelectedRefnos
      : await getTargetRefnos(selection.primaryRefno!);

  // 按需加载模型
  if (modelGenerationRef.value && selection.primaryRefno) {
    await modelGenerationRef.value.showModelByRefno(selection.primaryRefno, { flyTo: false });
  }

  const compat = compatViewerRef.value;
  if (!compat) return;

  // 先确保可见，再定位
  compat.scene.setObjectsVisible(targetRefnos, true);
  // 统一走 focusScope：构件直接并 → 子树并集（本地索引）→ 都没几何才提示，
  // 不再「getAABB 空就报定位失败」（SITE / ZONE 这类自己没几何的范围根以前就是这么失败的）。
  const result = await flyToScope(compat, { refnos: targetRefnos, source: 'toolbar' });
  if (!result.ok) {
    emitToast({ message: '定位失败：未获取到对象包围盒' });
    requestRender();
    return;
  }
  requestRender();
}

type MeasureMode =
  | 'measure_distance'
  | 'measure_angle'
  | 'xeokit_measure_distance'
  | 'xeokit_measure_angle'
  | 'xeokit_measure_elevation_point'
  | 'xeokit_measure_elevation_delta'
  | 'none';

function setMeasureMode(next: MeasureMode): void {
  const mappedMode =
    next === 'measure_distance'
      ? 'xeokit_measure_distance'
      : next === 'measure_angle'
        ? 'xeokit_measure_angle'
        : next;

  if (mappedMode === 'none') {
    store.setToolMode('none');
    return;
  }

  if (store.toolMode.value === mappedMode) {
    store.setToolMode('none');
  } else {
    if (
      mappedMode === 'xeokit_measure_distance' ||
      mappedMode === 'xeokit_measure_angle' ||
      mappedMode === 'xeokit_measure_elevation_point' ||
      mappedMode === 'xeokit_measure_elevation_delta'
    ) {
      xeokitMeasurementToolsRef.value?.activate(mappedMode);
      if (!xeokitMeasurementToolsRef.value) {
        store.setToolMode(mappedMode);
      }
    } else {
      store.setToolMode(mappedMode);
    }
  }
  requestRender();
}

function exitXeokitMeasureMode(): void {
  if (
    store.toolMode.value !== 'xeokit_measure_distance' &&
    store.toolMode.value !== 'xeokit_measure_angle' &&
    store.toolMode.value !== 'xeokit_measure_elevation_point' &&
    store.toolMode.value !== 'xeokit_measure_elevation_delta'
  ) {
    return;
  }
  store.setMeasurementDetailsDrawerOpen(false);
  if (xeokitMeasurementToolsRef.value) {
    xeokitMeasurementToolsRef.value.deactivate();
  } else {
    store.setToolMode('none');
  }
  measureMenuOpen.value = false;
  requestRender();
}

function alignMeasureMenu() {
  if (!measureMenuOpen.value || !measureTrigger.value || !toolbarRef.value) return;
  const button = measureTrigger.value.getBoundingClientRect();
  measureMenuLeft.value = button.left - toolbarRef.value.getBoundingClientRect().left;
}

function toggleMeasureMenu() {
  toolbarSettingsOpen.value = false;
  measureMenuOpen.value = !measureMenuOpen.value;
  alignMeasureMenu();
}

function closeToolbarMenus() {
  toolbarSettingsOpen.value = false;
  measureMenuOpen.value = false;
}

function reloadViewerPage() {
  window.location.reload();
}

function runMeasurementCommand(commandId: string): void {
  measureMenuOpen.value = false;
  emitCommand(commandId);
}

function isMeasurementCommandActive(commandId: string): boolean {
  if (commandId === 'panel.pipeRows') return rowPanelOpen.value;
  if (commandId === 'panel.pipeDistance') return pipeDistDrawerOpen.value;
  if (commandId === 'clearance.componentToWall') return componentToWallClearance.picking.value;
  if (commandId === 'measurement.distance' || commandId === 'measurement.shortest') {
    return store.toolMode.value === 'xeokit_measure_distance'
      && (measurementStyle.state.distanceMeasureVariant === 'shortest') === (commandId === 'measurement.shortest');
  }
  if (!commandId.startsWith('measurement.')) return false;
  const mode = commandId === 'measurement.point_to_mesh'
    ? 'measure_point_to_object'
    : commandId.replace('measurement.', 'measure_');
  return store.toolMode.value === mode || store.toolMode.value === 'xeokit_' + mode;
}

function closeObjectMeasureMode(): void {
  if (store.toolMode.value !== 'measure_object_to_object') return;
  store.setToolMode('none');
  requestRender();
}

function resetObjectMeasureSelection(): void {
  if (store.toolMode.value !== 'measure_object_to_object') return;
  try {
    toolsRef.value?.cancelMeasurementInteraction?.();
  } catch {
    // ignore
  }
  requestRender();
}

function setAutoNearestMode(
  next: 'measure_object_to_object' | 'measure_pipe_to_structure' | 'measure_pipe_to_pipe',
): void {
  if (store.toolMode.value === next) {
    store.setToolMode('none');
  } else {
    store.setToolMode(next);
  }
  requestRender();
}

function clearBranClearanceAnnotations(): void {
  dimensionSystem?.replaceExternalSource('bran-clearance', []);
}

function syncBranClearanceDimensions(): void {
  const system = dimensionSystem;
  const candidates = spatialComputeStore.scenarios.branNearestClearance.annotationCandidates;
  if (!system || candidates.length === 0) {
    system?.replaceExternalSource('bran-clearance', []);
    return;
  }
  const result = branClearanceToExternalDimensions(candidates, undefined, { showConfirmedIntersectionMarkers: true });
  const branch = spatialComputeStore.scenarios.branNearestClearance.queriedSourceRefno;
  system.replaceExternalSource('bran-clearance', result.records.map(row => ({
    ...row, modelRefs: [branch, ...(row.modelRefs ?? [])].filter((id): id is string => !!id),
  })));
  if (result.skipped.length > 0) {
    console.warn(
      '[bran-clearance] skipped dimension candidates（缺端点 / 精算确认相交，无可画净距线）',
      result.skipped,
    );
  }
}

/**
 * 构件 → 墙净距（`docs/plans/2026-09-17-component-to-wall-surface-clearance-plan.md` §6.3）：
 * 记录里的两点是 design-world 米，飞过去要走 designToWorld（mm → scene 的全局矩阵 × 1000），
 * 与 `DtxDimensionViewerAdapter` 同一口径。
 */
function flyToClearanceRecord(record: ClearanceRecord): void {
  const snapshot = record.snapshot;
  const compat = compatViewerRef.value;
  if (!snapshot || !compat) return;
  const designToWorld = dimensionViewerAdapter.getDesignToWorld();
  const toScene = (point: readonly [number, number, number]) =>
    new Vector3(...point).applyMatrix4(designToWorld);
  const a = toScene(snapshot.sourcePoint);
  const b = toScene(snapshot.targetPoint);
  const pad = Math.max(a.distanceTo(b), 0.5);
  compat.cameraFlight.flyTo({
    aabb: [
      Math.min(a.x, b.x) - pad,
      Math.min(a.y, b.y) - pad,
      Math.min(a.z, b.z) - pad,
      Math.max(a.x, b.x) + pad,
      Math.max(a.y, b.y) + pad,
      Math.max(a.z, b.z) + pad,
    ],
    duration: 0.8,
    fit: true,
    segmentPoints: [
      [a.x, a.y, a.z],
      [b.x, b.y, b.z],
    ],
  });
  requestRender();
}

const componentToWallClearance = useComponentToWallClearance({
  toolStore: store,
  selectionStore,
  clearanceStore,
  toast: emitToast,
  onRecord: flyToClearanceRecord,
});
useClearanceDimensionSync(viewerContext.dimensionSystem, {
  visibleRecords: pipeDistanceStore.annotationRecords,
  showAnnotations: clearanceStore.showAnnotations,
  activeId: clearanceStore.activeId,
}, requestRender, {
  rowPreview,
  pipeRowBothMetrics: pipeDistanceStore.pipeRowBothMetrics,
  pipeRowKeyPoints: pipeDistanceStore.pipeRowKeyPoints,
  showIntersectionMarkers: ref(true),
  surfaceEndMarkers: ref(true),
});
const clearanceXraySync = useClearanceXraySync(compatViewerRef, {
  clearanceStore,
  branClearance: {
    getQueriedSourceRefno: () => spatialComputeStore.scenarios.branNearestClearance.queriedSourceRefno,
    getAnnotationCandidates: () => spatialComputeStore.scenarios.branNearestClearance.annotationCandidates,
  },
  toolMode: store.toolMode,
  pipeDrawerOpen: pipeDistDrawerOpen,
  dimOpacity: computed(() => focusDimOpacityPercent.value / 100),
  requestRender,
});
watch(selectionStore.selectedRefno, value => { pipeInformationStore.suggestedRefno.value = value ?? ''; });
watch([viewerContext.dimensionSystem, pipeInformationStore.visibleRecords], ([system, records]) => {
  if (!system) return;
  system.replaceExternalSource('pipe-information', pipeInformationToExternalDimensions(records));
  requestRender();
}, { deep: true, immediate: true });

function nextDimensionId(prefix: string): string {
  return typeof crypto.randomUUID === 'function'
    ? `${prefix}-${crypto.randomUUID()}`
    : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function startDimensionCreation(
  kind: 'linear' | 'projected' | 'angular' | 'radial' | 'chain',
): void {
  const system = dimensionSystem;
  const snapPort = system?.snapPort;
  const user = userStore.currentUser.value;
  if (!system || !snapPort) {
    emitToast({ message: '尺寸系统或捕捉数据尚未就绪', level: 'warning' });
    return;
  }
  if (system.hasPendingRecovery()) {
    emitToast({ message: '请先在尺寸面板中恢复或放弃未保存修改', level: 'warning' });
    return;
  }
  if (!user) {
    emitToast({ message: '请先登录再创建尺寸', level: 'warning' });
    return;
  }
  store.setToolMode('none');
  const input = {
    snapPort,
    actor: { actorId: user.id, actorRole: String(user.role) },
    createDimensionId: () => nextDimensionId('dimension'),
    createCommandId: () => nextDimensionId('dimension-command'),
    now: Date.now,
    onPreview: (preview: Parameters<typeof system.viewport.setPreview>[0]) => {
      system.viewport.setPreview(preview);
    },
    placementAt: (
      record: Parameters<typeof system.viewport.placementAtScreen>[0],
      screen: Parameters<typeof system.viewport.placementAtScreen>[1],
    ) => system.viewport.placementAtScreen(record, screen),
    viewDirection: () => system.viewport.viewDirection(),
  };
  const session = kind === 'linear'
    ? createLinearEditSession(input)
    : kind === 'projected'
      ? createProjectedEditSession(input)
      : kind === 'angular'
        ? createAngularEditSession(input)
        : kind === 'chain'
          ? createChainEditSession(input)
          : createRadialEditSession(input);
  system.pointer.start(session);
  requestRender();
}

function dimensionHistoryAction(action: 'undo' | 'redo'): void {
  const system = dimensionSystem;
  const user = userStore.currentUser.value;
  if (!system || !user) return;
  const actor = { actorId: user.id, actorRole: String(user.role) };
  const result = action === 'undo'
    ? system.document.undo(
      actor,
      Date.now(),
      nextDimensionId('dimension-command'),
    )
    : system.document.redo(
      actor,
      Date.now(),
      nextDimensionId('dimension-command'),
    );
  if (!result.ok) {
    emitToast({ message: `尺寸${action === 'undo' ? '撤销' : '重做'}失败：${result.reason}`, level: 'warning' });
  }
  requestRender();
}

function handleRibbonCommand(commandId: string) {
  switch (commandId) {
    case 'viewer.hide_selected':
      hideSelected();
      return;
    case 'viewer.show_selected':
      showSelected();
      return;
    case 'viewer.hide_all':
      hideAll();
      return;
    case 'viewer.locate_show_selected':
      locateShowSelected();
      return;
    case 'measurement.distance':
    case 'measurement.shortest': {
      const variant = commandId === 'measurement.shortest' ? 'shortest' : 'point-to-point';
      if (measurementStyle.state.distanceMeasureVariant !== variant) {
        measurementStyle.updateStyle({ distanceMeasureVariant: variant });
        // 两种方式共用距离工具，切换时由工具重置未完成的取点，避免重复点击逻辑退出测量。
        if (store.toolMode.value === 'xeokit_measure_distance') return;
      }
      setMeasureMode('xeokit_measure_distance');
      return;
    }
    case 'measurement.elevation_point':
      setMeasureMode('xeokit_measure_elevation_point');
      return;
    case 'measurement.elevation_delta':
      setMeasureMode('xeokit_measure_elevation_delta');
      return;
    case 'measurement.angle':
      setMeasureMode('xeokit_measure_angle');
      return;
    case 'measurement.point_to_mesh':
      store.setToolMode('measure_point_to_object');
      requestRender();
      return;
    case 'measurement.object_to_object':
      setAutoNearestMode('measure_object_to_object');
      return;
    case 'measurement.pipe_to_structure':
      setAutoNearestMode('measure_pipe_to_structure');
      return;
    case 'measurement.pipe_to_pipe':
      setAutoNearestMode('measure_pipe_to_pipe');
      return;
    case 'measurement.clear':
      if (
        store.toolMode.value === 'xeokit_measure_distance' ||
        store.toolMode.value === 'xeokit_measure_angle' ||
        store.toolMode.value === 'xeokit_measure_elevation_point' ||
        store.toolMode.value === 'xeokit_measure_elevation_delta'
      ) {
        xeokitMeasurementToolsRef.value?.clearMeasurements();
      } else {
        store.clearMeasurements();
      }
      requestRender();
      return;
    case 'dimension.create.linear':
      startDimensionCreation('linear');
      return;
    case 'dimension.create.projected':
      startDimensionCreation('projected');
      return;
    case 'dimension.create.angular':
      startDimensionCreation('angular');
      return;
    case 'dimension.create.radial':
      startDimensionCreation('radial');
      return;
    case 'dimension.create.chain':
      startDimensionCreation('chain');
      return;
    case 'dimension.chain.finish':
      dimensionSystem?.pointer.finishActiveSession();
      requestRender();
      return;
    case 'dimension.axis.x':
    case 'dimension.axis.y':
    case 'dimension.axis.z':
      dimensionSystem?.pointer.selectDesignAxis(commandId.slice(-1) as 'x' | 'y' | 'z');
      requestRender();
      return;
    case 'dimension.flip':
      dimensionSystem?.pointer.flipActiveSession();
      requestRender();
      return;
    case 'dimension.angular.orthogonal-snap':
      dimensionSystem?.pointer.toggleOrthogonalSnap();
      requestRender();
      return;
    case 'dimension.undo':
      dimensionHistoryAction('undo');
      return;
    case 'dimension.redo':
      dimensionHistoryAction('redo');
      return;
    case 'dimension.cancel':
      dimensionSystem?.pointer.pointerCancel();
      requestRender();
      return;
    case 'dimension.back':
      dimensionSystem?.pointer.backActiveSession();
      requestRender();
      return;
    case 'annotation.create':
      store.setToolMode('annotation');
      requestRender();
      return;
    case 'panel.pipeRows':
      rowPanelOpen.value = !rowPanelOpen.value;
      return;
    case 'panel.pipeDistance.open':
      pipeDistDrawerOpen.value = true;
      return;
    case 'panel.pipeDistance':
      pipeDistDrawerOpen.value = !pipeDistDrawerOpen.value;
      return;
    case 'clearance.componentToWall':
      if (hasSelectedRefno.value) exitXeokitMeasureMode();
      if (componentToWallClearance.start()) {
        rowPanelOpen.value = false;
        pipeDistDrawerOpen.value = false;
        spatialQueryOpen.value = false;
        closeToolbarMenus();
      }
      return;
    case 'clearance.clear':
      rowPanelOpen.value = false;
      clearanceStore.clearRecords();
      spatialComputeStore.resetScenario('branNearestClearance');
      clearBranClearanceAnnotations();
      requestRender();
      return;
    case 'tools.clear_all':
      store.clearAll();
      ptsetVisRef.value?.clearAll();
      requestRender();
      return;
  }
}

function ensureLayerAttached() {
  const dtxViewer = dtxViewerRef.value;
  const dtxLayer = dtxLayerRef.value;
  if (!dtxViewer || !dtxLayer) return;
  if (attachedToScene) return;
  if (!dtxLayer.getStats().compiled) return;
  dtxLayer.addToScene(dtxViewer.scene);
  attachedToScene = true;

  if (!shaderPrecompiled) {
    try {
      dtxViewer.renderer.compile(dtxViewer.scene, dtxViewer.camera);
      shaderPrecompiled = true;
    } catch (e) {
      console.warn(
        '[ViewerPanel] shader 预编译失败，将在首帧渲染时自动编译',
        e,
      );
    }
  }

  requestRender();
}

function createShowDbnumDtxLayer(dtxViewer: DtxViewer, sourceLayer: DTXLayer, detached = false): DTXLayer {
  const layer = new DTXLayer({
    renderer: dtxViewer.renderer,
    debug: isDev,
    ...SHOW_DBNUM_DTX_LAYER_OPTIONS,
  });
  layer.setRenderer(dtxViewer.renderer);
  layer.setGlobalModelMatrix(sourceLayer.getGlobalModelMatrix());
  // 新层跟主层同一套 E3D 外观口径（光照常量 + 环境立方体贴图）
  layer.setSglLighting(sglLookEnabled.value, SGL_LOOK_PRESETS[sglLookPreset.value].light);
  layer.setSglEnvMap(sglEnvCubeRef.value);
  if (!detached) showDbnumExtraDtxLayers.push(layer);
  if (typeof window !== 'undefined') {
    (window as any).__dtxShowDbnumExtraLayers = showDbnumExtraDtxLayers;
  }
  return layer;
}

function ensureShowDbnumExtraLayerAttached(layer: DTXLayer, dtxViewer: DtxViewer): void {
  if (!layer.getStats().compiled) return;
  if (attachedShowDbnumExtraDtxLayers.has(layer)) return;
  if (!showDbnumExtraDtxLayers.includes(layer)) showDbnumExtraDtxLayers.push(layer);
  layer.addToScene(dtxViewer.scene);
  attachedShowDbnumExtraDtxLayers.add(layer);
}

function updateShowDbnumExtraLayers(dtxViewer: DtxViewer): void {
  for (const layer of showDbnumExtraDtxLayers) {
    ensureShowDbnumExtraLayerAttached(layer, dtxViewer);
    layer.update(dtxViewer.camera);
  }
}

function getShowDbnumAllLayers(primaryLayer: DTXLayer): DTXLayer[] {
  return [primaryLayer, ...showDbnumExtraDtxLayers];
}

function shouldRollShowDbnumLayer(layer: DTXLayer): boolean {
  const stats = layer.getStats();
  if (!stats.compiled || stats.totalObjects === 0) return false;
  return (
    stats.totalObjects >= SHOW_DBNUM_LAYER_MAX_OBJECTS ||
    stats.drawTriangleCount >= SHOW_DBNUM_LAYER_MAX_TRIANGLES
  );
}

function parseRefnoFromObjectId(objectId: string): string | null {
  if (!objectId) return null;
  if (!objectId.startsWith('o:')) return null;
  const parts = objectId.split(':');
  return parts.length >= 3 ? (parts[1] ?? null) : null;
}

/** 画布坐标 → 世界射线（与 `DTXSelectionController.pickPoints` 同一套换算） */
function canvasRay(canvasPos: Vector2, canvas: HTMLCanvasElement, camera: DtxViewer['camera']): Raycaster {
  const rect = canvas.getBoundingClientRect();
  const ndc = new Vector2((canvasPos.x / Math.max(1, rect.width)) * 2 - 1, -(canvasPos.y / Math.max(1, rect.height)) * 2 + 1);
  const raycaster = new Raycaster();
  camera.updateMatrixWorld(true);
  raycaster.setFromCamera(ndc, camera);
  return raycaster;
}

function attachPicking() {
  const canvas = mainCanvas.value;
  const sel = selectionControllerRef.value;
  const compat = compatViewerRef.value;
  if (!canvas || !sel || !compat) return;

  const clickState = {
    down: null as { x: number; y: number } | null,
    moved: false,
    pointerId: null as number | null,
  };

  const onDown = (e: PointerEvent) => {
    // 工具模式开启时，交由 tools（版本对比分屏进入时已把工具模式收成 none，分屏里的点击同样走这里记起点）
    if (store.toolMode.value && store.toolMode.value !== 'none') return;
    if (e.button !== 0) return;
    clickState.down = { x: e.clientX, y: e.clientY };
    clickState.moved = false;
    clickState.pointerId = e.pointerId;
  };

  const onMove = (e: PointerEvent) => {
    if (!clickState.down) return;
    if (clickState.pointerId !== e.pointerId) return;
    const dx = e.clientX - clickState.down.x;
    const dy = e.clientY - clickState.down.y;
    if (dx * dx + dy * dy > 9) clickState.moved = true;
  };

  const onUp = (e: PointerEvent) => {
    const splitReady = isModelUnitSplitCompareReady();
    // 工具模式开启时，交由 tools（版本对比分屏进入时已把工具模式收成 none）
    if (!splitReady && store.toolMode.value && store.toolMode.value !== 'none') return;

    const down = clickState.down;
    const moved = clickState.moved;
    clickState.down = null;
    clickState.moved = false;
    clickState.pointerId = null;
    if (moved) return;
    // pointerdown 被尺寸 overlay 捕获阶段消费（点中了尺寸图形）：本次点击不做场景拾取——
    // 否则 up 落在尺寸/空白上，GPU 拾取未命中，会把尺寸绑定刚选中的目标构件又清掉。
    if (!down || dimensionSystem?.pointer.ownsClick(e)) return;
    // 分屏只认左键单击（down 为 null 已在上面拦掉）
    if (splitReady && e.button !== 0) return;

    const rect = canvas.getBoundingClientRect();
    const pos = new Vector2(e.clientX - rect.left, e.clientY - rect.top);
    const viewerForPick = dtxViewerRef.value;
    // 版本对比分屏：整幅相机在分屏里对不上画面——指针落在左 A / 右 B 哪一格，就按那一格造射线、主图层的 GPU 拾取也把那一格当子视口
    // （`GPUPicker` 的 `setViewOffset` 会把 aspect 置成整幅的，整幅必须就是这一格）；下面的环境选中 / A / B 隔离图层拾取 / 点空清空
    // 全部照单视口那一套走。
    const splitRay = splitReady && viewerForPick ? splitCompareRay(pos, canvas, viewerForPick) : null;
    if (splitReady && !splitRay) return;
    const hit = splitRay ? sel.pick(splitRay.pos, splitRay.viewport) : sel.pick(pos);

    // Ctrl/Cmd/Shift+click toggles additive selection in mode === 'none'
    const additive = e.ctrlKey || e.metaKey || e.shiftKey;
    const pipeViewport = !splitReady && !additive && !xeokitMeasurementToolsRef.value?.currentMeasurement.value
      && !dimensionSystem?.pointer.hasActiveSession ? dimensionSystem?.viewport : undefined;
    if (!hit) pipeViewport?.leavePipeSegment();

    // Demo：DTX 基本体（不走 refno 选中逻辑，直接按 objectId 选中）
    if (demoMode === 'primitives') {
      if (!hit) {
        // 点击空白区域：非追加模式下清空选中
        if (!additive) {
          sel.clearSelection();
          requestRender();
        }
        return;
      }
      if (additive) {
        // Ctrl+点击：切换选中状态
        if (sel.isSelected(hit.objectId)) {
          sel.deselect(hit.objectId);
        } else {
          sel.select(hit.objectId, true);
        }
      } else {
        sel.clearSelection();
        sel.select(hit.objectId, false);
      }
      requestRender();
      return;
    }

    const primaryIsCivilTranslucent =
      !splitReady && !!hit && compat.scene.isCivilTranslucentObject(hit.objectId);
    const resolvedObjectId = !hit
      ? null
      : (splitReady
        ? hit.objectId
        : resolvePickThroughCivilHit({
          primaryHit: hit,
          isCivilTranslucentObject: (objectId) => compat.scene.isCivilTranslucentObject(objectId),
          queryRayHits: () => sel.pickPoints(pos),
        }));

    // 版本对比：先问 A / B 隔离图层。它们不在主图层的 picking mesh 里，GPU 拾取看不见；命中且比主图层的命中更近
    // （主图层里目标单元已隐藏，剩下的只会是环境模型）就选它、属性面板钉到那一版。单视口问当前显示那一侧，分屏问指针落的那一格。
    if (viewerForPick && (modelUnitCompareState.value?.status === 'ready' || historyBrowse.value.active)) {
      const raycaster = splitRay ? splitRay.raycaster : canvasRay(pos, canvas, viewerForPick.camera);
      const comparePick = pickModelUnitCompareObject(raycaster, splitRay?.side ?? modelUnitCompareState.value?.activeSide ?? 'browse');
      if (comparePick) {
        const compareBlockedOnlyByTranslucentCivil =
          primaryIsCivilTranslucent && hit && resolvedObjectId === hit.objectId;
        const primaryDistance = resolvedObjectId && !compareBlockedOnlyByTranslucentCivil
          ? dtxLayerRef.value?.raycastObject(resolvedObjectId, raycaster.ray.origin, raycaster.ray.direction)?.distance ?? Infinity
          : Infinity;
        if (comparePick.distance <= primaryDistance) {
          const prev = compat.scene.selectedObjectIds;
          if (prev.length > 0) compat.scene.setObjectsSelected(prev, false);
          selectModelUnitCompareObject(comparePick);
          requestRender();
          return;
        }
      }
    }

    if (!hit) {
      // 点击空白区域：非追加模式下清空选中
      if (!additive) {
        const prev = compat.scene.selectedObjectIds;
        if (prev.length > 0) {
          compat.scene.setObjectsSelected(prev, false);
        }
        selectionStore.clearSelection();
        requestRender();
      }
      return;
    }

    const refno = resolvedObjectId ? parseRefnoFromObjectId(resolvedObjectId) : null;
    if (!refno) return;
    if (pipeViewport && !pipeViewport.pickPipe(toRefnoKey(refno), [pos.x, pos.y])) pipeViewport.leavePipeSegment();

    if (additive) {
      // Ctrl+点击：切换选中状态
      const wasSelected = selectionStore.isSelected(refno);
      selectionStore.toggleSelectedRefno(refno);
      compat.scene.ensureRefnos([refno]);
      compat.scene.setObjectsSelected([refno], !wasSelected);
    } else {
      const prev = compat.scene.selectedObjectIds;
      const toDeselect = prev.filter((id) => id !== refno);
      if (toDeselect.length > 0) {
        compat.scene.setObjectsSelected(toDeselect, false);
      }
      selectionStore.setSelectedRefno(refno);
      compat.scene.ensureRefnos([refno]);
      if (!prev.includes(refno)) {
        compat.scene.setObjectsSelected([refno], true);
      }
    }
    requestRender();
  };

  const onCancel = (e: PointerEvent) => {
    void e;
    clickState.down = null;
    clickState.moved = false;
    clickState.pointerId = null;
  };

  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onCancel);
  (attachPicking as any)._cleanup = () => {
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerup', onUp);
    canvas.removeEventListener('pointercancel', onCancel);
  };
}

function detachPicking() {
  const cleanup = (attachPicking as any)._cleanup as (() => void) | undefined;
  cleanup?.();
  delete (attachPicking as any)._cleanup;
}

function attachToolsInput() {
  const canvas = mainCanvas.value;
  const tools = toolsRef.value;
  if (!canvas || !tools) return;

  const onDown = (e: PointerEvent) => {
    if (isModelUnitSplitCompareReady()) return;
    tools.onCanvasPointerDown(canvas, e);
    requestRender();
  };
  const onMove = (e: PointerEvent) => {
    if (isModelUnitSplitCompareReady()) return;
    tools.onCanvasPointerMove(canvas, e);
    requestRender();
  };
  const onUp = (e: PointerEvent) => {
    if (isModelUnitSplitCompareReady()) return;
    tools.onCanvasPointerUp(canvas, e);
    requestRender();
  };
  const onCancel = (e: PointerEvent) => {
    tools.onCanvasPointerCancel(canvas, e);
    requestRender();
  };

  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onCancel);

  offToolsInput = () => {
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerup', onUp);
    canvas.removeEventListener('pointercancel', onCancel);
  };
}

function detachToolsInput() {
  offToolsInput?.();
  offToolsInput = null;
}

function getDimensionStorageScope(): string {
  const params = new URLSearchParams(window.location.search);
  const project = getOutputProjectFromUrl()
    || params.get('project_id')
    || '__default__';
  return `project=${project}|db=${params.get('show_dbnum') || '__all__'}`;
}

function getDimensionDocumentContext() {
  const task = reviewStore.currentTask.value;
  const formId = task?.formId?.trim() || undefined;
  const taskId = task?.id?.trim() || undefined;
  const localScope = getDimensionStorageScope();
  return {
    documentId: formId
      ? `dimension-document:form:${formId}`
      : taskId
        ? `dimension-document:task:${taskId}`
        : localDimensionDocumentId(localScope),
    taskId,
    formId,
    localScope,
  };
}

function createViewerDimensionRepository() {
  const repositoryContext = getDimensionDocumentContext();
  const localRepository = repositoryContext.taskId
    ? null
    : new LocalStorageDimensionDocumentRepository(
      window.localStorage,
      repositoryContext.localScope,
    );
  const apiRepository = new ReviewDimensionRepository({
    async loadRecords(context) {
      if (!context.taskId) return [];
      const response = await reviewRecordGetByTaskId(context.taskId, {
        formId: context.formId,
      });
      if (!response.success) {
        throw new Error(response.error_message || '加载尺寸校审记录失败');
      }
      return response.records ?? [];
    },
    async buildBaseRecord() {
      const context = getDimensionDocumentContext();
      if (!context.taskId) throw new Error('当前未关联校审任务');
      const payload = buildReviewConfirmSnapshotPayload({
        annotations: [...store.annotations.value],
        cloudAnnotations: [...store.cloudAnnotations.value],
        rectAnnotations: [...store.rectAnnotations.value],
        obbAnnotations: [...store.obbAnnotations.value],
        measurements:
          [...store.measurements.value] as ReviewSnapshotMeasurementPayload[],
        unifiedMeasurements: [...(store.unifiedMeasurements?.value ?? [])],
        legacyMeasurements: [...(store.legacyMeasurements?.value ?? [])],
        xeokitDistanceMeasurements: [...store.xeokitDistanceMeasurements.value],
        xeokitAngleMeasurements: [...store.xeokitAngleMeasurements.value],
        xeokitElevationPointMeasurements: [...store.xeokitElevationPointMeasurements.value],
        xeokitElevationDeltaMeasurements: [...store.xeokitElevationDeltaMeasurements.value],
      });
      return {
        taskId: context.taskId,
        formId: context.formId,
        type: 'batch' as const,
        annotations: payload.annotations as ReviewSnapshotAnnotationPayload[],
        cloudAnnotations:
          payload.cloudAnnotations as ReviewSnapshotAnnotationPayload[],
        rectAnnotations:
          payload.rectAnnotations as ReviewSnapshotAnnotationPayload[],
        obbAnnotations:
          payload.obbAnnotations as ReviewSnapshotAnnotationPayload[],
        measurements:
          payload.measurements as ReviewSnapshotMeasurementPayload[],
        note: '尺寸文档保存',
      };
    },
    saveRecord: reviewRecordCreate,
  });
  return {
    async load(context: { taskId?: string; formId?: string }) {
      const fallbackContext = getDimensionDocumentContext();
      const loaded = localRepository
        // 本地仓储的 documentId 由构造时的 scope 决定，load() 不收 context
        ? await localRepository.load()
        : context.taskId
          ? await apiRepository.load(context)
          : createEmptyDimensionDocument({
            documentId: fallbackContext.documentId,
            ...context,
          });
      if (loaded.records.length > 0 || loaded.baseVersion > 0) return loaded;
      const archives = loadArchivedDimensionArchives(
        window.localStorage,
        getDimensionStorageScope(),
      );
      if (archives.length === 0) return loaded;
      const user = userStore.currentUser.value;
      const migrated = migrateLegacyDimensionArchives(archives, {
        documentId: loaded.documentId,
        taskId: context.taskId,
        formId: context.formId,
        actorId: user?.id || 'legacy-migration',
        actorRole: String(user?.role || 'designer'),
      }).state;
      if (!localRepository) return migrated;
      const saved = await localRepository.save(migrated);
      return saved.ok ? saved.state : migrated;
    },
    save: (state: DimensionDocumentState) => (
      localRepository?.save(state) ?? apiRepository.save(state)
    ),
  };
}

function stopLocalDimensionAutosave(): void {
  offLocalDimensionAutosave?.();
  offLocalDimensionAutosave = null;
  if (localDimensionAutosaveTimer !== null) {
    clearTimeout(localDimensionAutosaveTimer);
    localDimensionAutosaveTimer = null;
  }
  localDimensionAutosaveRunning = false;
}

function bindLocalDimensionAutosave(system: DimensionSystem): void {
  stopLocalDimensionAutosave();
  const persist = async (): Promise<void> => {
    localDimensionAutosaveTimer = null;
    if (
      localDimensionAutosaveRunning
      || !system.document.dirty
      || system.hasPendingRecovery()
    ) return;
    localDimensionAutosaveRunning = true;
    try {
      const result = await system.persistDocument({ preserveHistory: true });
      if (!result) return;
      if (!result.ok) {
        if (result.reason === 'conflict') {
          system.stageRecovery(result.latest);
          emitToast({
            message: '本地尺寸草稿已在其他窗口更新，请在尺寸面板中处理冲突',
            level: 'warning',
          });
        } else {
          emitToast({
            message: `本地尺寸草稿保存失败：${result.message}`,
            level: 'error',
          });
        }
        return;
      }
      if (system.document.dirty) schedule();
    } finally {
      localDimensionAutosaveRunning = false;
    }
  };
  const schedule = (): void => {
    if (localDimensionAutosaveTimer !== null) {
      clearTimeout(localDimensionAutosaveTimer);
    }
    localDimensionAutosaveTimer = setTimeout(() => void persist(), 400);
  };
  offLocalDimensionAutosave = system.document.subscribe(() => schedule());
}

const modelTargets = useMbdModelTargets({
  tree: getModelTreeInstance,
  loaded: () => useLoadedNodeStatus().entries(),
  async branches(pipe, signal) {
    const result = await getModelSource().tree.children(pipe, undefined, signal);
    if (!result.success) throw new Error(result.error_message || '无法读取管线的支管');
    return result.children.filter(item => item.noun?.trim().toUpperCase() === 'BRAN').map(item => item.refno);
  },
  onError(pipe, error) {
    if (!error) {
      emitToast({ message: `管线 ${pipe} 下没有可标注的支管`, level: 'warning' });
      return;
    }
    console.warn('[MBD] 无法读取管线的支管', pipe, error);
    emitToast({ message: `管线 ${pipe} 的支管列表读取失败，无法自动标注`, level: 'warning' });
  },
}, window.location.search);

const personalMbd = createPersonalSession(async (id, input, signal) => {
  const response = await previewMbdObject(id, input, signal);
  if (!response.ok) throw new Error(response.error);
  if (response.diagnostics.length) throw new Error('预览包不完整，已保留原标注。');
  return response.data;
});
activePersonalSession.value = personalMbd;
watch(mainCanvas, canvas => { personalCanvas.value = canvas ?? null; }, { immediate: true });
const personalScope = () => ({
  project: getOutputProjectFromUrl() || new URLSearchParams(window.location.search).get('project_id') || '',
  user: userStore.currentUser.value?.id ?? '',
});
const mbdHistoryActive = computed(() => historyBrowse.value.active || modelUnitCompareState.value !== null);
const mbdExternalSync = createMbdExternalSync({
  personal: personalMbd,
  scope: personalScope,
  getModelRefnos: () => modelMbdRefnos(window.location.search),
  discoverPipes: modelTargets.discoverPipes,
  fetchPipeData: fetchMbdV2ObjectData,
  fetchObjectsData: fetchMbdV2ObjectsData,
  diagnostics: mbdDiagnosticsStore,
  getSearch: () => window.location.search,
  emitToast,
});

function refreshPersonalScope() {
  personalMbd.detach(true);
  if (dimensionSystem && !dimensionMountDisposed) void syncMbdExternalDimensions(dimensionSystem);
}
watch(() => userStore.currentUser.value?.id, refreshPersonalScope, { flush: 'sync' });
const stopMbdProject = onCurrentProjectPathChange(() => {
  resetDtxLod1();
  applyLodSettings();
  refreshPersonalScope();
});
onUnmounted(() => {
  stopMbdProject();
  personalMbd.detach();
  if (activePersonalSession.value === personalMbd) {
    activePersonalSession.value = null;
    personalCanvas.value = null;
  }
});

function syncMbdExternalDimensions(
  system: DimensionSystem,
  options?: Readonly<{
    latestRefresh?: MbdLatestRefreshInput;
    modelVisibilityChanged?: boolean;
    locationChanged?: boolean;
    retryFailed?: boolean;
  }>,
): Promise<void> {
  if (mbdHistoryActive.value) return Promise.resolve();
  return mbdExternalSync.sync(system, {
    retryFailed: options?.retryFailed,
    isCancelled: () => dimensionSystem !== system || dimensionMountDisposed || mbdHistoryActive.value,
    ...options,
  }).then(() => {
    if (dimensionSystem !== system || dimensionMountDisposed) return;
    const dtxViewer = dtxViewerRef.value;
    const dtxLayer = dtxLayerRef.value;
    const clipChanged = dtxViewer && dtxLayer
      ? applyDtxCameraClipByLayerBBox(dtxViewer, dtxLayer)
      : false;
    frameMbdAnnotationsWhenSceneEmpty(system);
    if (clipChanged) {
      requestRender();
      system.notifyViewerChanged();
    }
  });
}

/**
 * 场景里一个模型都没有时，把相机对到刚装上的 MBD 标注上（2026-11-11 页面验证）。
 *
 * 标注对象没有几何——那个库的模型还没生成，或者支架的型钢读不出截面、生成不出网格——时，`show_refno` 那一轮
 * 装不出东西、相机不动；而没有模型时全局矩阵还是恒等的，标注的世界坐标是毫米量级，离初始相机十几公里：
 * 面板写着「显示 N 条」，视口里一条都看不到，也没有入口能把相机带过去。几何随后装上来时照常 fit 到几何
 * （`fitDtxViewerToFocusBox`），这里摆的视角被它替掉。判据见 `shouldFrameExternalDimensions`。
 */
let framedMbdSourceKey: string | null = null;

function frameMbdAnnotationsWhenSceneEmpty(system: DimensionSystem): void {
  if (dimensionSystem !== system || dimensionMountDisposed) return;
  const dtxViewer = dtxViewerRef.value;
  const dtxLayer = dtxLayerRef.value;
  if (!dtxViewer || !dtxLayer) return;
  const records = system.externalRegistry.snapshot.records.filter(record => record.source === 'mbd');
  if (records.length === 0) {
    framedMbdSourceKey = null;
    return;
  }
  const sourceKey = mbdDiagnosticsStore.snapshot.value.sourceId ?? '';
  if (!shouldFrameExternalDimensions({
    sceneObjectCount: Number(dtxLayer.getStats().totalObjects) || 0,
    recordCount: records.length,
    sourceKey,
    framedSourceKey: framedMbdSourceKey,
  })) return;
  const box = computeMbdWorldBoundsBox(system);
  if (!box) return;
  framedMbdSourceKey = sourceKey;
  fitDimensionBox(dtxViewer, box);
  requestRender();
  system.notifyViewerChanged();
}

/**
 * `show_refno` 几何重载入口：`onMounted` 里的加载块装好后才挂上，卸载时摘掉。
 * 版本号每次进入 +1，在途轮次据此判断自己是否已被顶替。
 */
const showRefnoLocationHandler = shallowRef<null | (() => void)>(null);
let showRefnoLoadVersion = 0;

// A URL change also refreshes filters when the target ids stay the same.
let lastMbdTargets = modelTargets.active.value;
watch(modelTargets.active, ids => {
  if (ids === lastMbdTargets || modelTargets.refreshing) return;
  lastMbdTargets = ids;
  if (dimensionSystem && !dimensionMountDisposed) {
    void syncMbdExternalDimensions(dimensionSystem, { modelVisibilityChanged: true });
  }
});

const stopMbdGenerationWatch = subscribeGenModelV1GenerationChange(() => {
  resetDtxLod1();
  applyLodSettings(true);
  modelTargets.reset();
  lastMbdTargets = modelTargets.active.value;
  if (dimensionSystem && !dimensionMountDisposed) void syncMbdExternalDimensions(dimensionSystem);
});
watch([mbdHistoryActive, clearanceProject], ([historical, project], [, previousProject]) => {
  mbdExternalSync.invalidate();
  mbdDiagnosticsStore.clear();
  const system = dimensionSystem;
  if (!system) return;
  system.replaceExternalSource('mbd', []);
  framedMbdSourceKey = null;
  if (historical) {
    if (new URLSearchParams(window.location.search).has('mbd_refno') || new URLSearchParams(window.location.search).has('mbd_list')) {
      emitToast({ level: 'warning', message: '历史视图未提供同会话标注，已暂时撤下当前 MBD。' });
    }
  } else if (project === previousProject) {
    void syncMbdExternalDimensions(system);
  }
}, { flush: 'sync' });

function retryMbdFailures() {
  if (dimensionSystem) void syncMbdExternalDimensions(dimensionSystem, { retryFailed: true });
}

function focusMbdRecord(e: Event) {
  const id = (e as CustomEvent<string>).detail;
  const viewer = dtxViewerRef.value;
  if (!viewer || !dimensionSystem || !id || mbdHistoryActive.value) return;
  const box = computeMbdWorldBoundsBox(dimensionSystem, id);
  if (!box) return;
  // 整体取景的 5 m 下限会让小坡度符号对焦后仍被视距规则隐藏。只缩短单条细节的取景距离。
  const record = dimensionSystem.externalRegistry.snapshot.records.find(item => item.id === id);
  const detail = record && 'lod' in record.layout && record.layout.lod?.tier === 'detail';
  fitDtxViewerToBox(viewer, box, 0, detail ? 0.35 : 5);
  dimensionSystem.notifyViewerChanged();
  requestRender();
}

function handleMbdLocationChange(): void {
  modelTargets.setLocation(window.location.search);
  lastMbdTargets = modelTargets.active.value;
  // 几何先于标注：不受 dimensionSystem 是否就绪影响。
  showRefnoLocationHandler.value?.();
  if (!dimensionSystem) return;
  void syncMbdExternalDimensions(dimensionSystem, { locationChanged: true });
}

async function initializeDimensionViewport(): Promise<void> {
  const initializationVersion = ++dimensionInitializationVersion;
  const inputCanvas = mainCanvas.value;
  const container = containerRef.value;
  if (!inputCanvas || !container) return;

  lastMeasurementScene = lastMeasurementViewport = undefined;
  dimensionSystem?.dispose();
  dimensionSystem = null;
  stopLocalDimensionAutosave();
  offDimensionReviewBinding?.();
  offDimensionReviewBinding = null;
  offDimensionSelectionBinding?.();
  offDimensionSelectionBinding = null;
  offPipeFocusBinding?.();
  offPipeFocusBinding = null;
  offDimensionHoverBinding?.();
  offDimensionHoverBinding = null;
  dimensionHoverTooltip.value = null;
  viewerContext.dimensionSystem.value = null;

  const context = getDimensionDocumentContext();
  const anchorResolver = new DtxDimensionAnchorResolver({
    loadCandidates: async (refno) => {
      const candidates = await xeokitMeasurementToolsRef.value
        ?.loadDimensionAnchorCandidates(refno) ?? [];
      return candidates.map(candidate => ({
        id: candidate.id,
        point: sceneWorldToDesignMetres(candidate.sceneWorld),
        accuracy: candidate.source === 'mesh_pick_point'
          ? 'approximate' as const
          : 'exact' as const,
        ...(candidate.direction
          ? { direction: sceneDirectionToDesign(candidate.direction) }
          : {}),
        ...(candidate.circle
          ? {
            circle: {
              center: sceneWorldToDesignMetres(candidate.circle.center),
              rim: sceneWorldToDesignMetres(candidate.circle.rim),
              normal: sceneDirectionToDesign(candidate.circle.normal),
            },
          }
          : {}),
        ...(candidate.arc
          ? {
            arc: {
              center: sceneWorldToDesignMetres(candidate.arc.center),
              rim: sceneWorldToDesignMetres(candidate.arc.rim),
              normal: sceneDirectionToDesign(candidate.arc.normal),
            },
          }
          : {}),
      }));
    },
  });
  const result = await createDimensionSystem({
    inputCanvas,
    viewer: dimensionViewerAdapter,
    journal: new LocalStorageDimensionCommandJournal(window.localStorage),
    context,
    repository: createViewerDimensionRepository(),
    snapPort: new DtxDimensionSnapPort({
      queryMeasurementCandidates: screen => (
        xeokitMeasurementToolsRef.value?.queryDimensionSnapCandidates(
          inputCanvas,
          screen,
        ) ?? []
      ),
      sceneWorldToDesignMetres,
    }),
    anchorResolver,
    requestFrame: callback => window.requestAnimationFrame(callback),
    cancelFrame: id => window.cancelAnimationFrame(id),
    ...(dimensionFrameRecorder ? { onFrame: dimensionFrameRecorder.record } : {}),
  });
  if (!result.ok) {
    (window as any).__dimensionSystemError = `${result.stage}: ${
      result.error instanceof Error ? result.error.message : String(result.error)
    }`;
    console.warn(
      '[dimension-v2] Development viewport initialization failed',
      result.stage,
      result.error,
    );
    return;
  }
  if (
    dimensionMountDisposed
    || initializationVersion !== dimensionInitializationVersion
  ) {
    result.system.dispose();
    return;
  }

  dimensionSystem = result.system;
  syncMeasurementVisibility();
  if (dimensionFrameRecorder) {
    dimensionFrameRecorder.reset();
    (window as any).__dimensionFrameStats = dimensionFrameRecorder;
  }
  void syncMbdExternalDimensions(result.system);
  result.system.pointer.setEditSessionFactory((target) => {
    if (!['label', 'dimension', 'arc', 'leader'].includes(target.part)) {
      return null;
    }
    const record = result.system.document.state.records.find(
      item => item.id === target.dimensionId,
    );
    const user = userStore.currentUser.value;
    if (
      !record
      || !user
      || !canEditUserDimension(
        { id: user.id, role: String(user.role) },
        record,
      )
    ) {
      return null;
    }
    return createPlacementEditSession({
      record,
      actor: { actorId: user.id, actorRole: String(user.role) },
      createCommandId: () => nextDimensionId('dimension-command'),
      now: Date.now,
      onPreview: preview => result.system.viewport.setPreview(preview),
      placementAt: screen => result.system.viewport.placementAtScreen(
        record,
        screen,
      ),
    });
  });
  result.system.pointer.setCommitResultHandler((outcome) => {
    if (outcome.ok) return;
    const detail = outcome.reason === 'exception'
      ? outcome.error instanceof Error
        ? outcome.error.message
        : String(outcome.error)
      : outcome.reason;
    emitToast({ message: `尺寸修改失败：${detail}`, level: 'error' });
  });
  delete (window as any).__dimensionSystemError;
  offDimensionReviewBinding =
    useReviewStore().bindDimensionDocumentSession(result.system.document);
  if (!context.taskId) bindLocalDimensionAutosave(result.system);
  // 测量草稿进行中落点优先：暂停尺寸的悬停/左键选中（E3D 心智）。
  result.system.pointer.setInteractionGate(
    () => !xeokitMeasurementToolsRef.value?.currentMeasurement.value,
  );
  result.system.pointer.setCameraDragGate(
    () => (!store.toolMode.value || store.toolMode.value === 'none') && !isModelUnitSplitCompareReady(),
  );
  // 反向选择绑定：场景中点选尺寸图形 → 选中对应 xeokit 测量记录；
  // BRAN 净距标注（external，不挂测量记录）点中 = 拾取目标构件，跟点模型本体同一套选中路径。
  const viewport = result.system.viewport;
  let marked: string[] = [];
  let markedId: string | null = null;
  let markedInfo: ExternalDimensionRecord['mbd'];
  let markedTube: string | undefined;
  function updateMbdTube(info?: ExternalDimensionRecord['mbd']) {
    const scene = compatViewerRef.value?.scene;
    const tubes = info?.tubeEndpoints ? listDtxTubeObjects() : [];
    const key = info?.tubeEndpoints ? resolveMbdTube(info, tubes)?.key : null;
    const tube = key && tubes.find(item => item.key === key);
    if (markedTube && markedTube !== key) {
      // A BRAN selection also selects its tube objects. Do not remove that selection.
      if (!scene?.selectedObjectIds.includes(markedTube.split('#')[0]!)) {
        scene?.setTubeSegmentsSelected([markedTube], false);
      }
      markedTube = undefined;
    }
    if (tube && scene && !selectionControllerRef.value?.isSelected(tube.objectId)) {
      [markedTube] = scene.setTubeSegmentsSelected([tube.key], true);
    }
  }
  function updateMbdHighlight(targets: readonly string[]) {
    const scene = compatViewerRef.value?.scene;
    if (!scene) {
      marked = [];
      return;
    }
    // 只撤销本次标注添加的选择，保留原选择及用户随后主动选中的构件。
    const desired = new Set(targets);
    const keep = new Set(getSelectionStoreRefnos());
    const removed = marked.filter(id => !desired.has(id) && !keep.has(id));
    marked = marked.filter(id => desired.has(id));
    if (removed.length) scene.setObjectsSelected(removed, false);
    const previous = new Set(scene.selectedObjectIds);
    const added = targets.filter(id => !previous.has(id));
    if (added.length) {
      scene.setObjectsSelected(added, true);
      marked = [...new Set([...marked, ...added])];
    }
    if (added.length || removed.length) requestRender();
  }
  function clearMbdHighlight() {
    if (marked.length) updateMbdHighlight([]);
    if (markedTube) updateMbdTube();
    markedInfo = undefined;
    markedId = null;
  }
  const stopMbdGeometry = watch(dtxLoaderRevision, () => {
    if (!markedId || mbdHistoryActive.value) return;
    if (markedInfo) {
      updateMbdHighlight(resolveMbdGeometry(markedInfo, compatViewerRef.value?.scene).targets);
      updateMbdTube(markedInfo);
    }
  });
  const stopMbdSelection = result.system.externalRegistry.subscribe(snapshot => {
    if (!markedId) return;
    const record = snapshot.visibleRecords.find(r => r.id === markedId);
    if (!record?.mbd || !markedInfo || record.mbd.object !== markedInfo.object || record.mbd.subject !== markedInfo.subject
      || record.mbd.input !== markedInfo.input || record.mbd.members.join(',') !== markedInfo.members.join(',')) {
      clearMbdHighlight();
      viewport.setSelection(null);
    }
  });
  const stopSelection = viewport.subscribeSelection((id) => {
    clearMbdHighlight();
    const info = id && result.system.externalRegistry.snapshot.visibleRecords.find(r => r.id === id)?.mbd;
    const scene = compatViewerRef.value?.scene;
    if (info && scene && !mbdHistoryActive.value) {
      markedId = id;
      markedInfo = info;
      const { targets, missing } = resolveMbdGeometry(info, scene);
      updateMbdHighlight(targets);
      updateMbdTube(info);
      if (missing.length) emitToast({ level: 'info', message: '关联构件未加载：' + missing.join('、') });
      requestRender();
    }
    if (!id) {
      clearanceStore.setActive(null);
    } else if (id.startsWith('clearance:')) {
      const recordId = id.slice('clearance:'.length);
      if (!recordId.endsWith(':key-points')) {
        clearanceStore.setActive(recordId);
      }
    } else {
      clearanceStore.setActive(null);
    }
    const branTargetRefno = branClearanceTargetRefno(id);
    if (branTargetRefno) {
      const compat = compatViewerRef.value;
      if (compat) {
        const prev = compat.scene.selectedObjectIds;
        if (prev.length > 0) {
          compat.scene.setObjectsSelected(prev, false);
        }
        spatialComputeStore.suppressAutoFollowOnce(branTargetRefno);
        selectionStore.setSelectedRefno(branTargetRefno);
        compat.scene.ensureRefnos([branTargetRefno]);
        compat.scene.setObjectsSelected([branTargetRefno], true);
        requestRender();
      }
    }
    xeokitMeasurementToolsRef.value?.handleDimensionSelectionChange(id);
  });
  let tintedScene: DtxCompatViewer['scene'] | undefined;
  let tintKey = '';
  let lastPipe: string | null = null;
  let hintTimer: ReturnType<typeof setTimeout> | undefined;
  const clearPipeHint = () => {
    clearTimeout(hintTimer);
    pipeFocusHint.value = '';
  };
  const syncPipeFocus = () => {
    const scene = compatViewerRef.value?.scene;
    const focus = result.system.viewport.getPipeFocus();
    const registry = result.system.externalRegistry;
    const hovered = result.system.viewport.getHover();
    const row = hovered ? registry.visibleRecord(hovered) : undefined;
    const preview = row?.source === 'mbd' && row.pipeNodes?.length && row.mbdSubjectRefno
      && registry.snapshot.pipeSubjects.has(row.mbdSubjectRefno) ? row : undefined;
    const subject = preview?.mbdSubjectRefno ?? focus?.subject ?? null;
    const selected = preview?.id ?? focus?.selected;
    const nodes = selected ? registry.visibleRecord(selected)?.pipeNodes ?? [] : undefined;
    const layer = dtxLayerRef.value;
    const key = [subject, selected, layer?.objectCount, layer?.visibilityRevision, nodes?.join(',')].join('|');
    if (scene === tintedScene && tintKey === key) return;
    if (scene !== tintedScene) tintedScene?.setPipeFocus(null);
    tintKey = key;
    tintedScene = scene;
    if (!scene || !subject) {
      lastPipe = null;
      clearPipeHint();
      scene?.setPipeFocus(null);
      return;
    }
    const snapshot = registry.snapshot;
    const members = new Set<string>();
    const other = new Set<string>(snapshot.pipeSubjects);
    for (const record of snapshot.visibleRecords) {
      if (record.source !== 'mbd' || !record.mbdSubjectRefno || !snapshot.pipeSubjects.has(record.mbdSubjectRefno)) continue;
      for (const node of record.pipeNodes ?? []) {
        if (record.mbdSubjectRefno === subject) members.add(node);
        other.add(node);
      }
    }
    const highlighted = scene.setPipeFocus(subject, [...other], nodes, [...members]);
    if ((lastPipe && lastPipe !== subject) || (!highlighted && lastPipe !== subject)) {
      clearPipeHint();
      pipeFocusHint.value = subject;
      hintTimer = setTimeout(clearPipeHint, 1800);
    }
    lastPipe = subject;
  };
  const stopFocus = result.system.viewport.subscribeLayouts(syncPipeFocus);
  const stopPipePreview = result.system.viewport.subscribeHover(syncPipeFocus);
  const stopRegistry = result.system.externalRegistry.subscribe(() => {
    tintKey = '';
    result.system.pointer.clearHover();
  });
  offPipeFocusBinding = () => {
    clearPipeHint();
    stopFocus();
    stopPipePreview();
    stopRegistry();
    tintedScene?.setPipeFocus(null);
  };
  offDimensionSelectionBinding = () => {
    stopMbdGeometry();
    stopMbdSelection();
    stopSelection();
    clearMbdHighlight();
  };
  const hoverViewport = result.system.viewport;
  const stopHover = hoverViewport.subscribeHover(updateDimensionHoverTooltip);
  // 同一尺寸重测后 ID 不变，等新布局就绪再读取标签。移开鼠标后不要重开提示。
  const stopHoverLayout = hoverViewport.subscribeLayouts(() => {
    if (dimensionHoverTooltip.value) updateDimensionHoverTooltip(hoverViewport.getHover());
  });
  offDimensionHoverBinding = () => {
    stopHover();
    stopHoverLayout();
  };
  viewerContext.dimensionSystem.value = result.system;
  result.system.notifyViewerChanged();
  syncBranClearanceDimensions();
}

const measurementContextMenu = ref<{ x: number; y: number; id: string } | null>(null);
const measurementContextMenuRecord = computed(() => {
  const state = measurementContextMenu.value;
  if (!state) return null;
  return store.allXeokitMeasurements.value.find((item) => item.id === state.id) ?? null;
});

function closeMeasurementContextMenu(): void {
  measurementContextMenu.value = null;
}

/** 构件右键菜单（plant-ui 视口右键「查看所属房间」对应入口）：GPU 拾取命中构件才弹。 */
const objectContextMenu = ref<{ x: number; y: number; refno: string } | null>(null);

function closeObjectContextMenu(): void {
  objectContextMenu.value = null;
}

function openSceneObjectContextMenu(ev: PointerEvent, canvas: HTMLCanvasElement, container: HTMLElement): void {
  const sel = selectionControllerRef.value;
  if (!sel) return;
  const rect = canvas.getBoundingClientRect();
  const pos = new Vector2(ev.clientX - rect.left, ev.clientY - rect.top);
  const hit = sel.pick(pos);
  const compat = compatViewerRef.value;
  const resolvedObjectId = hit
    ? resolvePickThroughCivilHit({
      primaryHit: hit,
      isCivilTranslucentObject: (objectId) => Boolean(compat?.scene.isCivilTranslucentObject(objectId)),
      queryRayHits: () => sel.pickPoints(pos),
    })
    : null;
  const refno = resolvedObjectId ? parseRefnoFromObjectId(resolvedObjectId) : null;
  if (!refno) return;
  closeMeasurementContextMenu();
  const containerRect = container.getBoundingClientRect();
  objectContextMenu.value = {
    x: Math.min(ev.clientX - containerRect.left, Math.max(0, containerRect.width - 180)),
    y: Math.min(ev.clientY - containerRect.top, Math.max(0, containerRect.height - 120)),
    refno,
  };
}

function onObjectMenuViewRooms(): void {
  const refno = objectContextMenu.value?.refno ?? null;
  closeObjectContextMenu();
  if (!refno) return;
  selectionStore.setSelectedRefno(refno);
  openRoomInfo(refno);
}

function onObjectMenuViewProperties(): void {
  const refno = objectContextMenu.value?.refno ?? null;
  closeObjectContextMenu();
  if (!refno) return;
  selectionStore.setSelectedRefno(refno);
  ensurePanelAndActivate('properties');
}

/** 右键测量尺寸图形（dimension hitTest）打开菜单；否则构件右键弹「关联房间 / 属性」。 */
function openViewerContextMenuAt(ev: PointerEvent): void {
  const system = viewerContext.dimensionSystem.value;
  const canvas = mainCanvas.value;
  const container = containerRef.value;
  if (!canvas || !container) return;
  if (isModelUnitSplitCompareReady()) return;
  if (!system) {
    openSceneObjectContextMenu(ev, canvas, container);
    return;
  }

  const rect = canvas.getBoundingClientRect();
  system.viewport.flushProjection();
  const hit = system.viewport.hitTest(
    [ev.clientX - rect.left, ev.clientY - rect.top],
    8,
  );
  const dimensionId = hit?.dimensionId ?? null;
  if (!dimensionId?.startsWith(DIMENSION_XEOKIT_PREFIX)) {
    openSceneObjectContextMenu(ev, canvas, container);
    return;
  }
  const measurementId = xeokitMeasurementToolsRef.value
    ?.resolveMeasurementIdFromDimensionId(dimensionId) ?? null;
  if (!measurementId) return;

  closeObjectContextMenu();
  system.viewport.setSelection(dimensionId);
  const containerRect = container.getBoundingClientRect();
  measurementContextMenu.value = {
    x: Math.min(ev.clientX - containerRect.left, Math.max(0, containerRect.width - 240)),
    y: Math.min(ev.clientY - containerRect.top, Math.max(0, containerRect.height - 340)),
    id: measurementId,
  };
  requestRender();
}

async function copyMeasurementText(text: string | null, successMessage: string): Promise<void> {
  if (!text) {
    emitToast({ message: '当前测量缺少可复制的数据', level: 'warning' });
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    emitToast({ message: successMessage, level: 'success' });
  } catch {
    emitToast({ message: '复制失败：浏览器未授权剪贴板访问', level: 'error' });
  }
}

const measurementAxisKey = computed(() => {
  const record = measurementContextMenuRecord.value;
  return record?.kind === 'distance' && record.shortest ? 'shortestShowAxisBreakdown' : 'distanceShowAxisBreakdown';
});

function onMeasurementMenuToggleAxis(): void {
  const key = measurementAxisKey.value;
  measurementStyle.updateStyle({ [key]: !measurementStyle.state[key] });
}

const usesDistanceUnit = computed(() =>
  measurementContextMenuRecord.value?.kind === 'distance' && measurementStyle.state.measurementUnits.unitSystem === 'metric',
);
const measurementMenuUnit = computed(() => usesDistanceUnit.value
  ? UNIT_SHORT_LABELS[measurementDistanceFormat.value.units]
  : unitSettings.displayUnit.value,
);

function onMeasurementMenuChangeUnit(unit: LengthUnit): void {
  if (usesDistanceUnit.value) {
    measurementStyle.updateMeasurementUnits({ displayUnit: GLOBAL_UNIT_TO_FORMAT_UNITS[unit] });
  } else {
    unitSettings.setDisplayUnit(unit);
  }
}

function onMeasurementMenuCopyValue(): void {
  const record = measurementContextMenuRecord.value;
  if (!record) return;
  void copyMeasurementText(
    record.kind === 'angle'
      ? angleMeasurementText(record, measurementStyle.state.measurementAngleUnits)
      : buildMeasurementValueText(
        record, unitSettings.displayUnit.value, unitSettings.precision.value,
        measurementReferenceFrame.resolvedFrame.value, measurementStyle.state.measurementAngleUnits,
        measurementDistanceFormat.value,
      ),
    '测量值已复制',
  );
  closeMeasurementContextMenu();
}

function onMeasurementMenuCopyComponents(): void {
  const record = measurementContextMenuRecord.value;
  if (!record) return;
  void copyMeasurementText(
    buildMeasurementComponentsText(
      record, unitSettings.displayUnit.value, unitSettings.precision.value,
      measurementReferenceFrame.resolvedFrame.value, measurementDistanceFormat.value,
    ),
    '测量分量已复制',
  );
  closeMeasurementContextMenu();
}

function onMeasurementMenuRepeat(): void {
  const repeated = xeokitMeasurementToolsRef.value?.repeatLastDistanceMeasurement() ?? false;
  if (!repeated) {
    emitToast({
      message: '无法继续测量：请先进入距离测量模式，且当前没有进行中的草稿',
      level: 'warning',
    });
  }
  closeMeasurementContextMenu();
  requestRender();
}

function onMeasurementMenuLocate(): void {
  const record = measurementContextMenuRecord.value;
  if (record) xeokitMeasurementToolsRef.value?.flyToMeasurement(record.id);
  closeMeasurementContextMenu();
}

function onMeasurementMenuToggleVisible(): void {
  const record = measurementContextMenuRecord.value;
  if (record) {
    xeokitMeasurementToolsRef.value?.setMeasurementVisible(record.id, !record.visible);
  }
  closeMeasurementContextMenu();
}

function onMeasurementMenuRemove(): void {
  const record = measurementContextMenuRecord.value;
  if (record) xeokitMeasurementToolsRef.value?.removeMeasurement(record.id);
  closeMeasurementContextMenu();
}

watch(
  () => [
    reviewStore.currentTask.value?.id ?? null,
    reviewStore.currentTask.value?.formId ?? null,
  ],
  () => {
    void initializeDimensionViewport();
  },
  { flush: 'post' },
);

/**
 * 处理容器尺寸变化：同步渲染方案
 * 在 setSize 后立即渲染一帧，消除黑屏闪烁
 */
function handleResize() {
  const el = containerRef.value;
  const dtxViewer = dtxViewerRef.value;
  if (!el || !dtxViewer) return;

  const rect = el.getBoundingClientRect();
  dtxViewer.setSize(rect.width, rect.height);
  sglPipelineRef.value?.setSize(rect.width, rect.height);
  selectionControllerRef.value?.resize(rect.width, rect.height);
  dimensionSystem?.notifyViewerChanged();

  // 更新三维标注系统的分辨率（LineMaterial 需要）
  annotationSystemRef.value?.setResolution(rect.width, rect.height);
  // 更新 overlay 标注分辨率（LineMaterial + CSS2DRenderer 需要）
  // 更新全局工程边线分辨率（LineMaterial 需要）
  globalEdgeOverlayRef.value?.setResolution(rect.width, rect.height);

  // 立即同步渲染一帧，避免黑屏闪烁
  renderFrameImmediate();
}

/**
 * 立即渲染一帧（同步执行，用于 resize 后防闪烁）
 */
function renderFrameImmediate() {
  const dtxViewer = dtxViewerRef.value;
  const dtxLayer = dtxLayerRef.value;
  if (!dtxViewer || !dtxLayer) return;
  // 同步出帧插在 rAF 链中间：下一帧的出帧间隔不再代表上一帧的耗时
  lastFrameTiming = null;
  renderedFrameCount += 1;
  // resize 改了 aspect/projectionMatrix，只同步投影基线，避免下一次静止出帧误判为拖动（#102）
  syncDragProjectionBaseline(dtxViewer);

  const splitCompareReady = isModelUnitSplitCompareReady();
  compatViewerRef.value?.scene.setCivilTranslucencyOverlayVisible(!splitCompareReady);
  cadGridRef.value?.update(dtxViewer.controls.target);
  ensureLayerAttached();
  dtxLayer.update(dtxViewer.camera);
  updateShowDbnumExtraLayers(dtxViewer);

  // resize 会改变 aspect/projectionMatrix，需更新视锥裁剪与 LOD（避免“旧裁剪状态”）
  dtxViewer.camera.updateMatrixWorld();
  viewCullControllerRef.value?.update(dtxViewer.camera, viewportCssHeight());
  requestRender();

  // 更新动态 pivot 控制器
  pivotControllerRef.value?.update();

  syncMeasurementVisibility();
  compatViewerRef.value?.scene.syncCivilTranslucencyOnVisibilityChange();
  syncGlobalEdgeOverlay();

  const annotationSystem = annotationSystemRef.value;
  annotationSystem?.update(dtxViewer.camera);

  // 与 renderFrame 同序：工具层几何先按本帧相机 / 新尺寸重建，再渲染，标签与线条首帧就不错位
  if (!splitCompareReady) {
    dtxViewer.camera.updateMatrixWorld();
    toolsRef.value?.updateOverlayPositions();
  }

  const selection = selectionControllerRef.value;
  if (renderModelUnitCompareScene(dtxViewer, selection)) {
    // 分屏共享同一场景和相机；版本层显隐由两个 viewport 的 render pass 控制。
  } else if (selection?.hasOutline() && !useSglLookRenderPath()) {
    selection.renderOutline();
    renderDimensionOverlay(dtxViewer);
  } else {
    renderMainScene(dtxViewer);
    renderDimensionOverlay(dtxViewer);
  }

  try {
    dtxViewer.gizmo?.render();
  } catch {
    // ignore
  }

  if (!splitCompareReady) {
    ptsetVisRef.value?.updateLabelPositions();
    xeokitMeasurementToolsRef.value?.updateMarkerScales?.();
    annotationSystem?.renderLabels(dtxViewer.scene, dtxViewer.camera);
  }
}

function scheduleFrame() {
  if (rafId !== null) return;
  rafId = window.requestAnimationFrame(() => {
    rafId = null;
    renderFrame();
  });
}

function requestRender() {
  needsRender = true;
  scheduleFrame();
}

/**
 * 每帧出画前定这一帧的降画质档位，返回 true 表示本帧刚恢复全画质、必须出画。
 *
 * 「相机在动」要和上一次走到这里时的位姿比：拖动、滚轮、flyTo 都在帧外改相机，
 * renderFrame 自己的 controls.update() 只看得见阻尼那一段。
 * 位移按视距归一后和 DRAG_MOTION_EPS 比，不用 CAMERA_EPS_SQ：阻尼是指数衰减，
 * 松手后约 3 秒位移平方才落到 1e-12 以下，那样宽限期会被看不见的尾巴一直续着。
 *
 * 档位由实测帧耗时驱动（见 `stepDragDowngrade`）：样本是**上一帧**的耗时（`frameSampleMs`：
 * CPU 耗时与出帧间隔取大），所以相机刚动起来的第一帧仍按起步档出画，下一帧才可能升档。
 * 按需出帧时停下之后未必还有下一帧（视图立方体、定位构件这类一步到位的相机变化，或按住不动后松手），
 * 状态机看不到「已停」就会停在降画质那一帧上，所以交互期间一直挂着定时器，到点补一帧让它重新判断。
 */
function syncDragProjectionBaseline(viewer: DtxViewer): void {
  dragPoseTracker.syncProjection(viewer.camera.projectionMatrix.elements);
}

function syncDragPoseBaseline(viewer: DtxViewer): void {
  if (orbitControlsHeld || gizmoHeld) {
    syncDragProjectionBaseline(viewer);
    return;
  }
  dragPoseTracker.sync({
    position: viewer.camera.position,
    target: viewer.controls.target,
    projectionElements: viewer.camera.projectionMatrix.elements,
  });
}

function updateDragDowngrade(viewer: DtxViewer, frameStart: number): boolean {
  // 首帧没有上一次位姿可比，不算在动（否则一打开就先出 200ms 降画质）；
  // 非交互的裁剪面调整、加载 auto-fit、窗口 resize 已提前同步进基线，不会误触发降级（#102）
  const moved = dragPoseTracker.consumeMoved({
    position: viewer.camera.position,
    target: viewer.controls.target,
    projectionElements: viewer.camera.projectionMatrix.elements,
  }, DRAG_MOTION_EPS);

  const now = performance.now();
  const timing = lastFrameTiming;
  lastFrameTiming = null;
  const frameMs = frameSampleMs(timing, frameStart, frameMetric === 'interval');
  // 不走 SGL 管线时档位只用于小构件裁剪；两者都关就整体停摆
  const sglActive = useSglLookRenderPath();
  const pipelineActive = sglActive || cullDragEnabled();
  const wasInGesture = dragDowngradeState.inGesture;
  const step = stepDragDowngrade(dragDowngradeState, {
    enabled: dragDowngradeEnabled,
    pipelineActive,
    held: orbitControlsHeld || gizmoHeld,
    cameraMoving: moved,
    frameMs,
    // 非 E3D 样式没有别的效果可关，相机一动就裁小构件
    floorLevel: sglActive ? 0 : 1,
    refreshMs: displayRefreshMs,
    now,
  }, dragDowngradeOptions);
  dragDowngradeState = step.state;
  dragDowngradeLevel = step.level;
  // 每帧下发（就是赋一个数，成本可忽略）；管线晚建时也不会漏掉当前档位
  sglPipelineRef.value?.setDowngradeLevel(step.level);
  if (isDev) {
    (window as any).__dtxDowngrade = {
      level: step.level,
      p90: step.p90,
      samples: step.state.budget.count,
      flips: step.state.flips,
      warmLevel: step.state.warmLevel,
      sampleMs: frameMs,
      cpuMs: timing?.cpuMs ?? null,
      intervalMs: timing?.scheduledNext ? frameStart - timing.start : null,
      refreshMs: displayRefreshMs,
      metric: frameMetric,
      moved,
      held: orbitControlsHeld || gizmoHeld,
      pipelineActive,
      enabled: dragDowngradeEnabled,
      options: dragDowngradeOptions,
    };
  }
  const cullRestored = updateCullDrag(dragDowngradeLevel);
  const wakeAt = step.restoreAt
    ?? (step.state.inGesture ? step.state.lastActiveAt + dragDowngradeOptions.graceMs : null);
  if (wakeAt === null) {
    clearDragDowngradeTimer();
  } else if (dragDowngradeTimer === null) {
    dragDowngradeTimer = setTimeout(() => {
      dragDowngradeTimer = null;
      // 只要一帧重新判断：真恢复时 restored 为真会自己出画，仍在交互（按住不动）就不重画
      scheduleFrame();
    }, Math.max(0, wakeAt - performance.now()) + 1);
  }
  if (wasInGesture && !step.state.inGesture) scheduleRefreshProbe(500);
  return step.restored || cullRestored;
}

/**
 * 视口空闲时量一次显示器刷新周期（见 `probeRefreshMs`），结果参与降档预算；量到后 30 秒内不再量。
 * 探测期间出了帧就作废，等下一次交互结束再试。
 */
function scheduleRefreshProbe(delayMs: number): void {
  if (refreshProbeTimer !== null) return;
  if (performance.now() - lastRefreshProbeAt < REFRESH_PROBE_INTERVAL_MS) return;
  refreshProbeTimer = setTimeout(() => {
    const renderedAtStart = renderedFrameCount;
    void probeRefreshMs(callback => window.requestAnimationFrame(callback), {
      busy: () => renderedFrameCount !== renderedAtStart,
    }).then((ms) => {
      refreshProbeTimer = null;
      if (ms === null) return;
      displayRefreshMs = ms;
      lastRefreshProbeAt = performance.now();
    });
  }, delayMs);
}

/** 小构件裁剪是否可用（`?dtx_cull_drag_px=` 且 > 0） */
function cullDragEnabled(): boolean {
  const ctl = viewCullControllerRef.value;
  if (!ctl) return false;
  const options = ctl.getOptions();
  return options.enabled && options.dragMinPx > 0;
}

/**
 * 拖动中跳过屏幕上很小的构件（所有样式都生效）：读同一份档位，`level >= 1` 就裁；
 * 档位回到 0 时恢复，恢复那一帧返回 true 让宿主补画，静止帧完整显示。
 */
function updateCullDrag(level: SglDowngradeLevel): boolean {
  const ctl = viewCullControllerRef.value;
  if (!ctl) return false;
  const dragging = level >= 1 && cullDragEnabled();
  ctl.setDragging(dragging);
  const restored = cullDragApplied && !dragging;
  cullDragApplied = dragging;
  return restored;
}

function clearDragDowngradeTimer(): void {
  if (dragDowngradeTimer !== null) {
    clearTimeout(dragDowngradeTimer);
    dragDowngradeTimer = null;
  }
}

function viewportCssHeight(): number {
  return containerRef.value?.getBoundingClientRect().height ?? 0;
}

function renderFrame() {
  if (isRendering) return;
  isRendering = true;
  // 帧耗时打点：从进入函数到本帧画完（finally 之前）。早退的帧不写样本
  const frameStart = performance.now();
  try {
    const dtxViewer = dtxViewerRef.value;
    const dtxLayer = dtxLayerRef.value;
    if (!dtxViewer || !dtxLayer) return;

    // flyTo 和鼠标交互可能在两次 renderFrame 之间更新相机。
    // 以实际绘制的上一帧为基准，否则尺寸文字已移动，命中区仍留在旧投影上。
    if (!hasLastProjMatrix) {
      lastCameraPos.copy(dtxViewer.camera.position);
      lastCameraTarget.copy(dtxViewer.controls.target);
      tmpProjMatrix.copy(dtxViewer.camera.projectionMatrix);
      hasLastProjMatrix = true;
    }
    dtxViewer.controls.update();
    const poseChanged = lastCameraPos.distanceToSquared(dtxViewer.camera.position) > CAMERA_EPS_SQ
      || lastCameraTarget.distanceToSquared(dtxViewer.controls.target) > CAMERA_EPS_SQ;
    if (poseChanged) {
      lastCameraPos.copy(dtxViewer.camera.position);
      lastCameraTarget.copy(dtxViewer.controls.target);
      // 推进/缩放改变相机距离时按需收缩 near，并同步拖拽投影基线避免静帧误触发降级（#191 / #102）
      if (dtxViewer.syncDynamicNearPlane(sceneBaseNearM)) {
        syncDragProjectionBaseline(dtxViewer);
        tmpProjMatrix.copy(dtxViewer.camera.projectionMatrix);
      }
    }
    const projChanged = !tmpProjMatrix.equals(dtxViewer.camera.projectionMatrix);
    const cameraChanged = poseChanged || projChanged;
    if (projChanged) tmpProjMatrix.copy(dtxViewer.camera.projectionMatrix);

    const qualityRestored = updateDragDowngrade(dtxViewer, frameStart);
    // 这一帧不画：不留出帧记录，下一帧按当前档位继续判断
    if (!needsRender && !cameraChanged && !continuousRender && !qualityRestored) return;

    const splitCompareReady = isModelUnitSplitCompareReady();
    compatViewerRef.value?.scene.setCivilTranslucencyOverlayVisible(!splitCompareReady);
    // CAD Grid（跟随 target 进行 snapping，模拟“无限地面网格”）
    cadGridRef.value?.update(dtxViewer.controls.target);

    ensureLayerAttached();
    dtxLayer.update(dtxViewer.camera);
    updateShowDbnumExtraLayers(dtxViewer);
    // 选段每帧都要按本帧相机 / 可见性 / 拖动阈值下发（层内有缓存，输入没变时只比一次矩阵）
    dtxViewer.camera.updateMatrixWorld();
    viewCullControllerRef.value?.update(dtxViewer.camera, viewportCssHeight());
    if (cameraChanged) {
      dimensionSystem?.notifyViewerChanged();
    }

    syncMeasurementVisibility();
    compatViewerRef.value?.scene.syncCivilTranslucencyOnVisibilityChange();
    syncGlobalEdgeOverlay();

    const annotationSystem = annotationSystemRef.value;
    annotationSystem?.update(dtxViewer.camera);

    if (!splitCompareReady) {
      // 工具层几何（云线轮廓 / 引线 / 盒边）要在本帧渲染**之前**按本帧相机重建：
      // 云线轮廓是贴在 ndcZ = 0（离相机约一个 near 距离）的 billboard 折线，若先渲染再更新，
      // 相机运动中每一帧画的都是上一帧相机前面那一小片，早已落到本帧近平面之外——轮廓在拖动期间整段消失、
      // 停下才出现。controls.update() 只改 position / quaternion，先把 matrixWorld / matrixWorldInverse 算出来再投影。
      dtxViewer.camera.updateMatrixWorld();
      toolsRef.value?.updateOverlayPositions();
    }

    const selection = selectionControllerRef.value;
    if (renderModelUnitCompareScene(dtxViewer, selection)) {
      // 分屏共享同一场景和相机；版本层显隐由两个 viewport 的 render pass 控制。
    } else if (selection?.hasOutline() && !useSglLookRenderPath()) {
      selection.renderOutline();
      renderDimensionOverlay(dtxViewer);
    } else {
      renderMainScene(dtxViewer);
      renderDimensionOverlay(dtxViewer);
    }

    // ViewportGizmo 需要在主场景渲染后再渲染（会改 viewport/scissor）
    try {
      dtxViewer.gizmo?.render();
    } catch {
      // ignore
    }

    if (!splitCompareReady) {
      ptsetVisRef.value?.updateLabelPositions();
      xeokitMeasurementToolsRef.value?.updateMarkerScales?.();

      // 三维标注系统更新
      annotationSystem?.renderLabels(dtxViewer.scene, dtxViewer.camera);
    }

    needsRender = false;

    if (continuousRender || cameraChanged || needsRender) {
      scheduleFrame();
    }

    // 真正画完这一帧才留出帧记录（早退分支在上面已 return，不计入）；
    // 只有画完时已经排上了下一帧，下一帧的出帧间隔才代表这一帧的耗时
    renderedFrameCount += 1;
    lastFrameTiming = {
      start: frameStart,
      cpuMs: performance.now() - frameStart,
      scheduledNext: rafId !== null,
    };
  } finally {
    isRendering = false;
  }
}

function openSpatialQueryDrawer(mode: 'range' | 'distance' = 'distance', options?: { useSelection?: boolean; autoSubmit?: boolean }): void {
  spatialQueryStore.setMode(mode);
  spatialQueryOpen.value = true;
  toolbarSettingsOpen.value = false;

  if (mode === 'range' && options?.useSelection) {
    spatialQueryStore.applyCurrentSelection();
  }

  if (options?.autoSubmit) {
    void spatialQueryStore.submitQuery(1);
  }
}

function onToolbarSpatialQueryClick(): void {
  openSpatialQueryDrawer(spatialQueryStore.draft.mode);
}

function toggleToolbarSettings(): void {
  measureMenuOpen.value = false;
  toolbarSettingsOpen.value = !toolbarSettingsOpen.value;
  if (toolbarSettingsOpen.value) {
    spatialQueryOpen.value = false;
    pipeDistDrawerOpen.value = false;
  }
}

function handleOpenSpatialQueryEvent(event: Event): void {
  const detail = (event as CustomEvent<{ mode?: 'range' | 'distance'; useSelection?: boolean; autoSubmit?: boolean }>).detail;
  openSpatialQueryDrawer(detail?.mode ?? 'distance', {
    useSelection: detail?.useSelection,
    autoSubmit: detail?.autoSubmit,
  });
}

function handleOpenModelGenerationEvent(): void {
  modelGenerationOpen.value = true;
  toolbarSettingsOpen.value = false;
}

function handleOpenProjectRedeployEvent(): void {
  projectRedeployOpen.value = true;
  toolbarSettingsOpen.value = false;
}

function handleOpenProjectSettingsEvent(): void {
  projectSettingsOpen.value = true;
  toolbarSettingsOpen.value = false;
}

/**
 * 「取最新」（GETWORK，2026-11-12）：查看器把三维场景登记给它——重载、撤下都走查看器这一份显示流程；
 * 顺带登记「取最新之后重取 MBD 标注」。卸载时两个都撤。
 */
let offGetWorkScene: (() => void) | null = null;
let offGetWorkMbd: (() => void) | null = null;
let offGetWorkAnnotations: (() => void) | null = null;
let offGetWorkMeasurements: (() => void) | null = null;

function registerSceneForGetWork(): void {
  offGetWorkScene?.();
  offGetWorkMbd?.();
  offGetWorkAnnotations?.();
  offGetWorkMeasurements?.();
  offGetWorkScene = registerGetWorkScene({
    // 取最新发起的重载：不生成、不飞相机；每个节点各自的装载提示不弹（`quiet`），取最新做完自己说一句。
    // 记录查空时先确认后端是真的没有它的几何了（不是没有它的模型）才撤——这一道所有的重载都过，不用另说
    reload: async (refno) => (
      await modelGenerationRef.value?.showModelByRefno(refno, { refresh: true, flyTo: false, quiet: true })
    ) === true,
    withdraw: (refno, dbnum) => {
      const withdrawn = modelGenerationRef.value?.withdrawRemovedRoot(refno, dbnum) ?? 0;
      requestRender();
      return withdrawn;
    },
    loadedRefnos: (refno, dbnum) => modelGenerationRef.value?.loadedRefnosOf(refno, dbnum) ?? null,
    rootInScene: (refno, dbnum) => modelGenerationRef.value?.isRootInScene(refno, dbnum) ?? false,
  });
  offGetWorkMbd = registerGetWorkDerived({
    name: 'MBD 标注',
    // #142：取最新后按最新库水位增量重取受影响的 MBD 标注，撤下已删对象并核对模型会话号
    run: async () => {
      if (dimensionSystem) {
        if (!await modelTargets.refresh() || !dimensionSystem || dimensionMountDisposed) return;
        lastMbdTargets = modelTargets.active.value;
        await syncMbdExternalDimensions(dimensionSystem, {
          latestRefresh: readGetWorkMbdRefresh(),
        });
      }
    },
  });
  const annotationBindingResolve = useAnnotationBindingResolve();
  offGetWorkAnnotations = registerGetWorkDerived({
    name: '校审批注绑定',
    // #158：模型重载/撤下前记录已装绑定构件，完成后重新解析留存构件绑定并将撤下/已删构件标为失效保留
    beforeModels: () => {
      annotationBindingResolve.captureBeforeGetWork();
    },
    run: async () => {
      await annotationBindingResolve.reconcileAfterGetWork({
        probeNodeGone: probeGetWorkNodeGone,
      });
      requestRender();
    },
  });
  const getWorkMeasurementSync = useGetWorkMeasurementSync();
  offGetWorkMeasurements = registerGetWorkDerived({
    name: '测量与净距',
    // #159：模型重载/撤下前后比对构件实例指纹，把命中位移或撤下的测量与净距标为过期（未变构件不误标）
    beforeModels: () => {
      getWorkMeasurementSync.captureBeforeGetWork({
        getGlobalMatrix: () => dtxLayerRef.value?.getGlobalModelMatrix().elements.slice() ?? null,
      });
    },
    run: async () => {
      await getWorkMeasurementSync.reconcileAfterGetWork({
        probeNodeGone: probeGetWorkNodeGone,
        getGlobalMatrix: () => dtxLayerRef.value?.getGlobalModelMatrix().elements.slice() ?? null,
      });
      if (dimensionSystem) {
        try {
          await dimensionSystem.refreshAnchors();
        } catch (error) {
          console.warn('[dimension-v2] getwork anchor refresh failed', error);
        }
      }
      requestRender();
    },
  });
}

function unregisterSceneForGetWork(): void {
  offGetWorkScene?.();
  offGetWorkScene = null;
  offGetWorkMbd?.();
  offGetWorkMbd = null;
  offGetWorkAnnotations?.();
  offGetWorkAnnotations = null;
  offGetWorkMeasurements?.();
  offGetWorkMeasurements = null;
  // 场景没了：整库显示 / 地址栏直装登记的那些也撤掉
  resetGetWorkRegistry();
}

/** 重新部署完成后把场景里已装的根按最新记录重装一遍（与「数据已更新 → 重载」同一条 showModelByRefnos 路）。 */
function reloadLoadedModelsAfterRedeploy(): void {
  const refnos = modelGenerationRef.value?.listLoadedRoots() ?? [];
  if (refnos.length === 0) return;
  window.dispatchEvent(new CustomEvent('showModelByRefnos', { detail: { refnos, refreshModel: true, flyTo: false } }));
}

onMounted(async () => {
  const canvas = mainCanvas.value;
  const container = containerRef.value;
  if (!canvas || !container) return;

  offViewerRightClickMenu?.();
  offViewerRightClickMenu = bindViewerRightClickMenu({
    canvas,
    onContextMenuClick: openViewerContextMenuAt,
  });

  initError.value = null;
  needsRender = true;
  attachedToScene = false;
  shaderPrecompiled = false;
  continuousRender = false;
  dimensionMountDisposed = false;
  annotationVectorTextRebuildCount = 0;
  demoMode = 'none';
  demoPrimitiveCount = 1000;
  cadGridEnabled = true;
  cameraViewMode.value = 'cad_weak';
  globalEdgeEnabled.value = false;
  globalEdgeThresholdAngle.value = 20;
  focusTransparencyEnabled.value = false;
  focusDimOpacityPercent.value = 20;
  civilGlobalTranslucentEnabled.value = DEFAULT_CIVIL_TRANSLUCENCY_CONFIG.globalEnabled;
  civilSelectedTranslucentEnabled.value = DEFAULT_CIVIL_TRANSLUCENCY_CONFIG.selectedEnabled;
  civilTranslucentOpacityPercent.value = Math.round(DEFAULT_CIVIL_TRANSLUCENCY_CONFIG.opacity * 100);
  lastGlobalEdgeCivilRevision = -1;
  let globalEdgeUserSet = false;
  // E3D 外观状态在 renderLookStore（模块级，跨面板重挂保留），这里只重读一次落盘值，URL 覆盖在下面
  renderLookStore.hydrateFromStorage();
  sglLookInitDone = false;
  sglLookDisposed = false;
  // URL ?dtx_look= 显式覆盖时，初始化不让绘制样式接管 SGL 开关（尊重 URL）
  let sglLookUrlOverride = false;
  try {
    // DEV: localStorage.setItem('dtx_continuous_render','1') 可打开持续渲染（用于 profile）
    continuousRender =
            isDev && localStorage.getItem('dtx_continuous_render') === '1';

    const q = new URLSearchParams(window.location.search);
    dragDowngradeEnabled = isDragDowngradeEnabled(q, localStorage.getItem('dtx_drag_downgrade'));
    dragDowngradeOptions = readDragDowngradeOptions(q, (key) => localStorage.getItem(key));
    frameMetric = readFrameMetric(q, (key) => localStorage.getItem(key));
    // 等首屏和加载带来的连续出帧安静下来再量；量不到就按预算走，交互结束后再试
    scheduleRefreshProbe(1500);
    const demo = String(
      q.get('dtx_demo') || localStorage.getItem('dtx_demo') || '',
    ).toLowerCase();
    if (demo === 'primitives') {
      demoMode = 'primitives';
      const cntRaw =
                q.get('dtx_demo_count') ||
                localStorage.getItem('dtx_demo_count') ||
                '1000';
      const cnt = Number(cntRaw);
      if (Number.isFinite(cnt) && cnt > 0) {
        demoPrimitiveCount = Math.floor(cnt);
      }
    }

    const gridRaw = q.get('dtx_grid') || localStorage.getItem('dtx_grid');
    if (gridRaw !== null && gridRaw !== undefined) {
      cadGridEnabled = String(gridRaw).trim() !== '0';
    }

    const cameraModeRaw =
            q.get('dtx_camera_mode') || localStorage.getItem('dtx_camera_mode');
    if (
      cameraModeRaw === 'cad_weak' ||
            cameraModeRaw === 'cad_flat' ||
            cameraModeRaw === 'normal'
    ) {
      cameraViewMode.value = cameraModeRaw;
    }

    const globalEdgesRaw =
            q.get('dtx_global_edges') || localStorage.getItem('dtx_global_edges');
    if (globalEdgesRaw !== null && globalEdgesRaw !== undefined) {
      globalEdgeEnabled.value = String(globalEdgesRaw).trim() !== '0';
      globalEdgeUserSet = true;
    }

    const edgeAngleRaw =
            q.get('dtx_edge_angle') || localStorage.getItem('dtx_edge_angle');
    if (edgeAngleRaw !== null && edgeAngleRaw !== undefined) {
      globalEdgeThresholdAngle.value = clampGlobalEdgeThresholdAngle(
        Number(edgeAngleRaw),
      );
      globalEdgeUserSet = true;
    }

    const focusTransparencyRaw =
            q.get('dtx_focus_transparency') || localStorage.getItem('dtx_focus_transparency');
    if (focusTransparencyRaw !== null && focusTransparencyRaw !== undefined) {
      focusTransparencyEnabled.value = String(focusTransparencyRaw).trim() !== '0';
    }

    const focusOpacityRaw =
            q.get('dtx_focus_opacity') || localStorage.getItem('dtx_focus_opacity');
    if (focusOpacityRaw !== null && focusOpacityRaw !== undefined) {
      focusDimOpacityPercent.value = clampFocusDimOpacityPercent(
        Number(focusOpacityRaw),
      );
    }

    const civilConfig = parseCivilTranslucencyConfig({ query: q, storage: localStorage });
    civilGlobalTranslucentEnabled.value = civilConfig.globalEnabled;
    civilSelectedTranslucentEnabled.value = civilConfig.selectedEnabled;
    civilTranslucentOpacityPercent.value = clampCivilTranslucentOpacityPercent(
      Math.round(civilConfig.opacity * 100),
    );

    // E3D 外观：落盘值 store 已经读了；URL 只覆盖本次：?dtx_look=sgl|pbr，预设 dtx_look_preset=factory|machine，
    // 子开关 dtx_look_hlr / dtx_look_ao / dtx_look_gradient / dtx_look_aa（'0' 关；缺省随预设）
    renderLookStore.applyQueryOverrides(q);
    sglLookUrlOverride = q.has('dtx_look');
    // 一上来就开着 E3D 外观、而用户从没自己选过显示主题：元素颜色也按预设走（e3dFactory）。
    // 选过主题（localStorage 里有）就尊重那次选择，不动。
    if (sglLookEnabled.value && localStorage.getItem('viewer_display_theme_v2') === null) {
      syncSglLookDisplayTheme(true);
    }
  } catch {
    // ignore
  }
  sglLookInitDone = true;

  let dtxViewer: DtxViewer;
  try {
    dtxViewer = new DtxViewer({
      canvas,
      background: 0xe5e7eb,
      debug: isDev,
      gizmo: { enabled: true, placement: 'top-right', size: 100 },
    });
  } catch (e) {
    const msg = modelOperationError(e, '无法打开三维视图，请检查浏览器图形加速');
    initError.value = msg;
    emitToast({ message: msg });
    return;
  }
  dtxViewerRef.value = dtxViewer;
  applyBackground(backgroundStore.mode.value);
  applyCameraViewMode(cameraViewMode.value);

  // E3D 外观后处理管线：DTX 材质自己出法线/深度（providers）；背景由管线按 E3D 口径直写
  // （grey #828282 → 白的 D2D 式渐变，或纯灰；不过 tone mapping——走 scene.background 会被 ACES/曝光抬成 162）
  try {
    // 场景在 modelUnit=mm/m 时都已按米摆放（loader 里 mm×0.001），E3D 的 mm 数值（HLR 阈值 50、HBAO 半径 392.73）按米换算
    const sceneInMetres = unitSettings.modelUnit.value !== 'raw';
    const mmToScene = sceneInMetres ? 0.001 : 1;
    const sglPipeline = new SglLookPipeline(
      dtxViewer.renderer,
      {
        // HLR 梯度判据里的像素步长常量 1000 也是 mm 量级，随场景单位一起换算
        hlr: { depthThreshold: 50 * mmToScene, gradientStep: 1000 * mmToScene },
        // 模糊锐度默认按 E3D 每帧从深度范围算（blurSharpnessAuto），这里只是算不出时的兜底
        ao: { radius: E3D31_HBAO.radius * mmToScene, blurSharpness: sceneInMetres ? 10 : 0.01 },
      },
      {
        useSceneBackground: false,
        normalDepthSource: 'providers',
        // DTX 几何在纹理里，Mesh 没有包围盒：深度范围用各 DTX 层的场景包围盒
        extraSceneBounds: (target) => {
          target.makeEmpty();
          for (const layer of getSglDtxLayers()) target.union(layer.getBoundingBox());
          return target;
        },
      },
    );
    applySglLookPresetToPipelineParams(sglPipeline.params, SGL_LOOK_PRESETS[sglLookPreset.value]);
    sglPipeline.setSize(canvas.clientWidth || canvas.width, canvas.clientHeight || canvas.height);
    sglPipelineRef.value = sglPipeline;
    if (isDev) (window as any).__sglLookPipeline = sglPipeline;
  } catch (e) {
    console.warn('[ViewerPanel] E3D 外观管线初始化失败', e);
  }
  // 反射用的环境立方体贴图（六张 5 KB 的 PNG），开不开 E3D 外观都先拉，切开关时不闪
  ensureSglEnvCubeLoaded();

  // CAD Grid：Three.js 常规渲染对象（与 DTX 混合渲染）
  try {
    const cadGrid = new CadGrid({
      enabled: cadGridEnabled,
      followTarget: true,
      initialSize: getDefaultCadGridSizeByUnit(unitSettings.modelUnit.value),
    });
    dtxViewer.scene.add(cadGrid.group);
    cadGridRef.value = cadGrid;
  } catch (e) {
    console.warn('[ViewerPanel] CAD grid 初始化失败', e);
  }

  const isShowDbnumModeAtInit = (() => {
    try {
      return new URLSearchParams(window.location.search).has('show_dbnum');
    } catch {
      return false;
    }
  })();
  const dtxLayer = new DTXLayer({
    renderer: dtxViewer.renderer,
    debug: isDev,
    ...(isShowDbnumModeAtInit ? SHOW_DBNUM_DTX_LAYER_OPTIONS : {}),
  });
  dtxLayer.setRenderer(dtxViewer.renderer);
  dtxLayerRef.value = dtxLayer;
  applySglLook();

  // 全局工程边线：深灰细线（无填充），用于接近 CAD 轮廓观感
  const globalEdgeOverlay = new DTXOverlayHighlighter(dtxViewer.scene, {
    showFill: false,
    edgeColor: 0x4b5563,
    edgeOpacity: 1,
    edgeLineWidth: 1,
    edgeThresholdAngle: 20,
    edgeAlwaysOnTop: false,
  });
  globalEdgeOverlay.setResolution(canvas.clientWidth || canvas.width, canvas.clientHeight || canvas.height);
  globalEdgeOverlay.setGeometryGetter((objectId) =>
    dtxLayer.getObjectGeometryData(objectId),
  );
  globalEdgeOverlayRef.value = globalEdgeOverlay;
  lastGlobalEdgeRevision = -1;

  // 绘制样式是 SGL 外观的驱动源：样式 e3d ↔ SGL 开；URL ?dtx_look= 显式覆盖时尊重 URL。
  // SGL 开时样式层的着色/灯光/边线/背景都不下发（光照、HLR 边线、伪阴影、渐变全由管线管）；
  // SGL 关时按样式下发，边线开关/阈值与背景仅在用户没有持久化选择时套预设
  if (!sglLookUrlOverride) {
    renderLookStore.setEnabled(renderStyleStore.currentStyle.value === 'e3d');
  }
  if (!sglLookEnabled.value) {
    const renderStylePreset = getRenderStylePreset(renderStyleStore.currentStyle.value);
    dtxLayer.setRenderStyleParams({
      specularScale: renderStylePreset.specularScale,
      flatness: renderStylePreset.flatness,
      opacityScale: renderStylePreset.opacityScale,
    });
    dtxViewer.setDefaultLightLevels(renderStylePreset.lighting);
    if (!globalEdgeUserSet) {
      globalEdgeEnabled.value = renderStylePreset.edges.enabled;
      globalEdgeThresholdAngle.value = clampGlobalEdgeThresholdAngle(renderStylePreset.edges.thresholdAngle);
    }
    globalEdgeColor.value = renderStylePreset.edges.color;
  }
  applyGlobalEdgeStyle();
  if (!sglLookEnabled.value && !hasPersistedBackgroundMode()) {
    const renderStylePreset = getRenderStylePreset(renderStyleStore.currentStyle.value);
    if (renderStylePreset.background) {
      applyBackground(renderStylePreset.background);
    }
  }

  // 显示加速：按构件选段绘制（视锥外 / 隐藏 / 拖动中的小构件不画）；?dtx_cull=0 关闭、?dtx_cull_drag_px= 调拖动阈值
  const viewCullOptions = lodSettings.value;
  viewCullControllerRef.value = new DTXViewCullController({
    dtxLayer,
    getExtraLayers: () => showDbnumExtraDtxLayers,
    options: viewCullOptions,
  });
  multiDrawSupported.value = dtxViewer.renderer.extensions.has('WEBGL_multi_draw');
  applyLodSettings();

  const selectionController = new DTXSelectionController({
    dtxLayer,
    scene: dtxViewer.scene,
    camera: dtxViewer.camera,
    renderer: dtxViewer.renderer,
    container: canvas,
    selectionColor: WEB_SELECTION_COLOR,
    highlightColor: WEB_HOVER_COLOR,
    enableOutline: true,
    highlightMode: 'outline',
    outlineStyle: {
      edgeColor: 0xff9ae8,
      edgeStrength: 1.6,
      edgeGlow: 0,
      edgeThickness: 1.0,
      pulsePeriod: 0,
    },
  });
  selectionControllerRef.value = selectionController;
  // E3D 外观开着就按 E3D 口径染色（CE yellow / highlight white，无描边）
  applySglSelectionStyle(selectionController, sglLookEnabled.value);

  // 初始化动态 Pivot 控制器（Hover 优先，选中构件包围盒中心兜底）
  const pivotController = new DynamicPivotController(
    dtxViewer.controls,
    selectionController,
    dtxLayer,
    {
      enabled: true,
      longPressDelay: 300,
      allowLongPress: () => (!store.toolMode.value || store.toolMode.value === 'none')
        && !dimensionSystem?.pointer.hasPendingClick,
      resolveSelectedBounds: (target) => {
        const compat = compatViewerRef.value;
        if (!compat) return null;
        const selectedRefnos = compat.scene.selectedObjectIds.filter(
          (refno) => compat.scene.objects[refno]?.visible !== false,
        );
        if (selectedRefnos.length === 0) return null;
        const aabb = compat.scene.getSubtreeAABB(selectedRefnos) ?? compat.scene.getAABB(selectedRefnos);
        if (!aabb) return null;
        target.min.set(aabb[0], aabb[1], aabb[2]);
        target.max.set(aabb[3], aabb[4], aabb[5]);
        return target;
      },
      resolveHoverPoint: (mousePos) => {
        const rawPrimaryHit = selectionController.pickPoint(mousePos);
        const compat = compatViewerRef.value;
        const isCivilTranslucentObject = (objectId: string) =>
          Boolean(compat?.scene.isCivilTranslucentObject(objectId));
        let primaryHit = rawPrimaryHit;
        let primaryOnlyTranslucentCivil = false;
        if (rawPrimaryHit && isCivilTranslucentObject(rawPrimaryHit.objectId)) {
          const rayHits = selectionController.pickPoints(mousePos);
          const resolvedId = resolvePickThroughCivilHit({
            primaryHit: rawPrimaryHit,
            isCivilTranslucentObject,
            queryRayHits: () => rayHits,
          });
          if (resolvedId && resolvedId !== rawPrimaryHit.objectId) {
            primaryHit = rayHits.find((item) => item.objectId === resolvedId) ?? rawPrimaryHit;
          } else {
            primaryOnlyTranslucentCivil = true;
          }
        }

        const compareState = modelUnitCompareState.value;
        if ((compareState?.status === 'ready' || historyBrowse.value.active) && !isModelUnitSplitCompareReady()) {
          const raycaster = canvasRay(mousePos, canvas, dtxViewer.camera);
          const comparePick = pickModelUnitCompareObject(raycaster, compareState?.activeSide ?? 'browse');
          const primaryDistance = primaryHit && !primaryOnlyTranslucentCivil ? primaryHit.distance : Infinity;
          if (comparePick && comparePick.distance <= primaryDistance) {
            return raycaster.ray.origin
              .clone()
              .addScaledVector(raycaster.ray.direction, comparePick.distance);
          }
        }
        return primaryHit ? { point: primaryHit.point.clone(), objectId: primaryHit.objectId } : null;
      },
      // 长按记住的旋转中心画成叠加层里的一个小圆点；叠加层在分屏对比时整体隐藏，圆点跟着隐藏
      rememberedPivotMarker: overlayContainer.value
        ? createRememberedPivotMarker(overlayContainer.value, canvas)
        : undefined,
    }
  );
  pivotControllerRef.value = pivotController;

  if (demoMode === 'primitives') {
    try {
      loadDtxPrimitiveDemo(dtxLayer, {
        objectCount: demoPrimitiveCount,
      });
      ensureLayerAttached();
      selectionController.refreshSpatialIndex();

      const box = dtxLayer.getBoundingBox();
      cadGridRef.value?.fitToBoundingBox(box);
      const center = new Vector3();
      const size = new Vector3();
      box.getCenter(center);
      box.getSize(size);
      const maxDim = Math.max(size.x, size.y, size.z);
      const distance = Math.max(maxDim * 2.5, 5);
      const position = new Vector3(
        center.x + distance * 0.8,
        center.y + distance * 0.6,
        center.z + distance * 0.8,
      );
      dtxViewer.flyTo(position, center, { duration: 0 });
      syncDragPoseBaseline(dtxViewer);
      requestRender();
    } catch (e) {
      console.warn('[ViewerPanel] primitives demo 初始化失败', e);
    }
  }

  const compat = new DtxCompatViewer({
    dtxViewer,
    dtxLayer,
    selection: selectionController,
    requestRender,
  });
  selectionController.setOutlineFilter(
    (objectId) => !compat.scene.isCivilTranslucentObject(objectId),
  );
  compat.scene.setCivilTranslucencyConfig({
    globalEnabled: civilGlobalTranslucentEnabled.value,
    selectedEnabled: civilSelectedTranslucentEnabled.value,
    opacity: civilTranslucentOpacityPercent.value / 100,
  });
  compat.scene.setAutoFocusTransparencyEnabled(focusTransparencyEnabled.value, {
    dimOpacity: focusDimOpacityPercent.value / 100,
  });
  // 让 useModelGeneration 能识别 DTX 后端与独立 3D 线框层
  const lineOverlayLayer = new LineOverlayLayer(lineKindVisibility.value);
  lineOverlayLayer.addToScene(dtxViewer.scene);
  lineOverlayLayer.setGlobalModelMatrix(dtxLayer.getGlobalModelMatrix());
  lineOverlayLayerRef.value = lineOverlayLayer;
  (compat as any).__lineOverlayLayer = lineOverlayLayer;
  (compat as any).__requestRender = requestRender;
  (compat as any).__dtxAfterLinesLoaded = (
    dbno: number,
    options?: { autoFit?: boolean },
  ) => {
    applyDtxGlobalTransformOnce(dbno, dtxLayer);
    lineOverlayLayer.setGlobalModelMatrix(dtxLayer.getGlobalModelMatrix());
    if (options?.autoFit !== false && dtxLayer.getBoundingBox().isEmpty()) {
      const box = lineOverlayLayer.getWorldBoundingBox();
      if (!box.isEmpty()) {
        cadGridRef.value?.fitToBoundingBox(box);
        const center = new Vector3();
        const size = new Vector3();
        box.getCenter(center);
        box.getSize(size);
        const maxDim = Math.max(size.x, size.y, size.z, 1);
        const dist = Math.max(maxDim * 1.8, 5);
        dtxViewer.flyTo(
          new Vector3(center.x + dist * 0.7, center.y + dist * 0.6, center.z + dist * 0.7),
          center,
          { duration: 0 },
        );
        syncDragPoseBaseline(dtxViewer);
      }
    }
    requestRender();
  };
  (compat as any).__dtxLayer = dtxLayer;
  (window as any).__dtxLayer = dtxLayer;
  (compat as any).__dtxAfterInstancesLoaded = (
    _dbno: number,
    loadedRefnos: string[],
    options?: DtxAfterInstancesLoadedOptions,
  ) => {
    // 回调里的 _dbno 是**这批实例属于哪个库**，不是「用户换模型」的信号：一个工程有多个库
    //（MDB /ALL），按需补装别的库的构件同样会带另一个 _dbno 过来——那属于增量补装，
    // 源 BRAN 的净距结果并未失效，误判成换模型会把刚算完的结果静默丢掉（提交在途时
    // request token 被顶掉，响应直接丢弃且不报错）。
    // 真正的「换模型」= 工程路径变了（工程路径里就带 dbnum 目录），那条路由 store 的
    // modelProjectChanged 负责重置场景与结果（useSpatialCompute.onProjectChanged → handleModelChanged）。
    activeDbno = _dbno;
    // 结果保得住就不清三维标注：补装几何（runWithPreservedResults）或有精算记录/手动模式的
    // 增量加载只是场景多了构件，源 BRAN 的净距结果与标注都没失效——清了会出现「行已标注、屏上没线」。
    const branResultsPreserved = spatialComputeStore.handleInstancesLoaded();
    if (!branResultsPreserved) clearBranClearanceAnnotations();
    // 测试/自动化：暴露最近一次加载的 refno 列表，便于 Playwright 精确做期望值计算。
    (compat as any).__dtxLastLoadedDbno = _dbno;
    (compat as any).__dtxLastLoadedRefnos = loadedRefnos;
    // 累计视图：多 BRAN 同屏要证明「两个库都装上了」，只记最后一个库会把
    // 「其实只装了一个库」伪装成成功。这两个数组只追加、不覆盖。
    const loadedDbnoSet: number[] = Array.isArray((compat as any).__dtxLoadedDbnos)
      ? (compat as any).__dtxLoadedDbnos
      : [];
    if (!loadedDbnoSet.includes(_dbno)) loadedDbnoSet.push(_dbno);
    (compat as any).__dtxLoadedDbnos = loadedDbnoSet;
    const loadedRefnosAll: string[] = Array.isArray((compat as any).__dtxLoadedRefnosAll)
      ? (compat as any).__dtxLoadedRefnosAll
      : [];
    // 去重走集合（`appendUniqueRefnos`）：原来的数组 `includes` 是平方复杂度，8 万件的 SITE 这里自耗时 3.2 s（方案 A2）
    (compat as any).__dtxLoadedRefnosAllIndex = appendUniqueRefnos(
      loadedRefnosAll,
      (compat as any).__dtxLoadedRefnosAllIndex,
      loadedRefnos,
    );
    (compat as any).__dtxLoadedRefnosAll = loadedRefnosAll;
    // 按需实例加载：把树侧已有的可见/选中状态回放到新加载的对象（避免默认 visible=true 覆盖）
    compat.scene.applyStateToRefnos(loadedRefnos, { computeAabb: false });

    // 单位归一化（mm -> m）与原点重定位：降低大坐标与 z-fighting 风险
    try {
      applyDtxGlobalTransformOnce(_dbno, dtxLayer);
    } catch (e) {
      console.warn('[ViewerPanel] DTX 全局变换应用失败', e);
    }

    // 相机裁剪面按 bbox 尺寸分档收紧，提升深度精度
    try {
      applyDtxCameraClipByLayerBBox(dtxViewer, dtxLayer);
    } catch (e) {
      console.warn('[ViewerPanel] 相机裁剪面自适应失败', e);
    }

    // 按需在首次加载后 auto-fit（需在单位归一化后执行）；显式 `autoFit: false`（如取最新重载）或撤下对象时不触发
    try {
      fitToDtxLayerBBoxOnce(_dbno, dtxViewer, dtxLayer, {
        autoFit: options?.autoFit,
        loadedCount: loadedRefnos.length,
      });
    } catch (e) {
      console.warn('[ViewerPanel] auto-fit 失败', e);
    }

    try {
      cadGridRef.value?.fitToBoundingBox(dtxLayer.getBoundingBox());
    } catch {
      // ignore
    }
    ensureLayerAttached();
    selectionController.refreshSpatialIndex();
    toolsRef.value?.refreshReadyState();
    xeokitMeasurementToolsRef.value?.refreshReadyState();
    try {
      syncDragPoseBaseline(dtxViewer);
      viewCullControllerRef.value?.refreshSpatialIndex();
      viewCullControllerRef.value?.update(dtxViewer.camera, viewportCssHeight());
    } catch {
      // ignore
    }
    try {
      notifyRoomClipInstancesLoaded(loadedRefnos);
    } catch {
      // ignore
    }

    requestRender();
    if (dimensionSystem) {
      void dimensionSystem.refreshAnchors().then((report) => {
        if (report.invalidated > 0) {
          emitToast({
            message: `${report.invalidated} 条尺寸因模型锚点缺失已标记为 STALE`,
            level: 'warning',
          });
        }
      }).catch((error) => {
        console.warn('[dimension-v2] anchor refresh failed', error);
      });
    }
    requestRender();
  };
  compatViewerRef.value = compat;
  modelGenerationRef.value = useModelGeneration({ viewer: compat });
  // 轻量联动：后端自己跑完的数据批次落在当前装入的库 / 根上时，状态栏给提示，不自动换场景。
  // 单元根自己多半没对象（几何在成员名下），探针沿属主链问装载器；`show_refno` 直装的路不进 loadedRoots，也靠这一条。
  setGenModelV1LoadedProbe(createGenModelV1LoadedProbe({
    activeDbnum: () => activeDbno,
    // 页面上装着节点的库都算（不只是最后装的那个库）：哪个库有变化的批次落地都要出提示
    loadedDbnums: loadedModelDbnums,
    isModelActuallyLoaded: (refno) => modelGenerationRef.value?.isModelActuallyLoaded(refno) ?? false,
    resolveUnitObjectIds: resolveDtxObjectIdsByUnitRefno,
  }));
  startGenModelV1UpdateNotice();
  registerSceneForGetWork();

  const tools = useDtxTools({
    dtxViewerRef,
    dtxLayerRef,
    selectionRef: selectionControllerRef,
    overlayContainerRef: overlayContainer,
    store,
    compatViewerRef,
    requestRender,
    suppressStoreOverlays: false,
  });
  toolsRef.value = tools;
  tools.refreshReadyState();

  const xeokitMeasurementTools = useXeokitMeasurementTools({
    dtxViewerRef,
    dtxLayerRef,
    selectionRef: selectionControllerRef,
    overlayContainerRef: overlayContainer,
    annotationSystemRef,
    getDimensionSystem: () => viewerContext.dimensionSystem.value,
    sceneWorldToDesignMetres,
    store,
    compatViewerRef,
    requestRender,
    suppressStoreMeasurements: false,
  });
  xeokitMeasurementToolsRef.value = xeokitMeasurementTools;
  xeokitMeasurementTools.refreshReadyState();

  const ptsetVis = usePtsetVisualizationThree(
    dtxViewerRef,
    overlayContainer,
    {
      requestRender,
      getGlobalModelMatrix: () =>
        dtxLayerRef.value?.getGlobalModelMatrix() ?? null,
    },
  );
  ptsetVisRef.value = ptsetVis;

  // 三维标注系统初始化
  const annotationSystem = useAnnotationThree(dtxViewerRef, overlayContainer, {
    requestRender,
    getGlobalModelMatrix: () =>
      dtxLayerRef.value?.getGlobalModelMatrix() ?? null,
  });
  annotationSystemRef.value = annotationSystem;
  offBranClearanceWatch?.();
  offBranClearanceWatch = watch(
    () => ({
      loading: spatialComputeStore.scenarios.branNearestClearance.loading,
      responseText: spatialComputeStore.scenarios.branNearestClearance.responseText,
      candidates: spatialComputeStore.scenarios.branNearestClearance.annotationCandidates.slice(),
    }),
    ({ loading, candidates }) => {
      if (loading || candidates.length === 0) {
        clearBranClearanceAnnotations();
        return;
      }
      syncBranClearanceDimensions();
    },
    { deep: true, immediate: true },
  );
  // 初始化 CSS2DRenderer
  if (overlayContainer.value && mainCanvas.value) {
    annotationSystem.initCSS2DRenderer(overlayContainer.value, mainCanvas.value);
    // 启用标注交互（点击选中、悬停高亮）
    annotationSystem.enableInteraction(mainCanvas.value);

    offAnnotationInteraction?.();
    offAnnotationInteraction = annotationSystem.onInteraction((ev) => {
      const id = typeof ev?.id === 'string' ? ev.id : null;
      if (!id) return;

      if (id.startsWith('meas_')) {
        const measurementId = id.slice('meas_'.length);

        if (ev.type === 'select') {
          store.activeMeasurementId.value = measurementId;
          return;
        }

        if (ev.type === 'deselect') {
          if (store.activeMeasurementId.value === measurementId) {
            store.activeMeasurementId.value = null;
          }
          return;
        }

        return;
      }

    });
  }

  // 测量标注：同步到三维标注系统（SolveSpace 风格 3D 标注）
  try {
    const mgr = new MeasurementAnnotationManager(annotationSystem, {
      getDimensionSystem: () => viewerContext.dimensionSystem.value,
      sceneWorldToDesignMetres,
    });
    const syncSelectedMeasurementAnnotation = () => {
      const activeId = store.activeMeasurementId.value;
      mgr.highlight(activeId);
      if (activeId) {
        annotationSystem.selectAnnotation(`meas_${activeId}`);
        return;
      }
      if (annotationSystem.selectedId.value?.startsWith('meas_')) {
        annotationSystem.selectAnnotation(null);
      }
    };
    mgr.setUnit(unitSettings.displayUnit.value as any);
    mgr.setPrecision(unitSettings.precision.value);
    mgr.sync(store.measurements.value as any);
    syncSelectedMeasurementAnnotation();

    watch(
      () => store.measurements.value,
      (measurements) => {
        mgr.sync(measurements as any);
        syncSelectedMeasurementAnnotation();
        requestRender();
      },
      { deep: true },
    );

    watch(
      () => store.activeMeasurementId.value,
      () => {
        syncSelectedMeasurementAnnotation();
        requestRender();
      },
    );

    watch(
      () => [unitSettings.displayUnit.value, unitSettings.precision.value] as const,
      ([unit, precision]) => {
        mgr.setUnit(unit as any);
        mgr.setPrecision(precision);
        mgr.sync(store.measurements.value as any);
        syncSelectedMeasurementAnnotation();
        requestRender();
      },
    );
  } catch (e) {
    console.warn('[ViewerPanel] 测量标注管理器初始化失败', e);
  }

  const urlParams = new URLSearchParams(window.location.search);
  const showDbnum = urlParams.get('show_dbnum');
  // `show_refno` 支持多个 BRAN（`?show_refno=A,B,C`，2026-11-02）：多 BRAN 同屏时
  // 几何侧也要把每个包的构件装进来，否则标注叠了三个包、模型只有一包。
  // 编解码与 `mbd_refno` 共用 `utils/refnoListParam.ts`，口径不会分叉。
  const showRefnos = parseShowRefnos(window.location.search);
  // 单值时代的下游判断（`show_dbnum` / `debug_refno` 互斥、空值跳过）都按首项走。
  const showRefno = showRefnos[0] ?? '';
  const debugRefnoParam = urlParams.get('debug_refno');
  const showDbnumValue = (() => {
    const parsed = Number(showDbnum);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  })();
  /**
   * 解析一个 BRAN 属于哪个库。
   *
   * `refnoCount` 决定两条兜底能不能用，都只在单 BRAN 时给：
   * - `activeDbno` 是「当前正在看的库」，多 BRAN 可能跨库，用它兜底会把别的包塞进错误的库；
   * - `show_dbnum` 同理（见 `resolveShowDbnumOverride`）。
   * 多 BRAN 一律按 `getDbnumByRefno` 逐条解析（`db_meta_info` 的 ref0 → dbnum 映射）。
   */
  const resolveDbnoForRefno = (refno: string, refnoCount: number): number | null => {
    const allowActiveFallback = refnoCount === 1;
    const dbnumOverride = resolveShowDbnumOverride(showDbnumValue, refnoCount);
    if (dbnumOverride !== null) return dbnumOverride;
    if (allowActiveFallback && activeDbno !== null) return activeDbno;
    try {
      return getDbnumByRefno(refno);
    } catch {
      return null;
    }
  };

  // 启动预拉：db_meta_info（关键，提供 refno->dbnum 映射）
  // demo 模式（primitives）不依赖后端数据，跳过预拉避免无后端时初始化失败。
  //
  // 多 BRAN 时必须拉：`resolveShowDbnumOverride` 在 refnoCount>1 时恒返回 null，
  // `show_dbnum` 的整库覆盖用不上，每个 BRAN 只能靠 `getDbnumByRefno` 查映射。
  // 若这里跟着 `!showDbnum` 跳过，`?show_refno=A,B&show_dbnum=7997` 会全部解析
  // 失败、一个都不装——用户看到的是「什么都没加载」而不是跨库结果。
  if (demoMode !== 'primitives' && (!showDbnum || showRefnos.length > 1)) {
    try {
      await ensureDbMetaInfoLoaded();
    } catch (e) {
      const msg = modelOperationError(e, '无法读取模型信息，请稍后重试');
      initError.value = msg;
      emitToast({ message: msg });
      return;
    }
  }

  viewerContext.ptsetVis.value = ptsetVis as any;
  viewerContext.annotationSystem.value = annotationSystem;
  viewerContext.viewerRef.value = compat as any;
  viewerContext.overlayContainerRef.value = overlayContainer.value;
  viewerContext.store.value = store;
  viewerContext.tools.value = tools as any;
  viewerContext.xeokitMeasurementTools.value = xeokitMeasurementTools as any;

  if (typeof window !== 'undefined') {
    (window as any).__xeokitViewer = compat;
    (window as any).__dtxViewer = dtxViewer;
    (window as any).__dtxPivot = pivotController;
    (window as any).__dtxViewCull = viewCullControllerRef.value;
    (window as any).__viewerContext = viewerContext;
    (window as any).__viewerToolStore = store;
    (window as any).__xeokitMeasurementTools = xeokitMeasurementTools;
    (window as any).__viewerTools = tools;
    (window as any).__viewer = {
      store,
      tools,
      xeokitMeasurementTools,
    };
  }
  const onAnnotationVectorTextRebuilt = () => {
    annotationVectorTextRebuildCount += 1;
    requestRender();
  };
  window.addEventListener(
    'plant3d:annotation-vector-text-rebuilt',
    onAnnotationVectorTextRebuilt,
  );
  offAnnotationVectorTextRebuilt = () =>
    window.removeEventListener(
      'plant3d:annotation-vector-text-rebuilt',
      onAnnotationVectorTextRebuilt,
    );

  // `show_refno` 可重入（2026-11-05）：首轮由 URL 触发，之后面板写 URL / 浏览器前进后退都经
  // `popstate` 进来，按 `planShowRefnoDelta` 增量撤装——加一个 BRAN 只装一个，删一个只撤一个。
  // 各轮串行：前一轮装完才算下一轮的增量，`appliedShowGroups` 因而始终与场景一致；
  // 排队期间被顶替的轮次直接跳过，在途轮次被顶替时照记 applied（几何确实进了场景）但不 fit、不报。
  let appliedShowGroups: AppliedShowGroup[] = [];
  // `null` = 还没有确定已生效的列表（首轮之前，或上一轮被顶替中途放弃）。
  let lastShowRefnoKey: string | null = null;
  let showRefnoInitialRoundDone = false;
  let showRefnoChain: Promise<void> = Promise.resolve();

  const publishShowRefnoApplied = (): void => {
    (window as any).__dtxShowRefnoApplied = appliedShowGroups.map(group => ({
      dbno: group.dbno,
      rootRefnos: [...group.rootRefnos],
      loadedRefnos: [...group.loadedRefnos],
    }));
  };

  /** 整组撤下；与保留组共享的 refno 不撤。根下按属主链找到的对象一并撤，免得子件映射到别的 refno 漏网。 */
  const evictShowGroups = (
    groups: readonly AppliedShowGroup[],
    keptGroups: readonly AppliedShowGroup[],
  ): number => {
    const keep = new Set(keptGroups.flatMap(group => group.loadedRefnos));
    let evictedCount = 0;
    for (const group of groups) {
      const targets = new Set<string>(group.loadedRefnos);
      for (const root of group.rootRefnos) {
        for (const refno of resolveDtxRefnosByUnitRefno(group.dbno, root)) targets.add(refno);
      }
      evictedCount += evictDtxRefnos(dtxLayer, group.dbno, [...targets].filter(refno => !keep.has(refno))).length;
    }
    return evictedCount;
  };

  const runShowRefnoRound = async (version: number): Promise<void> => {
    if (version !== showRefnoLoadVersion) return;
    const isStale = (): boolean => {
      if (version === showRefnoLoadVersion) return false;
      // 中途放弃：本轮的列表没有完整生效，不能让下一轮把同一列表当成「没变」跳过。
      lastShowRefnoKey = null;
      return true;
    };
    const nextRefnos = parseShowRefnos(window.location.search);
    const requestKey = nextRefnos.join(',');
    // `popstate` 也会因 `mbd_refno` 等别的参数触发；`show_refno` 没变就不动几何。
    if (requestKey === lastShowRefnoKey) return;
    lastShowRefnoKey = requestKey;
    const cameraStamp = currentCameraIntent();
    const initialRound = !showRefnoInitialRoundDone;
    showRefnoInitialRoundDone = true;
    // 调试入口（2026-09-12 MBD 长度尺寸显示优化 QW3）：`show_refno_select=0` 只加载该 BRAN、
    // 不把它置为选中，免得选中高亮盖住 MBD 尺寸线；缺省仍选中，行为不变。
    const selectEnabled = new URLSearchParams(window.location.search).get('show_refno_select') !== '0';

    const delta = planShowRefnoDelta(appliedShowGroups, nextRefnos);
    if (delta.evict.length > 0) {
      const evictSet = new Set(delta.evict);
      const keptGroups = appliedShowGroups.filter(group => !evictSet.has(group));
      // 先撤后装：同一 refno 若要重装，先腾出运行时索引，装载器才不会当它已加载而跳过。
      const evictedRefnoCount = evictShowGroups(delta.evict, keptGroups);
      appliedShowGroups = keptGroups;
      publishShowRefnoApplied();
      requestRender();
      const removedRoots = delta.evict
        .flatMap(group => group.rootRefnos)
        .filter(refno => !nextRefnos.includes(refno));
      // 撤下的直装节点当场从取最新的登记表、已加载节点表和场景已装根集合撤掉（含被「取最新」重载接管过的节点，收口 KG2）：
      // 模型树上它和它下面中间节点的眼睛与新旧标记跟着灭，也不会被下一次「取最新」装回。
      for (const refno of removedRoots) {
        forgetGetWorkRoot(refno);
        forgetLoadedNode(refno);
        forgetLoadedRootInScene(refno);
      }
      console.log('[show_refno] 撤下', { removedRoots, evictedRefnoCount });
      if (delta.load.length === 0) {
        emitToast({
          message: `[信息] 已移除 ${removedRoots.length} 个 BRAN 的模型（${removedRoots.join('、')}）`,
          level: 'info',
        });
      }
      // 选中的正是被撤的构件时才收敛；用户选着别的东西就不打断。
      const evictedRefnos = new Set(delta.evict.flatMap(group => [...group.rootRefnos, ...group.loadedRefnos]));
      const selected = selectionStore.selectedRefno.value ? toRefnoKey(selectionStore.selectedRefno.value) : '';
      if (selected && evictedRefnos.has(selected) && !nextRefnos.includes(selected)) {
        if (selectEnabled && nextRefnos[0]) selectionStore.setSelectedRefno(nextRefnos[0]);
        else selectionStore.clearSelection();
      }
    }
    if (delta.load.length === 0) return;

    try {
      const loadRefnos = delta.load;
      const firstLoadRefno = loadRefnos[0] ?? '';
      // 解析库号的兜底（activeDbno / show_dbnum）只在**整个列表**是单 BRAN 时可用，
      // 所以按 URL 里的总数算，不按本轮新增数算。
      const refnoCount = nextRefnos.length;
      emitToast({
        message: loadRefnos.length > 1
          ? `[信息] 正在加载 ${loadRefnos.length} 个 BRAN（${loadRefnos.join('、')}）…`
          : `[信息] 正在加载 ${firstLoadRefno} …`,
        level: 'info',
      });
      console.log('[show_refno] refnos=', loadRefnos);
      // 只在首轮按 URL 设选中；后续追加 BRAN 不抢选中。
      if (initialRound && selectEnabled) {
        // 单 BRAN 走原路（`setSelectedRefno`）；多 BRAN 选中整组，属性面板跟随首个。
        if (loadRefnos.length === 1) {
          selectionStore.setSelectedRefno(firstLoadRefno);
        } else {
          selectionStore.setSelectedRefnos([...loadRefnos], firstLoadRefno);
        }
      }

      // 多 BRAN 时无论有没有 `show_dbnum` 都要保证 meta 就位：覆盖逻辑用不上，
      // 只能逐条 `getDbnumByRefno` 查映射。启动预拉已覆盖大部分情况，这里幂等兜底。
      if (showDbnumValue === null || refnoCount > 1) {
        await ensureDbMetaInfoLoaded();
      }
      if (isStale()) return;
      // 编排（解析 dbnum → 按库分组 → 逐包查可见子实例 → 合并 refno）搬进
      // `multiBranLoadPlan.ts`，本组件只注入真实依赖并消费结果：这段逻辑没有三维副作用，
      // 却决定了「跨库分组有没有真的接进加载路径」，必须能脱离场景单测。
      // 取最新：开始取数之前先记下各库的水位，装完按根登记（取早不取晚）
      const getWorkMarkOf = captureGetWorkWatermarks();
      const plan = await prepareBranLoadPlan(
        loadRefnos,
        refno => resolveDbnoForRefno(refno, refnoCount),
        refno => getModelSource().tree.visibleInsts(refno),
        refno => describeNoGeometryReason(refno),
      );
      if (isStale()) return;
      const { prepared, unresolved, hints, failures: prepareFailures } = plan;

      const loadShowRefnoLines = async (roots: string[], autoFit: boolean): Promise<number> => {
        const lineLayer = lineOverlayLayerRef.value;
        if (!lineLayer || roots.length === 0) return 0;
        try {
          const groups = await fetchModelLinesForRoots(roots);
          if (isStale() || groups.length === 0) return 0;
          const byDbno = new Map<number, typeof groups>();
          for (const g of groups) {
            const list = byDbno.get(g.dbnum) ?? [];
            list.push(g);
            byDbno.set(g.dbnum, list);
          }
          const rootTag = roots.join(',');
          let totalSegs = 0;
          for (const [lineDbno, dbGroups] of byDbno) {
            const segs = lineLayer.setRootLines(lineDbno, rootTag, dbGroups);
            totalSegs += segs;
            if (segs > 0) {
              (compat as any).__dtxAfterLinesLoaded?.(lineDbno, {
                autoFit: autoFit && isCameraIntentCurrent(cameraStamp),
              });
            }
          }
          return totalSegs;
        } catch (err) {
          console.warn('[show_refno] 加载 3D 线框失败（已降级忽略）:', err);
          return 0;
        }
      };

      if (prepared.length === 0 && prepareFailures.length === 0) {
        const pureLineSegs = await loadShowRefnoLines(loadRefnos, true);
        if (pureLineSegs > 0) {
          emitToast({
            message: `[成功] 已加载 3D 线框 ${pureLineSegs} 段（${loadRefnos.join('、')}）`,
            level: 'success',
          });
          consoleStore.addLog(
            'info',
            `[show_refno] 纯线框根加载完成（refno=${loadRefnos.join('、')}，共 ${pureLineSegs} 段）`,
          );
          return;
        }
        if (unresolved.length > 0) {
          console.error('[show_refno] 无法解析 dbnum 的 refno:', unresolved);
          consoleStore.addLog(
            'error',
            `[show_refno] 无法解析 dbnum（refno=${unresolved.join('、')}）`,
          );
        }
        emitToast({
          message: `[错误] 无法解析 dbnum（refno=${loadRefnos.join('、')}）`,
          level: 'error',
        });
        return;
      }
      if (unresolved.length > 0) {
        console.error('[show_refno] 无法解析 dbnum 的 refno:', unresolved);
        consoleStore.addLog(
          'error',
          `[show_refno] 无法解析 dbnum（refno=${unresolved.join('、')}）`,
        );
      }
      if (prepareFailures.length > 0) {
        const failureText = formatGroupFailures(prepareFailures);
        console.error('[show_refno] 分组准备失败:', prepareFailures);
        emitToast({ message: `[错误] 部分分组准备失败：${failureText}`, level: 'error' });
        consoleStore.addLog('error', `[show_refno] 部分分组准备失败：${failureText}`);
      }

      if (hints.length > 0) {
        const hintText = hints.join('；');
        emitToast({ message: `[警告] ${hintText}`, level: 'warning' });
        consoleStore.addLog('warning', `[show_refno] ${hintText}`);
      }

      // 串行加载：每组等前一组完成再开始下一组（多组并发装几何会 OOM）。
      // 按组隔离失败：一个坏包不能连坐其余好包（单 BRAN 时代只有一组，一个大 try/catch
      // 够用；多 BRAN 之后必须逐组兜住）。顺序与隔离都在 `runBranLoadPlan` 里，本组件
      // 只提供「装一组」这一句副作用。
      let totalObjects = 0;
      let totalLoadedRefnos = 0;
      let totalSkippedRefnos = 0;
      const missingMesh404 = new Set<string>();
      const missingNoGeo = new Set<string>();
      const missingMesh404Hashes = new Set<string>();
      const missingRefnos = new Set<string>();
      const perGroupDetail: string[] = [];
      let firstNoGeometryReason: string | null = null;

      const loadOutcome = await runBranLoadPlan(
        prepared,
        async (group) => loadDbnoInstancesForVisibleRefnosDtx(
          dtxLayer,
          group.dbno,
          group.refnos,
          { lodAssetKey: 'L1', debug: true, dataSource: 'gen-model-v1' }
        ),
        {
          onGroupStart: (group) => {
            console.log(`[show_refno] 加载 dbnum=${group.dbno}，refno 数=${group.refnos.length}`);
          },
          // 装载后副作用单独兜住：几何此刻已在场景里，这里抛错不能把整组判成失败，
          // 否则会出现「提示说 N 组中 M 组成功、画面里模型却在」的自相矛盾。
          afterGroupLoaded: (group) => {
            (compat as any).__dtxAfterInstancesLoaded?.(group.dbno, group.refnos);
          },
        },
      );

      // 几何已进场景：无论本轮是否被顶替都记进 applied，下一轮的增量才算得对。
      appliedShowGroups = [
        ...appliedShowGroups,
        ...loadOutcome.succeeded.map(outcome => ({
          dbno: outcome.dbno,
          rootRefnos: loadRefnos.filter(refno => outcome.refnos.includes(refno)),
          loadedRefnos: [...outcome.refnos],
        })),
      ];
      publishShowRefnoApplied();
      // 同步加载地址栏根名下的独立 3D 线框层（与 DTX 实体并行，不干扰拾取与 X 光）
      await loadShowRefnoLines(loadRefnos, false);
      // 取最新：地址栏直装的根登记在册；一组只有一个根时顺带记下实际落成几何的构件（修复 KG1：不把无几何的容器根自身算进去）
      for (const outcome of loadOutcome.succeeded) {
        const groupRoots = loadRefnos.filter(refno => outcome.refnos.includes(refno));
        for (const refno of groupRoots) noteGetWorkRoot(refno, outcome.dbno, getWorkMarkOf(outcome.dbno), 'show_refno');
        if (groupRoots.length === 1) {
          modelGenerationRef.value?.rememberLoadedRefnos(
            groupRoots[0]!,
            rememberableDirectLoadedRefnos(outcome.refnos, outcome.value),
          );
        }
      }
      if (isStale()) return;
      for (const outcome of loadOutcome.succeeded) {
        const { dbno, value: result } = outcome;
        totalObjects += result.loadedObjects;
        totalLoadedRefnos += result.loadedRefnos;
        totalSkippedRefnos += result.skippedRefnos;
        // 兜底请求包含容器根。自身无几何、但本组确实装入了子件时，不误报整件缺失。
        const loaded = new Set(rememberableDirectLoadedRefnos(outcome.refnos, result));
        const containers = new Set(result.missingBreakdown.noGeoRowsRefnos.filter(root =>
          loadRefnos.includes(root) && compat.scene.getSubtreeRefnos([root]).some(id => id !== root && loaded.has(id)),
        ));
        for (const refno of result.missingBreakdown.mesh404Refnos) missingMesh404.add(refno);
        for (const refno of result.missingBreakdown.noGeoRowsRefnos) if (!containers.has(refno)) missingNoGeo.add(refno);
        for (const hash of result.missingBreakdown.mesh404GeoHashes) missingMesh404Hashes.add(hash);
        for (const refno of result.missingRefnos ?? []) if (!containers.has(refno)) missingRefnos.add(refno);
        if (result.loadedObjects === 0 && firstNoGeometryReason === null) {
          firstNoGeometryReason =
            prepared.find(group => group.dbno === dbno)?.noGeometryReason ?? null;
        }
        perGroupDetail.push(
          `库 ${dbno}：${result.loadedObjects} 个对象`,
        );
        console.log('[show_refno] 组加载完成', { dbno, result });
      }

      const allFailures = [...prepareFailures, ...loadOutcome.failures];
      const failureText = formatGroupFailures(allFailures);
      if (loadOutcome.failures.length > 0) {
        console.error('[show_refno] 分组加载失败:', loadOutcome.failures);
        consoleStore.addLog('error', `[show_refno] 分组加载失败：${failureText}`);
      }
      // 几何已进场景、收尾动作失败：按警告报，不能混进 failures（那会把已画出来的
      // 组说成没装上）。
      if (loadOutcome.sideEffectFailures.length > 0) {
        const sideEffectText = formatSideEffectFailures(loadOutcome.sideEffectFailures);
        console.warn('[show_refno] 分组收尾失败:', loadOutcome.sideEffectFailures);
        emitToast({ message: `[警告] ${sideEffectText}`, level: 'warning' });
        consoleStore.addLog('warning', `[show_refno] ${sideEffectText}`);
      }

      // 测试/自动化：把多 BRAN 这一轮的分组结果整体暴露出来。e2e 需要区分
      // 「两个库都装上了」与「只装了一个库」，也需要看到某个不存在的 BRAN 是
      // 在哪一组被判定缺失——`__dtxLastLoadedDbno` 只记最后一个库，不够用。
      if (typeof window !== 'undefined') {
        (window as any).__dtxLastMultiBranLoad = {
          refnos: [...loadRefnos],
          prepared: prepared.map(group => ({
            dbno: group.dbno,
            refnos: [...group.refnos],
          })),
          succeeded: loadOutcome.succeeded.map(outcome => ({
            dbno: outcome.dbno,
            refnos: [...outcome.refnos],
            loadedObjects: outcome.value.loadedObjects,
            loadedRefnos: outcome.value.loadedRefnos,
            skippedRefnos: outcome.value.skippedRefnos,
            missingRefnos: [...(outcome.value.missingRefnos ?? [])],
          })),
          failures: allFailures.map(failure => ({
            dbno: failure.dbno,
            refnos: [...failure.refnos],
            error: failure.error,
          })),
          sideEffectFailures: loadOutcome.sideEffectFailures.map(failure => ({
            dbno: failure.dbno,
            error: failure.error,
          })),
          unresolved: [...unresolved],
          updatedAt: new Date().toISOString(),
        };
      }

      requestRender();
      // 所有组装完再 fit 一次，避免每组各 fit 一次把镜头来回甩。
      if (isCameraIntentCurrent(cameraStamp) && fitDtxViewerToFocusBox(dtxViewer, dtxLayer, 0)) {
        requestRender();
      }

      // 不存在的 BRAN 装载器只记进 `missingRefnos`，不进提示就会在画面上静默消失。
      const missingSuffix = missingRefnos.size > 0
        ? `，缺失编号：${[...missingRefnos].slice(0, 5).join('、')}`
          + (missingRefnos.size > 5 ? ` 等 ${missingRefnos.size} 个` : '')
        : '';
      const detail = [
        `已加载 ${totalObjects} 个模型对象`,
        totalSkippedRefnos && `跳过 ${totalSkippedRefnos} 个构件`,
        missingMesh404.size && `${missingMesh404.size} 个构件缺少网格`,
        missingNoGeo.size && `${missingNoGeo.size} 个构件无几何`,
      ].filter(Boolean).join('，') + missingSuffix;
      const groupSuffix = perGroupDetail.length > 1 ? `；${perGroupDetail.join('；')}` : '';
      const failureSuffix = failureText ? `；${failureText}` : '';
      // `unresolved` 是「连库号都解析不出来」的 BRAN，它没进 `prepared`，也就不会
      // 出现在 `loadOutcome.failures` 里。把它单列出来计入失败口径，否则
      // `?show_refno=A,garbage` 会报「[成功] 对象 N」而画面里少一个包——
      // 正是本轮要修的那类信息失真。
      const unresolvedSuffix = unresolved.length > 0
        ? `；无法确定库号：${unresolved.join('、')}`
        : '';
      const requestedGroupCount = prepared.length + prepareFailures.length;
      const succeededGroupCount = loadOutcome.succeeded.length;
      const hasAnyFailure = allFailures.length > 0 || unresolved.length > 0;
      // 部分成功口径：只要有一组没装成（含解析不出的 BRAN），就不能报「成功」——
      // 否则用户看到绿条、画面里却缺一个包。
      const partialPrefix = hasAnyFailure
        ? `[警告] ${requestedGroupCount + unresolved.length} 组中 ${succeededGroupCount} 组成功`
        : null;

      if (totalObjects === 0) {
        const noGeometryReason = firstNoGeometryReason
          ?? await describeNoGeometryReason(firstLoadRefno);
        const reason = noGeometryReason ? `原因：${noGeometryReason}` : '请检查左侧可见性或 Parquet 数据';
        // 一组都没装成时「未绘制实例」是错的说法（不是零几何，是没装上），
        // 且级别必须是 error：单 BRAN 装载抛错的旧行为就是 `[错误] 加载失败：…`。
        const allFailed = hasAnyFailure && succeededGroupCount === 0;
        if (allFailed) {
          const reasonText = failureText || `无法确定库号：${unresolved.join('、')}`;
          emitToast({
            message: `[错误] 加载失败：${reasonText}`,
            level: 'error',
          });
          consoleStore.addLog('error', `[show_refno] 加载失败：${reasonText}`);
        } else {
          emitToast({
            message: `${partialPrefix ?? '[警告]'} 加载结束但未绘制实例。${detail} ${reason}${groupSuffix}${failureSuffix}${unresolvedSuffix}`,
            level: 'warning',
          });
          consoleStore.addLog(
            'warning',
            `[show_refno] 加载结束但未绘制实例。${detail} ${reason}${groupSuffix}${failureSuffix}${unresolvedSuffix}`,
          );
        }
      } else if (partialPrefix) {
        emitToast({
          message: `${partialPrefix}。${detail}${groupSuffix}${failureSuffix}${unresolvedSuffix}`,
          level: 'warning',
        });
        consoleStore.addLog(
          'warning',
          `[show_refno] ${partialPrefix}。${detail}${failureSuffix}${unresolvedSuffix}`,
        );
      } else {
        emitToast({ message: detail, level: missingMesh404.size || missingRefnos.size ? 'warning' : 'success' });
      }
      console.log('[show_refno] ✅ 加载完成', {
        refnos: loadRefnos,
        groups: prepared.map(group => ({ dbno: group.dbno, refnos: group.refnos.length })),
        failedGroups: loadOutcome.failures.map(failure => failure.dbno),
        prepareFailedGroups: prepareFailures.map(failure => failure.dbno),
        sideEffectFailedGroups: loadOutcome.sideEffectFailures.map(failure => failure.dbno),
        unresolved,
        loadedObjects: totalObjects,
        loadedRefnos: totalLoadedRefnos,
        skippedRefnos: totalSkippedRefnos,
        missingMesh404: [...missingMesh404],
        missingNoGeo: [...missingNoGeo],
        missingMesh404Hashes: [...missingMesh404Hashes],
      });
    } catch (e) {
      // 这一轮没生效：允许同一列表再来一次（例如用户重新点追加）。
      lastShowRefnoKey = null;
      const msg = e instanceof Error ? e.message : String(e);
      console.error('[show_refno] 加载失败:', e);
      emitToast({ message: `[错误] 加载失败：${msg}`, level: 'error' });
    }
  };

  if (demoMode !== 'primitives') {
    showRefnoLocationHandler.value = () => {
      const version = ++showRefnoLoadVersion;
      showRefnoChain = showRefnoChain.then(() => runShowRefnoRound(version)).catch((e) => {
        console.error('[show_refno] 重载失败:', e);
      });
    };
    if (showRefno) showRefnoLocationHandler.value();
  }
  // show_dbnum URL 参数：整库显示（gen-model-v1：该库全部 SITE 逐个按祖先查 records，不生成。ADR 0069）。
  if (showDbnumValue !== null && !showRefno && demoMode !== 'primitives') {
    const dbno = showDbnumValue;
    if (Number.isFinite(dbno) && dbno > 0) {
      (async () => {
        const publishShowDbnumLoadResult = (payload: Record<string, unknown>) => {
          if (typeof window === 'undefined') return;
          (window as any).__dtxLastShowDbnumLoadResult = {
            dbno,
            updatedAt: new Date().toISOString(),
            ...payload,
          };
        };

        try {
          publishShowDbnumLoadResult({
            status: 'loading',
            refnoCount: 0,
            loadedRefnos: 0,
            skippedRefnos: 0,
            loadedObjects: 0,
            missingRefnos: 0,
            mesh404Refnos: 0,
            mesh404GeoHashes: 0,
            noGeoRowsRefnos: 0,
          });

          // 整库 = 该库全部 SITE 逐个按祖先查 records，分批装入（ADR 0069）；进度与收尾在 useModelGeneration 里。
          const generation = modelGenerationRef.value;
          if (!generation) throw new Error('模型加载器未初始化');
          emitToast({ message: `[信息] 正在从 gen-model 加载 dbnum=${dbno} 的全部 SITE…`, level: 'info' });
          const v1Result = await generation.showModelByDbnum(dbno, { flyTo: true });
          requestRender();
          publishShowDbnumLoadResult({
            status: !v1Result.loaded ? 'error' : v1Result.instanceCount === 0 ? 'empty' : v1Result.budgetLimited ? 'partial' : 'loaded',
            source: 'gen-model-v1',
            refnoCount: v1Result.refnoCount,
            loadedRefnos: v1Result.refnoCount,
            loadedObjects: v1Result.instanceCount,
            budgetLimited: v1Result.budgetLimited === true,
          });
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          publishShowDbnumLoadResult({ status: 'error', error: msg });
          console.error('[ViewerPanel] show_dbnum 加载失败:', e);
          emitToast({ message: `[错误] 加载失败：${msg}`, level: 'error' });
        }
      })();
    }
  }

  // debug_refno URL 参数：加载指定 refno 下的可见实例（如 debug_refno=24381_145018）
  const debugRefno = debugRefnoParam;
  if (debugRefno && !showDbnum && !showRefno && demoMode !== 'primitives') {
    // 支持 24381_145018 或 24381/145018 格式
    const refnoStr = toRefnoKey(debugRefno);
    (async () => {
      try {
        emitToast({ message: `[信息] 正在查询 ${refnoStr} 的可见实例…`, level: 'info' });
        console.log(`[debug_refno] refno=${refnoStr}`);

        // 1. 确保 db_meta_info 已加载，解析 refno → dbnum
        await ensureDbMetaInfoLoaded();
        let dbno: number;
        try {
          dbno = getDbnumByRefno(refnoStr);
        } catch {
          console.error(`[debug_refno] 无法解析 ${refnoStr} 的 dbnum`);
          emitToast({
            message: `[错误] 无法解析 dbnum（refno=${refnoStr}）`,
            level: 'error',
          });
          return;
        }
        console.log(`[debug_refno] refno=${refnoStr} → dbnum=${dbno}`);

        // 2. 查询该 refno 下的可见实例（经数据源端口：gen-model-v1 = 以节点为祖先查 records，不生成）
        // 取最新：开始取数之前先记下库的水位，装完登记（取早不取晚）
        const getWorkMarkOf = captureGetWorkWatermarks();
        const visResp = await getModelSource().tree.visibleInsts(refnoStr);
        const refnos = mergeRefnoEntries(refnoStr, visResp?.refnos ?? []);
        console.log(`[debug_refno] visible-insts 合并根节点后返回 ${refnos.length} 个 refno`, refnos.slice(0, 10));
        if (refnos.length === 0) {
          emitToast({
            message: `[警告] ${refnoStr} 下无可见实例（接口未返回子 refno）`,
            level: 'warning',
          });
          return;
        }
        emitToast({
          message: `[信息] 发现 ${refnos.length} 个实例，开始加载（dbnum=${dbno}）…`,
          level: 'info',
        });

        // 3. 加载实例到 DTX（gen-model-v1 按祖先查 records，不生成）
        const result = await loadDbnoInstancesForVisibleRefnosDtx(
          dtxLayer,
          dbno,
          refnos,
          {
            lodAssetKey: 'L1',
            debug: true,
            dataSource: 'gen-model-v1',
            forceReloadRefnos: refnos,
            replaceExistingObjects: true,
            includeOwnedTubings: true,
          }
        );
        (compat as any).__dtxAfterInstancesLoaded?.(dbno, refnos);
        // 取最新：这个直装的根登记在册，并记下它装了哪些构件
        noteGetWorkRoot(refnoStr, dbno, getWorkMarkOf(dbno), 'debug_refno');
        modelGenerationRef.value?.rememberLoadedRefnos(refnoStr, refnos);

        // 4. 自适应视角
        requestRender();
        fitDtxViewerToFocusBox(dtxViewer, dtxLayer, 0);
        requestRender();

        const dbg =
          `对象 ${result.loadedObjects}（${refnos.length} 个 refno，mesh 缺失 ${result.missingBreakdown.mesh404Refnos.length}，` +
          `无几何 ${result.missingBreakdown.noGeoRowsRefnos.length}）`;
        if (result.loadedObjects === 0) {
          emitToast({ message: `[警告] 加载结束但未绘制实例。${dbg}`, level: 'warning' });
        } else {
          emitToast({ message: `[成功] ${dbg}`, level: 'success' });
        }
        console.log('[debug_refno] ✅ 加载完成', result);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error('[debug_refno] 加载失败:', e);
        emitToast({ message: `[错误] debug_refno 加载失败：${msg}`, level: 'error' });
      }
    })();
  }

  const onControlsChange = () => {
    if (isRendering) {
      needsRender = true;
      return;
    }
    requestRender();
  };
  const onControlsStart = () => {
    orbitControlsHeld = true;
    dtxViewer.cancelFlyTo();
    supersedeCameraIntents();
  };
  const onControlsEnd = () => {
    orbitControlsHeld = false;
    if (dragDowngradeState.inGesture) scheduleFrame();
  };
  const onWindowBlur = () => {
    const wasHeld = orbitControlsHeld || gizmoHeld;
    orbitControlsHeld = false;
    gizmoHeld = false;
    if (wasHeld && dragDowngradeState.inGesture) scheduleFrame();
  };
  dtxViewer.controls.addEventListener('change', onControlsChange);
  dtxViewer.controls.addEventListener('start', onControlsStart);
  dtxViewer.controls.addEventListener('end', onControlsEnd);
  window.addEventListener('blur', onWindowBlur);
  offControlsChange = () => {
    dtxViewer.controls.removeEventListener('change', onControlsChange);
    dtxViewer.controls.removeEventListener('start', onControlsStart);
    dtxViewer.controls.removeEventListener('end', onControlsEnd);
    window.removeEventListener('blur', onWindowBlur);
  };

  // gizmo 交互/动画期间需要持续触发渲染（否则按需渲染会"停帧"）
  if (dtxViewer.gizmo) {
    const onGizmoChange = () => requestRender();
    const onGizmoStart = () => {
      gizmoHeld = true;
      dtxViewer.cancelFlyTo();
      supersedeCameraIntents();
      pivotControllerRef.value?.cancelActiveGesture();
      requestRender();
    };
    const onGizmoEnd = () => {
      gizmoHeld = false;
      requestRender();
    };
    dtxViewer.gizmo.addEventListener('change', onGizmoChange);
    dtxViewer.gizmo.addEventListener('start', onGizmoStart);
    dtxViewer.gizmo.addEventListener('end', onGizmoEnd);
    offGizmoEvents = () => {
      try {
        dtxViewer.gizmo?.removeEventListener('change', onGizmoChange);
        dtxViewer.gizmo?.removeEventListener('start', onGizmoStart);
        dtxViewer.gizmo?.removeEventListener('end', onGizmoEnd);
      } catch {
        // ignore
      }
    };
  }

  selectionController.on('selectionChanged', () => requestRender());
  selectionController.on('flyTo', (ev: any) => {
    if (!ev?.position || !ev?.target) return;
    dtxViewer.flyTo(ev.position, ev.target, { duration: ev.duration });
  });

  // 焦点控制器的鼠标与滚轮接线（捕获阶段先于 OrbitControls）：按下只登记，OrbitControls 认了这次按下才算数
  offPivotEvents = bindDynamicPivotToCanvas({
    canvas,
    controls: dtxViewer.controls,
    getController: () => pivotControllerRef.value,
    isSuspended: isModelUnitSplitCompareReady,
  });

  const onXeokitToolsPointerDown = (e: PointerEvent) => {
    if (isModelUnitSplitCompareReady()) return;
    xeokitMeasurementToolsRef.value?.onCanvasPointerDown(canvas, e);
  };
  const onXeokitToolsPointerMove = (e: PointerEvent) => {
    if (isModelUnitSplitCompareReady()) return;
    xeokitMeasurementToolsRef.value?.onCanvasPointerMove(canvas, e);
  };
  const onXeokitToolsPointerUp = (e: PointerEvent) => {
    if (isModelUnitSplitCompareReady()) return;
    xeokitMeasurementToolsRef.value?.onCanvasPointerUp(canvas, e);
  };
  const onXeokitToolsPointerCancel = (e: PointerEvent) => {
    xeokitMeasurementToolsRef.value?.onCanvasPointerCancel(canvas, e);
  };

  canvas.addEventListener('pointerdown', onXeokitToolsPointerDown);
  canvas.addEventListener('pointermove', onXeokitToolsPointerMove);
  canvas.addEventListener('pointerup', onXeokitToolsPointerUp);
  canvas.addEventListener('pointercancel', onXeokitToolsPointerCancel);

  offXeokitToolsInput = () => {
    canvas.removeEventListener('pointerdown', onXeokitToolsPointerDown);
    canvas.removeEventListener('pointermove', onXeokitToolsPointerMove);
    canvas.removeEventListener('pointerup', onXeokitToolsPointerUp);
    canvas.removeEventListener('pointercancel', onXeokitToolsPointerCancel);
  };

  // 兼容：批注/脚本会 dispatch showModelByRefnos，Viewer 侧统一接住并按需加载
  let showModelQueue: Promise<void> = Promise.resolve();
  const handleShowModelByRefnos = (ev: Event) => {
    if (demoMode === 'primitives') {
      console.warn(
        '[ViewerPanel] dtx_demo=primitives 模式下忽略 showModelByRefnos',
      );
      return;
    }
    const detail = (
            ev as CustomEvent<{ refnos?: unknown; regenModel?: boolean; refreshModel?: boolean; dbnum?: number; sesno?: number }>
    ).detail;
    const raw = (detail as any)?.refnos;
    const refnos = Array.isArray(raw)
      ? raw
        .map((r: unknown) => String(r || '').replace(/\//g, '_'))
        .filter(Boolean)
      : [];
    if (refnos.length === 0) return;

    const unique = Array.from(new Set(refnos));
    const flyTo = !!(detail as any)?.flyTo;
    const highlight = !!(detail as any)?.highlight;
    // U0 回执守卫（useViewerContext.showModelByRefnosWithAck 的 shouldApply）：模型照常加载，
    // 但相机 / 高亮 / 选择在加载完那一刻再问一次调用方「还该动吗」——用户已切到别的任务就不动视口。
    const shouldApplyRaw = (detail as any)?.shouldApply;
    const shouldApply: (() => boolean) | null = typeof shouldApplyRaw === 'function' ? shouldApplyRaw : null;
    const applyAllowed = () => (shouldApply ? shouldApply() !== false : true);
    let suppressed = false;
    const requestIdRaw = (detail as any)?.requestId;
    const requestId =
            typeof requestIdRaw === 'string'
              ? requestIdRaw.trim()
              : String(requestIdRaw || '').trim();
    const hasRequestId = requestId.length > 0;
    console.info('[vis][event] showModelByRefnos', {
      raw_refno_count: refnos.length,
      unique_refno_count: unique.length,
      regenModel: !!(detail as any)?.regenModel,
      flyTo,
      highlight,
      requestId: hasRequestId ? requestId : undefined,
    });
    consoleStore.addLog(
      'info',
      `[vis][event] showModelByRefnos raw_refno_count=${refnos.length} unique_refno_count=${unique.length} regenModel=${(detail as any)?.regenModel ? 1 : 0} flyTo=${flyTo ? 1 : 0} highlight=${highlight ? 1 : 0}`,
    );
    const mg = modelGenerationRef.value;
    if (!mg) {
      // 模型加载器没就绪也回执：否则 showModelByRefnosWithAck 的等待方会空等到超时，
      // 且控制台只有一行事件日志、看不出丢弃原因。
      consoleStore.addLog('warning', '[vis][event] showModelByRefnos 丢弃：模型加载器尚未就绪');
      if (hasRequestId) {
        window.dispatchEvent(
          new CustomEvent('showModelByRefnosDone', {
            detail: {
              requestId,
              requested: unique,
              ok: [],
              fail: unique.map((r) => ({ refno: r, error: '模型加载器尚未就绪' })),
              error: '模型加载器尚未就绪',
              suppressed: false,
            },
          }),
        );
      }
      return;
    }
    const dtxLayer = dtxLayerRef.value;

    const debugState: {
            runId: string;
            status: 'running' | 'done';
            requested: string[];
            ok: string[];
            fail: { refno: string; error: string | null; status: string }[];
            items: {
                refno: string;
                ok: boolean;
                error: string | null;
                status: string;
                loadDebug: any | null;
                dtxStatsBefore: any | null;
                dtxStatsAfter: any | null;
            }[];
            startedAt: number;
            finishedAt: number | null;
            error: string | null;
        } = {
          runId: `${Date.now()}_${Math.random().toString(16).slice(2)}`,
          status: 'running',
          requested: unique,
          ok: [],
          fail: [],
          items: [],
          startedAt: Date.now(),
          finishedAt: null,
          error: null,
        };
    if (isDev) {
      (window as any).__dtxShowModelByRefnos = debugState;
    }

    showModelQueue = showModelQueue
      .then(async () => {
        // 带守卫的单构件飞行不在加载里飞（那时还没法核对），加载完再核一次、自己飞
        const singleFlyTo = !highlight && flyTo && unique.length === 1;
        // 相机意图戳：开始加载前盖一次，落地时核对。与上面的 shouldApply 不是一回事——
        // 那个管「这条任务回执还该不该生效」，这个只管「相机还该不该动」。
        const cameraStamp = beginCameraIntent();
        // 一次事件重载几个根（状态栏的「重载」、重新部署后的重装）：这几个根共用一份账，
        // 先重载的根刚装上的构件，后重载的根不当成「我名下已经没有的」撤掉（构件在两个根之间挪了位置时会丢）
        const reloadRound = (detail as any)?.refreshModel ? createModelReloadRound() : undefined;
        const useBatchPrewarm = unique.length > 1 && !(detail as any)?.regenModel && !(detail as any)?.refreshModel;
        let linesPreloaded = false;
        if (useBatchPrewarm) {
          try {
            await ensureDbMetaInfoLoaded().catch(() => undefined);
            const genSource = getGenModelV1ModelSource();
            const uniqueSet = new Set(unique);
            const seenGeoByDb = new Map<number, Set<string>>();
            const meshPrefetches: Promise<unknown>[] = [];
            const fallbackDb = Number(activeDbno ?? 0) || 0;
            const onRecordPage = dtxLayer
              ? (items: readonly { refno?: string; owner?: string | null; insts?: readonly { geo_hash?: string | null }[] }[]) => {
                const byDb = new Map<number, string[]>();
                for (const item of items) {
                  const db = getDbnumByRefno(String(item.refno ?? ''))
                      ?? (item.owner ? getDbnumByRefno(String(item.owner)) : null)
                      ?? fallbackDb;
                  if (!db || db <= 0) continue;
                  let seenSet = seenGeoByDb.get(db);
                  if (!seenSet) {
                    seenSet = new Set<string>();
                    seenGeoByDb.set(db, seenSet);
                  }
                  let list = byDb.get(db);
                  for (const inst of item.insts ?? []) {
                    const hash = String(inst.geo_hash ?? '').trim();
                    if (!hash || seenSet.has(hash)) continue;
                    seenSet.add(hash);
                    if (!list) {
                      list = [];
                      byDb.set(db, list);
                    }
                    list.push(hash);
                  }
                }
                for (const [db, hashes] of byDb) {
                  if (hashes.length > 0) {
                    meshPrefetches.push(prefetchDtxGeometries(dtxLayer, db, hashes, 'L1'));
                  }
                }
              }
              : undefined;

            const lineTask = lineOverlayLayerRef.value
              ? fetchModelLinesForRoots(unique)
                .then((groups) => {
                  const layer = lineOverlayLayerRef.value;
                  if (!layer) return;
                  const byDbno = new Map<number, typeof groups>();
                  for (const g of groups) {
                    const list = byDbno.get(g.dbnum) ?? [];
                    list.push(g);
                    byDbno.set(g.dbnum, list);
                  }
                  const rootTag = unique.join(',');
                  for (const [lineDbno, dbGroups] of byDbno) {
                    const segs = layer.setRootLines(lineDbno, rootTag, dbGroups);
                    if (segs > 0) {
                      (compatViewerRef.value as any)?.__dtxAfterLinesLoaded?.(lineDbno, { autoFit: false });
                    }
                  }
                  linesPreloaded = true;
                })
                .catch((err) => {
                  console.warn('[ViewerPanel] batch model lines prewarm failed:', err);
                })
              : Promise.resolve();

            const firstPass = await genSource.records.prewarmAncestors(unique, { onRecordPage });
            const extraOwners = firstPass.generationRoots.filter((owner) => owner && !uniqueSet.has(owner));
            if (extraOwners.length > 0) {
              await genSource.records.prewarmAncestors(extraOwners, { onRecordPage });
            }

            const missingTypeInfo = unique.filter((r) => {
              const entries = genSource.records.peek(r);
              if (!entries || entries.length === 0) return true;
              if (entries.some((entry) => String(entry.uniforms?.noun ?? '').trim().toUpperCase() === 'TUBI')) return false;
              const ownerRefno = String(entries[0]?.uniforms?.owner_refno ?? '').trim();
              const ownerNoun = String(entries[0]?.uniforms?.owner_noun ?? '').trim().toUpperCase();
              if (ownerNoun === 'BRAN' || ownerNoun === 'HANG') return false;
              if (ownerRefno) {
                const ownerEntries = genSource.records.peek(ownerRefno);
                if (ownerEntries?.some((entry) => String(entry.uniforms?.noun ?? '').trim().toUpperCase() === 'TUBI')) return false;
              }
              return true;
            });
            const typeInfoTask = missingTypeInfo.length > 0
              ? mapWithConcurrency(missingTypeInfo, 6, (r) => genSource.attributes.typeInfo(r).catch(() => undefined))
              : Promise.resolve();

            await Promise.all([lineTask, typeInfoTask, ...meshPrefetches]);
          } catch (err) {
            console.warn('[ViewerPanel] batch prewarm failed, falling back to per-refno load:', err);
          }
        }
        for (const r of unique) {
          const dtxStatsBefore =
                        (dtxLayer as any)?.getStats?.() ?? null;
          // `showModelByRefnos {dbnum, sesno}` 把某版本装进主图层的那条路 2026-09-18 删了（Q18）：
          // 版本只在隔离图层里看（单视口切换 / 双视口分屏），主层装旧版本会跟「最新环境模型」打架。
          const ok = await mg.showModelByRefno(r, {
            flyTo: singleFlyTo && !shouldApply,
            regenerate: !!(detail as any)?.regenModel,
            refresh: !!(detail as any)?.refreshModel,
            round: reloadRound,
            ...(useBatchPrewarm ? { quiet: true, skipNodeStatusProbe: true } : {}),
            ...(linesPreloaded ? { skipOverlayLines: true } : {}),
          });
          const loadDebug = mg.lastLoadDebug?.value ?? null;
          const dtxStatsAfter =
                        (dtxLayer as any)?.getStats?.() ?? null;
          if (ok) {
            debugState.ok.push(r);
          } else {
            debugState.fail.push({
              refno: r,
              error: mg.error.value || null,
              status: mg.statusMessage.value || '',
            });
          }
          debugState.items.push({
            refno: r,
            ok,
            error: mg.error.value || null,
            status: mg.statusMessage.value || '',
            loadDebug,
            dtxStatsBefore,
            dtxStatsAfter,
          });
        }

        // flyTo 对批量同样成立（房间「加载模型」一次几十个 refno）：单构件不带守卫的已经在加载里飞过，
        // 其余情况（多构件批次、或带 U0 守卫的单构件）统一按成功集合的并集 AABB 在这里飞。
        if (!highlight && flyTo && debugState.ok.length > 0 && !(singleFlyTo && !shouldApply)) {
          const compat = compatViewerRef.value;
          if (!applyAllowed()) {
            suppressed = true;
          } else if (!isCameraIntentCurrent(cameraStamp)) {
            // 加载期间用户已经发起过更新的取景（按了 F / 点了别处定位）：模型照常装，相机不动
            suppressed = true;
          } else if (compat) {
            compat.scene.ensureRefnos(debugState.ok);
            const aabb = compat.scene.getAABB(debugState.ok);
            if (aabb) compat.cameraFlight.flyTo({ aabb, duration: 0.8, fit: true });
          }
        }
        if (highlight && debugState.ok.length > 0) {
          const compat = compatViewerRef.value;
          if (!applyAllowed()) {
            suppressed = true;
          } else if (compat) {
            applyLoadedModelHighlight({
              viewer: compat,
              refnos: debugState.ok,
              flyTo,
              setSelectedRefnos: (refnos) => selectionStore.setSelectedRefnos(refnos),
            });
          }
        }
        if (highlight && debugState.fail.length > 0) {
          debugState.error = debugState.ok.length > 0
            ? `${debugState.fail.length} 个关联元素加载失败，已高亮其余元素`
            : '关联元素全部加载失败';
        }
      })
      .catch((e) => {
        console.warn('[ViewerPanel] showModelByRefnos failed', e);
        debugState.error = e instanceof Error ? e.message : String(e);
      })
      .finally(() => {
        debugState.status = 'done';
        debugState.finishedAt = Date.now();
        // 供外部 await：只在明确传入 requestId 时派发，避免影响既有调用方（批注/脚本）。
        if (hasRequestId) {
          window.dispatchEvent(
            new CustomEvent('showModelByRefnosDone', {
              detail: {
                requestId,
                requested: unique,
                ok: debugState.ok,
                fail: debugState.fail,
                error: debugState.error,
                suppressed,
              },
            }),
          );
        }
        requestRender();
      });
  };
  window.addEventListener('showModelByRefnos', handleShowModelByRefnos);
  offShowModelByRefnos = () =>
    window.removeEventListener(
      'showModelByRefnos',
      handleShowModelByRefnos,
    );

  window.addEventListener(MODEL_UNIT_VERSION_COMPARE_EVENT, handleModelUnitVersionCompare);
  offModelUnitVersionCompare = () =>
    window.removeEventListener(MODEL_UNIT_VERSION_COMPARE_EVENT, handleModelUnitVersionCompare);

  // 拖动浏览：面板在 `ModelUnitVersionComparePanel`，三维控制器在这里，两边经 window 事件交接接口
  window.addEventListener(MODEL_VERSION_BROWSE_EVENT, handleVersionBrowseEvent);
  offVersionBrowse = () => window.removeEventListener(MODEL_VERSION_BROWSE_EVENT, handleVersionBrowseEvent);
  // 面板可能比视口先挂载：先把接口挂在一处，等它来 attach 时立刻回话；
  // 反过来（面板已经发过 attach 但当时没人在听）这里主动广播一次，把它接上。
  pendingVersionBrowseApi = modelUnitCompare;
  respondVersionBrowseApi(modelUnitCompare);

  function renderPtsetEntries(contextRefno: string, entries: { refno: string; response: PtsetResponse }[]) {
    // 解构出 first 后单独判空：上面的 length 守卫不收窄解构结果
    const [first, ...rest] = entries;
    if (first === undefined) return;
    ptsetVis.setPanelContext(contextRefno);
    ptsetVis.renderPtset(first.refno, first.response);
    for (const item of rest) {
      ptsetVis.appendPtset(item.refno, item.response, { setCurrent: false });
    }
    ptsetVis.flyToPtset();
    requestRender();
  }

  offPtsetWatch = watch(
    () => store.ptsetVisualizationRequest.value,
    async (request) => {
      if (!request) return;

      try {
        emitToast({ message: `正在加载点集数据: ${request.refno}` });
        // ptset 按需获取：尽量带上 dbno + batch_id（来自 meta_{dbno}.json）以确保与当前模型快照一致。
        const normalized = toRefnoKey(request.refno);
        const refnoKey = normalizeRefnoKeyLike(request.refno) || request.refno;
        ptsetVis.setPanelContext(refnoKey);
        let dbno: number | null = null;
        try {
          dbno = getDbnumByRefno(normalized);
        } catch {
          dbno = null;
        }
        if (dbno == null) {
          emitToast({ message: `无法从 refno=${refnoKey} 解析 dbno，无法查询 ptset` });
          return;
        }

        // 取数走 ModelSource.keypoints 端口（gen-model-v1 `element/ptset`，成员点集 `include_members` 一次回）。
        const modelSource = getModelSource();
        const { entries, self, memberErrors } = await collectPtsetEntries(
          { keypoints: modelSource.keypoints },
          dbno,
          refnoKey,
        );

        if (entries.length === 1 && entries[0]!.refno === refnoKey) {
          renderPtsetEntries(refnoKey, entries);
          emitToast({ message: `已显示 ${entries[0]!.response.ptset.length} 个连接点` });
        } else if (entries.length > 0) {
          renderPtsetEntries(refnoKey, entries);
          const pointCount = entries.reduce((sum, item) => sum + item.response.ptset.length, 0);
          emitToast({
            message: `当前构件自身无 ptset，已显示 ${entries.length} 个子元件 ${pointCount} 个连接点`,
          });
        } else {
          const errorMsg = self.error_message || memberErrors[0] || '未找到点集数据';
          emitToast({ message: errorMsg });
          console.warn('[ptset]', errorMsg);
        }
      } catch (error) {
        console.error('[ptset] Failed to load ptset:', error);
        emitToast({ message: '加载点集数据失败' });
      } finally {
        store.clearPtsetVisualizationRequest();
      }
    },
    { immediate: true },
  );

  offRibbonCommand = onCommand(handleRibbonCommand);
  window.addEventListener('openSpatialQuery', handleOpenSpatialQueryEvent as EventListener);
  offOpenSpatialQuery = () => window.removeEventListener('openSpatialQuery', handleOpenSpatialQueryEvent as EventListener);
  window.addEventListener('openModelGeneration', handleOpenModelGenerationEvent as EventListener);
  offOpenModelGeneration = () => window.removeEventListener('openModelGeneration', handleOpenModelGenerationEvent as EventListener);
  window.addEventListener('openProjectRedeploy', handleOpenProjectRedeployEvent);
  window.addEventListener('openProjectSettings', handleOpenProjectSettingsEvent);
  offOpenProjectDialogs = () => {
    window.removeEventListener('openProjectRedeploy', handleOpenProjectRedeployEvent);
    window.removeEventListener('openProjectSettings', handleOpenProjectSettingsEvent);
  };
  initializeSpatialQueryFromUrl(window.location.search, spatialQueryStore, openSpatialQueryDrawer);

  const onDocPointerDown = (ev: PointerEvent) => {
    if (measureMenuOpen.value || toolbarSettingsOpen.value) {
      const target = ev.target as Element | null;
      if (!target?.closest('.viewer-tool-popup, .viewer-tools [aria-expanded]')) closeToolbarMenus();
    }
  };
  document.addEventListener('pointerdown', onDocPointerDown, true);
  offDocPointerDown = () => {
    document.removeEventListener('pointerdown', onDocPointerDown, true);
  };

  const onKeydown = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape' && (measureMenuOpen.value || toolbarSettingsOpen.value)) {
      if (measureMenuOpen.value) measureTrigger.value?.focus();
      closeToolbarMenus();
      return;
    }
    const target = ev.target as HTMLElement | null;
    const tag = target?.tagName?.toLowerCase() ?? '';
    if (ev.defaultPrevented || ev.isComposing) return;
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;
    // 让键盘用户能在面板中移动焦点并激活按钮，避免同时确认拾取或重复测量。
    if (ev.key !== 'Escape' && target?.closest?.('button, summary, [role="button"], .measure-pane')) return;

    const dimensionResult = dimensionSystem?.pointer.keyDown(ev);
    if (dimensionResult?.consumed) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      requestRender();
      return;
    }

    if (ev.key === 'Escape') {
      // 在点选/框选 refno 模式中，Escape 取消当前拾取步骤
      if (store.toolMode.value === 'pick_refno' || store.toolMode.value === 'pick_refno_box') {
        store.cancelPickRefno();
        return;
      }
      // 云线是多步创建，Esc 先按步回退（拖框预览 → 锚点），退无可退才退出工具。
      // 吞掉事件：AnnotationOverlayBar 的 Esc 也挂在 window 上，不挡住会一次退两层。
      if (store.toolMode.value === 'annotation_cloud' && toolsRef.value?.rollbackCloudCreationStep?.()) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        requestRender();
        return;
      }
      if (
        store.toolMode.value === 'annotation' ||
        store.toolMode.value === 'annotation_cloud' ||
        store.toolMode.value === 'annotation_rect' ||
        store.toolMode.value === 'annotation_obb'
      ) {
        store.setToolMode('none');
        requestRender();
        return;
      }
      if (
        store.toolMode.value === 'xeokit_measure_distance' ||
        store.toolMode.value === 'xeokit_measure_angle' ||
        store.toolMode.value === 'xeokit_measure_elevation_point' ||
        store.toolMode.value === 'xeokit_measure_elevation_delta'
      ) {
        if (xeokitMeasurementToolsRef.value?.reset()) return;
        exitXeokitMeasureMode();
        return;
      }
      try {
        toolsRef.value?.cancelMeasurementInteraction?.();
      } catch {
        // ignore
      }
      requestRender();
      return;
    }

    if (ev.key === 'Tab' && store.toolMode.value === 'pick_refno') {
      // 光标处有多个重叠构件时，Tab / Shift+Tab 在候选之间轮换，替换当前已拾取的那个
      if (toolsRef.value?.cyclePickCandidate?.(ev.shiftKey ? -1 : 1)) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        requestRender();
        return;
      }
    }

    if (ev.key === 'Enter') {
      // 在 pick_refno 模式中，Enter 确认拾取结果
      if (store.toolMode.value === 'pick_refno') {
        store.confirmPickRefno();
        return;
      }
    }

    if (ev.key === ' ' || ev.code === 'Space') {
      // E3D Repeat Measure：空格以上一条距离的终点为起点继续测量
      if (store.toolMode.value === 'xeokit_measure_distance') {
        const repeated = xeokitMeasurementToolsRef.value?.repeatLastDistanceMeasurement?.();
        if (repeated) {
          ev.preventDefault();
          requestRender();
          return;
        }
      }
    }

    if (ev.key === 'Delete' || ev.key === 'Backspace') {
      const xeokitMid = store.activeXeokitMeasurementId.value;
      if (xeokitMid) {
        try {
          xeokitMeasurementToolsRef.value?.removeMeasurement(xeokitMid);
        } catch {
          // ignore
        }
        requestRender();
        return;
      }

      const mid = store.activeMeasurementId.value;
      if (mid) {
        try {
          toolsRef.value?.removeMeasurement(mid);
        } catch {
          // ignore
        }
        requestRender();
        return;
      }

    }
  };
  window.addEventListener('keydown', onKeydown);
  offKeydown = () => window.removeEventListener('keydown', onKeydown);

  resizeObserver = new ResizeObserver(() => {
    handleResize();
    alignMeasureMenu();
  });
  resizeObserver.observe(container);
  handleResize();

  attachPicking();
  attachToolsInput();
  canvas.addEventListener('pointermove', onDimensionHoverPointerMove, true);
  canvas.addEventListener('pointerleave', onDimensionHoverPointerLeave, true);
  canvas.addEventListener('pointercancel', onDimensionHoverPointerLeave, true);
  window.addEventListener('blur', onDimensionHoverPointerLeave);
  window.addEventListener('popstate', handleMbdLocationChange);
  window.addEventListener('mbd-focus', focusMbdRecord);
  window.addEventListener('mbd-retry-failed', retryMbdFailures);
  await initializeDimensionViewport();
  requestRender();
});

onUnmounted(() => {
  viewerContext.viewerError.value = null;
  dimensionMountDisposed = true;
  window.removeEventListener('popstate', handleMbdLocationChange);
  window.removeEventListener('mbd-focus', focusMbdRecord);
  window.removeEventListener('mbd-retry-failed', retryMbdFailures);
  showRefnoLocationHandler.value = null;
  showRefnoLoadVersion += 1;
  stopMbdGenerationWatch();
  mbdExternalSync.invalidate();
  dimensionInitializationVersion += 1;
  lastMeasurementScene = lastMeasurementViewport = undefined;
  dimensionSystem?.dispose();
  dimensionSystem = null;
  delete (window as any).__dimensionFrameStats;
  stopLocalDimensionAutosave();
  offDimensionReviewBinding?.();
  offDimensionReviewBinding = null;
  offDimensionSelectionBinding?.();
  offDimensionSelectionBinding = null;
  offPipeFocusBinding?.();
  offPipeFocusBinding = null;
  offDimensionHoverBinding?.();
  offDimensionHoverBinding = null;
  dimensionHoverTooltip.value = null;
  mainCanvas.value?.removeEventListener('pointermove', onDimensionHoverPointerMove, true);
  mainCanvas.value?.removeEventListener('pointerleave', onDimensionHoverPointerLeave, true);
  mainCanvas.value?.removeEventListener('pointercancel', onDimensionHoverPointerLeave, true);
  window.removeEventListener('blur', onDimensionHoverPointerLeave);
  offViewerRightClickMenu?.();
  offViewerRightClickMenu = null;
  closeMeasurementContextMenu();
  closeObjectContextMenu();
  if (rafId !== null) {
    window.cancelAnimationFrame(rafId);
    rafId = null;
  }
  clearDragDowngradeTimer();
  dragDowngradeState = createDragDowngradeState();
  dragDowngradeLevel = 0;
  lastFrameTiming = null;
  if (refreshProbeTimer !== null) {
    clearTimeout(refreshProbeTimer);
    refreshProbeTimer = null;
  }
  cullDragApplied = false;
  dragPoseTracker.reset();
  orbitControlsHeld = false;
  gizmoHeld = false;
  detachPicking();
  detachToolsInput();
  offXeokitToolsInput?.();
  offXeokitToolsInput = null;

  offControlsChange?.();
  offControlsChange = null;

  offPivotEvents?.();
  offPivotEvents = null;

  offGizmoEvents?.();
  offGizmoEvents = null;

  offAnnotationInteraction?.();
  offAnnotationInteraction = null;

  offAnnotationVectorTextRebuilt?.();
  offAnnotationVectorTextRebuilt = null;

  offShowModelByRefnos?.();
  offShowModelByRefnos = null;

  offModelUnitVersionCompare?.();
  offModelUnitVersionCompare = null;
  offVersionBrowse?.();
  offVersionBrowse = null;
  pendingVersionBrowseApi = null;
  clearModelUnitVersionCompare();

  offOpenSpatialQuery?.();
  offOpenSpatialQuery = null;
  offOpenModelGeneration?.();
  offOpenModelGeneration = null;
  offOpenProjectDialogs?.();
  offOpenProjectDialogs = null;

  offPtsetWatch?.();
  offPtsetWatch = null;

  offBranClearanceWatch?.();
  offBranClearanceWatch = null;

  try {
    ptsetVisRef.value?.clearAll();
  } catch {
    // ignore
  }
  ptsetVisRef.value = null;

  try {
    clearBranClearanceAnnotations();
  } catch {
    // ignore
  }

  // 仅清理引用（useAnnotationThree 内部已注册 onUnmounted 执行 dispose）
  annotationSystemRef.value = null;

  try {
    xeokitMeasurementToolsRef.value?.dispose();
  } catch {
    // ignore
  }
  xeokitMeasurementToolsRef.value = null;

  try {
    toolsRef.value?.dispose();
  } catch {
    // ignore
  }
  toolsRef.value = null;

  resizeObserver?.disconnect();
  resizeObserver = null;

  offRibbonCommand?.();
  offRibbonCommand = null;

  offDocPointerDown?.();
  offDocPointerDown = null;

  offKeydown?.();
  offKeydown = null;

  try {
    selectionControllerRef.value?.dispose();
  } catch {
    // ignore
  }
  selectionControllerRef.value = null;

  try {
    globalEdgeOverlayRef.value?.dispose();
  } catch {
    // ignore
  }
  globalEdgeOverlayRef.value = null;

  configureDtxLod1Backfill({ enabled: false });
  viewCullControllerRef.value = null;

  try {
    pivotControllerRef.value?.dispose();
  } catch {
    // ignore
  }
  pivotControllerRef.value = null;

  try {
    cadGridRef.value?.dispose();
  } catch {
    // ignore
  }
  cadGridRef.value = null;

  try {
    lineOverlayLayerRef.value?.dispose();
  } catch {
    // ignore
  }
  lineOverlayLayerRef.value = null;

  try {
    dtxLayerRef.value?.dispose();
  } catch {
    // ignore
  }
  dtxLayerRef.value = null;

  for (const layer of showDbnumExtraDtxLayers.splice(0)) {
    try {
      layer.dispose();
    } catch {
      // ignore
    }
  }
  // 实例缓存里登记的「已加载」refno 指向刚释放的层；留着会让新层装载整批跳过、画布空白
  invalidateDtxLoaderCaches();

  try {
    sglPipelineRef.value?.dispose();
  } catch {
    // ignore
  }
  sglPipelineRef.value = null;
  sglLookDisposed = true;
  try {
    sglEnvCubeRef.value?.dispose();
  } catch {
    // ignore
  }
  sglEnvCubeRef.value = null;

  try {
    dtxViewerRef.value?.dispose();
  } catch {
    // ignore
  }
  dtxViewerRef.value = null;

  try {
    clearanceXraySync.stop();
    compatViewerRef.value?.scene.setAutoFocusTransparencyEnabled(false);
    compatViewerRef.value?.scene.dispose();
  } catch {
    // ignore
  }
  compatViewerRef.value = null;
  setGenModelV1LoadedProbe(null);
  // 场景没了：已加载节点表（各节点「装的时候是哪一版」）与视口自动对焦状态跟着撤掉
  resetLoadedNodes();
  dtxLoadViewportState.reset();
  unregisterSceneForGetWork();
  try {
    delete (window as any).__xeokitViewer;
    delete (window as any).__dtxViewer;
    delete (window as any).__dtxPivot;
    delete (window as any).__dtxViewCull;
    delete (window as any).__dtxLayer;
    delete (window as any).__viewerContext;
    delete (window as any).__viewerToolStore;
    delete (window as any).__xeokitMeasurementTools;
    delete (window as any).__viewerTools;
    delete (window as any).__viewer;
    delete (window as any).__dtxShowDbnumLayers;
    delete (window as any).__dtxShowDbnumExtraLayers;
  } catch {
    // ignore
  }
  viewerContext.viewerRef.value = null;
  viewerContext.overlayContainerRef.value = null;
  viewerContext.tools.value = null;
  viewerContext.xeokitMeasurementTools.value = null;
  viewerContext.ptsetVis.value = null;
  viewerContext.annotationSystem.value = null;
});
</script>

<template>
  <div class="viewer-workspace">
    <div v-show="modelUnitCompareState?.viewMode !== 'split'"
      ref="toolbarRef"
      class="viewer-tools"
      @pointerdown.stop
      @wheel.stop>
      <div class="viewer-commands" role="group" aria-label="三维工具" @scroll="alignMeasureMenu">
        <button type="button" title="隐藏选中对象" aria-label="隐藏选中对象" @click.stop="hideSelected">
          <EyeOff /><span>隐藏</span>
        </button>
        <button type="button" title="显示选中对象" aria-label="显示选中对象" @click.stop="showSelected">
          <Eye /><span>显示</span>
        </button>
        <button type="button" title="透视选中构件" aria-label="选中对象透视" @click.stop="toggleXraySelected">
          <ScanEye /><span>透视</span>
        </button>
        <button type="button" title="全部隐藏" aria-label="全部隐藏" @click.stop="hideAll">
          <EyeClosed /><span>全部隐藏</span>
        </button>
        <div class="tool-divider" />
        <button type="button" title="定位并显示选中对象" aria-label="定位并显示选中对象" @click.stop="locateShowSelected">
          <Focus /><span>定位</span>
        </button>
        <button type="button" :aria-pressed="focusTransparencyEnabled"
          title="选中聚焦半透明" aria-label="选中聚焦半透明"
          @click.stop="onFocusTransparencyEnabledChange(!focusTransparencyEnabled)">
          <Aperture /><span>聚焦</span>
        </button>
        <button type="button" :aria-pressed="civilGlobalTranslucentEnabled"
          title="全局土建半透明" aria-label="全局土建半透明"
          data-testid="toolbar-civil-global-translucent"
          @click.stop="onCivilGlobalTranslucentChange(!civilGlobalTranslucentEnabled)">
          <Layers /><span>土建半透明</span>
        </button>
        <div class="tool-divider" />
        <button ref="measureTrigger" type="button" title="测量" aria-label="测量"
          :aria-pressed="isMeasureModeActive || componentToWallClearance.picking.value || pipeDistDrawerOpen" :aria-expanded="measureMenuOpen"
          @click.stop="toggleMeasureMenu">
          <Ruler /><span>测量</span><ChevronDown class="tool-chevron" />
        </button>
        <button type="button" title="空间查询" aria-label="空间查询" :aria-pressed="spatialQueryOpen"
          @click.stop="onToolbarSpatialQueryClick">
          <Search /><span>空间查询</span>
        </button>
      </div>
      <button type="button" class="viewer-settings-button" title="视图设置" aria-label="视图设置"
        :aria-expanded="toolbarSettingsOpen" @click.stop="toggleToolbarSettings">
        <Settings />
      </button>
      <div v-if="measureMenuOpen" class="viewer-tool-popup measure-options"
        :style="{ left: `clamp(0px, ${measureMenuLeft}px, 100% - 156px)` }"
        data-testid="left-measure-menu">
        <div v-for="group in MEASUREMENT_GROUPS" :key="group.id" role="group" :aria-label="group.label">
          <button v-for="item in group.items" :key="item.id" type="button"
            :aria-pressed="isMeasurementCommandActive(item.commandId)"
            @click.stop="runMeasurementCommand(item.commandId)">
            <component :is="ribbonIcons[item.icon]" />
            <span>{{ item.label }}</span>
          </button>
        </div>
      </div>
      <div v-if="toolbarSettingsOpen" class="viewer-tool-popup viewer-settings"
        data-testid="left-settings-popup">
        <div class="text-sm font-medium">视图设置</div>

        <div class="mt-3 space-y-3">
          <!-- 背景切换 -->
          <div class="space-y-1">
            <label class="text-xs text-muted-foreground">场景背景</label>
            <div class="flex flex-wrap gap-1.5">
              <button v-for="preset in backgroundStore.presets"
                :key="preset.mode"
                type="button"
                class="flex h-8 items-center gap-1.5 rounded-md border px-2 text-xs transition-colors hover:bg-muted"
                :class="backgroundStore.mode.value === preset.mode ? 'border-ring bg-muted font-medium' : 'border-border'"
                :title="preset.label"
                @click.stop="onBackgroundChange(preset.mode)">
                <span class="inline-block h-4 w-4 shrink-0 rounded-sm border border-border"
                  :style="{ background: `linear-gradient(to bottom, ${preset.topColor}, ${preset.bottomColor})` }" />
                <span>{{ preset.label }}</span>
              </button>
            </div>
          </div>

          <!-- 显示主题 -->
          <div class="space-y-1">
            <label class="text-xs text-muted-foreground">显示主题</label>
            <div class="flex flex-wrap gap-1.5">
              <button v-for="preset in DISPLAY_THEME_PRESETS"
                :key="preset.mode"
                type="button"
                class="flex h-8 items-center gap-1.5 rounded-md border px-2 text-xs transition-colors hover:bg-muted"
                :class="displayThemeStore.currentTheme.value === preset.mode ? 'border-ring bg-muted font-medium' : 'border-border'"
                :title="preset.title ?? preset.label"
                :data-testid="`viewer-display-theme-${preset.mode}`"
                @click.stop="onDisplayThemeChange(preset.mode)">
                <span class="inline-block h-4 w-4 shrink-0 rounded-full border border-border"
                  :style="{ background: preset.colorHint }" />
                <span>{{ preset.label }}</span>
              </button>
            </div>
          </div>

          <!-- 绘制样式 -->
          <div class="space-y-1">
            <label class="text-xs text-muted-foreground">绘制样式</label>
            <div class="flex flex-wrap gap-1.5">
              <button v-for="preset in RENDER_STYLE_PRESETS"
                :key="preset.mode"
                type="button"
                class="flex h-8 items-center gap-1.5 rounded-md border px-2 text-xs transition-colors hover:bg-muted"
                :class="renderStyleStore.currentStyle.value === preset.mode ? 'border-ring bg-muted font-medium' : 'border-border'"
                :title="preset.label"
                @click.stop="onRenderStyleChange(preset.mode)">
                <span class="inline-block h-4 w-4 shrink-0 rounded-full border border-border"
                  :style="{ background: preset.colorHint }" />
                <span>{{ preset.label }}</span>
              </button>
            </div>
          </div>

          <!-- 相机模式 -->
          <div class="space-y-1">
            <label class="text-xs text-muted-foreground">相机视角</label>
            <div class="grid grid-cols-3 gap-1.5">
              <button type="button"
                class="h-8 rounded-md border px-2 text-xs transition-colors hover:bg-muted"
                :class="cameraViewMode === 'cad_weak' ? 'border-ring bg-muted font-medium' : 'border-border'"
                @click.stop="onCameraViewModeChange('cad_weak')">
                弱透视
              </button>
              <button type="button"
                class="h-8 rounded-md border px-2 text-xs transition-colors hover:bg-muted"
                :class="cameraViewMode === 'cad_flat' ? 'border-ring bg-muted font-medium' : 'border-border'"
                @click.stop="onCameraViewModeChange('cad_flat')">
                近平行
              </button>
              <button type="button"
                class="h-8 rounded-md border px-2 text-xs transition-colors hover:bg-muted"
                :class="cameraViewMode === 'normal' ? 'border-ring bg-muted font-medium' : 'border-border'"
                @click.stop="onCameraViewModeChange('normal')">
                标准
              </button>
            </div>
          </div>

          <!-- 全局工程边线 -->
          <div class="space-y-1">
            <div class="flex items-center justify-between">
              <label class="text-xs text-muted-foreground">全局工程边线</label>
              <button type="button"
                class="rounded-md border px-2 py-1 text-xs transition-colors hover:bg-muted"
                :class="globalEdgeEnabled ? 'border-ring bg-muted font-medium' : 'border-border text-muted-foreground'"
                @click.stop="onGlobalEdgeEnabledChange(!globalEdgeEnabled)">
                {{ globalEdgeEnabled ? '开' : '关' }}
              </button>
            </div>
            <div class="flex items-center justify-between">
              <label class="text-xs text-muted-foreground">边线角阈值</label>
              <span class="text-xs tabular-nums text-foreground">{{ globalEdgeThresholdAngle }}°</span>
            </div>
            <input v-model.number="globalEdgeThresholdAngle"
              type="range"
              min="1"
              max="60"
              class="w-full"
              :disabled="!globalEdgeEnabled"
              @input="onGlobalEdgeThresholdInput(globalEdgeThresholdAngle)" />
          </div>

          <!-- E3D 外观 -->
          <div class="space-y-1">
            <div class="flex items-center justify-between">
              <label class="text-xs text-muted-foreground">E3D 外观</label>
              <button type="button"
                class="rounded-md border px-2 py-1 text-xs transition-colors hover:bg-muted"
                :class="sglLookEnabled ? 'border-ring bg-muted font-medium' : 'border-border text-muted-foreground'"
                data-testid="viewer-sgl-look-toggle"
                @click.stop="onSglLookEnabledChange(!sglLookEnabled)">
                {{ sglLookEnabled ? '开' : '关' }}
              </button>
            </div>
            <div class="grid grid-cols-2 gap-1.5">
              <button v-for="preset in SGL_LOOK_PRESETS" :key="preset.id" type="button"
                class="h-8 rounded-md border px-2 text-xs transition-colors hover:bg-muted"
                :class="sglLookPreset === preset.id ? 'border-ring bg-muted font-medium' : 'border-border text-muted-foreground'"
                :disabled="!sglLookEnabled"
                :title="preset.description"
                :data-testid="`viewer-sgl-look-preset-${preset.id}`"
                @click.stop="onSglLookPresetChange(preset.id)">
                {{ preset.label }}
              </button>
            </div>
            <div class="grid grid-cols-2 gap-1.5">
              <button type="button"
                class="h-8 rounded-md border px-2 text-xs transition-colors hover:bg-muted"
                :aria-pressed="sglLookHlrEnabled"
                :class="sglLookHlrEnabled ? 'border-ring bg-muted font-medium' : 'border-border text-muted-foreground'"
                :disabled="!sglLookEnabled"
                @click.stop="onSglLookHlrChange(!sglLookHlrEnabled)">
                边线 {{ sglLookHlrEnabled ? '开' : '关' }}
              </button>
              <button type="button"
                class="h-8 rounded-md border px-2 text-xs transition-colors hover:bg-muted"
                :aria-pressed="sglLookAoEnabled"
                :class="sglLookAoEnabled ? 'border-ring bg-muted font-medium' : 'border-border text-muted-foreground'"
                :disabled="!sglLookEnabled"
                @click.stop="onSglLookAoChange(!sglLookAoEnabled)">
                伪阴影 {{ sglLookAoEnabled ? '开' : '关' }}
              </button>
              <button type="button"
                class="h-8 rounded-md border px-2 text-xs transition-colors hover:bg-muted"
                :aria-pressed="sglLookGradientEnabled"
                :class="sglLookGradientEnabled ? 'border-ring bg-muted font-medium' : 'border-border text-muted-foreground'"
                :disabled="!sglLookEnabled"
                @click.stop="onSglLookGradientChange(!sglLookGradientEnabled)">
                渐变 {{ sglLookGradientEnabled ? '开' : '关' }}
              </button>
              <button type="button"
                class="h-8 rounded-md border px-2 text-xs transition-colors hover:bg-muted"
                :aria-pressed="sglLookAaEnabled"
                :class="sglLookAaEnabled ? 'border-ring bg-muted font-medium' : 'border-border text-muted-foreground'"
                :disabled="!sglLookEnabled"
                title="4× 抗锯齿"
                @click.stop="onSglLookAaChange(!sglLookAaEnabled)">
                抗锯齿 {{ sglLookAaEnabled ? '开' : '关' }}
              </button>
            </div>
          </div>

          <div class="space-y-1.5 border-t border-border/60 pt-2">
            <div class="flex items-center justify-between">
              <label class="text-xs text-muted-foreground">3D 线框图层</label>
              <span class="text-[11px] text-muted-foreground">独立于实体拾取与 X 光</span>
            </div>
            <div class="grid grid-cols-5 gap-1">
              <button v-for="kind in MODEL_LINE_KINDS"
                :key="kind"
                type="button"
                class="h-7 rounded-md border px-1 text-[11px] transition-colors hover:bg-muted"
                :class="lineKindVisibility[kind] ? 'border-ring bg-muted font-medium text-foreground' : 'border-border text-muted-foreground'"
                @click.stop="onLineKindVisibilityToggle(kind)">
                {{ MODEL_LINE_KIND_LABELS[kind] }}
              </button>
            </div>
          </div>

          <div class="space-y-1">
            <div class="flex items-center justify-between">
              <label class="text-xs text-muted-foreground">选中聚焦半透明</label>
              <button type="button"
                class="rounded-md border px-2 py-1 text-xs transition-colors hover:bg-muted"
                :class="focusTransparencyEnabled ? 'border-ring bg-muted font-medium' : 'border-border text-muted-foreground'"
                @click.stop="onFocusTransparencyEnabledChange(!focusTransparencyEnabled)">
                {{ focusTransparencyEnabled ? '开' : '关' }}
              </button>
            </div>
            <div class="flex items-center justify-between">
              <label class="text-xs text-muted-foreground">未选中不透明度</label>
              <span class="text-xs tabular-nums text-foreground">{{ focusDimOpacityPercent }}%</span>
            </div>
            <input v-model.number="focusDimOpacityPercent"
              type="range"
              min="5"
              max="100"
              class="w-full"
              :disabled="!focusTransparencyEnabled"
              @input="onFocusDimOpacityInput(focusDimOpacityPercent)" />
          </div>

          <div class="space-y-1.5 border-t border-border/60 pt-2" data-testid="viewer-civil-translucency-settings">
            <div class="flex items-center justify-between">
              <label class="text-xs text-muted-foreground">全局土建半透明</label>
              <button type="button"
                class="rounded-md border px-2 py-1 text-xs transition-colors hover:bg-muted"
                :class="civilGlobalTranslucentEnabled ? 'border-ring bg-muted font-medium' : 'border-border text-muted-foreground'"
                data-testid="viewer-civil-global-translucent-toggle"
                @click.stop="onCivilGlobalTranslucentChange(!civilGlobalTranslucentEnabled)">
                {{ civilGlobalTranslucentEnabled ? '开' : '关' }}
              </button>
            </div>
            <div class="flex items-center justify-between">
              <label class="text-xs text-muted-foreground">选中土建半透明</label>
              <button type="button"
                class="rounded-md border px-2 py-1 text-xs transition-colors hover:bg-muted"
                :class="civilSelectedTranslucentEnabled ? 'border-ring bg-muted font-medium' : 'border-border text-muted-foreground'"
                data-testid="viewer-civil-selected-translucent-toggle"
                @click.stop="onCivilSelectedTranslucentChange(!civilSelectedTranslucentEnabled)">
                {{ civilSelectedTranslucentEnabled ? '开' : '关' }}
              </button>
            </div>
            <div class="flex items-center justify-between">
              <label class="text-xs text-muted-foreground">土建不透明度</label>
              <span class="text-xs tabular-nums text-foreground">{{ civilTranslucentOpacityPercent }}%</span>
            </div>
            <input :value="civilTranslucentOpacityPercent"
              type="range"
              min="5"
              max="70"
              class="w-full"
              data-testid="viewer-civil-translucent-opacity-slider"
              :disabled="!civilGlobalTranslucentEnabled && !civilSelectedTranslucentEnabled"
              @input="onCivilTranslucentOpacityInput(($event.target as HTMLInputElement).value)" />
            <div class="text-[11px] text-muted-foreground">
              可穿透板、楼板、墙等构件点选
            </div>
          </div>
        </div>
      </div>
    </div>
    <div ref="containerRef" class="viewer-panel-container">
      <canvas ref="mainCanvas" class="viewer" />
      <div id="history-playback-host" class="pointer-events-none absolute inset-x-2 bottom-2 z-30" />
      <div v-show="modelUnitCompareState?.viewMode !== 'split'" ref="overlayContainer" class="xeokitOverlay" />
      <RoomViewHudBar v-if="modelUnitCompareState?.viewMode !== 'split'" />

      <!-- 版本对比的视口角标：分屏两枚 A / B、单视口一枚跟着 activeSide；下面一行是「模型几何差异」四态图例 + 「只看差异」 -->
      <div v-if="historyBrowse.active" data-testid="viewer-history-browse"
        class="pointer-events-none absolute left-3 top-3 z-20 max-w-[80%] rounded-md border border-slate-600 bg-slate-900/90 px-3 py-2 text-xs text-white shadow-sm">
        {{ historyBrowse.badge || '正在装载历史模型…' }}
        <div v-if="!historyBrowse.badge.startsWith('历史回放')" class="mt-0.5 text-[11px] text-slate-300">周边环境为当前模型</div>
      </div>
      <div v-if="modelUnitCompareState?.status === 'ready'"
        class="pointer-events-none absolute inset-0"
        style="z-index: 930"
        :data-testid="modelUnitCompareState.viewMode === 'split' ? 'viewer-model-unit-split-overlay' : 'viewer-model-unit-single-overlay'">
        <template v-if="modelUnitCompareState.viewMode === 'split'">
          <div class="absolute inset-y-0 left-1/2 border-l border-white/80 shadow-[0_0_0_1px_rgba(15,23,42,0.35)]" />
          <div class="absolute left-3 top-3 rounded bg-blue-600/90 px-2 py-1 text-xs font-semibold text-white shadow"
            :title="`版本 ${modelUnitCompareState.detail.before.sesno}`">
            A · {{ formatModelUnitVersionTime(modelUnitCompareState.detail.before.version.sessionTime ?? '') || '时间未知' }}
            <span v-if="modelUnitCompareState.detail.before.version.impactKind === 'tombstone'" class="ml-1 font-normal opacity-80">· {{ modelUnitVersionAbsentNote('before') }}</span>
          </div>
          <div class="absolute left-[calc(50%+0.75rem)] top-3 rounded bg-emerald-600/90 px-2 py-1 text-xs font-semibold text-white shadow"
            :title="`版本 ${modelUnitCompareState.detail.after.sesno}`">
            B · {{ formatModelUnitVersionTime(modelUnitCompareState.detail.after.version.sessionTime ?? '') || '时间未知' }}
            <span v-if="modelUnitCompareState.detail.after.version.impactKind === 'tombstone'" class="ml-1 font-normal opacity-80">· {{ modelUnitVersionAbsentNote('after') }}</span>
          </div>
        </template>
        <div v-else
          class="absolute left-3 top-3 rounded px-2 py-1 text-xs font-semibold text-white shadow"
          :class="modelUnitCompareState.activeSide === 'before' ? 'bg-blue-600/90' : 'bg-emerald-600/90'"
          :data-side="modelUnitCompareState.activeSide"
          :title="`版本 ${modelUnitCompareState.activeSide === 'before' ? modelUnitCompareState.detail.before.sesno : modelUnitCompareState.detail.after.sesno}`"
          data-testid="viewer-model-unit-side-badge">
          {{ modelUnitCompareState.activeSide === 'before' ? 'A' : 'B' }} ·
          {{ formatModelUnitVersionTime((modelUnitCompareState.activeSide === 'before' ? modelUnitCompareState.detail.before : modelUnitCompareState.detail.after).version.sessionTime ?? '') || '时间未知' }}
          <span v-if="(modelUnitCompareState.activeSide === 'before' ? modelUnitCompareState.detail.before : modelUnitCompareState.detail.after).version.impactKind === 'tombstone'"
            class="ml-1 font-normal opacity-80">· {{ modelUnitVersionAbsentNote(modelUnitCompareState.activeSide) }}</span>
        </div>
        <!-- 只读图例（开关在版本对比面板「三维查看」节）：右上角 100px 的视图 gizmo 与左侧竖排工具栏都吃指针，视口里不放可点的东西；限宽让窄视口换行 -->
        <div class="absolute left-3 top-[2.45rem] flex max-w-[calc(100%-8.5rem)] flex-wrap items-center gap-x-2 gap-y-1 rounded bg-background/85 px-2 py-1 text-[11px] text-foreground shadow backdrop-blur"
          :data-diff-only="modelUnitCompareState.diffOnly === true ? 'true' : 'false'"
          data-testid="viewer-model-unit-compare-legend">
          <span v-for="status in MODEL_UNIT_COMPARE_LEGEND_ORDER"
            :key="status"
            class="inline-flex items-center gap-1 tabular-nums"
            :data-status="status">
            <span class="inline-block h-2 w-2 rounded-full" :style="{ backgroundColor: modelUnitCompareStatusCss(status) }" />
            {{ MODEL_UNIT_GEOMETRY_STATUS_LABELS[status] }} {{ modelUnitCompareStatusCounts?.[status] ?? 0 }}
          </span>
          <span v-if="modelUnitCompareState.diffOnly === true"
            class="rounded bg-foreground/85 px-1.5 py-0.5 font-medium text-background"
            data-testid="viewer-model-unit-compare-diff-only-tag">只看差异</span>
        </div>
      </div>

      <!-- DEV：这里的选项直接下发给选段与补拉。 -->
      <div v-if="lodDebugVisible"
        class="pointer-events-auto absolute left-3 top-3 w-[260px] rounded-md border border-border bg-background/90 p-2 text-foreground shadow-lg backdrop-blur"
        style="z-index: 950"
        @pointerdown.stop
        @wheel.stop>
        <div class="flex items-center justify-between gap-2">
          <div class="text-xs font-medium">模型精度调试</div>
          <button type="button"
            class="inline-flex h-7 w-7 items-center justify-center rounded border border-input bg-background hover:bg-muted"
            title="关闭"
            @click.stop="closeLodDebugPanel">
            <X class="h-4 w-4" />
          </button>
        </div>

        <div class="mt-2 grid gap-2 text-xs">
          <p v-if="!multiDrawSupported">当前设备不支持多段绘制，使用原网格。</p>
          <p v-else-if="!lodSettings.enabled">选段已关闭，使用原网格。</p>
          <label><input v-model="lodSettings.lod" type="checkbox" @change="changeLodSettings" /> 使用显示粗网格</label>
          <label>进入粗网格的投影直径（px）
            <input v-model.number="lodSettings.lodPx" type="number" min="0"
              class="w-full rounded border bg-background px-2" @change="changeLodSettings" />
          </label>
          <span>回到原网格 ≥ {{ (lodSettings.lodPx * 1.15).toFixed(1) }} px（滞回 15%）</span>
          <label>拖动时剔除小件（px）
            <input v-model.number="lodSettings.dragMinPx" type="number" min="0"
              class="w-full rounded border bg-background px-2" @change="changeLodSettings" />
          </label>
        </div>
      </div>

      <div v-if="pipeFocusHint && modelUnitCompareState?.viewMode !== 'split'"
        class="pointer-events-none absolute left-3 top-3 rounded bg-slate-900/90 px-3 py-1 text-xs text-white"
        style="z-index: 944" role="status" data-testid="pipe-focus-hint">
        当前支管 {{ pipeFocusHint }}
      </div>
      <div v-if="dimensionHoverTooltip && modelUnitCompareState?.viewMode !== 'split'"
        class="pointer-events-none absolute max-w-[26rem] rounded-md border border-border bg-background/95 px-2.5 py-1.5 text-xs text-foreground shadow-md backdrop-blur"
        :style="{ left: `${dimensionHoverTooltip.x}px`, top: `${dimensionHoverTooltip.y}px`, zIndex: 945 }"
        data-testid="dimension-hover-tooltip">
        <div v-if="dimensionHoverTooltip.valueText" class="font-mono font-semibold text-brand">
          {{ dimensionHoverTooltip.valueText }}
        </div>
        <div class="text-[11px] text-muted-foreground">
          {{ dimensionHoverTooltip.label }}
        </div>
      </div>

      <div v-if="store.toolMode.value !== 'none' && store.toolMode.value !== 'annotation_cloud' && (activeMeasureStatusText || activeMeasureHoverText) && modelUnitCompareState?.viewMode !== 'split'"
        data-testid="viewer-tool-hint"
        class="pointer-events-none absolute bottom-2 right-2 max-w-[min(30rem,calc(100%-1rem))] rounded-sm border border-border bg-white px-2 py-1 text-xs text-foreground"
        style="z-index: 940">
        <div v-if="activeMeasureStatusText">{{ activeMeasureStatusText }}</div>
        <div v-if="activeMeasureHoverText" class="text-muted-foreground">
          {{ activeMeasureHoverText }}
        </div>
      </div>

      <!-- 加载 / 分块生成的进度（方案 2026-11-10 A3、B3）。加载中可以停（2026-11-11 用户定）：按节点显示的加载此刻能停时，
         百分比旁边有个「停」——整个框不挡视口的鼠标，只有这颗按钮接点击。 -->
      <div v-if="modelLoadStatus.state.value.visible"
        class="pointer-events-none absolute bottom-2 left-2 w-[min(28rem,calc(100%-1rem))] rounded-md border border-border bg-background/90 px-3 py-2 text-xs text-foreground shadow-sm backdrop-blur"
        style="z-index: 940"
        data-testid="model-load-status">
        <div class="flex items-center justify-between gap-3">
          <div class="min-w-0">
            <div class="truncate font-medium"
              :title="modelLoadStatus.state.value.message"
              data-testid="model-load-status-message">
              {{ modelLoadStatus.state.value.message || '正在加载模型...' }}
            </div>
            <div v-if="modelLoadStatus.state.value.currentRefno" class="truncate text-[11px] text-muted-foreground">
              {{ modelLoadStatus.state.value.currentRefno }}
            </div>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            <span class="tabular-nums text-muted-foreground">{{ modelLoadStatus.state.value.progress }}%</span>
            <button v-if="modelLoadStoppable"
              type="button"
              class="pointer-events-auto inline-flex h-5 items-center gap-1 rounded border border-border px-1.5 text-[11px] leading-4 text-foreground hover:bg-muted"
              title="停止加载并隐藏本次新增构件，保留缓存"
              data-testid="model-load-status-stop"
              @mousedown.stop
              @click.stop="stopCurrentModelLoad">
              <Square class="h-2 w-2 fill-current" />
              停
            </button>
          </div>
        </div>
        <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-muted/80">
          <div class="h-full rounded-full bg-primary transition-all duration-200"
            :style="{ width: `${modelLoadStatus.state.value.progress}%` }" />
        </div>
      </div>

      <section v-if="componentToWallClearance.picking.value"
        class="measure-pane m-float" aria-label="构件至墙净距" data-testid="wall-clearance-picker"
        @mousedown.stop @pointerdown.stop @click.stop @wheel.stop>
        <div class="m-scroll">
          <div class="m-heading">
            <span>构件至墙净距</span>
            <span class="m-subtle">源构件 {{ componentToWallClearance.sourceRefno.value }}</span>
          </div>
          <div class="m-section">
            <div class="m-row m-between">
              <span role="status" class="m-grow">
                {{ componentToWallClearance.targets.value.length ? '墙 ' + componentToWallClearance.targets.value[0] : '在视图中点选墙面' }}
              </span>
              <button type="button" title="取消拾取 (Esc)" @click="componentToWallClearance.cancel">取消</button>
              <button type="button" class="m-primary" title="计算净距 (Enter)"
                :disabled="!componentToWallClearance.targets.value.length" @click="store.confirmPickRefno">
                确认
              </button>
            </div>
            <p v-if="componentToWallClearance.targets.value.length > 1" class="m-warning">
              已选 {{ componentToWallClearance.targets.value.length }} 堵墙，仅计算第一堵。
            </p>
          </div>
        </div>
      </section>

      <SpatialQueryDrawer v-model:open="spatialQueryOpen" />

      <!-- 管道间距离标注控制面板 -->
      <PipeDistanceDrawer v-model:open="pipeDistDrawerOpen" />
      <PipeRowPanel v-if="rowPanelOpen" :layer="dtxLayerRef"
        :disabled="!!modelUnitCompareState || historyBrowse.active"
        :context-key="clearanceStorageContext.key"
        @close="rowPanelOpen = false" @preview="rowPreview = $event" />

      <!-- 模型生成 / 库初始化弹窗 -->
      <ModelGenerationDialog v-model:open="modelGenerationOpen" />

      <!-- 项目：一键完全重新部署 / E3D 连接设置 -->
      <RedeployDialog v-model:open="projectRedeployOpen" @refresh-models="reloadLoadedModelsAfterRedeploy" />
      <ProjectSettingsDialog v-model:open="projectSettingsOpen" />

      <div v-if="initError" class="viewer-error" role="alert">
        <div>
          <h2>三维视图加载失败</h2>
          <button type="button" @click="reloadViewerPage">刷新页面</button>
          <details>
            <summary>错误详情</summary>
            {{ initError }}
          </details>
        </div>
      </div>

      <ObjectMeasureDrawer v-if="store.toolMode.value === 'measure_object_to_object' && toolsRef"
        :title="'构件最近点测量'"
        :status-text="toolsRef.objectToObjectUiState.value.statusText"
        :source-refno="toolsRef.objectToObjectUiState.value.sourceRefno"
        :target-refno="toolsRef.objectToObjectUiState.value.targetRefno"
        :busy="toolsRef.objectToObjectUiState.value.busy"
        :can-reset="toolsRef.objectToObjectUiState.value.canReset"
        @close="closeObjectMeasureMode"
        @reset="resetObjectMeasureSelection" />

      <MeasurementWizard v-else-if="isNearestMeasurementWizardMode && toolsRef"
        :title="
          store.toolMode.value === 'measure_point_to_object'
            ? '点到面测量'
            : store.toolMode.value === 'measure_pipe_to_structure'
              ? '管道至墙柱净距'
              : '管间中心距'
        "
        :status-text="toolsRef.statusText.value"
        @pointerdown.stop
        @wheel.stop />

      <AnnotationOverlayBar v-if="toolsRef && modelUnitCompareState?.viewMode !== 'split'" :tools="toolsRef">
        <template #footer="{ canvasDragArmed }">
          <!-- 问题7：批注上下文中「待保存证据」停靠进批注浮层栈底，右上只保留一列面板；
             画布等拖拽（云线锚点已就绪 / 矩形框画 / 框选目标）时停靠卡让路，拖拽直接落到画布 -->
          <ReviewConfirmation variant="docked" :canvas-drag-armed="canvasDragArmed" />
        </template>
      </AnnotationOverlayBar>

      <MeasurementOverlayBar v-if="isXeokitMeasureMode && xeokitMeasurementToolsRef && modelUnitCompareState?.viewMode !== 'split'" :tools="xeokitMeasurementToolsRef" />

      <MeasurementContextMenu v-if="measurementContextMenu && measurementContextMenuRecord"
        :x="measurementContextMenu.x"
        :y="measurementContextMenu.y"
        :record="measurementContextMenuRecord"
        :axis-breakdown-enabled="measurementStyle.state[measurementAxisKey]"
        :can-repeat="store.toolMode.value === 'xeokit_measure_distance' && measurementStyle.state.distanceMeasureVariant === 'point-to-point' && !store.currentXeokitDistanceDraft.value"
        :display-unit="measurementMenuUnit"
        :uses-distance-unit="usesDistanceUnit"
        @close="closeMeasurementContextMenu"
        @toggle-axis="onMeasurementMenuToggleAxis"
        @change-unit="onMeasurementMenuChangeUnit"
        @copy-value="onMeasurementMenuCopyValue"
        @copy-components="onMeasurementMenuCopyComponents"
        @repeat="onMeasurementMenuRepeat"
        @locate="onMeasurementMenuLocate"
        @toggle-visible="onMeasurementMenuToggleVisible"
        @remove="onMeasurementMenuRemove" />

      <!-- 构件右键菜单（plant-ui 视口右键「查看所属房间」对应入口）：整幅蒙层负责点外面/再右键关菜单 -->
      <div v-if="objectContextMenu" class="absolute inset-0" style="z-index: 950" data-testid="object-context-menu-root">
        <div class="absolute inset-0"
          data-testid="object-context-menu-backdrop"
          @pointerdown.stop="closeObjectContextMenu"
          @contextmenu.prevent.stop="closeObjectContextMenu" />
        <div class="absolute min-w-40 rounded-xl border border-border bg-background/95 py-1 text-sm shadow-xl backdrop-blur"
          data-testid="object-context-menu"
          :style="{ left: `${objectContextMenu.x}px`, top: `${objectContextMenu.y}px` }"
          @pointerdown.stop
          @contextmenu.prevent.stop>
          <div class="px-3 py-1.5 text-xs text-muted-foreground">{{ objectContextMenu.refno }}</div>
          <button type="button"
            class="flex w-full items-center px-3 py-1.5 text-left hover:bg-muted"
            data-testid="object-menu-view-rooms"
            @click="onObjectMenuViewRooms">
            查看关联房间
          </button>
          <button type="button"
            class="flex w-full items-center px-3 py-1.5 text-left hover:bg-muted"
            data-testid="object-menu-view-properties"
            @click="onObjectMenuViewProperties">
            查看属性
          </button>
        </div>
      </div>

      <ReviewConfirmation v-if="!store.annotationOverlayVisible.value" />
    </div>
  </div>
</template>

<style scoped>
.viewer-workspace {
  display: flex;
  flex-direction: column;
  position: relative;
  container-type: inline-size;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}
.viewer-panel-container {
  flex: 1;
  min-height: 0;
  isolation: isolate;
}
/* 方向球的透明命中层只响应未被工具窗覆盖的区域。 */
.viewer-panel-container :deep(.dtx-viewport-gizmo) {
  z-index: 920 !important;
}
.viewer-tools,
.viewer-commands,
.viewer-commands button,
.viewer-settings-button {
  display: flex;
  align-items: center;
}
.viewer-tools {
  height: 38px;
  flex: none;
  padding: 0 5px;
  color: var(--workbench-ink);
  background: white;
  border-bottom: 1px solid var(--workbench-line);
  font-size: 13px;
}
.viewer-commands {
  gap: 1px;
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.viewer-commands button,
.viewer-settings-button {
  flex: none;
  height: 30px;
  min-width: 30px;
  justify-content: center;
  gap: 5px;
  padding: 0 7px;
  white-space: nowrap;
  border-radius: 3px;
}
.viewer-commands svg,
.viewer-settings-button svg {
  width: 17px;
  height: 17px;
  stroke-width: 1.8;
}
.viewer-commands .tool-chevron {
  width: 13px;
}
.viewer-commands button:hover,
.viewer-settings-button:hover {
  background: var(--workbench-hover);
}
.viewer-tools button:is([aria-pressed='true'], [aria-expanded='true']) {
  background: var(--workbench-selected);
  color: var(--workbench-blue);
}
.tool-divider {
  height: 18px;
  border-left: 1px solid var(--workbench-line);
  margin: 0 5px;
}
.viewer-tool-popup {
  position: absolute;
  z-index: 2;
  top: 37px;
  max-width: 100%;
  max-height: calc(100% - 40px);
  overflow: auto;
  overscroll-behavior: contain;
  background: white;
  border: 1px solid var(--workbench-line);
  border-radius: 0 0 3px 3px;
  box-shadow: 0 5px 14px rgb(23 42 63 / 15%);
}
.measure-options {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 4px;
  width: 156px;
}
.measure-options > div + div {
  border-top: 1px solid var(--workbench-line);
  padding-top: 3px;
}
.measure-options button {
  display: flex;
  width: 100%;
  align-items: center;
  padding: 5px 7px;
  gap: 8px;
  border-radius: 2px;
  text-align: left;
}
.measure-options button svg { width: 15px; height: 15px; }
.measure-options button:hover { background: var(--workbench-hover); }
.measure-options button[aria-pressed='true'] { color: var(--workbench-blue); background: var(--workbench-selected); }
.viewer-settings {
  right: 0;
  width: 300px;
  padding: 12px;
}
.viewer-error {
  position: absolute;
  inset: 0;
  z-index: 950;
  display: grid;
  place-items: center;
  background: var(--workbench-surface);
  color: var(--workbench-muted);
  font-size: 13px;
  text-align: center;
  overflow: auto;
  padding: 20px;
}
.viewer-error h2 {
  color: var(--workbench-ink);
  font-size: 15px;
  font-weight: 500;
}
.viewer-error button {
  color: var(--workbench-blue);
  margin: 10px 0;
}
.viewer-error details {
  max-width: 420px;
  overflow-wrap: anywhere;
  cursor: pointer;
}
@container (max-width: 715px) {
  .viewer-commands button:not([aria-expanded]) span { display: none; }
}
@container (max-width: 420px) {
  .viewer-commands button span { display: none; }
  .viewer-commands button { padding: 0 5px; gap: 1px; }
  .tool-divider { margin: 0 2px; }
}
</style>
