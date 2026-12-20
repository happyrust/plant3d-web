import { expect, it, vi } from 'vitest';
import { createApp, h, nextTick, shallowRef } from 'vue';

import DimensionVisibility from './DimensionVisibility.vue';
import MbdKindFilter from './MbdKindFilter.vue';

import { ExternalDimensionRegistry } from '@/dimension';

const mock = vi.hoisted(() => ({ viewer: {} as Record<string, unknown> }));
vi.mock('@/composables/useViewerContext', () => ({ useViewerContext: () => mock.viewer }));

it('两个面板共享总开关和分类，重建视口后解除旧订阅', async () => {
  const first = new ExternalDimensionRegistry();
  const system = shallowRef({ externalRegistry: first });
  mock.viewer = { dimensionSystem: system };
  const host = document.createElement('div');
  const original = location.href;
  const app = createApp({ render: () => h('div', [
    h(DimensionVisibility), h(MbdKindFilter), h(DimensionVisibility), h(MbdKindFilter),
  ]) });
  document.body.append(host);
  app.mount(host);
  const checks = (selector: string) => Array.from(host.querySelectorAll<HTMLInputElement>(selector));
  const mbd = checks('[data-testid="show-mbd"]');
  const rows = checks('[data-testid="show-pipe-row"]');
  const lengths = checks('[data-mbd-kind="linear_dim"]');
  const values = (inputs: HTMLInputElement[]) => inputs.map(input => input.checked);
  try {
    expect(values(rows)).toEqual([true, true]);
    lengths[0]!.click();
    await nextTick();
    expect(values(lengths)).toEqual([false, false]);
    mbd[1]!.click();
    await nextTick();
    expect(values(mbd)).toEqual([false, false]);
    expect(values(rows)).toEqual([true, true]);
    rows[0]!.click();
    mbd[0]!.click();
    await nextTick();
    expect(values(rows)).toEqual([false, false]);
    expect(values(mbd)).toEqual([true, true]);
    expect(values(lengths)).toEqual([false, false]);
    system.value = { externalRegistry: new ExternalDimensionRegistry() };
    await nextTick();
    first.setLayerVisible('mbd', false);
    await nextTick();
    expect(values(rows)).toEqual([true, true]);
    expect(values(mbd)).toEqual([true, true]);
  } finally {
    app.unmount();
    host.remove();
    window.history.replaceState({}, '', original);
  }
});
