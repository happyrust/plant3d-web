import { expect, it, vi } from 'vitest';

import { ExternalDimensionRegistry } from './externalDimensionRegistry';

import type { ExternalDimensionRecord } from '../adapters/normalizeExternalDimensions';

function record(id: string, ...modelRefs: string[]): ExternalDimensionRecord {
  return { id, modelRefs, source: 'measurement', role: 'external', sourceLabel: id,
    layout: {id, role:'external', labelPinned:false, lines:[], arrowLines:[], labelAnchor:[1,2,3], formattedLabel:id} };
}
it('只撤下关联的主线、分量及落点，任意一端隐藏即生效，恢复不改用户设置', () => {
  const registry = new ExternalDimensionRegistry();
  const items = [record('ab','a','b'),record('axis','a','b'),record('end','a','b'),
    record('ac','a','c'),record('manual','a'),record('free')];
  registry.replaceAll(items);
  const hidden = new Set<string>();
  const update = () => registry.syncModelVisibility(id => !hidden.has(id));
  const drawn = () => registry.snapshot.visibleRecords.map(r=>r.id);
  const spy = vi.fn();
  registry.subscribe(spy);
  registry.setHidden('manual',true);
  hidden.add('b');
  update();
  expect(drawn()).toEqual(['ac','free']);
  expect(registry.snapshot.records).toEqual(items);
  expect(registry.visibleRecord('ab')).toBeUndefined();
  expect(registry.isHidden('ab')).toBe(false);
  expect(registry.isHiddenByModel('ab')).toBe(true);
  const calls = spy.mock.calls.length;
  update();
  expect(spy).toHaveBeenCalledTimes(calls);
  hidden.add('a');
  hidden.delete('b');
  update();
  expect(drawn()).toEqual(['free']);
  registry.replaceAll([...items,record('new','a')]);
  expect(drawn()).toEqual(['free']);
  hidden.clear();
  update();
  expect(drawn()).toEqual(['ab','axis','end','ac','free','new']);
  expect([...registry.snapshot.hiddenIds]).toEqual(['manual']);
});
it('换源后不沿用旧构件关联，支管主标注与从属小字同步',()=>{
  const registry=new ExternalDimensionRegistry();
  const base={...record('main','a'),source:'mbd' as const,mbdSubjectRefno:'branch'};
  const child={...record('extra'),source:'mbd' as const,mbdSubjectRefno:'branch',category:'annotation' as const,adjustmentParent:'main'};
  registry.syncModelVisibility(key=>key!=='a');
  registry.replaceAll([base,child]);
  expect(registry.snapshot.visibleRecords).toHaveLength(0);
  registry.replaceAll([{...base,modelRefs:['b']},child]);
  expect(registry.snapshot.visibleRecords).toHaveLength(2);
  registry.syncModelVisibility(key=>key!=='branch');
  expect(registry.snapshot.visibleRecords).toHaveLength(0);
  registry.syncModelVisibility();
  expect(registry.snapshot.visibleRecords).toHaveLength(2);
});
