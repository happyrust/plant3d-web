<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';

import { ArrowLeft, ChevronLeft, ChevronRight, List, X } from 'lucide-vue-next';

import RuleFindingEvidence from './RuleFindingEvidence.vue';

import type { useRuleResultNavigation } from '@/composables/useRuleResultNavigation';

import { useRuleCheck } from '@/composables/useRuleCheck';
import { useRuleFindingScene } from '@/composables/useRuleFindingScene';
import { coverageText, ruleVerdict } from '@/utils/ruleCheckVerdict';

const props = defineProps<{ nav: ReturnType<typeof useRuleResultNavigation> }>();
const emit = defineEmits<{ back: []; formal: []; manual: [] }>();
const { group, index, page, current, loading, error, go, runId } = props.nav;
const { busy, isolated, notice, focus, release } = useRuleFindingScene();
const { state } = useRuleCheck();
const packRevision = computed(() => state.batches.find(batch => batch.engine === current.value?.engine)?.rulePackRevision);
const root = ref<HTMLElement>();
const body = ref<HTMLElement>();
const jumpInput = ref<HTMLInputElement>();
const showIndex = ref(false);
const jump = ref<number | string>(1);
const preview = computed(() => group.value && group.value.total > group.value.available);
function focusPanel() { root.value?.focus({ preventScroll: true }); }
onMounted(focusPanel);
watch(current, item => {
  if (body.value) body.value.scrollTop = 0;
  if (item) void focus(item);
  else release(false);
}, { immediate: true });
function locate(isolate = false) {
  if (current.value) void focus(current.value, isolate);
}
function select(position: number) {
  if (!group.value || !Number.isInteger(position) || position < 0 || position >= group.value.available) return;
  showIndex.value = false;
  focusPanel();
  void go(position);
}
async function toggleIndex() {
  showIndex.value = !showIndex.value;
  if (!showIndex.value) { focusPanel(); return; }
  jump.value = index.value + 1;
  await nextTick();
  jumpInput.value?.focus();
  jumpInput.value?.select();
  root.value?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: 'nearest' });
}
function keydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
  if (event.key === 'Escape') {
    if (showIndex.value) void toggleIndex();
    else emit('back');
  } else if (showIndex.value) return;
  else if (event.key === 'ArrowUp') select(index.value - 1);
  else if (event.key === 'ArrowDown') select(index.value + 1);
  else if (event.key === 'Enter' && !(event.target as HTMLElement).closest('button,summary,input,a')) locate();
  else return;
  event.preventDefault();
  event.stopPropagation();
}
</script>

<template>
  <section v-if="group" ref="root" tabindex="-1" class="detail" data-testid="rule-check-detail"
    aria-label="校验详情" @keydown="keydown">
    <header>
      <button type="button" data-testid="rule-check-back" @click="emit('back')"><ArrowLeft />返回分类</button>
      <span>{{ group.row.discipline }} · {{ group.row.id }}</span>
    </header>
    <div v-if="showIndex" class="index" data-testid="rule-check-index">
      <form @submit.prevent="select(Number(jump) - 1)">
        <input ref="jumpInput" v-model.number="jump" aria-label="问题序号" type="number" min="1" :max="group.available" required />
        <button type="submit">跳转</button>
        <button type="button" aria-label="关闭索引" @click="toggleIndex"><X /></button>
      </form>
      <button v-for="(item, i) in page.items" :key="item.key" class="index-item" type="button"
        :aria-current="index === page.offset + i" @click="select(page.offset + i)">
        <b>{{ page.offset + i + 1 }}</b><span>{{ item.roomNum || item.branchRefno || item.sourceLabel || '未记录位置' }}</span>
      </button>
    </div>
    <div v-else ref="body" class="body" data-testid="rule-check-detail-body">
      <h3>{{ group.row.title }}</h3>
      <div v-if="preview" class="preview">
        共 {{ group.total }} 项，快速检查仅保留 {{ group.available }} 项
        <button type="button" @click="emit('formal')">执行正式校验</button>
      </div>
      <div v-if="error" role="alert" class="preview">
        {{ error }}
        <button type="button" data-testid="rule-check-page-retry" @click="select(index)">重试</button>
      </div>
      <p v-else-if="loading" class="message" role="status">正在读取第 {{ index + 1 }} 项…</p>
      <RuleFindingEvidence v-else-if="current" :key="current.key" :item="current" :busy="busy"
        :notice="notice" :isolated="isolated" :run-id="runId" :pack-revision="packRevision" @locate="locate" />
      <div v-else-if="group.kind === 'coverage'" class="message" data-testid="rule-check-coverage">
        <h4>检查范围与覆盖情况</h4>
        <p>{{ coverageText(group.row) }}</p>
        <h4>规范要求</h4><p>{{ group.row.requirement || '未记录规范要求' }}</p>
        <button v-if="ruleVerdict(group.row) === 'manual_required'" type="button" @click="emit('manual')">按序选择支吊架</button>
      </div>
      <details v-if="current" :key="current.key + '-diagnostics'">
        <summary>技术诊断</summary>
        <p>{{ coverageText(group.row) }}</p>
        <p v-if="group.row.precise?.refinable" data-testid="rule-check-group-precise">
          估算 {{ group.row.precise.aabbFindings }} <span v-if="!group.row.coverageUnknown && group.row.verdict && group.row.precise.exact >= group.row.precise.cleared">· 精算剔除 {{ group.row.precise.cleared }}</span>
          · 合并 {{ group.row.precise.dedupMerged }} · 保留 {{ group.row.precise.kept }}
        </p>
        <p>引擎 {{ group.row.engine }}</p>
        <p v-if="runId">批次 {{ runId }}</p>
        <p v-if="current.seq != null">原始序号 {{ current.seq }}</p>
        <p v-if="current.evidence?.length && current.detail">{{ current.detail }}</p>
        <p v-if="current.fingerprint">指纹 {{ current.fingerprint }}</p>
        <p v-if="current.witness?.method">见证方式 {{ current.witness.method }}</p>
        <p v-if="current.pendingReason">复核原因 {{ current.pendingReason }}</p>
      </details>
    </div>
    <footer v-if="group.available">
      <button type="button" data-testid="rule-check-prev" :disabled="index === 0" @click="select(index - 1)"><ChevronLeft />上一项</button>
      <button type="button" data-testid="rule-check-position" :aria-expanded="showIndex" title="打开问题索引" @click="toggleIndex">
        <List /><span aria-live="polite">{{ index + 1 }} / {{ group.available }}</span>
      </button>
      <button type="button" data-testid="rule-check-next" :disabled="index + 1 >= group.available" @click="select(index + 1)">下一项<ChevronRight /></button>
    </footer>
  </section>
</template>

<style scoped>
.detail{display:flex;flex:1;min-height:0;flex-direction:column;background:white;color:#1d3346;line-height:1.6;outline:none;overflow-wrap:anywhere}
header,footer,form{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 10px;flex:none;border-bottom:1px solid #d8e2ed}
header span{color:#536c85;font-size:11px;text-align:right}
button{color:#075eae;display:inline-flex;gap:3px;align-items:center;min-height:28px;flex:none}
button svg{width:14px;height:14px;flex:none}
button:hover:not(:disabled){background:#edf5ff}
button:disabled{color:#8797aa;cursor:default}
.detail :deep(:focus-visible){outline:2px solid #176bbd;outline-offset:-2px}
.body,.index{flex:1;min-height:0;overflow:auto}
h3{font-size:14px;line-height:1.45;font-weight:600;padding:11px 12px 0}
h4{font-weight:600;margin:6px 0 4px}
.message,details,.preview{padding:10px 12px}
.preview{margin-top:6px;background:#fff5e7;color:#944213}
details summary{cursor:pointer;color:#49637b}
details p{margin-top:5px;color:#466078}
footer{border-top:1px solid #d8e2ed;border-bottom:0;padding:6px 8px}
footer button:nth-child(2){font-variant-numeric:tabular-nums;background:#eef5fc;justify-content:center;padding:2px 6px;border-radius:4px;flex:0 1 auto;min-width:0}
form{position:sticky;top:0;background:#f6f9fc}
input{min-width:0;width:100%;padding:3px 6px;border:1px solid #b4c7d9;border-radius:3px}
.index-item{display:flex;width:100%;gap:10px;padding:6px 12px;text-align:left;border-bottom:1px solid #ebeff5}
.index-item b{width:38px;text-align:right;font-variant-numeric:tabular-nums;flex:none}
.index-item span{white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
.index-item[aria-current=true]{background:#e6f2ff}
</style>
