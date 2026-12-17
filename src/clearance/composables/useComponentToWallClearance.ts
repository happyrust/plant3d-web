import { computed, shallowRef, type Ref } from 'vue';

import type { ClearanceService } from '@/clearance/services/clearanceService';
import type { useClearanceStore } from '@/clearance/stores/useClearanceStore';
import type { ToastPayload } from '@/ribbon/toastBus';

import { clearanceFaceLabel, CLEARANCE_WALL_NOUNS, isWallClearanceNoun } from '@/clearance/adapters/clearanceExternalDimensions';
import { normalizeClearanceRefno, type ClearanceRecord } from '@/clearance/domain/clearanceRecord';
import { modelOperationError } from '@/utils/modelOperationError';

/**
 * 「构件 → 墙净距」拾取流（计划 §6.3，Q8 (c) 的主入口）：
 * 源 = 当前选中的构件（`useSelectionStore.selectedRefno`），进入 `pick_refno` 模式只放行墙族，
 * 用户点墙、Enter 确认 → `useClearanceStore.compute` → 记录进 store（外部尺寸源随之画出）。
 * 三维交互本身（点选、Enter / Esc）沿用 `useDtxTools` 对 `pick_refno` 的既有处理，这里只定义边界。
 */

/** CWALL 是 owner，其余四个是 `/nearest-clearance` 的 `wall` 预置组；字面清单在 adapter 的 `CLEARANCE_WALL_NOUNS`（措辞判定共用）。 */
export const CLEARANCE_WALL_PICK_NOUNS: readonly string[] = CLEARANCE_WALL_NOUNS;

export type ComponentToWallToolStore = Readonly<{
  toolMode: Ref<string>;
  pickRefnoCallback: Ref<((refnos: string[]) => void) | null>;
  pickedRefnos: Ref<string[]>;
  startPickRefno(nounFilter: string[], onConfirm?: (refnos: string[]) => void, onCancel?: () => void): void;
  cancelPickRefno(): void;
}>;

export type ComponentToWallSelectionStore = Readonly<{
  selectedRefno: Ref<string | null>;
}>;

export type ComponentToWallClearanceDeps = Readonly<{
  toolStore: ComponentToWallToolStore;
  selectionStore: ComponentToWallSelectionStore;
  clearanceStore: ReturnType<typeof useClearanceStore>;
  /** 测试注入；缺省走 store 的缺省 service（真 API） */
  service?: ClearanceService;
  toast?: (payload: ToastPayload) => void;
  /** 算成一条记录后的回调（ViewerPanel 用来飞到两点） */
  onRecord?: (record: ClearanceRecord) => void;
}>;

/**
 * 垂距那半句按 `perpendicular.method` 分三种（gen-model `7bcdd60df`）：`ray` 照旧「垂直于墙面 / 洞壁」；
 * `contact` 贴合——垂距就是净距本身（0 mm 坐在板上的型钢那类）；`edge` 最近点在墙的棱 / 角上、射线落空，
 * 两点连线偏面法向不到 1%，取连线当垂距——「近似垂直」，把来历说出来免得用户当成正对墙面打出来的。
 */
function perpendicularClause(record: ClearanceRecord): string {
  const perpendicular = record.snapshot?.perpendicular;
  if (!perpendicular) return '';
  // 「墙」只是目标族之一：`any` 口径下柱 / 楼板也带垂距，措辞跟着目标走，别管柱子叫墙。
  const isWall = isWallClearanceNoun(record.targetNoun);
  const surface = record.snapshot!.targetFace?.kind === 'opening' ? '洞壁' : isWall ? '墙面' : '构件表面';
  switch (perpendicular.method) {
    case 'contact':
      return `，与${surface}贴合，垂距即净距`;
    case 'edge':
      return `，近似垂直于${surface}（最近点在棱上）`;
    default:
      return `，垂直于${surface}`;
  }
}

export function formatClearanceToast(record: ClearanceRecord): string {
  const snapshot = record.snapshot;
  if (!snapshot) return `${record.inputs.sourceRefno} → ${record.inputs.targetRefno}：范围内未找到最近点`;
  if (snapshot.intersects) return `${record.inputs.sourceRefno} 与 ${record.inputs.targetRefno} 相交（净距 0）`;
  const mm = snapshot.distanceM * 1000;
  const distance = mm < 10 ? mm.toFixed(2) : mm.toFixed(1);
  const face = clearanceFaceLabel(snapshot.targetFace?.kind, record.targetNoun);
  return `外表面净距 ${distance} mm${face ? `（${face}）` : ''}${perpendicularClause(record)}`;
}

export function useComponentToWallClearance(deps: ComponentToWallClearanceDeps) {
  const { toolStore, selectionStore, clearanceStore } = deps;
  const toast = deps.toast ?? ((payload: ToastPayload) => {
    if (payload.level === 'error') console.error('[clearance]', payload.message);
  });
  /** 本会话发起的拾取才算「在拾取」——别的功能也用 `pick_refno`。 */
  const session = shallowRef<{ source: string; confirm: (refnos: string[]) => void } | null>(null);
  const picking = computed(() => toolStore.toolMode.value === 'pick_refno' && !!session.value
    && toolStore.pickRefnoCallback.value === session.value.confirm);
  const sourceRefno = computed(() => picking.value ? session.value!.source : null);

  function wallTargets(refnos: string[], source: string) {
    return refnos.map(normalizeClearanceRefno).filter(target => target && target !== source);
  }
  const targets = computed(() => sourceRefno.value ? wallTargets(toolStore.pickedRefnos.value, sourceRefno.value) : []);

  async function computeForPair(source: string, target: string, targetKind: 'wall' | 'any' = 'wall'): Promise<ClearanceRecord | null> {
    const sourceKey = normalizeClearanceRefno(source);
    const targetKey = normalizeClearanceRefno(target);
    if (!sourceKey || !targetKey) {
      toast({ message: '缺少构件编号，无法计算净距', level: 'warning' });
      return null;
    }
    if (sourceKey === targetKey) {
      toast({ message: '构件重复，请另选一面墙', level: 'warning' });
      return null;
    }
    const record = await clearanceStore.compute(
      { sourceRefno: sourceKey, targetRefno: targetKey, targetKind },
      { service: deps.service },
    );
    if (!record) {
      toast({ message: `净距计算失败：${modelOperationError(clearanceStore.lastError.value, '请检查所选构件')}`, level: 'error' });
      return null;
    }
    toast({ message: formatClearanceToast(record), level: record.snapshot ? 'success' : 'warning' });
    deps.onRecord?.(record);
    return record;
  }

  function finishPick() {
    session.value = null;
  }

  /**
   * 进入「点墙」模式。返回 false 表示没进去（没选中构件）。
   * 用户多选了几堵墙只算第一堵——一期一对（Q7）。
   */
  function start(): boolean {
    const selected = selectionStore.selectedRefno.value;
    const source = selected ? normalizeClearanceRefno(selected) : '';
    if (!source) {
      toast({ message: '请先在模型树或视图中选择源构件。', level: 'warning' });
      return false;
    }
    const confirm = (refnos: string[]) => {
      const walls = wallTargets(refnos, source);
      const target = walls[0];
      finishPick();
      if (!target) {
        toast({ message: '未选中墙体，请重新选择', level: 'warning' });
        return;
      }
      if (walls.length > 1) {
        toast({ message: '点了 ' + walls.length + ' 堵墙，只算第一堵 ' + target, level: 'info' });
      }
      void computeForPair(source, target, 'wall');
    };
    session.value = { source, confirm };
    toolStore.startPickRefno([...CLEARANCE_WALL_PICK_NOUNS], confirm, finishPick);
    return true;
  }

  function cancel() {
    if (!picking.value) return;
    toolStore.cancelPickRefno();
    finishPick();
  }

  return {
    sourceRefno,
    targets,
    picking,
    start,
    cancel,
    computeForPair,
  };
}
