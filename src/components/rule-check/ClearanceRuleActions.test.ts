import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';

import { Matrix4 } from 'three';

import ClearanceRuleActions from './ClearanceRuleActions.vue';

import type { ClearanceReading } from '@/utils/ruleCheckClearance';

import { resetRuleCheckStore, useRuleCheck } from '@/composables/useRuleCheck';
import { __resetGenModelV1ServiceLifecycleForTests, observeGenModelV1Health } from '@/model-source/genModelV1/serviceLifecycle';

const api = vi.hoisted(() => ({
  pack: vi.fn(), catalog: vi.fn(), command: vi.fn(), shot: vi.fn(), add: vi.fn(), blocked: vi.fn(),
  ctx: {} as Record<string, unknown>,
}));
vi.mock('@/api/ruleCheckRuns', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/ruleCheckRuns')>(), readProjectRulePack: api.pack,
}));
vi.mock('@/api/ruleCheckApi', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/ruleCheckApi')>(), fetchAllRuleCatalogs: api.catalog,
}));
vi.mock('@/ribbon/commandBus', () => ({ emitCommand: api.command }));
vi.mock('@/composables/useScreenshot', () => ({ useScreenshot: () => ({ captureToBlob: api.shot }) }));
vi.mock('@/composables/useViewerContext', () => ({ useViewerContext: () => api.ctx }));
vi.mock('@/components/review/embedRoleLanding', () => ({
  isExternalSjFormFocusedMode: api.blocked, readPersistedEmbedModeParams: () => null,
}));
vi.mock('@/composables/useAnnotationDraftScopeSync', async () => ({
  reviewPersistenceScope: (await import('vue')).shallowRef(null),
}));

const reading = (): ClearanceReading => ({
  source: '12/1', target: '12_2', label: '管间净距', basis: 'trial', measuredMm: 65, pointMm: [1000, 2000, 3000], ruleIds: ['layout-005'],
});
const row = { id: 'layout-005', title: '管间净距', discipline: '布置', engine: 'spatial', unit: 'mm', thresholdMm: 50, requirement: '≥50mm' };
const scope = ref(0);
let input = ref(reading());
let host: HTMLElement;
let app: ReturnType<typeof createApp>;

async function click(label: string) {
  const button = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === label);
  if (!button) throw new Error('缺少按钮 ' + label);
  button.click();
  for (let i = 0; i < 8; i++) await nextTick();
}

beforeEach(() => {
  vi.resetAllMocks();
  resetRuleCheckStore();
  __resetGenModelV1ServiceLifecycleForTests();
  input = ref(reading());
  api.catalog.mockResolvedValue({ rules: [row], warnings: [] });
  api.pack.mockResolvedValue({ project: 'AMS', revision: 3, checksum: 'abc', active: true,
    overrides: { 'layout-005': { threshold_mm: 75 } } });
  api.ctx.viewerRef = ref({ __dtxLayer: { getGlobalModelMatrix: () => new Matrix4().makeScale(0.001, 0.001, 0.001) } });
  api.ctx.store = { value: { addAnnotation: api.add, annotations: { value: [] }, annotationDraftScope: scope } };
  api.ctx.modelUnitCompareActive = ref(false);
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp({ render: () => h(ClearanceRuleActions, { ...input.value, ruleIds: [...input.value.ruleIds!] }) });
  app.mount(host);
});

afterEach(() => {
  app.unmount();
  host.remove();
  resetRuleCheckStore();
  __resetGenModelV1ServiceLifecycleForTests();
});

describe('从净距记录进入校验或创建草稿', () => {
  it('按需查询项目要求，传递只读参考并预选规则，不直接运行', async () => {
    expect(api.pack).not.toHaveBeenCalled();
    await click('对照规范');
    expect(host.textContent).toContain('项目规则 v3 · ≥ 75 mm · 低于阈值 10 mm');
    expect(host.textContent).toContain('手填试算');
    expect(host.textContent).not.toContain('通过');
    await click('打开规范校验');
    const { state } = useRuleCheck();
    expect(state.selectedRuleIds).toEqual(['layout-005']);
    expect(state.mode).toBe('quick');
    expect(state.running).toBe(false);
    expect(state.request).toBeNull();
    expect(state.clearance?.source).toBe('12/1');
    expect(api.command).toHaveBeenCalledWith('panel.ruleCheck');
  });

  it('没有项目规则包时只显示内置参考，旧请求不得写回新测量', async () => {
    api.pack.mockRejectedValueOnce(new Error('unavailable'));
    await click('对照规范');
    expect(host.textContent).toContain('内置参考');
    await click('收起规则');
    let finish!: (value: unknown) => void;
    api.pack.mockReturnValueOnce(new Promise(done => { finish = done; }));
    await click('对照规范');
    input.value.target = '12_7';
    await nextTick();
    finish({ revision: 47, active: true, checksum: 'abc', overrides: {} });
    await nextTick();
    expect(host.textContent).toBe('对照规范');
    await click('对照规范');
    expect(host.textContent).toContain('项目规则 v3');
  });

  it('把两个问题构件与唯一锚点写入本机草稿，保留设计测点和试算身份', async () => {
    api.shot.mockResolvedValue(null);
    await click('对照规范');
    await click('创建本机批注草稿');
    expect(api.add).toHaveBeenCalledTimes(1);
    const draft = api.add.mock.calls[0]![0];
    expect(draft.refnos).toEqual(['12_1', '12_2']);
    expect(draft.worldPos).toEqual([1, 2, 3]);
    expect(draft.bindings.map(({ role, refno }: { role: string; refno: string }) => [role, refno]))
      .toEqual([['anchor', '12_1'], ['member', '12_1'], ['member', '12_2']]);
    expect(draft.description).toContain('手填试算');
    expect(draft.description).toContain('1000 / 2000 / 3000');
    expect(api.command).not.toHaveBeenCalled();
  });

  it('换任务或服务后不会向新上下文写入旧截图', async () => {
    for (const change of ['scope', 'service']) {
      let finish!: (value: null) => void;
      api.shot.mockReturnValueOnce(new Promise(done => { finish = done; }));
      await click('对照规范');
      await click('创建本机批注草稿');
      if (change === 'scope') scope.value++;
      else {
        observeGenModelV1Health({ started_at: 'A' } as Parameters<typeof observeGenModelV1Health>[0], '/gm');
        observeGenModelV1Health({ started_at: 'B' } as Parameters<typeof observeGenModelV1Health>[0], '/gm');
      }
      finish(null);
      await nextTick();
      await nextTick();
      expect(api.add).not.toHaveBeenCalled();
      if (change === 'scope') await click('收起规则');
    }
  });

  it('外部设计处理单和历史版本对比不创建新证据', async () => {
    await click('对照规范');
    api.blocked.mockReturnValueOnce(true);
    await click('创建本机批注草稿');
    (api.ctx.modelUnitCompareActive as { value: boolean }).value = true;
    await click('创建本机批注草稿');
    expect(api.shot).not.toHaveBeenCalled();
    expect(api.add).not.toHaveBeenCalled();
  });
});
