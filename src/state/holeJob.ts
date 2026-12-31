// `tcad job sheet.pdf --holes "M-12 to M-20"`: panels that a sheet shows without holes get them, by the pattern of the panels
// that have theirs. One run gives the sheet with the new holes and their dimensions, a hole list, the cutting files and the
// questions to send back.
//
// How far holes stand from an edge depends on what is there: another panel, a window, or the end of the wall. So each kind
// of edge takes the distance that most drilled panels have at that kind of edge, and where they don't agree it is asked.
import { detailCopies } from "../kernel/detailCopies";
import { EDGES, type Edge, rowText } from "../kernel/holePattern";
import { isImperial, sizeText } from "../kernel/panels";
import type { PrimContext } from "../kernel/prims";
import { ringArea } from "../kernel/regionOps";
import { joinTexts } from "../kernel/sheetDims";
import { textBox } from "../kernel/colorFaces";
import { POINT_MM } from "../kernel/sheetPage";
import type { BBox, CadDocument, Id } from "../kernel/types";
import { underlayBox } from "../kernel/underlay";
import { MM_PER } from "../kernel/units";
import { type Cell, type Sheet, writeXlsx } from "../io/xlsx";
import { type Approval, type ApprovalState, approvalLines, judge } from "./approval";
import { type DrawnPanel, type HoleSheet, holeRows, holeWalls } from "./approvalHoles";
import type { CutPage } from "./cutList";
import { CHECK_WARNING, type Place, firstCheck } from "./firstCheck";
import { firstCheckPdf } from "./firstCheckFiles";
import { holeDims } from "./holeDims";
import { type JobItem, MARKED_FILE, QUESTIONS_FILE, SUMMARY_FILE, THICK_ASK, questionsOf, stillOpen } from "./panelJob";
import { type EdgeKind, type HolePanel, checkHoles, copyHoles, edgeKinds, edgeOf, findHoles, frameOf, holeCircles, panelSize, panelsWithNumbers, straightened } from "./panelHoles";
import { drawnParts, partFiles } from "./panelParts";
import { drawingOntoPdf } from "./ontoPdf";
import { type ColorState, NOT_RIGHT, type PanelState, countText, holdLines, reachOf, statesOf, totalOf } from "./openQuestions";
import { edgeCount, edgeLines } from "./edgeParts";
import type { CutHardware } from "../kernel/cutFixes";
import type { Patch } from "./ops";

/** Distances from the holes to the edges that somebody gave, for all panels or only for some, mm. */
export interface EdgeRule {
  /** Panel numbers. Missing: all of them. */
  for?: string[];
  edges: Partial<Record<Edge, number>>;
}
export interface HoleJob {
  pdf: string;
  asked?: string;
  /** Panel numbers and ranges such as "M-12 to M-20A". Empty: every panel without holes. */
  panels: string[];
  /** The panels to take the pattern from. Missing: those that are most alike. */
  from?: string[];
  /** Panels that get no holes. */
  leave?: string[];
  /** Numbers whose second drawing, apart from the wall, is known to be the same panel: it gets no holes of its own. */
  once?: string[];
  rules?: EdgeRule[];
  /** Most from one hole to the next, mm. */
  spacing?: number;
  /** Of the panels, mm. */
  thickness?: number;
  answered?: string[];
  reopen?: Place[];
  /** Panels that keep the holes they had with an older version of the PDF, where the pattern would give them others now. */
  kept?: HoleJobResult["panels"];
  before?: HoleJobResult;
  /** Optional profile/fastener/notch rules so hole jobs report edge hardware like cut lists. */
  hardware?: CutHardware;
  /** What was sent for approval and what came back (state/approval). */
  approval?: Approval;
}
export interface HoleJobResult {
  panels: { mark: string; size: string; holes: [number, number, 0 | 1][] }[];
  bare: string[];
}
export interface HoleJobDone {
  files: { name: string; data: Uint8Array | string }[];
  doc: CadDocument;
  items: JobItem[];
  /** Answered questions that would have come again. */
  settled: string[];
  /** By the ids of the outlines on the drawing: what the panels with new holes wait for. */
  states: Map<Id, PanelState>;
  open: ColorState["sizes"];
  message: string;
  summary: string;
  result: HoleJobResult;
  /** What the set to approve is drawn from. */
  sheet: HoleSheet;
  /** Of a job with something about approval. */
  approval?: ApprovalState;
  changes: string[] | null;
  panels: { panel: string; size: string; holes: number; columns: number; rows: number; across: string; down: string }[];
  edges?: ReturnType<typeof edgeCount>;
}
export class HoleJobProblem extends Error {}

/** Narrower than this are often held without holes of their own, mm, as in kernel/holePattern. */
const NARROW = 300;
/** Two columns or rows nearer to each other than this are none. */
const APART = 100;
/** Holes this near to a new one stand for it. */
const SAME_HOLE = 60;
/** Distances that differ by less are the same: 1/16". */
const SAME = 1.6;
/** When fewer than this share of the panels have the distance that was used, it is asked. */
const CLEAR = 0.75;

const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
const uniq = <T,>(all: T[]) => [...new Set(all)];
const listed = (all: string[], most = 16) => (all.length > most ? `${all.slice(0, most).join(", ")} and ${all.length - most} more` : all.length < 2 ? (all[0] ?? "") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`);
const plain = (s: string) => s.toUpperCase().replace(/[\s.-]/g, "");
const wide = (b: BBox) => b.maxX - b.minX;
const high = (b: BBox) => b.maxY - b.minY;
const byMark = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

/** K-20A as "K", 20 and "A". */
function split(mark: string): { kind: string; no: number; tail: string } | null {
  const m = /^(.*?)(\d+)([A-Z]?)$/.exec(plain(mark));
  return m && { kind: m[1], no: Number(m[2]), tail: m[3] };
}
/** The numbers that words such as "M-12 to M-20A, M-31" mean, of those on the sheet. Throws for one that isn't there: the wrong end of a range would drill the wrong panels. */
export function marksIn(words: string[], on: string[], hint = ""): string[] {
  const out: string[] = [];
  const known = (w: string) => {
    const hit = on.find((m) => plain(m) === plain(w));
    if (!hit) throw new HoleJobProblem(`There is no panel ${w.trim()} on this page.${hint}`);
    return hit;
  };
  for (const w of words.flatMap((q) => q.split(/[,;\n]|\band\b/i)).map((q) => q.trim()).filter(Boolean)) {
    const ends = w.split(/\s+(?:to|through|thru|bis)\s+|\s*(?:\.\.+|–|—)\s*|\s+-\s+/i);
    if (ends.length > 2) throw new HoleJobProblem(`"${w}" is not a panel number or a range like M-12 to M-20.`);
    const [a, b] = ends.map(known);
    if (b === undefined) {
      out.push(a);
      continue;
    }
    const [p, q] = [split(a), split(b)];
    if (!p || !q || p.kind !== q.kind) throw new HoleJobProblem(`${a} and ${b} are not numbers of one row, so it isn't clear what lies between them. Name the panels one by one.`);
    const place = (q: { no: number; tail: string }) => q.no * 100 + (q.tail ? q.tail.charCodeAt(0) - 64 : 0);
    const [lo, hi] = [place(p), place(q)].sort((x, y) => x - y);
    out.push(...on.filter((m) => { const s = split(m); return !!s && s.kind === p.kind && place(s) >= lo && place(s) <= hi; }));
  }
  return uniq(out).sort(byMark);
}

/** Rows and columns with a hole at every crossing, and one fixed hole at most: a panel to learn from. */
function regular(p: HolePanel): boolean {
  const area = wide(p.box) * high(p.box);
  if (p.holes.length < 4 || area <= 0 || Math.abs(Math.abs(ringArea(p.rings[0])) / area - 1) > 0.01) return false;
  const lines = (v: number[]) => v.sort((a, b) => a - b).filter((x, i) => !i || x - v[i - 1] > 3).length;
  return lines(p.holes.map((h) => h.c.x)) * lines(p.holes.map((h) => h.c.y)) === p.holes.length && p.holes.filter((h) => h.fixed).length < 2;
}

/** The widest step between its columns or its rows. */
function widest(p: HolePanel, way: "x" | "y"): number {
  const v = p.holes.map((h) => h.c[way]).sort((a, b) => a - b);
  return Math.max(...v.slice(1).map((x, i) => x - v[i]));
}

interface Usual {
  /** The distance that most have, mm, with how many, and the next one. */
  value: number;
  count: number;
  of: number;
  other?: { value: number; panels: string[] };
}
/** How far holes stand from each kind of edge on the panels that have theirs. */
function usualEdges(from: HolePanel[], wall: HolePanel[], step: number): Map<string, Usual> {
  const seen = new Map<string, { v: number; p: HolePanel }[]>();
  for (const p of from) {
    const s = straightened(p, wall);
    const kinds = edgeKinds(s.panel, s.wall);
    for (const e of EDGES) (seen.get(`${e} ${kinds[e]}`) ?? seen.set(`${e} ${kinds[e]}`, []).get(`${e} ${kinds[e]}`)!).push({ v: edgeOf(s.panel, e), p });
  }
  return new Map([...seen].map(([k, all]) => {
    const groups: (typeof all)[] = [];
    for (const x of all) {
      const g = groups.find(([q]) => Math.abs(q.v - x.v) < SAME);
      if (g) g.push(x);
      else groups.push([x]);
    }
    groups.sort((a, b) => b.length - a.length);
    const of = (g: typeof all) => Math.round(g.map((q) => q.v).sort((a, b) => a - b)[g.length >> 1] / step) * step;
    return [k, { value: of(groups[0]), count: groups[0].length, of: all.length, ...(groups[1] ? { other: { value: of(groups[1]), panels: uniq(groups[1].map((q) => q.p.name)) } } : {}) }];
  }));
}
const EDGE_WORDS: Record<Edge, Record<EdgeKind, string>> = {
  left: { joint: "a joint on the left", gap: "an opening on the left", end: "the left end of a wall" },
  right: { joint: "a joint on the right", gap: "an opening on the right", end: "the right end of a wall" },
  top: { joint: "a joint above", gap: "an opening above, such as a window", end: "the top of a wall" },
  bottom: { joint: "a joint below", gap: "an opening below, such as a window", end: "the foot of a wall" },
};

/** What panels.read says about the holes of the page. */
export interface HolesRead {
  kinds: { words?: string; fixed?: boolean; /** The color of the dots. */ dots?: string; size?: string | null }[];
  /** Ids of the panels whose texts say that they get none, with those words. */
  none?: Record<Id, string>;
  doubts: { type: string; text: string }[];
}
/** A drawing with what panels.read made of the page, and nothing else yet. */
export interface HoleDrawing {
  readonly doc: CadDocument;
  readonly index: { ctx?: PrimContext };
  commit(p: Patch): void;
}
export function holeJob(s: HoleDrawing, page: CutPage, bytes: Uint8Array, read: HolesRead, job: HoleJob, newId: (kind?: string) => Id): HoleJobDone {
  const { units } = s.doc;
  const find = () => findHoles(s.doc, s.index.ctx);
  const sizeOf = (p: HolePanel) => panelSize(p, s.doc);
  const none = (p: HolePanel) => p.none ?? read.none?.[p.e.id] ?? null;
  let f = find();
  const imperial = isImperial(units);
  const say = (mm: number) => sizeText(mm, units) + (imperial ? "" : " mm");
  const step = imperial ? MM_PER.in / 16 : 1;
  const wall = panelsWithNumbers(f);
  const marked = wall.filter((p) => p.mark);
  const marks = uniq(marked.map((p) => p.mark!)).sort(byMark);
  const few = (p: HolePanel) => p.holes.length < 2;
  const open = uniq(marked.filter((p) => !p.holes.length && !none(p)).map((p) => p.mark!)).sort(byMark);
  const hint = ` Without holes are: ${listed(open, 40) || "none"}.`;

  // ---- Which panels ----
  const wanted = job.panels.length ? marksIn(job.panels, marks, hint) : open;
  const leave = new Set(job.leave?.length ? marksIn(job.leave, marks, hint) : []);
  // Every panel as seen along its own edges: one on a slope is as wide as its sloped side.
  const flat = (p: HolePanel) => straightened(p, wall).panel;
  const size = (p: HolePanel) => flat(p).box;
  const kindsOf = (p: HolePanel) => { const s = straightened(p, wall); return edgeKinds(s.panel, s.wall); };
  const drilled = wall.filter((p) => regular(flat(p)));
  if (!drilled.length) throw new HoleJobProblem("No panel on this page has a pattern of holes to go by. Holes are dots inside the outline of a panel.");
  const given = job.from?.length ? marksIn(job.from, marks) : null;
  const from = given ? marked.filter((p) => given.includes(p.mark!) && p.holes.length > 1) : drilled;
  if (!from.length) throw new HoleJobProblem(`${listed(given!)} ${given!.length === 1 ? "has" : "have"} no holes to go by.`);
  const usual = usualEdges(from, wall, step);
  // The left and the right end of a wall are the same thing.
  for (const kind of ["joint", "gap", "end"]) for (const [a, b] of [["left", "right"], ["right", "left"]]) if (!usual.has(`${a} ${kind}`) && usual.has(`${b} ${kind}`)) usual.set(`${a} ${kind}`, usual.get(`${b} ${kind}`)!);
  // A panel with other distances was drilled for a reason that the sheet may not tell.
  const plainOnes = from.filter((p) => { const kinds = kindsOf(p); return EDGES.every((e) => { const u = usual.get(`${e} ${kinds[e]}`)!; return [u.value, u.other?.value ?? u.value].some((v) => Math.abs(edgeOf(flat(p), e) - v) < SAME + step / 2); }); });
  const typical = plainOnes.length ? plainOnes : from;

  const done: { panel: HolePanel; columns: number; rows: number; across: string; down: string; kinds: Record<Edge, EdgeKind>; edges: Partial<Record<Edge, number>>; kept: number; before?: true }[] = [];
  const bare: { panel: HolePanel; why: "strip" | "none" | "left" | "has" | "other"; text?: string }[] = [];
  const doubts = new Map<string, HolePanel[]>();
  const wantedPanels = marked.filter((p) => wanted.includes(p.mark!));
  const rulesFor = (p: HolePanel) => Object.assign({}, ...(job.rules ?? []).filter((r) => !r.for || marksIn(r.for, marks, hint).includes(p.mark!)).map((r) => r.edges)) as Partial<Record<Edge, number>>;
  const targets: HolePanel[] = [];
  const once = new Set(job.once?.length ? job.once : []);
  const second = new Set([...detailCopies(wall.map((p) => ({ mark: p.mark ?? "", page: page.page, box: p.box }))).keys()].map((i) => wall[i]).filter((p) => once.has(p.mark!)));
  for (const p of wantedPanels) {
    if (second.has(p)) continue;
    if (leave.has(p.mark!)) bare.push({ panel: p, why: "left" });
    else if (none(p)) bare.push({ panel: p, why: "none" });
    // One hole that stands there already is no pattern: a drafter began there.
    else if (!few(p)) bare.push({ panel: p, why: "has" });
    else targets.push(p);
  }
  for (const panel of targets) {
    const kinds = kindsOf(panel);
    const edges: Partial<Record<Edge, number>> = { ...Object.fromEntries(EDGES.flatMap((e) => { const u = usual.get(`${e} ${kinds[e]}`); return u ? [[e, u.value]] : []; })), ...rulesFor(panel) };
    const [across, up] = [wide(size(panel)) - (edges.left ?? 0) - (edges.right ?? 0), high(size(panel)) - (edges.top ?? 0) - (edges.bottom ?? 0)];
    if (Math.min(across, up) < APART) {
      // Two rows of holes have no room. Where the sheet drills such strips it shows how, else they are asked about.
      bare.push({ panel, why: "strip" });
      continue;
    }
    // The nearest in size show the rows, the columns and the place of the fixed hole.
    const unlike = (p: HolePanel) => Math.abs(wide(size(p)) - wide(size(panel))) + Math.abs(high(size(p)) - high(size(panel)));
    const by = (off: (p: HolePanel) => number, k = 1) => [...typical].sort((a, b) => off(a) - off(b)).slice(0, k);
    // Those that show the widest steps say how far apart rows and columns may stand here.
    const like = given ? from : uniq([...by(unlike, 2), ...by((p) => Math.abs(wide(size(p)) - wide(size(panel)))), ...by((p) => Math.abs(high(size(p)) - high(size(panel)))), ...by((p) => -widest(flat(p), "x")), ...by((p) => -widest(flat(p), "y"))]);
    // Its own hole, if there is one, stays: the sheet shows it. The new ones go around it.
    const own = panel.holes;
    const plan = copyHoles(s.doc, f, like, [{ ...panel, holes: [] }], { edges, ...(job.spacing ? { spacing: job.spacing } : {}) }, () => newId("hole"));
    const [d] = plan.done;
    if (!d) {
      bare.push({ panel, why: "other", text: plan.skipped[0]?.why });
      continue;
    }
    const taken = new Set(d.holes.filter((h) => own.some((o) => Math.hypot(o.c.x - h.at.x, o.c.y - h.at.y) < SAME_HOLE)).map((h) => h.id));
    const ops = plan.ops.filter((o) => !(o.op === "add" && "entity" in o && d.holes.some((h) => taken.has(h.id) && o.entity.kind === "circle" && Math.hypot(o.entity.center.x - h.at.x, o.entity.center.y - h.at.y) < 0.5)));
    // Places in the drawing move up by what was left out.
    s.commit({ label: "Holes", ops: ops.map((o, i) => (o.op === "add" && "entity" in o ? { ...o, index: s.doc.entities.length + i } : o)) });
    done.push({ panel, columns: d.columns, rows: d.rows, across: d.across, down: d.down, kinds, edges, kept: own.length });
    const before = job.kept?.find((q) => plain(q.mark) === plain(panel.mark!) && q.size === sizeOf(panel));
    if (before) keepHoles(panel, before.holes);
    for (const q of plan.doubts) {
      // Said once for all below, or settled by the distances of each kind of edge.
      if (/^(?:These edges have|The sources don't agree|It is only)/.test(q.text)) continue;
      doubts.set(q.text, [...(doubts.get(q.text) ?? []), panel]);
    }
  }
  /** Moves the new holes of a panel to where they were before. Its number of holes can be another one. */
  function keepHoles(panel: HolePanel, was: [number, number, 0 | 1][]) {
    const at = findHoles(s.doc, s.index.ctx).panels.find((q) => q.e.id === panel.e.id)!;
    const fresh = at.holes.filter((h) => !panel.holes.some((o) => Math.hypot(o.c.x - h.c.x, o.c.y - h.c.y) < 1));
    const frame = frameOf(panel)!;
    const like = (h: { c: { x: number; y: number }; fixed: boolean }, [x, y, fixed]: [number, number, 0 | 1]) => { const c = frame.to(h.c); return Math.hypot(c.x - x, c.y - y) < SAME && h.fixed === !!fixed; };
    if (was.length === at.holes.length && at.holes.every((h) => was.some((w) => like(h, w)))) return;
    // What a hole of each kind looks like: from this panel, or else from one that has such a hole.
    const look = (fixed: boolean) => (at.holes.find((h) => h.fixed === fixed) ?? typical.flatMap((p) => p.holes).find((h) => h.fixed === fixed) ?? at.holes[0]).circles;
    const added = was.filter((w) => !panel.holes.some((h) => like(h, w))).flatMap(([x, y, fixed]) => { const c = look(!!fixed); return holeCircles(c, panel, frame.at({ x, y }), !!fixed, () => newId("hole")); });
    const gone = new Set(fresh.flatMap((h) => h.circles.map((c) => c.id)));
    const removed = s.doc.entities.map((entity, index) => ({ op: "remove" as const, entity, index })).filter((o) => gone.has(o.entity.id)).reverse();
    s.commit({ label: "Holes", ops: [...removed, ...added.map((entity, i) => ({ op: "add" as const, entity, index: s.doc.entities.length - removed.length + i }))] });
    const lines = (v: number[]) => v.sort((a, b) => a - b).filter((x, i) => !i || x - v[i - 1] > 3);
    const [xs, ys] = [lines(was.map((w) => w[0])), lines(was.map((w) => w[1]))];
    Object.assign(done.at(-1)!, { columns: xs.length, rows: ys.length, across: rowText(xs, frame.width, units), down: rowText(ys.map((y) => frame.height - y).reverse(), frame.height, units), before: true });
  }
  if (!done.length) throw new HoleJobProblem(`No panel got holes. ${bare.length ? bare.slice(0, 12).map(({ panel, why, text }) => `${panel.name}: ${text ?? WHY[why]}`).join(". ") : "Every panel has its holes already"}.`);

  // ---- Dimensions, then everything read back from the drawing ----
  f = find();
  const ids = new Map(done.map((d) => [d.panel.e.id, d]));
  const now = f.panels.filter((p) => ids.has(p.e.id));
  const dims = holeDims(s.doc, s.index.ctx ?? {}, f, now, {}, newId);
  if (dims.ops.length) s.commit({ label: "Dimension Holes", ops: dims.ops });
  f = find();
  const made = f.panels.filter((p) => ids.has(p.e.id)).sort((a, b) => byMark(a.name, b.name)).map((p) => ({ p, d: ids.get(p.e.id)! }));
  const checked = checkHoles(s.doc, f, { ...(job.thickness ? { thickness: job.thickness } : {}) }, made.map((m) => m.p));

  // ---- Places on the page ----
  const under = underlayBox(s.doc.underlay!);
  const k = wide(under) / (page.sheet.width * POINT_MM) || 1;
  const spot = (p: HolePanel): Place => ({ page: page.page, box: { minX: (p.box.minX - under.minX) / k / POINT_MM, maxX: (p.box.maxX - under.minX) / k / POINT_MM, minY: page.sheet.height - (under.maxY - p.box.minY) / k / POINT_MM, maxY: page.sheet.height - (under.maxY - p.box.maxY) / k / POINT_MM } });

  // ---- Questions ----
  const first = firstCheck([page], job.asked, 1, { once: job.once });
  const asks: Omit<JobItem, "no">[] = [];
  const know: Omit<JobItem, "no">[] = [];
  const idsOf = (ps: HolePanel[]) => ps.flatMap((p) => (ids.has(p.e.id) ? [p.e.id] : []));
  /** What isn't about certain panels holds them all: see openQuestions. */
  const everyOne = made.map(({ p }) => p.e.id);
  const ask = (text: string, ps: HolePanel[]) => void asks.push({ ask: true, text, places: ps.map(spot), holds: idsOf(ps) });
  const names = (ps: HolePanel[]) => listed(uniq(ps.map((p) => p.name)).sort(byMark));
  const strips = bare.filter((b) => b.why === "strip").map((b) => b.panel);
  if (strips.length) {
    const like = wall.filter((p) => !strips.includes(p) && Math.min(wide(size(p)), high(size(p))) < Math.max(...strips.map((q) => Math.min(wide(size(q)), high(size(q))))) + 1);
    const empty = like.filter((p) => !p.holes.length);
    ask(`${names(strips)} ${strips.length === 1 ? "is a strip" : "are strips"} with no room for two lines of holes. ${empty.length && empty.length >= 0.5 * like.length ? `Others that narrow (${names(empty)}) have none on the sheet either. ` : ""}${strips.length === 1 ? "Does it get holes, and where? I left it" : "Do they get holes, and where? I left them"} without.`, strips);
  }
  const narrow = made.filter(({ p }) => Math.min(wide(size(p)), high(size(p))) < NARROW);
  if (narrow.length && !from.some((p) => Math.min(wide(size(p)), high(size(p))) < NARROW)) ask(`${names(narrow.map((m) => m.p))} ${narrow.length === 1 ? "is" : "are"} narrower than any panel that has its holes on the sheet. I gave ${narrow.length === 1 ? "it" : "them"} holes at the usual distances. Is that right, or ${narrow.length === 1 ? "is it" : "are they"} held in another way?`, narrow.map((m) => m.p));
  const used = new Map<string, HolePanel[]>();
  for (const { p, d } of made) for (const e of EDGES) if (rulesFor(p)[e] === undefined) (used.get(`${e} ${d.kinds[e]}`) ?? used.set(`${e} ${d.kinds[e]}`, []).get(`${e} ${d.kinds[e]}`)!).push(p);
  const wordsOf = (key: string) => { const [e, kind] = key.split(" ") as [Edge, EdgeKind]; return EDGE_WORDS[e][kind]; };
  for (const [key, ps] of used) {
    const u = usual.get(key);
    if (!u) ask(`${names(ps)}: no panel with holes stands at ${wordsOf(key)}, so the sheet doesn't show how far holes stand from that edge. I used ${say(edgeOf(flat(ps[0]), key.split(" ")[0] as Edge))}. Is that right?`, ps);
    else if (u.other && u.count < CLEAR * u.of) ask(`At ${wordsOf(key)}, ${n(u.count, "panel")} on the sheet ${u.count === 1 ? "has" : "have"} the holes ${say(u.value)} from the edge, and others, such as ${listed(u.other.panels.slice(0, 3))}, ${say(u.other.value)}. I used ${say(u.value)} on ${names(ps)}. Is that right?`, ps);
  }
  // What the sheet says about the fixed hole, against where it is.
  const said = read.kinds.filter((q) => q.fixed && q.words).map((q) => q.words!);
  const topWords = said.find((w) => /\btop\b/i.test(w));
  const middleWords = said.find((w) => !/\btop\b/i.test(w) && /\b(?:cent(?:er|re)|middle)\b/i.test(w));
  const rowOf = (q: HolePanel) => { const p = flat(q); const h = p.holes.find((q) => q.fixed); return h ? { top: Math.max(...p.holes.map((q) => q.c.y)) - h.c.y < 5, bottom: h.c.y - Math.min(...p.holes.map((q) => q.c.y)) < 5 } : null; };
  const against = made.map((m) => m.p).filter((p) => { const r = rowOf(p); return r && ((topWords && !r.top) || (middleWords && ids.get(p.e.id)!.rows > 2 && (r.top || r.bottom))); });
  if (against.length) {
    const alike = from.filter((p) => { const r = rowOf(p); return r && (topWords ? !r.top : r.top || r.bottom); });
    ask(`The sheet says about the fixed hole: "${topWords ?? middleWords}". But on ${names(alike.slice(0, 4))}, which ${alike.length === 1 ? "has its" : "have their"} holes, it is in ${topWords ? "a lower row" : "an outer row"}. I followed the drilled panels on ${names(against)}. Which one is right?`, against);
  }
  const begun = made.filter(({ d }) => d.kept).map((m) => m.p);
  if (begun.length) ask(`${names(begun)} ${begun.length === 1 ? "has" : "have"} only one hole on the sheet. I kept it and added the rest. Is that right?`, begun);
  const older = made.filter(({ d }) => d.before).map((m) => m.p);
  if (older.length) know.push({ ask: false, text: `${names(older)}: ${older.length === 1 ? "this panel is" : "these panels are"} as before, so ${older.length === 1 ? "it keeps its" : "they keep their"} holes from the older version of the PDF. The other panels of the new one would give ${older.length === 1 ? "it" : "them"} holes at other places. Look whether the old ones still fit.`, places: older.map(spot), holds: idsOf(older) });
  const shared = made.some(({ p }) => marked.some((q) => q.e.id !== p.e.id && plain(q.mark!) === plain(p.mark!) && sizeOf(q) !== sizeOf(p)));
  // Words such as "NO TOP HOLES" that stand beside the panels.
  const notes = joinTexts(page.sheet.texts).filter((t) => /\bno\s+(?:\w+\s+){0,2}holes?\b/i.test(t.text));
  const loose = notes.filter((t) => !marked.some((p) => { const { box: b } = spot(p); return t.c.x > b.minX && t.c.x < b.maxX && t.c.y > b.minY && t.c.y < b.maxY; }));
  if (loose.length) asks.push({ ask: true, text: `The sheet says ${uniq(loose.map((t) => `"${t.text.trim()}"`)).join(" and ")} beside the panels. Which ones does that mean?`, holds: everyOne, places: loose.map((t) => ({ page: page.page, box: textBox(t) })) });
  for (const [text, ps] of doubts) {
    if (/ask /i.test(text)) ask(`${names(ps)}: ${text}`, ps);
    else know.push({ ask: false, text: `${names(ps)}: ${text}`, places: ps.map(spot), holds: idsOf(ps) });
  }
  for (const { panel, why, text } of bare) if (why === "other") know.push({ ask: false, text: `${panel.name} got no holes: ${text}.`, places: [spot(panel)], holds: [] });
  for (const p of checked.problems) {
    // The first check asks about numbers that two panels share.
    if (p.type === "double-number" && shared) continue;
    const those = made.flatMap((m) => (m.p.name === p.panel ? [m.p] : []));
    know.push({ ask: false, text: p.message, places: those.map(spot), holds: idsOf(those) });
  }
  const sizeless = read.kinds.filter((q) => q.size === null && q.dots);
  if (sizeless.length) asks.push({ ask: true, text: `The sheet doesn't say how wide the holes are that its ${sizeless.map((q) => q.dots).join(" and ")} dots stand for. How wide are they? Until then there are no cutting files.`, places: [], holds: everyOne });
  if (!job.thickness) asks.push({ ask: true, text: `${THICK_ASK} With that I can check that holes don't stand too far apart or too far from the edges.`, places: [], holds: everyOne });
  const placed = made.map(({ p }) => ({ key: p.e.id, ...spot(p) }));
  for (const q of first.findings) (q.ask ? asks : know).push({ ask: !!q.ask, text: q.ask ?? q.text, places: q.places, holds: reachOf(q, placed).map((p) => p.key), ...(q.once ? { same: { once: q.once } } : {}) });
  for (const q of read.doubts) if ((q.type === "scale" || (q.type === "hole-size" && !/Give the size/.test(q.text)))) know.push({ ask: false, text: q.text, places: [], holds: everyOne });
  const { open: still, settled } = stillOpen([...asks, ...know], job);
  const items: JobItem[] = still.map((q, i) => ({ no: i + 1, ...q }));

  // ---- Approval ----
  const toPage = (v: { x: number; y: number }) => ({ x: (v.x - under.minX) / k / POINT_MM, y: page.sheet.height - (under.maxY - v.y) / k / POINT_MM });
  const drawn = panelsWithNumbers(f).map((p): DrawnPanel => {
    const d = ids.get(p.e.id);
    const frame = frameOf(p);
    const local = frame ? frame.to : (v: { x: number; y: number }) => ({ x: v.x - p.box.minX, y: v.y - p.box.minY });
    return {
      id: p.e.id, mark: p.mark ?? "", isNew: !!d, ring: p.rings[0].map(toPage), box: spot(p).box,
      holes: p.holes.map((h) => ({ at: toPage(h.c), d: h.d, fixed: h.fixed })),
      width: frame?.width ?? wide(p.box), height: frame?.height ?? high(p.box), outline: p.rings[0].map(local),
      spots: p.holes.map((h) => ({ ...local(h.c), d: h.d, fixed: h.fixed })), across: d?.across ?? "", down: d?.down ?? "", grid: d ? `${d.columns} x ${d.rows}` : "",
    };
  });
  const sheet: HoleSheet = { page: page.page, mm: k * POINT_MM, panels: drawn, bare: [], distances: [] };
  const approval = job.approval ? judge(job.approval, holeRows(holeWalls(sheet, page)), imperial ? "in" : "mm") : undefined;
  if (job.approval?.needed && approval) {
    const holds = everyOne.filter((id) => !approval.approved.has(id));
    if (holds.length) items.push({ no: items.length + 1, ask: false, approval: true, text: "Not approved yet. These panels wait until an approver's answer for them is recorded.", places: [], holds });
  }
  const states = statesOf(items, everyOne);
  const byName = new Map<string, HolePanel[]>();
  for (const { p } of made) (byName.get(p.name) ?? byName.set(p.name, []).get(p.name)!).push(p);
  const waitsOf = (ps: HolePanel[]) => uniq(ps.flatMap((p) => states.get(p.e.id)!.waits)).sort((a, b) => a - b);
  const opened = [...byName].map(([id, ps]) => { const waiting = ps.filter((p) => states.get(p.e.id)!.waits.length).length; return { id, count: ps.length, released: 0, open: ps.length - waiting, waiting, waits: waitsOf(ps) }; });
  const message = questionsOf(items, job.pdf);

  // ---- Files ----
  const local = (p: HolePanel) => { const f = frameOf(p)!; return p.holes.map((h) => ({ ...f.to(h.c), d: h.d, fixed: h.fixed })); };
  const sorted = (p: HolePanel) => local(p).sort((a, b) => (Math.abs(a.y - b.y) > 3 ? b.y - a.y : a.x - b.x));
  const result: HoleJobResult = { panels: made.map(({ p }) => ({ mark: p.name, size: sizeOf(p), holes: sorted(p).map((h) => [+h.x.toFixed(1), +h.y.toFixed(1), h.fixed ? 1 : 0]) })), bare: uniq(bare.map((b) => b.panel.name)).sort(byMark) };
  const changes = job.before ? holeChanges(job.before, result) : null;
  const onto = drawingOntoPdf(s.doc, s.index.ctx ?? {}, bytes);
  const parts = drawnParts(s.doc, s.index.ctx ?? {});
  // Only the new ones: the others are not part of this job.
  const mine = { ...parts, unnumbered: [], groups: parts.groups.map((g) => ({ ...g, parts: g.parts.filter((q) => ids.has(q.panel.e.id)) })).filter((g) => g.parts.length) };
  const cut = partFiles(s.doc, mine, { state: (p) => states.get(p.e.id) });
  const fixedAt = (p: HolePanel) => { const h = local(p).find((q) => q.fixed); return h ? `${say(h.x)} from the left, ${say(high(size(p)) - h.y)} from the top` : "none"; };
  const rows: Cell[][] = made.map(({ p, d }) => [p.name, say(wide(size(p))), say(high(size(p))), p.holes.length, d.columns, d.rows, d.across, d.down, fixedAt(p), waitsOf([p]).join(", ") || null, d.kept ? "1 hole was on the sheet already" : null]);
  const spots: Cell[][] = made.flatMap(({ p }) => sorted(p).map((h, i): Cell[] => [p.name, i + 1, say(h.x), say(high(size(p)) - h.y), +(h.x / (imperial ? MM_PER.in : 1)).toFixed(3), +((high(size(p)) - h.y) / (imperial ? MM_PER.in : 1)).toFixed(3), say(h.d), h.fixed ? "fixed" : "sliding"]));
  const unit = imperial ? "in" : "mm";
  const tabs: Sheet[] = [
    { name: "Panels", widths: [12, 14, 14, 8, 9, 7, 34, 34, 36, 22, 30], rows: [["Panel", "Width", "Height", "Holes", "Columns", "Rows", "Across, from the left edge", "Down, from the top edge", "Fixed hole", "Waits for no.", "Note"], ...rows] },
    { name: "Holes", widths: [12, 8, 16, 16, 16, 16, 10, 10], rows: [["Panel", "Hole", "From the left", "From the top", `From the left, ${unit}`, `From the top, ${unit}`, "Width", "Kind"], ...spots] },
    ...(bare.length ? [{ name: "Without holes", widths: [12, 14, 14, 70], rows: [["Panel", "Width", "Height", "Why"], ...bare.map(({ panel, why, text }): Cell[] => [panel.name, say(wide(size(panel))), say(high(size(panel))), text ?? WHY[why]])] }] : []),
    { name: "Distances", widths: [40, 14, 60], rows: [["Edge at", "Distance", "From"], ...distances()] },
    { name: "Questions", widths: [8, 120], rows: [["No.", "Question, with its number on the marked PDF"], ...items.filter((q) => q.ask).map((q): Cell[] => [q.no, q.text])] },
  ];
  sheet.bare = bare.filter((b) => b.why !== "has").map(({ panel, why, text }) => ({ mark: panel.name, width: wide(size(panel)), height: high(size(panel)), why: text ?? WHY[why] }));
  sheet.distances = distances().map((d) => d.map(String) as [string, string, string]);
  function distances(): Cell[][] {
    const out = [...used].map(([key, ps]): Cell[] => { const u = usual.get(key); return [wordsOf(key), say(edgeOf(flat(ps[0]), key.split(" ")[0] as Edge)), u ? `${u.count} of ${n(u.of, "panel")} on the sheet with that kind of edge` : "not shown on the sheet"]; });
    for (const r of job.rules ?? []) for (const e of EDGES) if (r.edges[e] !== undefined) out.push([`${e} edge${r.for ? ` of ${listed(r.for)}` : ""}`, say(r.edges[e]!), "as given"]);
    return out;
  }
  const stem = job.pdf.replace(/\.pdf$/i, "");
  const files: HoleJobDone["files"] = [
    { name: `${stem} with holes.pdf`, data: onto.pdf },
    { name: "Hole list.xlsx", data: writeXlsx(tabs.filter((t) => t.rows.length > 1)) },
    ...(cut.files.length ? [{ name: "Cutting files.zip", data: cut.zip }] : []),
    ...(items.some((q) => q.places.length) ? [{ name: MARKED_FILE, data: firstCheckPdf(bytes, items.filter((q) => !q.approval).map(({ no, text, ask: a, places }) => ({ no, kind: "asked" as const, text, places, ...(a ? { ask: text } : {}) }))).pdf }] : []),
    ...(message ? [{ name: QUESTIONS_FILE, data: message }] : []),
  ];
  const count = made.reduce((k, { p, d }) => k + p.holes.length - d.kept, 0);
  const edgeList = job.hardware ? {
    units: (imperial ? "in" : "mm") as "in" | "mm",
    hardware: job.hardware,
    sizes: made.map(({ p }) => {
      const b = size(p);
      return { id: p.name, width: wide(b), height: high(b), count: 1, rect: Math.abs(Math.abs(ringArea(p.rings[0])) / Math.max(1, wide(b) * high(b)) - 1) <= 0.01 };
    }),
    pieces: made.map(({ p }) => ({ id: p.name, out: false, shape: flat(p).rings[0] ?? [], page: page.page, box: size(p), width: wide(size(p)), height: high(size(p)) })),
  } : null;
  const lines = [
    `Hole job: ${job.pdf}, page ${page.page}`, "",
    "NOT CHECKED BY A PROFESSIONAL. Spacing and fasteners depend on the wind and on what is behind the panels, so an engineer has to agree before anyone drills.", "",
    `NEW HOLES`, `  ${n(count, "hole")} on ${n(made.length, "panel")}: ${listed(made.map((m) => m.p.name), 60)}.`,
    ...made.map(({ p, d }) => `    ${p.name}, ${sizeOf(p)}: ${n(p.holes.length, "hole")}, ${d.columns} across and ${d.rows} up${d.kept ? ", one of them on the sheet already" : ""}. Fixed hole: ${fixedAt(p)}.`), "",
    ...(bare.length ? ["WITHOUT HOLES", ...Object.entries(WHY).flatMap(([why, words]) => { const ps = bare.filter((b) => b.why === why).map((b) => b.panel); return ps.length ? [`  ${names(ps)}: ${words}.`] : []; }), ""] : []),
    "DISTANCES FROM THE EDGES", ...distances().map(([a, b, c]) => `  ${a}: ${b} (${c}).`),
    `  Rows and columns follow ${given ? names(from) : "the drilled panels that are most alike in size"}${job.spacing ? `, with at most ${say(job.spacing)} between holes, as given` : ""}.`, "",
    ...(edgeList ? ["EDGES AND HARDWARE", ...edgeLines(edgeList).map((l) => `  ${l}`), ...(job.hardware?.noNotches ? ["  Notches left out of edge/profile counts (--notches out)."] : []), ""] : []),
    ...(cut.left.length || cut.check.length ? ["CUTTING FILES", ...cut.left.map((l) => `  No file for ${listed(l.panels)}: ${l.why}`), ...cut.check.map((c) => `  ${c}`), ""] : []),
    ...(changes ? ["CHANGED SINCE THE LAST RUN", ...(changes.length ? changes.map((c) => `  ${c}`) : ["  Nothing in the holes."]), ""] : []),
    ...(approval && (job.approval!.needed || job.approval!.answers?.length) ? ["APPROVAL", ...approvalLines(approval, true).map((l) => `  ${l}`), ""] : []),
    "WHAT WAITS FOR AN ANSWER", `  ${countText(totalOf(opened))}`, ...holdLines(items, made.map(({ p }) => ({ key: p.e.id, name: p.name }))).map((l) => `    ${l}`), `  ${NOT_RIGHT.replace(", then release it yourself", "")} An engineer has to agree too.`, "",
    items.some((q) => q.ask) ? `TO ASK: ${n(items.filter((q) => q.ask).length, "question")}, in "${QUESTIONS_FILE}".` : "TO ASK: nothing was found.", "",
    "LOOK AT THIS YOURSELF", ...items.filter((q) => !q.ask && !q.approval).map((q) => `  ${q.no}. ${q.text}`),
    ...(dims.angled.length ? [`  ${listed(uniq(dims.angled.map((p) => p.name)).sort(byMark))} ${dims.angled.length === 1 ? "stands" : "stand"} at an angle. ${dims.angled.length === 1 ? "Its" : "Their"} dimensions run along ${dims.angled.length === 1 ? "its" : "their"} own edges, as the hole list measures: along the lower sloped edge, and square to it.`] : []),
    ...(dims.crowded.length ? [`  Some dimensions of ${listed(uniq(dims.crowded.map((c) => c.panel.name)))} had no free place and lie over something.`] : []),
    ...(onto.covered.length ? ["  Some new holes lie on words of the sheet. Look at the PDF."] : []),
    `  ${CHECK_WARNING}`, "", "FILES", ...files.map((q) => `  ${q.name}`), ...onto.notes.map((q) => `  ${q}`),
  ];
  const summary = `${lines.join("\n")}\n`;
  files.unshift({ name: SUMMARY_FILE, data: summary });
  return { files, doc: s.doc, items, settled, states, open: opened, message, summary, result, sheet, ...(approval ? { approval } : {}), changes, panels: made.map(({ p, d }) => ({ panel: p.name, size: sizeOf(p), holes: p.holes.length, columns: d.columns, rows: d.rows, across: d.across, down: d.down })), ...(edgeList ? { edges: edgeCount(edgeList) } : {}) };
}
const WHY = { strip: "too narrow for two lines of holes, asked", none: "the sheet says no holes", left: "left out, as given", has: "has its holes on the sheet already", other: "no hole fits" };

/** What is different from the last run, in lines. */
export function holeChanges(before: HoleJobResult, now: HoleJobResult): string[] {
  const key = (p: HoleJobResult["panels"][number]) => `${p.mark} ${p.size}`;
  const out: string[] = [];
  for (const p of now.panels) {
    const was = before.panels.find((q) => key(q) === key(p));
    if (!was) out.push(`${p.mark}: new, ${n(p.holes.length, "hole")}.`);
    else if (was.holes.length !== p.holes.length) out.push(`${p.mark}: ${n(p.holes.length, "hole")}, before ${was.holes.length}.`);
    else {
      const moved = p.holes.filter(([x, y, fixed]) => !was.holes.some((h) => Math.hypot(h[0] - x, h[1] - y) < 0.5 && h[2] === fixed)).length;
      if (moved) out.push(`${p.mark}: ${n(moved, "hole")} moved.`);
    }
  }
  for (const p of before.panels) if (!now.panels.some((q) => key(q) === key(p))) out.push(`${p.mark}: no holes any more.`);
  return out;
}
