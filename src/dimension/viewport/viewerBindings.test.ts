import { describe, expect, it, vi } from 'vitest';

import { Matrix4, PerspectiveCamera } from 'three';

import { createDimensionViewerBindings } from './viewerBindings';

import { present } from '@/testing/present';

function createEventTargetCanvas() {
  const listeners = new Map<string, EventListener>();
  const canvas = {
    addEventListener: vi.fn((type: string, listener: EventListener) => {
      listeners.set(type, listener);
    }),
    removeEventListener: vi.fn((type: string) => {
      listeners.delete(type);
    }),
  } as unknown as HTMLCanvasElement;
  return { canvas, listeners };
}

describe('createDimensionViewerBindings', () => {
  it('does not attach anything while the development flag is disabled', () => {
    const { canvas } = createEventTargetCanvas();

    const bindings = createDimensionViewerBindings({
      enabled: false,
      mainCanvas: canvas,
      viewport: { setProjector: vi.fn(), setDesignToWorld: vi.fn() },
      pointer: {
        pointerDown: vi.fn(),
        pointerMove: vi.fn(),
        pointerUp: vi.fn(),
        pointerCancel: vi.fn(),
      },
      getCamera: () => null,
      getDesignToWorld: () => new Matrix4(),
      getSize: () => ({ widthCssPx: 400, heightCssPx: 300, dpr: 2 }),
    });

    expect(bindings).toBeNull();
    expect(canvas.addEventListener).not.toHaveBeenCalled();
  });

  it('syncs a CSS-pixel projector and routes consumed pointer events first', () => {
    const { canvas, listeners } = createEventTargetCanvas();
    const camera = new PerspectiveCamera(60, 4 / 3, 0.1, 100);
    camera.position.set(0, 0, 10);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    const setProjector = vi.fn();
    const setDesignToWorld = vi.fn();
    const pointerDown = vi.fn(() => ({
      consumed: true as const,
      requestRender: true as const,
    }));
    const onView = vi.fn();
    const cancelPendingClick = vi.fn();
    const bindings = createDimensionViewerBindings({
      enabled: true,
      mainCanvas: canvas,
      viewport: { setProjector, setDesignToWorld },
      pointer: {
        pointerDown,
        cancelPendingClick,
        pointerMove: vi.fn(() => ({ consumed: false as const })),
        pointerUp: vi.fn(() => ({ consumed: false as const })),
        pointerCancel: vi.fn(() => ({ consumed: false as const })),
      },
      getCamera: () => camera,
      getDesignToWorld: () => new Matrix4(),
      getSize: () => ({ widthCssPx: 400, heightCssPx: 300, dpr: 2 }),
      onView,
    });

    bindings?.syncProjector();
    expect(onView).toHaveBeenCalledTimes(1);
    const forward = present(onView.mock.calls[0], 'view forward')[0] as readonly number[];
    expect(forward).toHaveLength(3);
    expect(forward.every(component => Number.isFinite(component))).toBe(true);

    const projector = present(
      setProjector.mock.calls[0],
      'setProjector call',
    )[0];
    expect(projector.widthCssPx).toBe(400);
    expect(projector.heightCssPx).toBe(300);
    expect(projector.dpr).toBe(2);
    expect(projector.project([0, 0, 0])).toMatchObject({ x: 200, y: 150 });
    expect(setDesignToWorld).toHaveBeenCalledTimes(1);

    const stopImmediatePropagation = vi.fn();
    const preventDefault = vi.fn();
    listeners.get('pointerdown')?.({
      clientX: 10,
      clientY: 20,
      stopImmediatePropagation,
      preventDefault,
    } as unknown as Event);
    expect(pointerDown).toHaveBeenCalledTimes(1);
    listeners.get('pointerleave')?.(new Event('pointerleave'));
    expect(cancelPendingClick).toHaveBeenCalledTimes(1);
    expect(stopImmediatePropagation).toHaveBeenCalledTimes(1);
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  it('detaches all listeners and disposes the controller exactly once', () => {
    const { canvas } = createEventTargetCanvas();
    const dispose = vi.fn();
    const bindings = createDimensionViewerBindings({
      enabled: true,
      mainCanvas: canvas,
      viewport: { setProjector: vi.fn(), setDesignToWorld: vi.fn() },
      pointer: {
        pointerDown: vi.fn(() => ({ consumed: false as const })),
        pointerMove: vi.fn(() => ({ consumed: false as const })),
        pointerUp: vi.fn(() => ({ consumed: false as const })),
        pointerCancel: vi.fn(() => ({ consumed: false as const })),
        dispose,
      },
      getCamera: () => null,
      getDesignToWorld: () => new Matrix4(),
      getSize: () => ({ widthCssPx: 400, heightCssPx: 300, dpr: 2 }),
    });

    bindings?.dispose();
    bindings?.dispose();

    expect(canvas.removeEventListener).toHaveBeenCalledTimes(5);
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});

it('clears the pending click on blur and releases that listener on disposal', () => {
  const cancel = vi.fn(() => ({ consumed: false as const }));
  const pass = () => ({ consumed: false as const });
  const bindings = createDimensionViewerBindings({
    enabled: true, mainCanvas: document.createElement('canvas'),
    viewport: { setProjector: vi.fn(), setDesignToWorld: vi.fn() },
    pointer: { pointerDown: pass, pointerMove: pass, pointerUp: pass, pointerCancel: cancel },
    getCamera: () => null, getDesignToWorld: () => new Matrix4(),
    getSize: () => ({ widthCssPx: 100, heightCssPx: 100, dpr: 1 }),
  });
  window.dispatchEvent(new Event('blur'));
  expect(cancel).toHaveBeenCalledTimes(1);
  bindings?.dispose();
  window.dispatchEvent(new Event('blur'));
  expect(cancel).toHaveBeenCalledTimes(1);
});
