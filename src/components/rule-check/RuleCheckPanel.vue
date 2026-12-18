<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

import {
  ArrowRight,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ChevronsDown,
  ChevronUp,
  CircleCheck,
  CirclePlay,
  CircleStop,
  CircleX,
  Copy,
  Crosshair,
  Download,
  FileJson,
  GitBranch,
  Layers,
  List,
  ListChecks,
  ListFilter,
  LoaderCircle,
  Play,
  PlugZap,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Ruler,
  Square,
  SquareMinus,
  TriangleAlert,
  X,
} from 'lucide-vue-next';

import RuleCheckViolationRow from './RuleCheckViolationRow.vue';

import type {
  RuleCheckEngine,
  UnifiedPreciseStats,
  UnifiedRuleCatalogRow,
  UnifiedRuleRelation,
  UnifiedRuleResult,
  UnifiedRuleViolation,
} from '@/api/ruleCheckApi';

import { normalizeRuleRefnoToken } from '@/api/ruleCheckApi';
import { ruleCheckReportUrl } from '@/api/ruleCheckRuns';
import { activeRun } from '@/composables/ruleCheckExecution';
import {
  parseScopeRefnoList,
  RULE_CHECK_DISCIPLINES,
  RULE_CHECK_ENGINE_LABELS,
  useRuleCheck,
  type RuleCheckBranScope,
  type RuleCheckEngineFilter,
  type RuleCheckEngineRun,
} from '@/composables/useRuleCheck';
import {
  RULE_CHECK_OVERLAY_PALETTE,
  useRuleCheckOverlay,
  type RuleCheckOverlayCategory,
  type RuleCheckOverlayMode,
} from '@/composables/useRuleCheckOverlay';
import { useSelectionStore } from '@/composables/useSelectionStore';
import { useSpatialQuery } from '@/composables/useSpatialQuery';
import { useViewerContext } from '@/composables/useViewerContext';
import {
  buildRuleCheckCsv,
  buildRuleCheckJson,
  formatExportTimestamp,
  triggerTextDownload,
  type RuleViewSnapshot,
} from '@/utils/ruleCheckExport';
import {
  countViolationsByAccuracy,
  countViolationsByDiscipline,
  countViolationsByResultSeverity,
  describeRuleCheckError,
  filterRuleViolations,
  formatRuleCheckClock,
  formatRuleCheckDuration,
  groupViolationsByRule,
  ruleCatalogWarning,
  ruleViolationKey,
  type RuleCheckResultAccuracyFilter,
  type RuleCheckResultSeverityFilter,
} from '@/utils/ruleCheckResultView';
import { coverageText, hasCoverageGap, reasonLabel, ruleVerdict, runStatusLabels, verdictLabels } from '@/utils/ruleCheckVerdict';

const ruleCheck = useRuleCheck();
const {
  state,
  filteredCatalog,
  effectiveRunPlan,
  engineCounts,
  disciplineCounts,
  allViolations,
  summaryStats,
  coverageSummary,
  resultStatus,
  loadHistory,
  loadDetailPage,
  runFormal,
  loadCatalogs,
  toggleRuleSelection,
  selectAllFiltered,
  clearRuleSelection,
  setBranRefno,
  appendSiteZoneScopeRefno,
  appendScopeRefno,
  clearResults,
  cancelRun,
  runChecks,
  retryEngine,
} = ruleCheck;

const selectionStore = useSelectionStore();
const viewerContext = useViewerContext();
const spatialQuery = useSpatialQuery();
const { overlayState, applyOverlay, clearOverlay, setXrayOthers } = useRuleCheckOverlay();

const OVERLAY_LEGEND_CATEGORIES: RuleCheckOverlayCategory[] = [
  'firezone_red',
  'firezone_yellow',
  'violation',
  'warning',
  'semi_auto',
  'reminder',
];

type SeverityCellKey = Exclude<RuleCheckResultSeverityFilter, 'all'>;

/** 火灾分区的检出同时计在它的严重度里，所以不与这三项并列，另作「其中」展示。 */
const SEVERITY_CHIPS: { key: SeverityCellKey; label: string; dot: string }[] = [
  { key: 'violation', label: '违规', dot: 'bg-red-600' },
  { key: 'warning', label: '警告', dot: 'bg-amber-600' },
  { key: 'reminder', label: '提醒', dot: 'bg-sky-600' },
  { key: 'semi_auto', label: '半自动', dot: 'bg-violet-600' },
];

const SEVERITY_LABELS: Record<RuleCheckResultSeverityFilter, string> = {
  all: '全部',
  violation: '违规',
  warning: '警告',
  reminder: '提醒',
  semi_auto: '半自动',
  firezone: '火灾分区',
};

const ACCURACY_OPTIONS: { key: RuleCheckResultAccuracyFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'exact', label: '精算' },
  { key: 'aabb', label: '估算' },
];

const BRAN_SCOPE_OPTIONS: { key: RuleCheckBranScope; label: string }[] = [
  { key: 'single', label: '单根' },
  { key: 'all', label: '全项目' },
];

const ENGINE_OPTIONS: RuleCheckEngineFilter[] = ['all', 'spatial', 'bran', 'rooms', 'attrs'];

type OverlaySegmentKey = 'off' | Exclude<RuleCheckOverlayMode, 'isolate'>;

const OVERLAY_SEGMENTS: { key: OverlaySegmentKey; label: string; title: string; testid: string }[] = [
  { key: 'off', label: '关', title: '还原构件颜色', testid: 'rule-check-clear-overlay-btn' },
  { key: 'firezone', label: '火灾', title: '按火灾分区红（扩散性）/ 黄（局部性）着色', testid: 'rule-check-firezone-overlay-btn' },
  { key: 'all', label: '严重度', title: '按严重度给全部涉事构件着色', testid: 'rule-check-all-overlay-btn' },
];

const activeTab = ref<'catalog' | 'results' | 'history'>('catalog');
const pageEnd = computed(() => state.detailPage.offset + state.detailPage.count);
const orderedInputs = computed(() => parseScopeRefnoList(state.attrScopeText));
const supportResult = computed(() => state.results.find((row) => row.id === 'hvac-006'));
const pendingLimit = ref(50);
const canDownloadReport = computed(() => {
  const run = state.formalRun;
  return run && !state.running && (run.status === 'completed' || run.status === 'degraded')
    && state.detailsLoaded && run.durable && run.summary.details_complete === true && !!run.summary.rule_results?.length;
});
const panelEl = ref<HTMLElement | null>(null);
const settingsOpen = ref(state.engineRuns.length === 0 && state.results.length === 0);
const filterTrayOpen = ref(false);
const scopeOpen = ref(false);
const onlyViolationsFilter = ref(true);
const resultSeverityFilter = ref<RuleCheckResultSeverityFilter>('all');
const resultAccuracyFilter = ref<RuleCheckResultAccuracyFilter>('all');
const resultDisciplines = ref<string[]>([]);
const onlyRuleKey = ref<string | null>(null);
const copyOnly = ref(false);
const foldExactDuplicates = ref(true);
const resultKeyword = ref('');
const groupByRule = ref(false);
const collapsedGroups = ref<string[]>([]);
const expandedKey = ref<string | null>(null);
const nowMs = ref(Date.now());
const listRef = ref<HTMLElement | null>(null);
const branInputRef = ref<HTMLInputElement | null>(null);
const warningsOpen = ref(false);
const catalogOnlyHit = ref(false);
const collapsedSections = ref<string[]>([]);
const catalogErrorCopied = ref(false);
const catalogCopyFailed = ref(false);
const clearArmed = ref(false);

/** 长列表一次渲染的条数；平铺和每组各自「再显示」一批。 */
const PAGE_SIZE = 50;
const flatLimit = ref(PAGE_SIZE);
const groupLimits = ref<Record<string, number>>({});

const runLabel = computed(() =>
  state.mode === 'formal' ? '发起正式校验' : state.selectedRuleIds.length > 0
    ? `运行已选 (${effectiveRunPlan.value.runnableCount})`
    : '执行校验',
);

const selectionHint = computed(() => {
  const count = state.selectedRuleIds.length;
  const { excludedSelectedCount, skippedBranCount, runnableCount } = effectiveRunPlan.value;
  if (state.activeEngine === 'bran' && state.branScope === 'single' && !state.branRefno.trim()) {
    return '请填写管道编号或选择全项目';
  }
  if (!count) {
    if (skippedBranCount && state.mode === 'quick') {
      return '未填管道编号，将跳过 ' + skippedBranCount + ' 条管道规则';
    }
    if (skippedBranCount) return '正式校验需填写管道编号或选择全项目';
    return '未勾选时按筛选范围运行';
  }
  if (skippedBranCount) return '已选 ' + count + ' 条，其中 ' + skippedBranCount + ' 条需填写管道编号';
  if (!excludedSelectedCount) return '仅运行已选的 ' + count + ' 条规则';
  return '已选 ' + count + ' 条，将运行 ' + runnableCount + ' 条 · ' + excludedSelectedCount + ' 条超出引擎范围';
});

const showPreciseToggle = computed(
  () => state.activeEngine === 'all' || state.activeEngine === 'spatial',
);

const showBranInput = computed(
  () => state.activeEngine === 'bran' || state.activeEngine === 'all',
);

const showSiteZoneScopeInput = computed(
  () =>
    state.activeEngine === 'all'
    || state.activeEngine === 'spatial'
    || (state.activeEngine === 'bran' && state.branScope === 'all'),
);

const showScopeInput = computed(
  () => state.activeEngine === 'attrs' || state.activeEngine === 'all',
);

const hasScope = computed(() => Boolean(
  (showBranInput.value && (state.branScope === 'all' || state.branRefno.trim())) ||
  (showSiteZoneScopeInput.value && state.siteZoneScopeText.trim()) ||
  (showScopeInput.value && orderedInputs.value.length),
));

watch(() => state.activeEngine, engine => {
  scopeOpen.value = engine !== 'all' || hasScope.value;
}, { immediate: true });

const resultRuleKeySet = computed(() => new Set(state.results.map((r) => `${r.engine}:${r.id}`)));

const hasExactDuplicatePair = computed(() =>
  state.results.some(
    (r) => r.relation?.kind === 'exact'
      && r.relation.isSecondary
      && resultRuleKeySet.value.has(`${r.engine}:${r.relation.peerId}`),
  ),
);

const foldedSecondaryRuleKeys = computed(() => {
  const folded = new Set<string>();
  if (!foldExactDuplicates.value) return folded;
  for (const r of state.results) {
    const key = `${r.engine}:${r.id}`;
    if (onlyRuleKey.value === key) continue;
    if (
      r.relation?.kind === 'exact'
      && r.relation.isSecondary
      && resultRuleKeySet.value.has(`${r.engine}:${r.relation.peerId}`)
    ) {
      folded.add(key);
    }
  }
  return folded;
});

const activeResults = computed(() =>
  foldedSecondaryRuleKeys.value.size > 0
    ? state.results.filter((r) => !foldedSecondaryRuleKeys.value.has(`${r.engine}:${r.id}`))
    : state.results,
);

const activeBaseViolations = computed(() =>
  foldedSecondaryRuleKeys.value.size > 0
    ? allViolations.value.filter((v) => !foldedSecondaryRuleKeys.value.has(`${v.engine}:${v.ruleId}`))
    : allViolations.value,
);

const displayedSummaryStats = computed(() => {
  let violations = 0;
  let reminders = 0;
  let semiAuto = 0;
  let firezones = 0;
  let totalReported = 0;
  let uncheckedRules = 0;
  for (const r of activeResults.value) {
    totalReported += r.violationTotal;
    if (hasCoverageGap(r)) {
      uncheckedRules += 1;
    }
    for (const v of r.violations) {
      if (v.highlightColor) firezones += 1;
      if (v.severity === 'reminder') reminders += 1;
      else if (v.severity === 'semi_auto') semiAuto += 1;
      else violations += 1;
    }
  }
  return {
    ...summaryStats.value,
    rulesRun: activeResults.value.length,
    checkedRules: activeResults.value.length - uncheckedRules,
    uncheckedRules,
    totalReported,
    violations,
    reminders,
    semiAuto,
    firezones,
  };
});

const settingsSummary = computed(() => {
  const parts = [
    state.mode === 'formal' ? '正式校验' : '快速检查',
    state.activeEngine === 'all' ? '全部引擎' : RULE_CHECK_ENGINE_LABELS[state.activeEngine],
    state.activeDiscipline === 'all' ? '全专业' : state.activeDiscipline,
  ];
  if (state.catalog.length > 0 && state.selectedRuleIds.length > 0) {
    parts.push(
      effectiveRunPlan.value.runnableCount !== state.selectedRuleIds.length
        ? `已选 ${effectiveRunPlan.value.runnableCount}/${state.selectedRuleIds.length} 条`
        : `已选 ${state.selectedRuleIds.length} 条`,
    );
  }
  if (showPreciseToggle.value && state.precise) {
    const status = displayedSummaryStats.value.precise?.status;
    parts.push(
      status === 'failed'
        ? '精确复核（未生效）'
        : status === 'partial'
          ? '精确复核（部分精算）'
          : '精确复核',
    );
  }
  const siteZoneCount = showSiteZoneScopeInput.value ? parseScopeRefnoList(state.siteZoneScopeText).length : 0;
  if (showBranInput.value) {
    const bran = state.branRefno.trim();
    parts.push(state.branScope === 'all' ? '全项目管道' : bran ? `管道 ${bran}` : '未填管道编号');
  }
  if (siteZoneCount > 0) parts.push(`范围 ${siteZoneCount} 个厂区或分区`);
  const scopeCount = showScopeInput.value ? parseScopeRefnoList(state.attrScopeText).length : 0;
  if (scopeCount > 0) parts.push(`选集 ${scopeCount}`);
  const kw = state.searchKeyword.trim();
  if (kw) parts.push(`关键词「${kw}」`);
  return parts.join(' · ');
});

const preciseSummary = computed(() => displayedSummaryStats.value.precise);

const branAllSummary = computed(() => summaryStats.value.branAll);

const spatialScopeApplied = computed(
  () => state.batches.find((b) => b.engine === 'spatial')?.scopeApplied ?? [],
);

const treeWarning = computed(() =>
  state.batches.flatMap(({ engine, treeState }) => {
    const status = treeState?.trim().toLowerCase();
    if (!status || status === 'ready' || status === 'readyempty') return [];
    const label = status === 'building' ? '构建中' : status === 'failed' ? '构建失败' : '未就绪';
    return [`${RULE_CHECK_ENGINE_LABELS[engine]}索引${label}`];
  }).join('、'),
);

const roomZeroNotice = computed(() => {
  const diag = summaryStats.value.roomDiagnostics;
  if (!diag || diag.roomsCheckedTotal > 0 || diag.roomsTotal === 0) return null;
  const topSuffix = diag.topEquipmentSuffixes.slice(0, 3).map((s) => `${s.suffix}(${s.count})`).join('、');
  const suffixTail = topSuffix ? `；常见设备后缀 ${topSuffix}` : '';
  return `房间语义 0 间命中 · 共 ${diag.roomsTotal} 间（有物项 ${diag.roomsWithItems} 间、设备 ${diag.equipmentsInRooms} 台；识别柜 ${diag.cabinetsMatched} / 蓄电池 ${diag.batteriesMatched} / 配电室 ${diag.electricalRoomsMatched}${suffixTail}）`;
});

const resultAccuracyCounts = computed(() => countViolationsByAccuracy(activeBaseViolations.value));

const resultDisciplineCounts = computed(() => countViolationsByDiscipline(activeBaseViolations.value));

const hasCopyNamed = computed(() => activeBaseViolations.value.some((v) => v.copyNamed === true));

const preciseStatsByRule = computed(() => {
  const map = new Map<string, UnifiedPreciseStats>();
  for (const r of state.results) {
    if (r.precise?.refinable) map.set(`${r.engine}:${r.id}`, r.precise);
  }
  return map;
});

const relationByRule = computed(() => {
  const map = new Map<string, UnifiedRuleRelation>();
  for (const c of state.catalog) {
    if (c.relation) map.set(`${c.engine}:${c.id}`, c.relation);
  }
  for (const r of state.results) {
    if (r.relation) map.set(`${r.engine}:${r.id}`, r.relation);
  }
  return map;
});

const resultSeverityCounts = computed(() => countViolationsByResultSeverity(activeBaseViolations.value));

const visibleViolations = computed(() =>
  filterRuleViolations(activeBaseViolations.value, {
    severity: resultSeverityFilter.value,
    keyword: resultKeyword.value,
    accuracy: resultAccuracyFilter.value,
    disciplines: resultDisciplines.value,
    ruleKey: onlyRuleKey.value,
    copyOnly: copyOnly.value,
  }),
);

const groupedViolations = computed(() => groupViolationsByRule(visibleViolations.value));

const renderedFlat = computed(() => visibleViolations.value.slice(0, flatLimit.value));

/** 键盘浏览的顺序与列表显示顺序一致，分组视图跳过折叠的组。 */
const navOrder = computed<{ violation: UnifiedRuleViolation; groupKey: string | null; index: number }[]>(() => {
  if (!groupByRule.value) {
    return visibleViolations.value.map((violation, index) => ({ violation, groupKey: null, index }));
  }
  return groupedViolations.value.flatMap((group) =>
    collapsedGroups.value.includes(group.key)
      ? []
      : group.violations.map((violation, index) => ({ violation, groupKey: group.key, index })),
  );
});

const activeNavIndex = computed(() =>
  navOrder.value.findIndex((item) => item.violation.key === state.activeViolationKey),
);

const truncatedResults = computed(() =>
  activeResults.value.filter((r) => r.truncated || (!state.formalRun && r.violationTotal > r.violations.length)),
);

const truncatedByRule = computed(() => new Map(truncatedResults.value.map((r) => [`${r.engine}:${r.id}`, r])));

const truncatedNotice = computed(() => {
  const list = truncatedResults.value;
  if (list.length === 0) return null;
  const tail = '请缩小范围、专业或选集后重试。';
  if (list.length === 1) {
    const r = list[0]!;
    return `${r.id} 共 ${r.violationTotal} 项，仅显示前 ${r.violations.length} 项。${tail}`;
  }
  const missing = list.reduce((acc, r) => acc + Math.max(0, r.violationTotal - r.violations.length), 0);
  return `${list.length} 条规则共 ${missing} 项未列出。${tail}`;
});

const trayFilterCount = computed(
  () => (resultAccuracyFilter.value !== 'all' ? 1 : 0) + resultDisciplines.value.length + (copyOnly.value ? 1 : 0),
);

const isResultFiltered = computed(
  () => resultSeverityFilter.value !== 'all'
    || resultAccuracyFilter.value !== 'all'
    || resultDisciplines.value.length > 0
    || onlyRuleKey.value !== null
    || copyOnly.value
    || resultKeyword.value.trim().length > 0,
);

const activeFilterChips = computed(() => {
  const chips: { key: string; label: string; clear: () => void }[] = [];
  if (resultSeverityFilter.value !== 'all') {
    chips.push({
      key: 'severity',
      label: `严重度：${SEVERITY_LABELS[resultSeverityFilter.value]}`,
      clear: () => { resultSeverityFilter.value = 'all'; },
    });
  }
  if (resultAccuracyFilter.value !== 'all') {
    chips.push({
      key: 'accuracy',
      label: `口径：${resultAccuracyFilter.value === 'exact' ? '精算' : '估算'}`,
      clear: () => { resultAccuracyFilter.value = 'all'; },
    });
  }
  for (const disc of resultDisciplines.value) {
    chips.push({ key: `disc:${disc}`, label: `专业：${disc}`, clear: () => toggleResultDiscipline(disc) });
  }
  if (onlyRuleKey.value) {
    const ruleId = onlyRuleKey.value.slice(onlyRuleKey.value.indexOf(':') + 1);
    chips.push({ key: 'rule', label: `规则：${ruleId}`, clear: () => { onlyRuleKey.value = null; } });
  }
  if (copyOnly.value) {
    chips.push({ key: 'copy', label: '只看副本', clear: () => { copyOnly.value = false; } });
  }
  return chips;
});

const hasEngineRuns = computed(() => state.engineRuns.length > 0 || state.resultMode === 'formal');

const failedRuns = computed(() => (state.running ? [] : state.engineRuns.filter((r) => r.status === 'failed')));

const cancelledRuns = computed(() => (state.running ? [] : state.engineRuns.filter((r) => r.status === 'cancelled')));

const engineTimingsTitle = computed(() =>
  state.engineRuns.map((r) => `${r.label}：${r.status === 'done' ? engineRunTime(r) : engineRunText(r)}`).join('\n'),
);

/** 单个引擎的失败在结果区逐条说明，顶部只报其他错误。 */
const runErrorBanner = computed(() => {
  if (!state.runError) return null;
  if (failedRuns.value.some((r) => r.error === state.runError)) return null;
  return describeRuleCheckError(state.runError);
});

/** 四套目录一条规则都没拿到时的报错；目录加载本身不抛错，失败都记在告警里。 */
const catalogUnavailable = computed(() => {
  if (state.catalogLoading || state.catalog.length > 0) return null;
  if (state.catalogError) return state.catalogError;
  if (state.catalogLoaded && state.catalogWarnings.length > 0) return state.catalogWarnings[0]!;
  return null;
});

const ruleOutcomes = computed(() => {
  const map = new Map<string, UnifiedRuleResult>();
  for (const r of state.results) map.set(`${r.engine}:${r.id}`, r);
  return map;
});

const failedEngines = computed(() => new Set(failedRuns.value.map((r) => r.engine)));

const hasRunOutcome = computed(() => hasEngineRuns.value || state.results.length > 0);

const catalogRows = computed(() =>
  hasRunOutcome.value && catalogOnlyHit.value
    ? filteredCatalog.value.filter((row) => ['hit', 'failed'].includes(ruleOutcome(row).kind))
    : filteredCatalog.value,
);

const catalogSections = computed(() => {
  const order: string[] = [...RULE_CHECK_DISCIPLINES];
  const byDiscipline = new Map<string, UnifiedRuleCatalogRow[]>();
  for (const row of catalogRows.value) {
    const rows = byDiscipline.get(row.discipline) ?? [];
    rows.push(row);
    byDiscipline.set(row.discipline, rows);
  }
  const rank = (d: string) => (order.includes(d) ? order.indexOf(d) : order.length);
  return Array.from(byDiscipline.entries())
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([discipline, rows]) => ({
      discipline,
      rows,
      selected: rows.filter((r) => state.selectedRuleIds.includes(r.id)).length,
      hits: rows.filter((r) => ruleOutcome(r).kind === 'hit').length,
    }));
});

const engineRunsDone = computed(() => state.engineRuns.filter((r) => r.status !== 'running').length);

const runningClock = computed(() =>
  state.runStartedAt === null ? '00:00' : formatRuleCheckClock(nowMs.value - state.runStartedAt),
);

const lastRunTime = computed(() =>
  state.lastRunAt === null
    ? ''
    : new Date(state.lastRunAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }),
);

const overlaySegment = computed<OverlaySegmentKey | null>(() => {
  if (overlayState.activeMode === null) return 'off';
  return overlayState.activeMode === 'isolate' ? null : overlayState.activeMode;
});

let initialSizeObserver: ResizeObserver | undefined;
let clockTimer: ReturnType<typeof setInterval> | null = null;
let clearArmTimer: ReturnType<typeof setTimeout> | null = null;

watch(
  () => state.running,
  (running) => {
    if (running && !clockTimer) {
      nowMs.value = Date.now();
      clockTimer = setInterval(() => {
        nowMs.value = Date.now();
      }, 1000);
    } else if (!running && clockTimer) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  initialSizeObserver?.disconnect();
  if (clockTimer) clearInterval(clockTimer);
  if (clearArmTimer) clearTimeout(clearArmTimer);
});

watch(visibleViolations, () => {
  flatLimit.value = PAGE_SIZE;
  groupLimits.value = {};
});

onMounted(() => {
  // Dock 挂载时可能还没有尺寸。只按首次可见高度折叠，之后保留用户的选择。
  const panel = panelEl.value;
  if (panel && settingsOpen.value && typeof ResizeObserver !== 'undefined') {
    initialSizeObserver = new ResizeObserver(([entry]) => {
      const height = entry?.contentRect.height;
      if (!height) return;
      initialSizeObserver?.disconnect();
      if (height < 560) settingsOpen.value = false;
    });
    initialSizeObserver.observe(panel);
  }
  if (!state.catalogLoaded && !state.catalogLoading) {
    void loadCatalogs();
  }
});

function engineOptionLabel(eng: RuleCheckEngineFilter): string {
  return eng === 'all' ? '全部' : RULE_CHECK_ENGINE_LABELS[eng];
}

function engineRunIcon(run: RuleCheckEngineRun) {
  if (run.status === 'running') return LoaderCircle;
  if (run.status === 'done') return CircleCheck;
  if (run.status === 'failed') return CircleX;
  return CircleStop;
}

function engineRunIconClass(run: RuleCheckEngineRun): string {
  if (run.status === 'running') return 'animate-spin text-primary';
  if (run.status === 'done') return 'text-emerald-600';
  if (run.status === 'failed') return 'text-destructive';
  return 'text-muted-foreground';
}

function engineRunBarClass(run: RuleCheckEngineRun): string {
  if (run.status === 'running') return 'bg-primary/60 animate-pulse';
  if (run.status === 'done') return 'bg-emerald-500';
  if (run.status === 'failed') return 'bg-destructive';
  return 'bg-muted-foreground/40';
}

function engineRunText(run: RuleCheckEngineRun): string {
  if (run.status === 'running') return run.label === '全项目管道' ? '全项目逐根检查…' : '运行中…';
  if (run.status === 'done') return `${run.rulesRun} 条 · 检出 ${run.violationTotal}`;
  if (run.status === 'failed') return run.error ?? '失败';
  return '已取消';
}

function engineRunTime(run: RuleCheckEngineRun): string {
  if (run.status === 'running') {
    return run.startedAt === null ? '' : formatRuleCheckClock(nowMs.value - run.startedAt);
  }
  return run.elapsedMs === null ? '' : formatRuleCheckDuration(run.elapsedMs);
}

type RuleOutcomeKind = 'hit' | 'pass' | 'unchecked' | 'failed' | 'none' | 'partial' | 'manual_required' | 'not_applicable' | 'unknown';

function ruleOutcome(row: UnifiedRuleCatalogRow): { kind: RuleOutcomeKind; count: number } {
  const res = ruleOutcomes.value.get(`${row.engine}:${row.id}`);
  if (res !== undefined) {
    if (res.violationTotal > 0) return { kind: 'hit', count: res.violationTotal };
    const verdict = ruleVerdict(res);
    if (verdict === 'passed') return { kind: 'pass', count: 0 };
    return { kind: verdict === 'uncheckable' || verdict === 'violated' ? 'unchecked' : verdict, count: 0 };
  }
  if (failedEngines.value.has(row.engine)) return { kind: 'failed', count: 0 };
  return { kind: 'none', count: 0 };
}

function outcomeLabel(outcome: { kind: RuleOutcomeKind; count: number }): string {
  if (outcome.kind === 'hit') return `${outcome.count} 项`;
  if (outcome.kind === 'pass') return '通过';
  if (outcome.kind === 'unchecked') return '未检查';
  if (outcome.kind !== 'failed' && outcome.kind !== 'none') return verdictLabels[outcome.kind];
  if (outcome.kind === 'failed') return '失败';
  return '未运行';
}

function outcomeClass(kind: RuleOutcomeKind): string {
  if (kind === 'hit') return 'border-red-200 bg-red-50 text-red-700';
  if (kind === 'pass') return 'border-emerald-200 bg-emerald-50 text-emerald-800';
  if (kind === 'unchecked') return 'border-slate-200 bg-slate-100 text-slate-600';
  if (kind === 'failed') return 'border-amber-200 bg-amber-50 text-amber-800';
  return 'border-border text-muted-foreground';
}

type CatalogSection = { discipline: string; rows: UnifiedRuleCatalogRow[]; selected: number };

function sectionSelectState(section: CatalogSection): 'all' | 'some' | 'none' {
  if (section.selected === 0) return 'none';
  return section.selected === section.rows.length ? 'all' : 'some';
}

function toggleSectionSelection(section: CatalogSection) {
  const ids = section.rows.map((r) => r.id);
  if (sectionSelectState(section) === 'all') {
    state.selectedRuleIds = state.selectedRuleIds.filter((id) => !ids.includes(id));
  } else {
    state.selectedRuleIds = Array.from(new Set([...state.selectedRuleIds, ...ids]));
  }
}

function toggleSection(discipline: string) {
  const idx = collapsedSections.value.indexOf(discipline);
  if (idx >= 0) collapsedSections.value.splice(idx, 1);
  else collapsedSections.value.push(discipline);
}

async function copyCatalogError() {
  catalogCopyFailed.value = false;
  try {
    await navigator.clipboard.writeText(
      [state.catalogError, ...state.catalogWarnings].filter(Boolean).join('\n'),
    );
  } catch {
    catalogCopyFailed.value = true;
    return;
  }
  catalogErrorCopied.value = true;
  setTimeout(() => {
    catalogErrorCopied.value = false;
  }, 1200);
}

function groupLimit(groupKey: string): number {
  return groupLimits.value[groupKey] ?? PAGE_SIZE;
}

function showMoreInGroup(groupKey: string) {
  groupLimits.value = { ...groupLimits.value, [groupKey]: groupLimit(groupKey) + PAGE_SIZE };
}

function scrollActiveIntoView() {
  const key = state.activeViolationKey;
  if (!key || !listRef.value) return;
  const row = Array.from(listRef.value.querySelectorAll<HTMLElement>('[data-violation-key]'))
    .find((el) => el.dataset.violationKey === key);
  row?.scrollIntoView?.({ block: 'nearest' });
}

function moveActive(delta: number) {
  const order = navOrder.value;
  if (order.length === 0) return;
  const current = activeNavIndex.value;
  const next = current < 0
    ? (delta > 0 ? 0 : order.length - 1)
    : Math.min(order.length - 1, Math.max(0, current + delta));
  const item = order[next]!;
  if (item.groupKey === null) {
    if (item.index >= flatLimit.value) flatLimit.value = item.index + 1;
  } else if (item.index >= groupLimit(item.groupKey)) {
    groupLimits.value = { ...groupLimits.value, [item.groupKey]: item.index + 1 };
  }
  state.activeViolationKey = item.violation.key;
  if (expandedKey.value !== null) expandedKey.value = item.violation.key;
  void nextTick(scrollActiveIntoView);
}

function handleListKeydown(event: KeyboardEvent) {
  const tag = (event.target as HTMLElement | null)?.tagName ?? '';
  if (event.defaultPrevented || event.isComposing || ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
  const target = event.target as HTMLElement | null;
  const disclosure = target?.closest<HTMLButtonElement>('.finding-toggle');
  if (event.key !== 'Escape' && target !== listRef.value && !(disclosure && event.key.startsWith('Arrow'))) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (target !== listRef.value) {
      const key = target?.closest<HTMLElement>('[data-violation-key]')?.dataset.violationKey;
      if (key) state.activeViolationKey = key;
      listRef.value?.focus({ preventScroll: true });
    }
    moveActive(event.key === 'ArrowDown' ? 1 : -1);
  } else if (event.key === ' ') {
    const active = navOrder.value[activeNavIndex.value];
    if (active) {
      event.preventDefault();
      handleSelectViolation(active.violation);
      void nextTick(scrollActiveIntoView);
    }
  } else if (event.key === 'Enter') {
    const idx = activeNavIndex.value;
    if (idx < 0) return;
    event.preventDefault();
    void focusViolation(navOrder.value[idx]!.violation);
  } else if (event.key === 'Escape' && expandedKey.value !== null) {
    event.preventDefault();
    listRef.value?.querySelector<HTMLElement>('.finding-toggle[aria-expanded="true"]')?.focus({ preventScroll: true });
    expandedKey.value = null;
  }
}

function toggleGroupCollapsed(groupKey: string) {
  const idx = collapsedGroups.value.indexOf(groupKey);
  if (idx >= 0) collapsedGroups.value.splice(idx, 1);
  else collapsedGroups.value.push(groupKey);
}

function toggleSeverityCell(key: SeverityCellKey) {
  resultSeverityFilter.value = resultSeverityFilter.value === key ? 'all' : key;
}

function toggleResultDiscipline(disc: string) {
  const idx = resultDisciplines.value.indexOf(disc);
  if (idx >= 0) resultDisciplines.value.splice(idx, 1);
  else resultDisciplines.value.push(disc);
}

function clearAllFilters() {
  resultSeverityFilter.value = 'all';
  resultAccuracyFilter.value = 'all';
  resultDisciplines.value = [];
  onlyRuleKey.value = null;
  copyOnly.value = false;
  resultKeyword.value = '';
}

function resetResultView() {
  if (listRef.value) listRef.value.scrollTop = 0;
  clearArmed.value = false;
  if (clearArmTimer) clearTimeout(clearArmTimer);
  catalogOnlyHit.value = false;
  pendingLimit.value = 50;
  onlyViolationsFilter.value = true;
  clearAllFilters();
  collapsedGroups.value = [];
  expandedKey.value = null;
  filterTrayOpen.value = false;
}

async function handleRunChecks() {
  const started = await runChecks({
    onStart: () => {
      clearOverlay();
      resetResultView();
      settingsOpen.value = false;
      activeTab.value = 'results';
    },
  });
  if (!started) {
    settingsOpen.value = true;
    const needsPipe = state.activeEngine === 'bran' || effectiveRunPlan.value.skippedBranCount > 0;
    scopeOpen.value = true;
    if (needsPipe && state.branScope === 'single' && !state.branRefno.trim()) {
      await nextTick();
      branInputRef.value?.focus();
    }
  }
}

function handleClearResults() {
  clearOverlay();
  resetResultView();
  clearResults();
}

/** 清空要点两次：第一下只布防 3 秒，免得一次几分钟的全项目结果被误点清掉。 */
function handleClearClick() {
  if (clearArmTimer) clearTimeout(clearArmTimer);
  if (!clearArmed.value) {
    clearArmed.value = true;
    clearArmTimer = setTimeout(() => {
      clearArmed.value = false;
    }, 3000);
    return;
  }
  clearArmed.value = false;
  handleClearResults();
}

function isOverlaySegmentDisabled(key: OverlaySegmentKey): boolean {
  if (key === 'off') return false;
  if (overlayState.applying) return true;
  if (key === 'firezone') return displayedSummaryStats.value.firezones === 0;
  if (key === 'all') return activeBaseViolations.value.length === 0;
  return false;
}

async function setOverlayMode(key: OverlaySegmentKey) {
  if (key === 'off') {
    clearOverlay();
    return;
  }
  if (overlayState.activeMode === key) return;
  await applyOverlay(visibleViolations.value, { mode: key, xrayOthers: overlayState.xrayOthers });
}

function viewSnapshot(): RuleViewSnapshot {
  const run = state.formalRun;
  const truncated = state.results.some((row) => row.truncated || (!run && row.violationTotal > row.violations.length));
  return {
    mode: state.resultMode,
    runId: run?.run_id,
    page: run ? { ...state.detailPage } : undefined,
    omissionReason: truncated ? 'preview_limit' : run && !run.summary.details_complete ? 'incomplete_run'
      : run && (state.detailPage.pendingOnly || state.detailPage.count < state.detailPage.total) ? 'current_page'
        : visibleViolations.value.length < allViolations.value.length ? 'view_filter' : undefined,
    status: resultStatus.value,
    request: state.request,
    engineRuns: state.engineRuns,
    filters: {
      severity: resultSeverityFilter.value, accuracy: resultAccuracyFilter.value,
      disciplines: resultDisciplines.value, keyword: resultKeyword.value,
      ruleKey: onlyRuleKey.value, copyOnly: copyOnly.value,
    },
    foldExactDuplicates: foldExactDuplicates.value,
    foldedRuleKeys: [...foldedSecondaryRuleKeys.value],
    totalCount: summaryStats.value.totalReported,
    retainedCount: allViolations.value.length,
    exportedCount: visibleViolations.value.length,
    pendingCount: state.results.reduce((sum, r) => sum + (r.coverage?.pending ?? r.pendingReviews?.length ?? 0), 0),
    truncated,
    detailsComplete: !truncated && !state.running && (run ? run.summary.details_complete === true && state.detailsLoaded
      : state.engineRuns.every((engine) => engine.status === 'done') && state.batches.every((b) => b.detailsComplete === true)),
    coverageComplete: !coverageSummary.value.incompleteRun,
    rulePackRevision: run?.rule_pack_revision ?? state.batches[0]?.rulePackRevision,
    rulePackChecksum: run?.rule_pack_checksum ?? state.batches[0]?.rulePackChecksum,
    error: state.runError,
  };
}

function prepareSupportCheck() {
  state.activeEngine = 'attrs';
  state.selectedRuleIds = ['hvac-006'];
  scopeOpen.value = true;
  state.activeDiscipline = 'all';
  state.searchKeyword = '';
  settingsOpen.value = true;
  activeTab.value = 'catalog';
}

function turnPage(offset: number, pending = state.detailPage.pendingOnly) {
  clearOverlay();
  resetResultView();
  void loadDetailPage(offset, pending);
}

function rerunStored() {
  if (state.running || !state.request || !state.formalRun) return;
  const { project, mdb, namespace } = state.formalRun;
  void runFormal({ ...state.request }, { identity: { project, mdb, namespace } }, () => {
    clearOverlay();
    resetResultView();
    settingsOpen.value = false;
  });
}

function openHistory() {
  activeTab.value = 'history';
  settingsOpen.value = false;
  void loadHistory();
}

function openStoredRun(id: string) {
  void runFormal(id, {}, () => {
    clearOverlay();
    resetResultView();
    settingsOpen.value = false;
    activeTab.value = 'results';
  });
}

function handleExportCsv() {
  const csv = buildRuleCheckCsv(visibleViolations.value, viewSnapshot());
  triggerTextDownload(
    csv,
    `rule-check-report-${formatExportTimestamp()}.csv`,
    'text/csv;charset=utf-8;',
  );
}

function handleExportJson() {
  const failures = state.engineRuns
    .filter((r) => r.status === 'failed')
    .map((r) => `${r.label} 执行失败：${r.error ?? ''}`);
  const json = buildRuleCheckJson({
    snapshot: viewSnapshot(),
    summary: {
      ...summaryStats.value,
      totalElapsedMs: state.totalElapsedMs,
    },
    warnings: [...state.catalogWarnings, ...state.runWarnings, ...failures],
    batches: state.batches,
    results: state.results,
    violations: visibleViolations.value,
  });
  triggerTextDownload(
    json,
    `rule-check-report-${formatExportTimestamp()}.json`,
    'application/json;charset=utf-8;',
  );
}

function handleFillBranFromSelection() {
  const refno = selectionStore.selectedRefno.value;
  if (refno) {
    setBranRefno(refno);
  }
}

function handleAppendSiteZoneScopeFromSelection() {
  const refno = selectionStore.selectedRefno.value;
  if (refno) {
    appendSiteZoneScopeRefno(refno);
  }
}

function handleAppendScopeFromSelection() {
  const refno = selectionStore.selectedRefno.value;
  if (refno) {
    appendScopeRefno(refno);
  }
}

function groupPreciseLabel(groupKey: string): string | null {
  const stats = preciseStatsByRule.value.get(groupKey);
  if (!stats) return null;
  if (stats.exact < stats.cleared || state.batches.some((b) => b.legacy)) return `已精算 ${stats.exact} 对 · 保留 ${stats.kept}`;
  const merged = stats.dedupMerged > 0 ? ` · 合并 ${stats.dedupMerged}` : '';
  const capped = stats.capped > 0 ? ` · 超限未算 ${stats.capped}` : '';
  return `估算 ${stats.aabbFindings} → 精算剔除 ${stats.cleared}${merged} → 保留 ${stats.kept}${capped}`;
}

/** 装载/可见/高亮指定构件集合，并将三维相机飞至联合包围盒。 */
async function focusRefnos(rawRefnos: string[], options?: { selectObjects?: boolean }) {
  const refnos = rawRefnos.map(normalizeRuleRefnoToken).filter(Boolean);
  if (refnos.length === 0) return;

  const shouldSelect = options?.selectObjects ?? true;
  if (shouldSelect) {
    selectionStore.setSelectedRefno(refnos[0]!);
  }
  const viewer = viewerContext.viewerRef.value;
  if (!viewer?.scene) return;

  await spatialQuery.ensureRefnosLoaded(refnos).catch(() => null);
  viewer.scene.ensureRefnos(refnos);
  viewer.scene.setObjectsVisible(refnos, true);
  if (shouldSelect) {
    viewer.scene.setObjectsSelected(refnos, true);
  }
  const aabb = viewer.scene.getAABB(refnos) ?? viewer.scene.getAABB([refnos[0]!]) ?? null;
  if (aabb) {
    viewer.cameraFlight.flyTo({ aabb, fit: true, duration: 0.8 });
  }
}

/** 点击定位 → 装载/可见/高亮全部关联构件，并将三维相机飞至其联合包围盒。 */
async function focusViolation(violation: UnifiedRuleViolation) {
  state.activeViolationKey = violation.key;
  await focusRefnos(violation.highlightRefnos);
}

function handleSelectViolation(violation: UnifiedRuleViolation) {
  state.activeViolationKey = violation.key;
  expandedKey.value = expandedKey.value === violation.key ? null : violation.key;
  if (!listRef.value?.querySelector('.finding-toggle:focus')) {
    listRef.value?.focus({ preventScroll: true });
  }
}

async function handleIsolateViolation(violation: UnifiedRuleViolation) {
  if (overlayState.applying) return;
  state.activeViolationKey = violation.key;
  const res = await applyOverlay([violation], { mode: 'isolate', xrayOthers: true });
  if (res.cancelled) return;
  await focusRefnos(violation.highlightRefnos, { selectObjects: false });
}

function handleOnlyRule(violation: UnifiedRuleViolation) {
  onlyRuleKey.value = ruleViolationKey(violation);
}
</script>

<template>
  <div ref="panelEl" class="inspection-pane rule-panel flex h-full flex-col overflow-y-auto" data-panel="ruleCheck">
    <!-- 顶部栏 -->
    <div class="inspection-head rule-heading sticky top-0 z-20">
      <ListChecks class="h-4 w-4 shrink-0" aria-hidden="true" />
      <h2>规范校验</h2>
      <span class="text-xs tabular-nums text-muted-foreground"
        data-testid="rule-check-total-count">
        {{ engineCounts.all }} 条
      </span>
      <span class="flex-1" />
      <template v-if="state.running">
        <span data-testid="rule-check-run-clock" class="font-mono text-[11px] text-muted-foreground">已用 {{ runningClock }}</span>
        <button type="button"
          data-testid="rule-check-cancel-btn"
          class="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] hover:bg-muted"
          :disabled="state.cancelRequested || !!(state.formalRun && !activeRun(state.formalRun))"
          @click="cancelRun()">
          <X class="h-3 w-3" />
          {{ state.cancelRequested ? '正在取消' : '取消' }}
        </button>
      </template>
      <template v-else>
        <button type="button"
          class="inspection-action"
          :disabled="state.catalogLoading"
          title="刷新规则目录" aria-label="刷新规则目录"
          @click="loadCatalogs()">
          <RefreshCw class="h-3 w-3" :class="{ 'animate-spin': state.catalogLoading }" />
        </button>
        <button type="button"
          data-testid="rule-check-run-btn"
          class="inline-flex items-center gap-1 rounded text-xs disabled:opacity-50"
          :disabled="state.catalogLoading"
          @click="handleRunChecks()">
          <Play class="h-3 w-3" />
          {{ runLabel }}
        </button>
      </template>
    </div>

    <!-- 运行设置：运行后收成一行摘要 -->
    <button v-if="!settingsOpen"
      type="button"
      data-testid="rule-check-settings-summary"
      class="inspection-section shrink-0 border-b" :title="settingsSummary" :aria-expanded="false"
      @click="settingsOpen = true">
      <SlidersHorizontal class="h-3 w-3 shrink-0 text-muted-foreground" />
      <span class="min-w-0 flex-1 truncate text-xs text-foreground">{{ settingsSummary }}</span>
      <span class="shrink-0 text-[11px] font-medium text-primary">调整</span>
      <ChevronDown class="h-3 w-3 shrink-0 text-primary" />
    </button>
    <div v-else data-testid="rule-check-settings" class="rule-settings shrink-0 space-y-1.5 border-b px-2.5 pb-2 pt-1 text-xs">
      <div class="flex items-center gap-1.5">
        <span class="flex-1 font-semibold">运行设置</span>
        <button type="button" data-testid="rule-check-settings-toggle"
          class="inspection-action" :aria-expanded="true" @click="settingsOpen = false">
          收起
          <ChevronUp class="h-3.5 w-3.5" />
        </button>
      </div>

      <div class="rule-modes" role="group" aria-label="校验模式">
        <button v-for="mode in (['quick', 'formal'] as const)" :key="mode" type="button"
          :data-testid="`rule-check-mode-${mode}`" :aria-pressed="state.mode === mode" :disabled="state.running"
          class="rounded border px-2 py-1 font-medium disabled:opacity-50"
          :class="state.mode === mode ? 'border-primary bg-primary/10 text-primary' : 'border-border hover:bg-muted'"
          @click="state.mode = mode">
          {{ mode === 'quick' ? '快速检查' : '正式校验' }}
        </button>
        <span class="min-w-0 flex-1 text-[11px] leading-4 text-muted-foreground">
          {{ state.mode === 'quick' ? '不留档，每条规则最多展示 500 项' : '按项目规则包运行，留档供校审查询' }}
        </span>
      </div>

      <div class="rule-dropdowns">
        <label class="flex min-w-0 flex-col gap-1">
          <span class="text-muted-foreground">引擎</span>
          <select v-model="state.activeEngine" data-testid="rule-check-engine-select" aria-label="校验引擎">
            <option v-for="eng in ENGINE_OPTIONS" :key="eng" :value="eng">
              {{ engineOptionLabel(eng) }} ({{ engineCounts[eng] }})
            </option>
          </select>
        </label>
        <label class="flex min-w-0 flex-col gap-1">
          <span class="text-muted-foreground">专业</span>
          <select v-model="state.activeDiscipline" data-testid="rule-check-discipline-select" aria-label="校验专业">
            <option value="all">全专业 ({{ disciplineCounts.all ?? 0 }})</option>
            <option v-for="disc in RULE_CHECK_DISCIPLINES" :key="disc" :value="disc">
              {{ disc }} ({{ disciplineCounts[disc] ?? 0 }})
            </option>
          </select>
        </label>
      </div>

      <div class="rule-options" role="group" aria-label="校验引擎">
        <span class="options-label">引擎</span>
        <button v-for="eng in ENGINE_OPTIONS"
          :key="eng"
          type="button"
          class="inline-flex flex-auto items-center justify-center gap-1 whitespace-nowrap border-b-2 px-1 py-1"
          :aria-pressed="state.activeEngine === eng"
          :class="state.activeEngine === eng ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:bg-muted'"
          @click="state.activeEngine = eng">
          <span class="text-[11px] font-medium">{{ engineOptionLabel(eng) }}</span>
          <span class="tabular-nums">{{ engineCounts[eng] }}</span>
        </button>
      </div>

      <div class="rule-options" role="group" aria-label="校验专业">
        <span class="options-label">专业</span>
        <button type="button"
          :aria-pressed="state.activeDiscipline === 'all'"
          class="h-7 border px-2 text-xs"
          :class="
            state.activeDiscipline === 'all'
              ? 'border-primary bg-primary/10 font-medium text-primary'
              : 'border-border bg-background text-muted-foreground hover:bg-muted'
          "
          @click="state.activeDiscipline = 'all'">
          全专业 <span class="font-mono">{{ disciplineCounts.all ?? 0 }}</span>
        </button>
        <button v-for="disc in RULE_CHECK_DISCIPLINES"
          :key="disc"
          :aria-pressed="state.activeDiscipline === disc"
          type="button"
          class="h-7 border px-2 text-xs"
          :class="
            state.activeDiscipline === disc
              ? 'border-primary bg-primary/10 font-medium text-primary'
              : 'border-border bg-background text-muted-foreground hover:bg-muted'
          "
          @click="state.activeDiscipline = disc">
          {{ disc }} <span class="font-mono">{{ disciplineCounts[disc] ?? 0 }}</span>
        </button>
      </div>

      <!-- 精确复核：最小净距类规则按三维网格精算 -->
      <div v-if="showPreciseToggle" class="flex flex-wrap items-baseline justify-between gap-x-1">
        <label data-testid="rule-check-precise-toggle" class="flex min-h-7 cursor-pointer items-center gap-1">
          <input v-model="state.precise" type="checkbox" data-testid="rule-check-precise-input" class="h-3.5 w-3.5" />
          精确复核<span class="precise-explanation">（网格外表面距离）</span>
        </label>
        <details class="rule-precision">
          <summary class="cursor-pointer text-primary">说明</summary>
          <p class="pb-1 leading-5 text-muted-foreground">
            净距先按包围盒初筛，再用网格精算，耗时较长。缺网格时标明估算，无法确认的接头需复核。
          </p>
        </details>
      </div>

      <details v-if="showBranInput || showSiteZoneScopeInput || showScopeInput"
        class="scope-options"
        :open="scopeOpen"
        @toggle="scopeOpen = ($event.target as HTMLDetailsElement).open">
        <summary data-testid="rule-check-scope-toggle">
          <ChevronRight :size="14" aria-hidden="true" />
          校验范围
          <span v-if="hasScope" class="text-primary">已设置</span>
          <span v-else-if="state.activeEngine === 'all'">管道、区域与选集</span>
          <span v-else-if="showBranInput">管道编号</span>
          <span v-else-if="showScopeInput">选集构件编号</span>
          <span v-else>厂区或分区</span>
        </summary>
        <div v-if="showBranInput" class="rule-bran">
          <span class="text-muted-foreground">管道</span>
          <div class="bran-scope flex shrink-0 overflow-hidden border bg-white" data-testid="rule-check-bran-scope">
            <button v-for="opt in BRAN_SCOPE_OPTIONS"
              :key="opt.key"
              type="button"
              :data-testid="`rule-check-bran-scope-${opt.key}`"
              class="min-h-6 px-2 text-xs" :aria-pressed="state.branScope === opt.key"
              :class="
                state.branScope === opt.key
                  ? 'bg-primary/10 font-medium text-primary'
                  : 'text-muted-foreground hover:bg-muted'
              "
              @click="state.branScope = opt.key">
              {{ opt.label }}
            </button>
          </div>
          <input ref="branInputRef"
            v-model="state.branRefno"
            type="text"
            data-testid="rule-check-bran-input"
            :disabled="state.branScope === 'all'"
            aria-label="管道编号"
            :placeholder="state.branScope === 'all' ? '逐根检查，耗时较长' : '管道编号，如 8000_6'"
            class="h-7 min-w-0 flex-1 border border-input bg-white px-1.5 text-xs focus:border-primary focus:outline-none disabled:opacity-50" />
          <button type="button"
            class="h-7 shrink-0 border border-input bg-white px-1.5 text-xs hover:bg-muted disabled:opacity-50"
            title="读取所选构件编号"
            :disabled="state.branScope === 'all'"
            @click="handleFillBranFromSelection()">
            取选中
          </button>
        </div>

        <div v-if="showSiteZoneScopeInput" class="flex items-center gap-1.5">
          <label class="w-10 shrink-0 text-[11px] text-muted-foreground">范围</label>
          <input v-model="state.siteZoneScopeText"
            type="text"
            data-testid="rule-check-site-zone-scope-input"
            aria-label="厂区或分区（可选）" placeholder="厂区或分区编号" title="用于空间净距和全项目管道校验"
            class="h-7 min-w-0 flex-1 border border-input bg-white px-1.5 text-xs focus:border-primary focus:outline-none" />
          <button type="button"
            data-testid="rule-check-site-zone-scope-add-btn"
            class="h-7 shrink-0 border border-input bg-white px-1.5 text-xs hover:bg-muted"
            title="添加所选厂区或分区"
            @click="handleAppendSiteZoneScopeFromSelection()">
            +选中
          </button>
        </div>

        <div v-if="showScopeInput" class="flex items-center gap-1.5">
          <label class="w-10 shrink-0 text-[11px] text-muted-foreground">选集</label>
          <input v-model="state.attrScopeText"
            type="text"
            aria-label="选集构件编号（可选）" placeholder="多个构件编号用逗号分隔" title="可选，适用于通道、火灾及点选支架"
            class="h-7 min-w-0 flex-1 border border-input bg-white px-1.5 text-xs focus:border-primary focus:outline-none" />
          <button type="button"
            class="h-7 shrink-0 border border-input bg-white px-1.5 text-xs hover:bg-muted"
            title="按序追加当前三维选中构件"
            @click="handleAppendScopeFromSelection()">
            +选中
          </button>
        </div>
      </details>
    </div>

    <div v-if="settingsOpen && scopeOpen && showScopeInput && orderedInputs.length" class="break-all px-2.5 pb-1 text-[11px]" data-testid="rule-check-ordered">
      点选顺序 {{ orderedInputs.join(' → ') }}
    </div>

    <!-- 主视图切换 Tab -->
    <div class="rule-navigation" role="group" aria-label="校验视图">
      <button type="button"
        :aria-pressed="activeTab === 'catalog'" data-testid="rule-check-catalog-tab"
        :aria-label="'规则目录 ' + filteredCatalog.length"
        class="inline-flex items-center gap-1 border-b-2 py-1.5 text-[12px] font-medium transition-colors"
        :class="
          activeTab === 'catalog'
            ? 'border-primary text-primary'
            : 'border-transparent text-muted-foreground hover:text-foreground'
        "
        @click="activeTab = 'catalog'">
        规则目录
        <span class="rounded bg-muted px-1 font-mono text-[11px] tabular-nums text-foreground/70">{{ filteredCatalog.length }}</span>
      </button>
      <button type="button"
        :aria-pressed="activeTab === 'results'" data-testid="rule-check-results-tab"
        :aria-label="'校验结果 ' + displayedSummaryStats.totalReported"
        class="inline-flex items-center gap-1 border-b-2 py-1.5 text-[12px] font-medium transition-colors"
        :class="
          activeTab === 'results'
            ? 'border-primary text-primary'
            : 'border-transparent text-muted-foreground hover:text-foreground'
        "
        @click="activeTab = 'results'">
        校验结果
        <span class="rounded px-1 font-mono text-[11px]"
          :class="displayedSummaryStats.totalReported > 0 ? 'bg-red-50 text-red-700' : 'bg-muted text-foreground/70'">
          {{ displayedSummaryStats.totalReported }}
        </span>
      </button>
      <button type="button" data-testid="rule-check-history-tab" :aria-pressed="activeTab === 'history'"
        class="border-b-2 py-1.5 text-xs font-medium"
        :class="activeTab === 'history' ? 'border-primary text-primary' : 'border-transparent text-muted-foreground'"
        @click="openHistory">
        正式历史
      </button>
    </div>

    <!-- 运行出错（单个引擎失败另在结果区逐条说明） -->
    <div v-if="runErrorBanner"
      role="alert" data-testid="rule-check-run-error"
      class="flex items-start gap-1.5 border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-[11px] text-destructive"
      :title="runErrorBanner">
      <CircleX class="mt-px h-3.5 w-3.5 shrink-0" />
      <span class="min-w-0">{{ runErrorBanner }}</span>
    </div>

    <!-- Tab 1: 规则目录（按专业分组，运行后每条显示本次结果） -->
    <div v-if="activeTab === 'catalog'" class="flex min-h-64 flex-1 flex-col overflow-y-auto text-xs">
      <div class="catalog-tools space-y-1.5 border-b border-border px-3 py-1.5">
        <div class="flex items-center gap-1.5">
          <div class="relative min-w-0 flex-1">
            <Search class="pointer-events-none absolute left-2 top-1.5 h-3.5 w-3.5 text-muted-foreground" />
            <input v-model="state.searchKeyword"
              type="text"
              data-testid="rule-check-catalog-search"
              aria-label="搜索规则" placeholder="搜编号、标题、要求或工单号"
              class="h-7 w-full border border-border bg-background py-1 pl-7 pr-2 text-[11px] focus:border-primary focus:outline-none" />
          </div>
          <button v-if="hasRunOutcome"
            type="button"
            data-testid="rule-check-catalog-only-hit"
            class="shrink-0 rounded border px-1.5 py-0.5 text-[11px] transition-colors"
            :class="
              catalogOnlyHit
                ? 'border-primary bg-primary/10 font-medium text-primary'
                : 'border-border bg-background text-muted-foreground hover:bg-muted'
            "
            :aria-pressed="catalogOnlyHit"
            @click="catalogOnlyHit = !catalogOnlyHit">
            只看有检出
          </button>
        </div>
        <div class="selection-summary">
          <span data-testid="rule-check-selection-hint" role="status"
            :class="state.selectedRuleIds.length > 0 ? 'text-primary' : 'text-muted-foreground'">
            {{ selectionHint }}
          </span>
          <button type="button"
            data-testid="rule-check-catalog-select-all"
            title="勾选当前目录中的全部规则"
            class="text-primary hover:underline"
            @click="selectAllFiltered(catalogRows.map((r) => r.id))">
            全选
          </button>
          <button type="button" class="text-muted-foreground hover:underline" title="清空已勾选的规则" :disabled="!state.selectedRuleIds.length" @click="clearRuleSelection()">清空</button>
        </div>
      </div>

      <div v-if="state.catalogWarnings.length > 0 && !catalogUnavailable"
        data-testid="rule-check-catalog-warnings"
        class="space-y-0.5 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1 text-[11px] text-amber-800 dark:text-amber-300">
        <div v-for="(w, i) in state.catalogWarnings" :key="i" class="flex items-start gap-1">
          <TriangleAlert class="mt-0.5 h-3 w-3 shrink-0" />
          <span class="min-w-0">{{ ruleCatalogWarning(w) }}</span>
        </div>
      </div>

      <div class="min-h-40 flex-1 overflow-y-auto">
        <div v-if="state.catalogLoading" role="status" data-testid="rule-check-catalog-loading" class="space-y-3 px-3 py-3" aria-busy="true">
          <div v-for="n in 4" :key="n" class="flex animate-pulse items-start gap-2">
            <span class="h-3.5 w-3.5 shrink-0 rounded bg-muted" />
            <span class="flex-1 space-y-1.5">
              <span class="block h-2 w-20 rounded bg-muted" />
              <span class="block h-2 w-48 rounded bg-muted/70" />
            </span>
          </div>
          <div class="text-center text-[11px] text-muted-foreground">正在加载规则目录…</div>
        </div>
        <div v-else-if="catalogUnavailable"
          data-testid="rule-check-catalog-error" role="alert"
          class="flex flex-col items-center gap-1.5 px-6 py-8 text-center">
          <span class="flex items-center justify-center">
            <PlugZap class="h-5 w-5 text-destructive" />
          </span>
          <div class="text-[13px] font-semibold text-foreground">规则目录加载失败</div>
          <div class="text-[11px] text-muted-foreground">{{ describeRuleCheckError(catalogUnavailable) }}，请稍后重试</div>
          <div class="flex items-center gap-1.5 pt-1">
            <button type="button"
              data-testid="rule-check-catalog-retry"
              class="inline-flex items-center gap-1 rounded bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground hover:opacity-90"
              @click="loadCatalogs()">
              <RotateCcw class="h-3 w-3" />
              重试
            </button>
            <button type="button"
              class="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-0.5 text-[11px] hover:bg-muted"
              @click="copyCatalogError()">
              <Copy class="h-3 w-3" />
              {{ catalogErrorCopied ? '已复制' : '复制错误信息' }}
            </button>
          </div>
          <p v-if="catalogCopyFailed" role="status" class="text-xs text-amber-800">复制失败，请检查剪贴板权限。</p>
        </div>
        <div v-else-if="catalogSections.length === 0" class="inspection-empty" role="status">
          <p>{{ catalogOnlyHit ? '当前范围没有检出或失败的规则' : '没有匹配的规则' }}</p>
          <button v-if="catalogOnlyHit || state.searchKeyword" type="button" class="inspection-action mt-1"
            @click="state.searchKeyword = ''; catalogOnlyHit = false">
            清除目录筛选
          </button>
          <p v-else>请调整校验引擎或专业。</p>
        </div>
        <section v-for="section in catalogSections"
          :key="section.discipline"
          data-testid="rule-check-catalog-section">
          <div class="rule-section sticky top-0 z-[1] flex items-center gap-1.5 border-b border-border bg-muted px-3 py-1">
            <button type="button"
              data-testid="rule-check-catalog-section-select"
              role="checkbox"
              :aria-checked="sectionSelectState(section) === 'some' ? 'mixed' : sectionSelectState(section) === 'all'"
              class="shrink-0"
              :title="sectionSelectState(section) === 'all' ? `取消勾选${section.discipline}全部规则` : `勾选${section.discipline}全部规则`"
              @click="toggleSectionSelection(section)">
              <component :is="sectionSelectState(section) === 'all' ? CheckSquare : sectionSelectState(section) === 'some' ? SquareMinus : Square"
                class="h-3.5 w-3.5"
                :class="sectionSelectState(section) === 'none' ? 'text-muted-foreground' : 'text-primary'" />
            </button>
            <button type="button"
              data-testid="rule-check-catalog-section-toggle"
              class="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              :aria-expanded="!collapsedSections.includes(section.discipline)"
              @click="toggleSection(section.discipline)">
              <span class="text-[11px] font-semibold text-foreground">{{ section.discipline }}</span>
              <span class="truncate text-[11px] text-muted-foreground">
                {{ section.rows.length }} 条<template v-if="section.selected > 0"> · 已选 {{ section.selected }}</template><template v-if="hasRunOutcome && section.hits > 0"> · {{ section.hits }} 条有检出</template>
              </span>
              <span class="flex-1" />
              <component :is="collapsedSections.includes(section.discipline) ? ChevronRight : ChevronDown"
                class="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" />
            </button>
          </div>
          <template v-if="!collapsedSections.includes(section.discipline)">
            <div v-for="row in section.rows"
              :key="`${row.engine}:${row.id}`"
              data-testid="rule-check-catalog-row"
              role="checkbox"
              tabindex="0"
              :aria-checked="state.selectedRuleIds.includes(row.id)"
              class="catalog-row flex cursor-pointer items-start gap-2 border-b px-2.5 py-2"
              :class="state.selectedRuleIds.includes(row.id) ? 'bg-primary/5' : 'hover:bg-muted/50'"
              @keydown.space.prevent="toggleRuleSelection(row.id)"
              @keydown.enter.prevent="toggleRuleSelection(row.id)"
              @click="toggleRuleSelection(row.id)">
              <component :is="state.selectedRuleIds.includes(row.id) ? CheckSquare : Square"
                class="mt-0.5 h-3.5 w-3.5 shrink-0"
                :class="state.selectedRuleIds.includes(row.id) ? 'text-primary' : 'text-muted-foreground'" />
              <div class="catalog-content min-w-0 flex-1">
                <div class="catalog-meta flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-muted-foreground">
                  <span class="font-mono">{{ row.id }}</span>
                  <span class="text-xs text-muted-foreground">
                    {{ RULE_CHECK_ENGINE_LABELS[row.engine] }}
                  </span>
                  <span class="font-mono text-[11px] text-muted-foreground">#{{ row.issue }}</span>
                  <span v-if="row.relation"
                    data-testid="rule-check-catalog-relation"
                    :title="row.relation.note"
                    class="rounded border border-slate-200 bg-slate-50 px-1 font-mono text-[10px] text-slate-700">
                    {{ row.relation.kind === 'exact' ? `≡ ${row.relation.peerId}` : `≈ ${row.relation.peerId}` }}
                  </span>
                  <span class="flex-1" />
                  <span v-if="hasRunOutcome"
                    data-testid="rule-check-catalog-result"
                    :data-outcome="ruleOutcome(row).kind"
                    class="inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-px text-[11px] tabular-nums"
                    :class="outcomeClass(ruleOutcome(row).kind)">
                    <span v-if="ruleOutcome(row).kind === 'hit'" class="h-1.5 w-1.5 rounded-full bg-red-600" aria-hidden="true" />
                    <Check v-else-if="ruleOutcome(row).kind === 'pass'" class="h-3 w-3" aria-hidden="true" />
                    {{ outcomeLabel(ruleOutcome(row)) }}
                  </span>
                </div>
                <div class="catalog-title text-sm font-medium">{{ row.title }}</div>
                <div class="catalog-requirement text-xs leading-5 text-muted-foreground">{{ ruleOutcomes.get(`${row.engine}:${row.id}`)?.requirement || row.requirement }}</div>
                <span v-if="ruleOutcomes.has(`${row.engine}:${row.id}`)" class="text-[11px] text-muted-foreground">
                  {{ coverageText(ruleOutcomes.get(`${row.engine}:${row.id}`)!) }}
                </span>
              </div>
            </div>
          </template>
        </section>
      </div>
    </div>
    <div v-else-if="activeTab === 'history'" class="history-list min-h-44 flex-1 overflow-y-auto text-xs" data-testid="rule-check-history">
      <div class="flex items-center gap-2 border-b px-3 py-2">
        <span class="flex-1">正式批次 · {{ state.formalHistoryTotal }} 次</span>
        <button type="button" class="inspection-action" :disabled="state.historyLoading" @click="loadHistory()">
          <RefreshCw :size="13" aria-hidden="true" />刷新
        </button>
      </div>
      <p v-if="state.historyError" role="alert" class="p-3 text-red-700">{{ describeRuleCheckError(state.historyError) }}</p>
      <p v-else-if="!state.formalHistory.length && !state.historyLoading" class="inspection-empty">暂无正式校验记录。选择「正式校验」并完成一次运行后，可在这里回查。</p>
      <button v-for="run in state.formalHistory" :key="run.run_id" type="button"
        :disabled="state.running" :data-testid="`rule-check-history-${run.run_id}`"
        class="history-item" @click="openStoredRun(run.run_id)">
        <span class="flex justify-between gap-2 font-medium">
          <span>{{ new Date(run.created_at).toLocaleString('zh-CN') }}</span>
          <span class="history-state" :data-status="run.status">{{ runStatusLabels[run.status] }}</span>
        </span>
        <span class="block break-all font-mono text-[11px] text-muted-foreground">{{ run.run_id }} · {{ run.project }} / {{ run.mdb }} / {{ run.namespace }}</span>
        <span class="mt-1 block">{{ run.summary.rules_run }} 条规则 · {{ run.summary.total_findings }} 项 · {{ run.summary.rule_results?.length && run.summary.verdict ? verdictLabels[run.summary.verdict] : '历史覆盖未知' }}{{ run.durable ? '' : ' · 临时存储' }}</span>
      </button>
      <p v-if="state.historyLoading" role="status" class="p-3 text-muted-foreground">正在读取正式批次…</p>
      <button v-else-if="state.formalHistoryTotal > state.formalHistory.length" class="w-full py-2 text-primary" type="button"
        @click="loadHistory(true)">
        加载更多批次
      </button>
    </div>
    <!-- Tab 2: 校验结果与三维高亮定位 -->
    <div v-else class="flex min-h-64 flex-1 flex-col overflow-y-auto text-xs">
      <!-- 运行中：分引擎进度（固定在顶部） -->
      <div v-if="state.running && state.resultMode === 'formal'" role="status" data-testid="rule-check-progress" class="flex items-center gap-2 border-b px-3 py-2">
        <LoaderCircle class="h-3.5 w-3.5 animate-spin text-primary" />
        <span>{{ !state.formalRun ? '正在提交或恢复正式批次' : activeRun(state.formalRun) ? runStatusLabels[state.formalRun.status] : '正在读取批次明细' }}</span>
        <span class="truncate font-mono text-muted-foreground">{{ state.formalRun?.run_id }}</span>
      </div>
      <div v-else-if="state.running && hasEngineRuns" role="status" data-testid="rule-check-progress" class="space-y-1.5 border-b border-border px-3 py-2">
        <div class="flex items-center gap-1.5">
          <LoaderCircle class="h-3.5 w-3.5 animate-spin text-primary" aria-hidden="true" />
          <span class="text-[13px] font-semibold">正在校验</span>
          <span class="font-mono text-[11px] tabular-nums text-muted-foreground">{{ engineRunsDone }} / {{ state.engineRuns.length }} 完成</span>
          <span class="flex-1" />
          <span class="text-xs text-muted-foreground">分批显示结果</span>
        </div>
        <div class="flex gap-0.5" aria-hidden="true">
          <span v-for="run in state.engineRuns"
            :key="run.engine"
            class="h-1 flex-1 rounded-full"
            :class="engineRunBarClass(run)" />
        </div>
        <div v-for="run in state.engineRuns"
          :key="run.engine"
          :data-testid="`rule-check-engine-run-${run.engine}`"
          :data-status="run.status"
          class="flex items-center gap-1.5">
          <component :is="engineRunIcon(run)" class="h-3.5 w-3.5 shrink-0" :class="engineRunIconClass(run)" aria-hidden="true" />
          <span class="w-[78px] shrink-0 truncate text-[12px] font-medium">{{ run.label }}</span>
          <span class="min-w-0 flex-1 truncate text-[11px]"
            :class="run.status === 'failed' ? 'text-red-700' : 'text-muted-foreground'"
            :title="engineRunText(run)">{{ engineRunText(run) }}</span>
          <button v-if="run.status === 'failed'"
            type="button"
            :data-testid="`rule-check-engine-retry-${run.engine}`"
            class="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-border px-2 text-[11px] hover:bg-muted"
            @click="retryEngine(run.engine)">
            <RotateCcw class="h-3 w-3" aria-hidden="true" />
            重试
          </button>
          <span v-else class="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">{{ engineRunTime(run) }}</span>
        </div>
      </div>

      <!-- 概览与列表一起滚动，只有工具条吸顶 -->
      <div ref="listRef"
        data-testid="rule-check-result-list" role="region" aria-label="校验结果列表，方向键切换，空格展开详情，回车定位"
        tabindex="0"
        class="relative min-h-40 flex-1 overflow-y-auto focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/40"
        @keydown="handleListKeydown">
        <!-- 引擎失败：写清原因，在这里重试 -->
        <div v-for="run in failedRuns"
          :key="`fail-${run.engine}`"
          data-testid="rule-check-engine-failure" role="alert"
          class="border-b border-red-200 bg-red-50 px-3 py-2">
          <div class="flex items-center gap-1.5">
            <CircleX class="h-3.5 w-3.5 shrink-0 text-red-700" aria-hidden="true" />
            <span class="text-[12px] font-semibold text-red-700">{{ run.label }} 没有跑完</span>
            <span class="flex-1" />
            <button type="button"
              :data-testid="`rule-check-engine-failure-retry-${run.engine}`"
              class="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-red-300 bg-background px-2 text-[11px] font-medium text-red-700 hover:bg-red-100"
              @click="retryEngine(run.engine)">
              <RotateCcw class="h-3 w-3" aria-hidden="true" />
              重试
            </button>
          </div>
          <p class="mt-0.5 text-[12px] leading-snug text-red-900">
            {{ describeRuleCheckError(run.error ?? '') }}{{ state.engineRuns.length > failedRuns.length ? `；其余 ${state.engineRuns.length - failedRuns.length} 个引擎的结果照常显示` : '' }}。
          </p>
          <details class="mt-0.5 text-[11px] text-red-900/80">
            <summary class="cursor-pointer select-none">技术细节</summary>
            <div class="break-all font-mono">{{ run.error }}</div>
          </details>
        </div>

        <!-- 索引树未就绪醒目提示 -->
        <div v-if="treeWarning"
          data-testid="rule-check-tree-state-warning"
          class="flex items-start gap-1.5 border-b border-amber-300 bg-amber-100/80 px-3 py-1.5 text-[11px] text-amber-950">
          <TriangleAlert class="mt-px h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
          <span class="min-w-0">
            {{ treeWarning }}，结果可能不完整
          </span>
        </div>

        <!-- 提示默认折叠 -->
        <div v-if="state.runWarnings.length > 0" class="border-b border-amber-200 bg-amber-50 text-amber-900">
          <button type="button"
            data-testid="rule-check-warnings-toggle"
            class="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-[12px]"
            :aria-expanded="warningsOpen"
            @click="warningsOpen = !warningsOpen">
            <TriangleAlert class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span class="shrink-0 font-semibold">{{ state.runWarnings.length }} 条提示</span>
            <span v-if="!warningsOpen" class="min-w-0 flex-1 truncate text-[11px] text-amber-900/80">{{ describeRuleCheckError(state.runWarnings[0] ?? '') }}</span>
            <span v-else class="flex-1" />
            <component :is="warningsOpen ? ChevronUp : ChevronDown" class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          </button>
          <ul v-if="warningsOpen" data-testid="rule-check-warnings-list" class="space-y-0.5 px-3 pb-2 text-[12px]">
            <li v-for="(w, i) in state.runWarnings" :key="i" class="flex gap-1">
              <span aria-hidden="true">·</span>
              <span class="min-w-0">{{ describeRuleCheckError(w) }}</span>
            </li>
          </ul>
        </div>

        <!-- 本次结果概览 -->
        <div v-if="state.batches.length > 0 || hasEngineRuns"
          data-testid="rule-check-overview"
          class="run-overview">
          <div class="run-caption">
            <span class="shrink-0 text-[13px] font-semibold">{{ state.resultMode === 'formal' ? '正式校验' : '快速检查' }}</span>
            <span data-testid="rule-check-status" role="status" class="result-status" :data-status="resultStatus"
              :class="{ 'text-amber-800': resultStatus === 'degraded' }">{{ runStatusLabels[resultStatus] }}</span>
            <span v-if="state.running" class="truncate text-[11px] text-muted-foreground">正在汇总…</span>
            <span v-else
              data-testid="rule-check-run-meta"
              class="rule-run-meta text-xs tabular-nums text-muted-foreground"
              :title="engineTimingsTitle">
              {{ lastRunTime }} · 共运行 {{ summaryStats.rulesRun }} 条<template v-if="summaryStats.rulesRun > displayedSummaryStats.rulesRun">（已折叠 {{ summaryStats.rulesRun - displayedSummaryStats.rulesRun }} 条重复）</template> · <span class="whitespace-nowrap">用时 {{ formatRuleCheckDuration(state.runElapsedMs) }}</span>
            </span>
            <template v-if="hasEngineRuns">
              <div class="snapshot-actions" role="group" aria-label="导出当前视图快照">
                <span class="text-muted-foreground">快照</span>
                <button type="button"
                  data-testid="rule-check-export-csv-btn"
                  class="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-border bg-background px-2 text-[11px] hover:bg-muted"
                  title="导出当前视图快照（CSV）"
                  @click="handleExportCsv()">
                  <Download class="h-3 w-3" aria-hidden="true" />
                  CSV
                </button>
                <button type="button"
                  data-testid="rule-check-export-json-btn"
                  class="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-border bg-background px-2 text-[11px] hover:bg-muted"
                  title="导出当前视图快照（JSON）"
                  @click="handleExportJson()">
                  <FileJson class="h-3 w-3" aria-hidden="true" />
                  JSON
                </button>
              </div>
            </template>
          </div>

          <div v-if="state.results.length && (state.formalRun || truncatedResults.length || summaryStats.warnings)"
            data-testid="rule-check-total-severity" class="break-words text-[11px] text-muted-foreground">
            本批检出 {{ summaryStats.totalReported }} 项
            <template v-if="summaryStats.violations + summaryStats.warnings + summaryStats.reminders + summaryStats.semiAuto === summaryStats.totalReported">
              · 违规 {{ summaryStats.violations }} · 警告 {{ summaryStats.warnings }} · 提醒 {{ summaryStats.reminders }} · 半自动 {{ summaryStats.semiAuto }}
            </template>
          </div>
          <div v-if="state.formalRun" data-testid="rule-check-formal-batch" class="space-y-1 rounded bg-muted/50 p-2">
            <div class="break-all font-mono text-xs">{{ state.formalRun.run_id }} · {{ state.formalRun.project }} / {{ state.formalRun.mdb }} / {{ state.formalRun.namespace }}</div>
            <div class="text-[11px]">{{ state.formalRun.durable ? '持久存储' : '临时存储，不能用于校审' }} · {{ state.formalRun.summary.rule_results?.length && state.formalRun.summary.verdict ? verdictLabels[state.formalRun.summary.verdict] : '历史覆盖未知' }}</div>
            <div v-if="canDownloadReport" class="flex flex-wrap items-center gap-2">
              <span>全量明细（不受筛选影响）</span>
              <iframe name="rule-report-file" title="正式报告下载" hidden />
              <a v-for="format in (['json', 'csv'] as const)" :key="format"
                :data-testid="`rule-check-report-${format}`" :href="ruleCheckReportUrl(state.formalRun, format)"
                :download="`rule-check-${state.formalRun.run_id}.${format}`" target="rule-report-file"
                class="rounded border bg-background px-2 py-1 text-primary">{{ format.toUpperCase() }}</a>
            </div>
            <span v-else-if="!state.running" class="text-amber-800">仅支持状态快照。未完成或历史截断的批次需重新校验。</span>
            <button v-if="!state.running && !activeRun(state.formalRun) && state.request" class="text-primary" type="button"
              data-testid="rule-check-rerun" @click="rerunStored">
              按原范围重新校验（当前规则包）
            </button>
            <div v-if="state.detailsLoaded && (state.detailPage.total > state.detailPage.count || state.formalRun.summary.pending_count)"
              class="flex flex-wrap items-center gap-2 border-t pt-1" data-testid="rule-check-pager">
              <span>当前页 {{ state.detailPage.count ? state.detailPage.offset + 1 : 0 }}–{{ pageEnd }} / {{ state.detailPage.total }}，筛选仅作用于本页</span>
              <button type="button" class="text-primary disabled:opacity-40" :disabled="state.loadingPage || !state.detailPage.offset"
                @click="turnPage(Math.max(0, state.detailPage.offset - state.detailPage.limit))">
                上一页
              </button>
              <button type="button" class="text-primary disabled:opacity-40" :disabled="state.loadingPage || pageEnd >= state.detailPage.total"
                @click="turnPage(pageEnd)">
                下一页
              </button>
              <button v-if="state.formalRun.summary.pending_count" type="button" class="text-primary" :disabled="state.loadingPage"
                @click="turnPage(0, !state.detailPage.pendingOnly)">
                {{ state.detailPage.pendingOnly ? '查看全部类型' : '仅看待复核' }}
              </button>
            </div>
          </div>
          <div v-if="supportResult" class="break-all rounded bg-muted/50 p-1.5 text-[11px]" data-testid="rule-check-support-summary">
            <template v-if="ruleVerdict(supportResult) === 'manual_required'">
              支吊架间距需按顺序点选。
              <button type="button" class="text-primary" :disabled="state.running" @click="prepareSupportCheck">单独检查支吊架</button>
            </template>
            <template v-else>
              支吊架顺序 {{ state.request?.attr_refnos?.join(' → ') }} · {{ coverageText(supportResult) }}
            </template>
          </div>
          <div v-if="state.batches.some((b) => b.legacy)" data-testid="rule-check-legacy" class="rounded bg-amber-50 p-1.5 text-amber-900">
            {{ state.resultMode === 'quick' ? '旧版内置规则 · ' : '' }}历史覆盖未知，不能据此判为通过。
          </div>
          <div v-if="coverageSummary.mixedPacks" role="alert" class="rounded bg-amber-50 p-1.5 text-amber-900">
            各引擎规则包版本不一致，请重新执行整批校验。
          </div>
          <div v-else-if="!state.results.length && state.batches[0]?.rulePackRevision !== undefined"
            data-testid="rule-check-pack" class="break-all text-xs text-muted-foreground">
            规则包 v{{ state.batches[0]?.rulePackRevision }} · {{ state.batches[0]?.rulePackChecksum?.slice(0, 12) }}
          </div>
          <details v-if="state.results.length" data-testid="rule-check-coverage" class="run-coverage">
            <summary class="cursor-pointer text-xs">
              覆盖详情 · 通过 {{ coverageSummary.passed.length }} · 不完整 {{ coverageSummary.incomplete.length }}
              <span v-if="coverageSummary.pending.length" class="text-amber-800"> · {{ coverageSummary.pending.length }} 对待复核</span>
            </summary>
            <div v-if="!coverageSummary.mixedPacks && state.batches[0]?.rulePackRevision !== undefined"
              data-testid="rule-check-pack" class="break-all text-xs text-muted-foreground" :title="state.batches[0]?.rulePackChecksum">
              规则包 v{{ state.batches[0]?.rulePackRevision }} · {{ state.batches[0]?.rulePackChecksum?.slice(0, 12) }}
            </div>
            <div v-for="row in state.results" :key="row.engine + row.id" class="mt-1 border-t pt-1 text-[11px]">
              <span class="font-mono font-semibold">{{ row.id }}</span> {{ row.title }}
              <div :class="hasCoverageGap(row) ? 'text-amber-800' : 'text-muted-foreground'">{{ coverageText(row) }}</div>
            </div>
          </details>
          <details v-if="coverageSummary.pending.length" data-testid="rule-check-pending" class="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-amber-900">
            <summary class="cursor-pointer">待复核 {{ coverageSummary.pending.length }} 对（未计入违规或精算剔除）</summary>
            <button v-for="(p, index) in coverageSummary.pending.slice(0, pendingLimit)" :key="index" type="button"
              class="flex w-full flex-wrap items-center gap-1 border-t border-amber-200 py-1 text-left hover:underline"
              @click="focusRefnos([p.source_refno, p.target_refno])">
              <Crosshair class="h-3 w-3" /> {{ p.ruleId }} · {{ p.source_refno }} ↔ {{ p.target_refno }}
              <span v-if="p.measured_mm != null">估算 {{ p.measured_mm.toFixed(1) }} mm</span>
              {{ reasonLabel(p.reason) }}
            </button>
            <button v-if="pendingLimit < coverageSummary.pending.length" type="button" @click="pendingLimit += 50">显示更多待复核项</button>
          </details>
          <div v-if="state.results.length > 0 || !state.running" class="severity-line flex flex-wrap items-center gap-x-1">
            <div v-if="state.results.length > 0" class="rule-severities contents" role="group" aria-label="按严重度筛选">
              <button v-for="chip in SEVERITY_CHIPS.filter((item) => item.key !== 'warning' || resultSeverityCounts.warning > 0)"
                :key="chip.key"
                type="button"
                :data-testid="`rule-check-result-filter-${chip.key}`"
                class="inline-flex h-7 items-center gap-1 border-b-2 px-1 text-xs"
                :class="
                  resultSeverityFilter === chip.key
                    ? 'border-primary font-medium text-primary'
                    : 'border-transparent text-foreground/80 hover:bg-muted'
                "
                :aria-pressed="resultSeverityFilter === chip.key"
                @click="toggleSeverityCell(chip.key)">
                <span class="h-1.5 w-1.5 shrink-0 rounded-full" :class="chip.dot" aria-hidden="true" />
                {{ chip.label }}
                <span class="font-mono tabular-nums"
                  :class="resultSeverityCounts[chip.key] > 0 ? 'font-semibold text-foreground' : 'text-muted-foreground'">
                  {{ resultSeverityCounts[chip.key] }}
                </span>
              </button>
              <template v-if="resultSeverityCounts.firezone > 0 || resultSeverityFilter === 'firezone'">
                <button type="button"
                  data-testid="rule-check-result-filter-firezone"
                  class="inline-flex h-7 items-center gap-1 border-b-2 px-1 text-xs"
                  :class="
                    resultSeverityFilter === 'firezone'
                      ? 'border-primary font-medium text-primary'
                      : 'border-transparent text-foreground/80 hover:bg-muted'
                  "
                  :aria-pressed="resultSeverityFilter === 'firezone'"
                  title="火灾分区标注也计在左侧的严重度里"
                  @click="toggleSeverityCell('firezone')">
                  其中火灾分区
                  <span class="font-mono font-semibold tabular-nums">{{ resultSeverityCounts.firezone }}</span>
                </button>
              </template>
            </div>
            <button v-if="!state.running" type="button"
              data-testid="rule-check-clear-results-btn"
              class="ml-auto h-7 shrink-0 text-xs hover:underline"
              :class="clearArmed ? 'font-medium text-red-700' : 'text-muted-foreground hover:text-foreground'"
              @click="handleClearClick()">
              {{ clearArmed ? '再点一次清空本次结果' : '清空结果' }}
            </button>
          </div>

          <div v-if="preciseSummary"
            data-testid="rule-check-precise-summary"
            class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12px]"
            :class="preciseSummary.status === 'failed' ? 'rounded-md bg-amber-50 px-2 py-1 text-amber-900' : ''"
            :title="`可精算规则 ${preciseSummary.refinableRules} 条`">
            <template v-if="preciseSummary.status === 'failed'">
              <TriangleAlert class="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
              <span class="font-semibold text-amber-900">精确复核未生效</span>
              <span class="text-[11px] text-amber-800">均为包围盒估算，超限或复核失败的原因见运行提示。</span>
            </template>
            <template v-else>
              <Ruler class="h-3.5 w-3.5" :class="preciseSummary.status === 'partial' ? 'text-amber-700' : 'text-emerald-700'" aria-hidden="true" />
              <span class="font-semibold" :class="preciseSummary.status === 'partial' ? 'text-amber-800' : 'text-emerald-800'">
                {{ preciseSummary.status === 'partial' ? '精确复核（部分精算）' : '精确复核' }}
              </span>
              <span class="font-mono tabular-nums text-foreground/80">估算 {{ preciseSummary.aabbFindings }}</span>
              <ArrowRight class="h-3 w-3 text-muted-foreground" aria-hidden="true" />
              <span class="font-mono tabular-nums">已精算 {{ preciseSummary.exact }} 对</span>
              <span v-if="preciseSummary.exact >= preciseSummary.cleared && !state.batches.some((b) => b.legacy)" class="font-mono tabular-nums text-emerald-800">精算剔除 {{ preciseSummary.cleared }}</span>
              <template v-if="preciseSummary.dedupMerged > 0">
                <span class="text-muted-foreground" aria-hidden="true">·</span>
                <span class="font-mono tabular-nums text-foreground/80">合并 {{ preciseSummary.dedupMerged }}</span>
              </template>
              <ArrowRight class="h-3 w-3 text-muted-foreground" aria-hidden="true" />
              <span class="font-mono font-semibold tabular-nums">保留 {{ preciseSummary.kept }}</span>
              <span v-if="preciseSummary.capped > 0" class="text-[11px] font-medium text-amber-800">
                · 超限未算 {{ preciseSummary.capped }} 对
              </span>
              <span class="text-[11px]" :class="preciseSummary.unavailable > 0 ? 'text-amber-800' : 'text-muted-foreground'">
                · 缺网格 {{ preciseSummary.unavailable }} 对
              </span>
            </template>
          </div>

          <div v-if="spatialScopeApplied.length > 0"
            data-testid="rule-check-spatial-scope"
            class="flex flex-wrap items-center gap-x-1.5 text-[11px] text-muted-foreground">
            <span class="font-medium text-foreground/80">空间范围</span>
            <span class="font-mono">{{ spatialScopeApplied.join(', ') }}</span>
          </div>

          <div v-if="branAllSummary" data-testid="rule-check-bran-all-summary" class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12px]">
            <GitBranch class="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            <span class="font-medium text-foreground/80">
              {{ branAllSummary.scopeApplied && branAllSummary.scopeApplied.length > 0 ? '范围内管道' : '全项目管道' }}
            </span>
            <span class="font-mono tabular-nums">已检 {{ branAllSummary.bransChecked }} / {{ branAllSummary.bransTotal }} 根</span>
            <span v-if="branAllSummary.bransSkipped > 0" class="text-[11px] text-muted-foreground">
              · 不适用 {{ branAllSummary.bransSkipped }} 根
            </span>
            <span v-if="branAllSummary.bransMissingDb > 0" class="text-[11px] text-amber-800">
              · 缺依赖库 {{ branAllSummary.bransMissingDb }} 根
            </span>
            <span class="flex-1" />
            <span class="text-[11px]" :class="branAllSummary.bransFailed > 0 ? 'text-amber-800' : 'text-muted-foreground'">
              读取失败 {{ branAllSummary.bransFailed }} 根
            </span>
          </div>

          <div v-if="roomZeroNotice"
            data-testid="rule-check-room-diagnostics"
            class="text-[11px] leading-snug text-muted-foreground">
            {{ roomZeroNotice }}
          </div>

          <div v-if="cancelledRuns.length > 0" class="text-[11px] text-amber-800">
            已取消 {{ cancelledRuns.map((r) => r.label).join('、') }}，结果不完整。
          </div>

          <div v-if="truncatedNotice"
            data-testid="rule-check-truncated-notice"
            class="flex items-start gap-1.5 rounded-md bg-amber-50 px-2 py-1 text-[11px] leading-snug text-amber-900">
            <TriangleAlert class="mt-px h-3 w-3 shrink-0" aria-hidden="true" />
            <span class="min-w-0">{{ truncatedNotice }}</span>
          </div>
        </div>

        <!-- 结果工具条（吸顶）：搜索 + 筛选托盘 + 视图切换 + 三维着色 -->
        <div v-if="activeBaseViolations.length > 0"
          data-testid="rule-check-result-toolbar"
          class="rule-result-tools z-10 space-y-1.5 border-y bg-white px-2.5 py-1.5">
          <div class="flex flex-wrap items-center gap-1.5">
            <div class="rule-result-search relative min-w-0 flex-auto basis-20">
              <Search class="pointer-events-none absolute left-2 top-1.5 h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
              <input v-model="resultKeyword"
                type="text"
                data-testid="rule-check-result-search"
                placeholder="搜索结果"
                aria-label="筛选结果"
                class="h-7 w-full rounded border border-border bg-background pl-7 pr-2 text-[12px] focus:border-primary focus:outline-none" />
            </div>
            <button type="button"
              data-testid="rule-check-filter-toggle"
              title="筛选结果"
              :aria-label="trayFilterCount ? `筛选结果，已选 ${trayFilterCount} 项` : '筛选结果'"
              class="rule-filter-button inline-flex h-7 shrink-0 items-center gap-1 rounded border px-2 text-[12px] transition-colors"
              :class="
                filterTrayOpen
                  ? 'border-primary/40 bg-primary/10 text-primary'
                  : 'border-border bg-background text-foreground/80 hover:bg-muted'
              "
              :aria-expanded="filterTrayOpen"
              @click="filterTrayOpen = !filterTrayOpen">
              <ListFilter class="h-3.5 w-3.5" aria-hidden="true" />
              <span class="rule-filter-label">筛选</span>
              <span v-if="trayFilterCount > 0" class="rounded-full bg-primary px-1.5 font-mono text-[11px] leading-4 text-primary-foreground">{{ trayFilterCount }}</span>
            </button>
            <div class="flex h-7 shrink-0 items-center rounded border border-border bg-muted/40 p-px" role="group" aria-label="列表视图">
              <button type="button"
                data-testid="rule-check-flat-view-btn"
                title="平铺列表"
                aria-label="平铺列表"
                class="inline-flex h-full w-7 items-center justify-center rounded-sm"
                :class="!groupByRule ? 'bg-brand-subtle text-primary' : 'text-muted-foreground hover:text-foreground'"
                :aria-pressed="!groupByRule"
                @click="groupByRule = false">
                <List class="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button type="button"
                data-testid="rule-check-group-toggle-btn"
                title="按规则分组"
                aria-label="按规则分组"
                class="inline-flex h-full w-7 items-center justify-center rounded-sm"
                :class="groupByRule ? 'bg-brand-subtle text-primary' : 'text-muted-foreground hover:text-foreground'"
                :aria-pressed="groupByRule"
                @click="groupByRule = true">
                <Layers class="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div v-if="filterTrayOpen" data-testid="rule-check-filter-tray" class="rule-filter-tray space-y-1.5 bg-muted p-2">
            <div v-if="preciseSummary" class="flex items-center gap-1.5" data-testid="rule-check-accuracy-filter">
              <span class="shrink-0 text-xs text-muted-foreground">口径</span>
              <div class="flex rounded border border-border bg-background p-px">
                <button v-for="opt in ACCURACY_OPTIONS"
                  :key="opt.key"
                  type="button"
                  :data-testid="`rule-check-accuracy-filter-${opt.key}`"
                  class="rounded-sm px-2 py-0.5 text-[11px] transition-colors"
                  :class="
                    resultAccuracyFilter === opt.key
                      ? 'bg-primary/10 font-medium text-primary'
                      : 'text-foreground/70 hover:text-foreground'
                  "
                  :aria-pressed="resultAccuracyFilter === opt.key"
                  @click="resultAccuracyFilter = opt.key">
                  {{ opt.label }} <span class="font-mono tabular-nums">{{ resultAccuracyCounts[opt.key] }}</span>
                </button>
              </div>
            </div>
            <div class="flex items-start gap-1.5">
              <span class="w-8 shrink-0 pt-0.5 text-[11px] text-muted-foreground">专业</span>
              <div class="flex flex-wrap gap-1">
                <button v-for="(count, disc) in resultDisciplineCounts"
                  :key="disc"
                  type="button"
                  :data-testid="`rule-check-discipline-filter-${disc}`"
                  class="rounded border px-1.5 py-0.5 text-[11px] transition-colors"
                  :class="
                    resultDisciplines.includes(String(disc))
                      ? 'border-primary bg-primary/10 font-medium text-primary'
                      : 'border-border bg-background text-foreground/70 hover:bg-muted'
                  "
                  :aria-pressed="resultDisciplines.includes(String(disc))"
                  @click="toggleResultDiscipline(String(disc))">
                  {{ disc }} <span class="font-mono tabular-nums">{{ count }}</span>
                </button>
              </div>
            </div>
            <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span class="w-8 shrink-0 text-[11px] text-muted-foreground">其他</span>
              <label v-if="hasCopyNamed" class="inline-flex items-center gap-1 text-[12px] text-foreground/80">
                <input v-model="copyOnly" type="checkbox" data-testid="rule-check-copy-only" class="rounded" />
                只看副本
              </label>
              <label v-if="hasExactDuplicatePair" class="inline-flex items-center gap-1 text-[12px] text-foreground/80">
                <input v-model="foldExactDuplicates" type="checkbox" data-testid="rule-check-fold-exact" class="rounded" />
                折叠完全等价规则
              </label>
              <label class="inline-flex items-center gap-1 text-[12px] text-foreground/80">
                <input :checked="!onlyViolationsFilter"
                  type="checkbox"
                  data-testid="rule-check-show-passed"
                  class="rounded"
                  @change="onlyViolationsFilter = !($event.target as HTMLInputElement).checked" />
                显示通过的规则
              </label>
              <span class="flex-1" />
              <button type="button"
                data-testid="rule-check-clear-filters"
                class="text-[11px] text-primary hover:underline"
                @click="clearAllFilters()">
                清除全部
              </button>
            </div>
          </div>

          <div v-if="isResultFiltered" class="flex flex-wrap items-center gap-1">
            <button v-for="chip in activeFilterChips"
              :key="chip.key"
              type="button"
              data-testid="rule-check-active-filter"
              class="inline-flex items-center gap-0.5 rounded-full border border-primary/30 bg-primary/10 py-px pl-2 pr-1 text-[11px] text-primary hover:bg-primary/15"
              :title="`移除：${chip.label}`"
              @click="chip.clear()">
              {{ chip.label }}
              <X class="h-3 w-3" aria-hidden="true" />
            </button>
            <span class="flex-1" />
            <span data-testid="rule-check-result-filtered-count" class="shrink-0 font-mono text-[11px] tabular-nums text-primary">{{ visibleViolations.length }}/{{ activeBaseViolations.length }}</span>
          </div>

          <div class="overlay-tools flex flex-wrap items-center gap-1.5">
            <span class="text-[11px] text-muted-foreground">三维着色</span>
            <div class="flex rounded border border-border bg-muted/40 p-px" role="group" aria-label="三维着色">
              <button v-for="seg in OVERLAY_SEGMENTS"
                :key="seg.key"
                type="button"
                :data-testid="seg.testid"
                class="rounded-sm px-2 py-0.5 text-[11px] transition-colors disabled:opacity-50"
                :class="
                  overlaySegment === seg.key
                    ? 'bg-background font-medium text-foreground shadow-sm'
                    : 'text-foreground/70 hover:text-foreground'
                "
                :disabled="isOverlaySegmentDisabled(seg.key)"
                :aria-pressed="overlaySegment === seg.key"
                :title="seg.title"
                @click="setOverlayMode(seg.key)">
                {{ seg.label }}<span v-if="seg.key === 'firezone'" class="ml-0.5 font-mono tabular-nums">{{ displayedSummaryStats.firezones }}</span>
              </button>
            </div>
            <label class="inline-flex items-center gap-1 text-[11px] text-foreground/70">
              <input v-model="overlayState.xrayOthers"
                type="checkbox"
                data-testid="rule-check-overlay-xray"
                class="rounded"
                :disabled="overlayState.applying"
                @change="setXrayOthers(overlayState.xrayOthers)" />
              透视其余
            </label>
            <span v-if="overlayState.activeMode === 'isolate'" class="text-xs font-medium text-primary">隔离显示中</span>
          </div>

          <!-- 激活着色时的实时图例 -->
          <div v-if="overlayState.activeMode !== null"
            data-testid="rule-check-overlay-legend"
            class="flex flex-wrap items-center gap-2 rounded bg-muted/50 px-2 py-1 text-[11px]">
            <span v-for="cat in OVERLAY_LEGEND_CATEGORIES.filter((c) => overlayState.categoryCounts[c] > 0)"
              :key="cat"
              class="inline-flex items-center gap-1">
              <span class="inline-block h-2 w-2 rounded-full"
                :style="{ backgroundColor: RULE_CHECK_OVERLAY_PALETTE[cat].hex }" />
              {{ RULE_CHECK_OVERLAY_PALETTE[cat].label }}
              <span class="font-mono tabular-nums text-foreground/70">{{ overlayState.categoryCounts[cat] }}</span>
            </span>
            <span class="ml-auto font-mono tabular-nums text-foreground/70">
              已着色 {{ overlayState.paintedRefnoCount }} 构件 / {{ overlayState.paintedObjectCount }} 图元
            </span>
          </div>
          <div v-if="overlayState.lastNotice" class="text-[11px] text-amber-800 dark:text-amber-300">
            {{ overlayState.lastNotice }}
          </div>
        </div>

        <div v-if="state.running && state.batches.length === 0" class="flex items-center justify-center gap-2 py-8 text-muted-foreground">
          <LoaderCircle class="h-4 w-4 animate-spin" aria-hidden="true" />
          正在执行规范校验…
        </div>
        <div v-else-if="state.results.length === 0 && hasEngineRuns" class="py-8 text-center text-muted-foreground">
          {{ state.formalRun?.status === 'cancelled' ? '正式校验已取消' : '本次没有返回规则结果，无法判断覆盖情况' }}
        </div>
        <div v-else-if="state.results.length === 0"
          data-testid="rule-check-empty-not-run"
          class="flex flex-col items-center gap-1.5 px-6 py-8 text-center">
          <span class="flex h-10 w-10 items-center justify-center rounded-full bg-muted">
            <CirclePlay class="h-5 w-5 text-muted-foreground" aria-hidden="true" />
          </span>
          <div class="text-[13px] font-semibold text-foreground">点「{{ runLabel }}」开始</div>
          <div class="text-[12px] text-muted-foreground">
            {{
              catalogUnavailable
                ? '请先重新加载规则目录'
                : state.selectedRuleIds.length > 0
                  ? effectiveRunPlan.runnableCount !== state.selectedRuleIds.length
                    ? `将运行 ${effectiveRunPlan.runnableCount} 条（已勾选 ${state.selectedRuleIds.length} 条）`
                    : `只运行已勾选的 ${state.selectedRuleIds.length} 条规则`
                  : `未勾选时运行筛选出的 ${effectiveRunPlan.runnableCount} 条规则`
            }}
          </div>
          <div class="text-[11px] text-muted-foreground">{{ settingsSummary }}</div>
        </div>
        <template v-else>
          <div v-if="coverageSummary.automaticPassed && onlyViolationsFilter"
            data-testid="rule-check-all-passed"
            class="flex flex-col items-center gap-1.5 px-6 py-8 text-center">
            <span class="flex h-10 w-10 items-center justify-center rounded-full bg-emerald-50">
              <CircleCheck class="h-5 w-5 text-emerald-700" aria-hidden="true" />
            </span>
            <div class="text-[13px] font-semibold text-emerald-800">{{ coverageSummary.allPassed ? summaryStats.rulesRun + ' 条规则全部通过' : '自动规则检查通过' }}</div>
            <div class="text-[12px] text-muted-foreground">
              用时 {{ formatRuleCheckDuration(state.runElapsedMs) }}<template v-if="preciseSummary"> · 已精算 {{ preciseSummary.exact }} 对</template>
            </div>
            <button type="button" class="text-[12px] font-medium text-primary hover:underline" @click="onlyViolationsFilter = false">
              查看通过的规则
            </button>
          </div>
          <div v-else-if="!state.running && allViolations.length === 0 && onlyViolationsFilter && !failedRuns.length && !cancelledRuns.length && !coverageSummary.allPassed"
            data-testid="rule-check-unchecked-summary"
            class="flex flex-col items-center gap-1.5 px-6 py-8 text-center">
            <span class="flex h-10 w-10 items-center justify-center rounded-full bg-amber-50">
              <TriangleAlert class="h-5 w-5 text-amber-700" aria-hidden="true" />
            </span>
            <div class="text-[13px] font-semibold text-foreground">
              <template v-if="coverageSummary.excluded.length === state.results.length && !coverageSummary.incompleteRun">当前范围内的规则均不适用</template>
              <template v-else-if="state.formalRun && summaryStats.totalReported">本批次有 {{ summaryStats.totalReported }} 项检出，当前页无违规明细</template>
              <template v-else>{{ coverageSummary.passed.length }} 条通过，{{ coverageSummary.incomplete.length }} 条检查不完整</template>
              <span v-if="state.results.length > coverageSummary.incomplete.length + coverageSummary.passed.length"> · 其余规则不适用或需手动选择</span>
            </div>
            <div class="text-[12px] text-muted-foreground">
              仅统计已完成的检查，其余规则请查看覆盖详情 · 用时 {{ formatRuleCheckDuration(state.runElapsedMs) }}
            </div>
            <div class="flex items-center gap-3 text-[12px] font-medium text-primary">
              <button type="button" class="hover:underline" @click="activeTab = 'catalog'">
                查看规则状态
              </button>
              <button type="button" data-testid="rule-check-view-non-violation-rules" class="hover:underline" @click="onlyViolationsFilter = false">
                查看通过/未检查明细
              </button>
            </div>
          </div>
          <div v-else-if="!state.running && allViolations.length === 0 && onlyViolationsFilter && (failedRuns.length > 0 || cancelledRuns.length > 0)"
            data-testid="rule-check-incomplete-summary"
            class="flex flex-col items-center gap-1.5 px-6 py-8 text-center">
            <span class="flex h-10 w-10 items-center justify-center rounded-full bg-amber-50">
              <TriangleAlert class="h-5 w-5 text-amber-700" aria-hidden="true" />
            </span>
            <div class="text-[13px] font-semibold text-foreground">本次校验未全部完成</div>
            <div class="text-[12px] text-muted-foreground">
              已返回 {{ summaryStats.rulesRun }} 条规则，部分校验失败或取消，结果不完整。
            </div>
            <button type="button" class="text-[12px] font-medium text-primary hover:underline" @click="onlyViolationsFilter = false">
              查看已完结规则
            </button>
          </div>
          <div v-else-if="visibleViolations.length === 0 && !(state.running && allViolations.length === 0)" class="py-8 text-center text-muted-foreground">
            <p role="status">当前筛选条件下无匹配违规项</p>
            <button v-if="isResultFiltered" type="button" class="inspection-action mt-1" @click="clearAllFilters()">清除结果筛选</button>
          </div>

          <!-- 分组视图 -->
          <template v-else-if="groupByRule">
            <div v-for="group in groupedViolations"
              :key="group.key"
              data-testid="rule-check-violation-group">
              <div class="border-b border-border bg-muted/40 px-3 py-1.5">
                <div class="flex items-center gap-1.5">
                  <button type="button"
                    data-testid="rule-check-group-header"
                    class="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    :aria-expanded="!collapsedGroups.includes(group.key)"
                    @click="toggleGroupCollapsed(group.key)">
                    <component :is="collapsedGroups.includes(group.key) ? ChevronRight : ChevronDown"
                      class="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                      aria-hidden="true" />
                    <span class="group-id" :title="group.ruleId">{{ group.ruleId }}</span>
                    <span class="truncate text-[12px] text-muted-foreground" :title="group.title">{{ group.title }}</span>
                  </button>
                  <span class="shrink-0 bg-red-50 px-1.5 font-mono text-[11px] font-semibold tabular-nums text-red-700">
                    {{ group.violations.length }}
                  </span>
                  <button type="button"
                    data-testid="rule-check-focus-group-btn"
                    title="定位本组"
                    aria-label="定位本组"
                    class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-border bg-background text-muted-foreground hover:border-primary hover:text-primary disabled:opacity-40"
                    :disabled="group.allHighlightRefnos.length === 0"
                    @click="focusRefnos(group.allHighlightRefnos)">
                    <Crosshair class="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
                <div class="mt-0.5 flex flex-wrap items-center gap-x-1.5 pl-5 text-[11px] text-muted-foreground">
                  <span>{{ group.discipline }}</span>
                  <template v-if="groupPreciseLabel(group.key)">
                    <span aria-hidden="true">·</span>
                    <span data-testid="rule-check-group-precise" class="font-mono tabular-nums text-emerald-800">{{ groupPreciseLabel(group.key) }}</span>
                  </template>
                  <template v-if="relationByRule.get(group.key)">
                    <span aria-hidden="true">·</span>
                    <span data-testid="rule-check-group-relation"
                      :title="relationByRule.get(group.key)?.note"
                      class="font-mono text-slate-700">
                      {{
                        relationByRule.get(group.key)?.kind === 'exact'
                          && foldedSecondaryRuleKeys.has(`${group.engine}:${relationByRule.get(group.key)?.peerId}`)
                          ? `已合并 ${relationByRule.get(group.key)?.peerId}`
                          : `关联 ${relationByRule.get(group.key)?.peerId}`
                      }}
                    </span>
                  </template>
                  <template v-if="truncatedByRule.get(group.key)">
                    <span aria-hidden="true">·</span>
                    <span data-testid="rule-check-group-truncated" class="text-amber-800">
                      只列前 {{ truncatedByRule.get(group.key)?.violations.length }} / {{ truncatedByRule.get(group.key)?.violationTotal }}
                    </span>
                  </template>
                </div>
              </div>
              <template v-if="!collapsedGroups.includes(group.key)">
                <RuleCheckViolationRow v-for="v in group.violations.slice(0, groupLimit(group.key))"
                  :key="v.key"
                  :violation="v"
                  :active="state.activeViolationKey === v.key"
                  :expanded="expandedKey === v.key"
                  :show-rule="false"
                  :precise-run="preciseSummary !== null"
                  :overlay-applying="overlayState.applying"
                  @select="handleSelectViolation"
                  @focus="focusViolation"
                  @isolate="handleIsolateViolation"
                  @only-rule="handleOnlyRule" />
                <button v-if="group.violations.length > groupLimit(group.key)"
                  type="button"
                  data-testid="rule-check-group-show-more"
                  class="flex w-full items-center justify-center gap-1 border-b border-border py-2 text-[12px] font-medium text-primary hover:bg-muted/40"
                  @click="showMoreInGroup(group.key)">
                  <ChevronsDown class="h-3.5 w-3.5" aria-hidden="true" />
                  再显示 {{ Math.min(PAGE_SIZE, group.violations.length - groupLimit(group.key)) }} 条（本组还有 {{ group.violations.length - groupLimit(group.key) }} 条）
                </button>
              </template>
            </div>
          </template>

          <!-- 平铺视图 -->
          <template v-else>
            <RuleCheckViolationRow v-for="v in renderedFlat"
              :key="v.key"
              :violation="v"
              :active="state.activeViolationKey === v.key"
              :expanded="expandedKey === v.key"
              :show-rule="true"
              :precise-run="preciseSummary !== null"
              :overlay-applying="overlayState.applying"
              @select="handleSelectViolation"
              @focus="focusViolation"
              @isolate="handleIsolateViolation"
              @only-rule="handleOnlyRule" />
            <button v-if="visibleViolations.length > flatLimit"
              type="button"
              data-testid="rule-check-show-more"
              class="flex w-full items-center justify-center gap-1 border-b border-border py-2 text-[12px] font-medium text-primary hover:bg-muted/40"
              @click="flatLimit += PAGE_SIZE">
              <ChevronsDown class="h-3.5 w-3.5" aria-hidden="true" />
              再显示 {{ Math.min(PAGE_SIZE, visibleViolations.length - flatLimit) }} 条（还有 {{ visibleViolations.length - flatLimit }} 条）
            </button>
          </template>

          <div v-if="state.running" class="flex items-center justify-center gap-1.5 py-3 text-[11px] text-muted-foreground">
            <LoaderCircle class="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            其余引擎跑完后自动并入
          </div>

          <!-- 显示通过的规则与未检查规则 -->
          <div v-if="!onlyViolationsFilter" class="space-y-2 bg-muted/20 px-3 py-2" data-testid="rule-check-non-violation-rules">
            <div v-if="coverageSummary.passed.length">
              <div class="mb-1 text-[12px] font-medium text-foreground/80">通过规则（0 违规）</div>
              <div class="flex flex-wrap gap-1">
                <span v-for="r in coverageSummary.passed"
                  :key="`${r.engine}:${r.id}`"
                  class="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 font-mono text-[11px] text-emerald-800">
                  {{ r.id }}
                </span>
              </div>
            </div>
            <div v-if="state.results.some((x) => !x.violationTotal && ruleVerdict(x) !== 'passed')">
              <div class="mb-1 text-[12px] font-medium text-muted-foreground">未检查、待复核或不适用</div>
              <div class="flex flex-wrap gap-1">
                <span v-for="r in state.results.filter((x) => !x.violationTotal && ruleVerdict(x) !== 'passed')"
                  :key="`${r.engine}:${r.id}`"
                  class="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600">
                  {{ r.id }} · {{ coverageText(r) }}
                </span>
              </div>
            </div>
          </div>
        </template>
      </div>

      <!-- 键盘浏览提示 -->
      <div v-if="allViolations.length > 0"
        data-testid="rule-check-result-footer"
        class="result-footer flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 whitespace-nowrap border-t border-border bg-muted/30 px-2 py-1 text-xs text-muted-foreground">
        <span><kbd class="mr-1 font-mono">↑↓</kbd>切换</span>
        <span class="shortcut-detail"><kbd class="mr-1 font-mono">空格</kbd>详情</span>
        <span><kbd class="mr-1 font-mono">Enter</kbd>定位</span>
        <span><kbd class="mr-1 font-mono">Esc</kbd>收起</span>
        <span data-testid="rule-check-result-position" aria-live="polite" class="ml-auto tabular-nums">
          {{ activeNavIndex >= 0 ? `第 ${activeNavIndex + 1} / ${navOrder.length} 项` : `${visibleViolations.length} 项` }}
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.rule-dropdowns {
  display: grid;
  grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr);
  gap: 6px;

  select {
    height: 28px;
    padding: 0 4px;
    border: 1px solid var(--workbench-line);
    background: white;
  }
}

.rule-options { display: none; }
.rule-precision[open] { flex-basis: 100%; }
.rule-bran {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr) auto;
  align-items: center;
  gap: 6px;
  .bran-scope { grid-column: 2 / -1; justify-self: start; }
  input { grid-column: 1 / 3; width: 100%; }
}

.rule-run-meta { order: 1; flex-basis: 100%; }

@container inspection (min-width: 500px) {
  .rule-dropdowns { display: none; }
  .rule-options { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; }
  .options-label { color: var(--workbench-muted); padding-right: 4px; }
  .rule-bran {
    grid-template-columns: 40px auto minmax(0, 1fr) auto;
    .bran-scope, input { grid-column: auto; }
  }
}

@container inspection (max-width: 259px) {
  .rule-result-search { flex-basis: 68px; }
  .rule-filter-button { min-width: 28px; justify-content: center; padding-inline: 4px; }
  .rule-filter-label { display: none; }
  .rule-severities button { padding-inline: 1px; gap: 2px; }
}

@container inspection (max-width: 239px) {
  .inspection-head {
    column-gap: 4px;
    padding-inline: 6px;
    [data-testid="rule-check-run-btn"] { padding-inline: 6px; }
  }
}

@media (min-height: 640px) {
  .rule-result-tools:not(:has(.rule-filter-tray)) { position: sticky; top: 0; }
}

.rule-panel {
  --rule-divider: #dfe6ec;
  --rule-tint: #edf5fc;
  --rule-blue: var(--workbench-blue);
  --rule-muted: var(--workbench-muted);
  --rule-ink: var(--workbench-ink);
  font-variant-numeric: tabular-nums;
  :is(button, summary, [role="checkbox"]) { cursor: pointer; }
  button:disabled { cursor: default; }
  input[type="text"]:focus-visible, select:focus-visible {
    outline: 2px solid var(--rule-blue);
    outline-offset: -2px;
  }
  button:focus-visible { outline: 2px solid var(--rule-blue); outline-offset: -2px; }
}
.rule-heading {
  padding: 7px 10px;
  column-gap: 6px;
  > svg { color: var(--rule-blue); }
  h2 { font-size: 14px; white-space: nowrap; }
  [data-testid="rule-check-run-btn"] {
    background: var(--rule-blue);
    color: white;
    min-height: 30px;
    padding-inline: 10px;
    font-weight: 600;
    &:enabled:hover { background: #07568e; opacity: 1; }
  }
}
.rule-navigation {
  display: grid;
  grid-template-columns: 1fr 1fr .86fr;
  align-items: stretch;
  flex: none;
  border-bottom: 1px solid var(--workbench-line);
  button {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 35px;
    white-space: nowrap;
    gap: 4px;
    color: var(--rule-muted);
    border: none;
    font-size: 12px;
    font-weight: 500;
    &:hover { background: var(--workbench-surface); }
    &[aria-pressed="true"] {
      background: var(--rule-tint);
      color: var(--rule-blue);
      box-shadow: inset 0 -2px var(--rule-blue);
      font-weight: 600;
    }
    span { font: inherit; padding: 0 3px; }
  }
}
.rule-settings {
  background: var(--workbench-surface);
  border-color: var(--workbench-line);
  .rule-dropdowns select, input[type="text"] {
    border: 1px solid var(--workbench-line);
    background-color: white;
    color: var(--rule-ink);
    height: 30px;
    font-size: 12px;
  }
  input::placeholder { color: var(--rule-muted); }
  .rule-dropdowns select {
    appearance: auto;
    padding-inline: 5px;
  }
}
.rule-modes {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px 0;
  button {
    background: white;
    color: var(--rule-muted);
    min-height: 30px;
    border: 1px solid var(--workbench-line);
    &:first-child { border-radius: 3px 0 0 3px; }
    &:nth-child(2) { border-radius: 0 3px 3px 0; }
    &[aria-pressed="true"] { color: var(--rule-blue); background: var(--workbench-selected); border-color: var(--rule-blue); }
  }
  span { grid-column: 1/-1; }
}
.scope-options {
  summary {
    display: flex;
    gap: 5px;
    align-items: center;
    min-height: 28px;
    color: var(--rule-ink);
    font-weight: 600;
    list-style: none;
    &::-webkit-details-marker { display: none; }
    span { margin-left: auto; font-weight: 400; color: var(--rule-muted); }
    &:hover { color: var(--rule-blue); }
  }
  &[open] summary svg { transform: rotate(90deg); }
  > div { margin-top: 6px; }
}
.catalog-tools {
  padding-inline: 10px;
  button { min-height: 24px; min-width: 26px; }
  input::placeholder { color: var(--rule-muted); }
}
.rule-section {
  background: var(--workbench-surface);
  color: var(--rule-ink);
  padding: 1px 10px 1px 5px;
  gap: 1px;
  button { min-height: 28px; }
  [role="checkbox"] { display: grid; place-items: center; width: 24px; }
}
.catalog-row {
  gap: 6px;
  padding: 8px 10px;
  border-color: var(--rule-divider);
  scroll-margin-block-start: 32px;
  &:hover { background: var(--workbench-surface); }
  &[aria-checked="true"] { background: var(--rule-tint); }
  > svg { width: 15px; height: 15px; }
}
.catalog-content { display: flex; flex-direction: column; gap: 2px; }
.catalog-title { order: -1; color: var(--rule-ink); font-weight: 600; }
.catalog-meta {
  font-size: 12px;
  line-height: 17px;
  > span:first-child { color: var(--rule-blue); font-weight: 600; }
}
.catalog-requirement { line-height: 17px; }
.history-list {
  > div:first-child { position: sticky; top: 0; background: var(--workbench-surface); }
  > div button { min-height: 24px; }
}
.history-item {
  display: grid;
  gap: 3px;
  padding: 10px 12px;
  text-align: left;
  width: 100%;
  border-bottom: 1px solid var(--rule-divider);
  &:enabled:hover { background: var(--rule-tint); }
  &:disabled { opacity: .6; }
  > span:first-child { align-items: center; font-weight: 600; font-size: 13px; }
  .history-state { white-space: nowrap; color: var(--rule-muted); font-size: 12px; font-weight: 500; }
  .history-state[data-status="completed"] { color: #116a48; }
  .history-state[data-status="failed"] { color: #ad231f; }
}
.run-overview {
  padding: 6px 10px;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 4px;
  .run-caption {
    display: flex;
    align-items: center;
    gap: 3px 5px;
    flex-wrap: wrap;
  }
  .result-status {
    padding: 1px 5px;
    color: var(--rule-ink);
    background: var(--workbench-surface);
    &[data-status="degraded"] { background: #fff5dd; color: #8a4509; }
    &[data-status="completed"] { background: #ecf8f3; color: #116a48; }
    &[data-status="failed"] { background: #fef2f2; color: #ad231f; }
  }
  .snapshot-actions {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    button {
      color: var(--rule-blue);
      border: 0;
      padding: 0 3px;
      min-height: 26px;
      &:hover { background: var(--rule-tint); }
    }
  }
  .run-coverage {
    border: 0;
    padding: 0;
    summary { display: list-item; padding-block: 3px; min-height: 24px; color: var(--rule-blue); }
  }
  .severity-line { border-top: 1px solid var(--rule-divider); }
  .severity-line button { white-space: nowrap; }

  .rule-severities button[aria-pressed="true"] { background: var(--rule-tint); color: var(--rule-blue); }
}
.rule-result-tools {
  border-color: var(--workbench-line);
  .rule-filter-tray { border-radius: 3px; }
  .rule-filter-tray button, .overlay-tools button { min-height: 24px; }
  .overlay-tools > label { min-height: 24px; cursor: pointer; }
  .overlay-tools button[aria-pressed="true"] { background: var(--workbench-selected); color: var(--rule-blue); box-shadow: none; }
}
.result-footer { font-size: 12px; }
@container inspection (max-width: 320px) {
  .rule-heading > svg { display: none; }
  .run-overview .snapshot-actions { gap: 2px; }
  .run-overview .snapshot-actions button { padding-inline: 2px; }
  .run-overview .snapshot-actions button > svg { display: none; }
  .overlay-tools { column-gap: 4px; }
  .overlay-tools button { padding-inline: 5px; }
}
@container inspection (max-width: 259px) {
  .rule-heading {
    gap: 3px;
    h2 { font-size: 13px; }
    .inspection-action { min-width: 24px; padding-inline: 2px; }
    [data-testid="rule-check-total-count"], [data-testid="rule-check-run-btn"] svg { display: none; }
  }
  .rule-navigation {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    button { gap: 2px; span { padding-inline: 1px; } }
  }
  .rule-navigation button span { display: none; }
  .rule-navigation button { white-space: normal; }
  .precise-explanation { display: none; }
  .catalog-tools { padding-inline: 7px; }

  .rule-settings .rule-precision summary { min-height: 24px; }

  .rule-filter-tray > div:first-child > div { flex-wrap: wrap; }
  .rule-filter-tray [data-testid^="rule-check-accuracy-filter-"] { padding-inline: 4px; }
  .rule-filter-tray [data-testid^="rule-check-accuracy-filter-"] span { white-space: nowrap; }
  .run-overview .snapshot-actions > span { display: none; }
  .run-overview .run-caption { gap: 3px; }
  .run-overview .result-status { padding-inline: 2px; }
  .rule-result-tools { padding-inline: 7px; }
  .rule-result-tools .overlay-tools > span:first-child { display: none; }
  .rule-result-tools .overlay-tools button { padding-inline: 4px; }
  .rule-result-tools .overlay-tools > label { margin-left: auto; }
  .rule-settings .rule-dropdowns { grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); column-gap: 4px; }
  .rule-settings .rule-dropdowns select { padding-inline: 1px; }
  .rule-modes button { padding-inline: 2px; }
  .result-footer > span:first-child { display: none; }
  .rule-filter-tray > div { flex-wrap: wrap; }
}
@container inspection (min-width: 500px) {
  .rule-modes {
    grid-template-columns: 96px 96px minmax(0, 1fr);
    span { grid-column: auto; margin-left: 10px; }
  }
  .rule-options button {
    min-height: 28px;
    border: 1px solid var(--workbench-line);
    background: white;
    &:hover { background: var(--workbench-hover); }
    &[aria-pressed="true"] { color: var(--rule-blue); border-color: var(--rule-blue); background: var(--workbench-selected); }
  }
  .catalog-content {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 40%);
    column-gap: 12px;
    .catalog-meta { grid-column: 1 / -1; }
    .catalog-requirement { grid-area: 1 / 2; text-align: right; }
  }
  .run-overview .run-caption .rule-run-meta { order: 0; flex: 1 1 auto; }
}
[data-testid="rule-check-group-header"] {
  .group-id {
    flex: none;
    max-width: 56%;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font: 600 12px/1.5 'Fira Code', monospace;
  }
}
.selection-summary {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  column-gap: 7px;
  button:disabled { color: var(--rule-muted); opacity: .7; }
}
.catalog-tools, .rule-result-tools {
  input[type="text"] { padding-left: 29px; }
  .relative > svg.pointer-events-none {
    width: 15px;
    height: 15px;
    left: 8px;
    top: 50%;
    transform: translateY(-50%);
  }
}
.rule-navigation > button { min-width: 0; }
.rule-navigation > button > span { max-width: 4.5em; overflow: hidden; text-overflow: ellipsis; }
.rule-result-tools .rule-result-search { min-width: 0; }
.rule-filter-tray button { overflow-wrap: anywhere; }
.rule-result-tools [data-testid="rule-check-active-filter"] { min-width: 0; max-width: 100%; overflow-wrap: anywhere; }
.rule-panel .rule-heading .inspection-action { flex-shrink: 0; }
@container inspection (max-width: 359px) {
  .shortcut-detail { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .rule-panel :is(.animate-spin, .animate-pulse) { animation: none; }
  .rule-panel .transition-colors { transition: none; }
}
@media (pointer: coarse) {
  .rule-panel :is(button, select, input[type="text"], summary) { min-height: 36px; }
  .rule-panel .rule-navigation button { min-height: 40px; }
  .rule-panel .rule-section [role="checkbox"] { min-width: 36px; }
  .rule-panel .catalog-row { padding-block: 10px; }
  .rule-panel .catalog-tools button { min-width: 36px; }
  .rule-panel .rule-result-tools [aria-label="列表视图"] { height: auto; }
  .rule-panel .rule-result-tools [aria-label="列表视图"] button { width: 34px; }
  .rule-panel input[type="checkbox"] { width: 16px; height: 16px; }
  .rule-panel input[type="text"] { font-size: 16px; }

  .result-footer > span:not(:last-child) { display: none; }
}
</style>
