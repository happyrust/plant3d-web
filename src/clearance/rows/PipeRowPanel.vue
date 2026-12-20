<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, shallowRef, watch } from 'vue';

import { ChevronDown, ChevronUp, X } from 'lucide-vue-next';
import { Box3, Vector3 } from 'three';

import { buildPipeRowGroupRecords, pipeRowValueText } from '../adapters/pipeRowRecords';
import { measurementSceneRevision } from '../stores/measurementSceneState';
import { useClearanceStore } from '../stores/useClearanceStore';

import { previewRows, shown, type Metric, type ResultRow, type RowPreview } from './preview';
import { inspectionRunner } from './runInspection';
import { selectedScope, tubeScope } from './scope';

import type { Scope } from './inspection';
import type { PipeRowMember } from '../domain/pipeRowGeometry';
import type { DTXLayer } from '@/utils/three/dtx/DTXLayer';

import { genModelV1SpatialCenterline } from '@/api/genModelV1Api';
import DimensionVisibility from '@/components/tools/DimensionVisibility.vue';
import MbdKindFilter from '@/components/tools/MbdKindFilter.vue';
import { dtxLoaderRevision, findOwnerBranRefnoAcrossAllDbnos, findNounByRefnoAcrossAllDbnos,
  sceneTubeObjects, isDtxTubeSegmentHidden } from '@/composables/useDbnoInstancesDtxLoader';
import { getModelTreeInstance } from '@/composables/useModelTreeStore';
import { roomTubeCut, useRoomClip } from '@/composables/useRoomClip';
import { useSelectionStore } from '@/composables/useSelectionStore';
import { useToolStore } from '@/composables/useToolStore';
import { useViewerContext } from '@/composables/useViewerContext';

const props = defineProps<{ layer: DTXLayer | null; disabled: boolean; contextKey: string }>();
const emit = defineEmits<{ close: []; preview: [preview: RowPreview | null] }>();
const ctx = useViewerContext();
const tools = useToolStore();
const selection = useSelectionStore();
const store = useClearanceStore();
const room = useRoomClip();
const runner = inspectionRunner(genModelV1SpatialCenterline);
const rows = shallowRef<ResultRow[]>([]);
const warnings = ref<string[]>([]);
const total = ref(0), done = ref(0), checked = ref(0);
const active = ref(''), isolated = ref(''), notice = ref('');
const maxAdjacent = ref(1000), minCommon = ref(300);
const busy = ref(false), follow = ref(false), collapsed = ref(false);
const metric = ref<Metric>('gap');
const only = ref(false);
const hidden = ref(new Set<string>());
// 面板内，本轮保留的尺寸仍受当前范围控制。关闭面板后由原测量记录接管。
const retained = shallowRef<ReadonlySet<string>>(new Set());
const compact = shallowRef(new Set<string>());
const pane = ref<HTMLElement>();
const kind = ref<Scope['kind']>('scene');
const filters = ['ready', 'candidate', 'unverified'] as const;
const labels = { ready: '已识别', candidate: '候选', unverified: '未核实' };
const tab = ref<ResultRow['state']>('ready');
const ready = computed(() => rows.value.filter(row => row.state === 'ready'));
const firstReady = computed(() => ready.value.find(row => !hidden.value.has(row.group.key))?.group.key);
const intervals = computed(() => ready.value.reduce((sum, r) => sum + r.group.pairs.length, 0));
const filtered = computed(() => rows.value.filter(row => row.state === tab.value));
const kept = computed(() => new Set(store.records.value.filter(r => r.status === 'current').map(r => r.id)));
const loading = computed(() => ['loading', 'computing'].includes(room.phase.value.kind));
const picking = computed(() => (tools.toolMode.value === 'pick_refno' || tools.toolMode.value === 'pick_refno_box')
  && !!ownedPick && tools.pickRefnoCallback.value === ownedPick);
let ownedPick: ((values: string[]) => void) | null = null;
let saved: { layer: DTXLayer; ids: string[] } | null = null;
let intent: { kind: Scope['kind']; ids: string[] } = { kind: 'scene', ids: [] };
let epoch = 0;
let revision = -1;
let generation = '';
let pending: ReturnType<typeof setTimeout> | undefined;
let clock: ReturnType<typeof setInterval> | undefined;
let guard: (() => boolean) | undefined;
let versions: Record<string, number | null> = {};
let mounted = false;
function generationKey() {
  return [measurementSceneRevision.value, dtxLoaderRevision.value, room.phase.value.kind, room.truncateEnabled.value,
    room.roomRefno.value, ctx.viewerRef.value?.scene.isolationRevision, props.contextKey].join('|');
}
function invalidate(message = '') {
  epoch++;
  runner.cancel();
  clearTimeout(pending);
  pending = undefined;
  guard = undefined;
  busy.value = false;
  active.value = '';
  rows.value = [];
  warnings.value = [];
  hidden.value.clear();
  compact.value = new Set();
  total.value = done.value = checked.value = 0;
  notice.value = message;
}
function restore() {
  if (!saved) return;
  const { layer, ids } = saved;
  saved = null;
  isolated.value = '';
  if (layer === props.layer) {
    layer.setObjectsVisible(ids.filter(id => !!layer.getObject(id)), true);
    ctx.viewerRef.value?.requestRender?.();
    revision = layer.visibilityRevision;
  }
}
function leaveIsolation() {
  restore();
  if (follow.value) schedule();
}
function isolate(row: ResultRow) {
  if (isolated.value === row.group.key) { leaveIsolation(); return; }
  restore();
  const layer = props.layer;
  if (!layer) return;
  const brans = new Set(row.group.members.map(m => m.branRefno));
  const keep = new Set([...sceneTubeObjects()].filter(t => brans.has(t.owner)).map(t => t.objectId));
  // 保留同一 BRAN 的管件，避免隔离后管道在阀门、弯头处断开。
  for (const id of layer.getVisibleObjectIds()) {
    const refno = /^o:([^:]+):/.exec(id)?.[1];
    if (refno && brans.has(findOwnerBranRefnoAcrossAllDbnos(refno) ?? refno)) keep.add(id);
  }
  if (!keep.size) { notice.value = '当前管排未装入场景'; return; }
  const ids = layer.getVisibleObjectIds().filter(id => !keep.has(id));
  active.value = row.group.key;
  saved = { layer, ids };
  isolated.value = row.group.key;
  layer.setObjectsVisible(ids, false);
  revision = layer.visibilityRevision;
  ctx.viewerRef.value?.requestRender?.();
}
function existingSelection() {
  const tree = getModelTreeInstance();
  const branchIds = new Set<string>();
  const ids = [...selection.selectedRefnos.value, selection.selectedRefno.value, ...(tree?.selectedIds.value ?? [])];
  for (const id of ids) {
    if (!id) continue;
    const normalized = id.replace(/\//g, '_');
    const owner = findNounByRefnoAcrossAllDbnos(normalized)?.toUpperCase() === 'BRAN'
      ? normalized : findOwnerBranRefnoAcrossAllDbnos(normalized);
    if (owner) branchIds.add(owner);
    else {
      let node = tree?.nodesById.value[normalized];
      for (let n = 0; node && n < 16; n++) {
        if (node.type?.toUpperCase() === 'BRAN') { branchIds.add(node.id); break; }
        node = node.parentId ? tree?.nodesById.value[node.parentId] : undefined;
      }
    }
  }
  return [...branchIds];
}
function pick(level: 'tubes' | 'selection', box: boolean) {
  restore();
  follow.value = false;
  const begin = box ? tools.startBoxPickRefno : tools.startPickRefno;
  ownedPick = values => {
    ownedPick = null;
    if (mounted && values.length) void check(level, values);
  };
  begin([level === 'tubes' ? 'TUBI' : 'BRAN'], ownedPick, () => { ownedPick = null; });
}
function schedule() {
  clearTimeout(pending);
  pending = setTimeout(() => { if (mounted && !isolated.value) void check('scene', [], false); }, 300);
}
async function check(which: Scope['kind'], ids: string[] = [], refresh = true) {
  restore();
  invalidate();
  if (refresh) runner.invalidate();
  if (props.disabled) return;
  intent = { kind: which, ids };
  kind.value = which;
  if (which !== 'scene') follow.value = false;
  if (!(Number.isFinite(maxAdjacent.value) && maxAdjacent.value > 0 && Number.isFinite(minCommon.value) && minCommon.value > 0)) {
    notice.value = '请输入大于零的相邻上限和共同长度';
    return;
  }
  const layer = props.layer;
  if (!layer || loading.value) {
    notice.value = '等待场景和房间裁剪完成';
    pending = setTimeout(() => { if (mounted) void check(which, ids, false); }, 300);
    return;
  }
  generation = generationKey();
  revision = layer.visibilityRevision;
  const scope = which === 'selection' ? selectedScope(ids)
    : tubeScope(layer, sceneTubeObjects(), roomTubeCut, isDtxTubeSegmentHidden,
      which === 'tubes' ? ids : undefined, refno => ctx.viewerRef.value?.scene.objects[refno]?.xrayed === true);
  total.value = scope.branches.length;
  if (total.value < 2) {
    warnings.value = scope.holes.map(h => h.reason);
    notice.value = which === 'scene' ? '已显示的直管不足两根 BRAN' : '请至少选择两个不同的 BRAN';
    if (warnings.value.length) tab.value = 'unverified';
    return;
  }
  const seq = epoch;
  const valid = store.measurementGuard();
  guard = valid;
  busy.value = true;
  try {
    const result = await runner.run(scope, { maxAdjacent: maxAdjacent.value, minCommon: minCommon.value },
      count => { if (seq === epoch) done.value = count; });
    if (seq !== epoch || !mounted) return;
    const nextGenerationChanged = generation !== generationKey();
    const scopeChanged = !valid() || layer !== props.layer || nextGenerationChanged || layer.visibilityRevision !== revision;
    if (scopeChanged || props.disabled || !store.acceptCenterlines(result.versions)) {
      invalidate(scopeChanged ? '模型或显示范围已变化，请重新检查' : '中心线版本已过期，请重新检查');
      if (!valid() || nextGenerationChanged || !scopeChanged) runner.invalidate();
      if (follow.value && scopeChanged) schedule();
      return;
    }
    checked.value = result.checked;
    versions = result.versions;
    warnings.value = result.warnings;
    const options = { sesnoByBran: versions, computedAt: new Date(), sourceAnnotation: tools.activeAnnotationContext.value };
    rows.value = result.rows.map(row => ({
      ...row, records: row.state === 'ready' ? buildPipeRowGroupRecords(row.group, options) : [],
    }));
    tab.value = ready.value.length ? 'ready' : rows.value.some(r => r.state === 'candidate') ? 'candidate' : 'unverified';
    if (!rows.value.length) notice.value = '没有满足当前条件的共同直段';
    if (warnings.value.length) notice.value = '部分管段未核实，相关区域已暂停标注';
    previousView = '';
    updateDensity();
  } catch (error) {
    if (seq === epoch) invalidate('检查失败 · ' + (error instanceof Error ? error.message : String(error)));
  } finally {
    if (seq === epoch) busy.value = false;
  }
}
function retain(row: ResultRow) {
  if (row.state !== 'ready' || !guard?.() || props.disabled || generation !== generationKey() || revision !== props.layer?.visibilityRevision
      || !store.acceptCenterlines(versions)) { notice.value = '结果已过期，请重新检查'; return; }
  const existing = kept.value;
  const newlyKept = row.records.filter(record => !existing.has(record.id));
  retained.value = new Set([...retained.value, ...newlyKept.map(record => record.id)]);
  for (const record of newlyKept) store.upsertRecord(record);
  notice.value = store.persistenceError.value || '此排已加入测量记录';
}
function focus(row: ResultRow, subset?: readonly PipeRowMember[]) {
  const viewer = ctx.viewerRef.value, layer = props.layer;
  if (isolated.value && isolated.value !== row.group.key) restore();
  active.value = row.group.key;
  if (!viewer || !layer) return;
  const members = subset ?? row.group.members;
  const ids = [...new Set(members.map(m => m.branRefno))];
  const selected = viewer.scene.selectedObjectIds;
  if (selected.length) viewer.scene.setObjectsSelected(selected, false);
  viewer.scene.ensureRefnos(ids);
  viewer.scene.setObjectsSelected(ids, true);
  const box = new Box3();
  for (const { centerMm: p } of members) box.expandByPoint(new Vector3(p.x, p.y, p.z));
  box.expandByScalar(350).applyMatrix4(layer.getGlobalModelMatrix());
  viewer.cameraFlight.flyTo({ aabb: [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z],
    fit: true, duration: 0.6, leftInsetPx: pane.value?.offsetWidth ?? 0 });
}
let previousView = '';
function updateDensity() {
  const viewer = ctx.viewerRef.value?.__dtxViewer;
  const layer = props.layer;
  if (!viewer || !layer || !ready.value.length) return;
  const camera = viewer.camera;
  const width = viewer.canvas.clientWidth, height = viewer.canvas.clientHeight;
  const signature = [width, height, ...camera.matrixWorld.elements, ...camera.projectionMatrix.elements,
    ...layer.getGlobalModelMatrix().elements].join(',');
  if (signature === previousView) return;
  previousView = signature;
  const distant = new Set<string>();
  const project = (p: PipeRowMember['centerMm']) => new Vector3(p.x,p.y,p.z).applyMatrix4(layer.getGlobalModelMatrix()).project(camera);
  for (const { group } of ready.value) {
    if (group.pairs.length < 2) continue;
    const a = project(group.members[0]!.centerMm), b = project(group.members[group.members.length-1]!.centerMm);
    if (Math.hypot((b.x-a.x)*width, (b.y-a.y)*height) < 120 * group.pairs.length) distant.add(group.key);
  }
  if (distant.size !== compact.value.size || [...distant].some(k => !compact.value.has(k))) compact.value = distant;
}
function changed() {
  if (props.disabled || !mounted) return;
  const next = generationKey(), nextRevision = props.layer?.visibilityRevision ?? -1;
  if (next !== generation || revision !== nextRevision || (guard && !guard())) {
    if (next !== generation || (guard && !guard())) runner.invalidate();
    if (isolated.value) restore();
    generation = next;
    revision = props.layer?.visibilityRevision ?? -1;
    if (guard || follow.value || total.value > 0) {
      invalidate('显示范围已变化，请重新检查');
      if (follow.value) schedule();
    }
  }
  updateDensity();
}
function clear() {
  retained.value = new Set();
  follow.value = false;
  restore();
  invalidate();
  runner.invalidate();
}
watch(() => [props.contextKey, props.disabled], () => {
  if (ownedPick && tools.pickRefnoCallback.value === ownedPick) tools.cancelPickRefno();
  clear();
  intent = { kind: 'scene', ids: [] };
  kind.value = 'scene';
});
watch(() => props.layer, layer => {
  const restart = follow.value || (intent.kind === 'scene' && !guard && pending !== undefined);
  restore();
  invalidate();
  runner.invalidate();
  if (layer && restart && !props.disabled) schedule();
});
watch([maxAdjacent, minCommon], () => {
  restore();
  invalidate('参数已修改，请重新检查');
  if (follow.value) schedule();
});
watch(follow, enabled => {
  if (enabled && !isolated.value) schedule();
  if (!enabled && kind.value === 'scene') clearTimeout(pending);
});
const preview = computed(() => {
  const visible = (key: string) => !hidden.value.has(key)
    && (!isolated.value || key === isolated.value)
    && (!only.value || key === (active.value || firstReady.value));
  const distant = new Set([...compact.value].filter(key => active.value !== key));
  const result = previewRows(rows.value, visible, metric.value, distant, store.hiddenIds.value);
  for (const id of retained.value) result.mask.add(id);
  return result;
});
watch(preview, value => emit('preview', value.mask.size ? value : null));
onMounted(() => {
  mounted = true;
  clock = setInterval(changed, 150);
  void check('scene');
});
onBeforeUnmount(() => {
  mounted = false;
  clearInterval(clock);
  clear();
  if (ownedPick && tools.pickRefnoCallback.value === ownedPick) tools.cancelPickRefno();
  emit('preview', null);
});
</script>

<template>
  <section ref="pane" class="measure-pane m-float pipe-rows" aria-label="排管标注"
    data-testid="pipe-row-panel" @pointerdown.stop @wheel.stop @click.stop>
    <header class="m-heading">
      <strong>排管标注</strong>
      <span class="m-grow m-subtle">{{ busy ? '正在检查' : ready.length + ' 排 · ' + intervals + ' 处间隔' }}</span>
      <button class="m-icon" :title="collapsed ? '展开' : '收起'" @click="collapsed = !collapsed">
        <ChevronDown v-if="collapsed" /><ChevronUp v-else />
      </button>
      <button class="m-icon" title="关闭排管标注" @click="emit('close')"><X /></button>
    </header>
    <div v-if="disabled" class="m-section m-warning">请退出历史浏览或版本对比后检查当前模型。</div>
    <div v-else-if="picking" class="m-section m-row">
      <span>已选 {{ tools.pickedRefnos.value.length }} 项</span>
      <button v-if="tools.toolMode.value === 'pick_refno'" @click="tools.confirmPickRefno()">确认 (Enter)</button>
      <button @click="tools.cancelPickRefno()">取消</button>
    </div>
    <div v-else-if="!collapsed" class="m-scroll">
      <div class="m-section">
        <div class="m-actions">
          <button class="m-primary" @click="check('scene')">检查已显示</button>
          <button @click="check('selection', existingSelection())">检查选中</button>
        </div>
        <div class="m-actions">
          <button @click="pick('selection', false)">点选</button>
          <button @click="pick('selection', true)">框选</button>
          <button @click="pick('tubes', false)">选直段</button>
          <button @click="pick('tubes', true)">框选直段</button>
        </div>
        <div class="m-row m-between">
          <label class="m-check"><input v-model="follow" type="checkbox" />跟随场景</label>
          <button v-if="isolated" @click="leaveIsolation">恢复场景</button>
          <span v-else class="m-subtle">{{ kind === 'scene' ? '已显示直段' : kind === 'tubes' ? '指定直段' : '选中整管' }}</span>
        </div>
        <p class="m-help">仅计算检查范围内的相邻间距。隐藏管道可能改变相邻关系。</p>
        <div v-if="busy" class="m-row" role="status">
          <progress :value="done" :max="total || 1" />
          {{ done === total ? '正在归排' : done + ' / ' + total }}
          <button @click="clear">取消</button>
        </div>
        <div v-else-if="total" class="m-row m-between">
          已检查 {{ checked }} / {{ total }} 根 BRAN
          <span v-if="isolated" class="m-warning">隔离查看</span>
        </div>
        <div v-if="notice" role="status" class="m-help">{{ notice }}</div>
      </div>
      <div class="m-section">
        <div class="m-switch">
          <button v-for="mode in (['gap','center','both'] as const)" :key="mode"
            :aria-pressed="metric === mode" @click="metric = mode">
            {{ {gap:'管壁间隔',center:'中心距',both:'同时显示'}[mode] }}
          </button>
        </div>
        <DimensionVisibility>
          <label class="m-check"><input v-model="only" type="checkbox" />仅显示当前排</label>
        </DimensionVisibility>
        <details class="m-inline-fold" data-testid="pipe-row-mbd-kinds">
          <summary>MBD 分类设置</summary>
          <MbdKindFilter />
        </details>
        <details class="m-inline-fold">
          <summary>识别参数</summary>
          <label class="m-field">相邻上限 mm<input v-model.number.lazy="maxAdjacent" type="number" min="1" /></label>
          <label class="m-field">最短共同段 mm<input v-model.number.lazy="minCommon" type="number" min="1" /></label>
          <p class="m-help">夹角容差 0.5°，成排偏差 1 mm。自动识别至少三个不同 BRAN。指定直段不限共同长度。管壁名义间隔按中心距扣除两侧半径，≈ 表示估算。</p>
        </details>
      </div>
      <div class="m-section">
        <div class="m-switch">
          <button v-for="f in filters" :key="f" :aria-pressed="f === tab" @click="tab = f">
            {{ labels[f] }} {{ rows.filter(r => r.state === f).length + (f === 'unverified' ? warnings.length : 0) }}
          </button>
        </div>
        <p v-if="tab === 'candidate'" class="m-help">核对候选后，可按其中的 BRAN 单独检查。</p>
        <template v-if="tab === 'unverified'">
          <p v-for="msg in warnings" :key="msg" class="m-warning">{{ msg }}</p>
        </template>
        <article v-for="(row, index) in filtered" :key="row.group.key" data-testid="pipe-row-item"
          :class="active === row.group.key ? 'current' : ''">
          <div class="m-row m-between">
            <button class="m-link" @click="focus(row)">第 {{ index+1 }} 排 · {{ row.group.members.length }} 根</button>
            <span>{{ row.group.alignMode === 'center' ? '管中心成排' : '管底对齐' }}</span>
          </div>
          <p v-if="row.reason" class="m-help">{{ row.reason }}</p>
          <div v-if="row.state === 'ready'" class="readings">
            <button v-for="(pair, i) in row.group.pairs" :key="pair.pairKey"
              :title="pair.source.branRefno + ' ↔ ' + pair.target.branRefno"
              @click="focus(row,[pair.source,pair.target])">
              <span v-for="r in shown(row.records.slice(i*2, i*2+2), metric)" :key="r.id">
                {{ r.pipeRow?.metric === 'center-distance' ? '中 ' : '' }}{{ pipeRowValueText(r) }}
              </span>
            </button>
          </div>
          <details class="m-inline-fold">
            <summary>共同区段 {{ Math.round(row.group.section.axialEndMm - row.group.section.axialStartMm) }} mm</summary>
            {{ row.group.members.map(m => m.branRefno).join(' → ') }}
          </details>
          <div class="m-actions">
            <button @click="focus(row)">定位</button>
            <button v-if="row.state === 'candidate'" @click="check('selection', row.group.members.map(m => m.branRefno))">检查这组管道</button>
            <button @click="isolate(row)">{{ isolated === row.group.key ? '恢复场景' : '隔离' }}</button>
            <template v-if="row.state === 'ready'">
              <button @click="hidden.has(row.group.key) ? hidden.delete(row.group.key) : hidden.add(row.group.key)">
                {{ hidden.has(row.group.key) ? '显示' : '隐藏' }}
              </button>
              <button :disabled="row.records.every(r => kept.has(r.id))" @click="retain(row)">
                {{ row.records.every(r => kept.has(r.id)) ? '已保留' : '保留此排' }}
              </button>
            </template>
          </div>
        </article>
      </div>
      <div class="m-actions m-section">
        <button @click="check(intent.kind, intent.ids)">重新检查</button>
        <button @click="clear">清除本次标注</button>
      </div>
    </div>
  </section>
</template>

<style scoped lang="scss">
.pipe-rows { width: min(350px, calc(100% - 20px)); }
.pipe-rows article { border-inline-start: 3px solid transparent; padding: 8px; border-bottom: 1px solid var(--m-line); }
.pipe-rows .current { border-inline-start-color: #0d9488; background: color-mix(in srgb, #0d9488 8%, transparent); }
.readings { display: flex; flex-wrap: wrap; gap: 5px; margin-block: 6px; }
.readings button { display: grid; font-variant-numeric: tabular-nums; color: var(--workbench-ink); }
.pipe-rows .m-field { grid-template-columns: 1fr minmax(64px, 30%); }
.pipe-rows .m-help, .m-warning { overflow-wrap: anywhere; }
</style>
