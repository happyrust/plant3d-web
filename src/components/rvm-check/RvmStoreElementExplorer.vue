<script setup lang="ts">
/**
 * 单元（ZONE / 根）下的构件级核对结果视图（#128）：
 * - 总数与各判档计数来自 `/api/v1/rvm-check/element-grades`；
 * - 明细行来自 `/api/v1/rvm-check/elements`，支持按通过状态、判档、noun、派生件/未解出 refno 筛选与翻页。
 */
import { computed, ref, useId, watch } from 'vue';

import { FilterX } from 'lucide-vue-next';

import RvmStoreElementTable from './RvmStoreElementTable.vue';
import { sortedElementGradeOptions } from './rvmStoreFormat';
import RvmStoreNotice from './RvmStoreNotice.vue';
import RvmStorePager from './RvmStorePager.vue';
import { useRvmStoreElementGrades, useRvmStoreElementPage } from './useRvmStoreQueries';

import type { RvmStoreElementFilter } from '@/api/rvmCheckStoreApi';

const props = withDefaults(defineProps<{
  scope: RvmStoreElementFilter;
  emptyText?: string;
  locatable?: boolean;
}>(), { emptyText: '这个单元没有入库的构件级核对记录。', locatable: false });

const passedMode = ref<'' | 'true' | 'false'>('');
const grade = ref('');
const noun = ref('');
const nounDraft = ref('');
const identityMode = ref<'' | 'derived' | 'unresolved'>('');
const offset = ref(0);
const pageSize = ref(100);
const nounListId = useId();

watch(() => JSON.stringify(props.scope), () => {
  passedMode.value = '';
  grade.value = '';
  noun.value = '';
  nounDraft.value = '';
  identityMode.value = '';
  offset.value = 0;
});

watch([passedMode, grade, noun, identityMode, pageSize], () => {
  offset.value = 0;
});

const baseFacet = computed<RvmStoreElementFilter>(() => ({
  ...props.scope,
  passed: passedMode.value === '' ? undefined : passedMode.value === 'true',
  noun: noun.value || undefined,
  derived: identityMode.value === 'derived' ? true : undefined,
  refno_resolved: identityMode.value === 'unresolved' ? false : undefined,
}));

// 不带 grade 查一次判档分布供下拉框展示各档个数；选了 grade 时目标总数直接取该档个数，无需发第二次计数请求！
const gradesQuery = useRvmStoreElementGrades(() => baseFacet.value);
const gradeOptions = computed(() => sortedElementGradeOptions(gradesQuery.data.value?.grades));
const total = computed(() => {
  const data = gradesQuery.data.value;
  if (!data) return 0;
  if (grade.value) return data.grades?.[grade.value] ?? 0;
  return data.rows;
});

watch(total, (count) => {
  if (count > 0 && offset.value >= count) {
    offset.value = Math.floor((count - 1) / pageSize.value) * pageSize.value;
  }
});

const pageQuery = useRvmStoreElementPage(() => ({
  ...baseFacet.value,
  grade: grade.value || undefined,
  limit: pageSize.value,
  offset: offset.value,
}));

const rows = computed(() => pageQuery.data.value?.rows ?? []);
const nounHints = computed(() => [...new Set(rows.value.map((r) => r.noun).filter(Boolean))].sort());
const filtered = computed(() => !!(passedMode.value || grade.value || noun.value || identityMode.value));
const error = computed(() => gradesQuery.error.value ?? pageQuery.error.value);
const firstLoad = computed(() => gradesQuery.isPending.value || pageQuery.isPending.value);
const busy = computed(() => gradesQuery.isFetching.value || pageQuery.isFetching.value);

function applyNoun(): void {
  noun.value = nounDraft.value.trim().toUpperCase();
  nounDraft.value = noun.value;
}

function clearFilters(): void {
  passedMode.value = '';
  grade.value = '';
  noun.value = '';
  nounDraft.value = '';
  identityMode.value = '';
}

function retry(): void {
  void gradesQuery.refetch();
  void pageQuery.refetch();
}

const select = 'rounded border border-border bg-background px-1 py-0.5 text-foreground';
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col gap-2" data-testid="rvm-store-element-explorer">
    <RvmStoreNotice v-if="error" kind="error" title="读不到构件列表" :error="error" @retry="retry" />
    <RvmStoreNotice v-else-if="firstLoad" kind="loading" title="正在读构件列表…" :rows="6" />
    <RvmStoreNotice v-else-if="total === 0 && !filtered" kind="empty" title="没有构件记录" :detail="emptyText" />
    <template v-else>
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-muted-foreground" data-testid="rvm-store-element-filters">
        <span v-if="gradesQuery.data.value && !filtered" class="text-foreground" data-testid="rvm-store-element-summary">
          共 {{ gradesQuery.data.value.rows.toLocaleString('zh-CN') }} 件 ·
          <span class="text-emerald-700">通过 {{ gradesQuery.data.value.passed.toLocaleString('zh-CN') }}</span> ·
          <span :class="gradesQuery.data.value.not_passed > 0 ? 'font-semibold text-red-700' : ''">
            未通过 {{ gradesQuery.data.value.not_passed.toLocaleString('zh-CN') }}
          </span>
        </span>
        <label class="flex items-center gap-1">
          结果
          <select v-model="passedMode" :class="select" data-testid="rvm-store-element-filter-passed">
            <option value="">全部</option>
            <option value="true">通过</option>
            <option value="false">未通过</option>
          </select>
        </label>
        <label class="flex items-center gap-1">
          判档
          <select v-model="grade" :class="select" data-testid="rvm-store-element-filter-grade">
            <option value="">全部</option>
            <option v-for="opt in gradeOptions" :key="opt.grade" :value="opt.grade">
              {{ opt.label }} ({{ opt.count }})
            </option>
          </select>
        </label>
        <label class="flex items-center gap-1">
          noun
          <input v-model="nounDraft"
            :list="nounListId"
            placeholder="如 PIPE / BRAN / TUBI"
            class="w-32 rounded border border-border bg-background px-1.5 py-0.5 font-mono uppercase text-foreground"
            data-testid="rvm-store-element-filter-noun"
            @change="applyNoun"
            @keydown.enter.prevent="applyNoun" />
          <datalist :id="nounListId">
            <option v-for="item in nounHints" :key="item" :value="item" />
          </datalist>
        </label>
        <label class="flex items-center gap-1">
          标记
          <select v-model="identityMode" :class="select" data-testid="rvm-store-element-filter-identity">
            <option value="">全部</option>
            <option value="derived">仅派生件</option>
            <option value="unresolved">仅 refno 未解出</option>
          </select>
        </label>
        <button v-if="filtered"
          type="button"
          class="inline-flex items-center gap-0.5 rounded border border-border bg-background px-1.5 py-0.5 text-foreground hover:bg-muted"
          data-testid="rvm-store-element-clear-filters"
          @click="clearFilters">
          <FilterX class="h-3 w-3" aria-hidden="true" />
          清除筛选
        </button>
      </div>

      <RvmStoreNotice v-if="rows.length === 0" kind="empty" title="当前筛选下没有匹配的构件" detail="调整或清除上方的筛选条件再看。" />
      <div v-else class="min-h-0 flex-1 overflow-auto rounded border border-border">
        <RvmStoreElementTable :rows="rows" :locatable="locatable" />
      </div>

      <RvmStorePager v-model:offset="offset"
        v-model:page-size="pageSize"
        :total="total"
        :shown="rows.length"
        :busy="busy" />
    </template>
  </section>
</template>
