<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

import {
  AlertTriangle,
  AppWindow,
  CheckCircle2,
  Crosshair,
  Download,
  ExternalLink,
  Layers,
  Loader2,
  Maximize2,
  Minus,
  Moon,
  Plus,
  Sun,
  X,
} from 'lucide-vue-next';

import type { DraftSheetDetail, DraftTheme } from '@/api/draftApi';
import type { DraftHitMeta, DraftViewTransform } from '@/components/draft/draftViewport';

import { buildDraftSvgUrl } from '@/api/draftApi';
import {
  applyLayerVisibility,
  applySelectedHighlight,
  extractHitMeta,
  fitTransform,
  parseSvgViewBox,
  sanitizeDraftSvg,
  zoomAtPoint,
} from '@/components/draft/draftViewport';

const props = defineProps<{
  detail: DraftSheetDetail | null;
  loading: boolean;
  error: string | null;
  theme: DraftTheme;
  layerVisibility: Record<string, boolean>;
  selectedElement: DraftHitMeta | null;
  globalSelectedRefno: string | null;
  canPopout: boolean;
}>();

const emit = defineEmits<{
  'update:theme': [theme: DraftTheme];
  'toggle-layer': [layerId: string];
  'set-all-layers': [visible: boolean];
  'select-element': [meta: DraftHitMeta | null];
  'jump-to-3d': [refno: string];
  popout: [];
}>();

const viewportEl = ref<HTMLDivElement | null>(null);
const svgHostEl = ref<HTMLDivElement | null>(null);
const layerMenuOpen = ref(false);
const diagDrawerOpen = ref(false);

const transform = ref<DraftViewTransform>({ x: 0, y: 0, scale: 1 });
const lastFittedSheetRefno = ref<string | null>(null);
const svgParseError = ref<string | null>(null);

let activeSvgRoot: SVGSVGElement | null = null;
let dragPointerId: number | null = null;
let dragStartX = 0;
let dragStartY = 0;
let dragOriginX = 0;
let dragOriginY = 0;
let movedDuringDrag = false;
let suppressNextClick = false;
let suppressClickTimer: number | null = null;
let resizeObserver: ResizeObserver | null = null;

const displayError = computed(() => props.error ?? svgParseError.value);
const visibleDetail = computed(() => (displayError.value ? null : props.detail));

const zoomPercent = computed(() => Math.round(transform.value.scale * 100));

const visibleLayerCount = computed(() => {
  if (!visibleDetail.value) return 0;
  return visibleDetail.value.layers.filter((l) => props.layerVisibility[l.id] ?? l.visible).length;
});

const totalLayerCount = computed(() => visibleDetail.value?.layers.length ?? 0);

const totalMismatches = computed(() => {
  const c = visibleDetail.value?.check;
  if (!c) return 0;
  return c.position_mismatches + c.text_mismatches;
});

const stageStyle = computed(() => ({
  transform: `translate(${transform.value.x}px, ${transform.value.y}px) scale(${transform.value.scale})`,
}));

const downloadUrl = computed(() => {
  if (!visibleDetail.value) return '';
  return buildDraftSvgUrl(visibleDetail.value.refno, { theme: props.theme, download: true });
});

const rawOpenUrl = computed(() => {
  if (!visibleDetail.value) return '';
  return buildDraftSvgUrl(visibleDetail.value.refno, { theme: props.theme });
});

function fitToViewport(): void {
  const vp = viewportEl.value;
  if (!vp || !activeSvgRoot) return;
  const vb = parseSvgViewBox(activeSvgRoot);
  transform.value = fitTransform(vb, vp.clientWidth, vp.clientHeight, 24);
}

function resetOneToOne(): void {
  const vp = viewportEl.value;
  if (!vp || !activeSvgRoot) return;
  const vb = parseSvgViewBox(activeSvgRoot);
  transform.value = {
    x: (vp.clientWidth - vb.width) / 2,
    y: (vp.clientHeight - vb.height) / 2,
    scale: 1,
  };
}

function stepZoom(factor: number): void {
  const vp = viewportEl.value;
  if (!vp) return;
  transform.value = zoomAtPoint(
    transform.value,
    factor,
    vp.clientWidth / 2,
    vp.clientHeight / 2,
  );
}

function onWheel(event: WheelEvent): void {
  const vp = viewportEl.value;
  if (!vp || !activeSvgRoot) return;
  const rect = vp.getBoundingClientRect();
  const cx = event.clientX - rect.left;
  const cy = event.clientY - rect.top;
  const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
  transform.value = zoomAtPoint(transform.value, factor, cx, cy);
}

function scheduleSuppressClickReset(): void {
  if (suppressClickTimer !== null) {
    window.clearTimeout(suppressClickTimer);
  }
  suppressClickTimer = window.setTimeout(() => {
    suppressNextClick = false;
    suppressClickTimer = null;
  }, 0);
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0 || !viewportEl.value) return;
  dragPointerId = event.pointerId;
  dragStartX = event.clientX;
  dragStartY = event.clientY;
  dragOriginX = transform.value.x;
  dragOriginY = transform.value.y;
  movedDuringDrag = false;
  suppressNextClick = false;
}

function onPointerMove(event: PointerEvent): void {
  if (dragPointerId !== event.pointerId) return;
  const dx = event.clientX - dragStartX;
  const dy = event.clientY - dragStartY;
  if (!movedDuringDrag && Math.hypot(dx, dy) > 4) {
    movedDuringDrag = true;
    viewportEl.value?.setPointerCapture?.(event.pointerId);
  }
  if (movedDuringDrag) {
    transform.value = {
      ...transform.value,
      x: dragOriginX + dx,
      y: dragOriginY + dy,
    };
  }
}

function onPointerUp(event: PointerEvent): void {
  if (dragPointerId !== event.pointerId) return;
  dragPointerId = null;
  if (viewportEl.value?.hasPointerCapture?.(event.pointerId)) {
    viewportEl.value.releasePointerCapture(event.pointerId);
  }
  if (movedDuringDrag) {
    movedDuringDrag = false;
    suppressNextClick = true;
    scheduleSuppressClickReset();
  }
}

function onStageClick(event: MouseEvent): void {
  if (suppressNextClick) {
    suppressNextClick = false;
    return;
  }
  const host = svgHostEl.value;
  if (!host) return;
  const meta = extractHitMeta(event.target as Element | null, host);
  emit('select-element', meta);
}

function onStageDblClick(event: MouseEvent): void {
  if (suppressNextClick) {
    suppressNextClick = false;
    return;
  }
  const host = svgHostEl.value;
  if (!host) return;
  const meta = extractHitMeta(event.target as Element | null, host);
  if (meta?.refno) {
    emit('select-element', meta);
    emit('jump-to-3d', meta.refno);
  }
}

function applyHighlight(refno: string | null | undefined): void {
  if (!activeSvgRoot) return;
  applySelectedHighlight(activeSvgRoot, refno);
}

function mountDetailSvg(): void {
  const host = svgHostEl.value;
  if (!host) return;
  host.replaceChildren();
  activeSvgRoot = null;
  svgParseError.value = null;

  const detail = props.detail;
  if (!detail?.svg || props.error) return;

  const svgEl = sanitizeDraftSvg(detail.svg, document);
  if (!svgEl) {
    svgParseError.value = '图纸 SVG 内容解析失败或格式无效';
    return;
  }

  host.appendChild(svgEl);
  activeSvgRoot = svgEl;
  applyLayerVisibility(svgEl, props.layerVisibility);
  applyHighlight(props.selectedElement ? props.selectedElement.refno : props.globalSelectedRefno);

  if (lastFittedSheetRefno.value !== detail.refno) {
    lastFittedSheetRefno.value = detail.refno;
    requestAnimationFrame(() => fitToViewport());
  }
}

watch(
  () => [props.detail, props.error],
  () => {
    layerMenuOpen.value = false;
    mountDetailSvg();
  },
  { flush: 'post' },
);

watch(
  () => props.layerVisibility,
  (vis) => {
    if (activeSvgRoot) {
      applyLayerVisibility(activeSvgRoot, vis);
    }
  },
  { deep: true },
);

watch(
  () => props.selectedElement,
  (elem) => applyHighlight(elem ? elem.refno : null),
);

watch(
  () => props.globalSelectedRefno,
  (refno) => applyHighlight(refno),
);

onMounted(() => {
  mountDetailSvg();
  if (viewportEl.value && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      if (activeSvgRoot && props.detail && lastFittedSheetRefno.value === props.detail.refno) {
        if (transform.value.scale === 1 && transform.value.x === 0 && transform.value.y === 0) {
          fitToViewport();
        }
      }
    });
    resizeObserver.observe(viewportEl.value);
  }
});

onBeforeUnmount(() => {
  if (suppressClickTimer !== null) {
    window.clearTimeout(suppressClickTimer);
    suppressClickTimer = null;
  }
  resizeObserver?.disconnect();
  resizeObserver = null;
});
</script>

<template>
  <section class="draft-canvas-shell">
    <header class="draft-toolbar">
      <div class="toolbar-left">
        <template v-if="visibleDetail">
          <span class="sheet-badge">{{ visibleDetail.name }}</span>
          <span class="refno-badge font-mono">{{ visibleDetail.refno }}</span>
          <span class="dims-badge font-mono">
            {{ Math.round(visibleDetail.width_mm) }}×{{ Math.round(visibleDetail.height_mm) }} mm
          </span>
        </template>
        <span v-else
          class="text-xs text-slate-400">
          请选择左侧图纸
        </span>
      </div>

      <div class="toolbar-right">
        <div class="segmented"
          title="切换图纸底色">
          <button class="seg-btn"
            type="button"
            :class="theme === 'cad_dark' ? 'active' : ''"
            @click="emit('update:theme', 'cad_dark')">
            <Moon class="w-3.5 h-3.5" />
            <span>CAD 深色</span>
          </button>
          <button class="seg-btn"
            type="button"
            :class="theme === 'light' ? 'active' : ''"
            @click="emit('update:theme', 'light')">
            <Sun class="w-3.5 h-3.5" />
            <span>白底</span>
          </button>
        </div>

        <div class="zoom-group">
          <button class="tool-btn"
            type="button"
            title="缩小"
            :disabled="!visibleDetail"
            @click="stepZoom(1 / 1.2)">
            <Minus class="w-3.5 h-3.5" />
          </button>
          <span class="zoom-readout font-mono">{{ zoomPercent }}%</span>
          <button class="tool-btn"
            type="button"
            title="放大"
            :disabled="!visibleDetail"
            @click="stepZoom(1.2)">
            <Plus class="w-3.5 h-3.5" />
          </button>
          <button class="tool-btn"
            type="button"
            title="适应窗口"
            :disabled="!visibleDetail"
            @click="fitToViewport">
            <Maximize2 class="w-3.5 h-3.5" />
          </button>
          <button class="tool-btn font-mono text-[11px]"
            type="button"
            title="实际尺寸 1:1"
            :disabled="!visibleDetail"
            @click="resetOneToOne">
            1:1
          </button>
        </div>

        <div class="relative">
          <button class="tool-btn"
            type="button"
            :disabled="!visibleDetail"
            @click="layerMenuOpen = !layerMenuOpen">
            <Layers class="w-3.5 h-3.5" />
            <span>图层 ({{ visibleLayerCount }}/{{ totalLayerCount }})</span>
          </button>
          <div v-if="layerMenuOpen && visibleDetail"
            class="layer-popover">
            <div class="layer-popover-head">
              <span>图层可见性</span>
              <div class="flex gap-2 text-[11px]">
                <button class="text-sky-400 hover:underline"
                  type="button"
                  @click="emit('set-all-layers', true)">
                  全显
                </button>
                <button class="text-slate-400 hover:underline"
                  type="button"
                  @click="emit('set-all-layers', false)">
                  全隐
                </button>
              </div>
            </div>
            <label v-for="layer in visibleDetail.layers"
              :key="layer.id"
              class="layer-row">
              <input type="checkbox"
                :checked="layerVisibility[layer.id] ?? layer.visible"
                @change="emit('toggle-layer', layer.id)" />
              <span class="truncate flex-1">{{ layer.name }}</span>
              <span class="font-mono text-[10px] text-slate-400">{{ layer.item_count }}</span>
            </label>
          </div>
        </div>

        <button v-if="visibleDetail && (visibleDetail.check || visibleDetail.warnings.length > 0)"
          class="tool-btn"
          type="button"
          :class="totalMismatches > 0 || visibleDetail.warnings.length > 0 ? 'text-amber-300' : 'text-emerald-300'"
          @click="diagDrawerOpen = !diagDrawerOpen">
          <AlertTriangle v-if="totalMismatches > 0 || visibleDetail.warnings.length > 0"
            class="w-3.5 h-3.5" />
          <CheckCircle2 v-else
            class="w-3.5 h-3.5" />
          <span>校验</span>
        </button>

        <a v-if="visibleDetail"
          class="tool-btn"
          download
          title="下载 SVG"
          :href="downloadUrl">
          <Download class="w-3.5 h-3.5" />
        </a>

        <a v-if="visibleDetail"
          class="tool-btn"
          target="_blank"
          rel="noopener noreferrer"
          title="新标签打开原始 SVG"
          :href="rawOpenUrl">
          <ExternalLink class="w-3.5 h-3.5" />
        </a>

        <button v-if="canPopout"
          class="tool-btn"
          type="button"
          title="独立窗口打开"
          @click="emit('popout')">
          <AppWindow class="w-3.5 h-3.5" />
        </button>
      </div>
    </header>

    <div ref="viewportEl"
      class="draft-viewport"
      :class="theme === 'cad_dark' ? 'theme-dark' : 'theme-white'"
      @wheel.prevent="onWheel"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp">
      <div v-if="loading"
        class="loading-overlay">
        <Loader2 class="w-6 h-6 animate-spin text-sky-400" />
        <span>正在解析图纸与 GW 图形...</span>
      </div>

      <div v-if="displayError"
        class="center-message is-error">
        <AlertTriangle class="w-5 h-5" />
        <span>{{ displayError }}</span>
      </div>

      <div v-else-if="!detail && !loading"
        class="center-message">
        <span>从左侧选择一张 E3D DRAFT 图纸即可查看</span>
      </div>

      <div v-show="Boolean(visibleDetail)"
        ref="svgHostEl"
        class="draft-stage"
        :style="stageStyle"
        @click="onStageClick"
        @dblclick="onStageDblClick" />

      <div v-if="diagDrawerOpen && visibleDetail"
        class="diag-drawer"
        @pointerdown.stop>
        <div class="diag-head">
          <span>图纸一致性校验与告警</span>
          <button class="icon-close"
            type="button"
            @click="diagDrawerOpen = false">
            <X class="w-3.5 h-3.5" />
          </button>
        </div>
        <div v-if="visibleDetail.check"
          class="diag-metrics font-mono">
          <span>位置核对: {{ visibleDetail.check.positions_checked }} (偏差 {{ visibleDetail.check.position_mismatches }})</span>
          <span>文本核对: {{ visibleDetail.check.texts_checked }} (解析 {{ visibleDetail.check.texts_resolved }}, 偏差 {{ visibleDetail.check.text_mismatches }})</span>
        </div>
        <ul v-if="visibleDetail.warnings.length > 0"
          class="diag-warnings">
          <li v-for="(w, idx) in visibleDetail.warnings"
            :key="idx">
            {{ w }}
          </li>
        </ul>
      </div>

      <div v-if="selectedElement && visibleDetail"
        class="element-inspector"
        @pointerdown.stop>
        <div class="inspector-meta">
          <span class="noun-chip">{{ selectedElement.noun ?? 'ELEM' }}</span>
          <span v-if="selectedElement.name"
            class="font-medium text-slate-100">
            {{ selectedElement.name }}
          </span>
          <span v-if="selectedElement.refno"
            class="font-mono text-sky-300">
            {{ selectedElement.refno }}
          </span>
          <span v-if="selectedElement.text"
            class="inspector-text truncate">
            “{{ selectedElement.text }}”
          </span>
        </div>
        <div class="inspector-actions">
          <button v-if="selectedElement.refno"
            class="jump-btn"
            type="button"
            @click="emit('jump-to-3d', selectedElement.refno)">
            <Crosshair class="w-3.5 h-3.5" />
            <span>定位到三维</span>
          </button>
          <button class="icon-close"
            type="button"
            title="关闭选中"
            @click="emit('select-element', null)">
            <X class="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.draft-canvas-shell {
  flex: 1;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: #0d1117;
  color: #e2e8f0;
}

.draft-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  background: #141820;
  border-bottom: 1px solid rgba(148, 163, 184, 0.16);
  flex-wrap: wrap;
}

.toolbar-left,
.toolbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.sheet-badge {
  font-size: 12px;
  font-weight: 600;
  color: #f8fafc;
}

.refno-badge,
.dims-badge {
  padding: 2px 6px;
  border-radius: 4px;
  background: rgba(148, 163, 184, 0.14);
  font-size: 11px;
  color: #94a3b8;
}

.segmented,
.zoom-group {
  display: inline-flex;
  align-items: center;
  background: #0f131a;
  border: 1px solid rgba(148, 163, 184, 0.2);
  border-radius: 5px;
  padding: 2px;
  gap: 2px;
}

.seg-btn,
.tool-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 7px;
  border-radius: 4px;
  font-size: 11px;
  color: #cbd5e1;
  text-decoration: none;
  transition: background-color 0.12s, color 0.12s;
}

.seg-btn:hover,
.tool-btn:hover:not(:disabled) {
  background: rgba(148, 163, 184, 0.16);
  color: #ffffff;
}

.seg-btn.active {
  background: rgba(56, 189, 248, 0.2);
  color: #7dd3fc;
}

.tool-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.zoom-readout {
  min-width: 44px;
  text-align: center;
  font-size: 11px;
  color: #94a3b8;
}

.layer-popover {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  width: 248px;
  max-height: 300px;
  overflow-y: auto;
  z-index: 30;
  background: #161b24;
  border: 1px solid rgba(148, 163, 184, 0.25);
  border-radius: 7px;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.45);
  padding: 8px;
}

.layer-popover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 6px;
  margin-bottom: 6px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.14);
  font-size: 11px;
  font-weight: 600;
}

.layer-row {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 4px 2px;
  font-size: 12px;
  cursor: pointer;
}

.draft-viewport {
  position: relative;
  flex: 1;
  overflow: hidden;
  cursor: grab;
  user-select: none;
}

.draft-viewport:active {
  cursor: grabbing;
}

.draft-viewport.theme-dark {
  background: #10141b;
}

.draft-viewport.theme-white {
  background: #e5e7eb;
}

.draft-stage {
  position: absolute;
  top: 0;
  left: 0;
  transform-origin: 0 0;
  will-change: transform;
}

.draft-stage :deep(svg) {
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
}

.draft-viewport.theme-white :deep([data-role="surround"]) {
  fill: #f1f5f9;
}

.draft-viewport.theme-white :deep([data-role="paper"]) {
  fill: #ffffff;
}

.draft-viewport.theme-white :deep(.draft-blank-fill) {
  fill: #ffffff;
}

.draft-viewport.theme-white :deep(.draft-ink-stroke) {
  stroke: #111827;
}

.draft-viewport.theme-white :deep(.draft-ink-muted-stroke) {
  stroke: #1e293b;
}

.draft-viewport.theme-white :deep(.draft-ink-bright-stroke) {
  stroke: #1e293b;
}

.draft-viewport.theme-white :deep(.draft-ink-yellow-stroke) {
  stroke: #a16207;
}

.draft-viewport.theme-white :deep(.draft-ink-cyan-stroke) {
  stroke: #0e7490;
}

.draft-viewport.theme-white :deep(.draft-ink-fill) {
  fill: #111827;
}

.draft-viewport.theme-white :deep(.draft-ink-muted-fill) {
  fill: #1e293b;
}

.draft-viewport.theme-white :deep(.draft-ink-bright-fill) {
  fill: #1e293b;
}

.draft-viewport.theme-white :deep(.draft-ink-yellow-fill) {
  fill: #a16207;
}

.draft-viewport.theme-white :deep(.draft-ink-cyan-fill) {
  fill: #0e7490;
}

.draft-viewport.theme-dark :deep([data-role="surround"]) {
  fill: #0b1220;
}

.draft-viewport.theme-dark :deep([data-role="paper"]) {
  fill: #0f172a;
}

.draft-viewport.theme-dark :deep(.draft-blank-fill) {
  fill: #0f172a;
}

.draft-viewport.theme-dark :deep(.draft-ink-stroke) {
  stroke: #e2e8f0;
}

.draft-viewport.theme-dark :deep(.draft-ink-muted-stroke) {
  stroke: #94a3b8;
}

.draft-viewport.theme-dark :deep(.draft-ink-bright-stroke) {
  stroke: #ffffff;
}

.draft-viewport.theme-dark :deep(.draft-ink-yellow-stroke) {
  stroke: #ffff00;
}

.draft-viewport.theme-dark :deep(.draft-ink-cyan-stroke) {
  stroke: #00ffff;
}

.draft-viewport.theme-dark :deep(.draft-ink-fill) {
  fill: #e2e8f0;
}

.draft-viewport.theme-dark :deep(.draft-ink-muted-fill) {
  fill: #94a3b8;
}

.draft-viewport.theme-dark :deep(.draft-ink-bright-fill) {
  fill: #ffffff;
}

.draft-viewport.theme-dark :deep(.draft-ink-yellow-fill) {
  fill: #ffff00;
}

.draft-viewport.theme-dark :deep(.draft-ink-cyan-fill) {
  fill: #00ffff;
}

.draft-stage :deep([data-refno]) {
  cursor: pointer;
}

.draft-stage :deep(.draft-selected) {
  filter: drop-shadow(0 0 1.5px #f59e0b) drop-shadow(0 0 3px #f59e0b);
}

.loading-overlay,
.center-message {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  font-size: 13px;
  color: #94a3b8;
  pointer-events: none;
  z-index: 15;
}

.loading-overlay {
  background: rgba(15, 19, 26, 0.55);
}

.center-message.is-error {
  color: #fca5a5;
  background: rgba(13, 17, 23, 0.92);
}

.diag-drawer {
  position: absolute;
  top: 10px;
  right: 10px;
  width: 340px;
  max-height: 240px;
  overflow-y: auto;
  z-index: 25;
  background: rgba(20, 24, 32, 0.94);
  border: 1px solid rgba(148, 163, 184, 0.25);
  border-radius: 7px;
  padding: 8px 10px;
  font-size: 11px;
  color: #e2e8f0;
}

.diag-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-weight: 600;
  margin-bottom: 6px;
}

.diag-metrics {
  display: flex;
  flex-direction: column;
  gap: 2px;
  color: #cbd5e1;
}

.diag-warnings {
  margin: 6px 0 0;
  padding-left: 16px;
  color: #fcd34d;
}

.element-inspector {
  position: absolute;
  left: 12px;
  bottom: 12px;
  max-width: calc(100% - 24px);
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 10px;
  background: rgba(20, 24, 32, 0.94);
  border: 1px solid rgba(56, 189, 248, 0.4);
  border-radius: 7px;
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.4);
  font-size: 12px;
}

.inspector-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.noun-chip {
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(56, 189, 248, 0.18);
  color: #7dd3fc;
  font-size: 10px;
  font-weight: 600;
  font-family: var(--font-mono, monospace);
}

.inspector-text {
  max-width: 240px;
  color: #94a3b8;
}

.inspector-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.jump-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border-radius: 5px;
  background: #0284c7;
  color: #ffffff;
  font-size: 11px;
  font-weight: 500;
}

.jump-btn:hover {
  background: #0369a1;
}

.icon-close {
  padding: 3px;
  border-radius: 4px;
  color: #94a3b8;
}

.icon-close:hover {
  color: #f8fafc;
  background: rgba(148, 163, 184, 0.18);
}
</style>
