<script setup lang="ts">
import { computed, ref, shallowReactive, watch } from 'vue';

import type { ModelVersionAttributeRow, ModelVersionAttributes } from '@/model-source/ports';
import type { ModelUnitCompareAttributesAt, ModelUnitCompareSide } from '@/utils/modelUnitVersionCompare';

import { modelOperationError } from '@/utils/modelOperationError';
import { diffAttributeRows } from '@/utils/modelVersionAttrDiff';
import { propertyLabel, propertyValue } from '@/utils/propertyDisplay';

const props = defineProps<{
  refno: string;
  fromSesno?: number;
  toSesno?: number;
  attributesAt?: ModelUnitCompareAttributesAt;
  single?: boolean;
}>();

type Result = { data: ModelVersionAttributes } | { error: string } | null;
const sides = shallowReactive<Record<ModelUnitCompareSide, Result>>({ before: null, after: null });
const showUnchanged = ref(false);
const labels = { before: 'A', after: 'B' };
const requested = computed<ModelUnitCompareSide[]>(() => props.single ? ['before'] : ['before', 'after']);
const controllers = new Map<ModelUnitCompareSide, AbortController>();

async function loadSide(side: ModelUnitCompareSide) {
  controllers.get(side)?.abort();
  const controller = new AbortController();
  controllers.set(side, controller);
  sides[side] = null;
  try {
    if (!props.attributesAt) throw new Error('本次差异上下文没有属性数据源，请重新运行版本对比');
    const data = await props.attributesAt(side, props.refno, controller.signal);
    if (controller.signal.aborted) return;
    const expected = side === 'before' ? props.fromSesno : props.toSesno;
    if (data.exists && expected != null && data.sesno !== expected) throw new Error('返回的属性会话与所选版本不符');
    sides[side] = { data };
  } catch (error) {
    if (!controller.signal.aborted) sides[side] = { error: modelOperationError(error, '历史属性暂不可用') };
  }
}

watch(() => [props.refno, props.fromSesno, props.toSesno, props.single, props.attributesAt], (_, __, onCleanup) => {
  sides.before = sides.after = null;
  for (const side of requested.value) void loadSide(side);
  onCleanup(() => {
    for (const controller of controllers.values()) controller.abort();
    controllers.clear();
  });
}, { immediate: true });

function dataOf(side: ModelUnitCompareSide) {
  const result = sides[side];
  return result && 'data' in result ? result.data : null;
}

const before = computed(() => dataOf('before'));
const after = computed(() => dataOf('after'));
const comparable = computed(() => !!before.value && !!after.value);
const rows = computed(() => diffAttributeRows(
  before.value?.exists ? before.value.attributes : [],
  after.value?.exists ? after.value.attributes : [],
));
const changes = computed(() => rows.value.filter((row) => row.status !== 'unchanged'));
const visible = computed(() => showUnchanged.value || !comparable.value ? rows.value : changes.value);

function cellText(side: ModelUnitCompareSide, row: ModelVersionAttributeRow | null): string {
  const data = dataOf(side);
  if (!data) return sides[side] ? '未取到' : '加载中…';
  if (!data.exists) return '该版不存在';
  if (!row) return '无此属性';
  if (row.isUnset) return '未设置';
  return row.display ? propertyValue(row.isUda ? '' : row.name, row.display) : '空字符串';
}

const missing = computed(() => {
  if (before.value?.exists === false && after.value?.exists === false) return '该构件在 A / B 两个版本下都不存在';
  if (before.value?.exists === false) return props.single ? '该构件在此版本不存在' : '该构件在版本 A 不存在';
  if (after.value?.exists === false) return '该构件在版本 B 不存在';
  return null;
});
</script>

<template>
  <div class="history-attributes" data-testid="history-attribute-details">
    <div v-if="comparable && rows.length" class="attribute-options">
      <span data-testid="attr-diff-count">变更 {{ changes.length }} / {{ rows.length }}</span>
      <label class="inline-flex items-center gap-1">
        <input v-model="showUnchanged" type="checkbox" data-testid="attr-diff-show-unchanged" />
        显示未变
      </label>
    </div>
    <template v-for="side in requested" :key="side">
      <p v-if="!sides[side]" class="py-1 text-muted-foreground" role="status">{{ single ? '' : labels[side] }} 属性加载中…</p>
      <div v-else-if="'error' in sides[side]" class="attribute-notice" role="status" data-testid="attr-diff-unavailable">
        {{ single ? '' : labels[side] }} 属性暂不可用 · {{ sides[side].error }}
        <button v-if="attributesAt" type="button" class="ml-1 underline" :data-testid="'attr-retry-' + side" @click="loadSide(side)">重试{{ single ? '' : ' ' + labels[side] }}</button>
      </div>
      <p v-else-if="dataOf(side)?.complete === false" class="attribute-notice" data-testid="attr-diff-partial">
        {{ single ? '' : labels[side] }} 部分属性无法完整解析，以下为可读取的值
      </p>
    </template>
    <p v-if="missing" class="attribute-notice" data-testid="attr-diff-missing-side">{{ missing }}</p>
    <table v-if="before || after" class="w-full table-fixed border-collapse text-left" data-testid="attr-diff-table">
      <thead class="attribute-head">
        <tr>
          <th class="p-1 font-medium">属性</th>
          <th class="attribute-before">{{ single ? '会话 ' + fromSesno : 'A' + (fromSesno != null ? ' · ' + fromSesno : '') }}</th>
          <th v-if="!single" class="attribute-after">B{{ toSesno != null ? ' · ' + toSesno : '' }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in visible" :key="row.name" class="align-top"
          :data-attr-status="comparable ? row.status : 'uncompared'">
          <th scope="row" class="attribute-name" :title="row.name">{{ row.before?.isUda || row.after?.isUda ? row.name : propertyLabel(row.name) }}</th>
          <td v-for="side in requested" :key="side" class="whitespace-pre-wrap"
            :class="{ 'attribute-after': comparable && row.status !== 'unchanged' && side === 'after' && row.after }">
            {{ cellText(side, row[side]) }}
          </td>
        </tr>
        <tr v-if="!visible.length && !missing">
          <td :colspan="single ? 2 : 3" class="py-3 text-center text-muted-foreground" data-testid="attr-diff-empty">
            {{ comparable && rows.length ? '属性无差异' : '暂无可读属性' }}
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.history-attributes {
  color: var(--history-text, var(--workbench-ink));
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}
.attribute-options {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 0;
  color: var(--history-muted, var(--workbench-muted));
}
.attribute-notice { margin: 4px 0; padding: 6px; background: var(--history-soft, var(--workbench-surface)); }
.attribute-notice button {
  border: 0;
  padding: 3px;
  font: inherit;
  color: var(--history-accent, var(--workbench-blue));
  background: transparent;
  cursor: pointer;
}
th, td { padding: 6px; border-bottom: 1px solid hsl(var(--border)); text-align: left; }
th { font-weight: 500; }
.attribute-name, .attribute-head { color: var(--history-muted, var(--workbench-muted)); }
.attribute-head { background: var(--history-soft, var(--workbench-surface)); }
.attribute-before { color: var(--history-accent, var(--workbench-blue)); }
.attribute-after { color: var(--history-b, hsl(var(--success))); font-weight: 600; }
</style>
