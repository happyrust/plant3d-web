import { computed, onMounted, ref, watch } from 'vue';

import { useToolStore } from './useToolStore';

import type {
  AnnotationRecord,
  CloudAnnotationRecord,
  MeasurementRecord,
  ObbAnnotationRecord,
  RectAnnotationRecord,
} from './useToolStore';
import type { DimensionDocumentSession } from '@/dimension';
import type { ReviewTask, WorkflowNode } from '@/types/auth';

import {
  reviewRecordCreate,
  reviewRecordDelete,
  reviewRecordGetByTaskId,
  reviewRecordClearByTaskId,
  reviewTaskGetById,
  reviewTaskGetHistory,
  reviewWorkflowSyncMutation,
  reviewVerifyWorkflow,
  getReviewUserWebSocketUrl,
  type ConfirmedRecordData,
  type ReviewAnnotationCheckResult,
  type ReviewHistoryItem,
  type WorkflowVerifyData,
  type WorkflowVerifyNextStep,
} from '@/api/reviewApi';
import {
  readPersistedEmbedModeParams,
  resolveTrustedEmbedIdentity,
} from '@/components/review/embedRoleLanding';
import { ReviewClearanceConflictError, reviewClearanceSnapshotKey, type ReviewClearanceConflict, type ReviewClearanceResolution, type ReviewClearanceSnapshot } from '@/components/review/reviewClearanceSnapshot';
import { isReviewModelContext, reviewModelContextKey, reviewModelVersionKey, type ReviewModelContext } from '@/components/review/reviewModelContext';
import { currentReviewRecordGroup, groupReviewRecordsByModelVersion } from '@/components/review/reviewModelVersionGroups';
import {
  readReviewDraft,
  buildReviewConfirmSnapshotPayloadFromRecords,
  buildUnsavedReviewEvidencePayload,
  getReviewConfirmRestoreBlockReason,
  hasReviewEvidenceData,
} from '@/components/review/reviewPanelActions';
import { useUserStore } from '@/composables/useUserStore';
import {
  dimensionConflictStateFromError,
  dimensionDocumentFromSnapshot,
  dimensionDocumentToSnapshot,
  type DimensionDocumentState,
  type ReplayPendingCommandsResult,
  type SnapshotDimensionDocument,
} from '@/dimension';

export type ConfirmedRecord = {
  clearanceSnapshot?: ReviewClearanceSnapshot;
  recordRevision?: string;
  currentNode?: string;
  operatorId?: string;
  modelContext?: ReviewModelContext;
  id: string;
  taskId?: string;
  formId?: string;
  type: 'batch';
  annotations: AnnotationRecord[];
  cloudAnnotations: CloudAnnotationRecord[];
  rectAnnotations: RectAnnotationRecord[];
  obbAnnotations?: ObbAnnotationRecord[];
  measurements: MeasurementRecord[];
  dimensionDocument?: SnapshotDimensionDocument;
  dimensionDocumentVersion?: number;
  confirmedAt: number;
  note: string;
};

type ReviewPersistedState = {
  version: 2;
  reviewMode: boolean;
  confirmedRecords: ConfirmedRecord[];
  useBackend: boolean;
};

const STORAGE_KEY = 'plant3d-web-review-v2';
const STORAGE_KEY_V1 = 'plant3d-web-review-v1';

// 配置：是否使用后端 API
const USE_BACKEND = ref(true);

function loadPersisted(): ReviewPersistedState {
  if (typeof localStorage === 'undefined') {
    return { version: 2, reviewMode: false, confirmedRecords: [], useBackend: true };
  }

  try {
    // 尝试加载 V2
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as ReviewPersistedState;
      if (parsed && parsed.version === 2) {
        return {
          version: 2,
          reviewMode: parsed.reviewMode ?? false,
          confirmedRecords: Array.isArray(parsed.confirmedRecords) ? parsed.confirmedRecords : [],
          useBackend: parsed.useBackend ?? true,
        };
      }
    }

    // 兼容 V1
    const rawV1 = localStorage.getItem(STORAGE_KEY_V1);
    if (rawV1) {
      const parsed = JSON.parse(rawV1);
      if (parsed && parsed.version === 1) {
        return {
          version: 2,
          reviewMode: parsed.reviewMode ?? false,
          confirmedRecords: Array.isArray(parsed.confirmedRecords) ? parsed.confirmedRecords : [],
          useBackend: true,
        };
      }
    }
  } catch {
    // ignore
  }

  return { version: 2, reviewMode: false, confirmedRecords: [], useBackend: true };
}

const persisted = loadPersisted();
USE_BACKEND.value = persisted.useBackend;

const reviewMode = ref<boolean>(persisted.reviewMode);
const confirmedRecords = ref<ConfirmedRecord[]>([]);
const currentTask = ref<ReviewTask | null>(null);
const selectedReviewModelGroup = ref<{ scope: string; key: string | null } | null>(null);
function reviewModelGroupScope(): string { return JSON.stringify([currentTask.value?.id ?? null, currentTask.value?.formId ?? null]); }
function getSelectedReviewModelGroup(): string | null {
  return selectedReviewModelGroup.value?.scope === reviewModelGroupScope() ? selectedReviewModelGroup.value.key : null;
}
function selectReviewModelGroup(key: string | null): void {
  selectedReviewModelGroup.value = { scope: reviewModelGroupScope(), key };
}
const confirmedRecordsRestoreErrorState = ref<{ scope: string; message: string } | null>(null);
// 场景重绘成功不能解除服务器确认记录尚未读到的保护。
const recordsReadBlock = ref<{ taskId: string; message: string } | null>(null);
const confirmedRecordsRestoreError = computed(() => {
  if (recordsReadBlock.value && recordsReadBlock.value.taskId === currentTask.value?.id) {
    return recordsReadBlock.value.message;
  }
  return confirmedRecordsRestoreErrorState.value?.scope === reviewModelGroupScope()
    ? confirmedRecordsRestoreErrorState.value.message
    : null;
});
function setConfirmedRecordsRestoreError(message: string | null): void {
  const trimmed = typeof message === 'string' ? message.trim() : '';
  confirmedRecordsRestoreErrorState.value = trimmed
    ? { scope: reviewModelGroupScope(), message: trimmed }
    : null;
}
let taskActivationEpoch = 0;
let recordsLoadSequence = 0;
const loading = ref(false);
const error = ref<string | null>(null);
const reviewHistory = ref<ReviewHistoryItem[]>([]);
let activeDimensionDocumentSession: DimensionDocumentSession | null = null;
let modelContextProvider: (() => ReviewModelContext | null) | null = null;
type ReviewClearanceProvider = { capture: (context: ReviewModelContext) => ReviewClearanceSnapshot; prepare: (snapshot: ReviewClearanceSnapshot, context: ReviewModelContext, resolution?: ReviewClearanceResolution) => () => void };
let clearanceProvider: ReviewClearanceProvider | null = null;
type BoundClearanceConflict = { conflict: ReviewClearanceConflict; scope: string; provider: ReviewClearanceProvider };
const pendingClearanceConflict = ref<ReviewClearanceConflict | null>(null);
const backupClearanceConflict = ref<ReviewClearanceConflict | null>(null);
const keptLocalClearanceConflict = ref<ReviewClearanceConflict | null>(null);
let pendingClearanceBinding: BoundClearanceConflict | null = null;
let backupClearanceBinding: BoundClearanceConflict | null = null;
let acceptedClearanceResolution: (BoundClearanceConflict & { resolution: ReviewClearanceResolution }) | null = null;
const clearanceConflictScope = () => JSON.stringify([currentTask.value?.id, currentTask.value?.formId, currentTask.value?.currentNode, resolveRealtimeUserId(), taskActivationEpoch]);
function isClearanceBindingCurrent(binding: BoundClearanceConflict | null): boolean {
  if (!binding || binding.scope !== clearanceConflictScope() || binding.provider !== clearanceProvider) return false;
  try {
    const current = modelContextProvider?.();
    return !current || reviewModelVersionKey(current) === reviewModelVersionKey(binding.conflict.context);
  } catch { return false; }
}
const clearanceSnapshotConflict = computed(() => {
  const conflict = pendingClearanceConflict.value;
  return conflict && isClearanceBindingCurrent(pendingClearanceBinding) ? conflict : null;
});
const clearanceSnapshotBackup = computed(() => {
  const backup = backupClearanceConflict.value;
  return backup && isClearanceBindingCurrent(backupClearanceBinding) ? backup : null;
});
const clearanceSnapshotKeptLocal = computed(() => {
  const conflict = keptLocalClearanceConflict.value;
  return conflict && isClearanceBindingCurrent(acceptedClearanceResolution) ? conflict : null;
});

function bindClearanceSnapshotProvider(provider: ReviewClearanceProvider): () => void {
  acceptedClearanceResolution = null;
  pendingClearanceBinding = null;
  backupClearanceBinding = null;
  pendingClearanceConflict.value = null;
  backupClearanceConflict.value = null;
  keptLocalClearanceConflict.value = null;
  clearanceProvider = provider;
  return () => {
    if (clearanceProvider === provider) {
      clearanceProvider = null;
      acceptedClearanceResolution = null;
      pendingClearanceBinding = null;
      backupClearanceBinding = null;
      pendingClearanceConflict.value = null;
      backupClearanceConflict.value = null;
      keptLocalClearanceConflict.value = null;
    }
  };
}

function prepareBoundClearanceRestore(snapshot: ReviewClearanceSnapshot, context: ReviewModelContext): () => void {
  if (!clearanceProvider) throw new Error('净距恢复入口尚未就绪，请重试');
  if (context.taskId !== currentTask.value?.id || context.formId !== currentTask.value?.formId)
    throw new Error('净距恢复所属任务或单据已切换，请重新比较');
  const provider = clearanceProvider;
  const binding = acceptedClearanceResolution;
  const resolution = isClearanceBindingCurrent(binding) && binding?.resolution.cloudKey === reviewClearanceSnapshotKey(snapshot) ? binding.resolution : undefined;
  try {
    const apply = provider.prepare(snapshot, context, resolution);
    return () => {
      if (clearanceProvider !== provider || (binding && resolution && !isClearanceBindingCurrent(binding))) throw new Error('净距恢复所属任务或版本已切换，请重新比较');
      apply();
      if (resolution?.action === 'use-cloud' && binding) {
        backupClearanceBinding = binding;
        backupClearanceConflict.value = binding.conflict;
      }
      pendingClearanceBinding = null;
      pendingClearanceConflict.value = null;
    };
  } catch (error) {
    if (error instanceof ReviewClearanceConflictError) {
      pendingClearanceBinding = { conflict: error.conflict, scope: clearanceConflictScope(), provider };
      pendingClearanceConflict.value = error.conflict;
      acceptedClearanceResolution = null;
      keptLocalClearanceConflict.value = null;
    }
    throw error;
  }
}

function resolveClearanceSnapshotConflict(action: ReviewClearanceResolution['action']): boolean {
  const binding = pendingClearanceBinding;
  if (!isClearanceBindingCurrent(binding) || !binding) return false;
  acceptedClearanceResolution = { ...binding, resolution: { action,
    localKey: reviewClearanceSnapshotKey(binding.conflict.local), cloudKey: reviewClearanceSnapshotKey(binding.conflict.cloud) } };
  keptLocalClearanceConflict.value = action === 'keep-local' ? binding.conflict : null;
  return true;
}

function reopenClearanceSnapshotConflict(): boolean {
  if (!isClearanceBindingCurrent(acceptedClearanceResolution)) return false;
  acceptedClearanceResolution = null;
  keptLocalClearanceConflict.value = null;
  return true;
}

function restoreClearanceSnapshotBackup(): boolean {
  const binding = backupClearanceBinding;
  if (!binding || !isClearanceBindingCurrent(binding) || !clearanceProvider) return false;
  const { local, cloud, context } = binding.conflict;
  const current = clearanceProvider.capture(context);
  if (reviewClearanceSnapshotKey(current) !== reviewClearanceSnapshotKey(cloud)) throw new Error('恢复云端后本机结果又有修改，已保留当前修改；请下载备份后分别核对');
  const apply = clearanceProvider.prepare(local, context, { action: 'use-cloud', backup: false,
    localKey: reviewClearanceSnapshotKey(current), cloudKey: reviewClearanceSnapshotKey(local) });
  apply();
  // 撤销后保留本机备份供下一次保存，旧云端回放不能再覆盖它。
  acceptedClearanceResolution = { ...binding, resolution: { action: 'keep-local',
    localKey: reviewClearanceSnapshotKey(local), cloudKey: reviewClearanceSnapshotKey(cloud) } };
  keptLocalClearanceConflict.value = binding.conflict;
  backupClearanceBinding = null;
  backupClearanceConflict.value = null;
  pendingClearanceBinding = null;
  pendingClearanceConflict.value = null;
  return true;
}

function bindModelContextProvider(provider: () => ReviewModelContext | null): () => void {
  modelContextProvider = provider;
  return () => { if (modelContextProvider === provider) modelContextProvider = null; };
}
let activeDimensionDocumentUnsubscribe: (() => void) | null = null;
const dimensionDocumentDirty = ref(false);
const dimensionDocumentRecordCount = ref(0);
export type DimensionReviewConflict = Readonly<{
  latest: DimensionDocumentState;
  preview: ReplayPendingCommandsResult;
}>;
const dimensionDocumentConflict = ref<DimensionReviewConflict | null>(null);
const dimensionSessionRevision = ref(0);

function bindDimensionDocumentSession(
  session: DimensionDocumentSession | null,
): () => void {
  activeDimensionDocumentUnsubscribe?.();
  activeDimensionDocumentUnsubscribe = null;
  activeDimensionDocumentSession = session;
  dimensionDocumentConflict.value = null;
  dimensionDocumentDirty.value = session?.dirty ?? false;
  dimensionDocumentRecordCount.value = session?.state.records.length ?? 0;
  dimensionSessionRevision.value += 1;
  if (session) {
    activeDimensionDocumentUnsubscribe = session.subscribe((state) => {
      if (activeDimensionDocumentSession !== session) return;
      dimensionDocumentDirty.value = session.dirty;
      dimensionDocumentRecordCount.value = state.records.length;
      dimensionSessionRevision.value += 1;
    });
  }
  return () => {
    if (activeDimensionDocumentSession === session) {
      activeDimensionDocumentUnsubscribe?.();
      activeDimensionDocumentUnsubscribe = null;
      activeDimensionDocumentSession = null;
      dimensionDocumentDirty.value = false;
      dimensionDocumentRecordCount.value = 0;
      dimensionDocumentConflict.value = null;
      dimensionSessionRevision.value += 1;
    }
  };
}

function clearBoundDimensionDocumentSession(): void {
  activeDimensionDocumentUnsubscribe?.();
  activeDimensionDocumentUnsubscribe = null;
  activeDimensionDocumentSession = null;
  dimensionDocumentDirty.value = false;
  dimensionDocumentRecordCount.value = 0;
  dimensionDocumentConflict.value = null;
  dimensionSessionRevision.value += 1;
}

function getBoundDimensionConfirmPayload(): Readonly<{
  clearanceSnapshot?: ReviewClearanceSnapshot;
  modelContext?: ReviewModelContext;
  dimensionDocument?: SnapshotDimensionDocument;
  dimensionDocumentVersion?: number;
}> {
  void dimensionSessionRevision.value;
  const state = activeDimensionDocumentSession?.state;
  let modelContext: ReviewModelContext | undefined;
  let clearanceSnapshot: ReviewClearanceSnapshot | undefined;
  try { modelContext = modelContextProvider?.() ?? undefined; } catch { /* 保存时会再次检查尚未就绪的对比，显示错误；渲染不抛出。 */ }
  try { if (modelContext) clearanceSnapshot = clearanceProvider?.capture(modelContext); } catch { /* 保存入口再次执行严格校验；渲染不抛出。 */ }
  return {
    ...(clearanceSnapshot ? { clearanceSnapshot } : {}),
    ...(modelContext ? { modelContext } : {}),
    ...(state ? {
      dimensionDocument: dimensionDocumentToSnapshot(state),
      dimensionDocumentVersion: state.baseVersion,
    } : {}),
  };
}

function resolveDimensionDocumentConflict(
  action: 'replay' | 'discard',
): boolean {
  const session = activeDimensionDocumentSession;
  const conflict = dimensionDocumentConflict.value;
  if (!session || !conflict) return false;
  if (action === 'replay') {
    session.acceptReplayedState(conflict.preview);
  } else {
    session.discardPendingCommands(conflict.latest);
  }
  dimensionDocumentConflict.value = null;
  return true;
}

// WebSocket 连接状态
const wsConnected = ref(false);
const wsError = ref<string | null>(null);
let ws: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectCount = 0;
const MAX_RECONNECT = 5;
const RECONNECT_DELAY = 3000;

// 本地持久化
watch(
  () => ({
    reviewMode: reviewMode.value,
    confirmedRecords: confirmedRecords.value,
  }),
  (state) => {
    if (typeof localStorage === 'undefined') return;
    if (USE_BACKEND.value) return; // 使用后端时不本地保存

    const payload: ReviewPersistedState = {
      version: 2,
      reviewMode: state.reviewMode,
      confirmedRecords: state.confirmedRecords,
      useBackend: USE_BACKEND.value,
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // ignore
    }
  },
  { deep: true }
);

function setReviewMode(mode: boolean) {
  reviewMode.value = mode;
}

function toggleReviewMode() {
  reviewMode.value = !reviewMode.value;
}

// ============ 确认记录操作 ============

async function addConfirmedRecord(
  record: Omit<ConfirmedRecord, 'id' | 'confirmedAt'>
): Promise<string> {
  const taskId = currentTask.value?.id;
  const activationEpoch = taskActivationEpoch;
  const node = currentTask.value?.currentNode;
  const formId = currentTask.value?.formId?.trim() || record.formId;
  const operatorId = resolveRealtimeUserId()?.trim();
  const currentNode = node ?? 'sj';
  if (isCurrentTaskTerminal()) throw new Error(error.value!);
  if (confirmedRecordsRestoreError.value) throw new Error(confirmedRecordsRestoreError.value);

  if (!USE_BACKEND.value) {
    const message = '校审确认记录必须保存到数据库，当前不允许切换到本地模式';
    error.value = message;
    throw new Error(message);
  }

  if (!taskId) {
    const message = '当前未关联校审任务，无法将批注/测量保存到数据库';
    error.value = message;
    throw new Error(message);
  }

  loading.value = true;
  error.value = null;
  try {
    const boundDimensionState = activeDimensionDocumentSession?.state;
    const dimensionDocument = record.dimensionDocument
      ?? (boundDimensionState
        ? dimensionDocumentToSnapshot(boundDimensionState)
        : undefined);
    const dimensionDocumentVersion = record.dimensionDocumentVersion
      ?? boundDimensionState?.baseVersion;
    const modelContext = record.modelContext ?? modelContextProvider?.() ?? undefined;
    const groups = groupReviewRecordsByModelVersion(confirmedRecords.value.filter(item => item.taskId === taskId && (!item.formId || item.formId === formId)));
    if (groups.length > 1) {
      const selected = groups.find(group => group.key === getSelectedReviewModelGroup());
      if (!selected || selected.disabled || !modelContext || !isReviewModelContext(modelContext) || reviewModelVersionKey(modelContext) !== selected.key)
        throw new Error('请先选择并恢复要保存的模型版本，不能把不同版本的结果合并确认');
    }
    const clearanceSnapshot = record.clearanceSnapshot ?? (modelContext ? clearanceProvider?.capture(modelContext) : undefined);
    const slotRecords = confirmedRecords.value.filter(item => item.formId === formId
      && item.currentNode === currentNode && item.operatorId === operatorId);
    if (slotRecords.length > 1) throw new Error('当前节点存在多条确认记录，请核对服务器数据后重开任务');
    const recordBaseRevision = slotRecords[0]?.recordRevision;
    if (modelContext && (!isReviewModelContext(modelContext) || modelContext.taskId !== taskId || modelContext.formId !== formId
      || modelContext.node !== (currentTask.value?.currentNode ?? 'sj'))) throw new Error('校审模型版本上下文无效或已切换，请重新打开任务后保存');
    const response = await reviewRecordCreate({
      clearanceSnapshot,
      recordBaseRevision,
      modelContext,
      taskId,
      formId,
      type: record.type,
      annotations: record.annotations,
      cloudAnnotations: record.cloudAnnotations,
      rectAnnotations: record.rectAnnotations,
      obbAnnotations: record.obbAnnotations ?? [],
      measurements: record.measurements,
      dimensionDocument,
      dimensionDocumentBaseVersion: dimensionDocumentVersion,
      note: record.note,
    });
    if (activationEpoch !== taskActivationEpoch || currentTask.value?.id !== taskId || currentTask.value?.currentNode !== node) {
      throw new Error('保存期间任务或流程节点已切换；原任务保存回执未导入当前任务，请重开原任务核对');
    }

    if (response.success && response.record) {
      if (!response.record.recordRevision || !response.record.recordRevision.trim()) throw new Error('后端未返回确认记录修订标识，不能确认保存成功');
      if (response.record.recordRevision === recordBaseRevision) throw new Error('后端未推进确认记录修订标识，不能确认保存成功');
      if (response.record.currentNode !== currentNode || response.record.operatorId !== operatorId) throw new Error('后端确认记录节点或作者与当前任务不一致，请重新核对');
      if (modelContext && (!isReviewModelContext(response.record.modelContext)
        || reviewModelContextKey(response.record.modelContext) !== reviewModelContextKey(modelContext))) throw new Error('后端未完整保存模型版本上下文，不能确认保存成功');
      if (clearanceSnapshot && reviewClearanceSnapshotKey(response.record.clearanceSnapshot) !== reviewClearanceSnapshotKey(clearanceSnapshot))
        throw new Error('后端未完整保存三类净距结果，不能确认保存成功');
      const newRecord: ConfirmedRecord = {
        clearanceSnapshot: response.record.clearanceSnapshot,
        recordRevision: response.record.recordRevision,
        currentNode: response.record.currentNode,
        operatorId: response.record.operatorId,
        modelContext: response.record.modelContext,
        id: response.record.id,
        taskId,
        formId: response.record.formId || formId,
        type: 'batch',
        annotations: record.annotations,
        cloudAnnotations: record.cloudAnnotations,
        rectAnnotations: record.rectAnnotations,
        obbAnnotations: record.obbAnnotations ?? [],
        measurements: record.measurements,
        dimensionDocument: response.record.dimensionDocument,
        dimensionDocumentVersion: response.record.dimensionDocumentVersion,
        confirmedAt: response.record.confirmedAt,
        note: record.note,
      };
      if (dimensionDocument) {
        if (
          !response.record.dimensionDocument
          || response.record.dimensionDocumentVersion === undefined
        ) {
          throw new Error('保存确认记录成功，但后端未返回尺寸文档版本');
        }
        if (
          activeDimensionDocumentSession?.state.documentId
          === response.record.dimensionDocument.documentId
        ) {
          activeDimensionDocumentSession.acceptSavedState(
            dimensionDocumentFromSnapshot(
              response.record.dimensionDocument,
              {
                taskId,
                formId: response.record.formId || formId,
                baseVersion: response.record.dimensionDocumentVersion,
              },
            ),
          );
        }
      }
      const nextRecords = [...confirmedRecords.value];
      const existingIndex = nextRecords.findIndex((item) => item.id === newRecord.id);
      if (existingIndex >= 0) {
        nextRecords.splice(existingIndex, 1, newRecord);
      } else {
        nextRecords.push(newRecord);
      }
      confirmedRecords.value = nextRecords;
      if (clearanceSnapshot && isClearanceBindingCurrent(acceptedClearanceResolution)) {
        acceptedClearanceResolution = null;
        keptLocalClearanceConflict.value = null;
        pendingClearanceBinding = null;
        pendingClearanceConflict.value = null;
      }
      if (clearanceSnapshot && isClearanceBindingCurrent(pendingClearanceBinding)) {
        pendingClearanceBinding = null;
        pendingClearanceConflict.value = null;
      }
      dimensionDocumentConflict.value = null;
      return newRecord.id;
    }

    throw new Error(response.error_message || '保存确认记录失败');
  } catch (e) {
    const session = activeDimensionDocumentSession;
    const recordRevisionConflict = e instanceof Error && (e.message.includes('确认记录已更新或删除') || e.message.includes('REVIEW_RECORD_REVISION_CONFLICT'));
    // 整条快照过期不能只重放尺寸命令，否则会覆盖另一端的批注、测量和模型上下文。
    if (session && !recordRevisionConflict && activationEpoch === taskActivationEpoch) {
      const latest = dimensionConflictStateFromError(e, { taskId, formId });
      if (latest) {
        const preview = session.previewPendingCommands(latest);
        dimensionDocumentConflict.value = { latest, preview };
        const rejected = preview.rejected.length;
        const suffix = rejected > 0
          ? `，其中 ${rejected} 条命令无法重放`
          : '';
        const conflictError = new Error(
          `尺寸文档已被其他用户更新，请选择重放本地修改或放弃本地修改${suffix}`,
        );
        error.value = conflictError.message;
        throw conflictError;
      }
    }
    if (activationEpoch === taskActivationEpoch) error.value = e instanceof Error ? e.message : '保存确认记录失败';
    throw e;
  } finally {
    if (activationEpoch === taskActivationEpoch) loading.value = false;
  }
}

function isCurrentTaskTerminal(): boolean {
  if (!['approved', 'cancelled'].includes(currentTask.value?.status?.trim().toLowerCase() ?? '')) return false;
  error.value = '当前校审任务已结束，确认记录只读';
  return true;
}

async function removeConfirmedRecord(id: string): Promise<void> {
  if (isCurrentTaskTerminal()) return;
  const activationEpoch = taskActivationEpoch;
  let canRemoveLocal = true;

  if (USE_BACKEND.value) {
    loading.value = true;
    error.value = null;
    try {
      const response = await reviewRecordDelete(id);
      if (!response.success) {
        throw new Error(response.error_message || '删除确认记录失败');
      }
    } catch (e) {
      if (activationEpoch === taskActivationEpoch) error.value = e instanceof Error ? e.message : '删除确认记录失败';
      canRemoveLocal = false;
    } finally {
      if (activationEpoch === taskActivationEpoch) loading.value = false;
    }
  }

  if (canRemoveLocal && activationEpoch === taskActivationEpoch) {
    confirmedRecords.value = confirmedRecords.value.filter((r) => r.id !== id);
  }
}

async function clearConfirmedRecords(): Promise<boolean> {
  if (isCurrentTaskTerminal()) return false;
  const taskId = currentTask.value?.id;
  const formId = currentTask.value?.formId;
  const activationEpoch = taskActivationEpoch;

  if (USE_BACKEND.value && taskId) {
    loading.value = true;
    error.value = null;
    try {
      const response = await reviewRecordClearByTaskId(taskId);
      if (!response.success) {
        throw new Error(response.error_message || '清空确认记录失败');
      }
      if (activationEpoch !== taskActivationEpoch) return false;
      // 后端只清当前节点本人槽位，必须重读以保留其他节点的确认历史。
      await loadConfirmedRecords(taskId, { formId });
      return activationEpoch === taskActivationEpoch && !error.value;
    } catch (e) {
      if (activationEpoch === taskActivationEpoch) error.value = e instanceof Error ? e.message : '清空确认记录失败';
      return false;
    } finally {
      if (activationEpoch === taskActivationEpoch) loading.value = false;
    }
  }

  if (activationEpoch !== taskActivationEpoch) return false;
  confirmedRecords.value = [];
  return true;
}

async function loadConfirmedRecords(
  taskId: string,
  options?: { formId?: string | null },
): Promise<void> {
  if (!USE_BACKEND.value) return;
  const sequence = ++recordsLoadSequence;
  recordsReadBlock.value = { taskId, message: '正在读取确认记录，请稍后再试' };

  loading.value = true;
  error.value = null;
  try {
    let response = await reviewRecordGetByTaskId(taskId, {
      formId: options?.formId,
    });
    if (sequence !== recordsLoadSequence) return;
    const scopedFormId = options?.formId?.trim();
    if (response.success && scopedFormId && response.records?.length === 0) {
      response = await reviewRecordGetByTaskId(taskId, {
        formId: undefined,
      });
      if (sequence !== recordsLoadSequence) return;
    }
    if (response.success && response.records) {
      const records = scopedFormId
        ? response.records.filter((r) => {
          const recordFormId = r.formId?.trim();
          return !recordFormId || recordFormId === scopedFormId;
        })
        : response.records;
      confirmedRecords.value = records.map((r) => ({
        recordRevision: r.recordRevision,
        currentNode: r.currentNode,
        operatorId: r.operatorId,
        modelContext: r.modelContext,
        clearanceSnapshot: r.clearanceSnapshot,
        id: r.id,
        taskId: r.taskId,
        formId: r.formId,
        type: 'batch' as const,
        annotations: r.annotations as AnnotationRecord[],
        cloudAnnotations: r.cloudAnnotations as CloudAnnotationRecord[],
        rectAnnotations: r.rectAnnotations as RectAnnotationRecord[],
        obbAnnotations: ((r as unknown as { obbAnnotations?: unknown[] }).obbAnnotations ?? []) as ObbAnnotationRecord[],
        measurements: r.measurements as MeasurementRecord[],
        dimensionDocument: r.dimensionDocument,
        dimensionDocumentVersion: r.dimensionDocumentVersion,
        confirmedAt: r.confirmedAt,
        note: r.note,
      }));
      recordsReadBlock.value = null;
    } else {
      throw new Error(response.error_message || '加载确认记录失败');
    }
  } catch (e) {
    if (sequence === recordsLoadSequence) {
      const message = e instanceof Error ? e.message : '加载确认记录失败';
      error.value = message;
      recordsReadBlock.value = { taskId, message };
    }
  } finally {
    if (sequence === recordsLoadSequence) loading.value = false;
  }
}

// ============ 审核历史 ============

async function loadReviewHistory(taskId: string): Promise<void> {
  if (!USE_BACKEND.value) {
    reviewHistory.value = [];
    return;
  }

  try {
    const response = await reviewTaskGetHistory(taskId);
    if (response.success) {
      reviewHistory.value = response.history;
    }
  } catch (e) {
    console.warn('[ReviewStore] Failed to load review history:', e);
  }
}

// ============ 当前任务管理 ============

async function setCurrentTask(task: ReviewTask | null) {
  const activationEpoch = ++taskActivationEpoch;
  recordsLoadSequence += 1;
  if (task?.id !== currentTask.value?.id) {
    recordsReadBlock.value = null;
    clearBoundDimensionDocumentSession();
  }
  if (task && USE_BACKEND.value && task.id?.trim()) {
    try {
      const response = await reviewTaskGetById(task.id);
      if (response.success && response.task) {
        task = {
          ...task,
          ...response.task,
          formId: response.task.formId || task.formId,
          description: response.task.description || task.description,
          modelName: response.task.modelName || task.modelName,
          components: response.task.components.length > 0 ? response.task.components : task.components,
          attachments: response.task.attachments ?? task.attachments,
          workflowHistory: response.task.workflowHistory ?? task.workflowHistory,
        };
      }
    } catch (error) {
      console.warn('[ReviewStore] Failed to hydrate task detail:', {
        taskId: task.id,
        error,
      });
    }
  }

  if (activationEpoch !== taskActivationEpoch) return;
  currentTask.value = task;
  if (task) {
    reviewMode.value = true;
    // 任务详情与确认记录先恢复，历史流转失败或超时不阻断详情页批注/评论。
    await loadConfirmedRecords(task.id, { formId: task.formId });
    if (activationEpoch !== taskActivationEpoch) return;
    void loadReviewHistory(task.id);
    // 实时更新改由 useReviewPolling 拉取；connectWebSocket 留到下个发布周期再删。
  } else {
    disconnectWebSocket();
    confirmedRecords.value = [];
    reviewHistory.value = [];
  }
}

function applyPolledReviewTask(task: {
  id?: string;
  currentNode?: ReviewTask['currentNode'];
  status?: ReviewTask['status'];
  returnReason?: string;
}): void {
  const current = currentTask.value;
  const taskId = task.id?.trim();
  if (!current || !taskId || current.id !== taskId) return;
  const nextNode = task.currentNode ?? current.currentNode;
  const nextStatus = task.status ?? current.status;
  const nextReturnReason = task.returnReason !== undefined ? task.returnReason : current.returnReason;
  if (
    nextNode === current.currentNode
    && nextStatus === current.status
    && nextReturnReason === current.returnReason
  ) {
    return;
  }
  currentTask.value = {
    ...current,
    currentNode: nextNode,
    status: nextStatus,
    returnReason: nextReturnReason,
  };
}

function clearCurrentTask() {
  taskActivationEpoch += 1;
  recordsLoadSequence += 1;
  recordsReadBlock.value = null;
  clearBoundDimensionDocumentSession();
  currentTask.value = null;
  disconnectWebSocket();
}

// ============ WebSocket 连接 ============

const WS_HEARTBEAT_INTERVAL = 30_000; // 30秒心跳间隔
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

// comment_added 事件回调（由外部组件注册）
type CommentAddedCallback = (data: unknown) => void;
const commentAddedCallbacks: CommentAddedCallback[] = [];

function onCommentAdded(callback: CommentAddedCallback) {
  commentAddedCallbacks.push(callback);
  return () => {
    const idx = commentAddedCallbacks.indexOf(callback);
    if (idx >= 0) commentAddedCallbacks.splice(idx, 1);
  };
}

function resolveRealtimeUserId(): string | null {
  const userStore = useUserStore();
  const userId = userStore.currentUser.value?.id?.trim();
  return userId || null;
}

function connectWebSocket(userId: string | null | undefined) {
  if (!USE_BACKEND.value) return;
  if (ws) return;
  if (!userId) {
    wsConnected.value = false;
    wsError.value = null;
    return;
  }

  const url = getReviewUserWebSocketUrl(userId);
  if (!url) {
    wsConnected.value = false;
    wsError.value = null;
    return;
  }

  try {
    ws = new WebSocket(url);

    ws.onopen = () => {
      wsConnected.value = true;
      wsError.value = null;
      reconnectCount = 0;
      console.log('[ReviewStore] WebSocket connected');

      // 启动心跳
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      heartbeatTimer = setInterval(() => {
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, WS_HEARTBEAT_INTERVAL);
    };

    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);
        handleWebSocketMessage(message);
      } catch (e) {
        console.error('[ReviewStore] Failed to parse WebSocket message:', e);
      }
    };

    ws.onerror = () => {
      wsError.value = 'WebSocket 连接错误';
    };

    ws.onclose = () => {
      wsConnected.value = false;
      ws = null;

      // 自动重连
      if (currentTask.value && reconnectCount < MAX_RECONNECT) {
        reconnectCount++;
        wsError.value = `连接断开，${RECONNECT_DELAY / 1000}秒后重试 (${reconnectCount}/${MAX_RECONNECT})`;
        reconnectTimer = setTimeout(() => {
          if (currentTask.value) {
            connectWebSocket(resolveRealtimeUserId());
          }
        }, RECONNECT_DELAY);
      }
    };
  } catch (e) {
    console.error('[ReviewStore] Failed to connect WebSocket:', e);
  }
}

function disconnectWebSocket() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (ws) {
    ws.close();
    ws = null;
  }
  wsConnected.value = false;
  reconnectCount = 0;
}

function handleWebSocketMessage(message: {
  type: string;
  data: unknown;
  timestamp: string;
}) {
  const taskId = currentTask.value?.id;
  if (!taskId) return;

  switch (message.type) {
    case 'record_saved': {
      // 其他用户保存了确认记录，刷新列表
      loadConfirmedRecords(taskId, { formId: currentTask.value?.formId });
      break;
    }
    case 'task_updated':
    case 'task_approved':
    case 'task_rejected': {
      // 任务状态更新，刷新历史
      loadReviewHistory(taskId);
      break;
    }
    case 'comment_added': {
      // 新评论，通知已注册的回调
      console.log('[ReviewStore] New comment:', message.data);
      for (const cb of commentAddedCallbacks) {
        try { cb(message.data); } catch { /* ignore */ }
      }
      break;
    }
    case 'pong': {
      // 心跳响应，忽略
      break;
    }
  }
}

// ============ PMS 跨平台 workflow 同步入口 ============

type FlushPendingConfirmResult = { ok: boolean; error?: string };
type ExternalWorkflowPreAction = 'active' | 'agree' | 'return' | 'redirect' | 'terminate';

type PrepareExternalWorkflowActionPayload = {
  formId: string;
  action: ExternalWorkflowPreAction;
};

type PrepareExternalWorkflowActionResult = {
  ok: boolean;
  action: ExternalWorkflowPreAction;
  saveOk: boolean;
  verifyPassed?: boolean;
  recommendedAction?: WorkflowVerifyData['recommendedAction'];
  blockCode?: string;
  message?: string;
  annotationCheck?: ReviewAnnotationCheckResult;
  error?: string;
};

type ApplyExternalWorkflowChangePayload = {
  formId: string;
  action: ExternalWorkflowPreAction;
  targetNode?: string;
  comments?: string;
  nextStep?: WorkflowVerifyNextStep | null;
};

type ApplyExternalWorkflowChangeResult = {
  ok: boolean;
  detailsUnavailable?: boolean;
  taskId?: string;
  status?: string;
  currentNode?: string;
  error?: string;
};

async function resolveTaskForExternalWorkflow(formId: string): Promise<ReviewTask | null> {
  if (currentTask.value) {
    return currentTask.value;
  }
  const targetFormId = formId.trim();
  if (!targetFormId) {
    return null;
  }
  const userStore = useUserStore() as ReturnType<typeof useUserStore> & {
    loadReviewTaskByFormId?: (formId: string) => Promise<ReviewTask | null>;
  };
  const taskList = userStore?.reviewTasks?.value;
  if (Array.isArray(taskList)) {
    const matched = taskList.find((t: ReviewTask) => t.formId?.trim() === targetFormId);
    if (matched) {
      currentTask.value = matched;
      return matched;
    }
  }
  if (typeof userStore?.loadReviewTaskByFormId === 'function') {
    const loaded = await userStore.loadReviewTaskByFormId(targetFormId);
    if (loaded) {
      currentTask.value = loaded;
      return loaded;
    }
  }
  return null;
}

async function flushPendingConfirmForExternalAction(
  formId: string,
): Promise<FlushPendingConfirmResult> {
  const task = await resolveTaskForExternalWorkflow(formId);
  if (!task) return { ok: false, error: 'no_current_task' };
  const taskFormId = task.formId?.trim();
  const targetFormId = formId.trim();
  if (!taskFormId || taskFormId !== targetFormId) {
    return { ok: false, error: 'form_id_mismatch' };
  }
  if (confirmedRecordsRestoreError.value || clearanceSnapshotConflict.value) {
    return {
      ok: false,
      error: confirmedRecordsRestoreError.value || '净距比较尚未处理，请先在页面中选择保留本机或恢复云端后再流转',
    };
  }

  const draftPayload = readReviewDraft(useToolStore(), getBoundDimensionConfirmPayload(), taskFormId);
  const records = currentReviewRecordGroup(sortedConfirmedRecords.value, task, getSelectedReviewModelGroup());
  if (!records) return { ok: false, error: '请先选择并恢复当前单据的模型版本，再执行流转' };
  const confirmedSnapshot = buildReviewConfirmSnapshotPayloadFromRecords(records, taskFormId);
  const blocked = getReviewConfirmRestoreBlockReason({ currentDraft: draftPayload, confirmedSnapshot });
  if (blocked) return { ok: false, error: blocked };
  const unsavedPayload = buildUnsavedReviewEvidencePayload(draftPayload, confirmedSnapshot);
  if (!hasReviewEvidenceData(unsavedPayload) && unsavedPayload.clearanceSnapshot === undefined) {
    return { ok: true };
  }

  try {
    // 差异只用来判断要不要存。服务端按单据 + 节点 + 操作者整槽替换批注和测量数组，写入必须是完整草稿（与三处手动确认
    // 一致，见 useReviewConfirmSession）；只交未确认的那部分，同槽里已经确认过的条目会从记录里消失。
    await addConfirmedRecord({
      type: 'batch',
      annotations: draftPayload.annotations as AnnotationRecord[],
      cloudAnnotations: draftPayload.cloudAnnotations as CloudAnnotationRecord[],
      rectAnnotations: draftPayload.rectAnnotations as RectAnnotationRecord[],
      obbAnnotations: draftPayload.obbAnnotations as ObbAnnotationRecord[],
      measurements: draftPayload.measurements as unknown as MeasurementRecord[],
      dimensionDocument: draftPayload.dimensionDocument,
      dimensionDocumentVersion: draftPayload.dimensionDocumentVersion,
      note: 'PMS workflow_pre_action 自动保存',
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function mapExternalActionToVerifyAction(
  action: ExternalWorkflowPreAction,
): 'active' | 'agree' | 'return' | 'stop' | null {
  if (action === 'active') return 'active';
  if (action === 'agree' || action === 'return') return action;
  if (action === 'terminate') return 'stop';
  return null;
}

function normalizeWorkflowNodeValue(value?: string | null): WorkflowNode | null {
  const normalized = value?.trim().toLowerCase();
  return normalized === 'sj' || normalized === 'jd' || normalized === 'sh' || normalized === 'pz'
    ? normalized
    : null;
}

function getTaskAssigneeForNode(
  task: ReviewTask,
  node: WorkflowNode,
): { id: string; name: string } {
  if (node === 'sj') {
    return {
      id: task.requesterId?.trim() || '',
      name: task.requesterName?.trim() || task.requesterId?.trim() || '',
    };
  }

  if (node === 'jd') {
    const id = task.checkerId?.trim() || task.reviewerId?.trim() || '';
    return {
      id,
      name: task.checkerName?.trim() || task.reviewerName?.trim() || id,
    };
  }

  const id = task.approverId?.trim() || '';
  return {
    id,
    name: task.approverName?.trim() || id,
  };
}

function getDefaultAgreeTargetNode(currentNode?: WorkflowNode): WorkflowNode | null {
  if (currentNode === 'jd') return 'sh';
  if (currentNode === 'sh') return 'pz';
  return null;
}

function resolveExternalWorkflowNextStep(
  task: ReviewTask,
  payload: ApplyExternalWorkflowChangePayload,
): WorkflowVerifyNextStep | null {
  if (payload.nextStep?.assigneeId?.trim() && payload.nextStep.roles?.trim()) {
    return {
      assigneeId: payload.nextStep.assigneeId.trim(),
      name: payload.nextStep.name?.trim() || payload.nextStep.assigneeId.trim(),
      roles: payload.nextStep.roles.trim(),
    };
  }

  const currentNode = normalizeWorkflowNodeValue(task.currentNode);
  let targetNode: WorkflowNode | null = normalizeWorkflowNodeValue(payload.targetNode);

  if (!targetNode && payload.action === 'active') {
    targetNode = 'jd';
  }
  if (!targetNode && payload.action === 'return') {
    targetNode = 'sj';
  }
  if (!targetNode && payload.action === 'agree') {
    targetNode = getDefaultAgreeTargetNode(currentNode ?? undefined);
  }

  if (!targetNode) return null;
  const assignee = getTaskAssigneeForNode(task, targetNode);
  if (!assignee.id) return null;

  return {
    assigneeId: assignee.id,
    name: assignee.name || assignee.id,
    roles: targetNode,
  };
}

function resolveExternalWorkflowVerifyContext(formId: string) {
  const embedParams = readPersistedEmbedModeParams();
  const trustedIdentity = embedParams ? resolveTrustedEmbedIdentity(embedParams) : null;
  const task = currentTask.value;
  const actorId =
    trustedIdentity?.userId
    || embedParams?.userId
    || task?.checkerId
    || task?.reviewerId
    || task?.approverId
    || task?.requesterId
    || '';
  const actorRole =
    trustedIdentity?.workflowRole
    || embedParams?.workflowRole
    || task?.currentNode
    || '';

  return {
    token: embedParams?.userToken?.trim() || '',
    formId: trustedIdentity?.formId || embedParams?.formId || task?.formId || formId,
    actor: {
      id: actorId,
      name: actorId || 'PMS',
      roles: actorRole || 'jd',
    },
  };
}

async function prepareExternalWorkflowAction(
  payload: PrepareExternalWorkflowActionPayload,
): Promise<PrepareExternalWorkflowActionResult> {
  const saveResult = await flushPendingConfirmForExternalAction(payload.formId);
  if (!saveResult.ok) {
    const message = saveResult.error || 'PMS workflow_pre_action 自动保存失败';
    return {
      ok: false,
      action: payload.action,
      saveOk: false,
      verifyPassed: false,
      message,
      error: message,
    };
  }

  const verifyAction = mapExternalActionToVerifyAction(payload.action);
  if (!verifyAction) {
    return {
      ok: true,
      action: payload.action,
      saveOk: true,
      message: `action_${payload.action}_skipped_pre_action_verify`,
    };
  }

  const verifyContext = resolveExternalWorkflowVerifyContext(payload.formId);
  if (!verifyContext.token) {
    const message = 'missing_embed_token_for_workflow_verify';
    return {
      ok: false,
      action: payload.action,
      saveOk: true,
      verifyPassed: false,
      message,
      error: message,
    };
  }

  try {
    const response = await reviewVerifyWorkflow({
      formId: verifyContext.formId,
      token: verifyContext.token,
      action: verifyAction,
      actor: verifyContext.actor,
      metadata: {
        source: 'pms.workflow_pre_action',
        externalAction: payload.action,
      },
    });
    const verifyPassed = response.data?.passed === true;
    const message = response.data?.reason || response.message || (verifyPassed ? '验证通过' : 'workflow/verify 未通过');
    return {
      ok: verifyPassed,
      action: payload.action,
      saveOk: true,
      verifyPassed,
      recommendedAction: response.data?.recommendedAction,
      blockCode: response.data?.blockCode || response.errorCode,
      message,
      annotationCheck: response.annotationCheck,
      error: verifyPassed ? undefined : message,
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      action: payload.action,
      saveOk: true,
      verifyPassed: false,
      message,
      error: message,
    };
  }
}

async function applyExternalWorkflowChange(
  payload: ApplyExternalWorkflowChangePayload,
): Promise<ApplyExternalWorkflowChangeResult> {
  const task = await resolveTaskForExternalWorkflow(payload.formId);
  if (!task) return { ok: false, error: 'no_current_task' };
  const taskFormId = task.formId?.trim();
  const targetFormId = payload.formId.trim();
  if (!taskFormId || taskFormId !== targetFormId) {
    return { ok: false, error: 'form_id_mismatch' };
  }

  const syncAction = mapExternalActionToVerifyAction(payload.action);
  if (!syncAction) {
    return { ok: false, error: `action_${payload.action}_not_implemented` };
  }

  const syncContext = resolveExternalWorkflowVerifyContext(payload.formId);
  if (!syncContext.token) {
    return { ok: false, error: 'missing_embed_token_for_workflow_sync' };
  }

  const nextStep = resolveExternalWorkflowNextStep(task, payload);
  const requiresNextStep = syncAction === 'active'
    || syncAction === 'return'
    || (syncAction === 'agree' && task.currentNode !== 'pz');
  if (requiresNextStep && !nextStep) {
    return { ok: false, error: `missing_next_step_for_${syncAction}` };
  }

  let response: Awaited<ReturnType<typeof reviewWorkflowSyncMutation>>;
  try {
    response = await reviewWorkflowSyncMutation({
      formId: syncContext.formId,
      token: syncContext.token,
      action: syncAction,
      actor: syncContext.actor,
      nextStep,
      comments: payload.comments,
      metadata: {
        source: 'pms.workflow_changed',
        externalAction: payload.action,
        targetNode: payload.targetNode,
      },
    });
    if (response.code !== 200 || !response.data) {
      return { ok: false, error: response.message || '流程未返回提交回执，请核对单据状态' };
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }

  const userStore = useUserStore();
  let detailsUnavailable = response.data.detailsUnavailable === true;
  try {
    await userStore.loadReviewTasks();
    if (userStore.error?.value) detailsUnavailable = true;
  } catch {
    // 服务端已确认提交，不能要求 PMS 重试同一次流转。
    detailsUnavailable = true;
  }
  const refreshed = userStore.reviewTasks.value.find((t: ReviewTask) => t.id === task.id);
  return {
    ok: true,
    taskId: task.id,
    status: response.data.taskStatus ?? refreshed?.status ?? task.status,
    currentNode: response.data.currentNode ?? refreshed?.currentNode ?? task.currentNode,
    ...(detailsUnavailable ? { detailsUnavailable: true } : {}),
  };
}

// ============ 导出功能 ============

function exportReviewData(): string {
  const payload = {
    exportedAt: new Date().toISOString(),
    taskId: currentTask.value?.id,
    taskTitle: currentTask.value?.title,
    records: confirmedRecords.value,
  };
  return JSON.stringify(payload, null, 2);
}

// ============ 计算属性 ============

const confirmedRecordCount = computed(() => confirmedRecords.value.length);

const totalConfirmedAnnotations = computed(() => {
  return confirmedRecords.value.reduce((sum, r) => {
    return (
      sum +
      r.annotations.length +
      r.cloudAnnotations.length +
      r.rectAnnotations.length +
      (r.obbAnnotations?.length || 0)
    );
  }, 0);
});

const totalConfirmedMeasurements = computed(() => {
  return confirmedRecords.value.reduce((sum, r) => sum + r.measurements.length, 0);
});

const sortedConfirmedRecords = computed(() => {
  return [...confirmedRecords.value].sort((a, b) => b.confirmedAt - a.confirmedAt);
});

// ============ 配置 ============

function setUseBackend(use: boolean) {
  if (!use) {
    error.value = '校审确认记录必须保存到数据库，不支持切换为本地模式';
    return;
  }
  USE_BACKEND.value = true;
  if (typeof localStorage !== 'undefined') {
    const payload: ReviewPersistedState = {
      version: 2,
      reviewMode: reviewMode.value,
      confirmedRecords: [],
      useBackend: true,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  }
}

export function useReviewStore() {
  return {
    // 状态
    reviewMode,
    confirmedRecords,
    currentTask,
    loading,
    error,
    reviewHistory,
    dimensionDocumentDirty,
    dimensionDocumentRecordCount,
    dimensionDocumentConflict,

    // WebSocket 状态
    wsConnected,
    wsError,

    // 配置
    useBackend: USE_BACKEND,
    setUseBackend,

    // 计算属性
    confirmedRecordCount,
    totalConfirmedAnnotations,
    totalConfirmedMeasurements,
    sortedConfirmedRecords,

    // 方法
    setReviewMode,
    toggleReviewMode,
    addConfirmedRecord,
    removeConfirmedRecord,
    clearConfirmedRecords,
    loadConfirmedRecords,
    loadReviewHistory,
    exportReviewData,
    setCurrentTask,
    applyPolledReviewTask,
    clearCurrentTask,
    bindDimensionDocumentSession,
    bindModelContextProvider,
    getSelectedReviewModelGroup,
    selectReviewModelGroup,
    confirmedRecordsRestoreError,
    recordsReadBlock,
    setConfirmedRecordsRestoreError,
    bindClearanceSnapshotProvider,
    prepareBoundClearanceRestore,
    clearanceSnapshotConflict,
    clearanceSnapshotBackup,
    clearanceSnapshotKeptLocal,
    resolveClearanceSnapshotConflict,
    restoreClearanceSnapshotBackup,
    reopenClearanceSnapshotConflict,
    getBoundDimensionConfirmPayload,
    resolveDimensionDocumentConflict,

    // PMS 跨平台 workflow 同步
    flushPendingConfirmForExternalAction,
    prepareExternalWorkflowAction,
    applyExternalWorkflowChange,

    // WebSocket
    connectWebSocket,
    disconnectWebSocket,
    onCommentAdded,
  };
}
