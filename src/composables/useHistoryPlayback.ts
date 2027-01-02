import { computed, ref, shallowRef, watch } from 'vue';

import type { VersionScrubberState } from './useVersionScrubber';
import type { HistoryTree, HistoryTreeNode } from '@/model-source/ports';
import type { ModelVersionSource } from '@/model-source/ports';
import type { ScrubVersion } from '@/utils/versionScrub/tickLayout';
import type { VersionBrowseApi } from '@/viewer/versionBrowseBridge';

import { matchingSessions, type HistoryFilter } from '@/utils/versionScrub/historyFilter';
import { ConfirmReplay, ReplaySource, changesBetween, reportReplayMetrics, type ReplayFrame, type ReplayTarget } from '@/utils/versionScrub/replaySource';

export function useHistoryPlayback(deps: {
  source: ModelVersionSource;
  scrubber: VersionScrubberState;
  viewer: () => VersionBrowseApi | null;
  showCompare: (view: ReturnType<ReplaySource['compare']>) => void;
  closeCompare: () => void;
}) {
  const { scrubber } = deps;
  const active = ref(false);
  const playing = ref(false);
  const loading = ref(false);
  const comparing = ref(false);
  const speed = ref(1);
  const error = ref('');
  const confirmCount = ref(0);
  const progress = ref('');
  const displayed = shallowRef<ReplayFrame | null>(null);
  const preview = shallowRef<HistoryTree | null>(null);
  let previewRequest: AbortController | undefined;
  // A same-database scope switch retains the preceding scene until the
  // new one is ready. Only an initially empty viewer accepts a partial layer.
  let allowProgressive = false;
  function clearPreview() {
    previewRequest?.abort();
    previewRequest = undefined;
    preview.value = null;
  }
  const changes = shallowRef<ReturnType<typeof changesBetween> | null>(null);
  const filter = ref<HistoryFilter>({ kind: '', text: '' });
  const nested = shallowRef<ScrubVersion[] | null>(null);
  const versions = computed(() => nested.value ?? scrubber.versions.value);
  const matches = computed(() => matchingSessions(versions.value, filter.value));
  // The preceding database save can be absent from the filtered change
  // timeline. Insert that actual save temporarily so stepping remains ordered.
  const previousSave = ref<number | null>(null);
  const track = computed(() => {
    const rows = versions.value;
    const at = previousSave.value;
    if (at === null || rows.some(row => row.sesno === at)) return rows;
    return [...rows, { sesno: at, sessionTime: null, impactKind: null }].sort((a, b) => a.sesno - b.sesno);
  });
  const position = computed(() => track.value.findIndex(row => row.sesno === scrubber.cursor.value));
  const current = shallowRef<ReplayTarget | null>(null);
  const returning = ref(false);
  const inspecting = ref<number | null>(null);
  const focus = shallowRef<{ refno: string; parent: string | null; sesno: number } | null>(null);
  const stack = shallowRef<{
    target: ReplayTarget; noun: string; at: number; pins: { a: number | null; b: number | null };
    filter: HistoryFilter; versions: ScrubVersion[] | null; revision: string; speed: number;
    previousSave: number | null;
    camera?: () => void;
      }[]>([]);
  let navigation: AbortController | undefined;
  let restoreParent: (() => void) | undefined;
  const canReturn = computed(() => stack.value.length > 0);
  let source: ReplaySource | undefined;
  let viewer: VersionBrowseApi | null = null;
  let request: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let prediction: { at: number; controller: AbortController; done: Promise<ReplayFrame | null> } | undefined;
  let retry: (() => void) | undefined;
  let restore: (() => void) | undefined;
  let restoreCompare: (() => void) | undefined;
  let direction = 1;
  let lastShown = 0;
  let noun = '';

  function pause() {
    if (playing.value && loading.value && !comparing.value) {
      request?.abort();
      loading.value = false;
      if (displayed.value) scrubber.cursor.value = displayed.value.manifest.sesno;
    }
    playing.value = false;
    clearTimeout(timer);
    prediction?.controller.abort();
    prediction = undefined;
  }

  function schedule() {
    clearTimeout(timer);
    if (!playing.value || loading.value) return;
    if (position.value >= track.value.length - 1) return pause();
    const delay = Math.max(0, 1000 / speed.value - (performance.now() - lastShown));
    timer = setTimeout(() => { if (playing.value) move(position.value + 1, true); }, delay);
  }
  watch(speed, schedule);

  function predict() {
    const next = track.value[position.value + direction];
    if (!next || !source || !displayed.value || !active.value) return;
    const controller = new AbortController();
    const done = source.load(next.sesno, displayed.value, controller.signal, () => {}, true)
      .catch(() => { controller.abort(); return null; });
    prediction = { at: next.sesno, controller, done };
  }

  function update(done: number, count: number) {
    progress.value = `历史单元 ${done} / ${count}`;
  }

  function fail(cause: unknown, again: () => void) {
    loading.value = false;
    pause();
    request?.abort();
    retry = again;
    if (cause instanceof ConfirmReplay) confirmCount.value = cause.count;
    else error.value = cause instanceof Error ? cause.message : String(cause);
  }

  function begin() {
    clearTimeout(timer);
    request?.abort();
    request = new AbortController();
    error.value = '';
    confirmCount.value = 0;
    loading.value = true;
    progress.value = '正在读取历史清单…';
    retry = undefined;
    return request.signal;
  }

  async function seek(at: number, automatic = false) {
    if (!active.value || !source || !viewer || comparing.value) return;
    if (!automatic) {
      playing.value = false;
      clearTimeout(timer);
    }
    if (navigation) { navigation.abort(); navigation = undefined; returning.value = false; }
    const signal = begin();
    if (preview.value?.sesno !== at) clearPreview();
    if (allowProgressive && !displayed.value && !preview.value && !automatic && !stack.value.length) {
      const loader = source;
      const controller = new AbortController();
      previewRequest = controller;
      void loader.preview(at, controller.signal).then(tree => {
        if (tree && !controller.signal.aborted && loader === source && !displayed.value && scrubber.cursor.value === at) {
          preview.value = tree;
        }
      }).catch(() => {
        // A deleted root or an older service can still be read by the normal frame path.
      });
    }
    if (inspecting.value !== at) inspecting.value = null;
    if (focus.value?.sesno !== at) focus.value = null;
    if (previousSave.value !== at) previousSave.value = null;
    lastShown = performance.now();
    const candidate = prediction;
    prediction = undefined;
    if (candidate && candidate.at !== at) candidate.controller.abort();
    if (candidate?.at === at) signal.addEventListener('abort', () => candidate.controller.abort(), { once: true });
    scrubber.cursor.value = at;
    direction = at < (displayed.value?.manifest.sesno ?? at) ? -1 : 1;
    try {
      const prefetched = candidate?.at === at ? await candidate.done : null;
      signal.throwIfAborted();
      const loader = source;
      const host = viewer;
      const stream = allowProgressive && !displayed.value && !stack.value.length && host.browsePreview
        ? async (part: ReplayFrame, count: number, total: number) => {
          signal.throwIfAborted();
          if (!await host.browsePreview!(loader.detail(part), signal)) throw new Error('历史几何预览已中断');
          signal.throwIfAborted();
          host.browseBadge(`历史预览 · 会话 ${at} · 已加载 ${count}/${total} 个单元`);
        }
        : undefined;
      const frame = prefetched ?? await loader.load(at, displayed.value, signal, update, false, stream);
      signal.throwIfAborted();
      const delta = displayed.value ? changesBetween(displayed.value, frame) : null;
      progress.value = '正在显示历史模型…';
      const renderStarted = performance.now();
      const ok = await viewer.browseShow(source.detail(frame), { replaySignal: signal, diffRows: delta?.rows ?? [] });
      signal.throwIfAborted();
      if (ok === false || ok?.failures.length) throw new Error('三维视口未能装入完整历史帧');
      displayed.value = frame;
      allowProgressive = false;
      clearPreview();
      restoreParent?.();
      restoreParent = undefined;
      if (frame.metrics) reportReplayMetrics({ ...frame.metrics, result: 'displayed', viewportMs: performance.now() - renderStarted });
      changes.value = delta;
      loading.value = false;
      const count = frame.units.size;
      viewer.browseBadge(`历史回放 · 会话 ${at} · ${frame.manifest.exists ? count + ' 个单元' : '该节点此时不存在'}`);
      if (automatic && !playing.value) return;
      predict();
      schedule();
    } catch (cause) {
      if (!signal.aborted) {
        if (!(cause instanceof ConfirmReplay)) clearPreview();
        fail(cause, () => { playing.value = automatic; void seek(at, automatic); });
      }
    }
  }

  function move(index: number, automatic = false) {
    const at = track.value[index]?.sesno;
    if (at !== undefined) void seek(at, automatic);
  }

  function play() {
    if (playing.value) return pause();
    if (loading.value || comparing.value || returning.value || confirmCount.value || !active.value) return;
    direction = 1;
    playing.value = true;
    if (!displayed.value || position.value >= track.value.length - 1) move(0, true);
    else if (error.value) move(position.value, true);
    else move(position.value + 1, true);
  }

  function cursor(at: number, drag: boolean) {
    if (comparing.value || returning.value) {
      if (displayed.value) scrubber.cursor.value = displayed.value.manifest.sesno;
      return;
    }
    if (!drag) return void seek(at);
    playing.value = false;
    pause();
    clearPreview();
    request?.abort();
    loading.value = false;
    error.value = '';
    confirmCount.value = 0;
  }

  function enter(target: ReplayTarget, rootNoun: string, start?: number, initial?: HistoryTree) {
    direction = 1;
    viewer = deps.viewer();
    if (!viewer) throw new Error('三维视口尚未准备好');
    noun = rootNoun;
    active.value = true;
    allowProgressive = true;
    current.value = target;
    const first = start ?? versions.value[0]?.sesno;
    const seed = initial?.preview && initial.sesno === first && initial.dbnum === target.dbnum
      && initial.refno === target.refno && !target.leaf && !target.selfOnly && !target.withinUnit ? initial : undefined;
    if (seed) preview.value = seed;
    source = new ReplaySource(deps.source, target, seed?.revision);
    restore = viewer.isolatePlayback?.();
    viewer.browseEnter({ dbnum: target.dbnum, unitRefnos: [], focusRefno: target.leaf ? target.refno : null });
    viewer.browseBadge('历史回放 · 准备中');
    const at = first;
    if (at === undefined) { error.value = '所选范围没有历史会话'; return; }
    void seek(at);
  }

  function inspectSession(at: number) {
    if (comparing.value || returning.value) return;
    pause();
    inspecting.value = at;
    void seek(at);
  }

  function previousSide(at: number, refno: string, parent: string | null) {
    if (comparing.value || returning.value || !displayed.value) return;
    pause();
    previousSave.value = at;
    focus.value = { sesno: at, refno, parent };
    inspecting.value = null;
    void seek(at);
  }

  function changeScope(target: ReplayTarget, label: string, rows: ScrubVersion[] | null, at: number,
    pins: { a: number | null; b: number | null }, options: HistoryFilter, revision: string) {
    pause();
    request?.abort();
    navigation?.abort();
    navigation = undefined;
    returning.value = false;
    source?.clear();
    clearPreview();
    source = new ReplaySource(deps.source, target, revision);
    current.value = target;
    noun = label;
    nested.value = rows;
    filter.value = options;
    inspecting.value = null;
    focus.value = null;
    displayed.value = null;
    changes.value = null;
    // restoreFromUrl emits a seek. Apply the pins independently so the
    // new scope starts only after the viewer has been prepared.
    scrubber.cursor.value = at;
    scrubber.clearPins();
    if (pins.a !== null) scrubber.dragPin('a', pins.a);
    if (pins.b !== null) scrubber.dragPin('b', pins.b);
    viewer?.browseEnter({ dbnum: target.dbnum, unitRefnos: [], focusRefno: target.leaf ? target.refno : null });
    void seek(at);
  }

  async function drill(node: HistoryTreeNode) {
    const last = displayed.value?.manifest;
    const target = current.value;
    if (!last || !target || node.refno === target.refno || comparing.value || loading.value) return;
    pause();
    navigation?.abort();
    const controller = new AbortController();
    navigation = controller;
    returning.value = true;
    error.value = '';
    try {
      const pin = node.sourcePin ?? last;
      const table = await deps.source.listNodeVersions(pin.dbnum, node.refno, 'subtree',
        { includeAttributes: true, signal: controller.signal });
      controller.signal.throwIfAborted();
      if (!active.value || displayed.value?.manifest !== last) return;
      if (table.refno !== node.refno || table.dbnum !== pin.dbnum || !table.versions.length) {
        throw new Error('没有匹配的下级节点历史');
      }
      const rows: ScrubVersion[] = table.versions.map(v => ({
        sesno: v.sesno, sessionTime: v.sessionTime, impactKind: v.impact, changedNodes: v.changedNodes,
        metadataNodes: v.metadataNodes, changeKeys: v.changeKeys, author: v.user, note: v.comment,
      }));
      stack.value = [...stack.value, { target, noun, at: last.sesno, pins: { ...scrubber.pins.value },
        filter: { ...filter.value }, versions: nested.value, revision: last.revision, speed: speed.value,
        previousSave: previousSave.value, camera: viewer?.savePlaybackCamera?.() }];
      const at = rows.filter(row => row.sesno <= pin.sesno).at(-1)?.sesno ?? rows[0]!.sesno;
      changeScope({ dbnum: pin.dbnum, refno: node.refno, leaf: false,
        withinUnit: !!table.unitRefno && table.unitRefno !== node.refno }, node.noun, rows, at,
      { a: null, b: null }, { kind: '', text: '' }, pin.revision);
    } catch (cause) {
      if (!controller.signal.aborted) {
        error.value = cause instanceof Error ? cause.message : '读取下级历史失败';
        retry = () => void drill(node);
      }
    } finally {
      if (navigation === controller) { navigation = undefined; returning.value = false; }
    }
  }

  function back() {
    if (comparing.value) return;
    const parent = stack.value.at(-1);
    if (!parent) return;
    stack.value = stack.value.slice(0, -1);
    speed.value = parent.speed;
    previousSave.value = parent.previousSave;
    restoreParent = parent.camera;
    changeScope(parent.target, parent.noun, parent.versions, parent.at, parent.pins, parent.filter, parent.revision);
  }

  async function compare() {
    if (!viewer || !source || !active.value || comparing.value || returning.value || loading.value || !displayed.value) return;
    const { a, b } = scrubber.pins.value;
    if (a === null || b === null || a >= b) return;
    pause();
    const signal = begin();
    try {
      const left = await source.load(a, displayed.value, signal, update);
      signal.throwIfAborted();
      const right = await source.load(b, left, signal, update);
      signal.throwIfAborted();
      const view = source.compare(left, right, noun);
      comparing.value = true;
      restoreCompare = viewer.savePlaybackCamera?.();
      if (await viewer.open(view.detail, { refreshEnvironment: false, shouldApply: () => !signal.aborted }) === false) {
        throw new Error('打开历史对比失败，请返回回放重试');
      }
      signal.throwIfAborted();
      deps.showCompare(view);
      loading.value = false;
    } catch (cause) {
      if (signal.aborted) return;
      if (comparing.value) {
        await resume();
        if (active.value && !loading.value && !error.value) {
          error.value = cause instanceof Error ? cause.message : String(cause);
          retry = () => void compare();
        }
      } else fail(cause, () => void compare());
    }
  }

  async function resume(alreadyClosed = false) {
    if (!viewer || !source || !comparing.value || !active.value) return;
    comparing.value = false;
    if (!alreadyClosed) deps.closeCompare();
    const snapshot = displayed.value;
    if (snapshot) scrubber.cursor.value = snapshot.manifest.sesno;
    if (!snapshot) return;
    const signal = begin();
    viewer.browseEnter({ dbnum: snapshot.manifest.dbnum, unitRefnos: [] });
    try {
      if (await viewer.browseShow(source.detail(snapshot), { replaySignal: signal }) === false) throw new Error('恢复历史帧失败');
      signal.throwIfAborted();
      restoreCompare?.();
      restoreCompare = undefined;
      viewer.browseBadge(`历史回放 · 会话 ${snapshot.manifest.sesno}`);
      loading.value = false;
    } catch (cause) {
      if (!signal.aborted) fail(cause, () => void seek(snapshot.manifest.sesno));
    }
  }

  function exit() {
    if (!active.value) return;
    const original = stack.value[0];
    if (original) {
      scrubber.cursor.value = original.at;
      scrubber.clearPins();
      if (original.pins.a !== null) scrubber.dragPin('a', original.pins.a);
      if (original.pins.b !== null) scrubber.dragPin('b', original.pins.b);
    }
    active.value = false;
    allowProgressive = false;
    clearPreview();
    navigation?.abort();
    navigation = undefined;
    returning.value = false;
    stack.value = [];
    restoreParent = undefined;
    nested.value = null;
    previousSave.value = null;
    current.value = null;
    focus.value = null;
    inspecting.value = null;
    filter.value = { kind: '', text: '' };
    pause();
    request?.abort();
    if (comparing.value) deps.closeCompare();
    comparing.value = false;
    viewer?.browseExit();
    restore?.();
    restore = restoreCompare = undefined;
    viewer = null;
    source?.clear();
    source = undefined;
    displayed.value = changes.value = null;
    loading.value = false;
    error.value = '';
    confirmCount.value = 0;
    retry = undefined;
  }

  function approve() { source?.confirm(); retry?.(); }
  return { active, preview, playing, loading, comparing, speed, error, progress, confirmCount, position, displayed, changes,
    versions: track, matches, filter, drill, back, canReturn, inspecting, inspectSession, focus, previousSide, current, returning,
    enter, exit, pause, play, move, cursor, approve, retry: () => retry?.(), compare, resume };
}
export type Playback = ReturnType<typeof useHistoryPlayback>;
