import { describe, expect, it, vi } from 'vitest';

import {
  DRAFT_PANEL_COMPONENT,
  DRAFT_PANEL_ID,
  DRAFT_PANEL_TITLE,
  openDraftViewerSplit,
  popoutDraftViewerPanel,
} from './draftPanelLayout';

import type { DraftDockContainerApi, DraftDockPanel } from './draftPanelLayout';

describe('draftPanelLayout', () => {
  it('activates existing draft panel without adding a duplicate', () => {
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

  it('splits draft panel to the right of viewer when viewer exists', () => {
    const viewer: DraftDockPanel = { id: 'viewer' };
    const created: DraftDockPanel = { id: DRAFT_PANEL_ID, api: { setActive: vi.fn() } };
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
