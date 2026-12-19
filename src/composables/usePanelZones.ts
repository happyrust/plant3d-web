import { reactive, computed } from 'vue';

// ---------------------------------------------------------------------------
// Zone-to-panel mapping
// ---------------------------------------------------------------------------

export type ZoneName = 'left' | 'right' | 'bottom';

/**
 * Static mapping from zone name to the panel IDs that belong to that zone.
 * Derived from how `ensurePanel()` positions panels in DockLayout.vue.
 */
export const ZONE_PANELS: Record<ZoneName, string[]> = {
  left: ['modelTree'],
  right: [
    'measurement', 'dimension', 'annotation', 'manager', 'properties',
    'ptset', 'annotationStyle', 'renderModeSettings', 'materialConfig', 'review',
    'initiateReview', 'reviewerTasks', 'myTasks', 'designerCommentHandling',
    'modelVersionCompare', 'hydraulic', 'access', 'spatialCompute', 'ruleCheck',
  ],
  bottom: ['console', 'incrementRecords', 'rvmCheck'],
};

/** Reverse lookup: panelId -> zone name */
const panelToZone = new Map<string, ZoneName>();
for (const [zone, ids] of Object.entries(ZONE_PANELS) as [ZoneName, string[]][]) {
  for (const id of ids) {
    panelToZone.set(id, zone);
  }
}

export function getZoneForPanel(panelId: string): ZoneName | undefined {
  return panelToZone.get(panelId);
}

// ---------------------------------------------------------------------------
// Per-zone collapsed state
// ---------------------------------------------------------------------------

type ZoneState = {
  /** Whether the zone is currently collapsed by the toggle button */
  collapsed: boolean;
  /** Panel IDs that were open when the zone was collapsed (used for restore) */
  hiddenPanelIds: string[];
  /** Width (left/right) or height (bottom) before the zone was collapsed */
  size: number;
}

const STORAGE_KEY = 'plant3d-web-zone-state';
export const DEFAULT_ZONE_SIZE: Record<ZoneName, number> = {
  left: 272,
  right: 280,
  bottom: 172,
};

const DEFAULT_ZONE_PANEL: Record<ZoneName, string> = {
  left: 'modelTree',
  right: 'properties',
  bottom: 'console',
};

function loadState(): Record<ZoneName, ZoneState> {
  const defaults: Record<ZoneName, ZoneState> = {
    left: { collapsed: false, hiddenPanelIds: [], size: DEFAULT_ZONE_SIZE.left },
    right: { collapsed: false, hiddenPanelIds: [], size: DEFAULT_ZONE_SIZE.right },
    bottom: { collapsed: true, hiddenPanelIds: [], size: DEFAULT_ZONE_SIZE.bottom },
  };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, ZoneState>;
      for (const z of ['left', 'right', 'bottom'] as ZoneName[]) {
        if (parsed[z]) {
          defaults[z] = {
            collapsed: !!parsed[z].collapsed,
            hiddenPanelIds: Array.isArray(parsed[z].hiddenPanelIds)
              ? parsed[z].hiddenPanelIds.filter((id) => getZoneForPanel(id) === z)
              : [],
            size: Number.isFinite(parsed[z].size) && parsed[z].size > 0
              ? parsed[z].size
              : DEFAULT_ZONE_SIZE[z],
          };
        }
      }
    }
  } catch {
    // ignore
  }
  return defaults;
}

function saveState(state: Record<ZoneName, ZoneState>) {
  try {
    // 临时收起的分组仍有面板，不能当成用户手动关闭写入偏好。
    const saved = { ...state };
    for (const zone of ['left', 'right'] as const) {
      if (state[zone].collapsed && ZONE_PANELS[zone].some((id) => _dockApi?.getPanel(id))) {
        saved[zone] = { ...state[zone], collapsed: false };
      }
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// Singleton state (shared across all consumers)
// ---------------------------------------------------------------------------

const zoneState = reactive<Record<ZoneName, ZoneState>>(loadState());

// ---------------------------------------------------------------------------
// DockApi-dependent helpers (set at runtime by DockLayout)
// ---------------------------------------------------------------------------

type DockApiLike = {
  getPanel: (id: string) => PanelLike | undefined;
};

type PanelLike = {
  api: { close: () => void; setActive: () => void };
  group?: {
    api: {
      readonly isVisible?: boolean;
      width: number;
      height: number;
      setSize: (size: { width?: number; height?: number }) => void;
    };
  };
};

type EnsurePanelFn = (panelId: string) => PanelLike | undefined;

let _dockApi: DockApiLike | null = null;
let _ensurePanel: EnsurePanelFn | null = null;

/**
 * Called by DockLayout once the dock API is ready.
 * Provides the functions needed for zone toggle operations.
 */
export function initPanelZones(
  dockApi: DockApiLike,
  ensurePanelFn: EnsurePanelFn,
) {
  _dockApi = dockApi;
  _ensurePanel = ensurePanelFn;
  syncPanelZones();
}

export function disposePanelZones() {
  _dockApi = null;
  _ensurePanel = null;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

function visiblePanels(zone: ZoneName) {
  return ZONE_PANELS[zone].filter((id) => {
    const panel = _dockApi?.getPanel(id);
    return panel && panel.group?.api.isVisible !== false;
  });
}

// Dockview 标签上的关闭按钮、布局恢复和窗口缩放也会改变面板可见性。
export function syncPanelZones() {
  for (const zone of ['left', 'right', 'bottom'] as const) {
    const state = zoneState[zone];
    state.collapsed = visiblePanels(zone).length === 0;
    if (!state.collapsed) state.hiddenPanelIds = [];
  }
}

export function isZoneActive(zone: ZoneName) {
  return computed(() => !zoneState[zone].collapsed);
}

export function getZoneSize(zone: ZoneName) {
  return zoneState[zone].size;
}

export function toggleZone(zone: ZoneName, preferredSize?: number) {
  if (!_dockApi || !_ensurePanel) return;
  const state = zoneState[zone];
  const openIds = visiblePanels(zone);
  if (openIds.length) {
    const group = _dockApi.getPanel(openIds[0]!)?.group;
    const size = preferredSize ?? (zone === 'bottom' ? group?.api.height : group?.api.width);
    if (size && size > 0) state.size = size;
    for (const id of openIds) _dockApi.getPanel(id)?.api.close();
    state.hiddenPanelIds = openIds;
  } else {
    const existing = ZONE_PANELS[zone].find((id) => _dockApi?.getPanel(id));
    if (existing) {
      _ensurePanel(existing);
      syncPanelZones();
      return;
    }
    const toRestore = state.hiddenPanelIds.length ? [...state.hiddenPanelIds] : [DEFAULT_ZONE_PANEL[zone]];
    let restoredPanel: PanelLike | undefined;
    for (const id of toRestore) {
      const panel = _ensurePanel(id);
      restoredPanel ??= panel;
    }
    restoredPanel?.group?.api.setSize(
      zone === 'bottom' ? { height: state.size } : { width: state.size },
    );
  }
  syncPanelZones();
  saveState(zoneState);
}

/**
 * Called when a panel is created (e.g. via ribbon command).
 * If its zone was collapsed, auto-expand it.
 */
export function onPanelOpened(panelId: string) {
  const zone = getZoneForPanel(panelId);
  if (!zone) return;
  if (zoneState[zone].collapsed) {
    zoneState[zone].collapsed = false;
    zoneState[zone].hiddenPanelIds = [];
    saveState(zoneState);
  }
}

/**
 * Reset to the default workspace, with the console available on demand.
 */
export function resetZoneState() {
  for (const z of ['left', 'right', 'bottom'] as ZoneName[]) {
    zoneState[z].collapsed = z === 'bottom';
    zoneState[z].size = DEFAULT_ZONE_SIZE[z];
    zoneState[z].hiddenPanelIds = [];
  }
  saveState(zoneState);
}

/**
 * Returns `true` if the zone is currently in collapsed state.
 */
export function isZoneCollapsed(zone: ZoneName) {
  return computed(() => zoneState[zone].collapsed);
}

/**
 * Return the hidden panel IDs for initial layout creation.
 * If a zone was collapsed, its default panels should not be created.
 */
export function getCollapsedZones(): ZoneName[] {
  return (['left', 'right', 'bottom'] as ZoneName[]).filter(
    (z) => zoneState[z].collapsed,
  );
}
