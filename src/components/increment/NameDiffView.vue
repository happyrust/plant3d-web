<script setup lang="ts">
/**
 * 增量记录「按名称」视图（ADR-098 / `GET /api/v1/name-diff`）：
 * 同一库内按 E3D `NAME` 原文配对构件、不看参考号；支持最近数据批次、手动两会话对比、
 * 以提资记录为基准对比、类别筛查、只看换号、关键字搜索、单元汇总、逐项变化展开与三维定位。
 */
import { computed, nextTick, ref, watch } from 'vue';

import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  GitCompareArrows,
  LoaderCircle,
  Search,
  TriangleAlert,
  X,
} from 'lucide-vue-next';

import type { TaskListEntryDto } from '@/api/genModelV1Api';

import {
  extractNameDiffBatches,
  formatNameDiffBaseline,
  formatNameDiffChangeBrief,
  formatNameDiffChangeLines,
  formatNameDiffRef,
  formatNameDiffRules,
  formatNameDiffSummary,
  formatNameDiffUnitBaseline,
  formatNameDiffUnitCell,
  formatNameDiffUnitRowCounts,
  nameDiffCategoryLabel,
  nameDiffCategoryTone,
  nameDiffQueryTitle,
  nameDiffTargetRefno,
  parseScopeRefnosInput,
  type NameDiffBatchOption,
  type NameDiffFilterCategory,
} from '@/components/increment/nameDiffFormat';
import { useLocateRefno } from '@/composables/useLocateRefno';
import { useNameDiff, type NameDiffFetcher } from '@/composables/useNameDiff';
import { useSelectionStore } from '@/composables/useSelectionStore';
import { toRefnoKey } from '@/utils/refnoKey';

const props = defineProps<{
  tasks: readonly TaskListEntryDto[];
  initialBatch?: NameDiffBatchOption | null;
  fetcher?: NameDiffFetcher;
}>();

const { locateRefno } = useLocateRefno();
const selectionStore = useSelectionStore();
const store = useNameDiff({ fetcher: props.fetcher });

const batches = computed(() => extractNameDiffBatches(props.tasks));
const unitsExpanded = ref(false);
const extrasExpanded = ref(false);
const viewRef = ref<HTMLElement | null>(null);

watch(
  () => store.report.value,
  async () => {
    await nextTick();
    if (viewRef.value) viewRef.value.scrollTop = 0;
  },
);

watch(
  () => props.initialBatch,
  (batch) => {
    if (batch) {
      void store.pickBatch(batch);
    }
  },
  { immediate: true },
);

const CATEGORY_CHIPS: { key: NameDiffFilterCategory; label: string }[] = [
  { key: '', label: '全部' },
  { key: 'added', label: '新增' },
  { key: 'modified', label: '修改' },
  { key: 'deleted', label: '删除' },
  { key: 'unchanged', label: '未修改' },
];

const toneClass: Record<string, string> = {
  success: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  warn: 'border-amber-200 bg-amber-50 text-amber-800',
  error: 'border-red-200 bg-red-50 text-red-700',
  neutral: 'border-border bg-muted/60 text-foreground/80',
};

function chipCount(cat: NameDiffFilterCategory): number | null {
  const c = store.report.value?.counts;
  if (!c || !cat) return null;
  return c[cat] ?? 0;
}

function appendSelectedScope(): void {
  const refno = selectionStore.selectedRefno.value;
  if (!refno) return;
  const key = toRefnoKey(refno) || refno.trim();
  const list = parseScopeRefnosInput(store.formScope.value);
  if (!list.includes(key)) list.push(key);
  store.formScope.value = list.join(', ');
}

function handleLocate(refno: string | null | undefined): void {
  void locateRefno(refno);
}

const extrasInfo = computed(() => {
  const r = store.report.value;
  if (!r) return null;
  const dups = r.duplicates ?? [];
  const elsewhere = r.same_name_elsewhere ?? [];
  const warnings = r.warnings ?? [];
  const s = r.skipped;
  const skippedText = `无名元素 ${s.unnamed} 个 · 自动命名 ${s.auto_named} 个 · 无名单元 ${s.unnamed_units} 个`;
  const parts = [
    dups.length > 0 ? `重名 ${dups.length}` : '',
    elsewhere.length > 0 ? `他库同名 ${elsewhere.length}` : '',
    warnings.length > 0 ? `告警 ${warnings.length}` : '',
    skippedText,
  ].filter(Boolean);
  return {
    summary: parts.join(' · '),
    dups,
    elsewhere,
    warnings,
  };
});

defineExpose({ pickBatch: store.pickBatch });
</script>

<template>
  <div ref="viewRef" class="flex min-h-0 flex-1 flex-col overflow-y-auto bg-background" data-testid="name-diff-view">
    <!-- 顶部选择区：最近增量批次（最多 4 个避免裁切）+ 单行参数表单 -->
    <div class="shrink-0 space-y-1.5 border-b border-border bg-muted/20 px-3 py-1.5">
      <div class="flex flex-wrap items-center gap-1.5" data-testid="name-diff-batches">
        <span class="shrink-0 text-[11px] font-medium text-muted-foreground">最近批次</span>
        <template v-if="batches.length > 0">
          <button v-for="b in batches.slice(0, 4)"
            :key="b.key"
            type="button"
            class="shrink-0 whitespace-nowrap rounded border px-2 py-0.5 font-mono text-[11px] transition-colors"
            :class="store.pickedBatchKey.value === b.key
              ? 'border-primary bg-primary/10 font-semibold text-primary'
              : 'border-border bg-background text-foreground/80 hover:bg-muted'"
            data-testid="name-diff-batch-chip"
            @click="store.pickBatch(b)">
            库 {{ b.dbnum }} · {{ b.from }}→{{ b.to }}
          </button>
        </template>
        <span v-else class="text-[11px] text-muted-foreground">暂无近期增量批次，可在下方直接填库号对比</span>
      </div>

      <form class="flex flex-wrap items-center gap-1.5" data-testid="name-diff-form" @submit.prevent="store.runManual()">
        <input v-model="store.formDb.value"
          type="text"
          inputmode="numeric"
          placeholder="库号（如 8000）"
          aria-label="库号"
          data-testid="name-diff-input-db"
          class="h-7 w-24 rounded border border-border bg-background px-2 font-mono text-[11px] focus:border-primary focus:outline-none" />
        <input v-model="store.formA.value"
          type="text"
          inputmode="numeric"
          placeholder="基准会话 a"
          aria-label="基准会话"
          data-testid="name-diff-input-a"
          class="h-7 w-22 rounded border border-border bg-background px-2 font-mono text-[11px] focus:border-primary focus:outline-none" />
        <input v-model="store.formB.value"
          type="text"
          inputmode="numeric"
          placeholder="目标会话 b"
          aria-label="目标会话"
          data-testid="name-diff-input-b"
          class="h-7 w-22 rounded border border-border bg-background px-2 font-mono text-[11px] focus:border-primary focus:outline-none" />
        <div class="flex min-w-[170px] flex-1 items-center gap-1">
          <input v-model="store.formScope.value"
            type="text"
            placeholder="范围节点 refno（可选）"
            aria-label="范围节点"
            data-testid="name-diff-input-scope"
            class="h-7 min-w-0 flex-1 rounded border border-border bg-background px-2 font-mono text-[11px] focus:border-primary focus:outline-none" />
          <button type="button"
            class="h-7 shrink-0 rounded border border-border bg-background px-2 text-[11px] hover:bg-muted disabled:opacity-40"
            :disabled="!selectionStore.selectedRefno.value"
            title="追加当前三维选中的节点 refno"
            data-testid="name-diff-add-selection"
            @click="appendSelectedScope()">
            +选中
          </button>
        </div>
        <button type="submit"
          class="inline-flex h-7 shrink-0 items-center gap-1 rounded bg-primary px-2.5 text-[11px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          :disabled="store.loading.value"
          title="a、b 都留空时按上一次提资基准对比"
          data-testid="name-diff-submit">
          <GitCompareArrows class="h-3.5 w-3.5" />
          对比
        </button>
      </form>

      <div v-if="store.formError.value" class="text-[11px] text-destructive" data-testid="name-diff-form-error">
        {{ store.formError.value }}
      </div>
    </div>

    <!-- 主内容区 -->
    <div class="flex flex-1 flex-col px-3 py-1.5">
      <div v-if="!store.query.value" class="flex flex-1 flex-col items-center justify-center gap-2 text-center text-muted-foreground" data-testid="name-diff-idle">
        <GitCompareArrows class="h-7 w-7 opacity-60" />
        <div class="text-xs font-medium text-foreground/80">按类型 + 名称（type + NAME）配对构件</div>
        <div class="max-w-md text-[11px]">
          同库同名不同类型互不混配；选择上方增量批次，或输入库号（如 <code class="font-mono">8000</code>）与两个会话号开始对比；只填库号则以上一次提资状态为基准。
        </div>
      </div>

      <div v-else-if="store.loading.value && !store.report.value" class="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground" data-testid="name-diff-loading">
        <LoaderCircle class="h-4 w-4 animate-spin" />
        正在按名称扫描并对比，请稍候…
      </div>

      <div v-else-if="store.error.value" class="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive" data-testid="name-diff-error">
        <div class="flex items-start gap-2">
          <TriangleAlert class="mt-0.5 h-4 w-4 shrink-0" />
          <div class="min-w-0 flex-1 space-y-1">
            <div>{{ store.error.value }}</div>
            <button type="button" class="text-[11px] font-medium underline" data-testid="name-diff-retry" @click="store.load()">
              重试
            </button>
          </div>
        </div>
      </div>

      <template v-else-if="store.report.value">
        <!-- 概览头与规则 -->
        <div class="mb-1.5 space-y-0.5 rounded-md border border-border bg-muted/20 p-2">
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-xs font-semibold text-foreground">{{ nameDiffQueryTitle(store.query.value) }}</span>
            <LoaderCircle v-if="store.loading.value" class="h-3.5 w-3.5 animate-spin text-muted-foreground" />
            <span class="ml-auto text-[11px] text-muted-foreground" data-testid="name-diff-summary">
              {{ formatNameDiffSummary(store.report.value) }}
            </span>
          </div>
          <div class="text-[11px] text-foreground/80" data-testid="name-diff-baseline">
            {{ formatNameDiffBaseline(store.report.value) }}
          </div>
          <div class="text-[11px] text-muted-foreground" data-testid="name-diff-rules">
            {{ formatNameDiffRules(store.report.value) }}
          </div>
        </div>

        <!-- 类别筛选 + 只看换号 + 搜索 + 翻页 -->
        <div class="mb-1.5 flex flex-wrap items-center gap-1.5">
          <button v-for="chip in CATEGORY_CHIPS"
            :key="chip.key || 'all'"
            type="button"
            class="rounded-full border px-2 py-0.5 text-[11px] transition-colors"
            :aria-pressed="store.category.value === chip.key"
            :class="store.category.value === chip.key
              ? 'border-primary bg-primary text-primary-foreground font-semibold'
              : 'border-border bg-background text-foreground/75 hover:bg-muted'"
            :data-testid="`name-diff-cat-${chip.key || 'all'}`"
            @click="store.setCategory(chip.key)">
            {{ chip.label }}
            <span v-if="chipCount(chip.key) !== null" class="ml-0.5 font-mono tabular-nums">{{ chipCount(chip.key) }}</span>
          </button>

          <label class="ml-1 inline-flex cursor-pointer items-center gap-1 text-[11px] text-foreground/80">
            <input v-model="store.renumberedOnly.value" type="checkbox" class="rounded" data-testid="name-diff-renumbered-only" />
            只看换号
          </label>

          <select v-if="store.availableNouns.value.length > 0 || store.noun.value"
            v-model="store.noun.value"
            aria-label="按类型筛选"
            data-testid="name-diff-noun-filter"
            class="h-7 rounded border border-border bg-background px-1.5 text-[11px] text-foreground focus:border-primary focus:outline-none">
            <option value="">全部类型</option>
            <option
              v-if="store.noun.value && !store.availableNouns.value.includes(store.noun.value)"
              :value="store.noun.value">
              {{ store.noun.value }}
            </option>
            <option v-for="n in store.availableNouns.value" :key="n" :value="n">{{ n }}</option>
          </select>

          <div class="relative ml-auto min-w-[160px]">
            <Search class="pointer-events-none absolute left-2 top-1.5 h-3.5 w-3.5 text-muted-foreground" />
            <input v-model="store.search.value"
              type="search"
              placeholder="搜名称 / refno / 单元 / 变化…"
              aria-label="筛选结果行"
              data-testid="name-diff-search"
              class="h-7 w-full rounded border border-border bg-background pl-7 pr-6 text-[11px] focus:border-primary focus:outline-none" />
            <button v-if="store.search.value"
              type="button"
              class="absolute right-1.5 top-1.5 text-muted-foreground hover:text-foreground"
              aria-label="清空搜索"
              @click="store.search.value = ''">
              <X class="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <!-- 交付单元汇总表 -->
        <section v-if="store.unitSummary.value.total > 0" class="mb-1.5 rounded-md border border-border" data-testid="name-diff-units">
          <button type="button"
            class="flex w-full items-center gap-1.5 bg-muted/30 px-3 py-1.5 text-left text-[11px] font-medium text-foreground hover:bg-muted/50"
            @click="unitsExpanded = !unitsExpanded">
            <component :is="unitsExpanded ? ChevronDown : ChevronRight" class="h-3.5 w-3.5 text-muted-foreground" />
            <span>
              交付单元汇总（共 {{
                store.unitSummary.value.matched !== store.unitSummary.value.total
                  ? `${store.unitSummary.value.matched} / ${store.unitSummary.value.total}`
                  : store.unitSummary.value.total
              }} 个 · 关注 {{ store.unitSummary.value.notable }} 个）
            </span>
          </button>
          <div v-if="unitsExpanded" class="max-h-56 divide-y divide-border/60 overflow-y-auto">
            <div v-for="u in store.unitSummary.value.shown"
              :key="`${u.noun}:${u.name}:${u.refno}`"
              class="flex flex-wrap items-center gap-2 px-3 py-1.5 text-[11px]"
              data-testid="name-diff-unit-row">
              <span class="rounded border px-1.5 py-0 text-[10px] font-medium" :class="toneClass[nameDiffCategoryTone(u.category)]">
                {{ nameDiffCategoryLabel(u.category) }}
              </span>
              <span class="font-mono font-medium text-foreground">{{ u.name }}</span>
              <span class="text-muted-foreground">{{ u.noun }}</span>
              <span class="font-mono text-foreground/75">{{ formatNameDiffRef(u) }}</span>
              <span v-if="u.renumbered" class="rounded border border-sky-200 bg-sky-50 px-1 text-[10px] text-sky-700">换号</span>
              <span v-if="u.never_published" class="rounded border border-amber-200 bg-amber-50 px-1 text-[10px] text-amber-800">从未提资</span>
              <span v-if="u.superseded_refno" class="rounded border border-emerald-200 bg-emerald-50 px-1 text-[10px] text-emerald-700">
                接替 {{ u.superseded_refno }}
              </span>
              <span v-if="formatNameDiffUnitBaseline(u)" class="text-muted-foreground">{{ formatNameDiffUnitBaseline(u) }}</span>
              <span v-if="formatNameDiffUnitRowCounts(u)" class="text-muted-foreground">{{ formatNameDiffUnitRowCounts(u) }}</span>
              <button v-if="nameDiffTargetRefno(u)"
                type="button"
                class="ml-auto inline-flex h-5 items-center gap-0.5 rounded border border-border bg-background px-1.5 text-[10px] text-primary hover:bg-muted"
                title="在三维视口定位该单元"
                data-testid="name-diff-unit-locate"
                @click="handleLocate(nameDiffTargetRefno(u))">
                <Crosshair class="h-3 w-3" />
                定位
              </button>
            </div>
          </div>
        </section>

        <!-- 有名构件行列表 -->
        <div class="rounded-md border border-border">
          <div v-if="store.visibleRows.value.length === 0" class="py-8 text-center text-xs text-muted-foreground" data-testid="name-diff-empty-rows">
            {{ store.rawRows.value.length > 0 ? '当前搜索/筛选条件下没有匹配行' : '本类别下没有变更构件' }}
          </div>
          <div v-else class="divide-y divide-border/60">
            <div v-for="r in store.visibleRows.value"
              :key="store.nameDiffRowKey(r)"
              class="cursor-pointer px-3 py-1.5 text-[11px] hover:bg-muted/30"
              data-testid="name-diff-row"
              @click="store.toggleRowExpand(store.nameDiffRowKey(r))">
              <div class="flex flex-wrap items-center gap-2">
                <span class="rounded border px-1.5 py-0 text-[10px] font-medium" :class="toneClass[nameDiffCategoryTone(r.category)]">
                  {{ nameDiffCategoryLabel(r.category) }}
                </span>
                <span class="font-mono text-xs font-medium text-foreground">{{ r.name }}</span>
                <span class="text-muted-foreground">{{ r.noun }}</span>
                <span class="font-mono text-foreground/75">{{ formatNameDiffRef(r) }}</span>
                <span v-if="r.renumbered" class="rounded border border-sky-200 bg-sky-50 px-1 text-[10px] text-sky-700" data-testid="name-diff-renumbered-badge">
                  换号
                </span>
                <span v-if="r.never_published" class="rounded border border-amber-200 bg-amber-50 px-1 text-[10px] text-amber-800">
                  从未提资
                </span>
                <span class="text-muted-foreground">
                  所属：{{ formatNameDiffUnitCell(r).text }}
                </span>
                <button v-if="nameDiffTargetRefno(r)"
                  type="button"
                  class="ml-auto inline-flex h-6 items-center gap-1 rounded border border-border bg-background px-2 text-[11px] text-primary hover:bg-muted"
                  title="在三维视口定位构件"
                  data-testid="name-diff-locate"
                  @click.stop="handleLocate(nameDiffTargetRefno(r))">
                  <Crosshair class="h-3 w-3" />
                  定位
                </button>
              </div>
              <div v-if="formatNameDiffChangeBrief(r) && store.expandedRowKey.value !== store.nameDiffRowKey(r)" class="mt-0.5 pl-1 text-foreground/75">
                {{ formatNameDiffChangeBrief(r) }}
              </div>
              <div v-if="store.expandedRowKey.value === store.nameDiffRowKey(r)"
                class="mt-1 cursor-text space-y-0.5 rounded bg-muted/40 px-2 py-1.5 text-[11px]"
                data-testid="name-diff-row-detail"
                @click.stop>
                <div v-for="(line, i) in formatNameDiffChangeLines(r)" :key="i" class="text-foreground/85">
                  · {{ line }}
                </div>
                <div v-if="formatNameDiffChangeLines(r).length === 0" class="text-muted-foreground">
                  仅参考号变化，几何与提资属性无差异
                </div>
              </div>
            </div>
          </div>

          <div class="flex items-center justify-between border-t border-border bg-muted/20 px-3 py-1.5 text-[11px] text-muted-foreground">
            <span>第 {{ store.pageNumber.value }} 页 · 显示 {{ store.visibleRows.value.length }} / {{ store.rawRows.value.length }} 条</span>
            <div class="flex items-center gap-1.5">
              <button type="button"
                class="inline-flex h-6 items-center gap-0.5 rounded border border-border bg-background px-2 hover:bg-muted disabled:opacity-40"
                :disabled="!store.canGoPrev.value"
                data-testid="name-diff-prev"
                @click="store.goPage(-1)">
                <ChevronLeft class="h-3 w-3" />
                上一页
              </button>
              <button type="button"
                class="inline-flex h-6 items-center gap-0.5 rounded border border-border bg-background px-2 hover:bg-muted disabled:opacity-40"
                :disabled="!store.canGoNext.value"
                data-testid="name-diff-next"
                @click="store.goPage(1)">
                下一页
                <ChevronRight class="h-3 w-3" />
              </button>
            </div>
          </div>
        </div>

        <!-- 底部诊断与跳过计数 -->
        <div v-if="extrasInfo" class="mt-2.5 rounded-md border border-border bg-muted/20 text-[11px]" data-testid="name-diff-extras">
          <button type="button"
            class="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-muted-foreground hover:text-foreground"
            @click="extrasExpanded = !extrasExpanded">
            <component :is="extrasExpanded ? ChevronDown : ChevronRight" class="h-3.5 w-3.5" />
            <span>{{ extrasInfo.summary }}</span>
          </button>
          <div v-if="extrasExpanded" class="space-y-1 border-t border-border/60 px-3 py-2 text-foreground/80">
            <div v-for="(d, i) in extrasInfo.dups" :key="`dup-${i}`">
              重名未配对：{{ d.name }}<template v-if="d.noun"> [{{ d.noun }}]</template>（{{ d.side }} 侧，{{ d.refnos.join(', ') }}）
            </div>
            <div v-for="(e, i) in extrasInfo.elsewhere" :key="`else-${i}`">
              他库同名：{{ e.name }}<template v-if="e.noun"> [{{ e.noun }}]</template>（库 {{ e.dbnum }} · {{ e.refno }}）
            </div>
            <div v-for="(w, i) in extrasInfo.warnings" :key="`warn-${i}`" class="text-amber-800">
              {{ w }}
            </div>
            <div v-if="extrasInfo.dups.length === 0 && extrasInfo.elsewhere.length === 0 && extrasInfo.warnings.length === 0">
              无重名或异常告警
            </div>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>
