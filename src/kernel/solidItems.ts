// The pieces of a 3D view as people and agents write them down (sizes, colours, repeats), and the
// picture made from them. A view keeps this description, so it can be opened again and changed.
import { MAX_PERSPECTIVE, MAX_SHIFT, type OrbitView, PERSPECTIVE_VIEWS, SOLID_VIEWS, VIEW_NAMES, type SolidView, type ViewSpec } from "./solidViews";
import { type Box3, type Camera, cameraFor } from "./camera3d";
import { MATERIAL_IDS, materialById } from "./materials";
import { type PathPoint, flattenOutline, pathOutline } from "./outline";
import { ringArea } from "./regionOps";
import { type SolidPicture, type Sweep, drawSolids, insetOutline, solidsBox } from "./solids";
import type { Vec2 } from "./vec";
import type { WallBuild } from "./wallBuild";

export const MAX_SOLIDS = 200;
export const DEFAULT_SOLID_COLOR = "#e6c596";
export const DEFAULT_EDGE_COLOR = "#333333";

/** What each kind needs and may have. Everything named here except `points`, `axis` and `back` is a length. */
export const SOLID_FIELDS = {
  box: { need: ["x", "y", "z", "w", "d", "h"], may: ["board", "back"] },
  cylinder: { need: ["x", "y", "z", "r", "length"], may: ["axis"] },
  profile: { need: ["points", "y", "d"], may: ["board", "back"] },
  slab: { need: ["points", "z", "h"], may: ["board"] },
  rail: { need: ["points", "x", "w"], may: ["board"] },
} as const satisfies Record<string, { need: readonly string[]; may: readonly string[] }>;
export type SolidKind = keyof typeof SOLID_FIELDS;
export const SOLID_KINDS = Object.keys(SOLID_FIELDS) as SolidKind[];
const COMMON = ["name", "part", "color", "material", "grain", "layer", "repeat"];
/** The two directions a kind's outline is drawn in. */
export const OUTLINE_AXES: Partial<Record<SolidKind, readonly ["x" | "y", "y" | "z"]>> = { profile: ["x", "z"], slab: ["x", "y"], rail: ["y", "z"] };
const POSITIVE = new Set(["w", "d", "h", "r", "length", "board"]);

export type SolidPoint = { x?: number; y?: number; z?: number; via?: { x?: number; y?: number; z?: number } };

/** One piece. All lengths are mm. */
export interface SolidItem {
  kind: SolidKind;
  name?: string;
  /** What a group of pieces that was added to the view later goes by, such as "Trees". Missing: the pieces the view began with. */
  part?: string;
  color?: string;
  /** Id of a material (materials.ts). `color` changes its colour. */
  material?: string;
  /** Which way the grain runs. Missing: the way the piece is longest. */
  grain?: "x" | "y" | "z";
  /** Layer id. Missing: the layer of the view itself. */
  layer?: string;
  repeat?: { count: number; dx?: number; dy?: number; dz?: number };
  x?: number;
  y?: number;
  z?: number;
  w?: number;
  d?: number;
  h?: number;
  r?: number;
  length?: number;
  axis?: "x" | "y" | "z";
  board?: number;
  back?: string;
  points?: SolidPoint[];
}

/** Everything a 3D view is made from. */
export interface SolidsRecipe {
  solids: SolidItem[];
  view: ViewSpec;
  edgeColor?: string;
  /** The wall the solids were made from (wallBuild.ts). They follow from it. */
  wall?: WallBuild;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const fail = (message: string): never => {
  throw new Error(message);
};
/** Reads a length: a number is mm; text may carry a unit. Throws when it is neither. */
export type ReadLength = (v: unknown, name: string) => number;
export const plainLength: ReadLength = (v, name) => (typeof v === "number" && Number.isFinite(v) ? v : fail(`"${name}" must be a number.`));

export const readColor = (v: unknown, name: string): string => (typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v) ? v : fail(`"${name}" must be #rrggbb.`));

/** Check one piece and turn its lengths into mm. `layer` maps a layer id or name to an id. Throws with what is wrong. */
export function readSolid(raw: unknown, length: ReadLength = plainLength, layer: (ref: unknown) => string = String): SolidItem {
  if (!isObj(raw)) return fail("must be an object.");
  const kind = typeof raw.kind === "string" && Object.hasOwn(SOLID_FIELDS, raw.kind) ? (raw.kind as SolidKind) : fail(`"kind" must be ${SOLID_KINDS.join(", ")}.`);
  const f = SOLID_FIELDS[kind];
  const known: string[] = [...f.need, ...f.may, ...COMMON];
  for (const k of Object.keys(raw)) if (k !== "kind" && !known.includes(k)) fail(`unknown field "${k}". A ${kind} takes ${known.join(", ")}.`);
  for (const k of f.need) if (raw[k] === undefined) fail(`missing "${k}".`);
  const out: Obj = { kind };
  for (const k of [...f.need, ...f.may]) {
    const v = raw[k];
    if (v === undefined) continue;
    if (k === "back") out.back = readColor(v, k);
    else if (k === "axis") out.axis = v === "x" || v === "y" || v === "z" ? v : fail('"axis" must be x, y or z.');
    else if (k === "points") {
      const [across, up] = OUTLINE_AXES[kind]!;
      const read = (p: unknown, name: string) => {
        if (!isObj(p) || p[across] === undefined || p[up] === undefined) return fail(`"${name}" must be {${across}, ${up}}.`);
        return { [across]: length(p[across], name), [up]: length(p[up], name) };
      };
      if (!Array.isArray(v) || v.length < 2 || v.length > 200) fail('"points" must be 2 to 200 points.');
      out.points = (v as unknown[]).map((p, i) => ({ ...read(p, `points[${i}]`), ...(isObj(p) && p.via !== undefined ? { via: read(p.via, `points[${i}].via`) } : {}) }));
    } else {
      const n = length(v, k);
      if (POSITIVE.has(k) && !(n > 0)) fail(`"${k}" must be greater than zero.`);
      out[k] = n;
    }
  }
  for (const k of ["name", "part"]) {
    const v = raw[k];
    if (v === undefined) continue;
    if (typeof v !== "string" || !v.trim() || /[,\r\n]/.test(v)) fail(`"${k}" must be text without commas or line breaks.`);
    out[k] = (v as string).trim();
  }
  if (raw.color !== undefined) out.color = readColor(raw.color, "color");
  if (raw.material !== undefined) out.material = materialById(raw.material) ? raw.material : fail(`"material" must be ${MATERIAL_IDS.join(", ")}.`);
  if (raw.grain !== undefined) {
    if (raw.material === undefined) fail('"grain" is the direction of a material: give "material" too.');
    out.grain = raw.grain === "x" || raw.grain === "y" || raw.grain === "z" ? raw.grain : fail('"grain" must be x, y or z.');
  }
  if (raw.layer !== undefined) out.layer = layer(raw.layer);
  if (raw.repeat !== undefined) {
    const r = isObj(raw.repeat) ? raw.repeat : fail('"repeat" must be {count, dx, dy, dz}.');
    for (const k of Object.keys(r)) if (!["count", "dx", "dy", "dz"].includes(k)) fail(`"repeat" has no "${k}"; it takes count, dx, dy, dz.`);
    const count = r.count;
    if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > MAX_SOLIDS) return fail(`"repeat.count" must be 1 to ${MAX_SOLIDS} (it includes the first one).`);
    const steps = Object.fromEntries(["dx", "dy", "dz"].filter((k) => r[k] !== undefined).map((k) => [k, length(r[k], `repeat.${k}`)]));
    if (count > 1 && !Object.values(steps).some(Boolean)) fail('"repeat" needs dx, dy or dz.');
    out.repeat = { count, ...steps };
  }
  const item = out as unknown as SolidItem;
  sweepsOf(item); // finds what only shows once the shape is worked out, such as a board that is too thick
  return item;
}

/** A named view, or {turn, tilt, perspective}. Throws with what is wrong. */
export function readView(raw: unknown): ViewSpec {
  if (typeof raw === "string") {
    if ((SOLID_VIEWS as readonly string[]).includes(raw)) return raw as SolidView;
    if (Object.hasOwn(PERSPECTIVE_VIEWS, raw)) return { ...PERSPECTIVE_VIEWS[raw as keyof typeof PERSPECTIVE_VIEWS] };
    return fail(`"view" must be ${VIEW_NAMES.join(", ")} or {turn, tilt, perspective}.`);
  }
  if (!isObj(raw)) return fail(`"view" must be ${VIEW_NAMES.join(", ")} or {turn, tilt, perspective}.`);
  for (const k of Object.keys(raw)) if (!["turn", "tilt", "perspective", "shiftX", "shiftY"].includes(k)) fail(`"view" has no "${k}"; it takes turn, tilt, perspective, shiftX and shiftY.`);
  const num = (k: keyof OrbitView, lo: number, hi: number) => {
    const v = raw[k] ?? PERSPECTIVE_VIEWS["perspective-right"][k] ?? 0;
    return typeof v === "number" && v >= lo && v <= hi ? v : fail(`"view.${k}" must be a number from ${lo} to ${hi}.`);
  };
  const shift = Object.fromEntries((["shiftX", "shiftY"] as const).flatMap((k) => (raw[k] ? [[k, num(k, -MAX_SHIFT, MAX_SHIFT)]] : [])));
  return { turn: num("turn", -180, 180), tilt: num("tilt", -90, 90), perspective: num("perspective", 0, MAX_PERSPECTIVE), ...shift };
}

/** A saved description, checked again. Null when it is damaged. */
export function readRecipe(raw: unknown): SolidsRecipe | null {
  try {
    if (!isObj(raw) || !Array.isArray(raw.solids) || !raw.solids.length) return null;
    const recipe: SolidsRecipe = { solids: raw.solids.map((s) => readSolid(s)), view: readView(raw.view), ...(raw.edgeColor === undefined ? {} : { edgeColor: readColor(raw.edgeColor, "edgeColor") }) };
    return countSolids(recipe.solids) <= MAX_SOLIDS ? recipe : null;
  } catch {
    return null;
  }
}

/** The direction a solid is longest in. */
function longest(w: Sweep): "x" | "y" | "z" {
  const b = solidsBox([w]);
  const size = (k: "x" | "y" | "z") => b.max[k] - b.min[k];
  return (["x", "y", "z"] as const).reduce((a, k) => (size(k) > size(a) + 1e-9 ? k : a), "x");
}

/** One piece as swept outlines, without its repeats: one, or two when it has a back panel. */
function sweepsOf(s: SolidItem): Sweep[] {
  const color = s.color ?? materialById(s.material)?.color ?? DEFAULT_SOLID_COLOR;
  let base: Sweep;
  if (s.kind === "cylinder") {
    const axis = s.axis ?? "z";
    const c = { x: s.x!, y: s.y!, z: s.z! };
    const o: Vec2 = axis === "x" ? { x: c.y, y: c.z } : axis === "y" ? { x: c.x, y: c.z } : { x: c.x, y: c.y };
    // Small ones, such as screws, need fewer sides to look as round.
    const n = Math.min(48, Math.max(12, Math.ceil(s.r! * 0.3) * 4));
    base = { axis, outline: Array.from({ length: n }, (_, i) => ({ x: o.x + s.r! * Math.cos((i * 2 * Math.PI) / n), y: o.y + s.r! * Math.sin((i * 2 * Math.PI) / n) })), from: c[axis], length: s.length!, color };
  } else if (s.kind === "box") {
    const [x, z] = [s.x!, s.z!];
    base = { axis: "y", outline: [{ x, y: z }, { x: x + s.w!, y: z }, { x: x + s.w!, y: z + s.h! }, { x, y: z + s.h! }], from: s.y!, length: s.d!, color };
  } else {
    const [across, up] = OUTLINE_AXES[s.kind]!;
    const flat = (p: SolidPoint): Vec2 => ({ x: p[across]!, y: p[up]! });
    const pts: PathPoint[] = s.points!.map((p) => ({ ...flat(p), ...(p.via ? { via: flat(p.via) } : {}) }));
    let outline: Vec2[] = [];
    try {
      outline = flattenOutline(pathOutline(pts, true));
    } catch (e) {
      fail(`${(e as Error).message}.`);
    }
    if (outline.length < 3 || Math.abs(ringArea(outline)) < 1e-6) fail('"points" must go round an area.');
    base =
      s.kind === "profile" ? { axis: "y", outline, from: s.y!, length: s.d!, color } : s.kind === "slab" ? { axis: "z", outline, from: s.z!, length: s.h!, color } : { axis: "x", outline, from: s.x!, length: s.w!, color };
  }
  if (s.material) base.grain = s.grain ?? longest(base);
  if (s.board === undefined) {
    if (s.back !== undefined) fail('"back" is the colour of the back panel of a hollow piece: give "board" too.');
    return [base];
  }
  const inside = insetOutline(base.outline, s.board) ?? fail(`"board" ${s.board} is too thick: nothing is left inside.`);
  const out: Sweep[] = [{ ...base, holes: [inside] }];
  if (s.back !== undefined) {
    const thick = Math.min(6, base.length / 4);
    out.push({ axis: "y", outline: inside, from: base.from + base.length - thick, length: thick, color: s.back });
  }
  return out;
}

/** A piece with its repeats as swept outlines, one copy after the other. */
export function repeated(s: SolidItem): Sweep[] {
  const one = sweepsOf(s);
  const { count = 1, dx = 0, dy = 0, dz = 0 } = s.repeat ?? {};
  return Array.from({ length: count }, (_, i) =>
    one.map((w) => {
      const [u, v, along] = w.axis === "x" ? [dy, dz, dx] : w.axis === "y" ? [dx, dz, dy] : [dx, dy, dz];
      const move = (p: Vec2) => ({ x: p.x + u * i, y: p.y + v * i });
      return { ...w, outline: w.outline.map(move), ...(w.holes ? { holes: w.holes.map((h) => h.map(move)) } : {}), from: w.from + along * i };
    }),
  ).flat();
}

/** How many solids these pieces come to, with repeats and back panels. */
export const countSolids = (items: SolidItem[]) => items.reduce((n, s) => n + (s.repeat?.count ?? 1) * (s.back === undefined ? 1 : 2), 0);

export interface RecipePicture extends SolidPicture {
  /** Which piece each solid of the picture comes from. */
  piece: number[];
  /** Where the point (0, 0, 0) lands. Missing when it is behind the viewer. */
  origin: Vec2 | null;
}

/** What a piece can be called by: its own name, and the part it belongs to. */
export const namesOf = (s: SolidItem): string[] => [...new Set([s.name, s.part].filter((n) => n !== undefined))];

/** The camera a view is drawn with, and the box around each named piece or part. */
export function viewSpace(recipe: SolidsRecipe): { cam: Camera; all: Box3; parts: Map<string, Box3> } {
  const sweeps = recipe.solids.map(repeated);
  const parts = new Map<string, Box3>();
  recipe.solids.forEach((s, i) => {
    const box = solidsBox(sweeps[i]);
    for (const name of namesOf(s)) {
      const old = parts.get(name);
      parts.set(name, old ? joinBoxes(old, box) : box);
    }
  });
  const all = solidsBox(sweeps.flat());
  return { cam: cameraFor(recipe.view, all), all, parts };
}

export const joinBoxes = (a: Box3, b: Box3): Box3 => ({
  min: { x: Math.min(a.min.x, b.min.x), y: Math.min(a.min.y, b.min.y), z: Math.min(a.min.z, b.min.z) },
  max: { x: Math.max(a.max.x, b.max.x), y: Math.max(a.max.y, b.max.y), z: Math.max(a.max.z, b.max.z) },
});

/** Work out the picture. Lengths are mm; the caller places it on the drawing. */
export function pictureOf(recipe: SolidsRecipe): RecipePicture {
  const parts = recipe.solids.map(repeated);
  const sweeps = parts.flat();
  const zero = { x: 0, y: 0, z: 0 };
  const cam = cameraFor(recipe.view, solidsBox(sweeps));
  const seen = typeof recipe.view === "string" || !recipe.view.perspective || cam.depth(zero) > 0;
  return { ...drawSolids(sweeps, recipe.view), piece: parts.flatMap((p, i) => p.map(() => i)), origin: seen ? cam.project(zero) : null };
}
