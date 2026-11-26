/**
 * 模型树「PBS」页签的状态（gen-model 计划 `2026-11-25-pbs-tree` Phase 6）：服务端 PBS 树逐层懒加载。
 *
 * - 点开才取一层，同一节点只取一次；取失败记在节点上，收起再点开就重试。
 * - 搜索只按名字过滤已经取过的层（不跨层深搜）：命中的节点连同它的祖先留下，祖先自动展开。
 * - 服务端回 `rebuilding: true`（重建进行中）：整棵清掉，显示「重建中」，页签在前台时隔一会儿再问一次根，
 *   重建完自动取回。部署面板触发或看到重建结束时调 [`invalidatePbsTree`]，取过的树整棵重取。
 */
import { computed, ref, shallowRef, watch } from 'vue';

import type { PbsSource, PbsTreeNode } from '@/model-source/ports';

import { isGenModelV1ApiError } from '@/api/genModelV1Api';
import { getModelSource } from '@/model-source';

/** 重建中多久再问一次根。 */
export const PBS_REBUILD_POLL_MS = 5_000;

const pbsTreeEpoch = ref(0);

/** PBS 树的数据换了（开始重建 / 重建结束）：取过的树整棵重取。 */
export function invalidatePbsTree(): void {
  pbsTreeEpoch.value += 1;
}

export type PbsTreeStatus = 'idle' | 'loading' | 'ready' | 'rebuilding' | 'error';

export type PbsTreeRow = {
  id: string;
  node: PbsTreeNode;
  depth: number;
  expandable: boolean;
  expanded: boolean;
  loading: boolean;
  error: string | null;
  /** 搜索命中的是它自己（不是因为后代命中才留下的） */
  matched: boolean;
};

export type PbsTreeOptions = {
  source?: () => PbsSource;
  pollMs?: number;
};

function toggled(set: ReadonlySet<string>, id: string, present: boolean): ReadonlySet<string> {
  if (set.has(id) === present) return set;
  const next = new Set(set);
  if (present) next.add(id);
  else next.delete(id);
  return next;
}

function errorText(error: unknown): string {
  if (isGenModelV1ApiError(error)) return error.message || error.code;
  return error instanceof Error ? error.message : String(error);
}

/** 行尾的数：服务端给了构件数就显示「构件 N」（这一层下面一共多少构件，空房间是 0），旧版后端没给就退回子节点数。 */
export function pbsRowCountLabel(node: PbsTreeNode): string {
  return node.elementCount === null ? String(node.childrenCount) : `构件 ${node.elementCount}`;
}

export function usePbsTree(options: PbsTreeOptions = {}) {
  const source = options.source ?? (() => getModelSource().pbs);
  const pollMs = options.pollMs ?? PBS_REBUILD_POLL_MS;

  const nodesById = shallowRef<Record<string, PbsTreeNode>>({});
  const childIds = shallowRef<Record<string, string[]>>({});
  const rootIds = shallowRef<string[]>([]);
  const expandedIds = shallowRef<ReadonlySet<string>>(new Set());
  const loadingIds = shallowRef<ReadonlySet<string>>(new Set());
  const errors = shallowRef<Record<string, string>>({});
  const status = ref<PbsTreeStatus>('idle');
  const rootsError = ref<string | null>(null);
  const filter = ref('');
  const selectedId = ref<string | null>(null);

  let active = true;
  /** 每次清树 +1；回来的响应不是这一代发的就丢掉 */
  let generation = 0;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;

  function stopPoll(): void {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
  }

  function schedulePoll(): void {
    stopPoll();
    if (!active) return;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void loadRoots(true);
    }, pollMs);
  }

  function clearTree(): void {
    generation += 1;
    nodesById.value = {};
    childIds.value = {};
    rootIds.value = [];
    expandedIds.value = new Set();
    loadingIds.value = new Set();
    errors.value = {};
    selectedId.value = null;
  }

  function enterRebuilding(): void {
    clearTree();
    status.value = 'rebuilding';
    schedulePoll();
  }

  function remember(nodes: PbsTreeNode[]): void {
    const next = { ...nodesById.value };
    for (const node of nodes) next[node.id] = node;
    nodesById.value = next;
  }

  /** 取根。不带 `force` 时已经取过 / 正在取 / 正在等重建就什么都不做。 */
  async function loadRoots(force = false): Promise<void> {
    if (!force && status.value !== 'idle' && status.value !== 'error') return;
    stopPoll();
    clearTree();
    const seq = generation;
    status.value = 'loading';
    rootsError.value = null;
    try {
      const listing = await source().roots();
      if (seq !== generation) return;
      if (listing.rebuilding) {
        enterRebuilding();
        return;
      }
      remember(listing.nodes);
      rootIds.value = listing.nodes.map((node) => node.id);
      status.value = 'ready';
    } catch (error) {
      if (seq !== generation) return;
      rootsError.value = errorText(error);
      status.value = 'error';
    }
  }

  async function loadChildren(id: string): Promise<void> {
    if (childIds.value[id] || loadingIds.value.has(id)) return;
    const seq = generation;
    loadingIds.value = toggled(loadingIds.value, id, true);
    if (errors.value[id]) {
      const rest = { ...errors.value };
      delete rest[id];
      errors.value = rest;
    }
    try {
      const listing = await source().children(id);
      if (seq !== generation) return;
      if (listing.rebuilding) {
        enterRebuilding();
        return;
      }
      remember(listing.nodes);
      childIds.value = { ...childIds.value, [id]: listing.nodes.map((node) => node.id) };
    } catch (error) {
      if (seq !== generation) return;
      errors.value = { ...errors.value, [id]: errorText(error) };
    } finally {
      if (seq === generation) loadingIds.value = toggled(loadingIds.value, id, false);
    }
  }

  async function toggleExpand(id: string): Promise<void> {
    if (expandedIds.value.has(id)) {
      expandedIds.value = toggled(expandedIds.value, id, false);
      return;
    }
    expandedIds.value = toggled(expandedIds.value, id, true);
    await loadChildren(id);
  }

  function select(id: string): PbsTreeNode | null {
    selectedId.value = id;
    return nodesById.value[id] ?? null;
  }

  function setFilter(text: string): void {
    filter.value = text;
  }

  /** 页签不在前台时不轮询；切回来时没取过就取，还在等重建就立刻再问一次。 */
  function setActive(next: boolean): void {
    active = next;
    if (!next) {
      stopPoll();
      return;
    }
    if (status.value === 'idle' || status.value === 'error') void loadRoots();
    else if (status.value === 'rebuilding' && !pollTimer) void loadRoots(true);
  }

  const needle = computed(() => filter.value.trim().toLowerCase());

  const flatRows = computed<PbsTreeRow[]>(() => {
    const nodes = nodesById.value;
    const kids = childIds.value;
    const expanded = expandedIds.value;
    const query = needle.value;
    const searching = query.length > 0;
    const hitOf = (node: PbsTreeNode) => node.name.toLowerCase().includes(query);
    const subtreeHits = new Map<string, boolean>();
    const subtreeHit = (id: string): boolean => {
      const known = subtreeHits.get(id);
      if (known !== undefined) return known;
      const node = nodes[id];
      const hit = !!node && (hitOf(node) || (kids[id] ?? []).some(subtreeHit));
      subtreeHits.set(id, hit);
      return hit;
    };
    const rows: PbsTreeRow[] = [];
    const walk = (ids: string[], depth: number) => {
      for (const id of ids) {
        const node = nodes[id];
        if (!node || (searching && !subtreeHit(id))) continue;
        const loaded = kids[id];
        const open = expanded.has(id) || (searching && !!loaded && loaded.some(subtreeHit));
        rows.push({
          id,
          node,
          depth,
          expandable: node.childrenCount > 0,
          expanded: open,
          loading: loadingIds.value.has(id),
          error: errors.value[id] ?? null,
          matched: searching && hitOf(node),
        });
        if (open && loaded) walk(loaded, depth + 1);
      }
    };
    walk(rootIds.value, 0);
    return rows;
  });

  const stopEpochWatch = watch(pbsTreeEpoch, () => {
    if (status.value !== 'idle') void loadRoots(true);
  });

  function dispose(): void {
    stopPoll();
    stopEpochWatch();
    generation += 1;
  }

  return {
    status,
    rootsError,
    filter,
    selectedId,
    nodesById,
    flatRows,
    loadRoots,
    toggleExpand,
    select,
    setFilter,
    setActive,
    dispose,
  };
}
