import type { useReviewStore } from '@/composables/useReviewStore';
import type { AnnotationType, useToolStore } from '@/composables/useToolStore';

import { reviewAttachmentDelete } from '@/api/reviewApi';
import { emitToast } from '@/ribbon/toastBus';

const fields = {
  text: 'annotations', cloud: 'cloudAnnotations', rect: 'rectAnnotations', obb: 'obbAnnotations',
} as const;
const types = Object.keys(fields) as AnnotationType[];

type RemovalTools = {
  removeAnnotation: (id: string) => void;
  removeCloudAnnotation?: (id: string) => void;
  removeRectAnnotation?: (id: string) => void;
  removeObbAnnotation?: (id: string) => void;
};

// 仅用于用户主动删除。切换任务、回放和重置内存绝不能触发附件删除。
export function removeAnnotationDrafts(
  store: ReturnType<typeof useToolStore>,
  review: ReturnType<typeof useReviewStore>,
  tools: RemovalTools,
  type?: AnnotationType,
  id?: string,
) {
  const task = review.currentTask.value;
  if (task && (review.loading?.value || review.confirmedRecordsRestoreError?.value
    || task.status === 'approved' || task.status === 'cancelled')) {
    emitToast({ level: 'warning', message: '任务只读或确认记录尚未就绪，已保留批注' });
    return;
  }
  const formId = task?.formId?.trim();
  const keep = new Set<string>();
  const locked = new Set<string>();
  for (const record of review.sortedConfirmedRecords?.value ?? []) {
    for (const kind of types) {
      for (const item of record[fields[kind]] ?? []) {
        if (item.screenshot?.attachmentId) keep.add(item.screenshot.attachmentId);
        if (record.taskId === task?.id || (formId && record.formId === formId)) {
          locked.add(kind + ':' + item.id);
        }
      }
    }
  }
  const remove = {
    text: tools.removeAnnotation,
    cloud: tools.removeCloudAnnotation ?? store.removeCloudAnnotation,
    rect: tools.removeRectAnnotation ?? store.removeRectAnnotation,
    obb: tools.removeObbAnnotation ?? store.removeObbAnnotation,
  };
  const pending = new Map<string, string>();
  let protectedCount = 0;
  for (const kind of type ? [type] : types) {
    for (const item of [...store.getAnnotationRecordsByType(kind)]) {
      if (id !== undefined && item.id !== id) continue;
      if (locked.has(kind + ':' + item.id) || (item.formId && item.formId.trim() !== formId)
        || (item.taskId && item.taskId !== task?.id)) {
        protectedCount++;
        continue;
      }
      const attachment = item.screenshot?.attachmentId;
      remove[kind](item.id);
      if (attachment && formId && item.formId?.trim() === formId) pending.set(attachment, item.id);
    }
  }
  if (protectedCount) emitToast({ level: 'warning', message: '已保留已确认或其他单据的批注' });
  if (!pending.size || !formId) return;
  for (const kind of types) {
    for (const item of store.getAnnotationRecordsByType(kind)) {
      if (item.screenshot?.attachmentId) keep.add(item.screenshot.attachmentId);
    }
  }
  for (const [attachment, annotationId] of pending) {
    if (keep.has(attachment)) continue;
    void reviewAttachmentDelete(attachment, { formId, annotationId }).then(result => {
      if (!result.success) throw new Error(result.error_message || '截图附件删除失败');
    }).catch(() => {
      emitToast({ level: 'warning', message: '草稿已删除，代表截图清理失败，请核对附件' });
    });
  }
}
