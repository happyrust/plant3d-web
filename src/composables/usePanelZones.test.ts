import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  disposePanelZones,
  initPanelZones,
  getCollapsedZones,
  getZoneSize,
  syncPanelZones,
  resetZoneState,
  toggleZone,
  type ZoneName,
} from './usePanelZones';

describe('usePanelZones', () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    resetZoneState();
  });

  it.each([
    ['left', 'modelTree', 286, { width: 286 }],
    ['right', 'measurement', 412, { width: 412 }],
    ['bottom', 'console', 176, { height: 176 }],
  ] as const)('restores the last %s zone size', (zone, panelId, size, expected) => {
    const panels = new Map<string, ReturnType<typeof createPanel>>();
    const create = () => createPanel(zone, size, () => panels.delete(panelId));
    panels.set(panelId, create());
    const ensurePanel = vi.fn(() => {
      const panel = create();
      panels.set(panelId, panel);
      return panel;
    });

    initPanelZones({ getPanel: (id) => panels.get(id) }, ensurePanel);
    toggleZone(zone as ZoneName);
    toggleZone(zone as ZoneName);

    expect(ensurePanel).toHaveBeenCalledWith(panelId);
    expect(panels.get(panelId)?.group.api.setSize).toHaveBeenCalledWith(expected);
    disposePanelZones();
  });

  it('在临时压缩时收起侧栏，重新打开时使用拖动后的首选宽度', () => {
    const panels = new Map<string, ReturnType<typeof createPanel>>();
    const ensurePanel = (id: string) => {
      const panel = createPanel('left', 280, () => panels.delete(id));
      panels.set(id, panel);
      return panel;
    };
    ensurePanel('modelTree');
    initPanelZones({ getPanel: (id) => panels.get(id) }, ensurePanel);
    toggleZone('left', 650);
    expect(getZoneSize('left')).toBe(650);
    toggleZone('left');
    expect(panels.get('modelTree')?.group.api.setSize).toHaveBeenCalledWith({ width: 650 });
    disposePanelZones();
  });

  it('restores every panel that was open in a zone', () => {
    // 面板的回调要引用容器本身，所以先建空 Map 再填，避免自引用把类型推断打穿。
    const panels = new Map<string, ReturnType<typeof createPanel>>();
    for (const id of ['measurement', 'dimension']) {
      panels.set(id, createPanel('right', 412, () => panels.delete(id)));
    }
    const ensurePanel = vi.fn((id: string) => {
      const panel = createPanel('right', 412, () => panels.delete(id));
      panels.set(id, panel);
      return panel;
    });

    initPanelZones({ getPanel: (id) => panels.get(id) }, ensurePanel);
    toggleZone('right');
    toggleZone('right');

    expect(ensurePanel.mock.calls.map(([id]) => id)).toEqual(['measurement', 'dimension']);
    disposePanelZones();
  });

  it.each([['left', 'modelTree'], ['right', 'properties'], ['bottom', 'console']] as const)(
    '%s 区为空时一次点击即可打开默认面板，再次关闭时按钮同步',
    (zone, panelId) => {
      const panels = new Map<string, ReturnType<typeof createPanel>>();
      const ensure = vi.fn((id: string) => {
        const panel = createPanel(zone, 300, () => panels.delete(id));
        panels.set(id, panel);
        return panel;
      });
      initPanelZones({ getPanel: (id) => panels.get(id) }, ensure);
      expect(getCollapsedZones()).toContain(zone);
      toggleZone(zone);
      expect(ensure).toHaveBeenCalledWith(panelId);
      expect(getCollapsedZones()).not.toContain(zone);
      panels.get(panelId)!.api.close();
      syncPanelZones();
      expect(getCollapsedZones()).toContain(zone);
      disposePanelZones();
    },
  );

  it('重置后只收起控制台', () => {
    resetZoneState();
    expect(getCollapsedZones()).toEqual(['bottom']);
  });

  it('收起右侧区时不关掉文档预览', () => {
    const closed: string[] = [];
    const panels = new Map<string, ReturnType<typeof createPanel>>();
    for (const id of ['measurement', 'reviewAttachmentPreview']) {
      panels.set(id, createPanel('right', 412, () => {
        closed.push(id);
        panels.delete(id);
      }));
    }

    initPanelZones({ getPanel: (id) => panels.get(id) }, vi.fn());
    toggleZone('right');

    expect(closed).toEqual(['measurement']);
    expect(panels.has('reviewAttachmentPreview')).toBe(true);
    disposePanelZones();
  });
});

function createPanel(zone: ZoneName, size: number, close: () => void) {
  return {
    api: { close: vi.fn(close), setActive: vi.fn() },
    group: {
      api: {
        width: zone === 'bottom' ? 800 : size,
        height: zone === 'bottom' ? size : 600,
        setSize: vi.fn(),
      },
    },
  };
}
