// Panels and holes read from a PDF page (kernel/readPanels), as objects of the drawing: closed outlines with their numbers,
// and circles as wide as the holes, each kind on a layer of its own, so that holes.copy and holes.check know them.
import { type PanelReading, type ReadDoubt, type ReadOptions, type ReadPanel, SheetProblem, lengthText, readPanels, spotIn } from "../kernel/readPanels";
import { depthIn } from "../kernel/panelShape";
import { type PrimContext, entityBBox, textCorners } from "../kernel/prims";
import { POINT_MM, type SheetPage } from "../kernel/sheetPage";
import type { CadDocument, CircleEntity, Entity, Id, Layer, PolylineEntity, TextEntity } from "../kernel/types";
import { type Underlay, printedAt, underlayBox } from "../kernel/underlay";
import { MAX_LINES, packLines } from "../kernel/underlayLines";
import type { Vec2 } from "../kernel/vec";
import type { Op } from "./ops";
import { DOUBT_TAG, FIXED_TAG, HOLE_TAG } from "./panelHoles";

/** Arrange ▸ Panels from PDF. */
export const openPdfPanels = () => void window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "pdfPanels.open" }));

/** On everything that was read from a PDF. Saving onto a copy of that PDF leaves these out: it shows them already. */
export const READ_TAG = "read from PDF";
/** Holes whose width nobody knows are drawn this wide, mm: too small to be taken for a real one. */
const NO_SIZE = 1;

export interface FromPdfOptions extends ReadOptions {
  /** Only these numbers. */
  only?: string[];
  /** Take away what was read from this page before. */
  replace?: boolean;
}
export interface FromPdf {
  ops: Op[];
  reading: PanelReading;
  /** The panels that are drawn, with the id of each outline. */
  panels: { panel: ReadPanel; id: Id; name: string }[];
  /** Doubts about these panels and the page, with their places on the drawing. */
  doubts: (Omit<ReadDoubt, "at"> & { at?: Vec2; id?: Id })[];
  removed: number;
  /** The scale the page lies behind the drawing at. */
  under: Underlay;
}

const plain = (s: string) => s.toUpperCase().replace(/[\s.-]/g, "");

/** Reads the page and says what to draw. `under` is the page behind the drawing: the panels go on top of it. Throws a SheetProblem. */
export function panelsFromPdf(doc: CadDocument, ctx: PrimContext, page: SheetPage, o: FromPdfOptions, newId: (kind?: string) => Id, behind?: Omit<Underlay, "at" | "size" | "fade"> & { paper: number }): FromPdf {
  const old = doc.underlay;
  // What lies behind the drawing stays as it is, and what is read has to fit it.
  const reading = readPanels(page, { ...o, ...(o.scale === undefined && !behind && old?.paper ? { scale: printedAt(old)! } : {}) });
  const wrong = reading.doubts.find((d) => d.type === "scale" && /fit/.test(d.text));
  if (wrong && !behind && o.scale === undefined) throw new SheetProblem(`${wrong.text} Set the right scale of the PDF behind the drawing first, or give the scale if this one is right.`);
  const placed: Underlay | undefined = behind ? { ...behind, at: old?.at ?? { x: 0, y: 0 }, size: behind.paper * reading.scale, fade: old?.fade ?? 0.5 } : old;
  if (!placed) throw new SheetProblem("There is no PDF behind the drawing.");
  const under: Underlay = { ...placed, ...wordsOn(page, (POINT_MM * reading.scale) / placed.size), ...dotsOf(reading, page) };
  if (Math.abs(printedAt(under)! / reading.scale - 1) > 1e-6) throw new SheetProblem(`The PDF lies behind the drawing at 1:${+printedAt(under)!.toFixed(2)}, not at 1:${+reading.scale.toFixed(2)}. Change its scale first, so that the panels land on it.`);
  // The picture is a whole number of pixels high and starts at the top of the page.
  const box = underlayBox(under);
  const [ox, oy] = [box.minX, box.maxY - page.height * POINT_MM * reading.scale];
  const to = (p: Vec2): Vec2 => ({ x: p.x + ox, y: p.y + oy });

  const wanted = o.only?.map(plain);
  if (wanted) {
    const none = o.only!.filter((n) => !reading.panels.some((p) => p.mark && plain(p.mark) === plain(n)));
    if (none.length) throw new SheetProblem(`No panel ${none.slice(0, 10).join(", ")} was read. There are ${[...new Set(reading.panels.flatMap((p) => p.mark ?? []))].slice(0, 40).join(", ")}.`);
  }
  const chosen = reading.panels.flatMap((p, i) => (!wanted || (p.mark && wanted.includes(plain(p.mark))) ? [i] : []));

  const ops: Op[] = [];
  // Read before from this page: twice the same panels would count twice.
  const here = { minX: ox, minY: oy, maxX: ox + page.width * POINT_MM * reading.scale, maxY: box.maxY };
  const before = doc.entities.filter((e) => e.tags?.includes(READ_TAG)).filter((e) => {
    const b = entityBBox(e, ctx);
    return b && b.maxX > here.minX && b.minX < here.maxX && b.maxY > here.minY && b.minY < here.maxY;
  });
  if (before.length && behind && old) throw new SheetProblem("Panels from another page are in this drawing. Use a new drawing for each page.");
  if (before.length && !o.replace) throw new SheetProblem(`Panels from this page are in the drawing already (${before.length} objects). Say to replace them, or undo first.`);
  const held = new Set(doc.layers.filter((l) => l.locked).map((l) => l.id));
  if (before.some((e) => e.locked || held.has(e.layerId))) throw new SheetProblem("Some of the panels that were read before are locked. Unlock them first.");
  const layers = [...doc.layers];
  const layer = (name: string, look: Partial<Layer>): Id => {
    const there = layers.find((l) => l.name === name);
    if (there && !there.locked && !there.frozen && there.visible && there.scale === reading.scale) return there.id;
    let free = name;
    for (let i = 2; layers.some((l) => l.name === free); i++) free = `${name} ${i}`;
    const l: Layer = { id: newId("layer"), name: free, visible: true, locked: false, scale: reading.scale, ...look };
    ops.push({ op: "layer", before: null, after: l, index: layers.length });
    layers.push(l);
    return l.id;
  };
  const outlines = layer("Panels", { color: "#2b6cb0" });
  const numbers = layer("Panel numbers", { color: "#2b6cb0" });
  const holeLayers = reading.kinds.map((k) => {
    const used = chosen.some((i) => reading.panels[i].holes.some((h) => reading.kinds[h.kind] === k));
    if (!used) return "";
    const width = k.size === null ? null : lengthText(k.size, reading.units);
    return layer(width === null ? `Holes, size not known (${k.color})` : `${k.fixed ? "Fixed holes" : "Holes"} ${width.replace(/"/g, " in").replace(/\//g, "-")}`, { color: k.size === null ? "#d6001c" : k.fixed ? "#0000d3" : "#000000" });
  });

  const added: Entity[] = [];
  const ids = new Map<number, Id>();
  for (const i of chosen) {
    const p = reading.panels[i];
    const ring = p.ring.map(to);
    const id = newId("panel");
    ids.set(i, id);
    const outline: PolylineEntity = { id, kind: "polyline", layerId: outlines, closed: true, points: ring, tags: [READ_TAG] };
    added.push(outline);
    if (p.mark) added.push(number(p.mark, ring, p.holes.map((h) => to(h.at)), p.label ? { at: to(p.label.at), height: p.label.height } : undefined, reading.scale, numbers, newId("text"), ctx));
    for (const h of p.holes) {
      const k = reading.kinds[h.kind];
      const hole: CircleEntity = { id: newId("hole"), kind: "circle", layerId: holeLayers[h.kind], center: to(h.at), r: (k.size ?? NO_SIZE) / 2, tags: [READ_TAG, HOLE_TAG, ...(k.fixed ? [FIXED_TAG] : []), ...(k.size === null ? [DOUBT_TAG] : [])] };
      added.push(hole);
    }
  }
  const gone = new Set(before.map((e) => e.id));
  ops.push(...doc.entities.map((entity, index) => ({ op: "remove" as const, entity, index })).filter((x) => gone.has(x.entity.id)).reverse());
  ops.push(...added.map((entity, n) => ({ op: "add" as const, entity, index: doc.entities.length - gone.size + n })));
  if (behind || under.words?.data !== old?.words?.data || under.wordTexts?.join("\n") !== old?.wordTexts?.join("\n") || under.dots !== old?.dots) ops.push({ op: "docProps", before: { underlay: old }, after: { underlay: under } });

  const names = new Set(chosen.map((i) => reading.panels[i].mark ?? ""));
  const doubts = reading.doubts
    .filter((d) => !wanted || !d.panels.length || d.type === "scale" || d.panels.some((n) => names.has(n)))
    .filter((d) => !wanted || d.panel === undefined || ids.has(d.panel))
    .map((d) => ({ ...d, panels: wanted ? d.panels.filter((n) => names.has(n)) : d.panels, ...(d.at ? { at: to(d.at) } : {}), ...(d.panel !== undefined && ids.has(d.panel) ? { id: ids.get(d.panel)! } : {}) }) as FromPdf["doubts"][number]);
  return { ops, reading, panels: chosen.map((i) => ({ panel: reading.panels[i], id: ids.get(i)!, name: reading.panels[i].mark ?? "" })), doubts, removed: gone.size, under };
}

/** Where the words of the page stand, in pixels of its picture. `k`: pixels per point. */
function wordsOn(page: SheetPage, k: number): Pick<Underlay, "words" | "wordTexts"> {
  const texts = page.texts.filter((t) => t.text.trim()).slice(0, MAX_LINES);
  const words = packLines(
    texts.map((t) => {
      const [c, s] = [Math.abs(Math.cos(t.angle)), Math.abs(Math.sin(t.angle))];
      const [w, h] = [(t.w * c + t.h * s) / 2, (t.w * s + t.h * c) / 2];
      const [x, y] = [t.c.x, page.height - t.c.y];
      return { pts: [{ x: (x - w) * k, y: (y - h) * k }, { x: (x + w) * k, y: (y + h) * k }] };
    }),
  );
  return words ? { words, wordTexts: texts.map((t) => t.text.slice(0, 1000)) } : {};
}
/** As wide as most of the dots look, with the line around them, mm of paper. */
function dotsOf(r: PanelReading, page: SheetPage): Pick<Underlay, "dots"> {
  const most = [...r.kinds].sort((a, b) => b.count - a.count)[0];
  const drawn = most ? most.drawn / r.scale / POINT_MM : 0;
  const like = page.dots.filter((d) => Math.abs((2 * d.r) / drawn - 1) < 0.25).map((d) => 2 * d.r + (Number.isFinite(d.edge) ? d.edge! : 0)).sort((a, b) => a - b);
  const wide = Math.round((like[like.length >> 1] ?? 0) * POINT_MM * 100) / 100;
  return wide > 0 && wide < 10 ? { dots: wide } : {};
}

/** The number where the sheet has it, or else where it fits: inside the outline and clear of the holes. */
function number(text: string, ring: Vec2[], holes: Vec2[], label: { at: Vec2; height: number } | undefined, scale: number, layerId: Id, id: Id, ctx: PrimContext): TextEntity {
  // The layer is new to the drawing's context, so its scale is brought along.
  const own: PrimContext = { ...ctx, layerScale: (l) => (l === layerId ? scale : (ctx.layerScale?.(l) ?? 1)) };
  const make = (c: Vec2, height: number, up: boolean): TextEntity => {
    const rotation = up ? Math.PI / 2 : 0;
    const half = (height * scale) / 2;
    return { id, kind: "text", layerId, text, height, rotation, align: "center", position: { x: c.x + (up ? half * 0.72 : 0), y: c.y - (up ? 0 : half * 0.72) }, tags: [READ_TAG] };
  };
  const fits = (t: TextEntity) => {
    const c = textCorners(t, own);
    const [xs, ys] = [c.map((p) => p.x), c.map((p) => p.y)];
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return c.every((p) => depthIn([ring], p) > 0) && !holes.some((h) => h.x > x0 - 15 && h.x < x1 + 15 && h.y > y0 - 15 && h.y < y1 + 15);
  };
  const paper = Math.max(1, Math.min(8, (label?.height ?? 3 * scale) / scale));
  const spots = [...(label ? [label.at] : []), spotIn(ring), ...[0.5, 0.35, 0.65, 0.2, 0.8].map((k) => middleOf(ring, k))];
  let last: TextEntity | null = null;
  for (let h = paper; h > 0.3; h *= 0.75)
    for (const up of [false, true])
      for (const at of spots) {
        const t = make(at, h, up);
        if (fits(t)) return t;
        last = t;
      }
  return last!;
}
const middleOf = (ring: Vec2[], k: number): Vec2 => {
  const [xs, ys] = [ring.map((p) => p.x), ring.map((p) => p.y)];
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: Math.min(...ys) + k * (Math.max(...ys) - Math.min(...ys)) };
};
