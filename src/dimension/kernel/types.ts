export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];

export type ScreenRect = Readonly<{
  x: number;
  y: number;
  width: number;
  height: number;
}>;

/** Axis-aligned Design Space box (metres). */
export type DesignBox = Readonly<{
  min: Vec3;
  max: Vec3;
}>;

/**
 * A convex Design Space volume billboard tags keep clear of — a model
 * component's bounding box in any orientation, given by its corners (the
 * kernel projects them and works with their convex hull on screen).
 */
export type LayoutObstacle = Readonly<{
  corners: readonly Vec3[];
}>;

/**
 * Host seam the viewport layout asks what the billboard tags of one view
 * must keep clear of besides labels and dimension strokes (「标签避让管件」,
 * 2026-09-13). Both parts are optional:
 * - `query` answers with every component box intersecting the Design Space
 *   region, in any order; the kernel projects them and keeps the tag bodies
 *   clear of their outlines.
 * - `overlays` answers with the screen rectangles fixed on the viewport (an
 *   axis gizmo, a legend), in the projector's CSS px; a tag body under one
 *   of them would be as unreadable as one over a value.
 */
export type LayoutObstacleSource = Readonly<{
  query?(region: DesignBox): readonly LayoutObstacle[];
  overlays?(): readonly ScreenRect[];
}>;

/**
 * How the viewport presents dimensions relative to the model (S4,
 * 2026-09-13). `engineering` (default) draws every dimension in full over
 * the model, isometric-drawing style; `inspection` fades dimensions whose
 * value sits behind model geometry from the current camera, so a reviewer
 * can tell the near side from the far side without hiding anything.
 */
export type DimensionDisplayMode = 'engineering' | 'inspection';

/**
 * Host seam the inspection pass asks whether model geometry stands between
 * the camera and a dimension (「inspection 淡化」, 2026-09-13): true when
 * visible geometry meets the Design Space segment `from → to` more than
 * `toleranceM` short of `to`. The kernel never reads a depth buffer or a
 * bounding box for this — the host answers with a real ray cast, so the
 * result is exact for the model it draws and identical for identical
 * camera / model states.
 */
export type OcclusionSource = Readonly<{
  isSegmentBlocked(
    from: Vec3,
    to: Vec3,
    toleranceM: number,
    hints?: OcclusionProbeHints,
  ): boolean;
}>;

/**
 * What the inspection pass knows about a probe point that the host needs to
 * answer fairly. `subject`: the probe sits on or inside the model object
 * the record names — a tag's anchor (an elbow's corner point, a valve's
 * origin, a connection at the pipe's bore centre), a weld mark's weld point
 * (on the bore axis, inside the WELD component's own bead and the pipe wall)
 * — and `subject` is that object as the host knows it (the refno the record
 * id carries). Geometry of `subject` itself, and any body the anchor lies
 * inside, must not count as hiding the record — only *other* geometry
 * between the camera and the anchor does. `onModel`: the probe sits on the
 * model without naming an object (a branch head / tail card's anchor at the
 * pipe end): only the second exclusion applies — bodies the anchor lies
 * inside (the tube whose end it is, the fitting bolted to it) do not hide
 * it. Both absent for a dimension's value text, which stands in free space
 * off the pipe.
 */
export type OcclusionProbeHints = Readonly<{
  subject?: string;
  onModel?: boolean;
}>;

export type InteractionState = 'normal' | 'hovered' | 'selected';
export type DimensionSemanticRole =
  | 'normal'
  | 'external'
  | 'external-reference'
  | 'invalid'
  | 'approximate';

/** Per-primitive stroke style; overrides the role-derived dash when set. */
export type DimensionLineStyle = 'solid' | 'dashed' | 'dash-dot';

export type ScreenLinePart =
  | 'dimension'
  | 'extension'
  | 'projection'
  | 'leader'
  | 'arc'
  | 'arrow'
  /**
   * Tag body: a billboard tag's card / frame / pill and its fill, or the frame
   * a flat label draws around one of its rows (`ExplicitLayoutInput.labelFrame`).
   */
  | 'tag';

/**
 * Palette hint for the strokes and fills of a billboard tag (「标签卡片」,
 * 2026-09-12): the painter and the SVG export take colour and stroke width
 * from `theme.tag` instead of the role colour. Interaction roles
 * (hovered / selected) still win, so a highlighted tag reads as such.
 */
export type SceneTone =
  | 'tag-text'
  | 'tag-muted-text'
  | 'tag-border'
  | 'tag-frame'
  | 'tag-leader'
  | 'tag-fill';

export type ScreenLine = Readonly<{
  kind: 'line';
  from: Vec2;
  to: Vec2;
  part: ScreenLinePart;
  styleRole: string;
  lineStyle?: DimensionLineStyle;
  tone?: SceneTone;
}>;

/**
 * One connected polyline path (projected design-space arc/circle). Kept as a
 * single primitive so dash patterns flow continuously along the whole path
 * (ADR 0042).
 */
export type ScreenPath = Readonly<{
  kind: 'path';
  points: readonly Vec2[];
  closed: boolean;
  part: ScreenLinePart;
  styleRole: string;
  lineStyle?: DimensionLineStyle;
  tone?: SceneTone;
}>;

export type ScreenMarkerShape = 'circle' | 'cross';

/** Screen-pixel sized symbol anchored at a projected design-space point. */
export type ScreenMarker = Readonly<{
  kind: 'marker';
  at: Vec2;
  shape: ScreenMarkerShape;
  radiusPx: number;
  part: string;
  styleRole: string;
  lineStyle?: DimensionLineStyle;
}>;

export type ScreenGlyphRun = Readonly<{
  kind: 'glyph-run';
  text: string;
  origin: Vec2;
  capHeightPx: number;
  bounds: ScreenRect;
  unrotatedBounds?: ScreenRect;
  rotationRad?: number;
  rotationCenter?: Vec2;
  styleRole: string;
  tone?: SceneTone;
  /**
   * Set for 3D (framed) text: the screen images of the frame points
   * `(0,0) (1,0) (1,1) (0,1)` in cap-height units — x along the baseline
   * from its centre, y up — i.e. the run's perspective as the homography
   * from frame coordinates to the screen. Consumers that can draw
   * perspective text (SVG export) send the unit glyph strokes through it;
   * `origin` / `capHeightPx` / `rotationRad` remain the view-plane
   * approximation for those that cannot.
   */
  perspective?: readonly [Vec2, Vec2, Vec2, Vec2];
}>;

export type LayoutPrimitive =
  | ScreenLine
  | ScreenPath
  | ScreenMarker
  | ScreenGlyphRun;

/**
 * One design-space anchor plus a constant view-plane offset. The shader
 * projects the anchor with the active camera, then applies the CSS-pixel
 * offset in clip space, matching SolveSpace's view-facing presentation.
 */
export type SceneVertex = Readonly<{
  anchor: Vec3;
  offsetPx: Vec2;
}>;

export type SceneLine = Readonly<{
  kind: 'scene-line';
  from: SceneVertex;
  to: SceneVertex;
  part: ScreenLinePart;
  styleRole: string;
  lineStyle?: DimensionLineStyle;
  tone?: SceneTone;
}>;

export type ScenePath = Readonly<{
  kind: 'scene-path';
  points: readonly SceneVertex[];
  closed: boolean;
  part: ScreenLinePart;
  styleRole: string;
  lineStyle?: DimensionLineStyle;
  tone?: SceneTone;
}>;

export type SceneTriangle = Readonly<{
  kind: 'scene-triangle';
  points: readonly [SceneVertex, SceneVertex, SceneVertex];
  part: 'arrow';
  styleRole: string;
}>;

/**
 * Filled convex polygon (triangle fan over `points`, ≥ 3 vertices) painted
 * underneath every stroke — the body of a billboard tag card or the dot that
 * marks the point its leader points at. Projects to one closed path for the
 * collision / SVG snapshot.
 */
export type SceneFill = Readonly<{
  kind: 'scene-fill';
  points: readonly SceneVertex[];
  part: ScreenLinePart;
  styleRole: string;
  tone: SceneTone;
}>;

export type SceneMarker = Readonly<{
  kind: 'scene-marker';
  at: SceneVertex;
  shape: ScreenMarkerShape;
  radiusPx: number;
  part: string;
  styleRole: string;
  lineStyle?: DimensionLineStyle;
}>;

/**
 * Design-space frame for text that lies in a 3D plane instead of the view
 * plane (「三维尺寸呈现」 running dimensions, 2026-09-12): glyph strokes are
 * traced in cap-height units and mapped to `origin + x · xAxis + y · yAxis`,
 * so the run takes the camera's perspective like any other scene geometry.
 */
export type SceneTextFrame = Readonly<{
  /** Baseline centre of the run. */
  origin: Vec3;
  /** One cap height along the reading direction. */
  xAxis: Vec3;
  /** One cap height towards the top of the glyphs. */
  yAxis: Vec3;
}>;

export type SceneGlyphRun = Readonly<{
  kind: 'scene-glyph-run';
  text: string;
  at: SceneVertex;
  capHeightPx: number;
  rotationRad: number;
  styleRole: string;
  /**
   * When set, the run is 3D text in this frame; `at`, `capHeightPx` and
   * `rotationRad` are its view-plane approximation (SVG export, hit bounds).
   */
  frame?: SceneTextFrame;
  tone?: SceneTone;
  /** 开启屏幕空间文字的底层白色描边光晕（`STROKE_HALO_DEPTH`），防深色/半透明背景重影。 */
  halo?: boolean;
}>;

export type ScenePrimitive =
  | SceneLine
  | ScenePath
  | SceneTriangle
  | SceneFill
  | SceneMarker
  | SceneGlyphRun;

export type HitRegion =
  | Readonly<{
      kind: 'segment';
      from: Vec2;
      to: Vec2;
      widthPx: number;
      part: string;
    }>
  | Readonly<{
      kind: 'rect';
      rect: ScreenRect;
      part: string;
    }>;

export type LayoutResult = Readonly<{
  dimensionId: string;
  /** Authoritative 3D/view-plane representation consumed by the scene painter. */
  scenePrimitives: readonly ScenePrimitive[];
  /**
   * Projected compatibility snapshot for collision, hit testing, and SVG,
   * in step with `scenePrimitives` (a `scene-triangle` projects to its three
   * edges, everything else to one primitive) and clipped to the view frustum
   * the way the painter's GPU clips the scene: a stroke is cut where it
   * leaves the frustum, a primitive clipped entirely keeps its slot as an
   * empty stand-in (`isClippedPrimitive`).
   */
  primitives: readonly LayoutPrimitive[];
  hitRegions: readonly HitRegion[];
  labelBounds: ScreenRect;
  labelPinned: boolean;
  derived: Readonly<{
    /**
     * 布局前校验没过（#68 `validation.ts` 的稳定错误码）：图元为空是因为几何在当前视向下画不出，
     * 不是退回了一份错的几何。
     */
    validationErrors?: readonly string[];
    /** 本次排版无法安全移位或断线时保留的冲突对象。 */
    pipeConflicts?: readonly string[];
    valueM?: number;
    valueRad?: number;
    formattedLabel: string;
    /**
     * Set when the explicit layout was elided by level-of-detail rules
     * (`ExplicitLayoutInput.lod`): the primitives are empty on purpose, not
     * because the geometry failed.
     */
    lodHidden?: ExplicitLodHiddenReason;
    /**
     * Set by the 3D dimension layout: the projected value-text quad and the
     * rank `declutterOverlaps` uses to decide which of two overlapping labels
     * stays (S1 pairwise declutter, 2026-09-12). Higher rank wins.
     */
    declutter?: Readonly<{
      rank: number;
      quad: readonly [Vec2, Vec2, Vec2, Vec2];
      /**
       * Layouts sharing a group win or lose together (`ExplicitLayoutInput.declutter`);
       * absent = the layout is a group of its own.
       */
      group?: string;
      /** Host dimension id a companion note (e.g. `+50` adjustweld) follows (#141). */
      parentId?: string;
      /** Allow screen-space glyph shifting for 3D angle groups before eliding (#141). */
      movable?: boolean;
      /** Screen-space shift relative to candidate 0 so companion notes follow (#141). */
      shiftPx?: Vec2;
    }>;
    /**
     * Set by the billboard tag layout: the body rectangle on screen and the
     * placement candidate it took (0 = preferred position; the viewport's
     * placement pass picks a later one to clear dimension values and other
     * tags).
     */
    tag?: Readonly<{
      /** A negative index denotes a position fitted between the planned rays. */
      candidate: number;
      body: ScreenRect;
      /** The model object the tag names (`ExplicitTagInput.subject`), when known. */
      subject?: string;
    }>;
    /**
     * Set by the explicit layout from `ExplicitLayoutInput.subject`: the
     * model object the record sits on (a weld mark's WELD component), for
     * the inspection pass.
     */
    subject?: string;
    /**
     * Set by the inspection pass (`markOcclusion`, display mode
     * `inspection`): model geometry stands between the camera and the
     * record's probe point — a dimension's value text; the anchor of a tag
     * or weld mark, other than the object it names (`subject`, when known)
     * and bodies enclosing the anchor — so the painter fades the whole
     * record to `theme.inspection.occludedAlpha`. Absent in `engineering`
     * mode.
     */
    occluded?: boolean;
  }>;
}>;

/**
 * `overlap`: the label collided with a higher-ranked 3D dimension label and
 * was elided by `declutterOverlaps` (not moved — solver placement stays
 * authoritative). `detail-far`: a `detail` tier input on a view that is not
 * a close-up yet.
 */
export type ExplicitLodHiddenReason =
  | 'secondary-far'
  | 'detail-far'
  | 'pipe-far'
  | 'pipe-other'
  | 'pipe-single'
  | 'pipe-density'
  | 'pipe-detail'
  | 'pipe-outside'
  | 'dense-tag'
  | 'short-line'
  | 'overlap';

/**
 * Level-of-detail hints for dense explicit sources (S3, 2026-09-12). Opt-in
 * per input: sources that must always draw (measurements) simply omit it.
 */
export type ExplicitLodInput = Readonly<{
  /**
   * `secondary` (e.g. MBD ATTA sub-dimensions, elbow elevation tags) is
   * elided while the source text height (`textHeightM`) projects below
   * `theme.lodSecondaryMinPx` — a display gate kept separate from the
   * `sourceTextHeightMinPx` legibility floor (2026-10-29), because a source's
   * declared `cheight` differs by an order of magnitude between branches.
   * `detail` (slope marks, skew aids, the branch name) only appears on a
   * close-up, once the source text height projects at `theme.lodDetailMinPx`
   * or above — the three tiers are the far / mid / near levels of the
   * reference drawing style.
   */
  tier?: 'primary' | 'secondary' | 'detail';
  /**
   * Elide the whole dimension when its projected dimension line is shorter
   * than `theme.lodMinLineToLabelRatio` label widths — the value could not be
   * read against its own line anyway.
   */
  hideShort?: boolean;
}>;

export type NormalizedDimensionBase = Readonly<{
  id: string;
  role: DimensionSemanticRole;
  labelPinned: boolean;
  authoritativeText?: string;
  /** 外部记录可同时是估算或过期值，文字已由来源标明精度和状态。 */
  textSource?: 'external';
  /** 为屏幕空间标注文字绘制白色描边光晕底衬。 */
  textHalo?: boolean;
}>;

/** 记录里存的设计系方向（#68）；布局用它们做与视向有关的预校验，缺省时按端点 / 轴推。 */
export type NormalizedDimensionDirections = Readonly<{
  dimensionDirection?: Vec3;
  projectionDirection?: Vec3;
  /** 尺寸平面里垂直于尺寸方向的单位向量（`side = 1` 那一侧）；只在方向是 `explicit` 且带平面时给。 */
  offsetDirection?: Vec3;
}>;

export type NormalizedDimensionInput =
  | (NormalizedDimensionBase &
      Readonly<{
        kind: 'linear';
        a: Vec3;
        b: Vec3;
        placement: Readonly<{ offsetM: number; labelT: number; side: 1 | -1 }>;
        directions?: NormalizedDimensionDirections;
      }>)
  | (NormalizedDimensionBase &
      Readonly<{
        kind: 'projected';
        a: Vec3;
        b: Vec3;
        axis: Vec3;
        placement: Readonly<{ offsetM: number; labelT: number; side: 1 | -1 }>;
        directions?: NormalizedDimensionDirections;
      }>)
  | (NormalizedDimensionBase &
      Readonly<{
        kind: 'angular';
        vertex: Vec3;
        rayA: Vec3;
        rayB: Vec3;
        placement: Readonly<{
          radiusM?: number;
          labelT: number;
          arcChoice: 'minor' | 'major';
          orthogonalSnap?: boolean;
        }>;
        /** 创建时定下的角度平面法向。缺省时布局用两条射线的叉积。 */
        planeNormal?: Vec3;
      }>)
  | (NormalizedDimensionBase &
      Readonly<{
        kind: 'radial';
        center: Vec3;
        rim: Vec3;
        normal: Vec3;
        display: 'radius' | 'diameter';
        placement: Readonly<{ leaderDirection: Vec3; labelDistanceM: number }>;
      }>)
  | (NormalizedDimensionBase &
      Readonly<{
        kind: 'chain';
        anchors: readonly Vec3[];
        placement: Readonly<{ offsetM: number; labelT: number; side: 1 | -1 }>;
        showOverall: boolean;
        directions?: NormalizedDimensionDirections;
      }>);

/** Design-space arc; omit both angles for a full circle (radians otherwise). */
export type ExplicitArcInput = Readonly<{
  center: Vec3;
  normal: Vec3;
  radiusM: number;
  startAngle?: number;
  endAngle?: number;
  part?: ScreenLinePart;
  style?: DimensionLineStyle;
}>;

export type ExplicitMarkerInput = Readonly<{
  at: Vec3;
  shape: ScreenMarkerShape;
  radiusPx?: number;
  style?: DimensionLineStyle;
}>;

/**
 * Screen-scaled filled arrowhead at `tip`, its body laid along the projected
 * direction from `tip` towards `towards`. For external sources that carry no
 * arrow geometry of their own; sources that do (MBD `arrow_lines`) go through
 * `arrowLines`, which draws the source strokes with a legibility floor instead
 * (ADR 0048, ADR 0056).
 */
export type ExplicitArrowInput = Readonly<{
  tip: Vec3;
  towards: Vec3;
  /** Point the head inwards from outside the extension lines (small dims). */
  outside?: boolean;
}>;

export type ExplicitTextInput = Readonly<{
  text: string;
  anchor: Vec3;
  /**
   * Screen-space line index below the anchor (0 = at the anchor). Used to
   * stack the lines of a multi-line label without inventing design-space
   * offsets.
   */
  stackIndex?: number;
  /**
   * Design-space baseline direction. The layout projects it and flips the run
   * into the readable half-turn; omit for viewport-horizontal text.
   */
  along?: Vec3;
}>;

/**
 * A multi-line label drawn as one block centred on `labelAnchor` (MBD
 * `label` / `aid_text`: the solver puts `position` at the centre of the whole
 * text block, plant-mbd field dictionary ruling 8). `formattedLabel` is the
 * first row and `rows` the rest, top to bottom; every row runs along the
 * label's baseline (`labelAlong`). Rows sit `lineAdvance` cap heights apart
 * across that baseline: along the text plane's `up` as it projects at the
 * anchor when the source declares one (PML stacks MLABEL rows along
 * −`text_up`), else along the run's own screen up. The pitch follows the cap
 * height the rows are drawn at, so on a face-on view of an unclamped source
 * text height row k lands exactly on
 * `labelAnchor + up · ((n − 1) / 2 − k) · lineAdvance · textHeightM`.
 */
export type ExplicitLabelBlockInput = Readonly<{
  rows: readonly string[];
  /** Row pitch as a multiple of the cap height. */
  lineAdvance: number;
  /** Design-space up of the text plane; omitted = no text plane, rows stack on screen. */
  up?: Vec3;
}>;

/**
 * A frame around one row of a label as the row is drawn: PML `drawframe`, the
 * 位号 box around the name of a component name tag (plant-mbd draws it as four
 * `aid_line`s `<label id>:frame:0..3`, which the adapter folds into this).
 * PML keeps the box ch/10 clear of the text; the kernel keeps it a tenth of
 * the drawn cap height clear of the row's glyph box on every side, so the
 * frame grows with text lifted to the legibility floor, turns with the
 * baseline and never comes out smaller than the text. A leader from the label
 * starts on it.
 */
export type ExplicitLabelFrameInput = Readonly<{
  /** The row it wraps: 0 = `formattedLabel`, k = `labelBlock.rows[k − 1]`. */
  row: number;
}>;

/**
 * The label of the 3D presentation, for an input whose flat label lies in a
 * text plane the source declares (MBD `angle_dim` `text_dir` / `text_up`):
 * one run of `text` along `along`, standing in for `formattedLabel`,
 * `labelAlong` and `labelBlock`, so the 3D presentation draws the label as if
 * no plane were declared.
 */
export type ExplicitLabel3dInput = Readonly<{
  text: string;
  /** Design-space baseline, projected like `labelAlong`. */
  along: Vec3;
}>;

/**
 * A solver-authored running dimension presented as true 3D annotation
 * (reference drawing style, 2026-09-12; design target in
 * `docs/design/mbd-annotation-mockup-2026-09-12/README.md`). The kernel
 * rebuilds the dimension line, extension lines, arrowheads and value text in
 * Design Space, offset from the pipe along the solver's `dim_dir` in
 * multiples of the text height `h`, so the annotation clears the pipe body
 * and keeps drawing proportions at every camera distance. The solver's
 * value, segmentation, main/atta row and along-line text position are kept;
 * only the standoff from the pipe changes.
 */
export type ExplicitDimension3dInput = Readonly<{
  /** Pipe centre-line points the extension lines start from, start end first. */
  from: Vec3;
  to: Vec3;
  /** Unit direction from the pipe towards the dimension line (solver `dim_dir`). */
  direction: Vec3;
  /** Centre line → pipe surface along `direction` (Design metres). */
  surfaceM: number;
  /** Solver row, 0 = innermost. */
  row: number;
  /**
   * The solver already placed the text outside the extension lines (PML
   * `sepSmallDim`); which end it sits beyond. Omitted = the kernel decides
   * from the projected sizes.
   */
  outside?: 'start' | 'end';
}>;

/**
 * Body of a billboard tag: `card` = white rounded card with a grey border
 * (end-point coordinate blocks), `frame` = white box with a dark frame
 * (component name tags), `pill` = borderless white pill with muted text
 * (elbow / bend elevations, branch name).
 */
export type ExplicitTagStyle = 'card' | 'frame' | 'pill';

export type ExplicitTagLine = Readonly<{
  text: string;
  /** Only shown on a close-up (source text height ≥ `theme.lodDetailMinPx`) when the input carries `lod`. */
  detail?: boolean;
}>;

/**
 * A solver-authored text tag presented as a screen-facing billboard with a
 * 3D anchor (reference drawing style, 2026-09-12; design target in
 * `docs/design/mbd-annotation-mockup-2026-09-12/README.md` rule 6). The
 * kernel sizes the body from its text lines, stands it off the anchor on
 * screen (away from the pipe, biased upwards) and draws a leader from the
 * anchor to the nearest body edge. The viewport's placement pass may move
 * the body to another candidate position to keep it clear of dimension
 * values and other tags; the anchor and the text never change.
 */
export type ExplicitTagInput = Readonly<{
  style: ExplicitTagStyle;
  /** Text lines, top to bottom, left-aligned. */
  lines: readonly ExplicitTagLine[];
  /**
   * Design-space point the leader points at (the pipe feature the tag
   * describes); omitted = the tag hangs off `labelAnchor` without a leader.
   */
  target?: Vec3;
  /**
   * Unit direction (Design Space) away from the pipe body at `target`, e.g.
   * along the pipe out of its open end. Omitted = the kernel uses the
   * direction from `target` to the solver's `labelAnchor`.
   */
  away?: Vec3;
  /**
   * The model object the tag names, as the host knows it (plant-mbd: the
   * refno in `…:tag:elbo:<refno>` / `…:tag:name:<refno>` /
   * `…:tag:connection:<refno>` / `…:tag:bend:<refno>` …). Opaque to the
   * kernel; the inspection pass hands it to the host's occlusion seam so
   * that object's own geometry does not count as hiding the tag. Omitted
   * (branch head / tail cards, the branch name) = the anchor is still probed
   * as a point on the model: only bodies it lies inside are left out
   * (`OcclusionProbeHints.onModel`).
   */
  subject?: string;
  /** 当前支管没有线性尺寸时，卡片中唯一的端点参考。 */
  pipeReference?: boolean;
  /** Mark `target` with a filled dot. */
  dot?: boolean;
}>;

export type ExplicitLayoutInput = Readonly<{
  /** 分级显示开启时，原位管道读数与随附图元的共同身份。 */
  flatPipe?: Readonly<{ key: string; rank: number }>;
  floorLabel?: import('./layout/architecturalLabels').FloorLabel;
  supportChain?: { key: string; priority: number };
  /** 三维管道归属键，与标牌所指的管件编号相互独立。 */
  pipeSubject?: string;
  /** 来源包只有支架定位尺寸。手动隐藏主尺寸不会改变这个标志。 */
  pipeAttaOnly?: boolean;
  /** 允许密集总览收纳辅助标牌，端点参考只能调整行距和坐标排列。 */
  canGroup?: boolean;
  /** 管道三维避让的呈现提示，平贴时与 dimension3d、tag 一并去掉。 */
  pipe3d?: 'dimension' | 'tag' | 'slope' | 'angle' | 'skew';
  id: string;
  role: DimensionSemanticRole;
  labelPinned: boolean;
  formattedLabel: string;
  /** 为屏幕空间标注文字绘制白色描边光晕底衬。 */
  textHalo?: boolean;
  lines: readonly Readonly<{
    from: Vec3;
    to: Vec3;
    part: ScreenLinePart;
    style?: DimensionLineStyle;
  }>[];
  labelAnchor: Vec3;
  /** Design-space baseline direction for the primary label. */
  labelAlong?: Vec3;
  /**
   * Source arrow strokes, one segment per wing: `from` is the tip on the
   * dimension line, `to` the wing base. Drawn 1:1; a wing that projects
   * shorter than `theme.arrowLineMinLengthPx` is stretched on screen about
   * `from`, keeping its projected direction (ADR 0056).
   */
  arrowLines: readonly Readonly<{ from: Vec3; to: Vec3 }>[];
  arrows?: readonly ExplicitArrowInput[];
  arcs?: readonly ExplicitArcInput[];
  markers?: readonly ExplicitMarkerInput[];
  /** Additional glyph runs, e.g. extra lines of a multi-line label. */
  texts?: readonly ExplicitTextInput[];
  /**
   * Lay the label out as a block of rows centred on `labelAnchor` (see
   * `ExplicitLabelBlockInput`); its padded bounds are the label's bounds.
   * Omitted = `formattedLabel` alone at the anchor, `texts` on their own.
   */
  labelBlock?: ExplicitLabelBlockInput;
  /**
   * Frame one row of the label (see `ExplicitLabelFrameInput`). Flat
   * presentation only: a billboard tag (`tag`) ignores it, its body being the
   * frame.
   */
  labelFrame?: ExplicitLabelFrameInput;
  /**
   * Design-space text height (metres) declared by the source, e.g. the MBD
   * group `cheight_mm` after `source_to_design`. When present, the label cap
   * height and the arrow-stroke legibility floor follow its projection at the
   * label anchor, clamped to `theme.sourceTextHeightMinPx..MaxPx`; absent
   * means the fixed `theme.textHeightPx`.
   */
  textHeightM?: number;
  /** Level-of-detail hints; omitted = always draw. */
  lod?: ExplicitLodInput;
  /**
   * Where the value text sits relative to its dimension line (Q6, 2026-10-30).
   *
   * `interrupted` (default) is the engineering convention the kernel has
   * always drawn: the text sits centred on the line and the line is broken
   * around the label box. `above` lifts the text clear of the line along the
   * line's screen normal and leaves the line whole — the ISO-style reading,
   * offered as a mode because GB / ASME both accept the interrupted one.
   *
   * Only single-line labels qualify: a label that carries extra rows
   * (`texts`, `labelBlock`) falls back to `interrupted`, because lifting a
   * stack would push its lower rows back onto the line. Omitted means
   * `interrupted`, so every existing caller keeps its exact pixels.
   */
  labelPresentation?: 'interrupted' | 'above';
  /**
   * The model object the record sits on or inside, as the host knows it
   * (plant-mbd: the WELD component's refno in `…:weld:mark:<refno>`, whose
   * weld point lies on the bore axis inside its own bead and the pipe wall).
   * Opaque to the kernel; the inspection pass hands it to the host's
   * occlusion seam so that object's own geometry, and any body the anchor
   * lies inside, do not count as hiding the record (`OcclusionProbeHints`).
   * Omitted = the record is probed plainly (a dimension's value text stands
   * in free space). A billboard tag names its object in `tag.subject`.
   */
  subject?: string;
  /**
   * Present the input as a 3D running dimension (see
   * `ExplicitDimension3dInput`); `lines` / `arrowLines` / `labelAnchor` are
   * then the solver's original geometry, kept for the legacy presentation.
   */
  dimension3d?: ExplicitDimension3dInput;
  /**
   * Present the input as a billboard tag (see `ExplicitTagInput`);
   * `formattedLabel` / `texts` / `lines` / `labelAnchor` are then the solver's
   * flat text and leader, kept for the legacy presentation.
   */
  tag?: ExplicitTagInput;
  /**
   * Draw the label as the 3D presentation's run (see `ExplicitLabel3dInput`);
   * `formattedLabel` / `labelAlong` / `labelBlock` are then the flat label in
   * the source's text plane, kept for the legacy presentation.
   */
  label3d?: ExplicitLabel3dInput;
  /**
   * Take part in the pairwise declutter (`declutterOverlaps`) that the 3D
   * running dimensions go through: the text box competes by `rank` (higher
   * wins); in 3D presentation a colliding loser tries candidate positions
   * before being elided (`lodHidden = 'overlap'`, ADR 0057 rev, #141).
   * Records sharing a `group` win, move, or lose together; a companion note
   * with `parentId` follows its host dimension's visibility and shift.
   */
  declutter?: Readonly<{
    rank: number;
    group?: string;
    parentId?: string;
    movable?: boolean;
  }>;
}>;
