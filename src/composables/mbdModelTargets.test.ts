import { afterEach, describe, expect, it, vi } from 'vitest';
import { effectScope, reactive, shallowRef } from 'vue';

import {
  activeMbdRefnos, hasMbdModelRoots, modelMbdRefnos, useMbdModelTargets,
} from './mbdModelTargets';

import type { CheckState } from './useModelTree';

const scopes: ReturnType<typeof effectScope>[] = [];
afterEach(() => { for (const scope of scopes.splice(0)) scope.stop(); });

function pending() {
  let resolve!: (children: string[]) => void;
  const promise = new Promise<string[]>(done => { resolve = done; });
  return { resolve, promise };
}

function mount(search = '', fetch = async (_id: string, _signal: AbortSignal): Promise<string[]> => []) {
  const loaded = reactive<{ refno: string; loaded: boolean; loadedAt?: number }[]>([]);
  const nodes: Record<string, { type: string; childrenIds: string[] }> = reactive({});
  const states = reactive(new Map<string, CheckState>());
  const complete = reactive(new Set<string>());
  const branches = vi.fn(fetch);
  const onError = vi.fn();
  const scope = effectScope();
  const tree = shallowRef({
    nodesById: shallowRef(nodes),
    getCheckState: (id: string): CheckState => states.get(id) ?? 'checked',
    hasCompleteChildren: (id: string) => complete.has(id),
  });
  const sync = scope.run(() => useMbdModelTargets({
    tree: () => tree.value, loaded: () => loaded, branches, onError,
  }, search))!;
  scopes.push(scope);
  function add(id: string, type: string, childrenIds: string[] = [], visible = true) {
    nodes[id] = { type, childrenIds };
    loaded.push({ refno: id, loaded: visible });
  }
  return { ...sync, scope, loaded, add, nodes, complete, states, branches, onError };
}

describe('跟随已显示的模型', () => {
  it('跟随已显示的九类主体，不递归枚举容器及附属件', () => {
    const host = mount();
    const types = ['EQUI', 'SUPPO', 'STRU', 'REST', 'STWALL', 'GWALL', 'WALL', 'FLOOR', 'BRAN'];
    types.forEach((type,i) => host.add('2_' + i, type));
    host.add('2_9','SITE');
    host.add('2_10','PANE');
    host.states.set('2_4', 'unchecked');
    expect(host.active.value).toBe('2_0,2_1,2_2,2_3,2_5,2_6,2_7,2_8');
    expect(host.branches).not.toHaveBeenCalled();
  });

  it('跟随已装支管，保留直装顺序，模型树显隐与面板使用同一清单', () => {
    const url = '?show_refno=3/1,2_2';
    const host = mount(url);
    host.add('3_1', 'BRAN');
    host.add('3_3', 'BRAN');
    host.add('3_4', 'BRAN', [], false);
    for (const kind of ['SITE', 'ZONE', 'NOZZ', 'VALV']) host.add(kind, kind);
    expect(host.active.value).toBe('3_1,2_2,3_3');
    expect(activeMbdRefnos(url)).toEqual(['3_1', '2_2', '3_3']);
    host.states.set('3_1', 'unchecked');
    host.loaded[2]!.loaded = true;
    expect(modelMbdRefnos(url)).toEqual(['2_2', '3_3', '3_4']);
    host.states.set('3_1', 'indeterminate');
    host.loaded.splice(1, 2);
    expect(host.active.value).toBe('3_1,2_2');
    expect(host.branches).not.toHaveBeenCalled();
    expect(modelMbdRefnos('?show_refno=1/1')).toEqual(['1_1']);
    host.scope.stop();
    expect(hasMbdModelRoots('')).toBe(false);
  });

  it('只使用完整的 PIPE 子层，排除非支管并过滤逐段隐藏', async () => {
    const host = mount('', async () => ['1/1', '1_2', '1_1', '1_0']);
    host.nodes['1_1'] = { type: 'BRAN', childrenIds: [] };
    host.add('1_0', 'PIPE', ['1_1']);
    await vi.waitFor(() => expect(host.active.value).toBe('1_1,1_2'));
    host.add('1_2', 'BRAN');
    host.add('1_3', 'ATTA');
    host.nodes['1_0']!.childrenIds = ['1_2', '1_3', '1_1'];
    host.complete.add('1_0');
    expect(host.active.value).toBe('1_2,1_1');
    host.states.set('1_2', 'unchecked');
    expect(host.active.value).toBe('1_1');
    host.states.set('1_0', 'unchecked');
    expect(host.active.value).toBe('');
    host.states.set('1_0', 'checked');
    expect(host.active.value).toBe('1_1');
    expect(host.branches).toHaveBeenCalledTimes(1);
  });

  it.each(['?mbd_auto=0', '?mbd_refno=', '?mbd_refno=5_6'])('手动或停用时不查成员，恢复跟随后再装载 %s', async search => {
    const host = mount(search, async () => ['2_3']);
    host.add('2_2', 'PIPE');
    expect(hasMbdModelRoots(search)).toBe(true);
    expect(host.discoverPipes(['2_2'])).toBe(false);
    expect(host.branches).not.toHaveBeenCalled();
    expect(host.active.value).toBe(search.endsWith('5_6') ? '5_6' : '');
    host.setLocation('');
    await vi.waitFor(() => expect(host.active.value).toBe('2_3'));
    host.setLocation(search);
    expect(activeMbdRefnos(search)).toEqual(search.endsWith('5_6') ? ['5_6'] : []);
  });

  it('未知直装管线在 422 后才取一级，离开再回到同号不接受旧结果', async () => {
    const past = pending();
    const url = '?show_refno=4/1,4/2';
    const host = mount(url, async () => ['4_5', '4_2']);
    host.branches.mockReturnValueOnce(past.promise);
    expect(host.branches).not.toHaveBeenCalled();
    expect(host.discoverPipes(['4_9'])).toBe(false);
    expect(host.discoverPipes(['4_1'])).toBe(true);
    expect(host.active.value).toBe('4_2');
    host.setLocation('?show_refno=5_1');
    expect(host.active.value).toBe('5_1');
    host.setLocation(url);
    expect(host.active.value).toBe('4_1,4_2');
    expect(host.discoverPipes(['4_1'])).toBe(true);
    await vi.waitFor(() => expect(host.active.value).toBe('4_5,4_2'));
    past.resolve(['4_4']);
    await past.promise;
    expect(host.active.value).toBe('4_5,4_2');
    expect(host.discoverPipes(['4_1'])).toBe(false);
    host.reset();
    expect(host.active.value).toBe('4_1,4_2');
  });

  it('查失败可以重试，取最新与换代重新枚举，不把空管线当成支管', async () => {
    const host = mount('', async () => ['3_1']);
    const error = new Error('busy');
    host.branches.mockRejectedValueOnce(error);
    host.add('1_0', 'PIPE');
    await vi.waitFor(() => expect(host.onError).toHaveBeenCalledWith('1_0', error));
    expect(host.active.value).toBe('');
    host.setLocation('');
    await vi.waitFor(() => expect(host.active.value).toBe('3_1'));
    host.branches.mockResolvedValueOnce([]);
    await host.refresh();
    expect(host.active.value).toBe('');
    expect(host.onError).toHaveBeenCalledWith('1_0', null);
    host.reset();
    await vi.waitFor(() => expect(host.active.value).toBe('3_1'));
    host.branches.mockResolvedValueOnce(['3_2']);
    host.loaded[0]!.loadedAt = 5;
    await vi.waitFor(() => expect(host.active.value).toBe('3_2'));
  });

  it('多根同时装入时限制并发，按装载顺序合并，卸载后不再发布', async () => {
    const gate = pending();
    const host = mount('', async id => {
      await gate.promise;
      return [id + '1'];
    });
    for (let i = 1; i <= 9; i++) host.add('5_' + i, 'PIPE');
    expect(host.branches).toHaveBeenCalledTimes(4);
    gate.resolve([]);
    await vi.waitFor(() => expect(host.active.value).toBe('5_11,5_21,5_31,5_41,5_51,5_61,5_71,5_81,5_91'));
    expect(host.branches).toHaveBeenCalledTimes(9);
    const wait = pending();
    host.branches.mockReturnValueOnce(wait.promise);
    host.add('6_1', 'PIPE');
    host.scope.stop();
    wait.resolve([]);
    await wait.promise;
    expect(host.onError).not.toHaveBeenCalled();
    expect(activeMbdRefnos('')).toEqual([]);
  });

  it('新管线不会被已移除的四个慢请求堵住，停用与卸载也中止在途读取', async () => {
    const signals: AbortSignal[] = [];
    const host = mount('', async (id, signal) => {
      if (id === '8_5') return ['8_51'];
      signals.push(signal);
      return new Promise<string[]>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });
    for (let i = 1; i <= 5; i++) host.add('8_' + i, 'PIPE');
    expect(host.branches).toHaveBeenCalledTimes(4);
    host.states.set('8_1', 'unchecked');
    expect(signals[0]?.aborted).toBe(true);
    await vi.waitFor(() => expect(host.active.value).toBe('8_51'));
    host.setLocation('?mbd_auto=0');
    expect(signals.every(signal => signal.aborted)).toBe(true);
    host.setLocation('');
    await vi.waitFor(() => expect(signals.length).toBe(7));
    host.scope.stop();
    expect(signals.every(signal => signal.aborted)).toBe(true);
    expect(host.onError).not.toHaveBeenCalled();
  });

  it('取最新等到旧批占用的并发位释放并且新队列全部读完', async () => {
    const old = pending();
    const last = pending();
    let round = 0;
    const host = mount('', async id => !round ? old.promise : id === '1_9' ? last.promise : [id + '2']);
    for (let i = 1; i <= 9; i++) host.add('1_' + i, 'PIPE');
    expect(host.branches).toHaveBeenCalledTimes(4);
    round++;
    const refreshed = vi.fn();
    const result = host.refresh().then(refreshed);
    await Promise.resolve();
    expect(refreshed).not.toHaveBeenCalled();
    old.resolve(['1_0']);
    await vi.waitFor(() => expect(host.branches).toHaveBeenCalledTimes(13));
    expect(refreshed).not.toHaveBeenCalled();
    last.resolve(['1_92']);
    await result;
    expect(refreshed).toHaveBeenCalledWith(true);
    expect(host.active.value).toBe('1_12,1_22,1_32,1_42,1_52,1_62,1_72,1_82,1_92');
  });

  it('只重试失败项，旧刷新被替换后不再抢发，卸载释放排队等待', async () => {
    const host = mount('', async id => [id + '1']);
    host.branches.mockRejectedValueOnce(new Error('busy'));
    host.add('1_1', 'PIPE');
    host.add('1_2', 'PIPE');
    await vi.waitFor(() => expect(host.active.value).toBe('1_21'));
    host.setLocation('');
    await vi.waitFor(() => expect(host.active.value).toBe('1_11,1_21'));
    expect(host.branches.mock.calls.map(([id]) => id)).toEqual(['1_1', '1_2', '1_1']);
    const gate = pending();
    host.branches.mockImplementation(async () => gate.promise);
    const old = host.refresh();
    const current = host.refresh();
    await expect(old).resolves.toBe(false);
    host.scope.stop();
    await expect(current).resolves.toBe(false);
    gate.resolve(['1_1']);
  });
});
