/**
 * `gen-model-v1` 的模型版本取数（ADR 0065 / gen-model-refactor ADR-081；plan 2026-09-18 §2 / §3 / §5 A3）。
 *
 * - `listVersions`：`GET /api/v1/model/versions`，`truncated` 时按最后一条的 `sesno` 作 `since_sesno` 连续拉到全表
 *   （Q17；上限 `MAX_PAGES` 页），端口永远给全表，UI 不感知截断。422 `NOT_A_DELIVERY_UNIT_ROOT` 翻成
 *   `NotDeliveryUnitRootError`（noun 与项目类型集来自 `detail`）；ADR-081 之前的旧构建没有这条路由（无信封 404）→
 *   `ModelVersionRouteUnavailableError('model/versions')`。
 * - `loadVersion`：`POST model/history/generate` → 轮询 `tasks/{id}` 到 `succeeded`（`result.snapshot_key`）→
 *   `history/query tool=instances` + `tool=tubes` → 与生产 `model/records` 同一条映射（`projection_record_to_query`
 *   的 TS 对偶 + `groupInstanceEntriesByRefno`）→ `InstanceEntry[]`。`tombstone` 版本不打后端、回空集。
 *   `release()` = `DELETE model/history/{当前 snapshot_key}`；`handle` = snapshot_key，给 `attributesAt` 用。
 * - `attributesAt`：`history/query tool=attributes { refno }`（属性历史对比，契约见 gen-model-refactor ADR-081 候选条），
 *   行与 `element/attributes` 同型；没有句柄的几何（tombstone）不打后端、回 `exists: false`。
 * - 快照被回收：服务端按条数封顶（缺省 16 格，最久没 generate 的先丢），键 `refno@sesno` 全局共用（别的标签页 / 别人
 *   退出对比的 DELETE 会删到同一格）。`attributesAt` 撞上 404 `SNAPSHOT_NOT_FOUND`、`loadVersion` 取几何时那一格已经没了
 *   （服务端对没了的快照取 instances / tubes 回空数组，任一为空时再问 `tool=snapshot`，回执为 null 才算没了），
 *   都按几何自己的版本重建一次、换上新句柄再取；重建后仍不在才报错。同一个键同时只重建一份。
 * - 节点版本视图（ADR 0066）的四条：`attributeHistory`（`element/attribute-history`）、`attributeDiff`（`element/attribute-diff`）、
 *   `listNodeVersions`（`node/versions`）、`diffSummary`（`node/diff-summary`）；旧服务端没有那条路由（无信封 404）一律抛
 *   `ModelVersionRouteUnavailableError`，面板据此回落、照实说。
 * 「最新环境模型」= 视口里已加载的模型，刷新环境由 ViewerPanel 按页面级开关走 records + forceRefresh（Q12），不经这里。
 *
 * 历史投影不落库、重启即丢、单次 ≤ 100 000 元素 / 300 s：这里每次 `loadVersion` 都重新 generate，不依赖上一次的快照还在。
 */
import { groupInstanceEntriesByRefno } from './instanceMapping';

import type {
  ModelAttributeDiff,
  ModelAttributeHistory,
  ModelAttributeHistoryEntry,
  ModelElementVersion,
  ModelElementVersionTimeline,
  ModelNodeDiffScope,
  ModelNodeDiffSummary,
  ModelNodeVersion,
  ModelNodeVersionTimeline,
  ModelVersion,
  ModelVersionAttributes,
  ModelVersionGeometry,
  ModelVersionLoadOptions,
  ModelVersionSource,
  AttributesAtSesnoRequest,
  HistoryGeometryBatchRequest,
  HistoryGeometryQueryOptions,
  HistoryManifest,
  HistoryManifestRequest,
  HistoryTree,
  HistoryTreeRequest,
  HistoryGeometryRequest,
  HistoryGeometryResult,
  ResolveNodeTimeRequest,
  ResolveNodeTimeResult,
} from '../ports';

import {
  fromV1Refno,
  genModelV1ElementAttributeDiff,
  genModelV1ElementAttributeHistory,
  genModelV1ElementAttributesAt,
  genModelV1ElementVersions,
  genModelV1Health,
  genModelV1ModelHistoryDelete,
  genModelV1HistoryManifest,
  genModelV1HistoryLevel,
  genModelV1HistoryTree,
  genModelV1ModelHistoryGenerate,
  genModelV1ModelHistoryGeometry,
  genModelV1ModelHistoryGeometryBatch,
  genModelV1ModelHistoryQuery,
  genModelV1ModelVersions,
  genModelV1NodeDiffSummary,
  genModelV1NodeVersions,
  genModelV1NodeVersionsResolve,
  genModelV1TaskGet,
  isGenModelV1ApiError,
  type AttributeHistoryChangeDto,
  type AttributeHistoryEntryDto,
  type AttributeHistoryResponse,
  type ElementVersionsResponse,
  type GenModelV1RequestOptions,
  type GeomInstQuery,
  type HistoryAttributesDto,
  type HistoryGeometryBodyDto,
  type HistoryInstanceRowDto,
  type HistoryTubeRowDto,
  type ModelVersionsResponse,
  type NodeVersionsResponse,
  type TaskEntryDto,
  type V1Transform,
  toV1Refno,
  unpackRefno,
} from '@/api/genModelV1Api';
import { ModelVersionRouteUnavailableError, NotDeliveryUnitRootError, HistoryQueryError } from '@/model-source/modelVersionErrors';

/** `since_sesno` 连续拉的页数上限（服务端每页缺省 500）；再多说明链有问题，不无限拉。 */
export const MAX_PAGES = 20;
/** 轮询 `tasks/{id}` 的间隔与总预算（服务端历史投影预算是 300 s）。 */
export const HISTORY_POLL_INTERVAL_MS = 500;
export const HISTORY_TIMEOUT_MS = 300_000;

const IDENTITY: V1Transform = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };

/** 便于测试注入的后端面；缺省全走 `genModelV1Api`。 */
export type GenModelV1VersionApi = {
  listVersions: typeof genModelV1ModelVersions;
  listElementVersions: typeof genModelV1ElementVersions;
  attributeHistory: typeof genModelV1ElementAttributeHistory;
  attributeDiff: typeof genModelV1ElementAttributeDiff;
  nodeVersions: typeof genModelV1NodeVersions;
  diffSummary: typeof genModelV1NodeDiffSummary;
  historyGenerate: typeof genModelV1ModelHistoryGenerate;
  taskGet: typeof genModelV1TaskGet;
  historyQuery: typeof genModelV1ModelHistoryQuery;
  historyDelete: typeof genModelV1ModelHistoryDelete;
  /**
   * 拖动浏览的三条只读路由（spec §4.15）；返回原始回执，不判 2xx。
   * 可选：只注入一部分后端面的调用方（测试、别的工作线）不必实现它们；缺了按「路由不可用」处理。
   */
  historyManifest?: typeof genModelV1HistoryManifest;
  historyLevel?: typeof genModelV1HistoryLevel;
  historyTree?: typeof genModelV1HistoryTree;
  historyGeometry?: typeof genModelV1ModelHistoryGeometry;
  historyGeometryBatch?: typeof genModelV1ModelHistoryGeometryBatch;
  attributesAt?: typeof genModelV1ElementAttributesAt;
  resolveNodeTime?: typeof genModelV1NodeVersionsResolve;
  /** `/health`；只用来读 `model_cache.realtime_history.concurrency_limit`，缺了回 null */
  health?: typeof genModelV1Health;
  /** 测试里换成立即 resolve */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
};

const defaultApi: GenModelV1VersionApi = {
  listVersions: genModelV1ModelVersions,
  listElementVersions: genModelV1ElementVersions,
  attributeHistory: genModelV1ElementAttributeHistory,
  attributeDiff: genModelV1ElementAttributeDiff,
  nodeVersions: genModelV1NodeVersions,
  diffSummary: genModelV1NodeDiffSummary,
  historyGenerate: genModelV1ModelHistoryGenerate,
  taskGet: genModelV1TaskGet,
  historyQuery: genModelV1ModelHistoryQuery,
  historyDelete: genModelV1ModelHistoryDelete,
  historyManifest: genModelV1HistoryManifest,
  historyLevel: genModelV1HistoryLevel,
  historyTree: genModelV1HistoryTree,
  historyGeometry: genModelV1ModelHistoryGeometry,
  historyGeometryBatch: genModelV1ModelHistoryGeometryBatch,
  attributesAt: genModelV1ElementAttributesAt,
  resolveNodeTime: genModelV1NodeVersionsResolve,
  health: genModelV1Health,
};

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('cancelled'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(signal?.reason instanceof Error ? signal.reason : new Error('cancelled'));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function releaseNothing(): Promise<void> {
  // 「已删除单元版本」没有打后端，也就没有快照要还
}

/** 一份共用的等待（同键重建）不跟某个调用方的 signal 走——别人还在等它；调用方取消只让自己先退出。 */
function untilAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new Error('cancelled'));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** 那一格历史快照在服务端已经没了（被条数上限顶掉 / 被同键 DELETE 删了 / 服务端重启）。 */
function isSnapshotGone(error: unknown): boolean {
  return isGenModelV1ApiError(error) && error.status === 404 && error.code === 'SNAPSHOT_NOT_FOUND';
}

function snapshotGoneError(snapshotKey: string): Error {
  return new Error(`服务端已回收这一版的历史投影（${snapshotKey}），重建后仍取不到`);
}

/** `loadVersion` 交出去的一份几何在服务端占的那一格：重建要用的版本、当前键、是否已还。 */
type SnapshotLease = {
  version: ModelVersion;
  key: string;
  released: boolean;
};

type GeometryRows = {
  instances: HistoryInstanceRowDto[];
  tubes: HistoryTubeRowDto[];
};

function readTypes(detail: unknown): string[] {
  const types = (detail as { delivery_unit_types?: unknown } | null | undefined)?.delivery_unit_types;
  return Array.isArray(types) ? types.map((item) => String(item)) : [];
}

function readNoun(detail: unknown): string {
  const noun = (detail as { noun?: unknown } | null | undefined)?.noun;
  return typeof noun === 'string' ? noun : '';
}

/**
 * 「服务端没有这条路由」——旧构建的 404。与「这个 refno 服务端找不到」（同样 404，但 `code` 是
 * `REFNO_NOT_FOUND` 一类）分开：后者是真实答案，不该被回落掩盖。
 */
function isMissingRoute(error: unknown): boolean {
  // 路由不存在时 axum 回的 404 没有错误信封，客户端按状态码回落成 `not_found`；
  // 服务端自己答的 404 带 `REFNO_NOT_FOUND` / `SESSION_NOT_FOUND` 这样的信封码，不在这里回落。
  return isGenModelV1ApiError(error) && error.status === 404 && error.code === 'not_found';
}

export function toModelVersion(
  response: Pick<ModelVersionsResponse, 'dbnum' | 'unit_noun'>,
  unitRefno: string,
  row: ModelVersionsResponse['versions'][number],
): ModelVersion {
  return {
    dbnum: response.dbnum,
    unitRefno,
    unitNoun: response.unit_noun,
    sesno: row.sesno,
    sessionTime: row.session_time ?? null,
    impactKind: row.impact_kind,
  };
}

/** `history/query` 的两种行 → 生产 `model/records` 的 `GeomInstQuery`（`projection_record_to_query` 的对偶）。 */
export function historyRowsToGeomInstQueries(
  unitRefno: string,
  instances: HistoryInstanceRowDto[],
  tubes: HistoryTubeRowDto[],
): GeomInstQuery[] {
  const owner = fromV1Refno(unitRefno);
  const items: GeomInstQuery[] = [];
  for (const row of instances) {
    const meshId = String(row.mesh_id ?? '').trim();
    if (!meshId) continue;
    const baked = row.booled === true;
    items.push({
      refno: fromV1Refno(String(row.source_refno ?? '')),
      old_refno: null,
      owner,
      world_aabb: row.world_bounds ?? null,
      world_trans: row.world_transform ?? IDENTITY,
      insts: [{
        geo_hash: meshId,
        transform: baked ? IDENTITY : row.local_transform ?? IDENTITY,
        is_tubi: false,
        is_invalid_tubi: false,
      }],
      has_neg: baked,
      generic: String(row.generic ?? ''),
      pts: null,
      date: null,
    });
  }
  for (const row of tubes) {
    const meshId = String(row.mesh_id ?? '').trim();
    if (!meshId) continue;
    items.push({
      refno: fromV1Refno(String(row.container_refno ?? row.source_refno ?? '')),
      old_refno: null,
      owner,
      world_aabb: row.world_bounds ?? null,
      world_trans: row.world_transform ?? IDENTITY,
      insts: [{
        geo_hash: meshId,
        transform: IDENTITY,
        is_tubi: true,
        is_invalid_tubi: row.invalid === true,
      }],
      has_neg: false,
      generic: 'TUBI',
      pts: null,
      date: null,
    });
  }
  return items;
}

/**
 * 历史投影行的 `anc`（自身 → 顶层，打包 refno）→ 直接属主表：链上每一级都记一条（`anc[i] → anc[i+1]`），
 * 这样被删成员的属主自己也被删时，树的差异模式还能沿链找到最近仍存活的祖先。
 */
export function ownerMapFromHistoryRows(rows: readonly { anc?: number[] }[]): Map<string, string> {
  const owners = new Map<string, string>();
  for (const row of rows) {
    const chain = (row.anc ?? []).map(unpackRefno);
    for (let i = 0; i + 1 < chain.length; i += 1) {
      const child = chain[i];
      const parent = chain[i + 1];
      if (!child || !parent || child === parent) continue;
      if (!owners.has(child)) owners.set(child, parent);
    }
  }
  return owners;
}

function snapshotKeyOf(task: TaskEntryDto): string | null {
  const key = task.result?.snapshot_key;
  return typeof key === 'string' && key ? key : null;
}

/**
 * 拖动浏览三条只读路由的原始回执 → 端口语义（spec design §3）。
 *
 * - 404 / 405 **且正文没有 `error.code` 信封** = 服务端是旧构建、没有这条路由 → `ModelVersionRouteUnavailableError`（调用方降级）；
 * - 带信封的 404 / 422 / 503 / 504 是业务错误 → `HistoryQueryError(码, { status, reason, retryAfterMs })`；
 * - 200 / 304 由调用方各自处理。
 */
function toHistoryError(
  route: string,
  raw: { status: number; hasEnvelope: boolean; code: string | null; message: string | null; detail: unknown; retryAfterMs: number | null },
): Error {
  if ((raw.status === 404 || raw.status === 405 || raw.status === 501) && !raw.hasEnvelope) {
    return new ModelVersionRouteUnavailableError(route);
  }
  const code = raw.code ?? `HTTP_${raw.status}`;
  const reason = readAbsentReason(raw.detail);
  return new HistoryQueryError(code, {
    status: raw.status,
    ...(reason ? { reason } : {}),
    ...(raw.retryAfterMs !== null ? { retryAfterMs: raw.retryAfterMs } : {}),
    ...(raw.message ? { message: raw.message } : {}),
  });
}

/** `UNIT_NOT_PRESENT` 的 `detail.reason`：`not-yet`（还没建）/ `deleted`（已删除）。 */
function readAbsentReason(detail: unknown): 'not-yet' | 'deleted' | undefined {
  const reason = (detail as { reason?: unknown } | null | undefined)?.reason;
  return reason === 'not-yet' || reason === 'deleted' ? reason : undefined;
}

/** `history/query` 的行 → 与 `loadVersion` 完全同一份几何（`instances` / `tubes` 共用这段映射）。 */
function mapHistoryRows(unitRefno: string, rows: GeometryRows): Pick<ModelVersionGeometry, 'refnos' | 'entries' | 'ownerByRefno'> {
  const entries = groupInstanceEntriesByRefno(historyRowsToGeomInstQueries(unitRefno, rows.instances, rows.tubes));
  return {
    refnos: [...entries.keys()],
    entries,
    ownerByRefno: ownerMapFromHistoryRows([...rows.instances, ...rows.tubes]),
  };
}

function pinnedGeometry(body: HistoryGeometryBodyDto, dbnum: number, sesno: number, unitRefno: string, geometryKey: string): ModelVersionGeometry {
  if (body.dbnum !== dbnum || body.sesno !== sesno || typeof body.unit_refno !== 'string'
    || fromV1Refno(body.unit_refno) !== unitRefno || typeof geometryKey !== 'string' || !geometryKey
    || !Array.isArray(body.instances) || !Array.isArray(body.tubes) || body.stats?.failed) {
    throw new HistoryQueryError('INVALID_RESPONSE', { status: 200, message: '历史几何不完整或与所选版本不符' });
  }
  return { ...mapHistoryRows(unitRefno, body), geometryKey, release: releaseNothing };
}

function taskFailureMessage(task: TaskEntryDto): string {
  const result = task.result ?? {};
  const code = typeof result.code === 'string' ? result.code : task.state;
  const message = typeof result.message === 'string' ? result.message : '';
  return message ? `${code}: ${message}` : code;
}

export function createGenModelV1ModelVersionSource(api: GenModelV1VersionApi = defaultApi): ModelVersionSource {
  const wait = api.sleep ?? sleep;
  const now = api.now ?? (() => Date.now());
  // 三条新路由与 `/health` 是可选注入面：没注入就走真实后端，不因此判「路由不可用」——
  // 「路由不可用」只能由服务端自己回的无信封 404 / 405 判出来。
  const historyGeometry = api.historyGeometry ?? defaultApi.historyGeometry!;
  const attributesAtRaw = api.attributesAt ?? defaultApi.attributesAt!;
  const resolveNodeTimeRaw = api.resolveNodeTime ?? defaultApi.resolveNodeTime!;
  const health = api.health ?? defaultApi.health!;
  const leases = new WeakMap<ModelVersionGeometry, SnapshotLease>();
  /** 服务端 generate 开头先丢掉同键的旧格，同一个键并发重建会互相顶掉，所以按旧键合并成一份。 */
  const renewing = new Map<string, Promise<string>>();

  async function listVersions(dbnum: number, unitRefno: string): Promise<ModelVersion[]> {
    const normalized = fromV1Refno(unitRefno);
    const versions: ModelVersion[] = [];
    let sinceSesno: number | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      let response: ModelVersionsResponse;
      try {
        response = await api.listVersions({ dbnum, refno: normalized, sinceSesno });
      } catch (error) {
        if (isGenModelV1ApiError(error) && error.code === 'NOT_A_DELIVERY_UNIT_ROOT') {
          throw new NotDeliveryUnitRootError(normalized, readNoun(error.detail), readTypes(error.detail));
        }
        // ADR-081 之前的旧构建连版本表这条路由都没有（无信封 404）：照实说「要新版服务端」，别把裸 `HTTP 404 Not Found` 摆到面板上。
        // 服务端自己答的 404（`REFNO_NOT_FOUND` / `SESSION_NOT_FOUND`）带信封码，不在这里回落。
        if (page === 0 && isMissingRoute(error)) throw new ModelVersionRouteUnavailableError('model/versions');
        throw error;
      }
      for (const row of response.versions ?? []) versions.push(toModelVersion(response, normalized, row));
      if (!response.truncated) return versions;
      const last = response.versions?.at(-1)?.sesno;
      if (last === undefined) return versions;
      sinceSesno = last;
    }
    throw new Error(`模型版本表超过 ${MAX_PAGES} 页仍未取完（dbnum ${dbnum} 单元 ${normalized}），放弃`);
  }

  /**
   * 构件的版本时间线：`GET /api/v1/element/versions`，同样按 `since_sesno` 连续拉到全表。
   *
   * 服务端还没有这条路由（旧构建回 404 / `not_found`）时回落到单元表：先把这个 refno 当单元根试
   * （它本来就是单元根的话，回落后除了左列为空以外什么都不缺）；它不是单元根就把 `NotDeliveryUnitRootError`
   * 照原样抛出去——那是旧服务端下的真实能力边界，不能假装成「这个构件一次都没变过」。
   * 更旧的构建（ADR-081 之前）连 `model/versions` 也没有：回落里的 `listVersions` 抛 `ModelVersionRouteUnavailableError('model/versions')`，
   * 面板据此说「要新版服务端」。
   */
  async function listElementVersions(dbnum: number, refno: string): Promise<ModelElementVersionTimeline> {
    const normalized = fromV1Refno(refno);
    const versions: ModelElementVersion[] = [];
    let sinceSesno: number | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      let response: ElementVersionsResponse;
      try {
        response = await api.listElementVersions({ dbnum, refno: normalized, sinceSesno });
      } catch (error) {
        if (page === 0 && isMissingRoute(error)) return unitOnlyTimeline(dbnum, normalized);
        throw error;
      }
      for (const row of response.versions ?? []) {
        versions.push({
          sesno: row.sesno,
          sessionTime: row.session_time ?? null,
          elementImpact: row.element_impact ?? null,
          unitImpact: row.unit_impact ?? null,
        });
      }
      if (!response.truncated) {
        return {
          dbnum: response.dbnum,
          refno: fromV1Refno(response.refno),
          noun: response.noun,
          unitRefno: response.unit_root ? fromV1Refno(response.unit_root) : null,
          unitNoun: response.unit_noun ?? null,
          versions,
          unitColumnOnly: false,
        };
      }
      const last = response.versions?.at(-1)?.sesno;
      if (last === undefined) break;
      sinceSesno = last;
    }
    throw new Error(`构件版本时间线超过 ${MAX_PAGES} 页仍未取完（dbnum ${dbnum} 构件 ${normalized}），放弃`);
  }

  /** 旧服务端的回落：只有单元那一列。 */
  async function unitOnlyTimeline(dbnum: number, refno: string): Promise<ModelElementVersionTimeline> {
    const unitVersions = await listVersions(dbnum, refno);
    return {
      dbnum,
      refno,
      noun: unitVersions[0]?.unitNoun ?? '',
      unitRefno: refno,
      unitNoun: unitVersions[0]?.unitNoun ?? null,
      versions: unitVersions.map((version) => ({
        sesno: version.sesno,
        sessionTime: version.sessionTime,
        elementImpact: null,
        unitImpact: version.impactKind,
      })),
      unitColumnOnly: true,
    };
  }

  /** 属性变化时间线与属性净差同一种 `changes` 行、同一种 `members` / `owner`（服务端两条路由共用一个渲染器出字）。 */
  function toChanges(changes: AttributeHistoryChangeDto[] | undefined): ModelAttributeHistoryEntry['changes'] {
    return (changes ?? []).map((change) => ({
      name: change.name,
      valueType: change.value_type,
      before: change.before ?? null,
      after: change.after ?? null,
      stamp: !!change.stamp,
    }));
  }

  function toMembers(members: AttributeHistoryEntryDto['members']): ModelAttributeHistoryEntry['members'] {
    return members
      ? {
        added: members.added.map(fromV1Refno),
        removed: members.removed.map(fromV1Refno),
        reordered: !!members.reordered,
      }
      : null;
  }

  function toOwner(owner: AttributeHistoryEntryDto['owner']): ModelAttributeHistoryEntry['owner'] {
    return owner ? [fromV1Refno(owner[0]), fromV1Refno(owner[1])] : null;
  }

  function toHistoryEntry(row: AttributeHistoryEntryDto): ModelAttributeHistoryEntry {
    return {
      sesno: row.sesno,
      sessionTime: row.session_time ?? null,
      user: row.user ?? '',
      comment: row.comment ?? '',
      kind: row.kind,
      impact: row.impact,
      changedCount: row.changed_count ?? row.changes?.length ?? 0,
      changes: toChanges(row.changes),
      members: toMembers(row.members),
      owner: toOwner(row.owner),
      attributesUnavailable: row.attributes_unavailable ?? null,
    };
  }

  /**
   * 属性变化时间线（ADR 0066）：`GET element/attribute-history`，`truncated` 时同 `listVersions` 按最后一条连续拉。
   * 旧服务端没有这条路由 → `ModelVersionRouteUnavailableError`，面板据此只给版本表那一半。
   */
  async function attributeHistory(
    dbnum: number,
    refno: string,
    options: ModelVersionLoadOptions = {},
  ): Promise<ModelAttributeHistory> {
    const normalized = fromV1Refno(refno);
    const entries: ModelAttributeHistoryEntry[] = [];
    let sinceSesno: number | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      let response: AttributeHistoryResponse;
      try {
        response = await api.attributeHistory({ dbnum, refno: normalized, sinceSesno }, { signal: options.signal });
      } catch (error) {
        if (page === 0 && isMissingRoute(error)) throw new ModelVersionRouteUnavailableError('element/attribute-history');
        throw error;
      }
      for (const row of response.entries ?? []) entries.push(toHistoryEntry(row));
      if (!response.truncated) {
        return {
          dbnum: response.dbnum,
          refno: fromV1Refno(response.refno),
          noun: response.noun,
          unitRefno: response.unit_root ? fromV1Refno(response.unit_root) : null,
          unitNoun: response.unit_noun ?? null,
          entries,
        };
      }
      const last = response.entries?.at(-1)?.sesno;
      if (last === undefined) break;
      sinceSesno = last;
    }
    throw new Error(`属性变化时间线超过 ${MAX_PAGES} 页仍未取完（dbnum ${dbnum} 节点 ${normalized}），放弃`);
  }

  /**
   * 属性净差（ADR 0066 / CONTEXT「属性净差」）：`GET element/attribute-diff?a&b`，一次回执、不分页。
   * 旧服务端没有这条路由 → `ModelVersionRouteUnavailableError`，面板据此回落到把属性变化时间线在 (A, B] 里折。
   */
  async function attributeDiff(
    dbnum: number,
    refno: string,
    a: number,
    b: number,
    options: ModelVersionLoadOptions & { manifestRevision?: string } = {},
  ): Promise<ModelAttributeDiff> {
    const normalized = fromV1Refno(refno);
    let response;
    try {
      response = await api.attributeDiff({ dbnum, refno: normalized, a, b,
        ...(options.manifestRevision ? { manifestRevision: options.manifestRevision } : {}),
      }, { signal: options.signal });
    } catch (error) {
      if (isMissingRoute(error)) throw new ModelVersionRouteUnavailableError('element/attribute-diff');
      throw error;
    }
    return {
      dbnum: response.dbnum,
      refno: fromV1Refno(response.refno),
      noun: response.noun,
      unitRefno: response.unit_root ? fromV1Refno(response.unit_root) : null,
      unitNoun: response.unit_noun ?? null,
      a: response.a,
      b: response.b,
      kind: response.kind,
      impact: response.impact ?? null,
      changedCount: response.changed_count ?? response.changes?.length ?? 0,
      changes: toChanges(response.changes),
      members: toMembers(response.members),
      owner: toOwner(response.owner),
      attributesUnavailable: response.attributes_unavailable ?? null,
      warnings: response.warnings ?? [],
    };
  }

  /**
   * 节点版本表（ADR 0066 / CONTEXT「节点版本表」）：`GET node/versions?scope=`，`truncated` 时同 `listVersions` 按最后一条连续拉。
   * 旧服务端没有这条路由 → `ModelVersionRouteUnavailableError`，面板据此退回「手填会话号」。
   */
  async function listNodeVersions(
    dbnum: number,
    refno: string,
    scope: ModelNodeDiffScope,
    options: ModelVersionLoadOptions & { includeAttributes?: boolean; sinceSesno?: number } = {},
  ): Promise<ModelNodeVersionTimeline> {
    const normalized = fromV1Refno(refno);
    const versions: ModelNodeVersion[] = [];
    let latest: number | undefined;
    // 调用方给了起点就从它之后列（节点新旧判定只关心模型水位之后的会话）；翻页时接着往后挪
    let sinceSesno: number | undefined = options.sinceSesno;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      let response: NodeVersionsResponse;
      try {
        response = await api.nodeVersions({ dbnum, refno: normalized, scope, sinceSesno,
          ...(options.includeAttributes ? { includeAttributes: true } : {}),
        }, { signal: options.signal });
      } catch (error) {
        if (page === 0 && isMissingRoute(error)) throw new ModelVersionRouteUnavailableError('node/versions');
        throw error;
      }
      if (options.includeAttributes) {
        if (response.dbnum !== dbnum || fromV1Refno(response.refno) !== normalized
          || (response.scope ?? scope) !== scope || (page && latest !== response.file_latest_sesno)) {
          throw new Error('子树历史的数据源或范围已变化，请重新查询');
        }
        latest = response.file_latest_sesno;
      }
      for (const row of response.versions ?? []) {
        if (options.includeAttributes && (!Number.isSafeInteger(row.sesno)
          || row.sesno <= (versions.at(-1)?.sesno ?? sinceSesno ?? 0)
          || (row.attribute_only && row.impact !== 'noop'))) throw new Error('子树历史会话顺序或变更类型不一致');
        versions.push({
          sesno: row.sesno,
          sessionTime: row.session_time ?? null,
          impact: row.impact,
          selfImpact: row.self_impact ?? null,
          unitsChanged: row.units_changed ?? 0,
          unitsTouched: row.units_touched ?? 0,
          ...(row.changed_nodes === undefined ? {} : {
            changedNodes: row.changed_nodes, metadataNodes: row.metadata_nodes,
            ...(row.change_keys && { changeKeys: row.change_keys.map(key => ({ ...key, refno: fromV1Refno(key.refno) })) }),
            attributeOnly: row.attribute_only, user: row.user, comment: row.comment,
          }),
        });
      }
      if (!response.truncated) {
        return {
          dbnum: response.dbnum,
          refno: fromV1Refno(response.refno),
          noun: response.noun,
          scope: response.scope ?? scope,
          unitRefno: response.unit_root ? fromV1Refno(response.unit_root) : null,
          unitNoun: response.unit_noun ?? null,
          versions,
        };
      }
      const last = response.versions?.at(-1)?.sesno;
      if (last === undefined) break;
      sinceSesno = last;
    }
    throw new Error(`节点版本表超过 ${MAX_PAGES} 页仍未取完（dbnum ${dbnum} 节点 ${normalized}），放弃`);
  }

  /** 差异摘要（ADR 0066）：`GET node/diff-summary`；旧服务端没有这条路由 → `ModelVersionRouteUnavailableError`。 */
  async function diffSummary(
    dbnum: number,
    refno: string,
    a: number,
    b: number,
    scope: ModelNodeDiffScope,
    options: ModelVersionLoadOptions & { includeAttributes?: boolean } = {},
  ): Promise<ModelNodeDiffSummary> {
    const normalized = fromV1Refno(refno);
    let response;
    try {
      response = await api.diffSummary({ dbnum, refno: normalized, a, b, scope,
        ...(options.includeAttributes ? { includeAttributes: true } : {}),
      }, { signal: options.signal });
    } catch (error) {
      if (isMissingRoute(error)) throw new ModelVersionRouteUnavailableError('node/diff-summary');
      throw error;
    }
    return {
      dbnum: response.dbnum,
      refno: fromV1Refno(response.refno),
      noun: response.noun ?? null,
      scope: response.scope,
      a: response.a,
      b: response.b,
      units: response.units,
      elements: response.elements,
      groups: (response.groups ?? []).map((group) => ({
        unitRefno: group.unit_root ? fromV1Refno(group.unit_root) : null,
        unitNoun: group.unit_noun ?? null,
        unitName: group.unit_name ?? null,
        counts: group.counts,
        geometryChanged: !!group.geometry_changed,
        rows: (group.rows ?? []).map((row) => ({
          refno: fromV1Refno(row.refno),
          noun: row.noun ?? null,
          status: row.status,
          impact: row.impact,
          isNode: !!row.is_node,
        })),
        rowsTruncated: group.rows_truncated ?? 0,
      })),
      needsConfirm: !!response.needs_confirm,
      estimatedProjections: response.estimated_projections ?? 0,
      confirmThresholdUnits: response.confirm_threshold_units ?? 0,
      warnings: response.warnings ?? [],
    };
  }

  async function waitForSnapshot(taskId: string, options: GenModelV1RequestOptions): Promise<string> {
    const deadline = now() + HISTORY_TIMEOUT_MS;
    for (;;) {
      const task = await api.taskGet(taskId, options);
      const state = String(task.state ?? '').toLowerCase();
      if (state === 'succeeded') {
        const key = snapshotKeyOf(task);
        if (!key) throw new Error(`历史投影任务 ${taskId} 成功但没有 snapshot_key`);
        return key;
      }
      if (state === 'failed' || state === 'partial') {
        throw new Error(`历史投影任务 ${taskId} 失败：${taskFailureMessage(task)}`);
      }
      if (now() >= deadline) {
        throw new Error(`历史投影任务 ${taskId} 超过 ${HISTORY_TIMEOUT_MS / 1000} s 仍未完成`);
      }
      await wait(HISTORY_POLL_INTERVAL_MS, options.signal);
    }
  }

  async function generateSnapshot(version: ModelVersion, requestOptions: GenModelV1RequestOptions): Promise<string> {
    const { task_id: taskId } = await api.historyGenerate(
      { dbnum: version.dbnum, refno: version.unitRefno, sesno: version.sesno },
      requestOptions,
    );
    return waitForSnapshot(taskId, requestOptions);
  }

  function renewSnapshot(staleKey: string, version: ModelVersion, signal?: AbortSignal): Promise<string> {
    let pending = renewing.get(staleKey);
    if (!pending) {
      pending = generateSnapshot(version, {}).finally(() => renewing.delete(staleKey));
      // 等的人各自接错；全都先取消了也不该冒成未处理的拒绝
      pending.catch(() => undefined);
      renewing.set(staleKey, pending);
    }
    return untilAborted(pending, signal);
  }

  /** 两类查询之间也可能被回收。任一类为空时核对回执，丢失就作废整组结果。 */
  async function queryGeometryRows(snapshotKey: string, requestOptions: GenModelV1RequestOptions): Promise<GeometryRows | null> {
    const [instances, tubes] = await Promise.all([
      api.historyQuery<HistoryInstanceRowDto[]>(snapshotKey, 'instances', requestOptions),
      api.historyQuery<HistoryTubeRowDto[]>(snapshotKey, 'tubes', requestOptions),
    ]);
    const rows: GeometryRows = {
      instances: Array.isArray(instances) ? instances : [],
      tubes: Array.isArray(tubes) ? tubes : [],
    };
    if (rows.instances.length > 0 && rows.tubes.length > 0) return rows;
    const receipt = await api.historyQuery<unknown>(snapshotKey, 'snapshot', requestOptions);
    return receipt ? rows : null;
  }

  async function readGeneratedGeometry(snapshotKey: string, unitRefno: string, requestOptions: GenModelV1RequestOptions) {
    try {
      const rows = await queryGeometryRows(snapshotKey, requestOptions);
      return rows ? mapHistoryRows(unitRefno, rows) : null;
    } catch (error) {
      if (isSnapshotGone(error)) return null;
      // 调用方还没有拿到 release，独立于已取消的查询信号回收快照，并保留原始错误。
      try {
        await api.historyDelete(snapshotKey);
      } catch (cleanupError) {
        if (!isSnapshotGone(cleanupError)) console.warn('[versionSource] 历史快照回收失败', cleanupError);
      }
      throw error;
    }
  }

  async function loadVersion(version: ModelVersion, options: ModelVersionLoadOptions = {}): Promise<ModelVersionGeometry> {
    if (version.impactKind === 'tombstone') {
      return { refnos: [], entries: new Map(), release: releaseNothing };
    }
    const requestOptions: GenModelV1RequestOptions = { signal: options.signal };
    let snapshotKey = await generateSnapshot(version, requestOptions);
    let mapped = await readGeneratedGeometry(snapshotKey, version.unitRefno, requestOptions);
    if (!mapped) {
      snapshotKey = await renewSnapshot(snapshotKey, version, options.signal);
      mapped = await readGeneratedGeometry(snapshotKey, version.unitRefno, requestOptions);
      if (!mapped) throw snapshotGoneError(snapshotKey);
    }
    const lease: SnapshotLease = { version, key: snapshotKey, released: false };
    const geometry: ModelVersionGeometry = {
      ...mapped,
      handle: snapshotKey,
      async release() {
        if (lease.released) return;
        lease.released = true;
        await api.historyDelete(lease.key);
      },
    };
    leases.set(geometry, lease);
    return geometry;
  }

  /**
   * 属性历史对比的一侧：`history/query tool=attributes`（契约见 gen-model-refactor ADR-081 候选条）。
   * 几何没有句柄（tombstone / 空几何）= 该版本下整个单元都不存在，不打后端直接回 `exists: false`。
   * 句柄那一格被回收（404 `SNAPSHOT_NOT_FOUND`）→ 按几何自己的版本重建一次、换上新句柄再查；已经 `release()` 的几何不重建。
   */
  async function attributesAt(
    geometry: ModelVersionGeometry,
    refno: string,
    options: ModelVersionLoadOptions = {},
  ): Promise<ModelVersionAttributes> {
    const lease = leases.get(geometry);
    const snapshotKey = lease?.key ?? (typeof geometry.handle === 'string' ? geometry.handle : null);
    if (!snapshotKey) return { sesno: sesnoOfSnapshotKey(snapshotKey), exists: false, noun: null, attributes: [] };
    try {
      return await queryAttributes(snapshotKey, refno, options);
    } catch (error) {
      if (!lease || lease.released || !isSnapshotGone(error)) throw error;
    }
    const renewed = await renewSnapshot(snapshotKey, lease.version, options.signal);
    lease.key = renewed;
    geometry.handle = renewed;
    try {
      return await queryAttributes(renewed, refno, options);
    } catch (error) {
      throw isSnapshotGone(error) ? snapshotGoneError(renewed) : error;
    }
  }

  async function queryAttributes(
    snapshotKey: string,
    refno: string,
    options: ModelVersionLoadOptions,
  ): Promise<ModelVersionAttributes> {
    const response = await api.historyQuery<HistoryAttributesDto>(snapshotKey, 'attributes', {
      signal: options.signal,
      arguments: { refno: toV1Refno(refno) },
    });
    return {
      sesno: Number(response.sesno ?? sesnoOfSnapshotKey(snapshotKey)),
      exists: response.exists === true,
      noun: response.noun ?? null,
      attributes: (Array.isArray(response.attributes) ? response.attributes : []).map((row) => ({
        name: String(row.name ?? ''),
        valueType: String(row.value_type ?? ''),
        display: String(row.display ?? ''),
        isUnset: row.is_unset === true,
        isUda: row.is_uda === true,
      })),
    };
  }

  // -------------------------------------------------------------------------
  // 拖动浏览的三条只读路由（spec `model-version-timeline-scrub`，后端 spec §4.15）
  // -------------------------------------------------------------------------

  /**
   * 实时历史几何：请求内现算，不建快照、无需 `release`；`ifNoneMatch` 命中同一摘要回 `not-modified`。
   *
   * 304 是**正常结局**（几何与已装入帧逐条相同），不是错误：`sesno` / `sessionTime` 从 `X-Sesno` /
   * `X-Session-Time` 取，调用方与同一 `geometryKey` 的已装入帧共享几何、只改角标。
   * 主动中止抛 `AbortError`（不是 `HistoryQueryError`）：调用方要能把它与真实失败分开。
   */
  async function queryHistoryGeometry(
    req: HistoryGeometryRequest,
    options: HistoryGeometryQueryOptions,
  ): Promise<HistoryGeometryResult> {
    const unitRefno = fromV1Refno(req.unitRefno);
    const raw = await callOrTranslate('model/history/geometry', () => historyGeometry(
      {
        dbnum: req.dbnum,
        unitRefno,
        ...('sesno' in req ? { sesno: req.sesno } : { time: req.time }),
        ...(options.manifestRevision ? { manifestRevision: options.manifestRevision } : {}),
        ...(options.ifNoneMatch ? { ifNoneMatch: options.ifNoneMatch } : {}),
      },
      {
        signal: options.signal,
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      },
    ), options.signal);

    if (raw.status === 304) {
      const geometryKey = raw.geometryKey;
      if (!geometryKey) {
        throw new HistoryQueryError('INVALID_RESPONSE', {
          status: 304,
          message: '服务端回 304 但没给 ETag，无法确认是哪一份几何',
        });
      }
      return {
        kind: 'not-modified',
        sesno: raw.sesno ?? ('sesno' in req ? req.sesno : 0),
        sessionTime: raw.sessionTime,
        geometryKey,
      };
    }
    if (raw.status !== 200) throw toHistoryError('model/history/geometry', raw);

    const body = raw.body;
    const geometryKey = raw.geometryKey ?? body?.geometryKey ?? null;
    if (!body || !geometryKey) {
      throw new HistoryQueryError('INVALID_RESPONSE', {
        status: raw.status,
        message: 'model/history/geometry 的 200 回执缺 geometryKey',
      });
    }
    if (options.manifestRevision && !('sesno' in req)) throw new Error('历史几何不完整或与所选版本不符');
    const geometry = options.manifestRevision && 'sesno' in req
      ? pinnedGeometry(body, req.dbnum, req.sesno, unitRefno, geometryKey)
      : {
        ...mapHistoryRows(unitRefno, {
          instances: Array.isArray(body.instances) ? body.instances : [],
          tubes: Array.isArray(body.tubes) ? body.tubes : [],
        }),
        geometryKey, release: releaseNothing,
      };
    return {
      kind: 'ok',
      sesno: raw.sesno ?? body.sesno,
      sessionTime: raw.sessionTime ?? body.session_time ?? null,
      geometryKey,
      geometry,
    };
  }

  async function queryHistoryGeometryBatch(req: HistoryGeometryBatchRequest, signal: AbortSignal) {
    const route = 'model/history/geometry/batch';
    const raw = await callOrTranslate(route, () => api.historyGeometryBatch!(req, { signal }), signal);
    signal.throwIfAborted();
    if ((raw.status === 404 || raw.status === 405) && !raw.hasEnvelope) return null;
    if (raw.status !== 200) throw toHistoryError(route, raw);
    if (!Array.isArray(raw.items) || raw.items.length !== req.unitRefnos.length) {
      throw new HistoryQueryError('INVALID_RESPONSE', { status: 200, message: '历史几何批量回执数量不符' });
    }
    const units = new Map<string, ModelVersionGeometry>();
    for (const [i, body] of raw.items.entries()) {
      const key = fromV1Refno(req.unitRefnos[i]!);
      if (!body || units.has(key)) throw new HistoryQueryError('INVALID_RESPONSE', { status: 200, message: '历史几何单元缺失或重复' });
      units.set(key, pinnedGeometry(body, req.dbnum, req.sesno, key, body.geometryKey));
    }
    return units;
  }

  /**
   * 某构件在某 sesno 下的属性（`element/attributes-at`）：不要快照句柄，所以整条历史浏览路径都不建快照。
   * 构件在该会话不存在回 `exists: false`——正常态，不是错误。
   */
  async function attributesAtSesno(
    req: AttributesAtSesnoRequest,
    options: ModelVersionLoadOptions = {},
  ): Promise<ModelVersionAttributes> {
    const raw = await callOrTranslate('element/attributes-at', () => attributesAtRaw(
      { dbnum: req.dbnum, refno: fromV1Refno(req.refno), sesno: req.sesno,
        ...(req.manifestRevision ? { manifestRevision: req.manifestRevision } : {}) },
      { signal: options.signal },
    ), options.signal);
    if (raw.status !== 200) throw toHistoryError('element/attributes-at', raw);
    const body = raw.body;
    if (!body) {
      throw new HistoryQueryError('INVALID_RESPONSE', {
        status: raw.status,
        message: 'element/attributes-at 的 200 回执体为空',
      });
    }
    if (req.manifestRevision && (body.dbnum !== req.dbnum || fromV1Refno(body.refno) !== fromV1Refno(req.refno)
      || body.sesno !== req.sesno || typeof body.exists !== 'boolean'
      || !Array.isArray(body.attributes))) throw new Error('返回的属性与当前历史帧不一致或格式错误');
    return {
      sesno: Number(body.sesno ?? req.sesno),
      ...(body.complete === false ? { complete: false } : {}),
      exists: body.exists === true,
      noun: body.noun ?? null,
      attributes: (Array.isArray(body.attributes) ? body.attributes : []).map((row) => ({
        name: String(row.name ?? ''),
        valueType: String(row.value_type ?? ''),
        display: String(row.display ?? ''),
        isUnset: row.is_unset === true,
        isUda: row.is_uda === true,
      })),
    };
  }

  /**
   * 按时刻在节点版本表上解析会话（`node/versions/resolve`）。与服务端几何路由的 `time` 同一把尺子，
   * 所以「按时刻取到哪一版」与时间轴上看到的那一行永远一致。
   */
  async function resolveNodeTime(
    req: ResolveNodeTimeRequest,
    options: ModelVersionLoadOptions = {},
  ): Promise<ResolveNodeTimeResult> {
    const raw = await callOrTranslate('node/versions/resolve', () => resolveNodeTimeRaw(
      { dbnum: req.dbnum, refno: fromV1Refno(req.refno), scope: req.scope, at: req.at },
      { signal: options.signal },
    ), options.signal);
    if (raw.status !== 200) throw toHistoryError('node/versions/resolve', raw);
    const body = raw.body;
    if (!body || !Number.isInteger(body.sesno)) {
      throw new HistoryQueryError('INVALID_RESPONSE', {
        status: raw.status,
        message: 'node/versions/resolve 的 200 回执缺 sesno',
      });
    }
    return { sesno: body.sesno, sessionTime: body.session_time };
  }

  /** 服务端实时历史并发上限（`/health.model_cache.realtime_history.concurrency_limit`）；读不到为 null，不抛。 */
  async function readRealtimeLimit(): Promise<number | null> {
    try {
      const healthBody = await health();
      const limit = healthBody.model_cache?.realtime_history?.concurrency_limit;
      return typeof limit === 'number' && Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : null;
    } catch {
      // 读不到并发上限只是少一个调优参数：预取按缺省 4 跑，不该让整条浏览路径失败
      return null;
    }
  }

  /**
   * 传输层错误翻译：网络失败 → `HistoryQueryError('NETWORK')`，前端超时 → `CLIENT_TIMEOUT`，
   * 调用方主动中止 → `AbortError`（原样抛，调用方要能区分）。
   */
  async function callOrTranslate<T>(
    route: string,
    call: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (signal?.aborted) throw abortError(signal.reason);
      if (!isGenModelV1ApiError(error)) throw error;
      if (error.code === 'cancelled') throw abortError(error.cause);
      if (error.code === 'network') {
        throw new HistoryQueryError('NETWORK', { message: `连不上服务端（${route}）：${error.message}` });
      }
      if (error.code === 'timeout') {
        throw new HistoryQueryError('CLIENT_TIMEOUT', {
          message: `查询超时（${route}）：${error.message}`,
        });
      }
      throw error;
    }
  }

  function sessionPin(dbnum: number | undefined, sources?: Record<string, import('@/model-source/ports').HistoryPin>) {
    if (dbnum === undefined) return undefined;
    if (!Number.isSafeInteger(dbnum) || dbnum <= 0) throw new Error('跨库历史包含无效库号');
    const pin = sources?.[dbnum];
    if (!pin || pin.dbnum !== dbnum || !Number.isSafeInteger(pin.sesno) || pin.sesno < 1 || !pin.revision) {
      throw new Error(`库 ${dbnum} 缺少可靠的历史保存映射`);
    }
    return pin;
  }

  const historyLevel: NonNullable<ModelVersionSource['historyLevel']> = async (req, signal) => {
    if (!api.historyLevel) return null;
    const { dbnum, refno } = req;
    let sesno = req.sesno;
    const parent = req.parentRefno ?? refno;
    if (req.parentRefno && (!req.revision || !sesno)) throw new Error('展开历史子级需要来源版本');
    const nodes: HistoryTree['nodes'] = [];
    const seen = new Set([refno, parent]);
    const pinned = new Map<number, string>();
    let revision = req.revision;
    let previous: number | null | undefined;
    let total: number | undefined;
    for (let offset = 0; ; ) {
      signal.throwIfAborted();
      const page = await api.historyLevel({ ...req, sesno, revision, offset }, { signal, timeoutMs: 30_000 }).catch(error => {
        if (!offset && !req.parentRefno && isMissingRoute(error)) return null;
        throw error;
      });
      signal.throwIfAborted();
      if (!page) return null;
      revision ??= page.revision;
      sesno ??= page.sesno;
      if (!Number.isSafeInteger(sesno) || sesno < 1) throw new Error('历史保存号无效');
      total ??= page.total_children;
      if (previous === undefined) previous = page.previous;
      const next = page.next_offset;
      if (!revision || page.revision !== revision || page.sesno !== sesno || page.dbnum !== dbnum
        || fromV1Refno(page.refno) !== refno || fromV1Refno(page.parent_refno) !== parent
        || page.offset !== offset || !Number.isSafeInteger(total) || total < 0 || total >= 200_000
        || page.total_children !== total || page.previous !== previous
        || (previous !== null && (!Number.isSafeInteger(previous) || previous <= 0 || previous >= sesno))
        || (next !== null && (!Number.isSafeInteger(next) || next <= offset || next >= total))
        || page.children.length !== (next ?? total) - offset || page.children.length > 256
        || fromV1Refno(page.root.refno) !== refno || page.root.parent !== null || page.root.source_dbnum !== undefined) {
        throw new Error('历史子级的范围、保存或分页不一致');
      }
      const convert = (row: typeof page.root) => {
        const sourcePin = sessionPin(row.source_dbnum, page.sources);
        if (sourcePin) {
          const token = sourcePin.revision + '/' + sourcePin.sesno;
          if (pinned.has(sourcePin.dbnum) && pinned.get(sourcePin.dbnum) !== token) throw new Error('跨库保存已改变');
          pinned.set(sourcePin.dbnum, token);
        }
        const id = fromV1Refno(row.refno);
        const unit = row.unit === null ? null : fromV1Refno(row.unit);
        if (!/^\d+_\d+$/.test(id) || (unit !== null && !/^\d+_\d+$/.test(unit))
          || typeof row.has_children !== 'boolean') throw new Error('历史子级记录不完整');
        return { refno: id, name: row.name, noun: row.noun, unit, hasChildren: row.has_children,
          parent: row.parent === null ? null : fromV1Refno(row.parent), ...(sourcePin && { sourcePin }) };
      };
      const root = convert(page.root);
      if (!offset) nodes.push(root);
      else if (JSON.stringify(nodes[0]) !== JSON.stringify(root)) throw new Error('历史根节点版本变化');
      for (const raw of page.children) {
        const node = convert(raw);
        if (node.parent !== parent || seen.has(node.refno)) throw new Error('历史子级重复或跨越父级');
        nodes.push(node);
        seen.add(node.refno);
      }
      if (next === null) return { dbnum, refno, sesno, revision, previous, nodes, changes: [], preview: true };
      offset = next;
    }
  };

  async function historyTree(req: HistoryTreeRequest, signal: AbortSignal, parentRefno?: string): Promise<HistoryTree> {
    const fetchTree = api.historyTree ?? genModelV1HistoryTree;
    let data: Awaited<ReturnType<typeof fetchTree>> | undefined;
    let partial = false;
    for (let offset = 0; ; ) {
      signal.throwIfAborted();
      const page = await fetchTree({ ...req, ...(offset ? { offset } : {}), ...(parentRefno ? { parentRefno } : {}) },
        { signal, timeoutMs: 90_000 }).catch(error => {
        if (isMissingRoute(error)) throw new ModelVersionRouteUnavailableError('node/history-tree');
        throw error;
      });
      signal.throwIfAborted();
      if (!req.revision || page.revision !== req.revision || page.dbnum !== req.dbnum || page.sesno !== req.sesno
        || fromV1Refno(page.refno) !== req.refno || (data && (page.previous !== data.previous
          || JSON.stringify(page.sources) !== JSON.stringify(data.sources)
          || JSON.stringify(page.previous_sources) !== JSON.stringify(data.previous_sources)))) {
        throw new Error('历史树与当前会话不一致，请重新查询');
      }
      if (page.total === undefined && page.total_changes === undefined && page.offset === undefined
        && page.next_offset === undefined && !page.parent_refno && !data && !parentRefno) {
        if (page.nodes.length > 200_000 || page.changes.length > 400_000) throw new Error('历史树超出安全范围');
        data = page;
        break;
      }
      const total = page.total;
      const count = page.total_changes;
      const end = page.next_offset;
      if (page.offset !== offset || (page.parent_refno ?? undefined) !== parentRefno
        || total === undefined || !Number.isSafeInteger(total) || total < 0 || total > 200_000
        || count === undefined || !Number.isSafeInteger(count) || count < 0 || count > 400_000 || (parentRefno && count)
        || (data && (data.total !== total || data.total_changes !== count))
        || end === undefined || (end !== null && (!Number.isSafeInteger(end) || end <= offset || end >= Math.max(total, count)))
        || page.nodes.length !== Math.max(0, Math.min(end ?? total, total) - offset)
        || page.changes.length !== Math.max(0, Math.min(end ?? count, count) - offset)) {
        throw new Error('历史树分页不完整或版本已改变');
      }
      if (!data) data = { ...page, nodes: [], changes: [] };
      for (const row of page.nodes) data.nodes.push(row);
      for (const row of page.changes) data.changes.push(row);
      if (end === null) break;
      // Changes are required for the entire save. Do not fetch the rest
      // of a large tree once all changes have arrived for this view.
      if (req.lazy && !parentRefno && end >= count && total > end) {
        partial = true;
        break;
      }
      offset = end;
    }
    if (!req.revision || data.revision !== req.revision || data.dbnum !== req.dbnum
      || data.sesno !== req.sesno || fromV1Refno(data.refno) !== req.refno
      || (data.previous !== null && (!Number.isSafeInteger(data.previous) || data.previous >= data.sesno || data.previous < 1))) {
      throw new Error('历史树与当前会话不一致，请重新查询');
    }
    const ref = (s: string): string => {
      const id = fromV1Refno(s);
      if (!/^\d+_\d+$/.test(id)) throw new Error('历史树包含无效参考号');
      return id;
    };
    const seen = new Set<string>();
    const nodes = data.nodes.map((row, i) => {
      const id = ref(row.refno);
      const parent = row.parent === null ? null : ref(row.parent);
      if (seen.has(id) || (parentRefno ? parent !== parentRefno || id === parentRefno
        : i === 0 ? id !== req.refno || parent !== null : !parent || !seen.has(parent))) {
        throw new Error('历史树存在重复节点或缺失的父节点');
      }
      seen.add(id);
      const sourcePin = sessionPin(row.source_dbnum, data.sources);
      return { ...(sourcePin && { sourcePin }), refno: id, parent, noun: row.noun, name: row.name, unit: row.unit === null ? null : ref(row.unit),
        ...(row.has_children === undefined ? {} : { hasChildren: row.has_children }) };
    });
    const changed = new Set<string>();
    const changes = data.changes.map(row => {
      const id = ref(row.refno);
      const absent = row.kind === 'deleted' || row.kind === 'left';
      if (changed.has(id) || (absent ? seen.has(id) : !partial && !seen.has(id)) || data.previous === null
        || !['added', 'deleted', 'entered', 'left', 'reparented', 'modified', 'metadata'].includes(row.kind)) {
        throw new Error('变更记录与历史树不一致');
      }
      changed.add(id);
      const sourcePin = sessionPin(row.source_dbnum, data.sources);
      const previousPin = sessionPin(row.source_dbnum, data.previous_sources);
      if (sourcePin && previousPin && sourcePin.revision !== previousPin.revision) throw new Error('跨库历史来源已改变');
      return { ...(sourcePin && { sourcePin, previousPin }), refno: id, noun: row.noun, name: row.name, kind: row.kind,
        beforeOwner: row.before_owner === null ? null : ref(row.before_owner),
        afterOwner: row.after_owner === null ? null : ref(row.after_owner) };
    });
    return { dbnum: req.dbnum, refno: req.refno, revision: req.revision, sesno: req.sesno,
      previous: data.previous, nodes, changes, ...(partial ? { totalNodes: data.total } : {}) };
  }

  async function historyManifest(req: HistoryManifestRequest, signal: AbortSignal): Promise<HistoryManifest> {
    const fetchPage = api.historyManifest ?? genModelV1HistoryManifest;
    const units: HistoryManifest['units'] = [];
    const reasons: Record<string, number> = Object.create(null);
    let elapsedMs = 0;
    const seen = new Set<string>();
    let revision = req.revision;
    let mapped: string | undefined;
    let total: number | undefined;
    for (;;) {
      signal.throwIfAborted();
      const page = await fetchPage({ ...req, revision, offset: units.length }, { signal, timeoutMs: 90_000 }).catch(error => {
        if (isMissingRoute(error)) throw new ModelVersionRouteUnavailableError('node/history-manifest');
        throw error;
      });
      revision ??= page.revision;
      total ??= page.total;
      const identity = JSON.stringify(page.sources ?? {});
      mapped ??= identity;
      if (mapped !== identity) throw new Error('跨库历史清单来源已改变');
      if (!revision || revision !== page.revision || page.dbnum !== req.dbnum || page.sesno !== req.sesno
        || fromV1Refno(page.refno) !== req.refno || !page.complete || page.total !== total || !Number.isSafeInteger(total)
        || total < 0 || total > 200_000 || page.base_sesno !== (req.baseSesno ?? null)
        || typeof page.exists !== 'boolean' || (!page.exists && total !== 0)) throw new Error('历史清单不完整或版本已改变，请重新打开回放');
      if (page.reuse_stats) {
        elapsedMs += page.reuse_stats.elapsed_ms;
        for (const [reason, count] of Object.entries(page.reuse_stats.reasons)) {
          reasons[reason] = (reasons[reason] ?? 0) + count;
        }
      }
      for (const item of page.units) {
        const key = fromV1Refno(item.unit_refno);
        if (!/^\d+_\d+$/.test(key) || seen.has(key)) throw new Error('历史清单包含无效或重复单元');
        seen.add(key);
        const sourcePin = sessionPin(item.source_dbnum, page.sources);
        units.push({ ...(sourcePin && { sourcePin }), unitRefno: key, noun: item.noun, owner: item.owner ? fromV1Refno(item.owner) : null,
          reuseBase: req.baseSesno !== undefined && item.reuse_base === true });
      }
      if (page.next_offset === null) {
        if (units.length !== total) throw new Error('历史清单数量不符');
        return { ...req, revision, units, sessionTime: page.session_time, exists: page.exists,
          ...(page.reuse_stats ? { reuseStats: { reasons, elapsedMs } } : {}),
          user: page.user, comment: page.comment, confirmThreshold: page.confirm_threshold };
      }
      if (!page.units.length || page.next_offset !== units.length || units.length >= total) throw new Error('历史清单分页中断');
    }
  }

  return {
    historyManifest,
    ...(api.historyLevel && { historyLevel }),
    historyTree,
    historyChildren: async (req, parent, signal) => (await historyTree(req, signal, parent)).nodes,
    listVersions,
    listElementVersions,
    loadVersion,
    attributesAt,
    attributeHistory,
    attributeDiff,
    listNodeVersions,
    diffSummary,
    queryHistoryGeometry,
    ...(api.historyGeometryBatch && { queryHistoryGeometryBatch }),
    attributesAtSesno,
    resolveNodeTime,
    readRealtimeLimit,
  };
}

/** 主动中止一律给 `DOMException('AbortError')`：调用方（与浏览器 fetch）只认这一种形状。 */
function abortError(reason: unknown): Error {
  const message = reason instanceof Error ? reason.message : 'aborted';
  if (typeof DOMException === 'function') return new DOMException(message, 'AbortError');
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

/** `<unit_refno>@<sesno>` → sesno；解不出给 0（只用在没有句柄的空态上）。 */
function sesnoOfSnapshotKey(snapshotKey: string | null): number {
  const raw = snapshotKey?.split('@').at(-1);
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : 0;
}
