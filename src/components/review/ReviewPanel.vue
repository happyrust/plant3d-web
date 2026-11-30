<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';

import {
  Box,
  CheckCircle,
  ChevronDown,
  ClipboardCheck,
  Download,
  Filter,
  HelpCircle,
  MessageSquare,
  Plus,
  RefreshCw,
  Ruler,
  Trash2,
  XCircle,
} from 'lucide-vue-next';

import AnnotationDraftStatusBar from './AnnotationDraftStatusBar.vue';
import AnnotationSheetWorkspace from './AnnotationSheetWorkspace.vue';
import {
  buildAnnotationWorkspaceItems,
  scopeAnnotationWorkspaceItemsByFormId,
  type AnnotationWorkspaceItem,
  type LinkedMeasurementItem,
} from './annotationWorkspaceModel';
import AssociatedFilesList from './AssociatedFilesList.vue';
import { startAnnotationMemberPick } from './cloudMemberPick';
import CollisionResultList from './CollisionResultList.vue';
import { createConfirmedRecordsRestorer, layerConfirmedReplayForStore } from './confirmedRecordsRestore';
import { isReviewDebugUiEnabled } from './debugUiGate';
import { restoreEmbedFormSnapshotContext } from './embedFormSnapshotRestore';
import {
  EMBED_LANDING_STATE_STORAGE_KEY,
  EMBED_LANDING_STATE_UPDATED_EVENT,
  readPersistedEmbedModeParams,
  resolveTrustedEmbedIdentity,
  type EmbedLandingState,
} from './embedRoleLanding';
import FileUploadSection, { type UploadedFile } from './FileUploadSection.vue';
import ReviewAuxData from './ReviewAuxData.vue';
import { createReviewClearanceConflictActions } from './reviewClearanceConflictActions';
import ReviewClearanceConflictNotice from './ReviewClearanceConflictNotice.vue';
import ReviewDataSync from './ReviewDataSync.vue';
import ReviewModelVersionSelector from './ReviewModelVersionSelector.vue';
import {
  buildSubmitBlockingReviewConfirmPayload,
  canReturnAtCurrentNode,
  canSubmitAtCurrentNode,
  confirmCurrentDataSafely,
  getReviewConfirmRestoreBlockReason,
  getSubmitActionLabel,
  getWorkflowSubmitBridgeAction,
  hasSubmitBlockingReviewConfirmPayloadData,
  resolveReviewEvidenceSaveErrorMessage,
  runReviewSubmitPreflight,
  submitTaskToNextNodeSafely,
} from './reviewPanelActions';
import { applyTaskModelFilter } from './taskModelFilter';
import UnattributedDraftNotice from './UnattributedDraftNotice.vue';
import { useMeasurementPathSummaries } from './useMeasurementPathSummaries';
import { resolvePassiveWorkflowMode } from './workflowMode';
import WorkflowReturnDialog from './WorkflowReturnDialog.vue';
import WorkflowStepBar from './WorkflowStepBar.vue';
import WorkflowSubmitDialog from './WorkflowSubmitDialog.vue';

import type { AnnotationReviewState, ReviewAttachment, ReviewTask, WorkflowNode } from '@/types/auth';

import {
  reviewAnnotationCheck,
  reviewAttachmentDelete,
  reviewSyncExport,
  reviewSyncImport,
} from '@/api/reviewApi';
import { useAnnotationBindingResolve } from '@/composables/useAnnotationBindingResolve';
import { useAnnotationDraftScopeSync } from '@/composables/useAnnotationDraftScopeSync';
import { useAnnotationDraftSession } from '@/composables/useAnnotationDraftSession';
import { syncAnnotationReviewStates } from '@/composables/useAnnotationReviewStateSync';
import { saveAnnotationBasicFields, saveAnnotationSeverity } from '@/composables/useAnnotationSeveritySync';
import { refreshCommentThread } from '@/composables/useCommentThread';
import { ensurePanelAndActivate } from '@/composables/useDockApi';
import { useOnboardingGuide } from '@/composables/useOnboardingGuide';
import {
  activeReviewAttachmentPreview,
  clearReviewAttachmentPreview,
  openReviewAttachmentPreview,
} from '@/composables/useReviewAttachmentPreview';
import { useReviewConfirmSession } from '@/composables/useReviewConfirmSession';
import { useReviewPolling } from '@/composables/useReviewPolling';
import { useReviewStore } from '@/composables/useReviewStore';
import { useSelectionStore } from '@/composables/useSelectionStore';
import {
  useToolStore,
  type AnnotationType,
  type MeasurementRecord,
} from '@/composables/useToolStore';
import { useUnitSettingsStore } from '@/composables/useUnitSettingsStore';
import { useUserStore } from '@/composables/useUserStore';
import { showModelByRefnosWithAck, useViewerContext, waitForViewerReady } from '@/composables/useViewerContext';
import { isReviewFlagEnabled } from '@/review/flags';
import { emitCommand, onCommand } from '@/ribbon/commandBus';
import { emitToast } from '@/ribbon/toastBus';
import {
  canEditAnnotationSeverity,
  getAnnotationSeverityDisplay,
  getTaskStatusDisplayName,
  WORKFLOW_NODE_NAMES,
  type AnnotationSeverity,
} from '@/types/auth';
import {
  describeValue,
  failFileValidation,
  parseJsonText,
} from '@/utils/fileValidation';
import {
  formatMeasurementKindLabel,
  formatMeasurementSummary,
} from '@/utils/xeokitMeasurementFormat';

type WorkflowHistoryEntry = NonNullable<Awaited<ReturnType<typeof userStore.getTaskWorkflowHistory>>['history']>[number];
type ConfirmedRecordEntry = typeof reviewStore.sortedConfirmedRecords.value[number];
type WorkflowSyncBridgeAction = 'active' | 'agree' | 'return' | 'stop';
type WorkflowSyncBridgeMessage = {
  type: 'plant3d.workflow_action';
  action: WorkflowSyncBridgeAction;
  taskId?: string;
  formId?: string;
  comments?: string;
  targetNode?: WorkflowNode;
  source: 'review-panel';
};
type NormalizedTaskContext = {
  title: string;
  modelName: string;
  requesterName: string;
  checkerName: string;
  approverName: string;
  currentNodeLabel: string;
  currentNodeCode: WorkflowNode;
  formId: string | null;
  componentCount: number;
  returnReason: string | null;
};

// dock 宿主宽度有限：normal 档的行内处理卡在 xl 断点会切成双列（最小 220+340px），
// 塞不进面板宽度，所以宿主传下来的 density 必须一路透到统一批注单。
const props = withDefaults(defineProps<{
  density?: 'normal' | 'dock';
}>(), {
  density: 'normal',
});
// dock 档（约 400–520px 宽）：头部操作等分撑满一行、录入工具条折成两行、工具按钮用短标签，
// 否则 flex-wrap 会把「备注 / 确认 / 校审开关」拆得七零八落。完整标签仍放在 title 里。
const isDock = computed(() => props.density === 'dock');

const reviewStore = useReviewStore();
const toolStore = useToolStore();
const userStore = useUserStore();
const onboarding = useOnboardingGuide();
const selectionStore = useSelectionStore();
const viewerContext = useViewerContext();
const bindingResolve = useAnnotationBindingResolve();
const unitSettings = useUnitSettingsStore();

// 确认记录场景恢复（公共模块）
const confirmedRecordsRestorer = createConfirmedRecordsRestorer({
  currentTaskId: () => reviewStore.currentTask.value?.id ?? null,
  currentFormId: () => reviewStore.currentTask.value?.formId ?? null,
  confirmedRecords: () => reviewStore.sortedConfirmedRecords.value,
  selectedModelGroupKey: () => reviewStore.getSelectedReviewModelGroup?.() ?? null,
  onSelectModelGroup: key => reviewStore.selectReviewModelGroup?.(key),
  toolStore,
  waitForViewerReady,
  getViewerTools: () => viewerContext.tools.value ?? null,
  prepareClearanceRestore: (snapshot, context) => reviewStore.prepareBoundClearanceRestore(snapshot, context),
  ensureModelContext: async (context, shouldApply) => {
    const ensure = viewerContext.ensureReviewModelContext?.value;
    if (!ensure) throw new Error('模型版本恢复入口尚未就绪，已停止标注回放');
    await ensure(context, shouldApply);
  },
});
const lastRestoredSceneKey = confirmedRecordsRestorer.lastRestoredSceneKey;
const restoreError = confirmedRecordsRestorer.restoreError;
watch(
  restoreError,
  (message) => {
    reviewStore.setConfirmedRecordsRestoreError?.(message);
  },
  { immediate: true, flush: 'sync' },
);
const clearanceConflictActions = createReviewClearanceConflictActions({
  resolve: action => reviewStore.resolveClearanceSnapshotConflict?.(action) ?? false,
  undo: () => reviewStore.restoreClearanceSnapshotBackup?.() ?? false,
  recompare: () => reviewStore.reopenClearanceSnapshotConflict?.() ?? false,
}, confirmedRecordsRestorer);
onUnmounted(() => {
  confirmedRecordsRestorer.cancelPendingRestore();
  reviewStore.setConfirmedRecordsRestoreError?.(null);
});

const embedLandingState = ref<EmbedLandingState | null>(null);
const persistedEmbedParams = ref(readPersistedEmbedModeParams());
const showDebugUi = isReviewDebugUiEnabled();
// spec 003-review-log-viewer：日志抽屉 flag 门控（默认关闭，零行为变化）

function syncEmbedLandingStateFromStorage() {
  if (typeof sessionStorage === 'undefined') return;
  persistedEmbedParams.value = readPersistedEmbedModeParams();
  const storedLandingState = sessionStorage.getItem(EMBED_LANDING_STATE_STORAGE_KEY);
  if (!storedLandingState) return;

  try {
    embedLandingState.value = JSON.parse(storedLandingState);
  } catch {
    console.warn('[ReviewPanel] 无法解析嵌入模式落点状态');
  }
}

function handleEmbedLandingStateUpdated() {
  syncEmbedLandingStateFromStorage();
}

syncEmbedLandingStateFromStorage();

const confirmNote = ref('');

const showMeasurementMenu = ref(false);
const workflowRefreshing = ref(false);

// 当前任务信息
const currentTask = computed(() => reviewStore.currentTask.value);
const taskContext = computed<NormalizedTaskContext | null>(() => {
  const task = currentTask.value;
  if (!task) return null;

  const currentNodeCode = (task.currentNode || 'sj') as WorkflowNode;
  return {
    title: task.title || '-',
    modelName: task.modelName || '-',
    requesterName: task.requesterName || '-',
    checkerName: task.checkerName || task.reviewerName || '-',
    approverName: task.approverName || '-',
    currentNodeCode,
    currentNodeLabel: WORKFLOW_NODE_NAMES[currentNodeCode],
    formId: task.formId?.trim() || null,
    componentCount: task.components.length,
    returnReason: task.returnReason?.trim() || null,
  };
});

const currentTaskNodeLabel = computed(() => taskContext.value?.currentNodeLabel || '-');
const currentTaskFormId = computed(() => taskContext.value?.formId || '未绑定 formId');
const currentTaskHasFormalFormId = computed(() => !!taskContext.value?.formId);
const isPassiveWorkflow = computed(() => resolvePassiveWorkflowMode({
  embedParams: persistedEmbedParams.value,
}));
function normalizeFormId(value?: string | null): string | null {
  const normalized = value?.trim();
  return normalized || null;
}
const activeReviewFormId = computed(() => (
  normalizeFormId(taskContext.value?.formId)
  || normalizeFormId(embedLandingState.value?.formId)
  || normalizeFormId(persistedEmbedParams.value?.formId)
));
const persistedWorkflowRole = computed(() => (
  String(
    persistedEmbedParams.value?.workflowRole
    || persistedEmbedParams.value?.verifiedClaims?.role
    || ''
  ).trim().toLowerCase()
));
const isExternalSjFormFocused = computed(() => (
  isPassiveWorkflow.value
  && persistedWorkflowRole.value === 'sj'
  && !!activeReviewFormId.value
));
// 「外部流程 + 已聚焦到某个 form_id」的广义判定：任意 reviewer 角色（含 sj/jd/sh/pz）
// 在 PMS / 嵌入入口下打开带 form_id 的单据时为 true。仅用于「显示/收敛」语义
// （form_id scope、隐藏内部入口），不用于 SJ 权限边界（仍用 isExternalSjFormFocused）。
const isExternalFormFocused = computed(() => (
  isPassiveWorkflow.value
  && !!activeReviewFormId.value
));
const canCreateReviewEvidence = computed(() => !isExternalSjFormFocused.value);
const currentTaskStatusLabel = computed(() => {
  if (!currentTask.value) return '-';
  return getTaskStatusDisplayName(currentTask.value.status).label;
});
const reviewerEmbedEmptyStateTitle = computed(() => {
  if (embedLandingState.value?.restoreStatus === 'no_form') {
    return '当前打开的嵌入链接未提供有效 form_id';
  }
  if (embedLandingState.value?.restoreStatus === 'missing') {
    return '已识别 form_id，但尚未绑定内部任务，当前不可审核';
  }
  return '自动进入校审/待处理工作区';
});
const reviewerEmbedEmptyStateDesc = computed(() => {
  if (embedLandingState.value?.restoreStatus === 'no_form') {
    return '请从外部流程平台重新打开带 form_id 的嵌入链接，或确认当前单据是否已正确生成。';
  }
  if (embedLandingState.value?.restoreStatus === 'missing') {
    return '当前单据已经被识别，但内部 review_tasks 中尚未找到对应任务，请先完成绑定或等待内部任务创建。';
  }
  return '审批相关角色打开同一 form-id 时，首屏将落在待处理/校审工作区，无需手动切换面板。';
});

function formatDateTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getConfirmedAnnotationCount(record: ConfirmedRecordEntry): number {
  return record.annotations.length +
    record.cloudAnnotations.length +
    record.rectAnnotations.length +
    (record.obbAnnotations?.length ?? 0);
}

function getConfirmedMeasurementCount(record: ConfirmedRecordEntry): number {
  return record.measurements.length;
}

function getConfirmedRecordNote(record: ConfirmedRecordEntry): string {
  return record.note?.trim() || '-';
}

function getConfirmedMeasurementSummary(record: ConfirmedRecordEntry, measurement: ConfirmedRecordEntry['measurements'][number]): string {
  if (measurement.kind === 'distance' || measurement.kind === 'angle') {
    return getConfirmedMeasurementPathSummary({
      ...measurement,
      pathDisplayId: `${record.id}:${measurement.id}`,
    });
  }

  return formatMeasurementSummary(
    measurement,
    unitSettings.displayUnit.value,
    unitSettings.precision.value,
  );
}

type SeverityBucket = AnnotationSeverity | 'unset';

const confirmedMeasurementPathRecords = computed(() => (
  confirmedRecordsRestorer.sceneRecords.value.flatMap((record) => (
    record.measurements
      .filter((measurement) => measurement.kind === 'distance' || measurement.kind === 'angle')
      .map((measurement) => ({
        ...measurement,
        pathDisplayId: `${record.id}:${measurement.id}`,
      }))
  ))
));
const {
  getMeasurementSummary: getConfirmedMeasurementPathSummary,
} = useMeasurementPathSummaries(confirmedMeasurementPathRecords);

/** 汇总一条确认记录内所有批注的严重度分布，供审核侧一眼看到批次风险画像。 */
function getConfirmedSeverityBreakdown(record: ConfirmedRecordEntry): Record<SeverityBucket, number> {
  const buckets: Record<SeverityBucket, number> = {
    principle: 0, general: 0, drawing: 0, unset: 0,
  };
  const all = [
    ...record.annotations,
    ...record.cloudAnnotations,
    ...record.rectAnnotations,
    ...(record.obbAnnotations ?? []),
  ];
  for (const item of all) {
    const sev = (item as { severity?: AnnotationSeverity } | null)?.severity;
    if (sev === 'principle' || sev === 'general' || sev === 'drawing') {
      buckets[sev]++;
    } else {
      buckets.unset++;
    }
  }
  return buckets;
}

const CONFIRMED_SEVERITY_ORDER: SeverityBucket[] = ['principle', 'general', 'drawing', 'unset'];

const currentTaskConfirmedRecords = confirmedRecordsRestorer.sceneRecords;

const { restoreConfirmedRecordsIntoScene } = confirmedRecordsRestorer;

function previewAttachment(attachment: ReviewAttachment) {
  const taskId = currentTask.value?.id;
  if (taskId && !openReviewAttachmentPreview(taskId, attachment)) {
    emitToast({
      message: '附件地址无效，无法预览',
      level: 'warning',
    });
  }
}

function previewUploadedSupplement(file: UploadedFile): void {
  const url = file.serverUrl?.trim() ?? '';
  if (file.status !== 'success' || !url) {
    emitToast({ message: '附件地址无效，无法预览', level: 'warning' });
    return;
  }
  previewAttachment({
    id: file.serverAttachmentId || file.id,
    name: file.name,
    url,
    size: file.size,
    mimeType: file.type || undefined,
    uploadedAt: file.uploadedAt || Date.now(),
  });
}

// ─── 附件材料：补传 / 删除（后端强制权限，前端只做入口收敛） ───

/** 当前用户 ID：嵌入模式优先取可信 JWT 身份，本地模式回退到用户库 */
const currentReviewUserId = computed<string | null>(() => {
  const embedParams = persistedEmbedParams.value;
  if (embedParams) {
    const trusted = resolveTrustedEmbedIdentity(embedParams);
    const embedUserId = trusted?.userId
      || embedParams.verifiedClaims?.userId
      || embedParams.userId;
    if (embedUserId?.trim()) return embedUserId.trim();
  }
  return userStore.currentUser.value?.id?.trim() || null;
});

// U0 草稿 scope：任务 / 用户 / 项目一变就切本机草稿容器（flush:'sync'，抢在下面 watch(currentTask) 的确认记录回放之前），
// 旧 project|db 容器从此只读，由 <UnattributedDraftNotice> 数条数提示。面板卸载时自动回到旧作用域。
useAnnotationDraftScopeSync({ userId: () => currentReviewUserId.value });
/** U0 草稿会话：本机写入成功 / 失败由 useToolStore.annotationDraftJournal 经同步层派发进来，喂给三行状态条 */
const draftSession = useAnnotationDraftSession();
const lastConfirmedAt = computed<number | null>(() => {
  const records = currentTaskConfirmedRecords.value;
  const last = records[records.length - 1];
  return last ? last.confirmedAt : null;
});

/** 仅任务发起人在 sj（设计）节点可补传 / 删除附件；其余节点只读 */
const canEditTaskAttachments = computed(() => {
  const task = currentTask.value;
  if (!task) return false;
  if ((task.currentNode || 'sj') !== 'sj') return false;
  const userId = currentReviewUserId.value;
  return !!userId && userId === task.requesterId?.trim();
});

const supplementFiles = ref<UploadedFile[]>([]);

watch(() => currentTask.value?.id, () => {
  supplementFiles.value = [];
});

function supplementListedInTask(file: UploadedFile): boolean {
  const attachments = currentTask.value?.attachments ?? [];
  const serverId = file.serverAttachmentId?.trim();
  const url = file.serverUrl?.trim();
  return attachments.some((attachment) => {
    if (serverId && attachment.id === serverId) return true;
    const listedUrl = attachment.url?.trim();
    return !!url && !!listedUrl && listedUrl === url;
  });
}

/** 补传成功后先刷新任务。附件列表已经有同一条，再从本地上传列表拿掉；还没有就留着，查看仍可点。 */
async function handleSupplementUploadComplete(file: UploadedFile) {
  const taskId = currentTask.value?.id;
  if (taskId) {
    await refreshCurrentTask(taskId);
  }
  if (currentTask.value?.id !== taskId || !supplementListedInTask(file)) return;
  supplementFiles.value = supplementFiles.value.filter((item) => item.id !== file.id);
}

/**
 * 取消补传：请求体可能已经发完，服务端仍会落一条附件。
 * 刷新任务把这种"取消了却已入库"的条目显式呈现出来，用户可自行删除。
 */
async function handleSupplementUploadCancel() {
  const taskId = currentTask.value?.id;
  if (!taskId) return;
  await refreshCurrentTask(taskId);
  emitToast({ message: '已取消上传；若服务端已收完，附件列表中会出现该文件', level: 'info' });
}

async function handleDeleteAttachment(attachment: ReviewAttachment) {
  const taskId = currentTask.value?.id;
  if (!taskId) return;
  if (!window.confirm(`确认删除附件「${attachment.name}」？删除后不可恢复。`)) return;

  try {
    const result = await reviewAttachmentDelete(attachment.id);
    if (!result.success) {
      throw new Error(result.error_message || result.message || '删除失败');
    }
    if (activeReviewAttachmentPreview.value?.attachment.id === attachment.id) {
      clearReviewAttachmentPreview();
    }
    emitToast({ message: `附件「${attachment.name}」已删除`, level: 'success' });
    await refreshCurrentTask(taskId);
  } catch (error) {
    emitToast({
      message: `删除附件失败：${error instanceof Error ? error.message : '请稍后重试'}`,
      level: 'error',
    });
  }
}

// 模型过滤相关
const isFilteringByTask = ref(false);
const selectedTaskComponentRefno = ref<string | null>(null);

function normalizeComponentRefno(rawRefno?: string | null): string {
  const raw = String(rawRefno ?? '').trim();
  if (!raw) return '';
  const wrapped = raw.match(/[⟨<]([^⟩>]+)[⟩>]/)?.[1] ?? raw;
  const core = wrapped.replace(/^pe:/i, '').replace(/^=/, '').trim();
  return core.replace(/\//g, '_').replace(/,/g, '_');
}

function toSlashComponentRefno(refno: string): string {
  const normalized = normalizeComponentRefno(refno);
  const m = normalized.match(/^(\d+)_(\d+)$/);
  if (m) return `${m[1]}/${m[2]}`;
  return normalized;
}

function collectTaskComponentRefnos(task: ReviewTask | null): string[] {
  if (!task?.components?.length) return [];
  const refnos = new Set<string>();
  for (const component of task.components) {
    const normalized = normalizeComponentRefno(component.refNo);
    if (normalized) refnos.add(normalized);
  }
  return Array.from(refnos);
}

/** U0 回执守卫：出发时盖 scope 戳，回来时相机 / 高亮 / 提示只在还是同一 scope（同 epoch）时发布 */
function transientReceiptGuard(): () => boolean {
  const stamp = draftSession.currentStamp();
  return () => draftSession.isTransientReceiptCurrent(stamp);
}

async function ensureTaskComponentsLoaded(task: ReviewTask): Promise<void> {
  const refnos = collectTaskComponentRefnos(task).map((refno) => toSlashComponentRefno(refno));
  if (refnos.length === 0) return;

  const result = await showModelByRefnosWithAck({
    refnos,
    flyTo: true,
    ensureViewerReady: false,
    timeoutMs: 15_000,
    shouldApply: transientReceiptGuard(),
  });
  if (result.error) {
    console.warn('[ReviewPanel] 加载任务构件模型失败:', {
      taskId: task.id,
      error: result.error,
      fail: result.fail,
    });
  }
}

// 审核操作相关
const canSubmitToNextNode = computed(() => canSubmitAtCurrentNode(currentTask.value?.currentNode));
const canReturnToPrevNode = computed(() => canReturnAtCurrentNode(currentTask.value?.currentNode));
const submitActionLabel = computed(() => getSubmitActionLabel(currentTask.value?.currentNode));
const returnTargetNode = ref<WorkflowNode>('sj');

function notifyParentWorkflowAction(payload: Omit<WorkflowSyncBridgeMessage, 'type' | 'source'>): void {
  if (typeof window === 'undefined') return;
  if (window.parent === window) return;

  const message: WorkflowSyncBridgeMessage = {
    type: 'plant3d.workflow_action',
    source: 'review-panel',
    ...payload,
  };
  window.parent.postMessage(message, '*');
}
// ============ 同步（后端） ============

const syncExporting = ref(false);
const syncImporting = ref(false);
const syncOverwrite = ref(false);

async function exportFromServer() {
  if (syncExporting.value) return;
  syncExporting.value = true;
  try {
    const resp = await reviewSyncExport({
      includeAttachments: true,
      includeComments: true,
      includeRecords: true,
    });
    if (!resp.success) throw new Error(resp.error_message || '导出失败');
    const json = JSON.stringify(resp, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `review-sync-export-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  } finally {
    syncExporting.value = false;
  }
}

async function importFromFile(event: Event) {
  if (syncImporting.value) return;
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;

  syncImporting.value = true;
  try {
    if (!/\.json$/i.test(file.name) || file.size === 0 || file.size > 20 * 1024 * 1024) {
      failFileValidation({
        source: file.name,
        format: 'json',
        reason: !/\.json$/i.test(file.name)
          ? '文件扩展名无效'
          : file.size === 0
            ? '文件为空'
            : '文件过大',
        expected: '.json 且大小为 1 字节至 20 MB',
        actual: `${file.name}，${file.size} 字节`,
        byteOffset: file.size,
      });
    }
    const text = await file.text();
    const parsed = parseJsonText<unknown>(text, {
      source: file.name,
      expectedRoot: 'object',
    });
    const tasks = (parsed as { tasks?: unknown }).tasks;
    if (!Array.isArray(tasks)) {
      failFileValidation({
        source: file.name,
        format: 'json',
        reason: '缺少 tasks 数组',
        expected: 'tasks 数组',
        actual: describeValue(tasks),
      });
    }

    const resp = await reviewSyncImport({
      tasks: tasks as ReviewTask[],
      overwrite: syncOverwrite.value,
    });
    if (!resp.success) throw new Error(resp.error_message || '导入失败');
    await userStore.loadReviewTasks();
  } catch (error) {
    const message = error instanceof Error ? error.message : '导入失败';
    console.error('[ReviewPanel] Sync import failed:', error);
    emitToast({ message, level: 'error' });
  } finally {
    syncImporting.value = false;
    input.value = '';
  }
}

const workflowLoading = ref(false);
const workflowError = ref<string | null>(null);
const workflow = ref<Awaited<ReturnType<typeof userStore.getTaskWorkflowHistory>> | null>(null);

const showSubmitDialog = ref(false);
const submitComment = ref('');
const showReturnDialog = ref(false);
const returnReason = ref('');
const workflowActionLoading = ref(false);

const currentNode = computed<WorkflowNode>(() => currentTask.value?.currentNode ?? 'sj');
const submitTargetNode = computed<WorkflowNode>(() => {
  switch (currentNode.value) {
    case 'sj':
      return 'jd';
    case 'jd':
      return 'sh';
    case 'sh':
    case 'pz':
      return 'pz';
    default:
      return 'jd';
  }
});

function getWorkflowActionLabel(action: string): string {
  switch (action) {
    case 'submit':
    case 'submitted':
      return '提交';
    case 'return':
    case 'returned':
      return '驳回';
    case 'approve':
    case 'approved':
      return '批准';
    case 'reject':
    case 'rejected':
      return '拒绝';
    case 'created':
      return '创建';
    case 'in_review':
      return '开始审核';
    case 'cancelled':
      return '取消';
    default:
      return action;
  }
}

function getWorkflowNodeLabel(step: WorkflowHistoryEntry): string {
  const explicitNode = step.node;
  if (explicitNode && explicitNode in WORKFLOW_NODE_NAMES) {
    return WORKFLOW_NODE_NAMES[explicitNode as WorkflowNode];
  }

  const fallbackMap: Record<string, WorkflowNode> = {
    created: 'sj',
    submitted: 'sj',
    in_review: 'jd',
    approved: 'pz',
    rejected: 'sh',
    cancelled: 'sj',
  };

  const fallbackNode = fallbackMap[step.action];
  return fallbackNode ? WORKFLOW_NODE_NAMES[fallbackNode] : '未知节点';
}

async function loadWorkflow(taskId: string) {
  workflowLoading.value = true;
  workflowError.value = null;
  try {
    const resp = await userStore.getTaskWorkflowHistory(taskId);
    if (!resp.success) {
      workflow.value = null;
      workflowError.value = resp.error_message || '获取工作流失败';
      return;
    }
    workflow.value = resp;
  } catch (e) {
    workflow.value = null;
    workflowError.value = e instanceof Error ? e.message : '获取工作流失败';
  } finally {
    workflowLoading.value = false;
  }
}

async function refreshCurrentTask(taskId: string) {
  await userStore.loadReviewTasks();
  const updated = userStore.reviewTasks.value.find((t) => t.id === taskId);
  if (updated) {
    await reviewStore.setCurrentTask(updated);
  }
}

function getTrustedEmbedRefreshContext() {
  const embedParams = readPersistedEmbedModeParams();
  const trustedIdentity = embedParams ? resolveTrustedEmbedIdentity(embedParams) : null;
  const token = embedParams?.userToken || null;

  if (!token || !trustedIdentity?.formId) {
    return null;
  }

  return {
    token,
    trustedIdentity,
  };
}

async function refreshEmbedSnapshot(task: ReviewTask): Promise<void> {
  const trustedContext = getTrustedEmbedRefreshContext();
  if (!trustedContext) {
    throw new Error('当前外部流程快照缺少可信 token 或 formId，请从外部平台重新打开。');
  }

  const snapshot = await restoreEmbedFormSnapshotContext({
    formId: trustedContext.trustedIdentity.formId,
    token: trustedContext.token,
    actor: {
      id: trustedContext.trustedIdentity.userId,
      name: trustedContext.trustedIdentity.userId,
      roles: trustedContext.trustedIdentity.workflowRole || 'sj',
    },
    // U0 分层：刷新可信快照也不整份顶掉本机草稿（已确认层按 id 覆盖、草稿保留）
    importTools: (payload) => toolStore.importJSON(layerConfirmedReplayForStore(toolStore, payload)),
    syncTools: () => viewerContext.tools.value?.syncFromStore(),
    task,
    updateTask: async (nextTask) => {
      await reviewStore.setCurrentTask(nextTask);
    },
  });

  if (snapshot.modelRefnos.length > 0) {
    await showModelByRefnosWithAck({
      refnos: snapshot.modelRefnos.map((refno) => toSlashComponentRefno(refno)),
      flyTo: true,
      ensureViewerReady: false,
      timeoutMs: 15_000,
      shouldApply: transientReceiptGuard(),
    });
    return;
  }

  await ensureTaskComponentsLoaded(snapshot.task || task);
}

async function handleSubmitToNextNode() {
  if (isPassiveWorkflow.value) return;
  const taskId = currentTask.value?.id;
  const formId = currentTask.value?.formId?.trim();
  const comments = submitComment.value.trim();
  const action: WorkflowSyncBridgeAction = getWorkflowSubmitBridgeAction(currentNode.value);
  const submitted = await submitTaskToNextNodeSafely({
    canSubmit: canSubmitToNextNode.value,
    taskId,
    currentNode: currentNode.value,
    submitComment,
    showSubmitDialog,
    workflowActionLoading,
    workflowError,
    beforeSubmit: () => runReviewSubmitPreflight({
      hasUnsavedBlockingData: hasUnsavedBlockingSubmitData.value,
      taskId,
      currentNode: currentNode.value,
      checkAnnotations: () => reviewAnnotationCheck({
        taskId,
        formId: formId || undefined,
        currentNode: currentNode.value,
        intent: 'submit_next',
        includedTypes: ['text', 'cloud', 'rect', 'obb'],
      }),
    }),
    submitTaskToNextNode: userStore.submitTaskToNextNode,
    refreshCurrentTask,
    loadWorkflow,
    emitToast,
  });

  if (!submitted || !taskId) return;

  notifyParentWorkflowAction({
    action,
    taskId,
    formId: formId || undefined,
    comments,
  });
}

async function handleReturnToNode() {
  if (isPassiveWorkflow.value) return;
  if (!currentTask.value || !canReturnToPrevNode.value) return;
  const taskId = currentTask.value.id;
  const formId = currentTask.value.formId?.trim();
  const reason = returnReason.value.trim();
  if (!reason) return;
  const targetNode = returnTargetNode.value;
  workflowActionLoading.value = true;
  workflowError.value = null;
  try {
    await userStore.returnTaskToNode(taskId, targetNode, reason);
    await refreshCurrentTask(taskId);
    await loadWorkflow(taskId);
    emitToast({ message: '已确认驳回流转' });
    showReturnDialog.value = false;
    returnReason.value = '';
    returnTargetNode.value = 'sj';
    notifyParentWorkflowAction({
      action: 'return',
      taskId,
      formId: formId || undefined,
      comments: reason,
      targetNode,
    });
  } catch (e) {
    workflowError.value = e instanceof Error ? e.message : '驳回流转失败';
  } finally {
    workflowActionLoading.value = false;
  }
}

function toggleSubmitDialog() {
  if (isPassiveWorkflow.value) return;
  if (workflowLoading.value || workflowActionLoading.value || !canSubmitToNextNode.value) return;
  showReturnDialog.value = false;
  returnReason.value = '';
  showSubmitDialog.value = !showSubmitDialog.value;
}

function toggleReturnDialog() {
  if (isPassiveWorkflow.value) return;
  if (workflowLoading.value || workflowActionLoading.value || !canReturnToPrevNode.value) return;
  showSubmitDialog.value = false;
  submitComment.value = '';
  returnTargetNode.value = 'sj';
  showReturnDialog.value = !showReturnDialog.value;
}

function closeSubmitDialog() {
  showSubmitDialog.value = false;
  submitComment.value = '';
}

function closeReturnDialog() {
  showReturnDialog.value = false;
  returnReason.value = '';
  returnTargetNode.value = 'sj';
}

async function refreshWorkflowContext() {
  const task = currentTask.value;
  const taskId = task?.id;
  if (!taskId) return;
  workflowRefreshing.value = true;
  workflowError.value = null;
  try {
    if (isPassiveWorkflow.value && !getTrustedEmbedRefreshContext()) {
      throw new Error('当前外部流程快照缺少可信 token 或 formId，请从外部平台重新打开。');
    }
    await refreshCurrentTask(taskId);
    await loadWorkflow(taskId);
    if (isPassiveWorkflow.value) {
      const refreshedTask = currentTask.value;
      if (!refreshedTask) return;
      await refreshEmbedSnapshot(refreshedTask);
    }
  } catch (e) {
    workflowError.value = e instanceof Error ? e.message : '刷新工作台失败';
    emitToast({
      message: workflowError.value,
      level: 'warning',
    });
  } finally {
    workflowRefreshing.value = false;
  }
}

async function handleClearConfirmedRecords() {
  if (!window.confirm('确定清空你在当前节点的已确认数据？其他节点历史会保留。此操作不可撤销。')) return;
  const cleared = await reviewStore.clearConfirmedRecords();
  if (cleared) {
    emitToast({
      message: '已清空当前节点本人的确认记录，其他节点历史保留',
    });
    return;
  }

  emitToast({
    message: reviewStore.error.value || '清空确认记录失败',
    level: 'error',
  });
}

// 根据任务过滤模型显示
function filterModelByTask() {
  const viewer = viewerContext.viewerRef.value;
  if (!viewer || !currentTask.value) return;

  const taskRefNos = collectTaskComponentRefnos(currentTask.value);
  if (taskRefNos.length === 0) return;

  // 任务清单记的是单元（BRAN / HANG / EQUI …）：几何在成员名下，单元键自己多半没有对象。按子树亮、没装就不动场景（#84）。
  const result = applyTaskModelFilter(viewer.scene, taskRefNos);
  if (!result.applied) {
    if (result.reason === 'task-not-loaded') {
      console.info('[ReviewPanel] 任务构件尚未装进场景，跳过「只显示任务构件」', { taskId: currentTask.value.id, taskRefNos });
    }
    return;
  }
  if (result.aabb) {
    viewer.cameraFlight.flyTo({ aabb: result.aabb, duration: 1, fit: true });
  }

  isFilteringByTask.value = true;
}

// 清除模型过滤
function clearModelFilter() {
  const viewer = viewerContext.viewerRef.value;
  if (!viewer) return;
  
  // 显示所有模型
  const allObjectIds = viewer.scene.objectIds;
  if (allObjectIds && allObjectIds.length > 0) {
    viewer.scene.setObjectsVisible(allObjectIds, true);
  }
  
  isFilteringByTask.value = false;
}

function isTaskComponentSelected(rawRefno?: string | null): boolean {
  const normalized = normalizeComponentRefno(rawRefno);
  return !!normalized && normalized === selectedTaskComponentRefno.value;
}

async function handleTaskComponentSelect(rawRefno?: string | null): Promise<void> {
  const normalized = normalizeComponentRefno(rawRefno);
  if (!normalized) return;

  if (selectedTaskComponentRefno.value === normalized) {
    selectedTaskComponentRefno.value = null;
    return;
  }

  selectedTaskComponentRefno.value = normalized;
  ensurePanelAndActivate('modelTree');
  selectionStore.setSelectedRefno(normalized);

  const receiptCurrent = transientReceiptGuard();
  const result = await showModelByRefnosWithAck({
    refnos: [toSlashComponentRefno(normalized)],
    flyTo: true,
    timeoutMs: 15_000,
    shouldApply: receiptCurrent,
  });
  // 人已经切到别的任务：不再替它定位、不弹它的提示
  if (!receiptCurrent()) return;

  window.dispatchEvent(new CustomEvent('autoLocateRefno', {
    detail: { refno: toSlashComponentRefno(normalized) },
  }));

  if (result.error && result.ok.length === 0) {
    emitToast({
      message: `构件定位失败：${result.error}`,
      level: 'warning',
    });
  }
}

let taskViewerSyncSeq = 0;

async function syncTaskToViewer(newTask: ReviewTask, seq: number): Promise<void> {
  const taskId = newTask.id;
  await nextTick();
  const viewerReady = viewerContext.viewerRef.value
    ? true
    : await waitForViewerReady({ timeoutMs: 4000 });
  if (seq !== taskViewerSyncSeq || currentTask.value?.id !== taskId) return;
  if (!viewerReady) {
    console.warn('[ReviewPanel] Viewer panel did not become ready in time for task filtering');
    return;
  }
  await ensureTaskComponentsLoaded(newTask);
  if (seq !== taskViewerSyncSeq || currentTask.value?.id !== taskId) return;
  filterModelByTask();
}

// 任务 UI 状态立即切换；依赖 Viewer 的加载/过滤在后台完成，不能用固定等待
// 阻塞校审记录、流转按钮和附件等首屏内容。
// 同任务且构件清单未变时（例如轮询收到节点/状态变化）只刷新流程与批注状态，
// 不重飞相机也不强行重放确认记录，避免打断用户视角与进行中的测量（#211）。
watch(currentTask, (newTask, oldTask) => {
  const sameTask = Boolean(newTask && oldTask && newTask.id === oldTask.id);
  const componentsChanged = collectTaskComponentRefnos(newTask ?? null).join('|')
    !== collectTaskComponentRefnos(oldTask ?? null).join('|');
  const needsViewerSync = !sameTask || componentsChanged;

  if (needsViewerSync) {
    const viewerSyncSeq = ++taskViewerSyncSeq;
    selectedTaskComponentRefno.value = null;
    lastRestoredSceneKey.value = null;

    if (newTask && newTask.components.length > 0) {
      void syncTaskToViewer(newTask, viewerSyncSeq);
    } else {
      // 清除任务时清除过滤
      clearModelFilter();
    }

    void restoreConfirmedRecordsIntoScene(true);
  }

  if (newTask) {
    showSubmitDialog.value = false;
    submitComment.value = '';
    showReturnDialog.value = false;
    returnReason.value = '';
    returnTargetNode.value = 'sj';
    loadWorkflow(newTask.id);
    void refreshAnnotationReviewStatesForCurrentTask();
  } else {
    workflow.value = null;
    workflowError.value = null;
    showSubmitDialog.value = false;
    submitComment.value = '';
    showReturnDialog.value = false;
    returnReason.value = '';
    returnTargetNode.value = 'sj';
  }
}, { immediate: true });

// 设计/校核/审核可能在不同浏览器分别操作；切换 task 时主动从后端拉取批注
// 处理状态，让卡片与时间线能看到对方最新的 fixed/wont_fix + note + history。
async function refreshAnnotationReviewStatesForCurrentTask(): Promise<void> {
  const task = currentTask.value;
  const formId = task?.formId?.trim() || activeReviewFormId.value;
  if (!formId) return;
  if (!task && !isExternalFormFocused.value) return;
  const taskIdSnapshot = task?.id ?? null;
  const result = await syncAnnotationReviewStates({
    formId,
    // 外部 PMS 按 form_id 聚焦同一张单据，但 SJ/JD/JH 可能恢复到不同内部 taskId。
    // 按当前 taskId 查询会看不到 SJ 已提交的 fixed/wont_fix，导致 JD/JH 无法同意/驳回。
    taskId: isExternalFormFocused.value ? undefined : task?.id,
    // U0：请求期间切了任务就一条都不写（回到原任务时 watch(currentTask) 会重拉）
    shouldApply: transientReceiptGuard(),
  });
  if ((currentTask.value?.id ?? null) !== taskIdSnapshot) return;
  if (!result.ok && result.errorMessage) {
    console.warn('[ReviewPanel] 拉取批注处理状态失败:', result.errorMessage);
  }
}

watch(activeReviewFormId, () => {
  void refreshAnnotationReviewStatesForCurrentTask();
});

watch(
  () => ({
    taskId: currentTask.value?.id ?? null,
    recordKeys: currentTaskConfirmedRecords.value.map((record) => `${record.id}:${record.confirmedAt}`).join('|'),
    viewerReady: !!viewerContext.viewerRef.value,
    toolsReady: !!viewerContext.tools.value,
  }),
  async () => {
    await restoreConfirmedRecordsIntoScene();
    await refreshAnnotationReviewStatesForCurrentTask();
  },
  { immediate: true }
);

/** 外部单据计数要等表格 scope 算完才读得到，先挂一个可替换的读法 */
const externalScopedAnnotationCount = {
  read: (): number | null => null,
};

const pendingAnnotationCount = computed(() => {
  if (isExternalFormFocused.value) {
    const scoped = externalScopedAnnotationCount.read();
    if (scoped !== null) return scoped;
  }
  return (
    toolStore.annotationCount.value +
    toolStore.cloudAnnotationCount.value +
    toolStore.rectAnnotationCount.value +
    toolStore.obbAnnotationCount.value
  );
});

/**
 * 与视口浮动工具条共用 `toolStore.toolMode`，所以这里必须回显激活态：
 * 两处都能切换同一个工具，只有一处高亮会让人以为是两套独立开关。
 */
const reviewerDirectLaunchActions = computed(() => [
  {
    id: 'annotation-text',
    label: '文字批注',
    shortLabel: '文字',
    mode: 'annotation' as const,
    description: '在当前审核任务上下文中直接进入文字批注。',
    onClick: startAnnotation,
  },
  {
    id: 'annotation-cloud',
    label: '云线批注',
    shortLabel: '云线',
    mode: 'annotation_cloud' as const,
    description: '保持当前任务上下文，直接启动云线批注。',
    onClick: startCloudAnnotation,
  },
  {
    id: 'annotation-rect',
    label: '矩形批注',
    shortLabel: '矩形',
    mode: 'annotation_rect' as const,
    description: '保持当前任务上下文，直接启动矩形批注。',
    onClick: startRectAnnotation,
  },
]);

const reviewerMeasurementActions = computed(() => [
  {
    id: 'measurement-distance',
    label: '距离测量',
    description: '从审核工作台直接开始距离测量。',
    onClick: startDistanceMeasurement,
  },
  {
    id: 'measurement-elevation-point',
    label: '点标高',
    description: '从审核工作台直接开始点标高测量。',
    onClick: startElevationPointMeasurement,
  },
  {
    id: 'measurement-elevation-delta',
    label: '高差',
    description: '从审核工作台直接开始高差测量。',
    onClick: startElevationDeltaMeasurement,
  },
  {
    id: 'measurement-angle',
    label: '角度测量',
    description: '从审核工作台直接开始角度测量。',
    onClick: startAngleMeasurement,
  },
]);

const hasPendingData = computed(() => {
  return pendingAnnotationCount.value > 0
    || pendingMeasurementCount.value > 0
    || reviewStore.dimensionDocumentDirty?.value === true;
});
const {
  currentDraftConfirmPayload,
  confirmedSnapshotPayload,
  hasUnsavedChanges,
  buildConfirmRecord,
  captureReceiptStamp,
  isReceiptCurrent,
} = useReviewConfirmSession({
  confirmedRecords: () => currentTaskConfirmedRecords.value,
});
const pendingMeasurementCount = computed(() => currentDraftConfirmPayload.value.measurements.length);
const hasUnsavedPendingData = hasUnsavedChanges;
const confirmRestoreBlockReason = computed(() => getReviewConfirmRestoreBlockReason({
  restoreError: restoreError.value ?? reviewStore.confirmedRecordsRestoreError?.value ?? null,
  hasUnresolvedClearanceConflict: Boolean(reviewStore.clearanceSnapshotConflict?.value),
  currentDraft: currentDraftConfirmPayload.value,
  confirmedSnapshot: confirmedSnapshotPayload.value,
}));
const submitBlockingConfirmPayload = computed(() => (
  buildSubmitBlockingReviewConfirmPayload(
    currentDraftConfirmPayload.value,
    confirmedSnapshotPayload.value
  )
));
const hasUnsavedBlockingSubmitData = computed(() => (
  hasSubmitBlockingReviewConfirmPayloadData(submitBlockingConfirmPayload.value)
));
const confirmSaving = ref(false);
const confirmError = ref<string | null>(null);

async function confirmCurrentData() {
  if (confirmSaving.value || !hasUnsavedPendingData.value) return;
  if (confirmRestoreBlockReason.value) {
    confirmError.value = confirmRestoreBlockReason.value;
    return;
  }

  confirmSaving.value = true;
  confirmError.value = null;
  // U0 回执守卫：POST /records 期间用户可能切到别的任务——回放 / 重拉状态都不能落到别的任务上
  const confirmStamp = captureReceiptStamp();
  try {
    const saved = await confirmCurrentDataSafely({
      hasPendingData: hasUnsavedPendingData.value,
      payload: buildConfirmRecord(confirmNote.value),
      addConfirmedRecord: reviewStore.addConfirmedRecord,
      // 保存成功时内存里即刚保存的那一份；不先 clearAll，避免后续回放因净距冲突/版本校验中断时把页面批注清空。
      clearDraftData: () => {},
      resetNote: () => {
        confirmNote.value = '';
      },
    });
    if (saved) {
      emitToast({ message: '确认数据已保存', level: 'success' });
      if (!isReceiptCurrent(confirmStamp)) return;
      await nextTick();
      await restoreConfirmedRecordsIntoScene(true);
      await refreshAnnotationReviewStatesForCurrentTask();
    }
  } catch (e) {
    confirmError.value = resolveReviewEvidenceSaveErrorMessage(e, '确认当前数据失败');
  } finally {
    confirmSaving.value = false;
  }
}

function exportData() {
  const json = reviewStore.exportReviewData();
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `review-data-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/** 再点一次关闭，与浮动工具条的模式按钮保持同一套切换语义 */
function toggleAnnotationMode(mode: 'annotation' | 'annotation_cloud' | 'annotation_rect') {
  toolStore.setToolMode(toolStore.toolMode.value === mode ? 'none' : mode);
}

function startAnnotation() {
  toggleAnnotationMode('annotation');
}

function startCloudAnnotation() {
  toggleAnnotationMode('annotation_cloud');
}

function startRectAnnotation() {
  toggleAnnotationMode('annotation_rect');
}

function startDistanceMeasurement() {
  emitCommand('measurement.distance');
  showMeasurementMenu.value = false;
}

function startElevationPointMeasurement() {
  emitCommand('measurement.elevation_point');
  showMeasurementMenu.value = false;
}

function startElevationDeltaMeasurement() {
  emitCommand('measurement.elevation_delta');
  showMeasurementMenu.value = false;
}

function startAngleMeasurement() {
  emitCommand('measurement.angle');
  showMeasurementMenu.value = false;
}

function handleClickOutside(event: MouseEvent) {
  const target = event.target as HTMLElement;
  if (!target.closest('.relative')) {
    showMeasurementMenu.value = false;
  }
}

/** e2e 造数据时统一挂到这个构件上，回放脚本按同一个 refno 断言 */
const AUTOMATION_ANNOTATION_REFNO = '24381/145018';

function getAutomationAnnotationRecord(annotationType: AnnotationType, annotationId?: string | null) {
  const records = (() => {
    switch (annotationType) {
      case 'text':
        return toolStore.annotations.value;
      case 'cloud':
        return toolStore.cloudAnnotations.value;
      case 'rect':
        return toolStore.rectAnnotations.value;
      case 'obb':
        return toolStore.obbAnnotations.value;
    }
  })();
  return annotationId
    ? records.find((item) => item.id === annotationId) ?? null
    : records[0] ?? null;
}

let offReviewPanelCommand: (() => void) | undefined;

onMounted(() => {
  offReviewPanelCommand = onCommand((commandId) => {
    if (commandId === 'review.confirm') {
      void confirmCurrentData();
      return;
    }
    if (commandId === 'review.clear') {
      void handleClearConfirmedRecords();
    }
  });
  window.addEventListener(EMBED_LANDING_STATE_UPDATED_EVENT, handleEmbedLandingStateUpdated);
  syncEmbedLandingStateFromStorage();
  window.setTimeout(syncEmbedLandingStateFromStorage, 0);
  document.addEventListener('click', handleClickOutside);

  const isAutomation = localStorage.getItem('plant3d_automation_review') === '1'
    || new URLSearchParams(window.location.search).get('automation_review') === '1';
  if (isAutomation) {
    (window as unknown as Record<string, unknown>).__plant3dReviewerE2E = {
      addMockAnnotation(title?: string, description?: string) {
        const id = `e2e-annot-${Date.now()}`;
        // 不带 entityId/refnos 的批注挂不到构件上，统一批注单里根本不会出现
        toolStore.addAnnotation({
          id,
          entityId: AUTOMATION_ANNOTATION_REFNO,
          worldPos: [0, 0, 0],
          glyph: '1',
          refno: AUTOMATION_ANNOTATION_REFNO,
          refnos: [AUTOMATION_ANNOTATION_REFNO],
          title: title || `E2E 批注 ${new Date().toLocaleTimeString('zh-CN')}`,
          description: description || '自动化测试创建的批注',
          position: [0, 0, 0],
          normal: [0, 1, 0],
          visible: true,
          createdAt: Date.now(),
        } as Parameters<typeof toolStore.addAnnotation>[0]);
        return id;
      },
      addMockMeasurement(kind: 'distance' | 'angle' | 'elevation_point' | 'elevation_delta' = 'distance') {
        const id = `e2e-measure-${Date.now()}`;
        if (kind === 'angle') {
          toolStore.addMeasurement({
            id,
            kind: 'angle',
            origin: { entityId: '24381_145018:origin', worldPos: [0, 0, 0] },
            corner: { entityId: '24381_145018:corner', worldPos: [1, 0, 0] },
            target: { entityId: '24381_145018:target', worldPos: [1, 1, 0] },
            visible: true,
            createdAt: Date.now(),
          } as Parameters<typeof toolStore.addMeasurement>[0]);
          return id;
        }
        if (kind === 'elevation_point') {
          toolStore.addMeasurement({
            id,
            kind: 'elevation_point',
            point: { entityId: '24381_145018:point', worldPos: [0, 0, 12.35] },
            absoluteElevation: 12.35,
            datumElevation: 0,
            relativeElevation: 12.35,
            visible: true,
            createdAt: Date.now(),
          } as Parameters<typeof toolStore.addMeasurement>[0]);
          return id;
        }
        if (kind === 'elevation_delta') {
          toolStore.addMeasurement({
            id,
            kind: 'elevation_delta',
            origin: { entityId: '24381_145018:origin', worldPos: [0, 0, 12.35] },
            target: { entityId: '24381_145018:target', worldPos: [1, 0, 15.6] },
            originElevation: 12.35,
            targetElevation: 15.6,
            deltaElevation: 3.25,
            datumElevation: 0,
            visible: true,
            createdAt: Date.now(),
          } as Parameters<typeof toolStore.addMeasurement>[0]);
          return id;
        }
        toolStore.addMeasurement({
          id,
          kind: 'distance',
          origin: { entityId: '24381_145018:origin', worldPos: [0, 0, 0] },
          target: { entityId: '24381_145018:target', worldPos: [1, 0, 0] },
          visible: true,
          createdAt: Date.now(),
        } as Parameters<typeof toolStore.addMeasurement>[0]);
        return id;
      },
      async confirmData(note?: string) {
        confirmNote.value = note || 'E2E 自动化批注确认';
        await confirmCurrentData();
      },
      async refreshAnnotationCommentThread(annotationType?: AnnotationType, annotationId?: string) {
        const type = annotationType ?? 'text';
        const record = getAutomationAnnotationRecord(type, annotationId) as {
          id: string;
          formId?: string;
          taskId?: string;
        } | null;
        if (!record) return 0;
        if (type === 'text') toolStore.activeAnnotationId.value = record.id;
        if (type === 'cloud') toolStore.activeCloudAnnotationId.value = record.id;
        if (type === 'rect') toolStore.activeRectAnnotationId.value = record.id;
        if (type === 'obb') toolStore.activeObbAnnotationId.value = record.id;
        const formId = record.formId ?? currentTask.value?.formId ?? activeReviewFormId.value ?? undefined;
        const taskId = record.taskId ?? currentTask.value?.id ?? undefined;
        await refreshCommentThread({
          annotationType: type,
          annotationId: record.id,
          formId,
          taskId,
        });
        return toolStore.getAnnotationComments(type, record.id, formId, taskId).length;
      },
      getAnnotationCount() {
        return pendingAnnotationCount.value;
      },
      getCloudScreenshot(annotationId: string) {
        const screenshot = toolStore.cloudAnnotations.value
          .find((annotation) => annotation.id === annotationId)
          ?.screenshot;
        if (!screenshot?.attachmentId || !screenshot.url) return null;
        return {
          annotationId,
          attachmentId: screenshot.attachmentId,
          url: screenshot.url,
          mimeType: screenshot.mimeType,
          size: screenshot.size,
          width: screenshot.width,
          height: screenshot.height,
        };
      },
      getMeasurementCount() {
        return pendingMeasurementCount.value;
      },
      getConfirmedRecordCount() {
        return reviewStore.confirmedRecordCount.value;
      },
      getConfirmedAnnotationCount() {
        return currentTaskConfirmedRecords.value.reduce((sum, record) => (
          sum + getConfirmedAnnotationCount(record)
        ), 0);
      },
      getConfirmedMeasurementCount() {
        return reviewStore.totalConfirmedMeasurements.value;
      },
    };
  }
});

function beforeUnloadGuard(e: BeforeUnloadEvent) {
  if (hasPendingData.value && hasUnsavedPendingData.value) {
    e.preventDefault();
  }
}

window.addEventListener('beforeunload', beforeUnloadGuard);

onUnmounted(() => {
  offReviewPanelCommand?.();
  offReviewPanelCommand = undefined;
  taskViewerSyncSeq++;
  window.removeEventListener('beforeunload', beforeUnloadGuard);
  window.removeEventListener(EMBED_LANDING_STATE_UPDATED_EVENT, handleEmbedLandingStateUpdated);
  document.removeEventListener('click', handleClickOutside);
});

// ============ 折叠区域 ============
// 页面以批注表格为主体，任务详情与审核档案都是默认收起的辅助区，不再用 Tab 分页。
const expandedTaskDetails = ref(false);
const expandedReviewArchive = ref(false);

// 新手引导的「确认记录」一步指向审核档案里的区块；收起状态下它是 display:none，
// 高亮框会量到一个零尺寸矩形，所以这一步到来时先把档案展开。
watch(
  () => onboarding.currentStep.value?.id,
  (stepId) => {
    if (stepId === 'confirmed-records') expandedReviewArchive.value = true;
  },
);

const workflowHistoryCount = computed(() => workflow.value?.history?.length ?? 0);
const confirmedRecordListCount = computed(() => reviewStore.sortedConfirmedRecords.value.length);

// ============ 统一批注单（表格 + 单行完整处理卡） ============

const expandedAnnotationId = ref<string | null>(null);
const expandedAnnotationType = ref<AnnotationType | null>(null);
useReviewPolling({
  taskId: () => currentTask.value?.id ?? null,
  formId: () => currentTask.value?.formId?.trim() || activeReviewFormId.value,
  stateTaskId: () => (isExternalFormFocused.value ? null : currentTask.value?.id ?? null),
  expandedAnnotation: () => {
    if (!expandedAnnotationId.value || !expandedAnnotationType.value) return null;
    return {
      annotationType: expandedAnnotationType.value,
      annotationId: expandedAnnotationId.value,
      formId: activeReviewFormId.value,
      taskId: currentTask.value?.id ?? null,
    };
  },
});
const savingSeverityKeys = ref<string[]>([]);
const savingTitleKeys = ref<string[]>([]);

const reviewerAnnotationItems = computed<AnnotationWorkspaceItem[]>(() =>
  buildAnnotationWorkspaceItems({
    annotations: toolStore.annotations.value,
    cloudAnnotations: toolStore.cloudAnnotations.value,
    rectAnnotations: toolStore.rectAnnotations.value,
    obbAnnotations: toolStore.obbAnnotations.value,
    getCommentCount: (type, id) => toolStore.getAnnotationComments(
      type,
      id,
      activeReviewFormId.value ?? undefined,
      currentTask.value?.id ?? undefined,
    ).length,
  }),
);

// form_id 收敛：任意 reviewer 角色经外部流程聚焦到某个 form_id 时启用，
// 防止跨单据批注混入。产品规约：「不能跨 form_id 批注，看的就是对应单据的数据」。
// 与 isExternalSjFormFocused 不同：此处不限角色，包含 jd/sh/pz/sj。
// 详见 docs/plans/2026-05-18-reviewer-annotation-table-formid-scope-plan.md
// 与 .plannotator/plan-sj-reject-ui.md §6。
const scopedReviewerItems = computed<AnnotationWorkspaceItem[]>(() => {
  if (!isExternalFormFocused.value) return reviewerAnnotationItems.value;
  return scopeAnnotationWorkspaceItemsByFormId(reviewerAnnotationItems.value, activeReviewFormId.value);
});
externalScopedAnnotationCount.read = () => scopedReviewerItems.value.length;
const unboundDraftCount = computed(() => {
  if (!isExternalFormFocused.value) return 0;
  return Math.max(0, reviewerAnnotationItems.value.length - scopedReviewerItems.value.length);
});

watch(
  () => ({
    externalFormFocused: isExternalFormFocused.value,
    itemKeys: scopedReviewerItems.value.map((item) => `${item.type}:${item.id}`).join('|'),
  }),
  () => {
    if (!isExternalFormFocused.value) return;
    if (scopedReviewerItems.value.length !== 1) return;

    const [item] = scopedReviewerItems.value;
    if (!item || expandedAnnotationId.value === item.id) return;

    expandedAnnotationId.value = item.id;
    expandedAnnotationType.value = item.type;
  },
  { immediate: true },
);

function buildWorkspaceItemKey(item: AnnotationWorkspaceItem): string {
  return `${item.type}:${item.id}`;
}

function resolveAnnotationActionTaskId(item: AnnotationWorkspaceItem): string | null {
  return item.reviewState?.taskId?.trim() || currentTask.value?.id || null;
}

function canEditWorkspaceItem(item: AnnotationWorkspaceItem): boolean {
  return canEditAnnotationSeverity(userStore.currentUser.value, item.authorId);
}

async function handleWorkspaceSeverityUpdate(payload: {
  item: AnnotationWorkspaceItem;
  severity: AnnotationSeverity | undefined;
}) {
  const key = buildWorkspaceItemKey(payload.item);
  if (savingSeverityKeys.value.includes(key)) return;

  savingSeverityKeys.value = [...savingSeverityKeys.value, key];
  try {
    await saveAnnotationSeverity(payload.item.type, payload.item.id, payload.severity, {
      formId: activeReviewFormId.value ?? undefined,
      taskId: currentTask.value?.id ?? undefined,
    });
  } finally {
    savingSeverityKeys.value = savingSeverityKeys.value.filter((entry) => entry !== key);
  }
}

async function handleWorkspaceTitleUpdate(payload: {
  item: AnnotationWorkspaceItem;
  title: string;
}) {
  const key = buildWorkspaceItemKey(payload.item);
  if (savingTitleKeys.value.includes(key)) return;

  savingTitleKeys.value = [...savingTitleKeys.value, key];
  try {
    await saveAnnotationBasicFields(payload.item.type, payload.item.id, { title: payload.title }, {
      formId: activeReviewFormId.value ?? undefined,
      taskId: currentTask.value?.id ?? undefined,
    });
  } finally {
    savingTitleKeys.value = savingTitleKeys.value.filter((entry) => entry !== key);
  }
}

function handleTableSelectAnnotation(item: AnnotationWorkspaceItem | null) {
  if (!item) {
    expandedAnnotationId.value = null;
    expandedAnnotationType.value = null;
    return;
  }
  expandedAnnotationId.value = item.id;
  expandedAnnotationType.value = item.type;
  if (bindingResolve.getRecordDegrade?.(item.type, item.id)?.state === 'missing') {
    emitToast({ message: '构件在当前模型中已不存在，批注记录已保留', level: 'warning' });
  }
}

function handleTableCopyFeedback(payload: { kind: 'refno' | 'row'; result: 'copied' | 'fallback' | 'failed' }) {
  const label = payload.kind === 'refno' ? 'RefNo' : '批注行';
  if (payload.result === 'failed') {
    emitToast({ message: `复制${label}失败，请重试`, level: 'warning' });
    return;
  }
  emitToast({
    message: payload.result === 'fallback' ? `已复制${label}（降级）` : `已复制${label}`,
    level: 'success',
  });
}

function flyToAnnotationItem(item: AnnotationWorkspaceItem) {
  if (item.type === 'text') {
    toolStore.activeAnnotationId.value = item.id;
    toolStore.activeCloudAnnotationId.value = null;
    toolStore.activeRectAnnotationId.value = null;
    toolStore.activeObbAnnotationId.value = null;
  } else if (item.type === 'cloud') {
    toolStore.activeCloudAnnotationId.value = item.id;
    toolStore.activeAnnotationId.value = null;
    toolStore.activeRectAnnotationId.value = null;
    toolStore.activeObbAnnotationId.value = null;
  } else if (item.type === 'rect') {
    toolStore.activeRectAnnotationId.value = item.id;
    toolStore.activeAnnotationId.value = null;
    toolStore.activeCloudAnnotationId.value = null;
    toolStore.activeObbAnnotationId.value = null;
  } else if (item.type === 'obb') {
    toolStore.activeObbAnnotationId.value = item.id;
    toolStore.activeAnnotationId.value = null;
    toolStore.activeCloudAnnotationId.value = null;
    toolStore.activeRectAnnotationId.value = null;
  }
}

async function locateWorkspaceAnnotation(item: AnnotationWorkspaceItem, refnos = item.refnos) {
  flyToAnnotationItem(item);
  ensurePanelAndActivate('viewer');
  if (refnos.length === 0) return;
  const receiptCurrent = transientReceiptGuard();
  const result = await showModelByRefnosWithAck({
    refnos,
    highlight: true,
    viewerRef: viewerContext.viewerRef,
    shouldApply: receiptCurrent,
  });
  // 定位回执是关联失效解析的权威证据（ADR-0050）：fail → missing，ok → 撤销 missing。
  // 有元素失败时 error 也会带话（「N 个关联元素加载失败」），所以不能按 error 跳过；纯传输错误（超时 / viewer 未就绪）ok / fail 都空，喂进去是空操作。
  // 它说的是模型元素装没装上，不是某个任务的事，切了任务也照记；只有提示是瞬态的。
  bindingResolve.markLoadResult(result);
  if (result.error && receiptCurrent()) {
    const message = result.ok.length === 0 && result.fail.length > 0
      ? `构件在当前模型中已不存在（${result.error}）`
      : result.error;
    emitToast({ message, level: 'warning' });
  }
}

function locateWorkspaceElements(payload: { item: AnnotationWorkspaceItem; refnos: string[] }) {
  return locateWorkspaceAnnotation(payload.item, payload.refnos);
}

function pickWorkspaceElements(item: AnnotationWorkspaceItem) {
  ensurePanelAndActivate('viewer');
  startAnnotationMemberPick(item);
}

function startWorkspaceMeasurement(
  kind: MeasurementRecord['kind'],
  item: AnnotationWorkspaceItem,
) {
  handleTableSelectAnnotation(item);
  flyToAnnotationItem(item);
  ensurePanelAndActivate('viewer');
  emitCommand(
    kind === 'distance'
      ? 'measurement.distance'
      : kind === 'angle'
        ? 'measurement.angle'
        : kind === 'elevation_point'
          ? 'measurement.elevation_point'
          : 'measurement.elevation_delta',
  );
}

function locateWorkspaceMeasurement(item: LinkedMeasurementItem) {
  ensurePanelAndActivate('viewer');
  if (item.engine === 'xeokit') {
    toolStore.activeXeokitMeasurementId.value = item.id;
    viewerContext.xeokitMeasurementTools.value?.flyToMeasurement(item.id);
    return;
  }
  toolStore.activeMeasurementId.value = item.id;
  viewerContext.tools.value?.flyToMeasurement(item.id);
}

function handleAnnotationQueueCompleted() {
  emitToast({
    message: '当前筛选范围内已没有下一条待处理批注',
    level: 'success',
  });
}
</script>

<template>
  <div class="flex h-full flex-col gap-3 overflow-y-auto p-3" data-panel="review" :data-density="props.density">
    <!-- ═══════ A. 任务头部 (紧凑) ═══════ -->
    <div v-if="currentTask"
      class="shrink-0 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
      data-testid="reviewer-landing-workspace">
      <!-- 标题行: 任务名 + 节点徽章 + 操作 -->
      <div class="flex items-center justify-between gap-2" data-guide="review-panel-header">
        <div class="flex items-center gap-2 min-w-0">
          <ClipboardCheck class="h-5 w-5 shrink-0 text-primary" />
          <h2 class="truncate text-base font-semibold text-slate-950">{{ currentTask.title }}</h2>
          <span class="shrink-0 rounded-full bg-brand-subtle px-2 py-0.5 text-[11px] font-medium text-brand">
            {{ currentTaskNodeLabel }}
          </span>
        </div>
        <div class="flex shrink-0 items-center gap-1.5">
          <button type="button"
            class="inline-flex h-7 items-center gap-1 rounded-full border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:bg-slate-50"
            :class="isDock ? 'w-7 justify-center' : 'px-3'"
            title="查看校审面板操作指南"
            aria-label="操作指南"
            @click="onboarding.startContextualGuide('reviewPanel')">
            <HelpCircle class="h-3.5 w-3.5" />
            <span v-if="!isDock">操作指南</span>
          </button>
          <button v-if="isFilteringByTask" type="button" title="显示所有模型"
            class="h-7 rounded-full bg-warning-subtle px-3 text-xs font-medium text-warning hover:bg-warning"
            @click="clearModelFilter">
            <Filter class="mr-1 inline h-3 w-3" />已过滤
          </button>
          <button v-if="!isExternalSjFormFocused" type="button" class="h-6 rounded px-2 text-xs hover:bg-muted" title="关闭任务"
            @click="reviewStore.clearCurrentTask()">
            <XCircle class="h-4 w-4" />
          </button>
        </div>
      </div>

      <!-- 流程步骤条 -->
      <WorkflowStepBar v-if="taskContext" :current-node="taskContext.currentNodeCode" class="mt-3" data-guide="workflow-step-bar" />

      <!-- 打回原因提示 -->
      <div v-if="taskContext?.returnReason"
        class="mt-2 rounded-lg border border-warning bg-warning-subtle px-3 py-2 text-sm text-warning">
        <span class="font-semibold">打回原因：</span>{{ taskContext.returnReason }}
      </div>

      <!-- 核心操作按钮组 -->
      <div class="mt-3 flex flex-wrap items-center gap-2" data-testid="review-workbench-workflow-zone" data-guide="workflow-actions">
        <template v-if="isPassiveWorkflow">
          <div class="min-w-[18rem] flex-1 rounded-lg border border-brand bg-brand-subtle px-3 py-2 text-sm text-brand">
            <div class="font-medium">外部流程模式</div>
            <div class="mt-1 text-xs text-brand">
              当前流程由外部平台驱动，此处仅展示状态，不提供提交、驳回等内部操作。
            </div>
            <div class="mt-2 flex flex-wrap items-center gap-3 text-xs text-brand">
              <span>当前节点：{{ currentTaskNodeLabel }}</span>
              <span>当前状态：{{ currentTaskStatusLabel }}</span>
            </div>
          </div>
          <button type="button"
            class="h-8 rounded-md border border-input px-3 text-sm hover:bg-muted disabled:opacity-50"
            :disabled="workflowLoading || workflowActionLoading || workflowRefreshing"
            @click="void refreshWorkflowContext()">
            <RefreshCw :class="['mr-1 inline h-3.5 w-3.5', (workflowLoading || workflowActionLoading || workflowRefreshing) && 'animate-spin']" />
            刷新
          </button>
        </template>
        <template v-else>
          <!-- dock 档三颗按钮等分撑满一行，避免 wrap 后孤零零挂一颗在第二行 -->
          <button type="button"
            class="h-8 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            :class="isDock ? 'min-w-0 flex-1 truncate' : ''"
            :disabled="workflowLoading || workflowActionLoading || !canSubmitToNextNode"
            @click="toggleSubmitDialog">
            {{ submitActionLabel }}
          </button>
          <button type="button"
            class="h-8 rounded-md border border-danger px-3 text-sm font-medium text-danger hover:bg-danger-subtle disabled:opacity-50"
            :class="isDock ? 'min-w-0 flex-1 truncate' : ''"
            :disabled="workflowLoading || workflowActionLoading || !canReturnToPrevNode"
            @click="toggleReturnDialog">
            驳回…
          </button>
          <button v-if="!isFilteringByTask || !isDock" type="button"
            class="h-8 rounded-md border border-input px-3 text-sm hover:bg-muted"
            :class="isDock ? 'min-w-0 flex-1 truncate' : ''"
            @click="filterModelByTask">
            <Filter class="mr-1 inline h-3 w-3" />只显示任务构件
          </button>
          <button v-if="isFilteringByTask" type="button"
            class="h-8 rounded-md border border-input px-3 text-sm hover:bg-muted"
            :class="isDock ? 'min-w-0 flex-1 truncate' : ''"
            @click="clearModelFilter">
            显示全部
          </button>
          <div v-if="workflowError" class="w-full text-xs text-danger">{{ workflowError }}</div>
        </template>
      </div>
    </div>

    <!-- 嵌入模式落点 -->
    <div v-else-if="embedLandingState?.target === 'reviewer'"
      data-testid="reviewer-landing-workspace"
      class="rounded-md border border-brand bg-brand-subtle p-3 text-brand">
      <div class="flex items-center justify-between gap-2">
        <div>
          <div class="text-sm font-semibold" data-testid="reviewer-landing-cta">自动进入校审/待处理工作区</div>
          <div class="mt-1 text-xs text-brand">
            {{ reviewerEmbedEmptyStateDesc }}
          </div>
        </div>
        <div v-if="embedLandingState.formId"
          data-testid="reviewer-lineage-form-id"
          class="rounded-full bg-white px-3 py-1 text-xs text-brand">
          单据编号：{{ embedLandingState.formId }}
        </div>
      </div>
      <div class="mt-3 rounded-lg bg-white/70 px-3 py-2 text-sm text-brand">
        {{ reviewerEmbedEmptyStateTitle }}
      </div>
    </div>

    <!-- ═══════ B. 任务详情 (可折叠) ═══════ -->
    <div v-if="currentTask" class="shrink-0 rounded-lg border border-slate-200 bg-slate-50"
      data-testid="review-workbench-context-zone">
      <button type="button"
        class="flex w-full items-center justify-between px-4 py-2.5 text-left text-sm font-semibold text-slate-700 hover:bg-slate-100 rounded-lg"
        @click="expandedTaskDetails = !expandedTaskDetails">
        <div class="flex min-w-0 items-center gap-2">
          <ClipboardCheck class="h-4 w-4 shrink-0 text-primary" />
          <span class="shrink-0">任务详情</span>
          <!-- dock 档没地方放两枚胶囊，压成一行灰字；模型名进 title -->
          <span v-if="isDock"
            class="min-w-0 truncate text-[11px] font-normal text-slate-500"
            :title="`${taskContext?.modelName || '-'} · ${currentTaskFormId}`">
            {{ taskContext?.componentCount || 0 }} 构件 ·
            <span :class="currentTaskHasFormalFormId ? 'text-brand' : 'text-warning'">{{ currentTaskFormId }}</span>
          </span>
          <template v-else>
            <span class="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] text-slate-500">
              {{ taskContext?.modelName || '-' }} · {{ taskContext?.componentCount || 0 }} 构件
            </span>
            <span class="rounded-full px-2 py-0.5 text-[11px]"
              :class="currentTaskHasFormalFormId ? 'bg-brand-subtle text-brand' : 'bg-warning-subtle text-warning'">
              {{ currentTaskFormId }}
            </span>
          </template>
        </div>
        <ChevronDown class="h-4 w-4 shrink-0 transition-transform" :class="{ 'rotate-180': expandedTaskDetails }" />
      </button>
      <div v-show="expandedTaskDetails" class="border-t border-slate-200 p-4 space-y-4">
        <section>
          <div class="text-xs font-medium uppercase tracking-[0.16em] text-slate-400 mb-2">流程上下文</div>
          <div class="grid gap-2 sm:grid-cols-2">
            <div class="rounded-lg border border-slate-200 bg-white px-4 py-3">
              <div class="text-[11px] uppercase tracking-[0.14em] text-slate-400">编校审发起人</div>
              <div class="mt-1 text-sm font-semibold text-slate-900">{{ taskContext?.requesterName || '-' }}</div>
            </div>
            <div class="rounded-lg border border-slate-200 bg-white px-4 py-3">
              <div class="text-[11px] uppercase tracking-[0.14em] text-slate-400">校核人</div>
              <div class="mt-1 text-sm font-semibold text-slate-900">{{ taskContext?.checkerName || '-' }}</div>
            </div>
            <div class="rounded-lg border border-slate-200 bg-white px-4 py-3">
              <div class="text-[11px] uppercase tracking-[0.14em] text-slate-400">审核人</div>
              <div class="mt-1 text-sm font-semibold text-slate-900">{{ taskContext?.approverName || '-' }}</div>
            </div>
            <div class="rounded-lg border border-slate-200 bg-white px-4 py-3">
              <div class="text-[11px] uppercase tracking-[0.14em] text-slate-400">当前节点</div>
              <div class="mt-1 text-sm font-semibold text-slate-900">{{ currentTaskNodeLabel }}</div>
            </div>
          </div>
        </section>

        <!-- 模型清单 -->
        <section>
          <div class="text-xs font-medium uppercase tracking-[0.16em] text-slate-400 mb-2">模型清单</div>
          <div class="rounded-lg border border-slate-200 bg-white px-4 py-3">
            <div class="text-sm font-semibold text-slate-900">{{ taskContext?.modelName || '-' }}</div>
            <div class="mt-1 text-xs text-slate-500">共 {{ taskContext?.componentCount || 0 }} 个构件</div>
          </div>
          <div v-if="currentTask.components && currentTask.components.length > 0"
            class="mt-2 max-h-48 space-y-1.5 overflow-y-auto">
            <div v-for="comp in currentTask.components" :key="comp.id"
              class="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 transition-colors"
              :class="isTaskComponentSelected(comp.refNo)
                ? 'border-primary/40 bg-primary/5'
                : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'"
              @click="void handleTaskComponentSelect(comp.refNo)">
              <Box class="h-4 w-4 shrink-0 text-slate-400" />
              <div class="min-w-0 flex-1">
                <div class="truncate text-sm font-medium text-slate-800">{{ comp.name }}</div>
                <div class="text-xs text-slate-400">{{ comp.refNo }}{{ comp.type ? ` · ${comp.type}` : '' }}</div>
              </div>
            </div>
          </div>
        </section>

        <!-- 关联文件（统一走 AssociatedFilesList，只读） -->
        <AssociatedFilesList :attachments="currentTask.attachments ?? []"
          title="关联文件"
          description=""
          empty-text="暂无关联文件"
          :previewable="true"
          @preview="previewAttachment" />
      </div>
    </div>

    <!-- ═══════ C. 录入工具条：起手工具 + 计数 + 任务级确认压成表格上方一行 ═══════ -->
    <div class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-border bg-background px-3 py-2"
      data-testid="review-entry-toolbar">
      <!-- 第一组：起手工具 + 待确认计数。normal 档与第二组同占一行；dock 档独占第一行 -->
      <div class="flex min-w-0 items-center gap-3" :class="isDock ? 'w-full' : ''">
        <!-- 工具按钮：只负责在模型上起一条批注 / 测量，内容录入回表格行内完成 -->
        <div v-if="canCreateReviewEvidence"
          class="flex flex-wrap items-center gap-1.5"
          data-guide="review-panel-tools"
          data-testid="reviewer-direct-launch-annotation-zone">
          <button v-for="action in reviewerDirectLaunchActions"
            :key="action.id"
            type="button"
            class="h-7 rounded-md border px-2.5 text-xs font-medium"
            :class="toolStore.toolMode.value === action.mode
              ? 'border-primary bg-primary/10 text-primary'
              : 'border-input bg-background text-slate-700 hover:bg-muted'"
            :data-testid="`reviewer-direct-launch-${action.id}`"
            :aria-pressed="toolStore.toolMode.value === action.mode"
            :aria-label="action.label"
            :title="toolStore.toolMode.value === action.mode ? `${action.label}（已启用，点击退出）` : action.label"
            @click="action.onClick">
            {{ isDock ? action.shortLabel : action.label }}
          </button>
          <div class="relative" data-testid="reviewer-direct-launch-measurement-zone">
            <button type="button"
              class="h-7 rounded-md border border-input bg-background px-2.5 text-xs font-medium text-slate-700 hover:bg-muted"
              title="创建测量"
              @click="showMeasurementMenu = !showMeasurementMenu">
              <Plus class="mr-0.5 inline h-3 w-3" />测量
            </button>
            <div v-if="showMeasurementMenu"
              class="absolute left-0 top-full z-10 mt-1 rounded-md border border-border bg-background p-1 shadow-md">
              <button v-for="action in reviewerMeasurementActions"
                :key="action.id"
                type="button"
                class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted"
                :data-testid="`reviewer-direct-launch-${action.id}`"
                @click="action.onClick">
                {{ action.label }}
              </button>
            </div>
          </div>
        </div>

        <!-- 待确认数据计数：dock 档只留图标 + 数字，靠右 -->
        <div class="flex shrink-0 items-center gap-3 text-xs text-slate-600" :class="isDock ? 'ml-auto' : ''">
          <span class="inline-flex items-center gap-1" title="待确认批注">
            <MessageSquare class="h-3.5 w-3.5 text-brand" /><span v-if="!isDock">批注</span> <strong>{{ pendingAnnotationCount }}</strong>
          </span>
          <span class="inline-flex items-center gap-1" title="待确认测量">
            <Ruler class="h-3.5 w-3.5 text-success" /><span v-if="!isDock">测量</span> <strong>{{ pendingMeasurementCount }}</strong>
          </span>
        </div>
      </div>

      <!-- 第二组：任务级确认（备注 · 确认 · 校审开关）。dock 档独占第二行，备注框吃掉剩余宽度 -->
      <div class="flex items-center gap-1.5" :class="isDock ? 'w-full justify-end' : 'ml-auto flex-wrap'">
        <template v-if="hasPendingData && canCreateReviewEvidence">
          <input v-model="confirmNote"
            class="h-7 rounded-md border border-input bg-background px-2 text-xs"
            :class="isDock ? 'min-w-0 flex-1' : 'w-44'"
            placeholder="备注（可选）" />
          <button type="button"
            data-command="review.confirm"
            class="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-primary px-3 text-xs text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            :disabled="!hasUnsavedPendingData || confirmSaving || Boolean(confirmRestoreBlockReason)"
            :title="confirmRestoreBlockReason ?? undefined"
            @click="confirmCurrentData">
            <CheckCircle class="h-3.5 w-3.5" />
            {{ confirmSaving ? '保存中...' : hasUnsavedPendingData ? '确认当前数据' : '已保存' }}
          </button>
        </template>
        <button v-if="canCreateReviewEvidence" type="button"
          class="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs"
          :class="
            reviewStore.reviewMode.value
              ? 'bg-primary text-primary-foreground'
              : 'border border-input bg-background hover:bg-muted'
          "
          :aria-pressed="reviewStore.reviewMode.value"
          :title="reviewStore.reviewMode.value ? '校审已启用，点击关闭' : '校审已关闭，点击启用'"
          data-testid="review-mode-toggle"
          @click="reviewStore.toggleReviewMode()">
          <span class="relative inline-flex h-3 w-5 shrink-0 items-center rounded-full transition-colors"
            :class="reviewStore.reviewMode.value ? 'bg-success' : 'bg-slate-300'">
            <span class="absolute h-2 w-2 rounded-full bg-white transition-transform"
              :class="reviewStore.reviewMode.value ? 'translate-x-2.5' : 'translate-x-0.5'" />
          </span>
          {{ isDock ? '校审' : `校审${reviewStore.reviewMode.value ? '已启用' : '已关闭'}` }}
        </button>
        <span v-else
          class="rounded-full border border-brand bg-brand-subtle px-2.5 py-1 text-xs font-medium text-brand">
          仅处理已有批注
        </span>
      </div>

      <div v-if="isExternalSjFormFocused"
        class="w-full rounded-lg border border-brand bg-brand-subtle px-3 py-1.5 text-xs leading-5 text-brand"
        data-testid="external-sj-existing-annotations-only">
        外部流程 SJ 入口仅支持查看和处理当前单据已有批注，不能新增批注或测量证据。
      </div>
      <div v-if="hasPendingData && canCreateReviewEvidence && !hasUnsavedPendingData && !confirmError && !hasUnsavedChanges"
        class="w-full text-xs text-muted-foreground">
        当前批注/测量已保存，新增或修改后可再次确认
      </div>
      <div v-if="restoreError" role="alert" class="w-full text-xs text-danger">
        {{ restoreError }}
        <button type="button" class="ml-2 underline" :disabled="confirmedRecordsRestorer.restoring.value" @click="restoreConfirmedRecordsIntoScene(true)">重试回放</button>
      </div>
      <ReviewModelVersionSelector :groups="confirmedRecordsRestorer.modelVersionGroups.value"
        :selected-key="confirmedRecordsRestorer.activeModelGroup.value?.key ?? null"
        @select="confirmedRecordsRestorer.selectModelVersionGroup" />
      <ReviewClearanceConflictNotice :conflict="reviewStore.clearanceSnapshotConflict?.value"
        :kept-local="reviewStore.clearanceSnapshotKeptLocal?.value"
        :backup="reviewStore.clearanceSnapshotBackup?.value" :busy="confirmedRecordsRestorer.restoring.value"
        @resolve="clearanceConflictActions.resolve" @undo="clearanceConflictActions.undo" @recompare="clearanceConflictActions.recompare" />
      <div v-if="confirmError" class="w-full text-xs text-danger">{{ confirmError }}</div>

      <!-- U0 三行状态：本机草稿 / 云端草稿（U3 前不显示）/ 已确认到修订 N（方案 §3.6，d-565 #4） -->
      <AnnotationDraftStatusBar v-if="canCreateReviewEvidence && (currentTask || isExternalFormFocused)"
        class="w-full"
        :status="draftSession.status.value"
        :draft-count="pendingAnnotationCount"
        :has-unconfirmed-changes="hasUnsavedChanges"
        :confirmed-record-count="currentTaskConfirmedRecords.length"
        :last-confirmed-at="lastConfirmedAt"
        :local-write-error="draftSession.state.value.localWriteError" />
    </div>

    <!-- ═══════ C2. 页面主体：批注表格，编辑就在行内展开成处理卡 ═══════ -->
    <div v-if="currentTask || isExternalFormFocused"
      class="flex min-h-[480px] flex-1 flex-col"
      data-guide="annotation-list-zone"
      data-testid="reviewer-annotation-sheet-container">
      <UnattributedDraftNotice />
      <p v-if="unboundDraftCount > 0"
        class="px-3 py-1 text-xs text-muted-foreground"
        data-testid="unbound-draft-notice">
        {{ unboundDraftCount }} 条草稿未绑定本单据，不计入确认
      </p>
      <AnnotationSheetWorkspace class="min-h-0 flex-1"
        :items="scopedReviewerItems"
        :density="props.density"
        :current-annotation-id="expandedAnnotationId"
        :current-annotation-type="expandedAnnotationType"
        :current-user-role="userStore.currentUser.value?.role ?? null"
        :form-id="activeReviewFormId"
        :task-id="currentTask?.id ?? null"
        :task-key="currentTask?.id ?? activeReviewFormId"
        :subtitle="currentTask?.title ?? null"
        :measurements="toolStore.measurements.value"
        :xeokit-measurements="[
          ...toolStore.xeokitDistanceMeasurements.value,
          ...toolStore.xeokitAngleMeasurements.value,
        ]"
        :can-edit-item="canEditWorkspaceItem"
        :resolve-action-task-id="resolveAnnotationActionTaskId"
        :saving-severity-keys="savingSeverityKeys"
        :saving-title-keys="savingTitleKeys"
        empty-title="当前任务下还没有可浏览的批注"
        empty-description="批注创建后会自动出现在这里。"
        @select-annotation="handleTableSelectAnnotation"
        @locate-annotation="(item) => void locateWorkspaceAnnotation(item)"
        @locate-elements="(payload) => void locateWorkspaceElements(payload)"
        @pick-elements="pickWorkspaceElements"
        @start-measurement="startWorkspaceMeasurement"
        @locate-measurement="locateWorkspaceMeasurement"
        @copy-feedback="handleTableCopyFeedback"
        @update-severity="(payload) => void handleWorkspaceSeverityUpdate(payload)"
        @update-title="(payload) => void handleWorkspaceTitleUpdate(payload)"
        @queue-completed="handleAnnotationQueueCompleted" />
    </div>

    <!-- 弹窗组件 -->
    <WorkflowSubmitDialog v-if="!isPassiveWorkflow"
      :visible="showSubmitDialog"
      :current-node="currentNode"
      :target-node="submitTargetNode"
      :loading="workflowActionLoading"
      @update:visible="(visible) => { if (!visible) closeSubmitDialog(); }"
      @confirm="(comment) => { submitComment = comment ?? ''; void handleSubmitToNextNode(); }" />

    <WorkflowReturnDialog v-if="!isPassiveWorkflow"
      :visible="showReturnDialog"
      :current-node="currentNode"
      :loading="workflowActionLoading"
      @update:visible="(visible) => { if (!visible) closeReturnDialog(); }"
      @confirm="(targetNode, reason) => { returnTargetNode = targetNode; returnReason = reason; void handleReturnToNode(); }" />

    <!-- ═══════ D. 审核档案：默认收起的辅助区，不再分 Tab ═══════ -->
    <div class="shrink-0 rounded-lg border border-slate-200 bg-white"
      data-testid="review-archive-zone">
      <button type="button"
        class="flex w-full items-center justify-between rounded-lg px-4 py-2.5 text-left text-sm font-semibold text-slate-700 hover:bg-slate-50"
        data-testid="review-archive-toggle"
        @click="expandedReviewArchive = !expandedReviewArchive">
        <span class="flex flex-wrap items-center gap-2">
          <span>审核档案</span>
          <span class="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-normal text-slate-500">
            审核记录 {{ confirmedRecordListCount }} · 历史流转 {{ workflowHistoryCount }} · {{ isDock ? '附件' : '附件材料' }}
          </span>
        </span>
        <ChevronDown class="h-4 w-4 shrink-0 transition-transform" :class="{ 'rotate-180': expandedReviewArchive }" />
      </button>

      <!-- 审核记录 -->
      <div v-show="expandedReviewArchive" class="border-t border-slate-200 p-4"
        data-testid="review-workbench-confirmed-records-zone">
        <div class="mb-2 text-xs font-semibold uppercase tracking-[0.14em] text-slate-400">审核记录</div>
        <div v-if="confirmedRecordListCount === 0" class="py-4 text-center text-sm text-muted-foreground">暂无确认记录</div>
        <div v-else class="flex max-h-72 flex-col gap-2 overflow-y-auto">
          <div v-for="record in reviewStore.sortedConfirmedRecords.value"
            :key="record.id"
            class="rounded-xl border border-slate-200 bg-slate-50/80 p-3 shadow-sm">
            <div class="flex items-start justify-between gap-3">
              <div class="space-y-1">
                <div class="text-xs font-medium uppercase tracking-[0.16em] text-slate-400">确认时间</div>
                <span class="block text-sm font-semibold text-slate-900">{{ formatDateTime(record.confirmedAt) }}</span>
              </div>
              <button type="button" class="rounded p-1 text-destructive hover:bg-muted" title="删除"
                @click="reviewStore.removeConfirmedRecord(record.id)">
                <Trash2 class="h-3.5 w-3.5" />
              </button>
            </div>
            <div class="mt-3 grid gap-2 text-xs sm:grid-cols-3">
              <div class="rounded-lg border border-slate-200 bg-white px-3 py-2.5">
                <div class="text-[11px] uppercase tracking-[0.14em] text-slate-400">批注</div>
                <div class="mt-1 text-base font-semibold text-slate-900">{{ getConfirmedAnnotationCount(record) }}</div>
              </div>
              <div class="rounded-lg border border-slate-200 bg-white px-3 py-2.5">
                <div class="text-[11px] uppercase tracking-[0.14em] text-slate-400">测量</div>
                <div class="mt-1 text-base font-semibold text-slate-900">{{ getConfirmedMeasurementCount(record) }}</div>
              </div>
              <div class="rounded-lg border border-slate-200 bg-white px-3 py-2.5">
                <div class="text-[11px] uppercase tracking-[0.14em] text-slate-400">备注</div>
                <div class="mt-1 break-words text-sm font-medium text-slate-900">{{ getConfirmedRecordNote(record) }}</div>
              </div>
            </div>
            <div v-if="record.measurements.length > 0"
              class="mt-3 space-y-1.5"
              data-testid="review-workbench-confirmed-measurements">
              <div v-for="measurement in record.measurements"
                :key="measurement.id"
                class="rounded-lg border border-slate-200 bg-white px-3 py-2">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="rounded-full bg-success-subtle px-2 py-0.5 text-[11px] font-medium text-success">
                    {{ formatMeasurementKindLabel(measurement.kind) }}
                  </span>
                  <span class="text-[11px] text-slate-400">{{ measurement.id }}</span>
                </div>
                <div class="mt-1 break-words text-xs text-slate-700"
                  :title="getConfirmedMeasurementSummary(record, measurement)">
                  {{ getConfirmedMeasurementSummary(record, measurement) }}
                </div>
              </div>
            </div>
            <!-- 严重度分布：只渲染有批注的记录 -->
            <div v-if="getConfirmedAnnotationCount(record) > 0"
              data-testid="confirmed-record-severity-breakdown"
              class="mt-2 flex flex-wrap items-center gap-1.5">
              <span class="text-[10px] uppercase tracking-[0.14em] text-slate-400">严重度</span>
              <template v-for="bucket in CONFIRMED_SEVERITY_ORDER" :key="bucket">
                <span v-if="getConfirmedSeverityBreakdown(record)[bucket] > 0"
                  class="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px]"
                  :class="bucket === 'unset' ? 'border-border text-muted-foreground' : getAnnotationSeverityDisplay(bucket as AnnotationSeverity).color"
                  :title="bucket === 'unset' ? '未设置' : getAnnotationSeverityDisplay(bucket as AnnotationSeverity).label">
                  {{ bucket === 'unset' ? '未设置' : getAnnotationSeverityDisplay(bucket as AnnotationSeverity).label }}
                  <span class="font-semibold">{{ getConfirmedSeverityBreakdown(record)[bucket] }}</span>
                </span>
              </template>
            </div>
          </div>
        </div>
        <!-- 统计 + 操作 -->
        <div class="mt-3 flex items-center justify-between border-t border-slate-100 pt-3">
          <div class="flex items-center gap-3 text-xs text-slate-500">
            <span>{{ reviewStore.confirmedRecordCount.value }} 批次</span>
            <span>批注 {{ reviewStore.totalConfirmedAnnotations.value }}</span>
            <span>测量 {{ reviewStore.totalConfirmedMeasurements.value }}</span>
          </div>
          <div class="flex gap-1.5">
            <button type="button"
              class="h-7 rounded-md border border-input bg-background px-2.5 text-xs hover:bg-muted disabled:opacity-50"
              :disabled="reviewStore.confirmedRecordCount.value === 0"
              @click="exportData">
              <Download class="mr-0.5 inline h-3 w-3" />导出
            </button>
            <button type="button"
              class="h-7 rounded-md border border-input bg-background px-2.5 text-xs text-destructive hover:bg-muted disabled:opacity-50"
              :disabled="reviewStore.confirmedRecordCount.value === 0"
              @click="handleClearConfirmedRecords()">
              <Trash2 class="mr-0.5 inline h-3 w-3" />清空
            </button>
          </div>
        </div>
      </div>

      <!-- 历史流转 -->
      <div v-show="expandedReviewArchive" class="border-t border-slate-200 p-4"
        data-testid="review-workbench-workflow-history-zone">
        <div class="mb-2 text-xs font-semibold uppercase tracking-[0.14em] text-slate-400">历史流转</div>
        <div v-if="workflowLoading" class="py-4 text-center text-sm text-muted-foreground">正在加载工作流...</div>
        <div v-else-if="workflowError" class="py-4 text-center text-sm text-danger">{{ workflowError }}</div>
        <div v-else-if="!workflow || workflow.history.length === 0" class="py-4 text-center text-sm text-muted-foreground">暂无历史记录</div>
        <div v-else class="flex max-h-72 flex-col gap-2 overflow-y-auto">
          <div v-for="(step, idx) in workflow.history"
            :key="`${step.operatorId}-${step.timestamp}-${idx}`"
            class="relative rounded-xl border border-slate-200 bg-slate-50/80 p-3 pl-8 text-xs before:absolute before:left-3 before:top-3 before:h-full before:w-px before:bg-slate-200 before:content-[''] first:before:top-6 last:before:h-6">
            <span class="absolute left-[7px] top-4 h-3 w-3 rounded-full border-2 border-white bg-primary shadow-sm" />
            <div class="flex items-start justify-between gap-3">
              <div>
                <div class="font-medium text-foreground">{{ getWorkflowNodeLabel(step) }}</div>
                <div class="mt-1 text-muted-foreground">动作：{{ getWorkflowActionLabel(step.action) }}</div>
              </div>
              <span class="text-right text-muted-foreground">{{ formatDateTime(step.timestamp) }}</span>
            </div>
            <div class="mt-1 text-muted-foreground">操作人: {{ step.operatorName || step.operatorId || '-' }}</div>
            <div class="mt-1 text-muted-foreground">备注: {{ step.comment?.trim() || '-' }}</div>
          </div>
        </div>
      </div>

      <!-- 附件材料 -->
      <div v-show="expandedReviewArchive" class="space-y-4 border-t border-slate-200 p-4">
        <div class="text-xs font-semibold uppercase tracking-[0.14em] text-slate-400">附件材料</div>

        <!-- 辅助校审数据 -->
        <section class="rounded-lg border border-slate-200 bg-slate-50 p-4"
          data-testid="review-workbench-aux-zone">
          <div class="mb-3 text-sm font-semibold text-slate-900">辅助校审数据</div>
          <ReviewAuxData />
        </section>

        <!-- 数据同步 -->
        <section class="rounded-lg border border-slate-200 bg-slate-50 p-4"
          data-testid="review-workbench-sync-zone">
          <div class="mb-3 text-sm font-semibold text-slate-900">数据同步（后端）</div>
          <ReviewDataSync />
        </section>

        <!-- 附件列表（统一走 AssociatedFilesList；固定展示总数与空状态） -->
        <section v-if="currentTask"
          class="rounded-lg border border-slate-200 bg-slate-50 p-4"
          data-testid="review-workbench-attachments-zone">
          <AssociatedFilesList :attachments="currentTask.attachments ?? []"
            title="附件材料"
            description=""
            empty-text="暂无附件材料"
            :previewable="true"
            :editable="canEditTaskAttachments"
            @preview="previewAttachment"
            @delete="handleDeleteAttachment" />

          <!-- 补充附件：仅任务发起人在设计（sj）节点可见 -->
          <div v-if="canEditTaskAttachments"
            class="mt-3"
            data-testid="review-attachment-supplement-zone">
            <div class="mb-2 text-sm font-semibold text-slate-900">补充附件</div>
            <FileUploadSection v-model="supplementFiles"
              :max-files="10"
              :max-size="50"
              :task-id="currentTask.id"
              :form-id="currentTask.formId || null"
              :auto-upload="true"
              :previewable="true"
              accept-types=".pdf,.dwg,.dxf,.xlsx,.xls,.csv,.doc,.docx,.png,.jpg,.jpeg"
              @preview="previewUploadedSupplement"
              @upload-complete="handleSupplementUploadComplete"
              @upload-cancel="handleSupplementUploadCancel" />
          </div>
          <p v-else class="mt-3 text-xs text-slate-400">
            当前节点只读：仅任务发起人在设计（sj）节点可补传或删除附件。
          </p>
        </section>
      </div>
    </div>
  </div>
</template>
