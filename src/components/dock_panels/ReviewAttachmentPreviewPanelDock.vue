<script setup lang="ts">
import { computed, watch } from 'vue';

import { AppWindow, Download, ExternalLink, FileSearch, Loader2, RefreshCw } from 'lucide-vue-next';

import { popoutReviewAttachmentPanel } from '@/components/dock_panels/reviewAttachmentPreviewLayout';
import { formatAttachmentSize } from '@/components/review/reviewAttachmentFlow';
import WordDocumentViewer from '@/components/review/WordDocumentViewer.vue';
import {
  activeReviewAttachmentPreview,
  buildReviewAttachmentDownloadUrl,
  buildReviewAttachmentInlineUrl,
  clearReviewAttachmentPreview,
  markReviewAttachmentPreviewFailed,
  retryReviewAttachmentPreview,
  reviewAttachmentPreviewError,
  reviewAttachmentPreviewStatus,
  reviewAttachmentWordFile,
} from '@/composables/useReviewAttachmentPreview';
import { useReviewStore } from '@/composables/useReviewStore';

const props = defineProps<{
  params?: {
    containerApi?: {
      getPanel: (id: string) => { api?: { location?: { type?: string } } } | undefined;
      addPopoutGroup: (item: unknown) => void;
    };
  };
}>();

const reviewStore = useReviewStore();

function popoutPreview(): void {
  const containerApi = props.params?.containerApi;
  if (!containerApi) return;
  popoutReviewAttachmentPanel(containerApi);
}

watch(
  () => reviewStore.currentTask.value?.id,
  taskId => {
    const preview = activeReviewAttachmentPreview.value;
    if (!preview) return;
    // 发起单在任务还没成为当前任务时按单据号预览。当前任务为空不能把这块清掉。
    if (!taskId) return;
    const formId = reviewStore.currentTask.value?.formId;
    if (preview.taskId !== taskId && preview.taskId !== formId) clearReviewAttachmentPreview();
  },
  { immediate: true },
);

function downloadAttachment(): void {
  const preview = activeReviewAttachmentPreview.value;
  if (!preview) return;
  const link = document.createElement('a');
  link.href = buildReviewAttachmentDownloadUrl({
    name: preview.attachment.name,
    url: preview.url,
  });
  link.download = preview.attachment.name;
  link.click();
}

/** Word 文档（.docx / .doc）浏览器无法原生在新标签页内联渲染，window.open 只会重复触发下载；仅对 PDF / 图片显示新窗口打开 */
const canOpenInNewWindow = computed(() => {
  const kind = activeReviewAttachmentPreview.value?.kind;
  return kind === 'pdf' || kind === 'image';
});

const inlinePreviewUrl = computed(() => {
  const preview = activeReviewAttachmentPreview.value;
  if (!preview) return '';
  return buildReviewAttachmentInlineUrl({
    name: preview.attachment.name,
    url: preview.url,
  });
});

function openInNewWindow(): void {
  const href = inlinePreviewUrl.value;
  if (!href) return;
  window.open(href, '_blank', 'noopener,noreferrer');
}

function handleImageError(): void {
  markReviewAttachmentPreviewFailed('图片无法在页面内显示');
}

/** 头部副标题：类型 + 体积，让预览面板自己交代打开的是什么 */
function describeAttachment(): string {
  const preview = activeReviewAttachmentPreview.value;
  if (!preview) return '';
  const extension = preview.attachment.name.split('.').pop()?.toUpperCase();
  return [extension, formatAttachmentSize(preview.attachment.size)]
    .filter(Boolean)
    .join(' · ');
}
</script>

<template>
  <section class="inspection-pane flex h-full min-h-0 flex-col">
    <header v-if="activeReviewAttachmentPreview"
      class="flex shrink-0 items-center gap-2.5 border-b border-slate-200 px-3 py-2">
      <FileSearch class="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
      <div class="min-w-0 flex-1">
        <div class="truncate text-sm leading-tight" :title="activeReviewAttachmentPreview.attachment.name">
          {{ activeReviewAttachmentPreview.attachment.name }}
        </div>
        <div v-if="describeAttachment()"
          class="truncate font-mono text-[11px] leading-tight tabular-nums text-muted-foreground">
          {{ describeAttachment() }}
        </div>
      </div>
      <span v-if="reviewAttachmentPreviewStatus === 'loading'"
        class="flex shrink-0 items-center gap-1 text-xs text-muted-foreground"
        data-testid="review-attachment-preview-loading">
        <Loader2 class="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        校验中
      </span>
      <button type="button"
        class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
        aria-label="下载附件"
        title="下载"
        @click="downloadAttachment">
        <Download class="h-4 w-4" aria-hidden="true" />
      </button>
      <button v-if="params?.containerApi"
        type="button"
        class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
        aria-label="弹出文档预览"
        title="弹出文档面板"
        data-testid="review-attachment-preview-popout"
        @click="popoutPreview">
        <AppWindow class="h-4 w-4" aria-hidden="true" />
      </button>
      <button v-if="canOpenInNewWindow"
        type="button"
        class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
        aria-label="在新窗口打开附件"
        title="在新窗口打开"
        data-testid="review-attachment-preview-open-new-tab"
        @click="openInNewWindow">
        <ExternalLink class="h-4 w-4" aria-hidden="true" />
      </button>
    </header>

    <div class="min-h-0 flex-1">
      <!-- 加载失败：保留预览面板，提供重试 / 下载 / 新窗口打开降级操作 -->
      <div v-if="activeReviewAttachmentPreview && reviewAttachmentPreviewStatus === 'error'"
        class="flex h-full flex-col items-center justify-center gap-3 overflow-auto p-3 text-center"
        role="alert"
        data-testid="review-attachment-preview-error">
        <div class="space-y-1.5">
          <p class="max-w-sm text-sm text-foreground">
            {{ reviewAttachmentPreviewError || '附件加载失败' }}
          </p>
          <p class="max-w-sm text-xs leading-relaxed text-muted-foreground">
            文件可能已被删除或移动。可以重试一次，或改用下载 / 新窗口打开。
          </p>
        </div>
        <div class="flex flex-wrap items-center justify-center gap-2">
          <button type="button"
            class="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-white transition-colors hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
            data-testid="review-attachment-preview-retry"
            @click="retryReviewAttachmentPreview">
            <RefreshCw class="h-3.5 w-3.5" aria-hidden="true" />
            重试
          </button>
          <button type="button"
            class="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 px-3 text-xs text-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
            data-testid="review-attachment-preview-download"
            @click="downloadAttachment">
            <Download class="h-3.5 w-3.5" aria-hidden="true" />
            下载
          </button>
          <button v-if="canOpenInNewWindow"
            type="button"
            class="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 px-3 text-xs text-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
            data-testid="review-attachment-preview-open-window"
            @click="openInNewWindow">
            <ExternalLink class="h-3.5 w-3.5" aria-hidden="true" />
            新窗口打开
          </button>
        </div>
      </div>
      <div v-else-if="activeReviewAttachmentPreview && reviewAttachmentPreviewStatus === 'loading'"
        class="flex h-full flex-col items-center justify-center gap-2 text-sm text-muted-foreground"
        data-testid="review-attachment-preview-validating">
        <Loader2 class="h-5 w-5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        验证文件格式后再打开预览…
      </div>
      <div v-else-if="activeReviewAttachmentPreview?.kind === 'pdf' && reviewAttachmentPreviewStatus === 'ready'"
        class="flex h-full min-h-0 flex-col">
        <object data-testid="review-attachment-pdf"
          :data="inlinePreviewUrl"
          type="application/pdf"
          :aria-label="activeReviewAttachmentPreview.attachment.name"
          class="min-h-0 flex-1 border-0 bg-white">
          <p class="p-4 text-sm text-slate-700">浏览器无法内嵌此 PDF，请下载后查看。</p>
        </object>
        <p class="shrink-0 border-t border-slate-200 px-3 py-1.5 text-[11px] text-muted-foreground">
          若浏览器无法内嵌此 PDF，请在新窗口打开或下载后查看。
        </p>
      </div>
      <div v-else-if="activeReviewAttachmentPreview?.kind === 'image' && reviewAttachmentPreviewStatus === 'ready'"
        class="flex h-full items-center justify-center overflow-auto bg-slate-100 p-2">
        <img data-testid="review-attachment-image"
          :src="activeReviewAttachmentPreview.url"
          :alt="activeReviewAttachmentPreview.attachment.name"
          class="max-h-full max-w-full object-contain"
          @error="handleImageError" />
      </div>
      <WordDocumentViewer v-else-if="activeReviewAttachmentPreview?.kind === 'word' && reviewAttachmentPreviewStatus === 'ready' && reviewAttachmentWordFile"
        :bytes="reviewAttachmentWordFile.bytes"
        :file-name="reviewAttachmentWordFile.fileName"
        :label="activeReviewAttachmentPreview.attachment.name"
        @error="markReviewAttachmentPreviewFailed" />
      <div v-else
        class="relative flex h-full flex-col items-center justify-center gap-2.5 overflow-auto p-4 text-center">
        <button v-if="params?.containerApi"
          type="button"
          class="absolute right-3 top-3 inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
          aria-label="弹出文档预览"
          title="弹出文档面板"
          data-testid="review-attachment-preview-popout"
          @click="popoutPreview">
          <AppWindow class="h-4 w-4" aria-hidden="true" />
        </button>
        <FileSearch class="h-7 w-7 text-slate-600" aria-hidden="true" />
        <p class="text-sm text-muted-foreground">请从校审附件列表中选择文档</p>
        <p class="max-w-[36ch] text-xs leading-relaxed text-muted-foreground">
          可预览 PDF、Word 和图片。拖动分隔条可调整宽度。
          CAD 图纸与表格需下载后查看。
        </p>
      </div>
    </div>
  </section>
</template>
