import { afterEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, ref, shallowRef } from 'vue';

import { AlongRoutePanel } from './alongRouteView';

const selected = ref('1_20');
const viewerRef = shallowRef<unknown>(null);
const load = vi.fn();
vi.mock('@/composables/useSpatialCompute', () => ({
  useSpatialCompute: () => ({ runWithPreservedResults: (fn: () => Promise<unknown>) => fn() }),
}));
const paint = vi.fn();
const compare = ref(false);
const view = shallowRef({ replaceExternalSource: paint, viewport: { setHover: vi.fn() } });
const fetchPage = vi.fn();
const health = vi.fn();
vi.mock('@/api/genModelV1Api', () => ({
  genModelV1Health: () => health(),
  genModelV1Fetch: (...args: unknown[]) => fetchPage(...args),
}));
vi.mock('@/composables/useSelectionStore', () => ({ useSelectionStore: () => ({ selectedRefno: selected }) }));
vi.mock('@/composables/useSpatialQuery', () => ({ useSpatialQuery: () => ({ restoreScene: vi.fn(), ensureRefnosLoaded: load }) }));
vi.mock('@/composables/useViewerContext', () => ({ useViewerContext: () => ({ modelUnitCompareActive: compare, dimensionSystem: view, viewerRef }) }));
function page(exact: boolean) {
  const hit = { kind: 'wall', target: exact ? '1_4' : '1_3', from: [0,0,0], to: [0,0,20], witness: exact ? 'closest-points' : 'bounds',
    distance_mm: 20, intersects: false, spec: 5, noun: 'WALL', pending: false };
  return { branch: '1_2', phase: exact ? 'exact' : 'preview', total: 1, snapshot: 's1', offset: 0, next: exact ? null : 0,
    warnings: [], unit: 'mm', truncated: false, segments: [{ key: '1_20', order: 0, start: [0,0,0], end: [5,0,0],
      noun: 'FTUB', readings: [hit,{...hit,target:'1_9',spec:0,pending:true}], warnings: [] }] };
}
let dispose: (() => void) | undefined;
function mount() {
  const el = document.createElement('div');
  const app = createApp(AlongRoutePanel);
  app.mount(el);
  dispose = () => app.unmount();
  return el;
}
afterEach(() => { dispose?.(); dispose = undefined; viewerRef.value = null; vi.clearAllMocks(); vi.useRealTimers(); selected.value = '1_20'; });
it('自动预览后精算重新选择最近目标，分开待核实，清除图层', async () => {
  vi.useFakeTimers();
  health.mockResolvedValue({ capabilities: { branch_structure_clearance: true } });
  fetchPage.mockResolvedValueOnce(page(false)).mockResolvedValueOnce(page(true));
  const el = mount();
  await vi.advanceTimersByTimeAsync(400);
  await nextTick();
  expect(fetchPage).toHaveBeenCalledTimes(2);
  expect(el.textContent).toContain('1_4');
  expect(el.textContent).not.toContain('1_3');
  expect(el.textContent).not.toContain('1_9');
  Array.from(el.querySelectorAll('button')).find(b => b.textContent?.includes('待核实项'))?.click();
  await nextTick();
  expect(el.textContent).toContain('1_9');
  expect(paint.mock.calls[paint.mock.calls.length-1]?.[1]).toHaveLength(1);
  expect(el.querySelector('[data-testid="nearest-result"]')?.textContent).toContain('墙 20.00 mm');
  dispose?.(); dispose = undefined;
  expect(paint).toHaveBeenLastCalledWith('branch-structure', []);
});
it('旧后端不请求精算', async () => {
  health.mockResolvedValue({});
  const el = mount();
  await vi.waitFor(() => expect(el.textContent).toContain('升级后端'));
  expect(fetchPage).not.toHaveBeenCalled();
});

it('切换管道后旧精算回包不会重画，更改半径清空过期结果', async () => {
  vi.useFakeTimers();
  health.mockResolvedValue({ capabilities: { branch_structure_clearance: true } });
  let finish!: (value: unknown) => void;
  const old = new Promise(resolve => { finish = resolve; });
  const fresh = (exact: boolean) => {
    const r = page(exact);
    r.branch = '1_55';
    r.snapshot = 's3';
    r.segments[0]!.readings[0]!.target = '2_77';
    return r;
  };
  fetchPage.mockResolvedValueOnce(page(false)).mockReturnValueOnce(old)
    .mockResolvedValueOnce(fresh(false)).mockResolvedValueOnce(fresh(true));
  const el = mount();
  await vi.advanceTimersByTimeAsync(380);
  expect(el.textContent).toContain('1_3');
  selected.value = '1_55';
  await vi.advanceTimersByTimeAsync(380);
  expect(el.textContent).toContain('2_77');
  finish(page(true));
  await vi.advanceTimersByTimeAsync(50);
  expect(el.textContent).not.toContain('1_4');
  const radius = el.querySelector<HTMLInputElement>('input[type=number]')!;
  radius.value = '3200';
  radius.dispatchEvent(new Event('input'));
  await nextTick();
  expect(el.textContent).not.toContain('2_77');
  expect(paint).toHaveBeenLastCalledWith('branch-structure', []);
});

it('版本冲突后重新预览一次，重试失败时停止', async () => {
  vi.useFakeTimers();
  health.mockResolvedValue({ capabilities: { branch_structure_clearance: true } });
  fetchPage.mockResolvedValueOnce(page(false)).mockRejectedValueOnce({status:409})
    .mockResolvedValueOnce(page(false)).mockRejectedValueOnce({status:409});
  const el = mount();
  await vi.advanceTimersByTimeAsync(400);
  expect(fetchPage).toHaveBeenCalledTimes(4);
  expect(el.textContent).toContain('计算失败');
  expect(el.textContent).not.toContain('1_3');
});

it('显示方式和切段只改变可见结果，不再请求精算',async()=>{
  vi.useFakeTimers();
  health.mockResolvedValue({capabilities:{branch_structure_clearance:true}});
  const first=page(false), last=page(true);
  for (const r of [first,last]) {
    r.total=2;
    const s=r.segments[0]!;
    r.segments.push({...s,key:'s2',order:1,readings:s.readings.map(x=>({...x,target:'3_12'}))});
  }
  fetchPage.mockResolvedValueOnce(first).mockResolvedValueOnce(last);
  const el=mount();
  await vi.advanceTimersByTimeAsync(400);
  const btn=async(text:string)=>{
    const b=Array.from(el.querySelectorAll('button')).find(x=>x.textContent?.trim()===text);
    expect(b).toBeDefined(); b?.click(); await nextTick();
  };
  const range = el.querySelector<HTMLSelectElement>('[data-testid="label-range"]')!;
  expect(range.value).toBe('仅标最近距离');
  expect(paint.mock.calls.at(-1)?.[1]).toHaveLength(1);
  range.value = '沿线全部';
  range.dispatchEvent(new Event('change'));
  await nextTick();
  await btn('当前管段');
  await btn('下一段');
  expect(el.textContent).toContain('第 2 段');
  expect(paint.mock.calls[paint.mock.calls.length-1]?.[1]).toHaveLength(2);
  await btn('全部显示');
  expect(paint.mock.calls[paint.mock.calls.length-1]?.[1]).toHaveLength(4);
  await btn('智能显示');
  expect(fetchPage).toHaveBeenCalledTimes(2);
});

it('只装管道时自动显示墙和待核实结构，筛选和关闭恢复用户原来的可见性', async () => {
  vi.useFakeTimers();
  const objects: Record<string, { visible: boolean; xrayed: boolean }> = {
    '1_2': { visible: true, xrayed: false }, '1_20': { visible: true, xrayed: false },
    '1_9': { visible: false, xrayed: false },
  };
  const set = (prop: 'visible' | 'xrayed') => (ids: string[], value: boolean) => {
    ids.forEach(id => { objects[id]![prop] = value; });
  };
  const camera = vi.fn();
  viewerRef.value = {
    scene: {
      objects, getSubtreeRefnos: (ids: string[]) => ids.filter(id => objects[id]),
      getAABB: () => [0, 0, 0, 2, 2, 2],
      setObjectsVisible: set('visible'), setClearanceTargets: vi.fn(),
    },
    cameraFlight: { flyTo: camera },
  };
  load.mockImplementation(async (ids: string[]) => {
    ids.forEach(id => { objects[id] = { visible: true, xrayed: false }; });
  });
  health.mockResolvedValue({ capabilities: { branch_structure_clearance: true } });
  fetchPage.mockResolvedValueOnce(page(false)).mockResolvedValueOnce(page(true));
  const el = mount();
  await vi.advanceTimersByTimeAsync(410);
  expect(objects['1_4']).toEqual({ visible: true, xrayed: false });
  expect(objects['1_9']?.visible).toBe(true);
  expect(objects['1_3']?.visible).not.toBe(true);
  expect(camera).not.toHaveBeenCalled();
  const wall = el.querySelector<HTMLInputElement>('[data-testid="rule-wall-model"]')!;
  wall.checked = !wall.checked;
  wall.dispatchEvent(new Event('change'));
  await vi.advanceTimersByTimeAsync(5);
  expect(objects['1_4']?.visible).toBe(false);
  expect(objects['1_9']?.visible).toBe(false);
  wall.checked = !wall.checked;
  wall.dispatchEvent(new Event('change'));
  await vi.advanceTimersByTimeAsync(5);
  expect(objects['1_4']?.visible).toBe(true);
  expect(fetchPage).toHaveBeenCalledTimes(2);
  dispose?.();
  dispose = undefined;
  expect(objects['1_2']?.visible).toBe(true);
  expect(objects['1_4']?.visible).toBe(false);
  expect(objects['1_9']).toEqual({ visible: false, xrayed: false });
});
