<script setup lang="ts">
import { computed, ref } from 'vue';

import { isMbdChainSegment } from './dimensionBoundActions';
import { groupVisibility } from './mbdFunctionGroups';

import type { ExternalDimensionRecord } from '../adapters/normalizeExternalDimensions';

const props = defineProps<{
  anchor: ExternalDimensionRecord;
  records: readonly ExternalDimensionRecord[];
  selectedId: string | null;
  hiddenIds: readonly string[];
  locationBlocks?: ReadonlyMap<string, string>;
}>();
const emit = defineEmits<{
  locate: [record: ExternalDimensionRecord];
  toggle: [records: readonly ExternalDimensionRecord[]];
  close: [];
}>();

const panel = ref<HTMLElement | null>(null);
const chain = computed(() => {
  // 必须在面板分组前取来源顺序，同一条链的分段可能分属不同类别。
  const segments = props.records.filter(record =>
    record.chainId === props.anchor.chainId
    && record.mbdSubjectRefno === props.anchor.mbdSubjectRefno
    && isMbdChainSegment(record));
  const seen = new Set<number>();
  for (const { chainSeq } of segments) {
    if (chainSeq === undefined) return { segments, reason: '缺少段序' };
    if (seen.has(chainSeq)) return { segments, reason: '段序重复' };
    seen.add(chainSeq);
  }
  segments.sort((a, b) => a.chainSeq! - b.chainSeq!);
  return { segments, reason: '' };
});
const hidden = computed(() => new Set(props.hiddenIds));
const visibility = computed(() => groupVisibility(chain.value.segments, hidden.value));

function label(record: ExternalDimensionRecord): string {
  return ('formattedLabel' in record.layout && record.layout.formattedLabel) || record.sourceLabel;
}

function reveal(): void {
  panel.value?.focus({ preventScroll: true });
  panel.value?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: 'nearest' });
  panel.value?.scrollIntoView?.({ block: 'start' });
}
defineExpose({ reveal });
</script>

<template>
  <section ref="panel" class="mbd-chain mx-2 my-2 shrink-0 rounded border border-sky-200 bg-sky-50 text-xs text-slate-800"
    tabindex="-1" aria-label="MBD 尺寸链" data-testid="mbd-chain" @keydown.esc.stop="emit('close')">
    <div class="flex flex-wrap items-center gap-2 p-2">
      <strong>尺寸链 · {{ chain.segments.length }} 段</strong>
      <span v-if="visibility === 'mixed'" class="text-slate-600">部分隐藏</span>
      <button type="button" class="ml-auto" data-testid="mbd-chain-toggle"
        @click="emit('toggle', chain.segments)">
        {{ visibility === 'hidden' ? '临时显示整链' : '临时隐藏整链' }}
      </button>
      <button type="button" aria-label="关闭尺寸链" data-testid="mbd-chain-close" @click="emit('close')">关闭</button>
    </div>
    <p class="break-all px-2 pb-1 font-mono text-slate-600">{{ anchor.chainId }}</p>
    <p v-if="chain.reason" class="px-2 pb-1 text-amber-800">{{ chain.reason }}，按来源顺序显示。</p>
    <ol class="m-0 max-h-56 list-none overflow-y-auto p-2 pt-1" aria-label="尺寸段">
      <li v-for="(segment, index) in chain.segments" :key="segment.id">
        <button type="button" class="segment" :data-chain-segment="segment.id"
          :aria-current="segment.id === selectedId ? 'true' : undefined"
          :title="locationBlocks?.get(segment.id) ?? segment.id" :disabled="hidden.has(segment.id) || locationBlocks?.has(segment.id)" @click="emit('locate', segment)">
          <span class="shrink-0 text-slate-600">第 {{ index + 1 }} 段</span>
          <strong class="break-all tabular-nums">{{ label(segment) }}</strong>
          <span class="ml-auto shrink-0">{{ hidden.has(segment.id) ? '已隐藏' : (locationBlocks?.get(segment.id) ?? '定位') }}</span>
        </button>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.mbd-chain:focus-visible { outline: 2px solid #0284c7; }
.mbd-chain button {
  padding: 4px 7px;
  color: #075985;
  background: white;
  border: 1px solid #bae6fd;
  border-radius: 4px;
}
.mbd-chain .segment {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 10px;
  text-align: left;
  margin-top: 3px;
  min-height: 30px;
}
.mbd-chain button:hover:not(:disabled) { border-color: #0284c7; }
.mbd-chain .segment[aria-current] { background: #e0f2fe; border-color: #0284c7; }
.mbd-chain button:disabled { color: #64748b; background: #f8fafc; border-color: #e2e8f0; cursor: default; }
</style>
