/**
 * gen-model-v1 的 `PbsSource`（gen-model 计划 `2026-11-25-pbs-tree` Phase 5）：`/api/v1/pbs/*` 的薄适配。
 * - 出参：`children_cnt` → `childrenCount`，`element_cnt` → `elementCount`（旧版后端没有时为 null），refno 归一 `a_b`，
 *   `rebuilding` 缺省 false。
 * - `ancestors` 的 404 `not_found`（构件不在 PBS 树里）折成空路径、`refnos` 的折成空清单；其余 `GenModelV1ApiError` 原样抛出。
 */
import type { PbsSource, PbsTreeNode } from '../ports';
import type { PbsNodeDto } from '@/api/genModelV1PbsApi';

import { fromV1Refno, isGenModelV1ApiError } from '@/api/genModelV1Api';
import {
  genModelV1PbsAncestors,
  genModelV1PbsChildren,
  genModelV1PbsRefnos,
  genModelV1PbsRoots,
} from '@/api/genModelV1PbsApi';

export type PbsApi = {
  roots: typeof genModelV1PbsRoots;
  children: typeof genModelV1PbsChildren;
  ancestors: typeof genModelV1PbsAncestors;
  refnos: typeof genModelV1PbsRefnos;
};

export const defaultPbsApi: PbsApi = {
  roots: genModelV1PbsRoots,
  children: genModelV1PbsChildren,
  ancestors: genModelV1PbsAncestors,
  refnos: genModelV1PbsRefnos,
};

function toTreeNode(dto: PbsNodeDto): PbsTreeNode {
  return {
    id: dto.id,
    name: dto.name,
    noun: dto.noun ?? null,
    refno: dto.refno ? fromV1Refno(dto.refno) : null,
    childrenCount: dto.children_cnt ?? 0,
    elementCount: typeof dto.element_cnt === 'number' ? dto.element_cnt : null,
    kind: dto.kind,
  };
}

export function createGenModelV1PbsSource(api: PbsApi = defaultPbsApi): PbsSource {
  return {
    async roots(options) {
      const response = await api.roots({ signal: options?.signal });
      return { nodes: response.nodes.map(toTreeNode), rebuilding: response.rebuilding === true };
    },
    async children(id, options) {
      const response = await api.children(id, { signal: options?.signal });
      return { nodes: response.nodes.map(toTreeNode), rebuilding: response.rebuilding === true };
    },
    async ancestors(refno, options) {
      try {
        const response = await api.ancestors(refno, { signal: options?.signal });
        return { path: response.path.map(toTreeNode), rebuilding: response.rebuilding === true };
      } catch (error) {
        if (isGenModelV1ApiError(error) && error.isNotFound) return { path: [], rebuilding: false };
        throw error;
      }
    },
    async refnos(id, options) {
      try {
        const response = await api.refnos(id, { signal: options?.signal });
        return { refnos: response.refnos.map((refno) => fromV1Refno(refno)), rebuilding: response.rebuilding === true };
      } catch (error) {
        if (isGenModelV1ApiError(error) && error.isNotFound) return { refnos: [], rebuilding: false };
        throw error;
      }
    },
  };
}
