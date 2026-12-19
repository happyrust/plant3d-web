import { describe, expect, it } from 'vitest';

import { BoxGeometry, Matrix4 } from 'three';

import {
  axisDistances, clearanceLabel, manualGap, meshSection, nearestSupport, supportDimension, supportMesh, tubeAtStation,
  type SupportMesh, type SupportPoint,
} from './supportClearance';

import type { SpatialCenterlineSegment } from '@/api/genModelV1Api';

const pipe: SpatialCenterlineSegment = {
  refno: '1_2~1_4', noun: 'TUBI', order: 3, implicit: true, length_mm: 2000, outside_diameter_mm: 100,
  diameter_evidence: { source: 'catalogue', catalogue_od_mm: 100, arrive_bore_mm: 80 },
  start: { x: -1000, y: 0, z: 0 }, end: { x: 1000, y: 0, z: 0 },
};
const station: SupportPoint = { attachment: '1_3', hanger: '2_1', point: [0, 0, 0], along: 1000, segment: 1, tube: pipe };
const box = (ref: string, y: number, z: number, width: number, height: number, x = 0): SupportMesh => {
  const geometry = new BoxGeometry(200, width, height);
  return supportMesh(ref, 'PANE', {
    positions: new Float32Array(geometry.getAttribute('position').array), indices: new Uint32Array(geometry.index!.array),
  }, new Matrix4().makeTranslation(x, y, z).toArray())!;
};
const tube = box('1_1', 0, 0, 100, 100);
const iso = { index: 1, members: ['1_2','1_3','1_2~1_4','1_4','1_5'], axis: { from: [-1000, 0, 0], to: [1000, 0, 0] }, cheight_mm: 1, od_mm: 100 } as const;

describe('支架截面测量', () => {
  it('同一实际管段内定位弯头、三通接口和焊口，禁止跨弯头或跨直段', () => {
    const rows = axisDistances(station, new Map([['1_2','ELBO'],['1_4','TEE']]), [
      { key: '1_5', point: [220, 0, 0] }, { key: '1_6', point: [2000, 0, 0] }, { key: '1_7', point: [10, 5, 0] },
    ]);
    expect(rows.map(r => [r.kind, r.value])).toEqual([['弯头接口',1000],['三通接口',1000],['焊口',220]]);
    expect(supportDimension(rows[0]!).layout).toMatchObject({ lines: [{ from: [0,0,0], to: [-1,0,0] }] });
  });
  it('不以直段轴延长线或不唯一管段代替实际管身', () => {
    expect(tubeAtStation(station, iso, [pipe])).toEqual(pipe);
    expect(tubeAtStation(station, iso, [pipe, pipe])).toBeUndefined();
    expect(tubeAtStation({ ...station, point: [1001, 0, 0] }, iso, [pipe])).toBeUndefined();
    expect(tubeAtStation(station, iso, [{ ...pipe, implicit: false }])).toBeUndefined();
  });
  it('从相同站位沿上下及两侧找首个实体，保留下方支承和上方限制面', () => {
    const parts = [box('2_2',0,-60,200,10), box('2_3',0,-90,200,10), box('2_4',0,80,200,10),
      box('2_5',80,0,20,50), box('2_6',-60,0,10,40)];
    const rows = meshSection(station, tube, parts);
    expect(rows.map(r => [r.kind,r.value,r.target])).toEqual([
      ['管底至下方支承候选面',5,'2_2'],['管顶至上层限制面',25,'2_4'],
      ['侧向一',5,'2_6'],['侧向二',20,'2_5'],
    ]);
    expect(rows[0]).toMatchObject({ from: [0,0,-50], to: [0,0,-55] });
    expect(manualGap(station,-40)?.value).toBe(-10);
    expect(manualGap(station,NaN)).toBeUndefined();
    expect(clearanceLabel(manualGap(station,-50)!)).toContain('接触');
    expect(clearanceLabel(manualGap(station,-40)!)).toContain('疑似干涉');
  });
  it('错位及缺几何不补零，保留有符号接触和侵入值', () => {
    expect(meshSection(station,tube,[box('3_3',0,-60,200,10,500)])).toEqual([]);
    expect(meshSection(station,tube,[])).toEqual([]);
    const rows = meshSection(station,tube,[box('2_2',0,-55,200,10), box('2_3',0,48,200,10)]);
    expect(rows[0]?.value).toBe(0);
    expect(rows[1]?.value).toBe(-7);
    expect(clearanceLabel(rows[0]!)).toContain('接触');
    expect(clearanceLabel(rows[1]!)).toContain('疑似干涉');
    expect(supportDimension(rows[0]!).layout).toMatchObject({ lines: [], tag: { dot: true } });
  });

  it('整段最近点包含斜向与局部偏移，网格相交时显示复核', () => {
    const corner = box('3_2',58,59,10,10,150);
    const row = nearestSupport(station,tube,[corner]);
    expect(row?.value).toBeCloseTo(5,5);
    expect(row?.target).toBe('3_2');
    expect(nearestSupport(station,tube,[box('3_2',0,45,200,20)])?.value).toBe(0);
    expect(nearestSupport(station,tube,[])).toBeUndefined();
  });

  it('侧向竖管不产生虚构管底或标高试算，斜管按同一平面位置测竖向距离', () => {
    const vertical = { ...station, tube: { ...pipe, start: { x:0, y:0, z:-1000 }, end: { x:0, y:0, z:1000 } } };
    expect(manualGap(vertical,-50)).toBeUndefined();
    expect(meshSection(vertical, tube, [box('2_2',0,-60,200,10)])).toEqual([]);
    const incline = { ...station, tube: { ...pipe, start: { x:-800, y:0, z:-600 }, end: { x:800, y:0, z:600 } } };
    expect(manualGap(incline,-72.5)?.value).toBeCloseTo(10);
    expect(manualGap({ ...station, tube: { ...pipe, diameter_evidence: undefined } },-90)).toBeUndefined();
  });
});
