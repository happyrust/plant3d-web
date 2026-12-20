import { describe, expect, it } from 'vitest';

import { BoxGeometry, ExtrudeGeometry, Matrix4, Path, Shape, Vector3, type BufferGeometry } from 'three';

import { openingPass, openingProfiles, ringWall } from './passageGeometry';
import { closedMesh, wallFacePair } from './wallFaces';

import type { Vec3 } from '../kernel/types';

const identity = new Matrix4().toArray();
function mesh(g: BufferGeometry) {
  const a = (g.index ? g.toNonIndexed() : g).getAttribute('position');
  return { positions: Float32Array.from(a.array), indices: Uint32Array.from({ length: a.count }, (_, i) => i) };
}
function panel(round: boolean, matrix = identity) {
  const s = new Shape();
  s.moveTo(-2000, -1500).lineTo(2000, -1500).lineTo(2000, 1500).lineTo(-2000, 1500).closePath();
  const hole = new Path();
  if (round) {
    for (let i = 0; i < 16; i++) {
      const angle = -i * Math.PI / 8;
      hole[i ? 'lineTo' : 'moveTo'](200 * Math.cos(angle), 200 * Math.sin(angle));
    }
    hole.closePath();
  } else hole.moveTo(-250, -200).lineTo(-250, 200).lineTo(250, 200).lineTo(250, -200).closePath();
  s.holes.push(hole);
  const g = new ExtrudeGeometry(s, { depth: 300, bevelEnabled: false });
  return wallFacePair(mesh(g.translate(0, 0, -150).rotateX(Math.PI / 2)), matrix)!;
}

describe('无套管通孔的最短净距', () => {
  it('矩形孔按实际边长，净距线两端落在裸管和孔壁，反向交换入口出口', () => {
    const holes = openingProfiles(panel(false));
    expect(holes).toHaveLength(1);
    const front = openingPass(holes[0]!, [90, -500, 10], [90, 500, 10], 100)!;
    const back = openingPass(holes[0]!, [90, 500, 10], [90, -500, 10], 100)!;
    expect(front).toMatchObject({ kind: '矩形孔', width: 500, height: 400, gap: 110 });
    expect(front.clearances?.slice(0,2).sort((a,b)=>a-b)).toEqual([110,290]);
    expect(front.clearances?.slice(2)).toEqual([140,160]);
    expect(front.pipe[0]).toBeCloseTo(140);
    expect(front.rim[0]).toBeCloseTo(250);
    expect(front.entry).toEqual(back.exit);
    expect(front.exit).toEqual(back.entry);
    expect(front.gap).toBeCloseTo(back.gap);
  });

  it('斜管到孔口的法向最短距离用三维垂足，随墙体旋转平移不变', () => {
    const m = new Matrix4().makeRotationZ(0.5).setPosition(12000, 2000, -3500);
    const at = (y: number): Vec3 => new Vector3(0.5 * y, y, 0).applyMatrix4(m).toArray();
    const hole = openingProfiles(panel(false, m.toArray()))[0]!;
    const value = openingPass(hole, at(-600), at(600), 100)!;
    expect(value.gap).toBeCloseTo(175 / Math.hypot(1, 0.5) - 50, 3);
    const d = new Vector3(...value.rim).sub(new Vector3(...value.pipe));
    expect(d.length()).toBeCloseTo(value.gap, 5);
    expect(d.dot(new Vector3(...at(600)).sub(new Vector3(...at(-600))).normalize())).toBeCloseTo(0, 4);
  });

  it('圆孔取多边形内切半径，不能直接用顶点半径减管半径', () => {
    const holes = openingProfiles(panel(true));
    expect(holes).toHaveLength(1);
    const row = openingPass(holes[0]!, [0, -700, 0], [0, 700, 0], 80)!;
    expect(row.kind).toBe('圆孔');
    expect(row.gap).toBeCloseTo(200 * Math.cos(Math.PI / 16) - 40, 4);
    expect(row.width).toBeCloseTo(400, 4);
  });

  it('实墙、穿墙实体、贴边、半穿和孔内挡板均不当成通孔', () => {
    expect(openingProfiles(wallFacePair(mesh(new BoxGeometry(4000, 300, 3000)), identity)!)).toEqual([]);
    const wall = panel(false);
    const hole = openingProfiles(wall)[0]!;
    for (const x of [250, 300, 3000]) expect(openingPass(hole, [x, -450, 0], [x, 450, 0], 10)).toBeUndefined();
    expect(openingPass(hole, [0, -500, 0], [0, 100, 0], 10)).toBeUndefined();
    expect(openingPass(hole, [0, -500, 0], [0, 500, 0], NaN)).toBeUndefined();
    expect(openingPass(hole, [240, -500, 0], [240, 500, 0], 40)?.gap).toBeCloseTo(-10);
    wall.rest.push(...closedMesh(mesh(new BoxGeometry(50, 10, 40)), identity)!.triangles);
    expect(openingProfiles(wall)).toEqual([]);
  });
});

function arc() {
  const s = new Shape();
  for (const r of [2000, 1800]) {
    for (const a of r === 2000 ? [-0.3, -0.1, 0.1, 0.3] : [0.3, 0.1, -0.1, -0.3]) {
      s[r === 2000 && a === -0.3 ? 'moveTo' : 'lineTo'](r * Math.cos(a), r * Math.sin(a));
    }
  }
  s.closePath();
  return closedMesh(mesh(new ExtrudeGeometry(s, { depth: 3000, bevelEnabled: false })), identity)!;
}

describe('弧墙内外面的有限段求交', () => {
  it('网格弦面穿越长度与设计厚度区分，反向穿越按管段顺序标注', () => {
    const ring = ringWall(arc(), [0, 0, 0], 200, 3000)!;
    const a: Vec3 = [1000, 10, 1400], b: Vec3 = [3000, 10, 1600];
    const front = ring.pass(a, b)!;
    expect(front.length).toBeCloseTo(200 * Math.cos(0.1) * Math.hypot(1, 0.1), 3);
    expect(front.thickness).toBe(200);
    expect(front.entry[0]).toBeCloseTo(1800 * Math.cos(0.1), 3);
    expect(front.probes[0]!.normal[0]).toBeCloseTo(-1);
    const reverse = ring.pass(b, a)!;
    expect(reverse.entry[0]).toBeCloseTo(front.exit[0]);
    expect(reverse.probes[0]!.normal[0]).toBeCloseTo(1);
  });

  it('拒绝错误圆心、厚度、高度、墙顶、单面命中和两次命中同一弧面', () => {
    expect(ringWall(arc(), [30, 0, 0], 200, 3000)).toBeUndefined();
    expect(ringWall(arc(), [0, 0, 0], 220, 3000)).toBeUndefined();
    expect(ringWall(arc(), [0, 0, 0], 200, 2000)).toBeUndefined();
    const ring = ringWall(arc(), [0, 0, 0], 200, 3000)!;
    expect(ring.pass([1600, 0, 3000], [2500, 0, 3000])).toBeUndefined();
    expect(ring.pass([1000, 0, 500], [1900, 0, 500])).toBeUndefined();
    expect(ring.pass([1950, -800, 500], [1950, 800, 500])).toBeUndefined();
    expect(ring.pass([NaN, 0, 10], [2000, 0, 10])).toBeUndefined();
  });
});
