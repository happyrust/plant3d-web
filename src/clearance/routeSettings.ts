import { shallowRef } from 'vue';

import { categories, type Kind, type Reading, type Row } from './branchStructure';

export const types = Object.keys(categories) as Kind[];
export const groups = { civil: '土建', structure: '结构', pending: '待核实' };
export const professionals = Object.keys(groups) as Discipline[];
export type Discipline = keyof typeof groups;
export type Column = 'measure' | 'model' | 'label';
export type Rule = Record<Column, boolean>;
export type QueryScope = { measure_kinds: Kind[]; disciplines: Discipline[] };
export const labelRanges = ['仅标最近距离', '各类最近', '沿线全部'] as const;
export type LabelRange = typeof labelRanges[number];
export type Settings = {
  labelRange: LabelRange;
  rules: Record<Kind, Rule>;
  disciplines: Discipline[];
  transparency: number;
  highlight: boolean;
  merge: boolean;
  warn: boolean;
  intersections: boolean;
  mode: '智能显示' | '全部显示' | '当前管段';
};
export const presets = ['综合土建净距', '墙柱净距', '楼板净距', '梁下净空', '相交风险'] as const;
export const routeIdentity = shallowRef('');
export const storageKey = (project: string | null, user: string) =>
  project ? 'plant3d-route-settings-v1:' + JSON.stringify([project, user]) : '';

export function preset(index = 0): Settings {
  const options: Kind[][] = [types, ['wall', 'column'], ['above', 'below'], ['beam', 'above'], types];
  const kinds = options[index] ?? types;
  const rules = {} as Settings['rules'];
  for (const kind of types) {
    const enabled = kinds.includes(kind);
    rules[kind] = { measure: enabled, model: enabled, label: enabled };
  }
  return {
    labelRange: index === 4 ? '沿线全部' : '仅标最近距离', rules, disciplines: [...professionals], transparency: 80, highlight: true,
    warn: true, merge: true, intersections: index === 4, mode: '智能显示',
  };
}
export function changeRule(rule: Rule, column: Column, checked: boolean): Rule {
  const next = { ...rule, [column]: checked };
  if (column === 'label' && checked) next.measure = next.model = true;
  if (!next.measure || !next.model) next.label = false;
  return next;
}
export function scopeOf(settings: Settings): QueryScope {
  return {
    measure_kinds: types.filter(kind => settings.rules[kind].measure),
    disciplines: professionals.filter(group => settings.disciplines.includes(group)),
  };
}
export function discipline(r: Pick<Reading, 'pending' | 'spec'>): Discipline {
  return r.pending ? 'pending' : r.spec === 5 ? 'civil' : 'structure';
}
export function included(s: Settings, r: Pick<Reading, 'pending' | 'spec' | 'kind'>): boolean {
  return s.disciplines.includes(discipline(r));
}
export type Library = { current: Settings; saved: { name: string; settings: Settings }[] };
export const emptyLibrary = (): Library => ({ current: preset(), saved: [] });
export const copy = (settings: Settings): Settings => JSON.parse(JSON.stringify(settings)) as Settings;

function checkedSettings(raw: unknown): Settings {
  const s = raw as Settings;
  if (!s || !s.rules || !Array.isArray(s.disciplines) || !s.disciplines.every(g => professionals.includes(g))
    || !Number.isInteger(s.transparency) || s.transparency < 30 || s.transparency > 95
    || !['智能显示', '全部显示', '当前管段'].includes(s.mode)
    || ![s.highlight, s.merge, s.warn, s.intersections].every(v => typeof v === 'boolean')) throw Error('配置无效');
  const clean = preset();
  if (s.labelRange !== undefined && !labelRanges.includes(s.labelRange)) throw Error('标注范围无效');
  clean.labelRange = s.labelRange ?? labelRanges[0];
  for (const k of types) {
    const r = s.rules[k];
    if (!r || ![r.measure, r.model, r.label].every(v => typeof v === 'boolean')
      || (r.label && (!r.model || !r.measure))) throw Error('类别配置无效');
    clean.rules[k] = { measure: r.measure, model: r.model, label: r.label };
  }
  return { ...clean, disciplines: scopeOf(s).disciplines, transparency: s.transparency, highlight: s.highlight,
    merge: s.merge, warn: s.warn, intersections: s.intersections, mode: s.mode };
}
export function restoreLibrary(raw: string | null): Library {
  if (!raw) return emptyLibrary();
  const data = JSON.parse(raw) as Library;
  if (!Array.isArray(data?.saved)) throw Error('配置无效');
  return {
    current: checkedSettings(data.current),
    saved: data.saved.map(item => {
      if (!item || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 32) throw Error('方案名无效');
      return { name: item.name, settings: checkedSettings(item.settings) };
    }),
  };
}

/** 保留模型及明细，只收窄尺寸。正式读数优先，同距按段序和目标编号稳定选择。 */
export function nearestLabels(rows: Row[], range: LabelRange): Row[] {
  if (range === '沿线全部') return rows;
  const winners = new Map<string, Row>();
  for (const row of rows) {
    const r = row.reading;
    const key = range === '各类最近' ? r.kind : 'min';
    const old = winners.get(key);
    if (!old || compareReading(row, old) < 0) winners.set(key, row);
  }
  return Array.from(winners.values()).sort((a, b) => a.index - b.index);
}

function compareReading(a: Row, b: Row) {
  const tier = (row: Row) => (row.reading.pending ? 2 : 0) + (row.exact ? 0 : 1);
  return tier(a) - tier(b) || a.reading.distance_mm - b.reading.distance_mm
    || a.index - b.index || a.reading.target.localeCompare(b.reading.target);
}
