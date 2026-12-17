<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';

import { RefreshCw } from 'lucide-vue-next';

import AssociatedFilesList from './AssociatedFilesList.vue';
import {
  getCanonicalReturnedMetadata,
  getCanonicalReturnedTaskView,
  isCanonicalReturnedTask,
} from './reviewTaskFilters';
import { resolvePassiveWorkflowMode } from './workflowMode';

import type { ConfirmedRecord } from '@/composables/useReviewStore';
import type { ReviewAttachment, ReviewTask, WorkflowNode, WorkflowStep } from '@/types/auth';

import { reviewRecordGetByTaskId, reviewTaskGetWorkflow } from '@/api/reviewApi';
import Dialog from '@/components/ui/Dialog.vue';
import { openReviewAttachmentPreview } from '@/composables/useReviewAttachmentPreview';
import { useUnitSettingsStore } from '@/composables/useUnitSettingsStore';
import { useUserStore } from '@/composables/useUserStore';
import { emitToast } from '@/ribbon/toastBus';
import {
  WORKFLOW_NODE_NAMES,
  getPriorityDisplayName,
  getTaskStatusDisplayName,
} from '@/types/auth';
import {
  formatMeasurementKindLabel,
  formatSignedLengthMeters,
} from '@/utils/xeokitMeasurementFormat';

const props = defineProps<{
  task: ReviewTask;
}>();

const emit = defineEmits<{
  close: [];
}>();

const userStore = useUserStore();
const unitSettings = useUnitSettingsStore();

const isLoadingHistory = ref(false);
const workflowHistory = ref<WorkflowStep[]>([]);
const workflowError = ref<string | null>(null);
const isLoadingConfirmedRecords = ref(false);
const confirmedRecordsError = ref<string | null>(null);
const confirmedRecords = ref<ConfirmedRecord[]>([]);
const resubmitLoading = ref(false);
const resubmitError = ref<string | null>(null);
const localTaskOverride = ref<ReviewTask | null>(null);

const open = computed({
  get: () => true,
  set: (value: boolean) => {
    if (!value) emit('close');
  },
});

const taskView = computed(() => localTaskOverride.value ?? props.task);
const taskStatus = computed(() => getTaskStatusDisplayName(taskView.value.status));
const priorityDisplay = computed(() => getPriorityDisplayName(taskView.value.priority));
const componentCount = computed(() => taskView.value.components.length);
const attachmentCount = computed(() => taskView.value.attachments?.length ?? 0);
const canonicalTask = computed(() => getCanonicalReturnedTaskView(taskView.value, workflowHistory.value));
const returnedMetadata = computed(() => getCanonicalReturnedMetadata(canonicalTask.value));
const latestSubmitTimestamp = computed(() => {
  const history = canonicalTask.value.workflowHistory || [];
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const step = history[index];
    if (step?.action === 'submit') {
      return step.timestamp;
    }
  }
  return null;
});
const latestReturnTimestamp = computed(() => returnedMetadata.value.latestReturnStep?.timestamp ?? null);
const showReturnedPanel = computed(() => {
  if (!isReturnedTask.value) return false;
  if (!latestSubmitTimestamp.value || !latestReturnTimestamp.value) return true;
  return latestReturnTimestamp.value > latestSubmitTimestamp.value;
});

/** 预览面板在主界面 dock 中，详情弹窗会遮挡它，因此打开预览后关闭弹窗 */
function handlePreviewAttachment(attachment: ReviewAttachment): void {
  const taskId = taskView.value.id?.trim();
  if (!taskId || !openReviewAttachmentPreview(taskId, attachment)) {
    emitToast({ message: '附件地址无效，无法预览', level: 'warning' });
    return;
  }
  emit('close');
}

const detailRows = computed(() => [
  {
    label: '模型名称',
    value: taskView.value.modelName || '未提供',
  },
  {
    label: '发起人',
    value: taskView.value.requesterName || '-',
  },
  {
    label: '校核人',
    value: taskView.value.checkerName || taskView.value.reviewerName || '-',
  },
  {
    label: '审核人',
    value: taskView.value.approverName || '-',
  },
  {
    label: '当前节点',
    value: formatWorkflowNode(taskView.value.currentNode),
  },
  {
    label: '创建时间',
    value: formatDateTime(taskView.value.createdAt),
  },
  {
    label: '更新时间',
    value: formatDateTime(taskView.value.updatedAt),
  },
  {
    label: '截止时间',
    value: taskView.value.dueDate ? formatDateTime(taskView.value.dueDate) : '未设置',
  },
]);

const taskSummary = computed(() => `${componentCount.value} 个构件 · ${attachmentCount.value} 个附件`);
const measurementRecords = computed(() => {
  return [...confirmedRecords.value]
    .sort((a, b) => b.confirmedAt - a.confirmedAt)
    .filter((record) => record.measurements.length > 0);
});
const isReturnedTask = computed(() => isCanonicalReturnedTask(canonicalTask.value));
const canResubmit = computed(() => isReturnedTask.value && canonicalTask.value.currentNode === 'sj' && canonicalTask.value.status === 'draft' && !resolvePassiveWorkflowMode());

function formatMeasurementKind(kind: ConfirmedRecord['measurements'][number]['kind']): string {
  return formatMeasurementKindLabel(kind);
}

function formatMeasurementSummary(measurement: ConfirmedRecord['measurements'][number]): string {
  if (measurement.kind === 'distance') {
    return `起点 ${measurement.origin.entityId} -> 终点 ${measurement.target.entityId}`;
  }
  if (measurement.kind === 'angle') {
    return `起点 ${measurement.origin.entityId} -> 顶点 ${measurement.corner.entityId} -> 终点 ${measurement.target.entityId}`;
  }
  if (measurement.kind === 'elevation_point') {
    return `绝对 ${formatSignedLengthMeters(measurement.absoluteElevation, unitSettings.displayUnit.value, unitSettings.precision.value)} -> 相对基准 ${formatSignedLengthMeters(measurement.relativeElevation, unitSettings.displayUnit.value, unitSettings.precision.value)}`;
  }
  return `起点 ${formatSignedLengthMeters(measurement.originElevation, unitSettings.displayUnit.value, unitSettings.precision.value)} -> 终点 ${formatSignedLengthMeters(measurement.targetElevation, unitSettings.displayUnit.value, unitSettings.precision.value)} -> 高差 ${formatSignedLengthMeters(measurement.deltaElevation, unitSettings.displayUnit.value, unitSettings.precision.value)}`;
}

async function loadConfirmedRecords() {
  isLoadingConfirmedRecords.value = true;
  confirmedRecordsError.value = null;
  try {
    const response = await reviewRecordGetByTaskId(props.task.id);
    if (!response.success) {
      throw new Error(response.error_message || '加载确认记录失败');
    }

    confirmedRecords.value = (response.records || []).map((record) => ({
      id: record.id || '',
      taskId: record.taskId,
      formId: record.formId,
      type: 'batch',
      annotations: record.annotations as ConfirmedRecord['annotations'],
      cloudAnnotations: record.cloudAnnotations as ConfirmedRecord['cloudAnnotations'],
      rectAnnotations: record.rectAnnotations as ConfirmedRecord['rectAnnotations'],
      measurements: record.measurements as ConfirmedRecord['measurements'],
      confirmedAt: record.confirmedAt,
      note: record.note,
    }));
  } catch (error) {
    confirmedRecords.value = [];
    confirmedRecordsError.value = error instanceof Error ? error.message : '加载确认记录失败';
  } finally {
    isLoadingConfirmedRecords.value = false;
  }
}

function formatDateTime(timestamp?: number): string {
  if (!timestamp) return '—';
  return new Date(timestamp).toLocaleString('zh-CN');
}

function formatWorkflowNode(node?: WorkflowNode): string {
  if (!node) return '未开始';
  return WORKFLOW_NODE_NAMES[node] || node;
}

function getHistoryActionLabel(action: WorkflowStep['action'] | string): string {
  switch (action) {
    case 'submit':
      return '提交';
    case 'return':
      return '驳回';
    case 'approve':
      return '批准';
    case 'reject':
      return '拒绝';
    default:
      return action;
  }
}

function getHistoryActionClass(action: WorkflowStep['action'] | string): string {
  switch (action) {
    case 'submit':
      return 'bg-brand-subtle text-brand';
    case 'return':
      return 'bg-danger-subtle text-danger';
    case 'approve':
      return 'bg-success-subtle text-success';
    case 'reject':
      return 'bg-warning-subtle text-warning';
    default:
      return 'bg-slate-100 text-slate-700';
  }
}

async function loadWorkflowHistory() {
  isLoadingHistory.value = true;
  workflowError.value = null;
  try {
    const response = await reviewTaskGetWorkflow(props.task.id);
    if (!response.success) {
      throw new Error(response.error_message || '加载工作流历史失败');
    }
    // 请求层（reviewTaskGetWorkflow）已经用 normalizeWorkflowSteps 归一过 node/action/timestamp，
    // 但 WorkflowHistoryResponse['history'] 的元素仍声明为 string 字段；这里只把类型收窄到
    // WorkflowStep 的联合类型，字段值逐个原样搬运，不重新解析、不改时间戳。
    workflowHistory.value = (response.history || []).map((step) => ({
      node: step.node as WorkflowStep['node'],
      action: step.action as WorkflowStep['action'],
      operatorId: step.operatorId,
      operatorName: step.operatorName,
      ...(step.comment === undefined ? {} : { comment: step.comment }),
      timestamp: step.timestamp,
    }));
  } catch (error) {
    workflowHistory.value = props.task.workflowHistory || [];
    workflowError.value = error instanceof Error ? error.message : '加载工作流历史失败';
  } finally {
    isLoadingHistory.value = false;
  }
}

async function handleResubmit() {
  if (!canResubmit.value || resubmitLoading.value) return;

  resubmitLoading.value = true;
  resubmitError.value = null;

  try {
    await userStore.submitTaskToNextNode(props.task.id);
    localTaskOverride.value = userStore.reviewTasks.value.find((task) => task.id === props.task.id) ?? localTaskOverride.value;
    await Promise.all([loadWorkflowHistory(), loadConfirmedRecords()]);
    await nextTick();
    emitToast({ message: '已确认再次提交流转' });
    open.value = false;
  } catch (error) {
    resubmitError.value = error instanceof Error ? error.message : '再次提交流转失败';
  } finally {
    resubmitLoading.value = false;
  }
}

watch(
  () => props.task.id,
  () => {
    localTaskOverride.value = null;
    workflowHistory.value = [];
    confirmedRecords.value = [];
    void Promise.all([loadWorkflowHistory(), loadConfirmedRecords()]);
  }
);

onMounted(() => {
  void Promise.all([loadWorkflowHistory(), loadConfirmedRecords()]);
});
</script>

<template>
  <Dialog v-model:open="open"
    title="任务详情"
    panel-class="inspection-pane flex max-h-[90dvh] max-w-[60rem] flex-col rounded-sm"
    header-class="shrink-0 items-center gap-2 border-border px-4 py-2"
    body-class="min-h-0 overflow-y-auto p-0"
    @close="emit('close')">
    <template #title="{ titleId }">
      <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h2 :id="titleId" class="min-w-0 truncate text-sm font-semibold" :title="task.title">{{ task.title }}</h2>
        <span class="text-xs text-muted-foreground">{{ taskSummary }}</span>
        <div class="ml-auto flex shrink-0 gap-1.5 text-xs font-medium">
          <span :class="['px-1.5 py-0.5', taskStatus.color]">{{ taskStatus.label }}</span>
          <span :class="['px-1.5 py-0.5', priorityDisplay.color]">优先级 {{ priorityDisplay.label }}</span>
        </div>
      </div>
    </template>

    <section v-if="showReturnedPanel" class="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-l-[3px] border-l-amber-600 bg-amber-50/70 px-4 py-2">
      <h3 class="shrink-0 font-semibold text-amber-900">退回信息</h3>
      <p>退回节点：{{ formatWorkflowNode(returnedMetadata.returnNode || props.task.currentNode) }}</p>
      <p class="min-w-0 flex-auto basis-64 whitespace-pre-wrap">退回原因：{{ returnedMetadata.returnReason || '未填写' }}</p>
      <button v-if="canResubmit"
        type="button"
        class="inline-flex items-center gap-1 rounded-sm bg-primary px-3 py-1.5 text-xs font-medium text-white hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
        :disabled="resubmitLoading"
        @click="handleResubmit">
        <RefreshCw :class="['h-3.5 w-3.5', resubmitLoading && 'animate-spin']" />
        {{ resubmitLoading ? '再次提交中...' : '再次提交' }}
      </button>
      <p v-if="resubmitError" role="alert" class="basis-full text-danger">{{ resubmitError }}</p>
    </section>

    <section class="grid items-start gap-4 px-4 py-3 md:grid-cols-2">
      <div class="min-w-0 space-y-3">
        <section>
          <h3 class="inspection-section">完整任务信息</h3>
          <dl class="divide-y border-b">
            <div v-for="row in detailRows" :key="row.label" class="grid grid-cols-[minmax(80px,30%)_1fr] items-baseline gap-2 px-2 py-1">
              <dt class="text-xs text-muted-foreground">{{ row.label }}</dt>
              <dd>{{ row.value }}</dd>
            </div>
          </dl>
        </section>

        <section>
          <h3 class="inspection-section">描述</h3>
          <p class="whitespace-pre-wrap px-2 py-1.5 text-slate-700">{{ task.description || '暂无描述' }}</p>
        </section>

        <section>
          <h3 class="inspection-section">构件列表 <span class="font-normal text-muted-foreground">{{ componentCount }} 个</span></h3>
          <ul v-if="task.components.length" class="list-none divide-y border-b">
            <li v-for="component in task.components"
              :key="component.id"
              class="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-2 py-1.5">
              <span class="flex-1 basis-24 font-medium">{{ component.name }}</span>
              <span class="font-mono text-xs text-muted-foreground">{{ component.refNo }}</span>
              <span v-if="component.type" class="text-xs text-muted-foreground">{{ component.type }}</span>
            </li>
          </ul>
          <p v-else class="px-2 py-2 text-xs text-muted-foreground">暂无构件信息</p>
        </section>

        <AssociatedFilesList :attachments="taskView.attachments ?? []"
          title="附件"
          :description="attachmentCount ? 'PDF / Word / 图片可在预览面板中查看，其余格式下载后查看' : ''"
          empty-text="暂无附件"
          empty-hint=""
          :previewable="true"
          @preview="handlePreviewAttachment" />
      </div>

      <div class="order-first min-w-0 space-y-2">
        <div class="inspection-section !py-0.5">
          <h3>工作流历史时间线</h3>
          <button type="button" class="inspection-action font-normal"
            aria-label="刷新流转历史"
            :disabled="isLoadingHistory"
            @click="loadWorkflowHistory">
            <RefreshCw :class="['h-3.5 w-3.5', isLoadingHistory && 'animate-spin']" />
            刷新
          </button>
        </div>

        <div v-if="workflowError" class="border-l-2 border-warning px-2 py-1 text-xs text-warning">
          {{ workflowError }}
        </div>

        <div class="border-b">
          <div v-if="isLoadingHistory" class="flex items-center justify-center gap-2 py-3 text-xs text-muted-foreground">
            <RefreshCw class="h-4 w-4 animate-spin" />
            <span>正在加载工作流历史...</span>
          </div>
          <div v-else-if="workflowHistory.length === 0" class="px-2 pb-2 text-xs text-muted-foreground">
            暂无工作流历史记录
          </div>
          <ol v-else class="list-none divide-y">
            <li v-for="(step, index) in workflowHistory"
              :key="`${step.action}-${step.timestamp}-${index}`"
              class="space-y-1 px-2 py-2 first:pt-0">
              <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span :class="['px-1.5 py-0.5 text-xs font-medium', getHistoryActionClass(step.action)]">
                  {{ getHistoryActionLabel(step.action) }}
                </span>
                <span class="font-medium">{{ formatWorkflowNode(step.node) }}</span>
                <span class="ml-auto text-xs text-muted-foreground">{{ formatDateTime(step.timestamp) }}</span>
              </div>
              <p class="text-xs text-muted-foreground">操作人：{{ step.operatorName || step.operatorId || '系统' }}</p>
              <p v-if="step.comment" class="whitespace-pre-wrap">备注：{{ step.comment }}</p>
            </li>
          </ol>
        </div>

        <div class="inspection-section !py-0.5">
          <h3>已确认测量回放</h3>
          <button type="button" class="inspection-action font-normal"
            aria-label="刷新已确认测量"
            :disabled="isLoadingConfirmedRecords"
            @click="loadConfirmedRecords">
            <RefreshCw :class="['h-3.5 w-3.5', isLoadingConfirmedRecords && 'animate-spin']" />
            刷新
          </button>
        </div>

        <div v-if="confirmedRecordsError" class="border-l-2 border-warning px-2 py-1 text-xs text-warning">
          {{ confirmedRecordsError }}
        </div>

        <div class="border-b">
          <div v-if="isLoadingConfirmedRecords" class="flex items-center justify-center gap-2 py-3 text-xs text-muted-foreground">
            <RefreshCw class="h-4 w-4 animate-spin" />
            <span>正在加载确认测量...</span>
          </div>
          <div v-else-if="measurementRecords.length === 0" class="px-2 pb-2 text-xs text-muted-foreground">
            暂无已确认测量记录
          </div>
          <div v-else class="divide-y" data-testid="task-review-detail-measurements">
            <div v-for="record in measurementRecords"
              :key="record.id"
              class="px-2 py-2 first:pt-0">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div class="text-sm font-semibold text-slate-900">{{ record.measurements.length }} 条测量</div>
                  <div class="mt-1 text-xs text-slate-500">确认时间：{{ formatDateTime(record.confirmedAt) }}</div>
                </div>
                <span class="font-mono text-xs text-muted-foreground">
                  {{ record.formId || record.taskId || '未关联单据或任务' }}
                </span>
              </div>
              <div v-if="record.note?.trim()" class="mt-1 whitespace-pre-wrap">
                备注：{{ record.note }}
              </div>
              <div class="mt-2 divide-y border-t">
                <div v-for="measurement in record.measurements"
                  :key="measurement.id"
                  class="py-1.5">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="font-medium text-foreground">
                      {{ formatMeasurementKind(measurement.kind) }}
                    </span>
                    <span class="text-xs text-slate-400">{{ measurement.id }}</span>
                  </div>
                  <div class="mt-1 text-sm text-slate-700">{{ formatMeasurementSummary(measurement) }}</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  </Dialog>
</template>
