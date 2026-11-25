import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HealthResponse, PbsHealth, PbsRebuildReceipt, PbsRebuildStage } from '@/api/genModelV1Api';

import { GenModelV1ApiError } from '@/api/genModelV1Api';
import { usePbsRebuild, type PbsRebuildApi } from '@/composables/usePbsRebuild';

const invalidatePbsTree = vi.hoisted(() => vi.fn());
vi.mock('@/composables/usePbsTree', () => ({ invalidatePbsTree }));

function receipt(status: 'running' | 'done' | 'failed', stage: PbsRebuildStage): PbsRebuildReceipt {
  return {
    status,
    trigger: 'api',
    stage,
    started_at: '2026-11-25T20:00:00+08:00',
    finished_at: status === 'running' ? null : '2026-11-25T20:03:00+08:00',
    cleared: { pbs: 0, edges: 0, major: 0 },
    counts: { pbs: 120, edges: 119, major: 30 },
    stage_counts: [],
    warnings: [],
    failed_stage: status === 'failed' ? stage : null,
    error: status === 'failed' ? '缺 resource/ssc_level.xlsx' : null,
  };
}

const idle: PbsHealth = { status: 'idle', reinit: null };
const running: PbsHealth = { status: 'running', reinit: receipt('running', 'room-node') };
const done: PbsHealth = { status: 'done', reinit: receipt('done', 'done') };

function healthOf(pbs?: PbsHealth): HealthResponse {
  return pbs ? { status: 'ok', pbs } : { status: 'ok' };
}

function apiReturning(...sequence: (PbsHealth | undefined)[]) {
  const health = vi.fn<PbsRebuildApi['health']>();
  for (const pbs of sequence) health.mockResolvedValueOnce(healthOf(pbs));
  health.mockResolvedValue(healthOf(sequence[sequence.length - 1]));
  const rebuild = vi.fn<PbsRebuildApi['rebuild']>(async () => ({ status: 'accepted', phase: 'clear' }));
  return { health, rebuild };
}

beforeEach(() => {
  vi.useFakeTimers();
  invalidatePbsTree.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('usePbsRebuild', () => {
  it('打开时读一次：没在跑就停在 idle，不轮询', async () => {
    const api = apiReturning(idle);
    const card = usePbsRebuild({ api, pollMs: 2_000 });
    await card.probe();
    expect(card.phase.value).toBe('idle');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.health).toHaveBeenCalledTimes(1);
    card.dispose();
  });

  it('旧后端的 /health 没有 pbs 段：unsupported', async () => {
    const card = usePbsRebuild({ api: apiReturning(undefined) });
    await card.probe();
    expect(card.phase.value).toBe('unsupported');
    card.dispose();
  });

  it('触发后 2 s 一拍，跑完就停；开始与结束各让 PBS 页签重取一次', async () => {
    const api = apiReturning(idle, running, running, done);
    const card = usePbsRebuild({ api, pollMs: 2_000 });
    await card.probe();
    await card.start();
    expect(api.rebuild).toHaveBeenCalledTimes(1);
    expect(card.phase.value).toBe('running');
    expect(card.receipt.value?.stage).toBe('room-node');
    expect(invalidatePbsTree).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(card.phase.value).toBe('running');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(card.phase.value).toBe('finished');
    expect(card.receipt.value?.status).toBe('done');
    expect(invalidatePbsTree).toHaveBeenCalledTimes(2);

    const calls = api.health.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.health).toHaveBeenCalledTimes(calls);
    card.acknowledge();
    expect(card.phase.value).toBe('idle');
    card.dispose();
  });

  it('409 updating：已有一趟在跑，直接看它的进度', async () => {
    const api = apiReturning(idle, running);
    api.rebuild.mockRejectedValueOnce(
      new GenModelV1ApiError({ code: 'updating', status: 409, message: 'x', path: '/api/v1/pbs/rebuild' }),
    );
    const card = usePbsRebuild({ api });
    await card.probe();
    await card.start();
    expect(card.phase.value).toBe('running');
    expect(card.submitError.value).toBe('已有一趟 PBS 重建在跑');
    card.dispose();
  });

  it('503 resource_missing：留在 idle，给出服务端的原因，不轮询', async () => {
    const api = apiReturning(idle);
    api.rebuild.mockRejectedValueOnce(
      new GenModelV1ApiError({
        code: 'resource_missing',
        status: 503,
        message: '缺 resource/ssc_level.xlsx',
        path: '/api/v1/pbs/rebuild',
      }),
    );
    const card = usePbsRebuild({ api });
    await card.probe();
    await card.start();
    expect(card.phase.value).toBe('idle');
    expect(card.submitError.value).toBe('缺 resource/ssc_level.xlsx');
    expect(invalidatePbsTree).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.health).toHaveBeenCalledTimes(1);
    card.dispose();
  });

  it('卸载即停表', async () => {
    const api = apiReturning(running);
    const card = usePbsRebuild({ api, pollMs: 2_000 });
    await card.probe();
    expect(card.phase.value).toBe('running');
    card.dispose();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.health).toHaveBeenCalledTimes(1);
  });
});
