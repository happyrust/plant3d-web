<script setup lang="ts">
import { computed } from 'vue';

import { useSupportCalculation } from './useSupportCalculation';

import { operations, refText } from '@/api/supportSpatial';

const {
  op,
  positionType,
  source,
  sourceLabel,
  radius,
  tolerance,
  targets,
  result,
  selected,
  busy,
  error,
  notice,
  pending,
  show,
  faded,
  rows,
  counts,
  clear,
  resetScene,
  readSelection,
  focus,
  toggleFade,
  switchList,
  calculate,
} = useSupportCalculation();
const position = computed(() => op.value === 'support-position');
const clamp = computed(() => op.value === 'pcla-component');
const versions = computed(() =>
  result.value?.source_version.databases
    .filter((d) => d.db_type === 'DESI')
    .map((d) => d.dbnum + ' @ ' + d.sesno)
    .join('，'),
);
</script>

<template>
  <div class="support-pane" data-testid="support-panel">
    <form class="m-section" @submit.prevent="calculate">
      <label class="m-field">计算项目
        <select v-model="op" data-testid="support-operation">
          <option v-for="item in operations" :key="item.key" :value="item.key">{{ item.label }}</option>
        </select>
      </label>
      <div class="m-field">
        <label for="support-source">{{ clamp ? '管夹 PCLA' : '支架' }}参考号</label>
        <div class="m-input">
          <input id="support-source"
            v-model="source"
            spellcheck="false"
            :placeholder="clamp ? '选择管夹或填写编号' : '选择支架或填写编号'" />
          <button type="button" class="shrink-0" @click="readSelection">读取选中</button>
        </div>
      </div>
      <p v-if="sourceLabel && !result" class="m-subtle">{{ sourceLabel }}</p>
      <template v-if="position">
        <label class="m-field">定位类型
          <select v-model="positionType" data-testid="support-type">
            <option value="S1">S1 · 最高圆板中心</option>
            <option value="S2">S2 · 方钢起端与距墙</option>
          </select>
        </label>
        <template v-if="positionType === 'S2'">
          <label class="m-field">搜索半径（mm）<input v-model="radius" inputmode="decimal" /></label>
          <label class="m-field">附加定位块类型<input v-model="targets" placeholder="可选，如 BOX,CYLI" /></label>
          <p class="m-help">每轴取正负方向最近命中，Z 轴同时检查上下楼板。</p>
        </template>
      </template>
      <template v-else>
        <label class="m-field">匹配容差（mm）<input v-model="tolerance" inputmode="decimal" /></label>
        <p class="m-help">
          {{
            clamp
              ? '容差用于夹点到管段轴线的偏差，仍需核对夹持配合。'
              : '正间隙只列为待复核。扩大容差不会确认实体接触。'
          }}
        </p>
      </template>
      <div class="m-actions">
        <button class="m-primary" data-testid="support-run" :disabled="busy" type="submit">
          {{ busy ? '计算中…' : result ? '重新计算' : '开始计算' }}
        </button>
        <button v-if="busy || result || error" type="button" @click="clear">
          {{ busy ? '停止' : '清空结果' }}
        </button>
      </div>
      <p v-if="error" class="m-error" role="alert">{{ error }}</p>
    </form>
    <section v-if="result" class="m-section" data-testid="support-results">
      <div class="identity">
        {{ result.source.noun }} {{ result.source.name || refText(result.source_refno) }} <span>mm</span>
      </div>
      <div class="m-actions filters">
        <button type="button" :aria-pressed="!pending" @click="switchList(false)">已确认 {{ counts[0] }}</button>
        <button type="button" class="pending" :aria-pressed="pending" @click="switchList(true)">
          待复核 {{ counts[1] }}
        </button>
      </div>
      <div v-if="result.partial || result.warnings.length" class="m-warning" role="status">
        <strong v-if="result.partial">数据不完整，可能缺项</strong>
        <details>
          <summary>查看提示（{{ result.warnings.length }}）</summary>
          <p v-for="msg in result.warnings" :key="msg">{{ msg }}</p>
        </details>
      </div>
      <p v-if="!counts[0] && !counts[1]" class="m-help">
        {{ result.partial ? '数据不足，暂时无法判断。' : '本次范围内未匹配到对象。请核对参考号、版本和参数。' }}
      </p>
      <p v-else-if="!rows.length" class="m-help">当前分组没有记录，请查看另一分组。</p>
      <div v-if="selected" class="m-actions">
        <button type="button" @click="show = !show">{{ show ? '隐藏标注' : '显示标注' }}</button>
        <button type="button" :aria-pressed="faded" @click="toggleFade">
          {{ faded ? '取消淡化' : '淡化其他' }}
        </button>
        <button type="button" @click="resetScene">恢复场景</button>
      </div>
      <p v-if="notice" class="m-help" role="status">{{ notice }}</p>
      <article v-for="(row, i) in rows" :key="i" :class="{ pending: row.review, current: selected === row }">
        <button type="button"
          class="locate"
          :aria-pressed="selected === row"
          data-testid="support-locate"
          @click="focus(row)">
          <b>{{ row.title }}</b><span>定位 ↗</span>
          <strong>{{ row.summary }}</strong>
        </button>
        <template v-if="selected === row">
          <p v-if="row.reasons.length" class="m-warning">{{ row.reasons.join('，') }}</p>
          <dl>
            <template v-for="([key, value], j) of row.fields" :key="j">
              <dt>{{ key }}</dt>
              <dd>{{ value }}</dd>
            </template>
          </dl>
        </template>
      </article>
      <details class="m-subtle">
        <summary>查询依据与版本</summary>
        <p>
          世界坐标 XYZ，单位 mm。{{
            result.applied.radius != null
              ? '搜索半径 ' + result.applied.radius + ' mm'
              : result.applied.tolerance != null
                ? '容差 ' + result.applied.tolerance + ' mm'
                : 'S1 定位'
          }}
        </p>
        <p>设计库号 @ 会话 {{ versions }}</p>
      </details>
    </section>
  </div>
</template>

<style scoped>
.support-pane {
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
  min-width: 0;
  width: 100%;
  padding-bottom: 12px;
}
.support-pane .m-actions {
  flex-wrap: wrap;
}
.identity,
.locate {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.identity {
  font-weight: 600;
}
.identity span {
  font-size: 12px;
  opacity: 0.65;
}
.filters button {
  flex: 1;
}
.filters button[aria-pressed='true'] {
  background: #0e948922;
  color: #08796f;
}
.filters button.pending[aria-pressed='true'] {
  background: #f59e0b20;
  color: #b96500;
}
article {
  border: 1px solid #94a3b850;
  border-radius: 7px;
  margin: 8px 0;
  overflow: hidden;
}
article.current {
  border-color: #0d9488;
}
article.pending.current {
  border-color: #d97706;
}
article .locate {
  padding: 10px;
  width: 100%;
  height: auto;
  min-height: 52px;
  flex-wrap: wrap;
  white-space: normal;
  text-align: left;
  border: 0;
  background: transparent;
  color: inherit;
  line-height: 1.5;
}
.locate strong {
  width: 100%;
  font-size: 14px;
  color: #078575;
}
.pending .locate strong {
  color: #bc6600;
}
.locate span {
  font-size: 12px;
}
dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  padding: 4px 10px 12px;
  gap: 7px;
  font-size: 12px;
}
dt {
  opacity: 0.75;
}
dd {
  margin: 0;
  text-align: right;
}
article .m-warning {
  padding: 6px 10px;
}
summary {
  cursor: pointer;
}
details p {
  margin: 6px 0;
}
.support-pane .m-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 4px;
  margin-bottom: 8px;
}
.support-pane .m-field input,
.support-pane .m-field select {
  width: 100%;
  min-width: 0;
}
.support-pane .m-subtle {
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.support-pane .identity {
  font-size: 12px;
}
.support-pane .m-input {
  display: flex;
  gap: 6px;
  min-width: 0;
}
.support-pane .m-help {
  line-height: 1.5;
}
.support-pane .m-actions {
  gap: 5px;
}
.support-pane .m-actions button {
  white-space: nowrap;
}
.support-pane .m-section {
  min-width: 0;
}
.support-pane .locate {
  line-height: 1.4;
}
.support-pane .locate strong {
  font-variant-numeric: tabular-nums;
}
.support-pane .m-warning {
  line-height: 1.5;
}
</style>
