<script setup lang="ts">
/**
 * 模型树「待删除节点」页签（gen-model #94）：SITE → ZONE → 单元三级，列出已发布到数据中台、之后被删或改了位号、
 * 旧位号还没从中台删掉的交付单元。前两级带计数一次取全，展开 ZONE /「未归属区域」才分页取单元；状态在 `usePendingDeletesTree`。
 * 单元行是改前位号 · 类型 · 原因 · 发生时间（北京时间）。被删的单元在模型里已经没有了，行上不挂眼睛 / 右键模型动作。
 */
import { computed, nextTick, ref, watch } from 'vue';

import { useVirtualizer } from '@tanstack/vue-virtual';
import { ChevronDown, ChevronRight, CircleHelp, LoaderCircle, RefreshCw } from 'lucide-vue-next';

import {
  formatPendingDeleteTime,
  reasonLabel,
  usePendingDeletesTree,
  type PendingDeleteRow,
} from '@/composables/usePendingDeletesTree';
import { getPdmsTypeIconUrl } from '@/lib/pdmsTypeIcon';
import { cn } from '@/lib/utils';

const props = defineProps<{
  /** 页签是否在前台：不在前台不拉数据 */
  active?: boolean;
}>();

const tree = usePendingDeletesTree();

const INDENT_PX = 20;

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

function rowAt(index: number): PendingDeleteRow | undefined {
  return rows.value[index];
}

const status = computed(() => tree.status.value);

/** 取单元失败的分组：一句原因列在树上方 */
const nodeErrors = computed(() => {
  const out: { id: string; label: string; message: string }[] = [];
  for (const id of tree.expandedIds.value) {
    const message = tree.nodeError(id);
    if (!message) continue;
    out.push({ id, label: tree.nodesById.value[id]?.label ?? id, message });
  }
  return out;
});

watch(
  () => props.active ?? true,
  async (active) => {
    if (!active) return;
    void tree.loadTree();
    // v-show 切回来：隐藏期间容器尺寸为 0，虚拟列表要重新量一次
    await nextTick();
    if (containerRef.value) rowVirtualizer.value.measure();
  },
  { immediate: true },
);

function refresh() {
  void tree.reload();
}

function onRowMouseDown(row: PendingDeleteRow) {
  tree.selectRow(row.id);
}

function onRowDoubleClick(row: PendingDeleteRow) {
  if (row.hasChildren) tree.toggleExpand(row.id);
}

function iconUrl(row: PendingDeleteRow): string | undefined {
  if (row.kind === 'site') return getPdmsTypeIconUrl('SITE');
  if (row.kind === 'zone') return getPdmsTypeIconUrl('ZONE');
  if (row.kind === 'unit') return getPdmsTypeIconUrl(row.record?.type);
  return undefined;
}

function reasonClass(reason: string): string {
  return reason === 'renamed'
    ? 'bg-warning-subtle text-warning border-transparent'
    : 'bg-danger-subtle text-danger border-transparent';
}

function timeText(row: PendingDeleteRow): string {
  return formatPendingDeleteTime(row.record?.sesnoTime) ?? '时间未知';
}

function rowTitle(row: PendingDeleteRow): string | undefined {
  const record = row.record;
  if (record) {
    return [
      `位号 ${record.name || '（无名）'}`,
      `类型 ${record.type} · 原因 ${reasonLabel(record.reason)}`,
      `发生 ${timeText(row)}（会话 ${record.sesno}，库 ${record.dbnum}）`,
      `refno ${record.refno.replace('_', '/')}`,
    ].join('\n');
  }
  if (row.kind === 'more') return undefined;
  const deleted = row.deleted ? '（已删除）' : '';
  return `${row.label}${deleted} · 待删除 ${row.count ?? 0} 条`;
}

const statusText = computed(() => {
  const s = status.value;
  if (s.total === 0) return '没有待删除的节点';
  const parts = [`共 ${s.total} 条待删除`, `${s.siteCount} 个 SITE`];
  if (s.unassigned > 0) parts.push(`未归属区域 ${s.unassigned} 条`);
  return parts.join(' · ');
});
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="pending-deletes-panel">
    <div class="border-b border-border/60 px-3 py-2">
      <div class="flex items-center gap-1">
        <div class="min-w-0 flex-1 truncate text-[11px] text-muted-foreground" data-testid="pending-deletes-status">
          <span v-if="status.status === 'loading'" class="inline-flex items-center gap-1"><LoaderCircle class="h-3 w-3 animate-spin" /> 正在拉取待删除节点…</span>
          <span v-else-if="status.status === 'ready'">{{ statusText }}</span>
          <span v-else-if="status.status === 'error'" class="text-destructive" :title="status.reason ?? undefined">取数失败：{{ status.reason }}</span>
        </div>
        <button type="button"
          class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          title="重新拉取待删除节点"
          data-testid="pending-deletes-refresh"
          @click="refresh">
          <RefreshCw class="h-3.5 w-3.5" />
        </button>
      </div>
      <div class="mt-0.5 text-[11px] text-muted-foreground">
        已发布到数据中台、之后被删或改了位号的交付单元，旧位号待从中台删除 · 展开 SITE → ZONE → 单元
      </div>
      <div v-if="nodeErrors.length > 0" class="mt-1 space-y-0.5" data-testid="pending-deletes-node-errors">
        <div v-for="item in nodeErrors" :key="item.id" class="truncate text-[11px] text-destructive" :title="`${item.label}：${item.message}`">
          {{ item.label }}：{{ item.message }}
        </div>
      </div>
    </div>

    <div ref="containerRef"
      class="relative min-h-0 flex-1 overflow-auto rounded-md border border-border bg-background p-2"
      data-testid="pending-deletes-body">
      <div v-if="status.status === 'ready' && rows.length === 0" class="px-2 py-6 text-center text-xs text-muted-foreground">
        没有待删除的节点：已发布的交付单元都没有被删除或改位号
      </div>
      <div class="relative w-full" :style="{ height: `${totalSize}px` }">
        <div v-for="vr in virtualRows"
          :key="String(vr.key)"
          class="absolute left-0 top-0 w-full"
          :style="{ transform: `translateY(${vr.start}px)` }">
          <div v-if="rowAt(vr.index)"
            :class="cn(
              'flex h-8 cursor-default items-center rounded-sm pr-2 text-sm transition-colors',
              tree.selectedId.value === rowAt(vr.index)!.id ? 'bg-accent text-accent-foreground' : 'hover:bg-muted/50',
            )"
            data-testid="pending-deletes-row"
            :data-kind="rowAt(vr.index)!.kind"
            :data-row-id="rowAt(vr.index)!.id"
            :title="rowTitle(rowAt(vr.index)!)"
            @mousedown.prevent="onRowMouseDown(rowAt(vr.index)!)"
            @dblclick="onRowDoubleClick(rowAt(vr.index)!)">
            <div class="flex h-full shrink-0 select-none">
              <span v-for="n in rowAt(vr.index)!.depth" :key="n" class="h-full border-r border-border/40" :style="{ width: `${INDENT_PX}px` }" />
            </div>
            <div class="flex min-w-0 flex-1 items-center gap-1.5 pl-1">
              <button v-if="rowAt(vr.index)!.hasChildren"
                type="button"
                class="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground/70 hover:bg-muted hover:text-foreground"
                data-testid="pending-deletes-toggle"
                @mousedown.stop
                @click="tree.toggleExpand(rowAt(vr.index)!.id)">
                <LoaderCircle v-if="tree.isNodeLoading(rowAt(vr.index)!.id)" class="h-3.5 w-3.5 animate-spin" />
                <ChevronDown v-else-if="tree.expandedIds.value.has(rowAt(vr.index)!.id)" class="h-3.5 w-3.5" />
                <ChevronRight v-else class="h-3.5 w-3.5" />
              </button>
              <span v-else class="h-5 w-5 shrink-0" />

              <img v-if="iconUrl(rowAt(vr.index)!)" :src="iconUrl(rowAt(vr.index)!)" class="h-4 w-4 shrink-0 opacity-80" alt="" />
              <CircleHelp v-else-if="rowAt(vr.index)!.kind === 'unassigned'" class="h-4 w-4 shrink-0 text-muted-foreground" />
              <span v-else-if="rowAt(vr.index)!.kind !== 'more'" class="h-4 w-4 shrink-0" />

              <div v-if="rowAt(vr.index)!.kind === 'more'" class="min-w-0 flex-1 truncate text-xs text-primary hover:underline">
                {{ rowAt(vr.index)!.label }}
              </div>
              <div v-else class="min-w-0 flex-1 truncate leading-none">
                <span :class="rowAt(vr.index)!.kind === 'unit' ? 'font-mono text-[13px]' : 'font-medium'">{{ rowAt(vr.index)!.label }}</span>
                <span v-if="rowAt(vr.index)!.deleted" class="ml-1 text-xs text-muted-foreground">（已删除）</span>
              </div>

              <template v-if="rowAt(vr.index)!.record">
                <span class="shrink-0 text-[11px] text-muted-foreground">{{ rowAt(vr.index)!.record!.type }}</span>
                <span class="inline-flex shrink-0 items-center rounded border px-1 text-[10px] leading-4"
                  :class="reasonClass(rowAt(vr.index)!.record!.reason)"
                  data-testid="pending-deletes-reason">
                  {{ reasonLabel(rowAt(vr.index)!.record!.reason) }}
                </span>
                <span class="shrink-0 font-mono text-[11px] text-muted-foreground">{{ timeText(rowAt(vr.index)!) }}</span>
              </template>
              <span v-else-if="rowAt(vr.index)!.count !== null"
                class="inline-flex shrink-0 items-center rounded-full bg-muted px-1.5 text-[10px] leading-4 text-muted-foreground"
                data-testid="pending-deletes-count">
                {{ rowAt(vr.index)!.count }}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
