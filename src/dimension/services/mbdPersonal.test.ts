import { describe, expect, it, vi } from 'vitest';

import { applyPersonalLabels, labelIdentity, personalKey, versionKey } from './mbdPersonal';
import { createPersonalSession } from './mbdPersonalSession';

import type { PersonalSettings } from './mbdPersonal';
import type { MbdV2Label, MbdV2PipeData, MbdV2SourceVersion } from '../adapters/mbdV2Contract';

const label: MbdV2Label = {
  kind: 'label', id: 'e:name', position: [20, 20, 30], text: 'P-103',
  text_dir: [0, 1, 0], text_up: [0, 0, 1], object_refno: '4_8',
};
const source: MbdV2SourceVersion = { dbnum: 1, sesno: 3, databases: [
  { dbnum: 1, sesno: 3, db_type: 'DESI' }, { dbnum: 2, sesno: 9, db_type: 'CATA' },
] };
const raw: MbdV2PipeData = {
  version: 'v2', input_refno: '4_9', branch_refno: '4_8', annotation_type: 'em4_equi',
  subject: { refno: '4_8', noun: 'EQUI' }, issues: [],
  meta: { geometry_space: 'source_mm', source_version: source, notes: [] },
  primitives: [label, { id: 'e:name:leader', kind: 'leader_line', start: label.position, end: [0, 0, 0] }],
};
const scope = { project: 'a', user: 'u' };
const settings: PersonalSettings = { labels: { [label.id]: { dx: 10, dy: -5, identity: labelIdentity(label), height: 80 } } };

describe('MBD 个人调整', () => {
  it('标签沿文字轴移动，引线目标不变，原包保持只读', () => {
    const adjusted = applyPersonalLabels(raw, settings);
    expect(adjusted.primitives[0]).toMatchObject({ position: [20, 30, 25], text_height_mm: 80, text: 'P-103' });
    expect(adjusted.primitives[1]).toMatchObject({ start: [20, 30, 25], end: [0, 0, 0] });
    expect(raw.primitives[0]).toBe(label);
    expect(label.position).toEqual([20, 20, 30]);
    expect(() => applyPersonalLabels({ ...raw, primitives: [{ ...label, text: 'P-888' }] }, settings)).toThrow('归属');
    expect(() => applyPersonalLabels({ ...raw, primitives: [] }, settings)).toThrow('不存在');
  });
  it('身份、工程、关联库会话均参与隔离，顺序变化不影响恢复', () => {
    const key = personalKey(scope, raw);
    expect(personalKey({ ...scope, project: 'b' }, raw)).not.toBe(key);
    expect(personalKey({ ...scope, user: 'v' }, raw)).not.toBe(key);
    expect(personalKey({ ...scope, user: '' }, raw)).toBe('');
    expect(versionKey({ ...source, databases: [...source.databases].reverse() })).toBe(versionKey(source));
    expect(versionKey({ ...source, databases: source.databases.map(d => ({ ...d, sesno: 5 })) })).not.toBe(versionKey(source));
  });
  it('保存、重载、撤销、重做和恢复自动均从原始包计算', async () => {
    const apply = vi.fn();
    const store = new Map<string, PersonalSettings>();
    const session = createPersonalSession(vi.fn(), async (k, v) => {
      if (v === null) store.delete(k);
      else if (v) store.set(k, v);
      return store.get(k);
    });
    session.bind([{ raw, apply }], scope);
    const e = session.entries.value.get('4_8')!;
    await session.change(e, settings);
    await session.change(e, {}, 'undo');
    expect(e.current).toBe(raw);
    await session.change(e, e.redo[0]!, 'redo');
    await session.save(e);
    session.detach();
    session.bind([{ raw, apply }], scope);
    await Promise.resolve();
    const loaded = session.entries.value.get('4_8')!;
    expect(loaded.current.primitives[0]).toMatchObject({ position: [20, 30, 25] });
    await session.change(loaded, {}, 'reset');
    await session.save(loaded);
    expect(store.size).toBe(0);
  });
  it('旧预览请求返回时不覆盖新设置，换人时清除未保存预览', async () => {
    let finish!: (d: MbdV2PipeData) => void;
    const calc = vi.fn(() => new Promise<MbdV2PipeData>(resolve => { finish = resolve; }));
    const apply = vi.fn();
    const session = createPersonalSession(calc, async () => undefined);
    session.bind([{ raw, apply }], scope);
    const e = session.entries.value.get('4_8')!;
    const old = session.change(e, { base_point_design_m: [1, 2, 3] });
    await session.change(e, settings);
    finish(raw);
    await old;
    expect(apply).toHaveBeenCalledTimes(1);
    expect(e.settings).toBe(settings);
    session.detach(true);
    expect(apply).toHaveBeenLastCalledWith(raw);
  });
  it('版本不匹配、保存异常时保留上一帧有效结果', async () => {
    const session = createPersonalSession(async () => ({ ...raw, meta: { ...raw.meta, source_version: { ...source, sesno: 4 } } }),
      async () => { throw new Error('quota'); });
    const apply = vi.fn();
    session.bind([{ raw, apply }], scope);
    const e = session.entries.value.get('4_8')!;
    await session.change(e, { wall_refnos: ['5_8'] });
    expect(e.status).toContain('版本');
    expect(apply).not.toHaveBeenCalled();
    await session.change(e, settings);
    await session.save(e);
    expect(e.status).toContain('保存失败');
    expect(e.current.primitives[0]).toMatchObject({ position: [20, 30, 25] });
  });
});
