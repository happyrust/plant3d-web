import { mbdCompanionParentId } from '../adapters/normalizeExternalDimensions';
import { MIN_PIPE_SPAN_PX, projectPipeSegment, type PipeProjection } from '../kernel/geometry/pipeProjection';
import { lerp3 } from '../kernel/vec';

import type { ExternalDimensionRecord } from '../adapters/normalizeExternalDimensions';
import type { ViewportProjector } from '../kernel/projector';
import type { ExplicitLayoutInput, ExplicitLodHiddenReason, OcclusionSource, Vec2, Vec3 } from '../kernel/types';
import type { ExternalDimensionRegistrySnapshot } from '../services/externalDimensionRegistry';

export const PIPE_DISPLAY_POLICY = {
  enter: 90, exit: 70, detail: 180, settleMs: 150, switchMs: 250, maxReadings: 6,
} as const;
export type PipeDisplayPolicy = typeof PIPE_DISPLAY_POLICY;
export type PipeFocusState = Readonly<{
  mode: 'far' | 'branch' | 'segment';
  subject: string | null;
  selected: string | null;
  source: 'auto' | 'isolated' | 'picked';
  scale: number;
  changes: number;
  reason?: 'outside' | 'distance';
}>;
export type PipeVisibilityDecision = {
  state: PipeFocusState;
  hidden: Map<string, ExplicitLodHiddenReason>;
  priority: string[];
  reveal: Set<string>;
  projections: Map<string, PipeProjection>;
  retryIn?: number;
};
type Row = ExternalDimensionRecord & { layout: ExplicitLayoutInput; mbdSubjectRefno: string };
type Candidate = { row: Row; score: number; distance: number; scale: number; span: number; at: Vec3; projection?: PipeProjection };
type Branch = { subject: string; rows: Candidate[]; score: number; scale: number };

function anchor(input: ExplicitLayoutInput): Vec3 {
  const d = input.dimension3d;
  return d ? lerp3(d.from, d.to, 0.5) : input.tag?.target ?? input.arcs?.[0]?.center ?? input.labelAnchor;
}

function scaleAt(projector: ViewportProjector, point: Vec3) {
  const scale = 1 / projector.worldPerPixelAt(point);
  return Number.isFinite(scale) && scale > 0 ? scale : 0;
}

function nearest(a: Vec2, b: Vec2, point: Vec2) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.min(1, Math.max(0, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(a[0] + dx * t - point[0], a[1] + dy * t - point[1]);
}

function project(row: Row, p: ViewportProjector): Candidate | undefined {
  const d = row.layout.dimension3d ?? (!row.layout.tag && !row.layout.arcs?.length
    ? row.layout.lines[0] : undefined);
  const projection = d && projectPipeSegment(d, p);
  if (d && !projection) return;
  const at = projection?.at ?? anchor(row.layout);
  const width = p.widthCssPx, height = p.heightCssPx;
  let from: Vec2, to: Vec2;
  if (projection) {
    from = projection.a;
    to = projection.b;
  } else {
    const a = p.project(at);
    if (!(a.x >= 0 && a.x <= width && a.y >= 0 && a.y <= height && Math.abs(a.depth) <= 1)) return;
    from = to = [a.x, a.y];
  }
  const span = projection?.span ?? 0;
  const distance = nearest(from, to, [width / 2, height / 2]);
  const score = distance - Math.min(span, width / 3) * 0.15;
  return { row, score, distance, at, span, projection, scale: scaleAt(p, at) };
}

function detailReading(row: Row) {
  const info = row.pipeInfo;
  if (!info || info.auxiliary) return false;
  return row.layout.pipe3d === 'angle' || row.layout.pipe3d === 'slope'
    || ['焊口号', '弯头', '弯管', '标高'].includes(info.kind);
}

function secondary(row: Row) {
  return row.layout.lod?.tier === 'secondary' && !row.layout.pipeAttaOnly;
}

const byScore = (a: Candidate, b: Candidate) => a.score - b.score || a.row.id.localeCompare(b.row.id);

/** The registry owns user visibility. View-dependent choices live only for this viewport. */
export class PipeFocus {
  private groups = new Map<string, Row[]>();
  private rows = new Map<string, Row>();
  private related = new Map<string, Row[]>();
  private isolated: string | null = null;
  private previous: string | null = null;
  private picked: string | null = null;
  private challenge: { subject: string; since: number } | null = null;
  private changes = 0;
  private probe: Vec3 | null = null;

  update({ visibleRecords, isolatedPipe, pipeSubjects }: ExternalDimensionRegistrySnapshot) {
    this.groups.clear();
    this.related.clear();
    this.rows.clear();
    for (const r of visibleRecords) {
      if (r.source !== 'mbd' || !r.mbdSubjectRefno || !pipeSubjects.has(r.mbdSubjectRefno)
        || !('lines' in r.layout) || r.pipeUnrestricted) continue;
      const row = r as Row;
      const group = this.groups.get(row.mbdSubjectRefno) ?? [];
      group.push(row);
      this.groups.set(row.mbdSubjectRefno, group);
      this.rows.set(row.id, row);
      const key = this.groupKey(row);
      if (key) {
        const related = this.related.get(key) ?? [];
        related.push(row);
        this.related.set(key, related);
      }
    }
    if (this.isolated !== isolatedPipe || (this.picked && !this.groups.has(this.picked))) this.picked = null;
    this.isolated = isolatedPipe;
    if (!this.previous || !this.groups.has(this.previous)) this.reset();
    this.challenge = null;
  }

  private groupKey(row: Row) {
    return row.pipeInfo?.group ? JSON.stringify([row.mbdSubjectRefno, row.pipeInfo.group]) : null;
  }

  private reset() {
    this.previous = this.picked = this.challenge = this.probe = null;
  }

  get enabled() { return this.groups.size > 0; }
  has(id: string | null) { return !!id && this.rows.has(id); }
  subject(id: string | null) { return id ? this.rows.get(id)?.mbdSubjectRefno : undefined; }
  parent(id: string) {
    const row = this.rows.get(id);
    return row ? mbdCompanionParentId(row) ?? id : id;
  }
  exits(p: ViewportProjector) {
    return !!this.probe && scaleAt(p, this.probe) < PIPE_DISPLAY_POLICY.exit;
  }
  needsFit(subject: string, p: ViewportProjector) {
    const measurements = this.groups.get(subject)?.filter(r => r.pipeFiltered || r.layout.dimension3d || r.layout.tag?.pipeReference) ?? [];
    return measurements.length > 0 && !measurements.some(row => {
      const item = project(row, p);
      return !!item;
    });
  }

  pin(subject: string | null) {
    this.picked = subject && this.groups.has(subject) ? subject : null;
    this.challenge = null;
  }
  pick(refno: string, point: Vec2, projector: ViewportProjector) {
    const matches: { row: Row; distance: number }[] = [];
    const owners = new Set<string>();
    for (const row of this.rows.values()) {
      if (row.mbdSubjectRefno !== refno && !row.pipeNodes?.includes(refno)) continue;
      owners.add(row.mbdSubjectRefno);
      const d = row.layout.dimension3d;
      const run = d && projectPipeSegment(d, projector);
      if (!d || !run) continue;
      const distance = nearest(run.a, run.b, point);
      if (distance <= 10 + d.surfaceM * scaleAt(projector, run.at)) matches.push({ row, distance });
    }
    matches.sort((a, b) => Number(secondary(a.row)) - Number(secondary(b.row)) || a.distance - b.distance);
    const [best, next] = matches;
    if (best && (!next || secondary(best.row) !== secondary(next.row) || next.distance - best.distance > 1)) {
      return { subject: best.row.mbdSubjectRefno, id: best.row.id };
    }
    return owners.size === 1 ? { subject: [...owners][0]!, id: null } : null;
  }

  decide(p: ViewportProjector, selectedId: string | null, now: number, occlusion?: OcclusionSource): PipeVisibilityDecision {
    const selected = selectedId ? this.rows.get(this.parent(selectedId)) : undefined;
    const forced = this.isolated ?? selected?.mbdSubjectRefno ?? this.picked;
    const branches: Branch[] = [];
    const outside = new Set<string>();
    const policy = PIPE_DISPLAY_POLICY;
    let inFrame = false;
    for (const [subject, members] of this.groups) {
      if (this.isolated && subject !== this.isolated) continue;
      const rows: Candidate[] = [];
      for (const row of members) {
        const detail = !row.pipeFiltered && !row.layout.dimension3d && !row.layout.tag?.pipeReference && row !== selected;
        if (detail && !detailReading(row)) continue;
        const item = project(row, p);
        if (!item) { outside.add(row.id); continue; }
        inFrame = true;
        if (detail && item.scale < policy.detail) continue;
        if (item.scale < (subject === this.previous ? policy.exit : policy.enter)) continue;
        rows.push(item);
      }
      rows.sort(byScore);
      const best = rows.find(x => x.row === selected)
        ?? rows.find(x => x.row.pipeFiltered || (!detailReading(x.row) && !secondary(x.row))) ?? rows.find(x => x.scale >= policy.detail);
      if (best) branches.push({ subject, rows, score: best.score, scale: best.scale });
    }
    branches.sort((a, b) => a.score - b.score || a.subject.localeCompare(b.subject));
    if (occlusion && branches.length > 1) {
      for (const branch of branches.slice(0, 6)) {
        const at = branch.rows[0]!.at;
        const start = p.unproject({ ...p.project(at), depth: -1 });
        if (start.every(Number.isFinite) && occlusion.isSegmentBlocked(start, at, 2 / branch.scale, { onModel: true })) {
          branch.score += Math.min(p.widthCssPx, p.heightCssPx) * 0.25;
        }
      }
      branches.sort((a, b) => a.score - b.score || a.subject.localeCompare(b.subject));
    }

    const previous = branches.find(b => b.subject === this.previous);
    const explicit = branches.find(b => b.subject === forced);
    let current = explicit ?? branches[0];
    let retryIn: number | undefined;
    if (!explicit && previous && current && current !== previous) {
      if (previous.score - current.score <= Math.min(p.widthCssPx, p.heightCssPx) * 0.05) {
        current = previous;
      } else {
        if (this.challenge?.subject !== current.subject) this.challenge = { subject: current.subject, since: now };
        const remaining = policy.switchMs - (now - this.challenge.since);
        if (remaining > 0) {
          current = previous;
          retryIn = remaining;
        }
      }
    }
    if (!retryIn) this.challenge = null;
    if (current && this.previous !== current.subject) this.changes++;
    if (!current) this.reset();
    else {
      this.previous = current.subject;
      this.probe = current.rows.find(x => x.row === selected)?.at ?? current.rows[0]!.at;
      // An explicit pick restores its branch once. Only isolation or a still
      // active selection may keep that branch pinned across later camera moves.
      if (!selected || !explicit) this.picked = null;
    }

    const single = current?.rows.find(x => x.row === selected);
    const state: PipeFocusState = {
      mode: !current ? 'far' : single ? 'segment' : 'branch',
      subject: current?.subject ?? null, selected: single?.row.id ?? null,
      reason: current ? undefined : inFrame ? 'distance' : 'outside',
      source: this.isolated ? 'isolated' : explicit ? 'picked' : 'auto',
      scale: current?.scale ?? 0, changes: this.changes,
    };
    const hidden = new Map<string, ExplicitLodHiddenReason>();
    for (const row of this.rows.values()) {
      const reason = outside.has(row.id) && (!current || current.subject === row.mbdSubjectRefno)
        ? 'pipe-outside' : !current ? 'pipe-far' : current.subject !== row.mbdSubjectRefno ? 'pipe-other'
          : single ? 'pipe-single' : row.layout.tag ? 'dense-tag' : secondary(row) ? 'secondary-far' : 'pipe-detail';
      hidden.set(row.id, reason);
    }
    const priority: string[] = [];
    const reveal = new Set<string>();
    const projections = new Map<string, PipeProjection>();
    if (current) {
      const candidates = single ? [single] : current.rows.filter(c => c.row.pipeFiltered || !secondary(c.row) || c.scale >= policy.detail);
      const order = (row: Row) => row.pipeFiltered ? 0 : detailReading(row) ? 2 : Number(secondary(row));
      const first = candidates.find(c => !secondary(c.row));
      candidates.sort((a, b) => order(a.row) - order(b.row)
        || Number(!!first?.row.chainId && b.row.chainId === first.row.chainId)
          - Number(!!first?.row.chainId && a.row.chainId === first.row.chainId)
        || byScore(a, b));
      const hasLongSpan = candidates.some(c => c.row.layout.dimension3d && c.span >= MIN_PIPE_SPAN_PX);
      const leaderOnly = !single && !hasLongSpan && candidates.some(c =>
        !c.row.pipeFiltered && c.row.layout.dimension3d);
      if (leaderOnly) {
        candidates.sort((a, b) => order(a.row) - order(b.row)
          || a.distance - b.distance || b.span - a.span || a.row.id.localeCompare(b.row.id));
      }
      let keptAutomaticLength = false;
      for (const { row, span, projection } of candidates) {
        if (leaderOnly && !row.pipeFiltered && !row.layout.dimension3d) continue;
        if (!single && !row.pipeFiltered && row.layout.dimension3d && span < MIN_PIPE_SPAN_PX
          && (hasLongSpan || keptAutomaticLength)) {
          hidden.set(row.id, 'short-line');
          continue;
        }
        if (!row.pipeFiltered && priority.length >= policy.maxReadings) {
          hidden.set(row.id, 'pipe-density');
          continue;
        }
        priority.push(row.id);
        if (row.layout.dimension3d && projection) {
          if (!row.pipeFiltered) keptAutomaticLength = true;
          projections.set(row.id, { ...projection, chainId: row.chainId, chainSeq: row.chainSeq });
        }
        hidden.delete(row.id);
        const key = this.groupKey(row);
        if (!row.pipeFiltered && detailReading(row)) reveal.add(row.id);
        if ((single || detailReading(row)) && key) {
          for (const member of this.related.get(key) ?? []) {
            hidden.delete(member.id);
            reveal.add(member.id);
          }
        }
      }
      for (const row of this.groups.get(current.subject)!) {
        const parent = mbdCompanionParentId(row);
        if (parent && priority.includes(parent)) {
          hidden.delete(row.id);
          if (reveal.has(parent)) reveal.add(row.id);
        }
      }
    }
    return { state, hidden, priority, reveal, projections, retryIn };
  }
}
