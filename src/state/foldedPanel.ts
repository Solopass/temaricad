// The shop drawing of one panel as it is cut: its outline unfolded, the lines to fold along, holes, sizes, number, quantity and
// notes. The shapes are real and at full size, on layers of their own, so cutting files come straight from them
// (state/flatPiece reads them). Nothing is assumed about folds: what nobody gave is not drawn, and the drawing says so.
import { type CutFold, SIDES } from "../kernel/cutFixes";
import { type FlatPattern, FOLD_LINE_TAG, RELIEF_TAG, SKIN, SLIT_TAG, foldedPattern, isInner } from "../kernel/flatPattern";
import { pointInRings, ringArea } from "../kernel/regionOps";
import { isImperial } from "../kernel/panels";
import type { PrimContext } from "../kernel/prims";
import { depthIn } from "../kernel/panelShape";
import { lengthText } from "../kernel/readPanels";
import { LINE_HEIGHT, textWidth, wrapText } from "../kernel/textMetrics";
import type { CadDocument, DimensionEntity, Entity, Id, Layer, StyleRef } from "../kernel/types";
import { MM_PER } from "../kernel/units";
import type { Vec2 } from "../kernel/vec";
import { edgeText, foldText, foldsTwice } from "./cutList";
import { type FlatFacts, MISSING_COUNT, factTags } from "./flatPiece";
import type { Op, Patch } from "./ops";
import { placeSet } from "./panelDetails";
import { readable } from "./panelDims";
import { FIXED_TAG, HOLE_TAG } from "./panelHoles";
import { SCALE_PRESETS } from "./scales";

export const openFoldedPanel = () => void window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "foldedPanel.open" }));

export interface FoldedPanel {
  mark: string | null;
  count: number | null;
  /** The visible face from its lower left corner, as someone sees it who looks at the finished side: the outside counter-clockwise, windows clockwise. mm. */
  rings: Vec2[][];
  holes: { c: Vec2; d: number; fixed?: boolean }[];
  /** What each side adds to the sheet, with its second fold. Null: nobody has said anything. A side that is missing was not given. */
  fold: Partial<CutFold> | null;
  /** The same for the edges of notches and windows, which fold once. */
  inner?: number;
  /** What one fold takes off, when that is known. */
  bend?: number;
  /** How far the edges at the top and bottom stop short of the corners. */
  clear?: number;
  doubts: string[];
}
export class FoldedPanelProblem extends Error {}

// Paper mm.
const TEXT = 2.5;
const DIM = 9;
/** Largest the piece gets on paper. */
const ROOM = { w: 190, h: 110 };
const WARN = "#b00018";
const FOLD: StyleRef = { color: "#0a4fb0", dash: "dashed", penWeight: 0.25 };

const near = (list: number[]) => [...list].sort((a, b) => a - b).filter((v, i, all) => i === 0 || v - all[i - 1] > 0.05);

export interface Unfolded {
  flat: FlatPattern;
  facts: FlatFacts;
  /** Room between the folded edges and the corners is left somewhere. */
  cleared: boolean;
  folded: boolean;
  relief: number;
}

export function unfoldPanel(p: FoldedPanel, units: CadDocument["units"]): Unfolded {
  const said = isImperial(units) ? "in" : "mm";
  const all = p.rings.flatMap((r, n) => r.map((_, i) => isInner(p.rings, n, i)));
  const hasInner = all.includes(true);
  const fold: CutFold = { left: 0, right: 0, top: 0, bottom: 0, ...p.fold };
  const none = !p.fold && p.inner === undefined;
  const open = none ? [] : SIDES.filter((k) => p.fold?.[k] === undefined);
  const folded = SIDES.some((k) => fold[k] > 0) || !!p.inner;
  const missing = [
    ...(none ? ["whether edges fold back, and how much"] : []),
    ...(open.length ? [`whether the ${open.join(", ")} edge${open.length > 1 ? "s fold" : " folds"} back (drawn without)`] : []),
    ...(!none && hasInner && p.inner === undefined && folded ? [`whether the edges of the ${p.rings.length > 1 ? "cut-outs" : "notch"} fold back (drawn without)`] : []),
    ...(folded && p.bend === undefined ? ["how much one fold takes off"] : []),
    ...(p.count === null ? [MISSING_COUNT] : []),
    ...(p.mark ? [] : ["the panel number"]),
  ];
  const flat = foldedPattern(p.rings, fold, p.bend ?? 0, { inner: p.inner ?? 0, ...(p.clear === undefined ? {} : { clear: p.clear }) });
  if (flat.clash) throw new FoldedPanelProblem("The folded edges run into each other, in a notch or because the panel is too small for them. Ask how those edges are made.");
  const [xs, ys] = [p.rings[0].map((v) => v.x), p.rings[0].map((v) => v.y)];
  const face = { width: Math.max(...xs), height: Math.max(...ys), area: p.rings.reduce((s, r) => s + ringArea(r), 0) };
  const text = none ? null : [!open.length ? foldText(fold, said) : SIDES.filter((k) => !open.includes(k)).map((k) => `${k} ${edgeText(fold, k, said)}`).join(", "), ...(p.inner ? [`notches ${lengthText(p.inner, said)}`] : [])].filter(Boolean).join(", ") || null;
  // Only where a side meets another one that folds.
  const cleared = (fold.top > 0 || fold.bottom > 0) && (fold.left > 0 || fold.right > 0);
  return { flat: folded ? flat : { ...flat, reliefs: [] }, facts: { mark: p.mark, count: p.count, face, folds: text, missing, doubts: p.doubts }, cleared, folded, relief: said === "in" ? 0.25 * MM_PER.in : 6 };
}

const LAYERS = {
  cut: { name: "Cut", look: { color: "#111111" } },
  fold: { name: "Fold lines", look: { color: "#0a4fb0", cut: { kind: "engrave" } } },
  slit: { name: "Corner slits", look: { color: "#111111" } },
  relief: { name: "Corner holes", look: { color: "#2f7d32" } },
  holes: { name: "Holes", look: { color: "#111111" } },
  fixed: { name: "Fixed holes", look: { color: "#1f4ed8" } },
} as const satisfies Record<string, { name: string; look: Partial<Layer> }>;

function notesOf(p: FoldedPanel, u: Unfolded, units: CadDocument["units"]): { text: string; warn?: true }[] {
  const said = isImperial(units) ? "in" : "mm";
  const f = (mm: number) => lengthText(mm, said).toUpperCase();
  const { facts } = u;
  const twice = !!facts.folds && foldsTwice(facts.folds);
  return [
    { text: `SEEN FROM THE FINISHED FACE. CUT ON THE SOLID LINES.${u.folded ? " BLUE DASHED LINES: FOLD LINES, WITH THE GROOVES IN THE BACK. DO NOT CUT THROUGH." : ""}` },
    ...(u.folded ? [{ text: `FOLDED EDGES AS GIVEN: ${facts.folds!.toUpperCase()}. ${twice ? `EACH FOLDS BACK BY 90 DEGREES. WHERE IT SAYS "THEN AGAIN", IT FOLDS BY 90 DEGREES A SECOND TIME, INWARD, SO THAT ITS LAST PART LIES BEHIND THE FACE.` : "EACH FOLDS BACK ONCE, BY 90 DEGREES."}` }] : facts.folds ? [{ text: "NO FOLDED EDGES, AS GIVEN." }] : []),
    ...(u.folded && p.bend !== undefined ? [{ text: `EACH FOLD TAKES ${f(p.bend)} OFF, AS GIVEN, SO THE FOLD LINES LIE ${f(p.bend / 2)} INSIDE THE EDGES OF THE FACE.` }] : []),
    ...(u.cleared && (p.clear ?? SKIN) > 0 ? [{ text: `THE FOLDED EDGES AT THE TOP AND BOTTOM STOP ${f(p.clear ?? SKIN)} SHORT OF THE CORNERS, SO THAT THOSE AT THE SIDES FIT BEHIND THEM${p.clear === undefined ? ". THIS IS THE PROGRAM'S CHOICE, FOR THE SHOP TO CHECK" : ""}.` }] : []),
    ...(twice ? [{ text: "THE ENDS OF THE PARTS BEHIND THE FACE ARE CUT AT A SLANT, SO THAT THEY DON'T MEET IN THE CORNERS. THIS IS THE PROGRAM'S CHOICE, FOR THE SHOP TO CHECK." }] : []),
    ...(u.flat.reliefs.length ? [{ text: `GREEN CIRCLES: HOLES IN THE INSIDE CORNERS, DRAWN ${f(u.relief)} WIDE. DRILL THEM FIRST. THE SHOP DECIDES THEIR SIZE.` }] : []),
    ...facts.doubts.map((d) => ({ text: `NOT CERTAIN: ${d.toUpperCase()}`, warn: true as const })),
    ...(facts.missing.length ? [{ text: `NOT GIVEN: ${facts.missing.join("; ").toUpperCase()}.${facts.folds ? "" : " ONLY THE VISIBLE FACE IS DRAWN."}`, warn: true as const }] : []),
    { text: `DO NOT CUT UNTIL THE SIZES ${u.folded ? "AND A TEST BEND " : ""}ARE CHECKED.`, warn: true },
  ];
}

interface Look {
  k: number;
  newId: (kind?: string) => Id;
  layerId: Id;
  layers: Record<keyof typeof LAYERS, Id>;
  group: Id;
  tags: string[];
}
/** Everything, the first being a frame around all of it that is only there to find a place. */
function shapesOf(doc: CadDocument, p: FoldedPanel, u: Unfolded, look: Look, to: Vec2): Entity[] {
  const { k } = look;
  const { flat, facts } = u;
  const { box } = flat;
  const said = isImperial(doc.units) ? "in" : "mm";
  const [W, H] = [box.x1 - box.x0, box.y1 - box.y0];
  const on = (layerId: Id, tags: string[] = []) => ({ id: look.newId(), layerId, groups: [look.group], ...(tags.length || look.tags.length ? { tags: [...look.tags, ...tags] } : {}) });
  const words = (at: Vec2, text: string, height: number, o: { bold?: boolean; color?: string; align?: "center" } = {}): Entity => ({ ...on(look.layerId), kind: "text", position: at, text, height, rotation: 0, align: o.align ?? "left", ...(o.bold || o.color ? { style: { ...(o.bold ? { bold: true as const } : {}), ...(o.color ? { color: o.color } : {}) } } : {}) });

  // ---- What gets dimensions ----
  const { folds, cuts } = flat;
  const level = folds.filter((c) => Math.abs(c.a.y - c.b.y) < 1e-6);
  const plumb = folds.filter((c) => Math.abs(c.a.x - c.b.x) < 1e-6);
  const ends = (vs: number[], from: number, to: number) => vs.filter((v) => v < from + 0.25 * (to - from) || v > to - 0.25 * (to - from));
  // The outer fold lines: those in notches stand beside their notch.
  const [xf, yf] = [plumb.map((c) => c.a.x), level.map((c) => c.a.y)];
  const outer = (vs: number[], lo: number, hi: number) => near([...ends(vs.filter((v) => v - lo < (p.bend ?? 0) + 0.1), lo, hi), ...ends(vs.filter((v) => hi - v < (p.bend ?? 0) + 0.1), lo, hi)]);
  const across = near([box.x0, ...outer(xf, 0, facts.face.width), box.x1]);
  const up = near([box.y0, ...outer(yf, 0, facts.face.height), box.y1]);
  // Slanted edges are told by their corners.
  const slant = p.rings.flatMap((r) => r.flatMap((a, i) => { const b = r[(i + 1) % r.length]; return Math.abs(a.x - b.x) > 0.05 && Math.abs(a.y - b.y) > 0.05 ? [a, b] : []; }));
  const [cutX, cutY] = [near([box.x0, ...cuts.x, ...slant.map((q) => q.x), box.x1]), near([box.y0, ...cuts.y, ...slant.map((q) => q.y), box.y1])];
  const [holeX, holeY] = p.holes.length ? [near([box.x0, ...rows(p.holes.map((h) => h.c.x)), box.x1]), near([box.y0, ...rows(p.holes.map((h) => h.c.y)), box.y1])] : [[], []];
  const rowsBelow = [...(across.length > 2 ? [across] : []), [box.x0, box.x1]];
  const rowsLeft = [...(up.length > 2 ? [up] : []), [box.y0, box.y1]];
  const rowsAbove = [...(cutX.length > 2 ? [cutX] : []), ...(holeX.length ? [holeX] : [])];
  const rowsRight = [...(cutY.length > 2 ? [cutY] : []), ...(holeY.length ? [holeY] : [])];
  const [L, B, T, R] = [rowsLeft.length * DIM + 8, rowsBelow.length * DIM + 6, rowsAbove.length * DIM + 6, rowsRight.length * DIM + 10];

  // ---- Words below ----
  const f = (mm: number) => lengthText(mm, said);
  const size = `${f(W)} x ${f(H)}`;
  const title = `${facts.mark ? `PANEL ${facts.mark}` : "PANEL"}   ${facts.count === null ? "QTY NOT GIVEN" : `QTY ${facts.count}`}`;
  const under = [u.folded ? `FLAT ${size}   FACE ${f(facts.face.width)} x ${f(facts.face.height)}` : `${facts.folds ? "CUT" : "FACE"} ${size}`, ...(p.holes.length ? [`${p.holes.length} HOLE${p.holes.length === 1 ? "" : "S"}: ${sizesOf(p).map(([d, n, fixed]) => `${n} x ${f(d)}${fixed ? " FIXED" : ""}`).join(", ")}`] : [])];
  const width = Math.max(W / k + L + R, 150, textWidth(title, 5, true) + 4);
  const notes = notesOf(p, u, doc.units).map((n, i) => ({ ...n, lines: wrapText(`${i + 1}.  ${n.text}`, TEXT, width - 4, !!n.warn) }));
  const line = TEXT * LINE_HEIGHT;
  const low = 11 + under.length * 5 + 2 + notes.reduce((v, n) => v + n.lines.length * line + 1.2, 0) + 2;
  const total = { w: width, h: H / k + B + T + low };
  const zero = { x: to.x + ((width - W / k - L - R) / 2 + L) * k, y: to.y + (low + B) * k };
  const at = (q: Vec2): Vec2 => ({ x: zero.x + q.x - box.x0, y: zero.y + q.y - box.y0 });
  const page = (x: number, y: number): Vec2 => ({ x: to.x + x * k, y: to.y + y * k });

  const run = (stops: number[], along: boolean, from: number, off: number): Entity[] =>
    readable(
      stops.slice(1).map((b, i) => {
        const a = stops[i];
        const [m, n] = (along ? [{ x: a, y: from }, { x: b, y: from }] : [{ x: from, y: a }, { x: from, y: b }]).map(at);
        return { ...on(look.layerId), kind: "dimension", dimType: "aligned", points: [m, n], refs: [null, null], textOverride: f(b - a).replace(" mm", ""), linePoint: along ? { x: (m.x + n.x) / 2, y: m.y + off * k } : { x: m.x + off * k, y: (m.y + n.y) / 2 } } as DimensionEntity;
      }),
      doc, k, along ? { x: 0, y: Math.sign(off) } : { x: Math.sign(off), y: 0 },
    );
  const out: Entity[] = [
    { ...on(look.layerId), kind: "polyline", closed: true, points: [page(0, 0), page(total.w, 0), page(total.w, total.h), page(0, total.h)] },
    { ...on(look.layers.cut, factTags(facts)), kind: "polyline", closed: true, points: flat.outer.map(at), ...(flat.holes.length ? { holes: flat.holes.map((h) => h.map(at)) } : {}), style: { penWeight: 0.35 } },
    ...flat.slits.map(([a, b]): Entity => ({ ...on(look.layers.slit, [SLIT_TAG]), kind: "line", a: at(a), b: at(b), style: { penWeight: 0.35 } })),
    ...flat.reliefs.map((c): Entity => ({ ...on(look.layers.relief, [RELIEF_TAG]), kind: "circle", center: at(c), r: u.relief / 2, style: { penWeight: 0.25 } })),
    ...folds.map(({ a, b }): Entity => ({ ...on(look.layers.fold, [FOLD_LINE_TAG]), kind: "line", a: at(a), b: at(b), style: FOLD })),
    ...p.holes.map((h): Entity => ({ ...on(h.fixed ? look.layers.fixed : look.layers.holes, [HOLE_TAG, ...(h.fixed ? [FIXED_TAG] : [])]), kind: "circle", center: at(h.c), r: h.d / 2, style: { penWeight: 0.25 } })),
    ...rowsBelow.flatMap((r, i) => run(r, true, box.y0, -(i + 1) * DIM)),
    ...rowsLeft.flatMap((r, i) => run(r, false, box.x0, -(i + 1) * DIM)),
    ...rowsAbove.flatMap((r, i) => run(r, true, box.y1, (i + 1) * DIM)),
    ...rowsRight.flatMap((r, i) => run(r, false, box.x1, (i + 1) * DIM)),
  ];
  const label = [facts.mark, facts.count === null ? null : `QTY ${facts.count}`].filter((x): x is string => !!x);
  if (label.length) {
    const spot = freeSpot(p, Math.max(...label.map((t) => textWidth(t, 1, true))), label.length, k);
    if (spot) label.forEach((t, i) => out.push(words(at({ x: spot.c.x, y: spot.c.y + ((label.length - 1) / 2 - i) * 1.5 * spot.h * k - 0.36 * spot.h * k }), t, spot.h, { align: "center", bold: true })));
  }
  let y = low - 7;
  out.push(words(page(2, y), title, 5, { bold: true }));
  y -= 6;
  for (const t of under) { out.push(words(page(2, y), t, 3)); y -= 5; }
  y -= 1;
  for (const n of notes) {
    out.push(words(page(2, y), n.lines.join("\n"), TEXT, n.warn ? { bold: true, color: WARN } : {}));
    y -= n.lines.length * line + 1.2;
  }
  return out;
}
/** Places that differ by less than a drill can tell are one. */
const rows = (vs: number[]) => [...vs].sort((a, b) => a - b).filter((v, i, all) => !i || v - all[i - 1] > 0.5);
function sizesOf(p: FoldedPanel): [number, number, boolean][] {
  const out: [number, number, boolean][] = [];
  for (const h of p.holes) {
    const same = out.find((x) => Math.abs(x[0] - h.d) < 0.05 && x[2] === !!h.fixed);
    if (same) same[1]++;
    else out.push([h.d, 1, !!h.fixed]);
  }
  return out;
}
/** Where the number stands on the face, clear of edges and holes, and how high its letters are on paper. */
function freeSpot(p: FoldedPanel, wide: number, lines: number, k: number): { c: Vec2; h: number } | null {
  const [W, H] = [Math.max(...p.rings[0].map((v) => v.x)), Math.max(...p.rings[0].map((v) => v.y))];
  for (const h of [6, 5, 4, 3, 2.5, 2]) {
    const [w, t] = [(wide * h + 3) * k, (lines * 1.5 * h + 2) * k];
    const spots = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9].flatMap((y) => [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9].map((x) => ({ x: x * W, y: y * H }))).sort((a, b) => Math.hypot(a.x - W / 2, a.y - H / 2) - Math.hypot(b.x - W / 2, b.y - H / 2));
    const c = spots.find((q) => {
      const free = (x: number, y: number) => pointInRings({ x, y }, p.rings) && depthIn(p.rings, { x, y }) > 0;
      return [-1, -0.5, 0, 0.5, 1].every((i) => [-1, 0, 1].every((j) => free(q.x + (i * w) / 2, q.y + (j * t) / 2))) && !p.holes.some((o) => Math.abs(o.c.x - q.x) < w / 2 + o.d && Math.abs(o.c.y - q.y) < t / 2 + o.d);
    });
    if (c) return { c, h };
  }
  return null;
}

export interface DrawnPanel extends Unfolded {
  patch: Patch;
  shapes: Entity[];
  sheet?: string;
  group: Id;
}
/** A new drawing gets it on its sheet, at a scale that suits it. In one that has something on it, it gets a sheet of its own. */
export function drawFoldedPanel(doc: CadDocument, ctx: PrimContext | undefined, p: FoldedPanel, o: { newId: (kind?: string) => Id; layerId: Id; group: Id; tags: string[]; gone?: ReadonlySet<Id> }): DrawnPanel {
  const u = unfoldPanel(p, doc.units);
  const before: Op[] = doc.entities.map((entity, index) => ({ op: "remove" as const, entity, index })).filter((x) => o.gone?.has(x.entity.id)).reverse();
  const rest = before.length ? { ...doc, entities: doc.entities.filter((e) => !o.gone!.has(e.id)) } : doc;
  const empty = !rest.entities.length && !doc.layouts?.length;
  const imperial = isImperial(doc.units);
  const { box } = u.flat;
  const scale = SCALE_PRESETS.filter(([label]) => label.includes("'") === imperial).map(([, v]) => v).filter((v) => v >= 1).sort((a, b) => a - b).find((v) => (box.x1 - box.x0) / v <= ROOM.w && (box.y1 - box.y0) / v <= ROOM.h) ?? 200;

  const layers = [...doc.layers];
  const made: Op[] = [];
  const layer = (name: string, look: Partial<Layer>, k: number, exact = false): Id => {
    const usable = (l: Layer) => l.name.replace(/ \d+$/, "") === name && !l.locked && !l.frozen && l.visible && l.cut?.kind === look.cut?.kind && (!exact || l.scale === k);
    const there = layers.find(usable);
    if (there) return there.id;
    let free = name;
    for (let i = 2; layers.some((l) => l.name === free); i++) free = `${name} ${i}`;
    const l: Layer = { id: o.newId("layer"), name: free, visible: true, locked: false, scale: k, ...look };
    made.push({ op: "layer", before: null, after: l, index: layers.length });
    layers.push(l);
    return l.id;
  };
  // Words need the scale of the piece, which the open layer has only in a new drawing.
  let words = o.layerId;
  if (!empty) words = layer("Panel drawing", {}, scale, true);
  let last = scale;
  const ids = Object.fromEntries(Object.keys(LAYERS).map((n) => [n, `new ${n}`])) as Look["layers"];
  const placed = placeSet(rest, ctx, { label: "Panel Drawing", tab: p.mark ? `Panel ${p.mark}` : "Panel", counts: [1], draw: (_n, k, to) => { last = k; return shapesOf(doc, p, u, { k, newId: o.newId, layerId: words, layers: ids, group: o.group, tags: o.tags }, to); } }, null, { newId: o.newId, layerId: empty && words === doc.activeLayerId ? words : "", k: scale, groups: [o.group] });
  // The frame was only there to find the place.
  const shapes = placed.shapes.slice(1);
  const of = new Map<Id, Id>();
  for (const [name, l] of Object.entries(LAYERS)) if (shapes.some((e) => e.layerId === `new ${name}`)) of.set(`new ${name}`, layer(l.name, l.look as Partial<Layer>, last));
  const own = shapes.map((e) => (of.has(e.layerId) ? { ...e, layerId: of.get(e.layerId)! } : e));
  const others = placed.patch.ops.filter((x) => x.op !== "add");
  return { ...u, patch: { label: "Panel Drawing", ops: [...before, ...others, ...made, ...own.map((entity, i): Op => ({ op: "add", entity, index: rest.entities.length + i }))] }, shapes: own, group: o.group, ...(placed.sheet ? { sheet: placed.sheet } : {}) };
}
