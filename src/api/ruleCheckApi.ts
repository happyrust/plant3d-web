/**
 * 三维模型规范校验（gen-model GitHub #174）前端 API 客户端与统一视图模型映射。
 *
 * 对接四套 `/api/v1/rule-check/*` 端点：
 * - 空间规则：`GET /api/v1/rule-check/rules`、`GET /api/v1/rule-check/run[?precise=1]`
 * - BRAN 拓扑规则：`GET /api/v1/rule-check/bran/rules`、`GET /api/v1/rule-check/bran/run?refno=<bran>`、
 *   `GET /api/v1/rule-check/bran/run-all`（全项目逐根）
 * - 房间语义规则：`GET /api/v1/rule-check/rooms/rules`、`GET /api/v1/rule-check/rooms/run`
 * - 属性/通道/火灾分区规则：`GET /api/v1/rule-check/attrs/rules`、`GET /api/v1/rule-check/attrs/run[?refno=a,b,c]`
 */

import { genModelV1Fetch, type GenModelV1RequestOptions } from '@/api/genModelV1Api';

export type RuleCheckEngine = 'spatial' | 'bran' | 'rooms' | 'attrs';

export type RuleCheckSeverity = 'violation' | 'warning' | 'reminder' | 'semi_auto';

export type RuleVerdict = 'passed' | 'violated' | 'partial' | 'uncheckable' | 'not_applicable' | 'manual_required';

export interface RuleCoverage {
  unit: string;
  applicable: number;
  checked: number;
  measured?: number;
  proven_safe?: number;
  from_baseline?: number;
  selected_items?: number;
  unchecked_rooms?: string[];
  unchecked: number;
  not_applicable: number;
  pending: number;
  reasons: Record<string, number>;
}

export interface RuleResultEvidence {
  coverage?: RuleCoverage;
  verdict?: RuleVerdict;
  effective_requirement?: string;
  retained_count?: number;
  reason_codes?: string[];
  severity?: string;
  severity_counts?: Record<string, number>;
}

export interface RulePendingReview {
  seq?: number;
  fingerprint?: string;
  source_refno: string;
  target_refno: string;
  measured_mm?: number;
  reason: string;
}

export type RuleCheckHighlightColor = 'red' | 'yellow';

/** 实测值口径：`exact` 为三维网格外表面距（精算），`aabb` 为包围盒距离（估算，真实距离的下界）。 */
export type RuleCheckAccuracy = 'exact' | 'aabb';

/** 精确复核执行状态：`full` 全部精算，`partial` 超上限部分精算，`failed` 未执行（整批退回估算）。 */
export type RuleCheckPreciseStatus = 'full' | 'partial' | 'failed';

// ---------------------------------------------------------------------------
// 后端原始契约类型（与 gen-model `src/fast_model/rule_check/*.rs` 逐字段对齐）
// ---------------------------------------------------------------------------

export interface SpatialRuleRelationJson {
  kind: 'exact' | 'related' | string;
  peer_id: string;
  is_secondary?: boolean;
  note: string;
}

export interface SpatialRuleCatalogRow {
  id: string;
  issue: number;
  discipline: string;
  title: string;
  requirement: string;
  threshold_mm: number;
  unit: string;
  precise_refinable?: boolean;
  relation?: SpatialRuleRelationJson;
}

export interface SpatialItemJson {
  refno: string | number;
  noun: string;
}

export interface RuleWitness {
  source_point: [number, number, number];
  target_point: [number, number, number];
  intersects: boolean;
  method: string;
}

export interface RuleTriggerEvidence {
  condition: string;
  refnos: string[];
}

export interface SpatialViolationJson {
  witness?: RuleWitness;
  source: SpatialItemJson;
  target: SpatialItemJson;
  measured_mm: number;
  threshold_mm: number;
  margin_mm: number;
  highlight_refnos: string[];
  /** `aabb` 或 `exact-surface`；旧版后端不返回。 */
  accuracy?: string;
  /** 网格外表面距（mm，未扣隔热层），只在 `precise=1` 且两侧都有网格时返回。 */
  exact_surface_mm?: number;
  /** 源或目标（或其所在 BRAN / PIPE）叫 E3D 复制名 `Copy-of-…`；为 false 时后端不输出。 */
  copy_named?: boolean;
}

export interface SpatialPreciseStatsJson {
  refinable: boolean;
  aabb_findings: number;
  candidates: number;
  exact: number;
  unavailable: number;
  capped?: number;
  cleared: number;
  dedup_merged?: number;
  kept?: number;
}

export interface SpatialRuleResultJson extends RuleResultEvidence {
  id: string;
  issue: number;
  discipline: string;
  title: string;
  requirement: string;
  unit: string;
  source_items: number;
  target_items: number;
  violation_total: number;
  violations: SpatialViolationJson[];
  truncated: boolean;
  precise?: SpatialPreciseStatsJson;
  pending_reviews?: RulePendingReview[];
  relation?: SpatialRuleRelationJson;
}

export interface SpatialRuleCheckResponse {
  tree_state: string;
  /** 本次是否真的做了网格精算（请求 `precise=1` 且后端没有整批放弃）。 */
  precise?: boolean;
  /** `precise=1` 时的执行状态：`full` 全量精算、`partial` 超上限部分精算、`failed` 未执行。 */
  precise_status?: RuleCheckPreciseStatus | string;
  precise_pairs_total?: number;
  precise_pairs_capped?: number;
  scope_applied?: string[];
  rules_run: number;
  results: SpatialRuleResultJson[];
  elapsed_ms: number;
  warnings: string[];
}

export interface BranRuleCatalogRow {
  id: string;
  issue: number;
  discipline: string;
  title: string;
  requirement: string;
  unit: string;
}

export interface BranElemRefJson {
  refno: string;
  noun: string;
  order: number;
  weld_number?: string;
  weld_kind?: string;
}

export interface BranViolationJson {
  source: BranElemRefJson;
  target: BranElemRefJson;
  measured_mm: number;
  threshold_mm: number;
  margin_mm: number;
  outside_diameter_mm?: number;
  severity?: 'reminder' | 'semi_auto' | string;
  highlight_refnos: string[];
  detail: string;
}

export interface BranRuleResultJson extends RuleResultEvidence {
  id: string;
  issue: number;
  discipline: string;
  title: string;
  requirement: string;
  unit: string;
  checked_pairs: number;
  violation_total: number;
  violations: BranViolationJson[];
  truncated: boolean;
  warnings: string[];
}

export interface BranRuleCheckResponse {
  branch_refno: string;
  flow_direction: string | null;
  elem_count: number;
  rules_run: number;
  results: BranRuleResultJson[];
  warnings: string[];
}

export interface BranRunAllViolationJson extends BranViolationJson {
  branch_refno: string;
}

export interface BranRunAllRuleResultJson extends RuleResultEvidence {
  id: string;
  issue: number;
  discipline: string;
  title: string;
  requirement: string;
  unit: string;
  brans_checked: number;
  warnings?: string[];
  checked_pairs: number;
  violation_total: number;
  violations: BranRunAllViolationJson[];
  truncated: boolean;
}

export interface BranRunAllResponse {
  brans_total: number;
  brans_checked: number;
  brans_skipped?: number;
  brans_missing_db?: number;
  brans_failed: number;
  scope_applied?: string[];
  rules_run: number;
  results: BranRunAllRuleResultJson[];
  elapsed_ms: number;
  warnings: string[];
}

export interface RoomRuleCatalogRow {
  id: string;
  issue: number;
  discipline: string;
  title: string;
  requirement: string;
  unit: string;
}

export interface RoomViolationJson {
  room_num: string;
  source_refnos: string[];
  target_refnos: string[];
  measured_mm: number;
  threshold_mm: number;
  margin_mm: number;
  has_column: boolean;
  highlight_refnos: string[];
  detail: string;
}

export interface RoomRuleResultJson extends RuleResultEvidence {
  id: string;
  issue: number;
  discipline: string;
  title: string;
  requirement: string;
  unit: string;
  rooms_checked: number;
  violation_total: number;
  violations: RoomViolationJson[];
  truncated: boolean;
}

export interface RoomDiagnosticsJson {
  rooms_total: number;
  rooms_with_bounds: number;
  rooms_with_items: number;
  equipments_in_rooms: number;
  multi_room_equipments: number;
  cabinets_matched: number;
  batteries_matched: number;
  transformers_matched: number;
  electrical_rooms_matched: number;
  top_equipment_suffixes: { suffix: string; count: number }[];
}

export interface RoomRuleCheckResponse {
  tree_state: string;
  room_count: number;
  diagnostics?: RoomDiagnosticsJson;
  rules_run: number;
  results: RoomRuleResultJson[];
  elapsed_ms: number;
  warnings: string[];
}

export interface AttrRuleCatalogRow {
  id: string;
  issue: number;
  discipline: string;
  title: string;
  requirement: string;
  unit: string;
}

export interface AttrViolationJson {
  evidence?: RuleTriggerEvidence[];
  source_refno: string;
  source_noun: string;
  target_refno?: string;
  room_num?: string;
  measured_mm?: number;
  threshold_mm?: number;
  highlight_color?: RuleCheckHighlightColor | string;
  highlight_refnos: string[];
  detail: string;
}

export interface AttrRuleResultJson extends RuleResultEvidence {
  id: string;
  issue: number;
  discipline: string;
  title: string;
  requirement: string;
  unit?: string;
  checked_items: number;
  violation_total: number;
  violations: AttrViolationJson[];
  truncated: boolean;
}

export interface AttrRuleCheckResponse {
  tree_state: string;
  rules_run: number;
  results: AttrRuleResultJson[];
  elapsed_ms: number;
  warnings: string[];
}

// ---------------------------------------------------------------------------
// 统一前端视图模型
// ---------------------------------------------------------------------------

export interface UnifiedRuleRelation {
  kind: 'exact' | 'related';
  peerId: string;
  isSecondary: boolean;
  note: string;
}

export interface UnifiedRuleCatalogRow {
  engine: RuleCheckEngine;
  id: string;
  issue: number;
  discipline: string;
  title: string;
  requirement: string;
  unit: string;
  thresholdMm?: number;
  relation?: UnifiedRuleRelation;
}

export interface UnifiedRuleViolation {
  witness?: RuleWitness;
  evidence?: RuleTriggerEvidence[];
  fingerprint?: string;
  seq?: number;
  pendingReason?: string;
  key: string;
  engine: RuleCheckEngine;
  ruleId: string;
  issue: number;
  discipline: string;
  title: string;
  requirement: string;
  sourceLabel: string;
  targetLabel: string;
  roomNum?: string;
  measuredMm?: number;
  thresholdMm?: number;
  marginMm?: number;
  unit?: string;
  hasColumn?: boolean;
  severity: RuleCheckSeverity;
  highlightColor?: RuleCheckHighlightColor;
  highlightRefnos: string[];
  detail: string;
  accuracy?: RuleCheckAccuracy;
  exactSurfaceMm?: number;
  /** 全项目 BRAN 汇总时违规所在的 BRAN。 */
  branchRefno?: string;
  /** 一侧是 E3D 复制出来的副本（名字带 `Copy-of-` 前缀）。 */
  copyNamed?: boolean;
}

export interface UnifiedPreciseStats {
  refinable: boolean;
  /** 包围盒口径下有违规的源物项数（精算前）。 */
  aabbFindings: number;
  candidates: number;
  exact: number;
  /** 缺网格、保留包围盒结果的候选数。 */
  unavailable: number;
  /** 超过候选对上限未精算、保留包围盒结果的候选数。 */
  capped: number;
  /** 精算后全部候选都过阈值、被剔除的源物项数。 */
  cleared: number;
  /** 互检规则两个方向合并成一条所折掉的源物项数。 */
  dedupMerged: number;
  /** 最终检出数。仅有待复核候选的源对象单独统计。 */
  kept: number;
}

export interface UnifiedRuleResult {
  coverageUnknown?: boolean;
  coverage?: RuleCoverage;
  verdict?: RuleVerdict;
  retainedCount?: number;
  reasonCodes?: string[];
  severity?: RuleCheckSeverity;
  severityCounts?: Record<string, number>;
  pendingReviews?: RulePendingReview[];
  engine: RuleCheckEngine;
  id: string;
  issue: number;
  discipline: string;
  title: string;
  requirement: string;
  checkedCount: number;
  violationTotal: number;
  truncated: boolean;
  warnings: string[];
  violations: UnifiedRuleViolation[];
  precise?: UnifiedPreciseStats;
  relation?: UnifiedRuleRelation;
}

export interface UnifiedRoomDiagnostics {
  roomsTotal: number;
  roomsWithBounds: number;
  roomsWithItems: number;
  equipmentsInRooms: number;
  multiRoomEquipments: number;
  cabinetsMatched: number;
  batteriesMatched: number;
  transformersMatched: number;
  electricalRoomsMatched: number;
  topEquipmentSuffixes: { suffix: string; count: number }[];
}

export interface UnifiedRuleCheckBatchResult {
  geometryCoverageVersion?: number;
  rulePackRevision?: number;
  rulePackChecksum?: string;
  readinessStatus?: string;
  legacy?: boolean;
  verdict?: RuleVerdict;
  detailsComplete?: boolean;
  engine: RuleCheckEngine;
  treeState?: string;
  branchRefno?: string;
  roomCount?: number;
  roomDiagnostics?: UnifiedRoomDiagnostics;
  scopeApplied?: string[];
  rulesRun: number;
  elapsedMs?: number;
  warnings: string[];
  results: UnifiedRuleResult[];
  precise?: boolean;
  preciseStatus?: RuleCheckPreciseStatus;
  precisePairsTotal?: number;
  precisePairsCapped?: number;
  bransTotal?: number;
  bransChecked?: number;
  bransSkipped?: number;
  bransMissingDb?: number;
  bransFailed?: number;
}

/** 可精算规则的复核统计合计。 */
export interface UnifiedPreciseSummary {
  status: RuleCheckPreciseStatus;
  refinableRules: number;
  aabbFindings: number;
  cleared: number;
  dedupMerged: number;
  kept: number;
  candidates: number;
  exact: number;
  unavailable: number;
  capped: number;
}

export interface UnifiedBranRunAllSummary {
  bransTotal: number;
  bransChecked: number;
  bransSkipped: number;
  bransMissingDb: number;
  bransFailed: number;
  scopeApplied?: string[];
}

// ---------------------------------------------------------------------------
// Query 构造与请求封装
// ---------------------------------------------------------------------------

export function normalizeRuleRefnoToken(raw: string): string {
  return raw.trim().replace(/\//g, '_');
}

function formatRulesQuery(ids?: string[]): string | undefined {
  if (!ids || ids.length === 0) return undefined;
  const cleaned = ids.map((s) => s.trim()).filter(Boolean);
  return cleaned.length > 0 ? cleaned.join(',') : undefined;
}

function formatRefnoListQuery(refnos?: string[]): string | undefined {
  if (!refnos || refnos.length === 0) return undefined;
  const cleaned = refnos.map(normalizeRuleRefnoToken).filter(Boolean);
  return cleaned.length > 0 ? cleaned.join(',') : undefined;
}

export function fetchSpatialRulesCatalog(
  options?: GenModelV1RequestOptions,
): Promise<SpatialRuleCatalogRow[]> {
  return genModelV1Fetch<SpatialRuleCatalogRow[]>('/api/v1/rule-check/rules', { ...options });
}

/**
 * 规则执行请求默认超时预算（5 分钟）。
 * 全量 82 条空间规则叠加 Dabacon 属性/保温层遍历、网格精确复核（最多 300,000 候选对）
 * 或全项目 BRAN 拓扑扫描在大项目上实测可达 60–120 s，默认 30 s 会误中断正在进行的校验；
 * 用户仍可通过面板「取消」按钮经 `AbortSignal` 立即终止。
 */
export const RULE_CHECK_RUN_TIMEOUT_MS = 300_000;

export interface SpatialRuleCheckRunOptions {
  /** 最小净距类规则先包围盒估算，再按三维网格精算外表面距离。 */
  precise?: boolean;
  /** 可选 `SITE` / `ZONE` 范围 refno 列表（只收窄源物项，目标集保持全量）。 */
  scope?: string[];
}

export function runSpatialRuleCheck(
  ruleIds?: string[],
  options?: GenModelV1RequestOptions,
  runOptions?: SpatialRuleCheckRunOptions,
): Promise<SpatialRuleCheckResponse> {
  const scopeQuery = formatRefnoListQuery(runOptions?.scope);
  return genModelV1Fetch<SpatialRuleCheckResponse>('/api/v1/rule-check/run', {
    ...options,
    timeoutMs: options?.timeoutMs ?? RULE_CHECK_RUN_TIMEOUT_MS,
    query: {
      rules: formatRulesQuery(ruleIds),
      ...(runOptions?.precise ? { precise: '1' } : {}),
      ...(scopeQuery ? { scope: scopeQuery } : {}),
    },
  });
}

export function fetchBranRulesCatalog(
  options?: GenModelV1RequestOptions,
): Promise<BranRuleCatalogRow[]> {
  return genModelV1Fetch<BranRuleCatalogRow[]>('/api/v1/rule-check/bran/rules', { ...options });
}

export interface BranRuleCheckRunOptions {
  /** 按专业/关键字筛选目录而非手工勾选规则时置 true，使点名的仪表管规则仍按适用范围跳过。 */
  respectScope?: boolean;
  /** `bran/run-all` 可选 `SITE` / `ZONE` 范围 refno 列表。 */
  scope?: string[];
}

export function runBranRuleCheck(
  branchRefno: string,
  ruleIds?: string[],
  options?: GenModelV1RequestOptions,
  runOptions?: BranRuleCheckRunOptions,
): Promise<BranRuleCheckResponse> {
  return genModelV1Fetch<BranRuleCheckResponse>('/api/v1/rule-check/bran/run', {
    ...options,
    timeoutMs: options?.timeoutMs ?? RULE_CHECK_RUN_TIMEOUT_MS,
    query: {
      refno: normalizeRuleRefnoToken(branchRefno),
      rules: formatRulesQuery(ruleIds),
      ...(runOptions?.respectScope ? { respect_scope: '1' } : {}),
    },
  });
}

export function runBranRuleCheckAll(
  ruleIds?: string[],
  options?: GenModelV1RequestOptions,
  runOptions?: BranRuleCheckRunOptions,
): Promise<BranRunAllResponse> {
  const scopeQuery = formatRefnoListQuery(runOptions?.scope);
  return genModelV1Fetch<BranRunAllResponse>('/api/v1/rule-check/bran/run-all', {
    ...options,
    timeoutMs: options?.timeoutMs ?? RULE_CHECK_RUN_TIMEOUT_MS,
    query: {
      rules: formatRulesQuery(ruleIds),
      ...(runOptions?.respectScope ? { respect_scope: '1' } : {}),
      ...(scopeQuery ? { scope: scopeQuery } : {}),
    },
  });
}

export function fetchRoomRulesCatalog(
  options?: GenModelV1RequestOptions,
): Promise<RoomRuleCatalogRow[]> {
  return genModelV1Fetch<RoomRuleCatalogRow[]>('/api/v1/rule-check/rooms/rules', { ...options });
}

export function runRoomRuleCheck(
  ruleIds?: string[],
  options?: GenModelV1RequestOptions,
): Promise<RoomRuleCheckResponse> {
  return genModelV1Fetch<RoomRuleCheckResponse>('/api/v1/rule-check/rooms/run', {
    ...options,
    timeoutMs: options?.timeoutMs ?? RULE_CHECK_RUN_TIMEOUT_MS,
    query: { rules: formatRulesQuery(ruleIds) },
  });
}

export function fetchAttrRulesCatalog(
  options?: GenModelV1RequestOptions,
): Promise<AttrRuleCatalogRow[]> {
  return genModelV1Fetch<AttrRuleCatalogRow[]>('/api/v1/rule-check/attrs/rules', { ...options });
}

export function runAttrRuleCheck(
  ruleIds?: string[],
  scopeRefnos?: string[],
  options?: GenModelV1RequestOptions,
): Promise<AttrRuleCheckResponse> {
  return genModelV1Fetch<AttrRuleCheckResponse>('/api/v1/rule-check/attrs/run', {
    ...options,
    timeoutMs: options?.timeoutMs ?? RULE_CHECK_RUN_TIMEOUT_MS,
    query: {
      rules: formatRulesQuery(ruleIds),
      refno: formatRefnoListQuery(scopeRefnos),
    },
  });
}

const FALLBACK_SPATIAL_RELATIONS: Record<string, UnifiedRuleRelation> = {
  'layout-022': {
    kind: 'exact',
    peerId: 'layout-023',
    isSecondary: false,
    note: '与 layout-023 执行器口径完全等价（源表分列双金属/压力式温度计，模型均按 :YKSX=LT 与 L1+167 mm 判定）',
  },
  'layout-023': {
    kind: 'exact',
    peerId: 'layout-022',
    isSecondary: true,
    note: '与 layout-022 执行器口径完全等价（同批运行时面板默认合并至 layout-022）',
  },
  'layout-001': {
    kind: 'related',
    peerId: 'hyd-001-2',
    isSecondary: false,
    note: '对应水工 hyd-001-2（水工项另计隔热层外扩且按 >100 mm 严判；本条按 ≥100 mm 判）',
  },
  'hyd-001-2': {
    kind: 'related',
    peerId: 'layout-001',
    isSecondary: false,
    note: '对应布置 layout-001（本条计入隔热层外扩且按 >100 mm 严判；布置项按裸管 ≥100 mm 判）',
  },
  'layout-005': {
    kind: 'related',
    peerId: 'hyd-001-4',
    isSecondary: false,
    note: '对应水工 hyd-001-4 / hyd-001-5（水工拆裸管与保温管且按 >50 mm 严判；本条合并判定 ≥50 mm）',
  },
  'hyd-001-4': {
    kind: 'related',
    peerId: 'layout-005',
    isSecondary: false,
    note: '对应布置 layout-005（本条仅查裸管且按 >50 mm 严判，保温管归 hyd-001-5）',
  },
  'layout-002': {
    kind: 'related',
    peerId: 'hyd-001-3',
    isSecondary: false,
    note: '对应水工 hyd-001-3（水工项按 >50 mm 严判；本条按 ≥50 mm 判）',
  },
  'hyd-001-3': {
    kind: 'related',
    peerId: 'layout-002',
    isSecondary: false,
    note: '对应布置 layout-002（本条按 >50 mm 严判；布置项按 ≥50 mm 判）',
  },
};

export function resolveSpatialRuleRelation(
  id: string,
  raw?: SpatialRuleRelationJson,
): UnifiedRuleRelation | undefined {
  if (raw) {
    return {
      kind: raw.kind === 'exact' ? 'exact' : 'related',
      peerId: raw.peer_id,
      isSecondary: raw.is_secondary === true,
      note: raw.note,
    };
  }
  return FALLBACK_SPATIAL_RELATIONS[id];
}

/** 并行加载四套规则引擎的全部内置规则目录（任一端点暂不可用时记录告警，不阻塞其余引擎）。 */
export async function fetchAllRuleCatalogs(
  options?: GenModelV1RequestOptions,
): Promise<{ rules: UnifiedRuleCatalogRow[]; warnings: string[]; failedEngines: RuleCheckEngine[] }> {
  const warnings: string[] = [];
  const rules: UnifiedRuleCatalogRow[] = [];

  const [spatial, bran, rooms, attrs] = await Promise.allSettled([
    fetchSpatialRulesCatalog(options),
    fetchBranRulesCatalog(options),
    fetchRoomRulesCatalog(options),
    fetchAttrRulesCatalog(options),
  ]);

  if (spatial.status === 'fulfilled') {
    for (const r of spatial.value) {
      rules.push({
        engine: 'spatial',
        id: r.id,
        issue: r.issue,
        discipline: r.discipline,
        title: r.title,
        requirement: r.requirement,
        unit: r.unit,
        thresholdMm: r.threshold_mm,
        relation: resolveSpatialRuleRelation(r.id, r.relation),
      });
    }
  } else {
    warnings.push(`空间规则目录加载失败：${String(spatial.reason?.message ?? spatial.reason)}`);
  }

  if (bran.status === 'fulfilled') {
    for (const r of bran.value) {
      rules.push({
        engine: 'bran',
        id: r.id,
        issue: r.issue,
        discipline: r.discipline,
        title: r.title,
        requirement: r.requirement,
        unit: r.unit,
      });
    }
  } else {
    warnings.push(`BRAN 拓扑规则目录加载失败：${String(bran.reason?.message ?? bran.reason)}`);
  }

  if (rooms.status === 'fulfilled') {
    for (const r of rooms.value) {
      rules.push({
        engine: 'rooms',
        id: r.id,
        issue: r.issue,
        discipline: r.discipline,
        title: r.title,
        requirement: r.requirement,
        unit: r.unit,
      });
    }
  } else {
    warnings.push(`房间语义规则目录加载失败：${String(rooms.reason?.message ?? rooms.reason)}`);
  }

  if (attrs.status === 'fulfilled') {
    for (const r of attrs.value) {
      rules.push({
        engine: 'attrs',
        id: r.id,
        issue: r.issue,
        discipline: r.discipline,
        title: r.title,
        requirement: r.requirement,
        unit: r.unit,
      });
    }
  } else {
    warnings.push(`属性/通道/火灾分区规则目录加载失败：${String(attrs.reason?.message ?? attrs.reason)}`);
  }

  const failedEngines: RuleCheckEngine[] = [];
  if (spatial.status === 'rejected') failedEngines.push('spatial');
  if (bran.status === 'rejected') failedEngines.push('bran');
  if (rooms.status === 'rejected') failedEngines.push('rooms');
  if (attrs.status === 'rejected') failedEngines.push('attrs');
  return { rules, warnings, failedEngines };
}

// ---------------------------------------------------------------------------
// 响应标准化映射
// ---------------------------------------------------------------------------

export function normalizeSeverity(raw?: string): RuleCheckSeverity {
  if (raw === 'warning') return 'warning';
  if (raw === 'reminder') return 'reminder';
  if (raw === 'semi_auto') return 'semi_auto';
  return 'violation';
}

function normalizeHighlightColor(raw?: string): RuleCheckHighlightColor | undefined {
  if (raw === 'red' || raw === 'yellow') return raw;
  return undefined;
}

export function normalizeAccuracy(raw?: string): RuleCheckAccuracy | undefined {
  if (raw === 'exact' || raw === 'exact-surface' || raw === 'exact_surface') return 'exact';
  if (raw === 'aabb') return 'aabb';
  return undefined;
}

export function normalizePreciseStats(
  raw?: SpatialPreciseStatsJson,
  violationTotal = 0,
): UnifiedPreciseStats | undefined {
  if (!raw) return undefined;
  const kept = raw.kept ?? (raw.refinable ? violationTotal : Math.max(0, raw.aabb_findings - raw.cleared));
  const dedupMerged = raw.dedup_merged ?? Math.max(0, raw.aabb_findings - raw.cleared - kept);
  return {
    refinable: raw.refinable,
    aabbFindings: raw.aabb_findings,
    candidates: raw.candidates,
    exact: raw.exact,
    unavailable: raw.unavailable,
    capped: raw.capped ?? 0,
    cleared: raw.cleared,
    dedupMerged,
    kept,
  };
}

function normalizePreciseStatus(
  rawStatus: string | undefined,
  precise: boolean,
  cappedTotal: number,
  requestedPrecise?: boolean,
): RuleCheckPreciseStatus | undefined {
  if (rawStatus === 'full' || rawStatus === 'partial' || rawStatus === 'failed') {
    return rawStatus;
  }
  if (precise) {
    return cappedTotal > 0 ? 'partial' : 'full';
  }
  if (requestedPrecise) {
    return 'failed';
  }
  return undefined;
}

export function normalizeRuleEvidence(r: RuleResultEvidence) {
  return {
    coverage: r.coverage,
    verdict: r.verdict,
    retainedCount: r.retained_count,
    reasonCodes: r.reason_codes ?? [],
    severity: r.severity ? normalizeSeverity(r.severity) : undefined,
    severityCounts: r.severity_counts,
  };
}

export function normalizeSpatialResponse(
  res: SpatialRuleCheckResponse,
  runOptions?: SpatialRuleCheckRunOptions,
): UnifiedRuleCheckBatchResult {
  const precise = res.precise === true;
  const mappedResults = (res.results ?? []).map((r) => ({
    engine: 'spatial' as const,
    id: r.id,
    issue: r.issue,
    discipline: r.discipline,
    title: r.title,
    requirement: r.effective_requirement || r.requirement,
    ...normalizeRuleEvidence(r),
    checkedCount: r.coverage?.checked ?? 0,
    violationTotal: r.violation_total,
    truncated: r.truncated,
    warnings: [],
    precise: normalizePreciseStats(r.precise, r.violation_total),
    pendingReviews: r.pending_reviews ?? [],
    relation: resolveSpatialRuleRelation(r.id, r.relation),
    violations: (r.violations ?? []).map((v, idx) => {
      const srcRef = v.highlight_refnos?.[0] ?? String(v.source.refno);
      const tgtRef = v.highlight_refnos?.[1] ?? String(v.target.refno);
      const accuracy = normalizeAccuracy(v.accuracy);
      const multipleValues = r.id.toLowerCase() === 'hvac-007';
      const threshold = multipleValues ? '' : `，阈值 ${v.threshold_mm.toFixed(1)} ${r.unit}`;
      const basis = accuracy === 'exact' ? '网格精算；' : accuracy === 'aabb' && precise ? '包围盒估算；' : '';
      return {
        key: `spatial:${r.id}:${idx}:${srcRef}:${tgtRef}`,
        engine: 'spatial' as const,
        ruleId: r.id,
        issue: r.issue,
        discipline: r.discipline,
        title: r.title,
        requirement: r.effective_requirement || r.requirement,
        sourceLabel: `${v.source.noun} ${srcRef}`,
        targetLabel: `${v.target.noun} ${tgtRef}`,
        measuredMm: v.measured_mm,
        thresholdMm: v.threshold_mm,
        marginMm: v.margin_mm,
        unit: r.unit,
        severity: normalizeSeverity(r.severity),
        highlightRefnos: (v.highlight_refnos ?? []).map(normalizeRuleRefnoToken).filter(Boolean),
        accuracy,
        exactSurfaceMm: v.exact_surface_mm,
        witness: v.witness,
        copyNamed: v.copy_named === true || undefined,
        detail: `${v.source.noun} ${srcRef} ↔ ${v.target.noun} ${tgtRef} 实测 ${v.measured_mm.toFixed(1)} ${r.unit}（${basis}规范 ${r.effective_requirement || r.requirement}${threshold}）`,
      };
    }),
  }));
  const cappedFromRules = mappedResults.reduce((acc, r) => acc + (r.precise?.capped ?? 0), 0);
  const precisePairsCapped = res.precise_pairs_capped ?? cappedFromRules;
  const preciseStatus = normalizePreciseStatus(
    res.precise_status,
    precise,
    precisePairsCapped,
    runOptions?.precise,
  );
  return {
    engine: 'spatial',
    treeState: res.tree_state,
    precise,
    preciseStatus,
    precisePairsTotal: res.precise_pairs_total,
    precisePairsCapped: precisePairsCapped > 0 ? precisePairsCapped : undefined,
    scopeApplied: res.scope_applied,
    rulesRun: res.rules_run,
    elapsedMs: res.elapsed_ms,
    warnings: res.warnings ?? [],
    results: mappedResults,
  };
}

function extractRealRefnoTokens(raw?: string): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split('~')) {
    const token = normalizeRuleRefnoToken(part);
    if (/^\d+_\d+$/.test(token) && !out.includes(token)) {
      out.push(token);
    }
  }
  return out;
}

function resolveBranHighlightRefnos(v: BranViolationJson, branchRefno: string): string[] {
  const direct = (v.highlight_refnos ?? []).map(normalizeRuleRefnoToken).filter(Boolean);
  if (direct.length > 0) return direct;
  const fallback = [
    ...extractRealRefnoTokens(v.source?.refno),
    ...extractRealRefnoTokens(v.target?.refno),
  ];
  const unique = Array.from(new Set(fallback));
  if (unique.length > 0) return unique;
  const branch = normalizeRuleRefnoToken(branchRefno);
  return branch ? [branch] : [];
}

export function normalizeBranResponse(res: BranRuleCheckResponse): UnifiedRuleCheckBatchResult {
  return {
    engine: 'bran',
    branchRefno: res.branch_refno,
    rulesRun: res.rules_run,
    warnings: res.warnings ?? [],
    results: (res.results ?? []).map((r) => ({
      engine: 'bran',
      id: r.id,
      issue: r.issue,
      discipline: r.discipline,
      title: r.title,
      requirement: r.effective_requirement || r.requirement,
      ...normalizeRuleEvidence(r),
      checkedCount: r.coverage?.checked ?? r.checked_pairs ?? 0,
      violationTotal: r.violation_total,
      truncated: r.truncated,
      warnings: r.warnings ?? [],
      violations: (r.violations ?? []).map((v, idx) =>
        toUnifiedBranViolation(r, v, `bran:${r.id}:${idx}:${v.source.refno}:${v.target.refno}`, res.branch_refno),
      ),
    })),
  };
}

export function normalizeBranRunAllResponse(res: BranRunAllResponse): UnifiedRuleCheckBatchResult {
  return {
    engine: 'bran',
    rulesRun: res.rules_run,
    elapsedMs: res.elapsed_ms,
    bransTotal: res.brans_total,
    bransChecked: res.brans_checked,
    bransSkipped: res.brans_skipped ?? 0,
    bransMissingDb: res.brans_missing_db ?? 0,
    bransFailed: res.brans_failed,
    scopeApplied: res.scope_applied,
    warnings: res.warnings ?? [],
    results: (res.results ?? []).map((r) => ({
      engine: 'bran',
      id: r.id,
      issue: r.issue,
      discipline: r.discipline,
      title: r.title,
      requirement: r.effective_requirement || r.requirement,
      ...normalizeRuleEvidence(r),
      checkedCount: r.coverage?.checked ?? r.checked_pairs ?? 0,
      violationTotal: r.violation_total,
      truncated: r.truncated,
      warnings: r.warnings ?? [],
      violations: (r.violations ?? []).map((v, idx) => ({
        ...toUnifiedBranViolation(
          r,
          v,
          `bran-all:${r.id}:${idx}:${v.branch_refno}:${v.source.refno}:${v.target.refno}`,
          v.branch_refno,
        ),
        branchRefno: normalizeRuleRefnoToken(v.branch_refno),
      })),
    })),
  };
}

function toUnifiedBranViolation(
  rule: BranRuleCatalogRow & RuleResultEvidence,
  v: BranViolationJson,
  key: string,
  branchRefno: string,
): UnifiedRuleViolation {
  return {
    key,
    engine: 'bran',
    ruleId: rule.id,
    issue: rule.issue,
    discipline: rule.discipline,
    title: rule.title,
    requirement: rule.effective_requirement || rule.requirement,
    sourceLabel: `${v.source.noun} ${v.source.refno}`,
    targetLabel: `${v.target.noun} ${v.target.refno}`,
    measuredMm: v.measured_mm,
    thresholdMm: v.threshold_mm,
    marginMm: v.margin_mm,
    unit: rule.unit,
    severity: normalizeSeverity(rule.severity || v.severity),
    highlightRefnos: resolveBranHighlightRefnos(v, branchRefno),
    detail: v.detail,
  };
}

export function normalizeRoomResponse(res: RoomRuleCheckResponse): UnifiedRuleCheckBatchResult {
  const diag = res.diagnostics;
  return {
    engine: 'rooms',
    treeState: res.tree_state,
    roomCount: res.room_count,
    roomDiagnostics: diag
      ? {
        roomsTotal: diag.rooms_total,
        roomsWithBounds: diag.rooms_with_bounds,
        roomsWithItems: diag.rooms_with_items,
        equipmentsInRooms: diag.equipments_in_rooms,
        multiRoomEquipments: diag.multi_room_equipments,
        cabinetsMatched: diag.cabinets_matched,
        batteriesMatched: diag.batteries_matched,
        transformersMatched: diag.transformers_matched,
        electricalRoomsMatched: diag.electrical_rooms_matched,
        topEquipmentSuffixes: diag.top_equipment_suffixes ?? [],
      }
      : undefined,
    rulesRun: res.rules_run,
    elapsedMs: res.elapsed_ms,
    warnings: res.warnings ?? [],
    results: (res.results ?? []).map((r) => ({
      engine: 'rooms',
      id: r.id,
      issue: r.issue,
      discipline: r.discipline,
      title: r.title,
      requirement: r.effective_requirement || r.requirement,
      ...normalizeRuleEvidence(r),
      checkedCount: r.coverage?.checked ?? r.rooms_checked ?? 0,
      violationTotal: r.violation_total,
      truncated: r.truncated,
      warnings: [],
      violations: (r.violations ?? []).map((v, idx) => ({
        key: `rooms:${r.id}:${idx}:${v.room_num}`,
        engine: 'rooms',
        ruleId: r.id,
        issue: r.issue,
        discipline: r.discipline,
        title: r.title,
        requirement: r.effective_requirement || r.requirement,
        sourceLabel: v.source_refnos.join(', ') || v.room_num,
        targetLabel: v.target_refnos.join(', ') || '-',
        roomNum: v.room_num,
        measuredMm: v.measured_mm,
        thresholdMm: v.threshold_mm,
        marginMm: v.margin_mm,
        unit: r.unit,
        hasColumn: v.has_column,
        severity: normalizeSeverity(r.severity),
        highlightRefnos: (v.highlight_refnos ?? []).map(normalizeRuleRefnoToken).filter(Boolean),
        detail: v.detail,
      })),
    })),
  };
}

export function normalizeAttrResponse(res: AttrRuleCheckResponse): UnifiedRuleCheckBatchResult {
  return {
    engine: 'attrs',
    treeState: res.tree_state,
    rulesRun: res.rules_run,
    elapsedMs: res.elapsed_ms,
    warnings: res.warnings ?? [],
    results: (res.results ?? []).map((r) => ({
      engine: 'attrs',
      id: r.id,
      issue: r.issue,
      discipline: r.discipline,
      title: r.title,
      requirement: r.effective_requirement || r.requirement,
      ...normalizeRuleEvidence(r),
      checkedCount: r.coverage?.checked ?? r.checked_items ?? 0,
      violationTotal: r.violation_total,
      truncated: r.truncated,
      warnings: [],
      violations: (r.violations ?? []).map((v, idx) => ({
        key: `attrs:${r.id}:${idx}:${v.source_refno}:${v.target_refno ?? ''}`,
        engine: 'attrs',
        ruleId: r.id,
        issue: r.issue,
        discipline: r.discipline,
        title: r.title,
        requirement: r.effective_requirement || r.requirement,
        sourceLabel: `${v.source_noun} ${v.source_refno}`,
        targetLabel: v.target_refno ?? (v.room_num ?? '-'),
        roomNum: v.room_num,
        measuredMm: v.measured_mm,
        thresholdMm: v.threshold_mm,
        unit: r.unit,
        severity: normalizeSeverity(r.severity),
        evidence: v.evidence,
        highlightColor: normalizeHighlightColor(v.highlight_color),
        highlightRefnos: (v.highlight_refnos ?? []).map(normalizeRuleRefnoToken).filter(Boolean),
        detail: v.detail,
      })),
    })),
  };
}
