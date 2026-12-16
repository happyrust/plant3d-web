<script setup lang="ts">
import { PanelLeft, PanelBottom, PanelRight } from 'lucide-vue-next';

import { isZoneCollapsed } from '@/composables/usePanelZones';
import { emitCommand } from '@/ribbon/commandBus';

const leftCollapsed = isZoneCollapsed('left');
const bottomCollapsed = isZoneCollapsed('bottom');
const rightCollapsed = isZoneCollapsed('right');

function onToggleLeft() {
  emitCommand('zone.toggleLeft');
}

function onToggleBottom() {
  emitCommand('zone.toggleBottom');
}

function onToggleRight() {
  emitCommand('zone.toggleRight');
}
</script>

<template>
  <div class="layout-toggle-group">
    <button type="button"
      class="layout-toggle-btn layout-toggle-btn--left"
      :aria-pressed="!leftCollapsed"
      title="左侧面板"
      @click="onToggleLeft">
      <PanelLeft class="layout-toggle-icon" />
    </button>
    <button type="button"
      class="layout-toggle-btn layout-toggle-btn--bottom"
      :aria-pressed="!bottomCollapsed"
      title="底部面板"
      @click="onToggleBottom">
      <PanelBottom class="layout-toggle-icon" />
    </button>
    <button type="button"
      class="layout-toggle-btn layout-toggle-btn--right"
      :aria-pressed="!rightCollapsed"
      title="右侧面板"
      @click="onToggleRight">
      <PanelRight class="layout-toggle-icon" />
    </button>
  </div>
</template>

<style scoped>
.layout-toggle-group {
  display: flex;
  gap: 2px;
  padding-right: 8px;
  margin-right: 8px;
  border-right: 1px solid var(--workbench-line);
}
.layout-toggle-btn {
  display: grid;
  place-items: center;
  width: 28px;
  height: 26px;
  border-radius: 3px;
  color: var(--workbench-muted);
}
.layout-toggle-btn[aria-pressed="true"] {
  color: var(--workbench-blue);
  background: var(--workbench-selected);
}
.layout-toggle-btn:hover {
  background: var(--workbench-hover);
}
.layout-toggle-icon {
  width: 16px;
  height: 16px;
}
@media (max-width: 740px) {
  .layout-toggle-group {
    padding-right: 3px;
    margin-right: 3px;
  }
  .layout-toggle-btn { width: 25px; }
}
</style>
