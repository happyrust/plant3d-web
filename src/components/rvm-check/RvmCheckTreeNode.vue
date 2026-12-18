<script setup lang="ts">
import { ChevronDown, ChevronRight } from 'lucide-vue-next';

import RvmCheckTreeNode from './RvmCheckTreeNode.vue';
import RvmStatusIcon from './RvmStatusIcon.vue';

import { rvmNodeBadge } from '@/composables/useIncrementalRvmCheck';

export type RvmTreeRow = {
  refnoSlash: string;
  noun: string;
  name: string;
  shortName: string;
  depth: number;
  expanded: boolean;
  loading: boolean;
  loadFailed?: boolean;
  childrenCount: number;
  children: RvmTreeRow[];
};

defineProps<{
  rows: RvmTreeRow[];
  selected: string;
}>();

const emit = defineEmits<{
  toggle: [row: RvmTreeRow];
  choose: [row: RvmTreeRow];
}>();
</script>

<template>
  <li v-for="row in rows" :key="row.refnoSlash">
    <div class="flex items-center gap-1 px-1 py-0.5"
      :style="{ paddingLeft: `${row.depth * 12 + 4}px` }"
      :class="selected === row.refnoSlash ? 'bg-sky-50' : ''">
      <button v-if="row.childrenCount !== 0" type="button"
        class="tree-hit inline-flex shrink-0 items-center justify-center rounded hover:bg-muted"
        :aria-expanded="row.expanded" :aria-busy="row.loading"
        :aria-label="(row.expanded ? '折叠 ' : '展开 ') + (row.shortName || row.name || row.refnoSlash)"
        @click="emit('toggle', row)">
        <component :is="row.expanded ? ChevronDown : ChevronRight" :size="16" aria-hidden="true" />
      </button>
      <span v-else class="tree-hit shrink-0" aria-hidden="true" />
      <button type="button" class="tree-hit min-w-0 flex-1 truncate text-left"
        :aria-pressed="selected === row.refnoSlash" :title="row.name" @click="emit('choose', row)">
        <span class="mr-1 text-muted-foreground">{{ row.noun }}</span>
        {{ row.shortName || row.name }}
        <span class="ml-1 text-muted-foreground">{{ row.refnoSlash }}</span>
      </button>
      <span v-if="!rvmNodeBadge(row.refnoSlash).empty"
        class="shrink-0"
        :title="rvmNodeBadge(row.refnoSlash).title"
        :data-rvm-status="rvmNodeBadge(row.refnoSlash).verdict ?? undefined"
        data-testid="rvm-check-tree-status">
        <RvmStatusIcon :verdict="rvmNodeBadge(row.refnoSlash).verdict" :outdated="rvmNodeBadge(row.refnoSlash).outdated" />
      </span>
    </div>
    <p v-if="row.loading" role="status" class="px-3 py-1 text-xs">正在加载子节点…</p>
    <p v-if="row.loadFailed" role="alert" class="px-3 text-sm text-red-800">
      子节点加载失败。<button type="button" class="tree-hit underline" @click="emit('toggle', row)">重试</button>
    </p>
    <ul v-if="row.expanded && row.children.length">
      <RvmCheckTreeNode :rows="row.children"
        :selected="selected"
        @toggle="emit('toggle', $event)"
        @choose="emit('choose', $event)" />
    </ul>
  </li>
</template>

<style scoped>
.tree-hit { min-height: 28px; min-width: 28px; }
@media (pointer: coarse) {
  .tree-hit { min-height: 44px; min-width: 44px; }
}
</style>
