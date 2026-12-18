import { describe, expect, it } from 'vitest';

import { pipeAnnotations } from './pipeAnnotation';

import type { MbdPrimitive } from './mbdV2Contract';

const item = (id: string, kind: string, extra: object = {}) =>
  ({ id: 'p:isoline:0:' + id, kind, isoline_idx: 0, ...extra } as MbdPrimitive);
const get = (list: MbdPrimitive[]) => {
  const map = pipeAnnotations(list);
  return list.map(p => map.get(p.id));
};

describe('工程标注归属', () => {
  it('同一构件多个焊点保留后缀，标记与焊口编号配对', () => {
    const [a, b, c] = get([item('weld:mark:1_2#1', 'weld_mark', { weld_type: 'field' }),
      item('weld:number:1_2#1', 'label'), item('weld:mark:1_2#2', 'weld_mark')]);
    expect(a?.group).toBeTruthy();
    expect(a?.group).toBe(b?.group);
    expect(a?.group).not.toBe(c?.group);
    expect(a?.kind).toBe('现场焊');
  });

  it('根据箭杆与两翼的共享端点识别单头和双头，忽略输入顺序', () => {
    const make = (i: number, start: number, end: number, y = 0) =>
      item('flow:' + i, 'aid_line', { start: [start, 0, 0], end: [end, y, 0], function: '流向' });
    const list = [make(0, 1, 4), make(1, 4, 3, 1), make(2, 4, 3, -1),
      make(3, 7, 10), make(4, 10, 9, 1), make(5, 10, 9, -1),
      make(6, 7, 8, 1), make(7, 7, 8, -1)];
    const parts = get(list.reverse()).reverse();
    expect(parts[0]?.group).toBeTruthy();
    expect(new Set(parts.slice(0, 3).map(p => p?.group)).size).toBe(1);
    expect(new Set(parts.slice(3).map(p => p?.group)).size).toBe(1);
    expect(parts[3]?.group).not.toBe(parts[0]?.group);
    expect(get([list[0]!])[0]?.group).toBeUndefined();
  });

  it('同一段中不同斜管的坡度三角形不串组', () => {
    const [mark, base, other] = get([item('slope:mark:a~b', 'slope_mark'),
      item('slope:base:a~b', 'aid_line'), item('slope:rise:b~c', 'aid_line')]);
    expect(mark?.group).toBeTruthy();
    expect(mark?.group).toBe(base?.group);
    expect(mark?.group).not.toBe(other?.group);
  });

  it('区分安装角、弯头和未知角度', () => {
    const kinds = get([item('1', 'angle_dim', { sub_kind: 'rotation' }),
      item('2', 'angle_dim', { sub_kind: 'tilt' }), item('3', 'label', { function: '弯头信息' }),
      item('4', 'angle_dim')]).map(p => p?.kind);
    expect(kinds).toEqual(['绕轴转角', '管轴倾角', '弯头', '安装角']);
  });
});
