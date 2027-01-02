import type { HistoryManifest, HistoryTree, ModelVersion, ModelVersionGeometry, ModelVersionSource } from '@/model-source/ports';
import type { ModelUnitGeometryDiff } from '@/utils/modelUnitVersionCompare';
import type { BrowseFrameDetail } from '@/viewer/modelUnitCompareController';

import { HistoryQueryError } from '@/model-source/modelVersionErrors';
import { readHistoryAttributes } from '@/utils/historyAttributes';
import { buildModelUnitCompareView, type LoadedModelUnitComparePair } from '@/utils/modelUnitCompareLoader';
import { compareModelUnitGeometry, geometrySnapshotsFromInstanceEntries } from '@/utils/modelUnitVersionCompare';
import { retryOnBusy } from '@/utils/versionScrub/busyRetry';

type Unit = HistoryManifest['units'][number] & { geometry: ModelVersionGeometry; full?: ModelVersionGeometry };
const MAX_GEOMETRY_BATCH = 16;
export type ReplayMetrics = {
  sesno: number; baseSesno?: number; prefetch: boolean; manifestMs: number; treeMs: number; geometryMs: number;
  requested: number; reused: number; notModified: number; manifestHit: boolean; frameHit: boolean;
  result: 'loaded' | 'cancelled' | 'deferred' | 'failed' | 'displayed'; viewportMs?: number;
  reasons?: Record<string, number>;
  firstGeometryMs?: number; batches?: number;
};

export function reportReplayMetrics(metrics: ReplayMetrics) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('plant3d:history-replay-metrics', { detail: { ...metrics } }));
}
export type ReplayFrame = { manifest: HistoryManifest; units: Map<string, Unit>; tree?: HistoryTree; metrics?: ReplayMetrics };
export type ReplayTarget = { dbnum: number; refno: string; leaf: boolean; withinUnit?: boolean; selfOnly?: boolean };
export type ReplayChanges = { rows: ModelUnitGeometryDiff[]; added: number; modified: number; deleted: number };
export type GeometryBatch = (frame: ReplayFrame, done: number, total: number) => Promise<void>;
export type ReplayProgress = (loaded: number, total: number) => void;

export function changesBetween(previous: ReplayFrame | null, next: ReplayFrame): ReplayChanges {
  const counts: ReplayChanges = { rows: [], added: 0, modified: 0, deleted: 0 };
  if (!previous) return counts;
  const left = [], right = [];
  for (const id of new Set([...previous.units.keys(), ...next.units.keys()])) {
    const a = previous.units.get(id)?.geometry;
    const b = next.units.get(id)?.geometry;
    if (a?.geometryKey && b && a.geometryKey === b.geometryKey) continue;
    if (a) left.push(...geometrySnapshotsFromInstanceEntries(a.entries));
    if (b) right.push(...geometrySnapshotsFromInstanceEntries(b.entries));
  }
  for (const row of compareModelUnitGeometry(left, right)) {
    if (row.status === 'unchanged') continue;
    counts.rows.push(row);
    counts[row.status]++;
  }
  return counts;
}

function restrictGeometry(g: ModelVersionGeometry, ids: ReadonlySet<string>): ModelVersionGeometry {
  const entries = new Map(g.entries);
  for (const key of entries.keys()) if (!ids.has(key)) entries.delete(key);
  // The server digest covers the entire unit. The visible subset can change
  // even if the unit mesh hasn't changed, so never use it as a subset digest.
  return { ...g, geometryKey: undefined, entries, refnos: [...entries.keys()] };
}

/** Full membership comes from the target session even when geometry is shared. */
export class ReplaySource {
  private revision?: string;
  private limit?: Promise<number>;
  private cache = new Map<number, ReplayFrame>();
  private approved = false;
  private batchLimit = MAX_GEOMETRY_BATCH;
  // A prefetch or a large-frame confirmation may stop after the manifest.
  // Scope this hint to the exact displayed base, not just the target session.
  private prepared?: { at: number; base?: number; manifest: HistoryManifest };
  private generation = 0;
  constructor(private readonly source: ModelVersionSource, private readonly target: ReplayTarget, revision?: string) { this.revision = revision; }

  get cached() { return this.cache.size; }
  confirm() { this.approved = true; }
  clear() { this.generation++; this.cache.clear(); this.prepared = undefined; }

  async preview(sesno: number, signal: AbortSignal): Promise<HistoryTree | null> {
    const { dbnum, refno, leaf, withinUnit, selfOnly } = this.target;
    if (leaf || withinUnit || selfOnly || !this.source.historyLevel || this.cache.size) return null;
    const run = this.generation;
    const tree = await this.source.historyLevel({ dbnum, refno, sesno, revision: this.revision }, signal);
    signal.throwIfAborted();
    if (!tree || run !== this.generation) return null;
    if (tree.dbnum !== dbnum || tree.refno !== refno || tree.sesno !== sesno || !tree.revision
      || !tree.preview || tree.nodes[0]?.refno !== refno || (this.revision && tree.revision !== this.revision)) {
      throw new Error('预览层级与目标会话不一致');
    }
    this.revision = tree.revision;
    return tree;
  }

  async load(sesno: number, base: ReplayFrame | null, signal: AbortSignal, progress: ReplayProgress,
    prefetch = false, onBatch?: GeometryBatch): Promise<ReplayFrame> {
    const metrics: ReplayMetrics = {
      sesno, baseSesno: base?.manifest.sesno, prefetch, manifestMs: 0, treeMs: 0, geometryMs: 0,
      requested: 0, reused: 0, notModified: 0, manifestHit: false, frameHit: false, result: 'failed',
    };
    const run = this.generation;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    try {
      signal.throwIfAborted();
      const result = await this.readFrame(sesno, base, controller.signal, progress, metrics, run, onBatch);
      signal.throwIfAborted();
      metrics.result = 'loaded';
      return { ...result, metrics };
    } catch (error) {
      if (signal.aborted) metrics.result = 'cancelled';
      else if (error instanceof ConfirmReplay || (prefetch && controller.signal.aborted === false && error instanceof DOMException && error.name === 'AbortError')) {
        metrics.result = 'deferred';
      }
      cancel();
      throw error;
    } finally {
      signal.removeEventListener('abort', cancel);
      reportReplayMetrics(metrics);
    }
  }

  private async readFrame(sesno: number, base: ReplayFrame | null, signal: AbortSignal, progress: ReplayProgress,
    metrics: ReplayMetrics, run: number, onBatch?: GeometryBatch): Promise<ReplayFrame> {
    const { prefetch } = metrics;
    const { source, target } = this;
    if (!source.historyManifest || !source.queryHistoryGeometry) throw new Error('当前服务不支持完整历史回放，请升级模型服务');
    const { dbnum, refno } = target;
    signal.throwIfAborted();
    if (base && (base.manifest.dbnum !== dbnum || base.manifest.refno !== refno
      || (this.revision && base.manifest.revision !== this.revision))) throw new Error('历史帧的数据版本或范围已改变');
    const cached = this.cache.get(sesno);
    if (cached) {
      metrics.frameHit = true;
      metrics.reused = cached.units.size;
      return cached;
    }
    const start = performance.now();
    const ready = this.prepared;
    metrics.manifestHit = ready?.at === sesno && ready.base === base?.manifest.sesno;
    const manifest = metrics.manifestHit ? ready!.manifest : await source.historyManifest({
      dbnum, refno, sesno, baseSesno: base?.manifest.sesno, revision: this.revision,
    }, signal);
    signal.throwIfAborted();
    if (run !== this.generation) throw new DOMException('播放已结束', 'AbortError');
    metrics.manifestMs = performance.now() - start;
    metrics.reasons = manifest.reuseStats?.reasons;
    if (!manifest.revision || (this.revision && manifest.revision !== this.revision) || manifest.sesno !== sesno || manifest.refno !== refno
      || manifest.dbnum !== dbnum || (base && (base.manifest.revision !== manifest.revision
        || base.manifest.refno !== refno || base.manifest.dbnum !== dbnum))) {
      throw new Error('数据版本已变化，请退出回放并重新查询');
    }
    this.revision = manifest.revision;
    // An intermediate node in a delivery unit must exclude siblings even if
    // they share the same server-side geometry. Re-evaluate that subset per save.
    const withinUnit = target.leaf || target.withinUnit;
    const units = new Map<string, Unit>();
    const pending = manifest.units.filter(item => {
      const previous = base?.units.get(item.unitRefno);
      if (item.sourcePin || previous?.sourcePin || !item.reuseBase || !previous || previous.owner !== item.owner || previous.noun !== item.noun) return true;
      const geometry = withinUnit ? previous.full : previous.geometry;
      if (!geometry) return true;
      metrics.reused++;
      units.set(item.unitRefno, { ...item, geometry });
      return false;
    });
    const threshold = Math.min(20, manifest.confirmThreshold ?? 20);
    if ((prefetch && pending.length > 5) || (!this.approved && pending.length > threshold)) {
      this.prepared = { at: sesno, base: base?.manifest.sesno, manifest };
      if (prefetch) throw new DOMException('预取超出预算', 'AbortError');
      throw new ConfirmReplay(pending.length);
    }
    this.prepared = undefined;
    const report = () => { if (!signal.aborted) progress(units.size, manifest.units.length); };
    report();
    this.limit ??= Promise.resolve(source.readRealtimeLimit?.()).then(n => Math.max(1, Math.min(16, n || 4)));
    const width = Math.min(pending.length, await this.limit);
    const retry = { signal, maxRetries: prefetch ? 0 : 3 };
    const single = async (item: HistoryManifest['units'][number]) => {
      const { unitRefno } = item;
      const old = base?.units.get(unitRefno);
      const previous = item.sourcePin || old?.sourcePin ? undefined : withinUnit ? old?.full : old?.geometry;
      const pin = item.sourcePin ?? manifest;
      const response = await retryOnBusy(s => source.queryHistoryGeometry!({ dbnum: pin.dbnum, unitRefno, sesno: pin.sesno }, {
        signal: s, manifestRevision: pin.revision, ifNoneMatch: previous?.geometryKey,
      }), retry).catch(error => {
        signal.throwIfAborted();
        throw new Error(`单元 ${unitRefno} · ${error instanceof Error ? error.message : String(error)}`);
      });
      signal.throwIfAborted();
      if (response.sesno !== pin.sesno) throw new Error(`单元 ${unitRefno} 返回了错误会话`);
      if (response.kind === 'not-modified') metrics.notModified++;
      const geometry = response.kind === 'not-modified'
        ? previous?.geometryKey === response.geometryKey ? previous : null
        : response.geometry;
      if (!geometry) throw new Error(`单元 ${unitRefno} 缺少可复用的历史几何`);
      units.set(unitRefno, { ...item, geometry });
      report();
    };
    let index = 0;
    const worker = async (end: number, fallback: HistoryManifest['units']) => {
      while (index < end) {
        signal.throwIfAborted();
        const first = index++;
        const item = pending[first]!;
        const { dbnum, sesno, revision } = item.sourcePin ?? manifest;
        if (source.queryHistoryGeometryBatch && this.batchLimit > 1 && !base?.units.has(item.unitRefno)) {
          while (index < end && index - first < this.batchLimit) {
            const next = pending[index]!;
            const pin = next.sourcePin ?? manifest;
            if (base?.units.has(next.unitRefno) || dbnum !== pin.dbnum || sesno !== pin.sesno || revision !== pin.revision) break;
            index++;
          }
        }
        const last = index;
        metrics.requested += last - first;
        if (last === first + 1) {
          await single(item);
          continue;
        }
        const group = pending.slice(first, last);
        const unitRefnos = group.map(row => row.unitRefno);
        const geometries = await retryOnBusy(s => source.queryHistoryGeometryBatch!({ dbnum, sesno, revision, unitRefnos }, s), retry)
          .catch((error: unknown) => {
            signal.throwIfAborted();
            if (prefetch || !(error instanceof HistoryQueryError)
              || (error.code !== 'HISTORY_QUERY_TIMEOUT' && error.code !== 'CLIENT_TIMEOUT')) throw error;
            // A slow batch can exhaust a shared deadline even when each unit fits.
            this.batchLimit = Math.min(this.batchLimit, Math.floor(group.length / 2));
            return undefined;
          });
        signal.throwIfAborted();
        if (geometries === null || geometries === undefined) {
          if (geometries === null) this.batchLimit = 1;
          fallback.push(...group);
          continue;
        }
        for (const member of group) {
          const geometry = geometries.get(member.unitRefno);
          if (!geometry) throw new Error(`单元 ${member.unitRefno} 缺少历史几何`);
          units.set(member.unitRefno, { ...member, geometry });
        }
        report();
      }
    };
    const loadRange = async (end: number) => {
      const fallback: HistoryManifest['units'] = [];
      await Promise.all(Array.from({ length: width }, () => worker(end, fallback)));
      if (!fallback.length) return;
      let next = 0;
      await Promise.all(Array.from({ length: width }, async () => {
        while (next < fallback.length) await single(fallback[next++]!);
      }));
    };
    const begin = performance.now();
    const loadGeometry = async () => {
      // Later seeks keep the installed frame intact. A branch inside a unit
      // needs the complete membership before any sibling can be filtered.
      const stream = !base && !withinUnit && !target.selfOnly && !prefetch && onBatch && pending.length > 20;
      if (!stream) {
        await loadRange(pending.length);
        return;
      }
      let batchSize = Math.min(8, width * 2);
      while (index < pending.length) {
        const first = index;
        const end = Math.min(first + batchSize, pending.length);
        await loadRange(end);
        signal.throwIfAborted();
        if (run !== this.generation) throw new DOMException('播放已结束', 'AbortError');
        const batch = new Map<string, Unit>();
        for (const item of pending.slice(first, end)) batch.set(item.unitRefno, units.get(item.unitRefno)!);
        await onBatch!({ manifest, units: batch }, units.size, manifest.units.length);
        metrics.batches = (metrics.batches ?? 0) + 1;
        if (metrics.firstGeometryMs === undefined && [...batch.values()].some(u => u.geometry.entries.size)) {
          metrics.firstGeometryMs = performance.now() - start;
        }
        batchSize = Math.min(128, batchSize * 2);
      }
    };
    const [hierarchy] = await Promise.all([
      source.historyTree?.({ dbnum, refno, sesno, revision: manifest.revision,
        ...(!withinUnit && !target.selfOnly && source.historyChildren && { lazy: true }) }, signal)
        .finally(() => { metrics.treeMs = performance.now() - begin; }),
      loadGeometry()
        .finally(() => { metrics.geometryMs = performance.now() - begin; }),
    ]);
    if (run !== this.generation) throw new DOMException('播放已结束', 'AbortError');
    signal.throwIfAborted();
    if (hierarchy && (hierarchy.sesno !== sesno || hierarchy.revision !== manifest.revision
      || hierarchy.dbnum !== dbnum || hierarchy.refno !== refno || !!hierarchy.nodes.length !== manifest.exists)) {
      throw new Error('历史层级与目标会话不一致，请重新查询');
    }
    if (hierarchy) {
      for (const node of hierarchy.nodes) {
        if (!node.unit) continue;
        const unit = units.get(node.unit);
        if (!unit && node.sourcePin) throw new Error('历史树缺少对应的跨库单元');
        if (unit && (node.sourcePin?.dbnum !== unit.sourcePin?.dbnum
          || node.sourcePin?.sesno !== unit.sourcePin?.sesno || node.sourcePin?.revision !== unit.sourcePin?.revision)) {
          throw new Error('历史树与几何使用了不同的跨库保存');
        }
      }
    }
    const tree = hierarchy && (target.selfOnly || target.leaf)
      ? { ...hierarchy, nodes: hierarchy.nodes.slice(0, 1), changes: hierarchy.changes.filter(c => c.refno === refno) }
      : hierarchy;
    if (withinUnit) {
      if (!target.leaf && !tree) throw new Error('缺少历史层级，无法确定子树内的构件');
      const ids = new Set(tree?.nodes.map(n => n.refno) ?? [refno]);
      for (const unit of units.values()) {
        unit.full = unit.geometry;
        unit.geometry = restrictGeometry(unit.full, ids);
      }
    }
    const ordered = new Map(manifest.units.map(({ unitRefno }) => [unitRefno, units.get(unitRefno)!]));
    const frame = { manifest, units: ordered, tree };
    this.cache.set(sesno, frame);
    while (this.cache.size > 5) this.cache.delete(this.cache.keys().next().value!);
    return frame;
  }

  private attributes(frame: ReplayFrame, refno: string, signal?: AbortSignal) {
    const member = frame.tree?.nodes.find(row => row.refno === refno);
    const unit = frame.units.get(member?.unit ?? refno) ?? (member ? undefined
      : [...frame.units.values()].find(entry => entry.geometry.entries.has(refno)));
    const pin = member?.sourcePin ?? unit?.sourcePin ?? frame.manifest;
    return readHistoryAttributes(this.source, { dbnum: pin.dbnum, refno, sesno: pin.sesno, manifestRevision: pin.revision }, signal);
  }

  detail(frame: ReplayFrame): BrowseFrameDetail {
    const { dbnum, sesno, sessionTime } = frame.manifest;
    return {
      dbnum, sesno, sessionTime, manifestRevision: frame.manifest.revision,
      memberUnits: frame.tree && new Map(frame.tree.nodes.map(n => [n.refno, n.unit ?? frame.manifest.refno])),
      units: [...frame.units.values()].map(({ unitRefno, geometry }) => ({
        unitRefno, entries: geometry.entries, geometryKey: geometry.geometryKey ?? null,
      })),
      attributesAt: (refno, signal) => this.attributes(frame, refno, signal),
    };
  }

  compare(a: ReplayFrame, b: ReplayFrame, noun: string) {
    const { dbnum, refno } = this.target;
    const loaded: LoadedModelUnitComparePair[] = [];
    const absent: ModelVersionGeometry = { entries: new Map(), refnos: [], release: () => Promise.resolve() };
    for (const unitRefno of new Set([...a.units.keys(), ...b.units.keys()])) {
      const before = a.units.get(unitRefno);
      const after = b.units.get(unitRefno);
      const unitNoun = (before ?? after)!.noun;
      const version = (frame: ReplayFrame, unit?: Unit): ModelVersion => ({
        dbnum, unitRefno, unitNoun, sesno: frame.manifest.sesno,
        sessionTime: frame.manifest.sessionTime, impactKind: unit ? 'mesh' : 'tombstone',
      });
      loaded.push({ pair: { unitRefno, unitNoun, before: version(a, before), after: version(b, after) },
        geometries: { before: before?.geometry ?? absent, after: after?.geometry ?? absent } });
    }
    if (!loaded.length) throw new Error('这两个会话均无可对比的历史单元');
    const view = buildModelUnitCompareView(loaded, {
      dbnum, container: { unitRefno: refno, unitNoun: noun },
      attributesAt: (side, id, signal) => this.attributes(side === 'before' ? a : b, id, signal),
    });
    view.detail.replay = true;
    view.detail.manifestRevision = a.manifest.revision;
    return view;
  }
}

export class ConfirmReplay extends Error {
  constructor(readonly count: number) { super(`需要加载 ${count} 个历史单元`); }
}
