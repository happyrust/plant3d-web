import { beforeEach, describe, expect, it, vi } from 'vitest';

const reviewRecordCreateMock = vi.fn();
const reviewRecordGetByTaskIdMock = vi.fn();
const reviewTaskGetByIdMock = vi.fn();
const reviewTaskGetHistoryMock = vi.fn();
const reviewVerifyWorkflowMock = vi.fn();
const syncMutation = vi.fn();
const refreshTasks = vi.fn();
const readPersistedEmbedModeParamsMock = vi.fn();
const resolveTrustedEmbedIdentityMock = vi.fn();

vi.mock('@/api/reviewApi', () => ({
  reviewRecordCreate: (...args: unknown[]) => reviewRecordCreateMock(...args),
  reviewRecordDelete: vi.fn(),
  reviewRecordGetByTaskId: (...args: unknown[]) => reviewRecordGetByTaskIdMock(...args),
  reviewRecordClearByTaskId: vi.fn(),
  reviewTaskApprove: vi.fn(),
  reviewTaskGetById: (...args: unknown[]) => reviewTaskGetByIdMock(...args),
  reviewTaskGetHistory: (...args: unknown[]) => reviewTaskGetHistoryMock(...args),
  reviewTaskReturn: vi.fn(),
  reviewVerifyWorkflow: (...args: unknown[]) => reviewVerifyWorkflowMock(...args),
  reviewWorkflowSyncMutation: (...args: unknown[]) => syncMutation(...args),
  getReviewUserWebSocketUrl: vi.fn(() => null),
}));

vi.mock('@/components/review/embedRoleLanding', () => ({
  readPersistedEmbedModeParams: (...args: unknown[]) => readPersistedEmbedModeParamsMock(...args),
  resolveTrustedEmbedIdentity: (...args: unknown[]) => resolveTrustedEmbedIdentityMock(...args),
}));

const reviewTaskArray = { value: [] as unknown[] };

vi.mock('@/composables/useUserStore', () => ({
  useUserStore: () => ({
    currentUser: { value: { id: 'checker-1' } },
    reviewTasks: reviewTaskArray,
    loadReviewTasks: refreshTasks,
  }),
}));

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

describe('useReviewStore', () => {
  const modelContext = { schemaVersion: 1 as const, project: 'test-project', dbnum: 7997, taskId: 'task-context', formId: 'FORM-CONTEXT', node: 'jd',
    comparison: { dbnum: 7997, refno: '24381_145018', a: 626, b: 630, units: [{ refno: '24381_145018', a: 626, b: 630 }],
      viewMode: 'split' as const, activeSide: 'after' as const, diffOnly: true } };
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('localStorage', createLocalStorageMock());
    reviewRecordCreateMock.mockReset();
    reviewRecordGetByTaskIdMock.mockReset();
    reviewTaskGetByIdMock.mockReset();
    reviewTaskGetHistoryMock.mockReset();
    reviewVerifyWorkflowMock.mockReset();
    syncMutation.mockReset();
    refreshTasks.mockReset();
    readPersistedEmbedModeParamsMock.mockReset();
    resolveTrustedEmbedIdentityMock.mockReset();
    reviewRecordCreateMock.mockImplementation(async (record) => ({
      success: true,
      record: {
        ...record,
        id: 'record-created',
        recordRevision: 'revision-created',
        currentNode: 'jd',
        operatorId: 'checker-1',
        confirmedAt: 1710000000500,
      },
    }));
    reviewTaskGetByIdMock.mockResolvedValue({ success: false });
    reviewRecordGetByTaskIdMock.mockResolvedValue({ success: true, records: [] });
    reviewTaskGetHistoryMock.mockResolvedValue({ success: true, history: [] });
    reviewVerifyWorkflowMock.mockResolvedValue({
      code: 200,
      message: '验证通过',
      data: {
        passed: true,
        action: 'return',
        currentNode: 'jd',
        taskStatus: 'in_review',
        reason: '允许驳回',
        recommendedAction: 'proceed',
      },
      annotationCheck: {
        passed: true,
        summary: {
          total: 1,
          open: 1,
          pendingReview: 0,
          approved: 0,
          rejected: 0,
        },
        blockers: [],
      },
    });
  });

  it('saves and reloads the model context and rejects a missing cloud acknowledgement', async () => {
    const { useReviewStore } = await import('./useReviewStore');
    const store = useReviewStore();
    await store.setCurrentTask({ id: 'task-context', formId: 'FORM-CONTEXT', currentNode: 'jd', components: [] } as never);
    const unbind = store.bindModelContextProvider(() => modelContext);
    const record = { type: 'batch' as const, annotations: [], cloudAnnotations: [], rectAnnotations: [], measurements: [], note: '' };
    await store.addConfirmedRecord(record);
    expect(reviewRecordCreateMock.mock.calls[0]?.[0].modelContext).toEqual(modelContext);
    expect(store.confirmedRecords.value[0]?.modelContext).toEqual(modelContext);
    reviewRecordGetByTaskIdMock.mockResolvedValue({ success: true, records: [{ ...record, id: 'saved', taskId: 'task-context', formId: 'FORM-CONTEXT', confirmedAt: 1, modelContext, recordRevision: 'cloud-revision', currentNode: 'jd', operatorId: 'checker-1' }] });
    await store.loadConfirmedRecords('task-context', { formId: 'FORM-CONTEXT' });
    expect(store.confirmedRecords.value[0]?.modelContext).toEqual(modelContext);
    expect(store.confirmedRecords.value[0]?.recordRevision).toBe('cloud-revision');
    reviewRecordCreateMock.mockImplementation(async data => ({ success: true, record: { ...data, recordRevision: 'revision-lost', currentNode: 'jd', operatorId: 'checker-1', modelContext: undefined, id: 'lost', confirmedAt: 2 } }));
    await expect(store.addConfirmedRecord(record)).rejects.toThrow('后端未完整保存');
    expect(store.confirmedRecords.value[0]?.id).toBe('saved');
    unbind();
  });

  it('rejects a context from another task or stale node before writing', async () => {
    const { useReviewStore } = await import('./useReviewStore');
    const store = useReviewStore();
    await store.setCurrentTask({ id: 'task-context', formId: 'FORM-CONTEXT', currentNode: 'sh', components: [] } as never);
    const unbind = store.bindModelContextProvider(() => modelContext);
    await expect(store.addConfirmedRecord({ type: 'batch', annotations: [], cloudAnnotations: [], rectAnnotations: [], measurements: [], note: '' })).rejects.toThrow('已切换');
    expect(reviewRecordCreateMock).not.toHaveBeenCalled();
    unbind();
  });

  it('uses only the current author/node baseline and advances it after saving', async () => {
    const { useReviewStore } = await import('./useReviewStore');
    const store = useReviewStore();
    await store.setCurrentTask({ id: 'task-context', formId: 'FORM-CONTEXT', currentNode: 'jd', components: [] } as never);
    const payload = { type: 'batch' as const, annotations: [], cloudAnnotations: [], rectAnnotations: [], measurements: [], note: 'local' };
    const own = { ...payload, id: 'record-created', confirmedAt: 1, taskId: 'task-context', formId: 'FORM-CONTEXT', currentNode: 'jd', operatorId: 'checker-1', recordRevision: 'revision-old' };
    store.confirmedRecords.value = [own,
      { ...own, id: 'other-author', operatorId: 'other', recordRevision: 'wrong-author' },
      { ...own, id: 'previous-node', currentNode: 'sj', recordRevision: 'wrong-node' },
      { ...own, id: 'other-form', formId: 'OTHER', recordRevision: 'wrong-form' }];
    await store.addConfirmedRecord(payload);
    expect(reviewRecordCreateMock.mock.calls[0]?.[0].recordBaseRevision).toBe('revision-old');
    expect(store.confirmedRecords.value.find(record => record.id === 'record-created')?.recordRevision).toBe('revision-created');
    reviewRecordCreateMock.mockImplementationOnce(async data => ({ success: true, record: { ...data, id: 'record-created', confirmedAt: 2,
      recordRevision: 'revision-next', currentNode: 'jd', operatorId: 'checker-1' } }));
    await store.addConfirmedRecord(payload);
    expect(reviewRecordCreateMock.mock.calls[1]?.[0].recordBaseRevision).toBe('revision-created');
    expect(store.confirmedRecords.value).toHaveLength(4);
    expect(store.confirmedRecords.value.find(record => record.id === 'record-created')?.recordRevision).toBe('revision-next');
  });

  it('preserves local confirmed state when revision conflicts or acknowledgements are incomplete', async () => {
    const { useReviewStore } = await import('./useReviewStore');
    const store = useReviewStore();
    await store.setCurrentTask({ id: 'task-context', formId: 'FORM-CONTEXT', currentNode: 'jd', components: [] } as never);
    const payload = { type: 'batch' as const, annotations: [], cloudAnnotations: [], rectAnnotations: [], measurements: [], note: 'local' };
    const own = { ...payload, id: 'record-created', confirmedAt: 1, taskId: 'task-context', formId: 'FORM-CONTEXT', currentNode: 'jd', operatorId: 'checker-1', recordRevision: 'revision-old' };
    store.confirmedRecords.value = [own];
    reviewRecordCreateMock.mockRejectedValueOnce(new Error('确认记录已更新或删除，请刷新后核对本地修改再保存'));
    await expect(store.addConfirmedRecord(payload)).rejects.toThrow('确认记录已更新或删除');
    expect(store.confirmedRecords.value[0]).toEqual(own);
    for (const revision of [undefined, 'revision-old']) {
      reviewRecordCreateMock.mockImplementationOnce(async data => ({ success: true, record: { ...data, id: 'record-created', confirmedAt: 2,
        recordRevision: revision, currentNode: 'jd', operatorId: 'checker-1' } }));
      await expect(store.addConfirmedRecord(payload)).rejects.toThrow('不能确认保存成功');
      expect(store.confirmedRecords.value[0]).toEqual(own);
    }
  });

  it('discards cloud load and save responses after task activation changes', async () => {
    const { useReviewStore } = await import('./useReviewStore');
    const store = useReviewStore();
    await store.setCurrentTask({ id: 'A', formId: 'F-A', currentNode: 'sj', components: [] } as never);
    let finishSave!: (value: unknown) => void;
    reviewRecordCreateMock.mockImplementation(() => new Promise(resolve => { finishSave = resolve; }));
    const saving = store.addConfirmedRecord({ type: 'batch', annotations: [], cloudAnnotations: [], rectAnnotations: [], measurements: [], note: '' });
    let finishLoad!: (value: unknown) => void;
    reviewRecordGetByTaskIdMock.mockImplementationOnce(() => new Promise(resolve => { finishLoad = resolve; }));
    const loading = store.loadConfirmedRecords('A');
    await store.setCurrentTask({ id: 'B', formId: 'F-B', currentNode: 'sj', components: [] } as never);
    finishSave({ success: true, record: { id: 'A-saved', confirmedAt: 1 } });
    await expect(saving).rejects.toThrow('未导入当前任务');
    finishLoad({ success: true, records: [{ id: 'A-loaded', taskId: 'A', formId: 'F-A', annotations: [], cloudAnnotations: [], rectAnnotations: [], measurements: [] }] });
    await loading;
    expect(store.currentTask.value?.id).toBe('B');
    expect(store.confirmedRecords.value).toEqual([]);
    expect(store.error.value).toBeNull();
  });

  it('loadConfirmedRecords 会带当前 formId 查询确认记录', async () => {
    const { useReviewStore } = await import('./useReviewStore');
    const store = useReviewStore();

    await store.setCurrentTask({
      id: 'task-form-scope',
      formId: 'FORM-SCOPE',
      title: '带 formId 的任务',
      description: 'desc',
      modelName: 'Demo',
      status: 'in_review',
      priority: 'medium',
      requesterId: 'SJ',
      requesterName: 'SJ',
      checkerId: 'JH',
      checkerName: 'JH',
      approverId: 'SH',
      approverName: 'SH',
      components: [],
      attachments: [],
      createdAt: 1710000000000,
      updatedAt: 1710000000000,
      currentNode: 'jd',
    } as never);

    expect(reviewRecordGetByTaskIdMock).toHaveBeenCalledWith('task-form-scope', {
      formId: 'FORM-SCOPE',
    });
  });

  it('scoped 查询为空时会回退到 task 级确认记录以兼容历史数据', async () => {
    reviewRecordGetByTaskIdMock
      .mockResolvedValueOnce({ success: true, records: [] })
      .mockResolvedValueOnce({
        success: true,
        records: [
          {
            id: 'record-unbound',
            taskId: 'task-form-fallback',
            formId: '',
            type: 'batch',
            annotations: [{ id: 'anno-unbound', title: '历史批注' }],
            cloudAnnotations: [],
            rectAnnotations: [],
            obbAnnotations: [],
            measurements: [
              {
                id: 'measure-unbound',
                kind: 'distance',
                origin: { entityId: 'o:24381_145018:0', worldPos: [0, 0, 0] },
                target: { entityId: '24381_145019', worldPos: [1, 0, 0] },
                visible: true,
                createdAt: 1710000000100,
              },
            ],
            confirmedAt: 1710000000100,
            note: '历史无 formId 记录',
          },
          {
            id: 'record-other-form',
            taskId: 'task-form-fallback',
            formId: 'FORM-OTHER',
            type: 'batch',
            annotations: [{ id: 'anno-other', title: '其他表单批注' }],
            cloudAnnotations: [],
            rectAnnotations: [],
            obbAnnotations: [],
            measurements: [],
            confirmedAt: 1710000000200,
            note: '其他表单记录',
          },
        ],
      });

    const { useReviewStore } = await import('./useReviewStore');
    const store = useReviewStore();

    await store.setCurrentTask({
      id: 'task-form-fallback',
      formId: 'FORM-CURRENT',
      title: '需要兼容历史记录的任务',
      description: 'desc',
      modelName: 'Demo',
      status: 'in_review',
      priority: 'medium',
      requesterId: 'SJ',
      requesterName: 'SJ',
      checkerId: 'JH',
      checkerName: 'JH',
      approverId: 'SH',
      approverName: 'SH',
      components: [],
      attachments: [],
      createdAt: 1710000000000,
      updatedAt: 1710000000000,
      currentNode: 'jd',
    } as never);

    expect(reviewRecordGetByTaskIdMock).toHaveBeenNthCalledWith(1, 'task-form-fallback', {
      formId: 'FORM-CURRENT',
    });
    expect(reviewRecordGetByTaskIdMock).toHaveBeenNthCalledWith(2, 'task-form-fallback', {
      formId: undefined,
    });
    expect(store.sortedConfirmedRecords.value).toHaveLength(1);
    expect(store.sortedConfirmedRecords.value[0]).toEqual(expect.objectContaining({
      id: 'record-unbound',
      measurements: [
        expect.objectContaining({ id: 'measure-unbound' }),
      ],
    }));
    expect(store.sortedConfirmedRecords.value.map((record) => record.id)).not.toContain('record-other-form');
  });

  it('/history 失败不会清空已恢复的确认记录', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    reviewRecordGetByTaskIdMock.mockResolvedValueOnce({
      success: true,
      records: [
        {
          id: 'record-1',
          taskId: 'task-history-timeout',
          formId: 'FORM-HISTORY-TIMEOUT',
          type: 'batch',
          annotations: [{ id: 'anno-1', title: '确认批注' }],
          cloudAnnotations: [],
          rectAnnotations: [],
          obbAnnotations: [],
          measurements: [],
          confirmedAt: 1710000000100,
          note: 'history timeout should not clear this',
        },
      ],
    });
    reviewTaskGetHistoryMock.mockRejectedValueOnce(new Error('GET /history 超时'));

    const { useReviewStore } = await import('./useReviewStore');
    const store = useReviewStore();

    await store.setCurrentTask({
      id: 'task-history-timeout',
      formId: 'FORM-HISTORY-TIMEOUT',
      title: '历史超时任务',
      description: 'desc',
      modelName: 'Demo',
      status: 'in_review',
      priority: 'medium',
      requesterId: 'SJ',
      requesterName: 'SJ',
      checkerId: 'JH',
      checkerName: 'JH',
      approverId: 'SH',
      approverName: 'SH',
      components: [],
      attachments: [],
      createdAt: 1710000000000,
      updatedAt: 1710000000000,
      currentNode: 'jd',
    } as never);
    await Promise.resolve();

    expect(store.confirmedRecordCount.value).toBe(1);
    expect(store.sortedConfirmedRecords.value[0]).toEqual(expect.objectContaining({
      id: 'record-1',
      formId: 'FORM-HISTORY-TIMEOUT',
    }));
    expect(warnSpy).toHaveBeenCalledWith(
      '[ReviewStore] Failed to load review history:',
      expect.any(Error),
    );
    warnSpy.mockRestore();
  });

  it('prepareExternalWorkflowAction 会先保存待确认批注，再按 PMS action 调用 workflow/verify', async () => {
    readPersistedEmbedModeParamsMock.mockReturnValue({
      formId: 'FORM-248',
      userId: 'checker-1',
      workflowRole: 'jd',
      userToken: 'token-248',
    });
    resolveTrustedEmbedIdentityMock.mockReturnValue({
      formId: 'FORM-248',
      userId: 'checker-1',
      workflowRole: 'jd',
    });

    const { useToolStore } = await import('./useToolStore');
    const { useReviewStore } = await import('./useReviewStore');
    const toolStore = useToolStore();
    const store = useReviewStore();

    toolStore.clearAll();
    toolStore.addAnnotation({
      id: 'anno-rus-248', formId: 'FORM-248',
      entityId: 'entity-1',
      worldPos: [0, 0, 0],
      visible: true,
      glyph: '1',
      title: '需要驳回处理的批注',
      description: '',
      createdAt: 1710000000400,
    });

    await store.setCurrentTask({
      id: 'task-rus-248',
      formId: 'FORM-248',
      title: 'RUS-248',
      description: 'desc',
      modelName: 'Demo',
      status: 'in_review',
      priority: 'medium',
      requesterId: 'designer-1',
      requesterName: 'Designer',
      checkerId: 'checker-1',
      checkerName: 'Checker',
      reviewerId: 'checker-1',
      reviewerName: 'Checker',
      approverId: 'approver-1',
      approverName: 'Approver',
      components: [],
      attachments: [],
      createdAt: 1710000000000,
      updatedAt: 1710000000000,
      currentNode: 'jd',
    } as never);

    const result = await store.prepareExternalWorkflowAction({
      formId: 'FORM-248',
      action: 'return',
    });

    expect(reviewRecordCreateMock).toHaveBeenCalledWith(expect.objectContaining({
      taskId: 'task-rus-248',
      formId: 'FORM-248',
      type: 'batch',
      note: 'PMS workflow_pre_action 自动保存',
      annotations: [expect.objectContaining({ id: 'anno-rus-248' })],
    }));
    expect(reviewVerifyWorkflowMock).toHaveBeenCalledWith({
      formId: 'FORM-248',
      token: 'token-248',
      action: 'return',
      actor: {
        id: 'checker-1',
        name: 'checker-1',
        roles: 'jd',
      },
      metadata: {
        source: 'pms.workflow_pre_action',
        externalAction: 'return',
      },
    });
    expect(result).toEqual(expect.objectContaining({
      ok: true,
      action: 'return',
      saveOk: true,
      verifyPassed: true,
      recommendedAction: 'proceed',
      message: '允许驳回',
      annotationCheck: expect.objectContaining({
        summary: expect.objectContaining({ open: 1 }),
      }),
    }));
  });

  it('已提交的退回不因任务刷新失败或旧列表变成失败或旧节点；真正失败不报成功', async () => {
    const identity = { formId: 'FORM-COMMIT', userId: 'JH', workflowRole: 'jd' };
    readPersistedEmbedModeParamsMock.mockReturnValue({ ...identity, userToken: 'test-token' });
    resolveTrustedEmbedIdentityMock.mockReturnValue(identity);
    const { useReviewStore } = await import('./useReviewStore');
    const store = useReviewStore();
    const task = { id: 'task-commit', formId: identity.formId, currentNode: 'jd', status: 'submitted', requesterId: 'SJ', components: [] };
    reviewTaskArray.value = [task];
    await store.setCurrentTask(task as never);
    const change = { formId: identity.formId, action: 'return' as const };
    const receipt = {
      code: 200, message: '流转已提交，详情暂不可用',
      data: { taskId: task.id, currentNode: 'sj', taskStatus: 'draft', detailsUnavailable: true },
    };
    syncMutation.mockResolvedValueOnce(receipt);
    refreshTasks.mockRejectedValueOnce(new Error('刷新超时'));
    expect(await store.applyExternalWorkflowChange(change)).toMatchObject({
      ok: true, taskId: task.id, currentNode: 'sj', status: 'draft', detailsUnavailable: true,
    });
    expect(syncMutation).toHaveBeenCalledTimes(1);
    syncMutation.mockResolvedValueOnce({ ...receipt, data: { ...receipt.data, detailsUnavailable: false } });
    expect(await store.applyExternalWorkflowChange(change)).toMatchObject({
      ok: true, currentNode: 'sj', status: 'draft',
    });
    syncMutation.mockRejectedValueOnce(new Error('事务已回滚'));
    expect(await store.applyExternalWorkflowChange(change)).toEqual({ ok: false, error: '事务已回滚' });
    expect(syncMutation).toHaveBeenCalledTimes(3);
    expect(refreshTasks).toHaveBeenCalledTimes(2);
  });

  it('resolves currentTask from userStore.reviewTasks when currentTask is null on external actions', async () => {
    readPersistedEmbedModeParamsMock.mockReturnValue({
      formId: 'FORM-NEW',
      userId: 'SJ',
      workflowRole: 'sj',
      userToken: 'tok-new',
    });
    resolveTrustedEmbedIdentityMock.mockReturnValue({
      formId: 'FORM-NEW',
      userId: 'SJ',
      workflowRole: 'sj',
    });
    reviewVerifyWorkflowMock.mockResolvedValue({
      code: 200,
      message: 'ok',
      data: { passed: true, action: 'active', recommendedAction: 'proceed', reason: 'ok' },
    });
    reviewTaskArray.value = [
      { id: 'task-new', formId: 'FORM-NEW', currentNode: 'sj', checkerId: 'JH', components: [] },
    ];
    const { useReviewStore } = await import('./useReviewStore');
    const store = useReviewStore();
    await store.setCurrentTask(null);
    const pre = await store.prepareExternalWorkflowAction({ formId: 'FORM-NEW', action: 'active' });
    expect(pre.ok).toBe(true);
    expect(store.currentTask.value?.id).toBe('task-new');
  });

  it('applyPolledReviewTask keeps currentTask reference when node, status, and returnReason are unchanged (#211)', async () => {
    const { useReviewStore } = await import('./useReviewStore');
    const store = useReviewStore();
    await store.setCurrentTask({
      id: 'task-poll-stable',
      formId: 'FORM-POLL-STABLE',
      title: '轮询不变任务',
      description: '',
      modelName: 'Demo',
      status: 'in_review',
      priority: 'medium',
      requesterId: 'SJ',
      requesterName: 'SJ',
      checkerId: 'JH',
      checkerName: 'JH',
      approverId: 'SH',
      approverName: 'SH',
      components: [],
      attachments: [],
      createdAt: 1710000000000,
      updatedAt: 1710000000000,
      currentNode: 'jd',
    } as never);

    const before = store.currentTask.value;
    expect(before).not.toBeNull();

    store.applyPolledReviewTask({
      id: 'task-poll-stable',
      currentNode: 'jd',
      status: 'in_review',
    });
    expect(store.currentTask.value).toBe(before);

    store.applyPolledReviewTask({
      id: 'task-poll-stable',
      currentNode: 'sh',
      status: 'in_review',
    });
    expect(store.currentTask.value).not.toBe(before);
    expect(store.currentTask.value?.currentNode).toBe('sh');
    expect(store.currentTask.value?.status).toBe('in_review');
  });
});
