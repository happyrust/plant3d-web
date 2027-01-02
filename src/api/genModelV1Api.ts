/**
 * gen-model `/api/v1` 客户端基座（plan `docs/plans/2026-09-06-gen-model-v1-tree-and-viewer-adapter-plan.md` P1-1）。
 *
 * 这是模型树 / 三维模型「新数据源」的唯一 HTTP 出口：`src/model-source/genModelV1/` 的适配器只
 * 通过这里的函数说话，不自己拼 URL、不自己解错误信封。与旧后端（`:3100`，`genModelE3dApi.ts`
 * 等）完全分开：两套 base URL 变量名不重叠（`VITE_GEN_MODEL_V1_BASE_URL` vs
 * `VITE_GEN_MODEL_API_BASE_URL`），过渡期一个页面同时挂两个后端是预期形态（plan §8 R5）。
 *
 * 契约以 gen-model `docs/specs/web-service-api.md` §3 / §4.5 / §4.7 / §4.10 / §4.11 为准：
 * - 错误信封 `{ code, message, detail }`，HTTP 状态只是它的影子，分型看 `code`；
 * - refno 服务端**收** `a/b` 与 `a_b` 两种写法、**回** `a_b`（`RefU64` 序列化）或 `a/b`（`to_pdms_str`），
 *   本仓内部统一 `a_b`（`normalizeRefnoKey` 口径），这里提供双向转换；
 * - `model/generate` 等待超过 120 s 回 `202 { code: "generation_pending" }`——它不是失败，但对调用方
 *   而言与 `504 timeout` 是同一条路（ADR 0069：这根不显示，等服务端后台跑完再点眼睛），所以统一走
 *   `GenModelV1ApiError` 通道，`retryAfterMs` 从 `Retry-After` 取。
 * - 显示只查 `model/records`（以节点为祖先，gen-model ADR-086），生成只有右键调 `model/generate`（ADR 0069）。
 */
import { buildGenModelV1Url } from '@/utils/apiBase';
import { toRefnoKey } from '@/utils/refnoKey';

// ---------------------------------------------------------------------------
// 身份与错误
// ---------------------------------------------------------------------------

/** 请求可选携带的身份三元组；给了就必须与服务端一致，否则 422 `identity_mismatch`。 */
export type GenModelV1Identity = {
  project?: string;
  mdb?: string;
  namespace?: string;
};

/**
 * 服务端已知的 `code` 集合（spec §3 / §4.5）。`network` / `cancelled` / `invalid_response`
 * 是客户端自己的三档：网络或请求预算失败、调用方主动取消、2xx 但正文不是合法 JSON。
 */
export type GenModelV1ErrorCode =
  | 'bad_request'
  | 'not_found'
  | 'conflict'
  | 'container'
  /** 分组（GPWL / GPSET）只登记成员、不拥有模型：清理与 `force` 重新生成回 422（gen-model 分组节点 M3） */
  | 'group_scope'
  | 'precondition'
  | 'identity_mismatch'
  | 'initialization_not_ready'
  | 'timeout'
  | 'generation_pending'
  | 'ref0_affiliation_unavailable'
  | 'ref0_affiliation_conflict'
  | 'model_dependency_unavailable'
  | 'generation_failed'
  /** `spatial/*`：进程内空间树还没 Ready（Loading / Rebuilding / Degraded），503 + `Retry-After`（spec §4.13） */
  | 'spatial_not_ready'
  /** 版本表 / 历史接口打开冻结会话时库文件正在被写入，503 + `Retry-After`（gen-model #321 / PR #341） */
  | 'SOURCE_CHANGED'
  | 'internal'
  | 'network'
  | 'cancelled'
  | 'invalid_response'
  | (string & {});

export type GenModelV1AbortSource = 'caller' | 'timeout' | null;

export type GenModelV1ApiErrorInit = {
  code: GenModelV1ErrorCode;
  status: number;
  message: string;
  path: string;
  detail?: unknown;
  retryAfterMs?: number | null;
  cause?: unknown;
  abortSource?: GenModelV1AbortSource;
  /**
   * 非 2xx 时正文是不是 `{code,message,detail}` 信封。缺省 `true`：正常业务错误都带信封。
   * 只有 `genModelV1FetchRaw` 走的原始回执能给出 `false`——axum 对**不存在的路由**回的裸 404 / 405 没有信封，
   * 调用方据此判「服务端是旧构建、没有这条路由」，而不是当成业务错误。
   */
  hasEnvelope?: boolean;
};

export class GenModelV1ApiError extends Error {
  readonly code: GenModelV1ErrorCode;
  readonly status: number;
  readonly path: string;
  readonly detail: unknown;
  readonly cause: unknown;
  readonly abortSource: GenModelV1AbortSource;
  /** 仅 `generation_pending` / `timeout` 一类带；毫秒，来自 `Retry-After` 响应头。 */
  readonly retryAfterMs: number | null;
  /** 非 2xx 时正文是不是 `{code,message,detail}` 信封；裸 404 / 405（路由不存在）为 false。 */
  readonly hasEnvelope: boolean;

  constructor(init: GenModelV1ApiErrorInit) {
    // 本项目 `lib` 停在 ES2020（`ErrorOptions` 是 ES2022 才进 lib），`super(msg, { cause })` 过不了类型检查。
    // 行为不变：`cause` 是类字段，`useDefineForClassFields` 下 super() 之后一定被重新定义，
    // 实际值来自下面这行 `this.cause = init.cause`——原来的第二参数在运行时并没有留下任何效果。
    super(init.message);
    this.name = 'GenModelV1ApiError';
    this.code = init.code;
    this.status = init.status;
    this.path = init.path;
    this.detail = init.detail;
    this.cause = init.cause;
    this.abortSource = init.abortSource ?? null;
    this.retryAfterMs = init.retryAfterMs ?? null;
    this.hasEnvelope = init.hasEnvelope ?? true;
  }

  /** 库里确认没有这个 refno / 网格；只有这一档允许负缓存（spec §4.5）。 */
  get isNotFound(): boolean {
    return this.code === 'not_found';
  }

  /** 摄入形态下 WORL / SITE / ZONE 不能做生成根——不是失败；只有右键的 generate 会展开一层对子节点逐个生成（ADR 0069）。 */
  get isContainer(): boolean {
    return this.code === 'container';
  }

  /** 对分组（GPWL / GPSET）做清理或 `force` 重新生成：改对成员做，或不带 force 生成（服务端按成员展开）。 */
  get isGroupScope(): boolean {
    return this.code === 'group_scope';
  }

  /** 生成还在后台跑（202 `generation_pending` 或 504 `timeout`）；别对同一 refno 立刻重发。 */
  get isPending(): boolean {
    return this.code === 'generation_pending' || this.code === 'timeout';
  }

  /** 调用方主动取消；不是服务断线，不进入 legacy 重连失效账。 */
  get isCancelled(): boolean {
    return this.code === 'cancelled';
  }

  /** 稍后重试有意义的一档（依赖暂时不可用 / 归属暂时解不出 / 空间树未就绪 / 库文件写入冲突 / 网络）；不得负缓存。 */
  get isRetryable(): boolean {
    return (
      this.code === 'ref0_affiliation_unavailable' ||
      this.code === 'model_dependency_unavailable' ||
      this.code === 'initialization_not_ready' ||
      this.code === 'spatial_not_ready' ||
      this.code === 'SOURCE_CHANGED' ||
      this.code === 'network'
    );
  }
}

export function isGenModelV1ApiError(error: unknown): error is GenModelV1ApiError {
  return error instanceof GenModelV1ApiError;
}

/** 版本表遇 503 `SOURCE_CHANGED`（库文件正在被写入，gen-model #321）时的默认最大重试次数（不含首次） */
export const SOURCE_CHANGED_MAX_RETRIES = 3;
/** `Retry-After` 钳位下限 / 上限（毫秒） */
export const SOURCE_CHANGED_RETRY_MIN_MS = 200;
export const SOURCE_CHANGED_RETRY_MAX_MS = 5_000;
/** 响应未带 `Retry-After` 时的短退避阶梯（毫秒） */
export const SOURCE_CHANGED_FALLBACK_DELAYS_MS = [500, 1_000, 2_000] as const;

const SOURCE_CHANGED_EXHAUSTED = Symbol('sourceChangedRetriesExhausted');

/** 识别 503 `SOURCE_CHANGED`（兼容 `GenModelV1ApiError` 与单测伪造的带 `code` 错误对象）。 */
export function isSourceChangedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; status?: unknown };
  if (candidate.code !== 'SOURCE_CHANGED') return false;
  return candidate.status === undefined || candidate.status === 503;
}

/** 该 `SOURCE_CHANGED` 错误是否已经在下层耗尽退避重试（避免多层叠加重试）。 */
export function isSourceChangedExhausted(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as Record<symbol, unknown>)[SOURCE_CHANGED_EXHAUSTED] === true);
}

function markSourceChangedExhausted(error: unknown): void {
  if (!error || typeof error !== 'object') return;
  try {
    Object.defineProperty(error, SOURCE_CHANGED_EXHAUSTED, {
      value: true,
      configurable: true,
      enumerable: false,
    });
  } catch {
    // 不可扩展对象忽略标记，照常抛出
  }
}

/** 根据 `Retry-After`（毫秒）与重试次数计算下一次退避时长：尊重 `Retry-After` 并钳位在 [200ms, 5000ms]。 */
export function sourceChangedRetryDelayMs(error: unknown, attempt: number): number {
  const raw = error && typeof error === 'object' ? (error as { retryAfterMs?: unknown }).retryAfterMs : null;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.min(SOURCE_CHANGED_RETRY_MAX_MS, Math.max(SOURCE_CHANGED_RETRY_MIN_MS, Math.round(raw)));
  }
  const index = Math.max(0, Math.min(attempt, SOURCE_CHANGED_FALLBACK_DELAYS_MS.length - 1));
  return SOURCE_CHANGED_FALLBACK_DELAYS_MS[index] ?? 2_000;
}

export type SourceChangedRetrySleep = (ms: number, signal?: AbortSignal) => Promise<void>;

function defaultSourceChangedSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const abortReason = () => signal?.reason ?? new Error('已取消');
    if (signal?.aborted) {
      reject(abortReason());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export type SourceChangedRetryOptions = {
  /** 首次失败后最多重试次数，缺省 3 */
  maxRetries?: number;
  signal?: AbortSignal;
  /** 可注入延迟器（测试用，避免真等数秒） */
  sleep?: SourceChangedRetrySleep;
};

/**
 * 遇 503 `SOURCE_CHANGED`（库文件正在被 E3D 写入，gen-model #321 / PR #341）时做受限短退避重试；
 * 其它错误（如 404 `SESSION_NOT_FOUND` / `REFNO_NOT_FOUND` / 超时）立刻原样抛出不重试。
 * 已在下层耗尽重试的 `SOURCE_CHANGED` 错误不再重复叠加重试。
 */
export async function retryOnSourceChanged<T>(
  run: () => Promise<T>,
  options: SourceChangedRetryOptions = {},
): Promise<T> {
  const maxRetries = Math.max(0, Math.floor(options.maxRetries ?? SOURCE_CHANGED_MAX_RETRIES));
  const sleep = options.sleep ?? defaultSourceChangedSleep;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (!isSourceChangedError(error) || isSourceChangedExhausted(error)) throw error;
      if (attempt >= maxRetries || options.signal?.aborted) {
        markSourceChangedExhausted(error);
        throw error;
      }
      const delayMs = sourceChangedRetryDelayMs(error, attempt);
      await sleep(delayMs, options.signal);
    }
  }
}

// ---------------------------------------------------------------------------
// refno 双向转换
// ---------------------------------------------------------------------------

const REFNO_PATTERN = /^\s*(\d+)\s*[/_]\s*(\d+)\s*$/;

/** `a_b` / `a/b`（允许两侧空白）→ 服务端请求用的 `a/b`。非 refno 形状原样返回（交给服务端 400）。 */
export function toV1Refno(key: string): string {
  const match = REFNO_PATTERN.exec(key);
  if (!match) return key.trim();
  return `${match[1]}/${match[2]}`;
}

/** 服务端回的 `a_b` / `a/b` → 本仓内部键 `a_b`。非 refno 形状原样返回。 */
export function fromV1Refno(value: string): string {
  const match = REFNO_PATTERN.exec(value);
  if (!match) return value.trim();
  return `${match[1]}_${match[2]}`;
}

export function isRefnoLike(value: string): boolean {
  return REFNO_PATTERN.test(value);
}

/** 与服务端 `mesh_glb::is_valid_geo_hash` 同一道门：`[0-9A-Za-z_]{1,128}`。 */
export function isValidGeoHash(geoHash: string): boolean {
  return /^[0-9A-Za-z_]{1,128}$/.test(geoHash);
}

// ---------------------------------------------------------------------------
// fetch 基座
// ---------------------------------------------------------------------------

export type GenModelV1RequestOptions = {
  identity?: GenModelV1Identity;
  signal?: AbortSignal;
  /** 客户端超时；`model/generate` 的服务端等待预算是 120 s，这里默认给 130 s，其余 30 s。 */
  timeoutMs?: number;
  /** 测试注入；缺省用全局 `fetch`。 */
  fetchImpl?: typeof fetch;
  /** 测试注入；缺省走 `buildGenModelV1Url`。 */
  baseUrl?: string;
};

type QueryValue = string | number | boolean | null | undefined;

type InternalRequest = GenModelV1RequestOptions & {
  /** `DELETE` 只给 `model/history/{snapshot_key}` 释放历史投影用（2026-09-18，ADR 0065） */
  method?: 'GET' | 'POST' | 'DELETE';
  query?: Record<string, QueryValue>;
  body?: Record<string, unknown>;
  /** 额外请求头（`If-None-Match` 一类）；`Accept` / `Content-Type` 由基座给，这里覆盖不了。 */
  headers?: Record<string, string>;
  /** 缺省不设（浏览器默认）。`no-store` 用于必须看到 304 原样回执的路由，避免被 HTTP 缓存合流成 200。 */
  cache?: RequestCache;
};

const DEFAULT_TIMEOUT_MS = 30_000;
/** spec §4.5：`model/generate` 的服务端同步等待预算 120 s，客户端不能设得比它更短。 */
export const GENERATE_TIMEOUT_MS = 130_000;

function joinUrl(base: string, path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${base.replace(/\/+$/, '')}${normalizedPath}`;
}

function appendQuery(url: string, query?: Record<string, QueryValue>): string {
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${url}${url.includes('?') ? '&' : '?'}${qs}` : url;
}

function identityEntries(identity?: GenModelV1Identity): Record<string, string> {
  const out: Record<string, string> = {};
  if (!identity) return out;
  if (identity.project?.trim()) out.project = identity.project.trim();
  if (identity.mdb?.trim()) out.mdb = identity.mdb.trim();
  if (identity.namespace?.trim()) out.namespace = identity.namespace.trim();
  return out;
}

function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return null;
  return Math.max(0, at - Date.now());
}

function statusFallbackCode(status: number): GenModelV1ErrorCode {
  switch (status) {
    case 400:
      return 'bad_request';
    case 404:
      return 'not_found';
    case 409:
      return 'conflict';
    case 422:
      return 'precondition';
    case 504:
      return 'timeout';
    default:
      return 'internal';
  }
}

type ErrorEnvelope = { code?: unknown; message?: unknown; detail?: unknown };

function readEnvelope(payload: unknown): ErrorEnvelope | null {
  if (!payload || typeof payload !== 'object') return null;
  return payload as ErrorEnvelope;
}

async function readBody(resp: Response): Promise<{ text: string; json: unknown | undefined }> {
  const text = await resp.text();
  if (!text) return { text, json: undefined };
  try {
    return { text, json: JSON.parse(text) as unknown };
  } catch {
    return { text, json: undefined };
  }
}

/**
 * 原始回执：状态码、响应头与已解析的正文，**不判 2xx**。
 *
 * 只给需要读非 2xx 语义的调用方用（`model/history/geometry` 的 304 与 503 `Retry-After`、
 * `element/attributes-at` / `node/versions/resolve` 的「裸 404 = 路由不存在」）。传输层失败
 * （网络 / 超时 / 主动中止）仍然抛 `GenModelV1ApiError`。
 */
export type GenModelV1RawResponse<T> = {
  status: number;
  statusText: string;
  headers: Headers;
  /** 正文是合法 JSON 时给值，否则 undefined */
  json: T | undefined;
  text: string;
  /** 非 2xx 且正文是 `{code, message, detail}` 信封时为 true；裸 404 / 405 为 false。 */
  hasEnvelope: boolean;
  /** 信封里的 `code`（有信封时） */
  code: string | null;
};

/**
 * 发一次请求并把**原始回执**交回调用方：不判 2xx、不把业务错误翻成异常。
 *
 * 与 [`genModelV1Fetch`] 共用同一套 URL 拼装、超时与取消语义；区别只在返回。
 * `cache: 'no-store'` 由调用方按需给——要看到真 304 就必须绕开 HTTP 缓存。
 */
export async function genModelV1FetchRaw<T>(
  path: string,
  request: InternalRequest = {},
): Promise<GenModelV1RawResponse<T>> {
  const method = request.method ?? 'GET';
  const base = request.baseUrl ?? buildGenModelV1Url('');
  const identity = identityEntries(request.identity);
  const url = appendQuery(
    joinUrl(base, path),
    method === 'POST' ? request.query : { ...identity, ...(request.query ?? {}) },
  );
  const fetchImpl = request.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new GenModelV1ApiError({
      code: 'network',
      status: 0,
      path,
      message: 'fetch 不可用（非浏览器环境且未注入 fetchImpl）',
    });
  }

  const controller = new AbortController();
  const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let abortSource: GenModelV1AbortSource = null;
  const timer = setTimeout(() => {
    if (controller.signal.aborted) return;
    abortSource = 'timeout';
    controller.abort(new Error(`gen-model 请求超时 ${timeoutMs} ms: ${path}`));
  }, timeoutMs);
  const onOuterAbort = () => {
    if (controller.signal.aborted) return;
    abortSource = 'caller';
    controller.abort(request.signal?.reason);
  };
  if (request.signal) {
    if (request.signal.aborted) onOuterAbort();
    else request.signal.addEventListener('abort', onOuterAbort, { once: true });
  }

  let resp: Response;
  let body: { text: string; json: unknown | undefined };
  try {
    resp = await fetchImpl(url, {
      method,
      headers: {
        Accept: 'application/json',
        ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
        ...(request.headers ?? {}),
      },
      body: method === 'POST' ? JSON.stringify({ ...identity, ...(request.body ?? {}) }) : undefined,
      signal: controller.signal,
      ...(request.cache ? { cache: request.cache } : {}),
    });
    body = await readBody(resp);
  } catch (error) {
    const cancelledByCaller = abortSource === 'caller';
    throw new GenModelV1ApiError({
      code: cancelledByCaller ? 'cancelled' : 'network',
      status: 0,
      path,
      message: `gen-model 请求失败 ${method} ${url}: ${error instanceof Error ? error.message : String(error)}`,
      cause: error,
      abortSource,
    });
  } finally {
    clearTimeout(timer);
    request.signal?.removeEventListener('abort', onOuterAbort);
  }

  const { text, json } = body;
  const envelope = readEnvelope(json);
  const hasEnvelope = typeof envelope?.code === 'string' && !!envelope.code;
  return {
    status: resp.status,
    statusText: resp.statusText,
    headers: resp.headers,
    json: json as T | undefined,
    text,
    hasEnvelope,
    code: hasEnvelope ? String(envelope?.code) : null,
  };
}

/**
 * 发一次请求，2xx 回 JSON，其余全部抛 `GenModelV1ApiError`。
 *
 * - GET：身份三元组进 query；POST：身份并进 JSON body（服务端 `ProjectReq` 是 `serde(flatten)`）。
 * - 202 且正文 `code === 'generation_pending'`：抛错（见文件头）。
 * - 非 2xx：正文是 `{code,message,detail}` 就原样透出；不是（代理页、空正文）按 HTTP 状态兜一个 code。
 */
export async function genModelV1Fetch<T>(path: string, request: InternalRequest = {}): Promise<T> {
  const method = request.method ?? 'GET';
  const base = request.baseUrl ?? buildGenModelV1Url('');
  const identity = identityEntries(request.identity);
  const url = appendQuery(
    joinUrl(base, path),
    method === 'POST' ? request.query : { ...identity, ...(request.query ?? {}) },
  );
  const fetchImpl = request.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new GenModelV1ApiError({
      code: 'network',
      status: 0,
      path,
      message: 'fetch 不可用（非浏览器环境且未注入 fetchImpl）',
    });
  }

  const controller = new AbortController();
  const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let abortSource: GenModelV1AbortSource = null;
  const timer = setTimeout(() => {
    if (controller.signal.aborted) return;
    abortSource = 'timeout';
    controller.abort(new Error(`gen-model 请求超时 ${timeoutMs} ms: ${path}`));
  }, timeoutMs);
  const onOuterAbort = () => {
    if (controller.signal.aborted) return;
    abortSource = 'caller';
    controller.abort(request.signal?.reason);
  };
  if (request.signal) {
    if (request.signal.aborted) onOuterAbort();
    else request.signal.addEventListener('abort', onOuterAbort, { once: true });
  }

  let resp: Response;
  let body: { text: string; json: unknown | undefined };
  try {
    resp = await fetchImpl(url, {
      method,
      headers: { Accept: 'application/json', ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
      body: method === 'POST' ? JSON.stringify({ ...identity, ...(request.body ?? {}) }) : undefined,
      signal: controller.signal,
      ...(request.cache ? { cache: request.cache } : {}),
    });
    // fetch 在响应头到达后就会 resolve；正文仍属于同一次请求预算，也必须继续响应外部 abort。
    body = await readBody(resp);
  } catch (error) {
    const cancelledByCaller = abortSource === 'caller';
    throw new GenModelV1ApiError({
      code: cancelledByCaller ? 'cancelled' : 'network',
      status: 0,
      path,
      message: `gen-model 请求失败 ${method} ${url}: ${error instanceof Error ? error.message : String(error)}`,
      cause: error,
      abortSource,
    });
  } finally {
    clearTimeout(timer);
    request.signal?.removeEventListener('abort', onOuterAbort);
  }

  const { text, json } = body;
  const envelope = readEnvelope(json);

  if (resp.status === 202 && envelope?.code === 'generation_pending') {
    throw new GenModelV1ApiError({
      code: 'generation_pending',
      status: 202,
      path,
      message:
        typeof envelope.message === 'string' && envelope.message
          ? envelope.message
          : `生成仍在后台进行: ${path}`,
      detail: json,
      retryAfterMs: parseRetryAfterMs(resp.headers.get('Retry-After')),
    });
  }

  if (!resp.ok) {
    const hasEnvelope = typeof envelope?.code === 'string' && !!envelope.code;
    const code = hasEnvelope ? (envelope.code as GenModelV1ErrorCode) : statusFallbackCode(resp.status);
    const message =
      typeof envelope?.message === 'string' && envelope.message
        ? envelope.message
        : `HTTP ${resp.status} ${resp.statusText}${text ? `: ${text.slice(0, 200)}` : ''}`;
    throw new GenModelV1ApiError({
      code,
      status: resp.status,
      path,
      message,
      detail: envelope?.detail ?? (json === undefined ? text || undefined : json),
      retryAfterMs: parseRetryAfterMs(resp.headers.get('Retry-After')),
      hasEnvelope,
    });
  }

  if (json === undefined) {
    throw new GenModelV1ApiError({
      code: 'invalid_response',
      status: resp.status,
      path,
      message: `gen-model 响应不是合法 JSON: ${text.slice(0, 200)}`,
      detail: text,
    });
  }
  return json as T;
}

// ---------------------------------------------------------------------------
// DTO（与 spec 逐字段对齐；只声明前端会读的字段，其余以索引签名放行）
// ---------------------------------------------------------------------------

export type SessionVectorEntry = { dbnum: number; sesno: number };

/**
 * `EleTreeNode` 原样序列化 + HTTP 层外包的 `dbnum` / `short_name` / `stored_name`（spec §4.10）。
 * `refno` / `owner` 是 `a_b`。
 */
export type EleTreeNodeDto = {
  refno: string;
  noun: string;
  /**
   * E3D 的 `FLNM`：有名字就是 NAME；无名构件是 e3d-io 按位置起的整条
   * （`ZONE 4 of SITE 2`、`BEND 3 of BRANCH /C-IY-1R330-B`；WORLD 不进名字，无名 SITE 就是 `SITE 2`）。
   */
  name: string;
  owner: string;
  order: number;
  children_count: number;
  /** Ref0 不在本 MDB 骨架里时为 `null`——「答不出」，不是 0 号库。 */
  dbnum?: number | null;
  /** 模型树一行显示的短形态：无名 `ZONE 4` / `SITE 2`，有名与 `name` 相同。老服务端不给。 */
  short_name?: string | null;
  /** 文件里存的 NAME；无名构件为 `null`。老服务端不给。 */
  stored_name?: string | null;
  /** 解析视图（`resolved=1`）里经由的 GPITEM（`a_b`）；只有分组下的二级成员行带。 */
  via?: string | null;
  /** 二级成员：属主不是这个分组。只有解析视图的二级成员行带。 */
  secondary?: boolean;
  /** SCOSEL 规则组求值出的成员；gen-model 支持规则组之前恒为 `false`。 */
  rule?: boolean;
  op?: unknown;
  mod_cnt?: number | null;
  children_updated?: unknown;
  /**
   * gen-model 的 `EleTreeNode.status_code` 是 `Option<String>`
   * （`vendor/old-aios-core/src/pdms_types.rs`），不是数字。
   */
  status_code?: string | null;
};

export type TreeRootsResponse = {
  source: string;
  project: string;
  mdb: string;
  nodes: EleTreeNodeDto[];
};

/** `/tree/children` 回的是哪种视图；老服务端不回这一格，按 `stored` 处理。 */
export type TreeView = 'stored' | 'resolved';

export type TreeChildrenResponse = {
  source: string;
  /** `a/b` */
  parent: string;
  /**
   * `resolved`：服务端认了 `resolved=1`，分组（GPWL / GPSET）下的 GPITEM 已换成 GPREF 指向的元素，
   * 非分组父节点与存储视图逐行相同。见 {@link isResolvedTreeView}。
   */
  view?: TreeView;
  nodes: EleTreeNodeDto[];
  /** 解析不出的 GPITEM 槽；只在解析视图且有坏槽时出现。 */
  unresolved?: TreeUnresolvedSlot[];
};

export type TreeUnresolvedSlot = {
  /** GPITEM（`a_b`） */
  via: string;
  /** GPREF 原值（`a_b`）；GPITEM 没有 GPREF 时为 `null` */
  target: string | null;
  reason: 'gpref_missing' | 'db_not_in_mdb' | 'target_missing' | (string & {});
};

export type TreeAncestorsResponse = {
  source: string;
  /** 自己在前、向上到库顶；`a_b` */
  refnos: string[];
  /** 主链上各级被哪些分组经 GPITEM 收录；老服务端或分组反查不可用时缺省（缺省不等于「不在任何分组里」）。 */
  secondary_parents?: TreeSecondaryParent[];
};

export type TreeSecondaryParent = {
  /** 主链上被收录的那一级（`a_b`） */
  member: string;
  /** 收录它的分组（`a_b`） */
  group: string;
  group_noun: string;
  /** 分组的 `NAME`；无名为 null，老服务端不给这一格 */
  group_name?: string | null;
  /** 经由的 GPITEM（`a_b`） */
  via: string;
};

export type SearchItem = {
  name: string;
  /** `a/b` */
  refno: string;
  dbnum: number;
  /** 读不出来是空串，不是 null */
  noun: string;
};

export type SearchResponse = {
  source: string;
  epoch: number;
  session_vector: SessionVectorEntry[];
  items: SearchItem[];
  total: number;
  truncated: boolean;
  next_cursor: number | null;
};

export type ElementAttribute = {
  value?: unknown;
  origin?: string;
  name: string;
  value_type: string;
  display: string;
  is_unset: boolean;
  editable: boolean;
  is_uda: boolean;
};

export type ElementAttributesResponse = {
  db_type?: string;
  refno?: string;
  noun?: string;
  dbnum?: number;
  sesno?: number;
  source: string;
  complete: boolean;
  attributes: ElementAttribute[];
  diagnostics?: { undecoded?: string[]; [key: string]: unknown } | null;
};

export type ModelGenerateStatus = 'Generated' | 'AlreadyAvailable' | 'NoRenderableGeometry';

/**
 * 分组回执里解析不出的成员槽：`/model/generate`、`/model/records` 与 `/tree/children?resolved=1` 的 `unresolved[]` 同形状
 * （gen-model 的 `unresolved_slots_json` 一个 helper 出三处）。`via` / `target` 都是下划线形 `a_b`。
 *
 * ⚠️ 规则族（`scosel_*`）与空分组（`group_empty`）槽**没有经由的 GPITEM**，后端把 `via` 填成**分组自己的 refno**
 * （`/ACCEPT-GROUP` 的 `via` 就是 `2013286764_3`）。所以只能拿 `reason` 分流文案，**不能**用 `via` 做成员级渲染。
 */
export type ModelUnresolvedSlot = {
  /** 槽的归属 refno（`a_b`）；规则族与空分组槽是分组自己 */
  via: string;
  /** GPREF 原值（`a_b`）；GPITEM 没写引用时为 `null` */
  target: string | null;
  /** `UnresolvedReason::as_str()` 的取值域，见 gen-model `group_membership.rs` */
  reason:
    | 'gpref_missing'
    | 'db_not_in_mdb'
    | 'target_missing'
    | 'scosel_eval_failed'
    | 'scosel_unsupported'
    | 'scosel_no_match'
    | 'group_empty'
    | (string & {});
};

/** 范围生成里失败的一根（gen-model 规范 §4.5「逐根生成、逐根记错」）：一根失败不中止整片，200 回执里点名。 */
export type ModelGenerateFailedRoot = {
  /** `a/b` */
  generation_root: string;
  error: string;
  /** `true`：根锁被占、初始化门、依赖库在入库一类——等一等用不带 `force` 的同一请求再发就能补上 */
  retryable?: boolean;
};

/** `POST /model/generate` 的回执（旧名 `/model/ensure`，gen-model ADR-086 D4；形状没变）。 */
export type ModelGenerateResponse = {
  status: ModelGenerateStatus | (string & {});
  /** `a/b` */
  generation_root?: string;
  /** 读透形态对容器节点解出的全部生成根（`a/b`）；空 / 缺省时用请求的 refno 自己（分组除外，见 `scope_kind`） */
  generation_roots?: string[];
  /** 与 `generation_roots` 逐项对应：这一根是按哪个会话生成的；此刻没有回执的记 `null`（gen-model ADR-099，分组回执没有这一格） */
  generation_root_sesnos?: (number | null)[];
  generation_root_count?: number;
  cached_root_count?: number;
  generated_root_count?: number;
  failed_root_count?: number;
  /** 范围内失败的根；全部失败时不走这里，整次按首错报错 */
  failed_roots?: ModelGenerateFailedRoot[];
  /** 请求的是分组（GPWL / GPSET）时为 `group`：`generation_roots` 是解析成员的生成根，空表即空组，不得回退为请求的 refno。 */
  scope_kind?: 'group' | (string & {});
  /** 分组里解析不出的 GPITEM 槽数；只在 `scope_kind: 'group'` 时有。空表时与 `unresolved` 一致。 */
  unresolved_count?: number;
  /**
   * 分组里解析不出的槽明细（M4）。空表时**整个键省略**（开关关 / 旧后端都没有这一格）。
   * 它与 `unresolved_count` 同源：键在时 `unresolved_count === unresolved.length`。
   */
  unresolved?: ModelUnresolvedSlot[];
  model_available?: boolean;
  model_instance_count?: number;
  generated_instance_count?: number;
  snapshot_epoch?: number;
  publication_status?: unknown;
  [key: string]: unknown;
};

/** bevy `Transform` 的 JSON 形状 */
export type V1Transform = {
  translation: [number, number, number];
  rotation: [number, number, number, number];
  scale: [number, number, number];
};

/** parry `Aabb` 的 JSON 形状 */
export type V1Aabb = {
  mins: [number, number, number];
  maxs: [number, number, number];
};

export type GeomInst = {
  geo_hash: string;
  transform: V1Transform;
  is_tubi: boolean;
  is_invalid_tubi: boolean;
};

/**
 * 隐式管身记录的直段身份（spec §4.5.2「`tube`」，方案 B T2）：与房间层级树 `tubes=1` 的直段 `(BRAN = refno, from, to, ordinal)`
 * 是同一个四元组——前端拿它把树里的直段行对上场景里的直管对象（逐段眼睛，T4）。老服务端没有这一格。
 */
export type GeomInstTube = {
  /** 同 `(from, to)` 内的序号，常为 0 */
  ordinal: number;
  /** 离开侧管件，`a_b` */
  from: string;
  /** 到达侧管件，`a_b` */
  to: string;
};

/** 一个构件下的一组几何实例（`model/records` 的 item）。`owner` 填的是生成根，不是直接属主。 */
export type GeomInstQuery = {
  /** `a_b` */
  refno: string;
  old_refno: string | null;
  /** `a_b`，生成根 */
  owner: string;
  world_aabb: V1Aabb | null;
  world_trans: V1Transform;
  insts: GeomInst[];
  has_neg: boolean;
  generic: string;
  pts: unknown;
  date: unknown;
  /** 隐式管身（`generic = TUBI`）才有；构件记录没有这一格（键不出现） */
  tube?: GeomInstTube;
};

export type ModelRecordsResponse = {
  source: 'model-memory' | 'model-database' | (string & {});
  items: GeomInstQuery[];
  total: number;
  truncated: boolean;
  next_cursor: number | null;
  snapshot_epoch?: number;
  session_vector?: SessionVectorEntry[];
  /** 单根请求回显（`a/b`） */
  generation_root?: string;
  /** 批量请求回显（`a/b`，请求顺序）；spec §4.5.2 */
  generation_roots?: string[];
  /** 批量请求：整批逐根总数（每页都带），`total: 0` 的根显式在列 */
  roots?: { generation_root: string; total: number }[];
  /** 单根请求的是分组（GPWL / GPSET）：服务端按解析成员展开后回答（D4-a）；`source` 各库不一致时为 `mixed`，空组为 `none` */
  expanded_from_group?: boolean;
  /** 分组展开出的成员（`a/b`，成员顺序） */
  scope_refnos?: string[];
  /** 分组里解析不出的 GPITEM 槽数；空表时与 `unresolved` 一致。 */
  unresolved_count?: number;
  /**
   * 分组里解析不出的槽明细（M4）：与 `/model/generate` **逐字段同形状**（同一套原因码、同一套 `via`/`target` 形式、
   * 空表时整个键省略）。前端只用 generate 回执的那份定文案，这里保留同形状以便两个端点共用解析。
   */
  unresolved?: ModelUnresolvedSlot[];
};

export type DbnumRow = {
  dbnum: number;
  db_type?: string;
  file_name?: string;
  file_path?: string;
  /** 该库拥有的全部 Ref0（升序）；骨架没预热过的形态**整格不写**，不是空数组 */
  ref0s?: number[];
  /** 三档水位：文件最新会话 / 数据已应用 / 模型已生成（`applied/model/file`） */
  file_latest_sesno?: number;
  applied_sesno?: number;
  model_sesno?: number;
  /** 模型水位那个会话在 E3D 里的保存时刻（RFC3339）；模型水位没立过时是 `null` */
  model_sesno_time?: string | null;
  /** 数据水位立过（首次导入完成）；`false` = 未初始化 */
  initialized?: boolean;
  /** 服务端发现它但故意没排：等人工初始化（`/update/execute` 那条路不看这个格） */
  awaiting_manual_initialization?: boolean;
  blocked?: boolean;
  excluded?: boolean;
  /** 不在当前 MDB 声明范围（别的项目的库） */
  not_in_project?: boolean;
  /**
   * 这个库最近一次写库任务的标记（只在带身份参数的全量行上有）：`status` 是 `writing`（正在写，或上一次死在写库中途）
   * / `finished`。「这个库是不是正在被写」统一由 `judgeDbnumFreshness`（`@/composables/dbnumFreshness`）回答。
   */
  write_state?: { status?: string; intent?: string; start_sesno?: number; end_sesno?: number } | null;
  model_verdict?: string;
  model_verdict_reason?: string | null;
  /** 房间归属对齐：`current` = 该库房间边已对齐到常驻房间模型当前代 */
  room_alignment?: { generation?: string | null; resident_generation?: string | null; current?: boolean } | null;
  model_source?: string;
  /** `model_source = memory` 的原因；`database` 时是 `null` */
  model_source_reason?: string | null;
  [key: string]: unknown;
};

export type DbnumsResponse = {
  dbnums: DbnumRow[];
  warnings?: unknown[];
  data_face?: string;
  snapshot_epoch?: number;
};

export type HealthInitialization = {
  status?: string;
  epoch_id?: number;
  current_phase?: string | null;
  data_ready?: boolean;
  model_ready?: boolean;
  model_phase_open?: boolean;
  [key: string]: unknown;
};

export type GenModelV1Capabilities = {
  branch_structure_clearance?: boolean;
  dbnum_model_ensure?: boolean;
  dbnum_model_ready_roots?: boolean;
  /** 独立 3D 线框端点 `POST /api/v1/model/lines` 可用标志（2026-11-27 全链路线框计划）。缺席 = 老后端，自动跳过 */
  model_lines?: boolean;
  model_records_batch_max_roots?: number;
  mesh_formats?: string[];
  /** 网格打包取（`POST /api/v1/meshes/batch`，规范 §4.11.4）一次最多几个键。没有这一格的后端没有这条路由 */
  mesh_batch_max_keys?: number;
  /** 网格打包取一次响应的内容字节上限 */
  mesh_batch_max_bytes?: number;
  /**
   * 清几何（带 `force` 的 `model/generate`、带「一并删除网格文件」的清理）时不再带走别的范围共用的东西——
   * gen-model #142 修好的标志。没有这一格、或不是 `true` 的后端：先清后生成一片范围，会把别的构件、别的库共用的
   * `geo_relate` / `tubi_relate` 行（只写内存的库是共用的网格文件）一起删掉。前端走「先清后生成」之前据此决定
   * 要不要先让人确认（`nodeModelUpdate.decideNodeUpdate`）。
   */
  mesh_purge_keeps_shared?: boolean;
  /** 节点版本表纳入严格祖先位姿与 OWNER 变更传播（gen-model #323 / PR #342） */
  node_versions_ancestor_placement?: boolean;
  /** 节点版本表 `since_sesno` 走尾段快算与共享窗口差分/尾段缓存（gen-model #325 / PR #344） */
  node_versions_since_fastpath?: boolean;
  [key: string]: unknown;
};

export type GenModelV1SulDbHealth = {
  medium?: string;
  durable?: boolean;
  [key: string]: unknown;
};

export type HealthResponse = {
  status: string;
  project?: string;
  mdb?: string;
  namespace?: string;
  version?: string;
  started_at?: string;
  data_face?: string;
  sul_db?: GenModelV1SulDbHealth;
  capabilities?: GenModelV1Capabilities;
  delivery_unit_types?: string[];
  initialization?: HealthInitialization;
  static_assets?: boolean;
  /** 只报读数、不参与 health gate；`realtime_history` 是拖动浏览的并发上限来源（spec §4.15.4）。 */
  model_cache?: GenModelV1ModelCacheHealth;
  /** 数据库架构版本（顶层，handlers.rs::storage_version_health）。`null` = 启动核对未跑；缺省 = 旧后端，不支持一键重新部署。 */
  storage_version?: StorageVersionHealth | null;
  /** PBS 树重建（顶层，gen-model `fast_model/pbs_rebuild.rs::health`）。缺省 = 旧后端，没有 PBS 树。 */
  pbs?: PbsHealth;
  /** 模型树双数据源支持状态（direct / db）。 */
  tree_sources?: {
    direct?: boolean;
    db?: boolean;
    default?: string;
  };
  [key: string]: unknown;
};

/** `/health.storage_version.upgrade`：最近一次架构升级 / 重新部署的进度（`storage_upgrade:current`）。 */
export type StorageVersionUpgradeHealth = {
  /** `idle` = 没有记录；`running` / `done` / `failed` */
  state: 'idle' | 'running' | 'done' | 'failed' | (string & {});
  requested?: number[];
  done?: number;
  done_dbnums?: number[];
  failed?: { dbnum: number; reason: string }[];
  started_at?: string;
  finished_at?: string | null;
  full_scope?: boolean;
  [key: string]: unknown;
};

export type StorageVersionHealth = {
  expected?: number;
  stored?: number | null;
  caught_up?: boolean;
  upgrade_required?: boolean;
  upgrade?: StorageVersionUpgradeHealth;
  [key: string]: unknown;
};

/** PBS 重建的六段，按顺序；`done` 是走完。 */
export type PbsRebuildStage =
  | 'clear'
  | 'major-code'
  | 'fixed-node'
  | 'room-node'
  | 'room-major-node'
  | 'element-node'
  | 'done';

/** `pbs` / `pbs_owner` / `pdms_major` 三张表的行数；`null` = 没数到，不是 0。 */
export type PbsTableCounts = {
  pbs: number | null;
  edges: number | null;
  major: number | null;
};

/** 最近一次 PBS 重建的回执（`/health.pbs.reinit`，重启后从 `pbs_build:main` 读回）。 */
export type PbsRebuildReceipt = {
  status: 'running' | 'done' | 'failed' | (string & {});
  /** `api` = 部署面板触发；`startup` = 启动开关 `rebuild_ssc_tree` */
  trigger: string;
  stage: PbsRebuildStage;
  started_at: string;
  finished_at: string | null;
  /** 清理那一笔删掉多少；清理没提交是 `null` */
  cleared: PbsTableCounts | null;
  /** 最近一次数到的行数 */
  counts: PbsTableCounts | null;
  /** 每段做完记一笔：这一段新增多少行、用了多久 */
  stage_counts: { stage: PbsRebuildStage; added: PbsTableCounts; duration_ms: number }[];
  /** 不判失败但要让人看见的事（比如某段一行没写） */
  warnings: string[];
  failed_stage: PbsRebuildStage | null;
  error: string | null;
};

/** `/health.pbs`：`idle` = 从没跑过（`reinit` 为 `null`）；其余取最近一次的结局。 */
export type PbsHealth = {
  status: 'idle' | 'running' | 'done' | 'failed' | (string & {});
  reinit: PbsRebuildReceipt | null;
};

/** `/health.model_cache`（spec §4.15.4）：历史快照与实时历史各自一份读数，互不影响。 */
export type GenModelV1ModelCacheHealth = {
  realtime_history?: GenModelV1RealtimeHistoryHealth;
  [key: string]: unknown;
};

export type GenModelV1RealtimeHistoryHealth = {
  /** 只数当前指纹下的条目 */
  cache_entries?: number;
  cache_capacity?: number;
  hits_total?: number;
  misses_total?: number;
  /** `limit − available_permits()`：真正还在占 CPU 的计算数 */
  in_flight?: number;
  /** 并发闸上限（`model_history_concurrency`），拖动浏览的预取上限取它 */
  concurrency_limit?: number;
  input_cache?: { entries?: number; capacity?: number };
  timeout_secs?: number;
  [key: string]: unknown;
};

// ---------------------------------------------------------------------------
// 端点
// ---------------------------------------------------------------------------

export function genModelV1Health(options?: GenModelV1RequestOptions): Promise<HealthResponse> {
  return genModelV1Fetch<HealthResponse>('/api/v1/health', { ...options, timeoutMs: options?.timeoutMs ?? 10_000 });
}

export type TreeDataSourceParam = 'direct' | 'db';

export type GenModelV1TreeRootsOptions = GenModelV1RequestOptions & {
  /** 只列这些类型的 WORLD 直接成员（逗号分隔，服务端缺省 `SITE`）；`GPWL` 是分组入口，老服务端不认、回 400。 */
  nouns?: string;
  /** 模型树数据源：缺省或 `'direct'` 不传参数（保持向后兼容），`'db'` 时附加 `source=db`。 */
  source?: TreeDataSourceParam;
};

export function genModelV1TreeRoots(options?: GenModelV1TreeRootsOptions): Promise<TreeRootsResponse> {
  const { nouns, source, ...requestOptions }: GenModelV1TreeRootsOptions = options ?? {};
  const query: Record<string, string | number | undefined> = {};
  if (nouns) query.nouns = nouns;
  if (source === 'db') query.source = 'db';
  return genModelV1Fetch<TreeRootsResponse>(
    '/api/v1/tree/roots',
    Object.keys(query).length > 0 ? { ...requestOptions, query } : requestOptions,
  );
}

export type TreeNounCount = { noun: string; count: number };

export type TreeNounsResponse = {
  project: string;
  mdb: string;
  nouns: TreeNounCount[];
};

/** `GET /api/v1/tree/nouns`：当前 MDB 设计库里出现过的全部 noun 与元素数（按名升序）。 */
export function genModelV1TreeNouns(options?: GenModelV1RequestOptions): Promise<TreeNounsResponse> {
  return genModelV1Fetch<TreeNounsResponse>('/api/v1/tree/nouns', options);
}

export type GenModelV1TreeChildrenOptions = GenModelV1RequestOptions & {
  /** 要解析视图（`resolved=1`）：分组节点的 GPITEM 换成真实成员；非分组节点后端原样直通。 */
  resolved?: boolean;
  source?: TreeDataSourceParam;
};

export function genModelV1TreeChildren(refno: string, options?: GenModelV1TreeChildrenOptions): Promise<TreeChildrenResponse> {
  const { resolved, source, ...requestOptions }: GenModelV1TreeChildrenOptions = options ?? {};
  const query: Record<string, string | number | undefined> = { refno: toV1Refno(refno) };
  if (resolved) query.resolved = '1';
  if (source === 'db') query.source = 'db';
  return genModelV1Fetch<TreeChildrenResponse>('/api/v1/tree/children', {
    ...requestOptions,
    query,
  });
}

/** 服务端真的回了解析视图；老服务端忽略 `resolved`、不回 `view`，按存储视图处理。 */
export function isResolvedTreeView(response: Pick<TreeChildrenResponse, 'view'>): boolean {
  return response.view === 'resolved';
}

export type GenModelV1TreeAncestorsOptions = GenModelV1RequestOptions & {
  source?: TreeDataSourceParam;
};

export function genModelV1TreeAncestors(refno: string, options?: GenModelV1TreeAncestorsOptions): Promise<TreeAncestorsResponse> {
  const { source, ...requestOptions }: GenModelV1TreeAncestorsOptions = options ?? {};
  const query: Record<string, string | number | undefined> = { refno: toV1Refno(refno) };
  if (source === 'db') query.source = 'db';
  return genModelV1Fetch<TreeAncestorsResponse>('/api/v1/tree/ancestors', {
    ...requestOptions,
    query,
  });
}

export type GenModelV1SearchRequest = {
  query: string;
  /** 服务端夹在 1..=500，默认 100 */
  limit?: number;
  cursor?: number;
  source?: TreeDataSourceParam;
};

export function genModelV1Search(req: GenModelV1SearchRequest, options?: GenModelV1RequestOptions): Promise<SearchResponse> {
  const query: Record<string, string | number | undefined> = {
    query: req.query,
    limit: req.limit,
    cursor: req.cursor,
  };
  if (req.source === 'db') query.source = 'db';
  return genModelV1Fetch<SearchResponse>('/api/v1/search', {
    ...options,
    query,
  });
}

export function genModelV1ElementAttributes(
  refno: string,
  options?: GenModelV1RequestOptions,
): Promise<ElementAttributesResponse> {
  return genModelV1Fetch<ElementAttributesResponse>('/api/v1/element/attributes', {
    ...options,
    method: 'POST',
    body: { refno: toV1Refno(refno) },
  });
}

export type ModelBoundsResponse = {
  refno: string;
  scope: 'subtree';
  min_mm: [number, number, number];
  max_mm: [number, number, number];
  model_count: number;
  source: string;
  stale: boolean | null;
  publication_status: string;
  /** Per-record source sessions; does not prove a complete generation/publish receipt. */
  record_source_sessions?: { dbnum: number; sesno: number }[];
};

/** Current generated model bounds, including tubes; does not define the business envelope. */
export async function genModelV1ModelBounds(refno: string, options?: GenModelV1RequestOptions): Promise<ModelBoundsResponse> {
  const response = await genModelV1Fetch<{ tool: string; result: ModelBoundsResponse }>('/api/v1/query', {
    ...options, method: 'POST', body: { tool: 'model.spatial.bounds', arguments: { refno: toV1Refno(refno), scope: 'subtree' } },
  });
  if (response.tool !== 'model.spatial.bounds') throw new Error('模型边界响应类型不匹配');
  return response.result;
}

/** `element/ptset` 里的一个 P 点：构件局部系，mm，`dir` 已归一化（spec §4.11.1）。 */
export type ElementPtsetPoint = {
  number: number;
  /** `PTAX` / `PTCA` / `PTMI` */
  noun: string;
  pt: [number, number, number];
  dir: [number, number, number];
  /** `PBOR`，求不出为 null */
  bore: number | null;
};

export type ElementPtsetUnresolved = {
  number: number;
  reason: string;
};

/** 一个构件的目录 P 点集（`element/ptset` 的顶层字段，也是 `members[]` 每一项的形状）。 */
export type ElementPtsetItem = {
  /** `a/b` */
  refno: string;
  dbnum: number;
  noun: string;
  name: string | null;
  /** 没有 `SPRE` 链 / 目录件没有 `PTRE` 时为 null——「这个构件没有 P 点」，不是错 */
  catalogue: { component: string; point_set: string | null } | null;
  /** 局部 → 世界，列主序 16 个数（THREE `Matrix4.fromArray` 布局，平移在 12–14），mm */
  world_transform: number[];
  unit: 'mm' | (string & {});
  /** `PTSE` 成员原序 */
  points: ElementPtsetPoint[];
  unresolved: ElementPtsetUnresolved[];
};

/**
 * 读取版本令牌（gen-model #62，与 MBD v2 `meta.source_version` 同口径）：本次读所钉的会话与读过的全部库。
 * 前端只拿 `dbnum:sesno` 当语义点缓存的失效键；老构建没有这一格。
 */
export type ElementSourceVersion = {
  dbnum: number;
  sesno: number;
  databases?: { dbnum: number; sesno: number; db_type: string }[];
};

/** 隐式管身（`TUBI`）的一个端点，世界系 mm（gen-model #62）。 */
export type ElementTubiEndpoint = {
  /** `TUBI:<instance_refno>:ARRIVE|LEAVE`，拓扑不变时跨会话稳定 */
  point_id: string;
  end: 'arrive' | 'leave';
  /** 管身 refno `A~B`（两端站名） */
  instance_refno: string;
  /** 所属 BRAN，`a_b` */
  owner_refno: string;
  order: number;
  position: [number, number, number];
  /** 朝外单位方向：`arrive` 指向上游，`leave` 指向下游 */
  direction: [number, number, number];
  outside_diameter_mm: number | null;
};

export type ElementTubiEndpoints = {
  branch_refno: string | null;
  endpoints: ElementTubiEndpoint[];
  /** 坐标 / 方向缺失或非有限的端点：不填零，只说明 */
  unresolved: { instance_refno: string; end: 'arrive' | 'leave'; reason: string }[];
  reason?: string;
};

export type ElementPtsetResponse = ElementPtsetItem & {
  source: 'e3d-model' | (string & {});
  /** 仅 `include_members=true` 时出现：直属成员逐个一条 */
  members?: ElementPtsetItem[];
  source_version?: ElementSourceVersion | null;
  /** 仅 `include_tubi_endpoints=true` 时出现 */
  tubi_endpoints?: ElementTubiEndpoints;
};

export type GenModelV1ElementPtsetRequest = {
  refno: string;
  /** 一并解直属成员的点集（BRAN / EQUI 这类容器自身没有 P 点，测量悬停显示的是成员的点） */
  includeMembers?: boolean;
  /** 一并给隐式管身端点（BRAN → 全部管身；BRAN 直属成员 → 与它相接的管身） */
  includeTubiEndpoints?: boolean;
};

/** `POST /api/v1/element/ptset`：直读 dabacon 的目录 P 点集（E3D PTSET），测量捕捉的 P-Point 来源。 */
export function genModelV1ElementPtset(
  req: GenModelV1ElementPtsetRequest,
  options?: GenModelV1RequestOptions,
): Promise<ElementPtsetResponse> {
  return genModelV1Fetch<ElementPtsetResponse>('/api/v1/element/ptset', {
    ...options,
    method: 'POST',
    body: {
      refno: toV1Refno(req.refno),
      ...(req.includeMembers ? { include_members: true } : {}),
      ...(req.includeTubiEndpoints ? { include_tubi_endpoints: true } : {}),
    },
  });
}

/** `element/plines` 里的一条 p-line：世界系，mm（spec §4.11.2）。 */
export type ElementPlineItem = {
  /** `PKEY`，大写（`NA` / `TOS` / `BOS` …） */
  key: string;
  /** 在截面平面里、`JUSL` 对齐与 `LMIRR` 镜像之后的位置；`JUSL` 那条线恒为 `[0, 0]` */
  offset: [number, number];
  /** E3D `PLSTART pline`：p-line 在 `POSS` 截面平面上的点 */
  start: [number, number, number];
  /** E3D `PLEND pline`：p-line 在 `POSE` 截面平面上的点 */
  end: [number, number, number];
  /** `unit(end − start)` */
  dir: [number, number, number];
  length: number;
  /** E3D `PLSTCUT / PLENCUT`：按 `DRNS / DRNE` 斜切后的端点；平头端面时缺省 */
  start_cut?: [number, number, number];
  end_cut?: [number, number, number];
};

/** Pick Settings「Significant Snap Points」的三档（E3D `EDGPLINE.fitting / joint / node`）。 */
export type ElementPlineSnapPointKind = 'fitting' | 'joint' | 'node';

/**
 * `element/plines` 里的一个 Significant Snap 分段点来源：SCTN 名下的 FITT / SJOI / SUBJ / SNOD
 * （E3D `EDGPLINE.snapLine` 的 `COLLECT ALL (FITT | SJOI SUBJ | SNOD) FOR sctn`）。世界系，mm。
 */
export type ElementPlineSnapPoint = {
  /** `a/b` */
  refno: string;
  /** `FITT` / `SJOI` / `SUBJ` / `SNOD` */
  noun: string;
  kind: ElementPlineSnapPointKind | (string & {});
  /** 沿轴离 `POSS` 的距离（mm）；SJOI / SUBJ 取属主链上最近 SNOD 的 */
  zdis: number;
  /** SNOD / SJOI / SUBJ：对齐线上 z = ZDIS 的点；FITT：目录标架原点。前端按 E3D `LINE.near` 投到各 p-line 上 */
  position: [number, number, number];
};

/** `POST /api/v1/element/plines` 的响应：SCTN / GENSEC 的目录 p-line 线（E3D `EDGPLINE.line`）。 */
/** GENSEC SPINE 路径的拐点（世界系 mm，#77）。 */
export type ElementSpineVertex = {
  /** `SPINE:<a_b>:V<order>` */
  point_id: string;
  order: number;
  position: [number, number, number];
};

/** GENSEC SPINE 路径的一段弧（世界系 mm）：从 `rim` 绕 `normal` 右手转 `sweep_deg` 到 `end`。 */
export type ElementSpineArc = {
  /** `SPINE:<a_b>:A<order>` */
  point_id: string;
  order: number;
  center: [number, number, number];
  rim: [number, number, number];
  end: [number, number, number];
  normal: [number, number, number];
  radius: number;
  sweep_deg: number;
};

export type ElementSpineSemantics = {
  vertices: ElementSpineVertex[];
  arcs: ElementSpineArc[];
  notes: string[];
};

export type ElementPlinesResponse = {
  source: 'e3d-model' | (string & {});
  /** `a/b` */
  refno: string;
  dbnum: number;
  noun: string;
  name: string | null;
  unit: 'mm' | (string & {});
  /** 实际用到的对齐线名（`JUSL`，缺省 `NA`）；没走到截面时为 null */
  justification_line: string | null;
  /** `PSTR` 成员原序 */
  plines: ElementPlineItem[];
  /** SCTN 名下的 FITT / SJOI / SUBJ / SNOD，按 `zdis` 升序；GENSEC 与没有 p-line 时为空（老构建没有这一格） */
  snap_points?: ElementPlineSnapPoint[];
  /** `plines` 为空时的原因（不是 SCTN / GENSEC、无 SPRE、链断、无 PSTR、GENSEC 含弧）——E3D 同样没有 p-line 可拾 */
  reason?: string;
  notes: string[];
  source_version?: ElementSourceVersion | null;
  /** GENSEC 的 SPINE 拐点与弧（老构建 / 其它 noun 没有这一格）。含弧的 SPINE 没有 p-line，但照样有这两类语义点。 */
  spine?: ElementSpineSemantics;
};

export type GenModelV1ElementPlinesRequest = {
  refno: string;
};

/** `POST /api/v1/element/plines`：型材（SCTN / GENSEC）的 PLINE 线，测量拾取层 Pline 过滤器的来源。 */
export function genModelV1ElementPlines(
  req: GenModelV1ElementPlinesRequest,
  options?: GenModelV1RequestOptions,
): Promise<ElementPlinesResponse> {
  return genModelV1Fetch<ElementPlinesResponse>('/api/v1/element/plines', {
    ...options,
    method: 'POST',
    body: { refno: toV1Refno(req.refno) },
  });
}

export type GenModelV1GenerateRequest = {
  refno: string;
  /** 右键「重新生成模型」传 `true`：范围内已有的产物会被重算替换（spec §4.5）。 */
  force?: boolean;
};

/** 老服务端（< v0.1.38）没有 `/model/generate`：同一进程里只记一次「是旧版」，之后直接走旧名。 */
let legacyGenerateRouteNoted = false;

/** 诊断 / 单测用：忘掉「服务端是旧版」这件事。 */
export function resetLegacyGenerateRoute(): void {
  legacyGenerateRouteNoted = false;
}

/**
 * 「`/model/generate` 这条路由不存在」：axum 对缺失路由回**裸** 404 / 405（没有 `{code,message}` 信封，message 是兜出来的 `HTTP 404 …`）。
 * refno 不存在也是 404，但那是服务端信封里的 `not_found`，不算旧版。
 */
function isLegacyGenerateRouteMissing(error: unknown): boolean {
  if (!isGenModelV1ApiError(error) || error.path !== '/api/v1/model/generate') return false;
  if (error.status === 405 || error.status === 501) return true;
  return error.status === 404 && /^HTTP 404\b/.test(error.message);
}

/**
 * `POST /api/v1/model/generate`（gen-model ADR-086 D4；旧名 `/model/ensure`）：对节点范围内全部生成根生成最新模型，同步等待最多 120 s。
 * **只给右键「重新生成模型」用**（ADR 0069）——显示路径只查 `model/records`，不调这个。
 * 老服务端 404 `not_found` 时退回 `/model/ensure` 同一请求体，日志点名一次「模型服务是旧版」。
 */
export async function genModelV1ModelGenerate(req: GenModelV1GenerateRequest, options?: GenModelV1RequestOptions): Promise<ModelGenerateResponse> {
  const request = {
    ...options,
    timeoutMs: options?.timeoutMs ?? GENERATE_TIMEOUT_MS,
    method: 'POST' as const,
    body: req.force ? { refno: toV1Refno(req.refno), force: true } : { refno: toV1Refno(req.refno) },
  };
  if (!legacyGenerateRouteNoted) {
    try {
      return await genModelV1Fetch<ModelGenerateResponse>('/api/v1/model/generate', request);
    } catch (error) {
      if (!isLegacyGenerateRouteMissing(error)) throw error;
      legacyGenerateRouteNoted = true;
      console.warn('[gen-model-v1] 模型服务是旧版：没有 /api/v1/model/generate，本次及之后退回 /api/v1/model/ensure（请升级到 ≥ v0.1.38）');
    }
  }
  return genModelV1Fetch<ModelGenerateResponse>('/api/v1/model/ensure', request);
}

/** spec §4.5.2：一次 `model/records` 最多打包几根（与服务端 `MAX_MODEL_RECORDS_ROOTS` 同值；多给 400）。 */
export const MAX_MODEL_RECORDS_ROOTS = 64;

/**
 * `model/records` 的客户端超时。服务端逐根取记录的长尾实测 0.5 s–4 min（母计划 §8.9），一批最多 64 根还要再长；
 * 缺省 30 s 会把慢根 / 大批误判成网络错误再逐根重打一遍。调用方仍可用 `signal` 提前取消。
 */
export const RECORDS_TIMEOUT_MS = 300_000;

/**
 * `model/records` 的请求。字段名随服务端仍叫 `generation_root(s)`，但语义自 gen-model ADR-086 起是**祖先**：给任何一个节点
 * （SITE / ZONE / BRAN，或 BRAN 下的一个 VALV），服务端回它子树里已生成的全部实例，`owner` 是各实例所属的生成根；没生成过是 200 空、不是 409。
 * 显示路径只用它（ADR 0069）。
 */
export type GenModelV1RecordsRequest = {
  /** 单个祖先（`a_b` / `a/b`）；与 `generationRoots` 必须且只能给一个 */
  generationRoot?: string;
  /**
   * 多祖先批量（spec §4.5.2，2026-09-09）：`1..=MAX_MODEL_RECORDS_ROOTS` 个、同库、不重复。响应 `items` **平铺**（按 `owner`
   * 分组即是按生成根）、`cursor` 跨根连续、`limit` 仍是总条数；回显 `generation_roots` 并多一格 `roots[]`（逐根总数）。
   * 旧服务端（如 0.1.21）不认识这个字段：JSON 反序列化就被拒（422，非信封），调用方据此退回逐个（`modelRecords.ts`）。
   */
  generationRoots?: string[];
  /** 服务端夹在 1..=5000，默认 1000；批量时仍是这一页的总条数 */
  limit?: number;
  cursor?: number;
};

export async function genModelV1ModelRecords(req: GenModelV1RecordsRequest, options?: GenModelV1RequestOptions): Promise<ModelRecordsResponse> {
  const path = '/api/v1/model/records';
  const single = typeof req.generationRoot === 'string' && req.generationRoot.trim() !== '';
  const batch = Array.isArray(req.generationRoots);
  if (single === batch) {
    throw new GenModelV1ApiError({
      code: 'bad_request',
      status: 400,
      path,
      message: 'model/records 的 generationRoot 与 generationRoots 必须且只能给一个',
    });
  }
  let body: Record<string, unknown>;
  if (batch) {
    const roots = req.generationRoots!;
    if (roots.length < 1 || roots.length > MAX_MODEL_RECORDS_ROOTS) {
      throw new GenModelV1ApiError({
        code: 'bad_request',
        status: 400,
        path,
        message: `model/records 一批只能 1..=${MAX_MODEL_RECORDS_ROOTS} 根，给了 ${roots.length}`,
      });
    }
    body = { generation_roots: roots.map(toV1Refno), limit: req.limit, cursor: req.cursor };
  } else {
    body = { generation_root: toV1Refno(req.generationRoot!), limit: req.limit, cursor: req.cursor };
  }
  return genModelV1Fetch<ModelRecordsResponse>(path, {
    ...options,
    timeoutMs: options?.timeoutMs ?? RECORDS_TIMEOUT_MS,
    method: 'POST',
    body,
  });
}

// ---------------------------------------------------------------------------
// 独立 3D 线框查询（POST /api/v1/model/lines，2026-11-27 全链路线框计划）
// ---------------------------------------------------------------------------

export type ModelLineKind = 'grid' | 'drafting_aid' | 'terrain' | 'node' | 'centreline';

export const MODEL_LINE_KINDS: readonly ModelLineKind[] = [
  'grid',
  'drafting_aid',
  'terrain',
  'node',
  'centreline',
] as const;

export const MODEL_LINE_KIND_LABELS: Record<ModelLineKind, string> = {
  grid: '轴网',
  drafting_aid: '辅助线',
  terrain: '等高线',
  node: '节点',
  centreline: '中心线',
};

export const MODEL_LINE_KIND_COLORS: Record<ModelLineKind, number> = {
  grid: 0x66ccff,
  drafting_aid: 0xffb84d,
  terrain: 0x66d98c,
  node: 0xff66b2,
  centreline: 0xffd700,
};

export type LineKindVisibility = Record<ModelLineKind, boolean>;

export function createDefaultLineKindVisibility(): LineKindVisibility {
  return {
    grid: true,
    drafting_aid: true,
    terrain: true,
    node: false,
    centreline: false,
  };
}

export type GenModelV1LinesRequest = {
  /** 单个祖先（`a_b` / `a/b`）；与 `generationRoots` 必须且只能给一个 */
  generationRoot?: string;
  /** 批量祖先（1..=64，与 `generationRoot` 互斥） */
  generationRoots?: string[];
  /** 可选线框语义分类过滤 */
  kinds?: ModelLineKind[];
  /** JSON 模式下是否带端点坐标（缺省 true） */
  includePoints?: boolean;
};

export type ModelLineJsonItem = {
  record_id: string;
  root: string;
  source_refno: string;
  dbnum: number;
  source_sesno: number;
  noun: string;
  name?: string;
  kind: ModelLineKind;
  line_id: string;
  entry_count: number;
  segment_count: number;
  world_bounds: [[number, number, number], [number, number, number]];
  points?: number[];
};

export type ModelLinesJsonResponse = {
  source: string;
  dbnum?: number | null;
  generation_root?: string;
  generation_roots?: string[];
  roots?: { generation_root: string; entries: number; segments: number }[];
  total_entries: number;
  total_segments: number;
  items: ModelLineJsonItem[];
};

function buildModelLinesPayload(
  req: GenModelV1LinesRequest,
  format: 'json' | 'bin',
): Record<string, unknown> {
  const path = '/api/v1/model/lines';
  const single = typeof req.generationRoot === 'string' && req.generationRoot.trim() !== '';
  const batch = Array.isArray(req.generationRoots);
  if (single === batch) {
    throw new GenModelV1ApiError({
      code: 'bad_request',
      status: 400,
      path,
      message: 'model/lines 的 generationRoot 与 generationRoots 必须且只能给一个',
    });
  }
  const body: Record<string, unknown> = { format };
  if (batch) {
    const roots = req.generationRoots!;
    if (roots.length < 1 || roots.length > MAX_MODEL_RECORDS_ROOTS) {
      throw new GenModelV1ApiError({
        code: 'bad_request',
        status: 400,
        path,
        message: `model/lines 一批只能 1..=${MAX_MODEL_RECORDS_ROOTS} 根，给了 ${roots.length}`,
      });
    }
    body.generation_roots = roots.map(toV1Refno);
  } else {
    body.generation_root = toV1Refno(req.generationRoot!);
  }
  if (req.kinds && req.kinds.length > 0) {
    body.kinds = req.kinds;
  }
  if (format === 'json' && req.includePoints !== undefined) {
    body.include_points = req.includePoints;
  }
  return body;
}

/** `POST /api/v1/model/lines`（JSON 模式，便于诊断与单测）。 */
export function genModelV1ModelLinesJson(
  req: GenModelV1LinesRequest,
  options?: GenModelV1RequestOptions,
): Promise<ModelLinesJsonResponse> {
  const body = buildModelLinesPayload(req, 'json');
  return genModelV1Fetch<ModelLinesJsonResponse>('/api/v1/model/lines', {
    ...options,
    timeoutMs: options?.timeoutMs ?? RECORDS_TIMEOUT_MS,
    method: 'POST',
    body,
  });
}

/** `POST /api/v1/model/lines`（8 字节对齐 `PML1` 二进制流，零拷贝直建 `Float32Array`）。 */
export async function genModelV1ModelLinesBinary(
  req: GenModelV1LinesRequest,
  options?: GenModelV1RequestOptions,
): Promise<ArrayBuffer> {
  const path = '/api/v1/model/lines';
  const body = buildModelLinesPayload(req, 'bin');
  const base = options?.baseUrl ?? buildGenModelV1Url('');
  const identity = identityEntries(options?.identity);
  const url = joinUrl(base, path);
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new GenModelV1ApiError({
      code: 'network',
      status: 0,
      path,
      message: 'fetch 不可用（非浏览器环境且未注入 fetchImpl）',
    });
  }

  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? RECORDS_TIMEOUT_MS;
  let abortSource: GenModelV1AbortSource = null;
  const timer = setTimeout(() => {
    if (controller.signal.aborted) return;
    abortSource = 'timeout';
    controller.abort(new Error(`gen-model 请求超时 ${timeoutMs} ms: ${path}`));
  }, timeoutMs);
  const onOuterAbort = () => {
    if (controller.signal.aborted) return;
    abortSource = 'caller';
    controller.abort(options?.signal?.reason);
  };
  if (options?.signal) {
    if (options.signal.aborted) onOuterAbort();
    else options.signal.addEventListener('abort', onOuterAbort, { once: true });
  }

  let resp: Response;
  try {
    resp = await fetchImpl(url, {
      method: 'POST',
      headers: {
        Accept: 'application/octet-stream',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ...identity, ...body }),
      signal: controller.signal,
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      let json: unknown;
      try {
        json = text ? JSON.parse(text) : undefined;
      } catch {
        json = undefined;
      }
      const env = readEnvelope(json);
      const code: GenModelV1ErrorCode =
        typeof env?.code === 'string' && env.code.length > 0
          ? env.code
          : resp.status === 405
            ? 'method_not_allowed'
            : statusFallbackCode(resp.status);
      const message =
        typeof env?.message === 'string' && env.message.length > 0
          ? env.message
          : (text || `HTTP ${resp.status} ${path}`);
      throw new GenModelV1ApiError({
        code,
        status: resp.status,
        path,
        message,
        detail: env?.detail,
      });
    }
    return await resp.arrayBuffer();
  } catch (error) {
    if (error instanceof GenModelV1ApiError) throw error;
    const cancelledByCaller = abortSource === 'caller';
    throw new GenModelV1ApiError({
      code: cancelledByCaller ? 'cancelled' : 'network',
      status: 0,
      path,
      message: `gen-model 请求失败 POST ${url}: ${error instanceof Error ? error.message : String(error)}`,
      cause: error,
      abortSource,
    });
  } finally {
    clearTimeout(timer);
    options?.signal?.removeEventListener('abort', onOuterAbort);
  }
}

export function genModelV1Dbnums(options?: GenModelV1RequestOptions): Promise<DbnumsResponse> {
  return genModelV1Fetch<DbnumsResponse>('/api/v1/dbnums', options);
}

// ---------------------------------------------------------------------------
// 整库入口（读透 / kv-mem 形态，spec §4.5.3；收口计划 §17）
// ---------------------------------------------------------------------------

/** `POST /api/v1/dbnums/{dbnum}/model/ensure`（整库生成）的 202 回执。`durable` 恒 false：投影活不过服务端进程重启。 */
export type DbnumModelGenerateResponse = {
  task_id: string;
  dbnum: number;
  /** 服务端真枚举出来的根数，不是估计——进度条的分母 */
  expected_roots: number;
  already_ready?: number;
  source_sesno?: number;
  state: string;
  model_source?: string;
  model_source_reason?: string | null;
  durable?: boolean;
  [key: string]: unknown;
};

/**
 * 整库生成：服务端解出该库全部生成根并投进进程内投影，202 先回、后台跑（spec §4.5.3；服务端路径仍叫 `model/ensure`，ADR-086 D4 只改了单节点那条）。
 * **不在任何显示路径上**（ADR 0069）：整库显示只按 SITE 查 `model/records`；这一发留给显式的「重新生成模型（整库）」动作，本轮没有 UI 调它。
 *
 * 客户端超时按 `GENERATE_TIMEOUT_MS` 给：202 之前服务端要**同步**把根枚举完（大库几秒到几十秒），
 * 30 s 缺省会把它误判成网络错误。旧构建没有这条路由（404 `not_found`）、`database` 形态的库回 409 `conflict`。
 */
export function genModelV1DbnumModelGenerate(
  dbnum: number,
  options?: GenModelV1RequestOptions,
): Promise<DbnumModelGenerateResponse> {
  return genModelV1Fetch<DbnumModelGenerateResponse>(`/api/v1/dbnums/${dbnum}/model/ensure`, {
    ...options,
    timeoutMs: options?.timeoutMs ?? GENERATE_TIMEOUT_MS,
    method: 'POST',
    body: {},
  });
}

export type DbnumModelRootsResponse = {
  source: string;
  task_id?: string | null;
  dbnum: number;
  source_sesno?: number;
  /** 该库全部根数（`?ready=1` 时也是全部，不是回了几条） */
  total: number;
  /** 其中已就绪（投影里有回执、`records` 现在就读得到）的根数；旧 §4.5.3 构建没有这一格 */
  ready_total?: number;
  /** 服务端回显：这次是不是只回了就绪的根；旧构建没有这一格 */
  only_ready?: boolean;
  /**
   * `generation_root` 是 `a/b`（服务端口径），调用方自己 `fromV1Refno`。
   * `ready`：投影里有这根的回执（判据与整库任务的进度同一个）；旧构建的行没有这一格。
   */
  roots: { generation_root: string; noun?: string; name?: string; ready?: boolean }[];
};

export type GenModelV1DbnumModelRootsOptions = GenModelV1RequestOptions & {
  /** 只要就绪的根（`?ready=1`）——整库任务在飞时每拍问一次，新就绪的立刻去取 `records`（plan 2026-09-10 §12） */
  ready?: boolean;
  /** 整库任务刚返回的 id；有它时 roots、进度与 expected_roots 消费同一冻结集合 */
  taskId?: string;
};

/**
 * 该库的全部生成根（只读，不生成）。每行的 `ready` 说这根的 `records` 现在读得到；`ready: true` 只回就绪的那些。
 * 用途：整库生成任务的进度 / 对账。**显示路径与库状态圆点不许调它**（2026-11-10，方案 A1）：服务端要冻结源文件
 * 并枚举整库生成根（大库 15–40 s），而 `ready` 只是后端本进程投影的判据，后端重启后恒为假；
 * 「这个库有没有成套模型」读 `/dbnums` 那一行（`useModelGeneration.dbnumRowLacksModel`）。
 */
export function genModelV1DbnumModelRoots(
  dbnum: number,
  options?: GenModelV1DbnumModelRootsOptions,
): Promise<DbnumModelRootsResponse> {
  const { ready, taskId, ...request } = options ?? {};
  return genModelV1Fetch<DbnumModelRootsResponse>(`/api/v1/dbnums/${dbnum}/model/roots`, {
    ...request,
    ...((ready || taskId) ? { query: { ...(ready ? { ready: '1' } : {}), ...(taskId ? { task_id: taskId } : {}) } } : {}),
  });
}

export type TaskEntryDto = {
  task_id: string;
  kind: string;
  /** `queued | running | succeeded | partial | yielded | failed` */
  state: string;
  units_done?: number | null;
  total_units?: number | null;
  current_stage?: string | null;
  detail?: Record<string, unknown> | null;
  result?: Record<string, unknown> | null;
  [key: string]: unknown;
};

/**
 * `GET /api/v1/tasks/{id}`。
 *
 * §12（决策 d-195）下线的是「拿服务端任务反推别人改了什么」那一套：`GET /tasks` 列表轮询、WS `model_drain`
 * 订阅、与已加载根求交后重载。这里只查**本会话自己刚发起的那一个 `task_id`**，问的是「我按下的这一发完了没」，
 * 不列表、不订阅、不据此重载任何已加载的根。
 */
export function genModelV1TaskGet(taskId: string, options?: GenModelV1RequestOptions): Promise<TaskEntryDto> {
  return genModelV1Fetch<TaskEntryDto>(`/api/v1/tasks/${encodeURIComponent(taskId)}`, options);
}

/** `GET /api/v1/tasks/{id}/changes` 的一条（gen-model web-service-api §4.4.1）：一个元素一条，按 refno 升序。 */
export type TaskChangeItemDto = {
  /** `a/b` */
  refno: string;
  noun?: string;
  /** `added | modified | deleted` */
  op: string;
  attrs?: string[];
  /** 这个元素归到哪个生成根（`a/b`） */
  root_refno?: string | null;
  disposition?: string;
  [key: string]: unknown;
};

export type TaskChangesResponse = {
  task_id: string;
  dbnum: number;
  start_sesno: number;
  end_sesno: number;
  total: number;
  /** 服务端清单封顶 5000 条，超出为 true（`total` 仍是全数） */
  truncated: boolean;
  next_cursor: string | number | null;
  items: TaskChangeItemDto[];
};

/**
 * 一批的元素级变化清单。只有数据窗口落地了的批次有；任务在、清单没有也是 404。
 * 轻量联动用它找批次里整根删掉的单元：删除走 DeleteCleanup，不出单元回执，`result.units` 里没有它们。
 */
export function genModelV1TaskChanges(
  taskId: string,
  params: { cursor?: string | null; limit?: number } = {},
  options?: GenModelV1RequestOptions,
): Promise<TaskChangesResponse> {
  const query = new URLSearchParams();
  if (params.cursor) query.set('cursor', params.cursor);
  if (params.limit) query.set('limit', String(params.limit));
  const suffix = query.toString();
  return genModelV1Fetch<TaskChangesResponse>(
    `/api/v1/tasks/${encodeURIComponent(taskId)}/changes${suffix ? `?${suffix}` : ''}`,
    options,
  );
}

// ---------------------------------------------------------------------------
// 增量记录（`/tasks` 列表只读视图）
// ---------------------------------------------------------------------------

/**
 * 数据批次里一个交付单元的终态（gen-model `DataBatchTaskResult.units[]`）。
 * `kind`（ADR-066）缺席 = 旧回执，按整根重算画。
 */
export type TaskUnitDto = {
  dbnum?: number;
  root_refno?: string;
  noun?: string;
  /** `generated | failed` */
  status?: string;
  attempts?: number;
  message?: string | null;
  old_owner?: string | null;
  new_owner?: string | null;
  /** `regen | transform | unit`（整根重算 / ADR-066 刚体前移便宜路 / ADR-080 单元级发布） */
  kind?: string;
};

/** 数据批次的 `result.batch`（增 / 删 / 改三数是老服务端不发的可选组）。 */
export type TaskBatchDto = {
  dbnum?: number;
  db_type?: string;
  file_path?: string;
  start_sesno?: number;
  end_sesno?: number;
  start_sesno_time?: string | null;
  end_sesno_time?: string | null;
  /** `applied | failed | skipped` */
  status?: string;
  message?: string | null;
  merged_sesnos?: number[];
  merged_sesno_times?: (string | null)[];
  changed_elements?: number;
  added_elements?: number;
  modified_elements?: number;
  deleted_elements?: number;
};

/** `result` 终态摘要，与 gen-model `DataBatchTaskResult` 同形。 */
export type TaskOutcomeDto = {
  project?: string;
  /** `success | partial | failed | up_to_date | absorbed_by_running` */
  status?: string;
  absorbed?: boolean;
  batch?: TaskBatchDto | null;
  units?: TaskUnitDto[];
  warnings?: string[];
};

/**
 * `/tasks` 列表里的一行（增量记录视图用）。`TaskEntryDto` 的超集：列表返回的字段
 * 与单条查询一致，只是这份声明把「记录账本」要读的几列标了出来。
 */
export type TaskListEntryDto = TaskEntryDto & {
  project?: string;
  created_at?: string;
  started_at?: string | null;
  finished_at?: string | null;
  dbnum?: number | null;
  db_type?: string | null;
  start_sesno?: number | null;
  end_sesno?: number | null;
  /** 保存窗口两端的 E3D 写入时刻（RFC3339）；与 sesno 同生共死，缺席是正常态 */
  start_sesno_time?: string | null;
  end_sesno_time?: string | null;
  /** 房间轮的 `{panels, elements, dead_letters}`；数据批次没有这一格 */
  detail?: { panels?: number; elements?: number; dead_letters?: number } | Record<string, unknown> | null;
  result?: TaskOutcomeDto | Record<string, unknown> | null;
};

export type TaskListDto = { tasks?: TaskListEntryDto[] };

/** `GET /api/v1/tasks` 的一页；`has_more` 为真时用最老那条的 `created_at` 作 `before` 翻下一页。 */
export type TaskListPageDto = { tasks?: TaskListEntryDto[]; has_more?: boolean };

/** 服务端每页封顶 160 条（单响应体积契约，gen-model `tasks_list`）；请求更多也只回 160。 */
export const GEN_MODEL_V1_TASKS_PAGE_LIMIT = 160;

export type GenModelV1TasksPageQuery = {
  /** 不给就是所有种类混排：`rvm_check` 一多会把数据批次挤出窗口，账本按种类拉 */
  kind?: string;
  state?: string;
  /** 服务端缺省 50、封顶 160 */
  limit?: number;
  /** 入队时刻上界（RFC3339，不含）：上一页最老那条的 `created_at` */
  before?: string | null;
};

/**
 * `GET /api/v1/tasks`：服务端任务表（200 条窗口，含终态摘要）。
 */
export function genModelV1Tasks(options?: GenModelV1RequestOptions): Promise<TaskListDto> {
  return genModelV1Fetch<TaskListDto>('/api/v1/tasks', { ...options, query: { limit: '200' } });
}

/**
 * `GET /api/v1/tasks` 的一页（含终态摘要，按入队时刻从新到旧，注册表之外的翻落盘归档）。
 *
 * 只供「增量记录」账本与 RVM 增量校验用——d-195 的口径没松：不拿它反推别人改了什么、不据此重载已加载的根。
 * 数据批次的回执带全部单元，一条整库批次就有 1–2 MB：终态任务不会再变，调用方按 task_id 缓存，别反复拉整页。
 */
export function genModelV1TasksPage(
  query: GenModelV1TasksPageQuery = {},
  options?: GenModelV1RequestOptions,
): Promise<TaskListPageDto> {
  return genModelV1Fetch<TaskListPageDto>('/api/v1/tasks', {
    ...options,
    query: {
      kind: query.kind || undefined,
      state: query.state || undefined,
      limit: query.limit ? Math.min(query.limit, GEN_MODEL_V1_TASKS_PAGE_LIMIT) : undefined,
      before: query.before || undefined,
    },
  });
}

// ---------------------------------------------------------------------------
// 模型版本（版本对比，ADR 0065 / gen-model-refactor ADR-081）
// ---------------------------------------------------------------------------

/** 与 legacy `impact_kind` 同一词表 */
export type ModelVersionImpactKindDto = 'mesh' | 'placement' | 'delivery' | 'noop' | 'tombstone';

export type ModelVersionRowDto = {
  sesno: number;
  /** RFC3339；会话页解不出时刻为 null */
  session_time: string | null;
  impact_kind: ModelVersionImpactKindDto;
};

/** `GET /api/v1/model/versions` 的回执：某最小交付单元的模型版本表（按链序旧 → 新） */
export type ModelVersionsResponse = {
  dbnum: number;
  /** `a/b` */
  unit_refno: string;
  unit_noun: string;
  file_latest_sesno: number;
  /** `limit` 截断了尾部；下一页用最后一条的 `sesno` 作 `since_sesno` */
  truncated: boolean;
  versions: ModelVersionRowDto[];
  cached?: boolean;
  elapsed_ms?: number;
  stats?: Record<string, unknown>;
  warnings?: string[];
  [key: string]: unknown;
};

export type GenModelV1ModelVersionsRequest = {
  dbnum: number;
  /** `a_b` / `a/b` */
  refno: string;
  /** 只列链序在它之后的会话（翻页游标） */
  sinceSesno?: number;
  /** 服务端缺省 500、上限 5000 */
  limit?: number;
};

/** 服务端整条链冷算是秒级（ams7997 332 会话 debug 1.9 s，大库更久）；给 120 s。 */
export const MODEL_VERSIONS_TIMEOUT_MS = 120_000;

/**
 * 某最小交付单元的模型版本表。`refno` 不是单元根 → 422 `NOT_A_DELIVERY_UNIT_ROOT`（`detail` 带 `noun` 与项目
 * `delivery_unit_types`）；整条链里没有它 → 404 `REFNO_NOT_FOUND`；`since_sesno` 不在链上 → 404 `SESSION_NOT_FOUND`。
 */
export function genModelV1ModelVersions(
  req: GenModelV1ModelVersionsRequest,
  options?: GenModelV1RequestOptions,
): Promise<ModelVersionsResponse> {
  return genModelV1Fetch<ModelVersionsResponse>('/api/v1/model/versions', {
    ...options,
    timeoutMs: options?.timeoutMs ?? MODEL_VERSIONS_TIMEOUT_MS,
    query: {
      dbnum: req.dbnum,
      refno: toV1Refno(req.refno),
      since_sesno: req.sinceSesno,
      limit: req.limit,
    },
  });
}

export type ElementVersionRowDto = {
  sesno: number;
  session_time: string | null;
  /** 该构件**自身记录**在这一会话的变化；`null` = 它自己没变 */
  element_impact: ModelVersionImpactKindDto | null;
  /** **所属单元**在这一会话的折叠影响；`null` = 单元表里没有这一会话 */
  unit_impact: ModelVersionImpactKindDto | null;
};

/** `GET /api/v1/element/versions` 的回执：某个构件的版本时间线（按链序旧 → 新），并排带所属单元那一列 */
export type ElementVersionsResponse = {
  dbnum: number;
  /** `a/b` */
  refno: string;
  noun: string;
  /** 所属最小交付单元根（`a/b`）；owner 链上没有就是 null（那种构件对不了几何） */
  unit_root: string | null;
  unit_noun: string | null;
  file_latest_sesno: number;
  truncated: boolean;
  versions: ElementVersionRowDto[];
  cached?: boolean;
  elapsed_ms?: number;
  stats?: Record<string, unknown>;
  warnings?: string[];
  [key: string]: unknown;
};

/**
 * 某个**构件**的版本时间线。与 `model/versions` 的分工：那条折整棵单元子树，这条只认这个 refno 自己的变化，
 * 并把所属单元那一列并排放在同一行。任意 refno 都受理（非单元根在这里不是错误）；整条链里没有它 → 404
 * `REFNO_NOT_FOUND`。服务端要带 `element/versions` 路由的构建，旧服务端回 404 由调用方回落。
 */
export function genModelV1ElementVersions(
  req: GenModelV1ModelVersionsRequest,
  options?: GenModelV1RequestOptions,
): Promise<ElementVersionsResponse> {
  return genModelV1Fetch<ElementVersionsResponse>('/api/v1/element/versions', {
    ...options,
    timeoutMs: options?.timeoutMs ?? MODEL_VERSIONS_TIMEOUT_MS,
    query: {
      dbnum: req.dbnum,
      refno: toV1Refno(req.refno),
      since_sesno: req.sinceSesno,
      limit: req.limit,
    },
  });
}

export type AttributeHistoryKindDto = 'created' | 'modified' | 'deleted';

export type AttributeHistoryChangeDto = {
  name: string;
  value_type: string;
  before: string | null;
  after: string | null;
  /** `CACHID` 一类编辑器缓存计数：跟着摆放一起跳，不是业务变化 */
  stamp: boolean;
};

export type AttributeHistoryEntryDto = {
  sesno: number;
  session_time: string | null;
  /** E3D 会话页记的保存人 */
  user: string;
  /** SAVEWORK 备注 */
  comment: string;
  kind: AttributeHistoryKindDto;
  impact: ModelVersionImpactKindDto;
  changed_count: number;
  changes: AttributeHistoryChangeDto[];
  members?: { added: string[]; removed: string[]; reordered: boolean };
  /** owner 改挂 `[before, after]`（`a/b`） */
  owner?: [string, string];
  attributes_unavailable?: string;
};

/** `GET /api/v1/element/attribute-history` 的回执：某节点的属性变化时间线（按链序旧 → 新） */
export type AttributeHistoryResponse = {
  dbnum: number;
  /** `a/b` */
  refno: string;
  noun: string;
  unit_root: string | null;
  unit_noun: string | null;
  file_latest_sesno: number;
  truncated: boolean;
  entries: AttributeHistoryEntryDto[];
  cached?: boolean;
  elapsed_ms?: number;
  stats?: Record<string, unknown>;
  warnings?: string[];
  [key: string]: unknown;
};

/**
 * 某节点的**属性变化时间线**（gen-model-refactor ADR-081 追记二；plant3d-web ADR 0066）：谁在哪一版改了什么。
 * 每行一个它自身记录被改过的会话，带会话 user / comment 与逐属性 before / after（与属性面板同一个渲染器出字）。
 * 任意 refno 都受理；整条链里没有它 → 404 `REFNO_NOT_FOUND`。旧服务端没有这条路由（无信封 404）由调用方回落。
 */
export function genModelV1ElementAttributeHistory(
  req: GenModelV1ModelVersionsRequest,
  options?: GenModelV1RequestOptions,
): Promise<AttributeHistoryResponse> {
  return genModelV1Fetch<AttributeHistoryResponse>('/api/v1/element/attribute-history', {
    ...options,
    timeoutMs: options?.timeoutMs ?? MODEL_VERSIONS_TIMEOUT_MS,
    query: {
      dbnum: req.dbnum,
      refno: toV1Refno(req.refno),
      since_sesno: req.sinceSesno,
      limit: req.limit,
    },
  });
}

export type AttributeDiffKindDto = 'created' | 'modified' | 'deleted' | 'unchanged';

/** `GET /api/v1/element/attribute-diff` 的回执：某节点 A / B 两版之间的属性净差（两端直接读终态，不折时间线） */
export type AttributeDiffResponse = {
  dbnum: number;
  /** `a/b` */
  refno: string;
  noun: string;
  unit_root: string | null;
  unit_noun: string | null;
  file_latest_sesno: number;
  a: number;
  b: number;
  /** created = A 侧不存在；deleted = B 侧不存在；unchanged = 两端一字没差、影响也判不出 */
  kind: AttributeDiffKindDto;
  /** 与版本表同一词表：created → delivery，deleted → tombstone，modified → mesh / placement / noop；unchanged 为 null */
  impact: ModelVersionImpactKindDto | null;
  /** `changes.length` + 成员表有差算一项 + owner 改挂算一项 */
  changed_count: number;
  /** created 列 B 侧全部已设的属性（before 空）；deleted 列 A 侧全部已设的属性（after 空） */
  changes: AttributeHistoryChangeDto[];
  /** 成员表两端的真差；没差不占字段 */
  members?: { added: string[]; removed: string[]; reordered: boolean };
  /** owner 改挂 `[A 侧, B 侧]`（`a/b`） */
  owner?: [string, string];
  /** 某一端属性行渲染不出来的原因（模板缺失等）；此时 `changes` 可能为空但 `kind` / `impact` 仍成立 */
  attributes_unavailable?: string;
  elapsed_ms?: number;
  stats?: Record<string, unknown>;
  warnings?: string[];
  [key: string]: unknown;
};

export type GenModelV1AttributeDiffRequest = {
  manifestRevision?: string;
  dbnum: number;
  /** `a_b` / `a/b`，任意节点 */
  refno: string;
  /** 较早的一版（链序在 `b` 之前，否则 400 `INVALID_VERSION_PAIR`） */
  a: number;
  b: number;
};

/**
 * 某节点 A / B 两版之间的**属性净差**（gen-model-refactor ADR-081 追记四；plant3d-web ADR 0066 / CONTEXT「属性净差」）。
 * 服务端两个会话各钉一个 `DbSet`，属性面板同一个渲染器两端各出一次字，字不同就是变了；成员增删 / 重排与 owner 改挂另列，
 * `impact` 走生成路同一把尺子。不折时间线、不要快照，毫秒级。`A` 不早于 `B` → 400 `INVALID_VERSION_PAIR`；会话不在链上 → 404
 * `SESSION_NOT_FOUND`；两端都不存在 → 404 `REFNO_NOT_FOUND`。旧服务端没有这条路由（无信封 404）由调用方回落。
 */
export function genModelV1ElementAttributeDiff(
  req: GenModelV1AttributeDiffRequest,
  options?: GenModelV1RequestOptions,
): Promise<AttributeDiffResponse> {
  return genModelV1Fetch<AttributeDiffResponse>('/api/v1/element/attribute-diff', {
    ...options,
    timeoutMs: options?.timeoutMs ?? MODEL_VERSIONS_TIMEOUT_MS,
    query: {
      dbnum: req.dbnum,
      manifest_revision: req.manifestRevision,
      refno: toV1Refno(req.refno),
      a: req.a,
      b: req.b,
    },
  });
}

export type NodeDiffScopeDto = 'self' | 'subtree';

export type NodeVersionDto = {
  changed_nodes?: number;
  change_keys?: {
    refno: string; noun: string; name: string | null; kind: HistoryTreeDto['changes'][number]['kind']; attributes: string[];
  }[];
  metadata_nodes?: number;
  attribute_only?: boolean;
  user?: string;
  comment?: string;
  sesno: number;
  session_time: string | null;
  /** 范围内折出来的影响（节点自身出现 / 被删压过一切，否则子树里最重的一档） */
  impact: ModelVersionImpactKindDto;
  /** 节点自身记录那一格；null = 只有子树变了 */
  self_impact: ModelVersionImpactKindDto | null;
  units_changed: number;
  units_touched: number;
};

/** `GET /api/v1/node/versions` 的回执：某节点按对比范围折叠的版本表（按链序旧 → 新） */
export type NodeVersionsResponse = {
  dbnum: number;
  /** `a/b` */
  refno: string;
  noun: string;
  scope: NodeDiffScopeDto;
  /** 节点自己所属的单元根（`a/b`）；容器为 null */
  unit_root: string | null;
  unit_noun: string | null;
  file_latest_sesno: number;
  truncated: boolean;
  versions: NodeVersionDto[];
  cached?: boolean;
  elapsed_ms?: number;
  stats?: Record<string, unknown>;
  warnings?: string[];
  [key: string]: unknown;
};

export type GenModelV1NodeVersionsRequest = GenModelV1ModelVersionsRequest & {
  includeAttributes?: boolean;
  scope: NodeDiffScopeDto;
};

export type GenModelV1NodeVersionsOptions = GenModelV1RequestOptions & {
  /** 遇 503 `SOURCE_CHANGED` 时的最大重试次数（不含首次），缺省 `SOURCE_CHANGED_MAX_RETRIES`（3） */
  maxSourceChangedRetries?: number;
  /** 测试注入重试等待函数 */
  sleep?: SourceChangedRetrySleep;
};

/**
 * 某节点按对比范围折叠的**版本表**（gen-model-refactor ADR-081 追记三；plant3d-web ADR 0066 / CONTEXT「节点版本表」）。
 * `subtree` 每行 = 节点自身或其下整棵子树里任何记录变过的会话，附 `units_changed` / `units_touched`；`self` 每行 = 它自身变过的会话。
 * 任意 refno 都受理；整条链里没有它 → 404 `REFNO_NOT_FOUND`；带 `since_sesno` 时新版后端走尾段快算（#325 / PR #344）；
 * 遇 E3D 写盘冲突回 503 `SOURCE_CHANGED` + `Retry-After` 时短退避重试（#321 / PR #341）。旧服务端没有这条路由（无信封 404）由调用方回落。
 */
export function genModelV1NodeVersions(
  req: GenModelV1NodeVersionsRequest,
  options?: GenModelV1NodeVersionsOptions,
): Promise<NodeVersionsResponse> {
  const { maxSourceChangedRetries, sleep, ...fetchOptions } = options ?? {};
  return retryOnSourceChanged(
    () => genModelV1Fetch<NodeVersionsResponse>('/api/v1/node/versions', {
      ...fetchOptions,
      timeoutMs: fetchOptions.timeoutMs ?? MODEL_VERSIONS_TIMEOUT_MS,
      query: {
        dbnum: req.dbnum,
        include_attributes: req.includeAttributes || undefined,
        refno: toV1Refno(req.refno),
        scope: req.scope,
        since_sesno: req.sinceSesno,
        limit: req.limit,
      },
    }),
    { maxRetries: maxSourceChangedRetries, signal: fetchOptions.signal, sleep },
  );
}

export type NodeDiffStatusDto = 'added' | 'deleted' | 'modified' | 'noop';

export type NodeDiffRowDto = {
  /** `a/b` */
  refno: string;
  noun: string | null;
  status: NodeDiffStatusDto;
  impact: ModelVersionImpactKindDto;
  is_node: boolean;
};

export type NodeDiffCountsDto = { added: number; deleted: number; modified: number; noop: number };

export type NodeDiffGroupDto = {
  /** `a/b`；null = 这些行不在任何最小交付单元下 */
  unit_root: string | null;
  unit_noun: string | null;
  unit_name: string | null;
  counts: NodeDiffCountsDto;
  geometry_changed: boolean;
  rows: NodeDiffRowDto[];
  rows_truncated: number;
};

/** `GET /api/v1/node/diff-summary` 的回执：节点 A→B 不生成几何的差异摘要，按最小交付单元分组 */
export type NodeDiffSummaryResponse = {
  dbnum: number;
  /** `a/b` */
  refno: string;
  noun: string | null;
  scope: NodeDiffScopeDto;
  a: number;
  b: number;
  units: { changed: number; unchanged: number; total: number; complete: boolean };
  elements: NodeDiffCountsDto;
  groups: NodeDiffGroupDto[];
  needs_confirm: boolean;
  estimated_projections: number;
  confirm_threshold_units: number;
  elapsed_ms?: number;
  stats?: Record<string, unknown>;
  warnings?: string[];
  [key: string]: unknown;
};

export type GenModelV1NodeDiffSummaryRequest = {
  includeAttributes?: boolean;
  dbnum: number;
  /** `a_b` / `a/b` */
  refno: string;
  a: number;
  b: number;
  scope: NodeDiffScopeDto;
};

/**
 * 节点 A→B 的**差异摘要**（ADR 0066 / 词条「差异摘要」）：一次索引差分 + 模型影响判定，按所属单元分组，不生成几何。
 * `A` 不早于 `B` → 400 `INVALID_VERSION_PAIR`；会话不在链上 → 404 `SESSION_NOT_FOUND`。旧服务端没有这条路由由调用方回落。
 */
export function genModelV1NodeDiffSummary(
  req: GenModelV1NodeDiffSummaryRequest,
  options?: GenModelV1RequestOptions,
): Promise<NodeDiffSummaryResponse> {
  return genModelV1Fetch<NodeDiffSummaryResponse>('/api/v1/node/diff-summary', {
    ...options,
    timeoutMs: options?.timeoutMs ?? MODEL_VERSIONS_TIMEOUT_MS,
    query: {
      dbnum: req.dbnum,
      include_attributes: req.includeAttributes || undefined,
      refno: toV1Refno(req.refno),
      a: req.a,
      b: req.b,
      scope: req.scope,
    },
  });
}

/** 节点模型状态的总判定（gen-model 规范 §4.5.3，ADR-099）。从上到下第一条成立的为准 */
export type NodeModelStatusVerdictDto =
  /** 判不了：两枚水位失配 / 读不到，或要比的那一段差分算不出来 */
  | 'unknown'
  /** 这个库此刻正在被写（数据批次或整库模型任务在跑） */
  | 'updating'
  /** 子树里没有生成单元：不需要生成 */
  | 'empty'
  | 'not_generated'
  | 'partial'
  /** 全部生成过，但生成之后这个节点下有影响模型的改动 */
  | 'lagging'
  | 'latest';

/** 所属库的事实（数值与 `GET /dbnums` 那一行同源） */
export type NodeModelStatusLibraryDto = {
  file_latest_sesno: number;
  file_latest_time: string | null;
  applied_sesno: number;
  model_sesno: number;
  model_sesno_time: string | null;
  initialized: boolean;
  model_verdict: string;
  model_verdict_reason: string | null;
  model_source: string;
  model_source_reason: string | null;
  data_batch_running: boolean;
  model_task_running: boolean;
  /** 这个库在不在本进程的监听范围里；不在的库 `update/execute` 会拒绝 */
  in_watch_scope: boolean;
  [key: string]: unknown;
};

/** 子树里生成单元的计数：`total = generated + missing + failed`，`lagging ≤ generated` */
export type NodeModelStatusUnitsDto = {
  total: number;
  generated: number;
  missing: number;
  /** 最近一次生成失败、还没重新成功的单元数 */
  failed: number;
  /** 已生成的单元里，生成之后被改到了的个数 */
  lagging: number;
  /** `lagging` 与 `missing` 是不是精确的 */
  exact: boolean;
};

export type NodeModelStatusGeneratedAtDto = {
  sesno_min: number;
  sesno_max: number;
  time_min: string | null;
  time_max: string | null;
  /** `library_watermark` 靠库的模型水位担保；`own_generation` 本进程按需生成的；`mixed` 两种都有 */
  basis: 'library_watermark' | 'own_generation' | 'mixed' | (string & {});
};

/** 生成之后到库文件最新之间这个节点下变了什么（净差分，与 `node/diff-summary` 同一份计算） */
export type NodeModelStatusChangesDto = {
  from_sesno: number;
  to_sesno: number;
  units_changed: number;
  units_added: number;
  units_removed: number;
  elements: NodeDiffCountsDto;
  /** 有不属于任何生成单元的构件发生了几何变化（算不到某个单元头上） */
  unattributed: boolean;
};

/** 生成预检：对这个节点发一次不带 `force` 的生成至少要生成几个单元、要不要先让人确认 */
export type NodeModelStatusPrecheckDto = {
  units_to_generate: number;
  needs_confirm: boolean;
  /** 阈值（后端环境变量，缺省 20；0 = 从不要求确认） */
  confirm_threshold_units: number;
};

/** `GET /api/v1/node/model-status` 的回执（只读、不落库） */
export type NodeModelStatusResponse = {
  /** `a/b` */
  refno: string;
  noun: string;
  dbnum: number;
  /** 请求的节点在某个生成单元之内时是那个单元的根（`a/b`）；其余为 null */
  unit_root: string | null;
  verdict: NodeModelStatusVerdictDto;
  verdict_reason: string | null;
  library: NodeModelStatusLibraryDto;
  units: NodeModelStatusUnitsDto;
  /** `units.generated = 0` 时为 null */
  generated_at: NodeModelStatusGeneratedAtDto | null;
  /** 不需要比（没有已生成的单元，或它们都已对应到库文件最新）时为 null */
  changes: NodeModelStatusChangesDto | null;
  precheck: NodeModelStatusPrecheckDto;
  cached?: boolean;
  elapsed_ms?: number;
  warnings?: string[];
  [key: string]: unknown;
};

/**
 * **节点模型状态与生成预检**（gen-model 规范 §4.5.3，ADR-099；plant3d-web ADR 0072 第 4 条）：这个节点（含 SITE / ZONE）下的模型
 * 生成过没有、是不是最新、要生成的话有多少。按需现算、只读、不落库；未初始化的库也答得出。不用给 `dbnum`。
 *
 * 错误：400 `INVALID_REFNO`、404 `REFNO_NOT_FOUND`（库文件最新会话上没有这个元素）、503 `SOURCE_NOT_FOUND`。
 * 旧服务端没有这条路由：裸 404 / 405（`error.hasEnvelope === false`），调用方回落到过渡办法。
 */
export function genModelV1NodeModelStatus(
  refno: string,
  options?: GenModelV1RequestOptions,
): Promise<NodeModelStatusResponse> {
  return genModelV1Fetch<NodeModelStatusResponse>('/api/v1/node/model-status', {
    ...options,
    timeoutMs: options?.timeoutMs ?? MODEL_VERSIONS_TIMEOUT_MS,
    query: { refno: toV1Refno(refno) },
  });
}

/** 服务端没有这条路由（旧构建）：axum 对不存在的路由回不带信封的 404 / 405 */
export function isGenModelV1RouteMissing(error: unknown): boolean {
  return isGenModelV1ApiError(error) && (error.status === 404 || error.status === 405) && !error.hasEnvelope;
}

// ---- 交付删除记录（spec §4.14 / §4.14.1；模型中心「待删除节点」页签，gen-model #94）----

export type DatacenterDeleteReasonDto = 'deleted' | 'renamed';

/** `GET /api/v1/datacenter/deletes` 的一行：交付单元被删 / 改了位号，那个旧位号还没从中台删掉 */
export type DatacenterDeleteRowDto = {
  /** `a/b` */
  refno: string;
  /** 要在中台删掉的那个位号（改前位号，E3D `NAME` 原文含首位 `/`） */
  name: string;
  /** 交付单元 noun（`BRAN` / `SUPPO` / `EQUI` / `HANG` …） */
  type: string;
  /** `a/b`；owner 链上找不到 ZONE 为 null */
  zone_refno: string | null;
  dbnum: number;
  sesno: number;
  /** RFC3339（增量落的是 UTC）；读不到为 null */
  sesno_time: string | null;
  reason: DatacenterDeleteReasonDto | (string & {});
  published: boolean;
  published_status: string | null;
  /** 名称口径（gen-model #138）：同库已存在同名同类型的真实名字新单元，不再向中台推送删除 */
  superseded?: boolean;
  /** 接替它的新单元 refno（`a/b`）；未被接替时为 null / undefined */
  superseded_by?: string | null;
};

export type DatacenterDeletesResponse = {
  items: DatacenterDeleteRowDto[];
  /** 过滤后的总行数（不分页） */
  total: number;
  start: number;
  /** 实际生效的页大小 */
  limit: number;
  has_more: boolean;
};

export type DatacenterDeleteTreeZoneDto = {
  /** `a/b` */
  zone_refno: string;
  zone_name: string | null;
  /** ZONE 在 `pe` 里已软删（墓碑行，名字是删前的） */
  zone_deleted: boolean;
  count: number;
  /** 本 ZONE 下已被同名新单元接替的条数（gen-model #138） */
  superseded_count?: number;
};

export type DatacenterDeleteTreeSiteDto = {
  /** `a/b`；null = 这一组 ZONE 认不出所属 SITE（排在最后） */
  site_refno: string | null;
  site_name: string | null;
  site_deleted: boolean;
  count: number;
  /** 本 SITE 下已被同名新单元接替的条数（gen-model #138） */
  superseded_count?: number;
  zones: DatacenterDeleteTreeZoneDto[];
};

/** `GET /api/v1/datacenter/deletes/tree`：`total = Σ sites[].count + unassigned` */
export type DatacenterDeleteTreeResponse = {
  total: number;
  /** owner 链上找不到 ZONE 的行数（「未归属区域」） */
  unassigned: number;
  /** 已被同名新单元接替的总条数（gen-model #138） */
  superseded?: number;
  /** 「未归属区域」里已被接替的条数（gen-model #138） */
  unassigned_superseded?: number;
  sites: DatacenterDeleteTreeSiteDto[];
};

export type GenModelV1DatacenterDeleteFilter = {
  dbnum?: number;
  reason?: DatacenterDeleteReasonDto;
  /** 名称口径（gen-model #138）：只要已被接替（true）/ 未接替（false） */
  superseded?: boolean;
};

/** 按 SITE → ZONE 计数（spec §4.14.1）。单元一级用 `genModelV1DatacenterDeletes` 按 ZONE / 未归属区域分页取。 */
export function genModelV1DatacenterDeleteTree(
  req: GenModelV1DatacenterDeleteFilter = {},
  options?: GenModelV1RequestOptions,
): Promise<DatacenterDeleteTreeResponse> {
  return genModelV1Fetch<DatacenterDeleteTreeResponse>('/api/v1/datacenter/deletes/tree', {
    ...options,
    query: { dbnum: req.dbnum, reason: req.reason, superseded: req.superseded },
  });
}

export type GenModelV1DatacenterDeletesRequest = GenModelV1DatacenterDeleteFilter & {
  /** `a_b` / `a/b`：只要这个 ZONE 的行；与 `unassigned` 二选一 */
  zoneRefno?: string;
  /** 只要找不到所属 ZONE 的行（「未归属区域」） */
  unassigned?: boolean;
  start?: number;
  /** 缺省 500、上限 5000（服务端夹） */
  limit?: number;
};

/** 交付删除记录分页（spec §4.14），行序 `dbnum, sesno, name, id`。 */
export function genModelV1DatacenterDeletes(
  req: GenModelV1DatacenterDeletesRequest,
  options?: GenModelV1RequestOptions,
): Promise<DatacenterDeletesResponse> {
  return genModelV1Fetch<DatacenterDeletesResponse>('/api/v1/datacenter/deletes', {
    ...options,
    query: {
      zone_refno: req.zoneRefno ? toV1Refno(req.zoneRefno) : undefined,
      unassigned: req.unassigned ? true : undefined,
      dbnum: req.dbnum,
      reason: req.reason,
      superseded: req.superseded,
      start: req.start,
      limit: req.limit,
    },
  });
}

// ---------------------------------------------------------------------------
// 模型版本时间轴的三条只读路由（spec `model-version-timeline-scrub`；后端 spec §4.15）
//
// 三条都**不判 2xx**：304 是正常结局（几何没变），404 / 405 还要区分「路由不存在」与「业务错误」。
// 所以它们走 `genModelV1FetchRaw` 把原始回执交回 `versionSource`，由它翻成端口错误。
// ---------------------------------------------------------------------------

/** 拖动浏览的几何请求预算（spec §3.2）：服务端超时预算 20 s，客户端给到 60 s 留排队与慢盘余量。 */
export const HISTORY_GEOMETRY_TIMEOUT_MS = 60_000;

export type HistoryPinDto = { dbnum: number; sesno: number; revision: string };
export type HistoryTreeDto = {
  sources?: Record<string, HistoryPinDto>;
  previous_sources?: Record<string, HistoryPinDto>;
  offset?: number; total?: number; total_changes?: number; next_offset?: number | null; parent_refno?: string | null;
  dbnum: number; refno: string; sesno: number; previous: number | null; revision: string;
  nodes: { refno: string; parent: string | null; name: string | null; noun: string; unit: string | null; has_children?: boolean; source_dbnum?: number }[];
  changes: {
    refno: string; noun: string; name: string | null;
    kind: 'added' | 'deleted' | 'entered' | 'left' | 'reparented' | 'modified' | 'metadata';
    before_owner: string | null; after_owner: string | null; source_dbnum?: number;
  }[];
};

export type HistoryLevelDto = Pick<HistoryTreeDto, 'dbnum' | 'refno' | 'sesno' | 'revision' | 'previous' | 'sources'> & {
  parent_refno: string; root: HistoryTreeDto['nodes'][number]; children: HistoryTreeDto['nodes'];
  offset: number; total_children: number; next_offset: number | null;
};

export function genModelV1HistoryLevel(
  req: { dbnum: number; refno: string; sesno?: number; revision?: string; parentRefno?: string; offset: number },
  options: GenModelV1RequestOptions,
) {
  return genModelV1Fetch<HistoryLevelDto>('/api/v1/node/history-level', {
    ...options, cache: 'no-store',
    query: { dbnum: req.dbnum, refno: toV1Refno(req.refno), sesno: req.sesno, revision: req.revision,
      parent_refno: req.parentRefno ? toV1Refno(req.parentRefno) : undefined, limit: 256, offset: req.offset },
  });
}

export function genModelV1HistoryTree(
  req: { dbnum: number; refno: string; sesno: number; revision: string; offset?: number; parentRefno?: string },
  options: GenModelV1RequestOptions,
) {
  return genModelV1Fetch<HistoryTreeDto>('/api/v1/node/history-tree', {
    ...options, cache: 'no-store',
    query: { dbnum: req.dbnum, refno: toV1Refno(req.refno), sesno: req.sesno, revision: req.revision,
      limit: 4096, offset: req.offset ?? 0, parent_refno: req.parentRefno },
  });
}

export type HistoryManifestDto = {
  sources?: Record<string, HistoryPinDto>;
  reuse_stats?: { reasons: Record<string, number>; elapsed_ms: number };
  dbnum: number; refno: string; sesno: number; base_sesno: number | null;
  session_time: string | null; user: string; comment: string;
  revision: string; exists: boolean; complete: boolean; total: number;
  next_offset: number | null; confirm_threshold: number;
  units: { unit_refno: string; noun: string; owner: string | null; reuse_base: boolean; source_dbnum?: number }[];
};

export function genModelV1HistoryManifest(
  req: { dbnum: number; refno: string; sesno: number; baseSesno?: number; revision?: string; offset: number },
  options: GenModelV1RequestOptions,
) {
  return genModelV1Fetch<HistoryManifestDto>('/api/v1/node/history-manifest', {
    ...options, cache: 'no-store',
    query: {
      dbnum: req.dbnum, refno: toV1Refno(req.refno), sesno: req.sesno,
      base_sesno: req.baseSesno, revision: req.revision, offset: req.offset, limit: 1000,
    },
  });
}

export type GenModelV1HistoryGeometryRequest = {
  manifestRevision?: string;
  dbnum: number;
  /** `a_b` / `a/b`：最小交付单元根 */
  unitRefno: string;
  /** 与 `time` 恰好给一个 */
  sesno?: number;
  /** `YYYY-MM-DD[T| ]HH:mm[:ss[.f{1,3}]][Z|±HH:MM]`；不带偏移按链序第一条带时间行的偏移解释 */
  time?: string;
  /** 已装入帧的 `geometryKey`；服务端摘要相同回 304 */
  ifNoneMatch?: string;
};

/** `GET /api/v1/model/history/geometry` 的 200 体（`instances` / `tubes` 与 `history/query` 同形）。 */
export type HistoryGeometryBodyDto = {
  dbnum: number;
  /** `a/b` */
  unit_refno: string;
  sesno: number;
  session_time: string | null;
  /** `g:` + 16 字节 hex；与 `ETag` 同值（`ETag` 带引号） */
  geometryKey: string;
  instances: HistoryInstanceRowDto[];
  tubes: HistoryTubeRowDto[];
  stats?: { visited?: number; generated?: number; failed?: number; elapsed_ms?: number; [key: string]: unknown };
  [key: string]: unknown;
};

/** 原始回执的公共半边：状态码 + 错误信封（有就是业务错误，没有就是路由不存在 / 代理页）。 */
export type GenModelV1RawEnvelope = {
  status: number;
  hasEnvelope: boolean;
  code: string | null;
  message: string | null;
  detail: unknown;
  /** 毫秒；来自 `Retry-After`（503 `HISTORY_BUSY` 是 1..5 s） */
  retryAfterMs: number | null;
};

export type HistoryGeometryRawResult = GenModelV1RawEnvelope & {
  /** `ETag` 去掉 `W/` 与引号；200 / 304 都有 */
  geometryKey: string | null;
  /** `X-Sesno`；200 / 304 都有 */
  sesno: number | null;
  /** `X-Session-Time`；会话无时间时是空串 → 这里给 null */
  sessionTime: string | null;
  /** 200 的体；304 / 错误为空 */
  body: HistoryGeometryBodyDto | null;
};

export type AttributesAtRawResult = GenModelV1RawEnvelope & {
  body: AttributesAtBodyDto | null;
};

export type ResolveNodeTimeRawResult = GenModelV1RawEnvelope & {
  body: ResolveNodeTimeBodyDto | null;
};

/** `GET /api/v1/element/attributes-at` 的体：与 `history/query tool=attributes` 同形，去掉 `snapshot_key`。 */
export type AttributesAtBodyDto = {
  dbnum: number;
  sesno: number;
  /** `a/b` */
  refno: string;
  exists: boolean;
  noun: string | null;
  complete?: boolean;
  attributes: ElementAttribute[];
  diagnostics?: unknown;
  elapsed_ms?: number;
  [key: string]: unknown;
};

/** `GET /api/v1/node/versions/resolve` 的体：解析出的会话。 */
export type ResolveNodeTimeBodyDto = {
  sesno: number;
  session_time: string;
  [key: string]: unknown;
};

/** `ETag: W/"g:…"` / `"g:…"` → `g:…`。 */
function stripEtag(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim().replace(/^W\//, '').trim();
  const unquoted = trimmed.replace(/^"|"$/g, '').trim();
  return unquoted || null;
}

/** 头里的整数；缺 / 非法给 null。 */
function headerInteger(value: string | null): number | null {
  if (!value) return null;
  const parsed = Number(value.trim());
  return Number.isInteger(parsed) ? parsed : null;
}

function readMessage(json: unknown): string | null {
  const envelope = readEnvelope(json);
  return typeof envelope?.message === 'string' && envelope.message ? envelope.message : null;
}

/** 原始回执 → 公共半边（状态 / 信封 / 重试）。三条路由共用。 */
function rawEnvelope(raw: GenModelV1RawResponse<unknown>, json: unknown): GenModelV1RawEnvelope {
  const envelope = readEnvelope(json);
  return {
    status: raw.status,
    hasEnvelope: raw.hasEnvelope,
    code: raw.code,
    message: readMessage(json),
    detail: envelope?.detail ?? undefined,
    retryAfterMs: parseRetryAfterMs(raw.headers.get('Retry-After')),
  };
}

/**
 * `GET /api/v1/model/history/geometry`（后端 spec §4.15.1）：单元在某一版下的实时几何，不建快照、不用 `release`。
 *
 * 200 带 `ETag` / `X-Sesno` / `X-Session-Time`；`ifNoneMatch` 命中同一摘要回 **304 空体**，三个头照给。
 * `cache: 'no-store'`：浏览器 HTTP 缓存会把 304 合流成 200，那样就拿不到「几何没变」这个信号了。
 */
export async function genModelV1ModelHistoryGeometry(
  req: GenModelV1HistoryGeometryRequest,
  options?: GenModelV1RequestOptions,
): Promise<HistoryGeometryRawResult> {
  const raw = await genModelV1FetchRaw<HistoryGeometryBodyDto>('/api/v1/model/history/geometry', {
    ...options,
    timeoutMs: options?.timeoutMs ?? HISTORY_GEOMETRY_TIMEOUT_MS,
    cache: 'no-store',
    headers: req.ifNoneMatch ? { 'If-None-Match': `"${req.ifNoneMatch.replace(/^"|"$/g, '')}"` } : undefined,
    query: {
      dbnum: req.dbnum,
      unit_refno: toV1Refno(req.unitRefno),
      manifest_revision: req.manifestRevision,
      sesno: req.sesno,
      time: req.time,
    },
  });
  const sessionTime = raw.headers.get('X-Session-Time');
  const ok = raw.status === 200 && raw.json !== undefined;
  return {
    ...rawEnvelope(raw, raw.json),
    geometryKey: stripEtag(raw.headers.get('ETag')),
    sesno: headerInteger(raw.headers.get('X-Sesno')),
    sessionTime: sessionTime === null ? null : sessionTime || null,
    body: ok ? raw.json ?? null : null,
  };
}

export async function genModelV1ModelHistoryGeometryBatch(
  req: { dbnum: number; sesno: number; revision: string; unitRefnos: readonly string[] },
  options?: GenModelV1RequestOptions,
) {
  const raw = await genModelV1FetchRaw<{ items: HistoryGeometryBodyDto[] }>('/api/v1/model/history/geometry/batch', {
    ...options,
    method: 'POST',
    timeoutMs: options?.timeoutMs ?? HISTORY_GEOMETRY_TIMEOUT_MS,
    cache: 'no-store',
    body: {
      dbnum: req.dbnum, sesno: req.sesno, manifest_revision: req.revision,
      unit_refnos: req.unitRefnos.map(toV1Refno),
    },
  });
  return { ...rawEnvelope(raw, raw.json), items: raw.json?.items };
}

/**
 * `GET /api/v1/element/attributes-at`（后端 spec §4.15.3）：构件在某一版下的属性，不要快照句柄。
 * 构件在该会话不存在回 `exists: false`——是正常态，不是 404。
 */
export async function genModelV1ElementAttributesAt(
  req: { dbnum: number; refno: string; sesno: number; manifestRevision?: string },
  options?: GenModelV1RequestOptions,
): Promise<AttributesAtRawResult> {
  const raw = await genModelV1FetchRaw<AttributesAtBodyDto>('/api/v1/element/attributes-at', {
    ...options,
    timeoutMs: options?.timeoutMs ?? MODEL_VERSIONS_TIMEOUT_MS,
    query: { dbnum: req.dbnum, refno: toV1Refno(req.refno), sesno: req.sesno, manifest_revision: req.manifestRevision },
  });
  return {
    ...rawEnvelope(raw, raw.json),
    body: raw.status === 200 && raw.json !== undefined ? raw.json ?? null : null,
  };
}

/**
 * `GET /api/v1/node/versions/resolve`（后端 spec §4.15.2）：把时间点解析成节点版本表上的一个会话。
 * 与几何路由的 `time` 同一把尺子（`resolve_at_rows`），所以「按时刻取到哪一版」与时间轴上那一行永远一致。
 */
export async function genModelV1NodeVersionsResolve(
  req: { dbnum: number; refno: string; scope: NodeDiffScopeDto; at: string },
  options?: GenModelV1RequestOptions,
): Promise<ResolveNodeTimeRawResult> {
  const raw = await genModelV1FetchRaw<ResolveNodeTimeBodyDto>('/api/v1/node/versions/resolve', {
    ...options,
    timeoutMs: options?.timeoutMs ?? MODEL_VERSIONS_TIMEOUT_MS,
    query: { dbnum: req.dbnum, refno: toV1Refno(req.refno), scope: req.scope, at: req.at },
  });
  return {
    ...rawEnvelope(raw, raw.json),
    body: raw.status === 200 && raw.json !== undefined ? raw.json ?? null : null,
  };
}

export type GenModelV1HistoryGenerateRequest = {
  dbnum: number;
  /** `a_b` / `a/b`：单元根 */
  refno: string;
  sesno: number;
};

/** `POST /api/v1/model/history/generate` 的 202 回执；结果要轮询 `tasks/{task_id}`，成功时 `result.snapshot_key`。 */
export type HistoryGenerateResponse = {
  task_id: string;
  [key: string]: unknown;
};

/**
 * 把某单元子树在某会话的几何投进进程内 `Historical(<refno>@<sesno>)` 命名空间（不落库、重启即丢、
 * ≤ 100 000 元素 / 300 s）。202 先回，后台跑。
 */
export function genModelV1ModelHistoryGenerate(
  req: GenModelV1HistoryGenerateRequest,
  options?: GenModelV1RequestOptions,
): Promise<HistoryGenerateResponse> {
  return genModelV1Fetch<HistoryGenerateResponse>('/api/v1/model/history/generate', {
    ...options,
    method: 'POST',
    body: { dbnum: req.dbnum, refno: toV1Refno(req.refno), sesno: req.sesno },
  });
}

export type HistoryQueryTool = 'snapshot' | 'instances' | 'tubes' | 'geometry' | 'attributes';

/**
 * `history/query tool=attributes` 的回执（gen-model-refactor ADR-081 候选条，契约 2026-09-18）：某构件在该快照
 * 那个 sesno 下的属性，行与 `element/attributes` 同型、同一个渲染器。该 refno 在那个 sesno 不存在（还没建 / 已删）→
 * `exists: false`、`attributes: []`，不是 404。
 */
export type HistoryAttributesDto = {
  snapshot_key: string;
  dbnum: number;
  sesno: number;
  /** `a/b` */
  refno: string;
  exists: boolean;
  noun: string | null;
  attributes: ElementAttribute[];
  [key: string]: unknown;
};

/** `history/query tool=instances` 的一行：一条非直管的投影记录 */
export type HistoryInstanceRowDto = {
  id: string;
  snapshot_key: string;
  dbnum: number;
  /** noun */
  generic: string;
  /** `a_b` */
  source_refno: string;
  mesh_id: string;
  world_bounds: V1Aabb | null;
  world_transform: V1Transform;
  /** 「自身 → 顶层」的祖先链，每项是打包 refno `(word0 << 32) | word1`（< 2^53，JSON 数值安全） */
  anc?: number[];
  /** true = 烘焙网格（`booled_id` = `mesh_id`）；false = 规范基本体，带 `local_transform` */
  booled?: boolean;
  primitive_key?: string;
  local_transform?: V1Transform;
  local_bounds?: V1Aabb;
  [key: string]: unknown;
};

/** `history/query tool=tubes` 的一行：一段隐含直管 */
export type HistoryTubeRowDto = {
  id: string;
  snapshot_key: string;
  dbnum: number;
  /** `a_b`，所属 BRAN */
  container_refno: string;
  source_refno: string;
  leave_refno: string;
  arrive_refno: string;
  mesh_id: string;
  invalid?: boolean;
  world_bounds: V1Aabb | null;
  world_transform: V1Transform;
  /** 同 `HistoryInstanceRowDto.anc`（从所属 BRAN 起） */
  anc?: number[];
  [key: string]: unknown;
};

/** 打包 refno `(word0 << 32) | word1` → 本仓内部键 `a_b`；非法值给空串。 */
export function unpackRefno(packed: unknown): string {
  if (typeof packed !== 'number' || !Number.isFinite(packed) || packed < 0 || !Number.isInteger(packed)) return '';
  const word0 = Math.floor(packed / 2 ** 32);
  const word1 = packed - word0 * 2 ** 32;
  return word0 > 0 && word1 >= 0 ? `${word0}_${word1}` : '';
}

/**
 * `POST /api/v1/model/history/query`；`snapshot` 回回执对象（不存在为 `null`），`instances / tubes / geometry` 回数组，
 * `attributes` 回 `HistoryAttributesDto`（要 `arguments: { refno: "a/b" }`）。
 */
export function genModelV1ModelHistoryQuery<T = unknown>(
  snapshotKey: string,
  tool: HistoryQueryTool,
  options?: GenModelV1RequestOptions & { arguments?: Record<string, unknown> },
): Promise<T> {
  const { arguments: args, ...rest } = options ?? {};
  return genModelV1Fetch<T>('/api/v1/model/history/query', {
    ...rest,
    method: 'POST',
    body: args ? { snapshot_key: snapshotKey, tool, arguments: args } : { snapshot_key: snapshotKey, tool },
  });
}

/** `DELETE /api/v1/model/history/{snapshot_key}`：释放一份历史投影（共享网格不动）。 */
export function genModelV1ModelHistoryDelete(
  snapshotKey: string,
  options?: GenModelV1RequestOptions,
): Promise<{ snapshot_key: string; status: string }> {
  return genModelV1Fetch<{ snapshot_key: string; status: string }>(
    `/api/v1/model/history/${encodeURIComponent(snapshotKey)}`,
    { ...options, method: 'DELETE' },
  );
}

// ---------------------------------------------------------------------------
// 空间邻近查询（spec §4.13；plan `docs/plans/2026-09-13-spatial-range-query-gen-model-v1-memory-tree-plan.md` §3.1）
// ---------------------------------------------------------------------------

export type SpatialShape = 'sphere' | 'cube';
/**
 * 服务端排序（spec §4.13 `sort`）：`distance` 距离升序；`name` 名字只对本页解、全集按 noun / refno 近似序；
 * `spec_distance`（2026-09-20 起）先按 `spec_value` 升序再按距离，与 legacy 同名档——抽屉「按专业」跨页成立。三种都是全序。
 */
export type SpatialSort = 'distance' | 'name' | 'spec_distance';

export type SpatialPosition = { x: number; y: number; z: number };

export type GenModelV1SpatialNearbyRequest = {
  /** 与 `position` 二选一；`a_b` / `a/b`，中心取该构件（含子树）的 AABB */
  refno?: string;
  /**
   * `bran_centerline`：沿这条 BRAN 的真实中心线（含隐式管身）逐段取候选，距离是段到盒的最小距离，
   * 自身 = 投影子树 ∪ BRAN 成员。只能与 `refno` 搭配。缺省按 AABB。
   */
  sourceMode?: 'bran_centerline';
  /** 与 `refno` 二选一；mm，世界坐标 */
  position?: SpatialPosition;
  /** mm，服务端要求 `0 < r ≤ 100000` */
  radius: number;
  /** 默认 sphere */
  shape?: SpatialShape;
  /** 大写比较；服务端收逗号分隔 */
  nouns?: string[];
  /** 分页前匹配 refno / noun（不匹配 name，§5-2 按 (a)） */
  keyword?: string;
  sort?: SpatialSort;
  /** refno 模式默认 false：剔除自身与 `ancestors` 含 target 的子树 */
  includeSelf?: boolean;
  /** 默认 false：按 `TOTAL_NEG_NOUN_NAMES` 过滤负实体 */
  includeNegative?: boolean;
  /** 同一构件的多个索引盒只保留最近一个，筛选计数和分页均按构件。 */
  dedupRefno?: boolean;
  /** 限定库 */
  dbnums?: number[];
  /**
   * 房间过滤（spec §4.13 `rooms=`，ADR 0067）：房间 refno（`a_b` / `a/b`），只保留归属含任一所选房间的候选。
   * 不在册 → 400；房间体制不可用 → 422 `precondition`（`detail.reason = rooms_unavailable`）。
   */
  rooms?: string[];
  /** 专业过滤（spec §4.13 `spec_values=`，ADR 0067）：只保留派生专业在其中的候选；0 = 其他 */
  specValues?: number[];
  /** 从 1 起 */
  page?: number;
  /** 默认 500，上限 1000 */
  perPage?: number;
};

/** 一条命中：盒是 mm 世界坐标的 min / max 三元组；`distance` 是 AABB 到中心（点或目标盒）的最小表面距离。 */
export type SpatialNearbyItem = {
  /** `a_b` */
  refno: string;
  dbnum: number;
  noun: string;
  /** 所属专业（ADR 0067：属主链上 SITE 名按 `spec_value_rules` 派生；0 = 其他）；旧服务端没有这一格 */
  spec_value?: number;
  /** 只对本页补（§5-2），解不出为 null */
  name: string | null;
  aabb: { min: [number, number, number]; max: [number, number, number] };
  distance: number;
  within_radius: boolean;
};

/** `rooms=` 给了才有的 `room_status`（spec §4.13）：成员集从哪来、命中多少、有多少候选判不出归属。 */
export type SpatialRoomStatus = {
  rooms: { refno: string; room_num: string }[];
  /** `memory` = 读透形态用常驻房间模型 + 内存投影现算；`durable` = 读 `room_relate` 边 */
  source: 'memory' | 'durable' | (string & {});
  matched: number;
  /** 候选里判不出归属、已从结果剔除的条数 */
  unresolved: number;
  definition_version: string | null;
  /** 落盘形态：候选所在库的房间边是否都对齐到当前代；读透形态 null */
  library_alignment_current: boolean | null;
};

/** `GET /api/v1/spatial/rooms`（spec §4.13.4）的 `status`。 */
export type SpatialRoomsStatus = 'ready' | 'degraded' | 'initializing' | 'disabled' | 'unsupported' | 'failed' | (string & {});

export type SpatialRoomListItem = {
  /** `a_b` */
  refno: string;
  room_num: string;
  name: string | null;
  dbnum: number | null;
  panel_count: number;
  /** 归属构件数（`member_counts=1` 下发；未请求或老服务端缺省） */
  member_count?: number | null;
  /** 在册边界面板的 `a_b` 列表；旧服务端可能未下发 */
  panel_refnos?: string[];
};

export type SpatialRoomsResponse = {
  status: SpatialRoomsStatus;
  /** 非 ready 时为什么；没有就不出现 */
  reason?: string;
  definition_version: string | null;
  /** 只有 `ready` / `degraded` 才非空；按 `room_num`、refno 排 */
  rooms: SpatialRoomListItem[];
};

export type SpatialCenter = SpatialPosition & {
  source: 'position' | 'refno_aabb_center' | 'bran_centerline' | (string & {});
};

/** 中心线模式独有的源描述；其它模式服务端不下发这一块。 */
export type SpatialCenterlineSource = {
  kind: 'bran_centerline' | (string & {});
  /** BRAN 的 `a_b` */
  refno: string;
  /** 走廊段数（含按 E3D 规则合成的隐式管身） */
  segment_count: number;
  centerline_bbox: { min: [number, number, number]; max: [number, number, number] };
  /** 首个给出外径的成员的外径（mm），取不到为 null */
  outside_diameter_mm: number | null;
};

export type SpatialNearbyResponse = {
  match_revision?: string;
  results: SpatialNearbyItem[];
  center: SpatialCenter;
  /** 只有 `source_mode=bran_centerline` 才有 */
  source?: SpatialCenterlineSource;
  /** 预取中心线时的非致命问题（有成员没成段之类） */
  warnings?: string[];
  radius: number;
  shape: SpatialShape | (string & {});
  total_count: number;
  returned_count: number;
  page: number;
  per_page: number;
  has_more: boolean;
  candidate_count: number;
  truncated_candidates: boolean;
  candidate_cap: number;
  /** 全集按库分组的计数，不受分页影响 */
  groups: { dbnum: number; count: number }[];
  /** 全集按专业分组的计数（ADR 0067）；旧服务端没有这一格 */
  spec_groups?: { spec_value: number; count: number }[];
  filter_options: {
    nouns: { value: string; count: number; is_negative: boolean }[];
    /** 候选（`rooms` 之后、`nouns` / `spec_values` 之前）按专业的计数；旧服务端没有这一格 */
    spec_values?: { value: number; count: number }[];
  };
  /** 只在给了 `rooms=` 时出现 */
  room_status?: SpatialRoomStatus;
  /** `spatial_state` 字面值（`ready` / `ready_empty`…） */
  spatial_state: string;
  /** 第一版只覆盖全局树里的盒（§5-5 按 (a)） */
  coverage: 'global-tree' | (string & {});
  [key: string]: unknown;
};

export type SpatialNearbyRefnosResponse = {
  match_revision?: string;
  /** `a_b`，完整命中集合（未分页），上限 `result_cap` */
  refnos: string[];
  by_dbnum: Record<string, string[]>;
  /** 与 `by_dbnum` 同形，键是专业值的十进制字串（ADR 0067）；旧服务端没有这一格 */
  by_spec_value?: Record<string, string[]>;
  total_count: number;
  truncated_results: boolean;
  result_cap: number;
  center: SpatialCenter;
  /** 只有 `source_mode=bran_centerline` 才有 */
  source?: SpatialCenterlineSource;
  warnings?: string[];
  radius: number;
  shape: SpatialShape | (string & {});
  /** 只在给了 `rooms=` 时出现 */
  room_status?: SpatialRoomStatus;
  [key: string]: unknown;
};

export type SpatialNegativeNounsResponse = {
  nouns: string[];
};

function spatialNearbyQuery(req: GenModelV1SpatialNearbyRequest): Record<string, QueryValue> {
  return {
    refno: req.refno !== undefined && req.refno !== '' ? toV1Refno(req.refno) : undefined,
    source_mode: req.sourceMode,
    x: req.position?.x,
    y: req.position?.y,
    z: req.position?.z,
    radius: req.radius,
    shape: req.shape,
    nouns: req.nouns && req.nouns.length > 0 ? req.nouns.join(',') : undefined,
    keyword: req.keyword,
    sort: req.sort,
    include_self: req.includeSelf,
    include_negative: req.includeNegative,
    dedup_refno: req.dedupRefno,
    dbnums: req.dbnums && req.dbnums.length > 0 ? req.dbnums.join(',') : undefined,
    rooms: req.rooms && req.rooms.length > 0 ? req.rooms.map(toV1Refno).join(',') : undefined,
    spec_values: req.specValues && req.specValues.length > 0 ? req.specValues.join(',') : undefined,
    page: req.page,
    per_page: req.perPage,
  };
}

/** `GET /api/v1/spatial/nearby`：按 refno 或点 + 半径在进程内 `GLOBAL_AABB_TREE` 里找周边构件，分页。 */
export function genModelV1SpatialNearby(
  req: GenModelV1SpatialNearbyRequest,
  options?: GenModelV1RequestOptions,
): Promise<SpatialNearbyResponse> {
  return genModelV1Fetch<SpatialNearbyResponse>('/api/v1/spatial/nearby', {
    ...options,
    query: spatialNearbyQuery(req),
  });
}

/** Loaded BRAN owners; includes implicit tubes absent from the ordinary spatial tree. */
export type SpatialNearbyBranchesResponse = Pick<SpatialNearbyResponse,
  'center' | 'radius' | 'total_count' | 'returned_count' | 'has_more' | 'truncated_candidates' | 'coverage' | 'warnings'> & {
  results: (Omit<SpatialNearbyItem, 'dbnum'> & { dbnum: number | null })[];
};

export function genModelV1SpatialNearbyBranches(
  req: Pick<GenModelV1SpatialNearbyRequest, 'refno' | 'radius' | 'page' | 'perPage'>,
  options?: GenModelV1RequestOptions,
): Promise<SpatialNearbyBranchesResponse> {
  return genModelV1Fetch<SpatialNearbyBranchesResponse>('/api/v1/spatial/nearby/branches', {
    ...options, query: spatialNearbyQuery(req),
  });
}

/** `GET /api/v1/spatial/nearby/refnos`：同参、不分页的完整命中 refno 集（`page / per_page` 不发）。 */
export function genModelV1SpatialNearbyRefnos(
  req: GenModelV1SpatialNearbyRequest,
  options?: GenModelV1RequestOptions,
): Promise<SpatialNearbyRefnosResponse> {
  const { page: _page, perPage: _perPage, ...rest } = req;
  return genModelV1Fetch<SpatialNearbyRefnosResponse>('/api/v1/spatial/nearby/refnos', {
    ...options,
    query: spatialNearbyQuery(rest),
  });
}

/** `GET /api/v1/spatial/negative-nouns`：负实体 noun 全量清单（`TOTAL_NEG_NOUN_NAMES`）。 */
export function genModelV1SpatialNegativeNouns(options?: GenModelV1RequestOptions): Promise<SpatialNegativeNounsResponse> {
  return genModelV1Fetch<SpatialNegativeNounsResponse>('/api/v1/spatial/negative-nouns', options);
}

export type GenModelV1SpatialRoomsOptions = GenModelV1RequestOptions & {
  memberCounts?: boolean;
};

/**
 * `GET /api/v1/spatial/rooms`（spec §4.13.4，ADR 0067）：在册房间清单 + 房间体制此刻的状态。
 * `status` 不是 `ready` / `degraded` 时 `rooms` 为空、`reason` 说为什么——抽屉据此整块收起房间过滤。
 */
export function genModelV1SpatialRooms(options?: GenModelV1SpatialRoomsOptions): Promise<SpatialRoomsResponse> {
  const { memberCounts, ...fetchOptions } = options ?? {};
  return genModelV1Fetch<SpatialRoomsResponse>('/api/v1/spatial/rooms', {
    ...fetchOptions,
    ...(memberCounts ? { query: { member_counts: 1 } } : {}),
  });
}

// ---- 房间层级树（spec §4.13.5 / §4.13.6；ADR 0068）----

/** 树里的一个构件（叶子）；`shared_rooms` 只在它属于 ≥ 2 间所选房间时出现。 */
export type SpatialTreeLeaf = {
  /** `a_b` */
  refno: string;
  noun: string;
  distance: number;
  shared_rooms?: number;
};

/**
 * BRAN 单元下的一段直管（隐式管身；`tubes=1`，spec §4.13.5，2026-09-22）。身份是 `(单元 refno, from, to, ordinal)`：直管没有自己的
 * refno、不计入任何 `count`。`from` / `to` 是两端管件的 `a_b`——容器头 / 尾那一段的一端是 BRAN 自己（`*_noun` 为 `BRAN`）；
 * `length` 是直管长度（mm）；`aabb` 是世界盒（mm，与 `nearby` 结果的 `aabb` 同形），定位飞行用。
 */
export type SpatialTreeTube = {
  ordinal: number;
  from: string;
  to: string;
  from_noun: string;
  to_noun: string;
  /** 到中心（点 / 目标盒 / 走廊）的最小表面距离，mm——与管件同一把尺 */
  distance: number;
  length: number;
  aabb: { min: [number, number, number]; max: [number, number, number] };
  /** 标记为无效的直管（`is_invalid_tubi`） */
  invalid: boolean;
  shared_rooms?: number;
};

/**
 * 一个最小交付单元（BRAN / EQUI…）；`elements` 省略 = 叶子超上限未内联（按 `unit=` 另取）。
 * `tube_count` / `tubes` 只在 `tubes=1` 且服务端认这个参数时出现（老服务端没有）；`tubes` 与 `elements` 同一套内联规则。
 */
export type SpatialTreeUnit = {
  refno: string;
  noun: string;
  name: string | null;
  count: number;
  tube_count?: number;
  min_distance: number;
  elements?: SpatialTreeLeaf[];
  tubes?: SpatialTreeTube[];
};

export type SpatialTreeUnitType = {
  noun: string;
  count: number;
  tube_count?: number;
  units: SpatialTreeUnit[];
};

/** 「其他构件」里按 noun 的一组；`elements` 省略同上（按 `other_noun=` 另取）。 */
export type SpatialTreeOtherNoun = {
  noun: string;
  count: number;
  min_distance: number;
  elements?: SpatialTreeLeaf[];
};

export type SpatialTreeSpec = {
  spec_value: number;
  count: number;
  tube_count?: number;
  /** 按 `delivery_unit_types` 配置表顺序 */
  unit_types: SpatialTreeUnitType[];
  /** 不属任何最小交付单元的构件，按 noun 分 */
  others: { count: number; by_noun: SpatialTreeOtherNoun[] };
};

export type SpatialTreeRoom = {
  intersects_range?: boolean;
  refno: string;
  room_num: string;
  name: string | null;
  /** 该房间下按 refno 去重的构件数 */
  count: number;
  /** 该房间下的直段放置数（`tubes=1` 才有；不计入 `count`） */
  tube_count?: number;
  /** `spec_value` 升序，0「其他」在前 */
  specs: SpatialTreeSpec[];
};

export type SpatialTreeResponse = {
  room_intersections?: 'complete' | 'partial' | 'unavailable';
  match_revision?: string;
  tree_revision?: string;
  center: SpatialCenter;
  radius: number;
  shape: SpatialShape | (string & {});
  /** 全树按 refno 去重的构件数（跨房构件只算一次） */
  total_count: number;
  /** 全树按身份去重的直段数（`tubes=1` 且服务端认这个参数才有；老服务端缺 = 树里没有直段） */
  total_tube_count?: number;
  /** BRAN 单元数超过读根预算（500），只为最近的那些补了直段 */
  tubes_truncated?: boolean;
  candidate_count: number;
  truncated_candidates: boolean;
  candidate_cap: number;
  /** false = 叶子省略了（超上限，或只按 `unit=` / `other_noun=` 内联了一组） */
  leaves_inline: boolean;
  leaf_cap: number;
  /** 叶子放置数（跨房构件每间房各算一次） */
  leaf_count: number;
  /** 请求 leaf_page 且总行数超过上限时返回批数。 */
  leaf_pages?: number;
  /** 只内联了一组时是哪一组：`unit:a_b` / `other_noun:PANE` */
  inlined?: string;
  delivery_unit_types: string[];
  /** 按 `room_num`、refno 排 */
  rooms: SpatialTreeRoom[];
  room_status: SpatialRoomStatus;
  warnings?: string[];
  spatial_state: string;
  coverage: 'global-tree' | (string & {});
  [key: string]: unknown;
};

/** 叶子超上限后只取一组：单元 refno 或「其他构件」里的一个 noun，二选一。 */
export type SpatialTreeLeafSelector = { unit: string } | { otherNoun: string };

function spatialTreeLeafQuery(only: SpatialTreeLeafSelector | { leafPage: number } | undefined): Record<string, QueryValue> {
  if (!only) return {};
  if ('leafPage' in only) return { leaf_page: only.leafPage };
  return 'unit' in only ? { unit: toV1Refno(only.unit) } : { other_noun: only.otherNoun };
}

/**
 * 两条树路由恒带 `tubes=1`（spec §4.13.5「`tubes=1`」，2026-09-22）：BRAN 单元下补直段行与各层 `tube_count`。
 * 服务端缺省关、老构建不认这个参数（响应里就没有 `total_tube_count`），所以恒带无害；前端按响应里有没有这些键画。
 */
const SPATIAL_TREE_TUBES_QUERY: Record<string, QueryValue> = { tubes: 1 };

/**
 * `GET /api/v1/spatial/nearby/tree`（spec §4.13.5，ADR 0068）：同 `nearby` 的一次查询折成
 * 房间 → 专业 → 最小交付单元类型 → 单元 → 构件 的层级树。`rooms` 仅在指定房间时发送；`sort / page / perPage` 不发。
 */
export function genModelV1SpatialNearbyTree(
  req: GenModelV1SpatialNearbyRequest & { includeIntersectingRooms?: boolean },
  only?: SpatialTreeLeafSelector | { leafPage: number },
  options?: GenModelV1RequestOptions,
): Promise<SpatialTreeResponse> {
  const { page: _page, perPage: _perPage, sort: _sort, ...rest } = req;
  return genModelV1Fetch<SpatialTreeResponse>('/api/v1/spatial/nearby/tree', {
    ...options,
    query: {
      ...spatialNearbyQuery(rest), ...SPATIAL_TREE_TUBES_QUERY, ...spatialTreeLeafQuery(only),
      include_intersecting_rooms: req.includeIntersectingRooms ? 1 : undefined,
    },
  });
}

/** `rooms/{refno}/tree` 可带的过滤：范围就是这间房，`radius` 是房间盒的外扩量（mm，缺省 0）。 */
export type GenModelV1SpatialRoomTreeRequest = Pick<
  GenModelV1SpatialNearbyRequest,
  'nouns' | 'keyword' | 'includeNegative' | 'dbnums' | 'specValues'
> & { margin?: number };

/**
 * `GET /api/v1/spatial/rooms/{refno}/tree`（spec §4.13.6，ADR 0068）：一间在册房间的房间层级树——以房间自身的包围盒
 * 为范围、`rooms=` 它自己、不算它自己的面板；响应同 `nearby/tree`，`rooms[]` 恒一条。房间没生成过面板模型 → 404。
 */
export function genModelV1SpatialRoomTree(
  roomRefno: string,
  req: GenModelV1SpatialRoomTreeRequest = {},
  only?: SpatialTreeLeafSelector | { leafPage: number },
  options?: GenModelV1RequestOptions,
): Promise<SpatialTreeResponse> {
  // `toV1Refno` 只认两段式；多段 refno 会原样透传（含 `/`），所以这里用 toRefnoKey
  // 做全量替换，保证多段房间 refno 也不残留斜杠。
  const room = toRefnoKey(toV1Refno(roomRefno));
  return genModelV1Fetch<SpatialTreeResponse>(`/api/v1/spatial/rooms/${encodeURIComponent(room)}/tree`, {
    ...options,
    query: {
      radius: req.margin,
      nouns: req.nouns && req.nouns.length > 0 ? req.nouns.join(',') : undefined,
      keyword: req.keyword,
      include_negative: req.includeNegative,
      dbnums: req.dbnums && req.dbnums.length > 0 ? req.dbnums.join(',') : undefined,
      spec_values: req.specValues && req.specValues.length > 0 ? req.specValues.join(',') : undefined,
      ...SPATIAL_TREE_TUBES_QUERY,
      ...spatialTreeLeafQuery(only),
    },
  });
}

// ---------------------------------------------------------------------------
// BRAN 中心线最近净距（spec §4.13；plan `docs/plans/2026-09-16-bran-centerline-nearest-clearance-v1-dev-plan.md` §3.2）
// ---------------------------------------------------------------------------

/** `bran_centerline`（缺省）：沿 BRAN 真实中心线（含隐式管身）量距；`aabb`：按源整盒量距，源不必是 BRAN。 */
export type SpatialClearanceSourceMode = 'bran_centerline' | 'aabb';
/** `target_groups`（缺省）：每个预置组一桶；`noun`：半径内每个 NOUN 自成一桶。 */
export type SpatialClearanceGroupBy = 'target_groups' | 'noun';
/** `all_loaded`（缺省）：不限库；`same_dbnum`：只看与源同库的候选。给了 `dbnums` 就按显式库号，这一格忽略。 */
export type SpatialClearanceScope = 'all_loaded' | 'same_dbnum';

export type GenModelV1SpatialNearestClearanceRequest = {
  sourceInsulationMm?: number;
  /** 源构件，`a_b` / `a/b`。中心线模式必须是 BRAN（不是 → 422 `precondition`；库里没有 → 404）；`aabb` 模式任意有盒的构件 */
  sourceRefno: string;
  sourceMode?: SpatialClearanceSourceMode;
  /** 预置组 wall/column/beam/slab；SCTN/GENSEC 按世界轴线区分梁柱，无法可靠分类的构件不进入梁柱组。 */
  targetGroups?: string[];
  /** 梁柱轴线与水平/垂直方向的分类容差，0..45 度；缺省 5 度，待专业确认。 */
  structuralAngleDeg?: number;
  /** 直接点名的 NOUN 白名单，与 `targetGroups` 可并用。`target_groups` 分桶下两者都不给 → 400（与 legacy 同，默认值由调用方补） */
  targetNouns?: string[];
  /**
   * 垂直距口径的 NOUN 白名单（如 `FLOOR`）：命中的候选不量三维最近距，按 Z 向高差量——
   * 管在板上方量管底到板顶、在板下方量管顶到板底；XY 不相交也照标高差（响应里 `candidate.vertical=true`）。
   */
  verticalNouns?: string[];
  groupBy?: SpatialClearanceGroupBy;
  /** 目标过滤之后再剔掉的噪声类型（`WELD,ATTA`），两种分桶方式都生效 */
  excludeNouns?: string[];
  /** mm；缺省 5000，上限同 `/nearby` */
  radius?: number;
  scope?: SpatialClearanceScope;
  dbnums?: number[];
  /** 每桶最多几条；缺省 1，服务端钳到 1..100 */
  maxPerGroup?: number;
  /** 缺省 **false**（与 `/nearby` 相反：净距场景没人要自己），自身 = 投影子树 ∪ BRAN 成员 */
  includeSelf?: boolean;
  /** 距离从管外表面起算（扣 `outside_diameter/2`，不小于 0）；只在中心线模式下有意义，`aabb` 下服务端忽略并出 warning。v1 独有 */
  surface?: boolean;
  debug?: boolean;
};

export type SpatialClearanceVector = { dx: number; dy: number; dz: number };
/** 净距接口的盒是 `{x,y,z}` 对象（与 `/nearby` 的三元组不同），尺寸系统直接吃。 */
export type SpatialClearanceAabb = { min: SpatialPosition; max: SpatialPosition };

export type SpatialClearanceNearest = {
  /** 中心线模式是命中的那一段（隐式管身为 `a_b~c_d`）；`aabb` 模式是源自己 */
  source_segment_refno: string;
  /** 段在成员序里的位置；`aabb` 模式为 null */
  source_segment_order: number | null;
  source_point: SpatialPosition;
  target_point: SpatialPosition;
  vector: SpatialClearanceVector;
};

/** 可以直接画的那条尺寸：两个端点 + 标注值（mm）。 */
export type SpatialClearanceAnnotation = {
  start_point: SpatialPosition;
  end_point: SpatialPosition;
  label_mm: number;
};

export type SpatialClearanceCandidate = {
  /** `a_b` */
  refno: string;
  noun: string;
  structural_class?: 'wall' | 'column' | 'beam' | 'slab' | null;
  /** 答不出为 null */
  dbnum: number | null;
  distance_mm: number;
  /** 源与目标盒相交（距离 0） */
  intersects: boolean;
  /** `true` = 这条按 `vertical_nouns` 口径量的 Z 向高差（楼板类），标注两端点同 XY、纯 Z 向 */
  vertical?: boolean;
  aabb: SpatialClearanceAabb;
  nearest: SpatialClearanceNearest;
  annotation: SpatialClearanceAnnotation;
};

export type SpatialClearanceGroup = {
  /** `target_groups` 分桶是组名（`wall` / `column`），`noun` 分桶是 NOUN 名 */
  group: string;
  nouns: string[];
  /** 距离升序，已按 `max_per_group` 截断；`target_groups` 分桶下空桶保留（并出 warning） */
  candidates: SpatialClearanceCandidate[];
};

export type SpatialClearanceSource = {
  kind: SpatialClearanceSourceMode | (string & {});
  /** `a_b` */
  refno: string;
  dbnum: number | null;
  /** `aabb` 模式：源盒 */
  aabb: SpatialClearanceAabb | null;
  /** 中心线模式：走廊段数（含隐式管身） */
  segment_count: number | null;
  centerline_bbox: SpatialClearanceAabb | null;
  /** 管外径（mm）；`surface=1` 扣的就是它的一半，取不到为 null */
  outside_diameter_mm: number | null;
};

export type SpatialClearanceResolvedFilters = {
  /** 生效的 NOUN 白名单并集；空 = 不限 NOUN（只在 `group_by=noun` 且没给目标过滤时出现） */
  target_nouns: string[];
  target_groups: { name: string; nouns: string[] }[];
  group_by: SpatialClearanceGroupBy | (string & {});
  exclude_nouns: string[];
  /** 生效的垂直距 NOUN 白名单；旧服务端没有这一格 */
  vertical_nouns?: string[];
  scope: SpatialClearanceScope | 'explicit_dbnums' | (string & {});
  dbnums: number[] | null;
  radius: number;
  max_per_group: number;
  include_self: boolean;
  /** 实际生效值：`aabb` 模式下给了 `surface=1` 也回 false */
  surface: boolean;
};

export type SpatialClearanceDebug = {
  candidate_ids: number;
  rows_examined: number;
  scope_filtered: number;
  noun_filtered: number;
  distance_filtered: number;
  /** 因属于源自身被剔掉的候选数，与顶层 `excluded_self_members` 同源 */
  self_filtered: number;
  groups_with_hits: number;
  returned_candidates: number;
  truncated_candidates: boolean;
};

export type SpatialClearanceDistanceMethod =
  | 'centerline_aabb_clearance_mm'
  | 'centerline_surface_aabb_clearance_mm'
  | 'aabb_clearance_mm';

/**
 * 服务端净距精度口径（gen-model #61）：`nearest-clearance` 恒为 `approximate-aabb`（目标侧只有包围盒）；
 * `surface-clearance` / `point-to-surface` 为 `exact-surface`；`pipe-clearance` 为 `exact-analytic`，
 * 管端处退为胶囊体下界 `approximate-capsule`。
 */
export type SpatialClearanceAccuracyClass =
  | 'approximate-aabb'
  | 'approximate-capsule'
  | 'exact-analytic'
  | 'exact-surface';

/** 源所在库被读到的那一版（`branch_query` 钉住的会话）。 */
export type SpatialClearanceModelVersion = { dbnum: number; sesno: number };

export type SpatialClearanceGeometryInputs = {
  outside_diameter_mm: number | null;
  /** 手填的径向保温厚度，未指定时为 null */
  insulation_mm: number | null;
  /** 实际从距离里扣掉的源侧半径；没扣为 null */
  source_radius_mm: number | null;
  target_geometry: 'aabb' | (string & {});
};

/**
 * 出参与 legacy `/api/sqlite-spatial/nearest-clearance` 同形（plan §3.2），`useSpatialCompute` /
 * `branExternalDimensions` 不做转换直接吃；多出来的 `dbnum` / `outside_diameter_mm` / `resolved_filters.surface` /
 * `spatial_state` / `coverage` 是 v1 独有。
 */
export type SpatialNearestClearanceResponse = {
  /** 恒为 true：失败走 HTTP 状态码 + 错误信封（`GenModelV1ApiError`），不在 200 里报错 */
  success: boolean;
  source: SpatialClearanceSource;
  distance_method: SpatialClearanceDistanceMethod | (string & {});
  /** gen-model #61 起有；旧服务端缺省按 `approximate-aabb` 读 */
  accuracy_class?: SpatialClearanceAccuracyClass | (string & {});
  /** `aabb` 模式不读成员序，为 null（warnings 里有 `model_version_unavailable`）；旧服务端没有这一格 */
  model_version?: SpatialClearanceModelVersion | null;
  /** 半径内候选超过空间树单次上限被截断：没进来的候选可能更近 */
  truncated_candidates?: boolean;
  geometry_inputs?: SpatialClearanceGeometryInputs;
  unit: 'mm' | (string & {});
  /** 源盒 / 中心线盒外扩 `radius` 的查询盒 */
  query_bbox: SpatialClearanceAabb | null;
  resolved_filters: SpatialClearanceResolvedFilters;
  nearest_by_group: SpatialClearanceGroup[];
  /** 半径内、过完全部过滤的候选按 NOUN 计数（`max_per_group` 截断之前），可直接做类型 facet */
  noun_counts: Record<string, number>;
  /** 因属于源自身（BRAN + 投影子树 + `branch_query` 成员）被剔掉的候选数 */
  excluded_self_members: number;
  /** 非致命问题：BRAN 没外径、`aabb` 模式下给了 `surface`、组内无命中、库号限定答不出… */
  warnings: string[];
  spatial_state: string;
  coverage: 'global-tree' | (string & {});
  /** 仅 `debug=1` */
  debug?: SpatialClearanceDebug;
  [key: string]: unknown;
};

function joinCsv(values: readonly (string | number)[] | undefined): string | undefined {
  return values && values.length > 0 ? values.join(',') : undefined;
}

function spatialNearestClearanceQuery(req: GenModelV1SpatialNearestClearanceRequest): Record<string, QueryValue> {
  return {
    source_refno: toV1Refno(req.sourceRefno),
    source_insulation_mm: req.sourceInsulationMm,
    source_mode: req.sourceMode,
    target_groups: joinCsv(req.targetGroups),
    structural_angle_deg: req.structuralAngleDeg,
    target_nouns: joinCsv(req.targetNouns),
    vertical_nouns: joinCsv(req.verticalNouns),
    group_by: req.groupBy,
    exclude_nouns: joinCsv(req.excludeNouns),
    radius: req.radius,
    scope: req.scope,
    dbnums: joinCsv(req.dbnums),
    max_per_group: req.maxPerGroup,
    include_self: req.includeSelf,
    surface: req.surface,
    debug: req.debug,
  };
}

/**
 * `GET /api/v1/spatial/nearest-clearance`：沿 BRAN 中心线（或按源包围盒）在进程内 `GLOBAL_AABB_TREE` 里找每组最近的
 * 目标，每条候选带可直接画尺寸的两个端点。只读，与 `/nearby` 同一条流水线。
 */
export function genModelV1SpatialNearestClearance(
  req: GenModelV1SpatialNearestClearanceRequest,
  options?: GenModelV1RequestOptions,
): Promise<SpatialNearestClearanceResponse> {
  return genModelV1Fetch<SpatialNearestClearanceResponse>('/api/v1/spatial/nearest-clearance', {
    ...options,
    query: spatialNearestClearanceQuery(req),
  });
}

// ---------------------------------------------------------------------------
// BRAN 中心线线段表（spec §4.13.3；plan `docs/plans/2026-09-16-bran-centerline-nearest-clearance-v1-dev-plan.md` §3.3 ④）
// ---------------------------------------------------------------------------

/**
 * 中心线上的一段：一个成员从到达点到离开点（E3D 世界 mm，与 `/nearest-clearance` 的 `annotation` 端点同一坐标系）。
 * `implicit = true` 是按 E3D 规则合成的隐式管身（refno `a_b~c_d`，不是构件），`noun` 给 `TUBI`；其余段的 `noun` 是成员自身类型
 * （大写；成员没给 → `UNKNOWN`）。挑「直段」就靠这两格：隐式管身一定直，ELBO / BEND 的到达→离开是弦不是轴。
 */
export type PipeDiameterEvidence = {
  source: 'catalogue' | 'bore-estimate' | 'missing';
  catalogue_od_mm: number | null;
  arrive_bore_mm: number | null;
};

export type SegmentInsulation = {
  kind: 'bare' | 'attribute' | 'catalogue' | 'unknown';
  thickness_mm: number | null;
  source: string;
};

export type SpatialCenterlineSegment = {
  insulation?: SegmentInsulation | null;
  refno: string;
  /** 成员序（`BranchMember.order`） */
  order: number;
  noun: string;
  implicit: boolean;
  start: SpatialPosition;
  end: SpatialPosition;
  length_mm: number;
  /** 这一段自己的外径（mm），包括隐式直段；旧服务可能缺失隐式直段的外径。 */
  outside_diameter_mm: number | null;
  diameter_evidence?: PipeDiameterEvidence | null;
};

export type SpatialCenterlineResponse = {
  source_version?: {
    dbnum: number;
    sesno: number;
    databases: { dbnum: number; sesno: number; db_type: string }[];
  } | null;
  /** `a_b` */
  refno: string;
  dbnum: number | null;
  /** 成段的成员数（穿过件 `start == end` 不成段，所以 ≤ 成员数） */
  segment_count: number;
  /** 首个给出外径的成员，仅作兼容；变径管道需逐段核对。 */
  outside_diameter_mm: number | null;
  outside_diameter_refno?: string | null;
  diameter_evidence?: PipeDiameterEvidence | null;
  centerline_bbox: SpatialClearanceAabb | null;
  /** 按成员序排好 */
  segments: SpatialCenterlineSegment[];
  warnings: string[];
  [key: string]: unknown;
};

/**
 * `GET /api/v1/spatial/centerline`：一条 BRAN 的真实中心线线段表原样取回（成员到达→离开点 + 隐式管身）。
 * 只读库、不碰空间树（没有 503 `spatial_not_ready` 一档，库没生成过模型也答得出）；不是 BRAN → 422 `precondition`、库里没有 → 404。
 */
export function genModelV1SpatialCenterline(
  refno: string,
  options?: GenModelV1RequestOptions & { includeInsulation?: boolean },
): Promise<SpatialCenterlineResponse> {
  const { includeInsulation, ...request } = options ?? {};
  return genModelV1Fetch<SpatialCenterlineResponse>('/api/v1/spatial/centerline', {
    ...request,
    query: { refno: toV1Refno(refno), include_insulation: includeInsulation || undefined },
  });
}

// ---------------------------------------------------------------------------
// 构件 × 墙外表面净距（plan `docs/plans/2026-09-17-component-to-wall-surface-clearance-plan.md` §5；决策 d-428；
// gen-model `a0e307588`）
// ---------------------------------------------------------------------------

/** `wall`（缺省）：目标必须是墙族（CWALL / WALL / STWALL / GWALL / PANE），否则 422；`any`：任何有网格的构件都收。 */
export type SurfaceClearanceTargetKind = 'wall' | 'any';

export type GenModelV1SurfaceClearanceRequest = {
  /** 源构件，`a_b` / `a/b`；owner（BRAN / EQUI）也行——服务端取名下全部叶子网格 */
  sourceRefno: string;
  /** 目标构件；与源相同 → 400 */
  targetRefno: string;
  targetKind?: SurfaceClearanceTargetKind;
  /** 缺省 true：命中墙主面时附一条沿墙面法向的垂距射线 */
  perpendicular?: boolean;
  /** mm；缺省 50000，上限 1e6；超出即 `result: null` + warning `beyond_max_distance` */
  maxDistanceMm?: number;
  /**
   * `true` = 垂直距口径（楼板类）：同一 XY 处两侧网格的 Z 区间净距，两端点同 XY、纯 Z 向；
   * 目标在该 XY 射线落空时按目标合盒面标高兜底。响应 `result.vertical=true`，`witness` 为
   * `vertical-ray` / `vertical-ray-miss` / `vertical-aabb`。
   */
  vertical?: boolean;
  debug?: boolean;
};

/**
 * 命中墙面：直墙两侧对称只分得出 `side`；弧墙分 `inner`（凹）/ `outer`（凸）；`opening` 是洞壁（布尔掏出来的面，
 * 构件在洞里时命中的就是它，也是主面、带垂距；gen-model `eabd16d5c`，2026-09-18 口径）。
 */
export type SurfaceClearanceFaceKind = 'inner' | 'outer' | 'side' | 'opening' | 'top' | 'bottom' | 'end' | 'unknown';
/** `pca`：按墙的水平主轴分端 / 侧；`geometric`：按拟合的弧轴分内 / 外；`normal-only`：只有法向（顶 / 底）。 */
export type SurfaceClearanceFaceConfidence = 'pca' | 'geometric' | 'normal-only';

export type SurfaceClearanceEndpoint = {
  /** `a/b` */
  refno: string;
  noun: string;
  leaf_count: number;
  /** 请求 leaf_page 且总行数超过上限时返回批数。 */
  leaf_pages?: number;
  triangle_count: number;
};

export type SurfaceClearanceFace = {
  kind: SurfaceClearanceFaceKind | (string & {});
  /** 命中三角的法向，已翻成指向源侧 */
  normal: SpatialPosition;
  confidence: SurfaceClearanceFaceConfidence | (string & {});
};

/**
 * 垂距怎么来的（gen-model `7bcdd60df`，2026-09-18 口径）：`ray` 从源侧最近点沿面法向打到墙面；`contact` 贴合
 * （最近距离 ≤ 垂距容差 max(1%, 0.05 mm)，不打射线，垂距 = 距离、垂足 = 目标侧最近点）；`edge` 最近点在墙的棱 / 角上、
 * 射线落空，但两点连线与面法向几乎平行（偏差在同一容差内），取连线本身当垂距。旧二进制没有这一格。
 */
export type SurfaceClearancePerpendicularMethod = 'ray' | 'contact' | 'edge';

export type SurfaceClearancePerpendicular = {
  distance_mm: number;
  from: SpatialPosition;
  to: SpatialPosition;
  /** 缺失（`7bcdd60df` 之前的服务端）按 `ray` 读 */
  method?: SurfaceClearancePerpendicularMethod | (string & {});
};

export type SurfaceClearanceResult = {
  distance_mm: number;
  intersects: boolean;
  source_point: SpatialPosition;
  target_point: SpatialPosition;
  /** `target_point − source_point`，dx / dy / dz 即 E / N / U */
  vector: SpatialClearanceVector;
  /** `a/b`：两侧真正命中的叶子 */
  source_leaf_refno: string;
  target_leaf_refno: string;
  target_leaf_noun: string;
  target_face: SurfaceClearanceFace | null;
  perpendicular: SurfaceClearancePerpendicular | null;
  /** `closest-points`：精确最近点对；`aabb-overlap-center`：相交时 parry 不给点，取两叶子 AABB 交集中心占位；
   *  `vertical=1` 时是 `vertical-ray` / `vertical-ray-miss` / `vertical-aabb` */
  witness: 'closest-points' | 'aabb-overlap-center' | (string & {});
  /** `true` = 垂直距口径的结果（两端点同 XY、Z 区间净距）；旧服务端没有这一格 */
  vertical?: boolean;
};

export type SurfaceClearanceResponse = {
  /** 恒为 true：失败走 HTTP 状态码 + 错误信封（404 `not_found` detail.reason=no_model_mesh / 422 `precondition` detail.reason=target_not_wall） */
  success: boolean;
  unit: 'mm' | (string & {});
  method: 'surface_to_surface' | (string & {});
  accuracy_class: 'exact-surface' | (string & {});
  /** 弦高容差 `FACET_TOL_MM = 0.5`：网格与真实曲面的最大偏差 */
  error_bound_mm: number;
  target_kind: SurfaceClearanceTargetKind | (string & {});
  source: SurfaceClearanceEndpoint;
  target: SurfaceClearanceEndpoint;
  /** `null` = `max_distance_mm` 内两侧网格没有靠近到一起 */
  result: SurfaceClearanceResult | null;
  /** 参与叶子的 `model_sesno` 最大值；跨库两侧各有各的计数，不可比 */
  model: { source_sesno: number | null; target_sesno: number | null };
  timing_ms: { load: number; query: number; total: number };
  warnings: string[];
  debug?: unknown;
  [key: string]: unknown;
};

function surfaceClearanceQuery(req: GenModelV1SurfaceClearanceRequest): Record<string, QueryValue> {
  return {
    source_refno: toV1Refno(req.sourceRefno),
    target_refno: toV1Refno(req.targetRefno),
    target_kind: req.targetKind,
    perpendicular: req.perpendicular,
    max_distance_mm: req.maxDistanceMm,
    vertical: req.vertical,
    debug: req.debug,
  };
}

/**
 * `GET /api/v1/spatial/surface-clearance`：一对构件用两侧真实三角网格算外表面最近距离与两侧最近点
 * （parry `closest_points`），命中墙主面时附沿法向的垂距。只读，网格来自磁盘 `.mesh`，不碰空间树。
 */
export function genModelV1SurfaceClearance(
  req: GenModelV1SurfaceClearanceRequest,
  options?: GenModelV1RequestOptions,
): Promise<SurfaceClearanceResponse> {
  return genModelV1Fetch<SurfaceClearanceResponse>('/api/v1/spatial/surface-clearance', {
    ...options,
    query: surfaceClearanceQuery(req),
  });
}

// ---------------------------------------------------------------------------
// 点到面 / 直管-直管解析净距（gen-model #61）
// ---------------------------------------------------------------------------

export type GenModelV1PointToSurfaceRequest = {
  targetRefno: string;
  /** E3D 世界 mm，与 `surface-clearance` 的结果点同一坐标系 */
  point: SpatialPosition;
  /** mm；缺省 50000，上限 1e6 */
  maxDistanceMm?: number;
  debug?: boolean;
};

export type PointToSurfaceResult = {
  distance_mm: number;
  target_point: SpatialPosition;
  /** `target_point − query_point` */
  vector: SpatialClearanceVector;
  /** 单位法向，指向查询点；取不到为 null */
  normal: SpatialPosition | null;
  /** `face`：最近点是面上的垂足；`edge`：最近点在棱 / 角上 */
  feature: 'face' | 'edge' | (string & {});
  target_leaf_refno: string;
  target_leaf_noun: string;
};

export type PointToSurfaceResponse = {
  success: boolean;
  unit: 'mm' | (string & {});
  method: 'point_to_surface' | (string & {});
  accuracy_class: 'exact-surface' | (string & {});
  error_bound_mm: number;
  query_point: SpatialPosition;
  target: SurfaceClearanceEndpoint;
  /** `null` = `max_distance_mm` 内没有面（warning `beyond_max_distance`） */
  result: PointToSurfaceResult | null;
  /** 只有目标侧：`source_sesno` 恒为 null */
  model: { source_sesno: number | null; target_sesno: number | null };
  timing_ms: { load: number; query: number; total: number };
  warnings: string[];
  debug?: unknown;
  [key: string]: unknown;
};

/**
 * `GET /api/v1/spatial/point-to-surface`：一个世界点到构件真实三角网格外表面的最近点与法向。网格与 `surface-clearance`
 * 同源同缓存，目标不限墙族；404 `no_model_mesh` 同 `surface-clearance`。
 */
export function genModelV1PointToSurface(
  req: GenModelV1PointToSurfaceRequest,
  options?: GenModelV1RequestOptions,
): Promise<PointToSurfaceResponse> {
  return genModelV1Fetch<PointToSurfaceResponse>('/api/v1/spatial/point-to-surface', {
    ...options,
    query: {
      target_refno: toV1Refno(req.targetRefno),
      x: req.point.x,
      y: req.point.y,
      z: req.point.z,
      max_distance_mm: req.maxDistanceMm,
      debug: req.debug,
    },
  });
}

export type GenModelV1PipeClearanceRequest = {
  /** 两条 BRAN；相同 → 400 */
  sourceRefno: string;
  targetRefno: string;
  /** 只量这一段直管身（`a_b~c_d`）；缺省整条 BRAN 的全部直管身 */
  sourceSegment?: string;
  targetSegment?: string;
  /** 保温厚（mm，0..1000）；缺省不扣 */
  sourceInsulationMm?: number;
  targetInsulationMm?: number;
  includeInsulation?: boolean;
};

export type PipeClearanceSegment = {
  insulation?: SegmentInsulation | null;
  refno: string;
  order: number;
  start: SpatialPosition;
  end: SpatialPosition;
  outside_diameter_mm: number;
  /** 外径 / 2 + 保温厚 */
  effective_radius_mm: number;
};

export type PipeClearanceResult = {
  distance_mm: number;
  intersects: boolean;
  /** 相交时的穿透深度（两侧有效半径和 − 轴距）；不相交为 null。距离从不为负 */
  penetration_mm: number | null;
  axis_distance_mm: number;
  source_point: SpatialPosition;
  target_point: SpatialPosition;
  vector: SpatialClearanceVector;
  source_axis_point: SpatialPosition;
  target_axis_point: SpatialPosition;
  source_segment: PipeClearanceSegment;
  target_segment: PipeClearanceSegment;
};

export type PipeClearanceEndpoint = {
  /** `a_b` */
  refno: string;
  straight_segment_count: number;
  insulation_mm: number | null;
  model_version: SpatialClearanceModelVersion;
};

export type PipeClearanceResponse = {
  success: boolean;
  unit: 'mm' | (string & {});
  method: 'pipe_to_pipe_analytic' | (string & {});
  accuracy_class: 'exact-analytic' | 'approximate-capsule' | (string & {});
  error_bound_mm: number;
  source: PipeClearanceEndpoint;
  target: PipeClearanceEndpoint;
  /** 任一侧没有可量的直管身为 null（warning `no_straight_pipe`） */
  result: PipeClearanceResult | null;
  pairs_evaluated: number;
  warnings: string[];
  [key: string]: unknown;
};

/**
 * `GET /api/v1/spatial/pipe-clearance`：两条 BRAN 直管身之间的解析外表面净距（轴线与段外径取 `branch_query`，
 * 与 `/centerline` 同源）。不是 BRAN → 422 `precondition`。
 */
export function genModelV1PipeClearance(
  req: GenModelV1PipeClearanceRequest,
  options?: GenModelV1RequestOptions,
): Promise<PipeClearanceResponse> {
  return genModelV1Fetch<PipeClearanceResponse>('/api/v1/spatial/pipe-clearance', {
    ...options,
    query: {
      source_refno: toV1Refno(req.sourceRefno),
      target_refno: toV1Refno(req.targetRefno),
      source_segment: req.sourceSegment,
      target_segment: req.targetSegment,
      include_insulation: req.includeInsulation || undefined,
      source_insulation_mm: req.sourceInsulationMm,
      target_insulation_mm: req.targetInsulationMm,
    },
  });
}

/**
 * `GET /api/v1/meshes/{geo_hash}.mesh[?lod=1]` 的 URL（spec §4.11）。不发请求——网格由现有 DTX
 * 加载链自己 fetch + `parseMeshGeometry`（rkyv 原样直连，2026-09-09 拍板：不再经服务端
 * 转 GLB；`.glb` 口径服务端保留一个发布周期）。字符集不合法直接抛（服务端也会 400，
 * 这里省一次往返）。
 */
export function genModelV1MeshUrl(geoHash: string, baseUrl?: string, lod: 0 | 1 = 0): string {
  if (!isValidGeoHash(geoHash)) {
    throw new GenModelV1ApiError({
      code: 'bad_request',
      status: 400,
      path: '/api/v1/meshes',
      message: `geo_hash 只允许字母、数字与下划线（1–128 位）: ${geoHash}`,
    });
  }
  const path = `/api/v1/meshes/${geoHash}.mesh`;
  const url = baseUrl !== undefined ? joinUrl(baseUrl, path) : buildGenModelV1Url(path);
  // lod=1：生成时多产的显示用粗网格，没有就 404（前端负缓存，继续用原网格）
  return lod === 1 ? `${url}${url.includes('?') ? '&' : '?'}lod=1` : url;
}

// ---------------------------------------------------------------------------
// 名称口径增量对比（ADR-098，gen-model #133 / #134 / #136 / #137；spec §4.17）
// ---------------------------------------------------------------------------

/** `GET /api/v1/name-diff` 整库冷算默认留 120 s 预算（服务端 spawn_blocking 按会话扫描）。 */
export const NAME_DIFF_TIMEOUT_MS = 120_000;

export type NameDiffCategoryDto = 'added' | 'deleted' | 'modified' | 'unchanged';

export type NameDiffChangeKindDto = 'attr' | 'member' | 'order' | 'parent_moved' | 'moved' | 'ref';

export type NameDiffChangeDto = {
  kind: NameDiffChangeKindDto | (string & {});
  attr?: string | null;
  member_index?: number | null;
  from?: string | null;
  to?: string | null;
  text: string;
};

export type NameDiffUnitRefDto = {
  refno: string;
  noun: string;
  name: string;
};

export type NameDiffMovedFromDto = {
  owner: string | null;
  unit: NameDiffUnitRefDto | null;
};

export type NameDiffRowDto = {
  name: string;
  noun: string;
  category: NameDiffCategoryDto;
  old_refno: string | null;
  new_refno: string | null;
  renumbered: boolean;
  never_published: boolean;
  unit: NameDiffUnitRefDto | null;
  unit_scope?: 'no_unit' | 'unit_unnamed' | (string & {}) | null;
  changes: NameDiffChangeDto[];
  changes_truncated: boolean;
  renamed_from?: string | null;
  renamed_to?: string | null;
  moved_from?: NameDiffMovedFromDto | null;
  noun_changed?: boolean;
};

export type NameDiffUnitRowCountsDto = {
  added: number;
  deleted: number;
  modified: number;
  unchanged: number;
};

export type NameDiffUnitDto = {
  refno: string;
  noun: string;
  name: string;
  category: NameDiffCategoryDto;
  old_refno: string | null;
  new_refno: string | null;
  renumbered: boolean;
  never_published: boolean;
  renamed_from: string | null;
  renamed_to: string | null;
  baseline_sesno: number | null;
  baseline_source: string | null;
  baseline_problem: string | null;
  superseded_refno: string | null;
  changes: string[];
  row_counts: NameDiffUnitRowCountsDto;
};

export type NameDiffReadManifestRefDto = {
  repo: string;
  commit: string;
  path: string;
};

export type NameDiffRulesEchoDto = {
  auto_name_prefixes: string[];
  pure_metadata: 'stamps_only' | 'manifest' | (string & {});
  read_manifest: NameDiffReadManifestRefDto | null;
};

export type NameDiffCountsDto = {
  added: number;
  deleted: number;
  modified: number;
  unchanged: number;
  renumbered: number;
  never_published: number;
};

export type NameDiffDuplicateDto = {
  name: string;
  side: 'base' | 'target' | (string & {});
  refnos: string[];
};

export type NameDiffSameNameElsewhereDto = {
  name: string;
  dbnum: number;
  refno: string;
};

export type NameDiffSkippedDto = {
  unnamed: number;
  auto_named: number;
  unnamed_units: number;
};

export type NameDiffStatsDto = {
  base_elements: number;
  target_elements: number;
  candidates: number;
  compared: number;
  index_diff_ms: number;
  scan_ms: number;
  compare_ms: number;
  baseline_groups: number;
  non_unit_version_records: number;
};

export type NameDiffReportDto = {
  dbnum: number;
  baseline: 'sessions' | 'published' | (string & {});
  a: number | null;
  target_sesno: number;
  rules: NameDiffRulesEchoDto;
  counts: NameDiffCountsDto;
  units: NameDiffUnitDto[];
  stale_predecessors?: string[];
  rows: NameDiffRowDto[];
  duplicates: NameDiffDuplicateDto[];
  same_name_elsewhere: NameDiffSameNameElsewhereDto[];
  skipped: NameDiffSkippedDto;
  truncated: boolean;
  next_cursor: string | null;
  elapsed_ms: number;
  stats: NameDiffStatsDto;
  warnings?: string[];
};

export type GenModelV1NameDiffRequest = {
  dbnum: number;
  /** 显式两会话入口的基准会话号（须与 `b` 同给，且不得与 `from` 同给） */
  a?: number;
  /** 批次窗口入口的起点会话号（须与 `b` 同给，不得与 `a` 同给） */
  from?: number;
  /** 显式 / 窗口入口的目标会话号；均不给则为「以上一次提资为基准」的缺省入口 */
  b?: number;
  /** 范围节点（`a_b` / `a/b`） */
  refnos?: string[];
  categories?: NameDiffCategoryDto[];
  unchanged?: 'renumbered' | 'all' | 'none';
  rows?: boolean;
  limit?: number;
  cursor?: string;
};

/**
 * `GET /api/v1/name-diff`（ADR-098）：按 E3D `NAME` 原文配对构件、不看参考号；只读不落库。
 */
export function genModelV1NameDiff(
  req: GenModelV1NameDiffRequest,
  options?: GenModelV1RequestOptions,
): Promise<NameDiffReportDto> {
  const scopeList = (req.refnos ?? [])
    .map((token) => token.trim())
    .filter(Boolean)
    .map(toV1Refno);
  return genModelV1Fetch<NameDiffReportDto>('/api/v1/name-diff', {
    ...options,
    timeoutMs: options?.timeoutMs ?? NAME_DIFF_TIMEOUT_MS,
    query: {
      dbnum: req.dbnum,
      a: req.a,
      from: req.from,
      b: req.b,
      refno: scopeList.length > 0 ? scopeList.join(',') : undefined,
      category: req.categories && req.categories.length > 0 ? req.categories.join(',') : undefined,
      unchanged: req.unchanged,
      rows: req.rows === undefined ? undefined : req.rows ? '1' : '0',
      limit: req.limit,
      cursor: req.cursor,
    },
  });
}

// 增量筛选（spec §4.19）。时间为 [since, until)，翻页及切换口径沿用首查返回的 a/b。
export type GenModelV1IncrementViewRequest = {
  dbnum: number;
  site?: string;
  since?: string;
  until?: string;
  a?: number;
  from?: number;
  b?: number;
  by_name: boolean;
  by_unit: boolean;
  ignore_coordinate_roundoff?: boolean;
  limit?: number;
  cursor?: number;
};

export type IncrementViewItemDto = {
  name: string; noun: string; category: 'added' | 'deleted' | 'modified';
  old_refno: string | null; new_refno: string | null; reasons: string[];
};
export type IncrementViewReportDto = {
  dbnum: number; a: number | null; b: number | null; by_name: boolean; by_unit: boolean;
  first_save: string | null; last_save: string | null; sites: { name: string; refno: string; paired_refno?: string; previous_name?: string }[];
  total: number; added: number; deleted: number; modified: number; hidden_renumbered: number;
  hidden_coordinate_roundoff?: number;
  unassigned: number; items: IncrementViewItemDto[]; next_cursor: number | null; warnings: string[];
};

export function genModelV1IncrementView(
  req: GenModelV1IncrementViewRequest,
  options?: GenModelV1RequestOptions,
): Promise<IncrementViewReportDto> {
  return genModelV1Fetch<IncrementViewReportDto>('/api/v1/increment-view', {
    ...options,
    timeoutMs: options?.timeoutMs ?? 320_000,
    cache: 'no-store',
    query: { ...req, site: req.site?.trim() },
  });
}
