<script setup lang="ts">
import { ChevronDown, ChevronRight, LocateFixed } from 'lucide-vue-next';

import HistoryAttributeTable from './HistoryAttributeTable.vue';
import NodeAttributeComparison from './NodeAttributeComparison.vue';
import { impactLabel, STATUS_CLASS, STATUS_LABEL, type ChangedElementRow } from './nodeVersionPanelFormat';

import type { ModelNodeDiffScope, ModelNodeDiffSummary } from '@/model-source';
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
  comparedInViewer: string[];
  missingLocation: string | null;
}>();

const emit = defineEmits<{
  toggleElement: [refno: string];
  retryDiff: [refno: string];
  retrySummary: [];
  locate: [row: ChangedElementRow, target?: 'unit'];
}>();

function inComparison(row: ChangedElementRow): boolean {
  return !!row.unitRefno && props.comparedInViewer.includes(row.unitRefno);
}

function canLocateElement(row: ChangedElementRow): boolean {
  return row.status !== 'deleted' || inComparison(row);
}

function locateElementTitle(row: ChangedElementRow): string {
  if (!canLocateElement(row)) {
    return row.unitRefno
      ? `B 版已删除，请先在三维中对比单元 ${row.unitRefno} 再定位`
      : 'B 版已删除，没有可对比的所属单元';
  }
  if (!inComparison(row)) return '在当前模型中定位已加载的构件';
  if (row.status === 'deleted') return '在 A 版中定位已删除的构件';
  if (row.status === 'added') return '在 B 版中定位新增的构件';
  return '在对比模型中定位';
}

function locateElement(row: ChangedElementRow): void {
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
              <div v-if="missingLocation === row.refno" class="history-message history-line" role="status">
                <span>该构件没有可定位的历史几何，已保留原视角。</span>
                <button v-if="inComparison(row) && row.refno !== row.unitRefno" type="button" class="history-action"
                  :data-testid="`model-unit-compare-locate-unit-${row.refno}`" @click="emit('locate', row, 'unit')">
                  <LocateFixed aria-hidden="true" />定位{{ row.status === 'deleted' ? ' A 版' : row.status === 'added' ? ' B 版' : '' }}所属单元
                </button>
              </div>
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
