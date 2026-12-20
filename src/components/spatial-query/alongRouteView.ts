import { computed, defineComponent, h, onBeforeUnmount, ref, shallowRef, watch } from 'vue';

import { AlongRouteModels, routeScope } from './alongRouteModels';
import RouteSettings from './RouteSettings.vue';

import { calculate, categories, detail, dimension, displayRows, priorities, label, supportsBranchStructure, type Kind, type Report, type Row } from '@/clearance/branchStructure';
import { emptyLibrary, included, nearestLabels, preset, restoreLibrary, routeIdentity, scopeOf, type Library, type Settings } from '@/clearance/routeSettings';
import { measurementSceneRevision } from '@/clearance/stores/measurementSceneState';
import { useSelectionStore } from '@/composables/useSelectionStore';
import { useSpatialCompute } from '@/composables/useSpatialCompute';
import { resolveSceneWorldTransform, useSpatialQuery } from '@/composables/useSpatialQuery';
import { useViewerContext } from '@/composables/useViewerContext';

export const AlongRoutePanel = defineComponent({
  name: 'AlongRoutePanel',
  setup() {
    const selection = useSelectionStore();
    const ctx = useViewerContext();
    const scene = useSpatialQuery();
    const supported = ref<boolean>();
    const supportText = ref('正在检查服务能力…');
    const follow = ref(true);
    const library = shallowRef<Library>(emptyLibrary());
    const config = computed(() => library.value.current);
    const notice = ref('');
    const queryKey = computed(() => JSON.stringify(scopeOf(config.value)));
    const scheme = (next: Library) => {
      library.value = next;
      notice.value = '';
      if (!routeIdentity.value) { notice.value = '未指定项目，方案仅保留在本次会话'; return; }
      try { window.localStorage.setItem(routeIdentity.value, JSON.stringify(next)); }
      catch { notice.value = '本机保存失败，设置仍在本次会话生效'; }
    };
    const reset = () => scheme({ current: preset(), saved: library.value.saved });
    const mode = computed({
      get: () => config.value.mode,
      set: (next: Settings['mode']) => scheme({ ...library.value, current: { ...config.value, mode: next } }),
    });
    const current = ref(0);
    const focusId = ref<string | null>(null);
    const hovered = ref<string | null>(null);
    const folded = shallowRef<string[]>([]);
    const expanded = ref(false);
    const selected = shallowRef<Row>();
    watch(current, () => {
      if (selected.value && selected.value.index !== current.value) {
        selected.value = undefined;
        focusId.value = null;
      }
    });
    const source = ref('');
    const radius = ref(5000);
    const angle = ref(5);
    const kinds = Object.keys(categories) as Kind[];
    const error = ref('');
    const busy = ref(false);
    const report = shallowRef<Report>();
    const tab = ref(0);
    const tabs = ['正式结果', '待核实项', '计算异常', '已跳过成员'];
    const available = computed(() => report.value ? displayRows(report.value, kinds, false) : []);
    const risks = shallowRef(new Map<string, Row>());
    let riskVersion = '';
    function publish(value: Report) {
      const version = value.branch + '|' + value.version;
      const next = riskVersion === version ? new Map(risks.value) : new Map<string, Row>();
      for (const row of displayRows(value, kinds, false)) {
        if (row.index < value.done && row.reading.intersects) next.set(row.id, row);
      }
      riskVersion = version;
      risks.value = next;
      report.value = value;
    }
    const rows = computed(() => available.value.filter(({ reading: r }) =>
      included(config.value, r) && config.value.rules[r.kind].measure && (!config.value.intersections || r.intersects)));
    const annotations = computed(() => rows.value.filter(row => config.value.rules[row.reading.kind].label));
    const drawn = computed(() => {
      const data = report.value;
      const cfg = config.value;
      if (!data) return [];
      const candidates = annotations.value.filter(r => mode.value !== '当前管段' || r.index === current.value);
      if (cfg.labelRange !== '沿线全部') return nearestLabels(candidates, cfg.labelRange);
      if (mode.value !== '智能显示' || !cfg.merge) return candidates;
      const ids = new Set(candidates.map(r => r.id));
      const shown = displayRows(data, kinds, true).filter(r => ids.has(r.id));
      const active = candidates.find(r => r.id === (hovered.value ?? focusId.value));
      return active && !shown.some(r => r.id === active.id) ? [...shown, active] : shown;
    });
    const nearest = computed(() => config.value.labelRange === '仅标最近距离' ? drawn.value[0] : undefined);
    const riskList = computed(() => Array.from(risks.value.values()));
    watch(rows, list => {
      if (selected.value && !list.some(r=>r.id===selected.value?.id)) {
        selected.value = undefined;
        focusId.value = null;
      }
    });
    const hidden = computed(() => {
      const ids = new Set(folded.value);
      return drawn.value.filter(r => ids.has(r.id));
    });
    const skipped = computed(() => report.value?.skipped ?? report.value?.warnings.filter(v => v.includes('零长度')) ?? []);
    const warnings = computed(() => report.value ? [
      ...(report.value.truncated ? ['空间候选截断，请缩小范围'] : []), ...report.value.warnings.filter(v => !skipped.value.includes(v)),
      ...report.value.segments.flatMap((s, i) => s.warnings.map(w => '第 ' + (i + 1) + ' 段 · ' + w)),
    ] : []);
    const incomplete = computed(() => !!warnings.value.length);
    const counts = computed(() => [rows.value.filter(r => !r.reading.pending).length, rows.value.filter(r => r.reading.pending).length, warnings.value.length, skipped.value.length]);
    const groups = computed(() => {
      const list = report.value?.segments.map((): Row[] => []) ?? [];
      for (const row of rows.value) if (row.reading.pending === (tab.value === 1)) list[row.index]!.push(row);
      return list;
    });
    let lifetime = new AbortController();
    let active: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const modelNote = ref('');
    const scope = computed(() => {
      const data = report.value;
      if (!data) return;
      const cfg = config.value;
      const inView = (i: number) => mode.value !== '当前管段' || i === current.value;
      const targets = rows.value.filter(row => inView(row.index) && cfg.rules[row.reading.kind].model);
      const refs = cfg.intersections ? [] : data.segments.flatMap((seg, i) =>
        inView(i) ? (seg.references ?? []).filter(r => included(cfg, r) && cfg.rules[r.kind].model
          && !cfg.rules[r.kind].measure).map(reading => ({ reading })) : []);
      return routeScope(data, [...targets, ...refs], cfg.transparency);
    });
    let models: AlongRouteModels | undefined;
    let inspected = false;
    let inspectRequested = '';
    let action = 0;
    function restore() {
      ++action;
      if (inspected) scene.restoreScene();
      inspected = false;
      inspectRequested = '';
      models?.reapply();
    }
    function stop() {
      clearTimeout(timer);
      active?.abort();
      active = undefined;
      if (busy.value) error.value = '计算已停止，未完成的管段保留估算。';
      busy.value = false;
    }
    function clear(keepRisks = false) {
      if (!keepRisks) { risks.value = new Map(); riskVersion = ''; }
      stop(); restore(); models?.clear(); hovered.value = null; selected.value = undefined; current.value = 0;
      focusId.value = null; expanded.value = false; folded.value = [];
      ctx.dimensionSystem.value?.viewport.setHover(null);
      report.value = undefined; error.value = '';
    }
    async function run(retry = false, preserve = false) {
      clear(preserve);
      if (!supported.value) return;
      if (!config.value.disciplines.length) { error.value = '请至少选择一个专业范围'; return; }
      if (!source.value) { error.value = '请选择管道或填写编号'; return; }
      if (ctx.modelUnitCompareActive.value) { error.value = '请先退出版本对比'; return; }
      active = new AbortController();
      const job = active;
      busy.value = true;
      try {
        await calculate(source.value, radius.value, angle.value, job.signal, v => { if (job === active) publish(v); }, scopeOf(config.value));
      } catch (e) {
        if (job !== active) return;
        if (!retry && e && typeof e === 'object' && 'status' in e && e.status === 409) {
          await run(true);
          return;
        }
        restore();
        report.value = undefined;
        error.value = e instanceof Error ? e.message : '计算失败，请重新计算';
      } finally {
        if (job === active) busy.value = false;
      }
    }
    watch([source, radius, angle], () => clear(), { flush: 'sync' });
    let binding = false;
    watch(queryKey, () => {
      if (binding || !source.value || !supported.value) return;
      clear(true);
      if (config.value.disciplines.length) timer = setTimeout(() => run(false, true), 300);
    }, { flush: 'sync' });
    watch(routeIdentity, (key, old) => {
      binding = true;
      notice.value = '';
      if (old !== undefined) clear();
      try { library.value = restoreLibrary(key ? window.localStorage.getItem(key) : null); }
      catch { library.value = emptyLibrary(); notice.value = '无法读取方案，已使用默认配置'; }
      binding = false;
      if (old !== undefined && follow.value && source.value && supported.value) timer = setTimeout(() => run(), 350);
    }, { immediate: true, flush: 'sync' });
    watch([measurementSceneRevision, ctx.modelUnitCompareActive], () => {
      clear();
      if (follow.value && source.value && supported.value && !ctx.modelUnitCompareActive.value) {
        timer = setTimeout(() => run(), 350);
      }
    }, { flush: 'sync' });
    watch([follow, selection.selectedRefno, supported], ([enabled, id, ok]) => {
      clearTimeout(timer);
      if (!enabled || !ok) return;
      if (!id) { clear(); return; }
      if (report.value?.segments.some(s => s.readings.some(r => r.target === id.replace('/', '_')))) return;
      const normalized = id.match(/^o:(\d+[_/]\d+):/)?.[1] ?? id;
      source.value = normalized;
      timer = setTimeout(() => run(), 350);
    });
    watch([ctx.dimensionSystem, drawn, mode, hovered, focusId], ([system, list], prev, cleanup) => {
      if (prev?.[0] && prev[0] !== system) {
        prev[0].viewport.setRouteLabels?.(undefined);
        prev[0].replaceExternalSource('branch-structure', []);
      }
      if (!system) return;
      const vp = system.viewport;
      const smart = mode.value !== '全部显示' && config.value.labelRange !== '仅标最近距离';
      if (!smart || !list.length) folded.value = [];
      vp.setRouteLabels?.(smart && list.length ? priorities(list, hovered.value ?? focusId.value) : undefined);
      const off = vp.subscribeLayouts?.(() => {
        const ids = vp.foldedRouteLabels?.() ?? [];
        if (folded.value.join('|') !== ids.join('|')) folded.value = ids;
      });
      if (off) cleanup(off);
      system.replaceExternalSource('branch-structure', list.map(dimension));
    }, { immediate: true });
    function hover(row?: Row) {
      hovered.value = row?.id ?? null;
      ctx.dimensionSystem.value?.viewport.setHover(row?.id ?? null);
    }
    watch(() => ctx.viewerRef?.value, viewer => {
      modelNote.value = '';
      models?.clear();
      models = viewer ? new AlongRouteModels(
        viewer.scene,
        ids => useSpatialCompute().runWithPreservedResults(() => scene.ensureRefnosLoaded(ids)),
        text => { if (ctx.viewerRef.value === viewer) modelNote.value = text; },
      ) : undefined;
    }, { immediate: true, flush: 'sync' });
    const sceneKey = computed(() => {
      const v = scope.value;
      return v ? [...v.sources, '|', ...v.roles.entries(), '|', config.value.transparency, config.value.highlight, selected.value?.id].join(',') : '';
    });
    function syncModels() {
      if (!scope.value) return models?.clear();
      return models?.update(scope.value, config.value.highlight ? selected.value?.reading.target.replace('/', '_') : undefined);
    }
    watch([() => ctx.viewerRef?.value, sceneKey], () => {
      if (inspectRequested && scope.value) void inspect(inspectRequested);
      else void syncModels();
    });
    async function inspect(mode: string) {
      if (!report.value) return;
      restore();
      const seq = action;
      inspectRequested = mode;
      const keep = [...scope.value!.sources, ...scope.value!.roles.keys()];
      try {
        await syncModels();
        if (action !== seq) return;
        const viewer = ctx.viewerRef.value;
        if (viewer) {
          const missing = keep.filter(k => {
            const b = viewer.scene.getSubtreeAABB([k]);
            return !b || b.length !== 6 || !Array.from(b).every(Number.isFinite);
          });
          if (missing.length) error.value = '有 ' + missing.length + ' 个构件缺少可定位几何，请核查显示范围。';
        }
        if (mode === 'only') scene.showOnlySceneObjects(keep);
        else scene.isolateRefnos(keep);
        inspected = true;
        models?.reapply();
      } catch { if (seq === action) error.value = '部分构件加载失败'; }
    }
    async function locate(row: Row) {
      if (!report.value) return;
      expanded.value = false;
      selected.value = row;
      current.value = row.index;
      focusId.value = row.id;
      const r = row.reading;
      const branch = report.value.branch;
      try {
        await syncModels();
        const viewer = ctx.viewerRef.value;
        if (!viewer || selected.value?.id !== row.id || !report.value) return;
        models?.reapply();
        const loaded = [viewer.scene.getAABB([r.target.replace('/', '_')]), viewer.scene.getSubtreeAABB([branch])];
        if (loaded.some(b => !b || b.length !== 6 || !Array.from(b).every(Number.isFinite))) {
          error.value = '源管道或目标尚未完整显示，请核对模型网格。';
        }

        const lo = r.from.map((v, i) => Math.min(v, r.to[i]!) - 500);
        const hi = r.from.map((v, i) => Math.max(v, r.to[i]!) + 500);
        const aabb = resolveSceneWorldTransform(viewer).aabbToScene([lo[0]!, lo[1]!, lo[2]!, hi[0]!, hi[1]!, hi[2]!]);
        viewer.cameraFlight.flyTo({ aabb, fit: true, duration: 0.8 });
      } catch { if (selected.value?.id === row.id) error.value = '无法显示所选管段'; }
    }
    async function checkService() {
      clear();
      lifetime.abort();
      lifetime = new AbortController();
      const signal = lifetime.signal;
      supported.value = undefined;
      supportText.value = '正在检查服务能力…';
      try {
        const ready = await supportsBranchStructure(signal);
        if (signal.aborted) return;
        supported.value = ready;
        supportText.value = '当前模型服务不支持沿线自动测量，请升级后端。';
      } catch { if (signal.aborted) return; supportText.value = '无法检查模型服务，请重新打开沿线测量。'; }
    }
    void checkService();
    window.addEventListener('modelProjectChanged', checkService);
    onBeforeUnmount(() => {
      window.removeEventListener('modelProjectChanged', checkService);
      lifetime.abort(); clear();
      ctx.dimensionSystem.value?.viewport.setRouteLabels?.(undefined);
      ctx.dimensionSystem.value?.replaceExternalSource('branch-structure', []);
    });
    return { nearest, modelNote, riskList, config, library, notice, scheme, reset, rows, mode, current, expanded, hidden, skipped, selected, supported, supportText, follow, source, run, radius, angle, busy, stop, clear, categories, kinds,
      error, report, incomplete, inspect, restore, tabs, counts, tab, warnings, groups, hover, locate, label };
  },
  render() {
    const button = (name: string, click: () => void, disabled = false, pressed?: boolean) =>
      h('button', { type: 'button', disabled, 'aria-pressed': pressed, onClick: click }, name);
    const check = (name: string, on: boolean, change: (v: boolean) => void) =>
      h('label', { class: 'm-check' }, [h('input', {
        type: 'checkbox', checked: on, onChange: (e: Event) => change((e.target as HTMLInputElement).checked),
      }), name]);
    const field = (name: string, prop: 'source' | 'radius' | 'angle', min?: number, max?: number) =>
      h('label', { class: 'm-field' }, [name, h('input', {
        value: this[prop], type: prop === 'source' ? 'text' : 'number', min, max, step: 'any',
        onInput: (e: Event) => {
          const input = e.target as HTMLInputElement;
          if (prop === 'source') this.source = input.value.trim();
          else this[prop] = input.valueAsNumber;
        },
        onKeyup: (e: KeyboardEvent) => { if (e.key === 'Enter') void this.run(); },
      })]);
    const block = (...children: import('vue').VNode[]) => h('div', { class: 'm-actions' }, children);
    const report = this.report;
    const content = this.supported !== true ? [h('p', { class: 'm-help' }, this.supportText)] : [
      check('跟随选中的管道或管件', this.follow, v => { this.follow = v; }),
      field('管道或管件编号', 'source'), field('搜索半径（mm）', 'radius', 1, 100000), field('梁柱容差（°）', 'angle', 0, 45),
      block(button('重新计算', () => this.run(false, true), this.busy || !this.config.disciplines.length), button('停止', this.stop, !this.busy), button('清除', () => this.clear())),
      h('p', { class: 'm-help' }, '按实体外表面量距，楼板要求水平投影重叠。≈ 为估算。'),
      h(RouteSettings, { library: this.library, notice: this.notice, onUpdate: this.scheme, onReset: this.reset }),
      !this.config.disciplines.length ? h('p', { class: 'm-warning' }, '请至少选择一个专业范围') : null,
      !scopeOf(this.config).measure_kinds.length ? h('p', { class: 'm-help' }, '未选择测量类别，仅展示已勾选的参照模型。') : null,
      this.nearest ? h('button', {
        type: 'button', class: 'hit nearest-reading', 'data-testid': 'nearest-result',
        onClick: () => this.locate(this.nearest!),
      }, [h('strong', (this.busy || (report && report.done < report.segments.length) ? '当前最小' : '最近') + ' · 第 ' + (this.nearest.index + 1) + ' 段'), h('span', this.label(this.nearest))]) : null,
      this.config.warn && this.riskList.length ? h('details', { class: 'pending', 'data-testid': 'route-risks' }, [
        h('summary', '本分支已发现 ' + this.riskList.length + ' 条相交记录（含已筛除项）'),
        ...this.riskList.map(row => h('p', { key: row.id }, '第 ' + (row.index + 1) + ' 段 · ' + label(row) + ' · ' + row.reading.target)),
      ]) : null,
      block(...(['智能显示','全部显示','当前管段'] as const).map(m => button(m, () => { this.mode = m; }, false, this.mode === m))),
      this.mode === '当前管段' && report ? block(
        button('上一段', () => { this.current--; }, this.current <= 0),
        h('strong', '第 ' + (this.current + 1) + ' 段'),
        button('下一段', () => { this.current++; }, this.current >= report.segments.length - 1)) : null,
      this.mode !== '全部显示' && this.hidden.length ? h('div',{class:'folded'},[
        button('另有 ' + this.hidden.length + ' 项 · 含 ' + this.hidden.filter(r=>r.reading.intersects).length + ' 处相交',
          () => { this.expanded = !this.expanded; }, false, this.expanded),
        ...(this.expanded ? this.hidden.map(row=>button('第 ' + (row.index+1) + ' 段 · ' + label(row) + ' · ' + row.reading.target,()=>this.locate(row))) : []),
      ]) : null,
      this.modelNote ? h('p', { class: 'm-warning', 'data-testid': 'route-model-note' }, this.modelNote) : null,
      this.error ? h('p', { class: 'm-error', role: 'alert' }, this.error) : null,
      this.busy && !report ? h('p', { role: 'status' }, '正在查找管段与周边结构…') : null,
      ...(report ? [
        h('p', { role: 'status' }, report.branch + ' · 精算进度 ' + report.done + '/' + report.segments.length + ' 段'),
        h('progress', { value: report.done, max: report.segments.length }),
        h('small', '已排除范围外专业 ' + report.segments.reduce((n, s) => n + (s.excluded ?? 0), 0) + ' 项次（按段累计）'),
        this.incomplete ? h('p', { class: 'm-warning' }, '覆盖不完整，已算距离仅供核查，请查看计算异常。') : null,
        block(button('仅显示', () => this.inspect('only')), button('淡化其他', () => this.inspect('fade')), button('恢复', this.restore)),
        block(...this.tabs.map((name, i) => button(name + ' ' + this.counts[i], () => { this.tab = i; }, false, this.tab === i))),
        this.selected && this.rows.some(row => row.id === this.selected?.id)
          ? h('p', { class: 'm-help' }, detail(this.rows.find(row=>row.id===this.selected?.id)!.reading)) : null,
        ...(this.tab === 3 ? (this.skipped.length ? this.skipped : ['无跳过成员']).map(msg=>h('p',msg)) : this.tab === 2 ? (this.warnings.length ? this.warnings : ['没有计算异常']).map(msg => h('p', msg)) : [
          this.tab === 1 ? h('p', { class: 'pending' }, '专业或类别未确认，单独显示最近项与相交风险。') : null,
          ...report.segments.map((s, i) => h('div', { class: 'segment', key: s.key }, [
            h('strong', '第 ' + (i + 1) + ' 段 · ' + s.noun + ' '), h('small', s.key),
            ...(this.groups[i] ?? []).map(row => h('button', {
              type: 'button', key: row.id, title:detail(row.reading), 'aria-pressed': this.selected?.id === row.id, class: ['hit', { pending: row.reading.pending, danger: row.reading.intersects }],
              onMouseenter: () => this.hover(row), onMouseleave: () => this.hover(), onClick: () => this.locate(row),
            }, [h('span', this.label(row)), h('small', row.reading.target)])),
            this.groups[i]?.length ? null : h('p', this.config.intersections ? (i >= report.done ? '等待精算' : '当前筛选无相交记录') : s.warnings.length || report.truncated ? '未完整核实' : i >= report.done ? '等待精算' : '所选类型范围内无匹配'),
          ])),
        ]),
      ] : []),
    ];
    return h('div', { class: 'm-section along', 'data-testid': 'branch-structure' }, content);
  },
});
