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

describe('历史树分页与按父级展开', () => {
  const first = { ...data, nodes: [root], changes: [moved], total: 2, total_changes: 1, offset: 0, next_offset: 1 };
  const second = { ...first, nodes: [child], changes: [], offset: 1, next_offset: null };
  function paged(...pages: object[]) {
    const historyTree = vi.fn();
    pages.forEach(page => historyTree.mockResolvedValueOnce(page));
    return { historyTree, source: createGenModelV1ModelVersionSource({ historyTree } as unknown as GenModelV1VersionApi) };
  }
  it('跨页先父后子，按需查询子级限定在原版本', async () => {
    const { historyTree, source } = paged(first, second, {
      ...second, total: 1, offset: 0, total_changes: 0, parent_refno: request.refno,
    });
    const signal = new AbortController().signal;
    const tree = await source.historyTree!(request, signal);
    expect(tree.nodes.map(n => n.refno)).toEqual(['24384_1', '24384_2']);
    expect(tree.changes).toHaveLength(1);
    expect(historyTree.mock.calls[1]?.[0]).toEqual({ ...request, offset: 1 });
    expect(await source.historyChildren!(request, request.refno, signal)).toEqual(tree.nodes.slice(1));
  });
  it.each([{ offset: 0 }, { total: 3 }, { total_changes: 2 }, { previous: 1215 }, { revision: 'r2' },
    { next_offset: 1 }, { nodes: [] }, { nodes: [root] }, { parent_refno: request.refno }])('拒绝串页或缺项 %o', async patch => {
    const { source } = paged(first, { ...second, ...patch });
    await expect(source.historyTree!(request, new AbortController().signal)).rejects.toThrow();
  });
});

describe('跨库节点只读各自的历史保存', () => {
  const pin = { dbnum: 7999, sesno: 6, revision: 'foreign-version' };
  const foreign = { ...child, refno: '24383/1', source_dbnum: 7999 };
  const next = { ...request, previous: 1218, nodes: [root, foreign],
    changes: [{ ...moved, refno: foreign.refno, kind: 'entered', source_dbnum: 7999 }],
    sources: { 7999: pin }, previous_sources: { 7999: { ...pin, sesno: 3 } } };
  it('相同的参考号分别绑定两侧来源', async () => {
    const tree = await fixture(next).get();
    expect(tree.nodes[1]?.sourcePin).toEqual(pin);
    expect(tree.changes[0]?.previousPin?.sesno).toBe(3);
  });
  it.each([{ sources: {} }, { previous_sources: {} },
    { sources: { 7999: { ...pin, dbnum: 8000 } } }, { sources: { 7999: { ...pin, revision: '' } } },
    { previous_sources: { 7999: { ...pin, revision: 'stale' } } },
  ])('拒绝错库与失效保存 %o', async bad => {
    await expect(fixture({ ...next, ...bad }).get()).rejects.toThrow();
  });
});

it('大树先读完变更，未展开的后续节点按需读取', async () => {
  const page = { ...request, nodes: [{ ...root, has_children: true }], previous: 9,
    changes: [{ ...moved, kind: 'modified', refno: child.refno }], offset: 0, total: 2, total_changes: 1, next_offset: 1 };
  const historyTree = vi.fn().mockResolvedValueOnce(page).mockResolvedValueOnce({
    ...page, nodes: [child], parent_refno: request.refno, changes: [], total_changes: 0, total: 1, next_offset: null,
  });
  const source = createGenModelV1ModelVersionSource({ historyTree } as unknown as GenModelV1VersionApi);
  const signal = new AbortController().signal;
  const prefix = await source.historyTree!({ ...request, lazy: true }, signal);
  expect(prefix.totalNodes).toBe(2);
  expect(prefix.nodes).toHaveLength(1);
  expect(prefix.changes[0]?.refno).toBe('24384_2');
  expect(historyTree).toHaveBeenCalledTimes(1);
  const children = await source.historyChildren!(request, request.refno, signal);
  expect(children[0]?.parent).toBe(request.refno);
  expect(historyTree).toHaveBeenCalledTimes(2);
});
describe('历史单层预览', () => {
  const first = { ...request, parent_refno: request.refno, root: { ...root, has_children: true },
    previous: 1218, total_children: 2, offset: 0, next_offset: 1, children: [{ ...child, has_children: true }] };
  const second = { ...first, offset: 1, next_offset: null, children: [{ ...child, refno: '24384/3', has_children: false }] };
  function levels(...pages: object[]) {
    const historyLevel = vi.fn();
    for (const page of pages) historyLevel.mockResolvedValueOnce(page);
    const source = createGenModelV1ModelVersionSource({ historyLevel } as unknown as GenModelV1VersionApi);
    return { historyLevel, source };
  }
  it('首个响应固定后续请求版本，预览不宣称完整数量和变更', async () => {
    const { source, historyLevel } = levels(first, second);
    const tree = await source.historyLevel!({ ...request, revision: undefined }, new AbortController().signal);
    expect(tree?.preview).toBe(true);
    expect(tree?.nodes.map(node => node.refno)).toEqual(['24384_1', '24384_2', '24384_3']);
    expect(tree?.totalNodes).toBeUndefined();
    expect(historyLevel.mock.calls[1]?.[0]).toMatchObject({ revision: 'r1', offset: 1 });
  });
  it.each([{ revision: 'new' }, { sesno: 12 }, { previous: 18 }, { total_children: 3 }, { offset: 2 },
    { parent_refno: child.refno }, { children: first.children }, { next_offset: 1 }, { children: [] },
    { children: [{ ...child, refno: '24384/3', parent: child.refno, has_children: false }] },
  ])('不接受错误父级或续页 %o', async patch => {
    const { source } = levels(first, { ...second, ...patch });
    await expect(source.historyLevel!(request, new AbortController().signal)).rejects.toThrow();
  });
  it('父级展开缺版本时不会发出请求', async () => {
    const { source, historyLevel } = levels(first);
    await expect(source.historyLevel!({ ...request, revision: undefined, parentRefno: child.refno },
      new AbortController().signal)).rejects.toThrow('来源版本');
    expect(historyLevel).not.toHaveBeenCalled();
  });
});
