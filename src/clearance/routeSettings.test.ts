import { expect, it } from 'vitest';

import { changeRule, nearestLabels, copy, discipline, emptyLibrary, preset, restoreLibrary, scopeOf, storageKey } from './routeSettings';

it('模型、标注独立切换，不改变精算范围，标注始终有对应几何', () => {
  const s = preset(1);
  s.rules.above = changeRule(s.rules.above, 'model', true);
  expect(scopeOf(s).measure_kinds).toEqual(['wall', 'column']);
  expect(s.rules.above).toEqual({ model: true, measure: false, label: false });
  s.rules.above = changeRule(s.rules.above, 'label', true);
  expect(s.rules.above).toEqual({ model: true, measure: true, label: true });
  s.rules.above = changeRule(s.rules.above, 'model', false);
  expect(s.rules.above).toEqual({ model: false, measure: true, label: false });
  expect(changeRule(s.rules.wall, 'measure', false)).toEqual({ model: true, measure: false, label: false });
});

it('专业待核实包含已知专业但类别未确认的对象，空范围保持为空', () => {
  expect(discipline({ spec: 5, pending: true })).toBe('pending');
  expect(discipline({ spec: 0, pending: true })).toBe('pending');
  expect(discipline({ spec: 6, pending: false })).toBe('structure');
  const cfg = preset(2);
  cfg.disciplines = [];
  expect(scopeOf(cfg)).toEqual({ disciplines: [], measure_kinds: ['above', 'below'] });
  expect(scopeOf(preset(3)).measure_kinds).toEqual(['beam', 'above']);
  expect(preset(4).intersections).toBe(true);
});

it('按用户与项目隔离方案，恢复默认不影响副本，拒绝损坏的本机配置', () => {
  expect(storageKey('A', 'u')).not.toBe(storageKey('B', 'u'));
  expect(storageKey('A', 'u')).not.toBe(storageKey('A', 'v'));
  const lib = emptyLibrary();
  lib.current.transparency = 60;
  lib.saved.push({ name: '专项', settings: copy(lib.current) });
  lib.current = preset();
  expect(restoreLibrary(JSON.stringify(lib))).toEqual(lib);
  expect(lib.saved[0]!.settings.transparency).toBe(60);
  lib.current.rules.wall.model = false;
  expect(() => restoreLibrary(JSON.stringify(lib))).toThrow();
  expect(() => restoreLibrary('bad')).toThrow();
});

it('默认只标正式最近距离，类别、沿线和并列切换结果稳定', () => {
  type Row = import('./branchStructure').Row;
  const row = (kind: string, index: number, distance_mm: number, pending = false) =>
    ({ index, reading: { kind, target: '1_' + index, distance_mm, pending }, exact: true }) as Row;
  const a = row('wall', 3, 128.44);
  const b = row('wall', 2, 128.44);
  const c = row('above', 4, 450);
  const d = row('wall', 1, 0, true);
  const values = [a, c, d, b];
  expect(preset().labelRange).toBe('仅标最近距离');
  expect(nearestLabels(values, preset().labelRange)).toEqual([b]);
  expect(nearestLabels(values, '各类最近')).toEqual([b, c]);
  expect(nearestLabels(values, '沿线全部')).toEqual(values);
  expect(nearestLabels([d], '仅标最近距离')).toEqual([d]);
  expect(nearestLabels([], '仅标最近距离')).toEqual([]);
  expect(nearestLabels([c, { ...b, exact: false }], '仅标最近距离')).toEqual([c]);
});

it('旧版保存的方案没有标注范围时，按最近距离恢复，不丢测量类别', () => {
  const old = JSON.parse(JSON.stringify({ current: preset(1), saved: [{ name: '自选', settings: preset(2) }] }));
  delete old.current.labelRange;
  delete old.saved[0].settings.labelRange;
  const restored = restoreLibrary(JSON.stringify(old));
  expect(restored.current.labelRange).toBe('仅标最近距离');
  expect(restored.saved[0]?.settings.labelRange).toBe('仅标最近距离');
  expect(scopeOf(restored.current).measure_kinds).toEqual(['wall', 'column']);
});
