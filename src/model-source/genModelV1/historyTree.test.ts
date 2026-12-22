import { describe, expect, it, vi } from 'vitest';

import { createGenModelV1ModelVersionSource } from './versionSource';

import type { GenModelV1VersionApi } from './versionSource';

const request = { dbnum: 8000, refno: '24384_1', sesno: 1219, revision: 'r1' };
const root = { refno: '24384/1', parent: null, noun: 'SITE', unit: null, name: '/ROOT' };
const child = { refno: '24384/2', parent: '24384/1', noun: 'EQUI', unit: '24384/2', name: null };
const moved = { refno: '24384/3', noun: 'BOX', name: '/POST', before_owner: '24384/2', after_owner: '24384/9', kind: 'left' };
const data = { ...request, nodes: [root, child], changes: [moved], previous: 1218 };
const fixture = (patch: object = {}) => {
  const historyTree = vi.fn().mockResolvedValue({ ...data, ...patch });
  const source = createGenModelV1ModelVersionSource({ historyTree } as unknown as GenModelV1VersionApi);
  return { historyTree, get: (signal = new AbortController().signal) => source.historyTree!(request, signal) };
};

describe('历史层级按会话校验', () => {
  it('读取旧归属与新归属，迁出的对象只出现在变更中', async () => {
    const { get, historyTree } = fixture();
    const tree = await get();
    expect(tree.previous).toBe(1218);
    expect(tree.nodes.map(n => n.refno)).toEqual(['24384_1', '24384_2']);
    expect(tree.nodes[1]).toMatchObject({ parent: '24384_1', unit: '24384_2' });
    expect(tree.changes).toMatchObject([{ refno: '24384_3', kind: 'left', beforeOwner: '24384_2', afterOwner: '24384_9' }]);
    expect(historyTree).toHaveBeenCalledWith(request, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });
  it.each([
    { revision: 'r2' }, { sesno: 1217 }, { refno: '24384/44' }, { dbnum: 9 }, { previous: 1219 },
    { nodes: [child] }, { nodes: [root, child, child] }, { nodes: [root, { ...child, parent: '24384/9' }] },
    { changes: [moved, moved] }, { changes: [{ ...moved, kind: 'entered' }] }, { changes: [{ ...moved, refno: child.refno }] },
  ])('拒绝过期、孤立与矛盾的记录 %o', async patch => {
    await expect(fixture(patch).get()).rejects.toThrow();
  });
  it('离开时取消未完成的层级请求', async () => {
    const f = fixture();
    const cancel = new AbortController();
    const result = f.get(cancel.signal);
    cancel.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('历史属性的身份和解码状态', () => {
  const req = { dbnum: 8000, refno: '24384_24776', sesno: 15, manifestRevision: 'revision' };
  const body = { ...req, refno: '24384/24776', exists: true, complete: false, noun: 'EQUI',
    attributes: [{ name: 'UDA:2902d6e2', display: 'JS', is_uda: true, value_type: 'text', is_unset: false }] };
  function read(patch: object) {
    const attributesAt = vi.fn().mockResolvedValue({ status: 200, body: { ...body, ...patch } });
    const source = createGenModelV1ModelVersionSource({ attributesAt } as unknown as GenModelV1VersionApi);
    return source.attributesAtSesno!(req);
  }
  it('保留没有字典定义的 UDA 值并附带不完整提示', async () => {
    await expect(read({})).resolves.toMatchObject({ complete: false, attributes: [{ display: 'JS', isUda: true }] });
  });
  it.each([{ sesno: 14 }, { dbnum: 8001 }, { refno: '24384/24777' }, { attributes: null }])('拒绝错误或缺失的属性记录 %o', async patch => {
    await expect(read(patch)).rejects.toThrow('历史帧');
  });
});

describe('子树属性历史', () => {
  const row = { sesno: 15, session_time: null, self_impact: null, impact: 'noop', attribute_only: true,
    changed_nodes: 4, metadata_nodes: 4, units_touched: 0, units_changed: 0, user: 'editor', comment: 'UDA' };
  const page = { dbnum: 8000, refno: '24384/1', scope: 'subtree', noun: 'SITE', versions: [row], truncated: false, file_latest_sesno: 22 };
  it('按需汇总保存记录，不改变常规模型请求', async () => {
    const nodeVersions = vi.fn().mockResolvedValue(page);
    const source = createGenModelV1ModelVersionSource({ nodeVersions } as unknown as GenModelV1VersionApi);
    const result = await source.listNodeVersions(8000, '24384_1', 'subtree', { includeAttributes: true });
    expect(result.versions).toMatchObject([{ changedNodes: 4, metadataNodes: 4, attributeOnly: true, selfImpact: null, user: 'editor' }]);
    expect(nodeVersions.mock.calls[0]![0].includeAttributes).toBe(true);
    await source.listNodeVersions(8000, '24384_1', 'subtree');
    expect(nodeVersions.mock.calls[1]![0]).not.toHaveProperty('includeAttributes');
  });
  it.each([
    { ...page, file_latest_sesno: 24 }, page, { ...page, scope: 'self' }, { ...page, refno: '24384/2' },
    { ...page, versions: [{ ...row, sesno: 16, impact: 'mesh' }] },
  ])('拒绝跨版本、错范围、重复或自相矛盾的分页', async bad => {
    const nodeVersions = vi.fn().mockResolvedValueOnce({ ...page, truncated: true }).mockResolvedValueOnce(bad);
    const source = createGenModelV1ModelVersionSource({ nodeVersions } as unknown as GenModelV1VersionApi);
    await expect(source.listNodeVersions(8000, '24384_1', 'subtree', { includeAttributes: true })).rejects.toThrow();
    expect(nodeVersions.mock.calls[1]![0]).toMatchObject({ sinceSesno: 15, includeAttributes: true });
  });
});
