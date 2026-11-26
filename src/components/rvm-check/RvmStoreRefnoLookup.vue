<script setup lang="ts">
/**
 * 按 refno 直接查单个构件最近一次核对结果（#128）：
 * 返回它本人那一行及记在它名下的派生件（隐式管身等），可一键跳到所属运行或在三维视图中定位。
 */
import { computed } from 'vue';

import { X } from 'lucide-vue-next';

import RvmStoreElementTable from './RvmStoreElementTable.vue';
import RvmStoreNotice from './RvmStoreNotice.vue';
import { useRvmStoreElementPage } from './useRvmStoreQueries';

import type { RvmStoreElement } from '@/api/rvmCheckStoreApi';

const props = withDefaults(defineProps<{
  refno: string;
  locatable?: boolean;
}>(), { locatable: false });

const emit = defineEmits<{
  close: [];
  'open-run': [row: RvmStoreElement];
}>();

const query = useRvmStoreElementPage(() => (props.refno ? { refno: props.refno, limit: 100 } : null));
const rows = computed(() => query.data.value?.rows ?? []);
</script>

<template>
  <section class="mb-3 rounded border border-sky-200 bg-sky-50/40 p-2.5 text-xs" data-testid="rvm-store-refno-lookup">
    <div class="mb-2 flex items-center justify-between gap-2">
      <div class="font-medium text-foreground">
        按 refno 查询构件：<span class="font-mono text-sky-800">{{ refno }}</span>
        <span v-if="!query.isPending.value && !query.error.value" class="ml-2 text-[11px] font-normal text-muted-foreground">
          （匹配 {{ rows.length }} 条记录，含属主派生件）
        </span>
      </div>
      <button type="button"
        class="inline-flex items-center gap-0.5 rounded border border-border bg-background px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
        data-testid="rvm-store-refno-close"
        @click="emit('close')">
        <X class="h-3 w-3" aria-hidden="true" />
        收起查询
      </button>
    </div>
    <RvmStoreNotice v-if="query.error.value" kind="error" title="查询构件结果失败" :error="query.error.value" @retry="query.refetch()" />
    <RvmStoreNotice v-else-if="query.isPending.value" kind="loading" title="正在查询构件核对记录…" :rows="2" />
    <RvmStoreNotice v-else-if="rows.length === 0"
      kind="empty"
      title="库里没有这个构件的核对记录"
      :detail="`rvm_check_element 里没有 refno = ${refno} 的记录（该构件所在单元尚未执行构件级 RVM 核对，或该节点本身无几何）。`" />
    <div v-else class="max-h-72 overflow-auto rounded border border-border bg-background">
      <RvmStoreElementTable :rows="rows" :show-run="true" :locatable="locatable" @open-run="emit('open-run', $event)" />
    </div>
  </section>
</template>
