import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, shallowRef } from 'vue';

import BranchPorts from './BranchPorts.vue';

vi.mock('@/components/rule-check/ClearanceRuleActions.vue', () => ({ default: { template: '<span />' } }));

const api = vi.hoisted(() => ({ load: vi.fn(), passages: vi.fn(), sleeves: vi.fn(), walls: vi.fn(), replace: vi.fn(), select: vi.fn(), focus: vi.fn(), current: vi.fn() }));
const version = { dbnum: 7, sesno: 4, databases: [{ dbnum: 7, sesno: 4, db_type: 'DESI' }] };
const source = () => ({ sources: [{ refno: '1_1', sourceVersion: version, designMillimetres: false,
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
vi.mock('../adapters/sleeveClearance', async importOriginal => ({
  ...await importOriginal<typeof import('../adapters/sleeveClearance')>(),
  sleeveClearances: api.sleeves,
}));
vi.mock('../adapters/wallPassages', async importOriginal => ({
  ...await importOriginal<typeof import('../adapters/wallPassages')>(),
  wallPassages: api.passages,
}));
vi.mock('../adapters/wallCrossing', () => ({
  wallCrossings: api.walls,
  crossingDimension: (item: { id: string }) => ({ id: item.id, source: 'branch-port' }),
}));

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
    next.sources[0]!.designMillimetres = true;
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

  it('从墙面双交点定位，切换核对项目时清除读数与选中', async () => {
    const next = source();
    next.sources[0]!.designMillimetres = true;
    snapshot.value = next;
    await nextTick();
    const id = 'wall-crossing:1_1:2_3:0';
    api.walls.mockResolvedValue({ skipped: 2, unavailable: 1, crossings: [{
      id, segment: 'Head~1_2', wall: '2_3', center: [0, 6, 3], entry: [-100, 5, 3], exit: [100, 7, 3],
    }] });
    host.querySelector<HTMLButtonElement>('[data-testid="wall-crossing"]')!.click();
    await Promise.resolve();
    await nextTick();
    expect(api.load).not.toHaveBeenCalled();
    expect(host.textContent).toContain('中点 0.00 / 6.00 / 3.00');
    expect(host.textContent).toContain('1 个墙体读取失败');
    expect(api.replace).toHaveBeenCalledWith('branch-port', [expect.objectContaining({ id })]);
    api.focus.mockReturnValue(true);
    host.querySelector<HTMLButtonElement>('[data-crossing]')!.click();
    expect(api.select).toHaveBeenCalledWith(id);
    expect(api.focus).toHaveBeenCalledWith(id);
    api.current.mockReturnValue(id);
    api.load.mockResolvedValue({ ...payload, members: [] });
    await load();
    expect(api.select).toHaveBeenLastCalledWith(null);
    expect(api.replace).toHaveBeenLastCalledWith('branch-port', []);
    expect(host.querySelector('[data-crossing]')).toBeNull();
  });

  it('取消后不显示迟到的穿墙读数', async () => {
    const next = source();
    next.sources[0]!.designMillimetres = true;
    snapshot.value = next;
    await nextTick();
    let done!: (value: unknown) => void;
    api.walls.mockReturnValueOnce(new Promise(resolve => { done = resolve; }));
    host.querySelector<HTMLButtonElement>('[data-testid="wall-crossing"]')!.click();
    await nextTick();
    Array.from(host.querySelectorAll('button')).find(b => b.textContent === '取消核对')!.click();
    expect(api.walls.mock.calls[0]![2].aborted).toBe(true);
    done({ crossings: [{ id: 'stale' }], skipped: 0, unavailable: 0 });
    await Promise.resolve();
    await nextTick();
    expect(api.replace).not.toHaveBeenCalled();
    expect(host.querySelector('[data-crossing]')).toBeNull();
  });

  const sleeve = { id: 'sleeve:1_1:2_2:0', fit: '2_2', wall: '2_1', segment: 'Head~1_3', length: 600,
    center: [1000, 0, 0], entry: [700, 3, 4], exit: [1300, 3, 4], sleeveId: 200, pipeOd: 60, eccentricity: 5, cosine: 1 };
  async function startSleeve() {
    const next = source();
    next.sources[0]!.designMillimetres = true;
    snapshot.value = next;
    await nextTick();
    host.querySelector<HTMLButtonElement>('[data-testid="sleeve-check"]')!.click();
    await Promise.resolve();
    await nextTick();
  }

  it('按手填保温厚度试算，无效输入清空已有标牌，清除厚度后仅显示裸管', async () => {
    api.sleeves.mockResolvedValue({ rows: [sleeve], skipped: 0, unavailable: 0 });
    await startSleeve();
    const input = host.querySelector<HTMLInputElement>('[data-testid="sleeve-insulation"]')!;
    const set = async (v: string) => {
      input.value = v;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await nextTick();
    };
    const locate = host.querySelector<HTMLButtonElement>('[data-sleeve]')!;
    expect(locate.textContent).toContain('裸管下界 65.00 mm');
    api.focus.mockReturnValue(true);
    locate.click();
    expect(api.focus).toHaveBeenCalledWith(sleeve.id);
    api.current.mockReturnValue(sleeve.id);
    await set('20');
    expect(locate.textContent).toContain('试算下界 45.00 mm');
    expect(api.replace.mock.calls.at(-1)![1][0].layout.tag.lines[2].text).toContain('保温 20 mm');
    await set('80');
    expect(locate.textContent).toContain('需复核');
    await set('-1');
    expect(locate.disabled).toBe(true);
    expect(api.replace).toHaveBeenLastCalledWith('branch-port', []);
    expect(api.select).toHaveBeenCalledWith(null);
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    await set('');
    expect(locate.disabled).toBe(false);
    expect(locate.textContent).not.toContain('试算下界');
    expect(api.sleeves).toHaveBeenCalledTimes(1);
    snapshot.value = source();
    await nextTick();
    expect(host.querySelector('[data-sleeve]')).toBeNull();
    expect(api.replace).toHaveBeenLastCalledWith('branch-port', []);
  });

  it('取消后到达的套管结果不进入视口，坐标系未核实时也不取数', async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="sleeve-check"]')!.click();
    await nextTick();
    expect(api.sleeves).not.toHaveBeenCalled();
    let finish!: (v: unknown) => void;
    api.sleeves.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    await startSleeve();
    Array.from(host.querySelectorAll('button')).find(b => b.textContent === '取消核对')!.click();
    expect(api.sleeves.mock.calls[0]![3].aborted).toBe(true);
    finish({ rows: [sleeve], skipped: 0, unavailable: 0 });
    await Promise.resolve();
    await nextTick();
    expect(api.replace).not.toHaveBeenCalled();
    expect(host.querySelector('[data-sleeve]')).toBeNull();
  });

  it('切换孔洞与弧墙时撤下原标牌和选中项，读数按不同口径呈现', async () => {
    const data = source();
    data.sources[0]!.designMillimetres = true;
    snapshot.value = data;
    await nextTick();
    const common = { wall: '2_1', segment: 'Head~1_2', entry: [0, 0, 0], exit: [1000, 0, 0], center: [500, 0, 0] };
    const rect = { ...common, id: 'openings:1_1:2_1:0', kind: '矩形孔', width: 500, height: 300, gap: 65,
      od: 60, pipe: [0, 30, 0], rim: [0, 95, 0] };
    const arc = { ...common, id: 'arcs:1_1:2_1:0', kind: '弧墙', length: 1000, thickness: 900 };
    const choose = async (name: string) => {
      host.querySelector<HTMLButtonElement>('[data-testid="' + name + '"]')!.click();
      await Promise.resolve();
      await nextTick();
    };
    api.passages.mockResolvedValueOnce({ rows: [rect], skipped: 0, unavailable: 1 });
    await choose('opening-check');
    expect(host.textContent).toContain('裸管净距 65.00 mm');
    expect(host.textContent).toContain('500.00 × 300.00');
    expect(host.textContent).toContain('读取失败');
    api.focus.mockReturnValue(true);
    host.querySelector<HTMLButtonElement>('[data-passage]')!.click();
    expect(api.focus).toHaveBeenCalledWith(rect.id);
    api.current.mockReturnValue(rect.id);
    api.passages.mockResolvedValueOnce({ rows: [arc], skipped: 0, unavailable: 0 });
    await choose('arc-check');
    expect(api.select).toHaveBeenCalledWith(null);
    expect(host.textContent).not.toContain('裸管净距');
    expect(host.textContent).toContain('沿管轴 1000.00 mm');
    expect(host.textContent).toContain('设计壁厚 900 mm');
    expect(api.replace.mock.calls.at(-1)![1][0].layout.lines[0].to).toEqual([1, 0, 0]);
    await choose('close-passages');
    expect(api.replace).toHaveBeenLastCalledWith('branch-port', []);
    expect(host.querySelector('[data-passage]')).toBeNull();
  });

  it('未核实坐标时不开查，取消后不接受迟到的穿越结果', async () => {
    const control = () => host.querySelector<HTMLButtonElement>('[data-testid="arc-check"]')!.click();
    control();
    await nextTick();
    expect(api.passages).not.toHaveBeenCalled();
    const data = source();
    data.sources[0]!.designMillimetres = true;
    snapshot.value = data;
    await nextTick();
    let finish!: (r: unknown) => void;
    api.passages.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    control();
    await nextTick();
    Array.from(host.querySelectorAll('button')).find(b => b.textContent === '取消核对')!.click();
    expect(api.passages.mock.calls[0]![4].aborted).toBe(true);
    finish({ rows: [{ id: 'late' }], skipped: 0, unavailable: 0 });
    await Promise.resolve();
    await nextTick();
    expect(api.replace).not.toHaveBeenCalled();
    expect(host.querySelector('[data-passage]')).toBeNull();
  });
});
