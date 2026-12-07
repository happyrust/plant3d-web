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
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  SlidersHorizontal,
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
  sidebarCollapsed: boolean;
}>();

const emit = defineEmits<{
  'update:theme': [theme: DraftTheme];
  'toggle-layer': [layerId: string];
  'set-all-layers': [visible: boolean];
  'select-element': [meta: DraftHitMeta | null];
  'inspect-properties': [refno: string];
  'jump-to-3d': [refno: string];
  'toggle-sidebar': [];
  popout: [];
}>();

const shellEl = ref<HTMLElement | null>(null);
const viewportEl = ref<HTMLDivElement | null>(null);
const svgHostEl = ref<HTMLDivElement | null>(null);
const layerMenuContainerEl = ref<HTMLDivElement | null>(null);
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

function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }
  const elem = target as { tagName?: unknown; isContentEditable?: unknown; type?: unknown };
  if (elem.isContentEditable === true) {
    return true;
  }
  if (typeof elem.tagName !== 'string') {
    return false;
  }
  const tag = elem.tagName.toLowerCase();
  if (tag === 'textarea' || tag === 'select') {
    return true;
  }
  if (tag === 'input') {
    const type = typeof elem.type === 'string' ? elem.type.toLowerCase() : '';
    return type !== 'checkbox' && type !== 'radio' && type !== 'button';
  }
  return false;
}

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
  if (!vp || !activeSvgRoot) return;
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
  if ((event.button !== 0 && event.button !== 1) || !viewportEl.value) return;
  if (event.button === 1) {
    event.preventDefault();
  }
  shellEl.value?.focus({ preventScroll: true });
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
    return;
  }
  if (!meta) {
    fitToViewport();
  }
}

function onDocumentPointerDown(event: PointerEvent): void {
  if (!layerMenuOpen.value) return;
  const container = layerMenuContainerEl.value;
  if (container && !event.composedPath().includes(container)) {
    layerMenuOpen.value = false;
  }
}

function onShellKeyDown(event: KeyboardEvent): void {
  if (isTextEntryTarget(event.target)) {
    return;
  }

  if (event.key === 'Escape') {
    if (layerMenuOpen.value) {
      event.stopPropagation();
      layerMenuOpen.value = false;
      return;
    }
    if (diagDrawerOpen.value) {
      event.stopPropagation();
      diagDrawerOpen.value = false;
      return;
    }
    if (props.selectedElement) {
      event.stopPropagation();
      emit('select-element', null);
    }
    return;
  }

  if (!visibleDetail.value) {
    return;
  }

  if (event.key === '+' || event.key === '=') {
    event.preventDefault();
    stepZoom(1.2);
  } else if (event.key === '-') {
    event.preventDefault();
    stepZoom(1 / 1.2);
  } else if (event.key === '0' || event.key === 'f' || event.key === 'F') {
    event.preventDefault();
    fitToViewport();
  } else if (event.key === '1') {
    event.preventDefault();
    resetOneToOne();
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

  const svgEl = sanitizeDraftSvg(detail.svg, host.ownerDocument);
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
  (elem) => applyHighlight(elem ? elem.refno : props.globalSelectedRefno),
);

watch(
  () => props.globalSelectedRefno,
  (refno) => applyHighlight(props.selectedElement ? props.selectedElement.refno : refno),
);

watch(
  layerMenuOpen,
  (open, _prev, onCleanup) => {
    if (!open) return;
    const ownerDoc = shellEl.value?.ownerDocument ?? document;
    ownerDoc.addEventListener('pointerdown', onDocumentPointerDown, true);
    onCleanup(() => {
      ownerDoc.removeEventListener('pointerdown', onDocumentPointerDown, true);
    });
  },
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
  <section ref="shellEl"
    tabindex="-1"
    class="draft-canvas-shell"
    data-testid="draft-canvas-shell"
    @keydown="onShellKeyDown">
    <header class="draft-toolbar">
      <div class="toolbar-left">
        <button class="tool-btn"
          type="button"
          :title="sidebarCollapsed ? '展开图纸列表' : '收起图纸列表'"
          data-testid="draft-toggle-sidebar"
          @click="emit('toggle-sidebar')">
          <PanelLeftOpen v-if="sidebarCollapsed"
            class="w-3.5 h-3.5" />
          <PanelLeftClose v-else
            class="w-3.5 h-3.5" />
        </button>

        <template v-if="visibleDetail">
          <span class="sheet-badge">{{ visibleDetail.name }}</span>
          <span class="refno-badge font-mono tabular-nums">{{ visibleDetail.refno }}</span>
          <span class="dims-badge font-mono tabular-nums">
            {{ Math.round(visibleDetail.width_mm) }}×{{ Math.round(visibleDetail.height_mm) }} mm
          </span>
        </template>
        <span v-else
          class="text-xs text-muted-foreground">
          请选择左侧图纸
        </span>
      </div>

      <div class="toolbar-right">
        <div class="segmented"
          title="切换图纸底色"
          data-testid="draft-theme-switch">
          <button class="seg-btn"
            type="button"
            :class="theme === 'light' ? 'is-active' : ''"
            data-testid="draft-theme-light"
            @click="emit('update:theme', 'light')">
            <Sun class="w-3.5 h-3.5" />
            <span>白底</span>
          </button>
          <button class="seg-btn"
            type="button"
            :class="theme === 'cad_dark' ? 'is-active' : ''"
            data-testid="draft-theme-dark"
            @click="emit('update:theme', 'cad_dark')">
            <Moon class="w-3.5 h-3.5" />
            <span>CAD 深色</span>
          </button>
        </div>

        <div class="zoom-group">
          <button class="tool-btn"
            type="button"
            title="缩小 (-)"
            :disabled="!visibleDetail"
            @click="stepZoom(1 / 1.2)">
            <Minus class="w-3.5 h-3.5" />
          </button>
          <span class="zoom-readout font-mono tabular-nums">{{ zoomPercent }}%</span>
          <button class="tool-btn"
            type="button"
            title="放大 (+)"
            :disabled="!visibleDetail"
            @click="stepZoom(1.2)">
            <Plus class="w-3.5 h-3.5" />
          </button>
          <button class="tool-btn"
            type="button"
            title="适应窗口 (0 / F)"
            :disabled="!visibleDetail"
            @click="fitToViewport">
            <Maximize2 class="w-3.5 h-3.5" />
          </button>
          <button class="tool-btn font-mono text-[11px]"
            type="button"
            title="实际尺寸 1:1 (1)"
            :disabled="!visibleDetail"
            @click="resetOneToOne">
            1:1
          </button>
        </div>

        <div ref="layerMenuContainerEl"
          class="relative">
          <button class="tool-btn is-bordered"
            type="button"
            :class="layerMenuOpen ? 'is-open' : ''"
            :disabled="!visibleDetail"
            data-testid="draft-layer-toggle"
            @click="layerMenuOpen = !layerMenuOpen">
            <Layers class="w-3.5 h-3.5" />
            <span class="tabular-nums">图层 ({{ visibleLayerCount }}/{{ totalLayerCount }})</span>
          </button>
          <div v-if="layerMenuOpen && visibleDetail"
            class="layer-popover"
            data-testid="draft-layer-popover">
            <div class="layer-popover-head">
              <span>图层可见性</span>
              <div class="flex gap-2 text-[11px]">
                <button class="popover-link text-brand"
                  type="button"
                  @click="emit('set-all-layers', true)">
                  全显
                </button>
                <button class="popover-link text-muted-foreground"
                  type="button"
                  @click="emit('set-all-layers', false)">
                  全隐
                </button>
              </div>
            </div>
            <label v-for="layer in visibleDetail.layers"
              :key="layer.id"
              class="layer-row">
              <input class="layer-checkbox"
                type="checkbox"
                :checked="layerVisibility[layer.id] ?? layer.visible"
                @change="emit('toggle-layer', layer.id)" />
              <span class="truncate flex-1">{{ layer.name }}</span>
              <span class="font-mono text-[10px] text-muted-foreground tabular-nums">{{ layer.item_count }}</span>
            </label>
          </div>
        </div>

        <button v-if="visibleDetail && (visibleDetail.check || visibleDetail.warnings.length > 0)"
          class="status-btn"
          type="button"
          :class="totalMismatches > 0 || visibleDetail.warnings.length > 0 ? 'is-warning' : 'is-success'"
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
      @pointercancel="onPointerUp"
      @auxclick.prevent>
      <div v-if="loading"
        class="loading-overlay">
        <Loader2 class="w-6 h-6 animate-spin text-brand" />
        <span>正在解析图纸与 GW 图形...</span>
      </div>

      <div v-if="displayError"
        class="center-message">
        <div class="error-card">
          <AlertTriangle class="w-5 h-5 shrink-0" />
          <span>{{ displayError }}</span>
        </div>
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
          class="diag-metrics font-mono tabular-nums">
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
        data-testid="draft-element-inspector"
        @pointerdown.stop>
        <div class="inspector-meta">
          <span class="noun-chip">{{ selectedElement.noun ?? 'ELEM' }}</span>
          <span v-if="selectedElement.name"
            class="font-medium text-foreground truncate max-w-[160px]">
            {{ selectedElement.name }}
          </span>
          <span v-if="selectedElement.refno"
            class="font-mono text-muted-foreground tabular-nums">
            {{ selectedElement.refno }}
          </span>
          <span v-if="selectedElement.text"
            class="inspector-text truncate">
            “{{ selectedElement.text }}”
          </span>
        </div>
        <div class="inspector-actions">
          <button v-if="selectedElement.refno"
            class="inspector-secondary-btn"
            type="button"
            data-testid="draft-inspect-properties"
            @click="emit('inspect-properties', selectedElement.refno)">
            <SlidersHorizontal class="w-3.5 h-3.5" />
            <span>属性</span>
          </button>
          <button v-if="selectedElement.refno"
            class="jump-btn"
            type="button"
            data-testid="draft-jump-3d"
            @click="emit('jump-to-3d', selectedElement.refno)">
            <Crosshair class="w-3.5 h-3.5" />
            <span>定位到三维</span>
          </button>
          <button class="icon-close"
            type="button"
            title="关闭选中 (Esc)"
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
  background: hsl(var(--background));
  color: hsl(var(--foreground));
  outline: none;
}

.draft-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  background: hsl(var(--background));
  border-bottom: 1px solid hsl(var(--border));
  flex-wrap: wrap;
}

.toolbar-left,
.toolbar-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.sheet-badge {
  font-size: 12px;
  font-weight: 600;
  color: hsl(var(--foreground));
}

.refno-badge,
.dims-badge {
  padding: 2px 6px;
  border-radius: 4px;
  background: hsl(var(--muted));
  font-size: 11px;
  color: hsl(var(--muted-foreground));
}

.segmented,
.zoom-group {
  display: inline-flex;
  align-items: center;
  background: hsl(var(--muted) / 0.6);
  border: 1px solid hsl(var(--border));
  border-radius: 6px;
  padding: 2px;
  gap: 2px;
}

.seg-btn,
.tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 4px 7px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  color: hsl(var(--muted-foreground));
  text-decoration: none;
  cursor: pointer;
  transition: background-color 0.12s, color 0.12s, box-shadow 0.12s;
}

.tool-btn.is-bordered {
  border: 1px solid hsl(var(--border));
  background: hsl(var(--background));
  color: hsl(var(--foreground));
}

.tool-btn.is-open {
  background: hsl(var(--muted));
  color: hsl(var(--foreground));
}

.seg-btn:hover,
.tool-btn:hover:not(:disabled) {
  background: hsl(var(--muted));
  color: hsl(var(--foreground));
}

.seg-btn.is-active {
  background: hsl(var(--background));
  color: hsl(var(--foreground));
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.tool-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.status-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border-radius: 5px;
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: filter 0.12s;
}

.status-btn.is-warning {
  background: hsl(var(--warning-subtle));
  border: 1px solid hsl(var(--warning) / 0.35);
  color: hsl(var(--warning));
}

.status-btn.is-success {
  background: hsl(var(--success-subtle));
  border: 1px solid hsl(var(--success) / 0.35);
  color: hsl(var(--success));
}

.status-btn:hover {
  filter: brightness(0.97);
}

.zoom-readout {
  min-width: 42px;
  text-align: center;
  font-size: 11px;
  color: hsl(var(--muted-foreground));
}

.layer-popover {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  width: 248px;
  max-height: 300px;
  overflow-y: auto;
  z-index: 30;
  background: hsl(var(--popover));
  color: hsl(var(--popover-foreground));
  border: 1px solid hsl(var(--border));
  border-radius: 8px;
  box-shadow: 0 10px 25px -5px rgba(15, 23, 42, 0.14), 0 4px 10px -4px rgba(15, 23, 42, 0.08);
  padding: 8px;
}

.layer-popover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 6px;
  margin-bottom: 6px;
  border-bottom: 1px solid hsl(var(--border));
  font-size: 11px;
  font-weight: 600;
}

.popover-link {
  border: 0;
  background: transparent;
  padding: 0;
  font-family: inherit;
  cursor: pointer;
}

.popover-link:hover {
  text-decoration: underline;
}

.layer-row {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 4px;
  border-radius: 4px;
  font-size: 12px;
  cursor: pointer;
}

.layer-row:hover {
  background: hsl(var(--muted) / 0.7);
}

.layer-checkbox {
  accent-color: hsl(var(--brand));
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

.draft-viewport.theme-white {
  background: hsl(var(--muted));
}

.draft-viewport.theme-dark {
  background: #0f172a;
}

.draft-stage {
  position: absolute;
  top: 0;
  left: 0;
  transform-origin: 0 0;
  will-change: transform;
}

.draft-viewport.theme-white .draft-stage :deep(svg) {
  box-shadow: 0 4px 20px rgba(15, 23, 42, 0.1), 0 0 0 1px rgba(15, 23, 42, 0.08);
}

.draft-viewport.theme-dark .draft-stage :deep(svg) {
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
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

.draft-viewport.theme-white .draft-stage :deep(.draft-selected) {
  filter: drop-shadow(0 0 1.5px #ea580c) drop-shadow(0 0 3px rgba(234, 88, 12, 0.7));
}

.draft-viewport.theme-dark .draft-stage :deep(.draft-selected) {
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
  color: hsl(var(--muted-foreground));
  pointer-events: none;
  z-index: 15;
}

.draft-viewport.theme-white .loading-overlay {
  background: rgba(255, 255, 255, 0.78);
  color: #0f172a;
  backdrop-filter: blur(2px);
}

.draft-viewport.theme-dark .loading-overlay {
  background: rgba(15, 23, 42, 0.6);
  color: #e2e8f0;
  backdrop-filter: blur(2px);
}

.draft-viewport.theme-dark .center-message {
  color: #94a3b8;
}

.error-card {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: 480px;
  padding: 10px 14px;
  border-radius: 8px;
  background: hsl(var(--danger-subtle));
  border: 1px solid hsl(var(--danger) / 0.35);
  color: hsl(var(--danger));
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.08);
}

.diag-drawer {
  position: absolute;
  top: 10px;
  right: 10px;
  width: 340px;
  max-height: 240px;
  overflow-y: auto;
  z-index: 25;
  background: hsl(var(--popover) / 0.96);
  color: hsl(var(--popover-foreground));
  border: 1px solid hsl(var(--border));
  border-radius: 8px;
  backdrop-filter: blur(8px);
  box-shadow: 0 10px 25px -5px rgba(15, 23, 42, 0.14), 0 4px 10px -4px rgba(15, 23, 42, 0.08);
  padding: 10px 12px;
  font-size: 11px;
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
  color: hsl(var(--muted-foreground));
}

.diag-warnings {
  margin: 6px 0 0;
  padding-left: 16px;
  color: hsl(var(--warning));
}

.element-inspector {
  position: absolute;
  left: 12px;
  bottom: 12px;
  max-width: calc(100% - 24px);
  z-index: 20;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
  padding: 7px 10px;
  background: hsl(var(--popover) / 0.96);
  color: hsl(var(--popover-foreground));
  border: 1px solid hsl(var(--border));
  border-radius: 8px;
  backdrop-filter: blur(8px);
  box-shadow: 0 10px 25px -5px rgba(15, 23, 42, 0.14), 0 4px 10px -4px rgba(15, 23, 42, 0.08);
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
  background: hsl(var(--brand-subtle));
  color: hsl(var(--brand));
  font-size: 10px;
  font-weight: 600;
  font-family: var(--font-mono, monospace);
}

.inspector-text {
  max-width: 240px;
  color: hsl(var(--muted-foreground));
}

.inspector-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.inspector-secondary-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border-radius: 6px;
  border: 1px solid hsl(var(--border));
  background: hsl(var(--background));
  color: hsl(var(--foreground));
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.12s;
}

.inspector-secondary-btn:hover {
  background: hsl(var(--muted));
}

.jump-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border: 0;
  border-radius: 6px;
  background: hsl(var(--primary));
  color: hsl(var(--primary-foreground));
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: opacity 0.12s;
}

.jump-btn:hover {
  opacity: 0.9;
}

.icon-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: hsl(var(--muted-foreground));
  cursor: pointer;
}

.icon-close:hover {
  color: hsl(var(--foreground));
  background: hsl(var(--muted));
}
</style>
