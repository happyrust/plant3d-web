<script setup lang="ts">
import { computed } from 'vue';

import {
  DIFF_KIND_CLASS,
  DIFF_KIND_LABEL,
  impactLabel,
  diffSourceText,
  membersText,
  STATUS_CLASS,
  STATUS_LABEL,
  type ChangedElementRow,
} from './nodeVersionPanelFormat';

import type { ModelNodeDiffScope, ModelNodeDiffStatus, ModelNodeDiffSummary } from '@/model-source';

import { modelOperationError } from '@/utils/modelOperationError';
import { emptyNetDiffText, type AttributeNetDiffView } from '@/utils/nodeVersionTimeline';
import { nounLabel, propertyLabel, propertyValue } from '@/utils/propertyDisplay';

/**
 * 节点版本面板的「属性对比」tab（版本对比审核计划 P2-2 从 `ModelUnitVersionComparePanel` 拆出）：
 * `仅自身` 下是节点自己 A → B 的一格净差（表 + 去向 + 成员 / owner + 取数口径）；`所有子节点` 下是差异摘要里有变的构件清单，
 * 每行可展开看它的净差、行尾一颗「定位」。只画与发事件，取数在面板（`loadSelfDiff` / `toggleElementDiff`）；
 * `data-testid` 与拆出前逐字相同。
 */

const props = defineProps<{
  scope: ModelNodeDiffScope;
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

/** 「显示系统标记」：与模型对比 tab 的「包含未变化」是同一个开关（拆出前就共用 `includeUnchanged`） */
const includeUnchanged = defineModel<boolean>('includeUnchanged', { required: true });

const emit = defineEmits<{
  toggleElement: [refno: string];
  locate: [row: { refno: string; status: ModelNodeDiffStatus }];
}>();

/** 属性对比（仅自身）表里实际列出的行：戳（`CACHID` 一类）缺省不列，勾「显示系统标记」才列 */
const selfDiffVisible = computed(() => (props.selfDiff?.changes ?? []).filter((change) => includeUnchanged.value || !change.stamp));
/** 「n 项变化」只数属性行（不含戳）；成员 / owner 另说一句 */
const selfDiffCount = computed(() => (props.selfDiff?.changes ?? []).filter((change) => !change.stamp).length);

/** 展开的构件那一格已经算出来的净差；还在算 / 失败（字串）时为 null */
function elementDiffView(refno: string): AttributeNetDiffView | null {
  const entry = props.elementDiffs.get(refno);
  return entry && typeof entry === 'object' ? entry : null;
}

function toggleElementDiff(refno: string): void {
  emit('toggleElement', refno);
}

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
    <p v-if="!pairReady" class="py-3 text-center text-xs text-muted-foreground">请选择两个版本，A 早于 B</p>
    <template v-else-if="scope === 'self'">
      <p v-if="loadingSelfDiff" class="py-3 text-center text-xs text-muted-foreground" data-testid="model-unit-compare-attr-loading">正在对比属性…</p>
      <div v-else-if="selfDiffError" class="rounded-md border border-border bg-muted/20 p-2 text-[11px] text-muted-foreground" data-testid="model-unit-compare-attr-error">
        {{ selfDiffError }}。可在三维对比后查看模型树底部的属性差异。
      </div>
      <template v-else-if="selfDiff">
        <div class="flex items-center justify-between gap-2 text-[11px]">
          <span class="font-semibold text-foreground">
            A {{ beforeSesno }} → B {{ afterSesno }} · {{ selfDiffCount }} 项变化
            <span v-if="selfDiff.kind" class="ml-1 rounded px-1.5 py-0.5 text-[10px] font-normal" :class="DIFF_KIND_CLASS[selfDiff.kind]" data-testid="model-unit-compare-attr-kind">
              {{ DIFF_KIND_LABEL[selfDiff.kind] }}<template v-if="selfDiff.impact"> · {{ impactLabel(selfDiff.impact) }}</template>
            </span>
          </span>
          <label class="flex items-center gap-1 text-muted-foreground">
            <input v-model="includeUnchanged" type="checkbox" />显示系统标记
          </label>
        </div>
        <p v-if="selfDiff.kind === 'created' && selfDiff.source === 'server'" class="mt-1 text-[10px] text-amber-700">
          A 版无此节点，仅显示 B 版属性。
        </p>
        <p v-else-if="selfDiff.kind === 'deleted' && selfDiff.source === 'server'" class="mt-1 text-[10px] text-amber-700">
          B 版已删除该节点，仅显示 A 版属性。
        </p>
        <p v-else-if="selfDiff.createdAt !== null || selfDiff.deletedAt !== null" class="mt-1 text-[10px] text-amber-700">
          <template v-if="selfDiff.createdAt !== null">创建于版本 {{ selfDiff.createdAt }}。</template>
          <template v-if="selfDiff.deletedAt !== null">删除于版本 {{ selfDiff.deletedAt }}。</template>
        </p>
        <p v-if="selfDiff.members || selfDiff.owner" class="mt-1 text-[10px] text-muted-foreground" data-testid="model-unit-compare-attr-members">
          <template v-if="selfDiff.members">成员 {{ membersText(selfDiff.members) }}</template>
          <template v-if="selfDiff.members && selfDiff.owner"> · </template>
          <template v-if="selfDiff.owner">所属对象 {{ selfDiff.owner[0] }} → {{ selfDiff.owner[1] }}</template>
        </p>
        <p v-else-if="selfDiff.membersTouched || selfDiff.ownerTouched" class="mt-1 text-[10px] text-muted-foreground">
          <template v-if="selfDiff.membersTouched">成员</template><template v-if="selfDiff.membersTouched && selfDiff.ownerTouched">、</template><template v-if="selfDiff.ownerTouched">所属对象</template>有变更，详情见时间线。
        </p>
        <p v-if="selfDiff.attributesUnavailable && selfDiffVisible.length" class="mt-1 text-[10px] text-amber-700">部分属性无法显示</p>
        <div class="mt-2 overflow-hidden rounded-md border border-border" data-testid="model-unit-compare-attr-table" :data-source="selfDiff.source">
          <div class="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-2 bg-muted/40 px-2 py-1 text-[10px] text-muted-foreground">
            <span>属性</span><span class="font-semibold text-blue-700">A · {{ beforeSesno }}</span><span class="font-semibold text-emerald-700">B · {{ afterSesno }}</span>
          </div>
          <div v-for="change in selfDiffVisible" :key="change.name"
            class="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-2 border-t border-border px-2 py-1 text-[10px]"
            :class="change.stamp ? 'bg-slate-50 text-slate-500' : 'bg-amber-50/60'">
            <span class="break-all font-medium" :title="change.name">{{ propertyLabel(change.name) }}<span v-if="change.stamp" class="ml-1 rounded bg-slate-200 px-1 text-[9px] font-normal">系统标记</span><span v-if="change.hops > 1" class="ml-1 text-[9px] font-normal text-muted-foreground">×{{ change.hops }}</span></span>
            <span class="break-all font-mono text-muted-foreground">{{ propertyValue(change.name, change.before) }}</span>
            <span class="break-all font-mono font-semibold text-foreground">{{ propertyValue(change.name, change.after) }}</span>
          </div>
          <p v-if="selfDiffVisible.length === 0" class="border-t border-border px-2 py-2 text-center text-[10px] text-muted-foreground">
            {{ emptyNetDiffText(selfDiff, 0) }}
          </p>
        </div>
        <p v-if="selfDiff.warnings.length" class="mt-1 text-[10px] text-muted-foreground">{{ modelOperationError(selfDiff.warnings[0], '部分属性可能不完整') }}</p>
        <p class="mt-1 text-[10px] text-muted-foreground" data-testid="model-unit-compare-attr-source">{{ diffSourceText(selfDiff) }}</p>
      </template>
    </template>
    <template v-else>
      <div v-if="diffSummaryUnavailable" class="rounded-md border border-border bg-muted/20 p-2 text-[11px] text-muted-foreground" data-testid="model-unit-compare-summary-missing">
        暂不支持子节点变更清单，可在三维中查看几何差异。
      </div>
      <p v-else-if="loadingSummary" class="py-3 text-center text-xs text-muted-foreground">正在汇总差异…</p>
      <p v-else-if="diffSummaryError" class="rounded-md border border-destructive/30 bg-destructive/5 p-2 text-xs text-destructive">{{ diffSummaryError }}</p>
      <template v-else-if="diffSummary">
        <div class="text-[11px] font-semibold text-foreground">A {{ beforeSesno }} → B {{ afterSesno }} · 变更构件 {{ changedElementRows.length }} 个</div>
        <ul class="mt-2 space-y-1" data-testid="model-unit-compare-changed-elements">
          <li v-for="row in changedElementRows" :key="row.refno" class="rounded-md border" :class="row.isNode ? 'border-primary bg-primary/5' : 'border-border'">
            <div class="flex items-stretch">
              <button type="button" class="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-xs hover:bg-muted/40"
                :data-testid="`model-unit-compare-element-${row.refno}`"
                @click="toggleElementDiff(row.refno)">
                <span class="text-[10px] text-muted-foreground">{{ expandedElement === row.refno ? '▾' : '▸' }}</span>
                <span class="min-w-0 break-all font-mono font-semibold">{{ nounLabel(row.noun) }} {{ row.refno }}</span>
                <span v-if="row.isNode" class="rounded bg-primary/10 px-1 py-0.5 text-[10px] text-primary">本节点</span>
                <span v-if="row.unitRefno && row.unitRefno !== row.refno" class="truncate text-[10px] text-muted-foreground">所属{{ nounLabel(row.unitNoun) }} {{ row.unitRefno }}</span>
                <span class="ml-auto shrink-0 rounded px-1.5 py-0.5 text-[10px]" :class="STATUS_CLASS[row.status]">{{ STATUS_LABEL[row.status] }}<template v-if="row.status !== 'noop' && row.impact !== 'tombstone'"> · {{ impactLabel(row.impact) }}</template></span>
              </button>
              <button type="button" class="shrink-0 border-l border-border px-2 text-[10px] text-muted-foreground hover:bg-muted/40 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                :data-testid="`model-unit-compare-element-locate-${row.refno}`"
                :disabled="!canLocateElement(row)"
                :title="locateElementTitle(row)"
                @click.stop="locateElement(row)">
                定位
              </button>
            </div>
            <div v-if="expandedElement === row.refno" class="border-t border-border px-2 py-1.5 text-[10px]" :data-testid="`model-unit-compare-element-diff-${row.refno}`">
              <template v-if="elementDiffs.get(row.refno) === 'loading'">正在对比属性…</template>
              <template v-else-if="typeof elementDiffs.get(row.refno) === 'string'">
                <span class="text-amber-700">{{ elementDiffs.get(row.refno) }}</span>
              </template>
              <template v-else-if="elementDiffView(row.refno)">
                <p v-if="elementDiffView(row.refno)!.kind === 'created' && elementDiffView(row.refno)!.source === 'server'" class="text-amber-700">新增构件，仅显示 B 版属性</p>
                <p v-else-if="elementDiffView(row.refno)!.kind === 'deleted' && elementDiffView(row.refno)!.source === 'server'" class="text-amber-700">已删除构件，仅显示 A 版属性</p>
                <div v-for="change in elementDiffView(row.refno)!.changes" :key="change.name"
                  class="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-2 py-0.5" :class="change.stamp ? 'text-slate-500' : ''">
                  <span class="break-all font-medium" :title="change.name">{{ propertyLabel(change.name) }}<span v-if="change.stamp" class="ml-1 rounded bg-slate-200 px-1 text-[9px] font-normal">系统标记</span></span>
                  <span class="break-all font-mono text-muted-foreground">{{ propertyValue(change.name, change.before) }}</span>
                  <span class="break-all font-mono font-semibold">{{ propertyValue(change.name, change.after) }}</span>
                </div>
                <p v-if="elementDiffView(row.refno)!.changes.length === 0" class="text-muted-foreground">{{ emptyNetDiffText(elementDiffView(row.refno)!, 0) }}</p>
                <p v-if="elementDiffView(row.refno)!.members" class="text-muted-foreground">成员 {{ membersText(elementDiffView(row.refno)!.members!) }}</p>
                <p v-else-if="elementDiffView(row.refno)!.membersTouched" class="text-muted-foreground">成员有变更</p>
                <p v-if="elementDiffView(row.refno)!.owner" class="text-muted-foreground">所属对象 {{ elementDiffView(row.refno)!.owner![0] }} → {{ elementDiffView(row.refno)!.owner![1] }}</p>
                <p v-if="elementDiffView(row.refno)!.source === 'folded'" class="text-muted-foreground">按历史记录汇总</p>
              </template>
            </div>
          </li>
          <li v-if="changedElementRows.length === 0" class="py-3 text-center text-xs text-muted-foreground">所选版本间无变更</li>
        </ul>
      </template>
    </template>
  </section>
</template>
