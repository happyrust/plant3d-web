import { Matrix4, Vector3 } from 'three';

import type { XYZ } from '../access/envelopes';

export type RotationPath = { pivot_mm: XYZ; axis: XYZ; angles_deg: number[] };

function numbers(text: string, size: number, max: number, description: string) {
  const parts = /[,，;；]/.test(text) ? text.split(/[,，;；]/).map(s => s.trim()) : text.trim().split(/\s+/);
  if (parts.length !== size || parts.some(x => !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(x) || Math.abs(Number(x)) > max)) {
    throw new Error(description + '需要 ' + size + ' 个有限数值，单项绝对值不超过 ' + max);
  }
  return parts.map(Number);
}

export function rotationInput(pivot: string, axisText: string, angles: string, points: XYZ[]): RotationPath {
  const pivot_mm = numbers(pivot, 3, 1e7, '旋转中心') as XYZ;
  const axis = numbers(axisText, 3, 1e7, '旋转轴') as XYZ;
  if (Math.hypot(...axis) < 1e-8) throw new Error('旋转轴方向不能为零。');
  const angles_deg = numbers(angles, points.length, 3600, '累计角度');
  let previous: XYZ = [0, 0, 0];
  for (const [i, p] of points.entries()) {
    if (p.every((v, k) => Math.fround(v) === Math.fround(previous[k]!))
      && Math.abs(angles_deg[i]! - (angles_deg[i - 1] ?? 0)) < 1e-7) throw new Error('相邻位置和角度不可同时重复。');
    previous = p;
  }
  return { pivot_mm, axis, angles_deg };
}

export function motionMatrix(offset: XYZ, rotation?: RotationPath, degrees = 0) {
  const matrix = new Matrix4();
  const translation = new Vector3(...offset);
  if (rotation) {
    const center = new Vector3(...rotation.pivot_mm);
    matrix.makeRotationAxis(new Vector3(...rotation.axis).normalize(), (degrees % 360) * Math.PI / 180);
    translation.add(center).sub(center.clone().applyMatrix4(matrix));
  }
  return matrix.setPosition(translation);
}

export function pathSteps(points: XYZ[], rotation?: RotationPath, radius = 0) {
  const steps = [0];
  for (let i = 1; i < points.length; i++) {
    const angle = (rotation?.angles_deg[i - 1] ?? 0) - (rotation?.angles_deg[i - 2] ?? 0);
    const straight = new Vector3(...points[i]!).distanceTo(new Vector3(...points[i - 1]!));
    steps.push(steps[i - 1]! + straight + radius * Math.abs(angle) * Math.PI / 180);
  }
  return steps;
}

export function pathPose(points: XYZ[], travel: number, rotation?: RotationPath, radius = 0) {
  const steps = pathSteps(points, rotation, radius);
  if (!Number.isFinite(travel) || !points.length) throw new Error('无效行程。');
  for (let i = 1; i < steps.length; i++) {
    const length = steps[i]! - steps[i - 1]!;
    if (length > 0 && travel <= steps[i]!) {
      const fraction = Math.max(0, (travel - steps[i - 1]!) / length);
      const angle = rotation?.angles_deg[i - 2] ?? 0;
      return {
        offset: points[i - 1]!.map((v, k) => v + (points[i]![k]! - v) * fraction) as XYZ,
        degrees: angle + ((rotation?.angles_deg[i - 1] ?? 0) - angle) * fraction,
      };
    }
  }
  return { offset: points[points.length - 1]!, degrees: rotation?.angles_deg.at(-1) ?? 0 };
}

export function tracedCenter(center: Vector3, points: XYZ[], rotation?: RotationPath) {
  const nodes = [center.clone()];
  for (let i = 1; i < points.length; i++) {
    const start = rotation?.angles_deg[i - 2] ?? 0;
    const angle = (rotation?.angles_deg[i - 1] ?? 0) - start;
    const count = Math.max(1, Math.ceil(Math.abs(angle) / 5));
    for (let step = 1; step <= count; step++) {
      const t = step / count;
      const offset = points[i - 1]!.map((v, k) => v + (points[i]![k]! - v) * t) as XYZ;
      nodes.push(center.clone().applyMatrix4(motionMatrix(offset, rotation, start + t * angle)));
    }
  }
  return nodes;
}
