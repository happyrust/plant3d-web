export type DraftDockPanelLocation = {
  location?: {
    type?: string;
  };
};

export type DraftDockPanel = {
  id?: string;
  api?: DraftDockPanelLocation & {
    setActive?: () => void;
    close?: () => void;
    updateParameters?: (params: Record<string, unknown>) => void;
  };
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

export function openDraftViewerSplit(
  dockApi: DraftDockContainerApi,
  createPanel?: () => DraftDockPanel | undefined,
): DraftDockPanel | null {
  const existing = dockApi.getPanel(DRAFT_PANEL_ID);
  if (existing) {
    existing.api?.setActive?.();
    return existing;
  }

  const viewerPanel = dockApi.getPanel('viewer');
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
