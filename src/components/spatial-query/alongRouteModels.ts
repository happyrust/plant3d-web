import type { Reference, Report } from '@/clearance/branchStructure';
import type { DtxCompatViewer } from '@/viewer/dtx/DtxCompatViewer';

type Scene = Pick<DtxCompatViewer['scene'], 'objects' | 'getSubtreeRefnos' | 'getAABB' | 'setObjectsVisible' | 'setClearanceTargets' | 'setObjectsSelected'>;
type Original = { visible: boolean };
type Load = (ids: string[]) => Promise<{ fail: { refno: string }[] } | void>;

export function routeScope(report: Report, rows: { reading: Reference }[], transparency = 80) {
  const branch = report.branch.replace('/', '_');
  const sources = new Set([branch]);
  for (const segment of report.segments) {
    if (/^\d+[_/]\d+$/.test(segment.key)) sources.add(segment.key.replace('/', '_'));
  }
  const roles = new Map<string, 'wall' | 'slab' | 'frame'>();
  for (const { reading } of rows) {
    const id = reading.target.replace('/', '_');
    if (!sources.has(id)) roles.set(id, reading.kind === 'wall' ? 'wall'
      : reading.kind === 'above' || reading.kind === 'below' ? 'slab' : 'frame');
  }
  return { sources, roles, ...(transparency === 80 ? {} : { transparency }) };
}

/** 只恢复本轮临时改变的显示状态。 */
export class AlongRouteModels {
  private originals = new Map<string, Original>();
  private sources = new Set<string>();
  private targets = new Set<string>();
  private selected = '';
  private highlighted = '';
  private loading?: Promise<void>;
  private revision = 0;
  private attempted = new Set<string>();
  private failed = new Set<string>();

  constructor(private scene: Scene, private load: Load, private note: (text: string) => void) {}

  private remember(id: string, loaded: boolean) {
    if (this.originals.has(id)) return;
    const state = this.scene.objects[id];
    this.originals.set(id, {
      visible: loaded && state?.visible !== false,
    });
  }

  private apply() {
    const show: string[] = [], hide: string[] = [];
    const loaded = new Set(this.scene.getSubtreeRefnos([...this.originals.keys()]));
    for (const [id, old] of this.originals) {
      const target = this.targets.has(id);
      const active = target || this.sources.has(id);
      if (loaded.has(id)) {
        const obj = this.scene.objects[id];
        const visible = active || old.visible;
        if ((obj?.visible !== false) !== visible) (visible ? show : hide).push(id);
      }
      if (!active && !this.loading) this.originals.delete(id);
    }
    if (hide.length) this.scene.setObjectsVisible(hide, false);
    if (show.length) this.scene.setObjectsVisible(show, true);
    // 只撤下由本面板添加的高亮，避免切换分支时还原旧选择。
    if (this.highlighted && this.highlighted !== this.selected) {
      if (this.scene.objects[this.highlighted]?.selected) this.scene.setObjectsSelected([this.highlighted], false);
      this.highlighted = '';
    }
    if (this.selected && loaded.has(this.selected) && !this.scene.objects[this.selected]?.selected) {
      this.scene.setObjectsSelected([this.selected], true);
      this.highlighted = this.selected;
    }
    return loaded;
  }

  /** 串行补装，预览、精算及连续切段只追踪最后一次请求。 */
  update(scope: ReturnType<typeof routeScope>, selected = '') {
    this.sources = new Set(scope.sources);
    this.targets = new Set(scope.roles.keys());
    this.scene.setClearanceTargets(scope.roles, scope.transparency);
    this.selected = this.targets.has(selected) ? selected : '';
    this.revision++;
    const needed = [...this.sources, ...this.targets];
    const loaded = new Set(this.scene.getSubtreeRefnos(needed));
    for (const id of needed) this.remember(id, loaded.has(id));
    this.apply();
    if (!this.loading) {
      this.loading = Promise.resolve().then(() => this.drain());
    }
    return this.loading;
  }

  private async drain() {
    for (;;) {
      const revision = this.revision;
      const needed = [...this.sources, ...this.targets];
      const loaded = this.apply();
      const missing = needed.filter(id => !loaded.has(id) && !this.attempted.has(id));
      if (missing.length) {
        this.note('正在显示管道和命中的结构…');
        for (const id of missing) this.attempted.add(id);
        try {
          const result = await this.load(missing);
          for (const row of result?.fail ?? []) this.failed.add(row.refno.replace('/', '_'));
        } catch {
          // 仍核对已到达的网格，保留可以显示的目标。
        }
      }
      const present = this.apply();
      if (this.revision !== revision) continue;
      const unavailable = [...this.targets].filter(id => this.failed.has(id) || !present.has(id) || !this.scene.getAABB([id]));
      const missingSource = this.sources.size && ![...this.sources].some(id => present.has(id));
      this.note(missingSource ? '管道模型尚未显示，请核对模型或重新计算。'
        : unavailable.length ? unavailable.length + ' 个结构缺少可显示的几何，请核对模型或重新计算。' : '');
      this.loading = undefined;
      this.apply();
      return;
    }
  }

  reapply() {
    this.apply();
  }

  clear() {
    this.sources = new Set();
    this.targets = new Set();
    this.selected = '';
    this.scene.setClearanceTargets(new Map());
    this.attempted.clear();
    this.failed.clear();
    this.revision++;
    this.note('');
    this.apply();
  }
}
