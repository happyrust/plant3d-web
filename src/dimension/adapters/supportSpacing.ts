import { Vector3 } from 'three';

import { checkedMembers, checkedRigidPlacement } from './branchPort';

import type { MbdV2Isoline, MbdV2SourceVersion } from './mbdV2Contract';
import type { ExternalDimensionRecord } from './normalizeExternalDimensions';
import type { Vec3 } from '../kernel/types';
import type { ElementAttributesResponse, ElementPtsetResponse } from '@/api/genModelV1Api';

import { toRefnoKey } from '@/utils/refnoKey';

type ReadAttributes = (refno: string) => Promise<ElementAttributesResponse>;
export type SupportStation = { attachment: string; hanger: string; point: Vec3; along: number };
export type SupportSpan = {
  id: string;
  segment: number;
  start: SupportStation;
  end: SupportStation;
  distanceMm: number;
};

function reference(attrs: ElementAttributesResponse, name: string) {
  const fields = attrs.attributes.filter(a => a.name === name);
  if (fields.length !== 1) return undefined;
  const field = fields[0];
  if (!field) return undefined;
  if (field.is_unset || field.value === '0/0') return null;
  if (typeof field.value !== 'string') return undefined;
  const key = toRefnoKey(field.value);
  return /^\d+_\d+$/.test(key) && key !== '0_0' ? key : undefined;
}

function matches(attrs: ElementAttributesResponse | undefined, key: string, noun: string, version: MbdV2SourceVersion) {
  return attrs?.complete && attrs.noun === noun && toRefnoKey(attrs.refno ?? '') === key
    && attrs.dbnum === version.dbnum && attrs.sesno === version.sesno;
}

async function verifiedHanger(branch: string, key: string, version: MbdV2SourceVersion, read: ReadAttributes) {
  const attachment = await read(key);
  if (!matches(attachment, key, 'ATTA', version) || reference(attachment, 'OWNER') !== branch) return;
  const hanger = reference(attachment, 'CREF');
  if (!hanger) return hanger;
  const linked = await read(hanger);
  return matches(linked, hanger, 'HANG', version) && reference(linked, 'HREF') === key ? hanger : undefined;
}

// MBD 直段轴与 PTSET 位置的舍入位数不同。容差只用于检验点是否在轴线上。
const onAxisMm = 0.05;
export async function supportStations(
  branch: string, version: MbdV2SourceVersion, data: ElementPtsetResponse,
  segments: readonly MbdV2Isoline[], read: ReadAttributes, signal: AbortSignal, includeSingles = true,
) {
  const members = checkedMembers(branch, version, data).filter(item => item?.noun === 'ATTA');
  const attachments = new Map(members.map(item => [toRefnoKey(item.refno), item]));
  if (new Set(segments.map(s => s.index)).size !== segments.length) {
    throw new Error('直段编号重复，无法核实支吊点归属');
  }
  if (attachments.size !== members.length) throw new Error('支管附件编号重复，不能确认支吊点归属');
  const groups: { segment: number; stations: SupportStation[] }[] = [];
  const spans: SupportSpan[] = [];
  let skipped = 0;
  const ownerCount = new Map<string, number>();
  const candidates = segments.map(segment => {
    const keys = segment.members.map(toRefnoKey).filter(k => attachments.has(k));
    for (const k of keys) ownerCount.set(k, (ownerCount.get(k) ?? 0) + 1);
    return { ...segment, keys };
  }).filter(s => s.keys.length >= (includeSingles ? 1 : 2));
  const pending = [...new Set(candidates.flatMap(s => s.keys))];
  const links = new Map<string, string | null | undefined>();
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(3, pending.length) }, async () => {
    while (cursor < pending.length) {
      signal.throwIfAborted();
      const key = pending[cursor++]!;
      try {
        links.set(key, await verifiedHanger(branch, key, version, read));
      } catch {
        signal.throwIfAborted();
        links.set(key, undefined);
      }
    }
  }));
  signal.throwIfAborted();
  for (const { index, axis, keys } of candidates) {
    if (!axis || keys.some(key => links.get(key) === undefined || (links.get(key) && ownerCount.get(key) !== 1))) {
      skipped++;
      continue;
    }
    const start = new Vector3(...axis.from);
    const dir = new Vector3(...axis.to).sub(start);
    const length = dir.length();
    if (!Number.isFinite(length) || length <= onAxisMm) { skipped++; continue; }
    dir.normalize();
    const stations: SupportStation[] = [];
    let invalid = false;
    for (const key of keys) {
      const hanger = links.get(key);
      if (!hanger) continue;
      const item = attachments.get(key)!;
      const transform = checkedRigidPlacement(item.world_transform);
      if (!transform || item.unit !== 'mm' || item.dbnum !== version.dbnum) { invalid = true; break; }
      const pos = new Vector3().setFromMatrixPosition(transform);
      const delta = pos.clone().sub(start);
      const along = delta.dot(dir);
      if (along < -onAxisMm || along > length + onAxisMm || delta.cross(dir).length() > onAxisMm) {
        invalid = true;
        break;
      }
      stations.push({ hanger, attachment: key, point: pos.toArray(), along });
    }
    stations.sort((a, b) => a.along - b.along);
    if (invalid || stations.some((s, i) => i && s.along - stations[i - 1]!.along <= onAxisMm)) {
      skipped++;
      continue;
    }
    if (stations.length) groups.push({ segment: index, stations });
    for (let i = 1; i < stations.length; i++) {
      const a = stations[i - 1]!, b = stations[i]!;
      spans.push({
        id: ['support-span', branch, index, a.attachment, b.attachment].join(':'),
        segment: index, start: a, end: b, distanceMm: new Vector3(...a.point).distanceTo(new Vector3(...b.point)),
      });
    }
  }
  return { groups, spans, skipped };
}

export async function supportSpacings(
  branch: string, version: MbdV2SourceVersion, data: ElementPtsetResponse,
  segments: readonly MbdV2Isoline[], read: ReadAttributes, signal: AbortSignal,
) {
  const { spans, skipped } = await supportStations(branch, version, data, segments, read, signal, false);
  return { spans, skipped };
}

export function spacingDimension(span: SupportSpan): ExternalDimensionRecord {
  const metres = (p: Vec3): Vec3 => [p[0] / 1000, p[1] / 1000, p[2] / 1000];
  return {
    id: span.id, source: 'branch-port', modelRefs: [span.start.hanger, span.start.attachment, span.end.hanger, span.end.attachment], sourceLabel: '支吊点中心距 ' + span.start.hanger + ' ↔ ' + span.end.hanger,
    role: 'external-reference', category: 'dimension',
    layout: {
      id: span.id, kind: 'linear', role: 'external-reference', labelPinned: true,
      a: metres(span.start.point), b: metres(span.end.point),
      placement: { offsetM: 0.25, labelT: 0.5, side: 1 },
    },
  };
}
