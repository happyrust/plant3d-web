import { describe, expect, it, vi } from 'vitest';

import type {
  DeliveryDeletePage,
  DeliveryDeleteRecord,
  DeliveryDeleteScope,
  DeliveryDeleteSource,
  DeliveryDeleteTree,
} from '@/model-source/ports';

vi.mock('@/model-source', () => ({
  getModelSource: () => {
    throw new Error('测试必须注入 source');
  },
}));

import {
  formatPendingDeleteTime,
  PENDING_DELETES_PAGE_SIZE,
  reasonLabel,
  siteNodeId,
  UNASSIGNED_NODE_ID,
  usePendingDeletesTree,
  zoneNodeId,
} from '@/composables/usePendingDeletesTree';

/**
 * 「待删除节点」页签的状态（gen-model #94）：SITE → ZONE 一次取全、带计数；展开 ZONE /「未归属区域」才按页取单元，
 * 取不完补「加载更多」；认不出 SITE 的那一组叫「未知 SITE」、找不到 ZONE 的记录进「未归属区域」，都在最后；
 * 刷新保持展开并重取单元，旧一代的回包丢掉。
 */

const TREE: DeliveryDeleteTree = {
  total: 8,
  unassigned: 1,
  superseded: 1,
  unassignedSuperseded: 0,
  sites: [
    {
      siteRefno: '24381_2',
      siteName: '/1PTU-PIPE',
      siteDeleted: false,
      count: 5,
      supersededCount: 1,
      zones: [
        { zoneRefno: '24381_5', zoneName: '/1PTU-PIPE-Z1', zoneDeleted: false, count: 3, supersededCount: 1 },
        { zoneRefno: '24381_6', zoneName: '/1PTU-PIPE-Z2', zoneDeleted: true, count: 2, supersededCount: 0 },
      ],
    },
    {
      siteRefno: null,
      siteName: null,
      siteDeleted: false,
      count: 2,
      supersededCount: 0,
      zones: [{ zoneRefno: '24381_99', zoneName: null, zoneDeleted: false, count: 2, supersededCount: 0 }],
    },
  ],
};

function record(n: number, overrides: Partial<DeliveryDeleteRecord> = {}): DeliveryDeleteRecord {
  return {
    refno: `24381_${n}`,
    name: `/U-${n}`,
    type: 'BRAN',
    zoneRefno: '24381_5',
    dbnum: 7997,
    sesno: n,
    sesnoTime: '2026-09-22T02:00:00+00:00',
    reason: 'deleted',
    superseded: false,
    supersededBy: null,
    ...overrides,
  };
}

function page(items: DeliveryDeleteRecord[], total: number, start = 0): DeliveryDeletePage {
  return { items, total, start, hasMore: start + items.length < total };
}

function makeSource(overrides: Partial<DeliveryDeleteSource> = {}) {
  const tree = vi.fn(async () => TREE);
  const records = vi.fn(async (scope: DeliveryDeleteScope, _page: { start: number; limit: number }) => {
    if ('unassigned' in scope) return page([record(71, { zoneRefno: null, type: 'EQUI' })], 1);
    if (scope.zoneRefno === '24381_5') return page([record(31, { reason: 'renamed' }), record(32), record(33)], 3);
    return page([], 0);
  });
  const source: DeliveryDeleteSource = { tree, records, ...overrides };
  return { source, tree, records };
}

const flush = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

describe('usePendingDeletesTree', () => {
  it('根是各 SITE（服务端的序）+ 末尾「未归属区域」；认不出 SITE 的叫「未知 SITE」；取过就不重取', async () => {
    const { source, tree } = makeSource();
    const store = usePendingDeletesTree({ source: () => source });
    await store.loadTree();
    expect(store.status.value).toEqual({
      status: 'ready',
      reason: null,
      total: 8,
      unassigned: 1,
      superseded: 1,
      unassignedSuperseded: 0,
      siteCount: 2,
    });
    expect(store.flatRows.value.map((row) => [row.id, row.label, row.count, row.depth])).toEqual([
      [siteNodeId('24381_2'), '/1PTU-PIPE', 5, 0],
      [siteNodeId(null), '未知 SITE', 2, 0],
      [UNASSIGNED_NODE_ID, '未归属区域', 1, 0],
    ]);
    await store.loadTree();
    expect(tree).toHaveBeenCalledTimes(1);
  });

  it('展开 SITE 列出 ZONE（墓碑带标记、无名 ZONE 用 refno）；展开 ZONE 才按页取单元', async () => {
    const { source, records } = makeSource();
    const store = usePendingDeletesTree({ source: () => source });
    await store.loadTree();
    store.toggleExpand(siteNodeId('24381_2'));
    store.toggleExpand(siteNodeId(null));
    expect(records).not.toHaveBeenCalled();
    expect(store.flatRows.value.filter((row) => row.kind === 'zone').map((row) => [row.label, row.deleted, row.depth])).toEqual([
      ['/1PTU-PIPE-Z1', false, 1],
      ['/1PTU-PIPE-Z2', true, 1],
      ['ZONE 24381/99', false, 1],
    ]);

    store.toggleExpand(zoneNodeId('24381_5'));
    expect(store.isNodeLoading(zoneNodeId('24381_5'))).toBe(true);
    await flush();
    expect(records).toHaveBeenCalledWith({ zoneRefno: '24381_5' }, { start: 0, limit: PENDING_DELETES_PAGE_SIZE }, {});
    const units = store.flatRows.value.filter((row) => row.kind === 'unit');
    expect(units.map((row) => [row.label, row.depth, row.record?.reason])).toEqual([
      ['/U-31', 2, 'renamed'],
      ['/U-32', 2, 'deleted'],
      ['/U-33', 2, 'deleted'],
    ]);
    expect(store.isNodeLoading(zoneNodeId('24381_5'))).toBe(false);

    // 折起再展开不重取
    store.toggleExpand(zoneNodeId('24381_5'));
    store.toggleExpand(zoneNodeId('24381_5'));
    await flush();
    expect(records).toHaveBeenCalledTimes(1);
  });

  it('「未归属区域」按 unassigned 取单元', async () => {
    const { source, records } = makeSource();
    const store = usePendingDeletesTree({ source: () => source });
    await store.loadTree();
    store.toggleExpand(UNASSIGNED_NODE_ID);
    await flush();
    expect(records).toHaveBeenCalledWith({ unassigned: true }, { start: 0, limit: PENDING_DELETES_PAGE_SIZE }, {});
    const unit = store.flatRows.value.find((row) => row.kind === 'unit');
    expect(unit).toMatchObject({ label: '/U-71', depth: 1, record: { zoneRefno: null, type: 'EQUI' } });
  });

  it('一页取不完：末尾「加载更多」，点它按服务端偏移取下一页并接在后面，取完行消失', async () => {
    const all = Array.from({ length: PENDING_DELETES_PAGE_SIZE + 2 }, (_, i) => record(1000 + i));
    const records = vi.fn(async (_scope: DeliveryDeleteScope, request: { start: number; limit: number }) =>
      page(all.slice(request.start, request.start + request.limit), all.length, request.start));
    const { source } = makeSource({ records });
    const store = usePendingDeletesTree({ source: () => source });
    await store.loadTree();
    store.toggleExpand(siteNodeId('24381_2'));
    store.toggleExpand(zoneNodeId('24381_5'));
    await flush();
    let rows = store.flatRows.value;
    const moreIndex = rows.findIndex((row) => row.kind === 'more');
    const more = rows[moreIndex]!;
    expect(rows[moreIndex - 1]?.kind).toBe('unit');
    expect(rows[moreIndex + 1]?.id).toBe(zoneNodeId('24381_6'));
    expect(more.label).toBe(`加载更多（已显示 ${PENDING_DELETES_PAGE_SIZE} / ${all.length}）`);

    store.selectRow(more.id);
    await flush();
    expect(records).toHaveBeenLastCalledWith(
      { zoneRefno: '24381_5' },
      { start: PENDING_DELETES_PAGE_SIZE, limit: PENDING_DELETES_PAGE_SIZE },
      {},
    );
    rows = store.flatRows.value;
    expect(rows.filter((row) => row.kind === 'unit')).toHaveLength(all.length);
    expect(rows.some((row) => row.kind === 'more')).toBe(false);
    expect(store.selectedId.value).toBeNull();
  });

  it('取树失败折成 error + 原因；取单元失败挂在那个 ZONE 上', async () => {
    const failing = makeSource({ tree: vi.fn(async () => { throw new Error('模型服务够不着'); }) });
    const broken = usePendingDeletesTree({ source: () => failing.source });
    await broken.loadTree();
    expect(broken.status.value).toMatchObject({ status: 'error', reason: '模型服务够不着' });

    const { source } = makeSource({ records: vi.fn(async () => { throw new Error('bad_request'); }) });
    const store = usePendingDeletesTree({ source: () => source });
    await store.loadTree();
    store.toggleExpand(siteNodeId('24381_2'));
    store.toggleExpand(zoneNodeId('24381_5'));
    await flush();
    expect(store.nodeError(zoneNodeId('24381_5'))).toBe('bad_request');
    expect(store.isNodeLoading(zoneNodeId('24381_5'))).toBe(false);
  });

  it('刷新：已展开的 SITE / ZONE 在新树里还在就保持展开并重取单元；旧一代的回包丢掉', async () => {
    let resolveStale: ((value: DeliveryDeletePage) => void) | null = null;
    let call = 0;
    const records = vi.fn((_scope: DeliveryDeleteScope) => {
      call += 1;
      if (call === 1) return new Promise<DeliveryDeletePage>((resolve) => { resolveStale = resolve; });
      return Promise.resolve(page([record(40)], 1));
    });
    const { source, tree } = makeSource({ records });
    const store = usePendingDeletesTree({ source: () => source });
    await store.loadTree();
    store.toggleExpand(siteNodeId('24381_2'));
    store.toggleExpand(zoneNodeId('24381_5'));
    await store.reload();
    await flush();
    expect(tree).toHaveBeenCalledTimes(2);
    expect(store.expandedIds.value.has(zoneNodeId('24381_5'))).toBe(true);
    expect(store.flatRows.value.filter((row) => row.kind === 'unit').map((row) => row.label)).toEqual(['/U-40']);

    resolveStale!(page([record(31), record(32)], 2));
    await flush();
    expect(store.flatRows.value.filter((row) => row.kind === 'unit').map((row) => row.label)).toEqual(['/U-40']);
  });

  it('切换已被接替/未接替过滤：只列非零分组并携带 superseded 参数重取已展开 ZONE', async () => {
    const records = vi.fn(async (_scope: DeliveryDeleteScope, _page: { start: number; limit: number }, filter: { superseded?: boolean }) => {
      if (filter.superseded === true) return page([record(31, { superseded: true, supersededBy: '24381_931' })], 1);
      if (filter.superseded === false) return page([record(32), record(33)], 2);
      return page([record(31, { superseded: true, supersededBy: '24381_931' }), record(32), record(33)], 3);
    });
    const { source } = makeSource({ records });
    const store = usePendingDeletesTree({ source: () => source });
    await store.loadTree();
    store.toggleExpand(siteNodeId('24381_2'));
    store.toggleExpand(zoneNodeId('24381_5'));
    await flush();

    store.setSupersededFilter('superseded');
    await flush();
    expect(records).toHaveBeenLastCalledWith({ zoneRefno: '24381_5' }, { start: 0, limit: PENDING_DELETES_PAGE_SIZE }, { superseded: true });
    expect(store.flatRows.value.map((r) => [r.kind, r.label, r.count])).toEqual([
      ['site', '/1PTU-PIPE', 1],
      ['zone', '/1PTU-PIPE-Z1', 1],
      ['unit', '/U-31', null],
    ]);

    store.setSupersededFilter('active');
    await flush();
    expect(records).toHaveBeenLastCalledWith({ zoneRefno: '24381_5' }, { start: 0, limit: PENDING_DELETES_PAGE_SIZE }, { superseded: false });
    expect(store.flatRows.value.filter((r) => r.kind === 'unit').map((r) => r.label)).toEqual(['/U-32', '/U-33']);
  });

  it('reload 进行中切换筛选：不抛弃树回包、不卡死 loading，新树落定后按新筛选拉单元', async () => {
    let resolveReloadTree: ((value: DeliveryDeleteTree) => void) | null = null;
    let treeCall = 0;
    const tree = vi.fn(() => {
      treeCall += 1;
      if (treeCall === 1) return Promise.resolve(TREE);
      return new Promise<DeliveryDeleteTree>((resolve) => { resolveReloadTree = resolve; });
    });
    const records = vi.fn(async (_scope: DeliveryDeleteScope, _page: { start: number; limit: number }, filter: { superseded?: boolean }) => {
      if (filter.superseded === true) return page([record(31, { superseded: true, supersededBy: '24381_931' })], 1);
      return page([record(31), record(32)], 2);
    });
    const source: DeliveryDeleteSource = { tree, records };
    const store = usePendingDeletesTree({ source: () => source });
    await store.loadTree();
    store.toggleExpand(siteNodeId('24381_2'));
    store.toggleExpand(zoneNodeId('24381_5'));
    await flush();

    const reloadPromise = store.reload();
    store.setSupersededFilter('superseded');
    expect(store.status.value.status).toBe('loading');

    resolveReloadTree!(TREE);
    await reloadPromise;
    await flush();

    expect(store.status.value.status).toBe('ready');
    expect(records).toHaveBeenLastCalledWith({ zoneRefno: '24381_5' }, { start: 0, limit: PENDING_DELETES_PAGE_SIZE }, { superseded: true });
    expect(store.flatRows.value.filter((r) => r.kind === 'unit').map((r) => r.label)).toEqual(['/U-31']);
  });

  it('按关键字 q 与类型 noun 整树检索：透传到 tree 与 records，并保留 nouns 下拉与清空逻辑', async () => {
    const tree = vi.fn(async (filter?: { q?: string; noun?: string }) => {
      if (filter?.q === 'empty') {
        return { total: 0, unassigned: 0, superseded: 0, unassignedSuperseded: 0, nouns: ['BRAN', 'EQUI'], sites: [] };
      }
      if (filter?.noun === 'EQUI') {
        return {
          total: 1,
          unassigned: 0,
          superseded: 0,
          unassignedSuperseded: 0,
          nouns: ['BRAN', 'EQUI'],
          sites: [{
            siteRefno: '24381_2',
            siteName: '/1PTU-PIPE',
            siteDeleted: false,
            count: 1,
            supersededCount: 0,
            zones: [{ zoneRefno: '24381_5', zoneName: '/1PTU-PIPE-Z1', zoneDeleted: false, count: 1, supersededCount: 0 }],
          }],
        };
      }
      return { ...TREE, nouns: ['BRAN', 'EQUI'] };
    });
    const records = vi.fn(async (_scope: DeliveryDeleteScope, _page: { start: number; limit: number }, filter: { q?: string; noun?: string }) => {
      if (filter.noun === 'EQUI') {
        return page([record(32, { name: '/C-CO-1R341-B', type: 'EQUI' })], 1);
      }
      return page([record(31, { name: '/C-CO-1R341-B', type: 'BRAN' }), record(32, { name: '/C-CO-1R341-B', type: 'EQUI' })], 2);
    });
    const source: DeliveryDeleteSource = { tree, records };
    const store = usePendingDeletesTree({ source: () => source });
    await store.loadTree();
    expect(store.availableNouns.value).toEqual(['BRAN', 'EQUI']);

    store.toggleExpand(siteNodeId('24381_2'));
    store.toggleExpand(zoneNodeId('24381_5'));
    await flush();

    await store.setSearchQuery(' 1R341 ');
    await store.setNounFilter('equi');
    await flush();
    expect(tree).toHaveBeenLastCalledWith({ q: '1R341', noun: 'EQUI' });
    expect(records).toHaveBeenLastCalledWith({ zoneRefno: '24381_5' }, { start: 0, limit: PENDING_DELETES_PAGE_SIZE }, { q: '1R341', noun: 'EQUI' });
    expect(store.availableNouns.value).toEqual(['BRAN', 'EQUI']);
    expect(store.hasActiveFilter.value).toBe(true);
    expect(store.flatRows.value.filter((r) => r.kind === 'unit').map((r) => [r.label, r.record?.type])).toEqual([['/C-CO-1R341-B', 'EQUI']]);

    await store.setSearchQuery('empty');
    expect(store.status.value.total).toBe(0);
    expect(store.hasActiveFilter.value).toBe(true);

    await store.clearFilters();
    expect(store.searchQuery.value).toBe('');
    expect(store.nounFilter.value).toBe('');
    expect(store.supersededFilter.value).toBe('all');
    expect(store.hasActiveFilter.value).toBe(false);
    expect(tree).toHaveBeenLastCalledWith({});
  });
});

describe('单元行的文案', () => {
  it('时间按北京时间显示；原因两种译成删除 / 改名', () => {
    expect(formatPendingDeleteTime('2026-09-22T02:00:00+00:00')).toBe('2026-09-22 10:00');
    expect(formatPendingDeleteTime('2026-09-22T23:30:00Z')).toBe('2026-09-23 07:30');
    expect(formatPendingDeleteTime(null)).toBeNull();
    expect(formatPendingDeleteTime('not-a-time')).toBeNull();
    expect(reasonLabel('deleted')).toBe('删除');
    expect(reasonLabel('renamed')).toBe('改名');
  });
});
