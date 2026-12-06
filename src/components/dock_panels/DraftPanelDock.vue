<script setup lang="ts">
import { computed, onMounted } from 'vue';

import type { DraftDockContainerApi } from '@/components/dock_panels/draftPanelLayout';

import { popoutDraftViewerPanel } from '@/components/dock_panels/draftPanelLayout';
import DraftCanvas from '@/components/draft/DraftCanvas.vue';
import DraftSheetSidebar from '@/components/draft/DraftSheetSidebar.vue';
import { useDraftStore } from '@/composables/useDraftStore';

const props = defineProps<{
  params?: {
    containerApi?: DraftDockContainerApi;
  };
}>();

const draft = useDraftStore();

const canPopout = computed(() => typeof props.params?.containerApi?.addPopoutGroup === 'function');

function handlePopout(): void {
  const dockApi = props.params?.containerApi;
  if (!dockApi) return;
  popoutDraftViewerPanel(dockApi);
}

onMounted(() => {
  if (draft.sheets.value.length === 0 && !draft.sheetsLoading.value) {
    void draft.loadSheets({ selectFirstIfEmpty: true });
  }
});
</script>

<template>
  <div class="draft-panel-dock">
    <DraftSheetSidebar :sheets="draft.filteredSheets.value"
      :total="draft.totalSheets.value"
      :loading="draft.sheetsLoading.value"
      :error="draft.sheetsError.value"
      :notice="draft.sheetsNotice.value"
      :selected-refno="draft.selectedSheetRefno.value"
      :search-query="draft.searchQuery.value"
      :owner-filter="draft.ownerFilter.value"
      :owner-options="draft.ownerOptions.value"
      @update:search-query="draft.searchQuery.value = $event"
      @update:owner-filter="draft.ownerFilter.value = $event"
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
      @update:theme="draft.setTheme"
      @toggle-layer="draft.toggleLayer"
      @set-all-layers="draft.setAllLayersVisible"
      @select-element="draft.selectElement"
      @jump-to-3d="draft.jumpTo3D"
      @popout="handlePopout" />
  </div>
</template>

<style scoped>
.draft-panel-dock {
  width: 100%;
  height: 100%;
  display: flex;
  overflow: hidden;
  background: #0d1117;
}
</style>
