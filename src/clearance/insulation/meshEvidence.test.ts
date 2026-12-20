import { beforeEach, expect, it, vi } from 'vitest';

import { measureEntities } from './meshEvidence';

const api = vi.hoisted(() => ({ mesh: vi.fn(), attributes: vi.fn() }));
vi.mock('@/api/genModelV1Api', async original => ({
  ...await original<typeof import('@/api/genModelV1Api')>(),
  genModelV1ElementAttributes: api.attributes, genModelV1SurfaceClearance: api.mesh,
}));
const attr = (refno: string) => ({ refno, source:'e3d-io', db_type:'DESI', dbnum:7997, sesno:74, complete:true, noun:'CYLI',
  attributes:[{name:'NAME',value:refno==='1_1'?'可拆保温2':'可拆保温4'},{name:'OWNER',value:'1/10'}] });
const read = (coating?: string[]) => measureEntities('1_1','1_2', new AbortController().signal, coating);
beforeEach(() => {
  vi.resetAllMocks();
  api.attributes.mockImplementation(async key => attr(key));
  api.mesh.mockResolvedValue({success:true,method:'surface_to_surface',accuracy_class:'exact-surface',
    unit:'mm',source:{refno:'1/1'},target:{refno:'1/2'},model:{source_sesno:74,target_sesno:74},
    result:{source_point:{x:0,y:0,z:23291},target_point:{x:0,y:0,z:18790},
      source_leaf_refno:'1/1',target_leaf_refno:'1/2',distance_mm:4501,intersects:false,witness:'closest-points'},
    error_bound_mm:0.5,warnings:[]});
});
it('独立保温实体按真实表面量一次，保留设计归属，阻止再次外扩', async () => {
  const batch=await read();
  expect(batch.notes).toEqual([]);
  expect(batch.rows[0]).toMatchObject({gapMm:4501,trial:false,bareMm:null});
  expect(batch.rows[0]?.evidence).toContain('可拆保温2 CYLI 1_1 属主 1_10 7997@74');
  await expect(read(['25','0','0','0'])).rejects.toThrow('重复扣减');
});
it('普通圆柱、缺属性或错版只能进行指定表面试算', async () => {
  for (const change of [{sesno:73},{complete:false},{attributes:[{name:'NAME',value:'保温层支撑'},{name:'OWNER',value:'1/10'}]}]) {
    api.attributes.mockResolvedValueOnce({...attr('1_1'),...change});
    expect((await read()).rows[0]?.trial).toBe(true);
  }
});
