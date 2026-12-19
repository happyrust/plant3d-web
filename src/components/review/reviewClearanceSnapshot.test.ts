import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  captureReviewClearanceSnapshot,
  hasReviewClearanceResults,
  prepareReviewClearanceRestore,
  ReviewClearanceConflictError,
  reviewClearanceSnapshotKey,
  saveReviewClearanceConflictBackup,
  type ReviewClearanceResolution,
  type ReviewClearanceSnapshot,
  type ReviewClearanceStores,
} from './reviewClearanceSnapshot';

import type { ReviewModelContext } from './reviewModelContext';

import { createClearanceService } from '@/clearance/services/clearanceService';
import { useClearanceStore } from '@/clearance/stores/useClearanceStore';
import { elboToCurvedWallResponse } from '@/clearance/testing/surfaceClearanceFixtures';
import { usePipeDistanceStore } from '@/composables/usePipeDistanceStore';
import { useReviewStore } from '@/composables/useReviewStore';
import { createSpatialComputeStore } from '@/composables/useSpatialCompute';

vi.mock('@/composables/useUserStore', () => ({
  useUserStore: () => ({
    currentUser: { value: { id: 'reviewer-214', role: 'jd' } },
  }),
}));

vi.mock('@/api/reviewApi', () => ({
  reviewTaskGetById: vi.fn(async () => ({ success: false })),
  reviewTaskGetHistory: vi.fn(async () => ({ success: true, records: [] })),
  reviewRecordCreate: vi.fn(),
  reviewRecordsGet: vi.fn(async () => ({ success: true, records: [] })),
  reviewRecordsClear: vi.fn(),
}));

vi.mock('@/composables/useViewerContext', () => ({
  useViewerContext: () => ({
    viewerRef: { value: null },
  }),
}));

vi.mock('@/composables/useSelectionStore', async () => {
  const { ref } = await import('vue');
  return {
    useSelectionStore: () => ({ selectedRefno: ref<string | null>(null) }),
  };
});

function makeModelContext(overrides: Partial<ReviewModelContext> = {}): ReviewModelContext {
  return {
    schemaVersion: 1,
    project: 'AvevaMarineSample',
    dbnum: 7997,
    taskId: 'task-214',
    formId: 'FORM-214',
    node: 'jd',
    comparison: null,
    ...overrides,
  };
}

function branNearestResponse(groups = ['WALL', 'SCTN']) {
  const nearestByGroup: Record<string, unknown[]> = {};
  const nounCounts: Record<string, number> = {};
  for (const group of groups) {
    nearestByGroup[group] = [
      {
        refno: `${group === 'WALL' ? '17496_105912' : '17496_105999'}`,
        noun: group,
        distance_mm: group === 'WALL' ? 0 : 125.5,
        intersects: group === 'WALL',
        annotation: {
          label_mm: group === 'WALL' ? 0 : 125.5,
          start_point: { x: 1000, y: 2000, z: 3000 },
          end_point: { x: 1000, y: 2125.5, z: 3000 },
        },
      },
    ];
    nounCounts[group] = 1;
  }
  return new Response(JSON.stringify({
    success: true,
    source_refno: '24381_145018',
    excluded_self_members: 2,
    warnings: [],
    noun_counts: nounCounts,
    nearest_by_group: nearestByGroup,
  }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function stripNullFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripNullFields);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry !== null && entry !== undefined)
      .map(([key, entry]) => [key, stripNullFields(entry)]),
  );
}

describe('saveReviewClearanceConflictBackup (#234)', () => {
  const snapshot: ReviewClearanceSnapshot = {
    schemaVersion: 1,
    modelContext: makeModelContext(),
    coordinateSpaces: { component: 'design-world-m', pipe: 'e3d-world-mm', bran: 'e3d-world-mm' },
    component: { records: [{ id: 'clearance:a:b' }] },
    pipe: { results: [] },
    bran: { branGroups: [] },
  };
  const messageOf = (run: () => void): string => {
    try {
      run();
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    return '';
  };

  it('把整份本机快照连同保存时间写进浏览器本机存储', () => {
    const setItem = vi.fn();
    saveReviewClearanceConflictBackup(() => ({ setItem }), 'scope-key', snapshot, () => new Date('2026-12-01T12:00:00.000Z'));

    expect(setItem).toHaveBeenCalledTimes(1);
    const [key, value] = setItem.mock.calls[0] as [string, string];
    expect(key).toBe('plant3d-review-clearance-conflict-backup-v1:scope-key');
    expect(JSON.parse(value)).toEqual({ schemaVersion: 1, snapshot, savedAt: '2026-12-01T12:00:00.000Z' });
  });

  it.each([
    ['Chrome / Safari', 'QuotaExceededError'],
    ['Firefox', 'NS_ERROR_DOM_QUOTA_REACHED'],
  ])('本机存储空间不足（%s）时用中文说明原因，不带浏览器的报错原文和存储键', (_browser, name) => {
    const raw = new DOMException('Failed to execute \'setItem\' on \'Storage\': Setting the value of \'plant3d-review-clearance-conflict-backup-v1:scope-key\' exceeded the quota.', name);
    const message = messageOf(() => saveReviewClearanceConflictBackup(() => ({ setItem: () => { throw raw; } }), 'scope-key', snapshot));

    expect(message).toContain('本机存储空间不足');
    expect(message).toContain('保留本机结果');
    expect(message).not.toMatch(/Failed to execute|scope-key|plant3d-review-clearance/);
  });

  it('本机存储不可用时说明备份没有成功，不说成空间不足', () => {
    const message = messageOf(() => saveReviewClearanceConflictBackup(
      () => { throw new DOMException('The operation is insecure.', 'SecurityError'); },
      'scope-key',
      snapshot,
    ));

    expect(message).toContain('本机存储不可用');
    expect(message).not.toContain('空间不足');
    expect(message).not.toMatch(/insecure|scope-key/);
  });
});

describe('reviewClearanceSnapshot (#214)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useClearanceStore().detachPersistence();
    useClearanceStore().clearRecords();
  });

  it('未精算 BRAN 净距经本机恢复与云端回放后再抓快照，两份快照判为相同 (#214)', async () => {
    const storageMap = new Map<string, string>();
    const storage: Pick<Storage, 'getItem' | 'setItem'> = {
      getItem: (key) => storageMap.get(key) ?? null,
      setItem: (key, value) => {
        storageMap.set(key, value);
      },
    };
    const branStore = createSpatialComputeStore();
    const componentStore = useClearanceStore();
    const pipeStore = usePipeDistanceStore();
    const stores: ReviewClearanceStores = {
      component: componentStore,
      pipe: pipeStore,
      bran: branStore,
    };
    const context = makeModelContext();

    try {
      branStore.bindPersistence('scope-214', storage);
      vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => branNearestResponse(['WALL', 'SCTN'])));
      branStore.scenarios.branNearestClearance.suppoRefno = '24381_145018';
      await branStore.submitScenario('branNearestClearance');

      // 刚算完：未精算候选在 candidateProvenance 中缺省，drawnCandidateKeys 有 2 条
      expect(Object.keys(branStore.scenarios.branNearestClearance.candidateProvenance)).toEqual([]);
      expect(branStore.scenarios.branNearestClearance.drawnCandidateKeys).toHaveLength(2);
      const savedCloud = captureReviewClearanceSnapshot(context, stores);

      // 1. 模拟本机重新打开（切 scope 再切回，触发 persistence.restore：补齐缺省来源、标 stale、清空 drawnCandidateKeys）
      branStore.bindPersistence('scope-other', storage);
      expect(branStore.scenarios.branNearestClearance.branGroups).toEqual([]);
      branStore.bindPersistence('scope-214', storage);
      expect(Object.keys(branStore.scenarios.branNearestClearance.candidateProvenance)).toHaveLength(2);
      expect(branStore.scenarios.branNearestClearance.drawnCandidateKeys).toEqual([]);

      const afterLocalRestore = captureReviewClearanceSnapshot(context, stores);
      expect(reviewClearanceSnapshotKey(afterLocalRestore)).toBe(reviewClearanceSnapshotKey(savedCloud));

      // 2. 模拟全新浏览器会话先走云端回放，再触发二次比较：同样判为相同
      const applyCloud = prepareReviewClearanceRestore(savedCloud, context, stores);
      applyCloud();
      const afterCloudRestore = captureReviewClearanceSnapshot(
        makeModelContext({ node: 'sh' }),
        stores,
      );
      expect(reviewClearanceSnapshotKey(afterCloudRestore)).toBe(reviewClearanceSnapshotKey(savedCloud));

      // 3. 候选不变、仅将其中一条来源从缺省升级为 exact-surface 精算：两份快照必须判为不同
      const refinedKey = 'WALL:17496_105912';
      branStore.scenarios.branNearestClearance.candidateProvenance[refinedKey] = {
        method: 'surface-to-surface',
        accuracyClass: 'exact-surface',
        status: 'current',
        modelVersion: { sourceSesno: 10, targetSesno: 12 },
      };
      const afterRefine = captureReviewClearanceSnapshot(context, stores);
      expect(reviewClearanceSnapshotKey(afterRefine)).not.toBe(reviewClearanceSnapshotKey(savedCloud));

      // 4. 真正改成只查墙并重算：两份快照必须判为不同
      vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => branNearestResponse(['WALL'])));
      branStore.scenarios.branNearestClearance.structureCategory = 'wall';
      await branStore.submitScenario('branNearestClearance');
      const afterWallRecalc = captureReviewClearanceSnapshot(context, stores);
      expect(reviewClearanceSnapshotKey(afterWallRecalc)).not.toBe(reviewClearanceSnapshotKey(savedCloud));
    } finally {
      branStore.dispose();
    }
  });

  it('已精算 BRAN 的毫米端点、见证和单侧版本经校审去空键回放不漂移', async () => {
    const bran = createSpatialComputeStore();
    const stores = { component: useClearanceStore(), pipe: usePipeDistanceStore(), bran };
    const context = makeModelContext();
    const at = { x: 1425, y: -2625, z: 4150 };
    const response = {
      success: true, unit: 'mm', method: 'surface_to_surface', accuracy_class: 'exact-surface', error_bound_mm: 0.5,
      source: { refno: '24381/145018' }, target: { refno: '17496/105912' },
      warnings: ['按包围盒重叠中心定位'], model: { source_sesno: 16, target_sesno: null },
      result: { distance_mm: 0, intersects: true, witness: 'aabb-overlap-center',
        source_leaf_refno: '24381/145019', target_leaf_refno: '17496/777', source_point: at, target_point: at },
    };
    try {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(branNearestResponse(['WALL'])).mockResolvedValueOnce(Response.json(response)));
      await bran.submitScenario();
      await bran.refineBranCandidate('WALL:17496_105912');
      expect(bran.currentScenarioState.value.error).toBe('');
      const saved = captureReviewClearanceSnapshot(context, stores);
      expect(saved.coordinateSpaces.bran).toBe('e3d-world-mm');
      const cloud = stripNullFields(saved) as ReviewClearanceSnapshot;
      prepareReviewClearanceRestore(cloud, context, stores)();
      const item = bran.currentScenarioState.value.annotationCandidates[0]!;
      expect(item.candidate.annotation).toEqual({ start_point: at, end_point: at, label_mm: 0 });
      expect(item.provenance).toMatchObject({
        modelVersion: { sourceSesno: 16, targetSesno: null }, witness: 'aabb-overlap-center',
        sourceLeafRefno: '24381_145019', targetLeafRefno: '17496_777', errorBoundM: 0.0005,
        warnings: response.warnings, status: 'stale',
      });
      expect(reviewClearanceSnapshotKey(captureReviewClearanceSnapshot(context, stores))).toBe(reviewClearanceSnapshotKey(saved));
    } finally {
      bran.dispose();
    }
  });

  it('构件/管道周边净距经云端去空键与回放标 stale、切换选中后仍判为相同 (#214)', async () => {
    const componentStore = useClearanceStore();
    const pipeStore = usePipeDistanceStore();
    const branStore = createSpatialComputeStore();
    const stores: ReviewClearanceStores = {
      component: componentStore,
      pipe: pipeStore,
      bran: branStore,
    };
    const context = makeModelContext();

    try {
      const service = createClearanceService({
        fetchSurfaceClearance: vi.fn(async () => elboToCurvedWallResponse()),
        now: () => new Date('2026-11-30T03:00:00.000Z'),
      });
      const record = await componentStore.compute(
        { sourceRefno: '24384_22582', targetRefno: '17496_105912' },
        { service },
      );
      expect(record).not.toBeNull();

      const captured = captureReviewClearanceSnapshot(context, stores);
      // 模拟老后端 SurrealDB 对象存储抹掉所有 null 键（pipeRow/derivedDimensionId/sourceAnnotation/minDistance/activeIndex）
      const cloudWithoutNulls = stripNullFields(captured) as ReviewClearanceSnapshot;
      expect(reviewClearanceSnapshotKey(cloudWithoutNulls)).toBe(reviewClearanceSnapshotKey(captured));

      // 经回放标 stale 且用户清空 3D 选中（activeId = null）后仍与云端相同
      const apply = prepareReviewClearanceRestore(cloudWithoutNulls, context, stores);
      apply();
      componentStore.setActive(null);
      const afterRestore = captureReviewClearanceSnapshot(context, stores);
      expect(reviewClearanceSnapshotKey(afterRestore)).toBe(reviewClearanceSnapshotKey(cloudWithoutNulls));

      // 在不同时间点对同一几何重新检测周边净距（computedAt / activeId 均变化，距离和来源不变）：仍判为相同（对应 D10 实测 27 处差异）
      const laterService = createClearanceService({
        fetchSurfaceClearance: vi.fn(async () => elboToCurvedWallResponse()),
        now: () => new Date('2026-11-30T04:59:44.072Z'),
      });
      await componentStore.compute(
        { sourceRefno: '24384_22582', targetRefno: '17496_105912' },
        { service: laterService },
      );
      const afterRecomputeLater = captureReviewClearanceSnapshot(context, stores);
      expect(reviewClearanceSnapshotKey(afterRecomputeLater)).toBe(reviewClearanceSnapshotKey(cloudWithoutNulls));
    } finally {
      branStore.dispose();
    }
  });

  it('真实冲突下「备份本机并恢复云端」后比较卡消失，再点「撤销本次云端恢复」完整恢复本机结果 (#214)', async () => {
    const branStore = createSpatialComputeStore();
    const componentStore = useClearanceStore();
    const pipeStore = usePipeDistanceStore();
    const stores: ReviewClearanceStores = {
      component: componentStore,
      pipe: pipeStore,
      bran: branStore,
    };
    const review = useReviewStore();
    const context = makeModelContext({ taskId: 'task-214-undo', formId: 'FORM-214-UNDO' });

    await review.setCurrentTask({
      id: 'task-214-undo',
      formId: 'FORM-214-UNDO',
      title: 'BRAN 净距冲突撤销测试',
      description: '',
      modelName: 'AMS',
      status: 'in_review',
      priority: 'medium',
      requesterId: 'SJ',
      requesterName: 'SJ',
      checkerId: 'JH',
      checkerName: 'JH',
      reviewerId: 'JH',
      reviewerName: 'JH',
      approverId: 'SH',
      approverName: 'SH',
      components: [],
      createdAt: 1,
      updatedAt: 1,
      currentNode: 'jd',
    });

    const offContext = review.bindModelContextProvider(() => context);
    const offClearance = review.bindClearanceSnapshotProvider({
      capture: (ctx) => captureReviewClearanceSnapshot(ctx, stores),
      prepare: (snapshot, ctx, resolution?: ReviewClearanceResolution) => {
        const applyCloud = prepareReviewClearanceRestore(snapshot, ctx, stores);
        const local = captureReviewClearanceSnapshot(snapshot.modelContext, stores);
        if (
          (hasReviewClearanceResults(local) || resolution)
          && reviewClearanceSnapshotKey(local) !== reviewClearanceSnapshotKey(snapshot)
        ) {
          if (
            !resolution
            || resolution.localKey !== reviewClearanceSnapshotKey(local)
            || resolution.cloudKey !== reviewClearanceSnapshotKey(snapshot)
          ) {
            throw new ReviewClearanceConflictError(local, snapshot, ctx);
          }
          if (resolution.action === 'keep-local') return () => {};
          return applyCloud;
        }
        return applyCloud;
      },
    });

    try {
      // 构造云端（WALL + SCTN，2 条）和本机（仅 WALL，1 条）两份真实不同的 BRAN 快照
      vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => branNearestResponse(['WALL', 'SCTN'])));
      branStore.scenarios.branNearestClearance.suppoRefno = '24381_145018';
      await branStore.submitScenario('branNearestClearance');
      const cloud = captureReviewClearanceSnapshot(context, stores);

      vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => branNearestResponse(['WALL'])));
      branStore.scenarios.branNearestClearance.structureCategory = 'wall';
      await branStore.submitScenario('branNearestClearance');
      expect(branStore.scenarios.branNearestClearance.branGroups).toHaveLength(1);

      // 1. 回放触发冲突比较卡
      expect(() => review.prepareBoundClearanceRestore(cloud, context)).toThrow(ReviewClearanceConflictError);
      expect(review.clearanceSnapshotConflict.value).not.toBeNull();

      // 2. 点「备份本机并恢复云端」：比较卡消失、云端 2 类结果生效、保留撤销备份
      expect(review.resolveClearanceSnapshotConflict('use-cloud')).toBe(true);
      const applyUseCloud = review.prepareBoundClearanceRestore(cloud, context);
      applyUseCloud();
      expect(review.clearanceSnapshotConflict.value).toBeNull();
      expect(review.clearanceSnapshotBackup.value).not.toBeNull();
      expect(branStore.scenarios.branNearestClearance.branGroups).toHaveLength(2);

      // 3. 再次触发回放不应误报冲突
      expect(() => review.prepareBoundClearanceRestore(cloud, context)).not.toThrow();
      expect(review.clearanceSnapshotConflict.value).toBeNull();

      // 4. 点「撤销本次云端恢复」：不再误报「恢复云端后本机结果又有修改」，成功回到仅 WALL 的 1 类本机结果
      expect(review.restoreClearanceSnapshotBackup()).toBe(true);
      expect(review.clearanceSnapshotBackup.value).toBeNull();
      expect(review.clearanceSnapshotConflict.value).toBeNull();
      expect(review.clearanceSnapshotKeptLocal.value).not.toBeNull();
      expect(branStore.scenarios.branNearestClearance.branGroups).toHaveLength(1);
      expect(branStore.scenarios.branNearestClearance.structureCategory).toBe('wall');

      // 5. 保留本机后保存确认记录：kept-local 提示卡应随之清空，不再残留「保存后才会更新云端」
      const { reviewRecordCreate } = await import('@/api/reviewApi');
      const localAfterUndo = captureReviewClearanceSnapshot(context, stores);
      vi.mocked(reviewRecordCreate).mockImplementationOnce(async (payload) => ({
        success: true,
        record: {
          ...payload,
          id: 'record-214-saved',
          taskId: context.taskId,
          formId: context.formId,
          recordRevision: 'rev-214-saved',
          currentNode: 'jd',
          operatorId: 'reviewer-214',
          confirmedAt: Date.now(),
          modelContext: context,
          clearanceSnapshot: localAfterUndo,
        },
      }) as never);
      await review.addConfirmedRecord({
        type: 'batch',
        annotations: [],
        cloudAnnotations: [],
        rectAnnotations: [],
        obbAnnotations: [],
        measurements: [],
        note: '',
      });
      expect(review.clearanceSnapshotKeptLocal.value).toBeNull();
      expect(review.clearanceSnapshotConflict.value).toBeNull();
    } finally {
      offClearance();
      offContext();
      branStore.dispose();
    }
  });
});
