import { describe, expect, it } from 'vitest';
import { nextTick, ref, shallowRef } from 'vue';

import { Box3, Vector3 } from 'three';

import { clearanceRecordsToExternalDimensions } from '../adapters/clearanceExternalDimensions';
import { buildPipeRowGroupRecords } from '../adapters/pipeRowRecords';
import { useClearanceDimensionSync } from '../composables/useClearanceDimensionSync';

import { inspectRows } from './inspection';
import { previewRows } from './preview';
import { inspectionRunner } from './runInspection';
import { selectedScope, tubeScope } from './scope';

import type { Inspection } from './inspection';
import type { RowPreview } from './preview';
import type { ClearanceRecord } from '../domain/clearanceRecord';
import type { SpatialCenterlineResponse } from '@/api/genModelV1Api';

import { ExternalDimensionRegistry } from '@/dimension';

function pipe(n: number, y: number, z = 0, od = 60, a = 0, b = 800, refno = '1_' + n) {
  const segment = 'Head~2_' + n;
  const line: SpatialCenterlineResponse = {
    refno, dbnum: 1, segment_count: 1, centerline_bbox: null, outside_diameter_mm: od,
    source_version: { dbnum: 1, sesno: 10, databases: [] }, warnings: [],
    segments: [{ refno: segment, implicit: true, noun: 'TUBI', order: 1, start: { x:a,y,z }, end: { x:b,y,z },
      length_mm: b-a, outside_diameter_mm: od,
      diameter_evidence: { source: 'catalogue', catalogue_od_mm: od, arrive_bore_mm: null } }],
  };
  return { branch: { refno, tubes: [{ key: refno + '#' + refno + '-2_' + n + '#1', segment }] }, line };
}
const job = (lines: Inspection['lines'], extra: Partial<Inspection> = {}): Inspection =>
  ({ lines, kind: 'scene', holes: [], maxAdjacent: 1000, minCommon: 300, ...extra });
const trio = () => [pipe(1,0),pipe(2,200),pipe(3,450)];
const ready = (input: Inspection) => inspectRows(input).rows.filter(r => r.state === 'ready');

describe('按检查范围识别排管', () => {
  it('输入乱序，两种排法只出一条同截面的尺寸链', () => {
    const input = job([...trio(),pipe(4,650)].reverse());
    const rows = ready(input);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.group.alignMode).toBe('center');
    expect(rows[0]!.group.pairs.map(p => p.signedGapMm)).toEqual([140,190,140]);
    expect(rows[0]!.group.pairs.every(p => p.section.sectionT === 400)).toBe(true);
  });
  it('三根异径管底对齐，不把只有两个成员的竞争线当成冲突', () => {
    const [r] = ready(job([pipe(1,0,30),pipe(2,230,60,120),pipe(3,470,40,80)]));
    expect(r?.group.alignMode).toBe('bottom');
    const gaps = new Map(r!.group.pairs.map(pair => [
      [pair.source.branRefno, pair.target.branRefno].sort().join(','), pair.signedGapMm,
    ]));
    expect(gaps.get('1_1,1_2')).toBeCloseTo(Math.hypot(230,30)-90);
    expect(gaps.get('1_2,1_3')).toBeCloseTo(Math.hypot(240,20)-100);
  });
  it('手选两根允许测量，自动检查保留候选，U 形两腿只计一个 BRAN', () => {
    const two = trio().slice(0,2);
    expect(ready(job(two))).toHaveLength(0);
    expect(inspectRows(job(two)).rows[0]?.state).toBe('candidate');
    expect(ready(job(two,{kind:'selection'}))).toHaveLength(1);
    expect(ready(job([...two,pipe(3,400,0,60,0,800,'1_1')]))).toHaveLength(0);
  });
  it('远端点和同区无关管段均不切断并排 800 mm 的区间', () => {
    for (const y of [40000, 900]) {
      const rows = ready(job([...trio(),pipe(4,y,510,60,270,530)]));
      expect(rows[0]?.group.section.axialEndMm).toBe(800);
      expect(rows[0]?.group.pairs).toHaveLength(2);
    }
  });
  it('A、B 及 B、C 分段搭接，不能凭跨区并集凑足三根', () => {
    expect(ready(job([pipe(1,0,0,60,0,380),pipe(2,240),pipe(3,440,0,60,400,800)]))).toHaveLength(0);
  });
  it('隐藏中间管后按剩余三根排序，手选直段可量短区段', () => {
    const result = ready(job([pipe(1,0),pipe(3,500),pipe(4,800)]));
    expect(result[0]?.group.pairs.map(p=>p.centerDistanceMm).sort((a,b)=>a-b)).toEqual([300,500]);
    const lines = [pipe(1,0), pipe(2,120),pipe(3,300,0,60,0,180)];
    expect(ready(job(lines))).toHaveLength(0);
    expect(ready(job(lines,{kind:'tubes'})).length).toBeGreaterThan(0);
  });
  it('房间截断保留两截，矩阵轴反向，缺口两侧分别成排', () => {
    const lines = trio().map(({branch,line},i) => {
      const y = line.segments[0]!.start.y;
      const cut = { axis: { a: [800,y,0] as [number,number,number],b: [0,y,0] as [number,number,number],lengthMm:800 },
        pieces: [[0,0.4],[0.6,1]] as [number,number][] };
      return { branch: { refno:branch.refno, tubes:[{...branch.tubes[0]!,cut,key:'tube'+i}] },line };
    });
    const rows = ready(job(lines));
    expect(rows.map(r=>r.group.section.sectionT).sort()).toEqual([160,640]);
  });
  it('局部失败只挡住附近排，空间范围不明时禁止所有正式标注', () => {
    const lines = [...trio(),pipe(4,5000),pipe(5,5300),pipe(6,5800)];
    expect(ready(job(lines,{holes:[{reason:'缺口',box:{min:{x:100,y:100,z:0},max:{x:300,y:160,z:10}}}]}))).toHaveLength(1);
    expect(ready(job(lines,{holes:[{reason:'未知'}]}))).toHaveLength(0);
  });
  it('远景收起到一条摘要，近景标注管壁间隔，重叠单独标记', () => {
    const make = (input:Inspection) => ready(input).map(row=>({...row,records:buildPipeRowGroupRecords(row.group,
      {sesnoByBran:{},computedAt:new Date(0)})}));
    const rows=make(job(trio()));
    expect(previewRows(rows,()=>true,'both',new Set()).records).toHaveLength(4);
    const far=previewRows(rows,()=>true,'gap',new Set([rows[0]!.group.key]));
    expect(far.notes).toHaveLength(1);
    expect(far.notes[0]!.sourceLabel).toContain('140mm');
    const hidden=previewRows(rows,()=>false,'gap',new Set());
    expect(hidden.mask.size).toBe(4);
    expect(hidden.records).toHaveLength(0);
    const overlap=previewRows(make(job([pipe(1,0),pipe(2,40),pipe(3,200)])),()=>true,'gap',new Set());
    const rendered = clearanceRecordsToExternalDimensions(overlap.records, { pipeRowMetric: overlap.metric });
    expect(rendered.records.some(r => r.sourceLabel.includes('名义重叠'))).toBe(true);
    expect(rendered.records).toHaveLength(2);
  });
});
it('可见管身按身份去重，隔离外、手动隐藏和 HANG 排除，缺键有诊断', () => {
  const a=trio()[0]!.branch;
  const object={objectId:'a',owner:a.refno,key:a.tubes[0]!.key,noun:'BRAN',invalid:false};
  const mock = {isObjectVisible:(id:string)=> id!=='b',getObject:()=>({boundingBox:new Box3(new Vector3(),new Vector3(1,1,1))})};
  const scope=tubeScope(mock as unknown as Parameters<typeof tubeScope>[0],
    [object,object,{...object,objectId:'b',key:undefined},{...object,noun:'HANG'},
      {...object,key:undefined},{...object,key:'hidden'}],()=>undefined,key=>key==='hidden');
  expect(scope.branches[0]?.tubes).toHaveLength(1);
  expect(scope.holes).toHaveLength(1);
});
it('中心线最多并发两根，范围切换复用同版数据，失效后重新读取', async () => {
  let peak=0, pending=0, requests=0;
  const runner=inspectionRunner(async id=>{
    peak=Math.max(peak,++pending);
    requests++;
    await Promise.resolve();
    pending--;
    return pipe(Number(id.slice(2)),requests*200).line;
  },async input=>inspectRows(input));
  const scope=selectedScope(['1_1','1_2','1_3','1/3']);
  for (const n of [3,3,6]) {
    if(n===6)runner.invalidate();
    await runner.run(scope,job([]),()=>{});
    expect(requests).toBe(n);
  }
  expect(peak).toBe(2);
});
it('取消中断晚到的请求', async () => {
  const runner=inspectionRunner(async ()=>pipe(1,0).line,async input=>inspectRows(input));
  const result=runner.run(selectedScope(['1_1','1_2']),job([]),()=>{});
  runner.cancel();
  await expect(result).rejects.toMatchObject({name:'AbortError'});
});
for(const count of [100,500,1000]) {
  it('空间分离的管廊检查 ' + count + ' 根',()=>{
    const lines=Array.from({length:count},(_,i)=>pipe(i+1,Math.floor(i/5)*5000+(i%5)*200));
    const rows=ready(job(lines));
    expect(rows).toHaveLength(count/5);
    expect(rows.reduce((n,r)=>n+r.group.pairs.length,0)).toBe(count/5*4);
  });
}

it('截面有两种相交排向，不自动生成互相冲突的标注', () => {
  const input = job([pipe(1,0), pipe(2,250), pipe(3,500),
    pipe(4,0,250), pipe(5,250,250), pipe(6,500,250),
    pipe(7,0,500), pipe(8,250,500), pipe(9,500,500)]);
  const rows = inspectRows(input).rows;
  expect(rows.some(r => r.state === 'candidate')).toBe(true);
  expect(rows.filter(r => r.state === 'ready')).toHaveLength(0);
});

it('缺外径时仍量中心距，预览不伪造间隔', () => {
  const lines = trio();
  const middle = lines[1]!.line.segments[0]!;
  middle.diameter_evidence = { source: 'missing', catalogue_od_mm: null, arrive_bore_mm: null };
  middle.outside_diameter_mm = null;
  const rows = ready(job(lines)).map(row => ({ ...row, records: buildPipeRowGroupRecords(row.group,
    { sesnoByBran: {}, computedAt: new Date(0) }) }));
  const display = previewRows(rows, () => true, 'gap', new Set());
  const rendered = clearanceRecordsToExternalDimensions(display.records, { pipeRowMetric: display.metric });
  expect(rendered.records.map(r => 'authoritativeText' in r.layout && r.layout.authoritativeText))
    .toEqual(expect.arrayContaining(['缺外径 · 中心距 200mm', '缺外径 · 中心距 250mm']));
  expect(display.notes).toHaveLength(0);
});

it('新任务先完成时，旧任务不能交付结果', async () => {
  let first = true;
  let release!: (value: ReturnType<typeof inspectRows>) => void;
  const old = new Promise<ReturnType<typeof inspectRows>>(resolve => { release = resolve; });
  let started!: () => void;
  const wait = new Promise<void>(resolve => { started = resolve; });
  const runner = inspectionRunner(async id => pipe(Number(id.slice(2)), Number(id.slice(2))*100).line, async input => {
    if (!first) return inspectRows(input);
    first = false;
    started();
    return old;
  });
  const early = runner.run(selectedScope(['1_1','1_2']), job([]), () => {});
  await wait;
  const late = await runner.run(selectedScope(['1_1','1_2','1_3']), job([]), () => {});
  expect(late.checked).toBe(3);
  release(inspectRows(job([])));
  await expect(early).rejects.toMatchObject({ name: 'AbortError' });
});

it('重复的直段端点缺少对应序号时不得把两次出现当成同一段', () => {
  const lines = trio();
  const line = lines[1]!.line;
  line.segments.push({ ...line.segments[0]!, order: 2 });
  line.segment_count++;
  const result = inspectRows(job(lines));
  expect(result.warnings.join(' ')).toContain('无法唯一对应');
  expect(result.rows.every(r => r.state === 'unverified')).toBe(true);
});

it('缺少版本证据的中心线不跨轮缓存', async () => {
  let reads = 0;
  const runner = inspectionRunner(async ref => {
    reads++;
    const line = pipe(Number(ref.slice(2)), 0).line;
    line.source_version = null;
    return line;
  }, async input => inspectRows(input));
  const scope = selectedScope(['1_1', '1_2']);
  const settings = { maxAdjacent: 1000, minCommon: 300 };
  await runner.run(scope, settings, () => {});
  await runner.run(scope, settings, () => {});
  expect(reads).toBe(4);
});

it('显式隔离外的管道不参加场景检查，普通半透明或镜头外管道仍按显隐判定', () => {
  const layer = { isObjectVisible: () => true, getObject: () => ({}) };
  const tubes = trio().map(({ branch }) => ({
    owner: branch.refno, objectId: branch.refno, key: branch.tubes[0]!.key, noun: 'BRAN', invalid: false,
  }));
  const scope = tubeScope(layer as unknown as Parameters<typeof tubeScope>[0], tubes,
    () => undefined, () => false, undefined, refno => refno === '1_2');
  expect(scope.branches.map(b => b.refno)).toEqual(['1_1', '1_3']);
  expect(scope.holes).toHaveLength(0);
});

describe('已保留管排与近景预览', () => {
  it.each([[120, '60mm'], [60, '名义接触'], [40, '名义重叠 20 mm'], [187, '缺外径']] as const)(
    '中心距 %i mm 保留后仍有两个可见读数', (spacing, expected) => {
      const lines = [pipe(1, 0), pipe(2, spacing), pipe(3, spacing * 2)];
      if (spacing === 187) {
        const tube = lines[1]!.line.segments[0]!;
        tube.diameter_evidence = { source: 'missing', catalogue_od_mm: null, arrive_bore_mm: null };
        tube.outside_diameter_mm = null;
      }
      const group = ready(job(lines))[0]!.group;
      const saved = buildPipeRowGroupRecords(group, { sesnoByBran: {}, computedAt: new Date(0) });
      expect(saved).toHaveLength(4);
      const result = clearanceRecordsToExternalDimensions(saved);
      expect(result.records).toHaveLength(2);
      for (const record of result.records) {
        const label = 'lines' in record.layout ? record.layout.formattedLabel
          : 'authoritativeText' in record.layout ? record.layout.authoritativeText : '';
        expect(label).toContain(expected);
        expect(record.pipeRow).toBe(true);
        expect(record.modelRefs?.length).toBeGreaterThan(1);
        if (spacing === 187) expect(label).toContain('中心距');
      }
    });
});

it.each([60, 40, 187])('重开后异常读数与临时预览相同且不重复，中心距 %i mm', async spacing => {
  const lines = [pipe(1, 0), pipe(2, spacing), pipe(3, 2 * spacing)];
  if (spacing === 187) {
    const seg = lines[1]!.line.segments[0]!;
    seg.outside_diameter_mm = null;
    seg.diameter_evidence = { source: 'missing', catalogue_od_mm: null, arrive_bore_mm: null };
  }
  const findings = ready(job(lines)).map(row => ({ ...row, records: buildPipeRowGroupRecords(row.group,
    { sesnoByBran: {}, computedAt: new Date(0) }) }));
  const records = findings.flatMap(f => f.records);
  const hidden = new Set<string>();
  const make = () => previewRows(findings, () => true, 'gap', new Set(), hidden);
  const rowPreview = shallowRef<RowPreview | null>(make());
  const visibleRecords = shallowRef<ClearanceRecord[]>([]);
  const registry = new ExternalDimensionRegistry();
  const sync = useClearanceDimensionSync(shallowRef({ replaceExternalSource: registry.replaceSource.bind(registry) }),
    { visibleRecords, showAnnotations: ref(true) }, undefined, { rowPreview });
  const labels = () => registry.snapshot.visibleRecords.map(({ id, layout }) => [id,
    'lines' in layout ? layout.formattedLabel : 'authoritativeText' in layout ? layout.authoritativeText : '']);
  try {
    const before = labels();
    expect(before).toHaveLength(2);
    visibleRecords.value = records;
    await nextTick();
    expect(labels()).toEqual(before);
    rowPreview.value = null;
    await nextTick();
    expect(labels()).toEqual(before);
    registry.setLayerVisible('pipe-row', false);
    expect(labels()).toEqual([]);
    expect(registry.visibleRecord(before[0]![0]!)).toBeUndefined();
    rowPreview.value = make();
    await nextTick();
    registry.setLayerVisible('pipe-row', true);
    expect(labels()).toEqual(before);
    registry.syncModelVisibility(ref => ref !== '1_2');
    expect(labels()).toEqual([]);
    registry.syncModelVisibility(() => true);
    expect(labels()).toEqual(before);
  } finally {
    sync.stop();
  }
});
