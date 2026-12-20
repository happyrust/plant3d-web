import type { MeasurementPoint, MeasurementRecord, XeokitMeasurementRecord } from '@/composables/useToolStore';

/** 距离及其分量共用所有测点。没有构件身份的自由点不附加显隐条件。 */
export function measurementModelRefs(record: MeasurementRecord | XeokitMeasurementRecord): string[] {
  const refs = new Set<string>();
  const point = (p: MeasurementPoint) => {
    if (p.sourceInfo?.refno) refs.add(p.sourceInfo.refno);
    if (p.entityId) refs.add(p.entityId);
    const candidate = p.sourceInfo?.candidateId;
    if (candidate?.startsWith('mesh:o:')) refs.add(candidate.slice(5));
  };
  if ('point' in record) point(record.point);
  else {
    point(record.origin);
    point(record.target);
    if ('corner' in record) point(record.corner);
  }
  for (const endpoint of [record.provenance?.source, record.provenance?.target]) {
    if (endpoint?.refno) refs.add(endpoint.refno);
    if (endpoint?.entityId) refs.add(endpoint.entityId);
  }
  return [...refs];
}
