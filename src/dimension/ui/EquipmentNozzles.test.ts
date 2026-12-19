import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, shallowRef } from 'vue';

import EquipmentNozzles from './EquipmentNozzles.vue';

const api = vi.hoisted(() => ({ load: vi.fn(), replace: vi.fn(), focus: vi.fn(), select: vi.fn(), current: vi.fn() }));
const version = { dbnum: 7, sesno: 4, databases: [{ dbnum: 7, sesno: 4, db_type: 'DESI' }, { dbnum: 8, sesno: 9, db_type: 'CATA' }] };
const sample = (equipment = '1_1') => ({
  refno: '1_2', subject: { refno: equipment, noun: 'EQUI' }, annotationType: 'em4_equi',
  sourceVersion: version, designMillimetres: true, loadError: null,
});
const initial = () => ({ sources: [sample(), { ...sample(), deduplicatedInto: '1_2' }, sample('1_6')],
  modelSessionsByDbnum: { 7: 4 } });
const snapshot = shallowRef(initial());
const modelUnitCompareActive = shallowRef(false);
const system = shallowRef({
  replaceExternalSource: api.replace, focusExternalDimension: api.focus,
  viewport: { getSelection: api.current, setSelection: api.select },
  externalRegistry: { visibleRecord: () => true },
});
vi.mock('@/composables/useMbdDiagnosticsStore', () => ({ useMbdDiagnosticsStore: () => ({ snapshot }) }));
vi.mock('@/composables/useViewerContext', () => ({ useViewerContext: () => ({ dimensionSystem: system, modelUnitCompareActive }) }));
vi.mock('@/api/genModelV1Api', () => ({ genModelV1ElementPtset: api.load }));
const nozzle = {
  refno: '1/2', dbnum: 7, noun: 'NOZZ', unit: 'mm', catalogue: { component: '3/1', point_set: '3/2' }, unresolved: [],
  world_transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 100, 200, 300, 1],
  points: [{ number: 1, noun: 'PTAX', pt: [0, 0, 10], dir: [0, 0, 1], bore: 50 }],
};
const data = {
  refno: '1/1', dbnum: 7, noun: 'EQUI', unit: 'mm', source: 'e3d-model', source_version: version,
  members: [nozzle, { ...nozzle, refno: '1/3', catalogue: null }, { ...nozzle, refno: '1/4' }],
};
const active = 'equipment-nozzle:1_1:1_2';

describe('设备直属管嘴', () => {
  let host: HTMLElement;
  let app: ReturnType<typeof createApp>;
  const click = async (selector: string) => {
    host.querySelector<HTMLButtonElement>(selector)!.click();
    await Promise.resolve();
    await nextTick();
  };
  const load = () => click('[data-equipment="1_1"]');
  beforeEach(() => {
    vi.resetAllMocks();
    api.focus.mockReturnValue(true);
    snapshot.value = initial();
    modelUnitCompareActive.value = false;
    host = document.createElement('div');
    app = createApp(EquipmentNozzles);
    app.mount(host);
  });
  afterEach(() => app.unmount());

  it('由管嘴输入归并到设备，按需取数，一次定位一个 P1，收起时保留其他选中', async () => {
    expect(host.querySelectorAll('[data-equipment]')).toHaveLength(2);
    expect(api.load).not.toHaveBeenCalled();
    api.load.mockResolvedValue(data);
    await load();
    expect(api.load.mock.calls[0]![0]).toEqual({ refno: '1_1', includeMembers: true });
    expect(host.textContent).toContain('已跳过 1 个');
    expect(host.querySelectorAll('[data-nozzle]')).toHaveLength(2);
    expect(host.textContent).toContain('100 / 200 / 310');
    expect(api.replace).toHaveBeenLastCalledWith('equipment-nozzle', [expect.objectContaining({ id: active })]);
    await click('[data-nozzle="1_4"]');
    expect(api.focus).toHaveBeenLastCalledWith('equipment-nozzle:1_1:1_4');
    expect(api.replace).toHaveBeenLastCalledWith('equipment-nozzle', [expect.objectContaining({ id: 'equipment-nozzle:1_1:1_4' })]);
    api.current.mockReturnValue('unrelated');
    api.select.mockClear();
    await load();
    expect(api.select).not.toHaveBeenCalled();
    expect(api.replace).toHaveBeenLastCalledWith('equipment-nozzle', []);
  });

  it('换设备后迟到的点集不覆盖新结果', async () => {
    let resolve!: (value: unknown) => void;
    api.load.mockReturnValueOnce(new Promise(done => { resolve = done; })).mockResolvedValueOnce({ ...data, refno: '1/6', members: [] });
    await load();
    await click('[data-equipment="1_6"]');
    expect(api.load.mock.calls[0]![1].signal.aborted).toBe(true);
    resolve(data);
    await Promise.resolve();
    await nextTick();
    expect(host.textContent).toContain('没有直属管嘴');
    expect(api.replace).not.toHaveBeenCalled();
  });

  it('区分缺目录点和无管嘴', async () => {
    api.load.mockResolvedValue({ ...data, members: [data.members[1]] });
    await load();
    expect(host.textContent).toContain('已跳过 1 个');
    expect(host.textContent).not.toContain('没有直属管嘴');
    expect(api.replace).not.toHaveBeenCalled();
  });

  it('版本变化撤下已选管嘴，模型不一致时拒绝计算', async () => {
    api.load.mockResolvedValue(data);
    await load();
    api.current.mockReturnValue(active);
    snapshot.value = { ...initial(), modelSessionsByDbnum: { 7: 5 } };
    await nextTick();
    expect(api.replace).toHaveBeenLastCalledWith('equipment-nozzle', []);
    expect(api.select).toHaveBeenLastCalledWith(null);
    await load();
    expect(api.load).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('版本');
  });

  it('拒绝未经核实的坐标变换，进入版本对比时收起', async () => {
    snapshot.value = { ...initial(), sources: [{ ...sample(), designMillimetres: false }] };
    await nextTick();
    await load();
    expect(api.load).not.toHaveBeenCalled();
    expect(host.textContent).toContain('坐标系');
    modelUnitCompareActive.value = true;
    await nextTick();
    expect(host.querySelector('[data-equipment]')).toBeNull();
  });
});
