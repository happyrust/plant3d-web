<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';

import { ArrowLeftRight, Check, ChevronDown, Copy, Crosshair, Funnel, ScanEye, TriangleAlert } from 'lucide-vue-next';

import type { UnifiedRuleViolation } from '@/api/ruleCheckApi';

import {
  hasViolationDisplayMetrics,
  resolveRuleViolationUnit,
  violationGapLabel,
  violationObjectLabel,
} from '@/utils/ruleCheckResultView';

const props = defineProps<{
  violation: UnifiedRuleViolation;
  active: boolean;
  expanded: boolean;
  /** 平铺列表第一行写规则号与标题；分组里组头已经写了，改写严重度。 */
  showRule: boolean;
  /** 本次开了精确复核：估算行要标出来。 */
  preciseRun: boolean;
  /** 三维叠加正在异步装载中，避免重复隔离点击重入。 */
  overlayApplying?: boolean;
}>();

const emit = defineEmits<{
  select: [violation: UnifiedRuleViolation];
  focus: [violation: UnifiedRuleViolation];
  isolate: [violation: UnifiedRuleViolation];
  onlyRule: [violation: UnifiedRuleViolation];
}>();

const COPY_BADGE_TITLE = '构件或所属管道带有副本标记，可能与原件重叠';

const v = computed(() => props.violation);

const severity = computed(() => {
  const x = v.value;
  if (x.highlightColor === 'red') {
    return { label: '扩散性火灾', badge: 'border-red-200 bg-red-50 text-red-700' };
  }
  if (x.highlightColor === 'yellow') {
    return { label: '局部性火灾', badge: 'border-amber-200 bg-amber-50 text-amber-800' };
  }
  if (x.severity === 'warning') {
    return { label: '警告', badge: 'border-amber-200 bg-amber-50 text-amber-800' };
  }
  if (x.severity === 'reminder') {
    return { label: '提醒', badge: 'border-sky-200 bg-sky-50 text-sky-800' };
  }
  if (x.severity === 'semi_auto') {
    return { label: '半自动复核', badge: 'border-violet-200 bg-violet-50 text-violet-800' };
  }
  return { label: '违规', badge: 'border-red-200 bg-red-50 text-red-700' };
});

/** 平铺列表里普通违规用警告图标区分（另有给读屏的文字），不再重复写「违规」。 */
const showSeverityBadge = computed(() => !props.showRule || severity.value.label !== '违规');

const accuracyBadge = computed(() => {
  if (v.value.accuracy === 'exact') {
    return { label: '精算', cls: 'border-emerald-200 bg-emerald-50 text-emerald-800', title: '三维网格外表面距离' };
  }
  if (v.value.accuracy === 'aabb' && props.preciseRun) {
    return { label: '估算', cls: 'border-amber-200 bg-amber-50 text-amber-800', title: '包围盒距离：缺网格或规则不参与精算' };
  }
  return null;
});

const displayUnit = computed(() => resolveRuleViolationUnit(v.value));
const showMetrics = computed(() => hasViolationDisplayMetrics(v.value));

function withUnit(n: number, unit = displayUnit.value): string {
  return `${n.toFixed(1)}${unit ? ` ${unit}` : ''}`;
}

/** 空间与 BRAN 规则第二行写构件对；房间与属性规则写后端给的说明。 */
const showPair = computed(
  () => (v.value.engine === 'spatial' || v.value.engine === 'bran') && v.value.targetLabel !== '',
);

const exactSurfaceNote = computed(() => {
  const x = v.value;
  if (x.exactSurfaceMm === undefined || x.measuredMm === undefined) return null;
  if (Math.abs(x.exactSurfaceMm - x.measuredMm) < 0.05) return null;
  return `外表面 ${withUnit(x.exactSurfaceMm, 'mm')}`;
});

const multipleValues = computed(() => v.value.ruleId.toLowerCase() === 'hvac-007');
const gap = computed(() => {
  const label = multipleValues.value ? null : violationGapLabel(v.value);
  if (!label) return null;
  const [direction, value] = label.split(' ');
  return { direction, value };
});

const accuracyText = computed(() => {
  const x = v.value;
  if (x.accuracy === 'exact') {
    return x.exactSurfaceMm !== undefined ? `网格精算 · 外表面距离 ${withUnit(x.exactSurfaceMm, 'mm')}` : '网格精算';
  }
  if (x.accuracy === 'aabb') return props.preciseRun ? '包围盒估算（缺网格或该规则不参与精算）' : '包围盒估算';
  if (x.engine === 'spatial') return '包围盒估算';
  return null;
});

const whereText = computed(() => {
  const parts: string[] = [];
  if (v.value.branchRefno) parts.push(`管道分支 ${v.value.branchRefno}`);
  if (v.value.roomNum) parts.push(`房 ${v.value.roomNum}`);
  if (v.value.hasColumn) parts.push('有柱');
  return parts.join(' · ');
});

const copiedField = ref<string | null>(null);
const copyError = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | null = null;

async function copyText(field: string, text: string) {
  copyError.value = false;
  try {
    await navigator.clipboard.writeText(text);
    copiedField.value = field;
  } catch {
    copiedField.value = null;
    copyError.value = true;
  }
  if (copiedTimer) clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    copiedField.value = null;
    copyError.value = false;
  }, 2200);
}

onBeforeUnmount(() => {
  if (copiedTimer) clearTimeout(copiedTimer);
});
</script>

<template>
  <div data-testid="rule-check-violation-row"
    :data-violation-key="violation.key"
    :data-active="active ? 'true' : undefined"
    class="finding"
    @click="emit('select', violation)">
    <div class="finding-body">
      <div class="finding-head">
        <button type="button"
          class="finding-toggle"
          data-testid="rule-check-toggle-details"
          :aria-expanded="expanded"
          :aria-label="[expanded ? '收起详情' : '展开详情', severity.label, violation.ruleId, violation.title, accuracyBadge?.label, violation.sourceLabel, violation.targetLabel].filter(Boolean).join(' ')"
          @click.stop="emit('select', violation)">
          <TriangleAlert v-if="!showSeverityBadge" class="h-3.5 w-3.5 shrink-0 text-red-700" aria-hidden="true" />
          <span v-if="!showSeverityBadge" class="sr-only">{{ severity.label }}</span>
          <span v-if="showRule" class="finding-id" :title="violation.ruleId">{{ violation.ruleId }}</span>
          <span v-if="showRule" class="finding-title" :title="violation.title">{{ violation.title }}</span>
          <span v-if="showSeverityBadge" class="finding-tag" :class="severity.badge">{{ severity.label }}</span>
          <span v-if="accuracyBadge"
            data-testid="rule-check-accuracy-badge"
            class="finding-tag"
            :class="accuracyBadge.cls"
            :title="accuracyBadge.title">{{ accuracyBadge.label }}</span>
          <ChevronDown class="h-3.5 w-3.5 shrink-0 text-muted-foreground" :class="{ 'rotate-180': expanded }" aria-hidden="true" />
        </button>
        <button type="button"
          data-testid="rule-check-focus-btn"
          title="定位并高亮构件"
          aria-label="定位高亮"
          :aria-description="violation.sourceLabel + ' ' + violation.targetLabel"
          class="finding-locate"
          :disabled="violation.highlightRefnos.length === 0"
          @click.stop="emit('focus', violation)">
          <Crosshair class="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <div v-if="showPair" class="finding-pair">
        <span :title="violation.sourceLabel">{{ violationObjectLabel(violation.sourceLabel) }}</span>
        <ArrowLeftRight class="h-3 w-3 text-muted-foreground" aria-hidden="true" />
        <span class="sr-only">与</span>
        <span :title="violation.targetLabel">{{ violationObjectLabel(violation.targetLabel) }}</span>
      </div>
      <div v-else class="finding-description">{{ violation.detail }}</div>
      <div v-if="violation.roomNum || violation.branchRefno || violation.copyNamed || violation.hasColumn" class="finding-notes">
        <span v-if="violation.roomNum">房 {{ violation.roomNum }}</span>
        <span v-if="violation.branchRefno">管道分支 {{ violation.branchRefno }}</span>
        <span v-if="violation.copyNamed" data-testid="rule-check-copy-badge" :title="COPY_BADGE_TITLE">副本</span>
        <span v-if="violation.hasColumn" class="text-amber-800">有柱</span>
      </div>

      <div v-if="showMetrics && violation.measuredMm !== undefined" class="finding-values"
        :class="{ 'finding-values-multiple': multipleValues }">
        <span><span>实测</span> <strong>{{ withUnit(violation.measuredMm) }}</strong></span>
        <span v-if="multipleValues"><span>要求</span> <strong>{{ violation.requirement }}</strong></span>
        <span v-else-if="violation.thresholdMm !== undefined"><span>阈值</span> <strong>{{ withUnit(violation.thresholdMm) }}</strong></span>
        <span v-if="gap" class="finding-gap"><span>{{ gap.direction }}</span> <strong>{{ gap.value }} {{ displayUnit }}</strong></span>
      </div>
      <div v-if="exactSurfaceNote" class="finding-notes">{{ exactSurfaceNote }}</div>

      <div v-if="expanded"
        data-testid="rule-check-violation-details"
        class="finding-details cursor-default space-y-1 border-t border-primary/20 pt-2 text-xs"
        @click.stop>
        <div class="flex gap-2">
          <span class="w-14 shrink-0 text-[11px] text-muted-foreground">规范要求</span>
          <span class="min-w-0 text-foreground">
            <span class="font-mono">{{ violation.ruleId }}</span> · {{ violation.title }}（{{ violation.requirement }}）
            <span class="font-mono text-[11px] text-muted-foreground">#{{ violation.issue }}</span>
          </span>
        </div>
        <div v-if="violation.sourceLabel" class="flex items-center gap-2">
          <span class="w-14 shrink-0 text-[11px] text-muted-foreground">源构件</span>
          <span class="min-w-0 flex-1 break-all font-mono" :title="violation.sourceLabel">{{ violationObjectLabel(violation.sourceLabel) }}</span>
          <button type="button"
            class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-primary"
            title="复制源构件"
            aria-label="复制源构件"
            @click.stop="copyText('source', violation.sourceLabel)">
            <component :is="copiedField === 'source' ? Check : Copy" class="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
        <div v-if="violation.targetLabel" class="flex items-center gap-2">
          <span class="w-14 shrink-0 text-[11px] text-muted-foreground">目标构件</span>
          <span class="min-w-0 flex-1 break-all font-mono" :title="violation.targetLabel">{{ violationObjectLabel(violation.targetLabel) }}</span>
          <button type="button"
            class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-primary"
            title="复制目标构件"
            aria-label="复制目标构件"
            @click.stop="copyText('target', violation.targetLabel)">
            <component :is="copiedField === 'target' ? Check : Copy" class="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
        <div v-if="accuracyText" class="flex gap-2">
          <span class="w-14 shrink-0 text-[11px] text-muted-foreground">口径</span>
          <span class="min-w-0 text-foreground">{{ accuracyText }}</span>
        </div>
        <div v-if="whereText" class="flex gap-2">
          <span class="w-14 shrink-0 text-[11px] text-muted-foreground">所在</span>
          <span class="min-w-0 font-mono text-foreground">{{ whereText }}</span>
        </div>
        <div v-if="violation.engine === 'bran' && violation.detail" class="flex gap-2">
          <span class="w-14 shrink-0 text-[11px] text-muted-foreground">说明</span>
          <span class="min-w-0 leading-snug text-foreground">{{ violation.detail }}</span>
        </div>
        <div v-if="violation.highlightRefnos.length > 0" class="flex items-center gap-2">
          <span class="w-14 shrink-0 text-[11px] text-muted-foreground">构件编号</span>
          <span class="min-w-0 flex-1 break-all font-mono text-[11px] text-muted-foreground">{{ violation.highlightRefnos.join(', ') }}</span>
          <button type="button"
            class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-primary"
            title="复制全部构件编号"
            aria-label="复制全部构件编号"
            @click.stop="copyText('refnos', violation.highlightRefnos.join(','))">
            <component :is="copiedField === 'refnos' ? Check : Copy" class="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
        <span role="status" :class="copyError ? 'block text-amber-800' : 'sr-only'">{{ copyError ? '复制失败，请选中编号后手动复制' : copiedField ? '已复制' : '' }}</span>
        <div class="flex flex-wrap gap-1 pt-1">
          <button type="button"
            data-testid="rule-check-detail-focus"
            class="inline-flex h-7 items-center gap-1 rounded bg-primary px-1.5 text-[12px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            :disabled="violation.highlightRefnos.length === 0"
            @click.stop="emit('focus', violation)">
            <Crosshair class="h-3.5 w-3.5" aria-hidden="true" />
            定位
          </button>
          <button type="button"
            data-testid="rule-check-detail-isolate"
            class="inline-flex h-7 items-center gap-1 rounded border border-border bg-background px-1.5 text-[12px] hover:bg-muted disabled:opacity-50"
            title="只给这条违规的构件着色，其余透视"
            :disabled="violation.highlightRefnos.length === 0 || overlayApplying"
            @click.stop="emit('isolate', violation)">
            <ScanEye class="h-3.5 w-3.5" aria-hidden="true" />
            隔离显示
          </button>
          <button type="button"
            data-testid="rule-check-detail-only-rule"
            class="inline-flex h-7 items-center gap-1 rounded border border-border bg-background px-1.5 text-[12px] hover:bg-muted"
            @click.stop="emit('onlyRule', violation)">
            <Funnel class="h-3.5 w-3.5" aria-hidden="true" />
            只看本规则
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.finding {
  scroll-margin-block-start: 86px;
  cursor: pointer;
  border-bottom: 1px solid #dfe5ec;
  &:hover { background: var(--workbench-surface); }
  &[data-active] { background: hsl(var(--brand-subtle)); }
}
.finding-body { padding: 4px 10px 9px; }
.finding-head {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 28px;
  gap: 4px;
  align-items: start;
}
.finding-toggle, .finding-locate {
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: 28px;
  text-align: left;
  &:hover { color: var(--workbench-blue); }
}
.finding-toggle { flex-wrap: wrap; }
.finding-toggle > svg:last-child { margin-left: auto; }
.finding-locate {
  justify-content: center;
  color: var(--workbench-blue);
  &:enabled:hover { background: var(--workbench-hover); }
  &:disabled { opacity: .45; }
}
.finding-id {
  font: 600 12px/1.4 'Fira Code', monospace;
  max-width: 35%;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.finding-title {
  min-width: 0;
  flex: 1 1 2em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 13px;
  font-weight: 600;
}
.finding-tag { padding: 1px 4px; font-size: 12px; font-weight: 500; border-radius: 3px; }
.finding-pair, .finding-notes {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px 6px;
  color: var(--workbench-muted);
  line-height: 1.5;
}
.finding-pair > span:not(.sr-only) { overflow-wrap: anywhere; }
.finding-description { line-height: 1.55; }
.finding-values {
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  align-items: start;
  gap: 3px 6px;
  margin-top: 4px;
  color: var(--workbench-muted);
  font-size: 12px;
  > span { display: flex; flex-direction: column; min-width: 0; }
  strong { font-size: 13px; font-weight: 600; color: var(--workbench-ink); overflow-wrap: anywhere; }
  .finding-gap {
    text-align: end;
    color: #a62321;
    strong { color: inherit; font-weight: 700; }
  }
}
.finding-values-multiple { grid-template-columns: 1fr 2fr; }
.finding-details { margin-top: 7px; user-select: text; }
@container inspection (min-width: 410px) {
  .finding-body { padding-inline: 14px; }
  .finding-values {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 18px;
    > span { flex-direction: row; gap: 6px; flex: 0 1 auto; align-items: baseline; }
    .finding-gap { margin-left: auto; }
  }
}
@container inspection (max-width: 249px) {
  .finding-body { padding-inline: 7px; }
  .finding-toggle { column-gap: 4px; row-gap: 2px; }
  .finding-values { gap: 3px; }
  .finding-id { max-width: 49%; }
  .finding-values strong { font-size: 12px; }
  .finding-title { order: 1; flex-basis: 100%; }
  .finding-pair { gap: 2px 4px; }
}
@media (pointer: coarse) {
  .finding-head { grid-template-columns: minmax(0, 1fr) 40px; }
  .finding-head button { min-height: 40px; }
  .finding-id { max-width: 30%; }
  .finding-details button { min-height: 36px; min-width: 36px; }
}
</style>
