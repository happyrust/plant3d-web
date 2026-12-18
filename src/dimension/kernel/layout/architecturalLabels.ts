import { emptyLayout } from './linear';

import type { ViewportProjector } from '../projector';
import type { LayoutResult, ScreenRect, ExplicitLayoutInput, NormalizedDimensionInput } from '../types';

/** 房间号与同一布点的上下标高共用键。标高数字、字母和圆只能成组收纳。 */
export type FloorLabel =
  | { kind: 'room' | 'level'; point: string }
  | { kind: 'wall' | 'door' };

// 每格约放两列、两行短标牌，低于 6 px 的原始字高在此密度下容易相互覆盖。
const cellWidth = 180;
const cellHeight = 120;
const maxGroups = 4;
const levelMinPx = 6;

export function floorOverview(
  inputs: readonly Input[], projector: ViewportProjector, selectedId?: string,
): ReadonlySet<string> | undefined {
  if (!inputs.some(input => 'floorLabel' in input && input.floorLabel)) return;
  const selected = inputs.find(item => item.id === selectedId);
  const hint = selected && 'floorLabel' in selected ? selected.floorLabel : undefined;
  const active = hint && 'point' in hint ? hint.point : undefined;
  const groups = new Map<string, { rooms: string[]; walls: string[]; levels: Set<string> }>();
  const hidden = new Set<string>();
  // 远景按实际投影落点分区。优先让房间布点占位，避免上百条标高引线先把房间号推离楼板。
  for (const input of inputs) {
    if (!('floorLabel' in input) || !input.floorLabel || !input.textHeightM) continue;
    const tag = input.floorLabel;
    if (input.id === selectedId || ('point' in tag && tag.point === active) || tag.kind === 'door') continue;
    const px = input.textHeightM / projector.worldPerPixelAt(input.labelAnchor);
    if (!Number.isFinite(px) || px <= 0 || px >= levelMinPx) continue;
    const { x, y } = projector.project(input.labelAnchor);
    if (x < 0 || x >= projector.widthCssPx || y < 0 || y >= projector.heightCssPx) continue;
    const key = Math.floor(x / cellWidth) + '/' + Math.floor(y / cellHeight);
    let cell = groups.get(key);
    if (!cell) {
      cell = { rooms: [], walls: [], levels: new Set() };
      groups.set(key, cell);
    }
    if (tag.kind === 'room') cell.rooms.push(input.id);
    else if (tag.kind === 'level') cell.levels.add(tag.point);
    else cell.walls.push(input.id);
  }
  const levels = new Set<string>();
  for (const cell of groups.values()) {
    if (cell.rooms.length + cell.walls.length + cell.levels.size <= maxGroups) continue;
    cell.levels.forEach(point => levels.add(point));
    for (const id of cell.walls.slice(Math.max(0, maxGroups - cell.rooms.length))) hidden.add(id);
  }
  if (levels.size) {
    for (const input of inputs) {
      if ('floorLabel' in input && input.floorLabel?.kind === 'level' && levels.has(input.floorLabel.point)) hidden.add(input.id);
    }
  }
  return hidden;
}

type Input = NormalizedDimensionInput | ExplicitLayoutInput;

function touches(a: ScreenRect, b: ScreenRect) {
  return a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1
    && a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1;
}

/** 只约束拥挤的楼板区域。原位标注留在求解位置，选中一组时让相邻的低优先级文字暂时让开。 */
export function arrangeFloorLabels(
  inputs: readonly Input[], layouts: readonly LayoutResult[], projector: ViewportProjector, selectedId?: string,
): readonly LayoutResult[] {
  if (!inputs.some(input => 'floorLabel' in input && input.floorLabel)) return layouts;
  const groups = new Map<string, { indices: number[]; boxes: ScreenRect[]; rank: number; far: boolean }>();
  const selection = inputs.find(i => i.id === selectedId);
  const selected = selection && 'floorLabel' in selection ? selection.floorLabel : undefined;
  const point = selected && 'point' in selected ? selected.point : undefined;
  const viewport = { x: 0, y: 0, width: projector.widthCssPx, height: projector.heightCssPx };
  const cells = new Map<string, Set<string>>();
  const cellKey = (box: ScreenRect) => Math.floor((box.x + box.width / 2) / cellWidth) + '/' + Math.floor((box.y + box.height / 2) / cellHeight);
  for (const [index, input] of inputs.entries()) {
    if (!('floorLabel' in input) || !input.floorLabel) continue;
    const hint = input.floorLabel;
    const key = hint.kind === 'level' ? hint.point + ':el' : input.id;
    const preferred = input.id === selectedId || ('point' in hint && hint.point === point);
    let group = groups.get(key);
    if (!group) {
      const rank = preferred ? 4 : { room: 3, door: 2, wall: 1, level: 0 }[hint.kind];
      group = { indices: [], boxes: [], rank, far: false };
      groups.set(key, group);
    }
    group.indices.push(index);
    const row = layouts[index]!;
    const box = row.labelBounds;
    if (!row.derived.formattedLabel.trim() || box.width <= 0 || !touches(box, viewport)) continue;
    group.boxes.push(box);
    if (hint.kind === 'level' && input.textHeightM && input.textHeightM < levelMinPx * projector.worldPerPixelAt(input.labelAnchor)) {
      group.far = true;
    }
    const cell = cellKey(box);
    if (!cells.has(cell)) cells.set(cell, new Set());
    cells.get(cell)!.add(key);
  }
  const ordered = [...groups.values()].sort((a, b) => b.rank - a.rank);
  const kept: ScreenRect[] = [];
  const used = new Map<string, number>();
  let result: LayoutResult[] | undefined;
  for (const group of ordered) {
    const dense = group.boxes.some(box => cells.get(cellKey(box))!.size > maxGroups);
    const overlaps = group.boxes.some(a => kept.some(b => touches(a, b)));
    const crowded = group.far && group.boxes.some((box, i) => group.boxes.slice(i + 1).some(b => touches(box, b)));
    const budgetFull = group.rank <= 1 && group.boxes.some(box => (used.get(cellKey(box)) ?? 0) >= maxGroups);
    const collapse = group.rank < 4 && (overlaps || crowded || (dense && (budgetFull || group.far)));
    if (!collapse) {
      for (const cell of new Set(group.boxes.map(cellKey))) used.set(cell, (used.get(cell) ?? 0) + 1);
      kept.push(...group.boxes);
      continue;
    }
    result ??= [...layouts];
    for (const i of group.indices) {
      const row = layouts[i]!;
      result[i] = emptyLayout(row.dimensionId, row.labelPinned, row.derived.formattedLabel,
        overlaps || crowded ? 'overlap' : 'dense-tag');
    }
  }
  return result ?? layouts;
}
