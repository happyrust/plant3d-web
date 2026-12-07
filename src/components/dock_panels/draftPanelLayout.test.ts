import { describe, expect, it, vi } from 'vitest';

import {
  DRAFT_PANEL_COMPONENT,
  DRAFT_PANEL_ID,
  DRAFT_PANEL_TITLE,
  openDraftViewerSplit,
  popoutDraftViewerPanel,
} from './draftPanelLayout';

import type { DraftDockContainerApi, DraftDockGroup, DraftDockPanel } from './draftPanelLayout';

describe('draftPanelLayout', () => {
  it('activates existing standalone draft panel without adding a duplicate', () => {
    const setActive = vi.fn();
    const existing: DraftDockPanel = { id: DRAFT_PANEL_ID, api: { setActive } };
    const addPanel = vi.fn();
    const api: DraftDockContainerApi = {
      getPanel: (id) => (id === DRAFT_PANEL_ID ? existing : undefined),
      addPanel,
    };

    const result = openDraftViewerSplit(api);
    expect(result).toBe(existing);
    expect(setActive).toHaveBeenCalledTimes(1);
    expect(addPanel).not.toHaveBeenCalled();
  });

  it('splits draft panel to the right of viewer and sizes it from viewer width', () => {
    const viewerGroup: DraftDockGroup = { api: { width: 1200 }, panels: [{}] };
    const viewer: DraftDockPanel = { id: 'viewer', group: viewerGroup };
    const setSize = vi.fn();
    const createdGroup: DraftDockGroup = {
      api: { setSize, location: { type: 'grid' } },
      panels: [{}],
    };
    const created: DraftDockPanel = {
      id: DRAFT_PANEL_ID,
      api: { setActive: vi.fn(), location: { type: 'grid' } },
      group: createdGroup,
    };
    const addPanel = vi.fn(() => created);
    const api: DraftDockContainerApi = {
      getPanel: (id) => (id === 'viewer' ? viewer : undefined),
      addPanel,
    };

    const result = openDraftViewerSplit(api);
    expect(result).toBe(created);
    expect(addPanel).toHaveBeenCalledWith({
      id: DRAFT_PANEL_ID,
      component: DRAFT_PANEL_COMPONENT,
      title: DRAFT_PANEL_TITLE,
      position: { referencePanel: viewer, direction: 'right' },
    });
    expect(setSize).toHaveBeenCalledWith({ width: 600 });
  });

  it('uses fallback width when viewer width is unavailable', () => {
    const viewer: DraftDockPanel = { id: 'viewer' };
    const setSize = vi.fn();
    const created: DraftDockPanel = {
      id: DRAFT_PANEL_ID,
      api: { setActive: vi.fn(), location: { type: 'grid' } },
      group: { api: { setSize }, panels: [{}] },
    };
    const api: DraftDockContainerApi = {
      getPanel: (id) => (id === 'viewer' ? viewer : undefined),
      addPanel: vi.fn(() => created),
    };

    openDraftViewerSplit(api);
    expect(setSize).toHaveBeenCalledWith({ width: 680 });
  });

  it('detaches existing panel from a shared tab stack and resizes it beside viewer', () => {
    const viewerGroup: DraftDockGroup = { api: { width: 900 }, panels: [{}] };
    const viewer: DraftDockPanel = { id: 'viewer', group: viewerGroup };
    const setSize = vi.fn();
    const sharedGroup: DraftDockGroup = {
      api: { setSize, location: { type: 'grid' } },
      panels: [{}, {}],
    };
    const moveTo = vi.fn(() => {
      existing.group = {
        api: { setSize, location: { type: 'grid' } },
        panels: [existing],
      };
    });
    const setActive = vi.fn();
    const existing: DraftDockPanel = {
      id: DRAFT_PANEL_ID,
      api: { setActive, moveTo, location: { type: 'grid' } },
      group: sharedGroup,
    };
    const api: DraftDockContainerApi = {
      getPanel: (id) => (id === 'viewer' ? viewer : id === DRAFT_PANEL_ID ? existing : undefined),
    };

    openDraftViewerSplit(api);
    expect(moveTo).toHaveBeenCalledWith({ group: viewerGroup, position: 'right' });
    expect(setSize).toHaveBeenCalledWith({ width: 520 });
    expect(setActive).toHaveBeenCalledTimes(1);
  });

  it('does not move or resize an already detached popout or floating draft panel', () => {
    const viewerGroup: DraftDockGroup = { api: { width: 1000 }, panels: [{}] };
    const viewer: DraftDockPanel = { id: 'viewer', group: viewerGroup };
    const setSize = vi.fn();
    const moveTo = vi.fn();
    const setActive = vi.fn();
    const existing: DraftDockPanel = {
      id: DRAFT_PANEL_ID,
      api: { setActive, moveTo, location: { type: 'popout' } },
      group: { api: { setSize, location: { type: 'popout' } }, panels: [{}, {}] },
    };
    const api: DraftDockContainerApi = {
      getPanel: (id) => (id === 'viewer' ? viewer : id === DRAFT_PANEL_ID ? existing : undefined),
    };

    openDraftViewerSplit(api);
    expect(moveTo).not.toHaveBeenCalled();
    expect(setSize).not.toHaveBeenCalled();
    expect(setActive).toHaveBeenCalledTimes(1);
  });

  it('pops out non-popout panel via addPopoutGroup', () => {
    const panel: DraftDockPanel = {
      id: DRAFT_PANEL_ID,
      api: { location: { type: 'grid' }, setActive: vi.fn() },
    };
    const addPopoutGroup = vi.fn();
    const api: DraftDockContainerApi = {
      getPanel: (id) => (id === DRAFT_PANEL_ID ? panel : undefined),
      addPanel: vi.fn(() => panel),
      addPopoutGroup,
    };

    expect(popoutDraftViewerPanel(api)).toBe(true);
    expect(addPopoutGroup).toHaveBeenCalledWith(panel, {
      position: { left: 120, top: 80, width: 1120, height: 760 },
    });
  });
});
