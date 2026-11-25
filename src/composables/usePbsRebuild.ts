/**
 * 部署面板「PBS 树」卡片的状态（gen-model 计划 `2026-11-25-pbs-tree` Phase 7）。
 *
 * - 打开时取一次 `/health`，看 PBS 此刻的状态与上一次回执；没有 `pbs` 段 = 旧后端，不支持。
 * - 在跑时 2 s 一拍轮询（与「一键完全重新部署」同节拍），跑完就停；全局 `/health` 仍是 60 s 一拍，不动它。
 *   卡片只在部署面板的「PBS 树」分区里挂着，卸载即停。
 * - 触发：202 进「在跑」；409 `updating` 也进「在跑」（已有一趟在跑，直接看它的进度）；其余拒绝原样给出原因。
 * - 开始重建、看到重建结束都调 `invalidatePbsTree()`：模型树「PBS」页签整棵重取。
 */
import { computed, getCurrentInstance, onBeforeUnmount, ref } from 'vue';

import type { PbsHealth, PbsRebuildStage } from '@/api/genModelV1Api';

import { genModelV1Health, isGenModelV1ApiError } from '@/api/genModelV1Api';
import { genModelV1PbsRebuild, pbsRebuildErrorText } from '@/api/genModelV1PbsApi';
import { invalidatePbsTree } from '@/composables/usePbsTree';

/** 在跑时多久读一次 `/health`。 */
export const PBS_PROGRESS_POLL_MS = 2_000;

/** 阶段条上的六段，按顺序。 */
export const PBS_STAGE_ORDER: Exclude<PbsRebuildStage, 'done'>[] = [
  'clear',
  'major-code',
  'fixed-node',
  'room-node',
  'room-major-node',
  'element-node',
];

export const PBS_STAGE_LABELS: Record<PbsRebuildStage, string> = {
  clear: '清理',
  'major-code': '专业码',
  'fixed-node': '固定节点',
  'room-node': '房间',
  'room-major-node': '专业',
  'element-node': '构件',
  done: '完成',
};

/**
 * - `probing`：第一次读 `/health`
 * - `unsupported`：后端没有 `pbs` 段（旧版本）
 * - `probe-error`：读不到 `/health`
 * - `idle`：没在跑，可以触发
 * - `running`：在跑，轮询中
 * - `finished`：这一次打开期间看着跑完的（成功或失败看回执）
 */
export type PbsRebuildPhase = 'probing' | 'unsupported' | 'probe-error' | 'idle' | 'running' | 'finished';

export type PbsRebuildApi = {
  health: typeof genModelV1Health;
  rebuild: typeof genModelV1PbsRebuild;
};

export type PbsRebuildOptions = {
  api?: PbsRebuildApi;
  pollMs?: number;
};

export function usePbsRebuild(options: PbsRebuildOptions = {}) {
  const api = options.api ?? { health: genModelV1Health, rebuild: genModelV1PbsRebuild };
  const pollMs = options.pollMs ?? PBS_PROGRESS_POLL_MS;

  const health = ref<PbsHealth | null>(null);
  const phase = ref<PbsRebuildPhase>('probing');
  const probeError = ref<string | null>(null);
  const submitError = ref<string | null>(null);
  const submitting = ref(false);
  const receipt = computed(() => health.value?.reinit ?? null);

  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  /** 这一次打开以来见过「在跑」：之后再见到不在跑，就是跑完了 */
  let sawRunning = false;

  function stopPolling(): void {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  function schedule(): void {
    stopPolling();
    if (disposed) return;
    timer = setTimeout(() => {
      timer = null;
      void probe();
    }, pollMs);
  }

  function apply(pbs: PbsHealth): void {
    health.value = pbs;
    probeError.value = null;
    if (pbs.status === 'running') {
      sawRunning = true;
      phase.value = 'running';
      schedule();
      return;
    }
    stopPolling();
    if (sawRunning) {
      sawRunning = false;
      phase.value = 'finished';
      invalidatePbsTree();
      return;
    }
    if (phase.value !== 'finished') phase.value = 'idle';
  }

  async function probe(): Promise<void> {
    try {
      const response = await api.health();
      if (disposed) return;
      if (!response.pbs) {
        stopPolling();
        health.value = null;
        phase.value = 'unsupported';
        return;
      }
      apply(response.pbs);
    } catch (error) {
      if (disposed) return;
      probeError.value = pbsRebuildErrorText(error);
      // 在跑时读失败一次不算数：继续等下一拍
      if (phase.value === 'running') schedule();
      else phase.value = 'probe-error';
    }
  }

  /** 用户已经确认过：触发重建。 */
  async function start(): Promise<void> {
    if (submitting.value) return;
    submitting.value = true;
    submitError.value = null;
    try {
      await api.rebuild();
      sawRunning = true;
      phase.value = 'running';
      invalidatePbsTree();
      await probe();
    } catch (error) {
      submitError.value = pbsRebuildErrorText(error);
      if (isGenModelV1ApiError(error) && error.code === 'updating') {
        sawRunning = true;
        phase.value = 'running';
        await probe();
      }
    } finally {
      submitting.value = false;
    }
  }

  /** 看完这一次的结果，回到可以再触发的状态。 */
  function acknowledge(): void {
    submitError.value = null;
    if (phase.value === 'finished') phase.value = 'idle';
  }

  function dispose(): void {
    disposed = true;
    stopPolling();
  }

  if (getCurrentInstance()) onBeforeUnmount(dispose);

  return {
    health,
    receipt,
    phase,
    probeError,
    submitError,
    submitting,
    probe,
    start,
    acknowledge,
    dispose,
  };
}
