import { Box3, Matrix4, Vector3 } from 'three';

import type { ExternalDimensionRecord } from '@/dimension';

export type XYZ = [number, number, number];
export type Mode = 'wheel' | 'handle' | 'stem' | 'extract' | 'lift' | 'cabinet' | 'box' | 'cylinder' | 'path';
export const modes: Record<Mode, string> = {
  wheel: '手轮旋转', handle: '手柄摆动', stem: '阀杆升降', extract: '设备抽出', lift: '向上拆卸',
  cabinet: '柜门开启', box: '长方体检修区', cylinder: '圆柱检修区', path: '人员通道',
};
export type Pose = { center_mm: XYZ; axis: XYZ; up: XYZ; size_mm: XYZ; shape: 'box' | 'cylinder' };
export type Plan = {
  mode: Mode; origin: XYZ; axis: XYZ; width: number; height: number; length: number;
  travel: number; angle: number; extra: number; reach: number; start: number; path: XYZ[];
};
export type Hit = {
  refno: string; noun: string; distance_mm: number; intersects: boolean; pose: number;
  source_point_mm: XYZ | null; target_point_mm: XYZ | null; model_sesno: number | null;
};
export type Outcome = {
  method: 'mesh-poses' | 'aabb-screen'; coverage?: string; reasons?: string[]; tube_bounds?: {refno:string;min:XYZ;max:XYZ}[]; complete: boolean; checked: number; skipped: number;
  truncated: boolean; hits: Hit[]; unit: 'mm';
};
export type Sweep = { poses: Pose[]; labels: string[]; sampled: boolean; motionBoundMm?: number };
export const xyz = (a: unknown): a is XYZ => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
const point = (a: XYZ) => new Vector3(...a);
const vertical = new Vector3(0, 0, 1);
const turn = (deg: number) => deg * Math.PI / 180;
export function frame(axis: XYZ) {
  if (!xyz(axis) || point(axis).length() < 1e-8) throw new Error('方向不能为空或零向量');
  const x = point(axis).normalize();
  const y = (Math.abs(x.z) < 0.999 ? vertical : new Vector3(0, 1, 0)).clone().cross(x).normalize();
  return { x, y, z: x.clone().cross(y).normalize() };
}

export function poseMatrix(p: Pose) {
  const x = point(p.axis).normalize();
  const y = point(p.up).cross(x).normalize();
  const z = x.clone().cross(y);
  return new Matrix4().makeBasis(x, y, z).setPosition(point(p.center_mm));
}

export function poseBounds(p: Pose) {
  const half = point(p.size_mm).multiplyScalar(0.5);
  return new Box3(half.clone().negate(), half).applyMatrix4(poseMatrix(p));
}

export function sweep(plan: Plan): Sweep {
  const { mode, width, height, length, travel, extra, start, angle, reach } = plan;
  const path = mode === 'path';
  if (!xyz(plan.origin) || ![width, height, length, travel, extra, start, angle, reach].every(Number.isFinite)
    || Math.min(width, height, length) <= 0 || Math.min(travel, extra, reach) < 0 || reach > 10000
    || Math.abs(angle) > 360 || Math.abs(start) > 360) throw new Error('请核对尺寸、方向、角度和搜索余量');
  const center = point(plan.origin);
  const { x, y, z } = frame(plan.axis);
  const poses: Pose[] = [], labels: string[] = [];
  const add = (at: Vector3, axis: Vector3, up: Vector3, size: XYZ, label: string, shape: Pose['shape'] = 'box') => {
    const dimensions = size.map(v => v + 2 * extra) as XYZ;
    if (dimensions.some(v => v > 100000 || v <= 0) || at.toArray().some(t => !Number.isFinite(t) || Math.abs(t) > 1e8)) throw new Error('检查尺寸或位置超出模型范围');
    poses.push({ center_mm: at.toArray(), axis: axis.toArray(), up: up.toArray(), size_mm: dimensions, shape });
    labels.push(label);
  };
  let motionBoundMm: number | undefined;
  const sampled = mode === 'handle' || mode === 'cabinet';
  if (path) {
    if (plan.path.length < 2 || plan.path.length > 64 || !plan.path.every(xyz)) throw new Error('通道需要 2 至 64 个有效地面点');
    for (let i = 1; i < plan.path.length; i++) {
      const a = point(plan.path[i - 1]!), b = point(plan.path[i]!);
      const dir = b.clone().sub(a);
      const run = Math.hypot(dir.x,dir.y);
      if (run < 1 || Math.abs(dir.z)>run) throw new Error('每段水平投影至少 1 mm，坡度不得超过 45°。楼梯按各级踏步的行走线输入。');
      if (i > 1) add(a.clone().addScaledVector(vertical, height / 2), vertical, new Vector3(1,0,0), [height,width,width], '转角 ' + (i - 1), 'cylinder');
      const slope=dir.z/run;
      const angle=Math.atan(slope);
      const along=dir.length()+Math.abs(Math.sin(angle))*height;
      const label='通道段 '+i+(Math.abs(dir.z)>0.01?' · 坡度 '+(slope*100).toFixed(1)+'%':'');
      // 斜坡按竖向净高拉伸的平行四边形外包盒作初筛，精查截面沿真实行走线取样。
      add(a.lerp(b,0.5).addScaledVector(vertical,height/2),dir.clone().normalize(),vertical,[along,width,height*Math.cos(angle)],label);
    }
  } else if (sampled) {
    if (angle === 0) throw new Error('请填写非零摆角');
    // 最近采样姿态与连续轨迹的最大偏差取最外角在半步内的弦长。
    const radius = Math.hypot(length + extra, width/2 + extra);
    const step = Math.min(turn(3), width / radius);
    const steps = Math.max(1, Math.min(127, Math.ceil(Math.abs(turn(angle)) / step)));
    motionBoundMm = 2 * radius * Math.sin(Math.abs(turn(angle)) / steps / 4);
    for (let i = 0; i <= steps; i++) {
      const deg = start + angle * i / steps;
      const arm = y.clone().applyAxisAngle(x, turn(deg));
      const middle = center.clone().addScaledVector(arm, length / 2);
      if (mode === 'cabinet') middle.addScaledVector(x, height / 2);
      add(middle, arm, x, [length, width, height], Number(deg.toFixed(2)) + '°');
    }
  } else if (mode === 'wheel') {
    add(center, x, z, [length, width, width], '手轮整周', 'cylinder');
  } else {
    const moving = mode === 'stem' || mode === 'extract' || mode === 'lift';
    const circular = mode === 'stem' || mode === 'cylinder';
    if (moving && !travel) throw new Error('行程应大于零');
    const depth = length + (moving ? travel : 0);
    add(center.clone().addScaledVector(x, depth / 2), x, z, [depth, width, circular ? width : height],
      moving ? '全行程 ' + travel + ' mm' : '检修区域', circular ? 'cylinder' : 'box');
  }
  return { poses, labels, sampled, motionBoundMm };
}

export function checkedOutcome(raw: Outcome, count: number, reach: number, excluded: Set<string>) {
  if (raw?.unit !== 'mm' || raw.method !== 'mesh-poses' || !Number.isSafeInteger(raw.checked) || raw.checked < 0
    || !Number.isSafeInteger(raw.skipped) || raw.skipped < 0 || typeof raw.truncated !== 'boolean'
    || typeof raw.complete !== 'boolean' || (raw.reasons!==undefined && (!Array.isArray(raw.reasons) || !raw.reasons.every(v=>typeof v==='string')))
    || (raw.complete && !!raw.reasons?.length) || (raw.complete && (raw.truncated || raw.skipped > 0))
    || !Array.isArray(raw.hits) || raw.hits.length > raw.checked) throw new Error('空间复核响应不完整');
  if(raw.tube_bounds!==undefined && (!Array.isArray(raw.tube_bounds) || raw.tube_bounds.some(b=>
    !b || !/^[1-9]\d*_[1-9]\d*$/.test(b.refno) || excluded.has(b.refno) || !xyz(b.min)||!xyz(b.max)||b.min.some((x,i)=>x>b.max[i]!)))) {
    throw new Error('隐式直管的截面范围无效');
  }
  const seen = new Set<string>();
  for (const h of raw.hits) {
    if (!h || !/^[1-9]\d*_[1-9]\d*$/.test(h.refno) || seen.has(h.refno) || excluded.has(h.refno)
      || (raw.complete && (!Number.isSafeInteger(h.model_sesno) || h.model_sesno! < 0))
      || typeof h.noun !== 'string' || typeof h.intersects !== 'boolean' || !Number.isInteger(h.pose)
      || h.pose < 0 || h.pose >= count || !Number.isFinite(h.distance_mm) || h.distance_mm < 0 || h.distance_mm > reach + 0.01
      || (h.intersects ? h.distance_mm !== 0 : !xyz(h.source_point_mm) || !xyz(h.target_point_mm)
        || Math.abs(point(h.source_point_mm).distanceTo(point(h.target_point_mm)) - h.distance_mm) > 0.5)) {
      throw new Error('障碍物编号、姿态或测点与本次检查不一致');
    }
    seen.add(h.refno);
  }
  return raw;
}

export function accessRecord(result: Outcome, hit: Hit, poses: Pose[], label: string): ExternalDimensionRecord {
  const id = 'access-envelope:' + hit.refno + ':' + hit.pose;
  const metre = (v: XYZ): XYZ => point(v).multiplyScalar(0.001).toArray();
  const a = metre(hit.source_point_mm ?? poses[hit.pose]!.center_mm);
  const b = metre(hit.target_point_mm ?? poses[hit.pose]!.center_mm);
  const text = (result.method === 'aabb-screen' ? '包围盒估算' : '试算') + ' · '
    + (hit.intersects ? '可能侵入' : hit.distance_mm.toFixed(2) + ' mm');
  return { id, source: 'access-envelope', sourceLabel: text + ' ' + hit.refno,
    role: 'external-reference', category: 'annotation',
    layout: { id, role: 'external-reference', formattedLabel: text, labelAnchor: b, labelPinned: false,
      lines: hit.intersects ? [] : [{ from: a, to: b, part: 'dimension' }], arrowLines: [],
      tag: { style: 'card', target: b, dot: !hit.intersects, lines: [{ text }, { text: label + ' · ' + hit.refno }] } } };
}
