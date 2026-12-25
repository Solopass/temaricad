// The layers of a 3D wall as a model lists them, put right where only one thing can be meant: studs with their depth in
// "size", drywall made of bars or set in front of the studs, boards inside the layer before them.
import { placeParts, sideOf, type WallBuild } from "../kernel/wallBuild";
import type { ViewSpec } from "../kernel/solidViews";
import { type Args, fail } from "./common";

type Raw = Args & { name?: unknown; kind?: unknown };
const isLayer = (x: unknown): x is Raw => !!x && typeof x === "object" && !Array.isArray(x);
const text = (l: Raw) => `${String(l.name ?? "")} ${String(l.note ?? "")}`;
const q = (v: unknown) => JSON.stringify(v ?? "the layer");

/** Boards that finish a room: they belong on the inside of the studs. */
const INSIDE = /\b(drywall|dry wall|wallboard|plasterboard|sheetrock|gyp(sum)?( board| wall ?board)?|gwb|plaster|interior (finish|board|panel)s?)\b/i;
const OUTSIDE_BOARD = /sheathing|exterior|dens-?glass|dens-?deck/i;
const isInside = (l: Raw) => INSIDE.test(text(l)) && !OUTSIDE_BOARD.test(text(l));
/** Whole boards and sheets, which are never bars. */
const BOARD = /\b(drywall|wallboard|plasterboard|sheetrock|gyp(sum)?|gwb|plaster|sheathing|plywood|osb|membrane|barrier|house ?wrap|insulation|mineral wool|rock ?wool)\b/i;
const FILLS = /insulation|wool|batt|foam|fill/i;
/** What stands on the outside of a wall. */
const isCladding = (l: Raw) => l.kind === "panels" || l.kind === "ribs" || /\b(siding|cladding|brick|rainscreen)\b/i.test(text(l));

/** Framing narrower than this, seen from the front, is usual; a larger "size" was meant as the depth. */
const WIDE_BAR = 60;
const SHEET_FIELDS = ["kind", "name", "thickness", "material", "color", "grain", "note", "cut", "layer", "before", "after"];

/** `first`: these are all layers of a new wall. The notes say what was changed. */
export function readyLayers(raw: unknown[], first: boolean, notes: string[]): unknown[] {
  const out = raw.map((x, i) => {
    if (!isLayer(x)) return x;
    let l: Raw = { ...x };
    if (first && i === 0) delete l.within;
    if (l.kind === "bars" && BOARD.test(String(l.name ?? "")) && !/stud|girt|channel|furring|strap|batten/i.test(String(l.name))) {
      l = Object.fromEntries(Object.entries(l).filter(([k]) => SHEET_FIELDS.includes(k)));
      l.kind = "sheet";
      notes.push(`${q(l.name)} is a board, so it was drawn as one sheet and not as bars.`);
    }
    if (l.within === true && l.thickness !== undefined && (l.kind === "sheet" || l.kind === "panels" || l.kind === "ribs") && !FILLS.test(text(l)) && l.material !== "rockwool") {
      delete l.within;
      notes.push(`${q(l.name)} is a layer of its own: within is only for pieces in the depth of another layer, such as girts in insulation.`);
    } else if (first && l.within === true && l.thickness !== undefined && l.kind === "sheet" && isLayer(raw[i - 1]) && (raw[i - 1] as Raw).kind !== "bars") delete l.within;
    if (l.kind === "sheet" && l.color === undefined && isInside(l) && (l.material === undefined || l.material === "membrane" || l.material === "sheathing")) {
      delete l.material;
      l.color = "#e6e4de";
    }
    if (l.kind === "bars" && l.thickness === undefined && l.within !== true && typeof l.size === "number" && l.size > WIDE_BAR) {
      l.thickness = l.size;
      delete l.size;
    }
    return l;
  });
  // From the inside to the outside: turned round, unless something sits within another layer.
  const all = out.filter(isLayer);
  if (first && all.length > 2 && all.length === out.length && isInside(all[0]) && isCladding(all[all.length - 1]) && !all.some((l) => l.within)) {
    notes.push("The layers were listed from the inside to the outside. They go from outside to inside, so they were turned round.");
    return out.reverse();
  }
  return out;
}

/** Where new layers go in a wall that is there: `before` as a place in the list, or left out for the inside. */
export function placedLayers(add: unknown[], old: { name?: string; kind: string; within?: boolean }[], notes: string[]): unknown[] {
  const lastBars = old.reduce((n, l, i) => (l.kind === "bars" && !l.within ? i : n), -1);
  return add.map((x) => {
    if (!isLayer(x)) return x;
    const { after, before, ...l } = x;
    if (l.name !== undefined && old.some((o) => o.name === l.name)) fail(`This wall has a layer ${q(l.name)} already. To change it use change: [{"layer": ${q(l.name)}, ...what changes}]; to move it, remove it in one call and add it in the next.`);
    const at = (v: unknown) => (typeof v === "string" ? old.findIndex((o) => o.name === v) : typeof v === "number" ? v : NaN);
    let place: unknown = before;
    if (before === undefined && after !== undefined) place = at(after) >= 0 && at(after) < old.length ? at(after) + 1 : after;
    if (typeof place === "number" && (place < 0 || place >= old.length)) place = undefined;
    const spot = place === undefined ? old.length : at(place);
    if (lastBars >= 0 && spot <= lastBars && spot > 0 && isInside(l)) {
      place = undefined;
      notes.push(`${q(l.name)} went on the inside, behind ${q(old[lastBars].name ?? "the studs")}. In front of the studs it would be outside.`);
    } else if (isCladding(l) && spot > 0 && old.slice(0, spot).every((o) => o.kind === "gap")) {
      place = 0;
      notes.push(`${q(l.name)} went on the outside, in front of the air gap.`);
    }
    return { ...l, ...(place === undefined ? {} : { before: place }) };
  });
}

/** Studs that are renamed to drywall leave the wall without studs. */
export function refuseTurned(change: unknown, old: { name?: string; kind: string }[]) {
  if (!Array.isArray(change)) return;
  for (const c of change) {
    if (!isLayer(c) || typeof c.name !== "string") continue;
    const was = old[typeof c.layer === "number" ? c.layer : old.findIndex((l) => l.name === c.layer)];
    if (was?.kind === "bars" && c.name !== was.name && BOARD.test(c.name)) fail(`Nothing was changed: this would turn the layer ${q(was.name)} into ${q(c.name)}, and the wall would lose it. To add a layer use add, such as "add": [{"kind": "sheet", "name": ${q(c.name)}, "thickness": "5/8 in"}], which puts it on the inside.`);
  }
}

/** Layers with cuts of their own because of which a layer behind can't be seen. They step back by themselves without cuts. */
export function hidingCuts(wall: WallBuild, view: ViewSpec): number[] {
  const side = sideOf(view);
  const places = placeParts(wall, side);
  const solid = wall.layers.map((l, i) => ({ l, i, p: places[i] })).filter(({ l }) => l.kind !== "gap" && !l.within);
  const covered = solid.some(({ p, i }) => solid.some((f) => f.i < i && ["sheet", "panels", "ribs"].includes(f.l.kind) && f.p.z1 >= p.z1 - 1 && (side === "right" ? f.p.x1 >= p.x1 - 1 : f.p.x0 <= p.x0 + 1)));
  return covered ? wall.layers.flatMap((l, i) => (l.cut ? [i] : [])) : [];
}

/** The order of a wall in words, which a model can compare with the task. */
export const orderOf = (layers: { name?: string }[]) => `Outside to inside: ${layers.map((l) => l.name ?? "a layer").join(", ")}.`;
