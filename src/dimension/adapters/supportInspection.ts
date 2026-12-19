import { Vector3 } from 'three';

import { checkedRigidPlacement } from './branchPort';
import {
  axisDistances, meshSection, nearestSupport, supportMesh, tubeAtStation, type SupportMesh, type SupportPoint, type SupportReading,
} from './supportClearance';
import { supportStations } from './supportSpacing';
import { matchesModelSessions, verifiedDependencies } from './verifiedDependencies';

import type { MbdV2Isoline, MbdV2SourceVersion } from './mbdV2Contract';
import type { Vec3 } from '../kernel/types';
import type { GeomInstQuery, V1Transform } from '@/api/genModelV1Api';

import {
  genModelV1ElementAttributes, genModelV1ElementPtset, genModelV1ModelBounds, genModelV1PointToSurface,
  genModelV1SpatialCenterline,
} from '@/api/genModelV1Api';
import { fetchMbdV2ObjectData } from '@/api/mbdV2Api';
import { getModelSource } from '@/model-source';
import { composeInstanceMatrix } from '@/model-source/genModelV1/instanceMapping';
import { collectRecordsByAncestor } from '@/model-source/genModelV1/modelRecords';
import { createGenModelV1GenerationGuard } from '@/model-source/genModelV1/serviceLifecycle';
import { parseMeshGeometry } from '@/utils/parseMeshGeometry';
import { toRefnoKey } from '@/utils/refnoKey';

export type SupportInspection = {
  station: SupportPoint;
  axial: SupportReading[];
};

export async function inspectSupports(
  branch: string, version: MbdV2SourceVersion, segments: readonly MbdV2Isoline[], outer: AbortSignal,
) {
  const guard = createGenModelV1GenerationGuard(outer);
  const { signal } = guard;
  try {
    const [pt, line] = await Promise.all([
      genModelV1ElementPtset({ refno: branch, includeMembers: true }, { signal }),
      genModelV1SpatialCenterline(branch, { signal }),
    ]);
    guard.assertCurrent();
    if (toRefnoKey(line.refno) !== branch || line.dbnum !== version.dbnum || !verifiedDependencies(version, line.source_version)
      || line.segment_count !== line.segments.length) throw new Error('管轴来源、版本或完整性未核实。');
    const { groups, spans, skipped } = await supportStations(branch, version, pt, segments,
      key => genModelV1ElementAttributes(key,{ signal }),signal);
    guard.assertCurrent();
    const members = pt.members!.filter(m => m?.dbnum === version.dbnum && m.unit === 'mm');
    const nouns = new Map(members.map(m => [toRefnoKey(m.refno),m.noun]));
    if (nouns.size !== members.length) throw new Error('管件编号重复，无法确认归属。');
    const points: SupportInspection[] = [];
    for (const group of groups) {
      const iso = segments.find(row => row.index === group.segment)!;
      const welds = members.flatMap(m => {
        const key = toRefnoKey(m.refno);
        const transform = m.noun === 'WELD' && iso.members.includes(key) && checkedRigidPlacement(m.world_transform);
        if (!transform) return [];
        return [{ key, point: new Vector3().setFromMatrixPosition(transform).toArray() }];
      });
      for (const s of group.stations) {
        const station = { ...s, segment: group.segment, tube: tubeAtStation(s,iso,line.segments) };
        points.push({ station, axial: axisDistances(station,nouns,welds) });
      }
    }
    return { points, spans, skipped };
  } finally {
    guard.dispose();
  }
}

function valid(t: V1Transform) {
  return t?.translation?.length === 3 && t.translation.every(Number.isFinite)
    && t.scale?.length === 3 && t.scale.every(v => Number.isFinite(v) && v > 0)
    && t.rotation?.length === 4 && t.rotation.every(Number.isFinite) && Math.abs(Math.hypot(...t.rotation) - 1) < 1e-5;
}

async function itemsOf(refno: string, version: MbdV2SourceVersion, signal: AbortSignal) {
  const [records, bounds] = await Promise.all([collectRecordsByAncestor(refno,{ signal }),genModelV1ModelBounds(refno,{ signal })]);
  if (!records.items.length || records.pending.length || records.truncatedRoots.length || Object.keys(records.errors).length
    || bounds.publication_status !== 'current' || bounds.stale !== false || toRefnoKey(bounds.refno) !== refno
    || bounds.model_count !== records.items.length || bounds.record_source_sessions?.some(d =>
    !version.databases.some(v => v.dbnum === d.dbnum && v.sesno === d.sesno))) {
    throw new Error('支架或管段网格不完整，无法核实支承面。');
  }
  return records.items;
}

async function readMeshes(records: GeomInstQuery[], signal: AbortSignal) {
  const meshes: SupportMesh[] = [];
  const sources = getModelSource().meshes;
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(4,records.length) }, async () => {
    while (cursor < records.length) {
      signal.throwIfAborted();
      const row = records[cursor++]!;
      if (!valid(row.world_trans) || !row.insts.length) throw new Error('构件缺少空间变换或实体。');
      for (const inst of row.insts) {
        if (!valid(inst.transform) || !inst.geo_hash?.trim() || inst.is_invalid_tubi || inst.is_tubi !== (row.generic === 'TUBI')) {
          throw new Error('模型变换或直管身份异常。');
        }
        const response = await fetch(sources.meshUrl(inst.geo_hash,''),{ signal });
        const mesh = response.ok && parseMeshGeometry(await response.arrayBuffer());
        const part = mesh && supportMesh(toRefnoKey(row.refno),row.generic,mesh,composeInstanceMatrix(row.world_trans,inst.transform));
        if (!part) throw new Error('网格不完整，请检查构件 ' + row.refno);
        meshes.push(part);
      }
    }
  }));
  return meshes.sort((a,b) => a.key.localeCompare(b.key));
}

async function verify(ref: string, noun: string, key: string, point: Vec3, session: number, signal: AbortSignal) {
  const [x,y,z] = point;
  const surface = await genModelV1PointToSurface({ targetRefno: ref, point: { x,y,z }, maxDistanceMm: 1 }, { signal });
  const r = surface.result;
  const q = surface.query_point;
  const finite = (p?: { x: number; y: number; z: number }) => p && [p.x, p.y, p.z].every(Number.isFinite);
  return surface.success === true && surface.unit === 'mm' && surface.method === 'point_to_surface'
    && surface.accuracy_class === 'exact-surface' && Number.isFinite(surface.error_bound_mm)
    && surface.error_bound_mm >= 0 && surface.error_bound_mm <= 0.5
    && toRefnoKey(surface.target.refno) === ref && surface.model.target_sesno === session && r
    && r.target_leaf_noun === noun && toRefnoKey(r.target_leaf_refno) === key
    && Number.isFinite(r.distance_mm) && r.distance_mm >= 0 && r.distance_mm <= 0.5
    && finite(q) && finite(r.target_point) && Math.hypot(q.x - x, q.y - y, q.z - z) <= 0.5
    && Math.hypot(r.target_point.x-x,r.target_point.y-y,r.target_point.z-z) <= 0.5;
}

export async function inspectSupportFaces(
  branch: string, version: MbdV2SourceVersion, station: SupportPoint, outer: AbortSignal, selectedPart = '',
  sessions?: Readonly<Record<number, number>>,
) {
  const tube = station.tube;
  if (!tube) throw new Error('未找到唯一对应直管。');
  const guard = createGenModelV1GenerationGuard(outer);
  const { signal } = guard;
  try {
    const result = await fetchMbdV2ObjectData(station.hanger, { signal });
    guard.assertCurrent();
    if (!result.ok) throw new Error('吊架缺少可核实的支架归属。');
    const { data } = result;
    const structure = toRefnoKey(data.subject?.refno);
    const supportVersion = data.meta.source_version;
    if (!data.subject || toRefnoKey(data.input_refno) !== station.hanger || toRefnoKey(data.branch_refno) !== structure || !/^\d+_\d+$/.test(structure)
      || !['STRU','SUPPO','SUPP'].includes(data.subject.noun)
      || !['em4_supp','em9_pipe_supp','em9_inst_supp'].includes(data.annotation_type ?? '')
      || !supportVersion || !verifiedDependencies(supportVersion,supportVersion)
      || !matchesModelSessions(supportVersion, sessions)
      || supportVersion.dbnum !== version.dbnum || supportVersion.sesno !== version.sesno
      || supportVersion.databases.some(db => version.databases.some(other => other.dbnum === db.dbnum
        && (db.sesno !== other.sesno || db.db_type !== other.db_type)))) {
      throw new Error('支架归属或库版本未核实。');
    }
    const [rows, parts] = await Promise.all([itemsOf(branch,version,signal),itemsOf(structure,supportVersion,signal)]);
    guard.assertCurrent();
    if (!/^(Head|[1-9]\d*_[1-9]\d*)~(Tail|[1-9]\d*_[1-9]\d*)$/.test(tube.refno)) throw new Error('管段端点编号无效。');
    const [start, end] = tube.refno.split('~').map(key => ['Head','Tail'].includes(key) ? branch : toRefnoKey(key));
    const instances = rows.filter(r => r.generic === 'TUBI' && toRefnoKey(r.owner) === branch
      && toRefnoKey(r.refno) === branch && r.tube && toRefnoKey(r.tube.from) === start && toRefnoKey(r.tube.to) === end);
    if (instances.length !== 1 || instances[0]!.insts.length !== 1) throw new Error('管身实例缺失或不唯一。');
    if (parts.some(p => toRefnoKey(p.owner) !== structure || p.generic === 'TUBI')) throw new Error('支架零件归属不明确。');
    const leaves = parts.map(part => ({ key: toRefnoKey(part.refno), noun: part.generic }));
    if (new Set(leaves.map(leaf => leaf.key)).size !== leaves.length || leaves.some(leaf => !/^\d+_\d+$/.test(leaf.key))) {
      throw new Error('支架零件编号缺失或重复。');
    }
    const targets = selectedPart ? parts.filter(part => toRefnoKey(part.refno) === selectedPart) : parts;
    if (!targets.length) throw new Error('该零件不属于当前支架。');
    const [pipe] = await readMeshes(instances, signal);
    if (!pipe) throw new Error('管身网格不完整。');
    const model = await readMeshes(targets, signal);
    guard.assertCurrent();
    const section = meshSection(station,pipe,model);
    const nearest = nearestSupport(station,pipe,model);
    if (nearest) section.push(nearest);
    const accepted: SupportReading[] = [];
    for (const row of section) {
      guard.assertCurrent();
      const part = model.find(m => m.key === row.target)!;
      const [pipeOk, faceOk] = await Promise.all([
        verify(branch, 'TUBI', branch, row.from, version.sesno, signal),
        verify(selectedPart || structure, part.noun, part.key, row.to, supportVersion.sesno, signal),
      ]);
      if (pipeOk && faceOk) accepted.push(selectedPart ? {
        ...row, id: row.id + ':leaf', kind: '指定零件 · ' + (row === nearest ? '最近点' : row.kind),
      } : row);
    }
    guard.assertCurrent();
    return { structure, leaves, parts: model, rows: accepted, skipped: section.length - accepted.length, capped: !nearest };
  } finally {
    guard.dispose();
  }
}
