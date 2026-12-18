import { describe, expect, it, vi } from 'vitest';

import { supportSpacings, spacingDimension } from './supportSpacing';

import type { MbdV2Isoline } from './mbdV2Contract';
import type { ElementAttributesResponse, ElementPtsetResponse } from '@/api/genModelV1Api';

const version = { dbnum: 7, sesno: 4, databases: [{ dbnum: 7, sesno: 4, db_type: 'DESI' }] };
const axis = { from: [0, 0, 0], to: [6000, 0, 0] } as const;
function sample() {
  const base = { unit: 'mm', dbnum: 7, name: null, unresolved: [], catalogue: null, points: [],
    world_transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] };
  const data: ElementPtsetResponse = {
    ...base, refno: '1/1', noun: 'BRAN', source: 'e3d-model', source_version: version,
    members: [5000, 500, 2000].map((x, i) => ({
      ...base, refno: '1/' + (2 + i), noun: 'ATTA', world_transform: [...base.world_transform.slice(0, 12), x, 0, 0, 1],
    })),
  };
  const rows = new Map<string, ElementAttributesResponse>();
  const add = (key: string, noun: string, values: Record<string, string>) => rows.set(key, {
    refno: key, noun, complete: true, source: 'e3d-model', dbnum: 7, sesno: 4,
    attributes: Object.entries(values).map(([name, value]) =>
      ({ name, value, display: value, value_type: 'refno', is_unset: false, editable: false, is_uda: false })),
  });
  for (const i of [2, 3, 4]) {
    add('1_' + i, 'ATTA', { OWNER: '1/1', CREF: '2/' + i });
    add('2_' + i, 'HANG', { HREF: '1/' + i });
  }
  const read = vi.fn(async (key: string) => rows.get(key)!);
  const segments: MbdV2Isoline[] = [{ index: 0, members: ['1_2', '1_3', '1_4'], cheight_mm: 1, od_mm: 50, axis }];
  const run = () => supportSpacings('1_1', version, data, segments, read, new AbortController().signal);
  return { run, segments, data, rows, read };
}

describe('同直段支吊点中心距', () => {
  it('沿轴排序，使用已双向核实的相邻点，毫米转米', async () => {
    const { run } = sample();
    const { spans } = await run();
    expect(spans.map(x => x.distanceMm)).toEqual([1500, 3000]);
    expect(spacingDimension(spans[0]!).layout).toMatchObject({ a: [0.5, 0, 0], b: [2, 0, 0] });
  });
  it('不跨直段，不跨中间无法确认的吊点', async () => {
    const { segments, run, rows } = sample();
    segments[0] = { ...segments[0]!, members: ['1_2', '1_4'] };
    segments.push({ ...segments[0]!, index: 1, members: ['1_3'] });
    expect((await run()).spans.map(s => s.distanceMm)).toEqual([3000]);
    segments.splice(1);
    segments[0] = { ...segments[0]!, members: [...segments[0]!.members, '1_3'] };
    rows.get('2_4')!.attributes[0]!.value = '1/3';
    expect((await run()).spans).toEqual([]);
  });
  it('无法确认版本、归属、变换和轴线时不报间距', async () => {
    for (const invalid of ['owner', 'version', 'missing', 'axis', 'matrix', 'skew']) {
      const { rows, run, segments, data } = sample();
      if (invalid === 'owner') rows.get('1_4')!.attributes[0]!.value = '1/9';
      if (invalid === 'version') rows.get('2_4')!.sesno = 8;
      if (invalid === 'missing') rows.delete('1_4');
      if (invalid === 'axis') segments[0] = { ...segments[0]!, axis: { from: [0, 0, 0], to: [0, 0, 0] } };
      if (invalid === 'matrix') data.members![2]!.world_transform[0] = NaN;
      if (invalid === 'skew') data.members![2]!.world_transform[1 + 12] = 20;
      expect((await run()).spans).toEqual([]);
    }
  });
  it('未挂吊架的普通附件不算支吊点', async () => {
    const { rows, run } = sample();
    rows.get('1_4')!.attributes[1]!.value = '0/0';
    expect((await run()).spans.map(s => s.distanceMm)).toEqual([4500]);
  });
  it('重复归属、同点和读取失败均不跨越未知吊点', async () => {
    const shared = sample();
    shared.segments.push({ ...shared.segments[0]!, index: 1, members: ['1_4'] });
    expect((await shared.run()).spans).toEqual([]);
    const coincident = sample();
    coincident.data.members![0]!.world_transform[12] = 500;
    expect((await coincident.run()).spans).toEqual([]);
    const failed = sample();
    failed.read.mockRejectedValueOnce(new Error('读取中断'));
    expect(await failed.run()).toMatchObject({ spans: [], skipped: 1 });
  });
  it('已取消的支管不再读取或发布标注', async () => {
    const { data, segments, read } = sample();
    const controller = new AbortController();
    controller.abort();
    await expect(supportSpacings('1_1', version, data, segments, read, controller.signal)).rejects.toBeDefined();
    expect(read).not.toHaveBeenCalled();
  });
});
