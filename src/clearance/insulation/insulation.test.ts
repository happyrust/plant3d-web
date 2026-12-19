import { describe, expect, it } from 'vitest';

import { Vector3 } from 'three';

import { manualThickness, pairReading, readingText, readThickness, segmentPoints, verifiedRun } from './insulation';

import type { SpatialCenterlineResponse } from '@/api/genModelV1Api';

function line(index: number, y: number, od: number, thickness: number): SpatialCenterlineResponse {
  return {
    source_version: { dbnum: 1, sesno: 2, databases: [{ dbnum: 1, db_type: 'DESI', sesno: 2 }, { dbnum: 2, db_type: 'CATA', sesno: 8 }] },
    dbnum: 1, refno: '1_' + index, segment_count: 1,
    outside_diameter_mm: od, centerline_bbox: null, warnings: [],
    segments: [{ noun: 'TUBI', implicit: true, refno: 'Head~1_' + (index + 2), order: 1, start: { x: 0, y, z: 10 },
      end: { x: 1000, y, z: 10 }, length_mm: 1000, outside_diameter_mm: od,
      diameter_evidence: { source: 'catalogue', catalogue_od_mm: od, arrive_bore_mm: od - 8 },
      insulation: { kind: 'catalogue', thickness_mm: thickness, source: '已核实规格行' } }],
  };
}
const auto = (l: SpatialCenterlineResponse) => verifiedRun(l, l.refno, { mode: 'auto' });

describe('保温外径和双侧试算', () => {
  it('自动按设计外径计算两侧厚度，保留裸管值，标注坐标换算为设计米', () => {
    const a = auto(line(1, 0, 114, 30)), b = auto(line(2, 500, 168, 40));
    const row = pairReading(a, b, false)!;
    expect(row).toMatchObject({ bareMm: 359, gapMm: 289, basis: '直管名义间隔', trial: false });
    expect(row.from[1]).toBeCloseTo(0.087);
    expect(row.to[1]).toBeCloseTo(0.376);
    expect(pairReading(b, a, false)!.gapMm).toBeCloseTo(289);
    expect(readingText(row)).not.toContain('试算');
  });

  it('在重新搜索时选取保温后限制段，不沿用裸管最近段', () => {
    const a = line(1, 0, 100, 10), b = line(2, 400, 100, 10);
    b.segments.push({ ...line(4, 500, 200, 120).segments[0]!, order: 2 });
    b.segment_count++;
    expect(pairReading(auto(a), auto(b), false)).toMatchObject({ bareMm: 350, gapMm: 220 });
    expect(pairReading(verifiedRun(a, a.refno, { mode: 'bare' }), verifiedRun(b, b.refno, { mode: 'bare' }), false)!.gapMm).toBe(300);
  });

  it('厚度缺失与明确无保温分开处理，估算外径不能当作已核实外径', () => {
    const l = line(3, 500, 100, 22);
    l.segments[0]!.insulation = undefined;
    expect(auto(l)).toMatchObject({ skipped: 1, tubes: [] });
    l.segments[0]!.insulation = { kind: 'bare', thickness_mm: 0, source: '设计确认' };
    expect(auto(l).tubes[0]!.insulation.mm).toBe(0);
    l.segments[0]!.diameter_evidence!.source = 'bore-estimate';
    expect(auto(l).skipped).toBe(1);
    expect(readThickness({ kind: 'unknown', thickness_mm: 0, source: '未读取' })).toBeUndefined();
    expect(readThickness({ kind: 'bare', thickness_mm: 20, source: '矛盾' })).toBeUndefined();
    expect(readThickness({ kind: 'attribute', thickness_mm: 20, source: '' })).toBeUndefined();
  });

  it('限制人工试算输入并保留负余量，零值也作为试算', () => {
    for (const v of ['-1', '', '2e2', 'NaN', '1000.001', '0.0001', '1.2.3', '3 mm']) expect(manualThickness(v)).toBeUndefined();
    expect(manualThickness(' 1000.000 ')).toBe(1000);
    expect(manualThickness('0')).toBe(0);
    const a = verifiedRun(line(1, 0, 100, 50), '1_1', { mode: 'manual', mm: 0 });
    const b = verifiedRun(line(2, 100, 100, 50), '1_2', { mode: 'manual', mm: 20 });
    const trial = pairReading(a, b, true)!;
    expect(trial.gapMm).toBe(-20);
    expect(readingText(trial)).toContain('试算');
    expect(readingText(trial)).toContain('需复核');
  });

  it('同库版本冲突、成员数量不符时停止计算', () => {
    const a = line(1, 0, 114, 30), b = line(2, 500, 168, 40);
    b.source_version!.databases[1]!.sesno++;
    expect(() => pairReading(auto(a), auto(b), false)).toThrow('版本');
    a.segment_count++;
    expect(() => auto(a)).toThrow('不完整');
  });

  it('列出首末端下界，同时正确处理反向平行和斜交', () => {
    const p = (x: number, y: number, z = 0) => new Vector3(x, y, z);
    const ends = segmentPoints(p(0, 0), p(10, 0), p(30, 30), p(20, 30));
    expect(ends.end).toBe(true);
    expect(ends.x.distanceTo(ends.y)).toBeCloseTo(Math.hypot(10, 30));
    const cross = segmentPoints(p(0, 0), p(10, 0), p(4, -2, 1), p(6, 2, 1));
    expect(cross.end).toBe(false);
    expect(cross.x.x).toBeCloseTo(5);
    expect(cross.x.distanceTo(cross.y)).toBeCloseTo(1);
    const reverse = segmentPoints(p(0, 0), p(10, 0), p(12, 10), p(2, 10));
    expect(reverse.end).toBe(false);
    expect(reverse.x.x).toBeCloseTo(6);
  });
});
