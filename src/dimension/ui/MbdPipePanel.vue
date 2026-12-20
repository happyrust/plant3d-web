<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';

import BranchPorts from './BranchPorts.vue';

import type { ExternalDimensionRecord } from '../adapters/normalizeExternalDimensions';
import type { LayoutResult } from '../kernel/types';

import { branchEntry } from '@/clearance/access/accessKind';
import { getGlobalSelectedRefno } from '@/composables/useSelectionStore';

const props = defineProps<{
  records: readonly ExternalDimensionRecord[];
  subjects: ReadonlySet<string>;
  isolated: string | null;
  focus?: import('../viewport/pipeDisplayPolicy').PipeFocusState | null;
  selectedId: string | null;
  hiddenIds: readonly string[];
  locationBlocks?: ReadonlyMap<string, string>;
  layouts: readonly LayoutResult[];
}>();
const emit = defineEmits<{
  back: [];
  fit: [];
  preview: [record: ExternalDimensionRecord | null];
  isolate: [refno: string | null];
  locate: [record: ExternalDimensionRecord];
}>();

const expanded = ref(!!props.isolated);
const query = ref('');
const opened = ref<string | null>(props.isolated);
const hidden = computed(() => new Set(props.hiddenIds));
const allHidden = computed(() => {
  const items = props.records.filter(r => r.source === 'mbd' && r.mbdSubjectRefno
    && props.subjects.has(r.mbdSubjectRefno) && (!props.isolated || props.isolated === r.mbdSubjectRefno));
  return items.length > 0 && items.every(r => !!blocked(r.id));
});
const reasons = computed(() => new Map(props.layouts.map(item => [item.dimensionId, item.derived.lodHidden])));
const searchKey = (text: string) => text.trim().replace(/\//g, '_').toLowerCase();

type Row = { record: ExternalDimensionRecord; kind: string; text: string; location: string; search: string };

function rowFor(record: ExternalDimensionRecord): Row | null {
  const { layout, pipeInfo: info, isolineIndex } = record;
  if (!('lines' in layout) || info?.auxiliary) return null;
  const text = layout.tag?.lines.map(line => line.text).join(' · ') || layout.formattedLabel;
  const kind = layout.tag?.pipeReference ? '端点' : info?.kind
    ?? (layout.pipe3d === 'dimension' ? '长度' : layout.pipe3d === 'angle' ? '安装角'
      : layout.pipe3d === 'slope' ? '坡度' : layout.tag ? '标牌' : '');
  if (!kind) return null;
  const components = info?.component || record.pipeNodes?.join('、');
  const location = [isolineIndex == null ? '' : '直段 ' + isolineIndex, components].filter(Boolean).join(' · ');
  const aliases = [
    layout.pipe3d === 'angle' ? '安装角 角度' : '',
    layout.pipe3d === 'dimension' ? '尺寸' : '',
    kind.includes('焊') ? '焊口 焊点 焊缝' : '',
    /(?:^|\s)(?:PE|EL)\s/i.test(text) ? '标高' : '',
    /弯头|弯管/.test(kind) && text.includes('°') ? '转角 角度' : '',
  ];
  return { record, kind, text: text || components || record.id.split(':').at(-1) || kind, location,
    search: searchKey([kind, text, location, ...aliases, ...(record.pipeNodes ?? [])].join(' ')) };
}
let previewed: ExternalDimensionRecord | null = null;
function preview(row: Row | null) {
  const record = row && !blocked(row.record.id) ? row.record : null;
  if (record === previewed) return;
  previewed = record;
  emit('preview', record);
}
watch([query, expanded, opened, () => props.records, () => props.isolated], () => preview(null));
onBeforeUnmount(() => preview(null));
type Pipe = { total?: number; refno: string; linear: number; angles: number; reference: boolean; rows: Row[] };

const branches = computed(() => {
  const groups = new Map<string, Pipe>();
  for (const record of props.records) {
    const { layout, mbdSubjectRefno: refno } = record;
    if (record.source !== 'mbd' || !refno || !props.subjects.has(refno) || !('lines' in layout)) continue;
    const pipe: Pipe = groups.get(refno) ?? { refno, rows: [], linear: 0, angles: 0, reference: false };
    groups.set(refno, pipe);
    const row = rowFor(record);
    if (!row) continue;
    if (layout.pipe3d === 'dimension') pipe.linear++;
    if (layout.pipe3d === 'angle') pipe.angles++;
    pipe.reference ||= !!layout.tag?.pipeReference;
    pipe.rows.push(row);
  }
  return [...groups.values()];
});

const owners = computed(() => {
  const result = new Map<string, string>();
  for (const pipe of branches.value) for (const row of pipe.rows) result.set(row.record.id, pipe.refno);
  return result;
});
const selectedBranch = computed(() => props.selectedId && owners.value.get(props.selectedId));
watch(selectedBranch, refno => {
  if (refno) opened.value = refno;
}, { immediate: true });
watch(() => props.isolated, refno => {
  if (refno) {
    expanded.value = true;
    opened.value = refno;
  }
});
watch(() => props.subjects, subjects => {
  if (opened.value && !subjects.has(opened.value)) opened.value = null;
});

watch([branchEntry, branches], ([request, pipes]) => {
  if (!request || !pipes.length) return;
  expanded.value = true;
  query.value = '';
  const selected = getGlobalSelectedRefno()?.replace('/', '_');
  const subject = props.isolated ?? pipes.find(p => p.refno === selected)?.refno
    ?? (pipes.length === 1 ? pipes[0]?.refno : undefined);
  if (subject) opened.value = subject;
  branchEntry.value = undefined;
}, { immediate: true });

const matches = computed(() => {
  const needle = searchKey(query.value);
  if (!needle) return branches.value;
  return branches.value.flatMap(pipe => {
    if (searchKey(pipe.refno).includes(needle)) return [pipe];
    const rows = pipe.rows.filter(row => row.search.includes(needle));
    return rows.length ? [{ ...pipe, rows, total: pipe.rows.length }] : [];
  });
});

function blocked(id: string) {
  return props.locationBlocks?.get(id) ?? (hidden.value.has(id) ? '已手动隐藏' : undefined);
}

function state(record: ExternalDimensionRecord) {
  const reasonText = blocked(record.id);
  if (reasonText && !hidden.value.has(record.id)) return reasonText;
  if (hidden.value.has(record.id)) return '已隐藏';
  if (props.isolated && props.isolated !== record.mbdSubjectRefno) return '切换定位';
  const reason = reasons.value.get(record.id);
  if (reason === 'pipe-far') return props.focus?.reason === 'outside' ? '画面外' : '放大查看';
  if (reason === 'pipe-other') return '切换支管';
  if (reason === 'pipe-single') return '切换查看';
  if (reason === 'pipe-outside') return '视野外';
  if (reason === 'short-line') return '视角收起';
  if (reason === 'pipe-density') return '空间不足';
  if (reason === 'pipe-detail') return '按需查看';
  if (reason === 'dense-tag') return '已收纳';
  if (reason === 'overlap') return '避让隐藏';
  if (reason) return '随缩放显示';
  return '定位';
}

const visible = computed(() => {
  const counts = new Map<string, number>();
  for (const layout of props.layouts) {
    const owner = owners.value.get(layout.dimensionId);
    if (owner && layout.primitives?.length && !layout.derived.lodHidden) {
      counts.set(owner, (counts.get(owner) ?? 0) + 1);
    }
  }
  return counts;
});

const folded = computed(() => {
  const counts = new Map<string, number>();
  for (const layout of props.layouts) {
    const reason = layout.derived.lodHidden;
    if (!reason || !['dense-tag', 'short-line', 'pipe-outside', 'pipe-density', 'pipe-detail', 'pipe-single'].includes(reason)
      || hidden.value.has(layout.dimensionId)) continue;
    const refno = owners.value.get(layout.dimensionId);
    if (refno && (!props.isolated || props.isolated === refno)) {
      counts.set(refno, (counts.get(refno) ?? 0) + 1);
    }
  }
  return counts;
});
</script>

<template>
  <section class="pipes" data-testid="mbd-pipes" aria-label="支管标注明细">
    <header>
      <button type="button" class="summary" :aria-expanded="expanded" data-testid="mbd-pipes-toggle"
        @click="expanded = !expanded">
        <span aria-hidden="true">{{ expanded ? '▾' : '▸' }}</span>
        支管明细 · {{ branches.length }} 支
      </button>
      <button v-if="isolated" type="button" data-testid="mbd-pipes-restore"
        @click="emit('isolate', null)">
        恢复全部
      </button>
    </header>
    <p v-if="allHidden" role="status">当前支管标注已全部手动隐藏，请在列表中恢复。</p>
    <div v-else-if="focus" class="focus" data-testid="mbd-pipe-focus" :data-mode="focus.mode">
      <template v-if="focus.reason === 'outside'">
        目标在画面外
        <button type="button" data-testid="mbd-refit" @click="emit('fit')">回到支管</button>
      </template>
      <template v-else-if="focus.mode === 'far'">远景已隐藏标注，放大或从明细定位</template>
      <template v-else-if="focus.mode === 'segment'">
        <span>单项 · {{ focus.subject }}</span>
        <button type="button" data-testid="mbd-return-branch" @click="emit('back')">返回支管</button>
      </template>
      <template v-else>聚焦支管 · {{ focus.subject }}</template>
    </div>
    <p v-if="isolated" role="status">仅显示 {{ isolated }} 的管道标注</p>
    <div v-if="expanded" class="body">
      <input v-model="query" type="search" placeholder="类别、构件号、直段或读数"
        aria-label="搜索支管编号、读数或标牌" @keydown.stop />
      <p v-if="matches.length">按类别、构件号或读数查找，点击定位。</p>
      <p v-else>未找到匹配的支管</p>
      <ul aria-label="支管列表" class="branches">
        <li v-for="pipe in matches" :key="pipe.refno" :data-pipe="pipe.refno">
          <div class="branch">
            <button type="button" class="summary" :aria-expanded="opened === pipe.refno"
              :aria-current="selectedBranch === pipe.refno ? 'true' : undefined"
              @click="opened = opened === pipe.refno ? null : pipe.refno">
              <span aria-hidden="true">{{ opened === pipe.refno ? '▾' : '▸' }}</span>
              <span class="description">
                <span class="number">{{ pipe.refno }}</span>
                <span class="counts">
                  <span>载入 {{ pipe.total ?? pipe.rows.length }} · 可见 {{ visible.get(pipe.refno) ?? 0 }}</span>
                  <span v-if="pipe.linear">{{ pipe.linear }} 尺寸</span>
                  <span v-if="pipe.angles">{{ pipe.angles }} 角度</span>
                  <span v-if="!pipe.linear && pipe.reference">端点参考</span>
                  <span v-if="!pipe.linear && !pipe.angles && !pipe.reference">无尺寸</span>
                  <span v-if="folded.get(pipe.refno)" class="status">收纳 {{ folded.get(pipe.refno) }}</span>
                </span>
              </span>
            </button>
            <button v-if="subjects.size > 1" type="button" :data-isolate="pipe.refno" :disabled="isolated === pipe.refno || !pipe.rows.some(row => !blocked(row.record.id))"
              @click="emit('isolate', pipe.refno)">
              {{ isolated === pipe.refno ? '当前支管' : '只看这支' }}
            </button>
          </div>
          <BranchPorts v-if="opened === pipe.refno && (!isolated || isolated === pipe.refno)"
            :key="pipe.refno" :branch="pipe.refno" />
          <ul v-if="opened === pipe.refno" :aria-label="pipe.refno + ' 标注'">
            <li v-for="row in pipe.rows" :key="row.record.id">
              <button type="button" class="row" :data-pipe-item="row.record.id"
                :disabled="!!blocked(row.record.id)"
                :title="blocked(row.record.id) ?? ('定位 ' + row.text)"
                :aria-label="[row.kind, row.text, row.location, state(row.record), blocked(row.record.id) ? '' : '点击定位'].join(' ')"
                :aria-current="selectedId === row.record.id ? 'true' : undefined" @mouseenter="preview(row)" @mouseleave="preview(null)" @focus="preview(row)"
                @blur="preview(null)" @click="emit('locate', row.record)">
                <span>{{ row.kind }}</span>
                <strong>{{ row.text }}<small v-if="row.location">{{ row.location }}</small></strong>
                <span class="status">{{ state(row.record) }}</span>
              </button>
            </li>
            <li v-if="!pipe.rows.length" class="empty">这支管道只有辅助图元。</li>
          </ul>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.focus { display: flex; align-items: center; justify-content: space-between; padding: 4px 8px;
  color: #075f69; background: #edf8f7; font-size: 12px; }
.focus[data-mode="far"] { background: #f1f5f9; color: #475569; }
.pipes { margin-top: 6px; border: 1px solid #cbd5e1; border-radius: 5px; background: white; }
header, .branch, .summary, .row { display: flex; align-items: center; gap: 6px; }
header, .branch { padding: 2px 6px; }
header .summary { font-weight: 600; color: #075985; }
.summary { flex: 1; text-align: left; min-width: 0; }
.description { min-width: 0; }
.counts { display: flex; flex-wrap: wrap; gap: 2px 8px; font-size: 11px; color: #475569; }
.counts .status { margin-left: 0; }
.number { color: #0c4a6e; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
button { padding: 4px; border-radius: 3px; min-height: 26px; }
button:not(.summary, .row) { color: #0369a1; border: 1px solid #bae6fd; flex-shrink: 0; }
button:hover:not(:disabled), button[aria-current] { background: #e0f2fe; }
button:focus-visible, input:focus-visible { outline: 2px solid #0284c7; outline-offset: -2px; }
button:disabled { color: #64748b; cursor: default; }
p, .empty { margin: 0; padding: 4px 8px; color: #475569; }
input { width: calc(100% - 14px); margin: 4px 7px 6px; border: 1px solid #cbd5e1; border-radius: 4px; padding: 5px; }
ul { list-style: none; margin: 0; padding: 0; }
.branches { max-height: min(36vh, 340px); overflow-y: auto; overscroll-behavior: contain; }
.branches > li { border-top: 1px solid #e2e8f0; }
.row { width: 100%; text-align: left; padding: 5px 10px; background: #f8fafc; }
.row span { flex-shrink: 0; }
.row strong { min-width: 0; }
.row small { display: block; color: #475569; font-size: 11px; font-weight: 400; }
.row strong { overflow-wrap: anywhere; font-weight: 500; font-variant-numeric: tabular-nums; }
.status { color: #075985; margin-left: auto; }
</style>
