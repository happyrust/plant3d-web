<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

import type { DraftDockContainerApi } from '@/components/dock_panels/draftPanelLayout';

import { popoutDraftViewerPanel } from '@/components/dock_panels/draftPanelLayout';
import DraftCanvas from '@/components/draft/DraftCanvas.vue';
import DraftSheetSidebar from '@/components/draft/DraftSheetSidebar.vue';
import { useDraftStore } from '@/composables/useDraftStore';

const AUTO_COLLAPSE_WIDTH_PX = 540;
const AUTO_EXPAND_WIDTH_PX = 600;

const props = defineProps<{
  params?: {
    containerApi?: DraftDockContainerApi;
  };
}>();

const draft = useDraftStore();
const dockRootEl = ref<HTMLDivElement | null>(null);
const sidebarCollapsed = ref(false);
const autoCollapsedByWidth = ref(false);

let lastObservedWidth = 0;
let resizeObserver: ResizeObserver | null = null;

const canPopout = computed(() => typeof props.params?.containerApi?.addPopoutGroup === 'function');

function applyResponsiveWidth(width: number): void {
  if (width <= 0) return;
  const crossedNarrow = width < AUTO_COLLAPSE_WIDTH_PX && (lastObservedWidth === 0 || lastObservedWidth >= AUTO_COLLAPSE_WIDTH_PX);
  if (crossedNarrow && !sidebarCollapsed.value) {
    sidebarCollapsed.value = true;
    autoCollapsedByWidth.value = true;
  } else if (width >= AUTO_EXPAND_WIDTH_PX && autoCollapsedByWidth.value && sidebarCollapsed.value) {
    sidebarCollapsed.value = false;
    autoCollapsedByWidth.value = false;
  }
  lastObservedWidth = width;
}

function onSidebarCollapsedChange(collapsed: boolean): void {
  autoCollapsedByWidth.value = false;
  sidebarCollapsed.value = collapsed;
}

function toggleSidebar(): void {
  onSidebarCollapsedChange(!sidebarCollapsed.value);
}

function handlePopout(): void {
  const dockApi = props.params?.containerApi;
  if (!dockApi) return;
  popoutDraftViewerPanel(dockApi);
}

onMounted(() => {
  if (dockRootEl.value) {
    applyResponsiveWidth(dockRootEl.value.clientWidth);
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry) {
          applyResponsiveWidth(entry.contentRect.width);
        }
      });
      resizeObserver.observe(dockRootEl.value);
    }
  }
  if (draft.sheets.value.length === 0 && !draft.sheetsLoading.value) {
    void draft.loadSheets({ selectFirstIfEmpty: true });
  }
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  resizeObserver = null;
});
</script>

<template>
  <div ref="dockRootEl"
    class="draft-panel-dock"
    data-testid="draft-panel-dock">
    <DraftSheetSidebar :sheets="draft.filteredSheets.value"
      :total="draft.totalSheets.value"
      :loading="draft.sheetsLoading.value"
      :error="draft.sheetsError.value"
      :notice="draft.sheetsNotice.value"
      :selected-refno="draft.selectedSheetRefno.value"
      :search-query="draft.searchQuery.value"
      :owner-filter="draft.ownerFilter.value"
      :owner-options="draft.ownerOptions.value"
      :collapsed="sidebarCollapsed"
      @update:search-query="draft.searchQuery.value = $event"
      @update:owner-filter="draft.ownerFilter.value = $event"
      @update:collapsed="onSidebarCollapsedChange"
      @select="draft.selectSheet"
      @refresh="draft.loadSheets({ refresh: true })" />
    <DraftCanvas :detail="draft.sheetDetail.value"
      :loading="draft.detailLoading.value"
      :error="draft.detailError.value"
      :theme="draft.theme.value"
      :layer-visibility="draft.layerVisibility.value"
      :selected-element="draft.selectedElement.value"
      :global-selected-refno="draft.globalSelectedRefno.value"
      :can-popout="canPopout"
      :sidebar-collapsed="sidebarCollapsed"
      @update:theme="draft.setTheme"
      @toggle-layer="draft.toggleLayer"
      @set-all-layers="draft.setAllLayersVisible"
      @select-element="draft.selectElement"
      @inspect-properties="draft.openPropertiesForElement"
      @jump-to-3d="draft.jumpTo3D"
      @toggle-sidebar="toggleSidebar"
      @popout="handlePopout" />
  </div>
</template>

<style scoped>
.draft-panel-dock {
  width: 100%;
  height: 100%;
  display: flex;
  overflow: hidden;
  background: hsl(var(--background));
  color: hsl(var(--foreground));
}
</style>
