import { Box3, Vector3 } from 'three';

import { checkSleeve, compoundSleeveSize, radialAllowance, sleeveParent, sleeveSize } from './sleeveGeometry';
import { instanceMesh, loadWall, verifyFace, wallCandidates } from './wallCrossing';

import type { MbdV2Isoline, MbdV2SourceVersion } from './mbdV2Contract';
import type { ExternalDimensionRecord } from './normalizeExternalDimensions';
import type { Vec3 } from '../kernel/types';
import type { GeomInstQuery, SpatialCenterlineSegment, SpatialPosition } from '@/api/genModelV1Api';

import { genModelV1ElementAttributes } from '@/api/genModelV1Api';
import { createGenModelV1GenerationGuard } from '@/model-source/genModelV1/serviceLifecycle';
import { toRefnoKey } from '@/utils/refnoKey';

export type SleeveClearance = Readonly<{
  id: string;
  fit: string;
  host?: string;
  fitSession?: number;
  wallInterval?: { axis: Vec3; low: number; high: number; entry: Vec3; exit: Vec3 };
  wall: string;
  segment: string;
  sleeveId: number;
  pipeOd: number;
  length: number;
  eccentricity: number;
  cosine: number;
  entry: Vec3;
  exit: Vec3;
  center: Vec3;
}>;

const xyz = (p: SpatialPosition): Vec3 => [p.x, p.y, p.z];

export function segmentDiameter(s: SpatialCenterlineSegment, isolines: readonly MbdV2Isoline[]) {
  const evidence = s.diameter_evidence, od = s.outside_diameter_mm;
  if (!od || !Number.isFinite(od) || od <= 0 || evidence?.source !== 'catalogue'
    || evidence.catalogue_od_mm !== od) return;
  const lines = isolines.filter(line => line.members.includes(s.refno));
  if (lines.length !== 1 || !Number.isFinite(lines[0]!.od_mm) || Math.abs(lines[0]!.od_mm - od) > 0.01) return;
  return od;
}

function candidateSegments(item: GeomInstQuery, segments: SpatialCenterlineSegment[]) {
  const bounds = item.world_aabb;
  if (!bounds || ![bounds.mins, bounds.maxs].every(v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))) return;
  const box = new Box3(new Vector3(...bounds.mins), new Vector3(...bounds.maxs));
  if (box.isEmpty()) return;
  return segments.filter(s => {
    return box.intersectsBox(new Box3().setFromPoints([new Vector3(...xyz(s.start)), new Vector3(...xyz(s.end))]));
  });
}

export async function sleeveClearances(branch: string, version: MbdV2SourceVersion, isolines: readonly MbdV2Isoline[], signal: AbortSignal) {
  const guard = createGenModelV1GenerationGuard(signal);
  const rows: SleeveClearance[] = [];
  let skipped = 0, unavailable = 0;
  try {
    const { walls, segments, read } = await wallCandidates(branch, version, guard.signal, guard.assertCurrent);
    const seen = new Set<string>();
    for (const w of walls) {
      guard.assertCurrent();
      if (w.noun !== 'STWALL' && w.noun !== 'GWALL') continue;
      const db = w.dbnum && read.get(w.dbnum);
      if (!db || db.db_type !== 'DESI' || !/^[1-9]\d*_[1-9]\d*$/.test(w.refno)) {
        skipped++;
        continue;
      }
      let wall;
      try {
        wall = await loadWall(w, guard.signal);
      } catch {
        guard.assertCurrent();
        unavailable++;
        continue;
      }
      if (!wall) {
        skipped++;
        continue;
      }
      for (const item of wall.items) {
        const compound = w.noun === 'GWALL' && item.generic === 'SBFI';
        if (!compound && (w.noun !== 'STWALL' || item.generic !== 'FITT')) continue;
        const fit = toRefnoKey(item.refno);
        if (!/^[1-9]\d*_[1-9]\d*$/.test(fit) || fit === w.refno) {
          skipped++;
          continue;
        }
        const nearby = candidateSegments(item, segments);
        if (!nearby) { skipped++; continue; }
        if (!nearby.length) continue;
        if (seen.has(fit)) throw new Error('套管编号重复，无法确认归属。');
        seen.add(fit);
        guard.assertCurrent();
        try {
          const data = await genModelV1ElementAttributes(fit, { signal: guard.signal });
          const host = compound ? sleeveParent(data, fit, db.dbnum, db.sesno) : undefined;
          if (compound && (!host || toRefnoKey(item.owner ?? '') !== w.refno)) { skipped++; continue; }
          const size = host ? compoundSleeveSize(data, await genModelV1ElementAttributes(host, { signal: guard.signal }),
            fit, w.refno, db.dbnum, db.sesno, wall.pair.across.span) : sleeveSize(data, fit, w.refno, db.dbnum, db.sesno);
          if (!size) { skipped++; continue; }
          const body = await instanceMesh(item, guard.signal);
          const sleeve = body && checkSleeve(wall.pair, body.mesh, body.matrix, size);
          if (!sleeve) { skipped++; continue; }
          const found: SleeveClearance[] = [];
          for (const s of nearby) {
            const pass = sleeve.pass(xyz(s.start), xyz(s.end));
            if (!pass) continue;
            const pipeOd = segmentDiameter(s, isolines);
            if (!pipeOd) { skipped++; continue; }
            const inner = sleeve.pass(xyz(s.start), xyz(s.end), true);
            if (!inner) { skipped++; continue; }
            const wallInterval = { axis: sleeve.axis, low: sleeve.low, high: sleeve.high, entry: inner.entry, exit: inner.exit };
            found.push({ ...pass, host, fitSession:db.sesno, wallInterval, center: sleeve.center, pipeOd, sleeveId: size.sleeveId, length: size.length,
              fit, wall: w.refno, segment: s.refno, id: 'sleeve:' + branch + ':' + fit + ':' + s.order });
          }
          if (!found.length) continue;
          let valid = true;
          for (const probe of sleeve.probes) {
            guard.assertCurrent();
            if (!await verifyFace({ refno: fit, noun: item.generic }, db.sesno, probe.point, new Vector3(...probe.normal), guard.signal)) {
              valid = false;
              break;
            }
          }
          if (valid) rows.push(...found);
          else skipped++;
        } catch {
          guard.assertCurrent();
          unavailable++;
        }
      }
    }
    guard.assertCurrent();
    return { rows, skipped, unavailable };
  } finally {
    guard.dispose();
  }
}

export function insulationInput(raw: string): number | undefined {
  if (!raw.trim()) return 0;
  if (!/^\d+(?:\.\d{1,3})?$/.test(raw.trim())) return;
  const value = Number(raw);
  return value <= 1000 ? value : undefined;
}

export function allowanceText(row: SleeveClearance, insulation: number) {
  const value = radialAllowance(row, insulation);
  const label = insulation > 0 ? '试算下界' : '裸管下界';
  return label + ' ' + (Math.floor(value * 100) / 100).toFixed(2) + ' mm';
}

export function sleeveDimension(row: SleeveClearance, insulation: number): ExternalDimensionRecord {
  const metres = (p: Vec3): Vec3 => [p[0] / 1000, p[1] / 1000, p[2] / 1000];
  const target = metres(row.center);
  const label = '套管 ' + row.fit;
  const lines = [{ text: label }, { text: allowanceText(row, 0) }];
  if (insulation > 0) lines.push({ text: '保温 ' + insulation + ' mm · ' + allowanceText(row, insulation) });
  if (radialAllowance(row, insulation) < 0.01) lines.push({ text: '需复核，未判定碰撞' });
  return {
    id: row.id, source: 'branch-port', modelRefs: [row.fit, row.wall, row.segment], sourceLabel: label + ' · ' + row.segment, category: 'annotation', role: 'external-reference',
    layout: {
      id: row.id, role: 'external-reference', labelPinned: false, formattedLabel: label, labelAnchor: target,
      lines: [{ from: metres(row.entry), to: metres(row.exit), part: 'dimension' }], arrowLines: [],
      tag: { target, style: 'card', subject: row.fit, dot: true, lines },
    },
  };
}
