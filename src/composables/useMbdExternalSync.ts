import { mbdPackages, mbdSubjectRefno } from './mbdPackages';

import type {
  MbdDiagnosticsSourceSnapshot,
  MbdDiagnosticsStore,
} from './useMbdDiagnosticsStore';
import type { MbdV2FetchOptions } from '@/api/mbdV2Api';
import type {
  DimensionSystem,
  MbdPersonalSession,
  PersonalScope,
  ExternalDimensionRecord,
  MbdV2Issue,
  MbdV2ParseResult,
  MbdV2PipeData,
} from '@/dimension';
import type { ToastPayload } from '@/ribbon/toastBus';

import { isPipePackage, mbdV2ToExternalRecords, pipeAnnotations } from '@/dimension';
import { readMbdKinds } from '@/utils/mbdKindFilter';
import { followsMbdModel, parseMbdRefnos } from '@/utils/mbdRefnoParam';
import { toRefnoKey } from '@/utils/refnoKey';

export type MbdExternalSyncTarget = Pick<
  DimensionSystem,
  'replaceExternalSource'
> & { externalRegistry?: Pick<DimensionSystem['externalRegistry'], 'isolatePipe'>
  & Partial<Pick<DimensionSystem['externalRegistry'], 'setMbdKinds' | 'snapshot'>> };

export type MbdExternalSyncDeps = Readonly<{
  /** 实时通道：按 refno 拉取契约数据（HTTP 层错误以 ok:false 或 reject 表达）。 */
  /**
   * 按 refno 拉取契约数据。`partial` 会传到契约解析层：只放宽「不认识的图元 kind」
   * 一件事（其余非法一律整包失败），由 `?mbd_partial=1` 驱动。名字沿用管道时代：
   * ViewerPanel 注入的是按对象取数的 `fetchMbdV2ObjectData`（#103 M7），任意可标注对象都走它。
   */
  fetchPipeData(
    refno: string,
    options?: MbdV2FetchOptions,
  ): Promise<MbdV2ParseResult>;
  /**
   * 可选的批量对象取数通道（`POST /api/mbd/v2/objects`，不支持时自动回退逐包 `GET`）。
   * 未注入（如旧单测替身）时，同步层自动走 `fetchPipeData` 并发池。
   */
  fetchObjectsData?(
    refnos: readonly string[],
    options?: MbdV2FetchOptions,
  ): Promise<Readonly<{ results: readonly MbdV2ParseResult[]; fallbackNote?: string }>>;
  diagnostics: MbdDiagnosticsStore;
  personal?: MbdPersonalSession;
  scope?(): PersonalScope;
  /** 通常为 () => window.location.search。 */
  getSearch(): string;
  /** 已按当前模型显隐解析的自动标注对象。 */
  getModelRefnos?(): readonly string[];
  /** 宿主接收管线后会按新的支管清单重新同步。 */
  discoverPipes?(pipes: readonly string[]): boolean;
  emitToast(payload: ToastPayload): void;
}>;

export type MbdLatestRefreshInput = Readonly<{
  /** 本轮「取最新」受影响的对象 refno（`a_b` 或 `a/b` 均自动归一）。 */
  affectedRefnos?: ReadonlySet<string> | readonly string[];
  /** 本轮「取最新」发生变动的数据库号集合。 */
  affectedDbnums?: ReadonlySet<number> | readonly number[];
  /** 当前后台各库文件的最新会话号（`dbnum -> file_latest_sesno`），用于首轮即识别标注所读库是否前进。 */
  fileLatestSessionsByDbnum?: ReadonlyMap<number, number> | Readonly<Record<number, number>>;
  /** 当前三维模型各库所在的模型会话号（`dbnum -> modelSesno`），供面板对比标注会话与模型会话。 */
  modelSessionsByDbnum?: ReadonlyMap<number, number> | Readonly<Record<number, number>>;
}>;

export type MbdExternalSyncOptions = Readonly<{
  /** 宿主级过期判定（例如尺寸系统已被替换或组件已卸载）。 */
  isCancelled?: () => boolean;
  /** 仅 URL 呈现参数变化。主动刷新与换项目不走这里。 */
  locationChanged?: boolean;
  /** 仅重取失败项，保留同一轮已成功的对象。 */
  retryFailed?: boolean;
  /** 「取最新」增量刷新上下文（#142）；常规地址栏同步时省略。 */
  latestRefresh?: MbdLatestRefreshInput;
  /** 仅模型树显隐发生变化，可复用仍在场景内且来源与解析条件一致的包。 */
  modelVisibilityChanged?: boolean;
}>;

export type MbdExternalSync = Readonly<{
  /**
   * 按 URL 参数把 MBD 图元同步进目标系统：`mbd_refno` → 实时 API；
   * 无 `mbd_refno` → 跟随可见模型，停用或无对象时清空来源（离线 parquet 通道已随 legacy 数据源退役）。
   *
   * 多 BRAN 优先批量取数，旧接口逐包读取。所有成功包的记录合并后
   * 一次性 `replaceExternalSource`——它是整槽覆盖，逐包提交会互相顶掉。
   * 某一包取数或映射失败只剔除那一包（逐包拒绝），其余包照常显示、失败原因进
   * 逐源诊断；每个失败 refno 的同一句原因只弹一次错误提示，成功后复位。
   */
  sync(
    target: MbdExternalSyncTarget,
    options?: MbdExternalSyncOptions,
  ): Promise<void>;
  /** 使所有在途 sync 的结果失效（组件卸载时调用）。 */
  invalidate(): void;
}>;

/**
 * 多 BRAN 同屏取数的并发上限：后端没有批量接口只能逐包拉，全串行会让
 * `mbd_refno=A,B,C,…` 的首屏等所有包依次回来；4 是「不淹掉连接、也不让用户
 * 干等」的折中。导出常量便于测试断言上限生效。
 */
export const MBD_FETCH_CONCURRENCY = 4;

/**
 * 一次打开大量对象的标注时，首屏缺省先装前 32 个对象，其余按需加载（#136）。
 * 按对象个数算（不分 BRAN / 设备 / 支架 / 楼板 / 墙板），地址参数 `?mbd_limit=<正整数|all>` 可覆盖。
 */
export const MBD_INITIAL_OBJECT_LIMIT = 32;
/** 兼容管道时代的旧常量名别名。 */
export const MBD_INITIAL_BRAN_LIMIT = MBD_INITIAL_OBJECT_LIMIT;

export function parseMbdObjectLimit(raw: string | null): number {
  const value = raw?.trim().toLowerCase();
  if (value === 'all') return Number.POSITIVE_INFINITY;
  const parsed = value !== undefined && /^\d+$/.test(value) ? Number(value) : Number.NaN;
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : MBD_INITIAL_OBJECT_LIMIT;
}

/** 跟随可见模型要覆盖整条管线。显式列表仍分批，显式上限始终优先。 */
export function mbdObjectLimitForSearch(search: string): number {
  const raw = new URLSearchParams(search).get('mbd_limit');
  return raw === null && followsMbdModel(search) ? Number.POSITIVE_INFINITY : parseMbdObjectLimit(raw);
}

/**
 * 包级原子拒绝（ADR 0046，2026-11-02 改为逐包生效）：单包内映射未全量成功时
 * 该包不提交任何部分记录。错误对象携带该包的诊断明细，在包级 catch 里转成
 * 这一包的逐源诊断——不再抛到 sync 顶层掀翻其它包。
 */
class MbdAtomicRejectionError extends Error {
  constructor(
    message: string,
    readonly issues: readonly MbdV2Issue[],
    readonly skipped: readonly Readonly<{ id: string; reason: string }>[],
  ) {
    super(message);
    this.name = 'MbdAtomicRejectionError';
  }
}

/**
 * 单包取数 + 映射的结果：诊断字段与 {@link MbdDiagnosticsSourceSnapshot}
 * 同形（`refno` 起逐源归因），外加本包要提交的记录。`loadError` 非空即
 * 该包失败，其 `records` 恒为空。
 */
type MbdSourceLoadOutcome = MbdDiagnosticsSourceSnapshot & Readonly<{
  records: readonly ExternalDimensionRecord[];
  raw?: MbdV2PipeData;
  /**
   * 只有显式归属对象参与跨输入去重，旧包按各自的输入号隔离。
   */
  subjectKey?: string;
  /**
   * 空包：取数、契约、映射都过了，负载里一个图元都没有（真实库里 7059 个归属对象有 261 个）。
   * 按负载判，不按提交的记录数——`mbd_kinds` 把记录滤光不算空包。这里必给；随逐包快照写进诊断（票 134）。
   */
  empty: boolean;
}>;

/**
 * 调试开关 `?mbd_lod=0`：关掉分级显示（S3）。mapper 给 `linear_dim` 打的 `lod` 提示在这里
 * 被剥掉，内核就对每条尺寸照常出图；缺省 / 其它值 = 保留提示。
 */
function isMbdLodDisabled(raw: string | null): boolean {
  return raw?.trim() === '0';
}

function withoutLod(record: ExternalDimensionRecord): ExternalDimensionRecord {
  const layout = record.layout;
  if (!('lines' in layout) || (!layout.lod && !layout.canGroup && !layout.floorLabel && !layout.supportChain)) return record;
  const { lod: _lod, canGroup: _group, floorLabel: _floor, supportChain: _chain, ...rest } = layout;
  return { ...record, layout: rest };
}

/**
 * 调试开关 `?mbd_3d=0`：关掉三维标注呈现（长度尺寸：尺寸线沿 dim_dir 外移、数字在线上方、
 * 实心箭头；标签：卡片 / 方框 / 药丸式 billboard 带引线；2026-09-12 参考图风格）。mapper 打的
 * `dimension3d`、`tag` 与 `label3d`（带文字平面的角度字在三维里仍沿弧写，CT-15）在这里被剥掉，
 * 内核回到求解器原位几何的平面呈现；缺省 / 其它值 = 保留。
 */
function isMbd3dDisabled(raw: string | null): boolean {
  return raw?.trim() === '0';
}

/**
 * 调试开关 `?mbd_label=above`（W5-4 / Q6）：长度尺寸的数字浮到尺寸线上方、线不切段
 * （ISO 读法）。缺省 / 其它值 = `interrupted`（工程惯例：文字压线、线在标签处断开）。
 *
 * **默认必须是 interrupted**：`above` 要的行距 ≥ 2.96 字高，而求解器的行距是
 * `1.2 · cheight`，堆叠尺寸组会互相侵入（见计划 §11.2）。它是 A/B 与后续排布
 * 改造的试验开关。
 */
function parseLabelPresentation(raw: string | null): 'interrupted' | 'above' {
  return raw?.trim().toLowerCase() === 'above' ? 'above' : 'interrupted';
}

/**
 * 调试开关 `?mbd_partial=1`：允许部分显示。缺省（关）维持 ADR 0046 的逐包原子
 * 拒绝——一包里有一个图元映射不过，那一包就不提交（2026-11-02 起不再掀翻
 * 其它包）；打开后跳过的那几条只进诊断，其余照常渲染，面板常驻「N 条被跳过」
 * 的横幅（`DimensionPanelDock`），避免使用者误以为图是完整的。
 */
function isMbdPartialEnabled(raw: string | null): boolean {
  return raw?.trim() === '1';
}

function withoutPresentation3d(record: ExternalDimensionRecord): ExternalDimensionRecord {
  const layout = record.layout;
  // Only explicit layouts carry the presentation hints.
  if (!('lines' in layout)) return record;
  const has3dDeclutter = layout.declutter?.movable !== undefined
    || layout.declutter?.parentId !== undefined;
  if (
    layout.pipe3d === undefined
    && layout.dimension3d === undefined
    && layout.tag === undefined
    && layout.label3d === undefined
    && !has3dDeclutter
  ) {
    return record;
  }
  const {
    pipe3d: _pipe3d, pipeSubject: _pipeSubject, pipeAttaOnly: _attaOnly,
    canGroup: _group, dimension3d: _dimension3d, tag: _tag, label3d: _label3d, declutter, ...rest
  } = layout;
  const flatDeclutter = declutter && declutter.parentId === undefined
    ? {
      rank: declutter.rank,
      ...(declutter.group !== undefined ? { group: declutter.group } : {}),
    }
    : undefined;
  return {
    ...record,
    layout: {
      ...rest,
      ...(flatDeclutter !== undefined ? { declutter: flatDeclutter } : {}),
    },
  };
}

/**
 * 已退役的调试参数 `?mbd_polar=1`：管道极坐标摆位已全部收敛到求解器（plant-mbd ADR-0016），
 * 前端不再二次放置；此处只保留参数识别以便在诊断 notes 里提示退役事实。
 */
function isMbdPolarEnabled(raw: string | null): boolean {
  return raw?.trim() === '1';
}

function readPresentation(params: URLSearchParams) {
  const labelPresentation = parseLabelPresentation(params.get('mbd_label'));
  const lodDisabled = isMbdLodDisabled(params.get('mbd_lod'));
  const presentation3dDisabled = isMbd3dDisabled(params.get('mbd_3d'));
  const polarEnabled = isMbdPolarEnabled(params.get('mbd_polar'));
  return {
    labelPresentation, lodDisabled, presentation3dDisabled, polarEnabled,
    key: JSON.stringify([labelPresentation,
      lodDisabled, presentation3dDisabled, polarEnabled]),
  };
}

/**
 * 多对象同屏时，跨记录的去重分组键（`declutter.group` / `declutter.parentId`）也要加前缀，
 * 避免不同对象里同号组名互相碰撞。
 */
function qualifyGroups(
  layout: ExternalDimensionRecord['layout'],
  qualify: (key: string) => string,
): ExternalDimensionRecord['layout'] {
  if (!('lines' in layout)) return layout;
  return {
    ...layout,
    ...(layout.flatPipe ? { flatPipe: { ...layout.flatPipe, key: qualify(layout.flatPipe.key) } } : {}),
    ...(layout.supportChain ? { supportChain: { ...layout.supportChain, key: qualify(layout.supportChain.key) } } : {}),
    ...(layout.floorLabel && 'point' in layout.floorLabel
      ? { floorLabel: { ...layout.floorLabel, point: qualify(layout.floorLabel.point) } } : {}),
    ...(layout.declutter !== undefined
      && (layout.declutter.group !== undefined || layout.declutter.parentId !== undefined)
      ? {
        declutter: {
          ...layout.declutter,
          ...(layout.declutter.group !== undefined ? { group: qualify(layout.declutter.group) } : {}),
          ...(layout.declutter.parentId !== undefined ? { parentId: qualify(layout.declutter.parentId) } : {}),
        },
      }
      : {}),
  };
}

/**
 * MBD 外部图元双通道同步（从 ViewerPanel 抽出以获得可测缝）：
 * 通道选择、竞态守卫、诊断写入、error toast 集中在此。
 */
export function createMbdExternalSync(
  deps: MbdExternalSyncDeps,
): MbdExternalSync {
  let syncVersion = 0;
  let lastSource: string | null = null;
  let sourceScope: string | undefined;
  const filterNotes = (target: MbdExternalSyncTarget, notes: readonly string[]): string[] => {
    const plain = notes.filter(note => !note.startsWith('mbd_kinds='));
    const filter = readMbdKinds(deps.getSearch());
    if (!filter) return plain;
    const snapshot = target.externalRegistry?.snapshot;
    if (snapshot) {
      const total = snapshot.records.filter(r => r.source === 'mbd').length;
      const shown = snapshot.listedRecords.filter(r => r.source === 'mbd').length;
      plain.push(`mbd_kinds=${[...filter].join(',')}：类别筛选匹配 ${shown}/${total} 个图元`);
    }
    return plain;
  };
  let activeAbortController: AbortController | null = null;
  // 同一数据请求只维护一份当前呈现。请求尚未结束时改变显示选项也不必重启请求。
  let presentation: {
    target: MbdExternalSyncTarget;
    identity: string;
    kinds: string;
    cancelled(): boolean;
    update(params: URLSearchParams): void;
  } | undefined;
  let lastSelectedInputs = '';
  let lastLoadedCount = 0;

  const isAbortError = (error: unknown): boolean =>
    error instanceof Error && error.name === 'AbortError';
  /**
   * 失败提示按 refno 去重：同一 refno 的同一句原因只弹一次。取数失败往往是持续性
   * 的（后端 422 / 网关 502），每次 popstate 都弹会在用户眼前刷屏；换源或
   * 成功一次之后复位，下一次真失败仍要看得见。多 BRAN 时按 refno 各记各的，
   * 否则不同包轮流顶掉单条记忆，要么漏报要么重复刷屏。
   */
  const failureToasts = new Map<string, string>();

  const containsRefnoToken = (text: string, target: string): boolean => {
    const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^A-Za-z0-9_/])${escaped}(?:$|[^A-Za-z0-9_/])`).test(text);
  };

  const toastFailure = (refno: string, message: string): void => {
    if (failureToasts.get(refno) === message) {
      return;
    }
    failureToasts.set(refno, message);
    const slashRefno = refno.replace(/_/g, '/');
    const hasRefno = !refno
      || containsRefnoToken(message, refno)
      || (slashRefno !== refno && containsRefnoToken(message, slashRefno));
    const body = hasRefno ? message : `${refno} — ${message}`;
    deps.emitToast({ message: `MBD 标注装载失败：${body}`, level: 'error' });
  };
  /** 上一次弹过的空包提示；同一句不重复弹，空包消失后复位。 */
  let lastEmptyToast: string | null = null;
  /** 已成功装载的对象快照缓存，供「取最新」按受影响对象增量重取与识别已删除对象（#142）。 */
  const cachedOutcomes = new Map<string, Readonly<{
    optionsSignature: string;
    outcome: MbdSourceLoadOutcome;
    parsed: Extract<MbdV2ParseResult, { ok: true }>;
  }>>();

  const toNormalizedRefnoSet = (
    input: ReadonlySet<string> | readonly string[] | undefined,
  ): ReadonlySet<string> | null => {
    if (!input) return null;
    const out = new Set<string>();
    for (const item of input) {
      const norm = toRefnoKey(item);
      if (norm) out.add(norm);
    }
    return out;
  };

  const toDbnumSet = (
    input: ReadonlySet<number> | readonly number[] | undefined,
  ): ReadonlySet<number> | null => {
    if (!input) return null;
    const out = new Set<number>();
    for (const item of input) {
      if (Number.isFinite(item)) out.add(item);
    }
    return out;
  };

  const normalizeModelSessions = (
    input: ReadonlyMap<number, number> | Readonly<Record<number, number>> | undefined,
  ): Readonly<Record<number, number>> | undefined => {
    if (!input) return undefined;
    const out: Record<number, number> = {};
    if (input instanceof Map) {
      for (const [k, v] of input.entries()) {
        if (Number.isFinite(k) && Number.isFinite(v)) out[k] = v;
      }
      return out;
    }
    for (const [k, v] of Object.entries(input as Record<string, number>)) {
      const dbnum = Number(k);
      if (Number.isFinite(dbnum) && Number.isFinite(v)) out[dbnum] = v;
    }
    return out;
  };

  const isSourceAffectedByRefresh = (
    refno: string,
    cached: MbdSourceLoadOutcome,
    affectedRefnos: ReadonlySet<string> | null,
    affectedDbnums: ReadonlySet<number> | null,
    fileLatestSessions: Readonly<Record<number, number>> | undefined,
  ): boolean => {
    // 筛选条件都没指定时（例如后端重启兜底）：全部重取。
    if (affectedRefnos === null && affectedDbnums === null && fileLatestSessions === undefined) {
      return true;
    }
    if (affectedRefnos?.has(refno)) return true;
    const subjectRefno = cached.subjectKey;
    if (subjectRefno && affectedRefnos?.has(subjectRefno)) return true;
    const sv = cached.sourceVersion;
    if (affectedDbnums && sv) {
      if (affectedDbnums.has(sv.dbnum)) return true;
      if (sv.databases.some(db => affectedDbnums.has(db.dbnum))) return true;
    }
    if (fileLatestSessions) {
      // 老标注包没声明 sourceVersion 时保守重取，否则比对主库及读取过的目录/关联库会话是否变化
      if (!sv) return true;
      const rootLatest = fileLatestSessions[sv.dbnum];
      if (rootLatest !== undefined && rootLatest !== sv.sesno) return true;
      if (sv.databases.some(db => {
        const latest = fileLatestSessions[db.dbnum];
        return latest !== undefined && latest !== db.sesno;
      })) {
        return true;
      }
    }
    return false;
  };

  const isNotFoundParseFailure = (
    parsed: Extract<MbdV2ParseResult, { ok: false }>,
  ): boolean =>
    parsed.notFound === true
    || /在所钉会话里不存在|库里没有|不存在该对象|对象已删除/.test(parsed.error);

  return {
    async sync(target, options = {}) {
      if (options.isCancelled?.()) return;
      const search = deps.getSearch();
      const params = new URLSearchParams(search);
      const requestedRefnos = parseMbdRefnos(search, deps.getModelRefnos?.());
      const filter = readMbdKinds(search);
      const kinds = params.get('mbd_kinds') ?? '';
      params.delete('mbd_kinds');
      const scope = JSON.stringify(deps.scope?.() ?? null);
      if (sourceScope !== undefined && sourceScope !== scope) {
        cachedOutcomes.clear();
        deps.personal?.detach();
        target.replaceExternalSource('mbd', []);
        lastSource = null;
      }
      sourceScope = scope;
      const registry = target.externalRegistry;
      registry?.setMbdKinds?.(filter);
      const sourceParams = new URLSearchParams(params);
      for (const name of ['mbd_lod', 'mbd_3d', 'mbd_label', 'mbd_polar']) sourceParams.delete(name);
      sourceParams.sort();
      const identity = JSON.stringify([sourceParams.toString(), requestedRefnos, scope]);
      if (presentation?.target === target && presentation.identity === identity
        && !presentation.cancelled() && !options.latestRefresh && !options.modelVisibilityChanged && !options.retryFailed
        && (options.locationChanged || presentation.kinds !== kinds)) {
        if (presentation.kinds !== kinds) {
          presentation.kinds = kinds;
          const current = deps.diagnostics.snapshot.value;
          if (current.channel) deps.diagnostics.set({ ...current, notes: filterNotes(target, current.notes) });
        }
        presentation.update(params);
        return;
      }
      presentation = undefined;
      const version = ++syncVersion;
      activeAbortController?.abort();
      const abortController = new AbortController();
      activeAbortController = abortController;
      const cancelled = (): boolean =>
        version !== syncVersion
        || abortController.signal.aborted
        || (options.isCancelled?.() ?? false);

      if (requestedRefnos.length === 0) {
        if (cancelled()) return;
        deps.personal?.detach();
        target.replaceExternalSource('mbd', []);
        lastSource = null;
        deps.diagnostics.clear();
        failureToasts.clear();
        cachedOutcomes.clear();
        lastEmptyToast = null;
        return;
      }
      const activeSet = new Set(requestedRefnos);
      // 在本轮全部完成后再提交缓存，避免被后续轮次取消时留下部分结果。
      const staged = new Map(cachedOutcomes);
      for (const key of cachedOutcomes.keys()) {
        if (!activeSet.has(key)) staged.delete(key);
      }

      const objectLimit = mbdObjectLimitForSearch(search);
      const refnos = Number.isFinite(objectLimit)
        ? requestedRefnos.slice(0, objectLimit)
        : requestedRefnos;
      const deferredRefnos = Number.isFinite(objectLimit)
        ? requestedRefnos.slice(objectLimit)
        : [];

      const currentInputs = JSON.stringify([requestedRefnos, params.get('output_project'), params.get('mbdBackend'), params.get('mbdBackendPort')]);
      const extending = currentInputs === lastSelectedInputs && refnos.length > lastLoadedCount;

      const channel = 'api' as const;
      const partialEnabled = isMbdPartialEnabled(params.get('mbd_partial'));
      let display = readPresentation(params);
      let redraw: (() => void) | undefined;
      let needsRedraw = false;
      const activePackages = new Map<string, Extract<MbdV2ParseResult, { ok: true }>>();
      presentation = {
        target,
        identity,
        kinds,
        cancelled,
        update(next) {
          if (cancelled()) return;
          const updated = readPresentation(next);
          if (updated.key === display.key) return;
          display = updated;
          if (redraw) redraw();
          else needsRedraw = true;
        },
      };
      /**
       * 多对象同屏时给记录 id 加 `subjectKey:` 前缀：各包的图元 id 编号空间各自
       * 独立（两个对象都能叫 dim-1），`replaceSource` 又是整槽校验、遇重复
       * id 直接抛——不加前缀合并必然失败。
       * 注意按请求列表总长度 `requestedRefnos.length > 1` 判定（#136）：即使 `?mbd_limit=1`
       * 首屏只装第 1 个对象，只要请求列表不止 1 个对象就统一加前缀，确保点「再加载 / 全部加载」
       * 前后已有记录的 `id` 不变。单对象保持裸 id，与旧行为一致。
       */
      const multiRefnos = requestedRefnos.length > 1;
      // 缓存已校验的源数据；呈现和归属数量变化只重排，换项目或契约条件才重取。
      const optionsSignature = JSON.stringify([
        scope,
        params.get('output_project') ?? '',
        params.get('mbdBackend') ?? '',
        params.get('mbdBackendPort') ?? '',
        partialEnabled,
      ]);
      const latestRefresh = options.latestRefresh;
      const affectedRefnoSet = toNormalizedRefnoSet(latestRefresh?.affectedRefnos);
      const affectedDbnumSet = toDbnumSet(latestRefresh?.affectedDbnums);
      const fileLatestSessionsByDbnum = normalizeModelSessions(latestRefresh?.fileLatestSessionsByDbnum);
      const modelSessionsByDbnum = normalizeModelSessions(latestRefresh?.modelSessionsByDbnum)
        ?? (options.retryFailed || extending ? deps.diagnostics.snapshot.value.modelSessionsByDbnum : undefined);

      // A collapsed page can still have cached records. A change while it is
      // deferred must not resurrect those records on the next "load more".
      if (latestRefresh) {
        for (const refno of deferredRefnos) {
          const cached = staged.get(refno);
          if (cached && isSourceAffectedByRefresh(
            refno, cached.outcome, affectedRefnoSet, affectedDbnumSet, fileLatestSessionsByDbnum,
          )) staged.delete(refno);
        }
      }

      const discoveredPipes: string[] = [];
      const mappedPackages = new WeakMap<MbdV2PipeData, {
        label: typeof display.labelPresentation;
        result: ReturnType<typeof mbdV2ToExternalRecords>;
      }>();
      const mapPackage = (payload: MbdV2PipeData) => {
        const { labelPresentation } = display;
        const cached = mappedPackages.get(payload);
        if (cached?.label === labelPresentation) return cached.result;
        const result = mbdV2ToExternalRecords(
          payload, labelPresentation === 'above' ? { labelPresentation } : {},
        );
        mappedPackages.set(payload, { label: labelPresentation, result });
        return result;
      };
      const processParsedOutcome = (
        refno: string,
        parsed: MbdV2ParseResult,
        previousCached: Readonly<{ optionsSignature: string; outcome: MbdSourceLoadOutcome }> | undefined,
        preview = false,
      ): MbdSourceLoadOutcome => {
        try {
          if (!parsed.ok) {
            if (parsed.pipeContainerRefno && toRefnoKey(parsed.pipeContainerRefno) === refno) {
              discoveredPipes.push(refno);
            }
            if (
              latestRefresh !== undefined
              && previousCached !== undefined
              && isNotFoundParseFailure(parsed)
            ) {
              staged.delete(refno);
              failureToasts.delete(refno);
              return {
                refno,
                records: [],
                empty: false,
                deleted: true,
                issues: [],
                skipped: [],
                layoutMode: null,
                notes: ['对象已删除：最新会话中已不存在该对象，标注已撤下'],
                sourceVersion: null,
                isolines: [],
                loadError: null,
              };
            }
            throw new MbdAtomicRejectionError(parsed.error, parsed.issues ?? [], []);
          }
          const { labelPresentation, lodDisabled, presentation3dDisabled, polarEnabled } = display;
          const payload: MbdV2PipeData = parsed.data;
          const channelSkipped = parsed.diagnostics;
          const mapped = mapPackage(payload);
          const skipped = [...channelSkipped, ...mapped.skipped];
          const mappedSkipped = mapped.skipped;
          if (mappedSkipped.length > 0 && !partialEnabled) {
            throw new MbdAtomicRejectionError(
              `对象 ${refno} 整包拒绝：${mappedSkipped.length} 个图元无法映射`
                + `（首个：${mappedSkipped[0]!.id} — ${mappedSkipped[0]!.reason}）`,
              payload.issues,
              skipped,
            );
          }
          const primitiveById = new Map(payload.primitives.map(primitive => [primitive.id, primitive]));
          const pipe = isPipePackage(payload.annotation_type) && !presentation3dDisabled;
          const flatPipe = presentation3dDisabled && !lodDisabled
            && (payload.annotation_type === 'em4_pipe' || payload.annotation_type === 'em9_pipe');
          const info = pipe || flatPipe ? pipeAnnotations(payload.primitives) : undefined;
          const auxiliaryOnly = pipe && payload.annotation_type !== undefined
            && !mapped.records.some(r => 'pipe3d' in r.layout && r.layout.pipe3d)
            && mapped.records.every(r => r.category === 'annotation');
          const stripped = mapped.records.map(record => {
            const item = {
              ...(lodDisabled ? withoutLod(record) : record),
              mbdKind: primitiveById.get(record.id)?.kind,
              ...(pipe ? { mbdPipe: true } : {}),
            };
            if (presentation3dDisabled) {
              const flat = withoutPresentation3d(item);
              const primitive = primitiveById.get(item.id);
              if (!flatPipe || !primitive || !('lines' in flat.layout) || !('lines' in item.layout)) return flat;
              const hint = item.layout.declutter;
              const key = item.adjustmentParent ?? hint?.parentId ?? hint?.group
                ?? info?.get(item.id)?.group ?? item.id;
              const rank = primitive.kind === 'linear_dim' ? (primitive.sub_kind === 'main' ? 5 : 3)
                : primitive.kind === 'angle_dim' || primitive.kind === 'slope_mark' ? 4
                  : primitive.function === '焊点' ? 2 : 1;
              return { ...flat, layout: { ...flat.layout, flatPipe: { key, rank } } };
            }
            if (!pipe) return item;
            const pipeInfo = info?.get(record.id);
            if (lodDisabled) return { ...item, pipeUnrestricted: true, ...(pipeInfo ? { pipeInfo } : {}) };
            const scoped = {
              ...item,
              ...(pipeInfo ? { pipeInfo } : {}),
              ...(auxiliaryOnly ? { pipeAuxiliary: true } : {}),
            };
            const source = primitiveById.get(record.id);
            if (!source) return scoped;
            const nodes = new Set([...(source.node_refnos ?? []), source.object_refno]
              .map(node => toRefnoKey(node)).filter(Boolean));
            return nodes.size ? { ...scoped, pipeNodes: [...nodes] } : scoped;
          });
          // 只有通用端点明确声明了 `payload.subject.refno` 时才按归属对象跨输入去重；
          // 未声明 `subject` 的老管道包 / 合成夹具按输入 `refno` 各自隔离，避免被占位 `branch_refno` 误并。
          const declaredSubjectKey = toRefnoKey(payload.subject?.refno);
          const qualifyPrefix = declaredSubjectKey || refno;
          const qualify = (id: string): string =>
            id.startsWith(`${qualifyPrefix}:`) ? id : `${qualifyPrefix}:${id}`;
          const records = multiRefnos
            ? stripped.map(record => ({
              ...record,
              mbdSubjectRefno: qualifyPrefix,
              id: qualify(record.id),
              ...(record.adjustmentParent ? { adjustmentParent: qualify(record.adjustmentParent) } : {}),
              ...(record.mbdInspection?.roomPoint
                ? { mbdInspection: { ...record.mbdInspection, roomPoint: qualify(record.mbdInspection.roomPoint) } } : {}),
              ...(record.mbd ? { mbd: {
                ...record.mbd,
                input: refno,
                companionOf: record.mbd.companionOf ? qualify(record.mbd.companionOf) : undefined,
              } } : {}),
              sourceLabel: `MBD: ${qualify(record.id)}`,
              ...(record.chainId !== undefined ? { chainId: qualify(record.chainId) } : {}),
              layout: qualifyGroups({ ...record.layout, id: qualify(record.id) }, qualify),
            }))
            : stripped.map(record => ({ ...record, mbdSubjectRefno: qualifyPrefix }));
          const empty = payload.primitives.length === 0 && channelSkipped.length === 0;
          const okOutcome: MbdSourceLoadOutcome = {
            refno,
            ...(deps.personal && !preview ? { raw: payload } : {}),
            ...(declaredSubjectKey ? { subjectKey: declaredSubjectKey } : {}),
            records,
            empty,
            issues: payload.issues,
            ...(mapped.pipeReference ? { pipeReference: mapped.pipeReference } : {}),
            skipped,
            layoutMode: payload.meta.layout_mode ?? null,
            sourceVersion: payload.meta.source_version ?? null,
            isolines: payload.meta.isolines ?? [],
            designMillimetres: payload.meta.geometry_space === 'source_mm'
              && payload.meta.source_to_design?.length === 16
              && payload.meta.source_to_design.every((v, i) => v === (i === 15 ? 1 : i % 5 === 0 ? 0.001 : 0)),
            coverage: payload.meta.coverage ?? null,
            annotationType: payload.annotation_type ?? null,
            subject: payload.subject ?? null,
            loadError: null,
            notes: [
              ...payload.meta.notes,
              ...(empty
                ? [
                  '本对象没有可显示的标注：后端返回 0 个图元'
                    + (payload.issues.length > 0 ? '，原因见上面的诊断' : '，也没有给出原因'),
                ]
                : []),
              ...(lodDisabled ? ['mbd_lod=0：已关闭分级显示（LOD），每条尺寸照常出图'] : []),
              ...(presentation3dDisabled
                ? ['mbd_3d=0：已关闭三维标注呈现，长度尺寸按求解器原位几何平面出图，标签按原位文字出图']
                : []),
              ...(polarEnabled
                ? ['mbd_polar=1 已退役：管道极坐标摆位由求解器完成，前端不再二次放置']
                : []),
              ...(labelPresentation === 'above'
                ? ['mbd_label=above：长度尺寸的数字浮在线上方、尺寸线不切段（ISO 读法，试验开关）']
                : []),
              ...(mappedSkipped.length > 0
                ? [
                  `mbd_partial=1：允许部分显示，已跳过 ${mappedSkipped.length} 个图元`
                    + `（首个：${mappedSkipped[0]!.id} — ${mappedSkipped[0]!.reason}）`,
                ]
                : []),
              ...(channelSkipped.length > 0
                ? [
                  `契约层跳过 ${channelSkipped.length} 个图元`
                    + `（首个：${channelSkipped[0]!.id} — ${channelSkipped[0]!.reason}）`,
                ]
                : []),
            ],
          };
          if (!preview) {
            activePackages.set(refno, parsed);
            staged.set(refno, { optionsSignature, outcome: okOutcome, parsed });
          }
          return okOutcome;
        } catch (error) {
          if (!preview) staged.delete(refno);
          const rejection = error instanceof MbdAtomicRejectionError ? error : null;
          return {
            refno,
            records: [],
            empty: false,
            issues: rejection?.issues ?? [],
            skipped: rejection?.skipped ?? [],
            layoutMode: null,
            notes: [],
            sourceVersion: null,
            isolines: [],
            loadError: error instanceof Error ? error.message : String(error),
          };
        }
      };

      const errorToOutcome = (refno: string, error: unknown): MbdSourceLoadOutcome => {
        staged.delete(refno);
        const rejection = error instanceof MbdAtomicRejectionError ? error : null;
        return {
          refno,
          records: [],
          empty: false,
          issues: rejection?.issues ?? [],
          skipped: rejection?.skipped ?? [],
          layoutMode: null,
          notes: [],
          sourceVersion: null,
          isolines: [],
          loadError: error instanceof Error ? error.message : String(error),
        };
      };

      const outcomes: (MbdSourceLoadOutcome | null)[] = Array.from(
        { length: refnos.length },
        () => null,
      );
      const toFetch: { index: number; refno: string }[] = [];
      for (let i = 0; i < refnos.length; i += 1) {
        const refno = refnos[i]!;
        const previousCached = cachedOutcomes.get(refno);
        if (
          previousCached !== undefined
          && previousCached.optionsSignature === optionsSignature
          && (latestRefresh === undefined
            ? options.modelVisibilityChanged === true || options.retryFailed === true || extending
            : !isSourceAffectedByRefresh(
              refno,
              previousCached.outcome,
              affectedRefnoSet,
              affectedDbnumSet,
              fileLatestSessionsByDbnum,
            ))
        ) {
          outcomes[i] = processParsedOutcome(refno, previousCached.parsed, previousCached);
        } else {
          toFetch.push({ index: i, refno });
        }
      }

      const fetchOptions: MbdV2FetchOptions = {
        partial: partialEnabled,
        signal: abortController.signal,
        ...(followsMbdModel(search) ? { retryOnTimeout: true } : {}),
      };
      let batchFallbackNote: string | undefined;
      if (toFetch.length >= 2 && deps.fetchObjectsData) {
        try {
          const batch = await deps.fetchObjectsData(
            toFetch.map(item => item.refno),
            fetchOptions,
          );
          if (cancelled()) return;
          batchFallbackNote = batch.fallbackNote;
          for (let i = 0; i < toFetch.length; i += 1) {
            const { index, refno } = toFetch[i]!;
            const parsed = batch.results[i] ?? { ok: false as const, error: '批量响应缺少对应条目' };
            outcomes[index] = processParsedOutcome(refno, parsed, cachedOutcomes.get(refno));
          }
        } catch (error) {
          if (cancelled() || isAbortError(error)) return;
          for (const { index, refno } of toFetch) {
            outcomes[index] = errorToOutcome(refno, error);
          }
        }
      } else if (toFetch.length > 0) {
        let nextCursor = 0;
        const workers = Array.from(
          { length: Math.min(MBD_FETCH_CONCURRENCY, toFetch.length) },
          async () => {
            while (nextCursor < toFetch.length) {
              if (cancelled()) return;
              const cursor = nextCursor;
              nextCursor += 1;
              const { index, refno } = toFetch[cursor]!;
              try {
                const parsed = await deps.fetchPipeData(refno, fetchOptions);
                if (cancelled()) return;
                outcomes[index] = processParsedOutcome(refno, parsed, cachedOutcomes.get(refno));
              } catch (error) {
                if (cancelled() || isAbortError(error)) return;
                outcomes[index] = errorToOutcome(refno, error);
              }
            }
          },
        );
        await Promise.all(workers);
      }

      // 中途被顶替 / 宿主作废 / 任一包因取消而中途收手：整体放弃，不提交半批。
      if (cancelled() || outcomes.includes(null)) return;
      // 先确认整批仍属当前模型。只有自动模式可以把直接装载的 PIPE 换成 BRAN。
      if (discoveredPipes.length && followsMbdModel(search) && deps.discoverPipes?.(discoveredPipes)) {
        // 整批已经结束。管线展开后，复用仍在清单内的成功项。
        if (!cancelled()) {
          cachedOutcomes.clear();
          for (const [refno, entry] of staged) {
            if (!discoveredPipes.includes(refno)) cachedOutcomes.set(refno, entry);
          }
        }
        return;
      }

      // 归属对象去重：多个子构件（例如同一台设备下的多个 NOZZ，或同一支架下的多根 SCTN）
      // 解析到同一个 `subjectKey` 时，只保留首次出现的记录，后续包归并说明而不重复提交图元。
      const seenSubjects = new Set<string>();
      const results: MbdSourceLoadOutcome[] = (outcomes as readonly MbdSourceLoadOutcome[]).map(
        (result) => {
          if (result.loadError !== null || result.deleted === true) return result;
          const subjectKey = result.subjectKey;
          if (!subjectKey) return result;
          if (seenSubjects.has(subjectKey)) {
            return {
              ...result,
              records: [],
              empty: false,
              deduplicatedInto: subjectKey,
              notes: [`已归并至归属对象 ${subjectKey}，不重复绘制图元`],
            };
          }
          seenSubjects.add(subjectKey);
          return result;
        },
      );

      if (needsRedraw) {
        for (const [index, result] of results.entries()) {
          const parsed = activePackages.get(result.refno);
          if (parsed && !result.deduplicatedInto) {
            results[index] = processParsedOutcome(result.refno, parsed, undefined);
          }
        }
      }
      const allRecords = results.flatMap(result => result.records);
      const sources: MbdDiagnosticsSourceSnapshot[] = results.map(
        ({ records: _records, subjectKey: _subjectKey, raw: _raw, ...source }) => source,
      );
      const { packages, failed, empty, accepted } = mbdPackages(sources);

      // 合并所有成功包的记录，一次性整槽提交。合并级失败（理论上只剩跨包
      // 重复 id 之外的情形）兜底成整槽清空 + 失败进诊断，不抛给调用方。
      const sourceId = refnos.join(',');
      // 隔离属于查看器。关闭面板后换源，即使新旧输入指向相同归属，也应解除隔离。
      if (lastSource !== null && lastSource !== sourceId) target.externalRegistry?.isolatePipe(null);
      lastSource = sourceId;
      let commitError: string | null = null;
      try {
        target.replaceExternalSource('mbd', allRecords);
      } catch (error) {
        commitError = error instanceof Error ? error.message : String(error);
        target.replaceExternalSource('mbd', []);
      }

      cachedOutcomes.clear();
      if (!commitError) {
        lastSelectedInputs = currentInputs;
        lastLoadedCount = refnos.length;
        staged.forEach((value, refno) => cachedOutcomes.set(refno, value));
      }

      // 聚合写诊断：顶层字段保留给现有面板读取点（`DimensionPanelDock` 不改
      // 也能工作），逐源明细进 `sources`。
      const summarizeFailures = (): string | null => {
        if (failed.length === 0) return null;
        if (refnos.length === 1 && !multiRefnos) return failed[0]!.loadError;
        const details = failed
          .map(source => `${source.refno} — ${source.loadError}`)
          .join('；');
        return `${failed.length}/${packages.length} 个包装载失败：${details}`;
      };
      const loadError = commitError ?? summarizeFailures();
      const sourceNotes = sources.flatMap(
        source => source.notes.map(note => (multiRefnos ? `${source.refno}：${note}` : note)),
      );
      deps.diagnostics.set({
        channel,
        sourceId,
        sources,
        deferredRefnos,
        issues: packages.flatMap(source => source.issues),
        skipped: packages.flatMap(source => source.skipped),
        layoutMode: packages.find(source => source.layoutMode !== null)?.layoutMode ?? null,
        notes: filterNotes(target, batchFallbackNote ? [...sourceNotes, batchFallbackNote] : sourceNotes),
        sourceVersion: packages.find(source => source.sourceVersion !== null)?.sourceVersion ?? null,
        isolines: packages.flatMap(source => source.isolines),
        ...(modelSessionsByDbnum !== undefined ? { modelSessionsByDbnum } : {}),
        ...(loadError !== null ? { loadError } : {}),
      });

      const present = results.map(r => r.records);
      const shown = sources.slice();
      if (!commitError) {
        // 只替换 MBD 槽，保留排管间距和个人预览的绑定。诊断不重发装载提示。
        redraw = () => {
          if (cancelled()) return;
          const next = results.map((result, i) => {
            const parsed = activePackages.get(result.refno);
            if (!parsed || result.deduplicatedInto) return { records: present[i]!, source: shown[i]! };
            const { records, subjectKey: _key, raw: _raw, ...source } =
              processParsedOutcome(result.refno, parsed, undefined, true);
            return { records, source };
          });
          const problem = next.find((item, i) => !shown[i]?.loadError && item.source.loadError);
          if (problem) {
            toastFailure(problem.source.refno, problem.source.loadError!);
            return;
          }
          try {
            target.replaceExternalSource('mbd', next.flatMap(r => r.records));
          } catch (error) {
            toastFailure(sourceId, error instanceof Error ? error.message : String(error));
            return;
          }
          for (const [i, item] of next.entries()) {
            present[i] = item.records;
            shown[i] = item.source;
          }
          const current = shown.slice();
          const notes = current.flatMap(s => s.notes.map(note => multiRefnos ? s.refno + '：' + note : note));
          deps.diagnostics.set({ ...deps.diagnostics.snapshot.value, sources: current,
            notes: filterNotes(target, batchFallbackNote ? [...notes, batchFallbackNote] : notes) });
        };
      }
      if (deps.personal && !commitError) {
        const subjects = results.flatMap((r, i) => {
          if (!r.raw || r.deduplicatedInto || r.loadError || r.skipped.length || r.deleted) return [];
          const raw = r.raw;
          return [{ raw, apply: (data: MbdV2PipeData) => {
            if (cancelled()) throw new Error('模型已切换，请等待重新加载。');
            const parsed = { ok: true as const, data, diagnostics: [] };
            const rendered = processParsedOutcome(r.refno, parsed, undefined, true);
            if (rendered.loadError || rendered.skipped.length) throw new Error(rendered.loadError ?? '预览缺少图元');
            const next = present.slice();
            next[i] = rendered.records;
            target.replaceExternalSource('mbd', next.flat());
            activePackages.set(r.refno, parsed);
            present[i] = rendered.records;
            const { records: _records, subjectKey: _subject, raw: _raw, ...source } = rendered;
            shown[i] = source;
            const updated = shown.slice();
            const visible = mbdPackages(updated).packages;
            deps.diagnostics.set({ ...deps.diagnostics.snapshot.value, sources: updated,
              issues: visible.flatMap(s => s.issues), notes: filterNotes(target, visible.flatMap(s => s.notes)) });
          } }];
        });
        deps.personal.bind(subjects, deps.scope?.() ?? { project: '', user: '' });
      } else {
        deps.personal?.detach();
      }

      for (const source of sources) {
        if (source.loadError !== null) toastFailure(source.refno, source.loadError);
        else failureToasts.delete(source.refno);
      }
      if (commitError !== null) {
        toastFailure(refnos.join(','), commitError);
      }
      for (const source of failed) {
        console.warn('[dimension-v2] MBD annotations unavailable', source.refno, source.loadError);
      }
      if (commitError !== null) {
        console.warn('[dimension-v2] MBD annotations unavailable', commitError);
      }

      const describeEmpty = (): string | null => {
        if (empty.length === 0) return null;
        if (empty.length === 1) {
          const [only] = empty;
          return `MBD 标注：${mbdSubjectRefno(only!)} 没有可显示的标注（后端返回 0 个图元），`
            + (only!.issues.length > 0 ? '原因见尺寸面板' : '后端没有给出原因');
        }
        const listed = empty.slice(0, 3).map(mbdSubjectRefno).join('、');
        return `MBD 标注：${empty.length} 个对象没有可显示的标注（${listed}`
          + `${empty.length > 3 ? ' 等' : ''}），详见尺寸面板`;
      };
      const emptyToast = describeEmpty();
      if (emptyToast !== null && emptyToast !== lastEmptyToast) {
        deps.emitToast({ message: emptyToast, level: 'warning' });
      }
      lastEmptyToast = emptyToast;

      const errorCount = accepted
        .flatMap(source => source.issues)
        .filter(issue => issue.severity === 'error')
        .length;
      if (errorCount > 0) {
        deps.emitToast({
          message: `MBD 标注存在 ${errorCount} 条 error 诊断，详见尺寸面板`,
          level: 'error',
        });
      }
    },
    invalidate() {
      presentation = undefined;
      cachedOutcomes.clear();
      deps.personal?.detach();
      syncVersion += 1;
      failureToasts.clear();
      lastEmptyToast = null;
      activeAbortController?.abort();
      lastSelectedInputs = '';
      lastLoadedCount = 0;
      activeAbortController = null;
    },
  };
}
