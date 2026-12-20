<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import { categories } from '@/clearance/branchStructure';
import { changeRule, copy, groups, labelRanges, preset, presets, professionals, types, type Column, type Library, type Settings } from '@/clearance/routeSettings';

const props = defineProps<{ library: Library; notice: string }>();
const emit = defineEmits<{ update: [value: Library]; reset: [] }>();
const config = computed(() => props.library.current);
const editor = ref(false);
const name = ref('');
const message = ref('');
const columns = { measure: '测量', model: '模型', label: '标注' } as const;
const fields = Object.keys(columns) as Column[];
const summary = computed(() => fields.map(field => columns[field] + ' ' + types.filter(k => config.value.rules[k][field]).length).join(' · '));
const signature = (s: Settings) => JSON.stringify([s.labelRange, s.disciplines, types.map(k => s.rules[k]), s.intersections, s.highlight, s.warn, s.merge, s.transparency, s.mode]);
const active = computed(() => {
  const key = signature(config.value);
  const i = props.library.saved.findIndex(item => signature(item.settings) === key);
  if (i >= 0) return 'saved-' + i;
  const j = presets.findIndex((_, index) => signature(preset(index)) === key);
  return j < 0 ? 'custom' : String(j);
});
watch(() => props.library.current, () => { message.value = ''; });
function update(next: Partial<Settings>) {
  emit('update', { ...props.library, current: { ...config.value, ...next } });
}
function choose(value: string) {
  message.value = '';
  if (value === 'custom') return;
  const next = value.startsWith('saved-') ? props.library.saved[Number(value.slice(6))]?.settings : preset(Number(value));
  if (next) emit('update', { ...props.library, current: copy(next) });
}
function save() {
  const label = name.value.trim();
  if (!label || label.length > 32) { message.value = '请输入 1 至 32 个字符的方案名'; return; }
  if (props.library.saved.some(item => item.name === label) || presets.some(p => p === label)) {
    message.value = '名称已存在，请换一个方案名'; return;
  }
  emit('update', { ...props.library, saved: [...props.library.saved, { name: label, settings: copy(config.value) }] });
  name.value = '';
  editor.value = false;
  message.value = '已保存方案「' + label + '」';
}
const checked = (event: Event) => (event.target as HTMLInputElement).checked;
</script>

<template>
  <div class="route-options" data-testid="route-options">
    <div class="route-presets">
      <label for="route-plan">测量方案</label>
      <select id="route-plan" :value="active" @change="choose(($event.target as HTMLSelectElement).value)">
        <option v-for="(item,i) in presets" :key="item" :value="String(i)">{{ item }}</option>
        <option value="custom" disabled>自定义</option>
        <optgroup v-if="library.saved.length" label="我的方案">
          <option v-for="(item,i) in library.saved" :key="item.name" :value="'saved-'+i">{{ item.name }}</option>
        </optgroup>
      </select>
      <button type="button" @click="editor = !editor">另存为</button>
    </div>
    <form v-if="editor" class="route-save" @submit.prevent="save">
      <input v-model="name" aria-label="方案名称" placeholder="输入方案名称" maxlength="32" @keydown.esc.prevent="editor=false" />
      <button type="submit">保存方案</button>
    </form>
    <div v-if="notice || message" :class="notice ? 'm-warning' : 'm-help'" role="status">{{ notice || message }}</div>
    <label class="route-presets">标注范围
      <select data-testid="label-range" aria-label="标注范围" :value="config.labelRange"
        @change="update({labelRange: ($event.target as HTMLSelectElement).value as Settings['labelRange']})">
        <option v-for="item in labelRanges" :key="item" :value="item">{{ item }}</option>
      </select>
    </label>
    <p v-if="config.labelRange !== '沿线全部'" class="m-help">优先标注正式净距。无正式结果时显示待核实值。</p>
    <details open>
      <summary>专业与构件 <small>{{ summary }}</small></summary>
      <div class="route-disciplines">
        <label v-for="g in professionals" :key="g">
          <input type="checkbox" :checked="config.disciplines.includes(g)" :aria-label="'专业'+groups[g]"
            @change="update({ disciplines: professionals.filter(x => x === g ? checked($event) : config.disciplines.includes(x)) })" />
          {{ groups[g] }}
        </label>
      </div>
      <table class="route-grid">
        <thead><tr><th scope="col">构件类型</th><th v-for="f in fields" :key="f" scope="col">{{ columns[f] }}</th></tr></thead>
        <tbody>
          <tr v-for="k in types" :key="k">
            <th scope="row">{{ categories[k] }}</th>
            <td v-for="f in fields" :key="f">
              <label :title="categories[k] + ' · ' + columns[f]">
                <input type="checkbox" :data-testid="'rule-'+k+'-'+f" :aria-label="categories[k]+columns[f]"
                  :checked="config.rules[k][f]" @change="update({rules:{...config.rules,[k]:changeRule(config.rules[k], f, checked($event))}})" />
              </label>
            </td>
          </tr>
        </tbody>
      </table>
      <p class="m-help">勾选标注会同时开启测量和模型。只选模型时，附近构件仅作参照。</p>
    </details>
    <details>
      <summary>三维显示与风险 <small>透明度 {{ config.transparency }}%</small></summary>
      <label class="route-opacity">结构透明度
        <input type="range" min="30" max="95" step="1" :value="config.transparency" aria-label="结构透明度"
          @input="update({ transparency: Number(($event.target as HTMLInputElement).value) })" />
        <output>{{ config.transparency }}%</output>
      </label>
      <div class="route-flags">
        <label><input type="checkbox" :checked="config.highlight" @change="update({highlight:checked($event)})" />高亮当前目标</label>
        <label><input type="checkbox" :checked="config.merge" @change="update({merge:checked($event)})" />合并连续标注</label>
        <label><input type="checkbox" :checked="config.intersections" @change="update({intersections:checked($event)})" />只看相交</label>
        <label><input type="checkbox" :checked="config.warn" @change="update({warn:checked($event)})" />提示已发现相交</label>
      </div>
      <p class="m-help">智能显示自动避让，全部显示取消避让。标注范围独立控制标注数量。</p>
    </details>
    <div class="route-foot">
      <button type="button" @click="emit('reset')">恢复默认</button>
      <button v-if="active.startsWith('saved-')" type="button"
        @click="emit('update',{ ...library, saved:library.saved.filter((_,i)=>'saved-'+i!==active) })">
        移除当前方案
      </button>
    </div>
  </div>
</template>

<style scoped>
.route-options { display:grid;gap:6px;min-width:0;font-size:12px; }
.route-options label,.route-presets,.route-save,.route-foot,.route-disciplines,summary { display:flex;align-items:center;gap:5px; }
.route-options label,summary { cursor:pointer; }
.route-presets select,.route-save input,.route-opacity input { min-width:0;flex:1;width:0; }
.route-presets select { height:28px; }
.route-disciplines,.route-foot { justify-content:space-between;flex-wrap:wrap; }
.route-disciplines { padding:7px 3px; }
.route-options details { min-width:0;border:1px solid #8298aa4d;border-radius:5px;overflow:hidden; }
summary { background:#7898aa12;padding:7px;font-weight:600;list-style:none; }
summary::-webkit-details-marker { display:none; }
summary::before { content:'›';font-size:16px;line-height:12px; }
details[open]>summary::before { transform:rotate(90deg); }
summary small { margin-left:auto;opacity:.8;font-size:11px;font-weight:400; }
.route-grid { width:100%;border-collapse:collapse;table-layout:fixed; }
.route-grid th,.route-grid td { border-top:1px solid #8298aa33;text-align:center;padding:0; }
.route-grid th:first-child { width:36%;text-align:left;padding:4px 0 4px 7px; }
.route-grid tbody th { font-weight:400; }
.route-grid thead { background:#7898aa10; }
.route-grid label { justify-content:center;min-height:26px; }
.route-options input[type=checkbox] { width:14px;height:14px;margin:0;accent-color:#087d73;cursor:pointer; }
.route-options p { padding:5px 7px;margin:0; }
.route-flags { display:flex;flex-wrap:wrap;gap:8px;padding:4px 7px; }
.route-flags label { min-width:44%; }
.route-opacity { padding:9px 6px; }
.route-opacity input { accent-color:#087d73; }
.route-foot button { font-size:12px; }
</style>
