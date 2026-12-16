<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';

import { Clock, FileText, HelpCircle, PlayCircle, RefreshCw, User, XCircle } from 'lucide-vue-next';

import AssociatedFilesList from './AssociatedFilesList.vue';
import { refreshReviewerTasksSafely, startReviewerTask } from './reviewerTaskListActions';
import {
  buildReviewConfirmSnapshotPayload,
  buildReviewConfirmSnapshotPayloadFromRecords,
  buildSubmitBlockingReviewConfirmPayload,
  canReturnAtCurrentNode,
  getSubmitActionLabel,
  hasSubmitBlockingReviewConfirmPayloadData,
  runReviewSubmitPreflight,
  submitTaskToNextNodeSafely,
} from './reviewPanelActions';
import { resolvePassiveWorkflowMode } from './workflowMode';
import WorkflowReturnDialog from './WorkflowReturnDialog.vue';

import { reviewAnnotationCheck, reviewTaskGetById } from '@/api/reviewApi';
import { useNavigationStatePersistence } from '@/composables/useNavigationStatePersistence';
import { useOnboardingGuide } from '@/composables/useOnboardingGuide';
import { openReviewAttachmentPreview } from '@/composables/useReviewAttachmentPreview';
import { useReviewStore } from '@/composables/useReviewStore';
import { useToolStore } from '@/composables/useToolStore';
import { useUserStore } from '@/composables/useUserStore';
import { emitCommand } from '@/ribbon/commandBus';
import { emitToast } from '@/ribbon/toastBus';
import { UserRole, type ReviewAttachment, type ReviewTask } from '@/types/auth';
import {
  getPriorityDisplayName,
  getReviewerInboxPanelTitle,
  getSubmittedInboxLabelForReviewer,
  getTaskStatusDisplayName,
} from '@/types/auth';

const userStore = useUserStore();
const reviewStore = useReviewStore();
const toolStore = useToolStore();
const isPassiveWorkflow = computed(() => resolvePassiveWorkflowMode());
const onboarding = useOnboardingGuide();
const navigationState = useNavigationStatePersistence('plant3d-web-nav-state-reviewer-tasks-v1');

const searchTerm = ref('');
const statusFilter = ref<string>('all');
const priorityFilter = ref<string>('all');
const isLoading = ref(false);
const selectedTask = ref<ReviewTask | null>(null);
const selectedTaskLoading = ref(false);
const selectedTaskError = ref<string | null>(null);
const taskActionLoading = ref(false);
const submitComment = ref('');
const submitDialogVisible = ref(false);
const scrollContainer = ref<HTMLElement | null>(null);

navigationState.bindRef('searchTerm', searchTerm, '');
navigationState.bindRef('statusFilter', statusFilter, 'all');
navigationState.bindRef('priorityFilter', priorityFilter, 'all');

const tasks = computed(() => userStore.pendingReviewTasks.value);
const inboxPanelTitle = computed(() => getReviewerInboxPanelTitle(userStore.currentUser.value?.role));
const submittedInboxLabel = computed(() => getSubmittedInboxLabelForReviewer(userStore.currentUser.value?.role));
function previewTaskAttachment(attachment: ReviewAttachment): void {
  const taskId = selectedTask.value?.id?.trim();
  if (!taskId || !openReviewAttachmentPreview(taskId, attachment)) {
    emitToast({ message: '附件地址无效，无法预览', level: 'warning' });
  }
}

const reviewStageLabel = computed(() => {
  const r = userStore.currentUser.value?.role;
  if (r === UserRole.PROOFREADER) return '校对';
  if (r === UserRole.REVIEWER) return '审核';
  if (r === UserRole.MANAGER) return '批准';
  return '校审';
});

const filteredTasks = computed(() => {
  let result = [...tasks.value];

  if (searchTerm.value.trim()) {
    const term = searchTerm.value.toLowerCase();
    result = result.filter(
      (t) =>
        requesterDisplayName(t).toLowerCase().includes(term) ||
        t.title.toLowerCase().includes(term) ||
        t.description.toLowerCase().includes(term) ||
        t.modelName.toLowerCase().includes(term)
    );
  }

  if (statusFilter.value !== 'all') {
    result = result.filter((t) => t.status === statusFilter.value);
  }

  if (priorityFilter.value !== 'all') {
    result = result.filter((t) => t.priority === priorityFilter.value);
  }

  return result;
});

const currentUser = computed(() => userStore.currentUser.value);
const hasFilters = computed(() => searchTerm.value || statusFilter.value !== 'all' || priorityFilter.value !== 'all');
const activeWorkbenchTask = computed(() => reviewStore.currentTask.value);
const selectedTaskConfirmedRecords = computed(() => {
  const selectedTaskId = selectedTask.value?.id;
  if (!selectedTaskId || activeWorkbenchTask.value?.id !== selectedTaskId) return [];
  return reviewStore.sortedConfirmedRecords.value.filter((record) => record.taskId === selectedTaskId);
});
const selectedTaskDraftConfirmPayload = computed(() => buildReviewConfirmSnapshotPayload({
  annotations: [...toolStore.annotations.value],
  cloudAnnotations: [...toolStore.cloudAnnotations.value],
  rectAnnotations: [...toolStore.rectAnnotations.value],
  obbAnnotations: [...toolStore.obbAnnotations.value],
  measurements: [...toolStore.measurements.value],
  unifiedMeasurements: [...(toolStore.unifiedMeasurements?.value ?? [])],
  legacyMeasurements: [...(toolStore.legacyMeasurements?.value ?? [])],
  xeokitDistanceMeasurements: [...toolStore.xeokitDistanceMeasurements.value],
  xeokitAngleMeasurements: [...toolStore.xeokitAngleMeasurements.value],
  xeokitElevationPointMeasurements: [...(toolStore.xeokitElevationPointMeasurements?.value ?? [])],
  xeokitElevationDeltaMeasurements: [...(toolStore.xeokitElevationDeltaMeasurements?.value ?? [])],
  ...(reviewStore.getBoundDimensionConfirmPayload?.() ?? {}),
}));
const selectedTaskConfirmedSnapshotPayload = computed(() => (
  buildReviewConfirmSnapshotPayloadFromRecords(selectedTaskConfirmedRecords.value)
));
const selectedTaskSubmitBlockingPayload = computed(() => (
  buildSubmitBlockingReviewConfirmPayload(
    selectedTaskDraftConfirmPayload.value,
    selectedTaskConfirmedSnapshotPayload.value
  )
));
const selectedTaskHasUnsavedBlockingData = computed(() => {
  const selectedTaskId = selectedTask.value?.id;
  if (!selectedTaskId || activeWorkbenchTask.value?.id !== selectedTaskId) return false;
  return hasSubmitBlockingReviewConfirmPayloadData(selectedTaskSubmitBlockingPayload.value);
});

async function refreshTasks() {
  await refreshReviewerTasksSafely({
    loadReviewTasks: userStore.loadReviewTasks,
    setLoading: (loading) => {
      isLoading.value = loading;
    },
  });
}

function clearFilters() {
  searchTerm.value = '';
  statusFilter.value = 'all';
  priorityFilter.value = 'all';
}

function persistScrollPosition() {
  navigationState.saveValue('scrollTop', scrollContainer.value?.scrollTop ?? 0);
}

function restoreScrollPosition() {
  nextTick(() => {
    if (!scrollContainer.value) return;
    scrollContainer.value.scrollTop = navigationState.getValue('scrollTop', 0);
  });
}

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString('zh-CN');
}

function formatRelativeSubmitTime(timestamp: number): string {
  const now = new Date();
  const date = new Date(timestamp);
  const sameYear = now.getFullYear() === date.getFullYear();
  const diffDays = Math.floor((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / 86400000);
  const timeText = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });

  if (diffDays === 0) return `今天 ${timeText}`;
  if (diffDays === 1) return `昨天 ${timeText}`;
  return sameYear
    ? `${date.getMonth() + 1}-${date.getDate()} ${timeText}`
    : `${formatDate(timestamp)} ${timeText}`;
}

function getStatusPresentation(task: ReviewTask) {
  const status = getTaskStatusDisplayName(task.status);
  if (task.status === 'submitted') {
    return {
      label: submittedInboxLabel.value,
      textClass: 'text-warning',
      dotClass: 'bg-warning',
    };
  }
  if (task.status === 'in_review') {
    return {
      label: status.label,
      textClass: 'text-brand',
      dotClass: 'bg-brand',
    };
  }

  return {
    label: status.label,
    textClass: 'text-gray-600',
    dotClass: 'bg-gray-400',
  };
}

function getPriorityBadgeClass(task: ReviewTask): string {
  if (task.priority === 'urgent') return 'bg-danger-subtle text-danger';
  if (task.priority === 'medium') return 'bg-brand-subtle text-brand';
  if (task.priority === 'low') return 'bg-gray-100 text-gray-600';
  return 'bg-warning-subtle text-warning';
}

function getTaskActionFeedback(task: ReviewTask) {
  if (task.status === 'approved') {
    return {
      label: '已通过',
      className: 'border border-success bg-success-subtle text-success',
    };
  }

  if (task.status === 'rejected') {
    return {
      label: '已驳回',
      className: 'border border-danger bg-danger-subtle text-danger',
    };
  }

  return null;
}

async function handleStartReview(task: ReviewTask) {
  await startReviewerTask({
    task,
    setCurrentTask: reviewStore.setCurrentTask,
    emitCommand,
    loadReviewTasks: userStore.loadReviewTasks,
    getTasksSnapshot: () => userStore.pendingReviewTasks.value,
    onTaskSelected: (currentTask) => {
      selectedTask.value = currentTask;
    },
    skipStatusMutation: isPassiveWorkflow.value,
  });
}

async function handleApprove(task: ReviewTask) {
  selectedTaskError.value = null;
  const submitted = await submitTaskToNextNodeSafely({
    canSubmit: true,
    taskId: task.id,
    currentNode: task.currentNode,
    submitComment,
    showSubmitDialog: submitDialogVisible,
    workflowActionLoading: taskActionLoading,
    workflowError: selectedTaskError,
    beforeSubmit: () => runReviewSubmitPreflight({
      hasUnsavedBlockingData: selectedTaskHasUnsavedBlockingData.value,
      taskId: task.id,
      currentNode: task.currentNode,
      checkAnnotations: () => reviewAnnotationCheck({
        taskId: task.id,
        formId: task.formId || undefined,
        currentNode: task.currentNode,
        intent: 'submit_next',
        includedTypes: ['text', 'cloud', 'rect', 'obb'],
      }),
    }),
    submitTaskToNextNode: userStore.submitTaskToNextNode,
    refreshCurrentTask: async () => {
      await userStore.loadReviewTasks();
    },
    loadWorkflow: async () => {},
    emitToast,
  });

  if (!submitted) return;

  selectedTask.value = null;
}

const showReturnDialog = ref(false);

function openReturnDialog() {
  if (!selectedTask.value || !canReturnAtCurrentNode(selectedTask.value.currentNode)) return;
  showReturnDialog.value = true;
}

async function handleReturnConfirm(targetNode: import('@/types/auth').WorkflowNode, reason: string) {
  if (!selectedTask.value) return;
  selectedTaskError.value = null;
  taskActionLoading.value = true;
  try {
    await userStore.returnTaskToNode(selectedTask.value.id, targetNode, reason);
    await userStore.loadReviewTasks();
    emitToast({ message: '已确认驳回流转' });
    selectedTask.value = null;
    showReturnDialog.value = false;
  } catch (error) {
    selectedTaskError.value = error instanceof Error ? error.message : '驳回流转失败';
  } finally {
    taskActionLoading.value = false;
  }
}

async function hydrateSelectedTask(task: ReviewTask): Promise<void> {
  const taskId = task.id?.trim();
  if (!taskId) return;

  selectedTaskLoading.value = true;
  try {
    const response = await reviewTaskGetById(taskId);
    if (!response.success || !response.task) {
      throw new Error(response.error_message || '加载任务详情失败');
    }
    if (selectedTask.value?.id === taskId) {
      selectedTask.value = response.task;
      selectedTaskError.value = null;
    }
  } catch (error) {
    if (selectedTask.value?.id === taskId) {
      selectedTaskError.value = error instanceof Error ? error.message : '加载任务详情失败';
    }
  } finally {
    if (selectedTask.value?.id === taskId) {
      selectedTaskLoading.value = false;
    }
  }
}

function handleViewTask(task: ReviewTask) {
  selectedTask.value = task;
  selectedTaskError.value = null;
  void hydrateSelectedTask(task);
}

function closeTaskDetail() {
  selectedTask.value = null;
  selectedTaskLoading.value = false;
  selectedTaskError.value = null;
  taskActionLoading.value = false;
  submitComment.value = '';
  showReturnDialog.value = false;
}

type DirectoryUser = { id?: string; username?: string; name?: string };

function directoryUsers(): DirectoryUser[] {
  const source = (userStore as { availableUsers?: { value?: DirectoryUser[] } | DirectoryUser[] }).availableUsers;
  if (Array.isArray(source)) return source;
  return source?.value ?? [];
}

function requesterDisplayName(task: ReviewTask): string {
  const name = task.requesterName?.trim() ?? '';
  const id = task.requesterId?.trim() ?? '';
  const matched = directoryUsers().find((user) => (
    (!!id && (user.id === id || user.username === id))
    || (!!name && (user.id === name || user.username === name))
  ));
  const looksLikeId = !name || name === id || name === matched?.id || name === matched?.username;
  if (matched?.name && looksLikeId) return matched.name;
  return name || matched?.name || id || '未知';
}

function showModelName(task: Pick<ReviewTask, 'modelName' | 'title'>): boolean {
  const model = task.modelName?.trim() ?? '';
  const title = task.title?.trim() ?? '';
  return model.length > 0 && model !== title;
}

function getStartActionLabel(task: ReviewTask): string {
  if (isPassiveWorkflow.value) return '打开校审';
  return task.status === 'in_review' ? '继续审核' : '开始审核';
}

function getApproveActionLabel(task: ReviewTask): string {
  return getSubmitActionLabel(task.currentNode);
}

onMounted(() => {
  void refreshTasks();
  restoreScrollPosition();
});
</script>

<template>
  <div ref="scrollContainer"
    class="inspection-pane h-full overflow-auto"
    data-panel="reviewerTasks"
    @scroll="persistScrollPosition">
    <header class="inspection-head">
      <h3>{{ inboxPanelTitle }}</h3>
      <span class="mr-auto text-xs text-muted-foreground">共 {{ filteredTasks.length }} 条</span>
      <button class="inspection-action" type="button" title="查看待办任务操作指南" aria-label="操作指南"
        @click="onboarding.startContextualGuide('reviewerTasks')">
        <HelpCircle class="h-4 w-4" />
      </button>
      <button type="button" class="inspection-action" title="刷新任务" aria-label="刷新任务" :disabled="isLoading" @click="refreshTasks">
        <RefreshCw :class="['h-3.5 w-3.5', isLoading && 'animate-spin']" />
        <span class="inspection-refresh-label">刷新</span>
      </button>
    </header>

    <div class="inspection-fields" role="group" aria-label="筛选待办任务">
      <span v-if="currentUser?.name" class="w-full text-xs text-muted-foreground">{{ reviewStageLabel }}人：{{ currentUser.name }}</span>
      <input v-model="searchTerm" type="search" aria-label="搜索任务名称或发起人" placeholder="任务名称或发起人" />
      <select v-model="statusFilter" aria-label="任务状态">
        <option value="all">全部状态</option>
        <option value="submitted">{{ submittedInboxLabel }}</option>
        <option value="in_review">审核中</option>
        <option value="approved">已通过</option>
        <option value="rejected">已驳回</option>
      </select>
      <select v-model="priorityFilter" aria-label="任务优先级">
        <option value="all">全部优先级</option>
        <option value="urgent">紧急</option>
        <option value="high">高</option>
        <option value="medium">中</option>
        <option value="low">低</option>
      </select>
      <button v-if="hasFilters"
        class="inspection-action"
        @click="clearFilters">
        清除筛选
      </button>
    </div>

    <!-- 任务列表 -->
    <div>
      <div v-if="isLoading" class="text-center py-8">
        <RefreshCw class="h-8 w-8 animate-spin mx-auto mb-2 text-gray-400" />
        <p class="text-sm text-gray-500">正在加载任务...</p>
      </div>

      <template v-else-if="filteredTasks.length > 0">
        <div v-for="task in filteredTasks"
          :key="task.id"
          class="inspection-row cursor-pointer"
          @click="handleViewTask(task)">
          <div class="space-y-1.5">
            <div class="flex items-start justify-between gap-2">
              <h4 class="min-w-0 text-sm font-semibold">
                <button type="button" class="text-left hover:underline" @click.stop="handleViewTask(task)">{{ task.title }}</button>
              </h4>
              <span :class="['inline-flex shrink-0 items-center rounded-sm px-1.5 py-0.5 text-xs font-medium', getPriorityBadgeClass(task)]">
                {{ getPriorityDisplayName(task.priority).label }}
              </span>
            </div>

            <div class="flex flex-wrap gap-x-2 gap-y-1 text-xs text-gray-500">
              <div class="flex items-center gap-1.5">
                <User class="h-3.5 w-3.5 text-gray-400" />
                <span>发起人: {{ requesterDisplayName(task) }} ({{ task.requesterId || 'sj' }})</span>
              </div>
              <div class="flex items-center gap-1.5">
                <Clock class="h-3.5 w-3.5 text-gray-400" />
                <span>{{ formatRelativeSubmitTime(task.createdAt) }}</span>
              </div>
              <div v-if="showModelName(task)" class="text-[11px] text-gray-400">
                <span>{{ task.modelName }}</span>
              </div>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex min-w-0 items-center gap-2">
                <span :class="['h-2 w-2 shrink-0 rounded-full', getStatusPresentation(task).dotClass]" />
                <span :class="['text-xs', getStatusPresentation(task).textClass]">
                  {{ getStatusPresentation(task).label }}
                </span>
              </div>

              <button v-if="task.status === 'submitted' || task.status === 'in_review'"
                type="button"
                class="inspection-action"
                @click.stop="handleStartReview(task)">
                <PlayCircle v-if="task.status === 'submitted'" class="h-3.5 w-3.5" />
                <span>{{ getStartActionLabel(task) }}</span>
              </button>
              <span v-else-if="getTaskActionFeedback(task) && getTaskActionFeedback(task)?.label !== getStatusPresentation(task).label"
                :class="['inline-flex shrink-0 items-center rounded-md px-3 py-1.5 text-[13px] font-medium', getTaskActionFeedback(task)?.className]">
                {{ getTaskActionFeedback(task)?.label }}
              </span>
            </div>
          </div>
        </div>
      </template>

      <div v-else class="inspection-empty">
        <p>{{ hasFilters ? '没有符合筛选条件的任务' : '暂无任务' }}</p>
        <button v-if="hasFilters"
          class="px-3 py-1.5 text-sm border rounded-sm hover:bg-gray-50"
          @click="clearFilters">
          清除筛选条件
        </button>
      </div>
    </div>

    <!-- 任务详情弹窗 -->
    <Teleport to="body">
      <div v-if="selectedTask"
        class="fixed inset-0 z-[1100] flex items-center justify-center bg-slate-900/30"
        @click.self="closeTaskDetail">
        <div class="inspection-pane mx-3 flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-sm border border-slate-300" role="dialog" aria-modal="true" aria-label="任务详情">
          <div class="px-3 py-2 border-b flex items-center justify-between">
            <h3 class="text-sm font-semibold">任务详情</h3>
            <button aria-label="关闭任务详情" class="inspection-action" @click="closeTaskDetail">
              <XCircle class="h-5 w-5 text-gray-500" />
            </button>
          </div>
          <div class="min-h-0 space-y-3 overflow-auto p-3">
            <div class="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
              <div>
                <label class="text-sm text-gray-500">任务名称</label>
                <p class="font-medium">{{ selectedTask.title }}</p>
              </div>
              <div v-if="showModelName(selectedTask)">
                <label class="text-sm text-gray-500">模型名称</label>
                <p class="font-medium">{{ selectedTask.modelName }}</p>
              </div>
              <div>
                <label class="text-sm text-gray-500">发起人</label>
                <p class="font-medium">{{ requesterDisplayName(selectedTask) }}</p>
              </div>
              <div>
                <label class="text-sm text-gray-500">编校审包编号</label>
                <p class="font-medium">{{ selectedTask.formId || '未绑定 formId' }}</p>
              </div>
              <div>
                <label class="text-sm text-gray-500">状态</label>
                <span :class="['ml-2 inline-flex items-center px-1 py-0.5 text-xs font-medium', getTaskStatusDisplayName(selectedTask.status).color]">
                  {{ getTaskStatusDisplayName(selectedTask.status).label }}
                </span>
              </div>
            </div>
            <div>
              <label class="text-sm text-gray-500">描述</label>
              <p class="text-gray-700">{{ selectedTask.description }}</p>
            </div>
            <div>
              <label class="text-sm text-gray-500">包含构件 ({{ selectedTask.components.length }})</label>
              <div class="mt-1 max-h-32 divide-y overflow-auto border-y">
                <div v-for="comp in selectedTask.components"
                  :key="comp.id"
                  class="flex items-center gap-2 px-1 py-1.5 text-sm">
                  <FileText class="h-4 w-4 text-brand" />
                  <span>{{ comp.name }}</span>
                  <span class="text-gray-500">({{ comp.refNo }})</span>
                </div>
              </div>
            </div>
            <div>
              <div v-if="selectedTaskLoading" class="mb-2 text-xs text-gray-400">同步详情中...</div>
              <AssociatedFilesList :attachments="selectedTask.attachments ?? []"
                title="附件材料"
                description=""
                empty-text="暂无附件"
                empty-hint=""
                :previewable="true"
                @preview="previewTaskAttachment" />
              <p v-if="selectedTaskError" class="mt-2 text-xs text-danger">{{ selectedTaskError }}</p>
            </div>
          </div>
          <div class="p-2 border-t flex flex-wrap justify-end gap-2">
            <p v-if="isPassiveWorkflow && (selectedTask.status === 'submitted' || selectedTask.status === 'in_review')"
              class="mr-auto self-center text-sm text-gray-500">
              流转请在 PMS 操作
            </p>
            <template v-else-if="selectedTask.status === 'submitted' || selectedTask.status === 'in_review'">
              <div class="flex gap-2">
                <button v-if="canReturnAtCurrentNode(selectedTask.currentNode)"
                  class="h-8 px-3 text-sm border border-danger text-danger rounded-sm hover:bg-danger-subtle"
                  :disabled="taskActionLoading"
                  @click="openReturnDialog">
                  驳回
                </button>
                <button class="h-8 px-3 text-sm bg-primary text-primary-foreground rounded-sm hover:bg-primary/90 disabled:opacity-50"
                  :disabled="taskActionLoading"
                  @click="handleApprove(selectedTask)">
                  {{ taskActionLoading ? '处理中...' : getApproveActionLabel(selectedTask) }}
                </button>
              </div>
            </template>
            <button class="h-8 px-3 text-sm border rounded-sm hover:bg-gray-50" @click="closeTaskDetail">
              关闭
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <WorkflowReturnDialog v-if="selectedTask && !isPassiveWorkflow"
      :visible="showReturnDialog"
      :current-node="selectedTask.currentNode ?? 'sj'"
      :loading="taskActionLoading"
      @update:visible="(v) => { showReturnDialog = v; }"
      @confirm="handleReturnConfirm" />
  </div>
</template>
