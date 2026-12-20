<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';

import { indexMbd, mbdVisibilityReason, resolveMbdGeometry, resolveMbdTube } from '../services/mbdReview';

import type { ExternalDimensionRecord } from '../adapters/normalizeExternalDimensions';
import type { LayoutResult } from '../kernel/types';
import type { MbdReviewFilter } from '../services/mbdReview';
import type { MbdDiagnosticsSnapshot } from '@/composables/useMbdDiagnosticsStore';

import { dtxLoaderRevision, listDtxTubeObjects } from '@/composables/useDbnoInstancesDtxLoader';
import { getSelectedModelRefnos } from '@/composables/useSelectionStore';
import { useViewerContext } from '@/composables/useViewerContext';
import { getOutputProjectFromUrl } from '@/lib/currentProject';

const props = defineProps<{
  records: readonly ExternalDimensionRecord[];
  selectedId: string | null;
  layouts: readonly LayoutResult[];
  hidden: readonly string[];
  diagnostics: MbdDiagnosticsSnapshot;
  inputs: readonly string[];
  flat: boolean;
  mode: string;
}>();
const emit = defineEmits<{
  filter: [ids: ReadonlySet<string> | null];
  select: [record: ExternalDimensionRecord];
}>();
const viewer = useViewerContext();
const index = computed(() => indexMbd(props.records));
const active = computed(() => index.value.byId.get(props.selectedId ?? ''));
const subject = ref('');
const category = ref('');
const related = ref(false);
const chain = ref('');
const only = computed<MbdReviewFilter | null>(() => {
  if (!subject.value && !category.value && !related.value && !chain.value) return null;
  return {
    subject: subject.value,
    category: category.value,
    chain: chain.value,
    members: related.value ? getSelectedModelRefnos() : undefined,
  };
});
const allowed = computed(() => only.value ? index.value.include(only.value) : null);
const branchMatchCount = computed(() => {
  if (!related.value || !allowed.value) return 0;
  let count = 0;
  for (const id of allowed.value) {
    if (index.value.byId.get(id)?.mbd?.subjectOnlyBranch) count++;
  }
  return count;
});
const currentChain = computed(() => active.value && index.value.chainOf(active.value));
const sources = computed(() => props.diagnostics.sources);
const failures = computed(() => sources.value.filter(s => s.loadError));
const local = computed(() => props.inputs.length > 0 && new URLSearchParams(window.location.search).has('mbd_list'));
const errorSources = computed(() => sources.value.filter(source =>
  !source.deduplicatedInto && source.issues.some(issue => issue.severity === 'error'),
));
const missingGeometry = computed(() => errorSources.value
  .filter(s => s.empty && !s.deleted && !s.loadError
    && s.issues.some(issue => issue.rule_id === 'civil.geometry_missing'))
  .map(s => ({
    id: s.subject?.refno ?? s.refno,
    noun: s.subject?.noun,
    reasons: [...new Set(s.issues
      .filter(issue => issue.rule_id === 'data.view_issue')
      .map(issue => issue.message.trim()).filter(Boolean))],
  })));
const counts = computed(() => {
  const data = { merged: 0, rejected: 0, deleted: 0, empty: 0, partial: 0, ok: 0 };
  for (const s of sources.value) {
    if (s.deduplicatedInto) data.merged++;
    else if (s.loadError) data.rejected++;
    else if (s.deleted) data.deleted++;
    else if (s.empty) data.empty++;
    else if (s.skipped.length) data.partial++;
    else data.ok++;
  }
  return data;
});
const tube = computed(() => {
  const info = active.value?.mbd;
  if (!info?.tubeEndpoints) return null;
  void dtxLoaderRevision.value;
  return resolveMbdTube(info, listDtxTubeObjects());
});
const geometry = computed(() => {
  const info = active.value?.mbd;
  if (!info) return null;
  // 模型可以晚于标注进场，也可以在保留标注的情况下被撤下。
  void dtxLoaderRevision.value;
  return resolveMbdGeometry(info, viewer.viewerRef?.value?.scene);
});
// Only offer automatic focus when every remaining, manually visible record
// was actually suppressed by distance. Never override a user filter.
const distantTarget = computed(() => {
  if (!index.value.byId.size) return null;
  const byId = new Map(props.layouts.map(layout => [layout.dimensionId, layout]));
  const hidden = new Set(props.hidden);
  let target: string | null = null;
  for (const id of index.value.byId.keys()) {
    if (hidden.has(id) || (allowed.value && !allowed.value.has(id))) continue;
    const cause = byId.get(id)?.derived.lodHidden;
    if (cause !== 'secondary-far' && cause !== 'detail-far' && cause !== 'short-line') return null;
    target ??= id;
  }
  return target;
});
function focusDistant() {
  const id = distantTarget.value;
  const record = id ? index.value.byId.get(id) : undefined;
  if (!record) return;
  emit('select', record);
  window.dispatchEvent(new CustomEvent('mbd-focus', { detail: record.id }));
}
const reason = computed(() => {
  const r = active.value;
  if (!r) return '';
  if (allowed.value && !allowed.value.has(r.id)) return '已被筛选隐藏';
  return mbdVisibilityReason(props.layouts.find(l => l.dimensionId === r.id), props.hidden.includes(r.id));
});

function reset() {
  subject.value = '';
  category.value = '';
  related.value = false;
  chain.value = '';
}
watch(() => props.inputs.join(','), reset);
watch(index, next => {
  if (subject.value && !next.subjects.has(subject.value)) subject.value = '';
  if (category.value && !next.functions.has(category.value)) category.value = '';
  if (chain.value && ![...next.byId.values()].some(r => next.chainOf(r)?.id === chain.value)) chain.value = '';
});
watch([only, () => viewer.dimensionSystem.value], ([filter, system], previous) => {
  const old = previous?.[1];
  if (old && old !== system) old.externalRegistry.setMbdFilter?.(null);
  if (filter || previous?.[0]) {
    system?.externalRegistry.setMbdFilter?.(filter ? records => indexMbd(records).include(filter) : null);
  }
}, { immediate: true });
watch(allowed, ids => emit('filter', ids), { immediate: true });
onUnmounted(() => {
  if (only.value) viewer.dimensionSystem.value?.externalRegistry.setMbdFilter?.(null);
});
function isolateChain(id: string) {
  if (chain.value) {
    chain.value = '';
    return;
  }
  // A single-member filter would hide the rest of the selected chain.
  reset();
  chain.value = id;
}

function focus() {
  if (active.value) window.dispatchEvent(new CustomEvent('mbd-focus', { detail: active.value.id }));
}
function retry() {
  window.dispatchEvent(new Event('mbd-retry-failed'));
}
function exportEvidence() {
  const params = new URLSearchParams(window.location.search);
  const viewport = viewer.dimensionSystem.value?.viewport;
  viewport?.flushProjection();
  const layouts = new Map((viewport?.getLayouts() ?? props.layouts).map(layout => [layout.dimensionId, layout]));
  const hidden = new Set(props.hidden);
  const record = {
    capturedAt: new Date().toISOString(), project: getOutputProjectFromUrl(),
    display: { mode: props.mode, flat: props.flat, kinds: params.get('mbd_kinds'), lod: params.get('mbd_lod') !== '0' },
    filter: only.value, counts: counts.value, deferred: props.diagnostics.deferredRefnos,
    modelSessions: props.diagnostics.modelSessionsByDbnum,
    sources: sources.value.map(s => ({
      input: s.refno, subject: s.subject, type: s.annotationType, version: s.sourceVersion,
      deduplicatedInto: s.deduplicatedInto, deleted: s.deleted, rejected: !!s.loadError,
      empty: s.empty, skipped: s.skipped.length, coverage: s.coverage,
      issues: s.issues.map(issue => ({ rule: issue.rule_id, severity: issue.severity })),
    })),
    records: [...index.value.byId.values()].map(r => ({
      id: r.id, chainId: r.chainId, ...r.mbd, filtered: allowed.value?.has(r.id) === false,
      association: r.mbd?.members.length ? 'member' : r.mbd?.subjectOnlyBranch ? 'branch'
        : r.mbd?.tubeEndpoints ? 'tube' : 'undeclared',
      hidden: hidden.has(r.id), visibility: allowed.value && !allowed.value.has(r.id)
        ? '已被筛选隐藏' : mbdVisibilityReason(layouts.get(r.id), hidden.has(r.id)),
      label: 'formattedLabel' in r.layout ? r.layout.formattedLabel : undefined,
    })),
    note: 'Web 检视摘要。未核实 E3D 原件及未加载对象。',
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'mbd-review-' + Date.now() + '.json';
  link.click();
  URL.revokeObjectURL(url);
}
</script>

<template>
  <section v-if="inputs.length || index.byId.size" class="mbd-review" data-testid="mbd-review">
    <div class="row">
      <strong>标注核对</strong>
      <span>{{ allowed?.size ?? index.byId.size }} / {{ index.byId.size }} 条</span>
      <button type="button" @click="exportEvidence">导出摘要</button>
    </div>
    <p v-if="local">长清单仅在当前标签页有效，复制链接无法共享。</p>
    <p v-if="viewer.modelUnitCompareActive?.value">版本对比中，已暂停当前 MBD 标注。</p>
    <p v-else-if="!sources.length && !index.byId.size">当前没有已加载的标注。</p>
    <p v-else>
      输入 {{ inputs.length }} · 正常 {{ counts.ok }} · 归并 {{ counts.merged }} · 空包 {{ counts.empty }}
      · 删除 {{ counts.deleted }} · 退化 {{ counts.partial }} · 失败 {{ counts.rejected }}
      · 待装 {{ diagnostics.deferredRefnos.length }}
    </p>
    <p v-if="errorSources.length" role="alert" data-testid="mbd-diagnostic-errors">
      {{ errorSources.length }} 个对象含错误诊断，请核对
      {{ errorSources.slice(0, 5).map(source => source.refno).join('、') }}
    </p>
    <details v-if="missingGeometry.length" data-testid="mbd-geometry-issues">
      <summary>几何缺失（{{ missingGeometry.length }}） · 查看建模检查项</summary>
      <ul>
        <li v-for="entry in missingGeometry" :key="entry.id">
          <strong>{{ entry.noun }} {{ entry.id }}</strong>
          <p v-for="note in entry.reasons" :key="note">{{ note }}</p>
          <p v-if="!entry.reasons.length">请检查模型截面、轮廓或轴线。</p>
        </li>
      </ul>
    </details>
    <div class="row">
      <select v-model="subject" aria-label="按标注归属对象筛选">
        <option value="">全部主体</option>
        <option v-for="id in index.subjects" :key="id" :value="id">{{ id }}</option>
      </select>
      <select v-model="category" aria-label="按标注功能筛选">
        <option value="">全部功能</option>
        <option v-for="name in index.functions" :key="name" :value="name">{{ name }}</option>
      </select>
      <button v-if="failures.length" type="button" data-testid="mbd-retry" @click="retry">重试失败项</button>
    </div>
    <div class="row">
      <label><input v-model="related" type="checkbox" /> 与选中构件相关</label>
      <button v-if="only" type="button" @click="reset">清除筛选</button>
    </div>
    <div v-if="distantTarget" class="row" data-testid="mbd-all-hidden-focus">
      <span>当前标注因视距或投影过短全部隐藏</span>
      <button type="button" @click="focusDistant">对焦第一条</button>
    </div>
    <p v-if="branchMatchCount" data-testid="mbd-branch-matches">
      含 {{ branchMatchCount }} 段仅归属所选支管的主尺寸，未声明独立测点构件。
    </p>
    <p v-if="related && !allowed?.size">已加载的标注中没有匹配项，请核对构件选择和待装对象。</p>
    <div v-if="active?.mbd" class="record" data-testid="mbd-active">
      <div class="row">
        <strong>{{ active.mbd.function || '标注详情' }}</strong>
        <span>{{ reason }}</span>
        <button type="button" @click="focus">对焦</button>
      </div>
      <p>归属对象 {{ active.mbd.subject || '未声明' }}</p>
      <p v-if="active.mbd.subjectOnlyBranch" data-testid="mbd-branch-only">
        仅归属支管，未声明独立测点构件。
      </p>
      <p v-else-if="active.mbd.tubeEndpoints" data-testid="mbd-tube">
        隐式直管 {{ active.mbd.object }} · 端点构件 {{ active.mbd.tubeEndpoints.join('、') || '无独立编号' }}
        <br />{{ tube?.key ? '已定位到唯一管段' : tube?.reason || '缺少支管归属' }}
      </p>
      <p v-if="active.mbd.members.length || (!active.mbd.tubeEndpoints && !active.mbd.subjectOnlyBranch)">
        关联构件 {{ active.mbd.members.join('、') || '未声明' }}
      </p>
      <p v-if="geometry?.owners.length" data-testid="mbd-owner-geometry">
        {{ geometry.owners.join('、') }} 使用已加载的子构件定位
      </p>
      <p v-if="geometry?.missing.length" data-testid="mbd-missing-members">
        未加载 {{ geometry.missing.join('、') }}
      </p>
      <template v-if="currentChain?.segments.length">
        <div class="row">
          <button type="button" @click="isolateChain(currentChain.id)">
            {{ chain ? '退出整链' : '查看整链' }}
          </button>
          <span>{{ currentChain.segments.length }} 段</span>
        </div>
        <p v-if="currentChain.warning" role="alert">{{ currentChain.warning }}</p>
        <div class="row">
          <button v-for="segment in currentChain.segments" :key="segment.id" type="button"
            :aria-pressed="segment.id === active.id" @click="emit('select', segment)">
            {{ segment.mbd?.sequence == null ? '?' : segment.mbd.sequence + 1 }} ·
            {{ 'formattedLabel' in segment.layout ? segment.layout.formattedLabel : segment.id }}
          </button>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.mbd-review { margin: 8px; padding: 10px; border: 1px solid #cbd5e1; border-radius: 6px; font-size: 12px; color: #334155; overflow-wrap: anywhere; }
.row { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin: 4px 0; }
.row button, .row select { background: white; max-width: 100%; padding: 3px 7px; border: 1px solid #cbd5e1; border-radius: 4px; }
.row button:hover, .row button[aria-pressed=true] { color: #075985; background: #e0f2fe; border-color: #38bdf8; }
.row strong { margin-right: auto; }
.record { border-top: 1px solid #cbd5e1; margin-top: 6px; padding-top: 4px; }
p[role=alert], details summary { color: #92400e; }
details summary { cursor: pointer; }
details ul { max-height: 13rem; overflow-y: auto; }
details li { margin: 5px 0; border-left: 2px solid #d97706; padding-left: 8px; }
</style>
