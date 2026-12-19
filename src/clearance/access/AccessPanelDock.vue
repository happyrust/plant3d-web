<script setup lang="ts">
import { accessKind } from './accessKind';
import AccessPanel from './AccessPanel.vue';
</script>

<template>
  <AccessPanel :key="accessKind" :kind="accessKind" />
</template>
