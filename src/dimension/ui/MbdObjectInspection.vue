<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';

import { formatMeasurementPoint } from '../adapters/mbdInspection';

import { filterRows, inspectionRows, segmentsOf, relatedReadings } from './inspectionRows';
import { mbdAnnotationTypeLabel } from './mbdAnnotationTypes';

import type { InspectionRow } from './inspectionRows';
import type { ExternalDimensionRecord } from '../adapters/normalizeExternalDimensions';
import type { MbdDiagnosticsSourceSnapshot } from '@/composables/useMbdDiagnosticsStore';

import { useViewerContext } from '@/composables/useViewerContext';

const props = defineProps<{
  records: readonly ExternalDimensionRecord[];
  layouts?: readonly import('../kernel/types').LayoutResult[];
  hiddenIds: readonly string[];
  locationBlocks?: ReadonlyMap<string, string>;
  selectedId: string | null;
  parentHidden?: ReadonlySet<string>;
  sources: readonly MbdDiagnosticsSourceSnapshot[];
}>();
const emit = defineEmits<{
  locate: [record: ExternalDimensionRecord];
}>();
const viewer = useViewerContext();
const open = ref(false);
const requested = ref('');
const boundSubject = defineModel<string>('subjectId');
const group = ref('');
const search = ref('');
const side = ref('');
const status = ref('');
const isolated = ref(false);
const restore = shallowRef<(() => boolean) | null>(null);
const system = computed(() => viewer.dimensionSystem.value);
function release() {
  if (!isolated.value) return;
  isolated.value = false;
  system.value?.externalRegistry.isolateInspection?.(null);
}
function onlyChain() {
  if (isolated.value) { release(); return; }
  const row = selected.value;
  if (!row) return;
  const groupIds = (segments.value.length ? segments.value : [row]).map(r => r.record.id);
  const ids = new Set(groupIds);
  const info = row.record.mbdInspection;
  if (info?.roomPoint || info?.coordinateGroup) {
    for (const r of props.records) {
      if (r.source === 'mbd' && r.mbdSubjectRefno === row.subject &&
        ((info.roomPoint && info.roomPoint === r.mbdInspection?.roomPoint) ||
         (info.coordinateGroup && info.coordinateGroup === r.mbdInspection?.coordinateGroup))) ids.add(r.id);
    }
  }
  for (const r of props.records) {
    if (r.mbdSubjectRefno !== subject.value || r.source !== 'mbd') continue;
    if (r.mbdFunction !== '调整焊附加长度' || !r.id.endsWith(':plus')) continue;
    const parent = r.id.slice(0, -5);
    if (ids.has(parent)) ids.add(r.id);
    if (ids.has(r.id) && props.records.some(item => item.id === parent && item.mbdSubjectRefno === subject.value)) ids.add(parent);
  }
  isolated.value = system.value?.externalRegistry.isolateInspection?.([...ids]) ?? false;
  status.value = isolated.value ? '' : '当前链没有可见的标注。';
}
onBeforeUnmount(release);
watch(open, expanded => {
  if (!expanded) {
    release();
    system.value?.viewport.setHover?.(null);
  }
});
watch(system, (_, old) => {
  if (isolated.value) old?.externalRegistry.isolateInspection?.(null);
  isolated.value = false;
  restore.value = null;
});
watch(() => props.records, () => {
  if (isolated.value && !system.value?.externalRegistry.isInspecting?.()) isolated.value = false;
});
const limit = ref(40);
const rows = computed(() => inspectionRows(props.records));
const subjects = computed(() => {
  const choices = new Map<string, string>();
  for (const r of rows.value) choices.set(r.subject, r.type);
  return choices;
});
const subject = computed(() => subjects.value.has(requested.value)
  ? requested.value : rows.value[0]?.subject ?? '');
const current = computed(() => rows.value.filter(r => r.subject === subject.value));
const sides = computed(() => [...new Set(current.value.flatMap(row => row.face ? [row.face] : []))].sort());
const folded = computed(() => new Set(props.layouts?.filter(row => row.derived.lodHidden).map(row => row.dimensionId)));
const title = computed(() => mbdAnnotationTypeLabel(subjects.value.get(subject.value)));
const groups = computed(() => {
  const counts = new Map<string, number>();
  for (const r of current.value) counts.set(r.name, (counts.get(r.name) ?? 0) + 1);
  const first = ['一级尺寸', '二级尺寸', '定位尺寸', '螺栓孔角度', '型钢斜角'];
  const rank = (name: string) => first.includes(name) ? first.indexOf(name) : first.length;
  return [...counts].sort(([a], [b]) => rank(a) - rank(b));
});
const filtered = computed(() => filterRows(current.value, subject.value, group.value, search.value, side.value));
const hidden = computed(() => new Set(props.hiddenIds));
const selected = computed(() => filtered.value.find(r => r.record.id === props.selectedId));
const related = computed(() => selected.value ? relatedReadings(current.value, selected.value) : []);
const segments = computed(() => segmentsOf(current.value, selected.value));
const companion = computed(() => {
  const id = selected.value?.record.id;
  if (!id) return '';
  const extra = current.value.find(r => r.name === '调整焊附加长度' && r.record.id === id + ':plus');
  return extra && !hidden.value.has(extra.record.id) ? extra.value.trim() : '';
});
const canFace = computed(() => {
  const info = selected.value?.record.mbdInspection;
  return info?.plane || info?.kind === 'angle_dim';
});
const toggled = computed(() => {
  const selectedIds = new Set(current.value.filter(row => row.name === group.value).map(row => row.record.id));
  return props.records.filter(r => r.source === 'mbd' && r.mbdSubjectRefno === subject.value
    && (!group.value || r.mbdFunction === group.value || selectedIds.has(r.id)));
});
const allHidden = computed(() => toggled.value.length > 0 && toggled.value.every(r => hidden.value.has(r.id)));
const disabledByParent = computed(() => !!group.value && toggled.value.length > 0 &&
  toggled.value.every(r => props.parentHidden?.has(r.id)));
const warnings = computed(() => {
  const src = props.sources.find(s => !s.deduplicatedInto && s.subject?.refno === subject.value);
  const rules = new Set(src?.issues.map(i => i.rule_id));
  const out: string[] = [];
  const available = current.value.filter(row => !hidden.value.has(row.record.id) && !props.locationBlocks?.has(row.record.id));
  if (!isolated.value && available.length && available.every(row => folded.value.has(row.record.id))) {
    out.push('当前视距已收纳全部读数。请在下方选择读数定位，或关闭分级显示。');
  }
  if (rules.has('support.mount_reference_missing')) out.push('部分安装板缺少基准点或方向，未生成对应位号和坐标。请查看构件诊断。');
  if (rules.has('civil.member_off_face')) out.push('部分构件未落在有效墙板面上，详见主体诊断。');
  if (rules.has('support.bolt_angle_centre_missing')) out.push('孔组缺少可靠圆心，未绘制相应孔角。');
  if (rules.has('support.part_geometry_missing')) out.push('部分构件几何缺失，请核对截面或目录件。');
  if (rules.has('adapter.support_pipe_atta_by_href')) out.push('部分管中心取自吊挂件关联的附件。');
  if (current.value[0]?.type.endsWith('_supp') && !current.value.some(r => r.record.mbdInspection?.kind === 'linear_dim')) {
    out.push('当前结果没有线性尺寸，请检查筛选和支架诊断。');
  }
  return out;
});
watch(boundSubject, next => {
  if (next && subjects.value.has(next)) requested.value = next;
});
watch(subject, value => {
  release();
  side.value = ''; limit.value = 40; group.value = ''; search.value = ''; status.value = ''; restore.value = null;
  if (value) boundSubject.value = value;
});
watch(sides, choices => { if (!choices.includes(side.value)) side.value = ''; });
watch([group, search, side], () => { limit.value = 40; release(); });
watch(() => props.selectedId, id => {
  const row = rows.value.find(r => r.record.id === id);
  if (isolated.value && (!row || !system.value?.externalRegistry.visibleRecord(row.record.id))) release();
  if (!row) return;
  requested.value = row.subject;
  if (side.value && row.face !== side.value) side.value = '';
  if (group.value && row.name !== group.value) group.value = '';
  if (!filterRows([row], row.subject, '', search.value).length) search.value = '';
});
watch(selected, (next, old) => {
  if (next?.record !== old?.record) restore.value = null;
});
watch(groups, next => {
  if (group.value && !next.some(([name]) => name === group.value)) group.value = '';
});
function toggle() {
  release();
  viewer.dimensionSystem.value?.externalRegistry.setHiddenMany(toggled.value.map(r => r.id), !allHidden.value);
}
function locate(row: InspectionRow) {
  if (props.locationBlocks?.has(row.record.id)) return;
  if (row.name === '调整焊附加长度' && row.record.id.endsWith(':plus')) {
    const parent = current.value.find(r => r.record.id === row.record.id.slice(0, -5));
    if (parent && !hidden.value.has(parent.record.id)) {
      group.value = ''; search.value = ''; row = parent;
    }
  }
  if (isolated.value && !system.value?.externalRegistry.visibleRecord(row.record.id)) release();
  restore.value = null;
  emit('locate', row.record);
}
function face() {
  const row = selected.value;
  if (!row) return;
  status.value = '';
  if (restore.value) {
    if (!restore.value()) status.value = '原视角已失效，请重新定位。';
    restore.value = null;
  } else {
    restore.value = viewer.dimensionSystem.value?.focusAnnotationPlane?.(row.record.id) ?? null;
    if (!restore.value) status.value = '无法确定当前尺寸的标注平面。';
  }
}
const fitBlocked = computed(() => current.value.length > 0 && current.value.every(row =>
  !!props.locationBlocks?.has(row.record.id) || hidden.value.has(row.record.id)));

function fit() {
  if (!viewer.dimensionSystem.value?.focusMbdSubject?.(subject.value)) {
    status.value = '当前对象没有可定位的可见标注。';
    return;
  }
  release();
  system.value?.viewport.setSelection(null);
  restore.value = null;
  status.value = '';
}
</script>

<template>
  <section v-if="subject" aria-label="对象尺寸核对" class="inspection" data-testid="mbd-inspection">
    <button type="button" class="heading" :aria-expanded="open" @click="open = !open">
      <strong>尺寸核对</strong><span>{{ title }} · {{ current.length }} 条 {{ open ? '▴' : '▾' }}</span>
    </button>
    <template v-if="open">
      <div class="controls">
        <select :value="subject" aria-label="核对对象" @change="requested = ($event.target as HTMLSelectElement).value">
          <option v-for="[id, type] in subjects" :key="id" :value="id">{{ mbdAnnotationTypeLabel(type) }} · {{ id }}</option>
        </select>
        <button type="button" :disabled="fitBlocked" @click="fit">定位整套</button>
      </div>
      <p v-for="message in warnings" :key="message" class="warning">{{ message }}</p>
      <div class="categories" aria-label="功能分类">
        <button type="button" :aria-pressed="!group" @click="group = ''">全部 {{ current.length }}</button>
        <button v-for="[name, count] in groups" :key="name" type="button" :aria-pressed="group === name"
          :data-inspect-group="name" @click="group = name">
          {{ name }} {{ count }}
        </button>
      </div>
      <select v-if="sides.length" v-model="side" aria-label="构件所在面" class="faces">
        <option value="">全部构件面</option>
        <option v-for="key in sides" :key="key" :value="key">{{ key }} 面</option>
      </select>
      <input v-model="search" type="search" aria-label="查找构件或读数" placeholder="构件编号、读数或文字" />
      <div class="controls">
        <span>匹配 {{ filtered.length }} 条</span>
        <button type="button" :disabled="!toggled.length || disabledByParent" data-testid="mbd-inspect-visibility" @click="toggle">
          {{ allHidden ? '显示' : '隐藏' }}本对象{{ group || '全部标注' }}
        </button>
      </div>
      <p v-if="disabledByParent" class="warning">请先显示所属主尺寸。</p>
      <button v-if="isolated" type="button" class="back" data-testid="mbd-release-inspection" @click="release">退出单独查看</button>
      <div v-if="selected" class="detail" data-testid="mbd-measurement-detail">
        <div class="controls">
          <strong>{{ selected.face ? selected.face + ' 面 ' : '' }}{{ selected.axis || selected.name }} · {{ selected.value }} {{ companion }}</strong>
          <button v-if="canFace" type="button" :disabled="(hidden.has(selected.record.id) || locationBlocks?.has(selected.record.id)) && !restore"
            @click="face">
            {{ restore ? '返回原视角' : '正视平面' }}
          </button>
        </div>
        <div class="controls">
          <span v-if="selected.component">关联构件 {{ selected.component }}</span>
          <button v-if="!isolated" type="button" data-testid="mbd-only-chain"
            :title="locationBlocks?.get(selected.record.id)" :disabled="hidden.has(selected.record.id) || locationBlocks?.has(selected.record.id)" @click="onlyChain">
            {{ segments.length > 1 ? '只看本链' : selected.record.mbdInspection?.roomPoint ? '只看本房间' : selected.record.mbdInspection?.coordinateGroup ? '只看安装信息' : '只看此项' }}
          </button>
        </div>
        <div v-if="related.length" class="related" data-testid="mbd-related">
          <button v-for="row in related" :key="row.record.id" type="button" :title="locationBlocks?.get(row.record.id)" :disabled="hidden.has(row.record.id) || locationBlocks?.has(row.record.id)"
            @click="locate(row)">
            {{ row.axis || row.name }} · {{ row.value }}
          </button>
        </div>
        <template v-if="selected.record.mbdInspection?.points">
          <p>设计测点 X / Y / Z（mm）</p>
          <div v-for="(point, i) in selected.record.mbdInspection.points" :key="i" class="point">
            {{ i === 0 ? 'A' : 'B' }} {{ formatMeasurementPoint(point) }}
          </div>
        </template>
        <div v-if="segments.length > 1" class="segments">
          <span>同链 {{ segments.length }} 段</span>
          <button v-for="(part, i) in segments" :key="part.record.id" type="button" :aria-label="'定位第' + (i + 1) + '段'"
            :title="locationBlocks?.get(part.record.id)" :disabled="hidden.has(part.record.id) || locationBlocks?.has(part.record.id)" :aria-pressed="part.record.id === selected.record.id"
            @click="locate(part)">
            {{ part.value }}
          </button>
        </div>
      </div>
      <p v-if="status" role="status">{{ status }}</p>
      <div class="rows" aria-label="对象读数">
        <button v-for="row in filtered.slice(0,limit)" :key="row.record.id" type="button" class="row"
          :data-inspect-id="row.record.id" :title="locationBlocks?.get(row.record.id)" :disabled="hidden.has(row.record.id) || locationBlocks?.has(row.record.id)"
          :aria-current="row.record.id === selectedId ? 'true' : undefined"
          @mouseenter="!locationBlocks?.has(row.record.id) && viewer.dimensionSystem.value?.viewport.setHover?.(row.record.id)"
          @mouseleave="viewer.dimensionSystem.value?.viewport.setHover?.(null)"
          @click="locate(row)">
          <span>{{ row.face ? row.face + ' 面 · ' : '' }}{{ row.axis || row.name }}
            <small>{{ row.room || row.component || row.subject }}{{ folded.has(row.record.id) && !hidden.has(row.record.id) ? ' · 已收纳' : '' }}</small>
          </span>
          <strong>{{ hidden.has(row.record.id) ? '已隐藏' : row.value }}</strong>
        </button>
        <button v-if="filtered.length > limit" type="button" @click="limit += 40">再显示 40 条</button>
        <p v-if="!filtered.length">没有匹配的读数。</p>
      </div>
    </template>
  </section>
</template>

<style scoped>
.inspection { flex:none; margin:8px; padding:9px; border:1px solid #b7c8d9; border-radius:6px; color:#183752; background:#fff; font-size:12px; }
button, input, select { background:white; color:inherit; border:1px solid #ccd6e0; padding:5px; border-radius:4px; min-width:0; }
button { cursor:pointer; }
button:hover:not(:disabled) { border-color:#1285a0; }
button:disabled { opacity:.55; cursor:default; }
.heading,.controls,.row { display:flex; align-items:center; justify-content:space-between; gap:5px; }
.heading,.row { width:100%; border:0; text-align:left; padding:3px 0; }
.heading span,small { display:block; font-size:11px; color:#4b6278; }
.controls,.categories,.detail,.segments,.rows,.warning,input { margin-top:7px; }
.controls select { flex:1; }
.controls button { flex:none; }
.categories,.segments { display:flex; gap:4px; flex-wrap:wrap; align-items:center; }
.back { width:100%; margin-top:6px; color:#075985; background:#e0f2fe; }
button[aria-pressed=true],.row[aria-current] { background:#e0f2fe; color:#075985; border-color:#0284c7; }
input { width:100%; }
.faces { width:100%; margin-top:7px; }
.related { display:flex; flex-wrap:wrap; gap:4px; margin-top:6px; }
.related button,.detail strong,.row strong { white-space:pre-line; }
.rows { max-height:210px; overflow:auto; }
.row { min-height:36px; border-bottom:1px solid #e4ebf2; padding:4px; }
.row strong,.detail { overflow-wrap:anywhere; font-variant-numeric:tabular-nums; }
.detail { padding:6px; background:#f0f7fb; border-radius:4px; }
.point { font-size:11px; font-family:monospace; }
.warning { color:#92400e; }
</style>
