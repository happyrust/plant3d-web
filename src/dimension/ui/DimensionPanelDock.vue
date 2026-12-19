<script setup lang="ts">
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  shallowRef,
  watch,
} from 'vue';

import { formatPipeReference } from '../adapters/mbdV2ExternalAnnotations';
import { externalDimensionCategory } from '../adapters/normalizeExternalDimensions';
import { createRebindEditSession } from '../interaction/editSession';
import { DEFAULT_DIMENSION_FORMAT } from '../kernel/format';

import {
  isDimensionRebindAction,
  isExternalDimensionRecord,
  isMbdChainSegment,
  rebindActionSlot,
} from './dimensionBoundActions';
import DimensionSemanticList from './DimensionSemanticList.vue';
import DimensionToolbar from './DimensionToolbar.vue';
import EquipmentNozzles from './EquipmentNozzles.vue';
import { expectedKindsFor, mbdAnnotationTypeLabel } from './mbdAnnotationTypes';
import MbdChainPanel from './MbdChainPanel.vue';
import {
  MBD_DROPPED_PRIMITIVE_RULE_ID,
  mbdDroppedPrimitivesHeadline,
  summarizeMbdDroppedPrimitives,
} from './mbdDroppedPrimitives';
import { summarizeMbdEmptyReasons } from './mbdEmptyReasons';
import {
  groupMbdRecordsByFunction,
  mbdFunctionGroupVisibility,
  mbdFunctionOf,
  toggleGroupHidden,
} from './mbdFunctionGroups';
import MbdObjectInspection from './MbdObjectInspection.vue';
import MbdPersonalPanel from './MbdPersonalPanel.vue';
import MbdPipePanel from './MbdPipePanel.vue';
import PipeInformationPanel from './PipeInformationPanel.vue';

import type { DimensionBoundAction } from './dimensionBoundActions';
import type { MbdDroppedPrimitive } from './mbdDroppedPrimitives';
import type { MbdPrimitive } from '../adapters/mbdV2Contract';
import type { ExternalDimensionRecord } from '../adapters/normalizeExternalDimensions';
import type { UserDimensionRecord } from '../domain/types';
import type { DimensionSessionStatus } from '../interaction/pointerController';
import type { LayoutResult } from '../kernel/types';

import { branchEntry } from '@/clearance/access/accessKind';
import { activeMbdRefnos, hasMbdModelRoots } from '@/composables/mbdModelTargets';
import { mbdPackages, mbdSourceState, mbdSubjectRefno } from '@/composables/mbdPackages';
import {
  useMbdDiagnosticsStore,
  type MbdDiagnosticsSnapshot,
} from '@/composables/useMbdDiagnosticsStore';
import {
  MBD_INITIAL_OBJECT_LIMIT,
  mbdObjectLimitForSearch,
} from '@/composables/useMbdExternalSync';
import { usePipeInformationStore } from '@/composables/usePipeInformationStore';
import { useUserStore } from '@/composables/useUserStore';
import { useViewerContext } from '@/composables/useViewerContext';
import { emitToast } from '@/ribbon/toastBus';
import {
  appendMbdRefno,
  followsMbdModel,
  formatMbdRefnos,
  removeMbdRefno,
} from '@/utils/mbdRefnoParam';
import {
  appendRefno,
  formatRefnoList,
  parseRefnoList,
  removeRefno,
  SHOW_REFNO_PARAM,
} from '@/utils/refnoListParam';

type DimensionListItem = UserDimensionRecord | ExternalDimensionRecord;

defineProps<{
  params?: {
    params: unknown;
    api: unknown;
    containerApi: unknown;
  };
}>();

const viewerContext = useViewerContext();
const userStore = useUserStore();
const documentState = shallowRef(
  viewerContext.dimensionSystem.value?.document.state ?? null,
);
const externalRecords = shallowRef<readonly ExternalDimensionRecord[]>(
  viewerContext.dimensionSystem.value?.externalRegistry.snapshot.records ?? [],
);
const hiddenExternalIds = shallowRef<readonly string[]>(
  [...(viewerContext.dimensionSystem.value?.externalRegistry.snapshot.hiddenIds ?? [])],
);
const pipeFocus = shallowRef<import('../viewport/pipeDisplayPolicy').PipeFocusState | null>(null);
const isolatedPipe = ref<string | null>(null);
const pipeSubjects = shallowRef<ReadonlySet<string>>(new Set());
const hiddenByParentIds = shallowRef<ReadonlySet<string>>(new Set());
const selectedId = ref<string | null>(null);
const inspectionSubject = ref('');
const selectedAngle = computed(() => {
  const id = selectedId.value;
  if (!id || hiddenExternalIds.value.includes(id)) return null;
  const record = externalRecords.value.find(item => item.id === id);
  if (record?.source !== 'mbd' || !('lines' in record.layout) || record.layout.pipe3d !== 'angle') return null;
  if (isolatedPipe.value && record.mbdSubjectRefno !== isolatedPipe.value) return null;
  return record.layout.arcs?.length ? record : null;
});
const restoreAngleView = shallowRef<(() => boolean) | null>(null);
watch([selectedAngle, () => viewerContext.dimensionSystem.value], () => { restoreAngleView.value = null; });

function toggleAnglePlane(): void {
  if (restoreAngleView.value) {
    const restored = restoreAngleView.value();
    restoreAngleView.value = null;
    if (!restored) emitToast({ level: 'warning', message: '原视角已失效，请重新定位角度' });
    return;
  }
  restoreAngleView.value = viewerContext.dimensionSystem.value?.focusSelectedAnglePlane() ?? null;
  if (!restoreAngleView.value) emitToast({ level: 'warning', message: '当前视口无法正对该角度平面' });
}

/** 最近一次完整布局（`viewport.subscribeLayouts`），用来读 `derived.lodHidden` 这类逐帧结果。 */
const viewportLayouts = shallowRef<readonly LayoutResult[]>(
  viewerContext.dimensionSystem.value?.viewport.getLayouts() ?? [],
);

/** 显示模式（见下「显示模式」段）；先于订阅声明，viewport 一出现就按 URL 校准。 */
type MbdDisplayMode = 'engineering' | 'inspection';

function readMbdDisplayMode(): MbdDisplayMode {
  if (typeof window === 'undefined') return 'engineering';
  return new URLSearchParams(window.location.search).get('mbd_mode')?.trim() === 'inspection'
    ? 'inspection'
    : 'engineering';
}

const mbdDisplayMode = ref<MbdDisplayMode>(readMbdDisplayMode());

let unsubscribeDocument: (() => void) | null = null;
let unsubscribeSelection: (() => void) | null = null;
let unsubscribeExternal: (() => void) | null = null;
let unsubscribeLayouts: (() => void) | null = null;
let unsubscribeSession: (() => void) | null = null;
const sessionStatus = shallowRef<DimensionSessionStatus | null>(null);

watch(
  () => viewerContext.dimensionSystem.value,
  (system) => {
    unsubscribeDocument?.();
    unsubscribeDocument = null;
    unsubscribeSelection?.();
    unsubscribeSelection = null;
    unsubscribeExternal?.();
    unsubscribeExternal = null;
    unsubscribeLayouts?.();
    unsubscribeLayouts = null;
    unsubscribeSession?.();
    unsubscribeSession = null;
    sessionStatus.value = null;
    documentState.value = system?.document.state ?? null;
    externalRecords.value = system?.externalRegistry.snapshot.records ?? [];
    hiddenExternalIds.value = [
      ...(system?.externalRegistry.snapshot.hiddenIds ?? []),
    ];
    selectedId.value = system?.viewport.getSelection() ?? null;
    hiddenByParentIds.value = new Set();
    isolatedPipe.value = null;
    pipeSubjects.value = new Set();
    viewportLayouts.value = system?.viewport.getLayouts() ?? [];
    pipeFocus.value = system?.viewport.getPipeFocus?.() ?? null;
    if (system) {
      unsubscribeDocument = system.document.subscribe((state) => {
        documentState.value = state;
      });
      unsubscribeSelection = system.viewport.subscribeSelection((dimensionId) => {
        selectedId.value = dimensionId;
      });
      unsubscribeExternal = system.externalRegistry.subscribe((snapshot) => {
        externalRecords.value = snapshot.records;
        hiddenExternalIds.value = [...snapshot.hiddenIds];
        hiddenByParentIds.value = snapshot.hiddenByParentIds;
        isolatedPipe.value = snapshot.isolatedPipe;
        pipeSubjects.value = snapshot.pipeSubjects;
      });
      unsubscribeLayouts = system.viewport.subscribeLayouts((layouts) => {
        viewportLayouts.value = layouts;
        pipeFocus.value = system.viewport.getPipeFocus?.() ?? null;
      });
      unsubscribeSession = system.pointer.subscribeSessionStatus((status) => {
        sessionStatus.value = status;
      });
      // The display mode lives in the URL; a (re)created viewport starts in
      // engineering and is brought in line here.
      system.viewport.setDisplayMode(mbdDisplayMode.value);
    }
  },
  { immediate: true },
);

onUnmounted(() => {
  unsubscribeDocument?.();
  unsubscribeDocument = null;
  unsubscribeSelection?.();
  unsubscribeSelection = null;
  unsubscribeExternal?.();
  unsubscribeExternal = null;
  unsubscribeLayouts?.();
  unsubscribeLayouts = null;
  unsubscribeSession?.();
  unsubscribeSession = null;
});

const mbdDiagnostics = useMbdDiagnosticsStore().snapshot;
const mbdPackageSummary = computed(() => mbdPackages(mbdDiagnostics.value.sources));
const mbdSubjects = computed(() => mbdPackageSummary.value.accepted);
const pipeReferences = computed(() => mbdSubjects.value.flatMap(source => source.pipeReference
  ? [{ refno: mbdSubjectRefno(source), text: formatPipeReference(source.pipeReference), kind: source.pipeReference.kind }]
  : []));
const firstMappedInput = computed(() =>
  mbdSubjects.value.find(source => mbdSubjectRefno(source) !== source.refno));
const mbdSubjectSummary = computed(() => {
  const inputs = mbdDiagnostics.value.sources;
  const { accepted, merged } = mbdPackageSummary.value;
  const mapped = firstMappedInput.value;
  if (!merged.length && !mapped) return '';
  if (inputs.length === 1 && mapped) return `输入 ${mapped.refno} → 归属对象 ${mbdSubjectRefno(mapped)}`;
  const summary = `已处理 ${inputs.length} 个输入，接受 ${accepted.length} 个归属对象的标注包`;
  return merged.length ? `${summary}，已归并 ${merged.length} 个重复输入` : summary;
});

/** 同一来源内尺寸在前、标注在后（ADR 0041 两分）。 */
function byCategory(
  records: readonly ExternalDimensionRecord[],
): readonly ExternalDimensionRecord[] {
  return [
    ...records.filter(record => externalDimensionCategory(record) === 'dimension'),
    ...records.filter(record => externalDimensionCategory(record) === 'annotation'),
  ];
}

/**
 * #103 M1-3：声明了 PML FUNCTION 类别（`mbdFunction`）的 MBD 记录按类别成组、排在列表最后，组头可
 * 整组临时显隐（`mbdFunctionGroups.ts`）；下面原有的分组只排其余记录，没有类别的负载列表一行不变。
 * 管道包的记录不带类别（适配层不写，ADR 0071），所以管道照旧按直段分组。
 */
const mbdFunctionGrouping = computed(() => groupMbdRecordsByFunction(externalRecords.value));
const mbdFunctionGroupToggle = mbdFunctionGroupVisibility(
  () => hiddenExternalIds.value,
  () => viewerContext.dimensionSystem.value?.externalRegistry,
  () => hiddenByParentIds.value,
);

/**
 * MBD 按直段分组（W3-6）：任一 MBD 记录带 `isolineIndex`，MBD 记录就按直段编号升序
 * 成组，没有归属的殿后归「未分段」；其它来源照旧按类别两分。`meta.isolines` 表只供
 * 组头取成员数 / 字高 / OD，本身不触发分组：producer 只发表、图元还没带下标（或
 * `mbd_kinds` 过滤后只剩无归属图元）时，全部记录落进唯一的「未分段」组只是多一层
 * 空组头，不如一行不变。今天的负载（两者都没有）列表一行不变。
 */
const mbdIsolineGrouping = computed(() => mbdFunctionGrouping.value.rest.some(
  record => record.source === 'mbd' && record.isolineIndex !== undefined,
));

// 同一轮内各归属对象的直段独立编号。无归属字段的旧记录仍支持前缀匹配。
const isolineSources = computed(() => {
  const sources = new Map<string, Map<number, MbdDiagnosticsSnapshot['isolines'][number]>>();
  for (const source of mbdSubjects.value) {
    sources.set(mbdSubjectRefno(source), new Map(source.isolines.map(row => [row.index, row])));
  }
  return sources;
});

function sourceRefnoOf(record: ExternalDimensionRecord): string {
  if (mbdDiagnostics.value.sources.length <= 1) return '';
  if (record.mbdSubjectRefno) return record.mbdSubjectRefno;
  const prefix = record.id.split(':', 1)[0]!;
  return isolineSources.value.has(prefix) ? prefix : '';
}

const items = computed<readonly DimensionListItem[]>(() => {
  const user = documentState.value?.records ?? [];
  const { groups, rest } = mbdFunctionGrouping.value;
  const byFunction = groups.flatMap(group => group.records);
  if (!mbdIsolineGrouping.value) return [...user, ...byCategory(rest), ...byFunction];
  // 同步按输入顺序发布，按归属对象首次出现的顺序分组，组内按直段编号排序。
  const buckets = new Map<string, Map<number, ExternalDimensionRecord[]>>();
  const unassigned: ExternalDimensionRecord[] = [];
  for (const record of rest) {
    if (record.source !== 'mbd') continue;
    if (record.isolineIndex === undefined) {
      unassigned.push(record);
      continue;
    }
    const subject = sourceRefnoOf(record);
    let rows = buckets.get(subject);
    if (!rows) buckets.set(subject, rows = new Map());
    const bucket = rows.get(record.isolineIndex);
    if (bucket) bucket.push(record);
    else rows.set(record.isolineIndex, [record]);
  }
  return [
    ...user,
    ...byCategory(rest.filter(record => record.source !== 'mbd')),
    ...[...buckets.values()].flatMap(rows => [...rows.entries()]
      .sort(([a], [b]) => a - b)
      .flatMap(([, records]) => byCategory(records))),
    ...byCategory(unassigned),
    ...byFunction,
  ];
});

const isolinesByIndex = computed(() => new Map(
  mbdDiagnostics.value.isolines.map(isoline => [isoline.index, isoline] as const),
));

function formatMm(value: number): string {
  return `${Number(value.toFixed(2))} mm`;
}

function isolineGroupLabel(index: number, refno: string): string {
  const isoline = mbdDiagnostics.value.sources.length > 1
    ? isolineSources.value.get(refno)?.get(index)
    : isolinesByIndex.value.get(index);
  const title = refno ? `${refno} 直段 ${index}` : `直段 ${index}`;
  if (!isoline) return title;
  return `${title} · 成员 ${isoline.members.length} · 字高 ${formatMm(isoline.cheight_mm)} · OD ${formatMm(isoline.od_mm)}`;
}

function listGroupLabel(item: DimensionListItem): string | null {
  const mbdFunction = isExternalDimensionRecord(item) ? mbdFunctionOf(item) : undefined;
  if (mbdFunction !== undefined) return mbdFunction;
  if (!mbdIsolineGrouping.value || !isExternalDimensionRecord(item) || item.source !== 'mbd') {
    return null;
  }
  return item.isolineIndex === undefined
    ? '未分段'
    : isolineGroupLabel(item.isolineIndex, sourceRefnoOf(item));
}

/** 负载的数据时点（T4.5）：按所有非空源的 `dbnum` 去重保序，单库写 `数据 dbnum@sesno`，多库写 `数据 dbnum@sesno 等 N 库`。 */
const uniqueSourceVersions = computed(() => {
  const raw = mbdDiagnostics.value.sources.length > 0
    ? mbdSubjects.value.map(source => source.sourceVersion).filter(
      (version): version is NonNullable<typeof version> => version !== null && version !== undefined,
    )
    : mbdDiagnostics.value.sourceVersion
      ? [mbdDiagnostics.value.sourceVersion]
      : [];
  const seen = new Set<number>();
  const out: NonNullable<MbdDiagnosticsSnapshot['sourceVersion']>[] = [];
  for (const version of raw) {
    if (seen.has(version.dbnum)) continue;
    seen.add(version.dbnum);
    out.push(version);
  }
  return out;
});

const sourceVersionBadge = computed(() => {
  const versions = uniqueSourceVersions.value;
  if (versions.length === 0) return null;
  const first = versions[0]!;
  return versions.length === 1
    ? `数据 ${first.dbnum}@${first.sesno}`
    : `数据 ${first.dbnum}@${first.sesno} 等 ${versions.length} 库`;
});
const sourceVersionTitle = computed(() => {
  const versions = uniqueSourceVersions.value;
  if (versions.length === 0) return '';
  const seenDb = new Set<string>();
  const databases: string[] = [];
  for (const version of versions) {
    if (version.databases.length > 0) {
      for (const database of version.databases) {
        const entry = `${database.dbnum}@${database.sesno} (${database.db_type})`;
        if (!seenDb.has(entry)) {
          seenDb.add(entry);
          databases.push(entry);
        }
      }
    } else {
      const entry = `${version.dbnum}@${version.sesno}`;
      if (!seenDb.has(entry)) {
        seenDb.add(entry);
        databases.push(entry);
      }
    }
  }
  return `求解器读取的数据库会话：${databases.join('、')}`;
});

/**
 * #142：标注包所依据的会话号与当前三维模型所在会话号不一致时（如不在后端更新范围的库），
 * 在面板上同时写明两个会话号。
 */
const mbdSessionMismatches = computed(() => {
  const modelSessions = mbdDiagnostics.value.modelSessionsByDbnum;
  if (!modelSessions) return [];
  const versions = mbdDiagnostics.value.sources.length > 0
    ? mbdSubjects.value.map(s => s.sourceVersion).filter(Boolean)
    : mbdDiagnostics.value.sourceVersion ? [mbdDiagnostics.value.sourceVersion] : [];
  const seen = new Set<number>();
  const out: { dbnum: number; mbdSesno: number; modelSesno: number }[] = [];
  for (const version of versions) {
    if (!version || seen.has(version.dbnum)) continue;
    const modelSesno = modelSessions[version.dbnum];
    if (typeof modelSesno === 'number' && Number.isFinite(modelSesno) && modelSesno !== version.sesno) {
      seen.add(version.dbnum);
      out.push({ dbnum: version.dbnum, mbdSesno: version.sesno, modelSesno });
    }
  }
  return out;
});

/** #142：「取最新」后发现已在最新会话里删除的对象（标注已撤下，不算装载失败）。 */
const mbdDeletedSources = computed(() =>
  mbdPackageSummary.value.deleted);
const diagnosticsBySeverity = computed(() => {
  const groups: Record<'error' | 'warning' | 'info', MbdDiagnosticsSnapshot['issues'][number][]> = {
    error: [],
    warning: [],
    info: [],
  };
  for (const issue of mbdDiagnostics.value.issues) {
    groups[issue.severity].push(issue);
  }
  return groups;
});
const diagnosticsCount = computed(() =>
  mbdDiagnostics.value.issues.length + mbdDiagnostics.value.skipped.length);
/**
 * 诊断列表承载：后端一次能回上百条 issue（`skipped` 同理），全量渲染意味着展开
 * 一次就要建几百个 DOM 节点，面板本身还会跟着重排。默认每组截断，留一个显式的
 * 「显示全部」口子；条数仍然按全量显示在标题里，不隐瞒规模。
 */
const DIAGNOSTICS_PAGE_SIZE = 50;
const diagnosticsExpanded = ref(false);
const visibleDiagnosticsBySeverity = computed(() => {
  const groups = diagnosticsBySeverity.value;
  const slice = (issues: MbdDiagnosticsSnapshot['issues']) =>
    diagnosticsExpanded.value ? issues : issues.slice(0, DIAGNOSTICS_PAGE_SIZE);
  return {
    error: slice(groups.error),
    warning: slice(groups.warning),
    info: slice(groups.info),
  };
});
const visibleSkippedDiagnostics = computed(() =>
  diagnosticsExpanded.value
    ? mbdDiagnostics.value.skipped
    : mbdDiagnostics.value.skipped.slice(0, DIAGNOSTICS_PAGE_SIZE));

type DiagnosticsSeverity = 'error' | 'warning' | 'info';
type DiagnosticsIssue = MbdDiagnosticsSnapshot['issues'][number];
type DiagnosticsSkipped = MbdDiagnosticsSnapshot['skipped'][number];

/**
 * 多 BRAN 同屏（2026-11-02）：`mbd_refno=A,B` 时后端逐包回诊断，同步层把每包的
 * `issues` / `skipped` 拆进 `sources[]`。聚合视图拍平后分不清哪条属于哪个包——
 * `issues[].refno` 指向的是构件不是包，所以只能按包分组展示。
 *
 * 单源（`sources.length <= 1`）返回 `null`，模板走原来的拍平路径，零变化：
 * 既有的 17 条面板用例、以及所有单 BRAN 链接的观感都不受影响。
 */
const diagnosticsSourceGroups = computed<readonly {
  refno: string;
  annotationTypeLabel: string | null;
  total: number;
  hidden: number;
  failed: boolean;
  status: string;
  subject: string;
  loadError: string | null;
  bySeverity: Record<DiagnosticsSeverity, readonly DiagnosticsIssue[]>;
  visibleBySeverity: Record<DiagnosticsSeverity, readonly DiagnosticsIssue[]>;
  visibleSkipped: readonly DiagnosticsSkipped[];
}[] | null>(() => {
  const sources = mbdDiagnostics.value.sources;
  if (sources.length <= 1) return null;
  const slice = <T>(items: readonly T[]): readonly T[] =>
    diagnosticsExpanded.value ? items : items.slice(0, DIAGNOSTICS_PAGE_SIZE);
  return sources.map(source => {
    const state = mbdSourceState(source);
    const merged = state === 'deduplicated';
    const subject = mbdSubjectRefno(source);
    const status = {
      deduplicated: `已归并至 ${source.deduplicatedInto}`,
      rejected: '失败',
      deleted: '已删除',
      empty: '空包',
      degraded: '部分显示',
      ok: '正常',
    }[state];
    const bySeverity: Record<DiagnosticsSeverity, DiagnosticsIssue[]> = {
      error: [],
      warning: [],
      info: [],
    };
    for (const issue of merged ? [] : source.issues) {
      bySeverity[issue.severity].push(issue);
    }
    const visibleBySeverity: Record<DiagnosticsSeverity, readonly DiagnosticsIssue[]> = {
      error: slice(bySeverity.error),
      warning: slice(bySeverity.warning),
      info: slice(bySeverity.info),
    };
    const visibleSkipped = merged ? [] : slice(source.skipped);
    const total = merged ? 0 : source.issues.length + source.skipped.length;
    const shown = visibleBySeverity.error.length
      + visibleBySeverity.warning.length
      + visibleBySeverity.info.length
      + visibleSkipped.length;
    return {
      refno: source.refno,
      annotationTypeLabel: mbdAnnotationTypeLabel(source.annotationType),
      total,
      hidden: total - shown,
      failed: state === 'rejected',
      status,
      subject: merged || subject === source.refno ? '' : subject,
      loadError: state === 'rejected' ? source.loadError : null,
      bySeverity,
      visibleBySeverity,
      visibleSkipped,
    };
  });
});

/** 单源时标在诊断标题上的标注类型名（多源时标在各包组头上）；老后端没声明类型就不标。 */
const singleSourceAnnotationTypeLabel = computed(() => {
  const sources = mbdDiagnostics.value.sources;
  return sources.length === 1 ? mbdAnnotationTypeLabel(sources[0]?.annotationType) : null;
});

const hiddenDiagnosticsCount = computed(() => {
  const groups = diagnosticsSourceGroups.value;
  if (groups) return groups.reduce((total, group) => total + group.hidden, 0);
  const shown = Object.values(visibleDiagnosticsBySeverity.value)
    .reduce((total, issues) => total + issues.length, 0)
    + visibleSkippedDiagnostics.value.length;
  return diagnosticsCount.value - shown;
});
const diagnosticsVisible = computed(() =>
  diagnosticsCount.value > 0
  || mbdDiagnostics.value.notes.length > 0
  || mbdDiagnostics.value.loadError !== null
  || (mbdDiagnostics.value.sources.length > 1 && Boolean(mbdSubjectSummary.value))
  || mbdPackageSummary.value.failed.length > 0
  || mbdPackageSummary.value.deleted.length > 0
  || mbdDiagnostics.value.layoutMode !== null);
/**
 * 「当前对象标注不完整」的逐包判断（#144）：只读标注包自己的覆盖声明（`meta.coverage`），
 * 期望集按标注类型取（`expectedKindsFor`，#103 M7）；不带覆盖声明的包不报不完整，其它
 * 类型暂不判。装载失败的包另有失败提示，不在这里重复。
 */
type IncompleteSource = Readonly<{
  refno: string;
  missing: readonly string[];
}>;

const incompleteSources = computed((): readonly IncompleteSource[] => {
  const flagged: IncompleteSource[] = [];
  for (const source of mbdSubjects.value) {
    const expected = expectedKindsFor(source.annotationType);
    if (expected === null) continue;
    const coverage = source.coverage ?? null;
    if (coverage === null) continue;
    const missing = expected.filter(kind => !coverage.includes(kind));
    if (missing.length > 0) flagged.push({ refno: mbdSubjectRefno(source), missing });
  }
  return flagged;
});
const multiSourceIncomplete = computed(() => mbdPackageSummary.value.packages.length > 1);

/**
 * 票 14（#103）：求解器的出口自检拿掉图元时的常驻横幅（算法在 `mbdDroppedPrimitives.ts`）。这样的标注包
 * 合契约、照常显示，少的那几处只记在缺省收起的诊断里；ADR 0046 不许不声不响地显示不完整的图，所以在这里
 * 说出来。横幅只读诊断快照：换对象或清空来源时快照换掉，它跟着换或消失。
 */
const droppedPrimitives = computed(() => summarizeMbdDroppedPrimitives(mbdDiagnostics.value));
const droppedPrimitivesHeadline = computed(() =>
  (droppedPrimitives.value ? mbdDroppedPrimitivesHeadline(droppedPrimitives.value) : ''));
/** 多包同屏时跟在头一句后面的逐包处数（「A：1 处；B：2 处。」）；单包不点名。 */
const droppedPrimitivesSourceRows = computed(() => {
  const summary = droppedPrimitives.value;
  if (!summary?.multiSource) return [];
  return summary.sources.map((source, index, all) => ({
    refno: source.refno,
    count: source.dropped.length,
    tail: index < all.length - 1 ? '；' : '。',
  }));
});
const droppedPrimitivesExpanded = ref(false);
/** 展开后最多列 {@link DIAGNOSTICS_PAGE_SIZE} 处（与诊断列表同一个上限）；头一句里的处数照全量写。 */
const visibleDroppedPrimitives = computed(() => {
  const groups: { refno: string; total: number; dropped: readonly MbdDroppedPrimitive[] }[] = [];
  let shown = 0;
  for (const source of droppedPrimitives.value?.sources ?? []) {
    if (shown >= DIAGNOSTICS_PAGE_SIZE) break;
    const dropped = source.dropped.slice(0, DIAGNOSTICS_PAGE_SIZE - shown);
    shown += dropped.length;
    groups.push({ refno: source.refno, total: source.dropped.length, dropped });
  }
  return { groups, hidden: (droppedPrimitives.value?.total ?? 0) - shown };
});
// 换了一批标注包：上一批展开的清单不留给下一批。同一批重新同步（`popstate` 很频繁）不收。
watch(() => mbdDiagnostics.value.sourceId, () => {
  droppedPrimitivesExpanded.value = false;
});

/**
 * 票 134（#103）：空包（被接受、一个图元都没有）时写在标题下的「为什么没有标注」（挑哪一两条、中文怎么说在
 * `mbdEmptyReasons.ts`）。只读诊断快照里同步层标的 `empty`：有图元的包、装载失败的包都不出；换对象或清空来源时跟着换。
 */
const emptyReasons = computed(() => summarizeMbdEmptyReasons(mbdDiagnostics.value));

function locateIssueRefno(refno: string): void {
  window.dispatchEvent(new CustomEvent('showModelByRefnos', {
    detail: { refnos: [refno], flyTo: true },
  }));
}

/**
 * MBD 图元类别过滤（2026-09-12 长度尺寸显示优化 QW3）。真正的过滤在
 * `useMbdExternalSync` 读 URL `mbd_kinds`；这里只是把那个参数做成勾选框：
 * 改 URL → 派发 `popstate` → ViewerPanel 走同一条 `handleMbdLocationChange`
 * 重新同步。`Record` 钉住契约的全部 kind，契约新增 kind 时这里会编译失败。
 */
const MBD_KIND_LABELS: Readonly<Record<MbdPrimitive['kind'], string>> = {
  linear_dim: '长度尺寸',
  angle_dim: '安装角',
  slope_mark: '坡度',
  weld_mark: '焊缝',
  label: '位号标签',
  leader_line: '引线',
  aid_line: '辅助线',
  aid_arc: '辅助弧',
  aid_circle: '辅助圆',
  aid_point: '辅助点',
  aid_text: '辅助文字',
};
const MBD_KINDS = Object.keys(MBD_KIND_LABELS) as readonly MbdPrimitive['kind'][];

function readMbdKindFilter(): ReadonlySet<string> | null {
  if (typeof window === 'undefined') return null;
  const kinds = (new URLSearchParams(window.location.search).get('mbd_kinds') ?? '')
    .split(',')
    .map(kind => kind.trim().toLowerCase())
    .filter(kind => kind.length > 0);
  return kinds.length > 0 ? new Set(kinds) : null;
}

const mbdKindFilter = ref<ReadonlySet<string> | null>(readMbdKindFilter());
const mbdRecordCount = computed(() =>
  externalRecords.value.filter(record => record.source === 'mbd').length);
const shownMbdKindCount = computed(() =>
  MBD_KINDS.filter(kind => isMbdKindShown(kind)).length);

function isMbdKindShown(kind: string): boolean {
  return mbdKindFilter.value === null || mbdKindFilter.value.has(kind);
}

function writeMbdKinds(kinds: readonly string[] | null): void {
  const url = new URL(window.location.href);
  if (kinds === null) url.searchParams.delete('mbd_kinds');
  else url.searchParams.set('mbd_kinds', kinds.join(','));
  window.history.pushState({}, '', url);
  window.dispatchEvent(new Event('popstate'));
}

function setMbdKindShown(kind: string, shown: boolean): void {
  const next = new Set(mbdKindFilter.value ?? MBD_KINDS);
  if (shown) next.add(kind);
  else next.delete(kind);
  if (next.size === 0) return;
  writeMbdKinds(
    next.size === MBD_KINDS.length ? null : MBD_KINDS.filter(item => next.has(item)),
  );
}

function showOnlyMbdKind(kind: MbdPrimitive['kind']): void {
  writeMbdKinds([kind]);
}

function showAllMbdKinds(): void {
  writeMbdKinds(null);
}

/**
 * B2 + #137：装载失败常驻角标。
 * - 单对象视图：失败时显示「! 装载失败」（与原有角标是同一枚按钮，不出双标记）。
 * - 多对象同屏（`sources.length > 1` 或 `mbdRefnos.length > 1`）：只要任一包 `loadError !== null`
 *   （即使其余对象正常画出了记录），面板顶部也常驻标出「! N 个对象装载失败」，点击即展开诊断区并定位到
 *   首个失败包的明细与原因；全部成功时不出标记。
 * - 不可标注对象（422 `not_annotatable`）口径说明：单对象打开时 HTTP 422 会写入该包的 `loadError` 并挂出角标；
 *   混在多对象列表里时沿用完全一致的判据（`source.loadError !== null`），计入「! N 个对象装载失败」，
 *   点开同样定位到该包并原样展示中文不可标注原因。
 */
const mbdFailedSources = computed(() =>
  mbdPackageSummary.value.failed);

const mbdIsMultiSourceView = computed(() =>
  mbdDiagnostics.value.sources.length > 1 || mbdRefnos.value.length > 1);

const mbdErrorBadgeVisible = computed(() => {
  if (mbdDiagnostics.value.sources.length > 0) {
    return mbdFailedSources.value.length > 0 || mbdDiagnostics.value.loadError !== null;
  }
  return mbdDiagnostics.value.loadError !== null && mbdRecordCount.value === 0;
});

const mbdErrorBadgeText = computed(() => {
  const failedCount = mbdFailedSources.value.length;
  if (mbdIsMultiSourceView.value && failedCount > 0) {
    return `! ${failedCount} 个对象装载失败`;
  }
  return '! 装载失败';
});

const mbdErrorBadgeTitle = computed(() => {
  if (mbdDiagnostics.value.loadError) return mbdDiagnostics.value.loadError;
  if (mbdFailedSources.value.length > 0) {
    return mbdFailedSources.value
      .map(source => `${source.refno} — ${source.loadError}`)
      .join('；');
  }
  return '';
});

const panelRootRef = ref<HTMLElement | null>(null);
// 窄停靠栏里工具按钮会换行。随实际高度给键盘焦点和滚动定位留出空间。
let toolbarObserver: ResizeObserver | undefined;
onMounted(() => {
  const root = panelRootRef.value;
  const toolbar = root?.firstElementChild;
  if (!root || !toolbar || typeof ResizeObserver === 'undefined') return;
  const updatePadding = () => {
    root.style.scrollPaddingTop = `${toolbar.getBoundingClientRect().height + 8}px`;
  };
  updatePadding();
  toolbarObserver = new ResizeObserver(updatePadding);
  toolbarObserver.observe(toolbar);
});
onUnmounted(() => toolbarObserver?.disconnect());

const diagnosticsOpen = ref(false);

async function openMbdDiagnostics(targetRefno = mbdFailedSources.value[0]?.refno): Promise<void> {
  diagnosticsOpen.value = true;
  await nextTick();
  const root = panelRootRef.value;
  if (!root) return;
  if (targetRefno && diagnosticsSourceGroups.value) {
    const sourceDetails = [...root.querySelectorAll<HTMLDetailsElement>('[data-testid="mbd-diagnostics-source"]')]
      .find(node => node.getAttribute('data-refno') === targetRefno);
    if (sourceDetails) {
      sourceDetails.open = true;
      sourceDetails.scrollIntoView?.({ block: 'start' });
      sourceDetails.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true });
      return;
    }
  }
  const summaryEl = root.querySelector<HTMLElement>('[data-testid="mbd-diagnostics"] > summary');
  summaryEl?.scrollIntoView?.({ block: 'nearest' });
  summaryEl?.focus?.();
}

/**
 * B3：允许部分显示。真实开关在 `useMbdExternalSync`（读 URL `mbd_partial=1`）：
 * 关（缺省）= ADR 0046 的原子拒绝，一坏就整包不提交；开 = 跳过坏图元、其余照画，
 * 并在面板上常驻「已跳过 N 条」。开关同样只改 URL 再派发 `popstate` 触发重新同步；
 * 勾选框与横幅不自己记状态，`popstate` 时从 URL 回读（`syncDisplayModeFromLocation`），
 * 页内切换与浏览器前进 / 后退都与同步层实际用的模式一致。
 */
function readMbdPartialEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('mbd_partial')?.trim() === '1';
}

const mbdPartialEnabled = ref(readMbdPartialEnabled());
const mbdSkippedCount = computed(() => mbdDiagnostics.value.skipped.length);

function setMbdPartialEnabled(enabled: boolean): void {
  const url = new URL(window.location.href);
  if (enabled) url.searchParams.set('mbd_partial', '1');
  else url.searchParams.delete('mbd_partial');
  window.history.pushState({}, '', url);
  window.dispatchEvent(new Event('popstate'));
}

/**
 * BRAN 号（多值）：写 URL `mbd_refno`（`A/B` 与 `A_B` 两种写法都认，统一成下划线）
 * 并派发 `popstate` → ViewerPanel 走 `handleMbdLocationChange` 实时拉取；
 * 清空（隐藏）则删掉参数，来源被 `replaceExternalSource('mbd', [])` 清掉。
 *
 * 为什么是列表而不是单个字符串：同一视图要同时看几个 BRAN 的标注，而输入框只能
 * 表达「当前唯一值」——追加第二个必然覆盖第一个。编解码（逗号分隔、归一化、保序
 * 去重）收口在 `utils/mbdRefnoParam`，这里只做「面板 → URL」这一端，于是
 * `searchParams.set/delete` 的调用点与 `popstate` 链路都不必改。
 */
const mbdSearch = ref(typeof window === 'undefined' ? '' : window.location.search);
const mbdRefnos = computed(() => activeMbdRefnos(mbdSearch.value));
const hasModelTargets = computed(() => hasMbdModelRoots(mbdSearch.value));

/** 草稿：待追加的单个 BRAN 号，追加成功后清空，避免误以为它仍在生效。 */
const mbdRefnoDraft = ref('');

/** 唯一的 URL 写入口：列表 → `mbd_refno`，空列表则删参数（= 不再显示任何标注）。 */
function writeMbdRefnos(refnos: readonly string[]): void {
  const url = new URL(window.location.href);
  const value = formatMbdRefnos(refnos);
  if (value === null) {
    url.searchParams.delete('mbd_refno');
    url.searchParams.set('mbd_auto', '0');
  } else url.searchParams.set('mbd_refno', value);
  // #136：面板增删或清空列表属于切换对象集合，分批上限复位回默认前 32 个对象。
  url.searchParams.delete('mbd_limit');
  window.history.pushState({}, '', url);
  window.dispatchEvent(new Event('popstate'));
}

function readMbdObjectLimit(): number {
  if (typeof window === 'undefined') return MBD_INITIAL_OBJECT_LIMIT;
  return mbdObjectLimitForSearch(window.location.search);
}

const mbdObjectLimit = ref(readMbdObjectLimit());

/**
 * #136：超过 32 个对象（不分 BRAN / 设备 / 支架 / 楼板 / 墙板）时先装前 32 个，
 * 面板写明「已显示 N / M 个对象的标注」并给出「再加载 / 全部加载」入口；
 * 32 个以内（且无延迟项）不出提示。
 */
const mbdBatchLimitBanner = computed(() => {
  const hasSyncedSources = mbdDiagnostics.value.channel !== null
    && (mbdDiagnostics.value.sources.length > 0 || mbdDiagnostics.value.deferredRefnos.length > 0);
  const loaded = hasSyncedSources
    ? mbdDiagnostics.value.sources.length
    : Math.min(mbdRefnos.value.length, mbdObjectLimit.value);
  const deferred = hasSyncedSources
    ? mbdDiagnostics.value.deferredRefnos.length
    : Math.max(0, mbdRefnos.value.length - loaded);
  const total = loaded + deferred;
  if (total === 0) return null;
  if (deferred === 0 && total <= MBD_INITIAL_OBJECT_LIMIT) return null;
  const progress = hasSyncedSources
    ? `已处理 ${loaded} / ${total} 个输入`
    : followsMbdModel(mbdSearch.value) && !Number.isFinite(mbdObjectLimit.value)
      ? `正在读取 ${total} 个输入的标注`
      : `已显示 ${loaded} / ${total} 个对象的标注`;
  return {
    loaded,
    summary: deferred > 0 ? `${progress}，其余 ${deferred} 个按需加载` : progress,
    deferred,
    nextStep: Math.min(MBD_INITIAL_OBJECT_LIMIT, deferred),
  };
});

/**
 * #136：点「再加载 / 全部加载」使用 `history.pushState` 记一步浏览器历史，
 * 与面板其它写地址栏入口（显隐类别、允许部分显示、增删对象列表）保持一致：
 * 用户点多或误点「全部加载」后，点浏览器后退即可退回上一档对象上限。
 */
function loadMoreMbdObjects(): void {
  const banner = mbdBatchLimitBanner.value;
  if (!banner || banner.deferred <= 0) return;
  const nextLimit = banner.loaded + banner.nextStep;
  const url = new URL(window.location.href);
  url.searchParams.set('mbd_limit', String(nextLimit));
  window.history.pushState({}, '', url);
  window.dispatchEvent(new Event('popstate'));
}

function loadAllMbdObjects(): void {
  const banner = mbdBatchLimitBanner.value;
  if (!banner || banner.deferred <= 0) return;
  const url = new URL(window.location.href);
  url.searchParams.set('mbd_limit', 'all');
  window.history.pushState({}, '', url);
  window.dispatchEvent(new Event('popstate'));
}

/** 回车 / 点按钮：把草稿追加到列表末尾；已存在或空输入不写 URL（不触发重新取数）。 */
function applyMbdRefno(): void {
  const next = appendMbdRefno(mbdRefnos.value, mbdRefnoDraft.value);
  mbdRefnoDraft.value = '';
  if (next.length === mbdRefnos.value.length) return;
  writeMbdRefnos(next);
}

/** 关掉某一枚标签：只删这一项，其余顺序不变。 */
function dropMbdRefno(refno: string): void {
  writeMbdRefnos(removeMbdRefno(mbdRefnos.value, refno));
}

function hideMbdAnnotations(): void {
  mbdRefnoDraft.value = '';
  writeMbdRefnos([]);
}

/**
 * 几何侧 BRAN 列表：写 URL `show_refno` 并派发 `popstate`，ViewerPanel 按增量撤装几何。
 * 未手动指定标注对象时，默认跟随直装列表。
 */
function readShowRefnos(): readonly string[] {
  return typeof window === 'undefined' ? [] : [...parseRefnoList(window.location.search, SHOW_REFNO_PARAM)];
}

const showRefnos = ref<readonly string[]>(readShowRefnos());

const showRefnoDraft = ref('');

function followShowRefnos(): void {
  const url = new URL(window.location.href);
  for (const key of ['mbd_refno', 'mbd_auto', 'mbd_limit']) url.searchParams.delete(key);
  window.history.pushState({}, '', url);
  window.dispatchEvent(new Event('popstate'));
}

/** 唯一的 URL 写入口：列表 → `show_refno`，空列表则删参数（= 撤下全部按 BRAN 装的几何）。 */
function writeShowRefnos(refnos: readonly string[]): void {
  const url = new URL(window.location.href);
  const value = formatRefnoList(refnos);
  if (value === null) url.searchParams.delete(SHOW_REFNO_PARAM);
  else url.searchParams.set(SHOW_REFNO_PARAM, value);
  window.history.pushState({}, '', url);
  window.dispatchEvent(new Event('popstate'));
}

function applyShowRefno(): void {
  const next = appendRefno(showRefnos.value, showRefnoDraft.value);
  showRefnoDraft.value = '';
  if (next.length === showRefnos.value.length) return;
  writeShowRefnos(next);
}

function dropShowRefno(refno: string): void {
  writeShowRefnos(removeRefno(showRefnos.value, refno));
}

function hideShowGeometry(): void {
  showRefnoDraft.value = '';
  writeShowRefnos([]);
}

/**
 * 分级显示（LOD，S3）的面板开关与统计。开关同样只改 URL（`mbd_lod=0` = 关）并派发
 * `popstate`，由同步层剥掉 `lod` 提示；统计读最近一次布局里 MBD 记录的 `derived.lodHidden`。
 */
function readMbdLodDisabled(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('mbd_lod')?.trim() === '0';
}

const mbdLodDisabled = ref(readMbdLodDisabled());

function setMbdLodEnabled(enabled: boolean): void {
  const url = new URL(window.location.href);
  if (enabled) url.searchParams.delete('mbd_lod');
  else url.searchParams.set('mbd_lod', '0');
  window.history.pushState({}, '', url);
  window.dispatchEvent(new Event('popstate'));
}

const mbdLodHidden = computed(() => {
  const mbdIds = new Set(
    externalRecords.value.filter(record => record.source === 'mbd').map(record => record.id),
  );
  const summary = { total: 0, secondaryFar: 0, detailFar: 0, focus: 0, shortLine: 0, denseTag: 0, overlap: 0 };
  for (const layout of viewportLayouts.value) {
    if (!mbdIds.has(layout.dimensionId)) continue;
    const reason = layout.derived.lodHidden;
    if (!reason) continue;
    summary.total += 1;
    if (reason === 'secondary-far') summary.secondaryFar += 1;
    else if (reason === 'detail-far') summary.detailFar += 1;
    else if (reason === 'overlap') summary.overlap += 1;
    else if (reason === 'dense-tag') summary.denseTag += 1;
    else if (reason.startsWith('pipe-')) summary.focus += 1;
    else summary.shortLine += 1;
  }
  return summary;
});

/**
 * 三维标注呈现（2026-09-12 参考图风格：尺寸线沿 dim_dir 外移、数字在三维平面里置于线上方、
 * 实心箭头；标签按卡片 / 方框 / 药丸式 billboard 带引线出图）的面板开关。同样只改 URL
 * （`mbd_3d=0` = 关）并派发 `popstate`，由同步层剥掉 mapper 打的 `dimension3d` / `tag` / `label3d`，
 * 内核回到求解器原位几何的平面呈现。
 */
function readMbd3dDisabled(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('mbd_3d')?.trim() === '0';
}

const mbd3dDisabled = ref(readMbd3dDisabled());

function setMbd3dEnabled(enabled: boolean): void {
  const url = new URL(window.location.href);
  if (enabled) url.searchParams.delete('mbd_3d');
  else url.searchParams.set('mbd_3d', '0');
  window.history.pushState({}, '', url);
  window.dispatchEvent(new Event('popstate'));
}

/**
 * 显示模式（S4，2026-09-13）：`engineering`（默认）每条尺寸照工程图样全画；`inspection`
 * 让内核在每次完整布局后对每条尺寸的探测点（数字 / 标签锚点）向相机做一次射线求交，
 * 被模型挡住的整条淡化到 `theme.inspection.occludedAlpha`、其余 `visibleAlpha`（叠层在整帧
 * 之后直接画进 sRGB 画布，ADR 0064：0.35 / 0.65 就是约 35 % / 65 % 的对比），不隐藏。
 * 状态记在 URL `mbd_mode=inspection` 上（参数名沿用 MBD 时代），模式只关系到呈现，直接交给
 * `viewport.setDisplayMode`；浏览器前进 / 后退带来的 `popstate` 会把它同步回来。
 */
function setMbdDisplayMode(mode: MbdDisplayMode): void {
  const url = new URL(window.location.href);
  if (mode === 'engineering') url.searchParams.delete('mbd_mode');
  else url.searchParams.set('mbd_mode', mode);
  window.history.replaceState({}, '', url);
  mbdDisplayMode.value = mode;
  viewerContext.dimensionSystem.value?.viewport.setDisplayMode(mode);
}

/** 检视模式下最近一次布局里各条尺寸的遮挡统计（只数画出来的）。 */
const dimensionOcclusion = computed(() => {
  const summary = { occluded: 0, visible: 0 };
  for (const layout of viewportLayouts.value) {
    if (layout.primitives.length === 0) continue;
    if (layout.derived.occluded) summary.occluded += 1;
    else summary.visible += 1;
  }
  return summary;
});

function syncDisplayModeFromLocation(): void {
  mbdSearch.value = typeof window === 'undefined' ? '' : window.location.search;
  showRefnos.value = readShowRefnos();
  // 后退 / 前进换了地址，草稿里那半个 BRAN 已经与任何来源无关，留着只会误导。
  mbdRefnoDraft.value = '';
  showRefnoDraft.value = '';
  mbdKindFilter.value = readMbdKindFilter();
  mbdPartialEnabled.value = readMbdPartialEnabled();
  mbdObjectLimit.value = readMbdObjectLimit();
  mbdLodDisabled.value = readMbdLodDisabled();
  mbd3dDisabled.value = readMbd3dDisabled();
  const mode = readMbdDisplayMode();
  if (mode !== mbdDisplayMode.value) {
    mbdDisplayMode.value = mode;
    viewerContext.dimensionSystem.value?.viewport.setDisplayMode(mode);
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', syncDisplayModeFromLocation);
}
onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('popstate', syncDisplayModeFromLocation);
  }
});
const recoveryPreview = computed(() => {
  void documentState.value;
  return viewerContext.dimensionSystem.value?.getRecoveryPreview() ?? null;
});
const currentUser = computed(() => {
  const user = userStore.currentUser.value;
  return user
    ? { id: user.id, role: String(user.role) }
    : null;
});

function commandId(): string {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `dimension-command-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function resolveRecovery(action: 'accept' | 'discard'): void {
  const system = viewerContext.dimensionSystem.value;
  if (!system) return;
  if (action === 'accept') {
    const preview = system.acceptRecovery();
    if (!preview) return;
    emitToast({
      message: `已恢复 ${preview.applied.length} 条尺寸修改`
        + (preview.rejected.length > 0
          ? `，${preview.rejected.length} 条无法恢复`
          : ''),
      level: preview.rejected.length > 0 ? 'warning' : 'success',
    });
    return;
  }
  system.discardRecovery();
  emitToast({ message: '已放弃未保存的尺寸修改', level: 'warning' });
}

function exportSvg(): void {
  const system = viewerContext.dimensionSystem.value;
  if (!system) {
    emitToast({ message: '尺寸系统尚未就绪', level: 'warning' });
    return;
  }
  try {
    const svg = system.exportSvg();
    const url = URL.createObjectURL(new Blob([svg], {
      type: 'image/svg+xml;charset=utf-8',
    }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `dimensions-${Date.now()}.svg`;
    link.click();
    URL.revokeObjectURL(url);
    emitToast({ message: '尺寸 SVG 已导出', level: 'success' });
  } catch (error) {
    emitToast({
      message: `尺寸 SVG 导出失败：${
        error instanceof Error ? error.message : String(error)
      }`,
      level: 'error',
    });
  }
}

function isolatePipe(refno: string | null): void {
  const system = viewerContext.dimensionSystem.value;
  if (!system) return;
  system.externalRegistry.isolatePipe(refno);
  if (selectedId.value && externalRecords.value.some(item => item.id === selectedId.value
    && item.source === 'mbd' && item.mbdSubjectRefno && pipeSubjects.value.has(item.mbdSubjectRefno))) {
    system.viewport.setSelection(null);
  }
  if (!system.focusVisiblePipes()) emitToast({ level: 'warning', message: '当前没有可定位的管道标注' });
}

function select(item: DimensionListItem): void {
  if (isolatedPipe.value && isExternalDimensionRecord(item) && item.source === 'mbd'
    && item.mbdSubjectRefno && pipeSubjects.value.has(item.mbdSubjectRefno)) {
    viewerContext.dimensionSystem.value?.externalRegistry.isolatePipe(item.mbdSubjectRefno);
  }
  selectedId.value = item.id;
  viewerContext.dimensionSystem.value?.viewport.setSelection(item.id);
}

const chainPanel = ref<InstanceType<typeof MbdChainPanel> | null>(null);
const chainAnchor = shallowRef<ExternalDimensionRecord | null>(null);
// 数据刷新只保留原链。主动从另一行打开尺寸链时，直接使用新入口。
watch(externalRecords, records => {
  const anchor = chainAnchor.value;
  if (!anchor) return;
  chainAnchor.value = records.find(record =>
    record.id === anchor.id && record.chainId === anchor.chainId
    && record.mbdSubjectRefno === anchor.mbdSubjectRefno && isMbdChainSegment(record)) ?? null;
});
watch(() => mbdDiagnostics.value.sourceId, () => {
  chainAnchor.value = null;
});

function locateExternal(record: ExternalDimensionRecord): void {
  restoreAngleView.value = null;
  select(record);
  if (!viewerContext.dimensionSystem.value?.focusExternalDimension(record.id)) {
    emitToast({ level: 'warning', message: '当前视口无法定位该标注' });
  }
}

function toggleChain(records: readonly ExternalDimensionRecord[]): void {
  const registry = viewerContext.dimensionSystem.value?.externalRegistry;
  if (registry) toggleGroupHidden(registry, records, new Set(hiddenExternalIds.value));
}

async function closeChain(): Promise<void> {
  const id = chainAnchor.value?.id;
  chainAnchor.value = null;
  await nextTick();
  const rows = panelRootRef.value?.querySelectorAll<HTMLElement>('[data-dimension-id]');
  const row = rows && [...rows].find(element => element.dataset.dimensionId === id);
  row?.querySelector<HTMLButtonElement>('[data-action="view-mbd-chain"]')?.focus();
}

function act(
  action: DimensionBoundAction,
  item: DimensionListItem,
): void {
  if (isExternalDimensionRecord(item)) {
    if (action === 'view-mbd-chain' && isMbdChainSegment(item)) {
      chainAnchor.value = item;
      select(item);
      void nextTick(() => chainPanel.value?.reveal());
      return;
    }
    if (action === 'hide-external') {
      const registry = viewerContext.dimensionSystem.value?.externalRegistry;
      if (item.source === 'pipe-information') {
        const store = usePipeInformationStore();
        const refno = item.id.slice('pipe-information:'.length);
        store.setHidden(refno, !store.hiddenRefnos.value.includes(refno));
        return;
      }
      registry?.setHidden(item.id, !registry.isHidden(item.id));
    }
    return;
  }

  const session = viewerContext.dimensionSystem.value?.document;
  const system = viewerContext.dimensionSystem.value;
  const user = currentUser.value;
  if (!session || !system || !user) return;

  if (isDimensionRebindAction(action)) {
    if (!system.snapPort) {
      emitToast({ message: '尺寸捕捉数据尚未就绪', level: 'warning' });
      return;
    }
    const edit = createRebindEditSession({
      record: item,
      anchorSlot: rebindActionSlot(action),
      snapPort: system.snapPort,
      actor: { actorId: user.id, actorRole: user.role },
      createCommandId: commandId,
      now: Date.now,
      onPreview: preview => system.viewport.setPreview(preview),
    });
    if (!edit) {
      emitToast({ message: '该锚点不属于当前尺寸类型', level: 'warning' });
      return;
    }
    system.pointer.start(edit);
    emitToast({ message: '请在模型上选择新的锚点', level: 'info' });
    return;
  }

  const metadata = {
    commandId: commandId(),
    actorId: user.id,
    actorRole: user.role,
    at: Date.now(),
  };
  if (action === 'delete') {
    const result = session.apply({
      ...metadata,
      type: 'delete',
      dimensionId: item.id,
    });
    if (!result.ok) {
      emitToast({ message: `删除尺寸失败：${result.reason}`, level: 'warning' });
    }
    return;
  }
  if (action === 'restore-auto-layout') {
    const result = session.apply({
      ...metadata,
      type: 'set-label-pinned',
      dimensionId: item.id,
      labelPinned: false,
    });
    if (!result.ok) {
      emitToast({ message: `恢复自动布局失败：${result.reason}`, level: 'warning' });
    }
    return;
  }
  if (action === 'flip-angle' && item.kind === 'angular') {
    const result = session.apply({
      ...metadata,
      type: 'set-angle-arc',
      dimensionId: item.id,
      arcChoice: item.placement.arcChoice === 'minor' ? 'major' : 'minor',
    });
    if (!result.ok) {
      emitToast({ message: `翻转角度失败：${result.reason}`, level: 'warning' });
    }
    return;
  }
  if (action === 'toggle-orthogonal-snap' && item.kind === 'angular') {
    const result = session.apply({
      ...metadata,
      type: 'set-angular-orthogonal-snap',
      dimensionId: item.id,
      enabled: item.placement.orthogonalSnap !== true,
    });
    if (!result.ok) {
      emitToast({ message: `切换正交吸附失败：${result.reason}`, level: 'warning' });
    }
    return;
  }
  if (action === 'remove-last-chain-anchor' && item.kind === 'chain') {
    const result = session.apply({
      ...metadata,
      type: 'remove-chain-anchor',
      dimensionId: item.id,
      index: item.anchors.length - 1,
    });
    if (!result.ok) {
      emitToast({ message: `删除链点失败：${result.reason}`, level: 'warning' });
    }
    return;
  }
  if (action === 'toggle-radial-display' && item.kind === 'radial') {
    const result = session.apply({
      ...metadata,
      type: 'set-radial-display',
      dimensionId: item.id,
      display: item.display === 'radius' ? 'diameter' : 'radius',
    });
    if (!result.ok) {
      emitToast({ message: `切换半径/直径失败：${result.reason}`, level: 'warning' });
    }
  }
}
</script>

<template>
  <div ref="panelRootRef"
    class="flex h-full w-full flex-col overflow-y-auto overflow-x-hidden scroll-pt-40 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-500"
    tabindex="0"
    role="region"
    aria-label="尺寸面板"
    data-testid="dimension-panel-scroll">
    <!--
      尺寸面板可滚动（新票）：根元素自己是滚动容器。面板里从上到下叠着工具栏、管道信息、两个 BRAN 块、几条横幅、几块开关、
      诊断区，最后才是尺寸列表，加起来经常超过面板高度；以前根元素是 overflow-hidden，超出的被裁掉、滚轮够不着。
      - 竖排弹性容器里孩子缺省不会被压到比内容矮，所以内容超出时是根在滚，各块保持原样、互不挤压。
      - 工具栏粘在顶边（sticky），不跟着滚；scroll-pt 给它留出高度，键盘把焦点移到上面的控件时不会落在它背后。
      - 根能拿焦点（tabindex）、有名字：键盘用户停在它上面就能用方向键 / 翻页键滚。
      只改根、工具栏、列表外框这三处的类名，不另包一层：模板别的行一行不动，别的分支并进来不会整段冲突。
    -->
    <DimensionToolbar class="sticky top-0 z-10 shrink-0"
      :disabled="!viewerContext.dimensionSystem.value"
      :can-undo="viewerContext.dimensionSystem.value?.document.canUndo ?? false"
      :can-redo="viewerContext.dimensionSystem.value?.document.canRedo ?? false"
      :session="sessionStatus"
      @export-svg="exportSvg" />
    <div class="max-h-[45%] shrink-0 overflow-auto"><PipeInformationPanel /></div>
    <MbdObjectInspection v-model:subject-id="inspectionSubject" :layouts="viewportLayouts" :records="externalRecords" :parent-hidden="hiddenByParentIds"
      :sources="mbdDiagnostics.sources" :hidden-ids="hiddenExternalIds" :selected-id="selectedId" @locate="locateExternal" />
    <MbdPersonalPanel v-model:subject-id="inspectionSubject" :selected-id="selectedId" />
    <div v-if="recoveryPreview"
      class="m-2 rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">
      <div class="font-semibold">发现未保存的尺寸修改</div>
      <div class="mt-1">
        可恢复 {{ recoveryPreview.applied.length }} 条，
        无法恢复 {{ recoveryPreview.rejected.length }} 条。
      </div>
      <div class="mt-2 flex gap-2">
        <button type="button" class="rounded border px-2 py-1"
          @click="resolveRecovery('accept')">
          恢复
        </button>
        <button type="button" class="rounded border px-2 py-1"
          @click="resolveRecovery('discard')">
          放弃
        </button>
      </div>
    </div>
    <div class="m-2 rounded border border-slate-200 bg-slate-50 p-2 text-xs text-slate-700"
      data-testid="mbd-refno">
      <div class="flex flex-wrap items-center gap-2">
        <span class="font-semibold">对象尺寸标注（MBD）</span>
        <span v-if="sourceVersionBadge"
          class="rounded border border-slate-300 bg-white px-1.5 py-0.5"
          data-testid="mbd-source-version"
          :title="sourceVersionTitle">
          {{ sourceVersionBadge }}
        </span>
        <span v-for="mismatch in mbdSessionMismatches"
          :key="mismatch.dbnum"
          class="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-amber-900"
          data-testid="mbd-session-mismatch"
          :data-dbnum="mismatch.dbnum">
          标注 {{ mismatch.dbnum }}@{{ mismatch.mbdSesno }} ≠ 模型 {{ mismatch.dbnum }}@{{ mismatch.modelSesno }}
        </span>
        <button v-if="mbdErrorBadgeVisible"
          type="button"
          class="rounded border border-red-300 bg-red-50 px-1.5 py-0.5 font-semibold text-red-700"
          data-testid="mbd-error-badge"
          :title="mbdErrorBadgeTitle"
          @click="openMbdDiagnostics()">
          {{ mbdErrorBadgeText }}
        </button>
        <input v-model="mbdRefnoDraft"
          class="min-w-0 flex-1 rounded border border-slate-300 bg-white px-1.5 py-0.5"
          data-testid="mbd-refno-draft"
          placeholder="例：24381/145018，回车追加"
          @keydown.enter="applyMbdRefno()" />
        <button type="button"
          class="rounded border px-1.5 py-0.5"
          data-testid="mbd-refno-append"
          @click="applyMbdRefno()">
          追加
        </button>
        <button type="button"
          class="rounded border px-1.5 py-0.5 disabled:opacity-40"
          data-testid="mbd-refno-hide"
          :disabled="mbdRefnos.length === 0"
          @click="hideMbdAnnotations()">
          隐藏
        </button>
      </div>
      <button v-if="selectedAngle" type="button" data-testid="mbd-angle-plane"
        class="mt-2 rounded border border-sky-700 bg-white px-2 py-1 text-sky-800 hover:bg-sky-50"
        @click="toggleAnglePlane">
        {{ restoreAngleView ? '返回原视角' : '正对角度平面' }}
      </button>
      <p v-if="branchEntry && !pipeSubjects.size" class="my-1 text-sky-800" role="status">
        请先在上方添加支管编号，再从支管明细选择{{ branchEntry.kind === 'support' ? '支架净距' : '穿墙或孔洞检查' }}。
      </p>
      <EquipmentNozzles v-if="!isolatedPipe" />
      <MbdPipePanel v-if="pipeSubjects.size"
        :records="externalRecords" :subjects="pipeSubjects" :isolated="isolatedPipe" :focus="pipeFocus"
        :hidden-ids="hiddenExternalIds"
        :selected-id="selectedId" :layouts="viewportLayouts" @back="viewerContext.dimensionSystem.value?.viewport.leavePipeSegment()"
        @preview="item => viewerContext.dimensionSystem.value?.viewport.setHover(item?.id ?? null)"
        @fit="viewerContext.dimensionSystem.value?.focusVisiblePipes()"
        @locate="locateExternal" @isolate="isolatePipe" />
      <!--
        已生效的 BRAN 逐枚列出：单值时就只有一枚，与旧版「输入框里一个值」的观感接近；
        多值时必须能单独关掉某一枚，否则用户只能整组清空再重输。
      -->
      <div v-if="mbdRefnos.length > 0"
        class="mt-1 flex max-h-24 flex-wrap items-center gap-1 overflow-y-auto"
        data-testid="mbd-refno-chips">
        <span v-for="refno in mbdRefnos"
          :key="refno"
          class="flex items-center gap-1 rounded border border-slate-300 bg-white px-1.5 py-0.5"
          data-testid="mbd-refno-chip"
          :data-refno="refno">
          <span>{{ refno }}</span>
          <button type="button"
            class="rounded px-0.5 leading-none text-slate-500 hover:text-red-600"
            data-testid="mbd-refno-chip-remove"
            :title="`移除 ${refno}`"
            @click="dropMbdRefno(refno)">
            ×
          </button>
        </span>
      </div>
      <div v-if="mbdSubjectSummary" class="mt-1 text-slate-600"
        data-testid="mbd-subject-summary">
        {{ mbdSubjectSummary }}
        <button v-if="mbdDiagnostics.sources.length > 1" type="button"
          class="ml-1 text-sky-800 underline"
          @click="openMbdDiagnostics(mbdPackageSummary.merged[0]?.refno ?? firstMappedInput?.refno)">
          {{ mbdPackageSummary.merged.length ? '查看归并去向' : '查看输入归属' }}
        </button>
      </div>
      <div v-if="mbdDeletedSources.length > 0"
        class="mt-1 rounded border border-amber-200 bg-amber-50 px-2 py-1 text-amber-900"
        role="status"
        data-testid="mbd-deleted-sources">
        <div v-for="entry in mbdDeletedSources"
          :key="entry.refno"
          data-testid="mbd-deleted-source"
          :data-refno="entry.refno">
          <span class="font-semibold">{{ entry.refno }}：</span>对象已删除，标注已撤下。
        </div>
      </div>
      <div v-if="mbdBatchLimitBanner"
        class="mt-1 flex flex-wrap items-center justify-between gap-2 rounded border border-sky-200 bg-sky-50 px-2 py-1 text-sky-900"
        role="status"
        data-testid="mbd-batch-limit">
        <span data-testid="mbd-batch-limit-summary">{{ mbdBatchLimitBanner.summary }}</span>
        <span v-if="mbdBatchLimitBanner.deferred > 0" class="flex items-center gap-1.5">
          <button type="button"
            class="rounded border border-sky-400 bg-white px-1.5 py-0.5 hover:bg-sky-100"
            data-testid="mbd-batch-load-more"
            @click="loadMoreMbdObjects()">
            再加载 {{ mbdBatchLimitBanner.nextStep }} 个
          </button>
          <button type="button"
            class="rounded border border-sky-400 bg-white px-1.5 py-0.5 hover:bg-sky-100"
            data-testid="mbd-batch-load-all"
            @click="loadAllMbdObjects()">
            全部加载
          </button>
        </span>
      </div>
      <div v-if="pipeReferences.length" class="mt-2 rounded border border-slate-200 bg-white px-2 py-1"
        role="status" data-testid="mbd-pipe-references">
        <div class="font-semibold">缺少线性尺寸</div>
        <div class="max-h-32 overflow-y-auto">
          <div v-for="entry in pipeReferences" :key="entry.refno"
            class="flex flex-wrap justify-between gap-x-2 py-0.5 tabular-nums"
            data-testid="mbd-pipe-reference" :data-refno="entry.refno">
            <span class="break-all text-slate-500">{{ entry.refno }}</span>
            <span :class="entry.kind === 'chord' ? 'text-sky-900' : 'text-amber-800'">{{ entry.text }}</span>
          </div>
        </div>
        <div class="text-slate-500">首尾端点仅供定位，无法据此确定沿管长度。</div>
      </div>
      <!--
        票 134：空包时直接在标题下写为什么没有标注——不用展开诊断区、不用读英文。
        - 每个空包一行：头一句是「为什么空」，至多再跟一句细节（另起一行、颜色淡一档）；多个对象同屏时点名是哪个。
        - 后端没给原因的另用一种写法和标记，不和带原因的混在一起。
        - 原文、PML 行号和其余的细节仍在下面的「MBD 诊断」里。
      -->
      <div v-if="emptyReasons"
        class="mt-1"
        role="status"
        data-testid="mbd-empty-reasons">
        <div v-for="entry in emptyReasons.sources"
          :key="entry.refno"
          class="mt-1 break-words"
          data-testid="mbd-empty-reason"
          :data-refno="entry.refno"
          :data-reason="entry.lines.length > 0 ? 'given' : 'none'">
          <span class="font-semibold">{{ emptyReasons.multiSource ? `${entry.refno} 没有标注：` : '没有标注：' }}</span>
          <template v-if="entry.lines.length > 0">
            <span v-for="(line, index) in entry.lines"
              :key="line.issueId"
              :class="index > 0 ? 'block text-slate-500' : ''"
              data-testid="mbd-empty-reason-line"
              :data-rule-id="line.ruleId ?? ''"
              :data-origin="line.origin">{{ line.text }}</span>
          </template>
          <span v-else
            class="italic text-slate-500"
            data-testid="mbd-empty-reason-none">后端没有给出原因。</span>
        </div>
      </div>
    </div>
    <div class="m-2 rounded border border-slate-200 bg-slate-50 p-2 text-xs text-slate-700"
      data-testid="show-refno">
      <div class="flex flex-wrap items-center gap-2">
        <span class="font-semibold">对象模型（几何）</span>
        <input v-model="showRefnoDraft"
          class="min-w-0 flex-1 rounded border border-slate-300 bg-white px-1.5 py-0.5"
          data-testid="show-refno-draft"
          aria-label="追加要标注的对象编号"
          placeholder="例：24383/91813，回车追加"
          @keydown.enter="applyShowRefno()" />
        <button type="button"
          class="rounded border px-1.5 py-0.5"
          data-testid="show-refno-append"
          @click="applyShowRefno()">
          追加
        </button>
        <button type="button"
          class="rounded border px-1.5 py-0.5 disabled:opacity-40"
          data-testid="show-refno-hide"
          :disabled="showRefnos.length === 0"
          @click="hideShowGeometry()">
          隐藏
        </button>
      </div>
      <div class="mt-1 text-slate-500">
        跟随已显示的设备、支架、墙板、管线和支管。
        <button v-if="hasModelTargets" type="button" class="text-blue-600 underline"
          data-testid="mbd-follow-model" @click="followShowRefnos">
          跟随模型自动标注
        </button>
      </div>
      <div v-if="showRefnos.length > 0"
        class="mt-1 flex flex-wrap items-center gap-1"
        data-testid="show-refno-chips">
        <span v-for="refno in showRefnos"
          :key="refno"
          class="flex items-center gap-1 rounded border border-slate-300 bg-white px-1.5 py-0.5"
          data-testid="show-refno-chip"
          :data-refno="refno">
          <span>{{ refno }}</span>
          <button type="button"
            class="rounded px-0.5 leading-none text-slate-500 hover:text-red-600"
            data-testid="show-refno-chip-remove"
            :title="`移除 ${refno}`"
            :aria-label="`移除 ${refno}`"
            @click="dropShowRefno(refno)">
            ×
          </button>
        </span>
      </div>
    </div>
    <div v-if="incompleteSources.length > 0"
      class="m-2 rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900"
      data-testid="mbd-incomplete-annotation">
      <div class="font-semibold">当前对象标注不完整</div>
      <div v-for="source in incompleteSources"
        :key="source.refno"
        class="mt-1"
        :data-incomplete-refno="source.refno">
        <template v-if="multiSourceIncomplete">{{ source.refno }}：</template>
        求解器声明本次未产出：<span data-testid="mbd-incomplete-kinds">{{ source.missing.join('、') }}</span>。
      </div>
      <div class="mt-1">未产出的类别不会出现在下方诊断里，请勿据此判断标注已完整。</div>
    </div>
    <!--
      票 14：求解器的出口自检拿掉过图元（诊断规则号 contract.invalid_primitive）。
      - 头一句与逐包的处数放在 alert 里，一出现就读给读屏用户；按钮和展开的清单在 alert 之外，展开时不会把
        整段再读一遍。
      - 收起时只有一句话加一个跟在句尾的按钮；展开的清单自己限高、自己滚：十几处、几十处时不把下面的开关和
        诊断区推出去好几屏（面板本身能滚，见模板顶上的说明）。
    -->
    <div v-if="droppedPrimitives"
      class="m-2 rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900"
      data-testid="mbd-dropped-primitives">
      <div>
        <span role="alert" data-testid="mbd-dropped-primitives-summary">
          <span class="font-semibold">{{ droppedPrimitivesHeadline }}</span>
          <template v-for="row in droppedPrimitivesSourceRows"
            :key="row.refno">
            <span data-testid="mbd-dropped-primitives-source"
              :data-refno="row.refno">{{ row.refno }}：{{ row.count }} 处</span>{{ row.tail }}
          </template>
        </span>
        <button type="button"
          class="ml-1 rounded border border-amber-400 px-1.5 hover:bg-amber-100"
          data-testid="mbd-dropped-primitives-toggle"
          :aria-expanded="droppedPrimitivesExpanded"
          aria-controls="mbd-dropped-primitives-details"
          @click="droppedPrimitivesExpanded = !droppedPrimitivesExpanded">
          <template v-if="droppedPrimitivesExpanded">收起</template>
          <template v-else>查看是哪 {{ droppedPrimitives.total }} 处</template>
        </button>
      </div>
      <div v-if="droppedPrimitivesExpanded"
        id="mbd-dropped-primitives-details"
        class="mt-1"
        data-testid="mbd-dropped-primitives-details">
        <div data-testid="mbd-dropped-primitives-note">
          被拿掉的图元不会画出来，请勿据此判断标注已完整。下面各处的原因来自标注包的诊断：
        </div>
        <div class="mt-1 max-h-60 overflow-y-auto"
          tabindex="0"
          role="group"
          :aria-label="`被拿掉的 ${droppedPrimitives.total} 处`"
          data-testid="mbd-dropped-primitives-list">
          <div v-for="group in visibleDroppedPrimitives.groups"
            :key="group.refno"
            data-testid="mbd-dropped-primitives-group"
            :data-refno="group.refno">
            <div v-if="droppedPrimitives.multiSource"
              class="mt-1 font-semibold"
              data-testid="mbd-dropped-primitives-group-title">
              标注包 {{ group.refno }}（{{ group.total }} 处）
            </div>
            <ul class="m-0 list-none p-0">
              <li v-for="entry in group.dropped"
                :key="entry.issueId"
                class="mt-1 break-words"
                data-testid="mbd-dropped-primitives-entry"
                :data-issue-id="entry.issueId">
                {{ entry.ruleId }} · 对象 {{ entry.objectRefno ?? '未注明' }} · {{ entry.reason }}
              </li>
            </ul>
          </div>
          <div v-if="visibleDroppedPrimitives.hidden > 0"
            class="mt-1"
            data-testid="mbd-dropped-primitives-more">
            只列出前 {{ DIAGNOSTICS_PAGE_SIZE }} 处；其余 {{ visibleDroppedPrimitives.hidden }} 处见下方「MBD 诊断」里规则号为
            {{ MBD_DROPPED_PRIMITIVE_RULE_ID }} 的条目。
          </div>
        </div>
      </div>
    </div>
    <div v-if="mbdDiagnostics.channel"
      class="m-2 rounded border border-slate-200 bg-slate-50 p-2 text-xs text-slate-700"
      data-testid="mbd-partial-display">
      <label class="flex items-center gap-1">
        <input type="checkbox"
          data-testid="mbd-partial-toggle"
          :checked="mbdPartialEnabled"
          @change="setMbdPartialEnabled(($event.target as HTMLInputElement).checked)" />
        <span>允许部分显示（跳过坏图元，其余照常绘制）</span>
      </label>
      <div v-if="mbdPartialEnabled" class="mt-1">
        <span v-if="mbdSkippedCount > 0" data-testid="mbd-partial-banner">
          已跳过 {{ mbdSkippedCount }} 条，当前视图不代表完整标注。
        </span>
        <span v-else data-testid="mbd-partial-banner">当前没有需要跳过的图元。</span>
      </div>
      <div v-else class="mt-1 opacity-70">
        关闭时沿用原子拒绝（ADR 0046）：只要有一条图元无法映射，当前对象不显示任何标注。
      </div>
    </div>
    <div v-if="mbdDiagnostics.channel"
      class="m-2 rounded border border-slate-200 bg-slate-50 p-2 text-xs text-slate-700"
      data-testid="mbd-kind-filter">
      <div class="flex items-center justify-between gap-2">
        <span class="font-semibold">MBD 图元类别（显示 {{ mbdRecordCount }} 条）</span>
        <span class="flex gap-1">
          <button type="button"
            class="rounded border px-1.5 py-0.5"
            data-testid="mbd-kind-only-linear"
            @click="showOnlyMbdKind('linear_dim')">
            只看长度
          </button>
          <button type="button"
            class="rounded border px-1.5 py-0.5 disabled:opacity-40"
            data-testid="mbd-kind-all"
            :disabled="mbdKindFilter === null"
            @click="showAllMbdKinds()">
            全部
          </button>
        </span>
      </div>
      <p v-if="mbdKindFilter && !mbdRecordCount && mbdDiagnostics.sources.some(s => s.empty === false && !s.loadError && !s.deleted && !s.deduplicatedInto && !s.skipped.length)"
        role="status">
        当前筛选没有匹配的标注，请更换类别或恢复全部。
      </p>
      <div class="mt-1 flex flex-wrap gap-x-3 gap-y-1">
        <label v-for="kind in MBD_KINDS"
          :key="kind"
          class="flex items-center gap-1">
          <input type="checkbox"
            :data-mbd-kind="kind"
            :checked="isMbdKindShown(kind)"
            :disabled="isMbdKindShown(kind) && shownMbdKindCount === 1"
            @change="setMbdKindShown(kind, ($event.target as HTMLInputElement).checked)" />
          <span>{{ MBD_KIND_LABELS[kind] }}</span>
        </label>
      </div>
      <div class="mt-1 flex flex-wrap items-center justify-between gap-2"
        data-testid="mbd-lod">
        <label class="flex items-center gap-1">
          <input type="checkbox"
            data-testid="mbd-lod-enabled"
            :checked="!mbdLodDisabled"
            @change="setMbdLodEnabled(($event.target as HTMLInputElement).checked)" />
          <span>分级显示（LOD）</span>
        </label>
        <span data-testid="mbd-lod-hidden">
          <template v-if="mbdLodDisabled">已关闭，每条尺寸照常出图</template>
          <template v-else>
            LOD 隐藏 {{ mbdLodHidden.total }} 条（atta 远景 {{ mbdLodHidden.secondaryFar }} / 短段 {{ mbdLodHidden.shortLine }} / 收纳标牌 {{ mbdLodHidden.denseTag }} / 相压 {{ mbdLodHidden.overlap }} / 细节 {{ mbdLodHidden.detailFar }}<template v-if="mbdLodHidden.focus"> / 视距与聚焦 {{ mbdLodHidden.focus }}</template>）
          </template>
        </span>
      </div>
      <div class="mt-1 flex flex-wrap items-center justify-between gap-2"
        data-testid="mbd-3d">
        <label class="flex items-center gap-1">
          <input type="checkbox"
            data-testid="mbd-3d-enabled"
            :checked="!mbd3dDisabled"
            @change="setMbd3dEnabled(($event.target as HTMLInputElement).checked)" />
          <span>三维标注呈现（尺寸线外移 / 数字在线上方 / 实心箭头 / 标签卡片带引线）</span>
        </label>
        <span data-testid="mbd-3d-state">
          <template v-if="mbd3dDisabled">已关闭，按求解器原位几何平面出图</template>
          <template v-else>开</template>
        </span>
      </div>
    </div>
    <div class="m-2 rounded border border-slate-200 bg-slate-50 p-2 text-xs text-slate-700"
      data-testid="mbd-mode">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="flex flex-wrap items-center gap-2">
          <span>显示模式</span>
          <label class="flex items-center gap-1">
            <input type="radio"
              name="mbd-display-mode"
              value="engineering"
              data-testid="mbd-mode-engineering"
              :checked="mbdDisplayMode === 'engineering'"
              @change="setMbdDisplayMode('engineering')" />
            <span>Engineering（工程）</span>
          </label>
          <label class="flex items-center gap-1">
            <input type="radio"
              name="mbd-display-mode"
              value="inspection"
              data-testid="mbd-mode-inspection"
              :checked="mbdDisplayMode === 'inspection'"
              @change="setMbdDisplayMode('inspection')" />
            <span>Inspection（检视：被模型挡住的尺寸淡化）</span>
          </label>
        </span>
        <span data-testid="mbd-mode-state">
          <template v-if="mbdDisplayMode === 'inspection'">
            被遮挡 {{ dimensionOcclusion.occluded }} 条 / 可见 {{ dimensionOcclusion.visible }} 条
          </template>
          <template v-else>每条尺寸照工程图样全画</template>
        </span>
      </div>
    </div>
    <details v-if="diagnosticsVisible"
      :open="diagnosticsOpen"
      class="m-2 rounded border border-slate-200 bg-slate-50 p-2 text-xs text-slate-700"
      data-testid="mbd-diagnostics"
      @toggle="diagnosticsOpen = ($event.target as HTMLDetailsElement).open">
      <summary class="cursor-pointer font-semibold">
        MBD 诊断（{{ diagnosticsCount }}）
        <span v-if="mbdDiagnostics.channel" class="font-normal opacity-70">
          实时
          · {{ mbdDiagnostics.sourceId }}<span v-if="singleSourceAnnotationTypeLabel"
            data-testid="mbd-annotation-type"> · {{ singleSourceAnnotationTypeLabel }}</span>
        </span>
      </summary>
      <div v-if="mbdDiagnostics.loadError"
        class="mt-2 font-semibold text-red-700"
        data-testid="mbd-load-error">
        装载失败：{{ mbdDiagnostics.loadError }}
      </div>
      <!--
        多 BRAN 同屏（2026-11-02）：逐包分组，组头写 `refno · N 条诊断 · 失败/正常`。
        单源走下面的原拍平路径，零变化。
      -->
      <template v-if="diagnosticsSourceGroups">
        <details v-for="group in diagnosticsSourceGroups"
          :key="group.refno"
          open
          class="mt-2 rounded border p-1.5"
          :class="group.failed ? 'border-red-300 bg-red-50/40' : 'border-slate-200 bg-white'"
          data-testid="mbd-diagnostics-source"
          :data-refno="group.refno"
          :data-failed="group.failed ? 'true' : 'false'">
          <summary class="cursor-pointer font-semibold">
            {{ group.refno }}<span v-if="group.subject"> → {{ group.subject }}</span><span v-if="group.annotationTypeLabel"
              class="font-normal"
              data-testid="mbd-annotation-type"> · {{ group.annotationTypeLabel }}</span> · {{ group.total }} 条诊断 ·
            <span :class="group.failed ? 'text-red-700' : 'text-slate-700'">
              {{ group.status }}
            </span>
          </summary>
          <div v-if="group.loadError"
            class="mt-1 font-semibold text-red-700"
            :data-testid="`mbd-diagnostics-source-error-${group.refno}`">
            装载失败：{{ group.loadError }}
          </div>
          <div v-for="severity in (['error', 'warning', 'info'] as const)"
            :key="severity">
            <template v-if="group.bySeverity[severity].length > 0">
              <div class="mt-1 font-semibold"
                :class="{
                  'text-red-700': severity === 'error',
                  'text-amber-700': severity === 'warning',
                }">
                {{ severity }}（{{ group.bySeverity[severity].length }}）
              </div>
              <div v-for="issue in group.visibleBySeverity[severity]"
                :key="issue.id"
                class="mt-1 flex items-center justify-between gap-2"
                :data-issue-id="issue.id">
                <span class="min-w-0 break-all" :data-rule-id="issue.rule_id ?? ''">
                  [{{ issue.category }}<template v-if="issue.rule_id"> · {{ issue.rule_id }}</template>] {{ issue.message }}
                </span>
                <button v-if="issue.refno"
                  type="button"
                  class="shrink-0 rounded border px-1.5 py-0.5"
                  :data-locate-refno="issue.refno"
                  @click="locateIssueRefno(issue.refno)">
                  定位 {{ issue.refno }}
                </button>
              </div>
            </template>
          </div>
          <template v-if="group.visibleSkipped.length > 0">
            <div class="mt-1 font-semibold">
              跳过图元（{{ group.visibleSkipped.length }}）
            </div>
            <div v-for="entry in group.visibleSkipped"
              :key="entry.id"
              class="mt-1 break-all"
              :data-skipped-id="entry.id">
              {{ entry.id }}：{{ entry.reason }}
            </div>
          </template>
        </details>
      </template>
      <template v-else>
        <div v-for="severity in (['error', 'warning', 'info'] as const)"
          :key="severity">
          <template v-if="diagnosticsBySeverity[severity].length > 0">
            <div class="mt-2 font-semibold"
              :class="{
                'text-red-700': severity === 'error',
                'text-amber-700': severity === 'warning',
              }">
              {{ severity }}（{{ diagnosticsBySeverity[severity].length }}）
            </div>
            <div v-for="issue in visibleDiagnosticsBySeverity[severity]"
              :key="issue.id"
              class="mt-1 flex items-center justify-between gap-2"
              :data-issue-id="issue.id">
              <span class="min-w-0 break-all" :data-rule-id="issue.rule_id ?? ''">
                [{{ issue.category }}<template v-if="issue.rule_id"> · {{ issue.rule_id }}</template>] {{ issue.message }}
              </span>
              <button v-if="issue.refno"
                type="button"
                class="shrink-0 rounded border px-1.5 py-0.5"
                :data-locate-refno="issue.refno"
                @click="locateIssueRefno(issue.refno)">
                定位 {{ issue.refno }}
              </button>
            </div>
          </template>
        </div>
        <template v-if="mbdDiagnostics.skipped.length > 0">
          <div class="mt-2 font-semibold">
            跳过图元（{{ mbdDiagnostics.skipped.length }}）
          </div>
          <div v-for="entry in visibleSkippedDiagnostics"
            :key="entry.id"
            class="mt-1 break-all"
            :data-skipped-id="entry.id">
            {{ entry.id }}：{{ entry.reason }}
          </div>
        </template>
      </template>
      <template v-if="mbdDiagnostics.layoutMode || mbdDiagnostics.notes.length > 0">
        <div class="mt-2 font-semibold">求解器自报</div>
        <div v-if="mbdDiagnostics.layoutMode"
          class="mt-1"
          data-testid="mbd-layout-mode">
          排版模式：{{ mbdDiagnostics.layoutMode }}
        </div>
        <div v-for="note in mbdDiagnostics.notes"
          :key="note"
          class="mt-1 break-all">
          {{ note }}
        </div>
      </template>
      <div v-if="hiddenDiagnosticsCount > 0 || diagnosticsExpanded"
        class="mt-2">
        <button type="button"
          class="rounded border border-slate-300 px-1.5 py-0.5 hover:bg-slate-100"
          data-testid="mbd-diagnostics-toggle"
          @click="diagnosticsExpanded = !diagnosticsExpanded">
          <template v-if="diagnosticsExpanded">收起多余条目</template>
          <template v-else>显示全部（还有 {{ hiddenDiagnosticsCount }} 条）</template>
        </button>
      </div>
    </details>
    <!--
      尺寸列表不许收缩（以前是 min-h-0 flex-1：上面的块一多它就被分到 0 高）：内容多高就多高，由面板来滚；
      上面的块少、面板有富余时照旧撑满剩下的高度。
    -->
    <MbdChainPanel v-if="chainAnchor" ref="chainPanel" :key="chainAnchor.id"
      :anchor="chainAnchor"
      :records="externalRecords"
      :hidden-ids="hiddenExternalIds"
      :selected-id="selectedId"
      @locate="locateExternal"
      @toggle="toggleChain"
      @close="closeChain" />
    <div class="shrink-0 grow">
      <DimensionSemanticList :items="items"
        :selected-id="selectedId"
        :user="currentUser"
        :format-policy="DEFAULT_DIMENSION_FORMAT"
        :hidden-external-ids="hiddenExternalIds"
        :hidden-by-parent-ids="hiddenByParentIds"
        :group-label="listGroupLabel"
        :group-visibility="mbdFunctionGroupToggle.visibility"
        :on-select="select"
        :on-action="act"
        :on-toggle-group-visibility="mbdFunctionGroupToggle.toggle" />
    </div>
  </div>
</template>
