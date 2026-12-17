/**
 * E3D Positioning Control pick layer, two-dimensional: **pick filter** × **pick type**.
 *
 * Source: E3D 3.1 PMLLIB `edgposcntrl.pmlobj` (`loadPicks`: `picks[1..8]`,
 * `pickTypes[1..7]`, default values, `intermediate` = Significant Snaps),
 * `edgpick.pmlobj` (`std*` descriptions), `edgpicktype.pmlobj` (`set*` prompt
 * tokens), `edgstate.pmlobj` (`prompt()` composition).
 *
 * The labels are E3D's own gadget strings — kept verbatim so the Web prompt
 * reads like the E3D command line (`Measure distance start (Snap) Snap :`).
 *
 * Prompt composition (`EDGSTATE.prompt()`):
 *   `<pickPacket.prompt> <pickType.prompt> (<pick.prompt>) [WP] [Offset] [Snap] :`
 *   - `pickPacket.prompt`  = the command ("Measure distance")
 *   - `pickType.prompt`    = the step ("start" / "end")
 *   - `pick.prompt`        = the **pick type** token ("Snap" / "Cursor" / "Mid-Point" /
 *                            "Distance[100]" / "Fraction[2]" / "Proportion[0.5]" /
 *                            "Intersection[1]") — in parentheses
 *   - trailing `Snap`      = `!!edgPosCntrl.intermediate` (Significant Snaps) is on
 * The pick **filter** (Any / Element / …) never appears in the prompt.
 */

/** `EDGPOSCNTRL.loadPicks` `picks[1..8]`, in E3D list order. */
export const MEASUREMENT_PICK_FILTER_IDS = [
  'any',
  'element',
  'aid',
  'pline',
  'ppoint',
  'screen',
  'graphics',
  'external',
] as const;

export type MeasurementPickFilterId = (typeof MEASUREMENT_PICK_FILTER_IDS)[number];

/** 中文界面名称。过滤器标识和命令提示词仍与 E3D 兼容。 */
export const MEASUREMENT_PICK_FILTER_LABELS: Readonly<Record<MeasurementPickFilterId, string>> = {
  any: '常用',
  element: '构件',
  aid: '辅助线面',
  pline: '型材线',
  ppoint: '连接点',
  screen: '屏幕',
  graphics: '网格',
  external: '外部模型',
};

/** What each filter admits in E3D, for tooltips. */
export const MEASUREMENT_PICK_FILTER_HINTS: Readonly<Record<MeasurementPickFilterId, string>> = {
  any: '捕捉构件、连接点、设计点和型材线等',
  element: '捕捉构件原点、关键点或直管轴线',
  aid: '选择本次绘制的辅助线或辅助面',
  pline: '选择型材的目录线',
  ppoint: '捕捉构件连接点或设计点',
  screen: '取光标下的模型表面点',
  graphics: '优先捕捉网格边，否则取面',
  external: '外部几何或点云',
};

/** `EDGPOSCNTRL.loadPicks` `pickTypes[1..7]`, in E3D list order. */
export const MEASUREMENT_PICK_TYPE_IDS = [
  'snap',
  'distance',
  'midpoint',
  'fraction',
  'proportion',
  'intersect',
  'exact',
] as const;

export type MeasurementPickTypeId = (typeof MEASUREMENT_PICK_TYPE_IDS)[number];

/** 拾取方式的界面名称。 */
export const MEASUREMENT_PICK_TYPE_LABELS: Readonly<Record<MeasurementPickTypeId, string>> = {
  snap: '就近捕捉',
  distance: '定距',
  midpoint: '中点',
  fraction: '等分',
  proportion: '比例',
  intersect: '交点',
  exact: '光标位置',
};

export const MEASUREMENT_PICK_TYPE_HINTS: Readonly<Record<MeasurementPickTypeId, string>> = {
  snap: '捕捉最近的显著点或端点',
  distance: '从近端沿线量取距离，或沿连接点方向偏移',
  midpoint: '取线段中点',
  fraction: '等分线段，取最近的分点',
  proportion: '从近端按比例取点',
  intersect: '依次选择线或面。若前两项都是面，再选一项。',
  exact: '取光标对应的位置',
};

/** Which pick types carry an input value (`pickTypesInput[n]`). */
export const MEASUREMENT_PICK_TYPE_VALUE_KEY: Readonly<
  Partial<Record<MeasurementPickTypeId, keyof MeasurementPickTypeValues>>
> = {
  distance: 'distanceMm',
  fraction: 'fraction',
  proportion: 'proportion',
};

/** `pickTypesValue[2|4|5]`; Distance is kept in mm like the E3D `!!distanceFmt` gadget. */
export type MeasurementPickTypeValues = Readonly<{
  distanceMm: number;
  fraction: number;
  proportion: number;
}>;

export const DEFAULT_MEASUREMENT_PICK_TYPE_VALUES: MeasurementPickTypeValues = {
  distanceMm: 0,
  fraction: 2,
  proportion: 0.5,
};

/**
 * Availability of each filter / type in the Web today. `placeholder` entries
 * are shown greyed out with the reason (plan 2026-09-12 Phase A: External is
 * parked; Aid became available with the session aid store, §7 Q3, 2026-09-14).
 */
export type MeasurementPickAvailability =
  | Readonly<{ available: true }>
  | Readonly<{ available: false; reason: string }>;

export const MEASUREMENT_PICK_FILTER_AVAILABILITY: Readonly<
  Record<MeasurementPickFilterId, MeasurementPickAvailability>
> = {
  any: { available: true },
  element: { available: true },
  aid: { available: true },
  pline: { available: true },
  ppoint: { available: true },
  screen: { available: true },
  graphics: { available: true },
  external: { available: false, reason: '暂不支持拾取外部模型' },
};

export const MEASUREMENT_PICK_TYPE_AVAILABILITY: Readonly<
  Record<MeasurementPickTypeId, MeasurementPickAvailability>
> = {
  snap: { available: true },
  distance: { available: true },
  midpoint: { available: true },
  fraction: { available: true },
  proportion: { available: true },
  intersect: { available: true },
  exact: { available: true },
};

/**
 * E3D Positioning Control (`edgnewpositioning.pmlfrm` `setPickGadgets` 193–201): picking a
 * filter lights exactly one filter button and sets every pick-type button
 * `active = not pickIndex inset(5,6)` — under **Ppoint** (5) and **Screen** (6) the pick type
 * has nothing to refine (a P-point *is* the position; Screen returns the point under the
 * cursor), so the type row is greyed out. The type itself is left as it was (`pickTypeIndex`
 * unchanged) and the prompt still shows its token (`… (Snap) Snap :`, golden MD §40.8).
 * Prompt matrix **D8** (user 2026-09-17): the Web bar follows.
 */
export function measurementPickTypeSelectable(filter: MeasurementPickFilterId): boolean {
  return filter !== 'ppoint' && filter !== 'screen';
}

/** Tooltip suffix for the greyed pick-type buttons (D8). */
export const MEASUREMENT_PICK_TYPE_INERT_REASON = '连接点和屏幕取点无需设置拾取方式';

/**
 * E3D Pick Settings → Sections & Walls → **Significant Snap Points** (`edgpicksettings.pmlfrm`
 * toggles `Fittings / Joints / Nodes` → `!!edgTypes.pLine.fitting / joint / node`). With
 * Significant Snaps on, `EDGPLINE.snapLine` collects the section's `FITT` (fitting),
 * `SJOI SUBJ` (joint) and `SNOD` (node) members, projects them onto the p-line and lets
 * Snap / Distance / Proportion / Fraction act on the sub-segment under the cursor.
 */
export type MeasurementSignificantSnapPoints = Readonly<{
  fitting: boolean;
  joint: boolean;
  node: boolean;
}>;

export const MEASUREMENT_SIGNIFICANT_SNAP_POINT_IDS = ['fitting', 'joint', 'node'] as const;

export type MeasurementSignificantSnapPointId = (typeof MEASUREMENT_SIGNIFICANT_SNAP_POINT_IDS)[number];

/** E3D gadget strings (`toggle .fitting 'Fittings'` …) and the members each one collects. */
export const MEASUREMENT_SIGNIFICANT_SNAP_POINT_LABELS: Readonly<Record<MeasurementSignificantSnapPointId, string>> = {
  fitting: '配件',
  joint: '接头',
  node: '节点',
};

export const MEASUREMENT_SIGNIFICANT_SNAP_POINT_HINTS: Readonly<Record<MeasurementSignificantSnapPointId, string>> = {
  fitting: '按配件位置分段',
  joint: '按接头位置分段',
  node: '按节点位置分段',
};

/**
 * `EDGPLINE` constructor: `cut / fitting / joint / node` all start `false`. (The E3D Pick
 * Settings form shows the `EDGSCTN` defaults — `node = true` — and copies them onto
 * `edgTypes.pLine` only when the user presses Apply; until then the Pline handler is
 * unsegmented, which is the behaviour mirrored here.)
 */
export const DEFAULT_MEASUREMENT_SIGNIFICANT_SNAP_POINTS: MeasurementSignificantSnapPoints = {
  fitting: false,
  joint: false,
  node: false,
};

export type MeasurementPickLayerConfig = Readonly<{
  filter: MeasurementPickFilterId;
  pickType: MeasurementPickTypeId;
  values: MeasurementPickTypeValues;
  /** `!!edgPosCntrl.intermediate` — E3D default true. */
  significantSnaps: boolean;
  /**
   * E3D Pick Settings → Sections & Walls → **Pline End Position**: `EDGPLINE.cut`.
   * `false` = "Uncut (Intersect with cutplane)" → the p-line is `PLSTART → PLEND` (the
   * `POSS` / `POSE` section planes); `true` = "Cut (Use end preparation)" → `PLSTCUT → PLENCUT`
   * (the ends prepared by `DRNS` / `DRNE`). Applies to every use of the p-line as a line:
   * Snap ends, Mid-Point / Fraction / Proportion / Distance, Intersect and Perpendicular-to.
   */
  plineCut: boolean;
  /** Which section members split the p-line when Significant Snaps is on (see the type). */
  significantSnapPoints: MeasurementSignificantSnapPoints;
}>;

/**
 * E3D defaults: Measure's `stdPosition` pick is `Any`; `pickTypeIndex = 1` (Snap);
 * `intermediate = true`; `EDGPLINE.cut / fitting / joint / node = false`.
 */
export const DEFAULT_MEASUREMENT_PICK_LAYER: MeasurementPickLayerConfig = {
  filter: 'any',
  pickType: 'snap',
  values: DEFAULT_MEASUREMENT_PICK_TYPE_VALUES,
  significantSnaps: true,
  plineCut: false,
  significantSnapPoints: DEFAULT_MEASUREMENT_SIGNIFICANT_SNAP_POINTS,
};

/** Rebuild the Significant Snap Points toggles from persisted / untrusted input. */
export function normalizeMeasurementSignificantSnapPoints(raw: unknown): MeasurementSignificantSnapPoints {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const pick = (id: MeasurementSignificantSnapPointId): boolean => (
    typeof input[id] === 'boolean' ? (input[id] as boolean) : DEFAULT_MEASUREMENT_SIGNIFICANT_SNAP_POINTS[id]
  );
  return { fitting: pick('fitting'), joint: pick('joint'), node: pick('node') };
}

/** Any of the three toggles on — `EDGPLINE.snapLine` returns the whole line otherwise. */
export function anySignificantSnapPointEnabled(points: MeasurementSignificantSnapPoints): boolean {
  return points.fitting || points.joint || points.node;
}

function isFilterId(value: unknown): value is MeasurementPickFilterId {
  return typeof value === 'string' && (MEASUREMENT_PICK_FILTER_IDS as readonly string[]).includes(value);
}

function isPickTypeId(value: unknown): value is MeasurementPickTypeId {
  return typeof value === 'string' && (MEASUREMENT_PICK_TYPE_IDS as readonly string[]).includes(value);
}

function finiteOr(raw: unknown, fallback: number): number {
  const parsed = typeof raw === 'string' && raw.trim() === '' ? Number.NaN : Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * PML `FORMAT` with `dp 0` as the Positioning Control input gadget applies it when it is
 * read back: nearest integer, halves away from zero (E3D 3.1 live, 2026-09-17: 2.4 → 2,
 * 2.5 → 3, 2.6 → 3, 1.5 → 2, 3.5 → 4, 0.4 → 0, 0.6 → 1, 1.9 → 2). No clamp — `0` is a
 * legal E3D value (`Fraction[0]`, the kernel loop then never runs).
 */
function roundLikeIntegerFmt(value: number): number {
  const rounded = Math.sign(value) * Math.round(Math.abs(value));
  return rounded === 0 ? 0 : rounded;
}

/**
 * Normalise pick-type values: Distance / Proportion are kept as typed (E3D `EDGPOSCNTRL.setInput`
 * stores `gadget.val` into `pickTypesValue[n]`, `edgposcntrl.pmlobj` 1482); non-numeric input
 * falls back to the E3D default. **Fraction is rounded to the nearest integer on input**: the
 * pad's `text .input is REAL format !!edgFormat` runs with `!!integerFmt` (dp 0) while Fraction
 * is selected, and `gadget.val` already comes back rounded — so E3D's prompt, input echo and
 * kernel all see the same integer (live 2026-09-17, golden MD §40: typing 2.5 gives
 * `Fraction[3]`, the box redisplays `3`, the pick lands on a third). Prompt matrix D2,
 * option (a) decided 2026-09-17 (supersedes `d-269`, which had matched the source-reading
 * `Fraction[2.5]` that only a direct write to `pickTypesValue[4]` produces).
 */
export function normalizeMeasurementPickTypeValues(
  raw: Partial<Record<keyof MeasurementPickTypeValues, unknown>> | null | undefined,
): MeasurementPickTypeValues {
  const distanceMm = finiteOr(raw?.distanceMm, DEFAULT_MEASUREMENT_PICK_TYPE_VALUES.distanceMm);
  const fraction = roundLikeIntegerFmt(finiteOr(raw?.fraction, DEFAULT_MEASUREMENT_PICK_TYPE_VALUES.fraction));
  const proportion = finiteOr(raw?.proportion, DEFAULT_MEASUREMENT_PICK_TYPE_VALUES.proportion);
  return { distanceMm, fraction, proportion };
}

/** Rebuild a config from persisted / untrusted input; unknown ids fall back to E3D defaults. */
export function normalizeMeasurementPickLayer(raw: unknown): MeasurementPickLayerConfig {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const filter = isFilterId(input.filter) && MEASUREMENT_PICK_FILTER_AVAILABILITY[input.filter].available
    ? input.filter
    : DEFAULT_MEASUREMENT_PICK_LAYER.filter;
  const pickType = isPickTypeId(input.pickType) && MEASUREMENT_PICK_TYPE_AVAILABILITY[input.pickType].available
    ? input.pickType
    : DEFAULT_MEASUREMENT_PICK_LAYER.pickType;
  return {
    filter,
    pickType,
    values: normalizeMeasurementPickTypeValues(
      input.values as Partial<Record<keyof MeasurementPickTypeValues, unknown>> | undefined,
    ),
    significantSnaps: typeof input.significantSnaps === 'boolean'
      ? input.significantSnaps
      : DEFAULT_MEASUREMENT_PICK_LAYER.significantSnaps,
    plineCut: typeof input.plineCut === 'boolean' ? input.plineCut : DEFAULT_MEASUREMENT_PICK_LAYER.plineCut,
    significantSnapPoints: normalizeMeasurementSignificantSnapPoints(input.significantSnapPoints),
  };
}

/** PML `REAL.string()`-like rendering for the prompt token (no trailing zeros). */
function formatPromptReal(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return Number(value.toFixed(6)).toString();
}

/**
 * `pick.prompt` set by `EDGPICKTYPE.set*` — the parenthesised token of the E3D prompt.
 * `Intersection[n]` carries the pick ordinal (`!this.minor`); pass `intersectPickIndex`.
 */
export function measurementPickTypePromptToken(
  pickType: MeasurementPickTypeId,
  values: MeasurementPickTypeValues = DEFAULT_MEASUREMENT_PICK_TYPE_VALUES,
  intersectPickIndex = 1,
): string {
  switch (pickType) {
    case 'snap':
      return 'Snap';
    case 'exact':
      return 'Cursor';
    case 'midpoint':
      return 'Mid-Point';
    case 'distance':
      return `Distance[${formatPromptReal(values.distanceMm)}]`;
    case 'fraction':
      // `'Fraction[' & pickTypesValue[4] & ']'` (`edgpicktype.pmlobj` 1889): the stored value
      // as-is — which is already the dp-0 rounded integer from the input gadget
      // (`normalizeMeasurementPickTypeValues`; prompt matrix D2 (a), 2026-09-17).
      return `Fraction[${formatPromptReal(values.fraction)}]`;
    case 'proportion':
      return `Proportion[${formatPromptReal(values.proportion)}]`;
    case 'intersect':
      return `Intersection[${intersectPickIndex}]`;
    default:
      return 'Snap';
  }
}

export type MeasurementPromptInput = Readonly<{
  /** Command title, e.g. `距离测量` (E3D `Measure distance`). */
  command: string;
  /** Step ordinal / total / hint, e.g. `第 2/2 步 选择终点` (E3D `end`). */
  stepIndex: number;
  stepTotal: number;
  stepHint?: string | null;
  /** Parenthesised pick type token (`measurementPickTypePromptToken`). */
  pickTypeToken: string;
  /** Appends the E3D `Snap` flag when Significant Snaps is on. */
  significantSnaps: boolean;
  /**
   * E3D `pickType.positioning`. Default `true` (`stdPosition`: Measure distance / angle…).
   * `false` for `stdGraphics` picks — Angle 2 Lines (`measureLineAngleArc`): its EDGPICK has no
   * `prompt`, so the `(<token>)` segment is dropped, and `isPositionMode()` is false, so none of
   * the ` WP` / ` Offset` / ` Snap` tails are appended → `Measure angle between lines first line :`
   * (`docs/verification/e3d-measure-prompt-matrix.md` D1, decided 2026-09-16).
   */
  positioning?: boolean;
  /** Current snap target text (E3D shows the picked element after the colon). */
  target?: string | null;
  /** Web-only trailer such as `；点空白取消当前点选`. */
  trailer?: string | null;
}>;

/**
 * Web rendering of `EDGSTATE.prompt()`:
 * `距离测量 · 第 2/2 步 选择终点 (Mid-Point) Snap : ELBO P-Point #1；点空白取消当前点选`;
 * non-positioning (`stdGraphics`) picks: `两线夹角 · 第 1/2 步 选择第一条线 : …`.
 */
export function formatMeasurementPrompt(input: MeasurementPromptInput): string {
  const step = [`第 ${input.stepIndex}/${input.stepTotal} 步`, input.stepHint?.trim()]
    .filter((part): part is string => Boolean(part))
    .join(' ');
  const positioning = input.positioning ?? true;
  const pickType = positioning ? ` (${input.pickTypeToken})` : '';
  const flags = positioning && input.significantSnaps ? ' Snap' : '';
  const target = input.target?.trim() ? ` ${input.target.trim()}` : '';
  return `${input.command} · ${step}${pickType}${flags} :${target}${input.trailer ?? ''}`;
}

/**
 * Feature class of a pick candidate — the E3D `EDGPOSITIONDATA.type` the filter
 * tests against (`PPOINT` / `PLINE` / `ELEMENT` / `TUBING` / `GRAPHICS` / `DESIGNAID` / `3D_LINE`).
 */
export type MeasurementPickFeature =
  | 'ppoint'
  /** E3D `DPOINT`: a design point (`DPSE` → `DPCA` / `DPCY`) of a design element, picked with the P-points. */
  | 'dpoint'
  | 'pline'
  | 'element'
  /** Implied tube of a branch, picked as its centre-line (`EDGTUBING.line`). */
  | 'tubing'
  | 'surface'
  | 'graphics-line'
  | 'graphics-plane'
  | 'aid'
  | 'external';

/**
 * Whether the active filter × pick type lets a candidate of `feature` be picked.
 *
 * - `Any` is E3D `EDGPICK.stdAny` — "Standard pick interpreter for **Element,
 *   Ppoint or Pline**" (`inMode = 'pany'`). It does **not** pick detail graphics
 *   (facet edges / facets need `stdGraphics`, `inMode = 'pickdetail'`), aids
 *   (`stdAid`) or external geometry (`stdExternal`). A pick on a bare surface
 *   returns the **element** (TUBING / ELEMENT), never a surface position; the one
 *   pick type whose result *is* the point under the cursor is `Cursor`
 *   (`edgTypes.attribute(noun).exact()`). So the Web surface point is admitted under
 *   `Any` only with `Cursor`, exactly like `Element`. (Until 2026-09-16 `Any` admitted
 *   it under every pick type as the free-surface stand-in; at 0 px / priority 40 it
 *   then out-ranked the tube axis, whose `rayHit` candidate only sits at the 18 px
 *   aperture edge — golden MD §35 补采. Free-surface picking is `Cursor` or `Screen`.)
 * - `Element` + `Cursor` admits the surface point for the same reason, and only there.
 * - `TUBING` is what the element pick modes (`pany` / `pick`, `EDGPICKDATA.viewData`
 *   `data[1]`) return when the cursor is on an implied tube, so the tube axis is
 *   admitted under `Any` and `Element` — never under `Pline` / `Ppoint` / `Graphics`.
 * - `DPOINT` (design points) come back from the same P-point pick modes as `PPOINT`
 *   (`stdPpoint` → `data.type eq 'DPOINT'`, `splcreatweld.pmlfrm`), so they are admitted
 *   wherever P-points are: `Any` and `Ppoint`.
 */
export function measurementPickFilterAdmits(
  filter: MeasurementPickFilterId,
  pickType: MeasurementPickTypeId,
  feature: MeasurementPickFeature,
): boolean {
  switch (filter) {
    case 'any':
      return feature === 'element' || feature === 'ppoint' || feature === 'dpoint' || feature === 'pline' || feature === 'tubing'
        || (feature === 'surface' && pickType === 'exact');
    case 'element':
      return feature === 'element' || feature === 'tubing' || (feature === 'surface' && pickType === 'exact');
    case 'ppoint':
      return feature === 'ppoint' || feature === 'dpoint';
    case 'pline':
      return feature === 'pline';
    case 'graphics':
      return feature === 'graphics-line' || feature === 'graphics-plane';
    case 'screen':
      return feature === 'surface';
    case 'aid':
      return feature === 'aid';
    case 'external':
      return feature === 'external';
    default:
      return false;
  }
}
