import type { SelectedVersionPin } from '@/composables/useSelectionStore';
import type { ModelVersionAttributes } from '@/model-source/ports';
import type { ModelUnitCompareSide, ModelUnitVersionCompareRuntimeState } from '@/utils/modelUnitVersionCompare';
import type { BrowseFrameDetail } from '@/viewer/modelUnitCompareController';

import { modelVersionAttributesToUiAttr } from '@/model-source';
import { toRefnoKey } from '@/utils/refnoKey';

function versionPin(
  refno: string,
  identity: { dbnum: number; unitRefno: string; sesno: number; label: string; manifestRevision?: string },
  read: (signal?: AbortSignal) => Promise<ModelVersionAttributes>,
): SelectedVersionPin {
  return {
    ...identity,
    load: async (signal) => {
      const result = await read(signal);
      if (result.exists && result.sesno !== identity.sesno) throw new Error('返回的属性会话与所选版本不符');
      return modelVersionAttributesToUiAttr(refno, result.exists ? result : { ...result, sesno: identity.sesno });
    },
  };
}

/** 先按所选侧查归属，再找仅一侧存在的构件。改挂的构件在两侧可能分属不同单元。 */
export function compareSelection(
  state: ModelUnitVersionCompareRuntimeState,
  refno: string,
  preferred: ModelUnitCompareSide = state.activeSide,
): SelectedVersionPin | null {
  const { detail } = state;
  const { attributesAt, dbnum } = detail;
  if (state.status !== 'ready' || !attributesAt) return null;
  const units = detail.units?.length ? detail.units : [detail];
  const other = preferred === 'before' ? 'after' : 'before';
  for (const side of [preferred, other] as const) {
    const unit = units.find((item) => item[side].version.impactKind !== 'tombstone'
      && (toRefnoKey(item.unitRefno) === refno || item[side].entries.has(refno)
        || item[side].refnos.some((id) => toRefnoKey(id) === refno)));
    if (unit) {
      const label = side === 'before' ? 'A' : 'B';
      return versionPin(refno, { dbnum, unitRefno: toRefnoKey(unit.unitRefno), sesno: unit[side].sesno, label, manifestRevision: detail.manifestRevision },
        (signal) => attributesAt(side, refno, signal));
    }
  }
  return null;
}

/** 只接受已经装入视口的帧。游标正在请求的新会话还没有替换旧几何。 */
export function browseSelection(frame: BrowseFrameDetail, refno: string, previousUnit?: string): SelectedVersionPin | null {
  const { attributesAt, dbnum, sesno } = frame;
  if (!attributesAt) return null;
  const unit = frame.units.find((item) => toRefnoKey(item.unitRefno) === refno || item.entries.has(refno));
  // 先前选中的构件可能在这一版没有几何。仍按这一版读属性，由数据源区分不存在和无几何。
  const unitRefno = frame.memberUnits ? frame.memberUnits.get(refno) : unit?.unitRefno ?? previousUnit;
  if (!unitRefno) return null;
  return versionPin(refno, { dbnum, unitRefno: toRefnoKey(unitRefno), sesno, label: '浏览', manifestRevision: frame.manifestRevision },
    (signal) => attributesAt(refno, signal));
}
