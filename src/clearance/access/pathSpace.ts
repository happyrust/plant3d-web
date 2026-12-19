import { Box3, Matrix4, Vector3 } from 'three';

import { poseMatrix, type Pose, type XYZ } from './envelopes';

import type { SpatialNearbyItem } from '@/api/genModelV1Api';

export type Bottleneck = { index: number; width: number; height: number; at: XYZ; obstacle: string; offset: number };
type Block = { low: Vector3; high: Vector3; refno: string };

function projectBox(box: Box3, inverse: Matrix4) {
  const b = box.clone().applyMatrix4(inverse);
  return { low: b.min, high: b.max };
}

export function pathSpace(poses: Pose[], items: SpatialNearbyItem[]): Bottleneck[] {
  return poses.flatMap((p, index) => {
    const [length, width, height] = p.size_mm;
    if (p.shape !== 'box') return [];
    const local = poseMatrix(p);
    const inverse = local.clone().invert();
    const blocks: Block[] = [];
    const stations = new Set<number>([-length / 2, length / 2]);
    for (const item of items) {
      const { low, high } = projectBox(new Box3(new Vector3(...item.aabb.min), new Vector3(...item.aabb.max)), inverse);
      if (low.x >= length / 2 || high.x <= -length / 2 || low.y >= width / 2 || high.y <= -width / 2
        || low.z >= height / 2 || high.z <= -height / 2) continue;
      blocks.push({ low, high, refno: item.refno });
      stations.add(Math.max(low.x, -length / 2));
      stations.add(Math.min(high.x, length / 2));
    }
    const cuts = [...stations].sort((a, b) => a - b);
    let narrow = width, headroom = height, limiting = '', offset = 0;
    for (let i = 1; i < cuts.length; i++) {
      const sample = (cuts[i - 1]! + cuts[i]!) / 2;
      const obstacles = blocks.filter(b => b.low.x < sample && sample < b.high.x).sort((a, b) => a.low.y - b.low.y);
      let start = -width / 2, free = 0;
      for (const o of obstacles) {
        free = Math.max(free, o.low.y - start);
        start = Math.max(start, o.high.y);
        if (o.low.y <= 0 && o.high.y >= 0) headroom = Math.min(headroom, Math.max(0, o.low.z + height / 2));
      }
      free = Math.max(free, width / 2 - start);
      if (free < narrow) {
        narrow = free;
        offset = sample;
        const ids = [...new Set(obstacles.map(b => b.refno))];
        limiting = ids.slice(0, 3).join('、') + (ids.length > 3 ? ' 等 ' + ids.length + ' 件' : '');
      }
    }
    return [{ index, width: narrow, height: headroom, obstacle: limiting, offset: offset + length / 2,
      at: new Vector3(offset, 0, -height / 2).applyMatrix4(local).toArray() }];
  });
}
