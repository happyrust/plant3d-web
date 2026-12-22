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
  return { player, cursor, resolve, open, show, restore };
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
