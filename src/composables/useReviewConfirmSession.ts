import { computed, reactive, toRefs, watch } from 'vue';

import {
  buildReviewConfirmSnapshotPayload,
  buildReviewConfirmSnapshotPayloadFromRecords,
  buildUnsavedReviewEvidencePayload,
  confirmCurrentDataSafely,
  hasReviewEvidenceData,
  hasUnsavedReviewEvidenceChanges,
  resolveReviewEvidenceSaveErrorMessage,
} from '@/components/review/reviewPanelActions';
import { useAnnotationDraftSession } from '@/composables/useAnnotationDraftSession';
import { useReviewStore, type ConfirmedRecord } from '@/composables/useReviewStore';
import {
  useToolStore,
  type AnnotationRecord,
  type CloudAnnotationRecord,
  type MeasurementRecord,
  type ObbAnnotationRecord,
  type RectAnnotationRecord,
} from '@/composables/useToolStore';
import { useUserStore } from '@/composables/useUserStore';

type ConfirmSessionRecord = Parameters<typeof buildReviewConfirmSnapshotPayloadFromRecords>[0][number];

export type ReviewConfirmRecordDraft = Omit<ConfirmedRecord, 'id' | 'confirmedAt'>;

// 画布浮层、校审和批注处理共用一次确认。备注只保留在当前会话内，不写入本机存储。
const editor = reactive({
  confirmNote: '',
  confirmSaving: false,
  confirmError: null as string | null,
  noteBeforeEdit: null as string | null,
});
let editorScope = '';
let generation = 0;

/**
 * 三处确认入口共用的草稿、已确认基线和回执戳。
 *
 * 服务端 `review_records` 按 form + 节点 + 操作者整槽替换 annotations，不把多次 POST 的数组合并。
 * 因此写入必须是当前完整草稿；增量差只用来判断「有没有未确认证据」。
 */
export function useReviewConfirmSession(options: {
  confirmedRecords?: () => readonly ConfirmSessionRecord[];
} = {}) {
  const toolStore = useToolStore();
  const reviewStore = useReviewStore();
  const draftSession = useAnnotationDraftSession();
  const userStore = useUserStore();

  // 草稿功能关闭时仍按任务、单据、节点和操作人隔离。刷新同一任务不打断编辑。
  watch(() => {
    const task = reviewStore.currentTask.value;
    return JSON.stringify([
      draftSession.state.value.epoch, task?.id, task?.formId, task?.currentNode,
      userStore.currentUser?.value?.id ?? userStore.currentUserId?.value,
    ]);
  }, (scope) => {
    if (scope === editorScope) return;
    editorScope = scope;
    generation++;
    editor.confirmNote = '';
    editor.noteBeforeEdit = null;
    editor.confirmSaving = false;
    editor.confirmError = null;
  }, { immediate: true, flush: 'sync' });

  // 两个侧栏直接编辑备注。画布取消时只撤销侧栏最后一次输入之后的改动。
  const panelNote = computed({
    get: () => editor.confirmNote,
    set(value: string) {
      editor.confirmNote = value;
      if (editor.noteBeforeEdit !== null) editor.noteBeforeEdit = value;
    },
  });

  const currentDraftConfirmPayload = computed(() => buildReviewConfirmSnapshotPayload({
    annotations: [...(toolStore.annotations?.value ?? [])],
    cloudAnnotations: [...(toolStore.cloudAnnotations?.value ?? [])],
    rectAnnotations: [...(toolStore.rectAnnotations?.value ?? [])],
    obbAnnotations: [...(toolStore.obbAnnotations?.value ?? [])],
    measurements: [...(toolStore.measurements?.value ?? [])],
    unifiedMeasurements: [...(toolStore.unifiedMeasurements?.value ?? [])],
    legacyMeasurements: [...(toolStore.legacyMeasurements?.value ?? [])],
    xeokitDistanceMeasurements: [...(toolStore.xeokitDistanceMeasurements?.value ?? [])],
    xeokitAngleMeasurements: [...(toolStore.xeokitAngleMeasurements?.value ?? [])],
    xeokitElevationPointMeasurements: [...(toolStore.xeokitElevationPointMeasurements?.value ?? [])],
    xeokitElevationDeltaMeasurements: [...(toolStore.xeokitElevationDeltaMeasurements?.value ?? [])],
    ...(reviewStore.getBoundDimensionConfirmPayload?.() ?? {}),
  }));

  const confirmedSnapshotPayload = computed(() => (
    buildReviewConfirmSnapshotPayloadFromRecords([...(options.confirmedRecords?.() ?? [])])
  ));

  const unsavedConfirmPayload = computed(() => buildUnsavedReviewEvidencePayload(
    currentDraftConfirmPayload.value,
    confirmedSnapshotPayload.value,
  ));

  const hasUnsavedChanges = computed(() => (
    hasUnsavedReviewEvidenceChanges(
      currentDraftConfirmPayload.value,
      confirmedSnapshotPayload.value,
    )
  ));

  const hasPendingConfirmation = computed(() => (
    hasReviewEvidenceData(unsavedConfirmPayload.value)
    || unsavedConfirmPayload.value.clearanceSnapshot !== undefined
  ));

  const hasDraftEvidence = computed(() => hasReviewEvidenceData(currentDraftConfirmPayload.value));

  function buildConfirmRecord(note: string): ReviewConfirmRecordDraft {
    const payload = currentDraftConfirmPayload.value;
    return {
      type: 'batch',
      annotations: [...payload.annotations] as AnnotationRecord[],
      cloudAnnotations: [...payload.cloudAnnotations] as CloudAnnotationRecord[],
      rectAnnotations: [...payload.rectAnnotations] as RectAnnotationRecord[],
      obbAnnotations: [...payload.obbAnnotations] as ObbAnnotationRecord[],
      measurements: [...payload.measurements] as MeasurementRecord[],
      dimensionDocument: payload.dimensionDocument,
      dimensionDocumentVersion: payload.dimensionDocumentVersion,
      note: note.trim(),
    };
  }

  async function saveEvidence(options: {
    hasPendingData: boolean;
    failureMessage: string;
    onSaved: () => void | Promise<void>;
  }) {
    if (editor.confirmSaving || !options.hasPendingData) return;
    const current = generation;
    const stamp = captureReceiptStamp();
    const isCurrent = () => current === generation && isReceiptCurrent(stamp);
    const note = editor.confirmNote;
    editor.confirmSaving = true;
    editor.confirmError = null;
    try {
      const saved = await confirmCurrentDataSafely({
        hasPendingData: options.hasPendingData,
        payload: buildConfirmRecord(note),
        addConfirmedRecord: reviewStore.addConfirmedRecord,
        // 保存的是整份证据，保留画布内容，避免回放中断时清空批注。
        clearDraftData: () => {},
        resetNote: () => {
          if (!isCurrent() || editor.confirmNote !== note) return;
          editor.confirmNote = '';
          editor.noteBeforeEdit = null;
        },
      });
      if (saved && isCurrent()) await options.onSaved();
    } catch (error) {
      if (isCurrent()) editor.confirmError = resolveReviewEvidenceSaveErrorMessage(error, options.failureMessage);
    } finally {
      if (current === generation) editor.confirmSaving = false;
    }
  }

  function captureReceiptStamp() {
    return draftSession.currentStamp();
  }

  function shouldClearDraftAfterConfirm(stamp: ReturnType<typeof draftSession.currentStamp>): boolean {
    return draftSession.routeDataReceipt(stamp).kind !== 'other-scope';
  }

  function isReceiptCurrent(stamp: ReturnType<typeof draftSession.currentStamp>): boolean {
    return draftSession.isTransientReceiptCurrent(stamp);
  }

  return {
    ...toRefs(editor),
    panelNote,
    saveEvidence,
    currentDraftConfirmPayload,
    confirmedSnapshotPayload,
    unsavedConfirmPayload,
    hasUnsavedChanges,
    hasPendingConfirmation,
    hasDraftEvidence,
    buildConfirmRecord,
    captureReceiptStamp,
    shouldClearDraftAfterConfirm,
    isReceiptCurrent,
  };
}
