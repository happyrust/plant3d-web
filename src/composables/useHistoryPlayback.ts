import { computed, ref, shallowRef, watch } from 'vue';

import type { VersionScrubberState } from './useVersionScrubber';
import type { ModelVersionSource } from '@/model-source/ports';
import type { VersionBrowseApi } from '@/viewer/versionBrowseBridge';

import { ConfirmReplay, ReplaySource, changesBetween, type ReplayFrame, type ReplayTarget } from '@/utils/versionScrub/replaySource';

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
  const changes = shallowRef<ReturnType<typeof changesBetween> | null>(null);
  const position = computed(() => scrubber.versions.value.findIndex(row => row.sesno === scrubber.cursor.value));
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
    if (position.value >= scrubber.versions.value.length - 1) return pause();
    const delay = Math.max(0, 1000 / speed.value - (performance.now() - lastShown));
    timer = setTimeout(() => { if (playing.value) move(position.value + 1, true); }, delay);
  }
  watch(speed, schedule);

  function predict() {
    const next = scrubber.versions.value[position.value + direction];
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
    const signal = begin();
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
      const frame = prefetched ?? await source.load(at, displayed.value, signal, update);
      signal.throwIfAborted();
      const delta = displayed.value ? changesBetween(displayed.value, frame) : null;
      progress.value = '正在显示历史模型…';
      const ok = await viewer.browseShow(source.detail(frame), { replaySignal: signal, diffRows: delta?.rows ?? [] });
      signal.throwIfAborted();
      if (ok === false || ok?.failures.length) throw new Error('三维视口未能装入完整历史帧');
      displayed.value = frame;
      changes.value = delta;
      loading.value = false;
      const count = frame.units.size;
      viewer.browseBadge(`历史回放 · 会话 ${at} · ${frame.manifest.exists ? count + ' 个单元' : '该节点此时不存在'}`);
      if (automatic && !playing.value) return;
      predict();
      schedule();
    } catch (cause) {
      if (!signal.aborted) fail(cause, () => { playing.value = automatic; void seek(at, automatic); });
    }
  }

  function move(index: number, automatic = false) {
    const at = scrubber.versions.value[index]?.sesno;
    if (at !== undefined) void seek(at, automatic);
  }

  function play() {
    if (playing.value) return pause();
    if (loading.value || comparing.value || confirmCount.value || !active.value) return;
    direction = 1;
    playing.value = true;
    if (!displayed.value || position.value >= scrubber.versions.value.length - 1) move(0, true);
    else if (error.value) move(position.value, true);
    else move(position.value + 1, true);
  }

  function cursor(at: number, drag: boolean) {
    if (comparing.value) {
      if (displayed.value) scrubber.cursor.value = displayed.value.manifest.sesno;
      return;
    }
    if (!drag) return void seek(at);
    playing.value = false;
    pause();
    request?.abort();
    loading.value = false;
    error.value = '';
    confirmCount.value = 0;
  }

  function enter(target: ReplayTarget, rootNoun: string, start?: number) {
    direction = 1;
    viewer = deps.viewer();
    if (!viewer) throw new Error('三维视口尚未准备好');
    noun = rootNoun;
    active.value = true;
    source = new ReplaySource(deps.source, target);
    restore = viewer.isolatePlayback?.();
    viewer.browseEnter({ dbnum: target.dbnum, unitRefnos: [], focusRefno: target.leaf ? target.refno : null });
    viewer.browseBadge('历史回放 · 准备中');
    const at = start ?? scrubber.versions.value[0]?.sesno;
    if (at === undefined) { error.value = '所选范围没有历史会话'; return; }
    void seek(at);
  }

  async function compare() {
    if (!viewer || !source || !active.value || comparing.value || loading.value || !displayed.value) return;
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
    active.value = false;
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
  return { active, playing, loading, comparing, speed, error, progress, confirmCount, position, displayed, changes,
    enter, exit, pause, play, move, cursor, approve, retry: () => retry?.(), compare, resume };
}
export type Playback = ReturnType<typeof useHistoryPlayback>;
