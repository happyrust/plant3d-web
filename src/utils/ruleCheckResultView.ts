import type { RuleCheckEngine, UnifiedRuleViolation } from '@/api/ruleCheckApi';

export type RuleCheckResultSeverityFilter =
  | 'all'
  | 'violation'
  | 'reminder'
  | 'semi_auto'
  | 'firezone';

export type RuleCheckResultAccuracyFilter = 'all' | 'exact' | 'aabb';

/** 「Copy-of 副本」标记的可搜文字：关键词输入「副本」或「copy」就能筛出带标记的行。 */
const COPY_TAG_TEXT = 'copy-of 副本';

export type RuleCheckResultFilterOptions = {
  severity: RuleCheckResultSeverityFilter;
  keyword: string;
  accuracy?: RuleCheckResultAccuracyFilter;
  /** 只留这些专业；空数组不限。 */
  disciplines?: string[];
  /** 只留这条规则（`ruleViolationKey` 的值）。 */
  ruleKey?: string | null;
  copyOnly?: boolean;
};

export type RuleCheckResultSeverityCounts = Record<RuleCheckResultSeverityFilter, number>;

export type RuleCheckResultAccuracyCounts = Record<RuleCheckResultAccuracyFilter, number>;

export type RuleViolationGroup = {
  key: string;
  engine: RuleCheckEngine;
  ruleId: string;
  issue: number;
  discipline: string;
  title: string;
  requirement: string;
  violations: UnifiedRuleViolation[];
  allHighlightRefnos: string[];
};

export function countViolationsByResultSeverity(
  violations: UnifiedRuleViolation[],
): RuleCheckResultSeverityCounts {
  const counts: RuleCheckResultSeverityCounts = {
    all: violations.length,
    violation: 0,
    reminder: 0,
    semi_auto: 0,
    firezone: 0,
  };
  for (const v of violations) {
    if (v.highlightColor) counts.firezone += 1;
    if (v.severity === 'reminder') counts.reminder += 1;
    else if (v.severity === 'semi_auto') counts.semi_auto += 1;
    else counts.violation += 1;
  }
  return counts;
}

export function ruleViolationKey(v: Pick<UnifiedRuleViolation, 'engine' | 'ruleId'>): string {
  return `${v.engine}:${v.ruleId}`;
}

export function countViolationsByDiscipline(violations: UnifiedRuleViolation[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const v of violations) {
    counts[v.discipline] = (counts[v.discipline] ?? 0) + 1;
  }
  return counts;
}

/** 把网络与 gen-model 的报错改成一句话；认不出来的原样返回。 */
export function describeRuleCheckError(message: string): string {
  if (/Failed to fetch|NetworkError|ECONNREFUSED|ERR_CONNECTION|fetch failed/i.test(message)) {
    return '连不上 gen-model（后端没有响应）';
  }
  const http = /HTTP (\d{3})/.exec(message);
  if (http) {
    const code = Number(http[1]);
    if (code === 404) return 'gen-model 没有这个接口（可能是旧版本后端）';
    if (code >= 500) return `gen-model 服务出错（HTTP ${code}）`;
    if (code >= 400) return `gen-model 拒绝了请求（HTTP ${code}）`;
  }
  if (/timed? ?out|超时/i.test(message)) return '请求超时';
  return message;
}

/** 850 → `850 ms`，52010 → `52.0 s`，161000 → `2 分 41 秒`。 */
export function formatRuleCheckDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)} s`;
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds > 0 ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

/** 运行中的计时：72000 → `01:12`。 */
export function formatRuleCheckClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/** 区分有效数值违规与后端“无量化指标”占位（`measured=0, threshold=0, margin in {-1, 0}`）。 */
export function hasViolationDisplayMetrics(
  v: Pick<UnifiedRuleViolation, 'measuredMm' | 'thresholdMm' | 'marginMm'>,
): boolean {
  if (v.measuredMm === undefined || !Number.isFinite(v.measuredMm)) return false;
  if (
    v.measuredMm === 0
    && (v.thresholdMm === undefined || v.thresholdMm === 0)
    && (v.marginMm === undefined || v.marginMm === -1 || v.marginMm === 0)
  ) {
    return false;
  }
  return true;
}

/** 解析单条违规的展示单位；房间门数（`elec-031`/`032` 且阈值 `<=10`）、坡度、倾角及属性触发数覆盖后端默认 `mm`/`项`。 */
export function resolveRuleViolationUnit(
  v: Pick<UnifiedRuleViolation, 'ruleId' | 'unit' | 'thresholdMm'>,
): string {
  const id = v.ruleId.toLowerCase();
  if ((id === 'elec-031' || id === 'elec-032') && v.thresholdMm !== undefined && v.thresholdMm <= 10) {
    return '个';
  }
  if (id === 'inst-024') return '%';
  if (id === 'layout-029' || id === 'layout-036') return '°';
  if (id === 'elec-042' || id === 'elec-043') return '项';
  return v.unit?.trim() || 'mm';
}

/** 实测与阈值差多少：BRAN 按 `measured - threshold` 统一上下限符号；spatial/rooms 直接读后端 `marginMm`（兼容 Range/OneOf）；attrs 无 `marginMm` 时返回 null。 */
export function violationGapLabel(
  v: Pick<UnifiedRuleViolation, 'engine' | 'measuredMm' | 'thresholdMm' | 'marginMm'>,
): string | null {
  if (v.measuredMm !== undefined && !hasViolationDisplayMetrics(v)) return null;
  if (v.engine === 'bran' && v.measuredMm !== undefined && v.thresholdMm !== undefined && Number.isFinite(v.measuredMm) && Number.isFinite(v.thresholdMm)) {
    const diff = v.measuredMm - v.thresholdMm;
    if (Math.abs(diff) < 0.05) return null;
    const abs = Math.abs(diff).toFixed(1);
    return diff < 0 ? `差 ${abs}` : `超 ${abs}`;
  }
  if (v.marginMm === undefined || !Number.isFinite(v.marginMm) || Math.abs(v.marginMm) < 0.05) return null;
  const abs = Math.abs(v.marginMm).toFixed(1);
  return v.marginMm < 0 ? `差 ${abs}` : `超 ${abs}`;
}

/** 下限类违规的实测 / 阈值比（0–1），用于行内比例条；仅当确实低于下限（且非 attrs 无 margin 口径）时画。 */
export function violationGaugeRatio(
  v: Pick<UnifiedRuleViolation, 'engine' | 'measuredMm' | 'thresholdMm' | 'marginMm'>,
): number | null {
  if (!hasViolationDisplayMetrics(v)) return null;
  if (v.measuredMm === undefined || v.thresholdMm === undefined || v.thresholdMm <= 0) return null;
  if (v.measuredMm >= v.thresholdMm) return null;
  if (v.engine !== 'bran' && (v.marginMm === undefined || v.marginMm >= 0)) return null;
  return Math.min(1, Math.max(0, v.measuredMm / v.thresholdMm));
}

export function countViolationsByAccuracy(
  violations: UnifiedRuleViolation[],
): RuleCheckResultAccuracyCounts {
  const counts: RuleCheckResultAccuracyCounts = { all: violations.length, exact: 0, aabb: 0 };
  for (const v of violations) {
    if (v.accuracy === 'exact') counts.exact += 1;
    else if (v.accuracy === 'aabb') counts.aabb += 1;
  }
  return counts;
}

export function filterRuleViolations(
  violations: UnifiedRuleViolation[],
  options: RuleCheckResultFilterOptions,
): UnifiedRuleViolation[] {
  const kw = options.keyword.trim().toLowerCase();
  return violations.filter((v) => {
    if (options.severity === 'firezone' && !v.highlightColor) return false;
    if (options.severity === 'reminder' && v.severity !== 'reminder') return false;
    if (options.severity === 'semi_auto' && v.severity !== 'semi_auto') return false;
    if (options.severity === 'violation' && v.severity !== 'violation') return false;
    if (options.accuracy && options.accuracy !== 'all' && v.accuracy !== options.accuracy) return false;
    if (options.disciplines && options.disciplines.length > 0 && !options.disciplines.includes(v.discipline)) return false;
    if (options.ruleKey && ruleViolationKey(v) !== options.ruleKey) return false;
    if (options.copyOnly && v.copyNamed !== true) return false;

    if (!kw) return true;
    return (
      v.ruleId.toLowerCase().includes(kw)
      || v.discipline.toLowerCase().includes(kw)
      || v.title.toLowerCase().includes(kw)
      || v.detail.toLowerCase().includes(kw)
      || v.sourceLabel.toLowerCase().includes(kw)
      || v.targetLabel.toLowerCase().includes(kw)
      || (v.roomNum?.toLowerCase().includes(kw) ?? false)
      || (v.branchRefno?.toLowerCase().includes(kw) ?? false)
      || (v.copyNamed === true && COPY_TAG_TEXT.includes(kw))
      || `#${v.issue}`.includes(kw)
      || v.highlightRefnos.some((r) => r.toLowerCase().includes(kw))
    );
  });
}

export function groupViolationsByRule(
  violations: UnifiedRuleViolation[],
): RuleViolationGroup[] {
  const map = new Map<string, RuleViolationGroup>();

  for (const v of violations) {
    const key = ruleViolationKey(v);
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        engine: v.engine,
        ruleId: v.ruleId,
        issue: v.issue,
        discipline: v.discipline,
        title: v.title,
        requirement: v.requirement,
        violations: [],
        allHighlightRefnos: [],
      };
      map.set(key, group);
    }
    group.violations.push(v);
    for (const refno of v.highlightRefnos) {
      if (refno && !group.allHighlightRefnos.includes(refno)) {
        group.allHighlightRefnos.push(refno);
      }
    }
  }

  return Array.from(map.values());
}
