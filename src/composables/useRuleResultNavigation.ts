import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue';

import type { RuleCheckSeverity, UnifiedRuleResult, UnifiedRuleViolation } from '@/api/ruleCheckApi';
import type { FindingScope } from '@/api/ruleCheckRuns';
import type { useRuleCheck } from '@/composables/useRuleCheck';

import { normalizeRuleRefnoToken } from '@/api/ruleCheckApi';
import { normalizeStoredBatches } from '@/api/ruleCheckRuns';
import { hasCoverageGap, reasonLabel, ruleVerdict } from '@/utils/ruleCheckVerdict';

export type ResultKind = FindingScope['kind'] | 'coverage';
export const severityNames = { violation: '违规', warning: '警告', reminder: '提醒', semi_auto: '半自动' };
export const severityOrder: RuleCheckSeverity[] = ['violation', 'warning', 'reminder', 'semi_auto'];
export const pageSize = 50;
export const ruleKey = (row: UnifiedRuleResult) => row.engine + ':' + row.id;
export const pendingCount = (row: UnifiedRuleResult) => row.coverage?.pending ?? row.pendingReviews?.length ?? 0;
const wireSeverity = (s: RuleCheckSeverity) => s === 'violation' ? 'error' : s;

export function countFor(row: UnifiedRuleResult, severity: RuleCheckSeverity | 'all') {
  if (severity === 'all') return row.violationTotal;
  if (row.severityCounts && Object.keys(row.severityCounts).length) {
    return row.severityCounts[wireSeverity(severity)] ?? row.severityCounts[severity] ?? 0;
  }
  if (row.severity && !row.violations.length) return row.severity === severity ? row.violationTotal : 0;
  return row.violations.filter(v => v.severity === severity).length;
}

export function highest(row: UnifiedRuleResult) {
  return severityOrder.find(s => countFor(row, s)) ?? row.severity ?? 'violation';
}

export function pendingItems(row: UnifiedRuleResult, runId?: string): UnifiedRuleViolation[] {
  return (row.pendingReviews ?? []).map((pair, i) => ({
    key: runId && pair.seq != null ? runId + ':' + pair.seq : ruleKey(row) + ':pending:' + (pair.seq ?? i),
    engine: row.engine, ruleId: row.id, title: row.title, discipline: row.discipline,
    issue: row.issue, requirement: row.requirement,
    sourceLabel: pair.source_refno, targetLabel: pair.target_refno, severity: 'semi_auto',
    measuredMm: pair.measured_mm, accuracy: 'aabb', unit: 'mm',
    highlightRefnos: [pair.source_refno, pair.target_refno].map(normalizeRuleRefnoToken).filter(Boolean),
    detail: reasonLabel(pair.reason), pendingReason: pair.reason, seq: pair.seq, fingerprint: pair.fingerprint,
  }));
}

type Group = {
  row: UnifiedRuleResult;
  kind: ResultKind;
  total: number;
  available: number;
  severity: RuleCheckSeverity | 'all';
};
type Page = { offset: number; items: UnifiedRuleViolation[] };

export function useRuleResultNavigation(store: ReturnType<typeof useRuleCheck>) {
  const { state } = store;
  const keyword = ref('');
  const discipline = ref('all');
  const severity = ref<RuleCheckSeverity | 'all'>('all');
  const status = ref('violation');
  const group = shallowRef<Group | null>(null);
  const index = ref(0);
  const page = shallowRef<Page>({ offset: 0, items: [] });
  const loading = ref(false);
  const error = ref('');
  const activeKey = ref('');
  const current = computed(() => page.value.items[index.value - page.value.offset]);
  const formal = computed(() => !!state.formalRun?.summary.rule_results?.length);
  const results = computed(() => state.results.filter(row => {
    const q = keyword.value.trim().toLowerCase();
    return (discipline.value === 'all' || row.discipline === discipline.value)
      && (!q || [row.id, row.title, row.discipline, '#' + row.issue].some(v => v.toLowerCase().includes(q)));
  }));
  const categories = computed(() => results.value.filter(row => {
    if (status.value === 'violation') return countFor(row, severity.value) > 0;
    if (status.value === 'coverage') return hasCoverageGap(row);
    if (status.value === 'pending_review') return pendingCount(row) > 0;
    return status.value === 'all' || ruleVerdict(row) === status.value;
  }).sort((a, b) => {
    const priority = (r: UnifiedRuleResult) => r.violationTotal ? severityOrder.indexOf(highest(r)) : severityOrder.length;
    return priority(a) - priority(b) || countFor(b, severity.value) - countFor(a, severity.value)
      || a.id.localeCompare(b.id, undefined, { numeric: true }) || a.engine.localeCompare(b.engine);
  }));

  let controller: AbortController | undefined;
  let request = 0;
  const pages = new Map<number, Promise<Page>>();
  const bounds = new Map<number, { first: number; last: number }>();
  function close() {
    controller?.abort();
    controller = undefined;
    request++;
    pages.clear();
    bounds.clear();
    group.value = null;
    page.value = { offset: 0, items: [] };
    index.value = 0;
    error.value = '';
    loading.value = false;
    state.activeViolationKey = null;
  }

  function reset() {
    close();
    keyword.value = '';
    discipline.value = 'all';
    severity.value = 'all';
    status.value = 'violation';
    activeKey.value = '';
  }

  function fetchPage(g: Group, offset: number, signal: AbortSignal): Promise<Page> {
    const cached = pages.get(offset);
    if (cached) return cached;
    const run = state.formalRun;
    const { row, kind } = g;
    if (kind === 'coverage') return Promise.resolve({ offset, items: [] });
    if (!formal.value || !run) {
      const items = kind === 'pending_review' ? pendingItems(row, run?.run_id)
        : row.violations.filter(v => g.severity === 'all' || v.severity === g.severity);
      return Promise.resolve({ offset, items: items.slice(offset, offset + pageSize) });
    }
    const filter: FindingScope = { engine: row.engine, rule_id: row.id, kind };
    if (g.severity !== 'all') filter.severity = wireSeverity(g.severity);
    const result = store.readRulePage(run, offset, filter, g.total, signal).then(data => {
      signal.throwIfAborted();
      const batch = normalizeStoredBatches(run, data.items, state.catalog).find(b => b.engine === row.engine);
      const rule = batch?.results.find(r => r.id === row.id);
      if (!rule) throw new Error('批次未返回所选规则');
      const items = kind === 'pending_review' ? pendingItems(rule, run.run_id) : rule.violations;
      if (data.total !== g.total || items.length !== data.items.length) throw new Error('分类明细与摘要不一致');
      const first = data.items[0]?.seq;
      const last = data.items.at(-1)?.seq;
      if (first == null || last == null || (bounds.get(offset - pageSize)?.last ?? -1) >= first
        || (bounds.get(offset + pageSize)?.first ?? Infinity) <= last) {
        throw new Error('分类分页之间的原始序号重复或乱序');
      }
      bounds.set(offset, { first, last });
      return { offset, items };
    });
    pages.set(offset, result);
    result.catch(() => { if (pages.get(offset) === result) pages.delete(offset); });
    return result;
  }

  async function go(to: number) {
    const g = group.value;
    if (!g || !controller || !Number.isInteger(to) || to < 0 || to >= g.available) return;
    const signal = controller.signal;
    const ticket = ++request;
    const offset = Math.floor(to / pageSize) * pageSize;
    error.value = '';
    index.value = to;
    state.activeViolationKey = null;
    loading.value = page.value.offset !== offset || !current.value;
    if (loading.value) page.value = { offset, items: [] };
    try {
      const next = await fetchPage(g, offset, signal);
      if (ticket !== request || signal.aborted) return;
      page.value = next;
      state.activeViolationKey = current.value?.key ?? null;
      if (formal.value && offset + pageSize < g.available && to >= offset + pageSize - 5) {
        void fetchPage(g, offset + pageSize, signal).catch(() => undefined);
      }
      for (const key of pages.keys()) {
        if (Math.abs(key - offset) <= pageSize) continue;
        pages.delete(key);
        bounds.delete(key);
      }
    } catch (e) {
      if (ticket === request && !signal.aborted) error.value = e instanceof Error ? e.message : '读取问题详情失败';
    } finally {
      if (ticket === request) loading.value = false;
    }
  }

  function open(row: UnifiedRuleResult, kind: ResultKind) {
    close();
    activeKey.value = ruleKey(row);
    controller = new AbortController();
    const selected = kind === 'violation' && status.value === 'violation' ? severity.value : 'all';
    const total = kind === 'coverage' ? 0 : kind === 'pending_review' ? pendingCount(row) : countFor(row, selected);
    const available = formal.value ? total : kind === 'coverage' ? 0 : kind === 'pending_review'
      ? row.pendingReviews?.length ?? 0 : row.violations.filter(v => selected === 'all' || v.severity === selected).length;
    group.value = { row, kind, total, available, severity: selected };
    if (available) void go(0);
  }

  watch(() => state.formalRun?.run_id, reset, { flush: 'sync' });
  watch(() => state.results, () => { if (group.value) close(); }, { flush: 'sync' });
  onScopeDispose(close);
  const runId = computed(() => state.formalRun?.run_id);
  return { keyword, discipline, severity, status, categories, group, activeKey, runId, page, index, current, loading, error, open, close, reset, go };
}
