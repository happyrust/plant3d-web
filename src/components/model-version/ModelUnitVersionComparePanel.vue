<script setup lang="ts">
import { computed, markRaw, nextTick, onBeforeUnmount, onMounted, ref, toRaw, watch } from 'vue';

import { Box, History, ListFilter, LocateFixed, Search } from 'lucide-vue-next';

import HistoryPlaybackBar from './HistoryPlaybackBar.vue';
import NodeVersionAttributesTab from './NodeVersionAttributesTab.vue';
import NodeVersionModelTab from './NodeVersionModelTab.vue';
import NodeVersionTimeline from './NodeVersionTimeline.vue';
import VersionTimelineScrubber from './VersionTimelineScrubber.vue';

import type { ChangedElementRow } from './nodeVersionPanelFormat';

import { historyTreeFrame } from '@/composables/historyTreeFrame';
import { ensureDbMetaInfoLoaded, getDbnumByRefno } from '@/composables/useDbMetaInfo';
import { ensurePanelAndActivate } from '@/composables/useDockApi';
import { useHistoryPlayback } from '@/composables/useHistoryPlayback';
import { useNodeVersionTimeline } from '@/composables/useNodeVersionTimeline';
import { getGlobalSelectedRefno } from '@/composables/useSelectionStore';
import { dispatchTreeDiffContext } from '@/composables/useTreeVersionDiff';
import { useVersionFrames } from '@/composables/useVersionFrames';
import { useVersionScrubber } from '@/composables/useVersionScrubber';
import {
  getModelSource,
  ModelVersionRouteUnavailableError,
  type ModelAttributeHistory,
  type ModelNodeDiffGroup,
  type ModelNodeDiffSummary,
  type ModelSource,
  type ModelVersion,
  type ModelVersionGeometry,
  type ModelVersionImpactKind,
} from '@/model-source';
import { readHistoryAttributes } from '@/utils/historyAttributes';
import { modelOperationError } from '@/utils/modelOperationError';
import {
  buildModelUnitCompareView,
  loadModelUnitComparePairs,
  pickModelUnitCompareGeometry,
  sameModelUnitGeometryKey,
  type ModelUnitCompareLoad,
  type ModelUnitComparePair,
} from '@/utils/modelUnitCompareLoader';
import {
  buildModelUnitVersionCompareUrl,
  modelUnitGroupSideImpactKinds,
  MODEL_UNIT_COMPARE_MAX_UNITS,
  MODEL_UNIT_VERSION_COMPARE_EVENT,
  MODEL_UNIT_VERSION_COMPARE_STATE_EVENT,
  MODEL_VERSION_INSPECT_EVENT,
  orderModelUnitVersionPair,
  pickMostChangedGroups,
  readModelUnitVersionCompareUrl,
  takePendingModelVersionInspect,
  takePendingPlayback,
  type ModelUnitCompareAttributesAt,
  type ModelUnitCompareSide,
  type ModelUnitCompareViewMode,
  type ModelUnitGeometryDiff,
  type ModelUnitGeometryStatus,
  type ModelUnitVersionCompareEventDetail,
  type ModelUnitVersionCompareRuntimeState,
} from '@/utils/modelUnitVersionCompare';
import { historyErrorText, modelErrorText, queryAttributeHistory, queryModelVersions, queryNodeHistory } from '@/utils/nodeHistoryQuery';
import {
  buildNodeTimelineRows,
  defaultNodeVersionPair,
  foldAttributeChanges,
  viewFromAttributeDiff,
  viewFromFold,
  type AttributeNetDiffView,
  type NodeTimelineRow,
} from '@/utils/nodeVersionTimeline';
import { nounLabel } from '@/utils/propertyDisplay';
import { toRefnoKey } from '@/utils/refnoKey';
import { readScrubUrl, reconcileScrubState, writeScrubUrl } from '@/utils/versionScrub/scrubUrl';
import {
  createLazyBrowseApi,
  requestVersionBrowseApi,
  watchVersionBrowseApi,
  type VersionBrowseApi,
} from '@/viewer/versionBrowseBridge';

/**
 * 节点版本视图（ADR 0066；CONTEXT「节点版本视图 / 对比范围 / 属性变化时间线 / 属性净差 / 差异摘要」）。
 *
 * 任意节点一个面板：上半是属性变化时间线（谁在哪一版改了什么），下半两个 tab（属性对比 / 模型对比），三块受同一个
 * **对比范围**开关约束（`仅自身` / `所有子节点`）。取数经 `ModelVersionSource`：
 * - 现有路由：`listElementVersions`（两列五态）+ `listVersions`（所属单元的版本表）+ `loadVersion`（A/B 历史投影）；
 * - 新路由（旧服务端没有时回落、照实说）：`attributeHistory`（user / comment / 逐属性 before-after）、`attributeDiff`
 *   （A / B 两版的属性净差，服务端两端直接读终态；没有时回落到把时间线在 (A, B] 里折）与 `diffSummary`
 *   （A→B 不生成几何的差异摘要，按单元分组）。
 * 三维对比是单元级的（几何只按单元生成）：`所有子节点` 下差异摘要按单元分组，每组一个「在三维中对比」装那一个单元；不止一组时
 * 还有一颗总按钮把变了的单元**一起**进三维（`runCompareGroups`，按份并发 ≤ 2、进度「n / m 份」、一发 `open` 带 `units[]`；
 * 超过 `MODEL_UNIT_COMPARE_MAX_UNITS` 或服务端 `needsConfirm` 先弹确认：全部 / 仅加载变化最大的 N 个 / 取消，见 ADR 0066、收口计划 P2-a / P2-b）。
 */

// URL 入口（Q16）见 `readModelUnitVersionCompareUrl`；面板本身由 `DockLayout` 按同一个开关打开。
const urlConfig = readModelUnitVersionCompareUrl(window.location.search);
const unitRefno = ref(urlConfig.unitRefno);
const dbnum = ref<number | null>(null);
/** 所属单元的版本表（几何只按单元生成，A/B 历史投影要拿它的 `ModelVersion` 去 `loadVersion`） */
const versions = ref<ModelVersion[]>([]);
/** 属性变化时间线取不到的原因（旧服务端没有这条路由等）；取到了为 null */
const historyUnavailable = ref<string | null>(null);
const modelVersionsError = ref<string | null>(null);
const retryingVersions = ref(false);
const retryingHistory = ref(false);
const selectedNode = computed(() => toRefnoKey(getGlobalSelectedRefno()));
let timelineFailed = false;
/** 本次对比持有的版本几何，关闭 / 重查时 `release()`（gen-model-v1 下是服务端快照） */
let heldGeometries: ModelVersionGeometry[] = [];
const loadingVersions = ref(false);
const comparing = ref(false);
const error = ref<string | null>(null);
/** 非致命的说明（没有几何可比、旧服务端缺路由等），与 `error` 分开显示 */
const notice = ref<string | null>(null);
const rows = ref<ModelUnitGeometryDiff[]>([]);
const statusFilter = ref<'all' | Exclude<ModelUnitGeometryStatus, 'unchanged'>>('all');
const includeUnchanged = ref(false);
const activeTab = ref<'attributes' | 'model'>('attributes');
const compareActive = ref(false);
const compareRuntime = ref<ModelUnitVersionCompareRuntimeState | null>(null);
const compareCompleted = ref(false);
/** 三维里当前装的是哪几个单元（`所有子节点` 下可能不是节点自己所属的那个；多单元一次装载时是一串） */
const comparedInViewer = ref<string[]>([]);
/**
 * 多单元一次装载（P2-a）的进度卡「正在生成历史投影 n / m」：份 = 要去 `history/generate` 的「单元@sesno」（tombstone 侧不算、
 * 同 geometryKey 的两侧算一份）；`current` 是正在装的那几份。单单元也走这条（m ≤ 2），卡只在 m > 2 时露出。
 */
const compareProgress = ref<{ done: number; total: number; current: string[] } | null>(null);
/** P2-b 阈值确认（设计稿 S2b ②）：待确认的那批组；null = 没在问 */
const pendingGroupsConfirm = ref<ModelNodeDiffGroup[] | null>(null);
const diffSummary = ref<ModelNodeDiffSummary | null>(null);
const diffSummaryError = ref<string | null>(null);
const diffSummaryUnavailable = ref(false);
const loadingSummary = ref(false);
/**
 * `仅自身` 下属性对比的那一格净差（CONTEXT「属性净差」）：服务端 `attributeDiff` 直接给；旧服务端没有这条路由时回落到把
 * 属性变化时间线在 (A, B] 里折（`source: 'folded'`，界面照实说）。`attributeDiffUnavailable` 记一次，不再反复打。
 */
const selfDiff = ref<AttributeNetDiffView | null>(null);
const selfDiffError = ref<string | null>(null);
const loadingSelfDiff = ref(false);
const attributeDiffUnavailable = ref(false);
/** `所有子节点` 下属性对比展开的构件 → 它的净差（同一条取数路：先 `attributeDiff`，没有再拉它的时间线折） */
const expandedElement = ref<string | null>(null);
const missingLocation = ref<string | null>(null);
const elementDiffs = ref(new Map<string, AttributeNetDiffView | 'loading' | string>());
let requestId = 0;
let summaryRequestId = 0;
let selfDiffRequestId = 0;
/** 版本对、节点或浏览会话变化时，正在装载的普通对比不能再派发 open。 */
let compareRequestId = 0;
type CompareView = ReturnType<typeof buildModelUnitCompareView>;
let pendingView: CompareView | null = null;
const waitingForViewer = ref<'open' | 'browse' | 'compare' | 'replay' | null>(null);
const ordinaryViews = new WeakSet<CompareView['detail']>();

const replayMode = ref(false);
const preparingReplay = ref(false);
let pendingReplayStart: number | undefined;
let replayHistoryRequest: AbortController | undefined;
const playbackHost = ref<HTMLElement | null>(null);
const normalizedRefno = computed(() => toRefnoKey(unitRefno.value));

/**
 * 时间线那一半（`useNodeVersionTimeline`，P2-2 抽出）：三条时间线并成一条、对比范围、A / B、两个勾选、折叠、手填。
 * 用户换 A / B 之前先收掉上一轮的三维对比；换范围后收起「所有子节点」下展开的构件那一格。
 */
const nodeTimeline = useNodeVersionTimeline({
  beforePairChange: () => {
    if (replayMode.value) {
      playback.pause();
      if (playback.comparing.value) void playback.resume();
      return;
    }
    if (frames.mode.value === 'compare') {
      // 时间轴换钉复用未换的一侧，旧的列表与树不再属于新的版本对。
      clearCompareResults();
    } else {
      closeCompare();
    }
  },
  afterScopeChange: () => {
    if (replayMode.value || preparingReplay.value) exitPlayback();
    expandedElement.value = null;
    if (browsing.value) void exitBrowse();
  },
});
const {
  elementTimeline,
  attributeHistory,
  nodeVersions,
  hasMembers,
  scope,
  beforeSesno,
  afterSesno,
  geometryOnly,
  selfOnly,
  timelineExpanded,
  manualA,
  manualB,
  selfColumnUnknown,
  hasUnit,
  queriedIsUnitRoot,
  queriedElementRefno,
  nodeNoun,
  pairReady,
  setScope,
  pickSide,
  compareWithPrevious,
  compareWithLatest,
} = nodeTimeline;
const timelineRows = nodeTimeline.rows;
const timelineCounts = nodeTimeline.counts;
const timelineSlice = nodeTimeline.slice;
/** 对比按这个单元跑（几何只按单元生成）；查的是构件时它是解出来的所属单元根 */
const queriedRefno = computed(() => elementTimeline.value?.refno ?? normalizedRefno.value);
const comparedUnitRefno = computed(() => elementTimeline.value?.unitRefno ?? queriedRefno.value);

const singleSesno = computed(() => {
  if (replayMode.value) return playback.displayed.value?.manifest.sesno ?? null;
  if (frames.mode.value === 'browse') return frames.displayedFrame.value?.sesno ?? null;
  return beforeSesno.value ?? afterSesno.value ?? timelineRows.value[0]?.sesno ?? null;
});
const detailAttributes = computed<ModelUnitCompareAttributesAt>(() => {
  const db = dbnum.value;
  const a = pairReady.value ? beforeSesno.value : singleSesno.value;
  const b = afterSesno.value;
  const revision = replayMode.value ? playback.displayed.value?.manifest.revision : undefined;
  const displayed = !pairReady.value && frames.mode.value === 'browse' ? frames.displayedFrame.value : null;
  const runtime = compareRuntime.value;
  const ready = compareCompleted.value && runtime?.status === 'ready' && runtime.detail.dbnum === db
    && runtime.detail.before.sesno === a && runtime.detail.after.sesno === b ? runtime.detail : null;
  return (side, refno, signal) => {
    const sesno = side === 'before' ? a : b;
    if (db === null || sesno === null) throw new Error('请先选择会话');
    if (displayed?.attributesAt && displayed.sesno === sesno) return displayed.attributesAt(refno, signal);
    if (ready?.attributesAt && (ready.refnos.includes(refno) || ready.unitRefno === refno || ready.units?.some((unit) => unit.unitRefno === refno))) {
      return ready.attributesAt(side, refno, signal);
    }
    return readHistoryAttributes(getModelSource().versions, {
      dbnum: db, refno, sesno, ...(revision ? { manifestRevision: revision } : {}),
    }, signal);
  };
});

const selectedBefore = computed(() => versionFor(beforeSesno.value));
const selectedAfter = computed(() => versionFor(afterSesno.value));
/** 两个版本几何相同的承诺（`ModelVersion.geometryKey` 相等）；键缺失时不承诺 */
const sameGeometry = computed(() => sameModelUnitGeometryKey(selectedBefore.value, selectedAfter.value));
type ShareKind = 'compare' | 'scrub';
const share = ref<{ kind: ShareKind; status: 'idle' | 'copied' | 'address' } | null>(null);

/** `所有子节点` 下属性对比的构件清单：差异摘要里有变的行，节点自身置顶（Q12 a） */
const changedElementRows = computed<ChangedElementRow[]>(() => {
  const summary = diffSummary.value;
  if (!summary) return [];
  const list = summary.groups.flatMap((group) => group.rows.map((row) => ({ ...row, unitRefno: group.unitRefno, unitNoun: group.unitNoun })));
  list.sort((x, y) => Number(y.isNode) - Number(x.isNode));
  return list;
});
/** `所有子节点` 下有几何要重算的组，每组一个「在三维中对比」 */
const geometryGroups = computed(() => (diffSummary.value?.groups ?? []).filter((group) => group.unitRefno && group.geometryChanged));

/** 单元版本表里的那一版；A/B 选在只有节点自己变过的会话上时（单元表没这一行）合成一版，`loadVersion` 照 sesno 生成 */
function versionFor(sesno: number | null): ModelVersion | null {
  if (sesno === null || dbnum.value === null) return null;
  const found = versions.value.find((item) => item.sesno === sesno);
  if (found) return found;
  const timeline = elementTimeline.value;
  if (!timeline?.unitRefno) return null;
  const row = timelineRows.value.find((item) => item.sesno === sesno);
  return {
    dbnum: dbnum.value,
    unitRefno: timeline.unitRefno,
    unitNoun: timeline.unitNoun ?? '',
    sesno,
    sessionTime: row?.sessionTime ?? null,
    impactKind: row?.unitImpact ?? row?.selfImpact ?? 'mesh',
  };
}

function dispatch(detail: ModelUnitVersionCompareEventDetail): boolean {
  return !window.dispatchEvent(new CustomEvent(MODEL_UNIT_VERSION_COMPARE_EVENT, { detail, cancelable: true }));
}

function messageOf(value: unknown): string {
  return modelOperationError(value, '版本查询失败，请稍后重试');
}

function releaseHeldGeometries(): void {
  const held = heldGeometries;
  heldGeometries = [];
  for (const geometry of held) {
    void geometry.release().catch((cause) => {
      console.warn('[ModelUnitVersionComparePanel] release version geometry failed', cause);
    });
  }
}

/** 模型来源的可选口（测试里的最小桩没有 `tree`；旧适配器没有新方法），都当「没给」处理 */
function optionalSource(): Partial<ModelSource> & { versions?: Partial<ModelSource['versions']> } {
  return getModelSource() as Partial<ModelSource> & { versions?: Partial<ModelSource['versions']> };
}

function updateNotice(): void {
  const timeline = elementTimeline.value;
  if (!timeline) return;
  const messages = [];
  if (!timeline.unitRefno) {
    if (nodeVersions.value) messages.push('子树共 ' + nodeVersions.value.versions.length + ' 次保存，按交付单元分组对比。');
  }
  if (!timelineRows.value.length && !historyUnavailable.value) messages.push(timeline.unitRefno ? '该节点暂无历史变化记录。' : '该节点自身暂无变更记录。');
  notice.value = messages.join(' ') || null;
}

function fillEmptyPair(): void {
  if (beforeSesno.value !== null || afterSesno.value !== null) return;
  const { a, b } = defaultNodeVersionPair(timelineRows.value);
  beforeSesno.value = a;
  afterSesno.value = b;
}

/** 重试只替换失败的数据，保留已选 A / B、范围和已加载的属性。 */
async function loadModelVersions(retry = false): Promise<void> {
  const node = elementTimeline.value;
  const db = dbnum.value;
  if (!node || db === null || retryingVersions.value) return;
  const run = requestId;
  const initialA = beforeSesno.value;
  const initialB = afterSesno.value;
  const initialScope = scope.value;
  const initialCursor = scrubber.cursor.value;
  retryingVersions.value = retry;
  try {
    const source = getModelSource();
    const timeline = timelineFailed ? await source.versions.listElementVersions(db, node.refno) : node;
    if (run !== requestId) return;
    if (timelineFailed) {
      timelineFailed = false;
      elementTimeline.value = timeline;
      fillEmptyPair();
    }
    const result = await queryModelVersions(source, timeline);
    if (run !== requestId) return;
    versions.value = result.versions;
    nodeVersions.value = result.nodeVersions;
    modelVersionsError.value = null;
    // 容器的节点版本表会补齐自身变化。仅首次加载且用户尚未操作时，用完整时间线选最近两版。
    if (result.nodeVersions && !retry && initialA === beforeSesno.value && initialB === afterSesno.value
      && initialScope === scope.value && initialCursor === scrubber.cursor.value && !browsing.value && !compareActive.value) {
      const { a, b } = defaultNodeVersionPair(timelineRows.value);
      beforeSesno.value = a;
      afterSesno.value = b;
      scrubber.cursor.value = scrubber.versions.value.at(-1)?.sesno ?? null;
    } else fillEmptyPair();
  } catch (cause) {
    if (run === requestId) modelVersionsError.value = timelineFailed ? messageOf(cause) : modelErrorText(cause, hasUnit.value);
  } finally {
    if (run === requestId) {
      retryingVersions.value = false;
      updateNotice();
    }
  }
}

async function retryHistory(): Promise<void> {
  const node = elementTimeline.value;
  const db = dbnum.value;
  if (!node || db === null || retryingHistory.value) return;
  const run = requestId;
  retryingHistory.value = true;
  try {
    const history = await queryAttributeHistory(getModelSource(), db, node.refno);
    if (run !== requestId) return;
    attributeHistory.value = history;
    historyUnavailable.value = null;
    const hadPair = pairReady.value;
    fillEmptyPair();
    if (hadPair && scope.value === 'self') void loadSelfDiff();
    if (expandedElement.value === node.refno) retryDiff(node.refno);
  } catch (cause) {
    if (run === requestId) historyUnavailable.value = historyErrorText(cause);
  } finally {
    if (run === requestId) {
      retryingHistory.value = false;
      updateNotice();
    }
  }
}

/** 时间轴「重试」：清掉错误重取一遍版本表（Requirement 1.12） */
async function reloadVersions(): Promise<void> {
  error.value = null;
  await loadVersions();
}

// Read only a pinned level while the independent version and attribute
// queries run. Never put speculative rows into the timeline or viewer.
let opening: { controller: AbortController; tree?: import('@/model-source/ports').HistoryTree } | undefined;

function endOpening() {
  const request = opening;
  opening = undefined;
  request?.controller.abort();
  if (request?.tree && historyTreeFrame.value?.tree === request.tree && !playback.active.value) historyTreeFrame.value = null;
  return request?.tree;
}

function previewOpening(dbnum: number, refno: string, sesno: number | undefined, run: number) {
  const source = getModelSource().versions;
  if (!source.historyLevel) return;
  const request: NonNullable<typeof opening> = { controller: new AbortController() };
  opening = request;
  void source.historyLevel({ dbnum, refno, sesno }, request.controller.signal).then(tree => {
    if (!tree?.preview || opening !== request || request.controller.signal.aborted || requestId !== run
      || playback.active.value || tree.dbnum !== dbnum || tree.refno !== refno || (sesno && tree.sesno !== sesno)) return;
    request.tree = tree;
    historyTreeFrame.value = {
      source, tree, pause: playback.pause, manifest: { dbnum, refno, sesno: tree.sesno, revision: tree.revision, exists: true },
    };
  }).catch(() => {
    // The normal history query remains authoritative when a preview is unavailable.
  });
}

async function loadVersions(initial?: { at?: number }): Promise<void> {
  exitPlayback();
  void exitBrowse();
  closeCompare();
  const run = ++requestId;
  timelineFailed = false;
  retryingHistory.value = false;
  error.value = null;
  notice.value = null;
  rows.value = [];
  versions.value = [];
  // 时间线那一半（三条时间线、成员、A / B、折叠）一并清掉
  nodeTimeline.reset();
  scrubber.cursor.value = null;
  scrubUrlNotice.value = null;
  historyUnavailable.value = null;
  modelVersionsError.value = null;
  retryingVersions.value = false;
  loadingVersions.value = false;
  diffSummary.value = null;
  diffSummaryError.value = null;
  diffSummaryUnavailable.value = false;
  selfDiff.value = null;
  selfDiffError.value = null;
  attributeDiffUnavailable.value = false;
  elementDiffs.value = new Map();
  expandedElement.value = null;
  pendingGroupsConfirm.value = null;
  dbnum.value = null;
  compareCompleted.value = false;
  const refno = normalizedRefno.value;
  if (!/^\d+_\d+$/.test(refno)) {
    error.value = '请输入节点编号，如 24384_23262';
    return;
  }
  loadingVersions.value = true;
  try {
    await ensureDbMetaInfoLoaded();
    const resolvedDbnum = getDbnumByRefno(refno);
    if (run !== requestId) return;
    if (initial) previewOpening(resolvedDbnum, refno, initial.at, run);
    const result = await queryNodeHistory(getModelSource(), resolvedDbnum, refno);
    if (run !== requestId) return;
    const { timeline, history, hasMembers: members } = result;
    historyUnavailable.value = result.historyError;
    timelineFailed = !!result.timelineError;
    modelVersionsError.value = result.timelineError;
    dbnum.value = resolvedDbnum;
    nodeTimeline.setNode({ timeline, history, nodeVersions: null, hasMembers: members });
    if (timelineFailed) {
      setScope('self');
      updateNotice();
    } else {
      await loadModelVersions();
    }
  } catch (cause) {
    if (run === requestId) {
      versions.value = [];
      nodeTimeline.reset();
      dbnum.value = null;
      // 旧构建（ADR-081 之前）连 `model/versions` 都没有：版本表本身取不到，整块都没法用；照实说要新版服务端，别露裸 404
      error.value = cause instanceof ModelVersionRouteUnavailableError
        ? '暂不支持版本查询，请升级模型服务'
        : messageOf(cause);
    }
  } finally {
    if (run === requestId) {
      loadingVersions.value = false;
      if (error.value || !elementTimeline.value) endOpening();
    }
  }
}

async function copyHistoryLink(kind: ShareKind, link: string): Promise<void> {
  window.history.replaceState(window.history.state, '', link);
  share.value = { kind, status: 'idle' };
  const attempt = share.value;
  try {
    await navigator.clipboard.writeText(link);
    attempt.status = 'copied';
  } catch {
    attempt.status = 'address';
  }
}

async function copyCompareLink(): Promise<void> {
  if (!pairReady.value || beforeSesno.value === null || afterSesno.value === null) return;
  await copyHistoryLink('compare', buildModelUnitVersionCompareUrl(
    window.location.href,
    elementTimeline.value?.refno ?? normalizedRefno.value,
    beforeSesno.value,
    afterSesno.value,
  ));
}

watch([elementTimeline, beforeSesno, afterSesno], () => {
  share.value = null;
});

/**
 * 手填 A / B（容器节点撞上旧服务端时的兜底）：子树的时间线要 `node/versions?scope=subtree`，没有这条路由的服务端上容器
 * 只列得出它自己变过的那几版；差异摘要与分组三维对比却能吃任意两个会话号，所以这里让人直接填。填完按新旧摆正。
 * 节点版本表取到了就不再露出这一栏。填错了的文案进 `error`。
 */
function applyManualPair(): void {
  error.value = nodeTimeline.applyManualPair();
}

function normalizeSelectedPair(): void {
  const first = selectedBefore.value;
  const second = selectedAfter.value;
  if (!first || !second || first.sesno === second.sesno) return;
  const [before, after] = orderModelUnitVersionPair(first, second);
  beforeSesno.value = before.sesno;
  afterSesno.value = after.sesno;
}

/**
 * 一格净差的取数路（`仅自身` 的节点自己与 `所有子节点` 下点开的构件同一条）：先问服务端 `attributeDiff`（两端直接读终态、
 * 成员 / owner 是真差）；旧服务端没有这条路由就记一次、回落到把属性变化时间线在 (A, B] 里折——节点自己的时间线已在手上
 * （`knownHistory`），构件的现拉。两条都没有就抛，界面照实说。
 */
async function netDiffOf(refno: string, a: number, b: number, knownHistory: ModelAttributeHistory | null): Promise<AttributeNetDiffView> {
  const source = optionalSource().versions;
  const db = dbnum.value!;
  const query = requestId;
  const diffFetcher = source?.attributeDiff;
  if (!attributeDiffUnavailable.value && typeof diffFetcher === 'function') {
    try {
      const manifestRevision = replayMode.value ? playback.displayed.value?.manifest.revision : undefined;
      const diff = manifestRevision
        ? await diffFetcher.call(source, db, refno, a, b, { manifestRevision })
        : await diffFetcher.call(source, db, refno, a, b);
      return viewFromAttributeDiff(diff);
    } catch (cause) {
      if (!(cause instanceof ModelVersionRouteUnavailableError) || query !== requestId) throw cause;
      attributeDiffUnavailable.value = true;
    }
  } else {
    attributeDiffUnavailable.value = true;
  }
  let history = knownHistory;
  if (!history) {
    const historyFetcher = source?.attributeHistory;
    if (typeof historyFetcher !== 'function') throw new Error('暂无属性对比数据或历史记录');
    if (refno === queriedRefno.value && historyUnavailable.value) throw new Error(historyUnavailable.value);
    history = await historyFetcher.call(source, db, refno);
  }
  if (!history) throw new Error('没有可用于计算净差的属性历史');
  return viewFromFold(foldAttributeChanges(history.entries, a, b));
}

/** `仅自身` 的属性对比：A/B 一变就重取；只在范围是 `仅自身` 时取（三块同进同出，`所有子节点` 下是构件清单） */
async function loadSelfDiff(): Promise<void> {
  const run = ++selfDiffRequestId;
  loadingSelfDiff.value = false;
  selfDiff.value = null;
  selfDiffError.value = null;
  if (dbnum.value === null || !pairReady.value || scope.value !== 'self' || !elementTimeline.value) return;
  const refno = elementTimeline.value.refno;
  const history = attributeHistory.value;
  loadingSelfDiff.value = true;
  try {
    const view = await netDiffOf(refno, beforeSesno.value!, afterSesno.value!, history);
    if (run !== selfDiffRequestId) return;
    selfDiff.value = view;
  } catch (cause) {
    if (run !== selfDiffRequestId) return;
    // 两条路都没有：服务端缺 attribute-diff、时间线也取不到（原因在 historyUnavailable）
    const routeMissing = cause instanceof ModelVersionRouteUnavailableError;
    selfDiffError.value = routeMissing && historyUnavailable.value
      ? '属性对比与历史记录暂不可用'
      : messageOf(cause);
  } finally {
    if (run === selfDiffRequestId) loadingSelfDiff.value = false;
  }
}

watch([beforeSesno, afterSesno, scope, dbnum], () => {
  void loadSelfDiff();
});

/** 差异摘要（新路由）：A/B 或范围一变就重算；旧服务端没有这条路由只记一次，不再反复打 */
async function loadDiffSummary(): Promise<void> {
  const run = ++summaryRequestId;
  missingLocation.value = null;
  loadingSummary.value = false;
  diffSummary.value = null;
  diffSummaryError.value = null;
  elementDiffs.value = new Map();
  expandedElement.value = null;
  // 摘要换了，还没答的阈值确认框问的是上一份摘要的组，一并收掉
  pendingGroupsConfirm.value = null;
  if (dbnum.value === null || !pairReady.value || diffSummaryUnavailable.value || !elementTimeline.value) return;
  const fetcher = optionalSource().versions?.diffSummary;
  if (typeof fetcher !== 'function') {
    diffSummaryUnavailable.value = true;
    return;
  }
  loadingSummary.value = true;
  try {
    const result = await fetcher.call(
      getModelSource().versions,
      dbnum.value,
      elementTimeline.value.refno,
      beforeSesno.value!,
      afterSesno.value!,
      scope.value,
      { includeAttributes: scope.value === 'subtree' },
    );
    if (run !== summaryRequestId) return;
    // 来源返回空（测试里的最小桩）当没有摘要，别把 undefined 交给子组件的 prop
    diffSummary.value = result ?? null;
  } catch (cause) {
    if (run !== summaryRequestId) return;
    if (cause instanceof ModelVersionRouteUnavailableError) diffSummaryUnavailable.value = true;
    else diffSummaryError.value = messageOf(cause);
  } finally {
    if (run === summaryRequestId) loadingSummary.value = false;
  }
}

watch([beforeSesno, afterSesno, scope, dbnum], () => {
  void loadDiffSummary();
});

/** `所有子节点` 下展开一个构件：取它 A / B 两版的属性净差（服务端直接给；旧服务端拉它的时间线折）。节点自己那一行复用手上的时间线。 */
async function toggleElementDiff(refno: string): Promise<void> {
  missingLocation.value = null;
  if (expandedElement.value === refno) {
    expandedElement.value = null;
    return;
  }
  expandedElement.value = refno;
  await loadElementDiff(refno);
}

function retryDiff(refno: string): void {
  if (scope.value === 'self') void loadSelfDiff();
  else {
    elementDiffs.value.delete(refno);
    void loadElementDiff(refno);
  }
}

function retrySummary(): void {
  diffSummaryUnavailable.value = false;
  void loadDiffSummary();
}

async function loadElementDiff(refno: string): Promise<void> {
  if (elementDiffs.value.has(refno) || dbnum.value === null || !pairReady.value) return;
  const next = new Map(elementDiffs.value);
  next.set(refno, 'loading');
  elementDiffs.value = next;
  const knownHistory = refno === elementTimeline.value?.refno ? attributeHistory.value : null;
  // 每次重查、换范围或换版本都会更换摘要代次，同一代内允许多个构件并行展开。
  const run = summaryRequestId;
  try {
    const view = await netDiffOf(refno, beforeSesno.value!, afterSesno.value!, knownHistory);
    if (run !== summaryRequestId) return;
    const done = new Map(elementDiffs.value);
    done.set(refno, view);
    elementDiffs.value = done;
  } catch (cause) {
    if (run !== summaryRequestId) return;
    const failed = new Map(elementDiffs.value);
    failed.set(refno, cause instanceof ModelVersionRouteUnavailableError ? '属性对比与历史记录暂不可用' : messageOf(cause));
    elementDiffs.value = failed;
  }
}

/** 节点自己所属的那个单元：与旧面板同一条路 */
async function runCompare(): Promise<void> {
  normalizeSelectedPair();
  const before = selectedBefore.value;
  const after = selectedAfter.value;
  if (dbnum.value === null || !before || !after || before.sesno >= after.sesno) {
    error.value = hasUnit.value ? '请选择两个不同版本，A 必须早于 B' : '未归入最小交付单元，无法对比几何';
    return;
  }
  await runCompareVersions(before, after, comparedUnitRefno.value);
}

/**
 * `所有子节点` 下某一组（某个最小交付单元）的 A/B：合成该单元在 A / B 两版的 `ModelVersion`，同一条装载路。
 * A / B 是节点子树的会话、单元不一定两版都在：单元根那行 `deleted` / `added` 的那一侧标 `tombstone`（`modelUnitGroupSideImpactKinds`），
 * 不然去 `history/generate` 一个它不存在的会话会 404 进不了三维（README §8.4）。
 */
/** 某一组（某个最小交付单元）在 A / B 两个会话下的 `ModelVersion`：单元根那行 `deleted` / `added` 的那一侧标 `tombstone` */
function groupVersions(group: ModelNodeDiffGroup): { unitRefno: string; unitNoun: string; before: ModelVersion; after: ModelVersion } {
  const kinds = modelUnitGroupSideImpactKinds(group);
  const make = (sesno: number, impactKind: ModelVersionImpactKind): ModelVersion => ({
    dbnum: dbnum.value!,
    unitRefno: group.unitRefno!,
    unitNoun: group.unitNoun ?? '',
    sesno,
    sessionTime: nodeTimeline.sessionTimeOf(sesno),
    impactKind,
  });
  return { unitRefno: group.unitRefno!, unitNoun: group.unitNoun ?? '', before: make(beforeSesno.value!, kinds.before), after: make(afterSesno.value!, kinds.after) };
}

async function runCompareGroup(group: ModelNodeDiffGroup): Promise<void> {
  if (dbnum.value === null || !group.unitRefno || !pairReady.value) return;
  await runCompareUnits([groupVersions(group)]);
}

/**
 * 设计稿 S2 那一颗总按钮：差异摘要里变了的单元**一起**进三维（P2-a）。超过上限 `MODEL_UNIT_COMPARE_MAX_UNITS` 或服务端说要确认
 * （`needsConfirm`）就先问（P2-b，`pendingGroupsConfirm`）：全部生成 / 仅加载变化最大的 N 个 / 取消。
 */
function runCompareGroups(groups: readonly ModelNodeDiffGroup[]): void {
  const usable = groups.filter((group) => group.unitRefno);
  if (dbnum.value === null || !pairReady.value || usable.length === 0) return;
  if (usable.length > MODEL_UNIT_COMPARE_MAX_UNITS || diffSummary.value?.needsConfirm) {
    pendingGroupsConfirm.value = usable;
    return;
  }
  void runCompareUnits(usable.map(groupVersions));
}

/** 确认框的三个答案：全部 / 仅加载变化最大的 N 个 / 取消 */
function confirmGroups(choice: 'all' | 'top' | 'cancel'): void {
  const groups = pendingGroupsConfirm.value;
  pendingGroupsConfirm.value = null;
  if (!groups || choice === 'cancel') return;
  const picked = choice === 'all' ? groups : pickMostChangedGroups(groups, MODEL_UNIT_COMPARE_MAX_UNITS);
  void runCompareUnits(picked.map(groupVersions));
}

/** 节点自己所属的那个单元（旧面板同一条路）/ 单独一组：与多单元同一条装载路，只是 detail 不带 `units` */
async function runCompareVersions(before: ModelVersion, after: ModelVersion, unit: string): Promise<void> {
  await runCompareUnits([{ unitRefno: unit, unitNoun: after.unitNoun, before, after }]);
}

/**
 * 装载路（单单元与多单元同一条，与校审恢复共用 `modelUnitCompareLoader`）：按份取几何（并发 ≤ 2，进度进 `compareProgress`）→
 * 每单元各比一份差异 → 树差异模式 → 一发 `open`。多单元时 `open` 的两侧是各单元并起来的、`units` 各自一份、`unitRefno` 是查的那个容器。
 */
async function runCompareUnits(pairs: readonly ModelUnitComparePair[]): Promise<void> {
  if (replayMode.value) { await playback.compare(); return; }
  // 换单元（容器逐组）/ 换版本重开：视口的单视口 / 分屏跟上一轮走，不用每组再点一次「双视口分屏」
  const keepViewMode = compareRuntime.value?.status === 'ready' ? compareRuntime.value.viewMode : undefined;
  if (frames.mode.value === 'compare') void exitBrowse();
  closeCompare();
  if (dbnum.value === null || pairs.length === 0) return;
  const run = compareRequestId;
  const current = (): boolean => run === compareRequestId;
  comparing.value = true;
  error.value = null;
  activeTab.value = 'model';
  let load: ModelUnitCompareLoad | null = null;
  let adopted = false;
  try {
    load = await loadModelUnitComparePairs(pairs, {
      loadVersion: (version) => getModelSource().versions.loadVersion(version),
      shouldApply: current,
      onProgress: (progress) => { if (current()) compareProgress.value = progress; },
    });
    if (!current()) return;
    const loaded = load.pairs;
    // 三维里点到 A / B 隔离图层的构件时，属性面板钉到那一版：与树差异模式底部那块同一个取数口（句柄闭包在几何里）
    const source = getModelSource().versions;
    const attributesAt: ModelUnitCompareAttributesAt = (side, refno, signal) => {
      const geometry = pickModelUnitCompareGeometry(loaded, side, refno, 'lenient');
      const item = loaded.find((pair) => pair.geometries[side] === geometry)!;
      const version = item.pair[side];
      // 相同几何键共享的是 B 快照。A 侧必须另取该会话的属性。
      const shared = side === 'before' && item.geometries.before === item.geometries.after;
      return readHistoryAttributes(source, { dbnum: version.dbnum, sesno: version.sesno, refno }, signal,
        { version, geometry: shared ? undefined : geometry });
    };
    const view = buildModelUnitCompareView(loaded, {
      dbnum: dbnum.value,
      container: { unitRefno: queriedRefno.value, unitNoun: nodeNoun.value },
      attributesAt,
      viewMode: keepViewMode,
      rawEntries: markRaw,
    });
    if (browsing.value) void exitBrowse();
    heldGeometries = load.geometries;
    adopted = true;
    pendingView = view;
    ordinaryViews.add(view.detail);
    compareActive.value = true;
    if (!dispatch(view.detail) && !browseApi && pendingView === view) {
      waitingForViewer.value = 'open';
      ensurePanelAndActivate('viewer');
    }
  } catch (cause) {
    // 进浏览作废时装载器抛「已取消」：那是我们自己取消的，不当错误显示
    if (current()) error.value = messageOf(cause);
  } finally {
    // 作废或半路出错：本次已取到的几何不留，还给来源（装载器自己失败时已经还过）
    if (load && !adopted) void load.release();
    if (current() && !pendingView) {
      comparing.value = false;
      compareProgress.value = null;
    }
  }
}

function focusRow(refno: string): void {
  dispatch({ action: 'focus', refno });
}

function locateElement(row: ChangedElementRow, target?: 'unit'): void {
  missingLocation.value = null;
  const unitRefno = row.unitRefno && comparedInViewer.value.includes(row.unitRefno) ? row.unitRefno : undefined;
  if (row.status === 'deleted' && !unitRefno) return;
  ensurePanelAndActivate('viewer');
  if (!unitRefno) return focusRow(row.refno);
  const side = row.status === 'deleted' ? 'before' : row.status === 'added' ? 'after' : undefined;
  if (target === 'unit') {
    dispatch({ action: 'focus', refno: unitRefno, unitRefno, side });
    return;
  }
  dispatch({
    action: 'focus', refno: row.refno, unitRefno, side,
    onMissingGeometry: () => {
      missingLocation.value = row.refno;
      expandedElement.value = row.refno;
      void loadElementDiff(row.refno);
    },
  });
}

/**
 * 查的是单元里的某个构件时，对比一跑完就把结果收窄到它：它那一行如果是 `unchanged`（两版几何一样）
 * 就先把「包含未变化」打开，否则列表里根本看不见它，然后选中并在三维里定位过去。
 */
function focusQueriedElement(): void {
  const refno = queriedElementRefno.value;
  if (!refno) return;
  const row = rows.value.find((item) => item.refno === refno);
  if (!row) return;
  if (row.status === 'unchanged') includeUnchanged.value = true;
  if (statusFilter.value !== 'all' && statusFilter.value !== row.status) statusFilter.value = 'all';
  focusRow(refno);
}

function setCompareSide(side: ModelUnitCompareSide): void {
  dispatch({ action: 'set-side', side });
}

function setCompareViewMode(viewMode: ModelUnitCompareViewMode): void {
  dispatch({ action: 'set-view-mode', viewMode });
}

/** 「三维只看差异」：与列表的「包含未变化」同一口径、各自开关（列表缺省只列差异，三维缺省整单元都在、留着环境看位置） */
function setCompareDiffOnly(diffOnly: boolean): void {
  dispatch({ action: 'set-diff-only', diffOnly });
}

function refreshCompareEnvironment(): void {
  dispatch({ action: 'refresh-environment' });
}

function showCompareResults(view: CompareView): void {
  rows.value = view.detail.rows;
  compareCompleted.value = true;
  compareActive.value = true;
  comparedInViewer.value = view.units.map((unit) => unit.unitRefno);
  dispatchTreeDiffContext(view.treeContext);
  if (!replayMode.value) focusQueriedElement();
}

function clearCompareResults(): void {
  missingLocation.value = null;
  if (compareCompleted.value) dispatchTreeDiffContext(null);
  rows.value = [];
  compareCompleted.value = false;
  comparedInViewer.value = [];
}

function closeCompare(): void {
  compareRequestId += 1;
  pendingView = null;
  waitingForViewer.value = null;
  comparing.value = false;
  compareProgress.value = null;
  const wasActive = compareActive.value || compareRuntime.value !== null;
  // 先落自己的状态再派发：`handleCompareLifecycle` 会同步收到这一发 close，看到已不活跃就不再重复处理
  compareActive.value = false;
  compareRuntime.value = null;
  clearCompareResults();
  releaseHeldGeometries();
  if (wasActive) dispatch({ action: 'close' });
}

// ---------------------------------------------------------------------------
// 拖动浏览（spec `model-version-timeline-scrub`，tasks.md 15.4–15.7）
// ---------------------------------------------------------------------------

/** 轴宽：`ResizeObserver` 喂进来（`layoutTicks` 必须有像素宽才算得出 x） */
const scrubWidth = ref(600);
const scrubber = useVersionScrubber(nodeTimeline, { source: getModelSource().versions, width: scrubWidth, includeAttributes: replayMode });

/** 三维那一半的接口：面板先挂载、视口后回话，所以拿一层转发 */
let browseApi: VersionBrowseApi | null = null;
const lazyBrowseApi = createLazyBrowseApi(() => browseApi);
/** `frames.exposeDebug()` 的卸载函数 */
let offExposeDebug: (() => void) | null = null;
/** 长期听三维接口的卸载函数（视口可能晚于本面板挂载） */
let offVersionBrowseApi: (() => void) | null = null;

const frames = useVersionFrames({
  source: getModelSource().versions,
  controller: lazyBrowseApi,
  closeCompare,
  onCompare: (view) => {
    if (frames.mode.value !== 'compare' || compareRuntime.value?.status === 'error') return;
    activeTab.value = 'model';
    showCompareResults(view);
  },
});
const browsing = computed(() => frames.mode.value !== 'idle');
const playback = useHistoryPlayback({
  source: getModelSource().versions, scrubber, viewer: () => browseApi, closeCompare,
  showCompare(view) {
    activeTab.value = 'model';
    showCompareResults(view);
  },
});

watch([playback.displayed, playback.comparing, playback.active, playback.preview], ([frame, comparing, active, preview]) => {
  if (active && !comparing && !frame && preview) {
    historyTreeFrame.value = {
      source: getModelSource().versions, tree: preview, pause: playback.pause,
      manifest: { dbnum: preview.dbnum, sesno: preview.sesno, refno: preview.refno, revision: preview.revision, exists: true },
    };
    return;
  }
  if (frame && historyTreeFrame.value?.tree === frame.tree && historyTreeFrame.value?.manifest === frame.manifest && !comparing && active) return;
  historyTreeFrame.value = active && !comparing && frame
    ? { source: getModelSource().versions, manifest: frame.manifest, tree: frame.tree, pause: playback.pause,
      drill: playback.drill, previousSide: playback.previousSide,
      inspect: playback.inspecting.value === frame.manifest.sesno, focus: playback.focus.value,
      keys: playback.versions.value.find(row => row.sesno === frame.manifest.sesno)?.changeKeys }
    : null;
}, { flush: 'sync' });

function exitPlayback() {
  endOpening();
  replayHistoryRequest?.abort();
  replayHistoryRequest = undefined;
  preparingReplay.value = false;
  if (!replayMode.value) return;
  if (waitingForViewer.value === 'replay') waitingForViewer.value = null;
  playback.exit();
  replayMode.value = false;
  playbackHost.value = null;
}

// Unit history also covers siblings. Only a replay of this node's subtree
// needs its own record history. Ordinary unit queries keep the existing fast path.
async function prepareReplayHistory(subtree: boolean): Promise<boolean> {
  if (!subtree || nodeVersions.value) return true;
  if (preparingReplay.value || dbnum.value === null) return false;
  const run = requestId;
  const controller = new AbortController();
  replayHistoryRequest = controller;
  preparingReplay.value = true;
  error.value = null;
  try {
    const table = await getModelSource().versions.listNodeVersions(dbnum.value, queriedRefno.value, 'subtree', {
      includeAttributes: true, signal: controller.signal,
    });
    if (controller.signal.aborted || run !== requestId) return false;
    nodeVersions.value = table;
    if (table.versions.length) hasMembers.value = true;
    return true;
  } catch (cause) {
    if (!controller.signal.aborted && run === requestId) error.value = modelErrorText(cause, false);
    return false;
  } finally {
    if (replayHistoryRequest === controller) {
      preparingReplay.value = false;
      replayHistoryRequest = undefined;
    }
  }
}

function enterPreparedPlayback(start?: number) {
  if (dbnum.value === null) return;
  playbackHost.value = document.getElementById('history-playback-host');
  const withinUnit = !!queriedElementRefno.value;
  const initial = endOpening();
  playback.enter({
    dbnum: dbnum.value, refno: queriedRefno.value, withinUnit, leaf: withinUnit && scope.value === 'self',
    selfOnly: scope.value === 'self',
  }, nodeNoun.value ?? '', start, initial);
}

async function startPlayback(start?: number) {
  if (dbnum.value === null || !elementTimeline.value || replayMode.value) return;
  const current = requestId;
  const subtree = start === undefined
    ? !hasUnit.value || queriedIsUnitRoot.value || scope.value === 'subtree'
    : scope.value === 'subtree';
  if (!await prepareReplayHistory(subtree) || current !== requestId) {
    if (current === requestId) endOpening();
    return;
  }
  await exitBrowse();
  closeCompare();
  if (current !== requestId || dbnum.value === null) return;
  if (start === undefined) {
    if (!hasUnit.value || queriedIsUnitRoot.value) {
      if (nodeVersions.value?.versions.length) hasMembers.value = true;
      setScope('subtree');
    } else if (hasMembers.value === false) setScope('self');
    scrubber.clearPins();
  }
  geometryOnly.value = false;
  ensurePanelAndActivate('viewer');
  replayMode.value = true;
  await nextTick();
  if (current !== requestId || !replayMode.value) return;
  if (!browseApi) { pendingReplayStart = start; waitingForViewer.value = 'replay'; return; }
  enterPreparedPlayback(start);
}

/** 时间轴上的失败 / 加载标记：面板再拼上版本表本身的错误 */
const scrubTickStatus = frames.tickStatus;
const scrubTableError = computed<{ code: string; message: string } | null>(() => {
  if (error.value) return { code: 'ERROR', message: error.value };
  return null;
});

const attachController = new AbortController();
function attachViewer(api: VersionBrowseApi): void {
  if (attachController.signal.aborted || browseApi === api) return;
  browseApi = api;
  const waiting = waitingForViewer.value;
  waitingForViewer.value = null;
  if (waiting === 'replay' && replayMode.value && dbnum.value !== null) {
    enterPreparedPlayback(pendingReplayStart);
    return;
  }
  if (waiting === 'open' && pendingView) dispatch(pendingView.detail);
  else if (waiting === 'compare') void enterCompareFromScrubber();
  else if (waiting === 'browse') void enterBrowse();
}

onMounted(() => {
  offVersionBrowseApi = watchVersionBrowseApi(attachViewer);
  void requestVersionBrowseApi(attachController.signal).then((api) => { if (api && !browseApi) attachViewer(api); });
  // 性能脚本读 `window.__versionScrubDebug`（tasks.md 17.1）
  offExposeDebug = frames.exposeDebug();
});

/** 进入 / 退出浏览、面板卸载都推进它：进入的重试循环每轮比对，过期就停（同 `requestId`） */
let browseRequestId = 0;
/**
 * 重试到上限浏览图层仍没建起来时的提示。视口角标（`browseBadge`）要浏览图层建好才显示，
 * 这时恰好没有图层，只能在面板里说。
 */
const browseLayerNotice = ref<string | null>(null);

/** 进入浏览：范围决定单元，游标决定第一帧（Requirement 3.1、9.2） */
async function enterBrowse(): Promise<void> {
  const sesno = scrubber.cursor.value;
  if (sesno === null || dbnum.value === null) return;
  const run = ++browseRequestId;
  browseLayerNotice.value = null;
  // 先进浏览之前必须把对比模式关掉：对比的 `open` 会走 `clear()` → `browseExit()`，
  // 把刚建好的浏览图层清掉，之后 `browseShow` 全部静默返回——几何进了缓存但一帧不显示，
  // 表现就是「浏览按钮点了、时间轴在动、视口永远不更新」。
  // 面板挂载时 `compare_autorun=1` 会自动进对比，这条尤其必要；那时对比多半还在装载，
  // 关闭时作废正在取数的对比。
  closeCompare();
  // `closeCompare` 只派事件，视口那边拆对比图层是异步的；让出几轮微任务再 `browseEnter`，
  // 否则视口仍在收尾，`host.viewer()` / `host.primaryLayer()` 拿不到，图层建不起来
  // （`browseLayerReady` 一直是 false，而 `__dtxViewer` / `__dtxLayer` 早已就绪）。没建起来就重进，最多 8 次。
  await nextTick();
  if (run !== browseRequestId) return;
  if (!browseApi) {
    waitingForViewer.value = 'browse';
    ensurePanelAndActivate('viewer');
    return;
  }
  const unitRefnos = hasUnit.value
    ? [comparedUnitRefno.value]
    : geometryGroups.value.map((group) => group.unitRefno!);
  const layerReady = (): boolean => frames.debug.value.browseLayerReady;
  // 每轮都要等整帧加载完（秒级）。这期间退出、卸载、重新进入（都会推进 `browseRequestId`）或转去对比，
  // 再调 `frames.enterBrowse` 就会把浏览图层建回来——卸载后成了孤儿图层，对比也被改回浏览。
  const superseded = (): boolean => run !== browseRequestId || frames.mode.value !== 'browse';
  const attempts = 8;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await frames.enterBrowse({
      dbnum: dbnum.value,
      unitRefnos,
      rootRefno: queriedRefno.value,
      isContainer: !hasUnit.value,
      pins: scrubber.pins.value,
      cursor: sesno,
      ordered: scrubber.versions.value.map((v) => v.sesno),
      scope: scope.value,
      focusRefno: scope.value === 'self' ? queriedElementRefno.value : null,
      latest: scrubber.versions.value.at(-1)?.sesno ?? null,
    });
    if (superseded() || layerReady()) return;
    // 图层没建起来：让出一轮再重进
    await nextTick();
    if (superseded()) return;
  }
  console.warn(`[version-scrub] 浏览图层重试 ${attempts} 次仍没建起来，视口不会随游标更新`, {
    dbnum: dbnum.value,
    unitRefnos,
    cursor: sesno,
    attempts,
  });
  browseLayerNotice.value = `三维视图未同步（已重试 ${attempts} 次），请退出后重新浏览`;
}

async function exitBrowse(): Promise<void> {
  browseRequestId += 1;
  browseLayerNotice.value = null;
  if (frames.mode.value === 'idle') return;
  await frames.exitBrowse();
}

/** 游标一变就通知取数层：它决定走 150 ms 门还是立即发（Requirement 3.3、3.4） */
const offCursorChange = scrubber.onCursorChange((sesno, trigger) => {
  if (replayMode.value) { playback.cursor(sesno, trigger === 'drag'); return; }
  frames.cursorChanged(sesno, trigger);
});

watch(() => scrubber.pins.value, (pins) => { frames.pinsChanged(pins); }, { deep: true });

async function enterCompareFromScrubber(): Promise<void> {
  if (replayMode.value) { await playback.compare(); return; }
  if (!pairReady.value || dbnum.value === null) return;
  if (comparing.value) closeCompare();
  if (!browseApi) {
    waitingForViewer.value = 'compare';
    ensurePanelAndActivate('viewer');
    return;
  }
  if (frames.mode.value === 'idle') {
    const run = browseRequestId + 1;
    await enterBrowse();
    if (run !== browseRequestId || !frames.debug.value.browseLayerReady) return;
  }
  if (!pairReady.value) return;
  await frames.enterCompare();
}

/** 子树确认（Requirement 9.3、9.6） */
function answerConfirm(choice: 'all' | 'top' | 'cancel'): void {
  frames.answerConfirm(choice);
}

/** 「复制链接」（Requirement 11.1、11.5）：带 cursor 时写时间轴那一套参数 */
async function copyScrubLink(): Promise<void> {
  const cursor = scrubber.cursor.value;
  if (cursor === null) return;
  const link = writeScrubUrl(window.location.href, {
    unitRefno: playback.current.value?.refno ?? elementTimeline.value?.refno ?? normalizedRefno.value,
    scope: playback.canReturn.value ? 'subtree' : scope.value,
    cursor,
    a: scrubber.pins.value.a,
    b: scrubber.pins.value.b,
  });
  const url = new URL(link);
  if (replayMode.value) url.searchParams.set('playback', '1');
  else url.searchParams.delete('playback');
  await copyHistoryLink('scrub', url.toString());
}

watch([scope, scrubber.cursor], () => {
  if (share.value?.kind === 'scrub') share.value = null;
});

/**
 * 直达链接恢复（Requirement 11.2、11.3、11.7）：打开节点 → 切 scope → 放游标与钉 → 进入浏览。
 * 面板挂载时在 `loadVersions` 之后调一次；非法参数不进浏览并指明是哪一项。
 */
const scrubUrlNotice = ref<string | null>(null);
const scrubParamLabels = { unit_refno: '单元编号', scope: '对比范围', cursor: '版本号' } as const;

async function restoreFromScrubUrl(): Promise<void> {
  const read = readScrubUrl(window.location.search);
  if (read.kind === 'none') return;
  if (read.kind === 'invalid') {
    scrubUrlNotice.value = `链接中的${scrubParamLabels[read.param]}无效，未进入浏览`;
    return;
  }
  const run = requestId;
  const restorePlayback = new URLSearchParams(window.location.search).get('playback') === '1';
  if (restorePlayback && !await prepareReplayHistory((read.scope ?? scope.value) === 'subtree')) {
    if (run === requestId) endOpening();
    return;
  }
  if (run !== requestId) return;
  if (read.scope === 'subtree' && nodeVersions.value?.versions.length) hasMembers.value = true;
  if (read.scope !== null && read.scope !== scope.value) setScope(read.scope);
  await nextTick();
  if (run !== requestId) return;
  if (restorePlayback) {
    replayMode.value = true;
    geometryOnly.value = false;
  }
  const ordered = scrubber.versions.value.map((v) => v.sesno);
  const state = reconcileScrubState(read, ordered);
  scrubber.restoreFromUrl({ cursor: state.cursor, a: state.pins.a, b: state.pins.b });
  if (state.notices.length > 0) scrubUrlNotice.value = state.notices.join('；');
  await nextTick();
  if (run !== requestId) return;
  if (restorePlayback) {
    replayMode.value = false;
    await startPlayback(state.cursor);
  } else await enterBrowse();
}

function handleCompareLifecycle(event: Event): void {
  const detail = (event as CustomEvent<ModelUnitVersionCompareEventDetail>).detail;
  if (detail?.action !== 'close') return;
  if (replayMode.value && playback.comparing.value) void nextTick(() => playback.resume(true));
  // 自己刚派出去的 close 已经在 closeCompare 里处理完
  if (!compareActive.value && !waitingForViewer.value && compareRuntime.value === null) return;
  compareRequestId += 1;
  pendingView = null;
  waitingForViewer.value = null;
  comparing.value = false;
  compareProgress.value = null;
  // 视口侧关掉对比（ViewerPanel 的关闭按钮）：树的差异模式一并退出，持有的版本几何一并释放
  compareActive.value = false;
  compareRuntime.value = null;
  clearCompareResults();
  releaseHeldGeometries();
  if (frames.mode.value === 'compare') void exitBrowse();
}

function handleCompareRuntime(event: Event): void {
  const runtime = (event as CustomEvent<ModelUnitVersionCompareRuntimeState | null>).detail ?? null;
  const detail = runtime && toRaw(runtime.detail);
  // 同一节点同一对会话也可能重开。只接受本次打开的对象，不能仅按会话号认领。
  if (pendingView && detail !== pendingView.detail) return;
  if (detail && ordinaryViews.has(detail) && !pendingView && toRaw(compareRuntime.value?.detail) !== detail) return;
  if (runtime && pendingView) waitingForViewer.value = null;
  compareRuntime.value = runtime;
  compareActive.value = runtime !== null;
  if (pendingView && runtime && runtime.status !== 'loading') {
    const view = pendingView;
    pendingView = null;
    comparing.value = false;
    compareProgress.value = null;
    if (runtime.status === 'ready') showCompareResults(view);
  }
  // 三维装载失败：两侧几何已用不上，服务端快照现在就还；树差异模式的属性取数口随之失效，一并退出。错误卡留着，「退出」照旧收尾
  if (compareRuntime.value?.status === 'error') {
    releaseHeldGeometries();
    clearCompareResults();
  }
}

/**
 * URL `compare_autorun=1`：查版本 → 按 `compare_a` / `compare_b` 选（缺省最近两版）→ 跑对比。
 * 容器没有自己的几何可跑：把那对套到时间线上（本范围没有、子树有就切「所有子节点」），落到模型对比 tab 看分组即停。
 */
async function autorunFromUrl(): Promise<void> {
  if (!urlConfig.autorun || !urlConfig.unitRefno) return;
  const run = requestId + 1;
  await loadVersions();
  // loadVersions 内部会推进 requestId；期间用户手动改了输入就不接着跑
  if (requestId !== run || timelineRows.value.length < 2) return;
  const wantPair = urlConfig.compareA !== null && urlConfig.compareB !== null && urlConfig.compareA !== urlConfig.compareB;
  const fallbackText = `未找到链接中的版本 ${urlConfig.compareA ?? '—'} / ${urlConfig.compareB ?? '—'}，已选择最近两版`;
  if (!hasUnit.value) {
    // 容器（几何按其下的单元分组对比）：面板已开、时间线已列；URL 那对要在本范围内才套，仅子树里有就切过去；没给就到此为止
    if (!wantPair) return;
    const pairIn = (rows: NodeTimelineRow[]): boolean =>
      [urlConfig.compareA, urlConfig.compareB].every((sesno) => rows.some((row) => row.sesno === sesno && row.inScope));
    if (!pairIn(timelineRows.value) && hasMembers.value !== false
      && pairIn(buildNodeTimelineRows({ timeline: elementTimeline.value, history: attributeHistory.value, nodeVersions: nodeVersions.value, scope: 'subtree' }))) {
      scope.value = 'subtree';
    }
    if (pairIn(timelineRows.value)) {
      beforeSesno.value = Math.min(urlConfig.compareA!, urlConfig.compareB!);
      afterSesno.value = Math.max(urlConfig.compareA!, urlConfig.compareB!);
      activeTab.value = 'model';
    } else {
      error.value = fallbackText;
    }
    return;
  }
  const has = (sesno: number | null): sesno is number => sesno !== null && timelineRows.value.some((item) => item.sesno === sesno);
  let fallbackNote: string | null = null;
  if (has(urlConfig.compareA) && has(urlConfig.compareB) && urlConfig.compareA !== urlConfig.compareB) {
    beforeSesno.value = urlConfig.compareA;
    afterSesno.value = urlConfig.compareB;
  } else if (urlConfig.compareA !== null || urlConfig.compareB !== null) {
    fallbackNote = fallbackText;
  }
  await runCompare();
  // runCompare 会先清 error；回落提示放在它之后，且不盖住真正的失败
  if (fallbackNote && requestId === run && !error.value) error.value = fallbackNote;
}

/** 模型树右键「查看历史版本」/ 属性面板「历史」：把输入框换成那个节点并直接查一次（面板已开 / 刚被这一笔打开都走这里）。 */
function inspectRefno(refno: string, replay = false): void {
  const normalized = toRefnoKey(refno);
  if (!normalized) return;
  unitRefno.value = normalized;
  const run = requestId + 1;
  void loadVersions(replay ? {} : undefined).then(() => { if (replay && requestId === run) void startPlayback(); });
}

function handleInspectRequest(event: Event): void {
  const refno = (event as CustomEvent<{ refno?: string }>).detail?.refno;
  takePendingModelVersionInspect();
  if (typeof refno === 'string') inspectRefno(refno, takePendingPlayback());
}

onMounted(() => {
  window.addEventListener(MODEL_UNIT_VERSION_COMPARE_EVENT, handleCompareLifecycle);
  window.addEventListener(MODEL_UNIT_VERSION_COMPARE_STATE_EVENT, handleCompareRuntime);
  window.addEventListener(MODEL_VERSION_INSPECT_EVENT, handleInspectRequest);
  dispatch({ action: 'request-state' });
  // 面板是被「查看历史版本」这一笔打开的：事件在挂载之前就过去了，这里把它认领回来
  const pending = takePendingModelVersionInspect();
  if (pending) {
    inspectRefno(pending, takePendingPlayback());
    return;
  }
  void (async () => {
    // URL 带 `cursor` 时先按 `compare_autorun` 那套把节点打开，再放游标、进浏览（Requirement 11.2）
    const scrub = readScrubUrl(window.location.search);
    if (scrub.kind === 'invalid' && scrub.unitRefno !== null) {
      const run = requestId + 1;
      unitRefno.value = scrub.unitRefno;
      await loadVersions();
      if (run !== requestId) return;
      scrubUrlNotice.value = `链接中的${scrubParamLabels[scrub.param]}无效，未进入浏览`;
      return;
    }
    if (scrub.kind === 'ok') {
      const run = requestId + 1;
      unitRefno.value = scrub.unitRefno;
      const preview = scrub.scope === 'subtree' && new URLSearchParams(window.location.search).get('playback') === '1';
      await loadVersions(preview ? { at: scrub.cursor } : undefined);
      if (run === requestId && elementTimeline.value) await restoreFromScrubUrl();
      return;
    }
    await autorunFromUrl();
  })();
});
onBeforeUnmount(() => {
  exitPlayback();
  requestId += 1;
  summaryRequestId += 1;
  browseRequestId += 1;
  closeCompare();
  offCursorChange();
  offExposeDebug?.();
  offExposeDebug = null;
  void frames.exitBrowse();
  attachController.abort();
  offVersionBrowseApi?.();
  offVersionBrowseApi = null;
  browseApi = null;
  window.removeEventListener(MODEL_UNIT_VERSION_COMPARE_EVENT, handleCompareLifecycle);
  window.removeEventListener(MODEL_UNIT_VERSION_COMPARE_STATE_EVENT, handleCompareRuntime);
  window.removeEventListener(MODEL_VERSION_INSPECT_EVENT, handleInspectRequest);
});
</script>

<template>
  <section class="model-history" aria-label="模型历史查询" data-testid="model-unit-version-compare-panel">
    <Teleport v-if="playback.active.value" :to="playbackHost ?? 'body'" :disabled="!playbackHost">
      <HistoryPlaybackBar :player="playback" :scrubber="scrubber" :node="queriedRefno" @exit="exitPlayback" @share="copyScrubLink" />
    </Teleport>
    <header class="history-header">
      <div class="history-line">
        <h2 class="history-title"><History aria-hidden="true" />模型历史查询</h2>
        <button v-if="selectedNode" type="button" class="history-action" data-testid="history-use-selection"
          :title="'查询 ' + selectedNode" @click="inspectRefno(selectedNode)">
          <LocateFixed aria-hidden="true" />查选中节点
        </button>
      </div>
      <form class="history-search" @submit.prevent="loadVersions()">
        <Search aria-hidden="true" />
        <input v-model="unitRefno" data-testid="model-unit-compare-refno" aria-label="节点参考号"
          placeholder="参考号，如 24384/23262" autocomplete="off" />
        <button type="submit" class="history-primary" data-testid="model-unit-compare-load" :disabled="loadingVersions">
          {{ loadingVersions ? '查询中…' : '查询' }}
        </button>
      </form>
      <p v-if="dbnum !== null" class="history-metadata" data-testid="model-unit-compare-scope">
        <strong>{{ queriedRefno }}<template v-if="nodeNoun"> · <span :title="nodeNoun">{{ nounLabel(nodeNoun) }}</span></template></strong>
        <span v-if="queriedElementRefno">所属单元 {{ comparedUnitRefno }} {{ nounLabel(elementTimeline?.unitNoun) }}</span>
        <span v-else>{{ hasUnit ? '最小交付单元根' : '容器，未归入最小交付单元' }}</span>
        <span>数据库 {{ dbnum }}</span>
      </p>
      <p v-if="elementTimeline?.unitColumnOnly && queriedElementRefno" class="history-message" data-testid="model-unit-compare-element-column-missing">
        仅有单元版本记录，无法单独判断本构件的变化。
      </p>
      <div v-if="dbnum !== null" class="history-line history-scope" role="group" aria-label="对比范围" data-testid="model-unit-compare-scope-toggle">
        <span>对比范围</span>
        <div class="history-switch">
          <button type="button" :aria-pressed="scope === 'self'" data-testid="model-unit-compare-scope-self" @click="setScope('self')">仅自身</button>
          <button type="button" :aria-pressed="scope === 'subtree'" :disabled="hasMembers === false"
            :title="hasMembers === false ? '此节点没有子节点' : undefined"
            data-testid="model-unit-compare-scope-subtree" @click="setScope('subtree')">
            所有子节点
          </button>
        </div>
      </div>
    </header>
    <div class="history-content">
      <div v-if="!elementTimeline && !error" class="history-empty" role="status">
        <template v-if="loadingVersions">正在读取历史版本…</template>
        <template v-else>
          <p>输入参考号，或在模型树中右键选择「查看历史版本」。</p>
          <p>选定两个版本后，可查看属性变化和三维模型差异。</p>
        </template>
      </div>
      <div v-if="error" role="alert" class="history-message history-error" data-testid="model-unit-compare-error">
        {{ error }}
      </div>
      <div v-if="notice" class="history-message" role="status" data-testid="model-unit-compare-notice">
        {{ notice }}
      </div>

      <div v-if="preparingReplay" class="history-message history-line" role="status">
        正在汇总子树的历史会话…
        <button type="button" class="underline" @click="exitPlayback">取消</button>
      </div>
      <div v-if="waitingForViewer" class="history-message history-line" role="status" data-testid="history-wait-viewer">
        正在等待三维视口就绪…
        <button type="button" class="underline" @click="replayMode ? (exitPlayback(), closeCompare()) : closeCompare()">取消</button>
      </div>
      <div v-if="modelVersionsError" role="status" class="history-message history-line" data-testid="history-model-warning">
        <span class="min-w-0 flex-1 break-words">{{ modelVersionsError }}</span>
        <button type="button" class="history-action" :disabled="retryingVersions"
          data-testid="history-retry-model" @click="loadModelVersions(true)">
          {{ retryingVersions ? '正在重试…' : '重试模型版本' }}
        </button>
      </div>
      <div v-if="historyUnavailable" class="history-message history-line" role="status" data-testid="model-unit-compare-history-missing">
        <span class="min-w-0 flex-1 break-words">{{ historyUnavailable }}</span>
        <button type="button" class="history-action" :disabled="retryingHistory"
          data-testid="history-retry-attributes" @click="retryHistory">
          {{ retryingHistory ? '正在重试…' : '重试属性历史' }}
        </button>
      </div>
      <template v-if="timelineRows.length > 0 || (dbnum !== null && !hasUnit && modelVersionsError)">
        <VersionTimelineScrubber v-if="timelineRows.length" :scrubber="scrubber"
          :width="scrubWidth"
          :scope="scope"
          :table-error="scrubTableError"
          :tick-status="scrubTickStatus"
          :geometry-only="geometryOnly"
          :browsing="browsing" :replay="replayMode || preparingReplay"
          :legacy-fallback="frames.legacyFallback.value"
          :share-status="share?.kind === 'scrub' ? share.status : 'idle'"
          @resize="scrubWidth = $event"
          @retry-table="reloadVersions"
          @retry-tick="frames.retry"
          @enter-replay="startPlayback()"
          @enter-browse="enterBrowse"
          @exit-browse="exitBrowse"
          @compare="enterCompareFromScrubber"
          @copy-link="copyScrubLink" />

        <p v-if="scrubUrlNotice" class="history-message" data-testid="model-unit-compare-scrub-url-notice">
          {{ scrubUrlNotice }}
        </p>
        <p v-if="browseLayerNotice" class="history-message" data-testid="model-unit-compare-browse-layer-notice">
          {{ browseLayerNotice }}
        </p>

        <!-- 子树确认（Requirement 9.3、9.6） -->
        <div v-if="frames.pendingConfirm.value" class="history-message"
          data-testid="model-unit-compare-subtree-confirm">
          <p>将加载 {{ frames.pendingConfirm.value.units.length }} 个单元，可能耗时较长。</p>
          <div class="mt-1.5 flex flex-wrap gap-1.5">
            <button type="button" class="history-action"
              data-testid="model-unit-compare-subtree-all" @click="answerConfirm('all')">
              全部加载
            </button>
            <button type="button" class="history-action"
              data-testid="model-unit-compare-subtree-top" @click="answerConfirm('top')">
              仅加载变化最大的 {{ frames.pendingConfirm.value.top.length }} 个
            </button>
            <button type="button" class="history-action"
              data-testid="model-unit-compare-subtree-cancel" @click="answerConfirm('cancel')">
              取消
            </button>
          </div>
        </div>

        <!-- 游标请求失败的错误码与消息（Requirement 3.12） -->
        <ul v-if="frames.errors.value.length > 0" class="history-message history-error" role="alert"
          data-testid="model-unit-compare-scrub-errors">
          <li v-for="(item, i) in frames.errors.value" :key="`${item.sesno}-${item.unitRefno ?? ''}-${i}`" :data-error-code="item.code">
            版本 {{ item.sesno }}<template v-if="item.unitRefno"> · {{ item.unitRefno }}</template> · {{ modelOperationError(item, '版本加载失败，请重试') }}
          </li>
        </ul>

        <NodeVersionTimeline v-model:self-only="selfOnly"
          v-model:geometry-only="geometryOnly"
          v-model:manual-a="manualA"
          v-model:manual-b="manualB"
          :rows="timelineRows"
          :slice="timelineSlice"
          :counts="timelineCounts"
          :scope="scope"
          :before-sesno="beforeSesno"
          :after-sesno="afterSesno"
          :pair-ready="pairReady"
          :self-column-unknown="selfColumnUnknown"
          :queried-is-unit-root="queriedIsUnitRoot"
          :history="attributeHistory"
          :show-manual-pair="!hasUnit && !nodeVersions"
          :share-status="share?.kind === 'compare' ? share.status : 'idle'"
          :highlight-sesno="replayMode ? playback.displayed.value?.manifest.sesno ?? null : browsing ? scrubber.cursor.value : null"
          @pick="pickSide"
          @with-previous="compareWithPrevious"
          @with-latest="compareWithLatest"
          @copy-link="copyCompareLink"
          @apply-manual-pair="applyManualPair"
          @expand="timelineExpanded = true" />

        <div class="history-tabs" role="group" aria-label="对比内容" data-testid="model-unit-compare-tabs">
          <button type="button" :aria-pressed="activeTab === 'attributes'"
            data-testid="model-unit-compare-tab-attributes" @click="activeTab = 'attributes'">
            <ListFilter aria-hidden="true" />属性对比
          </button>
          <button type="button" :aria-pressed="activeTab === 'model'"
            data-testid="model-unit-compare-tab-model" @click="activeTab = 'model'">
            <Box aria-hidden="true" />模型对比
          </button>
        </div>

        <!-- 属性对比 -->
        <NodeVersionAttributesTab v-if="activeTab === 'attributes'"
          :refno="queriedRefno"
          :attributes-at="detailAttributes"
          :single-sesno="singleSesno"
          :scope="scope"
          :pair-ready="pairReady"
          :before-sesno="beforeSesno"
          :after-sesno="afterSesno"
          :loading-self-diff="loadingSelfDiff"
          :self-diff-error="selfDiffError"
          :self-diff="selfDiff"
          :diff-summary-unavailable="diffSummaryUnavailable"
          :loading-summary="loadingSummary"
          :diff-summary-error="diffSummaryError"
          :diff-summary="diffSummary"
          :changed-element-rows="changedElementRows"
          :expanded-element="expandedElement"
          :missing-location="missingLocation"
          :element-diffs="elementDiffs"
          :compared-in-viewer="comparedInViewer"
          @toggle-element="toggleElementDiff"
          @retry-diff="retryDiff"
          @retry-summary="retrySummary"
          @locate="locateElement" />

        <!-- 模型对比 -->
        <NodeVersionModelTab v-if="activeTab === 'model'"
          v-model:status-filter="statusFilter"
          v-model:include-unchanged="includeUnchanged"
          :scope="scope"
          :pair-ready="pairReady"
          :before-sesno="beforeSesno"
          :after-sesno="afterSesno"
          :has-unit="hasUnit"
          :compared-unit-refno="comparedUnitRefno"
          :queried-element-refno="queriedElementRefno"
          :diff-summary="diffSummary"
          :loading-summary="loadingSummary"
          :diff-summary-unavailable="diffSummaryUnavailable"
          :diff-summary-error="diffSummaryError"
          :geometry-groups="geometryGroups"
          :comparing="comparing"
          :loading-versions="loadingVersions"
          :compare-progress="compareProgress"
          :pending-groups-confirm="pendingGroupsConfirm"
          :compared-in-viewer="comparedInViewer"
          :compare-runtime="compareRuntime"
          :compare-completed="compareCompleted"
          :rows="rows"
          :same-geometry="sameGeometry"
          @run="runCompare"
          @retry-summary="retrySummary"
          @run-group="runCompareGroup"
          @run-groups="runCompareGroups"
          @confirm="confirmGroups"
          @close="replayMode ? playback.resume() : frames.mode.value === 'compare' ? exitBrowse() : closeCompare()"
          @set-view-mode="setCompareViewMode"
          @set-side="setCompareSide"
          @set-diff-only="setCompareDiffOnly"
          @refresh-environment="refreshCompareEnvironment"
          @focus-row="focusRow" />
      </template>
    </div>
  </section>
</template>

<style lang="scss" src="./historyPanel.scss"></style>
