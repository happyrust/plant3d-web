import { describe, expect, it, vi } from 'vitest';

import {
  buildSubmitBlockingReviewConfirmPayload,
  buildReviewConfirmSnapshotPayload,
  buildReviewConfirmSnapshotPayloadFromRecords,
  buildReviewConfirmSnapshotKey,
  buildReviewEvidenceSnapshotKey,
  buildUnsavedReviewConfirmPayload,
  buildUnsavedReviewEvidencePayload,
  canFinalizeAtCurrentNode,
  canReturnAtCurrentNode,
  canSubmitAtCurrentNode,
  confirmCurrentDataSafely,
  finalizeTaskDecisionSafely,
  getAvailableReturnNodes,
  getDefaultReturnTargetNode,
  getReviewConfirmRestoreBlockReason,
  getSubmitActionLabel,
  getWorkflowSubmitBridgeAction,
  hasReviewConfirmPayloadData,
  hasReviewEvidenceData,
  hasSubmitBlockingReviewConfirmPayloadData,
  hasUnsavedReviewEvidenceChanges,
  mapWorkflowHistoryToTaskDetailItems,
  runReviewSubmitPreflight,
  submitTaskToNextNodeSafely,
} from './reviewPanelActions';

import { createComputationProvenance } from '@/measurement/domain/computationProvenance';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('reviewPanelActions', () => {
  it('pins model version changes in the confirm payload without treating them as user evidence', () => {
    const context = { schemaVersion: 1 as const, project: 'P', dbnum: 7997, taskId: 'T', formId: 'F', node: 'sj', comparison: null };
    const baseline = buildReviewConfirmSnapshotPayload({ modelContext: context });
    const current = buildReviewConfirmSnapshotPayload({ modelContext: { ...context, comparison: { dbnum: 7997, refno: '24381_145018', a: 626, b: 630, units: [], viewMode: 'split' as const, activeSide: 'after' as const, diffOnly: false } } });
    expect(buildReviewConfirmSnapshotKey(current)).not.toBe(buildReviewConfirmSnapshotKey(baseline));
    const unsaved = buildSubmitBlockingReviewConfirmPayload(current, baseline);
    expect(hasReviewConfirmPayloadData(unsaved)).toBe(true);
    expect(hasReviewEvidenceData(unsaved)).toBe(false);
    expect(hasSubmitBlockingReviewConfirmPayloadData(unsaved)).toBe(false);
    expect(unsaved.modelContext).toEqual(current.modelContext);
    expect(hasReviewConfirmPayloadData(buildUnsavedReviewConfirmPayload(current, current))).toBe(false);
    expect(buildReviewConfirmSnapshotPayloadFromRecords([{ ...current, confirmedAt: 2 }, { ...baseline, confirmedAt: 1 }]).modelContext).toEqual(current.modelContext);
    const clearanceSnapshot = { schemaVersion: 1 as const, modelContext: context,
      coordinateSpaces: { component: 'design-world-m' as const, pipe: 'e3d-world-mm' as const, bran: 'e3d-world-mm' as const },
      component: { records: [{ id: 'a', status: 'current', distanceM: 0.1 }] }, pipe: { results: [] }, bran: { branGroups: [] } };
    const cloud = buildReviewConfirmSnapshotPayload({ ...baseline, clearanceSnapshot });
    const stale = buildReviewConfirmSnapshotPayload({ ...cloud, clearanceSnapshot: { ...clearanceSnapshot, component: { records: [{ id: 'a', status: 'stale', distanceM: 0.1 }] } } });
    expect(hasReviewConfirmPayloadData(buildUnsavedReviewConfirmPayload(stale, cloud))).toBe(false);
    const changed = buildReviewConfirmSnapshotPayload({ ...cloud, clearanceSnapshot: { ...clearanceSnapshot, component: { records: [] } } });
    expect(buildSubmitBlockingReviewConfirmPayload(changed, cloud).clearanceSnapshot).toEqual(changed.clearanceSnapshot);
    expect(hasSubmitBlockingReviewConfirmPayloadData(buildSubmitBlockingReviewConfirmPayload(changed, cloud))).toBe(true);
    expect(buildReviewConfirmSnapshotPayloadFromRecords([{ ...cloud, confirmedAt: 1 }, { ...changed, confirmedAt: 2 }]).clearanceSnapshot).toEqual(changed.clearanceSnapshot);
  });

  it('节点变化和空净距不算证据，版本变化进入上下文，有结果的净距才算证据', () => {
    const context = { schemaVersion: 1 as const, project: 'P', dbnum: 7997, taskId: 'T', formId: 'F', node: 'sj' as const, comparison: null };
    const spaces = { component: 'design-world-m' as const, pipe: 'e3d-world-mm' as const, bran: 'e3d-world-mm' as const };
    const emptyClearance = {
      schemaVersion: 1 as const,
      modelContext: context,
      coordinateSpaces: spaces,
      component: { records: [] as { id: string }[] },
      pipe: { results: [] as { distance: number }[] },
      bran: { branGroups: [] as unknown[] },
    };
    const baseline = buildReviewConfirmSnapshotPayload({ modelContext: context, clearanceSnapshot: emptyClearance });
    const nodeOnly = buildReviewConfirmSnapshotPayload({
      modelContext: { ...context, node: 'jd' },
      clearanceSnapshot: { ...emptyClearance, modelContext: { ...context, node: 'jd' } },
    });
    expect(buildReviewConfirmSnapshotKey(nodeOnly)).toBe(buildReviewConfirmSnapshotKey(baseline));
    expect(buildReviewEvidenceSnapshotKey(nodeOnly)).toBe(buildReviewEvidenceSnapshotKey(baseline));
    const nodeUnsaved = buildUnsavedReviewConfirmPayload(nodeOnly, baseline);
    expect(nodeUnsaved.modelContext).toBeUndefined();
    expect(nodeUnsaved.clearanceSnapshot).toBeUndefined();
    expect(hasReviewEvidenceData(nodeOnly)).toBe(false);

    const versionChanged = buildReviewConfirmSnapshotPayload({ modelContext: { ...context, dbnum: 8000 } });
    expect(buildReviewConfirmSnapshotKey(versionChanged)).not.toBe(buildReviewConfirmSnapshotKey(baseline));
    expect(buildReviewEvidenceSnapshotKey(versionChanged)).toBe(buildReviewEvidenceSnapshotKey(baseline));
    expect(buildUnsavedReviewConfirmPayload(versionChanged, baseline).modelContext).toMatchObject({ dbnum: 8000 });
    expect(hasReviewEvidenceData(buildUnsavedReviewConfirmPayload(versionChanged, baseline))).toBe(false);
    expect(hasSubmitBlockingReviewConfirmPayloadData(buildSubmitBlockingReviewConfirmPayload(versionChanged, baseline))).toBe(false);

    const missingClearance = buildReviewConfirmSnapshotPayload({ modelContext: context });
    expect(buildReviewEvidenceSnapshotKey(missingClearance)).toBe(buildReviewEvidenceSnapshotKey(baseline));
    expect(buildUnsavedReviewConfirmPayload(baseline, missingClearance).clearanceSnapshot).toBeUndefined();
    expect(hasReviewEvidenceData(baseline)).toBe(false);

    const withResults = buildReviewConfirmSnapshotPayload({
      modelContext: { ...context, node: 'sh' },
      clearanceSnapshot: { ...emptyClearance, modelContext: { ...context, node: 'sh' }, pipe: { results: [{ distance: 12 }] } },
    });
    expect(hasReviewEvidenceData(withResults)).toBe(true);
    expect(buildReviewEvidenceSnapshotKey(withResults)).not.toBe(buildReviewEvidenceSnapshotKey(baseline));
    expect(buildUnsavedReviewEvidencePayload(withResults, baseline).clearanceSnapshot).toMatchObject({ pipe: { results: [{ distance: 12 }] } });
    const sameResultsOtherNode = buildReviewConfirmSnapshotPayload({
      modelContext: { ...context, node: 'pz' },
      clearanceSnapshot: { ...emptyClearance, modelContext: { ...context, node: 'pz' }, pipe: { results: [{ distance: 12 }] } },
    });
    expect(buildReviewEvidenceSnapshotKey(sameResultsOtherNode)).toBe(buildReviewEvidenceSnapshotKey(withResults));
  });

  it('canFinalizeAtCurrentNode 仅在 pz 节点允许最终通过/驳回', () => {
    expect(canFinalizeAtCurrentNode(undefined)).toBe(false);
    expect(canFinalizeAtCurrentNode('sj')).toBe(false);
    expect(canFinalizeAtCurrentNode('jd')).toBe(false);
    expect(canFinalizeAtCurrentNode('sh')).toBe(false);
    expect(canFinalizeAtCurrentNode('pz')).toBe(true);
  });

  it('canSubmitAtCurrentNode 在四段工作流节点都允许执行提交动作', () => {
    expect(canSubmitAtCurrentNode(undefined)).toBe(true);
    expect(canSubmitAtCurrentNode('sj')).toBe(true);
    expect(canSubmitAtCurrentNode('jd')).toBe(true);
    expect(canSubmitAtCurrentNode('sh')).toBe(true);
    expect(canSubmitAtCurrentNode('pz')).toBe(true);
  });

  it('unknown workflow nodes do not expose the standard submit action', () => {
    expect(canSubmitAtCurrentNode('legacy' as never)).toBe(false);
  });

  it('canReturnAtCurrentNode 仅在非 sj 节点允许驳回', () => {
    expect(canReturnAtCurrentNode(undefined)).toBe(false);
    expect(canReturnAtCurrentNode('sj')).toBe(false);
    expect(canReturnAtCurrentNode('jd')).toBe(true);
    expect(canReturnAtCurrentNode('sh')).toBe(true);
    expect(canReturnAtCurrentNode('pz')).toBe(true);
  });

  it('unknown workflow nodes do not expose return actions either', () => {
    expect(canReturnAtCurrentNode('legacy' as never)).toBe(false);
  });

  it('getDefaultReturnTargetNode returns the previous node in the workflow', () => {
    expect(getDefaultReturnTargetNode('sj')).toBe('sj');
    expect(getDefaultReturnTargetNode('jd')).toBe('sj');
    expect(getDefaultReturnTargetNode('sh')).toBe('jd');
    expect(getDefaultReturnTargetNode('pz')).toBe('sh');
    expect(getDefaultReturnTargetNode(undefined)).toBe('sj');
  });

  it('getAvailableReturnNodes returns all nodes before the current one', () => {
    expect(getAvailableReturnNodes('sj')).toEqual([]);
    expect(getAvailableReturnNodes('jd')).toEqual(['sj']);
    expect(getAvailableReturnNodes('sh')).toEqual(['sj', 'jd']);
    expect(getAvailableReturnNodes('pz')).toEqual(['sj', 'jd', 'sh']);
    expect(getAvailableReturnNodes(undefined)).toEqual([]);
  });

  it('return target and submit label are symmetric for each node transition', () => {
    expect(getDefaultReturnTargetNode('jd')).toBe('sj');
    expect(getSubmitActionLabel('sj')).toBe('确认流转至校对');

    expect(getDefaultReturnTargetNode('sh')).toBe('jd');
    expect(getSubmitActionLabel('jd')).toBe('确认流转至审核');

    expect(getDefaultReturnTargetNode('pz')).toBe('sh');
    expect(getSubmitActionLabel('sh')).toBe('确认流转至批准');
  });

  it('getSubmitActionLabel 返回与节点匹配的主操作文案', () => {
    expect(getSubmitActionLabel('sj')).toBe('确认流转至校对');
    expect(getSubmitActionLabel('jd')).toBe('确认流转至审核');
    expect(getSubmitActionLabel('sh')).toBe('确认流转至批准');
    expect(getSubmitActionLabel('pz')).toBe('确认最终批准');
  });

  it('getWorkflowSubmitBridgeAction keeps SJ on active and later nodes on agree', () => {
    expect(getWorkflowSubmitBridgeAction(undefined)).toBe('active');
    expect(getWorkflowSubmitBridgeAction('sj')).toBe('active');
    expect(getWorkflowSubmitBridgeAction('jd')).toBe('agree');
    expect(getWorkflowSubmitBridgeAction('sh')).toBe('agree');
    expect(getWorkflowSubmitBridgeAction('pz')).toBe('agree');
  });

  it('workflow submit labels remain enabled and explicit for each reviewer node', () => {
    const labels = ['sj', 'jd', 'sh', 'pz'].map((node) => getSubmitActionLabel(node as never));
    expect(labels).toEqual([
      '确认流转至校对',
      '确认流转至审核',
      '确认流转至批准',
      '确认最终批准',
    ]);
    for (const node of ['sj', 'jd', 'sh', 'pz'] as const) {
      expect(canSubmitAtCurrentNode(node)).toBe(true);
    }
  });

  it('mapWorkflowHistoryToTaskDetailItems 将工作流历史映射为详情面板可展示的数据', () => {
    const items = mapWorkflowHistoryToTaskDetailItems([
      {
        node: 'sh',
        action: 'submit',
        operatorId: 'reviewer-1',
        operatorName: '审核员小王',
        comment: '提交批准',
        timestamp: 1700000000000,
      },
      {
        node: 'pz',
        action: 'approve',
        operatorId: 'manager-1',
        operatorName: '项目负责人',
        comment: '同意',
        timestamp: 1700000001000,
      },
    ]);

    expect(items).toEqual([
      expect.objectContaining({ action: 'submit', userName: '审核员小王', comment: '提交批准' }),
      expect.objectContaining({ action: 'approve', userName: '项目负责人', comment: '同意' }),
    ]);
  });

  it('buildReviewConfirmSnapshotPayload 会把已完成 xeokit 测量并入 measurements，并过滤草稿近似值', () => {
    const payload = buildReviewConfirmSnapshotPayload({
      annotations: [],
      cloudAnnotations: [],
      rectAnnotations: [],
      obbAnnotations: [],
      measurements: [
        {
          id: 'classic-distance',
          kind: 'distance',
          origin: { entityId: 'pipe-a', worldPos: [0, 0, 0] },
          target: { entityId: 'pipe-b', worldPos: [1, 0, 0] },
          visible: true,
          createdAt: 10,
        },
      ],
      xeokitDistanceMeasurements: [
        {
          id: 'xeokit-distance-draft',
          kind: 'distance',
          origin: { entityId: 'pipe-c', worldPos: [0, 0, 0] },
          target: { entityId: 'pipe-d', worldPos: [2, 0, 0] },
          visible: true,
          approximate: true,
          createdAt: 20,
        },
        {
          id: 'xeokit-distance-final',
          kind: 'distance',
          origin: { entityId: 'pipe-e', worldPos: [0, 0, 0] },
          target: { entityId: 'pipe-f', worldPos: [3, 0, 0] },
          visible: true,
          approximate: false,
          createdAt: 30,
          sourceAnnotationId: 'annot-1',
          sourceAnnotationType: 'text',
          formId: 'FORM-1001',
        },
      ],
      xeokitAngleMeasurements: [
        {
          id: 'xeokit-angle-final',
          kind: 'angle',
          origin: { entityId: 'pipe-g', worldPos: [0, 0, 0] },
          corner: { entityId: 'pipe-h', worldPos: [1, 0, 0] },
          target: { entityId: 'pipe-i', worldPos: [1, 1, 0] },
          visible: true,
          approximate: false,
          createdAt: 40,
        },
      ],
    });

    expect(payload.measurements).toEqual([
      expect.objectContaining({ id: 'classic-distance', kind: 'distance' }),
      expect.objectContaining({
        id: 'xeokit-distance-final',
        kind: 'distance',
        sourceAnnotationId: 'annot-1',
        sourceAnnotationType: 'text',
        formId: 'FORM-1001',
      }),
      expect.objectContaining({ id: 'xeokit-angle-final', kind: 'angle' }),
    ]);
    expect(payload.measurements).not.toContainEqual(expect.objectContaining({ id: 'xeokit-distance-draft' }));
  });

  it('buildReviewConfirmSnapshotPayload 优先使用 unified records 并保留 provenance', () => {
    const exactProvenance = createComputationProvenance({
      method: 'semantic-point-pair',
      accuracyClass: 'exact-semantic',
      coordinateSpace: 'design-world',
      sourceModelVersion: 'review-model-v7',
      source: { entityId: 'source-exact' },
      target: { entityId: 'target-exact' },
    });
    const unknownProvenance = createComputationProvenance({
      method: 'legacy-unknown',
      accuracyClass: 'legacy-unknown',
      coordinateSpace: 'scene-world',
      source: { entityId: 'source-legacy' },
      target: { entityId: 'target-legacy' },
    });
    const payload = buildReviewConfirmSnapshotPayload({
      measurements: [],
      legacyMeasurements: [{ id: 'exact-result', kind: 'legacy' }],
      unifiedMeasurements: [
        {
          id: 'exact-result',
          kind: 'distance',
          origin: { entityId: 'source-exact', worldPos: [0, 0, 0] },
          target: { entityId: 'target-exact', worldPos: [1, 0, 0] },
          visible: true,
          approximate: false,
          source: 'xeokit',
          provenance: exactProvenance,
          createdAt: 1,
        },
        {
          id: 'legacy-result',
          kind: 'distance',
          origin: { entityId: 'source-legacy', worldPos: [0, 0, 0] },
          target: { entityId: 'target-legacy', worldPos: [2, 0, 0] },
          visible: true,
          approximate: true,
          source: 'classic',
          provenance: unknownProvenance,
          createdAt: 2,
        },
      ],
      xeokitDistanceMeasurements: [{
        id: 'compatibility-array-must-not-win',
        kind: 'distance',
        origin: { entityId: 'ignored-a', worldPos: [0, 0, 0] },
        target: { entityId: 'ignored-b', worldPos: [3, 0, 0] },
        visible: true,
        approximate: false,
        createdAt: 3,
      }],
    });

    expect(payload.measurements).toEqual([
      expect.objectContaining({
        id: 'exact-result',
        kind: 'distance',
        provenance: exactProvenance,
      }),
      expect.objectContaining({ id: 'legacy-result', provenance: unknownProvenance }),
    ]);
  });

  it('buildUnsavedReviewEvidencePayload 忽略纯 reviewState 状态变化', () => {
    const baseline = buildReviewConfirmSnapshotPayload({
      annotations: [{
        id: 'annotation-1',
        title: '同一条批注',
        description: '几何与说明未变化',
        reviewState: {
          resolutionStatus: 'open',
          decisionStatus: 'pending',
          history: [],
        },
      }],
      cloudAnnotations: [],
      rectAnnotations: [],
      obbAnnotations: [],
      measurements: [],
    });
    const current = buildReviewConfirmSnapshotPayload({
      annotations: [{
        id: 'annotation-1',
        title: '同一条批注',
        description: '几何与说明未变化',
        reviewState: {
          resolutionStatus: 'fixed',
          decisionStatus: 'pending',
          updatedAt: 1710000000000,
          updatedByName: '设计甲',
          history: [{
            id: 'event-1',
            action: 'fixed',
            operatorId: 'designer-1',
            operatorName: '设计甲',
            operatorRole: 'designer',
            createdAt: 1710000000000,
          }],
        },
      }],
      cloudAnnotations: [],
      rectAnnotations: [],
      obbAnnotations: [],
      measurements: [],
    });

    const unsaved = buildUnsavedReviewEvidencePayload(current, baseline);

    expect(unsaved.annotations).toEqual([]);
    expect(unsaved.cloudAnnotations).toEqual([]);
    expect(unsaved.rectAnnotations).toEqual([]);
    expect(unsaved.obbAnnotations).toEqual([]);
    expect(unsaved.measurements).toEqual([]);
  });

  it('折叠状态 collapsed 只作为视图状态，不产生未保存确认差异', () => {
    const baseline = buildReviewConfirmSnapshotPayload({
      annotations: [{
        id: 'annotation-1',
        title: '同一条批注',
        description: '几何与说明未变化',
        collapsed: false,
      }],
      cloudAnnotations: [],
      rectAnnotations: [],
      obbAnnotations: [],
      measurements: [],
    });
    const current = buildReviewConfirmSnapshotPayload({
      annotations: [{
        id: 'annotation-1',
        title: '同一条批注',
        description: '几何与说明未变化',
        collapsed: true,
      }],
      cloudAnnotations: [],
      rectAnnotations: [],
      obbAnnotations: [],
      measurements: [],
    });

    const unsaved = buildUnsavedReviewConfirmPayload(current, baseline);

    expect(buildReviewConfirmSnapshotKey(current)).toBe(buildReviewConfirmSnapshotKey(baseline));
    expect(unsaved.annotations).toEqual([]);
    expect(unsaved.cloudAnnotations).toEqual([]);
    expect(unsaved.rectAnnotations).toEqual([]);
    expect(unsaved.obbAnnotations).toEqual([]);
    expect(unsaved.measurements).toEqual([]);
  });

  // 下面两组条目的形状取自服务器上 FORM-CA48FCC4D679 / FORM-CB658BB5921A 的确认记录，和同一张单在全新浏览器里
  // 回放后落进本机容器的内容（2026-11-29）：什么都没动，状态条却显示「有未确认修改」。
  const recordedTextAnnotation = {
    id: 'e2e-annot-1792152747665',
    authorId: 'JH',
    title: '验收批注',
    description: '校对人员创建的文字批注',
    entityId: '24381/145018',
    refnos: ['24381/145018'],
    worldPos: [0, 0, 0],
    collapsed: false,
    visible: true,
    createdAt: 1792152747665,
    reviewState: { resolutionStatus: 'open', decisionStatus: 'pending', history: [] },
  };
  const replayedTextAnnotation = {
    ...recordedTextAnnotation,
    reviewState: { resolutionStatus: 'fixed', decisionStatus: 'agreed', reviewRound: 2, history: [{ id: 'event-1', action: 'fixed' }] },
    formId: 'FORM-CA48FCC4D679',
    taskId: 'task-8e18dce0',
    comments: [],
  };
  const recordedCloudAnnotation = {
    id: 'cloud-1789995166633',
    authorId: 'JH',
    title: '云线批注 1',
    description: '此段立管弯头处保温层与支架干涉',
    anchorWorldPos: [1, 2, 3],
    objectIds: ['24381_145018'],
    refnos: ['24381_145018'],
    severity: 'general',
    visible: true,
    createdAt: 1789995166633,
  };
  const replayedCloudAnnotation = {
    ...recordedCloudAnnotation,
    formId: 'FORM-CB658BB5921A',
    taskId: 'task-565542bf',
  };
  const recordedMeasurement = {
    id: 'e2e-measure-1792152747710',
    kind: 'distance' as const,
    approximate: true,
    source: 'classic',
    visible: true,
    createdAt: 1792152747710,
    origin: { entityId: '24381_145018:origin', worldPos: [0, 0, 0] as [number, number, number] },
    target: { entityId: '24381_145018:target', worldPos: [1, 0, 0] as [number, number, number] },
    provenance: { method: 'legacy-unknown', accuracyClass: 'legacy-unknown', coordinateSpace: 'scene-world', lengthUnit: 'm' },
  };
  const replayedMeasurement = {
    ...recordedMeasurement,
    source: 'replay',
    visible: false,
    provenance: { ...recordedMeasurement.provenance, sourceModelVersion: null, errorBoundM: null },
    formId: 'FORM-CA48FCC4D679',
    taskId: 'task-8e18dce0',
  };

  it('回放补上的归属、空评论和显隐状态不算未确认修改', () => {
    const baseline = buildReviewConfirmSnapshotPayload({
      annotations: [recordedTextAnnotation],
      cloudAnnotations: [recordedCloudAnnotation],
      measurements: [recordedMeasurement as never],
    });
    const current = buildReviewConfirmSnapshotPayload({
      annotations: [{ ...replayedTextAnnotation, visible: false }],
      cloudAnnotations: [replayedCloudAnnotation],
      measurements: [replayedMeasurement as never],
    });

    expect(buildReviewEvidenceSnapshotKey(current)).toBe(buildReviewEvidenceSnapshotKey(baseline));
    const unsaved = buildUnsavedReviewEvidencePayload(current, baseline);
    expect(unsaved.annotations).toEqual([]);
    expect(unsaved.cloudAnnotations).toEqual([]);
    expect(unsaved.measurements).toEqual([]);
    expect(hasReviewEvidenceData(unsaved)).toBe(false);
  });

  it('回放过的条目里真正改过的内容仍然算未确认修改', () => {
    const baseline = buildReviewConfirmSnapshotPayload({
      annotations: [recordedTextAnnotation],
      cloudAnnotations: [recordedCloudAnnotation],
      measurements: [recordedMeasurement as never],
    });
    const retitled = { ...replayedTextAnnotation, title: '改过的标题' };
    const reseverity = { ...replayedCloudAnnotation, severity: 'principle' };
    const moved = { ...replayedMeasurement, target: { entityId: '24381_145018:target', worldPos: [2, 0, 0] as [number, number, number] } };
    const current = buildReviewConfirmSnapshotPayload({
      annotations: [retitled],
      cloudAnnotations: [reseverity],
      measurements: [moved as never],
    });

    expect(buildReviewEvidenceSnapshotKey(current)).not.toBe(buildReviewEvidenceSnapshotKey(baseline));
    const unsaved = buildUnsavedReviewEvidencePayload(current, baseline);
    expect(unsaved.annotations.map((item) => (item as { id: string }).id)).toEqual([retitled.id]);
    expect(unsaved.cloudAnnotations.map((item) => (item as { id: string }).id)).toEqual([reseverity.id]);
    expect(unsaved.measurements.map((item) => item.id)).toEqual([moved.id]);
  });

  it('严重度从有值改成未设置（null）算修改，缺省和 null 之间不算', () => {
    const baseline = buildReviewConfirmSnapshotPayload({ cloudAnnotations: [recordedCloudAnnotation] });
    const cleared = buildReviewConfirmSnapshotPayload({ cloudAnnotations: [{ ...replayedCloudAnnotation, severity: null }] });
    expect(buildUnsavedReviewEvidencePayload(cleared, baseline).cloudAnnotations).toHaveLength(1);

    const { severity: _severity, ...withoutSeverity } = recordedCloudAnnotation;
    const unsetBaseline = buildReviewConfirmSnapshotPayload({ cloudAnnotations: [withoutSeverity] });
    const unsetCurrent = buildReviewConfirmSnapshotPayload({ cloudAnnotations: [{ ...withoutSeverity, severity: null, formId: 'FORM-CB658BB5921A' }] });
    expect(buildUnsavedReviewEvidencePayload(unsetCurrent, unsetBaseline).cloudAnnotations).toEqual([]);
  });

  it('尺寸文档内容变化时提交完整文档和当前基线版本', () => {
    const baselineDocument = {
      schemaVersion: 2 as const,
      documentId: 'dimension-document-1',
      records: [],
    };
    const currentDocument = {
      ...baselineDocument,
      records: [{
        id: 'dimension-1',
        kind: 'linear' as const,
        a: { snapshot: [0, 0, 0] as const, accuracy: 'exact' as const },
        b: { snapshot: [1, 0, 0] as const, accuracy: 'exact' as const },
        placement: { offsetM: 0.1, labelT: 0.5, side: 1 as const },
        labelPinned: false,
        authorId: 'owner',
        authorRole: 'designer',
        createdAt: 1,
        updatedAt: 1,
        validity: 'valid' as const,
      }],
    };
    const baseline = buildReviewConfirmSnapshotPayload({
      dimensionDocument: baselineDocument,
      dimensionDocumentVersion: 4,
    });
    const current = buildReviewConfirmSnapshotPayload({
      dimensionDocument: currentDocument,
      dimensionDocumentVersion: 4,
    });

    const unsaved = buildUnsavedReviewConfirmPayload(current, baseline);

    expect(unsaved.dimensionDocument).toEqual(currentDocument);
    expect(unsaved.dimensionDocumentVersion).toBe(4);
    expect(hasReviewConfirmPayloadData(unsaved)).toBe(true);
  });

  it('尺寸文档内容未变化时不因版本字段产生未保存差异', () => {
    const document = {
      schemaVersion: 2 as const,
      documentId: 'dimension-document-1',
      records: [],
    };
    const baseline = buildReviewConfirmSnapshotPayload({
      dimensionDocument: document,
      dimensionDocumentVersion: 3,
    });
    const current = buildReviewConfirmSnapshotPayload({
      dimensionDocument: document,
      dimensionDocumentVersion: 3,
    });

    const unsaved = buildUnsavedReviewConfirmPayload(current, baseline);

    expect(unsaved.dimensionDocument).toBeUndefined();
    expect(unsaved.dimensionDocumentVersion).toBeUndefined();
    expect(hasReviewConfirmPayloadData(unsaved)).toBe(false);
  });

  it('从未落版的空尺寸文档等价于没有尺寸文档：视口自动绑的本地空文档不让空任务变成「有未确认修改」', () => {
    const emptyLocalDocument = {
      schemaVersion: 2 as const,
      documentId: 'dimension-document:local:project=AvevaMarineSample|db=__all__',
      records: [],
    };
    const nothingConfirmed = buildReviewConfirmSnapshotPayloadFromRecords([]);
    const emptyTaskWithLocalDocument = buildReviewConfirmSnapshotPayload({
      dimensionDocument: emptyLocalDocument,
      dimensionDocumentVersion: 0,
    });

    // 内容 key 相等 → hasUnsavedChanges = false → 状态条「本机 · 无草稿」、确认按钮「已保存」
    expect(buildReviewConfirmSnapshotKey(emptyTaskWithLocalDocument)).toBe(buildReviewConfirmSnapshotKey(nothingConfirmed));
    const unsaved = buildUnsavedReviewConfirmPayload(emptyTaskWithLocalDocument, nothingConfirmed);
    expect(unsaved.dimensionDocument).toBeUndefined();
    expect(unsaved.dimensionDocumentVersion).toBeUndefined();
    expect(hasReviewConfirmPayloadData(unsaved)).toBe(false);
    // 确认 payload 本身不改：空文档照旧随 payload 带着（是否提交由差异判定说了算）
    expect(emptyTaskWithLocalDocument.dimensionDocument).toEqual(emptyLocalDocument);
    // 版本缺省也算从未落版
    const noVersion = buildReviewConfirmSnapshotPayload({ dimensionDocument: emptyLocalDocument });
    expect(buildReviewConfirmSnapshotKey(noVersion)).toBe(buildReviewConfirmSnapshotKey(nothingConfirmed));

    // 已经落过版的空文档仍算内容（可能是把尺寸删光后 dirty 的样子）：与「没有文档」有差异，要提交
    const emptyButVersioned = buildReviewConfirmSnapshotPayload({
      dimensionDocument: { ...emptyLocalDocument, documentId: 'dimension-document:task:task-1' },
      dimensionDocumentVersion: 6,
    });
    expect(buildReviewConfirmSnapshotKey(emptyButVersioned)).not.toBe(buildReviewConfirmSnapshotKey(nothingConfirmed));
    const versionedUnsaved = buildUnsavedReviewConfirmPayload(emptyButVersioned, nothingConfirmed);
    expect(versionedUnsaved.dimensionDocument).toEqual(emptyButVersioned.dimensionDocument);
    expect(versionedUnsaved.dimensionDocumentVersion).toBe(6);

    // 反向：基线有尺寸记录、当前删光成空文档 → 仍是差异，空文档要提交上去
    const withRecord = buildReviewConfirmSnapshotPayload({
      dimensionDocument: {
        ...emptyLocalDocument,
        records: [{
          id: 'dimension-1',
          kind: 'linear' as const,
          a: { snapshot: [0, 0, 0] as const, accuracy: 'exact' as const },
          b: { snapshot: [1, 0, 0] as const, accuracy: 'exact' as const },
          placement: { offsetM: 0.1, labelT: 0.5, side: 1 as const },
          labelPinned: false,
          authorId: 'owner',
          authorRole: 'designer',
          createdAt: 1,
          updatedAt: 1,
          validity: 'valid' as const,
        }],
      },
      dimensionDocumentVersion: 2,
    });
    expect(buildReviewConfirmSnapshotKey(emptyTaskWithLocalDocument)).not.toBe(buildReviewConfirmSnapshotKey(withRecord));
    const cleared = buildUnsavedReviewConfirmPayload(emptyTaskWithLocalDocument, withRecord);
    expect(cleared.dimensionDocument).toEqual(emptyLocalDocument);
    expect(cleared.dimensionDocumentVersion).toBe(0);
  });

  it('confirmCurrentDataSafely 应等待保存成功后再清理工具数据', async () => {
    const addDone = deferred<string>();
    const addConfirmedRecord = vi.fn(async () => addDone.promise);
    const clearDraftData = vi.fn();
    const resetNote = vi.fn();
    const payload = { note: 'n', annotations: [] };

    const running = confirmCurrentDataSafely({
      hasPendingData: true,
      payload,
      addConfirmedRecord,
      clearDraftData,
      resetNote,
    });

    expect(addConfirmedRecord).toHaveBeenCalledTimes(1);
    expect(clearDraftData).not.toHaveBeenCalled();
    expect(resetNote).not.toHaveBeenCalled();

    addDone.resolve('record-1');
    await running;

    expect(clearDraftData).toHaveBeenCalledTimes(1);
    expect(resetNote).toHaveBeenCalledTimes(1);
  });

  it('confirmCurrentDataSafely 保存失败时不应清理工具数据', async () => {
    const addConfirmedRecord = vi.fn(async () => {
      throw new Error('save failed');
    });
    const clearDraftData = vi.fn();
    const resetNote = vi.fn();

    await expect(
      confirmCurrentDataSafely({
        hasPendingData: true,
        payload: { note: '', annotations: [] },
        addConfirmedRecord,
        clearDraftData,
        resetNote,
      })
    ).rejects.toThrow('save failed');

    expect(clearDraftData).not.toHaveBeenCalled();
    expect(resetNote).not.toHaveBeenCalled();
  });

  it('finalizeTaskDecisionSafely 仅在状态更新成功后清理当前任务', async () => {
    const updateTaskStatus = vi.fn(async () => {});
    const clearCurrentTask = vi.fn();

    await finalizeTaskDecisionSafely({
      updateTaskStatus,
      clearCurrentTask,
      taskId: 't-1',
      status: 'approved',
      comment: 'ok',
    });

    expect(updateTaskStatus).toHaveBeenCalledWith('t-1', 'approved', 'ok');
    expect(clearCurrentTask).toHaveBeenCalledTimes(1);
  });

  it('finalizeTaskDecisionSafely 状态更新失败时不应清理当前任务', async () => {
    const updateTaskStatus = vi.fn(async () => {
      throw new Error('api failed');
    });
    const clearCurrentTask = vi.fn();

    await expect(
      finalizeTaskDecisionSafely({
        updateTaskStatus,
        clearCurrentTask,
        taskId: 't-2',
        status: 'rejected',
        comment: 'bad',
      })
    ).rejects.toThrow('api failed');

    expect(clearCurrentTask).not.toHaveBeenCalled();
  });

  it('submitTaskToNextNodeSafely 成功后关闭对话框并刷新任务与工作流', async () => {
    const submitTaskToNextNode = vi.fn(async () => {});
    const refreshCurrentTask = vi.fn(async () => {});
    const loadWorkflow = vi.fn(async () => {});
    const emitToast = vi.fn();
    const showSubmitDialog = { value: true };
    const submitComment = { value: '  ready to move  ' };
    const workflowActionLoading = { value: false };
    const workflowError = { value: 'stale' as string | null };

    await submitTaskToNextNodeSafely({
      canSubmit: true,
      taskId: 'task-1',
      submitComment,
      showSubmitDialog,
      workflowActionLoading,
      workflowError,
      submitTaskToNextNode,
      refreshCurrentTask,
      loadWorkflow,
      emitToast,
    });

    expect(submitTaskToNextNode).toHaveBeenCalledWith('task-1', 'ready to move');
    expect(refreshCurrentTask).toHaveBeenCalledWith('task-1');
    expect(loadWorkflow).toHaveBeenCalledWith('task-1');
    expect(emitToast).toHaveBeenCalledWith({ message: '已确认提交流转' });
    expect(showSubmitDialog.value).toBe(false);
    expect(submitComment.value).toBe('');
    expect(workflowError.value).toBeNull();
    expect(workflowActionLoading.value).toBe(false);
  });

  it('submitTaskToNextNodeSafely 失败时保留对话框并显示错误', async () => {
    const submitTaskToNextNode = vi.fn(async () => {
      throw new Error('submit failed');
    });
    const emitToast = vi.fn();
    const showSubmitDialog = { value: true };
    const submitComment = { value: 'keep this note' };
    const workflowActionLoading = { value: false };
    const workflowError = { value: null as string | null };

    await submitTaskToNextNodeSafely({
      canSubmit: true,
      taskId: 'task-2',
      submitComment,
      showSubmitDialog,
      workflowActionLoading,
      workflowError,
      submitTaskToNextNode,
      refreshCurrentTask: vi.fn(async () => {}),
      loadWorkflow: vi.fn(async () => {}),
      emitToast,
    });

    expect(workflowError.value).toBe('submit failed');
    expect(showSubmitDialog.value).toBe(true);
    expect(submitComment.value).toBe('keep this note');
    expect(emitToast).not.toHaveBeenCalled();
    expect(workflowActionLoading.value).toBe(false);
  });

  it('submitTaskToNextNodeSafely 在前置校验阻止时不调用提交流程，并保留原备注', async () => {
    const submitTaskToNextNode = vi.fn(async () => {});
    const refreshCurrentTask = vi.fn(async () => {});
    const loadWorkflow = vi.fn(async () => {});
    const emitToast = vi.fn();
    const showSubmitDialog = { value: true };
    const submitComment = { value: '待处理备注' };
    const workflowActionLoading = { value: false };
    const workflowError = { value: null as string | null };

    const submitted = await submitTaskToNextNodeSafely({
      canSubmit: true,
      taskId: 'task-3',
      submitComment,
      showSubmitDialog,
      workflowActionLoading,
      workflowError,
      beforeSubmit: async () => ({
        allowed: false,
        message: '请先确认数据，再执行流转',
      }),
      submitTaskToNextNode,
      refreshCurrentTask,
      loadWorkflow,
      emitToast,
    });

    expect(submitted).toBe(false);
    expect(workflowError.value).toBe('请先确认数据，再执行流转');
    expect(showSubmitDialog.value).toBe(true);
    expect(submitComment.value).toBe('待处理备注');
    expect(submitTaskToNextNode).not.toHaveBeenCalled();
    expect(refreshCurrentTask).not.toHaveBeenCalled();
    expect(loadWorkflow).not.toHaveBeenCalled();
    expect(emitToast).not.toHaveBeenCalled();
  });

  it('buildSubmitBlockingReviewConfirmPayload 不把 OBB 变化算作提交流转阻塞项', () => {
    const current = buildReviewConfirmSnapshotPayload({
      annotations: [],
      cloudAnnotations: [],
      rectAnnotations: [],
      obbAnnotations: [{ id: 'obb-1', label: '仅 OBB 变化' }],
      measurements: [],
    });
    const baseline = buildReviewConfirmSnapshotPayload({
      annotations: [],
      cloudAnnotations: [],
      rectAnnotations: [],
      obbAnnotations: [],
      measurements: [],
    });

    const submitBlockingPayload = buildSubmitBlockingReviewConfirmPayload(current, baseline);

    expect(submitBlockingPayload.obbAnnotations).toEqual([]);
    expect(hasSubmitBlockingReviewConfirmPayloadData(submitBlockingPayload)).toBe(false);
  });

  it('runReviewSubmitPreflight 在 check 返回 return 时给出驳回提示', async () => {
    const result = await runReviewSubmitPreflight({
      hasUnsavedBlockingData: false,
      taskId: 'task-1',
      currentNode: 'sh',
      checkAnnotations: async () => ({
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
      }),
    });

    expect(result).toEqual({
      allowed: false,
      message: '存在未通过批注，应先驳回或重新处理',
    });
  });

  it('getReviewConfirmRestoreBlockReason 在回放失败或净距比较未决时阻止保存 (#215)', () => {
    const emptyDraft = buildReviewConfirmSnapshotPayload({
      annotations: [],
      cloudAnnotations: [],
      rectAnnotations: [],
      obbAnnotations: [],
      measurements: [],
    });
    const confirmedWithOne = buildReviewConfirmSnapshotPayload({
      annotations: [],
      cloudAnnotations: [{ id: 'cloud-1', title: '未处理批注' }],
      rectAnnotations: [],
      obbAnnotations: [],
      measurements: [],
    });

    expect(getReviewConfirmRestoreBlockReason({
      restoreError: '本机净距结果与云端不同',
      hasUnresolvedClearanceConflict: false,
      currentDraft: emptyDraft,
      confirmedSnapshot: confirmedWithOne,
    })).toContain('少于已确认记录');

    expect(getReviewConfirmRestoreBlockReason({
      restoreError: '模型版本恢复失败',
      hasUnresolvedClearanceConflict: false,
      currentDraft: confirmedWithOne,
      confirmedSnapshot: confirmedWithOne,
    })).toContain('回放尚未完成');

    expect(getReviewConfirmRestoreBlockReason({
      restoreError: null,
      hasUnresolvedClearanceConflict: true,
      currentDraft: confirmedWithOne,
      confirmedSnapshot: confirmedWithOne,
    })).toContain('净距比较尚未处理');

    expect(getReviewConfirmRestoreBlockReason({
      restoreError: null,
      hasUnresolvedClearanceConflict: false,
      currentDraft: confirmedWithOne,
      confirmedSnapshot: confirmedWithOne,
    })).toBeNull();
  });

  it('同期补全 reviewState 8 个同步字段或处理状态演进时，confirm 与 evidence 均判为无差异 (#212)', () => {
    const cloudBaselineItem = {
      id: 'cloud-212-1',
      authorId: 'JH',
      title: '云线批注',
      description: '直管段复核',
      anchorWorldPos: [1, 2, 3],
      objectIds: ['24381_145018'],
      refnos: ['24381_145018'],
      visible: true,
      createdAt: 1792152747665,
      reviewState: {
        resolutionStatus: 'open',
        decisionStatus: 'pending',
        history: [],
      },
    };
    const cloudAfterSync = {
      ...cloudBaselineItem,
      formId: 'FORM-212',
      taskId: 'task-212',
      reviewState: {
        formId: 'FORM-212',
        taskId: 'task-212',
        workflowNode: 'jd',
        reviewRound: 1,
        resolutionStatus: 'open',
        decisionStatus: 'pending',
        updatedAt: 0,
        updatedById: 'JH',
        updatedByName: '校对甲',
        updatedByRole: 'proofreader',
        history: [],
      },
    };
    const cloudAfterHandled = {
      ...cloudAfterSync,
      reviewState: {
        ...cloudAfterSync.reviewState,
        resolutionStatus: 'fixed',
        decisionStatus: 'agreed',
        history: [{ action: 'fixed', resolutionStatus: 'fixed', decisionStatus: 'pending' }],
      },
    };

    const baseline = buildReviewConfirmSnapshotPayload({ cloudAnnotations: [cloudBaselineItem] });
    const synced = buildReviewConfirmSnapshotPayload({ cloudAnnotations: [cloudAfterSync] });
    const handled = buildReviewConfirmSnapshotPayload({ cloudAnnotations: [cloudAfterHandled] });

    expect(buildReviewConfirmSnapshotKey(synced)).toBe(buildReviewConfirmSnapshotKey(baseline));
    expect(buildReviewConfirmSnapshotKey(handled)).toBe(buildReviewConfirmSnapshotKey(baseline));
    expect(hasUnsavedReviewEvidenceChanges(synced, baseline)).toBe(false);
    expect(hasUnsavedReviewEvidenceChanges(handled, baseline)).toBe(false);
    expect(hasReviewConfirmPayloadData(buildUnsavedReviewConfirmPayload(synced, baseline))).toBe(false);
    expect(hasReviewConfirmPayloadData(buildUnsavedReviewConfirmPayload(handled, baseline))).toBe(false);

    // 真正新增一条批注或删除一条已确认批注后，均仍能检测出未确认修改（锁定 #215 安全不变量）
    const withNewCloud = buildReviewConfirmSnapshotPayload({
      cloudAnnotations: [
        cloudAfterSync,
        { ...cloudBaselineItem, id: 'cloud-212-2', title: '新画云线' },
      ],
    });
    expect(hasUnsavedReviewEvidenceChanges(withNewCloud, baseline)).toBe(true);
    expect(buildUnsavedReviewEvidencePayload(withNewCloud, baseline).cloudAnnotations).toHaveLength(1);

    const withDeletedCloud = buildReviewConfirmSnapshotPayload({
      cloudAnnotations: [],
    });
    expect(hasUnsavedReviewEvidenceChanges(withDeletedCloud, baseline)).toBe(true);
    expect(buildReviewEvidenceSnapshotKey(withDeletedCloud)).not.toBe(buildReviewEvidenceSnapshotKey(baseline));
  });

  it('基线带版本 1 的空尺寸文档、当前为本地版本 0 空尺寸文档或未绑定时，判为没有差异 (#212)', () => {
    const cloud = {
      id: 'cloud-212-dim',
      title: '云线批注',
      description: '已确认',
      visible: true,
      createdAt: 1792152747665,
    };
    const baseline = buildReviewConfirmSnapshotPayload({
      cloudAnnotations: [cloud],
      dimensionDocument: {
        schemaVersion: 2 as const,
        documentId: 'dimension-document:form:FORM-212',
        records: [],
      },
      dimensionDocumentVersion: 1,
    });
    const currentLocalEmpty = buildReviewConfirmSnapshotPayload({
      cloudAnnotations: [{ ...cloud, formId: 'FORM-212', taskId: 'task-212' }],
      dimensionDocument: {
        schemaVersion: 2 as const,
        documentId: 'dimension-document:local:project=AMS|db=__all__',
        records: [],
      },
      dimensionDocumentVersion: 0,
    });
    const currentUnbound = buildReviewConfirmSnapshotPayload({
      cloudAnnotations: [{ ...cloud, formId: 'FORM-212', taskId: 'task-212' }],
    });

    expect(hasUnsavedReviewEvidenceChanges(currentLocalEmpty, baseline)).toBe(false);
    expect(hasUnsavedReviewEvidenceChanges(currentUnbound, baseline)).toBe(false);
    expect(hasReviewConfirmPayloadData(buildUnsavedReviewConfirmPayload(currentLocalEmpty, baseline))).toBe(false);
    expect(hasReviewEvidenceData(buildUnsavedReviewEvidencePayload(currentLocalEmpty, baseline))).toBe(false);
  });
});
