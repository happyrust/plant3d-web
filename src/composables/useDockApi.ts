import { shallowRef } from 'vue';

type DockApiLike = {
  getPanel: (id: string) => unknown;
};

const dockApiRef = shallowRef<DockApiLike | null>(null);

// Layout change listeners
type LayoutChangeCallback = () => void;
const layoutChangeListeners: LayoutChangeCallback[] = [];

let revealPanel: ((panelId: string) => void) | undefined;

export function setDockApi(api: DockApiLike | null, reveal?: (panelId: string) => void) {
  revealPanel = reveal;
  dockApiRef.value = api;
}

/**
 * Register a callback that fires whenever the dock layout changes
 * (panels added, removed, moved, resized, etc.).
 * Returns an unsubscribe function.
 */
export function onDockLayoutChange(cb: LayoutChangeCallback): () => void {
  layoutChangeListeners.push(cb);
  return () => {
    const idx = layoutChangeListeners.indexOf(cb);
    if (idx >= 0) layoutChangeListeners.splice(idx, 1);
  };
}

/**
 * Called by DockLayout when `onDidLayoutChange` fires.
 * Notifies all registered listeners.
 */
export function notifyDockLayoutChange() {
  for (const cb of layoutChangeListeners) {
    try { cb(); } catch { /* ignore */ }
  }
}

export function dockPanelExists(panelId: string): boolean {
  const api = dockApiRef.value;
  if (!api) return false;
  return !!api.getPanel(panelId);
}

export function dockActivatePanelIfExists(panelId: string): boolean {
  const api = dockApiRef.value;
  if (!api) return false;
  const panel = api.getPanel(panelId) as unknown as { api?: { setActive?: () => void } } | null;
  if (!panel) return false;
  revealPanel?.(panelId);
  panel.api?.setActive?.();
  return true;
}

/**
 * 确保面板存在并激活。如果面板不存在，通过 commandBus 发送命令来创建它。
 */
export function ensurePanelAndActivate(panelId: string) {
  if (!dockApiRef.value || dockActivatePanelIfExists(panelId)) return;
  import('@/ribbon/commandBus').then(({ emitCommand }) => {
    emitCommand(`panel.${panelId}`);
  });
}
