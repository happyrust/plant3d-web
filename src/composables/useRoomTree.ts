/**
 * 模型树「房间」页签的状态（ADR 0068；plan `docs/plans/2026-09-20-spatial-room-hierarchy-tree-plan.md` §4.5，2026-09-21 改法）：
 * 根 = 在册房间按「厂房 → 楼层 → 房间」三级分组（`SpatialSource.rooms({ memberCounts: true })`，支持关键字搜索及空房 / 厂房 / 楼层筛选），展开一间房才取
 * `SpatialSource.roomTree(refno)` 那棵 房间 → 专业 → 最小交付单元类型 → 单元 → 构件；叶子未内联（服务端超上限）的单元 / noun 组
 * 展开时按组读取，整房动作按批次补齐，旧服务按组补齐。
 *
 * 显隐 / 定位 / 隔离先取齐目标节点明细，选中只作用于已知的构件 refno（场景对象键 `a_b`），未加载几何的构件靠 `useSceneGraphOps` 把状态
 * 写进 compat scene、实例加载时回放；勾选状态由子构件推导（分组节点是合成 id，没有场景对象）。眼睛点「显示」同时把节点下的模型
 * 经 `showModels`（缺省 `showModelByRefnosWithAck` 事件链）真正装进场景——实例到位后回放刚写入的可见态；「隐藏」不触发加载
 * （2026-10-15 用户拍板：房间树里「显示就是加载对应的模型」）。退役前的 `useRoomTree`（走旧后端
 * `/api/room-tree/*`）已随 legacy 删除，本文件是按新端口重写的精简版：没有 `room-group` / `comp-group` 那两层，也没有类型筛选。
 *
 * 管件要带直段（2026-09-21，`deliveryUnitScene.ts`）：直管挂在 BRAN 自己的 refno 上、树上不列，所以单元级及以上的显隐 / 隔离
 * 除了节点下列出的构件，还带上这些构件所属 BRAN 的整体（BRAN 自己 + 记录缓存里它的全部构件）；构件行的眼睛与定位不扩。
 * 直段行（方案 B，2026-09-22）在 BRAN 单元的构件行之后列出；它的眼睛是**逐段**的（T4）：只动场景里那一段直管对象
 * （`DtxCompatScene.setTubeSegmentsVisible`，对象级、不进 refno 状态表），所属 BRAN 的 refno 级动作一来整条覆盖。
 */
import { computed, ref, shallowRef } from 'vue';

import type { SpatialRoomOption } from '@/api/genModelSpatialApi';
import type { CheckState, FlatRow } from '@/composables/useModelTree';
import type { SpatialSource } from '@/model-source/ports';
import type { DtxCompatViewer } from '@/viewer/dtx/DtxCompatViewer';

import { sceneCompanionsOf } from '@/composables/deliveryUnitScene';
import { RoomTreeDetails } from '@/composables/roomTreeDetails';
import {
  ancestorsOf,
  branUnitRefnosUnder,
  buildRoomHierarchy,
  buildingNodeId,
  compareBuildingLabel,
  compareFloorLabel,
  flattenRoomTree,
  floorNodeId,
  isGroupContainerKind,
  isRoomEmpty,
  isRoomNodeId,
  parseRoomNumGroup,
  pendingLeafNodesUnder,
  refnosUnder,
  roomNodeId,
  roomRefnoOfNodeId,
  roomRootNode,
  type RoomTreeNode,
} from '@/composables/roomTreeNodes';
import { SpatialRevisionError, treeLeafKey, tubeKey } from '@/composables/spatialTree';
import { isDtxTubeSegmentHidden, isDtxTubeSegmentLoadedAcrossAllDbnos } from '@/composables/useDbnoInstancesDtxLoader';
import { enterRoomView, exitRoomView, resolveRoomPanelRefnosWithFallback } from '@/composables/useRoomClip';
import { useSceneGraphOps } from '@/composables/useSceneGraph';
import { resolveSceneWorldTransform } from '@/composables/useSpatialQuery';
import { showModelByRefnosWithAck, type ShowModelByRefnosResult } from '@/composables/useViewerContext';
import { getModelSource } from '@/model-source';
import { emitToast } from '@/ribbon/toastBus';
import { toRefnoKey } from '@/utils/refnoKey';
import { beginCameraIntent } from '@/viewer/camera/cameraIntent';
import { flyToScope } from '@/viewer/camera/focusScope';

type Aabb6 = [number, number, number, number, number, number];

export type RoomTreeRootsStatus = {
  status: 'idle' | 'loading' | 'ready' | 'unavailable' | 'error';
  /** 非 ready 时给用户看的一句 */
  reason: string | null;
  /** 在册房间数（ready 时） */
  total: number;
};

export type RoomTreeOptions = {
  /** 数据源按调用时刻解析（与 `useSpatialQuery` 同法），测试注桩 */
  source?: () => SpatialSource;
  /**
   * 「管件带直段」：节点下的构件 + 节点下的 BRAN 单元 → 场景里还该一起显隐 / 隔离的 refno（BRAN 自己 + 它在记录缓存里的全部构件）。
   * 缺省 `sceneCompanionsOf`（读 gen-model 记录缓存，不发请求）；测试注桩。
   */
  sceneCompanions?: (refnos: string[], branUnitRefnos: string[]) => string[];
  /** 逐段眼睛（T4）：这一段直管是否被单独藏起来了 / 对象是否已在场景里。缺省读 DTX 加载链的运行时索引；测试注桩。 */
  tubeSegmentHidden?: (key: string) => boolean;
  tubeSegmentLoaded?: (key: string) => boolean;
  /** 眼睛点「显示」时装模型的加载器：收节点下的构件 refno。缺省 `showModelByRefnosWithAck` 事件链（不飞不高亮）；测试注桩。 */
  showModels?: (refnos: string[]) => Promise<ShowModelByRefnosResult>;
};

/** 明细不全返回 incomplete，直段尚未加载返回 tube-not-loaded，两种情况均不会修改显隐。 */
export type RoomTreeSetVisibleResult = 'applied' | 'tube-not-loaded' | 'incomplete';

/** 房间号自然序（`R43` < `R432`，字母段按字典序）。 */
function compareRoomNum(a: SpatialRoomOption, b: SpatialRoomOption): number {
  return a.room_num.localeCompare(b.room_num, undefined, { numeric: true, sensitivity: 'base' })
    || (a.name ?? '').localeCompare(b.name ?? '')
    || a.refno.localeCompare(b.refno);
}

export function useRoomTree(viewerRef: { value: DtxCompatViewer | null }, options: RoomTreeOptions = {}) {
  const source = options.source ?? (() => getModelSource().spatial);
  const sceneCompanions = options.sceneCompanions ?? sceneCompanionsOf;
  const tubeSegmentHidden = options.tubeSegmentHidden ?? isDtxTubeSegmentHidden;
  const tubeSegmentLoaded = options.tubeSegmentLoaded ?? isDtxTubeSegmentLoadedAcrossAllDbnos;
  const showModels = options.showModels
    ?? ((refnos: string[]) => showModelByRefnosWithAck({ refnos, flyTo: false, timeoutMs: 120_000, ensureViewerReady: true }));
  const sceneGraph = useSceneGraphOps(viewerRef);

  const roots = ref<SpatialRoomOption[]>([]);
  const rootsStatus = ref<RoomTreeRootsStatus>({ status: 'idle', reason: null, total: 0 });
  const filterText = ref('');
  const hideEmpty = ref(false);
  const buildingFilter = ref<string | null>(null);
  const floorFilter = ref<string | null>(null);

  /** 房间级及以下节点（各房间的树展开后合进来）；房间根在清单到手时先放一份没计数的 */
  const roomNodesById = shallowRef<Record<string, RoomTreeNode>>({});
  const detailsByRoom = new Map<string, RoomTreeDetails>();
  let generation = 0;
  /** 房间树 / 叶子的取数状态：正在取的节点 id 与失败原因 */
  const loadingCounts = ref(new Map<string, number>());
  const errorById = ref<Map<string, string>>(new Map());

  const expandedIds = ref<Set<string>>(new Set());
  /** 搜索态下用户手动收起的厂房/楼层（与 `expandedIds` 隔离，清搜索后恢复搜索前状态） */
  const searchCollapsedIds = ref<Set<string>>(new Set());
  const selectedIds = ref<Set<string>>(new Set());
  const lastAnchorIndex = ref<number | null>(null);
  const checkStateById = ref<Map<string, CheckState>>(new Map());

  let rootsSeq = 0;
  let definitionVersion: string | null | undefined;
  /** 正在取的那一发清单：页签首开与 `revealRoom` 会同时要清单，后到的得等它落地 */
  let rootsInflight: Promise<void> | null = null;

  function setLoading(id: string, loading: boolean) {
    const count = (loadingCounts.value.get(id) ?? 0) + (loading ? 1 : -1);
    if (count > 0) loadingCounts.value.set(id, count);
    else loadingCounts.value.delete(id);
  }

  function setError(id: string, message: string | null) {
    if (message) errorById.value.set(id, message);
    else errorById.value.delete(id);
  }

  /** 在册房间清单。`force` 重拉；非 ready 的房间体制状态折成 `unavailable` + 原因，不当错误。正在取时回同一发。 */
  async function loadRoots(force = false): Promise<void> {
    if (!force && rootsStatus.value.status === 'loading' && rootsInflight) return rootsInflight;
    if (!force && (rootsStatus.value.status === 'loading' || rootsStatus.value.status === 'ready')) return;
    const run = fetchRoots();
    rootsInflight = run;
    await run.finally(() => {
      if (rootsInflight === run) rootsInflight = null;
    });
  }

  async function fetchRoots(): Promise<void> {
    const seq = ++rootsSeq;
    rootsStatus.value = { status: 'loading', reason: null, total: 0 };
    try {
      const result = await source().rooms({ memberCounts: true });
      if (seq !== rootsSeq) return;
      if (!result.success) {
        rootsStatus.value = { status: 'error', reason: result.error || '房间清单取数失败', total: 0 };
        return;
      }
      if (result.status !== 'ready' && result.status !== 'degraded') {
        rootsStatus.value = { status: 'unavailable', reason: result.reason || roomsStatusFallback(result.status), total: 0 };
        roots.value = [];
        invalidateRoomDetails();
        return;
      }
      if (definitionVersion !== undefined && definitionVersion !== result.definition_version) invalidateRoomDetails();
      definitionVersion = result.definition_version;
      const sorted = [...result.rooms].sort(compareRoomNum);
      roots.value = sorted;
      let pruned = false;
      if (buildingFilter.value !== null && !availableBuildings.value.includes(buildingFilter.value)) {
        buildingFilter.value = null;
        pruned = true;
      }
      if (floorFilter.value !== null && !availableFloors.value.includes(floorFilter.value)) {
        floorFilter.value = null;
        pruned = true;
      }
      if (pruned) searchCollapsedIds.value = new Set();
      const known = new Set(sorted.map(room => room.refno));
      for (const [refno, details] of detailsByRoom) {
        if (known.has(refno)) continue;
        details.invalidate(new Error('该房间已不在清单中'));
        detailsByRoom.delete(refno);
      }
      const nextNodes: Record<string, RoomTreeNode> = Object.fromEntries(
        Object.entries(roomNodesById.value).filter(([, node]) => known.has(node.roomRefno)),
      );
      for (const room of sorted) {
        const id = roomNodeId(room.refno);
        const fresh = roomRootNode(room);
        const existing = nextNodes[id];
        if (!existing || !detailsByRoom.get(room.refno)?.tree) {
          nextNodes[id] = fresh;
        } else if (existing.parentId !== fresh.parentId) {
          nextNodes[id] = { ...existing, parentId: fresh.parentId };
        }
      }
      roomNodesById.value = nextNodes;
      rootsStatus.value = {
        status: 'ready',
        reason: result.status === 'degraded' ? (result.reason || '房间体制降级运行') : null,
        total: sorted.length,
      };
    } catch (error) {
      if (seq !== rootsSeq) return;
      rootsStatus.value = { status: 'error', reason: error instanceof Error ? error.message : String(error), total: 0 };
    }
  }

  function roomsStatusFallback(status: string): string {
    switch (status) {
      case 'unsupported': return '当前服务端没有房间接口';
      case 'disabled': return '服务端未开启房间归属计算（room_membership=false）';
      case 'initializing': return '房间模型正在就绪，稍后再试';
      case 'failed': return '房间模型构建失败';
      default: return `房间体制状态：${status}`;
    }
  }

  const availableBuildings = computed<string[]>(() => {
    const seen = new Set<string>();
    for (const room of roots.value) {
      seen.add(parseRoomNumGroup(room.room_num).building);
    }
    return Array.from(seen).sort(compareBuildingLabel);
  });

  const availableFloors = computed<string[]>(() => {
    const seen = new Set<string>();
    for (const room of roots.value) {
      const group = parseRoomNumGroup(room.room_num);
      if (buildingFilter.value !== null && group.building !== buildingFilter.value) continue;
      seen.add(group.floor);
    }
    return Array.from(seen).sort(compareFloorLabel);
  });

  const hasAutoExpandFilter = computed(() => (
    filterText.value.trim().length > 0
    || buildingFilter.value !== null
    || floorFilter.value !== null
  ));

  const hasActiveFilters = computed(() => hideEmpty.value || hasAutoExpandFilter.value);

  function setFilter(text: string) {
    filterText.value = text;
    searchCollapsedIds.value = new Set();
  }

  function setHideEmpty(value: boolean) {
    hideEmpty.value = value;
  }

  function setBuildingFilter(building: string | null) {
    const trimmed = building?.trim() ?? '';
    buildingFilter.value = trimmed.length > 0 ? trimmed : null;
    searchCollapsedIds.value = new Set();
    if (floorFilter.value !== null && !availableFloors.value.includes(floorFilter.value)) {
      floorFilter.value = null;
    }
  }

  function setFloorFilter(floor: string | null) {
    const trimmed = floor?.trim() ?? '';
    floorFilter.value = trimmed.length > 0 ? trimmed : null;
    searchCollapsedIds.value = new Set();
  }

  function clearFilters() {
    filterText.value = '';
    hideEmpty.value = false;
    buildingFilter.value = null;
    floorFilter.value = null;
    searchCollapsedIds.value = new Set();
  }

  const filteredRoots = computed(() => {
    const q = filterText.value.trim().toLowerCase();
    return roots.value.filter((room) => {
      if (hideEmpty.value && isRoomEmpty(room)) return false;
      const group = parseRoomNumGroup(room.room_num);
      if (buildingFilter.value !== null && group.building !== buildingFilter.value) return false;
      if (floorFilter.value !== null && group.floor !== floorFilter.value) return false;
      if (!q) return true;
      return room.room_num.toLowerCase().includes(q)
        || (room.name ?? '').toLowerCase().includes(q)
        || room.refno.includes(q)
        || room.refno.replace('_', '/').includes(q)
        || group.building.toLowerCase().includes(q)
        || group.floor.toLowerCase().includes(q);
    });
  });

  const filteredHierarchy = computed(() => buildRoomHierarchy(filteredRoots.value));
  const hasGroupedRooms = computed(() => filteredHierarchy.value.hasGroups);

  const nodesById = computed<Record<string, RoomTreeNode>>(() => ({
    ...filteredHierarchy.value.nodes,
    ...roomNodesById.value,
  }));

  function roomDetails(roomRefno: string): RoomTreeDetails {
    const existing = detailsByRoom.get(roomRefno);
    if (existing) return existing;
    const details = new RoomTreeDetails(
      (only, signal) => source().roomTree(roomRefno, { signal }, only),
      (tree) => {
        const version = tree.room_status?.definition_version;
        if (version && definitionVersion && version !== definitionVersion) {
          throw new SpatialRevisionError('房间定义已变化，请刷新房间清单');
        }
        const root = roots.value.find((room) => room.refno === roomRefno) ?? null;
        const flattened = flattenRoomTree(roomRefno, tree, root);
        if (!flattened) throw new Error('未收到所选房间的明细，请重试');
        replaceRoomNodes(roomRefno, flattened);
        const roomId = roomNodeId(roomRefno);
        if (tree.truncated_candidates || tree.tubes_truncated) {
          const missing = tree.truncated_candidates ? '构件' : '直管';
          setError(roomId, `仅返回部分${missing}，可以浏览分组，暂时无法操作整房`);
        }
      },
    );
    detailsByRoom.set(roomRefno, details);
    return details;
  }

  /** 同一房间跨版本不能合并。并发操作共享新树，每次操作只重试一次。 */
  async function readRoom(roomRefno: string, id: string, fill?: (details: RoomTreeDetails) => Promise<void>): Promise<boolean> {
    const epoch = generation;
    const room = roots.value.find((item) => item.refno === roomRefno);
    if (room && isRoomEmpty(room)) return true;
    // 返回数量已达服务端上限，继续补页也无法取全。重试整房时从首批重新读取。
    const cached = detailsByRoom.get(roomRefno);
    if (fill && isRoomNodeId(id) && cached?.limited) {
      cached.invalidate(new Error('正在重新读取房间明细'));
      detailsByRoom.delete(roomRefno);
    }
    setLoading(id, true);
    setError(id, null);
    try {
      for (let attempt = 0; ; attempt++) {
        const details = roomDetails(roomRefno);
        try {
          if (!details.tree) await details.read();
          if (epoch !== generation) return false;
          if (fill && isRoomNodeId(id) && details.limited) return false;
          if (fill) await fill(details);
          return epoch === generation && detailsByRoom.get(roomRefno) === details;
        } catch (error) {
          if (epoch !== generation) return false;
          if (error instanceof SpatialRevisionError) {
            if (detailsByRoom.get(roomRefno) === details) detailsByRoom.delete(roomRefno);
            if (attempt === 0) continue;
          }
          const message = error instanceof Error ? error.message : String(error);
          setError(id, message);
          if (!expandedIds.value.has(id)) emitToast({ message, level: 'error' });
          return false;
        }
      }
    } finally {
      if (epoch === generation) setLoading(id, false);
    }
  }

  function ensureRoomTree(roomRefno: string): Promise<boolean> {
    if (detailsByRoom.get(roomRefno)?.tree) return Promise.resolve(true);
    return readRoom(roomRefno, roomNodeId(roomRefno));
  }

  /** 用新展开的节点表替换这间房的全部节点，勾选状态照父节点继承（父 unchecked 子也 unchecked，其余 checked）。 */
  function replaceRoomNodes(roomRefno: string, flattened: Record<string, RoomTreeNode>) {
    const next: Record<string, RoomTreeNode> = {};
    for (const [id, node] of Object.entries(roomNodesById.value)) {
      if (node.roomRefno !== roomRefno) next[id] = node;
    }
    for (const id of errorById.value.keys()) {
      if (flattened[id]?.leavesInline || (roomNodesById.value[id]?.roomRefno === roomRefno && !flattened[id])) {
        errorById.value.delete(id);
      }
    }
    Object.assign(next, flattened);
    roomNodesById.value = next;

    const checks = new Map(checkStateById.value);
    const rootId = roomNodeId(roomRefno);
    const rootState = checks.get(rootId) ?? 'checked';
    const inherit = (id: string, parentState: CheckState) => {
      const node = flattened[id];
      if (!node) return;
      const own = checks.get(id);
      const state: CheckState = own ?? (parentState === 'unchecked' ? 'unchecked' : 'checked');
      checks.set(id, state);
      for (const child of node.childrenIds) inherit(child, state);
    };
    for (const child of flattened[rootId]?.childrenIds ?? []) inherit(child, rootState);
    checkStateById.value = checks;
  }

  async function fillGroup(details: RoomTreeDetails, id: string) {
    const node = nodesById.value[id];
    if (!node) throw new Error('房间分组已变化，请重新选择');
    if (!node.leafSelector) return;
    const epoch = generation;
    setLoading(id, true);
    setError(id, null);
    try {
      await details.read(node.leafSelector);
      if (!nodesById.value[id]?.leavesInline) throw new Error('未能获取该组完整明细，请重试');
    } catch (error) {
      if (detailsByRoom.get(node.roomRefno) === details && !(error instanceof SpatialRevisionError)) {
        setError(id, error instanceof Error ? error.message : String(error));
      }
      throw error;
    } finally {
      if (epoch === generation) setLoading(id, false);
    }
  }

  function ensureLeaves(id: string): Promise<boolean> {
    const node = nodesById.value[id];
    if (!node) return Promise.resolve(false);
    if (!node.leafSelector) return Promise.resolve(node.leavesInline);
    return readRoom(node.roomRefno, id, (details) => fillGroup(details, id));
  }

  /** 批次整组返回。旧服务忽略 leaf_page，按选择器去重，每轮最多 64 组，直到目标节点齐全。 */
  async function fillDetails(details: RoomTreeDetails, id: string) {
    const node = nodesById.value[id];
    if (!node) throw new Error('房间分组已变化，请重新选择');
    if (node.leavesInline) return;
    const requests: (() => Promise<void>)[] = [];
    const pages = details.tree?.leaf_pages;
    if (!node.leafSelector && pages !== undefined) {
      for (let leafPage = 1; leafPage <= pages; leafPage++) {
        requests.push(() => details.read({ leafPage }));
      }
    } else {
      const seen = new Set<string>();
      for (const group of pendingLeafNodesUnder(id, nodesById.value)) {
        const key = treeLeafKey(group.leafSelector!);
        if (seen.has(key)) continue;
        seen.add(key);
        requests.push(() => fillGroup(details, group.id));
      }
    }
    for (let start = 0; start < requests.length; start += 64) {
      const results = await Promise.allSettled(requests.slice(start, start + 64).map((request) => request()));
      const failed = results.find((r) => r.status === 'rejected' && r.reason instanceof SpatialRevisionError)
        ?? results.find((r) => r.status === 'rejected');
      if (failed?.status === 'rejected') throw failed.reason;
    }
    if (!nodesById.value[id]?.leavesInline) {
      // 所有批次都返回却仍缺组，无法确定是哪批漏组。保留已合并的明细，允许重取批次。
      if (pages !== undefined && requests.length > 0) {
        details.retryPages();
      } else if (detailsByRoom.get(node.roomRefno) === details) {
        details.invalidate(new Error('房间分组不完整'));
        detailsByRoom.delete(node.roomRefno);
      }
      throw new Error('未能获取全部房间明细，请重试');
    }
  }

  /** null 表示未能取齐。场景动作必须中止，不能当成空房去隔离或扩展 BRAN。 */
  async function completeRefnos(id: string): Promise<string[] | null> {
    const node = nodesById.value[id];
    if (!node || isGroupContainerKind(node.kind)) return null;
    const epoch = generation;
    const ok = await readRoom(node.roomRefno, id, (details) => fillDetails(details, id));
    return ok && epoch === generation ? refnosUnder(id, nodesById.value) : null;
  }

  async function collectRefnos(id: string): Promise<string[]> {
    return await completeRefnos(id) ?? [];
  }

  /** 构件 refno → 显隐 / 隔离作用的场景 refno：+ 所属 BRAN 的整体（见 `collectSceneRefnos`）；构件行和厂房/楼层容器行不扩。不再取数。 */
  function sceneRefnosFor(nodeId: string, refnos: string[]): string[] {
    const node = nodesById.value[nodeId];
    if (!node || node.kind === 'element' || isGroupContainerKind(node.kind)) return refnos;
    const companions = sceneCompanions(refnos, branUnitRefnosUnder(nodeId, nodesById.value));
    if (companions.length === 0) return refnos;
    const seen = new Set(refnos);
    const out = refnos.slice();
    for (const refno of companions) {
      if (!refno || seen.has(refno)) continue;
      seen.add(refno);
      out.push(refno);
    }
    return out;
  }

  /**
   * 显隐 / 隔离作用的场景 refno：节点下的构件 + 它们所属 BRAN 的整体（直管挂在 BRAN 自己的 refno 上，`deliveryUnitScene.ts`）。
   * 构件行不扩（一个管件就是一个管件，E3D 口径）；「加载模型」不用它——加载链本来就按生成根把整条 BRAN 装进来。
   */
  async function collectSceneRefnos(nodeId: string): Promise<string[]> {
    const refnos = await completeRefnos(nodeId);
    return refnos ? sceneRefnosFor(nodeId, refnos) : [];
  }

  function hasChildren(node: RoomTreeNode): boolean {
    if (node.kind === 'building' || node.kind === 'floor') return node.childrenIds.length > 0;
    if (node.kind === 'element' || node.kind === 'tube') return false;
    if (node.kind === 'room') return node.count === null || node.count > 0 || node.childrenIds.length > 0;
    if (node.childrenIds.length > 0) return true;
    return !node.leavesInline && (node.count ?? 0) > 0;
  }

  function isRowExpanded(id: string): boolean {
    if (hasAutoExpandFilter.value && isGroupContainerKind(nodesById.value[id]?.kind)) {
      return !searchCollapsedIds.value.has(id);
    }
    return expandedIds.value.has(id);
  }

  const flatRows = computed<FlatRow[]>(() => {
    const nodes = nodesById.value;
    const out: FlatRow[] = [];
    const build = (id: string, depth: number) => {
      const node = nodes[id];
      if (!node) return;
      out.push({
        id: node.id,
        ...(node.refno ? { refno: node.refno } : {}),
        name: node.name,
        type: node.type,
        depth,
        hasChildren: hasChildren(node),
      });
      if (!isRowExpanded(id)) return;
      for (const child of node.childrenIds) build(child, depth + 1);
    };
    for (const rootId of filteredHierarchy.value.rootIds) build(rootId, 0);
    return out;
  });

  function toggleExpand(id: string) {
    const node = nodesById.value[id];
    if (hasAutoExpandFilter.value && isGroupContainerKind(node?.kind)) {
      const next = new Set(searchCollapsedIds.value);
      if (next.has(id)) next.delete(id); else next.add(id);
      searchCollapsedIds.value = next;
      return;
    }
    const set = new Set(expandedIds.value);
    if (set.has(id)) {
      set.delete(id);
      expandedIds.value = set;
      return;
    }
    set.add(id);
    expandedIds.value = set;
    if (!node) return;
    if (node.kind === 'room') {
      void ensureRoomTree(node.roomRefno);
    } else if ((node.kind === 'unit' || node.kind === 'otherNoun') && !node.leavesInline) {
      void ensureLeaves(id);
    }
  }

  function setCheckStateDeep(id: string, state: CheckState) {
    const nodes = nodesById.value;
    const checks = checkStateById.value;
    const stack = [id];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      checks.set(cur, state);
      const node = nodes[cur];
      if (!node) continue;
      for (const child of node.childrenIds) stack.push(child);
    }
  }

  /** 直段行的身份键（`tubeKey(所属 BRAN, 段)`，与场景对象索引 / 抽屉同一个键）；不是直段行回 null。 */
  function tubeKeyOfNode(node: RoomTreeNode | undefined): string | null {
    return node?.kind === 'tube' && node.tube ? tubeKey(node.tube.unitRefno, node.tube.tube) : null;
  }

  /**
   * 一个节点的勾选状态：直段行先看对象级覆盖（在抽屉里被单独藏起来的段这里也画成暗眼睛，两棵树同一份真相），
   * 再看勾选表（单元级动作整枝改下来的）；其它节点只看勾选表，缺省 checked。
   */
  function checkStateOf(id: string, checks: Map<string, CheckState>): CheckState {
    const key = tubeKeyOfNode(nodesById.value[id]);
    if (key && tubeSegmentHidden(key)) return 'unchecked';
    return checks.get(id) ?? 'checked';
  }

  function recomputeParents(id: string) {
    const nodes = nodesById.value;
    const checks = checkStateById.value;
    for (const parentId of ancestorsOf(id, nodes).reverse()) {
      const parent = nodes[parentId];
      if (!parent || isGroupContainerKind(parent.kind)) break;
      let checked = 0;
      let unchecked = 0;
      let indeterminate = false;
      for (const child of parent.childrenIds) {
        const state = checkStateOf(child, checks);
        if (state === 'indeterminate') { indeterminate = true; break; }
        if (state === 'checked') checked++; else unchecked++;
      }
      checks.set(parentId, indeterminate ? 'indeterminate' : unchecked === 0 ? 'checked' : checked === 0 ? 'unchecked' : 'indeterminate');
    }
    checkStateById.value = new Map(checks);
  }

  /**
   * 「显示」＝加载对应模型（2026-10-15）：eye 点亮时把节点下的构件模型经 `showModels`（ViewerPanel 加载链，按生成根走、
   * BRAN 的直管跟整条 BRAN 一起进）真正装进场景；可见态先写进 compat scene，实例到位由 `__dtxAfterInstancesLoaded` 回放。
   * 后台跑、失败弹 toast，不阻塞 eye 点亮；「隐藏」不触发加载。
   */
  async function loadModelsOnShow(refnos: string[]) {
    try {
      const result = await showModels(refnos);
      if (result.error) {
        emitToast({ message: result.error, level: 'error' });
      } else if (result.fail.length > 0) {
        emitToast({ message: `${result.ok.length} 个已加载，${result.fail.length} 个失败：${result.fail[0]?.error ?? ''}`, level: 'warning' });
      }
    } catch (error) {
      console.warn('[room-tree] eye 显示加载模型失败:', error);
    }
  }

  /**
   * 眼睛：节点下全部构件显 / 隐（房间根没展开过先取它的树才知道动谁；未内联的先补；单元级及以上连所属 BRAN 的直段一起），
   * 勾选状态整枝改、父链重算；点「显示」再后台把节点下的模型装进场景（`loadModelsOnShow`）。
   * 直段行（逐段眼睛，方案 B T4）：只动场景里**那一段**直管对象（`DtxCompatScene.setTubeSegmentsVisible`，对象级、不进 refno
   * 状态表），所属 BRAN 的 refno 级动作一来整条覆盖；对象还没装进场景就什么都不做、回 `'tube-not-loaded'`（调用方提示先加载）。
   */
  async function setVisible(id: string, visible: boolean): Promise<RoomTreeSetVisibleResult> {
    const node = nodesById.value[id];
    if (isGroupContainerKind(node?.kind)) return 'applied';
    const key = tubeKeyOfNode(node);
    if (key) {
      const applied = sceneGraph.setTubeSegmentsVisible([key], visible);
      if (applied.length === 0) return 'tube-not-loaded';
      const checks = checkStateById.value;
      checks.set(id, visible ? 'checked' : 'unchecked');
      recomputeParents(id);
      return 'applied';
    }
    const epoch = generation;
    const refnos = await completeRefnos(id);
    if (!refnos || epoch !== generation) return 'incomplete';
    const sceneRefnos = sceneRefnosFor(id, refnos);
    if (sceneRefnos.length > 0) sceneGraph.setVisible(sceneRefnos, visible);
    setCheckStateDeep(id, visible ? 'checked' : 'unchecked');
    recomputeParents(id);
    if (visible && refnos.length > 0) void loadModelsOnShow(refnos);
    return 'applied';
  }

  function getCheckState(id: string): CheckState {
    // 失败没有改变场景。保留已知的可见性，但不能把默认勾选当作整房已经成功。
    if (errorById.value.has(id) && !nodesById.value[id]?.leavesInline) return 'indeterminate';
    return checkStateOf(id, checkStateById.value);
  }

  /** 直段行的对象是否已在场景里（眼睛可点）；不是直段行回 false。 */
  function isTubeSegmentLoaded(id: string): boolean {
    const key = tubeKeyOfNode(nodesById.value[id]);
    return key ? tubeSegmentLoaded(key) : false;
  }

  function isNodeLoading(id: string): boolean {
    return loadingCounts.value.has(id);
  }

  function nodeError(id: string): string | null {
    return errorById.value.get(id) ?? null;
  }

  function syncSceneSelection() {
    const viewer = viewerRef.value;
    if (!viewer) return;
    const previous = viewer.scene.selectedObjectIds;
    if (previous && previous.length > 0) viewer.scene.setObjectsSelected(previous, false);
    const union = new Set<string>();
    for (const id of selectedIds.value) {
      if (isGroupContainerKind(nodesById.value[id]?.kind)) continue;
      for (const refno of refnosUnder(id, nodesById.value)) union.add(refno);
      // 直段行：高亮它所属的 BRAN（直管挂在 BRAN 自己的 refno 上，场景里那个键就是它的直管）
      const tube = nodesById.value[id]?.tube;
      if (tube) union.add(tube.unitRefno);
    }
    if (union.size > 0) sceneGraph.setSelected(Array.from(union), true);
  }

  /**
   * 行选中（单击 / Ctrl 多选 / Shift 连选，与 PDMS 树同手势）。回这次选中里唯一的场景键（单元 / 构件行的 refno；
   * 直段行回它所属 BRAN 的 refno，D5 (i)「点行 = 选中所属 BRAN」），调用方拿它设全局选中（属性面板跟着切）；选了分组节点或多行回 null。
   */
  function selectByRowIndex(index: number, ev: MouseEvent): string | null {
    const rows = flatRows.value;
    const id = rows[index]?.id;
    if (!id) return null;
    const metaKey = ev.metaKey || ev.ctrlKey;
    if (ev.shiftKey && lastAnchorIndex.value !== null) {
      const start = Math.min(lastAnchorIndex.value, index);
      const end = Math.max(lastAnchorIndex.value, index);
      const next = new Set(selectedIds.value);
      for (const row of rows.slice(start, end + 1)) next.add(row.id);
      selectedIds.value = next;
    } else if (metaKey) {
      const next = new Set(selectedIds.value);
      if (next.has(id)) next.delete(id); else next.add(id);
      selectedIds.value = next;
      lastAnchorIndex.value = index;
    } else {
      selectedIds.value = new Set([id]);
      lastAnchorIndex.value = index;
    }
    syncSceneSelection();
    if (selectedIds.value.size !== 1) return null;
    const only = nodesById.value[Array.from(selectedIds.value)[0]!];
    if (!only) return null;
    if (only.kind === 'tube') return only.tube?.unitRefno ?? null;
    return (only.kind === 'element' || only.kind === 'unit') && only.refno ? only.refno : null;
  }

  function isRowSelected(id: string): boolean {
    return selectedIds.value.has(id);
  }

  /**
   * 飞到节点下已加载几何的构件的并集盒；一个都没加载就回 false（调用方提示先加载）。
   * 直段行按服务端给的直段世界盒（mm → 场景坐标）飞，不要求加载。
   */
  async function flyTo(id: string): Promise<boolean> {
    if (isGroupContainerKind(nodesById.value[id]?.kind)) return false;
    const viewer = viewerRef.value;
    if (!viewer) return false;
    const tube = nodesById.value[id]?.tube;
    if (tube) {
      const { min, max } = tube.tube.aabb ?? {};
      if (!min || !max) return false;
      const aabb6: Aabb6 = [min[0], min[1], min[2], max[0], max[1], max[2]];
      if (!aabb6.every((value) => Number.isFinite(value))) return false;
      beginCameraIntent();
      viewer.cameraFlight.flyTo({ aabb: resolveSceneWorldTransform(viewer as unknown as Parameters<typeof resolveSceneWorldTransform>[0]).aabbToScene(aabb6) });
      return true;
    }
    // 房间树里 SITE / ZONE / 房间这些范围根自己往往没几何：先补齐叶子，再走统一的子树范围解析
    // （`resolveFocusScope` 第二档是本地索引的 `getSubtreeAABB`，不需要网络）。
    const epoch = generation;
    const refnos = await completeRefnos(id);
    if (!refnos || epoch !== generation) return false;
    const result = await flyToScope(viewer, {
      refnos: refnos.filter((refno) => !!viewer.scene.objects[refno]),
      scopeRefnos: [id],
      source: 'room',
    });
    return result.ok;
  }

  /**
   * 隔离（其余 XRAY）：
   * - 房间根节点且在册清单带 `panel_refnos` 时，进入完整「房间视图」（半透明房间体 + 穿墙直段截断 + 洋红断口 + HUD 横幅）；
   * - 其余层级节点或旧清单无 `panel_refnos` 时，沿用 `collectSceneRefnos` 隔离，单元级及以上连所属 BRAN 的直段一起留实体。
   */
  async function isolateXray(id: string): Promise<void> {
    const node = nodesById.value[id];
    if (isGroupContainerKind(node?.kind)) return;
    const epoch = generation;
    const memberRefnos = await completeRefnos(id);
    if (!memberRefnos || epoch !== generation) return;
    if (node?.kind === 'room') {
      const roomOption = roots.value.find((r) => r.refno === node.roomRefno);
      const panelRefnos = await resolveRoomPanelRefnosWithFallback(node.roomRefno, roomOption);
      if (epoch !== generation) return;
      if (panelRefnos.length > 0) {
        const tubeCarriers = branUnitRefnosUnder(id, nodesById.value);
        await enterRoomView({
          roomRefno: node.roomRefno,
          roomNum: roomOption?.room_num || node.name,
          roomName: roomOption?.name ?? null,
          panelRefnos,
          memberRefnos,
          tubeCarriers,
          viewer: viewerRef.value,
          loadModels: showModels,
          companionsOf: (members, units) => sceneCompanions([...members], [...units]),
        });
        return;
      }
    }
    exitRoomView({ keepIsolation: true });
    sceneGraph.isolate(sceneRefnosFor(id, memberRefnos));
  }

  function clearXray() {
    exitRoomView({ keepIsolation: true });
    sceneGraph.clearIsolation();
  }

  /**
   * 外部选中联动（收口计划 P3-b，D5）：某个 refno（构件或单元，`a_b` / `a/b` 都收）若已在**取过树的房**里，展开到它、单选它，
   * 回它在 `flatRows` 里的下标供滚动；优先当前已展开的房。**不**为了它去拉没展开的房（那要先问归属再拉整树），也不碰场景选中
   * （选中本来就从场景 / 别的面板来）。找不到回 null。
   */
  function revealRefno(refno: string): { id: string; index: number } | null {
    const key = toRefnoKey(refno);
    const nodes = nodesById.value;
    let hit: RoomTreeNode | null = null;
    for (const node of Object.values(nodes)) {
      if ((node.kind !== 'element' && node.kind !== 'unit') || node.refno !== key) continue;
      if (!detailsByRoom.get(node.roomRefno)?.tree) continue;
      if (!hit || (expandedIds.value.has(roomNodeId(node.roomRefno)) && !expandedIds.value.has(roomNodeId(hit.roomRefno)))) hit = node;
    }
    if (!hit) return null;
    const expanded = new Set(expandedIds.value);
    const added: string[] = [];
    for (const ancestor of ancestorsOf(hit.id, nodes)) {
      expanded.add(ancestor);
      added.push(ancestor);
    }
    const root = roots.value.find((room) => room.refno === hit!.roomRefno);
    if (root) {
      const group = parseRoomNumGroup(root.room_num);
      const bId = buildingNodeId(group.building);
      const fId = floorNodeId(group.building, group.floor);
      expanded.add(bId);
      expanded.add(fId);
      added.push(bId, fId);
    }
    if (searchCollapsedIds.value.size > 0) {
      const nextSearchCollapsed = new Set(searchCollapsedIds.value);
      let changed = false;
      for (const id of added) {
        if (nextSearchCollapsed.delete(id)) changed = true;
      }
      if (changed) searchCollapsedIds.value = nextSearchCollapsed;
    }
    expandedIds.value = expanded;
    selectedIds.value = new Set([hit.id]);
    const index = flatRows.value.findIndex((row) => row.id === hit!.id);
    lastAnchorIndex.value = index >= 0 ? index : null;
    return { id: hit.id, index };
  }

  /**
   * 「在『房间』页签中查看全部」（关联房间浮窗 → 这间房，2026-10-16）：定位到一间房根——没在册清单里
   * 取过就先取、被过滤词挡住就清过滤、取它的层级树并展开到第一级（成员全量就在树里）、单选它，
   * 回它在 `flatRows` 里的下标供滚动。取树失败回 null（原因已按 `setError` 挂在房间根上）。
   */
  async function revealRoom(roomRefno: string): Promise<{ id: string; index: number } | null> {
    const epoch = generation;
    const key = toRefnoKey(roomRefno);
    if (rootsStatus.value.status !== 'ready') await loadRoots();
    if (epoch !== generation) return null;
    const target = roots.value.find((room) => room.refno === key);
    if (!target) return null;
    // 过滤条件把这间房挡掉时 flatRows 里根本没有行：定位前清掉，比暗中放宽过滤好懂
    if (!filteredRoots.value.some((room) => room.refno === key)) {
      filterText.value = '';
      buildingFilter.value = null;
      floorFilter.value = null;
      if (isRoomEmpty(target)) hideEmpty.value = false;
      searchCollapsedIds.value = new Set();
    }
    const ok = await ensureRoomTree(key);
    if (epoch !== generation) return null;
    const id = roomNodeId(key);
    const group = parseRoomNumGroup(target.room_num);
    const expanded = new Set(expandedIds.value);
    const bId = buildingNodeId(group.building);
    const fId = floorNodeId(group.building, group.floor);
    expanded.add(bId);
    expanded.add(fId);
    if (searchCollapsedIds.value.size > 0) {
      const nextSearchCollapsed = new Set(searchCollapsedIds.value);
      const deletedBuilding = nextSearchCollapsed.delete(bId);
      const deletedFloor = nextSearchCollapsed.delete(fId);
      if (deletedBuilding || deletedFloor) searchCollapsedIds.value = nextSearchCollapsed;
    }
    expanded.add(id);
    expandedIds.value = expanded;
    selectedIds.value = new Set([id]);
    const index = flatRows.value.findIndex((row) => row.id === id);
    lastAnchorIndex.value = index >= 0 ? index : null;
    return ok ? { id, index } : null;
  }

  /** 某构件 refno 所在的房间根 id（同一构件可能在多间房下——按节点表里出现的全部房间）。 */
  function roomIdsOfRefno(refno: string): string[] {
    const out: string[] = [];
    for (const node of Object.values(nodesById.value)) {
      if (node.kind === 'element' && node.refno === refno) {
        const root = roomRefnoOfNodeId(node.id);
        if (root) out.push(roomNodeId(root));
      }
    }
    return out;
  }

  function reset() {
    rootsSeq++;
    roots.value = [];
    rootsStatus.value = { status: 'idle', reason: null, total: 0 };
    definitionVersion = undefined;
    invalidateRoomDetails();
  }

  function invalidateRoomDetails() {
    roomNodesById.value = {};
    generation++;
    for (const details of detailsByRoom.values()) details.invalidate(new Error('房间树已重置'));
    detailsByRoom.clear();
    loadingCounts.value.clear();
    errorById.value = new Map();
    expandedIds.value = new Set();
    searchCollapsedIds.value = new Set();
    selectedIds.value = new Set();
    lastAnchorIndex.value = null;
    checkStateById.value = new Map();
  }

  return {
    roots,
    rootsStatus,
    filterText,
    hideEmpty,
    buildingFilter,
    floorFilter,
    availableBuildings,
    availableFloors,
    hasActiveFilters,
    filteredRoots,
    hasGroupedRooms,
    nodesById,
    expandedIds,
    selectedIds,
    flatRows,
    loadRoots,
    setFilter,
    setHideEmpty,
    setBuildingFilter,
    setFloorFilter,
    clearFilters,
    isRowExpanded,
    toggleExpand,
    ensureRoomTree,
    ensureLeaves,
    collectRefnos,
    collectSceneRefnos,
    setVisible,
    getCheckState,
    isTubeSegmentLoaded,
    isNodeLoading,
    nodeError,
    selectByRowIndex,
    isRowSelected,
    flyTo,
    isolateXray,
    clearXray,
    revealRefno,
    revealRoom,
    roomIdsOfRefno,
    isRoomNodeId,
    reset,
  };
}

export type RoomTreeStore = ReturnType<typeof useRoomTree>;
