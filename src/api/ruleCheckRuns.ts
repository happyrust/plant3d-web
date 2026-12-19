import {
  genModelV1Fetch,
  isGenModelV1ApiError,
  type GenModelV1RequestOptions,
} from './genModelV1Api';
import {
  normalizeAccuracy,
  normalizePreciseStats,
  type SpatialPreciseStatsJson,
  normalizeAttrResponse,
  normalizeBranRunAllResponse,
  normalizeRoomResponse,
  normalizeRuleEvidence,
  normalizeRuleRefnoToken,
  normalizeSeverity,
  normalizeSpatialResponse,
  RULE_CHECK_RUN_TIMEOUT_MS,
  type AttrRuleCheckResponse,
  type BranRunAllResponse,
  type RoomRuleCheckResponse,
  type RuleCheckEngine,
  type RuleResultEvidence,
  type RuleVerdict,
  type RuleTriggerEvidence,
  type RuleWitness,
  type SpatialRuleCheckResponse,
  type UnifiedRuleCatalogRow,
  type UnifiedRuleCheckBatchResult,
  type UnifiedRuleResult,
} from './ruleCheckApi';

import { buildGenModelV1Url } from '@/utils/apiBase';

export interface RuleCheckRequest {
  engines: RuleCheckEngine[];
  rules?: string[];
  scope?: string[];
  bran_refno?: string;
  attr_refnos?: string[];
  precise: boolean;
  respect_scope: boolean;
  allow_degraded?: boolean;
}

export type RuleRunStatus = 'queued' | 'running' | 'completed' | 'degraded' | 'failed' | 'cancelled';

interface StoredRuleResult extends RuleResultEvidence {
  engine: RuleCheckEngine;
  rule_id: string;
  title: string;
  discipline: string;
  violation_total: number;
  truncated: boolean;
  precise?: SpatialPreciseStatsJson;
}

interface RunMetadata {
  rule_pack_revision?: number;
  rule_pack_checksum?: string;
  readiness_status?: string;
  warnings?: string[];
  summary: {
    geometry_coverage_version?: number;
    verdict?: RuleVerdict;
    details_complete?: boolean;
    rule_results?: StoredRuleResult[];
    total_findings: number;
    pending_count?: number;
    rules_run: number;
    degraded_reasons?: string[];
  };
}

export interface RuleDeltaStats {
  comparable: boolean;
  baseline_run_id?: string;
  changed_count: number;
  fallback_full: boolean;
  fallback_reason?: string;
  added: number;
  resolved: number;
  unchanged: number;
}

export interface ProjectRulePack {
  project: string;
  revision: number;
  checksum: string;
  active: boolean;
  overrides: Record<string, { enabled?: boolean; threshold_mm?: number }>;
}

export interface CheckRunRecord extends RunMetadata, RuleCheckRequest {
  parent_run_id?: string;
  delta_stats?: RuleDeltaStats;
  project: string;
  mdb: string;
  namespace: string;
  status: RuleRunStatus;
  run_id: string;
  durable: boolean;
  error?: string;
  created_at: string;
  finished_at?: string;
  elapsed_ms: number;
  watermarks?: unknown[];
}

export interface QuickRunResponse extends RunMetadata {
  spatial?: SpatialRuleCheckResponse;
  bran?: BranRunAllResponse;
  rooms?: RoomRuleCheckResponse;
  attrs?: AttrRuleCheckResponse;
}

export interface FindingScope {
  engine: RuleCheckEngine;
  rule_id: string;
  kind: 'violation' | 'pending_review';
  severity?: string;
}

export interface StoredFinding {
  witness?: RuleWitness;
  evidence?: RuleTriggerEvidence[];
  run_id: string;
  seq: number;
  kind?: 'violation' | 'pending_review';
  engine: RuleCheckEngine;
  rule_id: string;
  issue: number;
  severity: string;
  discipline: string;
  source_refno: string;
  target_refno?: string;
  branch_refno?: string;
  room_num?: string;
  highlight_refnos?: string[];
  measured_mm?: number;
  threshold_mm?: number;
  accuracy?: string;
  exact_surface_mm?: number;
  margin_mm?: number;
  highlight_color?: 'red' | 'yellow';
  copy_named?: boolean;
  detail: string;
  effective_requirement?: string;
  reason?: string;
  fingerprint: string;
}

export interface RuleRunPage<T> {
  total: number;
  limit: number;
  offset: number;
  items: T[];
}

const BASE = '/api/v1/rule-check';
const runs = BASE + '/runs';

function runPath(id: string) {
  return runs + '/' + encodeURIComponent(id);
}

function postParams(params: RuleCheckRequest, options?: GenModelV1RequestOptions) {
  if (!params.engines.length || (params.rules && (!params.rules.length || params.rules.some((id) => !id.trim())))) {
    throw new Error('请选择要执行的引擎和规则');
  }
  return { ...options, method: 'POST' as const, body: { ...params } };
}

/** Only the route's bare 404 indicates a legacy server. Never retry a business error as an unrestricted GET. */
export async function tryQuickRuleRun(params: RuleCheckRequest, options?: GenModelV1RequestOptions) {
  try {
    return await genModelV1Fetch<QuickRunResponse>(BASE + '/quick-run', {
      ...postParams(params, options),
      timeoutMs: options?.timeoutMs ?? RULE_CHECK_RUN_TIMEOUT_MS,
    });
  } catch (error) {
    if (isGenModelV1ApiError(error) && error.status === 404 && !error.hasEnvelope) return null;
    throw error;
  }
}

export function startRuleCheckRun(params: RuleCheckRequest, options?: GenModelV1RequestOptions) {
  return genModelV1Fetch<CheckRunRecord>(runs, postParams(params, options));
}

export function readProjectRulePack(options?: GenModelV1RequestOptions) {
  return genModelV1Fetch<ProjectRulePack>(BASE + '/rule-pack', { ...options, cache: 'no-store' });
}

export function hasCompleteRuleEvidence(run: CheckRunRecord): boolean {
  const summary = run.summary;
  return run.status === 'completed' && hasCurrentGeometryCoverage(run) && !!summary.details_complete
    && !!summary.rule_results?.length && summary.rule_results.length === summary.rules_run
    && !summary.pending_count && !summary.degraded_reasons?.length
    && (!run.readiness_status || run.readiness_status === 'passed')
    && summary.rule_results.every(row => {
      const coverage = row.coverage;
      return !!coverage && !row.truncated && !row.reason_codes?.length
        && !!row.verdict && ['passed', 'violated', 'manual_required', 'not_applicable'].includes(row.verdict)
        && Number.isSafeInteger(coverage.applicable) && coverage.applicable >= 0
        && (row.verdict !== 'passed' || coverage.checked > 0)
        && coverage.unchecked === 0 && coverage.pending === 0 && coverage.applicable === coverage.checked
        && !Object.keys(coverage.reasons ?? {}).length && !row.precise?.capped && !row.precise?.unavailable;
    });
}

export function deltaSummary(run: CheckRunRecord) {
  const stats = run.delta_stats;
  if (!stats) return '';
  const method = stats.fallback_full ? '已回退全量重算' + (stats.fallback_reason ? '（' + stats.fallback_reason + '）' : '') : '增量复核';
  const valid = stats.comparable === true && stats.baseline_run_id && hasCompleteRuleEvidence(run)
    && (!run.parent_run_id || run.parent_run_id === stats.baseline_run_id)
    && [stats.added, stats.unchanged, stats.resolved].every(n => Number.isSafeInteger(n) && n >= 0);
  return method + ' · ' + (valid
    ? '新增 ' + stats.added + ' · 持续 ' + stats.unchanged + ' · 已消除 ' + stats.resolved
    : '基线或覆盖不完整，无法复核变更');
}

export async function startRuleCheckDelta(baseline: CheckRunRecord, changed: readonly string[], options?: GenModelV1RequestOptions) {
  const { project, mdb, namespace, engines, rules, scope, bran_refno, attr_refnos, precise, respect_scope } = baseline;
  if (!baseline.durable || !baseline.run_id || !project || !mdb || !namespace || !hasCompleteRuleEvidence(baseline)) {
    throw new Error('增量复核需要已完成且覆盖完整的持久化基线');
  }
  const changed_refnos = [...new Set(changed.map(normalizeRuleRefnoToken))];
  if (!changed_refnos.length || changed_refnos.some(id => !/^[1-9]\d*_[1-9]\d*$/.test(id))) {
    throw new Error('请填写有效的变更构件编号');
  }
  const request = postParams({ engines, rules, scope, bran_refno, attr_refnos, precise, respect_scope }, options);
  return genModelV1Fetch<CheckRunRecord>(BASE + '/run-delta', {
    ...request, identity: { project, mdb, namespace },
    body: { ...request.body, baseline_run_id: baseline.run_id, changed_refnos },
  });
}

export function getRuleCheckRun(id: string, options?: GenModelV1RequestOptions) {
  return genModelV1Fetch<CheckRunRecord>(runPath(id), { ...options, cache: 'no-store' });
}

export function listRuleCheckRuns(offset: number, options?: GenModelV1RequestOptions) {
  return genModelV1Fetch<RuleRunPage<CheckRunRecord>>(runs, {
    ...options, cache: 'no-store', query: { limit: 20, offset },
  });
}

export function cancelRuleCheckRun(id: string, options?: GenModelV1RequestOptions) {
  return genModelV1Fetch<CheckRunRecord>(runPath(id) + '/cancel', {
    ...options, method: 'POST', query: { ...options?.identity },
  });
}

export function getRuleCheckFindings(
  id: string,
  offset: number,
  options?: GenModelV1RequestOptions,
  kind?: StoredFinding['kind'] | FindingScope,
) {
  return genModelV1Fetch<RuleRunPage<StoredFinding> & { run_id: string }>(runPath(id) + '/findings', {
    ...options, cache: 'no-store', query: typeof kind === 'object'
      ? { limit: 50, offset, ...kind }
      : { limit: 200, offset, kind },
  });
}

/** 交给浏览器下载管理器接收附件，避免在 JS 中把报告拼成字符串或反序列化。 */
export function ruleCheckReportUrl(
  run: Pick<CheckRunRecord, 'run_id' | 'project' | 'mdb' | 'namespace'>,
  format: 'json' | 'csv',
) {
  const { project, mdb, namespace } = run;
  const query = new URLSearchParams({ project, mdb, namespace, format });
  return buildGenModelV1Url(runPath(run.run_id) + '/report') + '?' + query;
}

export function hasCurrentGeometryCoverage(response: RunMetadata): boolean {
  return response.summary.geometry_coverage_version === 1;
}

function metadata(response: RunMetadata) {
  return {
    geometryCoverageVersion: response.summary.geometry_coverage_version ?? 0,
    legacy: !hasCurrentGeometryCoverage(response),
    warnings: [...(response.warnings ?? []), ...(response.summary.degraded_reasons ?? [])],
    rulePackRevision: response.rule_pack_revision,
    rulePackChecksum: response.rule_pack_checksum,
    readinessStatus: response.readiness_status,
    detailsComplete: response.summary.details_complete,
    verdict: hasCurrentGeometryCoverage(response) ? response.summary.verdict : undefined,
  };
}

export function normalizeQuickBatch(response: QuickRunResponse, request: RuleCheckRequest): UnifiedRuleCheckBatchResult {
  const [engine] = request.engines;
  let batch: UnifiedRuleCheckBatchResult | undefined;
  if (engine === 'spatial' && response.spatial) batch = normalizeSpatialResponse(response.spatial, request);
  if (engine === 'bran' && response.bran) {
    batch = normalizeBranRunAllResponse(response.bran);
    batch.branchRefno = request.bran_refno;
  }
  if (engine === 'rooms' && response.rooms) batch = normalizeRoomResponse(response.rooms);
  if (engine === 'attrs' && response.attrs) batch = normalizeAttrResponse(response.attrs);
  if (!batch) throw new Error(response.warnings?.join(' · ') || '校验服务未返回该引擎的检查结果');
  const meta = metadata(response);
  if (meta.legacy) batch.results.forEach((r) => { r.coverageUnknown = true; });
  return { ...batch, ...meta, warnings: [...new Set([...meta.warnings, ...batch.warnings])] };
}

/** Keep zero-finding rules from the summary. Legacy runs only know the rows they retained. */
export function normalizeStoredBatches(
  run: CheckRunRecord,
  findings: StoredFinding[],
  catalog: UnifiedRuleCatalogRow[],
): UnifiedRuleCheckBatchResult[] {
  const catalogByKey = new Map(catalog.map((row) => [row.engine + ':' + row.id, row]));
  const results = new Map<string, UnifiedRuleResult>();
  for (const row of run.summary.rule_results ?? []) {
    const key = row.engine + ':' + row.rule_id;
    const entry = catalogByKey.get(key);
    results.set(key, {
      engine: row.engine, id: row.rule_id, issue: entry?.issue ?? 0, discipline: row.discipline,
      title: row.title || entry?.title || row.rule_id,
      requirement: row.effective_requirement || entry?.requirement || '',
      ...normalizeRuleEvidence(row),
      precise: normalizePreciseStats(row.precise, row.violation_total),
      checkedCount: row.coverage?.checked ?? 0,
      violationTotal: row.violation_total, truncated: row.truncated,
      relation: entry?.relation, warnings: [], violations: [], pendingReviews: [],
    });
  }
  for (const finding of findings) {
    const key = finding.engine + ':' + finding.rule_id;
    const entry = catalogByKey.get(key);
    const source = finding.source_refno;
    const target = finding.target_refno;
    let rule = results.get(key);
    if (!rule) {
      rule = {
        engine: finding.engine, id: finding.rule_id, issue: finding.issue, discipline: finding.discipline,
        title: entry?.title || finding.rule_id,
        requirement: finding.effective_requirement || '历史要求未知',
        checkedCount: 0, violationTotal: 0, truncated: false, warnings: [], violations: [], pendingReviews: [],
      };
      results.set(key, rule);
    }
    if (finding.kind === 'pending_review') {
      rule.pendingReviews?.push({
        seq: finding.seq, fingerprint: finding.fingerprint,
        source_refno: source, target_refno: target ?? '', measured_mm: finding.measured_mm, reason: finding.reason || finding.detail,
      });
      continue;
    }
    rule.violations.push({
      witness: finding.witness, evidence: finding.evidence, seq: finding.seq, fingerprint: finding.fingerprint,
      key: run.run_id + ':' + finding.seq, engine: finding.engine, ruleId: finding.rule_id,
      issue: finding.issue, discipline: finding.discipline, title: rule.title,
      requirement: finding.effective_requirement || rule.requirement, severity: normalizeSeverity(finding.severity),
      sourceLabel: source, targetLabel: target ?? finding.room_num ?? '-',
      roomNum: finding.room_num, branchRefno: finding.branch_refno,
      measuredMm: finding.measured_mm, thresholdMm: finding.threshold_mm,
      unit: entry?.unit, accuracy: normalizeAccuracy(finding.accuracy),
      highlightColor: finding.highlight_color, copyNamed: finding.copy_named,
      exactSurfaceMm: finding.exact_surface_mm, marginMm: finding.margin_mm,
      highlightRefnos: (finding.highlight_refnos?.length ? finding.highlight_refnos : [source, target ?? ''])
        .map(normalizeRuleRefnoToken).filter(Boolean),
      detail: finding.detail,
    });
    rule.violationTotal = Math.max(rule.violationTotal, rule.violations.length);
  }
  const meta = metadata(run);
  return run.engines.map((engine) => {
    const rows = [...results.values()].filter((r) => r.engine === engine);
    if (meta.legacy) rows.forEach((r) => { r.coverageUnknown = true; });
    return {
      ...meta, engine, results: rows, rulesRun: rows.length,
      precise: engine === 'spatial' && run.precise && rows.some((r) => !!r.precise),
      preciseStatus: engine === 'spatial' && run.precise && rows.some((r) => !!r.precise)
        ? run.summary.degraded_reasons?.includes('spatial precise_status=failed') ? 'failed' as const
          : rows.some((r) => r.precise?.unavailable || r.precise?.capped) ? 'partial' as const : 'full' as const
        : undefined,
      legacy: meta.legacy || !run.summary.rule_results?.length, scopeApplied: engine === 'spatial' || engine === 'bran' ? run.scope : undefined,
      branchRefno: engine === 'bran' ? run.bran_refno : undefined,
    };
  });
}
