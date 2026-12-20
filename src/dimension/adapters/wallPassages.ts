import { Box3, Vector3 } from 'three';

import { openingPass, openingProfiles, ringWall, type ArcPass, type OpeningPass } from './passageGeometry';
import { segmentDiameter } from './sleeveClearance';
import { verifyFace, wallCandidates, wallMesh } from './wallCrossing';
import { closedMesh, wallFacePair } from './wallFaces';

import type { MbdV2Isoline, MbdV2SourceVersion } from './mbdV2Contract';
import type { ExternalDimensionRecord } from './normalizeExternalDimensions';
import type { Vec3 } from '../kernel/types';
import type { ElementAttributesResponse, GeomInstQuery, SpatialPosition } from '@/api/genModelV1Api';

import { genModelV1ElementAttributes } from '@/api/genModelV1Api';
import { createGenModelV1GenerationGuard } from '@/model-source/genModelV1/serviceLifecycle';
import { toRefnoKey } from '@/utils/refnoKey';

type Identity = { id: string; wall: string; segment: string };
export type WallReading = Identity & (ArcPass | (OpeningPass & { od: number }));
export type PassageMode = 'openings' | 'arcs';

const xyz = (v: SpatialPosition): Vec3 => [v.x, v.y, v.z];

function design(data: ElementAttributesResponse, refno: string, noun: string, dbnum: number, session: number) {
  return data.complete === true && data.source === 'e3d-io' && data.noun === noun && toRefnoKey(data.refno) === refno
    && data.dbnum === dbnum && data.sesno === session;
}

function ringParameters(data: ElementAttributesResponse) {
  function value(name: string) {
    const all = data.attributes.filter(a => a.name === name && !a.is_unset);
    return all.length === 1 ? all[0]!.value : undefined;
  }
  const params = value('DESP');
  if (value('FUNC') !== 'RING' || !Array.isArray(params) || params.length < 2
    || !params.slice(0, 2).every(v => Number.isFinite(v) && v > 0)) return;
  return { thickness: Number(params[0]), height: Number(params[1]) };
}

export function clearOpening(boundary: Vec3[], items: GeomInstQuery[], wall: string) {
  if (!boundary.length || boundary.some(v => v.length !== 3 || !v.every(Number.isFinite))) return false;
  const aperture = new Box3().setFromPoints(boundary.map(p => new Vector3(...p))).expandByScalar(0.05);
  return items.every(item => {
    if (toRefnoKey(item.refno) === wall) return true;
    const box = item.world_aabb;
    if (!box || ![box.mins, box.maxs].every(v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))) return false;
    const bounds = new Box3(new Vector3(...box.mins), new Vector3(...box.maxs));
    return !bounds.isEmpty() && !bounds.intersectsBox(aperture);
  });
}

export async function wallPassages(mode: PassageMode, branch: string, version: MbdV2SourceVersion,
  isolines: readonly MbdV2Isoline[], signal: AbortSignal) {
  const guard = createGenModelV1GenerationGuard(signal);
  const rows: WallReading[] = [];
  let skipped = 0, unavailable = 0;
  try {
    const { walls, segments, read } = await wallCandidates(branch, version, guard.signal, guard.assertCurrent);
    for (const w of walls) {
      guard.assertCurrent();
      if (mode === 'arcs' ? w.noun !== 'WALL' : !['STWALL', 'GWALL'].includes(w.noun)) continue;
      const db = w.dbnum && read.get(w.dbnum);
      if (!db || db.db_type !== 'DESI' || !/^[1-9]\d*_[1-9]\d*$/.test(w.refno)) {
        skipped++;
        continue;
      }
      const accepted: WallReading[] = [];
      try {
        const data = await wallMesh(w, guard.signal);
        if (!data) { skipped++; continue; }
        const attr = await genModelV1ElementAttributes(w.refno, { signal: guard.signal });
        if (!design(attr, w.refno, w.noun, db.dbnum, db.sesno)) { skipped++; continue; }
        const body = mode === 'arcs' && closedMesh(data.mesh, data.matrix);
        const params = body && ringParameters(attr);
        const ring = body && params && ringWall(body, data.item.world_trans.translation, params.thickness, params.height);
        const straight = mode === 'openings' && wallFacePair(data.mesh, data.matrix);
        const holes = straight ? openingProfiles(straight) : [];
        for (const segment of segments) {
          guard.assertCurrent();
          const from = xyz(segment.start), to = xyz(segment.end);
          const id = [mode, branch, w.refno, segment.order].join(':');
          const identity = { wall: w.refno, segment: segment.refno, id };
          let row: WallReading | undefined;
          if (ring) {
            const pass = ring.pass(from, to);
            if (pass) row = { ...identity, ...pass };
          } else if (holes.length) {
            const od = segmentDiameter(segment, isolines);
            const bore = segment.diameter_evidence?.arrive_bore_mm;
            if (!od || (bore != null && (!Number.isFinite(bore) || bore <= 0 || bore > od))) continue;
            for (const hole of holes) {
              const pass = openingPass(hole, from, to, od);
              if (!pass || !clearOpening(pass.boundary, data.items, w.refno)) continue;
              if (row) { row = undefined; break; }
              row = { ...identity, ...pass, od };
            }
          }
          if (!row) continue;
          let verified = true;
          for (const probe of row.probes) {
            guard.assertCurrent();
            if (!await verifyFace(w, db.sesno, probe.point, new Vector3(...probe.normal), guard.signal)) {
              verified = false;
              break;
            }
          }
          if (verified) accepted.push(row);
        }
        if (!accepted.length) skipped++;
        rows.push(...accepted);
      } catch {
        guard.assertCurrent();
        unavailable++;
      }
    }
    guard.assertCurrent();
    return { rows, skipped, unavailable };
  } finally {
    guard.dispose();
  }
}

export function passageLabel(row: WallReading) {
  if (row.kind === '弧墙') return '沿管轴 ' + row.length.toFixed(2) + ' mm';
  return row.gap < 0.01 ? '余量不足，需复核' : '裸管净距 ' + row.gap.toFixed(2) + ' mm';
}

export function passageDimension(row: WallReading): ExternalDimensionRecord {
  const metres = (v: Vec3): Vec3 => [v[0] / 1000, v[1] / 1000, v[2] / 1000];
  const label = row.kind + ' · ' + row.wall;
  const gap = row.kind !== '弧墙' && row.gap >= 0.01;
  const target = metres(gap ? row.rim : row.center);
  return {
    id: row.id, source: 'branch-port', modelRefs: [row.wall, row.segment], sourceLabel: label + ' · ' + row.segment, category: 'annotation', role: 'external-reference',
    layout: {
      id: row.id, role: 'external-reference', labelPinned: false, formattedLabel: label, labelAnchor: target,
      lines: [{ from: metres(gap ? row.pipe : row.entry), to: metres(gap ? row.rim : row.exit), part: 'dimension' }],
      arrowLines: [],
      tag: { target, style: 'card', subject: row.wall, dot: true, lines: [{ text: label }, { text: passageLabel(row) }] },
    },
  };
}
