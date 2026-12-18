<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';

import { labelIdentity, type PersonalSettings } from '../services/mbdPersonal';
import { activePersonalSession, personalCanvas } from '../services/mbdPersonalSession';

import { mbdAnnotationTypeLabel } from './mbdAnnotationTypes';

import type { MbdV2Label } from '../adapters/mbdV2Contract';

import { useScreenshot } from '@/composables/useScreenshot';
import { useViewerContext } from '@/composables/useViewerContext';
import { toRefnoKey } from '@/utils/refnoKey';

const props = defineProps<{ selectedId: string | null }>();
const context = useViewerContext();
const screenshot = useScreenshot();
const session = activePersonalSession;
const preferred = defineModel<string>('subjectId', { default: '' });
const subjects = computed(() => [...(session.value?.entries.value.values() ?? [])]);
const entry = computed(() => subjects.value.find(e => e.raw.subject?.refno === preferred.value) ?? subjects.value[0]);
const id = computed(() => entry.value?.raw.subject?.refno ?? '');
const kind = computed(() => entry.value?.raw.annotation_type ?? '');
const equipment = computed(() => kind.value.endsWith('_equi'));
const isPipe = computed(() => kind.value.endsWith('_pipe'));
const civil = computed(() => kind.value === 'civil' || kind.value === 'arch');
const editing = ref(false);
const point = ref('');
const walls = ref('');
const floor = ref('');
const note = ref('');
const error = ref('');
const selected = ref('');
const dx = ref(0);
const dy = ref(0);
const height = ref('');
const size = ref('');
const look = ref('');
const opening = ref('');
const thick = ref('');
const auto = ref('');
const split = ref('');
const picking = ref('');
const labels = computed(() => entry.value?.current.primitives.filter((p): p is MbdV2Label => p.kind === 'label'
  && p.id !== id.value + ':personal:note') ?? []);
const chosen = computed(() => labels.value.find(p => p.id === selected.value));
const canSave = computed(() => !!entry.value?.key && !entry.value?.busy && entry.value.dirty);
let cleanup: (() => void) | undefined;
function stopPicking() {
  cleanup?.();
  cleanup = undefined;
  picking.value = '';
}
onUnmounted(stopPicking);
function setLabel() {
  const v = entry.value?.settings.labels?.[selected.value];
  dx.value = v?.dx ?? 0;
  dy.value = v?.dy ?? 0;
  height.value = String(v?.height ?? '');
}
watch(selected, setLabel);
watch(() => props.selectedId, value => {
  if (!value) return;
  for (const e of subjects.value) {
    const found = e.current.primitives.find(p => p.kind === 'label' &&
      (value === p.id || value === e.raw.subject?.refno + ':' + p.id));
    if (found) { preferred.value = e.raw.subject!.refno; selected.value = found.id; return; }
  }
});
watch([id, () => entry.value?.settings], () => {
  stopPicking();
  error.value = '';
  const s = entry.value?.settings;
  point.value = s?.base_point_design_m?.join(', ') ?? '';
  walls.value = s?.wall_refnos?.join(', ') ?? '';
  floor.value = s?.floor_refno ?? '';
  note.value = s?.note ?? '';
  const p = s?.params;
  size.value = String(p?.[sizeKey()] ?? '');
  look.value = String(p?.look_dir ?? '');
  opening.value = String(p?.opening_pos ?? '');
  thick.value = String(p?.wall_thick_after_name ?? '');
  auto.value = String(p?.auto_cheight ?? '');
  split.value = String(p?.sep_small_dim ?? '');
  if (!chosen.value) selected.value = labels.value[0]?.id ?? '';
  setLabel();
}, { immediate: true });
function pick(mode: '基准点'|'定位墙'|'参考楼板') {
  stopPicking();
  const canvas = personalCanvas.value;
  const port = context.dimensionSystem.value?.snapPort;
  if (!canvas || !port) { error.value = '当前视口不支持捕捉，可手动输入。'; return; }
  error.value = '';
  picking.value = mode;
  const cancel = (ev: KeyboardEvent) => { if (ev.key === 'Escape') stopPicking(); };
  const hit = (ev: PointerEvent) => {
    if (ev.target !== canvas || ev.button !== 0) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    const rect = canvas.getBoundingClientRect();
    const candidate = port.query({ screen: { x: ev.clientX - rect.left, y: ev.clientY - rect.top },
      thresholdPx: 12, capabilities: ['point'] })[0];
    if (!candidate?.anchor.snapshot) { error.value = '未捕捉到模型，请重新点选。'; return; }
    const object = toRefnoKey(candidate.anchor.semanticRef?.refno);
    if (mode !== '基准点' && !object) { error.value = '所选位置缺少构件编号。'; return; }
    if (mode === '基准点') point.value = candidate.anchor.snapshot.join(', ');
    else if (mode === '参考楼板') floor.value = object;
    else {
      const values = tokens(walls.value);
      walls.value = values.length >= 2 ? object : [...new Set([...values, object])].join(', ');
    }
    error.value = candidate.anchor.accuracy === 'approximate' ? '已捕捉近似表面点，请核对后预览。' : '';
    stopPicking();
  };
  window.addEventListener('pointerdown', hit, true);
  window.addEventListener('keydown', cancel, true);
  cleanup = () => {
    window.removeEventListener('pointerdown', hit, true);
    window.removeEventListener('keydown', cancel, true);
  };
}
function tokens(text: string) { return text.trim().split(/[,，\s]+/).filter(Boolean); }
function sizeKey() { return equipment.value ? 'dim_cheight' : civil.value ? 'civil_dim_cheight' : 'cheight_ratio'; }
async function downloadPng() {
  try {
    if (!(await screenshot.captureAndDownload('MBD-' + id.value + '.png'))) {
      error.value = '当前视口无法导出 PNG。';
    }
  } catch { error.value = '导出 PNG 失败，请检查视口。'; }
}
async function apply() {
  const e = entry.value;
  if (!e || e.busy) return;
  stopPicking();
  error.value = '';
  const options: PersonalSettings = {};
  const params: Record<string, string|number|boolean> = {};
  if (size.value) {
    if (!(Number(size.value) > 0 && Number.isFinite(Number(size.value)))) {
      error.value = '请输入有效的正数字高或比例。'; return;
    }
    params[sizeKey()] = Number(size.value);
  }
  if (civil.value && look.value) params.look_dir = look.value;
  if (kind.value === 'civil' && opening.value) params.opening_pos = opening.value === 'true';
  if (kind.value === 'civil' && thick.value) params.wall_thick_after_name = thick.value === 'true';
  if (!equipment.value && auto.value) params.auto_cheight = auto.value === 'true';
  if (!equipment.value && split.value) params.sep_small_dim = split.value === 'true';
  if (Object.keys(params).length) options.params = params;
  if (equipment.value) {
    const coords = tokens(point.value).map(Number);
    if (point.value.trim() && (coords.length !== 3 || !coords.every(Number.isFinite))) {
      error.value = '请输入三个有效的设计坐标，单位为米。'; return;
    }
    if (coords.length) options.base_point_design_m = [coords[0]!, coords[1]!, coords[2]!];
    const refs = tokens(walls.value);
    if (refs.length > 2 || [...refs, ...tokens(floor.value)].some(r => !/^=?\d+[_/]\d+$/.test(r))
        || tokens(floor.value).length > 1) { error.value = '请检查墙板编号，最多两面墙和一块楼板。'; return; }
    if (refs.length) options.wall_refnos = refs;
    if (floor.value.trim()) options.floor_refno = floor.value.trim();
  }
  if (note.value.trim()) options.note = note.value.trim();
  const changes = { ...e.settings.labels };
  const label = chosen.value;
  if (label?.kind === 'label') {
    if (dx.value || dy.value || height.value) {
      changes[label.id] = { dx: Number(dx.value), dy: Number(dy.value), identity: labelIdentity(label),
        ...(height.value ? { height: Number(height.value) } : {}) };
    } else delete changes[label.id];
  }
  if (Object.keys(changes).length) options.labels = changes;
  await session.value?.change(e, options);
}
</script>

<template>
  <section v-if="entry && session" class="personal" aria-label="个人标注调整">
    <button type="button" class="toggle" :aria-expanded="editing"
      @click="editing = !editing; stopPicking()">
      <span>个人标注调整</span><span>{{ mbdAnnotationTypeLabel(kind) }} · {{ editing ? '收起' : '展开' }}</span>
    </button>
    <p v-if="entry.status" role="status">{{ entry.status }}</p>
    <form v-if="editing" @submit.prevent="apply">
      <select :value="id" aria-label="当前标注对象" @change="preferred = ($event.target as HTMLSelectElement).value">
        <option v-for="e in subjects" :key="e.raw.subject!.refno" :value="e.raw.subject!.refno">
          {{ mbdAnnotationTypeLabel(e.raw.annotation_type) }} · {{ e.raw.subject!.refno }}
        </option>
      </select>
      <fieldset v-if="equipment">
        <legend>定位基准</legend>
        <label>设计坐标（米）<span><input v-model="point" placeholder="X, Y, Z" />
          <button type="button" @click="pick('基准点')">拾取点</button></span></label>
        <label>定位墙（最多两面）<span><input v-model="walls" placeholder="编号用逗号分隔" />
          <button type="button" @click="pick('定位墙')">选墙</button></span></label>
        <label>参考楼板<span><input v-model="floor" placeholder="对象编号" />
          <button type="button" @click="pick('参考楼板')">选板</button></span></label>
        <p v-if="picking" role="status">请在模型中拾取{{ picking }}，按 Esc 取消。</p>
        <p v-else>留空使用自动定位。只选择一面墙时仅生成该方向尺寸。</p>
      </fieldset>
      <fieldset>
        <legend>专业参数</legend>
        <label>{{ equipment || civil ? '尺寸字高（mm）' : '字高比例' }}
          <input v-model="size" type="text" inputmode="decimal" placeholder="专业默认值" /></label>
        <label v-if="civil">楼板视向<select v-model="look">
          <option value="">默认</option><option v-for="dir in ['N','E','S','W']" :key="dir">{{ dir }}</option>
        </select></label>
        <template v-if="kind === 'civil'">
          <label>追加孔心坐标<select v-model="opening"><option value="">默认</option><option value="true">是</option><option value="false">否</option></select></label>
          <label>墙名附厚度<select v-model="thick"><option value="">默认</option><option value="true">是</option><option value="false">否</option></select></label>
        </template>
        <template v-if="!equipment">
          <label>自动缩字<select v-model="auto"><option value="">默认</option><option value="true">是</option><option value="false">否</option></select></label>
          <label>短尺寸分层<select v-model="split"><option value="">默认</option><option value="true">是</option><option value="false">否</option></select></label>
        </template>
      </fieldset>
      <fieldset v-if="labels.length">
        <legend>标签与说明</legend>
        <select v-model="selected" aria-label="调整标签">
          <option v-for="label in labels" :key="label.id" :value="label.id">{{ label.text }}</option>
        </select>
        <div class="offset">
          <label>横移 mm<input v-model.number="dx" type="number" step="any" /></label>
          <label>纵移 mm<input v-model.number="dy" type="number" step="any" /></label>
          <label v-if="!isPipe">字高 mm<input v-model="height" type="text" inputmode="decimal" placeholder="默认" /></label>
        </div>
        <p v-if="isPipe">管道标签字号随专业字高比例调整。</p>
        <label>补充说明<input v-model="note" maxlength="300" placeholder="保留自动读数" /></label>
      </fieldset>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-if="!entry.key">当前缺少用户、项目或版本信息，仅可预览和导出。</p>
      <div class="actions">
        <button type="submit" class="primary" :disabled="entry.busy">应用预览</button>
        <button type="button" :disabled="!canSave" @click="session.save(entry)">保存个人调整</button>
        <button type="button" :disabled="entry.busy || !entry.undo.length"
          @click="session.change(entry, entry.undo[entry.undo.length - 1]!, 'undo')">
          撤销
        </button>
        <button type="button" :disabled="entry.busy || !entry.redo.length"
          @click="session.change(entry, entry.redo[entry.redo.length - 1]!, 'redo')">
          重做
        </button>
        <button type="button" :disabled="entry.busy" @click="session.change(entry, {}, 'reset')">恢复自动</button>
        <button type="button" :disabled="entry.busy" @click="downloadPng">导出 PNG</button>
      </div>
    </form>
  </section>
</template>

<style scoped>
.personal { margin:8px; padding:9px; border:1px solid #b7c8d9; border-radius:6px; background:white; font-size:12px; color:#1e344b; }
.toggle,.actions,label span,.offset { display:flex; align-items:center; gap:5px; }
.toggle { width:100%; justify-content:space-between; font-weight:600; }
.toggle span:last-child,p { font-size:11px; color:#536780; font-weight:400; }
form { margin-top:9px; }
.personal form { display:flex; flex-direction:column; }
fieldset { margin:6px 0; border:0; border-top:1px solid #dbe3ed; min-width:0; padding:3px 0; }
legend { font-weight:600; padding-right:6px; }
label { display:block; margin:4px 0; min-width:0; }
input,select { display:block; min-width:0; width:100%; border:1px solid #ccd6e0; padding:5px; border-radius:4px; background:white; }
.actions { flex-wrap:wrap; }
button:not(.toggle) { white-space:nowrap; padding:5px 8px; border:1px solid #b7c8d9; border-radius:4px; }
button.primary { background:#075985; color:white; }
button:disabled { opacity:.5; }
p { margin:5px 0; line-height:1.5; overflow-wrap:anywhere; }
[role="alert"] { color:#9f3412; }
</style>
