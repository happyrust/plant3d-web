<script setup lang="ts">
/**
 * 模型树「待删除节点」页签（gen-model #94）：SITE → ZONE → 单元三级，列出已发布到数据中台、之后被删或改了位号、
 * 旧位号还没从中台删掉的交付单元。前两级带计数一次取全，展开 ZONE /「未归属区域」才分页取单元；状态在 `usePendingDeletesTree`。
 * 单元行是改前位号 · 类型 · 原因 · 发生时间（北京时间）。被删的单元在模型里已经没有了，行上不挂眼睛 / 右键模型动作。
 */
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue';

import { useVirtualizer } from '@tanstack/vue-virtual';
import { ChevronDown, ChevronRight, CircleHelp, Crosshair, LoaderCircle, RefreshCw, Search, X } from 'lucide-vue-next';

import { useLocateRefno } from '@/composables/useLocateRefno';
import {
  formatPendingDeleteTime,
  reasonLabel,
  usePendingDeletesTree,
  type PendingDeleteRow,
  type PendingDeletesSupersededFilter,
} from '@/composables/usePendingDeletesTree';
import { getPdmsTypeIconUrl } from '@/lib/pdmsTypeIcon';
import { cn } from '@/lib/utils';

const props = defineProps<{
  /** 页签是否在前台：不在前台不拉数据 */
  active?: boolean;
}>();

const tree = usePendingDeletesTree();
const { locateRefno } = useLocateRefno();

const FILTER_OPTIONS: { key: PendingDeletesSupersededFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'active', label: '未接替' },
  { key: 'superseded', label: '已被接替' },
];

const INDENT_PX = 20;

const containerRef = ref<HTMLElement | null>(null);
const rows = computed(() => tree.flatRows.value);
const hasLoadedOnce = ref(false);

watch(
  () => tree.status.value.status,
  (next) => {
    if (next === 'ready') hasLoadedOnce.value = true;
  },
  { immediate: true },
);

const searchDraft = ref('');
let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;

function flushSearchNow(): void {
  if (searchDebounceTimer) {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
  }
  void tree.setSearchQuery(searchDraft.value);
}

watch(searchDraft, (next) => {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  const trimmed = next.trim();
  if (trimmed === tree.searchQuery.value) return;
  if (!trimmed) {
    void tree.setSearchQuery('');
    return;
  }
  searchDebounceTimer = setTimeout(() => {
    searchDebounceTimer = null;
    void tree.setSearchQuery(next);
  }, 250);
});

watch(
  () => tree.searchQuery.value,
  (synced) => {
    if (!synced && searchDraft.value !== '') searchDraft.value = '';
  },
);

onScopeDispose(() => {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
});

function clearSearchInput(): void {
  if (searchDebounceTimer) {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
  }
  searchDraft.value = '';
  void tree.setSearchQuery('');
}

function handleClearAllFilters(): void {
  if (searchDebounceTimer) {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
  }
  searchDraft.value = '';
  void tree.clearFilters();
}

const rowVirtualizer = useVirtualizer({
  count: rows.value.length,
  getScrollElement: () => containerRef.value,
  estimateSize: (index: number) => (rows.value[index]?.record ? 52 : 34),
  overscan: 10,
});

watch(
  rows,
  async (nextRows) => {
    rowVirtualizer.value.setOptions({ ...rowVirtualizer.value.options, count: nextRows.length });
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
      ...(record.superseded && record.supersededBy ? [`已被接替 → ${slashRefno(record.supersededBy)}`] : []),
      `发生 ${timeText(row)}（会话 ${record.sesno}，库 ${record.dbnum}）`,
      `refno ${record.refno.replace('_', '/')}`,
    ].join('\n');
  }
  if (row.kind === 'more') return undefined;
  const deleted = row.deleted ? '（已删除）' : '';
  const supersededNote = row.supersededCount > 0 ? `（含已接替 ${row.supersededCount} 条）` : '';
  return `${row.label}${deleted} · 待删除 ${row.count ?? 0} 条${supersededNote}`;
}

function slashRefno(refno: string): string {
  return refno.replace('_', '/');
}

function locateReplacement(refno: string | null | undefined): void {
  void locateRefno(refno);
}

const statusText = computed(() => {
  const s = status.value;
  if (s.total === 0) return '没有待删除的节点';
  const parts = [`共 ${s.total} 条待删除`, `${s.siteCount} 个 SITE`];
  if (s.superseded > 0) parts.push(`已被接替 ${s.superseded} 条`);
  if (s.unassigned > 0) parts.push(`未归属区域 ${s.unassigned} 条`);
  return parts.join(' · ');
});

function countBadgeTitle(row: PendingDeleteRow): string | undefined {
  if (tree.supersededFilter.value !== 'all' || row.supersededCount <= 0) return undefined;
  return `其中 ${row.supersededCount} 条已被同名新单元接替`;
}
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
      <div v-if="(status.status === 'ready' && (status.total > 0 || tree.hasActiveFilter.value)) || (hasLoadedOnce && tree.hasActiveFilter.value)" class="mt-1.5 space-y-1.5" data-testid="pending-deletes-toolbar">
        <div class="flex flex-wrap items-center gap-1" data-testid="pending-deletes-filters">
          <button v-for="opt in FILTER_OPTIONS"
            :key="opt.key"
            type="button"
            class="rounded border px-1.5 py-0.5 text-[10px] transition-colors"
            :class="tree.supersededFilter.value === opt.key
              ? 'border-primary bg-primary/10 font-medium text-primary'
              : 'border-border bg-background text-muted-foreground hover:bg-muted'"
            :data-testid="`pending-deletes-filter-${opt.key}`"
            @click="tree.setSupersededFilter(opt.key)">
            {{ opt.label }}
          </button>
          <select v-if="tree.availableNouns.value.length > 0 || tree.nounFilter.value"
            :value="tree.nounFilter.value"
            aria-label="按类型筛选待删除节点"
            data-testid="pending-deletes-noun-filter"
            class="ml-auto h-6 rounded border border-border bg-background px-1.5 text-[10px] text-foreground focus:border-primary focus:outline-none"
            @change="tree.setNounFilter(($event.target as HTMLSelectElement).value)">
            <option value="">全部类型</option>
            <option v-for="n in tree.availableNouns.value" :key="n" :value="n">{{ n }}</option>
          </select>
        </div>
        <div class="relative flex items-center gap-1">
          <Search class="pointer-events-none absolute left-2 top-1.5 h-3 w-3 text-muted-foreground" />
          <input v-model="searchDraft"
            type="search"
            placeholder="搜位号 / refno / 类型（整树检索）…"
            aria-label="搜索待删除节点"
            data-testid="pending-deletes-search"
            class="h-6 min-w-0 flex-1 rounded border border-border bg-background pl-6 pr-6 text-[11px] focus:border-primary focus:outline-none"
            @keydown.enter.prevent="flushSearchNow()" />
          <button v-if="searchDraft"
            type="button"
            class="absolute right-1.5 top-1 text-muted-foreground hover:text-foreground"
            aria-label="清空待删除搜索"
            data-testid="pending-deletes-search-clear"
            @click="clearSearchInput()">
            <X class="h-3.5 w-3.5" />
          </button>
        </div>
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
      <div v-if="status.status === 'ready' && rows.length === 0" class="px-2 py-6 text-center text-xs text-muted-foreground" data-testid="pending-deletes-empty">
        <template v-if="tree.hasActiveFilter.value">
          <div>当前筛选条件下没有匹配的待删除节点</div>
          <button type="button"
            class="mt-2 rounded border border-border bg-background px-2 py-0.5 text-[11px] text-primary hover:bg-muted"
            data-testid="pending-deletes-clear-filters"
            @click="handleClearAllFilters()">
            清空筛选
          </button>
        </template>
        <template v-else>
          没有待删除的节点：已发布的交付单元都没有被删除或改位号
        </template>
      </div>
      <div class="relative w-full" :style="{ height: `${totalSize}px` }">
        <div v-for="vr in virtualRows"
          :key="String(vr.key)"
          class="absolute left-0 top-0 w-full"
          :style="{ transform: `translateY(${vr.start}px)` }">
          <div v-if="rowAt(vr.index)"
            :class="cn(
              'flex cursor-default rounded-sm pr-2 text-sm transition-colors',
              rowAt(vr.index)!.record ? 'h-[52px] items-start py-1.5' : 'h-[34px] items-center',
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
            <div class="flex min-w-0 flex-1 items-start gap-1.5 pl-1" :class="rowAt(vr.index)!.record ? '' : 'items-center'">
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
              <span v-else class="h-5 w-3 shrink-0" />

              <img v-if="iconUrl(rowAt(vr.index)!)" :src="iconUrl(rowAt(vr.index)!)" class="mt-0.5 h-4 w-4 shrink-0 opacity-80" alt="" />
              <CircleHelp v-else-if="rowAt(vr.index)!.kind === 'unassigned'" class="h-4 w-4 shrink-0 text-muted-foreground" />
              <span v-else-if="rowAt(vr.index)!.kind !== 'more'" class="h-4 w-4 shrink-0" />

              <div v-if="rowAt(vr.index)!.kind === 'more'" class="min-w-0 flex-1 truncate text-xs text-primary hover:underline">
                {{ rowAt(vr.index)!.label }}
              </div>
              <div v-else-if="rowAt(vr.index)!.record" class="min-w-0 flex-1">
                <div class="flex min-w-0 items-center gap-1.5">
                  <span class="min-w-0 flex-1 truncate font-mono text-[12px] font-medium leading-5">{{ rowAt(vr.index)!.label }}</span>
                  <span class="shrink-0 text-[10px] text-muted-foreground">{{ rowAt(vr.index)!.record!.type }}</span>
                  <span class="inline-flex shrink-0 items-center rounded border px-1 text-[10px] leading-4"
                    :class="reasonClass(rowAt(vr.index)!.record!.reason)"
                    data-testid="pending-deletes-reason">
                    {{ reasonLabel(rowAt(vr.index)!.record!.reason) }}
                  </span>
                </div>
                <div class="mt-0.5 flex min-w-0 items-center gap-1.5 text-[10px] leading-4">
                  <span v-if="rowAt(vr.index)!.record!.superseded"
                    class="inline-flex shrink-0 items-center rounded border border-emerald-200 bg-emerald-50 px-1 text-[10px] leading-4 text-emerald-700"
                    :title="rowAt(vr.index)!.record!.supersededBy ? `新参考号 ${slashRefno(rowAt(vr.index)!.record!.supersededBy!)}；名称口径不再推送删除` : '已被同库同名新单元接替'"
                    data-testid="pending-deletes-superseded">
                    已被接替
                  </span>
                  <button v-if="rowAt(vr.index)!.record!.superseded && rowAt(vr.index)!.record!.supersededBy"
                    type="button"
                    class="inline-flex h-4 shrink-0 items-center gap-0.5 rounded border border-border bg-background px-1 text-[10px] text-primary hover:bg-muted"
                    :title="`在三维中定位接替的新单元 ${slashRefno(rowAt(vr.index)!.record!.supersededBy!)}`"
                    data-testid="pending-deletes-locate-replacement"
                    @mousedown.stop
                    @click.stop="locateReplacement(rowAt(vr.index)!.record!.supersededBy)">
                    <Crosshair class="h-2.5 w-2.5" />
                    定位接替件
                  </button>
                  <span class="ml-auto shrink-0 font-mono text-[10px] text-muted-foreground">{{ timeText(rowAt(vr.index)!) }}</span>
                </div>
              </div>
              <template v-else>
                <div class="min-w-0 flex-1 truncate leading-none">
                  <span class="font-medium">{{ rowAt(vr.index)!.label }}</span>
                  <span v-if="rowAt(vr.index)!.deleted" class="ml-1 text-xs text-muted-foreground">（已删除）</span>
                </div>
                <span v-if="rowAt(vr.index)!.count !== null"
                  class="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-1.5 text-[10px] leading-4 text-muted-foreground"
                  :title="countBadgeTitle(rowAt(vr.index)!)"
                  data-testid="pending-deletes-count">
                  {{ rowAt(vr.index)!.count }}
                  <span v-if="tree.supersededFilter.value === 'all' && rowAt(vr.index)!.supersededCount > 0" class="text-emerald-700">
                    · 接替 {{ rowAt(vr.index)!.supersededCount }}
                  </span>
                </span>
              </template>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
