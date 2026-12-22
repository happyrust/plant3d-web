import type { ModelVersion, ModelVersionAttributes, ModelVersionGeometry, ModelVersionSource } from '@/model-source/ports';

import { ModelVersionRouteUnavailableError } from '@/model-source/modelVersionErrors';

/** 几何可以跨会话复用，属性不能。仅在没有按会话读取的路由时才用对应版本的快照。 */
export async function readHistoryAttributes(
  source: ModelVersionSource,
  request: { dbnum: number; sesno: number; refno: string; manifestRevision?: string },
  signal?: AbortSignal,
  fallback?: { version: ModelVersion; geometry?: ModelVersionGeometry },
): Promise<ModelVersionAttributes> {
  const { refno, sesno } = request;
  if (source.attributesAtSesno) {
    try {
      const attributes = await source.attributesAtSesno(request, { signal });
      if (attributes.sesno !== sesno) throw new Error('返回的属性会话与所选版本不符');
      return attributes;
    } catch (error) {
      if (!(error instanceof ModelVersionRouteUnavailableError) || signal?.aborted) throw error;
    }
  }
  if (!fallback) throw new Error('当前数据源不支持直接读取该会话的属性，请先在三维中对比');
  const { version, geometry } = fallback;
  if (version.impactKind === 'tombstone') return { sesno, exists: false, noun: null, attributes: [] };
  const snapshot = geometry ?? await source.loadVersion(version, { signal });
  try {
    const attributes = await source.attributesAt(snapshot, refno, { signal });
    if (attributes.exists && attributes.sesno !== sesno) throw new Error('快照属性与所选版本不符');
    return attributes.exists ? attributes : { ...attributes, sesno };
  } finally {
    if (!geometry) await snapshot.release();
  }
}
