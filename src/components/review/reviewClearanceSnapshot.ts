import { isReviewModelContext, reviewModelVersionKey, type ReviewModelContext } from './reviewModelContext';

import { BRAN_COORDINATE_SPACE } from '@/clearance/adapters/branClearanceEvidence';
import { cloneResultSnapshot } from '@/clearance/services/resultSnapshot';

export type ReviewClearanceSnapshot = Readonly<{
  schemaVersion: 1;
  modelContext: ReviewModelContext;
  coordinateSpaces: Readonly<{ component: 'design-world-m'; pipe: 'e3d-world-mm'; bran: typeof BRAN_COORDINATE_SPACE }>;
  component: unknown;
  pipe: unknown;
  bran: unknown;
}>;

type SnapshotStore = { captureSnapshot: () => unknown; prepareSnapshotRestore: (value: unknown) => () => void };
export type ReviewClearanceStores = { component: SnapshotStore; pipe: SnapshotStore; bran: SnapshotStore };
export type ReviewClearanceResolution = Readonly<{ action: 'keep-local' | 'use-cloud'; localKey: string; cloudKey: string; backup?: boolean }>;
export type ReviewClearanceConflict = Readonly<{ local: ReviewClearanceSnapshot; cloud: ReviewClearanceSnapshot; context: ReviewModelContext }>;

export class ReviewClearanceConflictError extends Error {
  readonly conflict: ReviewClearanceConflict;
  constructor(local: ReviewClearanceSnapshot, cloud: ReviewClearanceSnapshot, context: ReviewModelContext) {
    super('本机净距结果与云端不同，已保留本机草稿；请选择保留本机或备份后恢复云端');
    this.name = 'ReviewClearanceConflictError';
    this.conflict = cloneResultSnapshot({ local, cloud, context });
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 判断一条 BRAN 候选来源是否等于未精算候选的隐式缺省值（`centerline-to-aabb` / `approximate-bounds`）。
 * 刚算完的未精算候选在 `candidateProvenance` 里省略该键，经 `prepareSnapshotRestore` 恢复一遍后会被补齐；
 * 归一化时忽略这种隐式缺省条目，保留精算或带版本信息的条目，避免同一份结果恢复后与云端误判冲突（#214）。
 */
function isDefaultBranServerProvenance(entry: unknown): boolean {
  if (!isPlainObject(entry)) return false;
  const entries = Object.entries(entry).filter(
    ([key, value]) => value !== null && value !== undefined && (key !== 'status' || value === 'failed'),
  );
  return entries.length === 2
    && entries.some(([key, value]) => key === 'method' && value === 'centerline-to-aabb')
    && entries.some(([key, value]) => key === 'accuracyClass' && value === 'approximate-bounds');
}

function normalizeClearanceSectionEntry(
  entry: unknown,
  section: 'root' | 'component' | 'component-record' | 'pipe' | 'bran' | 'nested',
): unknown {
  if (Array.isArray(entry)) {
    const itemSection = section === 'component-record' ? 'component-record' : 'nested';
    return entry
      .filter((item) => typeof item !== 'string' || !item.startsWith('已恢复本机结果，'))
      .map((item) => normalizeClearanceSectionEntry(item, itemSection));
  }
  if (!isPlainObject(entry)) return entry;

  const out: Record<string, unknown> = {};
  for (const key of Object.keys(entry).sort((a, b) => a.localeCompare(b))) {
    const item = entry[key];
    if (item === null || item === undefined) continue;
    if (key === 'status' && item !== 'failed') continue;
    if (section === 'root' && key === 'modelContext' && isReviewModelContext(item)) {
      out[key] = reviewModelVersionKey(item);
      continue;
    }
    if (section === 'component' && key === 'activeId') continue;
    if (section === 'component-record' && (key === 'computedAt' || key === 'createdAt')) continue;
    if (section === 'pipe' && key === 'activeIndex') continue;
    if (section === 'bran' && key === 'drawnCandidateKeys') continue;
    if (section === 'bran' && key === 'candidateProvenance' && isPlainObject(item)) {
      const normalizedProv: Record<string, unknown> = {};
      for (const provKey of Object.keys(item).sort((a, b) => a.localeCompare(b))) {
        const provItem = item[provKey];
        if (provItem === null || provItem === undefined || isDefaultBranServerProvenance(provItem)) {
          continue;
        }
        normalizedProv[provKey] = normalizeClearanceSectionEntry(provItem, 'nested');
      }
      out[key] = normalizedProv;
      continue;
    }
    const nextSection = section === 'root' && (key === 'component' || key === 'pipe' || key === 'bran')
      ? key
      : section === 'component' && key === 'records'
        ? 'component-record'
        : 'nested';
    out[key] = normalizeClearanceSectionEntry(item, nextSection);
  }
  return out;
}

export function reviewClearanceSnapshotKey(value: ReviewClearanceSnapshot | undefined): string {
  return JSON.stringify(normalizeClearanceSectionEntry(value ?? null, 'root'));
}

export function hasReviewClearanceResults(value: ReviewClearanceSnapshot): boolean {
  const component = value.component as { records?: unknown[] };
  const pipe = value.pipe as { results?: unknown[] };
  const bran = value.bran as { branGroups?: { candidates?: unknown[] }[] };
  return !!(component.records?.length || pipe.results?.length || bran.branGroups?.some(group => group.candidates?.length));
}

export function normalizeReviewClearanceSnapshot(value: unknown): ReviewClearanceSnapshot | undefined {
  if (value === undefined || value === null) return undefined;
  const data = value as Partial<ReviewClearanceSnapshot>;
  if (!data || data.schemaVersion !== 1 || !isReviewModelContext(data.modelContext)
    || data.coordinateSpaces?.component !== 'design-world-m' || data.coordinateSpaces.pipe !== 'e3d-world-mm'
    || data.coordinateSpaces.bran !== BRAN_COORDINATE_SPACE || !data.component || !data.pipe || !data.bran
    || JSON.stringify(data).length > 1024 * 1024) throw new Error('云端净距快照格式、单位或模型版本无效');
  return cloneResultSnapshot(data as ReviewClearanceSnapshot);
}

export function captureReviewClearanceSnapshot(modelContext: ReviewModelContext, stores: ReviewClearanceStores): ReviewClearanceSnapshot {
  if (!isReviewModelContext(modelContext)) throw new Error('净距保存的模型版本上下文无效');
  const snapshot: ReviewClearanceSnapshot = cloneResultSnapshot({ schemaVersion: 1, modelContext,
    coordinateSpaces: { component: 'design-world-m', pipe: 'e3d-world-mm', bran: BRAN_COORDINATE_SPACE },
    component: stores.component.captureSnapshot(), pipe: stores.pipe.captureSnapshot(), bran: stores.bran.captureSnapshot() });
  // 保存与恢复采用相同域校验；不以能序列化代替完整性证明。
  prepareReviewClearanceRestore(snapshot, modelContext, stores);
  return snapshot;
}

function isStorageQuotaError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { name, code } = error as { name?: unknown; code?: unknown };
  // Chrome / Safari 报 QuotaExceededError（code 22），Firefox 报 NS_ERROR_DOM_QUOTA_REACHED（code 1014）
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' || code === 22 || code === 1014;
}

/**
 * 恢复云端之前，把整份本机净距快照写进浏览器本机存储。
 * 写不进去时抛出的说明会原样显示在页面上，所以不带浏览器的报错原文和存储键；调用方据此不改变场景和结果。
 */
export function saveReviewClearanceConflictBackup(
  getStorage: () => Pick<Storage, 'setItem'>,
  scopeKey: string,
  snapshot: ReviewClearanceSnapshot,
  now: () => Date = () => new Date(),
): void {
  try {
    getStorage().setItem(`plant3d-review-clearance-conflict-backup-v1:${scopeKey}`,
      JSON.stringify({ schemaVersion: 1, snapshot, savedAt: now().toISOString() }));
  } catch (error) {
    throw new Error(isStorageQuotaError(error)
      ? '浏览器本机存储空间不足，本机净距结果没有备份成功，已保持本机结果不变。请清理浏览器存储后重试，或选择「保留本机结果」。'
      : '浏览器本机存储不可用，本机净距结果没有备份成功，已保持本机结果不变。可以选择「保留本机结果」。');
  }
}

export function prepareReviewClearanceRestore(value: unknown, context: ReviewModelContext, stores: ReviewClearanceStores): () => void {
  const snapshot = normalizeReviewClearanceSnapshot(value);
  if (!snapshot || reviewModelVersionKey(snapshot.modelContext) !== reviewModelVersionKey(context))
    throw new Error('云端净距与当前模型版本不匹配');
  const component = stores.component.prepareSnapshotRestore(snapshot.component);
  const pipe = stores.pipe.prepareSnapshotRestore(snapshot.pipe);
  const bran = stores.bran.prepareSnapshotRestore(snapshot.bran);
  return () => { component(); pipe(); bran(); };
}
