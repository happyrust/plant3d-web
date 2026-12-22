import { describe, expect, it, vi } from 'vitest';
import { computed, ref } from 'vue';

import { useHistoryPlayback } from './useHistoryPlayback';

import type { VersionScrubberState } from './useVersionScrubber';
import type { HistoryManifestRequest, ModelVersionSource } from '@/model-source/ports';
import type { VersionBrowseApi } from '@/viewer/versionBrowseBridge';

function playback() {
  const cursor = ref(5);
  const resolve = vi.fn(async (req: HistoryManifestRequest) => ({
    ...req, revision: 'first', sessionTime: null, user: '', comment: '', exists: true, units: [], confirmThreshold: 2,
  }));
  const source = { historyManifest: resolve, queryHistoryGeometry: vi.fn() } as unknown as ModelVersionSource;
  const scrubber = { cursor, versions: computed(() => [5, 10, 20, 30].map(sesno => ({ sesno }))) } as unknown as VersionScrubberState;
  const show = vi.fn(async () => {});
  const restore = vi.fn();
  const viewer = { browseEnter: vi.fn(), browseShow: show, browseExit: vi.fn(), browseBadge: vi.fn(),
    isolatePlayback: () => restore } as unknown as VersionBrowseApi;
  const player = useHistoryPlayback({ source, scrubber, viewer: () => viewer, closeCompare: vi.fn(), showCompare: vi.fn() });
  const open = () => player.enter({ refno: '1_1', dbnum: 8000, leaf: false }, 'SITE');
  return { player, cursor, resolve, open, show, restore, source, scrubber };
}
describe('会话回放时序', () => {
  it('慢帧不能覆盖快速拖动的目标，退出释放环境', async () => {
    const h = playback();
    const real = h.resolve.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>(done => { release = done; });
    h.resolve.mockImplementationOnce(async req => { await gate; return real(req); });
    h.open();
    h.player.cursor(20, false);
    await vi.waitFor(() => expect(h.player.displayed.value?.manifest.sesno).toBe(20));
    release();
    await gate;
    await Promise.resolve();
    expect(h.show).toHaveBeenCalledTimes(1);
    h.player.exit();
    expect(h.restore).toHaveBeenCalledOnce();
    expect(h.player.displayed.value).toBeNull();
  });
  it('逐版推进，到最后自动暂停，拖动时立即暂停', async () => {
    vi.useFakeTimers();
    const h = playback();
    try {
      h.open();
      await vi.advanceTimersByTimeAsync(50);
      h.player.play();
      await vi.advanceTimersByTimeAsync(100);
      expect(h.cursor.value).toBe(10);
      h.cursor.value = 5;
      h.player.cursor(5, true);
      await vi.advanceTimersByTimeAsync(2000);
      expect(h.player.playing.value).toBe(false);
      expect(h.player.displayed.value?.manifest.sesno).toBe(10);
      h.player.cursor(5, false);
      await vi.advanceTimersByTimeAsync(100);
      h.player.speed.value = 4;
      h.player.play();
      await vi.advanceTimersByTimeAsync(1200);
      expect(h.cursor.value).toBe(30);
      expect(h.player.playing.value).toBe(false);
      expect(h.show).toHaveBeenCalledTimes(6);
    } finally { h.player.exit(); vi.useRealTimers(); }
  });
});

describe('从父级下钻后返回', () => {
  it('恢复筛选、播放位置、A/B 并拒绝迟到的范围请求', async () => {
    const h = playback();
    const pins = { a: 5 as number | null, b: 20 as number | null };
    h.scrubber.pins = computed(() => pins);
    h.scrubber.clearPins = () => { pins.a = pins.b = null; };
    h.scrubber.dragPin = (side, value) => { pins[side] = value; };
    const node = { refno: '1_2', parent: '1_1', name: null, noun: 'BRAN', unit: '1_2' };
    const table = { refno: node.refno, dbnum: 8000, unitRefno: node.unit, versions: [{ sesno: 2, impact: 'delivery' }, { sesno: 9, impact: 'mesh' }] };
    const list = vi.fn().mockResolvedValue(table);
    h.source.listNodeVersions = list;
    h.open();
    await vi.waitFor(() => expect(h.player.displayed.value?.manifest.sesno).toBe(5));
    h.player.filter.value = { kind: 'metadata', text: 'UDA' };
    await h.player.drill(node);
    await vi.waitFor(() => expect(h.player.displayed.value?.manifest.sesno).toBe(2));
    expect(h.player.versions.value).toHaveLength(2);
    expect(pins).toEqual({ a: null, b: null });
    h.player.back();
    await vi.waitFor(() => expect(h.player.displayed.value?.manifest.refno).toBe('1_1'));
    expect(h.cursor.value).toBe(5);
    expect(pins).toEqual({ a: 5, b: 20 });
    expect(h.player.filter.value).toEqual({ kind: 'metadata', text: 'UDA' });
    expect(h.player.versions.value).toHaveLength(4);
    let complete!: (value: typeof table) => void;
    list.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const late = h.player.drill(node);
    h.player.exit();
    complete(table);
    await late;
    expect(h.player.canReturn.value).toBe(false);
    expect(h.player.displayed.value).toBeNull();
    expect(h.player.active.value).toBe(false);
  });
});
it('预览早于完整帧，切换和退出不接受迟到的层级', async () => {
  const h = playback();
  const start = h.resolve.getMockImplementation()!;
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  h.resolve.mockImplementationOnce(async req => { await gate; return start(req); });
  const signals: AbortSignal[] = [];
  h.source.historyLevel = async (req, signal) => {
    signals.push(signal);
    return { ...req, sesno: req.sesno!, revision: 'first', preview: true, previous: null, changes: [],
      nodes: [{ refno: req.refno, name: null, parent: null, noun: 'SITE', unit: null }] };
  };
  h.open();
  await vi.waitFor(() => expect(h.player.preview.value?.sesno).toBe(5));
  expect(h.player.displayed.value).toBeNull();
  expect(h.show).not.toHaveBeenCalled();
  h.player.cursor(20, false);
  await vi.waitFor(() => expect(h.player.displayed.value?.manifest.sesno).toBe(20));
  expect(signals[0]?.aborted).toBe(true);
  expect(h.player.preview.value).toBeNull();
  finish();
  await gate;
  h.player.exit();
  expect(h.player.preview.value).toBeNull();
  expect(h.player.displayed.value).toBeNull();
});
