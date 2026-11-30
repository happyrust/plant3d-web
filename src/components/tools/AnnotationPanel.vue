<script setup lang="ts">
import { computed, ref, watch, type Ref } from 'vue';

import { LayoutGrid, List, MessageSquareMore } from 'lucide-vue-next';

import AnnotationScreenshotCard from './AnnotationScreenshotCard.vue';

import {
  reviewAttachmentDelete,
  reviewCommentCreate,
  reviewCommentDelete,
  reviewCommentUpdate,
} from '@/api/reviewApi';
import ReviewCommentsPanel from '@/components/review/ReviewCommentsPanel.vue';
import ReviewCommentsTimeline from '@/components/review/ReviewCommentsTimeline.vue';
import { attachAnnotationScreenshotByRoute } from '@/composables/annotationReceiptRoute';
import { useAnnotationBindingResolve } from '@/composables/useAnnotationBindingResolve';
import { useAnnotationDraftSession } from '@/composables/useAnnotationDraftSession';
import { useCommentThread } from '@/composables/useCommentThread';
import { useReviewStore } from '@/composables/useReviewStore';
import { useScreenshot } from '@/composables/useScreenshot';
import {
  getAnnotationRefnos,
  getCloudMemberRefnos,
  useToolStore,
  type AnnotationType,
} from '@/composables/useToolStore';
import { useUserStore } from '@/composables/useUserStore';
import { emitToast } from '@/ribbon/toastBus';
import {
  ANNOTATION_SEVERITY_VALUES,
  canEditAnnotationSeverity,
  compareAnnotationSeverity,
  getAnnotationSeverityDisplay,
  getRoleDisplayName,
  getRoleTheme,
  normalizeAnnotationScreenshot,
  UserRole,
  type AnnotationComment,
  type AnnotationScreenshot,
  type AnnotationSeverity,
} from '@/types/auth';

type ToolsApi = {
  ready: Ref<boolean>;
  statusText: Ref<string>;
  flyToAnnotation: (id: string) => void;
  removeAnnotation: (id: string) => void;
  highlightAnnotationTarget?: (refno: string) => void;
  highlightAnnotationTargets?: (refnos: string[]) => void;
  flyToCloudAnnotation?: (id: string) => void;
  flyToRectAnnotation?: (id: string) => void;
  flyToObbAnnotation?: (id: string) => void;
  removeCloudAnnotation?: (id: string) => void;
  removeRectAnnotation?: (id: string) => void;
  removeObbAnnotation?: (id: string) => void;
};

const props = defineProps<{
  tools: ToolsApi;
}>();

const store = useToolStore();
const userStore = useUserStore();
const reviewStore = useReviewStore();
const draftSession = useAnnotationDraftSession();
const { captureAndUpload, isCapturing, uploadProgress } = useScreenshot();

/** 正在截图的批注，格式 `${type}:${id}`（避免不同类型间 id 撞车） */
const capturingAnnotationKey = ref<string | null>(null);

const canCaptureAnnotation = computed(() => {
  const task = reviewStore.currentTask.value;
  return !!task?.id && !isCapturing.value;
});

function isCapturingAnnotation(type: AnnotationType, annotationId: string): boolean {
  return capturingAnnotationKey.value === `${type}:${annotationId}`;
}

/** 读取批注代表截图；兼容历史 cloud 顶层 `thumbnailUrl` / `attachmentId` 字段 */
function resolveAnnotationShot(
  record: { screenshot?: AnnotationScreenshot },
): AnnotationScreenshot | null {
  const legacy = record as { thumbnailUrl?: string; attachmentId?: string };
  return normalizeAnnotationScreenshot(record.screenshot)
    ?? normalizeAnnotationScreenshot({
      thumbnailUrl: legacy.thumbnailUrl,
      attachmentId: legacy.attachmentId,
    })
    ?? null;
}

function findAnnotationRecord(
  type: AnnotationType,
  annotationId: string,
): { title?: string; severity?: AnnotationSeverity } | undefined {
  switch (type) {
    case 'text':
      return store.annotations.value.find((item) => item.id === annotationId);
    case 'cloud':
      return store.cloudAnnotations.value.find((item) => item.id === annotationId);
    case 'rect':
      return store.rectAnnotations.value.find((item) => item.id === annotationId);
    case 'obb':
      return store.obbAnnotations.value.find((item) => item.id === annotationId);
  }
}

/**
 * 为批注拍摄一张代表截图并挂到 record 上（text/cloud/rect/obb 通用）。
 * 语义：覆盖（再次拍摄时替换旧图）；重拍成功后异步清理旧 attachment。
 */
async function captureAnnotationShot(type: AnnotationType, annotationId: string) {
  const task = reviewStore.currentTask.value;
  if (!task?.id) {
    emitToast({ message: '请先进入校审任务后再截图', level: 'warning' });
    return;
  }
  if (isCapturing.value) return;
  const existingScreenshot = store.getAnnotationScreenshot(type, annotationId);
  if (
    existingScreenshot
    && typeof window !== 'undefined'
    && !window.confirm('该批注已有截图，是否重新拍摄并替换？')
  ) {
    return;
  }

  capturingAnnotationKey.value = `${type}:${annotationId}`;
  // U0 出发前盖戳：截图上传期间用户可能切到别的任务，回执只能归属出发时那个任务（方案 §3.6）
  const scopeStamp = draftSession.currentStamp();
  try {
    const annotation = findAnnotationRecord(type, annotationId);
    const previousAttachmentId = existingScreenshot?.attachmentId;
    const severityLabel = getAnnotationSeverityDisplay(annotation?.severity).label;
    const description = [
      severityLabel !== '未设置' ? severityLabel : null,
      annotation?.title?.trim() || null,
    ].filter((part): part is string => !!part).join(' - ');
    const attachment = await captureAndUpload(task.id, {
      kind: 'annotation_shot',
      sourceAnnotationId: annotationId,
      description: description || undefined,
    });
    const route = draftSession.routeDataReceipt(scopeStamp);
    // 提示是瞬态的：人已经在别的任务里就不打扰
    const notify = route.kind !== 'other-scope';
    if (!attachment) {
      if (notify) emitToast({ message: '截图失败，请重试', level: 'error' });
      return;
    }
    const attached = attachAnnotationScreenshotByRoute(store, route, type, annotationId, {
      url: attachment.url,
      attachmentId: attachment.id,
      name: attachment.name,
      capturedAt: attachment.capturedAt,
    });
    if (!attached) {
      // 目标批注已不在（内存里 / 出发时那个容器里都找不到）：删掉刚上传的附件，别留孤儿
      cleanupScreenshotAttachment(attachment.id, '截图附件清理失败');
      if (notify) emitToast({ message: '批注已不存在，截图未保存', level: 'warning' });
      return;
    }
    cleanupScreenshotAttachment(previousAttachmentId, '旧截图附件清理失败', attachment.id);
    if (notify) emitToast({ message: '截图已添加', level: 'success' });
  } finally {
    capturingAnnotationKey.value = null;
  }
}

function cleanupScreenshotAttachment(
  attachmentId: string | undefined,
  failureMessage: string,
  skipAttachmentId?: string
) {
  if (!attachmentId || attachmentId === skipAttachmentId) return;
  void reviewAttachmentDelete(attachmentId).catch((error) => {
    emitToast({
      message: error instanceof Error ? `${failureMessage}：${error.message}` : failureMessage,
      level: 'warning',
    });
  });
}

/**
 * 列表顶部的"严重度筛选"：
 * - null 表示不过滤
 * - 'unset' 表示仅显示未设置的批注
 * - 其它为具体严重度
 */
const severityFilter = ref<AnnotationSeverity | 'unset' | null>(null);

function bucketSeverity(s: AnnotationSeverity | undefined): AnnotationSeverity | 'unset' {
  return s ?? 'unset';
}

function matchesSeverityFilter<T extends { severity?: AnnotationSeverity }>(a: T): boolean {
  if (severityFilter.value === null) return true;
  return bucketSeverity(a.severity) === severityFilter.value;
}

/**
 * 合并批注，按严重度（含 'unset'）计数，用于顶部概览条。
 *
 * 注意：仅统计面板中实际展示的 3 类（text/cloud/rect）。
 * OBB 在 reviewer 面板里被刻意 deprecate（见 AnnotationPanel.test.ts
 * "reviewer path hides legacy OBB affordances and terminology"），
 * 若计入会造成「全部 (N)」与下方可见列表总条数不一致，产生用户困惑。
 */
const severityCounts = computed(() => {
  const counts: Record<AnnotationSeverity | 'unset', number> = {
    principle: 0,
    general: 0,
    drawing: 0,
    unset: 0,
  };
  const all = [
    ...store.annotations.value,
    ...store.cloudAnnotations.value,
    ...store.rectAnnotations.value,
  ];
  for (const item of all) {
    const key = bucketSeverity((item as { severity?: AnnotationSeverity }).severity);
    counts[key]++;
  }
  return counts;
});

const totalAnnotations = computed(() => {
  const c = severityCounts.value;
  return c.principle + c.general + c.drawing + c.unset;
});

function toggleSeverityFilter(next: AnnotationSeverity | 'unset' | null) {
  severityFilter.value = severityFilter.value === next ? null : next;
}

const SEVERITY_FILTER_BUCKETS: {
  key: AnnotationSeverity | 'unset';
  label: string;
  colorClass: string;
  dotClass: string;
}[] = [
  { key: 'principle', label: '原则错误 ×', colorClass: 'bg-red-100 text-red-700 border-red-200', dotClass: 'bg-red-500' },
  { key: 'general', label: '一般错误 △', colorClass: 'bg-orange-100 text-orange-700 border-orange-200', dotClass: 'bg-orange-500' },
  { key: 'drawing', label: '图面错误 ○', colorClass: 'bg-blue-100 text-blue-700 border-blue-200', dotClass: 'bg-blue-500' },
  { key: 'unset', label: '未设置', colorClass: 'bg-muted text-muted-foreground border-border', dotClass: 'bg-gray-300' },
];

const sortedText = computed(() => {
  return [...store.annotations.value]
    .filter(matchesSeverityFilter)
    .sort((a, b) => {
      const bySeverity = compareAnnotationSeverity(a.severity, b.severity);
      return bySeverity !== 0 ? bySeverity : b.createdAt - a.createdAt;
    });
});

const sortedCloud = computed(() => {
  return [...store.cloudAnnotations.value]
    .filter(matchesSeverityFilter)
    .sort((a, b) => {
      const bySeverity = compareAnnotationSeverity(a.severity, b.severity);
      return bySeverity !== 0 ? bySeverity : b.createdAt - a.createdAt;
    });
});

const sortedRect = computed(() => {
  return [...store.rectAnnotations.value]
    .filter(matchesSeverityFilter)
    .sort((a, b) => {
      const bySeverity = compareAnnotationSeverity(a.severity, b.severity);
      return bySeverity !== 0 ? bySeverity : b.createdAt - a.createdAt;
    });
});

const activeText = computed(() => {
  const id = store.activeAnnotationId.value;
  if (!id) return null;
  return store.annotations.value.find((a) => a.id === id) || null;
});

const activeCloud = computed(() => {
  const id = store.activeCloudAnnotationId.value;
  if (!id) return null;
  return store.cloudAnnotations.value.find((a) => a.id === id) || null;
});

const activeRect = computed(() => {
  const id = store.activeRectAnnotationId.value;
  if (!id) return null;
  return store.rectAnnotations.value.find((a) => a.id === id) || null;
});

const activeObb = computed(() => {
  const id = store.activeObbAnnotationId.value;
  if (!id) return null;
  return store.obbAnnotations.value.find((a) => a.id === id) || null;
});

const activeAny = computed(() => {
  return activeText.value || activeCloud.value || activeRect.value || activeObb.value;
});

const currentFocusType = computed<AnnotationType | null>(() => {
  switch (store.toolMode.value) {
    case 'annotation':
      return 'text';
    case 'annotation_cloud':
      return 'cloud';
    case 'annotation_rect':
      return 'rect';
    case 'annotation_obb':
      return 'obb';
    default:
      return store.activeAnnotationContext.value?.type ?? null;
  }
});

const currentFocusTypeLabel = computed(() => {
  switch (currentFocusType.value) {
    case 'text':
      return '文字批注';
    case 'cloud':
      return '云线批注';
    case 'rect':
      return '矩形批注';
    case 'obb':
      return '批注';
    default:
      return '未选择';
  }
});

const currentSelectionSummary = computed(() => {
  const active = store.activeAnnotationContext.value;
  if (!active) return '当前未选中批注';
  const record = active.record as any;
  const title = typeof record.title === 'string' && record.title.trim() ? record.title.trim() : active.id;
  return `${currentFocusTypeLabel.value} / ${title}`;
});

const activeTextCollapsed = computed(() => activeText.value?.collapsed === true);

const activeTextCollapseLabel = computed(() => (activeTextCollapsed.value ? '已最小化' : '展开中'));

function isSectionFocused(type: AnnotationType): boolean {
  return currentFocusType.value === type;
}

const bindingResolve = useAnnotationBindingResolve();

function panelBindingBadge(type: AnnotationType, id: string): {
  label: string;
  tone: string;
  title: string;
} | null {
  void bindingResolve.entries?.value;
  const degrade = bindingResolve.getRecordDegrade?.(type, id);
  if (!degrade) return null;
  return degrade.state === 'missing'
    ? { label: '绑定构件已缺失', tone: 'border-rose-200 bg-rose-50 text-rose-700', title: degrade.title }
    : { label: '绑定位置已失效', tone: 'border-amber-200 bg-amber-50 text-amber-700', title: degrade.title };
}

function isAllBindingsMissing(type: AnnotationType, id: string): boolean {
  const summary = bindingResolve.getRecordSummary?.(type, id);
  return !!summary && summary.missing > 0 && summary.usable === 0;
}

function setMode(mode: 'none' | 'annotation' | 'annotation_cloud' | 'annotation_rect' | 'annotation_obb') {
  store.setToolMode(mode);
}

function setActiveText(id: string) {
  store.activeAnnotationId.value = id;
  store.activeCloudAnnotationId.value = null;
  store.activeRectAnnotationId.value = null;
  store.activeObbAnnotationId.value = null;
  if (bindingResolve.getRecordDegrade?.('text', id)?.state === 'missing') {
    emitToast({ message: '构件在当前模型中已不存在，批注记录已保留', level: 'warning' });
  }
}

function setActiveCloudAnno(id: string) {
  store.activeCloudAnnotationId.value = id;
  store.activeAnnotationId.value = null;
  store.activeRectAnnotationId.value = null;
  store.activeObbAnnotationId.value = null;
  if (bindingResolve.getRecordDegrade?.('cloud', id)?.state === 'missing') {
    emitToast({ message: '构件在当前模型中已不存在，批注记录已保留', level: 'warning' });
  }
}

function setActiveRectAnno(id: string) {
  store.activeRectAnnotationId.value = id;
  store.activeAnnotationId.value = null;
  store.activeCloudAnnotationId.value = null;
  store.activeObbAnnotationId.value = null;
  if (bindingResolve.getRecordDegrade?.('rect', id)?.state === 'missing') {
    emitToast({ message: '构件在当前模型中已不存在，批注记录已保留', level: 'warning' });
  }
}

function toggleTextVisible(id: string, current: boolean) {
  store.updateAnnotationVisible(id, !current);
}

function toggleCloudVisible(id: string, current: boolean) {
  store.updateCloudAnnotationVisible(id, !current);
}

function toggleRectVisible(id: string, current: boolean) {
  store.updateRectAnnotationVisible(id, !current);
}

/**
 * 确保批注关联的模型（按 refnos）已加载，再把视角飞过去。
 *
 * Phase 2 统一读取：借助 `getAnnotationRefnos`，text / cloud / rect / obb
 * 都走一样的逻辑，不再按 `refno` / `refnos` 分叉。
 */
function dispatchShowModelByAnnotation(
  record: { refno?: string; refnos?: string[] } | undefined,
): void {
  if (!record) return;
  const refnos = getAnnotationRefnos(record);
  if (refnos.length === 0) return;
  window.dispatchEvent(
    new CustomEvent('showModelByRefnos', {
      detail: { refnos, regenModel: false },
    }),
  );
}

function flyText(id: string) {
  if (isAllBindingsMissing('text', id)) {
    emitToast({ message: '构件在当前模型中已不存在', level: 'warning' });
    return;
  }
  dispatchShowModelByAnnotation(store.annotations.value.find((a) => a.id === id));
  props.tools.flyToAnnotation(id);
}

function flyCloud(id: string) {
  if (isAllBindingsMissing('cloud', id)) {
    emitToast({ message: '构件在当前模型中已不存在', level: 'warning' });
    return;
  }
  const record = store.cloudAnnotations.value.find((a) => a.id === id);
  const refnos = record ? getCloudMemberRefnos(record) : [];
  if (refnos.length > 0) {
    highlightCloudRefnos(refnos);
    return;
  }
  props.tools.flyToCloudAnnotation?.(id);
}

function flyRect(id: string) {
  if (isAllBindingsMissing('rect', id)) {
    emitToast({ message: '构件在当前模型中已不存在', level: 'warning' });
    return;
  }
  props.tools.flyToRectAnnotation?.(id);
}

function removeText(id: string) {
  const attachmentId = store.getAnnotationScreenshot('text', id)?.attachmentId;
  props.tools.removeAnnotation(id);
  cleanupScreenshotAttachment(attachmentId, '截图附件删除失败');
}

function removeCloud(id: string) {
  const attachmentId = store.getAnnotationScreenshot('cloud', id)?.attachmentId;
  if (props.tools.removeCloudAnnotation) {
    props.tools.removeCloudAnnotation(id);
  } else {
    store.removeCloudAnnotation(id);
  }
  cleanupScreenshotAttachment(attachmentId, '截图附件删除失败');
}

function removeRect(id: string) {
  const attachmentId = store.getAnnotationScreenshot('rect', id)?.attachmentId;
  if (props.tools.removeRectAnnotation) {
    props.tools.removeRectAnnotation(id);
  } else {
    store.removeRectAnnotation(id);
  }
  cleanupScreenshotAttachment(attachmentId, '截图附件删除失败');
}

function updateTitle(v: string) {
  if (activeText.value) {
    store.updateAnnotation(activeText.value.id, { title: v });
    return;
  }
  if (activeCloud.value) {
    store.updateCloudAnnotation(activeCloud.value.id, { title: v });
    return;
  }
  if (activeRect.value) {
    store.updateRectAnnotation(activeRect.value.id, { title: v });
    return;
  }
  if (activeObb.value) {
    store.updateObbAnnotation(activeObb.value.id, { title: v });
    return;
  }
}

function updateDescription(v: string) {
  if (activeText.value) {
    store.updateAnnotation(activeText.value.id, { description: v });
    return;
  }
  if (activeCloud.value) {
    store.updateCloudAnnotation(activeCloud.value.id, { description: v });
    return;
  }
  if (activeRect.value) {
    store.updateRectAnnotation(activeRect.value.id, { description: v });
    return;
  }
  if (activeObb.value) {
    store.updateObbAnnotation(activeObb.value.id, { description: v });
    return;
  }
}

function toggleActiveTextCollapsed() {
  if (!activeText.value) return;
  store.updateAnnotation(activeText.value.id, { collapsed: !activeTextCollapsed.value });
}

// ==================== 严重度 ====================

const SEVERITY_OPTIONS: { value: AnnotationSeverity | ''; label: string }[] = [
  { value: '', label: '未设置' },
  ...ANNOTATION_SEVERITY_VALUES.map((v) => ({ value: v, label: getAnnotationSeverityDisplay(v).label })),
];

/** 当前选中批注是否允许当前用户编辑严重度（作者或审核侧） */
const canEditActiveSeverity = computed<boolean>(() => {
  const rec = activeAny.value as { authorId?: string } | null;
  return canEditAnnotationSeverity(userStore.currentUser.value, rec?.authorId);
});

async function handleChangeSeverity(event: Event) {
  const target = event.target as HTMLSelectElement | null;
  if (!target) return;
  const active = store.activeAnnotationContext.value;
  if (!active) return;
  if (!canEditActiveSeverity.value) return;

  const raw = target.value;
  const next: AnnotationSeverity | undefined = raw === '' ? undefined : (raw as AnnotationSeverity);
  const prev = (active.record as { severity?: AnnotationSeverity }).severity;

  const { saveAnnotationSeverity } = await import('@/composables/useAnnotationSeveritySync');
  const ok = await saveAnnotationSeverity(active.type, active.id, next, {
    formId: reviewStore.currentTask.value?.formId ?? null,
    taskId: reviewStore.currentTask.value?.id ?? null,
  });
  if (!ok) {
    target.value = prev ?? '';
  }
}

// 文字批注创建后弹窗编辑
const showTextEditDialog = ref(false);
const pendingTextTitle = ref('');
const pendingTextDescription = ref('');
// 获取待编辑文字批注的关联 refno（Phase 2：通过 `getAnnotationRefnos` 统一读取）
const pendingAnnotationRefno = computed(() => {
  const id = store.pendingTextAnnotationEditId.value;
  if (!id) return null;
  const rec = store.annotations.value.find((a) => a.id === id);
  if (!rec) return null;
  return getAnnotationRefnos(rec)[0] ?? null;
});

watch(() => store.pendingTextAnnotationEditId.value, (id) => {
  if (id) {
    const rec = store.annotations.value.find((a) => a.id === id);
    if (rec) {
      pendingTextTitle.value = rec.title;
      pendingTextDescription.value = rec.description;
      showTextEditDialog.value = true;
    }
  }
}, { immediate: true });

function confirmTextEdit() {
  const id = store.pendingTextAnnotationEditId.value;
  if (id) {
    store.updateAnnotation(id, {
      title: pendingTextTitle.value,
      description: pendingTextDescription.value,
    });
  }
  showTextEditDialog.value = false;
  store.pendingTextAnnotationEditId.value = null;
}

function cancelTextEdit() {
  showTextEditDialog.value = false;
  store.pendingTextAnnotationEditId.value = null;
}

function highlightTextRefno(refno: string) {
  if (props.tools.highlightAnnotationTarget) {
    props.tools.highlightAnnotationTarget(refno);
  }
}

function highlightCloudRefnos(refnos: string[]) {
  if (props.tools.highlightAnnotationTargets && refnos.length > 0) {
    props.tools.highlightAnnotationTargets(refnos);
  }
}

// ==================== 评论/意见管理 ====================

const newCommentContent = ref('');
const replyToCommentId = ref<string | null>(null);
const editingCommentId = ref<string | null>(null);
const editingCommentContent = ref('');

// 意见视图模式：timeline = 时间线, columns = 三栏视图, list = 列表视图
const commentsViewMode = ref<'timeline' | 'list' | 'columns'>('timeline');

// 获取当前选中批注的类型
const activeAnnotationType = computed<AnnotationType | null>(() => {
  if (activeText.value) return 'text';
  if (activeCloud.value) return 'cloud';
  if (activeRect.value) return 'rect';
  if (activeObb.value) return 'obb';
  return null;
});

/**
 * 当前批注评论的正式单据上下文。
 *
 * 来源 `reviewStore.currentTask`：在工具面板里我们没有更细的任务上下文，
 * 但仍要按 form_id / task_id 切片读写，避免和其他单据的评论互相覆盖。
 */
const annotationCommentContextFormId = computed<string | null>(() => {
  const value = reviewStore.currentTask.value?.formId;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
});
const annotationCommentContextTaskId = computed<string | null>(() => {
  const value = reviewStore.currentTask.value?.id;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
});

const {
  comments: activeComments,
} = useCommentThread(() => ({
  annotationType: activeAnnotationType.value,
  annotationId: activeAny.value?.id ?? null,
  formId: annotationCommentContextFormId.value,
  taskId: annotationCommentContextTaskId.value,
}));

// 按角色分组的评论
const commentsByRole = computed(() => {
  const groups: Record<string, AnnotationComment[]> = {};

  for (const comment of activeComments.value) {
    const roleKey = comment.authorRole;
    if (!groups[roleKey]) {
      groups[roleKey] = [];
    }
    groups[roleKey].push(comment);
  }

  // 按时间排序每个分组
  for (const key of Object.keys(groups)) {
    const list = groups[key];
    if (list) {
      list.sort((a, b) => a.createdAt - b.createdAt);
    }
  }

  return groups;
});

function getRoleInlineStyle(role: UserRole): Record<string, string> {
  const theme = getRoleTheme(role);
  return {
    backgroundColor: theme.bgColor,
    color: theme.textColor,
    borderColor: theme.columnBorder,
  };
}

// 添加评论
async function addComment() {
  if (!newCommentContent.value.trim()) return;
  if (!activeAny.value || !activeAnnotationType.value) return;

  const user = userStore.currentUser.value;
  if (!user) return;

  const content = newCommentContent.value.trim();
  const replyToId = replyToCommentId.value || undefined;

  const annType = activeAnnotationType.value;
  const annId = activeAny.value.id;
  const formId = annotationCommentContextFormId.value;
  const taskId = annotationCommentContextTaskId.value;

  try {
    const resp = await reviewCommentCreate({
      annotationId: annId,
      annotationType: annType,
      authorId: user.id,
      authorName: user.name,
      authorRole: user.role,
      content,
      replyToId,
      formId: formId ?? undefined,
      taskId: taskId ?? undefined,
    });
    if (resp.success && resp.comment) {
      store.addCommentToAnnotation(annType, annId, resp.comment, formId, taskId);
    } else {
      emitToast({ message: resp.error_message || '评论发送失败，请重试', level: 'warning' });
      return;
    }
  } catch {
    emitToast({ message: '网络异常，评论发送失败', level: 'error' });
    return;
  }

  newCommentContent.value = '';
  replyToCommentId.value = null;
}

// 开始编辑评论
function startEditComment(comment: AnnotationComment) {
  editingCommentId.value = comment.id;
  editingCommentContent.value = comment.content;
}

async function saveEditComment() {
  if (!editingCommentId.value || !editingCommentContent.value.trim()) return;
  if (!activeAny.value || !activeAnnotationType.value) return;

  const content = editingCommentContent.value.trim();
  const commentId = editingCommentId.value;
  const annType = activeAnnotationType.value;
  const annId = activeAny.value.id;
  const formId = annotationCommentContextFormId.value;
  const taskId = annotationCommentContextTaskId.value;
  const prevContent = activeComments.value.find(c => c.id === commentId)?.content;

  store.updateAnnotationComment(annType, annId, commentId, { content }, formId, taskId);

  try {
    const resp = await reviewCommentUpdate(commentId, content, {
      formId: formId ?? undefined,
      taskId: taskId ?? undefined,
    });
    if (resp && resp.success === false) {
      store.updateAnnotationComment(annType, annId, commentId, { content: prevContent }, formId, taskId);
      emitToast({ message: resp.error_message || '评论更新被拒绝，已回滚', level: 'warning' });
    }
  } catch {
    // 网络异常保留本地（与严重度策略一致）
  }

  editingCommentId.value = null;
  editingCommentContent.value = '';
}

// 取消编辑
function cancelEditComment() {
  editingCommentId.value = null;
  editingCommentContent.value = '';
}

async function deleteComment(commentId: string) {
  if (!activeAny.value || !activeAnnotationType.value) return;
  if (!window.confirm('确认删除这条评论？删除后不可恢复。')) return;

  const annType = activeAnnotationType.value;
  const annId = activeAny.value.id;
  const formId = annotationCommentContextFormId.value;
  const taskId = annotationCommentContextTaskId.value;

  try {
    await reviewCommentDelete(commentId, {
      formId: formId ?? undefined,
      taskId: taskId ?? undefined,
    });
  } catch {
    // 后端失败降级本地
  }

  store.removeAnnotationComment(annType, annId, commentId, formId, taskId);
}

// 设置回复目标
function setReplyTo(comment: AnnotationComment) {
  replyToCommentId.value = comment.id;
}

// 取消回复
function cancelReply() {
  replyToCommentId.value = null;
}

// 获取被回复的评论
function getReplyToComment(replyToId: string | undefined): AnnotationComment | null {
  if (!replyToId) return null;
  return activeComments.value.find(c => c.id === replyToId) || null;
}

// 判断当前用户是否可以编辑/删除某条评论
function canEditComment(comment: AnnotationComment): boolean {
  const user = userStore.currentUser.value;
  if (!user) return false;
  // 只有作者本人或管理员可以编辑
  return comment.authorId === user.id || user.role === UserRole.ADMIN;
}

// 格式化时间
function formatCommentTime(timestamp: number): string {
  const date = new Date(timestamp);
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <!-- 文字批注创建后编辑弹窗 -->
    <div v-if="showTextEditDialog" class="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div class="w-80 rounded-lg border border-border bg-background p-4 shadow-xl">
        <div class="text-base font-semibold">编辑文字批注</div>
        <div class="mt-1 text-xs text-muted-foreground">图钉已创建，请输入批注信息</div>
        <!-- 显示关联构件 refno -->
        <div v-if="pendingAnnotationRefno" class="mt-2 flex items-center gap-1 text-xs">
          <span class="text-muted-foreground">关联构件：</span>
          <span class="rounded bg-brand-subtle px-1.5 py-0.5 font-mono text-brand">{{ pendingAnnotationRefno }}</span>
        </div>
        <div v-else class="mt-2 text-xs text-muted-foreground/60">未关联构件</div>

        <div class="mt-4 flex flex-col gap-3">
          <div>
            <label class="text-xs text-muted-foreground">标题</label>
            <input v-model="pendingTextTitle"
              class="mt-1 h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              placeholder="输入批注标题" @keyup.enter="confirmTextEdit" />
          </div>

          <div>
            <label class="text-xs text-muted-foreground">描述</label>
            <textarea v-model="pendingTextDescription"
              class="mt-1 min-h-20 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              placeholder="输入批注描述（可选）" />
          </div>
        </div>

        <div class="mt-4 flex justify-end gap-2">
          <button type="button"
            class="h-9 rounded-md border border-input bg-background px-4 text-sm hover:bg-muted"
            @click="cancelTextEdit">
            取消
          </button>
          <button type="button"
            class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground hover:bg-primary/90"
            @click="confirmTextEdit">
            确定
          </button>
        </div>
      </div>
    </div>

    <div class="rounded-md border border-border bg-background p-3">
      <div class="text-sm font-semibold">工具状态</div>
      <div class="mt-1 text-xs text-muted-foreground">{{ tools.statusText }}</div>

      <div class="mt-3 flex flex-wrap gap-2">
        <button type="button"
          class="h-9 rounded-md border border-input bg-background px-3 text-sm hover:bg-muted"
          :class="store.toolMode.value === 'none' ? 'bg-muted' : ''"
          @click="setMode('none')">
          关闭
        </button>

        <button type="button"
          class="h-9 rounded-md border border-input bg-background px-3 text-sm hover:bg-muted"
          :class="store.toolMode.value === 'annotation' ? 'bg-muted' : ''"
          @click="setMode('annotation')">
          文字
        </button>

        <button type="button"
          class="h-9 rounded-md border border-input bg-background px-3 text-sm hover:bg-muted"
          :class="store.toolMode.value === 'annotation_cloud' ? 'bg-muted' : ''"
          @click="setMode('annotation_cloud')">
          云线
        </button>

        <button type="button"
          class="h-9 rounded-md border border-input bg-background px-3 text-sm hover:bg-muted"
          :class="store.toolMode.value === 'annotation_rect' ? 'bg-muted' : ''"
          @click="setMode('annotation_rect')">
          矩形
        </button>
      </div>

      <div class="mt-2 text-xs text-muted-foreground">
        文字/云线/矩形：点击模型表面创建 reviewer 可见批注。
      </div>

      <div class="mt-3 grid gap-2 sm:grid-cols-2">
        <div class="rounded-md border border-border bg-muted/40 px-3 py-2">
          <div class="text-[11px] text-muted-foreground">当前类型</div>
          <div data-testid="annotation-panel-current-type-label" class="mt-1 text-sm font-medium text-foreground">
            {{ currentFocusTypeLabel }}
          </div>
        </div>
        <div class="rounded-md border border-border bg-muted/40 px-3 py-2">
          <div class="text-[11px] text-muted-foreground">当前选中</div>
          <div data-testid="annotation-panel-current-selection-label" class="mt-1 truncate text-sm font-medium text-foreground">
            {{ currentSelectionSummary }}
          </div>
        </div>
      </div>

      <!-- 错误类型概览与筛选 -->
      <div data-testid="annotation-panel-severity-overview" class="mt-3">
        <div class="flex items-center justify-between">
          <div class="text-[11px] text-muted-foreground">按错误类型筛选（点击切换）</div>
          <button type="button"
            data-testid="annotation-panel-severity-filter-clear"
            class="h-6 rounded border px-2 text-[11px] transition-colors"
            :class="severityFilter === null ? 'border-primary bg-primary/10 text-primary' : 'border-input bg-background text-muted-foreground hover:bg-muted'"
            @click="severityFilter = null">
            全部 ({{ totalAnnotations }})
          </button>
        </div>
        <div class="mt-1.5 flex flex-wrap gap-1.5">
          <button v-for="bucket in SEVERITY_FILTER_BUCKETS"
            :key="bucket.key"
            type="button"
            :data-testid="'annotation-panel-severity-filter-' + bucket.key"
            class="inline-flex items-center gap-1.5 h-6 rounded border px-2 text-[11px] transition-opacity"
            :class="[
              bucket.colorClass,
              severityFilter === bucket.key ? 'ring-2 ring-primary/40' : '',
              severityCounts[bucket.key] === 0 ? 'opacity-40 cursor-not-allowed' : 'hover:opacity-80',
            ]"
            :disabled="severityCounts[bucket.key] === 0"
            @click="toggleSeverityFilter(bucket.key)">
            <span class="inline-block h-1.5 w-1.5 rounded-full" :class="bucket.dotClass" />
            {{ bucket.label }}
            <span class="ml-0.5 font-semibold">{{ severityCounts[bucket.key] }}</span>
          </button>
        </div>
      </div>
    </div>

    <div data-testid="annotation-panel-section-text"
      class="rounded-md border border-border bg-background p-3 transition-colors"
      :data-active="isSectionFocused('text') ? 'true' : 'false'"
      :class="isSectionFocused('text') ? 'border-ring bg-muted/20' : ''">
      <div class="flex items-center justify-between gap-2">
        <div class="text-sm font-semibold">文字批注</div>
        <div class="text-xs text-muted-foreground">共 {{ store.annotationCount }} 条</div>
      </div>

      <div v-if="sortedText.length === 0" class="mt-2 text-sm text-muted-foreground">
        暂无文字批注。
      </div>

      <div v-else class="mt-2 flex flex-col gap-2">
        <button v-for="a in sortedText"
          :key="a.id"
          type="button"
          class="w-full rounded-md border border-border p-2 text-left hover:bg-muted"
          :class="store.activeAnnotationId.value === a.id ? 'bg-muted' : ''"
          @click="setActiveText(a.id)">
          <div class="flex items-center justify-between gap-2">
            <div class="min-w-0 flex-1">
              <div class="truncate text-sm">
                <span class="font-semibold">{{ a.glyph }}</span>
                <span class="ml-2">{{ a.title }}</span>
                <span v-if="a.refno" class="ml-1 inline-block rounded bg-brand-subtle px-1 py-0.5 font-mono text-[10px] text-brand" :title="'RefNo: ' + a.refno">{{ a.refno }}</span>
                <span v-if="a.severity" class="ml-1 inline-block rounded border px-1 py-0.5 text-[10px]"
                  :class="getAnnotationSeverityDisplay(a.severity).color"
                  :title="getAnnotationSeverityDisplay(a.severity).label">
                  {{ getAnnotationSeverityDisplay(a.severity).symbol }} {{ getAnnotationSeverityDisplay(a.severity).label }}
                </span>
                <span v-if="a.collapsed" class="ml-1 inline-block rounded bg-warning-subtle px-1 py-0.5 text-[10px] text-warning">
                  已最小化
                </span>
                <span v-if="panelBindingBadge('text', a.id)"
                  class="ml-1 inline-block rounded border px-1 py-0.5 text-[10px] font-medium"
                  :class="panelBindingBadge('text', a.id)!.tone"
                  :title="panelBindingBadge('text', a.id)!.title"
                  :data-testid="`annotation-panel-binding-badge-text-${a.id}`">
                  {{ panelBindingBadge('text', a.id)!.label }}
                </span>
              </div>
              <div class="mt-0.5 truncate text-xs text-muted-foreground">{{ a.description || '（无描述）' }}</div>
            </div>

            <div class="flex shrink-0 items-center gap-2">
              <span class="text-xs text-muted-foreground">{{ new Date(a.createdAt).toLocaleString() }}</span>
            </div>
          </div>

          <AnnotationScreenshotCard :screenshot="resolveAnnotationShot(a)"
            :can-capture="canCaptureAnnotation"
            :capturing="isCapturingAnnotation('text', a.id)"
            :upload-progress="uploadProgress"
            @capture="captureAnnotationShot('text', a.id)" />

          <div class="mt-2 flex flex-wrap gap-2">
            <button type="button"
              class="h-8 rounded-md border border-input bg-background px-2 text-xs hover:bg-muted"
              @click.stop="flyText(a.id)">
              定位
            </button>

            <button v-if="a.refno" type="button"
              class="h-8 rounded-md border border-input bg-background px-2 text-xs hover:bg-muted"
              @click.stop="highlightTextRefno(a.refno)">
              高亮
            </button>

            <button type="button"
              class="h-8 rounded-md border border-input bg-background px-2 text-xs hover:bg-muted"
              @click.stop="toggleTextVisible(a.id, a.visible)">
              {{ a.visible ? '隐藏' : '显示' }}
            </button>

            <button type="button"
              class="h-8 rounded-md border border-input bg-background px-2 text-xs text-destructive hover:bg-muted"
              @click.stop="removeText(a.id)">
              删除
            </button>
          </div>
        </button>
      </div>
    </div>

    <div data-testid="annotation-panel-section-cloud"
      class="rounded-md border border-border bg-background p-3 transition-colors"
      :data-active="isSectionFocused('cloud') ? 'true' : 'false'"
      :class="isSectionFocused('cloud') ? 'border-ring bg-muted/20' : ''">
      <div class="flex items-center justify-between gap-2">
        <div class="text-sm font-semibold">云线批注</div>
        <div class="text-xs text-muted-foreground">共 {{ store.cloudAnnotationCount }} 条</div>
      </div>

      <div v-if="sortedCloud.length === 0" class="mt-2 text-sm text-muted-foreground">
        暂无云线批注。
      </div>

      <div v-else class="mt-2 flex flex-col gap-2">
        <button v-for="a in sortedCloud"
          :key="a.id"
          type="button"
          class="w-full rounded-md border border-border p-2 text-left hover:bg-muted"
          :class="store.activeCloudAnnotationId.value === a.id ? 'bg-muted' : ''"
          @click="setActiveCloudAnno(a.id)">
          <div class="flex items-center justify-between gap-2">
            <div class="min-w-0 flex-1">
              <div class="truncate text-sm">
                <span class="font-semibold">{{ a.title }}</span>
                <span v-if="a.severity" class="ml-1 inline-block rounded border px-1 py-0.5 text-[10px]"
                  :class="getAnnotationSeverityDisplay(a.severity).color"
                  :title="getAnnotationSeverityDisplay(a.severity).label">
                  {{ getAnnotationSeverityDisplay(a.severity).symbol }} {{ getAnnotationSeverityDisplay(a.severity).label }}
                </span>
                <span v-if="panelBindingBadge('cloud', a.id)"
                  class="ml-1 inline-block rounded border px-1 py-0.5 text-[10px] font-medium"
                  :class="panelBindingBadge('cloud', a.id)!.tone"
                  :title="panelBindingBadge('cloud', a.id)!.title"
                  :data-testid="`annotation-panel-binding-badge-cloud-${a.id}`">
                  {{ panelBindingBadge('cloud', a.id)!.label }}
                </span>
              </div>
              <div class="mt-0.5 truncate text-xs text-muted-foreground">{{ a.description || '（无描述）' }}</div>
            </div>

            <div class="flex shrink-0 items-center gap-2">
              <span class="text-xs text-muted-foreground">{{ new Date(a.createdAt).toLocaleString() }}</span>
            </div>
          </div>

          <AnnotationScreenshotCard :screenshot="resolveAnnotationShot(a)"
            :can-capture="canCaptureAnnotation"
            :capturing="isCapturingAnnotation('cloud', a.id)"
            :upload-progress="uploadProgress"
            @capture="captureAnnotationShot('cloud', a.id)" />

          <div class="mt-2 flex flex-wrap gap-2">
            <button type="button"
              class="h-8 rounded-md border border-input bg-background px-2 text-xs hover:bg-muted"
              @click.stop="flyCloud(a.id)">
              定位
            </button>

            <button v-if="getCloudMemberRefnos(a).length > 0" type="button"
              class="h-8 rounded-md border border-input bg-background px-2 text-xs hover:bg-muted"
              @click.stop="highlightCloudRefnos(getCloudMemberRefnos(a))">
              高亮
            </button>

            <button type="button"
              class="h-8 rounded-md border border-input bg-background px-2 text-xs hover:bg-muted"
              @click.stop="toggleCloudVisible(a.id, a.visible)">
              {{ a.visible ? '隐藏' : '显示' }}
            </button>

            <button type="button"
              class="h-8 rounded-md border border-input bg-background px-2 text-xs text-destructive hover:bg-muted"
              @click.stop="removeCloud(a.id)">
              删除
            </button>
          </div>
        </button>
      </div>
    </div>

    <div data-testid="annotation-panel-section-rect"
      class="rounded-md border border-border bg-background p-3 transition-colors"
      :data-active="isSectionFocused('rect') ? 'true' : 'false'"
      :class="isSectionFocused('rect') ? 'border-ring bg-muted/20' : ''">
      <div class="flex items-center justify-between gap-2">
        <div class="text-sm font-semibold">矩形批注</div>
        <div class="text-xs text-muted-foreground">共 {{ store.rectAnnotationCount }} 条</div>
      </div>

      <div v-if="sortedRect.length === 0" class="mt-2 text-sm text-muted-foreground">
        暂无矩形批注。
      </div>

      <div v-else class="mt-2 flex flex-col gap-2">
        <button v-for="a in sortedRect"
          :key="a.id"
          type="button"
          class="w-full rounded-md border border-border p-2 text-left hover:bg-muted"
          :class="store.activeRectAnnotationId.value === a.id ? 'bg-muted' : ''"
          @click="setActiveRectAnno(a.id)">
          <div class="flex items-center justify-between gap-2">
            <div class="min-w-0 flex-1">
              <div class="truncate text-sm">
                <span class="font-semibold">{{ a.title }}</span>
                <span v-if="a.severity" class="ml-1 inline-block rounded border px-1 py-0.5 text-[10px]"
                  :class="getAnnotationSeverityDisplay(a.severity).color"
                  :title="getAnnotationSeverityDisplay(a.severity).label">
                  {{ getAnnotationSeverityDisplay(a.severity).symbol }} {{ getAnnotationSeverityDisplay(a.severity).label }}
                </span>
              </div>
              <div class="mt-0.5 truncate text-xs text-muted-foreground">{{ a.description || '（无描述）' }}</div>
            </div>

            <div class="flex shrink-0 items-center gap-2">
              <span class="text-xs text-muted-foreground">{{ new Date(a.createdAt).toLocaleString() }}</span>
            </div>
          </div>

          <AnnotationScreenshotCard :screenshot="resolveAnnotationShot(a)"
            :can-capture="canCaptureAnnotation"
            :capturing="isCapturingAnnotation('rect', a.id)"
            :upload-progress="uploadProgress"
            @capture="captureAnnotationShot('rect', a.id)" />

          <div class="mt-2 flex flex-wrap gap-2">
            <button type="button"
              class="h-8 rounded-md border border-input bg-background px-2 text-xs hover:bg-muted"
              @click.stop="flyRect(a.id)">
              定位
            </button>

            <button type="button"
              class="h-8 rounded-md border border-input bg-background px-2 text-xs hover:bg-muted"
              @click.stop="toggleRectVisible(a.id, a.visible)">
              {{ a.visible ? '隐藏' : '显示' }}
            </button>

            <button type="button"
              class="h-8 rounded-md border border-input bg-background px-2 text-xs text-destructive hover:bg-muted"
              @click.stop="removeRect(a.id)">
              删除
            </button>
          </div>
        </button>
      </div>
    </div>

    <div class="rounded-md border border-border bg-background p-3">
      <div class="text-sm font-semibold">编辑</div>

      <div v-if="!activeAny" class="mt-2 text-sm text-muted-foreground">
        选择一个批注后可编辑标题与描述。
      </div>

      <div v-else class="mt-2 flex flex-col gap-2">
        <template v-if="activeText">
          <div class="rounded-md border border-border bg-muted/40 px-3 py-2">
            <div class="text-[11px] text-muted-foreground">显示状态</div>
            <div class="mt-1 flex items-center justify-between gap-3">
              <div data-testid="annotation-panel-text-collapse-state" class="text-sm font-medium text-foreground">
                {{ activeTextCollapseLabel }}
              </div>
              <button data-testid="annotation-panel-text-collapse-toggle"
                type="button"
                class="h-8 rounded-md border border-input bg-background px-3 text-xs hover:bg-muted"
                @click="toggleActiveTextCollapsed">
                {{ activeTextCollapsed ? '恢复展开' : '最小化' }}
              </button>
            </div>
            <div class="mt-1 text-xs text-muted-foreground">
              最小化后，视图中的文字面板会收成锚点处的水滴图钉。
            </div>
          </div>
        </template>

        <label class="text-xs text-muted-foreground">标题</label>
        <input class="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
          :value="activeAny.title"
          @input="updateTitle(($event.target as HTMLInputElement).value)" />

        <label class="text-xs text-muted-foreground">描述</label>
        <textarea class="min-h-24 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
          :value="activeAny.description"
          @input="updateDescription(($event.target as HTMLTextAreaElement).value)" />

        <label class="mt-1 text-xs text-muted-foreground">
          错误类型
          <span v-if="!canEditActiveSeverity" class="ml-1 text-[10px] text-muted-foreground">（仅批注作者或校对/审核可修改）</span>
        </label>
        <div class="flex items-center gap-2">
          <select data-testid="annotation-panel-severity-select"
            class="h-9 flex-1 rounded-md border border-input bg-background px-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"
            :value="(activeAny as any).severity || ''"
            :disabled="!canEditActiveSeverity"
            @change="handleChangeSeverity">
            <option v-for="opt in SEVERITY_OPTIONS" :key="opt.value || 'none'" :value="opt.value">
              {{ opt.label }}
            </option>
          </select>
          <span v-if="(activeAny as any).severity"
            class="inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px]"
            :class="getAnnotationSeverityDisplay((activeAny as any).severity).color">
            {{ getAnnotationSeverityDisplay((activeAny as any).severity).symbol }}
            {{ getAnnotationSeverityDisplay((activeAny as any).severity).label }}
          </span>
        </div>

        <div class="text-xs text-muted-foreground">修改会自动同步到场景与本地存储。</div>
      </div>
    </div>

    <!-- 意见/评论卡片 -->
    <div class="rounded-md border border-border bg-background p-3">
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2">
          <span class="text-sm font-semibold">意见管理</span>
          <span v-if="activeComments.length > 0" class="text-xs text-muted-foreground">
            ({{ activeComments.length }} 条)
          </span>
        </div>
        <!-- 视图切换按钮 -->
        <div class="flex items-center gap-1 rounded-lg border border-border bg-muted p-1">
          <button type="button"
            class="flex h-6 w-6 items-center justify-center rounded-md transition-colors"
            :class="commentsViewMode === 'timeline' ? 'bg-brand text-brand-foreground shadow-sm' : 'text-muted-foreground hover:bg-background'"
            title="时间线视图"
            @click="commentsViewMode = 'timeline'">
            <MessageSquareMore class="h-3.5 w-3.5" />
          </button>
          <button type="button"
            class="flex h-6 w-6 items-center justify-center rounded-md transition-colors"
            :class="commentsViewMode === 'columns' ? 'bg-brand text-brand-foreground shadow-sm' : 'text-muted-foreground hover:bg-background'"
            title="三栏视图"
            @click="commentsViewMode = 'columns'">
            <LayoutGrid class="h-3.5 w-3.5" />
          </button>
          <button type="button"
            class="flex h-6 w-6 items-center justify-center rounded-md transition-colors"
            :class="commentsViewMode === 'list' ? 'bg-brand text-brand-foreground shadow-sm' : 'text-muted-foreground hover:bg-background'"
            title="列表视图"
            @click="commentsViewMode = 'list'">
            <List class="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div v-if="!activeAny" class="mt-2 text-sm text-muted-foreground">
        选择一个批注后可查看和添加意见。
      </div>

      <!-- 时间线视图 -->
      <div v-else-if="commentsViewMode === 'timeline'" class="mt-3">
        <ReviewCommentsTimeline :annotation-type="activeAnnotationType"
          :annotation-id="activeAny?.id || null"
          :annotation-label="activeAny ? currentSelectionSummary : undefined"
          :context-form-id="annotationCommentContextFormId"
          :context-task-id="annotationCommentContextTaskId" />
      </div>

      <!-- 三栏视图 -->
      <div v-else-if="commentsViewMode === 'columns'" class="mt-3">
        <ReviewCommentsPanel :annotation-type="activeAnnotationType"
          :annotation-id="activeAny?.id || null"
          :context-form-id="annotationCommentContextFormId"
          :context-task-id="annotationCommentContextTaskId" />
      </div>

      <!-- 列表视图 (原有逻辑) -->
      <div v-else class="mt-2 flex flex-col gap-3">
        <!-- 按角色分组显示评论 -->
        <template v-if="Object.keys(commentsByRole).length > 0">
          <div v-for="(comments, role) in commentsByRole" :key="role" class="rounded-md border p-2"
            :style="getRoleInlineStyle(role as UserRole)">
            <div class="mb-2 text-xs font-semibold">
              {{ getRoleDisplayName(role as UserRole) }}意见 ({{ comments.length }})
            </div>

            <div class="flex flex-col gap-2">
              <div v-for="comment in comments" :key="comment.id"
                class="rounded bg-white/80 p-2 text-sm dark:bg-black/20">
                <!-- 回复引用 -->
                <div v-if="comment.replyToId" class="mb-1 border-l-2 border-slate-300 pl-2 text-xs text-muted-foreground">
                  <template v-if="getReplyToComment(comment.replyToId)">
                    回复 {{ getReplyToComment(comment.replyToId)?.authorName }}:
                    "{{ getReplyToComment(comment.replyToId)?.content.slice(0, 30) }}{{ (getReplyToComment(comment.replyToId)?.content.length || 0) > 30 ? '...' : '' }}"
                  </template>
                </div>

                <!-- 评论内容（编辑模式） -->
                <div v-if="editingCommentId === comment.id" class="flex flex-col gap-2">
                  <textarea v-model="editingCommentContent"
                    class="min-h-16 w-full rounded border border-input bg-background px-2 py-1 text-sm"
                    @keyup.enter.ctrl="saveEditComment" />
                  <div class="flex gap-2">
                    <button type="button"
                      class="h-7 rounded bg-primary px-2 text-xs text-primary-foreground hover:bg-primary/90"
                      @click="saveEditComment">
                      保存
                    </button>
                    <button type="button"
                      class="h-7 rounded border border-input px-2 text-xs hover:bg-muted"
                      @click="cancelEditComment">
                      取消
                    </button>
                  </div>
                </div>

                <!-- 评论内容（显示模式） -->
                <template v-else>
                  <div class="whitespace-pre-wrap break-words">{{ comment.content }}</div>

                  <div class="mt-1 flex items-center justify-between">
                    <div class="text-xs text-muted-foreground">
                      {{ comment.authorName }} · {{ formatCommentTime(comment.createdAt) }}
                      <span v-if="comment.updatedAt" class="ml-1">(已编辑)</span>
                    </div>

                    <div class="flex gap-1">
                      <button type="button"
                        class="h-6 rounded px-1.5 text-xs text-brand hover:bg-brand-subtle"
                        @click="setReplyTo(comment)">
                        回复
                      </button>
                      <template v-if="canEditComment(comment)">
                        <button type="button"
                          class="h-6 rounded px-1.5 text-xs hover:bg-muted"
                          @click="startEditComment(comment)">
                          编辑
                        </button>
                        <button type="button"
                          class="h-6 rounded px-1.5 text-xs text-destructive hover:bg-danger-subtle"
                          @click="deleteComment(comment.id)">
                          删除
                        </button>
                      </template>
                    </div>
                  </div>
                </template>
              </div>
            </div>
          </div>
        </template>

        <div v-else class="text-sm text-muted-foreground">
          暂无意见，点击下方添加。
        </div>

        <!-- 添加意见 -->
        <div class="rounded-md border border-dashed border-border p-2">
          <div class="mb-2 flex items-center gap-2">
            <span class="text-xs font-medium">添加意见</span>
            <span v-if="userStore.currentUser.value"
              class="rounded px-1.5 py-0.5 text-xs"
              :style="getRoleInlineStyle(userStore.currentUser.value.role)">
              {{ getRoleDisplayName(userStore.currentUser.value.role) }}
            </span>
          </div>

          <!-- 回复提示 -->
          <div v-if="replyToCommentId" class="mb-2 flex items-center gap-2 rounded bg-muted/50 px-2 py-1 text-xs">
            <span class="text-muted-foreground">
              回复 {{ getReplyToComment(replyToCommentId)?.authorName }}
            </span>
            <button type="button" class="ml-auto text-muted-foreground hover:text-foreground" @click="cancelReply">
              ×
            </button>
          </div>

          <textarea v-model="newCommentContent"
            class="min-h-16 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            placeholder="输入您的意见..."
            @keyup.enter.ctrl="addComment" />

          <div class="mt-2 flex items-center justify-between">
            <span class="text-xs text-muted-foreground">Ctrl+Enter 快捷提交</span>
            <button type="button"
              class="h-8 rounded-md bg-primary px-3 text-sm text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
              :disabled="!newCommentContent.trim() || !userStore.currentUser.value"
              @click="addComment">
              提交意见
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
