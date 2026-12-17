import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';

import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';

import PropertiesPanel from './PropertiesPanel.vue';

import { setGlobalSelectedDeletedRefno, setGlobalSelectedRefno } from '@/composables/useSelectionStore';
import { MODEL_VERSION_INSPECT_EVENT, takePendingModelVersionInspect } from '@/utils/modelUnitVersionCompare';

// -----------------------------------------------------------------------------------------------
// 属性面板标题栏「历史」（ADR 0066 入口之三）：选中谁查谁——发「查看历史版本」请求（事件 + 待认领的一笔），
// 再把「节点版本」面板拉起来。没选中就没有这颗按钮；已删除的幽灵行也能查。
// -----------------------------------------------------------------------------------------------

const { uiAttr, ancestors, ensurePanelAndActivate } = vi.hoisted(() => ({
  uiAttr: vi.fn<(refno: string) => Promise<unknown>>(),
  ancestors: vi.fn<(refno: string) => Promise<unknown>>(),
  ensurePanelAndActivate: vi.fn<(panelId: string) => void>(),
}));

vi.mock('@/model-source', () => ({
  getModelSource: () => ({ attributes: { uiAttr }, tree: { ancestors } }),
}));

vi.mock('@/composables/useDockApi', () => ({
  ensurePanelAndActivate,
}));

const REFNO = '24384_23262';
const DELETED = '24384_26481';

async function flushUi(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    await nextTick();
  }
}

function mountPanel(): { host: HTMLElement; app: App } {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp(PropertiesPanel);
  app.use(VueQueryPlugin, {
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } }),
  });
  app.mount(host);
  return { host, app };
}

const historyButton = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('[data-testid="properties-history"]');

describe('PropertiesPanel 标题栏「历史」', () => {
  let mounted: { host: HTMLElement; app: App } | null = null;

  beforeEach(() => {
    uiAttr.mockReset();
    uiAttr.mockResolvedValue({ success: true, attrs: { NAME: `/N-${REFNO}`, TYPE: 'FTUB' }, full_name: `/N-${REFNO}` });
    ensurePanelAndActivate.mockReset();
    setGlobalSelectedRefno(null);
    takePendingModelVersionInspect();
  });

  afterEach(() => {
    mounted?.app.unmount();
    mounted = null;
    document.body.innerHTML = '';
    setGlobalSelectedRefno(null);
    takePendingModelVersionInspect();
  });

  it('没选中时没有按钮；选中后点「历史」= 发查看请求 + 拉起节点版本面板', async () => {
    mounted = mountPanel();
    const { host } = mounted;
    expect(historyButton(host)).toBeNull();

    setGlobalSelectedRefno(REFNO);
    await flushUi();
    // 等动态加载的数据源查询完成，避免上一个用例的请求落入下一个用例的已重置 mock。
    await vi.waitFor(() => expect(host.textContent).toContain(`/N-${REFNO}`));
    const button = historyButton(host);
    expect(button).not.toBeNull();
    expect(button!.title).toContain(REFNO);

    const seen: string[] = [];
    const listener = (event: Event) => {
      seen.push((event as CustomEvent<{ refno: string }>).detail.refno);
    };
    window.addEventListener(MODEL_VERSION_INSPECT_EVENT, listener);
    try {
      button!.click();
    } finally {
      window.removeEventListener(MODEL_VERSION_INSPECT_EVENT, listener);
    }
    // 事件给已经开着的面板；待认领的那一笔给刚被拉起来的面板
    expect(seen).toEqual([REFNO]);
    expect(takePendingModelVersionInspect()).toBe(REFNO);
    expect(ensurePanelAndActivate).toHaveBeenCalledTimes(1);
    expect(ensurePanelAndActivate).toHaveBeenCalledWith('modelVersionCompare');
  });

  it('显示中文属性，支持按中文、原字段和原值筛选，保留自定义属性', async () => {
    uiAttr.mockResolvedValue({
      success: true,
      attrs: {
        NAME: '/A', LOCK: 'False', BUIL: true, ':NAME': 'True', POS: 'E 12 N 8', REFNO: '1_2',
        HEIG: 0, WIDT: 64, TYPE: 'EQUI', ':TYPE': 'EQUI', UNKNOWN: '原始文本',
      },
    });
    mounted = mountPanel();
    const { host } = mounted;
    setGlobalSelectedRefno(REFNO);
    await flushUi();
    const row = (key: string) => host.querySelector(`[data-attr-key="${key}"]`);
    await vi.waitFor(() => expect(row('LOCK')).not.toBeNull());
    expect(row('LOCK')?.querySelector('th')?.title).toBe('LOCK');
    expect(row('LOCK')?.textContent).toContain('已锁定否');
    expect(row('BUIL')?.textContent).toContain('已建造是');
    expect(row('NAME')?.textContent).toContain('名称/A');
    expect(row(':NAME')?.textContent).toContain(':NAMETrue');
    expect(row('POS')?.textContent).toContain('位置E 12 N 8');
    expect(row('TYPE')?.textContent).toContain('类型设备');
    expect(row('TYPE')?.querySelector('td')?.title).toContain('EQUI');
    expect(row(':TYPE')?.textContent).toContain(':TYPEEQUI');
    expect(row('HEIG')?.textContent).toContain('高度0');
    expect(row('WIDT')?.textContent).toContain('宽度64');
    expect(row('UNKNOWN')?.textContent).toContain('UNKNOWN原始文本');
    expect(row('REFNO')?.textContent).toContain('构件编号=1/2');
    const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    for (const term of ['锁定', 'lock', '否', 'False']) {
      input.value = term;
      input.dispatchEvent(new Event('input'));
      await nextTick();
      expect(row('LOCK')).not.toBeNull();
      expect(row('NAME')).toBeNull();
    }
  });

  it('已删除的幽灵行也能查历史（它的历史正是要看的东西）', async () => {
    mounted = mountPanel();
    const { host } = mounted;

    setGlobalSelectedDeletedRefno(DELETED);
    await flushUi();
    expect(host.querySelector('[data-testid="properties-deleted-notice"]')).not.toBeNull();
    expect(uiAttr).not.toHaveBeenCalled();

    const button = historyButton(host);
    expect(button).not.toBeNull();
    button!.click();
    expect(takePendingModelVersionInspect()).toBe(DELETED);
    expect(ensurePanelAndActivate).toHaveBeenCalledWith('modelVersionCompare');
  });
});

describe('PropertiesPanel「所属分组」', () => {
  let mounted: { host: HTMLElement; app: App } | null = null;

  beforeEach(() => {
    uiAttr.mockReset();
    uiAttr.mockResolvedValue({ success: true, attrs: { NAME: `/N-${REFNO}`, TYPE: 'FTUB' }, full_name: `/N-${REFNO}` });
    ancestors.mockReset();
    setGlobalSelectedRefno(null);
  });

  afterEach(() => {
    mounted?.app.unmount();
    mounted = null;
    document.body.innerHTML = '';
    setGlobalSelectedRefno(null);
  });

  it('列出收录选中构件（或它的祖先）的分组：有名字显示名字，没名字显示类型 + 参考号', async () => {
    ancestors.mockResolvedValue({
      success: true,
      refnos: [REFNO, '24384_100', 'gm-root:P:M'],
      secondary_parents: [
        { member: REFNO, group: '2013286748_11', group_noun: 'GPSET', group_name: '/HVAC-GROUP', via: '2013286748_12' },
        { member: '24384_100', group: '2013286748_20', group_noun: 'GPSET', group_name: null, via: '2013286748_21' },
      ],
    });
    mounted = mountPanel();
    const { host } = mounted;

    setGlobalSelectedRefno(REFNO);
    await flushUi();
    await vi.waitFor(() => expect(host.textContent).toContain('所属分组'));
    expect(ancestors).toHaveBeenCalledWith(REFNO);
    expect(host.textContent).toContain('/HVAC-GROUP');
    expect(host.textContent).toContain('GPITEM 2013286748/12');
    expect(host.textContent).toContain('GPSET 2013286748/20');
    expect(host.textContent).toContain('经祖先 24384/100');
  });

  it('服务端不给 secondary_parents 不出这一组；已删除的幽灵行不查', async () => {
    ancestors.mockResolvedValue({ success: true, refnos: [REFNO] });
    mounted = mountPanel();
    const { host } = mounted;

    setGlobalSelectedRefno(REFNO);
    await flushUi();
    await vi.waitFor(() => expect(host.textContent).toContain(`/N-${REFNO}`));
    expect(ancestors).toHaveBeenCalledTimes(1);
    expect(host.textContent).not.toContain('所属分组');

    setGlobalSelectedDeletedRefno(DELETED);
    await flushUi();
    expect(ancestors).toHaveBeenCalledTimes(1);
  });
});
