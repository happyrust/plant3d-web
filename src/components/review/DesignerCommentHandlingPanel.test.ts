import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, createApp, h, nextTick, ref } from 'vue';

import { UserRole, type ReviewTask } from '@/types/auth';

const currentTaskRef = ref<ReviewTask | null>(null);
const returnedTasksRef = ref<ReviewTask[]>([]);
const tasksLoadingRef = ref(false);
const tasksErrorRef = ref<string | null>(null);
const confirmedRecordsRef = ref<unknown[]>([]);
const annotationsRef = ref<any[]>([]);
const cloudAnnotationsRef = ref<any[]>([]);
const rectAnnotationsRef = ref<any[]>([]);
const obbAnnotationsRef = ref<any[]>([]);
const measurementsRef = ref<any[]>([]);
const xeokitDistanceMeasurementsRef = ref<any[]>([]);
const xeokitAngleMeasurementsRef = ref<any[]>([]);
const activeAnnotationIdRef = ref<string | null>(null);
const activeCloudAnnotationIdRef = ref<string | null>(null);
const activeRectAnnotationIdRef = ref<string | null>(null);
const activeObbAnnotationIdRef = ref<string | null>(null);
const annotationProcessingEntryTargetRef = ref<any>(null);
const confirmedRecordsRestorerOptions: any[] = [];

const loadReviewTasksMock = vi.fn(async () => undefined);
const setCurrentTaskMock = vi.fn(async (task: ReviewTask | null) => {
  currentTaskRef.value = task;
});
const addConfirmedRecordMock = vi.fn(async () => 'record-1');
const restoreConfirmedRecordsIntoSceneMock = vi.fn(async () => undefined);
const ensurePanelAndActivateMock = vi.fn();
const emitCommandMock = vi.fn();
const emitToastMock = vi.fn();
const showModelByRefnosWithAckMock = vi.fn(async () => ({ ok: [], fail: [], error: null }));
const flyToClassicMeasurementMock = vi.fn();
const flyToXeokitMeasurementMock = vi.fn();
const syncFromStoreMock = vi.fn();
const clearDraftDataByPayloadMock = vi.fn();
const submitTaskToNextNodeMock = vi.fn(async () => undefined);
const notifyParentWorkflowActionMock = vi.fn<(...args: unknown[]) => boolean>(() => false);
const reviewAnnotationCheckMock = vi.fn<(...args: unknown[]) => Promise<{
  success: boolean;
  data: {
    passed: boolean;
    recommendedAction: string;
    currentNode: string;
    summary: {
      total: number;
      open: number;
      pendingReview: number;
      approved: number;
      rejected: number;
    };
    blockers: unknown[];
    message: string;
  };
}>>(async () => ({
    success: true,
    data: {
      passed: true,
      recommendedAction: 'submit',
      currentNode: 'sj',
      summary: {
        total: 0,
        open: 0,
        pendingReview: 0,
        approved: 0,
        rejected: 0,
      },
      blockers: [],
      message: 'ok',
    },
  }));
const persistenceState = new Map<string, unknown>();
const persistenceStorageKeys: string[] = [];
const activeUnmounts: (() => void)[] = [];

function setExternalEntryTarget(target: {
  annotationId: string;
  annotationType: 'text' | 'cloud' | 'rect' | 'obb';
  formId?: string | null;
}) {
  annotationProcessingEntryTargetRef.value = {
    ...target,
    requestedAt: Date.now(),
  };
}

vi.mock('./confirmedRecordsRestore', () => ({
  createConfirmedRecordsRestorer: (options: unknown) => {
    confirmedRecordsRestorerOptions.push(options);
    return {
      currentTaskRecords: computed(() => confirmedRecordsRef.value as any[]),
      sceneRecords: computed(() => confirmedRecordsRef.value as any[]),
      modelVersionGroups: computed(() => []),
      activeModelGroup: computed(() => undefined),
      selectModelVersionGroup: vi.fn(),
      lastRestoredSceneKey: ref<string | null>(null),
      restoreError: ref<string | null>(null),
      restoring: ref(false),
      cancelPendingRestore: vi.fn(),
      restoreConfirmedRecordsIntoScene: restoreConfirmedRecordsIntoSceneMock,
    };
  },
}));

vi.mock('./annotationProcessingEntry', () => ({
  useAnnotationProcessingEntryTarget: () => computed(() => annotationProcessingEntryTargetRef.value),
  clearAnnotationProcessingEntryTarget: () => {
    annotationProcessingEntryTargetRef.value = null;
  },
}));

vi.mock('./ReviewCommentsTimeline.vue', () => ({
  default: {
    name: 'ReviewCommentsTimelineStub',
    props: {
      designerOnly: { type: Boolean, default: false },
      composerSubmitLabel: { type: String, default: '' },
      annotationLabel: { type: String, default: '' },
      showActionComposer: { type: Boolean, default: true },
    },
    template: '<div data-testid="timeline-stub" :data-show-action-composer="String(showActionComposer)">{{ designerOnly ? "designerOnly" : "review" }}|{{ composerSubmitLabel }}|{{ annotationLabel }}</div>',
  },
}));

vi.mock('./AnnotationDecisionForm.vue', () => ({
  default: {
    name: 'AnnotationDecisionFormStub',
    props: {
      annotationType: { type: String, default: null },
      annotationId: { type: String, default: null },
    },
    emits: ['review-action-completed'],
    template: '<button data-testid="decision-form-stub" @click="$emit(\'review-action-completed\', { action: \'fixed\', annotationType, annotationId, state: { resolutionStatus: \'fixed\' } })">保存并处理下一条</button>',
  },
}));

vi.mock('./TaskReviewDetail.vue', () => ({
  default: {
    name: 'TaskReviewDetailStub',
    template: '<div data-testid="task-review-detail-stub"></div>',
  },
}));

vi.mock('./workflowBridge', () => ({
  notifyParentWorkflowAction: (...args: unknown[]) => notifyParentWorkflowActionMock(...args),
}));

vi.mock('@/composables/useDockApi', () => ({
  ensurePanelAndActivate: ensurePanelAndActivateMock,
}));

vi.mock('@/composables/useNavigationStatePersistence', () => ({
  useNavigationStatePersistence: (storageKey: string) => {
    persistenceStorageKeys.push(storageKey);
    return {
      bindRef: (key: string, target: { value: unknown }, defaultValue: unknown) => {
        target.value = persistenceState.has(key) ? persistenceState.get(key) : defaultValue;
      },
      saveValue: (key: string, value: unknown) => {
        persistenceState.set(key, value);
      },
      getValue: (key: string, defaultValue: unknown) => persistenceState.get(key) ?? defaultValue,
    };
  },
}));

vi.mock('@/composables/useReviewStore', () => ({
  useReviewStore: () => ({
    currentTask: currentTaskRef,
    sortedConfirmedRecords: computed(() => confirmedRecordsRef.value as any[]),
    setCurrentTask: setCurrentTaskMock,
    addConfirmedRecord: addConfirmedRecordMock,
  }),
}));

vi.mock('@/composables/useToolStore', () => ({
  useToolStore: () => ({
    annotations: annotationsRef,
    cloudAnnotations: cloudAnnotationsRef,
    rectAnnotations: rectAnnotationsRef,
    obbAnnotations: obbAnnotationsRef,
    measurements: measurementsRef,
    xeokitDistanceMeasurements: xeokitDistanceMeasurementsRef,
    xeokitAngleMeasurements: xeokitAngleMeasurementsRef,
    allXeokitMeasurements: computed(() => [
      ...xeokitDistanceMeasurementsRef.value,
      ...xeokitAngleMeasurementsRef.value,
    ]),
    activeAnnotationId: activeAnnotationIdRef,
    activeCloudAnnotationId: activeCloudAnnotationIdRef,
    activeRectAnnotationId: activeRectAnnotationIdRef,
    activeObbAnnotationId: activeObbAnnotationIdRef,
    activeMeasurementId: ref<string | null>(null),
    activeXeokitMeasurementId: ref<string | null>(null),
    getAnnotationComments: vi.fn(() => []),
    clearAll: vi.fn(),
    clearDraftDataByPayload: clearDraftDataByPayloadMock,
    updateAnnotationSeverity: vi.fn(),
    // ADR-0050 关联失效解析（useAnnotationBindingResolve）按类型取记录
    getAnnotationRecordsByType: (type: 'text' | 'cloud' | 'rect' | 'obb') => {
      if (type === 'text') return annotationsRef.value;
      if (type === 'cloud') return cloudAnnotationsRef.value;
      if (type === 'rect') return rectAnnotationsRef.value;
      return obbAnnotationsRef.value;
    },
  }),
  getAnnotationRefnos: (annotation: { refnos?: string[]; refno?: string }) => annotation.refnos ?? (annotation.refno ? [annotation.refno] : []),
  deriveCloudBindings: (annotation: { bindings?: unknown[]; refnos?: string[]; objectIds?: string[]; anchorRefno?: string; createdAt?: number }) => (
    annotation.bindings?.length
      ? annotation.bindings
      : [
        ...(annotation.anchorRefno ? [{ refno: annotation.anchorRefno, role: 'anchor', createdAt: annotation.createdAt ?? 0 }] : []),
        ...(annotation.refnos ?? annotation.objectIds ?? []).map((refno) => ({ refno, role: 'member', createdAt: annotation.createdAt ?? 0 })),
      ]
  ),
  getCloudMemberRefnos: (annotation: { bindings?: { refno: string; role: string }[]; refnos?: string[]; objectIds?: string[] }) => (
    annotation.bindings?.length
      ? annotation.bindings.filter((binding) => binding.role === 'member').map((binding) => binding.refno)
      : annotation.refnos ?? annotation.objectIds ?? []
  ),
  // 2026-09-14 ADR-0049 四类统一：workspace model 改用这两条通用入口（与上面 cloud 版同一套简化语义）
  deriveAnnotationBindings: (
    type: 'text' | 'cloud' | 'rect' | 'obb',
    annotation: { bindings?: unknown[]; refno?: string; refnos?: string[]; objectIds?: string[]; anchorRefno?: string; createdAt?: number },
  ) => {
    if (Array.isArray(annotation.bindings)) return annotation.bindings;
    const createdAt = annotation.createdAt ?? 0;
    const memberRefnos = annotation.refnos ?? (annotation.refno ? [annotation.refno] : annotation.objectIds) ?? [];
    const anchorRefno = type === 'cloud'
      ? annotation.anchorRefno
      : (type === 'text' ? (annotation.refno ?? annotation.refnos?.[0]) : undefined);
    return [
      ...(anchorRefno ? [{ refno: anchorRefno, role: 'anchor', createdAt }] : []),
      ...memberRefnos.map((refno) => ({ refno, role: 'member', createdAt })),
    ];
  },
  getAnnotationMemberRefnos: (
    _type: 'text' | 'cloud' | 'rect' | 'obb',
    annotation: { bindings?: { refno: string; role: string }[]; refno?: string; refnos?: string[]; objectIds?: string[] },
  ) => (
    Array.isArray(annotation.bindings)
      ? annotation.bindings.filter((binding) => binding.role === 'member').map((binding) => binding.refno)
      : annotation.refnos ?? (annotation.refno ? [annotation.refno] : annotation.objectIds) ?? []
  ),
}));

vi.mock('@/composables/useUserStore', () => ({
  useUserStore: () => ({
    currentUser: ref({ id: 'designer-1', name: '设计甲', role: UserRole.DESIGNER }),
    returnedInitiatedTasks: returnedTasksRef,
    loading: tasksLoadingRef,
    error: tasksErrorRef,
    loadReviewTasks: loadReviewTasksMock,
    submitTaskToNextNode: submitTaskToNextNodeMock,
  }),
}));

vi.mock('@/composables/useViewerContext', () => ({
  useViewerContext: () => ({
    viewerRef: ref({}),
    tools: ref({
      flyToMeasurement: flyToClassicMeasurementMock,
      syncFromStore: syncFromStoreMock,
    }),
    xeokitMeasurementTools: ref({
      flyToMeasurement: flyToXeokitMeasurementMock,
    }),
  }),
  showModelByRefnosWithAck: showModelByRefnosWithAckMock,
  waitForViewerReady: vi.fn(async () => true),
}));

vi.mock('@/api/reviewApi', () => ({
  reviewAnnotationCheck: (...args: unknown[]) => reviewAnnotationCheckMock(...args),
  getReviewAnnotationCheckFromError: vi.fn(() => undefined),
  reviewTaskGetById: vi.fn(async () => ({ success: false })),
  reviewCommentGetByAnnotation: vi.fn(async () => ({ success: true, comments: [] })),
}));

const syncAnnotationReviewStatesMock = vi.fn(async (_options: unknown) => ({ ok: true, appliedCount: 0, totalCount: 0 }));
vi.mock('@/composables/useAnnotationReviewStateSync', () => ({
  syncAnnotationReviewStates: (options: unknown) => syncAnnotationReviewStatesMock(options),
}));

vi.mock('@/ribbon/commandBus', () => ({
  emitCommand: emitCommandMock,
}));

vi.mock('@/ribbon/toastBus', () => ({
  emitToast: emitToastMock,
}));

type RoRecord = { callback: ResizeObserverCallback; elements: Element[] };
let roRegistry: RoRecord[] = [];

class MockResizeObserver {
  private record: RoRecord;
  constructor(cb: ResizeObserverCallback) {
    this.record = { callback: cb, elements: [] };
    roRegistry.push(this.record);
  }
  observe(el: Element) { this.record.elements.push(el); }
  disconnect() {
    this.record.elements = [];
    roRegistry = roRegistry.filter((r) => r !== this.record);
  }
  unobserve(el: Element) {
    this.record.elements = this.record.elements.filter((x) => x !== el);
  }
}

function fireContainerResize(target: Element, width: number) {
  for (const r of roRegistry) {
    if (!r.elements.includes(target)) continue;
    r.callback(
      [{ target, contentRect: { width, height: 800 } } as unknown as ResizeObserverEntry],
      {} as ResizeObserver,
    );
  }
}

function createTask(overrides: Partial<ReviewTask> = {}): ReviewTask {
  return {
    id: 'task-designer-1',
    formId: 'FORM-1001',
    title: 'BOX1 审核单',
    description: '我发起的校审单说明',
    modelName: '主装置模型',
    status: 'draft',
    priority: 'high',
    requesterId: 'designer-1',
    requesterName: '设计甲',
    checkerId: 'checker-1',
    checkerName: '校核甲',
    approverId: 'approver-1',
    approverName: '审核甲',
    reviewerId: 'checker-1',
    reviewerName: '校核甲',
    components: [
      { id: 'comp-1', name: 'BRAN 管道构件', refNo: '24381_145018', type: 'BRAN' },
    ],
    attachments: [
      {
        id: 'att-1',
        name: '设计说明.pdf',
        url: 'https://example.com/design.pdf',
        uploadedAt: new Date('2026-04-21T09:30:00+08:00').getTime(),
      },
    ],
    createdAt: new Date('2026-04-20T09:00:00+08:00').getTime(),
    updatedAt: new Date('2026-04-21T09:00:00+08:00').getTime(),
    dueDate: new Date('2026-04-25T00:00:00+08:00').getTime(),
    currentNode: 'sj',
    returnReason: '请先处理批注',
    workflowHistory: [
      {
        node: 'jd',
        action: 'return',
        operatorId: 'checker-1',
        operatorName: '校核甲',
        comment: '请先处理批注',
        timestamp: new Date('2026-04-21T08:30:00+08:00').getTime(),
      },
    ],
    ...overrides,
  };
}

async function flushUi() {
  await vi.dynamicImportSettled();
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

async function mountPanel() {
  const { default: DesignerCommentHandlingPanel } = await import('./DesignerCommentHandlingPanel.vue');
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({
    render: () => h(DesignerCommentHandlingPanel),
  });
  app.mount(host);
  await flushUi();
  let isUnmounted = false;
  const unmount = () => {
    if (isUnmounted) return;
    isUnmounted = true;
    app.unmount();
    host.remove();
  };
  activeUnmounts.push(unmount);
  return {
    unmount,
  };
}

describe('DesignerCommentHandlingPanel', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    sessionStorage.clear();
    persistenceState.clear();
    persistenceStorageKeys.length = 0;
    annotationProcessingEntryTargetRef.value = null;
    confirmedRecordsRestorerOptions.length = 0;
    currentTaskRef.value = null;
    returnedTasksRef.value = [createTask()];
    tasksLoadingRef.value = false;
    tasksErrorRef.value = null;
    confirmedRecordsRef.value = [];
    annotationsRef.value = [
      {
        id: 'annot-open',
        title: '待处理批注',
        description: '先处理这条返回批注',
        createdAt: 10,
        visible: true,
        refnos: ['24381_145018'],
        formId: 'FORM-1001',
        reviewState: undefined,
      },
      {
        id: 'annot-other-form',
        title: '其他单据批注',
        description: '这条批注属于别的单据',
        createdAt: 20,
        visible: true,
        refnos: ['24381_145019'],
        formId: 'FORM-2002',
        reviewState: undefined,
      },
    ];
    cloudAnnotationsRef.value = [];
    rectAnnotationsRef.value = [];
    obbAnnotationsRef.value = [];
    measurementsRef.value = [
      {
        id: 'measure-open',
        kind: 'distance',
        origin: { entityId: 'pipe-a', worldPos: [0, 0, 0] },
        target: { entityId: 'pipe-b', worldPos: [1, 0, 0] },
        visible: true,
        createdAt: 100,
        sourceAnnotationId: 'annot-open',
        sourceAnnotationType: 'text',
        formId: 'FORM-1001',
      },
    ];
    xeokitDistanceMeasurementsRef.value = [];
    xeokitAngleMeasurementsRef.value = [];
    activeAnnotationIdRef.value = null;
    activeCloudAnnotationIdRef.value = null;
    activeRectAnnotationIdRef.value = null;
    activeObbAnnotationIdRef.value = null;
    loadReviewTasksMock.mockClear();
    setCurrentTaskMock.mockClear();
    addConfirmedRecordMock.mockClear();
    restoreConfirmedRecordsIntoSceneMock.mockClear();
    ensurePanelAndActivateMock.mockClear();
    emitCommandMock.mockClear();
    emitToastMock.mockClear();
    showModelByRefnosWithAckMock.mockClear();
    clearDraftDataByPayloadMock.mockClear();
    submitTaskToNextNodeMock.mockClear();
    notifyParentWorkflowActionMock.mockClear();
    notifyParentWorkflowActionMock.mockReturnValue(false);
    syncAnnotationReviewStatesMock.mockClear();
    reviewAnnotationCheckMock.mockClear();
    reviewAnnotationCheckMock.mockResolvedValue({
      success: true,
      data: {
        passed: true,
        recommendedAction: 'submit',
        currentNode: 'sj',
        summary: {
          total: 0,
          open: 0,
          pendingReview: 0,
          approved: 0,
          rejected: 0,
        },
        blockers: [],
        message: 'ok',
      },
    });
  });

  afterEach(() => {
    activeUnmounts.splice(0).forEach((unmount) => unmount());
    document.body.innerHTML = '';
    sessionStorage.clear();
  });

  it('驳回任务恢复后默认进入批注列表页', async () => {
    currentTaskRef.value = createTask();

    const mounted = await mountPanel();

    expect(loadReviewTasksMock).toHaveBeenCalled();
    expect(document.querySelector('[data-testid="designer-comment-annotation-list"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="designer-comment-annotation-detail"]')).toBeNull();
    expect(document.querySelector('[data-testid="designer-comment-task-entry"]')).toBeNull();
    expect(document.body.textContent).toContain('批注表格');
    expect(document.body.textContent).toContain('待处理批注');
    expect(document.querySelector('[data-testid="review-attachment-preview-att-1"]')).not.toBeNull();
    expect(document.body.textContent).toContain('设计说明.pdf');
    expect(document.body.textContent).not.toContain('其他单据批注');

    mounted.unmount();
  });

  it('打开面板就按当前单据拉一次批注处理状态（内部任务带 taskId），任务切换再拉', async () => {
    // 09-22 真机：设计侧只有点开某条详情才单条拉，整页不请求 annotation-states，已同意的批注全显示待处理
    const task1 = createTask();
    currentTaskRef.value = task1;

    const mounted = await mountPanel();

    expect(syncAnnotationReviewStatesMock).toHaveBeenCalledTimes(1);
    expect(syncAnnotationReviewStatesMock).toHaveBeenLastCalledWith(expect.objectContaining({
      formId: 'FORM-1001',
      taskId: 'task-designer-1',
    }));
    const firstCall = syncAnnotationReviewStatesMock.mock.calls[0]?.[0] as { shouldApply?: () => boolean } | undefined;
    expect(typeof firstCall?.shouldApply).toBe('function');

    const task2 = createTask({ id: 'task-designer-2', formId: 'FORM-3003' });
    returnedTasksRef.value = [task1, task2];
    currentTaskRef.value = task2;
    await flushUi();

    expect(syncAnnotationReviewStatesMock).toHaveBeenCalledTimes(2);
    expect(syncAnnotationReviewStatesMock).toHaveBeenLastCalledWith(expect.objectContaining({
      formId: 'FORM-3003',
      taskId: 'task-designer-2',
    }));

    mounted.unmount();
  });

  it('外部嵌入（embed_landing_state 带 form_id）按 form 维度拉批注处理状态，不带 taskId', async () => {
    returnedTasksRef.value = [];
    currentTaskRef.value = null;
    sessionStorage.setItem('embed_landing_state', JSON.stringify({
      target: 'designer',
      formId: 'FORM-1001',
      primaryPanelId: 'designerCommentHandling',
      visiblePanelIds: ['designerCommentHandling'],
      restoreStatus: 'missing',
    }));

    const mounted = await mountPanel();

    expect(syncAnnotationReviewStatesMock).toHaveBeenCalledTimes(1);
    expect(syncAnnotationReviewStatesMock).toHaveBeenLastCalledWith(expect.objectContaining({
      formId: 'FORM-1001',
      taskId: undefined,
    }));

    mounted.unmount();
  });

  it('被动恢复到同 form_id 的任务时，即使任务尚未回到 sj 也默认显示批注列表', async () => {
    returnedTasksRef.value = [];
    currentTaskRef.value = createTask({
      status: 'submitted',
      currentNode: 'jd',
      returnReason: undefined,
      workflowHistory: [],
    });
    sessionStorage.setItem('embed_landing_state', JSON.stringify({
      target: 'designer',
      formId: 'FORM-1001',
      primaryPanelId: 'designerCommentHandling',
      visiblePanelIds: ['designerCommentHandling'],
    }));

    const mounted = await mountPanel();

    expect(document.querySelector('[data-testid="designer-comment-annotation-list"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="designer-comment-task-entry"]')).toBeNull();
    expect(document.body.textContent).toContain('待处理批注');
    expect(document.body.textContent).not.toContain('其他单据批注');

    mounted.unmount();
  });

  it('被动恢复未匹配内部任务但已有 form 级批注时直接显示批注列表', async () => {
    returnedTasksRef.value = [];
    currentTaskRef.value = null;
    sessionStorage.setItem('embed_landing_state', JSON.stringify({
      target: 'designer',
      formId: 'FORM-1001',
      primaryPanelId: 'designerCommentHandling',
      visiblePanelIds: ['designerCommentHandling'],
      restoreStatus: 'missing',
    }));

    const mounted = await mountPanel();

    expect(document.querySelector('[data-testid="designer-comment-annotation-list"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="designer-comment-task-entry"]')).toBeNull();
    expect(document.body.textContent).toContain('待处理批注');
    expect(document.body.textContent).not.toContain('其他单据批注');
    expect(confirmedRecordsRestorerOptions.at(-1)).toEqual(expect.objectContaining({
      skipClearOnEmpty: true,
    }));

    mounted.unmount();
  });

  it('嵌入页打开的单据不在退回列表里时，不自动切到别的退回单', async () => {
    // 2026-11-29 线上：SJ 打开一张已批准的单再点「打开批注单」，名下另有退回单，面板被带到了第一张退回单上
    returnedTasksRef.value = [createTask({ id: 'task-designer-other', formId: 'FORM-2002', title: 'BOX2 审核单' })];
    currentTaskRef.value = createTask({
      status: 'approved',
      currentNode: 'pz',
      returnReason: undefined,
      workflowHistory: [],
    });
    sessionStorage.setItem('embed_landing_state', JSON.stringify({
      target: 'designer',
      formId: 'FORM-1001',
      primaryPanelId: 'designerCommentHandling',
      visiblePanelIds: ['designerCommentHandling'],
    }));

    const mounted = await mountPanel();

    expect(setCurrentTaskMock).not.toHaveBeenCalled();
    expect(currentTaskRef.value?.formId).toBe('FORM-1001');
    expect(document.querySelector('[data-testid="designer-comment-annotation-list"]')).toBeTruthy();
    expect(document.body.textContent).toContain('待处理批注');
    expect(document.body.textContent).not.toContain('其他单据批注');

    mounted.unmount();
  });

  it('嵌入页打开的单据在退回列表里、当前还没有任务时，选中的是这张单而不是列表第一张', async () => {
    const first = createTask();
    const embedded = createTask({ id: 'task-designer-2', formId: 'FORM-2002', title: 'BOX2 审核单' });
    returnedTasksRef.value = [first, embedded];
    currentTaskRef.value = null;
    sessionStorage.setItem('embed_landing_state', JSON.stringify({
      target: 'designer',
      formId: 'FORM-2002',
      primaryPanelId: 'designerCommentHandling',
      visiblePanelIds: ['designerCommentHandling'],
    }));

    const mounted = await mountPanel();

    expect(setCurrentTaskMock).toHaveBeenCalledTimes(1);
    expect(setCurrentTaskMock).toHaveBeenLastCalledWith(embedded);

    mounted.unmount();
  });

  it('不是嵌入入口时，当前任务不在退回列表里仍自动选中第一张退回单', async () => {
    const returned = createTask();
    returnedTasksRef.value = [returned];
    currentTaskRef.value = createTask({
      id: 'task-designer-approved',
      formId: 'FORM-9009',
      status: 'approved',
      currentNode: 'pz',
      returnReason: undefined,
      workflowHistory: [],
    });

    const mounted = await mountPanel();

    expect(setCurrentTaskMock).toHaveBeenLastCalledWith(returned);

    mounted.unmount();
  });

  it('单击批注后在当前表格行内展开完整处理卡', async () => {
    currentTaskRef.value = createTask();

    const mounted = await mountPanel();
    const row = document.querySelector('[data-testid="annotation-table-row-annot-open"]') as HTMLElement;

    row.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await flushUi();

    expect(document.querySelector('[data-testid="designer-comment-annotation-list"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="annotation-inline-detail-card"]')).toBeTruthy();
    expect(document.body.textContent).toContain('designerOnly||文字批注 / 待处理批注');
    expect(document.body.textContent).toContain('测量证据');
    expect(document.body.textContent).toContain('确认当前数据');

    mounted.unmount();
  });

  it('再次单击同一行会收起详情并清空当前选择', async () => {
    currentTaskRef.value = createTask();

    const mounted = await mountPanel();
    const row = document.querySelector('[data-testid="annotation-table-row-annot-open"]') as HTMLElement;

    row.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await flushUi();
    row.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await flushUi();

    expect(document.querySelector('[data-testid="designer-comment-annotation-list"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="annotation-inline-detail-card"]')).toBeNull();
    expect(activeAnnotationIdRef.value).toBeNull();

    mounted.unmount();
  });

  it('当前任务切换后自动回到新任务的批注列表页', async () => {
    const task1 = createTask();
    const task2 = createTask({
      id: 'task-designer-2',
      formId: 'FORM-2002',
      title: 'BOX2 审核单',
    });
    returnedTasksRef.value = [task1, task2];
    currentTaskRef.value = task1;

    const mounted = await mountPanel();
    const row = document.querySelector('[data-testid="annotation-table-row-annot-open"]') as HTMLElement;

    row.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await flushUi();

    annotationsRef.value = [
      {
        id: 'annot-task-2',
        title: 'BOX2 批注',
        description: '任务二的批注',
        createdAt: 30,
        visible: true,
        refnos: ['24381_145099'],
        formId: 'FORM-2002',
        reviewState: undefined,
      },
    ];
    currentTaskRef.value = task2;
    await flushUi();

    expect(document.querySelector('[data-testid="designer-comment-annotation-list"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="annotation-inline-detail-card"]')).toBeNull();
    expect(document.body.textContent).toContain('BOX2 审核单');
    expect(document.body.textContent).toContain('BOX2 批注');

    mounted.unmount();
  });

  it('没有匹配驳回任务时显示任务页兜底', async () => {
    returnedTasksRef.value = [];
    const mounted = await mountPanel();

    expect(document.querySelector('[data-testid="designer-comment-task-entry"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="designer-comment-annotation-list"]')).toBeNull();
    expect(document.querySelector('[data-testid="designer-comment-annotation-detail"]')).toBeNull();
    expect(document.querySelector('[data-testid="designer-task-switcher-summary"]')?.textContent).toContain('暂无退回单据');
    expect(document.querySelector('[data-testid="designer-task-confirmation"]')).toBeNull();

    mounted.unmount();
  });

  it('退回单据加载失败时写明原因，点「重试」重新加载', async () => {
    returnedTasksRef.value = [];
    tasksErrorRef.value = '加载任务列表失败：网络连接超时';
    const mounted = await mountPanel();
    const entry = document.querySelector<HTMLElement>('[data-testid="designer-comment-task-entry"]');

    expect(entry?.textContent).toContain('退回单据加载失败');
    expect(document.querySelector('[data-testid="designer-task-load-error"]')?.textContent).toContain('网络连接超时');

    loadReviewTasksMock.mockClear();
    Array.from(entry!.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent?.includes('重试'))!.click();
    expect(loadReviewTasksMock).toHaveBeenCalledTimes(1);

    mounted.unmount();
  });

  it('顶部切换器列出全部退回单，选中另一张即切换当前任务', async () => {
    const task1 = createTask();
    const task2 = createTask({ id: 'task-designer-2', formId: 'FORM-2002', title: 'BOX2 审核单' });
    returnedTasksRef.value = [task1, task2];
    currentTaskRef.value = task1;

    const mounted = await mountPanel();
    const trigger = document.querySelector<HTMLButtonElement>('[data-testid="designer-task-switcher-trigger"]');
    expect(trigger?.textContent).toContain('退回单据 1 / 2 · 其余 1 张待处理');
    expect(trigger?.textContent).toContain('BOX1 审核单');

    trigger!.click();
    await flushUi();
    const option = document.querySelector<HTMLButtonElement>('[data-testid="designer-task-switcher-option-task-designer-2"]');
    expect(option).toBeTruthy();
    option!.click();
    await flushUi();

    expect(setCurrentTaskMock).toHaveBeenLastCalledWith(task2);
    expect(document.querySelector('[data-testid="designer-task-switcher-list"]')).toBeNull();

    mounted.unmount();
  });

  it('未匹配到 form_id 时仍按目标单据展开对应批注', async () => {
    annotationsRef.value = [
      {
        id: 'annot-orphan',
        title: '孤立批注',
        description: '找不到对应任务',
        createdAt: 30,
        visible: true,
        refnos: ['24381_149999'],
        formId: 'FORM-9999',
      },
      {
        id: 'annot-task-1',
        title: '当前任务批注',
        description: '不应被自动带入',
        createdAt: 10,
        visible: true,
        refnos: ['24381_145018'],
        formId: 'FORM-1001',
      },
    ];
    setExternalEntryTarget({
      annotationId: 'annot-orphan',
      annotationType: 'text',
      formId: 'FORM-9999',
    });

    const mounted = await mountPanel();

    expect(currentTaskRef.value).toBeNull();
    expect(document.querySelector('[data-testid="designer-comment-annotation-list"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="annotation-inline-detail-card"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="external-entry-unmatched-task"]')).toBeTruthy();
    expect(document.body.textContent).toContain('孤立批注');
    expect(document.body.textContent).toContain('designerOnly||文字批注 / 孤立批注');
    expect(document.body.textContent).not.toContain('当前任务批注');

    mounted.unmount();
  });

  it('默认只渲染统一批注单，不再提供卡片与表格切换', async () => {
    currentTaskRef.value = createTask();

    const mounted = await mountPanel();

    expect(document.querySelector('[data-testid="annotation-table-view"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="annotation-workspace-list"]')).toBeNull();
    expect(document.querySelector('[data-testid="designer-comment-annotation-list"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="annotation-list-view-mode-table"]')).toBeNull();
    expect(document.querySelector('[data-testid="annotation-list-view-mode-split"]')).toBeNull();

    mounted.unmount();
  });

  it('表格行单击选中批注并展开唯一详情', async () => {
    currentTaskRef.value = createTask();

    const mounted = await mountPanel();
    const row = document.querySelector<HTMLElement>('[data-testid="annotation-table-row-annot-open"]');
    expect(row).toBeTruthy();

    row!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await flushUi();

    expect(document.querySelector('[data-testid="designer-comment-annotation-list"]')).toBeTruthy();
    expect(document.querySelectorAll('[data-testid="annotation-inline-detail-card"]')).toHaveLength(1);
    expect(activeAnnotationIdRef.value).toBe('annot-open');

    mounted.unmount();
  });

  it('模型定位必须点击显式按钮且不会收起行内详情', async () => {
    currentTaskRef.value = createTask();

    const mounted = await mountPanel();
    const row = document.querySelector<HTMLElement>('[data-testid="annotation-table-row-annot-open"]');
    expect(row).toBeTruthy();

    row!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await flushUi();
    const locateButton = document.querySelector<HTMLElement>('[data-testid="annotation-detail-locate"]');
    expect(locateButton).toBeTruthy();
    locateButton!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushUi();

    expect(document.querySelector('[data-testid="annotation-inline-detail-card"]')).toBeTruthy();
    expect(showModelByRefnosWithAckMock).toHaveBeenCalled();
    expect(ensurePanelAndActivateMock).toHaveBeenCalledWith('viewer');

    mounted.unmount();
  });

  it('可直接从统一批注单展开已修改批注', async () => {
    currentTaskRef.value = createTask();
    annotationsRef.value = [
      {
        id: 'annot-pending',
        title: '待处理批注',
        description: '先处理这条返回批注',
        createdAt: 10,
        visible: true,
        refnos: ['24381_145018'],
        formId: 'FORM-1001',
        reviewState: undefined,
      },
      {
        id: 'annot-fixed',
        title: '已修改批注',
        description: '这条批注已经修改过',
        createdAt: 20,
        visible: true,
        refnos: ['24381_145020'],
        formId: 'FORM-1001',
        reviewState: {
          resolutionStatus: 'fixed',
          decisionStatus: 'pending',
          updatedAt: 1710000000000,
          history: [],
        },
      },
    ];

    const mounted = await mountPanel();
    document.querySelector<HTMLButtonElement>('[data-testid="designer-status-tab-all"]')!.click();
    await flushUi();
    const fixedRow = document.querySelector<HTMLElement>('[data-testid="annotation-table-row-annot-fixed"]');
    expect(fixedRow).toBeTruthy();
    fixedRow!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await flushUi();

    expect(document.querySelector('[data-testid="annotation-inline-detail-card"]')).toBeTruthy();
    expect(document.body.textContent).toContain('已修改批注');
    expect(document.body.textContent).toContain('designerOnly||文字批注 / 已修改批注');

    mounted.unmount();
  });

  it('设计侧再次提交前执行批注检查，通过后才提交任务', async () => {
    currentTaskRef.value = createTask();
    confirmedRecordsRef.value = [{
      annotations: [...annotationsRef.value],
      measurements: [...measurementsRef.value],
    }];

    const mounted = await mountPanel();

    const resubmitButton = Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.includes('流转回校对'));
    expect(resubmitButton).toBeTruthy();
    expect(resubmitButton?.disabled).toBe(false);

    resubmitButton?.click();
    await flushUi();

    expect(reviewAnnotationCheckMock).toHaveBeenCalledWith(expect.objectContaining({
      taskId: 'task-designer-1',
      formId: 'FORM-1001',
      currentNode: 'sj',
      intent: 'submit_next',
      includedTypes: ['text', 'cloud', 'rect', 'obb'],
    }));
    expect(submitTaskToNextNodeMock).toHaveBeenCalledWith('task-designer-1');

    mounted.unmount();
  });

  it('点击确认当前数据会写入确认记录、清理草稿并恢复场景确认态', async () => {
    currentTaskRef.value = createTask();

    const mounted = await mountPanel();
    const confirmButton = document.querySelector<HTMLButtonElement>('[data-testid="designer-confirm-button"]');
    expect(confirmButton).toBeTruthy();
    expect(confirmButton?.disabled).toBe(false);

    confirmButton!.click();
    await flushUi();

    expect(addConfirmedRecordMock).toHaveBeenCalledTimes(1);
    expect(addConfirmedRecordMock).toHaveBeenCalledWith(expect.objectContaining({
      annotations: [expect.objectContaining({ id: 'annot-open', formId: 'FORM-1001' })],
    }));
    expect(restoreConfirmedRecordsIntoSceneMock).toHaveBeenCalledWith(true);
    expect(emitToastMock).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining('确认数据已保存'),
      level: 'success',
    }));

    mounted.unmount();
  });

  it('外部流程嵌入模式下再次提交改为通知父窗口 workflow/sync active', async () => {
    notifyParentWorkflowActionMock.mockReturnValue(true);
    currentTaskRef.value = createTask();
    confirmedRecordsRef.value = [{
      annotations: [...annotationsRef.value],
      measurements: [...measurementsRef.value],
    }];

    const mounted = await mountPanel();

    const resubmitButton = Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.includes('流转回校对'));
    resubmitButton?.click();
    await flushUi();

    expect(reviewAnnotationCheckMock).toHaveBeenCalled();
    expect(notifyParentWorkflowActionMock).toHaveBeenCalledWith(expect.objectContaining({
      action: 'active',
      taskId: 'task-designer-1',
      formId: 'FORM-1001',
      source: 'designer-comment-handling-panel',
    }));
    expect(submitTaskToNextNodeMock).not.toHaveBeenCalled();

    mounted.unmount();
  });

  it('任务级确认区只渲染一次，固定在滚动区之外', async () => {
    currentTaskRef.value = createTask();

    const mounted = await mountPanel();
    const footer = document.querySelector('[data-testid="designer-task-confirmation"]');

    expect(document.querySelector('[data-testid="annotation-table-view"]')).toBeTruthy();
    expect(document.querySelectorAll('[data-testid="designer-task-confirmation"]')).toHaveLength(1);
    expect(document.querySelector('[data-testid="designer-comment-scroll"]')?.contains(footer)).toBe(false);
    expect(footer?.textContent).toContain('未确认');

    mounted.unmount();
  });

  it('单据没有任何批注时可直接流转，有未确认改动时写明原因', async () => {
    currentTaskRef.value = createTask();
    annotationsRef.value = [];
    measurementsRef.value = [];

    const mounted = await mountPanel();
    const resubmitButton = () => Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.includes('流转回校对'));

    expect(document.querySelector('[data-testid="annotation-table-empty"]')?.textContent).toContain('这张单没有需要处理的批注');
    expect(document.querySelector('[data-testid="designer-confirm-disabled-reason"]')?.textContent).toContain('没有未确认的改动');
    expect(document.querySelector('[data-testid="designer-resubmit-disabled-reason"]')).toBeNull();
    expect(resubmitButton()?.disabled).toBe(false);

    annotationsRef.value = [{
      id: 'annot-new',
      title: '新补的批注',
      description: '',
      createdAt: 40,
      visible: true,
      refnos: ['24381_145018'],
      formId: 'FORM-1001',
    }];
    await flushUi();

    expect(document.querySelector('[data-testid="designer-confirm-disabled-reason"]')).toBeNull();
    expect(document.querySelector('[data-testid="designer-resubmit-disabled-reason"]')?.textContent).toContain('还有未确认的改动');
    expect(resubmitButton()?.disabled).toBe(true);

    mounted.unmount();
  });

  it('顶栏显示退回来源与时间、不再显示草稿状态，退回意见单独成条', async () => {
    currentTaskRef.value = createTask();

    const mounted = await mountPanel();
    const taskBar = document.querySelector('[data-testid="designer-task-bar"]');

    expect(taskBar?.textContent).toContain('已退回');
    expect(taskBar?.textContent).not.toContain('草稿');
    expect(document.querySelector('[data-testid="designer-task-meta"]')?.textContent).toContain('（校核甲）');
    expect(document.querySelector('[data-testid="designer-task-meta"]')?.textContent).not.toContain('约');
    expect(document.querySelector('[data-testid="designer-return-opinion"]')?.textContent).toContain('请先处理批注');
    expect(document.querySelector('[data-testid="designer-state-1"]')).toBeNull();

    mounted.unmount();
  });

  it('没有 return 步时退回来源显示「—」，时间标「约」', async () => {
    currentTaskRef.value = createTask({ workflowHistory: [] });
    returnedTasksRef.value = [currentTaskRef.value];

    const mounted = await mountPanel();
    const meta = document.querySelector('[data-testid="designer-task-meta"]')?.textContent ?? '';

    expect(meta).toContain('退回自 —');
    expect(meta).toContain('约');

    mounted.unmount();
  });

  it('状态页签默认停在待处理，切到全部看到已处理的批注；进度按已处理计数', async () => {
    currentTaskRef.value = createTask();
    annotationsRef.value = [
      {
        id: 'annot-pending',
        title: '待处理批注',
        description: '',
        createdAt: 10,
        visible: true,
        refnos: ['24381_145018'],
        formId: 'FORM-1001',
      },
      {
        id: 'annot-fixed',
        title: '已修改批注',
        description: '',
        createdAt: 20,
        visible: true,
        refnos: ['24381_145020'],
        formId: 'FORM-1001',
        reviewState: { resolutionStatus: 'fixed', decisionStatus: 'pending', updatedAt: 1710000000000, history: [] },
      },
    ];

    const mounted = await mountPanel();

    expect(document.querySelector('[data-testid="designer-status-tab-pending"]')?.getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('[data-testid="annotation-table-row-annot-pending"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="annotation-table-row-annot-fixed"]')).toBeNull();
    expect(document.querySelector('[data-testid="designer-progress-count"]')?.textContent?.replace(/\s+/g, '')).toBe('1/2');
    expect(document.querySelector('[data-testid="annotation-table-summary-pending"]')).toBeNull();
    expect(document.querySelector('[data-testid="annotation-table-status-filter"]')).toBeNull();
    expect(document.querySelector('[data-testid="designer-pending-hint"]')?.textContent).toContain('还有 1 条待处理');

    document.querySelector<HTMLButtonElement>('[data-testid="designer-status-tab-all"]')!.click();
    await flushUi();

    expect(document.querySelector('[data-testid="annotation-table-row-annot-pending"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="annotation-table-row-annot-fixed"]')).toBeTruthy();

    mounted.unmount();
  });

  it('外部入口指向不在当前页签的批注时切到「全部」并展开它', async () => {
    currentTaskRef.value = createTask();
    annotationsRef.value = [
      {
        id: 'annot-pending',
        title: '待处理批注',
        description: '',
        createdAt: 10,
        visible: true,
        refnos: ['24381_145018'],
        formId: 'FORM-1001',
      },
      {
        id: 'annot-fixed',
        title: '已修改批注',
        description: '',
        createdAt: 20,
        visible: true,
        refnos: ['24381_145020'],
        formId: 'FORM-1001',
        reviewState: { resolutionStatus: 'fixed', decisionStatus: 'pending', updatedAt: 1710000000000, history: [] },
      },
    ];
    setExternalEntryTarget({ annotationId: 'annot-fixed', annotationType: 'text', formId: 'FORM-1001' });

    const mounted = await mountPanel();

    expect(document.querySelector('[data-testid="designer-status-tab-all"]')?.getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('[data-testid="annotation-inline-detail-card"]')?.textContent).toContain('已修改批注');

    mounted.unmount();
  });

  it('快速双击不会让已展开的行内详情再次收起', async () => {
    currentTaskRef.value = createTask();

    const mounted = await mountPanel();
    const row = document.querySelector<HTMLElement>('[data-testid="annotation-table-row-annot-open"]');
    row!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    row!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
    await flushUi();

    expect(document.querySelectorAll('[data-testid="annotation-inline-detail-card"]')).toHaveLength(1);
    expect(activeAnnotationIdRef.value).toBe('annot-open');

    mounted.unmount();
  });

  it('切换展开项时始终只挂载一条评论时间线', async () => {
    currentTaskRef.value = createTask();
    annotationsRef.value.push({
      id: 'annot-second',
      title: '第二条待处理批注',
      description: '用于验证唯一展开',
      createdAt: 30,
      visible: true,
      refnos: ['24381_145020'],
      formId: 'FORM-1001',
    });

    const mounted = await mountPanel();
    const firstRow = document.querySelector<HTMLElement>('[data-testid="annotation-table-row-annot-open"]');
    const secondRow = document.querySelector<HTMLElement>('[data-testid="annotation-table-row-annot-second"]');

    firstRow!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await flushUi();
    secondRow!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await flushUi();

    expect(document.querySelectorAll('[data-testid="timeline-stub"]')).toHaveLength(1);
    expect(document.body.textContent).toContain('文字批注 / 第二条待处理批注');

    mounted.unmount();
  });

  it('展开区先给处理表单；保存后自动展开下一条待处理，最后一条处理完焦点落到底栏', async () => {
    currentTaskRef.value = createTask();
    annotationsRef.value = [
      { id: 'annot-open', title: '待处理批注', description: '', createdAt: 10, visible: true, refnos: ['24381_145018'], formId: 'FORM-1001' },
      { id: 'annot-second', title: '第二条待处理批注', description: '', createdAt: 30, visible: true, refnos: ['24381_145020'], formId: 'FORM-1001' },
    ];
    const markFixed = (id: string) => {
      annotationsRef.value = annotationsRef.value.map((annotation) => (
        annotation.id === id
          ? { ...annotation, reviewState: { resolutionStatus: 'fixed', decisionStatus: 'pending', updatedAt: 1710000000000, history: [] } }
          : annotation
      ));
    };

    const mounted = await mountPanel();
    document.querySelector<HTMLElement>('[data-testid="annotation-table-row-annot-open"]')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await flushUi();

    expect(document.querySelector('[data-testid="decision-form-stub"]')).toBeTruthy();
    expect(document.querySelector<HTMLElement>('[data-testid="timeline-stub"]')?.dataset.showActionComposer).toBe('false');

    markFixed('annot-open');
    document.querySelector<HTMLButtonElement>('[data-testid="decision-form-stub"]')!.click();
    await flushUi();

    expect(activeAnnotationIdRef.value).toBe('annot-second');
    expect(document.querySelector('[data-testid="annotation-inline-detail-card"]')?.textContent).toContain('第二条待处理批注');

    markFixed('annot-second');
    document.querySelector<HTMLButtonElement>('[data-testid="decision-form-stub"]')!.click();
    await flushUi();

    expect(emitToastMock).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('下一步') }));
    expect(document.activeElement).toBe(document.querySelector('[data-testid="designer-confirm-button"]'));

    mounted.unmount();
  });

  it('面板窄于 960px 时顶栏按钮只留图标、元信息另起一行；放宽后恢复', async () => {
    const originalResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
    try {
      currentTaskRef.value = createTask();

      const mounted = await mountPanel();
      const panel = document.querySelector<HTMLElement>('[data-panel="designer-comment-handling"]')!;
      const refreshButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="刷新任务"]');
      const historyButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="流转历史"]');
      const meta = () => document.querySelector<HTMLElement>('[data-testid="designer-task-meta"]');

      fireContainerResize(panel, 800);
      await nextTick();

      expect(panel.dataset.layoutMode).toBe('medium');
      expect(refreshButton()?.textContent?.trim()).toBe('');
      expect(refreshButton()?.title).toBe('刷新任务');
      expect(historyButton()?.textContent?.trim()).toBe('');
      expect(meta()?.classList.contains('basis-full')).toBe(true);
      expect(meta()?.classList.contains('truncate')).toBe(false);

      fireContainerResize(panel, 1200);
      await nextTick();

      expect(panel.dataset.layoutMode).toBe('wide');
      expect(refreshButton()?.textContent).toContain('刷新任务');
      expect(historyButton()?.textContent).toContain('流转历史');
      expect(meta()?.classList.contains('truncate')).toBe(true);

      mounted.unmount();
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });
});
