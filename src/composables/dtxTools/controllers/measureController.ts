/**
 * 测量控制器：点–面、对象–对象、管–管、管–结构四种测量的状态、候选、提交与状态文字。
 * 自有状态（候选 / busy / status）留在这里；跨控制器的走 ctx；还留在 useDtxTools 闭包里的拾取 / 拖框收尾经 hooks 进来。
 * 从 useDtxTools.ts 搬出（docs/plans/2026-10-26-usedtxtools-split-plan.md 第 3 步），实现未改；唯一新增的是
 * handlePointerUp：原 onCanvasPointerUp 里四条测量模式分支原样搬进来，由分发器先问它。
 */
import { computed, ref } from 'vue';

import { Vector3 } from 'three';

import { nowId, parseRefnoFromDtxObjectId, vec3ToTuple } from '../geometry';
import { isTubePickFilter } from '../pickCandidates';
import { type ObjectMeasureCandidate, PIPE_STRUCTURE_BACKEND_MAX_CANDIDATES, PIPE_STRUCTURE_DEFAULT_NOUNS, PIPE_STRUCTURE_FRONTEND_TOP_CANDIDATES, PIPE_STRUCTURE_TARGET_GROUPS, type PipeMeasureResult, type PipeToPipeBranCandidate, type PipeWallDistanceCandidate, buildObjectMeasurePairKey, computeApproxNearestBetweenObjects, fromSeed, normalizeRefnoKey, parseDbnumFromRefno, resolveLoadedVisibleObjectCandidateByRefno } from '../pipeMeasureMath';

import type { DtxToolsContext } from '../context';
import type { MeasurementPoint } from '@/composables/useToolStore';
import type { DTXLayer } from '@/utils/three/dtx';

import { genModelV1SpatialCenterline, genModelV1SpatialNearestClearance } from '@/api/genModelV1Api';
import { commitBranParallelSpacing } from '@/clearance/adapters/branSpacingRecords';
import { parseServerWarning } from '@/clearance/services/clearanceService';
import { DEFAULT_PARALLEL_ANGLE_TOLERANCE_DEG, PIPE_JOINT_TOLERANCE_MM, buildStraightRuns, findParallelRunPairs } from '@/composables/branParallelSpacing';
import { findOwnerBranRefnoAcrossAllDbnos, resolveDtxObjectIdsByRefno } from '@/composables/useDbnoInstancesDtxLoader';
import { commitDtxObjectToObjectClearance, commitDtxPointToObjectMeasurement } from '@/measurement/adapters/dtxDistanceRecords';
import { modelOperationError } from '@/utils/modelOperationError';
import { formatLengthMeters } from '@/utils/unitFormat';

export type MeasureControllerHooks = {
  pickSurfacePoint: (canvas: HTMLCanvasElement, e: PointerEvent) => { entityId: string; worldPos: Vector3; objectId: string } | null;
  clearPendingCloudAnchor: () => void;
  hideMarquee: () => void;
};

export function createMeasureController(ctx: DtxToolsContext, hooks: MeasureControllerHooks) {
  const pointToObjectStart = ref<MeasurementPoint | null>(null);
  const objectToObjectSourceCandidate = ref<ObjectMeasureCandidate | null>(null);
  const objectToObjectTargetCandidate = ref<ObjectMeasureCandidate | null>(null);
  const objectToObjectBusy = ref(false);
  const objectToObjectStatus = ref('');
  const lastAppliedObjectMeasurePairKey = ref<string | null>(null);
  const pipeMeasureBusy = ref(false);
  const pipeMeasureStatus = ref<string>('');
  const pipeToPipeSourceCandidate = ref<PipeToPipeBranCandidate | null>(null);
  let pipeMeasureRequestSeq = 0;

  function setPipeMeasureStatus(message: string): void {
    pipeMeasureStatus.value = message;
  }

  function setObjectMeasureStatus(message: string): void {
    objectToObjectStatus.value = message;
  }

  function clearPipeToPipeCandidate(options?: { clearStatus?: boolean }): void {
    pipeToPipeSourceCandidate.value = null;
    if (options?.clearStatus) {
      pipeMeasureStatus.value = '';
    }
  }

  function pipeToPipeSourceStatus(candidate: PipeToPipeBranCandidate): string {
    const picked = candidate.pickedRefno !== candidate.branRefno ? `（点选 ${candidate.pickedRefno}）` : '';
    return `已选管道 ${candidate.branRefno}${picked}，请选择另一根管道`;
  }

  function applyPipeToPipeSourceCandidate(candidate: PipeToPipeBranCandidate): void {
    pipeToPipeSourceCandidate.value = candidate;
    setPipeMeasureStatus(pipeToPipeSourceStatus(candidate));
  }

  function clearObjectMeasureCandidates(options?: { clearStatus?: boolean; clearLastPairKey?: boolean }): void {
    objectToObjectSourceCandidate.value = null;
    objectToObjectTargetCandidate.value = null;
    objectToObjectBusy.value = false;
    if (options?.clearStatus) {
      objectToObjectStatus.value = '';
    }
    if (options?.clearLastPairKey) {
      lastAppliedObjectMeasurePairKey.value = null;
    }
  }

  function applyObjectMeasureSourceCandidate(candidate: ObjectMeasureCandidate | null): void {
    objectToObjectSourceCandidate.value = candidate;
    objectToObjectTargetCandidate.value = null;
    if (!candidate) return;
    setObjectMeasureStatus('请选择第二个构件。');
  }

  function createObjectMeasureCandidateFromHit(hit: {
    entityId: string
    worldPos: Vector3
    objectId: string
  }): ObjectMeasureCandidate | null {
    const refno = normalizeRefnoKey(hit.entityId || parseRefnoFromDtxObjectId(hit.objectId) || '');
    if (!refno || !hit.objectId) return null;
    return {
      refno,
      objectId: hit.objectId,
      entityId: hit.entityId || refno,
      hitPoint: vec3ToTuple(hit.worldPos),
    };
  }

  function commitObjectToObjectMeasurement(
    source: ObjectMeasureCandidate,
    target: ObjectMeasureCandidate,
  ): boolean {
    if (!ctx.clearanceStore.canMeasure()) {
      setObjectMeasureStatus('请退出版本对比后测量');
      return false;
    }
    const layer = ctx.dtxLayerRef.value;
    if (!layer) {
      setObjectMeasureStatus('模型图层未就绪');
      return false;
    }
    if (source.objectId === target.objectId || source.refno === target.refno) {
      objectToObjectTargetCandidate.value = null;
      setObjectMeasureStatus('请选择另一个构件');
      return false;
    }

    objectToObjectBusy.value = true;
    setObjectMeasureStatus('正在估算最近距离…');

    try {
      const approx = computeApproxNearestBetweenObjects(layer, {
        sourceObjectId: source.objectId,
        targetObjectId: target.objectId,
        sourceHitPoint: source.hitPoint ?? null,
        targetHitPoint: target.hitPoint ?? null,
      });
      if (!approx) {
        objectToObjectTargetCandidate.value = null;
        setObjectMeasureStatus('无法计算最近点');
        return false;
      }

      // #58：构件最近点归 ClearanceStore（sampled-object / approximate-sampled，
      // 种子点采样的估算，永不标精确或外表面净距）；端点/距离换算成 design-world 米。
      // 无效输入 → TypeError（类型化失败），不落半成品记录，状态如实报失败。
      try {
        commitDtxObjectToObjectClearance({
          sourceRefno: source.refno,
          targetRefno: target.refno,
          sourcePointScene: approx.sourcePoint,
          targetPointScene: approx.targetPoint,
          dtxLayerRef: ctx.dtxLayerRef,
          sourceAnnotation: ctx.store.activeAnnotationContext.value,
          computedAt: new Date(),
          upsertRecord: ctx.clearanceStore.upsertRecord,
        });
      } catch (error) {
        objectToObjectTargetCandidate.value = null;
        setObjectMeasureStatus(
          `构件最近点记录失败：${modelOperationError(error, '请重新选择构件')}`,
        );
        return false;
      }
      lastAppliedObjectMeasurePairKey.value = buildObjectMeasurePairKey(source.refno, target.refno);
      // 保留结果对应的两个编号，下一次点选直接开始新的一组。
      objectToObjectSourceCandidate.value = source;
      objectToObjectTargetCandidate.value = target;
      setObjectMeasureStatus(
        `估算距离 ${formatLengthMeters(approx.distance, ctx.unitSettings.displayUnit.value, ctx.unitSettings.precision.value)}`,
      );
      ctx.requestRender?.();
      return true;
    } finally {
      objectToObjectBusy.value = false;
    }
  }

  function handleTreeObjectMeasureSelection(selectedRefnos: string[]): void {
    if (ctx.store.toolMode.value !== 'measure_object_to_object') return;

    const normalized = selectedRefnos
      .map((refno) => normalizeRefnoKey(refno))
      .filter(Boolean);
    if (normalized.length === 0) {
      clearObjectMeasureCandidates({ clearStatus: true });
      return;
    }
    if (normalized.length > 2) {
      clearObjectMeasureCandidates();
      setObjectMeasureStatus('该模式仅支持两个构件');
      return;
    }

    const layer = ctx.dtxLayerRef.value;
    if (!layer) {
      clearObjectMeasureCandidates();
      setObjectMeasureStatus('模型图层未就绪');
      return;
    }

    const resolvedCandidates = normalized.map((refno) => resolveLoadedVisibleObjectCandidateByRefno(layer, refno));
    if (normalized.length === 1) {
      const only = resolvedCandidates[0];
      if (!only) {
        clearObjectMeasureCandidates();
        setObjectMeasureStatus('请先显示该构件后再测量');
        return;
      }
      applyObjectMeasureSourceCandidate(only);
      return;
    }

    const [sourceCandidate, targetCandidate] = resolvedCandidates;
    if (!sourceCandidate || !targetCandidate) {
      clearObjectMeasureCandidates();
      setObjectMeasureStatus('请先显示这两个构件后再测量');
      return;
    }

    const pairKey = buildObjectMeasurePairKey(sourceCandidate.refno, targetCandidate.refno);
    if (lastAppliedObjectMeasurePairKey.value === pairKey
      && objectToObjectSourceCandidate.value?.refno === sourceCandidate.refno
      && objectToObjectTargetCandidate.value?.refno === targetCandidate.refno) return;
    objectToObjectSourceCandidate.value = sourceCandidate;
    objectToObjectTargetCandidate.value = targetCandidate;

    void commitObjectToObjectMeasurement(sourceCandidate, targetCandidate);
  }

  /** 点到的构件 → 它所属的 BRAN（DTX 缓存的 owner；点到 BRAN 自己的隐式直管时就是它自己）。解不出回 null。 */
  function resolvePipeToPipeBranCandidate(hit: {
    entityId: string
    worldPos: Vector3
    objectId: string
  }): PipeToPipeBranCandidate | null {
    const pickedRefno = normalizeRefnoKey(hit.entityId || parseRefnoFromDtxObjectId(hit.objectId) || '');
    if (!pickedRefno || !hit.objectId) return null;
    const branRefno = findOwnerBranRefnoAcrossAllDbnos(pickedRefno);
    if (!branRefno) return null;
    return { branRefno: normalizeRefnoKey(branRefno), pickedRefno, objectId: hit.objectId };
  }

  function resolveTargetObjectPairs(layer: DTXLayer, candidates: PipeWallDistanceCandidate[]) {
    const pairs: { targetRefno: string; targetObjectId: string }[] = [];
    const seen = new Set<string>();
    for (const candidate of candidates) {
      const targetRefno = normalizeRefnoKey(candidate.refno);
      const dbnum = candidate.dbnum ?? parseDbnumFromRefno(targetRefno);
      // 老响应没有库号且元数据未就绪时，只识别本图层中明确带有该编号的对象。
      const ids = dbnum ? resolveDtxObjectIdsByRefno(dbnum, targetRefno)
        : layer.getAllObjectIds().filter(id => id === targetRefno || id.startsWith(`o:${targetRefno}:`));
      for (const id of ids) {
        if (!layer.hasObject(id) || seen.has(id)) continue;
        seen.add(id);
        pairs.push({ targetRefno, targetObjectId: id });
      }
    }
    return pairs;
  }

  function formatMillimetres(mm: number): string {
    return formatLengthMeters(mm / 1000, ctx.unitSettings.displayUnit.value, ctx.unitSettings.precision.value);
  }

  /**
   * 「管-管间距」的后半程（plan 2026-09-16 §3.3 ④，#63 改落 ClearanceStore）：两条 BRAN 的真实中心线
   * （`GET /api/v1/spatial/centerline`）→ 连续共线的段合成直段（ELBO / BEND 不算）→ 直段两两配平行对
   * （夹角 ≤ 0.5°、沿轴投影有重叠）→ 每对一条 `ClearanceRecord`（`parallel-centerline` / `exact-centerline`，
   * inputs 是直段首段 refno，BRAN refno 在 provenance operand），同一对 BRAN 再测整组替换。
   * 没有平行直段也要走一遍（把上一次同一对的记录清掉），只是状态栏直说。尺寸只经显式转换，不在这条路径建。
   */
  async function completePipeToPipeSpacing(
    source: PipeToPipeBranCandidate,
    target: PipeToPipeBranCandidate,
    requestSeq: number,
  ): Promise<boolean> {
    const current = ctx.clearanceStore.measurementGuard();
    const annotation = ctx.store.activeAnnotationContext.value;
    const isStale = () =>
      !current() || annotation !== ctx.store.activeAnnotationContext.value ||
      requestSeq !== pipeMeasureRequestSeq || ctx.store.toolMode.value !== 'measure_pipe_to_pipe';
    const pair = `${source.branRefno} ↔ ${target.branRefno}`;
    setPipeMeasureStatus(`正在读取中心线 ${pair}…`);
    const [sourceLine, targetLine] = await Promise.all([
      genModelV1SpatialCenterline(source.branRefno),
      genModelV1SpatialCenterline(target.branRefno),
    ]);
    if (isStale()) return false;
    if (!ctx.clearanceStore.acceptCenterlines({
      [source.branRefno]: sourceLine.source_version?.sesno ?? null,
      [target.branRefno]: targetLine.source_version?.sesno ?? null,
    })) {
      setPipeMeasureStatus('中心线版本过旧，请重新测量');
      return false;
    }
    const sourceRuns = buildStraightRuns(sourceLine, { maxJointGapMm: PIPE_JOINT_TOLERANCE_MM });
    const targetRuns = buildStraightRuns(targetLine, { maxJointGapMm: PIPE_JOINT_TOLERANCE_MM });
    const pairs = findParallelRunPairs(sourceRuns, targetRuns);
    clearPipeToPipeCandidate();

    const distanceText = pairs.length > 4
      ? `最小中心距 ${formatMillimetres(pairs.reduce((min, item) => Math.min(min, item.axisDistanceMm), Infinity))}`
      : `中心距 ${pairs.map(item => formatMillimetres(item.axisDistanceMm)).join(' / ')}`;
    const runsText = `${sourceRuns.length} / ${targetRuns.length} 条直段`;

    try {
      commitBranParallelSpacing({
        sourceBranRefno: source.branRefno,
        targetBranRefno: target.branRefno,
        pairs,
        sourceSesno: sourceLine.source_version?.sesno ?? null,
        targetSesno: targetLine.source_version?.sesno ?? null,
        warnings: [...(sourceLine.warnings ?? []), ...(targetLine.warnings ?? [])].map(parseServerWarning),
        sourceAnnotation: ctx.store.activeAnnotationContext.value,
        computedAt: new Date(),
        records: ctx.clearanceStore.records.value,
        upsertRecord: ctx.clearanceStore.upsertRecord,
        removeRecord: ctx.clearanceStore.removeRecord,
      });
    } catch (error) {
      if (isStale()) return false;
      setPipeMeasureStatus(`${pair} 中心距记录生成失败：${modelOperationError(error, '请重新选择构件')}`);
      return false;
    }

    setPipeMeasureStatus(pairs.length > 0
      ? `${pair}，${pairs.length} 对平行直段，${distanceText}`
      : `${pair} 无平行直段（${runsText}，容差 ${DEFAULT_PARALLEL_ANGLE_TOLERANCE_DEG}°），已清除这对管道的旧记录`);
    ctx.requestRender?.();
    return pairs.length > 0;
  }

  /**
   * 三维里点选管件算出的一条管-墙/柱估算净距（scene 世界坐标的最近点对）→ `ClearanceRecord`（#63）：
   * `sampled-object` / `approximate-sampled`，端点经全局矩阵逆换算成 design-world 米，
   * 与构件最近点（#58）走同一个适配器。尺寸只经显式转换，不在这条路径建；
   * 失败抛 TypeError（类型化失败），不落半成品记录。
   */
  function commitInteractiveClearance(params: {
    kindLabel: string
    sourceRefno: string
    targetRefno: string
    targetNoun: string
    sourcePoint: Vector3
    targetPoint: Vector3
  }): void {
    const distance = params.sourcePoint.distanceTo(params.targetPoint);
    const distanceText = formatLengthMeters(distance, ctx.unitSettings.displayUnit.value, ctx.unitSettings.precision.value);
    const pair = `${params.sourceRefno} ↔ ${params.targetRefno}${params.targetNoun ? `（${params.targetNoun}）` : ''}`;

    try {
      commitDtxObjectToObjectClearance({
        sourceRefno: params.sourceRefno,
        targetRefno: params.targetRefno,
        sourcePointScene: [params.sourcePoint.x, params.sourcePoint.y, params.sourcePoint.z],
        targetPointScene: [params.targetPoint.x, params.targetPoint.y, params.targetPoint.z],
        dtxLayerRef: ctx.dtxLayerRef,
        targetNoun: params.targetNoun,
        warnings: [{
          code: 'mesh_sampling',
          message: '按参考点和网格采样估算，仅供参考',
        }],
        sourceAnnotation: ctx.store.activeAnnotationContext.value,
        computedAt: new Date(),
        upsertRecord: ctx.clearanceStore.upsertRecord,
      });
    } catch (error) {
      setPipeMeasureStatus(`${params.kindLabel}：${pair} 净距记录生成失败：${modelOperationError(error, '请重新选择构件')}`);
      return;
    }

    setPipeMeasureStatus(
      `${pair}，估算净距 ${distanceText}（网格采样）`,
    );
    ctx.requestRender?.();
  }

  /**
   * 「管-管间距」：点两根管，各自解到所属 BRAN，量两条 BRAN 平行直段的中心距（plan 2026-09-16 §3.3 ④）。
   * 用户 2026-09-16 的口径：「两个排管的距离测量是指两条 BRAN 的直段之间，如果有平行的部分就可以标注它们的间距」——
   * 不再是两个网格采样出的最近点对。
   */
  async function runPipeToPipeMeasurement(canvas: HTMLCanvasElement, e: PointerEvent): Promise<void> {
    if (!ctx.clearanceStore.canMeasure()) {
      setPipeMeasureStatus('请退出版本对比后测量');
      return;
    }
    if (pipeMeasureBusy.value) {
      setPipeMeasureStatus('正在计算上一条间距，请稍候…');
      return;
    }

    const hit = hooks.pickSurfacePoint(canvas, e);
    if (!hit) {
      setPipeMeasureStatus('请选择管件或直管');
      return;
    }

    const requestSeq = ++pipeMeasureRequestSeq;
    pipeMeasureBusy.value = true;
    try {
      const candidate = resolvePipeToPipeBranCandidate(hit);
      if (!candidate) {
        const picked = normalizeRefnoKey(hit.entityId || parseRefnoFromDtxObjectId(hit.objectId) || '') || hit.objectId;
        setPipeMeasureStatus(`${picked} 不属于管道，请选择管件或直管`);
        return;
      }

      const source = pipeToPipeSourceCandidate.value;
      if (!source) {
        applyPipeToPipeSourceCandidate(candidate);
        return;
      }
      if (source.branRefno === candidate.branRefno) {
        setPipeMeasureStatus(`${candidate.pickedRefno} 也属于管道 ${source.branRefno}，请选择另一根管道`);
        return;
      }

      await completePipeToPipeSpacing(source, candidate, requestSeq);
    } catch (error) {
      if (requestSeq !== pipeMeasureRequestSeq || ctx.store.toolMode.value !== 'measure_pipe_to_pipe') return;
      setPipeMeasureStatus(`中心距计算失败：${modelOperationError(error, '无法读取中心线')}`);
    } finally {
      if (requestSeq === pipeMeasureRequestSeq) {
        pipeMeasureBusy.value = false;
      }
    }
  }

  async function runPipeToStructureMeasurement(canvas: HTMLCanvasElement, e: PointerEvent): Promise<void> {
    if (!ctx.clearanceStore.canMeasure()) {
      setPipeMeasureStatus('请退出版本对比后测量');
      return;
    }
    if (pipeMeasureBusy.value) {
      setPipeMeasureStatus('正在计算上一条净距，请稍候…');
      return;
    }

    const hit = hooks.pickSurfacePoint(canvas, e);
    if (!hit) {
      setPipeMeasureStatus('请选择管道');
      return;
    }

    const layer = ctx.dtxLayerRef.value;
    if (!layer) {
      setPipeMeasureStatus('模型图层未就绪');
      return;
    }

    const sourceRefno = normalizeRefnoKey(hit.entityId);
    const sourceObjectId = hit.objectId;
    if (!sourceObjectId) {
      setPipeMeasureStatus(`管道模型未加载：${sourceRefno}`);
      return;
    }

    const requestSeq = ++pipeMeasureRequestSeq;
    const current = ctx.clearanceStore.measurementGuard();
    const annotation = ctx.store.activeAnnotationContext.value;
    const isStale = () =>
      !current() || annotation !== ctx.store.activeAnnotationContext.value ||
      requestSeq !== pipeMeasureRequestSeq || ctx.store.toolMode.value !== 'measure_pipe_to_structure';
    pipeMeasureBusy.value = true;
    try {
      setPipeMeasureStatus('正在查询墙/柱候选…');
      // 候选来自 gen-model `/api/v1/spatial/nearest-clearance`：沿所属 BRAN 中心线按 wall/column 预置组找最近的墙 / 柱
      // （旧后端 `/api/space/wall-distance` 2026-09-20 随 legacy 退役）。拾中的是管件时先找它所属的 BRAN。
      const sourceBranRefno = findOwnerBranRefnoAcrossAllDbnos(sourceRefno) ?? sourceRefno;
      const response = await genModelV1SpatialNearestClearance({
        sourceRefno: sourceBranRefno,
        sourceMode: 'bran_centerline',
        targetGroups: [...PIPE_STRUCTURE_TARGET_GROUPS],
        groupBy: 'target_groups',
        maxPerGroup: PIPE_STRUCTURE_BACKEND_MAX_CANDIDATES,
        scope: 'all_loaded',
      });
      if (isStale()) return;
      // 失败走 HTTP 错误信封（`GenModelV1ApiError`，由外层 catch 报状态），200 里 success 恒为 true
      const candidates: PipeWallDistanceCandidate[] = (response.nearest_by_group ?? [])
        .flatMap((group) => group.candidates ?? [])
        .filter((candidate) => PIPE_STRUCTURE_DEFAULT_NOUNS.includes(String(candidate.noun || '').toUpperCase()))
        .sort((a, b) => a.distance_mm - b.distance_mm)
        .slice(0, PIPE_STRUCTURE_FRONTEND_TOP_CANDIDATES)
        .map((candidate) => ({ refno: candidate.refno, dbnum: candidate.dbnum, noun: candidate.noun, distance_mm: candidate.distance_mm }));
      if (candidates.length === 0) {
        setPipeMeasureStatus('未找到可用墙/柱候选');
        return;
      }

      const targetPairs = resolveTargetObjectPairs(layer, candidates);
      if (targetPairs.length === 0) {
        setPipeMeasureStatus('候选对象未加载到当前场景');
        return;
      }

      setPipeMeasureStatus('正在核对网格表面…');
      let best: PipeMeasureResult | null = null;
      for (const { targetObjectId, targetRefno } of targetPairs) {
        const sample = computeApproxNearestBetweenObjects(layer, {
          sourceObjectId, targetObjectId, sourceHitPoint: vec3ToTuple(hit.worldPos),
        });
        if (sample && Number.isFinite(sample.distance) && (!best || sample.distance < best.distance)) {
          best = fromSeed(sample, targetObjectId, targetRefno);
        }
      }
      if (!best) {
        setPipeMeasureStatus('最近点计算失败');
        return;
      }

      const bestTargetRefno = best.targetRefno;
      commitInteractiveClearance({
        kindLabel: '管-墙/柱净距',
        sourceRefno,
        targetRefno: bestTargetRefno,
        targetNoun: candidates.find((candidate) => normalizeRefnoKey(candidate.refno) === bestTargetRefno)?.noun ?? '',
        sourcePoint: best.sourcePoint,
        targetPoint: best.targetPoint,
      });
    } catch (error) {
      if (isStale()) return;
      setPipeMeasureStatus(`净距计算失败：${modelOperationError(error, '请重新选择管道')}`);
    } finally {
      if (requestSeq === pipeMeasureRequestSeq) {
        pipeMeasureBusy.value = false;
      }
    }
  }

  const statusText = computed(() => {
    const mode = ctx.store.toolMode.value;
    if (mode === 'none') return '未启用工具';
    if (!ctx.dtxViewerRef.value) return '三维查看器未初始化';
    if (!ctx.dtxLayerRef.value) return '模型图层未就绪';
    if (!ctx.selectionRef.value) return '拾取控制器未就绪';
    if (!ctx.ready.value) return '等待模型加载完成…';

    if (mode === 'measure_point_to_object') {
      return pointToObjectStart.value ? '选择目标构件，计算最近距离。' : '请选择起点。';
    }
    if (mode === 'measure_object_to_object') {
      if (objectToObjectBusy.value) {
        return objectToObjectStatus.value || '正在估算最近距离…';
      }
      if (objectToObjectStatus.value) {
        return objectToObjectStatus.value;
      }
      if (objectToObjectSourceCandidate.value) {
        return '请选择第二个构件。';
      }
      return '点选两个构件，或在模型树中双选。';
    }
    if (mode === 'measure_pipe_to_structure') {
      if (pipeMeasureBusy.value) {
        return pipeMeasureStatus.value || '正在估算净距…';
      }
      return pipeMeasureStatus.value
        || '选择管道，按网格采样估算到最近墙柱的净距。';
    }
    if (mode === 'measure_pipe_to_pipe') {
      if (pipeMeasureBusy.value) {
        return pipeMeasureStatus.value || '正在计算中心距…';
      }
      if (pipeMeasureStatus.value) {
        return pipeMeasureStatus.value;
      }
      return pipeToPipeSourceCandidate.value
        ? pipeToPipeSourceStatus(pipeToPipeSourceCandidate.value)
        : '选择第一根管道，测量平行直段的中心距。';
    }
    if (mode === 'pick_query_center') {
      return '单击模型指定查询中心';
    }
    if (mode === 'pick_refno') {
      const filter = ctx.store.pickRefnoFilter.value;
      const count = ctx.store.pickedRefnos.value.length;
      const filterText = filter.length > 0 ? ` (类型: ${filter.join(', ')})` : '';
      const total = ctx.pickCandidates.value.length;
      const cycleText = total > 1
        ? ` — 光标处 ${ctx.pickCandidateIndex.value + 1}/${total} 个重叠${isTubePickFilter(filter) ? '直段' : '构件'}，Tab 切换`
        : '';
      return isTubePickFilter(filter)
        ? `直段拾取：点击直管选择直段 [已选 ${count}]${cycleText} — Enter 确认 / ESC 取消`
        : `拾取模式${filterText}：点击选择构件 [已选 ${count}]${cycleText} — Enter 确认 / ESC 取消`;
    }
    if (mode === 'pick_refno_box') {
      const filter = ctx.store.pickRefnoFilter.value;
      const count = ctx.store.pickedRefnos.value.length;
      const filterText = filter.length > 0 ? ` (类型: ${filter.join(', ')})` : '';
      return isTubePickFilter(filter)
        ? `直段框选：拖拽矩形框选直管 [已选 ${count}] — 松开鼠标即确认 / ESC 取消`
        : `框选模式${filterText}：拖拽矩形框选构件 [已选 ${count}] — 松开鼠标即确认 / ESC 取消`;
    }
    if (mode === 'annotation_cloud') {
      const targetCount = ctx.store.cloudTargetRefnos.value.length;
      if (targetCount === 0) return '云线批注：请选择构件';
      return ctx.pendingCloudAnchor.value
        ? `云线批注：已选 ${targetCount} 个构件，拖动绘制云线`
        : `云线批注：已选 ${targetCount} 个构件，点选锚点`;
    }
    if (mode === 'annotation_rect') {
      return '点选构件添加矩形批注';
    }
    return '点击模型表面添加批注';
  });

  const objectToObjectUiState = computed(() => {
    return {
      sourceRefno: objectToObjectSourceCandidate.value?.refno ?? null,
      targetRefno: objectToObjectTargetCandidate.value?.refno ?? null,
      busy: objectToObjectBusy.value,
      canReset: !!objectToObjectSourceCandidate.value || !!objectToObjectTargetCandidate.value,
      statusText: statusText.value,
    };
  });

  function resetProgress() {
    pipeMeasureRequestSeq += 1;
    pointToObjectStart.value = null;
    clearObjectMeasureCandidates({ clearStatus: true, clearLastPairKey: true });
    clearPipeToPipeCandidate({ clearStatus: true });
    pipeMeasureBusy.value = false;
    pipeMeasureStatus.value = '';
  }

  function cancelMeasurementInteraction(): void {
    const mode = ctx.store.toolMode.value;
    if (mode === 'pick_query_center') {
      ctx.store.setToolMode('none');
      return;
    }
    if (mode === 'pick_refno' || mode === 'pick_refno_box') {
      ctx.store.cancelPickRefno();
      hooks.hideMarquee();
      return;
    }
    if (mode === 'measure_object_to_object') {
      clearObjectMeasureCandidates({ clearStatus: true, clearLastPairKey: true });
      return;
    }
    resetProgress();
    hooks.clearPendingCloudAnchor();
    hooks.hideMarquee();
  }

  /** 四种测量模式的单击收口（原在 onCanvasPointerUp 里）；返回是否由测量模式接下。 */
  function handlePointerUp(canvas: HTMLCanvasElement, e: PointerEvent, mode: string): boolean {
    if (mode === 'measure_pipe_to_structure') {
      void runPipeToStructureMeasurement(canvas, e);
      return true;
    }

    if (mode === 'measure_pipe_to_pipe') {
      void runPipeToPipeMeasurement(canvas, e);
      return true;
    }

    if (mode === 'measure_point_to_object') {
      const hit = hooks.pickSurfacePoint(canvas, e);
      if (!hit) return true;

      if (!pointToObjectStart.value) {
        pointToObjectStart.value = { entityId: hit.entityId, worldPos: vec3ToTuple(hit.worldPos) };
        return true;
      }

      const layer = ctx.dtxLayerRef.value;
      if (!layer) return true;
      const start = new Vector3(...pointToObjectStart.value.worldPos);
      const closest = layer.closestPointToObject(hit.objectId, start);
      if (!closest) return true;

      // #58：点到面仍是 Measurement，但端点补 designWorldPos、provenance 写全，
      // 经适配器走统一写入命令——流程里不再有裸 ctx.store.addMeasurement。
      commitDtxPointToObjectMeasurement({
        id: nowId('pto'),
        origin: pointToObjectStart.value,
        target: { entityId: hit.entityId, worldPos: vec3ToTuple(closest.point) },
        dtxLayerRef: ctx.dtxLayerRef,
        sourceAnnotation: ctx.store.activeAnnotationContext.value,
        createdAt: Date.now(),
        addMeasurement: (record) => ctx.store.addMeasurement(record),
      });
      pointToObjectStart.value = null;
      return true;
    }

    if (mode === 'measure_object_to_object') {
      const hit = hooks.pickSurfacePoint(canvas, e);
      if (!hit) {
        setObjectMeasureStatus('未拾取到有效构件');
        return true;
      }

      const candidate = createObjectMeasureCandidateFromHit(hit);
      if (!candidate) {
        setObjectMeasureStatus('未拾取到有效构件');
        return true;
      }

      if (!objectToObjectSourceCandidate.value || objectToObjectTargetCandidate.value) {
        applyObjectMeasureSourceCandidate(candidate);
        return true;
      }

      objectToObjectTargetCandidate.value = candidate;
      void commitObjectToObjectMeasurement(objectToObjectSourceCandidate.value, candidate);
      return true;
    }
    return false;
  }

  return {
    statusText,
    objectToObjectUiState,
    handleTreeObjectMeasureSelection,
    resetProgress,
    cancelMeasurementInteraction,
    handlePointerUp,
  };
}
