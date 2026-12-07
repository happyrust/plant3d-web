import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick } from 'vue';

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

const viewerContextStub = vi.hoisted(() => ({
  viewerRef: { value: null as unknown },
}));

vi.mock('@/composables/useViewerContext', () => ({
  useViewerContext: () => viewerContextStub,
}));

const selectionStub = vi.hoisted(() => ({
  selectedRefno: { value: '24381_777' },
  setSelectedRefno: vi.fn(),
}));

vi.mock('@/composables/useSelectionStore', () => ({
  useSelectionStore: () => selectionStub,
}));

const spatialQueryStub = vi.hoisted(() => ({
  ensureRefnosLoaded: vi.fn(async () => ({ ok: [] as string[], fail: [] as string[] })),
}));

vi.mock('@/composables/useSpatialQuery', () => ({
  useSpatialQuery: () => spatialQueryStub,
}));

import RuleCheckPanel from './RuleCheckPanel.vue';

import { resetRuleCheckStore } from '@/composables/useRuleCheck';
import { resetRuleCheckOverlayStore, useRuleCheckOverlay } from '@/composables/useRuleCheckOverlay';

async function flushUi() {
  await Promise.resolve();
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('RuleCheckPanel', () => {
  let host: HTMLDivElement;
  let app: ReturnType<typeof createApp> | null = null;

  beforeEach(() => {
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
    resetRuleCheckStore();
    resetRuleCheckOverlayStore();
    host = document.createElement('div');
    document.body.appendChild(host);
    selectionStub.setSelectedRefno.mockReset();
    spatialQueryStub.ensureRefnosLoaded.mockReset().mockResolvedValue({ ok: [], fail: [] });

    fetchAllRuleCatalogsMock.mockReset().mockResolvedValue({
      rules: [
        { engine: 'spatial', id: 'LAY-189', issue: 189, discipline: '布置', title: '净距规则', requirement: '>=500mm' },
        { engine: 'attrs', id: 'ELEC-282', issue: 282, discipline: '电气', title: '火灾分区', requirement: '红黄高亮' },
      ],
      warnings: [],
    });
    runSpatialRuleCheckMock.mockReset().mockResolvedValue({
      tree_state: 'ready',
      rules_run: 1,
      elapsed_ms: 9,
      warnings: [],
      results: [
        {
          id: 'LAY-189',
          issue: 189,
          discipline: '布置',
          title: '净距规则',
          requirement: '>=500mm',
          unit: 'mm',
          source_items: 2,
          target_items: 2,
          violation_total: 1,
          truncated: false,
          violations: [
            {
              source: { refno: '24381_10', noun: 'PIPE' },
              target: { refno: '24381_20', noun: 'WALL' },
              measured_mm: 240,
              threshold_mm: 500,
              margin_mm: -260,
              highlight_refnos: ['24381_10', '24381_20'],
            },
          ],
        },
      ],
    });
    runRoomRuleCheckMock.mockReset().mockResolvedValue({
      tree_state: 'ready',
      room_count: 1,
      rules_run: 0,
      elapsed_ms: 2,
      warnings: [],
      results: [],
    });
    runAttrRuleCheckMock.mockReset().mockResolvedValue({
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
          requirement: '红黄高亮',
          checked_items: 1,
          violation_total: 1,
          truncated: false,
          violations: [
            {
              source_refno: '24381_500',
              source_noun: 'CTRAY',
              highlight_color: 'red',
              highlight_refnos: ['24381_500', '24381_501'],
              detail: '扩散性火灾分区',
            },
          ],
        },
      ],
    });
    runBranRuleCheckMock.mockReset();
    runBranRuleCheckAllMock.mockReset();
    viewerContextStub.viewerRef.value = null;
  });

  afterEach(() => {
    app?.unmount();
    app = null;
    host.remove();
  });

  it('loads catalogs on mount, executes rule check, renders badges, and focuses 3D viewer on click', async () => {
    const ensureRefnos = vi.fn();
    const setObjectsVisible = vi.fn();
    const setObjectsSelected = vi.fn();
    const getAABB = vi.fn(() => [0, 0, 0, 10, 10, 10]);
    const flyTo = vi.fn();
    viewerContextStub.viewerRef.value = {
      scene: { ensureRefnos, setObjectsVisible, setObjectsSelected, getAABB },
      cameraFlight: { flyTo },
    };

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    expect(host.querySelector('[data-testid="rule-check-total-count"]')?.textContent?.trim()).toBe('2 条');

    const runBtn = host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]');
    expect(runBtn).not.toBeNull();
    runBtn!.click();
    await flushUi();

    const rows = host.querySelectorAll('[data-testid="rule-check-violation-row"]');
    expect(rows.length).toBe(2);
    expect(host.textContent).toContain('扩散性火灾');
    expect(host.textContent).toContain('实测 240.0 mm');

    const focusBtns = host.querySelectorAll<HTMLButtonElement>('[data-testid="rule-check-focus-btn"]');
    focusBtns[0]!.click();
    await flushUi();

    expect(selectionStub.setSelectedRefno).toHaveBeenCalledWith('24381_10');
    expect(spatialQueryStub.ensureRefnosLoaded).toHaveBeenCalledWith(['24381_10', '24381_20']);
    expect(ensureRefnos).toHaveBeenCalledWith(['24381_10', '24381_20']);
    expect(setObjectsVisible).toHaveBeenCalledWith(['24381_10', '24381_20'], true);
    expect(setObjectsSelected).toHaveBeenCalledWith(['24381_10', '24381_20'], true);
    expect(flyTo).toHaveBeenCalledWith({ aabb: [0, 0, 0, 10, 10, 10], fit: true, duration: 0.8 });
  });

  it('applies and restores firezone 3D overlay and exports CSV/JSON reports', async () => {
    const setObjectColor = vi.fn();
    const resetObjectColor = vi.fn();
    const setObjectsXRayed = vi.fn();
    const requestRender = vi.fn();

    viewerContextStub.viewerRef.value = {
      __dtxLayer: {
        getAllObjectIds: () => ['o:24381_500:0', 'o:24381_501:0', 'o:24381_10:0'],
        setObjectColor,
        resetObjectColor,
      },
      requestRender,
      scene: {
        getLoadedRefnos: () => ['24381_500', '24381_501', '24381_10'],
        ensureRefnos: vi.fn(),
        setObjectsVisible: vi.fn(),
        setObjectsSelected: vi.fn(),
        setObjectsXRayed,
        getAABB: vi.fn(() => null),
      },
      cameraFlight: { flyTo: vi.fn() },
    };

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    const fireBtn = host.querySelector<HTMLButtonElement>('[data-testid="rule-check-firezone-overlay-btn"]');
    expect(fireBtn).not.toBeNull();
    fireBtn!.click();
    await flushUi();

    expect(setObjectColor).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[data-testid="rule-check-overlay-legend"]')?.textContent).toContain('已着色 2 构件 / 2 图元');

    const clearBtn = host.querySelector<HTMLButtonElement>('[data-testid="rule-check-clear-overlay-btn"]');
    expect(clearBtn).not.toBeNull();
    clearBtn!.click();
    await flushUi();
    expect(resetObjectColor).toHaveBeenCalledTimes(2);

    const createSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-export-csv-btn"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-export-json-btn"]')!.click();
    expect(createSpy).toHaveBeenCalledTimes(2);
    expect(clickSpy).toHaveBeenCalledTimes(2);
    expect(revokeSpy).toHaveBeenCalledTimes(2);
    createSpy.mockRestore();
    revokeSpy.mockRestore();
    clickSpy.mockRestore();
  });

  it('filters results by severity/keyword, toggles rule grouping with collapse, and focuses group refnos', async () => {
    const setObjectsSelected = vi.fn();
    const flyTo = vi.fn();
    viewerContextStub.viewerRef.value = {
      scene: {
        ensureRefnos: vi.fn(),
        setObjectsVisible: vi.fn(),
        setObjectsSelected,
        getAABB: vi.fn(() => [1, 2, 3, 4, 5, 6]),
      },
      cameraFlight: { flyTo },
    };

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();
    expect(host.querySelectorAll('[data-testid="rule-check-violation-row"]').length).toBe(2);

    // 切到「火灾分区」结果快筛 → 仅剩 1 条，并展示 1/2 过滤计数
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-result-filter-firezone"]')!.click();
    await flushUi();
    expect(host.querySelectorAll('[data-testid="rule-check-violation-row"]').length).toBe(1);
    expect(host.querySelector('[data-testid="rule-check-result-filtered-count"]')?.textContent?.trim()).toBe('1/2');

    // 切到「按规则分组」→ 展开/折叠组，点击「定位本组」聚焦该组全部 refno
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-group-toggle-btn"]')!.click();
    await flushUi();
    expect(host.querySelectorAll('[data-testid="rule-check-violation-group"]').length).toBe(1);

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-focus-group-btn"]')!.click();
    await flushUi();
    expect(setObjectsSelected).toHaveBeenCalledWith(['24381_500', '24381_501'], true);
    expect(flyTo).toHaveBeenCalledWith({ aabb: [1, 2, 3, 4, 5, 6], fit: true, duration: 0.8 });

    // 折叠组头后子违规行隐藏
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-group-header"]')!.click();
    await flushUi();
    expect(host.querySelectorAll('[data-testid="rule-check-violation-row"]').length).toBe(0);
  });

  it('requests precise review and labels exact and estimated rows with an accuracy filter', async () => {
    runSpatialRuleCheckMock.mockResolvedValue({
      tree_state: 'ready',
      precise: true,
      rules_run: 1,
      elapsed_ms: 9,
      warnings: [],
      results: [
        {
          id: 'LAY-189',
          issue: 189,
          discipline: '布置',
          title: '净距规则',
          requirement: '>=500mm',
          unit: 'mm',
          source_items: 3,
          target_items: 3,
          violation_total: 2,
          truncated: false,
          precise: { refinable: true, aabb_findings: 5, candidates: 7, exact: 6, unavailable: 1, cleared: 3 },
          violations: [
            {
              source: { refno: '24381_10', noun: 'PIPE' },
              target: { refno: '24381_20', noun: 'WALL' },
              measured_mm: 240,
              threshold_mm: 500,
              margin_mm: -260,
              highlight_refnos: ['24381_10', '24381_20'],
              accuracy: 'exact-surface',
              exact_surface_mm: 290,
            },
            {
              source: { refno: '24381_11', noun: 'PIPE' },
              target: { refno: '24381_21', noun: 'WALL' },
              measured_mm: 0,
              threshold_mm: 500,
              margin_mm: -500,
              highlight_refnos: ['24381_11', '24381_21'],
              accuracy: 'aabb',
              copy_named: true,
            },
          ],
        },
      ],
    });

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    const preciseInput = host.querySelector<HTMLInputElement>('[data-testid="rule-check-precise-input"]');
    expect(preciseInput).not.toBeNull();
    preciseInput!.checked = true;
    preciseInput!.dispatchEvent(new Event('change'));
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    expect(runSpatialRuleCheckMock).toHaveBeenCalledWith(undefined, expect.anything(), { precise: true });
    expect(host.querySelector('[data-testid="rule-check-precise-summary"]')?.textContent).toContain('精算剔除');
    const badges = Array.from(host.querySelectorAll('[data-testid="rule-check-accuracy-badge"]')).map((el) =>
      el.textContent?.trim(),
    );
    expect(badges).toEqual(['精算', '估算']);
    expect(host.querySelectorAll('[data-testid="rule-check-copy-badge"]').length).toBe(1);
    expect(host.textContent).toContain('外表面 290.0 mm');

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-filter-toggle"]')!.click();
    await flushUi();
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-accuracy-filter-aabb"]')!.click();
    await flushUi();
    expect(host.querySelectorAll('[data-testid="rule-check-violation-row"]').length).toBe(1);
    expect(host.querySelector('[data-testid="rule-check-active-filter"]')?.textContent).toContain('口径：估算');
    expect(host.querySelector('[data-testid="rule-check-result-filtered-count"]')?.textContent?.trim()).toBe('1/3');
  });

  it('folds the run settings into a one-line summary after a run and reopens them on demand', async () => {
    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();
    expect(host.querySelector('[data-testid="rule-check-settings"]')).not.toBeNull();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    expect(host.querySelector('[data-testid="rule-check-settings"]')).toBeNull();
    const summary = host.querySelector<HTMLButtonElement>('[data-testid="rule-check-settings-summary"]');
    expect(summary?.textContent).toContain('全部引擎 · 全专业');
    expect(summary?.textContent).toContain('BRAN 未填');
    expect(host.querySelector('[data-testid="rule-check-run-meta"]')?.textContent).toMatch(/用时 \d+ ms/);

    summary!.click();
    await flushUi();
    expect(host.querySelector('[data-testid="rule-check-settings"]')).not.toBeNull();
  });

  it('shows per-engine progress, lists finished engines first, and retries a failed engine alone', async () => {
    const attrResponse = await runAttrRuleCheckMock();
    runAttrRuleCheckMock.mockClear();
    const attrs = deferred<unknown>();
    runAttrRuleCheckMock.mockReturnValueOnce(attrs.promise);
    runRoomRuleCheckMock.mockRejectedValueOnce(new Error('gen-model 请求失败 GET /api/v1/rule-check/rooms/run: Failed to fetch'));

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    const runStatus = (engine: string) =>
      host.querySelector(`[data-testid="rule-check-engine-run-${engine}"]`)?.getAttribute('data-status');
    expect(host.querySelector('[data-testid="rule-check-progress"]')).not.toBeNull();
    expect(runStatus('spatial')).toBe('done');
    expect(runStatus('rooms')).toBe('failed');
    expect(runStatus('attrs')).toBe('running');
    expect(host.querySelectorAll('[data-testid="rule-check-violation-row"]').length).toBe(1);

    attrs.resolve(attrResponse);
    await flushUi();

    expect(host.querySelector('[data-testid="rule-check-progress"]')).toBeNull();
    expect(host.querySelectorAll('[data-testid="rule-check-violation-row"]').length).toBe(2);
    const failure = () => host.querySelector('[data-testid="rule-check-engine-failure"]');
    expect(failure()?.textContent).toContain('房间语义 没有跑完');

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-engine-failure-retry-rooms"]')!.click();
    await flushUi();

    expect(runRoomRuleCheckMock).toHaveBeenCalledTimes(2);
    expect(runSpatialRuleCheckMock).toHaveBeenCalledTimes(1);
    expect(failure()).toBeNull();
  });

  it('asks for a second click before clearing the results', async () => {
    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    const clearBtn = () => host.querySelector<HTMLButtonElement>('[data-testid="rule-check-clear-results-btn"]');
    const rowCount = () => host.querySelectorAll('[data-testid="rule-check-violation-row"]').length;
    clearBtn()!.click();
    await flushUi();
    expect(clearBtn()?.textContent).toContain('再点一次');
    expect(rowCount()).toBe(2);

    clearBtn()!.click();
    await flushUi();
    expect(rowCount()).toBe(0);
    expect(host.querySelector('[data-testid="rule-check-empty-not-run"]')).not.toBeNull();
  });

  it('expands a row into details, isolates it in 3D, and narrows the list to its rule', async () => {
    const setObjectColor = vi.fn();
    const setObjectsXRayed = vi.fn();
    viewerContextStub.viewerRef.value = {
      __dtxLayer: {
        getAllObjectIds: () => ['o:24381_10:0', 'o:24381_20:0', 'o:24381_500:0'],
        setObjectColor,
        resetObjectColor: vi.fn(),
      },
      requestRender: vi.fn(),
      scene: {
        getLoadedRefnos: () => ['24381_10', '24381_20', '24381_500'],
        ensureRefnos: vi.fn(),
        setObjectsVisible: vi.fn(),
        setObjectsSelected: vi.fn(),
        setObjectsXRayed,
        getAABB: vi.fn(() => null),
      },
      cameraFlight: { flyTo: vi.fn() },
    };

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    host.querySelectorAll<HTMLElement>('[data-testid="rule-check-violation-row"]')[0]!.click();
    await flushUi();
    const details = host.querySelector('[data-testid="rule-check-violation-details"]');
    expect(details?.textContent).toContain('规范要求');
    expect(details?.textContent).toContain('24381_10, 24381_20');

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-detail-isolate"]')!.click();
    await flushUi();
    expect(setObjectColor).toHaveBeenCalledTimes(2);
    expect(setObjectsXRayed).toHaveBeenCalledWith(['24381_500'], true);
    expect(host.textContent).toContain('隔离显示中');

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-detail-only-rule"]')!.click();
    await flushUi();
    expect(host.querySelectorAll('[data-testid="rule-check-violation-row"]').length).toBe(1);
    expect(host.querySelector('[data-testid="rule-check-active-filter"]')?.textContent).toContain('规则：LAY-189');
    expect(host.querySelector('[data-testid="rule-check-result-filtered-count"]')?.textContent?.trim()).toBe('1/2');
  });

  it('walks the results with the keyboard: arrows move, Enter flies to the row, Esc folds the details', async () => {
    const flyTo = vi.fn();
    viewerContextStub.viewerRef.value = {
      scene: {
        ensureRefnos: vi.fn(),
        setObjectsVisible: vi.fn(),
        setObjectsSelected: vi.fn(),
        getAABB: vi.fn(() => [0, 0, 0, 1, 1, 1]),
      },
      cameraFlight: { flyTo },
    };
    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    const list = host.querySelector<HTMLElement>('[data-testid="rule-check-result-list"]')!;
    const press = async (key: string) => {
      list.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      await flushUi();
    };
    const rowKeys = Array.from(host.querySelectorAll('[data-testid="rule-check-violation-row"]'))
      .map((el) => el.getAttribute('data-violation-key'));
    const activeKey = () =>
      host.querySelector('[data-testid="rule-check-violation-row"][data-active="true"]')?.getAttribute('data-violation-key');

    await press('ArrowDown');
    expect(activeKey()).toBe(rowKeys[0]);
    await press('ArrowDown');
    expect(activeKey()).toBe(rowKeys[1]);
    expect(host.querySelector('[data-testid="rule-check-result-position"]')?.textContent?.trim()).toBe('第 2 / 2 项');

    await press('Enter');
    await flushUi();
    expect(flyTo).toHaveBeenCalledTimes(1);

    host.querySelectorAll<HTMLElement>('[data-testid="rule-check-violation-row"]')[1]!.click();
    await flushUi();
    expect(host.querySelector('[data-testid="rule-check-violation-details"]')).not.toBeNull();
    await press('Escape');
    expect(host.querySelector('[data-testid="rule-check-violation-details"]')).toBeNull();
  });

  it('renders long lists 50 rows at a time and says when the backend cut a rule short', async () => {
    const violations = Array.from({ length: 60 }, (_, i) => ({
      source: { refno: `24381_${1000 + i}`, noun: 'PIPE' },
      target: { refno: '24381_20', noun: 'WALL' },
      measured_mm: 100 + i,
      threshold_mm: 500,
      margin_mm: -400 + i,
      highlight_refnos: [`24381_${1000 + i}`, '24381_20'],
    }));
    runSpatialRuleCheckMock.mockResolvedValue({
      tree_state: 'ready',
      rules_run: 1,
      elapsed_ms: 9,
      warnings: [],
      results: [
        {
          id: 'LAY-189',
          issue: 189,
          discipline: '布置',
          title: '净距规则',
          requirement: '>=500mm',
          unit: 'mm',
          source_items: 900,
          target_items: 9,
          violation_total: 532,
          truncated: true,
          violations,
        },
      ],
    });
    runAttrRuleCheckMock.mockResolvedValue({ tree_state: 'ready', rules_run: 0, elapsed_ms: 1, warnings: [], results: [] });

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    const rowCount = () => host.querySelectorAll('[data-testid="rule-check-violation-row"]').length;
    expect(rowCount()).toBe(50);
    expect(host.querySelector('[data-testid="rule-check-show-more"]')?.textContent).toContain('再显示 10 条');
    expect(host.querySelector('[data-testid="rule-check-truncated-notice"]')?.textContent).toContain('LAY-189 共 532 项，后端只返回前 60 项');

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-show-more"]')!.click();
    await flushUi();
    expect(rowCount()).toBe(60);
    expect(host.querySelector('[data-testid="rule-check-show-more"]')).toBeNull();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-group-toggle-btn"]')!.click();
    await flushUi();
    expect(host.querySelector('[data-testid="rule-check-group-truncated"]')?.textContent).toContain('只列前 60 / 532');
    expect(rowCount()).toBe(50);
    expect(host.querySelector('[data-testid="rule-check-group-show-more"]')).not.toBeNull();
  });

  it('groups the catalog by discipline, selects a whole discipline, and shows each rule result after a run', async () => {
    const spatialBase = await runSpatialRuleCheckMock();
    runSpatialRuleCheckMock.mockClear();
    runSpatialRuleCheckMock.mockResolvedValue({
      ...spatialBase,
      results: [
        ...spatialBase.results,
        {
          id: 'LAY-190',
          issue: 190,
          discipline: '布置',
          title: '上方净空',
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
    fetchAllRuleCatalogsMock.mockResolvedValue({
      rules: [
        { engine: 'spatial', id: 'LAY-189', issue: 189, discipline: '布置', title: '净距规则', requirement: '>=500mm' },
        { engine: 'spatial', id: 'LAY-190', issue: 190, discipline: '布置', title: '上方净空', requirement: '>=300mm' },
        { engine: 'attrs', id: 'ELEC-282', issue: 282, discipline: '电气', title: '火灾分区', requirement: '红黄高亮' },
      ],
      warnings: [],
    });

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    const sections = Array.from(host.querySelectorAll('[data-testid="rule-check-catalog-section"]'));
    expect(sections.map((s) => s.textContent?.includes('布置') && s.textContent.includes('2 条'))).toEqual([true, false]);
    expect(sections[1]!.textContent).toContain('电气');

    const runBtn = () => host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!;
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-catalog-section-select"]')!.click();
    await flushUi();
    expect(runBtn().textContent).toContain('运行已选 (2)');
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-catalog-section-select"]')!.click();
    await flushUi();
    expect(runBtn().textContent).toContain('执行校验');

    runBtn().click();
    await flushUi();
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-catalog-tab"]')!.click();
    await flushUi();

    const outcomes = Array.from(host.querySelectorAll('[data-testid="rule-check-catalog-result"]'))
      .map((el) => el.getAttribute('data-outcome'));
    expect(outcomes).toEqual(['hit', 'pass', 'hit']);
    expect(host.querySelector('[data-testid="rule-check-catalog-section"]')?.textContent).toContain('1 条有检出');

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-catalog-only-hit"]')!.click();
    await flushUi();
    expect(host.querySelectorAll('[data-testid="rule-check-catalog-row"]').length).toBe(2);
  });

  it('explains failures in plain words, folds run notices, and retries a catalog that could not load', async () => {
    const catalog = await fetchAllRuleCatalogsMock();
    const offline = (name: string) => `${name}规则目录加载失败：gen-model 请求失败 GET http://localhost:8022/api/v1/rule-check/rules: Failed to fetch`;
    fetchAllRuleCatalogsMock.mockReset()
      .mockResolvedValueOnce({ rules: [], warnings: [offline('空间'), offline('BRAN 拓扑'), offline('房间语义'), offline('属性')] })
      .mockResolvedValue(catalog);
    const spatialBase = await runSpatialRuleCheckMock();
    runSpatialRuleCheckMock.mockClear();
    runSpatialRuleCheckMock.mockResolvedValue({ ...spatialBase, warnings: ['空间树缓存过期，已重新载入', '3 个构件缺少网格'] });
    runRoomRuleCheckMock.mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable: {"error":"rooms offline"}'));

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    expect(host.querySelector('[data-testid="rule-check-catalog-error"]')?.textContent).toContain('连不上 gen-model（后端没有响应）');
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-catalog-retry"]')!.click();
    await flushUi();
    expect(fetchAllRuleCatalogsMock).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[data-testid="rule-check-catalog-error"]')).toBeNull();
    expect(host.querySelector('[data-testid="rule-check-total-count"]')?.textContent?.trim()).toBe('2 条');

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-results-tab"]')!.click();
    await flushUi();
    expect(host.querySelector('[data-testid="rule-check-empty-not-run"]')?.textContent).toContain('没勾选规则时运行当前筛选的全部 2 条');

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    const failure = host.querySelector('[data-testid="rule-check-engine-failure"]');
    expect(failure?.textContent).toContain('房间语义 没有跑完');
    expect(failure?.textContent).toContain('gen-model 服务出错（HTTP 503）');
    expect(failure?.textContent).toContain('其余 2 个引擎的结果照常显示');
    expect(host.querySelector('[data-testid="rule-check-run-error"]')).toBeNull();

    expect(host.querySelector('[data-testid="rule-check-warnings-toggle"]')?.textContent).toContain('3 条提示');
    expect(host.querySelector('[data-testid="rule-check-warnings-list"]')).toBeNull();
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-warnings-toggle"]')!.click();
    await flushUi();
    expect(host.querySelectorAll('[data-testid="rule-check-warnings-list"] li').length).toBe(3);
  });

  it('says when every rule passed and links to the passed rules', async () => {
    runSpatialRuleCheckMock.mockResolvedValue({
      tree_state: 'ready',
      rules_run: 1,
      elapsed_ms: 9,
      warnings: [],
      results: [
        {
          id: 'LAY-189',
          issue: 189,
          discipline: '布置',
          title: '净距规则',
          requirement: '>=500mm',
          unit: 'mm',
          source_items: 2,
          target_items: 2,
          violation_total: 0,
          truncated: false,
          violations: [],
        },
      ],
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
          requirement: '红黄高亮',
          checked_items: 1,
          violation_total: 0,
          truncated: false,
          violations: [],
        },
      ],
    });

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    const passed = host.querySelector('[data-testid="rule-check-all-passed"]');
    expect(passed?.textContent).toContain('2 条规则全部通过');
    passed!.querySelector<HTMLButtonElement>('button')!.click();
    await flushUi();
    expect(host.textContent).toContain('通过规则（0 违规）');
  });

  it('shows exact kept and dedupMerged counts on partial precise runs and warns visibly when precise falls back', async () => {
    runSpatialRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      precise: true,
      precise_status: 'partial',
      rules_run: 1,
      elapsed_ms: 20,
      warnings: ['候选超上限，部分精算'],
      results: [
        {
          id: 'LAY-189',
          issue: 189,
          discipline: '布置',
          title: '净距规则',
          requirement: '>=500mm',
          unit: 'mm',
          source_items: 100,
          target_items: 100,
          violation_total: 12,
          truncated: false,
          precise: {
            refinable: true,
            aabb_findings: 30,
            candidates: 40,
            exact: 35,
            unavailable: 0,
            capped: 5,
            cleared: 14,
            dedup_merged: 4,
            kept: 12,
          },
          violations: [],
        },
      ],
    });

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    const preciseInput = host.querySelector<HTMLInputElement>('[data-testid="rule-check-precise-input"]')!;
    preciseInput.checked = true;
    preciseInput.dispatchEvent(new Event('change'));
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    const summary = host.querySelector('[data-testid="rule-check-precise-summary"]')?.textContent ?? '';
    expect(summary).toContain('精确复核（部分精算）');
    expect(summary).toContain('估算 30');
    expect(summary).toContain('精算剔除 14');
    expect(summary).toContain('合并 4');
    expect(summary).toContain('保留 12');
    expect(summary).toContain('超限未算 5 对');
    expect(host.querySelector('[data-testid="rule-check-settings-summary"]')?.textContent).toContain('精确复核（部分精算）');

    // 再测后端整批退回（precise: false）时概览不静默隐藏，而是显式提示未生效
    runSpatialRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      precise: false,
      precise_status: 'failed',
      rules_run: 1,
      elapsed_ms: 8,
      warnings: ['精确复核任务异常结束'],
      results: [],
    });
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-settings-summary"]')!.click();
    await flushUi();
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    expect(host.querySelector('[data-testid="rule-check-precise-summary"]')?.textContent).toContain('精确复核未生效');
    expect(host.querySelector('[data-testid="rule-check-settings-summary"]')?.textContent).toContain('精确复核（未生效）');
  });

  it('passes SITE/ZONE scope from panel input and displays room zero-check diagnostics and missing-DB BRAN counts', async () => {
    runBranRuleCheckAllMock.mockResolvedValueOnce({
      brans_total: 12,
      brans_checked: 10,
      brans_skipped: 1,
      brans_missing_db: 1,
      brans_failed: 0,
      scope_applied: ['24381/777'],
      rules_run: 1,
      elapsed_ms: 25,
      warnings: [],
      results: [],
    });
    runRoomRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      room_count: 211,
      diagnostics: {
        rooms_total: 211,
        rooms_with_bounds: 211,
        rooms_with_items: 140,
        equipments_in_rooms: 88,
        multi_room_equipments: 3,
        cabinets_matched: 0,
        batteries_matched: 0,
        transformers_matched: 0,
        electrical_rooms_matched: 0,
        top_equipment_suffixes: [{ suffix: 'SWG', count: 12 }],
      },
      rules_run: 1,
      elapsed_ms: 4,
      warnings: [],
      results: [
        {
          id: 'ELEC-250',
          issue: 250,
          discipline: '电气',
          title: '配电室通道',
          requirement: '>=1500mm',
          unit: 'mm',
          rooms_checked: 0,
          violation_total: 0,
          truncated: false,
          violations: [],
        },
      ],
    });

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-bran-scope-all"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-site-zone-scope-add-btn"]')!.click();
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    expect(runSpatialRuleCheckMock).toHaveBeenCalledWith(undefined, expect.anything(), {
      precise: false,
      scope: ['24381_777'],
    });
    expect(runBranRuleCheckAllMock).toHaveBeenCalledWith(undefined, expect.anything(), {
      scope: ['24381_777'],
    });
    const branSummary = host.querySelector('[data-testid="rule-check-bran-all-summary"]')?.textContent ?? '';
    expect(branSummary).toContain('范围内 BRAN');
    expect(branSummary).toContain('不适用 1 根');
    expect(branSummary).toContain('缺依赖库 1 根');
    const roomDiag = host.querySelector('[data-testid="rule-check-room-diagnostics"]')?.textContent ?? '';
    expect(roomDiag).toContain('房间语义 0 间命中');
    expect(roomDiag).toContain('常见设备后缀 SWG(12)');
  });

  it('folds secondary exact-duplicate spatial rule results by default and shows relation badges (#419)', async () => {
    runSpatialRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      rules_run: 2,
      elapsed_ms: 10,
      warnings: [],
      results: [
        {
          id: 'layout-022',
          issue: 192,
          discipline: '布置',
          title: '双金属温度计管座空间',
          requirement: '>=L1+167mm',
          unit: 'mm',
          source_items: 5,
          target_items: 50,
          violation_total: 1,
          truncated: false,
          violations: [
            {
              source: { refno: '24381_100', noun: 'OLET' },
              target: { refno: '24381_200', noun: 'WALL' },
              measured_mm: 80,
              threshold_mm: 267,
              margin_mm: -187,
              highlight_refnos: ['24381_100', '24381_200'],
            },
          ],
        },
        {
          id: 'layout-023',
          issue: 193,
          discipline: '布置',
          title: '压力式温度计管座空间',
          requirement: '>=L1+167mm',
          unit: 'mm',
          source_items: 5,
          target_items: 50,
          violation_total: 1,
          truncated: false,
          violations: [
            {
              source: { refno: '24381_100', noun: 'OLET' },
              target: { refno: '24381_200', noun: 'WALL' },
              measured_mm: 80,
              threshold_mm: 267,
              margin_mm: -187,
              highlight_refnos: ['24381_100', '24381_200'],
            },
          ],
        },
      ],
    });
    runRoomRuleCheckMock.mockResolvedValueOnce({ room_count: 0, rules_run: 0, elapsed_ms: 1, warnings: [], results: [] });
    runAttrRuleCheckMock.mockResolvedValueOnce({ tree_state: 'ready', rules_run: 0, elapsed_ms: 1, warnings: [], results: [] });

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    // 默认折叠次要完全等价规则 layout-023，只显示 1 条有效违规；切分组视图可见「已合并 layout-023」
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-group-toggle-btn"]')!.click();
    await flushUi();
    expect(host.querySelectorAll('[data-testid="rule-check-violation-group"]').length).toBe(1);
    expect(host.querySelector('[data-testid="rule-check-group-relation"]')?.textContent).toContain('已合并 layout-023');

    // 在筛选面板取消勾选「折叠完全等价规则」后，两条规则各自独立展示
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-filter-toggle"]')!.click();
    await flushUi();
    const foldBox = host.querySelector<HTMLInputElement>('[data-testid="rule-check-fold-exact"]')!;
    expect(foldBox.checked).toBe(true);
    foldBox.click();
    await flushUi();
    expect(host.querySelectorAll('[data-testid="rule-check-violation-group"]').length).toBe(2);
  });

  it('resets catalogOnlyHit when clearing results so catalog rules reappear', async () => {
    runSpatialRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      rules_run: 1,
      elapsed_ms: 5,
      warnings: [],
      results: [],
    });
    runRoomRuleCheckMock.mockResolvedValueOnce({ room_count: 0, rules_run: 0, elapsed_ms: 1, warnings: [], results: [] });
    runAttrRuleCheckMock.mockResolvedValueOnce({ tree_state: 'ready', rules_run: 0, elapsed_ms: 1, warnings: [], results: [] });

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    expect(host.querySelectorAll('[data-testid="rule-check-catalog-section"]').length).toBeGreaterThan(0);

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-catalog-tab"]')!.click();
    await flushUi();

    const onlyHitBtn = host.querySelector<HTMLButtonElement>('[data-testid="rule-check-catalog-only-hit"]')!;
    onlyHitBtn.click();
    await flushUi();
    expect(onlyHitBtn.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelectorAll('[data-testid="rule-check-catalog-section"]').length).toBe(0);

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-results-tab"]')!.click();
    await flushUi();

    const clearBtn = host.querySelector<HTMLButtonElement>('[data-testid="rule-check-clear-results-btn"]')!;
    clearBtn.click();
    await flushUi();
    clearBtn.click();
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-catalog-tab"]')!.click();
    await flushUi();

    expect(host.querySelector('[data-testid="rule-check-catalog-only-hit"]')).toBeNull();
    expect(host.querySelectorAll('[data-testid="rule-check-catalog-section"]').length).toBeGreaterThan(0);
  });

  it('isolate does not select objects, preserves xrayOthers preference, disables while applying, and clears overlay on unmount', async () => {
    const loadGate = deferred<{ ok: string[]; fail: string[] }>();
    spatialQueryStub.ensureRefnosLoaded.mockImplementation(() => loadGate.promise);

    const setObjectColor = vi.fn();
    const resetObjectColor = vi.fn();
    const setObjectsSelected = vi.fn();
    const setObjectsXRayed = vi.fn();
    viewerContextStub.viewerRef.value = {
      __dtxLayer: {
        getAllObjectIds: () => ['o:24381_10:0', 'o:24381_20:0', 'o:24381_500:0'],
        setObjectColor,
        resetObjectColor,
      },
      requestRender: vi.fn(),
      scene: {
        getLoadedRefnos: () => ['24381_10', '24381_20', '24381_500'],
        ensureRefnos: vi.fn(),
        setObjectsVisible: vi.fn(),
        setObjectsSelected,
        setObjectsXRayed,
        getAABB: vi.fn(() => null),
      },
      cameraFlight: { flyTo: vi.fn() },
    };

    const overlay = useRuleCheckOverlay();
    overlay.overlayState.xrayOthers = false;

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    host.querySelectorAll<HTMLElement>('[data-testid="rule-check-violation-row"]')[0]!.click();
    await flushUi();

    const isolateBtn = host.querySelector<HTMLButtonElement>('[data-testid="rule-check-detail-isolate"]')!;
    const xrayBox = host.querySelector<HTMLInputElement>('[data-testid="rule-check-overlay-xray"]')!;
    const clearOverlayBtn = host.querySelector<HTMLButtonElement>('[data-testid="rule-check-clear-overlay-btn"]')!;
    isolateBtn.click();
    await flushUi();

    expect(isolateBtn.disabled).toBe(true);
    expect(xrayBox.disabled).toBe(true);
    expect(clearOverlayBtn.disabled).toBe(false);
    // Re-entrant click while applying must be ignored
    isolateBtn.click();
    await flushUi();
    expect(spatialQueryStub.ensureRefnosLoaded).toHaveBeenCalledTimes(1);

    loadGate.resolve({ ok: ['24381_10', '24381_20'], fail: [] });
    await flushUi();

    expect(isolateBtn.disabled).toBe(false);
    expect(xrayBox.disabled).toBe(false);
    expect(setObjectsSelected).not.toHaveBeenCalled();
    expect(selectionStub.setSelectedRefno).not.toHaveBeenCalled();
    expect(overlay.overlayState.xrayOthers).toBe(false);
    expect(setObjectsXRayed).toHaveBeenCalledWith(['24381_500'], true);

    // Collapsing/unmounting the panel preserves the active 3D overlay
    app.unmount();
    app = null;
    await flushUi();
    expect(overlay.overlayState.activeMode).toBe('isolate');
    expect(resetObjectColor).not.toHaveBeenCalled();
    expect(setObjectsXRayed).not.toHaveBeenCalledWith(['24381_500'], false);
  });

  it('cancelling an in-flight isolate via off button does not select or fly the camera', async () => {
    const loadGate = deferred<{ ok: string[]; fail: string[] }>();
    spatialQueryStub.ensureRefnosLoaded.mockImplementation(() => loadGate.promise);

    const flyTo = vi.fn();
    const setObjectColor = vi.fn();
    viewerContextStub.viewerRef.value = {
      __dtxLayer: {
        getAllObjectIds: () => ['o:24381_10:0', 'o:24381_20:0'],
        setObjectColor,
        resetObjectColor: vi.fn(),
      },
      requestRender: vi.fn(),
      scene: {
        getLoadedRefnos: () => ['24381_10', '24381_20'],
        ensureRefnos: vi.fn(),
        setObjectsVisible: vi.fn(),
        setObjectsSelected: vi.fn(),
        setObjectsXRayed: vi.fn(),
        getAABB: vi.fn(() => [1, 2, 3, 4, 5, 6]),
      },
      cameraFlight: { flyTo },
    };

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();
    host.querySelectorAll<HTMLElement>('[data-testid="rule-check-violation-row"]')[0]!.click();
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-detail-isolate"]')!.click();
    await flushUi();

    const clearBtn = host.querySelector<HTMLButtonElement>('[data-testid="rule-check-clear-overlay-btn"]')!;
    expect(clearBtn.disabled).toBe(false);
    clearBtn.click();
    await flushUi();

    loadGate.resolve({ ok: ['24381_10', '24381_20'], fail: [] });
    await flushUi();

    expect(setObjectColor).not.toHaveBeenCalled();
    expect(selectionStub.setSelectedRefno).not.toHaveBeenCalled();
    expect(flyTo).not.toHaveBeenCalled();
  });

  it('aborts stale async applyOverlay when clearOverlay or a newer applyOverlay runs mid-flight', async () => {
    const firstGate = deferred<{ ok: string[]; fail: string[] }>();
    const secondGate = deferred<{ ok: string[]; fail: string[] }>();
    spatialQueryStub.ensureRefnosLoaded
      .mockImplementationOnce(() => firstGate.promise)
      .mockImplementationOnce(() => secondGate.promise);

    const setObjectColor = vi.fn();
    viewerContextStub.viewerRef.value = {
      __dtxLayer: {
        getAllObjectIds: () => ['o:24381_10:0', 'o:24381_20:0'],
        setObjectColor,
        resetObjectColor: vi.fn(),
      },
      requestRender: vi.fn(),
      scene: {
        getLoadedRefnos: () => ['24381_10', '24381_20'],
        ensureRefnos: vi.fn(),
        setObjectsVisible: vi.fn(),
        setObjectsSelected: vi.fn(),
        setObjectsXRayed: vi.fn(),
        getAABB: vi.fn(() => null),
      },
    };

    const overlay = useRuleCheckOverlay();
    const v1 = {
      key: 'v1',
      engine: 'spatial' as const,
      ruleId: 'LAY-189',
      issue: 189,
      discipline: '布置',
      ruleTitle: '净距规则',
      title: '净距规则',
      requirement: '>=500mm',
      severity: 'violation' as const,
      accuracy: 'aabb' as const,
      sourceRefno: '24381_10',
      sourceNoun: 'PIPE',
      sourceLabel: 'PIPE 24381_10',
      targetRefno: '24381_20',
      targetNoun: 'WALL',
      targetLabel: 'WALL 24381_20',
      highlightRefnos: ['24381_10'],
      detail: '240mm',
      raw: {},
    };

    const pendingFirst = overlay.applyOverlay([v1], { mode: 'all', xrayOthers: false });
    await flushUi();
    overlay.clearOverlay();
    expect(overlay.overlayState.applying).toBe(false);

    firstGate.resolve({ ok: ['24381_10'], fail: [] });
    const res1 = await pendingFirst;
    expect(res1).toEqual({ paintedRefnos: 0, paintedObjects: 0, cancelled: true });
    expect(setObjectColor).not.toHaveBeenCalled();

    // Newer apply supersedes older apply before older load completes
    const staleGate = deferred<{ ok: string[]; fail: string[] }>();
    spatialQueryStub.ensureRefnosLoaded.mockReset()
      .mockImplementationOnce(() => staleGate.promise)
      .mockImplementationOnce(() => secondGate.promise);

    const pStale = overlay.applyOverlay([v1], { mode: 'all', xrayOthers: false });
    await flushUi();
    const pNew = overlay.applyOverlay([{ ...v1, highlightRefnos: ['24381_20'] }], { mode: 'all', xrayOthers: false });
    secondGate.resolve({ ok: ['24381_20'], fail: [] });
    await pNew;
    expect(setObjectColor).toHaveBeenCalledTimes(1);

    staleGate.resolve({ ok: ['24381_10'], fail: [] });
    const resStale = await pStale;
    expect(resStale).toEqual({ paintedRefnos: 0, paintedObjects: 0, cancelled: true });
    expect(setObjectColor).toHaveBeenCalledTimes(1);
  });

  it('re-applies active all/firezone overlay when toggling xrayOthers checkbox', async () => {
    const setObjectColor = vi.fn();
    const setObjectsXRayed = vi.fn();
    viewerContextStub.viewerRef.value = {
      __dtxLayer: {
        getAllObjectIds: () => ['o:24381_10:0', 'o:24381_20:0', 'o:24381_30:0', 'o:24381_500:0'],
        setObjectColor,
        resetObjectColor: vi.fn(),
      },
      requestRender: vi.fn(),
      scene: {
        getLoadedRefnos: () => ['24381_10', '24381_20', '24381_30', '24381_500'],
        ensureRefnos: vi.fn(),
        setObjectsVisible: vi.fn(),
        setObjectsSelected: vi.fn(),
        setObjectsXRayed,
        getAABB: vi.fn(() => null),
      },
    };

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-firezone-overlay-btn"]')!.click();
    await flushUi();
    expect(setObjectsXRayed).toHaveBeenCalledWith(['24381_10', '24381_20', '24381_30'], true);

    // Filtering results must NOT make xray toggle re-plan or drop firezone overlay
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-result-filter-semi_auto"]')!.click();
    await flushUi();

    setObjectsXRayed.mockClear();
    setObjectColor.mockClear();
    const overlay = useRuleCheckOverlay();
    const xrayBox = host.querySelector<HTMLInputElement>('[data-testid="rule-check-overlay-xray"]')!;
    expect(xrayBox).not.toBeNull();
    expect(xrayBox.checked).toBe(true);
    xrayBox.click();
    await flushUi();
    expect(xrayBox.checked).toBe(false);
    expect(overlay.overlayState.activeMode).toBe('firezone');
    expect(setObjectColor).not.toHaveBeenCalled();
    expect(setObjectsXRayed).toHaveBeenCalledWith(['24381_10', '24381_20', '24381_30'], false);
    expect(setObjectsXRayed).not.toHaveBeenCalledWith(['24381_10', '24381_20', '24381_30'], true);

    // Restore filter and test 'all' overlay X-ray toggle
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-result-filter-semi_auto"]')!.click();
    await flushUi();
    setObjectsXRayed.mockClear();
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-all-overlay-btn"]')!.click();
    await flushUi();
    xrayBox.click();
    await flushUi();
    expect(xrayBox.checked).toBe(true);
    expect(setObjectsXRayed).toHaveBeenCalledWith(['24381_30'], true);
  });

  it('keeps tab badge, summary counts, and JSON export synchronized when folding exact duplicates', async () => {
    runSpatialRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      precise: true,
      rules_run: 2,
      elapsed_ms: 10,
      warnings: [],
      results: [
        {
          id: 'layout-022',
          issue: 192,
          discipline: '布置',
          title: '双金属温度计管座空间',
          requirement: '>=L1+167mm',
          unit: 'mm',
          source_items: 5,
          target_items: 50,
          violation_total: 2,
          truncated: true,
          precise: { refinable: true, aabb_findings: 2, cleared: 1, dedup_merged: 0, kept: 1, candidates: 2, exact: 2, unavailable: 0, capped: 0 },
          violations: [
            {
              source: { refno: '24381_100', noun: 'OLET' },
              target: { refno: '24381_200', noun: 'WALL' },
              measured_mm: 80,
              threshold_mm: 267,
              margin_mm: -187,
              highlight_refnos: ['24381_100', '24381_200'],
            },
          ],
        },
        {
          id: 'layout-023',
          issue: 193,
          discipline: '布置',
          title: '压力式温度计管座空间',
          requirement: '>=L1+167mm',
          unit: 'mm',
          source_items: 5,
          target_items: 50,
          violation_total: 2,
          truncated: true,
          precise: { refinable: true, aabb_findings: 2, cleared: 1, dedup_merged: 0, kept: 1, candidates: 2, exact: 2, unavailable: 0, capped: 0 },
          violations: [
            {
              source: { refno: '24381_100', noun: 'OLET' },
              target: { refno: '24381_200', noun: 'WALL' },
              measured_mm: 80,
              threshold_mm: 267,
              margin_mm: -187,
              highlight_refnos: ['24381_100', '24381_200'],
            },
          ],
        },
      ],
    });
    runRoomRuleCheckMock.mockResolvedValueOnce({ room_count: 0, rules_run: 0, elapsed_ms: 1, warnings: [], results: [] });
    runAttrRuleCheckMock.mockResolvedValueOnce({ tree_state: 'ready', rules_run: 0, elapsed_ms: 1, warnings: [], results: [] });

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    expect(host.querySelector('[data-testid="rule-check-results-tab"]')?.textContent).toContain('2');
    expect(host.querySelector('[data-testid="rule-check-result-filter-violation"]')?.textContent).toContain('1');
    expect(host.querySelector('[data-testid="rule-check-truncated-notice"]')?.textContent).toContain('layout-022 共 2 项');
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-result-filter-violation"]')!.click();
    await flushUi();
    expect(host.querySelector('[data-testid="rule-check-result-filtered-count"]')?.textContent?.trim()).toBe('1/1');

    const blobs: Blob[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj) => {
      blobs.push(obj as Blob);
      return 'blob:mock';
    });
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-export-json-btn"]')!.click();
    const foldedJson = JSON.parse(await blobs[0]!.text());
    expect(foldedJson.summary.rulesRun).toBe(1);
    expect(foldedJson.summary.totalReported).toBe(2);
    expect(foldedJson.summary.violations).toBe(1);
    expect(foldedJson.summary.precise.aabbFindings).toBe(2);
    expect(foldedJson.summary.precise.kept).toBe(1);
    expect(foldedJson.results).toHaveLength(1);
    expect(foldedJson.violations).toHaveLength(1);

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-filter-toggle"]')!.click();
    await flushUi();
    host.querySelector<HTMLInputElement>('[data-testid="rule-check-fold-exact"]')!.click();
    await flushUi();

    expect(host.querySelector('[data-testid="rule-check-results-tab"]')?.textContent).toContain('4');
    expect(host.querySelector('[data-testid="rule-check-result-filter-violation"]')?.textContent).toContain('2');
    expect(host.querySelector('[data-testid="rule-check-truncated-notice"]')?.textContent).toContain('2 条规则结果过多');
    expect(host.querySelector('[data-testid="rule-check-result-filtered-count"]')?.textContent?.trim()).toBe('2/2');

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-export-json-btn"]')!.click();
    const unfoldedJson = JSON.parse(await blobs[1]!.text());
    expect(unfoldedJson.summary.rulesRun).toBe(2);
    expect(unfoldedJson.summary.totalReported).toBe(4);
    expect(unfoldedJson.summary.violations).toBe(2);
    expect(unfoldedJson.summary.precise.aabbFindings).toBe(4);
    expect(unfoldedJson.summary.precise.kept).toBe(2);
    expect(unfoldedJson.results).toHaveLength(2);
    expect(unfoldedJson.violations).toHaveLength(2);

    createSpy.mockRestore();
    revokeSpy.mockRestore();
    clickSpy.mockRestore();
  });

  it('distinguishes unchecked (0 checked items) from passed, surfaces non-ready treeState without expanding warnings, and shows spatial scopeApplied (P1-1)', async () => {
    runSpatialRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'building',
      scope_applied: ['24381/46775'],
      rules_run: 1,
      elapsed_ms: 8,
      warnings: [],
      results: [
        {
          id: 'LAY-189',
          issue: 189,
          discipline: '布置',
          title: '净距规则',
          requirement: '>=500mm',
          unit: 'mm',
          source_items: 0,
          target_items: 0,
          violation_total: 0,
          truncated: false,
          violations: [],
        },
      ],
    });
    runAttrRuleCheckMock.mockResolvedValueOnce({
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
          requirement: '红黄高亮',
          checked_items: 1,
          violation_total: 0,
          truncated: false,
          violations: [],
        },
      ],
    });

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    expect(host.querySelector('[data-testid="rule-check-all-passed"]')).toBeNull();
    const uncheckedSummary = host.querySelector('[data-testid="rule-check-unchecked-summary"]')?.textContent ?? '';
    expect(uncheckedSummary).toContain('1 条未检查到构件');
    expect(uncheckedSummary).toContain('1 条通过');

    const treeWarning = host.querySelector('[data-testid="rule-check-tree-state-warning"]')?.textContent ?? '';
    expect(treeWarning).toContain('building');
    expect(host.querySelector('[data-testid="rule-check-overview"]')?.textContent).toContain('24381/46775');

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-catalog-tab"]')!.click();
    await flushUi();
    const outcomes = Array.from(host.querySelectorAll('[data-testid="rule-check-catalog-result"]'))
      .map((el) => ({ kind: el.getAttribute('data-outcome'), text: el.textContent?.trim() }));
    expect(outcomes).toEqual([
      { kind: 'unchecked', text: '未检查' },
      { kind: 'pass', text: '通过' },
    ]);

    // ReadyEmpty must NOT trigger non-ready tree warning, and unchecked rules must not list under passed rules
    runSpatialRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ReadyEmpty',
      rules_run: 1,
      elapsed_ms: 2,
      warnings: [],
      results: [
        {
          id: 'LAY-189',
          issue: 189,
          discipline: '布置',
          title: '净距规则',
          requirement: '>=500mm',
          unit: 'mm',
          source_items: 0,
          target_items: 0,
          violation_total: 0,
          truncated: false,
          violations: [],
        },
      ],
    });
    runAttrRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'Ready',
      rules_run: 1,
      elapsed_ms: 2,
      warnings: [],
      results: [
        {
          id: 'ELEC-282',
          issue: 282,
          discipline: '电气',
          title: '火灾分区',
          requirement: '红黄高亮',
          checked_items: 1,
          violation_total: 0,
          truncated: false,
          violations: [],
        },
      ],
    });
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();
    expect(host.querySelector('[data-testid="rule-check-tree-state-warning"]')).toBeNull();
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-view-non-violation-rules"]')!.click();
    await flushUi();
    const nonViolationBlock = host.querySelector('[data-testid="rule-check-non-violation-rules"]')?.textContent ?? '';
    expect(nonViolationBlock).toContain('通过规则（0 违规）ELEC-282');
    expect(nonViolationBlock).toContain('未检查规则（0 命中对象，不计入通过）LAY-189');
  });

  it('keeps top select-all scoped to visible catalog rows, reflects runnable count + excluded hint, shows keyword in summary, and reports run count in overview (P1-2)', async () => {
    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    const overviewText = host.querySelector('[data-testid="rule-check-overview"]')?.textContent ?? '';
    expect(overviewText).toContain('共运行 2 条');

    // Mock only 1 hit so catalogOnlyHit filters catalog down to LAY-189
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
          requirement: '红黄高亮',
          checked_items: 1,
          violation_total: 0,
          truncated: false,
          violations: [],
        },
      ],
    });
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-catalog-tab"]')!.click();
    await flushUi();
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-catalog-only-hit"]')!.click();
    await flushUi();
    expect(host.querySelectorAll('[data-testid="rule-check-catalog-row"]')).toHaveLength(1);

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-catalog-select-all"]')!.click();
    await flushUi();
    expect(host.querySelector('[data-testid="rule-check-run-btn"]')?.textContent).toContain('运行已选 (1)');

    // Open settings, select ELEC-282 too, switch activeEngine=spatial, and set search keyword
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-catalog-only-hit"]')!.click();
    await flushUi();
    host.querySelectorAll<HTMLElement>('[data-testid="rule-check-catalog-row"]')[1]!.click();
    await flushUi();
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-settings-summary"]')!.click();
    await flushUi();

    const settingsButtons = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-testid="rule-check-settings"] button'));
    settingsButtons.find((b) => b.textContent?.includes('空间净距'))!.click();
    await flushUi();

    expect(host.querySelector('[data-testid="rule-check-run-btn"]')?.textContent).toContain('运行已选 (1)');
    expect(host.querySelector('[data-testid="rule-check-selection-hint"]')?.textContent).toContain('1 条不在当前引擎范围');

    const kwInput = host.querySelector<HTMLInputElement>('[data-testid="rule-check-catalog-search"]')!;
    kwInput.value = '净距';
    kwInput.dispatchEvent(new Event('input'));
    await flushUi();
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-settings-toggle"]')!.click();
    await flushUi();
    expect(host.querySelector('[data-testid="rule-check-settings-summary"]')?.textContent).toContain('关键词「净距」');
  });

  it('validates BRAN refno before clearing prior results and focuses the BRAN input on failure (P1-3)', async () => {
    fetchAllRuleCatalogsMock.mockResolvedValueOnce({
      rules: [
        { engine: 'spatial', id: 'LAY-189', issue: 189, discipline: '布置', title: '净距规则', requirement: '>=500mm' },
        { engine: 'bran', id: 'INST-222', issue: 222, discipline: '仪控', title: '直管段', requirement: '>=5D' },
      ],
      warnings: [],
    });

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();
    expect(host.querySelectorAll('[data-testid="rule-check-violation-row"]')).toHaveLength(2);

    // Switch to BRAN without refno and trigger run -> must keep prior row, keep settings open, and focus BRAN input
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-settings-summary"]')!.click();
    await flushUi();
    const settingsButtons = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-testid="rule-check-settings"] button'));
    settingsButtons.find((b) => b.textContent?.includes('BRAN 拓扑'))!.click();
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    expect(host.querySelector('[data-testid="rule-check-run-error"]')?.textContent).toContain('BRAN');
    expect(host.querySelector('[data-testid="rule-check-settings"]')).not.toBeNull();
    expect(host.querySelectorAll('[data-testid="rule-check-violation-row"]')).toHaveLength(2);
    const branInput = host.querySelector<HTMLInputElement>('[data-testid="rule-check-bran-input"]');
    expect(branInput).not.toBeNull();
    expect(document.activeElement).toBe(branInput);
  });

  it('renders non-mm units (个, %, °, 项) in violation rows and includes 单位 column in CSV export (P1-4)', async () => {
    runSpatialRuleCheckMock.mockResolvedValueOnce({ tree_state: 'ready', rules_run: 0, elapsed_ms: 1, warnings: [], results: [] });
    runRoomRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      room_count: 1,
      rules_run: 1,
      elapsed_ms: 2,
      warnings: [],
      results: [
        {
          id: 'elec-031',
          issue: 272,
          discipline: '电气',
          title: '配电室出口数',
          requirement: '≥2个出口',
          unit: 'mm',
          rooms_checked: 1,
          violation_total: 1,
          truncated: false,
          violations: [
            {
              room_num: 'R201',
              source_refnos: ['24381_201'],
              target_refnos: [],
              measured_mm: 1,
              threshold_mm: 2,
              margin_mm: -1,
              has_column: false,
              highlight_refnos: ['24381_201'],
              detail: '配电室仅 1 个出口',
            },
          ],
        },
      ],
    });
    runBranRuleCheckAllMock.mockResolvedValueOnce({
      brans_total: 1,
      brans_checked: 1,
      brans_failed: 0,
      rules_run: 2,
      elapsed_ms: 2,
      warnings: [],
      results: [
        {
          id: 'inst-024',
          issue: 224,
          discipline: '仪控',
          title: '仪表管坡度',
          requirement: '≥1%',
          unit: '%',
          checked_pairs: 1,
          violation_total: 1,
          truncated: false,
          violations: [
            {
              branch_refno: '24381_145018',
              source: { refno: '24381_301', noun: 'TUBE' },
              target: { refno: '24381_302', noun: 'TUBE' },
              measured_mm: 0.4,
              threshold_mm: 1.0,
              margin_mm: -0.6,
              severity: 'violation',
              highlight_refnos: ['24381_301'],
              detail: '坡度 0.4% < 1.0%',
            },
          ],
        },
        {
          id: 'layout-029',
          issue: 204,
          discipline: '布置',
          title: '垂直管仪表朝向',
          requirement: '不自上而下',
          unit: '项',
          checked_pairs: 1,
          violation_total: 1,
          truncated: false,
          violations: [
            {
              branch_refno: '24381_145018',
              source: { refno: '24381_303', noun: 'INST' },
              target: { refno: '24381_304', noun: 'TUBE' },
              measured_mm: 90,
              threshold_mm: 85,
              margin_mm: -5,
              severity: 'violation',
              highlight_refnos: ['24381_303'],
              detail: '倾角 90°',
            },
          ],
        },
      ],
    });
    runAttrRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      rules_run: 2,
      elapsed_ms: 2,
      warnings: [],
      results: [
        {
          id: 'elec-042',
          issue: 282,
          discipline: '电气',
          title: '扩散性火灾分区',
          requirement: '触发房间数',
          checked_items: 1,
          violation_total: 1,
          truncated: false,
          violations: [
            {
              source_refno: '24381_500',
              source_noun: 'CTRAY',
              room_num: 'R201',
              measured_mm: 2,
              highlight_color: 'red',
              highlight_refnos: ['24381_500'],
              detail: '触发 2 处',
            },
          ],
        },
        {
          id: 'layout-020',
          issue: 200,
          discipline: '布置',
          title: '人员通道净空被侵入',
          requirement: '不允许侵入',
          checked_items: 1,
          violation_total: 1,
          truncated: false,
          violations: [
            {
              source_refno: '24381_600',
              source_noun: 'ELBO',
              measured_mm: 0,
              threshold_mm: 0,
              highlight_refnos: ['24381_600'],
              detail: '通道被侵入',
            },
          ],
        },
      ],
    });

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-bran-scope-all"]')!.click();
    await flushUi();
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    const rows = Array.from(host.querySelectorAll('[data-testid="rule-check-violation-row"]'));
    expect(rows).toHaveLength(5);
    expect(rows[0]!.textContent).toContain('实测 0.4 %');
    expect(rows[0]!.textContent).toContain('/ 阈值 1.0 %');
    expect(rows[1]!.textContent).toContain('实测 90.0 °');
    expect(rows[1]!.textContent).toContain('/ 阈值 85.0 °');
    expect(rows[1]!.textContent).toContain('超 5.0');
    expect(rows[2]!.textContent).toContain('实测 1.0 个');
    expect(rows[2]!.textContent).toContain('/ 阈值 2.0 个');
    expect(rows[3]!.textContent).toContain('实测 2.0 项');
    // Sentinel 0/0 metric on layout-020 suppresses misleading `0.0 mm`
    expect(rows[4]!.textContent).not.toContain('0.0 mm');

    const blobs: Blob[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj) => {
      blobs.push(obj as Blob);
      return 'blob:mock-csv';
    });
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-export-csv-btn"]')!.click();
    const csvText = await blobs[0]!.text();
    expect(csvText).toContain('实测值,阈值,裕度,单位');
    expect(csvText).toContain(',1.0,2.0,-1.0,个,');
    expect(csvText).toContain(',0.4,1.0,-0.6,%,');
    expect(csvText).toContain(',90.0,85.0,-5.0,°,');
    expect(csvText).toContain(',2.0,,,项,');

    createSpy.mockRestore();
    revokeSpy.mockRestore();
    clickSpy.mockRestore();
  });

  it('shows incomplete-summary instead of all-passed or empty-filter when an engine fails or cancels with 0 violations (F3)', async () => {
    runSpatialRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      rules_run: 1,
      elapsed_ms: 4,
      warnings: [],
      results: [
        {
          id: 'LAY-189',
          issue: 189,
          discipline: '布置',
          title: '净距规则',
          requirement: '>=500mm',
          unit: 'mm',
          source_items: 5,
          target_items: 5,
          violation_total: 0,
          truncated: false,
          violations: [],
        },
      ],
    });
    runAttrRuleCheckMock.mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable'));

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    expect(host.querySelector('[data-testid="rule-check-all-passed"]')).toBeNull();
    expect(host.querySelector('[data-testid="rule-check-incomplete-summary"]')?.textContent).toContain('本次校验未全部完成');

    // View non-violation rules, then run a cancelled zero-violation run -> resetResultView restores onlyViolationsFilter
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-incomplete-summary"] button')!.click();
    await flushUi();
    expect(host.querySelector('[data-testid="rule-check-non-violation-rules"]')).not.toBeNull();

    const pendingAttrs = deferred<{ tree_state: string; rules_run: number; elapsed_ms: number; warnings: string[]; results: never[] }>();
    runSpatialRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      rules_run: 1,
      elapsed_ms: 4,
      warnings: [],
      results: [
        {
          id: 'LAY-189',
          issue: 189,
          discipline: '布置',
          title: '净距规则',
          requirement: '>=500mm',
          unit: 'mm',
          source_items: 5,
          target_items: 5,
          violation_total: 0,
          truncated: false,
          violations: [],
        },
      ],
    });
    runAttrRuleCheckMock.mockReturnValueOnce(pendingAttrs.promise);

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();
    // Mid-run while attrs is still running: must not flash green all-passed prematurely
    expect(host.querySelector('[data-testid="rule-check-all-passed"]')).toBeNull();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-cancel-btn"]')!.click();
    await flushUi();
    expect(host.querySelector('[data-testid="rule-check-all-passed"]')).toBeNull();
    expect(host.querySelector('[data-testid="rule-check-incomplete-summary"]')?.textContent).toContain('本次校验未全部完成');
  });

  it('saves baseline, highlights new violations, filters diff statuses, and views resolved items including zero-violation reruns (M2-1)', async () => {
    fetchAllRuleCatalogsMock.mockResolvedValue({
      rules: [
        { engine: 'spatial', id: 'LAY-189', issue: 189, discipline: '布置', title: '净距规则', requirement: '>=500mm' },
        { engine: 'rooms', id: 'ROOM-001', issue: 401, discipline: '暖通', title: '机柜房间', requirement: '须归属房间' },
      ],
      warnings: [],
    });
    runAttrRuleCheckMock.mockResolvedValue({ tree_state: 'ready', rules_run: 0, elapsed_ms: 1, warnings: [], results: [] });

    runSpatialRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      rules_run: 1,
      elapsed_ms: 4,
      warnings: [],
      results: [
        {
          id: 'LAY-189',
          issue: 189,
          discipline: '布置',
          title: '净距规则',
          requirement: '>=500mm',
          unit: 'mm',
          source_items: 2,
          target_items: 2,
          violation_total: 1,
          truncated: false,
          violations: [
            {
              fingerprint: 'v1:111111111111111111111111',
              source: { refno: '24381_10', noun: 'PIPE' },
              target: { refno: '24381_11', noun: 'WALL' },
              measured_mm: 200,
              threshold_mm: 500,
              margin_mm: -300,
              highlight_refnos: ['24381_10', '24381_11'],
            },
          ],
        },
      ],
    });
    runRoomRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      room_count: 1,
      rules_run: 1,
      elapsed_ms: 3,
      warnings: [],
      results: [
        {
          id: 'ROOM-001',
          issue: 401,
          discipline: '暖通',
          title: '机柜房间',
          requirement: '须归属房间',
          unit: '项',
          rooms_checked: 1,
          violation_total: 1,
          truncated: false,
          violations: [
            {
              fingerprint: 'v1:222222222222222222222222',
              room_num: 'R101',
              source_refnos: ['24381_50'],
              target_refnos: [],
              measured_mm: 1,
              threshold_mm: 0,
              margin_mm: -1,
              has_column: false,
              highlight_refnos: ['24381_50'],
              detail: '机柜未绑定房间',
            },
          ],
        },
      ],
    });

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();
    expect(host.querySelectorAll('[data-testid="rule-check-violation-row"]')).toHaveLength(2);

    // Save current 2 violations as baseline
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-set-baseline-btn"]')!.click();
    await flushUi();
    expect(host.querySelector('[data-testid="rule-check-baseline-bar"]')?.textContent).toContain('基线 2 项');
    expect(host.querySelector('[data-testid="rule-check-diff-filter-added"]')?.textContent).toContain('+0');
    expect(host.querySelectorAll('[data-testid="rule-check-violation-new-badge"]')).toHaveLength(0);

    // Rerun: ROOM-001 resolved, LAY-189 (24381_10) unchanged, LAY-189 (24381_99) newly added
    runSpatialRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      rules_run: 1,
      elapsed_ms: 5,
      warnings: [],
      results: [
        {
          id: 'LAY-189',
          issue: 189,
          discipline: '布置',
          title: '净距规则',
          requirement: '>=500mm',
          unit: 'mm',
          source_items: 2,
          target_items: 2,
          violation_total: 2,
          truncated: false,
          violations: [
            {
              fingerprint: 'v1:111111111111111111111111',
              source: { refno: '24381_10', noun: 'PIPE' },
              target: { refno: '24381_11', noun: 'WALL' },
              measured_mm: 240,
              threshold_mm: 500,
              margin_mm: -260,
              highlight_refnos: ['24381_10', '24381_11'],
            },
            {
              fingerprint: 'v1:333333333333333333333333',
              source: { refno: '24381_99', noun: 'PIPE' },
              target: { refno: '24381_11', noun: 'WALL' },
              measured_mm: 110,
              threshold_mm: 500,
              margin_mm: -390,
              highlight_refnos: ['24381_99', '24381_11'],
            },
          ],
        },
      ],
    });
    runRoomRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      room_count: 1,
      rules_run: 1,
      elapsed_ms: 2,
      warnings: [],
      results: [
        {
          id: 'ROOM-001',
          issue: 401,
          discipline: '暖通',
          title: '机柜房间',
          requirement: '须归属房间',
          unit: '项',
          rooms_checked: 1,
          violation_total: 0,
          truncated: false,
          violations: [],
        },
      ],
    });

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();

    expect(host.querySelector('[data-testid="rule-check-diff-filter-added"]')?.textContent).toContain('+1');
    expect(host.querySelector('[data-testid="rule-check-diff-filter-unchanged"]')?.textContent).toContain('1');
    expect(host.querySelector('[data-testid="rule-check-diff-filter-resolved"]')?.textContent).toContain('-1');
    expect(host.querySelectorAll('[data-testid="rule-check-violation-new-badge"]')).toHaveLength(1);

    // Filter to added-only
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-diff-filter-added"]')!.click();
    await flushUi();
    const addedRows = host.querySelectorAll('[data-testid="rule-check-violation-row"]');
    expect(addedRows).toHaveLength(1);
    expect(addedRows[0]!.textContent).toContain('24381_99');

    // View resolved list (while current violations still exist -> toolbar and footer hide cleanly)
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-diff-filter-resolved"]')!.click();
    await flushUi();
    expect(host.querySelectorAll('[data-testid="rule-check-resolved-row"]')).toHaveLength(1);
    expect(host.querySelector('[data-testid="rule-check-resolved-list"]')?.textContent).toContain('ROOM-001');
    expect(host.querySelector('[data-testid="rule-check-result-toolbar"]')).toBeNull();
    expect(host.querySelector('[data-testid="rule-check-result-footer"]')).toBeNull();

    // Rerun with 0 violations total: resolved view remains reachable even without current violations
    runSpatialRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      rules_run: 1,
      elapsed_ms: 2,
      warnings: [],
      results: [
        {
          id: 'LAY-189',
          issue: 189,
          discipline: '布置',
          title: '净距规则',
          requirement: '>=500mm',
          unit: 'mm',
          source_items: 2,
          target_items: 2,
          violation_total: 0,
          truncated: false,
          violations: [],
        },
      ],
    });
    runRoomRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      room_count: 1,
      rules_run: 1,
      elapsed_ms: 2,
      warnings: [],
      results: [
        {
          id: 'ROOM-001',
          issue: 401,
          discipline: '暖通',
          title: '机柜房间',
          requirement: '须归属房间',
          unit: '项',
          rooms_checked: 1,
          violation_total: 0,
          truncated: false,
          violations: [],
        },
      ],
    });

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();
    expect(host.querySelector('[data-testid="rule-check-all-passed"]')).not.toBeNull();
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-view-resolved-btn"]')!.click();
    await flushUi();
    expect(host.querySelector('[data-testid="rule-check-all-passed"]')).toBeNull();
    expect(host.querySelectorAll('[data-testid="rule-check-resolved-row"]')).toHaveLength(2);

    // Clear baseline
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-clear-baseline-btn"]')!.click();
    await flushUi();
    expect(host.querySelector('[data-testid="rule-check-baseline-bar"]')).toBeNull();

    // Verify quota/storage error surfaces visible notice even without a saved snapshot
    const setItemSpy = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-set-baseline-btn"]')!.click();
    await flushUi();
    expect(host.querySelector('[data-testid="rule-check-baseline-notice"]')?.textContent).toContain('存储空间');
    setItemSpy.mockRestore();
  });

  it('keeps baseline counts synchronized when secondary exact-duplicate spatial rules are folded (M2-1)', async () => {
    fetchAllRuleCatalogsMock.mockResolvedValue({
      rules: [
        {
          engine: 'spatial',
          id: 'layout-022',
          issue: 199,
          discipline: '布置',
          title: '孔板定向净距（主）',
          requirement: '>=300mm',
          relation: { kind: 'exact', peerId: 'layout-023', isSecondary: false, note: '主条' },
        },
        {
          engine: 'spatial',
          id: 'layout-023',
          issue: 200,
          discipline: '布置',
          title: '孔板定向净距（等价）',
          requirement: '>=300mm',
          relation: { kind: 'exact', peerId: 'layout-022', isSecondary: true, note: '等价从条' },
        },
      ],
      warnings: [],
    });
    runAttrRuleCheckMock.mockResolvedValue({ tree_state: 'ready', rules_run: 0, elapsed_ms: 1, warnings: [], results: [] });
    runSpatialRuleCheckMock.mockResolvedValueOnce({
      tree_state: 'ready',
      rules_run: 2,
      elapsed_ms: 5,
      warnings: [],
      results: [
        {
          id: 'layout-022',
          issue: 199,
          discipline: '布置',
          title: '孔板定向净距（主）',
          requirement: '>=300mm',
          unit: 'mm',
          source_items: 2,
          target_items: 2,
          violation_total: 1,
          truncated: false,
          violations: [
            {
              fingerprint: 'v1:444444444444444444444444',
              source: { refno: '24381_1', noun: 'PIPE' },
              target: { refno: '24381_2', noun: 'OLET' },
              measured_mm: 50,
              threshold_mm: 300,
              margin_mm: -250,
              highlight_refnos: ['24381_1', '24381_2'],
            },
          ],
        },
        {
          id: 'layout-023',
          issue: 200,
          discipline: '布置',
          title: '孔板定向净距（等价）',
          requirement: '>=300mm',
          unit: 'mm',
          source_items: 2,
          target_items: 2,
          violation_total: 1,
          truncated: false,
          violations: [
            {
              fingerprint: 'v1:555555555555555555555555',
              source: { refno: '24381_1', noun: 'PIPE' },
              target: { refno: '24381_2', noun: 'OLET' },
              measured_mm: 50,
              threshold_mm: 300,
              margin_mm: -250,
              highlight_refnos: ['24381_1', '24381_2'],
            },
          ],
        },
      ],
    });

    app = createApp({ render: () => h(RuleCheckPanel) });
    app.mount(host);
    await flushUi();

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-run-btn"]')!.click();
    await flushUi();
    expect(host.querySelectorAll('[data-testid="rule-check-violation-row"]')).toHaveLength(1);

    host.querySelector<HTMLButtonElement>('[data-testid="rule-check-set-baseline-btn"]')!.click();
    await flushUi();
    expect(host.querySelector('[data-testid="rule-check-baseline-bar"]')?.textContent).toContain('基线 1 项');
    expect(host.querySelector('[data-testid="rule-check-diff-filter-all"]')?.textContent).toContain('1');
  });
});
