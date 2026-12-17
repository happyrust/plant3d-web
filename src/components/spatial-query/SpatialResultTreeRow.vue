<template>
  <div class="tree-row" :class="{ 'room-row': target.kind === 'room' }"
    @keydown.esc.stop="closeActions" @focusout="onFocusOut">
    <button type="button" class="tree-main" :aria-expanded="open"
      :aria-label="`${label}，${countPhrase(target.node.count, tubes)}`" data-testid="spatial-tree-toggle" @click="emit('toggle')">
      <ChevronDown v-if="open" class="h-3.5 w-3.5 shrink-0" />
      <ChevronRight v-else class="h-3.5 w-3.5 shrink-0" />
      <slot />
      <span class="tree-count" data-testid="spatial-tree-count">{{ onlyTubes ? tubes + ' 段直管' : target.node.count }}</span>
    </button>
    <button v-if="!onlyTubes" ref="more" type="button" class="tree-more" :aria-label="`${label}的操作`" :title="`${label}的操作`"
      :aria-expanded="actionsOpen" :aria-controls="actionsOpen ? actionsId : undefined" data-testid="spatial-tree-more"
      @click="actionsOpen = !actionsOpen">
      <Ellipsis class="h-4 w-4" />
    </button>
    <div v-if="!onlyTubes && actionsOpen" :id="actionsId" class="tree-actions" role="group"
      :aria-label="`${label}的操作`" data-testid="spatial-tree-node-actions">
      <p v-if="!inline" class="w-full pb-1 text-muted-foreground">{{ title }}</p>
      <button type="button" :disabled="disabled" :title="title" data-testid="spatial-tree-node-load"
        @click="emit('load', treeNodeRefnos(target), label); closeActions()">
        <Download />加载
      </button>
      <button type="button" :disabled="disabled" :title="title" data-testid="spatial-tree-node-show-only"
        @click="emit('showOnly', treeNodeRefnos(target)); closeActions()">
        <Eye />仅显示
      </button>
      <button type="button" :disabled="disabled" :title="title" data-testid="spatial-tree-node-isolate"
        @click="emit('isolate', treeNodeRefnos(target)); closeActions()">
        <Focus />隔离
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, useId } from 'vue';

import { ChevronDown, ChevronRight, Download, Ellipsis, Eye, Focus } from 'lucide-vue-next';

import { countPhrase, treeNodeLeavesInline, treeNodeRefnos, UNASSIGNED_ROOM, type SpatialTreeActionNode } from '@/composables/spatialTree';
import { getSpecValueName } from '@/types/spec';
import { nounLabel } from '@/utils/propertyDisplay';

const props = defineProps<{ target: SpatialTreeActionNode; open: boolean; busy?: boolean }>();
const emit = defineEmits<{
  toggle: [];
  load: [refnos: string[], label: string];
  showOnly: [refnos: string[]];
  isolate: [refnos: string[]];
}>();

const more = ref<HTMLButtonElement | null>(null);
const actionsOpen = ref(false);
const actionsId = useId();
const tubes = computed(() => 'tube_count' in props.target.node ? props.target.node.tube_count : undefined);
const onlyTubes = computed(() => !props.target.node.count && Boolean(tubes.value));
const inline = computed(() => treeNodeLeavesInline(props.target));
const disabled = computed(() => Boolean(props.busy) || !inline.value || !props.target.node.count);
const title = computed(() => {
  if (inline.value) return undefined;
  return props.target.kind === 'unit' || props.target.kind === 'otherNoun'
    ? '请先展开此组' : '请先展开单元或构件类型';
});
const label = computed(() => {
  const target = props.target;
  switch (target.kind) {
    case 'room':
      return target.node.refno === UNASSIGNED_ROOM ? '未归属房间' : `房间 ${target.node.room_num || target.node.refno}`;
    case 'spec':
      return getSpecValueName(target.node.spec_value);
    case 'unitType':
    case 'otherNoun':
      return nounLabel(target.node.noun);
    case 'unit':
      return target.node.name || target.node.refno;
    case 'others':
      return '其他构件';
    default:
      return '';
  }
});

function closeActions() {
  if (!actionsOpen.value) return;
  actionsOpen.value = false;
  more.value?.focus({ preventScroll: true });
}

function onFocusOut(event: FocusEvent) {
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) actionsOpen.value = false;
}
</script>

<style scoped>
.tree-row { @apply flex flex-wrap items-center rounded-md text-xs hover:bg-muted; }
.tree-main { @apply flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-left; }
.tree-row button:focus-visible { @apply outline-none ring-2 ring-inset ring-brand; }
.tree-main > svg { @apply text-muted-foreground; }
.tree-count { @apply ml-auto shrink-0 pl-1 tabular-nums text-muted-foreground; }
.room-row { @apply bg-muted font-semibold; }
.room-row .tree-main { @apply min-h-9 text-[13px]; }
.room-row .tree-count { @apply text-foreground; }
.tree-more { @apply inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:text-brand; }
.tree-more[aria-expanded="true"] { @apply bg-brand-subtle text-brand; }
.tree-actions { @apply flex w-full flex-wrap justify-end gap-1 px-1 pb-1 text-xs font-normal; }
.tree-actions button { @apply inline-flex min-h-7 items-center gap-1 rounded-md border border-border bg-background px-2 hover:text-brand disabled:cursor-not-allowed disabled:opacity-50; }
.tree-actions svg { @apply h-3.5 w-3.5; }
@media (pointer: coarse) {
  .tree-main, .tree-more, .tree-actions button { min-height: 40px; }
  .tree-more { min-width: 40px; }
}
</style>
