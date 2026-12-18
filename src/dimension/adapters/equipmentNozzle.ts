import { Vector3 } from 'three';

import { checkedRigidPlacement } from './branchPort';

import type { MbdV2SourceDatabase, MbdV2SourceVersion } from './mbdV2Contract';
import type { ExternalDimensionRecord } from './normalizeExternalDimensions';
import type { Vec3 } from '../kernel/types';
import type { ElementPtsetItem, ElementPtsetResponse } from '@/api/genModelV1Api';

import { toRefnoKey } from '@/utils/refnoKey';

export type EquipmentNozzle = Readonly<{
  id: string;
  component: string;
  point: Vec3;
  direction: Vec3;
  bore: number;
}>;

function refno(value: string | null | undefined) {
  const key = typeof value === 'string' ? toRefnoKey(value) : '';
  return /^[1-9]\d*_[1-9]\d*$/.test(key) ? key : undefined;
}

function sessionMap(databases?: readonly MbdV2SourceDatabase[]) {
  const map = new Map<number, MbdV2SourceDatabase>();
  if (!Array.isArray(databases)) return;
  for (const db of databases) {
    if (!db || !Number.isSafeInteger(db.dbnum) || db.dbnum <= 0 || !Number.isSafeInteger(db.sesno)
      || db.sesno < 0 || typeof db.db_type !== 'string' || !db.db_type.trim() || map.has(db.dbnum)) return;
    map.set(db.dbnum, db);
  }
  return map;
}

function verifiedMembers(equipment: string, version: MbdV2SourceVersion, data: ElementPtsetResponse) {
  const v = data?.source_version;
  if (!equipment || !data || data.source !== 'e3d-model' || data.noun !== 'EQUI' || data.unit !== 'mm'
    || refno(data.refno) !== equipment || !Array.isArray(data.members) || !v || !version
    || v.dbnum !== version.dbnum || v.sesno !== version.sesno || data.dbnum !== v.dbnum) {
    throw new Error('无法核实设备及目录点集版本，请刷新标注后重试');
  }
  // 设备包还会读取定位墙和楼板的目录，点集只需核实其自身读取的全部库。
  const model = sessionMap(version.databases);
  const points = sessionMap(v.databases);
  if (!model || !points || points.get(v.dbnum)?.sesno !== v.sesno || points.get(v.dbnum)?.db_type !== 'DESI'
    || [...points.values()].some(db => {
      const expected = model.get(db.dbnum);
      return expected?.sesno !== db.sesno || expected.db_type !== db.db_type;
    })) throw new Error('设备目录点集与标注的依赖库版本不一致');
  return data.members;
}

const finite = (v: Vec3) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);

function connection(item: ElementPtsetItem) {
  if (item.unit !== 'mm' || !refno(item.catalogue?.component) || !refno(item.catalogue?.point_set)
    || !Array.isArray(item.points) || !Array.isArray(item.unresolved)
    || item.unresolved.some(p => !p || p.number === 1)) return;
  const matches = item.points.filter(p => p?.number === 1);
  const p = matches[0];
  if (matches.length !== 1 || !p || !['PTAX', 'PTCA', 'PTMI', 'PTPOS'].includes(p.noun) || !finite(p.pt) || !finite(p.dir)
    || !p.bore || !Number.isFinite(p.bore) || p.bore <= 0) return;
  const matrix = checkedRigidPlacement(item.world_transform);
  const dir = new Vector3(...p.dir);
  if (!matrix || Math.abs(dir.length() - 1) > 1e-6) return;
  const point = new Vector3(...p.pt).applyMatrix4(matrix).toArray();
  const direction = dir.transformDirection(matrix).toArray();
  if (!finite(point) || !finite(direction)) return;
  return { point, direction, bore: p.bore };
}

export function equipmentNozzles(equipment: string, version: MbdV2SourceVersion, data: ElementPtsetResponse) {
  const members = verifiedMembers(equipment, version, data);
  const candidates = members.filter(m => m?.noun === 'NOZZ');
  const seen = new Set<string>();
  const nozzles: EquipmentNozzle[] = [];
  for (const item of candidates) {
    const component = refno(item.refno);
    if (!component || component === equipment || item.dbnum !== data.dbnum) continue;
    if (seen.has(component)) throw new Error('管嘴构件编号重复，无法确认归属');
    seen.add(component);
    const p1 = connection(item);
    if (p1) nozzles.push({ id: 'equipment-nozzle:' + equipment + ':' + component, component, ...p1 });
  }
  return { nozzles, skipped: candidates.length - nozzles.length };
}

export function nozzleDimension(n: EquipmentNozzle): ExternalDimensionRecord {
  const target: Vec3 = [n.point[0] / 1000, n.point[1] / 1000, n.point[2] / 1000];
  const label = '管嘴 P1 · ' + n.component;
  const position = n.point.map((v, i) => 'XYZ'[i] + ' ' + Number(v.toFixed(2))).join('  ') + ' mm';
  const direction = '轴向 ' + n.direction.map(v => Number(v.toFixed(4))).join(' / ');
  return {
    id: n.id, source: 'equipment-nozzle', sourceLabel: label, role: 'external-reference', category: 'annotation',
    layout: {
      id: n.id, role: 'external-reference', labelPinned: false, formattedLabel: label,
      lines: [], arrowLines: [], labelAnchor: target,
      tag: { style: 'card', target, away: n.direction, subject: n.component, dot: true,
        lines: [{ text: label }, { text: position }, { text: direction }] },
    },
  };
}
