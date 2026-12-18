import { emptyLayout } from './linear';

import type { ExplicitLayoutInput, LayoutResult, NormalizedDimensionInput, ScreenRect } from '../types';

type Chain = { rows: number[]; boxes: ScreenRect[]; priority: number; selected: boolean };

/** 显示完整链，优先保留定位和一级尺寸。仅收纳不同链之间的冲突，单独查看时仍可查看全部段。 */
export function arrangeSupportChains(
  inputs: readonly (ExplicitLayoutInput | NormalizedDimensionInput)[], layouts: readonly LayoutResult[],
  viewport: ScreenRect, selectedId?: string,
): readonly LayoutResult[] {
  if (!inputs.some(i => 'supportChain' in i && i.supportChain)) return layouts;
  const chains = new Map<string, Chain>();
  const byId = new Map<string, Chain>();
  const companions = new Map<string, number[]>();
  for (const [index,input] of inputs.entries()) {
    if (!('lines' in input)) continue;
    const hint = input.supportChain;
    if (!hint) {
      const parent = input.declutter?.parentId;
      if (parent) {
        const list = companions.get(parent) ?? [];
        list.push(index);
        companions.set(parent,list);
      }
      continue;
    }
    let chain = chains.get(hint.key);
    if (!chain) {
      chain = { rows: [], boxes: [], priority: hint.priority, selected: false };
      chains.set(hint.key,chain);
    }
    byId.set(input.id,chain);
    chain.rows.push(index);
    chain.selected ||= input.id === selectedId;
    const b = layouts[index]!.labelBounds;
    if (b.width && b.height && b.x < viewport.width && b.x+b.width > 0 && b.y < viewport.height && b.y+b.height > 0) {
      chain.boxes.push(b);
    }
  }
  if (chains.size < 2) return layouts;
  for (const [parent,indices] of companions) {
    const chain = byId.get(parent);
    if (chain) {
      chain.rows.push(...indices);
      chain.selected ||= indices.some(i=>inputs[i]!.id===selectedId);
    }
  }
  const occupied: ScreenRect[] = [];
  const ordered = [...chains.values()].sort((a,b)=>Number(b.selected)-Number(a.selected)
    || b.priority-a.priority || b.boxes.length-a.boxes.length);
  let result: LayoutResult[] | undefined;
  for (const chain of ordered) {
    const overlaps = chain.boxes.some(a => occupied.some(b =>
      a.x < b.x+b.width-1 && a.x+a.width > b.x+1 && a.y < b.y+b.height-1 && a.y+a.height > b.y+1));
    if (!overlaps || chain.selected) {
      occupied.push(...chain.boxes);
      continue;
    }
    result ??= [...layouts];
    for (const i of chain.rows) {
      const row = layouts[i]!;
      result[i] = emptyLayout(row.dimensionId, row.labelPinned, row.derived.formattedLabel, 'overlap');
    }
  }
  return result ?? layouts;
}
