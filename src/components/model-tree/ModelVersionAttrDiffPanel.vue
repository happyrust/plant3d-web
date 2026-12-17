<script setup lang="ts">
import { computed } from 'vue';

import { Crosshair } from 'lucide-vue-next';

import HistoryAttributeTable from '@/components/model-version/HistoryAttributeTable.vue';
import { normalizeTreeDiffStatus, type TreeDiffAttributesAt, type TreeDiffModel } from '@/composables/useTreeVersionDiff';

/**
 * 差异模式底部的「属性历史对比」：选中的变更构件在版本 A / B 下的属性逐项 before / after。
 *
 * 取数经 `TreeDiffContext.attributesAt`（版本对比面板闭包住两份版本几何的句柄），行与属性面板同型
 * （gen-model-refactor `history/query tool=attributes`，契约见其 ADR-081 候选条）。这里只做差、不认数据源：
 * 一侧 `exists: false` = 该版本下构件不存在（还没建 / 已删），是正常态；取数失败才是「暂不可用」。
 * 2026-09-18 之前这块是钉在 legacy `/api/model-history/*` 上的 `ModelTreeAttrDiffPanel`，随 legacy 版本链退役（plan §7.2 第 6 组）。
 */
const props = defineProps<{
  model: TreeDiffModel;
  fromSesno?: number;
  toSesno?: number;
  attributesAt?: TreeDiffAttributesAt;
}>();

/** 「在 3D 中定位」：交给模型树飞到该构件在版本对比 A / B 隔离图层里的位置（被删的构件在 A 层也找得到，所以幽灵节点也能定位）。 */
const emit = defineEmits<(e: 'locate', refno: string) => void>();

const status = computed(() => normalizeTreeDiffStatus(props.model.status));
const statusBadge = computed(() => {
  if (status.value === 'added') return { label: '增', cls: 'bg-success-subtle text-success border-success' };
  if (status.value === 'deleted') return { label: '删', cls: 'bg-danger-subtle text-danger border-danger' };
  return { label: '改', cls: 'bg-warning-subtle text-warning border-warning' };
});
</script>

<template>
  <div class="flex min-h-0 flex-col border-t border-border bg-background"
    data-testid="model-version-attr-diff-panel">
    <div class="flex items-center justify-between gap-2 px-3 pb-1 pt-2">
      <div class="flex min-w-0 items-center gap-1.5">
        <span class="shrink-0 text-xs font-medium text-foreground">属性历史对比</span>
        <span class="truncate font-mono text-xs text-muted-foreground">{{ model.refno }}</span>
        <span class="inline-flex shrink-0 items-center rounded border px-1 text-[10px] leading-4"
          :class="statusBadge.cls">
          {{ statusBadge.label }}
        </span>
      </div>
      <div class="flex shrink-0 items-center gap-2">
        <button type="button"
          class="inline-flex h-6 items-center gap-1 rounded border border-input px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          title="飞到该构件在版本 A / B 图层里的位置"
          data-testid="attr-diff-locate"
          @click="emit('locate', model.refno)">
          <Crosshair class="h-3 w-3" />
          在 3D 中定位
        </button>
      </div>
    </div>

    <div class="min-h-0 flex-1 overflow-auto px-3 pb-1">
      <HistoryAttributeTable :refno="model.refno" :from-sesno="fromSesno" :to-sesno="toSesno" :attributes-at="attributesAt" />
    </div>
  </div>
</template>
