<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import { ArrowRight, Send } from 'lucide-vue-next';

import type { WorkflowNode } from '@/types/auth';

import Button from '@/components/ui/Button.vue';
import Dialog from '@/components/ui/Dialog.vue';
import { WORKFLOW_NODE_NAMES } from '@/types/auth';

const props = defineProps<{
  visible: boolean;
  currentNode: WorkflowNode;
  targetNode: WorkflowNode;
  loading?: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void;
  (e: 'confirm', comment?: string): void;
}>();

const comment = ref('');

const currentNodeLabel = computed(() => WORKFLOW_NODE_NAMES[props.currentNode]);
const targetNodeLabel = computed(() => (
  props.currentNode === 'pz' ? '完成' : WORKFLOW_NODE_NAMES[props.targetNode]
));

watch(
  () => props.visible,
  (visible) => {
    if (!visible) {
      comment.value = '';
    }
  }
);

function handleConfirm() {
  emit('confirm', comment.value.trim() || undefined);
  comment.value = '';
}

function handleClose() {
  emit('update:visible', false);
  comment.value = '';
}
</script>

<template>
  <Dialog :open="visible"
    overlay-class="bg-slate-900/30"
    panel-class="inspection-pane flex max-h-[90vh] max-w-[28rem] flex-col rounded-sm border border-slate-300 shadow-sm"
    header-class="shrink-0 items-center border-slate-200 px-3 py-1"
    body-class="min-h-0 space-y-3 overflow-y-auto p-3"
    footer-class="shrink-0 gap-2 border-slate-200 px-3 py-2"
    @update:open="(open) => emit('update:visible', open)">
    <template #title="{ titleId }">
      <h2 :id="titleId" class="text-sm font-semibold">确认提交流转</h2>
    </template>
    <div class="flex flex-wrap items-center gap-2 border-b pb-2 text-xs text-muted-foreground" data-testid="workflow-submit-flow">
      <span>当前环节</span><strong class="text-foreground">{{ currentNodeLabel }}</strong>
      <ArrowRight class="h-4 w-4" aria-hidden="true" />
      <span>下一环节</span><strong class="text-primary">{{ targetNodeLabel }}</strong>
    </div>

    <div class="space-y-2">
      <label for="workflow-submit-comment" class="block text-sm font-semibold text-slate-900">
        流转备注 (选填)
      </label>
      <textarea id="workflow-submit-comment"
        v-model="comment"
        data-testid="workflow-submit-comment"
        class="block min-h-20 w-full resize-y border border-slate-300 px-2 py-1.5 text-sm"
        rows="4"
        placeholder="请输入需要提醒后续审核人员注意事项..." />
      <p class="text-xs text-slate-400">提交后无法撤回。</p>
    </div>

    <template #footer>
      <Button size="sm" class="shadow-none" variant="secondary" :disabled="loading" @click="handleClose">取消</Button>
      <Button size="sm" class="shadow-none" :loading="loading" data-testid="workflow-submit-confirm" @click="handleConfirm">
        <Send class="mr-1 h-3.5 w-3.5" />
        确认提交流转
      </Button>
    </template>
  </Dialog>
</template>
