<script setup lang="ts">
import { computed, ref } from 'vue';

import { ChevronFirst, ChevronLast, ChevronsDown, ChevronsUp, Link, Pause, Play, StepBack, StepForward, X } from 'lucide-vue-next';

import type { Playback } from '@/composables/useHistoryPlayback';
import type { VersionScrubberState } from '@/composables/useVersionScrubber';

import { formatModelUnitVersionTime } from '@/utils/modelUnitVersionCompare';
import { changeLabels } from '@/utils/versionScrub/historyFilter';

const props = defineProps<{ player: Playback; scrubber: VersionScrubberState; node: string }>();
const emit = defineEmits<{ exit: []; share: [] }>();
const { active, displayed, loading, playing, speed, comparing, error, progress, confirmCount, position, changes } = props.player;
const { cursor, pins } = props.scrubber;
const { versions, filter, matches, current, canReturn, returning } = props.player;
const searching = ref(false);
const targetSession = ref<number | ''>('');
const results = computed(() => {
  const ids = new Set(matches.value.map(row => row.sesno));
  return versions.value.filter(row => ids.has(row.sesno) || row.sesno === pins.value.a || row.sesno === pins.value.b);
});
const frame = computed(() => displayed.value?.manifest);
const compact = ref(false);
const dragging = ref(false);
const end = computed(() => versions.value.length - 1);
const at = computed(() => versions.value[position.value]);
function preview(event: Event) {
  const index = Number((event.target as HTMLInputElement).value);
  const next = versions.value[index]?.sesno;
  if (next === undefined) return;
  cursor.value = next;
  props.player.cursor(next, true);
}
function commit() {
  dragging.value = false;
  if (cursor.value !== null) props.player.cursor(cursor.value, false);
}
function pin(side: 'a' | 'b') {
  props.player.pause();
  props.scrubber.pin(side);
}
</script>

<template>
  <section v-if="active" class="playback" data-testid="history-playback" aria-label="历史回放"
    :data-displayed="frame?.sesno" :data-playing="playing" :data-count="versions.length">
    <div class="row heading">
      <button v-if="canReturn && !comparing" type="button" data-testid="history-back" @click="player.back">返回上级</button>
      <strong>历史回放</strong><span class="node">{{ current?.refno ?? node }}</span>
      <span v-if="returning" role="status">正在读取下级历史…</span>
      <span v-if="frame">会话 {{ frame.sesno }} · {{ frame.units.length }} 个单元</span>
      <span v-if="loading" role="status">{{ progress }}</span>
      <span v-else-if="!comparing && position === end && !dragging && cursor === frame?.sesno" class="last">已到末尾</span>
      <span class="space" />
      <button type="button" data-testid="replay-share" aria-label="复制回放链接" title="复制回放链接" :disabled="!frame || loading" @click="emit('share')"><Link /></button>
      <button type="button" :title="compact ? '展开' : '收起'" @click="compact = !compact">
        <ChevronsUp v-if="compact" /><ChevronsDown v-else />
      </button>
      <button type="button" title="退出回放" data-testid="replay-exit" @click="emit('exit')"><X /></button>
    </div>
    <div v-if="confirmCount" class="row warning" role="status">
      本次需加载 {{ confirmCount }} 个历史单元，后续回放会按需更新。
      <button type="button" data-testid="replay-confirm" @click="player.approve">全部加载</button>
      <button type="button" @click="emit('exit')">取消</button>
    </div>
    <div v-if="error" class="row warning" role="alert">
      {{ error }}
      <button v-if="!comparing" type="button" data-testid="replay-retry" @click="player.retry">重试</button>
    </div>
    <button v-if="comparing" type="button" data-testid="replay-return" @click="player.resume()">返回回放</button>
    <template v-else>
      <div v-if="!compact" class="row detail">
        <span>{{ at?.sessionTime ? formatModelUnitVersionTime(at.sessionTime) : '时间未知' }}</span>
        <span>{{ position + 1 }} / {{ versions.length }}</span>
        <span v-if="cursor !== frame?.sesno">目标会话 {{ cursor }}</span>
        <span v-else-if="frame && !frame.exists">此时节点不存在</span>
        <span v-else-if="frame && !frame.units.length">此时没有交付单元</span>
        <span v-else-if="changes" data-testid="replay-delta">
          相比上帧 <b class="new">新增 {{ changes.added }}</b> · 修改 {{ changes.modified }} · <b class="removed">删除 {{ changes.deleted }}</b>
        </span>
        <span v-if="frame && cursor === frame.sesno && at?.changedNodes" data-testid="replay-records">
          本次保存 {{ at.changedNodes }} 个节点<template v-if="at.metadataNodes"> · 仅属性 {{ at.metadataNodes }}</template>
        </span>
        <span v-if="frame && cursor === frame.sesno" class="note" :title="frame.comment">{{ frame.user }} {{ frame.comment }}</span>
      </div>
      <div v-if="!compact && searching" class="row filter">
        <select v-model="filter.kind" aria-label="变更类型" @change="player.pause">
          <option value="">全部变更</option>
          <option v-for="(label, kind) in changeLabels" :key="kind" :value="kind">{{ label }}</option>
        </select>
        <input v-model="filter.text" type="search" placeholder="类型、名称、参考号或属性名" aria-label="查找历史保存" @input="player.pause" />
        <span>{{ matches.length }} 次匹配</span>
        <select v-model.number="targetSession" aria-label="选择历史保存" data-testid="history-sessions"
          @change="targetSession && player.inspectSession(Number(targetSession)); targetSession = ''">
          <option value="" disabled>选择历史保存</option>
          <option v-for="row in results" :key="row.sesno" :value="row.sesno">
            {{ row.sesno === pins.a ? 'A · ' : row.sesno === pins.b ? 'B · ' : '' }}会话 {{ row.sesno }} · {{ row.changedNodes ?? 0 }} 个节点
          </option>
        </select>
        <button type="button" :disabled="!frame || loading" @click="frame && player.inspectSession(frame.sesno)">本次变更</button>
        <span v-if="!versions.some(row => row.changeKeys?.length)" role="status">此版本表没有逐节点索引，可在历史树中查看本次变更</span>
      </div>
      <input v-if="!compact" type="range" data-testid="replay-track" aria-label="回放会话"
        min="0" :max="Math.max(0, end)" step="1" :value="position" :aria-valuetext="'会话 ' + cursor"
        @pointerdown="player.pause(); dragging = true" @pointercancel="commit" @pointerup="dragging = false" @input="preview" @change="commit" />
      <div class="row transport">
        <button type="button" title="首帧" data-testid="replay-first" :disabled="position <= 0" @click="player.move(0)"><ChevronFirst /></button>
        <button type="button" title="上一帧" data-testid="replay-prev" :disabled="position <= 0" @click="player.move(position - 1)"><StepBack /></button>
        <button type="button" data-testid="replay-play" class="primary" :disabled="(!playing && (loading || !!confirmCount)) || end < 1" @click="player.play">
          <Pause v-if="playing" /><Play v-else />{{ playing ? '暂停' : position === end ? '重播' : '播放' }}
        </button>
        <button type="button" title="下一帧" data-testid="replay-next" :disabled="position >= end" @click="player.move(position + 1)"><StepForward /></button>
        <button type="button" title="末帧" data-testid="replay-last" :disabled="position >= end" @click="player.move(end)"><ChevronLast /></button>
        <select v-model.number="speed" aria-label="播放速度" data-testid="replay-speed">
          <option v-for="rate in [0.5, 1, 2, 4]" :key="rate" :value="rate">{{ rate }}×</option>
        </select>
        <span class="space" />
        <template v-if="!compact">
          <button type="button" :aria-pressed="searching" data-testid="history-filter" @click="player.pause(); searching = !searching">筛选保存</button>
          <button v-for="side in ['a','b'] as const" :key="side" type="button" :data-testid="'replay-pin-' + side"
            :disabled="loading || cursor !== frame?.sesno" @click="pin(side)">
            {{ side.toUpperCase() }} {{ pins[side] ?? '＋' }}
          </button>
          <button type="button" data-testid="replay-compare" :disabled="!pins.a || !pins.b || loading || !frame" @click="player.compare">对比</button>
        </template>
      </div>
    </template>
  </section>
</template>

<style scoped>
.playback { pointer-events:auto; width:min(100%,820px); margin:auto; padding:9px 12px; border:1px solid hsl(var(--border)); border-radius:8px; background:hsl(var(--background) / .97); color:hsl(var(--foreground)); font-size:12px; font-variant-numeric:tabular-nums; box-shadow:0 4px 20px #0c20332b }
.row { display:flex; align-items:center; gap:4px 7px; flex-wrap:wrap }
.space { flex:1 }
.filter { padding:6px 0 }
.filter input,.filter select { min-width:0; max-width:100%; padding:5px 7px; border:1px solid hsl(var(--border)); border-radius:5px; color:inherit; background:hsl(var(--background)) }
.filter input { flex:1 1 180px }
.node,.note { max-width:45%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.note,.detail { color:hsl(var(--muted-foreground)) }
.new { color:#088468 }
.removed { color:#d44164 }
.warning { margin:5px 0; color:hsl(var(--foreground)); overflow-wrap:anywhere }
button,select { display:inline-flex; align-items:center; justify-content:center; border-radius:4px; padding:4px 6px; min-height:27px; gap:3px; cursor:pointer; font-size:12px; background:hsl(var(--muted)); color:inherit }
button:hover:enabled { color:#0073cb; background:#e3f1ff }
button:disabled { opacity:.45; cursor:default }
button.primary { background:#0866bf; color:white; padding-inline:10px }
svg { width:15px; height:15px }
input { width:100%; accent-color:#0866bf; cursor:ew-resize; height:20px; margin:2px 0 }
.transport { gap:3px }
.heading { gap:3px }
.heading button { background:transparent; padding:4px }
.playback { container-type:inline-size }
@container (max-width:440px) {
  .last { display:none }
  .heading .node { max-width:86px }
  .transport button,.transport select { padding-inline:4px }
  .heading span[role=status] { order:5; width:100% }
}
@container (max-width:320px) {
  .heading .node { display:none }
  .transport .space { flex-basis:100%; height:0 }
}
</style>
