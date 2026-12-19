export type Status = '违规'|'接近阈值'|'通过'|'待复核'|'试算';
export type Result = {
  key:string; rule:string; source:string; target:string; actual?:number; limit?:number; margin?:number;
  status:Status; method:string; detail:string; rooms?:string[]; seq?:number; run?:string; image?:string;
};
export type Report = {
  project:string; scope:string; version:string; generated:string; coverage:string[]; rows:Result[];
};
export const colors: Record<Status,string>={'违规':'#b42318','接近阈值':'#b55d00','通过':'#13795b','待复核':'#596877','试算':'#125582'};
export function status(gap:number,threshold:number,complete:boolean,strict=false):Status{
  if(!complete || !Number.isFinite(gap) || !Number.isFinite(threshold))return '待复核';
  if(gap<threshold || strict && gap===threshold)return '违规';
  return gap<=threshold*1.1?'接近阈值':'通过';
}
export function rank(rows:Result[]){
  const order=Object.keys(colors);
  return [...rows].sort((a,b)=>order.indexOf(a.status)-order.indexOf(b.status)
    || (a.margin??Infinity)-(b.margin??Infinity) || (a.actual??Infinity)-(b.actual??Infinity) || a.key.localeCompare(b.key));
}
export function compare(before:Report,after:Report){
  const previous=new Map(before.rows.map(row=>[row.key,row]));
  const compatible=before.project===after.project && before.scope===after.scope && before.version===after.version
    && !before.coverage.length && !after.coverage.length;
  const changes=after.rows.map(row=>{
    const old=previous.get(row.key);
    previous.delete(row.key);
    const comparable=compatible && row.status!=='待复核' && old?.status!=='待复核' && old?.method===row.method;
    const diff=comparable && old?.actual!=null && row.actual!=null?row.actual-old.actual:undefined;
    const state=!compatible||row.status==='待复核'||row.status==='试算'?'无法复核':!old?'新增':!comparable?'无法复核':
      old.status==='违规' && row.status!=='违规'?'已消除，待确认':row.status==='违规'&&old.status!=='违规'?'新增违规':'持续存在';
    return {row,old,diff,state};
  });
  for(const old of previous.values())changes.push({row:old,old,diff:undefined,state:compatible && old.status==='违规'?'未再检出，待确认':'无法复核'});
  return changes;
}
const text=(v:unknown)=>v==null?'':String(v);
const html=(v:unknown)=>text(v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const quoted=(v:unknown)=>'"'+(typeof v==='string' && /^[\s]*[=+@-]/.test(v)?'\'':'')+text(v).replace(/"/g,'""')+'"';
function table(report:Report){
  return [['状态','规则','来源','目标','测量 mm','要求 mm','余量 mm','房间','计算方式','依据','批次','序号','项目','范围','规则版本','生成时间','未检查原因'],
    ...(report.rows.length?report.rows.map(row=>[row.status,row.rule,row.source,row.target,row.actual,row.limit,row.margin,row.rooms?.join('、'),
      row.method,row.detail,row.run,row.seq]):[['未检出','','','','','','','','','','','']])
      .map(row=>[...row,report.project,report.scope,report.version,report.generated,report.coverage.join('、')])];
}
export function csv(report:Report){return '\uFEFF'+table(report).map(row=>row.map(quoted).join(',')).join('\r\n');}
export function documentHtml(report:Report){
  const [header,...values]=table(report);
  const cells=(row:unknown[],tag:string)=>row.slice(0,12).map(x=>'<'+tag+'>'+html(x)+'</'+tag+'>').join('');
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>工程净空检查报告</title>'+
    '<style>body{font:14px/1.6 system-ui,sans-serif;margin:3%;color:#173950}h1{color:#125582}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccdbe2;padding:6px;overflow-wrap:anywhere}th{background:#e6f1f8}tr,figure{break-inside:avoid}img{max-width:90%;max-height:450px}input{padding:8px;min-width:280px} @page{size:A4 landscape;margin:12mm}@media print{input{display:none}body{font-size:10px}}</style>'+
    '<h1>工程净空检查报告</h1><p>'+[report.project,report.scope,report.version,report.generated].map(html).join('　')+'</p>'+
    '<p>记录 '+report.rows.length+' 条　'+Object.keys(colors).map(s=>s+' '+report.rows.filter(r=>r.status===s).length).join('　')+'</p>'+
    '<p>范围说明　'+(report.coverage.length?report.coverage.map(html).join('、'):'按批次记录复核，未检出不代表全项目通过')+'</p>'+
    '<input placeholder="按构件、规则、状态筛选" oninput="for(const r of document.querySelectorAll(\'tbody tr\'))r.hidden=!r.textContent.includes(this.value)">'+
    '<table><thead><tr>'+cells(header!,'th')+'</tr></thead><tbody>'+values.map(r=>'<tr>'+cells(r,'td')+'</tr>').join('')+'</tbody></table>'+
    report.rows.filter(r=>r.image && /^data:image\/(?:jpeg|png);base64,[a-zA-Z0-9+/=]+$/.test(r.image)).map(r=>
      '<figure><figcaption>'+html(r.source+' ↔ '+r.target+' · '+r.rule)+'</figcaption><img src="'+html(r.image)+'"></figure>').join('')+
    '<p>校核人 __________________　　 日期 __________________　　 审核人 __________________</p></html>';
}
export function download(report:Report,format:'html'|'csv'|'pdf'){
  if(format==='pdf'){
    const popup=window.open('','_blank');
    if(!popup)throw new Error('请允许打开报告窗口，再选择另存为 PDF。');
    popup.opener=null;
    popup.document.open();
    popup.document.write(documentHtml(report));
    popup.document.close();
    void Promise.all([...popup.document.images].map(img=>img.decode().catch(()=>undefined))).then(()=>popup.print());
    return;
  }
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([format==='html'?documentHtml(report):csv(report)],{type:'text/'+format+';charset=utf-8'}));
  a.download='工程净空-'+report.generated.slice(0,10)+'.'+format;
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000);
}
