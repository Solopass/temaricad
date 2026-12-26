// Titles under the views of a drawing set, and the marks that point to them: section, elevation and detail marks with
// the number of the view over the number of its sheet, and gridlines. The marks and the scale in a title follow by
// themselves when a view gets another number, moves to another sheet, or a sheet is renumbered.
import { translateEntity } from "../kernel/edit";
import { MARK_TAGS, VIEW_TITLE } from "../kernel/openingTags";
import { type PrimContext, entityBBox, unionBox } from "../kernel/prims";
import { textWidth } from "../kernel/textMetrics";
import type { BBox, CadDocument, Entity, Id, Layer, PaperViewport, StyleRef, TextEntity, ViewText } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import type { Op } from "./ops";
import { scaleWords, sheetNumber } from "./titleBlock";

const BLANK = "-";
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const groupOf = (e: Entity) => e.groups?.at(-1);
const isViewText = (e: Entity): e is TextEntity & { view: ViewText } => e.kind === "text" && !!e.view && !e.bufferOf;

export interface ViewTitle {
  group: Id;
  number: string;
  name: string;
  layerId: Id;
  at: Vec2;
}

export function viewTitles(doc: Pick<CadDocument, "entities">): ViewTitle[] {
  const out = new Map<Id, ViewTitle>();
  for (const e of doc.entities) {
    const group = isViewText(e) && e.view.of === undefined ? groupOf(e) : undefined;
    if (!group || !isViewText(e)) continue;
    const t = out.get(group) ?? { group, number: "", name: "", layerId: e.layerId, at: e.position };
    if (e.view.part === "number") Object.assign(t, { number: e.text.trim(), at: e.position, layerId: e.layerId });
    if (e.view.part === "name") t.name = e.text.trim();
    out.set(group, t);
  }
  return [...out.values()];
}

/** The window that shows this place on this layer, closest up, with its sheet. */
function windowOf(doc: CadDocument, layerId: Id, p: Vec2) {
  const shows = (v: PaperViewport) => !v.layerOverrides?.[layerId]?.frozen && Math.abs(p.x - v.cx) <= (v.w * v.scale) / 2 && Math.abs(p.y - v.cy) <= (v.h * v.scale) / 2;
  return (doc.layouts ?? []).flatMap((layout) => layout.viewports.filter(shows).map((window) => ({ layout, window }))).sort((a, b) => a.window.scale - b.window.scale)[0];
}
export const sheetOfTitle = (doc: CadDocument, t: ViewTitle): string | undefined => {
  const w = windowOf(doc, t.layerId, t.at);
  return w && sheetNumber(doc, w.layout);
};
const scaleOf = (doc: CadDocument, layerId: Id, at: Vec2) => windowOf(doc, layerId, at)?.window.scale ?? doc.layers.find((l) => l.id === layerId)?.scale ?? 1;
export const scaleLine = (doc: CadDocument, layerId: Id, at: Vec2) => `SCALE: ${scaleWords(doc, scaleOf(doc, layerId, at))}`;

/** A title moved with everything that belongs to it. */
export function moveTitle(doc: Pick<CadDocument, "entities">, group: Id, by: Vec2): Op[] {
  if (Math.hypot(by.x, by.y) < 0.5) return [];
  return doc.entities.flatMap((e): Op[] => (groupOf(e) === group ? [{ op: "replace", before: e, after: translateEntity(e, by) }] : []));
}
/** A view that is drawn again and now reaches further down, or less far, takes the title below it along. */
export function titleFollows(doc: Pick<CadDocument, "entities">, ctx: PrimContext | undefined, was: Entity[], now: Entity[], k: number, group?: Id): Op[] {
  const boxOf = (list: Entity[]) => list.map((e) => entityBBox(e, ctx)).filter((b): b is BBox => !!b).reduce<BBox | null>((a, b) => (a ? unionBox(a, b) : b), null);
  const [a, b] = [boxOf(was), boxOf(now)];
  if (!a || !b) return [];
  const below = (t: ViewTitle) => t.at.x > a.minX - 10 * k && t.at.x < a.maxX && t.at.y < a.minY && t.at.y > a.minY - 30 * k;
  const title = group ?? viewTitles(doc).filter(below).sort((p, q) => q.at.y - p.at.y || p.at.x - q.at.x)[0]?.group;
  return title ? moveTitle(doc, title, { x: 0, y: b.minY - a.minY }) : [];
}

/** The title that is meant: its group, else its name, else its number when only one has it. */
export function findTitle(titles: ViewTitle[], of: string): ViewTitle | undefined {
  const own = titles.find((t) => t.group === of);
  if (own) return own;
  for (const key of ["name", "number"] as const) {
    const hits = titles.filter((t) => same(t[key], of));
    if (hits.length === 1) return hits[0];
  }
  return undefined;
}

/** What the words of titles and marks should say in this drawing, for those that say something else. */
export function viewTextChanges(doc: CadDocument): [TextEntity, TextEntity][] {
  const words = doc.entities.filter(isViewText);
  if (!words.length) return [];
  const titles = viewTitles(doc);
  const sheets = new Map<Id, string>();
  const sheetFor = (t: ViewTitle) => {
    if (!sheets.has(t.group)) sheets.set(t.group, sheetOfTitle(doc, t) ?? BLANK);
    return sheets.get(t.group)!;
  };
  return words.flatMap((e): [TextEntity, TextEntity][] => {
    const { part, of } = e.view;
    let next: TextEntity = e;
    if (of === undefined) {
      if (part === "scale") {
        const t = titles.find((x) => x.group === groupOf(e));
        next = { ...e, text: scaleLine(doc, e.layerId, t?.at ?? e.position) };
      }
      if (part === "number") next = squeezed(e, TITLE_NO_ROOM);
    } else {
      const t = findTitle(titles, of);
      // A title that was deleted leaves its marks as they were; check tells about them.
      if (!t) return [];
      next = squeezed({ ...e, text: part === "sheet" ? sheetFor(t) : t.number, view: { part, of: t.group } }, part === "sheet" ? SHEET_ROOM : NUMBER_ROOM);
    }
    return next.text === e.text && next.view?.of === e.view.of && next.widthFactor === e.widthFactor ? [] : [[e, next]];
  });
}

/** After a step that may have changed a title, a mark or a sheet: the words that follow. */
export function viewTextOps(doc: CadDocument, done: Op[]): Op[] {
  const touches = done.some((o) => {
    if (o.op === "docProps") return "layouts" in o.after || "titleBlock" in o.after || "units" in o.after;
    if (o.op === "layer") return true;
    if (o.op === "replace") return isViewText(o.before) || isViewText(o.after);
    return (o.op === "add" || o.op === "remove") && isViewText(o.entity);
  });
  return touches ? viewTextChanges(doc).map(([before, after]) => ({ op: "replace", before, after })) : [];
}

/** Marks whose view is gone or doesn't exist yet, and views that no sheet shows while the drawing has sheets. */
export function lostMarks(doc: CadDocument): { ids: Id[]; message: string }[] {
  const titles = viewTitles(doc);
  const lost = new Map<string, { ids: Id[]; of: string }>();
  for (const e of doc.entities) {
    if (!isViewText(e) || e.view.of === undefined || findTitle(titles, e.view.of)) continue;
    const key = groupOf(e) ?? e.id;
    const m = lost.get(key) ?? { ids: [], of: e.view.of };
    m.ids.push(e.id);
    lost.set(key, m);
  }
  const words = (of: string) => {
    const several = titles.filter((t) => same(t.name, of) || same(t.number, of)).length > 1;
    return several ? `Several views are called "${of}", so this mark can't tell which one it means` : /^g[a-z0-9]{8,}$/i.test(of) ? "This mark points to a view that is gone" : `This mark points to "${of}", and no view has that name or number yet`;
  };
  return [...lost.values()].map((m) => ({ ids: m.ids, message: `${words(m.of)}. Draw that view's title, or delete the mark.` }));
}

// Drawing them. Sizes are paper mm, as on the sample sheets of the US National CAD Standard: 11 mm (7/16") circles.
export const MARK_R = 5.5;
export const SMALL_R = 4.5;
const NUMBER_H = 3;
const SHEET_H = 2.1;
const NAME_H = 4.5;
const TITLE_NO_H = 4;
const SCALE_H = 2.5;
/** How far the point of the arrow stands from the middle, in radii. */
const ARROW = 1.42;

/** What fits across a circle, in heights of the letters that stand there. */
const TITLE_NO_ROOM = 2.3;
const NUMBER_ROOM = 2.7;
const SHEET_ROOM = 3.7;
/** Letters narrow enough for the circle they stand in. */
function squeezed(e: TextEntity, room: number): TextEntity {
  const { widthFactor: _old, ...rest } = e;
  const wide = textWidth(e.text, 1, { bold: e.style?.bold });
  return wide > room ? { ...rest, widthFactor: Math.round((room / wide) * 1000) / 1000 } : rest;
}

export const LOOKS = { up: { x: 0, y: 1 }, down: { x: 0, y: -1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } } as const;
export type Look = keyof typeof LOOKS;

interface Make {
  layer: Layer;
  newId: (prefix?: string) => Id;
  color?: string;
}

/** Draws in paper mm around a point, on the scale of the layer. */
function pen(make: Make, group: Id, tag: string) {
  const k = make.layer.scale || 1;
  const base = () => ({ id: make.newId(), layerId: make.layer.id, groups: [group], tags: [tag] });
  const style = (s: StyleRef): StyleRef => ({ ...(make.color ? { color: make.color } : {}), ...s });
  return {
    k,
    line: (points: Vec2[], s: StyleRef, closed = false): Entity => ({ ...base(), kind: "polyline", points, closed, style: style(s) }),
    circle: (center: Vec2, r: number, s: StyleRef): Entity => ({ ...base(), kind: "circle", center, r: r * k, style: style(s) }),
    text: (text: string, position: Vec2, height: number, align: TextEntity["align"], view?: ViewText, bold = true): TextEntity => ({ ...base(), kind: "text", text, position, height, rotation: 0, align, ...(bold || make.color ? { style: { ...(make.color ? { color: make.color } : {}), ...(bold ? { bold: true as const } : {}) } } : {}), ...(view ? { view } : {}) }),
  };
}

export interface TitleSpec {
  number: string;
  name: string;
  /** Left end of the title. */
  at: Vec2;
  /** Words in place of the scale, such as NOT TO SCALE; empty for none. */
  scale?: string;
}

export function titleShapes(doc: CadDocument, t: TitleSpec, make: Make): { group: Id; shapes: Entity[]; width: number } {
  const group = make.newId("g");
  const d = pen(make, group, VIEW_TITLE);
  const p = (x: number, y: number): Vec2 => ({ x: t.at.x + x * d.k, y: t.at.y + y * d.k });
  const from = 2 * MARK_R;
  const width = Math.max(50, textWidth(t.name, NAME_H, { bold: true }) + 6);
  const shapes: Entity[] = [
    d.circle(p(MARK_R, 0), MARK_R, { penWeight: 0.35 }),
    squeezed(d.text(t.number, p(MARK_R, -TITLE_NO_H * 0.36), TITLE_NO_H, "center", { part: "number" }), TITLE_NO_ROOM),
    d.line([p(from, 0), p(from + width, 0)], { penWeight: 0.5 }),
    d.text(t.name, p(from + 2, 1.6), NAME_H, "left", { part: "name" }),
    ...(t.scale === "" ? [] : [d.text(t.scale ?? scaleLine(doc, make.layer.id, p(MARK_R, 0)), p(from + 2, -4.2), SCALE_H, "left", t.scale === undefined ? { part: "scale" } : undefined, false)]),
  ];
  return { group, shapes, width: from + width };
}

/** A circle with the number of a view over that of its sheet, and an arrow the way it looks. */
function bubble(d: ReturnType<typeof pen>, at: Vec2, of: string, look: Vec2 | null, r: number): Entity[] {
  const R = r * d.k;
  const q = ARROW * R;
  const small = r / MARK_R;
  // Until there is such a view the mark shows the number that was asked for, if it was one.
  const word = (part: "number" | "sheet", h: number, y: number) => d.text(part === "number" && of.length <= 4 ? of : BLANK, { x: at.x, y: at.y + y * small * d.k }, h * Math.max(small, 0.9), "center", { part, of }, part === "number");
  return [
    ...(look ? [d.line([{ x: at.x + look.x * q, y: at.y + look.y * q }, { x: at.x - look.y * q, y: at.y + look.x * q }, { x: at.x + look.y * q, y: at.y - look.x * q }], { fill: "solid", penWeight: 0.18 }, true)] : []),
    d.circle(at, r, { fill: "solid", fillColor: "#ffffff", penWeight: 0.35 }),
    d.line([{ x: at.x - R, y: at.y }, { x: at.x + R, y: at.y }], { penWeight: 0.25 }),
    word("number", NUMBER_H, 1.1),
    word("sheet", SHEET_H, -3.3),
  ];
}

export type MarkSpec = { of: string } & (
  | { kind: "section"; from: Vec2; to: Vec2; look: Look; whole?: boolean }
  | { kind: "elevation"; at: Vec2; look: Look; small?: boolean }
  | { kind: "detail"; at: Vec2; around?: BBox; round?: { center: Vec2; r: number } }
);

export function markShapes(m: MarkSpec, make: Make): { group: Id; shapes: Entity[] } {
  const group = make.newId("g");
  const d = pen(make, group, MARK_TAGS[m.kind]);
  if (m.kind === "elevation") return { group, shapes: bubble(d, m.at, m.of, LOOKS[m.look], m.small ? SMALL_R : MARK_R) };
  if (m.kind === "section") {
    const long = Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y);
    const u = { x: (m.to.x - m.from.x) / long, y: (m.to.y - m.from.y) / long };
    // Square to the line, on the side it was told to look.
    const want = LOOKS[m.look];
    const side = { x: -u.y, y: u.x };
    const turn = side.x * want.x + side.y * want.y;
    const look = turn >= 0 ? side : { x: -side.x, y: -side.y };
    const along = (p: Vec2, by: number) => ({ x: p.x + u.x * by * d.k, y: p.y + u.y * by * d.k });
    const pieces: [Vec2, Vec2][] = m.whole || long < 40 * d.k ? [[m.from, m.to]] : [[m.from, along(m.from, 14)], [along(m.to, -14), m.to]];
    return {
      group,
      shapes: [...pieces.map((p) => d.line(p, { penWeight: 0.5, dash: "dashdot" })), ...bubble(d, along(m.from, -MARK_R), m.of, look, MARK_R), ...bubble(d, along(m.to, MARK_R), m.of, look, MARK_R)],
    };
  }
  const shapes: Entity[] = [];
  let edge: Vec2 | undefined;
  if (m.round) {
    const { center, r } = m.round;
    shapes.push(d.circle(center, r / d.k, { penWeight: 0.25, dash: "dashed" }));
    const l = Math.hypot(m.at.x - center.x, m.at.y - center.y);
    if (l > r) edge = { x: center.x + ((m.at.x - center.x) * r) / l, y: center.y + ((m.at.y - center.y) * r) / l };
  } else if (m.around) {
    const b = m.around;
    shapes.push({ ...(d.line([], { penWeight: 0.25, dash: "dashed" }, true) as Extract<Entity, { kind: "polyline" }>), points: [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY }] });
    edge = { x: Math.min(b.maxX, Math.max(b.minX, m.at.x)), y: Math.min(b.maxY, Math.max(b.minY, m.at.y)) };
  }
  if (edge) {
    const l = Math.hypot(edge.x - m.at.x, edge.y - m.at.y);
    if (l > SMALL_R * d.k) shapes.push(d.line([edge, { x: m.at.x + ((edge.x - m.at.x) * SMALL_R * d.k) / l, y: m.at.y + ((edge.y - m.at.y) * SMALL_R * d.k) / l }], { penWeight: 0.18 }));
  }
  return { group, shapes: [...shapes, ...bubble(d, m.at, m.of, null, SMALL_R)] };
}

export interface GridSpec {
  /** Places of the upright lines (x) and the level ones (y), with their labels. */
  x: { at: number; label: string }[];
  y: { at: number; label: string }[];
  /** What the lines run across. */
  box: BBox;
  /** Whether the lines go through the drawing, or only stand at its edge. */
  whole: boolean;
  /** Paper mm between the drawing and the circles. */
  gap: number;
}

/** Upright lines carry their circles above the plan, level ones at its left. */
export function gridShapes(g: GridSpec, make: Make): { group: Id; shapes: Entity[] } {
  const group = make.newId("g");
  const d = pen(make, group, MARK_TAGS.grid);
  const far = g.gap * d.k;
  const stub = Math.min(6 * d.k, far / 2);
  const one = (label: string, end: Vec2, start: Vec2, out: Vec2): Entity[] => {
    const at = { x: end.x + out.x * MARK_R * d.k, y: end.y + out.y * MARK_R * d.k };
    const word = d.text(label, { x: at.x, y: at.y - NAME_H * 0.36 * 0.9 * d.k }, NAME_H * 0.9, "center");
    return [d.line([start, end], { penWeight: 0.18, dash: "center" }), d.circle(at, MARK_R, { fill: "solid", fillColor: "#ffffff", penWeight: 0.35 }), squeezed(word, TITLE_NO_ROOM)];
  };
  const shapes = [
    ...g.x.flatMap(({ at, label }) => one(label, { x: at, y: g.box.maxY + far }, { x: at, y: g.whole ? g.box.minY - stub : g.box.maxY + stub }, { x: 0, y: 1 })),
    ...g.y.flatMap(({ at, label }) => one(label, { x: g.box.minX - far, y: at }, { x: g.whole ? g.box.maxX + stub : g.box.minX - stub, y: at }, { x: -1, y: 0 })),
  ];
  return { group, shapes };
}

/** 1, 2, 3, or A, B, C without I and O, which read as 1 and 0; after Z comes AA. */
export function gridLabels(n: number, kind: "numbers" | "letters", first?: string): string[] {
  const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  if (kind === "numbers") return Array.from({ length: n }, (_, i) => String((first ? Number(first) : 1) + i));
  const start = first ? LETTERS.indexOf(first.toUpperCase()) : 0;
  return Array.from({ length: n }, (_, i) => {
    const at = start + i;
    return at < LETTERS.length ? LETTERS[at] : LETTERS[Math.floor(at / LETTERS.length) - 1] + LETTERS[at % LETTERS.length];
  });
}

/** The next free number among the views on the same sheet, or, off the sheets, on the same layer. */
export function nextNumber(doc: CadDocument, layerId: Id, at: Vec2): string {
  const sheet = (l: Id, p: Vec2) => windowOf(doc, l, p)?.layout.id ?? `layer ${l}`;
  const here = sheet(layerId, at);
  const used = new Set(viewTitles(doc).filter((t) => sheet(t.layerId, t.at) === here).map((t) => t.number));
  let n = 1;
  while (used.has(String(n))) n++;
  return String(n);
}
