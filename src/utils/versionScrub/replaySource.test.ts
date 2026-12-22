import { describe, expect, it, vi } from 'vitest';

import { changesBetween, ConfirmReplay, ReplaySource } from './replaySource';

import type { HistoryManifest, HistoryManifestRequest, ModelVersionSource } from '@/model-source/ports';

const target = { dbnum: 8000, refno: '24384_22399', leaf: false };
const unit = (key: number, owner = '24384_11') => ({
  unitRefno: '24384_' + key, noun: 'BRAN', owner, reuseBase: true,
});
function fixture() {
  const historyManifest = vi.fn(async (req: HistoryManifestRequest): Promise<HistoryManifest> => ({
    ...req, user: '', comment: '', sessionTime: null, revision: 'r1', exists: true,
    units: req.sesno === 5 ? [unit(10), unit(20)] : [unit(10)], confirmThreshold: 20,
  }));
  const queryHistoryGeometry = vi.fn(async ({ unitRefno, sesno }: { unitRefno: string; sesno: number }) => ({
    kind: 'ok', sesno, geometryKey: unitRefno, geometry: {
      geometryKey: unitRefno, refnos: [unitRefno], entries: new Map([[unitRefno, [{ geo_hash: unitRefno }]]]),
      release: vi.fn(),
    },
  }));
  const source = new ReplaySource({ historyManifest, queryHistoryGeometry } as unknown as ModelVersionSource, target);
  const load = (sesno: number, base: Awaited<ReturnType<typeof source.load>> | null = null) =>
    source.load(sesno, base, new AbortController().signal, vi.fn());
  return { source, load, historyManifest, queryHistoryGeometry };
}

describe('完整历史回放', () => {
  it('同一个单元内只显示目标分支的历史成员，拒绝错版层级和复用上帧的成员集合', async () => {
    const { historyManifest } = fixture();
    const child = (refno: string, parent: string | null) => ({ refno, parent, name: null, noun: 'BOX', unit: '24384_10' });
    const historyTree = vi.fn(async ({ sesno }: { sesno: number }) => ({
      ...target, sesno, revision: 'r1', previous: sesno - 1,
      nodes: [child(target.refno, null), child(sesno === 6 ? '24384_1' : '24384_2', target.refno)], changes: [],
    }));
    const queryHistoryGeometry = vi.fn(async ({ sesno }: { sesno: number }) => ({
      kind: 'ok', sesno, geometry: { entries: new Map([['24384_1', []], ['24384_2', []]]), refnos: [], geometryKey: 'same' },
    }));
    const source = new ReplaySource({ historyManifest, historyTree, queryHistoryGeometry } as unknown as ModelVersionSource,
      { ...target, withinUnit: true });
    const signal = new AbortController().signal;
    const first = await source.load(6, null, signal, vi.fn());
    const second = await source.load(7, first, signal, vi.fn());
    expect(first.units.get('24384_10')?.geometry.refnos).toEqual(['24384_1']);
    expect(second.units.get('24384_10')?.geometry.refnos).toEqual(['24384_2']);
    expect(source.detail(second).units[0]?.geometryKey).toBeNull();
    expect(queryHistoryGeometry).toHaveBeenCalledTimes(1);
    expect(second.metrics?.reused).toBe(1);
    expect(first.units.get('24384_10')?.geometry.refnos).toEqual(['24384_1']);
    historyTree.mockResolvedValueOnce({ ...await historyTree({ sesno: 8 }), revision: 'old' });
    await expect(source.load(8, second, signal, vi.fn())).rejects.toThrow('历史层级');
    expect(source.cached).toBe(2);
  });

  it('最新帧仍以历史清单为准，撤下移走的单元，复用未变几何并绑定新会话', async () => {
    const { source, load, queryHistoryGeometry } = fixture();
    const a = await load(5);
    const b = await load(645, a);
    expect(queryHistoryGeometry).toHaveBeenCalledTimes(2);
    expect(source.detail(b)).toMatchObject({ sesno: 645, units: [{ unitRefno: '24384_10' }] });
    expect(changesBetween(a, b)).toMatchObject({ deleted: 1, added: 0, modified: 0 });
    expect(changesBetween(b, a)).toMatchObject({ added: 1, deleted: 0 });
    const view = source.compare(a, b, 'SITE');
    expect(view.units[1]?.after.version.impactKind).toBe('tombstone');
    expect(view.units[0]?.after.version.sesno).toBe(645);
  });
  it('改挂时拒绝沿用旧属主，跨数据版本停止回放', async () => {
    const { load, historyManifest, queryHistoryGeometry } = fixture();
    const base = await load(5);
    historyManifest.mockResolvedValueOnce({ ...base.manifest, sesno: 6, units: [unit(10,'24384_99')] });
    await load(6, base);
    expect(queryHistoryGeometry).toHaveBeenCalledTimes(3);
    historyManifest.mockResolvedValueOnce({ ...base.manifest, sesno: 7, revision: 'r2' });
    await expect(load(7, base)).rejects.toThrow('数据版本');
  });
  it('真实空场景不会借用上一帧，查询一半取消不得写入候选缓存', async () => {
    const { source, historyManifest, load, queryHistoryGeometry } = fixture();
    const frame = await load(5);
    historyManifest.mockResolvedValueOnce({ ...frame.manifest, sesno: 8, units: [], exists: false });
    expect((await load(8,frame)).units.size).toBe(0);
    const c = new AbortController();
    const real = queryHistoryGeometry.getMockImplementation()!;
    queryHistoryGeometry.mockImplementationOnce(async req => { c.abort(); return real(req); });
    await expect(source.load(9, null, c.signal, vi.fn())).rejects.toMatchObject({ name: 'AbortError' });
    expect(source.cached).toBe(2);
    source.clear();
    expect(source.cached).toBe(0);
  });
  it('大帧确认复用已读清单，跨基准帧请求不复用失效建议', async () => {
    const { source, load, historyManifest } = fixture();
    const base = await load(5);
    const pending = { ...base.manifest, sesno: 11, units: Array.from({ length: 24 }, (_, i) => unit(i + 100)) };
    historyManifest.mockResolvedValueOnce(pending);
    await expect(source.load(11, base, new AbortController().signal, vi.fn(), true)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(load(11, base)).rejects.toBeInstanceOf(ConfirmReplay);
    source.confirm();
    const frame = await load(11, base);
    expect(historyManifest).toHaveBeenCalledTimes(2);
    expect(frame.metrics).toMatchObject({ manifestHit: true, requested: 24 });
    historyManifest.mockResolvedValueOnce({ ...pending, sesno: 12 });
    await expect(source.load(12, base, new AbortController().signal, vi.fn(), true)).rejects.toMatchObject({ name: 'AbortError' });
    expect((await load(12, frame)).metrics?.manifestHit).toBe(false);
    expect(historyManifest).toHaveBeenCalledTimes(4);
  });

  it('同一回放的大批次只确认一次，按并发上限调度，缓存有界', async () => {
    const { source, historyManifest, load, queryHistoryGeometry } = fixture();
    const initial = await historyManifest({ ...target, sesno: 1 });
    historyManifest.mockImplementation(async req => ({ ...initial, sesno: req.sesno,
      units: Array.from({ length: 21 }, (_, i) => unit(i + 1)) }));
    await expect(load(1)).rejects.toBeInstanceOf(ConfirmReplay);
    expect(queryHistoryGeometry).not.toHaveBeenCalled();
    source.confirm();
    const real = queryHistoryGeometry.getMockImplementation()!;
    let running = 0, peak = 0;
    queryHistoryGeometry.mockImplementation(async req => {
      peak = Math.max(peak, ++running);
      const res = await real(req);
      running--;
      return res;
    });
    for (let i=1; i<=8; i++) await load(i);
    expect(peak).toBe(4);
    expect(source.cached).toBeLessThanOrEqual(5);
  });
});

it('跨库对齐后，几何及属性使用真实库号、保存与来源版本', async () => {
  const pin = { dbnum: 7999, sesno: 6, revision: 'r7999' };
  const other = '24383_10';
  const geo = vi.fn().mockResolvedValue({ kind: 'ok', sesno: 6,
    geometry: { entries: new Map(), refnos: [], release: vi.fn() } });
  const attributes = vi.fn().mockResolvedValue({ sesno: 6, exists: true, noun: 'EQUI', attributes: [] });
  const source = new ReplaySource({
    historyManifest: async () => ({ ...target, sesno: 15, revision: 'r8000', exists: true,
      units: [{ ...unit(10), unitRefno: other, sourcePin: pin }], confirmThreshold: 20 }),
    historyTree: async () => ({ ...target, sesno: 15, revision: 'r8000', previous: 14,
      nodes: [{ refno: other, sourcePin: pin, unit: other }], changes: [] }),
    queryHistoryGeometry: geo, attributesAtSesno: attributes,
  } as unknown as ModelVersionSource, target);
  const signal = new AbortController().signal;
  const frame = await source.load(15, null, signal, vi.fn());
  expect(geo).toHaveBeenCalledWith({ dbnum: 7999, sesno: 6, unitRefno: other }, expect.objectContaining({ manifestRevision: 'r7999' }));
  await source.detail(frame).attributesAt!(other, signal);
  expect(attributes).toHaveBeenCalledWith({ dbnum: 7999, sesno: 6, refno: other, manifestRevision: 'r7999' }, { signal });
});
describe('初次渐进几何', () => {
  it('确认前零请求，分批交付一次且只缓存完整结果，后续切换不分批', async () => {
    const { source, historyManifest, queryHistoryGeometry } = fixture();
    const initial = await historyManifest({ ...target, sesno: 1 });
    historyManifest.mockImplementation(async req => ({ ...initial, sesno: req.sesno,
      units: Array.from({ length: 53 }, (_, i) => ({ ...unit(i + 200), reuseBase: false })) }));
    const signal = new AbortController().signal;
    const emitted: string[] = [];
    const batch = vi.fn(async (part: { units: Map<string, unknown> }) => {
      expect(source.cached).toBe(0);
      emitted.push(...part.units.keys());
    });
    await expect(source.load(1, null, signal, vi.fn(), false, batch)).rejects.toBeInstanceOf(ConfirmReplay);
    expect(queryHistoryGeometry).not.toHaveBeenCalled();
    source.confirm();
    const shown = await source.load(1, null, signal, vi.fn(), false, batch);
    expect(shown.metrics?.batches).toBeGreaterThan(1);
    expect(new Set(emitted)).toEqual(new Set(shown.units.keys()));
    expect(emitted).toHaveLength(53);
    expect(queryHistoryGeometry).toHaveBeenCalledTimes(53);
    batch.mockClear();
    await source.load(2, shown, signal, vi.fn(), false, batch);
    expect(batch).not.toHaveBeenCalled();
  });
  it('首批取消时没有完整缓存和后续请求', async () => {
    const { source, historyManifest, queryHistoryGeometry } = fixture();
    const initial = await historyManifest({ ...target, sesno: 1 });
    historyManifest.mockResolvedValue({ ...initial, sesno: 1, units: Array.from({ length: 53 }, (_, i) => unit(i + 1)) });
    source.confirm();
    const controller = new AbortController();
    const batch = vi.fn(async () => controller.abort());
    await expect(source.load(1, null, controller.signal, vi.fn(), false, batch)).rejects.toMatchObject({ name: 'AbortError' });
    expect(source.cached).toBe(0);
    expect(batch).toHaveBeenCalledOnce();
    expect(queryHistoryGeometry.mock.calls.length).toBeLessThan(53);
  });
});
