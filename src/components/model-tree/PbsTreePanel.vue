<script setup lang="ts">
/**
 * 模型树「PBS」页签（gen-model 计划 `2026-11-25-pbs-tree` Phase 6）：服务端 PBS 树逐层懒加载，状态在 `usePbsTree`。
 * 第一版只做浏览与定位：点构件 / 房间行全局选中并飞过去（没装进场景的先加载），点骨架 / 专业行展开收起；
 * 右键只给「定位」与「查看所属房间」。显隐 / 隔离 / 跨层深搜不做：服务端还没有「节点下全部 refno」的预聚合。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';

import { useVirtualizer } from '@tanstack/vue-virtual';
import { ChevronDown, ChevronRight, LoaderCircle, RefreshCw, Search, X } from 'lucide-vue-next';

import type { PbsTreeRow } from '@/composables/usePbsTree';

import { useGenModelV1Health } from '@/composables/useGenModelV1Health';
import { PBS_STAGE_LABELS } from '@/composables/usePbsRebuild';
import { pbsRowCountLabel, usePbsTree } from '@/composables/usePbsTree';
import { openRoomInfo, useRoomInfo } from '@/composables/useRoomInfo';
import { setGlobalSelectedRefno } from '@/composables/useSelectionStore';
import { showModelByRefnosWithAck } from '@/composables/useViewerContext';
import { cn } from '@/lib/utils';
import { emitToast } from '@/ribbon/toastBus';

const props = defineProps<{
  /** 页签是否在前台：第一次到前台才取根，切走时停掉重建中的轮询 */
  active?: boolean;
}>();

const tree = usePbsTree();
const health = useGenModelV1Health();
const roomInfo = useRoomInfo();

const containerRef = ref<HTMLElement | null>(null);
const rows = computed(() => tree.flatRows.value);
const status = computed(() => tree.status.value);

const rowVirtualizer = useVirtualizer({
  count: rows.value.length,
  getScrollElement: () => containerRef.value,
  estimateSize: () => 28,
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
  if (tree.filter.value.trim()) return '已展开的层里没有匹配的节点';
  const receipt = health.state.raw?.pbs?.reinit ?? null;
  if (!receipt) return 'PBS 树还没生成过：到「部署状态 → PBS 树」触发一次重建';
  if (receipt.status === 'failed') {
    const stage = PBS_STAGE_LABELS[receipt.failed_stage ?? receipt.stage] ?? receipt.stage;
    return `PBS 树是空的：上次重建停在「${stage}」${receipt.error ? `（${receipt.error}）` : ''}`;
  }
  return 'PBS 树是空的';
});

function refresh(): void {
  void tree.loadRoots(true);
}

function onSearchInput(ev: Event): void {
  tree.setFilter((ev.target as HTMLInputElement).value);
}

function kindLabel(row: PbsTreeRow): string | null {
  if (row.node.kind === 'room') return '房间';
  if (row.node.kind === 'element') return row.node.noun ?? '构件';
  return null;
}

function rowTitle(row: PbsTreeRow): string {
  const parts = [row.node.name || row.id];
  if (row.node.refno) parts.push(row.node.refno);
  if (row.expandable) parts.push(`${row.node.childrenCount} 个子节点`);
  if (row.expandable && row.node.elementCount !== null) parts.push(`${row.node.elementCount} 个构件`);
  return parts.join(' · ');
}

/** 「定位」：没装进场景的先加载，再飞过去（与房间树「加载模型」同一条链）。 */
async function locate(refno: string): Promise<void> {
  const result = await showModelByRefnosWithAck({ refnos: [refno], flyTo: true, timeoutMs: 60_000, ensureViewerReady: true });
  if (result.error) emitToast({ message: result.error, level: 'error' });
  else if (result.fail.length > 0) emitToast({ message: `定位失败：${result.fail[0]?.error ?? refno}`, level: 'warning' });
}

function onRowClick(row: PbsTreeRow): void {
  tree.select(row.id);
  const refno = row.node.refno;
  if (row.node.kind === 'fixed' || !refno) {
    if (row.expandable) void tree.toggleExpand(row.id);
    return;
  }
  setGlobalSelectedRefno(refno);
  void locate(refno);
}

// ---- 右键菜单 ----
const contextMenuOpen = ref(false);
const contextMenuPos = ref({ x: 0, y: 0 });
const contextRow = ref<PbsTreeRow | null>(null);

function openContextMenu(row: PbsTreeRow, ev: MouseEvent): void {
  ev.preventDefault();
  ev.stopPropagation();
  if (!row.node.refno) return;
  tree.select(row.id);
  contextRow.value = row;
  const margin = 8;
  contextMenuPos.value = {
    x: Math.min(Math.max(margin, ev.clientX), Math.max(margin, window.innerWidth - 176 - margin)),
    y: Math.min(Math.max(margin, ev.clientY), Math.max(margin, window.innerHeight - 96 - margin)),
  };
  contextMenuOpen.value = true;
}

function closeContextMenu(): void {
  contextMenuOpen.value = false;
  contextRow.value = null;
}

function onGlobalMouseDown(ev: MouseEvent): void {
  if ((ev.target as HTMLElement).closest('[data-pbs-tree-context-menu="true"]')) return;
  closeContextMenu();
}

onMounted(() => window.addEventListener('mousedown', onGlobalMouseDown));
onUnmounted(() => window.removeEventListener('mousedown', onGlobalMouseDown));

function locateFromMenu(): void {
  const refno = contextRow.value?.node.refno;
  closeContextMenu();
  if (!refno) return;
  setGlobalSelectedRefno(refno);
  void locate(refno);
}

/** 房间行：切到「房间」页签展开这间房；构件行：打开关联房间浮窗（房间归属以空间计算为准，不看 PBS 挂在哪）。 */
function viewOwningRoom(): void {
  const row = contextRow.value;
  closeContextMenu();
  const refno = row?.node.refno;
  if (!row || !refno) return;
  if (row.node.kind === 'room') {
    roomInfo.viewInRoomTab(refno);
    return;
  }
  setGlobalSelectedRefno(refno);
  openRoomInfo(refno);
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="pbs-tree-panel">
    <div class="border-b border-border/60 px-3 py-2">
      <div class="relative flex items-center gap-1">
        <Search class="pointer-events-none absolute left-2 h-3.5 w-3.5 text-muted-foreground" />
        <input class="h-8 w-full rounded-md border border-input bg-background pl-7 pr-7 text-sm"
          placeholder="按名称过滤已展开的层"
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
          title="重新拉取 PBS 树"
          data-testid="pbs-tree-refresh"
          @click="refresh">
          <RefreshCw class="h-3.5 w-3.5" />
        </button>
      </div>
      <div class="mt-1 text-[11px] text-muted-foreground" data-testid="pbs-tree-status">
        <span v-if="status === 'loading'" class="inline-flex items-center gap-1"><LoaderCircle class="h-3 w-3 animate-spin" /> 正在拉取 PBS 树…</span>
        <span v-else-if="status === 'rebuilding'" class="inline-flex items-center gap-1 text-warning" data-testid="pbs-tree-rebuilding">
          <LoaderCircle class="h-3 w-3 animate-spin" /> 重建中，暂无数据（重建完自动刷新）
        </span>
        <span v-else-if="status === 'error'" class="text-destructive">{{ tree.rootsError.value }}</span>
        <span v-else-if="status === 'ready'">逐层展开；搜索只过滤已展开的层</span>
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
          :style="{ transform: `translateY(${vr.start}px)` }">
          <div v-if="rowAt(vr.index)"
            :class="cn(
              'flex h-7 cursor-pointer select-none items-center gap-1 rounded pr-1 text-sm',
              rowAt(vr.index)!.id === tree.selectedId.value ? 'bg-accent text-accent-foreground' : 'hover:bg-muted',
            )"
            :style="{ paddingLeft: `${rowAt(vr.index)!.depth * 14 + 4}px` }"
            :title="rowTitle(rowAt(vr.index)!)"
            :data-testid="`pbs-tree-row-${rowAt(vr.index)!.id}`"
            @click="onRowClick(rowAt(vr.index)!)"
            @contextmenu="openContextMenu(rowAt(vr.index)!, $event)">
            <button type="button"
              :class="cn(
                'inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted',
                rowAt(vr.index)!.expandable ? '' : 'invisible',
              )"
              @click.stop="tree.toggleExpand(rowAt(vr.index)!.id)">
              <LoaderCircle v-if="rowAt(vr.index)!.loading" class="h-3.5 w-3.5 animate-spin" />
              <ChevronDown v-else-if="rowAt(vr.index)!.expanded" class="h-3.5 w-3.5" />
              <ChevronRight v-else class="h-3.5 w-3.5" />
            </button>
            <span :class="cn('truncate', rowAt(vr.index)!.matched ? 'font-semibold text-foreground' : '')">
              {{ rowAt(vr.index)!.node.name || rowAt(vr.index)!.id }}
            </span>
            <span v-if="kindLabel(rowAt(vr.index)!)" class="shrink-0 rounded bg-muted px-1 text-[10px] text-muted-foreground">
              {{ kindLabel(rowAt(vr.index)!) }}
            </span>
            <span v-if="rowAt(vr.index)!.error" class="shrink-0 text-[10px] text-destructive" :title="rowAt(vr.index)!.error ?? ''">
              取数失败，收起再展开重试
            </span>
            <span v-if="rowAt(vr.index)!.expandable" class="ml-auto shrink-0 text-[10px] text-muted-foreground">
              {{ pbsRowCountLabel(rowAt(vr.index)!.node) }}
            </span>
          </div>
        </div>
      </div>
    </div>

    <Teleport to="body">
      <div v-if="contextMenuOpen"
        data-pbs-tree-context-menu="true"
        :class="cn('fixed z-[9999] w-44 rounded-md border border-border bg-background p-1 shadow-md')"
        :style="{ left: `${contextMenuPos.x}px`, top: `${contextMenuPos.y}px` }">
        <button type="button"
          class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
          data-testid="pbs-tree-locate"
          @click="locateFromMenu">
          定位
        </button>
        <button type="button"
          class="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
          data-testid="pbs-tree-view-room"
          @click="viewOwningRoom">
          查看所属房间
        </button>
      </div>
    </Teleport>
  </div>
</template>
