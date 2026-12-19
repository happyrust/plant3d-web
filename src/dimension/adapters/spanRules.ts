export type SpanCondition = {material:string;medium:string;condition:string};
export type SpanRule = SpanCondition & {minOd:number;maxOd:number;maxSpan:number;revision:string};

export function parseSpanTable(text:string):SpanRule[] {
  if(!text.trim())return [];
  const lines=text.trim().split(/\r?\n/);
  if(lines.length>2000)throw new Error('跨度表超过 2000 行，请按专业拆分。');
  return lines.map((line,i)=>{
    const columns=line.split(/[,，\t]/).map(v=>v.trim());
    const [revision,material,medium,condition,min,max,span]=columns;
    const [minOd,maxOd,maxSpan]=[Number(min),Number(max),Number(span)];
    if(columns.length!==7||!revision||!material||!medium||!condition||!min||!max||!span
      || ![minOd,maxOd,maxSpan].every(Number.isFinite)||minOd<0||maxOd<minOd||maxSpan<=0){
      throw new Error('跨度表第 '+(i+1)+' 行缺字段或尺寸无效。');
    }
    return {revision,material,medium,condition,minOd,maxOd,maxSpan};
  });
}

export function spanLimit(table:SpanRule[],inputs:SpanCondition,ods:readonly (number|undefined)[]){
  if(!ods.length||ods.some(d=>!d||!Number.isFinite(d)||d<=0))return;
  const picked=ods.map(d=>table.filter(r=>r.material===inputs.material.trim()&&r.medium===inputs.medium.trim()
    &&r.condition===inputs.condition.trim()&&d!>=r.minOd&&d!<=r.maxOd));
  if(picked.some(list=>list.length!==1))return;
  const rows=picked.map(list=>list[0]!);
  if(new Set(rows.map(x=>x.revision)).size!==1)return;
  return rows.reduce((a,b)=>a.maxSpan<=b.maxSpan?a:b);
}
