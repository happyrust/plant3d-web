<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';

import { useVirtualizer } from '@tanstack/vue-virtual';
import { Filter, GitCompare, Search, X } from 'lucide-vue-next';

import type { DtxCompatViewer } from '@/viewer/dtx/DtxCompatViewer';

import { isGroupNoun } from '@/api/genModelE3dTypes';
import { isMbdAnnotatableNoun } from '@/components/model-tree/mbdAnnotatableNouns';
import ModelGenerationProgressModal from '@/components/model-tree/ModelGenerationProgressModal.vue';
import ModelTreeRow from '@/components/model-tree/ModelTreeRow.vue';
import { readModelTreeTab, writeModelTreeTab, type ModelTreeTab } from '@/components/model-tree/modelTreeTab';
import ModelVersionAttrDiffPanel from '@/components/model-tree/ModelVersionAttrDiffPanel.vue';
import PbsTreePanel from '@/components/model-tree/PbsTreePanel.vue';
import PendingDeletesPanel from '@/components/model-tree/PendingDeletesPanel.vue';
import RoomTreePanel from '@/components/model-tree/RoomTreePanel.vue';
import { activeMbdRefnos } from '@/composables/mbdModelTargets';
import { isGetWorkRoot } from '@/composables/modelGetWorkRegistry';
import { consumeModelLoadStopped, requestStopModelLoad } from '@/composables/modelLoadSession';
import { type NodeModelStatusAction } from '@/composables/nodeModelStatus';
import { provideTreeHiddenScope } from '@/composables/treeHiddenScope';
import { dtxLoaderRevision } from '@/composables/useDbnoInstancesDtxLoader';
import { ensurePanelAndActivate } from '@/composables/useDockApi';
import { rvmNodeBadge, useIncrementalRvmCheck } from '@/composables/useIncrementalRvmCheck';
import { forgetLoadedNode, loadedNodeEntry, useLoadedNodeStatus } from '@/composables/useLoadedNodeStatus';
import { useModelGeneration } from '@/composables/useModelGeneration';
import { registerGetWorkTree } from '@/composables/useModelGetWork';
import {
  MODEL_TREE_SOURCE_PRESETS,
  useModelTreeSourceStore,
  type ModelTreeDataSource,
} from '@/composables/useModelTreeSourceStore';
import { setModelTreeInstance } from '@/composables/useModelTreeStore';
import { usePdmsOwnerTree, NOUN_TYPES } from '@/composables/usePdmsOwnerTree';
import { openRoomInfo, useRoomInfo } from '@/composables/useRoomInfo';
import { useRvmCheckStore } from '@/composables/useRvmCheckStore';
import { useSelectionStore } from '@/composables/useSelectionStore';
import { useToolStore } from '@/composables/useToolStore';
import {
  MODEL_VERSION_TREE_DIFF_EVENT,
  useTreeVersionDiff,
  type DiffFlatRow,
  type TreeDiffAttributesAt,
  type TreeDiffFilter,
  type TreeDiffModel,
} from '@/composables/useTreeVersionDiff';
import { requestUpdateToLatest } from '@/composables/useUpdateToLatest';
import { cn } from '@/lib/utils';
import { emitToast } from '@/ribbon/toastBus';
import { appendMbdRefno, appendMbdSelection, setMbdInputs } from '@/utils/mbdRefnoParam';
import { MODEL_UNIT_VERSION_COMPARE_EVENT, requestModelVersionInspect } from '@/utils/modelUnitVersionCompare';
import { nounLabel } from '@/utils/propertyDisplay';
import { parseTreeSearchRefno } from '@/utils/refnoKey';

const props = defineProps<{
  viewer: DtxCompatViewer | null;
}>();

/**
 * 页签：PDMS 属主树 / 「房间」（ADR 0068 房间层级树，`RoomTreePanel`，2026-09-21 起；退役掉的旧 ROOM 页签走的是旧后端）/
 * 「PBS」（服务端 PBS 树，`PbsTreePanel`，gen-model 计划 2026-11-25-pbs-tree）/
 * 「待删除」（交付删除记录 SITE → ZONE → 单元，`PendingDeletesPanel`，gen-model #94）。
 * 搜索 / 类型筛选 / 差异模式 / 右键菜单都只属于 PDMS 树；四个页签都 `v-show` 常驻，切回来时展开与勾选状态还在。
 * 上次停在哪一页记在 localStorage（`modelTreeTab.ts`，收口计划 P3-a），刷新回来还在那一页。
 */
const activeTab = ref<ModelTreeTab>(readModelTreeTab());
const isPdmsTab = computed(() => activeTab.value === 'pdms');
const isRoomTab = computed(() => activeTab.value === 'room');
const isPbsTab = computed(() => activeTab.value === 'pbs');
const isDeletesTab = computed(() => activeTab.value === 'deletes');

// 只剩 PDMS 一棵树：旧后端 `/api/room-tree/*` 的 ROOM 页签 2026-09-20 随 legacy 退役（D1）。
const pdmsViewerRef = shallowRef<DtxCompatViewer | null>(props.viewer);

console.log('[ModelTreePanel] initial props.viewer:', props.viewer ? 'exists' : 'null');

watch(
  () => props.viewer,
  (v) => {
    console.log('[ModelTreePanel] watch triggered, viewer:', v ? 'exists' : 'null');
    pdmsViewerRef.value = v;
  },
  { immediate: true }
);

const pdmsTree = usePdmsOwnerTree(pdmsViewerRef);

// 版本差异模式（树内差异标注）：由 MODEL_VERSION_TREE_DIFF_EVENT 事件驱动（派发方：模型版本对比面板）
const treeDiff = useTreeVersionDiff({
  nodesById: pdmsTree.nodesById,
  rootIds: pdmsTree.rootIds,
  expandedIds: pdmsTree.expandedIds,
  flatRows: pdmsTree.flatRows,
  expandPathToNode: pdmsTree.expandPathToNode,
});

// Register the global tree instance for console commands
setModelTreeInstance(pdmsTree);

// 「取最新」（GETWORK，2026-11-12）：登记这棵树——取最新时把取过子节点的层重取一遍、对账；面板卸载时撤
const offGetWorkTree = registerGetWorkTree({
  touchedDbnums: () => pdmsTree.loadedLayerDbnums(),
  refresh: () => pdmsTree.refreshLoadedLayers(),
  nameOf: (refno) => pdmsTree.nodesById.value[refno]?.name ?? null,
});
onUnmounted(offGetWorkTree);

// 重载定新增的构件显不显示时，装载流程要问这棵树「藏着的那部分名下现在有哪些构件」（见 `treeHiddenScope`）；面板卸载时撤
const offTreeHiddenScope = provideTreeHiddenScope((root, signal) => pdmsTree.hiddenScopeUnder(root, signal));
onUnmounted(offTreeHiddenScope);

const selection = useSelectionStore();
const toolStore = useToolStore();

const roomPanelRef = ref<InstanceType<typeof RoomTreePanel> | null>(null);
const roomInfo = useRoomInfo();

/**
 * 关联房间浮窗「在『房间』页签查看全部」：切到房间页签、展开并滚到这间房。
 * 请求是模块级挂起的（浮窗发请求时本面板可能还没挂上）：immediate watcher 兜底，
 * RoomTreePanel 是 v-show 常驻，`nextTick` 后 ref 一定在。
 */
watch(
  () => roomInfo.roomRevealRequest.value,
  async (request) => {
    if (!request) return;
    // 消费即清：dock 面板销毁重建时 immediate watcher 不会把旧请求再演一遍
    roomInfo.roomRevealRequest.value = null;
    activeTab.value = 'room';
    writeModelTreeTab('room');
    await nextTick();
    const ok = await roomPanelRef.value?.revealRoom(request.refno);
    if (ok === false) {
      emitToast({ message: `房间 ${request.refno} 未登记或加载失败`, level: 'warning' });
    }
  },
  { immediate: true },
);

// Debug: 用于排查点击 eye（显示/隐藏）导致卡死的问题。
// - true: 禁用“显示时自动 showModelByRefno 加载/生成”，仅走树的 setVisible。
// - false: 保持原行为。
const DEBUG_SKIP_EYE_AUTO_GENERATE = false;

const expandedIds = computed(() => pdmsTree.expandedIds.value);
const flatRows = computed(() => pdmsTree.flatRows.value);
const filterText = computed(() => pdmsTree.filterText.value);
const typeQuery = computed(() => pdmsTree.typeQuery.value);
const hasTypeFilter = computed(() => pdmsTree.selectedTypes.value.size > 0);
const searchLoading = computed(() => pdmsTree.searchLoading.value);
const searchError = computed(() => pdmsTree.searchError.value);
const searchItems = computed(() => pdmsTree.searchItems.value);
const treeLoadError = computed(() => pdmsTree.treeLoadError.value);

const modelTreeSourceStore = useModelTreeSourceStore();
const activeTreeDataSource = computed(() => modelTreeSourceStore.source.value);

function switchTreeDataSource(source: ModelTreeDataSource) {
  if (modelTreeSourceStore.setSource(source)) {
    const label = MODEL_TREE_SOURCE_PRESETS.find((preset) => preset.source === source)?.fullLabel ?? source;
    emitToast({ message: `模型树已切换到${label}`, level: 'info' });
  }
}

// ------- 版本差异模式：模板用扁平状态（嵌套 ref 在模板中不会自动解包） -------
const diffActive = computed(() => treeDiff.isActive.value);
const diffFilter = treeDiff.filter;
const diffCounts = treeDiff.counts;
const diffVersionLabel = treeDiff.versionPairLabel;
const diffResolving = treeDiff.resolving;
const diffResolveDone = treeDiff.resolveDone;
const diffResolveTotal = treeDiff.resolveTotal;
const diffUnplacedCount = treeDiff.unplacedCount;
const diffSelectedModel = treeDiff.selectedModel;
const diffContext = treeDiff.context;
const diffDbLabel = computed(() => (diffContext.value?.dbnum ? `数据库 ${diffContext.value.dbnum}` : ''));

const DIFF_FILTER_CHIPS: { key: TreeDiffFilter; label: string; activeCls: string }[] = [
  { key: 'all', label: '全部', activeCls: 'border-brand bg-brand-subtle text-brand' },
  { key: 'added', label: '新增', activeCls: 'border-success bg-success-subtle text-success' },
  { key: 'modified', label: '修改', activeCls: 'border-warning bg-warning-subtle tree-warning' },
  { key: 'deleted', label: '删除', activeCls: 'border-danger bg-danger-subtle text-danger' },
];

function exitDiffMode() {
  treeDiff.clear();
  // 差异模式退了，「属性见底部属性历史对比」那块也没了：登记为已删除的选中一起清掉
  if (selection.selectedIsDeleted.value) selection.clearSelection();
}

/**
 * 幽灵行（差异模式里当前会话已经没有的构件：B 版删掉的，或 B 版之后才被删的新增 / 修改）进全局选中：
 * 属性面板据 `selectedIsDeleted` 给「该构件已删除，属性见底部属性历史对比」、不拉当前会话的属性；
 * 树内不定位（当前树里没有它，去后端查祖先只会 404）。
 */
function selectDeletedRefno(refno: string) {
  if (selection.selectedRefno.value !== refno) internalTreeSelection = true;
  selection.setSelectedDeletedRefno(refno);
}

/** 虚拟列表实际渲染的行：差异模式下为“变更节点 + 祖先 + 幽灵节点”过滤视图 */
const displayRows = computed<DiffFlatRow[]>(() => (
  treeDiff.isActive.value ? treeDiff.rows.value : flatRows.value
));

function setFilter(text: string) {
  pdmsTree.setFilter(text);
}

function setTypeQuery(text: string) {
  pdmsTree.setTypeQuery(text);
}

function toggleType(type: string) {
  pdmsTree.toggleType(type);
}

function selectAllTypes() {
  pdmsTree.selectAllTypes();
}

function clearAllTypes() {
  pdmsTree.clearAllTypes();
}

function removeCustomType(type: string) {
  pdmsTree.removeCustomType(type);
}

const customTypes = computed(() => Array.from(pdmsTree.customTypes.value));

const availableNounsLoading = computed(() => pdmsTree.availableNounsLoading.value);
const availableNounsError = computed(() => pdmsTree.availableNounsError.value);
const hasServerNouns = computed(() => pdmsTree.availableNouns.value.length > 0);
/** 类型下拉的选项：后端清单优先，没取到退回常用类型；按输入过滤，手填的自定义类型不在这里。 */
const typeOptions = computed<{ noun: string; count: number | null }[]>(() => {
  const fromServer = pdmsTree.availableNouns.value;
  const base = fromServer.length > 0
    ? fromServer.map((row) => ({ noun: row.noun, count: row.count as number | null }))
    : NOUN_TYPES.map((noun) => ({ noun: noun as string, count: null }));
  const custom = pdmsTree.customTypes.value;
  const q = typeQuery.value.trim().toUpperCase();
  return base.filter(({ noun }) => !custom.has(noun) && (!q || noun.includes(q) || nounLabel(noun).includes(q)));
});

function onTypeQueryEnter(event: KeyboardEvent) {
  const typed = typeQuery.value.trim().toUpperCase();
  if (!typed || event.isComposing) return;
  event.preventDefault();
  let code = typed;
  // 保留多项匹配，避免将中文搜索词作为自定义代码提交。
  if (/[\u4e00-\u9fff]/.test(typed) && typeOptions.value.length) {
    const exact = typeOptions.value.filter(({ noun }) => nounLabel(noun) === typed);
    const matches = exact.length ? exact : typeOptions.value;
    if (matches.length !== 1) return;
    code = matches[0]!.noun;
  }
  if (pdmsTree.addCustomType(code)) setTypeQuery('');
}

const loadingVisibleIds = ref<Set<string>>(new Set());

function setNodeLoading(id: string, loading: boolean) {
  const normalizedId = normalizeRefnoKeyLike(id);
  if (!normalizedId) return;
  const next = new Set(loadingVisibleIds.value);
  if (loading) {
    next.add(normalizedId);
  } else {
    next.delete(normalizedId);
  }
  loadingVisibleIds.value = next;
}

function isNodeLoading(id: string) {
  return loadingVisibleIds.value.has(normalizeRefnoKeyLike(id));
}

function toggleExpand(id: string) {
  pdmsTree.toggleExpand(id);
}

function getCheckState(row: Pick<DiffFlatRow, 'id' | 'hasChildren'>) {
  const id = row.id;
  const state = pdmsTree.getCheckState(id);
  if (state === 'unchecked') return state;
  if (!isRefnoLike(id)) return state;
  const modelState = modelGenerationState.value;
  if (!modelState) return state;
  // 「装着没有」查的是装载器的运行时索引，不是响应式的。读一下它的修订号（每装完 / 换掉 / 撤下一批 +1），
  // 装载一结束行上的眼睛就跟着重算。不读的话，不是点这一行的眼睛装进来的构件（取最新、状态栏「重载」带进来的
  // 新构件，别的面板装的）要等面板因为别的事重画才亮——通常是增量校验那个 5 秒一次的轮询。
  void dtxLoaderRevision.value;
  if (modelState.isModelActuallyLoaded(id)) return state;
  return isShownWithLoadedNode(row) ? state : 'unchecked';
}

/**
 * 「装着没有」（`isModelActuallyLoaded`）只认节点自己：这个面板的显示流程装过它，或它自己有几何在场景里。两样都不占、
 * 模型却装着的还有两种，按「登记在册的节点」认——已加载节点表里装着的，和取最新登记表里的直装节点（整库显示的 SITE、
 * 地址栏直装的节点：它们不进已加载节点表）。两张表都是全页面共用、响应式的：登记 / 撤表的那一刻行上就重算（直装的
 * 节点是装载结束之后才登记的，那时装载器的修订号已经动过了）。
 * - 节点自己登记在册：别的显示流程装的（模型树和查看器各有一份，装的是同一个场景），或直装的；
 * - 有下级的节点，它的某个上级登记在册：PIPE、BRAN 这类自己没有几何的中间节点，名下的构件是跟着上级一起装进来的。
 *   不认的话，先装上一级再展开，下面一排中间节点的眼睛都是灭的，要各点一下才亮、再点一下才藏得掉。
 * 没有下级的行不走第二条：叶子自己不在场景里（没有几何，或上级装完之后才加的、还没重载）就是没显示。
 * 第二条是按「上级装着」推的，不逐个核对名下的构件：上级装完之后才加进来的中间节点（还没取最新 / 重载）眼睛也是亮的，
 * 重载之后才对得上。
 * 点过、但没有模型可显示的节点在表里是 `loaded = false`，不算。
 */
function isShownWithLoadedNode(row: Pick<DiffFlatRow, 'id' | 'hasChildren'>): boolean {
  const isLoadedNode = (refno: string): boolean => loadedNodeEntry(refno)?.loaded === true || isGetWorkRoot(refno);
  if (isLoadedNode(row.id)) return true;
  return row.hasChildren && pdmsTree.hasAncestorWhere(row.id, isLoadedNode);
}

// Initialize model generation composable
const modelGenerationState = shallowRef<ReturnType<typeof useModelGeneration> | null>(null);

watch(
  () => props.viewer,
  (viewer) => {
    if (viewer && !modelGenerationState.value) {
      modelGenerationState.value = useModelGeneration({ viewer });
    }
  },
  { immediate: true }
);

async function setVisible(id: string, visible: boolean) {
  // Only auto-generate for PDMS tree and when trying to show (visible = true)
  const shouldTryGenerate = !DEBUG_SKIP_EYE_AUTO_GENERATE && visible && modelGenerationState.value;

  if (shouldTryGenerate) {
    // Check if it looks like a refno (123/456 or 123_456)
    // If it's a refno, we try to auto-generate if missing
    if (isRefnoLike(id)) {
      // eye 的“显示”也应支持 auto fit：
      // - 若已加载：showModelByRefno 会直接用 AABB flyTo
      // - 若未加载：showModelByRefno 会加载完成后 flyTo
      setNodeLoading(id, true);
      try {
        const success = await modelGenerationState.value!.showModelByRefno(id, { flyTo: true });
        // 加载中被叫停了（或生成到一半这个节点被隐藏了）：这次画出来的已经收回去，人不要它显示——
        // 不再把它同步成可见，也不去「显示部分加载的数据」
        if (consumeModelLoadStopped(id)) return;

        if (success) {
          // 模型已加载成功：同步树的勾选状态（eye 图标）并确保可见。
          // 这样后续点击 eye 只会切换 visible，不会再次触发 show-by-refno。
          await pdmsTree.setVisible(id, true);
          return;
        }
      } finally {
        setNodeLoading(id, false);
      }
      // 失败时继续调用 setVisible 显示部分加载的数据
    }
  }

  // 用户主动关闭眼睛 / 隐藏：之前因查空被暂时撤下但仍留在追踪表里的节点（含子孙）一并退出追踪，
  // 绝不被下一次「取最新」悄悄装回来（#322）
  if (!visible && isRefnoLike(id)) {
    const targetKey = normalizeRefnoKeyLike(id);
    for (const entry of useLoadedNodeStatus().entries?.() ?? []) {
      if (!entry.withdrawnEmpty) continue;
      if (
        entry.refno === targetKey
        || pdmsTree.hasAncestorWhere(entry.refno, (refno) => normalizeRefnoKeyLike(refno) === targetKey)
      ) {
        forgetLoadedNode(entry.refno);
      }
    }
  }

  // Call the original setVisible logic
  await pdmsTree.setVisible(id, visible);
}

function selectByRowIndex(index: number, ev: MouseEvent) {
  cancelPendingSearchFocus();
  activeRow.value = index;
  // 选中集合中的行上打开菜单时，保留 Ctrl / Shift 多选。
  if (ev.button === 2 && pdmsTree.selectedIds.value.size > 1
    && pdmsTree.selectedIds.value.has(displayRows.value[index]?.id ?? '')) return;
  if (treeDiff.isActive.value) {
    const row = displayRows.value[index];
    if (!row) return;
    // 变更节点/幽灵节点：更新属性差异面板选中
    if (row.diffStatus || row.ghost) treeDiff.select(row.id);
    // 幽灵节点：不进入树选中与 3D 联动；全局选中登记为「已删除」，让右侧属性面板给提示而不是去拉当前会话（404）
    if (row.ghost) {
      internalTreeSelection = selection.selectedRefno.value !== row.id;
      if (!selectHistory(row.id)) selectDeletedRefno(row.id);
      return;
    }
    // 差异视图行索引与源树 flatRows 索引不一致，按 id 映射回源索引
    const realIndex = pdmsTree.flatRows.value.findIndex((r) => r.id === row.id);
    if (realIndex < 0) return;
    pdmsTree.selectByRowIndex(realIndex, ev);
    handleSelectionChanged(pdmsTree.selectedIds.value);
    return;
  }

  pdmsTree.selectByRowIndex(index, ev);
  handleSelectionChanged(pdmsTree.selectedIds.value);
}

function isRefnoLike(id: string): boolean {
  // Support 123_456, 123/456, 123,456
  return /^\d+[_\/,]\d+/.test(id);
}

function treeNodeRefno(id: string): string {
  return isRefnoLike(id) ? normalizeRefnoKeyLike(id) : '';
}

/**
 * 选中**不**触发几何加载：点节点只做选中与高亮，装模型一律由用户显式操作触发
 * （行尾 eye 图标 `toggleVisible`、右键「显示」、右键「显示分组引用的模型」）。
 *
 * 早先这里做过「选中即装」——选中时若场景里没有几何就自动走 `showModelByRefno` 补装，
 * 目的是让选中态看得见高亮。但副作用是点一下分组节点（GPSET/GPWL）就把整组几百个构件
 * 拉进场景，与「点 eye 才加载」的交互约定冲突，且不可预期地拖慢树操作。已按用户要求全局移除。
 */

function handleSelectionChanged(selected: Set<string>) {
  internalTreeSelection = true;
  const normalized = Array.from(selected)
    .filter((id) => !!id && isRefnoLike(id))
    .map((id) => normalizeRefnoKeyLike(id))
    .filter(Boolean);

  if (toolStore.toolMode.value === 'measure_object_to_object') {
    if (normalized.length === 0) {
      selection.clearSelection();
      return;
    }
    selection.setSelectedRefnos(normalized, normalized[normalized.length - 1] ?? normalized[0] ?? null);
    return;
  }

  if (normalized.length !== 1) {
    selection.clearSelection();
    return;
  }
  const refno = normalized[0]!;
  if (selection.selectedRefno.value === refno) internalTreeSelection = false;
  if (!selectHistory(refno)) selection.setSelectedRefno(refno);
}

/** 仅更改属性来源，不加载模型、不移动相机。历史视口未接管时保留原有树行为。 */
function selectHistory(refno: string): boolean {
  let handled = false;
  window.dispatchEvent(new CustomEvent(MODEL_UNIT_VERSION_COMPARE_EVENT, {
    detail: { action: 'select-history', refno, selected: () => { handled = true; } },
  }));
  return handled;
}

function flyTo(id: string) {
  void pdmsTree.flyTo(id);
}

function isolateXray(id: string) {
  void pdmsTree.isolateXray(id);
}

function clearXrayScene() {
  pdmsTree.clearXray();
}

function isTypeSelected(type: string) {
  return pdmsTree.selectedTypes.value.has(type);
}

function isExpanded(id: string) {
  return expandedIds.value.has(id);
}

function isSelected(id: string) {
  return pdmsTree.selectedIds.value.has(id);
}

function rowAt(index: number) {
  return displayRows.value[index];
}

function isRowSelected(row: DiffFlatRow): boolean {
  if (row.ghost) return treeDiff.selectedRefno.value === row.id;
  return isSelected(row.id);
}

const containerRef = ref<HTMLElement | null>(null);
const contextMenuOpen = ref(false);
const contextMenuPos = ref({ x: 0, y: 0 });
const contextMenuRef = ref<HTMLElement | null>(null);
const contextNodeId = ref<string | null>(null);
/** 右键的那一行：同一 refno 可能有主位置与分组引用两行，「定位到原位置」只给引用行。 */
const contextRow = ref<DiffFlatRow | null>(null);
/** 分组（GPWL / GPSET）只登记成员、不拥有模型：服务端拒绝对它 force 重新生成（422 `group_scope`），右键不给这一项。 */
const contextNodeIsGroup = computed(() => {
  const id = contextNodeId.value;
  return isGroupNoun(contextRow.value?.type ?? (id ? pdmsTree.nodesById.value[normalizeRefnoKeyLike(id)]?.type : undefined));
});

const typePopoverOpen = ref(false);
const searchOpen = ref(false);

function closeTreePopovers() {
  typePopoverOpen.value = false;
  searchOpen.value = false;
}

function showSearchResults() {
  typePopoverOpen.value = false;
  searchOpen.value = true;
}

function onTreeSearch(text: string) {
  setFilter(text);
  showSearchResults();
}

// 无名构件显示短名（`ZONE 4`，默认）还是 E3D 整条默认全名（`ZONE 4 of SITE 2`）。
// 两种形态服务端一次都给（gen-model spec §4.10 `name` / `short_name`），这里只是换个字段画，
// 不重查；选择按浏览器落盘。
const FULL_NAMES_STORAGE_KEY = 'plant3d-web.modelTree.fullNames';
const showFullNames = ref(readFullNamesPreference());
function readFullNamesPreference(): boolean {
  try {
    return globalThis.localStorage?.getItem(FULL_NAMES_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}
watch(showFullNames, (on) => {
  try {
    globalThis.localStorage?.setItem(FULL_NAMES_STORAGE_KEY, on ? '1' : '0');
  } catch {
    // 私密模式 / 配额满：这次的选择只在本页有效，不值得报错。
  }
});

const rowVirtualizer = useVirtualizer({
  count: displayRows.value.length,
  getScrollElement: () => containerRef.value,
  estimateSize: () => 32,
  overscan: 10
});

const activeRootId = computed(() => pdmsTree.rootIds.value[0]);

let pickClickTimer: number | null = null;
let focusAndCenterSeq = 0;
let selectionSyncSeq = 0;
let internalTreeSelection = false;

watch(
  () => toolStore.toolMode.value,
  (mode, prev) => {
    if (mode === 'measure_object_to_object' || prev !== 'measure_object_to_object') return;
    if (pdmsTree.selectedIds.value.size <= 1) return;

    const active = normalizeRefnoKeyLike(selection.selectedRefno.value || Array.from(pdmsTree.selectedIds.value)[0] || '');
    const next = new Set<string>();
    if (active) {
      next.add(active);
    }
    pdmsTree.selectedIds.value = next;
    handleSelectionChanged(next);
  },
);

watch(
  () => [selection.selectedRefno.value, activeRootId.value] as const,
  ([refno]) => {
    selectionSyncSeq++;
    const seq = selectionSyncSeq;
    if (refno && treeDiff.isActive.value) treeDiff.select(normalizeRefnoKeyLike(refno));

    // 树内点击选中时不需要展开/滚动定位，只有外部选中才需要
    if (internalTreeSelection) {
      internalTreeSelection = false;
      return;
    }

    cancelPendingSearchFocus();
    if (!refno || !isRefnoLike(refno)) {
      if (pdmsTree.selectedIds.value.size > 0) {
        pdmsTree.selectedIds.value = new Set();
      }
      return;
    }

    void (async () => {
      const targetId = normalizeRefnoKeyLike(refno);
      try {
        const already = pdmsTree.selectedIds.value.size === 1 && pdmsTree.selectedIds.value.has(targetId);
        if (!already) {
          await pdmsTree.focusNodeById(targetId, {
            flyTo: false, syncSceneSelection: false, clearSearch: false,
            isCurrent: () => seq === selectionSyncSeq,
          });
        }
      } catch {
        void 0;
      }

      await nextTick();
      if (seq !== selectionSyncSeq) return;

      if (containerRef.value) rowVirtualizer.value.measure();
      await nextTick();
      if (seq !== selectionSyncSeq) return;

      const idx = displayRows.value.findIndex((r) => r.id === targetId);
      if (idx < 0) return;

      const v = rowVirtualizer.value as unknown as { scrollToIndex?: (index: number, opts?: unknown) => void };
      if (typeof v.scrollToIndex === 'function') {
        v.scrollToIndex(idx, { align: 'center' });
        await nextTick();
        if (seq !== selectionSyncSeq) return;
        if (containerRef.value) rowVirtualizer.value.measure();
        v.scrollToIndex(idx, { align: 'center' });
        return;
      }
      if (containerRef.value) {
        containerRef.value.scrollTop = idx * 32;
      }
    })();
  },
  { immediate: true }
);

watch(
  () => displayRows.value.length,
  async (count) => {
    // console.log('[ModelTreePanel] displayRows.length changed:', count);
    rowVirtualizer.value.setOptions({
      ...rowVirtualizer.value.options,
      count,
    });
    // 等待 DOM 更新后强制重新测量，确保虚拟列表正确渲染
    await nextTick();
    if (containerRef.value) {
      rowVirtualizer.value.measure();
    }
  },
  { immediate: true }
);

const virtualRows = computed(() => {
  const items = rowVirtualizer.value.getVirtualItems();
  // console.log('[ModelTreePanel] virtualRows computed:', items.length, 'items');
  return items;
});
const totalSize = computed(() => rowVirtualizer.value.getTotalSize());

const activeRow = ref(0);
const tabStop = computed(() => virtualRows.value.some(v => v.index === activeRow.value)
  ? activeRow.value : virtualRows.value[0]?.index);

async function focusTreeRow(index: number) {
  if (!displayRows.value[index]) return;
  activeRow.value = index;
  rowVirtualizer.value.scrollToIndex(index, { align: 'auto' });
  await nextTick();
  requestAnimationFrame(() => {
    if (activeRow.value !== index) return;
    containerRef.value?.querySelector<HTMLElement>('[data-tree-index="' + index + '"]')?.focus({ preventScroll: true });
  });
}

function navigateTree(ev: KeyboardEvent, index: number) {
  const row = rowAt(index);
  if (!row || !(ev.currentTarget instanceof HTMLElement) || ev.target !== ev.currentTarget) return;
  const { key } = ev;
  if (key === 'ContextMenu' || (ev.shiftKey && key === 'F10')) {
    ev.preventDefault();
    ev.stopPropagation();
    const rect = ev.currentTarget.getBoundingClientRect();
    openContextMenu(row.id, new MouseEvent('contextmenu', {
      clientX: rect.left + 20, clientY: rect.bottom,
    }), row, ev.currentTarget);
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', ' '].includes(key)) return;
  ev.preventDefault();
  ev.stopPropagation();
  if (key === 'Enter' || key === ' ') {
    selectByRowIndex(index, new MouseEvent('mousedown', { shiftKey: ev.shiftKey, ctrlKey: ev.ctrlKey, metaKey: ev.metaKey }));
    return;
  }
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const right = key === 'ArrowRight';
    if (row.hasChildren && !row.ghost && isExpanded(row.id) !== right) {
      void toggleExpand(row.id);
    } else if (right) {
      const child = rowAt(index + 1);
      if (child && child.depth > row.depth) void focusTreeRow(index + 1);
    } else {
      for (let i = index - 1; i >= 0; i--) {
        if (displayRows.value[i]!.depth < row.depth) {
          void focusTreeRow(i);
          break;
        }
      }
    }
    return;
  }
  const to = key === 'Home' ? 0 : key === 'End' ? displayRows.value.length - 1
    : index + (key === 'ArrowDown' ? 1 : -1);
  void focusTreeRow(to);
}

function getPdmsTreeE2ESnapshot(rawRefno?: string) {
  const targetId = normalizeRefnoKeyLike(rawRefno || '');
  const targetIndex = targetId ? displayRows.value.findIndex((row) => row.id === targetId) : -1;
  const node = targetId ? pdmsTree.nodesById.value[targetId] : null;
  const parent = node?.parentId ? pdmsTree.nodesById.value[node.parentId] : null;
  const rows = targetIndex >= 0
    ? displayRows.value.slice(Math.max(0, targetIndex - 6), targetIndex + 7)
    : displayRows.value.slice(0, 80);

  return {
    rootIds: [...pdmsTree.rootIds.value],
    expandedIds: [...pdmsTree.expandedIds.value],
    selectedIds: [...pdmsTree.selectedIds.value],
    flatRowCount: displayRows.value.length,
    targetId,
    targetIndex,
    targetNode: node
      ? {
        id: node.id,
        name: node.name,
        type: node.type,
        parentId: node.parentId,
        childrenIds: [...node.childrenIds],
      }
      : null,
    targetParent: parent
      ? {
        id: parent.id,
        name: parent.name,
        type: parent.type,
        parentId: parent.parentId,
        childrenIds: [...parent.childrenIds],
      }
      : null,
    rows,
    virtualRows: virtualRows.value.map((row) => ({
      index: row.index,
      start: row.start,
      size: row.size,
    })),
  };
}

async function focusPdmsTreeRefnoForE2E(rawRefno: string) {
  const targetId = normalizeRefnoKeyLike(rawRefno);
  let error: string | null = null;

  try {
    await nextTick();
    await pdmsTree.focusNodeById(targetId, {
      flyTo: false,
      syncSceneSelection: false,
      clearSearch: false,
    });
    selection.setSelectedRefno(targetId);
    await nextTick();
    if (containerRef.value) rowVirtualizer.value.measure();
    await nextTick();

    const targetIndex = displayRows.value.findIndex((row) => row.id === targetId);
    if (targetIndex >= 0) {
      const v = rowVirtualizer.value as unknown as { scrollToIndex?: (index: number, opts?: unknown) => void };
      if (typeof v.scrollToIndex === 'function') {
        v.scrollToIndex(targetIndex, { align: 'center' });
      } else if (containerRef.value) {
        containerRef.value.scrollTop = targetIndex * 32;
      }
      await nextTick();
      if (containerRef.value) rowVirtualizer.value.measure();
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }

  return {
    ...getPdmsTreeE2ESnapshot(targetId),
    error,
  };
}

let contextTrigger: HTMLElement | null = null;

function closeContextMenu() {
  if (contextTrigger && contextMenuRef.value?.contains(document.activeElement)) {
    contextTrigger.focus({ preventScroll: true });
  }
  contextTrigger = null;
  contextMenuOpen.value = false;
  contextNodeId.value = null;
  contextRow.value = null;
}

function clampContextMenuPosition(x: number, y: number, width: number, height: number) {
  const margin = 8;
  const maxX = Math.max(margin, window.innerWidth - width - margin);
  const maxY = Math.max(margin, window.innerHeight - height - margin);

  return {
    x: Math.min(Math.max(margin, x), maxX),
    y: Math.min(Math.max(margin, y), maxY),
  };
}

function openContextMenu(nodeId: string, ev: MouseEvent, row?: DiffFlatRow, trigger?: HTMLElement) {
  ev.preventDefault();
  ev.stopPropagation();
  // 幽灵节点（已删除、不在当前树中）仅展示，不提供右键操作
  if (treeDiff.isActive.value
    && !pdmsTree.nodesById.value[normalizeRefnoKeyLike(nodeId)]) {
    return;
  }
  contextTrigger = trigger ?? null;
  contextNodeId.value = nodeId;
  contextRow.value = row ?? null;

  // 先用预估尺寸定位，再在 DOM 渲染后按真实尺寸二次夹紧。
  const menuWidth = 176; // w-44 = 11rem = 176px
  const menuHeight = 360;

  contextMenuPos.value = clampContextMenuPosition(ev.clientX, ev.clientY, menuWidth, menuHeight);
  contextMenuOpen.value = true;

  void nextTick(() => {
    const el = contextMenuRef.value;
    if (!el) return;
    if (trigger) el.querySelector<HTMLButtonElement>('button:enabled')?.focus();
    const rect = el.getBoundingClientRect();
    contextMenuPos.value = clampContextMenuPosition(
      contextMenuPos.value.x,
      contextMenuPos.value.y,
      rect.width || menuWidth,
      rect.height || menuHeight,
    );
  });
}

function onContextFocusOut(event: FocusEvent) {
  if (event.relatedTarget instanceof Node && !contextMenuRef.value?.contains(event.relatedTarget)) {
    contextTrigger = null;
    closeContextMenu();
  }
}

function onGlobalMouseDown(ev: MouseEvent) {
  const target = ev.target;
  if (!(target instanceof Element)) return;
  if (target.closest('[data-model-tree-context-menu="true"]')) return;
  if (target.closest('[data-model-tree-popover="true"]')) return;
  if (target.closest('[data-model-tree-popover-trigger="true"]')) return;

  closeContextMenu();
  closeTreePopovers();
}

onMounted(async () => {
  window.addEventListener('mousedown', onGlobalMouseDown, true);
  void rvmCheck.restoreFromHistory();

  // 等待 DOM 渲染完成后，强制 virtualizer 重新测量滚动容器
  // 解决初始化时 containerRef 为 null 导致虚拟列表无法正确计算可见区域的问题
  await nextTick();
  if (containerRef.value) {
    rowVirtualizer.value.measure();
  }

  (window as any).__plant3dModelTreeE2E = {
    focusRefno: focusPdmsTreeRefnoForE2E,
    getSnapshot: getPdmsTreeE2ESnapshot,
  };

  // 监听自动定位事件 (from ViewerPanel via auto_locate_refno URL param)
  const handleAutoLocate = async (event: Event) => {
    const customEvent = event as CustomEvent<{ refno: string }>;
    const refno = customEvent.detail?.refno;
    
    if (!refno) return;
    
    console.log('[ModelTreePanel] autoLocateRefno event received:', refno);
    
    try {
      // 1. 先在树中定位
      await pdmsTree.focusNodeById(refno);
      
      console.log('[ModelTreePanel] Node located in tree:', refno);

      // 1.5. 设置全局 selection 触发树滚动居中
      if (isRefnoLike(refno)) {
        selection.setSelectedRefno(normalizeRefnoKeyLike(refno));
      }
      
      // 2. 然后调用 show-by-refno 加载模型
      if (isRefnoLike(refno) && modelGenerationState.value) {
        const exists = modelGenerationState.value.checkRefnoExists(refno);
        
        if (!exists) {
          console.log('[ModelTreePanel] Auto-loading model for:', refno);
          const success = await modelGenerationState.value.showModelByRefno(refno, { flyTo: true });
          
          if (success) {
            console.log('[ModelTreePanel] Auto-load successful:', refno);
            await pdmsTree.setVisible(refno, true);
          } else {
            console.error('[ModelTreePanel] Auto-load failed:', refno);
          }
        } else {
          console.log('[ModelTreePanel] Model already loaded:', refno);
        }
      }
    } catch (error) {
      console.error('[ModelTreePanel] Auto-locate error:', error);
    }
  };
  
  window.addEventListener('autoLocateRefno', handleAutoLocate);
  
  // 清理函数将在 onUnmounted 中处理
  (window as any).__autoLocateHandler = handleAutoLocate;

  const handleTreeDiffContext = (event: Event) => {
    applyTreeDiffContext((event as CustomEvent).detail);
  };
  window.addEventListener(MODEL_VERSION_TREE_DIFF_EVENT, handleTreeDiffContext);
  (window as any).__treeDiffContextHandler = handleTreeDiffContext;
});

onUnmounted(() => {
  window.removeEventListener('mousedown', onGlobalMouseDown, true);
  cancelPendingSearchFocus();
  
  // 清理自动定位事件监听器
  const handler = (window as any).__autoLocateHandler;
  if (handler) {
    window.removeEventListener('autoLocateRefno', handler);
    delete (window as any).__autoLocateHandler;
  }

  const treeDiffHandler = (window as any).__treeDiffContextHandler;
  if (treeDiffHandler) {
    window.removeEventListener(MODEL_VERSION_TREE_DIFF_EVENT, treeDiffHandler);
    delete (window as any).__treeDiffContextHandler;
  }

  delete (window as any).__plant3dModelTreeE2E;
});

const typesButtonLabel = computed(() => {
  const size = pdmsTree.selectedTypes.value.size;
  if (size === 0) return '类型：全部';
  if (size === 1) {
    const only = Array.from(pdmsTree.selectedTypes.value)[0];
    return `类型：${nounLabel(only)}`;
  }
  return `类型：已选 ${size} 个`;
});

const typePanelOpen = ref(false);

function toggleTypePanel() {
  typePanelOpen.value = !typePanelOpen.value;
}

function toggleTypePopover() {
  searchOpen.value = false;
  typePopoverOpen.value = !typePopoverOpen.value;
  if (typePopoverOpen.value) {
    void pdmsTree.loadAvailableNouns();
  }
}

function onWheelStop(ev: WheelEvent) {
  ev.stopPropagation();
}

function onMouseDownStop(ev: MouseEvent) {
  ev.stopPropagation();
}

function onTouchStartStop(ev: TouchEvent) {
  ev.stopPropagation();
}

function clearFilters() {
  setFilter('');
  setTypeQuery('');
  pdmsTree.selectedTypes.value = new Set();
  closeTreePopovers();
}

/** 切页签：PDMS 的两个弹层与右键菜单一起收起，别挂在「房间」页上；记住这一页。 */
function switchTab(tab: ModelTreeTab) {
  if (activeTab.value === tab) return;
  activeTab.value = tab;
  writeModelTreeTab(tab);
  closeTreePopovers();
  closeContextMenu();
}

function getSearchItemId(item: unknown): string {
  return String((item as { refno?: unknown }).refno ?? '');
}

function getSearchItemSubtitle(item: unknown): string {
  const noun = String((item as { noun?: unknown }).noun ?? '');
  const id = getSearchItemId(item);
  return [nounLabel(noun), id].filter(Boolean).join(' · ');
}

function normalizeRefnoKeyLike(id: string): string {
  // 与项目其它处保持一致：统一使用 "_" refno 格式，并兼容后端/调试输出中的 record id 包装。
  // - 123/456, 123,456 -> 123_456
  // - pe:⟨12345_67890⟩ / pe:<12345_67890> -> 12345_67890
  // - =123/456 -> 123_456
  const raw = String(id || '').trim();
  if (!raw) return '';
  const wrapped = raw.match(/[⟨<]([^⟩>]+)[⟩>]/)?.[1] ?? raw;
  const core = wrapped.replace(/^pe:/i, '').replace(/^=/, '');
  return core.replace(/\//g, '_').replace(/,/g, '_');
}

function normalizeCompareRefno(raw: unknown): string {
  return normalizeRefnoKeyLike(String(raw ?? ''));
}

/** 应用一份树内差异上下文；`models` / `refnos` 都为空视为退出差异模式（见 `MODEL_VERSION_TREE_DIFF_EVENT`）。 */
function applyTreeDiffContext(rawDetail: unknown) {
  const detail = rawDetail as {
    project?: unknown;
    dbnum?: unknown;
    fromSesno?: unknown;
    toSesno?: unknown;
    mode?: unknown;
    refnos?: unknown;
    models?: unknown;
    attributesAt?: unknown;
  };
  const refnos = Array.isArray(detail?.refnos)
    ? detail.refnos.map(normalizeCompareRefno).filter(Boolean)
    : [];
  // 可选字段按「有才带」条件展开：`TreeDiffModel` 的这些字段是 `?:`，写成 `字段: undefined` 会让映射出来的类型变成
  // 「必有该键、值可为 undefined」，`TreeDiffModel` 反过来就装不进去（TS2677 类型谓词不成立）。
  const models: TreeDiffModel[] = Array.isArray(detail?.models)
    ? detail.models
      .map((model: unknown): TreeDiffModel | null => {
        const item = model as Partial<TreeDiffModel> | null | undefined;
        const refno = normalizeCompareRefno(item?.refno);
        if (!refno) return null;
        const ownerRefno = normalizeCompareRefno(item?.ownerRefno);
        return {
          refno,
          ...(item?.category !== undefined ? { category: item.category } : {}),
          ...(item?.status !== undefined ? { status: item.status } : {}),
          ...(item?.beforeState !== undefined ? { beforeState: item.beforeState } : {}),
          ...(item?.afterState !== undefined ? { afterState: item.afterState } : {}),
          ...(item?.sourceChangeCount !== undefined ? { sourceChangeCount: item.sourceChangeCount } : {}),
          ...(item?.sourceNouns !== undefined ? { sourceNouns: item.sourceNouns } : {}),
          ...(ownerRefno ? { ownerRefno } : {}),
        };
      })
      .filter((item): item is TreeDiffModel => item !== null)
    : [];
  const mergedRefnos = Array.from(new Set([
    ...refnos,
    ...models.map((item) => item.refno),
  ]));
  if (mergedRefnos.length === 0) {
    exitDiffMode();
    return;
  }

  void treeDiff.apply({
    project: typeof detail.project === 'string' ? detail.project : undefined,
    dbnum: Number.isFinite(Number(detail.dbnum)) ? Number(detail.dbnum) : undefined,
    fromSesno: Number.isFinite(Number(detail.fromSesno)) ? Number(detail.fromSesno) : undefined,
    toSesno: Number.isFinite(Number(detail.toSesno)) ? Number(detail.toSesno) : undefined,
    mode: typeof detail.mode === 'string' ? detail.mode : undefined,
    refnos: mergedRefnos,
    models: models.length > 0 ? models : mergedRefnos.map((refno) => ({ refno })),
    // 属性历史对比的取数口（派发方闭包住两份版本几何）；不是函数就当没给，底部那块不显示
    attributesAt: typeof detail.attributesAt === 'function' ? (detail.attributesAt as TreeDiffAttributesAt) : undefined,
  });
  // 首条只作为树内明细的默认项。路径解析即使晚到，也不能抢走用户在视口点选的版本。
  if (selection.selectedRefno.value) treeDiff.select(normalizeRefnoKeyLike(selection.selectedRefno.value));
}

/**
 * 「在 3D 中定位」（差异模式底部属性历史对比面板）：飞到该构件在版本对比 A / B 隔离图层里的包围盒
 * （`plant3d:model-unit-version-compare` 的 `focus`，两层都找，被删的构件在 A 层也找得到），不往主层装当前模型。
 */
function locateModelVersionCompareRefno(refno: string): void {
  const target = normalizeCompareRefno(refno);
  if (!target) return;
  treeDiff.select(target);
  ensurePanelAndActivate('viewer');
  window.dispatchEvent(new CustomEvent(MODEL_UNIT_VERSION_COMPARE_EVENT, { detail: { action: 'focus', refno: target } }));
}

function cancelPendingSearchFocus() {
  focusAndCenterSeq++;
  if (pickClickTimer !== null) {
    clearTimeout(pickClickTimer);
    pickClickTimer = null;
  }
}

async function focusAndCenterInTree(id: string, syncScene = false) {
  cancelPendingSearchFocus();
  const seq = focusAndCenterSeq;
  const targetId = normalizeRefnoKeyLike(id);

  try {
    // 双击只在树内定位并保留筛选。单击和回车同时定位已加载的模型。
    if (syncScene && isRefnoLike(targetId)) {
      // 选中即同步属性与送审目标，不等异步展开或相机移动。双击只做树内定位。
      pdmsTree.selectedIds.value = new Set([targetId]);
      handleSelectionChanged(pdmsTree.selectedIds.value);
    }
    await pdmsTree.focusNodeById(targetId, {
      flyTo: syncScene,
      syncSceneSelection: syncScene,
      clearSearch: syncScene,
      isCurrent: () => seq === focusAndCenterSeq,
    });
  } catch (e) {
    if (import.meta.env.DEV) {
      console.warn('[model-tree] focusAndCenterInTree failed', e);
    }
  }

  // 等待展开祖先导致的 flatRows/virtualizer 更新
  await nextTick();
  if (seq !== focusAndCenterSeq) return;
  if (containerRef.value) {
    rowVirtualizer.value.measure();
  }
  await nextTick();
  if (seq !== focusAndCenterSeq) return;

  const idx = displayRows.value.findIndex((r) => r.id === targetId);
  if (idx < 0) return;
  activeRow.value = idx;

  const v = rowVirtualizer.value as unknown as { scrollToIndex?: (index: number, opts?: unknown) => void };
  if (typeof v.scrollToIndex === 'function') {
    v.scrollToIndex(idx, { align: 'center' });
    // 二次校正：首次滚动通常使用 estimateSize，等目标项渲染后再测量+再次居中更稳。
    await nextTick();
    if (seq !== focusAndCenterSeq) return;
    if (containerRef.value) {
      rowVirtualizer.value.measure();
    }
    v.scrollToIndex(idx, { align: 'center' });
    return;
  }
  if (containerRef.value) {
    // fallback：估算居中位置
    const rowH = 32;
    const center = containerRef.value.clientHeight / 2 - rowH / 2;
    containerRef.value.scrollTop = Math.max(0, idx * rowH - center);
  }
}

function onPickSearchItemClick(refno: string) {
  cancelPendingSearchFocus();
  // 等待双击，双击只在树内定位。
  pickClickTimer = window.setTimeout(() => {
    pickClickTimer = null;
    closeTreePopovers();
    void focusAndCenterInTree(refno, true);
  }, 220);
}

function onPickSearchItemDblClick(refno: string) {
  void (async () => {
    await focusAndCenterInTree(refno);
    closeTreePopovers();
  })();
}

function onClearXray() {
  clearXrayScene();
  closeContextMenu();
}

function isolate() {
  if (!contextNodeId.value) return;
  isolateXray(contextNodeId.value);
  closeContextMenu();
}

function focus() {
  if (!contextNodeId.value) return;
  flyTo(contextNodeId.value);
  closeContextMenu();
}

/** 分组引用行的右键「定位到原位置」：沿主链展开到它的物理位置并选中（同一 refno 的两行一起高亮）。 */
async function locatePrimary() {
  const id = contextNodeId.value;
  closeContextMenu();
  if (!id) return;
  try {
    await pdmsTree.focusNodeById(id, { flyTo: false, syncSceneSelection: false, clearSearch: false });
  } catch (e) {
    console.warn('[model-tree] 定位到原位置失败', e);
  }
}

async function showNode() {
  if (!contextNodeId.value) return;
  const id = contextNodeId.value;

  // 右键“显示”是显式操作：若是 PDMS refno，则优先触发加载并飞行聚焦。
  if (isRefnoLike(id) && modelGenerationState.value && !DEBUG_SKIP_EYE_AUTO_GENERATE) {
    // 加载中被叫停了（或生成到一半这个节点被隐藏了）：不再把它同步成可见
    let withdrawn = false;
    // 和点眼睛一样让行尾转圈：前面有节点在加载时这一次要排队（#166），行上得看得到它在等、点一下能取消
    setNodeLoading(id, true);
    try {
      await modelGenerationState.value.showModelByRefno(id, { flyTo: true });
      withdrawn = consumeModelLoadStopped(id);
    } finally {
      setNodeLoading(id, false);
      if (!withdrawn) await pdmsTree.setVisible(id, true);
    }
  } else {
    await setVisible(id, true);
  }

  closeContextMenu();
}

/**
 * 分组行右键「显示分组引用的模型」（M4）：走已验证可用的 `showModelByRefno` 全链路
 * （成员解析 → generate → records → DTX 装载 → flyTo），成功后同步树勾选。
 *
 * 与 {@link showNode} 同构，但**不传 `regenerate: true`**：分组带 force 会撞 422 `group_scope`
 * （G2 既有语义，`handlers.rs` 的 group_scope 分支），多打一发请求没有意义。
 * 复用现成的 `setNodeLoading`，行尾 eye 会自动转圈，不新增状态。
 */
async function showGroupModels() {
  // 必须先取 id：`closeContextMenu()` 会把 `contextNodeId` 清 null（惯例见 focus() / regenerateNode()），顺序反了拿不到 refno
  const id = contextNodeId.value;
  closeContextMenu();
  if (!id || !isRefnoLike(id)) return;
  if (!modelGenerationState.value) {
    emitToast({ message: '三维视图尚未就绪，稍后再试', level: 'info' });
    return;
  }
  const target = normalizeRefnoKeyLike(id);

  setNodeLoading(target, true);
  try {
    const ok = await modelGenerationState.value.showModelByRefno(target, { flyTo: true });
    // 中途被叫停的：这次画出来的已经收回去，不再同步成可见
    const stopped = consumeModelLoadStopped(target);
    if (ok && !stopped) await pdmsTree.setVisible(target, true);
  } finally {
    setNodeLoading(target, false);
  }
}

async function regenerateNode() {
  if (!contextNodeId.value || !modelGenerationState.value) return;
  const id = normalizeRefnoKeyLike(contextNodeId.value);
  if (!isRefnoLike(id)) return;
  closeContextMenu();
  if (!window.confirm(`重新生成 ${id} 的模型？将替换该节点下的已有模型。`)) return;

  setNodeLoading(id, true);
  try {
    const success = await modelGenerationState.value.showModelByRefno(id, {
      flyTo: true,
      regenerate: true,
    });
    // 重新生成在排队的时候也能停（#166）：停了就是什么都没做。这里把那一笔「收回去了」销掉——
    // 留着的话，下一次点眼睛会被当成「这次显示收回去了」，不再同步成可见
    const stopped = consumeModelLoadStopped(id);
    if (success && !stopped) await pdmsTree.setVisible(id, true);
  } finally {
    setNodeLoading(id, false);
  }
}

/**
 * 已加载节点行上的「重载」（方案 2026-11-10 C2）：库里的模型已经比本页装的新、而且改到了这个节点。
 * 按最新记录替换场景里的这个节点：不重新生成、不动相机；装完节点重新登记进已加载节点表（换成新的水位）。
 */
async function reloadLoadedNode(rowId: string) {
  if (!modelGenerationState.value) return;
  const id = normalizeRefnoKeyLike(rowId);
  if (!isRefnoLike(id)) return;
  setNodeLoading(id, true);
  try {
    await modelGenerationState.value.showModelByRefno(id, { flyTo: false, refresh: true });
    // 重载中途被叫停（还没开始换）：场景保持原样，这里没有要补做的
    consumeModelLoadStopped(id);
  } finally {
    setNodeLoading(id, false);
  }
}

/**
 * 已加载节点行上的「更新」（方案 2026-11-10 C3）：节点落后——库的模型水位之后有会话改到了它。
 * 让后端把这个库更新到最新；做完不换场景，真被改到的节点会标出「重载」。能看模型的人都可以点。
 */
async function updateLoadedNodeToLatest(rowId: string) {
  const id = normalizeRefnoKeyLike(rowId);
  const dbnum = loadedNodeEntry(id)?.dbnum;
  if (typeof dbnum !== 'number') return;
  const confirmed = window.confirm(
    `更新整个库 ${dbnum}？\n`
    + '将导入全库所有新会话，重新生成受影响的模型。\n'
    + '更新完成后，点击“重载”刷新对应节点。',
  );
  if (!confirmed) return;
  await requestUpdateToLatest(dbnum);
}

/**
 * 行上的「生成」（方案 2026-11-10 B3）：这个节点下还有没有模型的部分——上次选了「只显示已有的」、后端没做完、
 * 或中途停了。接着补齐：不带 force，不重算已有的；单元多时照样先确认；做完一块显示一块。
 */
async function fillNodeModel(rowId: string) {
  if (!modelGenerationState.value) return;
  const id = normalizeRefnoKeyLike(rowId);
  if (!isRefnoLike(id)) return;
  // 这个节点现在没显示（一个模型都没有、点过眼睛但选了不生成 / 中途停了）：生成完和点眼睛一样，飞过去并把眼睛点亮
  const wasHidden = pdmsTree.getCheckState(id) === 'unchecked';
  setNodeLoading(id, true);
  try {
    const ok = await modelGenerationState.value.showModelByRefno(id, { flyTo: wasHidden, fill: true });
    // 新装进来的构件由装载那一步置为可见；中途被叫停的，这一次装的已经收回去，这里不用再做什么
    const stopped = consumeModelLoadStopped(id);
    if (ok && !stopped && wasHidden && modelGenerationState.value.isModelActuallyLoaded(id)) {
      await pdmsTree.setVisible(id, true);
    }
  } finally {
    setNodeLoading(id, false);
  }
}

/**
 * 行尾的转圈点一下 = 停（2026-11-11 用户定）：停掉剩下的批次，把这个节点这一次画出来的收起来，回到没显示的状态；
 * 已经取到的数据留在缓存里，再点眼睛会更快。读记录、取网格、分块生成三个阶段都能停；重新生成不能停。
 */
function stopNodeLoading(rowId: string) {
  requestStopModelLoad(normalizeRefnoKeyLike(rowId));
}

/**
 * 行上的「更新」，节点一级（方案第 12 节，2026-11-11 用户定：现在就加）：节点落后，而它所在的库没有库一级的更新可走
 * ——模型按需生成的库，或不在后端更新范围里的库。让后端只把这个节点下的单元按库文件最新会话重新生成，做完直接换到
 * 屏幕上（库一级的更新做完要再点「重载」；这里只动这一个节点，一步做完）。走哪条路、要不要先问，由显示流程按后端
 * 此刻的节点模型状态定（`nodeModelUpdate.decideNodeUpdate`）：有单元被删才先清后生成，后端没声明 gen-model #142
 * 已修时那一步先确认。
 */
async function updateNodeModel(rowId: string) {
  if (!modelGenerationState.value) return;
  const id = normalizeRefnoKeyLike(rowId);
  if (!isRefnoLike(id)) return;
  // 这个节点现在是藏着的：换完和点眼睛一样把它显示出来（换上去的构件本来就是可见的，眼睛跟上）
  const wasHidden = pdmsTree.getCheckState(id) === 'unchecked';
  setNodeLoading(id, true);
  try {
    const ok = await modelGenerationState.value.showModelByRefno(id, { flyTo: false, update: true });
    // 中途被叫停、取消、没做成：场景保持原样，这里没有要补做的
    const stopped = consumeModelLoadStopped(id);
    if (ok && !stopped && wasHidden && modelGenerationState.value.isModelActuallyLoaded(id)) {
      await pdmsTree.setVisible(id, true);
    }
  } finally {
    setNodeLoading(id, false);
  }
}

/** 节点行上的动作按钮（`ModelTreeRow` 的 `node-action`）。 */
function onNodeAction(rowId: string, action: NodeModelStatusAction) {
  if (action === 'reload') void reloadLoadedNode(rowId);
  else if (action === 'generate') void fillNodeModel(rowId);
  else if (action === 'update-node') void updateNodeModel(rowId);
  else void updateLoadedNodeToLatest(rowId);
}

function hideNode() {
  if (!contextNodeId.value) return;
  setVisible(contextNodeId.value, false);
  closeContextMenu();
}

function showPtset() {
  if (!contextNodeId.value) return;
  const refno = treeNodeRefno(contextNodeId.value);
  if (refno) {
    toolStore.requestPtsetVisualization(refno);
    ensurePanelAndActivate('ptset');
  }
  closeContextMenu();
}

function viewProperties() {
  if (!contextNodeId.value) return;
  const refno = treeNodeRefno(contextNodeId.value);
  if (refno) {
    if (!selectHistory(refno)) selection.setSelectedRefno(refno);
    ensurePanelAndActivate('properties');
  }
  closeContextMenu();
}

/** 「查看关联房间」（plant-ui 树右键「查看所属房间」对应入口）：开「关联房间」浮窗列全部归属。 */
function viewRoomInfo() {
  if (!contextNodeId.value) return;
  const refno = treeNodeRefno(contextNodeId.value);
  if (refno) {
    selection.setSelectedRefno(refno);
    openRoomInfo(refno);
  }
  closeContextMenu();
}

const rvmCheck = useRvmCheckStore();

function rvmStatusOf(row: { id: string; refno?: string; ghost?: boolean }) {
  if (row.ghost) return null;
  const refno = treeNodeRefno(row.refno || row.id);
  return refno ? rvmCheck.statusByRefno.value[refno] ?? null : null;
}

// 订阅 `/tasks` 轮询：增量重算过的根带「待校验」角标，别处发起的核对结论也会吸收到树上
useIncrementalRvmCheck();

function rvmIncrementalOf(row: { id: string; refno?: string; ghost?: boolean }) {
  if (row.ghost) return null;
  return rvmNodeBadge(treeNodeRefno(row.refno || row.id)).root;
}

const contextRvmPending = computed(() => {
  const id = contextNodeId.value;
  return !!id && rvmNodeBadge(treeNodeRefno(id)).outdated;
});

/** 「核对 RVM」：没登录过 E3D TTY 先弹登录窗，再排进核对队列，打开 RVM 核对面板看进度。 */
async function checkRvm() {
  const id = contextNodeId.value;
  closeContextMenu();
  const refno = id ? treeNodeRefno(id) : '';
  if (!refno) return;
  const node = pdmsTree.nodesById.value[refno];
  const ok = await rvmCheck.ensureLogin();
  if (!ok) return;
  const added = rvmCheck.enqueue([{ refno, name: node?.shortName || node?.name || '', noun: node?.type || '' }]);
  if (added === 0) emitToast({ message: '该节点已在核对队列中', level: 'info' });
  ensurePanelAndActivate('rvmCheck');
}

function openRvmStatus(refno: string) {
  const status = rvmCheck.statusByRefno.value[refno];
  if (status?.taskId) void rvmCheck.openRun(status.taskId);
  ensurePanelAndActivate('rvmCheck');
}

/**
 * 「查看历史版本」：把这个构件交给版本对比面板。面板自己解它所属的最小交付单元——树里点的多半是
 * 单元里的某个构件（FTUB / BOX…），不是单元根。
 */
function viewVersionHistory(replay = false) {
  if (!contextNodeId.value) return;
  const refno = treeNodeRefno(contextNodeId.value);
  if (refno) {
    requestModelVersionInspect(refno, replay);
    ensurePanelAndActivate('modelVersionCompare');
  }
  closeContextMenu();
}

/**
 * 「查看尺寸标注」（BRAN、设备、支架、墙 / 楼板等可出 MBD 标注的对象，类型表见 `mbdAnnotatableNouns.ts`）：
 * 写 URL `mbd_refno` 并派发 popstate，走 ViewerPanel 的 MBD 实时同步链路（`handleMbdLocationChange`）；
 * 同时选中构件并打开尺寸标注面板看诊断。服务端标不了的对象回 422，原因显示在面板上。
 */
const contextNodeIsMbdAnnotatable = computed(() => {
  const id = contextNodeId.value;
  if (!id) return false;
  const node = pdmsTree.nodesById.value[normalizeRefnoKeyLike(id)];
  return isMbdAnnotatableNoun(node?.type);
});

const selectedMbdNodes = computed(() => [...pdmsTree.selectedIds.value].filter(id =>
  /^\d+_-?\d+$/.test(treeNodeRefno(id)) &&
  isMbdAnnotatableNoun(pdmsTree.nodesById.value[normalizeRefnoKeyLike(id)]?.type),
).map(treeNodeRefno));

function addSelectedMbdNodes() {
  if (!appendMbdSelection(selectedMbdNodes.value)) {
    emitToast({ level: 'warning', message: '选择集过大，请减少对象后重试。' });
    return;
  }
  ensurePanelAndActivate('dimension');
  closeContextMenu();
}

function viewMbdDimensions() {
  if (!contextNodeId.value) return;
  const refno = treeNodeRefno(contextNodeId.value);
  if (refno) {
    selection.setSelectedRefno(refno);
    const url = new URL(window.location.href);
    setMbdInputs(url, [normalizeRefnoKeyLike(refno)]);
    // #136：右键切换查看对象时复位分批上限，地址栏不再保留旧的 mbd_limit。
    url.searchParams.delete('mbd_limit');
    window.history.replaceState({}, '', url);
    window.dispatchEvent(new Event('popstate'));
    ensurePanelAndActivate('dimension');
  }
  closeContextMenu();
}

/**
 * 右键菜单是否给「加入尺寸标注视图」：当前节点可出 MBD 标注、视图里**已经有**标注对象、且当前这个
 * 对象**还不在**视图里（已在里面就没得加，`appendMbdRefno` 会原样返回，点了没反应）。
 *
 * 为什么把 `window.location.search` 的读取挂在 `contextNodeId` 上：`window.location` 不是响应式的，
 * 直接写 `computed(() => activeMbdRefnos(window.location.search))` 会永远返回首次求值的缓存。
 * 这里让它依赖 `contextNodeId`（`contextNodeIsMbdAnnotatable` 与 `treeNodeRefno(id)` 都依赖它），而
 * `closeContextMenu()` 会把 `contextNodeId` 清成 `null`，所以**每次右键打开菜单都会重算一次**，
 * 读到的是当次 URL 的真实状态。菜单开着的时候 URL 不会被别处改（改 URL 的入口都伴随关菜单），
 * 这个取值时机够用。
 */
const contextNodeCanJoinMbdView = computed(() => {
  if (!contextNodeIsMbdAnnotatable.value) return false;
  const id = contextNodeId.value;
  const refno = id ? treeNodeRefno(id) : '';
  if (!refno) return false;
  const existing = activeMbdRefnos(window.location.search);
  // 视图里一个标注对象都没有时，「加入」和「查看」效果一样，多一项只会让用户以为两个按钮有区别。
  if (existing.length === 0) return false;
  return !existing.includes(normalizeRefnoKeyLike(refno));
});

/**
 * 「加入尺寸标注视图」（多对象同屏）：把当前对象**追加**到 URL 的 `mbd_refno` 列表末尾，
 * 保留已有的对象。与「查看尺寸标注」的覆盖语义分开：那个是「只看这一个」，这个是「一起看」。
 *
 * 链路与 `viewMbdDimensions()` 相同：改 URL → 派发 `popstate` → ViewerPanel 的
 * `handleMbdLocationChange` 重新拉取；同时选中该构件并打开尺寸标注面板看诊断。
 * `appendMbdRefno` 幂等（已在列表里则原样返回），所以重复点击不会写出重复项。
 */
function addMbdDimensionsToView() {
  if (!contextNodeId.value) return;
  const refno = treeNodeRefno(contextNodeId.value);
  if (!refno) return;
  const next = appendMbdRefno(activeMbdRefnos(window.location.search), normalizeRefnoKeyLike(refno));
  const url = new URL(window.location.href);
  if (!setMbdInputs(url, next)) {
    emitToast({ level: 'warning', message: '选择集过大，无法在当前标签页保存，请减少对象。' });
    return;
  }
  selection.setSelectedRefno(refno);
  // #136：右键把新对象加入视图时同样复位分批上限，重新从前 32 个对象起算。
  url.searchParams.delete('mbd_limit');
  window.history.replaceState({}, '', url);
  window.dispatchEvent(new Event('popstate'));
  ensurePanelAndActivate('dimension');
  closeContextMenu();
}

function onSearchEnter(value: string) {
  const refno = parseTreeSearchRefno(value);
  if (!refno) return;
  closeTreePopovers();
  void focusAndCenterInTree(refno, true);
}

</script>

<template>
  <div class="tree-panel flex h-full flex-col"
    @wheel.passive="onWheelStop"
    @mousedown="onMouseDownStop"
    @touchstart.passive="onTouchStartStop"
    @keydown.esc="closeTreePopovers">
    <div class="tree-header">
      <div class="tree-tabs" data-testid="model-tree-tabs" role="group" aria-label="模型树视图">
        <button type="button" :aria-pressed="isPdmsTab"
          title="按设计层级浏览构件（PDMS）"
          data-testid="model-tree-tab-pdms" @click="switchTab('pdms')">
          设计层级
        </button>
        <button type="button" :aria-pressed="isRoomTab"
          title="按房间、专业、交付单元浏览构件"
          data-testid="model-tree-tab-room" @click="switchTab('room')">
          房间
        </button>
        <button type="button" :aria-pressed="isPbsTab"
          title="按工程结构浏览房间、专业和构件（PBS）"
          data-testid="model-tree-tab-pbs" @click="switchTab('pbs')">
          工程结构
        </button>
        <button type="button" :aria-pressed="isDeletesTab"
          title="查看已删除或改名的交付单元原位号"
          data-testid="model-tree-tab-deletes" @click="switchTab('deletes')">
          待删除
        </button>
      </div>
      <div v-if="isPdmsTab" class="tree-tools">
        <div class="tree-search" data-model-tree-popover-trigger="true">
          <Search aria-hidden="true" :size="14" />
          <input type="text" autocomplete="off" spellcheck="false"
            aria-label="搜索名称或编号" placeholder="名称或编号"
            title="输入至少两个字符搜索，输入编号后按回车定位"
            data-testid="model-tree-name-input" :value="filterText"
            @focus="showSearchResults"
            @click="showSearchResults"
            @input="onTreeSearch(($event.target as HTMLInputElement).value)"
            @keydown.enter="!$event.isComposing && onSearchEnter(($event.target as HTMLInputElement).value)" />
        </div>
        <div class="tree-source" role="group" aria-label="数据源" data-testid="model-tree-source-switch">
          <button v-for="preset in MODEL_TREE_SOURCE_PRESETS"
            :key="preset.source" type="button"
            :aria-pressed="activeTreeDataSource === preset.source"
            :title="`${preset.fullLabel}：${preset.description}`"
            :data-testid="`model-tree-source-${preset.source}`"
            @click="switchTreeDataSource(preset.source)">
            {{ preset.shortLabel }}
          </button>
        </div>
        <button type="button" class="tree-command" data-model-tree-popover-trigger="true"
          :class="{ 'tree-command--filtered': hasTypeFilter }"
          :aria-expanded="typePopoverOpen" :title="`按类型筛选 · ${typesButtonLabel}`"
          aria-label="按类型筛选" data-testid="model-tree-filter-trigger" @click="toggleTypePopover">
          <Filter :size="15" />
        </button>
        <button v-if="filterText || hasTypeFilter || typeQuery"
          type="button" class="tree-command" title="清空搜索和筛选"
          data-testid="model-tree-clear-filters" @click="clearFilters">
          <X :size="15" />
        </button>
        <div v-if="searchOpen && filterText.trim()"
          data-model-tree-popover="true" data-testid="model-tree-search-results"
          class="tree-popup" aria-live="polite">
          <p v-if="filterText.trim().length < 2">至少输入两个字符</p>
          <p v-else-if="searchLoading">正在搜索…</p>
          <p v-else-if="searchError" :title="searchError">搜索失败，请检查数据源连接。</p>
          <p v-else-if="!searchItems.length">未找到匹配的构件</p>
          <button v-for="item in searchItems" v-else
            :key="getSearchItemId(item)" type="button" class="tree-result"
            @click="onPickSearchItemClick(getSearchItemId(item))"
            @dblclick.prevent="onPickSearchItemDblClick(getSearchItemId(item))">
            <span class="block truncate">{{ item.name }}</span>
            <span class="block truncate text-xs text-slate-600">{{ getSearchItemSubtitle(item) }}</span>
          </button>
        </div>
        <div v-if="typePopoverOpen" data-model-tree-popover="true" class="tree-popup p-2">
          <div class="mb-2 flex items-center justify-between">
            <span class="text-sm">{{ typesButtonLabel }}</span>
            <div class="flex items-center gap-1">
              <button type="button"
                class="rounded px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                @click="selectAllTypes">
                全选
              </button>
              <button type="button"
                class="rounded px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                @click="clearAllTypes">
                清除
              </button>
            </div>
          </div>
          <input class="mb-2 h-7 w-full rounded-sm border border-input bg-background px-2 text-xs"
            aria-label="筛选构件类型" placeholder="输入类型名称或代码"
            data-testid="model-tree-type-input"
            :value="typeQuery"
            @input="setTypeQuery(($event.target as HTMLInputElement).value)"
            @keydown.enter="onTypeQueryEnter" />

          <div class="max-h-56 overflow-auto pr-1">
            <div class="mb-1 text-xs text-muted-foreground">{{ hasServerNouns ? '工程类型' : '常用类型' }}</div>
            <div v-if="availableNounsLoading" class="px-2 py-1 text-xs text-muted-foreground">正在加载类型…</div>
            <div v-else-if="availableNounsError" class="px-2 py-1 text-xs text-destructive"
              :title="availableNounsError">
              加载失败，已显示常用类型
            </div>
            <label v-for="opt in typeOptions" :key="opt.noun"
              class="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-sm hover:bg-muted"
              data-testid="model-tree-type-option" :title="opt.noun">
              <input type="checkbox"
                class="h-4 w-4"
                :checked="isTypeSelected(opt.noun)"
                @change="toggleType(opt.noun)" />
              <span class="min-w-0 flex-1 truncate">{{ nounLabel(opt.noun) }}</span>
              <span v-if="nounLabel(opt.noun) !== opt.noun" class="shrink-0 text-xs text-muted-foreground">{{ opt.noun }}</span>
              <span v-if="opt.count !== null" class="shrink-0 text-xs text-muted-foreground">{{ opt.count }}</span>
            </label>
            <div v-if="!availableNounsLoading && typeOptions.length === 0 && typeQuery.trim()"
              class="px-2 py-1 text-xs text-muted-foreground">
              回车添加自定义类型“{{ typeQuery.trim().toUpperCase() }}”
            </div>

            <!-- 自定义类型 -->
            <template v-if="customTypes.length > 0">
              <div class="mb-1 mt-2 text-xs text-muted-foreground">自定义类型</div>
              <div v-for="t in customTypes" :key="t" class="flex items-center gap-1">
                <label class="flex flex-1 cursor-pointer items-center gap-2 rounded px-2 py-1 text-sm hover:bg-muted">
                  <input type="checkbox"
                    class="h-4 w-4"
                    :checked="isTypeSelected(t)"
                    @change="toggleType(t)" />
                  <span class="min-w-0 flex-1 truncate">{{ t }}</span>
                </label>
                <button type="button"
                  class="flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  :aria-label="`移除类型 ${t}`" @click="removeCustomType(t)">
                  <X class="h-3 w-3" />
                </button>
              </div>
            </template>
          </div>

          <!-- 无名构件的名字：默认短名（ZONE 4），勾上显示 E3D 整条默认全名（ZONE 4 of SITE 2） -->
          <div class="mt-2 border-t border-border pt-2">
            <label class="flex items-center gap-2 text-xs text-muted-foreground"
              title="显示含上级名称的全称，悬停也可查看">
              <input v-model="showFullNames"
                type="checkbox"
                class="h-4 w-4"
                data-testid="model-tree-full-names" />
              无名构件显示全称
            </label>
          </div>
        </div>
      </div>
    </div>

    <!-- 版本差异模式工具条：版本对胶囊 + 差异筛选 chips -->
    <div v-if="diffActive && isPdmsTab"
      class="border-b border-border bg-brand-subtle px-3 py-2"
      data-testid="model-tree-diff-bar">
      <div class="flex items-center justify-between gap-2">
        <div class="flex min-w-0 items-center gap-1.5">
          <GitCompare class="h-3.5 w-3.5 shrink-0 text-brand" />
          <span class="inline-flex shrink-0 items-center text-brand text-xs font-semibold"
            data-testid="model-tree-diff-version-pill">
            {{ diffVersionLabel }} 差异模式
          </span>
          <span v-if="diffDbLabel" class="truncate font-mono text-[11px] text-brand">{{ diffDbLabel }}</span>
        </div>
        <button type="button"
          class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-brand hover:bg-muted"
          title="退出差异模式"
          data-testid="model-tree-diff-exit"
          @click="exitDiffMode">
          <X class="h-3.5 w-3.5" />
        </button>
      </div>
      <div class="mt-1.5 flex flex-wrap items-center gap-1">
        <button v-for="chip in DIFF_FILTER_CHIPS"
          :key="chip.key"
          type="button"
          class="inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 text-[11px]"
          :class="diffFilter === chip.key ? chip.activeCls : 'border-border bg-background text-muted-foreground hover:bg-muted'"
          :data-testid="`model-tree-diff-chip-${chip.key}`"
          @click="treeDiff.setFilter(chip.key)">
          {{ chip.label }}
          <span class="font-mono">{{ diffCounts[chip.key] }}</span>
        </button>
      </div>
      <div v-if="diffResolving" class="mt-1 text-[10px] text-brand" data-testid="model-tree-diff-resolving">
        正在定位变更节点 {{ diffResolveDone }}/{{ diffResolveTotal }}…
      </div>
      <div v-else-if="diffUnplacedCount > 0" class="mt-1 text-xs tree-warning" data-testid="model-tree-diff-unplaced">
        {{ diffUnplacedCount }} 项变更未定位，已计入统计
      </div>
    </div>

    <div v-show="isPdmsTab"
      ref="containerRef"
      class="relative min-h-0 flex-1 overflow-auto bg-background px-1 py-1">
      <div v-if="treeLoadError && displayRows.length === 0"
        class="tree-load-error"
        data-testid="model-tree-load-error">
        <p>模型树加载失败</p>
        <details>
          <summary>查看错误详情</summary>
          {{ treeLoadError }}
        </details>
        <button v-if="activeTreeDataSource === 'db'"
          type="button"
          class="mt-2 rounded border border-border bg-background px-2 py-1 text-xs text-foreground hover:bg-muted"
          data-testid="model-tree-fallback-direct"
          @click="switchTreeDataSource('direct')">
          切回项目文件
        </button>
      </div>
      <div class="relative w-full" role="tree" aria-label="设计层级" aria-multiselectable="true"
        :style="{ height: `${totalSize}px` }">
        <div v-for="vr in virtualRows"
          :key="String(vr.key)"
          role="none"
          class="absolute left-0 top-0 w-full"
          :style="{ transform: `translateY(${vr.start}px)` }">
          <ModelTreeRow v-if="rowAt(vr.index)"
            role="treeitem"
            :data-tree-index="vr.index"
            :aria-level="rowAt(vr.index)!.depth + 1"
            :aria-expanded="rowAt(vr.index)!.hasChildren ? isExpanded(rowAt(vr.index)!.id) : undefined"
            :aria-selected="isRowSelected(rowAt(vr.index)!)"
            :tabindex="tabStop === vr.index ? 0 : -1"
            :indent="14"
            :row="rowAt(vr.index)!"
            :index="vr.index"
            :expanded="isExpanded(rowAt(vr.index)!.id)"
            :selected="isRowSelected(rowAt(vr.index)!)"
            :check-state="getCheckState(rowAt(vr.index)!)"
            :loading="isNodeLoading(rowAt(vr.index)!.id)"
            :diff-status="rowAt(vr.index)!.diffStatus"
            :diff-count="rowAt(vr.index)!.diffCount"
            :ghost="rowAt(vr.index)!.ghost"
            :ghost-unplaced="rowAt(vr.index)!.ghostUnplaced"
            :full-names="showFullNames"
            :rvm-status="rvmStatusOf(rowAt(vr.index)!)"
            :rvm-incremental="rvmIncrementalOf(rowAt(vr.index)!)"
            @focus="activeRow = vr.index"
            @keydown="navigateTree($event, vr.index)"
            @toggle-expand="toggleExpand"
            @toggle-visible="setVisible"
            @select="selectByRowIndex"
            @context="(id, ev) => openContextMenu(id, ev, rowAt(vr.index))"
            @rvm-status="openRvmStatus"
            @node-action="onNodeAction"
            @stop-loading="stopNodeLoading" />
        </div>
      </div>
    </div>

    <!-- 「房间」页签（ADR 0068）：在册房间平铺 + 展开一间房是服务端聚合的层级树；v-show 常驻，切回来状态还在 -->
    <RoomTreePanel v-show="isRoomTab"
      ref="roomPanelRef"
      class="min-h-0 flex-1"
      :viewer="props.viewer"
      :active="isRoomTab" />

    <!-- 「PBS」页签：服务端 PBS 树逐层懒加载；v-show 常驻，第一次切到前台才取根 -->
    <PbsTreePanel v-show="isPbsTab"
      class="min-h-0 flex-1"
      :viewer="props.viewer"
      :active="isPbsTab" />

    <!-- 「待删除」页签（gen-model #94）：交付删除记录按 SITE → ZONE → 单元；第一次切到前台才拉数据 -->
    <PendingDeletesPanel v-show="isDeletesTab"
      class="min-h-0 flex-1"
      :active="isDeletesTab" />

    <!-- 版本差异模式：选中变更构件在 A / B 两版下的属性逐项对比（取数口随差异上下文来，没有就不显示） -->
    <ModelVersionAttrDiffPanel v-if="isPdmsTab && diffActive && diffSelectedModel && diffContext?.attributesAt"
      class="max-h-[45%] shrink-0"
      :model="diffSelectedModel"
      :from-sesno="diffContext?.fromSesno"
      :to-sesno="diffContext?.toSesno"
      :attributes-at="diffContext?.attributesAt"
      @locate="locateModelVersionCompareRefno" />

    <!-- 右键菜单 - 使用 Teleport 渲染到 body -->
    <Teleport to="body">
      <div v-if="contextMenuOpen"
        ref="contextMenuRef"
        data-model-tree-context-menu="true"
        :class="cn('fixed z-[9999] max-h-[calc(100dvh-16px)] w-44 overflow-y-auto rounded-md border border-border bg-background p-1 shadow-md')"
        :style="{ left: `${contextMenuPos.x}px`, top: `${contextMenuPos.y}px` }"
        @keydown.esc.stop.prevent="closeContextMenu"
        @focusout="onContextFocusOut">
        <button v-if="contextRow?.secondary"
          type="button"
          class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
          data-testid="model-tree-locate-primary"
          @click="locatePrimary">
          定位到原位置
        </button>
        <button type="button"
          class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
          @click="focus">
          聚焦
        </button>
        <button type="button"
          class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
          @click="isolate">
          隔离（淡化其他构件）
        </button>
        <button type="button"
          class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
          @click="onClearXray">
          取消隔离
        </button>
        <div class="my-1 h-px bg-border" />
        <button type="button"
          class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
          @click="showNode">
          显示
        </button>
        <button type="button"
          class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
          @click="hideNode">
          隐藏
        </button>
        <button v-if="contextNodeId && isRefnoLike(contextNodeId) && !contextNodeIsGroup" type="button"
          data-testid="model-tree-regenerate-model"
          :data-refno="contextNodeId"
          class="w-full rounded px-2 py-1 text-left text-sm tree-warning hover:bg-muted"
          @click="regenerateNode">
          重新生成模型
        </button>
        <!-- 分组只登记成员、不拥有模型：它与「重新生成模型」是同一维度的互斥操作（后者被 !contextNodeIsGroup 挡掉） -->
        <button v-if="contextNodeIsGroup" type="button"
          data-testid="model-tree-show-group-models"
          :data-refno="contextNodeId"
          class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
          @click="showGroupModels">
          显示分组引用的模型
        </button>
        <div class="my-1 h-px bg-border" />
        <button type="button"
          class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
          @click="showPtset">
          显示点集
        </button>
        <button type="button"
          class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
          @click="viewProperties">
          查看属性
        </button>
        <button v-if="contextNodeId && isRefnoLike(contextNodeId)" type="button"
          class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
          data-testid="model-tree-view-rooms"
          @click="viewRoomInfo">
          查看关联房间
        </button>
        <button type="button"
          class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
          data-testid="model-tree-view-version-history"
          @click="viewVersionHistory()">
          查看历史版本
        </button>
        <button v-if="contextNodeId && isRefnoLike(contextNodeId)" type="button"
          class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
          data-testid="model-tree-history-playback" @click="viewVersionHistory(true)">
          历史回放
        </button>
        <button v-if="contextNodeId && isRefnoLike(contextNodeId)" type="button"
          class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
          data-testid="model-tree-check-rvm"
          @click="checkRvm">
          核对 RVM
          <span v-if="contextRvmPending"
            class="ml-2 rounded border border-blue-200 bg-blue-50 px-1 text-[10px] text-blue-700"
            data-testid="model-tree-check-rvm-pending">增量待校验</span>
        </button>
        <button v-if="selectedMbdNodes.length > 1" type="button"
          class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
          data-testid="model-tree-add-mbd-selection" @click="addSelectedMbdNodes">
          加入已选标注对象（{{ selectedMbdNodes.length }}）
        </button>
        <button v-if="contextNodeIsMbdAnnotatable" type="button"
          class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
          data-testid="model-tree-view-mbd-dimensions"
          @click="viewMbdDimensions">
          查看尺寸标注
        </button>
        <!-- 「加入」只在视图里已有标注对象时才出现：没有任何 mbd_refno 时，加入与「查看」效果相同，
             多一项只会让用户以为两个按钮有区别。 -->
        <button v-if="contextNodeCanJoinMbdView" type="button"
          class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
          data-testid="model-tree-add-mbd-dimensions"
          @click="addMbdDimensionsToView">
          加入尺寸标注视图
        </button>
      </div>
    </Teleport>

    <!-- Model Generation Progress Modal -->
    <ModelGenerationProgressModal v-if="modelGenerationState"
      :open="modelGenerationState.isGenerating.value && modelGenerationState.showProgressModal.value"
      :progress="modelGenerationState.progress.value"
      :status="modelGenerationState.statusMessage.value"
      :error="modelGenerationState.error.value"
      :total-count="modelGenerationState.totalCount.value"
      :current-index="modelGenerationState.currentIndex.value"
      :current-refno="modelGenerationState.currentRefno.value"
      @close="modelGenerationState.showProgressModal.value = false" />
  </div>
</template>

<style scoped>
.tree-warning { color: hsl(var(--warning)); }
.tree-panel {
  container-type: size;
  color: var(--workbench-ink);
  font-size: 13px;
}

.tree-header {
  position: relative;
  z-index: 2;
  flex: none;
  background: white;
  border-bottom: 1px solid var(--workbench-line);
}

.tree-tabs,
.tree-tools,
.tree-source {
  display: flex;
  align-items: center;
}

.tree-tabs {
  border-bottom: 1px solid var(--workbench-line);
  overflow-x: auto;
}

.tree-tabs button {
  flex: 1 0 auto;
  height: 33px;
  padding: 0 6px;
  color: var(--workbench-muted);
  font-size: 12px;
}

.tree-header button:hover {
  background: var(--workbench-hover);
}

.tree-tabs button[aria-pressed='true'] {
  color: var(--workbench-blue);
  box-shadow: inset 0 -2px var(--workbench-blue);
  font-weight: 600;
}

.tree-tools {
  gap: 4px;
  padding: 5px 6px;
}

.tree-search {
  position: relative;
  flex: 1;
  min-width: 0;
}

.tree-search svg {
  position: absolute;
  top: 7px;
  left: 7px;
  pointer-events: none;
  color: var(--workbench-muted);
}

.tree-search input,
.tree-source {
  height: 28px;
  border-radius: 3px;
  border: 1px solid var(--workbench-line);
  font-size: 12px;
}

.tree-search input {
  width: 100%;
  padding: 0 4px 0 25px;
}

.tree-search input::placeholder {
  color: var(--workbench-muted);
}

.tree-source button {
  height: 100%;
  padding: 0 5px;
  font-size: 11px;
  white-space: nowrap;
}

.tree-command {
  width: 27px;
  height: 28px;
  display: grid;
  place-items: center;
  border-radius: 3px;
}

.tree-source button[aria-pressed='true'],
.tree-header .tree-command--filtered,
.tree-header .tree-command[aria-expanded='true'] {
  background: var(--workbench-selected);
  color: var(--workbench-blue);
}

.tree-popup {
  position: absolute;
  inset: 100% 5px auto;
  max-height: min(400px, 100cqh - 80px);
  overflow: auto;
  border: 1px solid var(--workbench-line);
  border-radius: 3px;
  background: white;
  box-shadow: 0 3px 12px rgb(23 42 63 / 15%);
}

.tree-popup p,
.tree-result {
  width: 100%;
  padding: 6px 8px;
  text-align: left;
}

.tree-load-error {
  margin: 12px;
  font-size: 12px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}

.tree-load-error details {
  margin-top: 4px;
  color: var(--workbench-muted);
}

.tree-load-error summary {
  cursor: pointer;
  color: var(--workbench-blue);
}

@container (max-width: 225px) {
  .tree-tabs button { padding: 0 3px; }
}

@container (max-width: 245px) {
  .tree-tools { flex-wrap: wrap; }
  .tree-search { flex-basis: 100%; }
  .tree-popup { max-height: calc(100cqh - 112px); }
}
</style>
