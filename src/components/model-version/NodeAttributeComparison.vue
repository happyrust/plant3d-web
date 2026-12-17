<script setup lang="ts">
import { computed, ref } from 'vue';

import { ChevronDown, ChevronRight } from 'lucide-vue-next';

import HistoryAttributeTable from './HistoryAttributeTable.vue';
import { DIFF_KIND_LABEL, diffSourceText, historyValueText, membersText } from './nodeVersionPanelFormat';

import type { ModelUnitCompareAttributesAt } from '@/utils/modelUnitVersionCompare';

import { emptyNetDiffText, type AttributeNetDiffView } from '@/utils/nodeVersionTimeline';
import { propertyLabel } from '@/utils/propertyDisplay';

const props = defineProps<{
  refno: string;
  before: number;
  after: number;
  net: AttributeNetDiffView | 'loading' | string | null;
  attributesAt: ModelUnitCompareAttributesAt;
}>();
const emit = defineEmits<{ retry: [] }>();
const diff = computed(() => typeof props.net === 'object' ? props.net : null);
const includeStamps = ref(false);
const expanded = ref(false);
const businessRows = computed(() => diff.value?.changes.filter((change) => !change.stamp) ?? []);
const visible = computed(() => includeStamps.value ? diff.value?.changes ?? [] : businessRows.value);
</script>

<template>
  <section class="history-net">
    <p v-if="net === 'loading'" role="status" class="py-2 text-muted-foreground" data-testid="model-unit-compare-attr-loading">正在计算属性净差…</p>
    <div v-else-if="typeof net === 'string'" class="history-message" role="status" data-testid="model-unit-compare-attr-error">
      属性净差暂不可用 · {{ net }}
      <button type="button" class="history-action" @click="emit('retry')">重试净差</button>
    </div>
    <template v-if="diff">
      <div class="history-line">
        <strong>属性净差<template v-if="!diff.attributesUnavailable"> · {{ businessRows.length }} 项变化</template></strong>
        <span v-if="diff.kind && diff.kind !== 'modified'" class="history-secondary" data-testid="model-unit-compare-attr-kind">
          {{ DIFF_KIND_LABEL[diff.kind] }}
        </span>
        <label v-if="diff.changes.length > businessRows.length" class="history-secondary">
          <input v-model="includeStamps" type="checkbox" data-testid="history-include-stamps" />显示系统标记
        </label>
      </div>
      <p v-if="diff.createdAt !== null || diff.deletedAt !== null" class="history-secondary">
        <template v-if="diff.createdAt !== null">创建于会话 {{ diff.createdAt }} </template>
        <template v-if="diff.deletedAt !== null">删除于会话 {{ diff.deletedAt }}</template>
      </p>
      <div v-if="diff.membersTouched || diff.ownerTouched" data-testid="model-unit-compare-attr-members">
        <p v-if="diff.members">成员 {{ membersText(diff.members) }}</p>
        <p v-else-if="diff.membersTouched">期间成员有调整，详见逐次记录</p>
        <p v-if="diff.owner">所属对象 {{ diff.owner[0] }} → {{ diff.owner[1] }}</p>
        <p v-else-if="diff.ownerTouched">期间所属对象有调整，详见逐次记录</p>
      </div>
      <div class="history-net-table" data-testid="model-unit-compare-attr-table" :data-source="diff.source">
        <div class="history-values history-headings">
          <span>属性</span><span class="history-a">A · {{ before }}</span><span class="history-b-value">B · {{ after }}</span>
        </div>
        <p v-if="diff.attributesUnavailable" class="history-message">属性数据不完整 · {{ diff.attributesUnavailable }}</p>
        <div v-for="change in visible" :key="change.name"
          class="history-values" :class="{ 'history-secondary': change.stamp }">
          <span :title="change.name">{{ propertyLabel(change.name) }}<span v-if="change.stamp"> · 系统标记</span><span v-if="change.hops > 1"> ×{{ change.hops }}</span></span>
          <span class="whitespace-pre-wrap">{{ historyValueText(change.name, change.before, diff.kind === 'created') }}</span>
          <span class="history-b-value font-medium">{{ historyValueText(change.name, change.after, diff.kind === 'deleted') }}</span>
        </div>
        <p v-if="!visible.length && !diff.attributesUnavailable" class="history-message">
          {{ emptyNetDiffText(diff, 0) }}
        </p>
      </div>
      <p v-for="warning in diff.warnings" :key="warning" class="history-secondary">{{ warning }}</p>
      <p class="history-secondary" data-testid="model-unit-compare-attr-source">{{ diffSourceText(diff) }}</p>
    </template>
    <button type="button" class="history-action attribute-disclosure"
      data-testid="history-toggle-details" :aria-expanded="expanded" @click="expanded = !expanded">
      <ChevronDown v-if="expanded" aria-hidden="true" /><ChevronRight v-else aria-hidden="true" />
      两版属性明细 <span class="history-secondary">{{ refno }}</span>
    </button>
    <HistoryAttributeTable v-if="expanded" :refno="refno" :from-sesno="before" :to-sesno="after" :attributes-at="attributesAt" />
  </section>
</template>
