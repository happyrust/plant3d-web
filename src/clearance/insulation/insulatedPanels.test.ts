import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, shallowRef } from 'vue';

import { BoxGeometry, Matrix4 } from 'three';

import { insulationHistory } from './history';
import { measurePairs, meshReading, rowReadings } from './insulatedPairs';
import { structureReading } from './insulatedStructure';
import { verifiedRun } from './insulation';
import InsulationPanel from './InsulationPanel.vue';
import PassageInsulation from './PassageInsulation.vue';

import type { SpatialCenterlineResponse } from '@/api/genModelV1Api';
import type { PipeRowGroup } from '@/clearance/domain/pipeRowGeometry';

const api = vi.hoisted(() => ({ line: vi.fn(), nearby: vi.fn(), mesh: vi.fn(), replace: vi.fn(), onFocus: vi.fn(), selection: vi.fn() }));
vi.mock('@/api/genModelV1Api', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/genModelV1Api')>(),
  genModelV1SpatialCenterline: api.line, genModelV1SpatialNearbyBranches: api.nearby, genModelV1SurfaceClearance: api.mesh,
}));
const dimensionSystem = shallowRef({ viewport: { getSelection: () => null, setSelection: api.selection },
  externalRegistry: { visibleRecord: () => true }, replaceExternalSource: api.replace, focusExternalDimension: api.onFocus });
const history = shallowRef(false);
vi.mock('@/composables/useViewerContext', () => ({ useViewerContext: () => ({ dimensionSystem, modelUnitCompareActive: history }) }));

vi.mock('@/components/rule-check/ClearanceRuleActions.vue', () => ({ default: { template: '<div />' } }));
const version = { dbnum: 7, sesno: 4, databases: [{ dbnum: 7, sesno: 4, db_type: 'DESI' }, { dbnum: 8, sesno: 2, db_type: 'CATA' }] };
function data(branch: string): SpatialCenterlineResponse {
  const y = branch === '1_1' ? 0 : 500;
  const od = y ? 168 : 114;
  return {
    refno: branch, dbnum: 7, segment_count: 1, source_version: version,
    centerline_bbox: null, outside_diameter_mm: od, warnings: [],
    segments: [{ noun: 'TUBI', refno: 'Head~' + branch, implicit: true, order: 1, length_mm: 1000,
      start: { x: 0, y, z: 0 }, end: { x: 1000, y, z: 0 }, outside_diameter_mm: od,
      diameter_evidence: { source: 'catalogue', catalogue_od_mm: od, arrive_bore_mm: od - 10 },
      insulation: { kind: 'catalogue', thickness_mm: y ? 40 : 30, source: '同版本目录' } }],
  };
}
const branch = '1_1';
const signal = () => new AbortController().signal;
const auto = { mode: 'auto' } as const;
describe('保温复核', () => {
  let app: ReturnType<typeof createApp> | undefined;
  let root: HTMLElement;
  const wait = async () => { await new Promise(resolve => setTimeout(resolve, 5)); await nextTick(); };
  const input = async (name: string, value: string, event = 'input') => {
    const el = root.querySelector<HTMLInputElement>(name)!;
    el.value = value;
    el.dispatchEvent(new Event(event));
    await nextTick();
  };
  const start = async () => {
    app = createApp(InsulationPanel, { branches: [branch, '1_2'], radius: 500, displayed: true });
    app.mount(root);
    const box = root.querySelector('details')!;
    box.open = true;
    box.dispatchEvent(new Event('toggle'));
    await nextTick();
  };
  beforeEach(() => {
    vi.resetAllMocks();
    api.line.mockImplementation(async (ref: string) => data(ref));
    root = document.createElement('div');
    history.value = false;
    insulationHistory.bindPersistence('test', null);
    insulationHistory.clear();
  });
  afterEach(() => {
    app?.unmount();
    app = undefined;
    insulationHistory.detachPersistence();
  });

  it('手填双侧与自动计算各自留档，改参和历史比对解除上屏', async () => {
    await start();
    expect(api.line).not.toHaveBeenCalled();
    await input('select', 'manual', 'change');
    await input('[data-testid="insulation-left"]', '30');
    await input('[data-testid="insulation-right"]', '40');
    root.querySelector<HTMLButtonElement>('[data-testid="insulation-run"]')!.click();
    await wait();
    expect(root.textContent).toContain('试算 · 直管名义间隔 289.00 mm');
    expect(root.textContent).toContain('同处裸管 359.00 mm');
    api.onFocus.mockReturnValue(true);
    root.querySelector<HTMLButtonElement>('[data-insulated-result]')!.click();
    expect(api.onFocus).toHaveBeenCalledTimes(1);
    await input('[data-testid="insulation-left"]', '100');
    expect(api.replace).toHaveBeenLastCalledWith('insulated-pipes', []);
    await input('select', 'auto', 'change');
    root.querySelector<HTMLButtonElement>('[data-testid="insulation-run"]')!.click();
    await wait();
    expect(insulationHistory.records.value.map(x => x.rows[0]!.trial)).toEqual([false, true]);
    history.value = true;
    await nextTick();
    expect(api.replace).toHaveBeenLastCalledWith('insulated-pipes', []);
  });

  it('单管先按源侧厚度和目标允许上限扩查，再按原半径保留结果', async () => {
    api.nearby.mockResolvedValue({ total_count: 1, returned_count: 1, truncated_candidates: false, has_more: false,
      center: { source: 'refno_aabb_center' }, radius: 1330, results: [{ refno: '1/2', noun: 'BRAN' }] });
    const batch = await measurePairs({ branches: [branch], radius: 300 }, [auto, auto], signal());
    expect(api.nearby.mock.calls[0]![0].radius).toBe(1330);
    expect(batch.rows[0]).toMatchObject({ gapMm: 289, bareMm: 359 });
    api.nearby.mockResolvedValueOnce({ truncated_candidates: true });
    await expect(measurePairs({ branches: [branch], radius: 300 }, [auto, auto], signal())).rejects.toThrow('截断');
  });

  it('结构试算从有限管轴量至真实面，外径与厚度各扣一次', () => {
    const g = new BoxGeometry(200, 100, 400);
    const row = structureReading(verifiedRun(data(branch), branch, auto), '1_2', false,
      { positions: g.getAttribute('position').array as Float32Array, indices: new Uint32Array(g.index!.array) },
      new Matrix4().makeTranslation(500, 500, 0));
    expect(row?.gapMm).toBeCloseTo(363);
    expect(row?.bareMm).toBeCloseTo(393);
    expect(row?.from[1]).toBeCloseTo(0.087);
    expect(row?.to[1]).toBeCloseTo(0.45);
  });

  it('指定保温实体直接量表面，即使管段有厚度也不会重复扣除', async () => {
    api.mesh.mockResolvedValue({ success: true, method: 'surface_to_surface', accuracy_class: 'exact-surface', unit: 'mm',
      source: { refno: '1/1' }, target: { refno: '1/2' }, model: { source_sesno: 4, target_sesno: 5 },
      result: { source_point: { x: 0, y: 10, z: 0 }, target_point: { x: 0, y: 100, z: 0 },
        source_leaf_refno: '1/1', target_leaf_refno: '1/2', distance_mm: 90, intersects: false, witness: 'closest-points' },
      error_bound_mm: 0.5, warnings: [] });
    expect(await meshReading(branch, '1/2', signal())).toMatchObject({ gapMm: 90, bareMm: null });
    expect(api.line).not.toHaveBeenCalled();
  });

  it('恢复历史时不画旧快照。切项目时隔离记录。', async () => {
    const memory = new Map<string, string>();
    const storage = { setItem: (k: string, v: string) => memory.set(k, v), getItem: (k: string) => memory.get(k) ?? null };
    insulationHistory.bindPersistence('A', storage);
    const result = await measurePairs({ branches: [branch, '1_2'], radius: 500 }, [auto, auto], signal());
    insulationHistory.save('auto', '示例', result.rows, []);
    insulationHistory.bindPersistence('B', storage);
    expect(insulationHistory.records.value).toHaveLength(0);
    insulationHistory.bindPersistence('A', storage);
    expect(insulationHistory.records.value[0]?.rows[0]?.gapMm).toBe(289);
    await start();
    expect(api.replace).not.toHaveBeenCalled();
  });

  it('未核实的支管连接不当作保温干涉，真实连接从结果中剔除', async () => {
    const a = data('1_1');
    const b = data('1_2');
    b.segments[0]!.start = { x: 450, y: 5, z: 0 };
    b.segments[0]!.end = { x: 450, y: 1005, z: 0 };
    api.line.mockResolvedValueOnce(a).mockResolvedValueOnce(b);
    api.mesh.mockResolvedValueOnce({ success: true, method: 'surface_to_surface', accuracy_class: 'exact-surface',
      unit: 'mm', source: { refno: '1/1' }, target: { refno: '1/2' }, model: { source_sesno: 4, target_sesno: 4 },
      result: { distance_mm: 0, intersects: true, witness: 'aabb-overlap-center',
        source_point: { x: 450, y: 5, z: 0 }, target_point: { x: 450, y: 5, z: 0 } },
      error_bound_mm: 0.5, warnings: [] });
    const result = await measurePairs({ branches: [branch, '1_2'], radius: 500 }, [auto, auto], signal());
    expect(result.rows).toEqual([]);
    expect(result.notes[0]).toContain('已排除相连');
  });

  it('斜穿套管按角度扣除保温层，名义下界与原管尺寸共存', async () => {
    app = createApp(PassageInsulation, { branch, version, sleeves: [{
      id: 'test', segment: 'Head~1_1', pipeOd: 114, sleeveId: 500, center: [0, 0, 0],
      fit: '3_1', eccentricity: 6, cosine: 0.75,
    }], passages: [], manual: '' });
    app.mount(root);
    await input('select', 'auto', 'change');
    await wait();
    expect(root.textContent).toContain('套管余量下界 128.00 mm');
    expect(root.textContent).toContain('同处裸管 168.00 mm');
  });

  it('手填厚度变化后保留共孔支管，两个直段均只扣减一次，切换来源清空编号', async () => {
    const manual = shallowRef('');
    const source = shallowRef(branch);
    const sleeves = [{
      id:'through', fit:'3_1', segment:'Head~1_1', pipeOd:114, sleeveId:1600, length:900,
      center:[500,0,0], eccentricity:0, cosine:1,
      wallInterval:{axis:[1,0,0],low:-400,high:400,entry:[100,0,0],exit:[900,0,0]},
    }];
    app = createApp({render: () => h(PassageInsulation, {
      branch:source.value, version, sleeves, passages:[], manual:manual.value,
    })});
    app.mount(root);
    const selector='[data-testid="shared-branch"]';
    await input(selector,'1_2','change');
    await wait();
    expect(root.textContent).toContain('共孔管间下界 359.00 mm');
    manual.value='10';
    await wait();
    expect(root.querySelector<HTMLInputElement>(selector)?.value).toBe('1_2');
    expect(root.textContent).toContain('共孔管间下界 339.00 mm');
    manual.value='';
    await wait();
    expect(root.textContent).toContain('共孔管间下界 359.00 mm');
    source.value='1_3';
    await wait();
    expect(root.querySelector<HTMLInputElement>(selector)?.value).toBe('');
    expect(root.textContent).not.toContain('共孔管间下界');
  });

  it('孔壁按裸管最近点扣减径向厚度，清空输入时撤下试算标注', async () => {
    app = createApp(PassageInsulation, { branch, version, sleeves: [], passages: [{
      id: 'hole', kind: '矩形孔', wall: '2_1', segment: 'Head~1_1', od: 114,
      gap: 100, pipe: [10, 57, 0], rim: [10, 157, 0], center: [10, 0, 0],
    }], manual: '' });
    app.mount(root);
    await input('select', 'manual', 'change');
    await input('input', '30');
    await wait();
    expect(root.textContent).toContain('孔壁名义间隔 70.00 mm');
    expect(api.replace.mock.calls[0]![1][0].layout.lines[0].from[1]).toBeCloseTo(0.087);
    await input('input', '');
    expect(api.replace).toHaveBeenLastCalledWith('insulated-passages', []);
  });

  it('连排保留原截面，源侧按选中顺序应用厚度，不受排内排序影响', () => {
    const a = verifiedRun(data('1_1'), '1_1', { mode: 'manual', mm: 30 });
    const b = verifiedRun(data('1_2'), '1_2', { mode: 'manual', mm: 40 });
    const member = (run: typeof a) => ({
      branRefno: run.branch, run: { segments: [run.tubes[0]!.segment] },
      centerMm: { x: 450, y: run.tubes[0]!.start.y, z: 0 }, odMm: run.tubes[0]!.radius * 2, odEvidence: 'catalogue',
    });
    const group = {
      key: 'section-1', pairs: [{ source: member(b), target: member(a), pairKey: 'b-a' }],
      ambiguous: false, incomplete: false, estimatedGrouping: false,
    } as unknown as PipeRowGroup;
    const runs = new Map([[a.branch, a], [b.branch, b]]);
    const rows = rowReadings([group], runs, true).rows;
    expect(rows[0]).toMatchObject({ gapMm: 289, trial: true, basis: '连排截面' });
    expect(rows[0]!.from[0]).toBeCloseTo(0.45);
    expect(rows[0]!.from[1]).toBeCloseTo(0.376);
    expect(rows[0]!.to[1]).toBeCloseTo(0.087);
    runs.delete('1_1');
    expect(rowReadings([group], runs, true).rows).toHaveLength(0);
  });

  it('改参后迟到结果不显示也不写入历史', async () => {
    await start();
    let finish!: (response: SpatialCenterlineResponse) => void;
    api.line.mockReturnValueOnce(new Promise<SpatialCenterlineResponse>(done => { finish = done; }));
    await input('select', 'manual', 'change');
    await input('[data-testid="insulation-left"]', '30');
    await input('[data-testid="insulation-right"]', '40');
    root.querySelector<HTMLButtonElement>('[data-testid="insulation-run"]')!.click();
    await nextTick();
    await input('[data-testid="insulation-left"]', '31');
    expect(api.line.mock.calls[0]![1].signal.aborted).toBe(true);
    finish(data('1_1'));
    await wait();
    expect(insulationHistory.records.value).toEqual([]);
    expect(api.replace).not.toHaveBeenCalled();
  });
});
