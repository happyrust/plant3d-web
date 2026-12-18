import { emptyLayout } from './linear';

import type { ExplicitLayoutInput, LayoutResult, NormalizedDimensionInput, ScreenRect } from '../types';

type Group = {
  indices: number[];
  boxes: ScreenRect[];
  rank: number;
  selected: boolean;
};

type Input = NormalizedDimensionInput | ExplicitLayoutInput;

/** 平贴保留原始工程位置。仅在屏幕文字相交时收纳整组，保留原有数组下标及权威文字。 */
export function arrangeFlatPipeLabels(
  inputs: readonly Input[],
  layouts: readonly LayoutResult[],
  viewport: ScreenRect,
  selectedId?: string,
): readonly LayoutResult[] {
  if (!inputs.some(row => 'flatPipe' in row && row.flatPipe)) return layouts;
  const groups = new Map<string, Group>();
  for (const [index, input] of inputs.entries()) {
    if (!('flatPipe' in input) || !input.flatPipe) continue;
    const { key, rank } = input.flatPipe;
    let group = groups.get(key);
    if (!group) {
      group = { indices: [], boxes: [], rank, selected: false };
      groups.set(key, group);
    }
    group.indices.push(index);
    group.selected ||= input.id === selectedId;
    group.rank = Math.max(group.rank, rank);
    const layout = layouts[index]!;
    if (!layout.derived.formattedLabel.trim() || !layout.primitives.length) continue;
    const { x, y, width, height } = layout.labelBounds;
    const left = Math.max(x, 0);
    const top = Math.max(y, 0);
    const right = Math.min(x + width, viewport.width);
    const bottom = Math.min(y + height, viewport.height);
    if (right > left && bottom > top) {
      group.boxes.push({ x: left, y: top, width: right - left, height: bottom - top });
    }
  }
  if (groups.size < 2) return layouts;
  const ordered = [...groups.values()].sort((a, b) =>
    Number(b.selected) - Number(a.selected) || b.rank - a.rank);
  // 只将落入视口的部分写入网格，避免近裁面处的长标牌引起无界循环。
  const cells = new Map<number, ScreenRect[]>();
  const size = 96;
  const columns = Math.ceil(viewport.width / size) + 1;
  function* covered(box: ScreenRect) {
    for (let row = Math.floor(box.y / size); row <= Math.floor((box.y + box.height) / size); row++) {
      for (let col = Math.floor(box.x / size); col <= Math.floor((box.x + box.width) / size); col++) {
        yield row * columns + col;
      }
    }
  }
  function overlaps(box: ScreenRect) {
    for (const key of covered(box)) {
      if (cells.get(key)?.some(b => box.x < b.x + b.width && box.y < b.y + b.height
        && box.x + box.width > b.x && box.y + box.height > b.y)) return true;
    }
    return false;
  }
  let result: LayoutResult[] | undefined;
  for (const group of ordered) {
    if (!group.selected && group.boxes.some(overlaps)) {
      result ??= [...layouts];
      for (const index of group.indices) {
        const row = layouts[index]!;
        result[index] = emptyLayout(row.dimensionId, row.labelPinned, row.derived.formattedLabel,
          row.derived.lodHidden ?? 'overlap');
      }
      continue;
    }
    for (const box of group.boxes) {
      for (const key of covered(box)) {
        let occupied = cells.get(key);
        if (!occupied) cells.set(key, occupied = []);
        occupied.push(box);
      }
    }
  }
  return result ?? layouts;
}
