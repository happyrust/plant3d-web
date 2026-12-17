<script setup lang="ts">
/**
 * 模型树「PBS」页签（gen-model 计划 `2026-11-25-pbs-tree` Phase 6）：服务端 PBS 树逐层懒加载，状态在 `usePbsTree`。
 * 行沿用 `ModelTreeRow`，交互与房间树同手势：眼睛显示 / 隐藏（点亮时把节点下的构件装进场景）、单击 / Ctrl / Shift 选中（场景高亮，
 * 构件行设全局选中）、右键（聚焦 · 隔离 · 显示 / 隐藏 · 加载模型 · 查看关联房间 / 所属房间 · 查看属性）；
 * 行尾是子树里的构件数。别处选中构件时沿祖先链展开到它。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';

import { useVirtualizer } from '@tanstack/vue-virtual';
import { LoaderCircle, RefreshCw, Search, X } from 'lucide-vue-next';

import type { FlatRow } from '@/composables/useModelTree';
import type { PbsTreeRow } from '@/composables/usePbsTree';
import type { DtxCompatViewer } from '@/viewer/dtx/DtxCompatViewer';

import ModelTreeRow from '@/components/model-tree/ModelTreeRow.vue';
import { useConfirmDialogStore } from '@/composables/useConfirmDialogStore';
import { ensurePanelAndActivate } from '@/composables/useDockApi';
import { useGenModelV1Health } from '@/composables/useGenModelV1Health';
import { PBS_STAGE_LABELS } from '@/composables/usePbsRebuild';
import { pbsRowCountLabel, pbsSubtreeElementCount, usePbsTree } from '@/composables/usePbsTree';
import { openRoomInfo, useRoomInfo } from '@/composables/useRoomInfo';
import { setGlobalSelectedRefno, useSelectionStore } from '@/composables/useSelectionStore';
import { showModelByRefnosWithAck } from '@/composables/useViewerContext';
import { cn } from '@/lib/utils';
import { emitToast } from '@/ribbon/toastBus';
import { modelOperationError } from '@/utils/modelOperationError';

const props = defineProps<{
  viewer?: DtxCompatViewer | null;
  /** 页签是否在前台：第一次到前台才取根，切走时停掉重建中的轮询 */
  active?: boolean;
}>();

const viewerRef = computed(() => props.viewer ?? null);
const tree = usePbsTree({ viewer: viewerRef });
const health = useGenModelV1Health();
const roomInfo = useRoomInfo();
const confirmDialog = useConfirmDialogStore();
const selection = useSelectionStore();

/** 一次显示 / 加载超过这个数先确认（与房间树「加载模型」同阈值） */
const LARGE_BATCH_LOAD_CONFIRM_THRESHOLD = 200;
/** PBS 树深到十几层：每层缩进窄一点，行至少留这么宽放展开钮、名字、小标和行尾，放不下就横向滚动，名字不被挤没 */
const PBS_INDENT_PX = 14;
const PBS_ROW_MIN_CONTENT_PX = 240;

const containerRef = ref<HTMLElement | null>(null);
const rows = computed(() => tree.flatRows.value);
const status = computed(() => tree.status.value);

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

function rowAt(index: number): PbsTreeRow | undefined {
  return rows.value[index];
}

watch(
  () => props.active ?? true,
  async (active) => {
    tree.setActive(active);
    if (!active) return;
    // v-show 切回来：隐藏期间容器尺寸为 0，虚拟列表要重新量一次
    await nextTick();
    if (containerRef.value) rowVirtualizer.value.measure();
  },
  { immediate: true },
);

onUnmounted(() => tree.dispose());

/** 树是空的时候说清楚为什么：搜不到 / 从没生成 / 上次重建没成（读最近一次 `/health.pbs`）。 */
const emptyText = computed(() => {
  if (status.value !== 'ready' || rows.value.length > 0) return '';
  if (tree.filter.value.trim()) return '已展开的节点中无匹配项';
  const receipt = health.state.raw?.pbs?.reinit ?? null;
  if (!receipt) return '请在“部署状态 → PBS 树”中重建。';
  if (receipt.status === 'failed') {
    const stage = PBS_STAGE_LABELS[receipt.failed_stage ?? receipt.stage];
    const cause = modelOperationError(receipt.error, '');
    return `上次重建失败${stage ? `（${stage}）` : ''}${cause ? `，${cause}` : ''}`;
  }
  return '暂无节点';
});

/** 展开过、取一层失败的节点：一句原因列在树上方（同房间树） */
const nodeErrors = computed(() => rows.value
  .filter((row) => row.error)
  .map((row) => ({ id: row.id, label: row.node.name || row.id, message: modelOperationError(row.error, '节点加载失败') })));

function refresh(): void {
  void tree.loadRoots(true);
}

function onSearchInput(ev: Event): void {
  tree.setFilter((ev.target as HTMLInputElement).value);
}

/** 构件行带类型（行组件按 PDMS 树的规矩画成「BRAN 名字」并配图标）；房间的 FRMW 是内部类型，不带，靠「房间」小标。 */
function flatRowOf(row: PbsTreeRow): FlatRow {
  return {
    id: row.id,
    ...(row.node.refno ? { refno: row.node.refno } : {}),
    name: row.node.name || row.id,
    type: row.node.kind === 'element' ? row.node.noun ?? '' : '',
    depth: row.depth,
    hasChildren: row.expandable,
  };
}

function tagOf(row: PbsTreeRow): string | undefined {
  return row.node.kind === 'room' ? '房间' : undefined;
}

function rowTitle(row: PbsTreeRow): string {
  const parts = [row.node.name || row.id];
  if (row.node.refno) parts.push(row.node.refno);
  if (row.expandable) parts.push(`${row.node.childrenCount} 个子节点`);
  if (row.expandable && row.node.elementCount !== null) parts.push(`${row.node.elementCount} 个构件`);
  return parts.join(' · ');
}

function labelOf(id: string): string {
  return tree.nodesById.value[id]?.name || id;
}

function failureText(error: unknown): string {
  return modelOperationError(error, '无法获取构件清单');
}

async function confirmLargeLoad(count: number, action: string, label: string): Promise<boolean> {
  if (count <= LARGE_BATCH_LOAD_CONFIRM_THRESHOLD) return true;
  return confirmDialog.open({
    title: '加载数量较多',
    message: `${action}“${label}”将加载 ${count} 个模型，可能需要几分钟。继续吗？`,
    confirmText: `加载 ${count} 个`,
  });
}

// ---- 选中 ----

/** 树内点选写全局选中时置位：下面的联动 watch 见到它就不再反过来展开 / 滚动（与房间树同法）。 */
let internalSelection = false;

function publishSelection(refno: string): void {
  if (selection.selectedRefno.value !== refno) internalSelection = true;
  setGlobalSelectedRefno(refno);
}

function onSelect(index: number, ev: MouseEvent): void {
  const node = tree.selectByRowIndex(index, ev);
  if (node?.kind === 'element' && node.refno) publishSelection(node.refno);
}

/** 别处（查看器 / 其它页签 / 面板）选中构件：页签在前台时沿祖先链展开到它、选中并滚到可见。 */
let revealSeq = 0;
watch(
  () => [selection.selectedRefno.value, props.active ?? true] as const,
  async ([refno, active]) => {
    if (internalSelection) {
      internalSelection = false;
      return;
    }
    if (!active || !refno) return;
    const seq = ++revealSeq;
    const id = await tree.revealRefno(refno).catch(() => null);
    if (!id || seq !== revealSeq) return;
    await nextTick();
    const index = rows.value.findIndex((row) => row.id === id);
    if (index < 0 || !containerRef.value) return;
    rowVirtualizer.value.measure();
    rowVirtualizer.value.scrollToIndex(index, { align: 'center' });
  },
);

// ---- 眼睛 ----

/** 显示：节点下的构件超过阈值先确认；隐藏不问。 */
async function onToggleVisible(id: string, visible: boolean): Promise<void> {
  try {
    if (visible) {
      const refnos = await tree.collectRefnos(id);
      if (!(await confirmLargeLoad(refnos.length, '显示', labelOf(id)))) return;
    }
    await tree.setVisible(id, visible);
  } catch (error) {
    emitToast({ message: failureText(error), level: 'error' });
  }
}

// ---- 右键菜单 ----
const contextMenuOpen = ref(false);
const contextMenuPos = ref({ x: 0, y: 0 });
const contextMenuRef = ref<HTMLElement | null>(null);
const contextNodeId = ref<string | null>(null);
const contextNode = computed(() => (contextNodeId.value ? tree.nodesById.value[contextNodeId.value] ?? null : null));
const contextCount = computed(() => (contextNode.value ? pbsSubtreeElementCount(contextNode.value) : null));

function clamp(x: number, y: number, width: number, height: number) {
  const margin = 8;
  return {
    x: Math.min(Math.max(margin, x), Math.max(margin, window.innerWidth - width - margin)),
    y: Math.min(Math.max(margin, y), Math.max(margin, window.innerHeight - height - margin)),
  };
}

function openContextMenu(id: string, ev: MouseEvent): void {
  ev.preventDefault();
  ev.stopPropagation();
  contextNodeId.value = id;
  contextMenuPos.value = clamp(ev.clientX, ev.clientY, 176, 300);
  contextMenuOpen.value = true;
  void nextTick(() => {
    const rect = contextMenuRef.value?.getBoundingClientRect();
    if (rect) contextMenuPos.value = clamp(contextMenuPos.value.x, contextMenuPos.value.y, rect.width || 176, rect.height || 300);
  });
}

function closeContextMenu(): void {
  contextMenuOpen.value = false;
  contextNodeId.value = null;
}

function onGlobalMouseDown(ev: MouseEvent): void {
  if ((ev.target as HTMLElement).closest('[data-pbs-tree-context-menu="true"]')) return;
  closeContextMenu();
}

onMounted(() => window.addEventListener('mousedown', onGlobalMouseDown));
onUnmounted(() => window.removeEventListener('mousedown', onGlobalMouseDown));

/** 右键动作先取节点再关菜单：`closeContextMenu()` 会把 `contextNodeId` 清成 null。 */
function takeContextNode() {
  const node = contextNode.value;
  closeContextMenu();
  return node;
}

async function focusNode(): Promise<void> {
  const node = takeContextNode();
  if (!node) return;
  try {
    const ok = await tree.flyTo(node.id);
    if (!ok) emitToast({ message: '请先加载模型，再定位', level: 'info' });
  } catch (error) {
    emitToast({ message: failureText(error), level: 'error' });
  }
}

async function isolateNode(): Promise<void> {
  const node = takeContextNode();
  if (!node) return;
  try {
    await tree.isolate(node.id);
  } catch (error) {
    emitToast({ message: failureText(error), level: 'error' });
  }
}

function clearIsolation(): void {
  closeContextMenu();
  tree.clearIsolation();
}

function showNode(): void {
  const node = takeContextNode();
  if (node) void onToggleVisible(node.id, true);
}

function hideNode(): void {
  const node = takeContextNode();
  if (node) void onToggleVisible(node.id, false);
}

/** 「加载模型」：节点下全部构件装进场景并飞过去（与房间树同一条链）；超过阈值先确认。 */
async function loadNodeModels(): Promise<void> {
  const node = takeContextNode();
  if (!node) return;
  let refnos: string[];
  try {
    refnos = await tree.collectRefnos(node.id);
  } catch (error) {
    emitToast({ message: failureText(error), level: 'error' });
    return;
  }
  if (refnos.length === 0) {
    emitToast({ message: '该节点下没有构件', level: 'info' });
    return;
  }
  if (!(await confirmLargeLoad(refnos.length, '加载模型', node.name || node.id))) return;
  const result = await showModelByRefnosWithAck({ refnos, flyTo: true, timeoutMs: 120_000, ensureViewerReady: true });
  if (result.error) {
    emitToast({ message: modelOperationError(result.error, '模型加载失败'), level: 'error' });
  } else if (result.fail.length > 0) {
    emitToast({ message: `已加载 ${result.ok.length} 个，失败 ${result.fail.length} 个。${modelOperationError(result.fail[0]?.error, '请重试')}`, level: 'warning' });
  }
}

/** 构件行：打开关联房间浮窗（房间归属以空间计算为准，不看 PBS 挂在哪）。 */
function viewRoomInfo(): void {
  const refno = takeContextNode()?.refno;
  if (!refno) return;
  publishSelection(refno);
  openRoomInfo(refno);
}

function viewProperties(): void {
  const refno = takeContextNode()?.refno;
  if (!refno) return;
  publishSelection(refno);
  ensurePanelAndActivate('properties');
}

/** 房间行：切到「房间」页签展开这间房。 */
function viewOwningRoom(): void {
  const refno = takeContextNode()?.refno;
  if (refno) roomInfo.viewInRoomTab(refno);
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="pbs-tree-panel">
    <div class="border-b border-border/60 px-3 py-2">
      <div class="relative flex items-center gap-1">
        <Search class="pointer-events-none absolute left-2 h-3.5 w-3.5 text-muted-foreground" />
        <input class="h-8 w-full rounded-md border border-input bg-background pl-7 pr-7 text-sm"
          placeholder="搜索已展开的节点"
          :value="tree.filter.value"
          data-testid="pbs-tree-search"
          @input="onSearchInput" />
        <button v-if="tree.filter.value"
          type="button"
          class="absolute right-9 inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
          title="清空搜索"
          @click="tree.setFilter('')">
          <X class="h-3.5 w-3.5" />
        </button>
        <button type="button"
          class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          title="刷新工程结构"
          data-testid="pbs-tree-refresh"
          @click="refresh">
          <RefreshCw class="h-3.5 w-3.5" />
        </button>
      </div>
      <div class="mt-1 text-[11px] text-muted-foreground" data-testid="pbs-tree-status">
        <span v-if="status === 'loading'" class="inline-flex items-center gap-1"><LoaderCircle class="h-3 w-3 animate-spin" /> 正在加载工程结构…</span>
        <span v-else-if="status === 'rebuilding'" class="inline-flex items-center gap-1 text-warning" data-testid="pbs-tree-rebuilding">
          <LoaderCircle class="h-3 w-3 animate-spin" /> 正在重建，完成后自动刷新
        </span>
        <span v-else-if="status === 'error'" class="text-destructive">{{ modelOperationError(tree.rootsError.value, '工程结构加载失败') }}</span>
        <span v-else-if="status === 'ready'">右键可聚焦、隔离或加载模型</span>
      </div>
      <div v-if="nodeErrors.length > 0" class="mt-1 space-y-0.5" data-testid="pbs-tree-node-errors">
        <div v-for="item in nodeErrors" :key="item.id" class="truncate text-[11px] text-destructive" :title="`${item.label}：${item.message}`">
          {{ item.label }}：{{ item.message }}（收起再展开重试）
        </div>
      </div>
    </div>

    <div ref="containerRef"
      class="relative min-h-0 flex-1 overflow-auto rounded-md border border-border bg-background p-2"
      data-testid="pbs-tree-body">
      <div v-if="emptyText" class="px-2 py-6 text-center text-xs text-muted-foreground" data-testid="pbs-tree-empty">
        {{ emptyText }}
      </div>
      <div class="relative w-full" :style="{ height: `${totalSize}px` }">
        <div v-for="vr in virtualRows"
          :key="String(vr.key)"
          class="absolute left-0 top-0 w-full"
          :style="{
            transform: `translateY(${vr.start}px)`,
            minWidth: `${(rowAt(vr.index)?.depth ?? 0) * PBS_INDENT_PX + PBS_ROW_MIN_CONTENT_PX}px`,
          }">
          <div v-if="rowAt(vr.index)" :data-testid="`pbs-tree-row-${rowAt(vr.index)!.id}`">
            <ModelTreeRow :row="flatRowOf(rowAt(vr.index)!)"
              :index="vr.index"
              :indent="PBS_INDENT_PX"
              :expanded="rowAt(vr.index)!.expanded"
              :selected="tree.isRowSelected(rowAt(vr.index)!.id)"
              :check-state="tree.getCheckState(rowAt(vr.index)!.id)"
              :loading="rowAt(vr.index)!.loading"
              :row-title="rowTitle(rowAt(vr.index)!)"
              :tag="tagOf(rowAt(vr.index)!)"
              :trailing="rowAt(vr.index)!.expandable ? pbsRowCountLabel(rowAt(vr.index)!.node) : undefined"
              @toggle-expand="tree.toggleExpand"
              @toggle-visible="onToggleVisible"
              @select="onSelect"
              @context="openContextMenu" />
          </div>
        </div>
      </div>
    </div>

    <Teleport to="body">
      <div v-if="contextMenuOpen"
        ref="contextMenuRef"
        data-pbs-tree-context-menu="true"
        :class="cn('fixed z-[9999] w-44 rounded-md border border-border bg-background p-1 shadow-md')"
        :style="{ left: `${contextMenuPos.x}px`, top: `${contextMenuPos.y}px` }">
        <button type="button" class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted" data-testid="pbs-tree-focus" @click="focusNode">聚焦</button>
        <button type="button" class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted" data-testid="pbs-tree-isolate" @click="isolateNode">隔离（淡化其他构件）</button>
        <button type="button" class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted" data-testid="pbs-tree-clear-isolation" @click="clearIsolation">取消隔离</button>
        <div class="my-1 h-px bg-border" />
        <button type="button" class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted" data-testid="pbs-tree-show" @click="showNode">显示</button>
        <button type="button" class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted" data-testid="pbs-tree-hide" @click="hideNode">隐藏</button>
        <button type="button" class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted" data-testid="pbs-tree-load-models" @click="loadNodeModels">
          加载模型{{ contextCount !== null ? `（${contextCount} 个构件）` : '' }}
        </button>
        <template v-if="contextNode?.kind === 'element'">
          <div class="my-1 h-px bg-border" />
          <button type="button" class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted" data-testid="pbs-tree-view-rooms" @click="viewRoomInfo">查看关联房间</button>
          <button type="button" class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted" data-testid="pbs-tree-view-properties" @click="viewProperties">查看属性</button>
        </template>
        <template v-else-if="contextNode?.kind === 'room'">
          <div class="my-1 h-px bg-border" />
          <button type="button" class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted" data-testid="pbs-tree-view-room" @click="viewOwningRoom">查看所属房间</button>
        </template>
      </div>
    </Teleport>
  </div>
</template>
