import { beforeEach, describe, expect, it, vi } from 'vitest';

import { clearOpening, passageDimension, wallPassages } from './wallPassages';

import type { Vec3 } from '../kernel/types';
import type { GeomInstQuery } from '@/api/genModelV1Api';

const api = vi.hoisted(() => ({
  candidates: vi.fn(), body: vi.fn(), face: vi.fn(), attr: vi.fn(), opening: vi.fn(), ring: vi.fn(),
}));
vi.mock('./wallCrossing', () => ({ wallCandidates: api.candidates, wallMesh: api.body, verifyFace: api.face }));
vi.mock('./wallFaces', () => ({ closedMesh: () => ({}), wallFacePair: () => ({}) }));
vi.mock('./passageGeometry', () => ({
  openingProfiles: () => [{}], openingPass: api.opening, ringWall: () => ({ pass: api.ring }),
}));
vi.mock('@/api/genModelV1Api', () => ({ genModelV1ElementAttributes: api.attr }));

const wall = { refno: '2_1', dbnum: 8, noun: 'GWALL' };
const db = { dbnum: 8, sesno: 3, db_type: 'DESI' };
const version = { dbnum: 7, sesno: 1, databases: [db] };
const segment = {
  refno: 'Head~1_2', order: 0, start: { x: 0, y: 0, z: 0 }, end: { x: 600, y: 0, z: 0 },
  outside_diameter_mm: 60, diameter_evidence: { source: 'catalogue', catalogue_od_mm: 60, arrive_bore_mm: 50 },
};
const search = { walls: [wall], read: new Map([[8, db]]), segments: [segment] };
const attrs = { noun: 'GWALL', refno: '2/1', complete: true, source: 'e3d-io', dbnum: 8, sesno: 3,
  attributes: [{ name: 'FUNC', value: 'RING' }, { name: 'DESP', value: [200, 3000] }] };
const line = { index: 1, members: [segment.refno], od_mm: 60, cheight_mm: 1 };
const boundary: Vec3[] = [[100, -100, -100], [300, 100, 100]];
const item = { refno: '2_1', world_trans: { translation: [0, 0, 0] } };
const pass = { entry: [100, 0, 0], exit: [300, 0, 0], center: [200, 0, 0],
  probes: [{ point: [120, -100, 0], normal: [0, 1, 0] }, { point: [220, 100, 0], normal: [0, -1, 0] }] };
const rect = { ...pass, kind: '矩形孔', boundary, width: 200, height: 200, gap: 70, rim: [200, 100, 0], pipe: [200, 30, 0] };
const check = (mode: 'arcs' | 'openings' = 'openings', signal = new AbortController().signal) =>
  wallPassages(mode, '1_1', version, [line], signal);

describe('支管穿越核对', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.candidates.mockResolvedValue(search);
    api.body.mockResolvedValue({ item, items: [item] });
    api.attr.mockResolvedValue(attrs);
    api.face.mockResolvedValue(true);
    api.opening.mockReturnValue(rect);
    api.ring.mockReturnValue({ ...pass, kind: '弧墙', thickness: 200, length: 205 });
  });

  it('双面复核后按最近点绘线，零余量不生成伪净距', async () => {
    const q = await check();
    expect(api.face).toHaveBeenCalledTimes(2);
    expect(q.rows).toHaveLength(1);
    expect(passageDimension(q.rows[0]!)).toMatchObject({
      id: 'openings:1_1:2_1:0', source: 'branch-port',
      layout: { lines: [{ from: [0.2, 0.03, 0], to: [0.2, 0.1, 0] }], tag: { target: [0.2, 0.1, 0] } },
    });
    api.opening.mockReturnValueOnce({ ...rect, gap: -3 });
    expect(passageDimension((await check()).rows[0]!).layout).toMatchObject({
      tag: { lines: [{ text: '矩形孔 · 2_1' }, { text: '余量不足，需复核' }] },
    });
  });

  it('孔道内的套管、其他附件或缺包围盒均不能直接判为裸孔', async () => {
    const child = { refno: '2_3', generic: 'FITT', world_aabb: { mins: [100, -10, -10], maxs: [300, 10, 10] } };
    for (const extra of [child, { ...child, generic: 'SBFI' }, { ...child, world_aabb: null }]) {
      api.body.mockResolvedValueOnce({ item, items: [item, extra] });
      expect((await check()).rows).toHaveLength(0);
    }
    expect(api.face).not.toHaveBeenCalled();
    const far = { ...child, world_aabb: { mins: [400, -1, -1], maxs: [450, 1, 1] } } as GeomInstQuery;
    expect(clearOpening(boundary, [far], wall.refno)).toBe(true);
  });

  it('拒绝错误会话、错误主体、管径证据冲突和只通过单面的记录', async () => {
    for (const change of [{ sesno: 9 }, { dbnum: 4 }, { refno: '1/1' }, { complete: false }, { noun: 'STWALL' }]) {
      api.attr.mockResolvedValueOnce({ ...attrs, ...change });
      expect((await check()).rows).toHaveLength(0);
    }
    for (const patch of [{ outside_diameter_mm: 90 }, { diameter_evidence: { ...segment.diameter_evidence, arrive_bore_mm: 120 } }]) {
      api.candidates.mockResolvedValueOnce({ ...search, segments: [{ ...segment, ...patch }] });
      expect((await check()).rows).toHaveLength(0);
    }
    api.face.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await check()).toEqual({ rows: [], skipped: 1, unavailable: 0 });
    api.body.mockRejectedValueOnce(new Error('mesh'));
    expect(await check()).toEqual({ rows: [], skipped: 0, unavailable: 1 });
  });

  it('同版 RING 内外面分别探测，缺墙体类型或参数时拒绝', async () => {
    api.candidates.mockResolvedValue({ ...search, walls: [{ ...wall, noun: 'WALL' }] });
    for (const attributes of [[], [{ name: 'FUNC', value: 'RING' }], [{ name: 'FUNC', value: 'LINE' }, attrs.attributes[1]]]) {
      api.attr.mockResolvedValueOnce({ ...attrs, noun: 'WALL', attributes });
      expect((await check('arcs')).rows).toHaveLength(0);
    }
    api.attr.mockResolvedValue({ ...attrs, noun: 'WALL' });
    const row = (await check('arcs')).rows[0]!;
    expect(row).toMatchObject({ kind: '弧墙', thickness: 200, length: 205 });
    expect(passageDimension(row).layout).toMatchObject({ tag: { target: [0.2, 0, 0] } });
    expect(api.face.mock.calls.map(c => c[3].toArray())).toEqual([[0, 1, 0], [0, -1, 0]]);
    expect(api.opening).not.toHaveBeenCalled();
  });

  it('读取期间撤销不提交中间结果', async () => {
    const abort = new AbortController();
    api.face.mockImplementationOnce(async () => { abort.abort(); return true; });
    await expect(check('openings', abort.signal)).rejects.toThrow();
    expect(api.face).toHaveBeenCalledTimes(1);
  });
});
