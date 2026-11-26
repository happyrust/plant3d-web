/**
 * 模型树「PBS」页签的状态（gen-model 计划 `2026-11-25-pbs-tree` Phase 6）：服务端 PBS 树逐层懒加载。
 *
 * - 点开才取一层，同一节点只取一次；取失败记在节点上，收起再点开就重试。
 * - 搜索只按名字过滤已经取过的层（不跨层深搜）：命中的节点连同它的祖先留下，祖先自动展开。
 * - 服务端回 `rebuilding: true`（重建进行中）：整棵清掉，显示「重建中」，页签在前台时隔一会儿再问一次根，
 *   重建完自动取回。部署面板触发或看到重建结束时调 [`invalidatePbsTree`]，取过的树整棵重取。
 * - 眼睛 / 选中 / 隔离 / 聚焦与房间树同手势：节点下的构件 refno 问服务端 `refnos`（同一节点每一代树只问一次）；
 *   勾选状态整枝改、父链按取过的子重算，后取到的子跟父走。点「显示」顺手把模型装进场景，「隐藏」不加载。
 */
import { computed, ref, shallowRef, watch } from 'vue';

import type { CheckState } from '@/composables/useModelTree';
import type { PbsSource, PbsTreeNode } from '@/model-source/ports';
import type { DtxCompatViewer } from '@/viewer/dtx/DtxCompatViewer';

import { isGenModelV1ApiError } from '@/api/genModelV1Api';
import { useSceneGraphOps } from '@/composables/useSceneGraph';
import { showModelByRefnosWithAck, type ShowModelByRefnosResult } from '@/composables/useViewerContext';
import { getModelSource } from '@/model-source';
import { emitToast } from '@/ribbon/toastBus';
import { flyToScope } from '@/viewer/camera/focusScope';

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
  /** 显隐 / 高亮 / 隔离 / 聚焦作用的查看器；不给就只改树上的状态 */
  viewer?: { value: DtxCompatViewer | null };
  /** 眼睛点「显示」时装模型（不飞）。缺省 `showModelByRefnosWithAck`；测试注桩。 */
  showModels?: (refnos: string[]) => Promise<ShowModelByRefnosResult>;
};

/** 行选中的修饰键（与 PDMS 树 / 房间树同手势） */
export type PbsSelectGesture = { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean };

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

/** 节点下一共多少构件（构件节点连它自己）；服务端没给构件数时为 null。右键「加载模型（N 个构件）」用。 */
export function pbsSubtreeElementCount(node: PbsTreeNode): number | null {
  if (node.elementCount === null) return null;
  return node.elementCount + (node.kind === 'element' ? 1 : 0);
}

export function usePbsTree(options: PbsTreeOptions = {}) {
  const source = options.source ?? (() => getModelSource().pbs);
  const pollMs = options.pollMs ?? PBS_REBUILD_POLL_MS;
  const viewerRef = options.viewer ?? { value: null };
  const showModels = options.showModels
    ?? ((refnos: string[]) => showModelByRefnosWithAck({ refnos, flyTo: false, timeoutMs: 120_000, ensureViewerReady: true }));
  const sceneGraph = useSceneGraphOps(viewerRef);

  const nodesById = shallowRef<Record<string, PbsTreeNode>>({});
  const childIds = shallowRef<Record<string, string[]>>({});
  const rootIds = shallowRef<string[]>([]);
  const expandedIds = shallowRef<ReadonlySet<string>>(new Set());
  const loadingIds = shallowRef<ReadonlySet<string>>(new Set());
  const errors = shallowRef<Record<string, string>>({});
  const status = ref<PbsTreeStatus>('idle');
  const rootsError = ref<string | null>(null);
  const filter = ref('');
  const selectedIds = shallowRef<ReadonlySet<string>>(new Set());
  const lastAnchorIndex = ref<number | null>(null);
  /** 没有条目的节点按 `checked`（与房间树同） */
  const checkStates = shallowRef<ReadonlyMap<string, CheckState>>(new Map());

  /** 只选了一行时是它，其余为 null */
  const selectedId = computed<string | null>(() => (selectedIds.value.size === 1 ? Array.from(selectedIds.value)[0]! : null));

  let active = true;
  /** 每次清树 +1；回来的响应不是这一代发的就丢掉 */
  let generation = 0;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  /** 节点 id → 它子树里的构件 refno；清树时一起清 */
  let refnoRequests = new Map<string, Promise<string[]>>();
  let selectionSeq = 0;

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
    selectedIds.value = new Set();
    lastAnchorIndex.value = null;
    checkStates.value = new Map();
    refnoRequests = new Map();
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
      const kids = listing.nodes.map((node) => node.id);
      childIds.value = { ...childIds.value, [id]: kids };
      inheritCheckState(id, kids);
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

  /** 单选一行（不动场景高亮）。 */
  function select(id: string): PbsTreeNode | null {
    selectedIds.value = new Set([id]);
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

  /** 取过的子 → 父 */
  const parentById = computed(() => {
    const parents = new Map<string, string>();
    for (const [parent, kids] of Object.entries(childIds.value)) {
      for (const kid of kids) parents.set(kid, parent);
    }
    return parents;
  });

  // ---- 节点下的构件 refno ----

  /** 节点子树里全部构件的 refno（含它自己）。没有子的构件不发请求；取失败不记住，下次再问。 */
  async function collectRefnos(id: string): Promise<string[]> {
    const node = nodesById.value[id];
    if (node?.kind === 'element' && node.childrenCount === 0 && node.refno) return [node.refno];
    const known = refnoRequests.get(id);
    if (known) return known;
    const seq = generation;
    const requests = refnoRequests;
    const request = source().refnos(id).then((listing) => {
      if (listing.rebuilding) {
        if (seq === generation) enterRebuilding();
        return [];
      }
      return listing.refnos;
    });
    requests.set(id, request);
    request.catch(() => {
      if (requests.get(id) === request) requests.delete(id);
    });
    return request;
  }

  // ---- 眼睛 ----

  function checkStateOf(id: string, checks: ReadonlyMap<string, CheckState>): CheckState {
    return checks.get(id) ?? 'checked';
  }

  function getCheckState(id: string): CheckState {
    return checkStateOf(id, checkStates.value);
  }

  /** 刚取到的子跟着父：父是明确的显示 / 隐藏就照抄，半选时不知道各子的实情，留缺省。 */
  function inheritCheckState(parentId: string, kids: string[]): void {
    const state = checkStates.value.get(parentId);
    if (state !== 'checked' && state !== 'unchecked') return;
    const next = new Map(checkStates.value);
    for (const kid of kids) next.set(kid, state);
    checkStates.value = next;
  }

  function setCheckDeep(checks: Map<string, CheckState>, id: string, state: CheckState): void {
    const stack = [id];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      checks.set(cur, state);
      for (const kid of childIds.value[cur] ?? []) stack.push(kid);
    }
  }

  function recomputeParents(checks: Map<string, CheckState>, id: string): void {
    const parents = parentById.value;
    const seen = new Set<string>([id]);
    let parent = parents.get(id);
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      let checked = 0;
      let unchecked = 0;
      let mixed = false;
      for (const kid of childIds.value[parent] ?? []) {
        const state = checkStateOf(kid, checks);
        if (state === 'indeterminate') {
          mixed = true;
          break;
        }
        if (state === 'checked') checked += 1;
        else unchecked += 1;
      }
      checks.set(parent, mixed ? 'indeterminate' : unchecked === 0 ? 'checked' : checked === 0 ? 'unchecked' : 'indeterminate');
      parent = parents.get(parent);
    }
  }

  async function loadModelsOnShow(refnos: string[]): Promise<void> {
    try {
      const result = await showModels(refnos);
      if (result.error) {
        emitToast({ message: result.error, level: 'error' });
      } else if (result.fail.length > 0) {
        emitToast({ message: `${result.ok.length} 个已加载，${result.fail.length} 个失败：${result.fail[0]?.error ?? ''}`, level: 'warning' });
      }
    } catch (error) {
      console.warn('[pbs-tree] 眼睛显示加载模型失败:', error);
    }
  }

  /**
   * 眼睛：节点下全部构件显 / 隐，勾选状态整枝改、父链重算；点「显示」再后台把这些构件的模型装进场景。
   * 回作用到的 refno。取清单失败抛给调用方（提示），勾选状态不动。
   */
  async function setVisible(id: string, visible: boolean): Promise<string[]> {
    const seq = generation;
    const refnos = await collectRefnos(id);
    if (seq !== generation) return [];
    if (refnos.length > 0) sceneGraph.setVisible(refnos, visible);
    const checks = new Map(checkStates.value);
    setCheckDeep(checks, id, visible ? 'checked' : 'unchecked');
    recomputeParents(checks, id);
    checkStates.value = checks;
    if (visible && refnos.length > 0) void loadModelsOnShow(refnos);
    return refnos;
  }

  // ---- 选中 ----

  /** 场景高亮跟着树上的选中：选中行子树里的构件（非构件行要问一次清单）；中途选中又变了就不写。 */
  async function syncSceneSelection(): Promise<void> {
    const seq = ++selectionSeq;
    const ids = Array.from(selectedIds.value);
    const lists = await Promise.all(ids.map((id) => collectRefnos(id).catch(() => [] as string[])));
    if (seq !== selectionSeq) return;
    const viewer = viewerRef.value;
    if (!viewer) return;
    const previous = viewer.scene.selectedObjectIds;
    if (previous && previous.length > 0) viewer.scene.setObjectsSelected(previous, false);
    const union = Array.from(new Set(lists.flat()));
    if (union.length > 0) sceneGraph.setSelected(union, true);
  }

  /**
   * 行选中（单击 / Ctrl 多选 / Shift 连选，与 PDMS 树 / 房间树同手势），场景高亮跟着换。
   * 只选了一行就回那个节点，调用方是构件就设全局选中；多行回 null。
   */
  function selectByRowIndex(index: number, gesture: PbsSelectGesture = {}): PbsTreeNode | null {
    const rows = flatRows.value;
    const id = rows[index]?.id;
    if (!id) return null;
    if (gesture.shiftKey && lastAnchorIndex.value !== null) {
      const start = Math.min(lastAnchorIndex.value, index);
      const end = Math.max(lastAnchorIndex.value, index);
      const next = new Set(selectedIds.value);
      for (const row of rows.slice(start, end + 1)) next.add(row.id);
      selectedIds.value = next;
    } else if (gesture.ctrlKey || gesture.metaKey) {
      selectedIds.value = toggled(selectedIds.value, id, !selectedIds.value.has(id));
      lastAnchorIndex.value = index;
    } else {
      selectedIds.value = new Set([id]);
      lastAnchorIndex.value = index;
    }
    void syncSceneSelection();
    const only = selectedId.value;
    return only ? nodesById.value[only] ?? null : null;
  }

  function isRowSelected(id: string): boolean {
    return selectedIds.value.has(id);
  }

  // ---- 聚焦 / 隔离 ----

  /** 飞到节点下已经装进场景的构件的并集盒；一个都没装回 false（调用方提示先加载）。 */
  async function flyTo(id: string): Promise<boolean> {
    const refnos = await collectRefnos(id);
    const viewer = viewerRef.value;
    if (!viewer) return false;
    const loaded = refnos.filter((refno) => !!viewer.scene.objects[refno]);
    const result = await flyToScope(viewer, { refnos: loaded, source: 'tree' });
    return result.ok;
  }

  /** 隔离：节点下的构件留实体，场景里其余的 XRAY。 */
  async function isolate(id: string): Promise<void> {
    const refnos = await collectRefnos(id);
    sceneGraph.isolate(refnos);
  }

  function clearIsolation(): void {
    sceneGraph.clearIsolation();
  }

  // ---- 外部选中联动 ----

  /**
   * 别处选中的构件要是在 PBS 树里：沿服务端给的祖先链逐层展开（没取过的取），单选它，回它的节点 id 供滚动。
   * 树还没就绪、它不在树里、链接不到根或中途换了一代，回 null。不动场景高亮（选中本来就从场景 / 别的面板来）。
   */
  async function revealRefno(refno: string): Promise<string | null> {
    if (status.value !== 'ready') return null;
    const seq = generation;
    const found = await source().ancestors(refno);
    if (seq !== generation || found.rebuilding || found.path.length === 0) return null;
    const ids = found.path.map((node) => node.id);
    if (!rootIds.value.includes(ids[0]!)) return null;
    for (const id of ids.slice(0, -1)) {
      if (!expandedIds.value.has(id)) expandedIds.value = toggled(expandedIds.value, id, true);
      await loadChildren(id);
      if (seq !== generation) return null;
    }
    const target = ids[ids.length - 1]!;
    if (!nodesById.value[target]) return null;
    selectedIds.value = new Set([target]);
    const index = flatRows.value.findIndex((row) => row.id === target);
    lastAnchorIndex.value = index >= 0 ? index : null;
    return target;
  }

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
    expandedIds,
    loadRoots,
    toggleExpand,
    select,
    setFilter,
    setActive,
    collectRefnos,
    getCheckState,
    setVisible,
    selectByRowIndex,
    isRowSelected,
    flyTo,
    isolate,
    clearIsolation,
    revealRefno,
    dispose,
  };
}
