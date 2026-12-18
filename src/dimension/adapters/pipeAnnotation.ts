import type { MbdPrimitive } from './mbdV2Contract';

export type PipeInfo = Readonly<{
  kind: string;
  group?: string;
  component?: string;
  auxiliary?: boolean;
}>;

type FlowLine = Extract<MbdPrimitive, { kind: 'aid_line' }>;

function flowGroups(lines: FlowLine[], result: Map<string, PipeInfo>) {
  const lookup = new Map(lines.map(line => [line.id, line]));
  const point = (v: readonly number[]) => v.join(',');
  const ordered = lines.slice().sort((a, b) => Number(a.id.split(':').at(-1)) - Number(b.id.split(':').at(-1)));
  for (const shaft of ordered) {
    if (result.get(shaft.id)?.group) continue;
    const prefix = shaft.id.slice(0, shaft.id.lastIndexOf(':') + 1);
    const n = Number(shaft.id.slice(prefix.length));
    const pair = (i: number, at: readonly number[]) => {
      const a = lookup.get(prefix + i), b = lookup.get(prefix + (i + 1));
      if (!a || !b || point(a.start) !== point(at) || point(b.start) !== point(at)
        || point(a.end) === point(b.end)) return [];
      return [a, b];
    };
    const head = pair(n + 1, shaft.end);
    if (head.length !== 2 || point(shaft.start) === point(shaft.end)) continue;
    const tail = pair(n + 3, shaft.start);
    for (const line of [shaft, ...head, ...tail]) {
      result.set(line.id, { kind: '流向', group: shaft.id, auxiliary: line !== shaft });
    }
  }
}

/** 只在单个标注包内解析求解器声明的直段与构件身份。 */
export function pipeAnnotations(primitives: readonly MbdPrimitive[]) {
  const result = new Map<string, PipeInfo>();
  const flow: FlowLine[] = [];
  for (const p of primitives) {
    const id = p.id;
    const segment = id.match(/^(.*:isoline:(\d+)):(.+)$/);
    const prefix = segment && (p.isoline_idx === undefined || Number(segment[2]) === p.isoline_idx)
      ? segment[1] : undefined;
    const part = prefix ? segment![3]! : '';
    const weld = /^weld:(mark|number):(.+)$/.exec(part);
    const slope = /^slope:(mark|rise|base):(.+)$/.exec(part);
    const component = p.object_refno;
    let kind = '';
    let group: string | undefined;
    let auxiliary = false;
    if (p.kind === 'angle_dim') {
      kind = p.sub_kind === 'rotation' ? '绕轴转角' : p.sub_kind === 'tilt' ? '管轴倾角' : '安装角';
    } else if (p.kind === 'weld_mark' || (weld?.[1] === 'number' && p.kind === 'label')) {
      kind = p.kind === 'label' ? '焊口号' : p.weld_type === 'field' ? '现场焊' : '焊点';
      if (weld) group = prefix + ':weld:' + weld[2];
    } else if (p.kind === 'slope_mark' || (slope && p.kind === 'aid_line')) {
      kind = '坡度';
      if (slope) group = prefix + ':slope:' + slope[2];
      auxiliary = p.kind === 'aid_line';
    } else if (part.startsWith('skew:') && (p.kind === 'aid_text' || p.kind === 'aid_line')) {
      kind = '斜管分量';
      group = prefix + ':skew';
      auxiliary = p.kind === 'aid_line';
    } else if (p.kind === 'aid_line' && p.function === '流向') {
      kind = '流向';
      if (/^flow:\d+$/.test(part)) flow.push(p);
    } else if (p.kind === 'label') {
      if (p.function === '弯头信息' || part.startsWith('tag:elbo:')) kind = '弯头';
      else if (p.function === '弯管信息' || part.startsWith('tag:bend:')) kind = '弯管';
      else kind = p.function || '标牌';
    } else if (p.kind === 'linear_dim') {
      kind = '长度';
    }
    if (kind) result.set(id, { kind, group, component, auxiliary });
  }
  flowGroups(flow, result);
  return result;
}
