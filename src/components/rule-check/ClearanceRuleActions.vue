<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';

import RuleDraftAction from './RuleDraftAction.vue';

import type { ClearanceReading } from '@/utils/ruleCheckClearance';

import { readProjectRulePack, type ProjectRulePack } from '@/api/ruleCheckRuns';
import { useRuleCheck } from '@/composables/useRuleCheck';
import { onCurrentProjectPathChange } from '@/lib/currentProject';
import { createGenModelV1GenerationGuard, subscribeGenModelV1GenerationChange } from '@/model-source/genModelV1/serviceLifecycle';
import { emitCommand } from '@/ribbon/commandBus';
import { basisLabels, compareReading, readingRefs } from '@/utils/ruleCheckClearance';

const props = defineProps<ClearanceReading>();
const { state, loadCatalogs } = useRuleCheck();
const open = ref(false);
const selectedId = ref('');
const loading = ref(false);
const pack = shallowRef<ProjectRulePack>();
const refs = computed(() => readingRefs(props));
const rules = computed(() => state.catalogError ? [] : state.catalog.filter(row => props.ruleIds?.length
  ? props.ruleIds.includes(row.id) : row.engine === 'spatial' && row.unit === 'mm'));
const selected = computed(() => rules.value.find(row => row.id === selectedId.value));
const comparison = computed(() => selected.value && compareReading(props, selected.value, pack.value));
const disabled = computed(() => loading.value || state.catalogLoading || !selected.value || pack.value?.overrides?.[selected.value.id]?.enabled === false);
let controller: AbortController | undefined;
let unsubscribe: (() => void) | undefined;

function close() {
  unsubscribe?.();
  unsubscribe = undefined;
  controller?.abort();
  open.value = false;
  loading.value = false;
  selectedId.value = '';
  pack.value = undefined;
}

watch([() => props.source, () => props.target, () => props.basis, () => props.measuredMm, () => props.label,
  () => props.pointMm?.join(','), () => props.ruleIds?.join(',')], close, { flush: 'sync' });
watch(rules, list => {
  if (open.value && !list.some(r => r.id === selectedId.value)) {
    selectedId.value = list.find(row => pack.value?.overrides?.[row.id]?.enabled !== false)?.id ?? '';
  }
});
onBeforeUnmount(close);

async function toggle() {
  if (open.value) return close();
  const service = subscribeGenModelV1GenerationChange(close);
  const project = onCurrentProjectPathChange(close);
  unsubscribe = () => { service(); project(); };
  open.value = true;
  controller = new AbortController();
  const guard = createGenModelV1GenerationGuard(controller.signal);
  loading.value = true;
  try {
    const [active] = await Promise.all([
      readProjectRulePack({ signal: guard.signal }).catch(() => undefined),
      state.catalogLoaded && !state.catalogError ? undefined : loadCatalogs(),
    ]);
    if (guard.signal.aborted) return;
    if (active?.active === true && active.overrides && Number.isSafeInteger(active.revision) && active.checksum) {
      pack.value = active;
    }
    selectedId.value = (rules.value.find(row => pack.value?.overrides[row.id]?.enabled !== false) ?? rules.value[0])?.id ?? '';
  } finally {
    if (!guard.signal.aborted) loading.value = false;
    guard.dispose();
  }
}

function openCheck() {
  const rule = selected.value;
  if (disabled.value || !rule || state.running || !refs.value.length || !comparison.value) return;
  state.activeEngine = rule.engine;
  state.selectedRuleIds = [rule.id];
  state.mode = 'quick';
  state.searchKeyword = rule.id;
  state.activeDiscipline = 'all';
  state.precise = rule.engine === 'spatial';
  state.attrScopeText = rule.engine === 'attrs' ? refs.value.join(', ') : '';
  state.branScope = 'single';
  state.branRefno = rule.engine === 'bran' ? refs.value[0]! : '';
  state.clearance = {
    source: props.source, target: props.target, label: props.label, measuredMm: props.measuredMm,
    basis: props.basis, pointMm: props.pointMm?.slice(), rule, comparison: comparison.value,
  };
  emitCommand('panel.ruleCheck');
  close();
}
</script>

<template>
  <div class="clearance-rule" @click.stop @keydown.stop>
    <button type="button" data-testid="clearance-rule-toggle" :aria-expanded="open" @click="toggle">
      {{ open ? '收起规则' : '对照规范' }}
    </button>
    <div v-if="open" class="reference">
      <strong>{{ label }} · {{ basisLabels[basis] }}<template v-if="Number.isFinite(measuredMm)"> {{ measuredMm }} mm</template></strong>
      <p v-if="!refs.length" role="alert">请使用源构件和目标构件的有效编号。</p>
      <p v-if="loading || state.catalogLoading" role="status">正在核对规则版本…</p>
      <template v-else>
        <p v-if="!pack" role="status">未取得项目规则包，仅显示内置参考。</p>
        <label v-if="rules.length" class="block">参考规则
          <select v-model="selectedId" data-testid="clearance-rule-picker">
            <option value="">选择一条规则</option>
            <option v-for="rule in rules" :key="rule.id" :value="rule.id">
              {{ rule.id }} · {{ rule.title }}
            </option>
          </select>
        </label>
        <p v-else role="status">没有可用的对应规则，请在规范校验中刷新目录。</p>
        <p v-if="comparison" class="comparison">{{ comparison }}</p>
        <p>差额只供对照。正式校验需按项目规则重新计算。</p>
        <div class="operations">
          <button type="button" :disabled="disabled || state.running || !refs.length" @click="openCheck">打开规范校验</button>
          <RuleDraftAction v-if="refs.length" :refnos="refs" :point-mm="pointMm" :title="label"
            :detail="[basisLabels[basis], Number.isFinite(measuredMm) ? measuredMm + ' mm' : '', selected?.id,
                      comparison, '仅作测量参考，待复核'].filter(Boolean).join(' · ')" />
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.clearance-rule{font-size:12px;line-height:1.55;overflow-wrap:anywhere}
button{border:1px solid #a8c6da;background:white;color:#125582;border-radius:4px;padding:3px 7px}
button:hover{background:#ebf4fc}
button:disabled{opacity:.5}
.reference{padding:6px 8px;margin-top:5px;color:#345267;background:#f6f9fc;border:1px solid #d6e3ec;border-radius:5px}
.reference>*+*{margin-top:5px}
select{display:block;width:100%;max-width:100%;border:1px solid #cbd8e5;border-radius:3px;padding:4px;background:white}
.comparison{font-weight:600;color:#125582;font-variant-numeric:tabular-nums}
.operations{display:flex;flex-wrap:wrap;gap:6px;align-items:baseline}
</style>
