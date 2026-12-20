import { computed, ref, shallowRef, watch, onBeforeUnmount } from 'vue';

import { focusSupport, supportOverlay } from './supportOverlay';
import { describe, type DisplayRow } from './supportReadings';

import { genModelV1ElementAttributes } from '@/api/genModelV1Api';
import {
  refKey,
  validRef,
  queryFor,
  querySupport,
  type Operation,
  type ReviewResponse,
  type Feature,
} from '@/api/supportSpatial';
import { createClearanceRequestGate } from '@/clearance/services/clearanceRequestGate';
import { measurementSceneRevision } from '@/clearance/stores/measurementSceneState';
import { useSelectionStore } from '@/composables/useSelectionStore';
import { useSpatialCompute } from '@/composables/useSpatialCompute';
import { useSpatialQuery } from '@/composables/useSpatialQuery';
import { useViewerContext } from '@/composables/useViewerContext';

export function useSupportCalculation() {
  const viewer = useViewerContext(),
    selection = useSelectionStore(),
    scene = useSpatialQuery(),
    compute = useSpatialCompute();
  const op = ref<Operation>('support-position'),
    type = ref<'S1' | 'S2'>('S1'),
    source = ref(''),
    radius = ref('5000'),
    tolerance = ref('1'),
    targets = ref('');
  const result = shallowRef<ReviewResponse>(),
    selected = shallowRef<DisplayRow>(),
    busy = ref(false),
    error = ref(''),
    notice = ref(''),
    pending = ref(false);
  const show = ref(true),
    faded = ref(false),
    sourceLabel = ref('');
  const gate = createClearanceRequestGate();
  const versions = new Map<number, number>();
  const sourceInfo = shallowRef<{ dbnum: number; sesno: number; noun: string } | undefined>();

  const rows = computed(() => {
    const data = result.value;
    return data
      ? (pending.value ? data.candidates : data.results).map((v: Feature) => describe(v, data.source_refno))
      : [];
  });
  const counts = computed(() => [result.value?.results.length ?? 0, result.value?.candidates.length ?? 0]);
  let load: AbortController | undefined;
  let epoch = 0,
    clearOverlay: (() => void) | undefined,
    clearSelection: (() => void) | undefined;
  function restore() {
    ++epoch;
    load?.abort();
    load = undefined;
    clearOverlay?.();
    clearOverlay = undefined;
    clearSelection?.();
    clearSelection = undefined;
    if (faded.value) {
      scene.restoreScene();
      faded.value = false;
    }
    notice.value = '';
  }
  function clear() {
    gate.cancel();
    busy.value = false;
    restore();
    selected.value = undefined;
    result.value = undefined;
    error.value = '';
  }
  function readSelection() {
    const v = selection.selectedRefno.value;
    if (v) source.value = refKey(v);
    else {
      clear();
      error.value = '请先在模型树或三维视图选中对象。';
    }
  }
  function draw() {
    clearOverlay?.();
    clearOverlay = undefined;
    const v = viewer.viewerRef.value;
    if (selected.value && show.value && v)
      clearOverlay = supportOverlay(v, viewer.overlayContainerRef.value, selected.value);
  }
  async function focus(row: DisplayRow) {
    restore();
    selected.value = row;
    const v = viewer.viewerRef.value;
    if (!v) {
      notice.value = '三维视图未就绪，可先查看读数。';
      return;
    }
    const seq = epoch;
    const current = () => seq === epoch && viewer.viewerRef.value === v;
    try {
      notice.value = '正在加载关联构件…';
      const task = new AbortController();
      load = task;
      const batch = await compute.runWithPreservedResults(() => scene.ensureRefnosLoaded(row.refs, task.signal));
      if (!current()) return;
      const missing = batch.fail.filter((f) => !v.scene.getSubtreeAABB?.([f.refno]) && !v.scene.getAABB([f.refno]));
      notice.value = missing.length ? '部分构件未加载，仅按已有几何及测点定位。' : '';
    } catch {
      if (!current()) return;
      notice.value = '部分关联构件没有加载，按已知测点定位。';
    }
    try {
      clearSelection = focusSupport(v, row);
      draw();
    } catch {
      notice.value = '暂时无法定位，检查模型加载状态后重试。';
    }
  }
  function toggleFade() {
    if (!selected.value) return;
    if (faded.value) {
      scene.restoreScene();
      faded.value = false;
      return;
    }
    scene.isolateRefnos(selected.value.refs);
    faded.value = true;
  }
  function resetScene() {
    restore();
    selected.value = undefined;
  }
  function switchList(isReview: boolean) {
    resetScene();
    pending.value = isReview;
  }
  async function calculate() {
    clear();
    if (
      viewer.modelUnitCompareActive.value ||
      selection.selectedVersionPin?.value ||
      selection.selectedIsDeleted?.value
    ) {
      error.value = '请选择当前有效对象，并退出历史版本对比。';
      return;
    }
    try {
      const query = queryFor(op.value, source.value, type.value, radius.value, tolerance.value, targets.value);
      busy.value = true;
      const current = op.value;
      if (current === 'pcla-component' && sourceInfo.value && sourceInfo.value.noun !== 'PCLA') {
        throw Error('请选择 PCLA 管夹，不能使用支架或 BRAN 编号。');
      }
      const outcome = await gate.run('support', (signal) => querySupport(current, query, signal));
      if (outcome.status !== 'fresh') return;
      const data = outcome.value;
      busy.value = false;
      const returned = data.source_version;
      if (
        sourceInfo.value &&
        (sourceInfo.value.dbnum !== returned.dbnum || sourceInfo.value.sesno !== returned.sesno)
      ) {
        sourceInfo.value = undefined;
        throw Error('模型会话已变化，请取最新后重新计算。');
      }
      if (returned.databases.some((d) => (versions.get(d.dbnum) ?? 0) > d.sesno)) {
        throw Error('服务返回了较旧的模型会话，请取最新后重新计算。');
      }
      returned.databases.forEach((d) => versions.set(d.dbnum, d.sesno));
      result.value = data;
      pending.value = !data.results.length && !!data.candidates.length;
      show.value = true;
      if (rows.value[0]) await focus(rows.value[0]);
    } catch (e) {
      error.value = e instanceof Error ? e.message : '计算失败，请核对输入';
      busy.value = false;
    }
  }
  watch(show, draw);
  watch([op, type, source, radius, tolerance, targets], clear, { flush: 'sync' });
  watch(
    [viewer.viewerRef, viewer.modelUnitCompareActive, measurementSceneRevision],
    () => {
      versions.clear();
      sourceInfo.value = undefined;
      clear();
    },
    { flush: 'sync' },
  );
  watch(() => selection.selectedVersionPin?.value, clear, { flush: 'sync' });
  watch(selection.selectedRefno, (v) => {
    if (v) source.value = refKey(v);
    else {
      source.value = '';
      clear();
    }
  });
  watch(source, (v, _, onCleanup) => {
    sourceLabel.value = '';
    sourceInfo.value = undefined;
    const normalized = refKey(v);
    if (!validRef(normalized)) return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const a = await genModelV1ElementAttributes(normalized, { signal: ctrl.signal });
        if (ctrl.signal.aborted || refKey(a.refno || '') !== normalized) return;
        if (a.dbnum != null && a.sesno != null && a.noun)
          sourceInfo.value = { dbnum: a.dbnum, sesno: a.sesno, noun: a.noun };
        if (
          result.value &&
          a.dbnum != null &&
          a.sesno != null &&
          (result.value.source_version.dbnum !== a.dbnum || result.value.source_version.sesno !== a.sesno)
        ) {
          clear();
          error.value = '模型会话已变化，请取最新后重新计算。';
        }
        const name = a.attributes?.find((x) => x.name === 'NAME')?.value;
        sourceLabel.value = [a.noun, typeof name === 'string' ? name : ''].filter(Boolean).join(' · ');
      } catch {
        /* 查询响应仍会提供对象身份。 */
      }
    }, 220);
    onCleanup(() => {
      clearTimeout(timer);
      ctrl.abort();
    });
  });
  if (selection.selectedRefno.value) source.value = refKey(selection.selectedRefno.value);
  onBeforeUnmount(clear);
  return {
    op,
    positionType: type,
    source,
    sourceLabel,
    radius,
    tolerance,
    targets,
    result,
    selected,
    busy,
    error,
    notice,
    pending,
    show,
    faded,
    rows,
    counts,
    clear,
    resetScene,
    readSelection,
    focus,
    toggleFade,
    switchList,
    calculate,
  };
}
