import { describe, expect, it } from 'vitest';

import { matchingSessions, matchesRecord } from './historyFilter';

import type { ScrubVersion } from './tickLayout';
import type { HistoryChangeKey } from '@/model-source/ports';

const key: HistoryChangeKey = { refno: '24384_24776', noun: 'EQUI', name: '/VALVE', kind: 'metadata', attributes: ['UDA:2902d6e2'] };
const rows: ScrubVersion[] = [
  { sesno: 15, sessionTime: null, impactKind: 'noop', changeKeys: [key, { ...key, kind: 'left', attributes: [], noun: 'FTUB' }] },
  { sesno: 221, sessionTime: null, impactKind: 'mesh', changeKeys: [{ ...key, kind: 'reparented', attributes: ['OWNER'] }] },
];

describe('按保存查找子树变更', () => {
  it.each(['=24384/24776', '24384_24776', 'Equi', '/valve', 'uda:2902D6E2'])('支持 %s', q => {
    expect(matchesRecord(key, q)).toBe(true);
  });
  it('所有条件都要命中同一条记录，保留原时间轴', () => {
    expect(matchingSessions(rows, { kind: 'left', text: '2902d6e2' })).toEqual([]);
    expect(matchingSessions(rows, { kind: 'metadata', text: '2902d6e2' })).toEqual([rows[0]]);
    expect(matchingSessions(rows, { kind: 'reparented', text: 'owner' })).toEqual([rows[1]]);
    expect(matchingSessions(rows, { kind: '', text: '' })).toBe(rows);
    expect(rows).toHaveLength(2);
  });
});
