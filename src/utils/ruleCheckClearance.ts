import type { UnifiedRuleCatalogRow } from '@/api/ruleCheckApi';
import type { ProjectRulePack } from '@/api/ruleCheckRuns';

export type ClearanceReading = {
  source: string;
  target?: string;
  measuredMm?: number;
  basis: 'mesh' | 'nominal' | 'trial' | 'estimate';
  label: string;
  pointMm?: readonly number[];
  ruleIds?: string[];
}

export const basisLabels = { mesh: '实体网格', nominal: '设计名义值', trial: '手填试算', estimate: '估算' };

export function clearanceRefs(values: readonly string[]) {
  return [...new Set(values.map(s => s.trim().replace('/', '_')).filter(s => /^[1-9]\d*_[1-9]\d*$/.test(s)))];
}

export function readingRefs(reading: ClearanceReading) {
  const ids = [reading.source, reading.target].filter((s): s is string => !!s);
  if (!reading.source || !ids.every(id => clearanceRefs([id]).length === 1)) return [];
  return clearanceRefs(ids);
}

export function isPointMm(v?: readonly number[]): v is [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
}

export function compareReading(reading: ClearanceReading, rule: UnifiedRuleCatalogRow, pack?: ProjectRulePack) {
  const override = pack?.overrides?.[rule.id];
  if (override?.enabled === false) return '当前规则包已停用本条规则';
  const prefix = pack ? '项目规则 v' + pack.revision : '内置参考';
  const match = /^\s*(>=|>|＞|≥|<=|<|＜|≤)\s*(\d+(?:\.\d+)?)\s*mm\s*$/i.exec(rule.requirement);
  if (rule.engine !== 'spatial' || !match || !Number.isFinite(rule.thresholdMm)
    || Number(match[2]) !== rule.thresholdMm || rule.unit?.toLowerCase() !== 'mm') {
    return prefix + ' · ' + rule.requirement + '，需按适用条件检查';
  }
  const threshold = override?.threshold_mm ?? rule.thresholdMm!;
  if (!Number.isFinite(threshold) || threshold < 0) return '项目阈值无效，请刷新规则';
  const info = prefix + ' · ' + match[1] + ' ' + threshold + ' mm';
  const measured = reading.measuredMm;
  if (measured == null || !Number.isFinite(measured)) return info;
  const margin = measured - threshold;
  const difference = Math.abs(margin);
  const magnitude = difference < 0.001 && difference > 0 ? '不足 0.001' : Number(difference.toFixed(3));
  const strict = ['>', '＞', '<', '＜'].includes(match[1]!);
  return info + ' · ' + (margin === 0
    ? strict ? '与阈值相等，未满足严格不等式' : '与阈值相等'
    : (margin < 0 ? '低于阈值 ' : '高于阈值 ') + magnitude + ' mm');
}
