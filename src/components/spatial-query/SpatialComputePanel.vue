<template>
  <div class="measure-pane m-dock bran-clearance" data-testid="bran-clearance-panel">
    <div class="m-heading">
      <span>{{ supportMode ? "支吊架空间计算" : "管道与结构净距" }}</span>
      <span v-if="!supportMode && spatialCompute.hasPersistenceContext.value" class="m-subtle" role="status">
        {{ spatialCompute.persistenceLabel.value }}
      </span>
    </div>
    <div v-if="!supportMode && spatialCompute.persistenceError.value" class="m-section m-error" role="alert">
      {{ spatialCompute.persistenceError.value }}
      <button type="button" @click="spatialCompute.persistRecords()">重试保存</button>
    </div>
    <div class="m-section modes">
      <button :aria-pressed="!supportMode && !along" @click="supportMode = false; along = false">整管净距</button>
      <button data-testid="along-mode" :aria-pressed="!supportMode && along" @click="supportMode = false; enterAlong()">沿线自动测量</button>
      <button data-testid="support-mode" :aria-pressed="supportMode" @click="supportMode = true">支吊架</button>
    </div>
    <SupportCalculationPanel v-if="supportMode" />
    <AlongRoutePanel v-if="!supportMode && along" />
    <form v-if="!supportMode && !along" class="m-section" @submit.prevent="runComputeScenario">
      <div class="m-field">
        <label for="bran-source">管道编号</label>
        <div class="m-input">
          <input id="bran-source"
            v-model="computeState.suppoRefno"
            type="text"
            :placeholder="currentScenarioMeta.exampleRefno"
            :title="currentScenarioMeta.sourceHelp"
            spellcheck="false" />
          <button type="button" class="shrink-0" title="读取所选管道编号" @click="applyComputeSelection">
            读取选中
          </button>
        </div>
      </div>
      <label class="m-field">
        <span>目标结构</span>
        <select v-model="computeState.structureCategory" data-testid="structure-category">
          <option value="all">按类型筛选</option>
          <option value="wall">墙</option>
          <option value="column">柱</option>
          <option value="beam">梁</option>
          <option value="slab">板</option>
        </select>
      </label>
      <label class="m-field">
        <span>搜索半径</span>
        <span class="m-input">
          <input v-model="computeState.searchRadius" type="number" min="0" step="any" placeholder="5000" />
          <span>mm</span>
        </span>
      </label>
      <template v-if="computeState.structureCategory === 'column' || computeState.structureCategory === 'beam'">
        <label class="m-field">
          <span>轴线容差</span>
          <span class="m-input">
            <input v-model="computeState.structuralAngleDeg"
              data-testid="structural-angle"
              type="number"
              min="0"
              max="45"
              step="any"
              placeholder="5" />
            <span>°</span>
          </span>
        </label>
        <p class="m-help">按世界坐标轴识别水平梁和竖直柱，排除斜向、弯曲和无轴线构件。</p>
      </template>
      <details class="m-inline-fold">
        <summary>类型筛选与垂直距</summary>
        <div class="m-stack">
          <label v-if="computeState.structureCategory === 'all'">
            目标类型
            <input v-model="computeState.targetNouns"
              type="text"
              data-testid="bran-target-nouns"
              placeholder="半径内全部类型" />
          </label>
          <label>
            按高差计算的类型（Z 轴）
            <input v-model="computeState.verticalNouns"
              type="text"
              data-testid="bran-vertical-nouns"
              placeholder="全部按三维最近距" />
          </label>
          <p class="m-help">楼板取管底至板顶或管顶至板底的高差，投影无重叠时也适用。</p>
          <label>
            排除类型
            <input v-model="computeState.excludeNouns"
              type="text"
              data-testid="bran-exclude-nouns"
              placeholder="如 WELD,ATTA" />
          </label>
          <p class="m-help">用英文逗号分隔，排除优先。</p>
        </div>
      </details>
      <label class="m-check" data-testid="bran-auto-follow">
        <input type="checkbox" :checked="autoFollowSelection" @change="onAutoFollowChange" />
        选中管道或管件后自动计算
      </label>
      <div class="m-actions">
        <button type="submit"
          class="m-primary"
          :disabled="computeState.loading || isComputeBusy"
          data-testid="bran-compute-run">
          <Loader2 v-if="computeState.loading" class="animate-spin" />
          {{ computeState.loading ? '计算中…' : '计算并定位' }}
        </button>
        <button type="button"
          class="m-link"
          data-testid="bran-jump-pipe-nearby"
          :title="linkSource ? '查看 ' + linkSource + ' 周边的管道' : '打开管道距离'"
          @click="jumpToPipeNearbyClearance">
          查看周边管道
          <ArrowRight />
        </button>
      </div>
      <p v-if="computeState.error" class="m-error" role="alert">{{ computeState.error }}</p>
    </form>

    <InsulationPanel v-if="!supportMode && !along" :branches="[computeState.suppoRefno]" :radius="Number(computeState.searchRadius || 5000)"
      :structure="{ category: computeState.structureCategory, nouns: computeState.targetNouns,
                    exclude: computeState.excludeNouns, angle: Number(computeState.structuralAngleDeg || 5) }"
      :displayed="true" />
    <div v-if="!supportMode && !along" class="m-section" data-testid="bran-inspect-block">
      <div class="m-actions">
        <button type="button"
          :disabled="(conditionsChanged || !computeState.annotationCandidates.length) && !branInspectMode"
          data-testid="bran-xray-toggle"
          :aria-pressed="branInspectMode === 'xray'"
          title="保留管道和标注对象，淡化其余构件"
          @click="toggleBranInspect('xray')">
          {{ branInspectMode === 'xray' ? '取消淡化' : '淡化其他' }}
        </button>
        <button type="button"
          :disabled="(conditionsChanged || !computeState.annotationCandidates.length) && !branInspectMode"
          data-testid="bran-only-toggle"
          :aria-pressed="branInspectMode === 'only'"
          title="仅显示源管道和标注目标"
          @click="toggleBranInspect('only')">
          {{ branInspectMode === 'only' ? '退出仅显示' : '仅显示' }}
        </button>
      </div>
      <div class="m-row m-between">
        <label class="m-check" data-testid="bran-xray-unrelated-label">
          <input v-model="clearanceStore.xrayUnrelatedModels.value"
            type="checkbox"
            data-testid="bran-xray-unrelated-toggle" />
          淡化其他构件
        </label>
        <details class="m-inline-fold" data-testid="bran-range-block">
          <summary>范围显示</summary>
          <div class="m-stack">
            <label class="m-field">
              <span>范围半径</span>
              <span class="m-input">
                <input v-model="rangeDistance" type="number" min="1" max="100000" data-testid="bran-range-distance" />
                <span>mm</span>
              </span>
            </label>
            <div class="m-actions">
              <button type="button" :disabled="rangeBusy" data-testid="bran-range-show" @click="showBranRange">
                <Loader2 v-if="rangeBusy" class="animate-spin" />
                {{ rangeBusy ? '查询并加载…' : '显示范围内模型' }}
              </button>
              <button type="button" data-testid="bran-range-restore" @click="restoreBranRange">恢复</button>
            </div>
            <p class="m-help">
              加载 {{ linkSource || '当前管道' }} 中心线周边的构件，淡化其余模型。
            </p>
            <p v-if="rangeError" data-testid="bran-range-error" class="m-error" role="alert">{{ rangeError }}</p>
          </div>
        </details>
      </div>
    </div>

    <div v-if="!supportMode && !along" class="m-heading">
      <span>净距结果 {{ computeState.resultRows.length }} 项</span>
      <span v-if="computeState.queriedSourceRefno" class="m-subtle">
        管道 {{ computeState.queriedSourceRefno }}
        <template v-if="computeState.queriedRadius !== null"> · 半径 {{ computeState.queriedRadius }} mm</template>
      </span>
    </div>
    <p v-if="!supportMode && !along && computeState.queriedSourceRefno && conditionsChanged" class="m-section m-warning" role="status">
      {{ sourceChanged ? '编号或半径已变，请重新计算。' : '查询条件已变，请重新计算。' }}
    </p>
    <div v-if="!supportMode && !along && computeState.nounFacets.length" class="m-section" data-testid="bran-noun-facet">
      <div class="m-row m-between">
        <details class="m-inline-fold">
          <summary>
            {{ computeState.structureCategory === 'all' ? '半径内' : '返回' }} {{ computeState.nounFacets.length }} 类 /
            {{ computeState.coverageUnknown ? '已知' : '' }}{{ branFacetTotal }} 个候选
          </summary>
          <p class="m-help">
            默认每类 3 项，标注估算最近项。扩展核查最多查找每类 100 项，补充估算为零的候选。已排除自身构件 {{ computeState.excludedSelfMembers }} 个。
          </p>
        </details>
        <div class="m-row">
          <button type="button" class="m-link" data-testid="bran-noun-facet-all" @click="setAllBranNounFacets(true)">
            全选
          </button>
          <button type="button" class="m-link" data-testid="bran-noun-facet-none" @click="setAllBranNounFacets(false)">
            清空
          </button>
        </div>
      </div>
      <div class="m-row">
        <button v-for="facet in computeState.nounFacets"
          :key="facet.noun"
          type="button"
          :data-testid="'bran-noun-chip-' + facet.noun"
          :aria-pressed="facet.selected"
          @click="toggleBranNounFacet(facet.noun)">
          <Check v-if="facet.selected" />
          <span :title="facet.noun">{{ nounLabel(facet.noun) }}</span>
          <span>{{ facet.count }}</span>
        </button>
      </div>
      <div class="m-actions">
        <template v-if="refiningAll || expanding">
          <span data-testid="bran-refine-all-progress" role="status">
            <template v-if="expanding">正在查找零值并列项…</template>
            <template v-else>精算中 {{ refineAllProgress.done }}/{{ refineAllProgress.total }}</template>
          </span>
          <button type="button" data-testid="bran-refine-all-cancel" @click="cancelRefineAllDrawn">停止</button>
        </template>
        <template v-else>
          <button type="button"
            :disabled="conditionsChanged || !refinableDrawnCount || computeState.loading"
            data-testid="bran-refine-all"
            @click="refineAllDrawnCandidates()">
            精算已标注项 ({{ refinableDrawnCount }})
          </button>
          <button type="button" data-testid="bran-expand-refine" :disabled="!canExpand || sourceChanged"
            title="每类最多查询 100 项，补齐勾选类型的估算零值并核实列表" @click="expandAndRefine">
            扩展核查
          </button>
          <button v-if="refinableListedCount > refinableDrawnCount"
            type="button"
            data-testid="bran-refine-listed"
            :disabled="conditionsChanged"
            title="包含未标注项"
            @click="refineAllListedCandidates()">
            精算列表 ({{ refinableListedCount }})
          </button>
        </template>
      </div>
      <p class="m-warning" data-testid="bran-clearance-coverage">
        当前列表 {{ verifiedCount }} 项已核实，{{ unverifiedCount }} 项待核实<template v-if="failedCount">，{{ failedCount }} 项失败</template><template v-if="unreturnedCount">，{{ unreturnedCount }} 项未列出</template>。
        <template v-if="computeState.coverageUnknown">候选总量未知。</template>
        <template v-if="computeState.limitedGroups.length">{{ computeState.limitedGroups.join('、') }} 超过每类 100 项上限。</template>
        其他构件仍可能相交。
      </p>
    </div>
    <div v-if="!supportMode && !along && displayWarnings.length" class="m-section m-warning" data-testid="clearance-warnings">
      <p v-for="label in warningSummary.degraded" :key="label" data-testid="clearance-degraded-warning">
        降级：{{ label }}
      </p>
      <p v-for="warning in warningSummary.other" :key="warning">{{ warning }}</p>
    </div>
    <div v-if="!supportMode && !along && computeState.refiningKeys.length" class="m-section" data-testid="bran-refining-notice" role="status">
      正在精算 {{ computeState.refiningKeys.length }} 项净距…
    </div>
    <div v-for="(row, idx) in (supportMode || along) ? [] : computeState.resultRows"
      :key="row.candidateKey ?? idx"
      class="m-result"
      data-testid="bran-result-row"
      :data-drawn="String(Boolean(row.drawn))"
      @mouseenter="hoverBranRowDimension(row, true)"
      @mouseleave="hoverBranRowDimension(row, false)"
      @focusin="hoverBranRowDimension(row, true)"
      @focusout="hoverBranRowDimension(row, false)">
      <div class="m-row m-between">
        <span class="m-row">
          <span :title="row.noun">{{ nounLabel(row.noun) }}</span>
          <span class="font-mono">{{ row.refno }}</span>
        </span>
        <strong :class="row.intersects ? 'm-warning' : 'm-value'">
          {{ row.approximate ? '≈' : '' }}{{ formatDistanceMm(row.distanceMm) }}
        </strong>
      </div>
      <div class="m-row">
        <strong v-if="row.intersects" :class="row.confirmedIntersection ? 'm-error' : 'm-warning'">
          {{ row.confirmedIntersection ? '相交' : '可能相交' }}
        </strong>
        <strong v-if="row.exceedsRadius" data-testid="bran-exceeds-radius-badge" class="m-warning">超出半径</strong>
        <span v-if="isBranTargetMissing(row.refno)" class="m-error">构件已移出场景</span>
        <span v-if="row.candidateKey && computeState.failedKeys.includes(row.candidateKey)" class="m-error">精算失败，保留上次结果</span>
        <span class="m-subtle">{{ row.label }}</span>
      </div>
      <details v-if="row.positionText && !conditionsChanged && !isBranTargetMissing(row.refno)"
        class="m-inline-fold" data-testid="bran-verified-position">
        <summary>精算落点（设计坐标，mm）</summary>
        <p class="m-help" style="white-space: pre-line">{{ row.positionText }}</p>
        <ClearanceRuleActions v-if="computeState.queriedSourceRefno && !row.parallel && !computeState.failedKeys.includes(row.candidateKey ?? '')"
          :source="computeState.queriedSourceRefno" :target="row.refno" :measured-mm="row.distanceMm ?? undefined"
          :basis="row.approximate ? 'estimate' : 'mesh'" label="管道与结构净距"
          :rule-ids="['layout-001','hyd-001-2']" />
      </details>
      <div class="m-actions">
        <button v-if="row.candidateKey && !row.parallel"
          type="button"
          :data-testid="'bran-refine-' + row.candidateKey"
          :disabled="conditionsChanged || !canRefineCandidate(row.candidateKey)"
          :title="isBranTargetMissing(row.refno) ? '构件已移出场景' : '重新计算外表面净距'"
          @click="refineBranCandidate(row.candidateKey)">
          {{ computeState.refiningKeys.includes(row.candidateKey) ? '精算中…' : '精算' }}
        </button>
        <button v-if="row.candidateKey"
          type="button"
          :data-testid="'bran-draw-toggle-' + row.candidateKey"
          :disabled="conditionsChanged"
          :aria-pressed="Boolean(row.drawn)"
          @click="toggleBranCandidateDrawn(row.candidateKey)">
          {{ row.drawn ? '已标注' : '标注' }}
        </button>
        <button type="button" :disabled="conditionsChanged" @click="jumpToRow(row)">
          跳转
        </button>
      </div>
    </div>
    <div v-if="!supportMode && !along && !computeState.resultRows.length && !computeState.error && !computeState.loading"
      class="m-section m-help">
      {{
        computeState.nounFacets.length
          ? '勾选类型查看候选。'
          : computeState.responseText
            ? '未找到符合条件的结果。'
            : '选择管道或输入编号。计算后可逐项精算。'
      }}
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';

import { ArrowRight, Check, Loader2 } from 'lucide-vue-next';

import { AlongRoutePanel } from './alongRouteView';
import { supportMode } from './supportMode';
import { SupportCalculationPanel } from './supportPanel';

import type { SpatialComputeResultRow } from '@/composables/useSpatialCompute';

import { branAnnotationPointsMm } from '@/clearance/adapters/branClearanceEvidence';
import InsulationPanel from '@/clearance/insulation/InsulationPanel.vue';
import { summarizeClearanceWarnings } from '@/clearance/services/clearanceContract';
import { useClearanceStore } from '@/clearance/stores/useClearanceStore';
import ClearanceRuleActions from '@/components/rule-check/ClearanceRuleActions.vue';
import { deliveryUnitSceneRefnos } from '@/composables/deliveryUnitScene';
import { confirmSpatialLoad } from '@/composables/spatialBatch';
import { useGetWorkMeasurementSync } from '@/composables/useGetWorkMeasurementSync';
import { usePipeDistanceStore } from '@/composables/usePipeDistanceStore';
import { useSelectionStore } from '@/composables/useSelectionStore';
import { branCandidateKey, findBranCandidateByKey, normalizeBranComputeRefno, useSpatialCompute } from '@/composables/useSpatialCompute';
import { resolveSceneWorldTransform, useSpatialQuery } from '@/composables/useSpatialQuery';
import { useViewerContext } from '@/composables/useViewerContext';
import { branClearanceDimensionId } from '@/dimension';
import { emitCommand } from '@/ribbon/commandBus';
import { nounLabel } from '@/utils/propertyDisplay';

const emit = defineEmits<{
  'select-refno': [refno: string];
}>();

const spatialCompute = useSpatialCompute();
useGetWorkMeasurementSync();
const {
  activeScenario,
  currentScenarioMeta,
  currentScenarioState,
  isBusy: isComputeBusy,
  applyCurrentSelection: applyComputeSelection,
  autoFollowSelection,
  setAutoFollowSelection,
  suppressAutoFollowOnce,
  runWithPreservedResults,
  branRangeDistance,
  submitScenario,
  refineBranCandidate,
  canRefineCandidate,
  isBranTargetMissing,
  refinableKeys,
  refineAllListedCandidates,
  expandAndRefine,
  expanding,
  canExpand,
  refiningAll,
  refineAllProgress,
  refineAllDrawnCandidates,
  cancelRefineAllDrawn,
  toggleBranNounFacet,
  setAllBranNounFacets,
  toggleBranCandidateDrawn,
} = spatialCompute;

// useSpatialQuery 是单例 store，但其工厂内部会建 selection/viewer 依赖（首建需 setup 注入上下文）——
// 与 useSelectionStore 同理必须在 setup 期取一次复用，事件处理器里再 import+调会在单例未建时抛注入错。
const spatialQuery = useSpatialQuery();
const clearanceStore = useClearanceStore();

const along = ref(false);
watch(supportMode, enabled => {
  if (!enabled) return;
  cancelSceneAction();
  if (autoFollowSelection.value) setAutoFollowSelection(false);
  if (branInspectMode.value) void setBranInspectMode('');
  along.value = false;
});

function enterAlong() {
  if (along.value) return;
  if (autoFollowSelection.value) setAutoFollowSelection(false);
  if (branInspectMode.value) void setBranInspectMode('');
  along.value = true;
}

const computeState = currentScenarioState;
const displayWarnings = computed(() => [...new Set([
  ...computeState.value.warnings,
  ...computeState.value.resultRows.flatMap(row => (row.warnings ?? []).map(text => `${row.refno} · ${text}`)),
])]);
const warningSummary = computed(() => summarizeClearanceWarnings(displayWarnings.value));
const isBranScenario = computed(() => activeScenario.value === 'branNearestClearance');
/** facet 上的候选总数（`noun_counts` 之和，截断前口径）。 */
const branFacetTotal = computed(() => computeState.value.candidateCount);
const refinableDrawnCount = computed(() => refinableKeys('drawn').length);
const refinableListedCount = computed(() => refinableKeys('listed').length);
const listedRows = computed(() => computeState.value.resultRows.filter(row => !row.parallel));
const failedCount = computed(() => listedRows.value.filter(row => computeState.value.failedKeys.includes(row.candidateKey!)).length);
const unverifiedCount = computed(() => listedRows.value.filter(row => !computeState.value.failedKeys.includes(row.candidateKey!)
  && (row.approximate || isBranTargetMissing(row.refno)
    || computeState.value.candidateProvenance[row.candidateKey!]?.status === 'stale')).length);
const verifiedCount = computed(() => listedRows.value.length - unverifiedCount.value - failedCount.value);
const unreturnedCount = computed(() => Math.max(0, branFacetTotal.value
  - new Set(computeState.value.branGroups.flatMap(group => group.candidates.map(item => normalizeBranComputeRefno(item.refno)))).size));

let focusTransformTimer: number | null = null;

function clearFocusTransformTimer(): void {
  if (focusTransformTimer !== null) {
    window.clearInterval(focusTransformTimer);
    focusTransformTimer = null;
  }
}

// 跳转、定位和加载共享同一轮场景操作。恢复或更换查询时，也要撤销仍在等待几何的操作。
let sceneAction: AbortController | undefined;
function cancelSceneAction() {
  sceneAction?.abort();
  sceneAction = undefined;
  clearFocusTransformTimer();
  branInspectSeq++;
  rangeBusy.value = false;
  rangeError.value = '';
}

function beginSceneAction() {
  cancelSceneAction();
  sceneAction = new AbortController();
  return sceneAction.signal;
}

onUnmounted(cancelSceneAction);
watch([spatialCompute.queryEpoch, spatialCompute.draftSignature, branRangeDistance], cancelSceneAction, { flush: 'sync' });

/**
 * 「计算并定位」：算完把相机框到「源 BRAN 整根管道 + 本次画出的最近目标」。
 * 之前这个按钮只发查询、根本不动相机（面板的 flyTo 能力只在行「跳转」里用过）——
 * 算完眼前还是原来那一屏，看不到自己那根管道，也看不出尺寸线量的是谁。
 */
function focusSourceBran(signal: AbortSignal): void {
  clearFocusTransformTimer();
  const viewer = viewerContext.viewerRef.value;
  if (!viewer?.scene) return;
  const state = computeState.value;
  const bran = normalizeBranComputeRefno(state.queriedSourceRefno || state.suppoRefno);
  if (!bran) return;
  // 源 BRAN 的全部直段成员（整根管道；记录没取过时只有它自己）+ 本次画出的最近目标
  const members = deliveryUnitSceneRefnos(bran);
  const targets = state.annotationCandidates.map((item) => item.candidate.refno);
  const refnos = [...new Set([...members, ...targets])];
  // 几何没加载的先补装——**不等它**：实例加载可能长时间不返回（本地档实测 15s+ 未回），
  // 等下去「定位」就永远不会发生。加载在后台继续，相机按已有数据框好。
  void runWithPreservedResults(() => spatialQuery.ensureRefnosLoaded(refnos)).catch(() => null);
  viewer.scene.ensureRefnos(refnos);

  type Aabb = NonNullable<ReturnType<typeof viewer.scene.getAABB>>;
  const flyToAabb = (aabb: Aabb): void => {
    viewer.cameraFlight.flyTo({ aabb, fit: true, duration: 0.8 });
    // 源 BRAN 置选中：一眼分清「我那根管道」（复用既有选中高亮，不引新的渲染管线）
    suppressAutoFollowOnce(bran);
    selectionStore.setSelectedRefno(bran);
  };

  // 定位框 = 本次算出的净距段（管表面点 + 目标点）——这一段就是「我的管道被量的那一截 +
  // 紧邻的目标」，正好是用户要看的东西。端点是 E3D 世界 mm。
  // 空间换算：DTX 全局变换（mm→m + 原点重定位）是**模型进场景之后**才套的。
  // 变换没套上时模型还停在毫米坐标里，端点原样用就是相机的空间；套上之后才换算到设计空间（米）。
  const annotationAabb = (): Aabb | null => {
    const points: [number, number, number][] = [];
    for (const item of state.annotationCandidates) {
      const { start, end } = branAnnotationPointsMm(item.candidate, item.provenance);
      if (start && end && [start.x, start.y, start.z, end.x, end.y, end.z].every(Number.isFinite)) {
        points.push([start.x, start.y, start.z], [end.x, end.y, end.z]);
      }
    }
    if (!points.length) return null;
    const margin = 1500;
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    const zs = points.map((p) => p[2]);
    const raw: [number, number, number, number, number, number] = [
      Math.min(...xs) - margin, Math.min(...ys) - margin, Math.min(...zs) - margin,
      Math.max(...xs) + margin, Math.max(...ys) + margin, Math.max(...zs) + margin,
    ];
    const transform = resolveSceneWorldTransform(viewer);
    return (transform.identity ? raw : transform.aabbToScene(raw)) as Aabb;
  };

  // 先按当前空间立刻定位（此刻一定对）；随后若全局变换才套上（模型被搬进「设计空间/米」），
  // 再补一次换算后的定位——否则模型一搬，相机就差 1000 倍 + 平移，远平面（1000）会把画面
  // 内容全裁掉 → 算完眼前一片空白（实机量到：相机 [-740,21019,19644]、far=1000、截图纯灰；
  // 改对后相机落在管道上、正常出图）。最多等 ~6s。
  const flyNow = (): void => {
    if (signal.aborted || viewer !== viewerContext.viewerRef.value) return;
    const aabb = annotationAabb();
    if (aabb) flyToAabb(aabb);
  };
  flyNow();
  if (!resolveSceneWorldTransform(viewer).identity) return;
  let ticks = 0;
  focusTransformTimer = window.setInterval(() => {
    ticks += 1;
    if (!resolveSceneWorldTransform(viewer).identity) {
      clearFocusTransformTimer();
      flyNow();
      return;
    }
    if (ticks >= 40) clearFocusTransformTimer();
  }, 150);
}

async function runComputeScenario() {
  const task = submitScenario();
  const signal = beginSceneAction();
  await task;
  if (signal.aborted || computeState.value.error || !computeState.value.queriedSourceRefno || conditionsChanged.value) return;
  focusSourceBran(signal);
  if (clearanceStore.xrayUnrelatedModels.value) void autoIsolateAfterCompute();
}

function onAutoFollowChange(event: Event) {
  setAutoFollowSelection((event.target as HTMLInputElement).checked);
}

const rangeDistance = branRangeDistance;
const rangeBusy = ref(false);
const rangeError = ref('');

/**
 * 「范围显示」：把这条 BRAN 交给空间查询同一套管线（距离查询 · 沿 BRAN 中心线 + 半径）查出全部周边构件，
 * 只加载未加载的并飞到结果包围盒，再隔离成「命中实体、其余半透明」。源 BRAN 经 keepRefnos 留在实体侧
 * （`include_self=false`，它不是命中）。结果同时落在空间查询抽屉的结果区，可继续分组操作或在那里恢复场景。
 */
async function showBranRange() {
  if (rangeBusy.value) return;
  rangeError.value = '';
  const bran = linkSource.value;
  if (!bran) {
    rangeError.value = '请先选择管道或开启自动计算';
    return;
  }
  const radius = Number(rangeDistance.value);
  if (!Number.isFinite(radius) || radius <= 0 || radius > 100000) {
    rangeError.value = '范围半径应为 1–100000 mm';
    return;
  }
  const action = beginSceneAction();
  rangeBusy.value = true;
  try {
    spatialQuery.setMode('distance');
    spatialQuery.draft.distanceCenterSource = 'bran_centerline';
    spatialQuery.draft.resultView = 'tree';
    spatialQuery.draft.refno = bran;
    spatialQuery.draft.radius = radius;
    // draft 与空间查询抽屉共享——上次在抽屉里设的过滤不能漏进这次「范围内全部构件」
    spatialQuery.draft.nounText = '';
    spatialQuery.draft.keyword = '';
    spatialQuery.draft.rooms = [];
    spatialQuery.draft.specValues = [];
    spatialQuery.draft.includeNegative = false;
    spatialQuery.draft.onlyLoaded = false;
    spatialQuery.draft.onlyVisible = false;
    const submitted = spatialQuery.submitQuery();
    const querySignal = spatialQuery.currentQuerySignal();
    const signal = querySignal ? AbortSignal.any([action, querySignal]) : action;
    await submitted;
    if (action.aborted || (signal.aborted && !spatialQuery.error.value)) return;
    if (spatialQuery.error.value || !(spatialQuery.resultSet.value?.fullMatches?.refnos.length || spatialQuery.resultSet.value?.items.length)) {
      rangeError.value = spatialQuery.error.value || '范围内没有构件';
      return;
    }
    const request = spatialQuery.resultSet.value.request;
    const stale = () => Boolean(signal?.aborted) || spatialQuery.resultSet.value?.request !== request;
    const options = { onlyUnloaded: true, flyTo: true, signal };
    const confirmed = await confirmSpatialLoad('范围显示', () => spatialQuery.countLoadTargets(options), stale, signal);
    if (!confirmed || stale()) return;
    await runWithPreservedResults(() => spatialQuery.loadResults(options));
    if (stale()) return;
    spatialQuery.isolateResults([bran]);
    // 范围显示按它自己的命中集隔离了——「X 光 / 仅显示」的保实体集已失效，按钮归位
    branInspectMode.value = '';
    if (spatialQuery.error.value) {
      rangeError.value = spatialQuery.error.value;
    }
  } catch (err) {
    if (!action.aborted) rangeError.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (!action.aborted) rangeBusy.value = false;
  }
}

function restoreBranRange() {
  cancelSceneAction();
  try {
    spatialQuery.restoreScene();
  } catch (err) {
    console.warn('[bran-range] restoreScene failed', err);
  }
  branInspectMode.value = '';
}

/**
 * 「X 光查看」/「仅显示」：源 BRAN + 当前画出标注的每类最近目标保持实体，其余构件分别半透明 /
 * 全部隐藏（与空间查询抽屉同一套显隐快照，「恢复」也能退）。查看开着时标注集合变了（重算 / facet
 * 勾选 / 逐条标注开关 / 精算换 provenance）就按当前模式与新集合重放；集合清空了直接恢复场景。
 */
type BranInspectMode = 'xray' | 'only';
const branInspectMode = ref<BranInspectMode | ''>('');
/** 查看模式应用的序号：补装几何是异步的，期间用户退出/切模式/集合变化就作废本次应用。 */
let branInspectSeq = 0;

function branInspectKeepRefnos(): string[] {
  const state = currentScenarioState.value;
  const bran = normalizeBranComputeRefno(state.queriedSourceRefno || state.suppoRefno);
  const targets = state.annotationCandidates.map(item => item.candidate.refno);
  return bran ? [bran, ...targets] : targets;
}

async function applyBranInspect(mode: BranInspectMode, keep: string[]) {
  const seq = ++branInspectSeq;
  // 目标 refno 光有「可见」标记但几何没装是画不出来的（柱子/墙/楼板常见这种情况）——先补装再隔离，且补装期间保留当前净距结果
  await runWithPreservedResults(() => spatialQuery.ensureRefnosLoaded(keep)).catch(() => null);
  if (seq !== branInspectSeq || branInspectMode.value !== mode) return;
  if (mode === 'xray') {
    spatialQuery.isolateRefnos(keep);
  } else {
    spatialQuery.showOnlySceneObjects(keep);
  }
}

/**
 * 切查看模式（`''` = 退出）。先还原再判定：从另一种查看模式切过来时，残留状态（隐藏或半透明）
 * 不能带进新模式；退出时同样先还原。
 */
async function setBranInspectMode(mode: BranInspectMode | ''): Promise<void> {
  if (branInspectMode.value) {
    spatialQuery.restoreScene();
  }
  if (mode === '') {
    branInspectSeq += 1;
    branInspectMode.value = '';
    return;
  }
  const keep = branInspectKeepRefnos();
  if (keep.length === 0) {
    branInspectMode.value = '';
    return;
  }
  branInspectMode.value = mode;
  await applyBranInspect(mode, keep);
}

async function toggleBranInspect(mode: BranInspectMode) {
  cancelSceneAction();
  await setBranInspectMode(branInspectMode.value === mode ? '' : mode);
}

/**
 * 算完自动隔离（T2）：源 BRAN 整根 + 本次画出的最近目标保持实体，其余构件半透明——
 * 与「X 光查看」同一套显隐快照，工具条同步变「退出 X 光」，用户随时可退。
 * 已经在 X 光模式时不重复隔离：标注集合变了由上面的 watcher 按新集合重放。
 */
async function autoIsolateAfterCompute(): Promise<void> {
  if (!isBranScenario.value || conditionsChanged.value) return;
  if (branInspectMode.value === 'xray') return;
  if (branInspectKeepRefnos().length === 0) return;
  await setBranInspectMode('xray');
}

watch(() => currentScenarioState.value.annotationCandidates, candidates => {
  const mode = branInspectMode.value;
  if (!mode || (conditionsChanged.value && candidates.length)) return;
  const keep = candidates.length > 0 ? branInspectKeepRefnos() : [];
  // 集合暂时为空（补装几何触发的自动重查会先清再回填）：只恢复场景、保留模式，
  // 候选回填后下一次触发会按当前模式自动重放；若源 BRAN 已清空（如点击「清空净距」/ 重置场景），同时退出模式。
  if (keep.length === 0) {
    // 作废在途应用——本次空集恢复必须盖过异步补装中的上一帧应用
    branInspectSeq += 1;
    spatialQuery.restoreScene();
    if (!currentScenarioState.value.queriedSourceRefno) {
      branInspectMode.value = '';
    }
  } else {
    void applyBranInspect(mode, keep);
  }
});

watch(clearanceStore.xrayUnrelatedModels, (enabled, prev) => {
  // 关闭全局「淡化其他构件」时，如当前面板正处于自动/手动 X 光查看态则一并退出还原场景。
  if (prev === true && !enabled && branInspectMode.value === 'xray') {
    void setBranInspectMode('');
  }
});

const viewerContext = useViewerContext();
// vue-query hooks живут только в setup-контексте — store берём здесь, не внутри хендлеров
const selectionStore = useSelectionStore();

/** 结果行 ↔ 三维标注联动：行对应的那条净距尺寸的 external 记录 id（只有画出去的候选才有）。 */
function branRowDimensionId(row: SpatialComputeResultRow): string | null {
  if (!isBranScenario.value || !row.candidateKey || !row.drawn) return null;
  const match = computeState.value.annotationCandidates.find(
    item => branCandidateKey(item.targetGroup, item.candidate) === row.candidateKey,
  );
  return match ? branClearanceDimensionId(match.targetGroup, match.candidate.refno, match.candidate.variant) : null;
}

/** 悬停结果行 → 三维里那条净距尺寸进 hovered 样式（viewport.setHover 对外部记录同样生效）。 */
function hoverBranRowDimension(row: SpatialComputeResultRow, on: boolean) {
  const viewport = viewerContext.dimensionSystem?.value?.viewport;
  viewport?.setHover(on ? branRowDimensionId(row) : null);
}

/** 行「跳转」：选中目标并飞过去——BRAN 净距行框住整条净距段（管表面点 + 目标点，周围留 500mm），其余行退回构件包围盒。 */
async function jumpToRow(row: SpatialComputeResultRow) {
  const viewer = viewerContext.viewerRef.value;
  if (!viewer?.scene) return;
  const action = beginSceneAction();
  await runWithPreservedResults(() => spatialQuery.ensureRefnosLoaded([row.refno])).catch(() => null);
  if (action.aborted || viewer !== viewerContext.viewerRef.value || conditionsChanged.value
    || !computeState.value.resultRows.some(item => item.candidateKey === row.candidateKey)) return;
  suppressAutoFollowOnce(row.refno);
  selectionStore.setSelectedRefno(row.refno);
  emit('select-refno', row.refno);
  viewer.scene.ensureRefnos([row.refno]);
  viewer.scene.setObjectsVisible([row.refno], true);
  viewer.scene.setObjectsSelected([row.refno], true);
  let aabb: number[] | null = null;
  const candidate = isBranScenario.value && row.candidateKey
    ? (computeState.value.annotationCandidates.find(item => branCandidateKey(item.targetGroup, item.candidate) === row.candidateKey)?.candidate
      ?? findBranCandidateByKey(computeState.value.branGroups, row.candidateKey)?.item)
    : undefined;
  const { start, end } = candidate && row.candidateKey
    ? branAnnotationPointsMm(candidate, computeState.value.candidateProvenance[row.candidateKey])
    : { start: undefined, end: undefined };
  const nums = [start?.x, start?.y, start?.z, end?.x, end?.y, end?.z].map(Number);
  if (nums.every(Number.isFinite)) {
    const m = 500;
    aabb = resolveSceneWorldTransform(viewer).aabbToScene([
      Math.min(nums[0]!, nums[3]!) - m, Math.min(nums[1]!, nums[4]!) - m, Math.min(nums[2]!, nums[5]!) - m,
      Math.max(nums[0]!, nums[3]!) + m, Math.max(nums[1]!, nums[4]!) + m, Math.max(nums[2]!, nums[5]!) + m,
    ]);
  }
  aabb ??= viewer.scene.getAABB([row.refno]) ?? null;
  if (aabb) viewer.cameraFlight.flyTo({ aabb, fit: true, duration: 0.8 });
}

// 周边查询和范围显示使用当前输入。已生成的标注和隔离仍绑定上次计算的源管道。
const linkSource = computed(() => normalizeBranComputeRefno(computeState.value.suppoRefno)
  || computeState.value.queriedSourceRefno);
const sourceChanged = computed(() => {
  const state = computeState.value;
  return normalizeBranComputeRefno(state.suppoRefno) !== state.queriedSourceRefno
    || (state.queriedRadius !== null && Number(String(state.searchRadius).trim() || 5000) !== state.queriedRadius);
});

const conditionsChanged = computed(() => sourceChanged.value || spatialCompute.queryChanged.value);

const pipeDistanceStore = usePipeDistanceStore();

function jumpToPipeNearbyClearance() {
  const bran = linkSource.value;
  pipeDistanceStore.detectionMode.value = 'all-pairs';
  if (bran) {
    pipeDistanceStore.setBranRefnos([bran]);
  }
  emitCommand('panel.pipeDistance.open');
}

function formatDistanceMm(mm: number | null): string {
  return mm == null ? '—' : Math.round(mm) + ' mm';
}
</script>

<style scoped lang="scss">
.bran-clearance {
  .m-section { gap: 5px; padding-block: 6px; }
  .m-result { gap: 2px; padding-block: 5px; }
  .m-inline-fold[open] { flex-basis: 100%; }
}

</style>

<style scoped>
.along :deep(progress) { width: 100%; accent-color: #0d9488; }
.along :deep(.segment) { padding: 8px 0; border-top: 1px solid #94a3b844; overflow-wrap: anywhere; }
.along :deep(.hit) { display: flex; width: 100%; justify-content: space-between; text-align: left; padding: 5px 2px; }
.along :deep(.hit:hover), .along :deep(button[aria-pressed=true]) { background: #0d948822; }
.along :deep(.pending) { color: #cf740e; }
.along :deep(.danger) { color: #dc2626; font-weight: 600; }
.bran-clearance .modes { display: grid; grid-template-columns: auto auto auto; gap: 5px; padding-block: 6px; }
.bran-clearance .modes > button { padding: 6px 2px; border: 1px solid #94a3b855; border-radius: 5px; font-size: 12px; min-width: 0; }
.bran-clearance .modes > button[aria-pressed=true] { background: #0e948922; color: #08796f; border-color: #0e948980; }
</style>
