import { describe, expect, it, vi } from 'vitest';

import {
  checkResponse,
  queryFor,
  querySupport,
  type ReviewResponse,
  type Location,
  type Evidence,
} from './supportSpatial';

import { describe as display } from '@/components/spatial-query/supportReadings';

const q = queryFor('support-position', '24383/86739', 'S2', '5000', '1', 'BOX，CYLI,BOX');
const row: Location & Evidence = {
  confidence: 'review',
  reason_codes: ['geometry_incomplete'],
  basis: 'box.start',
  anchor_kind: 'box.start',
  suppo_type: 'S2',
  anchor_point: [0, 0, 0],
  anchor_refno: '24383_86743',
  distances: {
    x: null,
    y: {
      confidence: 'confirmed',
      reason_codes: [],
      basis: 'mesh_ray',
      refno: '17496_55020',
      noun: 'WALL',
      direction: [0, 1, 0],
      distance_mm: 512.756,
      hit_point: [0, 512.756, 0],
    },
    z: {
      confidence: 'review',
      reason_codes: ['geometry_incomplete'],
      basis: 'mesh_ray',
      refno: '17496_39512',
      noun: 'FLOOR',
      direction: [0, 0, -1],
      distance_mm: 858,
      hit_point: [0, 0, -858],
    },
  },
};
function sample() {
  return {
    unit: 'mm',
    source_refno: q.refno,
    source: { name: null, noun: 'STRU' },
    source_version: { dbnum: 7999, sesno: 88, databases: [{ db_type: 'DESI', dbnum: 7999, sesno: 88 }] },
    result_mode: 'review',
    partial: true,
    warnings: ['楼板缺少开孔'],
    applied: { radius: 5000, suppo_type: 'S2', target_nouns: ['BOX', 'CYLI'] },
    results: [],
    candidates: [structuredClone(row)],
  } satisfies ReviewResponse;
}
describe('支吊架计算复核模式', () => {
  it('校验参数和错误服务版本', () => {
    expect(q).toEqual({ refno: '24383_86739', radius: 5000, suppo_type: 'S2', target_nouns: 'BOX,CYLI' });
    expect(queryFor('support-position', '=24383/90540', 'S1', 'bad', 'bad', '')).toEqual({
      refno: '24383_90540',
      suppo_type: 'S1',
    });
    expect(() => queryFor('support-panel', '1_2', 'S1', '', '-1', '')).toThrow();
    expect(() => queryFor('support-position', '1_2', 'S2', '0', '1', '')).toThrow();
    expect(() => queryFor('support-span', '1_1_1', 'S1', '1', '1', '')).toThrow();
    expect(() =>
      checkResponse({ ...sample(), result_mode: undefined } as unknown as ReviewResponse, 'support-position', q),
    ).toThrow('升级');
  });
  it('不把候选当作正式结果，逐轴保留标注类型', () => {
    const s = sample();
    expect(checkResponse(s, 'support-position', q)).toBe(s);
    const v = display(s.candidates[0]!, q.refno);
    expect(v.marks.map((m) => m.review)).toEqual([false, true]);
    expect(v.marks[1]!.b).toEqual([0, 0, -858]);
    expect(v.fields.some((f) => f.includes('未命中'))).toBe(true);
    expect(() => checkResponse({ ...s, results: s.candidates }, 'support-position', q)).toThrow();
    expect(() => checkResponse({ ...s, unit: 'm' } as unknown as ReviewResponse, 'support-position', q)).toThrow();
    expect(() => checkResponse({ ...s, source_refno: '24383_111' }, 'support-position', q)).toThrow();
    expect(() => checkResponse({ ...s, applied: { ...s.applied, radius: 100 } }, 'support-position', q)).toThrow();
    expect(() =>
      checkResponse(
        {
          ...s,
          candidates: [
            { ...row, distances: { ...row.distances!, y: { ...row.distances!.y!, hit_point: [512, 0, 0] } } },
          ],
        } as unknown as ReviewResponse,
        'support-position',
        q,
      ),
    ).toThrow();
  });
  it('只传支持的查询参数和复核标志', async () => {
    let seen = '';
    vi.stubGlobal('fetch', async (url: string) => {
      seen = url;
      return new Response(JSON.stringify(sample()), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    try {
      await querySupport('support-position', q, new AbortController().signal);
      const params = new URLSearchParams(seen.split('?')[1]);
      expect(params.get('radius')).toBe('5000');
      expect(params.has('search_radius')).toBe(false);
      expect(params.get('result_mode')).toBe('review');
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('跨度空侧保持空，夹点与构件身份分开', () => {
    const review = { confidence: 'review' as const, reason_codes: ['positive_gap'], basis: 'section-contact' };
    const span = display(
      {
        ...review,
        bran_refno: '5_6',
        support_point: [1, 2, 3],
        left: null,
        right: {
          ...review,
          support_refno: '3_4',
          distance_mm: 1100,
          match_method: 'section-contact',
          point: [1101, 2, 3],
        },
        match_method: 'atta',
      },
      '1_2',
    );
    expect(span.marks).toHaveLength(1);
    expect(span.marks[0]?.review).toBe(true);
    expect(span.summary).toContain('左 —');
    const clamp = display(
      {
        ...review,
        component_refno: '5_7',
        segment_refno: '5_7~5_9',
        bran_refno: '5_6',
        implicit: true,
        axis_point: [0, 0, 0],
        clamp_point: [0, 0, 0],
        distance_mm: 0,
      },
      '1_2',
    );
    expect(clamp.refs).toEqual(['1_2', '5_6', '5_7', '5_9']);
  });
});
