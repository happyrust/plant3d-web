import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick } from 'vue';

import { resetRuleCheckStore, useRuleCheck } from './useRuleCheck';
import { useRuleResultNavigation } from './useRuleResultNavigation';

import type { UnifiedRuleResult } from '@/api/ruleCheckApi';
import type { CheckRunRecord, StoredFinding } from '@/api/ruleCheckRuns';

import { normalizeStoredBatches } from '@/api/ruleCheckRuns';

const scope = { engine: 'spatial', rule_id: 'layout-002', kind: 'violation' } as const;
const rule = {
  ...scope, title: '净距', discipline: '布置', violation_total: 102, retained_count: 102,
  coverage: { unit: 'source', checked: 102, applicable: 103, unchecked: 0, pending: 1, not_applicable: 0, reasons: {} },
  severity_counts: { warning: 101, error: 1 }, truncated: false, verdict: 'violated' as const,
};
const formal: CheckRunRecord = {
  project: 'a', mdb: 'b', namespace: 'c', run_id: 'one', durable: true,
  status: 'completed', created_at: '2026-01-01', elapsed_ms: 12, engines: ['spatial'], precise: true, respect_scope: false,
  summary: { rules_run: 1, total_findings: 102, pending_count: 1, details_complete: true, geometry_coverage_version: 1,
    rule_results: [rule], verdict: 'violated' },
};
function finding(seq: number): StoredFinding {
  return { ...scope, seq, run_id: 'one', issue: 1, severity: 'warning', discipline: '布置',
    source_refno: '1/' + seq, target_refno: '2/4', fingerprint: 'fp-' + seq, detail: '不足', measured_mm: 12 };
}
const response = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });
const store = useRuleCheck();
let life = effectScope();
function navigation() { return life.run(() => useRuleResultNavigation(store))!; }

describe('rule result navigation', () => {
  beforeEach(() => {
    resetRuleCheckStore();
    life = effectScope();
  });
  afterEach(() => { life.stop(); });

  it('orders by severity, number of findings and rule id, keeping equal ids from different engines', () => {
    const base = normalizeStoredBatches(formal, [], [])[0]!.results[0]!;
    const row = (id: string, count: number, level = 'error'): UnifiedRuleResult => ({
      ...base, id, violationTotal: count, severityCounts: { [level]: count },
    });
    store.state.results = [
      row('z-9', 1), row('c-1', 1000, 'warning'), row('b-2', 3), { ...row('z-9', 1), engine: 'attrs' },
      row('a-12', 3), row('a-2', 3),
    ];
    const nav = navigation();
    expect(nav.categories.value.map(r => r.engine + '/' + r.id)).toEqual([
      'spatial/a-2', 'spatial/a-12', 'spatial/b-2', 'attrs/z-9', 'spatial/z-9', 'spatial/c-1',
    ]);
    nav.severity.value = 'warning';
    expect(nav.categories.value.map(r => r.id)).toEqual(['c-1']);
  });

  it('prefetches one page, never treats filtered positions as seq and keeps pending keys tied to the run', async () => {
    const pages: number[] = [];
    const fetchImpl: typeof fetch = async url => {
      const q = new URLSearchParams(String(url).split('?')[1]);
      if (!String(url).includes('/findings')) return response(formal);
      const offset = Number(q.get('offset'));
      expect(q.get('engine')).toBe('spatial');
      expect(q.get('rule_id')).toBe('layout-002');
      expect(q.get('limit')).toBe('50');
      if (q.get('kind') === 'pending_review') {
        expect(q.has('severity')).toBe(false);
        return response({ run_id: 'one', offset, limit: 50, total: 1,
          items: [{ ...finding(5), kind: 'pending_review', reason: 'missing_mesh' }] });
      }
      pages.push(offset);
      expect(q.get('severity')).toBe('warning');
      const items = Array.from({ length: 101 }, (_, i) => finding(i < 5 ? i : i + 2)).slice(offset, offset + 50);
      return response({ run_id: 'one', offset, limit: 50, total: 101, items });
    };
    expect(await store.runFormal('one', { fetchImpl, baseUrl: '/model' })).toBe(true);
    const nav = navigation();
    const row = nav.categories.value[0]!;
    nav.severity.value = 'warning';
    expect(pages).toEqual([]);
    nav.open(row, 'violation');
    await nav.go(44);
    expect(pages).toEqual([0]);
    expect(nav.current.value?.key).toBe('one:46');
    await nav.go(45);
    expect(pages).toEqual([0, 50]);
    await nav.go(50);
    expect(nav.current.value?.seq).toBe(52);
    await nav.go(100);
    expect(nav.current.value?.seq).toBe(102);
    expect(pages).toEqual([0, 50, 100]);
    expect(store.allViolations.value).toHaveLength(0);
    nav.open(row, 'pending_review');
    await nav.go(0);
    expect(nav.current.value).toMatchObject({ key: 'one:5', pendingReason: 'missing_mesh', detail: '缺少网格' });
    expect(store.state.activeViolationKey).toBe('one:5');
    nav.close();
    expect(store.state.activeViolationKey).toBeNull();
  });

  it('rejects a stale or incomplete page, supports retry, and drops responses after back', async () => {
    let attempt = 0;
    let finish!: (value: Response) => void;
    const result = { run_id: 'one', offset: 100, limit: 50, total: 102, items: [finding(100), finding(102)] };
    const fetchImpl: typeof fetch = async url => {
      if (!String(url).includes('/findings')) return response(formal);
      if (String(url).includes('offset=0')) return new Promise(resolve => { finish = resolve; });
      attempt++;
      if (attempt === 1) return response({ ...result, items: [finding(100)] });
      if (attempt === 2) return response({ ...result, items: [finding(100), { ...finding(102), engine: 'attrs' }] });
      return response(result);
    };
    await store.runFormal('one', { fetchImpl, baseUrl: '/model' });
    const nav = navigation();
    nav.open(nav.categories.value[0]!, 'violation');
    await nav.go(100);
    expect(nav.error.value).toContain('分页');
    expect(nav.current.value).toBeUndefined();
    await nav.go(100);
    expect(nav.error.value).toContain('不匹配');
    await nav.go(101);
    expect(nav.error.value).toBe('');
    expect(nav.current.value?.key).toBe('one:102');
    nav.close();
    finish(response({ ...result, offset: 0 }));
    await nextTick();
    expect(nav.group.value).toBeNull();
    expect(nav.current.value).toBeUndefined();
    expect(nav.error.value).toBe('');
  });

  it('does not repeat the last item from one page at the beginning of the next', async () => {
    const fetchImpl: typeof fetch = async url => {
      if (!String(url).includes('/findings')) return response(formal);
      const offset = Number(new URLSearchParams(String(url).split('?')[1]).get('offset'));
      const items = Array.from({ length: 50 }, (_, i) => finding(i + (offset ? offset - 1 : 0)));
      return response({ run_id: 'one', limit: 50, total: 102, offset, items });
    };
    await store.runFormal('one', { fetchImpl, baseUrl: '/model' });
    const nav = navigation();
    nav.open(nav.categories.value[0]!, 'violation');
    await nav.go(0);
    await nav.go(50);
    expect(nav.current.value).toBeUndefined();
    expect(nav.error.value).toContain('重复');
    expect(store.state.activeViolationKey).toBeNull();
  });

  it('uses only the current legacy page and never marks an unaudited run passed', async () => {
    const legacy = { ...formal, summary: { ...formal.summary, rule_results: [], total_findings: 2, pending_count: 0 } };
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      if (!String(url).includes('/findings')) return response(legacy);
      const offset = Number(new URLSearchParams(String(url).split('?')[1]).get('offset'));
      return response({ run_id: 'one', offset, limit: 1, total: 2, items: [finding(offset)] });
    });
    await store.runFormal('one', { fetchImpl, baseUrl: '/model' });
    const nav = navigation();
    nav.open(nav.categories.value[0]!, 'violation');
    await nav.go(0);
    expect(nav.current.value?.key).toBe('one:0');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await store.loadDetailPage(1);
    expect(nav.group.value).toBeNull();
    expect(nav.categories.value[0]?.violations[0]?.key).toBe('one:1');
    expect(store.coverageSummary.value.automaticPassed).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });
});
