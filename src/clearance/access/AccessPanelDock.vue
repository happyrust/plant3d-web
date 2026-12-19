<script setup lang="ts">
import { defineAsyncComponent } from 'vue';

import { accessKind } from './accessKind';
import AccessPanel from './AccessPanel.vue';

const Preview = defineAsyncComponent(() => import('../workbench/Preview.vue'));
const Workbench = defineAsyncComponent(() => import('../workbench/Workbench.vue'));
</script>

<template>
  <Preview v-if="accessKind === 'preview'" />
  <Workbench v-else-if="accessKind === 'workbench'" />
  <AccessPanel v-else :key="accessKind" :kind="accessKind" />
</template>
