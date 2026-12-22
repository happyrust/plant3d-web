<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';

import { CalendarClock, Check, ChevronDown, Eye, EyeOff, GitCompare, Link, PinOff } from 'lucide-vue-next';

import { impactLabel } from './nodeVersionPanelFormat';

import type { VersionScrubberState } from '@/composables/useVersionScrubber';
import type { ModelNodeDiffScope, ModelVersionImpactKind } from '@/model-source';
import type { LaidTick, TickCluster } from '@/utils/versionScrub/tickLayout';

import { modelOperationError } from '@/utils/modelOperationError';
import { formatModelUnitVersionTime } from '@/utils/modelUnitVersionCompare';
import { isGeometryChange } from '@/utils/versionScrub/cursorNav';

/**
 * 版本时间轴（spec `model-version-timeline-scrub`，tasks.md 15.1）。
 *
 * 只画与发事件：游标吸附 / 方向键 / 点击簇 / 缩放 / 钉 / 时间点解析都在 `useVersionScrubber`，
 * 这里负责把它算好的 `layout` 画成 SVG，并把指针、键盘、滚轮翻译成那几个方法。
 *
 * 「与上一版比 / 与最新比 / 复制链接 / 只看几何变的」仍留在 `NodeVersionTimeline.vue`（它们与纵向列表同排），
 * 这里只放轴自己的按钮：浏览 / 退出浏览 / 设为 A / 设为 B / 对比 A / B / 清除选择。
 */

const props = defineProps<{
  scrubber: VersionScrubberState;
  /** 轴宽（像素）；父组件用 `ResizeObserver` 喂 `useVersionScrubber` 的 `width`，这里只画 */
  width: number;
  scope: ModelNodeDiffScope;
  /** 版本表请求失败：轴区域显示错误码与消息 + 「重试」（Requirement 1.12） */
  tableError: { code: string; message: string } | null;
  /** 每个刻度的加载 / 失败标记（Requirement 3.12、4.9） */
  tickStatus: ReadonlyMap<number, 'loading' | 'failed'>;
  /** 「只看几何变的」：勾上后没有几何变化版本时轴要报「没有可浏览的版本」（Requirement 2.11） */
  geometryOnly: boolean;
  browsing: boolean;
  replay?: boolean;
  /** 服务端没有实时历史查询：底部提示条（Requirement 10.1） */
  legacyFallback: boolean;
  shareStatus: 'idle' | 'copied' | 'address';
}>();

const emit = defineEmits<{
  retryTable: [];
  retryTick: [sesno: number];
  enterBrowse: [];
  enterReplay: [];
  exitBrowse: [];
  compare: [];
  copyLink: [];
  /** 轴容器宽度变化：父组件写进传给 `useVersionScrubber` 的 `width` */
  resize: [width: number];
}>();

const showTools = ref(false);
const trackEl = ref<HTMLElement | null>(null);
const hover = ref<{ x: number; lines: string[] } | null>(null);
// 按轴上位置等比例对齐提示框，首尾两端也能显示完整。
const hoverStyle = computed(() => {
  const percent = Math.min(100, Math.max(0, ((hover.value?.x ?? 0) / Math.max(1, props.width)) * 100));
  return { left: `${percent}%`, transform: `translateX(-${percent}%)` };
});
const dragging = ref<'cursor' | 'a' | 'b' | null>(null);

/** `impact_kind` → 刻度颜色（Requirement 1.4：每种取值一种互不相同的颜色） */
const IMPACT_COLOR: Record<ModelVersionImpactKind, string> = {
  mesh: '#f59e0b',
  placement: '#3b82f6',
  delivery: '#10b981',
  tombstone: '#f43f5e',
  noop: '#94a3b8',
};
const UNKNOWN_COLOR = '#cbd5e1';

function colorOf(impact: ModelVersionImpactKind | null): string {
  return impact === null ? UNKNOWN_COLOR : IMPACT_COLOR[impact];
}

/** 几何有变化 = 实心刻度；「仅属性」= 空心刻度（Requirement 1.4） */
function filledOf(impact: ModelVersionImpactKind | null): boolean {
  return isGeometryChange(impact);
}

const versions = computed(() => props.scrubber.versions.value);
const layout = computed(() => props.scrubber.layout.value);
// 分组仅用于显示。键盘、指针和 A/B 仍按完整版本序列定位。
const trackMarks = computed(() => {
  const { clusters, ticks } = layout.value;
  const groups = clusters.filter((group) => group.sesnos.length > 1);
  const grouped = new Set(groups.flatMap((group) => group.sesnos));
  const points = ticks.filter((tick) => !grouped.has(tick.sesno)).map((tick) => ({
    ...tick,
    impact: versions.value[tick.ordinal]?.impactKind ?? null,
  }));
  const gap = ticks.length > 1 ? ticks[1]!.x - ticks[0]!.x : props.width;
  const radius = Math.max(1, Math.min(2.5, (gap - 2.5) / 2));
  return { groups, points, radius, hitWidth: Math.min(18, gap) };
});
const cursor = computed(() => props.scrubber.cursor.value);
const pins = computed(() => props.scrubber.pins.value);

/** 轴上出现过的 `impact_kind`，按首次出现的顺序做图例 */
const legend = computed(() => {
  const seen = new Map<ModelVersionImpactKind | null, number>();
  for (const version of versions.value) {
    seen.set(version.impactKind, (seen.get(version.impactKind) ?? 0) + 1);
  }
  return [...seen.entries()].map(([impact, count]) => ({ impact, count }));
});

/** 勾了「只看几何变的」时，轴上没有几何变化版本 = 无可浏览的版本（Requirement 2.11） */
const noNavigable = computed(() => {
  if (versions.value.length === 0) return true;
  if (!props.geometryOnly) return false;
  return !versions.value.some((v) => isGeometryChange(v.impactKind));
});

const emptyText = computed(() => {
  if (props.tableError) return null;
  if (versions.value.length === 0) return '该范围没有版本记录';
  if (noNavigable.value) return '当前范围没有可浏览的版本';
  return null;
});

/** 序号窗口文案：可见刻度的序号区间 / 总版数 */
const windowText = computed(() => {
  const ticks = layout.value.ticks;
  if (ticks.length === 0) return '0 / 0';
  const all = versions.value;
  const first = all.findIndex((v) => v.sesno === ticks[0]!.sesno);
  const last = all.findIndex((v) => v.sesno === ticks[ticks.length - 1]!.sesno);
  const from = first < 0 ? 1 : first + 1;
  const to = last < 0 ? all.length : last + 1;
  return `${from}–${to} / ${all.length}`;
});

function xOfOrdinal(ordinal: number): number {
  const { start, end } = props.scrubber.viewport.value;
  const span = end - start;
  if (!(span > 0)) return 0;
  return ((ordinal - start) / span) * props.width;
}

const cursorX = computed(() => (cursor.value === null ? null : xOfOrdinal(ordinalOf(cursor.value))));
/** 对齐实际刻度，同时把相邻的 A/B 拖动手柄分开，避免靠边被截断。 */
const handles = computed(() => {
  const positions = (['a', 'b'] as const).flatMap((side) => {
    const sesno = pins.value[side];
    if (sesno === null) return [];
    const x = xOfOrdinal(ordinalOf(sesno));
    if (x < 0 || x > props.width) return [];
    return [{ side, x, labelX: Math.max(9, Math.min(props.width - 9, x)) }];
  });
  const [a, b] = positions;
  if (a && b && b.labelX - a.labelX < 20) {
    const mid = Math.max(19, Math.min(props.width - 19, (a.x + b.x) / 2));
    a.labelX = mid - 10;
    b.labelX = mid + 10;
  }
  return positions;
});

function ordinalOf(sesno: number): number {
  const ghost = props.scrubber.ghosts.value.find((item) => item.sesno === sesno);
  const index = versions.value.findIndex((v) => v.sesno === sesno);
  if (index >= 0) return index;
  return ghost ? ghost.ordinal : -0.5;
}

const cursorVersion = computed(() => versions.value.find((v) => v.sesno === cursor.value) ?? null);
const cursorGhost = computed(() => props.scrubber.ghosts.value.find((item) => item.role === 'cursor') ?? null);
const ghostPins = computed(() => props.scrubber.ghosts.value.filter((item) => item.role !== 'cursor'));
const cursorAnomaly = computed(() => (cursor.value === null ? false : props.scrubber.anomalies.value.has(cursor.value)));

/** 游标标注：sesno + 时间（缺时间显示「无时间」）+ 「时间异常」（Requirement 2.7） */
const cursorLabel = computed(() => {
  const value = cursor.value;
  if (value === null) return null;
  const time = cursorVersion.value?.sessionTime
    ? formatModelUnitVersionTime(cursorVersion.value.sessionTime)
    : '时间未知';
  const anomaly = cursorAnomaly.value ? ' · 时间异常' : '';
  return `版本 ${value} · ${time}${anomaly}`;
});

function tickTitle(sesno: number): string[] {
  const version = versions.value.find((v) => v.sesno === sesno);
  if (!version) return [`版本 ${sesno}`, '本范围无变化'];
  const lines = [
    `版本 ${sesno} · ${impactLabel(version.impactKind)}`,
    version.sessionTime ? formatModelUnitVersionTime(version.sessionTime) : '时间未知',
  ];
  if (version.author) lines.push(`保存人：${version.author}`);
  if (props.scope === 'subtree' && version.changedUnits != null) lines.push(`变更单元：${version.changedUnits}`);
  const anomalyFrom = props.scrubber.anomalies.value.get(sesno);
  if (anomalyFrom !== undefined) {
    const prev = versions.value.find((v) => v.sesno === anomalyFrom);
    lines.push(`时间异常：早于版本 ${anomalyFrom}（${prev?.sessionTime ? formatModelUnitVersionTime(prev.sessionTime) : '时间未知'}）`);
  }
  const status = props.tickStatus.get(sesno);
  if (status === 'failed') lines.push('查询失败，请重试');
  else if (status === 'loading') lines.push('正在加载');
  if (version.note) lines.push(`备注：${version.note}`);
  return lines;
}

function clusterTitle(cluster: TickCluster): string[] {
  const first = versions.value.find((v) => v.sesno === cluster.first);
  const last = versions.value.find((v) => v.sesno === cluster.last);
  const text = (value: string | null | undefined): string => (value ? formatModelUnitVersionTime(value) : '时间未知');
  return [
    `${cluster.sesnos.length} 个版本（${cluster.first} – ${cluster.last}）`,
    `最早：版本 ${cluster.first} · ${text(first?.sessionTime)}`,
    `最晚：版本 ${cluster.last} · ${text(last?.sessionTime)}`,
    ...(cluster.anomaly ? ['部分版本时间异常'] : []),
    '单击放大',
  ];
}

// ---------------------------------------------------------------------------
// 指针：拖动游标 / 拖动钉；按 rAF 合帧，每帧最多吸附一次
// ---------------------------------------------------------------------------

let frame = 0;
let pendingX: number | null = null;

function trackX(event: PointerEvent): number {
  const rect = trackEl.value?.getBoundingClientRect();
  if (!rect) return 0;
  return event.clientX - rect.left;
}

function onPointerDown(event: PointerEvent, role: 'cursor' | 'a' | 'b' = 'cursor'): void {
  if (emptyText.value !== null || props.tableError) return;
  hover.value = null;
  dragging.value = role;
  (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
  if (role === 'cursor') snapTo(trackX(event));
  event.preventDefault();
}

function onPointerMove(event: PointerEvent): void {
  if (dragging.value === null) return;
  pendingX = trackX(event);
  if (frame !== 0) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const x = pendingX;
    pendingX = null;
    if (x === null) return;
    snapTo(x);
  });
}

function snapTo(x: number): void {
  const role = dragging.value;
  if (role === null) return;
  if (role === 'cursor') {
    props.scrubber.pointerSnap(x);
    return;
  }
  // 拖钉：吸附到最近的刻度后写回该侧（Requirement 5.8）
  const nearest = nearestSesno(x);
  if (nearest !== null) props.scrubber.dragPin(role, nearest);
}

function nearestSesno(x: number): number | null {
  const ticks = layout.value.ticks;
  if (ticks.length === 0) return null;
  let best: LaidTick | null = null;
  for (const tick of ticks) {
    if (!best || Math.abs(tick.x - x) < Math.abs(best.x - x)) best = tick;
  }
  return best?.sesno ?? null;
}

function onPointerUp(): void {
  if (dragging.value === null) return;
  if (frame !== 0) {
    cancelAnimationFrame(frame);
    frame = 0;
    if (pendingX !== null) snapTo(pendingX);
    pendingX = null;
  }
  const role = dragging.value;
  dragging.value = null;
  if (role === 'cursor') props.scrubber.pointerRelease();
}

// ---------------------------------------------------------------------------
// 键盘 / 滚轮 / 点击
// ---------------------------------------------------------------------------

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowLeft') {
    event.preventDefault();
    props.scrubber.step(-1);
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
    props.scrubber.step(1);
  }
}

function onWheel(event: WheelEvent): void {
  if (emptyText.value !== null) return;
  event.preventDefault();
  const rect = trackEl.value?.getBoundingClientRect();
  const x = rect ? event.clientX - rect.left : 0;
  props.scrubber.zoom(x, event.deltaY > 0 ? 1.25 : 0.8);
}

function onTickClick(sesno: number): void {
  if (emptyText.value !== null) return;
  // 点击刻度 = 把游标放到该版；不可导航（「仅属性」）时 `clickTick` 不动它（Requirement 2.9）
  const cluster = layout.value.clusters.find((item) => item.sesnos.includes(sesno));
  if (cluster && cluster.sesnos.length > 1) {
    hover.value = null;
    props.scrubber.clickCluster(cluster);
    return;
  }
  const x = xOfOrdinal(versions.value.findIndex((v) => v.sesno === sesno));
  props.scrubber.pointerSnap(x);
  props.scrubber.pointerRelease();
}

const dateText = ref('');

async function submitDate(): Promise<void> {
  await props.scrubber.resolveDate(dateText.value);
}

// ---------------------------------------------------------------------------
// 宽度
// ---------------------------------------------------------------------------

// 过滤条件可能让时间轴暂时消失。重新显示时按当前面板宽度排刻度。
watch(trackEl, (track, _, onCleanup) => {
  if (!track) return;
  const observer = new ResizeObserver((entries) => {
    const width = entries[0]?.contentRect.width ?? 0;
    if (width > 0 && Math.abs(width - props.width) > 0.5) emit('resize', width);
  });
  observer.observe(track);
  onCleanup(() => observer.disconnect());
}, { flush: 'post' });

onBeforeUnmount(() => {
  if (frame !== 0) cancelAnimationFrame(frame);
});
</script>

<template>
  <div class="history-scrubber select-none" data-testid="version-timeline-scrubber">
    <div class="history-line">
      <h3 class="scrub-heading" data-testid="version-timeline-scrubber-head">
        版本时间轴
        <span data-testid="version-timeline-scrubber-window">{{ windowText }}</span>
      </h3>
      <div class="scrub-tools">
        <button type="button" class="history-action" :aria-expanded="showTools" data-testid="history-timeline-tools"
          @click="showTools = !showTools">
          <CalendarClock aria-hidden="true" />日期与图例<ChevronDown aria-hidden="true" />
        </button>
        <button v-show="showTools" type="button" class="history-icon"
          :aria-label="shareStatus === 'copied' ? '时间轴链接已复制' : '复制时间轴链接'" :disabled="cursor === null"
          title="复制含游标位置和所选版本的链接"
          data-testid="version-timeline-scrubber-copy-link" @click="emit('copyLink')">
          <Check v-if="shareStatus === 'copied'" aria-hidden="true" /><Link v-else aria-hidden="true" />
        </button>
      </div>
    </div>

    <p v-if="shareStatus === 'address'" class="history-message" role="status" data-testid="history-scrub-link-status">
      无法访问剪贴板，时间轴链接已写入地址栏
    </p>

    <!-- 版本表错误（Requirement 1.12）：显示错误码与消息 + 重试 -->
    <div v-if="tableError" class="history-message history-line history-error"
      data-testid="version-timeline-scrubber-error">
      <span class="min-w-0 flex-1" :data-error-code="tableError.code">{{ modelOperationError(tableError, '版本列表加载失败') }}</span>
      <button type="button" class="history-action"
        data-testid="version-timeline-scrubber-retry-table" @click="emit('retryTable')">
        重试
      </button>
    </div>

    <!-- 空态（Requirement 1.11、2.11） -->
    <p v-else-if="emptyText" class="history-message"
      data-testid="version-timeline-scrubber-empty">
      {{ emptyText }}
    </p>

    <template v-else>
      <div ref="trackEl" class="relative h-14 w-full touch-none scrub-track"
        tabindex="0" role="slider" aria-label="版本时间轴"
        :aria-valuemin="versions[0]?.sesno" :aria-valuemax="versions.at(-1)?.sesno"
        :aria-valuenow="cursor ?? undefined" :aria-valuetext="cursorLabel ?? undefined"
        data-testid="version-timeline-scrubber-track"
        @keydown="onKeydown"
        @wheel="onWheel"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp">
        <svg class="absolute inset-0 h-full w-full" :viewBox="`0 0 ${Math.max(1, width)} 56`" preserveAspectRatio="none"
          data-testid="version-timeline-scrubber-svg">
          <!-- 基线 -->
          <line :x1="0" :x2="Math.max(1, width)" y1="36" y2="36" stroke="var(--history-line)" stroke-width="1" />

          <!-- 聚合后仅显示分组，点击放大，悬停查看起止版本。 -->
          <g v-for="cluster in trackMarks.groups" :key="`c-${cluster.first}-${cluster.last}`"
            :transform="`translate(${Math.max(8, Math.min(width - 8, cluster.x))},0)`"
            :data-testid="`version-timeline-scrubber-cluster-${cluster.first}`"
            class="cursor-pointer"
            @click.stop="onTickClick(cluster.last)"
            @mouseenter="hover = { x: cluster.x, lines: clusterTitle(cluster) }"
            @mouseleave="hover = null">
            <rect x="-10" y="15" width="20" height="29" fill="transparent" />
            <rect x="-5" y="31" width="10" height="10" rx="2"
              :fill="cluster.anomaly || cluster.sesnos.some(s => tickStatus.get(s) === 'failed') ? 'hsl(var(--danger))' : 'var(--history-muted)'" opacity="0.7" />
            <text y="26" text-anchor="middle" font-size="10" fill="var(--history-muted)">{{ cluster.sesnos.length }}</text>
          </g>

          <!-- 刻度（Requirement 1.4、1.7）：几何变化实心、仅属性空心；失败红点、加载脉冲 -->
          <g v-for="tick in trackMarks.points" :key="`t-${tick.sesno}`"
            :data-testid="`version-timeline-scrubber-tick-${tick.sesno}`" class="cursor-pointer"
            @click.stop="onTickClick(tick.sesno)"
            @mouseenter="hover = { x: tick.x, lines: tickTitle(tick.sesno) }"
            @mouseleave="hover = null">
            <rect :x="tick.x - trackMarks.hitWidth / 2" y="26" :width="trackMarks.hitWidth" height="18" fill="transparent" />
            <line :x1="tick.x" :x2="tick.x" y1="30" y2="42" :stroke="colorOf(tick.impact)"
              stroke-width="1" opacity="0.5" />
            <circle :cx="tick.x" cy="36" :r="tickStatus.get(tick.sesno) === 'failed' ? 3.5 : trackMarks.radius"
              :fill="filledOf(tick.impact) ? colorOf(tick.impact) : 'hsl(var(--background))'"
              :stroke="tickStatus.get(tick.sesno) === 'failed'
                ? '#e11d48'
                : colorOf(tick.impact)"
              stroke-width="1.2" :data-status="tickStatus.get(tick.sesno) ?? ''" />
            <!-- Time_Anomaly_Marker（Requirement 1.3） -->
            <circle v-if="scrubber.anomalies.value.has(tick.sesno)" :cx="tick.x" cy="28" r="2"
              fill="#f43f5e" class="pointer-events-none"
              :data-testid="`version-timeline-scrubber-anomaly-${tick.sesno}`" />
          </g>

          <!-- 次级时间标注（Requirement 1.2） -->
          <text v-for="label in layout.labels" :key="`l-${label.sesno}`" :x="label.x" y="54" text-anchor="middle"
            font-size="10" fill="var(--history-muted)" class="pointer-events-none">{{ label.text }}</text>

          <!-- 灰标「本范围无变化」（Requirement 1.10） -->
          <g v-for="ghost in scrubber.ghosts.value" :key="`g-${ghost.role}-${ghost.sesno}`"
            :data-testid="`version-timeline-scrubber-ghost-${ghost.role}`">
            <circle :cx="xOfOrdinal(ghost.ordinal)" cy="36" r="3" fill="none" stroke="var(--history-line)" stroke-dasharray="2 2" />
            <title>本范围无变化</title>
          </g>

          <!-- 两个版本的文字和引线都可拖动，细线末端指向实际版本。 -->
          <g v-for="handle in handles" :key="handle.side" class="cursor-grab"
            :data-testid="'version-timeline-scrubber-pin-' + handle.side"
            :class="handle.side === 'a' ? 'history-a' : 'history-b-value'"
            @pointerdown.stop="onPointerDown($event, handle.side)">
            <rect :x="handle.labelX - 9" y="0" width="18" height="16" fill="transparent" />
            <text :x="handle.labelX" y="11" text-anchor="middle" font-size="11" font-weight="600" fill="currentColor">{{ handle.side.toUpperCase() }}</text>
            <path :d="`M ${handle.labelX} 14 L ${handle.x} ${trackMarks.groups.length ? 17 : 26}`" stroke="currentColor" stroke-width="1.5" />
          </g>

          <!-- 游标（Requirement 2.1）：只改 transform -->
          <g v-if="cursorX !== null" :transform="`translate(${cursorX} 0)`" class="cursor-ew-resize"
            data-testid="version-timeline-scrubber-cursor"
            :data-sesno="cursor ?? ''"
            @mouseenter="cursor !== null && !dragging && (hover = { x: cursorX, lines: tickTitle(cursor) })"
            @mouseleave="hover = null"
            @pointerdown.stop="onPointerDown($event, 'cursor')">
            <line x1="0" x2="0" y1="26" y2="43" stroke="var(--history-text)" stroke-width="1.5" />
            <circle cx="0" cy="36" r="4.5" fill="var(--history-text)" />
          </g>
        </svg>

        <!-- 悬停提示（Requirement 1.5、1.7） -->
        <div v-if="hover" class="scrub-tooltip"
          :style="hoverStyle" data-testid="version-timeline-scrubber-tooltip">
          <div v-for="(line, i) in hover.lines" :key="i" class="line-clamp-2" :class="i === 0 ? 'font-semibold' : ''">{{ line }}</div>
        </div>
      </div>

      <!-- 游标标注（Requirement 2.7） -->
      <p class="scrub-caption">
        <span data-testid="version-timeline-scrubber-cursor-label">{{ cursorLabel ?? '—' }}</span>
        <span v-if="cursorGhost" class="text-amber-600" data-testid="version-timeline-scrubber-cursor-ghost">
          版本 {{ cursorGhost.sesno }} 不在本范围
        </span>
        <span v-for="mark in ghostPins" :key="mark.role">
          {{ mark.role.toUpperCase() }} 本范围无变化
        </span>
        <span v-if="tickStatus.get(cursor ?? -1) === 'failed'" class="text-rose-600">
          查询失败
          <button type="button" class="ml-1 underline" data-testid="version-timeline-scrubber-retry-tick"
            @click="emit('retryTick', cursor!)">
            重试
          </button>
        </span>
        <span v-else-if="tickStatus.get(cursor ?? -1) === 'loading'" class="text-sky-600" data-testid="version-timeline-scrubber-loading">
          正在加载
        </span>
      </p>

      <!-- 图例（Requirement 1.4） -->
      <div v-show="showTools" class="scrub-legend" data-testid="version-timeline-scrubber-legend">
        <span v-for="item in legend" :key="`legend-${item.impact ?? 'none'}`" class="flex items-center gap-1">
          <svg width="8" height="8" viewBox="0 0 8 8">
            <circle cx="4" cy="4" r="3" :fill="filledOf(item.impact) ? colorOf(item.impact) : 'hsl(var(--background))'"
              :stroke="colorOf(item.impact)" stroke-width="1" />
          </svg>
          {{ impactLabel(item.impact) }}
        </span>
        <span class="ml-auto flex items-center gap-1">
          <svg width="8" height="8" viewBox="0 0 8 8"><circle cx="4" cy="4" r="2" fill="none" stroke="#94a3b8" stroke-width="1" /></svg>
          仅属性（空心）
        </span>
        <span class="flex items-center gap-1">
          <svg width="8" height="8" viewBox="0 0 8 8"><circle cx="4" cy="4" r="2" fill="#f43f5e" /></svg>
          时间异常
        </span>
      </div>
    </template>

    <!-- 日期输入（Requirement 8.8、8.9） -->
    <form v-show="showTools" class="history-line scrub-jump" @submit.prevent="submitDate">
      <input v-model="dateText" type="text" placeholder="YYYY-MM-DD HH:mm" aria-label="跳转日期或时间" :aria-invalid="!!scrubber.dateError.value"
        data-testid="version-timeline-scrubber-date" @keydown.enter.prevent="submitDate" />
      <button type="submit" class="history-action">跳转</button>
      <span v-if="scrubber.dateError.value" role="alert" data-testid="version-timeline-scrubber-date-error">
        {{ scrubber.dateError.value }}
      </span>
    </form>
    <p v-if="scrubber.legacyResolve.value" class="history-message" data-testid="version-timeline-scrubber-legacy-resolve">
      已按本地版本记录定位
    </p>
    <p v-if="scrubber.notice.value" class="history-message" data-testid="version-timeline-scrubber-notice">
      {{ scrubber.notice.value }}
    </p>

    <div class="scrub-actions" role="group" aria-label="时间轴操作">
      <button v-if="!browsing && !replay" type="button" :disabled="cursor === null"
        data-testid="history-start-replay" @click="emit('enterReplay')">
        历史回放
      </button>
      <button v-if="!browsing && !replay" type="button" :disabled="cursor === null || emptyText !== null"
        data-testid="version-timeline-scrubber-browse" @click="emit('enterBrowse')">
        <Eye aria-hidden="true" />浏览
      </button>
      <button v-else-if="!replay" type="button" class="history-a" data-testid="version-timeline-scrubber-exit-browse" @click="emit('exitBrowse')">
        <EyeOff aria-hidden="true" />退出浏览
      </button>
      <button type="button" :disabled="cursor === null || pins.b === cursor"
        data-testid="version-timeline-scrubber-pin-a-button" @click="scrubber.pin('a')">
        设为 A
      </button>
      <button type="button" :disabled="cursor === null || pins.a === cursor"
        data-testid="version-timeline-scrubber-pin-b-button" @click="scrubber.pin('b')">
        设为 B
      </button>
      <button type="button" :disabled="pins.a === null && pins.b === null" aria-label="清除 A 和 B" title="清除 A 和 B"
        data-testid="version-timeline-scrubber-clear-pins" @click="scrubber.clearPins()">
        <PinOff aria-hidden="true" />
      </button>
      <button type="button" class="history-a" :disabled="pins.a === null || pins.b === null" title="在三维中快速对比 A 和 B"
        data-testid="version-timeline-scrubber-compare" @click="emit('compare')">
        <GitCompare aria-hidden="true" />快速对比
      </button>
    </div>

    <p v-if="legacyFallback" class="history-message"
      data-testid="version-timeline-scrubber-legacy">
      实时历史查询不可用，已改为逐版生成
    </p>
  </div>
</template>
