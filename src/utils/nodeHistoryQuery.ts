import type { ModelAttributeHistory, ModelElementVersionTimeline, ModelNodeVersionTimeline, ModelSource, ModelVersion } from '@/model-source/ports';

import { ModelVersionRouteUnavailableError } from '@/model-source/modelVersionErrors';
import { modelOperationError } from '@/utils/modelOperationError';

export type NodeHistoryResult = {
  timeline: ModelElementVersionTimeline;
  history: ModelAttributeHistory | null;
  hasMembers: boolean | null;
  historyError: string | null;
  timelineError: string | null;
};

function reason(error: unknown): string {
  return modelOperationError(error, '请稍后重试');
}

export async function queryAttributeHistory(source: ModelSource, dbnum: number, refno: string): Promise<ModelAttributeHistory> {
  if (!source.versions.attributeHistory) throw new ModelVersionRouteUnavailableError('element/attribute-history');
  return source.versions.attributeHistory(dbnum, refno);
}

export function historyErrorText(error: unknown): string {
  return error instanceof ModelVersionRouteUnavailableError
    ? '属性历史暂不可用，仅显示模型版本'
    : '无法读取属性历史。' + reason(error);
}

/** 先交付可用的节点时间线。模型版本表单独加载，失败和重试都不影响已选会话。 */
export async function queryNodeHistory(source: ModelSource, dbnum: number, refno: string): Promise<NodeHistoryResult> {
  const versions = source.versions;
  const [element, historyResult, members] = await Promise.allSettled([
    versions.listElementVersions(dbnum, refno),
    queryAttributeHistory(source, dbnum, refno),
    source.tree?.children?.(refno, 1),
  ]);
  const history = historyResult.status === 'fulfilled' ? historyResult.value ?? null : null;
  const historyError = historyResult.status === 'fulfilled' ? null : historyErrorText(historyResult.reason);
  if (element.status === 'rejected' && !history) throw element.reason;
  const timeline: ModelElementVersionTimeline = element.status === 'fulfilled' ? element.value : {
    dbnum, refno, noun: history!.noun, unitRefno: history!.unitRefno, unitNoun: history!.unitNoun,
    unitColumnOnly: false, versions: [],
  };
  return {
    timeline, history, historyError,
    hasMembers: members.status === 'fulfilled' && members.value ? members.value.children.length > 0 : null,
    timelineError: element.status === 'rejected' ? '节点版本表读取失败，暂时只列出属性历史。' + reason(element.reason) : null,
  };
}

export async function queryModelVersions(source: ModelSource, timeline: ModelElementVersionTimeline): Promise<{
  versions: ModelVersion[];
  nodeVersions: ModelNodeVersionTimeline | null;
}> {
  const { dbnum, refno, unitRefno } = timeline;
  if (unitRefno) return { versions: await source.versions.listVersions(dbnum, unitRefno), nodeVersions: null };
  return { versions: [], nodeVersions: await source.versions.listNodeVersions(dbnum, refno, 'subtree', { includeAttributes: true }) };
}

export function modelErrorText(error: unknown, hasUnit: boolean): string {
  if (!hasUnit && error instanceof ModelVersionRouteUnavailableError) return '子节点版本暂不可用，可输入 A、B 版本号';
  return (hasUnit ? '所属单元的模型版本表读取失败。' : '无法读取子树时间线。') + reason(error);
}
