import { Vector3 } from 'three';

import { verifiedDependencies } from './verifiedDependencies';
import { wallFacePair, type WallPass } from './wallFaces';

import type { MbdV2SourceVersion } from './mbdV2Contract';
import type { ExternalDimensionRecord } from './normalizeExternalDimensions';
import type { Vec3 } from '../kernel/types';
import type { GeomInstQuery, SpatialClearanceCandidate, SpatialNearestClearanceResponse, SpatialPosition, V1Transform } from '@/api/genModelV1Api';

import {
  genModelV1PointToSurface, genModelV1SpatialCenterline, genModelV1SpatialNearestClearance,
} from '@/api/genModelV1Api';
import { getModelSource } from '@/model-source';
import { composeInstanceMatrix } from '@/model-source/genModelV1/instanceMapping';
import { collectRecordsByAncestor } from '@/model-source/genModelV1/modelRecords';
import { createGenModelV1GenerationGuard } from '@/model-source/genModelV1/serviceLifecycle';
import { parseMeshGeometry } from '@/utils/parseMeshGeometry';
import { toRefnoKey } from '@/utils/refnoKey';

export type WallCrossing = WallPass & Readonly<{
  id: string;
  wall: string;
  segment: string;
  order: number;
}>;

const vector = (p: SpatialPosition) => new Vector3(p.x, p.y, p.z);
const finite = (p?: SpatialPosition | null): p is SpatialPosition =>
  !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
const wallNouns = ['STWALL', 'GWALL', 'WALL'];
const toleranceMm = 0.5;
const probeOffsetMm = 5;

function completeWallGroups(near: SpatialNearestClearanceResponse) {
  const filters = near.resolved_filters;
  if (filters?.group_by !== 'noun' || filters.surface !== false || !Array.isArray(filters.target_nouns)
    || !wallNouns.every(noun => filters.target_nouns.includes(noun))
    || !Array.isArray(near.nearest_by_group) || !near.noun_counts) return false;
  const seen = new Set<string>();
  for (const { group, candidates } of near.nearest_by_group) {
    if (!wallNouns.includes(group) || seen.has(group) || !Array.isArray(candidates)
      || candidates.length !== (near.noun_counts[group] ?? 0) || candidates.some(c => c.noun !== group)) return false;
    seen.add(group);
  }
  return Object.entries(near.noun_counts).every(([noun, count]) => count === 0 || seen.has(noun));
}

function validTransform(t: V1Transform) {
  return t?.translation?.length === 3 && t.scale?.length === 3 && t.rotation?.length === 4
    && t.translation.every(Number.isFinite) && t.scale.every(s => Number.isFinite(s) && s > 0)
    && t.rotation.every(Number.isFinite) && Math.abs(Math.hypot(...t.rotation) - 1) < 1e-5;
}

export async function wallMesh(wall: SpatialClearanceCandidate, signal: AbortSignal) {
  const records = await collectRecordsByAncestor(wall.refno, { signal });
  const self = records.items.filter(item => toRefnoKey(item.refno) === wall.refno);
  const item = self[0];
  if (records.pending.length || records.truncatedRoots.length || Object.keys(records.errors).length) {
    throw new Error('墙体实例读取不完整。');
  }
  if (!item || self.length !== 1 || item.generic !== wall.noun || item.insts.length !== 1) return;
  const data = await instanceMesh(item, signal);
  if (data) return { ...data, item, items: records.items };
}

export async function loadWall(wall: SpatialClearanceCandidate, signal: AbortSignal) {
  const data = await wallMesh(wall, signal);
  const pair = data && wallFacePair(data.mesh, data.matrix);
  if (pair && data) return { pair, items: data.items };
}

export async function instanceMesh(item: GeomInstQuery, signal: AbortSignal) {
  if (item.insts.length !== 1) return;
  const instance = item.insts[0];
  if (!instance || instance.is_tubi || !instance.geo_hash?.trim()
    || !validTransform(item.world_trans) || !validTransform(instance.transform)) return;
  const response = await fetch(getModelSource().meshes.meshUrl(instance.geo_hash, ''), { signal });
  if (!response.ok) throw new Error('墙体网格读取失败。');
  const mesh = parseMeshGeometry(await response.arrayBuffer());
  if (!mesh) throw new Error('墙体网格无效。');
  return { mesh, matrix: composeInstanceMatrix(item.world_trans, instance.transform) };
}

export async function verifyFace(wall: Pick<SpatialClearanceCandidate, 'refno' | 'noun'>, session: number, hit: Vec3, normal: Vector3, signal: AbortSignal) {
  const contact = new Vector3(...hit);
  const outside = contact.clone().addScaledVector(normal, probeOffsetMm);
  const { x, y, z } = outside;
  const surface = await genModelV1PointToSurface({ targetRefno: wall.refno, point: { x, y, z } }, { signal });
  const r = surface.result;
  return surface.success === true && surface.method === 'point_to_surface' && surface.unit === 'mm'
    && surface.accuracy_class === 'exact-surface' && Number.isFinite(surface.error_bound_mm)
    && surface.error_bound_mm >= 0 && surface.error_bound_mm <= toleranceMm
    && surface.model?.target_sesno === session && surface.target?.noun === wall.noun
    && toRefnoKey(surface.target.refno) === wall.refno && finite(surface.query_point)
    && vector(surface.query_point).distanceTo(outside) <= toleranceMm
    && r?.feature === 'face' && toRefnoKey(r.target_leaf_refno) === wall.refno && r.target_leaf_noun === wall.noun
    && finite(r.target_point) && vector(r.target_point).distanceTo(contact) <= toleranceMm
    && Number.isFinite(r.distance_mm) && Math.abs(r.distance_mm - probeOffsetMm) <= toleranceMm
    && finite(r.normal) && vector(r.normal).distanceTo(normal) < 0.001;
}

export async function wallCrossings(branch: string, version: MbdV2SourceVersion, signal: AbortSignal) {
  const guard = createGenModelV1GenerationGuard(signal);
  try {
    return await readCrossings(branch, version, guard.signal, guard.assertCurrent);
  } finally {
    guard.dispose();
  }
}

export async function wallCandidates(branch: string, version: MbdV2SourceVersion, signal: AbortSignal, ensureCurrent: () => void) {
  ensureCurrent();
  const [line, near] = await Promise.all([
    genModelV1SpatialCenterline(branch, { signal }),
    genModelV1SpatialNearestClearance({
      sourceRefno: branch, sourceMode: 'bran_centerline', targetNouns: wallNouns,
      groupBy: 'noun', radius: 10, surface: false, maxPerGroup: 100,
    }, { signal }),
  ]);
  ensureCurrent();
  const read = verifiedDependencies(version, line.source_version);
  if (!read || !near.success || line.dbnum !== version.dbnum
    || toRefnoKey(line.refno) !== branch || near.source?.kind !== 'bran_centerline' || near.unit !== 'mm'
    || toRefnoKey(near.source.refno) !== branch || near.source.dbnum !== version.dbnum
    || near.model_version?.dbnum !== version.dbnum || near.model_version.sesno !== version.sesno) {
    throw new Error('管轴与标注的来源或版本不一致，请刷新标注。');
  }
  if (near.coverage !== 'global-tree' || near.spatial_state !== 'ready' || near.truncated_candidates !== false
    || near.distance_method !== 'centerline_aabb_clearance_mm' || !completeWallGroups(near)
    || line.segment_count !== line.segments.length || near.source.segment_count !== line.segment_count) {
    throw new Error('空间查询或中心线不完整，无法核实穿墙中心。');
  }
  const segments = line.segments.filter(s => s.implicit === true && s.noun === 'TUBI');
  const orders = new Set<number>();
  for (const s of segments) {
    if (!finite(s.start) || !finite(s.end) || !Number.isSafeInteger(s.order) || s.order < 0 || orders.has(s.order)
      || !s.refno?.trim() || !Number.isFinite(s.length_mm) || s.length_mm <= 0 || Math.abs(vector(s.start).distanceTo(vector(s.end)) - s.length_mm) > toleranceMm) {
      throw new Error('直管段标识或轴线无效，无法核实穿墙中心。');
    }
    orders.add(s.order);
  }
  const walls = near.nearest_by_group.flatMap(group => group.candidates.filter(c =>
    c.intersects === true && c.distance_mm === 0 && !c.vertical && wallNouns.includes(c.noun)));
  if (new Set(walls.map(w => w.refno)).size !== walls.length) throw new Error('墙体编号重复，无法确认归属。');
  return { walls: segments.length ? walls : [], segments, read };
}

async function readCrossings(branch: string, version: MbdV2SourceVersion, signal: AbortSignal, ensureCurrent: () => void) {
  const { walls, segments, read } = await wallCandidates(branch, version, signal, ensureCurrent);
  const crossings: WallCrossing[] = [];
  let skipped = 0;
  let unavailable = 0;
  for (const w of walls) {
    ensureCurrent();
    const db = w.dbnum && read.get(w.dbnum);
    if (!db || db.db_type !== 'DESI' || !/^[1-9]\d*_[1-9]\d*$/.test(w.refno)) {
      skipped++;
      continue;
    }
    const accepted: WallCrossing[] = [];
    try {
      const pair = (await loadWall(w, signal))?.pair;
      if (pair) {
        for (const s of segments) {
          ensureCurrent();
          const pass = pair.intersect(vector(s.start).toArray(), vector(s.end).toArray());
          if (!pass) continue;
          const normal = new Vector3(...pass.normal);
          if (!await verifyFace(w, db.sesno, pass.entry, normal, signal)
            || !await verifyFace(w, db.sesno, pass.exit, normal.negate(), signal)) continue;
          accepted.push({ ...pass, wall: w.refno, segment: s.refno, order: s.order,
            id: 'wall-crossing:' + branch + ':' + w.refno + ':' + s.order });
        }
      }
    } catch {
      ensureCurrent();
      unavailable++;
      skipped++;
      continue;
    }
    if (accepted.length) crossings.push(...accepted);
    else skipped++;
  }
  ensureCurrent();
  return { crossings, skipped, unavailable };
}

export function crossingDimension(c: WallCrossing): ExternalDimensionRecord {
  const metres = (v: Vec3): Vec3 => [v[0] / 1000, v[1] / 1000, v[2] / 1000];
  const target = metres(c.center);
  const label = '穿墙中心 · ' + c.wall;
  const coordinates = c.center.map((value, i) => 'XYZ'[i] + ' ' + Number(value.toFixed(2))).join('  ') + ' mm';
  return {
    id: c.id, source: 'branch-port', modelRefs: [c.wall, c.segment], sourceLabel: label + ' · ' + c.segment, category: 'annotation', role: 'external-reference',
    layout: {
      id: c.id, role: 'external-reference', labelPinned: false, formattedLabel: label, labelAnchor: target,
      lines: [{ from: metres(c.entry), to: metres(c.exit), part: 'dimension' }], arrowLines: [],
      tag: { target, style: 'card', subject: c.wall, dot: true, lines: [{ text: label }, { text: coordinates }] },
    },
  };
}
