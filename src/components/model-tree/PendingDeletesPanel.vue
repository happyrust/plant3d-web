<script setup lang="ts">
/**
 * 模型树「待删除节点」页签（gen-model #94）：SITE → ZONE → 单元三级，列出已发布到数据中台、之后被删或改了位号、
 * 旧位号还没从中台删掉的交付单元。前两级带计数一次取全，展开 ZONE /「未归属区域」才分页取单元；状态在 `usePendingDeletesTree`。
 * 单元行是改前位号 · 类型 · 原因 · 发生时间（北京时间）。被删的单元在模型里已经没有了，行上不挂眼睛 / 右键模型动作。
 */
import { computed, nextTick, ref, watch } from 'vue';

import { useVirtualizer } from '@tanstack/vue-virtual';
import { ChevronDown, ChevronRight, CircleHelp, Crosshair, LoaderCircle, RefreshCw } from 'lucide-vue-next';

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
import { modelOperationError } from '@/utils/modelOperationError';
import { nounLabel } from '@/utils/propertyDisplay';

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

const containerRef = ref<HTMLElement | null>(null);
const rows = computed(() => tree.flatRows.value);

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

const virtualRows = computed(() => rowVirtualizer.value.getVirtualItems().flatMap(({ key, start, index }) => {
  const row = rows.value[index];
  if (!row) return [];
  const date = formatPendingDeleteTime(row.record?.sesnoTime);
  return [{
    key, start, row,
    date: date ?? '时间未知',
    year: date?.slice(0, 5),
    shortDate: date?.slice(5) ?? '时间未知',
  }];
}));
const totalSize = computed(() => rowVirtualizer.value.getTotalSize());

const status = computed(() => tree.status.value);

/** 取单元失败的分组：一句原因列在树上方 */
const nodeErrors = computed(() => {
  const out: { id: string; label: string; message: string }[] = [];
  for (const id of tree.expandedIds.value) {
    const message = tree.nodeError(id);
    if (!message) continue;
    out.push({ id, label: tree.nodesById.value[id]?.label ?? id, message: modelOperationError(message, '加载失败，请重试') });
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

function rowTitle(row: PendingDeleteRow, date: string): string | undefined {
  const record = row.record;
  if (record) {
    return [
      `原位号 ${record.name || '未命名'}`,
      `类型 ${nounLabel(record.type)} · 原因 ${reasonLabel(record.reason)}`,
      ...(record.superseded && record.supersededBy ? [`接替件 ${slashRefno(record.supersededBy)}`] : []),
      `${date}（版本 ${record.sesno}，数据库 ${record.dbnum}）`,
      `构件编号 ${slashRefno(record.refno)}`,
    ].join('\n');
  }
  if (row.kind === 'more') return undefined;
  const deleted = row.deleted ? '（已删除）' : '';
  const supersededNote = tree.supersededFilter.value === 'all' && row.supersededCount > 0 ? `（含已接替 ${row.supersededCount} 条）` : '';
  return `${row.label}${deleted} · 待删除 ${row.count ?? 0} 条${supersededNote}`;
}

function slashRefno(refno: string): string {
  return refno.replace('_', '/');
}

function locateReplacement(refno: string | null | undefined): void {
  void locateRefno(refno);
}

const statusParts = computed(() => {
  const s = status.value;
  if (s.total === 0) return ['暂无待删除记录'];
  const parts = [`共 ${s.total} 条`, `${s.siteCount} 个站点`];
  if (s.superseded > 0) parts.push(`已被接替 ${s.superseded} 条`);
  if (s.unassigned > 0) parts.push(`未归属区域 ${s.unassigned} 条`);
  return parts;
});

function countBadgeTitle(row: PendingDeleteRow): string | undefined {
  if (tree.supersededFilter.value !== 'all' || row.supersededCount <= 0) return undefined;
  return `其中 ${row.supersededCount} 条已被同名新单元接替`;
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="pending-deletes-panel">
    <div class="border-b border-border px-2 py-1.5">
      <div class="flex items-center gap-1">
        <div class="min-w-0 flex-1 text-xs text-muted-foreground" role="status" data-testid="pending-deletes-status">
          <span v-if="status.status === 'loading'" class="inline-flex items-center gap-1"><LoaderCircle class="h-3 w-3 animate-spin" /> 正在加载…</span>
          <span v-else-if="status.status === 'ready'" class="record-stats" :title="statusParts.join(' · ')">
            <span v-for="part in statusParts" :key="part">{{ part }}</span>
          </span>
          <span v-else-if="status.status === 'error'" class="text-destructive">{{ modelOperationError(status.reason, '加载失败，请重试') }}</span>
        </div>
        <button type="button"
          class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          title="刷新待删除记录"
          data-testid="pending-deletes-refresh"
          @click="refresh">
          <RefreshCw class="h-3.5 w-3.5" />
        </button>
      </div>
      <p v-if="status.total > 0" class="text-[11px] text-muted-foreground">
        数据中台待清理的旧位号
      </p>
      <div v-if="status.total > 0" class="mt-1.5 flex flex-wrap items-center gap-1" role="group" aria-label="按接替状态筛选" data-testid="pending-deletes-filters">
        <button v-for="opt in FILTER_OPTIONS"
          :key="opt.key"
          type="button"
          class="h-6 rounded-sm border px-2 text-xs"
          :aria-pressed="tree.supersededFilter.value === opt.key"
          :class="tree.supersededFilter.value === opt.key
            ? 'border-primary bg-primary/10 font-medium text-primary'
            : 'border-border bg-background text-muted-foreground hover:bg-muted'"
          :data-testid="`pending-deletes-filter-${opt.key}`"
          @click="tree.setSupersededFilter(opt.key)">
          {{ opt.label }}
        </button>
      </div>
      <div v-if="nodeErrors.length > 0" class="mt-1 space-y-0.5" data-testid="pending-deletes-node-errors">
        <div v-for="item in nodeErrors" :key="item.id" class="truncate text-[11px] text-destructive" :title="`${item.label}：${item.message}`">
          {{ item.label }}：{{ item.message }}
        </div>
      </div>
    </div>

    <div ref="containerRef"
      class="relative min-h-0 flex-1 overflow-auto bg-background px-1 py-1"
      data-testid="pending-deletes-body">
      <div v-if="status.status === 'ready' && status.total > 0 && rows.length === 0" class="px-2 py-6 text-center text-xs text-muted-foreground">
        当前筛选无匹配记录
      </div>
      <div class="relative w-full" :style="{ height: `${totalSize}px` }">
        <div v-for="{ key, start, row, date, year, shortDate } in virtualRows"
          :key="String(key)"
          class="absolute left-0 top-0 w-full"
          :style="{ transform: `translateY(${start}px)` }">
          <div :class="cn(
                 'flex cursor-default rounded-sm pr-1 text-[13px]',
                 row.record ? 'h-[52px] items-start py-1.5' : 'h-[34px] items-center',
                 tree.selectedId.value === row.id ? 'bg-accent text-accent-foreground' : 'hover:bg-muted/50',
               )"
            data-testid="pending-deletes-row"
            :data-kind="row.kind"
            :data-row-id="row.id"
            :title="rowTitle(row, date)"
            @mousedown.prevent="onRowMouseDown(row)"
            @dblclick="onRowDoubleClick(row)">
            <div class="flex h-full shrink-0 select-none">
              <span v-for="n in row.depth" :key="n" class="tree-indent h-full border-r border-border/40" />
            </div>
            <div class="flex min-w-0 flex-1 gap-1 pl-1" :class="row.record ? 'items-start' : 'items-center'">
              <button v-if="row.hasChildren"
                type="button"
                class="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground/70 hover:bg-muted hover:text-foreground"
                data-testid="pending-deletes-toggle"
                :aria-expanded="tree.expandedIds.value.has(row.id)"
                :aria-label="`${tree.expandedIds.value.has(row.id) ? '收起' : '展开'} ${row.label}`"
                @mousedown.stop
                @click="tree.toggleExpand(row.id)">
                <LoaderCircle v-if="tree.isNodeLoading(row.id)" class="h-3.5 w-3.5 animate-spin" />
                <ChevronDown v-else-if="tree.expandedIds.value.has(row.id)" class="h-3.5 w-3.5" />
                <ChevronRight v-else class="h-3.5 w-3.5" />
              </button>
              <span v-else-if="!row.record" class="h-5 w-3 shrink-0" />

              <img v-if="iconUrl(row)" :src="iconUrl(row)" class="row-icon mt-0.5 h-4 w-4 shrink-0 opacity-80" alt="" />
              <CircleHelp v-else-if="row.kind === 'unassigned'" class="h-4 w-4 shrink-0 text-muted-foreground" />
              <span v-else-if="row.kind !== 'more'" class="row-icon h-4 w-4 shrink-0" />

              <button v-if="row.kind === 'more'" type="button"
                class="min-w-0 flex-1 truncate text-left text-xs text-primary hover:underline"
                @mousedown.stop
                @click.stop="tree.selectRow(row.id)">
                {{ row.label }}
              </button>
              <div v-else-if="row.record" class="min-w-0 flex-1">
                <div class="record-line flex min-w-0 items-center gap-1.5">
                  <span class="min-w-0 flex-1 truncate font-mono text-[12px] font-medium leading-5" :title="row.label">{{ row.label }}</span>
                  <span class="max-w-[40%] shrink-0 truncate text-[11px] text-muted-foreground" :title="row.record.type">
                    {{ nounLabel(row.record.type) }}
                  </span>
                  <span class="inline-flex shrink-0 items-center rounded border px-1 text-[10px] leading-4"
                    :class="reasonClass(row.record.reason)"
                    data-testid="pending-deletes-reason">
                    {{ reasonLabel(row.record.reason) }}
                  </span>
                </div>
                <div class="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] leading-4">
                  <span v-if="row.record.superseded"
                    class="shrink-0 text-emerald-700"
                    :title="row.record.supersededBy ? `同名新单元 ${slashRefno(row.record.supersededBy)} 已接替，不按名称删除` : '已被同库同名新单元接替'"
                    data-testid="pending-deletes-superseded">
                    已被接替
                  </span>
                  <button v-if="row.record.superseded && row.record.supersededBy"
                    type="button"
                    class="inline-flex h-4 shrink-0 items-center gap-0.5 rounded border border-border bg-background px-1 text-[10px] text-primary hover:bg-muted"
                    :title="`定位接替件 ${slashRefno(row.record.supersededBy)}`"
                    :aria-label="`定位接替件 ${slashRefno(row.record.supersededBy)}`"
                    data-testid="pending-deletes-locate-replacement"
                    @mousedown.stop
                    @click.stop="locateReplacement(row.record.supersededBy)">
                    <Crosshair class="h-2.5 w-2.5" />
                    <span class="locate-label">定位</span>
                  </button>
                  <span class="ml-auto min-w-0 truncate font-mono text-muted-foreground" :title="date" :aria-label="date">
                    <span class="record-year">{{ year }}</span>{{ shortDate }}
                  </span>
                </div>
              </div>
              <template v-else>
                <div class="min-w-0 flex-1 truncate leading-none">
                  <span class="font-medium">{{ row.label }}</span>
                  <span v-if="row.deleted" class="ml-1 text-xs text-muted-foreground">（已删除）</span>
                </div>
                <span v-if="row.count !== null"
                  class="inline-flex shrink-0 items-center gap-1 rounded-sm bg-muted px-1.5 text-[11px] leading-4 text-muted-foreground"
                  :title="countBadgeTitle(row)"
                  data-testid="pending-deletes-count">
                  {{ row.count }}
                  <span v-if="tree.supersededFilter.value === 'all' && row.supersededCount > 0" class="text-emerald-700">
                    · 接替 {{ row.supersededCount }}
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

<style scoped>
.tree-indent {
  width: 12px;
}

.record-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 10px;
  white-space: nowrap;
}

@container (max-width: 255px) {
  .tree-indent {
    width: 7px;
  }

  .record-line {
    gap: 2px;
  }

  .record-stats > :nth-child(2),
  [data-kind="unit"] .row-icon,
  .locate-label,
  .record-year {
    display: none;
  }
}
</style>
