<script setup lang="ts">
import { computed } from 'vue';

import { Box, Columns2, Monitor, RefreshCw, X } from 'lucide-vue-next';

import { STATUS_CLASS, STATUS_LABEL } from './nodeVersionPanelFormat';

import type { ModelNodeDiffGroup, ModelNodeDiffScope, ModelNodeDiffSummary } from '@/model-source';

import { modelOperationError } from '@/utils/modelOperationError';
import {
  countGroupProjections,
  formatModelUnitVersionTime,
  modelUnitVersionAbsentNote,
  MODEL_UNIT_COMPARE_MAX_UNITS,
  type ModelUnitCompareSide,
  type ModelUnitCompareViewMode,
  type ModelUnitGeometryDiff,
  type ModelUnitGeometryStatus,
  type ModelUnitVersionCompareRuntimeState,
} from '@/utils/modelUnitVersionCompare';
import { nounLabel } from '@/utils/propertyDisplay';

/**
 * 节点版本面板的「模型对比」tab（版本对比审核计划 P2-2 从 `ModelUnitVersionComparePanel` 拆出）：差异摘要卡、「在三维中对比」、
 * 多单元装载进度、阈值确认框、分组列表与总按钮、三维查看运行态卡（单视口 / 分屏 / 只看差异 / 环境）、几何差异摘要与清单。
 * 只画与发事件，装载 / 释放 / 事件派发都在面板；`data-testid` 与拆出前逐字相同。
 */

const props = defineProps<{
  scope: ModelNodeDiffScope;
  pairReady: boolean;
  beforeSesno: number | null;
  afterSesno: number | null;
  hasUnit: boolean;
  /** 对比按这个单元跑；查的是构件时是解出来的所属单元根 */
  comparedUnitRefno: string;
  /** 查的是单元里的某个构件时才有：清单里那一行高亮、标「本构件」 */
  queriedElementRefno: string | null;
  diffSummary: ModelNodeDiffSummary | null;
  loadingSummary: boolean;
  diffSummaryUnavailable: boolean;
  diffSummaryError: string | null;
  /** `所有子节点` 下有几何要重算的组，每组一个「在三维中对比」 */
  geometryGroups: ModelNodeDiffGroup[];
  comparing: boolean;
  loadingVersions: boolean;
  /** 多单元一次装载的进度「正在生成历史投影 n / m」；m ≤ 2 不露 */
  compareProgress: { done: number; total: number; current: string[] } | null;
  /** 阈值确认（P2-b）待确认的那批组；null = 没在问 */
  pendingGroupsConfirm: ModelNodeDiffGroup[] | null;
  /** 三维里当前装的是哪几个单元 */
  comparedInViewer: string[];
  /** 视口回报的运行态；null = 三维里没在对比 */
  compareRuntime: ModelUnitVersionCompareRuntimeState | null;
  compareCompleted: boolean;
  /** 本次对比的几何差异行（全部，含 unchanged） */
  rows: ModelUnitGeometryDiff[];
  /** 两个版本几何相同的承诺（只加载了一次） */
  sameGeometry: boolean;
}>();

const statusFilter = defineModel<'all' | Exclude<ModelUnitGeometryStatus, 'unchanged'>>('statusFilter', { required: true });
/** 「包含未变化」：仅影响几何差异列表 */
const includeUnchanged = defineModel<boolean>('includeUnchanged', { required: true });

const emit = defineEmits<{
  run: [];
  retrySummary: [];
  runGroup: [group: ModelNodeDiffGroup];
  runGroups: [groups: readonly ModelNodeDiffGroup[]];
  confirm: [choice: 'all' | 'top' | 'cancel'];
  close: [];
  setViewMode: [viewMode: ModelUnitCompareViewMode];
  setSide: [side: ModelUnitCompareSide];
  setDiffOnly: [diffOnly: boolean];
  refreshEnvironment: [];
  focusRow: [refno: string];
}>();

const summary = computed(() => {
  const counts: Record<ModelUnitGeometryStatus, number> = { added: 0, deleted: 0, modified: 0, unchanged: 0 };
  for (const row of props.rows) counts[row.status] += 1;
  return counts;
});
const noGeometryDifference = computed(() => props.compareCompleted
  && summary.value.added === 0
  && summary.value.deleted === 0
  && summary.value.modified === 0);
const visibleRows = computed(() => props.rows.filter((row) => {
  if (!includeUnchanged.value && row.status === 'unchanged') return false;
  return statusFilter.value === 'all' || row.status === statusFilter.value;
}));

/** 总按钮 / 确认框上的「N 个单元 · 约 M 份历史投影」 */
const groupsProjectionText = computed(() => `${props.geometryGroups.length} 个单元 · 约 ${countGroupProjections(props.geometryGroups)} 份历史投影`);

/** 视口那边正在对比的那份 `rows` 里有没有非 unchanged 的行（没有就把「三维只看差异」置灰） */
const compareRuntimeHasGeometryDifference = computed(() => (
  (props.compareRuntime?.detail.rows ?? []).some((row) => row.status !== 'unchanged')
));

/** 多单元一次装载时，这一侧不存在（tombstone）的那几个单元根：A / B 卡上列出来（并起来的那一侧只有全空才标 tombstone） */
function absentUnits(detail: ModelUnitVersionCompareRuntimeState['detail'], side: ModelUnitCompareSide): string[] {
  return (detail.units ?? []).filter((unit) => unit[side].version.impactKind === 'tombstone').map((unit) => unit.unitRefno);
}

function runCompare(): void { emit('run'); }
function runCompareGroup(group: ModelNodeDiffGroup): void { emit('runGroup', group); }
function runCompareGroups(groups: readonly ModelNodeDiffGroup[]): void { emit('runGroups', groups); }
function confirmGroups(choice: 'all' | 'top' | 'cancel'): void { emit('confirm', choice); }
function closeCompare(): void { emit('close'); }
function setCompareViewMode(viewMode: ModelUnitCompareViewMode): void { emit('setViewMode', viewMode); }
function setCompareSide(side: ModelUnitCompareSide): void { emit('setSide', side); }
function setCompareDiffOnly(diffOnly: boolean): void { emit('setDiffOnly', diffOnly); }
function refreshCompareEnvironment(): void { emit('refreshEnvironment'); }
function focusRow(refno: string): void { emit('focusRow', refno); }
</script>

<template>
  <section class="history-model" data-testid="model-unit-compare-model">
    <div v-if="diffSummary && pairReady" class="model-summary" data-testid="model-unit-compare-diff-summary">
      <div class="font-semibold">A {{ beforeSesno }} → B {{ afterSesno }} · 差异摘要</div>
      <div class="model-counts">
        <span class="history-a">变更单元 {{ diffSummary.units.changed }}</span>
        <span class="history-secondary">未变单元 {{ diffSummary.units.unchanged }}<template v-if="!diffSummary.units.complete">+</template></span>
        <span class="history-added">新增 {{ diffSummary.elements.added }}</span>
        <span class="history-removed">删除 {{ diffSummary.elements.deleted }}</span>
        <span class="history-modified">修改 {{ diffSummary.elements.modified }}</span>
        <span class="history-secondary">几何未变 {{ diffSummary.elements.noop }}</span>
      </div>
      <p v-if="diffSummary.needsConfirm" class="history-message" data-testid="model-unit-compare-needs-confirm">
        变更单元超过 {{ diffSummary.confirmThresholdUnits }} 个，预计生成 {{ diffSummary.estimatedProjections }} 份历史投影。可按组查看，全部加载前需确认。
      </p>
      <p v-if="diffSummary.warnings.length" class="mt-1 text-[11px] text-muted-foreground">{{ diffSummary.warnings[0] }}</p>
    </div>
    <p v-else-if="loadingSummary" class="history-secondary">正在汇总差异…</p>
    <div v-else-if="pairReady && (diffSummaryUnavailable || diffSummaryError)" class="history-message" role="status" data-testid="model-unit-compare-summary-missing">
      <span v-if="diffSummaryError">差异摘要加载失败 · {{ diffSummaryError }}</span>
      <span v-else>差异摘要暂不可用。{{ hasUnit ? '可直接在三维中对比。' : '可选择具体单元查看模型。' }}</span>
      <button type="button" class="history-action" data-testid="history-model-retry-summary" @click="emit('retrySummary')">重试摘要</button>
    </div>
    <p v-else-if="!pairReady" class="history-message">请选择两个版本进行模型对比，A 早于 B。</p>

    <div v-if="!compareCompleted || !compareRuntime" class="history-line model-start">
      <button type="button" :class="compareCompleted ? 'history-action' : 'history-primary'"
        data-testid="model-unit-compare-run"
        :disabled="comparing || loadingVersions || !hasUnit || !pairReady"
        :title="hasUnit ? `装载 ${comparedUnitRefno} 的 A / B 两版` : '此节点没有所属单元，请选择具体的模型单元'"
        @click="runCompare">
        <Box aria-hidden="true" />
        {{ comparing ? '正在比较…' : compareCompleted ? '重新对比' : (scope === 'subtree' && geometryGroups.length > 1 ? `在三维中对比 · ${comparedUnitRefno}` : '在三维中对比') }}
      </button>
    </div>

    <!-- 多单元一次装载的进度（P2-a，设计稿 S2b「正在生成历史投影 3 / 4」）：份 = 要去 history/generate 的单元@sesno；单单元（≤ 2 份）不露 -->
    <div v-if="compareProgress && compareProgress.total > 2"
      class="history-message" role="status"
      data-testid="model-unit-compare-progress"
      :data-done="compareProgress.done"
      :data-total="compareProgress.total">
      <div class="flex items-center justify-between gap-2">
        <span class="font-semibold">正在生成历史投影 {{ compareProgress.done }} / {{ compareProgress.total }}</span>
        <span class="truncate font-mono text-[11px] opacity-75">{{ compareProgress.current.join(' · ') }}</span>
      </div>
      <div class="mt-1 h-1 overflow-hidden bg-muted">
        <div class="h-full bg-brand" :style="{ width: `${Math.round((compareProgress.done / Math.max(1, compareProgress.total)) * 100)}%` }" />
      </div>
    </div>

    <!-- 阈值确认（P2-b，设计稿 S2b ②）：超过单次加载上限或服务端说要确认时先问；「仅加载变化最大的 N 个」按组内变更数排 -->
    <div v-if="pendingGroupsConfirm"
      class="history-message" aria-label="确认加载历史单元"
      data-testid="model-unit-compare-confirm"
      role="alertdialog">
      <div class="font-semibold">
        将加载 {{ pendingGroupsConfirm.length }} 个单元，约 {{ countGroupProjections(pendingGroupsConfirm) }} 份历史投影
        <template v-if="pendingGroupsConfirm.length > MODEL_UNIT_COMPARE_MAX_UNITS">，超过单次加载上限 {{ MODEL_UNIT_COMPARE_MAX_UNITS }} 个</template>
        <template v-else-if="diffSummary?.needsConfirm">，超过确认阈值 {{ diffSummary.confirmThresholdUnits }} 个</template>
      </div>
      <div class="mt-0.5 opacity-80">单元较多时生成需要更长时间，可分组查看。</div>
      <div class="mt-1.5 flex flex-wrap gap-1.5">
        <button type="button"
          class="history-primary"
          data-testid="model-unit-compare-confirm-all"
          @click="confirmGroups('all')">
          全部生成
        </button>
        <button v-if="pendingGroupsConfirm.length > MODEL_UNIT_COMPARE_MAX_UNITS"
          type="button"
          class="history-action"
          data-testid="model-unit-compare-confirm-top"
          @click="confirmGroups('top')">
          仅加载变化最大的 {{ MODEL_UNIT_COMPARE_MAX_UNITS }} 个
        </button>
        <button type="button"
          class="history-action"
          data-testid="model-unit-compare-confirm-cancel"
          @click="confirmGroups('cancel')">
          取消
        </button>
      </div>
    </div>

    <!-- 设计稿 S2 那一颗总按钮：变了的单元一起进三维（P2-a）；只有一组时没必要，组里那颗就是。放在分组列表外（e2e 数的是列表里的 div） -->
    <div v-if="scope === 'subtree' && geometryGroups.length > 1"
      class="model-group"
      data-testid="model-unit-compare-run-groups-row">
      <div class="min-w-0 flex-1">
        <div class="font-semibold text-foreground">对比全部变更单元</div>
        <div class="history-secondary">{{ groupsProjectionText }}<template v-if="geometryGroups.length > MODEL_UNIT_COMPARE_MAX_UNITS">（超过单次加载上限 {{ MODEL_UNIT_COMPARE_MAX_UNITS }}，需确认）</template></div>
      </div>
      <button type="button"
        class="history-primary shrink-0"
        :disabled="comparing || pendingGroupsConfirm !== null"
        :title="`同时加载 ${geometryGroups.length} 个单元的 A、B 两版模型`"
        data-testid="model-unit-compare-run-groups"
        @click="runCompareGroups(geometryGroups)">
        {{ comparedInViewer.length > 1 && comparedInViewer.length === geometryGroups.length ? '三维中' : '在三维中对比' }}
      </button>
    </div>
    <div v-if="scope === 'subtree' && geometryGroups.length > 0" class="mt-2 space-y-1" data-testid="model-unit-compare-groups">
      <div v-for="group in geometryGroups" :key="group.unitRefno ?? 'orphan'"
        class="model-group"
        :class="{ 'is-visible': group.unitRefno && comparedInViewer.includes(group.unitRefno) }">
        <div class="min-w-0 flex-1">
          <div class="truncate font-mono font-semibold">{{ nounLabel(group.unitNoun) }} {{ group.unitRefno }}<span v-if="group.unitName" class="ml-1 font-sans text-[11px] font-normal text-muted-foreground">{{ group.unitName }}</span></div>
          <div class="model-counts">
            <span v-if="group.counts.added" class="history-added">新增 {{ group.counts.added }}</span>
            <span v-if="group.counts.deleted" class="history-removed">删除 {{ group.counts.deleted }}</span>
            <span v-if="group.counts.modified" class="history-modified">修改 {{ group.counts.modified }}</span>
            <span v-if="group.counts.noop" class="history-secondary">几何未变 {{ group.counts.noop }}</span>
          </div>
        </div>
        <button type="button"
          class="history-action shrink-0"
          :disabled="comparing"
          :data-testid="`model-unit-compare-run-group-${group.unitRefno}`"
          @click="runCompareGroup(group)">
          {{ group.unitRefno && comparedInViewer.includes(group.unitRefno) ? (comparedInViewer.length > 1 ? '三维中 · 只看这组' : '三维中') : '在三维中对比' }}
        </button>
      </div>
    </div>

    <section v-if="compareRuntime"
      class="model-view"
      data-testid="model-unit-compare-runtime">
      <div class="flex items-center justify-between gap-2">
        <div class="min-w-0 flex-1">
          <div class="text-xs font-semibold text-foreground">三维查看</div>
          <div class="truncate font-mono text-[11px] text-muted-foreground" data-testid="model-unit-compare-runtime-title">
            <template v-if="compareRuntime.detail.units?.length">{{ compareRuntime.detail.units.length }} 个单元 · {{ compareRuntime.detail.unitRefno }} 下 · </template>
            <template v-else>{{ compareRuntime.detail.unitRefno }} · </template>数据库 {{ compareRuntime.detail.dbnum }}
          </div>
        </div>
        <button v-if="compareCompleted && hasUnit" type="button"
          class="history-action shrink-0" data-testid="model-unit-compare-run"
          :disabled="comparing || loadingVersions" :title="`重新装载 ${comparedUnitRefno} 的 A / B 两版`" @click="runCompare">
          <RefreshCw aria-hidden="true" />重新对比
        </button>
        <button type="button"
          class="history-action shrink-0"
          data-testid="model-unit-compare-close"
          @click="closeCompare">
          <X aria-hidden="true" />退出
        </button>
      </div>

      <div v-if="compareRuntime.status === 'loading'" class="mt-2 text-xs text-muted-foreground">
        正在加载所选版本…
      </div>
      <div v-else-if="compareRuntime.status === 'error'"
        class="history-message history-error" role="alert">
        {{ modelOperationError(compareRuntime.error, '版本加载失败，请重试') }}
      </div>
      <template v-else>
        <div class="history-switch model-modes" role="group" aria-label="三维查看方式">
          <button type="button" :aria-pressed="compareRuntime.viewMode === 'single'"
            data-testid="model-unit-compare-single-mode" @click="setCompareViewMode('single')">
            <Monitor aria-hidden="true" />单视口切换
          </button>
          <button type="button" :aria-pressed="compareRuntime.viewMode === 'split'"
            data-testid="model-unit-compare-split-mode" @click="setCompareViewMode('split')">
            <Columns2 aria-hidden="true" />双视口分屏
          </button>
        </div>
        <div v-if="compareRuntime.viewMode === 'single'" class="model-sides" role="group" aria-label="显示版本">
          <button v-for="side in (['before', 'after'] as const)" :key="side" type="button"
            :aria-pressed="compareRuntime.activeSide === side" :data-testid="'model-unit-compare-show-' + side"
            @click="setCompareSide(side)">
            <strong :class="side === 'before' ? 'history-a' : 'history-b-value'">{{ side === 'before' ? 'A' : 'B' }} · {{ compareRuntime.detail[side].sesno }}</strong>
            <span class="history-secondary">{{ formatModelUnitVersionTime(compareRuntime.detail[side].version.sessionTime ?? '') }}</span>
            <span v-if="compareRuntime.detail[side].version.impactKind === 'tombstone'">{{ modelUnitVersionAbsentNote(side) }}</span>
            <span v-else-if="absentUnits(compareRuntime.detail, side).length" :data-testid="'model-unit-compare-absent-' + side">
              {{ absentUnits(compareRuntime.detail, side).length }} 个单元{{ side === 'before' ? '在 A 版中不存在' : '在 B 版中已删除' }}，{{ absentUnits(compareRuntime.detail, side).join('、') }}
            </span>
          </button>
        </div>
        <div v-else class="model-split" data-testid="model-unit-compare-split-summary">
          <span class="history-a">左 A · {{ compareRuntime.detail.before.sesno }}</span>
          <span class="history-b-value">右 B · {{ compareRuntime.detail.after.sesno }}</span>
          <!-- P3-c：软渲染（远程桌面 / 虚拟机 / 无显卡驱动）下分屏不走描边合成器，照实说 -->
          <div v-if="compareRuntime.splitOutline && !compareRuntime.splitOutline.compositor"
            class="history-message"
            :title="compareRuntime.splitOutline.renderer ?? ''"
            data-testid="model-unit-compare-split-direct-render">
            当前使用软件渲染，分屏选中构件时仅高亮，不描边。
          </div>
        </div>
        <label class="history-secondary"
          :class="compareRuntimeHasGeometryDifference ? '' : 'opacity-60'"
          :title="compareRuntimeHasGeometryDifference
            ? '仅显示新增、删除和修改的构件，颜色与下方列表一致'
            : '两版模型没有几何差异'">
          <input type="checkbox"
            :checked="compareRuntime.diffOnly === true"
            :disabled="!compareRuntimeHasGeometryDifference"
            data-testid="model-unit-compare-diff-only"
            @change="setCompareDiffOnly(($event.target as HTMLInputElement).checked)" />
          三维只看差异
        </label>
      </template>

      <div v-if="compareRuntime.detail.replay" class="model-environment">
        仅显示所选范围的历史模型。退出对比后返回暂停时的会话。
      </div>
      <div v-else-if="compareRuntime.environment" class="model-environment" data-testid="model-unit-compare-environment">
        <div class="history-line">
          <span>{{ compareRuntime.environment.error ? '环境刷新失败' : '最新环境 · ' + compareRuntime.environment.loadedRefnos + ' 个构件' }}</span>
          <button type="button" class="history-action" data-testid="model-unit-compare-refresh-environment"
            :disabled="compareRuntime.environment.refreshing" @click="refreshCompareEnvironment">
            <RefreshCw aria-hidden="true" :class="{ 'animate-spin': compareRuntime.environment.refreshing }" />
            {{ compareRuntime.environment.refreshing ? '刷新中' : '刷新' }}
          </button>
        </div>
        <p v-if="compareRuntime.environment.error" class="history-error" role="alert">{{ modelOperationError(compareRuntime.environment.error, '请稍后刷新') }}</p>
        <p v-else>仅目标单元显示历史版本，周边环境保持当前模型。</p>
      </div>
    </section>

    <template v-if="compareCompleted">
      <div class="model-summary" data-testid="model-unit-compare-summary">
        <div v-if="comparedInViewer.length" class="mb-1 font-mono text-[11px] text-muted-foreground" data-testid="model-unit-compare-summary-title">
          <template v-if="comparedInViewer.length === 1">{{ comparedInViewer[0] }} · 几何差异</template>
          <template v-else>{{ comparedInViewer.length }} 个单元 · 几何差异（{{ comparedInViewer.join('、') }}）</template>
        </div>
        <div class="model-counts">
          <span class="history-added">新增 {{ summary.added }}</span>
          <span class="history-removed">删除 {{ summary.deleted }}</span>
          <span class="history-modified">修改 {{ summary.modified }}</span>
          <span class="history-secondary">未变 {{ summary.unchanged }}</span>
        </div>
        <p v-if="noGeometryDifference" class="history-added" data-testid="model-unit-compare-noop">
          无几何差异<span v-if="sameGeometry">，已复用同一模型</span>
        </p>
      </div>

      <div class="model-filters" role="group" aria-label="几何差异筛选" data-testid="model-unit-compare-filters">
        <button v-for="filter in ['all', 'added', 'deleted', 'modified'] as const"
          :key="filter"
          type="button" class="model-filter" :aria-pressed="statusFilter === filter"
          @click="statusFilter = filter">
          {{ { all: '全部差异', added: '新增', deleted: '删除', modified: '修改' }[filter] }}
        </button>
        <label class="ml-auto flex items-center gap-1 text-[11px] text-muted-foreground">
          <input v-model="includeUnchanged" type="checkbox" />显示未变项
        </label>
      </div>

      <div class="model-results" data-testid="model-unit-compare-list">
        <button v-for="row in visibleRows"
          :key="row.refno"
          type="button" :title="'在三维中定位 ' + row.refno"
          :data-queried-element="row.refno === queriedElementRefno ? 'true' : undefined"
          @click="focusRow(row.refno)">
          <span :class="STATUS_CLASS[row.status]">
            {{ STATUS_LABEL[row.status] }}
          </span>
          <span class="min-w-0 flex-1 truncate font-mono">{{ row.refno }}</span>
          <span v-if="row.refno === queriedElementRefno" class="history-a">本构件</span>
          <span class="history-secondary">{{ nounLabel(row.noun) }}</span>
        </button>
        <p v-if="visibleRows.length === 0" class="py-4 text-center text-xs text-muted-foreground">未找到差异项</p>
      </div>
    </template>
  </section>
</template>
