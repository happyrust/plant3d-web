<script setup lang="ts">
import { computed } from 'vue';

import { useUnitSettingsStore } from '@/composables/useUnitSettingsStore';
import { useXeokitMeasurementStyleStore } from '@/composables/useXeokitMeasurementStyleStore';
import { convertLength } from '@/utils/unitFormat';

const measurementStyle = useXeokitMeasurementStyleStore();
const unitSettings = useUnitSettingsStore();
const elevationDatumDisplayValue = computed(() => convertLength(
  measurementStyle.state.elevationDatum,
  'm',
  unitSettings.displayUnit.value,
));

function updateDatumElevation(raw: string): void {
  const parsed = Number(raw);
  measurementStyle.updateStyle({
    elevationDatum: Number.isFinite(parsed)
      ? convertLength(parsed, unitSettings.displayUnit.value, 'm')
      : 0,
  });
}

function resetDatumElevation(): void {
  measurementStyle.updateStyle({ elevationDatum: 0 });
}
</script>

<template>
  <div class="m-section">
    <div class="m-field">
      <label for="measurement-datum">标高基准</label>
      <div class="m-input">
        <input id="measurement-datum"
          type="number"
          step="0.001"
          data-testid="measurement-elevation-datum"
          :value="elevationDatumDisplayValue"
          @change="updateDatumElevation(($event.target as HTMLInputElement).value)" />
        <span>{{ unitSettings.displayUnit.value }}</span>
        <button type="button" class="shrink-0" @click="resetDatumElevation">归零</button>
      </div>
    </div>
  </div>
</template>
