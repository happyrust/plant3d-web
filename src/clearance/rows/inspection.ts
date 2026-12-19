import { detectPipeRows, isFormalPipeRowGroup, type PipeRowGroup, type PipeRowRunInput } from '../domain/pipeRowGeometry';

import type { SpatialCenterlineResponse, SpatialCenterlineSegment } from '@/api/genModelV1Api';
import type { RoomTubeCut } from '@/composables/useRoomClip';

import { buildStraightRuns, DEFAULT_PARALLEL_ANGLE_TOLERANCE_DEG, PIPE_JOINT_TOLERANCE_MM, type Vec3Mm } from '@/composables/branParallelSpacing';

export type BoxMm = { min: Vec3Mm; max: Vec3Mm };
export type Hole = { reason: string; box?: BoxMm };
export type Tube = { key: string; segment: string; cut?: RoomTubeCut; box?: BoxMm };
export type Branch = { refno: string; tubes?: Tube[] };
export type Scope = { kind: 'scene' | 'selection' | 'tubes'; branches: Branch[]; holes: Hole[] };
export type Inspection = {
  kind: Scope['kind'];
  lines: { branch: Branch; line: SpatialCenterlineResponse }[];
  holes: Hole[];
  maxAdjacent: number;
  minCommon: number;
};
export type RowFinding = { group: PipeRowGroup; state: 'ready' | 'candidate' | 'unverified'; reason: string };
export type Findings = { rows: RowFinding[]; warnings: string[]; checked: number };
const axes = ['x', 'y', 'z'] as const;
function bounds(a: Vec3Mm, b: Vec3Mm): BoxMm {
  const min = { ...a }, max = { ...a };
  for (const k of axes) {
    min[k] = Math.min(a[k], b[k]);
    max[k] = Math.max(a[k], b[k]);
  }
  return { min, max };
}
function close(a: BoxMm, b: BoxMm, margin: number) {
  return axes.every(k => a.min[k] <= b.max[k] + margin && b.min[k] <= a.max[k] + margin);
}

export function unavailable(branch: Branch, reason: string): Hole[] {
  const message = branch.refno + ' · ' + reason;
  if (!branch.tubes?.length) return [{ reason: message }];
  return branch.tubes.map(t => ({ reason: message, box: t.cut ? undefined : t.box }));
}

function fragments(s: SpatialCenterlineSegment, cut: RoomTubeCut): SpatialCenterlineSegment[] {
  const distance = (p: Vec3Mm, q: readonly number[]) => Math.hypot(p.x - q[0]!, p.y - q[1]!, p.z - q[2]!);
  const { a, b } = cut.axis;
  const reversed = distance(s.start, b) < distance(s.start, a);
  if (!(distance(s.start, reversed ? b : a) <= 1 && distance(s.end, reversed ? a : b) <= 1)) return [];
  const point = (t: number) => ({
    x: s.start.x + (s.end.x - s.start.x) * t,
    y: s.start.y + (s.end.y - s.start.y) * t,
    z: s.start.z + (s.end.z - s.start.z) * t,
  });
  return cut.pieces.map(([lo, hi]) => {
    const start = point(reversed ? 1 - hi : lo), end = point(reversed ? 1 - lo : hi);
    return { ...s, start, end, length_mm: (hi - lo) * s.length_mm };
  });
}

function runsOf(branch: Branch, line: SpatialCenterlineResponse, holes: Hole[]) {
  const refno = branch.refno;
  const parts: PipeRowRunInput[] = [];
  const options = { maxJointGapMm: PIPE_JOINT_TOLERANCE_MM, inferLegacyMemberOd: true };
  const segments = line.segments;
  if (line.refno.replace(/\//g, '_') !== refno || !segments.length || segments.some(s =>
    !s.refno || !s.start || !s.end || axes.some(k => !Number.isFinite(s.start[k]) || !Number.isFinite(s.end[k])))) {
    holes.push(...unavailable(branch, '中心线不完整'));
    return parts;
  }
  const add = (batch: SpatialCenterlineSegment[]) => {
    for (const run of buildStraightRuns({ ...line, segments: batch }, options)) {
      parts.push({ branRefno: refno, run });
    }
  };
  if (!branch.tubes) {
    add(segments);
    if (!parts.length) holes.push(...unavailable(branch, '没有可测直段'));
    return parts;
  }
  const remaining = new Map<string, Tube[]>();
  const seenSegments = new Set<string>();
  const repeatedSegments = new Set<string>();
  for (const segment of segments) {
    if (seenSegments.has(segment.refno)) repeatedSegments.add(segment.refno);
    seenSegments.add(segment.refno);
  }
  for (const t of branch.tubes) {
    const list = remaining.get(t.segment) ?? [];
    list.push(t);
    remaining.set(t.segment, list);
  }
  // 从完整中心线取得外径证据，仅让可见、连续的直管身参加量距。
  const full = buildStraightRuns(line, options);
  for (const whole of full) {
    let batch: SpatialCenterlineSegment[] = [];
    const flush = () => { if (batch.length) add(batch); batch = []; };
    for (const segment of whole.segments) {
      const matches = remaining.get(segment.refno);
      const t = matches?.[0];
      if (!t || matches?.length !== 1 || repeatedSegments.has(segment.refno) || !(segment.implicit || segment.noun === 'TUBI')) {
        flush();
        continue;
      }
      const withOd = !segment.diameter_evidence && whole.odEvidence === 'legacy-member'
        ? { ...segment, outside_diameter_mm: whole.outsideDiameterMm } : segment;
      if (t.cut) {
        flush();
        const pieces = fragments(withOd, t.cut);
        if (!pieces.length) continue;
        for (const piece of pieces) add([piece]);
      } else batch.push(withOd);
      remaining.delete(segment.refno);
    }
    flush();
  }
  for (const list of remaining.values()) {
    for (const t of list) holes.push({ box: t.cut ? undefined : t.box, reason: t.key + ' · 直段与中心线无法唯一对应' });
  }
  return parts;
}

// 按空间跨度最大的轴扫包围盒，保留可能相邻且方向相近的连通集合。
// 点对距离和角度仍由截面实算，包围盒只负责排除不可能的组合。
function neighborhoods(parts: PipeRowRunInput[], limit: number) {
  const entries = parts.map(input => ({ input, box: bounds(input.run.start, input.run.end) }));
  const extent = axes.map(k => {
    let min = Infinity, max = -Infinity;
    for (const { box } of entries) {
      const mid = (box.min[k] + box.max[k]) / 2;
      min = Math.min(mid, min);
      max = Math.max(mid, max);
    }
    return max - min;
  });
  const k = axes[extent.indexOf(Math.max(...extent))]!;
  entries.sort((a, b) => a.box.min[k] - b.box.min[k]);
  const parent = entries.map((_, i) => i);
  const root = (i: number) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  const cos = Math.cos(DEFAULT_PARALLEL_ANGLE_TOLERANCE_DEG * Math.PI / 180);
  entries.forEach(({ input, box }, i) => {
    const a = input.run.direction;
    for (let j = i + 1; j < entries.length; j++) {
      const other = entries[j]!;
      if (other.box.min[k] > box.max[k] + limit) break;
      const b = other.input.run.direction;
      if (Math.abs(a.x * b.x + a.y * b.y + a.z * b.z) >= cos && close(box, other.box, limit)) {
        parent[root(j)] = root(i);
      }
    }
  });
  const groups = new Map<number, PipeRowRunInput[]>();
  entries.forEach(({ input }, i) => {
    const key = root(i);
    const group = groups.get(key) ?? [];
    group.push(input);
    groups.set(key, group);
  });
  return groups.values();
}

function rowCount(group: PipeRowGroup) {
  return new Set(group.members.map(m => m.branRefno)).size;
}

function resolveRows(groups: PipeRowGroup[], source: Inspection, holes: Hole[]): RowFinding[] {
  // 按相同区段内的有序成员去重。两管连线不能否决证据更充分的异径管排。
  const kept: PipeRowGroup[] = [];
  const conflicted = new Set<string>();
  const members = (g: PipeRowGroup) => g.members.map(m => m.anchorRefno);
  for (const g of groups.sort((a, b) => b.members.length - a.members.length
    || Number(isFormalPipeRowGroup(b)) - Number(isFormalPipeRowGroup(a))
    || Number(a.alignMode === 'bottom') - Number(b.alignMode === 'bottom') || a.key.localeCompare(b.key))) {
    const ids = members(g);
    const same = kept.filter(other => other.section.axialStartMm < g.section.axialEndMm
      && other.section.axialEndMm > g.section.axialStartMm && other.members.some(m => ids.includes(m.anchorRefno)));
    const covered = same.some(other => {
      const order = members(other).filter(id => ids.includes(id));
      return other.section.axialStartMm <= g.section.axialStartMm && other.section.axialEndMm >= g.section.axialEndMm
        && (ids.join('|') === order.join('|') || ids.join('|') === order.reverse().join('|'));
    });
    if (covered) {
      // 管底归排与中心归排给出同一组成员时，不能丢掉网格的另一种等价排向。
      // 两点必共线产生的候选不能否定一排已经核实的异径管。
      if (g.ambiguous && ids.length >= 3) {
        for (const other of same) {
          if (other.members.length === ids.length && other.members.every(m => ids.includes(m.anchorRefno))) {
            conflicted.add(other.key);
          }
        }
      }
      continue;
    }
    if (same.length) {
      conflicted.add(g.key);
      for (const other of same) if (other.members.length >= 3 && ids.length >= 3) conflicted.add(other.key);
    }
    kept.push(g);
  }
  return kept.map(group => {
    const unknown = holes.some(h => !h.box || group.members.some(m =>
      close(h.box!, bounds(m.run.start, m.run.end), source.maxAdjacent)));
    if (unknown || group.incomplete) return { group, state: 'unverified', reason: '附近有未核实的管段，无法确认相邻关系' };
    if (conflicted.has(group.key)) return { group, state: 'candidate', reason: '成排方式存在冲突，请调整选择范围' };
    if (!isFormalPipeRowGroup(group)) return { group, state: 'candidate', reason: group.diagnostics.join('，') || '归排依据需要核对' };
    if (rowCount(group) < (source.kind === 'scene' ? 3 : 2)) {
      return { group, state: 'candidate', reason: '不足三个不同 BRAN，可手选测量' };
    }
    return { group, state: 'ready', reason: '' };
  });
}

export function inspectRows(source: Inspection): Findings {
  const holes = [...source.holes];
  let checked = 0;
  const parts: PipeRowRunInput[] = [];
  for (const { branch, line } of source.lines) {
    try {
      const runs = runsOf(branch, line, holes);
      if (runs.length) checked++;
      parts.push(...runs);
    } catch {
      holes.push(...unavailable(branch, '中心线解析失败'));
    }
  }
  const counts = new Map<string, number>();
  for (const { run } of parts) {
    const anchor = run.segments[0]!.refno;
    counts.set(anchor, (counts.get(anchor) ?? 0) + 1);
  }
  for (const { run, branRefno } of parts) {
    const s = run.segments[0]!;
    if (counts.get(s.refno)! > 1 || s.refno === 'Head~Tail') {
      run.inspectionAnchor = [branRefno, s.refno, s.order, ...axes.map(k => run.start[k].toFixed(3))].join('#');
    }
  }
  const rows: RowFinding[] = [];
  const warnings = new Set(holes.map(h => h.reason));
  for (const inputs of neighborhoods(parts, source.maxAdjacent)) {
    if (inputs.length < 2) continue;
    const groups: PipeRowGroup[] = [];
    for (const alignMode of ['center', 'bottom'] as const) {
      const detection = detectPipeRows(inputs, {
        alignMode, stableMembership: true,
        minCommonLengthMm: source.kind === 'tubes' ? 1 : source.minCommon,
        maxAdjacentCenterDistanceMm: source.maxAdjacent,
      });
      groups.push(...detection.groups);
    }
    rows.push(...resolveRows(groups, source, holes));
  }
  rows.sort((a, b) => a.group.key.localeCompare(b.group.key));
  return { rows, checked, warnings: [...warnings] };
}
