import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readStoredPage } from './ruleCheckExecution';
import { resetRuleCheckStore, useRuleCheck } from './useRuleCheck';

import { ruleCheckReportUrl, getRuleCheckFindings, startRuleCheckRun, tryQuickRuleRun } from '@/api/ruleCheckRuns';
import { coverageText, ruleVerdict } from '@/utils/ruleCheckVerdict';

const identity = { project: 'A', mdb: 'M', namespace: 'N' };
const params = { engines: ['spatial'] as ['spatial'], precise: false, respect_scope: false };
const coverage = { checked: 1, applicable: 1, unchecked: 0, not_applicable: 0, pending: 0, reasons: {}, unit: 'source' };
const row = {
  engine: 'spatial' as const, id: 'layout-001', rule_id: 'layout-001', title: '净距', issue: 1, discipline: '布置',
  requirement: '≥100 mm', unit: 'mm', effective_requirement: '≥150 mm', coverage, retained_count: 0,
  verdict: 'passed' as const, violation_total: 0, truncated: false, violations: [], source_items: 20, target_items: 1,
};
const summary = { geometry_coverage_version: 1, total_findings: 0, rules_run: 1, rule_results: [row], details_complete: true, verdict: 'passed' };
const meta = { rule_pack_revision: 7, rule_pack_checksum: 'v7', readiness_status: 'passed', summary, warnings: [] };
const run = {
  ...identity, ...params, ...meta, run_id: 'rc-test', elapsed_ms: 2, created_at: '2026-12-17T00:00:00Z',
  durable: true, status: 'completed',
};
const finding = {
  run_id: run.run_id, seq: 1, engine: row.engine, rule_id: row.id, severity: 'violation', issue: 1,
  source_refno: '1/1', target_refno: '1/2', measured_mm: 120, threshold_mm: 150, detail: '不足', fingerprint: 'fp',
};
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const options = (fetchImpl: typeof fetch) => ({ identity, fetchImpl, baseUrl: '/model' });

function prepare() {
  const store = useRuleCheck();
  store.state.catalog = [row];
  store.state.catalogLoaded = true;
  store.state.activeEngine = 'spatial';
  return store;
}

describe('rule-check run and coverage contracts', () => {
  beforeEach(() => resetRuleCheckStore());

  it('does not trust a completed legacy batch, but keeps its evidence available', async () => {
    const store = prepare();
    const fetchImpl = async (url: RequestInfo | URL) => String(url).includes('findings')
      ? json({ run_id: run.run_id, offset: 0, total: 0, items: [] })
      : json({ ...run, summary: { ...summary, geometry_coverage_version: undefined } });
    expect(await store.runFormal(run.run_id, options(fetchImpl))).toBe(true);
    expect(store.state.detailsLoaded).toBe(true);
    expect(store.coverageSummary.value.automaticPassed).toBe(false);
    expect(ruleVerdict(store.state.results[0]!)).toBe('unknown');
  });

  it('gaps take priority over non-applicability, while confirmed findings stay visible', async () => {
    const store = prepare();
    const incomplete = { ...row, verdict: 'not_applicable', coverage: {
      ...coverage, applicable: 2, unchecked: 1, reasons: { missing_room_panels: 1 },
    } };
    await store.runChecks(options(async () => json({ ...meta, spatial: { tree_state: 'Ready', results: [row, incomplete] } })));
    expect(store.coverageSummary.value.automaticPassed).toBe(false);
    expect(coverageText(store.state.results[1]!)).toContain('房间面板缺失');
    expect(ruleVerdict({ ...store.state.results[1]!, violationTotal: 1 })).toBe('violated');
  });

  it('shows the expanded room scope with incomplete room names and retained violations', async () => {
    const store = prepare();
    store.state.activeEngine = 'attrs';
    const fire = { ...row, engine: 'attrs' as const, id: 'elec-042', rule_id: 'elec-042',
      verdict: 'violated', violation_total: 1, checked_items: 1, coverage: { ...coverage, unit: 'room',
        selected_items: 2, applicable: 2, unchecked: 1, unchecked_rooms: ['R2'], reasons: { missing_room_panels: 1 } } };
    store.state.catalog = [fire];
    await store.runChecks(options(async () => json({ ...meta, attrs: { results: [fire], rules_run: 1 } })));
    const result = store.state.results[0]!;
    expect(ruleVerdict(result)).toBe('violated');
    expect(store.coverageSummary.value.incompleteRun).toBe(true);
    for (const part of ['选中桥架 2 件', '实查 1 间', '未查房间 R2', '房间面板缺失']) expect(coverageText(result)).toContain(part);
  });

  it('pins the requested scope and uses the rule pack and actual measurements', async () => {
    const store = prepare();
    store.toggleRuleSelection(row.id);
    store.state.siteZoneScopeText = '1/3';
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({ ...identity, ...params, rules: [row.id], scope: ['1_3'] });
      return json({ ...meta, spatial: { tree_state: 'Ready', rules_run: 1, results: [row] } });
    });
    await store.runChecks(options(fetchImpl));
    expect(store.coverageSummary.value.allPassed).toBe(true);
    expect(store.state.results[0]).toMatchObject({ checkedCount: 1, requirement: '≥150 mm', verdict: 'passed' });
    store.clearRuleSelection();
    store.state.siteZoneScopeText = '4/5';
    await store.retryEngine('spatial');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('refuses unavailable selections even if every catalog subsequently fails', async () => {
    const store = prepare();
    store.toggleRuleSelection(row.id);
    const fetchImpl = vi.fn(async () => new Response('', { status: 503 }));
    await store.loadCatalogs(options(fetchImpl));
    expect(store.state.selectedRuleIds).toEqual([row.id]);
    expect(await store.runChecks(options(fetchImpl))).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    store.state.catalog = [{ ...row, id: 'other' }];
    expect(await store.runChecks(options(fetchImpl))).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('preserves ordered supports and disallows an incomplete explicit input', async () => {
    const store = prepare();
    store.state.catalog = [{ ...row, engine: 'attrs', id: 'hvac-006' }];
    store.state.activeEngine = 'attrs';
    store.toggleRuleSelection('hvac-006');
    const fetchImpl = vi.fn(async () => json({ ...meta, attrs: { results: [], rules_run: 0 } }));
    expect(await store.runChecks(options(fetchImpl))).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
    store.state.attrScopeText = '1/3,1/2,1/3';
    await store.runChecks(options(fetchImpl));
    expect(store.state.request?.attr_refnos).toEqual(['1_3', '1_2', '1_3']);
  });

  it('never widens an explicit empty request and only allows legacy quick fallback for bare 404', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 404 }));
    await expect(tryQuickRuleRun({ ...params, rules: [] }, options(fetchImpl))).rejects.toThrow('请选择');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await tryQuickRuleRun(params, options(fetchImpl))).toBeNull();
    await expect(startRuleCheckRun(params, options(fetchImpl))).rejects.toMatchObject({ status: 404 });
    fetchImpl.mockResolvedValueOnce(json({ code: 'not_found', message: 'missing' }, 404));
    await expect(tryQuickRuleRun(params, options(fetchImpl))).rejects.toMatchObject({ status: 404 });
    fetchImpl.mockResolvedValueOnce(json({ code: 'conflict', message: '模型写入中' }, 409));
    const store = prepare();
    await store.runChecks(options(fetchImpl));
    expect(store.state.runError).toBe('模型写入中');
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('does not infer pass from missing dependencies or an unmeasured wall and keeps pending reviews separate', async () => {
    const store = prepare();
    const partial = {
      ...row, id: 'hvac-007', verdict: 'partial', coverage: { ...coverage, pending: 1, unchecked: 1, applicable: 2, reasons: { missing_reference: 1 } },
      pending_reviews: [{ source_refno: '1/3', target_refno: '1/7', reason: 'mesh_unavailable', measured_mm: 0 }],
    };
    await store.runChecks(options(async () => json({ ...meta, spatial: { tree_state: 'Ready', rules_run: 1, results: [partial] } })));
    expect(store.coverageSummary.value.allPassed).toBe(false);
    expect(coverageText(store.state.results[0]!)).toContain('未找到参照物');
    expect(store.coverageSummary.value.pending).toHaveLength(1);
    expect(store.allViolations.value).toHaveLength(0);
    store.state.activeEngine = 'bran';
    store.state.branScope = 'all';
    await store.runChecks(options(async () => json({ ...meta, bran: {
      brans_total: 12, brans_checked: 10, brans_missing_db: 1, brans_failed: 1, rules_run: 1,
      results: [{ ...row, id: 'hyd-007', verdict: 'partial', coverage: { ...coverage, reasons: { missing_db: 1, branch_read_failed: 1 } } }],
    } })));
    expect(store.coverageSummary.value.allPassed).toBe(false);
    expect(coverageText(store.state.results[0]!)).toContain('缺少依赖库 1');
  });

  it('loads only requested pages, including row 501 and a separate pending item', async () => {
    const store = prepare();
    store.state.mode = 'formal';
    const offsets: number[] = [];
    const rows = Array.from({ length: 501 }, (_, i) => ({ ...finding, seq: i }));
    const fetchImpl: typeof fetch = async (url, init) => {
      if (init?.method === 'POST') return json({ ...run, summary: { ...summary, verdict: 'violated', total_findings: 501,
        pending_count: 1, rule_results: [{ ...row, verdict: 'violated', violation_total: 501, retained_count: 501, severity_counts: { warning: 501 } }] } }, 202);
      const offset = Number(new URLSearchParams(String(url).split('?')[1]).get('offset'));
      offsets.push(offset);
      const items = [...rows, { ...finding, seq: 501, kind: 'pending_review', reason: 'mesh_unavailable' }].slice(offset, offset + 200);
      return json({ run_id: run.run_id, total: 502, items, offset, limit: 200 });
    };
    expect(await store.runChecks(options(fetchImpl))).toBe(true);
    expect(offsets).toEqual([]);
    expect(store.allViolations.value).toHaveLength(0);
    expect(store.summaryStats.value.totalReported).toBe(501);
    expect(store.summaryStats.value.warnings).toBe(501);
    expect(store.summaryStats.value.violations).toBe(0);
    await store.loadDetailPage(200);
    await store.loadDetailPage(400);
    expect(offsets).toEqual([200, 400]);
    expect(store.allViolations.value).toHaveLength(101);
    expect(store.allViolations.value[100]?.key).toBe('rc-test:500');
    expect(store.coverageSummary.value.pending).toHaveLength(1);
    expect(store.state.detailsLoaded).toBe(true);
  });

  it('rejects stale identities, duplicate seq and missing pages, including runs recovered from history', async () => {
    const store = prepare();
    const fetchImpl = vi.fn(async () => json({ ...run, project: 'B' }));
    expect(await store.runFormal(run.run_id, options(fetchImpl))).toBe(false);
    expect(store.state.runError).toContain('不匹配');
    const page = { run_id: run.run_id, total: 2, offset: 0, limit: 2 };
    const stored = { ...run, status: 'completed' as const, summary: { ...summary, verdict: 'violated' as const, total_findings: 2 } };
    await expect(readStoredPage(stored, 0, options(async () => json({ ...page, items: [] })))).rejects.toThrow('分页');
    await expect(readStoredPage(stored, 0, options(async () => json({ ...page, items: [{ ...finding, seq: 0 }, { ...finding, seq: 0 }] })))).rejects.toThrow('重复');
  });

  it('matches server cancellation even when it races with completion', async () => {
    const store = prepare();
    store.state.mode = 'formal';
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).includes('/cancel')) {
        expect(init?.method).toBe('POST');
        expect(String(url)).toContain('project=A');
        return json({ code: 'conflict' }, 409);
      }
      if (init?.method === 'POST') return json({ ...run, status: 'queued' }, 202);
      if (String(url).includes('/findings')) return json({ run_id: run.run_id, offset: 0, total: 0, items: [] });
      return json(run);
    });
    const submitting = store.runChecks(options(fetchImpl));
    store.cancelRun();
    expect(await submitting).toBe(true);
    expect(store.resultStatus.value).toBe('completed');
    expect(store.coverageSummary.value.allPassed).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(fetchImpl.mock.calls.some(([url]) => String(url).includes('/findings'))).toBe(false);
    expect(ruleVerdict(store.state.results[0]!)).toBe('passed');
  });

  it('freezes one pack for a multi-engine preview, preserving manual and not-applicable outcomes', async () => {
    const store = prepare();
    store.state.activeEngine = 'all';
    store.state.branScope = 'all';
    const manual = { ...row, id: 'hvac-006', verdict: 'manual_required', coverage: { ...coverage, checked: 0, applicable: 0 } };
    const excluded = { ...manual, id: 'hyd-007', verdict: 'not_applicable' };
    const fetchImpl = vi.fn(async () => json({
      ...meta, spatial: { results: [row] }, attrs: { results: [manual] }, rooms: { results: [excluded] },
      bran: { results: [excluded], brans_total: 0 },
    }));
    await store.runChecks(options(fetchImpl));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(store.coverageSummary.value.automaticPassed).toBe(true);
    expect(store.coverageSummary.value.allPassed).toBe(false);
    expect(store.coverageSummary.value.manual).toHaveLength(1);
  });

  it('supports pending-only queries and downloads the server report without view filters', async () => {
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes('findings')) {
        expect(String(url)).toContain('kind=pending_review');
        return json({ items: [] });
      }
      expect(String(url)).toContain('report?project=A&mdb=M&namespace=N&format=csv');
      return new Response('header\r\n501', { headers: { 'Content-Type': 'text/csv' } });
    });
    await getRuleCheckFindings(run.run_id, 0, options(fetchImpl), 'pending_review');
    expect(ruleCheckReportUrl(run, 'csv')).toContain('report?project=A&mdb=M&namespace=N&format=csv');
    expect(ruleCheckReportUrl(run, 'json')).toContain('report?project=A&mdb=M&namespace=N&format=json');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
