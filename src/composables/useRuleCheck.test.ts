import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  fetchAllRuleCatalogsMock,
  runSpatialRuleCheckMock,
  runBranRuleCheckMock,
  runBranRuleCheckAllMock,
  runRoomRuleCheckMock,
  runAttrRuleCheckMock,
} = vi.hoisted(() => ({
  fetchAllRuleCatalogsMock: vi.fn(),
  runSpatialRuleCheckMock: vi.fn(),
  runBranRuleCheckMock: vi.fn(),
  runBranRuleCheckAllMock: vi.fn(),
  runRoomRuleCheckMock: vi.fn(),
  runAttrRuleCheckMock: vi.fn(),
}));

vi.mock('@/api/ruleCheckApi', async () => {
  const actual = await vi.importActual<typeof import('@/api/ruleCheckApi')>('@/api/ruleCheckApi');
  return {
    ...actual,
    fetchAllRuleCatalogs: fetchAllRuleCatalogsMock,
    runSpatialRuleCheck: runSpatialRuleCheckMock,
    runBranRuleCheck: runBranRuleCheckMock,
    runBranRuleCheckAll: runBranRuleCheckAllMock,
    runRoomRuleCheck: runRoomRuleCheckMock,
    runAttrRuleCheck: runAttrRuleCheckMock,
  };
});

import { parseScopeRefnoList, resetRuleCheckStore, useRuleCheck } from './useRuleCheck';

describe('useRuleCheck', () => {
  beforeEach(() => {
    resetRuleCheckStore();
    fetchAllRuleCatalogsMock.mockReset();
    runSpatialRuleCheckMock.mockReset();
    runBranRuleCheckMock.mockReset();
    runBranRuleCheckAllMock.mockReset();
    runRoomRuleCheckMock.mockReset();
    runAttrRuleCheckMock.mockReset();

    fetchAllRuleCatalogsMock.mockResolvedValue({
      rules: [
        { engine: 'spatial', id: 'HYD-001', issue: 315, discipline: '水工', title: '水工净距', requirement: '>=300mm' },
        { engine: 'bran', id: 'INST-222', issue: 222, discipline: '仪控', title: '直管段', requirement: '>=5D' },
        { engine: 'rooms', id: 'ELEC-250', issue: 250, discipline: '电气', title: '配电室通道', requirement: '>=1500mm' },
        { engine: 'attrs', id: 'ELEC-282', issue: 282, discipline: '电气', title: '火灾分区', requirement: '红黄标注' },
      ],
      warnings: [],
    });
  });

  it('parses comma/space separated scope refnos and normalizes slashes', () => {
    expect(parseScopeRefnoList('24381/1, 24381_2；24381/3')).toEqual([
      '24381_1',
      '24381_2',
      '24381_3',
    ]);
  });

  it('loads catalogs and filters by engine, discipline, and keyword', async () => {
    const store = useRuleCheck();
    await store.loadCatalogs();

    expect(store.state.catalogLoaded).toBe(true);
    expect(store.engineCounts.value).toEqual({ all: 4, spatial: 1, bran: 1, rooms: 1, attrs: 1 });
    expect(store.disciplineCounts.value['电气']).toBe(2);

    store.state.activeDiscipline = '电气';
    expect(store.filteredCatalog.value.map((r) => r.id)).toEqual(['ELEC-250', 'ELEC-282']);

    store.state.searchKeyword = '#282';
    expect(store.filteredCatalog.value.map((r) => r.id)).toEqual(['ELEC-282']);
  });

  it('skips bran with warning when activeEngine=all and branRefno is empty, and runs other engines', async () => {
    runSpatialRuleCheckMock.mockResolvedValue({
      tree_state: 'ready',
      rules_run: 1,
      elapsed_ms: 10,
      warnings: [],
      results: [
        {
          id: 'HYD-001',
          issue: 315,
          discipline: '水工',
          title: '水工净距',
          requirement: '>=300mm',
          unit: 'mm',
          source_items: 2,
          target_items: 2,
          violation_total: 1,
          truncated: false,
          violations: [
            {
              source: { refno: '24381_1', noun: 'PIPE' },
              target: { refno: '24381_2', noun: 'WALL' },
              measured_mm: 180,
              threshold_mm: 300,
              margin_mm: -120,
              highlight_refnos: ['24381_1', '24381_2'],
            },
          ],
        },
      ],
    });
    runRoomRuleCheckMock.mockResolvedValue({
      tree_state: 'ready',
      room_count: 1,
      rules_run: 1,
      elapsed_ms: 5,
      warnings: [],
      results: [],
    });
    runAttrRuleCheckMock.mockResolvedValue({
      tree_state: 'ready',
      rules_run: 1,
      elapsed_ms: 3,
      warnings: [],
      results: [
        {
          id: 'ELEC-282',
          issue: 282,
          discipline: '电气',
          title: '火灾分区',
          requirement: '红黄',
          checked_items: 1,
          violation_total: 1,
          truncated: false,
          violations: [
            {
              source_refno: '24381_9',
              source_noun: 'CTRAY',
              highlight_color: 'yellow',
              highlight_refnos: ['24381_9'],
              detail: '局部性火灾',
            },
          ],
        },
      ],
    });

    const store = useRuleCheck();
    await store.loadCatalogs();
    await store.runChecks();

    expect(runBranRuleCheckMock).not.toHaveBeenCalled();
    expect(store.state.runWarnings.some((w) => w.includes('未填 BRAN refno'))).toBe(true);
    expect(store.summaryStats.value.violations).toBe(2);
    expect(store.summaryStats.value.firezones).toBe(1);
    expect(store.summaryStats.value.precise).toBeNull();
    expect(store.state.totalElapsedMs).toBe(18);
  });

  it('requires branRefno when explicitly running bran engine', async () => {
    const store = useRuleCheck();
    await store.loadCatalogs();
    store.state.activeEngine = 'bran';
    await store.runChecks();

    expect(store.state.runError).toContain('BRAN');
  });

  it('passes ordered scopeRefnos when running attrs engine with selected rules', async () => {
    runAttrRuleCheckMock.mockResolvedValue({ elapsed_ms: 2, results: [] });

    const store = useRuleCheck();
    await store.loadCatalogs();
    store.state.activeEngine = 'attrs';
    store.toggleRuleSelection('ELEC-282');
    store.appendScopeRefno('24381/10');
    store.appendScopeRefno('24381/20');
    await store.runChecks();

    expect(runAttrRuleCheckMock).toHaveBeenCalledWith(
      ['ELEC-282'],
      ['24381_10', '24381_20'],
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('passes the precise flag to the spatial engine and sums precise stats of refinable rules', async () => {
    runSpatialRuleCheckMock.mockResolvedValue({
      tree_state: 'Ready',
      precise: true,
      rules_run: 2,
      elapsed_ms: 40,
      warnings: [],
      results: [
        {
          id: 'HYD-001',
          issue: 315,
          discipline: '水工',
          title: '水工净距',
          requirement: '>=300mm',
          unit: 'mm',
          source_items: 5,
          target_items: 5,
          violation_total: 1,
          truncated: false,
          precise: { refinable: true, aabb_findings: 4, candidates: 6, exact: 5, unavailable: 1, cleared: 3 },
          violations: [
            {
              source: { refno: '24381_1', noun: 'PIPE' },
              target: { refno: '24381_2', noun: 'WALL' },
              measured_mm: 120,
              threshold_mm: 300,
              margin_mm: -180,
              highlight_refnos: ['24381_1', '24381_2'],
              accuracy: 'exact-surface',
              exact_surface_mm: 120,
            },
          ],
        },
        {
          id: 'HYD-009',
          issue: 316,
          discipline: '水工',
          title: '上方净空',
          requirement: '<=100mm',
          unit: 'mm',
          source_items: 2,
          target_items: 2,
          violation_total: 0,
          truncated: false,
          precise: { refinable: false, aabb_findings: 2, candidates: 0, exact: 0, unavailable: 0, cleared: 0 },
          violations: [],
        },
      ],
    });

    const store = useRuleCheck();
    await store.loadCatalogs();
    store.state.activeEngine = 'spatial';
    store.state.precise = true;
    await store.runChecks();

    expect(runSpatialRuleCheckMock).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      { precise: true },
    );
    expect(store.summaryStats.value.precise).toEqual({
      status: 'full',
      refinableRules: 1,
      aabbFindings: 4,
      cleared: 3,
      dedupMerged: 0,
      kept: 1,
      candidates: 6,
      exact: 5,
      unavailable: 1,
      capped: 0,
    });
  });

  it('passes respectScope=true when filtering BRAN by discipline, and omits it when user explicitly checks a rule', async () => {
    runBranRuleCheckAllMock.mockResolvedValue({
      brans_total: 10,
      brans_checked: 10,
      brans_failed: 0,
      rules_run: 1,
      elapsed_ms: 80,
      warnings: [],
      results: [],
    });

    const store = useRuleCheck();
    await store.loadCatalogs();
    store.state.activeEngine = 'bran';
    store.state.branScope = 'all';
    store.state.activeDiscipline = '仪控';
    await store.runChecks();

    expect(runBranRuleCheckAllMock).toHaveBeenLastCalledWith(
      ['INST-222'],
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      { respectScope: true },
    );

    store.toggleRuleSelection('INST-222');
    await store.runChecks();

    expect(runBranRuleCheckAllMock).toHaveBeenLastCalledWith(
      ['INST-222'],
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('runs project-wide BRAN without a refno when the BRAN scope is all', async () => {
    runBranRuleCheckAllMock.mockResolvedValue({
      brans_total: 10,
      brans_checked: 9,
      brans_failed: 1,
      rules_run: 1,
      elapsed_ms: 1500,
      warnings: [],
      results: [],
    });

    const store = useRuleCheck();
    await store.loadCatalogs();
    store.state.activeEngine = 'bran';
    store.state.branScope = 'all';
    await store.runChecks();

    expect(store.state.runError).toBeNull();
    expect(runBranRuleCheckMock).not.toHaveBeenCalled();
    expect(runBranRuleCheckAllMock).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(store.summaryStats.value.branAll).toEqual({
      bransTotal: 10,
      bransChecked: 9,
      bransSkipped: 0,
      bransMissingDb: 0,
      bransFailed: 1,
      scopeApplied: undefined,
    });
    expect(store.state.totalElapsedMs).toBe(1500);
  });

  it('shares siteZoneScope across spatial and project-wide BRAN runs', async () => {
    runSpatialRuleCheckMock.mockResolvedValue({
      tree_state: 'ready',
      scope_applied: ['24381/42520'],
      rules_run: 1,
      elapsed_ms: 5,
      warnings: [],
      results: [],
    });
    runBranRuleCheckAllMock.mockResolvedValue({
      brans_total: 4,
      brans_checked: 3,
      brans_skipped: 0,
      brans_missing_db: 1,
      brans_failed: 0,
      scope_applied: ['24381/42520'],
      rules_run: 1,
      elapsed_ms: 12,
      warnings: [],
      results: [],
    });
    runRoomRuleCheckMock.mockResolvedValue({
      tree_state: 'ready',
      room_count: 10,
      diagnostics: {
        rooms_total: 10,
        rooms_with_bounds: 10,
        rooms_with_items: 8,
        equipments_in_rooms: 15,
        multi_room_equipments: 1,
        cabinets_matched: 0,
        batteries_matched: 0,
        transformers_matched: 0,
        electrical_rooms_matched: 0,
        top_equipment_suffixes: [{ suffix: 'SWG', count: 6 }],
      },
      rules_run: 1,
      elapsed_ms: 3,
      warnings: [],
      results: [
        {
          id: 'ELEC-250',
          issue: 250,
          discipline: '电气',
          title: '通道',
          requirement: '>=1500mm',
          unit: 'mm',
          rooms_checked: 0,
          violation_total: 0,
          truncated: false,
          violations: [],
        },
      ],
    });
    runAttrRuleCheckMock.mockResolvedValue({ elapsed_ms: 1, results: [] });

    const store = useRuleCheck();
    await store.loadCatalogs();
    store.state.branScope = 'all';
    store.appendSiteZoneScopeRefno('24381/42520');
    await store.runChecks();

    expect(runSpatialRuleCheckMock).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      { precise: false, scope: ['24381_42520'] },
    );
    expect(runBranRuleCheckAllMock).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      { scope: ['24381_42520'] },
    );
    expect(store.summaryStats.value.branAll?.bransMissingDb).toBe(1);
    expect(store.summaryStats.value.roomDiagnostics?.roomsCheckedTotal).toBe(0);
    expect(store.summaryStats.value.roomDiagnostics?.topEquipmentSuffixes[0]).toEqual({ suffix: 'SWG', count: 6 });
  });

  it('records each engine run, keeps the other engines when one fails, and retries only the failed one', async () => {
    runSpatialRuleCheckMock.mockResolvedValue({ tree_state: 'ready', rules_run: 1, elapsed_ms: 10, warnings: [], results: [] });
    runRoomRuleCheckMock
      .mockRejectedValueOnce(new Error('rooms offline'))
      .mockResolvedValue({ tree_state: 'ready', room_count: 1, rules_run: 1, elapsed_ms: 4, warnings: [], results: [] });
    runAttrRuleCheckMock.mockResolvedValue({ elapsed_ms: 2, results: [] });

    const store = useRuleCheck();
    await store.loadCatalogs();
    await store.runChecks();

    expect(store.state.runError).toBeNull();
    expect(store.state.engineRuns.map((r) => [r.engine, r.status])).toEqual([
      ['spatial', 'done'],
      ['rooms', 'failed'],
      ['attrs', 'done'],
    ]);
    expect(store.state.engineRuns[1]!.error).toBe('rooms offline');
    expect(store.state.batches.map((b) => b.engine)).toEqual(['spatial', 'attrs']);

    await store.retryEngine('rooms');

    expect(runRoomRuleCheckMock).toHaveBeenCalledTimes(2);
    expect(runSpatialRuleCheckMock).toHaveBeenCalledTimes(1);
    expect(store.state.engineRuns.find((r) => r.engine === 'rooms')?.status).toBe('done');
    expect(store.state.batches.map((b) => b.engine)).toEqual(['spatial', 'rooms', 'attrs']);
    expect(store.state.running).toBe(false);
  });

  it('reports the engine error when every engine of the run fails', async () => {
    runSpatialRuleCheckMock.mockRejectedValue(new Error('spatial tree not ready'));

    const store = useRuleCheck();
    await store.loadCatalogs();
    store.state.activeEngine = 'spatial';
    await store.runChecks();

    expect(store.state.runError).toBe('spatial tree not ready');
    expect(store.state.engineRuns.map((r) => r.status)).toEqual(['failed']);
  });

  it('merges a finished engine while others still run and keeps it when the run is cancelled', async () => {
    let resolveAttrs!: (value: unknown) => void;
    runSpatialRuleCheckMock.mockResolvedValue({
      tree_state: 'ready',
      rules_run: 1,
      elapsed_ms: 10,
      warnings: [],
      results: [
        {
          id: 'HYD-001',
          issue: 315,
          discipline: '水工',
          title: '水工净距',
          requirement: '>=300mm',
          unit: 'mm',
          source_items: 1,
          target_items: 1,
          violation_total: 0,
          truncated: false,
          violations: [],
        },
      ],
    });
    runRoomRuleCheckMock.mockResolvedValue({ elapsed_ms: 1, results: [] });
    runAttrRuleCheckMock.mockReturnValue(new Promise((resolve) => {
      resolveAttrs = resolve;
    }));

    const store = useRuleCheck();
    await store.loadCatalogs();
    const running = store.runChecks();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(store.state.running).toBe(true);
    expect(store.state.results.map((r) => r.id)).toEqual(['HYD-001']);
    expect(store.state.engineRuns.find((r) => r.engine === 'attrs')?.status).toBe('running');

    store.cancelRun();
    expect(store.state.running).toBe(false);
    expect(store.state.engineRuns.find((r) => r.engine === 'attrs')?.status).toBe('cancelled');

    resolveAttrs({ elapsed_ms: 1, results: [] });
    await running;
    expect(store.state.batches.map((b) => b.engine)).toEqual(['spatial', 'rooms']);
    expect(store.state.results.map((r) => r.id)).toEqual(['HYD-001']);
  });

  it('keeps state.running true until concurrent retryEngine requests all finish', async () => {
    let resolveSpatialRetry!: (v: any) => void;
    let resolveAttrsRetry!: (v: any) => void;

    runSpatialRuleCheckMock.mockResolvedValueOnce({ elapsed_ms: 1, results: [] });
    runRoomRuleCheckMock.mockResolvedValueOnce({ elapsed_ms: 1, results: [] });
    runAttrRuleCheckMock.mockResolvedValueOnce({ elapsed_ms: 1, results: [] });

    const store = useRuleCheck();
    await store.loadCatalogs();
    await store.runChecks();
    expect(store.state.running).toBe(false);

    runSpatialRuleCheckMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSpatialRetry = resolve;
      }),
    );
    runAttrRuleCheckMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveAttrsRetry = resolve;
      }),
    );

    const firstRetry = store.retryEngine('spatial');
    const secondRetry = store.retryEngine('attrs');
    expect(store.state.running).toBe(true);

    resolveSpatialRetry({ elapsed_ms: 1, results: [] });
    await firstRetry;
    expect(store.state.running).toBe(true);

    resolveAttrsRetry({ elapsed_ms: 1, results: [] });
    await secondRetry;
    expect(store.state.running).toBe(false);
  });

  it('updates runStartedAt and runElapsedMs on standalone retryEngine and shared controller completion', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-02T00:00:00Z'));

      let resolveAttrsFirst!: (v: any) => void;
      runSpatialRuleCheckMock.mockResolvedValueOnce({ elapsed_ms: 1, results: [] });
      runRoomRuleCheckMock.mockResolvedValueOnce({ elapsed_ms: 1, results: [] });
      runAttrRuleCheckMock.mockReturnValueOnce(new Promise((resolve) => {
        resolveAttrsFirst = resolve;
      }));

      const store = useRuleCheck();
      await store.loadCatalogs();

      // Overlap retryEngine on spatial while runChecks is still running attrs, then let retryEngine finish last
      const runPromise = store.runChecks();
      await vi.advanceTimersByTimeAsync(10);
      let resolveSpatialRetry!: (v: any) => void;
      runSpatialRuleCheckMock.mockReturnValueOnce(new Promise((resolve) => {
        resolveSpatialRetry = resolve;
      }));
      const overlapRetry = store.retryEngine('spatial');
      await vi.advanceTimersByTimeAsync(20);
      resolveAttrsFirst({ elapsed_ms: 1, results: [] });
      await runPromise;
      expect(store.state.running).toBe(true);

      await vi.advanceTimersByTimeAsync(35);
      resolveSpatialRetry({ elapsed_ms: 1, results: [] });
      await overlapRetry;
      expect(store.state.running).toBe(false);
      expect(store.state.runElapsedMs).toBeGreaterThanOrEqual(65);

      // Standalone retryEngine after idle must reset runStartedAt and update runElapsedMs
      vi.setSystemTime(new Date('2026-12-02T00:01:00Z'));
      let resolveStandalone!: (v: any) => void;
      runRoomRuleCheckMock.mockReturnValueOnce(new Promise((resolve) => {
        resolveStandalone = resolve;
      }));
      const standalone = store.retryEngine('rooms');
      const expectedStart = Date.now();
      expect(store.state.runStartedAt).toBe(expectedStart);
      await vi.advanceTimersByTimeAsync(45);
      resolveStandalone({ elapsed_ms: 1, results: [] });
      await standalone;
      expect(store.state.running).toBe(false);
      expect(store.state.runElapsedMs).toBe(45);
    } finally {
      vi.useRealTimers();
    }
  });

  it('tracks uncheckedRules separately when checkedCount is 0 and excludes omitted counts', async () => {
    runSpatialRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      rules_run: 2,
      elapsed_ms: 5,
      warnings: [],
      results: [
        {
          id: 'HYD-001',
          issue: 315,
          discipline: '水工',
          title: '水工净距',
          requirement: '>=300mm',
          unit: 'mm',
          source_items: 0,
          target_items: 0,
          violation_total: 0,
          truncated: false,
          violations: [],
        },
        {
          id: 'HYD-002',
          issue: 316,
          discipline: '水工',
          title: '净距2',
          requirement: '>=300mm',
          unit: 'mm',
          violation_total: 0,
          truncated: false,
          violations: [],
        },
      ],
    });
    runRoomRuleCheckMock.mockResolvedValueOnce({ tree_state: 'ready', room_count: 1, rules_run: 0, elapsed_ms: 1, warnings: [], results: [] });
    runAttrRuleCheckMock.mockResolvedValueOnce({ tree_state: 'ready', rules_run: 0, elapsed_ms: 1, warnings: [], results: [] });

    const store = useRuleCheck();
    await store.loadCatalogs();
    await store.runChecks();

    expect(store.summaryStats.value.rulesRun).toBe(2);
    expect(store.summaryStats.value.uncheckedRules).toBe(1);
    expect(store.summaryStats.value.checkedRules).toBe(1);
  });

  it('computes effectiveRunPlan counts across engine/filter scopes and errors cleanly on empty plans without wiping prior results', async () => {
    runSpatialRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      rules_run: 1,
      elapsed_ms: 12,
      warnings: ['历史提示'],
      results: [
        {
          id: 'HYD-001',
          issue: 315,
          discipline: '水工',
          title: '水工净距',
          requirement: '>=300mm',
          unit: 'mm',
          source_items: 4,
          target_items: 2,
          violation_total: 0,
          truncated: false,
          violations: [],
        },
      ],
    });
    runRoomRuleCheckMock.mockResolvedValueOnce({ tree_state: 'ready', room_count: 1, rules_run: 0, elapsed_ms: 1, warnings: [], results: [] });
    runAttrRuleCheckMock.mockResolvedValueOnce({ tree_state: 'ready', rules_run: 0, elapsed_ms: 1, warnings: [], results: [] });

    const store = useRuleCheck();
    await store.loadCatalogs();
    const okFirst = await store.runChecks();
    expect(okFirst).toBe(true);
    expect(store.state.results).toHaveLength(1);

    // Selecting across engines while restricting activeEngine = 'spatial' exposes excludedSelectedCount
    store.toggleRuleSelection('HYD-001');
    store.toggleRuleSelection('ELEC-282');
    store.state.activeEngine = 'spatial';
    expect(store.effectiveRunPlan.value.runnableCount).toBe(1);
    expect(store.effectiveRunPlan.value.excludedSelectedCount).toBe(1);

    // Selecting only BRAN under activeEngine=all with empty single refno excludes BRAN cleanly and gives actionable BRAN error
    store.clearRuleSelection();
    store.toggleRuleSelection('INST-222');
    store.state.activeEngine = 'all';
    store.state.branScope = 'single';
    store.state.branRefno = '';
    expect(store.effectiveRunPlan.value.runnableCount).toBe(0);
    expect(store.effectiveRunPlan.value.skippedBranCount).toBe(1);
    const branOnlyFail = await store.runChecks();
    expect(branOnlyFail).toBe(false);
    expect(store.state.runError).toContain('BRAN');
    expect(store.state.results.map((r) => r.id)).toEqual(['HYD-001']);

    // Pre-run BRAN validation failure preserves prior batches/results
    store.clearRuleSelection();
    store.state.activeEngine = 'bran';
    store.state.branScope = 'single';
    store.state.branRefno = '';
    const branFail = await store.runChecks();
    expect(branFail).toBe(false);
    expect(store.state.runError).toContain('BRAN');
    expect(store.state.results.map((r) => r.id)).toEqual(['HYD-001']);
    expect(store.state.batches.length).toBeGreaterThan(0);

    // Empty filtered plan errors cleanly and preserves prior results
    store.clearRuleSelection();
    store.state.activeEngine = 'all';
    store.state.searchKeyword = 'definitely-non-existent-rule-id';
    expect(store.effectiveRunPlan.value.runnableCount).toBe(0);
    const emptyFail = await store.runChecks();
    expect(emptyFail).toBe(false);
    expect(store.state.runError).toContain('没有可运行的规则');
    expect(store.state.results.map((r) => r.id)).toEqual(['HYD-001']);
  });

  it('tracks saved local baseline and computes added, unchanged, and resolved diff counts across reruns', async () => {
    const map = new Map<string, string>();
    const memoryStorage: Storage = {
      get length() { return map.size; },
      clear: () => map.clear(),
      getItem: (k: string) => map.get(k) ?? null,
      key: (i: number) => Array.from(map.keys())[i] ?? null,
      removeItem: (k: string) => { map.delete(k); },
      setItem: (k: string, v: string) => { map.set(k, v); },
    };
    vi.stubGlobal('localStorage', memoryStorage);
    Object.defineProperty(window, 'localStorage', { value: memoryStorage, configurable: true });
    const store = useRuleCheck();
    store.initBaseline('AvevaMarineSample', 'ALL');
    await store.loadCatalogs();

    runSpatialRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      rules_run: 1,
      elapsed_ms: 8,
      warnings: [],
      results: [
        {
          id: 'HYD-001',
          issue: 315,
          discipline: '水工',
          title: '水工净距',
          requirement: '>=300mm',
          unit: 'mm',
          source_items: 2,
          target_items: 2,
          violation_total: 1,
          truncated: false,
          violations: [
            {
              fingerprint: 'v1:aaaaaaaaaaaaaaaaaaaaaaaa',
              source: { refno: '24381_1', noun: 'PIPE' },
              target: { refno: '24381_2', noun: 'WALL' },
              measured_mm: 180,
              threshold_mm: 300,
              margin_mm: -120,
              highlight_refnos: ['24381_1', '24381_2'],
            },
          ],
        },
      ],
    });
    runAttrRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      rules_run: 1,
      elapsed_ms: 4,
      warnings: [],
      results: [
        {
          id: 'ELEC-282',
          issue: 282,
          discipline: '电气',
          title: '火灾分区',
          requirement: '红黄',
          checked_items: 1,
          violation_total: 1,
          truncated: false,
          violations: [
            {
              fingerprint: 'v1:bbbbbbbbbbbbbbbbbbbbbbbb',
              item: { refno: '24381_3', noun: 'EQUI' },
              measured_mm: 0,
              threshold_mm: 0,
              margin_mm: 0,
              highlight_refnos: ['24381_3'],
              detail: 'firezone',
            },
          ],
        },
      ],
    });

    await store.runChecks();
    expect(store.saveCurrentAsBaseline('全部引擎 · 全专业')).toBe(true);
    expect(store.state.baselineSnapshot?.totalCount).toBe(2);
    expect(store.baselineDiff.value?.counts).toEqual({
      added: 0,
      unchanged: 2,
      resolved: 0,
      uncompared: 0,
      baselineTotal: 2,
      currentTotal: 2,
    });

    // Simulate page reload into a fresh store instance backed by localStorage
    resetRuleCheckStore();
    store.initBaseline('AvevaMarineSample', 'ALL');
    expect(store.state.baselineSnapshot?.totalCount).toBe(2);

    // Next run: ELEC-282 fixed (resolved), HYD-001 still failing (unchanged), new HYD-001 hit (added)
    runSpatialRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      rules_run: 1,
      elapsed_ms: 9,
      warnings: [],
      results: [
        {
          id: 'HYD-001',
          issue: 315,
          discipline: '水工',
          title: '水工净距',
          requirement: '>=300mm',
          unit: 'mm',
          source_items: 2,
          target_items: 2,
          violation_total: 2,
          truncated: false,
          violations: [
            {
              fingerprint: 'v1:aaaaaaaaaaaaaaaaaaaaaaaa',
              source: { refno: '24381_1', noun: 'PIPE' },
              target: { refno: '24381_2', noun: 'WALL' },
              measured_mm: 195,
              threshold_mm: 300,
              margin_mm: -105,
              highlight_refnos: ['24381_1', '24381_2'],
            },
            {
              fingerprint: 'v1:cccccccccccccccccccccccc',
              source: { refno: '24381_8', noun: 'PIPE' },
              target: { refno: '24381_9', noun: 'WALL' },
              measured_mm: 120,
              threshold_mm: 300,
              margin_mm: -180,
              highlight_refnos: ['24381_8', '24381_9'],
            },
          ],
        },
      ],
    });
    runAttrRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      rules_run: 1,
      elapsed_ms: 2,
      warnings: [],
      results: [
        {
          id: 'ELEC-282',
          issue: 282,
          discipline: '电气',
          title: '火灾分区',
          requirement: '红黄',
          checked_items: 1,
          violation_total: 0,
          truncated: false,
          violations: [],
        },
      ],
    });

    await store.runChecks();
    expect(store.baselineDiff.value?.counts).toEqual({
      added: 1,
      unchanged: 1,
      resolved: 1,
      uncompared: 0,
      baselineTotal: 2,
      currentTotal: 2,
    });
    expect(store.baselineDiff.value?.resolvedEntries.map((e) => e.fingerprint)).toEqual([
      'v1:bbbbbbbbbbbbbbbbbbbbbbbb',
    ]);

    store.setDiffFilter('added');
    expect(store.state.diffFilter).toBe('added');

    // Calling initBaseline again for the same project/MDB preserves diffFilter and snapshot
    store.initBaseline('AvevaMarineSample', 'ALL');
    expect(store.state.diffFilter).toBe('added');

    // Switching project scopes isolates baselines and resets diffFilter
    store.initBaseline('OtherProject', 'ALL');
    expect(store.state.baselineSnapshot).toBeNull();
    expect(store.state.diffFilter).toBe('all');

    store.initBaseline('AvevaMarineSample', 'ALL');
    expect(store.state.baselineSnapshot?.totalCount).toBe(2);

    // Failed or omitted engines are counted as uncompared rather than falsely resolved
    runSpatialRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      rules_run: 1,
      elapsed_ms: 4,
      warnings: [],
      results: [],
    });
    runAttrRuleCheckMock.mockRejectedValueOnce(new Error('HTTP 503'));
    await store.runChecks();
    expect(store.baselineDiff.value?.counts.resolved).toBe(0);
    expect(store.baselineDiff.value?.counts.uncompared).toBe(2);

    store.clearBaseline();
    expect(store.state.baselineSnapshot).toBeNull();
    expect(store.baselineDiff.value).toBeNull();
  });
});
