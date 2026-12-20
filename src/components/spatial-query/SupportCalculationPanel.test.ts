import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, ref, shallowRef } from 'vue';

import { SupportCalculationPanel } from './supportPanel';

import { genModelV1ElementAttributes } from '@/api/genModelV1Api';
import { querySupport, type ReviewResponse } from '@/api/supportSpatial';
import { measurementSceneRevision } from '@/clearance/stores/measurementSceneState';

const context = vi.hoisted(() => ({
  viewer: {} as Record<string, unknown>,
  selection: {} as Record<string, unknown>,
  load: vi.fn(),
  isolate: vi.fn(),
  restore: vi.fn(),
  focus: vi.fn(),
  dispose: vi.fn(),
  markers: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('@/api/supportSpatial', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/supportSpatial')>()),
  querySupport: vi.fn(),
}));
vi.mock('@/api/genModelV1Api', () => ({ genModelV1ElementAttributes: vi.fn() }));
vi.mock('@/composables/useViewerContext', () => ({ useViewerContext: () => context.viewer }));
vi.mock('@/composables/useSelectionStore', () => ({ useSelectionStore: () => context.selection }));
vi.mock('@/composables/useSpatialQuery', () => ({
  useSpatialQuery: () => ({
    ensureRefnosLoaded: context.load,
    isolateRefnos: context.isolate,
    restoreScene: context.restore,
  }),
}));
vi.mock('@/composables/useSpatialCompute', () => ({
  useSpatialCompute: () => ({ runWithPreservedResults: (task: () => unknown) => task() }),
}));
vi.mock('./supportOverlay', () => ({ focusSupport: context.focus, supportOverlay: context.markers }));

function example(source = '24383_90540'): ReviewResponse {
  return {
    unit: 'mm',
    source_refno: source,
    source: { noun: 'STRU', name: '/支架' },
    source_version: { dbnum: 7999, sesno: 88, databases: [{ dbnum: 7999, sesno: 88, db_type: 'DESI' }] },
    applied: { suppo_type: 'S1' },
    result_mode: 'review',
    results: [],
    partial: false,
    warnings: [],
    candidates: [
      {
        confidence: 'review',
        reason_codes: ['arm_fallback'],
        basis: 'beam.free_end',
        anchor_kind: 'beam.free_end',
        anchor_refno: '24383_90542',
        anchor_point: [10, 20, 30],
        distances: null,
        suppo_type: 'S1',
      },
    ],
  };
}
describe('支吊架面板', () => {
  let mount: HTMLElement, app: ReturnType<typeof createApp>;
  const selectedRefno = ref('24383_90540');
  const pin = ref<null | { sesno: number }>(null);
  const compare = ref(false);
  const flush = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  };
  const click = async (key: string) => {
    const btn = [...mount.querySelectorAll('button')].find((x) => x.textContent?.trim().includes(key));
    expect(btn).toBeDefined();
    btn!.click();
    await flush();
  };
  beforeEach(async () => {
    vi.clearAllMocks();
    selectedRefno.value = '24383_90540';
    pin.value = null;
    compare.value = false;
    context.viewer = {
      viewerRef: shallowRef({ scene: {} }),
      overlayContainerRef: shallowRef(null),
      modelUnitCompareActive: compare,
    };
    context.selection = { selectedRefno, selectedVersionPin: pin, selectedIsDeleted: ref(false) };
    context.load.mockResolvedValue({ ok: [], fail: [] });
    context.focus.mockReturnValue(context.dispose);
    context.markers.mockReturnValue(context.remove);
    vi.mocked(querySupport).mockResolvedValue(example());
    vi.mocked(genModelV1ElementAttributes).mockResolvedValue({
      refno: '24383_90540',
      source: 'e3d-io',
      complete: true,
      attributes: [],
      noun: 'STRU',
      dbnum: 7999,
      sesno: 88,
    });
    mount = document.createElement('div');
    document.body.append(mount);
    // 等待实际的异步组件加载。冷启动编译时间不计入界面就绪的轮询超时。
    await import('./SupportCalculationPanel.vue');
    app = createApp(SupportCalculationPanel);
    app.mount(mount);
    await vi.waitFor(() => expect(mount.querySelector('[data-testid=support-run]')).not.toBeNull());
  });
  afterEach(() => {
    app.unmount();
    mount.remove();
  });
  it('按选中对象计算，显示待复核原因，切换标注并还原场景', async () => {
    await click('开始计算');
    expect(querySupport).toHaveBeenCalledWith(
      'support-position',
      { refno: '24383_90540', suppo_type: 'S1' },
      expect.any(AbortSignal),
    );
    expect(mount.textContent).toContain('待复核 1');
    expect(mount.textContent).toContain('横臂自由端');
    expect(context.markers).toHaveBeenCalledTimes(1);
    await click('隐藏标注');
    expect(context.remove).toHaveBeenCalled();
    await click('显示标注');
    expect(context.markers).toHaveBeenCalledTimes(2);
    await click('淡化其他');
    expect(context.isolate).toHaveBeenCalled();
    await click('恢复场景');
    expect(context.restore).toHaveBeenCalledTimes(1);
    expect(context.dispose).toHaveBeenCalledTimes(1);
    await click('定位');
    measurementSceneRevision.value++;
    await nextTick();
    expect(mount.querySelector('[data-testid=support-results]')).toBeNull();
  });
  it('选择变化淘汰迟到的结果，历史对比期间禁止发起查询', async () => {
    let done!: (v: ReviewResponse) => void;
    vi.mocked(querySupport).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          done = resolve;
        }),
    );
    await click('开始计算');
    const signal = vi.mocked(querySupport).mock.calls[0]![2];
    selectedRefno.value = '24383_86525';
    await nextTick();
    done(example());
    await flush();
    expect(signal.aborted).toBe(true);
    expect(context.focus).not.toHaveBeenCalled();
    compare.value = true;
    await nextTick();
    await click('开始计算');
    expect(querySupport).toHaveBeenCalledTimes(1);
    expect(mount.textContent).toContain('历史版本');
  });
  it('空结果和失败都不会沿用上一次标注', async () => {
    await click('开始计算');
    vi.mocked(querySupport).mockResolvedValueOnce({
      ...example(),
      candidates: [],
      partial: true,
      warnings: ['缺少网格'],
    });
    await click('重新计算');
    expect(context.remove).toHaveBeenCalled();
    expect(mount.textContent).toContain('暂时无法判断');
    vi.mocked(querySupport).mockRejectedValueOnce(new Error('数据已变化，请重新计算'));
    await click('重新计算');
    expect(mount.textContent).toContain('数据已变化');
    expect(mount.querySelector('[data-testid=support-results]')).toBeNull();
  });
});
