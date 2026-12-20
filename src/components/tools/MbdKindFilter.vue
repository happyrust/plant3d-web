<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';

import type { MbdPrimitive } from '@/dimension';

import { MBD_KINDS, MBD_KIND_LABELS, readMbdKinds, writeMbdKinds } from '@/utils/mbdKindFilter';

defineProps<{ mbdRecordCount?: number; hasContent?: boolean }>();

function readMbdKindFilter() {
  return typeof window === 'undefined' ? null : readMbdKinds(window.location.search);
}

const mbdKindFilter = ref<ReadonlySet<string> | null>(readMbdKindFilter());
const shownMbdKindCount = computed(() =>
  MBD_KINDS.filter(kind => isMbdKindShown(kind)).length);

function isMbdKindShown(kind: string): boolean {
  return mbdKindFilter.value === null || mbdKindFilter.value.has(kind);
}

function setMbdKindShown(kind: string, shown: boolean): void {
  const next = new Set(mbdKindFilter.value ?? MBD_KINDS);
  if (shown) next.add(kind);
  else next.delete(kind);
  if (next.size === 0) return;
  writeMbdKinds(
    next.size === MBD_KINDS.length ? null : MBD_KINDS.filter(item => next.has(item)),
  );
}

function showOnlyMbdKind(kind: MbdPrimitive['kind']): void {
  if (mbdKindFilter.value?.size === 1 && mbdKindFilter.value.has(kind)) return;
  writeMbdKinds([kind]);
}

function showAllMbdKinds(): void {
  writeMbdKinds(null);
}

function syncFromLocation() {
  mbdKindFilter.value = readMbdKindFilter();
}
onMounted(() => window.addEventListener('popstate', syncFromLocation));
onUnmounted(() => window.removeEventListener('popstate', syncFromLocation));
</script>

<template>
  <div class="mbd-kinds">
    <div class="kind-actions">
      <span class="font-semibold">MBD 图元类别<template v-if="mbdRecordCount !== undefined">（已载入 {{ mbdRecordCount }} 条）</template></span>
      <span class="kind-buttons">
        <button type="button"
          class="rounded border px-1.5 py-0.5"
          data-testid="mbd-kind-only-linear"
          @click="showOnlyMbdKind('linear_dim')">
          只看长度
        </button>
        <button type="button"
          class="rounded border px-1.5 py-0.5 disabled:opacity-40"
          data-testid="mbd-kind-all"
          :disabled="mbdKindFilter === null"
          @click="showAllMbdKinds()">
          全部
        </button>
      </span>
    </div>
    <p v-if="mbdKindFilter && !mbdRecordCount && hasContent"
      role="status">
      当前筛选没有匹配的标注，请更换类别或恢复全部。
    </p>
    <div class="kind-options">
      <label v-for="kind in MBD_KINDS"
        :key="kind"
        class="kind-option">
        <input type="checkbox"
          :data-mbd-kind="kind"
          :checked="isMbdKindShown(kind)"
          :disabled="isMbdKindShown(kind) && shownMbdKindCount === 1"
          @change="setMbdKindShown(kind, ($event.target as HTMLInputElement).checked)" />
        <span>{{ MBD_KIND_LABELS[kind] }}</span>
      </label>
    </div>
  </div>
</template>

<style scoped>
.kind-actions, .kind-buttons, .kind-options, .kind-option {
  display: flex;
  align-items: center;
  gap: 4px;
}
.kind-actions { justify-content: space-between; flex-wrap: wrap; }
.kind-options { flex-wrap: wrap; gap: 4px 12px; margin-top: 6px; }
.kind-option { cursor: pointer; white-space: nowrap; }
.kind-option input { accent-color: var(--workbench-blue); }
</style>
