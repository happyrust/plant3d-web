import { describe, expect, it } from 'vitest';
import { createApp, h, nextTick } from 'vue';

import WorkflowTimeline from './WorkflowTimeline.vue';

import type { TimelineStep } from './WorkflowTimeline.vue';

function renderTimeline(history: TimelineStep[]) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({ render: () => h(WorkflowTimeline, { currentNode: 'pz', history }) });
  app.mount(host);
  return {
    text: () => (host.textContent ?? '').replace(/\s+/g, ' '),
    unmount: () => {
      app.unmount();
      host.remove();
    },
  };
}

describe('WorkflowTimeline', () => {
  it('校对、审核节点上的 approve 显示「同意」，只有批准节点上的才显示「批准」', async () => {
    const mounted = renderTimeline([
      { node: 'sj', action: 'submit', operatorId: 'SJ', operatorName: '设计甲', timestamp: 1 },
      { node: 'jd', action: 'approve', operatorId: 'JH', operatorName: '校对甲', timestamp: 2 },
      { node: 'sh', action: 'approve', operatorId: 'SH', operatorName: '审核甲', timestamp: 3 },
      { node: 'pz', action: 'approve', operatorId: 'PZ', operatorName: '批准甲', timestamp: 4 },
    ]);
    await nextTick();

    expect(mounted.text()).toContain('校对 · 同意');
    expect(mounted.text()).toContain('审核 · 同意');
    expect(mounted.text()).toContain('批准 · 批准');
    expect(mounted.text()).not.toContain('校对 · 批准');
    expect(mounted.text()).not.toContain('审核 · 批准');

    mounted.unmount();
  });
});
