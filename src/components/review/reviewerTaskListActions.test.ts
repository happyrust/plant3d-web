import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/api/reviewApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/reviewApi')>();
  return {
    ...actual,
    reviewTaskStartReview: vi.fn(),
  };
});

import { refreshReviewerTasksSafely, startReviewerTask } from './reviewerTaskListActions';
import { getSubmitActionLabel } from './reviewPanelActions';

import type { ReviewTask } from '@/types/auth';

import { reviewTaskStartReview } from '@/api/reviewApi';
import { normalizeReviewTask } from '@/api/reviewApi';
import { setDockApi } from '@/composables/useDockApi';
import { isApproverRole, isCheckerRole, resolveEffectiveUserId } from '@/composables/useUserStore';

function createLocalStorageMock() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
}

vi.stubGlobal('localStorage', createLocalStorageMock());

const reviewTaskStartReviewMock = vi.mocked(reviewTaskStartReview);

beforeEach(() => {
  reviewTaskStartReviewMock.mockReset();
});

function createTask(overrides: Partial<ReviewTask> = {}): ReviewTask {
  return {
    id: overrides.id ?? 'task-1',
    title: overrides.title ?? 'Task',
    description: overrides.description ?? 'Desc',
    modelName: overrides.modelName ?? 'Model',
    status: overrides.status ?? 'submitted',
    priority: overrides.priority ?? 'medium',
    requesterId: overrides.requesterId ?? 'designer-1',
    requesterName: overrides.requesterName ?? 'Designer',
    checkerId: overrides.checkerId,
    checkerName: overrides.checkerName,
    approverId: overrides.approverId,
    approverName: overrides.approverName,
    reviewerId: overrides.reviewerId ?? overrides.checkerId ?? '',
    reviewerName: overrides.reviewerName ?? overrides.checkerName ?? '',
    components: overrides.components ?? [],
    attachments: overrides.attachments,
    reviewComment: overrides.reviewComment,
    createdAt: overrides.createdAt ?? 1700000000000,
    updatedAt: overrides.updatedAt ?? 1700000000000,
    dueDate: overrides.dueDate,
    currentNode: overrides.currentNode ?? 'jd',
    workflowHistory: overrides.workflowHistory,
    returnReason: overrides.returnReason,
    formId: overrides.formId,
  };
}

function filterPendingReviewTasks(tasks: ReviewTask[], userId: string, role: 'checker' | 'approver') {
  const effectiveUserId = resolveEffectiveUserId({ id: userId });

  return tasks.filter((task) => {
    const node = task.currentNode ?? 'sj';
    const checkerId = resolveEffectiveUserId({ id: task.checkerId || task.reviewerId });
    const approverId = task.approverId ? resolveEffectiveUserId({ id: task.approverId }) : null;

    if (role === 'checker') {
      return checkerId === effectiveUserId
        && node === 'jd'
        && (task.status === 'submitted' || task.status === 'in_review');
    }

    return approverId === effectiveUserId
      && (node === 'sh' || node === 'pz')
      && (task.status === 'submitted' || task.status === 'in_review');
  });
}

describe('reviewerTaskListActions', () => {
  it('submitted task starts review via backend before opening the workbench', async () => {
    reviewTaskStartReviewMock.mockResolvedValueOnce({ success: true, message: 'ok' });

    const task = createTask({
      id: 'task-start-review',
      status: 'submitted',
      currentNode: 'jd',
    });
    const setCurrentTask = vi.fn(async () => {});
    const loadReviewTasks = vi.fn(async () => {});
    const emitCommand = vi.fn();
    const selected: ReviewTask[] = [];

    await startReviewerTask({
      task,
      setCurrentTask,
      emitCommand,
      loadReviewTasks,
      scheduleOpenReviewPanel: (callback) => callback(),
      onTaskSelected: (selectedTask) => {
        selected.push(selectedTask);
      },
    });

    expect(reviewTaskStartReviewMock).toHaveBeenCalledWith('task-start-review');
    expect(loadReviewTasks).toHaveBeenCalledTimes(1);
    expect(setCurrentTask).toHaveBeenCalledWith(expect.objectContaining({
      id: 'task-start-review',
      status: 'in_review',
    }));
    expect(selected).toEqual([
      expect.objectContaining({ id: 'task-start-review', status: 'in_review' }),
    ]);
    expect(emitCommand.mock.calls).toEqual([
      ['panel.reviewerTasks'],
      ['panel.review'],
    ]);
  });

  it('待办打开已存在的校审页时激活该页，不触发关闭命令', async () => {
    const setActive = vi.fn();
    const reveal = vi.fn();
    const emitCommand = vi.fn();
    setDockApi({ getPanel: (id) => id === 'review' ? { api: { setActive } } : null }, reveal);
    try {
      await startReviewerTask({
        task: createTask({ id: 'task-existing', status: 'in_review' }),
        setCurrentTask: vi.fn(async () => {}),
        emitCommand,
        scheduleOpenReviewPanel: (callback) => callback(),
      });
      expect(reveal).toHaveBeenCalledWith('review');
      expect(setActive).toHaveBeenCalledTimes(1);
      expect(emitCommand.mock.calls).toEqual([['panel.reviewerTasks']]);
    } finally {
      setDockApi(null);
    }
  });

  it('in_review task reopens workbench without calling start-review again', async () => {
    const task = createTask({
      id: 'task-continue-review',
      status: 'in_review',
      currentNode: 'jd',
    });
    const setCurrentTask = vi.fn(async () => {});
    const loadReviewTasks = vi.fn(async () => {});
    const emitCommand = vi.fn();

    await startReviewerTask({
      task,
      setCurrentTask,
      emitCommand,
      loadReviewTasks,
      scheduleOpenReviewPanel: (callback) => callback(),
    });

    expect(reviewTaskStartReviewMock).not.toHaveBeenCalled();
    expect(loadReviewTasks).toHaveBeenCalledTimes(1);
    expect(setCurrentTask).toHaveBeenCalledWith(task);
  });

  it('外部流程模式打开已提交任务时不调用 start-review', async () => {
    const task = createTask({
      id: 'task-external-open',
      status: 'submitted',
      currentNode: 'jd',
    });
    const setCurrentTask = vi.fn(async () => {});
    const emitCommand = vi.fn();

    await startReviewerTask({
      task,
      setCurrentTask,
      emitCommand,
      skipStatusMutation: true,
      scheduleOpenReviewPanel: (callback) => callback(),
    });

    expect(reviewTaskStartReviewMock).not.toHaveBeenCalled();
    expect(setCurrentTask).toHaveBeenCalledWith(task);
    expect(emitCommand.mock.calls).toEqual([
      ['panel.reviewerTasks'],
      ['panel.review'],
    ]);
  });

  it('bubbles backend start-review failures without opening the workbench', async () => {
    reviewTaskStartReviewMock.mockResolvedValueOnce({
      success: false,
      error_message: 'cannot start review',
    });

    const task = createTask({ id: 'task-start-review-failure', status: 'submitted' });
    const setCurrentTask = vi.fn(async () => {});
    const emitCommand = vi.fn();

    await expect(
      startReviewerTask({
        task,
        setCurrentTask,
        emitCommand,
      })
    ).rejects.toThrow('cannot start review');

    expect(setCurrentTask).not.toHaveBeenCalled();
    expect(emitCommand).not.toHaveBeenCalled();
  });

  it('refreshReviewerTasksSafely 应调用后端刷新并正确切换 loading', async () => {
    const loadingTrace: boolean[] = [];
    const loadReviewTasks = vi.fn(async () => {});

    await refreshReviewerTasksSafely({
      loadReviewTasks,
      setLoading: (loading) => {
        loadingTrace.push(loading);
      },
    });

    expect(loadReviewTasks).toHaveBeenCalledTimes(1);
    expect(loadingTrace).toEqual([true, false]);
  });

  it('refreshReviewerTasksSafely 刷新失败时也应关闭 loading', async () => {
    const loadingTrace: boolean[] = [];
    const loadReviewTasks = vi.fn(async () => {
      throw new Error('refresh failed');
    });

    await expect(
      refreshReviewerTasksSafely({
        loadReviewTasks,
        setLoading: (loading) => {
          loadingTrace.push(loading);
        },
      })
    ).rejects.toThrow('refresh failed');

    expect(loadingTrace).toEqual([true, false]);
  });

  it('checker inbox 仅显示 jd 节点且兼容 legacy reviewerId 的任务', () => {
    const tasks = [
      createTask({ id: 'legacy-checker', checkerId: undefined, reviewerId: 'checker-1', currentNode: 'jd', status: 'submitted' }),
      createTask({ id: 'checker-in-review', checkerId: 'checker-1', reviewerId: 'checker-1', currentNode: 'jd', status: 'in_review' }),
      createTask({ id: 'wrong-node', checkerId: 'checker-1', reviewerId: 'checker-1', currentNode: 'sh', status: 'submitted' }),
      createTask({ id: 'wrong-status', checkerId: 'checker-1', reviewerId: 'checker-1', currentNode: 'jd', status: 'approved' }),
      createTask({ id: 'different-checker', checkerId: 'checker-2', reviewerId: 'checker-2', currentNode: 'jd', status: 'submitted' }),
    ];

    const visible = filterPendingReviewTasks(tasks, 'checker-1', 'checker');

    expect(visible.map((task) => task.id)).toEqual(['legacy-checker', 'checker-in-review']);
    expect(isCheckerRole('proofreader' as never)).toBe(true);
    expect(isCheckerRole('reviewer' as never)).toBe(true);
  });

  it('approver inbox 仅显示 sh/pz 节点且状态仍处于 reviewer 生命周期内的任务', () => {
    const tasks = [
      createTask({ id: 'approver-sh', approverId: 'approver-1', currentNode: 'sh', status: 'submitted' }),
      createTask({ id: 'approver-pz', approverId: 'approver-1', currentNode: 'pz', status: 'in_review' }),
      createTask({ id: 'checker-node', approverId: 'approver-1', currentNode: 'jd', status: 'submitted' }),
      createTask({ id: 'done-task', approverId: 'approver-1', currentNode: 'sh', status: 'approved' }),
      createTask({ id: 'other-approver', approverId: 'approver-2', currentNode: 'sh', status: 'submitted' }),
    ];

    const visible = filterPendingReviewTasks(tasks, 'approver-1', 'approver');

    expect(visible.map((task) => task.id)).toEqual(['approver-sh', 'approver-pz']);
    expect(isApproverRole('reviewer' as never)).toBe(false);
  });

  it('reviewer inbox matches backend jd-stage checker tasks by exact user id（本地别名映射已下线，reviewer_001 不再等同 user-002）', () => {
    // 2026-09-10 重钉：`resolveEffectiveUserId` 现在原样回传 id（源码里 reviewer_001 ↔ user-002 那套本地别名已删），
    // 收件匹配就是 checkerId === 当前用户 id；用别名 id 来问什么都看不到。
    const tasks = [
      createTask({ id: 'backend-checker', checkerId: 'user-002', reviewerId: 'user-002', currentNode: 'jd', status: 'submitted' }),
      createTask({ id: 'wrong-node', checkerId: 'user-002', reviewerId: 'user-002', currentNode: 'sh', status: 'submitted' }),
      createTask({ id: 'other-checker', checkerId: 'user-003', reviewerId: 'user-003', currentNode: 'jd', status: 'submitted' }),
    ];

    expect(resolveEffectiveUserId({ id: 'reviewer_001' })).toBe('reviewer_001');
    expect(filterPendingReviewTasks(tasks, 'user-002', 'checker').map((task) => task.id)).toEqual(['backend-checker']);
    expect(filterPendingReviewTasks(tasks, 'reviewer_001', 'checker')).toEqual([]);
  });

  it('legacy reviewer payload normalizes into explicit checker semantics', () => {
    const task = normalizeReviewTask({
      id: 'legacy-task',
      title: 'Legacy task',
      reviewer_id: 'checker-legacy',
      reviewer_name: 'Legacy Checker',
      approver_id: 'approver-1',
      approver_name: 'Approver One',
      status: 'submitted',
      current_node: 'jd',
      components: [],
    });

    expect(task.checkerId).toBe('checker-legacy');
    expect(task.checkerName).toBe('Legacy Checker');
    expect(task.reviewerId).toBe('checker-legacy');
    expect(task.currentNode).toBe('jd');
  });

  it('task selection hydrates reviewer workspace and preserves node-derived submit label', async () => {
    reviewTaskStartReviewMock.mockResolvedValueOnce({ success: true, message: 'ok' });

    const task = createTask({
      id: 'task-hydrate',
      title: 'Hydrate me',
      requesterName: 'Designer One',
      checkerName: 'Checker One',
      approverName: 'Approver One',
      currentNode: 'sh',
      components: [
        { id: 'comp-1', name: 'Pipe-100', refNo: '100_1', type: 'Pipe' },
        { id: 'comp-2', name: 'Valve-200', refNo: '200_1', type: 'Valve' },
      ],
    });
    const setCurrentTask = vi.fn(async () => {});
    const loadReviewTasks = vi.fn(async () => {});
    const emitCommand = vi.fn();
    const selected: ReviewTask[] = [];
    const scheduled: (() => void)[] = [];

    await startReviewerTask({
      task,
      setCurrentTask,
      emitCommand,
      loadReviewTasks,
      scheduleOpenReviewPanel: (callback) => {
        scheduled.push(callback);
      },
      onTaskSelected: (selectedTask) => {
        selected.push(selectedTask);
      },
    });

    expect(setCurrentTask).toHaveBeenCalledWith(expect.objectContaining({ id: task.id, status: 'in_review' }));
    expect(selected).toEqual([expect.objectContaining({ id: task.id, status: 'in_review' })]);
    expect(emitCommand).toHaveBeenCalledWith('panel.reviewerTasks');
    expect(scheduled).toHaveLength(1);
    expect(loadReviewTasks).toHaveBeenCalledTimes(1);

    scheduled[0]?.();

    expect(emitCommand).toHaveBeenLastCalledWith('panel.review');
    expect(getSubmitActionLabel(task.currentNode)).toBe('确认流转至批准');
    expect(task.requesterName).toBe('Designer One');
    expect(task.checkerName).toBe('Checker One');
    expect(task.approverName).toBe('Approver One');
    expect(task.components).toHaveLength(2);
  });

  it('reviewer smoke path keeps inbox visible until the review panel handoff callback runs', async () => {
    reviewTaskStartReviewMock.mockResolvedValueOnce({ success: true, message: 'ok' });

    const task = createTask({
      id: 'task-smoke-path',
      title: 'Smoke path task',
      currentNode: 'jd',
      formId: 'FORM-SMOKE-1',
      attachments: [
        {
          id: 'att-1',
          name: 'handoff.pdf',
          url: 'http://example.test/handoff.pdf',
          uploadedAt: 1700000000000,
        },
      ],
      workflowHistory: [
        {
          node: 'sj',
          action: 'submit',
          operatorId: 'designer-1',
          operatorName: 'Designer',
          comment: 'ready for review',
          timestamp: 1700000000000,
        },
      ],
    });
    const setCurrentTask = vi.fn(async () => {});
    const loadReviewTasks = vi.fn(async () => {});
    const emitCommand = vi.fn();
    let openReviewPanel: (() => void) | undefined;

    await startReviewerTask({
      task,
      setCurrentTask,
      emitCommand,
      loadReviewTasks,
      scheduleOpenReviewPanel: (callback) => {
        openReviewPanel = callback;
      },
    });

    expect(emitCommand.mock.calls).toEqual([['panel.reviewerTasks']]);
    expect(task.formId).toBe('FORM-SMOKE-1');
    expect(task.attachments).toHaveLength(1);
    expect(task.workflowHistory).toHaveLength(1);

    openReviewPanel?.();

    expect(emitCommand.mock.calls).toEqual([
      ['panel.reviewerTasks'],
      ['panel.review'],
    ]);
  });

  it('rebinds the selected reviewer task to refreshed seeded lineage before opening the workbench', async () => {
    reviewTaskStartReviewMock.mockResolvedValueOnce({ success: true, message: 'ok' });

    const staleSeededTask = createTask({
      id: 'seed-m6-text-annotation',
      status: 'submitted',
      formId: undefined,
      currentNode: 'jd',
      title: 'Stale seeded task',
    });
    const refreshedSeededTask = createTask({
      id: 'seed-m6-text-annotation',
      status: 'in_review',
      formId: 'FORM-M6-TEXT-001',
      currentNode: 'jd',
      title: 'Fresh seeded task',
    });

    const setCurrentTask = vi.fn(async () => {});
    const loadReviewTasks = vi.fn(async () => {});
    const emitCommand = vi.fn();
    const selected: ReviewTask[] = [];

    await startReviewerTask({
      task: staleSeededTask,
      setCurrentTask,
      emitCommand,
      loadReviewTasks,
      getTasksSnapshot: () => [refreshedSeededTask],
      scheduleOpenReviewPanel: (callback) => callback(),
      onTaskSelected: (task) => {
        selected.push(task);
      },
    });

    expect(setCurrentTask).toHaveBeenCalledWith(expect.objectContaining({
      id: 'seed-m6-text-annotation',
      formId: 'FORM-M6-TEXT-001',
      title: 'Fresh seeded task',
    }));
    expect(selected).toEqual([
      expect.objectContaining({ formId: 'FORM-M6-TEXT-001', title: 'Fresh seeded task' }),
    ]);
  });

  it('reviewer primary forward labels stay on the standard submit path for each workflow node', () => {
    expect(getSubmitActionLabel('sj')).toBe('确认流转至校对');
    expect(getSubmitActionLabel('jd')).toBe('确认流转至审核');
    expect(getSubmitActionLabel('sh')).toBe('确认流转至批准');
    expect(getSubmitActionLabel('pz')).toBe('确认最终批准');
  });
});
