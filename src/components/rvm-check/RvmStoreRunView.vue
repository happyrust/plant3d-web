<script setup lang="ts">
/** 一次运行（一个整根，或一个单元）：结论横幅，加「差异与原因」与「构件」双视图（#128）。 */
import { computed, ref } from 'vue';

import RvmStoreElementExplorer from './RvmStoreElementExplorer.vue';
import { runStatusKey } from './rvmStoreFormat';
import RvmStoreMismatchExplorer from './RvmStoreMismatchExplorer.vue';
import RvmStoreNotice from './RvmStoreNotice.vue';
import RvmStoreRunHeader from './RvmStoreRunHeader.vue';
import RvmStoreTabs from './RvmStoreTabs.vue';
import { useRvmStoreRun } from './useRvmStoreQueries';

const props = withDefaults(defineProps<{
  batchId: string;
  /** 根 / 单元自己的 refno */
  refno: string;
  runId: string | null;
  locatable?: boolean;
}>(), { locatable: false });

const query = useRvmStoreRun(() => ({ batchId: props.batchId, refno: props.refno, runId: props.runId }));
const run = computed(() => query.data.value ?? null);
const status = computed(() => (run.value ? runStatusKey(run.value) : null));

const tab = ref<'mismatches' | 'elements'>('mismatches');

const estimatedElements = computed<number | null>(() => {
  const c = run.value?.counts;
  if (!c) return null;
  const n = (c.both ?? 0)
    + (c.only_baseline ?? 0)
    + (c.only_generated ?? 0)
    + (c.unkeyable_baseline ?? 0)
    + (c.unkeyable_generated ?? 0)
    + (run.value?.centreline_only_baseline ?? c.centreline_only_baseline ?? 0)
    + (c.container_off ?? 0)
    + (c.container_only_baseline ?? 0)
    + (c.container_only_generated ?? 0);
  return n > 0 || status.value === 'empty' ? n : null;
});

const tabs = computed(() => [
  { id: 'mismatches' as const, label: '差异与原因', count: run.value?.mismatch_total ?? null },
  { id: 'elements' as const, label: '构件', count: estimatedElements.value },
]);
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col gap-2" data-testid="rvm-store-run-view">
    <RvmStoreNotice v-if="query.error.value" kind="error" title="读不到这次运行" :error="query.error.value" @retry="query.refetch()" />
    <RvmStoreNotice v-else-if="query.isPending.value" kind="loading" title="正在读这次运行…" :rows="3" />
    <RvmStoreNotice v-else-if="!run"
      kind="empty"
      title="库里没有这次运行"
      :detail="`rvm_check_run 里没有找到 ${refno} 在这个范围下的行；可能是这一批重跑时换了范围，回上一层再找。`" />
    <template v-else>
      <RvmStoreRunHeader :run="run" />
      <div class="border-b border-border">
        <RvmStoreTabs v-model="tab" :tabs="tabs" label="单元核对结果视图" />
      </div>
      <RvmStoreMismatchExplorer v-if="tab === 'mismatches'"
        :key="`m|${run.run_id}`"
        :scope="{ run_id: run.run_id }"
        :empty-text="status === 'empty' ? '两侧都没有可比的几何，也就没有差异行。' : '这次运行没有差异行：两侧逐件对上了。'"
        :locatable="locatable"
        :run-status="status" />
      <RvmStoreElementExplorer v-else
        :key="`e|${run.run_id}`"
        :scope="{ run_id: run.run_id, unit_refno: run.refno }"
        :empty-text="status === 'empty' ? '两侧都没有可比的几何，也就没有构件行。' : '这次运行尚未写入构件级核对行（可能是旧版运行记录）。'"
        :locatable="locatable" />
    </template>
  </section>
</template>
