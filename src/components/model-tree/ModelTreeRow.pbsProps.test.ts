/**
 * PBS 页签借用 ModelTreeRow 时加的三个可选属性：名字后的小标 `tag`、行尾眼睛前的 `trailing`、每层缩进 `indent`。
 * 不传时与原来一样（不画、缩进 20px），PDMS 树与房间树不受影响。
 */
import { describe, expect, it, vi } from 'vitest';
import { createApp, nextTick } from 'vue';

import ModelTreeRow from './ModelTreeRow.vue';

import type { FlatRow } from '@/composables/useModelTree';

vi.mock('@/composables/useGenModelV1DbnumStatus', () => ({
  useGenModelV1DbnumStatus: () => ({
    view: vi.fn(() => null), acquire: vi.fn(() => vi.fn()), refresh: vi.fn(),
    invalidate: vi.fn(), scheduleReprobe: vi.fn(), noteGenerated: vi.fn(), reconcile: vi.fn(),
  }),
}));
vi.mock('@/composables/useLoadedNodeStatus', () => ({
  useLoadedNodeStatus: () => ({ view: vi.fn(() => null), recheck: vi.fn() }),
}));

const ROOM: FlatRow = { id: 'pbs:9001', refno: '24381_35842', name: 'R512', type: 'FRMW', depth: 3, hasChildren: true };

async function mountRow(extra: Record<string, unknown> = {}) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp(ModelTreeRow, { row: ROOM, index: 0, expanded: false, selected: false, checkState: 'checked', ...extra });
  app.mount(host);
  await nextTick();
  return { host, unmount: () => { app.unmount(); host.remove(); } };
}

describe('ModelTreeRow 的 tag / trailing / indent', () => {
  it('不传：不画小标和行尾字，每层缩进 20px', async () => {
    const { host, unmount } = await mountRow();
    try {
      expect(host.querySelector('[data-testid="model-tree-tag"]')).toBeNull();
      expect(host.querySelector('[data-testid="model-tree-trailing"]')).toBeNull();
      const guides = Array.from(host.querySelectorAll<HTMLElement>('[data-testid="model-tree-indent"]'));
      expect(guides.map((guide) => guide.style.width)).toEqual(['20px', '20px', '20px']);
    } finally {
      unmount();
    }
  });

  it('传了：名字后画小标，眼睛前画行尾字，缩进照给的像素', async () => {
    const { host, unmount } = await mountRow({ tag: '房间', trailing: '构件 485', indent: 14 });
    try {
      expect(host.querySelector('[data-testid="model-tree-tag"]')?.textContent?.trim()).toBe('房间');
      const trailing = host.querySelector('[data-testid="model-tree-trailing"]');
      expect(trailing?.textContent?.trim()).toBe('构件 485');
      expect(trailing?.nextElementSibling?.getAttribute('data-testid')).toBe('model-tree-eye');
      const guides = Array.from(host.querySelectorAll<HTMLElement>('[data-testid="model-tree-indent"]'));
      expect(guides.map((guide) => guide.style.width)).toEqual(['14px', '14px', '14px']);
    } finally {
      unmount();
    }
  });
});
