/**
 * 模型数据源端口（plan `docs/plans/2026-09-06-gen-model-v1-tree-and-viewer-adapter-plan.md` §5 / P1-3）。
 *
 * 模型树与三维模型两条数据链的取数点，从「直接调某个 API 模块」改成「通过这四个接口」：
 * - `TreeSource`：根 / 子节点 / 祖先链 / 搜索 / 子树 refno 集 / 可见实例集（`usePdmsOwnerTree` 的 7 处取数）；
 * - `ModelRecordSource`：`refno → InstanceEntry[]`（`useDbnoInstancesDtxLoader` 喂给 DTX 层的形状）；
 * - `MeshSource`：`geo_hash → GLB URL`（`ensureGeometryForGeoHash` 的 URL 模板）；
 * - `AttributeSource`：属性面板 / BRAN-HANG 规则要的 `uiAttr` / `typeInfo`；
 * - `KeypointSource`：测量捕捉的 P-Point / 基本体关键点（2026-09-12 加入）；
 * - `SpatialSource`：抽屉「范围 / 距离查询」的邻近查询（2026-09-13 加入，见下）；
 * - `ModelVersionSource`：版本对比的「模型版本」列表 / 几何（2026-09-18 加入，ADR 0065；legacy 侧同日退役，只剩退役提示）。
 *
 * 接口形状沿用 legacy 时代的函数形状（`NodeResponse` / `ChildrenResponse` / `Map<string, InstanceEntry[]>` …），
 * `genModelV1` 适配器负责把 `EleTreeNode` / `GeomInstQuery` 映射成这些形状（P2 / P3）。
 * legacy 适配器（旧后端 `:3100` + parquet / DuckDB-WASM）已于 2026-09-20 退役，只剩 gen-model-v1 一种源。
 *
 * 这里只有类型，没有运行时代码。
 */
import type {
  AncestorsResponse,
  ChildrenResponse,
  NodeResponse,
  SearchRequest,
  SearchResponse,
  SubtreeRefnosResponse,
  VisibleInstsResponse,
} from '@/api/genModelE3dTypes';
import type {
  PdmsTypeInfoResponse,
  PdmsUiAttrResponse,
  PtsetChildrenResponse,
  PtsetResponse,
} from '@/api/genModelPdmsAttrApi';
import type {
  NegativeNounsResult,
  SpatialNearbyParams,
  SpatialNearbyRefnosResult,
  SpatialNearbyResult,
  SpatialRoomsResult,
  SpatialTreeRead,
  SpatialTreeResult,
} from '@/api/genModelSpatialApi';
import type { InstanceEntry } from '@/utils/instances/instanceManifest';

/** 运行时类在 `modelVersionErrors.ts`（本文件只放类型），这里只做类型转出。 */
export type { HistoryQueryError, HistoryQueryErrorCode } from './modelVersionErrors';

/**
 * 数据源种类。只剩 `gen-model-v1`（gen-model `/api/v1`）：`legacy`（旧后端 `:3100` + parquet / DuckDB-WASM）
 * 2026-09-20 随生产切换退役，`?model_source=` / `VITE_MODEL_SOURCE` 开关一并删除。
 */
export type ModelSourceKind = 'gen-model-v1';

export const MODEL_SOURCE_KINDS: readonly ModelSourceKind[] = ['gen-model-v1'];

/** 缺省（也是唯一）数据源。2026-09-09 翻到 `gen-model-v1`，2026-09-20 legacy 退役后不再有第二个值。 */
export const DEFAULT_MODEL_SOURCE_KIND: ModelSourceKind = 'gen-model-v1';

/**
 * 测量捕捉的基本体 / PLINE 语义关键点候选（世界坐标 mm，已按 world_transform × geo_local 折叠）。
 * 原先定义在 legacy 的 parquet loader 里（`primitive_keypoints.parquet` 的行形状），2026-09-20 随 legacy 退役挪到端口：
 * gen-model-v1 的 `element/plines` 起 / 终点也按这个形状给（`keypointSource.ts`），测量工具只认这一种。
 */
export type PrimitiveKeyPointCandidate = {
  id: string;
  refno: string;
  objectId: string;
  geoHash: string;
  geoIndex: number;
  keypointIndex: number;
  kind: string;
  source: string;
  label?: string;
  local: [number, number, number];
  world: [number, number, number];
  hasDir: boolean;
  dir: [number, number, number] | null;
  /**
   * PLINE 端点（`kind` `pline_start` / `pline_end`）：E3D `PLSTCUT / PLENCUT`——这一端按 `DRNS / DRNE`
   * 斜切后的位置（世界系，同 `world`）；平头端面没有。Pick Settings「Pline End Position = Cut」时用它当端点。
   */
  plineCut?: [number, number, number] | null;
  circle?: {
    center: [number, number, number];
    rim: [number, number, number];
    normal: [number, number, number];
  };
  arc?: {
    center: [number, number, number];
    rim: [number, number, number];
    normal: [number, number, number];
  };
};

export type SubtreeRefnosParams = {
  includeSelf?: boolean;
  maxDepth?: number;
  limit?: number;
};

/** 按祖先查记录时读到的一页里的一条记录。端口只露显示流程要的那一格：这条记录用到哪些网格（`geo_hash`）。 */
export type RecordPageItem = {
  insts?: readonly { geo_hash?: string | null }[] | null;
};

export type VisibleInstsOptions = {
  /**
   * 这次查询每读到一页记录回调一次，交的是这一页的记录；显示流程用它在下一页回来之前先取这一页的网格。
   * 只有这次查询自己读到的页：同时在查的别的节点各有各的回调，互不相干（#165）。结果来自缓存、没有发请求时不回调；
   * 回调抛错不影响查询。
   */
  onRecordPage?: (items: readonly RecordPageItem[]) => void;
};

/** 模型树取数。refno 一律本仓内部键 `dbno_seqno`（`a_b`），转换由适配器负责。 */
export type TreeSource = {
  /** 单根。gen-model 没有单一 WORL，适配器合成虚拟根（D4-A）。 */
  worldRoot(): Promise<NodeResponse>;
  /**
   * 「分组」分区的根（GPWL 挂在它下面，D5-b）。`node: null` = 没有这个分区（项目里没有分组 / 服务端不支持）；
   * 不支持分组的数据源不实现。
   */
  groupRoot?(): Promise<NodeResponse>;
  /**
   * 清掉适配器里「根名单」一类的短缓存，下一次取到的是此刻的（「取最新」重取根那一层之前调）。
   * 没有这类缓存的数据源不实现。
   */
  invalidate?(): void;
  node(refno: string): Promise<NodeResponse>;
  /** 直接成员，按存储顺序；`limit` 由适配器自己截（gen-model 服务端不截断）。 */
  children(refno: string, limit?: number, signal?: AbortSignal): Promise<ChildrenResponse>;
  /** 祖先链；现有定位算法已声明不依赖顺序，只要求 `a_b` 归一。 */
  ancestors(refno: string): Promise<AncestorsResponse>;
  search(req: SearchRequest): Promise<SearchResponse>;
  /** 当前工程里出现过的全部类型（noun）与元素数，供类型筛选下拉；取不到的数据源不实现。 */
  nouns?(): Promise<{ noun: string; count: number }[]>;
  /** 子树 refno 集；gen-model 源下改为「有几何的构件集 ∪ BFS children」（plan §3）。 */
  subtreeRefnos(refno: string, params?: SubtreeRefnosParams): Promise<SubtreeRefnosResponse>;
  /** 有几何的叶子 refno；gen-model 源下 = 以节点为祖先查 `model/records`，不生成（ADR 0069）。 */
  visibleInsts(refno: string, options?: VisibleInstsOptions): Promise<VisibleInstsResponse>;
};

/** `queryInstanceEntriesByRefnos` 现有 options 的子集。 */
export type InstanceEntryQueryOptions = {
  debug?: boolean;
  forceRefresh?: boolean;
  includeOwnedTubings?: boolean;
  /** 调用方声明这批 refno 所属的最小交付单元根；两个适配器目前都不校验，透传保留（plan 2026-09-18 §7.2 第 2 组）。 */
  expectedRootRefno?: string;
};

/** 几何实例取数：`dbno` 是 DTX 缓存 / 可见性 / 选中的分桶键（D3），gen-model 源下由 `ref0s` 表解出。 */
export type ModelRecordSource = {
  instanceEntriesByRefnos(
    dbno: number,
    refnos: string[],
    options?: InstanceEntryQueryOptions,
  ): Promise<Map<string, InstanceEntry[]>>;
};

/** 打包取一个原网格的结局（`MeshSource.batch`）。 */
export type MeshBatchResult =
  /** 拿到了：`.mesh` 的原样字节，与 `meshUrl` 那条路的响应体相同 */
  | { kind: 'mesh'; data: ArrayBuffer }
  /** 源里没有这个网格（同 `meshUrl` 的 404） */
  | { kind: 'missing' }
  /** 这个键请按 `meshUrl` 逐个取（这条路此刻不可用，或这一次没读出来）；`reason` 只给日志看 */
  | { kind: 'single'; reason: string };

/** 网格 URL 模板。`1/2/3`、`tubi_*`、`t_*` 由调用方本地造几何，不会走到这里。 */
export type MeshSource = {
  /** `lodAssetKey`：legacy 的 LOD 档位（`L1`…）；gen-model 只有一档，适配器忽略它。 */
  meshUrl(geoHash: string, lodAssetKey: string): string;
  /** 显示用粗网格（L1）的 URL；源不提供粗网格时不实现。 */
  lod1MeshUrl?(geoHash: string): string;
  /**
   * 原网格的打包取（gen-model-v1 `POST /api/v1/meshes/batch`）：调用方一个键一个键地要，源自己攒批、限并发。
   * 源不提供就不实现。实现了也可能此刻不可用（旧后端没有这条路由）：`available()` 为假时调用方照旧按 `meshUrl` 逐个取；
   * 为真时 `request` 的结果里仍可能有 `single`，那个键退回 `meshUrl`。只给原网格，粗网格仍走 `lod1MeshUrl`。
   */
  batch?: {
    available(): boolean;
    /**
     * `signal`（加载中可以停）：abort 之后还没发出去、也没有别人在等的键不再发，回 `{ kind: 'single', reason: 'cancelled' }`；
     * 调用方看 `signal.aborted` 收手，不要把它当成「退回逐个取」。
     */
    request(geoHash: string, options?: { signal?: AbortSignal }): Promise<MeshBatchResult>;
  };
};

/** 属性面板与类型查询。 */
export type AttributeSource = {
  uiAttr(refno: string): Promise<PdmsUiAttrResponse>;
  typeInfo(refno: string): Promise<PdmsTypeInfoResponse>;
};

export type KeypointQueryOptions = {
  forceRefresh?: boolean;
};

/**
 * SCTN 名下把 p-line 分段的成员（E3D Pick Settings「Significant Snap Points」：`EDGPLINE.snapLine` 收的
 * FITT / SJOI / SUBJ / SNOD）。`world` 与 `PrimitiveKeyPointCandidate.world` 同一坐标系（世界系 mm），
 * 测量工具按 E3D `LINE.near` 把它投到同一构件的每条 p-line 上。
 */
export type PlineSnapPointCandidate = {
  refno: string;
  /** `FITT` / `SJOI` / `SUBJ` / `SNOD` */
  noun: string;
  kind: 'fitting' | 'joint' | 'node';
  /** 沿轴离 `POSS` 的距离（mm） */
  zdis: number;
  world: [number, number, number];
  /** 例如 `SNOD 24381/177316` */
  label: string;
};

/** `primitiveKeypoints` 的结果：候选与「为什么少 / 没有」的原因并列，由测量工具决定怎么提示。 */
export type PrimitiveKeypointsResult = {
  items: PrimitiveKeyPointCandidate[];
  /** 每条来源各自的失败原因（parquet 表缺、接口不支持…）；有候选时也可能非空（部分来源失败） */
  errors: string[];
  /** 与 PLINE 候选同一构件的 Significant Snap 分段点（只有 gen-model-v1 的 SCTN 给；legacy 与 GENSEC 没有） */
  plineSnapPoints?: PlineSnapPointCandidate[];
  /** 读取版本令牌 `dbnum:sesno`（gen-model #62）；没有为 null */
  sourceVersionKey?: string | null;
};

/**
 * 隐式管身（TUBI）端点候选（gen-model #62，`element/ptset?include_tubi_endpoints`）：`items[].id` 就是服务端的
 * `point_id`（`TUBI:<A~B>:ARRIVE|LEAVE`），跨会话稳定，可直接当尺寸锚点的 `candidateId` 重绑定。
 */
export type TubiEndpointsResult = {
  items: PrimitiveKeyPointCandidate[];
  errors: string[];
  /** 管身所属 BRAN（`a_b`）；请求的构件不在 BRAN 下时为 null */
  ownerRefno: string | null;
  sourceVersionKey: string | null;
};

/**
 * 测量捕捉的关键点取数（2026-09-12 起随 gen-model-v1 加入端口）。
 *
 * 返回形状**故意等于**旧后端 `/api/pdms/ptset` 的契约（`PtsetResponse` / `PtsetChildrenResponse`）：
 * `usePtsetSnap`、`usePtsetVisualizationThree`、`ptsetTransform` 全按它换算，两种源下测量工具一行不改。
 * - `legacy`：`ptsets.parquet` 优先、`:3100 /api/pdms/ptset` 兜底（`usePtsetRuntimeLookup` 原样）；
 *   基本体 / PLINE 关键点读 `primitive_keypoints.parquet` + 语义捕捉点表。
 * - `gen-model-v1`：`POST /api/v1/element/ptset`（直读 dabacon 的目录 P 点集，mm + 列主序世界矩阵）；
 *   成员点集用 `include_members`；PLINE 关键点走 `POST /api/v1/element/plines`（SCTN / GENSEC 的目录 p-line
 *   起 / 终点，世界系 mm，2026-09-14 起）；基本体显著点不给（E3D Element × Snap 回落元素原点，d-336）。
 */
export type KeypointSource = {
  /** 单构件 P-Point（E3D PTSET）。`dbno` 是 legacy parquet 分桶键，v1 源不需要。 */
  ptset(dbno: number, refno: string, options?: KeypointQueryOptions): Promise<PtsetResponse>;
  /** 直属成员的 P-Point（BRAN / EQUI 这类容器自身没有 P-Point 时悬停显示的是成员的点）。 */
  memberPtsets(dbno: number, ownerRefno: string, options?: KeypointQueryOptions): Promise<PtsetChildrenResponse>;
  /** 基本体 / PLINE 语义关键点候选（世界坐标已按 world_transform × geo_local 折叠）。 */
  primitiveKeypoints(dbno: number, refno: string, options?: KeypointQueryOptions): Promise<PrimitiveKeypointsResult>;
  /** BRAN → 它的全部管身端点；BRAN 直属成员 → 与它相接的管身端点。legacy 源没有。 */
  tubiEndpoints?(dbno: number, refno: string, options?: KeypointQueryOptions): Promise<TubiEndpointsResult>;
};

/** 空间查询源在两种后端下的能力差异，抽屉据此增减 UI。 */
export type SpatialSourceCapabilities = {
  /**
   * 结果带专业（`spec_value`）维度：legacy 有；gen-model-v1 自 2026-09-20 起也有（ADR 0067：服务端按属主链上 SITE 名的
   * 关键字派生，与 legacy 同一规则），此前 plan 2026-09-13 §5-1「v1 隐藏专业维度」作废。
   */
  readonly specValues: boolean;
  /**
   * 认不认 `rooms` 过滤、有没有 `rooms()` 清单（ADR 0067）：gen-model-v1 有（`/api/v1/spatial/rooms` + `nearby?rooms=`），
   * legacy 没有。这是「源会不会」；服务端此刻「能不能」（开关关 / 模型未就绪）看 `rooms()` 回来的 `status`。
   */
  readonly rooms: boolean;
  /**
   * `nearby / nearbyRefnos` 认不认 `source_mode: 'bran_centerline'`（沿 BRAN 真实中心线走廊量距）：
   * gen-model-v1 从模型中提取 BRAN 中心线。
   */
  readonly branCenterline: boolean;
  /**
   * 服务端关键字匹不匹配构件**名称**：legacy 的 `/api/sqlite-spatial/*` 按 refno / noun / name 匹配；
   * gen-model-v1 只按 refno / noun（全集匹配名称要对全部候选读记录，大半径下会拖成秒级），抽屉据此切关键字文案。
   */
  readonly keywordMatchesName: boolean;
  /**
   * 服务端 `sort=name` 是不是真按名称排整个命中集合：legacy 是；gen-model-v1 只为本页补名字，全集按 noun / refno
   * 作近似序（spec §4.13：名称要回元素记录读 `NAME`，对全部候选做会拖成秒级），抽屉据此在「按名称」下给提示。
   */
  readonly nameSortExact: boolean;
  /**
   * 有没有房间层级树（ADR 0068）：gen-model-v1 有（`nearby/tree`，由命中构件自动归房），legacy 没有。
   * 未指定房间时保留全部命中，未归属构件单独分组。
   */
  readonly tree: boolean;
};

/**
 * 抽屉「范围查询 / 距离查询」的邻近查询取数（plan `docs/plans/2026-09-13-spatial-range-query-gen-model-v1-memory-tree-plan.md`
 * §3.4，P2 起随 gen-model-v1 加入端口）。
 *
 * 三个方法的形状**故意等于**`genModelSpatialApi.ts` 现有的 `queryNearbySpatial` / `queryNearbyRefnos` / `fetchNegativeNouns`，
 * `useSpatialQuery` 的合并 / 翻页 / 全部显示 / 隔离语义一行不改：
 * - `legacy`：零逻辑委托旧后端 `/api/sqlite-spatial/{nearby, nearby/refnos, negative-nouns}`；
 * - `gen-model-v1`：`GET /api/v1/spatial/{nearby, nearby/refnos, negative-nouns}`，候选来自服务进程内的 `GLOBAL_AABB_TREE`
 *   （只含已生成过模型的构件），refno 归一 `a_b`、`spec_value` 缺省 0、`groups` 直接透传 dbnum 分组（P3）。
 * 参数里 `refno` 与 `x,y,z` 二选一由调用方保证；`page / per_page` 对 `nearbyRefnos` 无意义，适配器负责忽略。
 */
export type SpatialRoomsRequestOptions = {
  memberCounts?: boolean;
};

export type SpatialSource = {
  /** 按 refno 或点 + 半径查周边构件，服务端分页前排序 / 过滤；`filter_options` / `groups` 是全集口径。 */
  nearby(params: SpatialNearbyParams): Promise<SpatialNearbyResult>;
  /** 同一组条件下的完整命中 refno 集（不分页）；「全部显示 / 隔离 / 加载全部」按它作用于整个结果集。 */
  nearbyRefnos(params: SpatialNearbyParams): Promise<SpatialNearbyRefnosResult>;
  /** 负实体 noun 全量清单；唯一事实源在服务端（`TOTAL_NEG_NOUN_NAMES`），前端不自带硬编码。 */
  negativeNouns(): Promise<NegativeNounsResult>;
  /**
   * 在册房间清单 + 房间体制此刻的状态（ADR 0067，Q4 / Q5）：抽屉打开时拉一次画可搜索下拉；`status` 不是 `ready` / `degraded`
   * 就整块收起并写 `reason`。不支持房间过滤的源（legacy）回 `{ success: true, status: 'unsupported', rooms: [] }`，不打后端。
   */
  rooms(options?: SpatialRoomsRequestOptions): Promise<SpatialRoomsResult>;
  /**
   * 某构件所在房间的 refno（`a_b`，任一归属、按归属强弱序，去重）。两源都答得出：legacy 走旧后端 `room-tree/ancestors`
   * （房间 = `room-group:` 之前那一级），gen-model-v1 走 `POST /api/v1/query` 的 `e3d.room.lookup`。
   * 「当前选中所在房间」与结果区「房间列表」都吃它；解不出归属回空数组，取数失败才抛。
   */
  roomsOf(refno: string): Promise<string[]>;
  /**
   * 房间层级树（ADR 0068）：同 `nearby` 的一组条件（`rooms` 可选，仅用于显式过滤）由服务端一次折成 房间 → 专业 → 最小交付单元类型 →
   * 单元 → 构件，覆盖全集、不分页、计数按 refno 去重；`page / per_page / sort` 被忽略。叶子超上限时 `leaves_inline=false`，
   * 按单元或构件类型取一组，按场景状态筛选时可按批次取明细。不支持的源（legacy）回 `{ success: false, rooms: [] , error }`，不打后端。
   */
  tree(params: SpatialNearbyParams, only?: SpatialTreeRead): Promise<SpatialTreeResult>;
  /**
   * 一间在册房间的房间层级树（ADR 0068，`GET /api/v1/spatial/rooms/{refno}/tree`，spec §4.13.6）：以房间自身的包围盒为范围、
   * `rooms=` 它自己、不算它自己的面板；响应同 `tree()`，`rooms[]` 恒一条。模型树「房间」页签展开一间房时吃它（plan
   * 2026-09-20-spatial-room-hierarchy-tree §4.5）。房间没生成过面板模型 → `success:false`（`error` 是原因）；房间体制不可用同 `tree()`。
   */
  roomTree(roomRefno: string, options?: SpatialRoomTreeOptions, only?: SpatialTreeRead): Promise<SpatialTreeResult>;
  readonly capabilities: SpatialSourceCapabilities;
};

/** `roomTree()` 的可选过滤：`margin` 是房间盒的外扩量（mm，缺省 0 = 与房间盒相交），其余同 `nearby` 的同名过滤。 */
export type SpatialRoomTreeOptions = {
  signal?: AbortSignal;
  margin?: number;
  nouns?: string[];
  keyword?: string;
  includeNegative?: boolean;
  dbnums?: number[];
  specValues?: number[];
};

/** 一个模型版本对模型的影响；五态词表沿用 ADR 0045（前端与词汇表都在用），gen-model-v1 `model/versions` 按同一词表给。 */
export type ModelVersionImpactKind = 'mesh' | 'placement' | 'delivery' | 'noop' | 'tombstone';

/**
 * 一个「模型版本」（CONTEXT.md「模型版本查看」）：身份 = `(dbnum, unitRefno, sesno)`，其余是展示信息。
 * 由谁、怎么把它算出来（gen-model-v1 历史投影）不进入身份。
 */
export type ModelVersion = {
  dbnum: number;
  /** 最小交付单元根，本仓内部键 `a_b` */
  unitRefno: string;
  unitNoun: string;
  sesno: number;
  /** RFC3339 会话时刻；解不出为 null */
  sessionTime: string | null;
  impactKind: ModelVersionImpactKind;
  /**
   * 「几何相同」承诺键：两个版本的键相等 ⇒ 适配器保证几何逐条相同，调用方可以只加载一次。
   * gen-model-v1 目前不给（undefined）；以后可给 `noop` 版本填上一版的键，同样省一次加载。
   */
  geometryKey?: string;
  /** 适配器私有的取数句柄。调用方不得解读，只在事件里原样携带。 */
  handle?: unknown;
};

/** 一个模型版本的几何：`ModelRecordSource` 同型的实例表 + 有几何的 refno 集。 */
export type ModelVersionGeometry = {
  /** 该版本下单元子树里有几何的 refno（`a_b`）；「已删除单元版本」为空 */
  refnos: string[];
  /** 喂 `geometrySnapshotsFromInstanceEntries` / DTX 层（`instanceEntriesByRefno`）的形状 */
  entries: Map<string, InstanceEntry[]>;
  /**
   * 该版本下已知的直接属主（`a_b → a_b`），给模型树差异模式里「已删除节点回插到原父」用（`TreeDiffModel.ownerRefno`）。
   * gen-model-v1 从历史投影行的 `anc`（自身 → 顶层）拆出来，链上每一级都进表。
   * 尽力而为：查不到的 refno 不在表里，树会回落挂根。
   */
  ownerByRefno?: ReadonlyMap<string, string>;
  /** 适配器私有的取数句柄（gen-model-v1：`snapshot_key`；tombstone / 空几何没有）。调用方不得解读，只原样交回 `attributesAt`。 */
  handle?: unknown;
  /**
   * 几何内容摘要（`g:` + 16 字节 hex，spec `model-version-timeline-scrub`）：两份几何的键相等 ⇒ 几何逐条相同，
   * 拖动浏览据此共享几何、只改角标。`queryHistoryGeometry` 给出；旧路由 `loadVersion` 不给（undefined）。
   */
  geometryKey?: string;
  /** 释放服务端资源：gen-model-v1 = `DELETE /api/v1/model/history/{snapshot_key}`；实时路由无快照，空操作 */
  release(): Promise<void>;
};

export type ModelVersionLoadOptions = {
  signal?: AbortSignal;
};

/**
 * 实时历史几何请求（`GET /api/v1/model/history/geometry`）：按 sesno 或按时刻二选一；时刻由服务端按链序解析成 sesno。
 * `unitRefno` 是本仓内部键 `a_b`。
 */
export type HistoryGeometryRequest = { dbnum: number; unitRefno: string } & ({ sesno: number } | { time: string });

export type HistoryGeometryQueryOptions = {
  manifestRevision?: string;
  signal: AbortSignal;
  /** 已装入帧的 `geometryKey`；服务端摘要相同回 304 → `not-modified` */
  ifNoneMatch?: string;
  /** 前端超时（毫秒），缺省 60 000；超时抛 `HistoryQueryError('CLIENT_TIMEOUT')` */
  timeoutMs?: number;
};

/**
 * 实时历史几何的结果。`not-modified`（304）不带几何：调用方与带同一 `geometryKey` 的已装入帧共享那份；
 * `sesno` / `sessionTime` 取自 `X-Sesno` / `X-Session-Time` 头（按时刻请求时是解析后的会话）。
 */
export type HistoryGeometryResult =
  | { kind: 'ok'; sesno: number; sessionTime: string | null; geometryKey: string; geometry: ModelVersionGeometry }
  | { kind: 'not-modified'; sesno: number; sessionTime: string | null; geometryKey: string };

/** 按 sesno 取某构件属性（`element/attributes-at`），不依赖快照句柄。 */
export type AttributesAtSesnoRequest = { dbnum: number; refno: string; sesno: number; manifestRevision?: string };

/** 按时刻解析节点版本表上的会话（`node/resolve-time`）：`at` 是 ISO 8601 时刻，取 ≤ 该时刻的最后一个会话。 */
export type ResolveNodeTimeRequest = { dbnum: number; refno: string; scope: ModelNodeDiffScope; at: string };

export type ResolveNodeTimeResult = { sesno: number; sessionTime: string };

/** 一个模型版本下某构件的一行属性；与属性面板吃的 `element/attributes` 行同型（同一个渲染器印同一个字）。 */
export type ModelVersionAttributeRow = {
  name: string;
  valueType: string;
  display: string;
  isUnset: boolean;
  isUda: boolean;
};

/**
 * 「属性历史对比」的一侧：某构件在某个模型版本下的属性（gen-model-refactor ADR-081 候选条，`history/query tool=attributes`）。
 * 该 refno 在那个版本不存在（还没建 / 已删）→ `exists: false`、`attributes: []`，是正常态而不是错误。
 */
export type ModelVersionAttributes = {
  /** Partial decoding still preserves readable values, including unnamed UDAs. */
  complete?: boolean;
  sesno: number;
  exists: boolean;
  noun: string | null;
  attributes: ModelVersionAttributeRow[];
};

/** 构件版本时间线的一行：同一个会话上，构件自己一列、它所属单元一列（`null` = 那一侧没变）。 */
export type ModelElementVersion = {
  sesno: number;
  /** RFC3339 会话时刻；解不出为 null */
  sessionTime: string | null;
  /** 该构件自身记录在这一会话的变化；`null` = 它自己没变，这一版是单元里别的东西变的 */
  elementImpact: ModelVersionImpactKind | null;
  /** 所属单元在这一会话的折叠影响；`null` = 单元表里没有这一会话 */
  unitImpact: ModelVersionImpactKind | null;
};

/** 一个构件的版本时间线 + 它所属的最小交付单元（对比几何要按单元生成，所以这条必须带出来）。 */
export type ModelElementVersionTimeline = {
  dbnum: number;
  /** 本仓内部键 `a_b` */
  refno: string;
  noun: string;
  /** 所属最小交付单元根（`a_b`）；owner 链上没有单元（如 ZONE 自身）为 null，那种构件对不了几何 */
  unitRefno: string | null;
  unitNoun: string | null;
  versions: ModelElementVersion[];
  /**
   * 服务端还没有 `element/versions` 这条路由（旧构建）时为 true：此时 `versions` 里只有单元那一列，
   * 左列一律 `null`，面板据此说明「本构件那一列要新版服务端」，而不是假装它一次都没变过。
   */
  unitColumnOnly: boolean;
};

/** 对比范围（CONTEXT「对比范围」）：`self` 只看节点自身那一条记录；`subtree` 节点 + 其下整棵子树。 */
export type ModelNodeDiffScope = 'self' | 'subtree';

/** 一个属性在某一会话前后的两个字；`before` / `after` 为 null = 那一侧没有这一行（或 unset）。 */
export type ModelAttributeChange = {
  name: string;
  valueType: string;
  before: string | null;
  after: string | null;
  /** `CACHID` 一类编辑器的戳：标出来但不算业务变化 */
  stamp: boolean;
};

/** 属性变化时间线的一行：它自身记录被改过的一个会话（CONTEXT「属性变化时间线」）。 */
export type ModelAttributeHistoryEntry = {
  sesno: number;
  sessionTime: string | null;
  /** E3D 会话页记的保存人 */
  user: string;
  /** SAVEWORK 备注 */
  comment: string;
  kind: 'created' | 'modified' | 'deleted';
  /** 与版本表同一词表：created → delivery，deleted → tombstone，modified → mesh / placement / noop */
  impact: ModelVersionImpactKind;
  /** 属性行数 + 成员表变了算一项 + owner 改挂算一项 */
  changedCount: number;
  changes: ModelAttributeChange[];
  members: { added: string[]; removed: string[]; reordered: boolean } | null;
  /** owner 改挂 `[before, after]`（`a_b`） */
  owner: [string, string] | null;
  /** 属性行渲染不出来的原因（模板缺失等） */
  attributesUnavailable: string | null;
};

/** 某节点的属性变化时间线（gen-model-v1 `GET /api/v1/element/attribute-history`）。 */
export type ModelAttributeHistory = {
  dbnum: number;
  /** `a_b` */
  refno: string;
  noun: string;
  unitRefno: string | null;
  unitNoun: string | null;
  /** 按链序旧 → 新 */
  entries: ModelAttributeHistoryEntry[];
};

/**
 * 节点 A / B 两版之间的属性净差（CONTEXT「属性净差」，gen-model-v1 `GET /api/v1/element/attribute-diff`）：服务端两端各钉一个会话
 * 直接读终态、同一个渲染器两端各出一次字，不折时间线——改过又改回去的天然不算；成员 / owner 给的是两端的真差。
 */
export type ModelAttributeDiff = {
  dbnum: number;
  /** `a_b` */
  refno: string;
  noun: string;
  unitRefno: string | null;
  unitNoun: string | null;
  a: number;
  b: number;
  /** created = A 侧不存在；deleted = B 侧不存在；unchanged = 两端一字没差、影响也判不出（原样换页不是它的一版） */
  kind: 'created' | 'modified' | 'deleted' | 'unchanged';
  /** 与版本表同一词表：created → delivery，deleted → tombstone，modified → mesh / placement / noop；unchanged 为 null */
  impact: ModelVersionImpactKind | null;
  /** 属性行数 + 成员表有差算一项 + owner 改挂算一项 */
  changedCount: number;
  /** created 列 B 侧全部已设的属性（before 空）；deleted 列 A 侧全部已设的属性（after 空） */
  changes: ModelAttributeChange[];
  /** 成员表两端的真差（`a_b`）；没差为 null */
  members: { added: string[]; removed: string[]; reordered: boolean } | null;
  /** owner 改挂 `[A 侧, B 侧]`（`a_b`）；没改为 null */
  owner: [string, string] | null;
  /** 某一端属性行渲染不出来的原因（模板缺失等）；此时 `changes` 可能为空但 `kind` / `impact` 仍成立 */
  attributesUnavailable: string | null;
  warnings: string[];
};

/** 节点版本表的一行（CONTEXT「节点版本表」）：范围内折出来的一档影响 + 动了几个单元 + 节点自身那一格。 */
export type ModelNodeVersion = {
  /** 保存时直接变化的节点数。跨单元改挂的构件只统计一次。 */
  changedNodes?: number;
  changeKeys?: HistoryChangeKey[];
  metadataNodes?: number;
  attributeOnly?: boolean;
  user?: string;
  comment?: string;
  sesno: number;
  sessionTime: string | null;
  /** 范围内折出来的影响：节点自身出现 / 被删压过一切，否则子树里最重的一档 */
  impact: ModelVersionImpactKind;
  /** 节点自身记录在这一会话的变化；null = 它自己没变（只有子树变了） */
  selfImpact: ModelVersionImpactKind | null;
  /** 这一会话有几何要重算的最小交付单元数 */
  unitsChanged: number;
  /** 这一会话记录被动过的最小交付单元数（含 noop） */
  unitsTouched: number;
};

/** 某节点按范围折叠的版本表（gen-model-v1 `GET /api/v1/node/versions`）；容器「所有子节点」下的时间线只有它能列。 */
export type ModelNodeVersionTimeline = {
  dbnum: number;
  /** `a_b` */
  refno: string;
  noun: string;
  scope: ModelNodeDiffScope;
  /** 节点自己所属的最小交付单元根（`a_b`）；容器为 null */
  unitRefno: string | null;
  unitNoun: string | null;
  /** 按链序旧 → 新 */
  versions: ModelNodeVersion[];
};

export type ModelNodeDiffStatus = 'added' | 'deleted' | 'modified' | 'noop';

export type ModelNodeDiffRow = {
  /** `a_b` */
  refno: string;
  noun: string | null;
  status: ModelNodeDiffStatus;
  impact: ModelVersionImpactKind;
  /** 就是被查询的那个节点 */
  isNode: boolean;
};

export type ModelNodeDiffCounts = { added: number; deleted: number; modified: number; noop: number };

/** 差异摘要里按最小交付单元分的一组；`unitRefno` 为 null = 这些行不在任何单元下（ZONE 自身之类）。 */
export type ModelNodeDiffGroup = {
  unitRefno: string | null;
  unitNoun: string | null;
  unitName: string | null;
  counts: ModelNodeDiffCounts;
  /** 这一组有没有几何要重算（决定它算不算「变了的单元」） */
  geometryChanged: boolean;
  rows: ModelNodeDiffRow[];
  rowsTruncated: number;
};

/**
 * 节点 A→B 的差异摘要（CONTEXT「差异摘要」，gen-model-v1 `GET /api/v1/node/diff-summary`）：不生成几何的一张账，
 * 前端拿「变了的单元」去逐个 `loadVersion`，未变的一份都不算；`needsConfirm` 由服务端成本策略给。
 */
export type ModelNodeDiffSummary = {
  dbnum: number;
  /** `a_b` */
  refno: string;
  noun: string | null;
  scope: ModelNodeDiffScope;
  a: number;
  b: number;
  units: { changed: number; unchanged: number; total: number; complete: boolean };
  elements: ModelNodeDiffCounts;
  groups: ModelNodeDiffGroup[];
  needsConfirm: boolean;
  estimatedProjections: number;
  confirmThresholdUnits: number;
  warnings: string[];
};

/**
 * 版本对比取数（ADR 0065，plan `docs/plans/2026-09-18-model-version-compare-gen-model-v1-migration-plan.md` §2）。
 *
 * - `gen-model-v1`：`GET /api/v1/model/versions` + `model/history/generate | query`（`genModelV1/versionSource.ts`）。
 * 面板与 ViewerPanel 只认 `ModelVersion` / `ModelVersionGeometry`。「最新环境模型」= 打开对比时视口里已加载的该 dbnum
 * 模型（CONTEXT，Q12），刷新环境走页面级开关下的 records + forceRefresh，不经这里。
 */
export type HistoryManifestRequest = {
  dbnum: number; refno: string; sesno: number; baseSesno?: number; revision?: string;
};
export type HistoryChangeKey = Pick<HistoryTreeChange, 'refno' | 'name' | 'noun' | 'kind'> & { attributes: string[] };
export type HistoryPin = { dbnum: number; sesno: number; revision: string };
export type HistoryGeometryBatchRequest = HistoryPin & { unitRefnos: readonly string[] };
export type HistoryTreeNode = {
  sourcePin?: HistoryPin;
  hasChildren?: boolean;
  refno: string; parent: string | null; name: string | null; noun: string; unit: string | null;
};

export type HistoryTreeChange = {
  sourcePin?: HistoryPin; previousPin?: HistoryPin;
  refno: string; name: string | null; noun: string;
  kind: 'added' | 'deleted' | 'entered' | 'left' | 'reparented' | 'modified' | 'metadata';
  beforeOwner: string | null; afterOwner: string | null;
};

export type HistoryTree = {
  dbnum: number; refno: string; sesno: number; revision: string; previous: number | null;
  nodes: HistoryTreeNode[]; changes: HistoryTreeChange[];
  /** Only an initial BFS prefix is present. Expand by parent or request the full tree for search. */
  totalNodes?: number;
  /** Only the root and one level. No subtree totals or changes yet. */
  preview?: boolean;
};

export type HistoryTreeRequest = Pick<HistoryTree, 'dbnum' | 'refno' | 'sesno' | 'revision'> & { lazy?: boolean };

/** Optional per-page diagnostics. No names, paths or attribute values. */
export type ReplayReuseStats = {
  reasons: Record<string, number>;
  elapsedMs: number;
};
export type HistoryManifest = {
  reuseStats?: ReplayReuseStats;
  dbnum: number; refno: string; sesno: number; sessionTime: string | null;
  user: string; comment: string; revision: string; exists: boolean; confirmThreshold: number;
  units: { unitRefno: string; noun: string; owner: string | null; reuseBase: boolean; sourcePin?: HistoryPin }[];
};

export type ModelVersionSource = {
  historyLevel?(req: Pick<HistoryTreeRequest, 'dbnum' | 'refno'> & {
    sesno?: number; revision?: string; parentRefno?: string;
  }, signal: AbortSignal): Promise<HistoryTree | null>;
  historyTree?(req: HistoryTreeRequest, signal: AbortSignal): Promise<HistoryTree>;
  historyChildren?(req: HistoryTreeRequest, parentRefno: string, signal: AbortSignal): Promise<HistoryTreeNode[]>;
  historyManifest?(req: HistoryManifestRequest, signal: AbortSignal): Promise<HistoryManifest>;
  /**
   * 该最小交付单元的全部模型版本，按 sesno 升序。
   * 服务端没有这条路由（ADR-081 之前的旧构建）→ 抛 `ModelVersionRouteUnavailableError('model/versions')`：版本表都取不到，面板照实说要新版服务端。
   */
  listVersions(dbnum: number, unitRefno: string): Promise<ModelVersion[]>;
  /**
   * 某个**构件**的版本时间线（「查看某个构件的所有历史版本」）：每一行两列，左列是它自己这条记录变没变、
   * 右列是它所属单元在同一会话的折叠影响。只给左列会漏——抬一根管子会让邻居的派生管身跟着变、改目录也能
   * 在不碰构件记录的前提下换它的形状，那些版本左列为空、右列有值。
   *
   * 传单元根进来同样成立（左列 = 单元根这条记录自己变了）。对比几何仍按 `unitRefno` 走 `listVersions` /
   * `loadVersion`：几何只按单元生成，构件级对比是在单元结果上收窄。
   */
  listElementVersions(dbnum: number, refno: string): Promise<ModelElementVersionTimeline>;
  /** 一个版本的几何；`impactKind === 'tombstone'` 返回空集而不是抛错（「已删除单元版本」）。 */
  loadVersion(version: ModelVersion, options?: ModelVersionLoadOptions): Promise<ModelVersionGeometry>;
  /**
   * 某构件在 `geometry` 所属版本下的属性（属性历史对比）。`geometry` 必须是本源 `loadVersion` 给出、尚未 `release()` 的那份；
   * 没有句柄的几何（tombstone / 空几何）直接回 `exists: false`。
   */
  attributesAt(geometry: ModelVersionGeometry, refno: string, options?: ModelVersionLoadOptions): Promise<ModelVersionAttributes>;
  /**
   * 某节点的属性变化时间线（ADR 0066）：谁在哪一版改了什么，带会话 user / comment 与逐属性 before / after。
   * 服务端没有这条路由（旧构建）→ 抛 `ModelVersionRouteUnavailableError`，面板据此只给版本表那一半。
   */
  attributeHistory(dbnum: number, refno: string, options?: ModelVersionLoadOptions): Promise<ModelAttributeHistory>;
  /**
   * 某节点 A / B 两版之间的属性净差（ADR 0066 / CONTEXT「属性净差」）：服务端两端各钉一个会话直接读终态，不折时间线、不要快照；
   * 成员增删 / 重排与 owner 改挂给的是两端的真差。「仅自身」的属性对比与「所有子节点」下点开一个构件都吃它。
   * 服务端没有这条路由（旧构建）→ 抛 `ModelVersionRouteUnavailableError`，面板据此回落到把属性变化时间线在 (A, B] 里折。
   */
  attributeDiff(
    dbnum: number,
    refno: string,
    a: number,
    b: number,
    options?: ModelVersionLoadOptions & { manifestRevision?: string },
  ): Promise<ModelAttributeDiff>;
  /**
   * 某节点按范围折叠的版本表（ADR 0066 / CONTEXT「节点版本表」）：`subtree` 下容器也列得出子树的时间线，每版附动了几个单元。
   * 服务端没有这条路由 → 抛 `ModelVersionRouteUnavailableError`，面板据此退回「手填会话号」。
   * `sinceSesno`：只要这个会话**之后**的版本（它得在这个库的会话链上）；节点新旧判定用它问「模型水位之后谁动过」。
   */
  listNodeVersions(
    dbnum: number,
    refno: string,
    scope: ModelNodeDiffScope,
    options?: ModelVersionLoadOptions & { includeAttributes?: boolean; sinceSesno?: number },
  ): Promise<ModelNodeVersionTimeline>;
  /**
   * 节点 A→B 的差异摘要（ADR 0066）：按范围过滤、按单元分组、不生成几何。
   * 服务端没有这条路由 → 抛 `ModelVersionRouteUnavailableError`。
   */
  diffSummary(
    dbnum: number,
    refno: string,
    a: number,
    b: number,
    scope: ModelNodeDiffScope,
    options?: ModelVersionLoadOptions & { includeAttributes?: boolean },
  ): Promise<ModelNodeDiffSummary>;
  /*
   * 以下四个是拖动浏览（spec `model-version-timeline-scrub`）的新路由，均为可选：没实现的源调用方按「路由缺失」处理。
   * 服务端是旧构建（404 / 405 且体里没有 `error.code`）→ 抛 `ModelVersionRouteUnavailableError`，面板降级到
   * `loadVersion` / `attributesAt` / 前端按时刻解析；带码的业务错误、网络失败、超时 → 抛 `HistoryQueryError`，不降级。
   */
  /**
   * 实时历史几何（`GET /api/v1/model/history/geometry`）：不建快照、无需 `release`；带 `ifNoneMatch` 且摘要相同回 `not-modified`。
   * 单元在该会话不存在 → `HistoryQueryError('UNIT_NOT_PRESENT', { reason })`；服务端忙 → `HISTORY_BUSY`（带 `retryAfterMs`）；
   * 调用方主动中止 → `DOMException('AbortError')`。
   */
  queryHistoryGeometry?(req: HistoryGeometryRequest, opts: HistoryGeometryQueryOptions): Promise<HistoryGeometryResult>;
  /** 一次读取同一保存的完整几何。仅旧服务缺少批量路由时返回 null。 */
  queryHistoryGeometryBatch?(req: HistoryGeometryBatchRequest, signal: AbortSignal): Promise<ReadonlyMap<string, ModelVersionGeometry> | null>;
  /** 某构件在某 sesno 下的属性（`element/attributes-at`），不要快照句柄；不存在回 `exists: false`。 */
  attributesAtSesno?(req: AttributesAtSesnoRequest, opts?: ModelVersionLoadOptions): Promise<ModelVersionAttributes>;
  /** 按时刻在节点版本表上解析会话（`node/resolve-time`）；早于第一个会话等由服务端以 `HistoryQueryError` 回。 */
  resolveNodeTime?(req: ResolveNodeTimeRequest, opts?: ModelVersionLoadOptions): Promise<ResolveNodeTimeResult>;
  /** 服务端实时历史并发上限（`/health` 的 `model_cache.realtime_history.concurrency_limit`）；读不到为 null。 */
  readRealtimeLimit?(): Promise<number | null>;
};

/** PBS 节点类别，由服务端算好：`room` = 房间（FRMW），`element` = 构件，`fixed` = 骨架与专业节点。 */
export type PbsTreeNodeKind = 'fixed' | 'room' | 'element';

export type PbsTreeNode = {
  /** `pbs:<id>`，就是 `children()` 的参数 */
  id: string;
  name: string;
  noun: string | null;
  /** `a_b`；骨架与专业节点为 null */
  refno: string | null;
  childrenCount: number;
  /** 子树里的构件节点数（含子构件）；服务端没给时为 null */
  elementCount: number | null;
  kind: PbsTreeNodeKind;
};

export type PbsTreeListing = { nodes: PbsTreeNode[]; rebuilding: boolean };

/** 根在前、构件在最后；构件不在 PBS 树里时为空数组。 */
export type PbsTreePath = { path: PbsTreeNode[]; rebuilding: boolean };

/** 节点子树里全部构件的 refno（`a_b`，含它自己）；节点不在 PBS 树里时为空数组。 */
export type PbsRefnoListing = { refnos: string[]; rebuilding: boolean };

/**
 * PBS 树（gen-model 计划 `2026-11-25-pbs-tree`）：服务端 `pbs` / `pbs_owner` 逐层读，模型树「PBS」页签吃它。
 * 重建进行中三个方法都回空并带 `rebuilding: true`——调用方显示「重建中」，不当成空树。
 */
export type PbsSource = {
  roots(options?: { signal?: AbortSignal }): Promise<PbsTreeListing>;
  /** 一层子节点，按服务端的顺序 */
  children(id: string, options?: { signal?: AbortSignal }): Promise<PbsTreeListing>;
  ancestors(refno: string, options?: { signal?: AbortSignal }): Promise<PbsTreePath>;
  /** 显隐 / 隔离 / 加载整枝用 */
  refnos(id: string, options?: { signal?: AbortSignal }): Promise<PbsRefnoListing>;
};

/** 交付删除记录的原因：交付单元自身被删 / 自身改了位号。 */
export type DeliveryDeleteReason = 'deleted' | 'renamed';

/** 交付删除记录一行（CONTEXT「交付删除记录」）：这个单元曾以 `name` 发布到中台，该位号还没从中台删掉。 */
export type DeliveryDeleteRecord = {
  /** 交付单元，本仓内部键 `a_b` */
  refno: string;
  /** 要在中台删掉的那个位号（改前位号，E3D `NAME` 原文含首位 `/`） */
  name: string;
  /** 交付单元 noun */
  type: string;
  /** 所属 ZONE `a_b`；owner 链上找不到 ZONE 为 null */
  zoneRefno: string | null;
  dbnum: number;
  sesno: number;
  /** 发生那一版的 RFC3339 时刻；读不到为 null */
  sesnoTime: string | null;
  reason: DeliveryDeleteReason | (string & {});
  /** 名称口径（gen-model #138）：已被同库同名同类型的真实名字新单元接替 */
  superseded: boolean;
  /** 接替它的新单元内部键 `a_b`；未接替为 null */
  supersededBy: string | null;
};

export type DeliveryDeleteZone = {
  /** `a_b` */
  zoneRefno: string;
  zoneName: string | null;
  /** ZONE 已删（墓碑，名字是删前的） */
  zoneDeleted: boolean;
  count: number;
  supersededCount: number;
};

export type DeliveryDeleteSite = {
  /** `a_b`；null = 这一组 ZONE 认不出所属 SITE */
  siteRefno: string | null;
  siteName: string | null;
  siteDeleted: boolean;
  count: number;
  supersededCount: number;
  zones: DeliveryDeleteZone[];
};

/** 按 SITE → ZONE 的待删计数；`total = Σ sites[].count + unassigned`。 */
export type DeliveryDeleteTree = {
  total: number;
  /** 找不到所属 ZONE 的记录数（「未归属区域」） */
  unassigned: number;
  superseded: number;
  unassignedSuperseded: number;
  sites: DeliveryDeleteSite[];
};

export type DeliveryDeleteFilter = {
  dbnum?: number;
  reason?: DeliveryDeleteReason;
  superseded?: boolean;
};

/** 单元一级取哪一组：某个 ZONE（`a_b`），或「未归属区域」。 */
export type DeliveryDeleteScope = { zoneRefno: string } | { unassigned: true };

export type DeliveryDeletePage = {
  items: DeliveryDeleteRecord[];
  /** 这一组过滤后的总数 */
  total: number;
  start: number;
  hasMore: boolean;
};

/**
 * 交付删除记录（gen-model `GET /api/v1/datacenter/deletes{,/tree}`，spec §4.14 / §4.14.1；模型中心「待删除节点」页签，gen-model #94）。
 * 树只给 SITE → ZONE 的计数，单元一级按 ZONE / 未归属区域分页取；两者带同一个 `filter`，计数与展开出来的行同一口径。
 */
export type DeliveryDeleteSource = {
  tree(filter?: DeliveryDeleteFilter, options?: { signal?: AbortSignal }): Promise<DeliveryDeleteTree>;
  records(
    scope: DeliveryDeleteScope,
    page: { start: number; limit: number },
    filter?: DeliveryDeleteFilter,
    options?: { signal?: AbortSignal },
  ): Promise<DeliveryDeletePage>;
};

export type ModelSource = {
  readonly kind: ModelSourceKind;
  readonly tree: TreeSource;
  readonly records: ModelRecordSource;
  readonly meshes: MeshSource;
  readonly attributes: AttributeSource;
  readonly keypoints: KeypointSource;
  readonly spatial: SpatialSource;
  readonly versions: ModelVersionSource;
  readonly pbs: PbsSource;
  readonly deliveryDeletes: DeliveryDeleteSource;
};
