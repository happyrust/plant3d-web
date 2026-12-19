import { beforeEach, describe, expect, it, vi } from 'vitest';

import { insulationInput, sleeveClearances, sleeveDimension } from './sleeveClearance';

const api = vi.hoisted(() => ({
  candidates: vi.fn(), wall: vi.fn(), mesh: vi.fn(), face: vi.fn(), attributes: vi.fn(), geometry: vi.fn(),
}));
vi.mock('./wallCrossing', () => ({
  wallCandidates: api.candidates, loadWall: api.wall, instanceMesh: api.mesh, verifyFace: api.face,
}));
vi.mock('@/api/genModelV1Api', () => ({ genModelV1ElementAttributes: api.attributes }));
vi.mock('./sleeveGeometry', async importOriginal => ({
  ...await importOriginal<typeof import('./sleeveGeometry')>(), checkSleeve: api.geometry,
}));
const db = { dbnum: 8, db_type: 'DESI', sesno: 20 };
const version = { dbnum: 7, sesno: 4, databases: [db] };
const wall = { refno: '2_1', dbnum: 8, noun: 'STWALL' };
const fit = { refno: '2_2', generic: 'FITT', world_aabb: { mins: [700, -120, -120], maxs: [1300, 120, 120] } };
const attrs = {
  refno: '2/2', noun: 'FITT', source: 'e3d-io', complete: true, dbnum: 8, sesno: 20,
  attributes: [{ name: 'OWNER', value: '2/1' }, { name: 'DESP', value: [200, 240, 20, 500, 50, 50] },
    { name: 'JGOBJBASE', value: '套管（T）|Φ200|圆形|240*240*600' }],
};
const s = { refno: 'Head~1_2', order: 2, start: { x: 100, y: 0, z: 0 }, end: { x: 1900, y: 0, z: 0 },
  outside_diameter_mm: 60, diameter_evidence: { source: 'catalogue', catalogue_od_mm: 60 } };
const group = { walls: [wall], read: new Map([[8, db]]), segments: [s] };
const line = { index: 0, members: [s.refno], od_mm: 60, cheight_mm: 20 };
const run = (lines = [line], signal = new AbortController().signal) => sleeveClearances('1_1', version, lines, signal);

describe('套管、孔与管段的共同依据', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.candidates.mockResolvedValue(group);
    api.wall.mockResolvedValue({ pair: {}, items: [fit] });
    api.mesh.mockResolvedValue({ mesh: {}, matrix: [] });
    api.attributes.mockResolvedValue(attrs);
    api.geometry.mockReturnValue({
      pass: () => ({ entry: [700, 5, 0], exit: [1300, 5, 0], eccentricity: 5, cosine: 1 }),
      center: [1000, 0, 0],
      probes: [{ point: [800, 100, 0], normal: [0, -1, 0] }, { point: [1200, 100, 0], normal: [0, -1, 0] }],
    });
    api.face.mockResolvedValue(true);
  });

  it('两端复核后读数保留套管、墙体与隐式管段，设计毫米只转换一次', async () => {
    const result = await run();
    expect(api.face).toHaveBeenCalledTimes(2);
    expect(api.face.mock.calls[1]!.slice(0, 3)).toEqual([{ refno: '2_2', noun: 'FITT' }, 20, [1200, 100, 0]]);
    const row = result.rows[0]!;
    expect(row).toMatchObject({ id: 'sleeve:1_1:2_2:2', fit: '2_2', wall: '2_1', pipeOd: 60, sleeveId: 200 });
    expect(sleeveDimension(row, 20).layout).toMatchObject({
      tag: { target: [1, 0, 0], lines: [{ text: '套管 2_2' }, { text: '裸管下界 65.00 mm' }, { text: '保温 20 mm · 试算下界 45.00 mm' }] },
      lines: [{ from: [0.7, 0.005, 0], to: [1.3, 0.005, 0] }],
    });
  });

  it('组合套管必须由同版 CMPF 归属、尺寸与两端 SBFI 内壁共同核实', async () => {
    const parent = { ...attrs, refno:'2/3', noun:'CMPF', attributes:[
      { name:'OWNER', value:'2/1' }, { name:'JGOBJBASE', value:'套管（T）|Φ150|圆形|186*186*1600' },
    ] };
    const part = { ...attrs, noun:'SBFI', attributes:[{name:'OWNER',value:'2/3'}, {name:'DESP',value:[150,186,18,1600]}] };
    api.candidates.mockResolvedValue({ ...group, walls:[{...wall,noun:'GWALL'}] });
    api.wall.mockResolvedValue({pair:{across:{span:1300}},items:[{...fit,generic:'SBFI',owner:'2_1'}]});
    api.attributes.mockResolvedValueOnce(part).mockResolvedValueOnce(parent);
    expect((await run()).rows[0]).toMatchObject({host:'2_3', fit:'2_2', sleeveId:150,length:1600});
    expect(api.face.mock.calls[0]![0]).toEqual({refno:'2_2',noun:'SBFI'});
    for (const changed of [{sesno:19},{noun:'FITT'},{complete:false},{refno:'2/4'},
      {attributes:[{name:'OWNER',value:'2/4'},parent.attributes[1]]},
      {attributes:[parent.attributes[0],{name:'JGOBJBASE',value:'套管（T）|Φ200|圆形|186*186*1600'}]}]) {
      api.attributes.mockResolvedValueOnce(part).mockResolvedValueOnce({...parent,...changed});
      expect((await run()).rows).toEqual([]);
    }
    expect(api.face).toHaveBeenCalledTimes(2);
  });

  it('不采用估算直径、缺失直径、冲突的目录数值或其他管段', async () => {
    for (const change of [{ outside_diameter_mm: 73 }, { outside_diameter_mm: null },
      { diameter_evidence: { source: 'bore-estimate', catalogue_od_mm: 60 } }]) {
      api.candidates.mockResolvedValueOnce({ ...group, segments: [{ ...s, ...change }] });
      expect((await run()).rows).toEqual([]);
    }
    for (const lines of [[], [line, line], [{ ...line, od_mm: 73 }], [{ ...line, members: ['1_3'] }]]) {
      expect((await run(lines)).rows).toEqual([]);
    }
    expect(api.face).not.toHaveBeenCalled();
  });

  it('同一套管任意一端验证失败或会话已变化时跳过，读取失败另计', async () => {
    api.face.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await run()).toEqual({ rows: [], skipped: 1, unavailable: 0 });
    api.attributes.mockResolvedValueOnce({ ...attrs, sesno: 19 });
    expect(await run()).toEqual({ rows: [], skipped: 1, unavailable: 0 });
    api.mesh.mockRejectedValueOnce(new Error('无法读取'));
    expect(await run()).toEqual({ rows: [], skipped: 0, unavailable: 1 });
    api.wall.mockResolvedValueOnce({ pair: {}, items: [fit, fit] });
    await expect(run()).rejects.toThrow('重复');
  });

  it('两端检查途中取消时整批撤销', async () => {
    const stop = new AbortController();
    api.face.mockImplementationOnce(async () => { stop.abort(); return true; });
    await expect(run([line], stop.signal)).rejects.toThrow();
    expect(api.face).toHaveBeenCalledTimes(1);
  });

  it('保温厚度仅接受有限十进制毫米，留空恢复裸管', () => {
    for (const raw of ['-1', '1e2', '+50', 'Infinity', '1.0001', '1001', '1,2', '20 mm', '1.']) {
      expect(insulationInput(raw)).toBeUndefined();
    }
    expect(insulationInput('')).toBe(0);
    expect(insulationInput(' 21.025 ')).toBe(21.025);
    expect(insulationInput('1000')).toBe(1000);
  });
});
