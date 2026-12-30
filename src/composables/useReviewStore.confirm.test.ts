import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@/api/reviewApi', () => ({
  reviewRecordCreate: vi.fn(async (record) => ({
    success: true,
    record: {
      ...record,
      id: 'record-mocked-1',
      recordRevision: 'revision-confirmed',
      currentNode: 'jd',
      operatorId: 'reviewer-1',
      confirmedAt: 1700000000000,
      dimensionDocumentVersion: record.dimensionDocument
        ? record.dimensionDocumentBaseVersion + 1
        : undefined,
    },
  })),
  reviewRecordDelete: vi.fn(async () => ({ success: true })),
  reviewRecordGetByTaskId: vi.fn(async () => ({ success: true, records: [] })),
  reviewRecordClearByTaskId: vi.fn(async () => ({ success: true })),
  reviewTaskGetById: vi.fn(async () => ({ success: false })),
  reviewTaskGetHistory: vi.fn(async () => ({ success: true, history: [] })),
  getReviewUserWebSocketUrl: vi.fn(() => null),
}));

vi.mock('@/composables/useUserStore', () => ({
  useUserStore: () => ({
    currentUser: { value: { id: 'reviewer-1' } },
  }),
}));

import { useReviewStore } from './useReviewStore';
import { useToolStore } from './useToolStore';

import type { ReviewClearanceSnapshot } from '@/components/review/reviewClearanceSnapshot';

import { reviewRecordCreate, reviewRecordGetByTaskId } from '@/api/reviewApi';
import { ReviewClearanceConflictError, reviewClearanceSnapshotKey } from '@/components/review/reviewClearanceSnapshot';
import { reviewModelVersionKey, type ReviewModelContext } from '@/components/review/reviewModelContext';
import { dimensionDocumentToSnapshot } from '@/dimension/adapters/reviewSnapshotAdapter';
import { emptyDimensionDocument, linearRecord } from '@/dimension/domain/testFixtures';
import { DimensionDocumentSession } from '@/dimension/services/dimensionDocumentSession';
import { present } from '@/testing/present';

const memoryJournal = {
  load: () => null,
  append: vi.fn(),
  replace: vi.fn(),
  clear: vi.fn(),
};

describe('useReviewStore - confirm without OBB', () => {
  beforeEach(async () => {
    const reviewStore = useReviewStore();
    const toolStore = useToolStore();
    await reviewStore.clearConfirmedRecords();
    reviewStore.bindDimensionDocumentSession(null);
    toolStore.clearAll();
    vi.mocked(reviewRecordCreate).mockClear();
    memoryJournal.append.mockClear();
    memoryJournal.clear.mockClear();
  });

  it('scopes clearance decisions to the task and rejects a stale decision after local results change', async () => {
    const review = useReviewStore();
    await review.setCurrentTask({ id: 'conflict-task', formId: 'conflict-form', title: 'Conflict', description: '', modelName: 'Fixture',
      status: 'in_review', priority: 'medium', requesterId: 'designer', requesterName: 'Designer', checkerId: 'reviewer-1', checkerName: 'Reviewer',
      reviewerId: 'reviewer-1', reviewerName: 'Reviewer', approverId: 'approver', approverName: 'Approver', components: [], createdAt: 1, updatedAt: 1, currentNode: 'jd' });
    const context = { schemaVersion: 1 as const, project: 'P', dbnum: null, taskId: 'conflict-task', formId: 'conflict-form', node: 'jd', comparison: null };
    const cloud: ReviewClearanceSnapshot = { schemaVersion: 1, modelContext: context,
      coordinateSpaces: { component: 'design-world-m', pipe: 'e3d-world-mm', bran: 'e3d-world-mm' },
      component: { records: [] }, pipe: { results: [{ distance: 100 }] }, bran: { branGroups: [] } };
    let local = { ...cloud, pipe: { results: [{ distance: 200 }] } };
    const prepare = vi.fn((snapshot: ReviewClearanceSnapshot, target: ReviewModelContext, resolution?: { action: string; localKey: string; cloudKey: string }) => {
      if (!resolution || resolution.localKey !== reviewClearanceSnapshotKey(local) || resolution.cloudKey !== reviewClearanceSnapshotKey(snapshot))
        throw new ReviewClearanceConflictError(local, snapshot, target);
      return vi.fn();
    });
    const offContext = review.bindModelContextProvider(() => context);
    const offClearance = review.bindClearanceSnapshotProvider({ capture: () => local, prepare });
    try {
      expect(review.clearanceSnapshotConflict.value).toBeNull();
      expect(() => review.prepareBoundClearanceRestore(cloud, context)).toThrow('已保留本机');
      expect(review.clearanceSnapshotConflict.value?.local).toEqual(local);
      expect(review.resolveClearanceSnapshotConflict('use-cloud')).toBe(true);
      local = { ...cloud, pipe: { results: [{ distance: 300 }] } };
      expect(() => review.prepareBoundClearanceRestore(cloud, context)).toThrow('已保留本机');
      expect(review.clearanceSnapshotConflict.value?.local).toEqual(local);
      expect(review.resolveClearanceSnapshotConflict('keep-local')).toBe(true);
      review.prepareBoundClearanceRestore(cloud, context)();
      expect(review.clearanceSnapshotConflict.value).toBeNull();
      expect(review.clearanceSnapshotKeptLocal.value?.local).toEqual(local);
      expect(review.reopenClearanceSnapshotConflict()).toBe(true);
      expect(() => review.prepareBoundClearanceRestore(cloud, context)).toThrow();
      review.currentTask.value = { ...review.currentTask.value!, id: 'other-task' };
      expect(review.clearanceSnapshotConflict.value).toBeNull();
      expect(review.resolveClearanceSnapshotConflict('use-cloud')).toBe(false);
      expect(() => review.prepareBoundClearanceRestore(cloud, context)).toThrow('任务或单据已切换');
    } finally { offClearance(); offContext(); }
  });

  it('should preserve empty obbAnnotations in confirmed records', async () => {
    const reviewStore = useReviewStore();
    const toolStore = useToolStore();

    await reviewStore.setCurrentTask({
      id: 'task-confirm-1',
      formId: 'FORM-CONFIRM-1',
      title: 'Confirm task',
      description: '',
      modelName: 'Demo',
      status: 'in_review',
      priority: 'medium',
      requesterId: 'designer-1',
      requesterName: 'Designer',
      checkerId: 'checker-1',
      checkerName: 'Checker',
      approverId: 'approver-1',
      approverName: 'Approver',
      reviewerId: 'checker-1',
      reviewerName: 'Checker',
      components: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      currentNode: 'jd',
    });

    toolStore.addAnnotation({
      id: 'text-1',
      entityId: 'entity-1',
      worldPos: [0, 0, 0],
      visible: true,
      glyph: '1',
      title: 'Text annotation',
      description: '',
      createdAt: Date.now(),
    });

    toolStore.addCloudAnnotation({
      id: 'cloud-1',
      objectIds: ['entity-1'],
      anchorWorldPos: [1, 1, 1],
      visible: true,
      title: 'Cloud annotation',
      description: '',
      createdAt: Date.now(),
    });

    toolStore.addRectAnnotation({
      id: 'rect-1',
      objectIds: ['entity-1'],
      obb: {
        center: [2, 2, 2],
        axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
        halfSize: [0.5, 0.5, 0.5],
        corners: [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]],
      },
      anchorWorldPos: [2, 2, 2],
      visible: true,
      title: 'Rect annotation',
      description: '',
      createdAt: Date.now(),
    });

    await reviewStore.addConfirmedRecord({
      type: 'batch',
      annotations: [...toolStore.annotations.value],
      cloudAnnotations: [...toolStore.cloudAnnotations.value],
      rectAnnotations: [...toolStore.rectAnnotations.value],
      measurements: [],
      note: 'Test batch',
    });

    const confirmed = reviewStore.confirmedRecords.value;
    expect(confirmed).toHaveLength(1);
    const first = present(confirmed[0], 'confirmed[0]');
    expect(first.annotations).toHaveLength(1);
    expect(first.cloudAnnotations).toHaveLength(1);
    expect(first.rectAnnotations).toHaveLength(1);
    expect(first.obbAnnotations).toEqual([]);
  });

  it('should preserve stable task and form lineage on confirmed records', async () => {
    const reviewStore = useReviewStore();
    const toolStore = useToolStore();

    await reviewStore.setCurrentTask({
      id: 'task-lineage-1',
      formId: 'FORM-LINEAGE-1',
      title: 'Lineage task',
      description: '',
      modelName: 'Demo',
      status: 'in_review',
      priority: 'medium',
      requesterId: 'designer-1',
      requesterName: 'Designer',
      checkerId: 'checker-1',
      checkerName: 'Checker',
      approverId: 'approver-1',
      approverName: 'Approver',
      reviewerId: 'checker-1',
      reviewerName: 'Checker',
      components: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      currentNode: 'jd',
    });

    toolStore.addAnnotation({
      id: 'text-lineage-1',
      entityId: 'entity-lineage-1',
      worldPos: [0, 0, 0],
      visible: true,
      glyph: '1',
      title: 'Lineage text',
      description: '',
      createdAt: Date.now(),
    });

    await reviewStore.addConfirmedRecord({
      type: 'batch',
      annotations: [...toolStore.annotations.value],
      cloudAnnotations: [],
      rectAnnotations: [],
      measurements: [],
      note: 'Preserve lineage',
      formId: undefined,
    });

    const confirmed = reviewStore.confirmedRecords.value[0];
    expect(confirmed?.taskId).toBe('task-lineage-1');
    expect(confirmed?.formId).toBe('FORM-LINEAGE-1');

    const context = { schemaVersion: 1 as const, project: 'P', dbnum: null, taskId: 'task-lineage-1', formId: 'FORM-LINEAGE-1', node: 'jd', comparison: null };
    const snapshot: ReviewClearanceSnapshot = { schemaVersion: 1, modelContext: context,
      coordinateSpaces: { component: 'design-world-m', pipe: 'e3d-world-mm', bran: 'e3d-world-mm' },
      component: { records: [] }, pipe: { results: [] }, bran: { branGroups: [] } };
    const offContext = reviewStore.bindModelContextProvider(() => context);
    const offClearance = reviewStore.bindClearanceSnapshotProvider({ capture: () => snapshot, prepare: () => () => {} });
    const payload = { type: 'batch' as const, annotations: [], cloudAnnotations: [], rectAnnotations: [], measurements: [], note: '' };
    try {
      vi.mocked(reviewRecordCreate).mockResolvedValueOnce({ success: true, record: { ...payload, id: confirmed!.id, taskId: context.taskId,
        recordRevision: 'revision-clearance-dropped', currentNode: 'jd', operatorId: 'reviewer-1', confirmedAt: Date.now(), modelContext: context } });
      await expect(reviewStore.addConfirmedRecord(payload)).rejects.toThrow('未完整保存三类净距');
      expect(reviewStore.confirmedRecords.value[0]?.recordRevision).toBe('revision-confirmed');
      vi.mocked(reviewRecordCreate).mockResolvedValueOnce({ success: true, record: { ...payload, id: confirmed!.id, taskId: context.taskId,
        recordRevision: 'revision-clearance-saved', currentNode: 'jd', operatorId: 'reviewer-1', confirmedAt: Date.now(), modelContext: context, clearanceSnapshot: snapshot } });
      await reviewStore.addConfirmedRecord(payload);
      expect(reviewStore.confirmedRecords.value[0]?.clearanceSnapshot).toEqual(snapshot);
      expect(vi.mocked(reviewRecordCreate).mock.calls.at(-1)?.[0].clearanceSnapshot).toEqual(snapshot);
      const saved = reviewStore.confirmedRecords.value[0]!;
      const otherContext = { ...context, dbnum: 2 };
      reviewStore.confirmedRecords.value = [saved, { ...saved, id: 'other-model-record', currentNode: 'sh', operatorId: 'other-user', modelContext: otherContext }];
      reviewStore.selectReviewModelGroup(null);
      const requests = vi.mocked(reviewRecordCreate).mock.calls.length;
      await expect(reviewStore.addConfirmedRecord(payload)).rejects.toThrow('先选择并恢复');
      reviewStore.selectReviewModelGroup(reviewModelVersionKey(otherContext));
      await expect(reviewStore.addConfirmedRecord(payload)).rejects.toThrow('不同版本');
      expect(vi.mocked(reviewRecordCreate).mock.calls).toHaveLength(requests);
    } finally { reviewStore.selectReviewModelGroup(null); offClearance(); offContext(); }
  });

  it('should save and accept a versioned dimension document with the review record', async () => {
    const reviewStore = useReviewStore();
    await reviewStore.setCurrentTask({
      id: 'task-dimension-1',
      formId: 'FORM-DIMENSION-1',
      title: 'Dimension task',
      description: '',
      modelName: 'Demo',
      status: 'in_review',
      priority: 'medium',
      requesterId: 'designer-1',
      requesterName: 'Designer',
      checkerId: 'checker-1',
      checkerName: 'Checker',
      approverId: 'approver-1',
      approverName: 'Approver',
      reviewerId: 'checker-1',
      reviewerName: 'Checker',
      components: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      currentNode: 'jd',
    });
    const state = emptyDimensionDocument(
      [linearRecord({ id: 'dimension-confirm-1' })],
      {
        documentId: 'dimension-document:form:FORM-DIMENSION-1',
        taskId: 'task-dimension-1',
        formId: 'FORM-DIMENSION-1',
        baseVersion: 4,
      },
    );
    const session = new DimensionDocumentSession({
      initialState: state,
      journal: memoryJournal,
    });
    reviewStore.bindDimensionDocumentSession(session);

    await reviewStore.addConfirmedRecord({
      type: 'batch',
      annotations: [],
      cloudAnnotations: [],
      rectAnnotations: [],
      measurements: [],
      dimensionDocument: dimensionDocumentToSnapshot(state),
      dimensionDocumentVersion: state.baseVersion,
      note: 'Dimension snapshot',
    });

    expect(reviewRecordCreate).toHaveBeenCalledWith(expect.objectContaining({
      dimensionDocument: dimensionDocumentToSnapshot(state),
      dimensionDocumentBaseVersion: 4,
    }));
    expect(reviewStore.confirmedRecords.value[0]).toMatchObject({
      dimensionDocumentVersion: 5,
      dimensionDocument: dimensionDocumentToSnapshot(state),
    });
    expect(session.state.baseVersion).toBe(5);
    expect(memoryJournal.clear).toHaveBeenCalledWith(state.documentId);
  });

  it('should expose a replay preview instead of overwriting a dimension conflict', async () => {
    const reviewStore = useReviewStore();
    await reviewStore.setCurrentTask({
      id: 'task-conflict-1',
      formId: 'FORM-CONFLICT-1',
      title: 'Dimension conflict',
      description: '',
      modelName: 'Demo',
      status: 'in_review',
      priority: 'medium',
      requesterId: 'designer-1',
      requesterName: 'Designer',
      checkerId: 'checker-1',
      checkerName: 'Checker',
      approverId: 'approver-1',
      approverName: 'Approver',
      reviewerId: 'checker-1',
      reviewerName: 'Checker',
      components: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      currentNode: 'jd',
    });
    const documentId = 'dimension-document:form:FORM-CONFLICT-1';
    const pendingRecord = linearRecord({ id: 'dimension-local-conflict' });
    const pendingCommand = {
      type: 'create' as const,
      commandId: 'command-local-conflict',
      actorId: pendingRecord.authorId,
      actorRole: pendingRecord.authorRole,
      at: 10,
      record: pendingRecord,
    };
    const journal = {
      load: () => ({
        version: 1 as const,
        documentId,
        baseVersion: 4,
        commands: [pendingCommand],
        updatedAt: 10,
      }),
      append: vi.fn(),
      replace: vi.fn(),
      clear: vi.fn(),
    };
    const local = emptyDimensionDocument([pendingRecord], {
      documentId,
      taskId: 'task-conflict-1',
      formId: 'FORM-CONFLICT-1',
      baseVersion: 4,
    });
    const session = new DimensionDocumentSession({
      initialState: local,
      journal,
    });
    reviewStore.bindDimensionDocumentSession(session);
    const latest = emptyDimensionDocument([], {
      documentId,
      taskId: 'task-conflict-1',
      formId: 'FORM-CONFLICT-1',
      baseVersion: 5,
    });
    vi.mocked(reviewRecordCreate).mockRejectedValueOnce(Object.assign(
      new Error('dimension version conflict'),
      {
        status: 409,
        statusText: 'Conflict',
        responseBody: {
          record: {
            dimensionDocument: dimensionDocumentToSnapshot(latest),
            dimensionDocumentVersion: 5,
            taskId: 'task-conflict-1',
            formId: 'FORM-CONFLICT-1',
          },
        },
      },
    ));

    await expect(reviewStore.addConfirmedRecord({
      type: 'batch',
      annotations: [],
      cloudAnnotations: [],
      rectAnnotations: [],
      measurements: [],
      dimensionDocument: dimensionDocumentToSnapshot(local),
      dimensionDocumentVersion: 4,
      note: 'conflict',
    })).rejects.toThrow('请选择重放本地修改或放弃本地修改');

    expect(reviewStore.dimensionDocumentConflict.value?.latest.baseVersion).toBe(5);
    expect(reviewStore.dimensionDocumentConflict.value?.preview.applied)
      .toEqual([pendingCommand]);
    expect(reviewStore.resolveDimensionDocumentConflict('replay')).toBe(true);
    expect(session.state.baseVersion).toBe(5);
    expect(session.state.records.map(record => record.id))
      .toEqual(['dimension-local-conflict']);
    expect(session.dirty).toBe(true);
  });

  it('should preserve annotation severity across confirm snapshot and exportReviewData', async () => {
    const reviewStore = useReviewStore();
    const toolStore = useToolStore();

    await reviewStore.setCurrentTask({
      id: 'task-sev-1',
      formId: 'FORM-SEV-1',
      title: 'Severity task',
      description: '',
      modelName: 'Demo',
      status: 'in_review',
      priority: 'medium',
      requesterId: 'designer-1',
      requesterName: 'Designer',
      checkerId: 'checker-1',
      checkerName: 'Checker',
      approverId: 'approver-1',
      approverName: 'Approver',
      reviewerId: 'checker-1',
      reviewerName: 'Checker',
      components: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      currentNode: 'jd',
    });

    toolStore.addAnnotation({
      id: 'text-sev', entityId: 'e1', worldPos: [0, 0, 0],
      visible: true, glyph: '1', title: 'critical text', description: '', createdAt: 1,
    });
    toolStore.addCloudAnnotation({
      id: 'cloud-sev', objectIds: ['o1'], anchorWorldPos: [0, 0, 0],
      visible: true, title: 'severe cloud', description: '', createdAt: 2, refnos: ['o1'],
    });
    toolStore.updateAnnotationSeverity('text', 'text-sev', 'principle');
    toolStore.updateAnnotationSeverity('cloud', 'cloud-sev', 'general');

    await reviewStore.addConfirmedRecord({
      type: 'batch',
      annotations: [...toolStore.annotations.value],
      cloudAnnotations: [...toolStore.cloudAnnotations.value],
      rectAnnotations: [],
      measurements: [],
      note: 'Severity snapshot',
    });

    const confirmed = reviewStore.confirmedRecords.value[0];
    expect((confirmed?.annotations[0] as any).severity).toBe('principle');
    expect((confirmed?.cloudAnnotations[0] as any).severity).toBe('general');

    const exported = JSON.parse(reviewStore.exportReviewData());
    expect(exported.records[0].annotations[0].severity).toBe('principle');
    expect(exported.records[0].cloudAnnotations[0].severity).toBe('general');
  });

  it('PMS 预保存遇到只有模型上下文和空净距时不写确认记录', async () => {
    const review = useReviewStore();
    await review.setCurrentTask({
      id: 'empty-evidence-task',
      formId: 'FORM-EMPTY',
      title: 'Empty',
      description: '',
      modelName: 'Fixture',
      status: 'in_review',
      priority: 'medium',
      requesterId: 'designer',
      requesterName: 'Designer',
      checkerId: 'reviewer-1',
      checkerName: 'Reviewer',
      reviewerId: 'reviewer-1',
      reviewerName: 'Reviewer',
      approverId: 'approver',
      approverName: 'Approver',
      components: [],
      createdAt: 1,
      updatedAt: 1,
      currentNode: 'jd',
    });
    const context = {
      schemaVersion: 1 as const,
      project: 'P',
      dbnum: 7997,
      taskId: 'empty-evidence-task',
      formId: 'FORM-EMPTY',
      node: 'jd' as const,
      comparison: null,
    };
    const emptyClearance: ReviewClearanceSnapshot = {
      schemaVersion: 1,
      modelContext: context,
      coordinateSpaces: { component: 'design-world-m', pipe: 'e3d-world-mm', bran: 'e3d-world-mm' },
      component: { records: [] },
      pipe: { results: [] },
      bran: { branGroups: [] },
    };
    const offContext = review.bindModelContextProvider(() => context);
    const offClearance = review.bindClearanceSnapshotProvider({
      capture: () => emptyClearance,
      prepare: vi.fn(),
    });
    vi.mocked(reviewRecordCreate).mockClear();
    try {
      const result = await review.flushPendingConfirmForExternalAction('FORM-EMPTY');
      expect(result).toEqual({ ok: true });
      expect(reviewRecordCreate).not.toHaveBeenCalled();
    } finally {
      offClearance();
      offContext();
    }
  });

  async function setupFlushTask() {
    const review = useReviewStore();
    const toolStore = useToolStore();
    await review.setCurrentTask({
      id: 'flush-full-task',
      formId: 'FORM-FLUSH-FULL',
      title: 'Flush full draft',
      description: '',
      modelName: 'Fixture',
      status: 'in_review',
      priority: 'medium',
      requesterId: 'designer',
      requesterName: 'Designer',
      checkerId: 'reviewer-1',
      checkerName: 'Reviewer',
      reviewerId: 'reviewer-1',
      reviewerName: 'Reviewer',
      approverId: 'approver',
      approverName: 'Approver',
      components: [],
      createdAt: 1,
      updatedAt: 1,
      currentNode: 'jd',
    });
    return { review, toolStore };
  }

  it('PMS 预保存提交当前完整草稿，不把同槽里已确认的批注盖掉', async () => {
    const { review, toolStore } = await setupFlushTask();

    toolStore.addAnnotation({
      id: 'text-confirmed', formId: 'FORM-FLUSH-FULL', entityId: 'e1', worldPos: [0, 0, 0],
      visible: true, glyph: '1', title: '已确认的批注', description: '', createdAt: 1,
    });
    await review.addConfirmedRecord({
      type: 'batch',
      annotations: [...toolStore.annotations.value],
      cloudAnnotations: [],
      rectAnnotations: [],
      measurements: [],
      note: '第一次确认',
    });
    toolStore.addAnnotation({
      id: 'text-new', formId: 'FORM-FLUSH-FULL', entityId: 'e2', worldPos: [1, 0, 0],
      visible: true, glyph: '2', title: '确认之后新加的批注', description: '', createdAt: 2,
    });

    // 服务端按单据 + 节点 + 操作者整槽替换批注数组：这次请求里有什么，记录里就只剩什么。
    vi.mocked(reviewRecordCreate).mockClear();
    vi.mocked(reviewRecordCreate).mockImplementationOnce(async (record) => ({
      success: true,
      record: {
        ...record,
        id: 'record-mocked-1',
        recordRevision: 'revision-flushed',
        currentNode: 'jd',
        operatorId: 'reviewer-1',
        confirmedAt: 1700000000001,
      },
    }) as never);

    const result = await review.flushPendingConfirmForExternalAction('FORM-FLUSH-FULL');

    expect(result).toEqual({ ok: true });
    expect(reviewRecordCreate).toHaveBeenCalledTimes(1);
    const sent = vi.mocked(reviewRecordCreate).mock.calls[0]![0];
    expect(sent.annotations.map((item) => (item as { id: string }).id).sort())
      .toEqual(['text-confirmed', 'text-new']);
    expect(sent.note).toBe('PMS workflow_pre_action 自动保存');
  });

  it('PMS 预保存只提交本单四类批注，未绑定和其他单据的草稿仍留在本机', async () => {
    const { review, toolStore } = await setupFlushTask();

    const items = [
      { id: 'here', formId: 'FORM-FLUSH-FULL' },
      { id: 'loose' },
      { id: 'elsewhere', formId: 'FORM-OTHER' },
    ];
    const groups = ['annotations', 'cloudAnnotations', 'rectAnnotations', 'obbAnnotations'] as const;
    for (const group of groups) toolStore[group].value = items.slice() as never;
    const result = await review.flushPendingConfirmForExternalAction('FORM-FLUSH-FULL');
    expect(result).toEqual({ ok: true });
    expect(reviewRecordCreate).toHaveBeenCalledTimes(1);
    const sent = vi.mocked(reviewRecordCreate).mock.calls[0]![0];
    for (const group of groups) {
      expect(sent[group]?.map(item => (item as { id: string }).id)).toEqual(['here']);
      expect(toolStore[group].value.map(item => item.id)).toEqual(['here', 'loose', 'elsewhere']);
    }
  });

  it('仅少了已确认的云线时，PMS 预保存不能静默成功或清掉原槽', async () => {
    const { review, toolStore } = await setupFlushTask();

    const clouds = ['a', 'b'].map(id => ({ id, formId: 'FORM-FLUSH-FULL', title: id }));
    toolStore.cloudAnnotations.value = clouds as never;
    await review.addConfirmedRecord({
      type: 'batch', annotations: [], cloudAnnotations: [...toolStore.cloudAnnotations.value],
      rectAnnotations: [], obbAnnotations: [], measurements: [], note: '两条云线',
    });
    vi.mocked(reviewRecordCreate).mockClear();
    toolStore.removeCloudAnnotation('b');
    const result = await review.flushPendingConfirmForExternalAction('FORM-FLUSH-FULL');
    expect(result.ok).toBe(false);
    expect(result.error).toContain('已确认');
    expect(reviewRecordCreate).not.toHaveBeenCalled();
    expect(review.sortedConfirmedRecords.value[0]?.cloudAnnotations.map(item => item.id)).toEqual(['a', 'b']);
  });

  it('请求仍在读取时不允许保存，场景回放清空错误也不能解除保护', async () => {
    const { review, toolStore } = await setupFlushTask();
    toolStore.annotations.value = [{ id: 'new', formId: 'FORM-FLUSH-FULL' }] as never;
    let finish!: (value: { success: boolean; records: [] }) => void;
    vi.mocked(reviewRecordGetByTaskId).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = review.loadConfirmedRecords('flush-full-task', { formId: 'FORM-FLUSH-FULL' });
    review.setConfirmedRecordsRestoreError(null);
    expect((await review.flushPendingConfirmForExternalAction('FORM-FLUSH-FULL')).ok).toBe(false);
    expect(reviewRecordCreate).not.toHaveBeenCalled();
    finish({ success: true, records: [] });
    await pending;
    expect(review.confirmedRecordsRestoreError.value).toBeNull();
    expect((await review.flushPendingConfirmForExternalAction('FORM-FLUSH-FULL')).ok).toBe(true);
    expect(reviewRecordCreate).toHaveBeenCalledTimes(1);
  });

  it('确认记录加载失败时不预保存、不流转；成功重新加载后解除阻塞', async () => {
    const { review, toolStore } = await setupFlushTask();
    toolStore.annotations.value = [{ id: 'new', formId: 'FORM-FLUSH-FULL' }] as never;
    vi.mocked(reviewRecordGetByTaskId).mockRejectedValueOnce(new Error('读取确认记录超时'));
    await review.loadConfirmedRecords('flush-full-task', { formId: 'FORM-FLUSH-FULL' });
    review.setConfirmedRecordsRestoreError(null);
    const failed = await review.prepareExternalWorkflowAction({ action: 'agree', formId: 'FORM-FLUSH-FULL' });
    expect(failed).toMatchObject({ ok: false, saveOk: false, verifyPassed: false });
    expect(failed.error).toContain('读取确认记录超时');
    expect(reviewRecordCreate).not.toHaveBeenCalled();
    await review.loadConfirmedRecords('flush-full-task', { formId: 'FORM-FLUSH-FULL' });
    expect(await review.flushPendingConfirmForExternalAction('FORM-FLUSH-FULL')).toEqual({ ok: true });
    expect(reviewRecordCreate).toHaveBeenCalledTimes(1);
  });

  it('PMS 不将其他单据的测量和批注写进当前槽，也不因未绑定批注而新建空记录', async () => {
    const { review, toolStore } = await setupFlushTask();
    toolStore.annotations.value = [{ id: 'other', formId: 'OTHER' }, { id: 'unbound' }] as never;
    toolStore.addMeasurement({
      id: 'foreign-m', formId: 'OTHER', kind: 'distance', visible: true, createdAt: 10,
      origin: { entityId: 'from', worldPos: [0, 0, 0] },
      target: { entityId: 'to', worldPos: [1, 0, 0] },
    });
    expect(toolStore.measurements.value.map(m => m.id)).toContain('foreign-m');
    expect(await review.flushPendingConfirmForExternalAction('FORM-FLUSH-FULL')).toEqual({ ok: true });
    expect(reviewRecordCreate).not.toHaveBeenCalled();
    toolStore.addMeasurement({
      id: 'local-m', kind: 'distance', visible: true, createdAt: 20,
      origin: { entityId: 'from', worldPos: [0, 0, 0] },
      target: { entityId: 'to', worldPos: [1, 0, 0] },
    });
    expect(await review.flushPendingConfirmForExternalAction('FORM-FLUSH-FULL')).toEqual({ ok: true });
    expect(reviewRecordCreate).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reviewRecordCreate).mock.calls[0]![0].measurements.map(m => m.id)).toEqual(['local-m']);
    expect(toolStore.measurements.value.map(m => m.id)).toContain('foreign-m');
  });

  it('回放未完成（confirmedRecordsRestoreError 非空）时拒绝 PMS 自动保存，避免覆盖已确认批注 (#215)', async () => {
    const review = useReviewStore();
    await review.setCurrentTask({
      id: 'flush-blocked-task',
      formId: 'FORM-FLUSH-BLOCKED',
      title: 'Flush blocked',
      description: '',
      modelName: 'Fixture',
      status: 'in_review',
      priority: 'medium',
      requesterId: 'designer',
      requesterName: 'Designer',
      checkerId: 'reviewer-1',
      checkerName: 'Reviewer',
      reviewerId: 'reviewer-1',
      reviewerName: 'Reviewer',
      approverId: 'approver',
      approverName: 'Approver',
      components: [],
      createdAt: 1,
      updatedAt: 1,
      currentNode: 'jd',
    });
    review.setConfirmedRecordsRestoreError('本机净距结果与云端不同');
    vi.mocked(reviewRecordCreate).mockClear();

    try {
      const result = await review.flushPendingConfirmForExternalAction('FORM-FLUSH-BLOCKED');
      expect(result.ok).toBe(false);
      expect(result.error).toContain('本机净距结果与云端不同');
      expect(reviewRecordCreate).not.toHaveBeenCalled();
    } finally {
      review.setConfirmedRecordsRestoreError(null);
    }
  });
});
