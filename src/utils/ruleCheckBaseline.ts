import type {
  RuleCheckEngine,
  UnifiedRuleResult,
  UnifiedRuleViolation,
} from '@/api/ruleCheckApi';

const STORAGE_PREFIX = 'plant3d:rule-check:baseline:v1:';

export type RuleCheckDiffFilter = 'all' | 'added' | 'unchanged' | 'resolved';

export type RuleCheckViolationDiffStatus = 'added' | 'unchanged';

export type RuleCheckBaselineEntry = {
  fingerprint: string;
  fingerprintSource: 'server' | 'fallback';
  engine: RuleCheckEngine;
  ruleId: string;
  issue: number;
  discipline: string;
  title: string;
  sourceLabel: string;
  targetLabel: string;
  roomNum?: string;
  branchRefno?: string;
  measuredMm?: number;
  thresholdMm?: number;
  unit?: string;
  detail: string;
  highlightRefnos: string[];
}

export type RuleCheckBaselineSnapshot = {
  schemaVersion: 1;
  createdAt: string;
  scopeSummary: string;
  engines: RuleCheckEngine[];
  truncated: boolean;
  totalCount: number;
  entries: Record<string, RuleCheckBaselineEntry>;
}

export type RuleCheckBaselineDiffCounts = {
  added: number;
  unchanged: number;
  resolved: number;
  uncompared: number;
  baselineTotal: number;
  currentTotal: number;
};

export type RuleCheckBaselineDiffResult = {
  statusByFingerprint: Record<string, RuleCheckViolationDiffStatus>;
  counts: RuleCheckBaselineDiffCounts;
  resolvedEntries: RuleCheckBaselineEntry[];
};

export type DiffViolationsOptions = {
  completedEngines?: ReadonlySet<RuleCheckEngine>;
  executedRuleKeys?: ReadonlySet<string>;
};

export type SaveBaselineOutcome =
  | { ok: true }
  | { ok: false; reason: 'quota' | 'unavailable'; message: string };

function normalizeLabelPair(v: Pick<UnifiedRuleViolation, 'engine' | 'sourceLabel' | 'targetLabel'>): string {
  const s = v.sourceLabel.trim();
  const t = v.targetLabel.trim();
  if (v.engine === 'spatial') {
    return s <= t ? `${s}<->${t}` : `${t}<->${s}`;
  }
  return `${s}->${t}`;
}

/**
 * 为尚未升级支持服务端 `v1:` 指纹的旧版后端（如 `0.1.56`）构造确定性本地降级指纹。
 * 只纳入规则与涉事规范化构件及起止标签，不纳入易波动的实测数值与文案。
 */
export function computeFallbackViolationFingerprint(
  v: Pick<
    UnifiedRuleViolation,
    'engine' | 'ruleId' | 'sourceLabel' | 'targetLabel' | 'roomNum' | 'branchRefno' | 'highlightRefnos'
  >,
): string {
  const refnos = Array.from(
    new Set(
      (v.highlightRefnos ?? [])
        .map((r) => r.trim().replace(/\//g, '_'))
        .filter(Boolean),
    ),
  );
  if (v.engine === 'spatial') {
    refnos.sort();
  }
  const pairKey = normalizeLabelPair(v);
  const core = refnos.length > 0 ? `${refnos.join('|')}|${pairKey}` : pairKey;
  const room = v.roomNum?.trim().toUpperCase() ?? '';
  const branch = v.branchRefno?.trim().replace(/\//g, '_') ?? '';
  return `legacy:${v.engine}:${v.ruleId}:${branch}:${room}:${core}`;
}

/** 为同一规则下缺失服务端指纹的降级项补充确定性 `#0` / `#1` 碰撞后缀。 */
export function assignFallbackRuleFingerprints<T extends UnifiedRuleViolation>(violations: T[]): T[] {
  const seenCounts = new Map<string, number>();
  return violations.map((v) => {
    if (v.fingerprintSource === 'server' && v.fingerprint?.trim()) {
      return v;
    }
    const base = computeFallbackViolationFingerprint(v);
    const idx = seenCounts.get(base) ?? 0;
    seenCounts.set(base, idx + 1);
    const fingerprint = idx === 0 ? base : `${base}#${idx}`;
    return {
      ...v,
      fingerprint,
      fingerprintSource: 'fallback' as const,
    };
  });
}

/** 统一解析单条违规的指纹；若缺失则实时生成旧后端降级指纹。 */
export function resolveViolationFingerprint(
  v: Pick<
    UnifiedRuleViolation,
    | 'fingerprint'
    | 'fingerprintSource'
    | 'engine'
    | 'ruleId'
    | 'sourceLabel'
    | 'targetLabel'
    | 'roomNum'
    | 'branchRefno'
    | 'highlightRefnos'
  >,
): { fingerprint: string; source: 'server' | 'fallback' } {
  const serverFp = v.fingerprint?.trim();
  if (serverFp && v.fingerprintSource !== 'fallback') {
    return { fingerprint: serverFp, source: 'server' };
  }
  if (serverFp) {
    return { fingerprint: serverFp, source: v.fingerprintSource ?? 'fallback' };
  }
  return {
    fingerprint: computeFallbackViolationFingerprint(v),
    source: 'fallback',
  };
}

export function buildBaselineStorageKey(project?: string | null, mdb?: string | null): string {
  const p = project?.trim() || 'default';
  const m = mdb?.trim() || 'ALL';
  return `${STORAGE_PREFIX}${encodeURIComponent(p)}:${encodeURIComponent(m)}`;
}

export function buildBaselineSnapshot(
  violations: UnifiedRuleViolation[],
  meta: {
    scopeSummary: string;
    results: Pick<UnifiedRuleResult, 'engine' | 'truncated' | 'violationTotal' | 'violations'>[];
    createdAt?: string;
  },
): RuleCheckBaselineSnapshot {
  const entries: Record<string, RuleCheckBaselineEntry> = {};
  const engineSet = new Set<RuleCheckEngine>();

  for (const r of meta.results) {
    engineSet.add(r.engine);
  }

  for (const v of violations) {
    engineSet.add(v.engine);
    const resolved = resolveViolationFingerprint(v);
    if (!entries[resolved.fingerprint]) {
      entries[resolved.fingerprint] = {
        fingerprint: resolved.fingerprint,
        fingerprintSource: resolved.source,
        engine: v.engine,
        ruleId: v.ruleId,
        issue: v.issue,
        discipline: v.discipline,
        title: v.title,
        sourceLabel: v.sourceLabel,
        targetLabel: v.targetLabel,
        roomNum: v.roomNum,
        branchRefno: v.branchRefno,
        measuredMm: v.measuredMm,
        thresholdMm: v.thresholdMm,
        unit: v.unit,
        detail: v.detail,
        highlightRefnos: [...v.highlightRefnos],
      };
    }
  }

  const truncated = meta.results.some(
    (r) => r.truncated || r.violationTotal > r.violations.length,
  );

  return {
    schemaVersion: 1,
    createdAt: meta.createdAt ?? new Date().toISOString(),
    scopeSummary: meta.scopeSummary,
    engines: Array.from(engineSet),
    truncated,
    totalCount: Object.keys(entries).length,
    entries,
  };
}

export function diffViolationsAgainstBaseline(
  violations: UnifiedRuleViolation[],
  snapshot: RuleCheckBaselineSnapshot,
  options?: DiffViolationsOptions,
): RuleCheckBaselineDiffResult {
  const statusByFingerprint: Record<string, RuleCheckViolationDiffStatus> = {};
  const currentFingerprints = new Set<string>();

  for (const v of violations) {
    const { fingerprint } = resolveViolationFingerprint(v);
    if (!currentFingerprints.has(fingerprint)) {
      currentFingerprints.add(fingerprint);
      statusByFingerprint[fingerprint] = snapshot.entries[fingerprint] ? 'unchanged' : 'added';
    }
  }

  let added = 0;
  let unchanged = 0;
  for (const fp of currentFingerprints) {
    if (statusByFingerprint[fp] === 'unchanged') unchanged += 1;
    else added += 1;
  }

  const resolvedEntries: RuleCheckBaselineEntry[] = [];
  let uncompared = 0;
  for (const [fp, entry] of Object.entries(snapshot.entries)) {
    if (currentFingerprints.has(fp)) continue;
    if (options?.completedEngines && !options.completedEngines.has(entry.engine)) {
      uncompared += 1;
      continue;
    }
    if (options?.executedRuleKeys && !options.executedRuleKeys.has(`${entry.engine}:${entry.ruleId}`)) {
      uncompared += 1;
      continue;
    }
    resolvedEntries.push(entry);
  }

  return {
    statusByFingerprint,
    counts: {
      added,
      unchanged,
      resolved: resolvedEntries.length,
      uncompared,
      baselineTotal: Object.keys(snapshot.entries).length,
      currentTotal: currentFingerprints.size,
    },
    resolvedEntries,
  };
}

function isRuleCheckEngine(raw: unknown): raw is RuleCheckEngine {
  return raw === 'spatial' || raw === 'bran' || raw === 'rooms' || raw === 'attrs';
}

function sanitizeBaselineEntry(fpKey: string, raw: unknown): RuleCheckBaselineEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const fingerprint = typeof obj.fingerprint === 'string' && obj.fingerprint.trim()
    ? obj.fingerprint.trim()
    : fpKey.trim();
  if (!fingerprint || !isRuleCheckEngine(obj.engine) || typeof obj.ruleId !== 'string') {
    return null;
  }
  const highlightRefnos = Array.isArray(obj.highlightRefnos)
    ? obj.highlightRefnos.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
    : [];
  return {
    fingerprint,
    fingerprintSource: obj.fingerprintSource === 'fallback' ? 'fallback' : 'server',
    engine: obj.engine,
    ruleId: obj.ruleId,
    issue: typeof obj.issue === 'number' && Number.isFinite(obj.issue) ? obj.issue : 0,
    discipline: typeof obj.discipline === 'string' ? obj.discipline : '',
    title: typeof obj.title === 'string' ? obj.title : '',
    sourceLabel: typeof obj.sourceLabel === 'string' ? obj.sourceLabel : '',
    targetLabel: typeof obj.targetLabel === 'string' ? obj.targetLabel : '',
    roomNum: typeof obj.roomNum === 'string' ? obj.roomNum : undefined,
    branchRefno: typeof obj.branchRefno === 'string' ? obj.branchRefno : undefined,
    measuredMm: typeof obj.measuredMm === 'number' && Number.isFinite(obj.measuredMm) ? obj.measuredMm : undefined,
    thresholdMm: typeof obj.thresholdMm === 'number' && Number.isFinite(obj.thresholdMm) ? obj.thresholdMm : undefined,
    unit: typeof obj.unit === 'string' ? obj.unit : undefined,
    detail: typeof obj.detail === 'string' ? obj.detail : '',
    highlightRefnos,
  };
}

function resolveStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage;
  if (typeof window === 'undefined') return null;
  try {
    const store = window.localStorage;
    if (
      !store
      || typeof store.getItem !== 'function'
      || typeof store.setItem !== 'function'
      || typeof store.removeItem !== 'function'
    ) {
      return null;
    }
    return store;
  } catch {
    return null;
  }
}

export function loadRuleCheckBaseline(
  storageKey: string,
  storage?: Storage | null,
): RuleCheckBaselineSnapshot | null {
  const store = resolveStorage(storage);
  if (!store) return null;
  try {
    const raw = store.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RuleCheckBaselineSnapshot> | null;
    if (
      !parsed
      || parsed.schemaVersion !== 1
      || typeof parsed.createdAt !== 'string'
      || !parsed.entries
      || typeof parsed.entries !== 'object'
      || Array.isArray(parsed.entries)
    ) {
      return null;
    }
    const cleanEntries: Record<string, RuleCheckBaselineEntry> = {};
    for (const [k, v] of Object.entries(parsed.entries)) {
      const clean = sanitizeBaselineEntry(k, v);
      if (clean) cleanEntries[clean.fingerprint] = clean;
    }
    const count = Object.keys(cleanEntries).length;
    if (count === 0 && Object.keys(parsed.entries).length > 0) {
      return null;
    }
    return {
      schemaVersion: 1,
      createdAt: parsed.createdAt,
      scopeSummary: typeof parsed.scopeSummary === 'string' ? parsed.scopeSummary : '',
      engines: Array.isArray(parsed.engines) ? parsed.engines.filter(isRuleCheckEngine) : [],
      truncated: parsed.truncated === true,
      totalCount: count,
      entries: cleanEntries,
    };
  } catch {
    return null;
  }
}

export function saveRuleCheckBaseline(
  storageKey: string,
  snapshot: RuleCheckBaselineSnapshot,
  storage?: Storage | null,
): SaveBaselineOutcome {
  const store = resolveStorage(storage);
  if (!store) {
    return {
      ok: false,
      reason: 'unavailable',
      message: '当前浏览器环境不支持本地存储，无法保存基线快照。',
    };
  }
  try {
    store.setItem(storageKey, JSON.stringify(snapshot));
    return { ok: true };
  } catch (err) {
    const name = (err as { name?: string } | null)?.name ?? '';
    const isQuota = name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED';
    return {
      ok: false,
      reason: isQuota ? 'quota' : 'unavailable',
      message: isQuota
        ? '浏览器本地存储空间不足，未能持久化保存基线；建议先按 SITE/ZONE 收窄范围后再设为基线。'
        : '本地存储写入失败，未能保存基线快照。',
    };
  }
}

export function clearRuleCheckBaseline(
  storageKey: string,
  storage?: Storage | null,
): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.removeItem(storageKey);
  } catch {
    // 忽略无权访问存储时的异常
  }
}
