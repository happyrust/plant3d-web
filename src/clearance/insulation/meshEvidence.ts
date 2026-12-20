import { coatingReading } from './coating';
import { meshReading, refKey } from './insulatedPairs';

import type { ElementAttributesResponse } from '@/api/genModelV1Api';

import { genModelV1ElementAttributes } from '@/api/genModelV1Api';
import { toRefnoKey } from '@/utils/refnoKey';

export function entityEvidence(data: ElementAttributesResponse, refno: string, session: number) {
  if (!data || data.source !== 'e3d-io' || !data.complete || data.db_type !== 'DESI'
    || !Number.isSafeInteger(data.dbnum) || !data.dbnum || data.dbnum <= 0 || data.sesno !== session
    || toRefnoKey(data.refno ?? '') !== refno || !data.noun || !Array.isArray(data.attributes)) return;
  const read = (key: string) => {
    const matches = data.attributes.filter(a => a.name === key && !a.is_unset);
    const value = matches.length === 1 && matches[0]?.value;
    return typeof value === 'string' ? value.trim() : '';
  };
  const name = read('NAME'), owner = toRefnoKey(read('OWNER'));
  if (!/^[1-9]\d*_[1-9]\d*$/.test(owner) || owner === refno) return;
  const marked = /可拆(?:卸)?保温|保温层|隔热层|INSULATION|LAGGING/i.test(name) && !/支撑|支架|未保温|无保温|非保温|SUPPORT|UNINSULATED/i.test(name);
  return { marked, dbnum: data.dbnum, session, noun: data.noun,
    text: [name || '未命名', data.noun, refno, '属主 ' + owner, data.dbnum + '@' + session].join(' ') };
}

/** 只把同版设计属性作为实体身份依据。名称用于提示，绝不由圆柱类型推断保温厚度。 */
export async function measureEntities(rawSource: string, rawTarget: string, signal: AbortSignal, coating?: readonly string[]) {
  const source = refKey(rawSource), target = refKey(rawTarget);
  const reading = await meshReading(source, target, signal);
  signal.throwIfAborted();
  const mesh = reading.mesh;
  if (!mesh || mesh.source === mesh.target) throw new Error('测点实体身份不明确，无法复核。');
  const [left, right] = await Promise.all([mesh.source, mesh.target].map(async (key, index) => {
    try {
      const response = await genModelV1ElementAttributes(key, { signal });
      return entityEvidence(response, key, index === 0 ? mesh.sourceSession : mesh.targetSession);
    } catch {
      signal.throwIfAborted();
      return undefined;
    }
  }));
  signal.throwIfAborted();
  if (left && right && left.dbnum === right.dbnum && left.session !== right.session) throw new Error('同库实体版本不一致，请刷新模型。');
  if (coating && (left?.marked || right?.marked)) throw new Error('选中实体的名称已标明保温，请使用已建保温实体，避免重复扣减。');
  const notes: string[] = [];
  if (!left || !right) notes.push('未能核对两侧实体的同版设计属性，需确认编号、归属与模型版本。');
  if (!coating && !left?.marked) notes.push('源侧未找到明确的保温名称，仅显示指定实体表面试算值。');
  const identity = [left?.text, right?.text].filter(Boolean).join(' ↔ ');
  const row = coating ? coatingReading(reading, coating) : reading;
  return { rows: [{ ...row, trial: row.trial || notes.length > 0,
    evidence: [row.evidence, identity, left?.marked && '源侧名称标明保温，按实际网格量取'].filter(Boolean).join(' · ') }], notes };
}
