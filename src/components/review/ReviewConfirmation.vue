<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';

import { AlertCircle, CheckCircle, RotateCw, X } from 'lucide-vue-next';

import { readPersistedEmbedModeParams } from './embedRoleLanding';
import { currentReviewRecordGroup } from './reviewModelVersionGroups';
import { getReviewConfirmRestoreBlockReason } from './reviewPanelActions';
import { resolvePassiveWorkflowMode } from './workflowMode';

import { useReviewConfirmSession } from '@/composables/useReviewConfirmSession';
import { useReviewStore } from '@/composables/useReviewStore';
import { useToolStore } from '@/composables/useToolStore';
import { emitToast } from '@/ribbon/toastBus';

const props = withDefaults(defineProps<{
  /** floating＝独立浮在视图右下角；docked＝作为批注浮层栈底的一张卡片（问题7：合并浮层） */
  variant?: 'floating' | 'docked';
  /**
   * 画布正等着一次拖拽（云线锚点已就绪 / 矩形框画 / 框选目标），由 AnnotationOverlayBar 经 footer 插槽传入。
   * 为真时本卡放行 pointer 事件并降级显示：拖拽起点落在卡上也会直接落到底下的画布，
   * 不再变成选中卡片文字（2026-09-21 真手画云线实测踩坑）。
   */
  canvasDragArmed?: boolean;
}>(), {
  variant: 'floating',
  canvasDragArmed: false,
});

const reviewStore = useReviewStore();
const toolStore = useToolStore();

const showNoteInput = computed(() => noteBeforeEdit.value !== null);
const noteInput = ref<HTMLInputElement | null>(null);
const noteButton = ref<HTMLButtonElement | null>(null);

async function editNote() {
  noteBeforeEdit.value = confirmNote.value;
  await nextTick();
  noteInput.value?.focus();
}

/**
 * 是否给画布让路。停靠在批注浮层里时由浮层经 props 传入（它知道云线锚点是否就绪）；
 * 浮在右下角时批注浮层不一定在（矩形 OBB 框画 / 框选目标不属于批注浮层的可见条件），
 * 这里自己看工具模式兜底——这两种模式从按下那一刻起就是拖拽。
 */
const canvasDragArmed = computed(() => {
  if (props.canvasDragArmed) return true;
  const mode = toolStore.toolMode.value;
  return mode === 'annotation_obb' || mode === 'pick_refno_box';
});

const sceneRecords = computed(() => {
  const task = reviewStore.currentTask.value;
  return task ? currentReviewRecordGroup(
    reviewStore.sortedConfirmedRecords.value, task, reviewStore.getSelectedReviewModelGroup?.(),
  ) : [];
});
const pendingAnnotationCount = computed(() => {
  const draft = currentDraftConfirmPayload.value;
  return draft.annotations.length + draft.cloudAnnotations.length + draft.rectAnnotations.length + draft.obbAnnotations.length;
});

const hasPendingData = computed(() => {
  return pendingAnnotationCount.value > 0
    || pendingMeasurementCount.value > 0
    || reviewStore.dimensionDocumentDirty.value;
});

const {
  currentDraftConfirmPayload,
  confirmedSnapshotPayload,
  missingConfirmedAnnotation,
  hasPendingConfirmation,
  confirmNote,
  confirmSaving,
  confirmError,
  saveEvidence,
  noteBeforeEdit,
} = useReviewConfirmSession({
  scopedFormId: () => {
    const embedParams = readPersistedEmbedModeParams();
    return resolvePassiveWorkflowMode({ embedParams })
      ? reviewStore.currentTask.value?.formId || embedParams?.formId
      : null;
  },
  confirmedRecords: () => sceneRecords.value ?? [],
});
const pendingMeasurementCount = computed(() => currentDraftConfirmPayload.value.measurements.length);
const hasUnsavedPendingData = hasPendingConfirmation;
const confirmRestoreBlockReason = computed(() => getReviewConfirmRestoreBlockReason({
  restoreError: reviewStore.confirmedRecordsRestoreError?.value
    ?? (sceneRecords.value === null ? '请先恢复模型版本' : null),
  hasUnresolvedClearanceConflict: Boolean(reviewStore.clearanceSnapshotConflict?.value),
  currentDraft: currentDraftConfirmPayload.value,
  confirmedSnapshot: confirmedSnapshotPayload.value,
}));

const canCreateReviewEvidence = computed(() => {
  const embedParams = readPersistedEmbedModeParams();
  if (!resolvePassiveWorkflowMode({ embedParams })) return true;
  const role = String(
    embedParams?.workflowRole
    || embedParams?.verifiedClaims?.role
    || ''
  ).trim().toLowerCase();
  const formId = String(
    (reviewStore.currentTask.value as { formId?: string } | null)?.formId
    || embedParams?.formId
    || ''
  ).trim();
  return !(role === 'sj' && !!formId);
});

const isVisible = computed(() => {
  return canCreateReviewEvidence.value
    && reviewStore.reviewMode.value
    && (hasPendingData.value || hasUnsavedPendingData.value || missingConfirmedAnnotation.value);
});

const evidenceStatus = computed(() => {
  if (confirmSaving.value) return '保存中';
  if (reviewStore.dimensionDocumentConflict.value) return '尺寸冲突';
  if (confirmRestoreBlockReason.value) return '保存受阻';
  if (confirmError.value) return '保存失败';
  return hasUnsavedPendingData.value ? '待保存证据' : '已保存证据';
});

const evidenceSummary = computed(() =>
  `批注 ${pendingAnnotationCount.value}，测量 ${pendingMeasurementCount.value}，尺寸 ${reviewStore.dimensionDocumentRecordCount.value}`
);

async function confirmCurrentData() {
  if (
    !canCreateReviewEvidence.value
    || confirmSaving.value
    || !hasUnsavedPendingData.value
    || confirmRestoreBlockReason.value
  ) return;

  await saveEvidence({
    hasPendingData: hasUnsavedPendingData.value,
    failureMessage: '保存新增证据失败',
    onSaved: () => { emitToast({ message: '新增证据已保存', level: 'success' }); },
  });
}

function onNoteKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' && event.key !== 'Escape') return;
  event.stopPropagation();
  // 中文输入法用 Enter 选词、Esc 取消候选，不应提交或撤销备注。
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (event.key === 'Escape') void cancel();
  else if (!event.repeat) void confirmCurrentData();
}

async function cancel() {
  if (confirmSaving.value || noteBeforeEdit.value === null) return;
  confirmNote.value = noteBeforeEdit.value;
  noteBeforeEdit.value = null;
  await nextTick();
  noteButton.value?.focus();
}

function resolveDimensionConflict(action: 'replay' | 'discard') {
  if (!reviewStore.resolveDimensionDocumentConflict(action)) return;
  confirmError.value = null;
  emitToast({
    message: action === 'replay'
      ? '已基于最新版本重放可用的本地尺寸修改，请重新保存'
      : '已放弃本地尺寸修改并加载最新版本',
    level: action === 'replay' ? 'success' : 'warning',
  });
}
</script>

<template>
  <Transition name="confirm">
    <div v-if="isVisible"
      data-testid="review-confirmation"
      :data-canvas-drag-armed="canvasDragArmed ? 'true' : undefined"
      class="inspection-pane w-[288px] overflow-y-auto rounded-sm border border-slate-300 text-xs"
      :class="[
        props.variant === 'docked' ? 'max-h-[50dvh] max-w-full' : 'absolute bottom-3 right-3 z-[950] max-h-[calc(100%-1.5rem)] max-w-[calc(100%-1.5rem)] shadow-sm',
        canvasDragArmed ? 'pointer-events-none select-none opacity-60' : 'pointer-events-auto',
      ]"
      :aria-disabled="canvasDragArmed ? 'true' : undefined"
      @pointerdown.stop
      @wheel.stop>
      <div v-if="canvasDragArmed"
        data-testid="review-confirmation-drag-armed-hint"
        class="px-2.5 py-1 text-xs text-foreground" role="status">
        正在绘制，完成后可保存证据
      </div>
      <template v-else>
        <div class="evidence-summary flex flex-wrap items-center gap-x-1.5 bg-slate-50 px-1.5 py-0.5 text-muted-foreground">
          <span role="status" class="font-semibold text-foreground" :title="evidenceSummary">
            {{ evidenceStatus }}
            <span class="sr-only">{{ evidenceSummary }}</span>
          </span>
          <span class="evidence-count" aria-hidden="true">批注 {{ pendingAnnotationCount }}</span>
          <span class="evidence-count" aria-hidden="true">测量 {{ pendingMeasurementCount }}</span>
          <span class="evidence-count" aria-hidden="true">尺寸 {{ reviewStore.dimensionDocumentRecordCount.value }}</span>
          <button v-if="!showNoteInput" ref="noteButton" type="button"
            class="ml-auto h-7 px-1 text-primary hover:bg-slate-200"
            :disabled="confirmSaving" @click="editNote">
            备注
          </button>
          <button v-else type="button" class="ml-auto h-7 px-1 text-foreground hover:bg-slate-200"
            :disabled="confirmSaving" @click="cancel">
            取消
          </button>
          <button type="button" class="inline-flex h-7 w-7 items-center justify-center hover:bg-slate-200"
            title="关闭校审模式" aria-label="关闭校审模式" @click="reviewStore.setReviewMode(false)">
            <X class="h-4 w-4" />
          </button>
        </div>

        <div v-if="showNoteInput" class="evidence-note border-t px-2.5 pt-2">
          <input ref="noteInput" v-model="confirmNote" :disabled="confirmSaving"
            class="h-8 w-full border bg-white px-2 text-xs"
            aria-label="确认备注" placeholder="输入确认备注（可选）"
            @keydown="onNoteKeydown" />
        </div>

        <div v-if="reviewStore.dimensionDocumentConflict.value"
          class="border-b border-amber-200 bg-amber-50 px-2.5 py-2 text-xs text-amber-900">
          <div class="font-semibold">检测到尺寸文档版本冲突</div>
          <div class="mt-1">
            可重放 {{ reviewStore.dimensionDocumentConflict.value.preview.applied.length }} 条，
            拒绝 {{ reviewStore.dimensionDocumentConflict.value.preview.rejected.length }} 条。
          </div>
          <div class="mt-2 flex flex-wrap gap-2">
            <button type="button"
              class="border border-amber-300 bg-white px-2 py-1 hover:bg-amber-100"
              @click="resolveDimensionConflict('replay')">
              按最新版本重放
            </button>
            <button type="button"
              class="border border-amber-300 bg-white px-2 py-1 hover:bg-amber-100"
              @click="resolveDimensionConflict('discard')">
              放弃本地修改
            </button>
          </div>
        </div>

        <div v-if="confirmRestoreBlockReason"
          data-testid="review-confirmation-restore-blocked"
          class="border-b border-amber-200 bg-amber-50 px-2.5 py-2 text-xs leading-5 text-amber-900">
          {{ confirmRestoreBlockReason }}
        </div>

        <div v-if="hasUnsavedPendingData || confirmSaving || confirmRestoreBlockReason"
          class="evidence-save flex items-center gap-2 px-2.5 py-2">
          <button type="button"
            class="flex h-7 flex-1 items-center justify-center gap-1 whitespace-nowrap bg-primary px-2 text-xs font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            :disabled="!hasUnsavedPendingData || confirmSaving || Boolean(confirmRestoreBlockReason)"
            :title="confirmRestoreBlockReason
              ? confirmRestoreBlockReason
              : confirmSaving
                ? '正在保存，请稍候…'
                : hasUnsavedPendingData
                  ? '保存本次新增的批注与测量证据'
                  : '当前没有需要保存的新增证据'"
            @click="confirmCurrentData">
            <CheckCircle class="h-3.5 w-3.5" />
            {{ confirmSaving ? '保存中…' : '确认完成' }}
          </button>
          <span class="text-muted-foreground">保存到校审记录</span>
        </div>
        <div v-else-if="showNoteInput && !confirmError && !reviewStore.dimensionDocumentConflict.value"
          class="px-2.5 py-1.5 text-muted-foreground">
          备注将随下次修改一起保存
        </div>
        <div v-if="confirmError"
          role="alert" class="flex items-start gap-2 border-t border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
          <AlertCircle class="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div class="min-w-0 flex-1">
            <div class="leading-5">{{ confirmError }}</div>
            <button type="button"
              class="mt-1.5 inline-flex items-center gap-1 border border-amber-300 bg-white px-2 py-1 font-medium hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50"
              :disabled="confirmSaving || !hasUnsavedPendingData || Boolean(confirmRestoreBlockReason)"
              @click="confirmCurrentData">
              <RotateCw class="h-3 w-3" :class="confirmSaving ? 'animate-spin' : ''" />
              {{ confirmSaving ? '重试中...' : '重试' }}
            </button>
          </div>
        </div>
      </template>
    </div>
  </Transition>
</template>

<style scoped>
@container inspection (max-width: 225px) {
  .evidence-count, .evidence-save > span { display: none; }
}

@container inspection (max-width: 150px) {
  .evidence-summary, .evidence-save { padding: 2px 4px; column-gap: 2px; }
  .evidence-summary [role="status"] { flex-basis: 100%; text-align: center; }
  .evidence-summary button { margin-inline: auto; padding: 0; min-width: 28px; }
  .evidence-note { padding: 4px 4px 0; }
  .evidence-note input { padding-inline: 3px; }
  .evidence-save button { padding-inline: 0; }
  .evidence-save svg { display: none; }
}

@media (prefers-reduced-motion: no-preference) {
  .confirm-enter-active,
  .confirm-leave-active { transition: opacity 100ms ease; }
  .confirm-enter-from,
  .confirm-leave-to { opacity: 0; }
}
</style>
