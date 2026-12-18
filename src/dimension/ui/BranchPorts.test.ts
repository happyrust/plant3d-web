import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, shallowRef } from 'vue';

import BranchPorts from './BranchPorts.vue';

const api = vi.hoisted(() => ({ load: vi.fn(), replace: vi.fn(), select: vi.fn(), focus: vi.fn(), current: vi.fn() }));
const version = { dbnum: 7, sesno: 4, databases: [{ dbnum: 7, sesno: 4, db_type: 'DESI' }] };
const source = () => ({ sources: [{ refno: '1_1', sourceVersion: version, supportAxisVerified: false,
  isolines: [{ index: 0, members: ['1_2', '1_3'], od_mm: 20, cheight_mm: 1 }] }] });
const snapshot = shallowRef(source());
const system = shallowRef({
  replaceExternalSource: api.replace, focusExternalDimension: api.focus,
  viewport: { getSelection: api.current, setSelection: api.select },
  externalRegistry: { visibleRecord: () => true },
});
vi.mock('@/composables/useMbdDiagnosticsStore', () => ({ useMbdDiagnosticsStore: () => ({ snapshot }) }));
vi.mock('@/composables/useViewerContext', () => ({ useViewerContext: () => ({ dimensionSystem: system }) }));
vi.mock('@/api/genModelV1Api', () => ({ genModelV1ElementPtset: api.load }));

const payload = {
  refno: '1/1', dbnum: 7, noun: 'BRAN', unit: 'mm', source: 'e3d-model', source_version: version,
  members: [{
    refno: '1/2', dbnum: 7, noun: 'TEE', unit: 'mm', catalogue: { point_set: '3/2' }, unresolved: [],
    world_transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 100, 200, 300, 1],
    points: [
      { number: 1, noun: 'PTAX', pt: [-10, 0, 0], dir: [-1, 0, 0], bore: 50 },
      { number: 2, noun: 'PTAX', pt: [10, 0, 0], dir: [1, 0, 0], bore: 50 },
      { number: 3, noun: 'PTAX', pt: [0, 20, 0], dir: [0, 1, 0], bore: 15 },
    ],
  }],
};

describe('临时支口定位', () => {
  let host: HTMLElement;
  let app: ReturnType<typeof createApp>;
  const load = async () => {
    host.querySelector('button')!.click();
    await Promise.resolve();
    await nextTick();
  };
  beforeEach(() => {
    vi.resetAllMocks();
    snapshot.value = source();
    host = document.createElement('div');
    app = createApp(BranchPorts, { branch: '1_1' });
    app.mount(host);
  });
  afterEach(() => app.unmount());

  it('切换到阀门时撤下支口，选择和收起不改变其他来源', async () => {
    api.load.mockResolvedValueOnce(payload);
    await load();
    const valve = {
      ...payload.members[0]!, noun: 'VALV',
      points: payload.members[0]!.points.map(p => p.number === 3 ? { ...p, bore: null } : p),
    };
    api.load.mockResolvedValueOnce({ ...payload, members: [valve] });
    host.querySelector<HTMLButtonElement>('[data-testid="valve-direction"]')!.click();
    await Promise.resolve();
    await nextTick();
    expect(host.querySelector('[data-port]')).toBeNull();
    expect(host.textContent).toContain('方向 XYZ 0 / 1 / 0');
    const id = 'valve-p3:1_1:1_2';
    expect(api.replace).toHaveBeenLastCalledWith('branch-port', [expect.objectContaining({ id })]);
    api.focus.mockReturnValue(true);
    host.querySelector<HTMLButtonElement>('[data-valve]')!.click();
    expect(api.focus).toHaveBeenCalledWith(id);
    api.current.mockReturnValue('other');
    api.select.mockClear();
    Array.from(host.querySelectorAll('button')).find(b => b.textContent === '收起阀门方向')!.click();
    await nextTick();
    expect(api.select).not.toHaveBeenCalled();
    expect(api.replace).toHaveBeenLastCalledWith('branch-port', []);
  });

  it('按需载入、定位，换源时撤下记录与选中', async () => {
    api.load.mockResolvedValue(payload);
    expect(api.load).not.toHaveBeenCalled();
    await load();
    expect(host.textContent).toContain('90°');
    const id = 'branch-port:1_1:1_2';
    expect(api.replace).toHaveBeenCalledWith('branch-port', [expect.objectContaining({ id })]);
    api.focus.mockReturnValue(true);
    host.querySelector<HTMLButtonElement>('[data-port]')!.click();
    expect(api.focus).toHaveBeenCalledWith(id);
    api.current.mockReturnValue(id);
    snapshot.value = source();
    await nextTick();
    expect(api.select).toHaveBeenLastCalledWith(null);
    expect(api.replace).toHaveBeenLastCalledWith('branch-port', []);
    expect(host.querySelector('[data-port]')).toBeNull();
  });

  it('不展示跨会话点集', async () => {
    api.load.mockResolvedValue({ ...payload, source_version: { ...version, sesno: 5 } });
    await load();
    expect(host.textContent).toContain('版本');
    expect(api.replace).not.toHaveBeenCalled();
  });

  it('换源取消请求，迟到结果无法重新挂上旧标注', async () => {
    let complete!: (data: typeof payload) => void;
    api.load.mockReturnValue(new Promise<typeof payload>(resolve => { complete = resolve; }));
    await load();
    const signal = api.load.mock.calls[0]![1].signal;
    snapshot.value = source();
    await nextTick();
    expect(signal.aborted).toBe(true);
    complete(payload);
    await Promise.resolve();
    await nextTick();
    expect(api.replace).not.toHaveBeenCalled();
  });
  it('不使用坐标系未知的轴线，取消后丢弃迟到的点集', async () => {
    const button = host.querySelector<HTMLButtonElement>('[data-testid="support-spacing"]')!;
    button.click();
    await nextTick();
    expect(host.textContent).toContain('坐标系未核实');
    expect(api.load).not.toHaveBeenCalled();
    const next = source();
    next.sources[0]!.supportAxisVerified = true;
    snapshot.value = next;
    await nextTick();
    let complete!: (data: typeof payload) => void;
    api.load.mockReturnValue(new Promise<typeof payload>(resolve => { complete = resolve; }));
    button.click();
    await nextTick();
    Array.from(host.querySelectorAll('button')).find(b => b.textContent === '取消核对')!.click();
    expect(api.load.mock.calls[0]![1].signal.aborted).toBe(true);
    complete(payload);
    await Promise.resolve();
    await nextTick();
    expect(api.replace).not.toHaveBeenCalled();
    expect(button.disabled).toBe(false);
  });
});
