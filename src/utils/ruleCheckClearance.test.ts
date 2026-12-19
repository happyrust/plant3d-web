import { describe, expect, it } from 'vitest';

import { compareReading, isPointMm, readingRefs, type ClearanceReading } from './ruleCheckClearance';

import type { UnifiedRuleCatalogRow } from '@/api/ruleCheckApi';

const reading: ClearanceReading = { source: '12/1', target: '12_2', basis: 'mesh', measuredMm: 50, label: '管间净距' };
const rule: UnifiedRuleCatalogRow = {
  id: 'hyd-001-4', engine: 'spatial', discipline: '水工', title: '管间净距', requirement: '＞50 mm', thresholdMm: 50, unit: 'mm', issue: 310,
};

describe('净距与规则要求对照', () => {
  it('严格大于与大于等于的边界分别展示，不在测量面板签发通过结论', () => {
    expect(compareReading(reading, rule)).toContain('未满足严格不等式');
    expect(compareReading(reading, { ...rule, requirement: '≥50mm' })).toBe('内置参考 · ≥ 50 mm · 与阈值相等');
    for (const basis of ['trial', 'estimate', 'nominal', 'mesh'] as const) {
      expect(compareReading({ ...reading, basis, measuredMm: 51.12 }, rule)).toContain('高于阈值 1.12 mm');
      expect(compareReading({ ...reading, basis, measuredMm: 51.12 }, rule)).not.toContain('通过');
    }
  });
  it('采用项目阈值，保留停用和无法比较的复合条件', () => {
    const pack = { project: 'AMS', revision: 3, active: true, checksum: 'abc', overrides: { [rule.id]: { threshold_mm: 80 } } };
    expect(compareReading(reading, rule, pack)).toBe('项目规则 v3 · ＞ 80 mm · 低于阈值 30 mm');
    expect(compareReading(reading, rule, { ...pack, overrides: { [rule.id]: { enabled: false } } })).toContain('停用');
    expect(compareReading(reading, { ...rule, requirement: '≥50 mm 或按设计规定' })).not.toContain('与阈值相等');
    expect(compareReading({ ...reading, measuredMm: NaN }, rule)).toBe('内置参考 · ＞ 50 mm');
  });
  it('只接受实际构件与有限三维坐标', () => {
    expect(readingRefs(reading)).toEqual(['12_1', '12_2']);
    expect(readingRefs({ ...reading, target: '12_1' })).toEqual(['12_1']);
    expect(readingRefs({ ...reading, target: '12_2~12_3' })).toEqual([]);
    expect(readingRefs({ ...reading, source: '0/0' })).toEqual([]);
    expect(isPointMm([0, 1, 2])).toBe(true);
    expect(isPointMm([0, 1, NaN])).toBe(false);
  });
});
