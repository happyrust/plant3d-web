import { describe, expect, it, vi } from 'vitest';

import { deltaSummary, startRuleCheckDelta, type CheckRunRecord } from './ruleCheckRuns';

function run(): CheckRunRecord {
  return {
    project: 'AMS', mdb: '/ALL', namespace: 'p', run_id: 'base', created_at: 'today', engines: ['spatial'],
    rules: ['layout-005'], scope: ['1_2'], status: 'completed', precise: true, respect_scope: false, durable: true,
    summary: { geometry_coverage_version: 1, details_complete: true, total_findings: 3, rules_run: 1, pending_count: 0,
      rule_results: [{ engine: 'spatial', rule_id: 'layout-005', discipline: '布置', title: '两管间距', violation_total: 3,
        truncated: false, verdict: 'violated',
        coverage: { unit: 'pair', applicable: 3, checked: 3, unchecked: 0, not_applicable: 0, pending: 0, reasons: {} } }] },
    elapsed_ms: 30,
    delta_stats: { comparable: true, baseline_run_id: 'previous', changed_count: 2, added: 2, resolved: 1, unchanged: 1, fallback_full: false },
  };
}

describe('增量复核与回执', () => {
  it('使用原项目、范围和规则，变更集合去重且不传入测量值或旧摘要', async () => {
    const mock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(run()), { status: 202 }));
    await startRuleCheckDelta(run(), ['2/3', '2_3', '2_4'], { fetchImpl: mock, baseUrl: '/gm' });
    expect(mock.mock.calls[0]![0]).toMatch(/\/api\/v1\/rule-check\/run-delta$/);
    expect(JSON.parse(String(mock.mock.calls[0]![1]?.body))).toEqual({
      project: 'AMS', mdb: '/ALL', namespace: 'p', engines: ['spatial'], rules: ['layout-005'], scope: ['1_2'],
      precise: true, respect_scope: false, changed_refnos: ['2_3', '2_4'], baseline_run_id: 'base',
    });
  });
  it('混入管段或空值时不会以部分选集提交，拒绝不完整基线', async () => {
    const fetchImpl = vi.fn();
    for (const ids of [[], ['2_3','4_5~4_6'], ['0/0']]) {
      await expect(startRuleCheckDelta(run(), ids, { fetchImpl })).rejects.toThrow('变更');
    }
    const stale = run();
    stale.summary.details_complete = false;
    await expect(startRuleCheckDelta(stale, ['2_3'], { fetchImpl })).rejects.toThrow('基线');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('只在可比较且检查完整时列出已消除数量', () => {
    const current = run();
    expect(deltaSummary(current)).toContain('新增 2 · 持续 1 · 已消除 1');
    current.delta_stats!.fallback_full = true;
    current.delta_stats!.fallback_reason = 'scope_changed';
    expect(deltaSummary(current)).toContain('全量重算');
    current.delta_stats!.comparable = false;
    expect(deltaSummary(current)).toContain('无法复核');
    expect(deltaSummary(current)).not.toContain('已消除');
    current.delta_stats!.comparable = true;
    current.summary.rule_results![0]!.coverage!.pending = 1;
    expect(deltaSummary(current)).not.toContain('已消除');
    expect(deltaSummary({ ...current, delta_stats: undefined })).toBe('');
  });
});
