<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';

import { ChevronRight, Search } from 'lucide-vue-next';

import type { HistoryTreeFrame } from '@/composables/historyTreeFrame';
import type { HistoryTree, HistoryTreeChange, HistoryTreeNode, ModelAttributeDiff } from '@/model-source/ports';

import { useSelectionStore } from '@/composables/useSelectionStore';
import { modelVersionAttributesToUiAttr } from '@/model-source';
import { readHistoryAttributes } from '@/utils/historyAttributes';
import { changeLabels as labels, matchesRecord } from '@/utils/versionScrub/historyFilter';

const props = defineProps<{ frame: HistoryTreeFrame }>();
const selection = useSelectionStore();
const tree = shallowRef<HistoryTree | null>(null);
const loadingBranches = ref(new Set<string>());
const branchError = ref('');
let expandRequest: AbortController | undefined;
const loadedParents = new Set<string>();
let retryBranch: (() => void) | undefined;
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
const kind = ref<HistoryTreeChange['kind'] | ''>('');
const indexed = computed(() => new Map(props.frame.keys?.map(item => [item.refno, item])));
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
  return matchesRecord(indexed.value.get(item.refno) ?? item, filter.value);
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
    out.push({ node, depth, branch: !!list?.length || !!node.hasChildren, open });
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
  (!onlyMetadata.value || change.kind === 'metadata') && (!kind.value || kind.value === change.kind)
    && matchesRecord(indexed.value.get(change.refno) ?? change, query.value)));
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
watch([query, tab, onlyMetadata, kind], () => {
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
async function fetchBranch(id?: string) {
  const initial = tree.value;
  const { source, manifest } = props.frame;
  if (!initial || (!initial.totalNodes && !initial.preview) || !source.historyTree || (id && loadedParents.has(id))) return;
  const req = { dbnum: manifest.dbnum, refno: manifest.refno, sesno: manifest.sesno, revision: manifest.revision };
  const signal = expandRequest?.signal;
  if (!signal || signal.aborted || loadingBranches.value.has(id ?? '')) return;
  loadingBranches.value.add(id ?? '');
  branchError.value = '';
  try {
    if (!id) {
      const complete = await source.historyTree(req, signal);
      if (signal.aborted) return;
      if ((!initial.preview && complete.nodes.length !== initial.totalNodes) || complete.revision !== req.revision
        || complete.sesno !== req.sesno || complete.refno !== req.refno || complete.dbnum !== req.dbnum) {
        throw new Error('补全历史层级时数据版本已改变');
      }
      tree.value = complete;
      await nextTick();
      if (!signal.aborted) reveal(selected.value);
      return;
    }
    const level = initial.preview ? await source.historyLevel?.({ ...req, parentRefno: id }, signal) : null;
    if (signal.aborted) return;
    const list = level?.nodes.slice(1) ?? await source.historyChildren?.(req, id, signal);
    const current = tree.value;
    if (signal.aborted || !current || (!current.totalNodes && !current.preview)) return;
    if (!list || (level && (level.dbnum !== req.dbnum || level.sesno !== req.sesno || level.revision !== req.revision
      || level.refno !== req.refno))) throw new Error('历史子级与当前保存不一致');
    const known = new Map(current.nodes.map(node => [node.refno, node]));
    const children = new Set<string>();
    for (const row of list) {
      const old = known.get(row.refno);
      if (row.parent !== id || children.has(row.refno) || (old && old.parent !== id)) throw new Error('历史子节点与父级不一致');
      children.add(row.refno);
      known.set(row.refno, row);
    }
    if (known.size > (current.totalNodes ?? 200_000) || current.nodes.some(n => n.parent === id && !children.has(n.refno))) {
      throw new Error('历史子节点数量不一致');
    }
    loadedParents.add(id);
    tree.value = { ...current, nodes: [...known.values()] };
  } catch (cause) {
    if (signal.aborted) return;
    branchError.value = cause instanceof Error ? cause.message : '层级读取失败';
    retryBranch = () => { void fetchBranch(id); };
  } finally {
    if (!signal.aborted) loadingBranches.value.delete(id ?? '');
  }
}
function toggle(id: string) {
  if (expanded.value.has(id)) expanded.value.delete(id);
  else { expanded.value.add(id); void fetchBranch(id); }
}
watch([filter, tab], ([value, current]) => {
  if (current === 'tree' && value) void fetchBranch();
});
function pin(node: HistoryTreeNode, label: '浏览' | 'A' = '浏览') {
  const { manifest, source } = props.frame;
  const { dbnum, sesno, revision } = node.sourcePin ?? manifest;
  const { refno } = node;
  pinned = refno;
  selection.setSelectedRefnoAtVersion(refno, {
    sesno, dbnum, label, manifestRevision: revision, unitRefno: node.unit ?? manifest.refno,
    load: async signal => modelVersionAttributesToUiAttr(refno,
      await readHistoryAttributes(source, { dbnum, sesno, refno, manifestRevision: revision }, signal)),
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
  if (id && !nodes.value.has(id) && tree.value?.totalNodes) void fetchBranch();
  reveal(id);
});

async function load() {
  const oldPreview = tree.value?.preview && tree.value.refno === props.frame.manifest.refno
    && tree.value.sesno === session.value && tree.value.revision === props.frame.manifest.revision ? tree.value : null;
  request?.abort();
  expandRequest?.abort();
  expandRequest = new AbortController();
  loadingBranches.value.clear();
  loadedParents.clear();
  branchError.value = '';
  retryBranch = undefined;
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
    kind.value = '';
    tab.value = 'tree';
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
    // Preserve already expanded paths outside the first complete page.
    // Only same-session, same-revision rows may survive the handover.
    if (oldPreview && value.totalNodes && !value.preview) {
      const merged = new Map(value.nodes.map(n => [n.refno, n]));
      for (const node of oldPreview.nodes) {
        const existing = merged.get(node.refno);
        if (existing && (existing.parent !== node.parent || existing.unit !== node.unit
          || existing.sourcePin?.revision !== node.sourcePin?.revision || existing.sourcePin?.sesno !== node.sourcePin?.sesno)) {
          throw new Error('预览层级和完整历史归属不一致');
        }
        if (!existing) merged.set(node.refno, node);
      }
      if (merged.size > value.totalNodes) throw new Error('预览层级节点超过历史总数');
      tree.value = { ...value, nodes: [...merged.values()] };
    } else tree.value = value;
    if (value.preview) {
      loadedParents.add(refno);
      if (filter.value) void fetchBranch();
    }
    if (value.totalNodes) {
      if (filter.value || props.frame.focus || (selected.value && !nodes.value.has(selected.value))) {
        await fetchBranch();
        if (controller.signal.aborted) return;
      } else {
        // A prefix may end in the middle of a child list. Query only
        // expanded parents that are not known to be complete.
        for (const parent of expanded.value) {
          if (nodes.value.get(parent)?.hasChildren) void fetchBranch(parent);
        }
      }
    }
    if (props.frame.inspect) {
      tab.value = 'changes';
      query.value = '';
      onlyMetadata.value = false;
      kind.value = '';
      scrollTop();
    }
    const focus = props.frame.focus;
    if (focus && focus.sesno === sesno) {
      tab.value = 'tree';
      query.value = '';
      const match = nodes.value.get(focus.refno) ?? nodes.value.get(focus.parent ?? '');
      if (match) { pin(match, 'A'); reveal(match.refno); }
    }
    if (firstFrame && !value.preview && !value.totalNodes && value.nodes.length <= 24) {
      for (const node of value.nodes) expanded.value.add(node.refno);
    }
    const currentPin = selection.selectedVersionPin.value;
    // A picked mesh can disappear from this scope while it still exists elsewhere.
    const id = selected.value ?? pinned;
    if (id && (pinned === id || currentPin?.label === '浏览')) {
      const row = nodes.value.get(id);
      if (!row && !tree.value?.totalNodes && !tree.value?.preview) { pinned = undefined; selection.clearSelection(); }
      else if (row && currentPin?.sesno !== (row.sourcePin?.sesno ?? sesno)) pin(row);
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
onBeforeUnmount(() => {
  request?.abort(); detailRequest?.abort(); expandRequest?.abort(); observer?.disconnect();
  const own = selection.selectedVersionPin.value;
  const expected = pinned ? nodes.value.get(pinned)?.sourcePin?.sesno ?? session.value : null;
  if (pinned && selected.value === pinned && own?.sesno === expected && (own.label === '浏览' || own.label === 'A')) selection.clearSelection();
});

async function inspect(change: HistoryTreeChange) {
  props.frame.pause();
  const previous = tree.value?.previous;
  const closing = openChange.value === change.refno;
  clearDetails();
  if (closing || previous == null) return;
  openChange.value = change.refno;
  const row = nodes.value.get(change.refno);
  if (row) pin(row);
  else if (tree.value?.totalNodes && !['deleted', 'left'].includes(change.kind)) {
    pin({ ...change, parent: change.afterOwner, unit: null });
  }
  else { pinned = undefined; selection.clearSelection(); }
  const controller = new AbortController();
  detailRequest = controller;
  const { source, manifest } = props.frame;
  const { dbnum, sesno, revision } = change.sourcePin ?? manifest;
  const from = change.previousPin?.sesno ?? previous;
  try {
    if (from === sesno) {
      detailError.value = '两侧对应同一次库内保存，只有范围归属发生变化';
      return;
    }
    const result = await source.attributeDiff(dbnum, change.refno, from, sesno, {
      signal: controller.signal, manifestRevision: revision,
    });
    if (controller.signal.aborted) return;
    if (result.dbnum !== dbnum || result.refno !== change.refno || result.a !== from || result.b !== sesno) {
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
    :data-preview="frame.tree?.preview ? session : undefined" :data-loaded="frame.tree?.preview ? undefined : tree?.sesno" aria-label="历史模型树" @wheel.stop @mousedown.stop>
    <header>
      <div class="title"><strong>历史模型树</strong><span>会话 {{ session }}{{ frame.tree?.preview ? ' · 层级预览' : '' }}</span></div>
      <div class="tabs">
        <button type="button" :aria-pressed="tab === 'tree'" @click="tab = 'tree'">
          层级{{ tree?.preview ? ' · 已读 ' + tree.nodes.length : tree ? ' ' + (tree.totalNodes ?? tree.nodes.length) : '' }}
        </button>
        <button type="button" data-testid="tree-changes" :disabled="!!tree?.preview" :aria-pressed="tab === 'changes'" @click="tab = 'changes'">
          本次变更{{ tree?.preview ? ' · 待读取' : tree ? ' ' + tree.changes.length : '' }}
        </button>
      </div>
      <label class="search"><Search :size="14" /><input v-model="query" type="search" placeholder="名称、类型、参考号或变更属性名" aria-label="搜索历史节点" /></label>
    </header>
    <div v-if="branchError" class="empty" role="alert">
      {{ branchError }}<button type="button" @click="retryBranch?.()">重试</button>
    </div>
    <div v-if="loadingBranches.size" class="pair" role="status">正在读取历史子节点…</div>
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
              <button class="name" :data-testid="'history-select-' + node.refno" type="button" :title="[node.noun, node.name, node.refno].filter(Boolean).join(' · ')" @click="select(node)">
                <small>{{ node.noun }}</small><span>{{ node.name || node.refno }}</span>
              </button>
              <button v-if="frame.drill && node.refno !== frame.manifest.refno" type="button" class="drill"
                :data-testid="'history-drill-' + node.refno" :aria-label="'查看 ' + node.refno + ' 的完整历史'" @click="frame.drill(node)">
                历史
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
          <select v-model="kind" aria-label="筛选本次变更" @change="onlyMetadata = false">
            <option value="">全部类型</option>
            <option v-for="(label, key) in labels" :key="key" :value="key">{{ label }}</option>
          </select>
          <label><input v-model="onlyMetadata" type="checkbox" data-testid="history-metadata-only" @change="kind = ''" />仅属性 {{ metadataCount }}</label>
        </div>
        <p v-if="!filteredChanges.length" class="empty">{{ filter || onlyMetadata ? '没有匹配变更' : '本次保存没有直接修改子树记录' }}</p>
        <div v-for="change in filteredChanges.slice(0, changeLimit)" :key="change.refno" class="change">
          <button type="button" :data-testid="'history-change-' + change.refno" :aria-expanded="openChange === change.refno" @click="inspect(change)">
            <b :class="change.kind">{{ labels[change.kind] }}</b>
            <span>{{ change.name || change.noun }}<small>{{ change.noun }} · {{ change.refno }}</small></span>
          </button>
          <div v-if="openChange === change.refno" class="detail" data-testid="history-change-detail">
            <p v-if="change.beforeOwner !== change.afterOwner">所属节点 {{ change.beforeOwner ?? '无' }} → {{ change.afterOwner ?? '无' }}</p>
            <button v-if="frame.previousSide && tree.previous && ['deleted', 'left'].includes(change.kind)"
              type="button" class="drill" data-testid="history-previous-side"
              @click="frame.previousSide(tree.previous, change.refno, change.beforeOwner)">
              回到会话 {{ tree.previous }}，定位 A 侧
            </button>
            <p v-if="detailError" role="alert">
              {{ detailError }}
              <button type="button" @click="clearDetails(); inspect(change)">重试</button>
            </p>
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
.drill,.change button.drill { color:#1264ac; padding:4px 6px; flex:none; }
.pair select { border:1px solid #cfdce5; padding:3px; border-radius:4px; background:#fff; }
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
