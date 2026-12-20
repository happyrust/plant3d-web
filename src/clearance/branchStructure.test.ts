import { expect, it, vi } from 'vitest';

import { detail, priorities, calculate, checkPage, dimension, displayRows, type Page, type Segment } from './branchStructure';

import { genModelV1Fetch } from '@/api/genModelV1Api';
vi.mock('@/api/genModelV1Api', () => ({ genModelV1Fetch: vi.fn() }));
const segment = (i: number, d = 12, target = '3_3'): Segment => ({
  key: 's' + i, order: i, noun: 'FTUB', warnings: [], excluded: 0, start: [0,0,0], end: [0,0,12],
  readings: [{ kind: 'wall', target, spec: 5, pending: false, distance_mm: d, from: [0,0,0], to: [0,d,0], intersects: false, witness: 'bounds', noun: 'WALL' }],
});
const page = (): Page => ({ branch: '2_1', total: 1, next: 0, phase: 'preview', unit: 'mm', snapshot: 'v', offset: 0, warnings: [], segments: [segment(0)], truncated: false });
it('精算替换整段和胜出目标，取消后不发布旧结果', async () => {
  const p = page();
  const exact = { ...p, phase: 'exact', next: null, segments: [segment(0, 10, '3_2')] };
  exact.segments[0]!.readings[0]!.witness = 'closest-points';
  vi.mocked(genModelV1Fetch).mockResolvedValueOnce(p).mockResolvedValueOnce(exact);
  const hits: string[] = [];
  await calculate('2_1', 5000, 5, new AbortController().signal, r => hits.push(r.segments[0]!.readings[0]!.target));
  expect(hits).toEqual(['3_3', '3_2']);
  const cancel = new AbortController();
  vi.mocked(genModelV1Fetch).mockResolvedValueOnce(p);
  await expect(calculate('2_1',5000,5,cancel.signal, () => cancel.abort())).rejects.toThrow();
});
it('连续同一目标只标最小值，不跨段合并，列表保留明细', () => {
  const report = { ...page(), done: 4, segments: [segment(0,600),segment(1,301),segment(2,230,'4_1'),segment(3,100)] };
  expect(displayRows(report,['wall'],false)).toHaveLength(4);
  const rows = displayRows(report,['wall'],true);
  expect(rows.map(r => r.index)).toEqual([1,2,3]);
  expect(dimension(rows[0]!).layout).toMatchObject({ b:[0,0.301,0] });
});
it('拒收错误版本、跨段、专业错列', () => {
  const p = page();
  expect(() => checkPage({...p,phase:'exact',snapshot:'old',next:null},0,p)).toThrow();
  expect(() => checkPage({...p,phase:'exact',next:null,segments:[segment(3)]},0,p)).toThrow();
  p.segments[0]!.readings[0]!.spec = 0;
  expect(() => checkPage(p,0)).toThrow();
});

it('多批精算按原序替换，持续更新进度', async () => {
  const first={...page(),total:9,segments:Array.from({length:9},(_,i)=>segment(i))};
  function exact(offset:number,n:number,next:number|null) {
    const segments=Array.from({length:n},(_,j)=>{
      const s=segment(offset+j, 200, '6_'+(offset+j+1));
      s.readings[0]!.witness='closest-points';
      return s;
    });
    return {...first,phase:'exact',offset,next,segments};
  }
  vi.mocked(genModelV1Fetch).mockResolvedValueOnce(first).mockResolvedValueOnce(exact(0,8,8)).mockResolvedValueOnce(exact(8,1,null));
  const progress:number[]=[];
  await calculate('1_2',5000,5,new AbortController().signal, r=>{
    progress.push(r.done);
    expect(r.segments).toHaveLength(9);
    if (r.done===9) expect(r.segments.map(s=>s.readings[0]!.target)).toEqual(Array.from({length:9},(_,i)=>'6_'+(i+1)));
  });
  expect(progress).toEqual([0,8,9]);
});

it('覆盖不完整时不给出已核实的最近标注', () => {
  const p = page();
  p.segments[0]!.warnings.push('目标网格缺失');
  p.segments[0]!.readings[0]!.witness = 'closest-points';
  const row = displayRows({ ...p, done: 1 }, ['wall'], false)[0]!;
  expect(row.exact).toBe(false);
  expect(dimension(row).layout).toMatchObject({ authoritativeText: expect.stringContaining('覆盖不全') });
});

it('风险、悬停、最小值的优先级和归属说明相互独立',()=>{
  const p={...page(),done:3,segments:[segment(0,100),segment(1,50),segment(2,0)]};
  const r=displayRows(p,['wall'],false);
  r[2]!.reading.intersects=true;
  r[2]!.reading.pending=true;
  r[2]!.reading.spec=0;
  r[2]!.reading.pending_reason='SITE 未匹配项目专业规则';
  r[2]!.reading.classification_basis={site:'/混合',zone:'/A',source:'世界轴线',axis_from_vertical_deg:0};
  const sorted=priorities(r,r[0]!.id);
  expect(r.map(x=>sorted.get(x.id)?.rank)).toEqual([0,2,1]);
  expect(detail(r[2]!.reading)).toContain('距竖直 0.00°');
  expect(detail(r[2]!.reading)).toContain('SITE 未匹配项目专业规则');
});
