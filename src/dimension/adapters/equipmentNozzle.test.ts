import { describe, expect, it } from 'vitest';

import { equipmentNozzles, nozzleDimension } from './equipmentNozzle';

import type { ElementPtsetItem, ElementPtsetPoint, ElementPtsetResponse } from '@/api/genModelV1Api';

const design = { dbnum: 7, sesno: 4, db_type: 'DESI' };
const catalogue = { dbnum: 8, sesno: 3, db_type: 'CATA' };
const version = { dbnum: 7, sesno: 4, databases: [design, catalogue, { ...catalogue, dbnum: 9 }] };
const p1: ElementPtsetPoint = { number: 1, noun: 'PTAX', pt: [12, 5, -3], dir: [1, 0, 0], bore: 150 };

function sample(): ElementPtsetResponse {
  const nozzle: ElementPtsetItem = {
    refno: '1/2', noun: 'NOZZ', name: null, unit: 'mm', dbnum: 7,
    catalogue: { component: '2/3', point_set: '2/4' }, points: [structuredClone(p1)], unresolved: [],
    world_transform: [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 1000, -2000, 3000, 1],
  };
  return {
    ...nozzle, refno: '1/1', noun: 'EQUI', source: 'e3d-model', catalogue: null, points: [],
    source_version: { dbnum: 7, sesno: 4, databases: [{ ...catalogue }, { ...design }] },
    members: [nozzle],
  };
}

describe('设备管嘴目录 P1', () => {
  it('核对点集所读各库，允许设备包额外读取目录库。只对点应用平移，按设计米标记中心', () => {
    const data = sample();
    const member = data.members![0]!;
    member.points.unshift({ ...p1, number: 2, dir: [-1, 0, 0] });
    member.unresolved.push({ number: 3, reason: '缺值' });
    data.members!.push({ ...member, noun: 'SUBE', refno: '1/3' }, { ...member, refno: '1/4', catalogue: null });
    const result = equipmentNozzles('1_1', version, data);
    expect(result).toEqual({ skipped: 1, nozzles: [{
      id: 'equipment-nozzle:1_1:1_2', component: '1_2', point: [995, -1988, 2997], direction: [0, 1, 0], bore: 150,
    }] });
    const tag = nozzleDimension(result.nozzles[0]!);
    expect(tag).toMatchObject({
      source: 'equipment-nozzle', category: 'annotation', role: 'external-reference',
      layout: {
        lines: [], arrowLines: [], labelAnchor: [0.995, -1.988, 2.997],
        tag: {
          target: [0.995, -1.988, 2.997], dot: true, subject: '1_2', away: [0, 1, 0],
          lines: [{ text: expect.stringContaining('P1') }, { text: expect.stringContaining('-1988') },
            { text: expect.stringContaining('0 / 1 / 0') }],
        },
      },
    });
  });

  it.each(['PTCA', 'PTMI', 'PTPOS'])('接受已求值且含通径的 %s 目录点', noun => {
    const data = sample();
    data.members![0]!.points[0]!.noun = noun;
    expect(equipmentNozzles('1_1', version, data).nozzles[0]?.point).toEqual([995, -1988, 2997]);
  });

  it('目录 P1 可以恰好在原点。缺 P1 时不从变换矩阵推测管嘴中心', () => {
    const data = sample();
    const member = data.members![0]!;
    member.points[0]!.pt = [0, 0, 0];
    expect(equipmentNozzles('1_1', version, data).nozzles[0]?.point).toEqual([1000, -2000, 3000]);
    member.points = [];
    member.catalogue = null;
    data.source_version!.databases = [design];
    expect(equipmentNozzles('1_1', version, data)).toEqual({ nozzles: [], skipped: 1 });
    data.members = [];
    expect(equipmentNozzles('1_1', version, data)).toEqual({ nozzles: [], skipped: 0 });
  });

  it('有目录 P1 却没有任何目录库会话时不能标为已核实', () => {
    const data = sample();
    data.source_version!.databases = [design];
    expect(() => equipmentNozzles('1_1', version, data)).toThrow('目录库');
  });

  it('拒绝错误主体、缺少依赖、版本不一致和重复管嘴', () => {
    const invalid: ((data: ElementPtsetResponse) => void)[] = [
      d => { d.refno = '1/3'; },
      d => { d.noun = 'SUBE'; },
      d => { d.source = 'history'; },
      d => { d.unit = 'm'; },
      d => { delete d.members; },
      d => { d.source_version = null; },
      d => { d.source_version!.sesno++; },
      d => { d.source_version!.databases![1]!.sesno++; },
      d => { d.dbnum++; },
      d => { d.source_version!.databases = []; },
      d => { d.source_version!.databases!.pop(); },
      d => { d.source_version!.databases![0]!.sesno++; },
      d => { d.source_version!.databases![0]!.db_type = 'DESI'; },
      d => { d.source_version!.databases!.push(catalogue); },
      d => { d.source_version!.databases!.push({ ...catalogue, dbnum: 11 }); },
      d => { d.members!.push({ ...d.members![0]!, refno: '=1_2' }); },
    ];
    for (const corrupt of invalid) {
      const data = sample();
      corrupt(data);
      expect(() => equipmentNozzles('1_1', version, data)).toThrow();
    }
    expect(() => equipmentNozzles('1_1', { ...version, databases: [...version.databases, design] }, sample())).toThrow();
  });

  it('跳过非直属同库管嘴、不可靠的目录点、通径和非刚体变换', () => {
    const invalid: Partial<ElementPtsetItem>[] = [
      { dbnum: 8 }, { refno: '0/0' }, { refno: '1/1' }, { unit: 'm' },
      { catalogue: { component: '2/3', point_set: '0/0' } },
      { points: [p1, p1] }, { unresolved: [{ number: 1, reason: '未解析' }] },
      { points: [{ ...p1, number: 2 }] }, { points: [{ ...p1, noun: 'UNKNOWN' }] },
      { points: [{ ...p1, pt: [1, NaN, 0] }] }, { points: [{ ...p1, dir: [0, 0, 2] }] },
      { points: [{ ...p1, dir: [0, 0, Infinity] }] }, { points: [{ ...p1, bore: null }] },
      { points: [{ ...p1, bore: 0 }] }, { points: [{ ...p1, bore: NaN }] },
      { world_transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 100, 0, 0, 1] },
      { world_transform: [1, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
    ];
    for (const patch of invalid) {
      const data = sample();
      Object.assign(data.members![0]!, patch);
      expect(equipmentNozzles('1_1', version, data)).toEqual({ nozzles: [], skipped: 1 });
    }
  });
});
