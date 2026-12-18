import { describe, expect, it } from 'vitest';

import { branchPorts, portDimension } from './branchPort';

import type { ElementPtsetResponse } from '@/api/genModelV1Api';

const version = { dbnum: 7, sesno: 4, databases: [{ dbnum: 7, sesno: 4, db_type: 'DESI' }, { dbnum: 8, sesno: 3, db_type: 'CATA' }] };
const sample = (): ElementPtsetResponse => {
  const base = {
    dbnum: 7, name: null, unit: 'mm', points: [], unresolved: [], catalogue: null,
    world_transform: [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 100, 200, 300, 1],
  };
  return {
    ...base, source: 'e3d-model', refno: '1/1', noun: 'BRAN', source_version: structuredClone(version),
    members: [{ ...base, refno: '1/2', noun: 'TEE', catalogue: { component: '3/1', point_set: '3/2' },
      points: [
        { number: 1, noun: 'PTAX', pt: [-10, 0, 0], dir: [-1, 0, 0], bore: 50 },
        { number: 2, noun: 'PTAX', pt: [10, 0, 0], dir: [1, 0, 0], bore: 50 },
        { number: 3, noun: 'PTAX', pt: [0, 20, 0], dir: [0, 1, 0], bore: 15 },
      ] }],
  };
};
describe('支口目录点核验', () => {
  it('将局部点转为设计坐标并以米绘制，保留 P2 到 P3 的夹角', () => {
    const result = branchPorts('1_1', version, sample());
    expect(result.ports[0]).toMatchObject({ intersection: [100, 200, 300], port: [80, 200, 300], angleDeg: 90, bore: 15 });
    expect(portDimension(result.ports[0]!).layout).toMatchObject({ tag: { target: [0.08, 0.2, 0.3] } });
  });
  it('支管座同点仍有可靠轴向，三通不可用重合端点', () => {
    const d = sample(), m = d.members![0]!;
    m.points[0]!.pt = m.points[1]!.pt = [0, 0, 0];
    expect(branchPorts('1_1', version, d).skipped).toBe(1);
    m.noun = 'OLET';
    expect(branchPorts('1_1', version, d).ports).toHaveLength(1);
    m.noun = 'VALV';
    expect(branchPorts('1_1', version, d).ports).toEqual([]);
  });
  it('XY 斜向支口保留钝角，不按锐角折返', () => {
    const d = sample(), c = d.members![0]!.points[2]!;
    c.pt = [-10, 10, 0];
    c.dir = [-Math.SQRT1_2, Math.SQRT1_2, 0];
    expect(branchPorts('1_1', version, d).ports[0]?.angleDeg).toBeCloseTo(135);
  });
  it('拒绝失效会话及错误归属', () => {
    const d = sample();
    expect(() => branchPorts('1_3', version, d)).toThrow();
    d.source_version!.databases![1]!.sesno++;
    expect(() => branchPorts('1_1', version, d)).toThrow();
  });
  it('不为损坏变换、错轴、缺失和重复支口生成标注', () => {
    for (const broken of [0, 1, 2, 3, 4]) {
      const d = sample(), m = d.members![0]!;
      if (broken === 0) m.world_transform[0] = NaN;
      if (broken === 1) m.points[2]!.pt[2] = 4;
      if (broken === 2) m.points.pop();
      if (broken === 3) m.points.push(m.points[2]!);
      if (broken === 4) m.points[2]!.dir = [1, 0, 0];
      expect(branchPorts('1_1', version, d)).toEqual({ ports: [], skipped: 1 });
    }
  });
});
