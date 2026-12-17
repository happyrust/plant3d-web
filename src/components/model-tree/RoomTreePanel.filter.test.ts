import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';

import RoomTreePanel from './RoomTreePanel.vue';

import { buildingNodeId, floorNodeId } from '@/composables/roomTreeNodes';

const DEFAULT_ROOMS = [
  { refno: '24381_5112', room_num: 'UJA10.30001', name: '/1LR-R-UJA10.30001', dbnum: 7997, panel_count: 1, member_count: 61 },
  { refno: '24381_5136', room_num: 'UJA10.40001', name: '/1LR-R-UJA10.40001', dbnum: 7997, panel_count: 1, member_count: 25 },
  { refno: '24381_5028', room_num: 'UJA10.40009', name: '/1LR-R-UJA10.40009', dbnum: 7997, panel_count: 1, member_count: 0 },
  { refno: '24381_5147', room_num: 'UJB20.10001', name: '/1LR-R-UJB20.10001', dbnum: 7997, panel_count: 1, member_count: 165 },
];

const mockState = vi.hoisted(() => ({
  rooms: [
    { refno: '24381_5112', room_num: 'UJA10.30001', name: '/1LR-R-UJA10.30001', dbnum: 7997, panel_count: 1, member_count: 61 },
    { refno: '24381_5136', room_num: 'UJA10.40001', name: '/1LR-R-UJA10.40001', dbnum: 7997, panel_count: 1, member_count: 25 },
    { refno: '24381_5028', room_num: 'UJA10.40009', name: '/1LR-R-UJA10.40009', dbnum: 7997, panel_count: 1, member_count: 0 },
    { refno: '24381_5147', room_num: 'UJB20.10001', name: '/1LR-R-UJB20.10001', dbnum: 7997, panel_count: 1, member_count: 165 },
  ],
  roomTreeResult: null as Record<string, unknown> | null,
}));

vi.mock('@tanstack/vue-virtual', async () => {
  const { reactive, shallowRef } = await import('vue');
  return {
    useVirtualizer: (initial: { count: number }) => {
      const state = reactive({ count: initial.count });
      return shallowRef({
        get options() { return { ...initial, count: state.count }; },
        setOptions(next: { count: number }) { state.count = next.count; },
        getVirtualItems: () => Array.from({ length: state.count }, (_, index) => ({ index, key: index, start: index * 32, size: 32 })),
        getTotalSize: () => state.count * 32,
        measure: () => undefined,
        scrollToIndex: () => undefined,
      });
    },
  };
});

vi.mock('@/model-source', () => ({
  getModelSource: () => ({
    spatial: {
      rooms: vi.fn(async () => ({
        success: true,
        status: 'ready',
        reason: null,
        definition_version: 'g1',
        rooms: mockState.rooms,
      })),
      roomTree: vi.fn(async () => mockState.roomTreeResult ?? { success: false, rooms: [], total_count: 0, candidate_count: 0, truncated_candidates: false, candidate_cap: 0, leaves_inline: true, leaf_cap: 0, leaf_count: 0, delivery_unit_types: [] }),
    },
    records: { peek: () => undefined, leavesOfRoot: () => [] },
  }),
}));

vi.mock('@/composables/useModelGetWork', () => ({
  registerGetWorkDerived: () => () => undefined,
}));

vi.mock('@/composables/useSelectionStore', async () => {
  const { ref } = await import('vue');
  return {
    useSelectionStore: () => ({ selectedRefno: ref<string | null>(null) }),
    setGlobalSelectedRefno: () => undefined,
  };
});

vi.mock('@/composables/useConfirmDialogStore', () => ({
  useConfirmDialogStore: () => ({ open: vi.fn(async () => false) }),
}));

vi.mock('@/composables/useDockApi', () => ({
  ensurePanelAndActivate: () => undefined,
}));

vi.mock('@/composables/useRoomInfo', () => ({
  openRoomInfo: () => undefined,
}));

vi.mock('@/composables/useViewerContext', () => ({
  showModelByRefnosWithAck: vi.fn(async () => ({ ok: [], fail: [], error: null })),
}));

vi.mock('@/ribbon/toastBus', () => ({
  emitToast: () => undefined,
}));

async function flush() {
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

describe('RoomTreePanel 过滤控件', () => {
  let host: HTMLDivElement;
  let app: App;

  function expectGroup(id: string, name: string, count: number) {
    const row = host.querySelector<HTMLElement>(`[data-testid="model-tree-row"][data-refno="${id}"]`)!;
    expect(row.textContent).toContain(name);
    expect(row.textContent).not.toMatch(/间房|个房间|个楼层/);
    expect(row.title).toBe(`共计 ${count} 个房间`);
  }

  beforeEach(() => {
    mockState.rooms = DEFAULT_ROOMS;
    mockState.roomTreeResult = null;
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(() => {
    app?.unmount();
    host.remove();
  });

  it('渲染过滤空房间、厂房、楼层与重置按钮，并按组合条件筛选房间树', async () => {
    app = createApp(RoomTreePanel, { viewer: null, active: true });
    app.mount(host);
    await flush();

    const hideEmpty = host.querySelector<HTMLInputElement>('[data-testid="room-tree-hide-empty"]')!;
    const buildingSelect = host.querySelector<HTMLSelectElement>('[data-testid="room-tree-building-filter"]')!;
    const floorSelect = host.querySelector<HTMLSelectElement>('[data-testid="room-tree-floor-filter"]')!;
    expect(hideEmpty).toBeTruthy();
    expect(Array.from(buildingSelect.options).map((o) => o.value)).toEqual(['', 'UJA10', 'UJB20']);
    expect(Array.from(floorSelect.options).map((o) => o.value)).toEqual(['', '10', '30', '40']);
    expect(host.querySelector('[data-testid="room-tree-clear-filters"]')).toBeNull();

    // 选厂房 UJA10 后，楼层下拉联动缩窄为 30 / 40，列表显示匹配 3 / 4 间房
    buildingSelect.value = 'UJA10';
    buildingSelect.dispatchEvent(new Event('change'));
    await flush();
    expect(Array.from(floorSelect.options).map((o) => o.value)).toEqual(['', '30', '40']);
    expect(host.querySelector('[data-testid="room-tree-status"]')?.textContent).toContain('匹配 3 / 4 间房');
    expectGroup(buildingNodeId('UJA10'), 'UJA10', 3);
    expectGroup(floorNodeId('UJA10', '40'), '40', 2);

    // 再选楼层 40 + 勾选过滤空房间 → 排除 40009，仅剩 40001
    floorSelect.value = '40';
    floorSelect.dispatchEvent(new Event('change'));
    hideEmpty.checked = true;
    hideEmpty.dispatchEvent(new Event('change'));
    await flush();
    expect(host.querySelector('[data-testid="room-tree-status"]')?.textContent).toContain('匹配 1 / 4 间房');
    expectGroup(buildingNodeId('UJA10'), 'UJA10', 1);
    expectGroup(floorNodeId('UJA10', '40'), '40', 1);

    const rows = Array.from(host.querySelectorAll<HTMLElement>('[data-testid="model-tree-row"]'));
    const rowsText = rows.map((el) => el.textContent);
    expect(rowsText.some((t) => t?.includes('UJA10.40001'))).toBe(true);
    expect(rowsText.some((t) => t?.includes('/1LR-R-UJA10.40001'))).toBe(false);
    expect(rowsText.some((t) => t?.includes('UJA10.40009'))).toBe(false);
    const roomRow = rows.find((el) => el.dataset.nodeType === 'ROOM' && el.textContent?.includes('UJA10.40001'));
    expect(roomRow?.getAttribute('title')).toContain('/1LR-R-UJA10.40001');

    // 点击重置按钮清空全部筛选
    const clearBtn = host.querySelector<HTMLButtonElement>('[data-testid="room-tree-clear-filters"]')!;
    expect(clearBtn).toBeTruthy();
    clearBtn.click();
    await flush();
    expect(hideEmpty.checked).toBe(false);
    expect(buildingSelect.value).toBe('');
    expect(floorSelect.value).toBe('');
    expect(host.querySelector('[data-testid="room-tree-status"]')?.textContent).toContain('在册 4 间房');
    expectGroup(buildingNodeId('UJA10'), 'UJA10', 3);
  });

  it('无点号房间全量归入 未知厂房 → 未知楼层，下拉选项与过滤空房间联动正常', async () => {
    mockState.rooms = [
      { refno: '24381_5110', room_num: 'L509', name: '/1LR-RM05-L509', dbnum: 7997, panel_count: 1, member_count: 61 },
      { refno: '24381_5099', room_num: 'L574', name: '/1LR-RM05-L574', dbnum: 7997, panel_count: 1, member_count: 0 },
    ];
    app = createApp(RoomTreePanel, { viewer: null, active: true });
    app.mount(host);
    await flush();

    const buildingSelect = host.querySelector<HTMLSelectElement>('[data-testid="room-tree-building-filter"]')!;
    const floorSelect = host.querySelector<HTMLSelectElement>('[data-testid="room-tree-floor-filter"]')!;
    const hideEmpty = host.querySelector<HTMLInputElement>('[data-testid="room-tree-hide-empty"]')!;
    expect(Array.from(buildingSelect.options).map((o) => o.value)).toEqual(['', '未知厂房']);
    expect(Array.from(floorSelect.options).map((o) => o.value)).toEqual(['', '未知楼层']);

    expectGroup(buildingNodeId('未知厂房'), '未知厂房', 2);

    hideEmpty.checked = true;
    hideEmpty.dispatchEvent(new Event('change'));
    await flush();
    expect(host.querySelector('[data-testid="room-tree-status"]')?.textContent).toContain('匹配 1 / 2 间房');
    expectGroup(buildingNodeId('未知厂房'), '未知厂房', 1);
  });

  it.each(['展开', '折叠时点击眼睛'])('%s失败保留实际原因，重试明细不自动操作场景', async (action) => {
    mockState.roomTreeResult = { success: false, error: '房间数据暂不可用' };
    app = createApp(RoomTreePanel, { viewer: null, active: true });
    app.mount(host);
    await flush();
    const search = host.querySelector<HTMLInputElement>('[data-testid="room-tree-search"]')!;
    search.value = 'UJA10.40001';
    search.dispatchEvent(new Event('input'));
    await flush();
    const room = () => host.querySelector<HTMLElement>('[data-testid="model-tree-row"][data-node-type="ROOM"]')!;
    const selector = action === '展开' ? 'button[aria-expanded]' : '[data-testid="model-tree-eye"]';
    room().querySelector<HTMLButtonElement>(selector)!.click();
    await vi.waitFor(() => expect(host.textContent).toContain('房间数据暂不可用'));
    expect(room().textContent).toContain('明细未取全');
    const retry = host.querySelector<HTMLButtonElement>('[data-testid="room-tree-retry"]')!;
    expect(retry).toBeTruthy();
    mockState.roomTreeResult = {
      success: true, total_count: 0, leaf_count: 0, leaves_inline: true,
      rooms: [{ refno: '24381_5136', room_num: 'UJA10.40001', count: 0, specs: [] }],
    };
    retry.click();
    await vi.waitFor(() => expect(host.querySelector('[data-testid="room-tree-node-errors"]')).toBeNull());
    expect(room().textContent).not.toContain('明细未取全');
  });

  it('按构件名称搜索命中并展开房间后，行文本只显示房号且 title 保留构件名称', async () => {
    mockState.roomTreeResult = {
      success: true,
      total_count: 3,
      candidate_count: 3,
      truncated_candidates: false,
      candidate_cap: 100,
      leaves_inline: true,
      leaf_cap: 5000,
      leaf_count: 3,
      delivery_unit_types: ['BRAN'],
      rooms: [
        {
          refno: '24381_5136',
          room_num: 'UJA10.40001',
          name: null,
          count: 3,
          specs: [{ spec_value: 0, count: 3, unit_types: [], others: { count: 0, by_noun: [] } }],
        },
      ],
    };
    app = createApp(RoomTreePanel, { viewer: null, active: true });
    app.mount(host);
    await flush();

    const search = host.querySelector<HTMLInputElement>('[data-testid="room-tree-search"]')!;
    search.value = '/1LR-R-UJA10.40001';
    search.dispatchEvent(new Event('input'));
    await flush();
    expect(host.querySelector('[data-testid="room-tree-status"]')?.textContent).toContain('匹配 1 / 4 间房');

    const hitRow = Array.from(host.querySelectorAll<HTMLElement>('[data-testid="model-tree-row"]'))
      .find((el) => el.dataset.nodeType === 'ROOM')!;
    expect(hitRow.textContent).toContain('UJA10.40001');
    expect(hitRow.textContent).not.toContain('/1LR-R-UJA10.40001');
    expect(hitRow.getAttribute('title')).toContain('/1LR-R-UJA10.40001');

    hitRow.querySelector('button')!.click();
    await flush();
    await flush();
    const expandedRow = Array.from(host.querySelectorAll<HTMLElement>('[data-testid="model-tree-row"]'))
      .find((el) => el.dataset.nodeType === 'ROOM')!;
    expect(expandedRow.textContent).toContain('UJA10.40001 · 3 个构件');
    expect(expandedRow.textContent).not.toContain('/1LR-R-UJA10.40001');
    expect(expandedRow.getAttribute('title')).toContain('/1LR-R-UJA10.40001');
  });
});
