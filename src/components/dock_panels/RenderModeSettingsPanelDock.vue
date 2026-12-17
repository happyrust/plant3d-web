<script setup lang="ts">
import RenderModeSettingsPanel from '@/components/tools/RenderModeSettingsPanel.vue';

defineProps<{
  params: {
    params: unknown;
    api: unknown;
    containerApi: unknown;
  };
}>();
</script>

<template>
  <RenderModeSettingsPanel />
</template>
