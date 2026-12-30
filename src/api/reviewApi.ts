// 校审管理 API 模块
// 提供编校审单、审核任务、确认记录的 CRUD 操作

import { normalizeTimestampMillis, normalizeWorkflowSteps } from './workflowStepNormalize';

import type { ReviewModelContext } from '@/components/review/reviewModelContext';
import type { SnapshotDimensionDocument } from '@/dimension';
import type { ComputationProvenance } from '@/measurement/domain/computationProvenance';

import { normalizeReviewClearanceSnapshot, type ReviewClearanceSnapshot } from '@/components/review/reviewClearanceSnapshot';
import { isReviewModelContext } from '@/components/review/reviewModelContext';
import {
  fromBackendRole,
  type AnnotationComment,
  type AnnotationReviewAction,
  type AnnotationReviewState,
  type AnnotationSeverity,
  type ReviewAttachment,
  type ReviewComponent,
  type ReviewTask,
  type User,
  UserRole,
} from '@/types/auth';
import { getBackendApiBaseUrl } from '@/utils/apiBase';
import { resolveReviewAssetUrl } from '@/utils/reviewAssetUrl';

export { normalizeWorkflowStep, normalizeWorkflowSteps } from './workflowStepNormalize';

// ============ 基础配置 ============

function getBaseUrl(): string {
  return getBackendApiBaseUrl({ fallbackUrl: 'http://localhost:3100' });
}

function getReviewWebBaseUrl(): string {
  const envBase = (import.meta.env as unknown as { VITE_REVIEW_WEB_BASE_URL?: string })
    .VITE_REVIEW_WEB_BASE_URL;
  if (envBase && envBase.trim()) return envBase.trim();
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return getBaseUrl();
}

const LEGACY_EMBED_IDENTITY_QUERY_KEYS = [
  'output_project',
  'project_id',
  'user_id',
  'role',
  'user_role',
  'workflow_role',
  'workflow_mode',
  'landing_role',
];

function buildTokenPrimaryEmbedUrl(options: {
  rawUrl?: string | null;
  relativePath?: string | null;
  token?: string | null;
  formId?: string | null;
}): string {
  const baseUrl = getReviewWebBaseUrl().replace(/\/$/, '');
  const fallbackPath = options.relativePath?.trim()
    ? (options.relativePath.startsWith('/') ? options.relativePath : `/${options.relativePath}`)
    : '/review/3d-view';
  const url = new URL(options.rawUrl?.trim() || fallbackPath, baseUrl);
  const params = new URLSearchParams(url.search);

  for (const key of LEGACY_EMBED_IDENTITY_QUERY_KEYS) {
    params.delete(key);
  }

  if (options.token?.trim()) {
    params.set('user_token', options.token.trim());
  }
  if (options.formId?.trim()) {
    params.set('form_id', options.formId.trim());
  }

  url.search = params.toString();
  return url.toString();
}

function getReviewWebSocketBaseUrl(): string | null {
  const env = import.meta.env as unknown as {
    VITE_REVIEW_WS_BASE_URL?: string;
    VITE_REVIEW_WEB_BASE_URL?: string;
  };

  const explicitWsBase = env.VITE_REVIEW_WS_BASE_URL?.trim();
  if (explicitWsBase) return explicitWsBase;

  const reviewWebBase = env.VITE_REVIEW_WEB_BASE_URL?.trim();
  if (reviewWebBase) return reviewWebBase;

  return null;
}

function toWebSocketBaseUrl(base: string): string {
  const normalized = base.replace(/\/$/, '');
  return normalized.startsWith('ws') ? normalized : normalized.replace(/^http/, 'ws');
}

// Token 存储 key
const TOKEN_STORAGE_KEY = 'review_auth_token';

/**
 * 获取存储的 JWT Token
 */
export function getAuthToken(): string | null {
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

/**
 * 设置 JWT Token
 */
export function setAuthToken(token: string): void {
  localStorage.setItem(TOKEN_STORAGE_KEY, token);
}

/**
 * 清除 JWT Token
 */
export function clearAuthToken(): void {
  localStorage.removeItem(TOKEN_STORAGE_KEY);
}

const DEFAULT_FETCH_TIMEOUT_MS = 12_000;

async function fetchJson<T>(
  path: string,
  init?: RequestInit,
  options?: { timeoutMs?: number },
): Promise<T> {
  const base = getBaseUrl().replace(/\/$/, '');
  const url = `${base}${path.startsWith('/') ? '' : '/'}${path}`;
  const controller = init?.signal ? null : new AbortController();
  const timeoutMs = options?.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const timeout = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  // 自动添加 Authorization Header（如果有 token）
  const token = getAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init?.headers as Record<string, string> || {}),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  let resp: Response;
  try {
    resp = await fetch(url, {
      ...init,
      headers,
      signal: init?.signal || controller?.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error(`${init?.method || 'GET'} ${url} 超时`);
    }
    throw error;
  } finally {
    if (timeout) clearTimeout(timeout);
  }

  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    const trimmed = text.trim();
    if (trimmed) {
      try {
        throw buildReviewApiHttpError(resp, JSON.parse(trimmed), trimmed);
      } catch (error) {
        if (error instanceof ReviewApiHttpError) {
          throw error;
        }
      }
    }
    throw buildReviewApiHttpError(resp, undefined, trimmed || `HTTP ${resp.status} ${resp.statusText}`);
  }

  return (await resp.json()) as T;
}

// ============ 类型定义 ============

export type ReviewTaskCreateRequest = {
  title: string;
  description?: string;
  modelName: string;
  /** 校核人（第二段）。外部流程由 PMS 指定，可以不传。 */
  checkerId?: string;
  /** 审核人（第三段）。外部流程由 PMS 指定，可以不传。 */
  approverId?: string;
  /** 兼容旧接口字段（语义同 checkerId） */
  reviewerId?: string;
  /** 外部已创建单据时传入，后端会沿用；不传则由后端生成 */
  formId?: string;
  priority: ReviewTask['priority'];
  components: ReviewComponent[];
  dueDate?: number;
  attachments?: ReviewAttachment[];
};

export type ReviewTaskUpdateRequest = {
  title?: string;
  description?: string;
  priority?: ReviewTask['priority'];
  components?: ReviewComponent[];
  dueDate?: number | null;
  attachments?: ReviewAttachment[];
};

export type ReviewTaskListResponse = {
  success: boolean;
  tasks: ReviewTask[];
  total: number;
  error_message?: string;
};

export type ReviewTaskResponse = {
  success: boolean;
  task?: ReviewTask;
  error_message?: string;
};

export type ReviewActionResponse = {
  success: boolean;
  message?: string;
  error_message?: string;
  errorCode?: string;
  errorMessage?: string;
  annotationCheck?: ReviewAnnotationCheckResult;
};

export type EmbedUrlResponse = {
  code: number;
  message: string;
  data?: {
    relative_path?: string;
    relativePath?: string;
    token?: string;
    query?: {
      form_id?: string;
      formId?: string;
      is_reviewer?: boolean;
      isReviewer?: boolean;
    };
  };
  url?: string;
};

export type CachePreloadResponse = {
  code: number;
  message: string;
  data?: {
    task_id?: string;
  };
};

export type ReviewSnapshotAnnotationPayload = Record<string, unknown> & {
  id: string;
  reviewState?: AnnotationReviewState;
  severity?: AnnotationSeverity;
};

export type ReviewSnapshotMeasurementPoint = {
  entityId: string;
  worldPos: [number, number, number];
};

export type ReviewSnapshotMeasurementPayload = {
  id: string;
  /** Historical records may carry retired or extension kinds. */
  kind?: string;
  origin?: ReviewSnapshotMeasurementPoint;
  corner?: ReviewSnapshotMeasurementPoint;
  target?: ReviewSnapshotMeasurementPoint;
  visible?: boolean;
  approximate?: boolean;
  source?: 'classic' | 'xeokit' | 'replay';
  provenance?: ComputationProvenance;
  createdAt?: number;
  sourceAnnotationId?: string;
  sourceAnnotationType?: string;
  formId?: string;
  [key: string]: unknown;
};

// 确认记录类型
/**
 * 确认记录——序列化到后端的批注快照。
 *
 * 各 annotation 数组保持 `unknown[]` 是有意设计：
 * 后端存储的历史记录结构可能与当前前端 Store 类型
 * （AnnotationRecord / CloudAnnotationRecord 等）有差异，
 * 强制替换会导致反序列化旧记录时类型断言失败。
 * 写入侧通过 `buildReviewConfirmSnapshotPayload` 保证类型安全。
 */
export type ConfirmedRecordData = {
  clearanceSnapshot?: ReviewClearanceSnapshot;
  recordBaseRevision?: string;
  recordRevision?: string;
  currentNode?: string;
  operatorId?: string;
  modelContext?: ReviewModelContext;
  id?: string;
  taskId: string;
  formId?: string;
  type: 'batch';
  annotations: ReviewSnapshotAnnotationPayload[];
  cloudAnnotations: ReviewSnapshotAnnotationPayload[];
  rectAnnotations: ReviewSnapshotAnnotationPayload[];
  obbAnnotations?: ReviewSnapshotAnnotationPayload[];
  measurements: ReviewSnapshotMeasurementPayload[];
  dimensionDocument?: SnapshotDimensionDocument;
  dimensionDocumentBaseVersion?: number;
  dimensionDocumentVersion?: number;
  note: string;
};

export type ConfirmedRecordResponse = {
  success: boolean;
  record?: ConfirmedRecordData & { id: string; confirmedAt: number };
  records?: (ConfirmedRecordData & { id: string; confirmedAt: number })[];
  error_message?: string;
};

// 审核历史类型
export type ReviewHistoryItem = {
  id: string;
  taskId: string;
  action: 'created' | 'submitted' | 'in_review' | 'approved' | 'rejected' | 'cancelled';
  userId: string;
  userName: string;
  comment?: string;
  timestamp: number;
};

export type ReviewHistoryResponse = {
  success: boolean;
  history: ReviewHistoryItem[];
  error_message?: string;
};

// 工作流历史响应类型
export type WorkflowHistoryResponse = {
  success: boolean;
  currentNode: string;
  currentNodeName: string;
  history: {
    node: string;
    action: string;
    operatorId: string;
    operatorName: string;
    comment?: string;
    timestamp: number;
  }[];
  error_message?: string;
};

export type WorkflowSyncActor = {
  id: string;
  name: string;
  roles: string;
};

export type WorkflowAnnotationCommentData = {
  id: string;
  annotationId: string;
  annotationType: string;
  authorId: string;
  authorName: string;
  authorRole: string;
  content: string;
  replyToId?: string;
  createdAt: string;
};

export type WorkflowRecordData = {
  clearanceSnapshot?: ReviewClearanceSnapshot;
  recordRevision?: string;
  formId?: string;
  currentNode?: string;
  operatorId?: string;
  modelContext?: ReviewModelContext;
  id: string;
  taskId: string;
  type: string;
  annotations: ReviewSnapshotAnnotationPayload[];
  cloudAnnotations: ReviewSnapshotAnnotationPayload[];
  rectAnnotations: ReviewSnapshotAnnotationPayload[];
  obbAnnotations: ReviewSnapshotAnnotationPayload[];
  measurements: ReviewSnapshotMeasurementPayload[];
  dimensionDocument?: SnapshotDimensionDocument;
  dimensionDocumentVersion?: number;
  note: string;
  confirmedAt: string;
};

export type WorkflowNextStepDetail = {
  node: string;
  roles: string;
  assigneeId: string;
  assigneeName: string;
};

export type WorkflowSyncData = {
  detailsUnavailable?: boolean;
  title?: string;
  models: (string | Record<string, unknown>)[];
  taskId?: string;
  records: WorkflowRecordData[];
  annotationComments: WorkflowAnnotationCommentData[];
  attachments: ReviewAttachment[];
  formExists?: boolean;
  formStatus?: string;
  taskCreated?: boolean;
  currentNode?: string;
  taskStatus?: string;
  nextStepDetail?: WorkflowNextStepDetail;
  annotationStates?: AnnotationReviewStateView[];
  returned?: boolean;
  returnReason?: string;
  lastAction?: string;
};

export type WorkflowSyncResponse = {
  code: number;
  message: string;
  title?: string;
  data?: WorkflowSyncData;
};

export type WorkflowVerifyNextStep = {
  assigneeId: string;
  name: string;
  roles: string;
};

export type WorkflowVerifyRequest = {
  formId: string;
  token: string;
  action: 'active' | 'agree' | 'return' | 'stop';
  actor: WorkflowSyncActor;
  nextStep?: WorkflowVerifyNextStep | null;
  comments?: string;
  metadata?: Record<string, unknown> | null;
};

export type WorkflowVerifyData = {
  passed: boolean;
  action: string;
  blockCode?: string;
  currentNode: string;
  taskStatus: string;
  nextStep?: string;
  actorId?: string;
  ownerId?: string;
  ownerSource?: string;
  expectedNextNode?: string;
  requestedNextStep?: WorkflowVerifyNextStep;
  reason: string;
  recommendedAction: 'proceed' | 'return' | 'block';
};

export type WorkflowVerifyResponse = {
  code: number;
  message: string;
  data?: WorkflowVerifyData;
  errorCode?: string;
  annotationCheck?: ReviewAnnotationCheckResult;
};

export type ReviewAnnotationCheckRequest = {
  taskId?: string;
  formId?: string;
  currentNode?: string;
  intent?: 'submit_next';
  includedTypes?: ('text' | 'cloud' | 'rect' | 'obb')[];
  token?: string;
};

export type ReviewAnnotationCheckSummary = {
  total: number;
  open: number;
  pendingReview: number;
  approved: number;
  rejected: number;
};

export type ReviewAnnotationCheckBlocker = {
  annotationId: string;
  annotationType: 'text' | 'cloud' | 'rect';
  title?: string;
  description?: string;
  stateCode: 'open' | 'pending_review' | 'approved' | 'rejected';
  stateLabel: string;
  refnos: string[];
  updatedAt?: number;
  updatedByName?: string;
  updatedByRole?: string;
  note?: string;
};

export type ReviewAnnotationCheckResult = {
  passed: boolean;
  recommendedAction: 'submit' | 'return' | 'block';
  currentNode: string;
  summary: ReviewAnnotationCheckSummary;
  blockers: ReviewAnnotationCheckBlocker[];
  message: string;
};

export type ReviewAnnotationCheckResponse = {
  success: boolean;
  data?: ReviewAnnotationCheckResult;
  errorCode?: string;
  errorMessage?: string;
};

export type WorkflowSyncQueryRequest = {
  formId: string;
  token: string;
  actor: WorkflowSyncActor;
};

export type WorkflowSyncMutationRequest = WorkflowSyncQueryRequest & {
  action: 'active' | 'agree' | 'return' | 'stop';
  nextStep?: WorkflowVerifyNextStep | null;
  comments?: string;
  metadata?: Record<string, unknown> | null;
};

type RawWorkflowAnnotationCommentData = {
  id?: string;
  annotation_id?: string;
  annotationId?: string;
  annotation_type?: string;
  annotationType?: string;
  author_id?: string;
  authorId?: string;
  author_name?: string;
  authorName?: string;
  author_role?: string;
  authorRole?: string;
  content?: string;
  reply_to_id?: string;
  replyToId?: string;
  created_at?: string;
  createdAt?: string;
};

type RawWorkflowRecordData = {
  recordRevision?: unknown;
  record_revision?: unknown;
  formId?: string;
  form_id?: string;
  currentNode?: string;
  current_node?: string;
  operatorId?: string;
  operator_id?: string;
  modelContext?: unknown;
  model_context?: unknown;
  id?: string;
  task_id?: string;
  taskId?: string;
  type?: string;
  annotations?: unknown[];
  cloud_annotations?: unknown[];
  cloudAnnotations?: unknown[];
  rect_annotations?: unknown[];
  rectAnnotations?: unknown[];
  obb_annotations?: unknown[];
  obbAnnotations?: unknown[];
  measurements?: unknown[];
  dimension_document?: unknown;
  dimensionDocument?: unknown;
  dimension_document_version?: unknown;
  dimensionDocumentVersion?: unknown;
  note?: string;
  confirmed_at?: string;
  confirmedAt?: string;
};

type RawWorkflowNextStepDetail = {
  node?: string;
  roles?: string;
  assignee_id?: string;
  assigneeId?: string;
  assignee_name?: string;
  assigneeName?: string;
};

type RawWorkflowSyncData = {
  details_unavailable?: boolean;
  detailsUnavailable?: boolean;
  title?: string;
  models?: (string | Record<string, unknown>)[];
  task_id?: string;
  taskId?: string;
  records?: RawWorkflowRecordData[];
  annotation_comments?: RawWorkflowAnnotationCommentData[];
  annotationComments?: RawWorkflowAnnotationCommentData[];
  annotation_states?: AnnotationReviewStateView[];
  annotationStates?: AnnotationReviewStateView[];
  attachments?: (Partial<ReviewAttachment> & Record<string, unknown>)[];
  form_exists?: boolean;
  formExists?: boolean;
  form_status?: string;
  formStatus?: string;
  task_created?: boolean;
  taskCreated?: boolean;
  current_node?: string;
  currentNode?: string;
  task_status?: string;
  taskStatus?: string;
  returned?: boolean;
  return_reason?: string;
  returnReason?: string;
  last_action?: string;
  lastAction?: string;
  next_step_detail?: RawWorkflowNextStepDetail;
  nextStepDetail?: RawWorkflowNextStepDetail;
};

type RawWorkflowSyncResponse = {
  code?: number;
  message?: string;
  title?: string;
  data?: RawWorkflowSyncData;
};

type RawWorkflowVerifyData = {
  passed?: boolean;
  action?: string;
  block_code?: string;
  blockCode?: string;
  current_node?: string;
  currentNode?: string;
  task_status?: string;
  taskStatus?: string;
  next_step?: string;
  nextStep?: string;
  actor_id?: string;
  actorId?: string;
  owner_id?: string;
  ownerId?: string;
  owner_source?: string;
  ownerSource?: string;
  expected_next_node?: string;
  expectedNextNode?: string;
  requested_next_step?: RawWorkflowVerifyNextStep;
  requestedNextStep?: RawWorkflowVerifyNextStep;
  reason?: string;
  recommended_action?: 'proceed' | 'return' | 'block';
  recommendedAction?: 'proceed' | 'return' | 'block';
};

type RawWorkflowVerifyNextStep = {
  assignee_id?: string;
  assigneeId?: string;
  name?: string;
  roles?: string;
};

type RawWorkflowVerifyResponse = {
  code?: number;
  message?: string;
  data?: RawWorkflowVerifyData;
  error_code?: string;
  errorCode?: string;
  annotation_check?: RawReviewAnnotationCheckResult;
  annotationCheck?: RawReviewAnnotationCheckResult;
};

type RawReviewAnnotationCheckSummary = {
  total?: number;
  open?: number;
  pending_review?: number;
  pendingReview?: number;
  approved?: number;
  rejected?: number;
};

type RawReviewAnnotationCheckBlocker = {
  annotation_id?: string;
  annotationId?: string;
  annotation_type?: 'text' | 'cloud' | 'rect';
  annotationType?: 'text' | 'cloud' | 'rect';
  title?: string;
  description?: string;
  state_code?: 'open' | 'pending_review' | 'approved' | 'rejected';
  stateCode?: 'open' | 'pending_review' | 'approved' | 'rejected';
  state_label?: string;
  stateLabel?: string;
  refnos?: string[];
  updated_at?: number;
  updatedAt?: number;
  updated_by_name?: string;
  updatedByName?: string;
  updated_by_role?: string;
  updatedByRole?: string;
  note?: string;
};

type RawReviewAnnotationCheckResult = {
  passed?: boolean;
  recommended_action?: 'submit' | 'return' | 'block';
  recommendedAction?: 'submit' | 'return' | 'block';
  current_node?: string;
  currentNode?: string;
  summary?: RawReviewAnnotationCheckSummary;
  blockers?: RawReviewAnnotationCheckBlocker[];
  message?: string;
};

type RawReviewAnnotationCheckResponse = {
  success?: boolean;
  data?: RawReviewAnnotationCheckResult;
  error_code?: string;
  errorCode?: string;
  error_message?: string;
  errorMessage?: string;
};

type RawReviewApiErrorPayload = RawReviewAnnotationCheckResponse & {
  message?: string;
  annotation_check?: RawReviewAnnotationCheckResult;
  annotationCheck?: RawReviewAnnotationCheckResult;
};

export class ReviewApiHttpError extends Error {
  status: number;
  statusText: string;
  errorCode?: string;
  errorMessage?: string;
  annotationCheck?: ReviewAnnotationCheckResult;
  responseBody?: unknown;

  constructor(options: {
    status: number;
    statusText: string;
    message: string;
    errorCode?: string;
    errorMessage?: string;
    annotationCheck?: ReviewAnnotationCheckResult;
    responseBody?: unknown;
  }) {
    super(options.message);
    this.name = 'ReviewApiHttpError';
    this.status = options.status;
    this.statusText = options.statusText;
    this.errorCode = options.errorCode;
    this.errorMessage = options.errorMessage;
    this.annotationCheck = options.annotationCheck;
    this.responseBody = options.responseBody;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeReviewAnnotationCheckResult(
  raw?: RawReviewAnnotationCheckResult
): ReviewAnnotationCheckResult | undefined {
  if (!raw) return undefined;

  const summary = raw.summary;
  return {
    passed: raw.passed === true,
    recommendedAction: raw.recommendedAction || raw.recommended_action || 'block',
    currentNode: raw.currentNode || raw.current_node || '',
    summary: {
      total: typeof summary?.total === 'number' ? summary.total : 0,
      open: typeof summary?.open === 'number' ? summary.open : 0,
      pendingReview: typeof summary?.pendingReview === 'number'
        ? summary.pendingReview
        : typeof summary?.pending_review === 'number'
          ? summary.pending_review
          : 0,
      approved: typeof summary?.approved === 'number' ? summary.approved : 0,
      rejected: typeof summary?.rejected === 'number' ? summary.rejected : 0,
    },
    blockers: Array.isArray(raw.blockers)
      ? raw.blockers.map((blocker) => ({
        annotationId: blocker.annotationId || blocker.annotation_id || '',
        annotationType: blocker.annotationType || blocker.annotation_type || 'text',
        title: blocker.title?.trim() || undefined,
        description: blocker.description?.trim() || undefined,
        stateCode: blocker.stateCode || blocker.state_code || 'open',
        stateLabel: blocker.stateLabel || blocker.state_label || '',
        refnos: Array.isArray(blocker.refnos) ? blocker.refnos : [],
        updatedAt: typeof blocker.updatedAt === 'number'
          ? blocker.updatedAt
          : typeof blocker.updated_at === 'number'
            ? blocker.updated_at
            : undefined,
        updatedByName: blocker.updatedByName || blocker.updated_by_name || undefined,
        updatedByRole: blocker.updatedByRole || blocker.updated_by_role || undefined,
        note: blocker.note?.trim() || undefined,
      }))
      : [],
    message: raw.message || '',
  };
}

function buildReviewApiHttpError(
  response: Response,
  payload: unknown,
  fallbackText: string
): ReviewApiHttpError {
  const raw = isPlainObject(payload) ? payload as RawReviewApiErrorPayload : undefined;
  const errorCode = raw?.errorCode || raw?.error_code || undefined;
  const errorMessage = raw?.errorMessage || raw?.error_message || raw?.message || undefined;
  const annotationCheck = normalizeReviewAnnotationCheckResult(
    raw?.annotationCheck
    || raw?.annotation_check
    || (errorCode === 'ANNOTATION_CHECK_FAILED' ? raw?.data : undefined)
  );
  const message = errorMessage || fallbackText || `HTTP ${response.status} ${response.statusText}`;

  return new ReviewApiHttpError({
    status: response.status,
    statusText: response.statusText,
    message,
    errorCode,
    errorMessage,
    annotationCheck,
    responseBody: payload,
  });
}

/** 后端报错里的负责人字段名 → 界面上的节点叫法。`approver` 同时是审核（sh）和批准（pz）两个节点的负责人字段。 */
const REVIEW_OWNER_SOURCE_LABELS: Record<string, string> = {
  requester: '编制',
  checker: '校对',
  reviewer: '校对',
  approver: '审核·批准',
};

const REVIEW_OWNER_MISMATCH_PATTERN = /不是\s*(requester|checker|reviewer|approver)\s*节点负责人\s*([^\s，。,；;]+)/;

/**
 * 操作者不是当前节点负责人时，后端回「…不是 {字段名} 节点负责人 {负责人}」
 * （保存确认记录与 `workflow/sync` 都是这个形状）。字段名换成节点叫法，负责人用后端给的；
 * 消息里没带负责人就原样返回。
 */
function localizeReviewApiMessage(message: string): string {
  const matched = REVIEW_OWNER_MISMATCH_PATTERN.exec(message);
  if (!matched) return message;
  const [, ownerSource, ownerId] = matched;
  return `当前节点（${REVIEW_OWNER_SOURCE_LABELS[ownerSource!]}）负责人是 ${ownerId}`;
}

export function getReviewApiErrorMessage(error: unknown, fallbackMessage: string): string {
  if (error instanceof ReviewApiHttpError) {
    return localizeReviewApiMessage(error.errorMessage || error.message || fallbackMessage);
  }
  if (error instanceof Error && error.message.trim()) {
    return localizeReviewApiMessage(error.message);
  }
  return fallbackMessage;
}

export function getReviewEvidenceSaveErrorMessage(
  error: unknown,
  fallbackMessage: string,
): string {
  if (error instanceof ReviewApiHttpError) {
    const responseBody = isPlainObject(error.responseBody) ? error.responseBody : undefined;
    const businessMessage = responseBody?.error_message || responseBody?.errorMessage;
    // 后端上下文切换 / 超时类错误（如 review.ensure_context 超时）无论以哪种状态码返回，
    // 都翻译成可重试的友好提示，避免把 review.ensure_context 超时(10000ms) 这类原始信息直接抛给用户。
    if (typeof businessMessage === 'string' && /ensure_context|上下文切换|超时|timed?\s*out|timeout/i.test(businessMessage)) {
      return '保存超时，请重试；服务器繁忙或网络较慢，你的批注仍保留';
    }
    if (error.status < 500 && typeof businessMessage === 'string' && businessMessage.trim()) {
      return localizeReviewApiMessage(businessMessage.trim());
    }
    if (error.status === 504) {
      return '校审服务暂时不可用，未保存证据仍已保留，请稍后重试';
    }
    if (error.status === 503) {
      return '校审服务正在恢复，请稍后重试';
    }
    if (error.status >= 500) {
      return '保存超时，请重试；服务器繁忙或网络较慢，你的批注仍保留';
    }
  }
  if (error instanceof Error && /超时|timeout|timed out|aborted/i.test(error.message)) {
    return '保存请求超时，当前批注未丢失';
  }
  return getReviewApiErrorMessage(error, fallbackMessage);
}

export function getReviewAnnotationCheckFromError(
  error: unknown
): ReviewAnnotationCheckResult | undefined {
  return error instanceof ReviewApiHttpError ? error.annotationCheck : undefined;
}

function normalizeWorkflowAttachment(raw: Partial<ReviewAttachment> & Record<string, unknown>): ReviewAttachment {
  return normalizeReviewAttachment(raw as Record<string, unknown>);
}

function normalizeReviewAnnotationCheckResponse(
  raw: RawReviewAnnotationCheckResponse
): ReviewAnnotationCheckResponse {
  return {
    success: raw.success === true,
    data: normalizeReviewAnnotationCheckResult(raw.data),
    errorCode: raw.errorCode || raw.error_code || undefined,
    errorMessage: raw.errorMessage || raw.error_message || undefined,
  };
}

function normalizeWorkflowSyncResponse(raw: RawWorkflowSyncResponse): WorkflowSyncResponse {
  const data = raw.data;
  return {
    code: typeof raw.code === 'number' ? raw.code : 0,
    message: raw.message || '',
    title: raw.title,
    data: data ? {
      ...((data.detailsUnavailable ?? data.details_unavailable) === true ? { detailsUnavailable: true } : {}),
      title: data.title,
      models: Array.isArray(data.models) ? data.models : [],
      taskId: data.taskId || data.task_id,
      records: Array.isArray(data.records)
        ? data.records.map((record): WorkflowRecordData => {
          const normalized = normalizeConfirmedRecord(record);
          return {
            ...normalized,
            obbAnnotations: normalized.obbAnnotations ?? [],
            id: unwrapRecordIdDebugShape(record.id || ''),
            type: String(record.type || 'batch'),
            confirmedAt: String(record.confirmedAt || record.confirmed_at || ''),
          };
        })
        : [],
      annotationComments: Array.isArray(data.annotationComments)
        ? data.annotationComments.map((comment) => ({
          id: unwrapRecordIdDebugShape(comment.id || ''),
          annotationId: String(comment.annotationId || comment.annotation_id || ''),
          annotationType: String(comment.annotationType || comment.annotation_type || ''),
          authorId: String(comment.authorId || comment.author_id || ''),
          authorName: String(comment.authorName || comment.author_name || ''),
          authorRole: String(comment.authorRole || comment.author_role || ''),
          content: String(comment.content || ''),
          replyToId: comment.replyToId || comment.reply_to_id,
          createdAt: String(comment.createdAt || comment.created_at || ''),
        }))
        : Array.isArray(data.annotation_comments)
          ? data.annotation_comments.map((comment) => ({
            id: unwrapRecordIdDebugShape(comment.id || ''),
            annotationId: String(comment.annotationId || comment.annotation_id || ''),
            annotationType: String(comment.annotationType || comment.annotation_type || ''),
            authorId: String(comment.authorId || comment.author_id || ''),
            authorName: String(comment.authorName || comment.author_name || ''),
            authorRole: String(comment.authorRole || comment.author_role || ''),
            content: String(comment.content || ''),
            replyToId: comment.replyToId || comment.reply_to_id,
            createdAt: String(comment.createdAt || comment.created_at || ''),
          }))
          : [],
      attachments: Array.isArray(data.attachments)
        ? data.attachments.map((attachment) => normalizeWorkflowAttachment(attachment))
        : [],
      annotationStates: Array.isArray(data.annotationStates)
        ? data.annotationStates
        : Array.isArray(data.annotation_states)
          ? data.annotation_states
          : undefined,
      formExists: data.formExists ?? data.form_exists,
      formStatus: data.formStatus || data.form_status,
      taskCreated: data.taskCreated ?? data.task_created,
      currentNode: data.currentNode || data.current_node,
      taskStatus: data.taskStatus || data.task_status,
      returned: typeof data.returned === 'boolean' ? data.returned : undefined,
      returnReason: data.returnReason || data.return_reason,
      lastAction: data.lastAction || data.last_action,
      nextStepDetail: normalizeWorkflowNextStepDetail(
        data.nextStepDetail || data.next_step_detail
      ),
    } : undefined,
  };
}

function normalizeWorkflowNextStepDetail(
  raw: RawWorkflowNextStepDetail | null | undefined
): WorkflowNextStepDetail | undefined {
  if (!raw) return undefined;
  const node = raw.node || '';
  const assigneeId = raw.assigneeId || raw.assignee_id || '';
  if (!node && !assigneeId) return undefined;
  return {
    node,
    roles: raw.roles || node,
    assigneeId,
    assigneeName: raw.assigneeName || raw.assignee_name || assigneeId,
  };
}

function normalizeWorkflowVerifyNextStep(
  raw: RawWorkflowVerifyNextStep | null | undefined
): WorkflowVerifyNextStep | undefined {
  if (!raw) return undefined;
  const assigneeId = raw.assigneeId || raw.assignee_id || '';
  const roles = raw.roles || '';
  if (!assigneeId && !roles) return undefined;
  return {
    assigneeId,
    name: raw.name || assigneeId,
    roles,
  };
}

function normalizeWorkflowVerifyResponse(raw: RawWorkflowVerifyResponse): WorkflowVerifyResponse {
  const data = raw.data;
  return {
    code: typeof raw.code === 'number' ? raw.code : 0,
    message: raw.message || '',
    data: data ? {
      passed: data.passed === true,
      action: data.action || '',
      blockCode: data.blockCode || data.block_code || undefined,
      currentNode: data.currentNode || data.current_node || '',
      taskStatus: data.taskStatus || data.task_status || '',
      nextStep: data.nextStep || data.next_step || undefined,
      actorId: data.actorId || data.actor_id || undefined,
      ownerId: data.ownerId || data.owner_id || undefined,
      ownerSource: data.ownerSource || data.owner_source || undefined,
      expectedNextNode: data.expectedNextNode || data.expected_next_node || undefined,
      requestedNextStep: normalizeWorkflowVerifyNextStep(
        data.requestedNextStep || data.requested_next_step
      ),
      reason: data.reason || '',
      recommendedAction: data.recommendedAction || data.recommended_action || 'block',
    } : undefined,
    errorCode: raw.errorCode || raw.error_code || undefined,
    annotationCheck: normalizeReviewAnnotationCheckResult(
      raw.annotationCheck || raw.annotation_check
    ),
  };
}

// 用户列表响应
export type UserListResponse = {
  success: boolean;
  users: User[];
  error_message?: string;
};

// ============ 编校审单 API ============

/**
 * 创建编校审单
 * POST /api/review/tasks
 */
export async function reviewTaskCreate(
  request: ReviewTaskCreateRequest
): Promise<ReviewTaskResponse> {
  return await fetchJson<ReviewTaskResponse>('/api/review/tasks', {
    method: 'POST',
    body: JSON.stringify(request),
  }, { timeoutMs: 30_000 });
}

/**
 * 获取编校审单列表
 * GET /api/review/tasks
 * 支持筛选参数
 */
export async function reviewTaskGetList(options?: {
  status?: ReviewTask['status'] | 'all';
  priority?: ReviewTask['priority'] | 'all';
  requesterId?: string;
  checkerId?: string;
  approverId?: string;
  reviewerId?: string;
  formId?: string;
  limit?: number;
  offset?: number;
}): Promise<ReviewTaskListResponse> {
  const params = new URLSearchParams();
  if (options?.status && options.status !== 'all') params.set('status', options.status);
  if (options?.priority && options.priority !== 'all') params.set('priority', options.priority);
  if (options?.requesterId) params.set('requester_id', options.requesterId);
  if (options?.checkerId) params.set('checker_id', options.checkerId);
  if (options?.approverId) params.set('approver_id', options.approverId);
  if (options?.reviewerId) params.set('reviewer_id', options.reviewerId);
  if (options?.formId) params.set('form_id', options.formId);
  if (options?.limit) params.set('limit', String(options.limit));
  if (options?.offset) params.set('offset', String(options.offset));

  const query = params.toString();
  const path = query ? `/api/review/tasks?${query}` : '/api/review/tasks';
  const response = await fetchJson<ReviewTaskListResponse & { data?: ReviewTask[] }>(path);
  const rawTasks = Array.isArray(response.tasks)
    ? response.tasks
    : Array.isArray(response.data)
      ? response.data
      : [];
  return {
    ...response,
    tasks: rawTasks.map((task) => normalizeReviewTask(task as unknown as Record<string, unknown>)),
  };
}

/**
 * 获取单个编校审单详情
 * GET /api/review/tasks/{taskId}
 */
export async function reviewTaskGetById(taskId: string): Promise<ReviewTaskResponse> {
  const response = await fetchJson<ReviewTaskResponse>(`/api/review/tasks/${encodeURIComponent(taskId)}`);
  const normalizedTask = response.task && typeof response.task === 'object'
    ? normalizeReviewTask(response.task as Record<string, unknown>)
    : response.task;
  return {
    ...response,
    task: normalizedTask,
  };
}

/**
 * 更新编校审单
 * PATCH /api/review/tasks/{taskId}
 */
export async function reviewTaskUpdate(
  taskId: string,
  request: ReviewTaskUpdateRequest
): Promise<ReviewTaskResponse> {
  return await fetchJson<ReviewTaskResponse>(`/api/review/tasks/${encodeURIComponent(taskId)}`, {
    method: 'PATCH',
    body: JSON.stringify(request),
  });
}

/**
 * 删除编校审单
 * DELETE /api/review/tasks/{taskId}
 */
export async function reviewTaskDelete(taskId: string): Promise<ReviewActionResponse> {
  return await fetchJson<ReviewActionResponse>(`/api/review/tasks/${encodeURIComponent(taskId)}`, {
    method: 'DELETE',
  });
}

// ============ 审核操作 API ============

/**
 * 开始审核
 * POST /api/review/tasks/{taskId}/start-review
 */
export async function reviewTaskStartReview(taskId: string): Promise<ReviewActionResponse> {
  return await fetchJson<ReviewActionResponse>(
    `/api/review/tasks/${encodeURIComponent(taskId)}/start-review`,
    { method: 'POST' }
  );
}

/**
 * 通过审核
 * POST /api/review/tasks/{taskId}/approve
 */
export async function reviewTaskApprove(
  taskId: string,
  comment?: string
): Promise<ReviewActionResponse> {
  return await fetchJson<ReviewActionResponse>(
    `/api/review/tasks/${encodeURIComponent(taskId)}/approve`,
    {
      method: 'POST',
      body: JSON.stringify({ comment }),
    }
  );
}

/**
 * 驳回审核
 * POST /api/review/tasks/{taskId}/reject
 */
export async function reviewTaskReject(
  taskId: string,
  comment: string
): Promise<ReviewActionResponse> {
  return await fetchJson<ReviewActionResponse>(
    `/api/review/tasks/${encodeURIComponent(taskId)}/reject`,
    {
      method: 'POST',
      body: JSON.stringify({ comment }),
    }
  );
}

/**
 * 取消编校审单
 * POST /api/review/tasks/{taskId}/cancel
 */
export async function reviewTaskCancel(
  taskId: string,
  reason?: string
): Promise<ReviewActionResponse> {
  return await fetchJson<ReviewActionResponse>(
    `/api/review/tasks/${encodeURIComponent(taskId)}/cancel`,
    {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }
  );
}

// ============ 多级审批流程 API ============

/**
 * 提交到下一节点
 * POST /api/review/tasks/{taskId}/submit
 */
export async function reviewTaskSubmitToNext(
  taskId: string,
  comment?: string
): Promise<ReviewActionResponse> {
  return await fetchJson<ReviewActionResponse>(
    `/api/review/tasks/${encodeURIComponent(taskId)}/submit`,
    {
      method: 'POST',
      body: JSON.stringify({ comment }),
    }
  );
}

/**
 * 驳回到指定节点
 * POST /api/review/tasks/{taskId}/return
 */
export async function reviewTaskReturn(
  taskId: string,
  targetNode: string,
  reason: string
): Promise<ReviewActionResponse> {
  return await fetchJson<ReviewActionResponse>(
    `/api/review/tasks/${encodeURIComponent(taskId)}/return`,
    {
      method: 'POST',
      body: JSON.stringify({ targetNode, reason }),
    }
  );
}

/**
 * 获取工作流历史
 * GET /api/review/tasks/{taskId}/workflow
 */
export async function reviewTaskGetWorkflow(
  taskId: string
): Promise<WorkflowHistoryResponse> {
  const response = await fetchJson<WorkflowHistoryResponse>(
    `/api/review/tasks/${encodeURIComponent(taskId)}/workflow`
  );
  // 后端把每步 timestamp 序列化成 "YYYY-MM-DD HH:MM:SS"，与任务对象上的 workflowHistory 走同一归一（#86 T5）
  return {
    ...response,
    history: normalizeWorkflowSteps(response.history),
  };
}

// ============ 外部校审集成 API ============

/**
 * 向模型中心申请嵌入页地址。
 * @param workflowRole 本单据上为当前用户指定的工作流角色（sj/jd/sh/pz/admin），非账号固定角色
 */
export async function reviewGetEmbedUrl(
  projectId: string,
  userId: string,
  workflowRole?: string | null,
): Promise<{ url: string }> {
  const payload: Record<string, string> = {
    project_id: projectId,
    user_id: userId,
  };
  const normalizedRole = workflowRole?.trim();
  if (normalizedRole) {
    payload.workflow_role = normalizedRole;
    payload.role = normalizedRole;
  }
  const response = await fetchJson<EmbedUrlResponse>('/api/review/embed-url', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  if (response.url) {
    return {
      url: buildTokenPrimaryEmbedUrl({
        rawUrl: response.url,
        formId: response.data?.query?.form_id || response.data?.query?.formId || null,
      }),
    };
  }

  if (response.code !== 200 && response.code !== 0) {
    throw new Error(response.message || '获取校审地址失败');
  }

  const data = response.data;
  if (!data?.token) {
    throw new Error('校审地址缺少凭证信息');
  }

  const relativePath = data.relative_path || data.relativePath || '';
  if (!relativePath) {
    throw new Error('校审地址缺少路径信息');
  }

  return {
    url: buildTokenPrimaryEmbedUrl({
      relativePath,
      token: data.token,
      formId: data.query?.form_id || data.query?.formId || null,
    }),
  };
}

export async function reviewWorkflowSyncQuery(
  request: WorkflowSyncQueryRequest,
): Promise<WorkflowSyncResponse> {
  const raw = await fetchJson<RawWorkflowSyncResponse>('/api/review/workflow/sync', {
    method: 'POST',
    body: JSON.stringify({
      form_id: request.formId,
      token: request.token,
      action: 'query',
      actor: request.actor,
    }),
  });
  return normalizeWorkflowSyncResponse(raw);
}

export async function reviewWorkflowSyncMutation(
  request: WorkflowSyncMutationRequest,
): Promise<WorkflowSyncResponse> {
  const raw = await fetchJson<RawWorkflowSyncResponse>('/api/review/workflow/sync', {
    method: 'POST',
    body: JSON.stringify({
      form_id: request.formId,
      token: request.token,
      action: request.action,
      actor: request.actor,
      next_step: request.nextStep
        ? {
          assignee_id: request.nextStep.assigneeId,
          name: request.nextStep.name,
          roles: request.nextStep.roles,
        }
        : undefined,
      comments: request.comments,
      metadata: request.metadata ?? undefined,
    }),
  });
  return normalizeWorkflowSyncResponse(raw);
}

export async function reviewVerifyWorkflow(
  request: WorkflowVerifyRequest,
): Promise<WorkflowVerifyResponse> {
  const raw = await fetchJson<RawWorkflowVerifyResponse>('/api/review/workflow/verify', {
    method: 'POST',
    body: JSON.stringify({
      form_id: request.formId,
      token: request.token,
      action: request.action,
      actor: request.actor,
      next_step: request.nextStep
        ? {
          assignee_id: request.nextStep.assigneeId,
          name: request.nextStep.name,
          roles: request.nextStep.roles,
        }
        : undefined,
      comments: request.comments,
      metadata: request.metadata ?? undefined,
    }),
  });
  return normalizeWorkflowVerifyResponse(raw);
}

export async function reviewAnnotationCheck(
  request: ReviewAnnotationCheckRequest
): Promise<ReviewAnnotationCheckResponse> {
  const raw = await fetchJson<RawReviewAnnotationCheckResponse>('/api/review/annotations/check', {
    method: 'POST',
    body: JSON.stringify({
      task_id: request.taskId,
      form_id: request.formId,
      current_node: request.currentNode,
      intent: request.intent,
      included_types: request.includedTypes,
      token: request.token,
    }),
  });

  return normalizeReviewAnnotationCheckResponse(raw);
}

export async function reviewPreloadCache(
  projectId: string,
  initiator: string
): Promise<CachePreloadResponse> {
  return await fetchJson<CachePreloadResponse>('/api/review/cache/preload', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId, initiator }),
  });
}

// ============ 确认记录 API ============

function normalizeReviewModelContext(value: unknown): ReviewModelContext | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isReviewModelContext(value)) throw new Error('服务器返回的校审模型版本上下文无效，请核实记录后重开');
  return value;
}

function normalizeConfirmedRecord(raw: Record<string, unknown>): ConfirmedRecordData & {
  id: string;
  confirmedAt: number;
} {
  return {
    recordRevision: normalizeRecordRevision(raw.recordRevision ?? raw.record_revision),
    currentNode: typeof (raw.currentNode ?? raw.current_node) === 'string' ? String(raw.currentNode ?? raw.current_node) : undefined,
    operatorId: typeof (raw.operatorId ?? raw.operator_id) === 'string' ? String(raw.operatorId ?? raw.operator_id) : undefined,
    modelContext: normalizeReviewModelContext(raw.modelContext ?? raw.model_context),
    clearanceSnapshot: normalizeReviewClearanceSnapshot(raw.clearanceSnapshot ?? raw.clearance_snapshot),
    id: String(raw.logical_id || raw.id || ''),
    taskId: String(raw.taskId || raw.task_id || ''),
    formId: raw.formId ? String(raw.formId) : (raw.form_id ? String(raw.form_id) : undefined),
    type: 'batch',
    annotations: Array.isArray(raw.annotations) ? raw.annotations as ReviewSnapshotAnnotationPayload[] : [],
    cloudAnnotations: Array.isArray(raw.cloudAnnotations)
      ? raw.cloudAnnotations as ReviewSnapshotAnnotationPayload[]
      : (Array.isArray(raw.cloud_annotations) ? raw.cloud_annotations as ReviewSnapshotAnnotationPayload[] : []),
    rectAnnotations: Array.isArray(raw.rectAnnotations)
      ? raw.rectAnnotations as ReviewSnapshotAnnotationPayload[]
      : (Array.isArray(raw.rect_annotations) ? raw.rect_annotations as ReviewSnapshotAnnotationPayload[] : []),
    obbAnnotations: Array.isArray(raw.obbAnnotations)
      ? raw.obbAnnotations as ReviewSnapshotAnnotationPayload[]
      : (Array.isArray(raw.obb_annotations) ? raw.obb_annotations as ReviewSnapshotAnnotationPayload[] : []),
    measurements: Array.isArray(raw.measurements) ? raw.measurements as ReviewSnapshotMeasurementPayload[] : [],
    dimensionDocument: (raw.dimensionDocument || raw.dimension_document) as SnapshotDimensionDocument | undefined,
    dimensionDocumentVersion: typeof (raw.dimensionDocumentVersion ?? raw.dimension_document_version) === 'number'
      ? Number(raw.dimensionDocumentVersion ?? raw.dimension_document_version)
      : undefined,
    note: String(raw.note || ''),
    confirmedAt: normalizeTimestamp(raw.confirmedAt || raw.confirmed_at || raw.created_at) || Date.now(),
  };
}

function normalizeRecordRevision(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.length > 128) throw new Error('服务器返回的确认记录修订标识无效');
  return value;
}

function normalizeConfirmedRecordResponse(raw: Record<string, unknown>): ConfirmedRecordResponse {
  const recordRaw = isPlainObject(raw.record)
    ? raw.record
    : (isPlainObject(raw.data) ? raw.data : (isPlainObject(raw.item) ? raw.item : undefined));
  const recordsRaw = Array.isArray(raw.records)
    ? raw.records
    : (Array.isArray(raw.data) ? raw.data : (Array.isArray(raw.items) ? raw.items : undefined));
  return {
    success: raw.success === true,
    record: recordRaw ? normalizeConfirmedRecord(recordRaw) : undefined,
    records: recordsRaw
      ?.filter(isPlainObject)
      .map(normalizeConfirmedRecord),
    error_message: raw.error_message ? String(raw.error_message) : undefined,
  };
}

/**
 * 保存确认记录
 * POST /api/review/records
 */
export async function reviewRecordCreate(
  record: ConfirmedRecordData
): Promise<ConfirmedRecordResponse> {
  const raw = await fetchJson<Record<string, unknown>>('/api/review/records', {
    method: 'POST',
    body: JSON.stringify(record),
  });
  return normalizeConfirmedRecordResponse(raw);
}

/**
 * 获取任务的确认记录
 * GET /api/review/records/by-task/{taskId}
 */
export async function reviewRecordGetByTaskId(
  taskId: string,
  options?: { formId?: string | null },
): Promise<ConfirmedRecordResponse> {
  const params = new URLSearchParams();
  const formId = options?.formId?.trim();
  if (formId) {
    params.set('form_id', formId);
  }
  const query = params.toString();
  const raw = await fetchJson<Record<string, unknown>>(
    `/api/review/records/by-task/${encodeURIComponent(taskId)}${query ? `?${query}` : ''}`
  );
  return normalizeConfirmedRecordResponse(raw);
}

/**
 * 删除确认记录
 * DELETE /api/review/records/item/{recordId}
 */
export async function reviewRecordDelete(recordId: string): Promise<ReviewActionResponse> {
  return await fetchJson<ReviewActionResponse>(
    `/api/review/records/item/${encodeURIComponent(recordId)}`,
    { method: 'DELETE' }
  );
}

/**
 * 清空当前节点本人确认记录（保留其他节点历史）
 * DELETE /api/review/records/clear-task/{taskId}
 */
export async function reviewRecordClearByTaskId(taskId: string): Promise<ReviewActionResponse> {
  return await fetchJson<ReviewActionResponse>(
    `/api/review/records/clear-task/${encodeURIComponent(taskId)}`,
    { method: 'DELETE' }
  );
}

// ============ 审核历史 API ============

/**
 * 获取审核历史
 * GET /api/review/tasks/{taskId}/history
 */
export async function reviewTaskGetHistory(taskId: string): Promise<ReviewHistoryResponse> {
  const response = await fetchJson<ReviewHistoryResponse>(
    `/api/review/tasks/${encodeURIComponent(taskId)}/history`
  );
  // 后端把历史行主键按 Debug 形态（`String("…")`）写出，见 unwrapRecordIdDebugShape。
  return {
    ...response,
    history: Array.isArray(response.history)
      ? response.history.map((item) => ({ ...item, id: unwrapRecordIdDebugShape(item.id) }))
      : response.history,
  };
}

// ============ 评论 API ============

type ReviewCommentContext = {
  formId?: string;
  taskId?: string;
};

function appendReviewCommentContextQuery(path: string, context?: ReviewCommentContext): string {
  if (!context?.formId && !context?.taskId) return path;
  const params = new URLSearchParams();
  if (context.formId) params.set('form_id', context.formId);
  if (context.taskId) params.set('task_id', context.taskId);
  return `${path}?${params}`;
}

/**
 * 添加批注评论
 * POST /api/review/comments
 */
export async function reviewCommentCreate(
  comment: Omit<AnnotationComment, 'id' | 'createdAt'> & {
    formId?: string;
    taskId?: string;
    workflowNode?: string;
    reviewRound?: number;
  },
): Promise<{ success: boolean; comment?: AnnotationComment; error_message?: string }> {
  return await fetchJson('/api/review/comments', {
    method: 'POST',
    body: JSON.stringify(comment),
  });
}

/**
 * 更新批注评论
 * PATCH /api/review/comments/item/{commentId}
 */
export async function reviewCommentUpdate(
  commentId: string,
  content: string,
  context?: ReviewCommentContext,
): Promise<{ success: boolean; comment?: AnnotationComment; error_message?: string }> {
  return await fetchJson(`/api/review/comments/item/${encodeURIComponent(commentId)}`, {
    method: 'PATCH',
    body: JSON.stringify({
      content,
      formId: context?.formId,
      taskId: context?.taskId,
    }),
  });
}

/**
 * 获取批注评论
 * GET /api/review/comments/by-annotation/{annotationId}
 */
export async function reviewCommentGetByAnnotation(
  annotationId: string,
  annotationType: AnnotationComment['annotationType'],
  context?: { formId?: string; taskId?: string },
): Promise<{ success: boolean; comments: AnnotationComment[]; error_message?: string }> {
  const params = new URLSearchParams({ type: annotationType });
  if (context?.formId) params.set('form_id', context.formId);
  if (context?.taskId) params.set('task_id', context.taskId);
  const response = await fetchJson<{
    success: boolean;
    comments?: Record<string, unknown>[];
    error_message?: string;
  }>(`/api/review/comments/by-annotation/${encodeURIComponent(annotationId)}?${params}`);
  return {
    success: response.success,
    comments: Array.isArray(response.comments)
      ? response.comments.map((comment) => normalizeAnnotationComment(comment))
      : [],
    error_message: response.error_message,
  };
}

/**
 * 删除评论
 * DELETE /api/review/comments/item/{commentId}
 */
export async function reviewCommentDelete(
  commentId: string,
  context?: ReviewCommentContext,
): Promise<ReviewActionResponse> {
  const path = appendReviewCommentContextQuery(
    `/api/review/comments/item/${encodeURIComponent(commentId)}`,
    context,
  );
  return await fetchJson(path, { method: 'DELETE' });
}

// ============ 批注严重度 API ============

export type AnnotationSeverityUpdateResponse = {
  success: boolean;
  severity?: AnnotationSeverity | null;
  updatedAt?: number;
  error_message?: string;
};

export type AnnotationUpdateContext = {
  formId?: string | null;
  taskId?: string | null;
};

/**
 * 更新批注的严重度（问题严重程度）。
 * 后端约定：PATCH /api/review/annotations/{annotationId}/severity?type={annotationType}
 *
 * Body: { severity: 'principle' | 'general' | 'drawing' | null }
 * - 传 null 表示清空。
 *
 * 调用方需自行做权限校验（canEditAnnotationSeverity），并在失败时降级到本地 store。
 */
export async function annotationSeverityUpdate(
  annotationId: string,
  annotationType: AnnotationComment['annotationType'],
  severity: AnnotationSeverity | null,
  context?: AnnotationUpdateContext,
): Promise<AnnotationSeverityUpdateResponse> {
  const params = new URLSearchParams({ type: annotationType });
  return await fetchJson(
    `/api/review/annotations/${encodeURIComponent(annotationId)}/severity?${params}`,
    {
      method: 'PATCH',
      body: JSON.stringify({
        severity,
        formId: context?.formId ?? undefined,
        taskId: context?.taskId ?? undefined,
      }),
    }
  );
}

export type AnnotationBasicFieldsUpdateRequest = {
  title?: string;
  description?: string;
};

export type AnnotationBasicFieldsUpdateResponse = {
  success: boolean;
  title?: string;
  description?: string;
  updatedAt?: number;
  error_message?: string;
};

/**
 * 更新批注基础字段。
 * 只更新标题/描述，不修改几何字段。
 */
export async function annotationBasicFieldsUpdate(
  annotationId: string,
  annotationType: AnnotationComment['annotationType'],
  patch: AnnotationBasicFieldsUpdateRequest,
  context?: AnnotationUpdateContext,
): Promise<AnnotationBasicFieldsUpdateResponse> {
  const params = new URLSearchParams({ type: annotationType });
  return await fetchJson(
    `/api/review/annotations/${encodeURIComponent(annotationId)}?${params}`,
    {
      method: 'PATCH',
      body: JSON.stringify({
        ...patch,
        formId: context?.formId ?? undefined,
        taskId: context?.taskId ?? undefined,
      }),
    }
  );
}

// ============ 批注处理状态 API ============

export type AnnotationReviewStateApplyRequest = {
  formId: string;
  taskId: string;
  annotationId: string;
  annotationType: 'text' | 'cloud' | 'rect' | 'obb';
  action: 'fixed' | 'wont_fix' | 'agree' | 'reject';
  note?: string;
};

export type AnnotationReviewStateView = {
  formId: string;
  taskId: string;
  annotationId: string;
  annotationType: string;
  workflowNode: string;
  reviewRound: number;
  resolutionStatus: string;
  decisionStatus: string;
  note?: string;
  updatedById: string;
  updatedByName: string;
  updatedByRole: string;
  updatedAt: number;
  history: unknown[];
};

export type AnnotationReviewStateApplyResponse = {
  success: boolean;
  state?: AnnotationReviewStateView;
  errorMessage?: string;
};

export type AnnotationReviewStatesQueryResponse = {
  success: boolean;
  states?: AnnotationReviewStateView[];
  errorMessage?: string;
};

function normalizeAnnotationReviewAction(value: unknown): AnnotationReviewAction | null {
  return value === 'fixed' || value === 'wont_fix' || value === 'agree' || value === 'reject'
    ? value
    : null;
}

/**
 * Convert the backend annotation-state row into the frontend review-state shape.
 *
 * The backend state table is the truth source when formId/taskId are present;
 * this adapter prevents the UI from synthesizing a second local history event
 * after the backend has already persisted the action.
 */
export function normalizeAnnotationReviewStateView(
  view: AnnotationReviewStateView
): AnnotationReviewState {
  const history = Array.isArray(view.history)
    ? view.history.flatMap((event): AnnotationReviewState['history'] => {
      if (!isPlainObject(event)) return [];
      const action = normalizeAnnotationReviewAction(event.action);
      if (!action) return [];
      const createdAt = normalizeTimestamp(event.createdAt || event.created_at || event.timestamp) || view.updatedAt;
      return [{
        id: String(event.id || `annotation_review_${createdAt}_${action}`),
        action,
        operatorId: String(event.operatorId || event.operator_id || view.updatedById || ''),
        operatorName: String(event.operatorName || event.operator_name || view.updatedByName || ''),
        operatorRole: normalizeUserRole(event.operatorRole || event.operator_role || view.updatedByRole),
        note: typeof event.note === 'string' && event.note.trim() ? event.note.trim() : undefined,
        createdAt,
      }];
    })
    : [];

  return {
    formId: view.formId?.trim() || undefined,
    taskId: view.taskId?.trim() || undefined,
    workflowNode: view.workflowNode?.trim() || undefined,
    reviewRound: typeof view.reviewRound === 'number' && Number.isFinite(view.reviewRound)
      ? view.reviewRound
      : undefined,
    resolutionStatus: view.resolutionStatus === 'fixed' || view.resolutionStatus === 'wont_fix'
      ? view.resolutionStatus
      : 'open',
    decisionStatus: view.decisionStatus === 'agreed' || view.decisionStatus === 'rejected'
      ? view.decisionStatus
      : 'pending',
    note: view.note?.trim() || undefined,
    updatedAt: view.updatedAt,
    updatedById: view.updatedById,
    updatedByName: view.updatedByName,
    updatedByRole: normalizeUserRole(view.updatedByRole),
    history,
  };
}

/**
 * 提交批注处理动作（fixed / wont_fix / agree / reject）到后端独立状态表。
 * POST /api/review/annotation-states/apply
 */
export async function annotationReviewStateApply(
  request: AnnotationReviewStateApplyRequest,
): Promise<AnnotationReviewStateApplyResponse> {
  return await fetchJson('/api/review/annotation-states/apply', {
    method: 'POST',
    body: JSON.stringify(request),
  });
}

/**
 * 查询 form_id+task_id 下所有批注的独立处理状态。
 * GET /api/review/annotation-states?form_id=...&task_id=...
 */
export async function annotationReviewStatesQuery(params: {
  formId: string;
  taskId?: string;
}): Promise<AnnotationReviewStatesQueryResponse> {
  const search = new URLSearchParams({ form_id: params.formId });
  if (params.taskId) search.set('task_id', params.taskId);
  return await fetchJson(`/api/review/annotation-states?${search}`);
}

// ============ 用户 API ============

/**
 * 获取用户列表
 * GET /api/users
 */
export async function userGetList(options?: {
  role?: string;
  status?: string;
}): Promise<UserListResponse> {
  const params = new URLSearchParams();
  if (options?.role) params.set('role', options.role);
  if (options?.status) params.set('status', options.status);

  const query = params.toString();
  const path = query ? `/api/users?${query}` : '/api/users';
  return await fetchJson<UserListResponse>(path);
}

/**
 * 获取当前用户
 * GET /api/users/me
 */
export async function userGetCurrent(): Promise<{ success: boolean; user?: User; error_message?: string }> {
  return await fetchJson('/api/users/me');
}

/**
 * 获取可用审核人员列表
 * GET /api/users/reviewers
 */
export async function userGetReviewers(): Promise<UserListResponse> {
  return await fetchJson<UserListResponse>('/api/users/reviewers');
}

// ============ 附件 API ============

export type ReviewAttachmentUploadOptions = {
  formId?: string | null;
  modelRefnos?: string[];
  fileType?: string;
  description?: string;
  sourceAnnotationId?: string;
  /** 取消上传；中止后 Promise 以 `isAttachmentUploadAborted` 可识别的错误 reject */
  signal?: AbortSignal;
};

function createAttachmentUploadAbortError(): Error {
  const error = new Error('Upload aborted');
  error.name = 'AbortError';
  return error;
}

/** 区分「用户主动取消」与真实上传失败，避免把取消当成错误提示给用户。 */
export function isAttachmentUploadAborted(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/** axum 当前版本的 `Json` 提取器拒绝文案；作为兼容分支保留，不再是唯一判据。 */
const LEGACY_JSON_ONLY_REJECTION = 'expected request with `content-type: application/json`';

/**
 * 判断附件上传是否应改用 JSON + base64 重发。
 *
 * standalone 后端（plant-web-server）的 `/api/review/attachments` 用 axum 的 `Json`
 * 提取器接收，遇到 multipart 会直接拒绝，只能走 JSON 通道落库。
 *
 * 原实现整串匹配框架的拒绝措辞，axum 改一次文案就会让 standalone 上传静默失效，
 * 且表现只是「一直上传报错」，很难归因。这里改为只认两个稳定语义——被拒原因与
 * Content-Type 有关、且服务端要的是 application/json——并用状态码收窄，避免把
 * 413（超限）、415（扩展名/文件头不匹配）这些真实校验失败误判成需要兜底。
 * 历史精确文案单独放行，保证已有部署即便返回别的状态码也不受影响。
 */
export function shouldRetryAttachmentUploadAsJson(status: number, responseText: string): boolean {
  const body = responseText.toLowerCase();
  if (body.includes(LEGACY_JSON_ONLY_REJECTION)) return true;
  if (status !== 400 && status !== 415) return false;

  return body.includes('application/json') && /content[-\s_]?type/.test(body);
}

async function uploadStandaloneReviewAttachment(
  base: string,
  taskId: string | null,
  file: File,
  options?: ReviewAttachmentUploadOptions,
): Promise<{ success: boolean; attachment?: ReviewAttachment; error_message?: string }> {
  const signal = options?.signal;
  if (signal?.aborted) throw createAttachmentUploadAbortError();

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    const onAbort = () => {
      reader.abort();
      reject(createAttachmentUploadAbortError());
    };
    const finish = (settle: () => void) => {
      signal?.removeEventListener('abort', onAbort);
      settle();
    };

    reader.onload = () => finish(() => resolve(String(reader.result || '')));
    reader.onerror = () => finish(() => reject(reader.error || new Error('Failed to read attachment')));
    signal?.addEventListener('abort', onAbort, { once: true });
    reader.readAsDataURL(file);
  });
  const token = getAuthToken();
  const resp = await fetch(`${base}/api/review/attachments`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      taskId,
      formId: options?.formId || null,
      modelRefnos: options?.modelRefnos || [],
      name: file.name,
      size: file.size,
      type: options?.fileType || file.type,
      mimeType: file.type,
      description: options?.description || '',
      sourceAnnotationId: options?.sourceAnnotationId || null,
      url: dataUrl,
      contentBase64: dataUrl.split(',', 2)[1] || '',
      uploadedAt: Date.now(),
    }),
  });
  if (!resp.ok) {
    throw new Error(`Upload failed: HTTP ${resp.status} ${resp.statusText}`);
  }
  const body = await resp.json() as Record<string, unknown>;
  const raw = (body.data && typeof body.data === 'object' ? body.data : body) as Record<string, unknown>;
  const id = String(raw.logical_id || raw.id || '');
  const uploadedAtRaw = raw.uploadedAt || raw.uploaded_at;
  const uploadedAt = typeof uploadedAtRaw === 'number'
    ? uploadedAtRaw
    : Date.parse(String(uploadedAtRaw || '')) || Date.now();
  return {
    success: Boolean(id),
    attachment: id ? {
      id,
      name: String(raw.name || file.name),
      url: String(raw.url || dataUrl),
      size: Number(raw.size || file.size),
      type: String(raw.type || options?.fileType || file.type),
      mimeType: String(raw.mimeType || raw.mime_type || file.type),
      uploadedAt,
    } : undefined,
    error_message: id ? undefined : 'Standalone attachment response missing id',
  };
}

/**
 * 上传附件
 * POST /api/review/attachments
 */
export async function reviewAttachmentUpload(
  taskId: string,
  file: File,
  options?: ReviewAttachmentUploadOptions
): Promise<{ success: boolean; attachment?: ReviewAttachment; error_message?: string }> {
  const base = getBaseUrl().replace(/\/$/, '');
  const formData = new FormData();
  formData.append('file', file);
  formData.append('taskId', taskId);
  if (options?.formId) {
    formData.append('formId', options.formId);
  }
  if (options?.modelRefnos?.length) {
    formData.append('modelRefnos', JSON.stringify(options.modelRefnos));
  }
  if (options?.fileType) {
    formData.append('type', options.fileType);
  }
  if (options?.description) {
    formData.append('description', options.description);
  }
  if (options?.sourceAnnotationId) {
    formData.append('sourceAnnotationId', options.sourceAnnotationId);
  }

  const token = getAuthToken();
  const resp = await fetch(`${base}/api/review/attachments`, {
    method: 'POST',
    body: formData,
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });

  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    if (shouldRetryAttachmentUploadAsJson(resp.status, text)) {
      return await uploadStandaloneReviewAttachment(base, taskId, file, options);
    }
    throw new Error(`Upload failed: HTTP ${resp.status} ${resp.statusText}: ${text}`);
  }

  return (await resp.json()) as { success: boolean; attachment?: ReviewAttachment; error_message?: string };
}

/**
 * 上传附件（支持进度回调）
 * POST /api/review/attachments
 * @param taskId 任务ID（可选，创建任务前上传时为空）
 * @param file 要上传的文件
 * @param onProgress 进度回调函数，参数为 0-100 的百分比
 */
export function reviewAttachmentUploadWithProgress(
  taskId: string | null,
  file: File,
  onProgress?: (percent: number) => void,
  options?: ReviewAttachmentUploadOptions
): Promise<{ success: boolean; attachment?: ReviewAttachment; error_message?: string }> {
  return new Promise((resolve, reject) => {
    const signal = options?.signal;
    if (signal?.aborted) {
      reject(createAttachmentUploadAbortError());
      return;
    }

    const base = getBaseUrl().replace(/\/$/, '');
    const formData = new FormData();
    formData.append('file', file);
    if (taskId) {
      formData.append('taskId', taskId);
    }
    if (options?.formId) {
      formData.append('formId', options.formId);
    }
    if (options?.modelRefnos?.length) {
      formData.append('modelRefnos', JSON.stringify(options.modelRefnos));
    }
    if (options?.fileType) {
      formData.append('type', options.fileType);
    }
    if (options?.description) {
      formData.append('description', options.description);
    }
    if (options?.sourceAnnotationId) {
      formData.append('sourceAnnotationId', options.sourceAnnotationId);
    }

    const xhr = new XMLHttpRequest();
    const token = getAuthToken();

    const abortUpload = () => xhr.abort();
    signal?.addEventListener('abort', abortUpload, { once: true });
    const settle = <T>(handler: (value: T) => void) => (value: T) => {
      signal?.removeEventListener('abort', abortUpload);
      handler(value);
    };
    const settleResolve = settle(resolve);
    const settleReject = settle(reject);

    // 进度事件
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        const percent = Math.round((event.loaded / event.total) * 100);
        onProgress(percent);
      }
    };

    // 完成事件
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const response = JSON.parse(xhr.responseText);
          settleResolve(response);
        } catch {
          settleReject(new Error('Invalid JSON response'));
        }
      } else if (shouldRetryAttachmentUploadAsJson(xhr.status, xhr.responseText)) {
        void uploadStandaloneReviewAttachment(base, taskId, file, options)
          .then(settleResolve, settleReject);
      } else {
        // 提取服务器返回的结构化错误信息，并在 Error 上携带 HTTP 状态码，
        // 供上层映射为用户可理解的提示（413/415/504 等）。
        let serverMessage = '';
        try {
          const parsed = JSON.parse(xhr.responseText) as { error_message?: string; message?: string };
          serverMessage = parsed.error_message || parsed.message || '';
        } catch {
          // 非 JSON 响应，保留默认摘要
        }
        const error = new Error(
          serverMessage || `Upload failed: HTTP ${xhr.status} ${xhr.statusText}`,
        ) as Error & { status?: number };
        error.status = xhr.status;
        settleReject(error);
      }
    };

    // 错误事件
    xhr.onerror = () => {
      settleReject(new Error('Network error during upload'));
    };

    // 中止事件
    xhr.onabort = () => {
      settleReject(createAttachmentUploadAbortError());
    };

    xhr.open('POST', `${base}/api/review/attachments`);
    if (token) {
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    }
    xhr.send(formData);
  });
}

/**
 * 删除附件
 * DELETE /api/review/attachments/{attachmentId}
 */
export async function reviewAttachmentDelete(
  attachmentId: string,
  draft?: { formId: string; annotationId: string },
): Promise<ReviewActionResponse> {
  const query = draft
    ? '?' + new URLSearchParams({ form_id: draft.formId, source_annotation_id: draft.annotationId })
    : '';
  return await fetchJson(`/api/review/attachments/${encodeURIComponent(attachmentId)}${query}`, {
    method: 'DELETE',
  });
}

// ============ WebSocket URL 构建 ============

/**
 * 获取审核通知 WebSocket URL
 * WebSocket 端点: /ws/review
 */
export function getReviewWebSocketUrl(): string | null {
  const base = getReviewWebSocketBaseUrl();
  if (!base) return null;

  return `${toWebSocketBaseUrl(base)}/ws/review`;
}

/**
 * 获取用户专属审核通知 WebSocket URL
 * WebSocket 端点: /ws/review/user/{userId}
 */
export function getReviewUserWebSocketUrl(userId: string): string | null {
  const base = getReviewWebSocketBaseUrl();
  if (!base) return null;

  return `${toWebSocketBaseUrl(base)}/ws/review/user/${encodeURIComponent(userId)}`;
}

// ============ 辅助函数 ============

/**
 * 规范化审核任务数据
 */
export function normalizeReviewTask(raw: Record<string, unknown>): ReviewTask {
  const checkerId = String(raw.checker_id || raw.checkerId || raw.reviewer_id || raw.reviewerId || '');
  const checkerName = String(raw.checker_name || raw.checkerName || raw.reviewer_name || raw.reviewerName || '');
  const approverId = String(raw.approver_id || raw.approverId || '');
  const approverName = String(raw.approver_name || raw.approverName || '');

  return {
    id: String(raw.logical_id || raw.id || ''),
    formId: raw.formId ? String(raw.formId) : (raw.form_id ? String(raw.form_id) : undefined),
    title: String(raw.title || ''),
    description: String(raw.description || ''),
    modelName: String(raw.model_name || raw.modelName || ''),
    status: normalizeReviewStatus(raw.status),
    priority: normalizeReviewPriority(raw.priority),
    requesterId: String(raw.requester_id || raw.requesterId || ''),
    requesterName: String(raw.requester_name || raw.requesterName || ''),
    checkerId,
    checkerName,
    approverId,
    approverName,
    // reviewer 字段兼容旧数据与旧界面语义（映射到校核人）
    reviewerId: checkerId,
    reviewerName: checkerName,
    components: Array.isArray(raw.components) ? raw.components as ReviewComponent[] : [],
    attachments: Array.isArray(raw.attachments)
      ? (raw.attachments as Record<string, unknown>[]).map(normalizeReviewAttachment)
      : undefined,
    reviewComment: raw.review_comment ? String(raw.review_comment) : undefined,
    createdAt: normalizeTimestamp(raw.created_at || raw.createdAt) || Date.now(),
    updatedAt: normalizeTimestamp(raw.updated_at || raw.updatedAt) || Date.now(),
    dueDate: raw.due_date ? normalizeTimestamp(raw.due_date) : undefined,
    // 多级审批流程字段
    clearanceRecheckRun: typeof raw.clearanceRecheckRun==='string'?raw.clearanceRecheckRun:undefined,
    clearanceRecheckState: typeof raw.clearanceRecheckState==='string'?raw.clearanceRecheckState:undefined,
    currentNode: normalizeWorkflowNode(raw.current_node || raw.currentNode),
    workflowHistory: Array.isArray(raw.workflow_history || raw.workflowHistory)
      ? normalizeWorkflowSteps(raw.workflow_history || raw.workflowHistory)
      : undefined,
    returnReason: raw.return_reason || raw.returnReason
      ? String(raw.return_reason || raw.returnReason)
      : undefined,
  };
}

export function normalizeReviewAttachment(raw: Record<string, unknown>): ReviewAttachment {
  return {
    id: String(raw.id || raw.file_id || ''),
    name: String(raw.name || raw.file_name || raw.description || '未命名附件'),
    url: resolveReviewAssetUrl(String(
      raw.url || raw.download_url || raw.public_url || raw.route_url || ''
    )),
    size: typeof raw.size === 'number'
      ? raw.size
      : (typeof raw.file_size === 'number' ? raw.file_size : undefined),
    type: raw.type ? String(raw.type) : undefined,
    mimeType: raw.mimeType ? String(raw.mimeType) : (raw.mime_type ? String(raw.mime_type) : undefined),
    uploadedAt: normalizeTimestamp(raw.uploaded_at || raw.uploadedAt || raw.created_at) || Date.now(),
  };
}

/**
 * 把后端按 Rust `Debug` 写出来的行主键解回裸 id。
 *
 * gen-model 校审域有三处把 SurrealDB 行主键写成 `format!("{:?}", r.id.id)` 直接进响应体——
 * `GET /api/review/comments/by-annotation/{id}`、`GET /api/review/tasks/{id}/history`、`sync/export`
 * （后端 `web_service/review/common.rs` 用 `record_id_debug_shape_matches_the_legacy_sdk` 钉住了这个形态，
 * 旧端 plant-model-gen 同形）。于是列表里的评论 id 长成 `String("comment-…")`，而建评论回执、
 * `DELETE|PATCH /api/review/comments/item/{id}` 认的都是裸 `comment-…`——拿列表 id 回调会 404「评论不存在」。
 * 这里统一解包：`String("x")` → `x`（Debug 转义按 JSON 解，解不开就去引号）、`Number(7)` → `7`；裸 id 原样返回。
 */
export function unwrapRecordIdDebugShape(value: unknown): string {
  const text = String(value ?? '');
  const match = /^(String|Number)\((.*)\)$/s.exec(text.trim());
  if (!match) return text;
  const kind = match[1];
  const inner = (match[2] ?? '').trim();
  if (kind === 'String' && inner.length >= 2 && inner.startsWith('"') && inner.endsWith('"')) {
    try {
      return String(JSON.parse(inner));
    } catch {
      return inner.slice(1, -1);
    }
  }
  return inner;
}

export function normalizeAnnotationComment(raw: Record<string, unknown>): AnnotationComment {
  return {
    id: unwrapRecordIdDebugShape(raw.id || ''),
    annotationId: String(raw.annotationId || raw.annotation_id || ''),
    annotationType: normalizeAnnotationType(raw.annotationType || raw.annotation_type),
    authorId: String(raw.authorId || raw.author_id || ''),
    authorName: String(raw.authorName || raw.author_name || ''),
    authorRole: normalizeUserRole(raw.authorRole || raw.author_role),
    content: String(raw.content || ''),
    replyToId: raw.replyToId
      ? unwrapRecordIdDebugShape(raw.replyToId)
      : (raw.reply_to_id ? unwrapRecordIdDebugShape(raw.reply_to_id) : undefined),
    createdAt: normalizeTimestamp(raw.created_at || raw.createdAt) || Date.now(),
    updatedAt: normalizeTimestamp(raw.updated_at || raw.updatedAt),
  };
}

function normalizeAnnotationType(value: unknown): AnnotationComment['annotationType'] {
  const type = String(value || 'text').toLowerCase();
  const allowed: AnnotationComment['annotationType'][] = ['text', 'cloud', 'rect', 'obb'];
  return allowed.includes(type as AnnotationComment['annotationType'])
    ? (type as AnnotationComment['annotationType'])
    : 'text';
}

function normalizeUserRole(value: unknown): UserRole {
  const role = String(value || '').toLowerCase();
  const roleValues = Object.values(UserRole) as string[];
  if (roleValues.includes(role)) {
    return role as UserRole;
  }
  return fromBackendRole(role);
}

function normalizeWorkflowNode(node: unknown): ReviewTask['currentNode'] {
  const nodeStr = String(node || 'sj').toLowerCase();
  const validNodes = ['sj', 'jd', 'sh', 'pz'];
  return validNodes.includes(nodeStr)
    ? (nodeStr as ReviewTask['currentNode'])
    : 'sj';
}

function normalizeReviewStatus(status: unknown): ReviewTask['status'] {
  const statusStr = String(status || 'draft').toLowerCase();
  const validStatuses: ReviewTask['status'][] = [
    'draft', 'submitted', 'in_review', 'approved', 'rejected', 'cancelled'
  ];
  return validStatuses.includes(statusStr as ReviewTask['status'])
    ? (statusStr as ReviewTask['status'])
    : 'draft';
}

function normalizeReviewPriority(priority: unknown): ReviewTask['priority'] {
  const priorityStr = String(priority || 'medium').toLowerCase();
  const validPriorities: ReviewTask['priority'][] = ['low', 'medium', 'high', 'urgent'];
  return validPriorities.includes(priorityStr as ReviewTask['priority'])
    ? (priorityStr as ReviewTask['priority'])
    : 'medium';
}

function normalizeTimestamp(value: unknown): number | undefined {
  return normalizeTimestampMillis(value);
}

// ============ 认证 API ============

export type TokenRequest = {
  projectId: string;
  userId: string;
  formId?: string;
  role?: string;
};

export type TokenResponse = {
  code: number;
  message: string;
  data?: {
    token: string;
    expiresAt: number;
    formId: string;
  };
};

type RawTokenResponse = Partial<TokenResponse> & {
  success?: boolean;
  token?: string;
  access_token?: string;
  expires_in?: number;
};

/** `/api/auth/verify` 回的有效 claims。抽成具名类型：`VerifyResponse['data']` 是可选，取不出内层字段。 */
export type VerifyClaims = {
  projectId: string;
  userId: string;
  userName?: string;
  formId?: string;
  role?: string;
  workflowMode?: string;
  exp: number;
  iat: number;
};

export type VerifyResponse = {
  code: number;
  message: string;
  data?: {
    valid: boolean;
    claims?: VerifyClaims;
    error?: string;
  };
};

type RawVerifyClaims = {
  projectId?: string;
  project_id?: string;
  userId?: string;
  user_id?: string;
  userName?: string;
  user_name?: string;
  formId?: string;
  form_id?: string;
  role?: string;
  workflowMode?: string;
  workflow_mode?: string;
  exp?: number;
  iat?: number;
};

type RawVerifyResponse = {
  code?: number;
  message?: string;
  data?: {
    valid?: boolean;
    claims?: RawVerifyClaims | null;
    error?: string | null;
  };
};

function normalizeVerifyClaims(raw?: RawVerifyClaims | null): VerifyClaims | undefined {
  if (!raw) return undefined;
  const projectId = raw.projectId || raw.project_id;
  const userId = raw.userId || raw.user_id;
  if (!projectId || !userId) return undefined;

  return {
    projectId,
    userId,
    userName: raw.userName || raw.user_name,
    formId: raw.formId || raw.form_id,
    role: raw.role,
    workflowMode: raw.workflowMode || raw.workflow_mode,
    exp: typeof raw.exp === 'number' ? raw.exp : 0,
    iat: typeof raw.iat === 'number' ? raw.iat : 0,
  };
}

function normalizeVerifyResponse(raw: RawVerifyResponse): VerifyResponse {
  return {
    code: typeof raw.code === 'number' ? raw.code : 0,
    message: raw.message || '',
    data: raw.data ? {
      valid: raw.data.valid === true,
      claims: normalizeVerifyClaims(raw.data.claims),
      error: raw.data.error || undefined,
    } : undefined,
  };
}

/**
 * 获取 JWT Token
 * POST /api/auth/token
 */
export async function authGetToken(request: TokenRequest): Promise<TokenResponse> {
  const base = getBaseUrl().replace(/\/$/, '');
  const resp = await fetch(`${base}/api/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      project_id: request.projectId,
      user_id: request.userId,
      form_id: request.formId,
      role: request.role,
    }),
  });

  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
  }

  const raw = await resp.json() as RawTokenResponse;
  const standaloneToken = raw.token || raw.access_token;
  const data: TokenResponse = raw.data?.token
    ? {
      code: raw.code ?? 0,
      message: raw.message || '',
      data: raw.data,
    }
    : standaloneToken
      ? {
        code: 0,
        message: raw.message || '',
        data: {
          token: standaloneToken,
          expiresAt: Date.now() + Math.max(0, raw.expires_in || 0) * 1000,
          formId: request.formId || '',
        },
      }
      : {
        code: raw.code ?? -1,
        message: raw.message || 'Token missing',
      };

  // 自动保存 token
  if (data.code === 0 && data.data?.token) {
    setAuthToken(data.data.token);
  }

  return data;
}

/**
 * 验证 JWT Token
 * POST /api/auth/verify
 */
export async function authVerifyToken(
  token?: string,
  /** 验证接口的 base URL 覆盖；不传（含显式传 `undefined`）时仍走 `getBaseUrl()`，与单参调用完全等价。 */
  baseUrl?: string,
): Promise<VerifyResponse> {
  const tokenToVerify = token || getAuthToken();
  if (!tokenToVerify) {
    return {
      code: -1,
      message: 'No token provided',
      data: { valid: false, error: 'No token' },
    };
  }

  const base = (baseUrl?.trim() || getBaseUrl()).replace(/\/$/, '');
  const resp = await fetch(`${base}/api/auth/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      token: tokenToVerify,
    }),
  });

  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
  }

  return normalizeVerifyResponse((await resp.json()) as RawVerifyResponse);
}

/**
 * 登录并获取 Token（便捷方法）
 */
export async function login(
  projectId: string,
  userId: string,
  role?: string
): Promise<boolean> {
  try {
    const resp = await authGetToken({ projectId, userId, role });
    return resp.code === 0 && !!resp.data?.token;
  } catch {
    return false;
  }
}

/**
 * 登出（清除 Token）
 */
export function logout(): void {
  clearAuthToken();
}

/**
 * 检查是否已登录
 */
export function isLoggedIn(): boolean {
  return !!getAuthToken();
}

// ============ 同步 API ============

export type ExportRequest = {
  taskIds?: string[];
  includeAttachments?: boolean;
  includeComments?: boolean;
  includeRecords?: boolean;
};

export type ExportResponse = {
  success: boolean;
  tasks: ReviewTask[];
  comments?: unknown[];
  records?: unknown[];
  error_message?: string;
};

export type ImportRequest = {
  tasks: ReviewTask[];
  overwrite?: boolean;
};

export type ImportResponse = {
  success: boolean;
  importedCount: number;
  skippedCount: number;
  error_message?: string;
};

/**
 * 导出校审数据
 * POST /api/review/sync/export
 */
export async function reviewSyncExport(
  request: ExportRequest = {}
): Promise<ExportResponse> {
  return await fetchJson<ExportResponse>('/api/review/sync/export', {
    method: 'POST',
    body: JSON.stringify(request),
  });
}

/**
 * 导入校审数据
 * POST /api/review/sync/import
 */
export async function reviewSyncImport(
  request: ImportRequest
): Promise<ImportResponse> {
  return await fetchJson<ImportResponse>('/api/review/sync/import', {
    method: 'POST',
    body: JSON.stringify(request),
  });
}

// ============ 辅助校审数据 API ============

export const AUX_DATA_DEFAULT_AUTH = {
  uCode: 'ZY',
  uKey: 'swbz-token-e74fbea2427981f918d314d6583c3d24',
} as const;

export type CollisionQueryParams = {
  project_id?: string;
  refno?: string;
  limit?: number;
  offset?: number;
};

/** PMS 碰撞数据（PascalCase，与 PMS /HD/QueryAssistReview 响应一致） */
export type PmsCollisionItem = {
  FirstOwner: string;
  First: string;
  SecondOwner: string;
  Second: string;
  FirstModTime: string;
  SecondModTime: string;
  FirstSpeciality: string;
  SecondSpeciality: string;
  TypeDesc: string;
  Position: string;
  FirstResSpeciality: string;
  SecondResSpeciality: string;
  ResPerson: string;
  CheckTime: string;
  Suggestion: string;
  HandleUser: string;
  Processing: string;
  StatusDesc: string;
  IsFinished: string;
  IsInsuClashed: string;
  Remarks: string;
  Versions: string;
  [key: `RedundantField${number}`]: string;
};

/** 内部碰撞数据（兼容旧格式） */
export type CollisionItem = {
  ObjectOneLoc: string;
  ObjectOne: string;
  ObjectTowLoc: string;
  ObjectTow: string;
  ErrorMsg: string;
  ObjectOneMajor: string;
  ObjectTwoMajor: string;
  CheckUsr: string;
  CheckDate: string;
  UpUsr?: string;
  UpTime?: string;
  ErrorStatus: string;
};

/** PMS 质量校验数据 */
export type PmsQualityItem = {
  BranchName: string;
  ElementName: string;
  RuleName: string;
  RuleDescription: string;
  ProfessionalName: string;
  RuleType: string;
  ErrorMessage: string;
  CheckUser: string;
  CheckTime: string;
  ModifyUser: string;
  ModifyTime: string;
  ErrorStatus: string;
  [key: `RedundantField${number}`]: string;
};

/** PMS 二三维校验数据 */
export type PmsOtVerificationItem = {
  BranchName: string;
  Department: string;
  E3DElement: string;
  PIDElement: string;
  E3DValue: string;
  PIDValue: string;
  Message: string;
  CheckUser: string;
  CheckTime: string;
  ModifyUser: string;
  ModifyTime: string;
  Status: string;
  [key: `RedundantField${number}`]: string;
};

/** PMS 规则校验数据 */
export type PmsRuleItem = {
  ChkElmOwnerName: string;
  ChkElmName: string;
  Department: string;
  Message: string;
  CheckUser: string;
  CheckTime: string;
  ModifyUser: string;
  ModifyTime: string;
  Status: string;
  [key: `RedundantField${number}`]: string;
};

export type CollisionDataResponse = {
  success: boolean;
  data: CollisionItem[];
  total: number;
  error_message?: string;
};

/**
 * 查询碰撞数据
 * GET /api/review/collision-data
 */
export async function reviewGetCollisionData(params: CollisionQueryParams = {}): Promise<CollisionDataResponse> {
  const search = new URLSearchParams();
  if (params.project_id) search.set('project_id', params.project_id);
  if (params.refno) search.set('refno', params.refno);
  if (params.limit != null) search.set('limit', String(params.limit));
  if (params.offset != null) search.set('offset', String(params.offset));
  const qs = search.toString();
  const path = qs ? `/api/review/collision-data?${qs}` : '/api/review/collision-data';
  return await fetchJson<CollisionDataResponse>(path, { method: 'GET' });
}

export type AuxDataRequest = {
  task_id?: string;
  rule_run_id?: string;
  history_run_id?: string;
  project_id: string;
  model_refnos: string[];
  major: string;
  requester_id: string;
  page: number | string;
  page_size: number | string;
  form_id: string;
  new_search?: boolean | string;
};

/** 后端代理响应格式 */
export interface ReviewRuleFinding {
  rule_id: string;
  run_id: string;
  seq: number;
  fingerprint: string;
  discipline: string;
  severity: string;
  source_refno: string;
  target_refno?: string;
  measured_mm?: number;
  threshold_mm?: number;
  effective_requirement?: string;
  detail: string;
  waiver_status?: string;
}

export type AuxDataResponse = {
  rules_total?: number;
  rule_source?: {
    status: 'bound' | 'matched' | 'unavailable' | 'history';
    reason?: string | null;
    run_id?: string | null;
    rule_pack_revision?: number | null;
    verdict?: string | null;
    newer_incomplete?: boolean;
    history?: {
      run_id: string;
      created_at: string;
      status: string;
      rule_pack_revision: number;
      scope_complete: boolean;
      model_current: boolean;
      pack_current: boolean;
    }[];
  };
  code: number;
  message: string;
  page: number;
  page_size: number;
  total: number;
  data: {
    collision: (CollisionItem | PmsCollisionItem)[];
    quality: PmsQualityItem[];
    otverification: PmsOtVerificationItem[];
    rules: (PmsRuleItem | ReviewRuleFinding)[];
  };
};

/** PMS 原始响应格式（POST /HD/QueryAssistReview） */
export type PmsAuxDataResponse = {
  code: number;
  message: string;
  pagination: {
    page: number;
    total: number;
    page_size: number;
  };
  data: {
    collision: PmsCollisionItem[];
    quality: PmsQualityItem[];
    otverification: PmsOtVerificationItem[];
    rules: PmsRuleItem[];
  };
};

/**
 * 获取辅助校审数据（后端代理 → PMS /HD/QueryAssistReview）
 * POST /api/review/aux-data
 */
export async function reviewGetAuxData(
  request: AuxDataRequest,
  auth: { uCode: string; uKey: string; signal?: AbortSignal } = AUX_DATA_DEFAULT_AUTH,
): Promise<AuxDataResponse> {
  return await fetchJson<AuxDataResponse>('/api/review/aux-data', {
    method: 'POST',
    signal: auth.signal,
    headers: {
      UCode: auth.uCode,
      UKey: auth.uKey,
    },
    body: JSON.stringify(request),
  });
}

/**
 * 直接调用 PMS 辅助校审数据接口（跳过后端代理）
 * 仅用于调试/联调，生产环境应走后端代理
 */
export async function reviewGetAuxDataFromPms(
  pmsBaseUrl: string,
  request: AuxDataRequest,
  auth: { uCode: string; uKey: string } = AUX_DATA_DEFAULT_AUTH,
): Promise<PmsAuxDataResponse> {
  const url = `${pmsBaseUrl.replace(/\/$/, '')}/HD/QueryAssistReview`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      UCode: auth.uCode,
      UKey: auth.uKey,
    },
    body: JSON.stringify(request),
  });
  if (!resp.ok) throw new Error(`PMS 接口返回 ${resp.status}`);
  return await resp.json() as PmsAuxDataResponse;
}

type FavoriteRevision = { revision: number; payload: string };
export function readClearanceFavorites(scope: string) {
  return fetchJson<FavoriteRevision>('/api/review/clearance-favorites?scope=' + encodeURIComponent(scope),{cache:'no-store'});
}
export function saveClearanceFavorites(scope:string,revision:number,payload:string){
  return fetchJson<FavoriteRevision>('/api/review/clearance-favorites',{method:'POST',body:JSON.stringify({scope,revision,payload})});
}
