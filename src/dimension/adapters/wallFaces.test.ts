import { describe, expect, it } from 'vitest';

import { BoxGeometry, ExtrudeGeometry, Matrix4, Path, Shape, Vector3, type BufferGeometry } from 'three';

import { wallFacePair } from './wallFaces';

import type { Vec3 } from '../kernel/types';

const identity = new Matrix4().toArray();
function meshOf(...geometries: BufferGeometry[]) {
  const vertices: number[] = [];
  for (const geometry of geometries) {
    const flat = geometry.index ? geometry.toNonIndexed() : geometry;
    vertices.push(...flat.getAttribute('position').array);
  }
  return { positions: new Float32Array(vertices), indices: Uint32Array.from({ length: vertices.length / 3 }, (_, i) => i) };
}

const mesh = meshOf(new BoxGeometry(200, 4000, 3000));
const box = wallFacePair(mesh, identity);

describe('直墙双面穿越', () => {
  it('同面三角形的公共对角线只算一次，反向后按管段方向交换出入口与法向', () => {
    const east: Vec3 = [200, 0, 0];
    const west: Vec3 = [-200, 0, 0];
    const forward = box?.intersect(west, east);
    const back = box?.intersect(east, west);
    expect(forward?.entry).toEqual([-100, 0, 0]);
    expect(forward?.exit).toEqual([100, 0, 0]);
    expect(forward?.center).toEqual([0, 0, 0]);
    expect(forward?.normal[0]).toBe(-1);
    expect(back?.entry).toEqual(forward?.exit);
    expect(back?.exit).toEqual(forward?.entry);
    expect(back?.normal[0]).toBe(1);
  });

  it('斜穿旋转平移的墙体，在设计毫米坐标系返回实际双面交点', () => {
    const matrix = new Matrix4().makeRotationZ(0.37).setPosition(12000, -8000, 4200);
    const at = (x: number) => new Vector3(x, x * 2, x * 0.5).applyMatrix4(matrix).toArray();
    const pair = wallFacePair(mesh, matrix.toArray());
    const pass = pair?.intersect(at(-300), at(200));
    expect(pass).toBeDefined();
    for (const [value, expected] of [
      [pass!.entry, at(-100)], [pass!.exit, at(100)], [pass!.center, at(0)],
      [pass!.normal, [-Math.cos(0.37), -Math.sin(0.37), 0]],
    ] as const) expected.forEach((v, i) => expect(value[i]).toBeCloseTo(v, 6));
  });

  it('排除端面、顶底、边角、单面、管段端点和无限延长线命中', () => {
    expect(box).toBeDefined();
    for (const [a, b] of [
      [[0, -2500, 0], [0, 2500, 0]], [[0, 0, -2000], [0, 0, 2000]],
      [[-200, 2000, 0], [200, 2000, 0]], [[-200, 0, 1500], [200, 0, 1500]],
      [[-200, 2000, 1500], [200, 2000, 1500]], [[-200, 0, 0], [0, 0, 0]],
      [[-100, 0, 0], [200, 0, 0]], [[-200, 0, 0], [100, 0, 0]],
      [[-200, 2300, 0], [200, 2300, 0]], [[-400, 0, 0], [-200, 0, 0]],
      [[0, 0, 0], [0, 0, 0]], [[NaN, 0, 0], [200, 0, 0]],
    ] as const) expect(box!.intersect(a, b)).toBeUndefined();
  });

  it('保留开孔直墙上的有效穿越，排除穿孔、贴孔壁及中途进出孔洞的管段', () => {
    const shape = new Shape();
    shape.moveTo(-2000, -1500).lineTo(2000, -1500).lineTo(2000, 1500).lineTo(-2000, 1500).closePath();
    const hole = new Path();
    hole.moveTo(-100, -100).lineTo(-100, 100).lineTo(100, 100).lineTo(100, -100).closePath();
    shape.holes.push(hole);
    const geometry = new ExtrudeGeometry(shape, { depth: 200, bevelEnabled: false });
    const pair = wallFacePair(meshOf(geometry.translate(0, 0, -100).rotateX(Math.PI / 2)), identity);
    expect(pair?.intersect([500, -300, 0], [500, 300, 0])?.center[0]).toBeCloseTo(500);
    expect(pair!.intersect([0, -300, 0], [0, 300, 0])).toBeUndefined();
    expect(pair!.intersect([100, -300, 0], [100, 300, 0])).toBeUndefined();
    expect(pair!.intersect([-500, -300, 0], [500, 300, 0])).toBeUndefined();
  });

  it('排除局部两面平行的弧墙、非平行主面与墙长厚度不可区分的方柱', () => {
    const shape = new Shape();
    for (const r of [2000, 1800]) {
      for (const a of r === 2000 ? [-0.6, -0.2, 0.2, 0.6] : [0.6, 0.2, -0.2, -0.6]) {
        shape[r === 2000 && a === -0.6 ? 'moveTo' : 'lineTo'](r * Math.cos(a), r * Math.sin(a));
      }
    }
    shape.closePath();
    const arc = new ExtrudeGeometry(shape, { depth: 3000, bevelEnabled: false });
    expect(wallFacePair(meshOf(arc), identity)?.intersect([1000, 0, 1500], [2400, 0, 1500])).toBeUndefined();
    const tapered = meshOf(new BoxGeometry(200, 4000, 3000));
    for (let i = 0; i < tapered.positions.length; i += 3) {
      if (tapered.positions[i]! > 0) tapered.positions[i] = 100 + tapered.positions[i + 1]! / 100;
    }
    expect(wallFacePair(tapered, identity)).toBeUndefined();
    expect(wallFacePair(meshOf(new BoxGeometry(200, 200, 4000)), identity)).toBeUndefined();
  });

  it('拒绝无效变换、破损索引、非有限坐标和缺面网格', () => {
    expect(wallFacePair(mesh, identity.slice(1))).toBeUndefined();
    expect(wallFacePair(mesh, new Matrix4().makeScale(1, 0, 1).toArray())).toBeUndefined();
    expect(wallFacePair(mesh, identity.map((v, i) => i === 0 ? Infinity : v))).toBeUndefined();
    expect(wallFacePair({ ...mesh, indices: mesh.indices.slice(3) }, identity)).toBeUndefined();
    expect(wallFacePair({ ...mesh, indices: Uint32Array.of(1, 2, 777) }, identity)).toBeUndefined();
    const broken = structuredClone(mesh);
    broken.positions[0] = NaN;
    expect(wallFacePair(broken, identity)).toBeUndefined();
  });
});
