import { describe, expect, it, vi } from 'vitest';

import { AlongRouteModels, routeScope } from './alongRouteModels';

import type { Report, Row } from '@/clearance/branchStructure';

function fixture() {
  const objects: Record<string, { visible: boolean; selected: boolean; xrayed: boolean }> = {};
  const add = (id: string, visible = true, xrayed = false) => {
    objects[id] = { visible, selected: false, xrayed };
  };
  add('1_1');
  const set = (field: 'visible' | 'selected' | 'xrayed') => (ids: string[], on: boolean) => {
    for (const id of ids) objects[id]![field] = on;
  };
  const scene = {
    objects, getSubtreeRefnos: (ids: string[]) => ids.filter(id => objects[id]),
    getAABB: (ids: string[]) => objects[ids[0]!] ? [0, 0, 0, 1, 1, 1] : null,
    setObjectsVisible: set('visible'), setClearanceTargets: vi.fn(), setObjectsSelected: set('selected'),
  };
  const note = vi.fn();
  const load = vi.fn(async (ids: string[]) => { ids.forEach(id => add(id)); });
  const models = new AlongRouteModels(scene as unknown as ConstructorParameters<typeof AlongRouteModels>[0], load, note);
  return { objects, models, add, load, note, scene };
}

const scope = (...ids: string[]) => ({ sources: new Set(['1_1']), roles: new Map(ids.map(id => [id, 'wall' as const])) });
describe('沿线测量的实体显示', () => {
  it('只取源分支、独立管件和命中的构件，按编号去重并保留待核实目标', () => {
    const report = { branch: '1/1', segments: [{ key: '1_2' }, { key: '1_1:1_2~1_3:0' }] } as Report;
    const rows = ['2_1', '2/1', '2_2', '1_1'].map(target => ({ reading: { target, pending: target === '2_2' } })) as Row[];
    expect(routeScope(report, rows)).toEqual({ sources: new Set(['1_1', '1_2']), roles: new Map([['2_1', 'frame'], ['2_2', 'frame']]) });
  });
  it('未点击明细就显示墙和上下楼板，切段仅替换不同的结构，清除恢复原场景', async () => {
    const { models, add, load, objects } = fixture();
    add('2_1', false);
    add('2_2', true, true);
    add('9_1');
    await models.update(scope('2_1', '2_2', '2_3'));
    expect(load).toHaveBeenCalledExactlyOnceWith(['2_3']);
    for (const id of ['2_1', '2_2', '2_3']) expect(objects[id]?.visible).toBe(true);
    await models.update(scope('2_2', '2_3', '2_4'), '2_4');
    expect(objects['2_1']).toMatchObject({ visible: false, xrayed: false });
    expect(objects['2_4']?.selected).toBe(true);
    expect(load).toHaveBeenLastCalledWith(['2_4']);
    await models.update(scope('2_1', '2_2'));
    expect(load).toHaveBeenCalledTimes(2);
    models.clear();
    expect(objects['2_2']).toMatchObject({ visible: true, xrayed: true });
    for (const id of ['2_1', '2_3', '2_4']) expect(objects[id]).toEqual({ visible: false, xrayed: false, selected: false });
    for (const id of ['1_1', '9_1']) expect(objects[id]).toMatchObject({ visible: true, xrayed: false });
  });
  it('预览换为精算目标时只使用最新范围，迟到的模型不留在画面上', async () => {
    const { models, add, load, objects } = fixture();
    let resolve!: () => void;
    load.mockImplementationOnce(() => new Promise<void>(done => { resolve = () => { add('2_1'); done(); }; }));
    const first = models.update(scope('2_1'));
    await Promise.resolve();
    const last = models.update(scope('2_2'));
    resolve();
    await Promise.all([first, last]);
    expect(objects['2_1']?.visible).toBe(false);
    expect(objects['2_2']?.visible).toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
  });
  it('关闭面板后才完成的加载也会撤下，不影响既有管道', async () => {
    const { models, add, load, objects } = fixture();
    let resolve!: () => void;
    load.mockImplementationOnce(() => new Promise<void>(done => { resolve = () => { add('2_1'); done(); }; }));
    const pending = models.update(scope('2_1'));
    await Promise.resolve();
    models.clear();
    resolve();
    await pending;
    expect(objects['2_1']?.visible).toBe(false);
    expect(objects['1_1']?.visible).toBe(true);
  });
  it('部分缺失时保留能显示的几何并提示，重新计算可以重试', async () => {
    const { models, add, load, objects, note } = fixture();
    load.mockImplementationOnce(async () => { add('2_1'); throw Error('offline'); });
    await models.update(scope('2_1', '2_2'));
    expect(objects['2_1']?.visible).toBe(true);
    expect(note).toHaveBeenLastCalledWith(expect.stringContaining('1 个结构'));
    models.clear();
    await models.update(scope('2_1', '2_2'));
    expect(load).toHaveBeenCalledTimes(2);
    expect(note).toHaveBeenLastCalledWith('');
  });
  it('清除只撤下测量加的高亮，不复选已切走的管道', async () => {
    const { models, add, objects } = fixture();
    add('2_1');
    objects['1_1']!.selected = true;
    objects['2_1']!.selected = true;
    await models.update(scope('2_1', '2_2'), '2_2');
    objects['1_1']!.selected = false;
    models.clear();
    expect(objects['1_1']?.selected).toBe(false);
    expect(objects['2_1']?.selected).toBe(true);
    expect(objects['2_2']?.selected).toBe(false);
  });

  it('有替代包围盒的失败网格也需要提示', async () => {
    const { scene, add, note } = fixture();
    const models = new AlongRouteModels(scene as unknown as ConstructorParameters<typeof AlongRouteModels>[0], async () => {
      add('2_1');
      return { fail: [{ refno: '2/1' }] };
    }, note);
    await models.update(scope('2_1'));
    expect(note).toHaveBeenLastCalledWith(expect.stringContaining('1 个结构'));
  });
});
