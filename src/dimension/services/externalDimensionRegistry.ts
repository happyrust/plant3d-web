import { externalDimensionCategory, mbdCompanionParentId } from '../adapters/normalizeExternalDimensions';

import type {
  ExternalDimensionRecord,
  ExternalDimensionSource,
} from '../adapters/normalizeExternalDimensions';

export type { ExternalDimensionSource };

export type DimensionLayer = 'mbd' | 'pipe-row';
export type LocationBlocks = ReadonlyMap<string, string>;

export type ExternalDimensionRegistrySnapshot = Readonly<{
  records: readonly ExternalDimensionRecord[];
  /** 仅按图元类别筛选。手动隐藏和关闭整层的记录仍能在明细中查看。 */
  listedRecords: readonly ExternalDimensionRecord[];
  visibleRecords: readonly ExternalDimensionRecord[];
  hiddenIds: ReadonlySet<string>;
  /** 定位受限的原因。当前支管隔离可切换，远景收纳也允许定位。 */
  locationBlocks: LocationBlocks;
  /** 临时隔离只改变投影清单，保留每个图元的显隐选择。 */
  isolatedPipe: string | null;
  pipeSubjects: ReadonlySet<string>;
  /** 仅在主尺寸隐藏期间生效，不修改小字自身的选择。 */
  hiddenByParentIds: ReadonlySet<string>;
  /** 外部尺寸（ADR 0041 术语）。 */
  dimensionRecords: readonly ExternalDimensionRecord[];
  /** 外部标注图元（标签/引线/辅助几何/焊缝/坡度）。 */
  annotationRecords: readonly ExternalDimensionRecord[];
}>;

export type ExternalDimensionRegistryListener = (
  snapshot: ExternalDimensionRegistrySnapshot,
) => void;

export class ExternalDimensionRegistry {
  private recordsBySource: ReadonlyMap<ExternalDimensionSource, readonly ExternalDimensionRecord[]> = new Map();
  private kinds: ReadonlySet<string> | null = null;
  private listedById = new Map<string, ExternalDimensionRecord>();

  setMbdKinds(kinds: ReadonlySet<string> | null): void {
    if (this.kinds === kinds || (kinds && this.kinds && this.kinds.size === kinds.size
      && [...kinds].every(kind => this.kinds!.has(kind)))) return;
    this.kinds = kinds && new Set(kinds);
    this.projectKinds();
    this.publish();
  }

  private projectKinds(): void {
    if (!this.kinds) {
      this.listedById = this.byId;
      return;
    }
    const listed = new Map<string, ExternalDimensionRecord>();
    const subjectsWithGeometry = new Set<string>();
    for (const [id, record] of this.byId) {
      if (record.source !== 'mbd') {
        listed.set(id, record);
        continue;
      }
      const parent = this.byId.get(this.parentIds.get(id) ?? '');
      if (!this.kinds.has(record.mbdKind ?? '') || (parent?.mbdKind && !this.kinds.has(parent.mbdKind))) continue;
      if (record.mbdPipe && !record.pipeUnrestricted) {
        if (record.mbdSubjectRefno && 'pipe3d' in record.layout && record.layout.pipe3d) {
          subjectsWithGeometry.add(record.mbdSubjectRefno);
        }
        listed.set(id, { ...record, pipeFiltered: true });
      } else if ('flatPipe' in record.layout && record.layout.flatPipe) {
        const { flatPipe: _flat, ...layout } = record.layout;
        listed.set(id, { ...record, layout });
      } else listed.set(id, record);
    }
    // 只剩辅助图元的管道包仍属于原支管，不能随类别切换丢掉隔离与聚焦。
    for (const [id, record] of listed) {
      if (record.pipeFiltered && record.mbdSubjectRefno && !subjectsWithGeometry.has(record.mbdSubjectRefno)) {
        listed.set(id, { ...record, pipeAuxiliary: true });
      }
    }
    this.listedById = listed;
  }

  private readonly explicitlyHidden = new Set<string>();
  private readonly hiddenLayers = new Set<DimensionLayer>();

  /** 只改变当前视口的呈现，不改逐项隐藏、来源数据或持久化偏好。 */
  setLayerVisible(layer: DimensionLayer, visible: boolean): void {
    if (this.isLayerVisible(layer) === visible) return;
    if (visible) this.hiddenLayers.delete(layer);
    else this.hiddenLayers.add(layer);
    this.publish();
  }

  isLayerVisible(layer: DimensionLayer): boolean {
    return !this.hiddenLayers.has(layer);
  }

  private byId = new Map<string, ExternalDimensionRecord>();
  private pipeSubjects = new Set<string>();
  private isolatedPipe: string | null = null;
  private inspection: ReadonlySet<string> | null = null;
  private parentIds = new Map<string, string>();
  private hiddenByModel = new Set<string>();
  private modelVisible?: (ref: string) => boolean;

  /** 场景显隐与用户的逐条隐藏、隔离相互独立。相机变化无需重算。 */
  syncModelVisibility(visible?: (ref: string) => boolean): void {
    this.modelVisible = visible;
    if (this.refreshModelVisibility()) this.publish();
  }

  private refreshModelVisibility(): boolean {
    const hidden = new Set<string>();
    const visible = this.modelVisible;
    if (visible) {
      for (const record of this.byId.values()) {
        if (record.modelRefs?.some(key => !visible(key)) ||
          (record.source === 'mbd' && record.pipeNodes?.some(key => !visible(key))) ||
          (record.mbdSubjectRefno && !visible(record.mbdSubjectRefno)) ||
          ('lines' in record.layout && record.layout.tag?.subject &&
            !visible(record.layout.tag.subject))) hidden.add(record.id);
      }
      for (const [id, parent] of this.parentIds) {
        if (hidden.has(parent)) hidden.add(id);
      }
    }
    if (hidden.size === this.hiddenByModel.size && [...hidden].every(id => this.hiddenByModel.has(id))) return false;
    this.hiddenByModel = hidden;
    return true;
  }

  isHiddenByModel(id: string): boolean {
    return this.hiddenByModel.has(id);
  }

  private mbdIncluded: ReadonlySet<string> | null = null;

  /** 视图筛选独立于用户显隐。来源更新时同步重算，避免刷新时闪出未选中的记录。 */
  private mbdFilter: ((records: readonly ExternalDimensionRecord[]) => ReadonlySet<string>) | null = null;

  excludedByMbdFilter(id: string): boolean {
    return this.mbdIncluded !== null && !this.mbdIncluded.has(id) && this.byId.get(id)?.source === 'mbd';
  }

  setMbdFilter(filter: typeof this.mbdFilter): void {
    this.mbdFilter = filter;
    this.mbdIncluded = filter?.(this.recordsBySource.get('mbd') ?? []) ?? null;
    this.publish();
  }

  private readonly listeners = new Set<ExternalDimensionRegistryListener>();

  get snapshot(): ExternalDimensionRegistrySnapshot {
    const records = [...this.byId.values()];
    const listedRecords = this.listedById === this.byId ? records : [...this.listedById.values()];
    const hiddenIds = new Set(this.explicitlyHidden);
    const locationBlocks = new Map<string, string>();
    for (const record of records) {
      const reason = this.locationBlock(record.id);
      if (reason) locationBlocks.set(record.id, reason);
    }
    const hiddenByParentIds = new Set<string>();
    for (const [id, parentId] of this.parentIds) {
      if (this.explicitlyHidden.has(parentId)) {
        hiddenByParentIds.add(id);
        hiddenIds.add(id);
      }
    }
    return {
      records,
      listedRecords,
      locationBlocks,
      visibleRecords: listedRecords.filter(record => !locationBlocks.has(record.id) && !this.outsidePipe(record)),
      isolatedPipe: this.isolatedPipe,
      pipeSubjects: this.pipeSubjects,
      hiddenIds,
      hiddenByParentIds,
      dimensionRecords: records.filter(
        record => externalDimensionCategory(record) === 'dimension',
      ),
      annotationRecords: records.filter(
        record => externalDimensionCategory(record) === 'annotation',
      ),
    };
  }

  replaceSource(
    source: ExternalDimensionSource,
    records: readonly ExternalDimensionRecord[],
  ): void {
    const mismatched = records.find(record => record.source !== source);
    if (mismatched) {
      throw new Error(
        `External dimension "${mismatched.id}" belongs to "${mismatched.source}", `
        + `not "${source}"`,
      );
    }
    this.replace(new Map(this.recordsBySource).set(source, [...records]));
  }

  /** 视口直接替换全部来源时也使用同一套身份校验和显隐规则，只发布一次。 */
  replaceAll(records: readonly ExternalDimensionRecord[]): void {
    const groups = new Map<ExternalDimensionSource, ExternalDimensionRecord[]>();
    for (const record of records) {
      const group = groups.get(record.source);
      if (group) group.push(record);
      else groups.set(record.source, [record]);
    }
    this.replace(groups);
  }

  private replace(groups: ReadonlyMap<ExternalDimensionSource, readonly ExternalDimensionRecord[]>): void {
    const byId = new Map<string, ExternalDimensionRecord>();
    for (const records of groups.values()) {
      for (const record of records) {
        if (byId.has(record.id)) throw new Error(`Duplicate external dimension id "${record.id}"`);
        byId.set(record.id, record);
      }
    }
    const parentIds = new Map<string, string>();
    const subjects = new Set<string>();
    for (const record of groups.get('mbd') ?? []) {
      if (record.mbdSubjectRefno && (record.pipeAuxiliary || ('pipe3d' in record.layout && record.layout.pipe3d))) {
        subjects.add(record.mbdSubjectRefno);
      }
      const parentId = mbdCompanionParentId(record);
      if (!parentId) continue;
      const parent = byId.get(parentId);
      if (parent?.source === 'mbd' && externalDimensionCategory(parent) === 'dimension'
        && parent.mbdSubjectRefno === record.mbdSubjectRefno) parentIds.set(record.id, parentId);
    }
    for (const id of this.explicitlyHidden) {
      const next = byId.get(id);
      const before = this.byId.get(id);
      if (!next || before?.source !== next.source || before.mbdSubjectRefno !== next.mbdSubjectRefno) {
        this.explicitlyHidden.delete(id);
      }
    }
    if (this.inspection && [...this.inspection].some(id => byId.get(id) !== this.byId.get(id))) {
      this.inspection = null;
    }
    this.pipeSubjects = subjects;
    if (this.isolatedPipe && !subjects.has(this.isolatedPipe)) this.isolatedPipe = null;
    this.byId = byId;
    this.parentIds = parentIds;
    this.projectKinds();
    this.recordsBySource = groups;
    this.mbdIncluded = this.mbdFilter?.(groups.get('mbd') ?? []) ?? null;
    this.refreshModelVisibility();
    this.publish();
  }

  /** 屏幕外、视距收起与布局避让不阻止定位。 */
  locationBlock(id: string): string | undefined {
    const record = this.byId.get(id);
    if (!record) return '标注已失效';
    if (this.hiddenByModel.has(id)) return '模型已隐藏';
    if (record.source === 'mbd' && !this.isLayerVisible('mbd')) return '请先开启 MBD 标注';
    if (record.source === 'clearance' && record.pipeRow && !this.isLayerVisible('pipe-row')) return '请先开启排管间距';
    if (!this.listedById.has(id)) return '类别已关闭';
    if (this.excludedByMbdFilter(id)) return '不在当前核对范围';
    if (this.explicitlyHidden.has(id)) return '已手动隐藏';
    if (this.isHidden(id)) return '主尺寸已隐藏';
    if (this.inspection && record.source === 'mbd' && !this.inspection.has(id)) return '请先退出单独查看';
    return undefined;
  }

  private outsidePipe(record: ExternalDimensionRecord): boolean {
    return this.isolatedPipe !== null && record.source === 'mbd' && !!record.mbdSubjectRefno
      && record.mbdSubjectRefno !== this.isolatedPipe && this.pipeSubjects.has(record.mbdSubjectRefno);
  }

  /** 临时核对只限制 MBD 的可见集。保留逐条隐藏及管道隔离选择。 */
  isolateInspection(ids: readonly string[] | null): boolean {
    if (!ids && !this.inspection) return true;
    if (ids) {
      const subject = this.byId.get(ids[0] ?? '')?.mbdSubjectRefno;
      if (!subject || !ids.some(id => !this.isHidden(id)) || ids.some(id => {
        const record = this.byId.get(id);
        return !record?.mbdInspection || record.source !== 'mbd' || record.mbdSubjectRefno !== subject;
      })) return false;
    }
    this.inspection = ids ? new Set(ids) : null;
    this.publish();
    return true;
  }

  isInspecting(): boolean {
    return this.inspection !== null;
  }

  isolatePipe(refno: string | null): void {
    if (refno === this.isolatedPipe || (refno !== null && !this.pipeSubjects.has(refno))) return;
    this.isolatedPipe = refno;
    this.publish();
  }

  visibleRecord(id: string): ExternalDimensionRecord | undefined {
    const record = this.listedById.get(id);
    return record && !this.locationBlock(id) && !this.outsidePipe(record) ? record : undefined;
  }

  /** 预判切换隔离后的可定位范围，定位成功前不发布中间状态。 */
  locationTargets(id: string): readonly ExternalDimensionRecord[] {
    const target = this.listedById.get(id);
    if (!target || this.locationBlock(id)) return [];
    if (!this.outsidePipe(target)) return this.snapshot.visibleRecords;
    return [...this.listedById.values()].filter(record =>
      record.mbdSubjectRefno === target.mbdSubjectRefno && !this.locationBlock(record.id));
  }

  setHidden(dimensionId: string, hidden: boolean): void {
    this.setHiddenMany([dimensionId], hidden);
  }

  /** 主尺寸和小字一起操作时只改主尺寸，保留小字的独立选择。整组只发布一次快照。 */
  setHiddenMany(dimensionIds: readonly string[], hidden: boolean): void {
    const targets = new Set(dimensionIds);
    let changed = false;
    for (const dimensionId of targets) {
      if (!this.byId.has(dimensionId) || this.explicitlyHidden.has(dimensionId) === hidden) continue;
      const parentId = this.parentIds.get(dimensionId);
      if (parentId && targets.has(parentId)) continue;
      if (hidden) this.explicitlyHidden.add(dimensionId);
      else this.explicitlyHidden.delete(dimensionId);
      changed = true;
    }
    if (changed) {
      if (this.inspection && [...this.inspection].every(id => this.isHidden(id))) this.inspection = null;
      this.publish();
    }
  }

  isHidden(dimensionId: string): boolean {
    const parentId = this.parentIds.get(dimensionId);
    return this.explicitlyHidden.has(dimensionId)
      || (parentId !== undefined && this.explicitlyHidden.has(parentId));
  }

  subscribe(listener: ExternalDimensionRegistryListener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => this.listeners.delete(listener);
  }

  clear(): void {
    this.mbdFilter = null;
    this.mbdIncluded = null;
    this.replaceAll([]);
  }

  private publish(): void {
    const snapshot = this.snapshot;
    this.listeners.forEach(listener => listener(snapshot));
  }
}
