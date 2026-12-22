<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';

import { Check, ChevronDown, ChevronRight, Link } from 'lucide-vue-next';

import { historyValueText, impactLabel, membersText } from './nodeVersionPanelFormat';

import type { ModelAttributeHistory, ModelNodeDiffScope } from '@/model-source';

import { formatModelUnitVersionTime } from '@/utils/modelUnitVersionCompare';
import {
  NODE_TIMELINE_INITIAL_ROWS,
  timelineRowAttributeOnly,
  timelineRowImpact,
  type NodeTimelineRow,
  type NodeTimelineSlice,
} from '@/utils/nodeVersionTimeline';
import { propertyLabel } from '@/utils/propertyDisplay';

/**
 * 节点版本面板的「版本时间线」块（版本对比审核计划 P2-2 从 `ModelUnitVersionComparePanel` 拆出）：标题与两个勾选、
 * 「对比上一版 / 对比最新版 / 复制链接」、A / B 时间下拉、输入版本号（容器撞上旧服务端）、逐行 A / B 按钮与徽章、「加载更早」。
 * 只画与发事件，状态与选择在 `useNodeVersionTimeline`；`data-testid` 与拆出前逐字相同。
 */

const props = defineProps<{
  /** 全部行（新 → 旧），A / B 时间下拉的选项按它 */
  rows: NodeTimelineRow[];
  /** 实际画出来的那一段 + 折起的更早版数 */
  slice: NodeTimelineSlice;
  counts: { versions: number; attributeOnly: number };
  scope: ModelNodeDiffScope;
  beforeSesno: number | null;
  afterSesno: number | null;
  pairReady: boolean;
  /** 旧服务端只给得出单元那一列：「仅自身变更」置灰、徽章只剩单元列 */
  selfColumnUnknown: boolean;
  /** 查的节点自己就是单元根（或容器）：徽章只画一颗；否则「单元 x」+「本构件 y」两颗 */
  queriedIsUnitRoot: boolean;
  history: ModelAttributeHistory | null;
  /** 容器撞上旧服务端（没有 node/versions）：露出输入版本号那一栏 */
  showManualPair: boolean;
  shareStatus: 'idle' | 'copied' | 'address';
  /** 时间轴游标（Requirement 2.8）：对应行高亮并滚进可见区；行还在折叠段里就先展开 */
  highlightSesno?: number | null;
}>();

/** 两个勾选、手填的两个输入框：父组件的 `useNodeVersionTimeline` 持有 */
const selfOnly = defineModel<boolean>('selfOnly', { required: true });
const geometryOnly = defineModel<boolean>('geometryOnly', { required: true });
const manualA = defineModel<string>('manualA', { required: true });
const manualB = defineModel<string>('manualB', { required: true });

const emit = defineEmits<{
  pick: [side: 'a' | 'b', sesno: number];
  withPrevious: [];
  withLatest: [];
  copyLink: [];
  applyManualPair: [];
  expand: [];
}>();

function rowImpact(row: NodeTimelineRow) {
  return timelineRowImpact(row, props.scope, props.selfColumnUnknown);
}

function attributeOnlyShown(row: NodeTimelineRow): boolean {
  return timelineRowAttributeOnly(row, props.scope, props.selfColumnUnknown);
}

// ---------------------------------------------------------------------------
// 跟随游标高亮（Requirement 2.8）
// ---------------------------------------------------------------------------

const listEl = ref<HTMLElement | null>(null);
const showRecords = ref(true);
const sides = ['a', 'b'] as const;
function selected(side: 'a' | 'b') {
  return side === 'a' ? props.beforeSesno : props.afterSesno;
}

function versionTime(sesno: number | null) {
  const row = props.rows.find((item) => item.sesno === sesno);
  return formatModelUnitVersionTime(row?.sessionTime ?? '');
}
const historyBySession = computed(() => new Map(props.history?.entries.map((entry) => [entry.sesno, entry])));
const expandedSession = ref<number | null>(null);
const expanded = computed(() => expandedSession.value === null ? null : historyBySession.value.get(expandedSession.value));

function revealRecord(sesno: number): boolean {
  const list = listEl.value;
  const row = list?.querySelector<HTMLElement>(`[data-sesno="${sesno}"]`);
  if (!list || !row) return false;
  // 只移动记录列表，不让浏览器把查询面板或工作台一起滚走。长明细从第一行开始读。
  const top = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
  const bottom = top + Math.min(row.offsetHeight, list.clientHeight);
  if (top < 0) list.scrollTop += top;
  else if (bottom > list.clientHeight) list.scrollTop += bottom - list.clientHeight;
  return true;
}

watch(expandedSession, (sesno) => {
  if (sesno !== null) revealRecord(sesno);
}, { flush: 'post' });

/**
 * 游标落到折叠段里的行：先请父组件展开（`expand`），再在下一拍把该行滚进可见区。
 * 展开后 `slice` 变化会再触发一次 watch，那时行已经在列表里。
 */
watch(
  [() => props.highlightSesno ?? null, showRecords, () => props.slice.hidden],
  async ([sesno, visible]) => {
    if (sesno === null || !visible) return;
    await nextTick();
    if (!revealRecord(sesno) && props.slice.hidden > 0) emit('expand');
  },
  { immediate: true },
);
</script>

<template>
  <div class="version-pair">
    <label v-for="side in sides" :key="side" class="version-choice"
      :data-testid="'model-unit-compare-' + side" :data-sesno="selected(side) ?? ''">
      <span :class="side === 'a' ? 'history-a' : 'history-b-value'">{{ side.toUpperCase() }}</span>
      <span class="version-selection">
        <strong>{{ selected(side) ?? '选择版本' }}</strong>
        <span v-if="selected(side) != null">{{ versionTime(selected(side)) || '时间未知' }}</span>
      </span>
      <ChevronDown aria-hidden="true" />
      <select :value="selected(side) ?? ''" :aria-label="'选择 ' + side.toUpperCase() + ' 版本时间'"
        :data-testid="'model-unit-compare-' + side + '-time-select'"
        @change="emit('pick', side, Number(($event.target as HTMLSelectElement).value))">
        <option v-if="selected(side) === null" value="" disabled>选择版本</option>
        <option v-for="row in rows" :key="row.sesno" :value="row.sesno">
          {{ formatModelUnitVersionTime(row.sessionTime ?? '') || '时间未知' }} · {{ row.sesno }}
        </option>
      </select>
    </label>
  </div>
  <div class="version-shortcuts">
    <button type="button" class="history-action" data-testid="model-unit-compare-with-previous" @click="emit('withPrevious')">对比上一版</button>
    <button type="button" class="history-action" data-testid="model-unit-compare-with-latest" @click="emit('withLatest')">对比最新版</button>
    <button type="button" class="history-icon" :disabled="!pairReady"
      :aria-label="shareStatus === 'copied' ? '对比链接已复制' : '复制对比链接'"
      :title="shareStatus === 'copied' ? '对比链接已复制' : '复制当前节点与 A/B 版本的直达链接'"
      data-testid="model-unit-compare-copy-link" @click="emit('copyLink')">
      <Check v-if="shareStatus === 'copied'" aria-hidden="true" />
      <Link v-else aria-hidden="true" />
    </button>
  </div>
  <p v-if="shareStatus === 'address'" class="history-message" role="status" data-testid="model-unit-compare-copy-link-status">
    请从地址栏复制链接
  </p>
  <form v-if="showManualPair" class="history-line manual-pair" data-testid="model-unit-compare-manual-pair" @submit.prevent="emit('applyManualPair')">
    <span>输入版本号</span>
    <input v-model="manualA" placeholder="A" aria-label="基准会话号 A" inputmode="numeric" data-testid="model-unit-compare-manual-a" />
    <span>→</span>
    <input v-model="manualB" placeholder="B" aria-label="目标会话号 B" inputmode="numeric" data-testid="model-unit-compare-manual-b" />
    <button type="submit" class="history-action" data-testid="model-unit-compare-manual-apply">应用</button>
  </form>

  <div class="history-line record-heading">
    <button type="button" class="record-disclosure" :aria-expanded="showRecords"
      :aria-label="(showRecords ? '收起' : '展开') + '历史版本记录，共 ' + counts.versions + ' 版'"
      data-testid="history-toggle-records" @click="showRecords = !showRecords">
      <ChevronDown v-if="showRecords" aria-hidden="true" /><ChevronRight v-else aria-hidden="true" />
      <span data-testid="model-unit-compare-timeline-head">本范围 {{ counts.versions }} 版<template v-if="counts.attributeOnly"> · 仅属性 {{ counts.attributeOnly }}</template></span>
    </button>
    <div class="record-filters">
      <label v-if="scope === 'subtree'" :title="selfColumnUnknown ? '无法区分自身与子节点的变化' : '只显示节点自身有变化的版本'">
        <input v-model="selfOnly" type="checkbox" :disabled="selfColumnUnknown" data-testid="model-unit-compare-self-only" />自身变化
      </label>
      <label><input v-model="geometryOnly" type="checkbox" data-testid="model-unit-compare-geometry-only" />几何变化</label>
    </div>
  </div>
  <ul v-show="showRecords" ref="listEl" class="version-records" aria-label="历史版本记录" data-testid="model-unit-compare-timeline">
    <li v-for="row in slice.rows" :key="row.sesno" class="version-record"
      :data-sesno="row.sesno" :data-highlighted="row.sesno === (highlightSesno ?? null) ? 'true' : 'false'"
      :data-in-scope="row.inScope ? 'true' : 'false'">
      <div class="record-picks">
        <button v-for="side in sides" :key="side" type="button" :data-side="side"
          :aria-pressed="row.sesno === selected(side)"
          :aria-label="'将版本 ' + row.sesno + ' 设为 ' + side.toUpperCase()" :title="'设为 ' + side.toUpperCase()"
          :data-testid="'model-unit-compare-pick-' + side + '-' + row.sesno"
          @click="emit('pick', side, row.sesno)">
          {{ side.toUpperCase() }}
        </button>
      </div>
      <div class="record-info">
        <div><strong>{{ row.sesno }}</strong><span>{{ formatModelUnitVersionTime(row.sessionTime ?? '') || '时间未知' }}</span></div>
        <div v-if="row.user || row.comment" class="record-note" :class="{ 'is-expanded': expandedSession === row.sesno }"
          :title="[row.user, row.comment].filter(Boolean).join(' · ')">
          {{ [row.user, row.comment].filter(Boolean).join(' · ') }}
        </div>
      </div>
      <div class="record-change">
        <button v-if="historyBySession.has(row.sesno)" type="button" class="record-disclosure"
          :aria-expanded="expandedSession === row.sesno" :data-testid="'history-session-' + row.sesno"
          :aria-label="'查看版本 ' + row.sesno + ' 的变化记录'"
          @click="expandedSession = expandedSession === row.sesno ? null : row.sesno">
          属性 {{ historyBySession.get(row.sesno)?.changes.length }}
          <ChevronDown v-if="expandedSession === row.sesno" aria-hidden="true" /><ChevronRight v-else aria-hidden="true" />
        </button>
        <div class="record-impact">
          <span v-if="!row.inScope">本范围无变化</span>
          <span v-if="scope === 'subtree' && row.changedNodes" title="本次保存直接修改的节点数" data-testid="timeline-changed-nodes">
            节点 {{ row.changedNodes }}<template v-if="row.metadataNodes && !row.subtreeAttributeOnly"> · 仅属性 {{ row.metadataNodes }}</template>
          </span>
          <span v-if="scope === 'subtree' && row.unitsChanged !== null && row.unitsChanged > 0"
            title="几何变化的最小交付单元数" data-testid="model-unit-compare-units-changed">单元 {{ row.unitsChanged }}</span>
          <template v-if="queriedIsUnitRoot">
            <span v-if="attributeOnlyShown(row)" data-testid="model-unit-compare-attribute-only">仅属性</span>
            <span v-else>{{ impactLabel(rowImpact(row)) }}</span>
          </template>
          <template v-else>
            <span v-if="scope === 'subtree'">单元 {{ impactLabel(row.unitImpact) }}</span>
            <span v-if="row.attributeOnly" data-testid="model-unit-compare-attribute-only">本构件 仅属性</span>
            <span v-else>{{ scope === 'subtree' ? '本构件 ' : '' }}{{ selfColumnUnknown ? '未知' : impactLabel(row.selfImpact) }}</span>
          </template>
        </div>
      </div>
      <div v-if="expanded && expanded.sesno === row.sesno" class="record-detail" data-testid="history-session-record">
        <p>{{ expanded.kind === 'created' ? '新建' : expanded.kind === 'deleted' ? '删除' : '修改' }} · 本次保存前 → 保存后</p>
        <p v-if="expanded.attributesUnavailable">属性暂不可用 · {{ expanded.attributesUnavailable }}</p>
        <p v-if="expanded.members">成员 {{ membersText(expanded.members) }}</p>
        <p v-if="expanded.owner">所属对象 {{ expanded.owner[0] }} → {{ expanded.owner[1] }}</p>
        <div v-for="change in expanded.changes" :key="change.name" class="history-values">
          <span :title="change.name">{{ propertyLabel(change.name) }}{{ change.stamp ? ' · 系统标记' : '' }}</span>
          <span>{{ historyValueText(change.name, change.before, expanded.kind === 'created') }}</span>
          <span>{{ historyValueText(change.name, change.after, expanded.kind === 'deleted') }}</span>
        </div>
      </div>
    </li>
    <li v-if="!slice.rows.length" class="history-message">当前筛选下没有记录</li>
  </ul>
  <button v-if="slice.hidden > 0 && showRecords" type="button" class="history-action w-full"
    :title="`默认列出最近 ${NODE_TIMELINE_INITIAL_ROWS} 版，点击展开全部记录`"
    data-testid="model-unit-compare-timeline-more" :data-hidden="slice.hidden" @click="emit('expand')">
    加载更早 {{ slice.hidden }} 版…
  </button>
</template>
