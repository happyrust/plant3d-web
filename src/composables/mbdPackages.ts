import type { MbdDiagnosticsSourceSnapshot } from './useMbdDiagnosticsStore';

import { toRefnoKey } from '@/utils/refnoKey';

type PackageStateInput = Pick<MbdDiagnosticsSourceSnapshot, 'deduplicatedInto' | 'loadError' | 'deleted' | 'empty'>
  & Partial<Pick<MbdDiagnosticsSourceSnapshot, 'skipped'>>;

/** 归并输入只保留去向，不能同时计入错误、空包或跳过数。 */
export function mbdSourceState(source: PackageStateInput) {
  if (source.deduplicatedInto?.trim()) return 'deduplicated';
  if (source.loadError?.trim()) return 'rejected';
  if (source.deleted) return 'deleted';
  if (source.empty) return 'empty';
  if (source.skipped?.length) return 'degraded';
  return 'ok';
}

export function mbdSubjectRefno(source: Pick<MbdDiagnosticsSourceSnapshot, 'refno' | 'subject'>): string {
  return toRefnoKey(source.subject?.refno) || source.refno;
}

/** 保留每个输入的去向，同时给面板和同步提示提供按归属对象统计的明细。 */
export function mbdPackages<T extends PackageStateInput>(sources: readonly T[]) {
  const packages: T[] = [];
  const failed: T[] = [];
  const deleted: T[] = [];
  const accepted: T[] = [];
  const empty: T[] = [];
  const merged: T[] = [];
  for (const source of sources) {
    const state = mbdSourceState(source);
    if (state === 'deduplicated') {
      merged.push(source);
      continue;
    }
    packages.push(source);
    if (state === 'rejected') failed.push(source);
    else if (state === 'deleted') deleted.push(source);
    else {
      accepted.push(source);
      if (state === 'empty') empty.push(source);
    }
  }
  return { packages, failed, deleted, accepted, empty, merged };
}
