import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, onMounted, ref } from 'vue';

import type { ReviewTask } from '@/types/auth';

const {
  authVerifyTokenMock,
  clearAuthTokenMock,
  setAuthTokenMock,
  restoreEmbedWorkbenchContextMock,
  restoreEmbedFormSnapshotContextMock,
  switchProjectByIdMock,
  setCurrentTaskMock,
  importJsonMock,
  syncFromStoreMock,
  initializeMock,
  setEmbedUserMock,
  loadReviewTasksMock,
  clearCurrentUserSelectionMock,
  setDockApiMock,
  notifyDockLayoutChangeMock,
  setGlobalSelectedRefnoMock,
  waitForViewerReadyMock,
  showModelByRefnosWithAckMock,
  onCommandMock,
  ensurePanelAndActivateMock,
  dockPanelExistsMock,
  setAttributeDisplayModeMock,
  emitCommandMock,
  addConfirmedRecordMock,
  clearConfirmedRecordsMock,
} = vi.hoisted(() => ({
  authVerifyTokenMock: vi.fn(),
  clearAuthTokenMock: vi.fn(),
  setAuthTokenMock: vi.fn(),
  restoreEmbedWorkbenchContextMock: vi.fn(),
  restoreEmbedFormSnapshotContextMock: vi.fn(),
  switchProjectByIdMock: vi.fn(() => true),
  setCurrentTaskMock: vi.fn(async (..._args: unknown[]) => undefined),
  importJsonMock: vi.fn(),
  syncFromStoreMock: vi.fn(),
  initializeMock: vi.fn(async (..._args: unknown[]) => undefined),
  setEmbedUserMock: vi.fn(),
  loadReviewTasksMock: vi.fn(async (..._args: unknown[]) => undefined),
  clearCurrentUserSelectionMock: vi.fn(),
  setDockApiMock: vi.fn(),
  notifyDockLayoutChangeMock: vi.fn(),
  setGlobalSelectedRefnoMock: vi.fn(),
  waitForViewerReadyMock: vi.fn(async (..._args: unknown[]) => true),
  showModelByRefnosWithAckMock: vi.fn(async (..._args: unknown[]) => ({ ok: [], fail: [], error: null })),
  onCommandMock: vi.fn((_handler: (commandId: string) => void) => () => undefined),
  ensurePanelAndActivateMock: vi.fn(),
  dockPanelExistsMock: vi.fn((_panelId: string) => false),
  setAttributeDisplayModeMock: vi.fn(),
  emitCommandMock: vi.fn(),
  addConfirmedRecordMock: vi.fn(),
  clearConfirmedRecordsMock: vi.fn(),
}));

let ribbonCommandHandler: ((commandId: string) => void) | null = null;

type PanelStub = {
  id: string;
  api: {
    close: () => void;
    moveTo: (options: { group: PanelStub['group']; position: string }) => void;
    setActive: () => void;
  };
  group: {
    id: string;
    api: {
      width: number;
      height: number;
      isVisible: boolean;
      location?: { type: string };
      moveTo: (options: object) => void;
      setVisible: (value: boolean) => void;
      setSize: (size: { width?: number; height?: number }) => void;
    };
    panels: PanelStub[];
  };
};

const dockPanels = new Map<string, PanelStub>();
const addPanelFailures = new Map<string, Error>();
const activatedPanels: string[] = [];
let lastDockApi: ReturnType<typeof createDockApi> | null = null;
let groupAddedHandler: ((group: PanelStub['group']) => void) | null = null;
let groupRemovedHandler: ((group: PanelStub['group']) => void) | null = null;

function createPanel(id: string): PanelStub {
  const group = {
    id: `${id}-group`,
    api: {
      width: 350,
      height: 800,
      isVisible: true,
      moveTo: vi.fn(),
      setVisible: vi.fn((visible: boolean) => { group.api.isVisible = visible; }),
      setSize: vi.fn((size: { width?: number; height?: number }) => {
        if (typeof size.width === 'number') group.api.width = size.width;
        if (typeof size.height === 'number') group.api.height = size.height;
      }),
    },
    panels: [] as PanelStub[],
  };
  const panel: PanelStub = {
    id,
    api: {
      close: vi.fn(),
      moveTo: vi.fn(),
      setActive: vi.fn(() => {
        activatedPanels.push(id);
      }),
    },
    group,
  };
  group.panels.push(panel);
  return panel;
}

function createDockApi() {
  const dockApi = {
    layout: vi.fn(),
    addPanel: vi.fn((options: {
      id: string;
      component?: string;
      position?: { referencePanel?: PanelStub; direction?: string };
    }) => {
      const failure = addPanelFailures.get(options.id);
      if (failure) throw failure;
      const panel = createPanel(options.id);
      dockPanels.set(options.id, panel);
      return panel;
    }),
    getPanel: vi.fn((id: string) => dockPanels.get(id)),
    getGroup: vi.fn((id: string) => {
      for (const panel of dockPanels.values()) {
        if (panel.group.id === id) return panel.group;
      }
      return undefined;
    }),
    toJSON: vi.fn(() => ({
      grid: {},
      panels: Object.fromEntries(Array.from(dockPanels.keys()).map((id) => [id, {}])),
    })),
    fromJSON: vi.fn(),
    onDidLayoutChange: vi.fn(),
    onDidAddGroup: vi.fn((cb: (group: PanelStub['group']) => void) => {
      groupAddedHandler = cb;
    }),
    onDidRemoveGroup: vi.fn((cb: (group: PanelStub['group']) => void) => {
      groupRemovedHandler = cb;
    }),
    addPopoutGroup: vi.fn(),
    activeGroup: undefined,
  };
  lastDockApi = dockApi;
  return dockApi;
}

vi.mock('dockview-vue', () => ({
  DockviewVue: defineComponent({
    name: 'DockviewVueStub',
    emits: ['ready'],
    setup(_, { emit, attrs }) {
      onMounted(() => {
        emit('ready', { api: createDockApi() });
      });
      return () => h('div', { class: attrs.class });
    },
  }),
  themeLight: {},
}));

vi.mock('@/api/reviewApi', () => ({
  authVerifyToken: (...args: unknown[]) => authVerifyTokenMock(...args),
  clearAuthToken: (...args: unknown[]) => clearAuthTokenMock(...args),
  setAuthToken: (...args: unknown[]) => setAuthTokenMock(...args),
}));

vi.mock('@/components/review/embedContextRestore', () => ({
  restoreEmbedWorkbenchContext: (...args: unknown[]) => restoreEmbedWorkbenchContextMock(...args),
}));

vi.mock('@/components/review/embedFormSnapshotRestore', () => ({
  restoreEmbedFormSnapshotContext: (...args: unknown[]) => restoreEmbedFormSnapshotContextMock(...args),
}));

vi.mock('@/composables/useDockApi', () => ({
  dockPanelExists: (panelId: string) => dockPanelExistsMock(panelId),
  ensurePanelAndActivate: (...args: unknown[]) => ensurePanelAndActivateMock(...args),
  setDockApi: (...args: unknown[]) => setDockApiMock(...args),
  notifyDockLayoutChange: (...args: unknown[]) => notifyDockLayoutChangeMock(...args),
}));

vi.mock('@/composables/useModelProjects', () => ({
  useModelProjects: () => ({
    switchProjectById: switchProjectByIdMock,
  }),
}));

vi.mock('@/composables/usePdmsConsoleCommands', () => ({ usePdmsConsoleCommands: vi.fn() }));

vi.mock('@/composables/usePanelZones', () => ({
  DEFAULT_ZONE_SIZE: { left: 272, right: 280, bottom: 172 },
  syncPanelZones: vi.fn(),
  initPanelZones: vi.fn(),
  disposePanelZones: vi.fn(),
  getCollapsedZones: vi.fn(() => ['bottom']),
  getZoneSize: (zone: 'left' | 'right') => zone === 'left' ? 272 : 280,
  toggleZone: vi.fn(),
  onPanelOpened: vi.fn(),
  resetZoneState: vi.fn(),
  ZONE_PANELS: {
    left: ['modelTree'],
    right: [
      'measurement', 'dimension', 'annotation', 'manager', 'properties',
      'ptset', 'annotationStyle', 'renderModeSettings', 'materialConfig', 'review',
      'initiateReview', 'reviewerTasks', 'myTasks', 'designerCommentHandling',
      'modelVersionCompare', 'hydraulic', 'spatialCompute', 'ruleCheck',
    ],
    bottom: ['console', 'incrementRecords'],
  },
}));

const currentTaskRef = ref<ReviewTask | null>(null);
const pendingReviewTasksRef = ref<ReviewTask[]>([]);
const myInitiatedTasksRef = ref<ReviewTask[]>([]);
const returnedInitiatedTasksRef = ref<ReviewTask[]>([]);
const reviewTasksRef = ref<ReviewTask[]>([]);
const isReviewerRef = ref(false);
const isDesignerRef = ref(true);

vi.mock('@/composables/useReviewStore', () => ({
  useReviewStore: () => ({
    // 注：DockLayout.vue 的 isExternalSjReturnedFormFocused 读 reviewStore.currentTask.value，
    // mock 必须暴露 currentTask ref，否则触发 TypeError: Cannot read properties of undefined (reading 'value')。
    currentTask: currentTaskRef,
    setCurrentTask: (task: ReviewTask | null) => setCurrentTaskMock(task),
    addConfirmedRecord: (...args: unknown[]) => addConfirmedRecordMock(...args),
    clearConfirmedRecords: (...args: unknown[]) => clearConfirmedRecordsMock(...args),
    exportReviewData: vi.fn(() => '{}'),
  }),
}));

vi.mock('@/composables/useSelectionStore', () => ({
  setGlobalSelectedRefno: (...args: unknown[]) => setGlobalSelectedRefnoMock(...args),
}));

vi.mock('@/composables/useTaskCreationStore', () => ({
  useTaskCreationStore: () => ({
    setPresetType: vi.fn(),
  }),
}));

vi.mock('@/composables/useToolStore', () => ({
  useToolStore: () => ({
    importJSON: (...args: unknown[]) => importJsonMock(...args),
    tools: ref({ syncFromStore: (...args: unknown[]) => syncFromStoreMock(...args) }),
    annotationCount: ref(0),
    cloudAnnotationCount: ref(0),
    rectAnnotationCount: ref(0),
    obbAnnotationCount: ref(0),
    measurementCount: ref(0),
    annotations: ref([]),
    cloudAnnotations: ref([]),
    rectAnnotations: ref([]),
    obbAnnotations: ref([]),
    measurements: ref([]),
    clearAll: vi.fn(),
    setAttributeDisplayMode: (...args: unknown[]) => setAttributeDisplayModeMock(...args),
  }),
}));

vi.mock('@/composables/useUserStore', () => ({
  useUserStore: () => ({
    initialize: () => initializeMock(),
    setEmbedUser: (...args: unknown[]) => setEmbedUserMock(...args),
    loadReviewTasks: () => loadReviewTasksMock(),
    clearCurrentUserSelection: (...args: unknown[]) => clearCurrentUserSelectionMock(...args),
    pendingReviewTasks: pendingReviewTasksRef,
    myInitiatedTasks: myInitiatedTasksRef,
    returnedInitiatedTasks: returnedInitiatedTasksRef,
    reviewTasks: reviewTasksRef,
    currentUser: ref({ id: 'local-user', role: 'designer' }),
    currentUserId: ref('local-user'),
    isReviewer: isReviewerRef,
    isDesigner: isDesignerRef,
  }),
}));

vi.mock('@/composables/useViewerContext', () => ({
  useViewerContext: () => ({
    tools: ref({ syncFromStore: (...args: unknown[]) => syncFromStoreMock(...args) }),
  }),
  showModelByRefnosWithAck: (options: unknown) => showModelByRefnosWithAckMock(options),
  waitForViewerReady: (options?: unknown) => waitForViewerReadyMock(options),
}));

vi.mock('@/ribbon/commandBus', () => ({
  onCommand: (handler: (commandId: string) => void) => onCommandMock(handler),
  emitCommand: (...args: unknown[]) => emitCommandMock(...args),
}));

function createTask(overrides: Partial<ReviewTask> = {}): ReviewTask {
  return {
    id: 'task-claims-1',
    formId: 'FORM-CLAIMS-1',
    title: '审核任务',
    description: 'desc',
    modelName: 'Hull',
    status: 'submitted',
    priority: 'medium',
    requesterId: 'designer-1',
    requesterName: '设计人',
    reviewerId: 'checker-1',
    reviewerName: '校核人',
    checkerId: 'checker-1',
    checkerName: '校核人',
    approverId: 'approver-1',
    approverName: '审核人',
    components: [],
    createdAt: 1710000000000,
    updatedAt: 1710000000000,
    currentNode: 'jd',
    workflowHistory: [],
    ...overrides,
  };
}

async function flushAsyncWork() {
  await vi.dynamicImportSettled();
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

function createStorageMock() {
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

async function mountDockLayout() {
  const { default: DockLayout } = await import('./DockLayout.vue');
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({
    render: () => h(DockLayout),
  });
  app.mount(host);
  await flushAsyncWork();
  return {
    host,
    app,
    unmount: () => {
      app.unmount();
      host.remove();
    },
  };
}

describe('DockLayout embed bootstrap', () => {
  beforeEach(() => {
    vi.resetModules();
    dockPanels.clear();
    addPanelFailures.clear();
    activatedPanels.length = 0;
    lastDockApi = null;
    groupAddedHandler = null;
    groupRemovedHandler = null;
    document.body.innerHTML = '';
    window.history.replaceState({}, '', '/');
    Object.defineProperty(globalThis, 'localStorage', {
      value: createStorageMock(),
      configurable: true,
    });
    Object.defineProperty(globalThis, 'sessionStorage', {
      value: createStorageMock(),
      configurable: true,
    });
    authVerifyTokenMock.mockReset();
    clearAuthTokenMock.mockReset();
    setAuthTokenMock.mockReset();
    restoreEmbedWorkbenchContextMock.mockReset();
    restoreEmbedFormSnapshotContextMock.mockReset();
    switchProjectByIdMock.mockReset();
    setCurrentTaskMock.mockReset();
    importJsonMock.mockReset();
    syncFromStoreMock.mockReset();
    initializeMock.mockReset();
    setEmbedUserMock.mockReset();
    loadReviewTasksMock.mockReset();
    clearCurrentUserSelectionMock.mockReset();
    setDockApiMock.mockReset();
    notifyDockLayoutChangeMock.mockReset();
    setGlobalSelectedRefnoMock.mockReset();
    waitForViewerReadyMock.mockReset();
    showModelByRefnosWithAckMock.mockReset();
    onCommandMock.mockReset();
    ensurePanelAndActivateMock.mockReset();
    dockPanelExistsMock.mockReset();
    setAttributeDisplayModeMock.mockReset();
    ribbonCommandHandler = null;

    pendingReviewTasksRef.value = [createTask()];
    myInitiatedTasksRef.value = [];
    returnedInitiatedTasksRef.value = [];
    reviewTasksRef.value = [createTask()];
    isReviewerRef.value = false;
    isDesignerRef.value = true;

    switchProjectByIdMock.mockReturnValue(true);
    initializeMock.mockResolvedValue(undefined);
    loadReviewTasksMock.mockResolvedValue(undefined);
    restoreEmbedWorkbenchContextMock.mockResolvedValue({
      target: 'reviewer',
      restoreStatus: 'matched',
      restoredTaskId: 'task-claims-1',
      restoredTaskSummary: null,
      restoredTaskDraft: null,
      restoredTask: createTask(),
    });
    restoreEmbedFormSnapshotContextMock.mockResolvedValue({
      modelRefnos: [],
      recordCount: 0,
      attachmentCount: 0,
      attachments: [],
      task: createTask(),
    });
    waitForViewerReadyMock.mockResolvedValue(true);
    showModelByRefnosWithAckMock.mockResolvedValue({ ok: [], fail: [], error: null });
    dockPanelExistsMock.mockReturnValue(false);
    onCommandMock.mockImplementation((handler: (commandId: string) => void) => {
      ribbonCommandHandler = handler;
      return () => undefined;
    });
    window.history.replaceState({}, '', '/');
  });

  it('在 token-only 模式下按 verified claims 初始化 reviewer 上下文并忽略冲突 query', async () => {
    window.history.replaceState(
      {},
      '',
      '/?user_token=jwt-reviewer&project_id=WRONG-PROJECT&form_id=WRONG-FORM&user_id=WRONG-USER&user_role=sj&workflow_mode=external',
    );

    authVerifyTokenMock.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: {
        valid: true,
        claims: {
          projectId: 'PROJECT-CLAIMS',
          userId: 'checker-1',
          formId: 'FORM-CLAIMS-1',
          role: 'jd',
          workflowMode: 'manual',
          exp: 1999999999,
          iat: 1700000000,
        },
      },
    });

    const mounted = await mountDockLayout();

    expect(setAuthTokenMock).toHaveBeenCalledWith('jwt-reviewer');
    expect(authVerifyTokenMock).toHaveBeenCalledWith('jwt-reviewer');
    expect(setEmbedUserMock).toHaveBeenCalledWith('checker-1', 'jd', { verified: true });
    expect(switchProjectByIdMock).toHaveBeenCalledWith('PROJECT-CLAIMS');
    expect(restoreEmbedWorkbenchContextMock).toHaveBeenCalledWith(expect.objectContaining({
      target: 'reviewer',
      formId: 'FORM-CLAIMS-1',
      passiveWorkflowMode: true,
    }));

    const persisted = JSON.parse(sessionStorage.getItem('embed_mode_params') || '{}');
    expect(persisted.projectId).toBe('PROJECT-CLAIMS');
    expect(persisted.formId).toBe('FORM-CLAIMS-1');
    expect(persisted.userId).toBe('checker-1');
    expect(persisted.workflowRole).toBe('jd');
    expect(persisted.workflowMode).toBe('manual');
    expect(persisted.verifiedClaims).toEqual(expect.objectContaining({
      projectId: 'PROJECT-CLAIMS',
      formId: 'FORM-CLAIMS-1',
      userId: 'checker-1',
      role: 'jd',
      workflowMode: 'manual',
    }));

    mounted.unmount();
  });

  it('SJ 外部 form_id 被动恢复：落点是设计端（designer），用 returnedInitiatedTasks 匹配；单据确认已退回才切到 review 面板', async () => {
    // 2026-09-10 重钉到源码现行为（embedRoleLanding.resolveExternalFormFocusedLandingTarget 现在原样回角色落点，不再把 SJ 强推到 reviewer）：
    // SJ + 外部流程 + form_id → landingTarget = 'designer'，restoreEmbedWorkbenchContext 收 target 'designer'、
    // reviewerTasks = returnedInitiatedTasks、returnedDesignerTaskPanel = 'review'；恢复出的任务是「规范退回态」
    // （isCanonicalReturnedTask：rejected，或 draft@sj 且带退回原因 / 退回记录）时关掉 initiateReview / DCH、只开 review，
    // 落点状态 primaryPanelId / visiblePanelIds 改记 review，target 仍是 designer。
    const returnedTask = createTask({
      id: 'task-returned-1',
      formId: 'FORM-RETURNED-1',
      status: 'draft',
      currentNode: 'sj',
      returnReason: '请补充碰撞说明。',
    });
    returnedInitiatedTasksRef.value = [returnedTask];
    reviewTasksRef.value = [createTask({
      id: 'task-reviewing-1',
      formId: 'FORM-RETURNED-1',
      status: 'submitted',
      currentNode: 'jd',
    })];
    restoreEmbedWorkbenchContextMock.mockResolvedValue({
      target: 'designer',
      restoreStatus: 'matched',
      restoredTaskId: returnedTask.id,
      restoredTaskSummary: {
        title: returnedTask.title,
        status: returnedTask.status,
        currentNode: returnedTask.currentNode,
      },
      restoredTaskDraft: null,
      restoredTask: returnedTask,
    });
    // workflow/sync 快照恢复会把 restoredTask 换成它回的那份，这里让它回同一份退回单
    restoreEmbedFormSnapshotContextMock.mockResolvedValue({
      modelRefnos: [],
      recordCount: 0,
      attachmentCount: 0,
      attachments: [],
      task: returnedTask,
    });

    window.history.replaceState({}, '', '/?user_token=jwt-designer&workflow_mode=external&form_id=FORM-RETURNED-1');
    authVerifyTokenMock.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: {
        valid: true,
        claims: {
          projectId: 'PROJECT-CLAIMS',
          userId: 'designer-1',
          formId: 'FORM-RETURNED-1',
          role: 'sj',
          workflowMode: 'external',
          exp: 1999999999,
          iat: 1700000000,
        },
      },
    });

    const mounted = await mountDockLayout();

    expect(restoreEmbedWorkbenchContextMock).toHaveBeenCalledWith(expect.objectContaining({
      target: 'designer',
      formId: 'FORM-RETURNED-1',
      passiveWorkflowMode: true,
      returnedDesignerTaskPanel: 'review',
    }));
    const restoreArgs = restoreEmbedWorkbenchContextMock.mock.calls.at(-1)?.[0] as {
      reviewerTasks: () => ReviewTask[];
    };
    expect(restoreArgs.reviewerTasks()).toEqual([returnedTask]);
    expect(dockPanels.has('review')).toBe(true);
    expect(activatedPanels).toContain('review');
    expect(dockPanels.has('designerCommentHandling')).toBe(false);
    expect(JSON.parse(sessionStorage.getItem('embed_landing_state') || '{}')).toMatchObject({
      target: 'designer',
      formId: 'FORM-RETURNED-1',
      primaryPanelId: 'review',
      visiblePanelIds: ['review'],
    });

    mounted.unmount();
  });

  function mockExternalSjClaims(formId: string) {
    window.history.replaceState({}, '', `/?user_token=jwt-designer&workflow_mode=external&form_id=${formId}`);
    authVerifyTokenMock.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: {
        valid: true,
        claims: {
          projectId: 'PROJECT-CLAIMS',
          userId: 'designer-1',
          formId,
          role: 'sj',
          workflowMode: 'external',
          exp: 1999999999,
          iat: 1700000000,
        },
      },
    });
  }

  function mockRestoredDesignerTask(task: ReviewTask) {
    restoreEmbedWorkbenchContextMock.mockResolvedValue({
      target: 'designer',
      restoreStatus: 'matched',
      restoredTaskId: task.id,
      restoredTaskSummary: { title: task.title, status: task.status, currentNode: task.currentNode },
      restoredTaskDraft: { taskId: task.id, formId: task.formId, title: task.title, draftComponents: [] },
      restoredTask: task,
    });
    restoreEmbedFormSnapshotContextMock.mockResolvedValue({
      modelRefnos: [],
      recordCount: 0,
      attachmentCount: 0,
      attachments: [],
      task,
    });
  }

  it('SJ 外部 form_id 重开停在编制节点、未退回的已保存草稿：自动落到发起面板，落点状态带回草稿', async () => {
    const savedDraft = createTask({ id: 'task-draft-1', formId: 'FORM-DRAFT-1', status: 'draft', currentNode: 'sj' });
    reviewTasksRef.value = [savedDraft];
    mockRestoredDesignerTask(savedDraft);
    mockExternalSjClaims('FORM-DRAFT-1');

    const mounted = await mountDockLayout();

    expect(dockPanels.has('initiateReview')).toBe(true);
    expect(activatedPanels).toContain('initiateReview');
    expect(dockPanels.has('review')).toBe(false);
    expect(dockPanels.has('designerCommentHandling')).toBe(false);
    expect(JSON.parse(sessionStorage.getItem('embed_landing_state') || '{}')).toMatchObject({
      target: 'designer',
      formId: 'FORM-DRAFT-1',
      primaryPanelId: 'initiateReview',
      visiblePanelIds: ['initiateReview'],
      restoredTaskDraft: { taskId: 'task-draft-1' },
    });

    mounted.unmount();
  });

  it('SJ 外部 form_id 重开已送审单据：不自动打开发起面板，落点留在 viewer', async () => {
    const submitted = createTask({ id: 'task-submitted-1', formId: 'FORM-SUBMITTED-1', status: 'submitted', currentNode: 'jd' });
    reviewTasksRef.value = [submitted];
    mockRestoredDesignerTask(submitted);
    mockExternalSjClaims('FORM-SUBMITTED-1');

    const mounted = await mountDockLayout();

    expect(dockPanels.has('initiateReview')).toBe(false);
    expect(dockPanels.has('review')).toBe(false);
    expect(JSON.parse(sessionStorage.getItem('embed_landing_state') || '{}')).toMatchObject({
      target: 'designer',
      formId: 'FORM-SUBMITTED-1',
      primaryPanelId: 'viewer',
      visiblePanelIds: ['viewer'],
    });

    mounted.unmount();
  });

  it('SJ 外部 form_id 被动恢复未匹配内部任务但 workflow/sync 有批注记录时，不单独开 DCH，落点留在设计端 viewer', async () => {
    // 2026-05-18 产品策略更新：SJ 经 PMS 外部流程打开带 form_id 单据时，
    // 所有批注处理统一在 review 面板内完成，不再单独开「批注处理」（DCH）面板。
    // 详见 .plannotator/plan-sj-reject-ui.md §2 / §5 与
    // 开发文档/三维校审/审核面板批注表格视图回归事故复盘-2026-05-17.md §13。
    // 2026-09-10 重钉到源码现行为：SJ 的落点是 designer（viewer），review 面板只在恢复出的单据确认为退回态时才开；
    // 单据没匹配到（restoredTask 为空）时 DCH 与 review 都不开，落点状态保持 viewer——
    // 「有批注记录就开 DCH」那一支现在只对非外部 SJ 聚焦生效（DockLayout.applyInitialLanding）。
    returnedInitiatedTasksRef.value = [];
    reviewTasksRef.value = [];
    restoreEmbedWorkbenchContextMock.mockResolvedValue({
      target: 'designer',
      restoreStatus: 'missing',
      restoredTaskId: null,
      restoredTaskSummary: null,
      restoredTaskDraft: null,
      restoredTask: null,
    });
    restoreEmbedFormSnapshotContextMock.mockResolvedValue({
      modelRefnos: ['24381_141703'],
      recordCount: 2,
      attachmentCount: 0,
      attachments: [],
      task: null,
    });

    window.history.replaceState({}, '', '/?user_token=jwt-designer&workflow_mode=external&form_id=FORM-FB4EF9F13DF1');
    authVerifyTokenMock.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: {
        valid: true,
        claims: {
          projectId: 'PROJECT-CLAIMS',
          userId: 'U020',
          formId: 'FORM-FB4EF9F13DF1',
          role: 'sj',
          workflowMode: 'external',
          exp: 1999999999,
          iat: 1700000000,
        },
      },
    });

    const mounted = await mountDockLayout();

    expect(restoreEmbedWorkbenchContextMock).toHaveBeenCalledWith(expect.objectContaining({
      target: 'designer',
      formId: 'FORM-FB4EF9F13DF1',
      passiveWorkflowMode: true,
      returnedDesignerTaskPanel: 'review',
    }));
    expect(dockPanels.has('designerCommentHandling')).toBe(false);
    expect(activatedPanels).not.toContain('designerCommentHandling');
    expect(dockPanels.has('review')).toBe(false);
    expect(JSON.parse(sessionStorage.getItem('embed_landing_state') || '{}')).toMatchObject({
      target: 'designer',
      formId: 'FORM-FB4EF9F13DF1',
      primaryPanelId: 'viewer',
      visiblePanelIds: ['viewer'],
      restoreStatus: 'missing',
    });

    mounted.unmount();
  });

  it('嵌入模式忽略普通布局缓存并重建 reviewer 精简布局', async () => {
    localStorage.setItem('plant3d-web-dock-layout-v3', JSON.stringify({
      grid: {},
      panels: {
        viewer: {},
        console: {},
        mbdPipe: {},
        initiateReview: {},
        reviewerTasks: {},
      },
    }));
    window.history.replaceState({}, '', '/?user_token=jwt-reviewer');

    authVerifyTokenMock.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: {
        valid: true,
        claims: {
          projectId: 'PROJECT-CLAIMS',
          userId: 'checker-1',
          formId: 'FORM-CLAIMS-1',
          role: 'jd',
          workflowMode: 'manual',
          exp: 1999999999,
          iat: 1700000000,
        },
      },
    });

    const mounted = await mountDockLayout();

    expect(lastDockApi?.fromJSON).not.toHaveBeenCalled();
    expect(Array.from(dockPanels.keys())).toEqual(expect.arrayContaining([
      'viewer',
      'review',
    ]));
    expect(dockPanels.get('modelTree')?.api.close).toHaveBeenCalled();
    expect(dockPanels.has('console')).toBe(false);
    const reviewWidth = dockPanels.get('review')?.group.api.width ?? 0;
    expect(reviewWidth).toBeGreaterThanOrEqual(420);
    expect(reviewWidth).toBeLessThanOrEqual(520);
    expect(dockPanels.has('mbdPipe')).toBe(false);
    expect(dockPanels.has('reviewerTasks')).toBe(false);
    expect(dockPanels.has('measurement')).toBe(false);
    expect(dockPanels.has('initiateReview')).toBe(false);

    mounted.unmount();
  });

  it('嵌入模式下主面板遇到无效 grid 不阻断基础布局', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    addPanelFailures.set('initiateReview', new Error('Invalid grid element'));
    window.history.replaceState({}, '', '/?user_token=jwt-designer&workflow_mode=external');
    authVerifyTokenMock.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: {
        valid: true,
        claims: {
          projectId: 'PROJECT-CLAIMS',
          userId: 'designer-1',
          formId: 'FORM-CLAIMS-1',
          role: 'sj',
          workflowMode: 'external',
          exp: 1999999999,
          iat: 1700000000,
        },
      },
    });

    const mounted = await mountDockLayout();

    expect(lastDockApi?.fromJSON).not.toHaveBeenCalled();
    expect(Array.from(dockPanels.keys())).toEqual(expect.arrayContaining([
      'viewer',
      'modelTree',
    ]));
    expect(dockPanels.has('initiateReview')).toBe(false);
    expect(errorSpy).not.toHaveBeenCalledWith(expect.stringContaining('Failed to open panel'));
    expect(errorSpy).not.toHaveBeenCalledWith(expect.stringContaining('Failed to create panel'));

    errorSpy.mockRestore();
    mounted.unmount();
  });

  it('默认布局右侧 dock 只创建「属性」页签', async () => {
    const mounted = await mountDockLayout();

    expect(dockPanels.has('viewer')).toBe(true);
    expect(dockPanels.has('modelTree')).toBe(true);
    expect(dockPanels.has('properties')).toBe(true);
    expect(dockPanels.has('console')).toBe(false);
    expect(dockPanels.has('measurement')).toBe(false);
    expect(dockPanels.has('dimension')).toBe(false);
    expect(dockPanels.has('annotation')).toBe(false);
    expect(dockPanels.has('manager')).toBe(false);

    mounted.unmount();
  });

  it('反复重置复用查看器和模型树，把弹出分组移回网格并恢复侧栏宽度', async () => {
    const mounted = await mountDockLayout();
    const viewer = dockPanels.get('viewer')!;
    const tree = dockPanels.get('modelTree')!;
    viewer.group.api.location = { type: 'popout' };
    viewer.group.api.isVisible = false;
    tree.group.api.isVisible = false;
    tree.group.api.width = 428;

    ribbonCommandHandler?.('layout.reset');
    expect(viewer.group.api.moveTo).toHaveBeenCalledWith({});
    viewer.group.api.location = { type: 'grid' };
    ribbonCommandHandler?.('layout.reset');

    expect(viewer.group.api.moveTo).toHaveBeenCalledTimes(1);
    expect(viewer.group.api.isVisible).toBe(true);
    expect(tree.group.api.isVisible).toBe(true);
    expect(tree.api.moveTo).toHaveBeenCalledWith({ group: viewer.group, position: 'left' });
    expect(tree.group.api.width).toBe(272);
    expect(dockPanels.get('properties')?.group.api.width).toBe(280);
    for (const panel of [viewer, tree]) {
      expect(panel.api.close).not.toHaveBeenCalled();
      expect(dockPanels.get(panel.id)).toBe(panel);
    }
    mounted.unmount();
  });

  it('存档面板集合与旧版默认一致时按新默认重建，右侧不再恢复整套页签', async () => {
    localStorage.setItem('plant3d-web-dock-layout-v3', JSON.stringify({
      grid: {},
      panels: Object.fromEntries(
        ['viewer', 'modelTree', 'measurement', 'dimension', 'annotation', 'manager', 'properties', 'console']
          .map((id) => [id, {}]),
      ),
    }));

    const mounted = await mountDockLayout();

    expect(lastDockApi?.fromJSON).not.toHaveBeenCalled();
    expect(localStorage.getItem('plant3d-web-dock-layout-v3')).toBeNull();
    expect(dockPanels.has('properties')).toBe(true);
    expect(dockPanels.has('measurement')).toBe(false);
    expect(dockPanels.has('dimension')).toBe(false);

    mounted.unmount();
  });

  it('右侧 dock 分组关闭后，左侧 dock 宽度恢复为关闭前的值', async () => {
    const mounted = await mountDockLayout();

    const leftGroup = dockPanels.get('modelTree')?.group;
    const rightGroup = dockPanels.get('properties')?.group;
    expect(leftGroup).toBeTruthy();
    expect(rightGroup).toBeTruthy();
    expect(groupRemovedHandler).toBeTypeOf('function');

    // 模拟 dockview Sizing.Distribute：右侧分组移除后左侧被按比例拉大
    leftGroup!.api.width = 500;
    dockPanels.delete('properties');
    groupRemovedHandler!(rightGroup!);

    expect(leftGroup!.api.setSize).toHaveBeenLastCalledWith({ width: 272 });
    expect(leftGroup!.api.width).toBe(272);

    mounted.unmount();
  });

  it('右侧 zone 重新打开时按关闭前记住的宽度建组（initialWidth）', async () => {
    const mounted = await mountDockLayout();

    const rightGroup = dockPanels.get('properties')?.group;
    dockPanels.delete('properties');
    groupRemovedHandler!(rightGroup!);

    lastDockApi!.addPanel.mockClear();
    ribbonCommandHandler?.('panel.measurement');

    expect(lastDockApi!.addPanel).toHaveBeenCalledWith(expect.objectContaining({
      id: 'measurement',
      initialWidth: 280,
      position: expect.objectContaining({ direction: 'right' }),
    }));

    mounted.unmount();
  });

  it('非嵌入模式仍优先恢复普通布局缓存', async () => {
    const savedLayout = {
      grid: {},
      panels: {
        viewer: {},
        console: {},
        measurement: {},
      },
    };
    localStorage.setItem('plant3d-web-dock-layout-v3', JSON.stringify(savedLayout));

    const mounted = await mountDockLayout();

    expect(lastDockApi?.fromJSON).toHaveBeenCalledWith(savedLayout);

    mounted.unmount();
  });

  it('panel.annotationTable 兼容命令只激活对应角色的统一批注单面板', async () => {
    const mounted = await mountDockLayout();
    expect(ribbonCommandHandler).toBeTypeOf('function');

    ensurePanelAndActivateMock.mockClear();
    ribbonCommandHandler?.('panel.annotationTable');
    expect(ensurePanelAndActivateMock).toHaveBeenLastCalledWith('designerCommentHandling');

    ensurePanelAndActivateMock.mockClear();
    dockPanelExistsMock.mockImplementation((panelId: string) => panelId === 'review');
    ribbonCommandHandler?.('panel.annotationTable');
    expect(ensurePanelAndActivateMock).toHaveBeenLastCalledWith('review');

    ensurePanelAndActivateMock.mockClear();
    dockPanelExistsMock.mockReturnValue(false);
    isReviewerRef.value = true;
    isDesignerRef.value = false;
    ribbonCommandHandler?.('panel.annotationTable');
    expect(ensurePanelAndActivateMock).toHaveBeenLastCalledWith('review');

    mounted.unmount();
  });

  it('属性显示命令更新过滤模式并打开属性面板', async () => {
    const mounted = await mountDockLayout();
    expect(ribbonCommandHandler).toBeTypeOf('function');

    ribbonCommandHandler?.('view.attr.general');

    expect(setAttributeDisplayModeMock).toHaveBeenCalledWith('general');
    expect(dockPanels.has('properties')).toBe(true);
    expect(activatedPanels).toContain('properties');

    mounted.unmount();
  });

  it('按需在三维查看器右侧创建单例文档预览面板', async () => {
    const mounted = await mountDockLayout();
    expect(ribbonCommandHandler).toBeTypeOf('function');

    ribbonCommandHandler?.('panel.reviewAttachmentPreview');

    const previewCalls = lastDockApi?.addPanel.mock.calls
      .map(([options]) => options)
      .filter((options) => options.id === 'reviewAttachmentPreview') ?? [];
    expect(previewCalls).toHaveLength(1);
    expect(previewCalls[0]).toEqual(expect.objectContaining({
      component: 'ReviewAttachmentPreviewPanel',
      position: expect.objectContaining({
        referencePanel: expect.objectContaining({ id: 'viewer' }),
        direction: 'right',
      }),
    }));
    // viewer 分组 stub 宽度 350，文档分屏取 max(480, 350*0.5)=480
    expect(dockPanels.get('reviewAttachmentPreview')?.group.api.setSize).toHaveBeenCalledWith({ width: 480 });

    ribbonCommandHandler?.('panel.reviewAttachmentPreview');
    const repeatedCalls = lastDockApi?.addPanel.mock.calls
      .map(([options]) => options)
      .filter((options) => options.id === 'reviewAttachmentPreview') ?? [];
    expect(repeatedCalls).toHaveLength(1);
    expect(activatedPanels).toContain('reviewAttachmentPreview');

    const previewPanel = dockPanels.get('reviewAttachmentPreview');
    window.dispatchEvent(new CustomEvent('plant3d:embed-landing-state-updated', {
      detail: { formId: 'FORM-NEXT' },
    }));
    expect(previewPanel?.api.close).toHaveBeenCalledTimes(1);

    mounted.unmount();
  });

  it('token 校验失败时进入错误态并清理 embed 持久化', async () => {
    sessionStorage.setItem('embed_mode_params', JSON.stringify({ formId: 'LEGACY-FORM' }));
    sessionStorage.setItem('embed_landing_state', JSON.stringify({ target: 'reviewer' }));
    window.history.replaceState({}, '', '/?user_token=expired-token');

    authVerifyTokenMock.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: {
        valid: false,
        error: 'ExpiredSignature',
      },
    });

    const mounted = await mountDockLayout();

    expect(clearAuthTokenMock).toHaveBeenCalledTimes(1);
    expect(clearCurrentUserSelectionMock).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('embed_mode_params')).toBeNull();
    expect(sessionStorage.getItem('embed_landing_state')).toBeNull();
    expect(mounted.host.textContent).toContain('嵌入链接校验失败');
    expect(mounted.host.textContent).toContain('ExpiredSignature');

    mounted.unmount();
  });

  it('review.confirm 打开校审面板后交给面板处理，不直接写确认记录', async () => {
    const mounted = await mountDockLayout();
    addConfirmedRecordMock.mockClear();
    emitCommandMock.mockClear();
    ensurePanelAndActivateMock.mockClear();

    dockPanelExistsMock.mockImplementation((panelId: string) => panelId === 'review');
    ribbonCommandHandler?.('review.confirm');
    await nextTick();

    expect(ensurePanelAndActivateMock).toHaveBeenCalledWith('review');
    expect(addConfirmedRecordMock).not.toHaveBeenCalled();
    expect(emitCommandMock).not.toHaveBeenCalled();

    dockPanelExistsMock.mockReturnValue(false);
    emitCommandMock.mockClear();
    ribbonCommandHandler?.('review.confirm');
    await nextTick();
    expect(emitCommandMock).toHaveBeenCalledWith('review.confirm');
    expect(addConfirmedRecordMock).not.toHaveBeenCalled();

    mounted.unmount();
  });

  it('review.clear 在外部流程模式不清空确认记录', async () => {
    const mounted = await mountDockLayout();
    clearConfirmedRecordsMock.mockClear();
    ensurePanelAndActivateMock.mockClear();
    emitCommandMock.mockClear();

    ribbonCommandHandler?.('review.clear');
    await nextTick();

    expect(clearConfirmedRecordsMock).not.toHaveBeenCalled();
    expect(ensurePanelAndActivateMock).not.toHaveBeenCalled();
    expect(emitCommandMock).not.toHaveBeenCalled();

    mounted.unmount();
  });
});
