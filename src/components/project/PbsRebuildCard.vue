<script setup lang="ts">
/**
 * 部署面板「PBS 树」分区的卡片（gen-model 计划 `2026-11-25-pbs-tree` Phase 7）：看当前状态与上次回执、触发全量重建、看阶段条。
 * 二次确认 3 s 与「一键完全重新部署」同一做法；状态在 `usePbsRebuild`。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';

import { CheckCircle2, Loader2, XCircle } from 'lucide-vue-next';

import type { PbsRebuildStage } from '@/api/genModelV1Api';

import { PBS_STAGE_LABELS, PBS_STAGE_ORDER, usePbsRebuild } from '@/composables/usePbsRebuild';

const emit = defineEmits<{ confirming: [value: boolean] }>();

const CONFIRM_SECONDS = 3;

const card = usePbsRebuild();
const receipt = computed(() => card.receipt.value);
const phase = computed(() => card.phase.value);

const confirming = ref(false);
const countdown = ref(CONFIRM_SECONDS);
let countdownTimer: ReturnType<typeof setInterval> | null = null;

function stopCountdown(): void {
  if (countdownTimer) clearInterval(countdownTimer);
  countdownTimer = null;
}

function beginConfirm(): void {
  card.acknowledge();
  confirming.value = true;
  countdown.value = CONFIRM_SECONDS;
  stopCountdown();
  countdownTimer = setInterval(() => {
    countdown.value = Math.max(0, countdown.value - 1);
    if (countdown.value === 0) stopCountdown();
  }, 1000);
}

function cancelConfirm(): void {
  stopCountdown();
  confirming.value = false;
}

async function confirmStart(): Promise<void> {
  if (countdown.value > 0 || card.submitting.value) return;
  await card.start();
  cancelConfirm();
}

watch(confirming, (value) => emit('confirming', value));

void card.probe();

onBeforeUnmount(() => {
  stopCountdown();
  if (confirming.value) emit('confirming', false);
});

const canStart = computed(() => (phase.value === 'idle' || phase.value === 'finished') && !card.submitting.value);

const statusBadge = computed(() => {
  switch (card.health.value?.status) {
    case 'running':
      return { text: '重建中', cls: 'bg-blue-50 text-blue-700' };
    case 'done':
      return { text: '上次完成', cls: 'bg-emerald-50 text-emerald-700' };
    case 'failed':
      return { text: '上次失败', cls: 'bg-red-50 text-red-700' };
    case 'idle':
      return { text: '从未生成', cls: 'bg-zinc-100 text-zinc-600' };
    default:
      return null;
  }
});

type StageStep = (typeof PBS_STAGE_ORDER)[number];

function stageState(stage: StageStep): 'done' | 'current' | 'failed' | 'pending' {
  const r = receipt.value;
  if (!r) return 'pending';
  if (r.status === 'done') return 'done';
  const at = PBS_STAGE_ORDER.indexOf(stage);
  const current = PBS_STAGE_ORDER.indexOf(r.stage as StageStep);
  if (r.status === 'failed' && stage === (r.failed_stage ?? r.stage)) return 'failed';
  if (current < 0 || at < current) return 'done';
  if (at === current) return r.status === 'running' ? 'current' : 'failed';
  return 'pending';
}

function stageRows(stage: PbsRebuildStage): string {
  const record = receipt.value?.stage_counts.find((item) => item.stage === stage);
  if (!record) return '';
  const rows = stage === 'major-code' ? record.added.major : record.added.pbs;
  return rows === null ? '—' : `+${rows}`;
}

const STAGE_CLASS: Record<ReturnType<typeof stageState>, string> = {
  done: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  current: 'border-blue-300 bg-blue-50 text-blue-700',
  failed: 'border-red-200 bg-red-50 text-red-700',
  pending: 'border-zinc-200 bg-white text-zinc-400',
};

function timeOf(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

const triggerText = computed(() => {
  const trigger = receipt.value?.trigger;
  if (trigger === 'api') return '部署面板触发';
  if (trigger === 'startup') return '启动开关触发';
  return trigger ?? '';
});
</script>

<template>
  <div class="flex flex-col gap-3" data-testid="pbs-rebuild-card">
    <div class="flex items-start justify-between gap-2">
      <div class="min-w-0">
        <div class="text-xs font-medium text-zinc-900">PBS 树</div>
        <div class="mt-0.5 text-zinc-500">全量重建：清空 pbs / pbs_owner / pdms_major 后，按六段从头生成</div>
      </div>
      <span v-if="statusBadge" class="shrink-0 rounded px-1.5 py-0.5 text-[11px]" :class="statusBadge.cls" data-testid="pbs-rebuild-status">
        {{ statusBadge.text }}
      </span>
    </div>

    <div v-if="phase === 'probing'" class="flex items-center justify-center gap-1.5 py-6 text-zinc-400">
      <Loader2 class="h-4 w-4 animate-spin" />
      正在读取 PBS 状态…
    </div>
    <div v-else-if="phase === 'unsupported'" class="rounded-md border border-amber-200 bg-amber-50 p-3 text-amber-800" data-testid="pbs-rebuild-unsupported">
      当前后端没有 PBS 树重建（/health 里没有 pbs 段），升级 gen-model 后再用。
    </div>
    <div v-else-if="phase === 'probe-error'" class="rounded-md border border-red-200 bg-red-50 p-3 text-red-800">
      <div class="font-medium">读不到 PBS 状态</div>
      <p class="mt-1">{{ card.probeError.value }}</p>
      <button type="button" class="mt-2 rounded border border-red-200 bg-white px-2 py-1 hover:bg-red-100" @click="card.probe">重试</button>
    </div>

    <template v-else>
      <ol class="grid grid-cols-6 gap-1" data-testid="pbs-rebuild-stages">
        <li v-for="stage in PBS_STAGE_ORDER"
          :key="stage"
          class="rounded border px-1 py-1 text-center"
          :class="STAGE_CLASS[stageState(stage)]"
          :data-testid="`pbs-rebuild-stage-${stage}`">
          <div class="flex items-center justify-center gap-0.5">
            <Loader2 v-if="stageState(stage) === 'current'" class="h-3 w-3 animate-spin" />
            <CheckCircle2 v-else-if="stageState(stage) === 'done'" class="h-3 w-3" />
            <XCircle v-else-if="stageState(stage) === 'failed'" class="h-3 w-3" />
            {{ PBS_STAGE_LABELS[stage] }}
          </div>
          <div class="text-[10px] opacity-80">{{ stageRows(stage) }}</div>
        </li>
      </ol>

      <div v-if="receipt" class="leading-relaxed text-zinc-500" data-testid="pbs-rebuild-receipt">
        {{ triggerText }} · 开始 {{ timeOf(receipt.started_at) }}
        <template v-if="receipt.finished_at"> · 结束 {{ timeOf(receipt.finished_at) }}</template>
        <template v-if="receipt.counts">
          · 节点 {{ receipt.counts.pbs ?? '—' }} / 边 {{ receipt.counts.edges ?? '—' }} / 专业码 {{ receipt.counts.major ?? '—' }}
        </template>
      </div>
      <div v-else class="text-zinc-500">还没有重建记录。</div>

      <div v-if="receipt?.status === 'failed'" class="rounded-md border border-red-200 bg-red-50 p-2 text-red-800" data-testid="pbs-rebuild-failed">
        停在「{{ PBS_STAGE_LABELS[receipt.failed_stage ?? receipt.stage] }}」：{{ receipt.error }}
      </div>
      <ul v-if="receipt && receipt.warnings.length > 0" class="list-disc space-y-0.5 pl-4 text-amber-700" data-testid="pbs-rebuild-warnings">
        <li v-for="(warning, index) in receipt.warnings" :key="index">{{ warning }}</li>
      </ul>

      <div v-if="confirming" class="rounded-md border border-red-200 bg-red-50 p-3 text-red-800" data-testid="pbs-rebuild-confirm">
        会先清空 pbs / pbs_owner / pdms_major 三张表再从头生成；重建期间模型树「PBS」页签为空。中途失败不会回滚，修好原因后再触发一次。
      </div>
      <p v-if="card.submitError.value" class="text-red-600" data-testid="pbs-rebuild-submit-error">{{ card.submitError.value }}</p>

      <div class="flex justify-end gap-2">
        <template v-if="confirming">
          <button type="button" class="rounded-md border border-zinc-200 px-3 py-1.5 text-xs text-zinc-600 hover:bg-zinc-50" @click="cancelConfirm">取消</button>
          <button type="button"
            class="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
            :disabled="countdown > 0 || card.submitting.value"
            data-testid="pbs-rebuild-submit"
            @click="confirmStart">
            <Loader2 v-if="card.submitting.value" class="h-3.5 w-3.5 animate-spin" />
            {{ countdown > 0 ? `确认重建（${countdown}s）` : '确认重建' }}
          </button>
        </template>
        <button v-else
          type="button"
          class="rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
          :disabled="!canStart"
          data-testid="pbs-rebuild-start"
          @click="beginConfirm">
          {{ phase === 'running' ? '重建中…' : '开始重建 PBS 树' }}
        </button>
      </div>
    </template>
  </div>
</template>
