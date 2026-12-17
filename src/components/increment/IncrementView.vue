<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, shallowRef, watch } from 'vue';

import type { NameDiffBatchOption as Batch } from './nameDiffFormat';

import {
  genModelV1IncrementView,
  isGenModelV1RouteMissing,
  type GenModelV1IncrementViewRequest,
  type IncrementViewReportDto as Report,
} from '@/api/genModelV1Api';
import { getGenModelV1Dbnums } from '@/composables/useGenModelV1Dbnums';
import { useLocateRefno } from '@/composables/useLocateRefno';
import { subscribeGenModelV1GenerationChange } from '@/model-source/genModelV1/serviceLifecycle';

const props = defineProps<{ dbnums: number[]; batches: Batch[]; initialDb?: number }>();
const db = ref(String(props.initialDb ?? props.batches.find((b) => b.applied)?.dbnum ?? props.dbnums[0] ?? ''));
const projectDbs = shallowRef<number[]>([]);
const options = computed(() => [...new Set([...props.dbnums, ...projectDbs.value])].sort((a, b) => a - b));
let dbRequest = 0;
async function loadProjectDbs() {
  const request = ++dbRequest;
  try {
    const { dbnums } = await getGenModelV1Dbnums();
    if (request !== dbRequest) return;
    projectDbs.value = dbnums
      .filter(d => Number.isInteger(d.dbnum) && d.dbnum > 0 && !d.not_in_project && !d.excluded
        && ['', 'DESI', 'ISOD'].includes((d.db_type ?? '').trim().toUpperCase()))
      .map(d => d.dbnum);
  } catch { /* 仍可选最近的批次库或手填库号。 */ }
}
onMounted(loadProjectDbs);
const site = ref('');
const since = ref('');
const until = ref('');
const batch = shallowRef<Batch>();
const manualWindow = ref(false);
const byName = ref(false);
const unitsByRef = ref(false);
const ignoreRoundoff = ref(false);
const byUnit = computed({
  get: () => byName.value || unitsByRef.value,
  set: (checked: boolean) => { if (!byName.value) unitsByRef.value = checked; },
});
const busy = ref(false);
const editing = ref(true);
const viewport = ref<HTMLElement>();
const scopeLabel = computed(() => {
  let range = '最近一次保存';
  if (batch.value) {
    range = `批次 ${batch.value.from} – ${batch.value.to}`;
  } else if (since.value || until.value) {
    range = [since.value.replace('T', ' ') || '起始', until.value.replace('T', ' ') || '最新'].join(' – ');
  }
  return [site.value.trim() || '全部 SITE', following.value ? '自动 · ' + range : range].join(' · ');
});
const error = ref('');
const result = shallowRef<Report>();
const sites = shallowRef<Report['sites']>([]);
const page = ref(0);
const batchOptions = computed(() => props.batches.filter((b) => b.applied && b.dbnum === Number(db.value)));
const following = computed(() => byName.value && !manualWindow.value && !since.value && !until.value);
const latest = computed(() => batchOptions.value.reduce<Batch | undefined>(
  (last, b) => !last || b.to > last.to ? b : last, undefined,
));
// 列表可能迟到或淘汰旧任务。只跟随更晚的入库窗口，保留手选范围和已解析的分页会话。
function followLatest() {
  const next = latest.value;
  if (!following.value || !next || (batch.value && next.to <= batch.value.to)) return false;
  batch.value = next;
  return true;
}
const labels = { added: '新增', deleted: '删除', modified: '修改' };
const limit = 100;
let serial = 0;
// 第一次切换还未返回时，再次切换也要沿用已经确认的会话对。
let windowPair: Pick<Report, 'a' | 'b'> | undefined;
let controller: AbortController | undefined;
function clear() {
  serial++;
  controller?.abort();
  busy.value = false;
  result.value = undefined;
  editing.value = true;
  windowPair = undefined;
  page.value = 0;
  error.value = '';
}
onScopeDispose(() => {
  dbRequest++;
  clear();
});
onScopeDispose(subscribeGenModelV1GenerationChange(() => {
  db.value = '';
  site.value = '';
  sites.value = [];
  batch.value = undefined;
  manualWindow.value = false;
  projectDbs.value = [];
  clear();
  error.value = '模型服务已切换或重启，请重新选择 DB 号并查询';
  void loadProjectDbs();
}));
watch(db, () => {
  site.value = '';
  sites.value = [];
  batch.value = undefined;
  manualWindow.value = false;
  clear();
}, { flush: 'sync' });
watch([site, since, until], clear, { flush: 'sync' });
watch(latest, () => {
  if ((busy.value || result.value || error.value) && followLatest()) void load();
});
watch([byName, unitsByRef], () => {
  if (!byName.value) ignoreRoundoff.value = false;
  if (db.value) void load(0, windowPair);
}, { flush: 'sync' });

const { locateRefno } = useLocateRefno();
function formatTime(value: string | null) {
  return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '保存时间未知';
}
function chooseBatch(event: Event) {
  const key = (event.target as HTMLSelectElement).value;
  manualWindow.value = key !== 'auto';
  batch.value = batchOptions.value.find(b => b.key === key);
  since.value = '';
  until.value = '';
  sites.value = [];
  void load();
}
function changeTime() {
  batch.value = undefined;
  manualWindow.value = false;
  sites.value = [];
}
async function load(cursor = 0, pinned?: Pick<Report, 'a' | 'b'>) {
  if (!cursor && followLatest()) pinned = undefined;
  clear();
  windowPair = pinned;
  if (!/^[1-9][0-9]*$/.test(db.value.trim()) || Number(db.value) > 0xffffffff) {
    error.value = '请选择或输入有效的 DB 号';
    return;
  }
  const query: GenModelV1IncrementViewRequest = { dbnum: Number(db.value), by_name: byName.value, by_unit: byUnit.value, limit, cursor };
  if (byName.value && ignoreRoundoff.value) query.ignore_coordinate_roundoff = true;
  if (site.value.trim()) query.site = site.value.trim();
  if (pinned && pinned.a != null && pinned.b != null) {
    query.a = pinned.a;
    query.b = pinned.b;
  } else if (batch.value) {
    if (manualWindow.value && !batchOptions.value.some(b => b.key === batch.value?.key)) {
      error.value = '所选批次已移出列表，请重新选择';
      return;
    }
    query.from = batch.value.from;
    query.b = batch.value.to;
  } else {
    if ([since.value, until.value].some(v => v && !Number.isFinite(new Date(v).getTime()))) {
      error.value = '请填写有效的保存时间';
      return;
    }
    if (since.value && until.value && new Date(since.value) >= new Date(until.value)) {
      error.value = '开始时间必须早于结束时间';
      return;
    }
    if (since.value) query.since = new Date(since.value).toISOString();
    if (until.value) query.until = new Date(until.value).toISOString();
  }
  const request = serial;
  busy.value = true;
  controller = new AbortController();
  try {
    const data = await genModelV1IncrementView(query, { signal: controller.signal });
    if (request !== serial) return;
    const hidden = data.hidden_coordinate_roundoff;
    if (query.ignore_coordinate_roundoff
      ? hidden == null || !Number.isSafeInteger(hidden) || hidden < 0
      : hidden != null) {
      throw new Error('坐标尾差筛选未生效，请检查服务版本或取消勾选');
    }
    if (data.dbnum !== query.dbnum || data.by_name !== byName.value || data.by_unit !== byUnit.value
      || (query.a != null && data.a !== query.a) || (query.b != null && data.b !== query.b)
      || (query.from != null && !(data.a != null && data.a > 0 && data.a < query.from))
      || !Array.isArray(data.items) || !Array.isArray(data.sites) || !Array.isArray(data.warnings)) {
      throw new Error('结果与筛选条件不一致，请重新查询或检查服务版本');
    }
    result.value = data;
    editing.value = data.a == null;
    if (viewport.value) viewport.value.scrollTop = 0;
    windowPair = { a: data.a, b: data.b };
    sites.value = data.sites;
    page.value = cursor;
  } catch (e) {
    if (request !== serial) return;
    error.value = isGenModelV1RouteMissing(e)
      ? '当前模型服务版本不支持增量筛选，请升级后重试'
      : e instanceof Error ? e.message : '无法读取增量，请检查服务版本和连接';
  } finally {
    if (request === serial) busy.value = false;
  }
}
</script>

<template>
  <section ref="viewport" class="iv" aria-label="增量筛选" :class="result && !editing ? 'compact' : ''">
    <form class="iv-filters" @submit.prevent="load()">
      <button v-if="result && !editing" class="iv-edit" type="button" :title="scopeLabel" @click="editing = true">
        修改筛选 · {{ scopeLabel }}
      </button>
      <div class="iv-scope">
        <label>DB 号
          <input v-model="db" list="iv-dbs" inputmode="numeric" placeholder="输入库号" required />
          <datalist id="iv-dbs"><option v-for="n in options" :key="n" :value="n" /></datalist>
        </label>
        <label>SITE 节点
          <input v-model="site" list="iv-sites" placeholder="全部 · 名称或参考号" />
          <datalist id="iv-sites">
            <template v-for="s in sites" :key="s.refno">
              <option v-if="s.paired_refno" :value="s.name">同名两端 {{ s.paired_refno }} → {{ s.refno }}</option>
              <option :value="s.refno">{{ s.previous_name ? s.previous_name + ' → ' : '' }}{{ s.name }}</option>
            </template>
          </datalist>
        </label>
        <label>保存窗口
          <select :value="since || until ? 'time' : following ? 'auto' : batch?.key ?? ''" @change="chooseBatch">
            <option value="">最近一次保存</option>
            <option v-if="byName" value="auto">跟随最近已入库批次{{ following ? (batch ? ` · ${batch.from} – ${batch.to}` : ' · 暂用最近一次保存') : '' }}</option>
            <option v-if="since || until" disabled value="time">自选时间</option>
            <option v-for="b in batchOptions" :key="b.key" :value="b.key">批次 {{ b.from }} – {{ b.to }}{{ b.ok ? '' : ' · 数据已入库，任务部分完成' }}</option>
          </select>
        </label>
        <label>开始时间（含）<input v-model="since" type="datetime-local" @input="changeTime" /></label>
        <label>结束时间（不含）<input v-model="until" type="datetime-local" @input="changeTime" /></label>
      </div>
      <label class="iv-check"><input v-model="byName" type="checkbox" />按名称</label>
      <label class="iv-check"><input v-model="byUnit" :disabled="byName" type="checkbox" />按最小交付单元查看</label>
      <label v-if="byName" class="iv-check" title="仅隐藏全部变化都在坐标浮点末位的记录，保留尺寸和方向变化"><input v-model="ignoreRoundoff" type="checkbox" @change="load(0, windowPair)" />忽略坐标尾差</label>
      <button class="iv-go" :disabled="busy" type="submit">查询</button>
    </form>
    <p v-if="editing && !result" class="iv-hint">
      {{ byName ? '按名称只显示发生变化的最小交付单元，隐藏纯换号。' : '按参考号比较，两端的 SITE 归属都可命中。' }}
      <template v-if="!byName">{{ byUnit ? '按项目配置汇总到最近的交付单元。' : '每个变化构件一行。' }}</template>时间按本地时区填写。
    </p>
    <p v-if="busy" role="status">正在读取历史会话并比较…</p>
    <p v-else-if="error" class="iv-error" role="alert">{{ error }}</p>
    <template v-else-if="result">
      <div class="iv-summary" role="status">
        <strong>DB {{ result.dbnum }} · {{ result.total }} 个{{ result.by_unit ? '交付单元' : '构件' }}</strong>
        <span class="added">新增 {{ result.added }}</span><span class="modified">修改 {{ result.modified }}</span><span class="deleted">删除 {{ result.deleted }}</span>
        <span v-if="result.hidden_renumbered">已隐藏纯换号 {{ result.hidden_renumbered }} 条</span>
        <span v-if="result.hidden_coordinate_roundoff != null">已隐藏坐标尾差 {{ result.hidden_coordinate_roundoff }} 条</span>
        <span v-if="result.unassigned">未归属单元 {{ result.unassigned }} 条</span>
        <div v-if="result.total > limit" class="iv-pager">
          <button type="button" :disabled="page === 0" @click="load(Math.max(0, page - limit), windowPair)">上一页</button>
          <span>{{ page + 1 }} – {{ page + result.items.length }} / {{ result.total }}</span>
          <button type="button" :disabled="result.next_cursor == null" @click="load(result.next_cursor ?? 0, windowPair)">下一页</button>
        </div>
      </div>
      <div v-if="result.a != null || result.warnings.length" class="iv-window">
        <span v-if="result.a != null" class="iv-hint">会话 {{ result.a }} → {{ result.b }} · {{ formatTime(result.first_save) }} – {{ formatTime(result.last_save) }}</span>
        <details v-if="result.warnings.length" class="iv-warn" :open="result.a == null">
          <summary>{{ result.warnings.length }} 条提示</summary>
          <p v-for="(w, i) in result.warnings" :key="i">{{ w }}</p>
        </details>
      </div>
      <p v-if="!result.total">{{ result.a == null ? '所选范围没有可比较的保存记录' : result.hidden_coordinate_roundoff ? '仅有坐标尾差，取消勾选可查看' : '当前条件下没有净变化' }}</p>
      <div v-else class="iv-table">
        <table>
          <thead><tr><th>变化</th><th>{{ byUnit ? '交付单元' : '构件' }}</th><th>参考号</th><th>变化原因</th></tr></thead>
          <tbody>
            <tr v-for="row in result.items" :key="[row.category, row.noun, row.old_refno, row.new_refno, row.name].join('|')">
              <td :class="row.category">{{ labels[row.category] }}</td>
              <td><strong>{{ row.name || '未命名' }}</strong> {{ row.noun }}</td>
              <td><span v-if="row.old_refno && row.old_refno !== row.new_refno">{{ row.old_refno }}{{ row.new_refno ? ' → ' : '' }}</span><button v-if="row.new_refno" class="iv-link" type="button" title="在三维视图中定位" @click="locateRefno(row.new_refno)">{{ row.new_refno }}</button></td>
              <td>
                <div v-for="(reason, i) in row.reasons" :key="i">{{ reason }}</div>
                <span v-if="!row.reasons.length">{{ row.category === 'added' ? '目标会话新增' : row.category === 'deleted' ? '目标会话已删除' : '未提供变化明细' }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>

<style scoped>
.iv { flex: 1; container-type: size; min-height: 0; overflow: auto; padding: 8px 12px; font-size: 12px; line-height: 1.6; color: inherit; }
.iv-filters, .iv-summary, .iv-pager { display: flex; flex-wrap: wrap; align-items: end; gap: 10px 14px; }
.iv-scope { display: contents; }
.iv-edit { display: none; }
.iv-window { display: flex; gap: 4px 12px; align-items: baseline; flex-wrap: wrap; margin: 4px 0; }
.iv-warn summary { cursor: pointer; }
.iv-filters { padding-bottom: 8px; border-bottom: 1px solid #94a3b855; }
.iv-filters label { display: grid; gap: 3px; }
.iv-filters .iv-check { display: flex; align-items: center; min-height: 30px; gap: 6px; cursor: pointer; }
.iv input:not([type=checkbox]), .iv select, .iv button { color: inherit; background: transparent; border: 1px solid #94a3b880; border-radius: 5px; padding: 4px 7px; font: inherit; min-height: 30px; }
.iv input[inputmode=numeric] { width: 100px; }
.iv button { cursor: pointer; }
.iv button:disabled { opacity: .5; cursor: default; }
.iv .iv-go { background: #1766ac; color: #fff; border-color: transparent; padding-inline: 18px; }
.iv p { margin: 7px 0; }
.iv-hint { opacity: .78; }
.iv-summary { margin: 8px 0 4px; align-items: center; font-variant-numeric: tabular-nums; }
.iv-table { overflow: auto; margin-top: 4px; }
.iv table { border-collapse: collapse; width: 100%; text-align: left; }
.iv th, .iv td { padding: 7px 9px; border-bottom: 1px solid #94a3b845; vertical-align: top; text-align: left; }
.iv th { background: #94a3b814; white-space: nowrap; }
.iv td:first-child { white-space: nowrap; }
.iv td:not(:first-child) { overflow-wrap: anywhere; min-width: 90px; }
.iv .added { color: #087552; }
.iv .modified { color: #2268af; }
.iv .deleted, .iv-error { color: #bd3939; }
.iv-warn { color: #a56208; }
.iv .iv-link { color: #1766ac; border: 0; padding: 0; min-height: 0; text-decoration: underline; }
.iv-pager { justify-content: flex-end; align-items: center; margin-left: auto; }
@container (max-height: 360px) or (max-width: 680px) {
  .compact .iv-scope { display: none; }
  .compact .iv-edit { display: inline-block; flex: 1; min-width: 112px; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .iv-filters, .iv-summary, .iv-pager { gap: 4px 9px; align-items: center; }
  .iv-filters { padding-bottom: 4px; }
  .iv-summary { margin: 4px 0 0; }
  .iv-window { margin: 2px 0; font-size: 11px; }
  .iv .iv-check, .iv button { min-height: 24px; }
  .iv button, .iv th, .iv td { padding: 2px 6px; }
  .iv .iv-link { padding: 0; min-height: 0; }
}
</style>
