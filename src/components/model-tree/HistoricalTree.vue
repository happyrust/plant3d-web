<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';

import { ChevronRight, Search } from 'lucide-vue-next';

import type { HistoryTreeFrame } from '@/composables/historyTreeFrame';
import type { HistoryTree, HistoryTreeChange, HistoryTreeNode, ModelAttributeDiff } from '@/model-source/ports';

import { useSelectionStore } from '@/composables/useSelectionStore';
import { modelVersionAttributesToUiAttr } from '@/model-source';
import { readHistoryAttributes } from '@/utils/historyAttributes';

const props = defineProps<{ frame: HistoryTreeFrame }>();
const selection = useSelectionStore();
const tree = shallowRef<HistoryTree | null>(null);
const query = ref('');
const tab = ref<'tree' | 'changes'>('tree');
const expanded = ref(new Set<string>());
const error = ref('');
const details = shallowRef<ModelAttributeDiff | null>(null);
const detailError = ref('');
const openChange = ref('');
const scroll = ref<HTMLElement>();
const offset = ref(0);
const rowSize = 32;
const viewportHeight = ref(600);
const labels: Record<HistoryTreeChange['kind'], string> = {
  added: '新增', deleted: '删除', entered: '迁入', left: '迁出', reparented: '改挂', modified: '修改', metadata: '仅属性',
};
const session = computed(() => props.frame.manifest.sesno);
const selected = computed(() => selection.selectedRefno.value);
const nodes = computed(() => new Map(tree.value?.nodes.map(node => [node.refno, node])));
const changes = computed(() => new Map(tree.value?.changes.map(change => [change.refno, change])));
const children = computed(() => {
  const map = new Map<string, HistoryTreeNode[]>();
  for (const node of tree.value?.nodes ?? []) {
    const id = node.parent ?? '';
    if (!map.has(id)) map.set(id, []);
    map.get(id)!.push(node);
  }
  return map;
});
const filter = computed(() => query.value.trim().toLowerCase().replace(/^=/, '').replace(/^(\d+)\//, '$1_'));
function matches(item: { refno: string; noun: string; name: string | null }) {
  return !filter.value || [item.refno, item.name, item.noun].some(v => v?.toLowerCase().includes(filter.value));
}
const rows = computed(() => {
  const keep = new Set<string>();
  if (filter.value) {
    for (const node of nodes.value.values()) {
      if (!matches(node)) continue;
      let current: HistoryTreeNode | undefined = node;
      while (current && !keep.has(current.refno)) {
        keep.add(current.refno);
        current = current.parent ? nodes.value.get(current.parent) : undefined;
      }
    }
  }
  const out: { node: HistoryTreeNode; depth: number; branch: boolean; open: boolean }[] = [];
  const pending = (children.value.get('') ?? []).map(node => ({ node, depth: 0 }));
  while (pending.length) {
    const { node, depth } = pending.pop()!;
    if (filter.value && !keep.has(node.refno)) continue;
    const list = children.value.get(node.refno);
    const open = !!filter.value || expanded.value.has(node.refno);
    out.push({ node, depth, branch: !!list?.length, open });
    if (list && open) {
      for (let i = list.length - 1; i >= 0; i--) pending.push({ node: list[i]!, depth: depth + 1 });
    }
  }
  return out;
});
const first = computed(() => Math.max(0, Math.floor(offset.value / rowSize) - 5));
const visible = computed(() => rows.value.slice(first.value, first.value + Math.ceil(viewportHeight.value / rowSize) + 12));
const onlyMetadata = ref(false);
const metadataCount = computed(() => tree.value?.changes.filter(c => c.kind === 'metadata').length ?? 0);
const filteredChanges = computed(() => (tree.value?.changes ?? []).filter(change =>
  (!onlyMetadata.value || change.kind === 'metadata') && matches(change)));
const changeLimit = ref(60);
let request: AbortController | undefined;
let detailRequest: AbortController | undefined;
let pinned: string | undefined;
let initializedRoot = '';
let observer: ResizeObserver | undefined;

function clearDetails() {
  detailRequest?.abort();
  details.value = null;
  detailError.value = '';
  openChange.value = '';
}
function scrollTop() {
  offset.value = 0;
  if (scroll.value) scroll.value.scrollTop = 0;
  changeLimit.value = 60;
}
watch([query, tab, onlyMetadata], () => {
  scrollTop();
  if (openChange.value && (tab.value !== 'changes' || !filteredChanges.value.some(c => c.refno === openChange.value))) clearDetails();
});
watch(scroll, el => {
  observer?.disconnect();
  if (!el) return;
  viewportHeight.value = el.clientHeight || 600;
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => { viewportHeight.value = el.clientHeight; });
    observer.observe(el);
  }
});
function toggle(id: string) {
  if (expanded.value.has(id)) expanded.value.delete(id);
  else expanded.value.add(id);
}
function pin(node: HistoryTreeNode) {
  const { manifest, source } = props.frame;
  const { dbnum, sesno } = manifest;
  const { refno } = node;
  pinned = refno;
  selection.setSelectedRefnoAtVersion(refno, {
    sesno, dbnum, label: '浏览', manifestRevision: manifest.revision, unitRefno: node.unit ?? manifest.refno,
    load: async signal => modelVersionAttributesToUiAttr(refno,
      await readHistoryAttributes(source, { dbnum, sesno, refno, manifestRevision: manifest.revision }, signal)),
  });
}
function select(node: HistoryTreeNode) {
  props.frame.pause();
  pin(node);
}
function reveal(id: string | null) {
  if (!id || !nodes.value.has(id)) return;
  let parent = nodes.value.get(id)?.parent;
  while (parent) {
    expanded.value.add(parent);
    parent = nodes.value.get(parent)?.parent;
  }
  void nextTick(() => {
    const el = scroll.value;
    if (!el || tab.value !== 'tree') return;
    const index = rows.value.findIndex(r => r.node.refno === id);
    if (index < 0) return;
    const y = index * rowSize;
    if (y < el.scrollTop || y + rowSize > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, y - el.clientHeight / 2);
      offset.value = el.scrollTop;
    }
  });
}
watch(selected, id => {
  if (id !== pinned) pinned = undefined;
  reveal(id);
});

async function load() {
  request?.abort();
  clearDetails();
  tree.value = null;
  error.value = '';
  const controller = new AbortController();
  request = controller;
  const { source, manifest } = props.frame;
  const { dbnum, refno, sesno, revision } = manifest;
  const root = [dbnum, refno, revision].join(':');
  const firstFrame = initializedRoot !== root;
  if (firstFrame) {
    query.value = '';
    onlyMetadata.value = false;
    pinned = undefined;
    expanded.value.clear();
    scrollTop();
    initializedRoot = root;
    expanded.value.add(refno);
  }
  try {
    if (!props.frame.tree && !source.historyTree) throw new Error('当前服务不支持历史层级');
    const value = props.frame.tree ?? await source.historyTree!({ dbnum, refno, sesno, revision }, controller.signal);
    if (controller.signal.aborted) return;
    if (value.sesno !== sesno || value.revision !== revision || value.refno !== refno
      || value.dbnum !== dbnum || !!value.nodes.length !== manifest.exists) throw new Error('历史层级与已显示会话不一致');
    tree.value = value;
    if (firstFrame && value.nodes.length <= 24) {
      for (const node of value.nodes) expanded.value.add(node.refno);
    }
    const currentPin = selection.selectedVersionPin.value;
    // A picked mesh can disappear from this scope while it still exists elsewhere.
    const id = selected.value ?? pinned;
    if (id && (pinned === id || currentPin?.label === '浏览')) {
      const row = nodes.value.get(id);
      if (!row) { pinned = undefined; selection.clearSelection(); }
      else if (currentPin?.sesno !== sesno) pin(row);
    }
    await nextTick();
    if (controller.signal.aborted || !scroll.value) return;
    scroll.value.scrollTop = Math.min(offset.value, Math.max(0, scroll.value.scrollHeight - scroll.value.clientHeight));
    offset.value = scroll.value.scrollTop;
    reveal(selected.value);
  } catch (cause) {
    if (!controller.signal.aborted) {
      error.value = cause instanceof Error ? cause.message : '历史层级加载失败';
      if (pinned && selection.selectedVersionPin.value?.sesno !== sesno) selection.clearSelection();
    }
  }
}
watch(() => props.frame, () => { void load(); }, { immediate: true, flush: 'sync' });
onBeforeUnmount(() => { request?.abort(); detailRequest?.abort(); observer?.disconnect(); });

async function inspect(change: HistoryTreeChange) {
  props.frame.pause();
  const previous = tree.value?.previous;
  const closing = openChange.value === change.refno;
  clearDetails();
  if (closing || previous == null) return;
  openChange.value = change.refno;
  const row = nodes.value.get(change.refno);
  if (row) pin(row);
  else { pinned = undefined; selection.clearSelection(); }
  const controller = new AbortController();
  detailRequest = controller;
  const { source, manifest: { dbnum, sesno } } = props.frame;
  try {
    const result = await source.attributeDiff(dbnum, change.refno, previous, sesno, {
      signal: controller.signal, manifestRevision: props.frame.manifest.revision,
    });
    if (controller.signal.aborted) return;
    if (result.dbnum !== dbnum || result.refno !== change.refno || result.a !== previous || result.b !== sesno) {
      throw new Error('属性差异与所选会话不符');
    }
    details.value = result;
  } catch (cause) {
    if (!controller.signal.aborted) detailError.value = cause instanceof Error ? cause.message : '属性读取失败';
  }
}
</script>

<template>
  <section class="historical-tree" data-testid="history-tree" :data-session="session"
    :data-loaded="tree?.sesno" aria-label="历史模型树" @wheel.stop @mousedown.stop>
    <header>
      <div class="title"><strong>历史模型树</strong><span>会话 {{ session }}</span></div>
      <div class="tabs">
        <button type="button" :aria-pressed="tab === 'tree'" @click="tab = 'tree'">
          层级{{ tree ? ' ' + tree.nodes.length : '' }}
        </button>
        <button type="button" data-testid="tree-changes" :aria-pressed="tab === 'changes'" @click="tab = 'changes'">
          本次变更{{ tree ? ' ' + tree.changes.length : '' }}
        </button>
      </div>
      <label class="search"><Search :size="14" /><input v-model="query" type="search" placeholder="名称、类型或参考号" aria-label="搜索历史节点" /></label>
    </header>
    <div v-if="error" class="empty" role="alert">
      {{ error }}<button type="button" @click="load">重试</button>
    </div>
    <div v-else-if="!tree" class="empty" role="status">正在读取会话 {{ session }} 的层级…</div>
    <template v-else-if="tab === 'tree'">
      <div v-if="!tree.nodes.length" class="empty">此时节点不存在</div>
      <div v-else-if="!rows.length" class="empty">没有匹配节点</div>
      <div v-else ref="scroll" class="listing" @scroll="offset = ($event.target as HTMLElement).scrollTop">
        <div :style="{ height: rows.length * rowSize + 'px' }">
          <div :style="{ transform: 'translateY(' + first * rowSize + 'px)' }">
            <div v-for="{ node, depth, branch, open } in visible" :key="node.refno" class="node"
              :class="selected === node.refno ? 'selected' : ''" :style="{ paddingLeft: Math.min(8, depth) * 12 + 'px' }"
              :data-refno="node.refno" :data-parent="node.parent" :data-testid="'history-node-' + node.refno">
              <button v-if="branch" type="button" class="toggle" :aria-expanded="open" :disabled="!!filter"
                :aria-label="(open ? '折叠 ' : '展开 ') + node.refno" @click="toggle(node.refno)">
                <ChevronRight :size="14" :class="open ? 'open' : ''" />
              </button>
              <span v-else class="spacer" />
              <button class="name" type="button" :title="[node.noun, node.name, node.refno].filter(Boolean).join(' · ')" @click="select(node)">
                <small>{{ node.noun }}</small><span>{{ node.name || node.refno }}</span>
              </button>
              <b v-if="changes.has(node.refno)" :class="changes.get(node.refno)?.kind">{{ labels[changes.get(node.refno)!.kind] }}</b>
            </div>
          </div>
        </div>
      </div>
    </template>
    <div v-else ref="scroll" class="listing" data-testid="history-changes">
      <div v-if="tree.previous === null" class="empty">首个可用会话，没有更早的保存记录</div>
      <template v-else>
        <div class="pair">
          <span>会话 {{ tree.previous }} → {{ session }} · {{ filteredChanges.length }} 个节点</span>
          <label><input v-model="onlyMetadata" type="checkbox" data-testid="history-metadata-only" />仅属性 {{ metadataCount }}</label>
        </div>
        <p v-if="!filteredChanges.length" class="empty">{{ filter || onlyMetadata ? '没有匹配变更' : '本次保存没有直接修改子树记录' }}</p>
        <div v-for="change in filteredChanges.slice(0, changeLimit)" :key="change.refno" class="change">
          <button type="button" :data-testid="'history-change-' + change.refno" :aria-expanded="openChange === change.refno" @click="inspect(change)">
            <b :class="change.kind">{{ labels[change.kind] }}</b>
            <span>{{ change.name || change.noun }}<small>{{ change.noun }} · {{ change.refno }}</small></span>
          </button>
          <div v-if="openChange === change.refno" class="detail" data-testid="history-change-detail">
            <p v-if="change.beforeOwner !== change.afterOwner">所属节点 {{ change.beforeOwner ?? '无' }} → {{ change.afterOwner ?? '无' }}</p>
            <p v-if="detailError" role="alert">{{ detailError }}</p>
            <p v-else-if="!details">正在读取属性…</p>
            <template v-else>
              <p v-if="details.attributesUnavailable">{{ details.attributesUnavailable }}</p>
              <div v-if="details.members" class="members">
                <div v-if="details.members.added.length">新增成员 {{ details.members.added.join('、') }}</div>
                <div v-if="details.members.removed.length">移除成员 {{ details.members.removed.join('、') }}</div>
                <div v-if="details.members.reordered">成员顺序已变更</div>
              </div>
              <p v-if="!details.changedCount && !details.attributesUnavailable">没有直接属性差异</p>
              <div v-for="field in details.changes" :key="field.name" class="field">
                <strong>{{ field.name }}{{ field.stamp ? ' · 系统记录' : '' }}</strong>
                <div><del>{{ field.before ?? '未设置' }}</del> → <ins>{{ field.after ?? '未设置' }}</ins></div>
              </div>
            </template>
          </div>
        </div>
        <button v-if="changeLimit < filteredChanges.length" class="more" type="button" @click="changeLimit += 60">显示更多变更</button>
      </template>
    </div>
  </section>
</template>

<style scoped>
.historical-tree { display:flex; flex-direction:column; height:100%; min-height:0; color:#263d50; background:#fff; font-size:12px; }
header { padding:10px 9px 8px; border-bottom:1px solid #dce5ec; display:grid; gap:9px; }
.title,.node,.name,.change button,.search { display:flex; align-items:center; gap:5px; min-width:0; }
.title { justify-content:space-between; font-size:13px; }
.title span { color:#1767a7; font-size:12px; }
button { cursor:pointer; color:inherit; font:inherit; border:0; background:none; }
button:focus-visible,input:focus-visible { outline:2px solid #2184db; outline-offset:-2px; }
.tabs { display:grid; grid-template-columns:1fr 1fr; gap:3px; background:#eef3f8; padding:3px; border-radius:6px; }
.tabs button { padding:5px 1px; border-radius:4px; }
.tabs [aria-pressed=true] { background:white; color:#0762a8; box-shadow:0 1px 3px #13345b20; font-weight:600; }
.search { padding:5px 7px; border:1px solid #cfdce5; border-radius:5px; color:#708496; }
.search input { background:transparent; width:100%; min-width:0; color:#263d50; }
.listing { flex:1; overflow:auto; min-height:0; overscroll-behavior:contain; }
.empty,.pair { padding:12px; color:#64778b; line-height:1.6; overflow-wrap:anywhere; }
.empty button,.more { display:block; color:#1264ac; padding:6px; }
.node { height:32px; gap:1px; border-bottom:1px solid #f0f4f7; padding-right:6px; }
.node:hover,.change button:hover { background:#f1f7fa; }
.node.selected,.change button[aria-expanded=true] { background:#deefff; }
.toggle,.spacer { width:19px; flex:none; display:flex; justify-content:center; padding:0; }
.toggle { height:28px; }
.open { transform:rotate(90deg); }
.name { min-height:30px; flex:1; text-align:left; padding:0; }
.name span,.change button span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
small { font-size:10px; color:#64778b; }
b { color:#92520a; font-weight:500; background:#fff2d8; border-radius:4px; padding:1px 4px; font-size:11px; white-space:nowrap; }
b.added,b.entered { color:#08634c; background:#def6eb; }
b.deleted,b.left { color:#a92f36; background:#ffeaec; }
b.reparented,b.metadata { color:#405b93; background:#e6edff; }
.pair label { display:flex; align-items:center; gap:4px; cursor:pointer; white-space:nowrap; }
.pair { display:flex; flex-wrap:wrap; justify-content:space-between; gap:3px; position:sticky; top:0; padding:7px 10px; background:#f6f9fc; border-bottom:1px solid #dce5ec; z-index:1; }
.change { border-bottom:1px solid #e4ebf1; }
.change button { width:100%; text-align:left; padding:7px 10px; gap:8px; }
.change small { display:block; margin-top:2px; }
.detail { background:#f7fafd; padding:3px 10px 9px; overflow-wrap:anywhere; }
.detail p,.members { padding:6px 0; margin:0; }
.field { padding:6px 0; line-height:1.6; border-top:1px solid #e0e9f1; }
del { color:#91424a; text-decoration:none; }
ins { color:#146548; text-decoration:none; }
</style>
