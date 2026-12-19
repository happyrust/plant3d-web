<script setup lang="ts">
import { computed, ref } from 'vue';

import { Copy, Crosshair, ScanEye } from 'lucide-vue-next';

import RuleDraftAction from './RuleDraftAction.vue';

import type { UnifiedRuleViolation } from '@/api/ruleCheckApi';

import { classifyViolationOverlayCategory, RULE_CHECK_OVERLAY_PALETTE } from '@/composables/useRuleCheckOverlay';
import { clearanceRefs } from '@/utils/ruleCheckClearance';
import { hasViolationDisplayMetrics, resolveRuleViolationUnit, violationGapLabel } from '@/utils/ruleCheckResultView';

const props = defineProps<{
  item: UnifiedRuleViolation;
  busy: boolean;
  notice: string;
  isolated: boolean;
  runId?: string;
  packRevision?: number;
}>();
defineEmits<{ locate: [isolate: boolean] }>();

const palette = computed(() => RULE_CHECK_OVERLAY_PALETTE[classifyViolationOverlayCategory(props.item)]);
const unit = computed(() => resolveRuleViolationUnit(props.item));
const multiple = computed(() => props.item.ruleId.toLowerCase() === 'hvac-007');
const gap = computed(() => multiple.value || props.item.pendingReason ? null : violationGapLabel(props.item));
const locations = computed(() => {
  const { sourceLabel, targetLabel, roomNum } = props.item;
  return [sourceLabel, targetLabel].filter(label => label && label !== '-' && label !== roomNum);
});
const points = computed(() => {
  const w = props.item.witness;
  if (props.item.accuracy !== 'exact' || !w) return [];
  const values = [w.source_point, w.target_point];
  return values.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)) ? values : [];
});
const memberIds = computed(() => clearanceRefs([props.item.sourceLabel, props.item.targetLabel, ...props.item.highlightRefnos]));
const description = computed(() => {
  const item = props.item;
  return [
    [item.ruleId, item.requirement, props.packRevision == null ? '' : '规则包 v' + props.packRevision,
      props.runId ? '批次 ' + props.runId : '快速检查', item.fingerprint].filter(Boolean).join(' · '),
    item.pendingReason ? '待复核 ' + item.pendingReason : item.detail,
    hasViolationDisplayMetrics(item) ? [
      Number.isFinite(item.measuredMm) ? '测量值 ' + item.measuredMm + ' ' + unit.value : '',
      Number.isFinite(item.thresholdMm) ? '阈值 ' + item.thresholdMm + ' ' + unit.value : '',
      Number.isFinite(item.marginMm) ? '裕度 ' + item.marginMm + ' ' + unit.value : '',
    ].filter(Boolean).join(' · ') : '',
    points.value[1] ? '目标测点 XYZ（mm）' + points.value[1].join(' / ') : '',
  ].filter(Boolean).join('\n');
});
const copied = ref('');
async function copyRefs() {
  try {
    await navigator.clipboard.writeText(props.item.highlightRefnos.join('\n'));
    copied.value = '已复制';
  } catch {
    copied.value = '请手动复制';
  }
}
</script>

<template>
  <div class="finding" data-testid="rule-check-finding" :data-violation-key="item.key">
    <section data-testid="rule-check-location">
      <h4>{{ item.pendingReason ? '待复核位置' : '错误位置' }}</h4>
      <p v-if="item.roomNum">房间 <strong>{{ item.roomNum }}</strong><span v-if="item.hasColumn"> · 有柱</span></p>
      <p v-if="item.branchRefno">管道分支 {{ item.branchRefno }}</p>
      <p v-if="locations.length" class="refs">{{ locations.join(' ↔ ') }}</p>
      <p v-else-if="!item.roomNum && !item.branchRefno">未记录位置</p>
      <div class="actions">
        <button type="button" data-testid="rule-check-detail-focus" class="primary"
          :disabled="!item.highlightRefnos.length || busy" @click="$emit('locate', false)">
          <Crosshair />{{ busy ? '定位中…' : '重新定位' }}
        </button>
        <button type="button" data-testid="rule-check-detail-isolate" :aria-pressed="isolated"
          :disabled="!item.highlightRefnos.length || busy" @click="$emit('locate', !isolated)">
          <ScanEye />{{ isolated ? '取消隔离' : '隔离显示' }}
        </button>
      </div>
      <RuleDraftAction v-if="memberIds.length" :disabled="busy" :title="item.title" :detail="description"
        :refnos="memberIds" :point-mm="points[0]" class="mt-2" />
      <p v-if="notice" role="status" class="notice">{{ notice }}</p>
    </section>
    <section data-testid="rule-check-evidence">
      <h4>判定证据</h4>
      <div class="badges">
        <span v-if="item.pendingReason" class="estimate">待复核</span>
        <span v-else class="badge"><i :style="{ background: palette.hex }" />{{ palette.label }}</span>
        <span v-if="item.accuracy" data-testid="rule-check-accuracy-badge" :class="item.accuracy === 'exact' ? 'exact' : 'estimate'">
          {{ item.accuracy === 'exact' ? '网格精算' : '包围盒估算' }}
        </span>
        <span v-if="item.copyNamed" data-testid="rule-check-copy-badge">副本</span>
      </div>
      <template v-if="hasViolationDisplayMetrics(item) && item.measuredMm != null">
        <p class="metrics">
          <strong>{{ item.pendingReason ? '估算' : '实测' }} {{ item.measuredMm.toFixed(1) }} {{ unit }}</strong>
          <span v-if="!multiple && item.thresholdMm != null && Number.isFinite(item.thresholdMm)">阈值 {{ item.thresholdMm.toFixed(1) }} {{ unit }}</span>
          <span v-if="gap" class="gap">{{ gap }} {{ unit }}</span>
        </p>
      </template>
      <p v-if="item.exactSurfaceMm != null && Number.isFinite(item.exactSurfaceMm)">外表面距离 {{ item.exactSurfaceMm.toFixed(1) }} mm</p>
      <p v-if="item.detail && !item.evidence?.length && (item.engine !== 'spatial' || item.pendingReason || !hasViolationDisplayMetrics(item))">{{ item.detail }}</p>
      <ul v-if="item.evidence?.length">
        <li v-for="(entry, i) in item.evidence" :key="i">
          {{ entry.condition }}
          <details v-if="entry.refnos?.length" class="condition-refs">
            <summary>{{ entry.refnos.length }} 个关联构件</summary>
            <p class="refs">{{ entry.refnos.join('、') }}</p>
          </details>
        </li>
      </ul>
      <p v-else-if="!item.detail && !hasViolationDisplayMetrics(item) && !points.length">未提供判定证据</p>
      <div v-if="points.length" data-testid="rule-check-witness" class="points">
        <strong>见证点（mm）{{ item.witness?.intersects ? ' · 相交' : '' }}</strong>
        <p v-for="(point,i) in points" :key="i">{{ i ? '终点' : '起点' }} {{ point.join(', ') }}</p>
      </div>
    </section>
    <section><h4>规范要求</h4><p>{{ item.requirement || '未记录规范要求' }}</p></section>
    <section>
      <h4>
        关联构件 · {{ item.highlightRefnos.length }}
        <button v-if="item.highlightRefnos.length" type="button" aria-label="复制关联构件编号" @click="copyRefs"><Copy />{{ copied || '复制' }}</button>
      </h4>
      <details v-if="item.highlightRefnos.length > 4">
        <summary>查看全部编号</summary>
        <p class="refs">{{ item.highlightRefnos.join('、') }}</p>
      </details>
      <p v-else class="refs">{{ item.highlightRefnos.join('、') || '未记录构件编号' }}</p>
    </section>
  </div>
</template>

<style scoped>
section{padding:11px 12px;border-bottom:1px solid #e2e8ef}
h4{display:flex;align-items:center;justify-content:space-between;font-weight:600;color:#466078;margin-bottom:5px}
p+p,ul,.points,.metrics{margin-top:5px}
.refs,.points{font-family:ui-monospace,monospace;font-size:12px}
li{padding-left:10px;position:relative}
li::before{content:"";position:absolute;left:0;top:.62em;width:4px;height:4px;background:#6483a1;border-radius:50%}
summary{cursor:pointer;color:#105fa9}
.condition-refs summary{font-size:11px}
.condition-refs{margin:1px 0 6px}
details[open] p{max-height:9em;overflow:auto;background:#f4f7fa;padding:5px 7px}
.actions,.metrics,.badges{display:flex;gap:5px 9px;align-items:center;flex-wrap:wrap}
.actions{margin-top:8px}
button,.badge{display:inline-flex;align-items:center;gap:4px}
button{color:#105fa9}
.actions button{min-height:30px;padding:3px 9px;border:1px solid #cbd8e5;border-radius:4px;background:white}
.actions button.primary,.actions button[aria-pressed=true]{background:#1164b5;color:white;border-color:#1164b5}
button:hover{filter:brightness(.93)}
button:disabled{opacity:.55}
button svg{width:14px;height:14px}
.badge i{width:8px;height:8px;border-radius:50%}
.exact,.estimate{padding:1px 5px;font-size:11px;background:#e7f6ee;color:#106545;border-radius:3px}
.estimate,.notice{color:#914612;background:#fff4e0}
.notice{margin-top:6px;padding:4px 7px}
.metrics{font-variant-numeric:tabular-nums}
.metrics strong,.gap{color:#b33422;font-weight:600}
</style>
