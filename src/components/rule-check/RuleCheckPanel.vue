<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

import {
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleCheck,
  CircleStop,
  CircleX,
  Copy,
  LoaderCircle,
  Play,
  PlugZap,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Square,
  SquareMinus,
  TriangleAlert,
  X,
} from 'lucide-vue-next';

import RuleResultOverview from './RuleResultOverview.vue';

import type { RuleCheckEngine, UnifiedRuleCatalogRow, UnifiedRuleResult } from '@/api/ruleCheckApi';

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
import { useSelectionStore } from '@/composables/useSelectionStore';
import { describeRuleCheckError, formatRuleCheckClock, formatRuleCheckDuration, ruleCatalogWarning } from '@/utils/ruleCheckResultView';
import { coverageText, storedVerdictLabel, ruleVerdict, runStatusLabels, verdictLabels } from '@/utils/ruleCheckVerdict';

const ruleCheck = useRuleCheck();
const {
  state,
  filteredCatalog,
  effectiveRunPlan,
  engineCounts,
  disciplineCounts,

  summaryStats,

  loadHistory,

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
const BRAN_SCOPE_OPTIONS: { key: RuleCheckBranScope; label: string }[] = [
  { key: 'single', label: '单根' },
  { key: 'all', label: '全项目' },
];

const ENGINE_OPTIONS: RuleCheckEngineFilter[] = ['all', 'spatial', 'bran', 'rooms', 'attrs'];

const activeTab = ref<'catalog' | 'results' | 'history'>('catalog');
const orderedInputs = computed(() => parseScopeRefnoList(state.attrScopeText));
const panelEl = ref<HTMLElement | null>(null);
const settingsOpen = ref(state.engineRuns.length === 0 && state.results.length === 0);
const nowMs = ref(Date.now());
const branInputRef = ref<HTMLInputElement | null>(null);
const catalogOnlyHit = ref(false);
const collapsedSections = ref<string[]>([]);
const catalogErrorCopied = ref(false);

const runLabel = computed(() =>
  state.mode === 'formal' ? '发起正式校验' : state.selectedRuleIds.length > 0
    ? `运行已选 (${effectiveRunPlan.value.runnableCount})`
    : '执行校验',
);

const selectionHint = computed(() => {
  const count = state.selectedRuleIds.length;
  if (!count) return '未勾选时运行筛选出的全部规则';
  const { excludedSelectedCount, skippedBranCount, runnableCount } = effectiveRunPlan.value;
  if (!excludedSelectedCount && !skippedBranCount) return `仅运行已选的 ${count} 条规则`;
  return [
    `已选 ${count} 条，将运行 ${runnableCount} 条`,
    excludedSelectedCount ? `${excludedSelectedCount} 条超出引擎范围` : '',
    skippedBranCount ? `${skippedBranCount} 条缺少管道编号` : '',
  ].filter(Boolean).join(' · ');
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
    const status = summaryStats.value.precise?.status;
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

const hasEngineRuns = computed(() => state.engineRuns.length > 0 || state.resultMode === 'formal');

const failedRuns = computed(() => (state.running ? [] : state.engineRuns.filter((r) => r.status === 'failed')));

const cancelledRuns = computed(() => (state.running ? [] : state.engineRuns.filter((r) => r.status === 'cancelled')));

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

let initialSizeObserver: ResizeObserver | undefined;
let clockTimer: ReturnType<typeof setInterval> | null = null;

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
  try {
    await navigator.clipboard.writeText(
      [state.catalogError, ...state.catalogWarnings].filter(Boolean).join('\n'),
    );
  } catch {
    return;
  }
  catalogErrorCopied.value = true;
  setTimeout(() => {
    catalogErrorCopied.value = false;
  }, 1200);
}

const resultEpoch = ref(0);
function resetResultView() {
  catalogOnlyHit.value = false;
  resultEpoch.value++;
}
async function handleRunChecks() {
  const started = await runChecks({
    onStart: () => {

      resetResultView();
      settingsOpen.value = false;
      activeTab.value = 'results';
    },
  });
  if (!started) {
    settingsOpen.value = true;
    const needsPipe = state.activeEngine === 'bran' || effectiveRunPlan.value.skippedBranCount > 0;
    if (needsPipe && state.branScope === 'single' && !state.branRefno.trim()) {
      await nextTick();
      branInputRef.value?.focus();
    }
  }
}

function handleClearResults() {

  resetResultView();
  clearResults();
}

/** 清空要点两次：第一下只布防 3 秒，免得一次几分钟的全项目结果被误点清掉。 */
function prepareSupportCheck() {
  state.activeEngine = 'attrs';
  state.selectedRuleIds = ['hvac-006'];
  state.activeDiscipline = 'all';
  state.searchKeyword = '';
  settingsOpen.value = true;
  activeTab.value = 'catalog';
}

function rerunStored() {
  if (state.running || !state.request || !state.formalRun) return;
  const { project, mdb, namespace } = state.formalRun;
  void runFormal({ ...state.request }, { identity: { project, mdb, namespace } }, () => {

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

    resetResultView();
    settingsOpen.value = false;
    activeTab.value = 'results';
  });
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

</script>

<template>
  <div ref="panelEl" class="inspection-pane flex h-full flex-col overflow-y-auto" data-panel="ruleCheck">
    <!-- 顶部栏 -->
    <div class="inspection-head sticky top-0 z-20">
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
          class="inline-flex items-center gap-1 rounded bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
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
      <span class="min-w-0 flex-1 truncate text-[11px] text-foreground/80">{{ settingsSummary }}</span>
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

      <div class="flex items-center gap-1 text-xs" role="group" aria-label="校验模式">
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
        <button v-for="eng in ENGINE_OPTIONS"
          :key="eng"
          type="button"
          class="inline-flex flex-auto items-center justify-center gap-1 whitespace-nowrap border-b-2 px-1 py-1"
          :aria-pressed="state.activeEngine === eng"
          :class="state.activeEngine === eng ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:bg-muted'"
          @click="state.activeEngine = eng">
          <span class="text-[11px] font-medium">{{ engineOptionLabel(eng) }}</span>
          <span class="font-mono text-[11px] opacity-80">{{ engineCounts[eng] }}</span>
        </button>
      </div>

      <div class="rule-options" role="group" aria-label="校验专业">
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
        <label data-testid="rule-check-precise-toggle" class="flex min-h-7 cursor-pointer items-center gap-1.5">
          <input v-model="state.precise" type="checkbox" data-testid="rule-check-precise-input" class="h-3.5 w-3.5" />
          精确复核（网格外表面距离）
        </label>
        <details class="rule-precision">
          <summary class="cursor-pointer text-primary">说明</summary>
          <p class="pb-1 leading-5 text-muted-foreground">
            净距先按包围盒初筛，再用网格精算，耗时较长。缺网格时标明估算，无法确认的接头需复核。
          </p>
        </details>
      </div>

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
    </div>

    <div v-if="settingsOpen && showScopeInput && orderedInputs.length" class="break-all px-2.5 pb-1 text-[11px]" data-testid="rule-check-ordered">
      点选顺序 {{ orderedInputs.join(' → ') }}
    </div>

    <!-- 主视图切换 Tab -->
    <div class="flex shrink-0 items-center gap-4 border-b px-2.5">
      <button type="button"
        :aria-pressed="activeTab === 'catalog'" data-testid="rule-check-catalog-tab"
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
        class="inline-flex items-center gap-1 border-b-2 py-1.5 text-[12px] font-medium transition-colors"
        :class="
          activeTab === 'results'
            ? 'border-primary text-primary'
            : 'border-transparent text-muted-foreground hover:text-foreground'
        "
        @click="activeTab = 'results'">
        校验结果
        <span class="rounded px-1 font-mono text-[11px]"
          :class="summaryStats.totalReported > 0 ? 'bg-red-50 text-red-700' : 'bg-muted text-foreground/70'">
          {{ summaryStats.totalReported }}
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
      data-testid="rule-check-run-error"
      class="flex items-start gap-1.5 border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-[11px] text-destructive"
      :title="runErrorBanner">
      <CircleX class="mt-px h-3.5 w-3.5 shrink-0" />
      <span class="min-w-0">{{ runErrorBanner }}</span>
    </div>

    <!-- Tab 1: 规则目录（按专业分组，运行后每条显示本次结果） -->
    <div v-if="activeTab === 'catalog'" class="flex min-h-0 flex-1 flex-col overflow-y-auto text-xs">
      <div class="space-y-1.5 border-b border-border px-3 py-1.5">
        <div class="flex items-center gap-1.5">
          <div class="relative min-w-0 flex-1">
            <Search class="pointer-events-none absolute left-2 top-1.5 h-3.5 w-3.5 text-muted-foreground" />
            <input v-model="state.searchKeyword"
              type="text"
              data-testid="rule-check-catalog-search"
              aria-label="搜索规则" placeholder="规则编号、标题、要求或工单号"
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
        <div class="flex flex-wrap items-center gap-1 text-xs">
          <span data-testid="rule-check-selection-hint"
            :class="state.selectedRuleIds.length > 0 ? 'text-primary' : 'text-muted-foreground'">
            {{ selectionHint }}
          </span>
          <span class="flex-1" />
          <button type="button"
            data-testid="rule-check-catalog-select-all"
            class="text-primary hover:underline"
            @click="selectAllFiltered(catalogRows.map((r) => r.id))">
            全选
          </button>
          <span class="text-muted-foreground">/</span>
          <button type="button" class="text-muted-foreground hover:underline" @click="clearRuleSelection()">清空</button>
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
        <div v-if="state.catalogLoading" data-testid="rule-check-catalog-loading" class="space-y-3 px-3 py-3" aria-busy="true">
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
          data-testid="rule-check-catalog-error"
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
        </div>
        <div v-else-if="catalogSections.length === 0" class="py-8 text-center text-muted-foreground">
          {{ catalogOnlyHit ? '本次没有检出的规则' : '无匹配规则条目' }}
        </div>
        <section v-for="section in catalogSections"
          :key="section.discipline"
          data-testid="rule-check-catalog-section">
          <div class="sticky top-0 z-[1] flex items-center gap-1.5 border-b border-border bg-muted px-3 py-1">
            <button type="button"
              data-testid="rule-check-catalog-section-select"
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
                class="h-3 w-3 shrink-0 text-muted-foreground" />
            </button>
          </div>
          <template v-if="!collapsedSections.includes(section.discipline)">
            <div v-for="row in section.rows"
              :key="`${row.engine}:${row.id}`"
              data-testid="rule-check-catalog-row"
              role="checkbox"
              tabindex="0"
              :aria-checked="state.selectedRuleIds.includes(row.id)"
              class="flex cursor-pointer items-start gap-2 border-b px-2.5 py-2"
              :class="state.selectedRuleIds.includes(row.id) ? 'bg-primary/5' : 'hover:bg-muted/50'"
              @keydown.space.prevent="toggleRuleSelection(row.id)"
              @keydown.enter.prevent="toggleRuleSelection(row.id)"
              @click="toggleRuleSelection(row.id)">
              <component :is="state.selectedRuleIds.includes(row.id) ? CheckSquare : Square"
                class="mt-0.5 h-3.5 w-3.5 shrink-0"
                :class="state.selectedRuleIds.includes(row.id) ? 'text-primary' : 'text-muted-foreground'" />
              <div class="min-w-0 flex-1 space-y-0.5">
                <div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-muted-foreground">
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
                <div class="text-sm font-medium">{{ row.title }}</div>
                <div class="text-xs leading-5 text-muted-foreground">{{ ruleOutcomes.get(`${row.engine}:${row.id}`)?.requirement || row.requirement }}</div>
                <span v-if="ruleOutcomes.has(`${row.engine}:${row.id}`)" class="text-[11px] text-muted-foreground">
                  {{ coverageText(ruleOutcomes.get(`${row.engine}:${row.id}`)!) }}
                </span>
              </div>
            </div>
          </template>
        </section>
      </div>
    </div>
    <div v-else-if="activeTab === 'history'" class="min-h-44 flex-1 overflow-y-auto text-xs" data-testid="rule-check-history">
      <div class="flex items-center gap-2 border-b px-3 py-2">
        <span class="flex-1">正式批次 · {{ state.formalHistoryTotal }} 次</span>
        <button type="button" class="text-primary" @click="loadHistory()">刷新</button>
      </div>
      <p v-if="state.historyError" role="alert" class="p-3 text-red-700">{{ describeRuleCheckError(state.historyError) }}</p>
      <p v-else-if="!state.formalHistory.length && !state.historyLoading" class="p-3 text-muted-foreground">暂无正式校验记录</p>
      <button v-for="run in state.formalHistory" :key="run.run_id" type="button"
        :disabled="state.running" :data-testid="`rule-check-history-${run.run_id}`"
        class="block w-full border-b px-3 py-2 text-left hover:bg-muted disabled:opacity-50" @click="openStoredRun(run.run_id)">
        <span class="flex justify-between gap-2 font-medium">
          <span>{{ new Date(run.created_at).toLocaleString('zh-CN') }}</span>
          <span>{{ runStatusLabels[run.status] }}</span>
        </span>
        <span class="block break-all font-mono text-[11px] text-muted-foreground">{{ run.run_id }} · {{ run.project }} / {{ run.mdb }} / {{ run.namespace }}</span>
        <span class="mt-1 block">{{ run.summary.rules_run }} 条规则 · {{ run.summary.total_findings }} 项 · {{ storedVerdictLabel(run) }}{{ run.durable ? '' : ' · 临时存储' }}</span>
      </button>
      <p v-if="state.historyLoading" class="p-3 text-muted-foreground">正在加载…</p>
      <button v-else-if="state.formalHistoryTotal > state.formalHistory.length" class="w-full py-2 text-primary" type="button"
        @click="loadHistory(true)">
        加载更多批次
      </button>
    </div>
    <!-- Tab 2: 校验结果与三维高亮定位 -->
    <div v-else class="flex min-h-64 flex-1 flex-col overflow-y-auto text-xs">
      <!-- 运行中：分引擎进度（固定在顶部） -->
      <div v-if="state.running && state.resultMode === 'formal'" data-testid="rule-check-progress" class="flex items-center gap-2 border-b px-3 py-2">
        <LoaderCircle class="h-3.5 w-3.5 animate-spin text-primary" />
        <span>{{ !state.formalRun ? '正在提交或恢复正式批次' : activeRun(state.formalRun) ? runStatusLabels[state.formalRun.status] : '正在读取批次明细' }}</span>
        <span class="truncate font-mono text-muted-foreground">{{ state.formalRun?.run_id }}</span>
      </div>
      <div v-else-if="state.running && hasEngineRuns" data-testid="rule-check-progress" class="space-y-1.5 border-b border-border px-3 py-2">
        <div class="flex items-center gap-1.5">
          <LoaderCircle class="h-3.5 w-3.5 animate-spin text-primary" aria-hidden="true" />
          <span class="text-[13px] font-semibold">正在校验</span>
          <span class="font-mono text-[11px] tabular-nums text-muted-foreground">{{ engineRunsDone }} / {{ state.engineRuns.length }} 完成</span>
          <span class="flex-1" />
          <span class="text-[11px] text-muted-foreground">先完成的先出结果</span>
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
      <RuleResultOverview v-if="!state.running || state.results.length"
        :key="resultEpoch" @clear="handleClearResults" @rerun="rerunStored"
        @manual="prepareSupportCheck" @formal="state.mode = 'formal'; settingsOpen = true; activeTab = 'catalog'"
        @catalog="activeTab = 'catalog'" />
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

@container inspection (min-width: 500px) {
  .rule-dropdowns { display: none; }
  .rule-options { display: flex; flex-wrap: wrap; gap: 4px; }
  .rule-bran {
    grid-template-columns: 40px auto minmax(0, 1fr) auto;
    .bran-scope, input { grid-column: auto; }
  }
}

@container inspection (max-width: 259px) {
}

@container inspection (max-width: 239px) {
  .rule-dropdowns { grid-template-columns: 1fr; }
  .inspection-head {
    column-gap: 4px;
    padding-inline: 6px;
    [data-testid="rule-check-run-btn"] { padding-inline: 6px; }
  }
}

</style>
