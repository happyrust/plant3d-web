import type { Branch, Hole, Scope, Tube } from './inspection';
import type { RoomTubeCut } from '@/composables/useRoomClip';
import type { DTXLayer } from '@/utils/three/dtx/DTXLayer';

import { centerlineTubeSegmentRefno } from '@/composables/branParallelSpacing';
import { parseTubeKey } from '@/composables/spatialTree';
import { toRefnoKey } from '@/utils/refnoKey';

type VisibleTube = { objectId: string; key?: string; owner: string; noun?: string; invalid: boolean };
type Scene = Pick<DTXLayer, 'getObject' | 'isObjectVisible'>;

export function selectedScope(ids: string[]): Scope {
  return { kind: 'selection', holes: [], branches: [...new Set(ids.map(id => toRefnoKey(id)).filter(Boolean))]
    .sort().map(refno => ({ refno })) };
}

export function tubeScope(
  scene: Scene, objects: Iterable<VisibleTube>, cutFor: (id: string) => RoomTubeCut | null | undefined,
  hidden: (key: string) => boolean, selected?: readonly string[],
  outsideIsolation?: (owner: string) => boolean,
): Scope {
  const wanted = selected && new Set(selected);
  const holes: Hole[] = [];
  const byBran = new Map<string, Map<string, Tube>>();
  for (const { objectId, key, owner, noun, invalid } of objects) {
    if (wanted && (!key || !wanted.has(key))) continue;
    // 隔离外的对象可能只被显式置为 X-Ray。测量自动淡化不改变检查范围。
    if (!wanted && outsideIsolation?.(owner)) continue;
    if (noun?.toUpperCase() === 'HANG' || !scene.isObjectVisible(objectId) || (key && hidden(key))) continue;
    const object = scene.getObject(objectId);
    if (!object) continue;
    const cut = cutFor(objectId);
    // DTX 本地包围盒为工程毫米，场景矩阵包含重心平移。截断后第一片的盒不能覆盖其余片段。
    const b = object.boundingBox;
    const box = !cut && b && !b.isEmpty() && [...b.min.toArray(), ...b.max.toArray()].every(Number.isFinite)
      ? { min: { x: b.min.x, y: b.min.y, z: b.min.z }, max: { x: b.max.x, y: b.max.y, z: b.max.z } } : undefined;
    const t = key && parseTubeKey(key);
    if (!key || !t || invalid || cut === null || (owner && t.unitRefno !== owner)
        || (noun && !['TUBI', 'BRAN'].includes(noun.toUpperCase()))) {
      holes.push({ box, reason: (key || objectId) + ' · ' + (cut === null ? '截断范围未知' : '直段身份或归属未核实') });
      continue;
    }
    const members = byBran.get(t.unitRefno) ?? new Map<string, Tube>();
    members.set(key, { key, box, cut, segment: centerlineTubeSegmentRefno(t.unitRefno, t) });
    byBran.set(t.unitRefno, members);
  }
  const branches: Branch[] = [...byBran].sort(([a], [b]) => a.localeCompare(b))
    .map(([refno, tubes]) => ({ refno, tubes: [...tubes.values()] }));
  if (wanted) for (const key of wanted) {
    const parsed = parseTubeKey(key);
    if (!parsed || !byBran.get(parsed.unitRefno)?.has(key)) holes.push({ reason: key + ' · 所选直段未显示或已失效' });
  }
  return { kind: wanted ? 'tubes' : 'scene', branches, holes };
}
