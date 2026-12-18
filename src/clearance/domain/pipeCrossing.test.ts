import { describe, expect, it } from 'vitest';

import { pipeCrossing } from './pipeCrossing';

import type { SpatialCenterlineResponse } from '@/api/genModelV1Api';

import { elboToCurvedWallResponse } from '@/clearance/testing/surfaceClearanceFixtures';

const point = (x: number, y: number, z: number) => ({ x, y, z });

function sample() {
  const surface = elboToCurvedWallResponse();
  surface.source.noun = surface.target.noun = 'BRAN';
  surface.source.refno = '1/1';
  surface.target.refno = '1/2';
  surface.result = {
    ...surface.result!, distance_mm: 100, source_point: point(0, 0, 50), target_point: point(0, 0, 150),
    source_leaf_refno: '1/1', target_leaf_refno: '1/2', target_leaf_noun: 'TUBI',
  };
  function tube(refno: string, start: ReturnType<typeof point>, end: ReturnType<typeof point>, sesno: number): SpatialCenterlineResponse {
    return {
      refno, segment_count: 1, dbnum: 1, source_version: { dbnum: 1, sesno, databases: [] },
      centerline_bbox: null, warnings: [], outside_diameter_mm: 100,
      segments: [{
        start, end, implicit: true, noun: 'TUBI', refno: 'Head~Tail', order: 0, length_mm: 1000, outside_diameter_mm: 100,
        diameter_evidence: { source: 'catalogue', catalogue_od_mm: 100, arrive_bore_mm: null },
      }],
    };
  }
  const a = tube('1_1', point(-500, 0, 0), point(500, 0, 0), 586);
  const b = tube('1_2', point(0, -500, 200), point(0, 500, 200), 729);
  return { surface, a, b };
}

describe('管对最近点处的局部轴夹角', () => {
  it('用同一侧的模型版本及唯一管身见证点核实正交、钝转锐和平行', () => {
    const { surface, a, b } = sample();
    expect(pipeCrossing(surface, a, b)).toMatchObject({ angleDeg: 90 });
    b.segments[0]!.end = point(-500, 500, 200);
    b.segments[0]!.start = point(500, -500, 200);
    expect(pipeCrossing(surface, a, b)?.angleDeg).toBeCloseTo(45);
    b.segments[0]!.end = point(-500, 0, 200);
    b.segments[0]!.start = point(500, 0, 200);
    expect(pipeCrossing(surface, a, b)?.angleDeg).toBeCloseTo(0);
  });

  it.each(['换版', '缺证据', '不在管面', '端点', '非直管', '重复', '相交', '缺中心线', '无效坐标', '错管'])('无法唯一核实就不报角度 · %s', reason => {
    const { surface, a, b } = sample();
    const seg = a.segments[0]!;
    switch (reason) {
      case '换版': a.source_version!.sesno++; break;
      case '缺证据': seg.diameter_evidence = null; break;
      case '不在管面': surface.result!.source_point.z = 80; break;
      case '端点': seg.start.x = 0; break;
      case '非直管': seg.noun = 'ELBO'; break;
      case '重复': a.segments.push({ ...seg }); a.segment_count++; break;
      case '相交': surface.result!.intersects = true; break;
      case '缺中心线': a.segments = []; break;
      case '无效坐标': seg.end.z = NaN; break;
      case '错管': a.refno = '1_9'; break;
    }
    expect(pipeCrossing(surface, a, b)).toBeNull();
  });
});
