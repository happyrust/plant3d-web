import { describe, expect, it, vi } from 'vitest';

import { ExternalDimensionRegistry } from './externalDimensionRegistry';

import type { ExternalDimensionRecord } from '../adapters/normalizeExternalDimensions';

function external(
  id: string,
  source: 'bran-clearance' | 'mbd',
): ExternalDimensionRecord {
  return {
    id,
    source,
    sourceLabel: id,
    role: 'external',
    layout: {
      id,
      kind: 'linear',
      role: 'external',
      labelPinned: false,
      a: [0, 0, 0],
      b: [1, 0, 0],
      placement: { offsetM: 0.2, labelT: 0.5, side: 1 },
    },
  };
}

describe('ExternalDimensionRegistry', () => {
  it('isolates all geometry of one pipe without changing hidden choices or other sources', () => {
    const registry = new ExternalDimensionRegistry();
    const pipe = (id: string, owner: string): ExternalDimensionRecord => ({
      ...external(id, 'mbd'), mbdSubjectRefno: owner, layout: {
        id, labelPinned: true, role: 'external', formattedLabel: '42', pipe3d: 'dimension',
        lines: [], labelAnchor: [0, 0, 0], arrowLines: [],
      },
    });
    const a = pipe('one', 'a');
    const b = pipe('two', 'b');
    const note = { ...external('note', 'mbd'), mbdSubjectRefno: 'b', category: 'annotation' as const };
    const other = { ...external('equipment', 'mbd'), mbdSubjectRefno: 'c' };
    const user = { ...external('distance', 'bran-clearance'), mbdSubjectRefno: 'b' };
    const records = [a, b, note, other, user];
    registry.replaceAll(records);
    registry.setHidden('two', true);
    const listener = vi.fn();
    registry.subscribe(listener);
    listener.mockClear();
    registry.isolatePipe('c');
    registry.isolatePipe('a');
    registry.isolatePipe('a');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(registry.snapshot.visibleRecords).toEqual([a, other, user]);
    expect(registry.snapshot.pipeSubjects).toEqual(new Set(['a', 'b']));
    expect(registry.visibleRecord('note')).toBeUndefined();
    expect(registry.isHidden('note')).toBe(false);
    registry.replaceAll(records);
    expect(registry.snapshot.isolatedPipe).toBe('a');
    registry.isolatePipe('b');
    expect(registry.snapshot.visibleRecords).toEqual([note, other, user]);
    registry.isolatePipe(null);
    expect(registry.snapshot.visibleRecords).toEqual([a, note, other, user]);
    registry.isolatePipe('a');
    registry.replaceAll([b, note]);
    expect(registry.snapshot.isolatedPipe).toBeNull();
    registry.isolatePipe('b');
    registry.replaceAll([{ ...external('two', 'mbd'), mbdSubjectRefno: 'b' }]);
    expect(registry.snapshot.isolatedPipe).toBeNull();
    expect(registry.isHidden('two')).toBe(true);
  });

  it('keeps replacement atomic and clears hidden choices when the owner changes or leaves', () => {
    const registry = new ExternalDimensionRegistry();
    const a = external('shared', 'mbd');
    const b = external('shared', 'bran-clearance');
    registry.replaceAll([a]);
    registry.setHidden(a.id, true);
    const listener = vi.fn();
    registry.subscribe(listener);
    listener.mockClear();
    expect(() => registry.replaceAll([a, b])).toThrow('Duplicate');
    expect(() => registry.replaceSource('bran-clearance', [b])).toThrow('Duplicate');
    expect(registry.isHidden(a.id)).toBe(true);
    expect(registry.snapshot.records).toEqual([a]);
    registry.setHidden('missing', true);
    registry.setHidden(a.id, true);
    expect(listener).not.toHaveBeenCalled();
    registry.replaceAll([b, external('missing', 'mbd')]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(registry.visibleRecord(b.id)).toBe(b);
    expect(registry.snapshot.hiddenIds.size).toBe(0);
    registry.setHidden(b.id, true);
    registry.replaceSource('bran-clearance', []);
    registry.replaceSource('bran-clearance', [b]);
    expect(registry.isHidden(b.id)).toBe(false);
  });

  it('replaces one source without overwriting other external dimensions', () => {
    const registry = new ExternalDimensionRegistry();
    registry.replaceSource('bran-clearance', [external('bran-1', 'bran-clearance')]);
    registry.replaceSource('mbd', [external('mbd-1', 'mbd')]);
    registry.replaceSource('bran-clearance', [external('bran-2', 'bran-clearance')]);

    expect(registry.snapshot.records.map(record => record.id))
      .toEqual(['bran-2', 'mbd-1']);
  });

  it('publishes hidden state while preserving rows for unhide actions', () => {
    const registry = new ExternalDimensionRegistry();
    const listener = vi.fn();
    registry.subscribe(listener);
    registry.replaceSource('mbd', [external('mbd-1', 'mbd')]);
    registry.setHidden('mbd-1', true);

    expect(registry.snapshot.records.map(record => record.id)).toEqual(['mbd-1']);
    expect(registry.snapshot.visibleRecords).toEqual([]);
    expect(registry.isHidden('mbd-1')).toBe(true);
    expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({
      visibleRecords: [],
    }));
  });

  it('hides and shows a group of records with one published snapshot', () => {
    const registry = new ExternalDimensionRegistry();
    registry.replaceSource('mbd', ['mbd-1', 'mbd-2', 'mbd-3'].map(id => external(id, 'mbd')));
    const listener = vi.fn();
    registry.subscribe(listener);
    listener.mockClear();

    registry.setHiddenMany(['mbd-1', 'mbd-3'], true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(registry.snapshot.visibleRecords.map(record => record.id)).toEqual(['mbd-2']);
    expect([...registry.snapshot.hiddenIds]).toEqual(['mbd-1', 'mbd-3']);

    // Same hidden set as the per-row toggle: one row can come back on its own.
    registry.setHidden('mbd-3', false);
    registry.setHiddenMany(['mbd-1', 'mbd-2', 'mbd-3'], false);
    expect(registry.snapshot.visibleRecords.map(record => record.id)).toEqual(['mbd-1', 'mbd-2', 'mbd-3']);
    expect(listener).toHaveBeenCalledTimes(3);
  });
});

describe('三维标注分类开关', () => {
  it('对已有记录、重载记录和后到的摘要同时生效，保留逐条隐藏和普通净距', () => {
    const registry = new ExternalDimensionRegistry();
    const row = { ...external('row', 'bran-clearance'), source: 'clearance' as const, pipeRow: true };
    const normal = { ...external('normal', 'bran-clearance'), source: 'clearance' as const };
    const mbd = external('length', 'mbd');
    const angle = external('angle', 'mbd');
    registry.replaceAll([mbd, angle, row, normal]);
    registry.setHidden('angle', true);
    const ids = () => registry.snapshot.visibleRecords.map(r => r.id).sort();
    expect(ids()).toEqual(['length', 'normal', 'row']);
    const listener = vi.fn();
    registry.subscribe(listener);
    registry.setLayerVisible('mbd', false);
    registry.setLayerVisible('mbd', false);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(ids()).toEqual(['normal', 'row']);
    expect(registry.visibleRecord('length')).toBeUndefined();
    registry.setLayerVisible('pipe-row', false);
    const summary = { ...row, id: 'summary', category: 'annotation' as const };
    registry.replaceSource('clearance', [row, normal, summary]);
    registry.replaceSource('mbd', [mbd, angle, external('slope', 'mbd')]);
    expect(ids()).toEqual(['normal']);
    expect(registry.visibleRecord('summary')).toBeUndefined();
    expect(registry.snapshot.hiddenIds).toEqual(new Set(['angle']));
    registry.setLayerVisible('mbd', true);
    expect(ids()).toEqual(['length', 'normal', 'slope']);
    registry.setLayerVisible('pipe-row', true);
    expect(ids()).toEqual(['length', 'normal', 'row', 'slope', 'summary']);
    expect(registry.visibleRecord('row')).toBe(row);
    expect(registry.visibleRecord('angle')).toBeUndefined();
  });
});

it('定位资格与渲染共同尊重模型、图层、类别和手动隐藏，跨支管只预检不改当前隔离', () => {
  const registry = new ExternalDimensionRegistry();
  const pipe = (id: string, owner: string): ExternalDimensionRecord => ({
    ...external(id, 'mbd'), mbdSubjectRefno: owner, mbdKind: 'linear_dim', mbdPipe: true,
    layout: { id, labelPinned: true, role: 'external', formattedLabel: '42', pipe3d: 'dimension',
      lines: [], labelAnchor: [0, 0, 0], arrowLines: [] },
  });
  const a = pipe('a', '1_1'), b = pipe('b', '1_2');
  registry.replaceSource('mbd', [a, b]);
  registry.isolatePipe('1_1');
  expect(registry.locationTargets('b')).toEqual([b]);
  expect(registry.snapshot.isolatedPipe).toBe('1_1');
  expect(registry.visibleRecord('b')).toBeUndefined();
  registry.setHidden('b', true);
  registry.setMbdKinds(new Set(['label']));
  registry.setLayerVisible('mbd', false);
  registry.syncModelVisibility(refno => refno !== '1_2');
  expect(registry.locationBlock('b')).toBe('模型已隐藏');
  registry.syncModelVisibility(() => true);
  expect(registry.locationBlock('b')).toBe('请先开启 MBD 标注');
  registry.setLayerVisible('mbd', true);
  expect(registry.locationBlock('b')).toBe('类别已关闭');
  registry.setMbdKinds(null);
  expect(registry.locationBlock('b')).toBe('已手动隐藏');
  expect(registry.locationTargets('b')).toEqual([]);
  registry.replaceSource('mbd', [a, pipe('b', '1_3')]);
  expect(registry.locationBlock('b')).toBeUndefined();
  expect(registry.snapshot.isolatedPipe).toBe('1_1');
  registry.replaceSource('mbd', [a]);
  expect(registry.locationBlock('b')).toBe('标注已失效');
});
