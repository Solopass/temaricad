// Active tool, its Method, Modifier toggles and tool settings. Persisted per
// viewer in localStorage (best effort).
import { create } from "zustand";
import type { Modifiers } from "../kernel/snapEngine";
import type { Justify, LineEnding } from "../kernel/types";

export type ToolId =
  | "select"
  | "line"
  | "doubleLine"
  | "wall"
  | "rect"
  | "circle"
  | "arc"
  | "ellipse"
  | "polygon"
  | "spline"
  | "guide"
  | "dimension"
  | "trim"
  | "extend"
  | "split"
  | "offset"
  | "fillet"
  | "chamfer"
  | "symbol"
  | "text"
  | "cleanup"
  | "match"
  | "measure"
  | "hatch"
  | "modify"
  | "lengthen"
  | "revision"
  | "note"
  | "viewmark";

export type TrimModeSetting = "both" | "first" | "none";

export interface ToolSettings {
  /** Grid snap spacing in mm. */
  gridSpacing: number;
  gridVisible: boolean;
  /** Angle-lock increment, degrees. */
  angleStep: number;
  doubleLineWidth: number;
  doubleLineCaps: boolean;
  polygonSides: number;
  cornerRadius: number;
  arcRadius: number;
  guideAngle: number;
  /** Pen weight for new entities, mm. */
  penWeight: number;
  dash: string;
  showWeights: boolean;
  wallThickness: number;
  wallJustify: "center" | "left" | "right";
  openingWidth: number;
  /** 0 = offset through the picked point. */
  offsetDistance: number;
  filletRadius: number;
  chamferD1: number;
  chamferD2: number;
  /** Degrees; used when chamferByAngle. */
  chamferAngle: number;
  chamferByAngle: boolean;
  trimMode: TrimModeSetting;
  /** Fill pattern for new closed shapes ("" = none). */
  fill: string;
  /** Colour for new entities ("" = by layer). */
  color: string;
  /** Symbol tool: which symbol, its scale and rotation (degrees). */
  symbolId: string;
  symbolScale: number;
  symbolRotation: number;
  /** Text tool: em height in paper mm, alignment, rotation (degrees). */
  textHeight: number;
  textAlign: "left" | "center" | "right";
  textRotation: number;
  /** "" = no cap. Applied to new objects and, via the attributes palette, the selection. */
  startEnding: "" | LineEnding;
  endEnding: "" | LineEnding;
  /** Select tool: only this kind, or "all". */
  selectFilter: string;
  /** Match Properties: which fields the eyedropper copies. Absent means yes. */
  matchPen?: boolean;
  matchColor?: boolean;
  matchDash?: boolean;
  matchEndings?: boolean;
  matchFill?: boolean;
  matchLayer?: boolean;
  /** Lengthen tool, millimetres added to the current length. */
  lengthenDelta: number;
  /** Lengthen tool, percent of the current length (200 doubles it). */
  lengthenPercent: number;
  /** Lengthen tool, the length the object should become. */
  lengthenTotal: number;
}

export interface ToolState {
  tool: ToolId;
  methods: Record<ToolId, string>;
  modifiers: Modifiers;
  settings: ToolSettings;
  setTool(t: ToolId): void;
  setMethod(t: ToolId, m: string): void;
  toggleModifier(k: keyof Modifiers): void;
  setModifier(k: keyof Modifiers, on: boolean): void;
  setSetting<K extends keyof ToolSettings>(k: K, v: ToolSettings[K]): void;
}

const DEFAULT_METHODS: Record<ToolId, string> = {
  select: "pick",
  line: "twoPoint",
  doubleLine: "center",
  rect: "corner",
  circle: "centerRadius",
  arc: "threePoint",
  ellipse: "box",
  polygon: "inscribed",
  spline: "interpolated",
  guide: "horizontal",
  wall: "twoPoint",
  dimension: "horizontal",
  trim: "trim",
  extend: "extend",
  split: "split",
  offset: "offset",
  fillet: "fillet",
  chamfer: "chamfer",
  symbol: "place",
  text: "place",
  cleanup: "openT",
  match: "selection",
  measure: "distance",
  hatch: "region",
  modify: "move",
  lengthen: "delta",
  revision: "box",
  note: "object",
  viewmark: "title",
};

const DEFAULT_MODIFIERS: Modifiers = {
  endpoint: true,
  midpoint: true,
  center: true,
  intersection: true,
  quadrant: false,
  perpendicular: false,
  tangent: false,
  nearest: false,
  apparent: false,
  alignment: true,
  insertion: true,
  angle: false,
  grid: false,
  parallel: false,
};

const DEFAULT_SETTINGS: ToolSettings = {
  gridSpacing: 25.4,
  gridVisible: true,
  angleStep: 15,
  doubleLineWidth: 6 * 25.4,
  doubleLineCaps: true,
  polygonSides: 6,
  cornerRadius: 0,
  arcRadius: 12 * 25.4,
  guideAngle: 45,
  penWeight: 0.25,
  dash: "solid",
  showWeights: false,
  wallThickness: 6 * 25.4,
  wallJustify: "center",
  openingWidth: 36 * 25.4,
  offsetDistance: 0,
  filletRadius: 6 * 25.4,
  chamferD1: 6 * 25.4,
  chamferD2: 6 * 25.4,
  chamferAngle: 45,
  chamferByAngle: false,
  trimMode: "both",
  matchPen: true,
  matchColor: true,
  matchDash: true,
  matchEndings: true,
  matchFill: true,
  matchLayer: true,
  fill: "",
  color: "",
  symbolId: "builtin:door-single",
  symbolScale: 1,
  symbolRotation: 0,
  textHeight: 3,
  textAlign: "left",
  textRotation: 0,
  startEnding: "",
  endEnding: "",
  selectFilter: "all",
  lengthenDelta: 10,
  lengthenPercent: 200,
  lengthenTotal: 100,
};

const KEY = "temaricad.tools.v1";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Keep only saved fields whose type matches the default's (numbers must be finite). */
function pickTyped<T extends object>(saved: unknown, defaults: T): Partial<T> {
  const out: Record<string, unknown> = {};
  if (!isObj(saved)) return out as Partial<T>;
  for (const [k, def] of Object.entries(defaults)) {
    const v = saved[k];
    if (v === undefined || typeof v !== typeof def) continue;
    if (typeof v === "number" && !Number.isFinite(v)) continue;
    out[k] = v;
  }
  return out as Partial<T>;
}

const POSITIVE_SETTINGS = ["gridSpacing", "angleStep", "doubleLineWidth", "arcRadius", "penWeight", "wallThickness", "openingWidth", "symbolScale", "textHeight", "lengthenPercent", "lengthenTotal"] as const;
const NON_NEGATIVE_SETTINGS = ["cornerRadius", "offsetDistance", "filletRadius", "chamferD1", "chamferD2"] as const;

/** Drop saved numbers the tools can't use (zero widths, negative radii, odd side counts) so the defaults take over. */
export function validateSettings(settings: Partial<ToolSettings>): Partial<ToolSettings> {
  const s = settings as Record<string, unknown>;
  for (const k of POSITIVE_SETTINGS) if (s[k] !== undefined && !((s[k] as number) > 0)) delete s[k];
  for (const k of NON_NEGATIVE_SETTINGS) if (s[k] !== undefined && !((s[k] as number) >= 0)) delete s[k];
  const sides = settings.polygonSides;
  if (sides !== undefined && !(Number.isInteger(sides) && sides >= 3 && sides <= 64)) delete settings.polygonSides;
  const ca = settings.chamferAngle;
  if (ca !== undefined && !(ca > 0 && ca < 90)) delete settings.chamferAngle;
  const step = settings.angleStep;
  if (step !== undefined && step > 180) delete settings.angleStep;
  return settings;
}

function loadSaved(): Partial<Pick<ToolState, "methods" | "modifiers" | "settings">> {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const data: unknown = raw ? JSON.parse(raw) : {};
    if (!isObj(data)) return {};
    const settings = pickTyped(data.settings, DEFAULT_SETTINGS);
    validateSettings(settings);
    return {
      methods: pickTyped(data.methods, DEFAULT_METHODS) as ToolState["methods"],
      modifiers: pickTyped(data.modifiers, DEFAULT_MODIFIERS) as ToolState["modifiers"],
      settings: settings as ToolState["settings"],
    };
  } catch {
    return {};
  }
}

const saved = loadSaved();

export const useToolStore = create<ToolState>((set) => ({
  tool: "select",
  methods: { ...DEFAULT_METHODS, ...saved.methods },
  modifiers: { ...DEFAULT_MODIFIERS, ...saved.modifiers },
  settings: { ...DEFAULT_SETTINGS, ...saved.settings },
  setTool: (tool) => set({ tool }),
  setMethod: (t, m) => set((s) => ({ tool: t, methods: { ...s.methods, [t]: m } })),
  toggleModifier: (k) => set((s) => ({ modifiers: { ...s.modifiers, [k]: !s.modifiers[k] } })),
  setModifier: (k, on) => set((s) => ({ modifiers: { ...s.modifiers, [k]: on } })),
  setSetting: (k, v) => set((s) => ({ settings: { ...s.settings, [k]: v } })),
}));

useToolStore.subscribe((s) => {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify({ methods: s.methods, modifiers: s.modifiers, settings: s.settings }));
  } catch {
    /* storage unavailable */
  }
});

export type { Justify };
