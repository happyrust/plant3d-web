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
