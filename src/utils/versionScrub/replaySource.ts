import type { HistoryManifest, ModelVersion, ModelVersionGeometry, ModelVersionSource } from '@/model-source/ports';
import type { ModelUnitGeometryDiff } from '@/utils/modelUnitVersionCompare';
import type { BrowseFrameDetail } from '@/viewer/modelUnitCompareController';

import { readHistoryAttributes } from '@/utils/historyAttributes';
import { buildModelUnitCompareView, type LoadedModelUnitComparePair } from '@/utils/modelUnitCompareLoader';
import { compareModelUnitGeometry, geometrySnapshotsFromInstanceEntries } from '@/utils/modelUnitVersionCompare';
import { retryOnBusy } from '@/utils/versionScrub/busyRetry';

type Unit = HistoryManifest['units'][number] & { geometry: ModelVersionGeometry };
export type ReplayFrame = { manifest: HistoryManifest; units: Map<string, Unit> };
export type ReplayTarget = { dbnum: number; refno: string; leaf: boolean };
export type ReplayChanges = { rows: ModelUnitGeometryDiff[]; added: number; modified: number; deleted: number };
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

function filterLeaf(g: ModelVersionGeometry, id: string): ModelVersionGeometry {
  const entries = new Map(g.entries);
  for (const key of entries.keys()) if (key !== id) entries.delete(key);
  return { ...g, entries, refnos: [...entries.keys()] };
}

/** Full membership comes from the target session even when geometry is shared. */
export class ReplaySource {
  private revision?: string;
  private limit?: Promise<number>;
  private cache = new Map<number, ReplayFrame>();
  private approved = false;
  constructor(private readonly source: ModelVersionSource, private readonly target: ReplayTarget) {}

  get cached() { return this.cache.size; }
  confirm() { this.approved = true; }
  clear() { this.cache.clear(); }

  async load(sesno: number, base: ReplayFrame | null, signal: AbortSignal, progress: ReplayProgress,
    prefetch = false): Promise<ReplayFrame> {
    const { source, target } = this;
    if (!source.historyManifest || !source.queryHistoryGeometry) throw new Error('当前服务不支持完整历史回放，请升级模型服务');
    const { dbnum, refno } = target;
    signal.throwIfAborted();
    const cached = this.cache.get(sesno);
    if (cached) return cached;
    const manifest = await source.historyManifest({
      dbnum, refno, sesno, baseSesno: base?.manifest.sesno, revision: this.revision,
    }, signal);
    signal.throwIfAborted();
    this.revision ??= manifest.revision;
    if (manifest.revision !== this.revision || manifest.sesno !== sesno || manifest.refno !== refno
      || manifest.dbnum !== dbnum || (base && base.manifest.revision !== this.revision)) {
      throw new Error('数据版本已变化，请退出回放并重新查询');
    }
    const units = new Map<string, Unit>();
    const pending = manifest.units.filter(item => {
      const previous = base?.units.get(item.unitRefno);
      if (!item.reuseBase || !previous || previous.owner !== item.owner || previous.noun !== item.noun) return true;
      units.set(item.unitRefno, { ...item, geometry: previous.geometry });
      return false;
    });
    if (prefetch && pending.length > 5) throw new DOMException('预取超出预算', 'AbortError');
    const threshold = Math.min(20, manifest.confirmThreshold ?? 20);
    if (!this.approved && pending.length > threshold) throw new ConfirmReplay(pending.length);
    const report = () => { if (!signal.aborted) progress(units.size, manifest.units.length); };
    report();
    this.limit ??= Promise.resolve(source.readRealtimeLimit?.()).then(n => Math.max(1, Math.min(16, n || 4)));
    const width = Math.min(pending.length, await this.limit);
    let index = 0;
    const worker = async () => {
      while (index < pending.length) {
        signal.throwIfAborted();
        const item = pending[index++]!;
        const { unitRefno } = item;
        const previous = base?.units.get(unitRefno)?.geometry;
        const response = await retryOnBusy(s => source.queryHistoryGeometry!({ dbnum, unitRefno, sesno }, {
          signal: s, manifestRevision: manifest.revision, ifNoneMatch: previous?.geometryKey,
        }), { signal, maxRetries: prefetch ? 0 : 3 }).catch(error => {
          signal.throwIfAborted();
          throw new Error(`单元 ${unitRefno} · ${error instanceof Error ? error.message : String(error)}`);
        });
        signal.throwIfAborted();
        if (response.sesno !== sesno) throw new Error(`单元 ${unitRefno} 返回了错误会话`);
        const geometry = response.kind === 'not-modified'
          ? previous?.geometryKey === response.geometryKey ? previous : null
          : target.leaf ? filterLeaf(response.geometry, refno) : response.geometry;
        if (!geometry) throw new Error(`单元 ${unitRefno} 缺少可复用的历史几何`);
        units.set(unitRefno, { ...item, geometry });
        report();
      }
    };
    await Promise.all(Array.from({ length: width }, worker));
    signal.throwIfAborted();
    const frame = { manifest, units };
    this.cache.set(sesno, frame);
    while (this.cache.size > 5) this.cache.delete(this.cache.keys().next().value!);
    return frame;
  }

  detail(frame: ReplayFrame): BrowseFrameDetail {
    const { dbnum, sesno, sessionTime } = frame.manifest;
    return {
      dbnum, sesno, sessionTime,
      units: [...frame.units.values()].map(({ unitRefno, geometry }) => ({
        unitRefno, entries: geometry.entries, geometryKey: geometry.geometryKey ?? null,
      })),
      attributesAt: (refno, signal) => readHistoryAttributes(this.source, { dbnum, refno, sesno }, signal),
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
      attributesAt: (side, id, signal) => readHistoryAttributes(this.source, {
        dbnum, refno: id, sesno: (side === 'before' ? a : b).manifest.sesno,
      }, signal),
    });
    view.detail.replay = true;
    return view;
  }
}

export class ConfirmReplay extends Error {
  constructor(readonly count: number) { super(`需要加载 ${count} 个历史单元`); }
}
