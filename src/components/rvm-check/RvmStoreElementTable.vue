<script setup lang="ts">
/**
 * 构件级核对结果表（#128）：列出全部带几何的构件（含通过的、未通过的、派生件、refno 未解出项），
 * 单击任意行展开查看两侧图元种类、包围盒、原因及所属运行；工作台下支持直接按构件 refno 定位到三维视图。
 */
import { computed, ref, watch } from 'vue';

import { ChevronRight, CornerLeftUp, Crosshair } from 'lucide-vue-next';

import { formatAabb, formatDeltaMm, summarizeKinds } from './rvmCheckFormat';
import { derivedBadgeText, elementGradeInfo, reasonKindInfo } from './rvmStoreFormat';
import { useRvmMismatchLocate } from './useRvmMismatchLocate';

import type { RvmStoreElement } from '@/api/rvmCheckStoreApi';

const props = withDefaults(defineProps<{
  rows: RvmStoreElement[];
  /** 按 refno 直接查构件时显示「所属运行」列以便跳到该次运行 */
  showRun?: boolean;
  locatable?: boolean;
}>(), { showRun: false, locatable: false });

const emit = defineEmits<{ 'open-run': [row: RvmStoreElement] }>();

const locator = useRvmMismatchLocate();

const expanded = ref<Record<string, boolean>>({});
const activeKey = ref<string | null>(null);
const pendingKey = ref<string | null>(null);
const notes = ref<Record<string, string>>({});

watch(() => props.rows, () => {
  expanded.value = {};
  activeKey.value = null;
  pendingKey.value = null;
  notes.value = {};
});

const columns = computed(() => 6 + (props.showRun ? 1 : 0) + (props.locatable ? 1 : 0));

function keyOf(row: RvmStoreElement): string {
  return row.key || `${row.run_id}#${row.refno ?? ''}:${row.name}`;
}

function toggle(row: RvmStoreElement): void {
  const key = keyOf(row);
  expanded.value = { ...expanded.value, [key]: !expanded.value[key] };
}

function kindsText(row: RvmStoreElement): string {
  return `E3D ${summarizeKinds(row.baseline_kinds) || '无'} · 生成 ${summarizeKinds(row.generated_kinds) || '无'}`;
}

function canLocate(row: RvmStoreElement): boolean {
  return Boolean((row.refno_resolved && row.refno) || row.name);
}

async function locate(row: RvmStoreElement): Promise<void> {
  const key = keyOf(row);
  pendingKey.value = key;
  try {
    const targetRefno = row.refno_resolved ? row.refno : null;
    const error = await locator.locateElement(row.unit_refno, targetRefno, row.name);
    notes.value = { ...notes.value, [key]: error ?? '' };
    if (!error) activeKey.value = key;
  } finally {
    if (pendingKey.value === key) pendingKey.value = null;
  }
}

function rowClass(row: RvmStoreElement, position: number): string {
  if (activeKey.value === keyOf(row)) return 'bg-sky-50 shadow-[inset_2px_0_0_theme(colors.sky.600)]';
  return position % 2 === 1 ? 'bg-muted/30' : '';
}
</script>

<template>
  <table class="w-full table-fixed text-left text-[11px]" :class="showRun || locatable ? 'min-w-[960px]' : 'min-w-[820px]'" data-testid="rvm-store-element-table">
    <colgroup>
      <col class="w-16" />
      <col class="w-28" />
      <col class="w-16" />
      <col />
      <col class="w-28" />
      <col class="w-24" />
      <col v-if="showRun" class="w-40" />
      <col v-if="locatable" class="w-16" />
    </colgroup>
    <thead class="sticky top-0 z-[1] bg-muted text-muted-foreground">
      <tr class="border-b border-border">
        <th scope="col" class="px-2 py-1 font-medium">结果</th>
        <th scope="col" class="px-2 py-1 font-medium">判档</th>
        <th scope="col" class="px-2 py-1 font-medium">noun</th>
        <th scope="col" class="px-2 py-1 font-medium">构件（名称 / 标记）</th>
        <th scope="col" class="px-2 py-1 font-medium">refno</th>
        <th scope="col" class="px-2 py-1 text-right font-medium">最大轴差 mm</th>
        <th v-if="showRun" scope="col" class="px-2 py-1 font-medium">所属运行</th>
        <th v-if="locatable" scope="col" class="px-2 py-1 font-medium"><span class="sr-only">定位</span></th>
      </tr>
    </thead>
    <tbody>
      <template v-for="(row, position) in rows" :key="keyOf(row)">
        <tr class="cursor-pointer border-b border-border/60 align-top hover:bg-muted/60"
          :class="rowClass(row, position)"
          data-testid="rvm-store-element-row"
          :data-grade="row.grade"
          :data-passed="String(row.passed)"
          @click="toggle(row)">
          <td class="px-2 py-1">
            <span class="whitespace-nowrap rounded border px-1 py-0.5 font-medium"
              :class="row.passed ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-red-200 bg-red-50 text-red-800'"
              data-testid="rvm-store-element-passed">
              {{ row.passed ? '通过' : '未通过' }}
            </span>
          </td>
          <td class="px-2 py-1" :title="elementGradeInfo(row.grade).hint">
            <span class="inline-flex whitespace-nowrap rounded px-1.5 py-0.5 text-[10.5px] ring-1 ring-inset"
              :class="elementGradeInfo(row.grade).badgeClass"
              data-testid="rvm-store-element-grade">
              {{ elementGradeInfo(row.grade).label }}
            </span>
            <span v-if="row.kind_match === false"
              class="ml-1 inline-flex whitespace-nowrap rounded bg-amber-50 px-1 py-0.5 text-[10px] text-amber-800 ring-1 ring-inset ring-amber-200"
              title="包围盒配对上但两侧图元种类不同">
              种类异
            </span>
          </td>
          <td class="px-2 py-1 font-mono" data-testid="rvm-store-element-noun">{{ row.noun || '—' }}</td>
          <td class="px-2 py-1">
            <button type="button"
              class="flex w-full items-start gap-1 text-left"
              :aria-expanded="!!expanded[keyOf(row)]"
              data-testid="rvm-store-element-toggle"
              @click.stop="toggle(row)">
              <ChevronRight class="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground transition-transform" :class="expanded[keyOf(row)] ? 'rotate-90' : ''" aria-hidden="true" />
              <span class="min-w-0 flex-1">
                <span class="break-all font-mono text-[10.5px] text-foreground">{{ row.name || '—' }}</span>
                <span v-if="derivedBadgeText(row.derived, row.derived_kind, row.derived_ordinal)"
                  class="ml-1.5 inline-flex whitespace-nowrap rounded bg-amber-50 px-1 py-0.5 text-[10px] font-medium text-amber-800 ring-1 ring-inset ring-amber-200"
                  data-testid="rvm-store-element-derived">
                  {{ derivedBadgeText(row.derived, row.derived_kind, row.derived_ordinal) }}
                </span>
                <span v-if="!row.refno_resolved"
                  class="ml-1.5 inline-flex whitespace-nowrap rounded bg-rose-50 px-1 py-0.5 text-[10px] font-medium text-rose-800 ring-1 ring-inset ring-rose-200"
                  data-testid="rvm-store-element-unresolved">
                  refno 未解出
                </span>
                <span v-if="notes[keyOf(row)]" class="block text-red-700">{{ notes[keyOf(row)] }}</span>
              </span>
            </button>
          </td>
          <td class="px-2 py-1 font-mono text-[10.5px] text-muted-foreground" data-testid="rvm-store-element-refno">
            {{ row.refno || '—' }}
          </td>
          <td class="px-2 py-1 text-right font-mono" data-testid="rvm-store-element-delta">
            {{ formatDeltaMm(row.max_axis_delta_mm) || '—' }}
          </td>
          <td v-if="showRun" class="px-2 py-1" @click.stop>
            <button type="button"
              class="block truncate text-left font-mono text-[10.5px] text-foreground underline-offset-2 hover:underline"
              :title="`打开所属运行：${row.run_id}`"
              data-testid="rvm-store-element-open-run"
              @click="emit('open-run', row)">
              {{ row.batch_id || '页面单根' }} · {{ row.unit_refno }}
            </button>
          </td>
          <td v-if="locatable" class="whitespace-nowrap px-2 py-1" @click.stop>
            <button v-if="canLocate(row)"
              type="button"
              class="inline-flex items-center gap-0.5 rounded border bg-background px-1.5 py-0.5 hover:bg-muted disabled:opacity-40"
              :class="activeKey === keyOf(row) ? 'border-sky-600 text-sky-700' : 'border-border'"
              :disabled="pendingKey === keyOf(row)"
              :title="row.derived ? '派生件：定位到属主构件' : '在 3D 中选中并飞过去'"
              data-testid="rvm-store-locate-element"
              @click="locate(row)">
              <CornerLeftUp v-if="row.derived || !row.refno_resolved" class="h-3 w-3" aria-hidden="true" />
              <Crosshair v-else class="h-3 w-3" aria-hidden="true" />
              {{ pendingKey === keyOf(row) ? '…' : (row.derived ? '属主' : '定位') }}
            </button>
            <span v-else class="px-1.5 text-muted-foreground">—</span>
          </td>
        </tr>
        <tr v-if="expanded[keyOf(row)]" class="border-b border-border/60" :class="rowClass(row, position)" data-testid="rvm-store-element-detail">
          <td :colspan="columns" class="px-2 pb-2 pt-0.5">
            <dl class="grid grid-cols-1 gap-x-4 gap-y-1 pl-5 text-[10.5px] sm:grid-cols-3">
              <div class="min-w-0">
                <dt class="text-[10px] text-muted-foreground">两侧图元种类</dt>
                <dd class="break-all font-mono">{{ kindsText(row) }}</dd>
              </div>
              <div class="min-w-0">
                <dt class="text-[10px] text-muted-foreground">E3D 包围盒{{ row.aabb_frame ? ` (${row.aabb_frame})` : '' }}</dt>
                <dd class="break-all font-mono">{{ formatAabb(row.baseline_aabb) || '—' }}</dd>
              </div>
              <div class="min-w-0">
                <dt class="text-[10px] text-muted-foreground">生成包围盒{{ row.aabb_frame ? ` (${row.aabb_frame})` : '' }}</dt>
                <dd class="break-all font-mono">{{ formatAabb(row.generated_aabb) || '—' }}</dd>
              </div>
              <div v-if="row.significant_max_axis_delta_mm != null" class="min-w-0">
                <dt class="text-[10px] text-muted-foreground">滤除伪影后最大轴差</dt>
                <dd class="font-mono">{{ formatDeltaMm(row.significant_max_axis_delta_mm) }} mm</dd>
              </div>
              <div v-if="row.tube_from || row.tube_to" class="min-w-0">
                <dt class="text-[10px] text-muted-foreground">派生管身两端</dt>
                <dd class="font-mono">{{ row.tube_from || '—' }} → {{ row.tube_to || '—' }}</dd>
              </div>
              <div v-if="row.reason || row.reason_kind" class="min-w-0 sm:col-span-2">
                <dt class="text-[10px] text-muted-foreground">差异原因</dt>
                <dd>
                  <template v-if="row.reason_kind">
                    <span class="font-medium">{{ reasonKindInfo(row.reason_kind).label }}</span>
                    <span class="ml-1 font-mono text-muted-foreground">{{ row.reason_kind }}</span>
                    <template v-if="row.reason"> · </template>
                  </template>
                  <span>{{ row.reason || '' }}</span>
                </dd>
              </div>
              <div class="min-w-0">
                <dt class="text-[10px] text-muted-foreground">所属运行与单元</dt>
                <dd class="break-all font-mono">{{ row.run_id }} · 单元 {{ row.unit_refno }}</dd>
              </div>
            </dl>
          </td>
        </tr>
      </template>
    </tbody>
  </table>
</template>
