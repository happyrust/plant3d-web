import { describe, expect, it } from 'vitest';

import fixture from '../../fixtures/mbd-v2/envelope-fields.json';
import { parseMbdV2PipeData } from '../adapters/mbdV2Contract';
import { mbdV2ToExternalRecords } from '../adapters/mbdV2ExternalAnnotations';

import { ExternalDimensionRegistry } from './externalDimensionRegistry';
import { indexMbd, resolveMbdGeometry, resolveMbdTube } from './mbdReview';

function records() {
  const parsed = parseMbdV2PipeData(fixture);
  if (!parsed.ok) throw Error(parsed.error);
  return mbdV2ToExternalRecords(parsed.data).records;
}

describe('MBD review', () => {
  it('keeps both members of a 250 mm segment and joins labels to leaders', () => {
    const all = records();
    const first = all[0]!;
    expect(first.mbd).toMatchObject({ object: '24383_91814', sequence: 0,
      members: ['24383_91814', '24383_91815'] });
    const idx = indexMbd(all);
    expect(idx.include({ members: ['=24383/91815', '24383_91814'] }).has(first.id)).toBe(true);
    expect(idx.include({ members: [] }).size).toBe(0);
    expect(all.some(r => (r.mbd?.primitiveIds.length ?? 0) > 1)).toBe(true);
    expect(idx.include({ category: '一级尺寸', subject: 'wrong' }).size).toBe(0);
  });

  it('isolates equal chain ids and refuses to infer a missing or duplicate ordinal', () => {
    const [a,b] = records();
    const first = a!, last = b!;
    const other = { ...first, id: 'other', mbd: { ...first.mbd!, subject: '99_1' } };
    const idx = indexMbd([last,other,first]);
    expect(idx.chainOf(first)?.segments.map(r => r.id)).toEqual([first.id,last.id]);
    expect(idx.chainOf(other)?.segments).toEqual([other]);
    expect(indexMbd([last]).chainOf(last)?.warning).toContain('不连续');
    for (const sequence of [0,null]) {
      const changed = { ...last, mbd: { ...last.mbd!, sequence } };
      expect(indexMbd([first,changed]).chainOf(first)?.warning).toBeTruthy();
    }
  });

  it('filters without overwriting manual visibility, also on replacement', () => {
    const registry = new ExternalDimensionRegistry();
    const all = records();
    registry.replaceSource('mbd', all);
    registry.setHidden(all[0]!.id, true);
    registry.setMbdFilter(items => indexMbd(items).include({category:'一级尺寸'}));
    expect(registry.snapshot.visibleRecords).toHaveLength(0);
    registry.replaceSource('mbd', all.slice(1));
    expect(registry.snapshot.visibleRecords).toHaveLength(0);
    registry.setMbdFilter(null);
    expect(registry.snapshot.visibleRecords).toHaveLength(all.length - 1);
    expect(registry.snapshot.hiddenIds.size).toBe(0);
  });
});

it('keeps branch-only lookup separate from explicit members and never infers it from ids', () => {
  const map = (kind: string, noun: string, sub: string, subject = true) => {
    const parsed = parseMbdV2PipeData({
      ...fixture,
      annotation_type: kind,
      subject: subject ? { refno: '4_5', noun } : undefined,
      primitives: [{ ...fixture.primitives[0], id: 'not-an-endpoint-id',
        sub_kind: sub, node_refnos: [], object_refno: undefined }],
    });
    if (!parsed.ok) throw new Error(parsed.error);
    return mbdV2ToExternalRecords(parsed.data).records[0]!;
  };
  for (const type of ['em4_pipe', 'em9_pipe']) {
    const span = map(type, 'BRAN', 'main');
    const review = indexMbd([span]);
    expect(span.mbd?.members).toEqual([]);
    expect(review.byMember.has('4_5')).toBe(false);
    expect([...review.include({ members: ['=4/5', '4_5'] })]).toEqual([span.id]);
    expect(review.include({ members: ['4_6'] }).size).toBe(0);
    expect(review.include({ members: ['4_5'], category: 'other' }).size).toBe(0);
  }
  for (const row of [
    map('em4_equi', 'EQUI', 'main'),
    map('em4_pipe', 'BRAN', 'main', false),
    map('em4_pipe', 'BRAN', 'atta'),
    map('em9_pipe', 'BRAN', 'small'),
  ]) {
    const fake = { ...row, id: '4_5:isoline:0:main:Head--Tail' };
    expect(indexMbd([fake]).include({ members: ['4_5'] }).size).toBe(0);
  }
});

describe('loaded MBD geometry', () => {
  const scene = {
    getAABB: ([id = '']: string[]) => ['1_2', '1_3', '1_4'].includes(id) ? [0, 0, 0, 1, 1, 1] : null,
    getSubtreeRefnos: ([id = '']: string[]) => id === '1_1'
      ? ['1_2', '1_3', '1_2', '1_5'] : ['1_3', '1_4'].includes(id) ? ['1_4'] : [],
  };

  it('uses only loaded child meshes for an owner and keeps the measured refs intact', () => {
    const info = { subject: '1_1', members: ['1_1'] };
    expect(resolveMbdGeometry(info, scene)).toEqual({ targets: ['1_2', '1_3'], missing: [], owners: ['1_1'] });
    expect(info.members).toEqual(['1_1']);
  });

  it('keeps an individual support part specific even if the root is also a node', () => {
    const info = { subject: '1_1', members: ['1_3', '1_1'], object: '1_3' };
    expect(resolveMbdGeometry(info, scene)).toEqual({ targets: ['1_3'], missing: [], owners: [] });
    expect(resolveMbdGeometry({ ...info, members: ['1_5', '1_1'], object: '1_5' }, scene))
      .toEqual({ targets: [], missing: ['1_5'], owners: [] });
  });

  it('deduplicates direct, indirect and absent members and ignores placeholders', () => {
    expect(resolveMbdGeometry({ members: ['1_1', '1_3', '1_4', '1_5', '1_5'] }, scene))
      .toEqual({ targets: ['1_2', '1_3', '1_4'], missing: ['1_5'], owners: ['1_1'] });
    expect(resolveMbdGeometry({ members: ['1_3'] }, scene).targets).toEqual(['1_3']);
    expect(resolveMbdGeometry({ subject: '1_1', members: [] }, scene).targets).toEqual([]);
    expect(resolveMbdGeometry({ members: ['1_1'] }, null).missing).toEqual(['1_1']);
  });

  it('handles an unloaded scene and a disappearing object independently', () => {
    expect(resolveMbdGeometry({ members: ['1_1', '1_2'] }, {
      getAABB(ids) {
        if (ids[0] === '1_1') throw new Error('removed');
        return scene.getAABB(ids);
      },
    })).toEqual({ targets: ['1_2'], missing: ['1_1'], owners: [] });
  });
});

describe('slope ownership', () => {
  it('requires a unique directed segment on the declared branch, including Head and Tail', () => {
    const loaded = ['1_0#1_2-1_3#5', '1_0#1_0-1_3#0', '1_0#1_2-1_0#1', '2_0#1_2-1_3#5']
      .map(key => ({ key }));
    const info = { object: '1_2~1_3', subject: '1_0', tubeEndpoints: ['1_2', '1_3'] };
    expect(resolveMbdTube(info, loaded)?.key).toBe(loaded[0]!.key);
    expect(resolveMbdTube({ ...info, object: '1_3~1_2' }, loaded)?.key).toBeNull();
    expect(resolveMbdTube({ ...info, object: 'Head~1_3' }, loaded)?.key).toBe(loaded[1]!.key);
    expect(resolveMbdTube({ ...info, object: '1_2~Tail' }, loaded)?.key).toBe(loaded[2]!.key);
    expect(resolveMbdTube(info, [...loaded, { key: '1_0#1_2-1_3#0' }])?.reason).toContain('多段');
    expect(resolveMbdTube(info, [])?.reason).toContain('未找到');
    expect(resolveMbdTube({ ...info, tubeEndpoints: undefined }, loaded)).toBeNull();
  });

  function slope(raw: string) {
    const primitive = {
      kind: 'slope_mark', id: 'opaque', function: '坡度', object_refno: raw,
      start: [0, 0, 0], end: [2, 1, 0], text: 'slope 1%',
    };
    const parsed = parseMbdV2PipeData({ ...fixture, annotation_type: 'em4_pipe', primitives: [primitive] });
    if (!parsed.ok) throw new Error(parsed.error);
    return mbdV2ToExternalRecords(parsed.data).records[0]!;
  }

  it('keeps the declared span key, resolves both refs and excludes synthetic endpoints', () => {
    const mark = slope('1_2~1_3');
    expect(mark.mbd?.object).toBe('1_2~1_3');
    expect(mark.mbd?.members).toEqual([]);
    expect(mark.mbd?.tubeEndpoints).toEqual(['1_2', '1_3']);
    const index = indexMbd([mark]);
    for (const id of ['1_2', '1_3']) expect(index.include({ members: [id] }).has(mark.id)).toBe(true);
    expect(index.byMember.has('1_2~1_3')).toBe(false);
    expect(index.byMember.has('1_2')).toBe(false);
    expect(index.byTubeEndpoint.get('1_3')?.has(mark.id)).toBe(true);
    expect(index.include({ members: ['1_4'] }).size).toBe(0);
    expect(slope('Head~1_3').mbd?.tubeEndpoints).toEqual(['1_3']);
    expect(slope('1_3~Tail').mbd?.tubeEndpoints).toEqual(['1_3']);
    expect(slope('Head~Tail').mbd?.tubeEndpoints).toEqual([]);
    expect(slope('1_3').mbd?.members).toEqual(['1_3']);
    expect(slope('1_3~unverified').mbd?.members).toEqual(['1_3~unverified']);
  });

  it('keeps the two slope legs with the span and leaves unrelated lines and declared nodes alone', () => {
    const make = (id: string, fn: string) => ({
      kind: 'aid_line', id, function: fn, object_refno: '1_2~1_3', node_refnos: ['1_4'],
      start: [0, 0, 0], end: [1, 1, 1],
    });
    const parsed = parseMbdV2PipeData({ ...fixture, annotation_type: 'em9_pipe',
      primitives: [make('rise', '坡度'), make('base', '坡度'), make('other', '定位')] });
    if (!parsed.ok) throw new Error(parsed.error);
    const rows = mbdV2ToExternalRecords(parsed.data).records;
    expect(rows).toHaveLength(3);
    expect(rows[0]!.mbd?.members).toEqual(['1_4']);
    expect([...indexMbd(rows).include({ members: ['1_2'] })]).toEqual(['rise', 'base']);
    expect(rows[2]!.mbd?.members).toEqual(['1_2~1_3', '1_4']);
  });
});
