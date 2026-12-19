import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BoxGeometry } from 'three';

import { inspectSupportFaces } from './supportInspection';

import type { SupportPoint } from './supportClearance';

const api = vi.hoisted(() => ({
  bounds: vi.fn(), read: vi.fn(), point: vi.fn(), mbd: vi.fn(), mesh: vi.fn(),
}));
vi.mock('@/api/genModelV1Api', () => ({
  genModelV1ModelBounds: api.bounds, genModelV1PointToSurface: api.point,
}));
vi.mock('@/api/mbdV2Api', () => ({ fetchMbdV2ObjectData: api.mbd }));
vi.mock('@/model-source/genModelV1/modelRecords', () => ({ collectRecordsByAncestor: api.read }));
vi.mock('@/model-source', () => ({ getModelSource: () => ({ meshes: { meshUrl: (name: string) => name } }) }));
vi.mock('@/utils/parseMeshGeometry', () => ({ parseMeshGeometry: api.mesh }));

const version = { dbnum: 7, sesno: 9, databases: [{ dbnum: 7, sesno: 9, db_type: 'DESI' }] };
const point: SupportPoint = {
  attachment: '1_3', hanger: '2_1', point: [0,0,0], along: 500, segment: 0,
  tube: {
    refno: '1_2~1_4', implicit: true, noun: 'TUBI', order: 3, length_mm: 1000,
    start: { x: -500,y: 0,z: 0 }, end: { x: 500,y: 0,z: 0 }, outside_diameter_mm: 100,
  },
};
const pose = { translation: [0,0,0], rotation: [0,0,0,1], scale: [1,1,1] };
const pipe = {
  refno: '1_1', owner: '1_1', generic: 'TUBI', tube: { from: '1_2', to: '1_4', ordinal: 0 },
  world_trans: pose, insts: [{ geo_hash: 'tube', is_tubi: true, transform: pose }],
};
const beam = {
  refno: '3_2', owner: '3_1', generic: 'SCTN',
  world_trans: { ...pose, translation: [0,0,-70] }, insts: [{ geo_hash: 'beam', is_tubi: false, transform: pose }],
};
const model = { input_refno: '2_1', branch_refno: '3_1', subject: { refno: '3_1', noun: 'STRU' },
  annotation_type: 'em4_supp', meta: { source_version: version } };
const run = (key = '', signal = new AbortController().signal) => inspectSupportFaces('1_1',version,point,signal,key);

describe('支架网格归属复核', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.mbd.mockResolvedValue({ ok: true, data: model });
    api.bounds.mockImplementation(async refno => ({ refno, model_count: 1, publication_status: 'current', stale: false }));
    api.read.mockImplementation(async key => ({
      items: [key === '1_1' ? pipe : beam], pending: [], truncatedRoots: [], errors: {},
    }));
    api.mesh.mockImplementation((name: string) => {
      const geometry = name === 'tube' ? new BoxGeometry(1000,100,100) : new BoxGeometry(100,200,10);
      return { positions: geometry.getAttribute('position').array, indices: geometry.index!.array };
    });
    vi.stubGlobal('fetch', vi.fn(async url => ({ ok: true, arrayBuffer: async () => url })));
    api.point.mockImplementation(async ({ targetRefno, point: pos }) => ({
      success: true, unit: 'mm', method: 'point_to_surface', accuracy_class: 'exact-surface',
      error_bound_mm: 0.5, target: { refno: targetRefno }, model: { target_sesno: 9 }, query_point: pos,
      result: { target_leaf_refno: targetRefno === '1_1' ? '1_1' : targetRefno === '3_1' ? '3_8' : '3_2',
        target_leaf_noun: targetRefno === '1_1' ? 'TUBI' : 'SCTN', distance_mm: 0, target_point: pos },
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('整架返回另一共面零件时不确认，选中横梁后按其自身表面核实 15 mm', async () => {
    expect((await run()).rows).toEqual([]);
    const result = await run('3_2');
    expect(result.rows.map(r => r.value)).toEqual([15,15]);
    expect(result.rows[0]?.kind).toContain('指定零件');
    expect(result.rows[1]?.target).toBe('3_2');
  });
  it('拒绝不属于该支架的目标和错误版本', async () => {
    await expect(run('4_1')).rejects.toThrow('不属于');
    api.mbd.mockResolvedValueOnce({ ok: true, data: { ...model, input_refno: '2_4' } });
    await expect(run()).rejects.toThrow('归属');
    api.mbd.mockResolvedValueOnce({ ok: true, data: { ...model, meta: { source_version: { ...version, sesno: 8 } } } });
    await expect(run()).rejects.toThrow('版本');
    api.bounds.mockResolvedValueOnce({ refno: '1_1', model_count: 1, stale: true, publication_status: 'current' });
    await expect(run()).rejects.toThrow('不完整');
    await expect(inspectSupportFaces('1_1', version, point, new AbortController().signal, '', { 7: 10 }))
      .rejects.toThrow('版本');
    expect(api.mesh).not.toHaveBeenCalled();
  });
  it('网格或查询被取消时不给已核实结果', async () => {
    api.mesh.mockReturnValueOnce(null);
    await expect(run()).rejects.toThrow('网格');
    const controller = new AbortController();
    api.mbd.mockImplementationOnce(async () => {
      controller.abort();
      return { ok: true, data: model };
    });
    await expect(run('',controller.signal)).rejects.toThrow();
  });
});
