import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, shallowRef } from 'vue';

import SupportClearance from './SupportClearance.vue';

const api = vi.hoisted(() => ({
  display: vi.fn(), inspectSupports: vi.fn(), inspectSupportFaces: vi.fn(), replace: vi.fn(), select: vi.fn(), focus: vi.fn(), get: vi.fn(),
}));
const version = { dbnum: 7, sesno: 11, databases: [{ dbnum: 7, sesno: 11, db_type: 'DESI' }] };
const source = () => ({
  sources: [{ refno: '1_1', designMillimetres: true, sourceVersion: version, isolines: [] }],
  modelSessionsByDbnum: { 7: 11 },
});
const snapshot = shallowRef(source());
const modelUnitCompareActive = shallowRef(false);
const dimensionSystem = shallowRef({ viewport: { setSelection: api.select, getSelection: api.get },
  focusExternalDimension: api.focus, replaceExternalSource: api.replace });
vi.mock('../adapters/supportInspection', () => api);
vi.mock('@/composables/useMbdDiagnosticsStore', () => ({ useMbdDiagnosticsStore: () => ({ snapshot }) }));
vi.mock('@/composables/useViewerContext', () => ({ showModelByRefnosWithAck: api.display, useViewerContext: () => ({ dimensionSystem, modelUnitCompareActive }) }));

const sample = {
  points: [{ station: {
    segment: 2, attachment: '1_3', hanger: '2_1', along: 1000, point: [0,0,0],
    tube: { refno: '1_2~1_4', length_mm: 2000, start: { x: -1000, y: 0, z: 0 }, end: { x: 1000, y: 0, z: 0 },
      outside_diameter_mm: 100, diameter_evidence: { source: 'catalogue', catalogue_od_mm: 100 } },
  }, axial: [] }],
  spans: [{ id: 'test', segment: 2, distanceMm: 4500 }], skipped: 0,
};
const measurement = { structure: '2_4', leaves: [{ key: '2_5', noun: 'PANE' }], rows: [
  { id: 'support-clearance:1_3:x', kind: '管底至下方支承候选面', target: '2_5', from: [0,0,-50], to: [0,0,-55], method: 'mesh', value: 5 },
], skipped: 0 };

describe('支架净距临时标注', () => {
  let app: ReturnType<typeof createApp>;
  let host: HTMLElement;
  const click = async (sel = 'button') => {
    host.querySelector<HTMLButtonElement>(sel)!.click();
    await nextTick();
  };
  const start = async () => {
    await click();
    await vi.waitFor(() => expect(host.querySelector('[data-testid="support-mesh"]')).not.toBeNull());
  };
  const fill = async (name: string, text: string) => {
    const input = host.querySelector<HTMLInputElement>('[data-testid="support-' + name + '"]')!;
    input.value = text;
    input.dispatchEvent(new Event('input'));
    await nextTick();
  };
  beforeEach(() => {
    vi.resetAllMocks();
    snapshot.value = source();
    modelUnitCompareActive.value = false;
    api.focus.mockReturnValue(true);
    api.display.mockResolvedValue({ ok: ['2_4'] });
    api.inspectSupports.mockResolvedValue(sample);
    api.inspectSupportFaces.mockResolvedValue(measurement);
    host = document.createElement('div');
    app = createApp(SupportClearance,{ branch: '1_1' });
    app.mount(host);
  });
  afterEach(() => app.unmount());

  it('手填上限不作正式结论，改变试算参数撤下旧记录，收起保留其他来源', async () => {
    await start();
    await fill('limit','4500');
    expect(host.textContent).toContain('试算未超限');
    await fill('limit','4499.9');
    expect(host.textContent).toContain('试算超限');
    await fill('limit','-1');
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    await fill('level','-40');
    expect(host.textContent).toContain('疑似干涉');
    await click('[data-support-reading]');
    expect(api.replace).toHaveBeenLastCalledWith('support-clearance',[
      expect.objectContaining({ sourceLabel: expect.stringContaining('试算') }),
    ]);
    api.get.mockReturnValue('other-id');
    api.select.mockClear();
    await fill('level','bad');
    expect(api.replace).toHaveBeenLastCalledWith('support-clearance',[]);
    expect(api.select).not.toHaveBeenCalled();
    expect(host.querySelector('[data-support-reading]')).toBeNull();
  });

  it('先核实吊点，再读取实体，切换对比版本清除标注', async () => {
    await start();
    expect(api.inspectSupportFaces).not.toHaveBeenCalled();
    await click('[data-testid="support-mesh"]');
    await vi.waitFor(() => expect(host.textContent).toContain('5 mm'));
    expect(api.display).not.toHaveBeenCalled();
    await click('[data-testid="support-show"]');
    expect(api.display).toHaveBeenCalledWith(expect.objectContaining({ refnos: ['2_4'], flyTo: false, highlight: false }));
    await click('[data-support-reading]');
    const id = measurement.rows[0]!.id;
    expect(api.focus).toHaveBeenCalledWith(id);
    api.get.mockReturnValue(id);
    modelUnitCompareActive.value = true;
    await nextTick();
    expect(api.select).toHaveBeenLastCalledWith(null);
    expect(api.replace).toHaveBeenLastCalledWith('support-clearance',[]);
    expect(host.querySelector('button')).toBeNull();
  });

  it('拒绝不同版本，迟到的网格不覆盖新支管', async () => {
    snapshot.value = { ...source(), modelSessionsByDbnum: { 7: 12 } };
    await nextTick();
    await click();
    expect(host.textContent).toContain('版本未核实');
    expect(api.inspectSupports).not.toHaveBeenCalled();
    snapshot.value = source();
    await nextTick();
    await start();
    let complete!: (value: unknown) => void;
    api.inspectSupportFaces.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    await click('[data-testid="support-mesh"]');
    await vi.waitFor(() => expect(api.inspectSupportFaces).toHaveBeenCalled());
    snapshot.value = source();
    expect(api.inspectSupportFaces.mock.calls[0]![3].aborted).toBe(true);
    complete(measurement);
    await Promise.resolve();
    await nextTick();
    expect(api.replace).not.toHaveBeenCalled();
    expect(host.querySelector('[data-support-reading]')).toBeNull();
  });

  it('只复核所选零件，切换范围即撤下整架标注', async () => {
    await start();
    await click('[data-testid="support-mesh"]');
    await vi.waitFor(() => expect(host.textContent).toContain('5 mm'));
    const leaf = host.querySelector<HTMLSelectElement>('[data-testid="support-part"]')!;
    leaf.value = '2_5';
    leaf.dispatchEvent(new Event('change'));
    await nextTick();
    expect(api.replace).toHaveBeenLastCalledWith('support-clearance', []);
    expect(host.textContent).toContain('复核指定零件');
    await click('[data-testid="support-mesh"]');
    await vi.waitFor(() => expect(api.inspectSupportFaces).toHaveBeenCalledTimes(2));
    expect(api.inspectSupportFaces.mock.calls[1]![4]).toBe('2_5');
  });
});
