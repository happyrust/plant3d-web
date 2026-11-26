import { describe, expect, it, vi } from 'vitest';

import { GenModelV1ApiError } from './genModelV1Api';
import {
  genModelV1PbsAncestors,
  genModelV1PbsChildren,
  genModelV1PbsRebuild,
  genModelV1PbsRefnos,
  genModelV1PbsRoots,
  pbsRebuildErrorText,
} from './genModelV1PbsApi';

const BASE = 'http://gm.test:8022';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function requestOf(fetchImpl: ReturnType<typeof vi.fn<typeof fetch>>): { url: URL; method: string } {
  const call = fetchImpl.mock.calls[0];
  if (!call) throw new Error('fetch 没被调用');
  const [input, init] = call;
  return { url: new URL(String(input)), method: init?.method ?? 'GET' };
}

describe('PBS 树接口', () => {
  it('roots 打 GET /api/v1/pbs/roots，重建中的标记原样带回', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(200, { nodes: [], rebuilding: true }));
    await expect(genModelV1PbsRoots({ fetchImpl, baseUrl: BASE })).resolves.toEqual({ nodes: [], rebuilding: true });
    const { url, method } = requestOf(fetchImpl);
    expect(url.pathname).toBe('/api/v1/pbs/roots');
    expect(method).toBe('GET');
  });

  it('children 把 parent 放进查询串', async () => {
    const node = { id: 'pbs:7', name: '一号机组', noun: null, refno: null, children_cnt: 3, kind: 'fixed' };
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(200, { nodes: [node] }));
    await expect(genModelV1PbsChildren('pbs:0', { fetchImpl, baseUrl: BASE })).resolves.toEqual({ nodes: [node] });
    const { url } = requestOf(fetchImpl);
    expect(url.pathname).toBe('/api/v1/pbs/children');
    expect(url.searchParams.get('parent')).toBe('pbs:0');
  });

  it('ancestors 把本仓的 a_b 写成 gen-model 的 a/b', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(200, { path: [] }));
    await genModelV1PbsAncestors('24381_145018', { fetchImpl, baseUrl: BASE });
    const { url } = requestOf(fetchImpl);
    expect(url.pathname).toBe('/api/v1/pbs/ancestors');
    expect(url.searchParams.get('refno')).toBe('24381/145018');
  });

  it('refnos 把节点 id 放进查询串', async () => {
    const body = { node: 'pbs:9001', refnos: ['24383_300', '24383_301'], count: 2, rebuilding: false };
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(200, body));
    await expect(genModelV1PbsRefnos('pbs:9001', { fetchImpl, baseUrl: BASE })).resolves.toEqual(body);
    const { url, method } = requestOf(fetchImpl);
    expect(url.pathname).toBe('/api/v1/pbs/refnos');
    expect(url.searchParams.get('node')).toBe('pbs:9001');
    expect(method).toBe('GET');
  });

  it('rebuild 打 POST；409 updating 抛带 code 的错误', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(409, { code: 'updating', message: 'PBS 树正在重建', detail: null }),
    );
    await expect(genModelV1PbsRebuild({ fetchImpl, baseUrl: BASE })).rejects.toMatchObject({
      code: 'updating',
      status: 409,
    });
    const { url, method } = requestOf(fetchImpl);
    expect(url.pathname).toBe('/api/v1/pbs/rebuild');
    expect(method).toBe('POST');
  });

  it('rebuild 202 回执原样交给调用方', async () => {
    const accepted = { status: 'accepted', phase: 'clear', progress_in: '/api/v1/health -> pbs' };
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(202, accepted));
    await expect(genModelV1PbsRebuild({ fetchImpl, baseUrl: BASE })).resolves.toEqual(accepted);
  });
});

describe('pbsRebuildErrorText', () => {
  const error = (code: string, message: string) =>
    new GenModelV1ApiError({ code, status: 409, message, path: '/api/v1/pbs/rebuild' });

  it('updating 给固定文案', () => {
    expect(pbsRebuildErrorText(error('updating', 'whatever'))).toBe('已有一趟 PBS 重建在跑');
  });

  it('其余优先用服务端的 message', () => {
    expect(pbsRebuildErrorText(error('resource_missing', '缺 resource/ssc_level.xlsx'))).toBe('缺 resource/ssc_level.xlsx');
    expect(pbsRebuildErrorText(error('unsupported', ''))).toBe('这个后端不支持 PBS 重建');
  });

  it('不是接口错误就用它自己的话', () => {
    expect(pbsRebuildErrorText(new Error('boom'))).toBe('boom');
  });
});
