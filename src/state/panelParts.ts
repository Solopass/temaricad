// Cutting files and a cutting list for the panels that are drawn: outlines with a number and holes, read from a PDF, put
// there from a cut list, or drawn by hand. One number is one part: panels that share a number and differ get no file.
// (Layouts made by draw.panels have their own way, as they know folds and rivets: io/cutFiles.)
import { strToU8, zipSync } from "fflate";
import { type CutPart, LAYERS, NOTE_LAYER, type Side, cutDxf, fileSafe, foldedPart, materialIn, rounded } from "../io/cutFiles";
import { type Cell, type Sheet, writeXlsx } from "../io/xlsx";
import { foldedPattern } from "../kernel/flatPattern";
import { isImperial, sizeText } from "../kernel/panels";
import type { PrimContext } from "../kernel/prims";
import { ringArea } from "../kernel/regionOps";
import type { CadDocument, Entity, Id } from "../kernel/types";
import { MM_PER } from "../kernel/units";
import { type Vec2, dist } from "../kernel/vec";
import { foldText, foldsTwice, framed, shownName } from "./cutList";
import { foldsOf, originOf } from "./cutPanels";
import { type ClipRule, clipSpots } from "./flatClips";
import { type FlatPiece, MISSING_COUNT, flatPieces } from "./flatPiece";
import { type PanelState, STATES, type StateName, stateName } from "./openQuestions";
import type { SheetPiece } from "./fullSheets";
import type { Op } from "./ops";
import { DOUBT_TAG, type HolePanel, READ_TAG, checkHoles, findHoles } from "./panelHoles";

/** Two outlines, or two holes, that differ by less than this are the same: lines of a PDF are rounded, mm. Our own choice, 1/16". */
const SAME = 1.6;
/** Holes at the same places but for this much were meant to be the same: a sheet often draws them a little off, mm. 1/4", our own choice. */
const HOLE_OFF = 6.35;
/** A hole drawn narrower than this stands for one whose width nobody knows, mm. */
const REAL_HOLE = 1.5;

export interface PartHole {
  c: Vec2;
  /** Width, mm. */
  d: number;
  fixed: boolean;
}
/** A panel as it is cut: straight, from its lower left corner, seen from its face. */
export interface PanelPart {
  panel: HolePanel;
  mark: string;
  width: number;
  height: number;
  /** The outside counter-clockwise, then what is cut out inside, clockwise. */
  rings: Vec2[][];
  holes: PartHole[];
}
/** Holes that the program itself could not place for certain. */
const unsureHoles = (p: PanelPart) => p.panel.holes.some((h) => h.circles.some((c) => c.tags?.includes(DOUBT_TAG)));

/**
 * Panels whose whole pattern sits to one side: a little further from one edge than from the other, where the rest of the
 * sheet is the same from both. Sheets are drawn like that by mistake, and then every hole of the panel is off.
 */
function asideHoles(all: PanelPart[]): PanelPart[] {
  const lean = all.flatMap((p) => {
    const x = p.holes.map((h) => h.c.x);
    if (p.rings[0].length !== 4 || x.length < 4 || Math.max(...x) - Math.min(...x) < 100) return [];
    return [{ p, by: Math.abs(Math.min(...x) - (p.width - Math.max(...x))) }];
  });
  // Where many panels differ from side to side, that is how this job is laid out.
  if (lean.filter((q) => q.by <= 1.6).length < 0.8 * lean.length) return [];
  return lean.filter((q) => q.by > 6.4 && q.by < 12.7).map((q) => q.p);
}

/** Numbers of the panels whose holes have to be compared with the sheet before anyone drills. */
export function doubtfulHoles(all: PanelPart[]): string[] {
  return [...new Set([...all.filter(unsureHoles), ...asideHoles(all)].map((p) => p.mark))];
}

/** Panels that are cut alike. */
export interface PartGroup {
  mark: string;
  parts: PanelPart[];
}
export interface DrawnParts {
  groups: PartGroup[];
  /** Outlines read from a PDF that have no number. */
  unnumbered: HolePanel[];
  /** Panels drawn as the shop cuts them (state/foldedPanel). */
  flats: FlatPiece[];
}

const plain = (mark: string) => mark.toUpperCase().replace(/[\s.-]/g, "");
const turn = (p: Vec2, a: number): Vec2 => ({ x: p.x * Math.cos(a) - p.y * Math.sin(a), y: p.x * Math.sin(a) + p.y * Math.cos(a) });

function partOf(panel: HolePanel, mark: string): PanelPart {
  const angle = framed(panel.rings[0]).frame.angle;
  const straight = panel.rings.map((r) => (angle ? r.map((p) => turn(p, -angle)) : r));
  const [x0, y0] = [Math.min(...straight[0].map((p) => p.x)), Math.min(...straight[0].map((p) => p.y))];
  const at = (p: Vec2): Vec2 => ({ x: p.x - x0, y: p.y - y0 });
  const rings = straight.map((r, i) => { const q = r.map(at); return ringArea(q) > 0 === (i === 0) ? q : q.reverse(); });
  return { panel, mark, width: Math.max(...rings[0].map((p) => p.x)), height: Math.max(...rings[0].map((p) => p.y)), rings, holes: panel.holes.map((h) => ({ c: at(angle ? turn(h.c, -angle) : h.c), d: h.d, fixed: h.fixed })) };
}
const sameRing = (a: Vec2[], b: Vec2[]) => a.length === b.length && b.some((_, s) => a.every((p, i) => dist(p, b[(i + s) % b.length]) < SAME));
const sameShape = (a: PanelPart, b: PanelPart) => Math.abs(a.width - b.width) < SAME && Math.abs(a.height - b.height) < SAME && a.rings.length === b.rings.length && a.rings.every((r, i) => (i ? b.rings.slice(1).some((q) => sameRing(r, q)) : sameRing(r, b.rings[0])));
/** How far the holes of two panels are apart at most, or null when they are other holes. */
function holesOff(a: PanelPart, b: PanelPart): number | null {
  if (a.holes.length !== b.holes.length) return null;
  const free = new Set(b.holes);
  let most = 0;
  for (const h of a.holes) {
    const q = [...free].filter((x) => x.fixed === h.fixed && Math.abs(x.d - h.d) < 0.3).sort((x, y) => dist(x.c, h.c) - dist(y.c, h.c))[0];
    if (!q || dist(q.c, h.c) > HOLE_OFF) return null;
    free.delete(q);
    most = Math.max(most, dist(q.c, h.c));
  }
  return most;
}
/** How unevenly the holes sit between the edges: the one drawn with more care is even. */
const uneven = (p: PanelPart) => (p.holes.length ? Math.abs(Math.min(...p.holes.map((h) => h.c.x)) - (p.width - Math.max(...p.holes.map((h) => h.c.x)))) : 0);

/** The numbered panels on the drawing, those with one number together. Pictures of panels, such as layouts and details, are left out. */
export function drawnParts(doc: CadDocument, ctx?: PrimContext): DrawnParts & { found: ReturnType<typeof findHoles> } {
  const found = findHoles(doc, ctx);
  const layouts = new Set(doc.entities.flatMap((e) => (e.kind === "polyline" && e.panels ? (e.groups ?? []).slice(-1) : [])));
  const own = found.panels.filter((p) => !p.e.groups?.some((g) => layouts.has(g)));
  const read = own.some((p) => p.e.tags?.includes(READ_TAG));
  // Beside panels read from a PDF, other shapes with a number are details and marks, unless they have holes.
  const mine = own.filter((p) => p.mark && (!read || p.e.tags?.includes(READ_TAG) || p.holes.length));
  const groups = new Map<string, PartGroup>();
  for (const p of mine) {
    const key = plain(p.mark!);
    (groups.get(key) ?? groups.set(key, { mark: p.mark!, parts: [] }).get(key)!).parts.push(partOf(p, p.mark!));
  }
  return { found, groups: [...groups.values()].sort((a, b) => a.mark.localeCompare(b.mark, "en", { numeric: true })), unnumbered: own.filter((p) => !p.mark && p.e.tags?.includes(READ_TAG)), flats: flatPieces(doc, ctx) };
}
/** Those that are cut alike, the most common first. The first of each is the one to cut by. */
export function kindsOf(parts: PanelPart[]): PanelPart[][] {
  const out: PanelPart[][] = [];
  for (const p of parts) {
    const k = out.find((q) => sameShape(q[0], p) && holesOff(q[0], p) !== null);
    if (k) k.push(p);
    else out.push([p]);
  }
  for (const k of out) {
    const like = (p: PanelPart) => k.filter((q) => (holesOff(p, q) ?? 99) < SAME).length;
    const best = k.map((p) => ({ p, n: like(p), u: uneven(p) })).reduce((a, b) => (b.n > a.n || (b.n === a.n && b.u < a.u - 0.1) ? b : a)).p;
    k.splice(k.indexOf(best), 1);
    k.unshift(best);
  }
  return out.sort((a, b) => b.length - a.length);
}

// ---- Own numbers for panels that differ ----

export interface Renumbered {
  ops: Op[];
  changed: { id: Id; from: string; to: string }[];
}
/**
 * Panels that share a number and are not cut alike get a letter behind it: P-1, P-1A, P-1B. The most common kind keeps the
 * plain number, and a letter goes again when the holes are the same again. Numbers that came with the sheet belong to
 * whoever drew it, so they change only with `sheet`.
 */
export function renumber(doc: CadDocument, d: DrawnParts, sheet = false): Renumbered {
  const taken = new Set(d.groups.map((g) => plain(g.mark)));
  const changed: Renumbered["changed"] = [];
  const texts = new Map<Id, string>();
  const give = (p: PanelPart, to: string) => {
    if (p.mark === to || !p.panel.label) return;
    changed.push({ id: p.panel.e.id, from: p.mark, to });
    texts.set(p.panel.label.id, p.panel.label.text.replace(p.mark, to));
  };
  /** By their plain number, as P-1 and P-1A are one size. */
  const families = new Map<string, PanelPart[]>();
  for (const g of d.groups) for (const p of g.parts) {
    const own = !!originOf(p.panel.e);
    if (!own && !sheet) continue;
    const base = own ? p.mark.replace(/(\d)[A-Z]$/i, "$1") : p.mark;
    (families.get(base) ?? families.set(base, []).get(base)!).push(p);
  }
  for (const [base, parts] of families) {
    const used = new Set<string>();
    for (const [i, kind] of kindsOf(parts).entries()) {
      const had = [...new Set(kind.map((p) => p.mark))].sort((a, b) => kind.filter((p) => p.mark === b).length - kind.filter((p) => p.mark === a).length);
      let to = i === 0 ? base : had.find((m) => m !== base && !used.has(plain(m)));
      if (!to) {
        const stem = base.replace(/(\d)[A-Z]$/i, "$1");
        for (let c = 0; c < 26 && !to; c++) {
          const next = `${stem}${String.fromCharCode(65 + c)}`;
          if (!taken.has(plain(next)) && !used.has(plain(next))) to = next;
        }
        if (!to) continue;
        taken.add(plain(to));
      }
      used.add(plain(to));
      for (const p of kind) give(p, to);
    }
  }
  const ops = doc.entities.flatMap((before, index): Op[] => (texts.has(before.id) ? [{ op: "replace", before, after: { ...before, text: texts.get(before.id)! } as Entity, index } as Op] : []));
  return { ops, changed };
}

// ---- Files ----

export interface PartOptions {
  side?: Side;
  unit?: "in" | "mm";
  /** Of a job: what each panel waits for. Then every state has a folder of its own, with how many to cut from there. */
  state?: (p: HolePanel) => PanelState | undefined;
  /** The hole in inside corners of panels that fold, mm. The others get inside corners as round as it. */
  hole?: number;
  /** What a type and color is called, where the drawing only knows its value. */
  call?: (color: string) => string;
  /** Holes for mounting clips in the folded edges of the panels that are drawn as they are cut. */
  clips?: ClipRule;
}
export interface PartFile {
  name: string;
  panel: string;
  count: number;
  /** What is cut out: with the folded edges, if there are any. */
  width: number;
  height: number;
  holes: number;
  folded?: true;
  /** How many of them are in each state, in a job. */
  states?: Partial<Record<StateName, number>>;
}
export interface PartSet {
  zip: Uint8Array;
  /** The same, not packed yet, and what each file is made from: state/fullSheets lays these out on full sheets. */
  entries: Record<string, Uint8Array>;
  pieces: SheetPiece[];
  unit: "in" | "mm";
  files: PartFile[];
  layers: string[];
  side: Side;
  /** All panels, with those that have no file. */
  panels: number;
  /** Numbers without a file, and why. */
  left: { panels: string[]; why: string; ids: Id[] }[];
  /** What to look at before anything is cut. */
  check: string[];
  holes: number;
}

/** Flat pieces with one number must be one part. */
function sameFlat(a: FlatPiece, b: FlatPiece): boolean {
  const lines = (p: [Vec2, Vec2][], q: [Vec2, Vec2][]) => p.length === q.length && p.every(([s, t]) => q.some(([u, v]) => (dist(s, u) < SAME && dist(t, v) < SAME) || (dist(s, v) < SAME && dist(t, u) < SAME)));
  const dots = <T extends { c: Vec2 }>(p: T[], q: T[], like: (x: T, y: T) => boolean) => p.length === q.length && p.every((x) => q.some((y) => dist(x.c, y.c) < SAME && like(x, y)));
  return a.rings.length === b.rings.length && a.rings.every((r, i) => (i ? b.rings.slice(1).some((q) => sameRing(r, q)) : sameRing(r, b.rings[0]))) && lines(a.folded, b.folded) && lines(a.slits, b.slits) && dots(a.reliefs, b.reliefs, () => true) && dots(a.holes, b.holes, (x, y) => x.fixed === y.fixed && Math.abs(x.d - y.d) < 0.3);
}

const names = (all: string[]) => { const one = [...new Set(all)]; return one.length > 15 ? `${one.slice(0, 15).join(", ")} and ${one.length - 15} more` : one.join(", "); };

export function partFiles(doc: CadDocument, d: ReturnType<typeof drawnParts>, o: PartOptions = {}): PartSet {
  const unit = o.unit ?? (isImperial(doc.units) ? "in" : "mm");
  const r = (o.hole ?? (unit === "in" ? 0.5 * MM_PER.in : 10)) / 2;
  // As for the panels of a layout: a hole of 1/4" or 6 mm where edges fold.
  const relief = (o.hole ?? (unit === "in" ? 0.25 * MM_PER.in : 6)) / 2;
  const num = (mm: number) => +(unit === "in" ? mm / MM_PER.in : mm).toFixed(unit === "in" ? 4 : 2);
  const area = (mm2: number) => +(unit === "in" ? mm2 / 92903.04 : mm2 / 1e6).toFixed(2);
  const sq = unit === "in" ? "sq ft" : "m2";
  // A panel that has a flat piece is cut by that one.
  const cutFlat = new Set(d.flats.flatMap((f) => (f.mark ? [plain(f.mark)] : [])));
  const groups = d.groups.filter((g) => !cutFlat.has(plain(g.mark)));
  const all = groups.flatMap((g) => g.parts);
  const said = new Map(all.map((p) => [p, foldsOf(doc, p.panel.e)]));
  const foldOf = (p: PanelPart) => { const f = said.get(p); return f && f !== "none" ? f : null; };
  // Grooves are cut in the back.
  const side = o.side ?? (all.some(foldOf) || d.flats.some((f) => f.folded.length) ? "back" : "face");

  const left = new Map<string, { panels: string[]; ids: Id[] }>();
  const leave = (g: PartGroup, why: string) => {
    const l = left.get(why) ?? left.set(why, { panels: [], ids: [] }).get(why)!;
    const sizes = [...new Set(g.parts.map((p) => `${sizeText(p.width, doc.units)} x ${sizeText(p.height, doc.units)}`))];
    l.panels.push(sizes.length > 1 ? `${g.mark} (${sizes.join(" and ")})` : g.mark);
    l.ids.push(...g.parts.map((p) => p.panel.e.id));
  };
  const zip: Record<string, Uint8Array> = {};
  const files: PartFile[] = [];
  const onSheets: SheetPiece[] = [];
  const rows: Cell[][] = [];
  /** The rows of the list in each folder. */
  const sorted: Record<StateName, Cell[][]> = { released: [], open: [], waiting: [] };
  const taken = new Set<string>();
  /** What the materials are called. */
  const called = new Set<string>();
  const on = new Set<string>();
  let round = false;
  let reliefs = false;
  let plainHoles = false;
  const notched: PanelPart[] = [];
  const folds = all.some(foldOf) || d.flats.some((f) => f.folded.length);
  const off: { mark: string; by: number }[] = [];
  let clipped = false;
  const unclipped: string[] = [];
  const doubtOf = (p: PanelPart) => originOf(p.panel.e)?.doubt;
  // Where other panels have their holes, one without them is most likely not finished, and its file has to say so by itself.
  const most = Math.max(0, ...all.map((p) => p.holes.length), ...d.flats.map((f) => f.holes.length));
  /** Holes are still to come: none, or a single one on a panel large enough for more. */
  const unfinished = (p: { width: number; height: number; holes: unknown[] }) => (most && !p.holes.length ? "NO HOLES" : most >= 4 && p.holes.length === 1 && Math.min(p.width, p.height) > 300 ? "ONLY 1 HOLE" : null);
  const save = (mark: string | null, part: CutPart, open: string | null, folders?: string[], color?: string): string => {
    const stem = `${materialIn(color)}${fileSafe(mark ?? "") || "panel"}_${side}${open ? `_${open}` : ""}`;
    let name = stem;
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${stem}_${i}`;
    taken.add(name.toLowerCase());
    name += ".dxf";
    const dxf = strToU8(cutDxf(part, unit, color ? [...(mark ? [mark] : []), color] : []));
    for (const where of folders ?? [""]) zip[`${where}${name}`] = dxf;
    for (const [i, x] of [part.cut, part.slits, part.grooves, part.drill, part.fixed, part.slide, part.clips ?? []].entries()) if (x.length) on.add(LAYERS[i].name);
    round ||= part.cut.some((q) => q.some((v) => v.bulge));
    return name;
  };
  for (const g of groups) {
    const kinds = kindsOf(g.parts);
    const [first] = kinds[0];
    const fold = foldOf(first);
    const flat = fold ? foldedPart(foldedPattern(first.rings, fold.fold, fold.bend), side === "back", relief) : null;
    const materials = [...new Set(g.parts.flatMap((p) => originOf(p.panel.e)?.color ?? []))].map(o.call ?? shownName);
    const colors = materials.join("; ");
    for (const c of materials) called.add(c);
    const why = materials.length > 1
      ? "One number stands on panels of different types or colors. Each needs its own number."
      : g.parts.some((p) => !sameShape(p, first))
        ? "One number stands on panels of different sizes or shapes. Each needs its own number."
        : kinds.length > 1
          ? "Panels with this number have different holes. Each kind needs its own number."
          : g.parts.some((p) => p.holes.some((h) => h.d < REAL_HOLE))
            ? "The width of their holes is not known."
            : flat?.part.clash
              ? "Their folded edges run into each other, in a notch or because the panel is too small for them. Ask how those edges are made."
              : g.parts.some((p) => JSON.stringify(foldOf(p)) !== JSON.stringify(fold))
                ? "Their edges fold back on some panels with this number and not on others."
                : null;
    const notes = [...new Set(g.parts.flatMap((p) => doubtOf(p) ?? []))];
    if (g.parts.some(unsureHoles)) notes.push("Places of holes are not certain.");
    const row = (name: string, ps: PanelPart[], more: string[]): Cell[] => {
      const p = ps[0];
      const face = Math.abs(ringArea(p.rings[0])) - p.rings.slice(1).reduce((s, q) => s + Math.abs(ringArea(q)), 0);
      const fixed = p.holes.filter((h) => h.fixed).length;
      return [name, g.mark, ps.length, sizeText(p.width, doc.units), sizeText(p.height, doc.units), num(p.width), num(p.height), ...(folds ? [flat && num(flat.part.width), flat && num(flat.part.height)] : []), area(face), area(face * ps.length), p.rings.length > 1 || p.rings[0].length !== 4 || face < 0.9999 * p.width * p.height ? "notched or slanted, see the file" : "rectangle", p.holes.length - fixed, fixed, colors || null, more.join(" ") || null];
    };
    if (why) {
      leave(g, why);
      for (const k of kinds) rows.push(row("NO FILE", k, [why, ...notes]));
      continue;
    }
    const at = flat?.at ?? ((p: Vec2): Vec2 => (side === "back" ? { x: first.width - p.x, y: p.y } : p));
    // Where nothing tells the fixed hole from the others, all are plain holes to drill.
    const known = first.holes.some((h) => h.fixed);
    const circles = (list: PartHole[]) => list.map((h) => ({ c: at(h.c), r: h.d / 2 }));
    const base: CutPart = flat?.part ?? { width: first.width, height: first.height, cut: first.rings.map((q) => rounded(side === "back" ? q.map(at).reverse() : q, r)), slits: [], grooves: [], drill: [], fixed: [], slide: [] };
    const part: CutPart = { ...base, drill: [...base.drill, ...(known ? [] : circles(first.holes))], fixed: circles(first.holes.filter((h) => h.fixed)), slide: known ? circles(first.holes.filter((h) => !h.fixed)) : [] };
    const states = o.state && STATES.flatMap(({ name: state, words }) => { const ps = g.parts.filter((p) => stateName(o.state!(p.panel)) === state); return ps.length ? [{ state, words, ps }] : []; });
    const name = save(g.mark, part, unfinished(first), states?.map((q) => `${q.words}/`), colors);
    for (const { state, ps } of states ?? []) {
      const waits = [...new Set(ps.flatMap((p) => o.state!(p.panel)?.waits ?? []))].sort((a, b) => a - b);
      sorted[state].push(row(name, ps, [...(waits.length ? [`Waits for no. ${waits.join(", ")}.`] : []), ...notes]));
    }
    const from = originOf(first.panel.e);
    const missing = g.parts.every((p) => p.panel.none) ? null : unfinished(first);
    onSheets.push({
      mark: g.mark,
      part,
      color: from?.color ?? null,
      print: from?.print ?? doc.underlay?.pdf?.print,
      lots: states?.map((q) => ({ count: q.ps.length, state: q.state, waits: [...new Set(q.ps.flatMap((p) => o.state!(p.panel)?.waits ?? []))].sort((a, b) => a - b) })) ?? [{ count: g.parts.length, state: null, waits: [] }],
      hold: [
        ...(missing ? [missing === "NO HOLES" ? "it has no holes, where others have some" : "it has only 1 hole, where others have more"] : []),
        ...(said.get(first) === null ? ["nobody has said whether its edges fold back"] : []),
        ...(fold && fold.bend === undefined ? ["nobody has said how much one fold takes off"] : []),
        ...(g.parts.some(unsureHoles) ? ["places of its holes are not certain"] : []),
        // In a job the questions hold these, until a person has looked.
        ...(o.state ? [] : new Set(g.parts.flatMap((p) => doubtOf(p) ?? [])).size ? ["it was not certain when it was counted"] : []),
      ],
    });
    reliefs ||= base.drill.length > 0;
    plainHoles ||= !known && first.holes.length > 0;
    if (flat && (first.rings.length > 1 || first.rings[0].length !== 4)) notched.push(first);
    const by = Math.max(...g.parts.map((p) => holesOff(first, p) ?? 0));
    if (by > SAME) off.push({ mark: g.mark, by });
    files.push({ name, panel: g.mark, count: g.parts.length, width: part.width, height: part.height, holes: first.holes.length, ...(flat ? { folded: true as const } : {}), ...(states ? { states: Object.fromEntries(states.map((q) => [q.state, q.ps.length])) } : {}) });
    rows.push(row(name, g.parts, notes));
  }

  // ---- Panels that are drawn as they are cut ----
  const flatKinds = new Map<string, FlatPiece[]>();
  for (const f of d.flats) { const key = f.mark ? plain(f.mark) : f.e.id; (flatKinds.get(key) ?? flatKinds.set(key, []).get(key)!).push(f); }
  const pieces = (f: FlatPiece) => f.count ?? 1;
  for (const same of flatKinds.values()) {
    const [f] = same;
    const mark = f.mark ?? "no number";
    const count = same.reduce((n, x) => n + pieces(x), 0);
    const notes = [...new Set(same.flatMap((x) => [...x.doubts.map((q) => `Not sure. ${q}`), ...(x.missing.length ? [`Not given: ${x.missing.join("; ")}.`] : [])]))];
    const why = same.some((x) => !sameFlat(f, x)) ? "The flat pieces with this number are not alike. Each needs its own number." : null;
    const mirror = (p: Vec2): Vec2 => (side === "back" ? { x: f.width - p.x, y: p.y } : p);
    const mirrored = (list: [Vec2, Vec2][]) => list.map(([a, b]): [Vec2, Vec2] => [mirror(a), mirror(b)]);
    const known = f.holes.some((h) => h.fixed);
    const dots = (fixed: boolean) => f.holes.filter((h) => h.fixed === fixed).map((h) => ({ c: mirror(h.c), r: h.d / 2 }));
    const cut = f.rings.map((q) => (side === "back" ? q.map(mirror).reverse() : q));
    const part: CutPart = { width: f.width, height: f.height, cut: f.folded.length ? cut : cut.map((q) => rounded(q, r)), slits: mirrored(f.slits), grooves: mirrored(f.folded), drill: [...f.reliefs.map((c) => ({ c: mirror(c.c), r: o.hole ? relief : c.r })), ...(known ? [] : dots(false))], fixed: dots(true), slide: known ? dots(false) : [] };
    const clips = o.clips && f.folded.length ? clipSpots(f, o.clips) : null;
    if (clips?.spots.length) part.clips = clips.spots.map((c) => ({ c: mirror(c), r: o.clips!.d / 2 }));
    clipped ||= !!clips?.spots.length;
    if (clips?.missed) unclipped.push(mark);
    const fixed = f.holes.filter((h) => h.fixed).length;
    // Nothing says what a flat piece waits for.
    const name = why ? "NO FILE" : save(f.mark, part, unfinished(f), o.state && [`${STATES[2].words}/`]);
    rows.push([name, mark, count, sizeText(f.face.width, doc.units), sizeText(f.face.height, doc.units), num(f.face.width), num(f.face.height), ...(folds ? [f.folded.length ? num(f.width) : null, f.folded.length ? num(f.height) : null] : []), area(f.face.area), area(f.face.area * count), f.face.area < 0.9999 * f.face.width * f.face.height ? "notched or slanted, see the file" : "rectangle", f.holes.length - fixed, fixed, null, [why, ...notes].filter(Boolean).join(" ") || null]);
    if (o.state && !why) sorted.waiting.push(rows.at(-1)!);
    if (why) {
      const l = left.get(why) ?? left.set(why, { panels: [], ids: [] }).get(why)!;
      l.panels.push(mark);
      l.ids.push(...same.map((x) => x.e.id));
      continue;
    }
    const missing = unfinished(f);
    onSheets.push({ mark, part, color: null, print: doc.underlay?.pdf?.print, lots: [{ count, state: o.state ? "waiting" : null, waits: [] }], hold: [...(missing ? [missing === "NO HOLES" ? "it has no holes, where others have some" : "it has only 1 hole, where others have more"] : []), ...(same.some((x) => x.missing.length) ? ["something about it was not given"] : []), ...(same.some((x) => x.doubts.length) ? ["it is not certain"] : [])] });
    reliefs ||= f.reliefs.length > 0;
    plainHoles ||= !known && f.holes.length > 0;
    files.push({ name, panel: mark, count, width: f.width, height: f.height, holes: f.holes.length, ...(f.folded.length ? { folded: true as const } : {}) });
  }

  // ---- What to look at ----
  const check: string[] = [];
  if (off.length) check.push(`The holes are drawn a little differently on panels with the same number, by up to ${sizeText(Math.max(...off.map((q) => q.by)), doc.units)}. The files have the most common or most even way: ${names(off.map((q) => q.mark))}.`);
  if (clipped) check.push(`Holes for clips are in the folded edges, ${sizeText(o.clips!.d, doc.units)} wide, at most ${sizeText(o.clips!.spacing, doc.units)} apart, the first ${sizeText(o.clips!.corner, doc.units)} from each end of an edge. That is the rule that was typed, not an engineered fastening: an engineer has to agree before anyone drills. Notches and windows get none.`);
  if (unclipped.length) check.push(`NOT ALL FOLDED EDGES HAVE CLIP HOLES: ${names(unclipped)}. An edge there is too narrow for the holes, or too short, or its fold line was not found.`);
  if (o.clips && all.length) check.push(`Clip holes go into panels that are drawn as flat pieces only, not into: ${names(all.map((p) => p.mark))}.`);
  const by = (what: string, ps: PanelPart[]) => ps.length && check.push(`${what}: ${names(ps.map((p) => p.mark))}.`);
  if (d.unnumbered.length) check.push(`${d.unnumbered.length} outline${d.unnumbered.length === 1 ? "" : "s"} read from the PDF ${d.unnumbered.length === 1 ? "has" : "have"} no number, so ${d.unnumbered.length === 1 ? "it is" : "they are"} not in the files or the list.`);
  if ([...said.values()].includes(null)) check.push("Nobody has said whether edges fold back. The files show the visible face, with nothing added for folds: ask before anyone cuts.");
  const amounts = [...new Set([...all.flatMap((p) => { const f = foldOf(p); return f ? [foldText(f.fold, unit)] : []; }), ...d.flats.flatMap((f) => (f.folded.length && f.folds ? [f.folds] : []))])];
  if (amounts.length) check.push(`Folded edges as given, ${amounts.join("; ")}: the sheet is that much larger than the face. ${amounts.some(foldsTwice) ? 'Each edge folds back by 90 degrees. Where it says "then again", it folds by 90 degrees a second time, inward, and that part lies behind the face, with its ends cut at a slant. The shop has to agree with both' : "Each edge folds back once, by 90 degrees"}. Make a test bend and compare before the rest is cut.`);
  if (all.some((p) => foldOf(p) && foldOf(p)!.bend === undefined)) check.push("Nobody has said how much one fold takes off, so the grooves lie right on the edges of the face. Ask the shop where they go.");
  const again = notched.filter((p) => foldOf(p)?.fold.second);
  by("Edges in notches and windows fold like the side they face, which nobody has said", notched.filter((p) => !again.includes(p)));
  by("Edges in notches and windows fold like the side they face, but only once and without its second fold. Nobody has said either", again);
  const lacking = new Map<string, FlatPiece[]>();
  for (const f of d.flats) for (const m of f.missing) (lacking.get(m) ?? lacking.set(m, []).get(m)!).push(f);
  const flatNames = (fs: FlatPiece[]) => names(fs.map((f) => f.mark ?? "a panel without a number"));
  for (const [what, fs] of lacking) check.push(`Nobody has said ${what}: ${flatNames(fs)}.${what === MISSING_COUNT ? " The list says 1." : ""}`);
  for (const f of d.flats) for (const q of f.doubts) check.push(`Not sure. ${q.replace(/\.$/, "")}: ${flatNames([f])}.`);
  const twice = d.groups.filter((g) => cutFlat.has(plain(g.mark)));
  for (const g of twice) {
    const count = d.flats.filter((f) => f.mark && plain(f.mark) === plain(g.mark)).reduce((n, f) => n + pieces(f), 0);
    if (count !== g.parts.length) check.push(`${g.mark}: its flat piece says ${count} to cut, and ${g.parts.length} are on the drawing.`);
  }
  const reasons = new Map<string, PanelPart[]>();
  for (const p of all) { const q = doubtOf(p); if (q) (reasons.get(q) ?? reasons.set(q, []).get(q)!).push(p); }
  const doubtful = [...reasons].sort((a, b) => b[1].length - a[1].length);
  for (const [why, ps] of doubtful.slice(0, 12)) by(`Not sure. ${why.replace(/\.$/, "")}`, ps);
  if (doubtful.length > 12) by("Not sure, for other reasons, in the last column of the list", doubtful.slice(12).flatMap(([, ps]) => ps));
  by("Holes in places that are not certain", all.filter(unsureHoles));
  by("Holes stand further from one side edge than from the other, unlike on the other panels", asideHoles(all));
  const noneNeeded = all.filter((p) => !p.holes.length && p.panel.none).map((p) => p.mark);
  const bare = [...all.filter((p) => !p.holes.length).map((p) => p.mark), ...d.flats.filter((f) => !f.holes.length).map((f) => f.mark ?? "a panel without a number")];
  if (bare.length < all.length + d.flats.length) { if (bare.length) check.push(`WITHOUT HOLES: ${names(bare)}. Their files hold only the outline and have NO HOLES in the name. Don't cut them before somebody has said that they need none${noneNeeded.length ? ` (the drawing says so for ${names(noneNeeded)})` : ""}.`); }
  else check.push("NO PANEL HAS HOLES. If they are fastened through the face, add the holes first.");
  const single = [...all.filter((p) => unfinished(p) === "ONLY 1 HOLE").map((p) => p.mark), ...d.flats.filter((f) => unfinished(f) === "ONLY 1 HOLE").map((f) => f.mark ?? "a panel without a number")];
  if (single.length) check.push(`ONLY 1 HOLE, where others have up to ${most}: ${names(single)}. The rest is probably still missing; the files say so in their name.`);
  const only = new Set(all.map((p) => p.panel));
  // What the check says about one number twice stands in `left` already.
  const problems = checkHoles(doc, d.found, {}, d.found.panels.filter((p) => only.has(p))).problems.filter((p) => p.type !== "double-number");
  const kinds = new Map<string, string[]>();
  for (const p of problems) (kinds.get(p.type) ?? kinds.set(p.type, []).get(p.type)!).push(p.panel);
  const WORDS: Record<string, string> = { "no-fixed-hole": "No fixed hole on", "more-fixed-holes": "More than one fixed hole on", "near-edge": "Holes very near an edge on", "over-edge": "Holes over an edge on", "close-together": "Holes very close together on", "far-from-edge": "Holes far from an edge on", "far-apart": "Holes far apart on" };
  for (const [type, ps] of kinds) check.push(`${WORDS[type] ?? type}: ${names(ps)}.`);

  if (files.length) {
    const heads = ["File", "Panel", "Quantity", "Width", "Height", `Width (${unit})`, `Height (${unit})`, ...(folds ? [`Cut width with folds (${unit})`, `Cut height with folds (${unit})`] : []), `Face, ${sq} each`, `Face, ${sq} total`, "Shape", "Holes, sliding or plain", "Holes, fixed", "Type and color", "Check first"];
    const total = (i: number, rows: Cell[][]): Cell => ({ sum: [2, rows.length + 1], value: +rows.reduce((s, q) => s + (q[i] as number), 0).toFixed(2) });
    const cuttingList = (rows: Cell[][], files: number): Sheet => ({ name: "Cutting list", rows: [heads, ...rows, heads.map((_, i) => (i === 0 ? `Total: ${files} files` : i === 2 || heads[i] === `Face, ${sq} total` ? total(i, rows) : null))], widths: [called.size ? 40 : 18, 10, 10, 13, 13, 12, 12, ...(folds ? [14, 14] : []), 12, 12, 30, 14, 12, 30, 90], total: 1 });
    const used = STATES.filter((s) => sorted[s.name].length);
    // One number can be in two folders, so each says how many of it are to be cut from there.
    for (const s of used) zip[`${s.words}/Cutting list of this folder.xlsx`] = writeXlsx([cuttingList(sorted[s.name], sorted[s.name].length)]);
    zip["Cutting list.xlsx"] = writeXlsx([
      cuttingList(rows, files.length),
      { name: "Check first", rows: [["What to look at before anything is cut"], ...check.map((c): Cell[] => [c]), ...[...left].map(([why, l]): Cell[] => [`No file for ${l.panels.join(", ")}. ${why}`])], widths: [140] },
    ]);
    const text = [
      `CUTTING FILES${called.size ? `: ${[...called].join("; ")}` : ""}`,
      ...(o.state
        ? [
            ...(sorted.waiting.length ? [`DO NOT CUT what is in the folder "${STATES[2].words}". An answer can still change it. The numbers behind "Waits for no." are those of the questions of this job.`] : []),
            ...(sorted.open.length ? [`"${STATES[1].words}" does not mean ready: nobody has released these panels yet. Compare their sizes and holes with the sheets first.`] : []),
            ...(sorted.released.length ? [`"${STATES[0].words}" has what the person who runs this job released for cutting.`] : []),
            "The same file can be in two folders. The cutting list in each folder says how many to cut from there; the one beside this page has all of them together.",
            "No professional has checked these files. Look at the points below.",
          ]
        : ["DO NOT CUT YET: no professional has checked these files. Compare sizes and holes with the sheets, and look at the points below."]),
      ...[...left].map(([why, l]) => `NO FILE FOR: ${l.panels.join(", ")}. ${why}`),
      ...(check.length ? [`LOOK AT:\r\n${check.map((c) => `  - ${c}`).join("\r\n")}`] : []),
      `Every DXF is one panel${folds ? ", unfolded," : ""} at full size (1:1). The cutting list says how many of each. One drawing unit is one ${unit === "in" ? "inch" : "millimeter"}. The lower left corner is at 0,0.`,
      side === "back" ? "The files show the BACK of the panel, as it lies with its finished face down. They are already mirrored: do not mirror them again." : "The files show the FINISHED FACE of the panel. Mirror them if you cut with the finished face down.",
      `Layers:\r\n${[...LAYERS.filter((l) => on.has(l.name)), ...(called.size ? [NOTE_LAYER] : [])].map((l) => `  ${l.name.padEnd(called.size ? 16 : 11)} ${l.name === "DRILL" ? [...(reliefs ? [l.what] : []), ...(plainHoles ? ["Holes, at the size drawn. Nothing on the drawing says which one is the fixed one."] : [])].join(" ") : l.what}`).join("\r\n")}`,
      ...(folds ? ["Shape and depth of the grooves: as the maker of the sheet asks. Holes for clips and corner angles are not in the files, unless they are on the drawing."] : []),
      ...(round ? [`Inside corners have a radius of ${num(r)} ${unit}, or less where an edge is too short for it.`] : []),
    ];
    zip["READ ME FIRST.txt"] = strToU8(`${text.join("\r\n\r\n")}\r\n`);
  }
  return { zip: zipSync(zip), entries: zip, pieces: onSheets, unit, files, layers: LAYERS.map((l) => l.name).filter((l) => on.has(l)), side, panels: all.length + d.flats.reduce((n, f) => n + pieces(f), 0), left: [...left].map(([why, l]) => ({ why, ...l })), check, holes: files.reduce((s, f) => s + f.holes * f.count, 0) };
}
