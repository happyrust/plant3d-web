import { describe, expect, it, vi } from 'vitest';
import { computed, ref } from 'vue';

import { Vector3 } from 'three';

import { createPointerDispatcher } from './pointerDispatcher';

import type { DtxToolsContext } from '../context';
import type { PointerDispatcherDeps } from './pointerDispatcher';

function createDispatcherHarness(mode: string) {
  const pickSurfacePoint = vi.fn(() => ({
    entityId: '2013286656_2647',
    worldPos: new Vector3(1, 2, 3),
    objectId: 'o:2013286656_2647:334',
  }));
  const setObjectsSelected = vi.fn();
  const ensureRefnos = vi.fn();
  const setPickedQueryCenter = vi.fn();
  const setToolMode = vi.fn();

  const ctx = {
    ready: computed(() => true),
    suppressStoreOverlays: false,
    compatViewerRef: ref({
      scene: {
        selectedObjectIds: ['2013286656_1641'],
        ensureRefnos,
        setObjectsSelected,
      },
    }),
    store: {
      toolMode: ref(mode),
      setPickedQueryCenter,
      setToolMode,
    },
    pendingCloudAnchor: ref(null),
    marqueeState: ref({ active: false }),
  } as unknown as DtxToolsContext;

  const deps = {
    picker: {
      pickSurfacePoint,
      pickSurfaceRayHits: vi.fn(() => []),
    },
    cloudFlow: {
      beginMarquee: vi.fn(),
      moveMarquee: vi.fn(),
      endMarquee: vi.fn(),
      canDrawCloudAnnotation: vi.fn(() => false),
      notifyCloudGateBlocked: vi.fn(),
      setPendingCloudAnchor: vi.fn(),
      buildSharedRegionForMembers: vi.fn(() => null),
    },
    pick: {
      handlePointerUp: vi.fn(() => false),
    },
    measure: {
      handlePointerUp: vi.fn(() => false),
    },
    host: {
      hideMarquee: vi.fn(),
    },
  } as unknown as PointerDispatcherDeps;

  const canvas = {} as HTMLCanvasElement;
  const dispatcher = createPointerDispatcher(ctx, deps);
  return {
    dispatcher,
    canvas,
    pickSurfacePoint,
    setObjectsSelected,
    ensureRefnos,
    setPickedQueryCenter,
    setToolMode,
  };
}

function pointerEvent(opts: Partial<PointerEvent> = {}): PointerEvent {
  return {
    button: 0,
    clientX: 378,
    clientY: 300,
    pointerId: 1,
    shiftKey: false,
    ...opts,
  } as PointerEvent;
}

describe('createPointerDispatcher', () => {
  it('ignores click selection in mode === none so ViewerPanel owns single-pass picking', () => {
    const { dispatcher, canvas, pickSurfacePoint, setObjectsSelected, ensureRefnos } =
      createDispatcherHarness('none');

    const down = pointerEvent();
    const up = pointerEvent();
    dispatcher.onCanvasPointerDown(canvas, down);
    dispatcher.onCanvasPointerUp(canvas, up);

    dispatcher.onCanvasPointerDown(canvas, pointerEvent({ shiftKey: true }));
    dispatcher.onCanvasPointerUp(canvas, pointerEvent({ shiftKey: true }));

    expect(pickSurfacePoint).not.toHaveBeenCalled();
    expect(ensureRefnos).not.toHaveBeenCalled();
    expect(setObjectsSelected).not.toHaveBeenCalled();
  });

  it('still picks and applies tool actions in non-none tool modes', () => {
    const { dispatcher, canvas, pickSurfacePoint, setPickedQueryCenter, setToolMode } =
      createDispatcherHarness('pick_query_center');

    const ev = pointerEvent();
    dispatcher.onCanvasPointerDown(canvas, ev);
    dispatcher.onCanvasPointerUp(canvas, ev);

    expect(pickSurfacePoint).toHaveBeenCalledTimes(1);
    expect(setPickedQueryCenter).toHaveBeenCalledWith({
      entityId: '2013286656_2647',
      worldPos: [1, 2, 3],
    });
    expect(setToolMode).toHaveBeenCalledWith('none');
  });
});
