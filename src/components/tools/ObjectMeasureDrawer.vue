<script setup lang="ts">
import { RotateCcw, X } from 'lucide-vue-next';

defineProps<{
  title?: string;
  statusText: string;
  sourceRefno?: string | null;
  targetRefno?: string | null;
  busy?: boolean;
  canReset?: boolean;
}>();

defineEmits<{
  close: [];
  reset: [];
}>();
</script>

<template>
  <section class="measure-pane m-float"
    data-testid="object-measure-drawer"
    aria-label="构件最近点测量"
    @pointerdown.stop
    @wheel.stop
    @click.stop>
    <header class="m-heading">
      <span>{{ title || '构件最近点测量' }}</span>
      <button type="button" class="m-icon" title="关闭构件最近点测量" @click="$emit('close')"><X /></button>
    </header>
    <div class="m-scroll">
      <div class="m-section" :aria-busy="busy">
        <div class="m-field">
          <span>第一个构件</span>
          <strong v-if="sourceRefno">{{ sourceRefno }}</strong>
          <span v-else class="m-value">等待选择</span>
        </div>
        <div class="m-field">
          <span>第二个构件</span>
          <strong v-if="targetRefno">{{ targetRefno }}</strong>
          <span v-else :class="sourceRefno ? 'm-value' : 'm-subtle'">{{ sourceRefno ? '等待选择' : '—' }}</span>
        </div>
        <p class="m-help" role="status">{{ statusText }}</p>
      </div>
      <div class="m-section">
        <div class="m-actions">
          <button type="button" :disabled="!canReset" @click="$emit('reset')">
            <RotateCcw />
            重置选择
          </button>
          <button type="button" @click="$emit('close')">结束测量</button>
        </div>
      </div>
    </div>
  </section>
</template>
