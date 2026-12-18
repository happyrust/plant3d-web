import { afterEach, describe, expect, it, vi } from 'vitest';

import { previewMbdObject } from './mbdV2Api';

const version = { dbnum: 2, sesno: 5, databases: [{ dbnum: 2, sesno: 5, db_type: 'DESI' }] };
afterEach(() => vi.unstubAllGlobals());
describe('标注重算', () => {
  it('只读 POST 传递米制设计基准点及源版本，不回退到自动管道接口', async () => {
    const fetch = vi.fn(async (_url: string, _options: RequestInit) =>
      new Response(JSON.stringify({ code: 'conflict', message: 'changed' }), { status: 409 }));
    vi.stubGlobal('fetch', fetch);
    const input = { source_version: version, base_point_design_m: [2.1, 3.2, 1] as const, wall_refnos: ['9_4'] };
    const response = await previewMbdObject('9_2', input);
    expect(response).toMatchObject({ ok: false, error: expect.stringContaining('版本') });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, options] = fetch.mock.calls[0]!;
    expect(url).toMatch(/\/api\/mbd\/v2\/object\/9_2\/preview$/);
    expect(options.method).toBe('POST');
    expect(JSON.parse(String(options.body))).toEqual(input);
  });
  it('无效的重算结果按 V2 拒收', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"primitives":[{}]}', { status: 200 })));
    expect((await previewMbdObject('9_2', { source_version: version })).ok).toBe(false);
  });
});
