import { Matrix4 } from 'three';

import type { BrowseFrameDetail } from './modelUnitCompareController';
import type { DTXLayer } from '@/utils/three/dtx';

import { refnoFromCompareObjectId } from '@/utils/modelUnitVersionCompare';

/**
 * Position-only updates can use the existing DTX slots. Require a one-to-one
 * match between record and object, including the previous transform. Tubes,
 * remapped IDs, changed topology or ambiguous instances use the staged path.
 */
export function applyReplayTransforms(layer: DTXLayer, prior: BrowseFrameDetail, next: BrowseFrameDetail): boolean {
  if (prior.units.length !== next.units.length || !layer.getObjectMatrix || !layer.setObjectMatrix) return false;
  const old = new Map(prior.units.map(unit => [unit.unitRefno, unit]));
  const updates = new Map<string, { before: number[]; after: number[] }>();
  for (const unit of next.units) {
    const previous = old.get(unit.unitRefno);
    if (!previous || previous.entries.size !== unit.entries.size) return false;
    if (previous.geometryKey && previous.geometryKey === unit.geometryKey) continue;
    for (const [refno, entries] of unit.entries) {
      const oldEntries = previous.entries.get(refno);
      if (!oldEntries || oldEntries.length !== entries.length) return false;
      for (const [i, entry] of entries.entries()) {
        const priorEntry = oldEntries[i]!;
        if (priorEntry.geo_hash !== entry.geo_hash || priorEntry.geo_index !== entry.geo_index
          || JSON.stringify(priorEntry.uniforms) !== JSON.stringify(entry.uniforms)) return false;
        const before = priorEntry.matrix;
        const after = entry.matrix;
        if (!before || !after || before.length !== 16 || after.length !== 16 || !after.every(Number.isFinite)) return false;
        if (before.every((v, j) => v === after[j])) continue;
        if (entries.length !== 1 || updates.has(refno) || entry.uniforms?.is_tubi) return false;
        updates.set(refno, { before: Array.from(before), after: Array.from(after) });
      }
    }
  }
  const patches = new Map<string, Matrix4>();
  const matched = new Set<string>();
  const current = new Matrix4();
  for (const id of layer.getAllObjectIds()) {
    const key = refnoFromCompareObjectId(id);
    const change = key && updates.get(key);
    if (!change || !key) continue;
    if (matched.has(key)) return false;
    matched.add(key);
    if (!layer.getObjectMatrix(id, current) ||
      !current.elements.every((v, i) => v === Math.fround(change.before[i]!))) return false;
    patches.set(id, new Matrix4().fromArray(change.after));
  }
  if (patches.size !== updates.size) return false;
  for (const [id, matrix] of patches) layer.setObjectMatrix(id, matrix);
  return true;
}
