import { afterEach, describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';

import type { PbsSource, PbsTreeListing, PbsTreeNode } from '@/model-source/ports';
import type { DtxCompatViewer } from '@/viewer/dtx/DtxCompatViewer';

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

function fakeSource(
  roots: PbsTreeNode[],
  children: Record<string, PbsTreeNode[]> = {},
  refnos: Record<string, string[]> = {},
) {
  return {
    roots: vi.fn(async () => listing(roots)),
    children: vi.fn(async (id: string) => listing(children[id] ?? [])),
    ancestors: vi.fn(async (_refno: string) => ({ path: [] as PbsTreeNode[], rebuilding: false })),
    refnos: vi.fn(async (id: string) => ({ refnos: refnos[id] ?? [], rebuilding: false })),
  } satisfies PbsSource;
}

function mount(source: PbsSource, pollMs = 1_000, extra: Partial<Parameters<typeof usePbsTree>[0]> = {}) {
  const scope = effectScope();
  const tree = scope.run(() => usePbsTree({ source: () => source, pollMs, ...extra }))!;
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

/** 最小可用的 compat viewer（与房间树测试同法）：objects 表 + 显隐 / 选中 / xray / AABB / 飞行都记调用。 */
function makeViewer(loaded: string[]) {
  const objects: Record<string, { visible: boolean; selected: boolean; xrayed: boolean }> = {};
  for (const id of loaded) objects[id] = { visible: true, selected: false, xrayed: false };
  const scene = {
    objects,
    get objectIds() { return Object.keys(objects); },
    get selectedObjectIds() { return Object.keys(objects).filter((id) => objects[id]!.selected); },
    ensureRefnos: vi.fn(),
    setObjectsVisible: vi.fn((ids: string[], visible: boolean) => { for (const id of ids) if (objects[id]) objects[id]!.visible = visible; }),
    setObjectsSelected: vi.fn((ids: string[], selected: boolean) => { for (const id of ids) if (objects[id]) objects[id]!.selected = selected; }),
    setObjectsXRayed: vi.fn((ids: string[], xrayed: boolean) => { for (const id of ids) if (objects[id]) objects[id]!.xrayed = xrayed; }),
    getAABB: vi.fn((ids: string[]) => (ids.some((id) => objects[id]) ? [0, 0, 0, 1, 1, 1] : null)),
  };
  const cameraFlight = { flyTo: vi.fn() };
  return { viewer: { scene, cameraFlight } as unknown as DtxCompatViewer, objects, cameraFlight };
}

function pbsNode(id: string, kind: PbsTreeNode['kind'], childrenCount = 0, refno: string | null = null): PbsTreeNode {
  return { id, name: id, noun: kind === 'element' ? 'BRAN' : null, refno, childrenCount, elementCount: null, kind };
}

/** 虚根下 A（骨架）→ { 构件 B（1_1），房间 C → { 构件 D（1_2），构件 E（1_3） } } */
function sampleTree() {
  return fakeSource(
    [pbsNode('pbs:A', 'fixed', 2)],
    {
      'pbs:A': [pbsNode('pbs:B', 'element', 0, '1_1'), pbsNode('pbs:C', 'room', 2, '9_9')],
      'pbs:C': [pbsNode('pbs:D', 'element', 0, '1_2'), pbsNode('pbs:E', 'element', 0, '1_3')],
    },
    { 'pbs:A': ['1_1', '1_2', '1_3'], 'pbs:C': ['1_2', '1_3'] },
  );
}

const flushPromises = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

describe('usePbsTree 与房间树同手势的交互', () => {
  it('眼睛：节点下全部构件显 / 隐，勾选整枝改、父链重算；后取到的子跟父走；点「显示」才装模型；清单只问一次', async () => {
    const source = sampleTree();
    const { viewer, objects } = makeViewer(['1_1', '1_2', '1_3']);
    const showModels = vi.fn(async (refnos: string[]) => ({ ok: refnos, fail: [], error: null }));
    const { tree, stop } = mount(source, 1_000, { viewer: { value: viewer }, showModels });
    await tree.loadRoots();
    await tree.toggleExpand('pbs:A');

    await expect(tree.setVisible('pbs:C', false)).resolves.toEqual(['1_2', '1_3']);
    expect([objects['1_1']!.visible, objects['1_2']!.visible, objects['1_3']!.visible]).toEqual([true, false, false]);
    expect(tree.getCheckState('pbs:C')).toBe('unchecked');
    expect(tree.getCheckState('pbs:B')).toBe('checked');
    expect(tree.getCheckState('pbs:A')).toBe('indeterminate');
    expect(showModels).not.toHaveBeenCalled();

    await tree.toggleExpand('pbs:C');
    expect([tree.getCheckState('pbs:D'), tree.getCheckState('pbs:E')]).toEqual(['unchecked', 'unchecked']);

    await tree.setVisible('pbs:A', true);
    expect([objects['1_2']!.visible, objects['1_3']!.visible]).toEqual([true, true]);
    expect(['pbs:A', 'pbs:B', 'pbs:C', 'pbs:D', 'pbs:E'].map(tree.getCheckState)).toEqual(['checked', 'checked', 'checked', 'checked', 'checked']);
    expect(showModels).toHaveBeenCalledWith(['1_1', '1_2', '1_3']);

    await tree.setVisible('pbs:D', false);
    expect(tree.getCheckState('pbs:C')).toBe('indeterminate');
    expect(tree.getCheckState('pbs:A')).toBe('indeterminate');
    expect(source.refnos.mock.calls.map(([id]) => id)).toEqual(['pbs:C', 'pbs:A']);
    stop();
  });

  it('选中：单击单选、Ctrl 加减、Shift 连选；只选一行时回它的节点；场景高亮是选中行子树里的构件', async () => {
    const source = sampleTree();
    const { viewer, objects } = makeViewer(['1_1', '1_2', '1_3']);
    const { tree, stop } = mount(source, 1_000, { viewer: { value: viewer } });
    await tree.loadRoots();
    await tree.toggleExpand('pbs:A');
    // rows: A(0) B(1) C(2)
    expect(tree.selectByRowIndex(1)?.id).toBe('pbs:B');
    await flushPromises();
    expect(Object.keys(objects).filter((id) => objects[id]!.selected)).toEqual(['1_1']);

    expect(tree.selectByRowIndex(2, { ctrlKey: true })).toBeNull();
    await flushPromises();
    expect(Object.keys(objects).filter((id) => objects[id]!.selected)).toEqual(['1_1', '1_2', '1_3']);
    expect(['pbs:A', 'pbs:B', 'pbs:C'].map(tree.isRowSelected)).toEqual([false, true, true]);

    tree.selectByRowIndex(2, { ctrlKey: true });
    expect(['pbs:A', 'pbs:B', 'pbs:C'].map(tree.isRowSelected)).toEqual([false, true, false]);

    tree.selectByRowIndex(0);
    tree.selectByRowIndex(2, { shiftKey: true });
    expect(['pbs:A', 'pbs:B', 'pbs:C'].map(tree.isRowSelected)).toEqual([true, true, true]);
    stop();
  });

  it('聚焦只飞已经装进场景的构件，一个都没装回 false；隔离留下节点下的构件，取消隔离全部复原', async () => {
    const source = sampleTree();
    const { viewer, objects, cameraFlight } = makeViewer(['1_1', '1_2', '7_7']);
    const { tree, stop } = mount(source, 1_000, { viewer: { value: viewer } });
    await tree.loadRoots();
    await tree.toggleExpand('pbs:A');

    await expect(tree.flyTo('pbs:C')).resolves.toBe(true);
    expect(cameraFlight.flyTo).toHaveBeenCalledTimes(1);
    await tree.toggleExpand('pbs:C');
    await expect(tree.flyTo('pbs:E')).resolves.toBe(false);

    await tree.isolate('pbs:C');
    expect([objects['1_1']!.xrayed, objects['1_2']!.xrayed, objects['7_7']!.xrayed]).toEqual([true, false, true]);
    tree.clearIsolation();
    expect(Object.values(objects).some((state) => state.xrayed)).toBe(false);
    stop();
  });

  it('别处选中：沿祖先链逐层展开并单选它；不在树里、树没就绪都回 null', async () => {
    const source = sampleTree();
    const { tree, stop } = mount(source);
    await expect(tree.revealRefno('1_2')).resolves.toBeNull();
    await tree.loadRoots();

    source.ancestors.mockResolvedValueOnce({
      path: [pbsNode('pbs:A', 'fixed', 2), pbsNode('pbs:C', 'room', 2, '9_9'), pbsNode('pbs:D', 'element', 0, '1_2')],
      rebuilding: false,
    });
    await expect(tree.revealRefno('1_2')).resolves.toBe('pbs:D');
    expect(ids(tree.flatRows.value)).toEqual(['pbs:A', 'pbs:B', 'pbs:C', 'pbs:D', 'pbs:E']);
    expect(tree.selectedId.value).toBe('pbs:D');

    await expect(tree.revealRefno('8_8')).resolves.toBeNull();
    stop();
  });
});
