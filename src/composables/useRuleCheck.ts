import { computed, reactive, shallowRef } from 'vue';

import {
  activeRun, checkRunIdentity, combineEngineRequests, readStoredPage, requestCancellation, runQuickEngine,
  waitForNextPoll, type EngineRunPlan,
} from './ruleCheckExecution';

import type { GenModelV1RequestOptions } from '@/api/genModelV1Api';
import type { ClearanceReading } from '@/utils/ruleCheckClearance';

import {
  fetchAllRuleCatalogs,
  normalizeRuleRefnoToken,
  type RuleCheckEngine,
  type UnifiedBranRunAllSummary,
  type UnifiedPreciseSummary,
  type UnifiedRoomDiagnostics,
  type UnifiedRuleCatalogRow,
  type UnifiedRuleCheckBatchResult,
  type UnifiedRuleResult,
  type UnifiedRuleViolation,
} from '@/api/ruleCheckApi';
import {
  getRuleCheckRun, listRuleCheckRuns, normalizeStoredBatches, startRuleCheckDelta, startRuleCheckRun, tryQuickRuleRun,
  type CheckRunRecord, type FindingScope, type RuleCheckRequest, type RuleRunStatus,
} from '@/api/ruleCheckRuns';
import { onCurrentProjectPathChange } from '@/lib/currentProject';
import { subscribeGenModelV1GenerationChange } from '@/model-source/genModelV1/serviceLifecycle';
import { batchHasGap, hasCoverageGap, ruleVerdict } from '@/utils/ruleCheckVerdict';

export type RuleCheckEngineFilter = 'all' | RuleCheckEngine;

/** BRAN 拓扑规则的运行范围：单根 BRAN，或全项目逐根。 */
export type RuleCheckBranScope = 'single' | 'all';

export type RuleCheckEngineRunStatus = 'running' | 'done' | 'failed' | 'cancelled';

/** 一次运行里单个引擎的状态；用时是前端计的墙钟时间。 */
export interface RuleCheckEngineRun {
  engine: RuleCheckEngine;
  label: string;
  status: RuleCheckEngineRunStatus;
  startedAt: number | null;
  elapsedMs: number | null;
  rulesRun: number;
  violationTotal: number;
  error: string | null;
}

export const RULE_CHECK_ENGINE_ORDER: RuleCheckEngine[] = ['spatial', 'bran', 'rooms', 'attrs'];

export const RULE_CHECK_DISCIPLINES = ['水工', '布置', '仪控', '通风', '电气'] as const;

export const RULE_CHECK_ENGINE_LABELS: Record<RuleCheckEngineFilter, string> = {
  all: '全部引擎',
  spatial: '空间净距',
  bran: '管道拓扑',
  rooms: '房间语义',
  attrs: '属性/火灾分区',
};

function createInitialState() {
  return {
    clearance: null as (ClearanceReading & { rule: UnifiedRuleCatalogRow; comparison: string }) | null,
    catalog: [] as UnifiedRuleCatalogRow[],
    catalogLoaded: false,
    failedCatalogs: [] as RuleCheckEngine[],
    mode: 'quick' as 'quick' | 'formal',
    resultMode: null as 'quick' | 'formal' | null,
    request: null as RuleCheckRequest | null,
    formalRun: null as CheckRunRecord | null,
    formalHistory: [] as CheckRunRecord[],
    formalHistoryTotal: 0,
    historyError: null as string | null,
    historyLoading: false,
    cancelRequested: false,
    incompletePlan: false,
    detailsLoaded: false,
    detailPage: { offset: 0, count: 0, total: 0, limit: 200, pendingOnly: false },
    loadingPage: false,
    catalogLoading: false,
    catalogError: null as string | null,
    catalogWarnings: [] as string[],

    activeEngine: 'all' as RuleCheckEngineFilter,
    activeDiscipline: 'all' as string,
    searchKeyword: '',
    selectedRuleIds: [] as string[],

    branRefno: '',
    siteZoneScopeText: '',
    attrScopeText: '',
    precise: false,
    branScope: 'single' as RuleCheckBranScope,

    running: false,
    runError: null as string | null,
    runWarnings: [] as string[],
    batches: [] as UnifiedRuleCheckBatchResult[],
    results: [] as UnifiedRuleResult[],
    engineRuns: [] as RuleCheckEngineRun[],
    /** 各引擎后端耗时之和。 */
    totalElapsedMs: 0,
    runStartedAt: null as number | null,
    /** 从点运行到最后一个引擎结束的墙钟时间。 */
    runElapsedMs: 0,
    lastRunAt: null as number | null,
    activeViolationKey: null as string | null,
  };
}

const state = reactive(createInitialState());
const activeController = shallowRef<AbortController | null>(null);
const controllerInFlight = new WeakMap<AbortController, number>();
let lastPlans: EngineRunPlan[] = [];
let planWarnings: string[] = [];
let historySequence = 0;
let pageController: AbortController | null = null;
let pageOptions: GenModelV1RequestOptions = {};
let catalogSequence = 0;
let savedRequestOptions: GenModelV1RequestOptions = {};

function acquireController(controller: AbortController) {
  controllerInFlight.set(controller, (controllerInFlight.get(controller) ?? 0) + 1);
}

function releaseController(controller: AbortController) {
  const remaining = Math.max(0, (controllerInFlight.get(controller) ?? 1) - 1);
  controllerInFlight.set(controller, remaining);
  if (remaining === 0 && activeController.value === controller) {
    activeController.value = null;
    state.running = false;
    state.runElapsedMs = Date.now() - (state.runStartedAt ?? Date.now());
  }
}

export function resetRuleCheckStore() {
  activeController.value?.abort();
  activeController.value = null;
  lastPlans = [];
  planWarnings = [];
  pageController?.abort();
  pageOptions = {};
  historySequence++;
  catalogSequence++;
  savedRequestOptions = {};
  Object.assign(state, createInitialState());
}

function releaseMeasurementReference() {
  state.clearance = null;
}
subscribeGenModelV1GenerationChange(releaseMeasurementReference);
onCurrentProjectPathChange(releaseMeasurementReference);

function isAbortError(err: unknown): boolean {
  return (err as { name?: string } | null)?.name === 'AbortError';
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function parseScopeRefnoList(raw: string): string[] {
  return raw
    .split(/[\s,，;；]+/)
    .map(normalizeRuleRefnoToken)
    .filter(Boolean);
}

export function useRuleCheck() {
  const filteredCatalog = computed<UnifiedRuleCatalogRow[]>(() => {
    const kw = state.searchKeyword.trim().toLowerCase();
    return state.catalog.filter((row) => {
      if (state.activeEngine !== 'all' && row.engine !== state.activeEngine) return false;
      if (state.activeDiscipline !== 'all' && row.discipline !== state.activeDiscipline) return false;
      if (!kw) return true;
      return (
        row.id.toLowerCase().includes(kw)
        || row.title.toLowerCase().includes(kw)
        || row.requirement.toLowerCase().includes(kw)
        || `#${row.issue}`.includes(kw)
        || String(row.issue).includes(kw)
      );
    });
  });

  const engineCounts = computed<Record<RuleCheckEngineFilter, number>>(() => {
    const counts: Record<RuleCheckEngineFilter, number> = {
      all: state.catalog.length,
      spatial: 0,
      bran: 0,
      rooms: 0,
      attrs: 0,
    };
    for (const row of state.catalog) {
      counts[row.engine] += 1;
    }
    return counts;
  });

  const disciplineCounts = computed<Record<string, number>>(() => {
    const counts: Record<string, number> = { all: 0 };
    for (const row of state.catalog) {
      if (state.activeEngine !== 'all' && row.engine !== state.activeEngine) continue;
      counts.all = (counts.all ?? 0) + 1;
      counts[row.discipline] = (counts[row.discipline] ?? 0) + 1;
    }
    return counts;
  });

  const allViolations = computed<UnifiedRuleViolation[]>(() =>
    state.results.flatMap((r) => r.violations),
  );

  const coverageSummary = computed(() => {
    const rows = state.results;
    const passed = rows.filter((r) => ruleVerdict(r) === 'passed');
    const incomplete = rows.filter(hasCoverageGap);
    const pending = rows.flatMap((row) => (row.pendingReviews ?? []).map((pair) => ({ ...pair, ruleId: row.id })));
    const packs = [...new Set(state.batches.map((b) => [b.rulePackRevision, b.rulePackChecksum, b.legacy].join('/')))];
    const mixedPacks = packs.length > 1;
    const run = state.formalRun;
    const incompleteRun = state.incompletePlan || mixedPacks || state.engineRuns.some((r) => r.status !== 'done')
      || state.batches.some(batchHasGap)
      || (run !== null && (run.status !== 'completed' || !run.summary.details_complete || !state.detailsLoaded))
      || !rows.length;
    const manual = rows.filter((r) => ruleVerdict(r) === 'manual_required');
    const excluded = rows.filter((r) => ruleVerdict(r) === 'not_applicable');
    const automaticPassed = !state.running && !incompleteRun && passed.length > 0
      && passed.length + excluded.length + manual.length === rows.length
      && (!run || run.summary.verdict === 'passed')
      && state.batches.every((b) => ['passed', 'not_applicable', 'manual_required'].includes(b.verdict ?? ''));
    return {
      passed, pending, incomplete, mixedPacks, incompleteRun, automaticPassed, manual, excluded,
      allPassed: !state.running && !incompleteRun && passed.length === rows.length
        && (!run || run.summary.verdict === 'passed') && state.batches.every((b) => b.verdict === 'passed'),
    };
  });

  const resultStatus = computed<RuleRunStatus>(() => {
    if (state.formalRun) return state.formalRun.status;
    if (state.running) return 'running';
    if (state.engineRuns.some((r) => r.status === 'cancelled')) return 'cancelled';
    if (state.engineRuns.every((r) => r.status === 'failed')) return 'failed';
    return coverageSummary.value.incompleteRun ? 'degraded' : 'completed';
  });

  const summaryStats = computed(() => {
    let violations = 0;
    let warnings = 0;
    let reminders = 0;
    let semiAuto = 0;
    let firezones = 0;
    let totalReported = 0;
    let uncheckedRules = 0;
    for (const r of state.results) {
      totalReported += r.violationTotal;
      if (hasCoverageGap(r)) {
        uncheckedRules += 1;
      }
      const counts = r.severityCounts;
      if (counts) {
        violations += counts.error ?? 0;
        warnings += counts.warning ?? 0;
        reminders += counts.reminder ?? 0;
        semiAuto += counts.semi_auto ?? 0;
      }
      for (const v of r.violations) {
        if (v.highlightColor) firezones += 1;
        if (counts) continue;
        if (v.severity === 'warning') warnings += 1;
        else if (v.severity === 'reminder') reminders += 1;
        else if (v.severity === 'semi_auto') semiAuto += 1;
        else violations += 1;
      }
    }
    let precise: UnifiedPreciseSummary | null = null;
    const spatialBatch = state.batches.find((b) => b.engine === 'spatial' && (b.precise || b.preciseStatus));
    if (spatialBatch) {
      precise = {
        status: spatialBatch.preciseStatus ?? (spatialBatch.precise ? 'full' : 'failed'),
        refinableRules: 0,
        aabbFindings: 0,
        cleared: 0,
        dedupMerged: 0,
        kept: 0,
        candidates: 0,
        exact: 0,
        unavailable: 0,
        capped: 0,
      };
      for (const r of state.results) {
        if (!r.precise?.refinable) continue;
        precise.refinableRules += 1;
        precise.aabbFindings += r.precise.aabbFindings;
        precise.cleared += r.precise.cleared;
        precise.dedupMerged += r.precise.dedupMerged;
        precise.kept += r.precise.kept;
        precise.candidates += r.precise.candidates;
        precise.exact += r.precise.exact;
        precise.unavailable += r.precise.unavailable;
        precise.capped += r.precise.capped;
      }
      if ((precise.capped > 0 || precise.unavailable > 0) && precise.status === 'full') {
        precise.status = 'partial';
      }
    }
    const runAllBatch = state.batches.find((b) => b.bransTotal !== undefined);
    const branAll: UnifiedBranRunAllSummary | null = runAllBatch
      ? {
        bransTotal: runAllBatch.bransTotal ?? 0,
        bransChecked: runAllBatch.bransChecked ?? 0,
        bransSkipped: runAllBatch.bransSkipped ?? 0,
        bransMissingDb: runAllBatch.bransMissingDb ?? 0,
        bransFailed: runAllBatch.bransFailed ?? 0,
        scopeApplied: runAllBatch.scopeApplied,
      }
      : null;
    const roomBatch = state.batches.find((b) => b.engine === 'rooms' && b.roomDiagnostics);
    const roomDiagnostics: (UnifiedRoomDiagnostics & { roomsCheckedTotal: number }) | null = roomBatch?.roomDiagnostics
      ? {
        ...roomBatch.roomDiagnostics,
        roomsCheckedTotal: roomBatch.results.reduce((acc, r) => acc + r.checkedCount, 0),
      }
      : null;
    return {
      rulesRun: state.results.length,
      checkedRules: state.results.length - uncheckedRules,
      uncheckedRules,
      totalReported: state.formalRun?.summary.total_findings ?? totalReported,
      warnings,
      violations,
      reminders,
      semiAuto,
      firezones,
      precise,
      branAll,
      roomDiagnostics,
    };
  });

  const effectiveRunPlan = computed(() => {
    const explicitEngines: RuleCheckEngine[] = state.activeEngine === 'all'
      ? RULE_CHECK_ENGINE_ORDER
      : [state.activeEngine];
    const explicitSet = new Set(explicitEngines);
    if (state.catalog.length === 0) {
      return {
        runnableCount: 0,
        excludedSelectedCount: 0,
        skippedBranCount: 0,
      };
    }
    const willSkipBran = state.activeEngine === 'all' && state.branScope === 'single' && !state.branRefno.trim();
    const isRunnable = (r: UnifiedRuleCatalogRow) => explicitSet.has(r.engine) && !(willSkipBran && r.engine === 'bran');
    if (state.selectedRuleIds.length > 0) {
      const selectedSet = new Set(state.selectedRuleIds);
      const selectedRows = state.catalog.filter((r) => selectedSet.has(r.id));
      const runnableCount = selectedRows.filter(isRunnable).length;
      return {
        runnableCount,
        excludedSelectedCount: selectedRows.filter((r) => !explicitSet.has(r.engine)).length,
        skippedBranCount: willSkipBran ? selectedRows.filter((r) => r.engine === 'bran').length : 0,
      };
    }
    return {
      runnableCount: filteredCatalog.value.filter(isRunnable).length,
      excludedSelectedCount: 0,
      skippedBranCount: willSkipBran ? filteredCatalog.value.filter((r) => r.engine === 'bran').length : 0,
    };
  });

  async function loadCatalogs(options?: GenModelV1RequestOptions): Promise<void> {
    if (state.catalogLoading) return;
    const seq = ++catalogSequence;
    state.catalogLoading = true;
    state.catalogError = null;
    try {
      const { rules, warnings, failedEngines } = await fetchAllRuleCatalogs(options);
      if (seq !== catalogSequence) return;
      state.failedCatalogs = failedEngines ?? [];
      state.catalog = rules;
      state.catalogWarnings = warnings;
      state.catalogLoaded = true;
    } catch (err) {
      if (seq === catalogSequence) state.catalogError = errorMessage(err);
    } finally {
      if (seq === catalogSequence) state.catalogLoading = false;
    }
  }

  function toggleRuleSelection(ruleId: string) {
    const idx = state.selectedRuleIds.indexOf(ruleId);
    if (idx >= 0) {
      state.selectedRuleIds.splice(idx, 1);
    } else {
      state.selectedRuleIds.push(ruleId);
    }
  }

  function selectAllFiltered(ids?: string[]) {
    const set = new Set(state.selectedRuleIds);
    const list = ids ?? filteredCatalog.value.map((r) => r.id);
    for (const id of list) {
      set.add(id);
    }
    state.selectedRuleIds = Array.from(set);
  }

  function clearRuleSelection() {
    state.selectedRuleIds = [];
  }

  function setBranRefno(refno: string) {
    state.branRefno = refno.trim();
  }

  function appendSiteZoneScopeRefno(refno: string) {
    const normalized = normalizeRuleRefnoToken(refno);
    if (!normalized) return;
    const existing = parseScopeRefnoList(state.siteZoneScopeText);
    if (!existing.includes(normalized)) {
      existing.push(normalized);
    }
    state.siteZoneScopeText = existing.join(', ');
  }

  function appendScopeRefno(refno: string) {
    const normalized = normalizeRuleRefnoToken(refno);
    if (!normalized) return;
    const existing = parseScopeRefnoList(state.attrScopeText);
    existing.push(normalized);
    state.attrScopeText = existing.join(', ');
  }

  function clearResults() {
    if (state.running) return;
    lastPlans = [];
    state.resultMode = null;
    state.request = null;
    state.formalRun = null;
    state.cancelRequested = false;
    state.incompletePlan = false;
    pageController?.abort();
    state.loadingPage = false;
    state.detailPage = createInitialState().detailPage;
    state.detailsLoaded = false;
    state.batches = [];
    state.results = [];
    state.engineRuns = [];
    state.runWarnings = [];
    state.runError = null;
    state.totalElapsedMs = 0;
    state.runElapsedMs = 0;
    state.runStartedAt = null;
    state.activeViolationKey = null;
    planWarnings = [];
  }

  function cancelRun() {
    if (state.resultMode === 'formal') {
      if (state.running && (!state.formalRun || activeRun(state.formalRun))) state.cancelRequested = true;
      return;
    }
    activeController.value?.abort();
    activeController.value = null;
    const now = Date.now();
    for (const run of state.engineRuns) {
      if (run.status !== 'running') continue;
      run.status = 'cancelled';
      run.elapsedMs = now - (run.startedAt ?? now);
    }
    if (state.runStartedAt !== null) state.runElapsedMs = now - state.runStartedAt;
    state.running = false;
  }

  /** 按当前筛选与勾选拆出要跑的引擎；显式只跑 BRAN 却没填 refno 时抛错。 */
  function buildRunPlans(): { plans: EngineRunPlan[]; warnings: string[] } {
    if (state.catalogLoading || state.catalogError || !state.catalog.length) {
      throw new Error('请先重新加载规则目录，已保留勾选项');
    }
    const selectedSet = new Set(state.selectedRuleIds);
    const missing = [...selectedSet].filter((id) => !state.catalog.some((row) => row.id === id));
    if (missing.length) throw new Error(`所选规则目录不可用，请重新加载或清除选择（${missing.join('、')}）`);
    const targetRows = selectedSet.size > 0
      ? state.catalog.filter((r) => selectedSet.has(r.id))
      : filteredCatalog.value;

    const byEngine: Record<RuleCheckEngine, string[]> = {
      spatial: [],
      bran: [],
      rooms: [],
      attrs: [],
    };
    for (const row of targetRows) {
      byEngine[row.engine].push(row.id);
    }

    const explicitEngines: RuleCheckEngine[] = state.activeEngine === 'all'
      ? RULE_CHECK_ENGINE_ORDER
      : [state.activeEngine];

    const warnings: string[] = [];
    const plans: EngineRunPlan[] = [];
    const scopeRefnos = parseScopeRefnoList(state.attrScopeText);
    const siteZoneScope = parseScopeRefnoList(state.siteZoneScopeText);
    const precise = state.precise;
    const runAllForEngine = !selectedSet.size && state.activeDiscipline === 'all' && !state.searchKeyword.trim();
    if (!selectedSet.size && explicitEngines.some((engine) => state.failedCatalogs.includes(engine))) {
      throw new Error('部分规则目录不可用，请重新加载或明确勾选可用规则');
    }
    for (const engine of explicitEngines) {
      const ids = byEngine[engine];
      if (!ids.length && !runAllForEngine) continue;
      const params: RuleCheckRequest = {
        engines: [engine],
        rules: runAllForEngine ? undefined : ids,
        precise: engine === 'spatial' && precise,
        respect_scope: engine === 'bran' && !selectedSet.size && !runAllForEngine,
      };
      let label = RULE_CHECK_ENGINE_LABELS[engine];
      if (engine === 'bran') {
        if (state.branScope === 'single') {
          const bran = normalizeRuleRefnoToken(state.branRefno);
          if (!bran) {
            if (state.activeEngine === 'bran' || selectedSet.size || state.mode === 'formal') {
              throw new Error('请选择管道或输入管道编号，或切换至“全项目”');
            }
            warnings.push('未填管道编号，已跳过管道拓扑规则');
            continue;
          }
          if (!/^\d+_\d+$/.test(bran)) throw new Error('请输入有效的管道编号');
          params.bran_refno = bran;
        } else {
          label = '全项目管道';
        }
      }
      if (engine === 'spatial' || (engine === 'bran' && !params.bran_refno)) {
        if (state.siteZoneScopeText.trim() && (!siteZoneScope.length || !siteZoneScope.every((v) => /^\d+_\d+$/.test(v)))) {
          throw new Error('厂区或分区编号无效，请检查范围');
        }
        if (siteZoneScope.length) params.scope = siteZoneScope;
      }
      if (engine === 'attrs') {
        if (state.attrScopeText.trim() && (!scopeRefnos.length || !scopeRefnos.every((v) => /^\d+_\d+$/.test(v)))) {
          throw new Error('有序选集包含无效构件编号');
        }
        if (ids.includes('hvac-006') && new Set(scopeRefnos).size < 2) {
          if (selectedSet.has('hvac-006')) throw new Error('支吊架间距需要按顺序选择至少两个不同构件');
          if (params.rules) {
            params.rules = params.rules.filter((id) => id !== 'hvac-006');
            warnings.push('支吊架间距需手动选择至少两个构件，本次筛选已跳过');
            if (!params.rules.length) throw new Error('支吊架间距需要按顺序选择至少两个不同构件');
          }
        }
        if (scopeRefnos.length) params.attr_refnos = scopeRefnos;
      }
      plans.push({ engine, label, params });
    }
    if (plans.some((p) => p.params.scope) && plans.some((p) => p.engine === 'rooms')) {
      throw new Error('房间规则不支持厂区或分区范围，请分开执行或清除范围');
    }
    if (plans.some((p) => p.params.scope) && plans.some((p) => p.engine === 'attrs' && !p.params.attr_refnos)) {
      throw new Error('厂区或分区范围不适用于属性规则，请指定属性选集或分开执行');
    }
    if (plans.length === 0) {
      if (byEngine.bran.length > 0 && state.activeEngine === 'all' && state.branScope === 'single' && !state.branRefno.trim()) {
        throw new Error('请输入管道编号，或切换至“全项目”');
      }
      throw new Error('当前筛选或勾选下没有可运行的规则，请调整引擎、专业或关键词');
    }
    return { plans, warnings };
  }

  function mergeBatch(engine: RuleCheckEngine, batch: UnifiedRuleCheckBatchResult) {
    const batches = [...state.batches.filter((b) => b.engine !== engine), batch];
    batches.sort((a, b) => RULE_CHECK_ENGINE_ORDER.indexOf(a.engine) - RULE_CHECK_ENGINE_ORDER.indexOf(b.engine));
    state.batches = batches;
    state.results = batches.flatMap((b) => b.results);
    state.runWarnings = [...new Set([...planWarnings, ...batches.flatMap((b) => b.warnings)])];
    state.totalElapsedMs = batches.reduce((acc, b) => acc + (b.elapsedMs ?? 0), 0);
  }

  /** 跑一个引擎并把结果并入当前结果，返回是否成功。 */
  async function executePlan(
    plan: EngineRunPlan,
    options: GenModelV1RequestOptions,
    signal: AbortSignal,
    shared?: ReturnType<typeof tryQuickRuleRun>,
  ): Promise<boolean> {
    const run = state.engineRuns.find((r) => r.engine === plan.engine);
    if (!run) return false;
    run.status = 'running';
    run.startedAt = Date.now();
    run.elapsedMs = null;
    run.error = null;
    try {
      const batch = await runQuickEngine(plan, options, shared);
      if (signal.aborted) {
        run.status = 'cancelled';
        return false;
      }
      mergeBatch(plan.engine, batch);
      run.status = 'done';
      run.rulesRun = batch.rulesRun;
      run.violationTotal = batch.results.reduce((acc, r) => acc + r.violationTotal, 0);
      return true;
    } catch (err) {
      if (signal.aborted || isAbortError(err)) {
        run.status = 'cancelled';
      } else {
        run.status = 'failed';
        run.error = errorMessage(err);
      }
      return false;
    } finally {
      run.elapsedMs = Date.now() - (run.startedAt ?? Date.now());
    }
  }

  async function runChecks(
    options?: GenModelV1RequestOptions & { onStart?: () => void },
  ): Promise<boolean> {
    const { onStart, ...reqBase } = options ?? {};
    if (state.running && state.resultMode === 'formal') return false;
    let built: { plans: EngineRunPlan[]; warnings: string[] };
    try {
      built = buildRunPlans();
    } catch (err) {
      if (!isAbortError(err)) {
        state.runError = errorMessage(err);
      }
      return false;
    }

    const request = combineEngineRequests(built.plans);
    if (state.mode === 'formal') return runFormal(request, reqBase, onStart);
    try {
      onStart?.();
    } catch (err) {
      state.runError = errorMessage(err);
      return false;
    }
    if (state.running) {
      activeController.value?.abort();
    }
    const controller = new AbortController();
    activeController.value = controller;
    acquireController(controller);
    state.running = true;
    state.runError = null;
    state.runWarnings = [...built.warnings];
    state.resultMode = 'quick';
    state.formalRun = null;
    pageController?.abort();
    state.loadingPage = false;
    state.detailPage = createInitialState().detailPage;
    state.detailsLoaded = false;
    state.request = request;
    state.incompletePlan = built.warnings.length > 0;
    savedRequestOptions = { ...reqBase, identity: reqBase.identity ? { ...reqBase.identity } : undefined, signal: undefined };
    state.batches = [];
    state.results = [];
    state.totalElapsedMs = 0;
    state.runElapsedMs = 0;
    state.runStartedAt = Date.now();
    state.activeViolationKey = null;
    planWarnings = built.warnings;
    lastPlans = built.plans;
    state.engineRuns = built.plans.map((plan) => ({
      engine: plan.engine,
      label: plan.label,
      status: 'running' as const,
      startedAt: state.runStartedAt,
      elapsedMs: null,
      rulesRun: 0,
      violationTotal: 0,
      error: null,
    }));

    const reqOptions: GenModelV1RequestOptions = {
      ...reqBase,
      signal: reqBase.signal ?? controller.signal,
    };

    try {
      // 所有引擎共享一次预检与规则包快照。仅在旧服务缺少该路由时分引擎回退。
      const shared = tryQuickRuleRun(request, reqOptions);
      const outcomes = await Promise.all(built.plans.map((plan) => executePlan(plan, reqOptions, controller.signal, shared)));

      if (!controller.signal.aborted && outcomes.length > 0 && outcomes.every((ok) => !ok)) {
        const failed = state.engineRuns.find((r) => r.status === 'failed');
        if (failed?.error) state.runError = failed.error;
      }
      if (!controller.signal.aborted) state.lastRunAt = Date.now();
      return true;
    } catch (err) {
      if (!isAbortError(err)) {
        state.runError = errorMessage(err);
      }
      return false;
    } finally {
      releaseController(controller);
    }
  }

  /** 单独重跑上一轮里的某个引擎，结果替换该引擎原有的结果。 */
  async function retryEngine(engine: RuleCheckEngine, options?: GenModelV1RequestOptions): Promise<void> {
    if (state.resultMode !== 'quick') return;
    options = { ...options, ...savedRequestOptions, signal: options?.signal };
    const plan = lastPlans.find((p) => p.engine === engine);
    const run = state.engineRuns.find((r) => r.engine === engine);
    if (!plan || !run || run.status === 'running') return;

    const current = activeController.value;
    if (state.running && current) {
      acquireController(current);
      try {
        await executePlan(plan, { ...options, signal: options?.signal ?? current.signal }, current.signal);
      } finally {
        releaseController(current);
      }
      return;
    }

    const controller = new AbortController();
    activeController.value = controller;
    acquireController(controller);
    state.running = true;
    state.runError = null;
    state.runStartedAt = Date.now();
    try {
      await executePlan(plan, { ...options, signal: options?.signal ?? controller.signal }, controller.signal);
      state.lastRunAt = Date.now();
    } finally {
      releaseController(controller);
    }
  }

  async function loadHistory(more = false, options?: GenModelV1RequestOptions) {
    const seq = ++historySequence;
    state.historyError = null;
    state.historyLoading = true;
    try {
      const offset = more ? state.formalHistory.length : 0;
      const page = await listRuleCheckRuns(offset, options);
      if (seq !== historySequence) return;
      state.formalHistory = more ? [...state.formalHistory, ...page.items] : page.items;
      state.formalHistoryTotal = page.total;
    } catch (err) {
      if (seq === historySequence) state.historyError = errorMessage(err);
    } finally {
      if (seq === historySequence) state.historyLoading = false;
    }
  }

  function readRulePage(run: CheckRunRecord, offset: number, filter: FindingScope,
    expected: number | undefined, signal: AbortSignal) {
    if (run !== state.formalRun) throw new Error('批次已切换');
    return readStoredPage(run, offset, { ...pageOptions, signal }, filter, expected);
  }

  async function loadDetailPage(offset: number, pendingOnly = false) {
    const run = state.formalRun;
    if (!run || offset < 0 || !['completed', 'degraded'].includes(run.status)) return;
    pageController?.abort();
    const controller = new AbortController();
    pageController = controller;
    state.loadingPage = true;
    state.runError = null;
    try {
      const page = await readStoredPage(run, offset, { ...pageOptions, signal: controller.signal },
        pendingOnly ? 'pending_review' : undefined);
      if (controller.signal.aborted || state.formalRun !== run) return;
      state.batches = normalizeStoredBatches(run, page.items, state.catalog);
      state.results = state.batches.flatMap((batch) => batch.results);
      state.detailPage = { offset, count: page.items.length, total: page.total,
        limit: page.limit || page.items.length || 200, pendingOnly };
      state.activeViolationKey = null;
      state.detailsLoaded = true;
    } catch (error) {
      if (!controller.signal.aborted) state.runError = errorMessage(error);
    } finally {
      if (pageController === controller) state.loadingPage = false;
    }
  }

  async function runFormal(
    source: string | RuleCheckRequest | { baseline: CheckRunRecord; changed: string[] },
    options: GenModelV1RequestOptions = {},
    onStart?: () => void,
  ): Promise<boolean> {
    if (state.running) return false;
    onStart?.();
    clearResults();
    state.running = true;
    state.runStartedAt = Date.now();
    state.lastRunAt = null;
    state.resultMode = 'formal';
    state.mode = 'formal';
    const controller = new AbortController();
    activeController.value = controller;
    acquireController(controller);
    const requestOptions = { ...options, signal: controller.signal };
    const starting = typeof source !== 'string';
    const delta = starting && 'baseline' in source;
    state.request = starting && !delta ? source : null;
    try {
      let run = !starting ? await getRuleCheckRun(source, requestOptions)
        : delta ? await startRuleCheckDelta(source.baseline, source.changed, requestOptions)
          : await startRuleCheckRun(source, requestOptions);
      const id = starting ? run.run_id : source;
      checkRunIdentity(run, id, options);
      requestOptions.identity = { project: run.project, mdb: run.mdb, namespace: run.namespace };
      while (!controller.signal.aborted) {
        checkRunIdentity(run, id, requestOptions);
        state.formalRun = run;
        state.request = {
          engines: run.engines, rules: run.rules, scope: run.scope,
          bran_refno: run.bran_refno, attr_refnos: run.attr_refnos,
          precise: run.precise, respect_scope: run.respect_scope,
        };
        state.runWarnings = [...new Set([...(run.warnings ?? []), ...(run.summary.degraded_reasons ?? [])])];
        if (!activeRun(run)) break;
        if (!state.cancelRequested) await waitForNextPoll(controller.signal);
        if (controller.signal.aborted) return false;
        if (state.cancelRequested) {
          try {
            run = await requestCancellation(run, requestOptions);
          } catch (error) {
            state.runError = `取消未确认，将继续查询批次。${errorMessage(error)}`;
          } finally {
            if (!controller.signal.aborted) state.cancelRequested = false;
          }
        } else {
          run = await getRuleCheckRun(id, requestOptions);
        }
      }
      if (controller.signal.aborted) return false;
      state.runError = run.error ?? null;
      state.totalElapsedMs = run.elapsed_ms;
      state.lastRunAt = Date.parse(run.finished_at ?? run.created_at);
      if (run.status === 'completed' || run.status === 'degraded') {
        pageOptions = { ...requestOptions, signal: undefined };
        if (run.summary.rule_results?.length) {
          state.batches = normalizeStoredBatches(run, [], state.catalog);
          state.results = state.batches.flatMap((batch) => batch.results);
          state.detailsLoaded = true;
        } else {
          // Only pre-summary archives require an explicitly page-scoped fallback.
          await loadDetailPage(0);
        }
        if (controller.signal.aborted || !state.detailsLoaded) return false;
      }
      return true;
    } catch (error) {
      if (!controller.signal.aborted) state.runError = errorMessage(error);
      return false;
    } finally {
      if (activeController.value === controller) {
        state.cancelRequested = false;
        releaseController(controller);
        if (state.formalRun) state.runElapsedMs = state.formalRun.elapsed_ms;
      }
    }
  }

  return {
    state,
    filteredCatalog,
    coverageSummary,
    resultStatus,
    loadHistory,
    loadDetailPage,
    readRulePage,
    runFormal,
    effectiveRunPlan,
    engineCounts,
    disciplineCounts,
    allViolations,
    summaryStats,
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
  };
}
