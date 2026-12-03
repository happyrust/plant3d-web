/**
 * 「按名称」增量对比（ADR-098 / `GET /api/v1/name-diff`）的纯格式化与输入校验工具。
 */
import type {
  NameDiffCategoryDto,
  NameDiffReportDto,
  NameDiffRowDto,
  NameDiffUnitDto,
  TaskListEntryDto,
} from '@/api/genModelV1Api';

export const NAME_DIFF_PAGE_SIZE = 100;
export const NAME_DIFF_UNIT_LIMIT = 200;
export const NAME_DIFF_BRIEF_CHANGES = 3;

export type NameDiffFilterCategory = '' | NameDiffCategoryDto;

export type NameDiffQuerySpec =
  | { kind: 'window'; dbnum: number; from: number; b: number; refnos: string[] }
  | { kind: 'sessions'; dbnum: number; a: number; b: number; refnos: string[] }
  | { kind: 'published'; dbnum: number; refnos: string[] };

export type NameDiffBatchOption = {
  key: string;
  taskId: string;
  dbnum: number;
  from: number;
  to: number;
  ok: boolean;
  at: string;
};

/** 从 `/api/v1/tasks` 的记录里挑出可按名称对比的已落地数据批次（按列表顺序保留最新）。 */
export function extractNameDiffBatches(tasks: readonly TaskListEntryDto[]): NameDiffBatchOption[] {
  const out: NameDiffBatchOption[] = [];
  for (const entry of tasks) {
    if (entry.kind !== 'data_batch') continue;
    if (typeof entry.dbnum !== 'number' || entry.dbnum <= 0) continue;
    if (typeof entry.start_sesno !== 'number' || typeof entry.end_sesno !== 'number') continue;
    if (entry.start_sesno > entry.end_sesno) continue;
    if (entry.state !== 'succeeded' && entry.state !== 'partial' && entry.state !== 'failed') continue;
    out.push({
      key: `${entry.dbnum}|${entry.start_sesno}|${entry.end_sesno}|${entry.task_id}`,
      taskId: entry.task_id,
      dbnum: entry.dbnum,
      from: entry.start_sesno,
      to: entry.end_sesno,
      ok: entry.state === 'succeeded',
      at: entry.finished_at ?? entry.created_at ?? '',
    });
  }
  return out;
}

export function parseScopeRefnosInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\s,，;；]+/)) {
    const token = part.trim();
    if (!token) continue;
    if (!seen.has(token)) {
      seen.add(token);
      out.push(token);
    }
  }
  return out;
}

function parsePositiveInt(raw: string): number | null | typeof Number.NaN {
  const t = raw.trim();
  if (!t) return null;
  if (!/^\d+$/.test(t)) return Number.NaN;
  const n = Number(t);
  return Number.isSafeInteger(n) && n > 0 ? n : Number.NaN;
}

/** 解析手动对比输入：只填库号走提资基准（published），填齐基准与目标走两会话对比。 */
export function parseManualNameDiffInput(
  dbnumRaw: string,
  aRaw: string,
  bRaw: string,
  scopeRaw = '',
): { query: NameDiffQuerySpec | null; error: string } {
  const dbnum = parsePositiveInt(dbnumRaw);
  const a = parsePositiveInt(aRaw);
  const b = parsePositiveInt(bRaw);
  if (dbnum === null) return { query: null, error: '先填库号（如 8000）' };
  if (Number.isNaN(dbnum)) return { query: null, error: '库号必须是正整数' };

  const refnos = parseScopeRefnosInput(scopeRaw);
  if (a === null && b === null) {
    return { query: { kind: 'published', dbnum, refnos }, error: '' };
  }
  if (a === null || b === null) {
    return { query: null, error: '基准会话与目标会话要么都填，要么都留空（走提资基准）' };
  }
  if (Number.isNaN(a) || Number.isNaN(b)) {
    return { query: null, error: '会话号必须是正整数' };
  }
  if (a >= b) {
    return { query: null, error: '基准会话必须早于目标会话（a < b）' };
  }
  return { query: { kind: 'sessions', dbnum, a, b, refnos }, error: '' };
}

export function nameDiffQueryTitle(query: NameDiffQuerySpec | null): string {
  if (!query) return '按名称增量对比';
  if (query.kind === 'window') return `库 ${query.dbnum} · 批次 ${query.from} → ${query.b}`;
  if (query.kind === 'sessions') return `库 ${query.dbnum} · 会话 ${query.a} → ${query.b}`;
  return `库 ${query.dbnum} · 以上一次提资为基准`;
}

export function nameDiffCategoryLabel(category: string): string {
  switch (category) {
    case 'added': return '新增';
    case 'deleted': return '删除';
    case 'modified': return '修改';
    case 'unchanged': return '未修改';
    default: return category || '未知';
  }
}

export function nameDiffCategoryTone(category: string): 'success' | 'error' | 'warn' | 'neutral' {
  switch (category) {
    case 'added': return 'success';
    case 'deleted': return 'error';
    case 'modified': return 'warn';
    default: return 'neutral';
  }
}

export function formatNameDiffDuration(ms: number | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const min = Math.floor(ms / 60_000);
  const sec = Math.round((ms % 60_000) / 1000);
  return `${min} 分 ${sec} 秒`;
}

export function formatNameDiffSummary(report: NameDiffReportDto | null): string {
  if (!report) return '';
  const c = report.counts;
  const parts = [
    `新增 ${c.added}`,
    `修改 ${c.modified}`,
    `删除 ${c.deleted}`,
    `未修改 ${c.unchanged}`,
    `换号 ${c.renumbered}`,
  ];
  if (report.baseline === 'published' && c.never_published > 0) {
    parts.push(`从未提资 ${c.never_published}`);
  }
  const took = formatNameDiffDuration(report.elapsed_ms);
  if (took) parts.push(`用时 ${took}`);
  return parts.join(' · ');
}

const BASELINE_SOURCE_LABELS: Record<string, string> = {
  published_sesno: '提资会话号',
  fingerprint_sesno: '指纹会话号',
  superseded_record: '接替旧单元',
  no_baseline: '没有基准',
  baseline_not_on_chain: '基准不在链上',
};

export function formatNameDiffBaseline(report: NameDiffReportDto | null): string {
  if (!report) return '';
  if (report.baseline !== 'published') {
    return `基准会话 ${report.a ?? '—'} → 目标会话 ${report.target_sesno}`;
  }
  const counts: Record<string, number> = {};
  for (const unit of report.units) {
    const key = unit.never_published
      ? 'never'
      : unit.baseline_problem || unit.baseline_source || 'none';
    counts[key] = (counts[key] ?? 0) + 1;
  }
  const breakdown = Object.entries(counts)
    .map(([key, count]) => `${key === 'never' ? '从未提资' : (BASELINE_SOURCE_LABELS[key] ?? key)} ${count} 个`)
    .join(' · ');
  const groups = report.stats?.baseline_groups ?? 0;
  return [
    `目标应用水位会话 ${report.target_sesno}`,
    breakdown ? `基准来源：${breakdown}` : '',
    groups > 0 ? `分 ${groups} 组对比` : '',
  ]
    .filter(Boolean)
    .join('；');
}

export function formatNameDiffRules(report: NameDiffReportDto | null): string {
  const rules = report?.rules;
  if (!rules) return '';
  const meta = rules.pure_metadata === 'manifest'
    ? (rules.read_manifest
      ? `纯元数据：提资读取清单（${rules.read_manifest.path} @ ${rules.read_manifest.commit.slice(0, 7)}）`
      : '纯元数据：提资读取清单')
    : `纯元数据：${rules.pure_metadata}`;
  const prefixes = rules.auto_name_prefixes?.length
    ? `自动命名前缀：${rules.auto_name_prefixes.join('、')}`
    : '';
  return [meta, prefixes].filter(Boolean).join(' · ');
}

export function formatNameDiffRef(item: {
  old_refno?: string | null;
  new_refno?: string | null;
  renumbered?: boolean;
}): string {
  const oldRef = item.old_refno ?? '';
  const newRef = item.new_refno ?? '';
  if (item.renumbered && oldRef && newRef) return `${oldRef} → ${newRef}`;
  return newRef || oldRef || '—';
}

export function nameDiffTargetRefno(item: {
  category?: string;
  old_refno?: string | null;
  new_refno?: string | null;
}): string | null {
  if (item.category === 'deleted') return null;
  return item.new_refno || item.old_refno || null;
}

export function formatNameDiffUnitCell(row: NameDiffRowDto): { text: string; isSelf: boolean } {
  if (row.unit?.name) {
    return {
      text: row.unit.name,
      isSelf: row.unit.name === row.name && row.unit.noun === row.noun,
    };
  }
  if (row.unit_scope === 'no_unit') return { text: '不在单元里', isSelf: false };
  if (row.unit_scope === 'unit_unnamed') return { text: '所在单元无名', isSelf: false };
  return { text: '—', isSelf: false };
}

export function formatNameDiffChangeLines(row: NameDiffRowDto): string[] {
  const lines: string[] = [];
  if (row.renamed_from) lines.push(`由 ${row.renamed_from} 改名而来`);
  if (row.renamed_to) lines.push(`改名为 ${row.renamed_to}`);
  if (row.noun_changed) lines.push('同名不同类型：不配对，旧的算删除、新的算新增');
  if (row.never_published) lines.push('从未提资');
  if (row.moved_from) {
    const prev = row.moved_from.unit?.name || row.moved_from.owner || '其他属主';
    lines.push(`从 ${prev} 移动至此`);
  }
  for (const ch of row.changes ?? []) {
    if (ch?.text) lines.push(ch.text);
  }
  return lines;
}

export function formatNameDiffChangeBrief(row: NameDiffRowDto, maxLines = NAME_DIFF_BRIEF_CHANGES): string {
  const all = formatNameDiffChangeLines(row);
  if (all.length === 0) return '';
  const head = all.slice(0, maxLines).join('；');
  if (all.length > maxLines || row.changes_truncated) {
    return `${head} 等 ${all.length}${row.changes_truncated ? '+' : ''} 条`;
  }
  return head;
}

export function formatNameDiffUnitBaseline(unit: NameDiffUnitDto): string {
  if (unit.never_published) return '从未提资';
  if (unit.baseline_problem) {
    return BASELINE_SOURCE_LABELS[unit.baseline_problem] ?? unit.baseline_problem;
  }
  if (unit.baseline_sesno == null) return '';
  const src = unit.baseline_source ? (BASELINE_SOURCE_LABELS[unit.baseline_source] ?? unit.baseline_source) : '';
  return `会话 ${unit.baseline_sesno}${src ? `（${src}）` : ''}`;
}

export function formatNameDiffUnitRowCounts(unit: NameDiffUnitDto): string {
  const rc = unit.row_counts;
  if (!rc) return '';
  return (['added', 'modified', 'deleted', 'unchanged'] as const)
    .filter((k) => (rc[k] ?? 0) > 0)
    .map((k) => `${nameDiffCategoryLabel(k)} ${rc[k]}`)
    .join(' · ');
}

export function extractNameDiffNouns(report: NameDiffReportDto | null): string[] {
  if (!report) return [];
  const set = new Set<string>();
  for (const row of report.rows ?? []) {
    const noun = row.noun?.trim();
    if (noun) set.add(noun);
  }
  for (const unit of report.units ?? []) {
    const noun = unit.noun?.trim();
    if (noun) set.add(noun);
  }
  return Array.from(set).sort();
}

export function sortNameDiffUnits(units: readonly NameDiffUnitDto[]): {
  total: number;
  notable: number;
  shown: NameDiffUnitDto[];
} {
  const isNotable = (u: NameDiffUnitDto) =>
    u.category !== 'unchanged' || u.renumbered || Boolean(u.baseline_problem);
  const notable = units.filter(isNotable);
  const rest = units.filter((u) => !isNotable(u));
  return {
    total: units.length,
    notable: notable.length,
    shown: notable.concat(rest).slice(0, NAME_DIFF_UNIT_LIMIT),
  };
}

export function filterNameDiffUnitsLocally(
  units: readonly NameDiffUnitDto[],
  opts: { search: string; renumberedOnly: boolean; noun?: string },
): {
  total: number;
  matched: number;
  notable: number;
  shown: NameDiffUnitDto[];
} {
  const kw = opts.search.trim().toLowerCase();
  const wantNoun = (opts.noun ?? '').trim().toUpperCase();
  const filtered = units.filter((u) => {
    if (opts.renumberedOnly && !u.renumbered) return false;
    if (wantNoun && u.noun.trim().toUpperCase() !== wantNoun) return false;
    if (!kw) return true;
    const hay = [
      u.name,
      u.noun,
      u.refno,
      u.old_refno,
      u.new_refno,
      u.superseded_refno,
      u.renamed_from,
      u.renamed_to,
      ...(u.changes ?? []),
    ]
      .filter(Boolean)
      .join('\n')
      .toLowerCase();
    return hay.includes(kw);
  });
  const sorted = sortNameDiffUnits(filtered);
  return {
    total: units.length,
    matched: filtered.length,
    notable: sorted.notable,
    shown: sorted.shown,
  };
}

export function filterNameDiffRowsLocally(
  rows: readonly NameDiffRowDto[],
  opts: { search: string; renumberedOnly: boolean; noun?: string },
): NameDiffRowDto[] {
  const kw = opts.search.trim().toLowerCase();
  const wantNoun = (opts.noun ?? '').trim().toUpperCase();
  if (!kw && !opts.renumberedOnly && !wantNoun) return [...rows];
  return rows.filter((row) => {
    if (opts.renumberedOnly && !row.renumbered) return false;
    if (wantNoun && row.noun.trim().toUpperCase() !== wantNoun) return false;
    if (!kw) return true;
    const hay = [
      row.name,
      row.noun,
      row.old_refno,
      row.new_refno,
      row.unit?.name,
      row.unit?.refno,
      row.renamed_from,
      row.renamed_to,
      ...formatNameDiffChangeLines(row),
    ]
      .filter(Boolean)
      .join('\n')
      .toLowerCase();
    return hay.includes(kw);
  });
}

export function nameDiffRowKey(row: NameDiffRowDto): string {
  return `${row.category}|${row.noun}|${row.name}|${row.old_refno ?? ''}|${row.new_refno ?? ''}`;
}
