// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bindViewerRightClickMenu } from './viewerRightClickGesture';

function createPointerEvent(
  type: string,
  init: Partial<PointerEventInit> & { clientX?: number; clientY?: number; button?: number; pointerId?: number; pointerType?: string } = {},
): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 2,
    pointerId: 1,
    pointerType: 'mouse',
    clientX: 100,
    clientY: 100,
    ...init,
  });
}

function createContextMenuEvent(clientX = 100, clientY = 100): MouseEvent {
  return new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    button: 2,
    clientX,
    clientY,
  });
}

describe('bindViewerRightClickMenu', () => {
  let canvas: HTMLCanvasElement;

  beforeEach(() => {
    canvas = document.createElement('canvas');
    canvas.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      right: 400,
      bottom: 300,
      width: 400,
      height: 300,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    document.body.appendChild(canvas);
  });

  afterEach(() => {
    canvas.remove();
  });

  it('macOS 时序（pointerdown → contextmenu → pointermove → pointerup）右键拖拽平移不弹菜单并阻止下层/原生 contextmenu', () => {
    const onContextMenuClick = vi.fn();
    const bubbleContextMenu = vi.fn();
    canvas.addEventListener('contextmenu', bubbleContextMenu);
    const dispose = bindViewerRightClickMenu({ canvas, onContextMenuClick });

    canvas.dispatchEvent(createPointerEvent('pointerdown', { clientX: 100, clientY: 100 }));
    const ctxEv = createContextMenuEvent(100, 100);
    canvas.dispatchEvent(ctxEv);
    window.dispatchEvent(createPointerEvent('pointermove', { clientX: 130, clientY: 120 }));
    window.dispatchEvent(createPointerEvent('pointerup', { clientX: 130, clientY: 120 }));

    expect(ctxEv.defaultPrevented).toBe(true);
    expect(bubbleContextMenu).not.toHaveBeenCalled();
    expect(onContextMenuClick).not.toHaveBeenCalled();

    dispose();
  });

  it('Windows 时序（pointerdown → pointermove → pointerup → contextmenu）右键拖拽平移不弹菜单并阻止原生 contextmenu', () => {
    const onContextMenuClick = vi.fn();
    const dispose = bindViewerRightClickMenu({ canvas, onContextMenuClick });

    canvas.dispatchEvent(createPointerEvent('pointerdown', { clientX: 100, clientY: 100 }));
    window.dispatchEvent(createPointerEvent('pointermove', { clientX: 120, clientY: 100 }));
    window.dispatchEvent(createPointerEvent('pointerup', { clientX: 120, clientY: 100 }));
    const ctxEv = createContextMenuEvent(120, 100);
    canvas.dispatchEvent(ctxEv);

    expect(ctxEv.defaultPrevented).toBe(true);
    expect(onContextMenuClick).not.toHaveBeenCalled();

    dispose();
  });

  it('右键拖出超过 6px 后再拖回起点原地松手仍判定为拖拽，不弹菜单', () => {
    const onContextMenuClick = vi.fn();
    const dispose = bindViewerRightClickMenu({ canvas, onContextMenuClick });

    canvas.dispatchEvent(createPointerEvent('pointerdown', { clientX: 100, clientY: 100 }));
    window.dispatchEvent(createPointerEvent('pointermove', { clientX: 125, clientY: 100 }));
    window.dispatchEvent(createPointerEvent('pointermove', { clientX: 100, clientY: 100 }));
    window.dispatchEvent(createPointerEvent('pointerup', { clientX: 100, clientY: 100 }));

    expect(onContextMenuClick).not.toHaveBeenCalled();

    dispose();
  });

  it('macOS 时序右键原地单击与 6px 内微抖：contextmenu 时不弹，pointerup 时只触发一次', () => {
    const onContextMenuClick = vi.fn();
    const dispose = bindViewerRightClickMenu({ canvas, onContextMenuClick });

    canvas.dispatchEvent(createPointerEvent('pointerdown', { clientX: 100, clientY: 100 }));
    canvas.dispatchEvent(createContextMenuEvent(100, 100));
    expect(onContextMenuClick).not.toHaveBeenCalled();

    window.dispatchEvent(createPointerEvent('pointermove', { clientX: 103, clientY: 104 }));
    expect(onContextMenuClick).not.toHaveBeenCalled();

    const upEv = createPointerEvent('pointerup', { clientX: 103, clientY: 104 });
    window.dispatchEvent(upEv);

    expect(onContextMenuClick).toHaveBeenCalledTimes(1);
    expect(onContextMenuClick).toHaveBeenCalledWith(upEv);

    dispose();
  });

  it('Windows 时序右键原地单击：pointerup 时触发一次，随后的 contextmenu 不重复触发', () => {
    const onContextMenuClick = vi.fn();
    const dispose = bindViewerRightClickMenu({ canvas, onContextMenuClick });

    canvas.dispatchEvent(createPointerEvent('pointerdown', { clientX: 150, clientY: 150 }));
    window.dispatchEvent(createPointerEvent('pointerup', { clientX: 150, clientY: 150 }));
    const ctxEv = createContextMenuEvent(150, 150);
    canvas.dispatchEvent(ctxEv);

    expect(ctxEv.defaultPrevented).toBe(true);
    expect(onContextMenuClick).toHaveBeenCalledTimes(1);

    dispose();
  });

  it('修饰键（Ctrl/Shift/Meta/Alt）+ 右键单击不触发菜单，但仍阻止原生 contextmenu', () => {
    const onContextMenuClick = vi.fn();
    const dispose = bindViewerRightClickMenu({ canvas, onContextMenuClick });

    for (const modifier of ['ctrlKey', 'shiftKey', 'metaKey', 'altKey'] as const) {
      canvas.dispatchEvent(createPointerEvent('pointerdown', { clientX: 100, clientY: 100, [modifier]: true }));
      const ctxEv = createContextMenuEvent(100, 100);
      canvas.dispatchEvent(ctxEv);
      window.dispatchEvent(createPointerEvent('pointerup', { clientX: 100, clientY: 100, [modifier]: true }));
      expect(ctxEv.defaultPrevented).toBe(true);
    }

    expect(onContextMenuClick).not.toHaveBeenCalled();

    dispose();
  });

  it('右键按住期间滚轮、按下左键、pointercancel、window blur、或画布外松手均不触发菜单', () => {
    const onContextMenuClick = vi.fn();
    const dispose = bindViewerRightClickMenu({ canvas, onContextMenuClick });

    // 1. 滚轮
    canvas.dispatchEvent(createPointerEvent('pointerdown', { clientX: 100, clientY: 100 }));
    window.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 }));
    window.dispatchEvent(createPointerEvent('pointerup', { clientX: 100, clientY: 100 }));

    // 2. 右键按住期间再按左键
    canvas.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 1, button: 2, clientX: 100, clientY: 100 }));
    canvas.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 2, button: 0, clientX: 100, clientY: 100 }));
    window.dispatchEvent(createPointerEvent('pointerup', { pointerId: 1, button: 2, clientX: 100, clientY: 100 }));

    // 3. pointercancel
    canvas.dispatchEvent(createPointerEvent('pointerdown', { clientX: 100, clientY: 100 }));
    window.dispatchEvent(createPointerEvent('pointercancel', { clientX: 100, clientY: 100 }));
    window.dispatchEvent(createPointerEvent('pointerup', { clientX: 100, clientY: 100 }));

    // 4. window blur
    canvas.dispatchEvent(createPointerEvent('pointerdown', { clientX: 100, clientY: 100 }));
    window.dispatchEvent(new FocusEvent('blur'));
    window.dispatchEvent(createPointerEvent('pointerup', { clientX: 100, clientY: 100 }));

    // 5. 画布边缘按住并在画布外（x = -2）松手
    canvas.dispatchEvent(createPointerEvent('pointerdown', { clientX: 1, clientY: 100 }));
    window.dispatchEvent(createPointerEvent('pointerup', { clientX: -2, clientY: 100 }));

    expect(onContextMenuClick).not.toHaveBeenCalled();

    dispose();
  });

  it('不阻止 pointerdown/pointermove/pointerup 传播，OrbitControls 等冒泡阶段监听器可正常收到全部指针事件', () => {
    const onContextMenuClick = vi.fn();
    const onDownBubble = vi.fn();
    const onMoveBubble = vi.fn();
    const onUpBubble = vi.fn();
    canvas.addEventListener('pointerdown', onDownBubble);
    canvas.addEventListener('pointermove', onMoveBubble);
    canvas.addEventListener('pointerup', onUpBubble);

    const dispose = bindViewerRightClickMenu({ canvas, onContextMenuClick });

    canvas.dispatchEvent(createPointerEvent('pointerdown', { clientX: 100, clientY: 100 }));
    canvas.dispatchEvent(createPointerEvent('pointermove', { clientX: 100, clientY: 100 }));
    canvas.dispatchEvent(createPointerEvent('pointerup', { clientX: 100, clientY: 100 }));

    expect(onDownBubble).toHaveBeenCalledTimes(1);
    expect(onMoveBubble).toHaveBeenCalledTimes(1);
    expect(onUpBubble).toHaveBeenCalledTimes(1);
    expect(onContextMenuClick).toHaveBeenCalledTimes(1);

    dispose();
  });

  it('dispose 后不再拦截 contextmenu 或触发菜单回调', () => {
    const onContextMenuClick = vi.fn();
    const bubbleContextMenu = vi.fn();
    canvas.addEventListener('contextmenu', bubbleContextMenu);
    const dispose = bindViewerRightClickMenu({ canvas, onContextMenuClick });

    dispose();

    canvas.dispatchEvent(createPointerEvent('pointerdown', { clientX: 100, clientY: 100 }));
    const ctxEv = createContextMenuEvent(100, 100);
    canvas.dispatchEvent(ctxEv);
    window.dispatchEvent(createPointerEvent('pointerup', { clientX: 100, clientY: 100 }));

    expect(ctxEv.defaultPrevented).toBe(false);
    expect(bubbleContextMenu).toHaveBeenCalledTimes(1);
    expect(onContextMenuClick).not.toHaveBeenCalled();
  });
});
