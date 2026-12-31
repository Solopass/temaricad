// The profile around the panels of a cut list and what fastens them. The feet of edge follow from the sizes and are always
// told. Which edges get a profile, and where fasteners sit, only whoever gave the job knows: what is missing is named, and no
// number stands in for it. People order by these, so what is only assumed is said too.
import { SIDES, type Side } from "../kernel/cutFixes";
import { type PanelEdge, type PlacedBox, cornerPieces, edgesOf, placesOn, plainEdges, sharedSeams, sticksFor } from "../kernel/edgeParts";
import { lengthText } from "../kernel/readPanels";
import type { SheetUnits } from "../kernel/sheetDims";
import type { CutList, CutSize } from "./cutList";

/** Of one panel, mm and pieces. Null for what can't be counted yet. */
export interface SizeEdges {
  edge: number;
  profile: number | null;
  fasteners: number | null;
}
export interface EdgeCount {
  sizes: Map<string, SizeEdges>;
  /** All panels together. */
  edge: number;
  profile: number | null;
  fasteners: number | null;
  /** What of them runs along notches and slanted edges. */
  odd: SizeEdges;
  /** Outside and inside (notch) corner pieces across all panels. */
  corners: { outside: number; inside: number };
  /** Lengths of the profile to buy, when somebody said how long they are. */
  sticks: number | null;
  /** What nobody said about the fasteners yet, in words that follow "I still need to know". */
  missing: string[];
  notes: { edge: string; profile: string; fasteners: string };
}
type CountedPiece = Pick<CutList["pieces"][number], "id" | "out" | "shape"> & Partial<Pick<PlacedBox, "page" | "box" | "width" | "height">>;
type Counted = Pick<CutList, "units" | "hardware"> & { sizes: Pick<CutSize, "id" | "width" | "height" | "count" | "rect">[]; pieces: CountedPiece[] };

/** In feet, or in meters. */
export const inRun = (mm: number, units: SheetUnits) => mm / (units === "in" ? 304.8 : 1000);
export const runUnit = (units: SheetUnits) => (units === "in" ? "ft" : "m");
export const runText = (mm: number, units: SheetUnits) => `${inRun(mm, units).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${runUnit(units)}`;
/** What a saw takes, when lengths of a profile are counted. It is always told. */
const usualSaw = (units: SheetUnits) => (units === "in" ? 3.175 : 3);
const n = (k: number, one: string) => `${k.toLocaleString("en-US")} ${one}${k === 1 ? "" : "s"}`;
const joined = (all: string[]) => (all.length < 2 ? (all[0] ?? "") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`);
export const sidesText = (sides: Side[]) => (sides.length === SIDES.length ? "all edges" : `the ${joined(sides)} edge${sides.length > 1 ? "s" : ""}`);

const known = new WeakMap<object, EdgeCount>();
export function edgeCount(list: Counted): EdgeCount {
  const had = known.get(list);
  if (had) return had;
  const made = count(list);
  known.set(list, made);
  return made;
}
function count({ units, hardware: h, sizes, pieces }: Counted): EdgeCount {
  const say = (mm: number) => lengthText(mm, units);
  const run = (mm: number) => runText(mm, units);
  const on = Array.isArray(h.profile) ? h.profile : null;
  const skipOdd = h.noNotches === true;
  const missing = h.fasteners?.length === 0 ? [] : [...(h.fasteners ? [] : ["on which edges they sit"]), ...(h.spacing === undefined ? ["how far apart they are at most"] : []), ...(h.end === undefined ? ["how far the first one is from a corner"] : [])];
  const places = (e: PanelEdge) => (!skipOdd || !e.odd) && h.fasteners!.includes(e.side) ? placesOn(e.length, h.spacing!, h.end!) : 0;
  const of = (edges: PanelEdge[]): SizeEdges => ({
    edge: edges.reduce((s, e) => s + e.length, 0),
    profile: on && edges.reduce((s, e) => s + ((!skipOdd || !e.odd) && on.includes(e.side) ? e.length : 0), 0),
    fasteners: missing.length ? null : h.fasteners!.length ? edges.reduce((s, e) => s + places(e), 0) : 0,
  });
  const all = sizes.map((s) => ({ id: s.id, count: s.count, edges: s.rect ? plainEdges(s.width, s.height) : edgesOf(pieces.find((p) => !p.out && p.id === s.id)!.shape) }));
  const each = new Map(all.map((s) => [s.id, of(s.edges)]));
  const total = (part: (s: (typeof all)[number]) => SizeEdges): SizeEdges => {
    const sum = { edge: 0, profile: on && 0, fasteners: missing.length ? null : 0 } as SizeEdges;
    for (const s of all) for (const k of ["edge", "profile", "fasteners"] as const) if (sum[k] !== null) sum[k]! += part(s)[k]! * s.count;
    return sum;
  };
  const sum = total((s) => each.get(s.id)!);
  const odd = total((s) => of(s.edges.filter((e) => e.odd)));
  const placedPieces = pieces.filter((p): p is CountedPiece & PlacedBox => p.page !== undefined && p.box !== undefined && p.width !== undefined && p.height !== undefined);
  const shared = h.profile === "shared" && placedPieces.length > 0 ? sharedSeams(placedPieces) : null;
  const baseEdge = skipOdd ? sum.edge - odd.edge : sum.edge;
  const sharedProfile = shared ? Math.max(baseEdge / 2, baseEdge - shared.sharedMm) : null;
  const profileTotal = shared ? sharedProfile : sum.profile;
  const runs = (on?.length ? all.flatMap((s) => s.edges.filter((e) => (!skipOdd || !e.odd) && on.includes(e.side)).map((e) => ({ length: e.length, count: s.count }))) : []);
  // Shared: one piece for every edge, less what the panel beside it has a profile for already.
  const sharedRuns = () => {
    const rect = new Map(sizes.map((s) => [s.id, s.rect]));
    const mine = placedPieces.map((p) => (p.out ? [] : rect.get(p.id) ? plainEdges(p.width, p.height) : edgesOf(p.shape)));
    for (const q of shared!.seams) {
      let rest = q.length;
      for (const e of mine[q.of].filter((e) => (e.side === "left" || e.side === "right") === q.upright && (!skipOdd || !e.odd)).sort((a, b) => b.length - a.length)) {
        const k = Math.min(rest, e.length);
        e.length -= k;
        rest -= k;
        if (rest <= 0) break;
      }
    }
    return mine.flatMap((edges) => edges.filter((e) => (!skipOdd || !e.odd) && e.length > 0.5).map((e) => ({ length: e.length, count: 1 })));
  };
  // Without a place on a sheet for every panel, the joints are not all known.
  const placedAll = placedPieces.filter((p) => !p.out).length === sizes.reduce((k, s) => k + s.count, 0);
  const bars = h.stick === undefined ? null : on?.length ? sticksFor(runs, h.stick, usualSaw(units)) : shared && placedAll ? sticksFor(sharedRuns(), h.stick, usualSaw(units)) : null;
  const toBuy = bars ? `That takes ${n(bars.sticks, "length")} of ${say(h.stick!)}, with ${say(usualSaw(units))} for each saw cut (assumed) and no spares.${bars.joined ? ` ${n(bars.joined, "edge")} ${bars.joined === 1 ? "is" : "are"} longer than one length, so the profile has a joint there.` : ""}` : null;
  const noLengths = h.stick === undefined ? "Offcuts are not in it: nobody said how long the profiles are that you buy, so how many to order is still open." : "How many lengths to buy is NOT worked out, as the joints are not all known, so count that before ordering.";
  const also = (k: number, text: string) => (!skipOdd && k ? ` ${text}: check that this is meant.` : "");
  const oddNote = skipOdd ? " Notches and slanted edges are left out." : "";
  const profile =
    h.profile === undefined ? "NOT GIVEN, so none is counted."
    : h.profile === "shared"
      ? shared
        ? `${run(sharedProfile!)} with one profile in each joint, shared by two panels (${n(shared.joints, "shared joint")} counted once from the panel layout).${oddNote} ${toBuy ?? noLengths}`
        : `One in each joint, shared by two panels, as given. NOT COUNTED: it is less than the ${run(sum.edge)} of all edges and at least half of it. How many lengths to buy is NOT worked out either.`
      : !h.profile.length ? "None, as given."
      : `${run(sum.profile!)} on ${sidesText(h.profile)} of every panel, as given, measured along the visible face.${oddNote}${also(odd.profile!, `${run(odd.profile!)} of it runs along notches and slanted edges`)} ${
          toBuy ?? noLengths
        }`;
  const fasteners =
    missing.length ? `${h.fasteners || h.spacing !== undefined || h.end !== undefined ? "NOT COUNTED YET" : "NOT GIVEN, so none are counted"}. Still open: ${joined(missing)}.`
    : !h.fasteners!.length ? "None, as given."
    : `${sum.fasteners!.toLocaleString("en-US")} places on ${sidesText(h.fasteners!)} of every panel, at most ${say(h.spacing!)} apart and ${say(h.end!)} from the corners, as given.${oddNote}${also(odd.fasteners!, `${odd.fasteners!.toLocaleString("en-US")} of them ${odd.fasteners === 1 ? "is" : "are"} along notches and slanted edges`)} One place can take more than one part, such as a clip with two screws. No spares are in it.`;
  const corners = sizes.reduce((acc, s) => {
    const c = s.rect ? { outside: 4, inside: 0 } : cornerPieces(pieces.find((p) => !p.out && p.id === s.id)!.shape);
    return { outside: acc.outside + c.outside * s.count, inside: acc.inside + c.inside * s.count };
  }, { outside: 0, inside: 0 });
  const cornerNote = corners.inside ? `, ${n(corners.outside, "outside corner")} and ${n(corners.inside, "inside corner")}` : "";
  return { sizes: each, edge: sum.edge, profile: profileTotal, fasteners: sum.fasteners, odd, corners, sticks: bars?.sticks ?? null, missing, notes: { edge: `${run(sum.edge)} around all panels${odd.edge ? `, ${run(odd.edge)} of it along notches and slanted edges` : ""}${cornerNote}.`, profile, fasteners } };
}
/** The three lines about edges, as every list says them. */
export const edgeLines = (list: Counted) => { const { notes } = edgeCount(list); return [`Edges: ${notes.edge}`, `Profile: ${notes.profile}`, `Fasteners: ${notes.fasteners}`]; };
/** Headings of the columns that go with `edgeCells`. */
export const edgeHeads = (lists: Counted[], what: "each" | "total") => {
  const u = runUnit(lists[0].units);
  const open = (k: "profile" | "fasteners") => (lists.every((l) => edgeCount(l)[k] === null) ? ", not known yet" : "");
  return [`Edges, ${u} ${what}`, `Profile, ${u} ${what}${open("profile")}`, `Fasteners ${what}${open("fasteners")}`];
};
export function edgeCells(list: Counted, id: string, count = 1): (number | null)[] {
  const s = edgeCount(list).sizes.get(id)!;
  const run = (v: number | null) => (v === null ? null : +(inRun(v, list.units) * count).toFixed(2));
  return [run(s.edge), run(s.profile), s.fasteners === null ? null : s.fasteners * count];
}
