<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';

import {
  BoxSelect,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  MousePointerClick,
  RefreshCw,
  X,
  Locate,
  Trash2,
} from 'lucide-vue-next';
import { Vector3, type Matrix4 } from 'three';

import type { ClearanceRecord } from '@/clearance/domain/clearanceRecord';
import type { OutsideDiameterEvidence } from '@/composables/branParallelSpacing';
import type { Vec3 } from '@/types/vec3';

import { pipeClearanceLeavesText } from '@/clearance/adapters/pipeDistanceRecords';
import { PIPE_ROW_NOMINAL_CONTACT_TOLERANCE_MM, pipeRowPairKey, pipeRowValueText } from '@/clearance/adapters/pipeRowRecords';
import { isFormalPipeRowGroup, pipeSectionLevels, type PipeRowGroup, type PipeRowMember } from '@/clearance/domain/pipeRowGeometry';
import { pipeRowGapEstimated, type PipeRowSideOd } from '@/clearance/domain/pipeRowTypes';
import InsulationPanel from '@/clearance/insulation/InsulationPanel.vue';
import { useClearanceStore } from '@/clearance/stores/useClearanceStore';
import { clampedNumberInput, positiveMmInput } from '@/components/pipe-distance/numberInput';
import ClearanceRuleActions from '@/components/rule-check/ClearanceRuleActions.vue';
import { computationMethodLabel, computationWarningsText } from '@/composables/measurementMethodLabel';
import { parseTubeKey } from '@/composables/spatialTree';
import {
  findNounByRefnoAcrossAllDbnos,
  findOwnerBranRefnoAcrossAllDbnos,
  resolveDtxObjectIdsByRefno,
} from '@/composables/useDbnoInstancesDtxLoader';
import { useGetWorkMeasurementSync } from '@/composables/useGetWorkMeasurementSync';
import { getModelTreeInstance } from '@/composables/useModelTreeStore';
import {
  needsAxisEstimateFallback,
  PIPE_ROW_DEFAULT_MAX_ADJACENT_MM,
  PIPE_ROW_DEFAULT_MIN_COMMON_MM,
  usePipeDistanceStore,
  type PipeDistanceResult,
} from '@/composables/usePipeDistanceStore';
import { useSelectionStore } from '@/composables/useSelectionStore';
import { useSpatialCompute } from '@/composables/useSpatialCompute';
import { useSpatialQuery } from '@/composables/useSpatialQuery';
import { useToolStore } from '@/composables/useToolStore';
import { showModelByRefnosWithAck, useViewerContext } from '@/composables/useViewerContext';
import { toLegacyApproximate } from '@/measurement/domain/computationProvenance';
import { emitCommand } from '@/ribbon/commandBus';
import { nounLabel } from '@/utils/propertyDisplay';
import {
  detectDtxBranchAxisDistances,
  resolveDtxAxisDistanceDbnum,
  type DtxBranchAxisDistanceLayer,
} from '@/utils/three/geometry/clearance/detectDtxBranchAxisDistances';

type ViewerWithDtxLayerMatrix = {
  __dtxLayer?: DtxBranchAxisDistanceLayer & {
    getGlobalModelMatrix?: () => Matrix4 | null;
  };
};

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ 'update:open': [value: boolean] }>();

const store = usePipeDistanceStore();
const clearanceStore = useClearanceStore();
const getWorkMeasurementSync = useGetWorkMeasurementSync();
const toolStore = useToolStore();

const effectivePersistenceError = computed(() => {
  const errors = [clearanceStore.persistenceError.value, store.persistenceError.value].filter(Boolean);
  return errors.length > 0 ? [...new Set(errors)].join('；') : null;
});

const effectivePersistenceLabel = computed(() => {
  const clearanceLabel = clearanceStore.persistenceLabel.value;
  if (
    clearanceStore.persistenceError.value
    || clearanceLabel.includes('未覆盖')
    || clearanceLabel.includes('失败')
    || clearanceLabel.includes('未落盘')
  ) {
    return clearanceLabel;
  }
  return store.persistenceLabel.value;
});

function retryPersistRecords() {
  clearanceStore.persistRecords();
  store.persistRecords();
}
const selectionStore = useSelectionStore();
const spatialQuery = useSpatialQuery();
const spatialCompute = useSpatialCompute();
const ctx = useViewerContext();
const nearbyIsolated = ref(false);

const drawer = ref<HTMLElement | null>(null);
const collapsed = ref(false);
let pendingPick: ((picked: string[]) => void) | null = null;
const isPicking = computed(() => toolStore.toolMode.value === 'pick_refno' && toolStore.pickRefnoCallback.value === pendingPick && !!pendingPick);
const isBoxPicking = computed(() => toolStore.toolMode.value === 'pick_refno_box' && toolStore.pickRefnoCallback.value === pendingPick && !!pendingPick);
const isAnyPicking = computed(() => isPicking.value || isBoxPicking.value);

// #64：结果真相是 ClearanceRecord，渲染统一走 `useClearanceDimensionSync` 的 `clearance`
// 外部源（ViewerPanel 全局挂着）——本抽屉不再持有 `pipe-distance` 外部源，也不复制记录。

onUnmounted(() => {
  if (typeof window !== 'undefined') {
    delete (window as typeof window & { __plant3dPipeDistanceE2E?: unknown }).__plant3dPipeDistanceE2E;
  }
});

// --- detection ---
function createSceneTransformPoint(): ((point: Vec3) => Vec3) | undefined {
  const matrix = (ctx.viewerRef.value as ViewerWithDtxLayerMatrix | null)?.__dtxLayer?.getGlobalModelMatrix?.();
  if (!matrix) return undefined;
  return (point: Vec3): Vec3 => {
    const p = new Vector3(point[0], point[1], point[2]).applyMatrix4(matrix);
    return [p.x, p.y, p.z];
  };
}

function createDtxAxisDistanceFallback(refnos: string[]): PipeDistanceResult[] {
  const dtxLayer = (ctx.viewerRef.value as ViewerWithDtxLayerMatrix | null)?.__dtxLayer;
  if (!dtxLayer) return [];

  return detectDtxBranchAxisDistances(dtxLayer, {
    refnos,
    maxAngleDeg: store.maxAngle.value,
    maxDistanceMm: store.maxDistance.value,
    resolveObjectIdsByRefno: (refno) => {
      const dbnum = resolveDtxAxisDistanceDbnum(refno);
      return dbnum ? resolveDtxObjectIdsByRefno(dbnum, refno) : [];
    },
  });
}

/** 无序管对键（兜底结果与记录各自的方向不一定相同）。 */
function unorderedPairKey(a: string, b: string): string {
  return [a, b].sort().join('|');
}

function applyDetectionFallbackResults(refnos: string[], fallbackResults: PipeDistanceResult[]): boolean {
  // 已有外表面精算记录（哪怕过期或重算失败）的管对不拿估算顶替
  const exactPairs = new Set(store.pipeResults.value
    .filter(record => !record.pipeRow && record.provenance.method === 'surface-to-surface')
    .map(record => unorderedPairKey(record.inputs.sourceRefno, record.inputs.targetRefno)));
  const usable = fallbackResults.filter(result => !exactPairs.has(unorderedPairKey(result.pipeA, result.pipeB)));
  if (usable.length === 0) return false;
  const matrix = (ctx.viewerRef.value as ViewerWithDtxLayerMatrix | null)?.__dtxLayer?.getGlobalModelMatrix?.();
  const inverse = matrix && matrix.elements.every(Number.isFinite) && matrix.determinant() !== 0 ? matrix.clone().invert() : null;
  // 没有逆矩阵就解不出 design-world 坐标——记录拿不到可靠坐标不落库（旧模型硬写场景坐标，保存时才炸）。
  if (!inverse) return false;
  const toDesign = (point: Vec3): Vec3 => {
    const p = new Vector3(...point).applyMatrix4(inverse);
    return [p.x, p.y, p.z];
  };
  store.setBranRefnos(refnos);
  store.showAnnotations.value = true;
  store.commitPipeDistanceResults(usable.map(result => ({ ...result, measurementKind: 'axis-estimate', status: 'current',
    designPoints: { start: toDesign(result.start), end: toDesign(result.end) } })));
  store.detectError.value = ['净距计算失败。以下为估算中心距，不能用于净距验收', store.detectError.value]
    .filter(Boolean).join('；');
  return true;
}

/** 正在后台加载的 BRAN refno -> 共享 Promise，避免「检测 + 定位」连续触发时将同一根 BRAN 重复排进加载队列。 */
const inFlightBranLoads = new Map<string, Promise<boolean>>();
let focusRequestSeq = 0;

/** 后台补装尚未进场景的 BRAN 模型（已在场景里的由 showModelByRefno 直接短路；未生成的自动走 generateThenCollect）。 */
function ensureBransLoadedInScene(refnos: readonly string[], onLoaded?: () => void) {
  const unique = [...new Set(refnos.map(refno => refno.trim().replace(/\//g, '_')).filter(Boolean))];
  if (unique.length === 0) return;
  const fresh = unique.filter(refno => !inFlightBranLoads.has(refno));
  if (fresh.length > 0) {
    const batchPromise = showModelByRefnosWithAck({
      refnos: fresh,
      flyTo: false,
      highlight: false,
      timeoutMs: 120_000,
      ensureViewerReady: true,
    }).catch(() => ({ ok: [] as string[], fail: [], error: 'load failed' }));
    for (const refno of fresh) {
      const itemPromise = batchPromise.then(res => res.ok.includes(refno)).finally(() => {
        if (inFlightBranLoads.get(refno) === itemPromise) {
          inFlightBranLoads.delete(refno);
        }
      });
      inFlightBranLoads.set(refno, itemPromise);
    }
  }
  if (!onLoaded) return;
  const waits = unique.map(refno => inFlightBranLoads.get(refno) ?? Promise.resolve(true));
  void Promise.all(waits).then((outcomes) => {
    if (outcomes.some(Boolean)) onLoaded();
  });
}

async function detectBransWithDtxFallback(refnos: string[]) {
  ensureBransLoadedInScene(refnos);
  const applied = await store.autoDetectBrans(refnos, {
    pairMode: 'all-pairs',
  });
  if (!applied || !needsAxisEstimateFallback(store.lastRunOutcome.value)) return;
  applyDetectionFallbackResults(refnos, createDtxAxisDistanceFallback(refnos));
}

/** 连排模式：真实中心线归排，不走 PCA 网格拟合兜底（拟合轴线的归排没有意义）。 */
async function detectPipeRowsSelected(refnos: string[]) {
  store.setBranRefnos(refnos);
  ensureBransLoadedInScene(refnos);
  await store.runPipeRowDetection({ sourceAnnotation: toolStore.activeAnnotationContext.value });
}

const isRowMode = computed(() => store.detectionMode.value === 'pipe-row');

/** 明细的折叠标题：连排是归排诊断，所有管对是计算失败的管对。 */
const diagnosticsSummary = computed(() => {
  const count = store.detectDiagnostics.value.length;
  return isRowMode.value ? `归排诊断 ${count} 条` : `管对明细 ${count} 条`;
});

// 换检测模式 / 归排方式后，上一次检测的提示与错误说的是另一套结果，不留在当前模式下误导。
watch([() => store.detectionMode.value, () => store.pipeRowAlignMode.value], () => {
  store.onlyActiveAnnotation.value = false;
  store.detectNotice.value = null;
  store.detectError.value = null;
});

watch([store.onlyActiveAnnotation, store.visibleResults], ([onlyActive, records]) => {
  if (!onlyActive) return;
  if (!records.some(record => record.id === store.activeResultId.value) && records[0]) {
    store.setActiveResult(records[0].id);
  }
});

// 周边成员变化时退出旧隔离，避免重测或取最新后继续只显示旧对象。
const nearbyMembers = computed(() => {
  const group = store.nearbyGroup.value;
  return group ? [group.sourceRefno, ...group.records.map(record => record.id)].join('|') : '';
});
watch(nearbyMembers, () => {
  if (!nearbyIsolated.value) return;
  spatialQuery.restoreScene();
  nearbyIsolated.value = false;
});

// --- pick BRAN pipe / TUBI segment ---
/** 拾取粒度：整根 BRAN，或（连排模式）直段——选了直段的管道只在所选直段上归排。 */
const pickLevel = ref<'bran' | 'tube'>('bran');
const tubePicking = computed(() => isRowMode.value && pickLevel.value === 'tube');

/** 拾取确认后收进选择；连排模式下选够 2 根管道就直接检测（多选即出结果，不用再点「重新检测」）。 */
function acceptPicked(picked: string[], level: 'bran' | 'tube') {
  if (picked.length === 0) return;
  for (const item of picked) {
    if (level === 'tube') store.addTubeKey(item);
    else store.addBranRefno(item);
  }
  if (isRowMode.value && store.selectedBranRefnos.value.length >= 2) {
    void detectPipeRowsSelected(store.selectedBranRefnos.value);
  }
}

function startPickBran(box = false) {
  const level = tubePicking.value ? 'tube' : 'bran';
  pendingPick = picked => acceptPicked(picked, level);
  const start = box ? toolStore.startBoxPickRefno : toolStore.startPickRefno;
  start([level === 'tube' ? 'TUBI' : 'BRAN'], pendingPick);
}

/** 直段标签：`所属 BRAN · 两端类型`，容器头 / 尾那一端写「头」/「尾」。 */
function tubeChipText(key: string): string {
  const tube = parseTubeKey(key);
  if (!tube) return key;
  const end = (refno: string, atContainer: string) =>
    refno === tube.unitRefno ? atContainer : (nounLabel(findNounByRefnoAcrossAllDbnos(refno)) || refno);
  return `${tube.unitRefno} · ${end(tube.from, '头')}→${end(tube.to, '尾')}`;
}

function isTubeRestricted(refno: string): boolean {
  return store.selectedTubeKeys.value.some(key => parseTubeKey(key)?.unitRefno === refno);
}

async function handleDetect() {
  if (isRowMode.value) {
    await detectPipeRowsSelected(store.selectedBranRefnos.value);
    return;
  }
  await detectBransWithDtxFallback(store.selectedBranRefnos.value);
}

async function runNearbyForSource(source: string) {
  if (!source) return;
  if (store.nearbyGroup.value?.sourceRefno === source && getWorkMeasurementSync.nearbyGroupStale.value?.state === 'missing') return;
  ensureBransLoadedInScene([source]);
  const ok = await store.detectNearbyBrans(source);
  if (ok) {
    getWorkMeasurementSync.clearNearbyGroupStale();
  }
  const group = store.nearbyGroup.value;
  if (ok && group && group.records.length > 0) {
    const neighborRefnos = group.records.flatMap(record => [
      record.provenance.source.refno || record.inputs.sourceRefno,
      record.provenance.target.refno || record.inputs.targetRefno,
    ]);
    ensureBransLoadedInScene([source, ...neighborRefnos]);
  }
}

async function handleDetectNearby() {
  const source = store.selectedBranRefnos.value[0];
  if (source && store.selectedBranRefnos.value.length === 1) {
    await runNearbyForSource(source);
  }
}

async function handleRedetectNearby() {
  const source = store.nearbyGroup.value?.sourceRefno ?? store.selectedBranRefnos.value[0];
  if (source) {
    await runNearbyForSource(source);
  }
}

function jumpToStructureClearance() {
  const source = store.nearbyGroup.value?.sourceRefno ?? store.selectedBranRefnos.value[0];
  spatialCompute.setPanelMode('compute');
  spatialCompute.setActiveScenario('branNearestClearance');
  if (source) {
    spatialCompute.scenarios.branNearestClearance.suppoRefno = source;
  }
  close();
  emitCommand('panel.spatialCompute');
}

async function toggleIsolateNearby() {
  if (nearbyIsolated.value) {
    spatialQuery.restoreScene();
    nearbyIsolated.value = false;
    return;
  }
  const group = store.nearbyGroup.value;
  if (!group?.records.length) return;
  const members = nearbyMembers.value;
  const keep = [...new Set([
    group.sourceRefno,
    ...group.records.flatMap(record => [
      record.provenance.source.refno || record.inputs.sourceRefno,
      record.provenance.target.refno || record.inputs.targetRefno,
    ]),
  ].filter(Boolean))];
  if (keep.length === 0) return;
  nearbyIsolated.value = true;
  await spatialQuery.ensureRefnosLoaded(keep).catch(() => null);
  if (!nearbyIsolated.value || nearbyMembers.value !== members) return;
  spatialQuery.isolateRefnos(keep);
}

function resolveBranFromModelTree(normalizedRefno: string): string | null {
  const tree = getModelTreeInstance();
  if (!tree) return null;
  const nodes = tree.nodesById.value;
  let cur = nodes[normalizedRefno];
  let guard = 0;
  while (cur && guard < 16) {
    const noun = String(cur.type || '').toUpperCase();
    if (noun === 'BRAN') return cur.id;
    cur = cur.parentId ? nodes[cur.parentId] : undefined;
    guard += 1;
  }
  return null;
}

function getCurrentSelectedBrans(): string[] {
  const treeSelected = getModelTreeInstance()?.selectedIds.value;
  const candidates = [
    ...selectionStore.selectedRefnos.value,
    selectionStore.selectedRefno.value,
    ...(treeSelected ? [...treeSelected] : []),
  ].filter((refno): refno is string => !!refno);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const refno of candidates) {
    const normalized = refno.trim().replace(/\//g, '_');
    if (!normalized || seen.has(normalized)) continue;
    // 选中的是管件 / 直管时按所属 BRAN 算：在三维里点管道，点到的多半是它的构件
    const noun = (findNounByRefnoAcrossAllDbnos(normalized) || '').toUpperCase();
    const bran = noun === 'BRAN'
      ? normalized
      : (findOwnerBranRefnoAcrossAllDbnos(normalized) ?? resolveBranFromModelTree(normalized));
    if (!bran || seen.has(bran)) continue;
    seen.add(bran);
    out.push(bran);
  }
  return out;
}

/** 打开抽屉时自动检测所有管对的上限：管对数随管道数平方增长，选得多时只带入选择，等用户点「重新检测」。 */
const AUTO_DETECT_MAX_BRANS = 10;

async function detectCurrentSelectedBrans(options: { quiet?: boolean; auto?: boolean } = {}) {
  const refnos = getCurrentSelectedBrans();
  if (refnos.length === 0) {
    if (!options.quiet) {
      store.detectError.value = isRowMode.value || !store.nearbySupported.value
        ? '请选择至少 2 根管道，管件按所属管道计'
        : '选一根查周边，选多根查管间净距';
    }
    return;
  }
  // 导入的是整根管道：先前按直段选的改回整根量
  store.clearTubeKeys();
  if (refnos.length === 1) {
    store.setBranRefnos(refnos);
    if (isRowMode.value || !store.nearbySupported.value) {
      if (!options.quiet) {
        store.detectError.value = '请选择至少 2 根管道，管件按所属管道计';
      }
      return;
    }
    if (!options.auto) {
      await runNearbyForSource(refnos[0]!);
    }
    return;
  }
  if (isRowMode.value) {
    await detectPipeRowsSelected(refnos);
    return;
  }
  if (options.auto && refnos.length > AUTO_DETECT_MAX_BRANS) {
    store.setBranRefnos(refnos);
    store.detectNotice.value = `已选 ${refnos.length} 根，超过 ${AUTO_DETECT_MAX_BRANS} 根请手动检测`;
    return;
  }
  await detectBransWithDtxFallback(refnos);
}

if (typeof window !== 'undefined') {
  (window as typeof window & {
    __plant3dPipeDistanceE2E?: {
      detectBrans: (refnos: string[]) => Promise<void>;
      detectNearbyBrans: (sourceRefno: string) => Promise<void>;
      detectPipeRows: (refnos: string[], alignMode?: 'center' | 'bottom') => Promise<boolean>;
      detectPipeRowTubes: (tubeKeys: string[], alignMode?: 'center' | 'bottom') => Promise<boolean>;
      setDebugResults: (results: PipeDistanceResult[]) => void;
      getSnapshot: () => {
        selectedBranRefnos: string[];
        selectedTubeKeys: string[];
        detectError: string | null;
        detectNotice: string | null;
        nearbyGroup: typeof store.nearbyGroup.value;
        visibleResults: ClearanceRecord[];
        results: ClearanceRecord[];
      };
    };
  }).__plant3dPipeDistanceE2E = {
    detectBrans: detectBransWithDtxFallback,
    detectNearbyBrans: runNearbyForSource,
    detectPipeRows: async (refnos: string[], alignMode?: 'center' | 'bottom') => {
      store.setBranRefnos(refnos);
      store.clearTubeKeys();
      ensureBransLoadedInScene(refnos);
      return store.runPipeRowDetection({
        alignMode,
        sourceAnnotation: toolStore.activeAnnotationContext.value,
      });
    },
    detectPipeRowTubes: async (tubeKeys: string[], alignMode?: 'center' | 'bottom') => {
      store.setTubeKeys(tubeKeys);
      ensureBransLoadedInScene(store.selectedBranRefnos.value);
      return store.runPipeRowDetection({
        alignMode,
        sourceAnnotation: toolStore.activeAnnotationContext.value,
      });
    },
    setDebugResults: (results: PipeDistanceResult[]) => {
      store.setBranRefnos([...new Set(results.flatMap((result) => [result.pipeA, result.pipeB]))]);
      const maxInjectedDistance = Math.max(0, ...results.map((result) => result.distance));
      if (Number.isFinite(maxInjectedDistance)) {
        store.maxDistance.value = Math.max(store.maxDistance.value, Math.ceil(maxInjectedDistance));
      }
      store.showAnnotations.value = true;
      store.commitPipeDistanceResults(results);
      store.detectError.value = null;
    },
    getSnapshot: () => ({
      selectedBranRefnos: [...store.selectedBranRefnos.value],
      selectedTubeKeys: [...store.selectedTubeKeys.value],
      detectError: store.detectError.value,
      detectNotice: store.detectNotice.value,
      nearbyGroup: store.nearbyGroup.value,
      visibleResults: [...store.visibleResults.value],
      results: [...store.pipeResults.value],
    }),
  };
}

// --- result click ---
/** 定位外扩余量（design mm）：两点连线或单点的包围盒是扁的甚至零体积，四周各放出一截再飞。 */
const FOCUS_MARGIN_MM = 500;

/** 一组 design 世界 mm 点外扩后的场景包围盒（8 个角点逐一换到场景系，场景矩阵带旋转也不失真）。 */
function paddedSceneAabb(points: readonly Vec3[], transform: (point: Vec3) => Vec3): [number, number, number, number, number, number] {
  const lo = [0, 1, 2].map(axis => Math.min(...points.map(point => point[axis]!)) - FOCUS_MARGIN_MM);
  const hi = [0, 1, 2].map(axis => Math.max(...points.map(point => point[axis]!)) + FOCUS_MARGIN_MM);
  const corners = [lo[0]!, hi[0]!].flatMap(x => [lo[1]!, hi[1]!].flatMap(y => [lo[2]!, hi[2]!].map(z => transform([x, y, z]))));
  const bound = (axis: 0 | 1 | 2, pick: (...values: number[]) => number) => pick(...corners.map(corner => corner[axis]));
  return [bound(0, Math.min), bound(1, Math.min), bound(2, Math.min), bound(0, Math.max), bound(1, Math.max), bound(2, Math.max)];
}

/** 高亮这些 BRAN 并飞到测量截面上的点（design 世界 mm）外扩后的包围盒；没有场景矩阵时退回构件包围盒。 */
function focusDesignPoints(points: readonly Vec3[], refnos: readonly string[], expectedActiveId?: string | null) {
  const viewer = ctx.viewerRef.value;
  if (!viewer) return;
  try {
    const seq = ++focusRequestSeq;
    const unique = [...new Set(refnos.filter(Boolean))];
    const applyFocus = () => {
      const prev = viewer.scene.selectedObjectIds;
      if (prev.length > 0) viewer.scene.setObjectsSelected(prev, false);
      viewer.scene.ensureRefnos(unique);
      viewer.scene.setObjectsSelected(unique, true);
      const transform = createSceneTransformPoint();
      const aabb = transform && points.length > 0 ? paddedSceneAabb(points, transform) : viewer.scene.getAABB(unique);
      const segmentPoints = transform && points.length === 2
        ? [transform(points[0]!), transform(points[1]!)] as const
        : null;
      if (aabb) {
        const canvas = viewer.__dtxViewer?.canvas?.getBoundingClientRect();
        const pane = drawer.value?.getBoundingClientRect();
        let leftInsetPx = canvas && pane && !collapsed.value ? Math.max(0, pane.right - canvas.left) : 0;
        if (canvas && leftInsetPx > 0 && canvas.width - leftInsetPx < 300) {
          collapsed.value = true;
          leftInsetPx = 0;
        }
        viewer.cameraFlight.flyTo({ aabb, fit: true, duration: 0.8, segmentPoints, leftInsetPx });
      }
    };
    applyFocus();
    ensureBransLoadedInScene(unique, () => {
      if (!props.open || seq !== focusRequestSeq) return;
      if (expectedActiveId !== undefined && store.activeResultId.value !== expectedActiveId) return;
      applyFocus();
    });
  } catch {
    // ignore
  }
}

/** 行点击 / 定位：选中两侧构件（优先 provenance 实体 refno——平行直段记录的 inputs 是直段锚），飞到净距两端点的包围盒。 */
function onResultClick(record: ClearanceRecord) {
  store.setActiveResult(record.id);
  const points = record.snapshot
    ? [record.snapshot.sourcePoint, record.snapshot.targetPoint]
    : record.pipeRow ? [record.pipeRow.section.point] : [];
  focusDesignPoints(
    points.map(point => [point[0] * 1000, point[1] * 1000, point[2] * 1000] as Vec3),
    [record.provenance.source.refno || record.inputs.sourceRefno, record.provenance.target.refno || record.inputs.targetRefno],
    record.id,
  );
}

function close() {
  emit('update:open', false);
}

function releaseDrawer() {
  store.onlyActiveAnnotation.value = false;
  focusRequestSeq += 1;
  onResultRowHover(null);
  if (nearbyIsolated.value) {
    spatialQuery.restoreScene();
    nearbyIsolated.value = false;
  }
  if (isAnyPicking.value) {
    toolStore.cancelPickRefno();
  }
  pendingPick = null;
}

onUnmounted(() => {
  if (props.open) releaseDrawer();
});

watch(
  () => props.open,
  (open) => {
    if (!open) {
      releaseDrawer();
      return;
    }
    collapsed.value = false;
    if (store.selectedBranRefnos.value.length > 0 || store.pipeResults.value.length > 0) return;
    void detectCurrentSelectedBrans({ quiet: true, auto: true });
  },
);

// --- validation helpers ---
const resultMinDistanceInput = computed({
  get: () => store.resultMinDistance.value ?? 0,
  set: (v: number) => {
    const n = Number(v);
    store.setResultMinDistance(Number.isFinite(n) && n > 0 ? Math.round(n) : null);
  },
});

const filteredResults = computed(() => {
  const min = store.resultMinDistance.value;
  if (min === null) return store.listedResults.value;
  return store.listedResults.value.filter(record => (recordDistanceMm(record) ?? min) >= min);
});
const resultDetails = computed(() => new Map(filteredResults.value.map(record => [record.id, recordDetailTitle(record)])));
const hiddenCount = computed(() => filteredResults.value.length - store.visibleResults.value.length);
const selectedCount = computed(() => store.selectedBranRefnos.value.length);
const canDetectNearby = computed(() => !isRowMode.value && selectedCount.value === 1 && store.nearbySupported.value);
const detectLabel = computed(() => {
  if (store.isDetecting.value) return '检测中…';
  if (canDetectNearby.value) return '检测周边净距';
  if (store.modeResults.value.length) return '重新检测';
  return isRowMode.value ? '检测连排间距' : '检测管道净距';
});

/** 记录行显示的距离（mm）：无快照的记录给 null——行显示「—」，阈值筛选跳过它（与旧 `results` 恒有距离的行为一致）。 */
function recordDistanceMm(record: ClearanceRecord): number | null {
  const distanceM = record.snapshot?.distanceM;
  return Number.isFinite(distanceM) ? distanceM! * 1000 : null;
}

/** 行内数值：连排记录自带口径与单位（名义接触 / 名义重叠 / 缺外径 / 估算 ≈），其余记录与三维标注精度一致，相交写「相交」。 */
function recordDistanceText(record: ClearanceRecord): string {
  if (record.pipeRow) return pipeRowValueText(record);
  if (record.snapshot?.intersects) return '相交';
  const mm = recordDistanceMm(record);
  if (mm === null) return '—';
  const prefix = toLegacyApproximate(record.provenance.accuracyClass) ? '≈' : '';
  return prefix + (mm < 10 ? mm.toFixed(1) : Math.round(mm));
}

function metricLabel(record: ClearanceRecord): string {
  if (record.pipeRow) return record.pipeRow.metric === 'center-distance' ? '中心距' : '名义间隔';
  if (record.provenance.method === 'pca-axis') return '估算中心距';
  if (record.provenance.method === 'surface-to-surface') return '外表面净距';
  return computationMethodLabel(record.provenance.method);
}

function detailValue(record: ClearanceRecord): string {
  const mm = recordDistanceMm(record);
  if (mm === null || record.snapshot?.intersects) return recordDistanceText(record);
  if (record.pipeRow?.metric === 'derived-gap' && (record.pipeRow.signedGapM ?? 0) * 1000 <= PIPE_ROW_NOMINAL_CONTACT_TOLERANCE_MM) {
    return pipeRowValueText(record);
  }
  const approximate = record.pipeRow ? pipeRowGapEstimated(record.pipeRow) : toLegacyApproximate(record.provenance.accuracyClass);
  return `${approximate ? '≈' : ''}${mm.toFixed(1)} mm`;
}

function revealDetail(event: Event) {
  const details = event.currentTarget as HTMLDetailsElement;
  if (details.open) details.closest('.pipe-result')?.scrollIntoView({ block: 'nearest' });
}

function recordMissingReason(record: ClearanceRecord): string | null {
  void clearanceStore.missingReasonById?.value;
  return clearanceStore.getMissingReason?.(record.id) ?? null;
}

function recordStatusPrefix(record: ClearanceRecord): string {
  const missing = recordMissingReason(record);
  if (missing) return `已过期 · ${missing} · `;
  return record.status === 'stale' ? '已过期 · ' : record.status === 'failed' ? '重算失败，旧值 · ' : '';
}

function canRemeasurePipeRecord(record: ClearanceRecord): boolean {
  if (record.status !== 'stale' && record.status !== 'failed') return false;
  if (recordMissingReason(record)) return false;
  if (record.provenance.method === 'parallel-centerline') return false;
  return true;
}

async function remeasurePipeRecord(record: ClearanceRecord): Promise<void> {
  if (!canRemeasurePipeRecord(record)) return;
  if (record.pipeRow) {
    const refnos = Array.from(new Set([
      ...store.selectedBranRefnos.value,
      record.provenance.source.refno || '',
      record.provenance.target.refno || '',
    ].filter(Boolean)));
    if (refnos.length >= 2) {
      await detectPipeRowsSelected(refnos);
    }
    return;
  }
  await getWorkMeasurementSync.remeasureClearance(record.id);
}

const nearbyGroupNotice = computed(() => {
  const explicit = getWorkMeasurementSync.nearbyGroupStale.value;
  if (explicit) return explicit;
  const group = store.nearbyGroup.value;
  if (!group) return null;
  if (group.hasInvalidatedHits) {
    return { state: 'changed' as const, reason: '周边结果已失效，请重测', canRedetect: true };
  }
  return null;
});

/** 非连排、非相交净距记录的三轴分量摘要（mm），便于判断管线走向调整量。 */
function recordVectorText(record: ClearanceRecord): string {
  if (record.pipeRow || !record.snapshot || record.snapshot.intersects) return '';
  const [vx, vy, vz] = record.snapshot.vector;
  if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) return '';
  return `ΔX ${Math.round(Math.abs(vx) * 1000)} · ΔY ${Math.round(Math.abs(vy) * 1000)} · ΔZ ${Math.round(Math.abs(vz) * 1000)} mm`;
}
const OD_EVIDENCE_LABELS: Readonly<Record<OutsideDiameterEvidence, string>> = Object.freeze({
  catalogue: '目录外径',
  'bore-estimate': '通径估算',
  'legacy-member': '旧服务端成员外径，估算',
  unverified: '来源不可证',
  missing: '缺失',
});

function pointText(point: readonly number[]): string {
  return `(${point.map(v => v.toFixed(3)).join(', ')})`;
}

/**
 * 行悬停说明：连排记录给归排方式、截面位置、两侧外径与来源、关键点坐标；外表面净距记录给最近处（相交处）落在哪两个构件上；
 * 所有记录附计算警告。
 */
function recordDetailTitle(record: ClearanceRecord): string | undefined {
  const pipeRow = record.pipeRow;
  const warnings = computationWarningsText(record.provenance.warnings);
  if (!pipeRow) {
    const crossing = store.crossingFor(record);
    const snap = record.snapshot;
    return [
      `${metricLabel(record)} ${detailValue(record)}`,
      pipeClearanceLeavesText(record, findNounByRefnoAcrossAllDbnos),
      record.provenance.method === 'surface-to-surface' && snap?.witness === 'closest-points' && !snap.intersects
        ? `最近点（m）：${pointText(snap.sourcePoint)} → ${pointText(snap.targetPoint)}
目标相对源点高差 ${((snap.targetPoint[2] - snap.sourcePoint[2]) * 1000).toFixed(1)} mm`
        : '',
      crossing ? `局部轴夹角 ${crossing.angleDeg.toFixed(2)}°（${crossing.sourceSegment} ↔ ${crossing.targetSegment}）`
        : record.status === 'current' && record.provenance.method === 'surface-to-surface'
          ? '未能在同版模型上唯一核实两侧直管内部的最近点，不标注夹角。' : '',
      warnings,
    ].filter(Boolean).join('\n') || undefined;
  }
  const [x, y, z] = pipeRow.section.point;
  const od = (side: PipeRowSideOd) => `${side.odM === null ? '—' : `${Math.round(side.odM * 10000) / 10} mm`}（${OD_EVIDENCE_LABELS[side.evidence]}）`;
  const pairKey = pipeRowPairKey(record);
  const sibling = store.pipeResults.value.find(other => other.id !== record.id && pipeRowPairKey(other) === pairKey);
  const pair = sibling ? [record, sibling] : [record];
  const centers = pair.find(item => item.pipeRow?.metric === 'center-distance')?.snapshot;
  const surface = pair.find(item => item.pipeRow?.metric === 'derived-gap')?.snapshot;
  const bottom = pipeRow.bottomPoints;
  return [
    pair.map(item => `${metricLabel(item)} ${detailValue(item)}`).join(' · '),
    `${pipeRow.alignMode === 'center' ? '管中心成排' : '管底对齐'} · 截面点 (${x.toFixed(3)}, ${y.toFixed(3)}, ${z.toFixed(3)}) m · 沿管向 ${pipeRow.section.axialStartM.toFixed(3)}–${pipeRow.section.axialEndM.toFixed(3)} m`,
    `外径：${od(pipeRow.sourceOd)} / ${od(pipeRow.targetOd)}`,
    centers ? `中心点：${pointText(centers.sourcePoint)} / ${pointText(centers.targetPoint)} m` : '',
    surface ? `外表面点：${pointText(surface.sourcePoint)} / ${pointText(surface.targetPoint)} m` : '',
    bottom ? `管底点：${pointText(bottom[0])} / ${pointText(bottom[1])} m` : '',
    warnings,
  ].filter(Boolean).join('\n');
}

function pipeRowSectionText(record: ClearanceRecord): string {
  const section = record.pipeRow?.section;
  return section ? `区段 ${(section.axialEndM - section.axialStartM).toFixed(2)} m` : '';
}

/** 识别预览：只展示与当前归排方式一致的最近一次连排检测（§8 第 3、4 点）。 */
const rowPreview = computed(() => {
  const detection = store.lastRowDetection.value;
  if (!detection || !isRowMode.value || detection.alignMode !== store.pipeRowAlignMode.value) return null;
  const generated = detection.groups.filter(group => isFormalPipeRowGroup(group) || store.confirmedRowKeys.value.has(group.key));
  const grouped = new Set(detection.groups.flatMap(group => group.members.map(member => member.anchorRefno)));
  return {
    groups: detection.groups,
    generatedRows: generated.length,
    generatedPairs: generated.reduce((n, group) => n + group.pairs.length, 0),
    incompleteCount: detection.groups.filter(group => group.incomplete).length,
    held: detection.groups.filter(group => !group.incomplete && !isFormalPipeRowGroup(group) && !store.confirmedRowKeys.value.has(group.key)),
    unplaced: [...new Set(detection.sections.flatMap(section => section.unplacedAnchors))].filter(anchor => !grouped.has(anchor)),
    supportNormalDegenerate: detection.supportNormalDegenerate,
  };
});

function rowStatus(group: PipeRowGroup): Readonly<{ text: string; held: boolean }> {
  if (group.incomplete) return { text: '分组不完整，补齐数据后重测', held: false };
  if (isFormalPipeRowGroup(group)) return { text: '已生成', held: false };
  if (store.confirmedRowKeys.value.has(group.key)) return { text: '已确认生成', held: false };
  const reasons = [
    group.ambiguous ? '多解' : '',
    group.estimatedGrouping ? '估算外径' : '',
  ].filter(Boolean);
  return { text: `待确认（${reasons.join('、')}）`, held: true };
}

function rowMembersText(group: PipeRowGroup): string {
  return group.members.map(member => member.branRefno).join(' · ');
}

/** 悬停看每对相邻：直段锚点与该对截面中心距。 */
function rowPairsTitle(group: PipeRowGroup): string {
  return group.pairs
    .map(pair => `${pair.source.anchorRefno} ↔ ${pair.target.anchorRefno}：中心距 ${Math.round(pair.centerDistanceMm)} mm`)
    .join('\n');
}

function nominalGap(mm: number | null, estimated: boolean) {
  if (mm === null) return '缺外径';
  const prefix = estimated ? '≈' : '';
  if (Math.abs(mm) <= PIPE_ROW_NOMINAL_CONTACT_TOLERANCE_MM) return prefix + '名义接触';
  return prefix + (mm < 0 ? '名义重叠 ' : '') + Math.abs(mm).toFixed(1) + ' mm';
}

function sectionLevelText(member: PipeRowMember) {
  const level = pipeSectionLevels(member.run, member.centerMm);
  return [
    `中心 Z ${level.centerMm.toFixed(1)}`,
    level.odMm !== null ? `目录外径 ${level.odMm.toFixed(1)}` : '无可靠直管外径',
    level.bottomMm !== null && level.topMm !== null
      ? `管底 Z ${level.bottomMm.toFixed(1)} · 管顶 Z ${level.topMm.toFixed(1)}`
      : '该处无法确定管底与管顶',
  ].join(' · ');
}

function locateMinGap(group: PipeRowGroup) {
  const section = group.commonSection;
  if (!section || section.minGapMm === null) return;
  const pair = section.adjacent.find(p => p.signedGapMm === section.minGapMm);
  if (!pair) return;
  const members = [pair.source, pair.target];
  const active = store.pipeRowGroupRecords(group.key).find(r => r.pipeRow?.metric === 'derived-gap'
    && r.pipeRow.section.axialStartM * 1000 <= section.sectionT && section.sectionT <= r.pipeRow.section.axialEndM * 1000
    && members.every(m => m.anchorRefno === r.inputs.sourceRefno || m.anchorRefno === r.inputs.targetRefno));
  if (active && !store.hiddenResultIds.value.has(active.id)) store.setActiveResult(active.id);
  focusDesignPoints(
    members.map(m => [m.centerMm.x, m.centerMm.y, m.centerMm.z] as Vec3),
    members.map(m => m.branRefno),
    store.activeResultId.value,
  );
}

function rowLengthText(group: PipeRowGroup): string {
  return `${((group.section.axialEndMm - group.section.axialStartMm) / 1000).toFixed(2)} m`;
}

function isRowHidden(group: PipeRowGroup): boolean {
  const records = store.pipeRowGroupRecords(group.key);
  return records.length > 0 && records.every(record => store.hiddenResultIds.value.has(record.id));
}

function toggleRowHidden(group: PipeRowGroup) {
  store.setPipeRowGroupHidden(group.key, !isRowHidden(group));
}

function confirmRows(groups: readonly PipeRowGroup[]) {
  store.confirmPipeRowGroups(groups.map(group => group.key));
}

function locateRow(group: PipeRowGroup) {
  focusDesignPoints(
    (group.commonSection?.members ?? group.members).map(member => [member.centerMm.x, member.centerMm.y, member.centerMm.z] as Vec3),
    group.members.map(member => member.branRefno),
  );
}

const PIPE_ROW_FALLBACK_NORMAL_OPTIONS = [
  ['none', '未指定'],
  ['+x', '+X'],
  ['-x', '−X'],
  ['+y', '+Y'],
  ['-y', '−Y'],
] as const;

/**
 * 数值输入框在失焦或回车时才提交（边打边夹会把 1500 的「1」先夹成 50）；换算后回写输入框——
 * 值没变时 Vue 不重画，留空或超界的框会一直那样留着。
 */
function commitNumberInput(event: Event, parse: (raw: string) => number): number {
  const input = event.target as HTMLInputElement;
  const value = parse(input.value);
  input.value = String(value);
  return value;
}

/** 「最大距离」（mm）与「中心距估算的最大夹角」（°）的取值范围和缺省。 */
const MAX_DISTANCE_INPUT = Object.freeze({ min: 50, max: 2000, fallback: 500 });
const MAX_ANGLE_INPUT = Object.freeze({ min: 1, max: 15, fallback: 5 });

function onMaxAdjacentChange(event: Event) {
  store.pipeRowMaxAdjacentMm.value = commitNumberInput(event, raw => positiveMmInput(raw, PIPE_ROW_DEFAULT_MAX_ADJACENT_MM));
}

function onMinCommonChange(event: Event) {
  store.pipeRowMinCommonMm.value = commitNumberInput(event, raw => positiveMmInput(raw, PIPE_ROW_DEFAULT_MIN_COMMON_MM));
}

function onMaxDistanceChange(event: Event) {
  store.maxDistance.value = commitNumberInput(event, raw => clampedNumberInput(raw, MAX_DISTANCE_INPUT));
}

function onMaxAngleChange(event: Event) {
  store.maxAngle.value = commitNumberInput(event, raw => clampedNumberInput(raw, MAX_ANGLE_INPUT));
}

function isResultHidden(id: string): boolean {
  return store.hiddenResultIds.value.has(id);
}

function onResultRowHover(id: string | null) {
  ctx.dimensionSystem.value?.viewport.setHover(id ? `clearance:${id}` : null);
}
</script>

<template>
  <section v-if="open"
    ref="drawer"
    class="measure-pane m-float pipe-dist"
    aria-label="管道距离"
    data-testid="pipe-distance-drawer"
    @pointerdown.stop
    @wheel.stop
    @click.stop>
    <header class="m-heading">
      <span>管道距离</span>
      <span v-if="collapsed || isAnyPicking" class="m-subtle m-grow">
        {{
          isAnyPicking
            ? (isBoxPicking ? '框选' : '点选') + (tubePicking ? '直段' : '管道')
            : '已选 ' + selectedCount + ' 根'
        }}
      </span>
      <div class="m-row">
        <button v-if="!isAnyPicking"
          class="m-icon"
          type="button"
          :title="collapsed ? '展开管道距离' : '收起管道距离'"
          :aria-expanded="!collapsed"
          @click="collapsed = !collapsed">
          <ChevronDown v-if="collapsed" />
          <ChevronUp v-else />
        </button>
        <button class="m-icon" type="button" title="关闭管道距离" @click="close"><X /></button>
      </div>
    </header>
    <div v-if="isAnyPicking" class="m-section" data-testid="pipe-distance-picking">
      <div v-if="isPicking" class="m-row m-between">
        <span role="status">本次已选 {{ toolStore.pickedRefnos.value.length }} {{ tubePicking ? '段' : '根' }}</span>
        <button type="button" class="m-primary" @click="toolStore.confirmPickRefno()">确认 (Enter)</button>
        <button type="button" @click="toolStore.cancelPickRefno()">取消 (Esc)</button>
      </div>
      <div v-else class="m-row">
        <span class="m-grow">向左框选完全包含项，向右框选相交项。</span>
        <button type="button" @click="toolStore.cancelPickRefno()">取消 (Esc)</button>
      </div>
      <span v-if="isRowMode" class="m-subtle">确认后自动检测连排间距。</span>
    </div>
    <div v-show="!collapsed && !isAnyPicking" class="m-scroll">
      <div class="m-section">
        <div class="m-switch" role="group" aria-label="检测模式">
          <button v-for="mode in ([['all-pairs', '所有管对'], ['pipe-row', '连排相邻']] as const)"
            :key="mode[0]"
            type="button"
            :aria-pressed="store.detectionMode.value === mode[0]"
            :disabled="store.isDetecting.value"
            @click="store.detectionMode.value = mode[0]">
            {{ mode[1] }}
          </button>
        </div>
        <div v-if="isRowMode" class="m-field" data-testid="pipe-row-pick-level">
          <span>选择对象</span>
          <div class="m-switch" role="group" aria-label="选择对象">
            <button v-for="level in ([['bran', '整根管道'], ['tube', '直段']] as const)"
              :key="level[0]"
              type="button"
              :disabled="store.isDetecting.value"
              :aria-pressed="pickLevel === level[0]"
              @click="pickLevel = level[0]">
              {{ level[1] }}
            </button>
          </div>
        </div>
        <div class="m-actions">
          <button type="button"
            :disabled="store.isDetecting.value"
            :title="tubePicking ? '逐段选择直管' : '逐根选择管道'"
            @click="startPickBran()">
            <MousePointerClick />
            点选
          </button>
          <button type="button"
            :disabled="store.isDetecting.value"
            :title="tubePicking ? '框选直段' : '框选管道'"
            @click="startPickBran(true)">
            <BoxSelect />
            框选
          </button>
          <button type="button"
            :disabled="store.isDetecting.value"
            title="检测所选管件所属的整根管道"
            @click="detectCurrentSelectedBrans()">
            检测当前选中
          </button>
        </div>
        <p v-if="tubePicking" class="m-help">已选直段的管道只测所选段，其余测整根。</p>
        <template v-if="selectedCount">
          <div class="m-row m-between">
            <span>
              已选 {{ selectedCount }} 根管道
              <span v-if="isRowMode && store.selectedTubeKeys.value.length">
                ，含 {{ store.selectedTubeKeys.value.length }} 个直段
              </span>
            </span>
            <button type="button" class="m-link" :disabled="store.isDetecting.value" @click="store.clearBranRefnos()">
              清空选择
            </button>
          </div>
          <div class="m-scroll pipe-selection">
            <span v-for="refno in store.selectedBranRefnos.value" :key="refno" class="m-row">
              {{ refno }}{{ isRowMode && isTubeRestricted(refno) ? '（直段）' : '' }}
              <button type="button"
                class="m-icon"
                :title="'移除管道 ' + refno"
                :disabled="store.isDetecting.value"
                @click="store.removeBranRefno(refno)">
                <X />
              </button>
            </span>
            <div v-if="isRowMode && store.selectedTubeKeys.value.length" data-testid="pipe-row-selected-tubes">
              <div v-for="key in store.selectedTubeKeys.value" :key="key" class="m-row m-between" :title="key">
                {{ tubeChipText(key) }}
                <button type="button"
                  class="m-icon"
                  :title="'移除直段 ' + tubeChipText(key)"
                  :disabled="store.isDetecting.value"
                  @click="store.removeTubeKey(key)">
                  <X />
                </button>
              </div>
            </div>
          </div>
          <p v-if="store.selectedTubeKeys.value.length && !isRowMode" class="m-help">
            按整根管道检测。
          </p>
        </template>
        <p v-if="selectedCount < 2 && !store.isDetecting.value" class="m-help" role="status">
          {{
            isRowMode
              ? '选择至少两根管道，确认后自动检测。'
              : store.nearbySupported.value
                ? '选一根查周边净距，选多根检测所有管对。'
                : '选择至少两根管道。'
          }}
        </p>
      </div>
      <InsulationPanel :branches="store.selectedBranRefnos.value" :radius="store.maxDistance.value"
        :groups="isRowMode ? (rowPreview?.groups ?? []) : undefined" :displayed="store.showAnnotations.value" />
      <div class="m-section">
        <template v-if="isRowMode">
          <div class="m-field">
            <span>归排方式</span>
            <div class="m-switch" role="group" aria-label="归排方式">
              <button v-for="align in ([['center', '管中心成排'], ['bottom', '管底对齐']] as const)"
                :key="align[0]"
                type="button"
                :aria-pressed="store.pipeRowAlignMode.value === align[0]"
                :disabled="store.isDetecting.value"
                @click="store.pipeRowAlignMode.value = align[0]">
                {{ align[1] }}
              </button>
            </div>
          </div>
          <template v-if="store.pipeRowAlignMode.value === 'bottom'">
            <label class="m-field">
              <span>竖管支承法向</span>
              <select id="pipe-row-fallback-normal"
                v-model="store.pipeRowFallbackNormal.value"
                data-testid="pipe-row-fallback-normal">
                <option v-for="option in PIPE_ROW_FALLBACK_NORMAL_OPTIONS" :key="option[0]" :value="option[0]">
                  {{ option[1] }}
                </option>
              </select>
            </label>
            <p v-if="rowPreview?.supportNormalDegenerate" class="m-warning">
              竖管需指定贴靠方向，请调整后重测。
            </p>
          </template>
          <label class="m-field" title="相邻中心距超过此值时断开分排">
            <span>排内相邻上限</span>
            <span class="m-input">
              <input id="pipe-row-max-adjacent"
                :value="store.pipeRowMaxAdjacentMm.value"
                type="number"
                min="1"
                data-testid="pipe-row-max-adjacent"
                @change="onMaxAdjacentChange" />
              <span>mm</span>
            </span>
          </label>
          <label class="m-field" title="选择直段时不限制共同区段长度">
            <span>最短共同区段</span>
            <span class="m-input">
              <input id="pipe-row-min-common"
                :value="store.pipeRowMinCommonMm.value"
                type="number"
                min="1"
                data-testid="pipe-row-min-common"
                @change="onMinCommonChange" />
              <span>mm</span>
            </span>
          </label>
          <div class="m-row">
            <label class="m-check" data-testid="pipe-row-both-metrics">
              <input v-model="store.pipeRowBothMetrics.value" type="checkbox" />
              同时显示中心距
            </label>
            <label class="m-check" data-testid="pipe-row-key-points">
              <input v-model="store.pipeRowKeyPoints.value" type="checkbox" />
              显示三维关键点
            </label>
          </div>
        </template>
        <template v-else>
          <label class="m-field">
            <span>最大距离</span>
            <span class="m-input">
              <input id="pipe-distance-max-distance"
                :value="store.maxDistance.value"
                type="number"
                min="50"
                max="2000"
                data-testid="pipe-distance-max-distance"
                @change="onMaxDistanceChange" />
              <span>mm</span>
            </span>
          </label>
          <label class="m-field" title="仅用于中心距估算">
            <span>中心距最大夹角</span>
            <span class="m-input">
              <input id="pipe-distance-max-angle"
                :value="store.maxAngle.value"
                type="number"
                min="1"
                max="15"
                data-testid="pipe-distance-max-angle"
                @change="onMaxAngleChange" />
              <span>°</span>
            </span>
          </label>
        </template>
        <button class="m-primary"
          data-testid="pipe-distance-detect"
          type="button"
          :disabled="store.isDetecting.value || (!canDetectNearby && selectedCount < 2)"
          @click="canDetectNearby ? handleDetectNearby() : handleDetect()">
          <RefreshCw v-if="store.modeResults.value.length" />
          {{ detectLabel }}
        </button>
        <div v-if="!isRowMode && store.isDetecting.value && store.detectProgress.value"
          class="m-row m-between"
          role="status"
          data-testid="pipe-distance-progress">
          <span>已算 {{ store.detectProgress.value.done }} / {{ store.detectProgress.value.total }} 对</span>
          <button type="button" @click="store.cancelDetection()">取消</button>
        </div>
        <div v-if="store.detectError.value" class="m-error" role="alert">{{ store.detectError.value }}</div>
        <div v-if="store.detectNotice.value" data-testid="pipe-distance-notice" role="status">
          {{ store.detectNotice.value }}
        </div>
        <details v-if="store.detectDiagnostics.value.length"
          class="m-inline-fold"
          data-testid="pipe-distance-diagnostics">
          <summary>{{ diagnosticsSummary }}</summary>
          <ul>
            <li v-for="(line, index) in store.detectDiagnostics.value" :key="index">{{ line }}</li>
          </ul>
        </details>
        <div class="m-row">
          <label class="m-check">
            <input v-model="store.showAnnotations.value" type="checkbox" />
            显示距离标注
          </label>
          <label v-if="store.listedResults.value.length > 1 || store.onlyActiveAnnotation.value"
            class="m-check"
            title="只显示当前管对的标注，关闭面板后恢复">
            <input v-model="store.onlyActiveAnnotation.value"
              :disabled="!store.showAnnotations.value"
              type="checkbox"
              data-testid="pipe-distance-only-active" />
            仅标当前
          </label>
          <label class="m-check" title="保留测量对象的原色，关闭后恢复。">
            <input v-model="clearanceStore.xrayUnrelatedModels.value"
              type="checkbox"
              data-testid="clearance-xray-unrelated-toggle" />
            淡化其他构件
          </label>
        </div>
        <details class="m-inline-fold">
          <summary>{{ isRowMode ? '归排与间距说明' : '净距与中心距说明' }}</summary>
          <div v-if="isRowMode" class="m-help m-stack">
            <p>按共同直段的中心线归排，中心距超限则分排。手选直段不限长度。</p>
            <p>管底沿世界坐标上方向对齐，近竖直管组用指定法向。</p>
            <p>先确认待定管排，再生成标注。</p>
            <p>按外径估算名义间隔，可加注中心距。</p>
            <p>关键点含管中心和表面点。管底对齐时另标管底点和支承线。</p>
          </div>
          <p v-else class="m-help">
            净距按管外表面计算，含交叉和斜交。最大夹角仅用于估算中心距。
          </p>
        </details>
      </div>

      <div v-if="rowPreview && rowPreview.groups.length" data-testid="pipe-row-preview">
        <div class="m-heading" data-testid="pipe-row-summary">
          <span>
            识别 {{ rowPreview.groups.length }} 排，已生成 {{ rowPreview.generatedRows }} 排 /
            {{ rowPreview.generatedPairs }} 对
          </span>
          <span v-if="rowPreview.incompleteCount" class="m-warning">{{ rowPreview.incompleteCount }} 排不完整</span>
          <span v-if="rowPreview.held.length" class="m-warning">{{ rowPreview.held.length }} 排待确认</span>
          <button v-if="rowPreview.held.length > 1" type="button" @click="confirmRows(rowPreview.held)">
            全部确认
          </button>
        </div>
        <div v-for="(group, index) in rowPreview.groups"
          :key="group.key"
          data-testid="pipe-row-preview-row"
          class="m-result">
          <div class="m-row">
            <strong>排 {{ index + 1 }}</strong>
            <span class="m-grow">
              {{ group.members.length }} 根 · {{ group.pairs.length }} 对 · {{ rowLengthText(group) }}
            </span>
            <span :class="rowStatus(group).held || group.incomplete ? 'm-warning' : 'm-link'">
              {{ rowStatus(group).text }}
            </span>
          </div>
          <template v-if="!rowStatus(group).held && !group.incomplete">
            <details v-if="group.commonSection" class="m-inline-fold" data-testid="pipe-row-common">
              <summary>同截面中心跨度 {{ group.commonSection.spanMm.toFixed(1) }} mm</summary>
              <p class="m-help">
                沿排向投影 · 名义外宽
                {{ group.commonSection.nominalWidthMm === null ? '缺外径' : (group.commonSection.estimated ? '≈' : '') + group.commonSection.nominalWidthMm.toFixed(1) + ' mm' }}
                · 最小名义间隔 {{ nominalGap(group.commonSection.minGapMm, group.commonSection.estimated) }}
              </p>
              <p v-for="pair in group.commonSection.adjacent" :key="pair.source.anchorRefno" class="pipe-detail">
                {{ pair.source.branRefno }} ↔ {{ pair.target.branRefno }} · 中心距 {{ pair.centerDistanceMm.toFixed(1) }} mm
                · 名义间隔 {{ nominalGap(pair.signedGapMm, group.commonSection.estimated) }}
              </p>
              <details class="m-inline-fold" data-testid="pipe-section-levels">
                <summary>直管截面标高（设计坐标，mm）</summary>
                <p v-for="member in group.commonSection.members" :key="member.anchorRefno" class="pipe-detail">
                  {{ member.branRefno }} · {{ sectionLevelText(member) }}
                </p>
                <p class="m-help">管底与管顶取各管轴线法截面的下缘和上缘，不计保温和管件。</p>
              </details>
              <button v-if="group.commonSection.minGapMm !== null" type="button" @click="locateMinGap(group)">
                定位最小名义间隔
              </button>
            </details>
            <p v-else class="m-help">各管段没有共同截面，仅列出逐对结果。</p>
          </template>
          <details class="m-inline-fold">
            <summary :title="rowPairsTitle(group)">{{ rowMembersText(group) }}</summary>
            <p class="pipe-detail">{{ rowPairsTitle(group) }}</p>
          </details>
          <p v-for="line in group.diagnostics" :key="line" class="m-warning">{{ line }}</p>
          <div class="m-actions">
            <button v-if="rowStatus(group).held" type="button" class="m-primary" @click="confirmRows([group])">
              确认生成
            </button>
            <button v-if="store.pipeRowGroupRecords(group.key).length" type="button" @click="toggleRowHidden(group)">
              {{ isRowHidden(group) ? '显示本排' : '隐藏本排' }}
            </button>
            <button type="button" @click="locateRow(group)">定位</button>
          </div>
        </div>
      </div>
      <p v-if="rowPreview?.unplaced.length" class="m-section m-warning">未归排 {{ rowPreview.unplaced.join('、') }}</p>
      <div class="m-heading">
        <span>
          检测结果
          <span class="m-subtle">
            {{ store.visibleResults.value.length }}
            <template v-if="store.visibleResults.value.length !== store.listedResults.value.length">
              / {{ store.listedResults.value.length }}
            </template>
          </span>
        </span>
        <button v-if="store.modeResults.value.length"
          type="button"
          class="m-plain"
          :disabled="store.isDetecting.value"
          @click="store.clearModeResults()">
          <Trash2 />
          清空本模式
        </button>
      </div>
      <div v-if="store.modeResults.value.length" class="m-section">
        <div class="m-row">
          <label class="m-input m-grow">
            <span>仅看 ≥</span>
            <input v-model.number="resultMinDistanceInput" type="number" min="0" max="2000" placeholder="0" />
            <span>mm</span>
          </label>
          <button type="button"
            class="m-link"
            title="清除筛选，恢复本模式隐藏的结果"
            @click="store.resetResultFilters()">
            重置筛选
          </button>
        </div>
        <span v-if="hiddenCount > 0" class="m-help">已隐藏 {{ hiddenCount }} 条标注</span>
      </div>
      <div v-if="store.otherModeVisibleCount.value && !store.onlyActiveAnnotation.value" data-testid="pipe-distance-other-mode" class="m-section">
        <div class="m-row">
          <span class="m-grow">三维中还有 {{ store.otherModeVisibleCount.value }} 条其他模式的结果</span>
          <button type="button" @click="store.hideOtherModeResults()">隐藏其他</button>
        </div>
      </div>
      <div v-if="!isRowMode && store.nearbyGroup.value" data-testid="pipe-distance-nearby-group" class="m-section">
        <p>
          {{ store.nearbyGroup.value.sourceRefno }} 周边 {{ store.nearbyGroup.value.radiusMm }} mm 内有
          {{ store.nearbyGroup.value.records.length }} 根管道
        </p>
        <span v-if="nearbyGroupNotice" class="m-warning" data-testid="pipe-distance-nearby-stale-badge">
          {{ nearbyGroupNotice.reason }}
        </span>
        <div class="m-actions">
          <button type="button"
            :disabled="store.isDetecting.value || nearbyGroupNotice?.canRedetect === false"
            :title="nearbyGroupNotice?.canRedetect === false ? nearbyGroupNotice.reason : undefined"
            data-testid="pipe-distance-nearby-redetect"
            @click="handleRedetectNearby">
            {{ nearbyGroupNotice?.canRedetect ? '按最新模型重测' : '重新检测周边' }}
          </button>
          <button v-if="store.nearbyGroup.value.records.length || nearbyIsolated"
            type="button"
            :aria-pressed="nearbyIsolated"
            data-testid="pipe-distance-nearby-isolate"
            @click="toggleIsolateNearby">
            {{ nearbyIsolated ? '恢复场景' : '只看周边' }}
          </button>
          <button type="button"
            title="查看该管道与墙、柱、楼板、设备的最近净距"
            data-testid="pipe-distance-jump-structure"
            @click="jumpToStructureClearance">
            结构净距
          </button>
        </div>
      </div>
      <p v-if="!store.listedResults.value.length" class="m-section m-help">暂无检测结果</p>
      <p v-else-if="!filteredResults.length" class="m-section m-help">没有符合筛选的结果。</p>
      <div v-for="record in filteredResults"
        :key="record.id"
        class="m-result pipe-result"
        :data-drawn="store.activeResultId.value === record.id"
        :data-hidden="isResultHidden(record.id)"
        :title="resultDetails.get(record.id)"
        data-testid="pipe-distance-result"
        @mouseenter="onResultRowHover(record.id)"
        @mouseleave="onResultRowHover(null)"
        @click="onResultClick(record)">
        <div class="m-row">
          <strong class="m-value">
            {{ recordDistanceText(record) }}
            <span v-if="!record.pipeRow && !record.snapshot?.intersects && recordDistanceMm(record) !== null">mm</span>
          </strong>
          <span class="m-grow m-subtle">{{ metricLabel(record) }}</span>
          <span v-if="isResultHidden(record.id)" class="m-subtle">已隐藏</span>
          <button v-if="canRemeasurePipeRecord(record)"
            type="button"
            :disabled="clearanceStore.isComputing.value || store.isDetecting.value"
            title="按最新模型重测"
            :data-testid="'pipe-distance-remeasure-' + record.id"
            @click.stop="void remeasurePipeRecord(record)">
            重测
          </button>
          <button type="button"
            class="m-icon"
            :title="isResultHidden(record.id) ? '显示该条标注' : '隐藏该条标注'"
            @click.stop="store.toggleResultHidden(record.id)">
            <EyeOff v-if="isResultHidden(record.id)" />
            <Eye v-else />
          </button>
          <button type="button" class="m-icon" title="定位" @click.stop="onResultClick(record)"><Locate /></button>
        </div>
        <span v-if="store.crossingFor(record)" class="m-subtle" data-testid="pipe-local-angle">
          局部轴夹角 {{ store.crossingFor(record)?.angleDeg.toFixed(2) }}°
        </span>
        <span class="pipe-pair">
          {{ record.provenance.source.refno || record.inputs.sourceRefno }} ↔
          {{ record.provenance.target.refno || record.inputs.targetRefno }}
        </span>
        <div class="m-row m-between">
          <span v-if="recordStatusPrefix(record) || record.pipeRow || recordVectorText(record)"
            :class="recordMissingReason(record) ? 'm-error' : recordStatusPrefix(record) ? 'm-warning' : 'm-subtle'">
            {{ recordStatusPrefix(record) }}{{ record.pipeRow ? pipeRowSectionText(record) : recordVectorText(record) }}
          </span>
          <details v-if="resultDetails.get(record.id)" class="m-inline-fold" @toggle="revealDetail" @click.stop>
            <summary>测量依据</summary>
            <p class="pipe-detail">{{ resultDetails.get(record.id) }}</p>
            <ClearanceRuleActions v-if="record.snapshot && record.status === 'current' && record.pipeRow?.metric !== 'center-distance'"
              :source="record.provenance.source.refno || record.inputs.sourceRefno"
              :target="record.provenance.target.refno || record.inputs.targetRefno"
              :measured-mm="record.snapshot.distanceM * 1000"
              :basis="record.provenance.method === 'surface-to-surface' ? 'mesh' : 'estimate'"
              :label="metricLabel(record)" :rule-ids="['layout-005','hyd-001-4','hyd-001-5']" />
          </details>
        </div>
      </div>
      <div class="m-section m-help" data-testid="pipe-distance-persistence">
        <span :class="{ 'm-warning': effectivePersistenceError }">
          {{ effectivePersistenceLabel }}
          <template v-if="effectivePersistenceError">· {{ effectivePersistenceError }}</template>
        </span>
        <button v-if="effectivePersistenceError || effectivePersistenceLabel.includes('未落盘')"
          type="button"
          @click="retryPersistRecords()">
          重试保存
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped lang="scss">
.pipe-dist .m-field { grid-template-columns: minmax(90px, 32%) minmax(0, 1fr); }
.pipe-selection {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 6px;
  max-height: 90px;

  > span { background: var(--m-bg); padding-left: 6px; }
  > div { width: 100%; }
}
.pipe-dist .pipe-result {
  padding-block: 6px;
  gap: 2px;
  cursor: pointer;
  .pipe-pair { font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .m-inline-fold[open] { flex-basis: 100%; }
}
.pipe-result[data-hidden='true'] .m-value { color: var(--m-muted); }
.pipe-detail { white-space: pre-line; cursor: text; }
@container measure (max-width: 219px) {
  .pipe-dist .m-field { grid-template-columns: minmax(0, 1fr); }
}
</style>
