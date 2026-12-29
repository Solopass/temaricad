// A whole page of a PDF as objects of the drawing: lines, shapes, circles, arcs and texts at true size, sorted into layers.
// The layers are the PDF's own where it has them, else they go by what a thing is and how it is drawn.
import { arcEnd } from "../io/pdfLines";
import { pageScale } from "./cutList";
import { readDims, joinTexts, unitsOf } from "../kernel/sheetDims";
import { type PrimContext, entityBBox, textCorners } from "../kernel/prims";
import { POINT_MM, type SheetPage, type SheetText } from "../kernel/sheetPage";
import type { CadDocument, Entity, Id, Layer, StyleRef, TextEntity } from "../kernel/types";
import { type Underlay, printedAt, underlayBox } from "../kernel/underlay";
import { centerOf } from "../kernel/underlayLines";
import { TAU, type Vec2, cross, dist, dot, sub } from "../kernel/vec";
import { PEN_WEIGHTS } from "./attributes";
import type { Op } from "./ops";

/** Arrange ▸ Import PDF as Drawing. */
export const openPdfImport = () => void window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "pdfImport.open" }));

export const PDF_TAG = "from PDF";
/** Kinds of layers beyond this go together. */
const MOST_LAYERS = 15;

export class ImportProblem extends Error {}

export interface ImportOptions {
  /** The scale the page was printed at. */
  scale?: number;
  /** Scales written on it. */
  named?: number[];
  /** Only these layers. */
  only?: string[];
  /** Take away what was imported into this place before. */
  replace?: boolean;
  /** The page lies behind the drawing: the objects go on top of it. */
  onUnder?: boolean;
}
export interface Imported {
  ops: Op[];
  scale: number;
  /** All layers of the page with how many objects each would get, the chosen ones or not. */
  layers: { name: string; count: number; chosen: boolean }[];
  created: number;
  removed: number;
  /** What was left out. */
  notes: string[];
}

/** An object before it has a layer and an id. */
type Draft = { layer: string; named: boolean; color: string; make(id: Id, layerId: Id, style: StyleRef): Entity; weight?: number; dashed?: boolean; fill?: string | null };

const n = (v: number, by = 100) => Math.round(v * by);
const white = (c: string | null) => c === "#ffffff";
const solid = (c: string | null): c is string => c !== null && c !== "pattern";
const colorName = (c: string) => ({ "#000000": "black", "#ff0000": "red", "#0000ff": "blue", "#00ff00": "green", "#808080": "gray" })[c] ?? c;
const penOf = (points: number) => PEN_WEIGHTS.reduce((a, b) => (Math.abs(b - points * POINT_MM) < Math.abs(a - points * POINT_MM) ? b : a));

/** The whole circle that all points lie on, going all the way round. */
function ring(pts: Vec2[]): { c: Vec2; r: number } | null {
  if (pts.length < 12) return null;
  const c = centerOf([pts[0], pts[Math.floor(pts.length / 3)], pts[Math.floor((2 * pts.length) / 3)]]);
  if (!c) return null;
  const r = dist(c, pts[0]);
  if (!(r > 0.05) || pts.some((p) => Math.abs(dist(c, p) - r) > Math.max(0.1, r * 3e-3))) return null;
  // Every step is short and turns the same way.
  let turned = 0;
  for (let i = 0; i < pts.length; i++) {
    const [a, b] = [sub(pts[i], c), sub(pts[(i + 1) % pts.length], c)];
    const t = Math.atan2(cross(a, b), dot(a, b));
    if (Math.abs(t) > 1) return null;
    turned += t;
  }
  return Math.abs(Math.abs(turned) - TAU) < 0.01 ? { c, r } : null;
}

/** Four square corners. */
function box(pts: Vec2[]): { c: Vec2; w: number; h: number; rotation: number } | null {
  if (pts.length !== 4) return null;
  for (let i = 0; i < 4; i++) {
    const [a, b] = [sub(pts[(i + 1) % 4], pts[i]), sub(pts[(i + 2) % 4], pts[(i + 1) % 4])];
    if (Math.abs(dot(a, b)) > 2e-3 * Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y)) return null;
  }
  const [a, b] = [sub(pts[1], pts[0]), sub(pts[2], pts[1])];
  let [w, h, rotation] = [Math.hypot(a.x, a.y), Math.hypot(b.x, b.y), Math.atan2(a.y, a.x)];
  // The same rectangle said with the least turn.
  rotation = ((rotation % Math.PI) + Math.PI) % Math.PI;
  if (rotation > Math.PI - 1e-4) rotation = 0;
  if (rotation >= Math.PI / 2 - 1e-4) [w, h, rotation] = [h, w, Math.max(0, rotation - Math.PI / 2)];
  return { c: { x: (pts[0].x + pts[2].x) / 2, y: (pts[0].y + pts[2].y) / 2 }, w, h, rotation };
}

/** Short pieces along a circle become arcs: corners and how far each side bulges. */
function arcs(pts: Vec2[]): { points: Vec2[]; bulges: number[] } {
  const points: Vec2[] = [];
  const bulges: number[] = [];
  for (let i = 0; i < pts.length; ) {
    const j = i + 1 < pts.length ? arcEnd(pts, i) : 0;
    points.push(pts[i]);
    if (!j) {
      bulges.push(0);
      i++;
      continue;
    }
    const third = Math.floor((j - i) / 3);
    const c = centerOf([pts[i], pts[i + third], pts[i + 2 * third]])!;
    const turn = (from: number, to: number) => {
      let swept = 0;
      for (let k = from; k < to; k++) {
        const [a, b] = [sub(pts[k], c), sub(pts[k + 1], c)];
        swept += Math.atan2(cross(a, b), dot(a, b));
      }
      return Math.tan(swept / 4);
    };
    // Nearly all the way round: two halves, so that no side is a whole circle.
    const mid = (i + j) >> 1;
    if (Math.abs(turn(i, j)) > 1) {
      bulges.push(turn(i, mid), turn(mid, j));
      points.push(pts[mid]);
    } else bulges.push(turn(i, j));
    i = j;
  }
  return { points, bulges };
}

/** Reads the page and says what to draw. Throws an ImportProblem. */
export function drawingFromPdf(doc: CadDocument, ctx: PrimContext, page: SheetPage, o: ImportOptions, newId: (kind?: string) => Id): Imported {
  if (!page.shapes.length && !page.dots.length) {
    throw new ImportProblem(page.pictured > 0.5 ? "This page is a picture, such as a scan. It has no lines to import. Trace over it instead: View > Picture or PDF Behind Drawing." : "There is nothing on this page to import.");
  }
  const texts = joinTexts(page.texts);
  const under: Underlay | undefined = o.onUnder ? doc.underlay : undefined;
  const units = unitsOf(texts);
  const scale = o.scale ?? (under?.paper ? printedAt(under) : undefined) ?? pageScale({ sheet: page, scales: o.named ?? [] }, texts, units).scale;
  if (scale === undefined) throw new ImportProblem("The scale of this page can't be told from its dimensions, and it names none or several. Give the scale it was printed at.");

  const printed: number = scale;
  const K = POINT_MM * printed;
  const origin = under ? { x: underlayBox(under).minX, y: underlayBox(under).maxY - page.height * K } : { x: 0, y: 0 };
  const at = (p: Vec2): Vec2 => ({ x: origin.x + p.x * K, y: origin.y + p.y * K });

  const drafts: Draft[] = [];
  const notes: string[] = [];
  const dims = readDims(page, texts, scale, units).dims;
  const onDim = (p: Vec2, q: Vec2) =>
    dims.some((d) => {
      const [a, c, b, e] = d.up ? [p.x, p.y, q.x, q.y] : [p.y, p.x, q.y, q.x];
      return Math.abs(a - d.at) < 0.5 && Math.abs(b - d.at) < 0.5 && Math.min(c, e) > d.a - 2 && Math.max(c, e) < d.b + 2;
    });
  const named = (x: { layer?: string }) => (x.layer ? { layer: x.layer, named: true } : null);
  const lineKind = (color: string, weight: number | undefined) => `Lines ${colorName(color)}${weight ? ` ${weight.toFixed(2)}` : ""}`;

  // Where earlier shapes are, to tell whether blank paper covers anything.
  const CELL = 12;
  const inked = new Set<string>();
  const cells = (pts: Vec2[], each: (key: string) => boolean | void): boolean => {
    const [xs, ys] = [pts.map((p) => p.x), pts.map((p) => p.y)];
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    for (let x = Math.floor(x0 / CELL); x <= Math.floor(x1 / CELL); x++)
      for (let y = Math.floor(y0 / CELL); y <= Math.floor(y1 / CELL); y++) if (each(`${x},${y}`)) return true;
    return false;
  };
  const ink = (pts: Vec2[]) => {
    for (let i = 0; i + 1 < pts.length; i++) cells([pts[i], pts[i + 1]], (k) => void inked.add(k));
  };

  const seen = new Set<string>();
  const twice = (key: string) => (seen.has(key) ? true : (seen.add(key), false));
  let patterns = 0;

  for (const s of page.shapes) {
    const flat = s.pts.map((p) => `${n(p.x)},${n(p.y)}`);
    const sorted = (flat[0] <= flat[flat.length - 1] ? flat : [...flat].reverse()).join(" ");
    if (twice(`${s.closed} ${s.fill} ${s.stroke} ${s.width ?? 0} ${sorted}`)) continue;
    const stroke = solid(s.stroke) ? s.stroke : s.stroke === "pattern" ? "#000000" : null;
    const fill = solid(s.fill) ? s.fill : null;
    if (s.fill === "pattern") patterns++;
    if (!stroke && !fill) continue;
    // White with no line: only blank paper, unless it hides something drawn before it.
    if (!stroke && white(fill)) {
      if (!s.closed && s.pts.length < 3) continue;
      if (!cells(s.pts, (k) => inked.has(k))) continue;
      const pts = s.pts.map(at);
      drafts.push({ layer: s.layer ?? "Fills", named: !!s.layer, color: "#ffffff", make: (id, layerId) => ({ id, kind: "polygon", layerId, points: pts, mask: {}, tags: [PDF_TAG] }) });
      continue;
    }
    ink(s.closed ? [...s.pts, s.pts[0]] : s.pts);
    const color = stroke ?? fill!;
    const weight = stroke && s.width ? penOf(s.width) : undefined;
    const two = s.pts.length === 2;
    const kind = named(s) ?? {
      layer: !stroke ? "Fills" : two && onDim(s.pts[0], s.pts[1]) ? "Dimensions" : lineKind(color, weight),
      named: false,
    };
    const extra = { ...kind, color, weight, dashed: s.dashed, fill: fill && stroke ? fill : null };
    const look = (st: StyleRef): StyleRef => ({ ...st, ...(fill ? { fill: "solid", ...(stroke && fill !== stroke ? { fillColor: fill } : {}), ...(stroke ? {} : { noOutline: true as const }) } : {}) });
    const style = (st: StyleRef) => (Object.keys(look(st)).length ? { style: look(st) } : {});
    if (two) {
      const [a, b] = [at(s.pts[0]), at(s.pts[1])];
      drafts.push({ ...extra, make: (id, layerId, st) => ({ id, kind: "line", layerId, a, b, tags: [PDF_TAG], ...style(st) }) });
      continue;
    }
    const round = s.closed && !s.cut ? ring(s.pts) : null;
    if (round) {
      drafts.push({ ...extra, make: (id, layerId, st) => ({ id, kind: "circle", layerId, center: at(round.c), r: round.r * K, tags: [PDF_TAG], ...style(st) }) });
      continue;
    }
    const square = s.closed ? box(s.pts) : null;
    if (square) {
      drafts.push({ ...extra, make: (id, layerId, st) => ({ id, kind: "rect", layerId, center: at(square.c), width: square.w * K, height: square.h * K, rotation: square.rotation, cornerRadius: 0, tags: [PDF_TAG], ...style(st) }) });
      continue;
    }
    const { points, bulges } = arcs(s.pts);
    // Nothing but one arc.
    if (!s.closed && points.length === 2 && bulges[0]) {
      const [p, q] = points;
      const c = centerOf([p, s.pts[s.pts.length >> 1], q])!;
      const angle = (v: Vec2) => Math.atan2(v.y - c.y, v.x - c.x);
      const [start, end] = bulges[0] > 0 ? [angle(p), angle(q)] : [angle(q), angle(p)];
      drafts.push({ ...extra, make: (id, layerId, st) => ({ id, kind: "arc", layerId, center: at(c), r: dist(c, p) * K, start, end, tags: [PDF_TAG], ...style(st) }) });
      continue;
    }
    const pts = points.map(at);
    const curved = bulges.some((b) => b);
    drafts.push({ ...extra, make: (id, layerId, st) => ({ id, kind: "polyline", layerId, points: pts, closed: s.closed, ...(curved ? { bulges } : {}), tags: [PDF_TAG], ...style(st) }) });
  }

  for (const d of page.dots) {
    const stroke = solid(d.stroke) ? d.stroke : null;
    const fill = solid(d.fill) && !white(d.fill) ? d.fill : null;
    if (!stroke && !fill) continue;
    if (twice(`o ${n(d.c.x)} ${n(d.c.y)} ${n(d.r)} ${stroke} ${fill}`)) continue;
    const color = stroke ?? fill!;
    const look: StyleRef = fill ? { fill: "solid", ...(stroke && fill !== stroke ? { fillColor: fill } : {}), ...(stroke ? {} : { noOutline: true as const }) } : {};
    drafts.push({
      ...(named(d) ?? { layer: "Circles", named: false }),
      color,
      make: (id, layerId, st) => ({ id, kind: "circle", layerId, center: at(d.c), r: d.r * K, tags: [PDF_TAG], ...(fill || Object.keys(st).length ? { style: { ...st, ...look } } : {}) }),
    });
  }

  for (const t of texts) {
    if (!t.text.trim()) continue;
    drafts.push({ ...(named(t) ?? { layer: "Text", named: false }), color: "#000000", make: (id, layerId, st) => textOf(t, id, layerId, st) });
  }
  function textOf(t: SheetText, id: Id, layerId: Id, style: StyleRef): TextEntity {
    const [cos, sin] = [Math.cos(t.angle), Math.sin(t.angle)];
    const low = t.h * 0.36;
    const start = { x: t.c.x - (cos * t.w) / 2 + sin * low, y: t.c.y - (sin * t.w) / 2 - cos * low };
    const e: TextEntity = { id, kind: "text", layerId, text: t.text, height: t.h * POINT_MM, rotation: t.angle, align: "left", position: at(start), tags: [PDF_TAG], ...(Object.keys(style).length ? { style } : {}) };
    // As wide as on the sheet, whose font this is not.
    const own: PrimContext = { ...ctx, layerScale: () => printed };
    const [p, q] = textCorners(e, own);
    const wide = dist(p, q);
    const stretch = wide > 0 ? Math.min(3, Math.max(0.3, (t.w * K) / wide)) : 1;
    return Math.abs(stretch - 1) > 0.02 ? { ...e, widthFactor: stretch } : e;
  }

  // Rare kinds of lines go together, so that there are not too many layers to look through.
  const count = () => {
    const m = new Map<string, number>();
    for (const d of drafts) m.set(d.layer, (m.get(d.layer) ?? 0) + 1);
    return m;
  };
  const kinds = [...count()].filter(([name]) => name.startsWith("Lines ") && !drafts.some((d) => d.named && d.layer === name)).sort((a, b) => b[1] - a[1]);
  const fixed = new Set(drafts.filter((d) => !d.named && !d.layer.startsWith("Lines ")).map((d) => d.layer)).size;
  const room = Math.max(1, MOST_LAYERS - fixed);
  if (kinds.length > room) {
    const rare = new Set(kinds.slice(room - 1).map(([name]) => name));
    for (const d of drafts) if (!d.named && rare.has(d.layer)) d.layer = "Other lines";
  }

  const all = count();
  const wanted = o.only && new Set(o.only);
  if (wanted) {
    const none = o.only!.filter((name) => !all.has(name));
    if (none.length) throw new ImportProblem(`No layer "${none[0]}" on this page. There are ${[...all.keys()].slice(0, 40).join(", ")}.`);
  }
  const chosen = wanted ? drafts.filter((d) => wanted.has(d.layer)) : drafts;

  const ops: Op[] = [];
  const here = { minX: origin.x, minY: origin.y, maxX: origin.x + page.width * K, maxY: origin.y + page.height * K };
  const before = doc.entities.filter((e) => e.tags?.includes(PDF_TAG)).filter((e) => {
    const b = entityBBox(e, ctx);
    return b && b.maxX > here.minX && b.minX < here.maxX && b.maxY > here.minY && b.minY < here.maxY;
  });
  if (before.length && !o.replace) throw new ImportProblem(`This page was imported into this drawing already (${before.length} objects). Say to replace them, or use a new drawing.`);
  const held = new Set(doc.layers.filter((l) => l.locked).map((l) => l.id));
  if (before.some((e) => e.locked || held.has(e.layerId))) throw new ImportProblem("Some of what was imported before is locked. Unlock it first.");

  // Each layer has the color that most of its objects have.
  const colors = new Map<string, Map<string, number>>();
  for (const d of chosen) {
    const m = colors.get(d.layer) ?? colors.set(d.layer, new Map()).get(d.layer)!;
    m.set(d.color, (m.get(d.color) ?? 0) + 1);
  }
  const layers = [...doc.layers];
  const ids = new Map<string, Layer>();
  for (const [name, m] of colors) {
    const most = [...m].sort((a, b) => b[1] - a[1])[0][0];
    const there = layers.find((l) => l.name === name);
    if (there && !there.locked && !there.frozen && there.visible && there.scale === scale) {
      ids.set(name, there);
      continue;
    }
    let free = name;
    for (let i = 2; layers.some((l) => l.name === free); i++) free = `${name} ${i}`;
    const l: Layer = { id: newId("layer"), name: free, visible: true, locked: false, scale, color: most === "#ffffff" ? "#000000" : most };
    ops.push({ op: "layer", before: null, after: l, index: layers.length });
    layers.push(l);
    ids.set(name, l);
  }

  const added = chosen.map((d) => {
    const layer = ids.get(d.layer)!;
    const style: StyleRef = {
      ...(d.color !== (layer.color ?? "#000000") ? { color: d.color } : {}),
      ...(d.weight ? { penWeight: d.weight } : {}),
      ...(d.dashed ? { dash: "dashed" } : {}),
    };
    return d.make(newId("pdf"), layer.id, style);
  });

  const gone = new Set(before.map((e) => e.id));
  ops.push(...doc.entities.map((entity, index) => ({ op: "remove" as const, entity, index })).filter((x) => gone.has(x.entity.id)).reverse());
  ops.push(...added.map((entity, i) => ({ op: "add" as const, entity, index: doc.entities.length - gone.size + i })));

  if (patterns) notes.push(`${patterns} areas filled with a pattern came without the pattern.`);
  if (page.more) notes.push("The page has more lines than could be read. Some are missing.");
  if (page.pictures?.length) notes.push("Pictures on the page were left out.");
  return {
    ops,
    scale,
    layers: [...all].map(([name, c]) => ({ name, count: c, chosen: !wanted || wanted.has(name) })).sort((a, b) => b.count - a.count),
    created: added.length,
    removed: gone.size,
    notes,
  };
}
