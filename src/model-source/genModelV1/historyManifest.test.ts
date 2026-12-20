import { describe, expect, it, vi } from 'vitest';

import { createGenModelV1ModelVersionSource } from './versionSource';

import type { GenModelV1VersionApi } from './versionSource';

const request = { dbnum: 8000, refno: '24384_22399', sesno: 645 };
const signal = new AbortController().signal;
const page = {
  ...request, user: '', comment: '', session_time:null, base_sesno:null,
  exists:true, complete:true, revision:'rev', total:2, next_offset:1, confirm_threshold:20,
  units:[{ unit_refno:'24384/1', noun:'BRAN', owner:'24384/2', reuse_base:true }],
};
function fixture() {
  const fetchPage = vi.fn().mockResolvedValueOnce(page);
  const api = createGenModelV1ModelVersionSource({ historyManifest:fetchPage } as unknown as GenModelV1VersionApi);
  return { fetchPage, load: () => api.historyManifest!(request, signal) };
}
describe('历史清单一致性', () => {
  it('分页传递数据版本，未指定基准时强制读取全部几何', async () => {
    const h = fixture();
    h.fetchPage.mockResolvedValueOnce({ ...page, units:[{ ...page.units[0], unit_refno:'24384/3' }], next_offset:null });
    const m=await h.load();
    expect(m.units.map(u=>u.unitRefno)).toEqual(['24384_1','24384_3']);
    expect(m.units.every(u=>!u.reuseBase)).toBe(true);
    expect(h.fetchPage.mock.calls[1]?.[0]).toMatchObject({revision:'rev',offset:1});
  });
  it.each([{revision:'new'}, {sesno:626}, {complete:false}, {units:[]}, {next_offset:null}])('拒绝错版、重复和不完整清单 %o', async patch => {
    const h=fixture();
    h.fetchPage.mockResolvedValueOnce({...page,...patch});
    await expect(h.load()).rejects.toThrow(/历史清单/);
  });
});
