import { intervalInQuad } from '../geometry/inkQuad';
import { rectsOverlap } from '../geometry/screenGeometry';
import { EPSILON, lerp3 } from '../vec';

import { declutterAlternates, declutterOverlaps, registerDeclutterAlternates } from './declutterPolicy';
import { layoutDimension3d } from './dimension3d';
import { onScreen, type Input } from './shared/pipeGeometry';
import { rectCorners } from './shared/screen';

import type { LayoutContext } from './context';
import type { ExplicitDimension3dInput, ExplicitLayoutInput, InteractionState, LayoutResult, ScreenRect } from '../types';

type PipeRow = ExplicitLayoutInput & { dimension3d: ExplicitDimension3dInput };
type Candidate = { index: number; input: PipeRow; pixels: number };
type ContextFor = (input: PipeRow) => LayoutContext;

function pipeRow(input: Input): input is PipeRow {
  return 'pipe3d' in input && input.pipe3d === 'dimension' && !!input.dimension3d;
}

// Only an all-ATTA package can be represented by a secondary reading.
function representsPipe(input: PipeRow) {
  return !input.lod?.tier || input.lod.tier === 'primary'
    || (input.lod.tier === 'secondary' && input.pipeAttaOnly);
}

function visibleSpan(input: PipeRow, { projector }: LayoutContext, viewport: ScreenRect) {
  const a = projector.project(input.dimension3d.from);
  const b = projector.project(input.dimension3d.to);
  if (![a, b].every(p => Number.isFinite(p.x) && Number.isFinite(p.y) && p.depth >= -1 && p.depth <= 1)) return 0;
  const span = intervalInQuad({ from: [a.x, a.y], to: [b.x, b.y] }, rectCorners(viewport), 0);
  if (!span) return 0;
  return Math.hypot(a.x - b.x, a.y - b.y) * (span[1] - span[0]);
}

/** If no reading survives on a branch, try the longest visible span.
 * A support-only branch retains its secondary rank even at a distance. */
function recoverShortRuns(
  inputs: readonly Input[], raw: LayoutResult[], contextFor: ContextFor, viewport: ScreenRect,
) {
  const deferred = new Map<number, LayoutResult>();
  const longest = new Map<string, Candidate>();
  const shown = new Set<string>();

  for (const [index, input] of inputs.entries()) {
    if (!pipeRow(input) || !input.pipeSubject || !input.formattedLabel
      || !representsPipe(input)) continue;
    const key = input.pipeSubject;
    const layout = raw[index]!;
    if (layout.primitives.length && rectsOverlap(layout.labelBounds, viewport)) shown.add(key);
    if (shown.has(key) || (!layout.primitives.length && layout.derived.lodHidden !== 'short-line'
      && !(input.pipeAttaOnly && layout.derived.lodHidden === 'secondary-far'))) continue;
    const pixels = visibleSpan(input, contextFor(input), viewport);
    if (!pixels) continue;
    const best = longest.get(key);
    if (pixels > EPSILON && (!best || pixels > best.pixels || (pixels === best.pixels && input.id < best.input.id))) {
      longest.set(key, { index, input, pixels });
    }
  }
  for (const [key, { index, input }] of longest) {
    if (shown.has(key)) continue;
    // A very large solver row can put the entire reading outside the
    // viewport when the legibility floor expands the source row spacing.
    const row = { ...input, lod: { ...input.lod, hideShort: false } };
    const context = contextFor(input);
    const recovered = layoutDimension3d(row, input.dimension3d, context, input.pipeAttaOnly);
    if (!recovered.primitives.length) continue;
    let fitted = recovered;
    if (!onScreen(recovered.labelBounds, viewport)) {
      const compact = layoutDimension3d(row, { ...input.dimension3d, row: 0 }, context, input.pipeAttaOnly);
      const candidate = fitRow(compact, viewport);
      if (candidate) fitted = candidate;
      else if (raw[index]!.primitives.length) continue;
    }
    // A rescued secondary must not displace another pipe's visible row.
    if (input.pipeAttaOnly) deferred.set(index, fitted);
    else raw[index] = fitted;
  }
  return deferred;
}

function fitRow(row: LayoutResult, viewport: ScreenRect) {
  if (!row.primitives.length) return;
  if (onScreen(row.labelBounds, viewport)) return row;
  for (const alternate of declutterAlternates(row, 'stroke')) {
    if (alternate.primitives.length && onScreen(alternate.labelBounds, viewport)) {
      return registerDeclutterAlternates(alternate, pass => declutterAlternates(row, pass));
    }
  }
  return undefined;
}

/** Decide visibility at the source scale, then cap oversized visible rows
 * (including arrows and extensions). Keep the original compound rows intact.
 * The stroke pass needs the resized base geometry for its lazy alternatives. */
export function arrangePipeDimensions(
  inputs: readonly Input[], raw: LayoutResult[], ctx: LayoutContext,
  interactionById: ReadonlyMap<string, InteractionState>, viewport: ScreenRect, selectedId?: string,
): readonly LayoutResult[] {
  const contextFor = (input: PipeRow) => ({ ...ctx, interaction: interactionById.get(input.id) ?? 'normal' });
  if (selectedId) {
    const index = inputs.findIndex(input => input.id === selectedId);
    const input = inputs[index];
    if (input && pipeRow(input) && !onScreen(raw[index]!.labelBounds, viewport)) {
      const spec = { ...input.dimension3d, row: 0 };
      const cap = ctx.theme.sourceTextHeightMaxPx * ctx.projector.worldPerPixelAt(lerp3(spec.from, spec.to, 0.5));
      const textHeightM = input.textHeightM && cap > 0 ? Math.min(input.textHeightM, cap) : input.textHeightM;
      const row = layoutDimension3d({ ...input, textHeightM, lod: undefined }, spec, contextFor(input));
      raw[index] = fitRow(row, viewport) ?? raw[index]!;
    }
  }
  const deferred = recoverShortRuns(inputs, raw, contextFor, viewport);
  const first = declutterOverlaps(deferred.size ? [...raw] : raw, selectedId);
  for (const [index, row] of deferred) raw[index] = row;
  const represented = new Set<string>();
  const missing = new Map<string, number>();
  for (const [i, input] of inputs.entries()) {
    if (!pipeRow(input) || !input.pipeSubject || !representsPipe(input)) continue;
    const current = first[i]!;
    const visible = current.primitives.length && rectsOverlap(current.labelBounds, viewport);
    if (visible) represented.add(input.pipeSubject);
    else if (raw[i]!.primitives.length && rectsOverlap(raw[i]!.labelBounds, viewport)) {
      const previous = missing.get(input.pipeSubject);
      if (previous === undefined || input.id < inputs[previous]!.id) missing.set(input.pipeSubject, i);
    }
  }
  // Allow the stroke/ink pass to find a connected fallback for the last
  // reading of a pipe, without displacing another pipe's only value.
  const restore = new Set<string>();
  for (const [key, i] of missing) if (!represented.has(key)) restore.add(inputs[i]!.id);
  const visible = restore.size ? first.map((item, index) => {
    const original = raw[index]!;
    return restore.has(original.dimensionId) || restore.has(original.derived.declutter?.parentId ?? '')
      ? original : item;
  }) : first;
  const parents = new Set<string>();
  for (const input of inputs) {
    if ('declutter' in input && input.declutter?.parentId) parents.add(input.declutter.parentId);
  }
  let adjusted: LayoutResult[] | undefined;
  const resized = new Set<number>();
  for (const [index, input] of inputs.entries()) {
    const current = visible[index]!;
    if (!pipeRow(input) || !current.primitives.length || parents.has(input.id)) continue;
    const { from, to } = input.dimension3d;
    const cap = ctx.theme.sourceTextHeightMaxPx * ctx.projector.worldPerPixelAt(lerp3(from, to, 0.5));
    const resize = input.textHeightM && cap > 0 && cap < input.textHeightM;
    const context = contextFor(input);
    const recover = !onScreen(current.labelBounds, viewport) && visibleSpan(input, context, viewport) > EPSILON;
    if (!resize && !recover) continue;
    const rowInput = {
      ...input, textHeightM: resize ? cap : input.textHeightM, lod: { ...input.lod, hideShort: false },
    };
    let row = resize ? layoutDimension3d(rowInput, input.dimension3d, context, input.pipeAttaOnly) : raw[index]!;
    let candidate = fitRow(row, viewport);
    if (!candidate && recover && input.dimension3d.row > 0) {
      row = layoutDimension3d(rowInput, { ...input.dimension3d, row: 0 }, context, input.pipeAttaOnly);
      candidate = fitRow(row, viewport);
    }
    if (!candidate) continue;
    adjusted ??= [...visible];
    adjusted[index] = candidate;
    raw[index] = row;
    resized.add(index);
  }
  if (!adjusted) return visible;
  // Do not apply an existing host offset twice to its companions, nor
  // allow a presentation-only second pass to elide a surviving value.
  return declutterOverlaps(adjusted, selectedId).map((row, i) => {
    const input = inputs[i]!;
    if (!resized.has(i) && !('declutter' in input && input.declutter?.movable)) return visible[i]!;
    return row.primitives.length && onScreen(row.labelBounds, viewport) ? row : adjusted[i]!;
  });
}
