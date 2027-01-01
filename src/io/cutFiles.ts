// Files for the shop that cuts the panels: one full-size DXF for each panel number, zipped with a cutting list and
// a page of instructions. Cutting shops ask for closed outlines at 1:1 in model space, one layer for each kind of
// work, one part in a file and nothing else: no text, dimensions or frames (SendCutSend, Xometry, lasercut.parts,
// CutPro). So what a person has to know stands in the file name, the list and the instructions. Only the number and the
// type and color of a panel are also in the file, on a layer of their own that says that it isn't cut.
import { strToU8, zipSync } from "fflate";
import { type FixingSettings, type Hold, fixings, rivetHole } from "../kernel/fixings";
import { type FlatPattern, flatPattern } from "../kernel/flatPattern";
import { type Panel, type PanelLayout, type PanelPicture, isImperial, samePanel } from "../kernel/panels";
import { sheetOrder } from "../kernel/panelOrder";
import type { UnitSystem } from "../kernel/types";
import { MM_PER } from "../kernel/units";
import { textWidth } from "../kernel/textMetrics";
import type { Vec2 } from "../kernel/vec";
import { structureDxf } from "./dxfFile";
import { type Cell, writeXlsx } from "./xlsx";

/** back: as the panel lies on the router with its finished face down, which is how the grooves are cut. */
export const SIDES = ["back", "face"] as const;
export type Side = (typeof SIDES)[number];

export interface CutOptions {
  /** Missing: back for panels with folded edges, face for flat ones. */
  side?: Side;
  /** Units of the files. */
  unit: "in" | "mm";
  /** mm: the hole drilled in the inside corners of folded panels. Flat ones get inside corners as round as this hole. */
  hole?: number;
  /** The fastening layout in the drawing, for the rivet holes of boards. "changed": it was altered by hand, so it can't be read. Null or missing: there is none. */
  fixing?: FixingSettings | "changed" | null;
  /** mm: diameter of holes drilled in the folded edges for mounting clips when `fixing` is given. Omitted: no clip holes. */
  clipHole?: number;
  /** Extra holes copied onto layout panels, keyed by the panel's place in the picture (coordinates on the layout wall/soffit). */
  copiedHoles?: Map<number, { at: Vec2; fixed?: true; r: number }[]>;
}
/** A point of a closed outline. `bulge`: the edge that starts here is an arc, as DXF has it. */
export interface CutPoint extends Vec2 {
  bulge?: number;
}
/** What is cut from one blank, in mm from the lower left corner of the blank, as seen from `side`. */
export interface CutPart {
  width: number;
  height: number;
  /** Closed: the outside, then the windows. */
  cut: CutPoint[][];
  slits: [Vec2, Vec2][];
  grooves: [Vec2, Vec2][];
  drill: { c: Vec2; r: number }[];
  /** Rivet holes of boards. */
  fixed: { c: Vec2; r: number }[];
  slide: { c: Vec2; r: number }[];
  /** Clip mounting holes in folded edges. */
  clips?: { c: Vec2; r: number }[];
  clash?: true;
}

export const LAYERS = [
  { name: "CUT", color: 1, what: "Cut through. The lines are the edges of the finished piece: run the cutter on the waste side, outside the outline and inside the windows." },
  { name: "SLIT", color: 6, what: "Cut through along the line, from the drilled hole to the edge." },
  { name: "VGROOVE", color: 5, what: "Middle of the fold grooves. Cut them in the back; do not cut through the finished face." },
  { name: "DRILL", color: 3, what: "Holes in the inside corners. Drill them first." },
  { name: "RIVET_FIXED", color: 4, what: "Hole for the one rivet that keeps the board in place. Drill through, at the size drawn." },
  { name: "RIVET_SLIDE", color: 30, what: "Holes for the other rivets. They are wider, so that the board can move. Drill through, at the size drawn." },
  { name: "CLIP_HOLE", color: 2, what: "Holes in the folded edges for mounting clips. Drill before folding." },
] as const;

/** Feature lists of a part in the exact order of `LAYERS`. */
export const layerLists = (p: CutPart) => [p.cut, p.slits, p.grooves, p.drill, p.fixed, p.slide, p.clips ?? []] as const;

/** For what a panel is called. Cutting programs are given every layer, so the name itself says what it is not for. */
export const NOTE_LAYER = { name: "NOTE_DO_NOT_CUT", color: 8, what: "Panel numbers and what the material is called, to know the pieces by. Nothing to cut: switch this layer off for the machine." } as const;

/** FunderMax asks for a radius of at least 5 mm in inside corners; 1/4" is the next inch size. The hole in folded panels is our own start: no maker gives one. */
export const defaultHole = (p: PanelLayout, unit: "in" | "mm") => (p.returns ? (unit === "in" ? 0.25 * MM_PER.in : 6) : unit === "in" ? 0.5 * MM_PER.in : 10);
export const defaultSide = (p: PanelLayout): Side => (p.returns ? "back" : "face");

/** An outline whose corners that point into the piece are arcs. The piece lies at the left of the outline. */
export function rounded(ring: Vec2[], r: number): CutPoint[] {
  const n = ring.length;
  return ring.flatMap((b, i): CutPoint[] => {
    const [a, c] = [ring[(i + n - 1) % n], ring[(i + 1) % n]];
    const [la, lc] = [Math.hypot(b.x - a.x, b.y - a.y), Math.hypot(c.x - b.x, c.y - b.y)];
    const [u, v] = [{ x: (b.x - a.x) / la, y: (b.y - a.y) / la }, { x: (c.x - b.x) / lc, y: (c.y - b.y) / lc }];
    const turn = Math.atan2(u.x * v.y - u.y * v.x, u.x * v.x + u.y * v.y);
    if (turn > -1e-6) return [b];
    // Two corners can share an edge, so each takes less than half of it.
    const t = Math.min(r * Math.tan(-turn / 2), 0.49 * la, 0.49 * lc);
    return [{ x: b.x - u.x * t, y: b.y - u.y * t, bulge: Math.tan(turn / 4) }, { x: b.x + v.x * t, y: b.y + v.y * t }];
  });
}

/** A piece whose edges fold, unfolded, from the lower left corner of its blank. `at` puts a point of the face there too. */
export function foldedPart(f: FlatPattern, back: boolean, r: number): { part: CutPart; at: (v: Vec2) => Vec2 } {
  const { x0, y0, x1, y1 } = f.box;
  const at = (v: Vec2): Vec2 => ({ x: back ? x1 - v.x : v.x - x0, y: v.y - y0 });
  const line = (a: Vec2, b: Vec2): [Vec2, Vec2] => [at(a), at(b)];
  return {
    at,
    part: {
      width: x1 - x0,
      height: y1 - y0,
      // Turned over, an outline runs the other way round.
      cut: [f.outer, ...f.holes].map((ring) => (back ? ring.map(at).reverse() : ring.map(at))),
      slits: f.slits.map(([a, b]) => line(a, b)),
      grooves: f.folds.map(({ a, b }) => line(a, b)),
      drill: f.reliefs.map((c) => ({ c: at(c), r })),
      fixed: [],
      slide: [],
      ...(f.clash ? { clash: true as const } : {}),
    },
  };
}

/** `rivets`: where the board is held, on the drawing of the wall or soffit, with the radius of each hole. `clipHolds`: clip positions on folded panel edges. */
export function cutPart(
  p: PanelLayout,
  q: Panel,
  o: CutOptions,
  rivets: { at: Vec2; fixed?: true; r: number }[] = [],
  clipHolds: Hold[] = [],
): CutPart {
  const r = (o.hole ?? defaultHole(p, o.unit)) / 2;
  const { part, at } = foldedPart(flatPattern(p, q), (o.side ?? defaultSide(p)) === "back", r);
  const toBlank = (v: Vec2) => at({ x: p.face ? q.x + q.width - v.x : v.x - q.x, y: v.y - q.y });
  // A soffit is drawn as a mirror on the floor shows it; the flat pattern is already turned over.
  const held = rivets.map(({ at: v, fixed, r }) => ({ c: toBlank(v), r, fixed }));
  const holes = (fixed: boolean) => held.filter((h) => !!h.fixed === fixed).map(({ c, r }) => ({ c, r }));
  const flange = p.returns?.length && o.clipHole ? Math.max(0, (p.returns[0] - (p.fold ?? 0)) / 2) : 0;
  const clipR = (o.clipHole ?? 0) / 2;
  const clips =
    flange > 0 && clipR > 0
      ? clipHolds.flatMap((h) => {
          if (h.dir || h.beyond) return [];
          const dx = Math.abs(h.at.x - q.x) < 1 ? -flange : Math.abs(h.at.x - (q.x + q.width)) < 1 ? flange : 0;
          const dy = Math.abs(h.at.y - q.y) < 1 ? -flange : Math.abs(h.at.y - (q.y + q.height)) < 1 ? flange : 0;
          if (!dx && !dy) return [];
          return [{ c: toBlank({ x: h.at.x + dx, y: h.at.y + dy }), r: clipR }];
        })
      : [];
  return {
    ...part,
    ...(p.returns ? {} : { cut: part.cut.map((ring) => rounded(ring, r)), drill: [] }),
    fixed: holes(true),
    slide: holes(false),
    ...(clips.length ? { clips } : {}),
  };
}

interface CutPen {
  line(layer: string, a: Vec2, b: Vec2): void;
  circle(layer: string, c: Vec2, r: number): void;
  outline(layer: string, points: CutPoint[], closed: boolean): void;
  /** One line of words with its middle at `at`, turned by `angle` degrees. */
  text(layer: string, at: Vec2, height: number, words: string, angle: number): void;
}

/** AutoCAD 2000 files are plain ASCII: other letters go out as AutoCAD writes them. */
const dxfWords = (s: string) => s.replace(/[\x00-\x1f\x7f]/g, " ").replace(/[^\x20-\x7e]/g, (c) => `\\U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`);
/** Lines of words in the middle of a panel, along its longer side, each as large as fits. Other programs draw letters up to 1.4 times as wide. */
export function notesOn(pen: CutPen, rows: string[], { x, y, w, h }: { x: number; y: number; w: number; h: number }) {
  const up = h > w;
  const [long, short] = up ? [h, w] : [w, h];
  const most = Math.min(50, (0.5 * short) / rows.length);
  rows.forEach((words, k) => {
    const off = ((rows.length - 1) / 2 - k) * 1.6 * most;
    pen.text(NOTE_LAYER.name, up ? { x: x + w / 2 - off, y: y + h / 2 } : { x: x + w / 2, y: y + h / 2 + off }, Math.min(most, (0.6 * long) / textWidth(words, 1)), words, up ? 90 : 0);
  });
}

/** Lines, circles and outlines as an AutoCAD 2000 file, the oldest kind that says which units it is in. In mm; `draw` puts them in the order of the work. */
export function plainDxf(unit: "in" | "mm", layers: { name: string; color: number }[], draw: (pen: CutPen) => void): string {
  const k = unit === "in" ? 1 / MM_PER.in : 1;
  const n = (mm: number) => {
    const s = String(Math.round(mm * k * 1e6) / 1e6 + 0);
    return /[.e]/.test(s) ? s : `${s}.0`;
  };
  const out: string[] = [];
  const g = (...items: (string | number)[]) => out.push(...items.map(String));
  g(0, "SECTION", 2, "HEADER", 9, "$ACADVER", 1, "AC1015", 9, "$DWGCODEPAGE", 3, "ANSI_1252", 9, "$INSUNITS", 70, unit === "in" ? 1 : 4, 9, "$LUNITS", 70, 2, 9, "$MEASUREMENT", 70, unit === "in" ? 0 : 1, 0, "ENDSEC");
  g(0, "SECTION", 2, "TABLES", 0, "LTYPE", 2, "CONTINUOUS", 70, 0, 3, "Solid line", 72, 65, 73, 0, 40, "0.0");
  for (const l of [...(layers.some((x) => x.name === "0") ? [] : [{ name: "0", color: 7 }]), ...layers]) g(0, "LAYER", 2, l.name, 70, 0, 62, l.color, 6, "CONTINUOUS");
  g(0, "ENDSEC", 0, "SECTION", 2, "ENTITIES");
  draw({
    line: (layer, a, b) => g(0, "LINE", 8, layer, 10, n(a.x), 20, n(a.y), 30, "0.0", 11, n(b.x), 21, n(b.y), 31, "0.0"),
    circle: (layer, c, r) => g(0, "CIRCLE", 8, layer, 10, n(c.x), 20, n(c.y), 30, "0.0", 40, n(r)),
    outline(layer, points, closed) {
      g(0, "LWPOLYLINE", 8, layer, 90, points.length, 70, closed ? 1 : 0);
      for (const v of points) g(10, n(v.x), 20, n(v.y), ...(v.bulge ? [42, String(+v.bulge.toFixed(9))] : []));
    },
    text: (layer, at, height, words, angle) => g(0, "TEXT", 8, layer, 10, n(at.x), 20, n(at.y), 30, "0.0", 40, n(height), 1, dxfWords(words), 50, `${angle}.0`, 72, 1, 11, n(at.x), 21, n(at.y), 31, "0.0", 73, 2),
  });
  g(0, "ENDSEC");
  return `${structureDxf(out, { sheets: [], page: { paper: { w: 420, h: 297 }, tags: [] }, imperial: unit === "in", dimVars: [], safe: (t) => t, comment: "" }).join("\r\n")}\r\n`;
}

/** One part as a file. `notes`: what it is called, on the layer that isn't cut. */
export function cutDxf(part: CutPart, unit: "in" | "mm", notes: string[] = []): string {
  const lists = layerLists(part);
  const used = LAYERS.filter((_, i) => lists[i].length);
  return plainDxf(unit, [...used, ...(notes.length ? [NOTE_LAYER] : [])], (pen) => {
    // In the order the shop works: the piece comes loose last.
    for (const [layer, list] of [["DRILL", part.drill], ["RIVET_FIXED", part.fixed], ["RIVET_SLIDE", part.slide], ["CLIP_HOLE", part.clips ?? []]] as const) for (const { c, r } of list) pen.circle(layer, c, r);
    for (const [a, b] of part.grooves) pen.line("VGROOVE", a, b);
    for (const [a, b] of part.slits) pen.line("SLIT", a, b);
    for (const ring of [...part.cut.slice(1), part.cut[0]]) pen.outline("CUT", ring, true);
    if (notes.length) notesOn(pen, notes, { x: 0, y: 0, w: part.width, h: part.height });
  });
}
/** What a file makes the machine do, without the words in it: two files that are the same here cut the same. */
export function workOf(dxf: string): string {
  const lines = dxf.split(/\r?\n/);
  const out: string[][] = [];
  for (let i = lines.indexOf("ENTITIES") + 1; i > 0 && i + 1 < lines.length && lines[i + 1] !== "ENDSEC"; i += 2) {
    const [code, value] = [lines[i].trim(), lines[i + 1]];
    if (code === "0") out.push([value]);
    // Handles only count the records of a file.
    else if (code !== "5" && code !== "330") out.at(-1)?.push(`${code} ${value}`);
  }
  const units = lines[lines.indexOf("$INSUNITS") + 2];
  return [units, ...out.filter((e) => !e.includes(`8 ${NOTE_LAYER.name}`)).map((e) => e.join("\n"))].join("\n\n");
}

/** Without the signs that Windows doesn't allow in the name of a file. */
export const fileSafe = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").replace(/^[. ]+|[. ]+$/g, "");
/** What the material is called, in front of the name of a file. Two colors have the same numbers, and files get moved out of their folders. */
export const materialIn = (name: string | null | undefined) => { const s = name && fileSafe(fileSafe(name).slice(0, 60)); return s ? `${s} - ` : ""; };

export interface CutFile {
  name: string;
  panel: string;
  count: number;
  /** Size of the blank, mm. */
  width: number;
  height: number;
}
export interface CutSet {
  /** The layers that something is on. */
  layers: string[];
  zip: Uint8Array;
  files: CutFile[];
  side: Side;
  hole: number;
  /** Numbers of the panels without a file, because their folded edges run into each other. */
  left: string[];
  /** Numbers of the panels that don't fit on a sheet. They do have a file. */
  tooLarge: string[];
  /** Rivet holes in one of every file, all together. */
  rivets: number;
  /** Numbers left out because the panels that share them have different holes. */
  unlike: string[];
  /** Clip mounting holes in folded edges across one of every file. */
  clips?: number;
  /** What to know about the holes for fasteners, in a sentence or more. */
  fasteners: string;
}

export function cuttingFiles(p: PanelLayout, pic: PanelPicture, units: UnitSystem, options: Partial<CutOptions> = {}): CutSet {
  const o = { unit: isImperial(units) ? ("in" as const) : ("mm" as const), ...options };
  const side = o.side ?? defaultSide(p);
  const hole = o.hole ?? defaultHole(p, o.unit);
  const size = (mm: number) => +(o.unit === "in" ? mm / MM_PER.in : mm).toFixed(o.unit === "in" ? 4 : 2);
  // Every number gets its own file. Panels that share a number are one part, cut several times.
  const parts = p.numbers === "same" ? pic.types.map((t) => ({ q: t.panel, mark: t.mark, count: t.count })) : pic.panels.map((q) => ({ q, mark: q.mark, count: 1 }));
  const boards = p.system === "phenolic";
  const wantClips = !boards && !!p.returns && !!o.clipHole && o.clipHole > 0;
  const plan = (boards || wantClips) && o.fixing && o.fixing !== "changed" ? fixings(p, o.fixing, units) : null;
  // The same panels in the same order as in the picture.
  const holds = new Map<Panel, Hold[]>(plan?.panels.map((h, i) => [pic.panels[i], h.holds]));
  let rivets = 0;
  let clips = 0;
  const zip: Record<string, Uint8Array> = {};
  const taken = new Set<string>();
  const files: CutFile[] = [];
  const left: string[] = [];
  const firsts: { q: Panel; mark: string }[] = [];
  const rows: Cell[][] = [];
  let holes = false;
  let grooves = false;
  let slits = false;
  let round = false;
  const unlike: string[] = [];
  /** The holes on one panel as measured from its own corner, to see whether two are drilled alike. */
  const drilled = (i: number) => (o.copiedHoles?.get(i) ?? []).map((h) => [h.at.x - pic.panels[i].x, h.at.y - pic.panels[i].y, h.r].map(Math.round).join() + (h.fixed ? "f" : "")).sort().join(";");
  for (const { q, mark, count } of parts) {
    const baseRivets = boards ? (holds.get(q)?.map((h) => ({ at: h.at, fixed: h.fixed, r: rivetHole(q, !!h.fixed, units) / 2 })) ?? []) : [];
    const at = pic.panels.indexOf(q);
    if (p.numbers === "same" && pic.panels.some((other, i) => other.mark === q.mark && drilled(i) !== drilled(at))) {
      unlike.push(mark);
      continue;
    }
    const extraHoles = o.copiedHoles?.get(at) ?? [];
    const clipHolds = wantClips ? (holds.get(q) ?? []) : [];
    const part = cutPart(p, q, { ...o, side, hole }, [...baseRivets, ...extraHoles], clipHolds);
    if (part.clash) {
      left.push(mark);
      continue;
    }
    const base = `${fileSafe(mark) || "panel"}_${side}`;
    let name = base;
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base}_${i}`;
    taken.add(name.toLowerCase());
    name += ".dxf";
    zip[name] = strToU8(cutDxf(part, o.unit));
    files.push({ name, panel: mark, count, width: part.width, height: part.height });
    const like = firsts.find((f) => samePanel(f.q, q));
    if (!like) firsts.push({ q, mark });
    rivets += part.fixed.length + part.slide.length;
    clips += part.clips?.length ?? 0;
    grooves ||= part.grooves.length > 0;
    slits ||= part.slits.length > 0;
    holes ||= part.drill.length > 0;
    round ||= part.cut.some((r) => r.some((v) => v.bulge));
    rows.push([name, mark, count, size(part.width), size(part.height), size(q.width), size(q.height), part.cut.length - 1, like?.mark ?? null, ...(plan && boards ? [part.fixed.length, part.slide.length] : []), ...(wantClips && plan ? [part.clips?.length ?? 0] : []), ...(p.direction ? [p.direction === "up" ? "Up and down (Y)" : "Left to right (X)"] : []), ...(p.finish ? [p.finish] : [])]);
  }
  const tooLarge = sheetOrder(p, pic)?.tooLarge ?? [];
  const copied = files.length > 0 && !!o.copiedHoles?.size;
  const fasteners = !boards
    ? copied
      ? "The holes on the RIVET layers are those copied onto the panels in the drawing. Do not drill until the project engineer has approved them."
      : clips > 0
      ? `The clip holes (${size(o.clipHole!)} ${o.unit}) come from the fastening layout, which is a proposal. Do not drill until the project engineer has approved it.${plan?.warnings.length ? ` ${plan.warnings.join(" ")}` : ""}`
      : "Holes for clips, corner angles and other fasteners are not in the files."
    : plan
      ? `The rivet holes come from the fastening layout, which is a proposal. Do not drill until the project engineer has approved it.${plan.warnings.length ? ` ${plan.warnings.join(" ")}` : ""}`
      : `The files have NO RIVET HOLES, because ${o.fixing === "changed" ? "the fastening layout in the drawing was changed by hand" : "the drawing has no fastening layout"}. The boards still have to be drilled.`;
  const on: Record<string, boolean> = { CUT: true, SLIT: slits, VGROOVE: grooves, DRILL: holes, RIVET_FIXED: rivets > 0, RIVET_SLIDE: rivets > 0, CLIP_HOLE: clips > 0 };
  const layers = LAYERS.map((l) => l.name).filter((l) => on[l]);
  if (files.length) {
    const heads = ["File", "Panel", "Quantity", `Blank width (${o.unit})`, `Blank height (${o.unit})`, `Face width (${o.unit})`, `Face height (${o.unit})`, "Windows cut out", "Same shape as panel", ...(plan && boards ? ["Fixed rivet holes", "Sliding rivet holes"] : []), ...(wantClips && plan ? ["Clip holes"] : []), ...(p.direction ? ["Finish runs"] : []), ...(p.finish ? ["Finish"] : [])];
    const total: Cell[] = heads.map((_, i) => (i === 0 ? `Total: ${files.length} files` : i === 2 ? { sum: [2, rows.length + 1], value: files.reduce((s, f) => s + f.count, 0) } : null));
    zip["Cutting list.xlsx"] = writeXlsx([{ name: "Cutting list", rows: [heads, ...rows, total], widths: heads.map((h, i) => (i === 0 || h === "Finish" ? 24 : 16)), total: 1 }]);
    const text = [
      `CUTTING FILES${p.name ? `: ${p.name}` : ""}`,
      ...(p.verified ? [] : [`DO NOT CUT YET: the ${p.face ?? "wall"} has not been measured on site, so the sizes can still change.`]),
      ...(left.length ? [`NOT INCLUDED: ${left.join(", ")}. Their folded edges run into each other, so the drawing has to change first.`] : []),
      ...(tooLarge.length ? [`LARGER THAN THE SHEET: ${tooLarge.join(", ")}.`] : []),
      `Every DXF is one panel, unfolded, at full size (1:1). One drawing unit is one ${o.unit === "in" ? "inch" : "millimeter"}. The lower left corner of the blank is at 0,0. Compare the overall size with the cutting list before you cut.`,
      side === "back"
        ? "The files show the BACK of the panel, as it lies on the router with its finished face down. They are already mirrored: do not mirror them again."
        : `The files show the FINISHED FACE of the panel.${grooves ? " The grooves go in the back, so mirror the files if the finished face lies down on the router." : " Mirror them if you cut with the finished face down."}`,
      ...(p.face ? ["The drawing shows this soffit as a reflected plan, so its panels look turned over there. The files are right as they are."] : []),
      `Layers:\r\n${LAYERS.filter((l) => on[l.name]).map((l) => `  ${l.name.padEnd(11)} ${l.what}`).join("\r\n")}`,
      fasteners,
      ...(grooves ? [`Shape and depth of the grooves: as the maker of the sheet asks. Fold all edges back 90 degrees. The sizes have ${size(p.fold ?? 0)} ${o.unit} taken off for each fold. Make a test bend with your own tools before you cut the rest, and tell us if yours differs.`] : []),
      ...(holes ? [`The holes are drawn ${size(hole)} ${o.unit} wide. Use the size you normally drill.`] : []),
      ...(round ? [`Inside corners have a radius of ${size(hole / 2)} ${o.unit}, or less where an edge is too short for it. Do not cut them sharp: they crack.`] : []),
      ...(p.direction ? ["Keep the direction of the finish as in the cutting list. Do not turn parts to save material."] : []),
    ];
    zip["READ ME FIRST.txt"] = strToU8(`${text.join("\r\n\r\n")}\r\n`);
  }
  return { zip: zipSync(zip), files, layers, side, hole, left, unlike, tooLarge, rivets, ...(clips ? { clips } : {}), fasteners };
}
