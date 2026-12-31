// Document data model. Everything is plain, serializable data (no functions,
// no class instances) so it can go straight into the store, undo stack and
// the .tcad file. Model units are millimetres; angles are radians, CCW.
import type { AiNote } from "./aiNotes";
import type { FixingSettings } from "./fixings";
import type { PanelDetails } from "./panelDetails";
import type { SectionSettings } from "./wallSection";
import type { PanelLayout } from "./panels";
import type { ElevationRecipe } from "../state/elevations";
import type { WallCutRecipe } from "../state/framedWalls";
import type { FoundationRecipe } from "../state/foundations";
import type { InteriorRecipe } from "../state/interiors";
import type { FramingRecipe } from "../state/framings";
import type { TypesRecipe } from "../state/openingTypes";
import type { SectionRecipe } from "../state/sections";
import type { RoofSpec } from "./roof";
import type { SolidsRecipe } from "./solidItems";
import type { Picture } from "./picture";
import type { CutFixes } from "./cutFixes";
import type { Underlay } from "./underlay";
import type { Vec2 } from "./vec";

export type Id = string;

export type Justify = "center" | "left" | "right";

/** A cap drawn at an open end of a line, arc, polyline, curve or partial ellipse. */
export type LineEnding = "arrow" | "open" | "tick" | "dot";

export interface StyleRef {
  /** Pen weight in mm on paper (0.13 – 2.00). */
  penWeight?: number;
  /** Named dash pattern (see DASH_PATTERNS in the renderer). */
  dash?: string;
  color?: string;
  /** Hatch/fill pattern id for closed shapes. */
  fill?: string;
  /** The fill alone, without a line around it, as a hatch from another program. Only a filled shape can do without. */
  noOutline?: true;
  /** Pattern size multiplier (1 = the pattern's paper size at the layer scale). */
  fillScale?: number;
  /** Colour of a solid fill, a material or the start of a fade, when it isn't the line colour (or the material's own). */
  fillColor?: string;
  /** Colour a fade ends in. */
  fillTo?: string;
  /** Direction of the grain or the fade, degrees counter-clockwise from the x axis. */
  fillAngle?: number;
  /** Where a material's own mm land in the drawing: x' = a*x + c*y + e, y' = b*x + d*y + f. For a face seen at a slant. */
  fillMap?: [number, number, number, number, number, number];
  /** Cap at the start of an open path. */
  startEnding?: LineEnding;
  /** Cap at the end of an open path. */
  endEnding?: LineEnding;
  /** Bold letters, for text. */
  bold?: true;
  italic?: true;
  /** Font family of a text from another program (see kernel/fonts). Missing: Helvetica or Arial. */
  font?: string;
  /** Length of the caps in paper mm (3.2 when missing). */
  endingSize?: number;
  /** Arrows a third as wide as they are long, as other programs draw them; ours are two thirds. */
  slimEnding?: true;
}

interface EntityBase {
  id: Id;
  layerId: Id;
  style?: StyleRef;
  /**
   * Group membership, outermost first. `groups[0]` is the group a click selects;
   * later ids are groups nested inside it. Ungroup peels the first id.
   * A dimension's chain id is `groupId` on that entity, not this list.
   */
  groups?: Id[];
  /** Locked objects stay snappable and visible, and are not selected or edited. Alt-click selects one. */
  locked?: boolean;
  /** Free-form semantic labels ("exterior-wall", "bedroom"); the agent CLI filters `list` by them. */
  tags?: string[];
  /**
   * On the shapes of a revision mark: which revision of the title block's list they belong to. The cloud is a
   * polyline, the triangle a polygon with a text in it, all in one group. They are notes: they never bound a room.
   */
  revision?: string;
  /**
   * Set on the temporary copies shown while a symbol is edited in place.
   * `bufferOf` is the symbol definition; `bufferInst` is the instance they stand in for.
   * Stripped on save.
   */
  bufferOf?: Id;
  bufferInst?: Id;
}

export interface LineEntity extends EntityBase {
  kind: "line";
  a: Vec2;
  b: Vec2;
}

/** What a set of flat patterns is made from: the layout as it was drawn, and its group id. */
export interface PanelFlats {
  of: PanelLayout;
  layout?: Id;
  /** Patterns side by side. */
  columns: number;
  /** Long lists of numbers in a title are cut short, so that they don't make every pattern's place wider. Drawings from before this don't have it. */
  short?: true;
}

/** Another view of a panel layout, drawn from it and following it: sections through the wall, or what holds the panels. */
export interface PanelView {
  kind: "sections" | "fixings";
  /** The layout as it was drawn; its `cuts` say where the sections go. */
  of: PanelLayout;
  layout?: Id;
  /** Sections side by side. */
  columns: number;
  section?: SectionSettings;
  fixing?: FixingSettings;
}

export interface PolylineEntity extends EntityBase {
  kind: "polyline";
  points: Vec2[];
  closed: boolean;
  /**
   * DXF-style bulge per vertex: segment i (points[i] → points[i+1], or the closing
   * segment for the last vertex) is an arc with bulge = tan(θ/4), θ = included angle,
   * positive = CCW. Missing or 0 = straight.
   */
  bulges?: number[];
  /**
   * Holes cut out of a closed polyline: rings of three points or more inside the outline.
   * Fills and hatches skip them (even-odd rule); they are drawn and snapped like the outline.
   * Made by Subtract when the result has an island of empty space.
   */
  holes?: Vec2[][];
  /** Like `bulges`, for each hole: `holeBulges[h][i]` is the edge that starts at `holes[h][i]`. An empty or missing list = straight sides. */
  holeBulges?: number[][];
  /**
   * On one shape of a 3D view: what the whole view (its innermost group) is made from, so it can be
   * redrawn. `outline` is this shape's own outline as the picture had it; comparing it with `points`
   * tells where the view has been moved, turned or scaled to since. `shapes` is how many shapes the
   * view has, to notice when others were added to or taken from its group. See state/solidViews.
   */
  view3d?: SolidsRecipe & { outline: Vec2[]; shapes: number };
  /** On the outline of a wall with a panel layout: what the layout is made from, and how many shapes it has. See state/panels. */
  panels?: PanelLayout & { shapes: number };
  /** On the frame around a set of panel details: what it is made from, the layer scale it was drawn at, and how many shapes it has. See state/panelDetails. */
  panelDetails?: PanelDetails & { k: number; shapes: number };
  /** On the frame around the flat patterns of a panel layout. See state/panelFlats. */
  panelFlats?: PanelFlats & { k: number; shapes: number };
  /** On the frame around another view of a panel layout. See state/panelViews. */
  panelView?: PanelView & { k: number; shapes: number };
  /** On the outline of a roof plan: what the roof is made from, and where the first point of the outline lies on the floor plan. See state/roof. */
  roof?: RoofSpec & { origin: Vec2; shapes: number };
  /** On the ground line of an outside view that was made from the floor plan and the roof plan. See state/elevations. */
  elevation?: ElevationRecipe;
  /** On the ground line of a building section that was made from the floor plan and the roof plan. See state/sections. */
  section?: SectionRecipe;
  /** On the first shape of a wall section or of one of its details. See state/framedWalls. */
  wallCut?: WallCutRecipe;
  /** On the outside of the first wall of a foundation plan. See state/foundations. */
  foundation?: FoundationRecipe;
  /** On the outside of the first building of a roof framing plan. See state/framings. */
  framing?: FramingRecipe;
  /** On the outline of the wall in a view of the inside of a room. See state/interiors. */
  interior?: InteriorRecipe;
  /** On the frame of the first of the drawings of window and door types. See state/openingTypes. */
  openingTypes?: TypesRecipe;
}

export interface DoubleLineEntity extends EntityBase {
  kind: "doubleLine";
  a: Vec2;
  b: Vec2;
  width: number;
  justify: Justify;
  capStart: boolean;
  capEnd: boolean;
}

/** One layer of a wall assembly, e.g. brick, cavity, insulation. */
export interface WallLayer {
  name: string;
  /** Model mm. The wall's `thickness` is the sum; if it is edited the layers scale with it. */
  thickness: number;
  /** Hatch pattern id drawn in this layer's band (see kernel/hatch). */
  fill?: string;
}

export interface WallEntity extends EntityBase {
  kind: "wall";
  a: Vec2;
  b: Vec2;
  thickness: number;
  justify: Justify;
  /** Door/window openings: `at` = distance from `a` along the wall to the opening's centre. */
  openings?: WallOpening[];
  /**
   * Wall assembly (double-cavity, insulated, ...): layers from the right-hand face (negative
   * offset) to the left-hand one, with their own thicknesses and fills. Boundary lines between
   * layers are drawn as part of the wall, so render, plot and DXF export include them.
   */
  assembly?: { name: string; layers: WallLayer[] };
}

export interface WallOpening {
  id: Id;
  at: number;
  width: number;
  /** Symbol drawn in the opening (door swing, window), if any. */
  symbolId?: Id;
  /** Hinge at the far end instead of the near end (along the wall). */
  hingeFlip?: boolean;
  /** Swing to the other side of the wall. */
  swingFlip?: boolean;
  /** Its number on the plan and in the schedule. Windows of one kind share theirs. */
  mark?: string;
  /** For the schedule, since a plan doesn't show them: the height of the opening, and of its lower edge above the floor. */
  height?: number;
  sill?: number;
  /** For the schedule: how it is made or opens, such as CASEMENT. Without it a door goes by its symbol. */
  type?: string;
  roughOpening?: string;
  hardware?: string;
  remarks?: string;
}

export interface RectEntity extends EntityBase {
  kind: "rect";
  /** Centre of the rectangle. */
  center: Vec2;
  width: number;
  height: number;
  rotation: number;
  cornerRadius: number;
}

export interface CircleEntity extends EntityBase {
  kind: "circle";
  center: Vec2;
  r: number;
}

/** Arc runs CCW from `start` to `end`. */
export interface ArcEntity extends EntityBase {
  kind: "arc";
  center: Vec2;
  r: number;
  start: number;
  end: number;
}

export interface EllipseEntity extends EntityBase {
  kind: "ellipse";
  center: Vec2;
  rx: number;
  ry: number;
  rotation: number;
  /** Partial ellipse: CCW parametric start/end angles. Omitted = full ellipse. */
  start?: number;
  end?: number;
}

/** Any closed straight-sided figure. Centre is always derived from the points (never stored). */
export interface PolygonEntity extends EntityBase {
  kind: "polygon";
  points: Vec2[];
  /** True when drawn by the Regular Polygon tool (keeps reshape handles regular). */
  regular?: boolean;
  /** Hides what lies under it, as blank paper does (a wipeout). `frame`: its outline shows. */
  mask?: { frame?: true };
  /** A placed picture (kernel/picture). Its four corners say where it goes. */
  picture?: Picture;
}

export interface SplineEntity extends EntityBase {
  kind: "spline";
  /** Control points (bspline) or fit points the curve passes through (interpolated). */
  points: Vec2[];
  mode: "bspline" | "interpolated";
  closed: boolean;
  /** B-spline degree (default 3, capped at points-1). */
  degree?: number;
  /** Explicit knot vector (DXF import). Omitted = clamped uniform (open) or uniform periodic (closed). */
  knots?: number[];
  /** Rational weights (NURBS), one per control point. Omitted = all 1. */
  weights?: number[];
}

/** Infinite construction line (Graphic Guide). */
export interface GuideEntity extends EntityBase {
  kind: "guide";
  point: Vec2;
  dir: Vec2;
}

export type DimensionType =
  | "horizontal"
  | "vertical"
  | "aligned"
  | "angular"
  | "radius"
  | "diameter"
  | "centerMark";

/**
 * Associative link to a point on another entity.
 * Vertex handles are indices ("vertex:3"), so every command that inserts, removes or
 * splits vertices (trim, split, reshape) must remap the refs that point at it in the
 * same undoable step. The command stack owns that (Milestone 3).
 */
export interface DimRef {
  entityId: Id;
  /** Which point: "a", "b", "center", "vertex:3", ... (resolved by the dimension solver). */
  handle: string;
}

/** How an imported dimension writes a length. */
export interface DimNumber {
  form: "decimal" | "architectural" | "engineering" | "fractional";
  /** Units shown per model millimetre (inches for the feet-and-inches forms). */
  per: number;
  /** Decimal places; for fractions, the power of two of the smallest one (4 = 1/16). */
  decimals: number;
  dropLeading?: boolean;
  dropTrailing?: boolean;
  dropZeroFeet?: boolean;
  dropZeroInches?: boolean;
  mark?: ",";
  prefix?: string;
  suffix?: string;
  /** Round to a multiple of this, in shown units. */
  roundTo?: number;
  /** A second value shown in brackets. */
  alt?: DimNumber;
}

/** A dimension's own look, kept from the program it was imported from. Sizes are paper mm, like the standard's. */
export interface DimLook {
  textHeight: number;
  arrowSize: number;
  arrow: ArrowKind;
  extGap: number;
  extBeyond: number;
  textGap: number;
  textPlacement: "inline" | "above";
  /** Text stays level instead of following the dimension line. */
  textLevel?: boolean;
  anglePrecision: number;
  number: DimNumber;
}

export type SolidDimSide = "left" | "right" | "top" | "bottom";

/** A size in a 3D view. */
export interface SolidDim {
  /** Group id of the view. */
  view: Id;
  /** x: width, y: depth (the thickness of a wall layer), z: height. */
  along: "x" | "y" | "z";
  /** Names of the first and last piece it spans. Missing: the whole view. */
  from?: string;
  to?: string;
  /** Where the dimension line stands. */
  side: SolidDimSide;
  /** How far it stands off everything in the view, mm in the view's own size. */
  off: number;
}

export interface DimensionEntity extends EntityBase {
  kind: "dimension";
  dimType: DimensionType;
  /** Definition points (used when refs are missing or broken). */
  points: Vec2[];
  refs: (DimRef | null)[];
  /** Where the dimension line sits. */
  linePoint: Vec2;
  textOverride?: string;
  /** Extra shift of the text from its default spot, in model millimetres. Dragging the text sets this. */
  textShift?: Vec2;
  /** Set on dimensions from other programs' files; used instead of the drawing's dimension style. */
  look?: DimLook;
  /** Ends of the dimension line when its extension lines run at a slant, as in a 3D view. */
  slant?: [Vec2, Vec2];
  /** The size to show, mm, when the measured points stand for something of another size. */
  real?: number;
  /** What it measures in a 3D view. The points, slant and real size follow from it. */
  solid?: SolidDim;
  /** Chain/baseline group id. */
  groupId?: Id;
}

export interface SymbolInstanceEntity extends EntityBase {
  kind: "symbol";
  symbolId: Id;
  position: Vec2;
  rotation: number;
  /** Scale along the symbol's own x/y axes (applied before rotation). Negative = mirrored. */
  scaleX: number;
  scaleY: number;
}

/**
 * Associative room tag data on a text entity. `text` is generated from it: the name, and the
 * net floor area of the closed region around `seed` (walls and shapes bound it; holes are
 * subtracted). The area is recomputed whenever the drawing changes, so it follows the walls.
 * Moving the tag moves `seed` with it.
 */
export interface RoomTag {
  name: string;
  /** A point inside the room. */
  seed: Vec2;
  /** Show the area under the name. Default true. */
  showArea?: boolean;
  /** Last computed net area in mm². Absent when the point is not enclosed. */
  area?: number;
  /** Room number, shown under the name. */
  number?: string;
  /** What the room finish schedule says of it. */
  finish?: RoomFinish;
}
export interface RoomFinish {
  floor?: string;
  base?: string;
  walls?: string;
  ceiling?: string;
  /** Of the ceiling above the floor, mm. */
  height?: number;
  remarks?: string;
}

/** A line of text. `height` is the em size in paper mm (× layer scale in the model). */
/** The part of a 3D view a callout points at. */
export interface PartAnchor {
  /** Group id of the view. */
  view: Id;
  /** Name of the piece or layer. */
  part: string;
  /** Where in the box around what shows of the part, from 0 to 1. */
  at: [number, number];
  /** The words come from the wall layer's note too, until someone types others. */
  auto?: true;
}

/** An arrow from a text. */
export interface Callout {
  /** The tip of the arrow, then any corners of the line. It ends beside the text by itself. */
  points: Vec2[];
  on?: PartAnchor;
}

/** A table or spec block, drawn as a group of texts and lines. Sizes are paper mm. */
export interface TableSpec {
  /** Top to bottom; each cell may hold line breaks. */
  rows: string[][];
  /** Text height. */
  height: number;
  /** Column widths. Missing or 0: as wide as the longest words, unwrapped. */
  widths?: number[];
  align?: ("left" | "center" | "right")[];
  /** none: a spec block; rows: a line under every row; grid: all lines. */
  lines: "none" | "rows" | "grid";
  title?: string;
  /** The first row is a heading in bold. */
  header?: true;
  /** Extra space between rows. */
  gap?: number;
  /** Group id of the panel layout this table lists; its rows follow the layout. */
  panels?: Id;
  /** This is the sheet index: its rows are the sheets of the set. */
  sheets?: true;
  /** This is a schedule: its rows are the doors or windows of the drawing. "door-types": one row for each kind of door. "door-rooms": doors numbered by room (101A). */
  openings?: "door" | "door-types" | "door-rooms" | "window";
  /** This is a room finish schedule: its rows are the rooms of the drawing. */
  rooms?: true;
}

/**
 * number and name are typed in the title itself; everything else follows by itself: the scale from the window that shows
 * the title, and in a mark the number of the title and of its sheet.
 */
export interface ViewText {
  part: "number" | "name" | "scale" | "sheet";
  /** In a mark: the group of the title it points to, or its name or number while there is no such title yet. */
  of?: string;
}

export interface TextEntity extends EntityBase {
  kind: "text";
  /** Baseline anchor point. */
  position: Vec2;
  text: string;
  height: number;
  rotation: number;
  align: "left" | "center" | "right";
  /** Stretches the letters along the baseline (1 or missing = normal). */
  widthFactor?: number;
  /** Paper mm, like `height`: lines longer than this break at a space. The words in `text` stay as they were typed. */
  wrap?: number;
  /** With `wrap`: the lines after the first of a numbered note ("1. ") start under its words, not under its number. */
  hang?: true;
  /** Makes this an associative room tag; `text` is then generated, not typed. */
  room?: RoomTag;
  callout?: Callout;
  /** On the words of a title under a view, and of the marks that point to one (state/viewMarks). */
  view?: ViewText;
  /** On the first text of a table: what the table is made from, where its top left corner is seen from this text, and how many shapes it has. */
  table?: TableSpec & { corner: Vec2; shapes: number };
}

export type Entity =
  | TextEntity
  | LineEntity
  | PolylineEntity
  | DoubleLineEntity
  | WallEntity
  | RectEntity
  | CircleEntity
  | ArcEntity
  | EllipseEntity
  | PolygonEntity
  | SplineEntity
  | GuideEntity
  | DimensionEntity
  | SymbolInstanceEntity;

export type EntityKind = Entity["kind"];

/** What a CNC machine does with a layer. through: cuts the outline out. pocket: clears the inside. engrave: follows the line. */
export const LAYER_WORK = ["through", "pocket", "engrave", "drill"] as const;
export interface LayerCut {
  kind: (typeof LAYER_WORK)[number];
  /** From the top of the material, mm. Absent: all the way through, or not said yet for a pocket or an engraving. */
  depth?: number;
}

export interface Layer {
  id: Id;
  name: string;
  visible: boolean;
  locked: boolean;
  color?: string;
  /** Dash pattern for objects on this layer that do not set their own. Absent means solid. */
  dash?: string;
  /** Hidden and not editable. Unlike lock, a frozen layer is not drawn or snapped to. */
  frozen?: boolean;
  /** When false, the layer is left out of plots. Absent means it plots. */
  plot?: boolean;
  /** Pen weight in paper millimetres for objects that do not set their own. */
  lineWeight?: number;
  /** For parts cut on a CNC machine. Absent: not said, which counts as cut through. */
  cut?: LayerCut;
  /**
   * Drawing scale as model units per paper unit, e.g. 48 for 1/4" = 1'-0".
   * All layers share one millimetre model space, so geometry, snapping and
   * intersections ignore this. It only affects how the layer is shown/printed
   * on the sheet and the paper size of its annotations (text, arrows, hatch spacing).
   */
  scale: number;
}

export interface SymbolDef {
  id: Id;
  name: string;
  /** Insertion point in the symbol's own coordinates. */
  origin: Vec2;
  entities: Entity[];
  /**
   * Door/window symbols: drawn inside a wall opening. The symbol is authored with
   * the opening centred on the origin along +x, `width` wide, the wall's centre line
   * on y = 0 and the swing on +y; it is scaled to the opening's width. With `depth: "fixed"`
   * only along the wall: a wider window or sliding door doesn't get thicker.
   */
  opening?: { width: number; depth?: "fixed" };
  /** A block from a DXF: its shapes keep the layers they were on, and hide with them. Otherwise a symbol has no layers inside. */
  layered?: true;
}

export type UnitSystem = "architectural" | "engineering" | "inches" | "feet" | "mm" | "cm" | "m";

/** "filled", "open", "tick" (a slash) or "dot": how the ends of a dimension line are drawn. */
export type ArrowKind = "filled" | "open" | "tick" | "dot";

/** The drawing's own changes to its drafting standard's dimensions. Anything missing follows the standard. */
export interface DimSettings {
  /** Decimal places, for decimal units. */
  decimals?: number;
  /** Smallest fraction of an inch, for feet and inches: 16 means 1/16". */
  fraction?: number;
  /** False leaves the unit off decimal lengths: "8000" instead of "8000 mm". */
  unitLabel?: boolean;
  /** Paper mm. */
  textHeight?: number;
  /** Paper mm. */
  arrowSize?: number;
  arrow?: ArrowKind;
}

export type DraftingStandard = "ANSI" | "ISO" | "DIN" | "JIS" | "BS308";

/** The sheet the drawing sits on. Pages tile from the origin (lower left) in +x/+y. */
export interface Sheet {
  /** A key of the paper-size table (letter, a4, …). */
  paperId: string;
  landscape: boolean;
  pagesX: number;
  pagesY: number;
}

/** Letter, landscape, one page. The active layer's scale turns this into model size. */
export const DEFAULT_SHEET: Sheet = { paperId: "letter", landscape: true, pagesX: 1, pagesY: 1 };

/** Fields in the sheet's title block. Missing means the block still draws, with blanks. */
export interface TitleBlock {
  title: string;
  drawnBy: string;
  date: string;
  /** Blank shows the layout's scale (its largest viewport's), or the active layer's in model space. */
  scale: string;
  sheetNo: string;
  /** strip: a full title block down the right side of every sheet, with a frame. Missing: the small block in the corner. */
  form?: "strip";
  /** The rest is shown by the strip only. */
  project?: string;
  address?: string;
  jobNo?: string;
  checkedBy?: string;
  /** What the set may be used for, such as "NOT FOR CONSTRUCTION". */
  status?: string;
  /** Who works on the job: architect, contractor and so on. */
  parties?: { role: string; name: string }[];
  revisions?: { no: string; date: string; text: string }[];
}

/** A window on the model, placed on a paper-space sheet. `scale` is model millimetres per paper millimetre. */
export interface PaperViewport {
  id: Id;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Model point shown at the centre of the window. */
  cx: number;
  cy: number;
  scale: number;
  /** A locked viewport stays put: it cannot be moved or resized. */
  locked?: boolean;
  /**
   * Per-viewport layer overrides, by layer id: freeze a layer or give it another colour in this
   * window only. Applies to the layer's own colour (objects with their own colour keep it).
   * Used by the canvas, plots, SVG/PDF export and PNG render.
   */
  layerOverrides?: Record<Id, LayerOverride>;
}

export interface LayerOverride {
  /** Hide the layer in this viewport. */
  frozen?: boolean;
  color?: string;
}

/** One paper sheet with its viewports. The sheet size comes from the drawing's paper, unless it has its own. */
export interface Layout {
  id: Id;
  name: string;
  /** What the sheet shows, for its title block and the sheet index. Missing: its name. */
  title?: string;
  /** Its own sheet number. Missing: counted on from the title block's. */
  number?: string;
  viewports: PaperViewport[];
  /**
   * On a sheet from another program's DXF: what lies on the sheet itself (border, title block, notes), in paper
   * millimetres from the lower left corner. Sizes are as drawn, whatever the layer's scale. Shown and plotted, not
   * edited here. An empty list still means that the sheet is another program's.
   */
  entities?: Entity[];
  /** Words typed on this sheet, in paper millimetres from the lower left corner, at full size like `entities`. */
  notes?: TextEntity[];
  /** Its own paper, mm, when that isn't the drawing's. */
  paper?: { w: number; h: number };
}

/** A whole drawing, as saved in .tcad. */
export interface SavedView {
  id: Id;
  name: string;
  cx: number;
  cy: number;
  zoom: number;
}

export interface CadDocument {
  /** File-format version; bump on breaking schema changes and add a migration. */
  version: number;
  units: UnitSystem;
  standard: DraftingStandard;
  /** Dimension settings that differ from the standard's. */
  dimStyle?: DimSettings;
  layers: Layer[];
  activeLayerId: Id;
  /** Draw order: later entities draw on top. */
  entities: Entity[];
  symbols: SymbolDef[];
  /** Missing on older files; readers fill in {@link DEFAULT_SHEET}. */
  sheet?: Sheet;
  /** Title, drawn by, date, scale and sheet number, drawn on every page. */
  titleBlock?: TitleBlock;
  /** Named camera views saved with the drawing. */
  views?: SavedView[];
  /** Paper-space sheets. Absent means the drawing has model space only. */
  layouts?: Layout[];
  /** A picture behind the drawing, to trace over (kernel/underlay): its place, and the PNG or JPEG as a data URL. */
  underlay?: Underlay;
  underlayImage?: string;
  /** Corrections to cut lists read from PDFs, one entry for each PDF. */
  cutFixes?: CutFixes[];
  /** The files of placed pictures, as PNG or JPEG data URLs, by the name the picture has for its file. One that isn't here is missing. */
  pictures?: Record<string, string>;
  /** Notes for the AI (kernel/aiNotes). Shown over the drawing, never plotted or exported. */
  aiNotes?: AiNote[];
  /** The DXF this drawing was opened from. Exporting puts the changes into it (io/dxfKeep). */
  dxfSource?: DxfSource;
}

/** A DXF as it was opened, and which of its records each thing in the drawing came from. */
export interface DxfSource {
  /** The file, packed, as base64. */
  file: string;
  /** How it was read. */
  units?: UnitSystem;
  scale?: number;
  /** For each object, those in symbols too: its id, the place of its record in the file, and a mark that changes with its contents. */
  objects: [Id, number, string][];
  /** Id, name in the file, mark. */
  layers: [Id, string, string][];
  symbols: [Id, string, string][];
  /** Id, place of the record, mark. */
  windows: [Id, number, string][];
  layouts: [Id, string][];
  groups: [Id, number][];
  /** Mark of the whole drawing as it was opened. */
  whole: string;
  /** The page it was opened on. Missing in drawings saved before pages were read. */
  page?: string;
  /** Windows are placed in the paper's own units, from its corner. Missing in drawings saved before that was read: theirs are in drawing units. */
  sheets?: true;
  /** Texts that lie on sheets, like `objects`. Missing in drawings saved before those could be changed. */
  words?: [Id, number, string][];
}

export const DOCUMENT_VERSION = 1;

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
