import { hasReviewClearanceResults, reviewClearanceSnapshotKey, type ReviewClearanceSnapshot } from './reviewClearanceSnapshot';
import { reviewModelVersionKey } from './reviewModelContext';

import type { ReviewModelContext } from './reviewModelContext';
import type { UnifiedMeasurementRecord } from '@/composables/unifiedMeasurement';
import type {
  ElevationDeltaMeasurementRecord,
  ElevationPointMeasurementRecord,
  MeasurementRecord,
  useToolStore,
  XeokitAngleMeasurementRecord,
  XeokitDistanceMeasurementRecord,
  XeokitElevationDeltaMeasurementRecord,
  XeokitElevationPointMeasurementRecord,
} from '@/composables/useToolStore';
import type { SnapshotDimensionDocument } from '@/dimension';
import type { ReviewTask, WorkflowNode, WorkflowStep } from '@/types/auth';

import {
  getReviewAnnotationCheckFromError,
  getReviewApiErrorMessage,
  getReviewEvidenceSaveErrorMessage,
  type ReviewAnnotationCheckResponse,
  type ReviewSnapshotMeasurementPayload,
} from '@/api/reviewApi';

const WORKFLOW_NODE_ORDER: WorkflowNode[] = ['sj', 'jd', 'sh', 'pz'];

export function canFinalizeAtCurrentNode(currentNode?: WorkflowNode): boolean {
  return currentNode === 'pz';
}

export function canSubmitAtCurrentNode(currentNode?: WorkflowNode): boolean {
  return WORKFLOW_NODE_ORDER.includes(currentNode ?? 'sj');
}

export function canReturnAtCurrentNode(currentNode?: WorkflowNode): boolean {
  return WORKFLOW_NODE_ORDER.indexOf(currentNode ?? 'sj') > 0;
}

export function getDefaultReturnTargetNode(currentNode?: WorkflowNode): WorkflowNode {
  const idx = WORKFLOW_NODE_ORDER.indexOf(currentNode ?? 'sj');
  // WORKFLOW_NODE_ORDER 是 sj/jd/sh/pz 四元素常量数组，idx > 0 时 idx-1 必在范围内；
  // 取不到时原代码返回 undefined 会被下游当节点用而崩，这里显式退回 'sj'（与 idx <= 0 分支一致）。
  return idx > 0 ? WORKFLOW_NODE_ORDER[idx - 1] ?? 'sj' : 'sj';
}

export function getAvailableReturnNodes(currentNode?: WorkflowNode): WorkflowNode[] {
  const idx = WORKFLOW_NODE_ORDER.indexOf(currentNode ?? 'sj');
  return idx > 0 ? WORKFLOW_NODE_ORDER.slice(0, idx) : [];
}

export function getSubmitActionLabel(currentNode?: WorkflowNode): string {
  switch (currentNode ?? 'sj') {
    case 'sj':
      return '确认流转至校对';
    case 'jd':
      return '确认流转至审核';
    case 'sh':
      return '确认流转至批准';
    case 'pz':
      return '确认最终批准';
  }
}

export function getWorkflowSubmitBridgeAction(currentNode?: WorkflowNode): 'active' | 'agree' {
  return (currentNode ?? 'sj') === 'sj' ? 'active' : 'agree';
}

export type TaskDetailHistoryItem = {
  action: string;
  userName: string;
  comment?: string;
  timestamp: number;
};

export function mapWorkflowHistoryToTaskDetailItems(history: WorkflowStep[]): TaskDetailHistoryItem[] {
  return history.map((item) => ({
    action: item.action,
    userName: item.operatorName || item.operatorId || '系统',
    comment: item.comment,
    timestamp: item.timestamp,
  }));
}

export type ReviewConfirmSnapshotPayload = {
  clearanceSnapshot?: ReviewClearanceSnapshot;
  modelContext?: ReviewModelContext;
  annotations: unknown[];
  cloudAnnotations: unknown[];
  rectAnnotations: unknown[];
  obbAnnotations: unknown[];
  measurements: ReviewSnapshotMeasurementPayload[];
  dimensionDocument?: SnapshotDimensionDocument;
  dimensionDocumentVersion?: number;
};

type ReviewConfirmSnapshotRecordLike = {
  clearanceSnapshot?: ReviewClearanceSnapshot;
  modelContext?: ReviewModelContext;
  annotations?: unknown[];
  cloudAnnotations?: unknown[];
  rectAnnotations?: unknown[];
  obbAnnotations?: unknown[];
  measurements?: ReviewSnapshotMeasurementPayload[];
  dimensionDocument?: SnapshotDimensionDocument;
  dimensionDocumentVersion?: number;
  confirmedAt?: number;
};

type ReviewConfirmSnapshotPayloadInput = ReviewConfirmSnapshotRecordLike & {
  unifiedMeasurements?: readonly UnifiedMeasurementRecord[];
  legacyMeasurements?: readonly unknown[];
  xeokitDistanceMeasurements?: XeokitDistanceMeasurementRecord[];
  xeokitAngleMeasurements?: XeokitAngleMeasurementRecord[];
  xeokitElevationPointMeasurements?: XeokitElevationPointMeasurementRecord[];
  xeokitElevationDeltaMeasurements?: XeokitElevationDeltaMeasurementRecord[];
};

function convertXeokitMeasurementToClassic(
  measurement:
    | XeokitDistanceMeasurementRecord
    | XeokitAngleMeasurementRecord
    | XeokitElevationPointMeasurementRecord
    | XeokitElevationDeltaMeasurementRecord,
): MeasurementRecord {
  if (measurement.kind === 'angle') {
    return {
      id: measurement.id,
      kind: 'angle',
      origin: measurement.origin,
      corner: measurement.corner,
      target: measurement.target,
      visible: measurement.visible,
      createdAt: measurement.createdAt,
      sourceAnnotationId: measurement.sourceAnnotationId,
      sourceAnnotationType: measurement.sourceAnnotationType,
      formId: measurement.formId,
      taskId: measurement.taskId,
      provenance: measurement.provenance,
    };
  }

  if (measurement.kind === 'elevation_point') {
    const converted: ElevationPointMeasurementRecord = {
      id: measurement.id,
      kind: 'elevation_point',
      point: measurement.point,
      absoluteElevation: measurement.absoluteElevation,
      datumElevation: measurement.datumElevation,
      relativeElevation: measurement.relativeElevation,
      visible: measurement.visible,
      createdAt: measurement.createdAt,
      sourceAnnotationId: measurement.sourceAnnotationId,
      sourceAnnotationType: measurement.sourceAnnotationType,
      formId: measurement.formId,
      taskId: measurement.taskId,
      provenance: measurement.provenance,
    };
    return converted;
  }

  if (measurement.kind === 'elevation_delta') {
    const converted: ElevationDeltaMeasurementRecord = {
      id: measurement.id,
      kind: 'elevation_delta',
      origin: measurement.origin,
      target: measurement.target,
      originElevation: measurement.originElevation,
      targetElevation: measurement.targetElevation,
      deltaElevation: measurement.deltaElevation,
      datumElevation: measurement.datumElevation,
      visible: measurement.visible,
      createdAt: measurement.createdAt,
      sourceAnnotationId: measurement.sourceAnnotationId,
      sourceAnnotationType: measurement.sourceAnnotationType,
      formId: measurement.formId,
      taskId: measurement.taskId,
      provenance: measurement.provenance,
    };
    return converted;
  }

  return {
    id: measurement.id,
    kind: 'distance',
    origin: measurement.origin,
    target: measurement.target,
    visible: measurement.visible,
    createdAt: measurement.createdAt,
    sourceAnnotationId: measurement.sourceAnnotationId,
    sourceAnnotationType: measurement.sourceAnnotationType,
    formId: measurement.formId,
    taskId: measurement.taskId,
    provenance: measurement.provenance,
  };
}

function dedupeSnapshotCollection(items: unknown[]): unknown[] {
  const keyedItems = new Map<string, unknown>();
  const anonymousItems = new Set<string>();
  const dedupedAnonymousItems: unknown[] = [];

  for (const item of items) {
    const itemId = getSnapshotItemId(item);
    if (itemId) {
      keyedItems.set(itemId, item);
      continue;
    }

    const itemKey = buildSnapshotItemKey(item);
    if (anonymousItems.has(itemKey)) continue;
    anonymousItems.add(itemKey);
    dedupedAnonymousItems.push(item);
  }

  return [...keyedItems.values(), ...dedupedAnonymousItems];
}

// 已确认的旧条目由记录提供单号；未绑定的本机草稿不能借用当前单号。
function scopeReviewEvidence(
  payload: ReviewConfirmSnapshotPayload,
  formId?: string | null,
  confirmed = false,
): ReviewConfirmSnapshotPayload {
  const form = formId?.trim();
  if (!form) return payload;
  const belongs = (item: unknown, allowUnbound = confirmed) => {
    if (!isPlainObject(item)) return false;
    const id = typeof item.formId === 'string' ? item.formId.trim() : '';
    return id ? id === form : allowUnbound;
  };
  const annotation = (item: unknown) => belongs(item);
  return {
    ...payload,
    annotations: payload.annotations.filter(annotation),
    cloudAnnotations: payload.cloudAnnotations.filter(annotation),
    rectAnnotations: payload.rectAnnotations.filter(annotation),
    obbAnnotations: payload.obbAnnotations.filter(annotation),
    // 独立测量没有自动盖单号，仍可确认；显式属于其他单据的测量不可带入。
    measurements: payload.measurements.filter(item => belongs(item, true)),
  };
}

export function readReviewDraft(
  tools: ReturnType<typeof useToolStore>,
  context: Pick<ReviewConfirmSnapshotPayload, 'modelContext' | 'clearanceSnapshot' | 'dimensionDocument' | 'dimensionDocumentVersion'>,
  formId?: string | null,
): ReviewConfirmSnapshotPayload {
  return scopeReviewEvidence(buildReviewConfirmSnapshotPayload({
    ...context,
    annotations: tools.annotations?.value,
    cloudAnnotations: tools.cloudAnnotations?.value,
    rectAnnotations: tools.rectAnnotations?.value,
    obbAnnotations: tools.obbAnnotations?.value,
    measurements: [...(tools.measurements?.value ?? [])],
    unifiedMeasurements: [...(tools.unifiedMeasurements?.value ?? [])],
    legacyMeasurements: [...(tools.legacyMeasurements?.value ?? [])],
    xeokitDistanceMeasurements: [...(tools.xeokitDistanceMeasurements?.value ?? [])],
    xeokitAngleMeasurements: [...(tools.xeokitAngleMeasurements?.value ?? [])],
    xeokitElevationPointMeasurements: [...(tools.xeokitElevationPointMeasurements?.value ?? [])],
    xeokitElevationDeltaMeasurements: [...(tools.xeokitElevationDeltaMeasurements?.value ?? [])],
  }), formId);
}

export function buildReviewConfirmSnapshotPayload(
  payload: ReviewConfirmSnapshotPayloadInput,
): ReviewConfirmSnapshotPayload {
  const compatibilityXeokitCount =
    (payload.xeokitDistanceMeasurements?.length ?? 0)
    + (payload.xeokitAngleMeasurements?.length ?? 0)
    + (payload.xeokitElevationPointMeasurements?.length ?? 0)
    + (payload.xeokitElevationDeltaMeasurements?.length ?? 0);
  const unifiedMeasurements = (
    payload.unifiedMeasurements !== undefined
    && (payload.unifiedMeasurements.length > 0 || compatibilityXeokitCount === 0)
  )
    ? payload.unifiedMeasurements.map(measurement => ({ ...measurement }))
    : undefined;
  const xeokitMeasurements = unifiedMeasurements === undefined
    ? [
      ...(payload.xeokitDistanceMeasurements ?? [])
        .filter((measurement) => !measurement.approximate)
        .map(convertXeokitMeasurementToClassic),
      ...(payload.xeokitAngleMeasurements ?? [])
        .filter((measurement) => !measurement.approximate)
        .map(convertXeokitMeasurementToClassic),
      ...(payload.xeokitElevationPointMeasurements ?? [])
        .filter((measurement) => !measurement.approximate)
        .map(convertXeokitMeasurementToClassic),
      ...(payload.xeokitElevationDeltaMeasurements ?? [])
        .filter((measurement) => !measurement.approximate)
        .map(convertXeokitMeasurementToClassic),
    ]
    : [];
  const legacyMeasurements = (payload.legacyMeasurements ?? []).filter(
    (measurement): measurement is ReviewSnapshotMeasurementPayload => (
      !!measurement
      && typeof measurement === 'object'
      && typeof (measurement as { id?: unknown }).id === 'string'
    ),
  );

  return {
    annotations: [...(payload.annotations ?? [])],
    ...(payload.clearanceSnapshot ? { clearanceSnapshot: payload.clearanceSnapshot } : {}),
    ...(payload.modelContext ? { modelContext: payload.modelContext } : {}),
    cloudAnnotations: [...(payload.cloudAnnotations ?? [])],
    rectAnnotations: [...(payload.rectAnnotations ?? [])],
    obbAnnotations: [...(payload.obbAnnotations ?? [])],
    measurements: dedupeSnapshotCollection([
      ...(payload.measurements ?? []),
      ...xeokitMeasurements,
      ...legacyMeasurements,
      ...(unifiedMeasurements ?? []),
    ]) as ReviewSnapshotMeasurementPayload[],
    ...(payload.dimensionDocument
      ? { dimensionDocument: payload.dimensionDocument }
      : {}),
    ...(payload.dimensionDocumentVersion !== undefined
      ? { dimensionDocumentVersion: payload.dimensionDocumentVersion }
      : {}),
  };
}

export function buildReviewConfirmSnapshotPayloadFromRecords(
  records: ReviewConfirmSnapshotRecordLike[],
  formId?: string | null,
): ReviewConfirmSnapshotPayload {
  const latestDimensionRecord = records
    .filter((record) => record.dimensionDocument !== undefined)
    .sort((a, b) => (
      (b.dimensionDocumentVersion ?? 0) - (a.dimensionDocumentVersion ?? 0)
      || (b.confirmedAt ?? 0) - (a.confirmedAt ?? 0)
    ))[0];
  return scopeReviewEvidence(buildReviewConfirmSnapshotPayload({
    clearanceSnapshot: records.filter(record => record.clearanceSnapshot).sort((a, b) => (b.confirmedAt ?? 0) - (a.confirmedAt ?? 0))[0]?.clearanceSnapshot,
    modelContext: records.filter(record => record.modelContext).sort((a, b) => (b.confirmedAt ?? 0) - (a.confirmedAt ?? 0))[0]?.modelContext,
    annotations: records.flatMap((record) => record.annotations ?? []),
    cloudAnnotations: records.flatMap((record) => record.cloudAnnotations ?? []),
    rectAnnotations: records.flatMap((record) => record.rectAnnotations ?? []),
    obbAnnotations: records.flatMap((record) => record.obbAnnotations ?? []),
    measurements: records.flatMap((record) => record.measurements ?? []),
    dimensionDocument: latestDimensionRecord?.dimensionDocument,
    dimensionDocumentVersion: latestDimensionRecord?.dimensionDocumentVersion,
  }), formId, true);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function omitSnapshotPresentationFields(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => omitSnapshotPresentationFields(item));
  }
  if (!isPlainObject(value)) return value;

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== 'collapsed')
      .map(([key, entry]) => [key, omitSnapshotPresentationFields(entry)])
  );
}

function getSnapshotObjectSortKey(value: unknown): string {
  if (!isPlainObject(value)) return JSON.stringify(value);
  const id = typeof value.id === 'string' ? value.id : '';
  const createdAt = typeof value.createdAt === 'number' || typeof value.createdAt === 'string'
    ? String(value.createdAt)
    : '';
  const kind = typeof value.kind === 'string' ? value.kind : '';
  return `${id}|${createdAt}|${kind}|${JSON.stringify(value)}`;
}

function normalizeSnapshotValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    const normalized = value.map((item) => normalizeSnapshotValue(item));
    if (normalized.every((item) => typeof item === 'string')) {
      return [...normalized].sort((a, b) => String(a).localeCompare(String(b)));
    }
    if (normalized.every((item) => isPlainObject(item))) {
      return [...normalized].sort((a, b) => getSnapshotObjectSortKey(a).localeCompare(getSnapshotObjectSortKey(b)));
    }
    return normalized;
  }
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort((a, b) => a.localeCompare(b))
      .map((key) => [key, normalizeSnapshotValue(value[key])])
  );
}

function normalizeSnapshotForComparison(value: unknown): unknown {
  return normalizeSnapshotValue(omitSnapshotPresentationFields(value));
}

/**
 * 条目上不是用户证据、但回放和水合会改写的字段，比较时不看。不剔掉的话，一张什么都没动的已确认单据
 * 重新打开就会显示「有未确认修改」：
 * - `formId` / `taskId`：记录里的条目没带归属时，回放会按记录补上（`reviewRecordReplay` 的 `injectContextIntoItems`）；
 * - `comments`：评论走自己的接口，进场景时还会补一个空数组；
 * - `visible`：显隐是视图状态，测量从本机容器水合回来一律先隐藏（`hideRestoredMeasurements`）；
 * - `reviewState`：批注处理状态由独立接口 `/api/review/annotation-states` 维护，回放/轮询同步会补上归属与更新人等 8 个字段，设计/校对处理后也会变化，不属于确认记录证据（#212）；
 * - 测量的 `source`：经典测量回放后被标成 `replay`。
 * 值为 null 的键按没有这个键算：回放会把缺省的 provenance 字段补成 null。
 */
const ANNOTATION_NON_EVIDENCE_FIELDS: ReadonlySet<string> = new Set([
  'formId',
  'taskId',
  'comments',
  'visible',
  'reviewState',
]);
const MEASUREMENT_NON_EVIDENCE_FIELDS: ReadonlySet<string> = new Set(['formId', 'taskId', 'visible', 'source']);

function omitNullEntries(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => omitNullEntries(item));
  }
  if (!isPlainObject(value)) return value;

  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry !== null)
      .map(([key, entry]) => [key, omitNullEntries(entry)])
  );
}

function toEvidenceComparableItem(item: unknown, nonEvidenceFields: ReadonlySet<string>): unknown {
  if (!isPlainObject(item)) return item;
  return omitNullEntries(Object.fromEntries(
    Object.entries(item).filter(([key]) => !nonEvidenceFields.has(key))
  ));
}

function normalizeSnapshotItemsForComparison(
  items: readonly unknown[],
  nonEvidenceFields: ReadonlySet<string>,
): unknown {
  return normalizeSnapshotForComparison(items.map((item) => toEvidenceComparableItem(item, nonEvidenceFields)));
}

/**
 * 尺寸文档参与内容比对的口径：一份**从未落过版的空文档**（没有任何尺寸记录，且 `dimensionDocumentVersion` 为 0 / 缺省）
 * 等价于「没有尺寸文档」。视口一打开就会给当前工程绑一份本地空文档（`dimension-document:local:project=…`，baseVersion 0），
 * 它不代表用户写了任何东西；不归一的话，一个什么都没画的任务也会被判成「有未确认修改」——U0 状态条本机行显示
 * 「已存 · 未落库」而不是「无草稿」，「确认当前数据」也一直亮着。
 * 已经有版本号的空文档仍算内容：它可能是把已落库的尺寸删光（dirty）之后的样子，删除也要能确认下去。
 */
function normalizeDimensionDocumentForComparison(
  payload: Pick<ReviewConfirmSnapshotPayload, 'dimensionDocument' | 'dimensionDocumentVersion'>,
): unknown {
  const document = payload.dimensionDocument;
  if (!document) return undefined;
  const records = (document as { records?: unknown }).records;
  const neverPersisted = !payload.dimensionDocumentVersion;
  if (neverPersisted && Array.isArray(records) && records.length === 0) return undefined;
  return normalizeSnapshotForComparison(document);
}

/** 无结果的净距快照视同不存在；内嵌模型上下文只保留版本键，节点和查看方式不参与比较。 */
function reviewClearanceEvidenceKey(snapshot: ReviewClearanceSnapshot | undefined): string | undefined {
  if (!snapshot || !hasReviewClearanceResults(snapshot)) return undefined;
  const comparison = snapshot.modelContext.comparison;
  return reviewClearanceSnapshotKey({
    ...snapshot,
    modelContext: {
      ...snapshot.modelContext,
      node: 'sj',
      comparison: comparison
        ? { ...comparison, viewMode: 'single', activeSide: 'after', diffOnly: false }
        : null,
    },
  });
}

export function buildReviewConfirmSnapshotKey(payload: ReviewConfirmSnapshotPayload): string {
  return JSON.stringify({
    clearanceSnapshot: reviewClearanceEvidenceKey(payload.clearanceSnapshot),
    modelContext: payload.modelContext ? reviewModelVersionKey(payload.modelContext) : undefined,
    annotations: normalizeSnapshotItemsForComparison(payload.annotations, ANNOTATION_NON_EVIDENCE_FIELDS),
    cloudAnnotations: normalizeSnapshotItemsForComparison(payload.cloudAnnotations, ANNOTATION_NON_EVIDENCE_FIELDS),
    rectAnnotations: normalizeSnapshotItemsForComparison(payload.rectAnnotations, ANNOTATION_NON_EVIDENCE_FIELDS),
    obbAnnotations: normalizeSnapshotItemsForComparison(payload.obbAnnotations, ANNOTATION_NON_EVIDENCE_FIELDS),
    measurements: normalizeSnapshotItemsForComparison(payload.measurements, MEASUREMENT_NON_EVIDENCE_FIELDS),
    dimensionDocument: normalizeDimensionDocumentForComparison(payload),
  });
}

function buildSnapshotItemKey(item: unknown, nonEvidenceFields?: ReadonlySet<string>): string {
  return JSON.stringify(normalizeSnapshotForComparison(
    nonEvidenceFields ? toEvidenceComparableItem(item, nonEvidenceFields) : item
  ));
}

function getSnapshotItemId(item: unknown): string | null {
  if (!isPlainObject(item)) return null;
  const id = item.id;
  if (typeof id !== 'string') return null;
  const trimmed = id.trim();
  return trimmed || null;
}

function diffSnapshotCollection(
  current: unknown[],
  baseline: unknown[],
  nonEvidenceFields: ReadonlySet<string>,
): unknown[] {
  const baselineById = new Map<string, string>();
  const baselineWithoutId = new Set<string>();

  for (const item of baseline) {
    const itemId = getSnapshotItemId(item);
    const itemKey = buildSnapshotItemKey(item, nonEvidenceFields);
    if (itemId) {
      baselineById.set(itemId, itemKey);
      continue;
    }
    baselineWithoutId.add(itemKey);
  }

  const emittedWithId = new Set<string>();
  const emittedWithoutId = new Set<string>();

  return current.filter((item) => {
    const itemId = getSnapshotItemId(item);
    const itemKey = buildSnapshotItemKey(item, nonEvidenceFields);
    if (itemId) {
      if (baselineById.get(itemId) === itemKey) return false;
      const dedupeKey = `${itemId}|${itemKey}`;
      if (emittedWithId.has(dedupeKey)) return false;
      emittedWithId.add(dedupeKey);
      return true;
    }
    if (baselineWithoutId.has(itemKey)) return false;
    if (emittedWithoutId.has(itemKey)) return false;
    emittedWithoutId.add(itemKey);
    return true;
  });
}

function hasNoDimensionRecords(
  payload: Pick<ReviewConfirmSnapshotPayload, 'dimensionDocument'>,
): boolean {
  const document = payload.dimensionDocument;
  if (!document) return true;
  const records = (document as { records?: unknown }).records;
  return Array.isArray(records) && records.length === 0;
}

/**
 * 判断两份快照的尺寸文档是否有实质差异：
 * - 基线已经落过一份空尺寸文档（records 为空，例如老后端 0.1.44 顺带落的版本 1 空文档）且当前也是空尺寸文档（本地版本 0 或未绑定）时，
 *   两侧均无任何尺寸记录，判为无差异（#212）；
 * - 其余情形按 `normalizeDimensionDocumentForComparison` 严格比对，保留「已落版删光尺寸后与无基线有差异」的契约。
 */
function hasDimensionDocumentDifference(
  current: Pick<ReviewConfirmSnapshotPayload, 'dimensionDocument' | 'dimensionDocumentVersion'>,
  baseline: Pick<ReviewConfirmSnapshotPayload, 'dimensionDocument' | 'dimensionDocumentVersion'>,
): boolean {
  if (baseline.dimensionDocument && hasNoDimensionRecords(baseline) && hasNoDimensionRecords(current)) {
    return false;
  }
  return JSON.stringify(normalizeDimensionDocumentForComparison(current) ?? null)
    !== JSON.stringify(normalizeDimensionDocumentForComparison(baseline) ?? null);
}

export function buildUnsavedReviewConfirmPayload(
  current: ReviewConfirmSnapshotPayload,
  baseline: ReviewConfirmSnapshotPayload
): ReviewConfirmSnapshotPayload {
  const currentClearanceKey = reviewClearanceEvidenceKey(current.clearanceSnapshot);
  const baselineClearanceKey = reviewClearanceEvidenceKey(baseline.clearanceSnapshot);
  const currentVersionKey = current.modelContext ? reviewModelVersionKey(current.modelContext) : undefined;
  const baselineVersionKey = baseline.modelContext ? reviewModelVersionKey(baseline.modelContext) : undefined;
  return {
    ...(current.clearanceSnapshot && currentClearanceKey !== baselineClearanceKey
      ? { clearanceSnapshot: current.clearanceSnapshot } : {}),
    ...(current.modelContext && currentVersionKey !== baselineVersionKey
      ? { modelContext: current.modelContext } : {}),
    annotations: diffSnapshotCollection(current.annotations, baseline.annotations, ANNOTATION_NON_EVIDENCE_FIELDS),
    cloudAnnotations: diffSnapshotCollection(current.cloudAnnotations, baseline.cloudAnnotations, ANNOTATION_NON_EVIDENCE_FIELDS),
    rectAnnotations: diffSnapshotCollection(current.rectAnnotations, baseline.rectAnnotations, ANNOTATION_NON_EVIDENCE_FIELDS),
    obbAnnotations: diffSnapshotCollection(current.obbAnnotations, baseline.obbAnnotations, ANNOTATION_NON_EVIDENCE_FIELDS),
    // diffSnapshotCollection 保持逐项原样透传（只做 id/内容比对），因此返回值就是 measurements 的子集，
    // 这里补回元素类型即可，不改运行路径。
    measurements: diffSnapshotCollection(current.measurements, baseline.measurements, MEASUREMENT_NON_EVIDENCE_FIELDS) as ReviewSnapshotMeasurementPayload[],
    ...(hasDimensionDocumentDifference(current, baseline)
      ? {
        dimensionDocument: current.dimensionDocument,
        dimensionDocumentVersion: current.dimensionDocumentVersion,
      }
      : {}),
  };
}

function omitReviewState(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => omitReviewState(item));
  }
  if (!isPlainObject(value)) return value;

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== 'reviewState')
      .map(([key, entry]) => [key, omitReviewState(entry)])
  );
}

export function buildReviewEvidenceSnapshotPayload(
  payload: ReviewConfirmSnapshotPayload
): ReviewConfirmSnapshotPayload {
  return {
    ...(payload.clearanceSnapshot ? { clearanceSnapshot: payload.clearanceSnapshot } : {}),
    ...(payload.modelContext ? { modelContext: payload.modelContext } : {}),
    annotations: payload.annotations.map((item) => omitReviewState(item)),
    cloudAnnotations: payload.cloudAnnotations.map((item) => omitReviewState(item)),
    rectAnnotations: payload.rectAnnotations.map((item) => omitReviewState(item)),
    obbAnnotations: payload.obbAnnotations.map((item) => omitReviewState(item)),
    measurements: payload.measurements,
    ...(payload.dimensionDocument
      ? { dimensionDocument: payload.dimensionDocument }
      : {}),
    ...(payload.dimensionDocumentVersion !== undefined
      ? { dimensionDocumentVersion: payload.dimensionDocumentVersion }
      : {}),
  };
}

export function buildReviewEvidenceSnapshotKey(payload: ReviewConfirmSnapshotPayload): string {
  const evidence = buildReviewEvidenceSnapshotPayload(payload);
  return buildReviewConfirmSnapshotKey({ ...evidence, modelContext: undefined });
}

/**
 * 比较当前草稿与已确认基线是否存在未确认的用户证据差异（状态条与确认按钮共用同一语义）。
 * 当基线已存空尺寸文档且当前也是空尺寸文档（如本地版本 0 / 未绑定）时，视为无尺寸差异（#212）。
 */
export function hasUnsavedReviewEvidenceChanges(
  current: ReviewConfirmSnapshotPayload,
  baseline: ReviewConfirmSnapshotPayload,
): boolean {
  const ignoreBothEmptyDimension = Boolean(
    baseline.dimensionDocument
    && hasNoDimensionRecords(baseline)
    && hasNoDimensionRecords(current)
  );
  const comparableCurrent = ignoreBothEmptyDimension
    ? { ...current, dimensionDocument: undefined, dimensionDocumentVersion: undefined }
    : current;
  const comparableBaseline = ignoreBothEmptyDimension
    ? { ...baseline, dimensionDocument: undefined, dimensionDocumentVersion: undefined }
    : baseline;
  return buildReviewEvidenceSnapshotKey(comparableCurrent) !== buildReviewEvidenceSnapshotKey(comparableBaseline);
}

export function buildUnsavedReviewEvidencePayload(
  current: ReviewConfirmSnapshotPayload,
  baseline: ReviewConfirmSnapshotPayload
): ReviewConfirmSnapshotPayload {
  return buildUnsavedReviewConfirmPayload(
    buildReviewEvidenceSnapshotPayload(current),
    buildReviewEvidenceSnapshotPayload(baseline)
  );
}

export function buildSubmitBlockingReviewConfirmPayload(
  current: ReviewConfirmSnapshotPayload,
  baseline: ReviewConfirmSnapshotPayload
): ReviewConfirmSnapshotPayload {
  const payload = buildUnsavedReviewEvidencePayload(current, baseline);
  return {
    ...payload,
    obbAnnotations: [],
  };
}

export function hasReviewConfirmPayloadData(payload: ReviewConfirmSnapshotPayload): boolean {
  return payload.annotations.length > 0
    || payload.cloudAnnotations.length > 0
    || payload.rectAnnotations.length > 0
    || payload.obbAnnotations.length > 0
    || payload.measurements.length > 0
    || payload.dimensionDocument !== undefined
    || payload.modelContext !== undefined
    || payload.clearanceSnapshot !== undefined;
}

/** 用户证据：四类批注、测量、已落版尺寸、有结果的净距。模型上下文永远不算证据。 */
export function hasReviewEvidenceData(payload: ReviewConfirmSnapshotPayload): boolean {
  return payload.annotations.length > 0
    || payload.cloudAnnotations.length > 0
    || payload.rectAnnotations.length > 0
    || payload.obbAnnotations.length > 0
    || payload.measurements.length > 0
    || normalizeDimensionDocumentForComparison(payload) !== undefined
    || (payload.clearanceSnapshot !== undefined && hasReviewClearanceResults(payload.clearanceSnapshot));
}

export function hasSubmitBlockingReviewConfirmPayloadData(
  payload: ReviewConfirmSnapshotPayload
): boolean {
  return payload.annotations.length > 0
    || payload.cloudAnnotations.length > 0
    || payload.rectAnnotations.length > 0
    || payload.measurements.length > 0
    || normalizeDimensionDocumentForComparison(payload) !== undefined
    // 差异 payload 里出现净距快照，表示结果有增删；空快照只在「删光结果」时被放进来。
    || payload.clearanceSnapshot !== undefined;
}

function resolveReviewAnnotationCheckMessage(
  response: ReviewAnnotationCheckResponse['data'] | undefined,
  currentNode?: WorkflowNode,
  fallbackMessage = '批注检查失败，请稍后重试'
): string {
  if (response?.recommendedAction === 'return') {
    return response.message || '当前应驳回，不可直接流转到下一节点';
  }

  if (response?.recommendedAction === 'block') {
    return response.message || (
      currentNode === 'sj'
        ? '当前仍有未处理批注，请先处理并确认数据后再继续'
        : '当前仍有待确认批注，请逐条确认后再继续'
    );
  }

  return fallbackMessage;
}

export async function runReviewSubmitPreflight(options: {
  hasUnsavedBlockingData: boolean;
  taskId?: string;
  currentNode?: WorkflowNode;
  checkAnnotations: () => Promise<ReviewAnnotationCheckResponse>;
}): Promise<{ allowed: boolean; message?: string }> {
  if (options.hasUnsavedBlockingData) {
    return {
      allowed: false,
      message: '请先确认数据，再执行流转',
    };
  }

  if (!options.taskId) {
    return {
      allowed: false,
      message: '当前任务不存在，无法提交',
    };
  }

  try {
    const response = await options.checkAnnotations();
    if (response.success && response.data?.passed) {
      return { allowed: true };
    }

    return {
      allowed: false,
      message: resolveReviewAnnotationCheckMessage(
        response.data,
        options.currentNode,
        response.errorMessage || '批注检查失败，请稍后重试'
      ),
    };
  } catch (error) {
    return {
      allowed: false,
      message: resolveReviewSubmitErrorMessage(
        error,
        options.currentNode,
        '批注检查失败，请稍后重试'
      ),
    };
  }
}

export function resolveReviewSubmitErrorMessage(
  error: unknown,
  currentNode?: WorkflowNode,
  fallbackMessage = '提交流转失败'
): string {
  const annotationCheck = getReviewAnnotationCheckFromError(error);
  if (annotationCheck) {
    return resolveReviewAnnotationCheckMessage(annotationCheck, currentNode, fallbackMessage);
  }

  return getReviewApiErrorMessage(error, fallbackMessage);
}

export function resolveReviewEvidenceSaveErrorMessage(
  error: unknown,
  fallbackMessage = '保存新增证据失败',
): string {
  return getReviewEvidenceSaveErrorMessage(error, fallbackMessage);
}

type ConfirmCurrentDataOptions<TPayload> = {
  hasPendingData: boolean;
  payload: TPayload;
  addConfirmedRecord: (payload: TPayload) => Promise<string>;
  clearDraftData: () => void;
  resetNote: () => void;
};

export function countReviewConfirmEvidenceItems(
  payload: Pick<
    ReviewConfirmSnapshotPayload,
    'annotations' | 'cloudAnnotations' | 'rectAnnotations' | 'obbAnnotations' | 'measurements'
  >,
): number {
  return (
    payload.annotations.length
    + payload.cloudAnnotations.length
    + payload.rectAnnotations.length
    + payload.obbAnnotations.length
    + payload.measurements.length
  );
}

/**
 * 确认记录回放中断或净距比较未决时禁止直接保存，防止用不完整或空白画布覆盖已确认记录。
 */
export function hasMissingConfirmedAnnotation(
  current: ReviewConfirmSnapshotPayload,
  baseline: ReviewConfirmSnapshotPayload,
): boolean {
  // 数组缺项不能证明用户明确要求删除，整槽写入前必须先恢复已确认的条目。
  return (['annotations', 'cloudAnnotations', 'rectAnnotations', 'obbAnnotations'] as const).some(field => {
    const ids = new Set(current[field].map(getSnapshotItemId));
    return baseline[field].some(item => {
      const id = getSnapshotItemId(item);
      return id !== null && !ids.has(id);
    });
  });
}

export function getReviewConfirmRestoreBlockReason(params: {
  restoreError?: string | null;
  hasUnresolvedClearanceConflict?: boolean;
  currentDraft: ReviewConfirmSnapshotPayload;
  confirmedSnapshot: ReviewConfirmSnapshotPayload;
}): string | null {
  const errorText = typeof params.restoreError === 'string' ? params.restoreError.trim() : '';
  if (errorText) {
    const currentCount = countReviewConfirmEvidenceItems(params.currentDraft);
    const confirmedCount = countReviewConfirmEvidenceItems(params.confirmedSnapshot);
    if (currentCount < confirmedCount) {
      return '确认记录回放中断且当前条目少于已确认记录，已暂停保存以防覆盖；请先处理提示或重试回放';
    }
    return '确认记录回放尚未完成，请先处理回放提示或重试回放后再保存';
  }
  if (params.hasUnresolvedClearanceConflict) {
    return '净距比较尚未处理，请先选择「保留本机结果」或「备份本机并恢复云端」后再保存';
  }
  if (hasMissingConfirmedAnnotation(params.currentDraft, params.confirmedSnapshot)) {
    return '当前草稿缺少已确认批注，请先恢复已确认数据再保存或流转';
  }
  return null;
}

export async function confirmCurrentDataSafely<TPayload>(
  options: ConfirmCurrentDataOptions<TPayload>
): Promise<boolean> {
  if (!options.hasPendingData) return false;
  await options.addConfirmedRecord(options.payload);
  options.clearDraftData();
  options.resetNote();
  return true;
}

type FinalizeTaskDecisionOptions = {
  updateTaskStatus: (
    taskId: string,
    status: ReviewTask['status'],
    comment?: string
  ) => Promise<void>;
  clearCurrentTask: () => void;
  taskId: string;
  status: 'approved' | 'rejected';
  comment?: string;
};

export async function finalizeTaskDecisionSafely(
  options: FinalizeTaskDecisionOptions
): Promise<void> {
  await options.updateTaskStatus(options.taskId, options.status, options.comment);
  options.clearCurrentTask();
}

type SubmitTaskToNextNodeSafelyOptions = {
  canSubmit: boolean;
  taskId?: string;
  currentNode?: WorkflowNode;
  submitComment: { value: string };
  showSubmitDialog: { value: boolean };
  workflowActionLoading: { value: boolean };
  workflowError: { value: string | null };
  beforeSubmit?: () => Promise<{ allowed: boolean; message?: string }>;
  submitTaskToNextNode: (taskId: string, comment?: string) => Promise<void>;
  refreshCurrentTask: (taskId: string) => Promise<void>;
  loadWorkflow: (taskId: string) => Promise<void>;
  emitToast: (payload: { message: string }) => void;
};

export async function submitTaskToNextNodeSafely(
  options: SubmitTaskToNextNodeSafelyOptions
): Promise<boolean> {
  if (!options.taskId || !options.canSubmit) return false;

  options.workflowActionLoading.value = true;
  options.workflowError.value = null;
  const trimmedComment = options.submitComment.value.trim();

  try {
    if (options.beforeSubmit) {
      const preflight = await options.beforeSubmit();
      if (!preflight.allowed) {
        options.workflowError.value = preflight.message || '提交流转前校验未通过';
        return false;
      }
    }

    await options.submitTaskToNextNode(options.taskId, trimmedComment || undefined);
    await options.refreshCurrentTask(options.taskId);
    await options.loadWorkflow(options.taskId);
    options.emitToast({ message: '已确认提交流转' });
    options.showSubmitDialog.value = false;
    options.submitComment.value = '';
    return true;
  } catch (e) {
    options.workflowError.value = resolveReviewSubmitErrorMessage(e, options.currentNode);
    return false;
  } finally {
    options.workflowActionLoading.value = false;
  }
}
