import { describe, expect, it } from 'vitest';

import {
  countViolationsByAccuracy,
  countViolationsByDiscipline,
  countViolationsByResultSeverity,
  describeRuleCheckError,
  filterRuleViolations,
  formatRuleCheckClock,
  formatRuleCheckDuration,
  groupViolationsByRule,
  hasViolationDisplayMetrics,
  resolveRuleViolationUnit,
  ruleCatalogWarning,
  ruleViolationKey,
  violationGapLabel,
  violationGaugeRatio,
  violationObjectLabel,
} from './ruleCheckResultView';

import type { UnifiedRuleViolation } from '@/api/ruleCheckApi';

function mk(partial: Partial<UnifiedRuleViolation>): UnifiedRuleViolation {
  return {
    key: partial.key ?? 'k',
    engine: partial.engine ?? 'spatial',
    ruleId: partial.ruleId ?? 'LAY-189',
    issue: partial.issue ?? 189,
    discipline: partial.discipline ?? '布置',
    title: partial.title ?? '最小净距',
    requirement: partial.requirement ?? '>=500mm',
    sourceLabel: partial.sourceLabel ?? 'PIPE 24381_10',
    targetLabel: partial.targetLabel ?? 'WALL 24381_20',
    roomNum: partial.roomNum,
    measuredMm: partial.measuredMm,
    thresholdMm: partial.thresholdMm,
    marginMm: partial.marginMm,
    unit: partial.unit,
    severity: partial.severity ?? 'violation',
    highlightColor: partial.highlightColor,
    highlightRefnos: partial.highlightRefnos ?? ['24381_10'],
    detail: partial.detail ?? '净距不足',
    accuracy: partial.accuracy,
    branchRefno: partial.branchRefno,
    copyNamed: partial.copyNamed,
  };
}

describe('ruleCheckResultView', () => {
  const sample: UnifiedRuleViolation[] = [
    mk({ key: '1', ruleId: 'LAY-189', issue: 189, highlightRefnos: ['24381_10', '24381_20'] }),
    mk({ key: '2', ruleId: 'LAY-189', issue: 189, highlightRefnos: ['24381_20', '24381_30'], detail: '第二处净距不足' }),
    mk({ key: '3', engine: 'bran', ruleId: 'INST-225', issue: 225, discipline: '仪控', severity: 'reminder', highlightRefnos: ['24381_40'] }),
    mk({ key: '4', engine: 'rooms', ruleId: 'ELEC-250', issue: 250, discipline: '电气', roomNum: 'R101', severity: 'semi_auto', highlightRefnos: ['24381_50'] }),
    mk({ key: '5', engine: 'attrs', ruleId: 'ELEC-282', issue: 282, discipline: '电气', highlightColor: 'red', highlightRefnos: ['24381_60'] }),
  ];

  it('counts all severities and firezone annotations accurately', () => {
    expect(countViolationsByResultSeverity(sample)).toEqual({
      all: 5,
      violation: 3,
      warning: 0,
      reminder: 1,
      semi_auto: 1,
      firezone: 1,
    });
  });

  it('按构件类型中文名、代码或编号查找，保留工程原名', () => {
    const rows = [mk({ key: 'a' }), mk({ key: 'b', sourceLabel: 'PIPE A-21', targetLabel: '厂房北墙' })];
    expect(violationObjectLabel('PIPE 24381_10')).toBe('管道 24381_10');
    expect(violationObjectLabel('WALL =24381/20')).toBe('墙体 =24381/20');
    expect(violationObjectLabel('PIPE A-21')).toBe('PIPE A-21');
    expect(violationObjectLabel('MYTYPE 24381_10')).toBe('MYTYPE 24381_10');
    for (const keyword of ['管道', '墙体', 'wall', '管道 24381_10']) {
      expect(filterRuleViolations(rows, { severity: 'all', keyword }).map(row => row.key)).toEqual(['a']);
    }
  });

  it('filters by severity, firezone, room number, refno, and keyword', () => {
    expect(filterRuleViolations(sample, { severity: 'reminder', keyword: '' }).map((v) => v.key)).toEqual(['3']);
    expect(filterRuleViolations(sample, { severity: 'semi_auto', keyword: '' }).map((v) => v.key)).toEqual(['4']);
    expect(filterRuleViolations(sample, { severity: 'firezone', keyword: '' }).map((v) => v.key)).toEqual(['5']);
    expect(filterRuleViolations(sample, { severity: 'all', keyword: 'r101' }).map((v) => v.key)).toEqual(['4']);
    expect(filterRuleViolations(sample, { severity: 'all', keyword: '24381_30' }).map((v) => v.key)).toEqual(['2']);
  });

  it('groups violations by engine+ruleId and deduplicates group highlightRefnos', () => {
    const groups = groupViolationsByRule(sample);
    expect(groups).toHaveLength(4);
    expect(groups[0]!.ruleId).toBe('LAY-189');
    expect(groups[0]!.violations).toHaveLength(2);
    expect(groups[0]!.allHighlightRefnos).toEqual(['24381_10', '24381_20', '24381_30']);
  });

  it('counts and filters by accuracy and matches the BRAN of project-wide rows', () => {
    const rows: UnifiedRuleViolation[] = [
      mk({ key: 'e', accuracy: 'exact' }),
      mk({ key: 'a', accuracy: 'aabb' }),
      mk({ key: 'n' }),
      mk({ key: 'b', engine: 'bran', ruleId: 'hyd-007', branchRefno: '24381_145018' }),
    ];
    expect(countViolationsByAccuracy(rows)).toEqual({ all: 4, exact: 1, aabb: 1 });
    expect(filterRuleViolations(rows, { severity: 'all', keyword: '', accuracy: 'exact' }).map((v) => v.key)).toEqual(['e']);
    expect(filterRuleViolations(rows, { severity: 'all', keyword: '', accuracy: 'aabb' }).map((v) => v.key)).toEqual(['a']);
    expect(filterRuleViolations(rows, { severity: 'all', keyword: '145018' }).map((v) => v.key)).toEqual(['b']);
  });

  it('finds rows tagged as E3D copies by the keyword 副本 or copy', () => {
    const rows: UnifiedRuleViolation[] = [mk({ key: 'c', copyNamed: true }), mk({ key: 'o' })];
    expect(filterRuleViolations(rows, { severity: 'all', keyword: '副本' }).map((v) => v.key)).toEqual(['c']);
    expect(filterRuleViolations(rows, { severity: 'all', keyword: 'Copy' }).map((v) => v.key)).toEqual(['c']);
  });

  it('narrows rows by discipline, by one rule, and to E3D copies', () => {
    expect(countViolationsByDiscipline(sample)).toEqual({ 布置: 2, 仪控: 1, 电气: 2 });
    expect(filterRuleViolations(sample, { severity: 'all', keyword: '', disciplines: ['电气'] }).map((v) => v.key)).toEqual(['4', '5']);
    expect(
      filterRuleViolations(sample, { severity: 'all', keyword: '', ruleKey: ruleViolationKey(sample[2]!) }).map((v) => v.key),
    ).toEqual(['3']);
    const rows: UnifiedRuleViolation[] = [mk({ key: 'c', copyNamed: true }), mk({ key: 'o' })];
    expect(filterRuleViolations(rows, { severity: 'all', keyword: '', copyOnly: true }).map((v) => v.key)).toEqual(['c']);
  });

  it('formats durations and the running clock for people', () => {
    expect(formatRuleCheckDuration(850)).toBe('850 ms');
    expect(formatRuleCheckDuration(52010)).toBe('52.0 s');
    expect(formatRuleCheckDuration(161000)).toBe('2 分 41 秒');
    expect(formatRuleCheckDuration(120000)).toBe('2 分');
    expect(formatRuleCheckDuration(3_720_000)).toBe('1 小时 2 分');
    expect(formatRuleCheckClock(72_400)).toBe('01:12');
  });

  it('says how far a measurement misses its threshold', () => {
    const below: UnifiedRuleViolation = { ...mk({}), measuredMm: 52.1, thresholdMm: 100, marginMm: -47.9 };
    const above: UnifiedRuleViolation = { ...mk({}), measuredMm: 1212, thresholdMm: 1200, marginMm: 12 };
    expect(violationGapLabel(below)).toBe('差 47.9');
    expect(violationGapLabel(above)).toBe('超 12.0');
    expect(violationGapLabel(mk({}))).toBeNull();
    expect(violationGaugeRatio(below)).toBeCloseTo(0.521);
    expect(violationGaugeRatio(above)).toBeNull();
  });

  it('turns network and backend errors into one plain sentence', () => {
    expect(describeRuleCheckError('gen-model 请求失败 GET http://localhost:8022/api/v1/rule-check/rooms/run: Failed to fetch'))
      .toBe('无法连接校验服务');
    expect(describeRuleCheckError('HTTP 503 Service Unavailable: {"error":"attrs offline"}')).toBe('校验服务异常（503）');
    expect(describeRuleCheckError('HTTP 404 Not Found')).toBe('校验服务暂不支持此操作');
    expect(describeRuleCheckError('request timed out after 120s')).toBe('请求超时');
    expect(describeRuleCheckError('请先输入 BRAN refno')).toBe('请先输入管道编号');
    expect(describeRuleCheckError('spatial tree not ready')).toBe('空间索引尚未就绪');
    expect(describeRuleCheckError('preflight_readiness=degraded')).toContain('模型数据未完全就绪');
    expect(describeRuleCheckError('hvac-007: missing_reference')).toContain('未找到参照物');
    expect(describeRuleCheckError('hyd-007: missing_diameter_or_table')).toContain('缺少外径');
    expect(describeRuleCheckError('unexpected response')).toBe('校验异常，请重试');
    expect(ruleCatalogWarning('BRAN 拓扑规则目录加载失败：HTTP 503 Service Unavailable')).toBe('管道拓扑规则加载失败');
  });

  it('resolves non-mm display units for exit counts, slopes, angles, and attribute counts', () => {
    expect(resolveRuleViolationUnit(mk({ engine: 'rooms', ruleId: 'elec-031', thresholdMm: 2, unit: 'mm' }))).toBe('个');
    expect(resolveRuleViolationUnit(mk({ engine: 'rooms', ruleId: 'elec-032', thresholdMm: 3, unit: 'mm' }))).toBe('个');
    expect(resolveRuleViolationUnit(mk({ engine: 'rooms', ruleId: 'elec-031', thresholdMm: 6000, unit: 'mm' }))).toBe('mm');
    expect(resolveRuleViolationUnit(mk({ engine: 'bran', ruleId: 'inst-024', unit: '%' }))).toBe('%');
    expect(resolveRuleViolationUnit(mk({ engine: 'bran', ruleId: 'layout-029', unit: '项' }))).toBe('°');
    expect(resolveRuleViolationUnit(mk({ engine: 'bran', ruleId: 'layout-036', unit: '项' }))).toBe('°');
    expect(resolveRuleViolationUnit(mk({ engine: 'attrs', ruleId: 'elec-042' }))).toBe('项');
    expect(resolveRuleViolationUnit(mk({ engine: 'attrs', ruleId: 'elec-043' }))).toBe('项');
    expect(resolveRuleViolationUnit(mk({ engine: 'spatial', ruleId: 'hvac-001', unit: 'mm' }))).toBe('mm');
  });

  it('uses measured vs threshold for BRAN upper bounds and suppresses zero-metric sentinels', () => {
    const branUpper = mk({
      engine: 'bran',
      ruleId: 'layout-029',
      measuredMm: 90,
      thresholdMm: 85,
      marginMm: -5,
    });
    expect(violationGapLabel(branUpper)).toBe('超 5.0');
    expect(violationGaugeRatio(branUpper)).toBeNull();

    const roomSentinel = mk({
      engine: 'rooms',
      ruleId: 'elec-027',
      measuredMm: 0,
      thresholdMm: 0,
      marginMm: -1,
    });
    const attrSentinel = mk({
      engine: 'attrs',
      ruleId: 'layout-020',
      measuredMm: 0,
      thresholdMm: 0,
    });
    expect(hasViolationDisplayMetrics(roomSentinel)).toBe(false);
    expect(hasViolationDisplayMetrics(attrSentinel)).toBe(false);
    expect(violationGapLabel(roomSentinel)).toBeNull();
    expect(violationGaugeRatio(roomSentinel)).toBeNull();

    // Positive control: real 0 mm overlap with positive threshold stays visible
    const realZero = mk({ engine: 'spatial', ruleId: 'hvac-001', measuredMm: 0, thresholdMm: 500, marginMm: -500 });
    expect(hasViolationDisplayMetrics(realZero)).toBe(true);
    expect(violationGapLabel(realZero)).toBe('差 500.0');
    expect(violationGaugeRatio(realZero)).toBe(0);
  });

  it('preserves engine-specific Range/OneOf margin labels for spatial and omits attrs gap labels without margin', () => {
    const hydRange = mk({ engine: 'spatial', ruleId: 'hyd-004-2', measuredMm: 220, thresholdMm: 75, marginMm: 70 });
    expect(violationGapLabel(hydRange)).toBe('超 70.0');
    expect(violationGaugeRatio(hydRange)).toBeNull();

    const hvacOneOf = mk({ engine: 'spatial', ruleId: 'hvac-007', measuredMm: 215, thresholdMm: 175, marginMm: -10 });
    expect(violationGapLabel(hvacOneOf)).toBe('差 10.0');
    expect(violationGaugeRatio(hvacOneOf)).toBeNull();

    const attrSpan = mk({ engine: 'attrs', ruleId: 'hvac-006', measuredMm: 800, thresholdMm: 1500 });
    expect(violationGapLabel(attrSpan)).toBeNull();
    expect(violationGaugeRatio(attrSpan)).toBeNull();
  });
});
