/**
 * 三维画布右键交互与右键菜单分流器：
 * - macOS 下 `contextmenu` 在 `pointerdown` 瞬间触发，不能用 `contextmenu` 弹菜单；
 * - 统一在 `canvas` 捕获阶段阻止原生/下层 `contextmenu`，只在无修饰键的右键原地单击
 *   （从按下到松手全程位移不超过阈值、未滚轮、未切键/失焦且在画布内松手）的 `pointerup` 时打开菜单。
 */

export const DEFAULT_VIEWER_RIGHT_CLICK_DRAG_THRESHOLD_PX = 6;

export type ViewerRightClickMenuOptions = {
  canvas: HTMLCanvasElement;
  /** 右键按下到松手允许的最大偏移像素（超过即视为平移/旋转拖拽，不再弹菜单） */
  dragThresholdPx?: number;
  /** 确认是右键原地单击时触发；注意不可对传入的 PointerEvent 调用 stopPropagation */
  onContextMenuClick: (event: PointerEvent) => void;
};

type ActiveRightPress = {
  pointerId: number;
  startX: number;
  startY: number;
  moved: boolean;
};

function isPointInsideCanvas(canvas: HTMLCanvasElement, clientX: number, clientY: number): boolean {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return true;
  return clientX >= rect.left
    && clientX <= rect.right
    && clientY >= rect.top
    && clientY <= rect.bottom;
}

/**
 * 绑定三维画布右键手势判定，返回解除所有监听器的清理函数。
 */
export function bindViewerRightClickMenu(options: ViewerRightClickMenuOptions): () => void {
  const { canvas, onContextMenuClick } = options;
  const threshold = options.dragThresholdPx ?? DEFAULT_VIEWER_RIGHT_CLICK_DRAG_THRESHOLD_PX;
  const thresholdSq = threshold * threshold;
  const win = canvas.ownerDocument.defaultView ?? window;

  let activePress: ActiveRightPress | null = null;
  let windowListenersAttached = false;

  const detachWindowListeners = (): void => {
    if (!windowListenersAttached) return;
    windowListenersAttached = false;
    win.removeEventListener('pointermove', onWindowPointerMove, true);
    win.removeEventListener('pointerup', onWindowPointerUp, true);
    win.removeEventListener('pointercancel', onWindowPointerCancel, true);
    win.removeEventListener('wheel', onWindowWheel, true);
    win.removeEventListener('blur', onWindowBlur);
  };

  const cancelPress = (): void => {
    activePress = null;
    detachWindowListeners();
  };

  const attachWindowListeners = (): void => {
    if (windowListenersAttached) return;
    windowListenersAttached = true;
    win.addEventListener('pointermove', onWindowPointerMove, true);
    win.addEventListener('pointerup', onWindowPointerUp, true);
    win.addEventListener('pointercancel', onWindowPointerCancel, true);
    win.addEventListener('wheel', onWindowWheel, { capture: true, passive: true });
    win.addEventListener('blur', onWindowBlur);
  };

  const onCanvasContextMenu = (ev: MouseEvent): void => {
    ev.preventDefault();
    ev.stopImmediatePropagation();
  };

  const onCanvasPointerDown = (ev: PointerEvent): void => {
    const isPlainMouseRightClick = ev.button === 2
      && ev.pointerType !== 'touch'
      && !ev.ctrlKey
      && !ev.metaKey
      && !ev.shiftKey
      && !ev.altKey;

    if (!isPlainMouseRightClick) {
      cancelPress();
      return;
    }

    activePress = {
      pointerId: ev.pointerId,
      startX: ev.clientX,
      startY: ev.clientY,
      moved: false,
    };
    attachWindowListeners();
  };

  function onWindowPointerMove(ev: PointerEvent): void {
    if (!activePress || ev.pointerId !== activePress.pointerId) return;
    if (activePress.moved) return;
    const dx = ev.clientX - activePress.startX;
    const dy = ev.clientY - activePress.startY;
    if (dx * dx + dy * dy > thresholdSq) {
      activePress.moved = true;
    }
  }

  function onWindowWheel(): void {
    if (activePress) {
      activePress.moved = true;
    }
  }

  function onWindowPointerUp(ev: PointerEvent): void {
    if (!activePress || ev.pointerId !== activePress.pointerId) return;
    const press = activePress;
    cancelPress();

    if (press.moved) return;
    const dx = ev.clientX - press.startX;
    const dy = ev.clientY - press.startY;
    if (dx * dx + dy * dy > thresholdSq) return;
    if (!isPointInsideCanvas(canvas, ev.clientX, ev.clientY)) return;

    onContextMenuClick(ev);
  }

  function onWindowPointerCancel(ev: PointerEvent): void {
    if (!activePress || ev.pointerId !== activePress.pointerId) return;
    cancelPress();
  }

  function onWindowBlur(): void {
    cancelPress();
  }

  canvas.addEventListener('contextmenu', onCanvasContextMenu, true);
  canvas.addEventListener('pointerdown', onCanvasPointerDown, true);

  return () => {
    cancelPress();
    canvas.removeEventListener('contextmenu', onCanvasContextMenu, true);
    canvas.removeEventListener('pointerdown', onCanvasPointerDown, true);
  };
}
