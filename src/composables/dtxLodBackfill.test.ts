import { readFileSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BufferAttribute, BufferGeometry, Matrix4 } from 'three';

import {
  backfillDtxLod1Geometries as load, configureDtxLod1Backfill as configure, resetDtxLod1,
} from './dtxLodBackfill';

import { DTXLayer } from '@/utils/three/dtx';

vi.mock('@/model-source', () => ({
  getModelSource: () => ({ meshes: { lod1MeshUrl: (key: string) => '/meshes/' + key + '.mesh?lod=1' } }),
}));

const bytes = readFileSync('src/fixtures/meshes/3.mesh');
const success = () => new Response(new Uint8Array(bytes));
function fine(n = 3000) {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(n * 9), 3));
  return g;
}
const layers: DTXLayer[] = [];
function layer(...keys: string[]) {
  const l = new DTXLayer({ maxVertices: 4096, maxIndices: 4096, maxObjects: 32 });
  for (const k of keys) {
    l.addGeometry(k, fine());
    l.addObject(k, k, new Matrix4());
  }
  l.compile();
  layers.push(l);
  return l;
}

describe('粗网格按来源调度', () => {
  beforeEach(() => { vi.useFakeTimers(); configure({ enabled: true }); });
  afterEach(() => {
    configure({ enabled: false });
    resetDtxLod1();
    for (const l of layers.splice(0)) l.dispose();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('跨图层已知支持，六次单键缺失不阻断有效副本，五分钟后可以再查', async () => {
    let ready = false;
    const f = vi.fn(async (url: string) => ready || url.includes('ok')
      ? success() : new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', f);
    expect((await load(layer('ok1')))?.installed).toBe(1);
    const l = layer('a', 'b', 'c', 'd', 'e', 'f');
    expect((await load(l))?.missing).toBe(6);
    expect((await load(layer('ok2')))?.installed).toBe(1);
    expect(await load(l)).toBeNull();
    ready = true;
    await vi.advanceTimersByTimeAsync(300_001);
    expect((await load(l))?.installed).toBe(6);
  });

  it('未知来源暂停后换键探测并自动恢复', async () => {
    const f = vi.fn(async (url: string) => url.includes('/yes') ? success() : new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', f);
    const l = layer(...Array.from({ length: 12 }, (_, i) => 'a' + i), 'yes');
    await load(l);
    const tried = f.mock.calls.length;
    expect(tried).toBeLessThan(13);
    expect(l.hasLod1Geometry('yes')).toBe(false);
    await vi.advanceTimersByTimeAsync(30_310);
    expect(l.hasLod1Geometry('yes')).toBe(true);
    expect(f.mock.calls).toHaveLength(13);
  });

  it('临时错误退避后至多再试两次，其他键能继续', async () => {
    let calls = 0;
    const f = vi.fn(async (url: string) => {
      if (url.includes('offline')) throw new TypeError('offline');
      return calls++ === 0 ? new Response(null, { status: 503 }) : success();
    });
    vi.stubGlobal('fetch', f);
    const l = layer('offline', 'busy');
    await load(l);
    expect(f).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(l.hasLod1Geometry('busy')).toBe(true);
    expect(f).toHaveBeenCalledTimes(5);
  });

  it('同键只取一次、来源共用六个名额，释放一层不影响另一层', async () => {
    let active = 0;
    let peak = 0;
    const f = vi.fn(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 10));
      active--;
      return success();
    });
    vi.stubGlobal('fetch', f);
    const a = layer('share', 'a', 'b', 'c', 'd', 'e');
    const b = layer('share', 'z', 'y', 'x', 'w', 'v');
    const task = Promise.all([load(a), load(b)]);
    a.dispose();
    await vi.advanceTimersByTimeAsync(80);
    const [one, two] = await task;
    expect(one).toBeNull();
    expect(two?.installed).toBe(6);
    expect(peak).toBeLessThanOrEqual(6);
    expect(f.mock.calls).toHaveLength(11);
  });

  it.each(['dispose', 'replace', 'project', 'disable'])('迟到回包不会修改失效图层或缓存 %s', async mode => {
    let send!: (response: Response) => void;
    let signal: AbortSignal | undefined;
    const f = vi.fn((_url: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      return new Promise<Response>(resolve => { send = resolve; });
    });
    vi.stubGlobal('fetch', f);
    const l = layer('a');
    const compile = vi.spyOn(l, 'recompile');
    const task = load(l);
    if (mode === 'replace') l.replaceGeometry('a', fine(3001));
    if (mode === 'dispose') l.dispose();
    if (mode === 'project') configure({ enabled: true, project: 'other' });
    if (mode === 'disable') configure({ enabled: false });
    expect(signal?.aborted).toBe(true);
    send(success());
    await task;
    expect(compile).not.toHaveBeenCalled();
    expect(l.hasLod1Geometry('a')).toBe(false);
  });

  it('无多段绘制能力时不发请求', async () => {
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    configure({ enabled: true, supported: false });
    expect(await load(layer('a'))).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });

  it('损坏副本不会触发重编译，原网格继续可用', async () => {
    const orig = layer('corrupt');
    const compile = vi.spyOn(orig, 'recompile');
    const original = orig.lodOriginal('corrupt');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>unavailable</html>')));
    expect((await load(orig))?.installed).toBe(0);
    expect(compile).not.toHaveBeenCalled();
    expect(orig.lodOriginal('corrupt')).toBe(original);
    expect(orig.hasLod1Geometry('corrupt')).toBe(false);
  });

  it('更换来源后同键重新取数，旧来源的缺失不会沿用', async () => {
    const f = vi.fn().mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(success());
    vi.stubGlobal('fetch', f);
    configure({ enabled: true, project: 'first' });
    const first = layer('same');
    expect((await load(first))?.missing).toBe(1);
    expect(await load(first)).toBeNull();
    configure({ enabled: true, project: 'second' });
    expect((await load(layer('same')))?.installed).toBe(1);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('队列按当前视图优先选择可见的网格，隐藏键最后补拉', async () => {
    const l = layer('hidden', 'visible');
    l.setObjectVisible('hidden', false);
    const f = vi.fn(async () => success());
    vi.stubGlobal('fetch', f);
    expect((await load(l))?.installed).toBe(2);
    expect(f.mock.calls[0]).toEqual([expect.stringContaining('visible.mesh'), expect.anything()]);
  });
});
