<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';

import { TriangleAlert as TriangleAlertIcon, CheckCircle2, ChevronDown, ChevronRight, CircleAlert, ClipboardList, Download, Filter, RotateCcw, Search, X } from 'lucide-vue-next';

import RuleFindingDetail from './RuleFindingDetail.vue';

import type { UnifiedRuleResult } from '@/api/ruleCheckApi';
import type { RuleViewSnapshot } from '@/utils/ruleCheckExport';

import { deltaSummary, hasCompleteRuleEvidence, ruleCheckReportUrl } from '@/api/ruleCheckRuns';
import { parseScopeRefnoList, useRuleCheck } from '@/composables/useRuleCheck';
import { countFor, highest, pendingCount, ruleKey, severityNames, severityOrder, useRuleResultNavigation, type ResultKind } from '@/composables/useRuleResultNavigation';
import { useSelectionStore } from '@/composables/useSelectionStore';
import { buildRuleCheckCsv, buildRuleCheckJson, formatExportTimestamp, triggerTextDownload } from '@/utils/ruleCheckExport';
import { describeRuleCheckError, formatRuleCheckDuration } from '@/utils/ruleCheckResultView';
import { coverageText, hasCoverageGap, ruleVerdict, runStatusLabels, storedVerdictLabel, verdictLabels } from '@/utils/ruleCheckVerdict';

const emit = defineEmits<{ clear: []; rerun: []; delta: [changed: string[]]; manual: []; formal: []; catalog: [] }>();
const store = useRuleCheck();
const { state, summaryStats, coverageSummary, resultStatus, loadDetailPage, retryEngine } = store;
const nav = useRuleResultNavigation(store);
const { keyword, discipline, severity, status, categories, group, activeKey } = nav;
const scroll = ref<HTMLElement | null>(null);
const filters = ref(false);
const armed = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
let anchor: HTMLElement | null = null;
let scrollTop = 0;
const run = computed(() => state.formalRun);
const selection = useSelectionStore();
const changed = ref('');
const changedIds = computed(() => [...new Set(parseScopeRefnoList(changed.value))]);
const validChange = computed(() => changedIds.value.length && changedIds.value.every(id => /^[1-9]\d*_[1-9]\d*$/.test(id)));
function fillChanges() {
  changed.value = (selection.selectedRefnos?.value?.length
    ? selection.selectedRefnos.value : [selection.selectedRefno.value]).filter(Boolean).join(' ');
}
const pagedLegacy = computed(() => !!run.value && !run.value.summary.rule_results?.length);
const unknown = computed(() => state.batches.some(b => b.legacy));
const fireColor = (row: UnifiedRuleResult) => {
  if (row.engine !== 'attrs') return undefined;
  if (row.id.toLowerCase() === 'elec-043') return 'yellow';
  if (row.id.toLowerCase() === 'elec-042') return 'red';
  return undefined;
};
const hits = computed(() => state.results.filter(r => r.violationTotal > 0));
const gaps = computed(() => state.results.filter(hasCoverageGap));
const pending = computed(() => run.value?.summary.pending_count ?? state.results.reduce((sum, r) => sum + pendingCount(r), 0));
const disciplines = computed(() => [...new Set(state.results.map(r => r.discipline))]);
const failed = computed(() => state.engineRuns.filter(r => r.status === 'failed'));
const available = computed(() => run.value?.durable && run.value.summary.details_complete
  && ['completed', 'degraded'].includes(run.value.status) && !!run.value.summary.rule_results?.length);
const completed = computed(() => state.engineRuns.filter(r => r.status === 'done').length);
const spatial = computed(() => state.batches.find(b => b.engine === 'spatial'));
const treeWarning = computed(() => {
  const tree = spatial.value?.treeState?.toLowerCase();
  if (!tree || ['ready','readyempty'].includes(tree)) return '';
  return '空间净距索引' + (tree === 'building' ? '构建中' : '未就绪') + '，结果可能不完整';
});
const precision = computed(() => summaryStats.value.precise);
const branches = computed(() => summaryStats.value.branAll);
const room = computed(() => summaryStats.value.roomDiagnostics);
const incomplete = computed(() => coverageSummary.value.incompleteRun);
const trimmed = computed(() => !run.value && state.results.some(r => r.truncated || r.violationTotal > r.violations.length || pendingCount(r) > (r.pendingReviews?.length ?? 0)));
const activeFilters = computed(() => discipline.value !== 'all' || severity.value !== 'all' || status.value !== 'violation');
const severityLabels = { ...severityNames, all: '全部级别' };
const statuses = [
  ['violation', '有检出'], ['pending_review', '待复核'], ['coverage', '覆盖不完整'],
  ['passed', '已通过'], ['not_applicable', '不适用'], ['manual_required', '需手动选择'], ['all', '全部状态'],
];
const hint = computed(() => {

  if (state.engineRuns.some(r => r.status === 'cancelled') || run.value?.status === 'cancelled') return '校验已取消';
  if (resultStatus.value === 'failed') return '执行失败，无法判断覆盖';
  if (failed.value.length) return failed.value.length + ' 个引擎未完成';
  if (pagedLegacy.value) return '旧批次仅按当前页归类，覆盖未知';
  if (unknown.value) return '历史覆盖未知，需重新校验';
  if (coverageSummary.value.mixedPacks) return '规则包版本不同，请重新校验';
  if (gaps.value.length) return gaps.value.length + ' 条规则覆盖不完整';
  if (incomplete.value) return '批次覆盖不完整，请查看校验信息';
  return '';
});
const openInfo = ref(false);
function selectStatus(value: string) {
  status.value = value;
  severity.value = 'all';
  if (value !== 'violation') filters.value = true;
}
function clearFilters() {
  keyword.value = '';
  discipline.value = 'all';
  selectStatus('violation');
  filters.value = false;
}
function categoryKind(row: UnifiedRuleResult): ResultKind {
  if (status.value === 'pending_review') return 'pending_review';
  if (status.value === 'coverage') return 'coverage';
  if (row.violationTotal) return 'violation';
  return pendingCount(row) ? 'pending_review' : 'coverage';
}
function count(row: UnifiedRuleResult) {
  const kind = categoryKind(row);
  if (kind === 'coverage') return hasCoverageGap(row) ? '查看' : verdictLabels[ruleVerdict(row)];
  return kind === 'pending_review' ? pendingCount(row) : countFor(row, severity.value);
}
function open(row: UnifiedRuleResult, event: Event) {
  scrollTop = scroll.value?.scrollTop ?? 0;
  anchor = event.currentTarget as HTMLElement;
  nav.open(row, categoryKind(row));
}
async function back() {
  nav.close();
  await nextTick();
  if (scroll.value) scroll.value.scrollTop = scrollTop;
  anchor?.focus({ preventScroll: true });
}
function clear() {
  if (armed.value) { emit('clear'); return; }
  armed.value = true;
  timer = setTimeout(() => { armed.value = false; }, 3000);
}
onBeforeUnmount(() => clearTimeout(timer));
watch([status, discipline, severity, keyword], () => { if (scroll.value) scroll.value.scrollTop = 0; });
function move(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  const items = Array.from(scroll.value?.querySelectorAll<HTMLButtonElement>('[data-category]') ?? []);
  if (!items.length) return;
  event.preventDefault();
  const i = items.findIndex(el => el === document.activeElement);
  items[Math.max(0, Math.min(items.length - 1, i + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
}

function exportView(format: 'json' | 'csv') {
  const summaryOnly = !!run.value && !pagedLegacy.value;
  const rows = categories.value;
  const violations = rows.filter(r => categoryKind(r) === 'violation').flatMap(r => r.violations)
    .filter(v => severity.value === 'all' || v.severity === severity.value);
  const filtered = violations.length < store.allViolations.value.length || rows.length < state.results.length;
  const partial = state.engineRuns.some(r => r.status === 'failed' || r.status === 'cancelled');
  const snapshot: RuleViewSnapshot = {
    mode: state.resultMode, runId: run.value?.run_id, page: pagedLegacy.value ? { ...state.detailPage } : undefined,
    status: resultStatus.value, request: state.request, engineRuns: state.engineRuns,
    filters: { severity: severity.value, keyword: keyword.value, disciplines: discipline.value === 'all' ? [] : [discipline.value] },
    foldExactDuplicates: false, foldedRuleKeys: [], totalCount: summaryStats.value.totalReported,
    retainedCount: store.allViolations.value.length, exportedCount: violations.length, pendingCount: pending.value,
    truncated: trimmed.value, coverageComplete: !incomplete.value, geometryCoverageVersion: state.batches[0]?.geometryCoverageVersion,
    coverageNotes: rows.map(r => r.id + ' · ' + count(r) + ' · ' + coverageText(r)),
    detailsComplete: !summaryOnly && !trimmed.value && !state.running && !pagedLegacy.value && !partial && !filtered
      && state.batches.length > 0 && state.batches.every(b => b.detailsComplete),
    omissionReason: summaryOnly ? 'summary_only' : pagedLegacy.value ? 'current_page' : trimmed.value ? 'preview_limit'
      : partial ? 'incomplete_run' : filtered ? 'view_filter' : undefined,
    rulePackRevision: state.batches[0]?.rulePackRevision, rulePackChecksum: state.batches[0]?.rulePackChecksum,
    deltaSummary: run.value ? deltaSummary(run.value) : undefined,
    baselineRunId: run.value?.delta_stats?.baseline_run_id,
    watermarks: run.value?.watermarks,
    error: state.runError, categoryStatus: status.value,
  };
  const content = format === 'csv' ? buildRuleCheckCsv(violations, snapshot, summaryOnly ? rows : undefined) : buildRuleCheckJson({
    snapshot, summary: { ...summaryStats.value, totalElapsedMs: state.totalElapsedMs },
    warnings: [...state.catalogWarnings, ...state.runWarnings], batches: state.batches, results: rows, violations,
  });
  triggerTextDownload(content, 'rule-check-view-' + formatExportTimestamp() + '.' + format,
    format === 'csv' ? 'text/csv;charset=utf-8;' : 'application/json;charset=utf-8;');
}
</script>

<template>
  <RuleFindingDetail v-if="group" :nav="nav" @back="back" @formal="emit('formal')" @manual="emit('manual')" />
  <section v-show="!group" ref="scroll" class="overview" data-testid="rule-check-result-list" aria-label="按规则归类的校验结果">
    <div v-if="state.resultMode" class="summary" data-testid="rule-check-overview">
      <div class="row top">
        <strong><b>{{ summaryStats.totalReported }}</b> 项检出</strong>
        <span>涉及 {{ hits.length }} 条规则</span>
        <button class="link ml-auto" type="button" data-testid="rule-check-clear-btn" :disabled="state.running" @click="clear">
          {{ armed ? '确认清空' : '清空' }}
        </button>
      </div>
      <div class="caption" data-testid="rule-check-run-meta">
        {{ state.resultMode === 'quick' ? '快速检查' : '正式校验' }} · 共运行 {{ summaryStats.rulesRun }} 条
        <span v-if="!state.running"> · 用时 {{ formatRuleCheckDuration(state.runElapsedMs) }}</span>
      </div>
      <p v-if="run?.delta_stats && !state.running" data-testid="rule-check-delta-summary" class="note">
        {{ deltaSummary(run) }}<br />基线 {{ run.delta_stats.baseline_run_id || '未知' }} · 变更 {{ run.delta_stats.changed_count }} 件
      </p>
      <button v-if="hint && !state.running" type="button" class="alert row" :data-testid="unknown && !failed.length && resultStatus !== 'cancelled' ? 'rule-check-legacy' : 'rule-check-incomplete-summary'"
        @click="gaps.length ? selectStatus('coverage') : openInfo = !openInfo">
        <TriangleAlertIcon class="icon" /><span>{{ hint }}</span><ChevronRight class="icon ml-auto" />
      </button>
      <p v-if="treeWarning" class="alert" data-testid="rule-check-tree-state-warning">{{ treeWarning }}</p>
      <button v-if="pending" type="button" class="pending row" data-testid="rule-check-pending" @click="selectStatus('pending_review')">
        <ClipboardList class="icon" />待复核 {{ pending }} 对 <ChevronRight class="icon ml-auto" />
      </button>
      <div v-if="trimmed" class="note" data-testid="rule-check-truncated-notice">共 {{ summaryStats.totalReported }} 项，预览保留 {{ store.allViolations.value.length }} 项。<button type="button" class="link" @click="emit('formal')">执行正式校验</button></div>
    </div>
    <div v-for="failure in failed" :key="failure.engine" class="failure" data-testid="rule-check-engine-failure">
      <strong>{{ failure.label }} 没有跑完</strong>
      <button type="button" class="link float-right" :data-testid="'rule-check-engine-failure-retry-' + failure.engine" @click="retryEngine(failure.engine)">
        <RotateCcw class="icon inline" /> 重试
      </button>
      <p>{{ describeRuleCheckError(failure.error ?? '') }}</p>
      <p v-if="completed">其余 {{ completed }} 个引擎的结果照常显示</p>
    </div>

    <template v-if="state.results.length">
      <div class="bar">
        <div class="row">
          <label class="search row">
            <Search class="icon" />
            <input v-model="keyword" data-testid="rule-check-result-search" aria-label="搜索问题分类" placeholder="搜索规则名称或编号" />
            <button v-if="keyword" type="button" aria-label="清除关键词" @click="keyword = ''"><X class="icon" /></button>
          </label>
          <button type="button" class="filter row" data-testid="rule-check-filter-toggle" aria-label="筛选结果" :aria-expanded="filters"
            :class="activeFilters ? 'selected' : ''" @click="filters = !filters">
            <Filter class="icon" />筛选
          </button>
        </div>
        <div v-if="filters" class="filters" data-testid="rule-check-filter-tray">
          <select v-model="discipline" aria-label="按专业筛选">
            <option value="all">全部专业</option><option v-for="d in disciplines" :key="d" :value="d">{{ d }}</option>
          </select>
          <select v-model="severity" aria-label="按严重度筛选" :disabled="status !== 'violation'">
            <option value="all">全部级别</option><option v-for="s in severityOrder" :key="s" :value="s">{{ severityLabels[s] }}</option>
          </select>
          <select :value="status" aria-label="按检查状态筛选" @change="selectStatus(($event.target as HTMLSelectElement).value)">
            <option v-for="[value,label] in statuses" :key="value" :value="value">{{ label }}</option>
          </select>
          <button type="button" class="link" @click="clearFilters">重置筛选</button>
        </div>
        <button v-else-if="activeFilters" type="button" class="link mt-1" @click="clearFilters">已筛选 · 清除筛选</button>
      </div>
      <div v-if="categories.length" class="groups" @keydown="move">
        <button v-for="item in categories" :key="ruleKey(item)" data-category type="button"
          :data-testid="'rule-check-category-' + item.id" class="category"
          :class="activeKey === ruleKey(item) ? 'active' : ''" :title="item.title" @click="open(item, $event)">
          <span class="dot" :class="categoryKind(item) === 'violation' ? fireColor(item) ?? (severity === 'all' ? highest(item) : severity) : 'neutral'" />
          <span class="title">{{ item.title }}</span>
          <span class="meta">{{ item.id }} · {{ item.discipline }}<template v-if="categoryKind(item) === 'violation'"> · {{ severityNames[severity === 'all' ? highest(item) : severity] }}</template><template v-if="hasCoverageGap(item)"> · {{ item.coverageUnknown || !item.verdict ? '覆盖未知' : '有缺口' }}</template></span>
          <span class="number">{{ count(item) }}</span><ChevronRight class="icon chevron" />
        </button>
      </div>
      <div v-else-if="activeFilters || keyword" class="empty">没有匹配的规则<br /><button type="button" class="link" @click="clearFilters">清除结果筛选</button></div>
      <div v-else-if="coverageSummary.automaticPassed" class="empty positive" data-testid="rule-check-all-passed">
        <CheckCircle2 />{{ coverageSummary.allPassed ? summaryStats.rulesRun + ' 条规则全部通过' : '自动规则检查通过' }}
        <button type="button" class="link" @click="selectStatus('passed')">查看通过的规则</button>
      </div>
      <div v-else-if="!state.running" class="empty" data-testid="rule-check-unchecked-summary">
        {{ pending ? '有待复核项，尚不能确认通过' : incomplete ? gaps.length + ' 条检查不完整 · ' + coverageSummary.passed.length + ' 条通过' : '当前范围没有适用的自动规则' }}
        <button class="link" type="button" @click="selectStatus('all')">查看全部规则状态</button>
      </div>
      <button v-if="coverageSummary.manual.length" type="button" class="note link" @click="emit('manual')">支吊架间距需按序点选 · 单独检查</button>
    </template>
    <div v-else-if="!state.running && !failed.length" class="empty">
      <p v-if="!state.resultMode" data-testid="rule-check-empty-not-run">未勾选时运行筛选出的 {{ store.effectiveRunPlan.value.runnableCount }} 条规则</p>
      <CircleAlert class="icon" />{{ state.resultMode ? '没有可显示的规则结果' : '请选择规则并执行校验' }}
      <button type="button" class="link" @click="emit('catalog')">查看规则目录</button>
    </div>
    <div v-if="pagedLegacy" class="note" data-testid="rule-check-legacy-page">
      当前页 {{ state.detailPage.count }} 项 · 共 {{ state.detailPage.total }} 项
      <button class="link" type="button" :disabled="state.loadingPage || !state.detailPage.offset" @click="loadDetailPage(Math.max(0, state.detailPage.offset - state.detailPage.limit))">上一页</button>
      <button class="link" type="button" :disabled="state.loadingPage || state.detailPage.offset + state.detailPage.count >= state.detailPage.total" @click="loadDetailPage(state.detailPage.offset + state.detailPage.count)">下一页</button>
    </div>
    <details v-if="run?.durable && !state.running" class="extra" data-testid="rule-check-delta">
      <summary class="row"><RotateCcw class="icon" />按变更构件复核<ChevronDown class="icon ml-auto" /></summary>
      <div class="info">
        <template v-if="hasCompleteRuleEvidence(run)">
          <p>以当前批次为基线，沿用原规则与范围。请列出全部变更构件，条件不满足时服务会回退全量重算。</p>
          <label class="block">变更构件编号
            <textarea v-model="changed" class="block w-full rounded border p-1" rows="2" placeholder="多个编号用逗号或空格分隔" />
          </label>
          <p v-if="changed && !validChange" role="alert">请填写有效构件编号，不能直接使用隐式直管段。</p>
          <div class="row">
            <button type="button" class="link" @click="fillChanges">读取选中</button>
            <button type="button" class="link" :disabled="!validChange" data-testid="rule-check-delta-run"
              @click="emit('delta', changedIds)">
              发起正式复核（{{ changedIds.length }}）
            </button>
          </div>
        </template>
        <p v-else>此批次覆盖不完整，无法用作增量基线。请按原范围重新校验。</p>
      </div>
    </details>
    <details v-if="state.resultMode" :open="openInfo" class="extra" @toggle="openInfo = ($event.target as HTMLDetailsElement).open">
      <summary data-testid="rule-check-warnings-toggle" class="row">
        <ClipboardList class="icon" />校验信息
        <span class="ml-auto">{{ state.runWarnings.length ? state.runWarnings.length + ' 条提示' : runStatusLabels[resultStatus] }}</span><ChevronDown class="icon" />
      </summary>
      <div class="info">
        <div v-if="run" data-testid="rule-check-formal-batch">
          {{ run.run_id }} · {{ run.project }} / {{ run.mdb }} / {{ run.namespace }}
          <p>{{ storedVerdictLabel(run) }} · {{ run.durable ? '持久存储' : '临时存储' }}</p>
          <button type="button" data-testid="rule-check-rerun" class="link" :disabled="state.running" @click="emit('rerun')">按原范围重新校验（当前规则包）</button>
        </div>
        <p v-if="state.batches[0]?.rulePackRevision != null" data-testid="rule-check-pack">规则包 v{{ state.batches[0].rulePackRevision }} · {{ state.batches[0].rulePackChecksum?.slice(0,12) }}</p>
        <p v-if="state.request?.scope?.length">范围 {{ state.request.scope.join('、') }}</p>
        <p v-if="state.request?.bran_refno">管道 {{ state.request.bran_refno }}</p>
        <p v-if="state.request?.attr_refnos?.length">选集 {{ state.request.attr_refnos.join(' → ') }}</p>
        <details v-if="run?.watermarks?.length"><summary>模型水位</summary><p v-for="(watermark,i) in run.watermarks" :key="i">{{ watermark }}</p></details>
        <p v-if="spatial?.scopeApplied?.length">空间范围 {{ spatial.scopeApplied.join('、') }}</p>
        <p v-if="precision" data-testid="rule-check-precise-summary">
          {{ precision.status === 'failed' ? '精确复核未生效' : precision.status === 'partial' ? '精确复核（部分精算）' : '精确复核' }}
          · 估算 {{ precision.aabbFindings }} · 已精算 {{ precision.exact }} 对 · 缺网格 {{ precision.unavailable }} 对
          · 超限未算 {{ precision.capped }} 对 <span v-if="!unknown && precision.exact >= precision.cleared">· 精算剔除 {{ precision.cleared }}</span> · 合并 {{ precision.dedupMerged }} · 保留 {{ precision.kept }}
        </p>
        <p v-if="branches" data-testid="rule-check-bran-all-summary">
          {{ branches.scopeApplied?.length || state.request?.scope?.length ? '范围内管道' : '全项目管道' }} · 已检 {{ branches.bransChecked }} / {{ branches.bransTotal }} 根 · 不适用 {{ branches.bransSkipped }} 根
          · 缺依赖库 {{ branches.bransMissingDb }} 根 · 读取失败 {{ branches.bransFailed }} 根
        </p>
        <p v-if="room" data-testid="rule-check-room-diagnostics">
          房间语义 {{ room.electricalRoomsMatched }} 间命中 · 有边界 {{ room.roomsWithBounds }} / {{ room.roomsTotal }} 间
          <span v-if="room.topEquipmentSuffixes.length">常见设备后缀 {{ room.topEquipmentSuffixes.map(e => e.suffix + '(' + e.count + ')').join('、') }}</span>
        </p>
        <ul data-testid="rule-check-warnings-list"><li v-for="(w,i) in state.runWarnings" :key="i">{{ describeRuleCheckError(w) }}</li></ul>
      </div>
    </details>
    <details v-if="state.resultMode && !state.running" class="extra">
      <summary class="row" data-testid="rule-check-export-toggle"><Download class="icon" />导出报告<ChevronDown class="icon ml-auto" /></summary>
      <div class="info">
        <div class="row">
          当前视图{{ run && !pagedLegacy ? '分类摘要' : '快照' }}
          <button v-for="fmt in (['csv','json'] as const)" :key="fmt" type="button" class="link" :data-testid="'rule-check-export-' + fmt + '-btn'" @click="exportView(fmt)">{{ fmt.toUpperCase() }}</button>
        </div>
        <div v-if="run && available" class="row">
          全量明细
          <iframe name="rule-report-file" title="正式报告下载" hidden />
          <a v-for="fmt in (['json','csv'] as const)" :key="fmt" class="link" :data-testid="'rule-check-report-' + fmt"
            :href="ruleCheckReportUrl(run, fmt)" :download="'rule-check-' + run.run_id + '.' + fmt" target="rule-report-file">{{ fmt.toUpperCase() }}</a>
        </div>
        <p v-else-if="run">此批次未完整留档，不能下载全量报告。</p>
      </div>
    </details>
  </section>
</template>

<style scoped>
.overview{min-height:0;overflow:auto;flex:1;line-height:1.55;background:var(--background,#fff);color:inherit}
.row{display:flex;align-items:center;gap:6px}
.icon{width:14px;height:14px;flex:none}
.summary,.bar,.info,.failure,.note{padding:9px 12px}
.top b{font-size:21px;line-height:1.3;letter-spacing:-.04em;color:var(--workbench-accent,#0758ab)}
.top strong{font-size:13px}
.caption,.meta,.extra summary span{font-size:11px;color:#56708a}
.caption{margin-top:2px}
.alert,.pending,.failure{color:#944213;background:#fff5e7}
.alert,.pending{width:100%;padding:6px 8px;margin-top:7px;text-align:left;border-radius:4px}
.pending{background:#edf4ff;color:#1d5190}
.bar{padding-top:5px;position:sticky;top:0;background:white;border-bottom:1px solid #dfe6ed;z-index:1}
.search,.filter,select{border:1px solid #ccd7e5;border-radius:4px;min-height:30px;padding:3px 7px;background:white}
.search{flex:1;min-width:0;color:#536c85}
.search input{width:100%;min-width:0;color:#1d3346;background:transparent;outline:none}
.search:focus-within,.selected{border-color:#1973c9;background:#f2f8ff}
.filters{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:7px}
.filters select{min-width:0}
.link{color:#085fb3;font-weight:500;padding:3px 1px}
.link:hover{text-decoration:underline}
.category{display:grid;width:100%;align-items:center;grid-template-columns:7px minmax(0,1fr) auto 13px;gap:3px 8px;padding:11px 10px;text-align:left;border-bottom:1px solid #e6ecf1}
.category:hover,.category.active{background:#eff6ff}
.category.active{box-shadow:inset 3px 0 #1266c3}
.dot{width:7px;height:7px;border-radius:50%;background:#7b8da3}
.yellow{background:#eab308}.red,.violation{background:#d64234}.warning{background:#da900a}.reminder{background:#2470c8}.semi_auto{background:#8457cf}
.category .title,.meta{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;grid-column:2}
.category .title{font-size:13px;line-height:1.45;font-weight:600}
.meta{grid-row:2}
.number,.chevron{grid-row:1/3}
.number{grid-column:3;font-weight:650;font-size:14px;font-variant-numeric:tabular-nums}
.chevron{grid-column:4;color:#7389a1}
.extra{border-bottom:1px solid #e3e9f0}
.extra summary{list-style:none;cursor:pointer;padding:10px 12px;font-weight:500}
.extra summary:hover{background:#f6f9fc}
.extra[open]>summary>.icon:last-child{transform:rotate(180deg)}
.info{background:#f7f9fc;overflow-wrap:anywhere}
.info>*+*,.info li{margin-top:6px}
.empty{display:flex;align-items:center;flex-direction:column;padding:24px 10px;gap:7px;text-align:center}
.positive{color:#137052}
.overview :is(button,summary,a):focus-visible{outline:2px solid #176bbd;outline-offset:-2px}
</style>
