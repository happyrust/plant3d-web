import { describe, expect, it, vi } from 'vitest';

import { useVersionFrames, type BrowseContext } from './useVersionFrames';

import type {
  HistoryGeometryRequest,
  HistoryGeometryResult,
  ModelNodeDiffScope,
  ModelNodeDiffSummary,
  ModelVersionGeometry,
  ModelVersionSource,
} from '@/model-source';
import type { DwellSchedule } from '@/utils/versionScrub/dwellGate';
import type { Pins } from '@/utils/versionScrub/pins';
import type { ModelUnitCompareBrowseApi, ModelUnitCompareController } from '@/viewer/modelUnitCompareController';

import { HistoryQueryError, ModelVersionRouteUnavailableError } from '@/model-source/modelVersionErrors';

/**
 * `useVersionFrames`（tasks.md 14.16 例子测试）：取数时机、装载一致性、失败标记、忙重试、子树确认与降级。
 *
 * 调度算法本身（停留门、预取计划、重分配、帧缓存、并发闸、忙重试）都已在 `utils/versionScrub/*` 覆盖；
 * 这里只测组合式函数把它们接起来之后那几件纯函数管不到的事。
 */

/** 手动放行的假计时器：`fire(ms)` 只触发到期的那些 */
function fakeSchedule(): DwellSchedule & { fire(ms: number): void; pending(): number } {
  let next = 0;
  const timers = new Map<number, { fn: () => void; ms: number }>();
  const schedule = ((fn: () => void, ms: number) => {
    const id = next++;
    timers.set(id, { fn, ms });
    return () => timers.delete(id);
  }) as unknown as DwellSchedule & { fire(ms: number): void; pending(): number };
  schedule.fire = (ms: number) => {
    for (const [id, timer] of [...timers]) {
      if (timer.ms !== ms) continue;
      timers.delete(id);
      timer.fn();
    }
  };
  schedule.pending = () => timers.size;
  return schedule;
}

function geometry(unitRefno: string, sesno: number, geometryKey: string): ModelVersionGeometry {
  return {
    refnos: [`${unitRefno}_1`],
    entries: new Map([[`${unitRefno}_1`, [{
      geo_hash: geometryKey,
      geo_index: 0,
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      uniforms: { noun: 'TUBI' },
    } as never]]]),
    geometryKey,
    release: async () => undefined,
  };
}

type Call = { unitRefno: string; sesno: number; ifNoneMatch?: string; signal: AbortSignal };

/** 可编排的来源：`respond` 决定每个请求的结果 */
function sourceWith(respond: (call: Call) => Promise<HistoryGeometryResult>) {
  const calls: Call[] = [];
  const source = {
    queryHistoryGeometry: vi.fn(async (req: HistoryGeometryRequest, opts: { signal: AbortSignal; ifNoneMatch?: string }) => {
      const call: Call = {
        unitRefno: req.unitRefno,
        sesno: 'sesno' in req ? req.sesno : -1,
        signal: opts.signal,
        ...(opts.ifNoneMatch ? { ifNoneMatch: opts.ifNoneMatch } : {}),
      };
      calls.push(call);
      return respond(call);
    }),
    loadVersion: vi.fn(async () => geometry('24384_23257', 1, 'legacy')),
    attributesAt: vi.fn(),
    attributesAtSesno: vi.fn(),
    diffSummary: vi.fn(),
    readRealtimeLimit: vi.fn(async () => 4),
  } as unknown as ModelVersionSource;
  return { source, calls };
}

function controllerStub() {
  const shows: { sesno: number; units: number; diffRows: number | undefined }[] = [];
  const pending: number[] = [];
  const missing: { sesno: number; reason: string }[] = [];
  const badges: string[] = [];
  const api = {
    browseEnter: vi.fn(),
    browseShow: vi.fn(async (frame: { sesno: number; units: unknown[] }, opts?: { diffRows?: unknown[] }) => {
      shows.push({ sesno: frame.sesno, units: frame.units.length, diffRows: opts?.diffRows?.length });
    }),
    browsePending: vi.fn((sesno: number) => { pending.push(sesno); }),
    browseMissing: vi.fn((sesno: number, reason: 'not-yet' | 'deleted') => { missing.push({ sesno, reason }); }),
    browseBadge: vi.fn((text: string) => { badges.push(text); }),
    browseExit: vi.fn(),
    replaceSide: vi.fn(),
    open: vi.fn(async () => true),
  } as unknown as ModelUnitCompareBrowseApi & Pick<ModelUnitCompareController, 'open'>;
  return { api, shows, pending, missing, badges };
}

const UNIT = '24384_23257';

function contextOf(overrides: Partial<BrowseContext> = {}): BrowseContext {
  return {
    dbnum: 8000,
    unitRefnos: [UNIT],
    cursor: 10,
    ordered: [10, 12, 15],
    scope: 'self',
    ...overrides,
  };
}

/** 让挂起的 Promise 走完 */
async function settle(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

function ok(call: Call, key = `g${call.sesno}`): Promise<HistoryGeometryResult> {
  return Promise.resolve({
    kind: 'ok',
    sesno: call.sesno,
    sessionTime: `2026-09-${String(call.sesno).padStart(2, '0')}T00:00:00Z`,
    geometryKey: key,
    geometry: geometry(call.unitRefno, call.sesno, key),
  });
}

function setup(options: {
  respond?: (call: Call) => Promise<HistoryGeometryResult>;
  ctx?: Partial<BrowseContext>;
} = {}) {
  const schedule = fakeSchedule();
  const { source, calls } = sourceWith(options.respond ?? ((call) => ok(call)));
  const stub = controllerStub();
  const frames = useVersionFrames({ source, controller: stub.api, schedule, sleep: async () => undefined });
  return { frames, source, calls, schedule, ...stub };
}

describe('useVersionFrames：取数时机（Requirement 3.3、3.4、3.5）', () => {
  it('进入浏览立刻取游标那一版，角标先「正在加载」', async () => {
    const { frames, calls, pending, shows } = setup();
    await frames.enterBrowse(contextOf());

    expect(calls.map((c) => c.sesno)).toEqual([10]);
    expect(pending).toEqual([10]);
    expect(shows).toEqual([{ sesno: 10, units: 1, diffRows: undefined }]);
    expect(frames.tickStatus.value.get(10)).toBeUndefined();
  });

  it('拖动经 150 ms 门；期间经过的刻度不发请求', async () => {
    const { frames, calls, schedule } = setup();
    await frames.enterBrowse(contextOf());
    calls.length = 0;

    frames.cursorChanged(12, 'drag');
    frames.cursorChanged(15, 'drag');
    expect(calls).toHaveLength(0);

    schedule.fire(150);
    expect(calls.map((c) => c.sesno)).toEqual([15]);
  });

  it('松开 / 点击 / 方向键立即请求，不等门', async () => {
    for (const trigger of ['release', 'click', 'key'] as const) {
      const { frames, calls } = setup();
      await frames.enterBrowse(contextOf());
      calls.length = 0;

      frames.cursorChanged(12, trigger);
      await settle();
      expect(calls.map((c) => c.sesno), trigger).toEqual([12]);
    }
  });

  it('缓存里已有这一版：直接装，不再发请求', async () => {
    const { frames, calls, shows } = setup();
    await frames.enterBrowse(contextOf());
    frames.cursorChanged(12, 'click');
    await settle();
    expect(calls.map((c) => c.sesno)).toEqual([10, 12]);

    calls.length = 0;
    shows.length = 0;
    frames.cursorChanged(10, 'click');
    await settle();
    expect(calls).toHaveLength(0);
    expect(shows[0]?.sesno).toBe(10);
  });

  it('完成时游标已移走：只写缓存，不装入（3.7）', async () => {
    let release!: (value: HistoryGeometryResult) => void;
    const { frames, shows } = setup({
      respond: (call) => (call.sesno === 10
        ? new Promise<HistoryGeometryResult>((resolve) => { release = resolve; })
        : ok(call)),
    });
    void frames.enterBrowse(contextOf());
    frames.cursorChanged(12, 'click');
    await settle();
    expect(shows.map((s) => s.sesno)).toEqual([12]);

    release({ kind: 'ok', sesno: 10, sessionTime: null, geometryKey: 'g10', geometry: geometry(UNIT, 10, 'g10') });
    await settle();
    // 10 的请求回来了但游标在 12：没有再装一次 10
    expect(shows.map((s) => s.sesno)).toEqual([12]);

    // 再拖回 10 时直接从缓存装
    frames.cursorChanged(10, 'click');
    await settle();
    expect(shows.map((s) => s.sesno)).toEqual([12, 10]);
    expect(frames.displayedFrame.value?.sesno).toBe(10);
    await frames.exitBrowse();
    expect(frames.displayedFrame.value).toBeNull();
  });
});

describe('useVersionFrames：版本对比联动回归', () => {
  it('进浏览保留两钉，复用已有帧，换 A 只替换 A 并同步新视图，清钉回原游标', async () => {
    const { source, calls } = sourceWith((call) => ok(call));
    const { api, shows } = controllerStub();
    const onCompare = vi.fn();
    const closeCompare = vi.fn();
    const frames = useVersionFrames({ source, controller: api, onCompare, closeCompare, schedule: fakeSchedule() });
    await frames.enterBrowse(contextOf({ pins: { a: 10, b: 15 } }));
    expect(shows.at(-1)?.diffRows).toBeUndefined();
    await frames.enterCompare();
    expect(api.open).toHaveBeenCalledTimes(1);
    expect(calls.map((call) => call.sesno)).toEqual([10, 15]);
    expect(onCompare.mock.calls[0]?.[0].treeContext).toMatchObject({ fromSesno: 10, toSesno: 15 });
    frames.pinsChanged({ a: 12, b: 15 });
    await settle();
    await settle();
    expect(calls.map((call) => call.sesno)).toEqual([10, 15, 12]);
    expect(api.replaceSide).toHaveBeenCalledWith('before', expect.objectContaining({ sesno: 12 }),
      expect.objectContaining({ before: expect.objectContaining({ sesno: 12 }), after: expect.objectContaining({ sesno: 15 }) }),
      expect.any(Function));
    expect(onCompare.mock.calls.at(-1)?.[0].treeContext).toMatchObject({ fromSesno: 12, toSesno: 15 });
    expect(api.open).toHaveBeenCalledTimes(1);
    frames.pinsChanged({ a: null, b: null });
    await settle();
    expect(closeCompare).toHaveBeenCalledOnce();
    expect(frames.mode.value).toBe('browse');
    expect(api.browseEnter).toHaveBeenCalledTimes(2);
    expect(shows.at(-1)).toMatchObject({ sesno: 10, diffRows: undefined });
  });

  it('几何复用时浏览仍按游标会话读属性，转交原始取消信号', async () => {
    const { frames, source, api } = setup({ respond: (call) => ok(call, 'shared') });
    vi.mocked(source.attributesAtSesno!).mockImplementation(async ({ sesno }) => ({ sesno, exists: true, noun: 'VALV', attributes: [] }));
    await frames.enterBrowse(contextOf());
    frames.cursorChanged(12, 'click');
    await settle();
    const controller = new AbortController();
    const shows = vi.mocked(api.browseShow).mock.calls;
    await shows[0]![0].attributesAt!('1_2', controller.signal);
    await shows.at(-1)![0].attributesAt!('1_2', controller.signal);
    expect(vi.mocked(source.attributesAtSesno!).mock.calls.map(([request]) => request.sesno)).toEqual([10, 12]);
    expect(source.attributesAtSesno).toHaveBeenLastCalledWith({ dbnum: 8000, refno: '1_2', sesno: 12 }, { signal: controller.signal });
    expect(source.attributesAt).not.toHaveBeenCalled();
    await frames.exitBrowse();
  });

  it('换钉被视口拒绝时不发布新结果', async () => {
    const { source } = sourceWith((call) => ok(call));
    const { api } = controllerStub();
    const onCompare = vi.fn();
    const frames = useVersionFrames({ source, controller: api, onCompare, schedule: fakeSchedule() });
    await frames.enterBrowse(contextOf({ pins: { a: 10, b: 15 } }));
    await frames.enterCompare();
    vi.mocked(api.replaceSide).mockResolvedValueOnce(false);
    frames.pinsChanged({ a: 12, b: 15 });
    await settle();
    await settle();
    expect(api.replaceSide).toHaveBeenCalledOnce();
    expect(onCompare).toHaveBeenCalledOnce();
    await frames.exitBrowse();
  });

  it('三维打开失败时不发差异树，换钉要重新打开两侧', async () => {
    const { source } = sourceWith((call) => ok(call));
    const { api } = controllerStub();
    vi.mocked(api.open).mockResolvedValueOnce(false);
    const onCompare = vi.fn();
    const frames = useVersionFrames({ source, controller: api, onCompare, schedule: fakeSchedule() });
    await frames.enterBrowse(contextOf({ pins: { a: 10, b: 15 } }));
    await frames.enterCompare();
    expect(onCompare).not.toHaveBeenCalled();
    frames.pinsChanged({ a: 12, b: 15 });
    await settle();
    await settle();
    expect(api.open).toHaveBeenCalledTimes(2);
    expect(api.replaceSide).not.toHaveBeenCalled();
    expect(onCompare).toHaveBeenCalledTimes(1);
  });

  it('UNIT_NOT_PRESENT 的一侧保留 tombstone 身份', async () => {
    const { frames, api } = setup({
      respond: (call) => call.sesno === 15
        ? Promise.reject(new HistoryQueryError('UNIT_NOT_PRESENT', { status: 404, reason: 'deleted' }))
        : ok(call),
    });
    await frames.enterBrowse(contextOf({ pins: { a: 10, b: 15 } }));
    await frames.enterCompare();
    const detail = vi.mocked(api.open).mock.calls[0]?.[0];
    expect(detail?.after.version.impactKind).toBe('tombstone');
    expect(detail?.before.version.impactKind).toBe('mesh');
    expect(detail?.rows.map((row) => row.status)).toEqual(['deleted']);
  });

  it('切钉后旧请求晚到，已打开的新对比不重建', async () => {
    let release!: () => void;
    const { frames, api } = setup({
      respond: (call) => call.sesno === 15
        ? new Promise((resolve) => { release = () => resolve(ok(call)); })
        : ok(call),
    });
    await frames.enterBrowse(contextOf({ pins: { a: 10, b: 15 } }));
    const first = frames.enterCompare();
    frames.pinsChanged({ a: 10, b: 12 });
    await settle();
    await settle();
    release();
    await first;
    expect(api.open).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.open).mock.calls[0]?.[0].after.sesno).toBe(12);
  });

  it('子树只装成功的变化单元，最新版本撤掉历史层，不照搬上一对版本的分组', async () => {
    const { frames, source, shows, api, badges } = setup({
      respond: (call) => call.unitRefno === '1_3' ? Promise.reject(new Error('offline')) : ok(call),
    });
    vi.mocked(source.diffSummary).mockResolvedValue(summaryWith([
      { unitRefno: '1_2', added: 1, deleted: 0, modified: 0 },
      { unitRefno: '1_3', added: 1, deleted: 0, modified: 0 },
    ]));
    await frames.enterBrowse(contextOf({ rootRefno: '1_1', scope: 'subtree', latest: 15 }));
    expect(source.diffSummary).toHaveBeenCalledWith(8000, '1_1', 10, 15, 'subtree');
    expect(shows[0]).toMatchObject({ sesno: 10, units: 1 });
    expect(vi.mocked(api.browseShow).mock.calls[0]?.[0].units[0]?.unitRefno).toBe('1_2');
    expect(vi.mocked(api.browseShow).mock.calls[0]?.[0].unavailableUnitRefnos).toEqual(['1_3']);
    expect(badges.at(-1)).toContain('1 个单元加载失败');
    frames.cursorChanged(15, 'click');
    await settle();
    expect(shows.at(-1)).toMatchObject({ sesno: 15, units: 0 });
    expect(badges.at(-1)).toContain('最新版本');
  });

  it('子树确认全部查询后保留当前游标的所有帧，超过缓存上限也不漏装', async () => {
    const { frames, source, shows } = setup();
    vi.mocked(source.diffSummary).mockResolvedValue(summaryWith(
      Array.from({ length: 21 }, (_, i) => ({ unitRefno: `1_${i}`, added: 1, deleted: 0, modified: 0 })),
    ));
    await frames.enterBrowse(contextOf({ rootRefno: '1_1', scope: 'subtree', latest: 15 }));
    frames.answerConfirm('all');
    for (let i = 0; i < 12; i++) await settle();
    expect(shows.at(-1)).toMatchObject({ sesno: 10, units: 21 });
    expect(frames.debug.value.cacheKeys).toBe(21);
    frames.cursorChanged(15, 'click');
    await settle();
    expect(frames.debug.value.cacheKeys).toBeLessThanOrEqual(12);
  });

  it('旧会话的并发上限返回后不会重新挂载，重进后的游标仍能拖动', async () => {
    const { frames, source, calls, api, schedule } = setup();
    let finish!: (limit: number) => void;
    vi.mocked(source.readRealtimeLimit!).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const pending = frames.enterBrowse(contextOf());
    await frames.exitBrowse();
    finish(4);
    await pending;
    expect(api.browseEnter).not.toHaveBeenCalled();
    await frames.enterBrowse(contextOf());
    frames.cursorChanged(12, 'drag');
    schedule.fire(150);
    await settle();
    expect(calls.map((call) => call.sesno)).toEqual([10, 12]);
  });
});

describe('useVersionFrames：失败与重试（Requirement 3.12、3.13、4.9）', () => {
  it('游标请求失败：标刻度失败、记错误、视口不动', async () => {
    const { frames, shows, badges } = setup({
      respond: (call) => (call.sesno === 12
        ? Promise.reject(new HistoryQueryError('HISTORY_QUERY_TIMEOUT', { status: 504, message: '查询超时' }))
        : ok(call)),
    });
    await frames.enterBrowse(contextOf());
    shows.length = 0;

    frames.cursorChanged(12, 'click');
    await settle();

    expect(frames.tickStatus.value.get(12)).toBe('failed');
    expect(frames.errors.value).toEqual([{ sesno: 12, unitRefno: UNIT, code: 'HISTORY_QUERY_TIMEOUT', message: '查询超时' }]);
    expect(badges.at(-1)).toContain('会话 12 加载失败，仍显示会话 10');
    expect(frames.displayedFrame.value?.sesno).toBe(10);
    expect(shows).toHaveLength(0);
  });

  it('三维换帧失败后不再标注旧会话或展示旧属性，重试从缓存重新装入', async () => {
    const { frames, api, badges, calls } = setup();
    await frames.enterBrowse(contextOf());
    vi.mocked(api.browseShow).mockRejectedValueOnce(new Error('装载历史图层失败'));
    frames.cursorChanged(12, 'click');
    await settle();
    expect(frames.tickStatus.value.get(12)).toBe('failed');
    expect(badges.at(-1)).toBe('会话 12 加载失败');
    expect(frames.displayedFrame.value).toBeNull();
    frames.retry(12);
    await settle();
    expect(frames.errors.value).toEqual([]);
    expect(frames.displayedFrame.value?.sesno).toBe(12);
    expect(calls.map((call) => call.sesno)).toEqual([10, 12]);
  });

  it('子树部分单元装载失败时显示实际会话，重试后恢复成功状态', async () => {
    const { frames, source, api, badges, calls } = setup();
    vi.mocked(source.diffSummary).mockResolvedValue(summaryWith([
      { unitRefno: '1_2', added: 1, deleted: 0, modified: 0 },
      { unitRefno: '1_3', added: 1, deleted: 0, modified: 0 },
    ]));
    vi.mocked(api.browseShow).mockResolvedValueOnce({ failures: ['几何损坏'] });
    await frames.enterBrowse(contextOf({ scope: 'subtree', latest: 15 }));
    expect(frames.displayedFrame.value?.sesno).toBe(10);
    expect(frames.tickStatus.value.get(10)).toBe('failed');
    expect(badges.at(-1)).toContain('1 个单元加载失败');
    frames.retry(10);
    await settle();
    expect(calls).toHaveLength(2);
    expect(frames.tickStatus.value.get(10)).toBeUndefined();
    expect(frames.errors.value).toEqual([]);
    expect(badges.at(-1)).not.toContain('加载失败');
  });

  it('浏览层尚未建立时不发布已显示会话', async () => {
    const { frames, api, shows } = setup();
    Object.defineProperty(api, 'browseLayerReady', { value: false });
    await frames.enterBrowse(contextOf());
    expect(shows).toEqual([]);
    expect(frames.displayedFrame.value).toBeNull();
  });

  it('retry 清掉失败标记并重发', async () => {
    let fail = true;
    const { frames, calls } = setup({
      respond: (call) => {
        if (call.sesno === 12 && fail) return Promise.reject(new HistoryQueryError('NETWORK', { message: '无法连接服务端' }));
        return ok(call);
      },
    });
    await frames.enterBrowse(contextOf());
    frames.cursorChanged(12, 'click');
    await settle();
    expect(frames.tickStatus.value.get(12)).toBe('failed');

    fail = false;
    calls.length = 0;
    frames.retry(12);
    await settle();

    expect(frames.tickStatus.value.get(12)).toBeUndefined();
    expect(frames.errors.value).toHaveLength(0);
    expect(calls.map((c) => c.sesno)).toEqual([12]);
  });

  it('预取遇忙不标失败；预取其他错误标失败', async () => {
    const busyThen = (call: Call) => (call.sesno === 12
      ? Promise.reject(new HistoryQueryError('HISTORY_BUSY', { status: 503, retryAfterMs: 1000 }))
      : Promise.reject(new HistoryQueryError('HISTORY_QUERY_TIMEOUT', { status: 504 })));
    const { frames, schedule } = setup({ respond: busyThen });
    await frames.enterBrowse(contextOf());
    // 让预取真正跑起来：等游标请求结束后 300 ms 门
    schedule.fire(300);
    await settle();

    // 12 是忙 → 不标失败；15 是超时 → 标失败
    expect(frames.tickStatus.value.get(12)).toBeUndefined();
    expect(frames.tickStatus.value.get(15)).toBe('failed');
  });
});

describe('useVersionFrames：游标请求忙重试（Requirement 3.16）', () => {
  it('重试 3 次后成功：期间角标保持「正在加载」，最终不标失败', async () => {
    let attempts = 0;
    const { frames, pending } = setup({
      respond: (call) => {
        if (call.sesno !== 10) return ok(call);
        attempts += 1;
        if (attempts <= 3) return Promise.reject(new HistoryQueryError('HISTORY_BUSY', { status: 503, retryAfterMs: 1000 }));
        return ok(call);
      },
    });
    await frames.enterBrowse(contextOf());

    expect(attempts).toBe(4);
    expect(pending).toEqual([10]);
    expect(frames.tickStatus.value.get(10)).toBeUndefined();
    expect(frames.errors.value).toHaveLength(0);
  });

  it('重试用尽仍忙：按失败处理', async () => {
    const { frames } = setup({
      respond: (call) => (call.sesno === 10
        ? Promise.reject(new HistoryQueryError('HISTORY_BUSY', { status: 503, retryAfterMs: 1000 }))
        : ok(call)),
    });
    await frames.enterBrowse(contextOf());

    expect(frames.tickStatus.value.get(10)).toBe('failed');
    expect(frames.errors.value[0]?.code).toBe('HISTORY_BUSY');
  });

  it('等待期间游标移走：该请求转预取继续执行，但不再标失败、不装入', async () => {
    let attempts = 0;
    let releaseWait!: () => void;
    const waitGate = new Promise<void>((resolve) => { releaseWait = resolve; });
    const schedule = fakeSchedule();
    const { source } = sourceWith((call) => {
      if (call.sesno !== 10) return ok(call);
      attempts += 1;
      return Promise.reject(new HistoryQueryError('HISTORY_BUSY', { status: 503, retryAfterMs: 1000 }));
    });
    const stub = controllerStub();
    const frames = useVersionFrames({ source, controller: stub.api, schedule, sleep: () => waitGate });

    void frames.enterBrowse(contextOf());
    await settle();
    expect(attempts).toBe(1);

    frames.cursorChanged(15, 'click');
    await settle();
    releaseWait();
    await settle();
    schedule.fire(150);
    await settle();

    // 3.16 第 15 条：转成预取的请求继续执行（含重试），所以确实又发了一次
    expect(attempts).toBe(2);
    // 预取遇忙不标失败（4.11），也不装入视口
    expect(frames.tickStatus.value.get(10)).toBeUndefined();
    expect(stub.shows.map((s) => s.sesno)).not.toContain(10);
  });
});

describe('useVersionFrames：UNIT_NOT_PRESENT（Requirement 3.11）', () => {
  it('两种原因都缓存空帧并在装入时 browseMissing', async () => {
    for (const reason of ['not-yet', 'deleted'] as const) {
      const { frames, missing } = setup({
        respond: (call) => (call.sesno === 12
          ? Promise.reject(new HistoryQueryError('UNIT_NOT_PRESENT', { status: 404, reason }))
          : ok(call)),
      });
      await frames.enterBrowse(contextOf());
      frames.cursorChanged(12, 'click');
      await settle();

      expect(missing).toEqual([{ sesno: 12, reason }]);
      // 不是失败
      expect(frames.tickStatus.value.get(12)).toBeUndefined();
      expect(frames.errors.value).toHaveLength(0);
    }
  });
});

describe('useVersionFrames：304 与 If-None-Match（Requirement 4.10）', () => {
  it('视口已装入同单元时带 If-None-Match；304 与已装入帧共用几何', async () => {
    const { frames, calls, shows } = setup({
      respond: (call) => (call.ifNoneMatch
        ? Promise.resolve({ kind: 'not-modified', sesno: call.sesno, sessionTime: null, geometryKey: call.ifNoneMatch })
        : ok(call)),
    });
    await frames.enterBrowse(contextOf());
    frames.cursorChanged(12, 'click');
    await settle();

    expect(calls[1]?.ifNoneMatch).toBe('g10');
    expect(shows.map((s) => s.sesno)).toEqual([10, 12]);
    expect(frames.debug.value.cacheKeys).toBe(2);
  });
});

describe('useVersionFrames：单钉着色（Requirement 5.4）', () => {
  it('只有一个钉时算四态行交给 browseShow；游标等于钉时全为未变', async () => {
    const { frames, shows } = setup();
    await frames.enterBrowse(contextOf());
    frames.cursorChanged(12, 'click');
    await settle();

    const pins: Pins = { a: 10, b: null };
    frames.pinsChanged(pins);
    await settle();
    // 钉 10 与游标 12 的几何键不同 → 有 diffRows
    expect(shows.at(-1)?.diffRows).toBe(1);

    frames.cursorChanged(10, 'click');
    await settle();
    expect(shows.at(-1)?.sesno).toBe(10);
    expect(shows.at(-1)?.diffRows).toBe(1);

    frames.pinsChanged({ a: null, b: null });
    await settle();
    expect(shows.at(-1)?.diffRows).toBeUndefined();
  });
});

/** 子树差异摘要的样例：`loadUnits` 的单元来源 */
function summaryWith(
  groups: { unitRefno: string; added: number; deleted: number; modified: number }[],
  needsConfirm = false,
): ModelNodeDiffSummary {
  return {
    dbnum: 8000,
    refno: UNIT,
    noun: 'ZONE',
    scope: 'subtree' as ModelNodeDiffScope,
    a: 10,
    b: 15,
    units: { changed: groups.length, unchanged: 0, total: groups.length, complete: true },
    elements: { added: 0, deleted: 0, modified: 0, noop: 0 },
    groups: groups.map((group) => ({
      unitRefno: group.unitRefno,
      unitNoun: 'BRAN',
      unitName: group.unitRefno,
      counts: { added: group.added, deleted: group.deleted, modified: group.modified, noop: 0 },
      geometryChanged: true,
      rows: [],
      rowsTruncated: 0,
    })),
    needsConfirm,
    estimatedProjections: groups.length,
    confirmThresholdUnits: 2,
    warnings: [],
  };
}

describe('useVersionFrames：子树范围（Requirement 9.2、9.3、9.6、9.7、9.8）', () => {
  it('游标就是最新版：不装任何帧，角标「最新版本，无历史差异」', async () => {
    const { frames, calls, badges } = setup();
    await frames.enterBrowse(contextOf({ scope: 'subtree', cursor: 15, latest: 15, ordered: [10, 12, 15] }));

    expect(calls).toHaveLength(0);
    expect(badges.at(-1)).toContain('最新版本，无历史差异');
  });

  it('load：按差异摘要的单元逐个装入', async () => {
    const { frames, source, calls } = setup();
    (source.diffSummary as ReturnType<typeof vi.fn>).mockResolvedValue(summaryWith([
      { unitRefno: UNIT, added: 1, deleted: 0, modified: 0 },
    ]));
    await frames.enterBrowse(contextOf({ scope: 'subtree', cursor: 10, latest: 15 }));

    expect(source.diffSummary).toHaveBeenCalledWith(8000, UNIT, 10, 15, 'subtree');
    expect(calls.map((c) => c.sesno)).toEqual([10]);
  });

  it('confirm：置 pendingConfirm；取消不发请求，角标「未加载（已取消）」', async () => {
    const { frames, source, calls, badges } = setup();
    (source.diffSummary as ReturnType<typeof vi.fn>).mockResolvedValue(summaryWith(
      [1, 2, 3].map((i) => ({ unitRefno: `unit_${i}`, added: i, deleted: 0, modified: 0 })),
      true,
    ));
    await frames.enterBrowse(contextOf({ scope: 'subtree', cursor: 10, latest: 15, unitRefnos: [] }));

    expect(frames.pendingConfirm.value?.kind).toBe('confirm');
    expect(calls).toHaveLength(0);
    expect(badges.at(-1)).toContain('等待确认');

    frames.answerConfirm('cancel');
    expect(calls).toHaveLength(0);
    expect(badges.at(-1)).toContain('未加载（已取消）');
  });

  it('差异摘要失败：不发任何几何请求，记错误', async () => {
    const { frames, source, calls } = setup();
    (source.diffSummary as ReturnType<typeof vi.fn>).mockRejectedValue(
      new HistoryQueryError('HISTORY_QUERY_TIMEOUT', { status: 504, message: '查询超时' }),
    );
    await frames.enterBrowse(contextOf({ scope: 'subtree', cursor: 10, latest: 15 }));

    expect(calls).toHaveLength(0);
    expect(frames.tickStatus.value.get(10)).toBe('failed');
    expect(frames.errors.value[0]?.code).toBe('HISTORY_QUERY_TIMEOUT');
  });

  it('部分失败：成功单元照常显示，失败单元列出', async () => {
    const { frames, source } = setup({
      respond: (call) => (call.unitRefno === 'unit_2'
        ? Promise.reject(new HistoryQueryError('HISTORY_QUERY_TIMEOUT', { status: 504 }))
        : ok(call)),
    });
    (source.diffSummary as ReturnType<typeof vi.fn>).mockResolvedValue(summaryWith([
      { unitRefno: 'unit_1', added: 1, deleted: 0, modified: 0 },
      { unitRefno: 'unit_2', added: 1, deleted: 0, modified: 0 },
    ]));
    await frames.enterBrowse(contextOf({ scope: 'subtree', cursor: 10, latest: 15, unitRefnos: ['unit_1', 'unit_2'] }));

    expect(frames.errors.value).toEqual([{ sesno: 10, unitRefno: 'unit_2', code: 'HISTORY_QUERY_TIMEOUT', message: expect.any(String) }]);
    expect(frames.tickStatus.value.get(10)).toBe('failed');
  });

  it('子树单元回 304 但本地无几何：算失败，不当成功', async () => {
    // `fetchUnitAt` 只在缓存里没有这一帧时才发起，此时 304 没有可复用的本地几何。
    // 原实现 `if (result.kind !== 'ok') return` 把它当成功：`failed` 恒为 0，
    // 角标说「全部加载成功」而实际一帧都没装。
    const { frames, source } = setup({
      respond: (call) => Promise.resolve({
        kind: 'not-modified' as const,
        sesno: call.sesno,
        sessionTime: null,
        geometryKey: 'sha256:304',
      }),
    });
    (source.diffSummary as ReturnType<typeof vi.fn>).mockResolvedValue(summaryWith([
      { unitRefno: 'unit_1', added: 1, deleted: 0, modified: 0 },
    ]));
    await frames.enterBrowse(contextOf({ scope: 'subtree', cursor: 10, latest: 15, unitRefnos: ['unit_1'] }));

    expect(frames.errors.value).toHaveLength(1);
    expect(frames.errors.value[0]?.unitRefno).toBe('unit_1');
    expect(frames.errors.value[0]?.code).toBe('INVALID_RESPONSE');
    expect(frames.tickStatus.value.get(10)).toBe('failed');
  });
});

describe('useVersionFrames：旧服务端降级（Requirement 10.1、10.5、10.6）', () => {
  it('实时路由缺失：置 legacyFallback 并改走 loadVersion', async () => {
    const { frames, source, calls } = setup({
      respond: () => Promise.reject(new ModelVersionRouteUnavailableError('model/history/geometry')),
    });
    await frames.enterBrowse(contextOf());

    expect(frames.legacyFallback.value).toBe(true);
    expect(source.loadVersion).toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(frames.errors.value).toHaveLength(0);
  });

  it('非 404 错误不降级', async () => {
    const { frames, source } = setup({
      respond: () => Promise.reject(new HistoryQueryError('NETWORK', { message: '无法连接服务端' })),
    });
    await frames.enterBrowse(contextOf());

    expect(frames.legacyFallback.value).toBe(false);
    expect(source.loadVersion).not.toHaveBeenCalled();
    expect(frames.errors.value[0]?.code).toBe('NETWORK');
  });

  it('退出时清空缓存并还原', async () => {
    const { frames, api } = setup();
    await frames.enterBrowse(contextOf());
    expect(frames.debug.value.cacheKeys).toBe(1);

    await frames.exitBrowse();
    expect(frames.mode.value).toBe('idle');
    expect(frames.debug.value.cacheKeys).toBe(0);
    expect(api.browseExit).toHaveBeenCalled();
  });
});

describe('useVersionFrames：退出中止全部请求（Requirement 4.6）', () => {
  it('进行中的请求被 abort，不标失败', async () => {
    let signal!: AbortSignal;
    const { frames } = setup({
      respond: (call) => {
        signal = call.signal;
        return new Promise<HistoryGeometryResult>(() => undefined);
      },
    });
    void frames.enterBrowse(contextOf());
    await settle();
    await frames.exitBrowse();

    expect(signal.aborted).toBe(true);
    expect(frames.errors.value).toHaveLength(0);
  });

  it('子树请求也被 abort，且退出后不再落地', async () => {
    // `inFlight` 只装游标/预取请求，子树请求另记一份。原先 `exitBrowse` 只 abort `inFlight`，
    // 退出后子树请求继续跑，回来后 `commit` 把帧写进已清空的缓存。
    const signals: AbortSignal[] = [];
    const { frames, source } = setup({
      respond: (call) => {
        signals.push(call.signal);
        return new Promise<HistoryGeometryResult>(() => undefined);
      },
    });
    (source.diffSummary as ReturnType<typeof vi.fn>).mockResolvedValue(summaryWith([
      { unitRefno: 'unit_1', added: 1, deleted: 0, modified: 0 },
    ]));
    void frames.enterBrowse(contextOf({ scope: 'subtree', cursor: 10, latest: 15, unitRefnos: ['unit_1'] }));
    await settle();
    expect(signals.length).toBeGreaterThan(0);

    await frames.exitBrowse();

    expect(signals.every((s) => s.aborted)).toBe(true);
    expect(frames.errors.value).toHaveLength(0);
    expect(frames.debug.value.cacheKeys).toBe(0);
  });

  it('排队中的子树任务退出后不再发出，迟到的响应也不落地', async () => {
    // 并发上限 4：unit_1–4 立即返回，unit_5–8 挂起，unit_9–10 还在排队。
    // `exitBrowse` 逐帧 `await` 释放缓存时，排队任务会趁这几轮开跑；它们必须已经被中止。
    // 假数据源不理 signal，模拟「响应已在路上」：退出后放行的响应不得写进已清空的缓存。
    const hanging: (() => void)[] = [];
    const requestedAfterExit: string[] = [];
    let exiting = false;
    const { frames, source } = setup({
      respond: (call) => {
        if (exiting) requestedAfterExit.push(call.unitRefno);
        if (Number(call.unitRefno.split('_')[1]) <= 4) return ok(call);
        return new Promise<HistoryGeometryResult>((resolve) => {
          hanging.push(() => { void ok(call).then(resolve); });
        });
      },
    });
    (source.diffSummary as ReturnType<typeof vi.fn>).mockResolvedValue(summaryWith(
      Array.from({ length: 10 }, (_, i) => ({ unitRefno: `unit_${i + 1}`, added: 1, deleted: 0, modified: 0 })),
    ));
    void frames.enterBrowse(contextOf({ scope: 'subtree', cursor: 10, latest: 15, unitRefnos: ['unit_1'] }));
    for (let i = 0; i < 5; i += 1) await settle();
    expect(frames.debug.value.cacheKeys).toBe(4);
    expect(hanging).toHaveLength(4);

    exiting = true;
    await frames.exitBrowse();
    for (let i = 0; i < 5; i += 1) await settle();
    expect(requestedAfterExit).toEqual([]);

    for (const release of hanging) release();
    for (let i = 0; i < 5; i += 1) await settle();
    expect(frames.debug.value.cacheKeys).toBe(0);
    expect(frames.errors.value).toHaveLength(0);
  });
});

describe('useVersionFrames：结算只认发起请求的会话', () => {
  it('退出后立即重进：旧会话的结算不改写新会话的刻度、错误与角标', async () => {
    // 退出时缓存为空，`exitBrowse` 不经过任何 `await` 就做完；旧会话的 `loadUnits` 要再过几轮微任务
    // 才结算，那时新会话已把 `mode` 置回 `browse`。新会话的请求一律挂起，刻度应一直是「正在加载」。
    let reentered = false;
    const { frames, source, calls, badges } = setup({
      respond: (call) => (!reentered && call.unitRefno === 'unit_1'
        ? Promise.reject(new HistoryQueryError('NETWORK', { message: '无法连接服务端' }))
        : new Promise<HistoryGeometryResult>(() => undefined)),
    });
    (source.diffSummary as ReturnType<typeof vi.fn>).mockResolvedValue(summaryWith([
      { unitRefno: 'unit_1', added: 1, deleted: 0, modified: 0 },
      { unitRefno: 'unit_2', added: 1, deleted: 0, modified: 0 },
    ]));
    const context = contextOf({ scope: 'subtree', cursor: 10, latest: 15, unitRefnos: ['unit_1'] });
    void frames.enterBrowse(context);
    for (let i = 0; i < 3; i += 1) await settle();
    expect(calls.map((c) => c.unitRefno)).toEqual(['unit_1', 'unit_2']);

    await frames.exitBrowse();
    reentered = true;
    badges.length = 0;
    void frames.enterBrowse(context);
    expect(frames.tickStatus.value.get(10)).toBe('loading');

    for (let i = 0; i < 5; i += 1) await settle();
    expect(frames.tickStatus.value.get(10)).toBe('loading');
    expect(frames.errors.value).toEqual([]);
    expect(badges).toEqual([]);
  });

  it('没退出就重进：旧会话迟到的帧不记到新会话名下', async () => {
    // 不经 `exitBrowse` 就没有 abort。帧键按落地时 `ctx` 的 dbnum 算，旧会话（8000）的帧一旦落地
    // 就记成新会话（9000）的，还会被当成新会话游标那一版装进视口。
    const hanging: (() => void)[] = [];
    const { frames, source, shows } = setup({
      respond: (call) => new Promise<HistoryGeometryResult>((resolve) => {
        hanging.push(() => { void ok(call).then(resolve); });
      }),
    });
    (source.diffSummary as ReturnType<typeof vi.fn>).mockResolvedValue(summaryWith([
      { unitRefno: 'unit_1', added: 1, deleted: 0, modified: 0 },
    ]));
    void frames.enterBrowse(contextOf({ scope: 'subtree', cursor: 10, latest: 15, unitRefnos: ['unit_1'] }));
    for (let i = 0; i < 3; i += 1) await settle();
    void frames.enterBrowse(contextOf({ dbnum: 9000, scope: 'subtree', cursor: 10, latest: 15, unitRefnos: ['unit_1'] }));
    for (let i = 0; i < 3; i += 1) await settle();
    expect(hanging).toHaveLength(2);

    hanging[0]!();
    for (let i = 0; i < 5; i += 1) await settle();
    expect(frames.debug.value.cacheKeys).toBe(0);
    expect(shows).toEqual([]);
    expect(frames.tickStatus.value.get(10)).toBe('loading');
  });

  /** 差异摘要一律挂起，按调用顺序交出放行 / 驳回的把手 */
  function holdSummaries(source: ModelVersionSource) {
    const held: { resolve: (summary: ModelNodeDiffSummary) => void; reject: (error: unknown) => void }[] = [];
    (source.diffSummary as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise<ModelNodeDiffSummary>((resolve, reject) => {
      held.push({ resolve, reject });
    }));
    return held;
  }

  it('差异摘要晚到、那时已退出又重进：确认框与角标不落到新会话', async () => {
    const { frames, source, calls, badges } = setup();
    const held = holdSummaries(source);
    const context = contextOf({ scope: 'subtree', cursor: 10, latest: 15, unitRefnos: [] });
    void frames.enterBrowse(context);
    for (let i = 0; i < 3; i += 1) await settle();
    await frames.exitBrowse();
    void frames.enterBrowse(context);
    expect(held).toHaveLength(2);
    badges.length = 0;

    held[0]!.resolve(summaryWith(
      [1, 2, 3].map((i) => ({ unitRefno: `unit_${i}`, added: i, deleted: 0, modified: 0 })),
      true,
    ));
    for (let i = 0; i < 3; i += 1) await settle();

    expect(frames.pendingConfirm.value).toBeNull();
    expect(badges).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('差异摘要失败晚到、那时已退出又重进：不改写新会话的刻度与错误', async () => {
    const { frames, source } = setup();
    const held = holdSummaries(source);
    const context = contextOf({ scope: 'subtree', cursor: 10, latest: 15, unitRefnos: ['unit_1'] });
    void frames.enterBrowse(context);
    for (let i = 0; i < 3; i += 1) await settle();
    await frames.exitBrowse();
    void frames.enterBrowse(context);
    expect(held).toHaveLength(2);

    held[0]!.reject(new HistoryQueryError('HISTORY_QUERY_TIMEOUT', { status: 504, message: '查询超时' }));
    for (let i = 0; i < 3; i += 1) await settle();

    expect(frames.tickStatus.value.get(10)).toBe('loading');
    expect(frames.errors.value).toEqual([]);
  });
});

describe('useVersionFrames：子树批次结算前游标移走', () => {
  it('旧批次失败只记在发起时那一版：新游标的刻度仍是「加载中」，也不打「加载失败」角标', async () => {
    // 游标 10 那批还在路上就移到 12；12 自己那批一直挂着，10 那批随后失败。
    let failA!: () => void;
    const { frames, source, calls, badges } = setup({
      respond: (call) => (call.sesno === 10
        ? new Promise<HistoryGeometryResult>((_resolve, reject) => {
          failA = () => reject(new HistoryQueryError('NETWORK', { message: '无法连接服务端' }));
        })
        : new Promise<HistoryGeometryResult>(() => undefined)),
    });
    (source.diffSummary as ReturnType<typeof vi.fn>).mockResolvedValue(summaryWith([
      { unitRefno: 'unit_1', added: 1, deleted: 0, modified: 0 },
    ]));
    void frames.enterBrowse(contextOf({ scope: 'subtree', cursor: 10, latest: 15, unitRefnos: ['unit_1'] }));
    for (let i = 0; i < 3; i += 1) await settle();
    frames.cursorChanged(12, 'click');
    for (let i = 0; i < 3; i += 1) await settle();
    expect(calls.map((c) => c.sesno)).toEqual([10, 12]);

    failA();
    for (let i = 0; i < 5; i += 1) await settle();

    expect(frames.errors.value.map((entry) => entry.sesno)).toEqual([10]);
    expect(frames.tickStatus.value.get(10)).toBe('failed');
    expect(frames.tickStatus.value.get(12)).toBe('loading');
    expect(badges.filter((text) => text.includes('加载失败'))).toEqual([]);
  });

  it('待确认挂着时游标移走：确认框作废、那一格不再「加载中」，再答「全部装」也不按新游标发请求', async () => {
    const { frames, source, calls } = setup();
    (source.diffSummary as ReturnType<typeof vi.fn>).mockImplementation(
      async (_dbnum: number, _refno: string, a: number) => (a === 10
        ? summaryWith([1, 2, 3].map((i) => ({ unitRefno: `unit_${i}`, added: i, deleted: 0, modified: 0 })), true)
        : new Promise<ModelNodeDiffSummary>(() => undefined)),
    );
    await frames.enterBrowse(contextOf({ scope: 'subtree', cursor: 10, latest: 15, unitRefnos: [] }));
    expect(frames.pendingConfirm.value?.kind).toBe('confirm');
    expect(frames.tickStatus.value.get(10)).toBe('loading');

    frames.cursorChanged(12, 'click');
    expect(frames.pendingConfirm.value).toBeNull();
    expect(frames.tickStatus.value.has(10)).toBe(false);

    frames.answerConfirm('all');
    for (let i = 0; i < 3; i += 1) await settle();
    expect(calls).toEqual([]);
  });

  it('差异摘要回来时游标已移走：不置确认框、不打角标，那一格的「加载中」摘掉', async () => {
    const held: ((summary: ModelNodeDiffSummary) => void)[] = [];
    const { frames, source, calls, badges } = setup();
    (source.diffSummary as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise<ModelNodeDiffSummary>((resolve) => {
      held.push(resolve);
    }));
    void frames.enterBrowse(contextOf({ scope: 'subtree', cursor: 10, latest: 15, unitRefnos: [] }));
    for (let i = 0; i < 3; i += 1) await settle();
    frames.cursorChanged(12, 'click');
    expect(held).toHaveLength(2);
    badges.length = 0;

    held[0]!(summaryWith([1, 2, 3].map((i) => ({ unitRefno: `unit_${i}`, added: i, deleted: 0, modified: 0 })), true));
    for (let i = 0; i < 3; i += 1) await settle();

    expect(frames.pendingConfirm.value).toBeNull();
    expect(frames.tickStatus.value.has(10)).toBe(false);
    expect(frames.tickStatus.value.get(12)).toBe('loading');
    expect(badges).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('排队的任务在游标移走后才开跑：仍按发起时那一版取', async () => {
    // 并发上限 4：unit_1–4 先发、挂着，unit_5–6 排队；游标移到 12 之后放行 unit_1，unit_5 才开跑。
    const hanging = new Map<string, () => void>();
    const { frames, source, calls } = setup({
      respond: (call) => new Promise<HistoryGeometryResult>((resolve) => {
        hanging.set(`${call.unitRefno}@${call.sesno}`, () => { void ok(call).then(resolve); });
      }),
    });
    (source.diffSummary as ReturnType<typeof vi.fn>).mockImplementation(
      async (_dbnum: number, _refno: string, a: number) => (a === 10
        ? summaryWith(Array.from({ length: 6 }, (_, i) => ({ unitRefno: `unit_${i + 1}`, added: 1, deleted: 0, modified: 0 })))
        : new Promise<ModelNodeDiffSummary>(() => undefined)),
    );
    void frames.enterBrowse(contextOf({ scope: 'subtree', cursor: 10, latest: 15, unitRefnos: ['unit_1'] }));
    for (let i = 0; i < 3; i += 1) await settle();
    expect(calls.map((c) => `${c.unitRefno}@${c.sesno}`)).toEqual(['unit_1@10', 'unit_2@10', 'unit_3@10', 'unit_4@10']);

    frames.cursorChanged(12, 'click');
    hanging.get('unit_1@10')!();
    for (let i = 0; i < 3; i += 1) await settle();

    expect(calls.slice(4).map((c) => `${c.unitRefno}@${c.sesno}`)).toEqual(['unit_5@10']);
  });
});
