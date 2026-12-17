import { computed, onScopeDispose, ref, shallowRef } from 'vue';

import {
  genModelV1NameDiff,
  isGenModelV1RouteMissing,
  type GenModelV1NameDiffRequest,
  type GenModelV1RequestOptions,
  type NameDiffReportDto,
} from '@/api/genModelV1Api';
import {
  filterNameDiffRowsLocally,
  NAME_DIFF_PAGE_SIZE,
  NAME_DIFF_UNIT_LIMIT,
  nameDiffRowKey,
  parseManualNameDiffInput,
  sortNameDiffUnits,
  type NameDiffBatchOption,
  type NameDiffFilterCategory,
  type NameDiffQuerySpec,
} from '@/components/increment/nameDiffFormat';
import { subscribeGenModelV1GenerationChange } from '@/model-source/genModelV1/serviceLifecycle';

export type NameDiffFetcher = (
  req: GenModelV1NameDiffRequest,
  options?: GenModelV1RequestOptions,
) => Promise<NameDiffReportDto>;

export type UseNameDiffOptions = {
  fetcher?: NameDiffFetcher;
  pageSize?: number;
};

function describeNameDiffError(err: unknown): string {
  if (isGenModelV1RouteMissing(err)) {
    return '当前连接的后端版本较旧，尚未提供按名称对比接口（/api/v1/name-diff）';
  }
  return err instanceof Error ? err.message : String(err);
}

export function useNameDiff(options: UseNameDiffOptions = {}) {
  const fetcher = options.fetcher ?? genModelV1NameDiff;
  const pageSize = options.pageSize ?? NAME_DIFF_PAGE_SIZE;

  const query = ref<NameDiffQuerySpec | null>(null);
  const pickedBatchKey = ref('');
  const category = ref<NameDiffFilterCategory>('');
  const search = ref('');
  const renumberedOnly = ref(false);
  const cursors = ref<string[]>(['']);
  const expandedRowKey = ref('');
  const unitLimit = ref(NAME_DIFF_UNIT_LIMIT);

  const formDb = ref('');
  const formA = ref('');
  const formB = ref('');
  const formScope = ref('');
  const formError = ref('');

  const loading = ref(false);
  const error = ref<string | null>(null);
  const report = shallowRef<NameDiffReportDto | null>(null);

  let generation = 0;
  let activeController: AbortController | null = null;

  function abortInFlight() {
    activeController?.abort();
    activeController = null;
  }

  onScopeDispose(abortInFlight);
  onScopeDispose(subscribeGenModelV1GenerationChange(() => {
    generation++;
    abortInFlight();
    report.value = null;
    query.value = null;
    loading.value = false;
    error.value = null;
    pickedBatchKey.value = '';
    cursors.value = [''];
    formDb.value = '';
    formA.value = '';
    formB.value = '';
    formScope.value = '';
    formError.value = '模型服务已切换或重启，请重新选择批次或填写查询条件';
  }));

  async function load(): Promise<void> {
    const q = query.value;
    if (!q) return;

    abortInFlight();
    const controller = new AbortController();
    activeController = controller;
    const seq = ++generation;
    loading.value = true;
    error.value = null;

    const currentCursor = cursors.value[cursors.value.length - 1] || '';
    const req: GenModelV1NameDiffRequest = {
      dbnum: q.dbnum,
      ...(q.kind === 'window'
        ? { from: q.from, b: q.b }
        : q.kind === 'sessions'
          ? { a: q.a, b: q.b }
          : {}),
      ...(q.refnos.length > 0 ? { refnos: q.refnos } : {}),
      ...(category.value ? { categories: [category.value] } : {}),
      ...(category.value === 'unchanged' ? { unchanged: 'all' as const } : {}),
      limit: pageSize,
      ...(currentCursor ? { cursor: currentCursor } : {}),
    };

    try {
      const res = await fetcher(req, { signal: controller.signal });
      if (seq !== generation || controller.signal.aborted) return;
      unitLimit.value = NAME_DIFF_UNIT_LIMIT;
      report.value = res;
      // 批次起点是首个保存，手工重查的 a 必须取服务端解析出的前一会话。
      if (q.kind === 'window' && res.a != null && !formA.value
        && formDb.value === String(q.dbnum) && formB.value === String(q.b)) {
        formA.value = String(res.a);
      }
      expandedRowKey.value = '';
    } catch (err) {
      if (seq !== generation || controller.signal.aborted) return;
      if (err instanceof Error && err.name === 'AbortError') return;
      report.value = null;
      error.value = describeNameDiffError(err);
    } finally {
      if (seq === generation) {
        loading.value = false;
        if (activeController === controller) activeController = null;
      }
    }
  }

  function startQuery(nextQuery: NameDiffQuerySpec, batchKey = ''): Promise<void> {
    query.value = nextQuery;
    pickedBatchKey.value = batchKey;
    category.value = '';
    search.value = '';
    renumberedOnly.value = false;
    cursors.value = [''];
    expandedRowKey.value = '';
    report.value = null;
    error.value = null;
    return load();
  }

  function pickBatch(batch: NameDiffBatchOption): Promise<void> {
    formError.value = '';
    formDb.value = String(batch.dbnum);
    formA.value = '';
    formScope.value = '';
    formB.value = String(batch.to);
    return startQuery(
      { kind: 'window', dbnum: batch.dbnum, from: batch.from, b: batch.to, refnos: [] },
      batch.key,
    );
  }

  function runManual(): Promise<void> {
    const parsed = parseManualNameDiffInput(formDb.value, formA.value, formB.value, formScope.value);
    formError.value = parsed.error;
    if (!parsed.query) return Promise.resolve();
    return startQuery(parsed.query, '');
  }

  function setCategory(next: NameDiffFilterCategory): void {
    if (!query.value || next === category.value) return;
    category.value = next;
    cursors.value = [''];
    void load();
  }

  function goPage(delta: -1 | 1): void {
    const r = report.value;
    if (delta > 0) {
      if (!r?.truncated || !r.next_cursor) return;
      cursors.value = [...cursors.value, r.next_cursor];
    } else {
      if (cursors.value.length <= 1) return;
      cursors.value = cursors.value.slice(0, -1);
    }
    void load();
  }

  function toggleRowExpand(rowKey: string): void {
    expandedRowKey.value = expandedRowKey.value === rowKey ? '' : rowKey;
  }

  const rawRows = computed(() => report.value?.rows ?? []);

  const visibleRows = computed(() =>
    filterNameDiffRowsLocally(rawRows.value, {
      search: search.value,
      renumberedOnly: renumberedOnly.value,
    }),
  );

  const unitSummary = computed(() => sortNameDiffUnits(report.value?.units ?? [], unitLimit.value));
  function moreUnits() {
    unitLimit.value += NAME_DIFF_UNIT_LIMIT;
  }

  const pageNumber = computed(() => cursors.value.length);
  const canGoPrev = computed(() => cursors.value.length > 1 && !loading.value);
  const canGoNext = computed(() => Boolean(report.value?.truncated && report.value?.next_cursor) && !loading.value);

  return {
    query,
    pickedBatchKey,
    category,
    search,
    renumberedOnly,
    cursors,
    expandedRowKey,
    formDb,
    formA,
    formB,
    formScope,
    formError,
    loading,
    error,
    report,
    rawRows,
    visibleRows,
    unitSummary,
    moreUnits,
    pageNumber,
    canGoPrev,
    canGoNext,
    nameDiffRowKey,
    load,
    startQuery,
    pickBatch,
    runManual,
    setCategory,
    goPage,
    toggleRowExpand,
  };
}

export type NameDiffStore = ReturnType<typeof useNameDiff>;
