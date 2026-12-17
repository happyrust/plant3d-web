<script setup lang="ts">
import { useToolStore } from '@/composables/useToolStore';

defineProps<{
  title?: string;
  statusText: string;
}>();

const store = useToolStore();
</script>

<template>
  <section class="measure-pane m-float measurement-wizard-card" data-testid="measurement-wizard">
    <header class="m-heading">
      <span class="wizard-title">{{ title || '点到面测量' }}</span>
      <button type="button" class="wizard-btn-cancel" @click="store.setToolMode('none')">取消测量</button>
    </header>
    <p class="m-section m-scroll wizard-step-text" role="status">{{ statusText }}</p>
  </section>
</template>
