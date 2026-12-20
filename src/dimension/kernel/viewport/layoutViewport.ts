import { resolveLabelCollisions } from '../collision/resolveLabelCollisions';
import { placeRouteLabels, type RouteLabels } from '../collision/routeLabels';
import { HIT_INDEX_CELL_PX, buildHitIndex, type HitIndex } from '../hit/hitIndex';
import { arrangeFloorLabels, floorOverview } from '../layout/architecturalLabels';
import { clearPipeText } from '../layout/clearPipeText';
import { declutterOverlaps } from '../layout/declutterPolicy';
import { arrangeFlatPipeLabels } from '../layout/flatPipeLabels';
import { focusedPipeRows } from '../layout/focusedPipeRows';
import { layoutDimension } from '../layout/layoutDimension';
import { emptyLayout } from '../layout/linear';
import { markOcclusion } from '../layout/occlusionPolicy';
import { placePipeCaptions } from '../layout/pipeCaptions';
import { avoidPipeStrokes } from '../layout/pipeClearance';
import { arrangePipeDimensions } from '../layout/pipeDimensions';
import { planPipeOverview } from '../layout/pipeOverview';
import { projectLayoutSnapshot } from '../layout/shared/projectLayoutSnapshot';
import { arrangeSupportChains } from '../layout/supportChains';
import {
  collectTagObstacles,
  isTagBillboardPlan,
  placeTagBillboards,
  planTagBillboard,
  type PlannedTag,
} from '../layout/tagBillboard';

import type { LayoutContext } from '../layout/context';
import type {
  DimensionDisplayMode,
  ExplicitLayoutInput,
  InteractionState,
  LayoutObstacleSource,
  LayoutResult,
  NormalizedDimensionInput,
  OcclusionSource,
  ScreenRect,
} from '../types';

export type ViewportLayoutBatch = Readonly<{
  layouts: readonly LayoutResult[];
  hitIndex: HitIndex;
}>;

/** 相机运动期间 GPU 仍画已发布的三维图元。只更新二维快照，不重排标签、重算 LOD 或切换来源。 */
export function reprojectLayouts(
  layouts: readonly LayoutResult[],
  { projector, font, theme }: Pick<LayoutContext, 'projector' | 'font' | 'theme'>,
): ViewportLayoutBatch {
  const projected = layouts.map(layout => projectLayoutSnapshot(layout, { projector, font, theme }));
  return {
    layouts: projected,
    hitIndex: buildHitIndex(projected, HIT_INDEX_CELL_PX, {
      x: 0, y: 0, width: projector.widthCssPx, height: projector.heightCssPx,
    }),
  };
}

export type ViewportLayoutOptions = Readonly<{
  routeLabels?: RouteLabels;
  /**
   * Model component boxes around the billboard tags; omitted = the tags only
   * keep clear of labels and dimension strokes.
   */
  obstacles?: LayoutObstacleSource;
  /**
   * Ray-cast seam for the inspection pass; omitted = nothing is ever flagged
   * occluded (inspection then paints everything at its visible alpha).
   */
  occlusion?: OcclusionSource;
  /** Defaults to `engineering`: no occlusion probing at all. */
  displayMode?: DimensionDisplayMode;
  pipePriority?: readonly string[];
  pipeProjections?: ReadonlyMap<string, import('../geometry/pipeProjection').PipeProjection>;
}>;

export function layoutViewport(
  inputs: readonly (NormalizedDimensionInput | ExplicitLayoutInput)[],
  baseContext: Omit<LayoutContext, 'interaction'>,
  interactionById: ReadonlyMap<string, InteractionState>,
  options: ViewportLayoutOptions = {},
): ViewportLayoutBatch {
  const normalContext: LayoutContext = {
    ...baseContext,
    interaction: 'normal',
  };
  // A picked pipe detail is readable until deselection. Include the
  // direction notes of its angle even if they precede the main arc.
  const selected = interactionById.size
    ? inputs.find(input => 'pipe3d' in input && input.pipe3d && interactionById.get(input.id) === 'selected')
    : undefined;
  const angle = selected && 'pipe3d' in selected && selected.pipe3d === 'angle'
    ? selected.declutter?.group : undefined;
  const priority = options.pipePriority?.filter(id => !inputs.some(i =>
    'declutter' in i && i.declutter?.parentId === id)) ?? [];
  const pickedId = interactionById.size ? inputs.find(input => interactionById.get(input.id) === 'selected')?.id : undefined;
  const overview = floorOverview(inputs, baseContext.projector, pickedId);
  const raw = new Array<LayoutResult>(inputs.length);
  const requests: PlannedTag[] = [];
  for (const [index, input] of inputs.entries()) {
    if (overview?.has(input.id) && 'lines' in input) {
      raw[index] = emptyLayout(input.id, input.labelPinned, input.formattedLabel, 'dense-tag');
      continue;
    }
    if (priority.includes(input.id) && 'dimension3d' in input && input.dimension3d) {
      raw[index] = emptyLayout(input.id, input.labelPinned, input.formattedLabel);
      continue;
    }
    const interaction = interactionById.get(input.id) ?? 'normal';
    const context = interaction === 'normal'
      ? normalContext
      : { ...normalContext, interaction };
    // Billboard tags are placed after everything else is known (see below);
    // until then they hold their slot with an empty layout.
    if ('tag' in input && input.tag) {
      const planned = planTagBillboard(input, input.tag, context);
      if (isTagBillboardPlan(planned)) {
        requests.push({ index, id: input.id, plan: planned });
        raw[index] = emptyLayout(input.id, input.labelPinned, input.formattedLabel);
      } else {
        raw[index] = planned;
      }
      continue;
    }
    const reveal = selected && 'lines' in input && input.lod && (input === selected
      || (angle && input.declutter?.movable && input.declutter.group === angle));
    raw[index] = layoutDimension(reveal ? { ...input, lod: undefined } : input, context);
  }
  // Solver-placed 3D dimension labels are elided pairwise before the moving
  // declutter runs, so a hidden label neither moves anyone nor claims space;
  // billboard tags then take the first candidate position clear of the
  // surviving labels, of the dimension strokes, of the component boxes the
  // host reports around them, and of each other. Both screen grids (label
  // occupancy, hit index) only cover the viewport: what projects beyond it
  // — a vertex near the camera plane lands at 1e5–1e9 px — is neither
  // registered nor queried, so a close-up or a not-yet-framed camera cannot
  // blow the grids up (all-pipes sweep, 2026-09-14).
  const viewport: ScreenRect = {
    x: 0,
    y: 0,
    width: baseContext.projector.widthCssPx,
    height: baseContext.projector.heightCssPx,
  };
  const hasPipes = inputs.some(input => 'pipe3d' in input && input.pipe3d
    && !(input.dimension3d && priority.includes(input.id)));
  const tags = hasPipes
    ? planPipeOverview(inputs, requests, normalContext, interactionById)
    : requests;
  const visible = hasPipes
    ? arrangePipeDimensions(inputs, raw, normalContext, interactionById, viewport, selected?.id)
    : declutterOverlaps(raw);
  const decluttered = hasPipes
    ? avoidPipeStrokes(inputs, raw, visible, baseContext, viewport, tags.flatMap(({ plan, overview }) => {
      if (!plan.pipeLeader || overview === 'optional') return [];
      const { x, y } = baseContext.projector.project(plan.anchor);
      return [[x, y] as const];
    }))
    : visible;
  // Reserve the measured rows before choosing billboard positions and leader routes.
  const arranged = priority.length
    ? focusedPipeRows(inputs, priority, decluttered, baseContext, viewport, !!selected, options.obstacles, options.pipeProjections)
    : decluttered;
  // Angle groups also need the fixed controls when no tags were requested.
  const obstacles = !tags.length && hasPipes && options.obstacles?.overlays
    ? { overlays: options.obstacles.overlays().filter(o => o.width > 0 && o.height > 0) }
    : collectTagObstacles(arranged, tags, baseContext.projector, options.obstacles);
  const placed = resolveLabelCollisions(
    placeTagBillboards(
      arranged,
      tags,
      obstacles,
      baseContext.theme.tag,
      baseContext.font,
    ),
    viewport,
    baseContext.theme.declutter,
  );
  const refined = hasPipes
    ? placePipeCaptions(inputs, placed, tags, baseContext, viewport, obstacles)
    : placed;
  const cleared = hasPipes ? clearPipeText(inputs, refined, baseContext, viewport) : refined;
  // Inspection (S4): once every record has its final geometry, ask the host
  // which of them sit behind model geometry; the painter fades those.
  const flat = arrangeFlatPipeLabels(inputs, cleared, viewport, pickedId);
  const supports = arrangeSupportChains(inputs, flat, viewport, pickedId);
  const floor = arrangeFloorLabels(inputs, supports, baseContext.projector, pickedId);
  const routed = placeRouteLabels(floor, viewport, options.routeLabels,
    options.routeLabels ? options.obstacles?.overlays?.() : undefined, interactionById);
  const layouts = options.displayMode === 'inspection' && options.occlusion
    ? markOcclusion(routed, baseContext.projector, options.occlusion, baseContext.theme)
    : routed;
  return { layouts, hitIndex: buildHitIndex(layouts, HIT_INDEX_CELL_PX, viewport) };
}
