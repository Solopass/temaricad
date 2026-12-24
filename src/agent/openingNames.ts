// Doors and windows of panel layouts by the name on the drawing: "W1", or "north/W1" when two walls have one. They are
// part of their layout and not shapes of their own, so ids can't stand for them.
import type { BBox, CadDocument, Entity, Id } from "../kernel/types";
import { type PanelOpening, isDoor } from "../kernel/panels";
import { apply } from "../kernel/transform";
import { panelsOf } from "../state/panels";
import { hiddenLayers } from "../state/revisionMarks";
import { boxOf } from "../state/sheetIndex";
import { fail, idsFor, round, store } from "./common";

interface Named {
  /** The layout it is in, as the agent calls it, and the shape that carries it. */
  wall: string;
  carrier: Entity;
  o: PanelOpening;
}
const q = (s: string) => JSON.stringify(s);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const full = (n: Named) => `${n.wall}/${n.o.name}`;
const kind = (n: Named) => (isDoor(n.o) ? "door" : "window");

/** Every named opening that can be seen. */
function namedOpenings(doc: CadDocument): Named[] {
  const hidden = hiddenLayers(doc);
  const carriers = doc.entities.flatMap((e) => (e.kind === "polyline" && e.panels && !e.bufferOf && !hidden.has(e.layerId) ? [{ e, name: e.tags?.[0] ?? e.id, openings: e.panels.openings ?? [] }] : []));
  return carriers.flatMap(({ e, name, openings }) => {
    const wall = carriers.filter((c) => same(c.name, name)).length > 1 ? e.id : name;
    return openings.flatMap((o) => (o.name ? [{ wall, carrier: e, o }] : []));
  });
}

/** Where it stands in the drawing. */
function placeOf(doc: CadDocument, n: Named): BBox {
  const found = panelsOf(doc, n.carrier);
  if (!found || found === "changed") return fail(`${q(full(n))} is on a panel layout that was changed by hand, so its place isn't known. Give box, two opposite corners, instead.`);
  const { x, y, width, height } = n.o;
  const pts = [[x, y], [x + width, y], [x + width, y + height], [x, y + height]].map(([a, b]) => apply(found.place, { x: a, y: b }));
  return around(pts.map((p) => ({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y })));
}
const around = (list: BBox[]): BBox => ({ minX: Math.min(...list.map((b) => b.minX)), minY: Math.min(...list.map((b) => b.minY)), maxX: Math.max(...list.map((b) => b.maxX)), maxY: Math.max(...list.map((b) => b.maxY)) });

/** The shapes or the one opening that `ref` stands for. Says what there is when it fits more than one thing, or none. */
function meant(doc: CadDocument, ref: string): Id[] | Named {
  if (doc.entities.some((e) => e.id === ref || e.groups?.includes(ref))) return [ref];
  const all = namedOpenings(doc);
  const objects = idsFor(ref).filter((id) => id !== ref);
  const byWall = (n: Named) => same(full(n), ref) || (same(ref.slice(-n.o.name!.length - 1), `/${n.o.name}`) && idsFor(ref.slice(0, -n.o.name!.length - 1)).includes(n.carrier.id));
  const exact = all.filter((n) => n.o.name === ref);
  const hits = exact.length ? exact : all.filter((n) => same(n.o.name!, ref) || byWall(n));
  if (!hits.length) {
    if (objects.length || !all.length) return objects.length ? objects : [ref];
    return fail(`Nothing in the drawing is called ${q(ref)}. The doors and windows on panel layouts are ${all.slice(0, 40).map((n) => q(full(n))).join(", ")}${all.length > 40 ? " and more" : ""}.`);
  }
  if (hits.length === 1 && !objects.length) return hits[0];
  const names = hits.map(full);
  const each = hits.slice(0, 20).map((n) => {
    // Two on one wall with the same name: only their place tells them apart.
    if (names.filter((x) => x === full(n)).length < 2) return `${q(full(n))} (${kind(n)})`;
    const b = placeOf(doc, n);
    return `the ${kind(n)} at {"box": [{"x": ${round(b.minX)}, "y": ${round(b.minY)}}, {"x": ${round(b.maxX)}, "y": ${round(b.maxY)}}]}`;
  });
  if (objects.length) each.push(`the shape${objects.length > 1 ? "s" : ""} with the id${objects.length > 1 ? "s" : ""} ${objects.slice(0, 10).join(", ")}${objects.length > 10 ? " ..." : ""}`);
  return fail(`${q(ref)} fits more than one thing: ${each.join(", ")}. Nothing was marked. Say which one is meant, and ask the user if the task doesn't tell.`);
}

/** What the names and ids stand for: shapes only, or, when a door or window is among them, the box around all of it. */
export function placesNamed(refs: string[]): { ids: Id[] } | { box: BBox; openings: string[] } {
  const { doc, index } = store();
  const found = refs.map((ref) => meant(doc, ref));
  const ids = [...new Set(found.flatMap((f) => (Array.isArray(f) ? f : [])))];
  const openings = found.flatMap((f) => (Array.isArray(f) ? [] : [f]));
  if (!openings.length) return { ids };
  const missing = ids.find((id) => !doc.entities.some((e) => e.id === id || e.groups?.includes(id)));
  if (missing !== undefined) fail(`Nothing in the drawing is called ${q(missing)}.`);
  const shapes = ids.length ? boxOf(doc, index.ctx, ids) : null;
  return { box: around([...openings.map((n) => placeOf(doc, n)), ...(shapes ? [shapes] : [])]), openings: openings.map((n) => `${kind(n)} ${full(n)}`) };
}
