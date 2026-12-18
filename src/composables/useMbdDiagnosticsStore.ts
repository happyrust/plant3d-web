import { shallowRef } from 'vue';
import type { ShallowRef } from 'vue';

import type { MbdPipeReference, MbdV2Isoline, MbdV2Issue, MbdV2SourceVersion } from '@/dimension';

export type MbdDiagnosticsChannel = 'api';

/**
 * 每个已处理输入保留一条诊断。多个子构件可指向同一个标注包，只有第一份计入聚合结果。
 * `issues[].refno` 指向产生问题的构件，标注包归属由 `subject` 给出。
 */
export type MbdDiagnosticsSourceSnapshot = Readonly<{
  /** 输入对象的 refno（`mbd_refno` 列表里那一项，已归一化）。 */
  refno: string;
  /** 无线性尺寸管包的端点参考，独立于视口分级和图元筛选。 */
  pipeReference?: MbdPipeReference;
  /** 该包后端排版 issues，对标 PML wronglines。 */
  issues: readonly MbdV2Issue[];
  /** 该包通道与映射层跳过的图元诊断。 */
  skipped: readonly Readonly<{ id: string; reason: string }>[];
  /** 该包求解器自报的排版模式（`meta.layout_mode`）；缺省时为 null。 */
  layoutMode: string | null;
  /** 该包求解器自报的排版备注（`meta.notes`）与同步层追加的调试提示。 */
  notes: readonly string[];
  /** 该包求解器自报的数据时点（`meta.source_version`）；缺省 / `null` 时为 null。 */
  sourceVersion: MbdV2SourceVersion | null;
  /** 该包求解器自报的直段表（`meta.isolines`）；缺省 / `null` 时为空数组。 */
  isolines: readonly MbdV2Isoline[];
  /** 支管轴线与 PTSET 同为设计世界毫米坐标。 */
  supportAxisVerified?: boolean;
  /**
   * 该包求解器声明的产出类别（`meta.coverage`）；缺省 / `null` = 未声明，
   * 面板只按覆盖声明判不完整，未声明的不报（#144）。
   */
  coverage?: readonly string[] | null;
  /**
   * 该包的 MBD 标注类型（契约 `annotation_type`，#103 M7）；`null` = 负载没声明（老后端的管道包），
   * 装载失败的包缺省。面板据它挑「标注不完整」的期望集、在诊断里标类型名。
   */
  annotationType?: string | null;
  /** 该包的归属对象（契约 `subject`）；`null` = 负载没声明，装载失败的包缺省。 */
  subject?: Readonly<{ refno: string; noun: string }> | null;
  /**
   * 空包（票 134）：取数、契约、映射都过了，负载里一个图元都没有。按负载判，不按提交的记录数——`mbd_kinds` 把记录滤光
   * 不算空包；装载失败的包是 `false`。面板据它在标题下写「为什么没有标注」。缺省 = 调用方没说（旧调用方、测试替身），
   * 面板不猜。
   */
  empty?: boolean;
  /**
   * 对象在「取最新」后确认已从最新会话删除（#142）：标注已撤下，诊断写明已删除，
   * 不算装载失败（`loadError === null`）。
   */
  deleted?: boolean;
  /**
   * 同一轮多对象同步中，该输入子构件与前面某个输入归属到同一个 `subject.refno`（例如同一台设备下的多个 NOZZ
   * 或同一支架下的多根 SCTN），已归并去重不再重复提交图元。
   */
  deduplicatedInto?: string | null;
  /**
   * 该包通道级装载失败原因（API 传输、契约错误或单包原子拒绝）；成功时为 null。
   * 逐包拒绝（2026-11-02）下一包失败只记在这里，不掀翻其它包。
   */
  loadError: string | null;
}>;

export type MbdDiagnosticsSnapshot = Readonly<{
  loadedAt: number | null;
  channel: MbdDiagnosticsChannel | null;
  /**
   * 全部来源的 refno 逗号拼接（`mbd_refno=A,B` → `A,B`）；单源时就是那个
   * refno，与旧语义一致。无来源时为 null。
   */
  sourceId: string | null;
  /** 聚合视图：各包的诊断按首次出现顺序拼接，已归并的输入不重复计数。 */
  issues: readonly MbdV2Issue[];
  /** 每个标注包的跳过明细只计一次。 */
  skipped: readonly Readonly<{ id: string; reason: string }>[];
  /** 聚合视图：第一个非空源的排版模式；全缺省时为 null。 */
  layoutMode: string | null;
  /** 聚合视图：各源 `notes` 顺序拼接；多源时每条加 `refno：` 前缀便于归因。 */
  notes: readonly string[];
  /**
   * 聚合视图：第一个非空源的数据时点；全缺省时为 null。多源各报各的时点，
   * 需要逐包对账时读 `sources[].sourceVersion`。
   */
  sourceVersion: MbdV2SourceVersion | null;
  /**
   * 聚合视图：各源 `isolines` 顺序拼接。注意各来源的 `index` 编号空间各自
   * 独立，跨源同号直段在聚合表里并存——按源区分请读 `sources[].isolines`。
   */
  isolines: readonly MbdV2Isoline[];
  /** 聚合视图：任一源失败时的汇总句（单源即原句）；全部成功时为 null。 */
  loadError: string | null;
  /** 按输入顺序保留归属、归并去向和失败原因，无来源或旧调用方未给时为空数组。 */
  sources: readonly MbdDiagnosticsSourceSnapshot[];
  /**
   * 超过单次装载对象上限（#136，缺省前 32 个对象）而暂未拉取的对象 refno 列表（保序）；
   * 全部已装载或未超限时为空数组。
   */
  deferredRefnos: readonly string[];
  /**
   * 当前三维模型各设计库所在的模型会话号（`dbnum -> sesno`，#142）：
   * 面板据此核对标注包的 `sourceVersion` 是否与三维模型会话一致。
   */
  modelSessionsByDbnum?: Readonly<Record<number, number>>;
}>;

type MbdDiagnosticsUpdate =
  Omit<
    MbdDiagnosticsSnapshot,
    'loadedAt' | 'loadError' | 'layoutMode' | 'notes' | 'sourceVersion' | 'isolines' | 'sources' | 'deferredRefnos'
  >
  & Readonly<{
    layoutMode?: string | null;
    notes?: readonly string[];
    sourceVersion?: MbdV2SourceVersion | null;
    isolines?: readonly MbdV2Isoline[] | null;
    loadError?: string | null;
    sources?: readonly MbdDiagnosticsSourceSnapshot[];
    deferredRefnos?: readonly string[];
  }>;

export type MbdDiagnosticsStore = Readonly<{
  snapshot: ShallowRef<MbdDiagnosticsSnapshot>;
  set(next: MbdDiagnosticsUpdate): void;
  clear(): void;
}>;

const EMPTY_SNAPSHOT: MbdDiagnosticsSnapshot = {
  loadedAt: null,
  channel: null,
  sourceId: null,
  issues: [],
  skipped: [],
  layoutMode: null,
  notes: [],
  sourceVersion: null,
  isolines: [],
  loadError: null,
  sources: [],
  deferredRefnos: [],
};

const snapshot = shallowRef<MbdDiagnosticsSnapshot>(EMPTY_SNAPSHOT);

/** 最近一次 MBD 装载的诊断单例，ViewerPanel 写入、尺寸面板读取。 */
export function useMbdDiagnosticsStore(): MbdDiagnosticsStore {
  return {
    snapshot,
    set(next) {
      snapshot.value = {
        ...next,
        layoutMode: next.layoutMode ?? null,
        notes: next.notes ?? [],
        sourceVersion: next.sourceVersion ?? null,
        isolines: next.isolines ?? [],
        loadError: next.loadError ?? null,
        sources: next.sources ?? [],
        deferredRefnos: next.deferredRefnos ?? [],
        loadedAt: Date.now(),
      };
    },
    clear() {
      snapshot.value = EMPTY_SNAPSHOT;
    },
  };
}
