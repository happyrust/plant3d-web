import { Matrix4, Vector3 } from 'three';

import type { MbdV2SourceVersion } from './mbdV2Contract';
import type { ExternalDimensionRecord } from './normalizeExternalDimensions';
import type { Vec3 } from '../kernel/types';
import type { ElementPtsetItem, ElementPtsetResponse } from '@/api/genModelV1Api';

import { toRefnoKey } from '@/utils/refnoKey';

export type BranchPort = Readonly<{
  id: string;
  component: string;
  type: '三通' | '支管座';
  angleDeg: number;
  intersection: Vec3;
  port: Vec3;
  bore: number;
}>;

const finite = (v: readonly number[]) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const tolerance = 1e-6;
const vector = (v: Vec3) => new Vector3(...v);

export function checkedRigidPlacement(values: number[]) {
  if (!Array.isArray(values) || values.length !== 16 || !values.every(Number.isFinite)
    || values[3] !== 0 || values[7] !== 0 || values[11] !== 0 || values[15] !== 1) return;
  const matrix = new Matrix4().fromArray(values);
  const basis = [0, 1, 2].map(i => new Vector3().setFromMatrixColumn(matrix, i));
  if (Math.abs(matrix.determinant() - 1) > tolerance || basis.some((axis, i) =>
    Math.abs(axis.lengthSq() - 1) > tolerance || basis.slice(i + 1).some(other => Math.abs(axis.dot(other)) > tolerance))) return;
  return matrix;
}

function axes(item: ElementPtsetItem) {
  if (item.unit !== 'mm' || !item.catalogue?.point_set || !Array.isArray(item.points)
    || !Array.isArray(item.unresolved) || item.unresolved.some(p => [1, 2, 3].includes(p.number))) return;
  const transform = checkedRigidPlacement(item.world_transform);
  if (!transform) return;
  const points = [1, 2, 3].map(number => {
    const matches = item.points.filter(p => p?.number === number);
    const p = matches[0];
    if (matches.length !== 1 || !p || p.noun !== 'PTAX' || !finite(p.pt) || !finite(p.dir)) return;
    if (item.noun === 'VALV' && number === 3) {
      if (p.bore !== null) return;
    } else if (!p.bore || !Number.isFinite(p.bore) || p.bore <= 0) return;
    const dir = vector(p.dir);
    if (Math.abs(dir.length() - 1) > tolerance) return;
    return { at: vector(p.pt), dir: dir.normalize(), bore: p.bore };
  });
  const [a, b, c] = points;
  if (!a || !b || !c || a.dir.dot(b.dir) > -1 + tolerance) return;
  const run = b.at.clone().sub(a.at);
  const length = run.length();
  if (length <= tolerance ? item.noun !== 'OLET' : run.normalize().dot(b.dir) < 1 - tolerance) return;

  // P3 支口向内与 P1/P2 主管轴线求交。支管座的两个主管端口可重合。
  const delta = c.at.clone().sub(a.at);
  const lateral = c.dir.clone().addScaledVector(b.dir, -c.dir.dot(b.dir));
  if (lateral.lengthSq() < tolerance) return;
  const offset = delta.dot(lateral) / lateral.lengthSq();
  if (!(offset > tolerance)) return;
  const center = c.at.clone().addScaledVector(c.dir, -offset);
  const station = center.clone().sub(a.at).dot(b.dir);
  const axisPoint = a.at.clone().addScaledVector(b.dir, station);
  if (station < -tolerance || station > length + tolerance || axisPoint.distanceTo(center) > tolerance) return;

  const port: Vec3 = c.at.clone().applyMatrix4(transform).toArray();
  const intersection: Vec3 = axisPoint.applyMatrix4(transform).toArray();
  if (!finite(port) || !finite(intersection)) return;
  return { port, intersection, axis: b.dir, radial: c.dir, bore: c.bore, transform, length, station };
}

function resolvePort(branch: string, item: ElementPtsetItem): BranchPort | undefined {
  const resolved = axes(item);
  if (!resolved || !resolved.bore) return;
  const { port, intersection, axis, radial, bore } = resolved;
  const component = toRefnoKey(item.refno);
  return {
    id: 'branch-port:' + branch + ':' + component,
    type: item.noun === 'TEE' ? '三通' : '支管座',
    component, angleDeg: axis.angleTo(radial) * 180 / Math.PI, port, intersection, bore,
  };
}

export function checkedMembers(branch: string, version: MbdV2SourceVersion, data: ElementPtsetResponse) {
  const v = data?.source_version;
  if (!data || typeof data.refno !== 'string' || data.source !== 'e3d-model' || data.noun !== 'BRAN' || data.unit !== 'mm'
    || toRefnoKey(data.refno) !== branch || !v || !Number.isSafeInteger(v.sesno) || v.sesno < 0
    || v.dbnum !== version.dbnum || v.sesno !== version.sesno || data.dbnum !== v.dbnum
    || !Array.isArray(v.databases) || !version.databases?.length || !Array.isArray(data.members)) {
    throw new Error('无法核实支管及目录点集版本，请刷新标注后重试');
  }
  const versions = new Map(v.databases.map(d => [d.dbnum, d]));
  if (new Set(version.databases.map(d => d.dbnum)).size !== version.databases.length
    || versions.size !== v.databases.length || versions.size !== version.databases.length
    || versions.get(v.dbnum)?.sesno !== v.sesno || version.databases.some(d => {
    const actual = versions.get(d.dbnum);
    return !actual || actual.sesno !== d.sesno || actual.db_type !== d.db_type;
  })) throw new Error('目录点集与标注的依赖库版本不一致');
  return data.members;
}

export function branchPorts(branch: string, version: MbdV2SourceVersion, data: ElementPtsetResponse) {
  const members = checkedMembers(branch, version, data);
  const candidates = members.filter(m => m?.noun === 'TEE' || m?.noun === 'OLET');
  const components = new Set<string>();
  const ports: BranchPort[] = [];
  for (const item of candidates) {
    if (typeof item.refno !== 'string') continue;
    const key = toRefnoKey(item.refno);
    if (components.has(key)) throw new Error('支口构件编号重复，无法确认归属');
    components.add(key);
    if (item.dbnum !== version.dbnum || !/^\d+_\d+$/.test(key)) continue;
    const result = resolvePort(branch, item);
    if (result) ports.push(result);
  }
  return { ports, skipped: candidates.length - ports.length };
}

export const portLabel = (p: BranchPort) => p.type + ' P3 · ' + Number(p.angleDeg.toFixed(2)) + '°';

export function portDimension(p: BranchPort): ExternalDimensionRecord {
  const metres = (v: Vec3): Vec3 => [v[0] / 1000, v[1] / 1000, v[2] / 1000];
  const target = metres(p.port);
  const text = portLabel(p);
  return {
    id: p.id, source: 'branch-port', modelRefs: [p.component], sourceLabel: p.component + ' ' + text,
    role: 'external-reference', category: 'annotation',
    layout: {
      id: p.id, role: 'external-reference', labelPinned: false, formattedLabel: text,
      lines: [{ from: metres(p.intersection), to: target, part: 'dimension' }],
      arrowLines: [], labelAnchor: target,
      tag: { style: 'card', target, subject: p.component, dot: true, lines: [{ text }, { text: p.component }] },
    },
  };
}

export type ValveDirection = Readonly<{
  id: string;
  component: string;
  origin: Vec3;
  p3: Vec3;
  direction: Vec3;
}>;

/** 只标注直通阀的目录 P3 轴。不能据此确定手轮包络或开关状态。 */
export function valveDirections(branch: string, version: MbdV2SourceVersion, data: ElementPtsetResponse) {
  const members = checkedMembers(branch, version, data);
  const candidates = members.filter(item => item?.noun === 'VALV');
  const seen = new Set<string>();
  const directions: ValveDirection[] = [];
  for (const valve of candidates) {
    if (valve.dbnum !== version.dbnum || typeof valve.refno !== 'string') continue;
    const component = toRefnoKey(valve.refno);
    if (!/^\d+_\d+$/.test(component)) continue;
    if (seen.has(component)) throw new Error('阀门构件编号重复，无法确认归属');
    seen.add(component);
    const shape = axes(valve);
    if (!shape || shape.station <= tolerance || shape.station >= shape.length - tolerance
      || Math.abs(shape.axis.dot(shape.radial)) > tolerance) continue;
    const direction: Vec3 = shape.radial.clone().transformDirection(shape.transform).toArray();
    if (!finite(direction)) continue;
    directions.push({
      id: 'valve-p3:' + branch + ':' + component,
      component, origin: shape.intersection, p3: shape.port, direction,
    });
  }
  return { directions, skipped: candidates.length - directions.length };
}

export function valveDimension(v: ValveDirection): ExternalDimensionRecord {
  const target: Vec3 = [v.p3[0] / 1000, v.p3[1] / 1000, v.p3[2] / 1000];
  const label = '阀门 P3 轴向';
  return {
    id: v.id, source: 'branch-port', modelRefs: [v.component], sourceLabel: v.component + ' ' + label,
    role: 'external-reference', category: 'annotation',
    layout: {
      id: v.id, role: 'external-reference', labelPinned: false, formattedLabel: label,
      lines: [], arrowLines: [], labelAnchor: target,
      tag: { style: 'card', target, subject: v.component, dot: true,
        lines: [{ text: label }, { text: v.component }, { text: v.direction.map(n => Number(n.toFixed(4))).join(' / ') }] },
    },
  };
}
