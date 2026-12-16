<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import { ArrowRight } from 'lucide-vue-next';

import type { WorkflowNode } from '@/types/auth';

import Button from '@/components/ui/Button.vue';
import Dialog from '@/components/ui/Dialog.vue';
import { WORKFLOW_NODE_NAMES } from '@/types/auth';

const props = defineProps<{
  visible: boolean;
  currentNode: WorkflowNode;
  loading?: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void;
  (e: 'confirm', targetNode: WorkflowNode, reason: string): void;
}>();

const targetNode = ref<WorkflowNode>('sj');
const reason = ref('');

// 只显示当前环节之前的节点
const availableTargetNodes = computed<{ value: WorkflowNode; label: string }[]>(() => {
  const order: WorkflowNode[] = ['sj', 'jd', 'sh', 'pz'];
  const currentIdx = order.indexOf(props.currentNode);
  return order
    .slice(0, currentIdx)
    .map((n) => ({ value: n, label: WORKFLOW_NODE_NAMES[n] }));
});

const canConfirm = computed(() => {
  return reason.value.trim().length > 0 && availableTargetNodes.value.some((n) => n.value === targetNode.value);
});

const targetNodeLabel = computed(() => WORKFLOW_NODE_NAMES[targetNode.value]);

watch(
  () => props.visible,
  (visible) => {
    if (!visible) {
      reason.value = '';
      targetNode.value = 'sj';
    }
  }
);

function handleConfirm() {
  if (!canConfirm.value) return;
  emit('confirm', targetNode.value, reason.value.trim());
  reason.value = '';
  targetNode.value = 'sj';
}

function handleClose() {
  emit('update:visible', false);
  reason.value = '';
  targetNode.value = 'sj';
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
      <h2 :id="titleId" class="text-sm font-semibold">确认驳回流转</h2>
    </template>
    <div class="flex flex-wrap items-center gap-2 border-b pb-2 text-xs text-muted-foreground" data-testid="workflow-return-flow">
      <span>当前环节</span><strong class="text-foreground">{{ WORKFLOW_NODE_NAMES[currentNode] }}</strong>
      <ArrowRight class="h-4 w-4" aria-hidden="true" />
      <span>目标环节</span><strong class="text-foreground">{{ targetNodeLabel }}</strong>
    </div>

    <fieldset v-if="availableTargetNodes.length > 1" class="flex flex-wrap gap-1">
      <legend class="mb-1.5 text-sm font-medium">退回至</legend>
      <button v-for="node in availableTargetNodes"
        :key="node.value"
        type="button"
        :aria-pressed="targetNode === node.value"
        class="min-h-8 flex-1 border px-2 text-sm"
        :class="targetNode === node.value ? 'border-primary bg-brand-subtle font-medium text-primary' : 'hover:bg-muted'"
        @click="targetNode = node.value">
        {{ node.label }}
      </button>
    </fieldset>

    <div class="space-y-2">
      <label for="workflow-return-reason" class="block text-sm font-medium text-slate-700">
        流转驳回原因（必填）
      </label>
      <textarea id="workflow-return-reason"
        v-model="reason"
        required
        data-testid="workflow-return-reason"
        class="block min-h-20 w-full resize-y border border-slate-300 px-2 py-1.5 text-sm"
        rows="4"
        placeholder="请输入流转驳回原因（必填）" />
      <p v-if="reason.trim().length === 0" class="text-xs text-muted-foreground">流转驳回原因为必填项</p>
    </div>

    <template #footer>
      <Button size="sm" class="shadow-none" variant="secondary" :disabled="loading" @click="handleClose">取消</Button>
      <Button size="sm" class="shadow-none" variant="danger"
        :disabled="!canConfirm"
        :loading="loading"
        data-testid="workflow-return-confirm"
        @click="handleConfirm">
        确认驳回流转
      </Button>
    </template>
  </Dialog>
</template>
