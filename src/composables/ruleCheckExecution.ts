import type { GenModelV1RequestOptions } from '@/api/genModelV1Api';

import {
  normalizeAttrResponse, normalizeBranResponse, normalizeBranRunAllResponse, normalizeRoomResponse,
  normalizeSpatialResponse, runAttrRuleCheck, runBranRuleCheck, runBranRuleCheckAll, runRoomRuleCheck,
  runSpatialRuleCheck, type RuleCheckEngine, type UnifiedRuleCheckBatchResult,
} from '@/api/ruleCheckApi';
import {
  cancelRuleCheckRun, getRuleCheckFindings, getRuleCheckRun, normalizeQuickBatch, tryQuickRuleRun,
  type CheckRunRecord, type QuickRunResponse, type RuleCheckRequest,
} from '@/api/ruleCheckRuns';

export interface EngineRunPlan {
  engine: RuleCheckEngine;
  label: string;
  params: RuleCheckRequest;
}

export function combineEngineRequests(plans: EngineRunPlan[]): RuleCheckRequest {
  const rules = plans.flatMap((p) => p.params.rules ?? []);
  const bran = plans.find((p) => p.engine === 'bran')?.params;
  return {
    engines: plans.map((p) => p.engine),
    rules: rules.length ? rules : undefined,
    scope: plans.find((p) => p.params.scope)?.params.scope,
    attr_refnos: plans.find((p) => p.engine === 'attrs')?.params.attr_refnos,
    bran_refno: bran?.bran_refno,
    precise: plans.some((p) => p.params.precise), respect_scope: bran?.respect_scope ?? false,
  };
}

async function legacyRun({ engine, params }: EngineRunPlan, options: GenModelV1RequestOptions) {
  const { rules, scope, precise, bran_refno: bran, attr_refnos: attrs, respect_scope: respectScope } = params;
  switch (engine) {
    case 'spatial': {
      const settings = scope ? { scope, precise } : { precise };
      return normalizeSpatialResponse(await runSpatialRuleCheck(rules, options, settings), settings);
    }
    case 'bran': {
      if (bran) {
        return normalizeBranResponse(await (respectScope
          ? runBranRuleCheck(bran, rules, options, { respectScope: true })
          : runBranRuleCheck(bran, rules, options)));
      }
      return normalizeBranRunAllResponse(await (respectScope || scope
        ? runBranRuleCheckAll(rules, options, { ...(respectScope ? { respectScope } : {}), ...(scope ? { scope } : {}) })
        : runBranRuleCheckAll(rules, options)));
    }
    case 'attrs': return normalizeAttrResponse(await runAttrRuleCheck(rules, attrs, options));
    case 'rooms': return normalizeRoomResponse(await runRoomRuleCheck(rules, options));
  }
}

export async function runQuickEngine(
  plan: EngineRunPlan,
  options: GenModelV1RequestOptions,
  shared?: Promise<QuickRunResponse | null>,
): Promise<UnifiedRuleCheckBatchResult> {
  const response = await (shared ?? tryQuickRuleRun(plan.params, options));
  if (response) return normalizeQuickBatch(response, plan.params);
  options.signal?.throwIfAborted();
  const batch = await legacyRun(plan, options);
  batch.legacy = true;
  return batch;
}

export function activeRun(run: CheckRunRecord) {
  return run.status === 'queued' || run.status === 'running';
}

export function checkRunIdentity(run: CheckRunRecord, id: string, options: GenModelV1RequestOptions) {
  const identity = options.identity;
  if (run.run_id !== id || !id || (identity?.project && identity.project !== run.project)
    || (identity?.mdb && identity.mdb !== run.mdb) || (identity?.namespace && identity.namespace !== run.namespace)) {
    throw new Error('校验批次或模型身份不匹配，请重新选择');
  }
}

export async function readStoredPage(
  run: CheckRunRecord,
  offset: number,
  options: GenModelV1RequestOptions,
  kind?: 'pending_review',
) {
  const id = run.run_id;
  options.signal?.throwIfAborted();
  const page = await getRuleCheckFindings(id, offset, options, kind);
  const expected = (kind ? 0 : run.summary.total_findings) + (run.summary.pending_count ?? 0);
  if (page.run_id !== id || page.offset !== offset || !Number.isSafeInteger(page.total)
    || (run.summary.details_complete && page.total !== expected)
    || page.total < offset + page.items.length || (!page.items.length && offset < page.total)) {
    throw new Error('批次明细分页不完整，请从历史记录重新加载');
  }
  const seq = new Set<number>();
  for (const row of page.items) {
    if (row.run_id !== id || !Number.isSafeInteger(row.seq) || seq.has(row.seq) || (kind && row.kind !== kind)) {
      throw new Error('明细批次不匹配或序号重复');
    }
    if (!kind && run.summary.details_complete && row.seq !== offset + seq.size) throw new Error('明细序号不连续');
    seq.add(row.seq);
  }
  return page;
}

export async function requestCancellation(run: CheckRunRecord, options: GenModelV1RequestOptions) {
  try {
    return await cancelRuleCheckRun(run.run_id, options);
  } catch (error) {
    if ((error as { status?: number }).status !== 409) throw error;
    return getRuleCheckRun(run.run_id, options);
  }
}

export function waitForNextPoll(signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, 1000);
    signal.addEventListener('abort', finish, { once: true });
    if (signal.aborted) finish();
  });
}
