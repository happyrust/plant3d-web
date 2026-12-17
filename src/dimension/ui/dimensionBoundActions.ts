import { externalDimensionCategory } from '../adapters/normalizeExternalDimensions';
import { canEditUserDimension } from '../domain/permissions';
import { dimensionAnchorSlots } from '../interaction/editSession';

import type { ExternalDimensionRecord } from '../adapters/normalizeExternalDimensions';
import type { UserDimensionRecord } from '../domain/types';
import type { DimensionAnchorSlot } from '../interaction/editSession';

export type DimensionRebindAction = `rebind:${DimensionAnchorSlot}`;

export type DimensionBoundAction =
  | 'select'
  | 'delete'
  | 'flip-angle'
  | 'toggle-orthogonal-snap'
  | 'toggle-radial-display'
  | 'remove-last-chain-anchor'
  | 'restore-auto-layout'
  | 'hide-external'
  | 'view-mbd-chain'
  | DimensionRebindAction;

export function isDimensionRebindAction(
  action: DimensionBoundAction,
): action is DimensionRebindAction {
  return action.startsWith('rebind:');
}

export function rebindActionSlot(
  action: DimensionRebindAction,
): DimensionAnchorSlot {
  return action.slice('rebind:'.length) as DimensionAnchorSlot;
}

export function isExternalDimensionRecord(
  item: UserDimensionRecord | ExternalDimensionRecord,
): item is ExternalDimensionRecord {
  return 'sourceLabel' in item && 'layout' in item;
}

export function isMbdChainSegment(item: ExternalDimensionRecord): boolean {
  if (item.source !== 'mbd' || !item.chainId || externalDimensionCategory(item) !== 'dimension') return false;
  return 'lines' in item.layout ? !item.layout.arcs?.length : item.layout.kind === 'linear';
}

export function getDimensionBoundActions(
  item: UserDimensionRecord | ExternalDimensionRecord,
  user: { id: string; role: string } | null,
): readonly DimensionBoundAction[] {
  if (isExternalDimensionRecord(item)) {
    if (isMbdChainSegment(item)) return ['select', 'view-mbd-chain', 'hide-external'];
    return ['select', 'hide-external'];
  }
  if (!canEditUserDimension(user, item)) return ['select'];

  const actions: DimensionBoundAction[] = [
    'select',
    ...dimensionAnchorSlots(item).map(
      slot => `rebind:${slot}` as DimensionRebindAction,
    ),
  ];
  if (item.labelPinned) actions.push('restore-auto-layout');
  actions.push('delete');
  if (item.kind === 'angular') {
    actions.push('flip-angle', 'toggle-orthogonal-snap');
  }
  if (item.kind === 'radial') actions.push('toggle-radial-display');
  if (item.kind === 'chain' && item.anchors.length > 2) actions.push('remove-last-chain-anchor');
  return actions;
}
