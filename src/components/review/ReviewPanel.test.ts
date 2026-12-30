import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type Component } from 'vue';

import type { ShowModelByRefnosResult } from '@/composables/useViewerContext';
import type { AnnotationComment, ReviewTask } from '@/types/auth';

import { UserRole } from '@/types/auth';

const currentTask = ref<ReviewTask | null>(null);
const reviewMode = { value: false };
const reviewError = { value: null as string | null };
const confirmedRecordCount = { value: 0 };
const totalConfirmedAnnotations = { value: 0 };
const totalConfirmedMeasurements = { value: 0 };
const sortedConfirmedRecords = ref<never[]>([]);
const confirmedRecordsRestoreError = ref<string | null>(null);
const clearanceSnapshotConflict = ref<Record<string, unknown> | null>(null);
const setConfirmedRecordsRestoreErrorMock = vi.fn((message: string | null) => {
  confirmedRecordsRestoreError.value = message;
});
const prepareBoundClearanceRestoreMock = vi.fn(() => () => {});

const workflowResponseState = {
  value: {
    success: true,
    currentNode: 'jd',
    currentNodeName: '校核',
    history: [] as {
      node?: string;
      action: string;
      operatorId: string;
      operatorName: string;
      comment?: string;
      timestamp: number;
    }[],
  },
};

const loadWorkflowMock = vi.fn(async () => workflowResponseState.value);
const reviewTasksState = { value: [] as ReviewTask[] };
const loadReviewTasksMock = vi.fn(async () => {});
const setCurrentTaskMock = vi.fn(async (task: ReviewTask | null) => {
  currentTask.value = task;
});
const clearConfirmedRecordsMock = vi.fn(async () => true);
const addConfirmedRecordMock = vi.fn(async (..._args: unknown[]) => 'record-command');
const clearCurrentTaskMock = vi.fn(() => {
  currentTask.value = null;
});
const restoreEmbedFormSnapshotContextMock = vi.fn(async () => ({
  modelRefnos: [],
  recordCount: 0,
  attachmentCount: 0,
  attachments: [],
  task: null,
}));
const reviewAnnotationCheckMock = vi.hoisted(() => vi.fn(async () => ({
  success: true,
  data: {
    passed: true,
    recommendedAction: 'submit',
    currentNode: 'jd',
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
})));
const submitTaskToNextNodeMock = vi.hoisted(() => vi.fn(async () => {}));
const returnTaskToNodeMock = vi.hoisted(() => vi.fn(async () => {}));
const saveAnnotationSeverityMock = vi.hoisted(() => vi.fn<
  (...args: unknown[]) => Promise<boolean>
    >(async () => true));
const saveAnnotationBasicFieldsMock = vi.hoisted(() => vi.fn<
  (...args: unknown[]) => Promise<boolean>
    >(async () => true));
const refreshCommentThreadMock = vi.hoisted(() => vi.fn<
  (...args: unknown[]) => Promise<void>
    >(async () => {}));

vi.mock('@/composables/useAnnotationSeveritySync', () => ({
  saveAnnotationSeverity: (...args: unknown[]) => saveAnnotationSeverityMock(...args),
  saveAnnotationBasicFields: (...args: unknown[]) => saveAnnotationBasicFieldsMock(...args),
}));

vi.mock('@/composables/useCommentThread', () => ({
  refreshCommentThread: (...args: unknown[]) => refreshCommentThreadMock(...args),
}));

vi.mock('@/composables/useReviewStore', () => ({
  useReviewStore: () => ({
    currentTask,
    error: reviewError,
    reviewMode,
    confirmedRecordCount,
    totalConfirmedAnnotations,
    totalConfirmedMeasurements,
    sortedConfirmedRecords,
    confirmedRecordsRestoreError,
    setConfirmedRecordsRestoreError: setConfirmedRecordsRestoreErrorMock,
    clearanceSnapshotConflict,
    prepareBoundClearanceRestore: (...args: unknown[]) => (prepareBoundClearanceRestoreMock as (...a: unknown[]) => () => void)(...args),
    toggleReviewMode: vi.fn(),
    clearCurrentTask: clearCurrentTaskMock,
    addConfirmedRecord: (...args: unknown[]) => addConfirmedRecordMock(...args),
    clearConfirmedRecords: clearConfirmedRecordsMock,
    removeConfirmedRecord: vi.fn(),
    exportReviewData: vi.fn(() => '{}'),
    setCurrentTask: setCurrentTaskMock,
  }),
}));

vi.mock('@/composables/useToolStore', () => ({
  useToolStore: () => toolStoreMock,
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

const reviewAttachmentDeleteMock = vi.hoisted(() => vi.fn(async () => ({ success: true })));

vi.mock('@/api/reviewApi', () => ({
  reviewSyncExport: vi.fn(async () => ({ success: true })),
  reviewSyncImport: vi.fn(async () => ({ success: true })),
  reviewAnnotationCheck: (...args: any[]) => (reviewAnnotationCheckMock as any)(...args),
  annotationReviewStatesQuery: vi.fn(async () => ({ success: true, states: [] })),
  reviewAttachmentDelete: (...args: unknown[]) => (reviewAttachmentDeleteMock as any)(...args),
  reviewTaskGetById: vi.fn(async () => ({ success: false })),
  reviewAttachmentUploadWithProgress: vi.fn(async () => ({
    success: true,
    attachment: { id: 'att-new', url: '/files/review_attachments/att-new.pdf' },
  })),
}));

const viewerWaitForReadyMock = vi.hoisted(() => vi.fn(async () => false));
const viewerToolsMock = vi.hoisted(() => ({ value: null as { syncFromStore: () => void } | null }));
const ensureReviewModelContextMock = vi.hoisted(() => ({
  value: null as ((context: unknown, shouldApply: () => boolean) => Promise<void>) | null,
}));
const showModelByRefnosWithAckMock = vi.hoisted(() =>
  vi.fn(async (): Promise<ShowModelByRefnosResult> => ({ ok: [], fail: [], error: null })),
);

vi.mock('@/composables/useViewerContext', () => ({
  useViewerContext: () => ({
    viewerRef: { value: null },
    tools: viewerToolsMock,
    ensureReviewModelContext: ensureReviewModelContextMock,
  }),
  waitForViewerReady: (...args: any[]) => (viewerWaitForReadyMock as any)(...args),
  showModelByRefnosWithAck: (...args: any[]) => (showModelByRefnosWithAckMock as any)(...args),
}));

const toolStoreMock = vi.hoisted(() => ({
  annotationCount: { value: 0 },
  cloudAnnotationCount: { value: 0 },
  rectAnnotationCount: { value: 0 },
  obbAnnotationCount: { value: 0 },
  measurementCount: { value: 0 },
  annotations: { value: [] as any[] },
  cloudAnnotations: { value: [] as any[] },
  rectAnnotations: { value: [] as any[] },
  obbAnnotations: { value: [] as any[] },
  measurements: { value: [] as any[] },
  activeAnnotationId: { value: null },
  activeCloudAnnotationId: { value: null },
  activeRectAnnotationId: { value: null },
  activeObbAnnotationId: { value: null },
  xeokitDistanceMeasurements: { value: [] },
  xeokitAngleMeasurements: { value: [] },
  allXeokitMeasurements: { value: [] },
  addAnnotation: vi.fn(),
  addMeasurement: vi.fn(),
  clearAll: vi.fn(),
  getAnnotationComments: vi.fn(
    (_type: string, _id: string, _formId?: string | null, _taskId?: string | null): AnnotationComment[] => [],
  ),
  importJSON: vi.fn(),
  toolMode: { value: 'none' as string },
  setToolMode: vi.fn(),
  setTextAnnotationsCollapsed: vi.fn(),
  updateAnnotationSeverity: vi.fn(),
  // ADR-0050 关联失效解析（useAnnotationBindingResolve）按类型取记录；没有就当该类型没有批注
  getAnnotationRecordsByType(type: 'text' | 'cloud' | 'rect' | 'obb'): any[] {
    if (type === 'text') return this.annotations.value;
    if (type === 'cloud') return this.cloudAnnotations.value;
    if (type === 'rect') return this.rectAnnotations.value;
    return this.obbAnnotations.value;
  },
}));

const dockApiMock = vi.hoisted(() => ({
  ensurePanelAndActivate: vi.fn(),
}));

const reviewAttachmentPreviewMock = vi.hoisted(() => ({
  getKind: vi.fn((attachment: { name?: string; mimeType?: string }) => {
    const name = attachment.name?.toLowerCase() ?? '';
    if (attachment.mimeType === 'application/pdf' || name.endsWith('.pdf')) return 'pdf';
    if (attachment.mimeType?.startsWith('image/') || /\.(png|jpe?g)$/.test(name)) return 'image';
    return null;
  }),
  open: vi.fn(() => true),
  clear: vi.fn(),
  buildDownloadUrl: vi.fn((attachment: { name?: string; url?: string }) => (
    `${attachment.url ?? ''}?download=1&name=${encodeURIComponent(attachment.name ?? '')}`
  )),
  active: { value: null as { attachment: { id: string } } | null },
}));

const commandBusMock = vi.hoisted(() => ({
  emitCommand: vi.fn(),
  onCommand: vi.fn((_handler: (commandId: string) => void) => () => undefined),
}));
let reviewPanelCommandHandler: ((commandId: string) => void) | null = null;

let ReviewPanel: Component;

vi.mock('@/composables/useDockApi', () => ({
  ensurePanelAndActivate: dockApiMock.ensurePanelAndActivate,
}));

vi.mock('@/composables/useReviewAttachmentPreview', () => ({
  getReviewAttachmentPreviewKind: reviewAttachmentPreviewMock.getKind,
  openReviewAttachmentPreview: reviewAttachmentPreviewMock.open,
  clearReviewAttachmentPreview: reviewAttachmentPreviewMock.clear,
  buildReviewAttachmentDownloadUrl: reviewAttachmentPreviewMock.buildDownloadUrl,
  activeReviewAttachmentPreview: reviewAttachmentPreviewMock.active,
}));

vi.mock('@/ribbon/commandBus', () => ({
  emitCommand: commandBusMock.emitCommand,
  onCommand: (handler: (commandId: string) => void) => commandBusMock.onCommand(handler),
}));

vi.mock('@/composables/useSelectionStore', () => ({
  useSelectionStore: () => ({
    selectedRefno: { value: null },
    setSelectedRefno: vi.fn(),
  }),
}));

const emitToastMock = vi.hoisted(() => vi.fn());

vi.mock('@/ribbon/toastBus', () => ({ emitToast: emitToastMock }));

const persistenceState = new Map<string, unknown>();
const persistenceStorageKeys: string[] = [];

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

vi.mock('./embedFormSnapshotRestore', () => ({
  restoreEmbedFormSnapshotContext: (...args: any[]) => (restoreEmbedFormSnapshotContextMock as any)(...args),
}));

vi.mock('./CollisionResultList.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./ReviewCommentsTimeline.vue', () => ({
  default: {
    name: 'ReviewCommentsTimelineStub',
    props: {
      designerOnly: { type: Boolean, default: false },
      composerSubmitLabel: { type: String, default: '' },
      annotationLabel: { type: String, default: '' },
      density: { type: String, default: 'normal' },
    },
    emits: ['review-action-completed'],
    template: '<div data-testid="timeline-stub" :data-density="density">{{ designerOnly ? "designerOnly" : "review" }}|{{ composerSubmitLabel }}|{{ annotationLabel }}<button data-testid="timeline-complete" @click="$emit(\'review-action-completed\', { action: \'agree\', annotationId: \'stub\', annotationType: \'text\', state: { decisionStatus: \'agreed\' } })">完成处理</button></div>',
  },
}));
vi.mock('./ReviewAuxData.vue', () => ({ default: { template: '<div data-testid="review-aux-data-stub">辅助校审数据</div>' } }));
vi.mock('./ReviewDataSync.vue', () => ({ default: { template: '<div data-testid="review-data-sync-stub">数据同步（后端）</div>' } }));
vi.mock('./WorkflowSubmitDialog.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      props: {
        visible: { type: Boolean, default: false },
      },
      emits: ['confirm', 'update:visible'],
      setup(props, { emit }) {
        return () => props.visible
          ? h('div', { 'data-testid': 'workflow-submit-dialog-stub' }, [
            h('button', {
              type: 'button',
              'data-testid': 'workflow-submit-confirm',
              onClick: () => emit('confirm', 'mock submit comment'),
            }, '确认提交'),
          ])
          : null;
      },
    }),
  };
});
vi.mock('./WorkflowReturnDialog.vue', () => ({ default: { template: '<div />' } }));

vi.mock('@/composables/useUserStore', () => ({
  useUserStore: () => ({
    currentUser: { value: { id: 'reviewer-1', name: '校对甲', role: 'proofreader' } },
    reviewTasks: reviewTasksState,
    loadReviewTasks: loadReviewTasksMock,
    getTaskWorkflowHistory: loadWorkflowMock,
    submitTaskToNextNode: submitTaskToNextNodeMock,
    returnTaskToNode: returnTaskToNodeMock,
  }),
}));

beforeAll(async () => {
  ReviewPanel = (await import('./ReviewPanel.vue')).default;
});

function createTask(overrides: Partial<ReviewTask> = {}): ReviewTask {
  return {
    id: 'task-1',
    formId: 'FORM-001',
    title: '流程任务',
    description: 'desc',
    modelName: 'Demo Model',
    status: 'in_review',
    priority: 'medium',
    requesterId: 'designer-1',
    requesterName: '设计人',
    reviewerId: 'checker-1',
    reviewerName: '旧审核字段',
    checkerId: 'checker-1',
    checkerName: '校核人',
    approverId: 'approver-1',
    approverName: '审核人',
    components: [
      { id: 'comp-1', name: '阀门', refNo: 'V-01' },
      { id: 'comp-2', name: '管段', refNo: 'P-02' },
    ],
    createdAt: 1710000000000,
    updatedAt: 1710000000000,
    currentNode: 'jd',
    ...overrides,
  };
}

async function settlePanel() {
  await nextTick();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}

async function settleVue() {
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

async function expandWorkflowTransfer() {
  const toggle = document.querySelector('[data-testid="review-workflow-toggle"]') as HTMLButtonElement | null;
  toggle?.click();
  await settleVue();
}

async function mountReviewPanel(props: Record<string, unknown> = {}) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({ render: () => h(ReviewPanel, props) });
  app.mount(host);
  return {
    host,
    unmount: () => {
      app.unmount();
      host.remove();
    },
  };
}

describe('ReviewPanel', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    sessionStorage.clear();
    sessionStorage.setItem('plant3d_workflow_mode', 'manual');
    persistenceState.clear();
    persistenceStorageKeys.length = 0;
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: vi.fn((key: string) => {
          if (key === 'review_panel_active_modules') {
            return JSON.stringify(['confirmedStats']);
          }
          return null;
        }),
        setItem: vi.fn(),
        removeItem: vi.fn(),
      },
      configurable: true,
    });
    currentTask.value = createTask();
    reviewMode.value = false;
    reviewError.value = null;
    confirmedRecordCount.value = 0;
    totalConfirmedAnnotations.value = 0;
    totalConfirmedMeasurements.value = 0;
    sortedConfirmedRecords.value = [];
    confirmedRecordsRestoreError.value = null;
    clearanceSnapshotConflict.value = null;
    setConfirmedRecordsRestoreErrorMock.mockClear();
    prepareBoundClearanceRestoreMock.mockReset();
    prepareBoundClearanceRestoreMock.mockImplementation(() => () => {});
    viewerWaitForReadyMock.mockReset();
    viewerWaitForReadyMock.mockResolvedValue(false);
    viewerToolsMock.value = null;
    ensureReviewModelContextMock.value = null;
    toolStoreMock.clearAll.mockReset();
    workflowResponseState.value = {
      success: true,
      currentNode: 'jd',
      currentNodeName: '校核',
      history: [],
    };
    reviewTasksState.value = [];
    loadWorkflowMock.mockClear();
    loadReviewTasksMock.mockClear();
    setCurrentTaskMock.mockClear();
    clearConfirmedRecordsMock.mockReset();
    clearConfirmedRecordsMock.mockResolvedValue(true);
    clearCurrentTaskMock.mockClear();
    restoreEmbedFormSnapshotContextMock.mockReset();
    restoreEmbedFormSnapshotContextMock.mockResolvedValue({
      modelRefnos: [],
      recordCount: 0,
      attachmentCount: 0,
      attachments: [],
      task: null,
    });
    toolStoreMock.addAnnotation.mockClear();
    toolStoreMock.addMeasurement.mockClear();
    toolStoreMock.importJSON.mockClear();
    toolStoreMock.setToolMode.mockClear();
    toolStoreMock.toolMode.value = 'none';
    toolStoreMock.setTextAnnotationsCollapsed.mockClear();
    toolStoreMock.annotationCount.value = 0;
    toolStoreMock.cloudAnnotationCount.value = 0;
    toolStoreMock.rectAnnotationCount.value = 0;
    toolStoreMock.obbAnnotationCount.value = 0;
    toolStoreMock.measurementCount.value = 0;
    toolStoreMock.annotations.value = [];
    toolStoreMock.cloudAnnotations.value = [];
    toolStoreMock.rectAnnotations.value = [];
    toolStoreMock.obbAnnotations.value = [];
    toolStoreMock.measurements.value = [];
    toolStoreMock.xeokitDistanceMeasurements.value = [];
    toolStoreMock.xeokitAngleMeasurements.value = [];
    toolStoreMock.activeAnnotationId.value = null;
    toolStoreMock.activeCloudAnnotationId.value = null;
    toolStoreMock.activeRectAnnotationId.value = null;
    toolStoreMock.activeObbAnnotationId.value = null;
    toolStoreMock.getAnnotationComments.mockReset();
    toolStoreMock.getAnnotationComments.mockReturnValue([]);
    viewerWaitForReadyMock.mockClear();
    viewerWaitForReadyMock.mockResolvedValue(false);
    reviewAttachmentPreviewMock.getKind.mockClear();
    reviewAttachmentPreviewMock.buildDownloadUrl.mockClear();
    reviewAttachmentPreviewMock.open.mockReset();
    reviewAttachmentPreviewMock.open.mockReturnValue(true);
    reviewAttachmentPreviewMock.clear.mockClear();
    reviewAttachmentPreviewMock.active.value = null;
    showModelByRefnosWithAckMock.mockClear();
    showModelByRefnosWithAckMock.mockResolvedValue({ ok: [], fail: [], error: null });
    dockApiMock.ensurePanelAndActivate.mockClear();
    commandBusMock.emitCommand.mockClear();
    reviewPanelCommandHandler = null;
    commandBusMock.onCommand.mockImplementation((handler: (commandId: string) => void) => {
      reviewPanelCommandHandler = handler;
      return () => {
        if (reviewPanelCommandHandler === handler) reviewPanelCommandHandler = null;
      };
    });
    addConfirmedRecordMock.mockReset();
    addConfirmedRecordMock.mockResolvedValue('record-command');
    emitToastMock.mockClear();
    reviewAnnotationCheckMock.mockReset();
    reviewAnnotationCheckMock.mockResolvedValue({
      success: true,
      data: {
        passed: true,
        recommendedAction: 'submit',
        currentNode: 'jd',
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
    submitTaskToNextNodeMock.mockReset();
    submitTaskToNextNodeMock.mockResolvedValue(undefined);
    returnTaskToNodeMock.mockReset();
    returnTaskToNodeMock.mockResolvedValue(undefined);
    saveAnnotationSeverityMock.mockReset();
    saveAnnotationSeverityMock.mockResolvedValue(true);
    saveAnnotationBasicFieldsMock.mockReset();
    saveAnnotationBasicFieldsMock.mockResolvedValue(true);
    refreshCommentThreadMock.mockReset();
    refreshCommentThreadMock.mockResolvedValue(undefined);
    vi.stubGlobal('confirm', vi.fn(() => true));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('confirmed record counts only canonical reviewer annotations', async () => {
    sortedConfirmedRecords.value = [
      {
        id: 'record-canonical-1',
        confirmedAt: new Date('2026-03-16T09:30:00+08:00').getTime(),
        note: '只统计 reviewer 可见语义',
        annotations: [{ id: 'a-1' }],
        cloudAnnotations: [{ id: 'c-1' }],
        rectAnnotations: [{ id: 'r-1' }],
        measurements: [],
      },
    ] as never[];
    confirmedRecordCount.value = 1;
    totalConfirmedAnnotations.value = 3;
    totalConfirmedMeasurements.value = 0;

    const mounted = await mountReviewPanel();
    await settlePanel();

    expect(document.body.textContent).toContain('批注');
    expect(document.body.textContent).toContain('3');
    expect(document.body.textContent).not.toContain('OBB');

    mounted.unmount();
  });

  it('renders the workbench sections and normalized context fields', async () => {
    const mounted = await mountReviewPanel();
    await settlePanel();

    expect(document.querySelector('[data-testid="review-workbench-context-zone"]')).not.toBeNull();
    // 流转区始终渲染：外部模式放状态提示条，内部模式放提交/驳回按钮
    const workflowZone = document.querySelector('[data-testid="review-workbench-workflow-zone"]');
    expect(workflowZone).not.toBeNull();
    expect(workflowZone?.textContent).toContain('请在外部平台提交或驳回');
    expect(document.querySelector('[data-testid="reviewer-annotation-sheet-container"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="annotation-sheet-workspace"]')).not.toBeNull();
    expect(document.body.textContent).toContain('历史流转');
    expect(document.body.textContent).toContain('审核记录');
    expect(document.body.textContent).toContain('当前任务暂无批注');
    expect(document.body.textContent).not.toContain('旧审核字段');
    mounted.unmount();
  });

  it('批注表格是页面主体：审核档案是一个默认收起的折叠区，不再分 Tab', async () => {
    const mounted = await mountReviewPanel();
    await settlePanel();

    expect(document.querySelector('[data-testid="annotation-sheet-workspace"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="review-archive-zone"]')).not.toBeNull();

    const recordsZone = document.querySelector<HTMLElement>('[data-testid="review-workbench-confirmed-records-zone"]');
    const historyZone = document.querySelector<HTMLElement>('[data-testid="review-workbench-workflow-history-zone"]');
    expect(recordsZone?.style.display).toBe('none');
    expect(historyZone?.style.display).toBe('none');

    // 三块辅助内容同属一个折叠区：展开后一起可见，用户不需要在 Tab 之间来回切
    document.querySelector<HTMLButtonElement>('[data-testid="review-archive-toggle"]')?.click();
    await settleVue();

    expect(recordsZone?.style.display).not.toBe('none');
    expect(historyZone?.style.display).not.toBe('none');

    mounted.unmount();
  });

  it('dock 档：录入工具条折成两行、工具按钮用短标签但保留完整 title / aria-label', async () => {
    const mounted = await mountReviewPanel({ density: 'dock' });
    await settlePanel();

    expect(document.querySelector('[data-panel="review"]')?.getAttribute('data-density')).toBe('dock');

    // 工具按钮：可见文字缩成「文字 / 云线 / 矩形」，无障碍名与 title 仍是完整标签，既有按 title 找按钮的用法不受影响
    const textButton = document.querySelector<HTMLButtonElement>('[data-testid="reviewer-direct-launch-annotation-text"]');
    expect(textButton?.textContent?.trim()).toBe('文字');
    expect(textButton?.title).toBe('文字批注');
    expect(textButton?.getAttribute('aria-label')).toBe('文字批注');

    // 两组各自撑满一行：起手工具 + 计数 一行，备注 / 确认 / 校审开关 一行
    const toolbar = document.querySelector<HTMLElement>('[data-testid="review-entry-toolbar"]');
    const groups = Array.from(toolbar?.children ?? []).filter((child) => child.querySelector('button')) as HTMLElement[];
    expect(groups.length).toBeGreaterThanOrEqual(2);
    expect(groups[0]?.classList.contains('w-full')).toBe(true);
    expect(groups[1]?.classList.contains('w-full')).toBe(true);

    // 校审开关缩成「校审」，状态由 aria-pressed 表达
    const toggle = document.querySelector<HTMLButtonElement>('[data-testid="review-mode-toggle"]');
    expect(toggle?.textContent?.trim()).toBe('校审');
    expect(toggle?.getAttribute('aria-pressed')).toBe('false');

    mounted.unmount();
  });

  it('normal 档：工具按钮与校审开关仍显示完整文字', async () => {
    const mounted = await mountReviewPanel();
    await settlePanel();

    const textButton = document.querySelector<HTMLButtonElement>('[data-testid="reviewer-direct-launch-annotation-text"]');
    expect(textButton?.textContent?.trim()).toBe('文字批注');
    expect(document.querySelector('[data-testid="review-mode-toggle"]')?.textContent?.trim()).toBe('校审已关闭');

    mounted.unmount();
  });

  it('does not block the review workbench while the Viewer is still starting', async () => {
    let resolveViewer: ((ready: boolean) => void) | undefined;
    viewerWaitForReadyMock.mockImplementationOnce(() => new Promise<boolean>((resolve) => {
      resolveViewer = resolve;
    }));

    const mounted = await mountReviewPanel();
    await settlePanel();

    expect(document.querySelector('[data-testid="review-workbench-context-zone"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="review-workbench-workflow-zone"]')).not.toBeNull();
    expect(document.body.textContent).toContain('任务详情');

    resolveViewer?.(false);
    await settlePanel();
    mounted.unmount();
  });

  it('确认记录区展示批次统计与严重度分布，统一批注单展示对应批注行', async () => {
    sortedConfirmedRecords.value = [
      {
        id: 'record-dock-1',
        taskId: 'task-1',
        formId: 'FORM-001',
        confirmedAt: 1710000000000,
        note: 'Dock 紧凑备注摘要',
        annotations: [{
          id: 'anno-dock-1',
          title: 'Dock 批注标题',
          severity: 'high',
        }],
        cloudAnnotations: [],
        rectAnnotations: [],
        obbAnnotations: [],
        measurements: [],
      },
    ] as never[];
    confirmedRecordCount.value = 1;
    totalConfirmedAnnotations.value = 1;
    totalConfirmedMeasurements.value = 0;
    toolStoreMock.annotations.value = [
      {
        id: 'anno-dock-1',
        formId: 'FORM-001',
        entityId: '24381/145018',
        worldPos: [0, 0, 0],
        visible: true,
        glyph: '1',
        title: 'Dock 批注标题',
        description: 'Dock 批注详情说明',
        severity: 'high',
        refno: '24381/145018',
        refnos: ['24381/145018'],
        createdAt: 1710000000000,
      },
    ];

    const mounted = await mountReviewPanel();
    await settlePanel();

    const recordsZone = document.querySelector('[data-testid="review-workbench-confirmed-records-zone"]');
    expect(recordsZone).not.toBeNull();
    expect(recordsZone?.querySelector('[data-testid="confirmed-record-severity-breakdown"]')).not.toBeNull();
    expect(recordsZone?.textContent).toContain('Dock 紧凑备注摘要');
    expect(recordsZone?.textContent).toContain('1 批次');
    expect(recordsZone?.textContent).toContain('批注 1');
    expect(recordsZone?.textContent).toContain('测量 0');
    expect(document.querySelector('[data-testid="annotation-table-row-anno-dock-1"]')).not.toBeNull();
    expect(document.body.textContent).toContain('Dock 批注标题');

    mounted.unmount();
  });

  // 批量收起按钮留在 AnnotationWorkspace（见 AnnotationWorkspace.test.ts），
  // ReviewPanel 现在挂的是统一批注单，这里改为覆盖文字/云线批注同表列出。
  it('统一批注单同时列出文字批注与云线批注', async () => {
    toolStoreMock.annotations.value = [
      {
        id: 'anno-text-1',
        formId: 'FORM-001',
        entityId: '24381/145018',
        worldPos: [0, 0, 0],
        visible: true,
        glyph: '1',
        title: '文字批注 1',
        description: 'text 1',
        refnos: ['24381/145018'],
        createdAt: 1710000000000,
      },
      {
        id: 'anno-text-2',
        formId: 'FORM-001',
        entityId: '24381/145012',
        worldPos: [0, 0, 0],
        visible: true,
        glyph: '2',
        title: '文字批注 2',
        description: 'text 2',
        refnos: ['24381/145012'],
        createdAt: 1710000001000,
      },
    ];
    toolStoreMock.cloudAnnotations.value = [
      {
        id: 'cloud-1',
        formId: 'FORM-001',
        objectIds: ['24381/145018'],
        anchorWorldPos: [0, 0, 0],
        visible: true,
        title: '云线批注',
        description: 'cloud',
        refnos: ['24381/145018'],
        createdAt: 1710000002000,
      },
    ];

    const mounted = await mountReviewPanel();
    await settlePanel();

    expect(document.querySelector('[data-testid="annotation-table-row-anno-text-1"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="annotation-table-row-anno-text-2"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="annotation-table-row-cloud-1"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="annotation-table-empty"]')).toBeNull();
    expect(document.body.textContent).toContain('文字批注 1');
    expect(document.body.textContent).toContain('文字批注 2');
    expect(document.body.textContent).toContain('云线批注');

    mounted.unmount();
  });

  it('后端有确认记录但批注列表为空时，确认记录区仍展示批次、批注单落到空态', async () => {
    sortedConfirmedRecords.value = [
      {
        id: 'record-diagnostic-1',
        taskId: 'task-1',
        formId: 'FORM-001',
        confirmedAt: 1710000000000,
        note: '诊断记录',
        annotations: [{ id: 'anno-diagnostic-1', title: '后端批注' }],
        cloudAnnotations: [],
        rectAnnotations: [],
        obbAnnotations: [],
        measurements: [],
      },
    ] as never[];
    confirmedRecordCount.value = 1;
    totalConfirmedAnnotations.value = 1;
    totalConfirmedMeasurements.value = 0;

    const mounted = await mountReviewPanel();
    await settlePanel();

    const recordsZone = document.querySelector('[data-testid="review-workbench-confirmed-records-zone"]');
    expect(recordsZone).not.toBeNull();
    expect(recordsZone?.textContent).not.toContain('暂无确认记录');
    expect(recordsZone?.textContent).toContain('1 批次');
    expect(recordsZone?.textContent).toContain('批注 1');
    expect(document.querySelector('[data-testid="annotation-table-empty"]')).not.toBeNull();
    expect(document.body.textContent).toContain('当前任务暂无批注');

    mounted.unmount();
  });

  it('后端有 1 条确认记录和 1 条批注时，详情页批注列表显示 1 条', async () => {
    sortedConfirmedRecords.value = [
      {
        id: 'record-visible-1',
        taskId: 'task-1',
        formId: 'FORM-001',
        confirmedAt: 1710000000000,
        note: '可见记录',
        annotations: [{ id: 'anno-visible-1', title: 'BRAN 详情批注' }],
        cloudAnnotations: [],
        rectAnnotations: [],
        obbAnnotations: [],
        measurements: [],
      },
    ] as never[];
    confirmedRecordCount.value = 1;
    totalConfirmedAnnotations.value = 1;
    totalConfirmedMeasurements.value = 0;
    toolStoreMock.annotations.value = [
      {
        id: 'anno-visible-1',
        formId: 'FORM-001',
        entityId: '24381/145018',
        worldPos: [0, 0, 0],
        visible: true,
        glyph: '1',
        title: 'BRAN 详情批注',
        description: '评论详情页批注',
        refno: '24381/145018',
        refnos: ['24381/145018'],
        createdAt: 1710000000000,
      },
    ];

    const mounted = await mountReviewPanel();
    await settlePanel();

    expect(document.querySelector('[data-testid="annotation-restore-diagnostic"]')).toBeNull();
    expect(document.body.textContent).toContain('当前批注');
    expect(document.body.textContent).toContain('BRAN 详情批注');

    mounted.unmount();
  });

  it('hides internal workflow actions in passive workflow mode', async () => {
    sessionStorage.setItem('plant3d_workflow_mode', 'external');

    const mounted = await mountReviewPanel();
    await settlePanel();

    const toggle = document.querySelector('[data-testid="review-workflow-toggle"]') as HTMLButtonElement | null;
    toggle?.click();
    await settlePanel();

    const zone = document.querySelector('[data-testid="review-workbench-workflow-zone"]');
    expect(zone).not.toBeNull();
    expect(zone?.textContent).toContain('请在外部平台提交或驳回');
    expect(zone?.textContent).toContain('刷新');
    expect(zone?.textContent).not.toContain('提交到');
    expect(zone?.textContent).not.toContain('驳回到设计');

    mounted.unmount();
  });

  it('external sj form-focused mode only shows existing scoped annotations', async () => {
    sessionStorage.setItem('plant3d_workflow_mode', 'external');
    sessionStorage.setItem('embed_mode_params', JSON.stringify({
      formId: 'FORM-001',
      userToken: null,
      userId: 'designer-1',
      workflowRole: 'sj',
      projectId: 'project-1',
      workflowMode: 'external',
      isEmbedMode: true,
    }));
    sessionStorage.setItem('embed_landing_state', JSON.stringify({
      target: 'reviewer',
      formId: 'FORM-001',
      restoreStatus: 'matched',
      restoredTaskId: 'task-sj-returned',
      primaryPanelId: 'review',
      visiblePanelIds: ['review'],
    }));
    currentTask.value = createTask({
      id: 'task-sj-returned',
      formId: 'FORM-001',
      currentNode: 'sj',
      status: 'draft',
    });
    toolStoreMock.annotationCount.value = 2;
    toolStoreMock.annotations.value = [
      {
        id: 'anno-current-form',
        formId: 'FORM-001',
        refno: 'V-01',
        title: '当前单据批注',
        description: '只显示这一条',
        visible: true,
        createdAt: 1710000000000,
      },
      {
        id: 'anno-other-form',
        formId: 'FORM-OTHER',
        refno: 'P-02',
        title: '其他单据批注',
        description: '不应显示',
        visible: true,
        createdAt: 1710000001000,
      },
    ];

    const mounted = await mountReviewPanel();
    await settlePanel();

    expect(document.querySelector('[data-testid="external-sj-existing-annotations-only"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="reviewer-direct-launch-annotation-zone"]')).toBeNull();
    expect(document.querySelector('[data-testid="reviewer-direct-launch-measurement-zone"]')).toBeNull();
    expect(document.body.textContent).toContain('当前单据批注');
    expect(document.body.textContent).not.toContain('其他单据批注');
    expect(document.body.textContent).not.toContain('确认当前数据');

    mounted.unmount();
  });

  it('外部单据的待确认批注数只数本单据，未绑定草稿单独提示', async () => {
    sessionStorage.setItem('plant3d_workflow_mode', 'external');
    sessionStorage.setItem('embed_mode_params', JSON.stringify({
      formId: 'FORM-001',
      userId: 'checker-1',
      workflowRole: 'jd',
      projectId: 'project-1',
      workflowMode: 'external',
      isEmbedMode: true,
    }));
    currentTask.value = createTask({
      id: 'task-jd-count',
      formId: 'FORM-001',
      currentNode: 'jd',
      status: 'in_review',
    });
    toolStoreMock.annotationCount.value = 2;
    toolStoreMock.annotations.value = [
      {
        id: 'anno-bound',
        formId: 'FORM-001',
        refno: 'V-01',
        title: '本单据批注',
        description: '计入',
        visible: true,
        createdAt: 1,
      },
      {
        id: 'anno-unbound',
        refno: 'P-02',
        title: '未绑定草稿',
        description: '不计入',
        visible: true,
        createdAt: 2,
      },
    ];

    const mounted = await mountReviewPanel();
    await settlePanel();

    expect(document.querySelector('[title="待确认批注"] strong')?.textContent?.trim()).toBe('1');
    expect(document.querySelector('[data-testid="unbound-draft-notice"]')?.textContent).toContain('1 条草稿未绑定本单据，不计入确认');
    expect(document.body.textContent).toContain('本单据批注');
    expect(document.body.textContent).not.toContain('未绑定草稿');

    try {
      const confirm = document.querySelector<HTMLButtonElement>('button[data-command="review.confirm"]');
      expect(confirm?.disabled).toBe(false);
      confirm!.click();
      await settlePanel();
      expect(addConfirmedRecordMock).toHaveBeenCalledTimes(1);
      const saved = addConfirmedRecordMock.mock.calls[0]![0] as { annotations: { id: string }[] };
      expect(saved.annotations.map(item => item.id)).toEqual(['anno-bound']);
    } finally {
      mounted.unmount();
    }
  });

  it('外部单据的批注全部绑定本单据时不提示未绑定草稿', async () => {
    sessionStorage.setItem('plant3d_workflow_mode', 'external');
    sessionStorage.setItem('embed_mode_params', JSON.stringify({
      formId: 'FORM-001',
      userId: 'checker-1',
      workflowRole: 'jd',
      projectId: 'project-1',
      workflowMode: 'external',
      isEmbedMode: true,
    }));
    currentTask.value = createTask({
      id: 'task-jd-bound',
      formId: 'FORM-001',
      currentNode: 'jd',
      status: 'in_review',
    });
    toolStoreMock.annotations.value = [
      {
        id: 'anno-only',
        formId: 'FORM-001',
        refno: 'V-01',
        title: '仅本单据',
        description: '',
        visible: true,
        createdAt: 1,
      },
    ];

    const mounted = await mountReviewPanel();
    await settlePanel();

    expect(document.querySelector('[title="待确认批注"] strong')?.textContent?.trim()).toBe('1');
    expect(document.querySelector('[data-testid="unbound-draft-notice"]')).toBeNull();

    mounted.unmount();
  });

  it('在 passive 模式下点击刷新会重新拉取可信快照并刷新模型显示', async () => {
    sessionStorage.setItem('plant3d_workflow_mode', 'external');
    sessionStorage.setItem('embed_mode_params', JSON.stringify({
      formId: 'FORM-EMBED-REFRESH',
      userToken: 'jwt-refresh',
      isEmbedMode: true,
      verifiedClaims: {
        projectId: 'PROJECT-1',
        userId: 'checker-1',
        formId: 'FORM-EMBED-REFRESH',
        role: 'jd',
        workflowMode: 'external',
        exp: 1999999999,
        iat: 1700000000,
      },
    }));

    const refreshedTask = createTask({
      attachments: [
        {
          id: 'attachment-1',
          name: 'snapshot.png',
          url: '/files/review_attachments/snapshot.png',
          uploadedAt: 1710000001000,
        },
      ],
    });
    (restoreEmbedFormSnapshotContextMock.mockImplementationOnce as any)(async (options: {
      updateTask?: (task: ReviewTask) => Promise<void>;
    }) => {
      await options.updateTask?.(refreshedTask);
      return {
        modelRefnos: ['24381_145018'],
        recordCount: 2,
        attachmentCount: 1,
        attachments: refreshedTask.attachments || [],
        task: refreshedTask,
      };
    });

    const mounted = await mountReviewPanel();
    await settlePanel();
    loadReviewTasksMock.mockClear();
    loadWorkflowMock.mockClear();
    setCurrentTaskMock.mockClear();
    showModelByRefnosWithAckMock.mockClear();

    await expandWorkflowTransfer();
    const refreshButton = Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.includes('刷新')) as HTMLButtonElement | undefined;
    refreshButton?.click();
    await settlePanel();

    expect(restoreEmbedFormSnapshotContextMock).toHaveBeenCalledWith(expect.objectContaining({
      formId: 'FORM-EMBED-REFRESH',
      token: 'jwt-refresh',
      actor: expect.objectContaining({
        id: 'checker-1',
        roles: 'jd',
      }),
      task: expect.objectContaining({
        id: 'task-1',
        formId: 'FORM-001',
      }),
    }));
    expect(setCurrentTaskMock).toHaveBeenCalledWith(expect.objectContaining({
      attachments: [
        expect.objectContaining({
          id: 'attachment-1',
          name: 'snapshot.png',
        }),
      ],
    }));
    expect(loadReviewTasksMock).toHaveBeenCalledTimes(1);
    expect(loadWorkflowMock).toHaveBeenCalledWith('task-1');
    expect(showModelByRefnosWithAckMock).toHaveBeenCalledWith(expect.objectContaining({
      refnos: ['24381/145018'],
    }));

    mounted.unmount();
  });

  it('keeps the core zones visible even when optional module storage is empty', async () => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: vi.fn(() => null),
        setItem: vi.fn(),
        removeItem: vi.fn(),
      },
      configurable: true,
    });

    const mounted = await mountReviewPanel();
    await settlePanel();

    expect(document.body.textContent).toContain('任务详情');
    expect(document.body.textContent).toContain('历史流转');
    expect(document.body.textContent).toContain('审核记录');
    expect(document.body.textContent).toContain('附件材料');
    mounted.unmount();
  });

  it('opens previewable attachments in the dock and keeps downloads explicit', async () => {
    currentTask.value = createTask({
      attachments: [
        {
          id: 'attachment-pdf',
          name: 'drawing.pdf',
          url: '/files/review_attachments/drawing.pdf',
          mimeType: 'application/pdf',
          uploadedAt: 1710000001000,
        },
        {
          id: 'attachment-docx',
          name: 'notes.docx',
          url: '/files/review_attachments/notes.docx',
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          uploadedAt: 1710000002000,
        },
      ],
    });
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const mounted = await mountReviewPanel();
    await settleVue();

    const previewButton = document.querySelector(
      '[data-testid="review-attachment-preview-attachment-pdf"]',
    ) as HTMLButtonElement | null;
    expect(previewButton).not.toBeNull();
    expect(document.querySelector(
      '[data-testid="review-attachment-preview-attachment-docx"]',
    )).toBeNull();

    previewButton?.click();
    expect(reviewAttachmentPreviewMock.open).toHaveBeenCalledWith(
      'task-1',
      expect.objectContaining({ id: 'attachment-pdf' }),
    );
    expect(anchorClick).not.toHaveBeenCalled();

    reviewAttachmentPreviewMock.open.mockReturnValueOnce(false);
    previewButton?.click();
    expect(emitToastMock).toHaveBeenCalledWith({
      message: '附件地址无效，无法预览',
      level: 'warning',
    });

    const downloadButton = document.querySelector(
      '[data-testid="review-attachment-download-attachment-pdf"]',
    ) as HTMLButtonElement | null;
    downloadButton?.click();
    expect(anchorClick).toHaveBeenCalledTimes(1);
    // 下载链接必须带上原始文件名，否则落盘只会是 att-<uuid>.pdf
    expect(reviewAttachmentPreviewMock.buildDownloadUrl).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'attachment-pdf', name: 'drawing.pdf' }),
    );

    anchorClick.mockRestore();
    mounted.unmount();
  });

  it('lets the requester supplement and delete attachments at the sj node', async () => {
    reviewAttachmentDeleteMock.mockClear();
    reviewAttachmentDeleteMock.mockResolvedValue({ success: true });
    currentTask.value = createTask({
      currentNode: 'sj',
      requesterId: 'reviewer-1',
      attachments: [
        {
          id: 'attachment-1',
          name: 'note.pdf',
          url: '/files/review_attachments/note.pdf',
          mimeType: 'application/pdf',
          uploadedAt: 1710000001000,
        },
      ],
    });
    reviewAttachmentPreviewMock.active.value = { attachment: { id: 'attachment-1' } };
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const mounted = await mountReviewPanel();
    await settleVue();

    expect(document.querySelector('[data-testid="review-attachment-supplement-zone"]')).not.toBeNull();
    const deleteButton = document.querySelector(
      '[data-testid="review-attachment-delete-attachment-1"]',
    ) as HTMLButtonElement | null;
    expect(deleteButton).not.toBeNull();

    deleteButton?.click();
    await settleVue();
    await settleVue();

    expect(confirmSpy).toHaveBeenCalled();
    expect(reviewAttachmentDeleteMock).toHaveBeenCalledWith('attachment-1');
    expect(reviewAttachmentPreviewMock.clear).toHaveBeenCalledTimes(1);
    expect(loadReviewTasksMock).toHaveBeenCalled();

    confirmSpy.mockRestore();
    mounted.unmount();
  });

  it('previews a supplemented upload with the current task id', async () => {
    reviewAttachmentPreviewMock.open.mockClear();
    emitToastMock.mockClear();
    currentTask.value = createTask({
      currentNode: 'sj',
      requesterId: 'reviewer-1',
    });
    const mounted = await mountReviewPanel();
    await settleVue();

    let releaseRefresh: () => void = () => {};
    loadReviewTasksMock.mockImplementation(() => new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    }));

    try {
      const zone = document.querySelector('[data-testid="review-attachment-supplement-zone"]');
      const input = zone?.querySelector('[data-testid="file-upload-input"]') as HTMLInputElement | null;
      expect(input).not.toBeNull();
      const file = new File([new Uint8Array(32)], 'extra.pdf', { type: 'application/pdf' });
      Object.defineProperty(input!, 'files', { configurable: true, value: [file] });
      input!.dispatchEvent(new Event('change', { bubbles: true }));

      const previewButton = await vi.waitFor(() => {
        const button = document.querySelector('[data-testid="file-upload-preview-att-new"]') as HTMLButtonElement | null;
        expect(button).not.toBeNull();
        return button!;
      });
      expect(previewButton.textContent).toContain('查看');
      previewButton.click();

      expect(reviewAttachmentPreviewMock.open).toHaveBeenCalledWith(
        'task-1',
        expect.objectContaining({
          id: 'att-new',
          name: 'extra.pdf',
          url: '/files/review_attachments/att-new.pdf',
          mimeType: 'application/pdf',
        }),
      );
      expect(emitToastMock).not.toHaveBeenCalled();
    } finally {
      releaseRefresh();
      loadReviewTasksMock.mockImplementation(async () => {});
      await settleVue();
      mounted.unmount();
    }
  });

  it('keeps the supplement preview until the attachment list shows the same file', async () => {
    reviewAttachmentPreviewMock.open.mockClear();
    emitToastMock.mockClear();
    currentTask.value = createTask({
      currentNode: 'sj',
      requesterId: 'reviewer-1',
    });
    const mounted = await mountReviewPanel();
    await settleVue();

    let releaseRefresh: () => void = () => {};
    loadReviewTasksMock.mockImplementation(() => new Promise<void>((resolve) => {
      reviewTasksState.value = [
        createTask({
          currentNode: 'sj',
          requesterId: 'reviewer-1',
          attachments: [
            {
              id: 'att-new',
              name: 'extra.pdf',
              url: '/files/review_attachments/att-new.pdf',
              mimeType: 'application/pdf',
              uploadedAt: 1710000002000,
            },
          ],
        }),
      ];
      releaseRefresh = resolve;
    }));

    try {
      const zone = document.querySelector('[data-testid="review-attachment-supplement-zone"]');
      const input = zone?.querySelector('[data-testid="file-upload-input"]') as HTMLInputElement | null;
      expect(input).not.toBeNull();
      const file = new File([new Uint8Array(32)], 'extra.pdf', { type: 'application/pdf' });
      Object.defineProperty(input!, 'files', { configurable: true, value: [file] });
      input!.dispatchEvent(new Event('change', { bubbles: true }));

      const previewButton = await vi.waitFor(() => {
        const button = document.querySelector('[data-testid="file-upload-preview-att-new"]') as HTMLButtonElement | null;
        expect(button).not.toBeNull();
        return button!;
      });
      expect(previewButton.textContent).toContain('查看');
      expect(document.querySelector('[data-testid="review-attachment-preview-att-new"]')).toBeNull();
      previewButton.click();
      expect(reviewAttachmentPreviewMock.open).toHaveBeenCalledWith(
        'task-1',
        expect.objectContaining({
          id: 'att-new',
          name: 'extra.pdf',
          url: '/files/review_attachments/att-new.pdf',
          mimeType: 'application/pdf',
        }),
      );

      releaseRefresh();
      const listed = await vi.waitFor(() => {
        const button = document.querySelector('[data-testid="review-attachment-preview-att-new"]') as HTMLButtonElement | null;
        expect(button).not.toBeNull();
        return button!;
      });
      expect(document.querySelector('[data-testid="file-upload-preview-att-new"]')).toBeNull();
      expect(listed.textContent).toContain('查看');
      reviewAttachmentPreviewMock.open.mockClear();
      listed.click();
      expect(reviewAttachmentPreviewMock.open).toHaveBeenCalledWith(
        'task-1',
        expect.objectContaining({
          id: 'att-new',
          name: 'extra.pdf',
          url: '/files/review_attachments/att-new.pdf',
        }),
      );
      expect(emitToastMock).not.toHaveBeenCalled();
    } finally {
      releaseRefresh();
      loadReviewTasksMock.mockImplementation(async () => {});
      reviewTasksState.value = [];
      await settleVue();
      mounted.unmount();
    }
  });

  it('keeps attachments read-only outside the sj node and for non-requesters', async () => {
    currentTask.value = createTask({
      currentNode: 'jd',
      requesterId: 'reviewer-1',
      attachments: [
        {
          id: 'attachment-1',
          name: 'note.pdf',
          url: '/files/review_attachments/note.pdf',
          mimeType: 'application/pdf',
          uploadedAt: 1710000001000,
        },
      ],
    });
    const mounted = await mountReviewPanel();
    await settleVue();

    expect(document.querySelector('[data-testid="review-attachment-supplement-zone"]')).toBeNull();
    expect(document.querySelector('[data-testid="review-attachment-delete-attachment-1"]')).toBeNull();
    expect(document.body.textContent).toContain('仅任务发起人可在设计阶段增删附件');

    mounted.unmount();

    // sj 节点但当前用户不是发起人：同样只读
    currentTask.value = createTask({
      currentNode: 'sj',
      requesterId: 'designer-1',
      attachments: [
        {
          id: 'attachment-1',
          name: 'note.pdf',
          url: '/files/review_attachments/note.pdf',
          mimeType: 'application/pdf',
          uploadedAt: 1710000001000,
        },
      ],
    });
    const remounted = await mountReviewPanel();
    await settleVue();

    expect(document.querySelector('[data-testid="review-attachment-supplement-zone"]')).toBeNull();
    expect(document.querySelector('[data-testid="review-attachment-delete-attachment-1"]')).toBeNull();

    remounted.unmount();
  });

  it('renders workflow history, confirmed records, aux-data, and sync as collapsible sections', async () => {
    const mounted = await mountReviewPanel();
    await settlePanel();

    expect(document.querySelector('[data-testid="review-workbench-workflow-history-zone"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="review-workbench-confirmed-records-zone"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="review-workbench-aux-zone"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="review-workbench-sync-zone"]')).not.toBeNull();
    mounted.unmount();
  });

  it('shows an explicit degraded state when the active task lacks a formal formId', async () => {
    currentTask.value = createTask({ formId: undefined });

    const mounted = await mountReviewPanel();
    await settlePanel();

    expect(document.body.textContent).toContain('未绑定单据');
    // formId 降级文案已简化
    mounted.unmount();
  });

  it('renders SJ task submit action as the initial handoff to proofreader', async () => {
    vi.stubEnv('VITE_REVIEW_ENABLE_INTERNAL_WORKFLOW_MODE', '1');
    currentTask.value = createTask({
      id: 'task-sj',
      title: 'SJ 发起任务',
      formId: 'FORM-SJ',
      currentNode: 'sj',
      status: 'draft',
    });

    const mounted = await mountReviewPanel();
    await settlePanel();
    await expandWorkflowTransfer();

    expect(document.body.textContent).toContain('确认流转至校对');
    expect(document.body.textContent).not.toContain('确认流转至审核');

    mounted.unmount();
  });

  it('refreshes workflow surfaces and clears task-scoped state when switching tasks', async () => {
    vi.stubEnv('VITE_REVIEW_ENABLE_INTERNAL_WORKFLOW_MODE', '1');
    currentTask.value = createTask({
      id: 'task-a',
      title: '任务 A',
      formId: 'FORM-A',
      currentNode: 'jd',
    });
    workflowResponseState.value = {
      success: true,
      currentNode: 'jd',
      currentNodeName: '校核',
      history: [
        {
          node: 'jd',
          action: 'submitted',
          operatorId: 'checker-a',
          operatorName: '校核甲',
          timestamp: 1710000000000,
        },
      ],
    };

    let mounted = await mountReviewPanel();
    await settlePanel();
    await expandWorkflowTransfer();

    expect(document.body.textContent).toContain('FORM-A');
    expect(document.body.textContent).toContain('确认流转至审核');

    mounted.unmount();

    currentTask.value = createTask({
      id: 'task-b',
      title: '任务 B',
      formId: 'FORM-B',
      currentNode: 'sh',
      checkerName: '校核乙',
      approverName: '审核乙',
    });
    mounted = await mountReviewPanel();
    await settlePanel();
    await expandWorkflowTransfer();

    expect(document.body.textContent).toContain('FORM-B');
    expect(document.body.textContent).toContain('审核乙');
    expect(document.body.textContent).toContain('确认流转至批准');
    expect(document.body.textContent).toContain('驳回…');
    expect(document.body.textContent).not.toContain('驳回到设计');
    expect(document.body.textContent).not.toContain('FORM-A');
    expect(document.body.textContent).not.toContain('确认流转至审核');
    mounted.unmount();
  });

  it('清空确认记录失败时保留列表并提示错误', async () => {
    sortedConfirmedRecords.value = [
      {
        id: 'record-1',
        confirmedAt: new Date('2026-03-16T09:30:00+08:00').getTime(),
        note: '失败后仍保留',
        annotations: [{ id: 'a-1' }],
        cloudAnnotations: [],
        rectAnnotations: [],
        obbAnnotations: [],
        measurements: [],
      },
    ] as never[];
    confirmedRecordCount.value = 1;
    totalConfirmedAnnotations.value = 1;
    totalConfirmedMeasurements.value = 0;
    reviewError.value = '后端清空失败';
    clearConfirmedRecordsMock.mockResolvedValue(false);

    const mounted = await mountReviewPanel();
    await settlePanel();

    const clearButton = Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.includes('清空')) as HTMLButtonElement | undefined;
    clearButton?.click();
    await settlePanel();

    expect(clearConfirmedRecordsMock).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain('失败后仍保留');
    expect(emitToastMock).toHaveBeenCalledWith({
      message: '后端清空失败',
      level: 'error',
    });

    mounted.unmount();
  });

  it('Ribbon 确认命令与面板确认按钮走同一条保存', async () => {
    toolStoreMock.annotations.value = [{ id: 'anno-command', formId: 'FORM-001', title: '命令批注' }];
    toolStoreMock.annotationCount.value = 1;
    const mounted = await mountReviewPanel();
    await settlePanel();

    const confirmButton = Array.from(document.querySelectorAll('button')).find((button) => (
      button.textContent?.includes('确认当前数据')
    )) as HTMLButtonElement | undefined;
    expect(confirmButton).toBeTruthy();
    confirmButton?.click();
    await settlePanel();
    const buttonCalls = addConfirmedRecordMock.mock.calls.length;
    expect(buttonCalls).toBeGreaterThan(0);

    addConfirmedRecordMock.mockClear();
    reviewPanelCommandHandler?.('review.confirm');
    await settlePanel();
    expect(addConfirmedRecordMock).toHaveBeenCalledTimes(buttonCalls);

    mounted.unmount();
  });

  it('Ribbon 清空命令与面板清空按钮走同一条确认', async () => {
    sortedConfirmedRecords.value = [{
      id: 'record-1',
      confirmedAt: new Date('2026-03-16T09:30:00+08:00').getTime(),
      note: '待清空',
      annotations: [{ id: 'a-1' }],
      cloudAnnotations: [],
      rectAnnotations: [],
      obbAnnotations: [],
      measurements: [],
    }] as never[];
    confirmedRecordCount.value = 1;
    const mounted = await mountReviewPanel();
    await settlePanel();

    const clearButton = Array.from(document.querySelectorAll('button')).find((button) => (
      button.textContent?.includes('清空')
    )) as HTMLButtonElement | undefined;
    clearButton?.click();
    await settlePanel();
    expect(clearConfirmedRecordsMock).toHaveBeenCalledTimes(1);

    clearConfirmedRecordsMock.mockClear();
    reviewPanelCommandHandler?.('review.clear');
    await settlePanel();
    expect(clearConfirmedRecordsMock).toHaveBeenCalledTimes(1);

    mounted.unmount();
  });

  it('launches text, cloud, rectangle, and measurement tools directly from the workbench', async () => {
    const mounted = await mountReviewPanel();
    await settlePanel();

    expect(document.querySelector('[data-testid="reviewer-direct-launch-annotation-zone"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="reviewer-direct-launch-measurement-zone"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="reviewer-direct-launch-annotation-text"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="reviewer-direct-launch-annotation-cloud"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="reviewer-direct-launch-annotation-rect"]')).not.toBeNull();

    const buttons = Array.from(document.querySelectorAll('button')) as HTMLButtonElement[];
    const findButton = (title: string) => buttons.find((button) => button.title === title);

    findButton('文字批注')?.click();
    await nextTick();
    expect(toolStoreMock.setToolMode).toHaveBeenCalledWith('annotation');

    findButton('云线批注')?.click();
    await nextTick();
    expect(toolStoreMock.setToolMode).toHaveBeenCalledWith('annotation_cloud');

    findButton('矩形批注')?.click();
    await nextTick();
    expect(toolStoreMock.setToolMode).toHaveBeenCalledWith('annotation_rect');

    findButton('创建测量')?.click();
    await nextTick();
    const distanceButton = Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.includes('距离测量')) as HTMLButtonElement | undefined;
    const angleButton = Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.includes('角度测量')) as HTMLButtonElement | undefined;
    distanceButton?.click();
    await nextTick();
    expect(commandBusMock.emitCommand).toHaveBeenCalledWith('measurement.distance');

    findButton('创建测量')?.click();
    await nextTick();
    angleButton?.click();
    await nextTick();
    expect(commandBusMock.emitCommand).toHaveBeenCalledWith('measurement.angle');

    mounted.unmount();
  });

  it('U0 三行状态条：刚进任务是「本机 · 无草稿 / 未确认」，云端那一行 U3 前不出现', async () => {
    const mounted = await mountReviewPanel();
    await settlePanel();

    const bar = document.querySelector('[data-testid="annotation-draft-status-bar"]');
    expect(bar).not.toBeNull();
    expect(bar?.querySelector('[data-testid="annotation-draft-status-local"]')?.getAttribute('data-state')).toBe('empty');
    expect(bar?.querySelector('[data-testid="annotation-draft-status-remote"]')).toBeNull();
    expect(bar?.querySelector('[data-testid="annotation-draft-status-confirmed"]')?.getAttribute('data-state')).toBe('never');
    expect(bar?.textContent).toContain('本机 · 无草稿');
    expect(bar?.textContent).toContain('未确认');

    mounted.unmount();
  });

  it('U0 三行状态条：有确认记录时「已确认」那一行按本任务确认记录条数报修订号', async () => {
    sortedConfirmedRecords.value = [
      {
        id: 'record-status-1',
        taskId: 'task-1',
        formId: 'FORM-001',
        confirmedAt: 1710000000000,
        note: '',
        annotations: [{ id: 'anno-status-1', title: '状态条批注', severity: 'high' }],
        cloudAnnotations: [],
        rectAnnotations: [],
        obbAnnotations: [],
        measurements: [],
      },
    ] as never[];
    confirmedRecordCount.value = 1;
    totalConfirmedAnnotations.value = 1;

    const mounted = await mountReviewPanel();
    await settlePanel();

    const confirmedRow = document.querySelector('[data-testid="annotation-draft-status-confirmed"]');
    expect(confirmedRow).not.toBeNull();
    expect(confirmedRow?.textContent).toContain('已确认到修订 1');
    expect(['up-to-date', 'has-unconfirmed-changes']).toContain(confirmedRow?.getAttribute('data-state'));

    mounted.unmount();
  });

  it('exposes automation hook to create mock measurements for reviewer e2e', async () => {
    window.history.replaceState({}, '', '/?automation_review=1');

    const mounted = await mountReviewPanel();
    await settlePanel();

    const hook = (window as Window & {
      __plant3dReviewerE2E?: {
        addMockMeasurement?: (kind?: 'distance' | 'angle') => string;
      };
    }).__plant3dReviewerE2E;

    expect(typeof hook?.addMockMeasurement).toBe('function');
    const measurementId = hook?.addMockMeasurement?.();
    expect(measurementId).toBeTruthy();
    expect(toolStoreMock.addMeasurement).toHaveBeenCalledWith(expect.objectContaining({
      id: measurementId,
      kind: 'distance',
      origin: expect.objectContaining({
        entityId: expect.stringContaining('24381_145018'),
        worldPos: [0, 0, 0],
      }),
      target: expect.objectContaining({
        entityId: expect.stringContaining('24381_145018'),
        worldPos: [1, 0, 0],
      }),
      visible: true,
      createdAt: expect.any(Number),
    }));

    mounted.unmount();
  });

  it('exposes automation hook to create new-shape text annotations for reviewer e2e', async () => {
    window.history.replaceState({}, '', '/?automation_review=1');

    const mounted = await mountReviewPanel();
    await settlePanel();

    const hook = (window as Window & {
      __plant3dReviewerE2E?: {
        addMockAnnotation?: (title?: string, description?: string) => string;
      };
    }).__plant3dReviewerE2E;

    expect(typeof hook?.addMockAnnotation).toBe('function');
    const annotationId = hook?.addMockAnnotation?.('新结构批注', '评论线程回归批注');
    expect(annotationId).toBeTruthy();
    expect(toolStoreMock.addAnnotation).toHaveBeenCalledWith(expect.objectContaining({
      id: annotationId,
      entityId: '24381/145018',
      worldPos: [0, 0, 0],
      glyph: '1',
      refno: '24381/145018',
      refnos: ['24381/145018'],
      title: '新结构批注',
      description: '评论线程回归批注',
      visible: true,
      createdAt: expect.any(Number),
    }));

    mounted.unmount();
  });

  it('automation hook refreshes a persisted comment thread with formal review context', async () => {
    window.history.replaceState({}, '', '/?automation_review=1');
    toolStoreMock.annotations.value = [
      {
        id: 'restore-annot-1',
        entityId: '24381/145018',
        formId: 'FORM-001',
        taskId: 'task-1',
        worldPos: [0, 0, 0],
        glyph: '1',
        refno: '24381/145018',
        refnos: ['24381/145018'],
        title: 'restore 自动化批注 24381_145018',
        description: '刷新恢复自动化持久化批注',
        visible: true,
        createdAt: 1710000000000,
      },
    ];
    toolStoreMock.getAnnotationComments.mockReturnValue([
      {
        id: 'comment-1',
        annotationId: 'restore-annot-1',
        annotationType: 'text',
        authorId: 'proofreader_001',
        authorName: 'JH',
        authorRole: UserRole.PROOFREADER,
        content: '评论线程回归',
        createdAt: 1710000000100,
      },
    ]);

    const mounted = await mountReviewPanel();
    await settlePanel();

    const hook = (window as Window & {
      __plant3dReviewerE2E?: {
        refreshAnnotationCommentThread?: (type?: string, id?: string) => Promise<number>;
      };
    }).__plant3dReviewerE2E;

    expect(typeof hook?.refreshAnnotationCommentThread).toBe('function');
    await expect(hook?.refreshAnnotationCommentThread?.('text', 'restore-annot-1')).resolves.toBe(1);
    expect(refreshCommentThreadMock).toHaveBeenCalledWith({
      annotationType: 'text',
      annotationId: 'restore-annot-1',
      formId: 'FORM-001',
      taskId: 'task-1',
    });
    expect(toolStoreMock.activeAnnotationId.value).toBe('restore-annot-1');
    expect(toolStoreMock.getAnnotationComments).toHaveBeenCalledWith(
      'text',
      'restore-annot-1',
      'FORM-001',
      'task-1',
    );

    mounted.unmount();
  }, 10_000);

  it('shows explicit missing-task embed empty state for reviewer landing', async () => {
    currentTask.value = null;
    sessionStorage.setItem('embed_landing_state', JSON.stringify({
      target: 'reviewer',
      formId: 'FORM-EMBED-EMPTY',
      restoreStatus: 'missing',
      primaryPanelId: 'review',
      visiblePanelIds: ['review'],
    }));

    const mounted = await mountReviewPanel();
    await settlePanel();

    expect(document.body.textContent).toContain('单据未绑定任务，暂无法审核');
    expect(document.body.textContent).toContain('FORM-EMBED-EMPTY');

    mounted.unmount();
  });

  it('shows explicit no-form embed empty state for reviewer landing', async () => {
    currentTask.value = null;
    sessionStorage.setItem('embed_landing_state', JSON.stringify({
      target: 'reviewer',
      formId: null,
      restoreStatus: 'no_form',
      primaryPanelId: 'review',
      visiblePanelIds: ['review'],
    }));

    const mounted = await mountReviewPanel();
    await settlePanel();

    expect(document.body.textContent).toContain('链接缺少有效的单据编号');

    mounted.unmount();
  });

  it('syncs late-arriving reviewer landing state into an already mounted panel', async () => {
    currentTask.value = null;
    sessionStorage.setItem('embed_landing_state', JSON.stringify({
      target: 'reviewer',
      formId: 'FORM-LATE-REVIEW',
      restoreStatus: 'missing',
      primaryPanelId: 'review',
      visiblePanelIds: ['review'],
    }));

    const mounted = await mountReviewPanel();
    await settlePanel();

    expect(document.body.textContent).toContain('单据未绑定任务，暂无法审核');

    sessionStorage.setItem('embed_landing_state', JSON.stringify({
      target: 'reviewer',
      formId: null,
      restoreStatus: 'no_form',
      primaryPanelId: 'review',
      visiblePanelIds: ['review'],
    }));
    window.dispatchEvent(new CustomEvent('plant3d:embed-landing-state-updated'));
    await settlePanel();

    expect(document.body.textContent).toContain('链接缺少有效的单据编号');

    mounted.unmount();
  });

  it('有未确认数据时，提交流转会直接被拦住', async () => {
    vi.stubEnv('VITE_REVIEW_ENABLE_INTERNAL_WORKFLOW_MODE', '1');
    toolStoreMock.annotations.value = [
      {
        id: 'draft-annotation-1',
        entityId: 'entity-1',
        worldPos: [0, 0, 0],
        visible: true,
        glyph: '1',
        title: '待确认批注',
        description: '尚未确认',
        createdAt: 1710000000000,
      },
    ];

    const mounted = await mountReviewPanel();
    await settlePanel();
    await expandWorkflowTransfer();

    const openDialogButton = Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('确认流转至审核')) as HTMLButtonElement | undefined;
    openDialogButton?.click();
    await settlePanel();

    const confirmButton = document.querySelector('[data-testid="workflow-submit-confirm"]') as HTMLButtonElement | null;
    confirmButton?.click();
    await settlePanel();

    expect(reviewAnnotationCheckMock).not.toHaveBeenCalled();
    expect(submitTaskToNextNodeMock).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('请先确认数据，再执行流转');

    mounted.unmount();
  });

  it('只有 OBB 改动时，不会因为未确认数据阻塞提交流转', async () => {
    vi.stubEnv('VITE_REVIEW_ENABLE_INTERNAL_WORKFLOW_MODE', '1');
    toolStoreMock.obbAnnotations.value = [
      {
        id: 'draft-obb-1',
        entityId: 'entity-obb-1',
        worldPos: [0, 0, 0],
        width: 1,
        height: 1,
        depth: 1,
        visible: true,
        title: '仅 OBB 变化',
        createdAt: 1710000000000,
      },
    ];

    const mounted = await mountReviewPanel();
    await settlePanel();
    await expandWorkflowTransfer();

    const openDialogButton = Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('确认流转至审核')) as HTMLButtonElement | undefined;
    openDialogButton?.click();
    await settlePanel();

    const confirmButton = document.querySelector('[data-testid="workflow-submit-confirm"]') as HTMLButtonElement | null;
    confirmButton?.click();
    await settlePanel();

    expect(reviewAnnotationCheckMock).toHaveBeenCalledWith(expect.objectContaining({
      taskId: 'task-1',
      currentNode: 'jd',
      includedTypes: ['text', 'cloud', 'rect', 'obb'],
    }));
    expect(submitTaskToNextNodeMock).toHaveBeenCalledWith('task-1', 'mock submit comment');
    expect(document.body.textContent).not.toContain('请先确认数据，再执行流转');

    mounted.unmount();
  });

  it('批注检查返回 block 时，会阻止继续提交', async () => {
    vi.stubEnv('VITE_REVIEW_ENABLE_INTERNAL_WORKFLOW_MODE', '1');
    reviewAnnotationCheckMock.mockResolvedValue({
      success: true,
      data: {
        passed: false,
        recommendedAction: 'block',
        currentNode: 'jd',
        summary: {
          total: 1,
          open: 0,
          pendingReview: 1,
          approved: 0,
          rejected: 0,
        },
        blockers: [],
        message: '存在待确认批注，请逐条确认后再继续',
      },
    });

    const mounted = await mountReviewPanel();
    await settlePanel();
    await expandWorkflowTransfer();

    const openDialogButton = Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('确认流转至审核')) as HTMLButtonElement | undefined;
    openDialogButton?.click();
    await settlePanel();

    const confirmButton = document.querySelector('[data-testid="workflow-submit-confirm"]') as HTMLButtonElement | null;
    confirmButton?.click();
    await settlePanel();

    expect(reviewAnnotationCheckMock).toHaveBeenCalledWith(expect.objectContaining({
      taskId: 'task-1',
      currentNode: 'jd',
      includedTypes: ['text', 'cloud', 'rect', 'obb'],
    }));
    expect(submitTaskToNextNodeMock).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('存在待确认批注，请逐条确认后再继续');

    mounted.unmount();
  });

  it('批注检查返回 return 时，会提示当前应驳回', async () => {
    vi.stubEnv('VITE_REVIEW_ENABLE_INTERNAL_WORKFLOW_MODE', '1');
    reviewAnnotationCheckMock.mockResolvedValue({
      success: true,
      data: {
        passed: false,
        recommendedAction: 'return',
        currentNode: 'sh',
        summary: {
          total: 1,
          open: 0,
          pendingReview: 0,
          approved: 0,
          rejected: 1,
        },
        blockers: [],
        message: '存在未通过批注，应先驳回或重新处理',
      },
    });
    currentTask.value = createTask({
      id: 'task-sh',
      formId: 'FORM-SH',
      currentNode: 'sh',
      status: 'in_review',
    });

    const mounted = await mountReviewPanel();
    await settlePanel();
    await expandWorkflowTransfer();

    const openDialogButton = Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('确认流转至批准')) as HTMLButtonElement | undefined;
    openDialogButton?.click();
    await settlePanel();

    const confirmButton = document.querySelector('[data-testid="workflow-submit-confirm"]') as HTMLButtonElement | null;
    confirmButton?.click();
    await settlePanel();

    expect(submitTaskToNextNodeMock).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('存在未通过批注，应先驳回或重新处理');

    mounted.unmount();
  });

  it('批注检查通过时，保持原有提交流转链路', async () => {
    vi.stubEnv('VITE_REVIEW_ENABLE_INTERNAL_WORKFLOW_MODE', '1');
    const mounted = await mountReviewPanel();
    await settlePanel();
    await expandWorkflowTransfer();

    const openDialogButton = Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('确认流转至审核')) as HTMLButtonElement | undefined;
    openDialogButton?.click();
    await settlePanel();

    const confirmButton = document.querySelector('[data-testid="workflow-submit-confirm"]') as HTMLButtonElement | null;
    confirmButton?.click();
    await settlePanel();

    expect(reviewAnnotationCheckMock).toHaveBeenCalledWith(expect.objectContaining({
      taskId: 'task-1',
      formId: 'FORM-001',
      currentNode: 'jd',
    }));
    expect(submitTaskToNextNodeMock).toHaveBeenCalledWith('task-1', 'mock submit comment');
    expect(loadReviewTasksMock).toHaveBeenCalled();
    expect(loadWorkflowMock).toHaveBeenCalledWith('task-1');

    mounted.unmount();
  });

  it('Reviewer 工作台只显示统一批注单，单击行后在原位展开完整处理卡', async () => {
    toolStoreMock.annotations.value = [
      {
        id: 'ann-reviewer-1',
        formId: 'FORM-001',
        entityId: 'entity-1',
        worldPos: [0, 0, 0],
        visible: true,
        glyph: '1',
        title: 'reviewer 批注',
        description: 'description',
        severity: 'medium',
        refnos: ['comp-1'],
        createdAt: 1710000000000,
      },
    ];

    const mounted = await mountReviewPanel();
    await settlePanel();

    expect(document.querySelector('[data-testid="reviewer-annotation-list-view-mode-tabs"]')).toBeNull();
    expect(document.querySelector('[data-testid="annotation-sheet-workspace"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="annotation-table-view"]')).not.toBeNull();

    if (!document.querySelector('[data-testid="annotation-table-expanded-ann-reviewer-1"]')) {
      (document.querySelector('[data-testid="annotation-table-row-ann-reviewer-1"]') as HTMLElement | null)?.click();
      await settlePanel();
    }
    expect(document.querySelector('[data-testid="annotation-table-expanded-ann-reviewer-1"]')).not.toBeNull();
    expect(document.querySelectorAll('[data-testid="timeline-stub"]')).toHaveLength(1);

    mounted.unmount();
  });

  it('Reviewer 显式定位按钮飞到模型且不收起当前行内处理卡', async () => {
    toolStoreMock.annotations.value = [
      {
        id: 'ann-reviewer-2',
        formId: 'FORM-001',
        entityId: 'entity-2',
        worldPos: [0, 0, 0],
        visible: true,
        glyph: '1',
        title: '需双击的批注',
        description: 'dbl click',
        severity: 'medium',
        refnos: ['comp-2'],
        createdAt: 1710000000000,
      },
    ];
    showModelByRefnosWithAckMock.mockResolvedValue({ ok: ['comp-2'], fail: [], error: null });

    const mounted = await mountReviewPanel();
    await settlePanel();

    const row = document.querySelector('[data-testid="annotation-table-row-ann-reviewer-2"]') as HTMLElement | null;
    expect(row).not.toBeNull();
    if (!document.querySelector('[data-testid="annotation-table-expanded-ann-reviewer-2"]')) {
      row?.click();
      await settlePanel();
    }
    const locateButton = document.querySelector(
      '[data-testid="annotation-table-locate-ann-reviewer-2"]',
    ) as HTMLButtonElement | null;
    locateButton?.click();
    await settlePanel();

    expect(showModelByRefnosWithAckMock).toHaveBeenCalledWith(expect.objectContaining({
      refnos: ['comp-2'],
    }));
    expect(dockApiMock.ensurePanelAndActivate).toHaveBeenCalledWith('viewer');
    expect(document.querySelector('[data-testid="annotation-table-expanded-ann-reviewer-2"]')).not.toBeNull();

    mounted.unmount();
  });

  it('Reviewer 定位回执里加载失败的元素在行内处理卡上降级为「元素不存在」（ADR-0050），再次定位成功即撤销', async () => {
    toolStoreMock.annotations.value = [
      {
        id: 'ann-reviewer-3',
        formId: 'FORM-001',
        entityId: 'entity-3',
        worldPos: [0, 0, 0],
        visible: true,
        glyph: '1',
        title: '关联元素已被删的批注',
        description: 'stale binding',
        severity: 'medium',
        refnos: ['comp-3'],
        createdAt: 1710000000000,
      },
    ];
    // 有元素失败时 error 也带话——这一档不能被当成传输错误跳过
    showModelByRefnosWithAckMock.mockResolvedValue({
      ok: [],
      fail: [{ refno: 'comp-3', error: 'HTTP 404 model unit not found' }],
      error: '关联元素全部加载失败',
    });
    const { useAnnotationBindingResolve } = await import('@/composables/useAnnotationBindingResolve');
    useAnnotationBindingResolve().resetForTests();

    const mounted = await mountReviewPanel();
    await settlePanel();
    const row = document.querySelector('[data-testid="annotation-table-row-ann-reviewer-3"]') as HTMLElement | null;
    expect(row).not.toBeNull();
    if (!document.querySelector('[data-testid="annotation-table-expanded-ann-reviewer-3"]')) {
      row?.click();
      await settlePanel();
    }
    const q = (selector: string) => document.querySelector<HTMLElement>(selector);
    // 展开即解析：模型还没装 → 「未加载」，仍可定位
    expect(q('[data-testid="annotation-binding-state-comp-3"]')?.textContent).toContain('未加载');
    expect(q('[data-testid="annotation-cloud-locate-comp-3"]')).not.toBeNull();

    (q('[data-testid="annotation-table-locate-ann-reviewer-3"]') as HTMLButtonElement | null)?.click();
    await settlePanel();

    expect(showModelByRefnosWithAckMock).toHaveBeenCalledWith(expect.objectContaining({ refnos: ['comp-3'] }));
    expect(q('[data-testid="annotation-binding-state-comp-3"]')?.textContent).toContain('元素不存在');
    expect(q('[data-testid="annotation-binding-state-comp-3"]')?.getAttribute('title')).toContain('HTTP 404 model unit not found');
    expect(q('[data-testid="annotation-cloud-locate-comp-3"]')).toBeNull();
    expect(q('[data-testid="annotation-binding-resolve-summary"]')?.textContent).toContain('可用');

    showModelByRefnosWithAckMock.mockResolvedValue({ ok: ['comp-3'], fail: [], error: null });
    (q('[data-testid="annotation-table-locate-ann-reviewer-3"]') as HTMLButtonElement | null)?.click();
    await settlePanel();
    expect(q('[data-testid="annotation-binding-state-comp-3"]')?.textContent).not.toContain('元素不存在');
    expect(q('[data-testid="annotation-cloud-locate-comp-3"]')).not.toBeNull();

    useAnnotationBindingResolve().resetForTests();
    mounted.unmount();
  });

  it('Reviewer 处理成功后自动展开下一条当前角色可处理批注', async () => {
    toolStoreMock.annotations.value = [
      {
        id: 'ann-reviewer-fixed',
        formId: 'FORM-001',
        entityId: 'entity-fixed',
        worldPos: [0, 0, 0],
        visible: true,
        glyph: '1',
        title: '已修改 reviewer 批注',
        description: 'fixed',
        severity: 'medium',
        refnos: ['comp-fixed'],
        createdAt: 1710000000000,
        reviewState: {
          resolutionStatus: 'fixed',
          decisionStatus: 'pending',
          updatedAt: 1710000000100,
          history: [],
        },
      },
      {
        id: 'ann-reviewer-wont-fix',
        formId: 'FORM-001',
        entityId: 'entity-wont-fix',
        worldPos: [0, 0, 0],
        visible: true,
        glyph: '2',
        title: '不需解决 reviewer 批注',
        description: 'wont fix',
        severity: 'medium',
        refnos: ['comp-wont-fix'],
        createdAt: 1710000000100,
        reviewState: {
          resolutionStatus: 'wont_fix',
          decisionStatus: 'pending',
          updatedAt: 1710000000200,
          history: [],
        },
      },
    ];
    const mounted = await mountReviewPanel();
    await settlePanel();

    const fixedRow = document.querySelector('[data-testid="annotation-table-row-ann-reviewer-fixed"]') as HTMLElement | null;
    expect(fixedRow).not.toBeNull();
    fixedRow?.click();
    await settlePanel();

    expect(document.querySelector('[data-testid="annotation-table-expanded-ann-reviewer-fixed"]')).not.toBeNull();
    (document.querySelector('[data-testid="timeline-complete"]') as HTMLButtonElement | null)?.click();
    await settlePanel();

    expect(document.querySelector('[data-testid="annotation-table-expanded-ann-reviewer-wont-fix"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="annotation-table-expanded-ann-reviewer-fixed"]')).toBeNull();

    mounted.unmount();
  });

  it('Reviewer 忽略旧 viewMode 持久化值并始终进入统一批注单', async () => {
    persistenceState.set('annotationListViewMode', 'table');
    toolStoreMock.annotations.value = [
      {
        id: 'ann-reviewer-3',
        formId: 'FORM-001',
        entityId: 'entity-3',
        worldPos: [0, 0, 0],
        visible: true,
        glyph: '1',
        title: '持久化恢复测试',
        description: 'persist restore',
        severity: 'low',
        refnos: ['comp-3'],
        createdAt: 1710000000000,
      },
    ];

    const mounted = await mountReviewPanel();
    await settlePanel();

    expect(document.querySelector('[data-testid="annotation-table-view"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="reviewer-annotation-list-view-mode-tabs"]')).toBeNull();
    expect(persistenceStorageKeys).not.toContain('plant3d-web-nav-state-reviewer-workbench-v1');

    mounted.unmount();
  });

  it('Reviewer 外部单据只有一条批注时首屏自动展开且不依赖 view-mode bus', async () => {
    toolStoreMock.annotations.value = [
      {
        id: 'ann-bus-1',
        formId: 'FORM-001',
        entityId: 'entity-bus-1',
        worldPos: [0, 0, 0],
        visible: true,
        glyph: '1',
        title: 'bus test',
        description: 'bus test',
        severity: 'medium',
        refnos: ['comp-bus-1'],
        createdAt: 1710000000000,
      },
    ];

    const mounted = await mountReviewPanel();
    await settlePanel();
    expect(document.querySelector('[data-testid="annotation-table-expanded-ann-bus-1"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="reviewer-annotation-list-view-mode-tabs"]')).toBeNull();

    mounted.unmount();
  });

  it('Reviewer 表格内修改错误标记时，保存会带当前 formId 和 taskId', async () => {
    toolStoreMock.annotations.value = [
      {
        id: 'ann-inline-severity',
        formId: 'FORM-001',
        authorId: 'reviewer-1',
        entityId: 'entity-inline-1',
        worldPos: [0, 0, 0],
        visible: true,
        glyph: '1',
        title: '表格错误标记',
        description: 'inline severity',
        severity: undefined,
        refnos: ['comp-inline-1'],
        createdAt: 1710000000000,
      },
    ];
    persistenceState.set('annotationListViewMode', 'table');

    const mounted = await mountReviewPanel();
    await settlePanel();

    const select = document.querySelector<HTMLSelectElement>('[data-testid="annotation-table-severity-editor-ann-inline-severity"]');
    expect(select).not.toBeNull();
    select!.value = 'drawing';
    select!.dispatchEvent(new Event('change', { bubbles: true }));
    await settlePanel();

    expect(saveAnnotationSeverityMock).toHaveBeenCalledWith('text', 'ann-inline-severity', 'drawing', {
      formId: 'FORM-001',
      taskId: 'task-1',
    });

    mounted.unmount();
  });

  it('Reviewer 表格内修改标题时，保存会带当前 formId 和 taskId', async () => {
    toolStoreMock.annotations.value = [
      {
        id: 'ann-inline-title',
        formId: 'FORM-001',
        authorId: 'reviewer-1',
        entityId: 'entity-inline-2',
        worldPos: [0, 0, 0],
        visible: true,
        glyph: '1',
        title: '旧标题',
        description: 'inline title',
        severity: 'general',
        refnos: ['comp-inline-2'],
        createdAt: 1710000000000,
      },
    ];
    persistenceState.set('annotationListViewMode', 'table');

    const mounted = await mountReviewPanel();
    await settlePanel();

    const titleButton = document.querySelector<HTMLButtonElement>('[data-testid="annotation-table-title-ann-inline-title"]');
    expect(titleButton).not.toBeNull();
    titleButton!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await settlePanel();

    const input = document.querySelector<HTMLInputElement>('[data-testid="annotation-table-title-input-ann-inline-title"]');
    expect(input).not.toBeNull();
    input!.value = '新标题';
    input!.dispatchEvent(new Event('input', { bubbles: true }));
    input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settlePanel();

    expect(saveAnnotationBasicFieldsMock).toHaveBeenCalledWith('text', 'ann-inline-title', { title: '新标题' }, {
      formId: 'FORM-001',
      taskId: 'task-1',
    });

    mounted.unmount();
  });

  it('Reviewer 表格 copy-feedback 事件正确分发 toast · PR 8', async () => {
    toolStoreMock.annotations.value = [
      {
        id: 'ann-reviewer-4',
        formId: 'FORM-001',
        entityId: 'entity-4',
        worldPos: [0, 0, 0],
        visible: true,
        glyph: '1',
        title: 'copy feedback',
        description: 'copy feedback',
        severity: 'high',
        refnos: ['comp-4'],
        createdAt: 1710000000000,
      },
    ];
    persistenceState.set('annotationListViewMode', 'table');

    const mounted = await mountReviewPanel();
    await settlePanel();

    const tableEl = document.querySelector('[data-testid="annotation-table-view"]');
    expect(tableEl).not.toBeNull();

    const vueInternals = (tableEl as unknown as { __vueParentComponent?: { emit: (event: string, payload: unknown) => void } }).__vueParentComponent;
    vueInternals?.emit('copy-feedback', {
      kind: 'refno',
      result: 'copied',
      item: { id: 'ann-reviewer-4' },
    });
    await settlePanel();

    expect(emitToastMock).toHaveBeenCalledWith(expect.objectContaining({
      message: '已复制构件编号',
      level: 'success',
    }));

    mounted.unmount();
  });

  describe('批注表格视图 form_id scope（2026-05-18 补丁）', () => {
    // 与同文件的 `external sj form-focused mode only shows existing scoped annotations` 镜像，
    // 但聚焦在「批注表格」分支：annotationWorkspaceItems 应当和 allAnnotationItems
    // 一样按 isExternalSjFormFocused + activeReviewFormId 过滤，否则切到表格视图
    // 会泄露其它 form_id 的批注（违反 .plannotator/plan-sj-reject-ui.md §6）。

    function seedTwoFormAnnotations() {
      toolStoreMock.annotationCount.value = 2;
      toolStoreMock.annotations.value = [
        {
          id: 'ann-current-form',
          formId: 'FORM-001',
          entityId: 'entity-current',
          worldPos: [0, 0, 0],
          visible: true,
          glyph: '1',
          title: '当前单据批注_scope',
          description: '只在当前单据可见',
          severity: 'medium',
          refnos: ['V-01'],
          createdAt: 1710000000000,
        },
        {
          id: 'ann-other-form',
          formId: 'FORM-OTHER',
          entityId: 'entity-other',
          worldPos: [0, 0, 0],
          visible: true,
          glyph: '2',
          title: '其他单据批注_scope',
          description: '不应在 SJ 外部聚焦模式出现',
          severity: 'medium',
          refnos: ['P-02'],
          createdAt: 1710000001000,
        },
      ];
    }

    it('SJ 外部 form_id 聚焦模式下，批注表格视图只显示当前 form_id 的批注', async () => {
      sessionStorage.setItem('plant3d_workflow_mode', 'external');
      sessionStorage.setItem('embed_mode_params', JSON.stringify({
        formId: 'FORM-001',
        userToken: null,
        userId: 'designer-1',
        workflowRole: 'sj',
        projectId: 'project-1',
        workflowMode: 'external',
        isEmbedMode: true,
      }));
      sessionStorage.setItem('embed_landing_state', JSON.stringify({
        target: 'reviewer',
        formId: 'FORM-001',
        restoreStatus: 'matched',
        restoredTaskId: 'task-sj-returned',
        primaryPanelId: 'review',
        visiblePanelIds: ['review'],
      }));
      currentTask.value = createTask({
        id: 'task-sj-returned',
        formId: 'FORM-001',
        currentNode: 'sj',
        status: 'draft',
      });
      seedTwoFormAnnotations();
      persistenceState.set('annotationListViewMode', 'table');

      const mounted = await mountReviewPanel();
      await settlePanel();

      expect(document.querySelector('[data-testid="annotation-table-view"]')).not.toBeNull();
      expect(document.body.textContent).toContain('当前单据批注_scope');
      expect(document.body.textContent).not.toContain('其他单据批注_scope');

      mounted.unmount();
    });

    it('activeReviewFormId 为空时（任何 reviewer 角色）批注表格视图不收敛，仍显示全部批注', async () => {
      // 没有 currentTask.formId / embed_landing_state.formId / embed_mode_params.formId 时，
      // activeReviewFormId 为 null → isExternalFormFocused=false → 不过滤。
      // 沿用 2026-05-18 §14 推广后的判断；旧版本要求 role==='sj'，新版本只看 form_id。
      currentTask.value = createTask({ formId: undefined as unknown as string });
      seedTwoFormAnnotations();
      persistenceState.set('annotationListViewMode', 'table');

      const mounted = await mountReviewPanel();
      await settlePanel();

      expect(document.querySelector('[data-testid="annotation-table-view"]')).not.toBeNull();
      expect(document.body.textContent).toContain('当前单据批注_scope');
      expect(document.body.textContent).toContain('其他单据批注_scope');

      mounted.unmount();
    });

    it('passive workflow + 非 SJ 角色（如 jd 校核）且带 form_id 时，批注表格视图按当前 form_id 收敛 · 2026-05-18 \u00a714 推广', async () => {
      // 产品规约：「不能跨 form_id 批注，看的就是对应单据的数据」。
      // 升级后的 isExternalFormFocusedMode 不再要求 role==='sj'，
      // 任意 reviewer 角色 + passive workflow + form_id 均启用 form_id scope。
      // 详见 .plannotator/plan-sj-reject-ui.md §6 与
      // 开发文档/三维校审/审核面板批注表格视图回归事故复盘-2026-05-17.md §14。
      sessionStorage.setItem('plant3d_workflow_mode', 'external');
      sessionStorage.setItem('embed_mode_params', JSON.stringify({
        formId: 'FORM-001',
        userToken: null,
        userId: 'checker-1',
        workflowRole: 'jd',
        projectId: 'project-1',
        workflowMode: 'external',
        isEmbedMode: true,
      }));
      currentTask.value = createTask({ formId: 'FORM-001', currentNode: 'jd' });
      seedTwoFormAnnotations();
      persistenceState.set('annotationListViewMode', 'table');

      const mounted = await mountReviewPanel();
      await settlePanel();

      expect(document.querySelector('[data-testid="annotation-table-view"]')).not.toBeNull();
      expect(document.body.textContent).toContain('当前单据批注_scope');
      expect(document.body.textContent).not.toContain('其他单据批注_scope');

      mounted.unmount();
    });

    it('passive workflow + sh 角色 + form_id 时，批注表格视图同样按当前 form_id 收敛 · 2026-05-18 \u00a714 推广', async () => {
      sessionStorage.setItem('plant3d_workflow_mode', 'external');
      sessionStorage.setItem('embed_mode_params', JSON.stringify({
        formId: 'FORM-001',
        userToken: null,
        userId: 'reviewer-1',
        workflowRole: 'sh',
        projectId: 'project-1',
        workflowMode: 'external',
        isEmbedMode: true,
      }));
      currentTask.value = createTask({ formId: 'FORM-001', currentNode: 'sh' });
      seedTwoFormAnnotations();
      persistenceState.set('annotationListViewMode', 'table');

      const mounted = await mountReviewPanel();
      await settlePanel();

      expect(document.querySelector('[data-testid="annotation-table-view"]')).not.toBeNull();
      expect(document.body.textContent).toContain('当前单据批注_scope');
      expect(document.body.textContent).not.toContain('其他单据批注_scope');

      mounted.unmount();
    });
  });

  it('确认后回放在 prepareClearanceRestore 抛错时，不清空 toolStore 批注且同步阻止二次覆盖保存 (#215)', async () => {
    const modelContext = {
      schemaVersion: 1 as const,
      project: 'AvevaMarineSample',
      dbnum: 7997,
      taskId: 'task-1',
      formId: 'FORM-001',
      node: 'jd',
      comparison: null,
    };
    const clearanceSnapshot = {
      schemaVersion: 1 as const,
      modelContext,
      coordinateSpaces: {
        component: 'design-world-m' as const,
        pipe: 'e3d-world-mm' as const,
        bran: 'e3d-world-mm' as const,
      },
      component: { records: [{ id: 'c-1' }] },
      pipe: { results: [] },
      bran: { branGroups: [] },
    };
    const cloudAnnotation = {
      id: 'cloud-215',
      formId: 'FORM-001',
      title: '未处理云线批注',
      refnos: ['24381_145018'],
    };

    toolStoreMock.cloudAnnotations.value = [cloudAnnotation];
    toolStoreMock.cloudAnnotationCount.value = 1;
    toolStoreMock.clearAll.mockImplementation(() => {
      toolStoreMock.annotations.value = [];
      toolStoreMock.cloudAnnotations.value = [];
      toolStoreMock.annotationCount.value = 0;
      toolStoreMock.cloudAnnotationCount.value = 0;
    });
    // 挂载阶段三维暂未就绪，保持本机待确认云线批注；点击确认后三维就绪，回放走到 prepareClearanceRestore 并抛错
    viewerWaitForReadyMock.mockResolvedValue(false);
    viewerToolsMock.value = { syncFromStore: vi.fn() };
    ensureReviewModelContextMock.value = vi.fn(async () => {});
    prepareBoundClearanceRestoreMock.mockImplementation(() => {
      throw new Error('本机净距结果与云端不同，已保留本机草稿；请选择保留本机或备份后恢复云端');
    });
    addConfirmedRecordMock.mockImplementationOnce(async () => {
      sortedConfirmedRecords.value = [
        {
          id: 'record-215',
          taskId: 'task-1',
          formId: 'FORM-001',
          confirmedAt: Date.now(),
          recordRevision: 'rev-215',
          annotations: [],
          cloudAnnotations: [cloudAnnotation],
          rectAnnotations: [],
          obbAnnotations: [],
          measurements: [],
          modelContext,
          clearanceSnapshot,
        } as never,
      ];
      return 'record-215';
    });

    const mounted = await mountReviewPanel();
    await settlePanel();

    const confirmButton = Array.from(document.querySelectorAll('button')).find((button) => (
      button.textContent?.includes('确认当前数据')
    )) as HTMLButtonElement | undefined;
    expect(confirmButton).toBeTruthy();
    expect(confirmButton?.disabled).toBe(false);
    expect(toolStoreMock.cloudAnnotations.value).toHaveLength(1);

    viewerWaitForReadyMock.mockResolvedValue(true);
    confirmButton!.click();
    await settlePanel();

    expect(addConfirmedRecordMock).toHaveBeenCalledTimes(1);
    expect(prepareBoundClearanceRestoreMock).toHaveBeenCalled();
    expect(toolStoreMock.clearAll).not.toHaveBeenCalled();
    expect(toolStoreMock.cloudAnnotations.value).toHaveLength(1);
    expect(toolStoreMock.cloudAnnotationCount.value).toBe(1);
    expect(confirmedRecordsRestoreError.value).toContain('本机净距结果与云端不同');
    expect(document.body.textContent).toContain('本机净距结果与云端不同');
    expect(confirmButton!.disabled).toBe(true);

    mounted.unmount();
  });

  it('同任务轮询仅节点或状态变化时不重新加载定位相机也不打断进行中测量，切单时正常定位 (#211)', async () => {
    viewerWaitForReadyMock.mockResolvedValue(true);
    currentTask.value = createTask({
      id: 'task-poll-1',
      formId: 'FORM-POLL-1',
      currentNode: 'jd',
      status: 'in_review',
    });

    const mounted = await mountReviewPanel();
    await settlePanel();

    expect(showModelByRefnosWithAckMock).toHaveBeenCalledTimes(1);
    expect(showModelByRefnosWithAckMock).toHaveBeenCalledWith(expect.objectContaining({
      refnos: ['V-01', 'P-02'],
      flyTo: true,
    }));

    showModelByRefnosWithAckMock.mockClear();
    loadWorkflowMock.mockClear();
    toolStoreMock.importJSON.mockClear();
    toolStoreMock.toolMode.value = 'measure-distance';

    // 同任务、同构件，仅另一角色流转导致节点变化：更新流程条，但不动相机也不重放打断测量
    currentTask.value = createTask({
      id: 'task-poll-1',
      formId: 'FORM-POLL-1',
      currentNode: 'sh',
      status: 'in_review',
    });
    await settlePanel();

    expect(showModelByRefnosWithAckMock).not.toHaveBeenCalled();
    expect(toolStoreMock.importJSON).not.toHaveBeenCalled();
    expect(toolStoreMock.toolMode.value).toBe('measure-distance');
    expect(loadWorkflowMock).toHaveBeenCalledWith('task-poll-1');

    // 切到另一张单：仍正常加载并飞行定位到新单构件
    currentTask.value = createTask({
      id: 'task-poll-2',
      formId: 'FORM-POLL-2',
      currentNode: 'jd',
      status: 'in_review',
      components: [
        {
          id: '24381_999999',
          refNo: '24381_999999',
          name: 'BRAN-2',
          type: 'BRAN',
        },
      ],
    });
    await settlePanel();

    expect(showModelByRefnosWithAckMock).toHaveBeenCalledTimes(1);
    expect(showModelByRefnosWithAckMock).toHaveBeenCalledWith(expect.objectContaining({
      refnos: ['24381/999999'],
      flyTo: true,
    }));

    mounted.unmount();
  });
});
