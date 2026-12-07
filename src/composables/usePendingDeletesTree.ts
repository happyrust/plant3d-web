/**
 * 模型树「待删除节点」页签的状态（gen-model #94）：SITE → ZONE → 单元三级，列出已发布到数据中台、之后被删或改了位号、
 * 那个旧位号还没从中台删掉的交付单元（CONTEXT「交付删除记录」）。
 *
 * 前两级一次取全（`DeliveryDeleteSource.tree()`，带计数）；展开 ZONE /「未归属区域」才按 `records()` 分页取单元，每页
 * `PENDING_DELETES_PAGE_SIZE` 条，取不完时末尾一行「加载更多」。树与单元带同一个过滤，计数与展开出来的行同一口径。
 * 认不出所属 SITE 的 ZONE 归「未知 SITE」、找不到 ZONE 的记录归「未归属区域」，两处都排在最后，一条都不漏。
 * 被删的单元在模型里已经没有了，这里不碰场景：只列、只在页签内选中。
 */
import { computed, ref, shallowRef } from 'vue';

import type {
  DeliveryDeleteFilter,
  DeliveryDeletePage,
  DeliveryDeleteRecord,
  DeliveryDeleteScope,
  DeliveryDeleteSource,
  DeliveryDeleteTree,
} from '@/model-source/ports';

import { getModelSource } from '@/model-source';

export const PENDING_DELETES_PAGE_SIZE = 200;

export const UNASSIGNED_NODE_ID = 'unassigned';

export type PendingDeleteNodeKind = 'site' | 'zone' | 'unassigned' | 'unit' | 'more';

export type PendingDeletesSupersededFilter = 'all' | 'active' | 'superseded';

export type PendingDeleteNode = {
  id: string;
  kind: PendingDeleteNodeKind;
  label: string;
  /** site / zone / unassigned 的记录数；单元与「加载更多」行为 null */
  count: number | null;
  /** 已被同名新单元接替的记录数；单元与「加载更多」为 0 */
  supersededCount: number;
  /** SITE / ZONE 已删（墓碑，名字是删前的） */
  deleted: boolean;
  childrenIds: string[];
  /** zone / unassigned：单元按它分页取 */
  scope?: DeliveryDeleteScope;
  record?: DeliveryDeleteRecord;
};

export type PendingDeleteRow = {
  id: string;
  kind: PendingDeleteNodeKind;
  depth: number;
  label: string;
  count: number | null;
  supersededCount: number;
  deleted: boolean;
  hasChildren: boolean;
  record?: DeliveryDeleteRecord;
};

export type PendingDeletesStatus = {
  status: 'idle' | 'loading' | 'ready' | 'error';
  /** error 时给用户看的一句 */
  reason: string | null;
  total: number;
  unassigned: number;
  superseded: number;
  unassignedSuperseded: number;
  siteCount: number;
};

/** 某一组单元取到哪儿了：`next` 是下一页的 `start`（按服务端偏移，不按去重后的行数） */
type GroupPage = { next: number; total: number; hasMore: boolean };

export type PendingDeletesTreeOptions = {
  /** 数据源按调用时刻解析，测试注桩 */
  source?: () => DeliveryDeleteSource;
  filter?: DeliveryDeleteFilter;
};

export const REASON_LABELS: Record<string, string> = { deleted: '删除', renamed: '改名' };

export function reasonLabel(reason: string): string {
  return REASON_LABELS[reason] ?? reason;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** RFC3339 → 北京时间 `YYYY-MM-DD HH:mm`（与服务端纯日期参数同按北京时间，两端显示一致）；缺失或解析不了为 null。 */
export function formatPendingDeleteTime(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return null;
  const t = new Date(ms + 8 * 3600_000);
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())} ${pad2(t.getUTCHours())}:${pad2(t.getUTCMinutes())}`;
}

/** refno `a_b` → 显示用 `a/b` */
function slash(refno: string): string {
  return refno.replace('_', '/');
}

export function siteNodeId(siteRefno: string | null): string {
  return `site:${siteRefno ?? 'unknown'}`;
}

export function zoneNodeId(zoneRefno: string): string {
  return `zone:${zoneRefno}`;
}

function moreNodeId(groupId: string): string {
  return `more:${groupId}`;
}

/** 树 → 节点表 + 根序：SITE 按服务端给的序，「未归属区域」有记录时垫底。 */
export function buildPendingDeleteNodes(tree: DeliveryDeleteTree): { nodes: Record<string, PendingDeleteNode>; rootIds: string[] } {
  const nodes: Record<string, PendingDeleteNode> = {};
  const rootIds: string[] = [];
  for (const site of tree.sites) {
    const id = siteNodeId(site.siteRefno);
    const childrenIds: string[] = [];
    for (const zone of site.zones) {
      const zoneId = zoneNodeId(zone.zoneRefno);
      childrenIds.push(zoneId);
      nodes[zoneId] = {
        id: zoneId,
        kind: 'zone',
        label: zone.zoneName || `ZONE ${slash(zone.zoneRefno)}`,
        count: zone.count,
        supersededCount: zone.supersededCount ?? 0,
        deleted: zone.zoneDeleted,
        childrenIds: [],
        scope: { zoneRefno: zone.zoneRefno },
      };
    }
    nodes[id] = {
      id,
      kind: 'site',
      label: site.siteName || (site.siteRefno ? `SITE ${slash(site.siteRefno)}` : '未知 SITE'),
      count: site.count,
      supersededCount: site.supersededCount ?? 0,
      deleted: site.siteDeleted,
      childrenIds,
    };
    rootIds.push(id);
  }
  if (tree.unassigned > 0) {
    nodes[UNASSIGNED_NODE_ID] = {
      id: UNASSIGNED_NODE_ID,
      kind: 'unassigned',
      label: '未归属区域',
      count: tree.unassigned,
      supersededCount: tree.unassignedSuperseded ?? 0,
      deleted: false,
      childrenIds: [],
      scope: { unassigned: true },
    };
    rootIds.push(UNASSIGNED_NODE_ID);
  }
  return { nodes, rootIds };
}

function effectiveGroupCount(
  node: Pick<PendingDeleteNode, 'count' | 'supersededCount'>,
  mode: PendingDeletesSupersededFilter,
): number | null {
  if (node.count == null) return null;
  if (mode === 'superseded') return node.supersededCount;
  if (mode === 'active') return Math.max(0, node.count - node.supersededCount);
  return node.count;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function usePendingDeletesTree(options: PendingDeletesTreeOptions = {}) {
  const source = options.source ?? (() => getModelSource().deliveryDeletes);
  const baseFilter = options.filter ?? {};

  const status = ref<PendingDeletesStatus>({
    status: 'idle',
    reason: null,
    total: 0,
    unassigned: 0,
    superseded: 0,
    unassignedSuperseded: 0,
    siteCount: 0,
  });
  const supersededFilter = ref<PendingDeletesSupersededFilter>('all');
  const searchQuery = ref('');
  const nounFilter = ref('');
  const availableNouns = ref<string[]>([]);
  const nodesById = shallowRef<Record<string, PendingDeleteNode>>({});
  const rootIds = ref<string[]>([]);
  const expandedIds = ref<Set<string>>(new Set());
  const selectedId = ref<string | null>(null);
  const loadingIds = ref<Set<string>>(new Set());
  const errorById = ref<Map<string, string>>(new Map());
  const pages = ref<Map<string, GroupPage>>(new Map());

  /** 树取数代次与分组单元取数代次分离：切接替筛选只作废单元分页，不能打断正在进行的取树 */
  let treeGeneration = 0;
  let unitsGeneration = 0;

  function activeTreeFilter(): DeliveryDeleteFilter {
    const q = searchQuery.value.trim();
    const noun = nounFilter.value.trim();
    return {
      ...baseFilter,
      ...(q ? { q } : {}),
      ...(noun ? { noun } : {}),
    };
  }

  function activeRecordFilter(): DeliveryDeleteFilter {
    const treeFilter = activeTreeFilter();
    if (supersededFilter.value === 'superseded') return { ...treeFilter, superseded: true };
    if (supersededFilter.value === 'active') return { ...treeFilter, superseded: false };
    return treeFilter;
  }

  const hasActiveFilter = computed(
    () =>
      supersededFilter.value !== 'all'
      || searchQuery.value.trim() !== ''
      || nounFilter.value.trim() !== '',
  );

  function setLoading(id: string, loading: boolean) {
    const next = new Set(loadingIds.value);
    if (loading) next.add(id); else next.delete(id);
    loadingIds.value = next;
  }

  function setError(id: string, message: string | null) {
    const next = new Map(errorById.value);
    if (message) next.set(id, message); else next.delete(id);
    errorById.value = next;
  }

  /** 取树。`force` = 刷新：已展开的 SITE / ZONE / 未归属区域在新树里还在就保持展开，并重取它们的第一页单元。 */
  async function loadTree(force = false): Promise<void> {
    if (!force && (status.value.status === 'loading' || status.value.status === 'ready')) return;
    const treeSeq = ++treeGeneration;
    unitsGeneration += 1;
    const keepExpanded = new Set(expandedIds.value);
    status.value = { ...status.value, status: 'loading', reason: null };
    loadingIds.value = new Set();
    errorById.value = new Map();
    try {
      const tree = await source().tree(activeTreeFilter());
      if (treeSeq !== treeGeneration) return;
      unitsGeneration += 1;
      if (tree.nouns && tree.nouns.length > 0) {
        availableNouns.value = tree.nouns;
      } else if (!nounFilter.value && !searchQuery.value.trim()) {
        availableNouns.value = [];
      }
      const built = buildPendingDeleteNodes(tree);
      nodesById.value = built.nodes;
      rootIds.value = built.rootIds;
      pages.value = new Map();
      expandedIds.value = new Set([...keepExpanded].filter((id) => !!built.nodes[id]));
      if (selectedId.value && !built.nodes[selectedId.value]) selectedId.value = null;
      status.value = {
        status: 'ready',
        reason: null,
        total: tree.total,
        unassigned: tree.unassigned,
        superseded: tree.superseded ?? 0,
        unassignedSuperseded: tree.unassignedSuperseded ?? 0,
        siteCount: tree.sites.length,
      };
      for (const id of expandedIds.value) {
        if (built.nodes[id]?.scope) void loadUnits(id, 0);
      }
    } catch (error) {
      if (treeSeq !== treeGeneration) return;
      status.value = {
        status: 'error',
        reason: errorMessage(error),
        total: 0,
        unassigned: 0,
        superseded: 0,
        unassignedSuperseded: 0,
        siteCount: 0,
      };
    }
  }

  /** 把一页单元并进这一组：`start === 0` 换掉整组，否则接在已有的后面；取不完补一行「加载更多」。 */
  function applyPage(groupId: string, page: DeliveryDeletePage, start: number) {
    const group = nodesById.value[groupId];
    if (!group) return;
    const next: Record<string, PendingDeleteNode> = { ...nodesById.value };
    const kept = start === 0 ? [] : group.childrenIds.filter((id) => next[id]?.kind === 'unit');
    if (start === 0) {
      for (const id of group.childrenIds) delete next[id];
    }
    delete next[moreNodeId(groupId)];
    const childrenIds = kept.slice();
    const seen = new Set(childrenIds);
    for (const record of page.items) {
      const id = `unit:${record.refno}`;
      if (seen.has(id)) continue;
      seen.add(id);
      next[id] = {
        id,
        kind: 'unit',
        label: record.name || `${record.type} ${slash(record.refno)}`,
        count: null,
        supersededCount: 0,
        deleted: false,
        childrenIds: [],
        record,
      };
      childrenIds.push(id);
    }
    const hasMore = page.hasMore && page.items.length > 0;
    if (hasMore) {
      const moreId = moreNodeId(groupId);
      next[moreId] = {
        id: moreId,
        kind: 'more',
        label: `加载更多（已显示 ${childrenIds.length} / ${page.total}）`,
        count: null,
        supersededCount: 0,
        deleted: false,
        childrenIds: [],
      };
      childrenIds.push(moreId);
    }
    next[groupId] = { ...group, childrenIds };
    nodesById.value = next;
    const nextPages = new Map(pages.value);
    nextPages.set(groupId, { next: start + page.items.length, total: page.total, hasMore });
    pages.value = nextPages;
  }

  /** 取一组的一页单元（同一组在途时不重发）。 */
  async function loadUnits(groupId: string, start: number): Promise<void> {
    const group = nodesById.value[groupId];
    if (!group?.scope || loadingIds.value.has(groupId)) return;
    const seq = unitsGeneration;
    setLoading(groupId, true);
    setError(groupId, null);
    try {
      const page = await source().records(group.scope, { start, limit: PENDING_DELETES_PAGE_SIZE }, activeRecordFilter());
      if (seq !== unitsGeneration) return;
      applyPage(groupId, page, start);
    } catch (error) {
      if (seq !== unitsGeneration) return;
      setError(groupId, errorMessage(error));
    } finally {
      if (seq === unitsGeneration) setLoading(groupId, false);
    }
  }

  /** 切换「全部 / 未接替 / 已被接替」口径：保留分组展开，仅作废旧单元分页；若树已就绪则重取已展开分组。 */
  function setSupersededFilter(nextMode: PendingDeletesSupersededFilter): void {
    if (supersededFilter.value === nextMode) return;
    supersededFilter.value = nextMode;
    unitsGeneration += 1;
    loadingIds.value = new Set();
    errorById.value = new Map();
    pages.value = new Map();

    const cleared: Record<string, PendingDeleteNode> = { ...nodesById.value };
    for (const [id, node] of Object.entries(cleared)) {
      if (node.kind === 'unit' || node.kind === 'more') {
        delete cleared[id];
      } else if (node.kind === 'zone' || node.kind === 'unassigned') {
        cleared[id] = { ...node, childrenIds: [] };
      }
    }
    nodesById.value = cleared;
    if (selectedId.value && !cleared[selectedId.value]) selectedId.value = null;

    if (status.value.status === 'ready') {
      for (const id of expandedIds.value) {
        if (cleared[id]?.scope) void loadUnits(id, 0);
      }
    }
  }

  /** 按位号 / refno 关键字整树搜索（重取树计数并同步重取已展开分组）。 */
  function setSearchQuery(nextQuery: string): Promise<void> {
    const trimmed = nextQuery.trim();
    if (searchQuery.value === trimmed) return Promise.resolve();
    searchQuery.value = trimmed;
    return loadTree(true);
  }

  /** 按类型过滤整树（重取树计数并同步重取已展开分组）。 */
  function setNounFilter(nextNoun: string): Promise<void> {
    const normalized = nextNoun.trim().toUpperCase();
    if (nounFilter.value === normalized) return Promise.resolve();
    nounFilter.value = normalized;
    return loadTree(true);
  }

  /** 清空接替、类型与关键字筛选，回到全量待删除树。 */
  function clearFilters(): Promise<void> {
    const hadServerFilter = searchQuery.value !== '' || nounFilter.value !== '';
    searchQuery.value = '';
    nounFilter.value = '';
    if (hadServerFilter) {
      supersededFilter.value = 'all';
      return loadTree(true);
    }
    if (supersededFilter.value !== 'all') {
      setSupersededFilter('all');
    }
    return Promise.resolve();
  }

  /** 「加载更多」：接着这一组已取到的位置取下一页。 */
  function loadMore(groupId: string): Promise<void> {
    const page = pages.value.get(groupId);
    if (!page?.hasMore) return Promise.resolve();
    return loadUnits(groupId, page.next);
  }

  function hasChildren(node: PendingDeleteNode): boolean {
    if (node.kind === 'site') return node.childrenIds.length > 0;
    if (node.kind === 'zone' || node.kind === 'unassigned') {
      const filtered = effectiveGroupCount(node, supersededFilter.value) ?? 0;
      return filtered > 0 || node.childrenIds.length > 0;
    }
    return false;
  }

  const flatRows = computed<PendingDeleteRow[]>(() => {
    const nodes = nodesById.value;
    const mode = supersededFilter.value;
    const out: PendingDeleteRow[] = [];
    const build = (id: string, depth: number) => {
      const node = nodes[id];
      if (!node) return;
      const count = effectiveGroupCount(node, mode);
      if (mode !== 'all' && (node.kind === 'site' || node.kind === 'zone' || node.kind === 'unassigned') && count === 0) {
        return;
      }
      out.push({
        id: node.id,
        kind: node.kind,
        depth,
        label: node.label,
        count,
        supersededCount: node.supersededCount,
        deleted: node.deleted,
        hasChildren: hasChildren(node),
        ...(node.record ? { record: node.record } : {}),
      });
      if (!expandedIds.value.has(id)) return;
      for (const child of node.childrenIds) build(child, depth + 1);
    };
    for (const id of rootIds.value) build(id, 0);
    return out;
  });

  function toggleExpand(id: string) {
    const next = new Set(expandedIds.value);
    if (next.has(id)) {
      next.delete(id);
      expandedIds.value = next;
      return;
    }
    const node = nodesById.value[id];
    if (!node || !hasChildren(node)) return;
    next.add(id);
    expandedIds.value = next;
    if (node.scope && !pages.value.has(id)) void loadUnits(id, 0);
  }

  /** 点行：分组行 / 单元行都只在页签内高亮；「加载更多」行点了就取下一页。 */
  function selectRow(id: string) {
    if (id.startsWith('more:')) {
      void loadMore(id.slice('more:'.length));
      return;
    }
    selectedId.value = id;
  }

  function isNodeLoading(id: string): boolean {
    return loadingIds.value.has(id);
  }

  function nodeError(id: string): string | null {
    return errorById.value.get(id) ?? null;
  }

  function reload(): Promise<void> {
    return loadTree(true);
  }

  return {
    status,
    supersededFilter,
    searchQuery,
    nounFilter,
    availableNouns,
    hasActiveFilter,
    nodesById,
    rootIds,
    expandedIds,
    selectedId,
    flatRows,
    loadTree,
    reload,
    loadUnits,
    loadMore,
    setSupersededFilter,
    setSearchQuery,
    setNounFilter,
    clearFilters,
    toggleExpand,
    selectRow,
    isNodeLoading,
    nodeError,
  };
}

export type PendingDeletesTreeStore = ReturnType<typeof usePendingDeletesTree>;
