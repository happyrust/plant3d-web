import {beforeEach,describe,it,expect,vi} from 'vitest';

import {scan,readReport} from './scan';

import type {CheckRunRecord} from '@/api/ruleCheckRuns';

const {pairs,room,page}=vi.hoisted(()=>({pairs:vi.fn(),room:vi.fn(),page:vi.fn()}));
vi.mock('@/api/genModelV1Api',()=>({genModelV1SpatialRoomTree:room}));
vi.mock('../insulation/insulatedPairs',()=>({measurePairs:pairs,refKey:(x:string)=>x.replace('/','_')}));
vi.mock('@/api/ruleCheckRuns',()=>({getRuleCheckFindings:page,hasCompleteRuleEvidence:()=>true}));

describe('房间和批次范围',()=>{
  beforeEach(()=>{vi.clearAllMocks();});
  it('多房间共享源管去重，保留房间标签和范围外的相邻管',async()=>{
    room.mockImplementation(async(id:string)=>({
      total_tube_count:1,spatial_state:'ready',truncated_candidates:false,room_status:{unresolved:0},
      rooms:[{refno:id,room_num:'R'+id,specs:[{unit_types:[{units:[{noun:'BRAN',refno:'99_1'}]}]}]}],
    }));
    pairs.mockResolvedValue({rows:[{source:'99_1',target:'99_2',basis:'直管名义间隔',gapMm:30,evidence:'test'}],notes:[]});
    const res=await scan(['1_2','1_3'],true,500,false,new AbortController().signal,()=>{});
    expect(pairs).toHaveBeenCalledTimes(1);
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0]).toMatchObject({rooms:['R1_2','R1_3'],target:'99_2',status:'试算'});
    expect(res.coverage).toEqual([]);
  });
  it('未知段不回退全项目，取消后不展示结果',async()=>{
    const job=new AbortController();
    pairs.mockRejectedValue(new Error('直段缺失'));
    const res=await scan(['99_1'],false,500,true,job.signal,()=>{});
    expect(res.rows).toHaveLength(0);
    expect(res.coverage[0]).toContain('缺失');
    job.abort();
    await expect(scan(['99_2'],false,500,true,job.signal,()=>{})).rejects.toThrow();
    await expect(scan([],false,500,true,new AbortController().signal,()=>{})).rejects.toThrow();
  });
  it('拒绝错版、重复、缺页明细，完整分页后只保留真实测量记录',async()=>{
    const batch={run_id:'r',status:'completed',summary:{total_findings:2},rule_pack_checksum:'s',watermarks:[1]} as unknown as CheckRunRecord;
    const read=()=>readReport(batch,new AbortController().signal);
    const first={run_id:'r',offset:0,total:2,items:[{run_id:'r',rule_id:'r1',source_refno:'1_2',seq:1,fingerprint:'f'}]};
    page.mockResolvedValueOnce({...first,run_id:'wrong'});
    await expect(read()).rejects.toThrow('分页');
    page.mockResolvedValueOnce(first).mockResolvedValueOnce({...first,offset:1});
    await expect(read()).rejects.toThrow('重复');
    page.mockResolvedValueOnce(first).mockResolvedValueOnce({...first,offset:1,items:[]});
    await expect(read()).rejects.toThrow('缺页');
    page.mockResolvedValueOnce(first).mockResolvedValueOnce({...first,offset:1,items:[{...first.items[0],seq:2}]});
    const report=await read();
    expect(report.rows.map(r=>r.key)).toEqual(['f#0','f#1']);
  });
});
