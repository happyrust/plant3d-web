import { describe, expect, it, vi } from 'vitest';

import { createGenModelV1PbsSource, type PbsApi } from './pbsSource';

import { GenModelV1ApiError } from '@/api/genModelV1Api';

const element = {
  id: 'pbs:24381_145018',
  name: '/1RX-PIPE-001',
  noun: 'BRAN',
  refno: '24381/145018',
  children_cnt: 2,
  element_cnt: 5,
  kind: 'element' as const,
};

function apiWith(overrides: Partial<PbsApi>): PbsApi {
  return {
    roots: vi.fn(async () => ({ nodes: [] })),
    children: vi.fn(async () => ({ nodes: [] })),
    ancestors: vi.fn(async () => ({ path: [] })),
    refnos: vi.fn(async () => ({ node: 'pbs:0', refnos: [] })),
    ...overrides,
  };
}

describe('gen-model-v1 PbsSource', () => {
  it('把服务端节点译成端口形状：refno 归一 a_b，children_cnt → childrenCount，element_cnt → elementCount', async () => {
    const source = createGenModelV1PbsSource(apiWith({ children: vi.fn(async () => ({ nodes: [element] })) }));
    await expect(source.children('pbs:9')).resolves.toEqual({
      nodes: [
        {
          id: 'pbs:24381_145018',
          name: '/1RX-PIPE-001',
          noun: 'BRAN',
          refno: '24381_145018',
          childrenCount: 2,
          elementCount: 5,
          kind: 'element',
        },
      ],
      rebuilding: false,
    });
  });

  it('旧版后端没给 element_cnt：elementCount 是 null，不当成 0', async () => {
    const { element_cnt: _dropped, ...legacy } = element;
    const source = createGenModelV1PbsSource(apiWith({ roots: vi.fn(async () => ({ nodes: [legacy] })) }));
    const { nodes } = await source.roots();
    expect(nodes[0]?.elementCount).toBeNull();
  });

  it('重建中的标记带给调用方', async () => {
    const source = createGenModelV1PbsSource(apiWith({ roots: vi.fn(async () => ({ nodes: [], rebuilding: true })) }));
    await expect(source.roots()).resolves.toEqual({ nodes: [], rebuilding: true });
  });

  it('构件不在 PBS 树里（404）回空路径，其余错误原样抛', async () => {
    const notFound = new GenModelV1ApiError({ code: 'not_found', status: 404, message: 'x', path: '/api/v1/pbs/ancestors' });
    const source = createGenModelV1PbsSource(apiWith({ ancestors: vi.fn(async () => Promise.reject(notFound)) }));
    await expect(source.ancestors('24381_145018')).resolves.toEqual({ path: [], rebuilding: false });

    const internal = new GenModelV1ApiError({ code: 'internal', status: 500, message: 'x', path: '/api/v1/pbs/ancestors' });
    const failing = createGenModelV1PbsSource(apiWith({ ancestors: vi.fn(async () => Promise.reject(internal)) }));
    await expect(failing.ancestors('24381_145018')).rejects.toBe(internal);
  });

  it('节点下的 refno 归一成 a_b；节点不在树里（404）回空清单，重建中带标记', async () => {
    const refnos = vi.fn(async () => ({ node: 'pbs:9001', refnos: ['24383/300', '24383_301'], count: 2 }));
    const source = createGenModelV1PbsSource(apiWith({ refnos }));
    await expect(source.refnos('pbs:9001')).resolves.toEqual({ refnos: ['24383_300', '24383_301'], rebuilding: false });
    expect(refnos).toHaveBeenCalledWith('pbs:9001', { signal: undefined });

    const notFound = new GenModelV1ApiError({ code: 'not_found', status: 404, message: 'x', path: '/api/v1/pbs/refnos' });
    const gone = createGenModelV1PbsSource(apiWith({ refnos: vi.fn(async () => Promise.reject(notFound)) }));
    await expect(gone.refnos('pbs:1')).resolves.toEqual({ refnos: [], rebuilding: false });

    const rebuilding = createGenModelV1PbsSource(apiWith({ refnos: vi.fn(async () => ({ node: 'pbs:1', refnos: [], rebuilding: true })) }));
    await expect(rebuilding.refnos('pbs:1')).resolves.toEqual({ refnos: [], rebuilding: true });
  });
});
