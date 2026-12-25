// Walls seen in 3D, built from a short list of layers, outside to inside. This turns the list into the
// solids of a 3D view, so changing one thickness moves everything behind it.
import { MATERIAL_IDS, materialById } from "./materials";
import { type ReadLength, type SolidItem, type SolidPoint, type SolidsRecipe, plainLength, readColor, readRecipe } from "./solidItems";
import type { ViewSpec } from "./solidViews";

export type Runs = "up" | "across";
export const BAR_SHAPES = ["c", "z", "hat", "angle", "channel", "tube", "flat"] as const;
export type BarShape = (typeof BAR_SHAPES)[number];

interface LayerBase {
  /** What it is, as callouts and tags call it. */
  name?: string;
  /** Front to back, mm. Only a layer within another may leave it out: it is then as thick as that one. */
  thickness?: number;
  material?: string;
  color?: string;
  grain?: "x" | "y" | "z";
  /** Layer id of the drawing. Missing: the layer of the view. */
  layer?: string;
  /** What its callout says; its thickness and its name in capitals when missing. {thickness} becomes the layer's thickness. */
  note?: string;
  /** Sits in the depth of the layer before it, such as girts in insulation. */
  within?: boolean;
  /** How far it stops short of the wall's edges, mm. Below zero: it sticks out. Missing sides step back by themselves. */
  cut?: { top?: number; bottom?: number; left?: number; right?: number };
}
export type WallPart = LayerBase &
  (
    | { kind: "sheet"; /** The top edge. */ edge?: "straight" | "wavy" }
    /** Panels with joints. Without `w` or `h` they share the wall evenly, about 24" each. `face` is the sheet itself; when it is thinner than the layer, its edges are folded back by `lip`. */
    | { kind: "panels"; w?: number; h?: number; joint?: number; face?: number; lip?: number; /** Distance between screws up each side. */ screws?: number }
    /** One ribbed sheet. */
    | { kind: "ribs"; pitch?: number; runs?: Runs }
    /** Studs, girts, channels: long pieces side by side. */
    | { kind: "bars"; shape?: BarShape; runs?: Runs; spacing?: number; size?: number; gauge?: number; /** Where the first one starts. */ offset?: number }
    /** Small brackets in rows. */
    | { kind: "clips"; w?: number; h?: number; spacing?: number; rows?: number }
    | { kind: "gap" }
  );
export type PartKind = WallPart["kind"];

export interface WallBuild {
  width: number;
  height: number;
  /** How much further back each layer starts than the one behind it. */
  step?: number;
  /** Outside to inside. */
  layers: WallPart[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const fail = (message: string): never => {
  throw new Error(message);
};

const IN = 25.4;
type Field = "length" | "free" | "runs" | "shape" | "edge";
/** Fields of each kind beyond the shared ones. "free" lengths may be zero or less. */
export const PART_FIELDS: Record<PartKind, Record<string, Field>> = {
  sheet: { edge: "edge" },
  panels: { w: "length", h: "length", joint: "length", face: "length", lip: "length", screws: "length" },
  ribs: { pitch: "length", runs: "runs" },
  bars: { shape: "shape", runs: "runs", spacing: "length", size: "length", gauge: "length", offset: "free" },
  clips: { w: "length", h: "length", spacing: "length", rows: "length" },
  gap: {},
};
export const PART_KINDS = Object.keys(PART_FIELDS) as PartKind[];
/** What a field is when it is left out, mm. */
export const PART_DEFAULTS = {
  panels: { joint: IN / 2 },
  ribs: { pitch: 4 * IN },
  bars: { spacing: 16 * IN, size: 1.625 * IN, gauge: 2.5 },
  clips: { w: 2 * IN, h: 2 * IN, spacing: 16 * IN, rows: 24 * IN },
} as const;
const COMMON = ["name", "thickness", "material", "color", "grain", "layer", "note", "within", "cut"];
const SIDES = ["top", "bottom", "left", "right"] as const;
const CHOICES: Partial<Record<Field, readonly string[]>> = { runs: ["up", "across"], shape: BAR_SHAPES, edge: ["straight", "wavy"] };
const PANEL = 24 * IN;
export const MAX_WALL_LAYERS = 30;

const BAR_NAMES: Record<BarShape, string> = { c: "studs", z: "z-girts", hat: "hat channels", angle: "angles", channel: "channels", tube: "tubes", flat: "straps" };
/** What to call a layer that came without a name, so that a callout can name it. `taken` are the names already in the wall. */
export function layerName(raw: { kind?: unknown; shape?: unknown; runs?: unknown; material?: unknown }, taken: ReadonlySet<string>): string {
  const sheet = raw.material === "rockwool" ? "insulation" : raw.material === "sheathing" || raw.material === "membrane" ? raw.material : "sheet";
  const plain: Partial<Record<string, string>> = {
    sheet,
    panels: "panels",
    ribs: "ribbed panel",
    bars: raw.runs === "across" && (raw.shape === undefined || raw.shape === "c") ? "girts" : BAR_NAMES[(raw.shape as BarShape) ?? "c"],
    clips: "clips",
    gap: "air gap",
  };
  const name = plain[String(raw.kind)] ?? "layer";
  let n = 1;
  while (taken.has(n === 1 ? name : `${name} ${n}`)) n++;
  return n === 1 ? name : `${name} ${n}`;
}

/** Check one layer and turn its lengths into mm. Throws with what is wrong. */
export function readPart(raw: unknown, length: ReadLength = plainLength, layer: (ref: unknown) => string = String): WallPart {
  if (!isObj(raw)) return fail("must be an object.");
  const kind = PART_KINDS.includes(raw.kind as PartKind) ? (raw.kind as PartKind) : fail(`"kind" must be ${PART_KINDS.join(", ")}.`);
  const fields = PART_FIELDS[kind];
  for (const k of Object.keys(raw)) if (k !== "kind" && !COMMON.includes(k) && !Object.hasOwn(fields, k)) fail(`unknown field "${k}". ${kind} takes ${[...COMMON, ...Object.keys(fields)].join(", ")}.`);
  const positive = (v: unknown, k: string) => {
    const n = length(v, k);
    return n > 0 ? n : fail(`"${k}" must be greater than zero.`);
  };
  if (raw.thickness === undefined && raw.within !== true) fail(`missing "thickness": how deep the ${kind === "bars" ? "studs or girts are" : "layer is"}, front to back.${kind === "bars" ? ' "size" is only how wide each one is, seen from the front.' : ""}`);
  const out: Obj = { kind, ...(raw.thickness === undefined ? {} : { thickness: positive(raw.thickness, "thickness") }) };
  if (raw.name !== undefined) out.name = typeof raw.name === "string" && raw.name.trim() && !/[,\r\n]/.test(raw.name) ? raw.name.trim() : fail('"name" must be text without commas or line breaks.');
  if (raw.material !== undefined) out.material = materialById(raw.material) ? raw.material : fail(`"material" must be ${MATERIAL_IDS.join(", ")}.`);
  if (raw.color !== undefined) out.color = readColor(raw.color, "color");
  if (raw.grain !== undefined) out.grain = raw.grain === "x" || raw.grain === "y" || raw.grain === "z" ? raw.grain : fail('"grain" must be x, y or z.');
  if (raw.layer !== undefined) out.layer = layer(raw.layer);
  if (raw.note !== undefined) out.note = typeof raw.note === "string" && raw.note.trim() && raw.note.length <= 300 ? raw.note.trim() : fail('"note" must be text (at most 300 characters).');
  if (raw.within !== undefined) out.within = typeof raw.within === "boolean" ? raw.within : fail('"within" must be true or false.');
  if (raw.cut !== undefined) {
    const cut = isObj(raw.cut) ? raw.cut : fail('"cut" must be {top, bottom, left, right}.');
    for (const k of Object.keys(cut)) if (!(SIDES as readonly string[]).includes(k)) fail(`"cut" has no "${k}"; it takes top, bottom, left and right.`);
    out.cut = Object.fromEntries(SIDES.filter((k) => cut[k] !== undefined).map((k) => [k, length(cut[k], `cut.${k}`)]));
  }
  for (const [k, type] of Object.entries(fields)) {
    if (raw[k] === undefined) continue;
    const choice = CHOICES[type];
    if (choice) out[k] = choice.includes(raw[k] as string) ? raw[k] : fail(`"${k}" must be ${choice.join(", ")}.`);
    else out[k] = type === "free" ? length(raw[k], k) : positive(raw[k], k);
  }
  return out as unknown as WallPart;
}

export function readWall(raw: unknown, length: ReadLength = plainLength, layer: (ref: unknown) => string = String): WallBuild {
  if (!isObj(raw)) return fail("A wall must be {width, height, layers}.");
  const size = (k: "width" | "height" | "step") => {
    const n = length(raw[k], k);
    return n > 0 || (k === "step" && n === 0) ? n : fail(`"${k}" must be greater than zero.`);
  };
  if (!Array.isArray(raw.layers) || !raw.layers.length || raw.layers.length > MAX_WALL_LAYERS) return fail(`"layers" must be a list of 1 to ${MAX_WALL_LAYERS} layers, outside to inside.`);
  const layers = raw.layers.map((l, i) => {
    try {
      return readPart(l, length, layer);
    } catch (e) {
      return fail(`layers[${i}]: ${(e as Error).message}`);
    }
  });
  if (layers[0].within) fail("layers[0]: the first layer has none before it to sit within.");
  if (layers.every((l) => l.kind === "gap")) fail('"layers" must hold more than gaps.');
  return { width: size("width"), height: size("height"), ...(raw.step === undefined ? {} : { step: size("step") }), layers };
}

export interface PartPlace {
  /** Front and back, measured from the outside face. */
  y0: number;
  y1: number;
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

/** Where each layer is. `side` is the side the viewer sees: the layers step back there and at the top. */
export function placeParts(wall: WallBuild, side: "left" | "right" = "right"): PartPlace[] {
  const step = wall.step ?? Math.min(wall.width, wall.height) / 14;
  const own = wall.layers.map((l) => !l.within && l.kind !== "gap");
  let y = 0;
  let host = { y: 0, behind: 0, thickness: 0 };
  return wall.layers.map((l, i) => {
    // How many layers stand behind this one: each of them shows a strip.
    const behind = l.within ? host.behind : own.slice(i + 1).filter(Boolean).length;
    const y0 = l.within ? host.y : y;
    if (!l.within) {
      host = { y, behind, thickness: l.thickness! };
      y += l.thickness!;
    }
    // Pieces inside another layer come out a little, so their ends can be seen.
    const out = l.within ? step / 4 : 0;
    const runs = l.kind === "bars" ? (l.runs ?? "up") : null;
    const auto = { top: behind * step - (runs === "up" ? out : 0), bottom: 0, left: 0, right: 0 };
    auto[side] = (behind * step) / 2 - (runs === "across" ? out : 0);
    const cut = { ...auto, ...l.cut };
    return { y0, y1: y0 + (l.thickness ?? host.thickness), x0: cut.left, x1: wall.width - cut.right, z0: cut.bottom, z1: wall.height - cut.top };
  });
}

/** How thick the wall is. */
export const wallThickness = (wall: WallBuild): number => wall.layers.reduce((t, l) => t + (l.within ? 0 : l.thickness!), 0);

type Section = [across: number, depth: number][];
/** A bar cut through: across the wall and front to back. */
function section(shape: BarShape, s: number, t: number, d: number): Section {
  const lip = Math.min(s, d) / 4;
  if (t * 2 >= Math.min(s, d)) return [[0, 0], [s, 0], [s, d], [0, d]];
  switch (shape) {
    case "c":
      return [[0, 0], [s, 0], [s, lip + t], [s - t, lip + t], [s - t, t], [t, t], [t, d - t], [s - t, d - t], [s - t, d - lip - t], [s, d - lip - t], [s, d], [0, d]];
    case "z":
      return [[0, 0], [s, 0], [s, d - t], [2 * s - t, d - t], [2 * s - t, d], [s - t, d], [s - t, t], [0, t]];
    case "hat": {
      const b = s / 2;
      return [[0, d], [0, d - t], [b, d - t], [b, 0], [b + s, 0], [b + s, d - t], [2 * b + s, d - t], [2 * b + s, d], [b + s - t, d], [b + s - t, t], [b + t, t], [b + t, d]];
    }
    case "angle":
      return [[0, 0], [s, 0], [s, t], [t, t], [t, d], [0, d]];
    case "channel":
      return [[0, 0], [s, 0], [s, d], [s - t, d], [s - t, t], [t, t], [t, d], [0, d]];
    default:
      return [[0, 0], [s, 0], [s, d], [0, d]];
  }
}

function* spots(from: number, to: number, every: number, size: number) {
  for (let i = 0; i < 1000 && from + i * every + size <= to + 1e-6; i++) yield from + i * every;
}
const count = (from: number, to: number, every: number, size: number) => [...spots(from, to, every, size)].length;
const times = (n: number, step: { dx?: number; dz?: number }) => (n > 1 ? { repeat: { count: n, ...step } } : {});

const DARK = "#241f16";

/** The wall as solids, and which layer each comes from. Throws when a layer has no room left. */
export function wallSolids(wall: WallBuild, side: "left" | "right" = "right"): { solids: SolidItem[]; from: number[] } {
  const solids: SolidItem[] = [];
  const from: number[] = [];
  const places = placeParts(wall, side);
  wall.layers.forEach((l, i) => {
    if (l.kind === "gap") return;
    const p = places[i];
    const [w, h, d] = [p.x1 - p.x0, p.z1 - p.z0, p.y1 - p.y0];
    if (!(w > 1) || !(h > 1)) return fail(`layers[${i}]${l.name ? ` (${l.name})` : ""}: nothing is left of it after its cuts. Make the wall bigger, or the cuts or "step" smaller.`);
    const look = { ...(l.name ? { name: l.name } : {}), ...(l.material ? { material: l.material } : {}), ...(l.color ? { color: l.color } : {}), ...(l.grain && l.material ? { grain: l.grain } : {}), ...(l.layer ? { layer: l.layer } : {}) };
    const add = (s: Omit<SolidItem, "name" | "layer">, plain = false) => {
      solids.push({ ...(plain ? { ...(l.name ? { name: l.name } : {}), ...(l.layer ? { layer: l.layer } : {}) } : look), ...s } as SolidItem);
      from.push(i);
    };
    if (l.kind === "sheet") {
      if (l.edge !== "wavy") return add({ kind: "box", x: p.x0, y: p.y0, z: p.z0, w, d, h });
      const waves = Math.max(1, Math.round(w / 450));
      const deep = Math.min(h / 4, (wall.step ?? Math.min(wall.width, wall.height) / 14) * 0.45);
      const n = Math.min(120, waves * 14);
      const top: SolidPoint[] = Array.from({ length: n + 1 }, (_, k) => ({ x: p.x1 - (w * k) / n, z: p.z1 - (deep / 2) * (1 - Math.cos((k / n) * 2 * Math.PI * waves + 2.2)) }));
      return add({ kind: "profile", points: [{ x: p.x0, z: p.z0 }, { x: p.x1, z: p.z0 }, ...top], y: p.y0, d });
    }
    if (l.kind === "panels") {
      const { joint = PART_DEFAULTS.panels.joint, screws } = l;
      const even = (size: number) => {
        const n = Math.max(1, Math.round(size / PANEL));
        return (size - (n - 1) * joint) / n;
      };
      const [pw, ph] = [l.w ?? even(w), l.h ?? even(h)];
      const face = Math.min(l.face ?? d, d);
      const lip = face < d ? Math.min(l.lip ?? Math.max(face * 2, d / 2), d) : 0;
      /** Full panels, and what is left over at the end. */
      const run = (size: number, one: number): { at: number; size: number; n: number }[] => {
        const n = count(0, size + 1e-3, one + joint, one);
        const left = size - n * (one + joint);
        return [...(n ? [{ at: 0, size: one, n }] : []), ...(left > 1 ? [{ at: n * (one + joint), size: left, n: 1 }] : [])];
      };
      for (const row of run(h, ph))
        for (let r = 0; r < row.n; r++) {
          const z = p.z0 + row.at + r * (ph + joint);
          for (const col of run(w, pw)) {
            const spread = times(col.n, { dx: pw + joint });
            add({ kind: "box", x: p.x0 + col.at, y: p.y0, z, w: col.size, d: face, h: row.size, ...spread });
            if (lip > face && col.size > 3 * face && row.size > 3 * face) add({ kind: "box", x: p.x0 + col.at, y: p.y0 + face, z, w: col.size, d: lip - face, h: row.size, board: face, ...spread });
            if (screws) {
              const inset = Math.min(1.5 * IN, col.size / 6, row.size / 4);
              const ups = Math.max(2, Math.round((row.size - 2 * inset) / screws) + 1);
              for (const x of [inset, col.size - inset])
                for (let c = 0; c < col.n; c++)
                  add({ kind: "cylinder", x: p.x0 + col.at + c * (pw + joint) + x, y: p.y0 - 4, z: z + inset, r: 6, length: 4, axis: "y", color: "#2a2a2a", ...times(ups, { dz: (row.size - 2 * inset) / (ups - 1) }) }, true);
            }
          }
        }
      // It is dark behind the joints.
      if (lip && w > 60 && h > 60 && (w > pw + joint || h > ph + joint)) add({ kind: "box", x: p.x0 + 5, y: p.y0 + lip, z: p.z0 + 5, w: w - 10, d: 1, h: h - 10, color: DARK }, true);
      return;
    }
    if (l.kind === "ribs") {
      const { pitch = PART_DEFAULTS.ribs.pitch, runs = "across" } = l;
      const size = runs === "across" ? h : w;
      const n = Math.max(1, Math.min(24, Math.round(size / pitch)));
      const one = size / n;
      const t = Math.min(d / 3, Math.max(1.5, d / 12));
      // Wide faces with narrow grooves between them, folded from one sheet.
      const front: [number, number][] = Array.from({ length: n }, (_, k): [number, number][] => [[k * one, d - t], [(k + 0.12) * one, d - t], [(k + 0.24) * one, 0], [(k + 0.88) * one, 0]]).flat();
      front.push([size, d - t]);
      const sheet: [number, number][] = [...front, ...front.map(([a, b]): [number, number] => [a, b + t]).reverse()];
      return runs === "across" ? add({ kind: "rail", points: sheet.map(([a, b]) => ({ y: p.y0 + b, z: p.z0 + a })), x: p.x0, w }) : add({ kind: "slab", points: sheet.map(([a, b]) => ({ x: p.x0 + a, y: p.y0 + b })), z: p.z0, h });
    }
    if (l.kind === "bars") {
      const { shape = "c", runs = "up", spacing = PART_DEFAULTS.bars.spacing, size = PART_DEFAULTS.bars.size, gauge = PART_DEFAULTS.bars.gauge, offset = 0 } = l;
      const points = section(shape, size, gauge, d);
      const wide = Math.max(...points.map(([a]) => a));
      const [lo, hi] = runs === "up" ? [p.x0, p.x1] : [p.z0, p.z1];
      const n = count(lo + offset, hi, spacing, wide);
      if (!n) return fail(`layers[${i}]${l.name ? ` (${l.name})` : ""}: not one bar fits. Make "size" or "offset" smaller.`);
      const hollow = shape === "tube" && gauge * 2 < Math.min(size, d) ? { board: gauge } : {};
      if (runs === "up") add({ kind: "slab", points: points.map(([a, b]) => ({ x: lo + offset + a, y: p.y0 + b })), z: p.z0, h, ...hollow, ...times(n, { dx: spacing }) });
      else add({ kind: "rail", points: points.map(([a, b]) => ({ y: p.y0 + b, z: lo + offset + a })), x: p.x0, w, ...hollow, ...times(n, { dz: spacing }) });
      return;
    }
    const { w: cw = PART_DEFAULTS.clips.w, h: ch = PART_DEFAULTS.clips.h, spacing = PART_DEFAULTS.clips.spacing, rows = PART_DEFAULTS.clips.rows } = l;
    const n = count(p.x0, p.x1, spacing, cw);
    if (!n) return fail(`layers[${i}]${l.name ? ` (${l.name})` : ""}: not one clip fits. Make "w" smaller.`);
    // The top row lines up with the top edge, where clips are seen.
    for (const z of spots(0, h, rows, ch)) add({ kind: "box", x: p.x0, y: p.y0, z: p.z1 - z - ch, w: cw, d, h: ch, ...times(n, { dx: spacing }) });
  });
  return { solids, from };
}

const inch = (n: number) => n * IN;
const studs: WallPart = { kind: "bars", name: "metal studs", thickness: inch(6), shape: "c", runs: "up", spacing: inch(16), size: inch(1.625), material: "brushed-metal", color: "#cbc8c4" };
const sheathing: WallPart = { kind: "sheet", name: "sheathing", thickness: inch(0.625), material: "sheathing" };
const barrier: WallPart = { kind: "sheet", name: "air barrier", thickness: 2, material: "membrane", color: "#1f466b", edge: "wavy" };
const wool: WallPart = { kind: "sheet", name: "insulation", thickness: inch(6), material: "rockwool" };
const girts = (runs: Runs, spacing = 24): WallPart => ({ kind: "bars", name: "z-girts", shape: "z", runs, spacing: inch(spacing), size: inch(2.25), gauge: 6, color: "#55524f", within: true, ...(runs === "across" ? { offset: inch(3) } : {}) });
const backup = (runs: Runs): WallPart[] => [wool, girts(runs), barrier, sheathing, studs];

export interface WallPreset {
  id: string;
  name: string;
  wall: WallBuild;
}
export const WALL_PRESETS: readonly WallPreset[] = [
  {
    id: "aluminum-composite",
    name: "Aluminum composite panels",
    wall: { width: inch(50), height: inch(56), layers: [{ kind: "panels", name: "panels", thickness: inch(2.25), joint: inch(0.5), face: 4, lip: inch(1), material: "painted-metal", color: "#8c9891" }, ...backup("across")] },
  },
  {
    id: "phenolic",
    name: "Phenolic panels",
    wall: {
      width: inch(50),
      height: inch(56),
      layers: [
        { kind: "panels", name: "panels", thickness: 10, h: inch(40), joint: inch(0.25), material: "wood-dark", grain: "z", screws: inch(16) },
        { kind: "bars", name: "channels", thickness: inch(1), shape: "hat", runs: "up", spacing: inch(16), size: inch(1.5), gauge: 3, color: "#3b3b3b" },
        { kind: "sheet", name: "wrap", thickness: 2, material: "membrane", color: "#4b4b4b", edge: "wavy" },
        ...backup("across"),
      ],
    },
  },
  {
    id: "corrugated",
    name: "Corrugated metal panels",
    wall: { width: inch(50), height: inch(56), layers: [{ kind: "ribs", name: "ribbed panel", thickness: inch(0.875), pitch: inch(5.333), runs: "across", material: "painted-metal", color: "#a9adb5" }, ...backup("up")] },
  },
  {
    id: "screenwall",
    name: "Screenwall",
    wall: {
      width: inch(50),
      height: inch(56),
      layers: [
        { kind: "ribs", name: "ribbed panel", thickness: inch(0.875), pitch: inch(8), runs: "across", material: "painted-metal", color: "#a99f94" },
        { kind: "bars", name: "hat channels", thickness: inch(1.5), shape: "hat", runs: "up", spacing: inch(24), size: inch(1.5), gauge: 3, offset: inch(16), material: "brushed-metal", color: "#b4b8bc" },
        { kind: "bars", name: "steel girts", thickness: inch(4), shape: "tube", runs: "across", spacing: inch(36), size: inch(4), gauge: 6, offset: inch(6), material: "brushed-metal", color: "#a2a6aa" },
      ],
    },
  },
];

/** The side a view shows. */
export const sideOf = (view: ViewSpec): "left" | "right" => ((typeof view === "string" ? view.endsWith("left") : view.turn < 0) ? "left" : "right");

/** The 3D view of a wall. Throws when it can't be built. */
export function wallRecipe(wall: WallBuild, view: ViewSpec, edgeColor?: string): SolidsRecipe {
  return { solids: wallSolids(wall, sideOf(view)).solids, view, ...(edgeColor ? { edgeColor } : {}), wall };
}

/** A 3D view from a file, checked again. Null when it is damaged; a damaged wall leaves its solids. */
export function readSavedRecipe(raw: unknown): SolidsRecipe | null {
  const recipe = readRecipe(raw);
  const wall = (raw as { wall?: unknown } | null)?.wall;
  if (!recipe || wall === undefined) return recipe;
  try {
    return { ...recipe, wall: readWall(wall) };
  } catch {
    return recipe;
  }
}

/** The layer a name or place in the list (from 0) stands for. Throws when there is none. */
export function findPart(wall: WallBuild, ref: unknown): number {
  const at = typeof ref === "number" ? (wall.layers[ref] ? ref : -1) : wall.layers.findIndex((l) => l.name === ref);
  return at >= 0 ? at : fail(`no layer ${JSON.stringify(ref)}. It has ${wall.layers.map((l, i) => (l.name ? `${i} (${l.name})` : `${i} (${l.kind})`)).join(", ")}.`);
}
