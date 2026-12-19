import { describe, expect, it } from 'vitest';

import { BoxGeometry, ExtrudeGeometry, Matrix4, Path, Shape, Vector3, type BufferGeometry } from 'three';

import { checkSleeve, radialAllowance, sleeveSize } from './sleeveGeometry';
import { wallFacePair } from './wallFaces';

import type { Vec3 } from '../kernel/types';
import type { ElementAttributesResponse } from '@/api/genModelV1Api';

function mesh(g: BufferGeometry) {
  const points = (g.index ? g.toNonIndexed() : g).getAttribute('position');
  return { positions: Float32Array.from(points.array), indices: Uint32Array.from({ length: points.count }, (_, i) => i) };
}

function ring(r: number, inner: number, length: number, offset = 0) {
  const shape = new Shape();
  function polygon(path: Path, radius: number, x: number, sign: number) {
    for (let i = 0; i < 12; i++) {
      const angle = sign * i * Math.PI / 6;
      path[i ? 'lineTo' : 'moveTo'](x + radius * Math.cos(angle), radius * Math.sin(angle));
    }
    path.closePath();
  }
  if (r > 400) shape.moveTo(-2000, -1500).lineTo(2000, -1500).lineTo(2000, 1500).lineTo(-2000, 1500).closePath();
  else polygon(shape, r, 0, 1);
  const hole = new Path();
  polygon(hole, inner, offset, -1);
  shape.holes.push(hole);
  const g = new ExtrudeGeometry(shape, { depth: length, bevelEnabled: false, curveSegments: 6 });
  return mesh(g.translate(0, 0, -length / 2).rotateX(Math.PI / 2));
}
const transform = new Matrix4().makeRotationZ(0.26).setPosition(12000, -8000, 4200);
const at = (x: number, y: number, z = 0): Vec3 => new Vector3(x, y, z).applyMatrix4(transform).toArray();
const wall = wallFacePair(ring(2000, 120, 500), transform.toArray())!;
const tube = ring(120, 100, 600);
const dimensions = { sleeveOd: 240, sleeveId: 200, wallThickness: 500, length: 600 };
const design = { source: 'e3d-io', complete: true, refno: '2/2', dbnum: 8, sesno: 10, noun: 'FITT',
  attributes: [
    { name: 'OWNER', value: '2/1' }, { name: 'DESP', value: [350, 351, 9, 500, 50, 50] },
    { name: 'JGOBJBASE', value: '套管（T）|DN350|圆形|351*351*600' },
  ].map(a => ({ ...a, is_unset: false, is_uda: false, value_type: 'text', display: '', editable: false })),
} satisfies ElementAttributesResponse;
const read = (data: ElementAttributesResponse) => sleeveSize(data, '2_2', '2_1', 8, 10);

describe('直墙圆套管', () => {
  it('取外径减两倍壁厚，拒绝错库、错属主和未知构件，不能直接读 DN', () => {
    expect(read(design)).toEqual({ ...dimensions, sleeveOd: 351, sleeveId: 333 });
    for (const invalid of [{ dbnum: 9 }, { sesno: 12 }, { refno: '2/5' }, { noun: 'FIXING' }, { complete: false }]) {
      expect(read({ ...design, ...invalid })).toBeUndefined();
    }
    for (const [name, value] of [['OWNER', '2/5'], ['DESP', [200, 351, -1, 500, 50, 50]],
      ['DESP', [200, 351, 200, 500, 50, 50]], ['JGOBJBASE', '埋件|DN350|圆形|351*351*600']]) {
      expect(read({ ...design, attributes: design.attributes.map(a => a.name === name ? { ...a, value } : a) })).toBeUndefined();
    }
  });

  it('从套管全长两端取偏心较大者，反向时交换入口出口，保温试算不改变裸管', () => {
    const sleeve = checkSleeve(wall, tube, transform.toArray(), dimensions)!;
    const pass = sleeve.pass(at(4, -550, 3), at(4, 550, 3))!;
    expect(pass.eccentricity).toBeCloseTo(5, 4);
    expect(sleeve.probes).toHaveLength(2);
    expect(pass.entry[1]).toBeCloseTo(at(4, -300, 3)[1], 4);
    expect(sleeve.pass(at(4, 550, 3), at(4, -550, 3))!.entry[1]).toBeCloseTo(pass.exit[1], 4);
    const item = { ...pass, sleeveId: 200, pipeOd: 60 };
    expect(radialAllowance(item, 20)).toBeCloseTo(45);
    expect(radialAllowance(item, 80)).toBeCloseTo(-15);
    expect(radialAllowance(item, 0)).toBeCloseTo(65);
  });

  it('斜穿按垂直套管轴的管截面长半径计算下界', () => {
    const sleeve = checkSleeve(wall, tube, transform.toArray(), dimensions)!;
    const pass = sleeve.pass(at(-15, -600), at(45, 600))!;
    expect(pass.eccentricity).toBeCloseTo(30, 4);
    expect(radialAllowance({ ...pass, sleeveId: 200, pipeOd: 60 }, 10)).toBeCloseTo(70 - 40 * Math.hypot(1, 0.05), 4);
    expect(sleeve.pass(at(0, -600), at(0, 290))).toBeUndefined();
    expect(sleeve.pass(at(105, -600), at(105, 600))).toBeUndefined();
    expect(sleeve.pass(at(0, -600), at(0, -301))).toBeUndefined();
    expect(sleeve.pass(at(0, 0), at(0, 0))).toBeUndefined();
  });

  it('排除实墙、孔心不一致、盲孔、厚度或长度不符、偏心内筒及破损网格', () => {
    const solid = wallFacePair(mesh(new BoxGeometry(4000, 500, 3000)), transform.toArray())!;
    const hole = wallFacePair(ring(2000, 120, 500, 1), transform.toArray())!;
    expect(checkSleeve(solid, tube, transform.toArray(), dimensions)).toBeUndefined();
    expect(checkSleeve(hole, tube, transform.toArray(), dimensions)).toBeUndefined();
    for (const bad of [{ ...dimensions, sleeveId: 198 }, { ...dimensions, wallThickness: 490 }, { ...dimensions, length: 595 }]) {
      expect(checkSleeve(wall, tube, transform.toArray(), bad)).toBeUndefined();
    }
    expect(checkSleeve(wall, ring(120, 100, 600, 2), transform.toArray(), dimensions)).toBeUndefined();
    expect(checkSleeve(wall, { ...tube, indices: tube.indices.slice(3) }, transform.toArray(), dimensions)).toBeUndefined();
    expect(checkSleeve(wall, tube, transform.clone().setPosition(...at(0, 80)).toArray(), dimensions)).toBeUndefined();
  });
});
