import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, ref } from 'vue';

import PendingDeletesPanel from './PendingDeletesPanel.vue';

import type { DeliveryDeleteSource } from '@/model-source/ports';

let currentSource: { deliveryDeletes: DeliveryDeleteSource } | null = null;
vi.mock('@/model-source', () => ({
  getModelSource: () => currentSource!,
}));

const locateRefnoSpy = vi.fn(async () => '24381_931');
vi.mock('@/composables/useLocateRefno', () => ({
  useLocateRefno: () => ({ locateRefno: locateRefnoSpy }),
}));

// jsdom 里虚拟列表容器尺寸为 0，直接让 useVirtualizer 返回全部行
vi.mock('@tanstack/vue-virtual', () => ({
  useVirtualizer: (opts: { count: number }) => {
    const count = ref(opts.count);
    return {
      value: {
        options: opts,
        setOptions(next: { count: number }) {
          count.value = next.count;
        },
        measure() {},
        getVirtualItems() {
          return Array.from({ length: count.value }, (_, index) => ({
            key: index,
            index,
            start: index * 32,
            size: 32,
          }));
        },
        getTotalSize() {
          return count.value * 32;
        },
      },
    };
  },
}));

async function flushUi(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe('PendingDeletesPanel', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    currentSource = null;
    locateRefnoSpy.mockClear();
  });

  it('区分没有记录、筛选无匹配和加载失败，刷新后恢复', async () => {
    const tree = vi.fn<DeliveryDeleteSource['tree']>()
      .mockRejectedValueOnce(new Error('Failed to fetch'))
      .mockResolvedValueOnce({ total: 0, unassigned: 0, superseded: 0, unassignedSuperseded: 0, sites: [] })
      .mockResolvedValueOnce({ total: 1, unassigned: 1, superseded: 0, unassignedSuperseded: 0, sites: [] });
    currentSource = { deliveryDeletes: { tree, records: vi.fn() } };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const app = createApp(PendingDeletesPanel, { active: true });
    app.mount(host);
    await flushUi();
    const refresh = host.querySelector<HTMLButtonElement>('[data-testid="pending-deletes-refresh"]')!;
    expect(host.textContent).toContain('无法连接模型服务');
    expect(host.textContent).not.toContain('Failed to fetch');
    refresh.click();
    await flushUi();
    expect(host.textContent).toContain('暂无待删除记录');
    expect(host.textContent).not.toContain('当前筛选无匹配记录');
    refresh.click();
    await flushUi();
    const filter = host.querySelector<HTMLButtonElement>('[data-testid="pending-deletes-filter-superseded"]')!;
    filter.click();
    await flushUi();
    expect(filter.getAttribute('aria-pressed')).toBe('true');
    expect(host.textContent).toContain('当前筛选无匹配记录');
    expect(host.textContent).not.toContain('暂无待删除记录');
    app.unmount();
  });

  it('渲染已被接替计数与徽标，支持筛选与点击定位接替件', async () => {
    const recordsSpy = vi.fn(async (_scope, _page, filter?: { superseded?: boolean }) => {
      const items = [
        {
          refno: '24381_31',
          name: '/A-OLD',
          type: 'BRAN',
          zoneRefno: '24381_5',
          dbnum: 7997,
          sesno: 12,
          sesnoTime: '2026-09-22T02:00:00+00:00',
          reason: 'deleted',
          superseded: true,
          supersededBy: '24381_931',
        },
        {
          refno: '24381_32',
          name: '/B-OLD',
          type: 'EQUI',
          zoneRefno: '24381_5',
          dbnum: 7997,
          sesno: 13,
          sesnoTime: null,
          reason: 'renamed',
          superseded: false,
          supersededBy: null,
        },
      ].filter((item) => filter?.superseded === undefined || item.superseded === filter.superseded);
      return { items, total: items.length, start: 0, hasMore: false };
    });

    const deliveryDeletes: DeliveryDeleteSource = {
      tree: vi.fn(async () => ({
        total: 2,
        unassigned: 0,
        superseded: 1,
        unassignedSuperseded: 0,
        sites: [{
          siteRefno: '24381_2',
          siteName: '/1PTU-PIPE',
          siteDeleted: false,
          count: 2,
          supersededCount: 1,
          zones: [{
            zoneRefno: '24381_5',
            zoneName: '/1PTU-PIPE-Z1',
            zoneDeleted: false,
            count: 2,
            supersededCount: 1,
          }],
        }],
      })),
      records: recordsSpy,
    };

    currentSource = { deliveryDeletes };

    const host = document.createElement('div');
    document.body.appendChild(host);
    const app = createApp(PendingDeletesPanel, { active: true });
    app.mount(host);
    await flushUi();

    expect(host.querySelector('[data-testid="pending-deletes-status"]')?.textContent).toContain('已被接替 1 条');

    expect(host.textContent).toContain('1 个站点');
    expect(host.textContent).not.toMatch(/SITE|ZONE/);
    // 展开 SITE 和 ZONE
    const expandBtns = () => [...host.querySelectorAll<HTMLButtonElement>('[data-testid="pending-deletes-toggle"]')];
    expandBtns()[0]!.click();
    await flushUi();
    expandBtns()[1]!.click();
    await flushUi();

    const unit = host.querySelector('[data-row-id="unit:24381_31"]')!;
    expect(unit.textContent).toContain('管道分支');
    expect(unit.textContent).toContain('/A-OLD');
    expect(unit.getAttribute('title')).toContain('构件编号 24381/31');
    const when = unit.querySelector('[title="2026-09-22 10:00"]');
    expect(when?.getAttribute('aria-label')).toBe('2026-09-22 10:00');
    expect(when?.textContent?.trim()).toBe('2026-09-22 10:00');
    expect(unit.querySelector('[title="BRAN"]')).not.toBeNull();
    expect(host.querySelector('[data-row-id="unit:24381_32"]')?.textContent).toContain('时间未知');
    expect(host.querySelectorAll('[data-testid="pending-deletes-superseded"]')).toHaveLength(1);
    const locateBtn = host.querySelector<HTMLButtonElement>('[data-testid="pending-deletes-locate-replacement"]');
    expect(locateBtn?.getAttribute('aria-label')).toBe('定位接替件 24381/931');
    locateBtn!.click();
    expect(locateRefnoSpy).toHaveBeenCalledWith('24381_931');

    // 切换到「未接替」仅保留 /B-OLD
    host.querySelector<HTMLButtonElement>('[data-testid="pending-deletes-filter-active"]')!.click();
    await flushUi();
    expect(recordsSpy).toHaveBeenLastCalledWith({ zoneRefno: '24381_5' }, { start: 0, limit: 200 }, { superseded: false });
    expect(host.querySelectorAll('[data-testid="pending-deletes-superseded"]')).toHaveLength(0);

    app.unmount();
  });
});
