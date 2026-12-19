import {describe,expect,it} from 'vitest';

import {compare,csv,documentHtml,rank,status,type Report,type Result} from './report';

const row:Result={key:'1',source:'1_1',target:'1_2',method:'网格',rule:'layout-005',detail:'<img onerror=alert(0)>',actual:49,limit:50,margin:-1,status:'违规'};
const report:Report={project:'AMS',scope:'房间 A',version:'1',generated:'2026-12-20',coverage:[],rows:[row]};
describe('检查报告',()=>{
  it('严格边界、覆盖和排序',()=>{
    expect(status(50,50,true,true)).toBe('违规');
    expect(status(50,50,true)).toBe('接近阈值');
    expect(status(200,50,false)).toBe('待复核');
    expect(rank([row,{...row,key:'2',margin:-4}])[0]!.key).toBe('2');
  });
  it('部分结果不能推断整改完成',()=>{
    expect(compare(report,{...report,rows:[],coverage:['缺失']})[0]!.state).toBe('无法复核');
    expect(compare(report,{...report,rows:[{...row,actual:60,status:'通过'}]})[0]).toMatchObject({state:'已消除，待确认',diff:11});
  });
  it('离线报告转义，导出保留零命中和缺项',()=>{
    expect(documentHtml(report)).not.toContain('<img onerror');
    expect(csv({...report,rows:[],coverage:['缺失']})).toContain('缺失');
    expect(csv({...report,rows:[{...row,detail:'=1+1'}]})).toContain('\'=1+1');
  });
});
