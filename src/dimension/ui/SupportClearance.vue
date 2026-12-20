<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';

import { parseSpanTable, spanLimit } from '../adapters/spanRules';
import { clearanceLabel, manualGap, supportDimension, type SupportReading } from '../adapters/supportClearance';
import { pickPlane } from '../adapters/supportPlane';
import { matchesModelSessions } from '../adapters/verifiedDependencies';

import type { inspectSupportFaces, inspectSupports } from '../adapters/supportInspection';

import ClearanceRuleActions from '@/components/rule-check/ClearanceRuleActions.vue';
import { useMbdDiagnosticsStore } from '@/composables/useMbdDiagnosticsStore';
import { showModelByRefnosWithAck, useViewerContext } from '@/composables/useViewerContext';
import { toRefnoKey } from '@/utils/refnoKey';

const props = defineProps<{ branch: string }>();
const { viewerRef, dimensionSystem, modelUnitCompareActive } = useViewerContext();
const { snapshot } = useMbdDiagnosticsStore();
const source = computed(() => snapshot.value.sources.find(s => !s.loadError && !s.deleted && !s.deduplicatedInto
  && toRefnoKey(s.subject?.refno ?? s.refno) === props.branch));
const data = shallowRef<Awaited<ReturnType<typeof inspectSupports>>>();
const faces = shallowRef<Awaited<ReturnType<typeof inspectSupportFaces>>>();
const busy = shallowRef<AbortController>();
const notice = ref('');
const selected = ref('');
const active = shallowRef<SupportReading>();
const limit = ref('');
const showing = ref(false);
const partNames: Record<string, string> = {
  SCTN: '型钢', GENSEC: '组合型钢', PANE: '钢板', HELE: '吊架零件', PCLA: '管夹', PFIT: '板件附件',
};
const selectedPart = ref('');
const leaves = shallowRef<{ key: string; noun: string }[]>([]);
const elevation = ref('');
const layer = ref('0');
const layerMm=computed(()=>parseMm(layer.value));
const adjusted=computed<SupportReading[]>(()=>{
  const t=layerMm.value, tube=current.value?.station.tube;
  if(t===undefined || t<=0 || t>1000 || !tube || !faces.value)return [];
  const dx=tube.end.x-tube.start.x,dy=tube.end.y-tube.start.y;
  const cos=Math.hypot(dx,dy)/tube.length_mm;
  return faces.value.rows.flatMap(r=>{
    if(r.method!=='mesh'||r.kind.includes('最近点'))return [];
    const vertical=r.kind.includes('管底')||r.kind.includes('管顶');
    if(vertical && !(cos>0.01))return [];
    const delta=t/(vertical?cos:1);
    if(Math.abs(r.value)<1e-8)return [{...r,id:r.id+':layer',method:'trial' as const,kind:'含保温 · '+r.kind,value:r.value-delta}];
    const from=r.from.map((x,i)=>x+(r.to[i]!-x)*delta/r.value) as [number,number,number];
    return [{...r,from,id:r.id+':layer',method:'trial' as const,kind:'含保温 · '+r.kind,value:r.value-delta}];
  });
});
const spanTableText = ref('');
const spanConditions = ref({material:'', medium:'', condition:''});
const spanTable = computed(() => {
  try {
    return {rows:parseSpanTable(spanTableText.value), error:''};
  } catch(e) {
    return {rows:[], error:e instanceof Error ? e.message : '跨度表无法读取'};
  }
});
const spanStations=computed(()=>(data.value?.points??[]).map(({station})=>{
  const d=station.tube?.diameter_evidence;
  return {segment:station.segment,od:d?.source === 'catalogue' && d.catalogue_od_mm === station.tube?.outside_diameter_mm ? (d.catalogue_od_mm ?? undefined) : undefined};
}));
const spanLimits = computed(() => (data.value?.spans ?? []).map(span => {
  const ods = spanStations.value.filter(p => p.segment === span.segment).map(p => p.od);
  const rule = spanLimit(spanTable.value.rows, spanConditions.value, ods);
  const diff = rule ? rule.maxSpan - span.distanceMm : undefined;
  const summary = rule && diff !== undefined
    ? '版本 ' + rule.revision + ' · 允许 ' + rule.maxSpan + ' mm · ' + (diff < 0 ? '超出 ' : '剩余 ') + Math.abs(diff).toFixed(2) + ' mm'
    : '外径、工况或规则未唯一匹配，待核对。';
  return {id:span.id, segment:span.segment, distanceMm:span.distanceMm, summary, risk:diff !== undefined && diff < 0};
}));
const current = computed(() => data.value?.points.find(p => p.station.attachment === selected.value));

function parseMm(text: string) {
  const value = text.trim();
  if (!/^-?\d+(?:\.\d{1,3})?$/.test(value)) return;
  const parsed = Number(value);
  if (Number.isFinite(parsed) && Math.abs(parsed) <= 1e9) return parsed;
}
const maximum = computed(() => {
  const value = parseMm(limit.value);
  return value !== undefined && value > 0 ? value : undefined;
});
const manual = computed(() => {
  const z = parseMm(elevation.value);
  return current.value && z !== undefined ? manualGap(current.value.station, z) : undefined;
});
const picked=shallowRef<SupportReading>();
const stop=shallowRef<()=>void>();
function endPick(){
  stop.value?.();
  stop.value=undefined;
}
function startPick(){
  if(stop.value){endPick();notice.value='';return;}
  if(!viewerRef.value||!current.value||!faces.value?.parts?.length)return;
  notice.value='仅拾取当前核对的支架零件，请点击吊点正下方的水平面，Esc 取消。';
  stop.value=pickPlane(viewerRef.value,current.value.station,faces.value.parts,row=>{
    stop.value=undefined;
    if(!row){notice.value='已取消或未核实吊点下方的有限水平面。';return;}
    picked.value=row;
    notice.value='点选面标高 '+row.to[2].toFixed(2)+' mm，支承关系需确认。';
    show(row,false);
  });
}
const readings = computed(() => [
  ...(picked.value ? [picked.value] : []),
  ...adjusted.value, ...(manual.value ? [manual.value] : []), ...(faces.value?.rows ?? []), ...(current.value?.axial ?? []),
]);

function erase(system = dimensionSystem.value) {
  if (system && active.value) {
    if (system.viewport.getSelection() === active.value.id) system.viewport.setSelection(null);
    system.replaceExternalSource('support-clearance', []);
  }
  active.value = undefined;
}

function clearReadings(system = dimensionSystem.value) {
  endPick();picked.value=undefined;
  busy.value?.abort();
  busy.value = undefined;
  erase(system);
  faces.value = undefined;
  showing.value = false;
  elevation.value = '';
  layer.value='0';
  notice.value = '';
}
function leaveStation(system = dimensionSystem.value) {
  clearReadings(system);
  selectedPart.value = '';
  leaves.value = [];
}
function reset(system = dimensionSystem.value) {
  leaveStation(system);
  data.value = undefined;
  selected.value = '';
  limit.value = '';
  spanTableText.value='';
  spanConditions.value={material:'',medium:'',condition:''};
}
watch([source, dimensionSystem, () => props.branch, () => modelUnitCompareActive?.value, () => snapshot.value.modelSessionsByDbnum],
  (_, [, previous]) => reset(previous), { flush: 'sync' });
if(viewerRef)watch(viewerRef,()=>{endPick();picked.value=undefined;erase();},{flush:'sync'});
onBeforeUnmount(() => reset());
watch([elevation,layer], () => { if (active.value?.method === 'trial') erase(); }, { flush: 'sync' });

function show(row: SupportReading, focus = true) {
  const system = dimensionSystem.value;
  if (!system) return;
  erase();
  const record = supportDimension(row);
  system.replaceExternalSource('support-clearance', [{ ...record, modelRefs: [props.branch, ...(record.modelRefs ?? [])] }]);
  active.value = row;
  if (!focus) return;
  system.viewport.setSelection(row.id);
  if (!system.focusExternalDimension(row.id)) notice.value = '当前视口无法定位，请调整视角。';
}

async function displayStructure() {
  const group = faces.value;
  if (!group || showing.value) return;
  showing.value = true;
  notice.value = '';
  const refno = selectedPart.value || group.structure;
  try {
    const result = await showModelByRefnosWithAck({
      refnos: [refno], flyTo: false, highlight: false, shouldApply: () => faces.value === group,
    });
    if (faces.value === group && !result.ok.includes(refno)) notice.value = '支架模型未加载，请检查网格。';
  } catch {
    if (faces.value === group) notice.value = '支架模型加载失败，请重试。';
  } finally {
    if (faces.value === group) showing.value = false;
  }
}

async function inspect() {
  const check = source.value;
  if (!check?.sourceVersion || !dimensionSystem.value || modelUnitCompareActive?.value) return;
  const version = check.sourceVersion;
  const station = current.value?.station;
  clearReadings();
  if (!check.designMillimetres || !matchesModelSessions(version,snapshot.value.modelSessionsByDbnum)) {
    notice.value = '支管坐标系或模型版本未核实，请刷新标注。';
    return;
  }
  const job = new AbortController();
  busy.value = job;
  try {
    const { inspectSupportFaces, inspectSupports } = await import('../adapters/supportInspection');
    if (job.signal.aborted) return;
    if (station) {
      const result = await inspectSupportFaces(props.branch, version, station, job.signal, selectedPart.value, snapshot.value.modelSessionsByDbnum);
      if (job.signal.aborted) return;
      faces.value = result;
      leaves.value = result.leaves;
      const first = result.rows[0];
      if (first) show(first, false);
      else notice.value = '没有可核实的支架测点，可输入支承面标高试算。';
    } else {
      const result = await inspectSupports(props.branch, version, check.isolines, job.signal);
      if (job.signal.aborted) return;
      data.value = result;
      selected.value = result.points[0]?.station.attachment ?? '';
      if (!selected.value) notice.value = '没有可核实双向归属与轴线的支吊点。';
    }
  } catch (e) {
    if (!job.signal.aborted) notice.value = e instanceof Error ? e.message : '支架数据读取失败，请重试。';
  } finally {
    if (busy.value === job) busy.value = undefined;
  }
}
</script>

<template>
  <section v-if="source?.sourceVersion && !modelUnitCompareActive" class="support" data-testid="support-clearance">
    <button type="button" :aria-expanded="!!data" @click="data || busy ? reset() : inspect()">
      {{ data ? '收起支架净距' : busy ? '取消核对支架' : '支架净距' }}
    </button>
    <button v-if="busy && data" type="button" @click="clearReadings()">取消读取网格</button>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="data?.skipped">有 {{ data.skipped }} 个直段归属或坐标未核实，已跳过。</p>
    <template v-if="data && current">
      <details v-if="data.spans.length" class="span-table">
        <summary>项目跨度表试算</summary>
        <p>每行依次粘贴版本、材质、介质、工况、最小外径、最大外径和允许跨度。使用逗号或制表符，尺寸为 mm，范围含两端。</p>
        <textarea v-model="spanTableText" rows="3" aria-label="项目允许跨度表" />
        <label>材质 <input v-model="spanConditions.material" /></label>
        <label>介质 <input v-model="spanConditions.medium" /></label>
        <label>工况 <input v-model="spanConditions.condition" /></label>
        <p v-if="spanTable.error" role="alert">{{ spanTable.error }}</p>
        <template v-else-if="spanTable.rows.length">
          <p v-for="r in spanLimits" :key="r.id">
            直段 {{ r.segment }} · {{ r.distanceMm.toFixed(2) }} mm
            <strong :class="r.risk ? 'risk' : ''">{{ r.summary }}</strong>
          </p>
        </template>
        <small>按同一直段已核实吊点的目录外径取最小适用跨度，只用于本次试算。</small>
      </details>
      <label v-if="data.spans.length">间距上限试算（mm）
        <input v-model="limit" placeholder="按项目规定填写" inputmode="decimal" data-testid="support-limit" />
      </label>
      <p v-if="limit.trim() && maximum === undefined" role="alert">请输入正数，最多三位小数。</p>
      <p v-for="span in data.spans" :key="span.id">
        直段 {{ span.segment }} · 支吊点中心距 {{ span.distanceMm.toFixed(2) }} mm
        <small>{{ span.start?.hanger }} ↔ {{ span.end?.hanger }}</small>
        <ClearanceRuleActions v-if="span.start?.hanger && span.end?.hanger"
          :source="span.start.hanger" :target="span.end.hanger" :measured-mm="span.distanceMm"
          :point-mm="span.start.point" :rule-ids="['hvac-006']" basis="nominal" label="支吊点中心距" />
        <span v-if="maximum !== undefined" :class="span.distanceMm > maximum ? 'risk' : ''">
          {{ span.distanceMm > maximum ? '试算超限' : '试算未超限' }}
        </span>
      </p>
      <label>直段与吊架
        <select v-model="selected" data-testid="support-station" @change="leaveStation()">
          <option v-for="{ station } in data.points" :key="station.attachment" :value="station.attachment">
            直段 {{ station.segment }} · {{ station.hanger }}
          </option>
        </select>
      </label>
      <p>支吊点 {{ current.station.attachment }} · 沿管轴量至同段接口或显式焊口。</p>
      <p v-if="current.station.tube">直段 {{ current.station.tube.refno }} · 设计坐标，单位 mm。</p>
      <template v-if="current.station.tube">
        <label v-if="leaves.length">零件复核（横梁、托臂等）
          <select v-model="selectedPart" data-testid="support-part" @change="clearReadings()">
            <option value="">整架 · 全部零件</option>
            <option v-for="leaf in leaves" :key="leaf.key" :value="leaf.key">{{ partNames[leaf.noun] ?? leaf.noun }} · {{ leaf.key }}</option>
          </select>
        </label>
        <button type="button" :disabled="!!busy" data-testid="support-mesh" @click="inspect()">
          {{ busy ? '核对管壁与支架…' : selectedPart ? '复核指定零件' : '测量支架实体' }}
        </button>
        <button v-if="faces" type="button" :disabled="showing" data-testid="support-show" @click="displayStructure()">
          {{ showing ? '加载中…' : selectedPart ? '显示指定零件' : '显示支架模型' }}
        </button>
        <p v-if="faces">支架 {{ faces.structure }} · 上下及侧向按吊点位置测量，最近点按整段管身测量。未计保温，承重关系需复核。接触范围为 ±0.5 mm。</p>
        <label v-if="faces">管身外加保温试算（径向 mm）
          <input v-model="layer" inputmode="decimal" data-testid="support-layer" />
          <small>仅适用于未建保温的直管，按吊点截面外扩，不能代替承重核验。</small>
        </label>
        <p v-if="faces && (layerMm===undefined || layerMm<0 || layerMm>1000)" role="alert">保温厚度应在 0 至 1000 mm 内。</p>
        <p v-if="faces?.capped">网格对数过多，未核实整段最近点。请指定零件复核。</p>
        <p v-if="faces?.skipped">有 {{ faces.skipped }} 项测点或版本未核实，已跳过。</p>
        <button v-if="faces?.parts?.length" type="button" :disabled="!!busy" @click="startPick">
          {{ stop?'取消点选':'点选支承面' }}
        </button>
        <label>支承面设计标高试算（mm）
          <input v-model="elevation" :disabled="!!busy" inputmode="decimal" placeholder="输入标高 Z" data-testid="support-level" />
        </label>
        <p v-if="elevation.trim() && !manual" role="alert">请核实标高及目录外径。竖管和超出直段的点不试算。</p>
        <button v-for="row in readings" :key="row.id" class="reading" type="button" :aria-pressed="active?.id === row.id"
          :data-support-reading="row.id" :disabled="!!busy" @click="show(row)">
          <span :class="row.value < -0.5 ? 'risk' : ''">{{ clearanceLabel(row) }}</span>
          <small>{{ row.id.includes(':picked:') ? '点选水平面 · 试算' : row.id.endsWith(':layer') ? '外加保温试算，支承面待核实' : row.method === 'trial' ? '目录外径推算，支承面待核实' : row.method === 'mesh' ? '零件' : '管件' }} {{ row.target }}</small>
        </button>
      </template>
      <p v-else>未找到唯一包含吊点的直管管身，仅显示已核实的吊点间距。</p>
    </template>
    <ClearanceRuleActions v-if="active && active.method === 'mesh'" :source="branch" :target="active.target"
      :point-mm="active.to" :measured-mm="active.value" :label="active.kind" basis="mesh" />
  </section>
</template>

<style scoped>
.support { margin-top: 4px; color: #475569; font-size: 12px; font-variant-numeric: tabular-nums; }
button, input, select { border: 1px solid #cbd5e1; border-radius: 4px; background: white; padding: 4px; color: #125582; }
button:hover, button:focus-visible, button[aria-pressed="true"] { background: #e0f2fe; }
input, select, label, .reading { display: block; width: 100%; margin-top: 4px; text-align: left; }
small { display: block; overflow-wrap: anywhere; }
p { margin: 4px 0; }
.risk, [role="alert"] { color: #9a3412; }
.span-table textarea { display:block; width:100%; border:1px solid #bacfdb; border-radius:4px; padding:5px; }
.span-table strong { display:block; }
</style>
