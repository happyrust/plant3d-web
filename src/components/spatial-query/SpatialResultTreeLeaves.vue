<template>
  <div v-if="!leaves && error" role="alert" class="ml-2 flex items-center gap-2 rounded-md bg-danger-subtle p-2 text-xs text-danger">
    <span class="min-w-0 flex-1 break-words">{{ error }}</span>
    <button type="button" class="min-h-7 shrink-0 px-1 font-medium underline" data-testid="spatial-tree-retry"
      @click="emit('retry')">
      重试
    </button>
  </div>
  <div v-else-if="!leaves" role="status" class="ml-4 px-1 py-2 text-xs text-muted-foreground" data-testid="spatial-tree-leaves-pending">
    正在读取构件…
  </div>
  <div v-else class="ml-2 border-l border-border pl-1">
    <div v-for="leaf in leaves" :key="leaf.refno"
      class="leaf flex items-center rounded-md px-1 py-1"
      :class="activeRefno === leaf.refno ? 'bg-brand-subtle' : 'hover:bg-muted'"
      data-testid="spatial-tree-leaf" :data-refno="leaf.refno">
      <button type="button"
        class="flex min-h-8 min-w-0 flex-1 flex-wrap items-center gap-x-1.5 text-left text-xs"
        :class="itemOf(leaf).loaded ? 'text-foreground' : 'text-muted-foreground'"
        :title="leafTitle(leaf)" :aria-label="`定位 ${leafTitle(leaf)}`" @click="emit('focus', itemOf(leaf))">
        <span class="max-w-full truncate font-mono">{{ leaf.refno }}</span>
        <span class="shrink-0">{{ nounLabel(leaf.noun) }}</span>
        <span class="shrink-0 tabular-nums">{{ formatDistance(leaf.distance) }}</span>
        <span v-if="leaf.shared_rooms && leaf.shared_rooms > 1"
          class="shrink-0 rounded bg-warning-subtle px-1 text-[11px] text-warning" data-testid="spatial-tree-shared">
          跨 {{ leaf.shared_rooms }} 房
        </span>
      </button>
      <button v-if="sourceRefno && sourceRefno.replace('/', '_') !== leaf.refno" type="button"
        title="净距标注" :aria-label="`标注到 ${leaf.refno} 的净距`" data-testid="spatial-tree-annotate"
        @click.stop="emit('annotate', itemOf(leaf))">
        <Ruler class="h-3.5 w-3.5" />
      </button>
      <button v-if="itemOf(leaf).loaded" type="button" :title="itemOf(leaf).visible ? '隐藏' : '显示'"
        :aria-label="`${itemOf(leaf).visible ? '隐藏' : '显示'} ${leaf.refno}`" data-testid="spatial-tree-leaf-visibility"
        @click.stop="emit('toggleVisible', itemOf(leaf))">
        <Eye v-if="itemOf(leaf).visible" class="h-3.5 w-3.5" />
        <EyeOff v-else class="h-3.5 w-3.5" />
      </button>
      <button type="button" :title="itemOf(leaf).loaded ? '飞行定位' : '加载并定位'"
        :aria-label="(itemOf(leaf).loaded ? '飞行定位 ' : '加载并定位 ') + leaf.refno" data-testid="spatial-tree-leaf-locate"
        @click.stop="emit('focus', itemOf(leaf))">
        <ArrowUpRight v-if="itemOf(leaf).loaded" class="h-3.5 w-3.5" />
        <Download v-else class="h-3.5 w-3.5" />
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ArrowUpRight, Download, Eye, EyeOff, Ruler } from 'lucide-vue-next';

import type { SpatialTreeLeafNode } from '@/api/genModelSpatialApi';
import type { SpatialQueryResultItem } from '@/types/spatialQuery';

import { formatTreeDistance as formatDistance } from '@/composables/spatialTree';
import { nounLabel } from '@/utils/propertyDisplay';

/**
 * 房间层级树的一组叶子（构件）：一行一个——refno · noun · 距离（· 跨 N 房），未加载灰字；眼睛切显隐、箭头定位。
 * refno 是唯一会被截的段（noun / 距离 / 跨房标 `shrink-0`），整行文字连名字（store 里有才有）都在 `title` 里。
 * `leaves` 还没到（服务端超上限、正在按 `unit=` / `other_noun=` 取）时一句「取构件中…」。
 */
const props = defineProps<{
  leaves: SpatialTreeLeafNode[] | undefined;
  error?: string;
  sourceRefno?: string;
  /** store 条目按 refno 查（loaded / visible）；刚补进来的叶子 store 里也有，兜底合成最小可用项 */
  itemsByRefno: Map<string, SpatialQueryResultItem>;
  activeRefno: string | null;
}>();

const emit = defineEmits<{
  focus: [item: SpatialQueryResultItem];
  retry: [];
  annotate: [item: SpatialQueryResultItem];
  toggleVisible: [item: SpatialQueryResultItem];
}>();

/** 叶子行的 title：refno · noun · 距离（· 名字，store 里有且不是 refno 本身才有）（· 跨 N 房）（· 未加载） */
function leafTitle(leaf: SpatialTreeLeafNode): string {
  const item = itemOf(leaf);
  return [
    leaf.refno,
    leaf.noun,
    formatDistance(leaf.distance),
    item.name && item.name !== leaf.refno ? item.name : null,
    leaf.shared_rooms && leaf.shared_rooms > 1 ? `跨 ${leaf.shared_rooms} 房` : null,
    item.loaded ? null : '未加载',
  ].filter(Boolean).join(' · ');
}

function itemOf(leaf: SpatialTreeLeafNode): SpatialQueryResultItem {
  return props.itemsByRefno.get(leaf.refno) ?? {
    refno: leaf.refno,
    noun: leaf.noun,
    specValue: 0,
    specName: '',
    dbnum: null,
    distance: leaf.distance,
    loaded: false,
    visible: true,
    matchedBy: 'server-spatial-index',
    name: null,
    position: null,
    bbox: null,
    sourceModel: null,
  };
}
</script>

<style scoped>
.leaf > button:not(:first-child) { @apply inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-background hover:text-brand; }
@media (pointer: coarse) {
  .leaf > button:not(:first-child) { width: 36px; height: 40px; }
}
</style>
