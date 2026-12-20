<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';

import type { MbdPrimitive } from '@/dimension';

defineProps<{ mbdRecordCount?: number; hasContent?: boolean }>();

// 两处面板共用原有 mbd_kinds 筛选。主开关独立控制呈现，保留类别选择。
const MBD_KIND_LABELS: Readonly<Record<MbdPrimitive['kind'], string>> = {
  linear_dim: '长度尺寸',
  angle_dim: '安装角',
  slope_mark: '坡度',
  weld_mark: '焊缝',
  label: '位号标签',
  leader_line: '引线',
  aid_line: '辅助线',
  aid_arc: '辅助弧',
  aid_circle: '辅助圆',
  aid_point: '辅助点',
  aid_text: '辅助文字',
};
const MBD_KINDS = Object.keys(MBD_KIND_LABELS) as readonly MbdPrimitive['kind'][];

function readMbdKindFilter(): ReadonlySet<string> | null {
  if (typeof window === 'undefined') return null;
  const kinds = (new URLSearchParams(window.location.search).get('mbd_kinds') ?? '')
    .split(',')
    .map(kind => kind.trim().toLowerCase())
    .filter(kind => kind.length > 0);
  return kinds.length > 0 ? new Set(kinds) : null;
}

const mbdKindFilter = ref<ReadonlySet<string> | null>(readMbdKindFilter());
const shownMbdKindCount = computed(() =>
  MBD_KINDS.filter(kind => isMbdKindShown(kind)).length);

function isMbdKindShown(kind: string): boolean {
  return mbdKindFilter.value === null || mbdKindFilter.value.has(kind);
}

function writeMbdKinds(kinds: readonly string[] | null): void {
  const url = new URL(window.location.href);
  if (kinds === null) url.searchParams.delete('mbd_kinds');
  else url.searchParams.set('mbd_kinds', kinds.join(','));
  window.history.pushState({}, '', url);
  window.dispatchEvent(new Event('popstate'));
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
