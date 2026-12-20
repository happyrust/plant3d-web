import { refText, validRef, type Feature, type Point } from '@/api/supportSpatial';

const reasons: Record<string, string> = {
  off_center_clamp: '夹点偏离轴线超过 1 mm',
  positive_gap: '存在正间隙，仅为近邻',
  endpoint_fallback: '未找到连接节点，使用型钢端点',
  ambiguous_end: '无法唯一确定安装端',
  outer_contour_only: '板中心仅按外轮廓计算',
  geometry_incomplete: '网格或开孔不完整',
  arm_fallback: '采用横臂自由端代替圆板',
  index_incomplete: '空间索引不完整',
  ambiguous_projection: '支撑点投影归属不唯一',
  ambiguous_segment: '有多个管段通过夹点',
  unverified_fit: '夹持配合缺少尺寸依据',
  inferred_axis: '采用局部轴推断夹向',
  diameter_mismatch: '网格估算开口与外径有差异',
  insufficient_overlap: '夹持范围超出管段',
  link_mismatch: '与吊架引用不一致',
  unverified_attachment: '附件归属尚未验证',
  off_axis_attachment: '附件偏离管段轴线',
  approximate_station: '支撑位置为估算值',
  possible_neighbor: '相邻支架待复核',
  incomplete_neighbors: '可能遗漏更近的支架',
  ambiguous_neighbor: '同一位置有多个邻架',
};
export const numberText = (x: number) => String(Number(x.toFixed(4)));
const xyz = (p: Point) => p.map(numberText).join(', ');
export type Mark = { a: Point; b?: Point; label: string; review: boolean };
export type DisplayRow = {
  kind: 'position' | 'offset' | 'panel' | 'clamp' | 'span';
  title: string;
  summary: string;
  refs: string[];
  marks: Mark[];
  fields: [string, string][];
  reasons: string[];
  review: boolean;
};
export function describe(r: Feature, source: string): DisplayRow {
  const review = r.confidence === 'review';
  let title = '',
    summary = '';
  const refs = [source],
    fields: [string, string][] = [],
    marks: Mark[] = [];
  const field = (k: string, v: string) => fields.push([k, v]);
  const add = (label: string, a: Point, b?: Point, uncertain = review) =>
    marks.push({ label, a, b, review: uncertain });
  const method = (s: string) => (s === 'atta' ? '附件关联' : '型钢与托盘接触核对');
  if ('suppo_type' in r) {
    title = r.suppo_type + ' · ' + refText(r.anchor_refno);
    refs.push(r.anchor_refno);
    summary = xyz(r.anchor_point);
    field(
      '取点依据',
      (
        { 'disc.center': '圆板中心', 'beam.free_end': '横臂自由端', 'box.start': '方钢起端' } as Record<
          string,
          string
        >
      )[r.anchor_kind] || r.anchor_kind,
    );
    if (r.distances) {
      for (const [i, k] of (['x', 'y', 'z'] as const).entries()) {
        const hit = r.distances[k];
        if (!hit) {
          field(k.toUpperCase() + ' 轴', '未命中');
          continue;
        }
        const axis = (hit.direction[i]! < 0 ? '−' : '+') + k.toUpperCase();
        const label = axis + ' ' + numberText(hit.distance_mm) + ' mm';
        const check = hit.confidence === 'review';
        field(label, hit.noun + ' ' + refText(hit.refno) + (check ? ' · 待复核' : ''));
        field(axis + ' 交点', xyz(hit.hit_point));
        refs.push(hit.refno);
        add(label, r.anchor_point, hit.hit_point, check);
      }
    }
    if (!marks.length) add(r.suppo_type + ' 定位点', r.anchor_point);
  } else if ('panel_refno' in r) {
    refs.push(r.panel_refno, r.section_refno);
    title = r.name || refText(r.panel_refno);
    field('埋板', refText(r.panel_refno));
    field('型钢', refText(r.section_refno));
    field('识别依据', r.identification === 'civil_frame' ? '土建框架' : '埋件属性');
    field('板中心', xyz(r.panel_center));
    field('表面间隙', numberText(r.contact_distance_mm) + ' mm');
    field('相交', r.intersects ? '是' : '否');
    if ('vector' in r) {
      summary = 'Δ ' + xyz(r.vector);
      field('取点依据', r.anchor_kind + ' · ' + refText(r.anchor_refno));
      field('生根点', xyz(r.anchor_point));
      const p: Point = [...r.anchor_point];
      for (const [i, v] of r.vector.entries()) {
        const a: Point = [...p];
        p[i] = r.panel_center[i]!;
        if (Math.abs(v) > 1e-6) add('XYZ'[i] + ' ' + numberText(v) + ' mm', a, [...p]);
      }
      if (!marks.length) add('偏移 0 mm', r.panel_center);
    } else {
      summary = '间隙 ' + numberText(r.contact_distance_mm) + ' mm';
      add('板中心', r.panel_center);
      if (r.contact_point) {
        field('板面测点', xyz(r.contact_point));
        add(r.contact_distance_mm > 0 ? '板面近点' : '接触位置', r.contact_point);
      }
    }
  } else if ('segment_refno' in r) {
    title = (r.implicit ? '隐式直段' : '显式管件') + ' · ' + refText(r.component_refno);
    summary = '轴线偏差 ' + numberText(r.distance_mm) + ' mm';
    refs.push(r.bran_refno, ...r.segment_refno.split('~').filter(validRef));
    field('所属 BRAN', refText(r.bran_refno));
    field('实际管段', refText(r.segment_refno));
    field(r.implicit ? '起始构件' : '管件', refText(r.component_refno));
    field('夹点 P0', xyz(r.clamp_point));
    field('轴线上对应点', xyz(r.axis_point));
    if (r.fit) {
      field(
        '管外径 / 估计开口',
        numberText(r.fit.outside_diameter_mm) + ' / ' + numberText(r.fit.opening_mm) + ' mm',
      );
      field('轴向覆盖', r.fit.axial_overlap ? '覆盖' : '不足');
      add('夹持段', r.fit.segment_start, r.fit.segment_end);
    }
    add('P0 · ' + summary, r.clamp_point);
  } else {
    title = 'BRAN ' + refText(r.bran_refno);
    refs.push(r.bran_refno);
    summary =
      '左 ' +
      (r.left ? numberText(r.left.distance_mm) + ' mm' : '—') +
      '　右 ' +
      (r.right ? numberText(r.right.distance_mm) + ' mm' : '—');
    field('支撑点', xyz(r.support_point));
    field('关联依据', method(r.match_method));
    if (r.gap_mm != null) field('间隙', numberText(r.gap_mm) + ' mm');
    for (const [n, k] of [
      [r.left, '左'],
      [r.right, '右'],
    ] as const) {
      field(
        k + '邻架',
        n ? refText(n.support_refno) + (n.confidence === 'review' ? ' · 待复核' : '') : '无可用邻架',
      );
      if (n) {
        field(
          k + '侧依据',
          method(n.match_method) + (n.gap_mm == null ? '' : ' · ' + numberText(n.gap_mm) + ' mm'),
        );
        refs.push(n.support_refno);
        add(k + ' ' + numberText(n.distance_mm) + ' mm', r.support_point, n.point, n.confidence === 'review');
      }
    }
    if (!marks.length) add('支撑点', r.support_point);
  }
  const kind =
    'suppo_type' in r
      ? 'position'
      : 'vector' in r
        ? 'offset'
        : 'panel_refno' in r
          ? 'panel'
          : 'segment_refno' in r
            ? 'clamp'
            : 'span';
  return {
    kind,
    title,
    summary,
    marks,
    fields,
    refs: [...new Set(refs)],
    review,
    reasons: r.reason_codes.map((c) => reasons[c] || c),
  };
}
