import type { RuleVerdict, UnifiedRuleCheckBatchResult, UnifiedRuleResult } from '@/api/ruleCheckApi';

import { hasCompleteRuleEvidence, hasCurrentGeometryCoverage, type CheckRunRecord, type RuleRunStatus } from '@/api/ruleCheckRuns';

export type DisplayVerdict = RuleVerdict | 'unknown';

export const verdictLabels: Record<DisplayVerdict, string> = {
  passed: '通过', violated: '有检出', partial: '检查不完整', uncheckable: '无法检查',
  not_applicable: '不适用', manual_required: '需手动选择', unknown: '覆盖未知',
};

export const runStatusLabels: Record<RuleRunStatus, string> = {
  queued: '等待执行', running: '正在校验', completed: '已完成', degraded: '覆盖不完整', failed: '失败', cancelled: '已取消',
};

const reasonLabels: Record<string, string> = {
  branch_read_failed: '管道读取失败', tree_not_ready: '空间索引未就绪', tube_read_failed: '直段读取失败',
  missing_support_geometry: '支吊架缺少几何', missing_support: '缺少支架', missing_diameter_or_table: '缺少外径或对照表',
  room_semantics_unavailable: '房间数据不可用', room_semantics_empty: '缺少房间数据', missing_room_bounds: '房间缺少边界',
  pending_geometry: '几何待复核',
  missing_room_panels: '房间面板缺失', room_membership_unavailable: '房间归属读取失败',
  missing_tray_geometry: '选中桥架缺少几何', room_not_found: '未找到归属房间',
  opening_children_failed: '孔洞子元素读取失败', opening_db_unavailable: '孔洞依赖库不可用',
  opening_geometry_failed: '孔洞几何解析失败', opening_transform_failed: '孔洞坐标变换失败',
  opening_load_failed: '孔洞加载失败',
  missing_temperature_or_table: '缺少温度或对照表', missing_rule_input: '缺少规则输入',
  missing_db: '缺少依赖库', missing_od: '缺少外径', missing_diameter: '缺少外径', load_failed: '读取失败',
  missing_reference: '未找到参照物', missing_target: '未找到目标', missing_geometry: '缺少几何',
  missing_mesh: '缺少网格', unavailable: '网格不可用', capped: '超过精算上限', manual_required: '需手动选择',
  mesh_unavailable: '网格不可用', precise_capped: '超过精算上限', precise_failed: '精算失败',
};

export function reasonLabel(code: string) {
  return reasonLabels[code] ?? code;
}

export function storedVerdictLabel(run: CheckRunRecord): string {
  if (!hasCurrentGeometryCoverage(run) || !run.summary.rule_results?.length || !run.summary.verdict) {
    return '历史覆盖未知，需重新校验';
  }
  if (run.summary.verdict === 'passed' && !hasCompleteRuleEvidence(run)) return '检查不完整';
  return verdictLabels[run.summary.verdict] ?? '覆盖未知';
}

function hasInputGap(row: UnifiedRuleResult): boolean {
  const c = row.coverage;
  return !c || row.truncated || !!row.precise?.unavailable || !!row.precise?.capped
    || c.unchecked !== 0 || c.pending !== 0 || !!row.pendingReviews?.length
    || c.checked !== c.applicable || Object.keys(c.reasons ?? {}).length > 0 || !!row.reasonCodes?.length;
}

export function ruleVerdict(row: UnifiedRuleResult): DisplayVerdict {
  const c = row.coverage;
  if (row.violationTotal > 0) return 'violated';
  if (row.coverageUnknown || !row.verdict || !c || !Object.prototype.hasOwnProperty.call(verdictLabels, row.verdict)) return 'unknown';
  if (hasInputGap(row)) return c.checked || c.pending || row.pendingReviews?.length ? 'partial' : 'uncheckable';
  if (row.verdict !== 'passed') return row.verdict === 'violated' ? 'partial' : row.verdict;
  return c.checked > 0 ? 'passed' : 'uncheckable';
}

export function hasCoverageGap(row: UnifiedRuleResult): boolean {
  const verdict = ruleVerdict(row);
  return !!row.coverageUnknown || !row.verdict || hasInputGap(row)
    || verdict === 'unknown' || verdict === 'partial' || verdict === 'uncheckable';
}

export function batchHasGap(batch: UnifiedRuleCheckBatchResult) {
  return batch.legacy || batch.readinessStatus && batch.readinessStatus !== 'passed'
    || batch.verdict === 'partial' || batch.verdict === 'uncheckable'
    || (batch.bransFailed ?? 0) > 0 || (batch.bransMissingDb ?? 0) > 0
    || batch.preciseStatus === 'failed' || batch.preciseStatus === 'partial'
    || (batch.treeState && !['ready', 'readyempty'].includes(batch.treeState.toLowerCase()))
    || !batch.results.length || batch.results.some(hasCoverageGap);
}

export function coverageText(row: UnifiedRuleResult): string {
  const c = row.coverage;
  const label = verdictLabels[ruleVerdict(row)];
  if (!c || row.coverageUnknown) return row.violationTotal ? label + ' · 历史覆盖未知' : '历史覆盖未知';
  const reasons = new Set([...Object.keys(c.reasons ?? {}), ...row.reasonCodes ?? []]);
  const summaries = [
    label,
    c.selected_items != null ? '选中桥架 ' + c.selected_items + ' 件，按完整房间检查' : '',
    c.unit === 'room' ? '实查 ' + c.checked + ' 间' : '',
    c.unchecked_rooms?.length ? '未查房间 ' + c.unchecked_rooms.join('、') : '',
    c.applicable > 0 ? `已查 ${c.checked}/${c.applicable}` : '',
    c.measured ? '实测 ' + c.measured : '',
    c.proven_safe ? '已排除风险 ' + c.proven_safe : '',
    c.from_baseline ? '沿用基线 ' + c.from_baseline : '',
    c.unchecked > 0 ? `未查 ${c.unchecked}` : '',
    c.pending > 0 ? `待复核 ${c.pending}` : '',
    c.not_applicable > 0 ? `不适用 ${c.not_applicable}` : '',
    ...Array.from(reasons, (reason) => [reasonLabel(reason), c.reasons?.[reason]].filter(Boolean).join(' ')),
    ...row.warnings,
  ];
  return summaries.filter(Boolean).join(' · ');
}
