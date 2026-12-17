<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue';

import {
  Check,
  Copy,
  Crosshair,
  Eye,
  EyeOff,
  Repeat2,
  Trash2,
} from 'lucide-vue-next';

import type { XeokitMeasurementRecord } from '@/composables/useToolStore';
import type { LengthUnit } from '@/composables/useUnitSettingsStore';

import { formatMeasurementRecordLabel } from '@/utils/xeokitMeasurementFormat';

const props = defineProps<{
  x: number;
  y: number;
  record: XeokitMeasurementRecord;
  axisBreakdownEnabled: boolean;
  displayUnit: LengthUnit;
  usesDistanceUnit?: boolean;
  canRepeat: boolean;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'toggle-axis'): void;
  (e: 'change-unit', unit: LengthUnit): void;
  (e: 'copy-value'): void;
  (e: 'copy-components'): void;
  (e: 'repeat'): void;
  (e: 'locate'): void;
  (e: 'toggle-visible'): void;
  (e: 'remove'): void;
}>();

const UNIT_OPTIONS: readonly LengthUnit[] = ['mm', 'cm', 'm'];

const isDistance = computed(() => props.record.kind === 'distance');
const isPerpendicular = computed(() => props.record.kind === 'distance' && !!props.record.perpendicular);
/** 距离可以有独立单位，标高和高差跟随全局单位。 */
const supportsUnit = computed(() => props.record.kind !== 'angle');
const kindLabel = computed(() => formatMeasurementRecordLabel(props.record));
const copyValueLabel = computed(() => {
  switch (props.record.kind) {
    case 'distance':
      return '复制距离值';
    case 'angle':
      return '复制角度值';
    case 'elevation_point':
      return '复制标高值';
    case 'elevation_delta':
      return '复制高差值';
  }
  return '复制值';
});
const visibilityLabel = computed(() => (props.record.visible ? '隐藏当前测量' : '显示当前测量'));

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  event.stopPropagation();
  emit('close');
}

onMounted(() => {
  window.addEventListener('keydown', onWindowKeydown, true);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKeydown, true);
});
</script>

<template>
  <div class="absolute inset-0" style="z-index: 960" data-testid="measurement-context-menu-root">
    <div data-testid="measurement-context-menu-backdrop"
      class="absolute inset-0"
      @pointerdown.stop="emit('close')"
      @contextmenu.prevent.stop="emit('close')" />
    <div data-testid="measurement-context-menu"
      class="measure-pane measure-context"
      :style="{ left: `${x}px`, top: `${y}px` }"
      @wheel.stop
      @pointerdown.stop
      @contextmenu.prevent.stop>
      <div class="m-heading">
        {{ kindLabel }}
      </div>

      <button v-if="isDistance"
        type="button"
        data-testid="measurement-menu-display-axis"
        class="m-plain"
        :aria-pressed="axisBreakdownEnabled"
        @click="emit('toggle-axis')">
        <Check v-if="axisBreakdownEnabled" />
        <span v-else class="w-[15px]" />
        <span>{{ isPerpendicular ? '显示垂直和水平分量' : '显示轴向分量' }}</span>
      </button>

      <div v-if="supportsUnit" data-testid="measurement-menu-change-unit" class="m-row">
        <span class="m-subtle">{{ usesDistanceUnit ? '距离单位' : '全局单位' }}</span>
        <button v-for="unit in UNIT_OPTIONS"
          :key="unit"
          type="button"
          :aria-pressed="displayUnit === unit"
          :data-testid="`measurement-menu-unit-${unit}`"
          @click="emit('change-unit', unit)">
          {{ unit }}
        </button>
      </div>

      <hr />

      <button type="button" data-testid="measurement-menu-copy-value" class="m-plain" @click="emit('copy-value')">
        <Copy />
        <span>{{ copyValueLabel }}</span>
      </button>

      <button v-if="isDistance"
        type="button"
        data-testid="measurement-menu-copy-components"
        class="m-plain"
        @click="emit('copy-components')">
        <Copy />
        <span>{{ isPerpendicular ? '复制垂直和水平分量' : '复制轴向分量' }}</span>
      </button>

      <hr />

      <button v-if="isDistance && canRepeat"
        type="button"
        data-testid="measurement-menu-repeat"
        class="m-plain"
        @click="emit('repeat')">
        <Repeat2 />
        <span>从终点继续测量</span>
      </button>

      <button type="button" data-testid="measurement-menu-locate" class="m-plain" @click="emit('locate')">
        <Crosshair />
        <span>定位到测量</span>
      </button>

      <button type="button"
        data-testid="measurement-menu-toggle-visible"
        class="m-plain"
        @click="emit('toggle-visible')">
        <component :is="record.visible ? EyeOff : Eye" />
        <span>{{ visibilityLabel }}</span>
      </button>

      <button type="button" data-testid="measurement-menu-remove" class="m-plain remove" @click="emit('remove')">
        <Trash2 />
        <span>删除测量</span>
      </button>
    </div>
  </div>
</template>

<style scoped lang="scss">
.measure-context {
  position: absolute;
  width: min(208px, 100%);
  max-height: 100%;
  overflow: auto;
  overscroll-behavior: contain;
  box-shadow: 0 3px 13px rgb(23 45 67 / 20%);
  border-radius: 3px;
  border: 1px solid var(--m-line);
  padding-bottom: 3px;

  > .m-plain {
    width: 100%;
    justify-content: flex-start;
    gap: 8px;
    padding: 5px 9px;
    border-radius: 0;
  }
  > .remove { color: #ae2731; }
  .m-row { padding: 5px 9px; }
  hr { border-color: var(--m-line); margin-block: 2px; }
}
</style>
