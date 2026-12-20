<script setup lang="ts">
import { ref, watch } from 'vue';

import type { DimensionLayer } from '@/dimension';

import { useViewerContext } from '@/composables/useViewerContext';

const { dimensionSystem } = useViewerContext();
const layers = [
  { id: 'pipe-row', label: '排管间距' },
  { id: 'mbd', label: 'MBD 标注' },
] as const;
const visible = ref<Record<DimensionLayer, boolean>>({ 'pipe-row': true, mbd: true });

watch(() => dimensionSystem.value?.externalRegistry, (registry, _, onCleanup) => {
  if (!registry) {
    visible.value = { 'pipe-row': true, mbd: true };
    return;
  }
  onCleanup(registry.subscribe(() => {
    for (const { id } of layers) visible.value[id] = registry.isLayerVisible(id);
  }));
}, { immediate: true });

function toggle(layer: DimensionLayer, event: Event) {
  const input = event.target as HTMLInputElement;
  dimensionSystem.value?.externalRegistry.setLayerVisible(layer, input.checked);
}
</script>

<template>
  <div class="layer-controls" role="group" aria-label="三维标注显示" data-testid="dimension-visibility">
    <label v-for="layer in layers" :key="layer.id">
      <input type="checkbox" :data-testid="'show-' + layer.id" :checked="visible[layer.id]"
        :disabled="!dimensionSystem" @change="toggle(layer.id, $event)" />
      {{ layer.label }}
    </label>
    <slot />
  </div>
</template>

<style scoped>
.layer-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  font-size: 12px;
  line-height: 1.5;
  accent-color: var(--workbench-blue);
}
.layer-controls label { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
</style>
