export type DraftDockLocation = {
  type?: string;
};

export type DraftDockGroup = {
  api?: {
    width?: number;
    setSize?: (size: { width?: number }) => void;
    location?: DraftDockLocation;
  };
  panels?: unknown[];
};

export type DraftDockPanelLocation = {
  location?: DraftDockLocation;
};

export type DraftDockPanel = {
  id?: string;
  api?: DraftDockPanelLocation & {
    setActive?: () => void;
    close?: () => void;
    moveTo?(options: { group: DraftDockGroup; position: 'left' | 'right' }): void;
    updateParameters?: (params: Record<string, unknown>) => void;
  };
  group?: DraftDockGroup;
};

export type DraftDockAddPanelOptions = {
  id: string;
  component: string;
  title?: string;
  position?: {
    referencePanel?: unknown;
    direction?: 'left' | 'right' | 'above' | 'below' | 'within';
  };
};

export type DraftDockContainerApi = {
  getPanel: (id: string) => DraftDockPanel | undefined;
  addPanel?: (options: DraftDockAddPanelOptions) => DraftDockPanel;
  addPopoutGroup?: (
    panelOrGroup: unknown,
    options?: {
      position?: {
        left?: number;
        top?: number;
        width?: number;
        height?: number;
      };
    },
  ) => unknown;
};

export const DRAFT_PANEL_ID = 'draftViewer';
export const DRAFT_PANEL_COMPONENT = 'DraftPanel';
export const DRAFT_PANEL_TITLE = '二维图纸';

const DRAFT_SPLIT_MIN_WIDTH = 520;
const DRAFT_SPLIT_FALLBACK_WIDTH = 680;

function isDetachedLocation(locationType: string | undefined): boolean {
  return locationType === 'popout' || locationType === 'floating';
}

function sharesTabStack(panel: DraftDockPanel): boolean {
  return (panel.group?.panels?.length ?? 1) > 1;
}

function sizeDraftSplit(panel: DraftDockPanel, viewerWidth: number): void {
  const group = panel.group;
  if (!group) return;
  if ((group.panels?.length ?? 1) !== 1) return;
  const locationType = panel.api?.location?.type ?? group.api?.location?.type;
  if (isDetachedLocation(locationType)) return;
  const width = viewerWidth > 0
    ? Math.max(DRAFT_SPLIT_MIN_WIDTH, Math.round(viewerWidth * 0.5))
    : DRAFT_SPLIT_FALLBACK_WIDTH;
  group.api?.setSize?.({ width });
}

export function openDraftViewerSplit(
  dockApi: DraftDockContainerApi,
  createPanel?: () => DraftDockPanel | undefined,
): DraftDockPanel | null {
  const viewerPanel = dockApi.getPanel('viewer');
  const viewerWidth = viewerPanel?.group?.api?.width ?? 0;

  const existing = dockApi.getPanel(DRAFT_PANEL_ID);
  if (existing) {
    if (
      !isDetachedLocation(existing.api?.location?.type) &&
      sharesTabStack(existing) &&
      viewerPanel?.group &&
      existing.api?.moveTo
    ) {
      existing.api.moveTo({ group: viewerPanel.group, position: 'right' });
      sizeDraftSplit(existing, viewerWidth);
    }
    existing.api?.setActive?.();
    return existing;
  }

  const created = createPanel
    ? createPanel()
    : dockApi.addPanel?.({
      id: DRAFT_PANEL_ID,
      component: DRAFT_PANEL_COMPONENT,
      title: DRAFT_PANEL_TITLE,
      position: viewerPanel
        ? { referencePanel: viewerPanel, direction: 'right' }
        : undefined,
    });
  if (!created) {
    return null;
  }
  sizeDraftSplit(created, viewerWidth);
  created.api?.setActive?.();
  return created;
}

export function popoutDraftViewerPanel(dockApi: DraftDockContainerApi): boolean {
  const panel = dockApi.getPanel(DRAFT_PANEL_ID) ?? openDraftViewerSplit(dockApi);
  if (!panel || typeof dockApi.addPopoutGroup !== 'function') {
    return false;
  }
  if (panel.api?.location?.type === 'popout') {
    panel.api?.setActive?.();
    return true;
  }
  dockApi.addPopoutGroup(panel, {
    position: {
      left: 120,
      top: 80,
      width: 1120,
      height: 760,
    },
  });
  return true;
}
