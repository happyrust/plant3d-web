import { Vector3 } from 'three';

import { pairReading, sameSessions, verifiedRun, type Input, type InsulatedReading, type Run } from './insulation';

import type { SpatialCenterlineResponse, SpatialPosition } from '@/api/genModelV1Api';
import type { PipeRowGroup, PipeRowMember } from '@/clearance/domain/pipeRowGeometry';

import { genModelV1SpatialCenterline, genModelV1SpatialNearbyBranches, genModelV1SurfaceClearance } from '@/api/genModelV1Api';
import { PIPE_CONNECTED_CLEARANCE_MM, pipeConnection, pipeConnectivityLine } from '@/clearance/domain/pipeConnectivity';
import { isFormalPipeRowGroup } from '@/clearance/domain/pipeRowGeometry';
import { assertSurfaceClearanceResponse } from '@/clearance/services/clearanceContract';
import { toRefnoKey } from '@/utils/refnoKey';

export type Batch = { rows: InsulatedReading[]; notes: string[] };
export type PipeSelection = {
  branches: readonly string[];
  radius: number;
  groups?: readonly PipeRowGroup[];
};

export const point = (p: SpatialPosition) => new Vector3(p.x, p.y, p.z);
export function refKey(raw: string) {
  const key = toRefnoKey(raw);
  if (!/^[1-9]\d*_[1-9]\d*$/.test(key)) throw new Error('请选择有效的构件编号。');
  return key;
}

export async function readRun(branch: string, input: Input, signal: AbortSignal) {
  const line = await genModelV1SpatialCenterline(branch, { includeInsulation: input.mode === 'auto', signal });
  signal.throwIfAborted();
  const run = verifiedRun(line, branch, input);
  if (!run.tubes.length) throw new Error(branch + (input.mode === 'auto'
    ? ' 未取得同版直管外径和保温依据。请核实目录、服务版本或改用手动试算。'
    : ' 未取得有效的目录外径或直管段。'));
  return { run, line };
}

export async function meshReading(rawSource: string, rawTarget: string, signal: AbortSignal): Promise<InsulatedReading> {
  const source = refKey(rawSource), target = refKey(rawTarget);
  if (source === target) throw new Error('请选择两个不同的实体。');
  const response = await genModelV1SurfaceClearance({ sourceRefno: source, targetRefno: target, targetKind: 'any',
    perpendicular: false, maxDistanceMm: 1e6 }, { signal });
  signal.throwIfAborted();
  assertSurfaceClearanceResponse(response);
  const r = response.result;
  if (toRefnoKey(response.source.refno) !== source || toRefnoKey(response.target.refno) !== target
    || !r || r.witness !== 'closest-points' || r.intersects || r.distance_mm < 0
    || !Number.isSafeInteger(response.model.source_sesno) || !Number.isSafeInteger(response.model.target_sesno)
    || response.model.source_sesno! < 0 || response.model.target_sesno! < 0
    || !Number.isFinite(r.distance_mm) || !Number.isFinite(response.error_bound_mm) || response.error_bound_mm < 0
    || ![r.source_point,r.target_point].every(v => v && [v.x,v.y,v.z].every(Number.isFinite))
    || refKey(r.source_leaf_refno) === refKey(r.target_leaf_refno)
    || response.warnings.length || response.error_bound_mm > 0.5
    || Math.abs(point(r.target_point).distanceTo(point(r.source_point)) - r.distance_mm) > 0.5) {
    throw new Error('实体相交、网格不全或版本未核实，不能给出有效净距。');
  }
  return {
    id: [source, target, 'mesh'].join(':'), source, target, label: source + ' ↔ ' + target, trial: false, bareMm: null,
    gapMm: r.distance_mm, basis: '指定实体净距',
    mesh: { source: refKey(r.source_leaf_refno), target: refKey(r.target_leaf_refno),
      sourceSession: response.model.source_sesno!, targetSession: response.model.target_sesno! },
    from: point(r.source_point).multiplyScalar(0.001).toArray(),
    to: point(r.target_point).multiplyScalar(0.001).toArray(),
    evidence: '指定实体表面 ' + r.source_leaf_refno + '@' + response.model.source_sesno + ' ↔ '
      + r.target_leaf_refno + '@' + response.model.target_sesno + ' · 不再扣减保温厚度',
  };
}

async function neighbours(branch: string, radius: number, signal: AbortSignal) {
  const targets = new Set<string>();
  let total: number | undefined;
  for (let page = 1; ; page++) {
    const result = await genModelV1SpatialNearbyBranches({ refno: branch, radius, page, perPage: 1000 }, { signal });
    signal.throwIfAborted();
    const before = targets.size;
    if (typeof result.has_more !== 'boolean' || result.truncated_candidates !== false || result.radius !== radius || result.center?.source !== 'refno_aabb_center'
      || !Number.isSafeInteger(result.total_count) || (total !== undefined && total !== result.total_count)
      || !Array.isArray(result.results) || result.results.length !== result.returned_count) {
      throw new Error('周边候选被截断或来源变化，请缩小检测范围。');
    }
    total = result.total_count;
    for (const item of result.results) {
      if (item.noun !== 'BRAN') throw new Error('周边候选未能解析为管道。');
      const ref = refKey(item.refno);
      if (ref !== branch) targets.add(ref);
    }
    if (!result.has_more && targets.size === total) break;
    if (!result.has_more || before === targets.size || targets.size >= total) throw new Error('周边候选分页不完整。');
  }
  return [...targets];
}

function sectionTube(run: Run, member: PipeRowMember) {
  const center = point(member.centerMm);
  const eligible = run.tubes.filter(t => member.run.segments.some(s => s.refno === t.segment.refno)
    && t.radius * 2 === member.odMm && member.odEvidence === 'catalogue'
    && Math.abs(center.distanceTo(t.start) + center.distanceTo(t.end) - t.segment.length_mm) < 0.05
    && center.clone().sub(t.start).cross(t.end.clone().sub(t.start).normalize()).length() < 0.05);
  return eligible.length === 1 ? eligible[0] : undefined;
}

export function rowReadings(groups: readonly PipeRowGroup[], runs: ReadonlyMap<string, Run>, manual: boolean): Batch {
  const rows: InsulatedReading[] = [], notes: string[] = [];
  if (!groups.length) throw new Error('请先检测连排间距，再复核该排的保温。');
  for (const group of groups) {
    const tentative = !isFormalPipeRowGroup(group);
    if (tentative) notes.push('归排待确认，以下只供截面试算。');
    for (const pair of group.pairs) {
      const a = runs.get(pair.source.branRefno), b = runs.get(pair.target.branRefno);
      const left = a && sectionTube(a, pair.source), right = b && sectionTube(b, pair.target);
      if (!a || !b || !left || !right) {
        notes.push('截面未落在已核实的唯一管段上，跳过 ' + pair.pairKey);
        continue;
      }
      const row = pairReading(a, b, manual || tentative, {
        left, right, x: point(pair.source.centerMm), y: point(pair.target.centerMm), key: group.key + ':' + pair.pairKey,
      });
      if (row) rows.push(row);
    }
  }
  return { rows, notes };
}

export async function measurePairs(selection: PipeSelection, inputs: readonly [Input, Input], signal: AbortSignal): Promise<Batch> {
  const [sourceInput, targetInput] = inputs;
  const trial = sourceInput.mode === 'manual' || targetInput.mode === 'manual';
  const branches = selection.branches.map(refKey);
  const source = branches[0];
  const nearby = branches.length === 1 && !selection.groups;
  if (!source || new Set(branches).size !== branches.length) throw new Error('请选择管道，重复管道不能互测。');
  if (nearby && !(Number.isFinite(selection.radius) && selection.radius > 0)) throw new Error('请输入正的搜索半径。');
  const runs = new Map<string, Run>();
  const links = new Map<string, ReturnType<typeof pipeConnectivityLine>>();
  const rows: InsulatedReading[] = [], notes: string[] = [];
  const save = (run: Run, line: SpatialCenterlineResponse) => {
    if (run.skipped) notes.push(run.branch + ' 有 ' + run.skipped + ' 段缺外径或保温依据，仅列已核实段。');
    runs.set(run.branch, run);
    links.set(run.branch, pipeConnectivityLine(run.branch, line));
  };
  const first = await readRun(source, sourceInput, signal);
  save(first.run, first.line);
  if (nearby) {
    const targetPadding = targetInput.mode === 'manual' ? targetInput.mm : targetInput.mode === 'auto' ? 1000 : 0;
    const padding = Math.max(...first.run.tubes.map(t => t.insulation.mm)) + targetPadding;
    branches.push(...await neighbours(source, Math.ceil(selection.radius + padding), signal));
  }
  let index = 1;
  async function load() {
    while (index < branches.length) {
      signal.throwIfAborted();
      const ref = branches[index++]!;
      try {
        const { run, line } = await readRun(ref, targetInput, signal);
        if (!sameSessions(first.run.version, run.version)) throw new Error('与源侧会话不一致');
        save(run, line);
      } catch (e) {
        signal.throwIfAborted();
        notes.push(ref + ' 已跳过，' + (e instanceof Error ? e.message : '读取失败'));
      }
    }
  }
  await Promise.all([load(), load(), load()]);
  if (selection.groups) {
    const result = rowReadings(selection.groups, runs, trial);
    return { rows: result.rows, notes: [...notes, ...result.notes] };
  }
  let connected = 0;
  for (const [i, key] of branches.entries()) {
    if (nearby && i > 0) break;
    const a = runs.get(key), ca = links.get(key);
    if (!a) continue;
    for (const target of branches.slice(i + 1)) {
      signal.throwIfAborted();
      const b = runs.get(target), cb = links.get(target);
      if (!b) continue;
      const connection = ca && cb && pipeConnection(ca, cb);
      if (connection === 'ends') { connected++; continue; }
      const row = pairReading(a, b, trial);
      if (!row || (nearby && row.gapMm > selection.radius)) continue;
      if (connection === 'branch') {
        try {
          const surface = await genModelV1SurfaceClearance({ sourceRefno: key, targetRefno: target,
            targetKind: 'any', perpendicular: false }, { signal });
          signal.throwIfAborted();
          assertSurfaceClearanceResponse(surface);
          if (!surface.result || toRefnoKey(surface.source.refno) !== key || toRefnoKey(surface.target.refno) !== target
            || surface.model.source_sesno !== a.version.sesno || surface.model.target_sesno !== b.version.sesno
            || surface.warnings.length) throw new Error('连接网格或会话不完整');
          if (surface.result.distance_mm <= PIPE_CONNECTED_CLEARANCE_MM) { connected++; continue; }
        } catch {
          signal.throwIfAborted();
          notes.push(row.label + ' 疑似支管连接，网格未能核实，已跳过。');
          continue;
        }
      }
      rows.push(row);
    }
  }
  if (connected) notes.push('已排除相连的 ' + connected + ' 对管道。');
  return { rows, notes };
}
