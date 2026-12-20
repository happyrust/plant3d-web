import { computed, defineComponent, h, onBeforeUnmount, ref, shallowRef, watch } from 'vue';

import { AlongRouteModels, routeScope } from './alongRouteModels';

import { calculate, categories, detail, dimension, displayRows, priorities, label, supportsBranchStructure, type Kind, type Report, type Row } from '@/clearance/branchStructure';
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
    const merge = ref(true);
    const mode = ref('智能显示');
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
    const kinds = ref(Object.keys(categories) as Kind[]);
    const error = ref('');
    const busy = ref(false);
    const report = shallowRef<Report>();
    const tab = ref(0);
    const tabs = ['正式结果', '待核实项', '计算异常', '已跳过成员'];
    const rows = computed(() => report.value ? displayRows(report.value, kinds.value, false) : []);
    const drawn = computed(() => {
      if (!report.value) return [];
      if (mode.value === '全部显示') return rows.value;
      if (mode.value === '当前管段') return rows.value.filter(r=>r.index===current.value);
      const shown = displayRows(report.value, kinds.value, merge.value);
      const active = rows.value.find(r => r.id === (hovered.value ?? focusId.value));
      return active && !shown.some(r => r.id === active.id) ? [...shown,active] : shown;
    });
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
    const scope = computed(() => report.value ? routeScope(report.value, drawn.value) : undefined);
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
    function clear() {
      stop(); restore(); models?.clear(); hovered.value = null; selected.value = undefined; current.value = 0;
      focusId.value = null; expanded.value = false; folded.value = [];
      ctx.dimensionSystem.value?.viewport.setHover(null);
      report.value = undefined; error.value = '';
    }
    async function run(retry = false) {
      clear();
      if (!supported.value) return;
      if (!source.value) { error.value = '请选择管道或填写编号'; return; }
      if (ctx.modelUnitCompareActive.value) { error.value = '请先退出版本对比'; return; }
      active = new AbortController();
      const job = active;
      busy.value = true;
      try {
        await calculate(source.value, radius.value, angle.value, job.signal, v => { if (job === active) report.value = v; });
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
    watch([source, radius, angle], clear, { flush: 'sync' });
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
      const smart = mode.value !== '全部显示';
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
      return v ? [...v.sources, '|', ...v.roles.entries(), '|', selected.value?.id].join(',') : '';
    });
    function syncModels() {
      if (!scope.value) return models?.clear();
      return models?.update(scope.value, selected.value?.reading.target.replace('/', '_'));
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
    return { modelNote, rows, mode, current, expanded, hidden, skipped, selected, supported, supportText, follow, source, run, radius, angle, busy, stop, clear, categories, kinds,
      merge, error, report, incomplete, inspect, restore, tabs, counts, tab, warnings, groups, hover, locate, label };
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
      block(button('重新计算', () => this.run(), this.busy), button('停止', this.stop, !this.busy), button('清除', this.clear)),
      h('p', { class: 'm-help' }, '按实体外表面量距，楼板要求水平投影重叠。≈ 为估算。'),
      block(...(Object.keys(categories) as Kind[]).map(k => check(categories[k], this.kinds.includes(k), enabled => {
        this.kinds = enabled ? this.kinds.concat(k) : this.kinds.filter(x => x !== k);
      }))),
      block(...['智能显示','全部显示','当前管段'].map(m => button(m, () => { this.mode = m; }, false, this.mode === m))),
      this.mode === '当前管段' && report ? block(
        button('上一段', () => { this.current--; }, this.current <= 0),
        h('strong', '第 ' + (this.current + 1) + ' 段'),
        button('下一段', () => { this.current++; }, this.current >= report.segments.length - 1)) : null,
      this.mode !== '全部显示' && this.hidden.length ? h('div',{class:'folded'},[
        button('另有 ' + this.hidden.length + ' 项 · 含 ' + this.hidden.filter(r=>r.reading.intersects).length + ' 处相交',
          () => { this.expanded = !this.expanded; }, false, this.expanded),
        ...(this.expanded ? this.hidden.map(row=>button('第 ' + (row.index+1) + ' 段 · ' + label(row) + ' · ' + row.reading.target,()=>this.locate(row))) : []),
      ]) : null,
      this.mode === '智能显示' && check('合并连续重复标注', this.merge, v => { this.merge = v; }),
      this.modelNote ? h('p', { class: 'm-warning', 'data-testid': 'route-model-note' }, this.modelNote) : null,
      this.error ? h('p', { class: 'm-error', role: 'alert' }, this.error) : null,
      this.busy && !report ? h('p', { role: 'status' }, '正在查找管段与周边结构…') : null,
      ...(report ? [
        h('p', { role: 'status' }, report.branch + ' · 精算进度 ' + report.done + '/' + report.segments.length + ' 段'),
        h('progress', { value: report.done, max: report.segments.length }),
        h('small', '已排除其他专业 ' + report.segments.reduce((n, s) => n + (s.excluded ?? 0), 0) + ' 项次（按段累计）'),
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
            this.groups[i]?.length ? null : h('p', s.warnings.length || report.truncated ? '未完整核实' : i >= report.done ? '等待精算' : '所选类型范围内无匹配'),
          ])),
        ]),
      ] : []),
    ];
    return h('div', { class: 'm-section along', 'data-testid': 'branch-structure' }, content);
  },
});
