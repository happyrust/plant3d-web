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

  it('渲染已被接替计数与徽标，支持接替/类型/关键字整树筛选与清空归零态', async () => {
    const recordsSpy = vi.fn(async (_scope, _page, filter?: { superseded?: boolean; noun?: string; q?: string }) => {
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
          sesnoTime: '2026-09-22T02:05:00+00:00',
          reason: 'renamed',
          superseded: false,
          supersededBy: null,
        },
      ].filter((item) =>
        (filter?.superseded === undefined || item.superseded === filter.superseded)
        && (!filter?.noun || item.type === filter.noun)
        && (!filter?.q || item.name.toLowerCase().includes(filter.q.toLowerCase())),
      );
      return { items, total: items.length, start: 0, hasMore: false };
    });

    const treeSpy = vi.fn(async (filter?: { q?: string; noun?: string }) => {
      if (filter?.q === 'NO-MATCH') {
        return {
          total: 0,
          unassigned: 0,
          superseded: 0,
          unassignedSuperseded: 0,
          nouns: ['BRAN', 'EQUI'],
          sites: [],
        };
      }
      return {
        total: 2,
        unassigned: 0,
        superseded: 1,
        unassignedSuperseded: 0,
        nouns: ['BRAN', 'EQUI'],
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
      };
    });

    const deliveryDeletes: DeliveryDeleteSource = {
      tree: treeSpy,
      records: recordsSpy,
    };

    currentSource = { deliveryDeletes };

    const host = document.createElement('div');
    document.body.appendChild(host);
    const app = createApp(PendingDeletesPanel, { active: true });
    app.mount(host);
    await flushUi();

    expect(host.querySelector('[data-testid="pending-deletes-status"]')?.textContent).toContain('已被接替 1 条');

    // 展开 SITE 和 ZONE
    const expandBtns = () => [...host.querySelectorAll<HTMLButtonElement>('[data-testid="pending-deletes-toggle"]')];
    expandBtns()[0]!.click();
    await flushUi();
    expandBtns()[1]!.click();
    await flushUi();

    expect(host.querySelectorAll('[data-testid="pending-deletes-superseded"]')).toHaveLength(1);
    const locateBtn = host.querySelector<HTMLButtonElement>('[data-testid="pending-deletes-locate-replacement"]');
    expect(locateBtn).not.toBeNull();
    locateBtn!.click();
    expect(locateRefnoSpy).toHaveBeenCalledWith('24381_931');

    // 切换到「未接替」仅保留 /B-OLD
    host.querySelector<HTMLButtonElement>('[data-testid="pending-deletes-filter-active"]')!.click();
    await flushUi();
    expect(recordsSpy).toHaveBeenLastCalledWith({ zoneRefno: '24381_5' }, { start: 0, limit: 200 }, { superseded: false });
    expect(host.querySelectorAll('[data-testid="pending-deletes-superseded"]')).toHaveLength(0);

    // 按类型 EQUI 过滤
    const nounSelect = host.querySelector<HTMLSelectElement>('[data-testid="pending-deletes-noun-filter"]')!;
    nounSelect.value = 'EQUI';
    nounSelect.dispatchEvent(new Event('change'));
    await flushUi();
    expect(treeSpy).toHaveBeenLastCalledWith({ noun: 'EQUI' });

    // 关键字输入无结果：筛选栏仍然可见且出现「清空筛选」按钮
    const searchInput = host.querySelector<HTMLInputElement>('[data-testid="pending-deletes-search"]')!;
    searchInput.value = 'NO-MATCH';
    searchInput.dispatchEvent(new Event('input'));
    searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await flushUi();
    expect(host.querySelector('[data-testid="pending-deletes-toolbar"]')).not.toBeNull();
    const clearAllBtn = host.querySelector<HTMLButtonElement>('[data-testid="pending-deletes-clear-filters"]')!;
    expect(clearAllBtn).not.toBeNull();
    clearAllBtn.click();
    await flushUi();
    expect(host.querySelectorAll('[data-testid="pending-deletes-row"]').length).toBeGreaterThan(0);

    app.unmount();
  });
});
