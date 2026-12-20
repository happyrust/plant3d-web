import { Box3, Line3, Matrix4, Plane, Triangle, Vector3 } from 'three';

import { point, readRun, refKey, type Batch } from './insulatedPairs';
import { evidence, metres, segmentPoints, type Input, type InsulatedReading, type Run } from './insulation';

import type { GeomInstQuery, SpatialClearanceCandidate, V1Transform } from '@/api/genModelV1Api';
import type { ParsedMeshGeometry } from '@/utils/parseMeshGeometry';

import { genModelV1ModelBounds, genModelV1PointToSurface, genModelV1SpatialNearestClearance } from '@/api/genModelV1Api';
import { assertNearestClearanceResponse, assertPointToSurfaceResponse } from '@/clearance/services/clearanceContract';
import { getModelSource } from '@/model-source';
import { composeInstanceMatrix } from '@/model-source/genModelV1/instanceMapping';
import { collectRecordsByAncestor } from '@/model-source/genModelV1/modelRecords';
import { parseMeshGeometry } from '@/utils/parseMeshGeometry';
import { toRefnoKey } from '@/utils/refnoKey';

export type StructureFilter = {
  category: 'wall' | 'column' | 'beam' | 'slab' | 'all';
  nouns: string;
  exclude: string;
  angle: number;
};

function axisToTriangle(a: Vector3, b: Vector3, tri: Triangle) {
  const axis = new Line3(a, b);
  const hit = tri.getPlane(new Plane()).intersectLine(axis, new Vector3());
  if (hit && tri.containsPoint(hit)) return { x: hit, y: hit, end: false, d: 0 };
  let best = { x: a, y: tri.closestPointToPoint(a, new Vector3()), end: true, d: Infinity };
  best.d = a.distanceTo(best.y);
  const q = tri.closestPointToPoint(b, new Vector3());
  if (q.distanceTo(b) < best.d) best = { x: b, y: q, end: true, d: q.distanceTo(b) };
  for (const [v, w] of [[tri.a, tri.b], [tri.b, tri.c], [tri.c, tri.a]] as const) {
    const { x, y } = segmentPoints(a, b, v, w);
    const end = x.distanceTo(a) < 0.01 || x.distanceTo(b) < 0.01;
    const d = x.distanceTo(y);
    if (d < best.d || (d === best.d && !end)) best = { x, y, end, d };
  }
  return best;
}

export function structureReading(run: Run, target: string, trial: boolean, mesh: ParsedMeshGeometry, matrix: Matrix4) {
  let best: InsulatedReading | undefined;
  const { positions, indices } = mesh;
  const vertices = Array.from({ length: positions.length / 3 }, (_, i) => new Vector3().fromArray(positions, i * 3).applyMatrix4(matrix));
  if (!vertices.length || vertices.some(p => !p.toArray().every(Number.isFinite)) || !indices.length || indices.length % 3) {
    throw new Error('结构网格顶点无效。');
  }
  const triangles: { tri: Triangle; bounds: Box3 }[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    const x = vertices[indices[i]!], y = vertices[indices[i + 1]!], z = vertices[indices[i + 2]!];
    if (!x || !y || !z) throw new Error('结构网格索引无效。');
    const tri = new Triangle(x, y, z);
    if (tri.getArea() > 0) triangles.push({ tri, bounds: new Box3().setFromPoints([x, y, z]) });
  }
  if (!triangles.length) throw new Error('缺少有效结构三角面。');
  for (const tube of run.tubes) {
    const r = tube.radius + tube.insulation.mm;
    const box = new Box3().setFromPoints([tube.start, tube.end]);
    const expanded = new Box3();
    for (const { tri, bounds } of triangles) {
      if (best) {
        const max = Math.max(0, best.gapMm + r);
        if (!expanded.copy(box).expandByScalar(max).intersectsBox(bounds)) continue;
      }
      const { d, x, y, end } = axisToTriangle(tube.start, tube.end, tri);
      const gapMm = d - r;
      if (best && (gapMm > best.gapMm || (gapMm === best.gapMm && (end || best.basis !== '管端下界')))) continue;
      const from = x.clone().addScaledVector(y.clone().sub(x).normalize(), r);
      best = {
        modelRefs: [tube.segment.refno],
        id: [run.branch, tube.segment.order, target].join(':'), source: run.branch, target, label: run.branch + ' ↔ ' + target,
        from: metres(from), to: metres(y), gapMm, bareMm: d - tube.radius,
        basis: end ? '管端下界' : '结构名义间隔', trial, evidence: evidence(run, tube),
      };
    }
  }
  return best;
}

function rigid(t: V1Transform) {
  return t?.rotation?.length === 4 && t.translation?.length === 3 && t.scale?.length === 3
    && t.rotation.every(Number.isFinite) && Math.abs(Math.hypot(...t.rotation) - 1) < 1e-5
    && t.translation.every(Number.isFinite) && t.scale.every(s => Number.isFinite(s) && s !== 0);
}

async function targetReading(run: Run, candidate: SpatialClearanceCandidate, trial: boolean, signal: AbortSignal) {
  const target = refKey(candidate.refno);
  let session = run.version.databases.find(d => d.dbnum === candidate.dbnum && d.db_type === 'DESI');
  if (!session) {
    const bounds=await genModelV1ModelBounds(target,{signal});
    const rows=bounds.record_source_sessions?.filter(d=>d.dbnum===candidate.dbnum);
    if(toRefnoKey(bounds.refno)!==target || bounds.publication_status!=='current' || bounds.stale!==false ||
      rows?.length!==1 || !Number.isSafeInteger(rows[0]!.sesno) || rows[0]!.sesno<0) throw new Error('跨库目标会话未知');
    session={...rows[0]!,db_type:'DESI'};
  }
  const data = await collectRecordsByAncestor(target, { signal });
  if (data.pending.length || data.truncatedRoots.length || Object.keys(data.errors).length) throw new Error('模型记录不完整');
  const bodies: GeomInstQuery[] = data.items.filter(item => toRefnoKey(item.refno) === target && item.generic === candidate.noun);
  let best: InsulatedReading | undefined;
  for (const body of bodies) {
    if (!rigid(body.world_trans) || !body.insts.length) throw new Error('结构实例不完整');
    for (const item of body.insts) {
      signal.throwIfAborted();
      if (!rigid(item.transform) || item.is_tubi || !item.geo_hash) throw new Error('结构几何变换无效');
      const response = await fetch(getModelSource().meshes.meshUrl(item.geo_hash, ''), { signal });
      const mesh = response.ok && parseMeshGeometry(await response.arrayBuffer());
      if (!mesh) throw new Error('原始网格不可用');
      const row = structureReading(run, target, trial, mesh, new Matrix4().fromArray(composeInstanceMatrix(body.world_trans, item.transform)));
      if (row && (!best || row.gapMm < best.gapMm)) best = row;
    }
  }
  if (!best) throw new Error('没有可复核的结构本体');
  const [x, y, z] = best.to.map(n => n * 1000);
  const check = await genModelV1PointToSurface({ targetRefno: target, point: { x: x!, y: y!, z: z! } }, { signal });
  assertPointToSurfaceResponse(check);
  if (check.model.target_sesno !== session.sesno || !check.result || check.result.distance_mm > 0.5
    || check.error_bound_mm > 0.5 || toRefnoKey(check.target.refno) !== target
    || toRefnoKey(check.result.target_leaf_refno) !== target
    || point(check.result.target_point).distanceTo(new Vector3(x, y, z)) > 0.5) throw new Error('结构会话或测点未核实');
  return { ...best, evidence: best.evidence + ' · ' + candidate.noun + ' ' + target + ' · ' + session.dbnum + '@' + session.sesno };
}

const nouns = (raw: string) => raw.split(/[,，\s]+/).filter(Boolean).map(x => x.toUpperCase());
export async function measureStructure(branch: string, input: Input, radius: number, filters: StructureFilter, signal: AbortSignal): Promise<Batch> {
  if (!Number.isFinite(radius) || radius <= 0) throw new Error('请填写正的搜索半径。');
  if (!Number.isFinite(filters.angle) || filters.angle < 0 || filters.angle > 45) throw new Error('请将轴线容差设置在 0 至 45 度。');
  const { run, line } = await readRun(refKey(branch), input, signal);
  const preset = filters.category === 'wall' || filters.category === 'column';
  const targetNouns = filters.category === 'beam' ? ['SCTN', 'GENSEC', 'BEAM'] : filters.category === 'slab'
    ? ['SLAB', 'FLOOR'] : preset ? undefined : nouns(filters.nouns);
  const expanded = Math.ceil(radius + Math.max(...run.tubes.map(t => t.radius + t.insulation.mm)));
  const result = await genModelV1SpatialNearestClearance({
    sourceRefno: branch, sourceMode: 'bran_centerline', targetNouns, groupBy: preset ? 'target_groups' : 'noun',
    targetGroups: preset ? [filters.category] : undefined, radius: expanded, maxPerGroup: 100,
    surface: false, structuralAngleDeg: filters.angle, excludeNouns: nouns(filters.exclude),
  }, { signal });
  signal.throwIfAborted();
  assertNearestClearanceResponse(result);
  if (result.spatial_state !== 'ready' || result.coverage !== 'global-tree' || result.resolved_filters.surface !== false
    || result.source.kind !== 'bran_centerline' || result.model_version?.dbnum !== run.version.dbnum || result.model_version.sesno !== run.version.sesno
    || result.resolved_filters.radius !== expanded || toRefnoKey(result.source.refno) !== branch
    || result.source.segment_count !== line.segment_count) throw new Error('结构候选与中心线版本或范围不符。');
  const notes: string[] = [], rows: InsulatedReading[] = [];
  if (run.skipped) notes.push(run.skipped + ' 个管段缺外径或保温依据，仅列已核实段。');
  const returned = result.nearest_by_group.reduce((sum, group) => sum + group.candidates.length, 0);
  if (result.truncated_candidates !== false || Object.values(result.noun_counts).reduce((sum, count) => sum + count, 0) !== returned) {
    notes.push('结构候选不完整，请缩小范围重测。');
  }
  const all = result.nearest_by_group.flatMap(g => g.candidates);
  const candidates = all.filter(c => filters.category !== 'beam' || c.noun === 'BEAM' || c.structural_class === 'beam');
  if (all.length > candidates.length) notes.push('已排除 ' + (all.length - candidates.length) + ' 个未确认梁轴向的候选。');
  for (const c of candidates) {
    signal.throwIfAborted();
    try {
      const row = await targetReading(run, c, input.mode === 'manual', signal);
      if (row.gapMm <= radius) rows.push(row);
    } catch (error) {
      signal.throwIfAborted();
      notes.push(c.refno + ' 已跳过，' + (error instanceof Error ? error.message : '读取失败'));
    }
  }
  return { rows, notes };
}
