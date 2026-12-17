import { branUnitRefnosCoveredBy, branUnitRefnosOfTree } from './spatialTree';
import { useConfirmDialogStore } from './useConfirmDialogStore';

import type { SpatialQueryResultSet } from '@/types/spatialQuery';

import { toRefnoKey } from '@/utils/refnoKey';

export const LARGE_BATCH_LOAD_CONFIRM_THRESHOLD = 200;

/** 命中集合不含直管。全树已取齐编号时按树骨架认根，局部操作只认已完整覆盖的单元。 */
export function spatialSceneBatch(
  result: SpatialQueryResultSet | null,
  hits: string[],
  scope: 'all' | 'given',
  covered: string[],
  companionsOf: (refnos: string[], roots: string[]) => string[],
) {
  if (!hits.length) return { refnos: [], roots: [] };
  const tree = result?.tree;
  const full = result?.fullMatches;
  const wholeTree = scope === 'all' && tree && !full?.truncated
    && (tree.leaves_inline || (full && full.total === tree.total_count && hits.length === full.total));
  const roots = !tree ? [] : wholeTree ? branUnitRefnosOfTree(tree) : branUnitRefnosCoveredBy(tree, covered);
  const companions = companionsOf(hits, roots);
  const refnos = companions.length ? [...new Set([...hits, ...companions.map(toRefnoKey).filter(Boolean)])] : hits;
  return { refnos, roots };
}

/** 首批请求返回后，记录缓存才可能知道范围外还有哪些管件。 */
export function confirmAdditionalModels(initial: number, extra: number, signal?: AbortSignal) {
  return useConfirmDialogStore().open({
    title: '补装管线模型',
    message: `本次已请求 ${initial} 个模型。整条管线还需补装 ${extra} 个，合计 ${initial + extra} 个。是否继续？`,
    confirmText: `补装 ${extra} 个`,
    cancelText: '跳过补装',
    signal,
  });
}

/** 等待用户确认时，模型缓存可能补齐了管件。超出已确认数量时重新确认。 */
export async function confirmSpatialLoad(what: string, countTargets: () => number, stale: () => boolean, signal?: AbortSignal) {
  let approved = LARGE_BATCH_LOAD_CONFIRM_THRESHOLD;
  while (!signal?.aborted && !stale()) {
    const count = countTargets();
    if (count <= approved) return true;
    const confirmed = await useConfirmDialogStore().open({
      title: '加载数量较多',
      message: `${what}将加载 ${count} 个模型（超过 ${LARGE_BATCH_LOAD_CONFIRM_THRESHOLD} 个），可能需要几分钟。是否继续？`,
      confirmText: `加载 ${count} 个`,
      signal,
      skipWhen: stale,
    });
    if (!confirmed) return false;
    approved = count;
  }
  return false;
}
