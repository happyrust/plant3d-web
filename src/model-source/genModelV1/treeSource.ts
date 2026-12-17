/**
 * gen-model-v1 的 `TreeSource`（plan P2-1）：`tree/roots|children|ancestors` + `search` → 现有 `TreeNodeDto` 形状。
 *
 * - **虚拟根**（D4-A）：gen-model 没有单一 WORL，`tree/roots` 是多库多 SITE 平铺；这里合成一个
 *   `gm-root:<project>:<mdb>` 作为唯一根，children = 全部 SITE。id 里故意不含 `/` `,` `<` `>`——
 *   `usePdmsOwnerTree.normalizeRefnoKey` 会把它们改写，含了就对不上。
 * - **refno 归一**：服务端回 `a_b`（节点）或 `a/b`（search / parent），这里统一成本仓内部键 `a_b`。
 * - **祖先链**：服务端「自己在前、向上到库顶（WORL）」，末尾再补虚拟根；现有定位算法从根向下逐层找，
 *   不依赖顺序，也不在乎多出来的 WORL。
 * - **搜索**：服务端只做 NAME 子串；`nouns` 过滤在这里做（靠 P0-2 的 `noun`），不够一页就翻下一页，
 *   扫描上限 `SEARCH_SCAN_CAP`。
 * - **subtreeRefnos / visibleInsts**：见各方法注释；后者是 ADR 0069 的「显示 = 以节点为祖先查已生成的记录」，不生成。
 * - **分组（GPWL / GPSET）**：`children` 一律要解析视图（`resolved=1`）：分组下的 GPITEM 由服务端换成 GPREF
 *   指向的元素（行上带 `via` / `secondary`），非分组节点后端原样直通，老服务端忽略这个参数。分组的子树不走 BFS。
 * - 一切 `GenModelV1ApiError` 都折成 `{ success:false, error_message }`——现有调用方按 `success` 分支，
 *   抛错反而会绕开它们的重试 / 提示逻辑。
 */
import { collectRecordsByAncestor, mapWithConcurrency, refnosOfRecords, type CollectRecordsOptions, type CollectRecordsResult, type ModelRecordsApi } from './modelRecords';

import type { SubtreeRefnosParams, TreeSource, VisibleInstsOptions } from '../ports';
import type {
  AncestorsResponse,
  ChildrenResponse,
  NodeResponse,
  SearchRequest,
  SearchResponse,
  SubtreeRefnosResponse,
  TreeNodeDto,
  UnresolvedGroupSlot,
  VisibleInstsResponse,
} from '@/api/genModelE3dTypes';

import { isGroupNoun } from '@/api/genModelE3dTypes';
import {
  fromV1Refno,
  genModelV1Search,
  genModelV1TreeAncestors,
  genModelV1TreeChildren,
  genModelV1TreeNouns,
  genModelV1TreeRoots,
  isGenModelV1ApiError,
  isResolvedTreeView,
  type EleTreeNodeDto,
  type TreeAncestorsResponse,
  type TreeChildrenResponse,
  type TreeRootsResponse,
} from '@/api/genModelV1Api';
import {
  getActiveModelTreeDataSource,
  type ModelTreeDataSource,
} from '@/composables/useModelTreeSourceStore';
import {
  createGenModelV1GenerationGuard,
  type GenModelV1GenerationGuard,
} from '@/model-source/genModelV1/serviceLifecycle';
import { parseTreeSearchRefno } from '@/utils/refnoKey';

export const GEN_MODEL_V1_ROOT_PREFIX = 'gm-root:';

/** 单页最多 500（服务端夹紧）；带 noun 过滤时最多扫这么多条就停，免得搜「PIPE」把全库翻完。 */
export const SEARCH_PAGE_SIZE = 500;
export const SEARCH_SCAN_CAP = 2000;

/** `subtreeRefnos` 的 BFS 上限：每次最多请求这么多个节点的 children（一个节点一次请求）。 */
export const SUBTREE_MAX_REQUESTS = 512;
/** BFS 每一层并发请求的路数。 */
export const SUBTREE_CONCURRENCY = 8;

export function makeVirtualRootId(project: string, mdb: string): string {
  const clean = (value: string) => value.trim().replace(/^\/+/, '').replace(/[/,<>⟨⟩\s]+/g, '_');
  return `${GEN_MODEL_V1_ROOT_PREFIX}${clean(project)}:${clean(mdb)}`;
}

export function isVirtualRootId(id: string): boolean {
  return typeof id === 'string' && id.startsWith(GEN_MODEL_V1_ROOT_PREFIX);
}

const GROUP_ROOT_SUFFIX = ':groups';

/**
 * 「分组」分区的虚拟根（D5-b）：世界虚拟根 id 加 `:groups`。它也是虚拟根（`isVirtualRootId` 认），
 * 子树遍历、整体显示照虚拟根拒绝。
 */
export function makeGroupRootId(project: string, mdb: string): string {
  return `${makeVirtualRootId(project, mdb)}${GROUP_ROOT_SUFFIX}`;
}

export function isGroupRootId(id: string): boolean {
  return isVirtualRootId(id) && id.endsWith(GROUP_ROOT_SUFFIX);
}

/**
 * `EleTreeNode`（+ 外包的 `dbnum` / `short_name` / `stored_name`）→ 现有树 DTO。
 * 名称空时退回 noun（服务端已这么做，这里再兜一次）。`short_name` 只在服务端给了、且与
 * `name` 不同（即无名构件）时带上；`stored_name` 只在服务端给了这一格时带上；`via` / `secondary` / `rule`
 * 只在解析视图的分组成员行上有值时带上——老服务端的回包转出来的 DTO 与从前逐字段相同。
 */
export function eleTreeNodeToDto(node: EleTreeNodeDto, parentId?: string | null): TreeNodeDto {
  const noun = (node.noun ?? '').trim();
  const name = (node.name ?? '').trim() || noun;
  const dto: TreeNodeDto = {
    refno: fromV1Refno(node.refno),
    name,
    noun,
    owner: parentId ?? (node.owner ? fromV1Refno(node.owner) : null),
    children_count: typeof node.children_count === 'number' ? node.children_count : null,
    dbnum: typeof node.dbnum === 'number' ? node.dbnum : null,
  };
  const shortName = typeof node.short_name === 'string' ? node.short_name.trim() : '';
  if (shortName && shortName !== name) dto.short_name = shortName;
  if (node.stored_name !== undefined) dto.stored_name = node.stored_name ?? null;
  if (typeof node.via === 'string' && node.via) dto.via = fromV1Refno(node.via);
  if (node.secondary === true) dto.secondary = true;
  if (node.rule === true) dto.rule = true;
  return dto;
}

export function virtualRootDto(roots: TreeRootsResponse): TreeNodeDto {
  const mdb = roots.mdb.replace(/^\/+/, '');
  return {
    refno: makeVirtualRootId(roots.project, roots.mdb),
    name: `${roots.project} / ${mdb}`,
    noun: 'WORL',
    owner: null,
    children_count: roots.nodes.length,
    dbnum: null,
  };
}

/** 「分组」分区根的 DTO；`groups` 是只留了 GPWL 的 `tree/roots?nouns=GPWL` 回包。 */
export function groupRootDto(groups: TreeRootsResponse): TreeNodeDto {
  return {
    refno: makeGroupRootId(groups.project, groups.mdb),
    name: '分组',
    noun: 'WORL',
    owner: null,
    children_count: groups.nodes.length,
    dbnum: null,
  };
}

export type GenModelV1TreeApi = {
  roots: typeof genModelV1TreeRoots;
  children: typeof genModelV1TreeChildren;
  ancestors: typeof genModelV1TreeAncestors;
  search: typeof genModelV1Search;
  nouns?: typeof genModelV1TreeNouns;
};

export const defaultGenModelV1TreeApi: GenModelV1TreeApi = {
  roots: genModelV1TreeRoots,
  children: genModelV1TreeChildren,
  ancestors: genModelV1TreeAncestors,
  search: genModelV1Search,
  nouns: genModelV1TreeNouns,
};

export type GenModelV1TreeSourceOptions = {
  api?: GenModelV1TreeApi;
  recordsApi?: ModelRecordsApi;
  /**
   * `visibleInsts` 用哪一份按祖先查询。组装时传记录源的 `collectByAncestor`，树查「有几何的构件」那一次
   * 就把整根记录写进记录源缓存，紧接着的几何加载直接命中——一次显示只打一次 records。
   * 缺省用无缓存的 `collectRecordsByAncestor`。显示路径不 generate。
   */
  collectByAncestor?: (refno: string, options?: CollectRecordsOptions) => Promise<CollectRecordsResult>;
  /** `tree/roots` 结果复用窗口（`worldRoot()` 紧接着 `children(root)`，不必打两次） */
  rootsCacheMs?: number;
  /** 传给 `visibleInsts` 的 records 分页上限 */
  recordsOptions?: Pick<CollectRecordsOptions, 'pageSize' | 'concurrency'>;
  now?: () => number;
  /** 生产组装点注入 health freshness；低层单测缺省不发额外请求。 */
  ensureFreshness?: () => Promise<unknown>;
  noteRequestFailure?: (error: unknown) => void;
  /** 读取当前模型树数据源（`direct` / `db`），缺省读全局 `useModelTreeSourceStore`。 */
  getTreeSource?: () => ModelTreeDataSource;
};

export type GenModelV1TreeSource = TreeSource & {
  /** 服务代次变化时清 roots Promise；已在飞请求由 generation guard 取消并拒绝回填。 */
  invalidate(): void;
  /**
   * `refno` 是顶层 SITE（虚拟根的直接成员）时回它的成员 refno（`a_b`），否则 / 取不到回 `null`。
   * SITE 名单用已有的 `tree/roots` 结果判断，过了复用窗口也不为这个再打一次；取成员失败按「不拆」处理。
   */
  topLevelSiteMembers(refno: string, signal?: AbortSignal): Promise<string[] | null>;
};

function errorMessage(error: unknown): string {
  if (isGenModelV1ApiError(error)) return `${error.code}${error.status ? ` (${error.status})` : ''}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

export function createGenModelV1TreeSource(options: GenModelV1TreeSourceOptions = {}): GenModelV1TreeSource {
  const api = options.api ?? defaultGenModelV1TreeApi;
  const recordsApi = options.recordsApi;
  const collectByAncestor = options.collectByAncestor
    ?? ((refno: string, collectOptions?: CollectRecordsOptions) =>
      collectRecordsByAncestor(refno, { ...options.recordsOptions, ...collectOptions }, recordsApi));
  const rootsCacheMs = options.rootsCacheMs ?? 60_000;
  const now = options.now ?? (() => Date.now());
  const ensureFreshness = options.ensureFreshness ?? (() => Promise.resolve());
  const noteRequestFailure = options.noteRequestFailure ?? ((error: unknown) => { void error; });
  const getTreeSource = options.getTreeSource ?? getActiveModelTreeDataSource;

  function withDbSource<T extends Record<string, unknown>>(opts: T): T & { source?: 'db' } {
    return getTreeSource() === 'db' ? { ...opts, source: 'db' } : opts;
  }

  let rootsCache: { at: number; generation: number; value: Promise<TreeRootsResponse> } | null = null;
  let groupRootsCache: { at: number; generation: number; value: Promise<TreeRootsResponse> } | null = null;
  const ancestorsCache = new Map<string, { generation: number; value: Promise<TreeAncestorsResponse> }>();
  const nodeChildrenCache = new Map<string, { generation: number; value: Promise<TreeChildrenResponse> }>();
  const nodeDtoCache = new Map<string, { generation: number; dto: TreeNodeDto }>();
  /** 映射 children / node / search 时见过的分组节点（`a_b`）：`subtreeRefnos` 靠它认出分组根。refno 是不是分组不随服务代次变，只增不减。 */
  const groupRefnos = new Set<string>();

  function treeCacheKey(refno: string): string {
    return `${getTreeSource()}:${fromV1Refno(refno)}`;
  }

  function loadAncestorsCached(refno: string, guard: GenModelV1GenerationGuard): Promise<TreeAncestorsResponse> {
    const key = treeCacheKey(refno);
    const cached = ancestorsCache.get(key);
    if (cached && cached.generation === guard.generation) return cached.value;
    const value = api.ancestors(fromV1Refno(refno), withDbSource({ signal: guard.signal }))
      .then((resp) => {
        guard.assertCurrent();
        return resp;
      })
      .catch((error: unknown) => {
        if (ancestorsCache.get(key)?.value === value) ancestorsCache.delete(key);
        throw error;
      });
    ancestorsCache.set(key, { generation: guard.generation, value });
    return value;
  }

  function loadNodeChildrenCached(parentRefno: string, guard: GenModelV1GenerationGuard): Promise<TreeChildrenResponse> {
    const owner = fromV1Refno(parentRefno);
    const key = treeCacheKey(owner);
    const cached = nodeChildrenCache.get(key);
    if (cached && cached.generation === guard.generation) return cached.value;
    const sourceTag = getTreeSource();
    const value = api.children(owner, withDbSource({ signal: guard.signal }))
      .then((resp) => {
        guard.assertCurrent();
        const dtos = resp.nodes.map((item) => eleTreeNodeToDto(item, owner));
        rememberGroups(dtos);
        for (const dto of dtos) {
          nodeDtoCache.set(`${sourceTag}:${dto.refno}`, { generation: guard.generation, dto });
        }
        return resp;
      })
      .catch((error: unknown) => {
        if (nodeChildrenCache.get(key)?.value === value) nodeChildrenCache.delete(key);
        throw error;
      });
    nodeChildrenCache.set(key, { generation: guard.generation, value });
    return value;
  }

  function rememberGroups(dtos: readonly TreeNodeDto[]): void {
    for (const dto of dtos) {
      if (isGroupNoun(dto.noun)) groupRefnos.add(dto.refno);
    }
  }

  function loadRoots(guard: GenModelV1GenerationGuard): Promise<TreeRootsResponse> {
    const at = now();
    if (
      rootsCache
      && rootsCache.generation === guard.generation
      && at - rootsCache.at < rootsCacheMs
    ) return rootsCache.value;
    const value = api.roots(withDbSource({ signal: guard.signal }))
      .then((response) => {
        guard.assertCurrent();
        return response;
      })
      .catch((error: unknown) => {
        // 失败不缓存：下一次调用再打一次
        if (rootsCache?.value === value) rootsCache = null;
        throw error;
      });
    rootsCache = { at, generation: guard.generation, value };
    return value;
  }

  /** `tree/roots?nouns=GPWL`，只留分组世界（老服务端若忽略 `nouns` 回的是 SITE，一并滤掉）；缓存口径同 `loadRoots`。 */
  function loadGroupRoots(guard: GenModelV1GenerationGuard): Promise<TreeRootsResponse> {
    const at = now();
    if (
      groupRootsCache
      && groupRootsCache.generation === guard.generation
      && at - groupRootsCache.at < rootsCacheMs
    ) return groupRootsCache.value;
    const value = api.roots(withDbSource({ signal: guard.signal, nouns: 'GPWL' }))
      .then((response) => {
        guard.assertCurrent();
        const nodes = response.nodes.filter((node) => isGroupNoun(node.noun));
        for (const node of nodes) groupRefnos.add(fromV1Refno(node.refno));
        return { ...response, nodes };
      })
      .catch((error: unknown) => {
        if (groupRootsCache?.value === value) groupRootsCache = null;
        throw error;
      });
    groupRootsCache = { at, generation: guard.generation, value };
    return value;
  }

  async function worldRoot(): Promise<NodeResponse> {
    let guard: GenModelV1GenerationGuard | null = null;
    try {
      await ensureFreshness();
      guard = createGenModelV1GenerationGuard();
      const roots = await loadRoots(guard);
      guard.assertCurrent();
      return { success: true, node: virtualRootDto(roots) };
    } catch (error) {
      noteRequestFailure(error);
      return { success: false, node: null, error_message: errorMessage(error) };
    } finally {
      guard?.dispose();
    }
  }

  /**
   * 「分组」分区的根：项目里没有分组、或服务端不认 `nouns=GPWL`（老服务端回 400）时回 `node: null`，
   * 树就不出这个分区——这两种都不算服务故障，不记请求失败。
   */
  async function groupRoot(): Promise<NodeResponse> {
    let guard: GenModelV1GenerationGuard | null = null;
    try {
      await ensureFreshness();
      guard = createGenModelV1GenerationGuard();
      const groups = await loadGroupRoots(guard);
      guard.assertCurrent();
      return { success: true, node: groups.nodes.length > 0 ? groupRootDto(groups) : null };
    } catch (error) {
      if (isGenModelV1ApiError(error) && error.status === 400) return { success: true, node: null };
      noteRequestFailure(error);
      return { success: false, node: null, error_message: errorMessage(error) };
    } finally {
      guard?.dispose();
    }
  }

  async function children(refno: string, limit?: number, signal?: AbortSignal): Promise<ChildrenResponse> {
    let guard: GenModelV1GenerationGuard | null = null;
    try {
      signal?.throwIfAborted();
      await ensureFreshness();
      signal?.throwIfAborted();
      guard = createGenModelV1GenerationGuard(signal);
      let parentId: string;
      let nodes: EleTreeNodeDto[];
      let unresolved: UnresolvedGroupSlot[] = [];
      let view: ChildrenResponse['view'];
      if (isGroupRootId(refno)) {
        const groups = await loadGroupRoots(guard);
        parentId = makeGroupRootId(groups.project, groups.mdb);
        nodes = groups.nodes;
      } else if (isVirtualRootId(refno)) {
        const roots = await loadRoots(guard);
        parentId = makeVirtualRootId(roots.project, roots.mdb);
        nodes = roots.nodes;
      } else {
        parentId = fromV1Refno(refno);
        const resp = await api.children(parentId, withDbSource({ signal: guard.signal, resolved: true }));
        nodes = resp.nodes;
        view = isResolvedTreeView(resp) ? 'resolved' : 'stored';
        unresolved = (resp.unresolved ?? []).map((slot) => ({
          via: fromV1Refno(slot.via),
          target: slot.target ? fromV1Refno(slot.target) : null,
          reason: slot.reason,
        }));
      }
      guard.assertCurrent();
      const truncated = typeof limit === 'number' && limit >= 0 && nodes.length > limit;
      const page = truncated ? nodes.slice(0, limit) : nodes;
      const rows = page.map((node) => eleTreeNodeToDto(node, parentId));
      rememberGroups(rows);
      const response: ChildrenResponse = { success: true, parent_refno: parentId, children: rows, truncated };
      if (unresolved.length > 0) response.unresolved = unresolved;
      if (view) response.view = view;
      return response;
    } catch (error) {
      if (!signal?.aborted) noteRequestFailure(error);
      return { success: false, parent_refno: fromV1Refno(refno), children: [], truncated: false, error_message: errorMessage(error) };
    } finally {
      guard?.dispose();
    }
  }

  async function ancestors(refno: string): Promise<AncestorsResponse> {
    if (isVirtualRootId(refno)) return { success: true, refnos: [refno] };
    let guard: GenModelV1GenerationGuard | null = null;
    try {
      await ensureFreshness();
      guard = createGenModelV1GenerationGuard();
      const [resp, roots] = await Promise.all([
        loadAncestorsCached(refno, guard),
        loadRoots(guard),
      ]);
      guard.assertCurrent();
      const chain = resp.refnos.map((item) => fromV1Refno(String(item))).filter(Boolean);
      const self = fromV1Refno(refno);
      if (!chain.includes(self)) chain.unshift(self);
      // 链上有见过的 GPWL / GPSET = 落在分组层级里，链尾挂「分组」根；设计层级的主链挂世界根
      const inGroups = chain.some((item) => groupRefnos.has(item));
      chain.push(inGroups ? makeGroupRootId(roots.project, roots.mdb) : makeVirtualRootId(roots.project, roots.mdb));
      const response: AncestorsResponse = { success: true, refnos: chain };
      if (resp.secondary_parents) {
        response.secondary_parents = resp.secondary_parents.map((item) => ({
          member: fromV1Refno(String(item.member)),
          group: fromV1Refno(String(item.group)),
          group_noun: item.group_noun,
          group_name: item.group_name ?? null,
          via: fromV1Refno(String(item.via)),
        }));
      }
      return response;
    } catch (error) {
      noteRequestFailure(error);
      return { success: false, refnos: [], error_message: errorMessage(error) };
    } finally {
      guard?.dispose();
    }
  }

  /**
   * gen-model 没有单节点端点：祖先链的第二项是属主，从属主的 children 里把自己捞出来（两次请求）。
   * 顶层 SITE 的属主是 WORL（`9304_0` 一类），`tree/children` 对 WORL 同样可用。
   */
  async function node(refno: string): Promise<NodeResponse> {
    if (isGroupRootId(refno)) return groupRoot();
    if (isVirtualRootId(refno)) return worldRoot();
    let guard: GenModelV1GenerationGuard | null = null;
    try {
      await ensureFreshness();
      guard = createGenModelV1GenerationGuard();
      const self = fromV1Refno(refno);
      const cachedDto = nodeDtoCache.get(treeCacheKey(self));
      if (cachedDto && cachedDto.generation === guard.generation) {
        return { success: true, node: cachedDto.dto };
      }
      const chain = await loadAncestorsCached(self, guard);
      const owner = chain.refnos.map((item) => fromV1Refno(String(item))).find((item) => item !== self);
      if (!owner) return { success: false, node: null, error_message: `找不到 ${self} 的属主，无法定位节点` };
      const siblings = await loadNodeChildrenCached(owner, guard);
      guard.assertCurrent();
      const hit = siblings.nodes.find((item) => fromV1Refno(item.refno) === self);
      if (!hit) return { success: false, node: null, error_message: `${owner} 的成员表里没有 ${self}` };
      const dto = eleTreeNodeToDto(hit, owner);
      rememberGroups([dto]);
      return { success: true, node: dto };
    } catch (error) {
      noteRequestFailure(error);
      return { success: false, node: null, error_message: errorMessage(error) };
    } finally {
      guard?.dispose();
    }
  }

  async function search(req: SearchRequest): Promise<SearchResponse> {
    const keyword = (req.keyword ?? '').trim();
    if (!keyword) return { success: true, items: [] };
    let guard: GenModelV1GenerationGuard | null = null;
    const wanted = new Set((req.nouns ?? []).map((noun) => noun.trim().toUpperCase()).filter(Boolean));
    const limit = typeof req.limit === 'number' && req.limit > 0 ? req.limit : 50;
    const pageSize = Math.min(SEARCH_PAGE_SIZE, Math.max(limit, 100));
    const items: TreeNodeDto[] = [];
    try {
      await ensureFreshness();
      guard = createGenModelV1GenerationGuard();
      let cursor: number | undefined;
      let scanned = 0;
      for (let page = 0; page < 64 && items.length < limit && scanned < SEARCH_SCAN_CAP; page++) {
        const searchReq = getTreeSource() === 'db'
          ? { query: keyword, limit: pageSize, cursor, source: 'db' as const }
          : { query: keyword, limit: pageSize, cursor };
        const resp = await api.search(
          searchReq,
          { signal: guard.signal },
        );
        guard.assertCurrent();
        scanned += resp.items.length;
        for (const item of resp.items) {
          const noun = (item.noun ?? '').trim().toUpperCase();
          if (wanted.size > 0 && !wanted.has(noun)) continue;
          items.push({
            refno: fromV1Refno(item.refno),
            name: item.name,
            noun,
            owner: null,
            children_count: null,
            dbnum: typeof item.dbnum === 'number' ? item.dbnum : null,
          });
          if (items.length >= limit) break;
        }
        if (!resp.truncated || resp.next_cursor === null || resp.next_cursor === undefined) break;
        cursor = resp.next_cursor;
      }
      // 名称索引不一定包含构件编号。完整编号查不到时，复用当前数据源的节点定位和代际校验。
      const refno = parseTreeSearchRefno(keyword);
      if (!items.length && refno) {
        const result = await node(refno);
        guard.assertCurrent();
        if (result.node && (!wanted.size || wanted.has(result.node.noun.toUpperCase()))) {
          items.push(result.node);
        }
      }
      rememberGroups(items);
      return { success: true, items };
    } catch (error) {
      noteRequestFailure(error);
      return { success: false, items, error_message: errorMessage(error) };
    } finally {
      guard?.dispose();
    }
  }

  /**
   * 纯树遍历的子树 refno 集：BFS `tree/children`，一个节点一次请求，上限 `SUBTREE_MAX_REQUESTS`。
   * 大容器（整 SITE）会撞上限并置 `truncated`——那是「有几何的构件集」该走 `visibleInsts` 的场景（plan §3）。
   * 虚拟根不展开（那等于整个 MDB）。分组（GPWL / GPSET）也不展开：成员多是整片 ZONE、还跨库，逐节点 BFS 必撞上限；
   * 分组的显示范围以 generate / records 回执的 generation_roots 为准。
   */
  async function subtreeRefnos(refno: string, params?: SubtreeRefnosParams): Promise<SubtreeRefnosResponse> {
    if (isVirtualRootId(refno)) {
      return { success: false, refnos: [], truncated: true, error_message: '虚拟根不支持子树遍历：请按 SITE 操作' };
    }
    if (groupRefnos.has(fromV1Refno(refno))) {
      return {
        success: false,
        refnos: [],
        truncated: true,
        error_message: '分组（GPWL / GPSET）不做子树遍历：成员范围以 generate / records 回执的 generation_roots 为准',
      };
    }
    let guard: GenModelV1GenerationGuard | null = null;
    const root = fromV1Refno(refno);
    const includeSelf = params?.includeSelf ?? true;
    const maxDepth = params?.maxDepth ?? 256;
    const limit = params?.limit ?? 200_000;
    const out: string[] = includeSelf ? [root] : [];
    const seen = new Set<string>([root]);
    // 按层 BFS，每一层并发拿 children；一层结束再决定要不要继续（上限一到就停）
    let frontier: string[] = [root];
    let depth = 0;
    let requests = 0;
    let truncated = false;
    try {
      await ensureFreshness();
      guard = createGenModelV1GenerationGuard();
      const activeGuard = guard;
      while (frontier.length > 0) {
        if (out.length >= limit || requests >= SUBTREE_MAX_REQUESTS) {
          truncated = true;
          break;
        }
        if (depth >= maxDepth) {
          truncated = true;
          break;
        }
        const batch = frontier.slice(0, Math.max(0, SUBTREE_MAX_REQUESTS - requests));
        if (batch.length < frontier.length) truncated = true;
        requests += batch.length;
        const responses = await mapWithConcurrency(
          batch,
          SUBTREE_CONCURRENCY,
          (refno) => api.children(refno, withDbSource({ signal: activeGuard.signal })),
        );
        activeGuard.assertCurrent();
        const next: string[] = [];
        for (const resp of responses) {
          for (const child of resp.nodes) {
            const key = fromV1Refno(child.refno);
            if (!key || seen.has(key)) continue;
            seen.add(key);
            out.push(key);
            if (out.length >= limit) {
              truncated = true;
              break;
            }
            if ((child.children_count ?? 0) > 0) next.push(key);
          }
          if (out.length >= limit) break;
        }
        frontier = next;
        depth++;
      }
      return { success: true, refnos: out, truncated };
    } catch (error) {
      noteRequestFailure(error);
      return { success: false, refnos: out, truncated: true, error_message: errorMessage(error) };
    } finally {
      guard?.dispose();
    }
  }

  /**
   * 「有几何的构件 refno 集」= 以节点为祖先查已生成的记录，再把构件 refno 去重（ADR 0069）。
   * 不 generate、不展开容器。虚拟根拒绝（整 MDB 不是一次点击该显示的范围，`show_dbnum` 按 SITE 查）。
   * `query.onRecordPage` 转给这一次按祖先查询：只收这次查询读到的页。
   */
  async function visibleInsts(refno: string, query: VisibleInstsOptions = {}): Promise<VisibleInstsResponse> {
    const key = fromV1Refno(refno);
    if (isVirtualRootId(refno)) {
      return { success: false, refno, refnos: [], error_message: '虚拟根不支持整体显示：请按 SITE / ZONE 操作' };
    }
    let guard: GenModelV1GenerationGuard | null = null;
    try {
      // records 与 health 并行：记录源自己负责「备忘命中前等 health、写回前核对代次」；这里只保留 health 失败即失败。
      const freshness = ensureFreshness();
      const pending = collectByAncestor(
        key,
        query.onRecordPage ? { ...options.recordsOptions, onRecordPage: query.onRecordPage } : options.recordsOptions,
      );
      pending.catch(() => undefined);
      await freshness;
      guard = createGenModelV1GenerationGuard();
      const result = await pending;
      guard.assertCurrent();
      const refnos = refnosOfRecords(result.items);
      const failed = Object.keys(result.errors);
      if (refnos.length === 0 && failed.length > 0 && result.generationRoots.length === 0) {
        return {
          success: false,
          refno: key,
          refnos: [],
          error_message: failed.map((root) => `${root}: ${result.errors[root]}`).join('; '),
        };
      }
      // 收集完整性要**结构化**地交给调用方（显示流程据此决定能不能把节点记成已加载），不能只写进 debug 文案
      const incomplete = result.pending.length > 0 || result.truncatedRoots.length > 0 || failed.length > 0
        ? { pending: [...result.pending], truncated_roots: [...result.truncatedRoots], errors: { ...result.errors } }
        : null;
      return {
        success: true,
        refno: key,
        refnos,
        incomplete,
        empty_scopes: [...result.empty],
        debug: {
          candidates_count: result.items.length,
          filtered_count: result.pending.length + result.truncatedRoots.length + failed.length,
          visible_count: refnos.length,
          source: `gen-model-v1 roots=${result.generationRoots.length} pending=${result.pending.length} empty=${result.empty.length} truncated=${result.truncatedRoots.length}`,
        },
      };
    } catch (error) {
      noteRequestFailure(error);
      return { success: false, refno: key, refnos: [], error_message: errorMessage(error) };
    } finally {
      guard?.dispose();
    }
  }

  async function topLevelSiteMembers(refno: string, signal?: AbortSignal): Promise<string[] | null> {
    const key = fromV1Refno(refno);
    if (!key || isVirtualRootId(refno)) return null;
    const guard = createGenModelV1GenerationGuard(signal);
    try {
      const roots = rootsCache && rootsCache.generation === guard.generation
        ? await rootsCache.value
        : await loadRoots(guard);
      if (!roots.nodes.some((node) => fromV1Refno(node.refno) === key)) return null;
      const resp = await api.children(key, withDbSource({ signal: guard.signal }));
      guard.assertCurrent();
      const members = resp.nodes.map((node) => fromV1Refno(node.refno)).filter(Boolean);
      return members.length > 0 ? members : null;
    } catch (error) {
      noteRequestFailure(error);
      guard.assertCurrent();
      return null;
    } finally {
      guard.dispose();
    }
  }

  function invalidate(): void {
    rootsCache = null;
    groupRootsCache = null;
    ancestorsCache.clear();
    nodeChildrenCache.clear();
    nodeDtoCache.clear();
  }

  async function nouns(): Promise<{ noun: string; count: number }[]> {
    if (!api.nouns) return [];
    await ensureFreshness();
    const resp = await api.nouns();
    return (resp.nouns ?? [])
      .map((row) => ({ noun: String(row.noun ?? '').trim().toUpperCase(), count: Number(row.count) || 0 }))
      .filter((row) => row.noun);
  }

  return { worldRoot, groupRoot, node, children, ancestors, search, nouns, subtreeRefnos, visibleInsts, invalidate, topLevelSiteMembers };
}
