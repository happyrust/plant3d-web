import { ref, shallowRef } from 'vue';

import { toRefnoKey } from '@/utils/refnoKey';

/** 只在当前场景有效的核对结果，不随测量快照存储。 */
export const measurementSceneRevision = ref(0);
export const spatialComputeMissingRefnos = shallowRef<ReadonlySet<string>>(new Set());

export function resetMeasurementScene(): void {
  spatialComputeMissingRefnos.value = new Set();
  measurementSceneRevision.value += 1;
}

export function extractRefnosFromToken(raw: string | null | undefined): string[] {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('o:')) {
    const parts = trimmed.split(':');
    const mid = toRefnoKey(String(parts[1] ?? '').replace(/^=/, ''));
    return /^\d+_\d+$/.test(mid) ? [mid] : [];
  }
  const tokens = trimmed.includes('~') ? trimmed.split('~') : [trimmed];
  const out: string[] = [];
  for (const token of tokens) {
    const key = toRefnoKey(token.trim().replace(/^=/, ''));
    if (/^\d+_\d+$/.test(key) && !out.includes(key)) {
      out.push(key);
    }
  }
  return out;
}

export function isSpatialComputeRefnoMissing(refno: string | null | undefined): boolean {
  const keys = extractRefnosFromToken(refno);
  return keys.some(key => spatialComputeMissingRefnos.value.has(key));
}
