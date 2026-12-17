import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import {
  CLEARANCE_WALL_PICK_NOUNS,
  formatClearanceToast,
  useComponentToWallClearance,
  type ComponentToWallToolStore,
} from './useComponentToWallClearance';

import type { ToastPayload } from '@/ribbon/toastBus';

import { createClearanceService, surfaceClearanceToRecord } from '@/clearance/services/clearanceService';
import { useClearanceStore } from '@/clearance/stores/useClearanceStore';
import {
  beyondMaxDistanceResponse,
  boxToStraightWallResponse,
  elboToCurvedWallResponse,
  intersectingResponse,
  pipeInWallOpeningResponse,
  sectionTouchingPaneResponse,
  tubePastPaneCornerResponse,
} from '@/clearance/testing/surfaceClearanceFixtures';

const AT = new Date('2026-09-17T12:00:00.000Z');

function fakeToolStore() {
  const toolMode = ref('none');
  const pickRefnoCallback = ref<((refnos: string[]) => void) | null>(null);
  let cancelCb: (() => void) | undefined;
  const store: ComponentToWallToolStore = {
    toolMode,
    pickRefnoCallback,
    pickedRefnos: ref<string[]>([]),
    startPickRefno: vi.fn((_nouns, onConfirm, onCancel) => {
      pickRefnoCallback.value = onConfirm ?? null;
      cancelCb = onCancel;
      toolMode.value = 'pick_refno';
    }),
    cancelPickRefno: vi.fn(() => {
      toolMode.value = 'none';
      cancelCb?.();
    }),
  };
  return {
    store,
    toolMode,
    /** 模拟用户点墙 + Enter：与 useToolStore.confirmPickRefno 同序——先回 none，再回调。 */
    confirm(refnos: string[]) {
      toolMode.value = 'none';
      pickRefnoCallback.value?.(refnos);
    },
  };
}

function setup(responses: unknown[]) {
  const queue = [...responses];
  const service = createClearanceService({
    fetchSurfaceClearance: vi.fn(async () => {
      const next = queue.shift();
      if (!next) throw new Error('404 not_found: no_model_mesh');
      return next as never;
    }),
    now: () => AT,
  });
  const toasts: ToastPayload[] = [];
  const records: string[] = [];
  const tool = fakeToolStore();
  const selectedRefno = ref<string | null>('24384/22582');
  const clearanceStore = useClearanceStore();
  const flow = useComponentToWallClearance({
    toolStore: tool.store,
    selectionStore: { selectedRefno },
    clearanceStore,
    service,
    toast: payload => toasts.push(payload),
    onRecord: record => records.push(record.id),
  });
  return { flow, tool, toasts, records, selectedRefno, clearanceStore };
}

async function flush() {
  await new Promise(resolve => setTimeout(resolve, 0));
}

describe('useComponentToWallClearance', () => {
  beforeEach(() => {
    useClearanceStore().clearRecords();
  });

  it('refuses to start without a selected component', () => {
    const { flow, tool, toasts, selectedRefno } = setup([]);
    selectedRefno.value = null;
    expect(flow.start()).toBe(false);
    expect(tool.store.startPickRefno).not.toHaveBeenCalled();
    expect(toasts[0]?.level).toBe('warning');
    expect(flow.picking.value).toBe(false);
  });

  it('enters pick_refno restricted to the wall nouns, computes on confirm and reports the record', async () => {
    const { flow, tool, toasts, records, clearanceStore } = setup([elboToCurvedWallResponse()]);
    expect(flow.start()).toBe(true);
    expect(tool.store.startPickRefno).toHaveBeenCalledWith([...CLEARANCE_WALL_PICK_NOUNS], expect.any(Function), expect.any(Function));
    expect(flow.picking.value).toBe(true);
    expect(flow.sourceRefno.value).toBe('24384_22582');

    tool.confirm(['17496/105912']);
    await flush();
    expect(flow.picking.value).toBe(false);
    expect(flow.sourceRefno.value).toBeNull();
    expect(clearanceStore.records.value.map(record => record.id)).toEqual(['clearance:24384_22582:17496_105912']);
    expect(clearanceStore.activeId.value).toBe('clearance:24384_22582:17496_105912');
    expect(records).toEqual(['clearance:24384_22582:17496_105912']);
    expect(toasts.at(-1)).toEqual({ message: '外表面净距 64.4 mm（墙面外侧），垂直于墙面', level: 'success' });
  });

  it('ignores the source itself among picked refnos, warns when several walls were picked and uses the first other one', async () => {
    const { flow, tool, toasts, clearanceStore } = setup([{
      ...boxToStraightWallResponse(), source: { ...boxToStraightWallResponse().source, refno: '24384/22582' },
    }]);
    flow.start();
    tool.confirm(['24384_22582', '17496_105812', '17496_105912']);
    await flush();
    expect(clearanceStore.records.value).toHaveLength(1);
    expect(clearanceStore.records.value[0]?.inputs.targetRefno).toBe('17496_105812');
    expect(toasts.some(toast => toast.message.includes('只算第一堵 17496_105812'))).toBe(true);
    expect(toasts.at(-1)?.message).toBe('外表面净距 885.3 mm（墙面）');
  });

  it('仅显示当前选墙的有效目标，其他点选接手后不会被旧流程取消', () => {
    const { flow, tool, toasts } = setup([]);
    flow.start();
    expect(toasts).toHaveLength(0);
    tool.store.pickedRefnos.value = ['24384/22582', '17496/105812', '17496/105912'];
    expect(flow.targets.value).toEqual(['17496_105812', '17496_105912']);
    tool.store.startPickRefno(['BRAN'], vi.fn());
    expect(flow.picking.value).toBe(false);
    expect(flow.sourceRefno.value).toBeNull();
    expect(flow.targets.value).toEqual([]);
    flow.cancel();
    expect(tool.store.cancelPickRefno).not.toHaveBeenCalled();
  });

  it('cancel leaves the pick mode and no record; an empty confirm just warns', async () => {
    const { flow, tool, toasts, clearanceStore } = setup([]);
    flow.start();
    flow.cancel();
    expect(tool.store.cancelPickRefno).toHaveBeenCalledTimes(1);
    expect(flow.picking.value).toBe(false);

    flow.start();
    tool.confirm([]);
    await flush();
    expect(clearanceStore.records.value).toHaveLength(0);
    expect(toasts.at(-1)?.message).toContain('未选中墙体');
  });

  it('surfaces service failures as an error toast and returns null', async () => {
    const { flow, toasts, clearanceStore } = setup([]);
    const record = await flow.computeForPair('24384_22582', '17496_105912');
    expect(record).toBeNull();
    expect(clearanceStore.lastError.value).toMatch(/no_model_mesh/);
    expect(toasts.at(-1)?.level).toBe('error');
    expect(await flow.computeForPair('1_2', '1/2')).toBeNull();
    expect(toasts.at(-1)?.message).toContain('构件重复');
  });

  it('formatClearanceToast covers intersecting, empty and sub-10mm results', () => {
    const input = { sourceRefno: '24384_22582', targetRefno: '17496_105912' };
    expect(formatClearanceToast(surfaceClearanceToRecord(intersectingResponse(), input, AT))).toBe('24384_22582 与 17496_105912 相交（净距 0）');
    expect(formatClearanceToast(surfaceClearanceToRecord(beyondMaxDistanceResponse(), input, AT))).toContain('范围内未找到最近点');
    const tiny = elboToCurvedWallResponse({ result: { ...elboToCurvedWallResponse().result!, distance_mm: 6.437, perpendicular: null, target_face: null } });
    expect(formatClearanceToast(surfaceClearanceToRecord(tiny, input, AT))).toBe('外表面净距 6.44 mm');
  });

  it('formatClearanceToast says 洞口 / 垂直于洞壁 when the hit face is a wall opening', () => {
    const input = { sourceRefno: '24384_30001', targetRefno: '17496_105812' };
    expect(formatClearanceToast(surfaceClearanceToRecord(pipeInWallOpeningResponse(), input, AT))).toBe('外表面净距 50.0 mm（洞口），垂直于洞壁');
  });

  it('formatClearanceToast explains contact / edge perpendiculars (gen-model 7bcdd60df method) and keeps ray as before', () => {
    const touching = surfaceClearanceToRecord(sectionTouchingPaneResponse(), { sourceRefno: '24383_68484', targetRefno: '24383_68491' }, AT);
    expect(touching.snapshot?.perpendicular?.method).toBe('contact');
    expect(formatClearanceToast(touching)).toBe('外表面净距 0.00 mm（墙面），与墙面贴合，垂距即净距');

    const pastCorner = surfaceClearanceToRecord(tubePastPaneCornerResponse(), { sourceRefno: '24384_24671', targetRefno: '17496_135244' }, AT);
    expect(pastCorner.snapshot?.perpendicular?.method).toBe('edge');
    expect(formatClearanceToast(pastCorner)).toBe('外表面净距 46.6 mm（墙面），近似垂直于墙面（最近点在棱上）');

    const edgeInOpening = surfaceClearanceToRecord(
      pipeInWallOpeningResponse({ perpendicularMethod: 'edge' }),
      { sourceRefno: '24384_30001', targetRefno: '17496_105812' },
      AT,
    );
    expect(formatClearanceToast(edgeInOpening)).toBe('外表面净距 50.0 mm（洞口），近似垂直于洞壁（最近点在棱上）');

    // 旧服务端没有 method → ray 的老话不变
    const legacy = elboToCurvedWallResponse();
    delete legacy.result!.perpendicular!.method;
    const legacyRecord = surfaceClearanceToRecord(legacy, { sourceRefno: '24384_22582', targetRefno: '17496_105912' }, AT);
    expect(legacyRecord.snapshot?.perpendicular?.method).toBe('ray');
    expect(formatClearanceToast(legacyRecord)).toBe('外表面净距 64.4 mm（墙面外侧），垂直于墙面');
  });

  it('formatClearanceToast 对非墙族目标（柱 / 楼板走 any 口径）用构件措辞，不管柱子叫墙', () => {
    const column = surfaceClearanceToRecord(
      {
        ...tubePastPaneCornerResponse(),
        target: { ...tubePastPaneCornerResponse().target, noun: 'SCTN' },
      },
      { sourceRefno: '24384_24671', targetRefno: '17496_135244', targetKind: 'any' },
      AT,
    );
    expect(column.targetNoun).toBe('SCTN');
    expect(column.snapshot?.perpendicular?.method).toBe('edge');
    expect(formatClearanceToast(column)).toBe('外表面净距 46.6 mm（表面），近似垂直于构件表面（最近点在棱上）');
  });
});
