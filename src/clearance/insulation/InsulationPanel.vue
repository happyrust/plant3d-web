<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';

import { coatingReading } from './coating';
import { insulationHistory as history } from './history';
import { measurePairs, meshReading, type Batch } from './insulatedPairs';
import InsulatedResults from './InsulatedResults.vue';
import { manualThickness, readingText, type Input, type Mode } from './insulation';

import type { StructureFilter } from './insulatedStructure';
import type { PipeRowGroup } from '@/clearance/domain/pipeRowGeometry';

import { measurementSceneRevision } from '@/clearance/stores/measurementSceneState';
import { useViewerContext } from '@/composables/useViewerContext';
import { createGenModelV1GenerationGuard, subscribeGenModelV1GenerationChange } from '@/model-source/genModelV1/serviceLifecycle';
import { toRefnoKey } from '@/utils/refnoKey';

const props = defineProps<{
  branches: readonly string[];
  groups?: readonly PipeRowGroup[];
  structure?: StructureFilter;
  radius: number;
  displayed: boolean;
}>();
const { dimensionSystem, modelUnitCompareActive } = useViewerContext();
const mode = ref<Mode>('bare');
const left = ref(''), right = ref('');
const sourceMesh = ref(''), targetMesh = ref('');
const expanded = ref(false);
const error = ref('');
const result = shallowRef<Batch>();
const request = shallowRef<AbortController>();
const origin = computed(() => props.structure ? 'insulated-structure' : 'insulated-pipes');
const title = computed(() => props.structure ? '结构' : props.groups ? '连排' : props.branches.length === 1 ? '周边' : '管间');
const manual = computed(() => mode.value === 'manual');
const coating=ref(['0','0','0','0']);
const coatingLabels=['源侧保温','源侧伴热外凸','目标保温','目标伴热外凸'];
const mesh = computed(() => mode.value === 'mesh'||mode.value==='coating');
const active = computed(() => expanded.value && mode.value !== 'bare' && !modelUnitCompareActive?.value && history.allowed.value);
const key = computed(() => JSON.stringify([origin.value, title.value, mode.value, props.branches,
  props.radius, props.structure, props.groups?.map(g => g.key),
  manual.value ? [left.value, right.value] : mesh.value ? [sourceMesh.value, targetMesh.value,coating.value] : null]));

function clear() {
  request.value?.abort();
  request.value = undefined;
  result.value = undefined;
  error.value = '';
}

const off = subscribeGenModelV1GenerationChange(clear);
watch(mode, (to, from) => {
  if (from === 'mesh' || from === 'coating' || to === 'mesh' || to === 'coating') {
    sourceMesh.value = targetMesh.value = '';
    coating.value = ['0','0','0','0'];
  }
}, { flush: 'sync' });
watch([key, active, dimensionSystem, history.revision, measurementSceneRevision, () => props.groups], clear, { flush: 'sync' });
watch(history.revision, () => {
  left.value = right.value = sourceMesh.value = targetMesh.value = '';
  mode.value = 'bare';coating.value=['0','0','0','0'];
}, { flush: 'sync' });
onBeforeUnmount(() => { clear(); off(); });

function input(raw: string): Input {
  if (!manual.value) return { mode: 'auto' };
  const mm = manualThickness(raw);
  if (mm === undefined) throw new Error('请输入 0 至 1000 mm 的径向厚度，最多三位小数。');
  return { mode: 'manual', mm };
}

async function measure() {
  clear();
  if (!active.value) return;
  const controller = new AbortController();
  const guard = createGenModelV1GenerationGuard(controller.signal);
  request.value = controller;
  const { signal } = guard;
  try {
    const branches = props.branches.map(toRefnoKey);
    let batch: Batch;
    if (mesh.value) {
      const bare=await meshReading(sourceMesh.value,targetMesh.value,signal);
      batch = { rows: [mode.value==='coating'?coatingReading(bare,coating.value):bare], notes: [] };
    } else if (props.structure) {
      const { measureStructure } = await import('./insulatedStructure');
      guard.assertCurrent();
      batch = await measureStructure(branches[0] ?? '', input(left.value), props.radius, props.structure, signal);
    } else {
      batch = await measurePairs({ branches, radius: props.radius, groups: props.groups }, [input(left.value), input(right.value)], signal);
    }
    guard.assertCurrent();
    const rows = batch.rows.map(row => ({ ...row, id: origin.value + ':' + mode.value + ':' + row.id }))
      .sort((a, b) => a.gapMm - b.gapMm);
    result.value = { rows, notes: [...new Set(batch.notes)] };
    history.save(key.value, title.value + ' · ' + (mode.value==='coating'?'管件外扩试算':mesh.value ? '指定实体' : manual.value ? '手填试算' : '按管段读取'), rows, result.value.notes);
  } catch (cause) {
    if (!controller.signal.aborted) error.value = cause instanceof Error ? cause.message : '读取失败，请重试。';
  } finally {
    guard.dispose();
    if (request.value === controller) request.value = undefined;
  }
}
</script>

<template>
  <details class="m-section text-xs" data-testid="insulation-panel" @toggle="expanded = ($event.target as HTMLDetailsElement).open">
    <summary class="cursor-pointer font-semibold text-sky-900">保温复核 · {{ title }}</summary>
    <div v-if="modelUnitCompareActive || !history.allowed.value" class="m-help">请先退出历史版本对比。</div>
    <div v-else class="my-1 grid gap-1">
      <label class="m-field">
        <span>计算方式</span>
        <select v-model="mode" data-testid="insulation-mode">
          <option value="bare">裸管（原测量）</option>
          <option value="auto">含保温 · 按管段读取</option>
          <option value="manual">手填试算</option>
          <option value="mesh">已建保温实体</option>
          <option value="coating">裸管件保温及伴热外扩试算</option>
        </select>
      </label>
      <p v-if="mode === 'bare'" class="m-help">沿用原检测结果。核对保温时另列读数。</p>
      <template v-else-if="mesh">
        <label class="m-field">{{ mode==='coating'?'裸管件编号':'保温实体编号' }}<input v-model="sourceMesh" placeholder="构件编号" data-testid="insulation-mesh-source" /></label>
        <label class="m-field">目标实体编号<input v-model="targetMesh" placeholder="构件编号" data-testid="insulation-mesh-target" /></label>
        <template v-if="mode==='coating'">
          <label v-for="(label,i) in coatingLabels" :key="label" class="m-field">{{ label }} mm<input v-model="coating[i]" inputmode="decimal" /></label>
          <p class="m-help">仅选未建保温的弯头、三通、法兰、阀门等。伴热输入超出原外表面的最大径向值，各方向等量外扩，不能判定实际干涉。</p>
        </template>
        <p v-else class="m-help">按指定两实体的实际表面测量。请确认编号对应的实体，不再扣减厚度。</p>
      </template>
      <template v-else>
        <template v-if="manual">
          <label class="m-field">源侧厚度 mm<input v-model="left" inputmode="decimal" data-testid="insulation-left" placeholder="0 至 1000" /></label>
          <label v-if="!structure" class="m-field">其余管厚度 mm<input v-model="right" inputmode="decimal" data-testid="insulation-right" placeholder="0 至 1000" /></label>
          <p v-if="branches[0]" class="m-help">源侧为 {{ branches[0] }}。厚度按径向输入，仅用于本次试算。</p>
        </template>
        <p v-if="structure" class="m-help">按搜索半径复核直管至结构本体的三维名义间隔，单独核算楼板高差请用原测量。</p>
        <p v-else-if="groups" class="m-help">复核原连排相邻截面，沿用当前归排。若管段变更，请先重新检测连排。</p>
        <p v-else class="m-help">按整根支管逐一直管复核，列出各管对最小值。不含弯头、阀门和伴热。端部按胶囊体下界表示。</p>
        <p class="m-help">零或负值需复核，名义间隔不判定实体碰撞。</p>
      </template>
      <div v-if="active" class="m-actions">
        <button v-if="request" type="button" @click="clear">取消保温复核</button>
        <button v-else type="button" data-testid="insulation-run" @click="measure">计算保温后间隔</button>
        <button v-if="result" type="button" @click="clear">收起结果</button>
      </div>
      <p v-if="error" class="m-error" role="alert">{{ error }}</p>
      <template v-if="result">
        <p role="status" class="m-help">{{ result.rows.length ? '按已核实段的余量从小到大排列，选择一条定位。' : '未取得可显示的间隔。' }}</p>
        <p v-if="result.notes.length" class="m-warning">存在复核提示，仅代表已核实范围，不能据此判定整管通过。</p>
        <details v-if="result.notes.length" class="m-warning">
          <summary>有 {{ result.notes.length }} 条复核提示</summary>
          <p v-for="note in result.notes" :key="note" class="break-all">{{ note }}</p>
        </details>
        <InsulatedResults :rows="result.rows" :source="origin" :displayed="displayed !== false" />
      </template>
      <p v-if="history.persistenceError.value" role="alert" class="m-error">{{ history.persistenceLabel.value }}</p>
      <details v-if="history.records.value.length" class="text-xs">
        <summary>本机历史 · 需重算</summary>
        <p class="m-help">{{ history.persistenceLabel.value }}。旧结果不自动上屏。</p>
        <details v-for="item in history.records.value" :key="item.key" class="break-all">
          <summary>{{ item.title }} · {{ item.time.slice(0, 10) }}</summary>
          <p v-for="row in item.rows" :key="row.id">{{ row.label }} · {{ readingText(row) }} · {{ row.evidence }}</p>
          <p v-for="note in item.notes" :key="note">{{ note }}</p>
          <button type="button" @click="history.forget(item.key)">删除此记录</button>
        </details>
      </details>
    </div>
  </details>
</template>
