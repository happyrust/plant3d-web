<script setup lang="ts">
/**
 * 模型树「房间」页签（ADR 0068；plan `docs/plans/2026-09-20-spatial-room-hierarchy-tree-plan.md` §4.5，2026-09-21 改法）：
 * 在册房间按「厂房 → 楼层 → 房间」三级分组 + 顶部搜索与过滤栏（空房 / 厂房 / 楼层 / 重置），展开一间房是服务端聚合的 房间 → 专业 → 最小交付单元类型 → 单元 → 构件。行沿用 `ModelTreeRow`，
 * 眼睛 / 选中 / 右键（聚焦 · 隔离 · 显示 / 隐藏 · 加载模型 · 查看属性）与 PDMS 树同手势；状态在 `useRoomTree`。
 * legacy 退役（`0b2e317c`，D1）删掉的旧 ROOM 页签走的是旧后端 `/api/room-tree/*`，这里全部改吃 gen-model `/api/v1/spatial/rooms{,/{refno}/tree}`。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';

import { useVirtualizer } from '@tanstack/vue-virtual';
import { LoaderCircle, RefreshCw, Search, X } from 'lucide-vue-next';

import type { DtxCompatViewer } from '@/viewer/dtx/DtxCompatViewer';

import { isMbdAnnotatableNoun } from '@/components/model-tree/mbdAnnotatableNouns';
import ModelTreeRow from '@/components/model-tree/ModelTreeRow.vue';
import { useConfirmDialogStore } from '@/composables/useConfirmDialogStore';
import { ensurePanelAndActivate } from '@/composables/useDockApi';
import { registerGetWorkDerived } from '@/composables/useModelGetWork';
import { openRoomInfo } from '@/composables/useRoomInfo';
import { useRoomTree } from '@/composables/useRoomTree';
import { setGlobalSelectedRefno, useSelectionStore } from '@/composables/useSelectionStore';
import { showModelByRefnosWithAck } from '@/composables/useViewerContext';
import { cn } from '@/lib/utils';
import { emitToast } from '@/ribbon/toastBus';
import { appendMbdSelection } from '@/utils/mbdRefnoParam';
import { modelOperationError } from '@/utils/modelOperationError';
import { toRefnoKey } from '@/utils/refnoKey';

const props = defineProps<{
  viewer: DtxCompatViewer | null;
  /** 页签是否在前台：切到别的页签时不拉数据、不动场景 */
  active?: boolean;
}>();

const viewerRef = computed(() => props.viewer);
const tree = useRoomTree(viewerRef);
const confirmDialog = useConfirmDialogStore();
const selection = useSelectionStore();

/** 批量加载超过这个数先弹确认（与抽屉同阈值，用户 2026-09-14 拍板） */
const LARGE_BATCH_LOAD_CONFIRM_THRESHOLD = 200;

const containerRef = ref<HTMLElement | null>(null);
const rows = computed(() => tree.flatRows.value);

const rowVirtualizer = useVirtualizer({
  count: rows.value.length,
  getScrollElement: () => containerRef.value,
  estimateSize: () => 32,
  overscan: 10,
});

watch(
  () => rows.value.length,
  async (count) => {
    rowVirtualizer.value.setOptions({ ...rowVirtualizer.value.options, count });
    await nextTick();
    if (containerRef.value) rowVirtualizer.value.measure();
  },
  { immediate: true },
);

const virtualRows = computed(() => rowVirtualizer.value.getVirtualItems());
const totalSize = computed(() => rowVirtualizer.value.getTotalSize());

function rowAt(index: number) {
  return rows.value[index];
}

const status = computed(() => tree.rootsStatus.value);

const filteredCount = computed(() => tree.filteredRoots.value.length);

/** 折叠的房间也能直接点眼睛，所有可见行取数失败时都要提供重试入口。 */
const nodeErrors = computed(() => {
  const out: { id: string; label: string; message: string }[] = [];
  for (const { id } of rows.value) {
    const message = tree.nodeError(id);
    if (!message) continue;
    const node = tree.nodesById.value[id];
    out.push({ id, label: node?.name ?? id, message });
  }
  return out;
});

watch(
  () => props.active ?? true,
  async (active) => {
    if (!active) return;
    void tree.loadRoots();
    // v-show 切回来：隐藏期间容器尺寸为 0，虚拟列表要重新量一次
    await nextTick();
    if (containerRef.value) rowVirtualizer.value.measure();
  },
  { immediate: true },
);

function refreshRoots() {
  tree.reset();
  void tree.loadRoots(true);
}

// 「取最新」（GETWORK，2026-11-12）之后：这一轮树或模型有变化、而房间清单已经取过时，房间树整棵重取
// （房间树没有逐层对账：展开的房间会收起）。页签不在前台就只清掉，切回来时自然取到新的。
const offGetWorkRooms = registerGetWorkDerived({
  name: '房间树',
  run: ({ changed }) => {
    if (!changed || status.value.status === 'idle') return;
    tree.reset();
    if (props.active ?? true) void tree.loadRoots(true);
  },
});
onUnmounted(offGetWorkRooms);
onUnmounted(tree.reset);

function onSearchInput(ev: Event) {
  tree.setFilter((ev.target as HTMLInputElement).value);
}

function onHideEmptyChange(ev: Event) {
  tree.setHideEmpty((ev.target as HTMLInputElement).checked);
}

function onBuildingFilterChange(ev: Event) {
  const value = (ev.target as HTMLSelectElement).value;
  tree.setBuildingFilter(value || null);
}

function onFloorFilterChange(ev: Event) {
  const value = (ev.target as HTMLSelectElement).value;
  tree.setFloorFilter(value || null);
}

const TUBE_NOT_LOADED_MESSAGE = '请先加载所属管道，再切换直段显隐';

/** 眼睛：构件 / 分组按 refno 走；直段行逐段（T4）——对象没装进来时提示先加载所属 BRAN，勾选不变。 */
async function onToggleVisible(id: string, visible: boolean) {
  const result = await tree.setVisible(id, visible);
  if (result === 'tube-not-loaded') emitToast({ message: TUBE_NOT_LOADED_MESSAGE, level: 'info' });
}

/** 树内点选写全局选中时置位：下面的联动 watch 见到它就不再反过来展开 / 滚动（与 PDMS 树的 `internalTreeSelection` 同法）。 */
let internalSelection = false;

function publishSelection(refno: string) {
  if (selection.selectedRefno.value !== refno) internalSelection = true;
  setGlobalSelectedRefno(refno);
}

function onSelect(index: number, ev: MouseEvent) {
  if (ev.button === 2 && tree.selectedIds.value.size > 1 && tree.isRowSelected(rows.value[index]?.id ?? '')) return;
  const refno = tree.selectByRowIndex(index, ev);
  if (refno) publishSelection(refno);
}

/**
 * 外部选中联动（收口计划 P3-b，D5）：查看器 / 抽屉 / PDMS 树里选中一个构件，若它在页签里**已经取过树的房**下，展开到它、选中并滚到可见；
 * 只在页签在前台时做，不为它去拉没展开的房。
 */
let revealSeq = 0;
watch(
  () => [selection.selectedRefno.value, props.active ?? true] as const,
  async ([refno, active]) => {
    if (internalSelection) {
      internalSelection = false;
      return;
    }
    if (!active || !refno) return;
    const hit = tree.revealRefno(refno);
    if (!hit || hit.index < 0) return;
    const seq = ++revealSeq;
    await nextTick();
    if (seq !== revealSeq || !containerRef.value) return;
    rowVirtualizer.value.measure();
    rowVirtualizer.value.scrollToIndex(hit.index, { align: 'center' });
  },
);

// ---- 右键菜单 ----
const contextMenuOpen = ref(false);
const contextMenuPos = ref({ x: 0, y: 0 });
const contextMenuRef = ref<HTMLElement | null>(null);
const contextNodeId = ref<string | null>(null);
const contextNode = computed(() => (contextNodeId.value ? tree.nodesById.value[contextNodeId.value] ?? null : null));
const contextRefnoCount = computed(() => contextNode.value?.count ?? null);
const contextIsElementOrUnit = computed(() => contextNode.value?.kind === 'element' || contextNode.value?.kind === 'unit');
const contextIsTube = computed(() => contextNode.value?.kind === 'tube');
const contextIsGroupContainer = computed(() => contextNode.value?.kind === 'building' || contextNode.value?.kind === 'floor');

// 房间、专业和直段行都没有独立标注身份。不要把它们展开成一批无法预期的对象。
const roomMbdInputs = computed(() => {
  const ids = new Set<string>();
  for (const key of tree.selectedIds.value) {
    const node = tree.nodesById.value[key];
    if (!node || (node.kind !== 'unit' && node.kind !== 'element')) continue;
    const refno = toRefnoKey(node.refno);
    if (/^\d+_\d+$/.test(refno) && isMbdAnnotatableNoun(node.type)) ids.add(refno);
  }
  return [...ids];
});

function addRoomMbdSelection() {
  if (!appendMbdSelection(roomMbdInputs.value)) {
    emitToast({ level: 'warning', message: '选择集过大，请减少对象后重试。' });
    return;
  }
  ensurePanelAndActivate('dimension');
  closeContextMenu();
}

function isGroupContainerRow(id: string): boolean {
  const kind = tree.nodesById.value[id]?.kind;
  return kind === 'building' || kind === 'floor';
}

function rowTag(id: string): string | undefined {
  if (tree.nodeError(id)) return '明细未取全';
  const kind = tree.nodesById.value[id]?.kind;
  if (kind === 'building') return '厂房';
  if (kind === 'floor') return '楼层';
  return undefined;
}

function rowTitle(id: string): string | undefined {
  const error = tree.nodeError(id);
  if (error) return error;
  const node = tree.nodesById.value[id];
  if (!node) return undefined;
  if (node.kind === 'room' || node.kind === 'tube' || node.kind === 'building' || node.kind === 'floor') {
    return node.title;
  }
  return undefined;
}

function toggleContextGroupExpand() {
  const id = contextNodeId.value;
  closeContextMenu();
  if (id) tree.toggleExpand(id);
}

function clamp(x: number, y: number, width: number, height: number) {
  const margin = 8;
  return {
    x: Math.min(Math.max(margin, x), Math.max(margin, window.innerWidth - width - margin)),
    y: Math.min(Math.max(margin, y), Math.max(margin, window.innerHeight - height - margin)),
  };
}

function openContextMenu(nodeId: string, ev: MouseEvent) {
  ev.preventDefault();
  ev.stopPropagation();
  contextNodeId.value = nodeId;
  contextMenuPos.value = clamp(ev.clientX, ev.clientY, 176, 300);
  contextMenuOpen.value = true;
  void nextTick(() => {
    const rect = contextMenuRef.value?.getBoundingClientRect();
    if (rect) contextMenuPos.value = clamp(contextMenuPos.value.x, contextMenuPos.value.y, rect.width || 176, rect.height || 300);
  });
}

function closeContextMenu() {
  contextMenuOpen.value = false;
  contextNodeId.value = null;
}

function onGlobalMouseDown(ev: MouseEvent) {
  const target = ev.target as HTMLElement;
  if (target.closest('[data-room-tree-context-menu="true"]')) return;
  closeContextMenu();
}

onMounted(() => window.addEventListener('mousedown', onGlobalMouseDown));
onUnmounted(() => window.removeEventListener('mousedown', onGlobalMouseDown));

async function focusNode() {
  const id = contextNodeId.value;
  closeContextMenu();
  if (!id) return;
  const ok = await tree.flyTo(id);
  if (!ok && !tree.nodeError(id)) emitToast({ message: '请先加载模型，再定位', level: 'info' });
}

function isolateNode() {
  const id = contextNodeId.value;
  closeContextMenu();
  if (id) void tree.isolateXray(id);
}

function clearXray() {
  closeContextMenu();
  tree.clearXray();
}

function showNode() {
  const id = contextNodeId.value;
  closeContextMenu();
  if (id) void onToggleVisible(id, true);
}

function hideNode() {
  const id = contextNodeId.value;
  closeContextMenu();
  if (id) void onToggleVisible(id, false);
}

/** 「加载模型」：节点下全部构件经数据源 ensure → records 进查看器并飞过去；> 200 个先确认。 */
async function loadNodeModels() {
  const id = contextNodeId.value;
  const label = contextNode.value?.name ?? '';
  closeContextMenu();
  if (!id) return;
  const refnos = await tree.collectRefnos(id);
  if (refnos.length === 0) {
    if (!tree.nodeError(id)) emitToast({ message: '该节点下没有构件', level: 'info' });
    return;
  }
  if (refnos.length > LARGE_BATCH_LOAD_CONFIRM_THRESHOLD) {
    const ok = await confirmDialog.open({
      title: '加载数量较多',
      message: `将加载 ${label} 下的 ${refnos.length} 个模型，可能需要几分钟。继续加载吗？`,
      confirmText: `加载 ${refnos.length} 个`,
    });
    if (!ok) return;
  }
  const result = await showModelByRefnosWithAck({ refnos, flyTo: true, timeoutMs: 120_000, ensureViewerReady: true });
  if (result.error) {
    emitToast({ message: modelOperationError(result.error, '模型加载失败'), level: 'error' });
  } else if (result.fail.length > 0) {
    emitToast({ message: `已加载 ${result.ok.length} 个，失败 ${result.fail.length} 个。${modelOperationError(result.fail[0]?.error, '请重试')}`, level: 'warning' });
  }
}

function viewProperties() {
  const node = contextNode.value;
  closeContextMenu();
  // 直段行没有 refno：看它所属 BRAN 的属性
  const refno = node?.refno ?? node?.tube?.unitRefno;
  if (refno) {
    publishSelection(refno);
    ensurePanelAndActivate('properties');
  }
}

/** 「查看关联房间」（plant-ui 对应入口）：直段行看它所属 BRAN 的归属。 */
function viewRoomInfo() {
  const node = contextNode.value;
  closeContextMenu();
  const refno = node?.refno ?? node?.tube?.unitRefno;
  if (refno) {
    publishSelection(refno);
    openRoomInfo(refno);
  }
}

/** 外部（关联房间浮窗「在『房间』页签查看全部」）定位一间房：取树、展开、滚到可见；不在册 / 取树失败回 false。 */
async function revealRoom(roomRefno: string): Promise<boolean> {
  const hit = await tree.revealRoom(roomRefno);
  if (!hit || hit.index < 0) return false;
  await nextTick();
  rowVirtualizer.value.measure();
  rowVirtualizer.value.scrollToIndex(hit.index, { align: 'center' });
  return true;
}

defineExpose({ revealRoom });
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="room-tree-panel">
    <div class="border-b border-border/60 px-3 py-2">
      <div class="relative flex items-center gap-1">
        <Search class="pointer-events-none absolute left-2 h-3.5 w-3.5 text-muted-foreground" />
        <input class="h-8 w-full rounded-md border border-input bg-background pl-7 pr-7 text-sm"
          placeholder="搜索厂房、楼层或房间"
          aria-label="搜索厂房、楼层、房间号或名称"
          :value="tree.filterText.value"
          data-testid="room-tree-search"
          @input="onSearchInput" />
        <button v-if="tree.filterText.value"
          type="button"
          class="absolute right-9 inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
          title="清空搜索"
          @click="tree.setFilter('')">
          <X class="h-3.5 w-3.5" />
        </button>
        <button type="button"
          class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          title="刷新房间列表"
          data-testid="room-tree-refresh"
          @click="refreshRoots">
          <RefreshCw class="h-3.5 w-3.5" />
        </button>
      </div>
      <div class="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]" data-testid="room-tree-filters">
        <label class="inline-flex cursor-pointer select-none items-center gap-1 text-muted-foreground hover:text-foreground"
          title="隐藏无边界面板或无构件的房间">
          <input type="checkbox"
            class="h-3.5 w-3.5 rounded border-input accent-primary"
            :checked="tree.hideEmpty.value"
            data-testid="room-tree-hide-empty"
            @change="onHideEmptyChange" />
          <span>隐藏空房间</span>
        </label>
        <template v-if="tree.availableBuildings.value.length > 0">
          <select class="h-6 rounded border border-input bg-background px-1.5 text-[11px] text-foreground"
            :value="tree.buildingFilter.value ?? ''"
            aria-label="筛选厂房"
            data-testid="room-tree-building-filter"
            @change="onBuildingFilterChange">
            <option value="">全部厂房</option>
            <option v-for="building in tree.availableBuildings.value" :key="building" :value="building">
              {{ building }}
            </option>
          </select>
          <select class="h-6 rounded border border-input bg-background px-1.5 text-[11px] text-foreground"
            :value="tree.floorFilter.value ?? ''"
            aria-label="筛选楼层"
            data-testid="room-tree-floor-filter"
            @change="onFloorFilterChange">
            <option value="">全部楼层</option>
            <option v-for="floor in tree.availableFloors.value" :key="floor" :value="floor">
              {{ floor }}
            </option>
          </select>
        </template>
        <button v-if="tree.hasActiveFilters.value"
          type="button"
          class="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
          data-testid="room-tree-clear-filters"
          @click="tree.clearFilters()">
          重置
        </button>
      </div>
      <div class="mt-1 text-[11px] text-muted-foreground" data-testid="room-tree-status">
        <span v-if="status.status === 'loading'" class="inline-flex items-center gap-1"><LoaderCircle class="h-3 w-3 animate-spin" /> 正在加载房间…</span>
        <span v-else-if="status.status === 'ready'">
          {{ filteredCount === status.total ? `在册 ${status.total} 间房` : `匹配 ${filteredCount} / ${status.total} 间房` }}
          <span v-if="status.reason" class="text-warning"> · {{ status.reason }}</span>
        </span>
        <span v-else-if="status.status === 'unavailable'" class="text-warning">{{ status.reason }}</span>
        <span v-else-if="status.status === 'error'" class="text-destructive">{{ status.reason }}</span>
      </div>
      <div v-if="nodeErrors.length" class="mt-1 max-h-28 space-y-1 overflow-auto" role="alert" data-testid="room-tree-node-errors">
        <div v-for="item in nodeErrors" :key="item.id" class="flex items-start gap-2 text-xs leading-5">
          <span class="min-w-0 flex-1 break-words text-destructive">{{ item.label }}：{{ item.message }}</span>
          <button type="button" class="shrink-0 rounded px-1 text-brand hover:underline focus-visible:ring-2"
            :disabled="tree.isNodeLoading(item.id)" :aria-label="`重新读取 ${item.label} 的明细`"
            data-testid="room-tree-retry" @click="tree.collectRefnos(item.id)">
            重试
          </button>
        </div>
      </div>
    </div>

    <div ref="containerRef"
      class="relative min-h-0 flex-1 overflow-auto rounded-md border border-border bg-background p-2"
      data-testid="room-tree-body">
      <div v-if="status.status === 'ready' && rows.length === 0" class="px-2 py-6 text-center text-xs text-muted-foreground">
        没有匹配的房间
      </div>
      <div class="relative w-full" :style="{ height: `${totalSize}px` }">
        <div v-for="vr in virtualRows"
          :key="String(vr.key)"
          class="absolute left-0 top-0 w-full"
          :style="{ transform: `translateY(${vr.start}px)` }">
          <ModelTreeRow v-if="rowAt(vr.index)"
            :row="rowAt(vr.index)!"
            :index="vr.index"
            :expanded="tree.isRowExpanded(rowAt(vr.index)!.id)"
            :selected="tree.isRowSelected(rowAt(vr.index)!.id)"
            :check-state="tree.getCheckState(rowAt(vr.index)!.id)"
            :loading="tree.isNodeLoading(rowAt(vr.index)!.id)"
            :tag="rowTag(rowAt(vr.index)!.id)"
            :hide-eye="isGroupContainerRow(rowAt(vr.index)!.id)"
            :row-title="rowTitle(rowAt(vr.index)!.id)"
            @toggle-expand="tree.toggleExpand"
            @toggle-visible="onToggleVisible"
            @select="onSelect"
            @context="openContextMenu" />
        </div>
      </div>
    </div>

    <Teleport to="body">
      <div v-if="contextMenuOpen"
        ref="contextMenuRef"
        data-room-tree-context-menu="true"
        :class="cn('fixed z-[9999] w-44 rounded-md border border-border bg-background p-1 shadow-md')"
        :style="{ left: `${contextMenuPos.x}px`, top: `${contextMenuPos.y}px` }">
        <template v-if="contextIsGroupContainer">
          <button type="button" class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted" @click="toggleContextGroupExpand">
            {{ contextNodeId && tree.isRowExpanded(contextNodeId) ? '折叠' : '展开' }}
          </button>
        </template>
        <template v-else>
          <button type="button" class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted" @click="focusNode">聚焦</button>
          <!-- 直段行（方案 B）：聚焦 + 逐段显 / 隐（T4，只动那一段直管对象）+ 查看所属 BRAN 的属性；隔离 / 加载是单元级的事，去单元行 -->
          <template v-if="!contextIsTube">
            <button type="button" class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted" @click="isolateNode">隔离（淡化其他构件）</button>
            <button type="button" class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted" @click="clearXray">取消隔离</button>
          </template>
          <div class="my-1 h-px bg-border" />
          <button type="button" class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted" @click="showNode">显示</button>
          <button type="button" class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted" @click="hideNode">隐藏</button>
          <template v-if="!contextIsTube">
            <button type="button"
              class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
              data-testid="room-tree-load-models"
              @click="loadNodeModels">
              加载模型{{ contextRefnoCount !== null ? `（${contextRefnoCount} 个构件）` : '' }}
            </button>
          </template>
          <button v-if="contextIsElementOrUnit && roomMbdInputs.length"
            type="button" class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
            data-testid="room-tree-add-mbd-selection" @click="addRoomMbdSelection">
            加入已选标注对象（{{ roomMbdInputs.length }}）
          </button>
          <template v-if="contextIsElementOrUnit || contextIsTube">
            <div class="my-1 h-px bg-border" />
            <button type="button"
              class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
              data-testid="room-tree-view-rooms"
              @click="viewRoomInfo">
              查看关联房间
            </button>
            <button type="button" class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted" @click="viewProperties">查看属性</button>
          </template>
        </template>
      </div>
    </Teleport>
  </div>
</template>
