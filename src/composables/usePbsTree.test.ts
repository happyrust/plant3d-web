import { afterEach, describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';

import type { PbsSource, PbsTreeListing, PbsTreeNode } from '@/model-source/ports';

import { invalidatePbsTree, pbsRowCountLabel, usePbsTree } from '@/composables/usePbsTree';

vi.mock('@/model-source', () => ({
  getModelSource: () => {
    throw new Error('测试自己传 source');
  },
}));

function node(id: string, name: string, childrenCount = 0): PbsTreeNode {
  return { id, name, noun: null, refno: null, childrenCount, elementCount: null, kind: 'fixed' };
}

describe('pbsRowCountLabel', () => {
  it('服务端给了构件数就显示构件数，空房间是 0；没给就退回子节点数', () => {
    expect(pbsRowCountLabel({ ...node('pbs:1', 'R512', 7), elementCount: 485 })).toBe('构件 485');
    expect(pbsRowCountLabel({ ...node('pbs:2', 'L509', 7), elementCount: 0 })).toBe('构件 0');
    expect(pbsRowCountLabel(node('pbs:3', '一号机组', 4))).toBe('4');
  });
});

function listing(nodes: PbsTreeNode[], rebuilding = false): PbsTreeListing {
  return { nodes, rebuilding };
}

function fakeSource(roots: PbsTreeNode[], children: Record<string, PbsTreeNode[]> = {}) {
  return {
    roots: vi.fn(async () => listing(roots)),
    children: vi.fn(async (id: string) => listing(children[id] ?? [])),
    ancestors: vi.fn(async () => ({ path: [], rebuilding: false })),
  } satisfies PbsSource;
}

function mount(source: PbsSource, pollMs = 1_000) {
  const scope = effectScope();
  const tree = scope.run(() => usePbsTree({ source: () => source, pollMs }))!;
  return {
    tree,
    stop: () => {
      tree.dispose();
      scope.stop();
    },
  };
}

const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

afterEach(() => {
  vi.useRealTimers();
});

describe('usePbsTree', () => {
  it('点开才取一层，同一节点只取一次', async () => {
    const source = fakeSource([node('pbs:1', '一号机组', 2)], {
      'pbs:1': [node('pbs:11', 'A-1'), node('pbs:12', 'A-2')],
    });
    const { tree, stop } = mount(source);
    await tree.loadRoots();
    expect(tree.status.value).toBe('ready');
    expect(ids(tree.flatRows.value)).toEqual(['pbs:1']);
    expect(source.children).not.toHaveBeenCalled();

    await tree.toggleExpand('pbs:1');
    expect(tree.flatRows.value.map((row) => [row.id, row.depth])).toEqual([
      ['pbs:1', 0],
      ['pbs:11', 1],
      ['pbs:12', 1],
    ]);
    await tree.toggleExpand('pbs:1');
    expect(ids(tree.flatRows.value)).toEqual(['pbs:1']);
    await tree.toggleExpand('pbs:1');
    expect(source.children).toHaveBeenCalledTimes(1);
    stop();
  });

  it('搜索只过滤取过的层：命中节点的祖先留下并展开，别的收起', async () => {
    const source = fakeSource([node('pbs:1', '一号机组', 2), node('pbs:2', '二号机组', 1)], {
      'pbs:1': [node('pbs:11', '1RX-PIPE-001'), node('pbs:12', '1RX-HVAC-002')],
    });
    const { tree, stop } = mount(source);
    await tree.loadRoots();
    await tree.toggleExpand('pbs:1');
    await tree.toggleExpand('pbs:1');

    tree.setFilter('pipe');
    expect(tree.flatRows.value.map((row) => [row.id, row.expanded, row.matched])).toEqual([
      ['pbs:1', true, false],
      ['pbs:11', false, true],
    ]);
    tree.setFilter('');
    expect(ids(tree.flatRows.value)).toEqual(['pbs:1', 'pbs:2']);
    stop();
  });

  it('重建中：整棵清掉，隔一会儿再问根，重建完自动取回', async () => {
    vi.useFakeTimers();
    const source = fakeSource([]);
    source.roots
      .mockResolvedValueOnce(listing([], true))
      .mockResolvedValueOnce(listing([node('pbs:1', '一号机组')]));
    const { tree, stop } = mount(source, 1_000);
    await tree.loadRoots();
    expect(tree.status.value).toBe('rebuilding');
    expect(tree.flatRows.value).toEqual([]);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(source.roots).toHaveBeenCalledTimes(2);
    expect(tree.status.value).toBe('ready');
    expect(ids(tree.flatRows.value)).toEqual(['pbs:1']);
    stop();
  });

  it('取一层时碰上重建：取过的也清掉，进重建中', async () => {
    vi.useFakeTimers();
    const source = fakeSource([node('pbs:1', '一号机组', 1)]);
    source.children.mockResolvedValueOnce(listing([], true));
    const { tree, stop } = mount(source, 1_000);
    await tree.loadRoots();
    await tree.toggleExpand('pbs:1');
    expect(tree.status.value).toBe('rebuilding');
    expect(tree.flatRows.value).toEqual([]);
    stop();
  });

  it('取一层失败记在节点上，收起再点开就重试', async () => {
    const source = fakeSource([node('pbs:1', '一号机组', 1)]);
    source.children
      .mockRejectedValueOnce(new Error('连不上后端'))
      .mockResolvedValueOnce(listing([node('pbs:11', 'A-1')]));
    const { tree, stop } = mount(source);
    await tree.loadRoots();
    await tree.toggleExpand('pbs:1');
    expect(tree.flatRows.value[0]?.error).toBe('连不上后端');

    await tree.toggleExpand('pbs:1');
    await tree.toggleExpand('pbs:1');
    expect(source.children).toHaveBeenCalledTimes(2);
    expect(tree.flatRows.value[0]?.error).toBeNull();
    expect(ids(tree.flatRows.value)).toEqual(['pbs:1', 'pbs:11']);
    stop();
  });

  it('invalidatePbsTree：取过的树整棵重取，没取过的不动', async () => {
    const idle = fakeSource([node('pbs:1', '一号机组')]);
    const loaded = fakeSource([node('pbs:1', '一号机组')]);
    const first = mount(idle);
    const second = mount(loaded);
    await second.tree.loadRoots();

    invalidatePbsTree();
    await vi.waitFor(() => expect(loaded.roots).toHaveBeenCalledTimes(2));
    expect(idle.roots).not.toHaveBeenCalled();
    first.stop();
    second.stop();
  });

  it('页签不在前台时不轮询，切回来立刻再问一次', async () => {
    vi.useFakeTimers();
    const source = fakeSource([]);
    source.roots.mockResolvedValue(listing([], true));
    const { tree, stop } = mount(source, 1_000);
    await tree.loadRoots();
    tree.setActive(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(source.roots).toHaveBeenCalledTimes(1);

    tree.setActive(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(source.roots).toHaveBeenCalledTimes(2);
    stop();
  });
});
