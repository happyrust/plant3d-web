<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';

import {
  Calendar,
  CheckCircle,
  Clock,
  Eye,
  Package,
  RefreshCw,
  User,
  XCircle,
} from 'lucide-vue-next';

import {
  getDesignerTaskStatusBucket,
  isCanonicalReturnedTask,
  isDesignerResubmissionTask,
} from './reviewTaskFilters';
import TaskReviewDetail from './TaskReviewDetail.vue';
import { resolvePassiveWorkflowMode } from './workflowMode';

import type { ReviewTask } from '@/types/auth';

import { useNavigationStatePersistence } from '@/composables/useNavigationStatePersistence';
import { useUserStore } from '@/composables/useUserStore';
import { getPriorityDisplayName, getTaskStatusDisplayName } from '@/types/auth';

const userStore = useUserStore();
const navigationState = useNavigationStatePersistence('plant3d-web-nav-state-designer-tasks-v1');

const statusFilter = ref<DesignerTaskStatusFilter>('all');
const isLoading = ref(false);
const selectedTask = ref<ReviewTask | null>(null);
const scrollContainer = ref<HTMLElement | null>(null);
const isPassiveWorkflowMode = computed(() => resolvePassiveWorkflowMode());

type DesignerTaskStatusFilter = 'all' | 'draft' | 'submitted' | 'in_review' | 'approved' | 'rejected' | 'cancelled';

type StatusFilterOption = {
  value: DesignerTaskStatusFilter;
  label: string;
};

const statusFilterOptions: StatusFilterOption[] = [
  {
    value: 'all',
    label: '全部',
  },
  {
    value: 'draft',
    label: '草稿',
  },
  {
    value: 'submitted',
    label: '待审核',
  },
  {
    value: 'in_review',
    label: '审核中',
  },
  {
    value: 'approved',
    label: '已通过',
  },
  {
    value: 'rejected',
    label: '已驳回',
  },
  {
    value: 'cancelled',
    label: '已取消',
  },
];

// 当前用户发起的任务
const tasks = computed(() => userStore.myInitiatedTasks.value);

const sortedTasks = computed(() => [...tasks.value].sort((a, b) => b.updatedAt - a.updatedAt));

const filteredTasks = computed(() => {
  if (statusFilter.value === 'all') return sortedTasks.value;
  return sortedTasks.value.filter((task) => {
    if (statusFilter.value === 'rejected') {
      return getDesignerTaskStatusBucket(task) === 'returned';
    }
    return task.status === statusFilter.value;
  });
});

const taskCountByStatus = computed<Record<DesignerTaskStatusFilter, number>>(() => ({
  all: tasks.value.length,
  draft: tasks.value.filter((task) => task.status === 'draft').length,
  submitted: tasks.value.filter((task) => task.status === 'submitted').length,
  in_review: tasks.value.filter((task) => task.status === 'in_review').length,
  approved: tasks.value.filter((task) => task.status === 'approved').length,
  rejected: tasks.value.filter((task) => getDesignerTaskStatusBucket(task) === 'returned').length,
  cancelled: tasks.value.filter((task) => task.status === 'cancelled').length,
}));

const currentUser = computed(() => userStore.currentUser.value);

navigationState.bindRef('statusFilter', statusFilter, 'all');

function refreshTasks() {
  if (isPassiveWorkflowMode.value) {
    isLoading.value = false;
    return;
  }
  isLoading.value = true;
  userStore.loadReviewTasks().finally(() => {
    isLoading.value = false;
  });
}

function clearFilters() {
  statusFilter.value = 'all';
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

function handleViewTask(task: ReviewTask) {
  selectedTask.value = task;
}

function closeTaskDetail() {
  selectedTask.value = null;
}

function getStatusIcon(status: ReviewTask['status']) {
  switch (status) {
    case 'approved':
      return CheckCircle;
    case 'rejected':
    case 'cancelled':
    case 'draft':
      return XCircle;
    default:
      return Clock;
  }
}

function getStatusIconClass(status: ReviewTask['status']) {
  switch (status) {
    case 'approved':
      return 'text-success';
    case 'rejected':
      return 'text-danger';
    case 'cancelled':
      return 'text-slate-400';
    case 'draft':
      return 'text-slate-500';
    case 'submitted':
      return 'text-warning';
    default:
      return 'text-brand';
  }
}

function getCurrentNodeLabel(node?: ReviewTask['currentNode']): string {
  if (node === 'sj') return '编制';
  if (node === 'jd') return '校核';
  if (node === 'sh') return '审核';
  if (node === 'pz') return '批准';
  return '-';
}

onMounted(() => {
  if (!isPassiveWorkflowMode.value) {
    refreshTasks();
  }
  restoreScrollPosition();
});
</script>

<template>
  <div v-if="isPassiveWorkflowMode" class="inspection-pane h-full overflow-auto">
    <p class="inspection-empty">当前流程由外部平台驱动。请在外部流程平台或当前单据的只读状态面板查看进度。</p>
  </div>
  <div v-else ref="scrollContainer"
    class="inspection-pane h-full overflow-auto"
    data-panel="myTasks"
    @scroll="persistScrollPosition">
    <header class="inspection-head">
      <h3>我的编校审单</h3>
      <span class="mr-auto text-xs text-muted-foreground">{{ currentUser?.name || '未登录' }}</span>
      <button type="button" class="inspection-action" :disabled="isLoading" @click="refreshTasks">
        <RefreshCw :class="['h-3.5 w-3.5', isLoading && 'animate-spin']" />
        刷新
      </button>
    </header>
    <div class="task-filters" role="group" aria-label="状态筛选">
      <button v-for="option in statusFilterOptions"
        :key="option.value" type="button"
        :aria-pressed="statusFilter === option.value"
        @click="statusFilter = option.value">
        {{ option.label }} <span>{{ taskCountByStatus[option.value] }}</span>
      </button>
    </div>
    <div>
      <div v-if="isLoading" class="text-center py-8">
        <RefreshCw class="h-8 w-8 animate-spin mx-auto mb-2 text-gray-400" />
        <p class="text-sm text-gray-500">正在加载任务...</p>
      </div>

      <template v-else-if="filteredTasks.length > 0">
        <div v-for="task in filteredTasks"
          :key="task.id"
          class="inspection-row"
          @click="handleViewTask(task)">
          <div class="flex flex-col gap-1">
            <div class="min-w-0">
              <h4 class="mb-1 text-sm font-semibold text-slate-900">{{ task.title }}</h4>
              <div class="mb-1.5 flex flex-wrap items-center gap-1.5">
                <component :is="getStatusIcon(task.status)"
                  :class="['h-3.5 w-3.5', getStatusIconClass(task.status)]" />
                <span :class="['inline-flex items-center rounded-sm px-1.5 py-0.5 text-xs font-medium', getTaskStatusDisplayName(task.status).color]">
                  {{ getTaskStatusDisplayName(task.status).label }}
                </span>
                <span :class="['inline-flex items-center rounded-sm px-1.5 py-0.5 text-xs font-medium', getPriorityDisplayName(task.priority).color]">
                  {{ getPriorityDisplayName(task.priority).label }}
                </span>
                <span v-if="isDesignerResubmissionTask(task)" class="inline-flex items-center rounded-sm bg-danger-subtle px-1.5 py-0.5 text-xs font-medium text-danger">
                  已退回
                </span>
              </div>
              <p class="mb-1.5 text-sm text-slate-600 line-clamp-2">{{ task.description || '暂无描述' }}</p>
              <div class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,145px),1fr))] gap-1 text-xs text-slate-500">
                <div class="flex items-center gap-1">
                  <Package class="h-3 w-3" />
                  <span>{{ task.modelName }}</span>
                </div>
                <div class="flex items-center gap-1">
                  <User class="h-3 w-3" />
                  <span>审核人 {{ task.checkerName || task.reviewerName || task.approverName || '-' }}</span>
                </div>
                <div class="flex items-center gap-1">
                  <Clock class="h-3 w-3" />
                  <span>当前节点 {{ getCurrentNodeLabel(task.currentNode) }}</span>
                </div>
                <div class="flex items-center gap-1">
                  <Calendar class="h-3 w-3" />
                  <span>创建: {{ formatDate(task.createdAt) }}</span>
                </div>
              </div>
              <div v-if="task.returnReason || task.reviewComment" class="mt-2 border-t border-slate-200 pt-1.5 text-xs">
                <span class="text-slate-400">{{ isCanonicalReturnedTask(task) ? '退回原因' : '审核意见' }}：</span>
                <span class="text-slate-700">{{ task.returnReason || task.reviewComment }}</span>
              </div>
            </div>
            <div class="flex flex-col gap-2">
              <button type="button" class="inspection-action self-end" :aria-label="`查看详情 ${task.title}`"
                @click.stop="handleViewTask(task)">
                <Eye class="h-4 w-4" />
                查看详情
              </button>
            </div>
          </div>
        </div>
      </template>

      <div v-else class="inspection-empty">
        <p>{{ statusFilter !== 'all' ? '当前筛选条件下没有任务' : '暂无编校审任务' }}</p>
        <button v-if="statusFilter !== 'all'" type="button" class="inspection-action" @click="clearFilters">
          清除筛选条件
        </button>
      </div>
    </div>

    <!-- 任务详情弹窗 -->
    <Teleport to="body">
      <TaskReviewDetail v-if="selectedTask"
        :task="selectedTask"
        @close="closeTaskDetail" />
    </Teleport>
  </div>
</template>

<style scoped>
.task-filters {
  display: flex;
  flex-wrap: wrap;
  padding: 5px 6px;
  border-bottom: 1px solid var(--workbench-line);
  gap: 2px;
}
.task-filters button {
  padding: 5px 7px;
  font-size: 12px;
  color: var(--workbench-muted);
}
.task-filters button:hover { background: var(--workbench-hover); }
.task-filters button[aria-pressed='true'] {
  background: var(--workbench-selected);
  color: var(--workbench-blue);
  font-weight: 600;
}
</style>
