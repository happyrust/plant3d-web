import { describe, expect, it } from 'vitest';

import { buildRuleCheckCsv, buildRuleCheckJson, type RuleViewSnapshot } from './ruleCheckExport';
import { ruleVerdict, storedVerdictLabel } from './ruleCheckVerdict';

import type { UnifiedRuleResult, UnifiedRuleViolation } from '@/api/ruleCheckApi';
import type { CheckRunRecord } from '@/api/ruleCheckRuns';

const row: UnifiedRuleViolation = {
  key: 'one', fingerprint: 'v1:sample', ruleId: 'layout-005', severity: 'violation', discipline: '布置',
  sourceLabel: '1_1', targetLabel: '2_1', engine: 'spatial', title: '管间净距', requirement: '≥50 mm',
  measuredMm: 40, thresholdMm: 50, marginMm: -10, issue: 182, highlightRefnos: ['1_1', '2_1'],
  accuracy: 'exact', detail: '距离不足',
  witness: { method: 'closest-points', source_point: [1, 2, 3], target_point: [41, 2, 3], intersects: false },
};
const snapshot: RuleViewSnapshot = {
  mode: 'formal', status: 'completed', runId: 'current', request: null, engineRuns: [], filters: { keyword: '', severity: 'all' },
  foldExactDuplicates: false, foldedRuleKeys: [], totalCount: 1, retainedCount: 1, exportedCount: 1,
  pendingCount: 0, truncated: false, detailsComplete: true, coverageComplete: true, rulePackRevision: 3,
  rulePackChecksum: 'sample-pack', baselineRunId: 'previous', deltaSummary: '新增 1', watermarks: [{ dbnum: 7, model_sesno: 4 }],
};
const result: UnifiedRuleResult = {
  id: row.ruleId, engine: row.engine, discipline: row.discipline, title: row.title, requirement: row.requirement,
  checkedCount: 1, violationTotal: 0, truncated: false, violations: [], warnings: [], issue: row.issue, verdict: 'passed',
  coverage: { unit: 'pair', checked: 1, applicable: 1, unchecked: 0, not_applicable: 0, pending: 0, reasons: {} },
};

describe('规范校验报告证据', () => {
  it('导出测点、指纹、规则包、模型会话和增量差异', () => {
    const csv = buildRuleCheckCsv([row], snapshot);
    for (const label of ['v1:sample', '1 / 2 / 3', '41 / 2 / 3', 'closest-points', 'sample-pack', 'previous', '新增 1', 'model_sesno']) {
      expect(csv).toContain(label);
    }
    const summary = buildRuleCheckCsv([], snapshot, [result]);
    for (const term of ['sample-pack', 'previous', '新增 1', 'model_sesno', '≥50 mm']) expect(summary).toContain(term);
    const json = JSON.parse(buildRuleCheckJson({
      snapshot, batches: [], warnings: [], results: [result], violations: [row],
      summary: { rulesRun: 1, totalReported: 1, violations: 1, reminders: 0, semiAuto: 0, firezones: 0, totalElapsedMs: 3 },
    }));
    expect(json.violations[0].witness).toEqual(row.witness);
    expect(json.snapshot.baselineRunId).toBe('previous');
  });

  it('精算截断、缺少网格或留档不完整时不显示通过', () => {
    expect(ruleVerdict(result)).toBe('passed');
    expect(ruleVerdict({ ...result, truncated: true })).toBe('partial');
    expect(ruleVerdict({ ...result, precise: { refinable: true, aabbFindings: 1, candidates: 1, exact: 0,
      unavailable: 1, capped: 0, cleared: 0, dedupMerged: 0, kept: 0 } })).toBe('partial');
    expect(storedVerdictLabel({ status: 'degraded', summary: { geometry_coverage_version: 1, verdict: 'passed',
      rule_results: [{}], details_complete: false } } as CheckRunRecord)).toBe('检查不完整');
  });
});
