<script setup lang="ts">
import { ChevronDown, ChevronRight, LocateFixed } from 'lucide-vue-next';

import HistoryAttributeTable from './HistoryAttributeTable.vue';
import NodeAttributeComparison from './NodeAttributeComparison.vue';
import { impactLabel, STATUS_CLASS, STATUS_LABEL, type ChangedElementRow } from './nodeVersionPanelFormat';

import type { ModelNodeDiffScope, ModelNodeDiffStatus, ModelNodeDiffSummary } from '@/model-source';
import type { ModelUnitCompareAttributesAt } from '@/utils/modelUnitVersionCompare';
import type { AttributeNetDiffView } from '@/utils/nodeVersionTimeline';

import { nounLabel } from '@/utils/propertyDisplay';

const props = defineProps<{
  scope: ModelNodeDiffScope;
  refno: string;
  attributesAt: ModelUnitCompareAttributesAt;
  singleSesno: number | null;
  pairReady: boolean;
  beforeSesno: number | null;
  afterSesno: number | null;
  /** `仅自身`：节点自己那一格净差 */
  loadingSelfDiff: boolean;
  selfDiffError: string | null;
  selfDiff: AttributeNetDiffView | null;
  /** `所有子节点`：差异摘要与有变的构件清单 */
  diffSummaryUnavailable: boolean;
  loadingSummary: boolean;
  diffSummaryError: string | null;
  diffSummary: ModelNodeDiffSummary | null;
  changedElementRows: ChangedElementRow[];
  expandedElement: string | null;
  /** 展开的构件 → 它的净差；还在算是 'loading'，失败是一句话 */
  elementDiffs: Map<string, AttributeNetDiffView | 'loading' | string>;
  /** 三维里装着 A / B 时，B 侧已删的构件也能「定位」 */
  compareActive: boolean;
}>();

const emit = defineEmits<{
  toggleElement: [refno: string];
  retryDiff: [refno: string];
  retrySummary: [];
  locate: [row: { refno: string; status: ModelNodeDiffStatus }];
}>();

/**
 * 每行的「定位」（设计稿 S3）：三维里装着 A / B 时飞到隔离图层里的它（幽灵也找得到），没装时回落到主图层里的同一 refno。
 * B 侧已删且三维里没装 A / B 时置灰：当前会话里已经没有它，环境模型里找不到。
 */
function canLocateElement(row: { status: ModelNodeDiffStatus }): boolean {
  return props.compareActive || row.status !== 'deleted';
}

function locateElementTitle(row: { status: ModelNodeDiffStatus }): string {
  if (!canLocateElement(row)) return 'B 版已删除，请先在三维中对比再定位';
  return props.compareActive ? '在对比模型中定位' : '在当前模型中定位已加载的构件';
}

function locateElement(row: { refno: string; status: ModelNodeDiffStatus }): void {
  if (!canLocateElement(row)) return;
  emit('locate', row);
}
</script>

<template>
  <section class="mt-2" data-testid="model-unit-compare-attributes">
    <template v-if="!pairReady || beforeSesno === null || afterSesno === null">
      <p class="py-2 text-xs text-muted-foreground">选择两次不同的保存会话即可对比，A 早于 B。</p>
      <HistoryAttributeTable v-if="singleSesno !== null" single :refno="refno" :from-sesno="singleSesno" :attributes-at="attributesAt" />
    </template>
    <NodeAttributeComparison v-else-if="scope === 'self'" :key="refno" :refno="refno" :before="beforeSesno" :after="afterSesno"
      :net="loadingSelfDiff ? 'loading' : selfDiffError ?? selfDiff" :attributes-at="attributesAt"
      @retry="emit('retryDiff', refno)" />
    <template v-else>
      <div v-if="diffSummaryUnavailable" class="history-message" data-testid="model-unit-compare-summary-missing">
        子节点差异摘要暂不可用，可切换到「仅自身」查看节点属性。
        <button type="button" class="history-action" @click="emit('retrySummary')">重试摘要</button>
      </div>
      <p v-else-if="loadingSummary" class="py-3 text-center text-xs text-muted-foreground">正在汇总差异…</p>
      <p v-else-if="diffSummaryError" class="history-message history-error">{{ diffSummaryError }} <button type="button" class="underline" @click="emit('retrySummary')">重试摘要</button></p>
      <template v-else-if="diffSummary">
        <div class="font-semibold">A {{ beforeSesno }} → B {{ afterSesno }} · 变更构件 {{ changedElementRows.length }} 个</div>
        <ul class="history-elements" data-testid="model-unit-compare-changed-elements">
          <li v-for="row in changedElementRows" :key="row.refno">
            <div class="element-line">
              <button type="button" class="element-toggle" :data-testid="`model-unit-compare-element-${row.refno}`"
                :aria-expanded="expandedElement === row.refno" @click="emit('toggleElement', row.refno)">
                <ChevronDown v-if="expandedElement === row.refno" aria-hidden="true" /><ChevronRight v-else aria-hidden="true" />
                <span>
                  <strong>{{ nounLabel(row.noun) }} {{ row.refno }}</strong>
                  <span v-if="row.isNode" class="history-a"> 本节点</span>
                  <span v-if="row.unitRefno && row.unitRefno !== row.refno" class="block history-secondary">{{ nounLabel(row.unitNoun) }} {{ row.unitRefno }} 下</span>
                </span>
                <span :class="STATUS_CLASS[row.status]">{{ STATUS_LABEL[row.status] }}<template v-if="row.impact && row.impact !== 'noop' && row.impact !== 'tombstone'"> · {{ impactLabel(row.impact) }}</template></span>
              </button>
              <button type="button" class="history-icon" :data-testid="`model-unit-compare-element-locate-${row.refno}`"
                :disabled="!canLocateElement(row)" :title="locateElementTitle(row)" :aria-label="'定位 ' + row.refno"
                @click.stop="locateElement(row)">
                <LocateFixed aria-hidden="true" />
              </button>
            </div>
            <div v-if="expandedElement === row.refno" class="element-detail" :data-testid="`model-unit-compare-element-diff-${row.refno}`">
              <NodeAttributeComparison :refno="row.refno" :before="beforeSesno" :after="afterSesno"
                :net="elementDiffs.get(row.refno) ?? null" :attributes-at="attributesAt" @retry="emit('retryDiff', row.refno)" />
            </div>
          </li>
          <li v-if="changedElementRows.length === 0" class="py-3 text-center text-xs text-muted-foreground">所选版本间，该节点及子节点均无变化</li>
        </ul>
      </template>
    </template>
  </section>
</template>
