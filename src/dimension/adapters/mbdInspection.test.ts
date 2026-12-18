import { describe, expect, it } from 'vitest';

import { ExternalDimensionRegistry } from '../services/externalDimensionRegistry';
import { filterRows, inspectionRows, segmentsOf } from '../ui/inspectionRows';

import { inspectionLayouts, formatMeasurementPoint, inspectMbdPrimitive, inspectionPlaneForChain } from './mbdInspection';
import { mbdV2ToExternalRecords } from './mbdV2ExternalAnnotations';

import type { MbdV2LinearDim, MbdV2PipeData } from './mbdV2Contract';

const dim: MbdV2LinearDim = {
  id: 'd0', kind: 'linear_dim', text: '150', function: '二级尺寸', object_refno: '9_4',
  start: [0, 50, 2], end: [150, 50, 2], label_anchor: [75, 50, 2], text_up: [0, 1, 0],
  chain_id: 'chain', chain_seq: 0, arrow_lines: [], node_refnos: ['9_3'],
  extension_lines: [{ from: [0, 0, 2], to: [0, 50, 2] }, { from: [150, 0, 2], to: [150, 50, 2] }],
};
const data: MbdV2PipeData = {
  version: 'v2', input_refno: '9_3', branch_refno: '9_3', subject: { refno: '9_3', noun: 'STRU' },
  annotation_type: 'em4_supp', issues: [], meta: { notes: [], geometry_space: 'design_m' },
  primitives: [dim],
};
const entry = mbdV2ToExternalRecords(data).records[0]!;
const first = { ...entry, mbdSubjectRefno: '9_3' };
const second = { ...first, id: 'd1', chainSeq: 1 };
const other = { ...first, id: 'd2', mbdSubjectRefno: '9_8' };

describe('对象尺寸核对', () => {
  it('取两条延长线的测点，坐标变换含平移，法向量不受平移影响', () => {
    const info = inspectMbdPrimitive('em4_supp', dim, ([x,y,z]) => [1+x/1000,2+y/1000,z/1000]);
    expect(formatMeasurementPoint(info.points![0])).toBe('1000 / 2000 / 2');
    expect(formatMeasurementPoint(info.points![1])).toBe('1150 / 2000 / 2');
    expect(info.plane?.normal).toEqual([0, 0, 1]);
    expect(info.nodes).toEqual(['9_3','9_4']);
  });
  it('无方向且无延长线不凭空补测点或平面', () => {
    const result = inspectMbdPrimitive('civil', { ...dim, text_up: undefined, extension_lines: [] }, v => v);
    expect(result.points).toBeUndefined();
    expect(result.plane).toBeUndefined();
    expect(inspectMbdPrimitive('em9_inst_supp', { ...dim, text_up: undefined }, v => v).plane).toBeDefined();
  });
  it('按主体检索与排序，保持原始读数，不把其他支架同号链合并', () => {
    const rows = inspectionRows([other, second, first]);
    const visible = filterRows(rows, '9_3', '二级尺寸', '=9/4');
    expect(visible.map(r => r.value)).toEqual(['150', '150']);
    expect(segmentsOf(rows, visible[0]).map(r => r.record.id)).toEqual(['d0','d1']);
    expect(filterRows(rows, '9_3', '一级尺寸', '150')).toEqual([]);
  });
  it('正视短段时整个长链仍在取景范围内', () => {
    const short = { center: [0,0,0], normal: [0,0,1], radiusM: 0.04 } as const;
    const long = { center: [3,0,0], normal: [0,0,-1], radiusM: 3 } as const;
    const result = inspectionPlaneForChain(short, [short,long]);
    expect(result.center).toEqual([1.5,0,0]);
    expect(result.radiusM).toBeGreaterThanOrEqual(4.5);
    expect(result.normal).toEqual(short.normal);
  });
  it('4 mm 钢板保留出图线位，支架二级尺寸不应用管壁外移', () => {
    const plate: MbdV2LinearDim = {
      ...dim, text: '4', sub_kind: 'small', text_height_mm: 5.55,
      start: [0,0,0], end: [4,0,0], text_up: [0,0,1], label_anchor: [12,0,0],
      extension_lines: [{from:[0,0,31.5],to:[0,0,0]}, {from:[4,0,31.5],to:[4,0,0]}],
    };
    const result=mbdV2ToExternalRecords({ ...data, primitives:[plate],
      meta:{notes:[], geometry_space:'source_mm', cheight_mm:20, source_to_design:
        [0.001,0,0,0,0,0.001,0,0,0,0,0.001,0,0,0,0,1]} });
    const item=result.records[0]!;
    expect(item.layout).toMatchObject({ formattedLabel:'4', labelAnchor:[0.012,0,0] });
    expect('dimension3d' in item.layout && item.layout.dimension3d).toBeFalsy();
    expect(item.mbdInspection?.points).toEqual([[0,0,0.0315],[0.004,0,0.0315]]);
  });
  it('单独查看保留手动隐藏、其他来源，换包自动退出', () => {
    const registry = new ExternalDimensionRegistry();
    const grid = { ...first, id: 'grid', source: 'grid' as const, mbdInspection: undefined };
    registry.replaceAll([first,second,other,grid]);
    const shown = () => registry.snapshot.visibleRecords.map(r => r.id);
    registry.setHidden('d1', true);
    expect(registry.isolateInspection(['d0','d1'])).toBe(true);
    expect(shown()).toEqual(['d0','grid']);
    expect(registry.visibleRecord('d2')).toBeUndefined();
    registry.isolateInspection(null);
    expect(shown()).toEqual(['d0','d2','grid']);
    expect(registry.isolateInspection(['d1'])).toBe(false);
    expect(registry.isolateInspection(['d0', 'd2'])).toBe(false);
    expect(registry.isolateInspection(['grid'])).toBe(false);
    expect(registry.isolateInspection(['d0'])).toBe(true);
    registry.replaceSource('mbd', [{ ...first }, other, second]);
    expect(registry.isInspecting()).toBe(false);
    expect(shown()).toEqual(['d0','d2','grid']);
  });
  it('支架附加长度随主尺寸隐藏，保留附加长度的独立显隐选择', () => {
    const registry = new ExternalDimensionRegistry();
    const note = { ...first, category: 'annotation' as const, id: 'd0:plus', mbdFunction: '调整焊附加长度' };
    registry.replaceAll([first, note]);
    registry.setHidden('d0', true);
    expect(registry.snapshot.hiddenByParentIds.has('d0:plus')).toBe(true);
    expect(registry.snapshot.visibleRecords).toHaveLength(0);
    registry.setHidden('d0', false);
    expect(registry.snapshot.visibleRecords).toHaveLength(2);
    registry.setHidden('d0:plus', true);
    registry.setHiddenMany(['d0', 'd0:plus'], true);
    registry.setHiddenMany(['d0', 'd0:plus'], false);
    expect(registry.snapshot.visibleRecords.map(r => r.id)).toEqual(['d0']);
  });
  it('单独查看时附加长度和主尺寸共用一行，保留原始尺寸值及独立归属', () => {
    const note = { ...first, id: 'd0:plus', mbdFunction: '调整焊附加长度',
      layout: { ...first.layout, formattedLabel: ' +50' } };
    const group = inspectionLayouts([note,first]);
    expect(group).toHaveLength(1);
    expect(group[0]?.layout).toMatchObject({ formattedLabel: '150  +50' });
    expect(first.layout).toMatchObject({ formattedLabel: '150' });
    expect(inspectionLayouts([first])).toEqual([first]);
    expect(inspectionLayouts([{ ...note, mbdSubjectRefno: 'unrelated' }, first])).toHaveLength(2);
  });
});

describe('墙板与仪表安装信息核对', () => {
  const label = (id: string, text: string, fn: string) => ({
    id, kind: 'label' as const, text, object_refno: '9_4', function: fn,
    text_dir: [1,0,0] as const, text_up: [0,0,1] as const,
    text_height_mm: 50, position: [3,2,1] as const,
  });
  it('同一孔在两面按各自的工程读数检索，正视法向不受平移影响', () => {
    const primitives = ['A','B'].flatMap(side => [
      label('9_3:member:9_4:xdis:' + side, side === 'A' ? '2000' : '4000','尺寸标注'),
      label('9_3:member:9_4:ydis:' + side, '1500','尺寸标注'),
    ]);
    const records = mbdV2ToExternalRecords({...data,annotation_type:'civil',primitives}).records;
    const rows = inspectionRows(records.map(r => ({...r,mbdSubjectRefno:'9_3'})));
    expect(filterRows(rows,'9_3','尺寸标注','=9/4','B').map(r => [r.axis,r.value])).toEqual([['X','4000'],['Y','1500']]);
    expect(rows[0]!.record.mbdInspection?.plane?.normal).toEqual([0,-1,0]);
    expect(rows[0]!.record.mbdInspection?.plane?.radiusM).toBeCloseTo(0.2);
  });
  it('允许用 PE 和 Y 查找完整安装坐标', () => {
    const primitives = [label('9_3:support:coord:0:xyz','X 0\nY +403\nPE +1000','坐标信息')];
    const records = mbdV2ToExternalRecords({...data,annotation_type:'em9_inst_supp',primitives}).records;
    const rows = inspectionRows(records.map(r => ({...r,mbdSubjectRefno:'9_3'})));
    expect(filterRows(rows,'9_3','','pe +1000')[0]?.value).toBe(primitives[0]!.text);
    expect(filterRows(rows,'9_3','','Y +403')[0]?.record.mbdInspection?.coordinateGroup).toBe('9_3:support:coord:0');
  });
});
