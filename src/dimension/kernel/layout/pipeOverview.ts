import { isTagBillboardPlan, planTagBillboard, tagPlacementOrder, type PlannedTag } from './tagBillboard';

import type { LayoutContext } from './context';
import type { InteractionState } from '../types';
import type { Input } from './shared/pipeGeometry';

// Reserve most of the drawing for the model and dimension rows. Count the
// body and a line-high corridor from each label back to its target.
const MAX_COVERAGE = 0.16;

// A single branch shows every card. Multi-branch overviews only guarantee
// reference cards. Compact the guaranteed cards before folding any others.
function compactPipeCards(
  inputs: readonly Input[], tags: PlannedTag[], ctx: LayoutContext,
  interactions: ReadonlyMap<string, InteractionState>,
): PlannedTag[] {
  const subjects = new Set<string>();
  for (const { index, plan } of tags) {
    const input = inputs[index]!;
    if (plan.onScreen && 'pipe3d' in input && input.pipe3d === 'tag' && input.pipeSubject) {
      subjects.add(input.pipeSubject);
      if (subjects.size > 1) break;
    }
  }
  const cards = new Set<number>();
  let area = 0;
  for (const { index, plan } of tags) {
    const input = inputs[index]!;
    if (!plan.onScreen || !('pipe3d' in input) || input.pipe3d !== 'tag'
      || !input.tag || (!input.tag.pipeReference && (!input.pipeSubject || subjects.size !== 1))
      || !input.canGroup || interactions.get(input.id) === 'selected') continue;
    const { width, height } = plan.candidates[0]!;
    area += width * height;
    cards.add(index);
  }
  if (cards.size < 2 || area <= 0.2 * ctx.projector.widthCssPx * ctx.projector.heightCssPx) return tags;
  return tags.map(tag => {
    if (!cards.has(tag.index)) return tag;
    const input = inputs[tag.index]!;
    if (!('tag' in input) || !input.tag) return tag;
    const interaction = interactions.get(tag.id) ?? 'normal';
    const plan = planTagBillboard(input, input.tag, { ...ctx, interaction }, true);
    return isTagBillboardPlan(plan) ? { ...tag, plan } : tag;
  });
}

export function planPipeOverview(
  inputs: readonly Input[], tags: PlannedTag[], ctx: LayoutContext,
  interactions: ReadonlyMap<string, InteractionState>,
): PlannedTag[] {
  const { projector, theme } = ctx;
  const budget = projector.widthCssPx * projector.heightCssPx * MAX_COVERAGE;
  if (!(budget > 0)) return tags;
  const planned = compactPipeCards(inputs, tags, ctx, interactions);
  const groups = new Map<string, PlannedTag[]>();
  const required: PlannedTag[] = [];
  let area = 0;
  let leaderSpace = 0;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const tag of tagPlacementOrder(planned)) {
    const input = inputs[tag.index]!;
    if (!('pipe3d' in input) || input.pipe3d !== 'tag' || !input.pipeSubject || !input.tag || !tag.plan.onScreen) {
      required.push(tag);
      continue;
    }
    const box = tag.plan.candidates[0]!;
    const length = theme.tag.standoffPx[input.tag.style];
    const cost = box.width * box.height + theme.tag.textHeightPx * length;
    const coverage = cost / budget;
    area += cost;
    // Half a line of clearance between adjacent leader exits.
    leaderSpace += 1.5 * theme.tag.textHeightPx;
    const { x, y } = projector.project(tag.plan.anchor);
    x0 = Math.min(x0, x - length - box.width / 2);
    y0 = Math.min(y0, y - length - box.height / 2);
    x1 = Math.max(x1, x + length + box.width / 2);
    y1 = Math.max(y1, y + length + box.height / 2);
    const group = groups.get(input.pipeSubject) ?? [];
    groups.set(input.pipeSubject, group);
    if (input.canGroup && !input.tag.pipeReference && interactions.get(tag.id) !== 'selected') {
      group.push({ ...tag, overview: 'optional', coverage });
    } else {
      required.push({ ...tag, overview: 'required', coverage });
    }
  }
  // Bundled anchors can saturate a small part of a large viewport.
  const footprint = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  // Reserve a text-height of separation for each leader crossing the
  // congested area. Narrow cards alone underestimate that demand.
  if (groups.size < 2 || (area <= budget && leaderSpace ** 2 <= Math.min(budget, footprint / 2))) return planned;

  // Round-robin in stable order. Charge the budget only after a successful
  // placement, so one obstructed branch cannot take all the space.
  const branches = [...groups.values()];
  let order = 0;
  for (let n = 0; branches.some(group => n < group.length); n++) {
    for (const group of branches) {
      const tag = group[n];
      if (tag) required.push({ ...tag, order: ++order });
    }
  }
  return required;
}
