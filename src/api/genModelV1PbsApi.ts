/**
 * gen-model v1 的 PBS 树接口（gen-model `web_service/pbs.rs`，计划 `gen-model/.planning/2026-11-25-pbs-tree`）：
 *
 * - `POST /api/v1/pbs/rebuild`：全量重建（先清后建），202 立即返回，进度在 `/health.pbs`。
 *   409 `updating` = 已有一趟在跑；409 `unsupported` = 后端是 Mem 档；503 `not_ready` / `resource_missing`。
 * - `GET /api/v1/pbs/roots` / `children?parent=pbs:<id>` / `ancestors?refno=<a/b>`：逐层读树。
 *   重建进行中三条都回空并带 `rebuilding: true`，别当成空树。
 * - `GET /api/v1/pbs/refnos?node=pbs:<id>`：节点子树里全部构件的 refno（含它自己），显隐 / 隔离 / 加载整枝用。
 *
 * 单独成文件、只 import `genModelV1Api.ts` 的基座：与 `genModelV1RoomApi.ts` 同一约定。
 */
import {
  genModelV1Fetch,
  isGenModelV1ApiError,
  toV1Refno,
  type GenModelV1RequestOptions,
} from '@/api/genModelV1Api';

/** 服务端算好的节点类别：`room` = 房间（FRMW），`element` = 构件，`fixed` = 骨架与专业节点。 */
export type PbsNodeKind = 'fixed' | 'room' | 'element';

/** `/api/v1/pbs/*` 的单个节点。`refno` 是 `a_b`；骨架与专业节点没有。 */
export type PbsNodeDto = {
  /** `pbs:<id>`，`children` 的 `parent` 参数 */
  id: string;
  name: string;
  noun: string | null;
  refno: string | null;
  /** 服务端读时现算的子节点数 */
  children_cnt: number;
  /** 子树里的构件节点数（含子构件）；旧版后端没有这一格 */
  element_cnt?: number;
  kind: PbsNodeKind;
};

export type PbsNodesResponse = {
  nodes: PbsNodeDto[];
  /** 重建进行中：`nodes` 为空，不是树空 */
  rebuilding?: boolean;
};

export type PbsPathResponse = {
  /** 根在前，最后一个是构件自己 */
  path: PbsNodeDto[];
  rebuilding?: boolean;
};

export type PbsRefnosResponse = {
  node: string;
  /** `a_b`，按 refno 排 */
  refnos: string[];
  count?: number;
  rebuilding?: boolean;
};

/** `POST /api/v1/pbs/rebuild` 的 202 回执。 */
export type PbsRebuildAccepted = {
  status: 'accepted';
  phase: string;
  progress_in?: string;
};

export function genModelV1PbsRoots(options?: GenModelV1RequestOptions): Promise<PbsNodesResponse> {
  return genModelV1Fetch<PbsNodesResponse>('/api/v1/pbs/roots', { ...options });
}

export function genModelV1PbsChildren(
  parent: string,
  options?: GenModelV1RequestOptions,
): Promise<PbsNodesResponse> {
  return genModelV1Fetch<PbsNodesResponse>('/api/v1/pbs/children', { ...options, query: { parent } });
}

/** 构件 → 根的祖先链（根在前）。构件不在 PBS 树里时服务端回 404 `not_found`。 */
export function genModelV1PbsAncestors(
  refno: string,
  options?: GenModelV1RequestOptions,
): Promise<PbsPathResponse> {
  return genModelV1Fetch<PbsPathResponse>('/api/v1/pbs/ancestors', {
    ...options,
    query: { refno: toV1Refno(refno) },
  });
}

/** 节点子树里全部构件的 refno。节点不在 PBS 树里时服务端回 404 `not_found`。 */
export function genModelV1PbsRefnos(
  node: string,
  options?: GenModelV1RequestOptions,
): Promise<PbsRefnosResponse> {
  return genModelV1Fetch<PbsRefnosResponse>('/api/v1/pbs/refnos', { ...options, query: { node } });
}

export function genModelV1PbsRebuild(options?: GenModelV1RequestOptions): Promise<PbsRebuildAccepted> {
  return genModelV1Fetch<PbsRebuildAccepted>('/api/v1/pbs/rebuild', {
    ...options,
    method: 'POST',
    body: {},
  });
}

/** 重建相关错误 → 面向用户的文案。服务端的 `message` 已经是给人看的话，有就用它。 */
export function pbsRebuildErrorText(error: unknown): string {
  if (isGenModelV1ApiError(error)) {
    switch (error.code) {
      case 'updating':
        return '已有一趟 PBS 重建在跑';
      case 'unsupported':
        return error.message || '这个后端不支持 PBS 重建';
      case 'not_ready':
        return error.message || '后端还没准备好，稍后再试';
      case 'resource_missing':
        return error.message || '后端缺少 PBS 配置表';
      case 'network':
        return '连不上后端';
      default:
        return error.message || `PBS 重建失败（${error.code}）`;
    }
  }
  return error instanceof Error ? error.message : String(error);
}
