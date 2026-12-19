import { hasViolationDisplayMetrics, resolveRuleViolationUnit } from './ruleCheckResultView';
import { ruleVerdict } from './ruleCheckVerdict';

import type { RuleCheckResultFilterOptions } from './ruleCheckResultView';
import type {
  RuleCheckEngine,
  UnifiedBranRunAllSummary,
  UnifiedPreciseSummary,
  UnifiedRoomDiagnostics,
  UnifiedRuleCheckBatchResult,
  UnifiedRuleResult,
  UnifiedRuleViolation,
} from '@/api/ruleCheckApi';
import type { RuleCheckRequest, RuleRunStatus } from '@/api/ruleCheckRuns';
import type { RuleCheckEngineRun } from '@/composables/useRuleCheck';

const ENGINE_ZH_LABEL: Record<RuleCheckEngine, string> = {
  spatial: '空间净距',
  bran: 'BRAN 拓扑',
  rooms: '房间语义',
  attrs: '属性/火灾分区',
};

const SEVERITY_ZH_LABEL: Record<UnifiedRuleViolation['severity'], string> = {
  violation: '违规',
  warning: '警告',
  reminder: '提醒',
  semi_auto: '半自动复核',
};

export type RuleCheckExportSummary = {
  rulesRun: number;
  totalReported: number;
  warnings?: number;
  violations: number;
  reminders: number;
  semiAuto: number;
  firezones: number;
  totalElapsedMs: number;
  precise?: UnifiedPreciseSummary | null;
  branAll?: UnifiedBranRunAllSummary | null;
  roomDiagnostics?: (UnifiedRoomDiagnostics & { roomsCheckedTotal?: number }) | null;
}

export type RuleViewSnapshot = {
  mode: 'quick' | 'formal' | null;
  runId?: string;
  page?: { offset: number; count: number; total: number; pendingOnly: boolean };
  categoryStatus?: string;
  omissionReason?: 'summary_only' | 'preview_limit' | 'current_page' | 'incomplete_run' | 'view_filter';
  status: RuleRunStatus;
  request: RuleCheckRequest | null;
  engineRuns: RuleCheckEngineRun[];
  filters: RuleCheckResultFilterOptions;
  foldExactDuplicates: boolean;
  foldedRuleKeys: string[];
  totalCount: number;
  retainedCount: number;
  exportedCount: number;
  pendingCount: number;
  truncated: boolean;
  detailsComplete: boolean;
  coverageComplete: boolean;
  geometryCoverageVersion?: number;
  coverageNotes?: string[];
  rulePackRevision?: number;
  rulePackChecksum?: string;
  baselineRunId?: string;
  deltaSummary?: string;
  watermarks?: unknown[];
  error?: string | null;
}

export type RuleCheckExportPayload = {
  snapshot?: RuleViewSnapshot;
  summary: RuleCheckExportSummary;
  warnings: string[];
  batches: UnifiedRuleCheckBatchResult[];
  results: UnifiedRuleResult[];
  violations: UnifiedRuleViolation[];
  exportedAt?: string;
}

export function escapeCsvCell(value: string | number | boolean | undefined | null): string {
  if (value === undefined || value === null) return '';
  const raw = String(value);
  const text = typeof value === 'string' && raw.trim() !== '-' && /^\s*[=+@-]/.test(raw) && !Number.isFinite(Number(raw)) ? '\'' + raw : raw;
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

const CSV_HEADERS = [
  '引擎',
  '规则ID',
  '工单号',
  '专业',
  '规则标题',
  '规范要求',
  '分级',
  '火灾分区着色',
  '房间号',
  '有柱口径',
  '来源构件',
  '目标构件',
  '实测值',
  '阈值',
  '裕度',
  '单位',
  '涉事高亮refno',
  '详情',
  '口径',
  '网格外表面距(mm)',
  '所在BRAN',
  '复制副本',
] as const;

function formatNumber(n?: number): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '';
  return n.toFixed(1);
}

function formatHighlightColor(color?: UnifiedRuleViolation['highlightColor']): string {
  if (color === 'red') return '红(扩散性火灾)';
  if (color === 'yellow') return '黄(局部性火灾)';
  return '';
}

function formatAccuracy(accuracy?: UnifiedRuleViolation['accuracy']): string {
  if (accuracy === 'exact') return '网格精算';
  if (accuracy === 'aabb') return '包围盒估算';
  return '';
}

/** 构造带 UTF-8 BOM 的 RFC 4180 CSV 字符串（确保中文在 Excel 直接打开不乱码）。 */
export function buildRuleCheckCsv(
  violations: UnifiedRuleViolation[],
  snapshot?: RuleViewSnapshot,
  summaryRows?: UnifiedRuleResult[],
): string {
  if (snapshot && summaryRows?.length) {
    const rows = [
      ['引擎', '规则ID', '专业', '规则标题', '检出总数', '待复核', '结论', '批次', '省略原因', '筛选条件', '分类状态', '覆盖说明', '规范要求', '规则包版本', '规则包校验和', '基线批次', '复核差异', '模型水位'],
      ...summaryRows.map((rule, i) => [
        ENGINE_ZH_LABEL[rule.engine], rule.id, rule.discipline, rule.title, rule.violationTotal,
        rule.coverage?.pending ?? rule.pendingReviews?.length ?? 0, ruleVerdict(rule), snapshot.runId, snapshot.omissionReason,
        JSON.stringify(snapshot.filters), snapshot.categoryStatus, snapshot.coverageNotes?.[i],
        rule.requirement, snapshot.rulePackRevision, snapshot.rulePackChecksum, snapshot.baselineRunId,
        snapshot.deltaSummary, JSON.stringify(snapshot.watermarks),
      ]),
    ];
    return '\uFEFF' + rows.map(row => row.map(escapeCsvCell).join(',')).join('\r\n') + '\r\n';
  }
  const extraColumns = snapshot
    ? ['模式', '批次', '状态', '总数', '保留数', '导出数', '待复核数', '已截断', '覆盖完整', '明细完整', '规则包版本', '运行范围', '筛选条件', '折叠规则', '引擎状态', '当前页', '省略原因', '几何覆盖版本', '覆盖说明', '规则包校验和', '基线批次', '复核差异', '模型水位']
    : [];
  const extraValues = snapshot
    ? [snapshot.mode, snapshot.runId, snapshot.status, snapshot.totalCount, snapshot.retainedCount,
      snapshot.exportedCount, snapshot.pendingCount, snapshot.truncated, snapshot.coverageComplete, snapshot.detailsComplete,
      snapshot.rulePackRevision, JSON.stringify(snapshot.request), JSON.stringify(snapshot.filters),
      snapshot.foldedRuleKeys.join('|'), JSON.stringify(snapshot.engineRuns), JSON.stringify(snapshot.page), snapshot.omissionReason,
      snapshot.geometryCoverageVersion, snapshot.coverageNotes?.join(' | '), snapshot.rulePackChecksum,
      snapshot.baselineRunId, snapshot.deltaSummary, JSON.stringify(snapshot.watermarks)]
    : [];
  const proof = violations.some(v => v.witness || v.evidence?.length || v.fingerprint || v.pendingReason);
  const proofColumns = proof ? ['检出指纹', '起点 XYZ (mm)', '终点 XYZ (mm)', '见证方法', '判定依据', '待复核原因'] : [];
  const lines: string[] = [[...CSV_HEADERS, ...proofColumns, ...extraColumns].map(escapeCsvCell).join(',')];
  if (snapshot && violations.length === 0) {
    lines.push([...CSV_HEADERS.map(() => ''), ...extraValues].map(escapeCsvCell).join(','));
  }

  for (const v of violations) {
    const showMetrics = hasViolationDisplayMetrics(v)
      || (v.measuredMm === undefined && (v.thresholdMm !== undefined || v.marginMm !== undefined));
    const row = [
      ENGINE_ZH_LABEL[v.engine] ?? v.engine,
      v.ruleId,
      `#${v.issue}`,
      v.discipline,
      v.title,
      v.requirement,
      SEVERITY_ZH_LABEL[v.severity] ?? v.severity,
      formatHighlightColor(v.highlightColor),
      v.roomNum ?? '',
      v.hasColumn ? '是' : '',
      v.sourceLabel,
      v.targetLabel,
      showMetrics ? formatNumber(v.measuredMm) : '',
      showMetrics ? formatNumber(v.thresholdMm) : '',
      showMetrics ? formatNumber(v.marginMm) : '',
      showMetrics ? resolveRuleViolationUnit(v) : '',
      v.highlightRefnos.join(';'),
      v.detail,
      formatAccuracy(v.accuracy),
      formatNumber(v.exactSurfaceMm),
      v.branchRefno ?? '',
      v.copyNamed ? '是' : '',
      ...(proof ? [v.fingerprint, v.witness?.source_point?.join(' / '), v.witness?.target_point?.join(' / '),
        v.witness?.method, JSON.stringify(v.evidence), v.pendingReason] : []),
      ...extraValues,
    ];
    lines.push(row.map(escapeCsvCell).join(','));
  }

  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/** 构造结构化 JSON 校验报告（包含汇总统计、告警、分引擎批次与逐条违规清单）。 */
export function buildRuleCheckJson(payload: RuleCheckExportPayload): string {
  const doc = {
    schemaVersion: payload.snapshot ? 2 : 1,
    snapshot: payload.snapshot,
    exportedAt: payload.exportedAt ?? new Date().toISOString(),
    summary: payload.summary,
    warnings: payload.warnings,
    batches: payload.batches.map((b) => ({
      engine: b.engine,
      legacy: b.legacy,
      geometryCoverageVersion: b.geometryCoverageVersion,
      rulePackRevision: b.rulePackRevision,
      rulePackChecksum: b.rulePackChecksum,
      readinessStatus: b.readinessStatus,
      detailsComplete: b.detailsComplete,
      verdict: b.verdict,
      treeState: b.treeState,
      branchRefno: b.branchRefno,
      roomCount: b.roomCount,
      roomDiagnostics: b.roomDiagnostics,
      scopeApplied: b.scopeApplied,
      rulesRun: b.rulesRun,
      elapsedMs: b.elapsedMs,
      warnings: b.warnings,
      precise: b.precise,
      preciseStatus: b.preciseStatus,
      precisePairsTotal: b.precisePairsTotal,
      precisePairsCapped: b.precisePairsCapped,
      bransTotal: b.bransTotal,
      bransChecked: b.bransChecked,
      bransSkipped: b.bransSkipped,
      bransMissingDb: b.bransMissingDb,
      bransFailed: b.bransFailed,
    })),
    results: payload.results.map((r) => ({
      engine: r.engine,
      id: r.id,
      issue: r.issue,
      discipline: r.discipline,
      title: r.title,
      requirement: r.requirement,
      checkedCount: r.checkedCount,
      coverage: r.coverage,
      verdict: ruleVerdict(r),
      reasonCodes: r.reasonCodes,
      pendingReviews: r.pendingReviews,
      severityCounts: r.severityCounts,
      retainedCount: r.retainedCount ?? r.violations.length,
      violationTotal: r.violationTotal,
      truncated: r.truncated,
      warnings: r.warnings,
      precise: r.precise,
      relation: r.relation,
    })),
    violations: payload.violations.map((v) => {
      const showMetrics = hasViolationDisplayMetrics(v)
        || (v.measuredMm === undefined && (v.thresholdMm !== undefined || v.marginMm !== undefined));
      return {
        ...v,
        unit: showMetrics ? resolveRuleViolationUnit(v) : undefined,
      };
    }),
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

export function formatExportTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export function triggerTextDownload(
  content: string,
  filename: string,
  mimeType: string,
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}
