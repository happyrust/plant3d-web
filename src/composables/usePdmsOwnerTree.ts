import { computed, ref, shallowRef, watch } from 'vue';

import type { TreeNodeDto } from '@/api/genModelE3dTypes';
import type { TreeHiddenScope } from '@/composables/treeHiddenScope';
import type { CheckState, FlatRow, TreeNode } from '@/composables/useModelTree';
import type { DtxCompatViewer } from '@/viewer/dtx/DtxCompatViewer';

import {
  classifyDisappearedNodes,
  fetchTreeLayerAnswers,
  isTreeNodeGoneMessage,
  reconcileTreeLayers,
  type TreeLayerAnswer,
  type TreeRefreshReport,
} from '@/composables/pdmsTreeRefresh';
import { aggregateCheckState, recomputeViewAncestors } from '@/composables/useModelTree';
import { useModelTreeSourceStore } from '@/composables/useModelTreeSourceStore';
import { collectLoadedSubtreeIds, useSceneGraphOps } from '@/composables/useSceneGraph';
import { getModelSource } from '@/model-source';
import { parseTreeSearchRefno } from '@/utils/refnoKey';
import { flyToScope } from '@/viewer/camera/focusScope';

export const NOUN_TYPES = [
  'PIPE', 'BRAN', 'EQUI', 'SUPP', 'STRU', 'WALL', 'SWALL', 'GWALL',
  'VALV', 'ELBO', 'TEE', 'FLAN', 'CATE', 'HANG', 'FITT',
] as const;

export type NounType = typeof NOUN_TYPES[number]

function normalizeRefnoKey(value: string): string {
  // 统一前端内部使用的 refno key：
  // - 去掉 SurrealDB recordId 包装（例如 pe:⟨17496_123456⟩ -> 17496_123456）
  // - 兼容 123/456 与 123,456
  const raw = String(value || '').trim();
  if (!raw) return '';
  const match = raw.match(/[⟨<]([^⟩>]+)[⟩>]/);
  const core = match?.[1] ?? raw;
  return core.replace(/\//g, '_').replace(/,/g, '_');
}

function isPdmsRefnoKey(value: string): boolean {
  // 17496_171640（dbno_refno）。只要是纯数字 + "_" + 纯数字即可。
  return /^\d+_\d+$/.test(value);
}

function formatBadRefno(value: string): string {
  const s = String(value || '');
  return s.length > 120 ? `${s.slice(0, 120)}...` : s;
}

function wrapSurrealThingId(value: string): string {
  const key = normalizeRefnoKey(value);
  if (!key) return '';
  // 已经是 ⟨...⟩ / <...> 形式则不重复包裹
  if (/[⟨<].*[⟩>]/.test(String(value || ''))) return String(value || '').trim();
  // 用 ASCII "<...>"，避免 Unicode 角括号在部分服务端/代理层被错误处理。
  return `<${key}>`;
}

function shouldRetryWithWrappedId(errorMessage: string | null | undefined): boolean {
  const msg = String(errorMessage || '');
  // 后端 Surreal 查询构造失败/解析失败时常会带 SQL/rs_surreal 字样
  return msg.includes('rs_surreal') || msg.includes('SQL:') || msg.includes('query_ancestor_refnos failed');
}

/** 重载时问「藏着的节点名下有哪些构件」（`hiddenScopeUnder`），同时向后端问几个节点 */
const HIDDEN_SCOPE_CONCURRENCY = 4;

function dtoToTreeNode(dto: TreeNodeDto, parentId: string | null): TreeNode {
  const node: TreeNode = {
    id: normalizeRefnoKey(dto.refno),
    name: dto.name,
    type: dto.noun,
    parentId,
    childrenIds: [],
  };
  // 只有 gen-model-v1 的 DTO 带 dbnum / short_name；legacy 的节点对象与从前逐字段相同
  if (typeof dto.dbnum === 'number' && Number.isFinite(dto.dbnum)) node.dbnum = dto.dbnum;
  const shortName = typeof dto.short_name === 'string' ? dto.short_name.trim() : '';
  if (shortName && shortName !== dto.name) node.shortName = shortName;
  return node;
}

export function usePdmsOwnerTree(viewerRef: { value: DtxCompatViewer | null }) {
  const sceneGraph = useSceneGraphOps(viewerRef);
  const treeSourceStore = useModelTreeSourceStore();
  // 取数一律经数据源端口（plan 2026-09-06 P2-2）：`legacy` 下每个方法就是原来那个 e3d* 函数的一次转发，
  // `gen-model-v1` 下换成 /api/v1 适配器（虚拟根 + 节点映射）。状态机本身不动。
  const treeSource = getModelSource().tree;
  const treeLoadError = ref<string | null>(null);

  const nodesById = shallowRef<Record<string, TreeNode>>({});
  const rootIds = ref<string[]>([]);

  const expandedIds = ref<Set<string>>(new Set());
  const selectedIds = ref<Set<string>>(new Set());
  const lastAnchorIndex = ref<number | null>(null);

  const filterText = ref('');
  const typeQuery = ref('');
  const selectedTypes = ref<Set<string>>(new Set());
  const customTypes = ref<Set<string>>(new Set());
  /** 后端给的类型清单；没加载到时为空，界面退回 `NOUN_TYPES`。 */
  const availableNouns = ref<{ noun: string; count: number }[]>([]);
  const availableNounsLoading = ref(false);
  const availableNounsError = ref<string | null>(null);
  let availableNounsLoaded = false;

  const searchItems = ref<TreeNodeDto[]>([]);
  const searchLoading = ref(false);
  const searchError = ref<string | null>(null);

  const checkStateById = ref<Map<string, CheckState>>(new Map());

  function yieldToMainThread(): Promise<void> {
    return new Promise((resolve) => {
      if ('requestIdleCallback' in window) {
        requestIdleCallback(() => resolve(), { timeout: 10 });
      } else {
        setTimeout(resolve, 1);
      }
    });
  }

  function yieldToNextFrame(): Promise<void> {
    return new Promise((resolve) => {
      window.requestAnimationFrame(() => resolve());
    });
  }

  const childrenCountById = ref<Map<string, number | null>>(new Map());
  const childrenLoadedById = new Set<string>();
  const childrenLoadingById = new Set<string>();

  // 当前视图里的父节点：refno → 父 refno 集。解析视图下一个元素可以同时挂在主位置和收录它的 GPSET 下，
  // `parentId` 只记主位置；勾选聚合要沿这里的全部父节点上推。
  const viewParentsById = new Map<string, Set<string>>();

  function linkViewParent(childId: string, parentId: string) {
    let parents = viewParentsById.get(childId);
    if (!parents) {
      parents = new Set();
      viewParentsById.set(childId, parents);
    }
    parents.add(parentId);
  }

  function viewParentsOf(id: string): string[] {
    const parentId = nodesById.value[id]?.parentId;
    const linked = viewParentsById.get(id);
    if (!linked || linked.size === 0) return parentId ? [parentId] : [];
    if (!parentId || linked.has(parentId)) return [...linked];
    return [parentId, ...linked];
  }

  /**
   * 这个节点的上级里有没有满足条件的：沿树往上找，主位置的父链和解析视图下收录它的分组都算（同 `viewParentsOf`）。
   * 只看已经取进树里的层；节点自己不算。走过的节点不再走：同一个上级经主位置和分组两条线都能到，分组的收录关系也不保证没有环。
   */
  function hasAncestorWhere(id: string, test: (ancestorId: string) => boolean): boolean {
    const start = normalizeRefnoKey(id);
    const seen = new Set<string>([start]);
    const pending = viewParentsOf(start);
    while (pending.length > 0) {
      const current = pending.pop()!;
      if (seen.has(current)) continue;
      seen.add(current);
      if (test(current)) return true;
      pending.push(...viewParentsOf(current));
    }
    return false;
  }

  // 空闲预取：用户展开一层后，把「下一层」的 children 也拉进树——钻取式浏览的
  // 下一次展开直接命中 childrenLoadedById，不再等后端往返。只挂用户主动展开
  // （toggleExpand）：批量路径（setVisible 级联 / 祖先链定位）不预取，免得一次
  // 定位放大成整棵子树的请求风暴。预算 = 单次排队上限，逐条串行发。
  const PREFETCH_CHILDREN_BUDGET = 8;
  let prefetchSeq = 0;
  const prefetchQueue: string[] = [];
  let prefetchRunning = false;

  const SUBTREE_MAX_DEPTH = 256;
  const SUBTREE_LIMIT = 200_000;

  /** 眼睛把可见态同步到场景：每批 refno 数与每帧最多占用的主线程时间 */
  const SCENE_VISIBLE_BATCH = 256;
  const SCENE_VISIBLE_FRAME_BUDGET_MS = 8;

  // 缓存 queryVisibleInstRefnos 结果，避免选中组节点时重复请求后端
  const visibleInstCache = new Map<string, string[]>();
  // 同一节点在途的那次查询：选中、隔离、定位前后脚问同一个节点时只发一次
  const visibleInstPending = new Map<string, Promise<string[]>>();

  function resetAllState() {
    nodesById.value = {};
    rootIds.value = [];
    expandedIds.value = new Set();
    selectedIds.value = new Set();
    lastAnchorIndex.value = null;

    filterText.value = '';
    typeQuery.value = '';
    selectedTypes.value = new Set();
    customTypes.value = new Set();

    searchItems.value = [];
    searchLoading.value = false;
    searchError.value = null;

    checkStateById.value = new Map();
    childrenCountById.value = new Map();
    childrenLoadedById.clear();
    childrenLoadingById.clear();
    viewParentsById.clear();
    prefetchSeq++;
    prefetchQueue.length = 0;
    invalidateVisibleInsts();
  }

  function rebuildInitialChecks() {
    const next = new Map<string, CheckState>();
    for (const id of Object.keys(nodesById.value)) {
      next.set(id, 'checked');
    }
    checkStateById.value = next;
  }

  /** 定位从哪个根往下找：祖先链落在「分组」分区（链尾是分组根）就从分组根走，否则从世界根走。 */
  function pickStartRoot(ancestorSet: ReadonlySet<string>, fallback: string): string {
    return rootIds.value.find((id) => ancestorSet.has(id)) ?? fallback;
  }

  const allTypes = computed(() => {
    const set = new Set<string>();
    for (const id of Object.keys(nodesById.value)) {
      const t = nodesById.value[id]?.type;
      if (t) set.add(t);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  });

  const filteredTypes = computed(() => {
    const q = typeQuery.value.trim().toLowerCase();
    const list = allTypes.value;
    if (!q) return list;
    return list.filter((t) => t.toLowerCase().includes(q));
  });

  const flatRows = computed(() => {
    const nodes = nodesById.value;
    const roots = rootIds.value;
    const out: FlatRow[] = [];

    const keyword = filterText.value.trim().toLowerCase();
    const refno = parseTreeSearchRefno(keyword);
    const hasText = keyword.length > 0;
    const hasType = selectedTypes.value.size > 0;
    const filterActive = hasText || hasType;

    const matchMemo = new Map<string, boolean>();
    const matchVisiting = new Set<string>();

    const subtreeMatches = (id: string): boolean => {
      const cached = matchMemo.get(id);
      if (cached !== undefined) return cached;

      if (matchVisiting.has(id)) {
        matchMemo.set(id, false);
        return false;
      }
      matchVisiting.add(id);

      const node = nodes[id];
      if (!node) {
        matchVisiting.delete(id);
        matchMemo.set(id, false);
        return false;
      }

      const textMatches = !hasText || node.id === refno || node.name.toLowerCase().includes(keyword);
      let ok = textMatches && (!hasType || selectedTypes.value.has(node.type));
      if (!ok) {
        for (const childId of node.childrenIds) {
          if (subtreeMatches(childId)) {
            ok = true;
            break;
          }
        }
      }

      matchMemo.set(id, ok);
      matchVisiting.delete(id);
      return ok;
    };

    const hasChildren = (id: string, node: TreeNode): boolean => {
      if (node.childrenIds.length > 0) return true;
      const cnt = childrenCountById.value.get(id);
      return typeof cnt === 'number' && cnt > 0;
    };

    // 解析视图下同一元素可以同时挂在主位置和收录它的 GPSET 下，两处都出行：防环只看当前祖先链。
    const onPath = new Set<string>();
    const MAX_DEPTH = 256;

    const build = (id: string, depth: number, viewParentId: string | null) => {
      if (depth > MAX_DEPTH) return;
      if (onPath.has(id)) return;

      const node = nodes[id];
      if (!node) return;

      if (filterActive && !subtreeMatches(id)) return;

      const row: FlatRow = {
        id: node.id,
        name: node.name,
        type: node.type,
        depth,
        hasChildren: hasChildren(id, node),
      };
      if (node.dbnum !== undefined) {
        row.dbnum = node.dbnum;
        const parentId = viewParentId ?? node.parentId;
        const parentDbnum = parentId ? nodes[parentId]?.dbnum : undefined;
        if (parentDbnum !== node.dbnum) row.dbBoundary = true;
      }
      if (node.shortName !== undefined) row.shortName = node.shortName;
      const via = viewParentId ? nodes[viewParentId]?.groupMemberVia?.[id] : undefined;
      if (via !== undefined) {
        row.secondary = true;
        if (via) row.via = via;
      }
      // 规则成员：`groupMemberVia[id]` 是 null（没有经由的 GPITEM），所以 `secondary` 为真而 `via` 不出现；
      // `groupRule` 是独立的承载位，两者同时为真时行只画「规则」角标。
      const rule = viewParentId ? nodes[viewParentId]?.groupRule?.[id] : undefined;
      if (rule === true) row.rule = true;
      if (node.unresolvedCount) row.unresolvedCount = node.unresolvedCount;
      if (node.groupViewUnsupported) row.groupViewUnsupported = true;
      out.push(row);

      const shouldExpand = filterActive || expandedIds.value.has(id);
      if (!shouldExpand) return;

      onPath.add(id);
      for (const childId of node.childrenIds) {
        build(childId, depth + 1, id);
      }
      onPath.delete(id);
    };

    for (const rootId of roots) build(rootId, 0, null);
    return out;
  });

  async function ensureChildrenLoaded(parentId: string) {
    const parentKey = normalizeRefnoKey(parentId);
    const parent = nodesById.value[parentKey];
    if (!parent) return;

    if (childrenLoadedById.has(parentKey) || childrenLoadingById.has(parentKey)) return;

    childrenLoadingById.add(parentKey);
    try {
      let resp = await treeSource.children(parentKey, 2000);
      if (!resp.success && shouldRetryWithWrappedId(resp.error_message)) {
        resp = await treeSource.children(wrapSurrealThingId(parentKey), 2000);
      }
      if (!resp.success) throw new Error(resp.error_message || 'children api failed');

      const nextNodes: Record<string, TreeNode> = { ...nodesById.value };
      const nextChildrenCount = new Map(childrenCountById.value);

      // 缺省按 checked 处理，避免出现“父节点可见但新加载子节点默认不可见”的反直觉情况。
      const parentCheck = checkStateById.value.get(parentKey) || 'checked';
      const inheritState: CheckState = parentCheck === 'unchecked' ? 'unchecked' : 'checked';
      const forceInherit = parentCheck !== 'indeterminate';

      const childrenIds: string[] = [];
      const inheritedIds: string[] = [];
      const memberVia: Record<string, string | null> = {};
      // 规则成员（后端 `rule: true`）：与 `memberVia` 并列，`groupMemberVia[id]` 为 null 但这一格为 true。
      const memberRule: Record<string, boolean> = {};
      let keptOwnState = false;
      for (const dto of resp.children) {
        const id = normalizeRefnoKey(dto.refno);
        // 后端若返回“子列表包含自身”，会污染树结构（self-parent / 环），导致 recomputeParents 死循环卡死。
        if (id === parentKey) {
          console.warn('[pdms-tree] children api returned self, ignored:', { parentId: parentKey, id });
          continue;
        }
        childrenIds.push(id);
        linkViewParent(id, parentKey);

        // 分组在解析视图下收录的二级成员：主位置在别处，不改它的 parentId，也不动它已有的勾选态。
        const secondary = dto.secondary === true;
        if (secondary) memberVia[id] = dto.via ? normalizeRefnoKey(dto.via) : null;
        // 规则成员：后端给 `rule: true` + `via: null` + `secondary: true`。形状与普通二级成员一样落在
        // `memberVia` 里（null 表示没有经由的 GPITEM），另外在 `memberRule` 记一笔供行渲染选角标。
        if (dto.rule === true) memberRule[id] = true;
        const existing = nextNodes[id];
        if (!existing) {
          nextNodes[id] = dtoToTreeNode(dto, secondary ? null : parentKey);
        } else if (!secondary) {
          nextNodes[id] = { ...existing, parentId: parentKey };
        }

        nextChildrenCount.set(id, dto.children_count ?? null);

        if (secondary && checkStateById.value.has(id)) {
          keptOwnState = true;
          continue;
        }
        inheritedIds.push(id);

        // 若父节点处于确定态（checked/unchecked），则子节点显隐应与父保持一致；
        // 若父为 indeterminate，则仅在子节点无状态时才继承，避免覆盖“局部子树”显隐差异。
        if (forceInherit || !checkStateById.value.has(id)) checkStateById.value.set(id, inheritState);
      }

      const kept = new Set(childrenIds);
      for (const staleId of parent.childrenIds) {
        if (!kept.has(staleId)) viewParentsById.get(staleId)?.delete(parentKey);
      }
      const nextParent: TreeNode = { ...parent, childrenIds };
      delete nextParent.groupMemberVia;
      delete nextParent.groupRule;
      delete nextParent.unresolvedCount;
      delete nextParent.groupViewUnsupported;
      if (Object.keys(memberVia).length > 0) nextParent.groupMemberVia = memberVia;
      if (Object.keys(memberRule).length > 0) nextParent.groupRule = memberRule;
      if (resp.unresolved && resp.unresolved.length > 0) nextParent.unresolvedCount = resp.unresolved.length;
      // 新前端 × 老服务端：GPSET 下仍是存储视图（GPITEM 槽本身），照物理视图显示、行上提示
      if (resp.view === 'stored' && parent.type.toUpperCase() === 'GPSET') nextParent.groupViewUnsupported = true;
      nextNodes[parentKey] = nextParent;

      childrenLoadedById.add(parentKey);
      nodesById.value = nextNodes;
      childrenCountById.value = nextChildrenCount;

      // 按需加载：新加载到树里的节点也需要继承可见性状态，以便后续实例加载时能回放状态
      sceneGraph.setVisible(inheritedIds, inheritState !== 'unchecked');
      if (keptOwnState) {
        checkStateById.value.set(parentKey, aggregateCheckState(childrenIds, (key) => checkStateById.value.get(key)));
        recomputeParents(parentKey);
      }
    } finally {
      childrenLoadingById.delete(parentKey);
    }
  }

  function scheduleChildrenPrefetch(parentId: string) {
    const seq = prefetchSeq;
    const parent = nodesById.value[normalizeRefnoKey(parentId)];
    if (!parent) return;
    for (const childId of parent.childrenIds) {
      if (prefetchQueue.length >= PREFETCH_CHILDREN_BUDGET) break;
      if (childrenLoadedById.has(childId) || childrenLoadingById.has(childId)) continue;
      const count = childrenCountById.value.get(childId);
      if (typeof count === 'number' && count <= 0) continue;
      if (!prefetchQueue.includes(childId)) prefetchQueue.push(childId);
    }
    if (!prefetchRunning) void runChildrenPrefetch(seq);
  }

  async function runChildrenPrefetch(seq: number) {
    prefetchRunning = true;
    try {
      while (seq === prefetchSeq && prefetchQueue.length > 0) {
        // 让出主线程：预取不许跟用户的下一次点击抢帧。
        await yieldToMainThread();
        const id = prefetchQueue.shift();
        if (!id || seq !== prefetchSeq) break;
        // ensureChildrenLoaded 自带 childrenLoadedById / childrenLoadingById 去重，
        // 预取与真实展开共享同一条加载路径，副作用（勾选继承 / 可见性回放）同形。
        // 预取失败静默跳过：真实展开会再试并在原路径上报错，后台不重复制造噪音。
        await ensureChildrenLoaded(id).catch(() => undefined);
      }
    } finally {
      prefetchRunning = false;
      // seq 换代退出的 runner 可能留下新入队的项，补一个按当前 seq 的 runner。
      if (prefetchQueue.length > 0) void runChildrenPrefetch(prefetchSeq);
    }
  }

  function toggleExpand(id: string) {
    const set = new Set(expandedIds.value);
    if (set.has(id)) {
      set.delete(id);
      expandedIds.value = set;
      return;
    }

    set.add(id);
    expandedIds.value = set;
    // 展开完成后顺带预取「下一层」：已加载的节点 ensureChildrenLoaded 直接 resolve，
    // 折叠再展开同样会预热。
    void ensureChildrenLoaded(id).then(() => scheduleChildrenPrefetch(id));
  }

  function setFilter(text: string) {
    filterText.value = text;
  }

  watch(
    () => [filterText.value, selectedTypes.value] as const,
    ([text, types], _previous, onCleanup) => {
      const q = text.trim();
      searchItems.value = [];
      searchLoading.value = q.length >= 2;
      searchError.value = null;
      if (!searchLoading.value) return;

      let cancelled = false;
      const timer = setTimeout(async () => {
        try {
          const nouns = types.size > 0 ? Array.from(types) : undefined;
          const resp = await treeSource.search({ keyword: q, nouns, limit: 50 });
          if (cancelled) return;
          if (resp.success) searchItems.value = resp.items;
          else searchError.value = resp.error_message || '搜索失败';
        } catch (e) {
          if (!cancelled) searchError.value = e instanceof Error ? e.message : String(e);
        } finally {
          if (!cancelled) searchLoading.value = false;
        }
      }, 250);
      // 关键词、类型改变或组件卸载时，已返回的旧查询也不再更新当前列表。
      onCleanup(() => {
        cancelled = true;
        clearTimeout(timer);
      });
    }
  );

  function setTypeQuery(text: string) {
    typeQuery.value = text;
  }

  function toggleType(type: string) {
    const set = new Set(selectedTypes.value);
    if (set.has(type)) {
      set.delete(type);
    } else {
      set.add(type);
    }
    selectedTypes.value = set;
  }

  async function loadAvailableNouns(force = false) {
    if (!treeSource.nouns) return;
    if (availableNounsLoading.value) return;
    if (availableNounsLoaded && !force) return;
    availableNounsLoading.value = true;
    availableNounsError.value = null;
    try {
      availableNouns.value = await treeSource.nouns();
      availableNounsLoaded = true;
    } catch (e) {
      availableNounsError.value = e instanceof Error ? e.message : String(e);
    } finally {
      availableNounsLoading.value = false;
    }
  }

  function typeOptionNames(): string[] {
    return availableNouns.value.length > 0
      ? availableNouns.value.map((row) => row.noun)
      : [...NOUN_TYPES];
  }

  function selectAllTypes() {
    const set = new Set<string>(typeOptionNames());
    for (const t of customTypes.value) set.add(t);
    selectedTypes.value = set;
  }

  function clearAllTypes() {
    selectedTypes.value = new Set();
  }

  function addCustomType(type: string) {
    const t = type.trim().toUpperCase();
    if (!t) return false;
    if (typeOptionNames().includes(t) || customTypes.value.has(t)) {
      if (!selectedTypes.value.has(t)) {
        const selected = new Set(selectedTypes.value);
        selected.add(t);
        selectedTypes.value = selected;
      }
      return true;
    }

    const newCustom = new Set(customTypes.value);
    newCustom.add(t);
    customTypes.value = newCustom;

    const newSelected = new Set(selectedTypes.value);
    newSelected.add(t);
    selectedTypes.value = newSelected;

    return true;
  }

  function removeCustomType(type: string) {
    const newCustom = new Set(customTypes.value);
    newCustom.delete(type);
    customTypes.value = newCustom;

    const newSelected = new Set(selectedTypes.value);
    newSelected.delete(type);
    selectedTypes.value = newSelected;
  }

  function collectLoadedSubtreeRefnos(rootId: string): string[] {
    const nodes = nodesById.value;
    return collectLoadedSubtreeIds(
      rootId,
      (id) => nodes[id]?.childrenIds,
      { maxDepth: SUBTREE_MAX_DEPTH, maxNodes: SUBTREE_LIMIT },
    );
  }

  /** 树里有这个节点，后端说它有子节点，但还没取回来。 */
  function hasUnloadedChildren(id: string): boolean {
    if (!nodesById.value[id] || childrenLoadedById.has(id)) return false;
    return (childrenCountById.value.get(id) ?? 0) > 0;
  }

  /**
   * 从 web-server 查询指定 refno 的子树所有 refnos
   */
  async function querySubtreeRefnos(refno: string): Promise<string[]> {
    try {
      const normalizedRefno = normalizeRefnoKey(refno);
      let resp = await treeSource.subtreeRefnos(normalizedRefno, { includeSelf: true });
      if (!resp.success && shouldRetryWithWrappedId(resp.error_message)) {
        resp = await treeSource.subtreeRefnos(wrapSurrealThingId(normalizedRefno), { includeSelf: true });
      }
      
      if (!resp.success) {
        console.error('[pdms-tree] querySubtreeRefnos failed:', resp.error_message);
        return [];
      }

      // 全项目统一使用 "_" refno 格式
      return (resp.refnos || []).map((r) => normalizeRefnoKey(String(r))).filter(Boolean);
    } catch (e) {
      console.error('[pdms-tree] querySubtreeRefnos error:', e);
      return [];
    }
  }

  /**
   * 查询“可见几何实例”相关的 refnos（子孙 + 自身）。没查到（请求失败）回 `null`，和「查到了、是空的」分得开。
   */
  async function fetchVisibleInstRefnos(refno: string): Promise<string[] | null> {
    try {
      const normalizedRefno = normalizeRefnoKey(refno);
      let resp = await treeSource.visibleInsts(normalizedRefno);
      if (!resp.success && shouldRetryWithWrappedId(resp.error_message)) {
        resp = await treeSource.visibleInsts(wrapSurrealThingId(normalizedRefno));
      }
      if (!resp.success) {
        console.error('[pdms-tree] queryVisibleInstRefnos failed:', resp.error_message);
        return null;
      }
      return (resp.refnos || []).map((r) => normalizeRefnoKey(String(r))).filter(Boolean);
    } catch (e) {
      console.error('[pdms-tree] queryVisibleInstRefnos error:', e);
      return null;
    }
  }

  /**
   * 查询“可见几何实例”相关的 refnos（子孙 + 自身），用于切换 instances.json 里的显示/隐藏。没查到按空表算。
   */
  async function queryVisibleInstRefnos(refno: string): Promise<string[]> {
    return (await fetchVisibleInstRefnos(refno)) ?? [];
  }

  /** 按祖先查到的构件清单全部作废；在途的那几次查完也不再记。 */
  function invalidateVisibleInsts() {
    visibleInstCache.clear();
    visibleInstPending.clear();
  }

  /**
   * 带缓存的 queryVisibleInstRefnos，给「树里这棵子树没取全」时的选中 / 隔离 / 定位用：名下有几何的构件
   * 按祖先一次查回来，不为此把子树逐层取进树里。查空（含失败）不记，下次再查。
   */
  function queryVisibleInstRefnosCached(refno: string): Promise<string[]> {
    const key = normalizeRefnoKey(refno);
    const cached = visibleInstCache.get(key);
    if (cached) return Promise.resolve(cached);
    const pending = visibleInstPending.get(key);
    if (pending) return pending;

    const request: Promise<string[]> = queryVisibleInstRefnos(key).then((refnos) => {
      // 等的这会儿清单被作废过：这次的结果只交给等它的人，不记
      if (visibleInstPending.get(key) === request) {
        visibleInstPending.delete(key);
        if (refnos.length > 0) visibleInstCache.set(key, refnos);
      }
      return refnos;
    });
    visibleInstPending.set(key, request);
    return request;
  }

  /**
   * 这个节点下面、树上藏着的最上一层节点：从它往下只穿过「部分藏着」（半选）的节点，遇到藏着的收下、不再往下
   * （它下面的都跟着它）。节点自己不是半选就回空表：整个显示着的下面没有藏着的；整个藏着的不归这里管
   * （重载按场景里的可见态定）。只看已经取进树里的层。
   */
  function hiddenTopNodesUnder(id: string): string[] {
    const root = normalizeRefnoKey(id);
    const nodes = nodesById.value;
    const states = checkStateById.value;
    if (!nodes[root] || states.get(root) !== 'indeterminate') return [];
    const hidden: string[] = [];
    // 解析视图下同一个节点可以经几个父节点到达（分组成员），只看一次
    const seen = new Set<string>([root]);
    const pending: string[] = [root];
    while (pending.length > 0) {
      const current = pending.pop()!;
      for (const childId of nodes[current]?.childrenIds ?? []) {
        if (seen.has(childId) || !nodes[childId]) continue;
        seen.add(childId);
        const state = states.get(childId);
        if (state === 'unchecked') hidden.push(childId);
        else if (state === 'indeterminate') pending.push(childId);
      }
    }
    return hidden;
  }

  /**
   * 重载定新增的构件显不显示时问的（见 `treeHiddenScope`）：这个节点下面藏着的那些节点，名下现在各有哪些构件。
   * 现查，不用 `visibleInstCache`：那份是以前查到的清单，这次新增的构件不在里面。没有藏着的节点回 `null`，不发请求；
   * 一个节点没查到（请求失败，或问到一半被叫停、没轮到它）记进 `failed`，别的照常。
   */
  async function hiddenScopeUnder(id: string, signal?: AbortSignal): Promise<TreeHiddenScope | null> {
    const hiddenNodes = hiddenTopNodesUnder(id);
    if (hiddenNodes.length === 0) return null;
    const found: (string[] | null)[] = hiddenNodes.map(() => null);
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < hiddenNodes.length && !signal?.aborted) {
        const index = next++;
        found[index] = await fetchVisibleInstRefnos(hiddenNodes[index]!);
      }
    };
    await Promise.all(Array.from({ length: Math.min(HIDDEN_SCOPE_CONCURRENCY, hiddenNodes.length) }, worker));
    const refnos = new Set<string>();
    const failed: string[] = [];
    hiddenNodes.forEach((node, index) => {
      const members = found[index];
      if (!members) {
        failed.push(node);
        return;
      }
      refnos.add(node);
      for (const refno of members) refnos.add(refno);
    });
    return { refnos, failed };
  }

  async function setSceneVisibleInBatches(refnos: string[], visible: boolean): Promise<void> {
    const viewer = viewerRef.value;
    if (!viewer) return;
    if (!refnos || refnos.length === 0) return;

    // 关键：不要把大量 refno 堆进 useSceneGraphOps.pendingVisible（否则 flush 会一次性 setObjectsVisible 导致长时间阻塞）。
    // 直接分批调用 compat.scene.setObjectsVisible，每帧做满时间预算就让出一帧（每批只改对象标志字节，纹理下一帧才上传）。
    let frameStart = performance.now();
    for (let i = 0; i < refnos.length; i += SCENE_VISIBLE_BATCH) {
      viewer.scene.setObjectsVisible(refnos.slice(i, i + SCENE_VISIBLE_BATCH), visible);

      if (i + SCENE_VISIBLE_BATCH < refnos.length && performance.now() - frameStart >= SCENE_VISIBLE_FRAME_BUDGET_MS) {
        // 让浏览器有机会渲染与响应输入，避免“看起来卡死”
        await yieldToNextFrame();
        frameStart = performance.now();
      }
    }
  }

  /**
   * 批量设置状态，只处理已加载到树中的节点，避免遍历大量未加载节点；返回改到的节点（中途取消回空表）
   */
  async function setCheckStateDeep(id: string, state: CheckState, guard?: () => boolean): Promise<string[]> {
    const nodes = nodesById.value;
    const stack: string[] = [id];
    const toUpdate: string[] = [];
    // 解析视图下同一节点可以经多个父节点到达（分组成员），只收一次。
    const seen = new Set<string>();
    
    // 先收集所有需要更新的节点（只处理已加载的）
    while (stack.length > 0) {
      if (guard && !guard()) return [];
      const cur = stack.pop();
      if (!cur || seen.has(cur)) continue;
      seen.add(cur);
      
      // 只处理已加载到树中的节点
      if (nodes[cur]) {
        toUpdate.push(cur);
        const node = nodes[cur];
        if (node) {
          for (const childId of node.childrenIds) {
            if (nodes[childId]) {
              stack.push(childId);
            }
          }
        }
      }
    }
    
    // 批量更新状态，避免频繁触发响应式更新
    if (toUpdate.length > 0) {
      const batchSize = 1000;
      for (let i = 0; i < toUpdate.length; i += batchSize) {
        if (guard && !guard()) return [];
        const batch = toUpdate.slice(i, i + batchSize);
        for (const cur of batch) {
          checkStateById.value.set(cur, state);
        }
        
        // 让出控制权
        if (i + batchSize < toUpdate.length) {
          if (guard && !guard()) return [];
          await new Promise(resolve => {
            if ('requestIdleCallback' in window) {
              requestIdleCallback(() => resolve(undefined), { timeout: 10 });
            } else {
              setTimeout(resolve, 1);
            }
          });
        }
      }
    }
    return toUpdate;
  }

  function recomputeParents(id: string) {
    const nodes = nodesById.value;
    recomputeViewAncestors(id, {
      parentsOf: viewParentsOf,
      childrenOf: (parentId) => nodes[parentId]?.childrenIds,
      stateOf: (key) => checkStateById.value.get(key),
      setState: (key, state) => {
        checkStateById.value.set(key, state);
      },
    });
  }

  let setVisibleSeq = 0;

  async function setVisible(id: string, visible: boolean) {
    const viewer = viewerRef.value;
    if (!viewer) return;

    // Debug: 分段禁用以定位卡死点（改这里的开关即可，不用反复注释多处代码）
    const DEBUG = {
      // true: 不调用 /api/e3d/visible-insts，直接只切换当前 refno
      skipVisibleInstsApi: false,
      // true: 不对三维场景应用可见性（仅更新树 eye 状态）
      skipSceneApply: false,
      // true: 不做已加载子孙的 eye 批量更新/父节点重算（仅更新当前节点）
      skipTreeCascade: false,
      // true: 输出耗时日志（console）
      logTiming: false,
    };

    const rootId = normalizeRefnoKey(id);
    const desiredState: CheckState = visible ? 'checked' : 'unchecked';

    const seq = ++setVisibleSeq;
    // 先更新当前节点的 eye（提升响应感）；子孙节点由 setCheckStateDeep 批量更新
    checkStateById.value.set(rootId, desiredState);
    let updated: string[] = [];

    // 先同步树侧 eye（子节点应跟随父节点变化），再异步应用到三维与 instances.json。
    // 只改树里已加载的节点：没展开过的子孙在 ensureChildrenLoaded 时继承父节点的确定态，
    // 不必为了勾选状态把整棵子树逐层拉下来（一个 ZONE 就是几百次串行 tree/children）。
    if (!DEBUG.skipTreeCascade) {
      const t2 = DEBUG.logTiming ? performance.now() : 0;
      updated = await setCheckStateDeep(rootId, desiredState, () => seq === setVisibleSeq);
      if (DEBUG.logTiming) {
        console.log('[pdms-tree][perf] apply tree checkState', { refno: rootId, ms: performance.now() - t2 });
      }
    }
    if (seq !== setVisibleSeq) return;
    if (!DEBUG.skipTreeCascade) {
      const t3 = DEBUG.logTiming ? performance.now() : 0;
      recomputeParents(rootId);
      // 级联改到的节点若还挂在别处（主位置 ↔ 收录它的 GPSET），那些位置的父节点也要重算。
      for (const id of updated) {
        if (id !== rootId && viewParentsOf(id).length > 1) recomputeParents(id);
      }
      if (DEBUG.logTiming) {
        // recomputeParents 可能会遍历父节点的所有 childrenIds（子数很大时可能阻塞）
        console.log('[pdms-tree][perf] recomputeParents', { refno: rootId, ms: performance.now() - t3 });
      }
    }

    // 关键：不在前端递归遍历子树；改为后端一次性返回“可见实例 refnos（含子孙 + 自身）”
    const t0 = DEBUG.logTiming ? performance.now() : 0;
    // 显示之前可能刚生成了新的模型：以前按祖先查到的清单都作废，这次查到的记下来给选中 / 隔离 / 定位用。
    if (visible) invalidateVisibleInsts();
    let refnos = DEBUG.skipVisibleInstsApi ? [rootId] : await queryVisibleInstRefnos(rootId);
    if (seq !== setVisibleSeq) return;
    if (!DEBUG.skipVisibleInstsApi && refnos.length > 0) visibleInstCache.set(rootId, [...refnos]);

    if (refnos.length === 0) {
      // 兜底：至少切换自身
      refnos = [rootId];
    } else if (!refnos.includes(rootId)) {
      // 需求：包含自己
      refnos.unshift(rootId);
    }

    // 去重 + 规范化
    const dedup: string[] = Array.from(new Set(refnos.map((r) => normalizeRefnoKey(r)).filter(Boolean)));
    if (DEBUG.logTiming) {
      console.log('[pdms-tree][perf] visible-insts+dedup', { refno: rootId, count: dedup.length, ms: performance.now() - t0 });
    }

    if (!DEBUG.skipSceneApply) {
      const t1 = DEBUG.logTiming ? performance.now() : 0;
      await setSceneVisibleInBatches(dedup, visible);
      if (DEBUG.logTiming) {
        console.log('[pdms-tree][perf] apply scene visible', { refno: rootId, count: dedup.length, ms: performance.now() - t1 });
      }
    }
  }

  function clearSelectionInScene(viewer: DtxCompatViewer) {
    const selectedObjectIds = viewer.scene.selectedObjectIds;
    if (selectedObjectIds && selectedObjectIds.length > 0) {
      viewer.scene.setObjectsSelected(selectedObjectIds, false);
    }
  }

  let selectionSyncSeq = 0;

  async function syncSceneSelection() {
    const viewer = viewerRef.value;
    if (!viewer) return;

    const seq = ++selectionSyncSeq;
    clearSelectionInScene(viewer);

    const union = new Set<string>();
    for (const id of selectedIds.value) {
      const localIds = collectLoadedSubtreeRefnos(id);
      for (const refno of localIds) union.add(refno);
      if (!localIds.some(hasUnloadedChildren)) continue;

      // 这棵子树在树里没取全（没展开过，或只展开了几层）：树里已有的不够，再并上按祖先查到的有几何的构件。
      // 点眼睛不会顺带把整棵子树装进树里，显示过的节点也一样要走这里。
      const geometry = await queryVisibleInstRefnosCached(id);
      // 等的这会儿又选了别的：这一轮作废，免得慢的那次回来把新选中的盖掉
      if (seq !== selectionSyncSeq) return;
      for (const refno of geometry) union.add(refno);
    }

    const list = Array.from(union);
    if (list.length > 0) sceneGraph.setSelected(list, true);
  }

  function selectByRowIndex(index: number, ev: MouseEvent) {
    const rows = flatRows.value;
    if (index < 0 || index >= rows.length) return;

    const id = rows[index]?.id;
    if (!id) return;

    const metaKey = ev.metaKey || ev.ctrlKey;
    const shiftKey = ev.shiftKey;

    if (shiftKey && lastAnchorIndex.value !== null) {
      const a = lastAnchorIndex.value;
      const start = Math.min(a, index);
      const end = Math.max(a, index);
      const next = new Set(selectedIds.value);
      for (const row of rows.slice(start, end + 1)) next.add(row.id);
      selectedIds.value = next;
    } else if (metaKey) {
      const next = new Set(selectedIds.value);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      selectedIds.value = next;
      lastAnchorIndex.value = index;
    } else {
      selectedIds.value = new Set([id]);
      lastAnchorIndex.value = index;
    }

    void syncSceneSelection();
  }

  /**
   * 定位到节点。
   *
   * 原来只收「已加载」的构件（`collectLoadedSubtreeRefnos`），一个都没加载就 `return` ——
   * SITE / ZONE / PIPE 这类范围根从来没单独装过，按定位什么都不会发生，也没有任何提示
   * （plant-ui `fix(focus)` `36cc91f2d` 修的就是这个）。现在走 `resolveFocusScope`：
   * 直接并 → 子树并集（本地索引，`getSubtreeAABB`）→ 查一次子树清单，三级都空才回 false。
   *
   * 树里这棵子树没取全时（没展开过，或只展开了几层），已加载的那部分只是一角，拿去「直接并」会飞到那一角上：
   * 这一档让给子树并集；最后一档先按祖先查一次有几何的构件（一次请求），查不到才退回逐层查子树清单。
   */
  async function flyTo(id: string): Promise<boolean> {
    const viewer = viewerRef.value;
    if (!viewer) return false;

    const loaded = collectLoadedSubtreeRefnos(id);
    const partial = loaded.some(hasUnloadedChildren);
    const result = await flyToScope(viewer, {
      refnos: partial ? [] : loaded,
      scopeRefnos: [id],
      allowSubtreeQuery: true,
      lookupSubtreeRefnos: partial
        ? async (root) => {
          const geometry = await queryVisibleInstRefnosCached(root);
          return [...loaded, ...(geometry.length > 0 ? geometry : await querySubtreeRefnos(root))];
        }
        : querySubtreeRefnos,
      source: 'tree',
    });
    return result.ok;
  }

  let isolateSeq = 0;

  async function isolateXray(id: string) {
    const seq = ++isolateSeq;
    const loaded = collectLoadedSubtreeRefnos(id);
    if (!loaded.some(hasUnloadedChildren)) {
      sceneGraph.isolate(loaded);
      return;
    }

    // 同 syncSceneSelection：树里没取全的子树，只留树里已有的会把它名下的构件一起弱化
    const geometry = await queryVisibleInstRefnosCached(id);
    if (seq !== isolateSeq) return;
    sceneGraph.isolate(Array.from(new Set([...loaded, ...geometry])));
  }

  function clearXray() {
    isolateSeq++;
    sceneGraph.clearIsolation();
  }

  // 搜索定位可能只挂上一条路径，children 接口也可能被截断。
  function hasCompleteChildren(id: string): boolean {
    const node = nodesById.value[id];
    if (!node || !childrenLoadedById.has(id)) return false;
    const count = childrenCountById.value.get(id);
    return count == null || node.childrenIds.length >= count;
  }

  function getCheckState(id: string): CheckState {
    return checkStateById.value.get(id) || 'checked';
  }

  async function ensureNodeAttached(parentId: string, childId: string) {
    // 防御：避免把节点挂到自己下面，造成 self-parent / 环，进而触发 recomputeParents 死循环。
    if (!parentId || !childId) return;
    if (parentId === childId) {
      console.warn('[pdms-tree] ensureNodeAttached skip self-parent:', { parentId, childId });
      return;
    }
    await ensureChildrenLoaded(parentId);

    let parent = nodesById.value[parentId];
    if (!parent) return;

    if (!nodesById.value[childId]) {
      await ensureChildrenLoaded(parentId);
    }

    const child = nodesById.value[childId];
    if (!child) return;

    if (child.parentId !== parentId) {
      nodesById.value = {
        ...nodesById.value,
        [childId]: { ...child, parentId },
      };
    }

    parent = nodesById.value[parentId];
    if (!parent) return;

    linkViewParent(childId, parentId);
    if (!parent.childrenIds.includes(childId)) {
      nodesById.value = {
        ...nodesById.value,
        [parentId]: { ...parent, childrenIds: [...parent.childrenIds, childId] },
      };
    }
  }

  /**
   * 仅“加载 + 展开”到目标节点的路径，不做选中/飞行/滚动等副作用。
   * 供版本差异模式批量定位变更节点使用；任何失败都返回 false（不抛错）。
   *
   * `expandSelf`：连目标节点自己也展开（并加载其子节点）。差异模式里已删除节点的幽灵行挂在
   * 「最近仍存活的祖先」下面，只把路径展开到那个祖先是不够的——它自己收着，幽灵行就一行都看不见
   * （2026-09-18 真机 602→604：EQUI 与 BOX 都被删，ZONE 挂着「2」却收着，`attr-diff/live-8026/a602-b604-*`）。
   */
  async function expandPathToNode(refno: string, options?: { expandSelf?: boolean }): Promise<boolean> {
    const rootId = rootIds.value[0];
    if (!rootId) return false;

    const key = normalizeRefnoKey(refno);
    if (!isPdmsRefnoKey(key)) return false;

    const expandSelf = options?.expandSelf === true;

    // 已在树中：只需确保祖先链展开
    if (nodesById.value[key]) {
      const nextExpanded = new Set(expandedIds.value);
      let cur: string | null = nodesById.value[key]?.parentId ?? null;
      const seen = new Set<string>();
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        nextExpanded.add(cur);
        cur = nodesById.value[cur]?.parentId ?? null;
      }
      if (expandSelf) nextExpanded.add(key);
      expandedIds.value = nextExpanded;
      if (expandSelf) await ensureChildrenLoaded(key).catch(() => undefined);
      return true;
    }

    try {
      let resp = await treeSource.ancestors(key);
      if (!resp.success && shouldRetryWithWrappedId(resp.error_message)) {
        resp = await treeSource.ancestors(wrapSurrealThingId(key));
      }
      if (!resp.success) return false;

      const ancestors = (resp.refnos || []).map((r) => normalizeRefnoKey(String(r))).filter(Boolean);
      if (ancestors.length === 0) return false;

      const ancestorSet = new Set(ancestors);
      ancestorSet.add(key);
      const startRoot = pickStartRoot(ancestorSet, rootId);

      const nextExpanded = new Set(expandedIds.value);
      nextExpanded.add(startRoot);

      // 与 focusNodeById 相同的“从根向下逐层查找”策略（不依赖祖先链返回顺序）
      let curParent = startRoot;
      const maxSteps = ancestors.length + 2;
      for (let step = 0; step < maxSteps; step++) {
        await ensureChildrenLoaded(curParent);
        nextExpanded.add(curParent);

        const parent = nodesById.value[curParent];
        if (!parent) break;
        if (parent.childrenIds.includes(key)) break;

        const nextStep = parent.childrenIds.find((childId) => ancestorSet.has(childId));
        if (!nextStep) break;
        curParent = nextStep;
      }

      await ensureChildrenLoaded(curParent);
      const located = !!nodesById.value[key];
      if (expandSelf && located) {
        nextExpanded.add(key);
        await ensureChildrenLoaded(key).catch(() => undefined);
      }
      expandedIds.value = nextExpanded;
      return located;
    } catch {
      return false;
    }
  }

  async function focusNodeById(
    refno: string,
    options?: {
      flyTo?: boolean
      syncSceneSelection?: boolean
      clearSearch?: boolean
      isCurrent?: () => boolean
    },
  ) {
    const viewer = viewerRef.value;
    if (!viewer) return;

    const fly = options?.flyTo ?? true;
    const syncScene = options?.syncSceneSelection ?? true;
    const clearSearch = options?.clearSearch ?? true;

    const rootId = rootIds.value[0];
    if (!rootId) return;

    const key = normalizeRefnoKey(refno);
    if (!isPdmsRefnoKey(key)) {
      throw new Error(`非法 refno（期望 17496/171640 或 17496_171640）: ${formatBadRefno(refno)}`);
    }
    let resp = await treeSource.ancestors(key);
    if (!resp.success && shouldRetryWithWrappedId(resp.error_message)) {
      resp = await treeSource.ancestors(wrapSurrealThingId(key));
    }
    if (!resp.success) throw new Error(resp.error_message || 'ancestors failed');

    const ancestors = (resp.refnos || []).map((r) => normalizeRefnoKey(String(r))).filter(Boolean);
    if (ancestors.length === 0) return;

    // 祖先集合（包含目标节点本身），用于在每层子节点中识别"路径上的下一个节点"。
    // 注意：后端和 Parquet 返回的祖先链顺序不同（TOP-DOWN vs BOTTOM-UP），
    // 且 MDB 环境下祖先链的 WORL 节点可能与树根不同，因此不能依赖返回顺序。
    // 改用"从根向下逐层查找"策略，完全不依赖返回顺序。
    const ancestorSet = new Set(ancestors);
    ancestorSet.add(key);
    const startRoot = pickStartRoot(ancestorSet, rootId);

    const nextExpanded = new Set(expandedIds.value);
    nextExpanded.add(startRoot);

    // 从树根向下逐层查找：在每层子节点中找到属于祖先集合的节点，依次展开
    let curParent = startRoot;
    const maxSteps = ancestors.length + 2;
    for (let step = 0; step < maxSteps; step++) {
      await ensureChildrenLoaded(curParent);
      nextExpanded.add(curParent);

      const parent = nodesById.value[curParent];
      if (!parent) break;

      // 目标节点已经在当前层级的子节点中 → 找到了
      if (parent.childrenIds.includes(key)) break;

      // 在子节点中找属于祖先链的下一跳节点
      const nextStep = parent.childrenIds.find((childId) => ancestorSet.has(childId));
      if (!nextStep) break;

      curParent = nextStep;
    }

    // 确保最终父节点的子节点已加载（目标节点应在其中）
    await ensureChildrenLoaded(curParent);

    if (options?.isCurrent?.() === false) return;
    expandedIds.value = nextExpanded;
    selectedIds.value = new Set([key]);

    if (syncScene) await syncSceneSelection();
    if (options?.isCurrent?.() === false) return;
    if (fly) await flyTo(key);
    if (options?.isCurrent?.() === false) return;

    if (clearSearch) {
      filterText.value = '';
      searchItems.value = [];
      searchLoading.value = false;
      searchError.value = null;
    }
  }

  let initSeq = 0;
  let initRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let initRetryCount = 0;

  function clearInitRetry() {
    if (initRetryTimer) {
      clearTimeout(initRetryTimer);
      initRetryTimer = null;
    }
    initRetryCount = 0;
  }

  function scheduleInitRetry(seq: number) {
    if (seq !== initSeq) return;
    if (!viewerRef.value) return;
    if (initRetryTimer) return;

    const next = initRetryCount + 1;
    if (next > 5) return;
    initRetryCount = next;

    const delayMs = Math.min(8000, 500 * 2 ** (next - 1));
    initRetryTimer = setTimeout(() => {
      initRetryTimer = null;
      if (seq !== initSeq) return;
      if (!viewerRef.value) return;
      void initTree(seq);
    }, delayMs);
  }

  /**
   * 「分组」分区（D5-b）：GPWL 挂在单独的虚拟根下，排在世界根之后、默认收起。
   * 数据源不给（项目里没有分组 / 服务端不支持）就不出现；失败不影响世界根那棵树。
   */
  async function attachGroupRoot(seq: number) {
    if (!treeSource.groupRoot) return;
    try {
      const resp = await treeSource.groupRoot();
      if (seq !== initSeq || !resp.success || !resp.node) return;
      const root = dtoToTreeNode(resp.node, null);
      if (nodesById.value[root.id]) return;
      nodesById.value = { ...nodesById.value, [root.id]: root };
      rootIds.value = [...rootIds.value, root.id];
      const nextChildrenCount = new Map(childrenCountById.value);
      nextChildrenCount.set(root.id, resp.node.children_count ?? null);
      childrenCountById.value = nextChildrenCount;
      const nextChecks = new Map(checkStateById.value);
      nextChecks.set(root.id, 'checked');
      checkStateById.value = nextChecks;
    } catch (e) {
      if (import.meta.env.DEV) console.warn('[pdms-tree] group root unavailable', e);
    }
  }

  async function initTree(seq: number) {
    try {
      treeLoadError.value = null;
      const resp = await treeSource.worldRoot();
      if (!resp.success || !resp.node) throw new Error(resp.error_message || 'world-root api failed');
      if (seq !== initSeq) return;

      clearInitRetry();

      const root = dtoToTreeNode(resp.node, null);
      nodesById.value = { [root.id]: root };
      rootIds.value = [root.id];

      const nextChildrenCount = new Map<string, number | null>();
      nextChildrenCount.set(root.id, resp.node.children_count ?? null);
      childrenCountById.value = nextChildrenCount;

      rebuildInitialChecks();

      void ensureChildrenLoaded(root.id);
      expandedIds.value = new Set([root.id]);
      void attachGroupRoot(seq);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (import.meta.env.DEV) {
        console.error('[pdms-tree] initTree failed', e);
      }
      if (seq === initSeq) {
        treeLoadError.value = msg;
        resetAllState();
        scheduleInitRetry(seq);
      }
    }
  }

  watch(
    () => [viewerRef.value, treeSourceStore.source.value] as const,
    ([viewer]) => {
      initSeq++;
      const seq = initSeq;

      clearInitRetry();

      if (!viewer) {
        treeLoadError.value = null;
        resetAllState();
        return;
      }

      if ('invalidate' in treeSource && typeof treeSource.invalidate === 'function') {
        treeSource.invalidate();
      }
      resetAllState();
      void initTree(seq);
    },
    { immediate: true }
  );

  // ---------- 取最新（GETWORK，2026-11-12）：把已经取过子节点的层重取一遍、对账（规则在 `pdmsTreeRefresh`） ----------
  let layerRefreshRunning: Promise<TreeRefreshReport> | null = null;

  /** 取过子节点的层数（没取过的层「取最新」不碰） */
  function loadedLayerCount(): number {
    return childrenLoadedById.size;
  }

  /**
   * 树上展开过的节点属于哪些库（「这个页面在树上碰过的库」）。只看取过子节点的那些节点自己的库号：
   * 虚拟根没有库号——根下列着全部库的 SITE，不等于这些库都被碰过。
   */
  function loadedLayerDbnums(): number[] {
    const dbnums = new Set<number>();
    for (const id of childrenLoadedById) {
      const dbnum = nodesById.value[id]?.dbnum;
      if (typeof dbnum === 'number') dbnums.add(dbnum);
    }
    return [...dbnums];
  }

  async function fetchLayerAnswer(layerId: string): Promise<TreeLayerAnswer> {
    let resp = await treeSource.children(layerId, 2000);
    if (!resp.success && shouldRetryWithWrappedId(resp.error_message)) {
      resp = await treeSource.children(wrapSurrealThingId(layerId), 2000);
    }
    if (!resp.success) {
      return { ok: false, gone: isTreeNodeGoneMessage(resp.error_message), error: resp.error_message || 'children api failed' };
    }
    return { ok: true, children: resp.children, unresolvedCount: resp.unresolved?.length ?? 0, view: resp.view ?? null };
  }

  /** 从树上消失的节点库里还有没有：祖先链查得到就是还在（挪到了树上没展开的位置），404 就是没有了 */
  async function probeDisappearedNode(id: string): Promise<'exists' | 'gone' | 'unknown'> {
    const resp = await treeSource.ancestors(id);
    if (resp.success) return 'exists';
    return isTreeNodeGoneMessage(resp.error_message) ? 'gone' : 'unknown';
  }

  const refreshDeps = { normalizeId: normalizeRefnoKey, toNode: dtoToTreeNode };

  function snapshotForRefresh() {
    return {
      nodesById: nodesById.value,
      rootIds: rootIds.value,
      loadedLayers: childrenLoadedById,
      expandedIds: expandedIds.value,
      selectedIds: selectedIds.value,
      checkStateById: checkStateById.value,
      childrenCountById: childrenCountById.value,
      viewParentsById,
    };
  }

  async function runLayerRefresh(): Promise<TreeRefreshReport> {
    const layerIds = [...childrenLoadedById].filter((id) => !!nodesById.value[id]);
    // 根那一层（SITE 名单）数据源有一份短缓存：先清掉，重取到的才是此刻的
    treeSource.invalidate?.();
    const answers = await fetchTreeLayerAnswers(layerIds, fetchLayerAnswer);
    // 对账按此刻的树做（取数期间新展开的层、被重置的树都以现在为准；答复里已不在树上的层会被跳过）
    const result = reconcileTreeLayers(snapshotForRefresh(), answers, refreshDeps);
    nodesById.value = result.nodesById;
    childrenCountById.value = result.childrenCountById;
    checkStateById.value = result.checkStateById;
    if (result.expandedIds.size !== expandedIds.value.size) expandedIds.value = result.expandedIds;
    if (result.report.droppedSelection.length > 0) {
      selectedIds.value = result.selectedIds;
      lastAnchorIndex.value = null;
    }
    childrenLoadedById.clear();
    for (const id of result.loadedLayers) childrenLoadedById.add(id);
    viewParentsById.clear();
    for (const [childId, parents] of result.viewParentsById) viewParentsById.set(childId, parents);
    // 「这个节点下有哪些带几何的构件」的缓存按旧树记的：一起清掉；对着旧树问、还在途的那几次查完也不再记
    invalidateVisibleInsts();
    // 新进树的节点继承父节点的可见性，回放到场景（与第一次取子节点同一个动作）
    if (result.show.length > 0) sceneGraph.setVisible(result.show, true);
    if (result.hide.length > 0) sceneGraph.setVisible(result.hide, false);

    const removed = await classifyDisappearedNodes(result.report.removed, probeDisappearedNode);
    return { ...result.report, removed };
  }

  /**
   * 「取最新」里树的这一半：所有取过子节点的层重取一遍，新增的出现、删掉的消失、改名和挪位置跟上；展开、勾选、
   * 选中留着，指向已不存在节点的记录清掉。没取过的层不取。同时只跑一轮（再叫拿到的是同一轮的结果）。
   */
  function refreshLoadedLayers(): Promise<TreeRefreshReport> {
    if (layerRefreshRunning) return layerRefreshRunning;
    const task = runLayerRefresh().finally(() => {
      if (layerRefreshRunning === task) layerRefreshRunning = null;
    });
    layerRefreshRunning = task;
    return task;
  }

  return {
    nodesById,
    rootIds,
    expandedIds,
    selectedIds,
    flatRows,

    filterText,
    typeQuery,
    selectedTypes,
    customTypes,
    availableNouns,
    availableNounsLoading,
    availableNounsError,
    loadAvailableNouns,
    allTypes,
    filteredTypes,

    toggleExpand,
    setFilter,
    setTypeQuery,
    toggleType,
    selectAllTypes,
    clearAllTypes,
    addCustomType,
    removeCustomType,

    searchItems,
    searchLoading,
    searchError,
    treeLoadError,
    focusNodeById,
    expandPathToNode,

    getCheckState,
    hasCompleteChildren,
    setVisible,
    hasAncestorWhere,
    hiddenScopeUnder,

    selectByRowIndex,

    flyTo,
    isolateXray,
    clearXray,

    loadedLayerCount,
    loadedLayerDbnums,
    refreshLoadedLayers,
  };
}
