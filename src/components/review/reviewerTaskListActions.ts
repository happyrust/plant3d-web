type RefreshReviewerTasksOptions = {
  loadReviewTasks: () => Promise<void>;
  setLoading: (loading: boolean) => void;
};

import type { ReviewTask } from '@/types/auth';

import { reviewTaskStartReview } from '@/api/reviewApi';
import { dockActivatePanelIfExists } from '@/composables/useDockApi';

export type StartReviewerTaskOptions = {
  task: ReviewTask;
  setCurrentTask: (task: ReviewTask) => Promise<void>;
  emitCommand: (command: string) => void;
  loadReviewTasks?: () => Promise<void>;
  getTasksSnapshot?: () => ReviewTask[];
  scheduleOpenReviewPanel?: (callback: () => void) => void;
  onTaskSelected?: (task: ReviewTask) => void;
  /** 外部流程模式下状态归 PMS 管，打开校审面板时不把 submitted 改成 in_review。 */
  skipStatusMutation?: boolean;
};

function resolveTaskToOpen(task: ReviewTask, refreshedTasks: ReviewTask[] = []): ReviewTask {
  const taskId = task.id?.trim();
  const formId = task.formId?.trim();

  const matchedTask = refreshedTasks.find((candidate) => {
    if (taskId && candidate.id === taskId) return true;
    return !!formId && candidate.formId?.trim() === formId;
  });

  return matchedTask || task;
}

export async function refreshReviewerTasksSafely(
  options: RefreshReviewerTasksOptions
): Promise<void> {
  options.setLoading(true);
  try {
    await options.loadReviewTasks();
  } finally {
    options.setLoading(false);
  }
}

export async function startReviewerTask(options: StartReviewerTaskOptions): Promise<void> {
  let taskToOpen = options.task;

  if (!options.skipStatusMutation && options.task.status === 'submitted') {
    const response = await reviewTaskStartReview(options.task.id);
    if (!response.success) {
      throw new Error(response.error_message || response.message || '开始审核失败');
    }

    taskToOpen = {
      ...options.task,
      status: 'in_review',
      updatedAt: Date.now(),
    };
  }

  await options.loadReviewTasks?.();
  taskToOpen = resolveTaskToOpen(taskToOpen, options.getTasksSnapshot?.());
  await options.setCurrentTask(taskToOpen);
  options.onTaskSelected?.(taskToOpen);
  options.emitCommand('panel.reviewerTasks');

  const openReview = () => {
    // panel.review 是开关命令，已有校审页时直接切换，避免再次打开反而关闭。
    if (!dockActivatePanelIfExists('review')) options.emitCommand('panel.review');
  };
  // 默认随待办关闭同步切换，延迟激活会重新展开用户刚收起的侧栏。
  if (options.scheduleOpenReviewPanel) options.scheduleOpenReviewPanel(openReview);
  else openReview();
}
