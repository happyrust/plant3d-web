import { Matrix4, Vector3 } from 'three';

import type { XYZ, Mode } from './envelopes';
import type { ElementPtsetResponse, ElementAttributesResponse } from '@/api/genModelV1Api';

import { genModelV1ElementAttributes, genModelV1ElementPtset } from '@/api/genModelV1Api';
import { valveDirections } from '@/dimension';
import { collectRecordsByAncestor } from '@/model-source/genModelV1/modelRecords';
import { toRefnoKey } from '@/utils/refnoKey';

export function key(text: string) {
  const id = toRefnoKey(text.trim());
  if (!/^[1-9]\d*_[1-9]\d*$/.test(id)) throw new Error('构件编号格式应为 1234/5678');
  return id;
}
function attr(a: ElementAttributesResponse, name: string) {
  const row = a.attributes.filter(f => f.name === name && !f.is_unset);
  return row.length === 1 ? row[0] : undefined;
}
function size(a: ElementAttributesResponse, name: string) {
  const value = attr(a,name)?.value;
  return typeof value === 'number' && value > 0 && Number.isFinite(value) ? value : undefined;
}

export function placement(data: ElementPtsetResponse, a: ElementAttributesResponse, id: string) {
  const v = data.source_version;
  if (!v || data.source !== 'e3d-model' || data.unit !== 'mm' || data.dbnum !== v.dbnum || key(data.refno) !== id
    || !a.complete || a.noun !== data.noun || key(a.refno ?? '') !== id || a.sesno !== v.sesno || a.dbnum !== v.dbnum
    || !v.databases?.some(s => s.dbnum === v.dbnum && s.sesno === v.sesno && s.db_type === 'DESI')) {
    throw new Error('属性与定位点的模型版本不一致');
  }
  const values = data.world_transform;
  const m = new Matrix4().fromArray(values);
  if (values.length !== 16 || !values.every(Number.isFinite) || values[3] || values[7] || values[11] || values[15] !== 1
    || Math.abs(m.determinant() - 1) > 1e-6 || m.clone().extractRotation(m).elements.some((x,i) => i < 12 && Math.abs(x-values[i]!)>1e-6)) {
    throw new Error('构件的设计位置无法核实');
  }
  return { v, m };
}

export async function readBase(id: string, mode: Mode, signal: AbortSignal) {
  const [a, p] = await Promise.all([genModelV1ElementAttributes(id, { signal }), genModelV1ElementPtset({ refno: id }, { signal })]);
  const { m, v } = placement(p, a, id);
  const at = new Vector3().setFromMatrixPosition(m);
  const axis = new Vector3(1,0,0).transformDirection(m);
  const result = { origin: at.toArray(), axis: axis.toArray(), version: v, hint: '构件原点和本地 X 轴。请核对基准面与方向。',
    path: [] as XYZ[], width: undefined as number | undefined, height: undefined as number | undefined,
    length: undefined as number | undefined, travel: undefined as number | undefined, exclude: [] as string[] };
  if (mode === 'wheel' || mode === 'stem' || mode === 'handle') {
    if (p.noun !== 'VALV') throw new Error('请选择具有目录 P3 的直通阀');
    const owner = key(String(attr(a, 'OWNER')?.value ?? ''));
    const branch = await genModelV1ElementPtset({ refno: owner, includeMembers: true }, { signal });
    const sv = branch.source_version;
    if (!sv?.databases || sv.dbnum !== v.dbnum || sv.sesno !== v.sesno
      || v.databases?.some(db => !sv.databases?.some(d => d.db_type === db.db_type && d.dbnum === db.dbnum && d.sesno === db.sesno))) {
      throw new Error('阀门与支管点集版本不一致');
    }
    const valve = valveDirections(owner, { ...sv, databases: sv.databases }, branch).directions.find(k => k.component === id);
    if (!valve) throw new Error('未核实直通阀的目录 P3 轴向，请手动设置试算基准');
    result.origin = [...valve.p3];
    result.axis = [...valve.direction];
    result.width = size(a,'HANDWHEEL_DIAMETER');
    result.travel = size(a,'STROKE');
    result.hint = '已读取 P3 与轴向。P3 为辅助点，请核对实际转轴位置、尺寸和行程。';
  } else if (mode === 'path') {
    const dx=size(a,'XLEN'), dy=size(a,'YLEN'), dz=size(a,'ZLEN');
    if (p.noun !== 'BOX' || !dx || !dy || !dz || Math.abs(valuesZ(m)) < 0.99999) throw new Error('请选择直立的通道 BOX，或直接输入地面路径');
    const along = new Vector3(dx >= dy ? 1 : 0, dx >= dy ? 0 : 1, 0).transformDirection(m);
    at.z -= dz / 2;
    result.path = [-1,1].map(sign => at.clone().addScaledVector(along,sign*Math.max(dx,dy)/2).toArray());
    result.width = Math.min(dx,dy);
    result.height = dz;
    result.hint = '已按 BOX 的局部尺寸和轴向取地面中心线，请核对通道归属。';
  } else {
    if (mode==='lift') result.axis = [0,0,1];
    const front=p.points.filter(p => p.number===80 && p.noun==='PTAX');
    const f=front[0];
    if (mode!=='lift' && front.length===1 && f && !p.unresolved.some(u=>u.number===80)
      && f.pt.every(Number.isFinite) && f.dir.every(Number.isFinite) && Math.abs(new Vector3(...f.dir).length()-1)<1e-6) {
      result.origin = new Vector3(...f.pt).applyMatrix4(m).toArray();
      result.axis = new Vector3(...f.dir).transformDirection(m).toArray();
      result.hint = '已取目录 P80 及朝向，请核对操作面。';
    }
    if (p.noun==='EQUI') {
      const rec=await collectRecordsByAncestor(id,{signal});
      if (rec.pending.length || rec.truncatedRoots.length || Object.keys(rec.errors).length) throw new Error('设备子件读取不全，暂不能自动排除');
      result.exclude = [...new Set(rec.items.map(i=>key(i.refno)).filter(r=>r!==id))];
      if (result.exclude.length>128) throw new Error('设备子件超过 128 个，请按需要拆分随动件试算');
      result.hint += ' 已排除本设备子件，固定件可从排除列表移除。';
    }
  }
  return result;
}
function valuesZ(m: Matrix4) { return m.elements[10]!; }
