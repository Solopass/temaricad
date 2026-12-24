// A wall cut from its foundation to its coping, at a place chosen on a panel layout: how the panels, what holds them,
// the wall behind and the windows fit together at every height. The close-ups in panelDetails.ts show the same parts
// larger, and both take their sizes from the same settings. Real mm; state/panelViews.ts draws it.
import { FRAMINGS, type DetailDim, type DetailNote, type Look, type PanelDetails, type Piece, detailLetter, detailPlanes } from "./panelDetails";
import { type Panel, type PanelLayout, type PanelOpening, isDoor, isImperial, layoutPanels, sizeText, uprightOnly } from "./panels";
import { outlineSpans } from "./panelShape";
import type { UnitSystem } from "./types";
import { MM_PER } from "./units";
import type { Vec2 } from "./vec";

const IN = MM_PER.in;
/** Most a girt or a clip is from the next one: usual for composite panels, and what a published set of shop drawings has. */
export const SUPPORT = 24 * IN;

export interface SectionSettings extends Pick<PanelDetails, "insulation" | "sheathing" | "cavity" | "framing" | "panel"> {
  /** 16 draws 3/4" for every foot. */
  scale: number;
  /** Depth of the studs. */
  studs: number;
  /** The ground below the bottom of the panels. */
  ground: number;
  /** Most from one girt or bracket to the next. */
  spacing: number;
}
export function sectionDefaults(units: UnitSystem, from: Pick<PanelDetails, "insulation" | "sheathing" | "cavity" | "framing" | "panel">): SectionSettings {
  const { insulation, sheathing, cavity, framing, panel } = from;
  const imperial = isImperial(units);
  return { insulation, sheathing, cavity, framing, panel, scale: imperial ? 16 : 20, studs: imperial ? 6 * IN : 150, ground: imperial ? 8 * IN : 200, spacing: imperial ? SUPPORT : 600 };
}
const LIMITS = { insulation: [0, 400], sheathing: [6, 60], cavity: [20, 200], panel: [2, 25], scale: [2, 100], studs: [40, 500], ground: [0, 3000], spacing: [100, 2000] } as const;
export const SECTION_FIELDS = [...Object.keys(LIMITS), "framing"] as (keyof SectionSettings)[];

export function readSection(raw: unknown, base: SectionSettings, len: (v: unknown, name: string) => number = (v) => v as number): SectionSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Section settings must be an object.");
  const r = raw as Record<string, unknown>;
  const out = { ...base };
  for (const [k, [least, most]] of Object.entries(LIMITS) as [keyof typeof LIMITS, readonly [number, number]][]) {
    if (r[k] === undefined) continue;
    const n = k === "scale" ? r[k] : len(r[k], k);
    if (typeof n !== "number" || !(n >= least - 1e-9 && n <= most)) throw new Error(`"${k}" must be from ${least} to ${most}${k === "scale" ? "" : " mm"}.`);
    out[k] = n;
  }
  if (r.framing !== undefined) {
    if (!FRAMINGS.includes(r.framing as "steel")) throw new Error(`"framing" must be ${FRAMINGS.join(" or ")}.`);
    out.framing = r.framing as SectionSettings["framing"];
  }
  return out;
}

export type Span = [number, number];
const EPS = 1e-6;

/** Where an upright line at x runs through a panel. */
export function through(q: Panel, x: number): Span[] {
  const ys = [q.outer, ...q.holes]
    .flatMap((r) => r.flatMap((a, i) => {
      const b = r[(i + 1) % r.length];
      return Math.min(a.x, b.x) < x && Math.max(a.x, b.x) > x ? [a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x)] : [];
    }))
    .sort((a, b) => a - b);
  return ys.flatMap((y, i): Span[] => (i % 2 ? [[ys[i - 1], y]] : []));
}

/** Heights from a to b, each no further than `most` from the next; without the ends. */
export const between = (a: number, b: number, most: number): number[] => {
  const n = Math.ceil((b - a) / most - EPS);
  return Array.from({ length: Math.max(0, n - 1) }, (_, i) => a + ((b - a) * (i + 1)) / n);
};

/** The heights of the girts behind composite panels: at every level joint, at the ends, and no more than `most` apart. */
export function girtHeights(panels: Span[], a: number, b: number, most: number): number[] {
  const own = panels.filter(([p, q]) => q > a && p < b).sort((m, n) => m[0] - n[0]);
  const at = [a, ...own.slice(1).map((s, i) => (own[i][1] + s[0]) / 2), b];
  return at.flatMap((y, i) => (i ? [...between(at[i - 1], y, most), y] : [y]));
}

/** The same for the whole wall: every level joint, both ends, and between them. A slope or a step cuts them off, it doesn't move them. */
export function girtRows(rows: Span[], height: number, most: number): number[] {
  const at = [0, ...rows.slice(1).map((s, i) => (rows[i][1] + s[0]) / 2), height];
  return at.flatMap((y, i) => (i ? [...between(at[i - 1], y, most), y] : [y]));
}

export interface WallSection {
  pieces: Piece[];
  notes: DetailNote[];
  /** Upright dimensions, from the wall outwards. */
  dims: DetailDim[][];
  /** Close-ups of what is seen here: the letter and the middle of the place. */
  marks: { letter: string; at: Vec2 }[];
  levels: { name: string; y: number }[];
  box: { x0: number; y0: number; x1: number; y1: number };
}

/** How far inside the cut goes on, and what is shown below the ground. */
const INSIDE = 420;
const BELOW = 610;
const FRAME = 100;

/** A cut keeps this far from joints and from the sides of openings, where there is room. */
const CLEAR = 50;

/** Does an upright line here go through a panel? */
const cuts = (p: PanelLayout, panels: Panel[], x: number) => x > 0 && x < p.width && panels.some((q) => through(q, x).length > 0);

/** The place nearest to `x` where a section can be drawn, in whole inches or centimetres where that fits. */
export function nearestCut(p: PanelLayout, panels: Panel[], x: number, units: UnitSystem): number | null {
  const step = isImperial(units) ? IN : 10;
  const onFloor = (v: number) => {
    if (!p.outline) return true;
    const spans = outlineSpans(p.outline, v, true);
    return spans.length === 1 && spans[0][0] <= 1;
  };
  const sides = [...panels, ...p.openings].flatMap((q) => [q.x, q.x + q.width]);
  const places = panels
    .flatMap((q) => {
      const m = Math.min(CLEAR, q.width / 2);
      const [lo, hi] = [q.x + m, q.x + q.width - m];
      // Beside the other sides that fall inside this panel too: those of openings, and of panels in other rows.
      const near = [x, lo, hi, ...sides.flatMap((s) => [s - CLEAR, s + CLEAR])].map((v) => Math.min(hi, Math.max(lo, v)));
      return near.flatMap((v) => [Math.floor(v / step) * step, Math.ceil(v / step) * step, v].filter((r, i) => i === 2 || (r >= lo - EPS && r <= hi + EPS)));
    })
    .filter((v) => cuts(p, panels, v) && onFloor(v));
  const clear = places.filter((v) => !sides.some((s) => Math.abs(v - s) < CLEAR - EPS));
  const round = (v: number) => Math.abs(v / step - Math.round(v / step)) < 1e-6;
  const best = (list: number[]) => [...list].sort((a, b) => Math.abs(a - x) + (round(a) ? 0 : step) - Math.abs(b - x) - (round(b) ? 0 : step))[0];
  return best(clear) ?? best(places) ?? null;
}

/** Why no section can be drawn here, with the nearest place that works; null when one can. */
export function missedCut(p: PanelLayout, panels: Panel[], x: number, units: UnitSystem): string | null {
  if (cuts(p, panels, x)) return null;
  const at = nearestCut(p, panels, x, units);
  const why = x <= 0 || x >= p.width ? `is not on the wall, which goes from 0 to ${sizeText(p.width, units)}` : p.openings.some((o) => x > o.x && x < o.x + o.width) ? "doesn't go through a panel" : "runs along a joint and doesn't go through a panel";
  return `A section at ${sizeText(x, units)} ${why}. ${at === null ? "Choose a place off the joints." : `The nearest place that works is ${sizeText(at, units)}.`}`;
}

export function wallSection(p: PanelLayout, s: SectionSettings, x: number, units: UnitSystem): WallSection {
  const composite = p.system !== "phenolic";
  const back = composite ? (p.returns?.[0] ?? IN) : s.panel;
  const t = s.panel;
  const planes = detailPlanes({ ...s, system: composite ? "composite" : "phenolic", returns: p.returns ?? [IN] });
  const { front, wall } = planes;
  const stud = wall + s.sheathing;
  const inner = stud + s.studs;
  const board = inner + 16;
  const far = board + INSIDE;
  const only = uprightOnly(p);
  if (only) throw new Error(only);
  const { panels, rows } = layoutPanels(p, units);
  const missed = missedCut(p, panels, x, units);
  if (missed) throw new Error(missed);
  // Where the wall ends here: it may slope or step.
  const wallHere = p.outline ? outlineSpans(p.outline, x, true) : [[0, p.height]];
  if (wallHere.length > 1 || (wallHere.length && wallHere[0][0] > 1)) throw new Error(`At ${sizeText(x, units)} the bottom of the wall isn't at its lowest level. Sections are drawn only where the wall stands on the floor.`);
  const H = wallHere[0]?.[1] ?? p.height;
  const girts = (a: number, b: number) => (p.outline ? [a, ...girtRows(rows, p.height, s.spacing).filter((y) => y > a + 40 && y < b - 40), b] : girtHeights(cut, a, b, s.spacing));
  const cut = panels.flatMap((q) => through(q, x)).sort((a, b) => a[0] - b[0]);
  const holes = p.openings.filter((o) => x > o.x && x < o.x + o.width).sort((a, b) => a.y - b.y);
  const text = (mm: number) => sizeText(mm, units) + (isImperial(units) ? "" : " MM");

  const pieces: Piece[] = [];
  const notes: DetailNote[] = [];
  const marks: WallSection["marks"] = [];
  const poly = (look: Look, list: [number, number][]) => pieces.push({ look, closed: true, pts: list.map(([a, b]) => ({ x: a, y: b })) });
  const line = (look: Look, list: [number, number][]) => pieces.push({ look, closed: false, pts: list.map(([a, b]) => ({ x: a, y: b })) });
  const bar = (look: Look, x0: number, x1: number, y0: number, y1: number) => y1 - y0 > EPS && x1 - x0 > EPS && poly(look, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
  const note = (a: number, b: number, words: string, engineer = false) => notes.push({ tip: { x: a, y: b }, text: words, ...(engineer ? { engineer: true as const } : {}) });
  const mark = (kind: Parameters<typeof detailLetter>[0], y: number) => {
    const letter = detailLetter(kind);
    if (!marks.some((m) => m.letter === letter)) marks.push({ letter, at: { x: (back + wall) / 2, y } });
  };

  // The solid parts of the wall, from the floor up.
  const solid: Span[] = [];
  let from = 0;
  for (const o of holes) {
    if (o.y - from > EPS) solid.push([from, o.y]);
    from = o.y + o.height;
  }
  if (H - from > EPS) solid.push([from, H]);

  const roof = p.levels?.find((l) => /roof/i.test(l.name) && l.y > H / 2 && l.y < H + EPS)?.y;
  const slab = isImperial(units) ? 4 * IN : 100;
  const footing = -s.ground - BELOW;

  // ---- the ground, the foundation and the floor
  bar("earth", -520, wall, footing, -s.ground);
  bar("concrete", wall, Math.max(inner, wall + 200), footing, 0);
  bar("concrete", Math.max(inner, wall + 200), far, -slab, 0);
  bar("earth", Math.max(inner, wall + 200), far, footing, -slab);

  // ---- the wall, piece by piece
  for (const [a, b] of solid) {
    if (s.insulation) bar("insulation", front, wall, a, b);
    bar("sheathing", wall, stud, a, b);
    bar("seen", stud, inner, a, b);
    // The runners at the ends of the studs.
    for (const [y0, y1] of [[a, a + 38], [b - 38, b]]) bar(s.framing === "wood" ? "wood" : "metal", stud, inner, y0, y1);
    line("membrane", [[wall, a], [wall, b]]);
    const top = roof === undefined ? b : Math.min(b, roof);
    bar("board", inner, board, a, top);
    const own = cut.filter(([p0, p1]) => p0 < b && p1 > a);
    if (!own.length) continue;
    if (composite) {
      for (const y of girts(a, b)) {
        const y0 = Math.min(Math.max(y, a + 20), b - 20);
        poly("metal", [[front, y0], [front, y0 + 20], [front + 4, y0 + 20], [front + 4, y0 + 2], [wall, y0 + 2], [wall, y0 - 20], [wall - 4, y0 - 20], [wall - 4, y0 - 2], [front, y0 - 2]]);
      }
    } else {
      bar("metal", t, front, a + 4, b - 4);
      for (const y of [a + 80, ...between(a + 80, b - 80, s.spacing), b - 80]) bar("fastener", front - 6, wall, y - 25, y + 25);
    }
  }
  for (const [a, b] of cut) {
    if (!composite) bar("panel", 0, t, a, b);
    else poly("panel", [[0, a], [back, a], [back, a + t], [t, a + t], [t, b - t], [back, b - t], [back, b], [0, b]]);
  }

  // ---- openings
  const sheet = (y: number, down: number) => line("flashing", [[wall, y + 50], [wall, y], [-10, y - 5], [-10, y - down]]);
  for (const o of holes) {
    const [y0, y1] = [o.y, o.y + o.height];
    const door = isDoor(o);
    if (y1 < H - EPS) {
      bar("frame", front, front + FRAME, y1 - 55, y1 - 10);
      sheet(y1, 18);
    }
    if (!door) {
      bar("frame", front, front + FRAME, y0 + 10, y0 + 55);
      line("flashing", [[wall + 25, y0 + 8], [wall + 25, y0 + 3], [-12, y0 - 3], [-12, y0 - 40]]);
    }
    bar("glass", front + 34, front + 60, door ? y0 + 10 : y0 + 55, Math.min(y1, H) - 55);
    // Inside, the opening is lined to the face of the board.
    if (y1 < H - EPS) bar("board", front + FRAME, board, y1 - 16, y1);
    if (y0 > EPS) bar("board", front + FRAME, board, y0, y0 + 16);
    if (y1 < H - EPS) mark(door ? "door-head" : "head", y1);
    if (!door) mark("sill", y0);
    note(front + 60, (y0 + y1) / 2, `${o.name ? `${o.name.toUpperCase()}: ` : ""}${door ? "DOOR AND FRAME" : "WINDOW"}, BY OTHERS`);
  }

  // ---- base and top
  if (!holes.some((o) => o.y <= EPS)) {
    sheet(-4, 14);
    mark("base", 0);
  }
  const high = H + 40;
  if (!holes.some((o) => o.y + o.height >= H - EPS)) {
    bar("wood", front, board, H, high);
    line("flashing", [[-14, H - 40], [-14, high + 14], [board + 14, high + 4], [board + 14, H - 30]]);
    mark("top", H);
    note(wall + 60, high + 8, "METAL COPING OVER WOOD BLOCKING, SLOPED TO THE ROOF, BY OTHERS");
  }
  if (roof !== undefined && roof < H - 100) {
    const deck = 40;
    const cover = Math.min(H - roof - 60, isImperial(units) ? 4 * IN : 100);
    bar("insulation", board, far, roof, roof + cover);
    bar("metal", board, far, roof - deck, roof);
    bar("seen", board, far, roof - deck - 300, roof - deck);
    line("flashing", [[far, roof + cover + 4], [board + 4, roof + cover + 4], [board + 4, high]]);
    bar("sheathing", inner, board, roof, H);
    note(board + 200, roof + cover + 4, "ROOF MEMBRANE, TURNED UP THE PARAPET, BY OTHERS");
    note(board + 260, roof - deck - 150, "ROOF DECK AND STRUCTURE, BY OTHERS");
  }

  // ---- words, on the longest solid part, so that every section tells the whole wall
  const [a, b] = [...solid].sort((m, n) => n[1] - n[0] - (m[1] - m[0]))[0];
  const up = (f: number) => a + f * Math.min(b, roof ?? b) - f * a;
  const panel = [...cut].filter(([q]) => q >= a - EPS && q < b).sort((m, n) => n[1] - n[0] - (m[1] - m[0]))[0] ?? cut[0];
  note(t / 2, panel[0] + 0.62 * (panel[1] - panel[0]), composite ? `COMPOSITE PANEL, ${+t.toFixed(1)} MM, EDGES FOLDED BACK ${(p.returns ?? []).map(text).join(", THEN ")}` : `PHENOLIC BOARD, ${+t.toFixed(1)} MM`);
  if (composite) {
    const g = girts(a, b);
    note(front + 2, g[Math.floor(g.length / 2)], `GIRTS AT THE JOINTS, AND NO MORE THAN ${text(s.spacing)} APART`, true);
  } else {
    note((t + front) / 2, up(0.45), `UPRIGHT RAILS ON BRACKETS, AIR SPACE ${text(s.cavity)}`, true);
  }
  if (s.insulation) note((front + wall) / 2, up(0.36), `INSULATION, ${text(s.insulation)}`);
  note(wall, up(0.29), "AIR AND WATER BARRIER, CONTINUOUS");
  note((wall + stud) / 2, up(0.22), `SHEATHING, ${text(s.sheathing)}`);
  note((stud + inner) / 2, up(0.15), `${s.framing === "wood" ? "WOOD" : "STEEL STUD"} FRAMING, ${text(s.studs)}`, true);
  note((inner + board) / 2, up(0.08), "INSIDE BOARD, BY OTHERS");
  note(Math.max(inner, wall + 200) + 160, -slab / 2, "FLOOR SLAB, BY OTHERS");
  note(wall + 100, footing + 200, "FOUNDATION, BY OTHERS");
  note(-200, -s.ground, `GROUND, ${text(s.ground)} BELOW THE PANELS`);
  if (cut.length > 1) {
    const i = cut.findIndex((c, n) => n > 0 && c[0] - cut[n - 1][1] < 60);
    if (i > 0) mark("joint-across", (cut[i - 1][1] + cut[i][0]) / 2);
  }

  // ---- heights: the panels, the openings, all of it
  const chain = (at: number[]): DetailDim[] => at.sort((m, n) => m - n).filter((v, i, all) => !i || v - all[i - 1] > 0.5).flatMap((v, i, all) => (i ? [{ a: { x: 0, y: all[i - 1] }, b: { x: 0, y: v }, off: "top" as const }] : []));
  const joints = cut.slice(1).flatMap((c, i) => (c[0] - cut[i][1] < 60 ? [(c[0] + cut[i][1]) / 2] : []));
  const dims = [chain([0, H, ...joints, ...holes.flatMap((o) => [o.y, o.y + o.height])]), chain([0, H])];
  // The openings by themselves, where joints divide the wall between them.
  const open = chain([0, H, ...holes.flatMap((o) => [o.y, o.y + o.height])]);
  if (holes.length && open.length < dims[0].length) dims.splice(1, 0, open);
  // Floors above a low part of the wall don't belong to its section.
  const levels = (p.levels ?? []).filter((l) => !p.outline || l.y < H + 1);
  return { pieces, notes, dims: dims.filter((d, i) => d.length > 1 || i === dims.length - 1), marks, levels, box: { x0: -520, y0: footing, x1: far, y1: high + 14 } };
}

/** The openings a section goes through, in words: "THROUGH WINDOW W1". */
export function sectionTitle(p: PanelLayout, x: number): string {
  const holes = p.openings.filter((o: PanelOpening) => x > o.x && x < o.x + o.width);
  return holes.length ? `THROUGH ${holes.map((o) => `${isDoor(o) ? "DOOR" : "WINDOW"}${o.name ? ` ${o.name.toUpperCase()}` : ""}`).join(" AND ")}` : "THROUGH THE SOLID WALL";
}
export function sectionNotes(p: PanelLayout): string[] {
  return [
    "SEEN FROM THE SIDE, OUTSIDE AT THE LEFT. LETTERS IN CIRCLES: SEE THE PANEL DETAILS.",
    "EVERYTHING MARKED BY OTHERS IS SHOWN ONLY FOR ITS PLACE.",
    "* SIZE, SPACING AND STRENGTH BY THE PROJECT ENGINEER, FOR THE WIND AND THE WEIGHT AT THIS BUILDING.",
    p.verified ? "SIZES OF THE WALL AND OPENINGS WERE MEASURED ON SITE." : "DO NOT FABRICATE: MEASURE THE WALL AND OPENINGS ON SITE FIRST.",
  ];
}
