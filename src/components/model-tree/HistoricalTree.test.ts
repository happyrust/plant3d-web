import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, shallowRef, type App } from 'vue';

import HistoricalTree from './HistoricalTree.vue';

import type { HistoryTreeFrame } from '@/composables/historyTreeFrame';
import type { HistoryTree, ModelVersionSource } from '@/model-source/ports';

const mocks = vi.hoisted(() => ({ select: vi.fn(), clear: vi.fn() }));
vi.mock('@/composables/useSelectionStore', () => ({
  useSelectionStore: () => ({
    selectedRefno: { value: null }, selectedVersionPin: { value: null },
    setSelectedRefnoAtVersion: mocks.select, clearSelection: mocks.clear,
  }),
}));
vi.mock('@/model-source', () => ({ modelVersionAttributesToUiAttr: vi.fn() }));

const node = { refno: '1_1', name: '/SITE', noun: 'SITE', parent: null, unit: null };
const child = { refno: '1_2', name: '/COLUMN', noun: 'BOX', parent: '1_1', unit: '1_9' };
const tree = (sesno: number, include = true): HistoryTree => ({
  dbnum: 1, refno: '1_1', sesno, previous: sesno - 1, revision: 'rev',
  nodes: include ? [node, child] : [node],
  changes: [{ ...child, kind: include ? 'entered' : 'left', beforeOwner: '1_1', afterOwner: '1_8' }],
});

let app: App | undefined;
const root = document.createElement('div');
afterEach(() => { app?.unmount(); app = undefined; vi.clearAllMocks(); });
async function tick() {
  await Promise.resolve();
  await nextTick();
  await nextTick();
}
function start(historyTree: ModelVersionSource['historyTree'], diff = vi.fn()) {
  const source = { historyTree, attributeDiff: diff } as unknown as ModelVersionSource;
  const frame = (sesno: number): HistoryTreeFrame => ({
    source, pause: vi.fn(),
    manifest: { dbnum: 1, refno: '1_1', sesno, sessionTime: null, revision: 'rev', exists: true,
      user: '', comment: '', confirmThreshold: 20, units: [] },
  });
  const shown = shallowRef(frame(10));
  app = createApp({ setup: () => () => h(HistoricalTree, { frame: shown.value }) });
  app.mount(root);
  return { next: (s: number) => { shown.value = frame(s); }, shown };
}
const click = (id: string) => root.querySelector<HTMLButtonElement>('[data-testid="' + id + '"]')!.click();

describe('历史模型树', () => {
  it('切换显示帧时取消旧请求，迟到结果不能覆盖新层级', async () => {
    let finish!: (v: HistoryTree) => void;
    const pending = new Promise<HistoryTree>(resolve => { finish = resolve; });
    const api = vi.fn().mockReturnValueOnce(pending).mockResolvedValueOnce(tree(12, false));
    const { next } = start(api);
    next(12);
    await tick();
    expect(api.mock.calls[0]![1].aborted).toBe(true);
    finish(tree(10));
    await tick();
    expect(root.querySelector('[data-loaded="12"]')).not.toBeNull();
    expect(root.textContent).not.toContain('/COLUMN');
    click('tree-changes');
    await tick();
    expect(root.textContent).toContain('迁出');
    expect(root.textContent).toContain('/COLUMN');
  });

  it('从新会话倒拖时，属性比较仍读取该帧的前一次数据库保存', async () => {
    const diff = vi.fn().mockResolvedValue({ dbnum: 1, refno: '1_2', a: 7, b: 8, changedCount: 1,
      changes: [{ name: 'POS', before: 'E 0', after: 'E 5' }] });
    const { next, shown } = start(async req => tree(req.sesno), diff);
    await tick();
    next(8);
    await tick();
    click('tree-changes');
    await tick();
    click('history-change-1_2');
    await tick();
    expect(diff).toHaveBeenCalledWith(1, '1_2', 7, 8, expect.anything());
    expect(root.textContent).toContain('E 0');
    expect(root.textContent).toContain('E 5');
    expect(mocks.select).toHaveBeenCalledWith('1_2', expect.objectContaining({ sesno: 8, dbnum: 1 }));
    expect(shown.value.pause).toHaveBeenCalled();
  });

  it('按仅属性筛选，不把切换会话前的异步明细挂到下一帧', async () => {
    let finish!: (v: object) => void;
    const diff = vi.fn().mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const { next } = start(async req => ({
      ...tree(req.sesno),
      changes: [
        { ...child, kind: 'metadata', beforeOwner: node.refno, afterOwner: node.refno },
        { ...node, kind: 'modified', beforeOwner: null, afterOwner: null },
      ],
    }), diff);
    await tick();
    click('tree-changes');
    await tick();
    const checkbox = root.querySelector<HTMLInputElement>('[data-testid="history-metadata-only"]')!;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    await tick();
    expect(root.querySelector('[data-testid="history-change-1_1"]')).toBeNull();
    click('history-change-1_2');
    await tick();
    expect(diff.mock.calls[0]![4].manifestRevision).toBe('rev');
    next(11);
    await tick();
    expect(diff.mock.calls[0]![4].signal.aborted).toBe(true);
    finish({ dbnum: 1, refno: child.refno, a: 9, b: 10, changes: [{ name: 'OLD_VALUE' }] });
    await tick();
    expect(root.querySelector('[data-testid="history-change-detail"]')).toBeNull();
    expect(root.textContent).not.toContain('OLD_VALUE');
  });

  it('错版时不渲染最新模型树或之前的属性，重试读取当前帧', async () => {
    const api = vi.fn().mockResolvedValueOnce(tree(9)).mockResolvedValueOnce(tree(10));
    start(api);
    await tick();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('不一致');
    expect(root.textContent).not.toContain('/COLUMN');
    root.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
    await tick();
    expect(root.textContent).toContain('/COLUMN');
  });
});

describe('历史树延迟展开', () => {
  it('只取目标父级的子节点，换帧后忽略旧响应', async () => {
    let deliver!: (rows: HistoryTree['nodes']) => void;
    const first = { ...node, hasChildren: true };
    const branch = { ...child, hasChildren: true };
    const late = { ...child, refno: '1_3', parent: child.refno, name: 'late' };
    const load = vi.fn().mockImplementation((_req, parent) => parent === node.refno
      ? Promise.resolve([branch]) : new Promise(resolve => { deliver = resolve; }));
    const { shown, next } = start(async req => req.sesno === 10
      ? { ...tree(10), nodes: [first, branch], totalNodes: 9000, changes: [] }
      : { ...tree(11, false), changes: [] });
    shown.value.source.historyChildren = load;
    await tick();
    const toggle = root.querySelector<HTMLButtonElement>('[data-testid="history-node-1_2"] .toggle')!;
    if (toggle.getAttribute('aria-expanded') === 'true') toggle.click();
    await tick();
    toggle.click();
    await tick();
    expect(load).toHaveBeenCalledWith(expect.objectContaining({ revision: 'rev', sesno: 10 }), '1_2', expect.anything());
    next(11);
    await tick();
    expect(load.mock.calls.at(-1)?.[2].aborted).toBe(true);
    deliver([late]);
    await tick();
    expect(root.textContent).not.toContain('late');
    expect(root.querySelector('[data-testid="history-tree"]')?.getAttribute('data-loaded')).toBe('11');
  });
});
it('层级预览可展开和查看属性，不提前标为已显示', async () => {
  const top = { ...node, hasChildren: true };
  const section = { ...child, hasChildren: true };
  const deeper = { ...child, refno: '1_3', parent: child.refno, name: 'deeper' };
  const { shown } = start(() => new Promise<HistoryTree>(() => {}));
  const level = vi.fn().mockResolvedValue({ ...tree(10), preview: true, nodes: [top, deeper], changes: [] });
  shown.value = { ...shown.value, source: { ...shown.value.source, historyLevel: level },
    tree: { ...tree(10), preview: true, nodes: [top, section], changes: [] } };
  await tick();
  const panel = root.querySelector('[data-testid="history-tree"]')!;
  expect(panel.getAttribute('data-preview')).toBe('10');
  expect(panel.hasAttribute('data-loaded')).toBe(false);
  expect(root.querySelector<HTMLButtonElement>('[data-testid="tree-changes"]')!.disabled).toBe(true);
  root.querySelector<HTMLButtonElement>('[data-testid="history-node-1_2"] .toggle')!.click();
  await tick();
  expect(level).toHaveBeenCalledWith(expect.objectContaining({ parentRefno: '1_2', revision: 'rev', sesno: 10 }), expect.anything());
  click('history-select-1_3');
  expect(mocks.select).toHaveBeenCalledWith('1_3', expect.objectContaining({ sesno: 10, manifestRevision: 'rev' }));
  shown.value = { ...shown.value, tree: tree(10) };
  await tick();
  expect(panel.getAttribute('data-loaded')).toBe('10');
  expect(panel.hasAttribute('data-preview')).toBe(false);
});
