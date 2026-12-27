// The holes of a panel as a pattern, and that pattern on panels of other sizes. Panels are not stretched copies of each
// other: the distances to the edges stay, the lines between them are spread evenly, and a larger panel gets more lines,
// so that no two holes stand farther apart than they did. One hole is fixed and holds the panel in place; the others are
// wider, so that it can move in the heat. What had to be guessed is told as a doubt.
//
// Everything here is in mm from the lower left corner of the box around a panel, x to the right and y up.
import { sizeText, isImperial } from "./panels";
import { depthIn, isLevel, isUpright, ringArea } from "./panelShape";
import type { UnitSystem } from "./types";
import { MM_PER } from "./units";
import type { Vec2 } from "./vec";

export const EDGES = ["left", "right", "top", "bottom"] as const;
export type Edge = (typeof EDGES)[number];

/** Trespa (TS700, fixing with rivets): a hole stands at least 20 mm from the edge, and at most 10 times the thickness. */
export const LEAST_EDGE = 20;
export const MOST_EDGE = 10;
/** Trespa, the same guide: the most between holes, for boards of a thickness, where two or where more stand in a row. For wind up to 600 N/m². */
export const MOST_APART = [
  { thick: 6, two: 450, more: 550 },
  { thick: 8, two: 600, more: 750 },
  { thick: 10, two: 750, more: 900 },
  { thick: 13, two: 950, more: 1200 },
] as const;
/** Fundermax: boards longer than 9' get wider sliding holes, 3/8" instead of 5/16". */
const LONG = 9 * MM_PER.ft;

// Our own choices, not from a guide.
/** Holes this near to one line stand on it. */
const ON_LINE = 3;
/** With less than this between the outer lines, one line in the middle is enough. */
const ONE_LINE = 100;
/** Panels narrower than this are often held in another way. */
const NARROW = 300;
/** A row may get this much longer steps than the source has before it gets one more hole. It is told. */
const STRETCH = 1.06;
/** Panels whose lengths differ by no more than this share have the same number of lines. */
const ALIKE = 0.02;
/** An inner line that stands off its even place by more than this follows something else, such as a rail. */
const OFF_EVEN = 25;
/** A corner of a notched panel with no hole this near to where one belongs gets one. */
const CORNER = 150;
/** The same for a slanted corner, where nothing is added. */
const SLANTED_CORNER = 300;

export interface PatternHole {
  at: Vec2;
  fixed: boolean;
}
export interface PatternPanel {
  /** Outside first, then cut-outs. */
  rings: Vec2[][];
  width: number;
  height: number;
  /** Is there another panel along this side? */
  beside: Record<Edge, boolean>;
}
export interface PatternSource extends PatternPanel {
  name: string;
  holes: PatternHole[];
}

interface Read {
  of: PatternSource;
  xs: number[];
  ys: number[];
  /** Index into `of.holes`, -1 where a hole is missing, -2 where the panel has been cut away. */
  cells: number[][];
}

export interface PlacedHole {
  at: Vec2;
  fixed: boolean;
  /** The hole it is a copy of. */
  from: { source: number; hole: number };
  /** It needs a look before anyone drills it. */
  doubt?: true;
}
export interface Doubt {
  text: string;
  /** Indices of the holes it is about. */
  holes: number[];
}
export interface HolePlan {
  holes: PlacedHole[];
  xs: number[];
  ys: number[];
  doubts: Doubt[];
  /** Edges whose distance comes from one with other neighbours: a free edge from one beside a panel, or the other way round. */
  unlikeSides: Edge[];
}
export interface PatternOptions {
  /** Instead of the distances of the source. */
  edges?: Partial<Record<Edge, number>>;
  /** Most between two holes, both ways. Missing: the most that the sources have, across and up each by itself. */
  spacing?: number;
}

/** Values that lie together, each as the middle of its group. */
function lines(v: number[]): number[] {
  const out: number[][] = [];
  for (const x of [...v].sort((a, b) => a - b)) {
    const last = out.at(-1);
    if (last && x - last[0] <= ON_LINE) last.push(x);
    else out.push([x]);
  }
  return out.map((g) => g[g.length >> 1]);
}
const nearest = (v: number[], x: number) => v.reduce((best, y, i) => (Math.abs(y - x) < Math.abs(v[best] - x) ? i : best), 0);
const steps = (v: number[]) => v.slice(1).map((x, i) => x - v[i]);

function read(of: PatternSource): Read {
  const xs = lines(of.holes.map((h) => h.at.x));
  const ys = lines(of.holes.map((h) => h.at.y));
  const least = Math.min(...of.holes.map((h) => depthIn(of.rings, h.at)));
  const cells: number[][] = ys.map((y) => xs.map((x) => (depthIn(of.rings, { x, y }) < least - ON_LINE ? -2 : -1)));
  of.holes.forEach((h, n) => (cells[nearest(ys, h.at.y)][nearest(xs, h.at.x)] = n));
  return { of, xs, ys, cells };
}

/** All the sources have one line of holes this way, and the panel is no wider than what one line holds there. */
const oneLine = (all: Read[], size: number, up: boolean) => all.every((r) => (up ? r.ys : r.xs).length < 2) && size <= 1.25 * Math.max(...all.map((r) => (up ? r.of.height : r.of.width)));

const isBox = (rings: Vec2[][]) => rings.length === 1 && rings[0].length === 4 && rings[0].every((a, i) => isLevel(a, rings[0][(i + 1) % 4]) || isUpright(a, rings[0][(i + 1) % 4]));

/** The step to round places to, so that they can be measured. */
const grid = (units: UnitSystem) => (isImperial(units) ? MM_PER.in / 16 : 1);

type Role = "first" | "middle" | "last";
/** What a place in a row can stand for. In a row of two it is an end as well as the one nearest the middle. */
const rolesOf = (i: number, n: number): Role[] => [...(i === 0 ? (["first"] as const) : []), ...(i === n - 1 ? (["last"] as const) : []), ...(Math.abs(i - (n - 1) / 2) <= 0.5 ? (["middle"] as const) : [])];

export interface Apart {
  most: number;
  /** A pair of lines alone may stand this far apart, where the sources have such pairs. Another panel gets a third one sooner. */
  pair?: number;
  /** The sources don't show it this way, so it is from their holes the other way, or from a guide when null. */
  from?: "other" | null;
}
/**
 * The most between two neighbouring lines of holes on these panels, across and up. Each way counts by itself: holes 18"
 * apart across and 55" up are no reason to leave 46" across. Two lines alone, near two edges, only show that such a panel
 * needs no third one, so lines between others are asked first, if need be those of the other way.
 */
export function farthestApart(sources: PatternSource[]): { across: Apart; up: Apart } {
  const all = sources.map(read);
  const seen = (up: boolean) => {
    const rows = all.map((r) => (up ? r.ys : r.xs));
    return { any: Math.max(0, ...rows.flatMap(steps)), inner: Math.max(0, ...rows.filter((v) => v.length > 2).flatMap(steps)) };
  };
  const way = (own: ReturnType<typeof seen>, other: ReturnType<typeof seen>): Apart => {
    if (own.inner) return { most: own.inner, ...(own.any > own.inner ? { pair: own.any } : {}) };
    if (own.any && own.any >= other.inner) return { most: own.any };
    const most = other.inner || other.any;
    return most ? { most, from: "other" } : { most: MOST_APART[0].two, from: null };
  };
  const [x, y] = [seen(false), seen(true)];
  return { across: way(x, y), up: way(y, x) };
}

/** The holes for a panel, from one or more panels that have theirs. `sources` in the order they were given; the most alike is used for each thing. */
export function planHoles(sources: PatternSource[], t: PatternPanel, units: UnitSystem, o: PatternOptions = {}): HolePlan {
  const all = sources.map(read);
  const say = (mm: number) => sizeText(mm, units) + (isImperial(units) ? "" : " mm");
  const doubts: Doubt[] = [];
  const doubt = (text: string, holes: number[] = []) => void doubts.push({ text, holes });
  const unlike = (r: Read) => Math.abs(r.of.width - t.width) + Math.abs(r.of.height - t.height);
  const ranked = [...all].sort((a, b) => unlike(a) - unlike(b));

  // ---- Distances to the edges. A panel at the foot of the wall or under a window often has others, so a source with the same neighbours is asked first.
  const distance = (r: Read, e: Edge): number | null => {
    const v = e === "left" || e === "right" ? r.xs : r.ys;
    // One line in the middle says nothing about a distance.
    if (v.length < 2) return null;
    return e === "left" ? v[0] : e === "bottom" ? v[0] : (e === "right" ? r.of.width : r.of.height) - v.at(-1)!;
  };
  const edge = {} as Record<Edge, number>;
  const unlikeSides: Edge[] = [];
  for (const e of EDGES) {
    if (o.edges?.[e] !== undefined) {
      edge[e] = o.edges[e]!;
      continue;
    }
    const known = ranked.filter((r) => distance(r, e) !== null);
    const alike = known.filter((r) => r.of.beside[e] === t.beside[e]);
    const from = alike[0] ?? known[0];
    if (!from) {
      // The source has a single line this way: the other way tells how near to the edge its holes stand.
      const other = ranked.flatMap((r) => EDGES.map((x) => distance(r, x))).filter((d): d is number => d !== null);
      edge[e] = other.length ? Math.min(...other) : Math.max(LEAST_EDGE, Math.min(...ranked[0].of.holes.map((h) => depthIn(ranked[0].of.rings, h.at))));
      const up = e === "top" || e === "bottom";
      if ((e === "left" || e === "top") && !oneLine(all, up ? t.height : t.width, up) && (up ? t.height : t.width) - 2 * edge[e] >= ONE_LINE) doubt(`The source has only one line of holes ${e === "left" ? "across" : "up"}, so the distance to the ${e === "left" ? "sides" : "top and bottom"} is taken from its other edges: ${say(edge[e])}.`);
      continue;
    }
    edge[e] = distance(from, e)!;
    const rivals = alike.filter((r) => Math.abs(distance(r, e)! - edge[e]) > ON_LINE / 2);
    if (rivals.length) doubt(`The sources don't agree on the distance to the ${e} edge: ${say(edge[e])} on ${from.of.name}, ${say(distance(rivals[0], e)!)} on ${rivals[0].of.name}. The first is used, because that panel is nearer in size.`);
    if (!alike.length) unlikeSides.push(e);
  }

  // ---- Lines across and up.
  const apart = farthestApart(sources);
  const step = grid(units);
  const axis = (size: number, a: number, b: number, up: boolean): number[] => {
    const inner = size - a - b;
    const rows = (r: Read) => (up ? r.ys : r.xs);
    const long = (r: Read) => (up ? r.of.height : r.of.width);
    const word = up ? "rows" : "columns";
    // The same size and the same edges: the same lines, also where they are uneven.
    const same = ranked.find((r) => Math.abs(long(r) - size) < 0.5 && Math.abs(rows(r)[0] - a) < 0.5 && Math.abs(long(r) - rows(r).at(-1)! - b) < 0.5 && (!o.spacing || steps(rows(r)).every((s) => s <= o.spacing! + 0.5)));
    // Those of a PDF are a hair off, and nobody can measure that.
    if (same) return rows(same).map((x, i, v) => (i === 0 ? a : i === v.length - 1 ? size - b : Math.round(x / step) * step));
    if (inner < ONE_LINE || oneLine(all, size, up)) return [size / 2];
    const { most: usual, from, pair } = o.spacing ? { most: o.spacing } as Apart : up ? apart.up : apart.across;
    const most = pair && inner <= pair * STRETCH ? pair : usual;
    // One nearly as long shows how many lines there are, also where others leave more between them.
    const near = o.spacing ? undefined : [...all].sort((p, q) => Math.abs(long(p) - size) - Math.abs(long(q) - size)).find((r) => rows(r).length > 1 && Math.abs(long(r) - size) <= ALIKE * size);
    const spans = near ? rows(near).length - 1 : Math.max(1, Math.ceil(inner / (most * (o.spacing ? 1 : STRETCH)) - 1e-6));
    if (inner / spans > most + 1) doubt(`Its ${word} stand ${say(inner / spans)} apart, a little more than the ${say(most)} of the source. One more ${up ? "row" : "column"} would make that ${say(inner / (spans + 1))}.`);
    if (from !== undefined && spans > 1) doubt(`The source doesn't show how far apart ${word} may stand, so ${from ? `the ${say(most)} between its ${up ? "columns" : "rows"} was used` : `${say(most)} was used, Trespa's most for the thinnest boards`}. Check that.`);
    const even = Array.from({ length: spans + 1 }, (_, i) => a + (i * inner) / spans);
    // Inner lines that the source has a little off their even place keep that.
    const like = ranked.find((r) => rows(r).length === spans + 1);
    const uneven = ranked.find((r) => rows(r).some((x, i, v) => Math.abs(x - (v[0] + (i * (v.at(-1)! - v[0])) / Math.max(1, v.length - 1))) > OFF_EVEN));
    if (uneven) doubt(`The ${word} on ${uneven.of.name} are not evenly spaced, perhaps because of what is behind them. Here they are, so check them against the rails.`);
    return even.map((x, i) => {
      if (i === 0 || i === spans) return x;
      const v = like && rows(like);
      const off = v ? v[i] - (v[0] + (i * (v.at(-1)! - v[0])) / spans) : 0;
      return Math.round((x + (Math.abs(off) <= OFF_EVEN ? off : 0)) / step) * step;
    });
  };
  const xs = axis(t.width, edge.left, edge.right, false);
  const ys = axis(t.height, edge.bottom, edge.top, true);
  if (Math.min(t.width, t.height) < NARROW && ranked.every((r) => Math.min(r.of.width, r.of.height) >= NARROW)) doubt(`It is only ${say(Math.min(t.width, t.height))} ${t.width < t.height ? "wide" : "high"}. Pieces like this are often held without holes of their own, so ask whether it gets any.`);

  // ---- Which crossings have a hole: as on the source, where a pattern can leave some out, such as the ones in the middle.
  const pattern = ranked.find((r) => r.xs.length === xs.length && r.ys.length === ys.length) ?? ranked[0];
  const sourceOf = all.indexOf(pattern);
  const across = (i: number, n: number, m: number) => (m === n ? i : i === 0 ? 0 : i === n - 1 ? m - 1 : m < 3 ? Math.round((i / (n - 1)) * (m - 1)) : n < 4 ? m >> 1 : 1 + Math.round(((i - 1) / (n - 3)) * (m - 3)));
  const plain = pattern.of.holes.findIndex((h) => !h.fixed);
  const gaps = pattern.cells.flat().includes(-1);
  if (gaps && (pattern.xs.length !== xs.length || pattern.ys.length !== ys.length)) doubt(`${pattern.of.name} has no hole at some places where its rows and columns cross. The same kind of places are left out here, and the number of rows or columns is another, so check them.`);
  const boxed = isBox(t.rings);
  const least = Math.min(edge.left, edge.right, edge.top, edge.bottom, t.width / 2, t.height / 2) - 0.5;
  const holes: PlacedHole[] = [];
  let left = 0;
  ys.forEach((y, j) =>
    xs.forEach((x, i) => {
      const cell = pattern.cells[across(j, ys.length, pattern.ys.length)][across(i, xs.length, pattern.xs.length)];
      if (cell === -1) return;
      if (!boxed && depthIn(t.rings, { x, y }) < least) return void left++;
      const hole = cell >= 0 && !pattern.of.holes[cell].fixed ? cell : plain;
      holes.push({ at: { x, y }, fixed: false, from: { source: sourceOf, hole: Math.max(0, hole) } });
    }),
  );

  // ---- A notch or a cut-out: corners that lost their hole get one at the usual distances.
  if (!boxed) {
    const added: number[] = [];
    let bare = 0;
    t.rings.forEach((ring, n) => {
      const turn = Math.sign(ringArea(ring)) * (n ? -1 : 1);
      ring.forEach((v, i) => {
        const [p, q] = [ring[(i + ring.length - 1) % ring.length], ring[(i + 1) % ring.length]];
        // Corners that point outwards, seen from the material.
        if (((v.x - p.x) * (q.y - v.y) - (v.y - p.y) * (q.x - v.x)) * turn <= 0) return;
        const straight = (isLevel(p, v) && isUpright(v, q)) || (isUpright(p, v) && isLevel(v, q));
        if (!straight) {
          if (!holes.some((h) => Math.hypot(h.at.x - v.x, h.at.y - v.y) < SLANTED_CORNER)) bare++;
          return;
        }
        const [side, end] = isUpright(p, v) ? [p, q] : [q, p];
        const inX = Math.sign(end.x - v.x);
        const inY = Math.sign(side.y - v.y);
        const at = { x: v.x + inX * (inX > 0 ? edge.left : edge.right), y: v.y + inY * (inY > 0 ? edge.bottom : edge.top) };
        if (depthIn(t.rings, at) < least || holes.some((h) => Math.hypot(h.at.x - at.x, h.at.y - at.y) < CORNER)) return;
        added.push(holes.length);
        holes.push({ at, fixed: false, from: { source: sourceOf, hole: Math.max(0, plain) }, doubt: true });
      });
    });
    if (added.length) doubt(`It has a notch or a cut-out. ${added.length === 1 ? "A corner there had" : `${added.length} corners there had`} no hole near, so ${added.length === 1 ? "one was" : "holes were"} added at the usual distances. The source doesn't show how to do that.`, added);
    else if (left) doubt("Part of it is cut away, and the holes that would be there are left out. Check the holes around it: the source doesn't show how to do that.");
    if (bare) doubt(`${bare === 1 ? "A slanted corner has" : `${bare} slanted corners have`} no hole near. Decide what holds ${bare === 1 ? "it" : "them"}.`);
  }
  if (!holes.length) {
    doubt("No hole fits on it at these distances from its edges.");
    return { holes, xs, ys, doubts, unlikeSides };
  }

  // ---- The fixed hole.
  const shown = ranked.flatMap((r) => {
    const n = r.of.holes.findIndex((h) => h.fixed);
    if (n < 0) return [];
    const { at } = r.of.holes[n];
    return [{ r, n, i: nearest(r.xs, at.x), j: nearest(r.ys, at.y) }];
  });
  if (shown.length) {
    const unsure: string[] = [];
    const place = (n: number, up: boolean): number => {
      const row = (s: (typeof shown)[number]) => (up ? { i: s.j, n: s.r.ys.length } : { i: s.i, n: s.r.xs.length });
      const same = shown.find((s) => row(s).n === n);
      if (same) return row(same).i;
      const roles = shown.map((s) => rolesOf(row(s).i, row(s).n));
      const common = roles[0].filter((x) => roles.every((v) => v.includes(x)));
      const first = common.length ? common : roles[0];
      if (!common.length && roles[0].length) unsure.push(`The sources have it in different ${up ? "rows" : "columns"}, and this follows ${shown[0].r.of.name}.`);
      if (!first.length) unsure.push(`On ${shown[0].r.of.name} it is neither at an end nor in the middle.`);
      if (first.length > 1 && n > 2) unsure.push(`${shown[0].r.of.name} has two ${up ? "rows" : "columns"}, so it can't show whether it belongs in the ${up ? (first.includes("last") ? "top" : "bottom") : first.includes("last") ? "right" : "left"} ${up ? "row" : "column"} or in the middle one.`);
      if (first.includes("middle") || !first.length) {
        // Of two in the middle: the one the source takes, else the left one and the upper one.
        const even = shown.map(row).find((s) => s.n % 2 === 0 && Math.abs(s.i - (s.n - 1) / 2) <= 0.5);
        return n % 2 ? (n - 1) / 2 : (even ? even.i > (even.n - 1) / 2 : up) ? n / 2 : n / 2 - 1;
      }
      if (n > 2) doubt(`The fixed hole is in the ${up ? (first[0] === "first" ? "bottom row" : "top row") : first[0] === "first" ? "left column" : "right column"}, as on ${shown[0].r.of.name}. Trespa and Fundermax put it nearest the middle of the board, so ask which one is right.`);
      return first[0] === "first" ? 0 : n - 1;
    };
    const [i, j] = [place(xs.length, false), place(ys.length, true)];
    const want = { x: xs[i], y: ys[j] };
    const away = (h: PlacedHole) => Math.hypot(h.at.x - want.x, h.at.y - want.y);
    const k = holes.reduce((best, h, n) => (away(h) < away(holes[best]) - 1e-6 ? n : best), 0);
    const from = shown.find((s) => s.r === pattern) ?? shown[0];
    holes[k] = { ...holes[k], fixed: true, from: { source: all.indexOf(from.r), hole: from.n } };
    if (away(holes[k]) > ON_LINE) unsure.push("Its usual place is cut away, so the nearest hole is the fixed one.");
    if (unsure.length) {
      holes[k].doubt = true;
      doubt(`The place of the fixed hole is a guess. ${unsure.join(" ")} Trespa and Fundermax put it nearest the middle of the board.`, [k]);
    }
  }
  if (Math.max(t.width, t.height) > LONG && ranked.every((r) => Math.max(r.of.width, r.of.height) <= LONG)) doubt(`It is longer than ${isImperial(units) ? "9'" : say(LONG)}, and the source is not. Fundermax asks for wider sliding holes on such boards, ${isImperial(units) ? '3/8" instead of 5/16"' : "9.5 mm instead of 8"}. The holes here have the size of the source.`);
  return { holes, xs, ys, doubts, unlikeSides };
}

/** 2" + 2 @ 30" + 2": a row of lines from one edge to the other. */
export function rowText(v: number[], size: number, units: UnitSystem): string {
  const t = (n: number) => sizeText(n, units);
  const runs: { size: string; n: number }[] = [];
  for (const s of steps(v)) {
    const last = runs.at(-1);
    if (last && last.size === t(s)) last.n++;
    else runs.push({ size: t(s), n: 1 });
  }
  return [t(v[0]), ...runs.map((r) => (r.n > 1 ? `${r.n} @ ${r.size}` : r.size)), t(size - v.at(-1)!)].join(" + ");
}
