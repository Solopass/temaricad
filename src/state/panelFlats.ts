// Flat patterns in the drawing: the pieces of a panel layout as the shop cuts them, before their edges are folded. One
// group of plain shapes in a frame, which carries the layout it was made from, so it follows its layout.
import { type FlatPattern, SKIN, flatPattern, fromFace } from "../kernel/flatPattern";
import { ENDS, type PanelLayout, type PanelType, edgeExtra, flatText, shapeText, isImperial, layoutPanels, sizeText } from "../kernel/panels";
import type { PrimContext } from "../kernel/prims";
import { transformEntity } from "../kernel/edit";
import { LINE_HEIGHT, textWidth, wrapText } from "../kernel/textMetrics";
import { type Transform2D, apply } from "../kernel/transform";
import type { CadDocument, DimensionEntity, Entity, Id, Layout, PanelFlats, PolylineEntity, StyleRef, TextEntity, UnitSystem } from "../kernel/types";
import { type Vec2, dist } from "../kernel/vec";
import type { Op } from "./ops";
import { type DetailsLook, type PlacedDetails, detailScale, placeSet, setAgain } from "./panelDetails";
import { readable } from "./panelDims";

type Doc = Pick<CadDocument, "units" | "standard" | "dimStyle">;
/** Most patterns in one set; more would need paper larger than the largest. */
export const MAX_FLATS = 40;

// Paper mm.
const TEXT = 2.5;
const PAD = 7;
const TITLE = 20;
const DIM = 9;
/** Largest a pattern gets. */
const ROOM = 105;
/** Around the outside of a pattern: two rows of dimensions at the left and below, one at the top and right. */
const [LEFT, BELOW, ABOVE, RIGHT] = [2 * DIM + 6, 2 * DIM + 6, DIM + 7, 6];
const WARN = "#b00018";
const FOLD: StyleRef = { color: "#0a4fb0", dash: "dashed", penWeight: 0.25 };
const CUT: StyleRef = { penWeight: 0.35 };
const SCALES = { inch: [4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192], mm: [5, 10, 15, 20, 25, 30, 40, 50, 75, 100, 200] };
/** The corners drawn larger. */
const CLOSE = { inch: 2, mm: 2 };
/** Most corners that aren't square drawn larger. */
const MOST_ANGLES = 6;

/** The panels that need a drawing: all with a cut-out, a notch, a slanted side or a corner to go around, and one plain one for the rest. */
export function flatTypes(p: PanelLayout, units: UnitSystem): { types: PanelType[]; plain: PanelType | undefined; left: PanelType[] } {
  const { types } = layoutPanels(p, units);
  const simple = (t: PanelType) => t.panel.outer.length === 4 && !t.panel.shaped && !t.panel.holes.length && !t.wrap;
  const plain = types.filter(simple).sort((a, b) => b.count - a.count)[0];
  const own = types.filter((t) => !simple(t));
  const most = MAX_FLATS - (plain ? 1 : 0);
  return { types: [...own.slice(0, most), ...(plain ? [plain] : [])], plain, left: own.slice(most) };
}

/** The notes under the patterns. The last one is a warning. */
function flatNotes(p: PanelLayout, doc: Doc, left: PanelType[], clash: PanelType[], like: string | null, inside: boolean, odd: boolean): string[] {
  const f = (mm: number) => `${flatText(mm, doc.units)}${isImperial(doc.units) ? "" : " MM"}`;
  const D = p.fold ?? 0;
  const slits = `INSIDE CORNERS: DRILL FIRST, THEN CUT AT 45 DEGREES TO THE HOLE. HOLE SIZE BY THE SHOP.`;
  const ends = ENDS.flatMap((e) => (p.corners?.[e]?.kind === "wraps" ? [e] : []));
  return [
    ...(p.face ? ["THE SOFFIT IS DRAWN AS A REFLECTED PLAN, SO THESE PANELS ARE TURNED OVER, LEFT TO RIGHT, FROM THE WAY THEY LIE ON THE LAYOUT."] : []),
    "SEEN FROM THE FINISHED FACE. CUT ON THE SOLID LINES. SIZES ARE OF THE FLAT PIECE.",
    ...(p.returns
      ? [
          `BLUE DASHED LINES: MIDDLE OF THE GROOVES, CUT IN THE BACK. FOLD ALL OF THEM BACK 90 DEGREES. THE FIRST IS ${f(p.returns[0] - D / 2)} IN FROM THE END OF ITS EDGE${p.returns[1] ? `, NOT COUNTING THE SECOND FOLD, WHICH IS ${f(p.returns[1] - D / 2)} FROM THE EDGE` : ""}.`,
          `DRAWN FOR SHEETS OF ${SKIN} MM, WITH ${f(D)} TAKEN OFF FOR EACH FOLD. MAKE A TEST BEND WITH THE SHOP'S OWN TOOLS, THEN SET THE FOLD IN THE LAYOUT.`,
          "OUTSIDE CORNERS: CUT OUT AS SHOWN, SO THE EDGES MEET WITHOUT OVERLAPPING. JOIN THEM BEHIND WITH RIVETED CORNER ANGLES.",
          ...(odd ? ["CORNERS THAT AREN'T SQUARE: BOTH FOLDED EDGES STOP SHORT OF THE CORNER, SO THEIR BACKS JUST CLEAR EACH OTHER. THE ANGLES AND DISTANCES ARE WITH THE LARGER PICTURES. BEND THE CORNER ANGLES TO SUIT."] : []),
          ...(inside ? [odd ? slits.replace("AT 45 DEGREES", "HALF WAY BETWEEN THE EDGES") : slits] : []),
        ]
      : inside
        ? ["INSIDE CORNERS: DRILL FIRST, THEN CUT TO THE HOLE, SO THAT THEY STAY ROUND. SHARP ONES CRACK. RADIUS AS THE MAKER ASKS."]
        : []),
    ...(ends.length ? [`THE DASHED LINE FROM TOP TO BOTTOM IS THE FOLD AROUND THE CORNER OF THE BUILDING.`] : []),
    ...(p.direction ? ["ARROWS SHOW THE DIRECTION OF THE FINISH."] : []),
    ...(like ? [`PANELS NOT DRAWN HERE ARE PLAIN RECTANGLES LIKE PANEL ${like}. THEIR FLAT SIZES ARE IN THE PANEL SCHEDULE.`] : []),
    ...(left.length ? [`NOT DRAWN, TOO MANY FOR ONE SHEET: ${left.map((x) => x.mark).join(", ")}. LAY THE ${p.face ? "SOFFIT" : "WALL"} OUT IN PARTS.`] : []),
    ...(clash.length ? [`THE FOLDED EDGES OF ${clash.map((x) => x.mark).join(", ")} RUN INTO EACH OTHER. MAKE THE EDGES SHALLOWER THERE OR MOVE A JOINT.`] : []),
    `DO NOT CUT UNTIL ${p.returns ? "A TEST BEND AND " : ""}THE SIZES ON SITE ARE CONFIRMED.${p.verified ? "" : ` THE ${p.face ? "SOFFIT" : "WALL"} HAS NOT BEEN MEASURED YET.`}`,
  ];
}

interface Cell {
  title: string;
  under: string;
  scale: number;
  draw(at: (q: Vec2) => Vec2): Entity[];
  /** Real mm. */
  box: FlatPattern["box"];
}

/** As many numbers of a list as fit under a pattern. */
function few(mark: string): string {
  const all = mark.split(", ");
  const words = (n: number) => (n === all.length ? mark : `${all.slice(0, n).join(", ")}, ...`);
  let n = all.length;
  while (n > 1 && textWidth(words(n), 4, true) > 60) n--;
  return words(n);
}
/** The first number of several: 2 of "2 to 10". */
const firstOf = (mark: string) => mark.split(/,| to /)[0];
const near = (list: number[]) => list.sort((a, b) => a - b).filter((v, i, all) => i === 0 || v - all[i - 1] > 0.05);

/** The shapes of a set. `T` takes its lower left corner to its place. */
export function flatShapes(doc: Doc, set: PanelFlats, T: Transform2D, look: DetailsLook): Entity[] {
  const { k } = look;
  const { of: p } = set;
  const imperial = isImperial(doc.units);
  const base = () => ({ id: look.newId(), layerId: look.layerId, groups: look.groups, ...(look.tags?.length ? { tags: look.tags } : {}) });
  const line = (pts: Vec2[], style: StyleRef, closed = false, holes: Vec2[][] = []): Entity => ({ ...base(), kind: "polyline", closed, points: pts, ...(holes.length ? { holes } : {}), style });
  const text = (at: Vec2, words: string, height: number, o: { align?: TextEntity["align"]; bold?: boolean; color?: string } = {}): Entity => ({
    ...base(), kind: "text", position: at, text: words, height, rotation: 0, align: o.align ?? "left",
    ...(o.bold || o.color ? { style: { ...(o.bold ? { bold: true as const } : {}), ...(o.color ? { color: o.color } : {}) } } : {}),
  });
  /** Dimensions along a line, from cut to cut. Sizes for a router, so inches are in decimals. */
  const run = (at: (q: Vec2) => Vec2, stops: number[], across: boolean, from: number, off: number): Entity[] =>
    readable(
      stops.slice(1).map((b, i) => {
        const a = stops[i];
        const [m, n] = (across ? [{ x: a, y: from }, { x: b, y: from }] : [{ x: from, y: a }, { x: from, y: b }]).map(at);
        return { ...base(), kind: "dimension", dimType: "aligned", points: [m, n], refs: [null, null], real: b - a, textOverride: flatText(b - a, doc.units), linePoint: across ? { x: (m.x + n.x) / 2, y: m.y + off * k } : { x: m.x + off * k, y: (m.y + n.y) / 2 } } as DimensionEntity;
      }),
      doc, k, across ? { x: 0, y: Math.sign(off) } : { x: Math.sign(off), y: 0 },
    );

  const { types, plain, left } = flatTypes(p, doc.units);
  const others = !!plain && layoutPanels(p, doc.units).types.length > types.length + left.length;
  const made = types.map((t) => ({ t, f: flatPattern(p, t.panel) }));
  const most = Math.max(...made.map(({ f }) => Math.max(f.box.x1 - f.box.x0, f.box.y1 - f.box.y0)));
  const scale = SCALES[imperial ? "inch" : "mm"].find((s) => most / s <= ROOM) ?? Math.ceil(most / ROOM);
  const pattern = (f: FlatPattern, s: number) => (at: (q: Vec2) => Vec2): Entity[] => [
    // A tint, so that what is cut away shows.
    line(f.outer.map(at), { ...CUT, fill: "solid", fillColor: "#eef1f0" }, true, f.holes.map((h) => h.map(at))),
    ...f.slits.map((c) => line(c.map(at), CUT)),
    ...f.reliefs.map((c): Entity => ({ ...base(), kind: "circle", center: at(c), r: Math.max(3 / s, 0.45) * k, style: { penWeight: 0.25, fill: "solid", fillColor: "#ffffff" } })),
    ...f.folds.map((c) => line([c.a, c.b].map(at), c.corner ? { ...FOLD, penWeight: 0.35 } : FOLD)),
  ];
  const cells: Cell[] = made.map(({ t, f }) => ({
    title: `${t.count > 1 && p.numbers === "each" ? "PANELS" : "PANEL"} ${set.short ? few(t.mark) : t.mark}`,
    under: `QTY ${t.count}   FACE ${sizeText(t.width, doc.units)} x ${sizeText(t.height, doc.units)}${t.wrap ? ` AND ${ENDS.flatMap((e) => (t.wrap![e] ? [sizeText(t.wrap![e]!, doc.units)] : [])).join(", ")} AROUND THE CORNER` : ""}${t.panel.shaped ? `   ${shapeText(fromFace(p, t.panel), doc.units).toUpperCase()}` : ""}`,
    scale,
    box: f.box,
    draw(at) {
      const { box } = f;
      const out = pattern(f, scale)(at);
      // Every side of a cut-out. The notches at the corners are drawn larger beside the patterns.
      const [xs, ys] = [near([box.x0, box.x1, ...f.cuts.x]), near([box.y0, box.y1, ...f.cuts.y])];
      if (xs.length > 2) out.push(...run(at, xs, true, box.y0, -DIM));
      out.push(...run(at, [box.x0, box.x1], true, box.y0, xs.length > 2 ? -2 * DIM : -DIM));
      if (ys.length > 2) out.push(...run(at, ys, false, box.x0, -DIM));
      out.push(...run(at, [box.y0, box.y1], false, box.x0, ys.length > 2 ? -2 * DIM : -DIM));
      const bends = f.folds.filter((c) => c.corner).map((c) => c.a.x);
      if (bends.length) out.push(...run(at, near([box.x0, ...bends, box.x1]), true, box.y1, DIM));
      const { label } = fromFace(p, t.panel);
      const mid = at({ x: (label.x0 + label.x1) / 2 - t.panel.x, y: (label.y0 + label.y1) / 2 - t.panel.y });
      const [w, h] = [(label.x1 - label.x0) / scale, (label.y1 - label.y0) / scale];
      const name = firstOf(t.mark);
      const size = Math.min(4, (0.6 * w) / textWidth(name, 1, true), 0.3 * h);
      if (size > 1.2) out.push(text({ x: mid.x, y: mid.y + 0.4 * size * k }, name, size, { align: "center", bold: true }));
      if (p.direction && Math.min(w, h) > 9) {
        const [a, b] = p.direction === "up" ? [{ x: mid.x, y: mid.y - 8 * k }, { x: mid.x, y: mid.y - 1.5 * k }] : [{ x: mid.x - 3.5 * k, y: mid.y - 3 * k }, { x: mid.x + 3.5 * k, y: mid.y - 3 * k }];
        out.push({ ...base(), kind: "line", a, b, style: { penWeight: 0.18, endEnding: "arrow", endingSize: 1.8 } });
      }
      return out;
    },
  }));

  // The corners at half size: the shop can't read a notch of an inch in the picture of a whole panel.
  if (p.returns) {
    const e = edgeExtra(p);
    const D = p.fold ?? 0;
    const reach = e + 45;
    const s = CLOSE[imperial ? "inch" : "mm"];
    const square = (n: number, x = 0): Vec2[] => [{ x, y: 0 }, { x: x + n, y: 0 }, { x: x + n, y: n }, { x, y: n }];
    const big = 10 * reach;
    /** Part of a made-up panel around a point, cut off by the edge of the picture. */
    const part = (f: FlatPattern, c: Vec2, title: string, under: string, dims: (at: (q: Vec2) => Vec2) => Entity[]) => {
      const box = { x0: c.x - reach, y0: c.y - reach, x1: c.x + reach, y1: c.y + reach };
      const seen = clipped(f, box);
      cells.push({ title, under, scale: s, box, draw: (at) => [...seen.areas.map((r) => line(r.map(at), { fill: "solid", fillColor: "#eef1f0", noOutline: true }, true)), ...seen.cuts.map((l) => line(l.map(at), CUT)), ...f.reliefs.filter((q) => Math.abs(q.x - c.x) < reach && Math.abs(q.y - c.y) < reach).map((q): Entity => ({ ...base(), kind: "circle", center: at(q), r: (3 / s) * k, style: { penWeight: 0.25, fill: "solid", fillColor: "#ffffff" } })), ...seen.folds.map((l) => line(l.map(at), FOLD)), ...dims(at)] });
    };
    const one = flatPattern(p, { x: 0, y: 0, width: big, outer: square(big), holes: [] });
    part(one, { x: 0, y: big }, "OUTSIDE CORNER", made.some(({ f }) => f.odd.length) ? "OF EVERY SQUARE CORNER. THE OTHERS ARE MIRRORED" : "OF EVERY PANEL. THE OTHERS ARE MIRRORED", (at) => [
      ...run(at, near([-e, D / 2, SKIN]), true, big + e, DIM),
      ...run(at, near([big - D / 2, big + e]), false, -e, -DIM),
    ]);
    // One picture for every angle; a panel and its mirror image have the same ones.
    const seen = new Set<string>();
    for (const { t, f } of made)
      for (const c of f.odd) {
        const key = c.angle.toFixed(1);
        if (seen.has(key) || seen.size >= MOST_ANGLES) continue;
        seen.add(key);
        part(f, c.at, `CORNER OF ${+key} DEGREES`, c.angle < 180 ? `AS ON PANEL ${firstOf(t.mark)}. BOTH EDGES STOP ${flatText(c.stop, doc.units)} SHORT` : `AS ON PANEL ${firstOf(t.mark)}. DRILL, THEN CUT TO THE HOLE`, () => []);
      }
    if (made.some(({ f }) => f.slits.length > f.odd.filter((c) => c.angle > 180).length)) {
      const hole = [{ x: 3 * reach, y: 3 * reach }, { x: 3 * reach, y: 7 * reach }, { x: 7 * reach, y: 7 * reach }, { x: 7 * reach, y: 3 * reach }];
      const two = flatPattern(p, { x: 0, y: 0, width: big, outer: square(big), holes: [hole] });
      const o = 3 * reach;
      part(two, { x: o, y: o }, "CORNER OF A CUT-OUT", "DRILL, THEN CUT AT 45 DEGREES", (at) => [
        ...run(at, [o - D / 2, o + e], true, o - reach, -DIM + 0),
        ...run(at, [o - D / 2, o + e], false, o - reach, -DIM),
      ]);
    }
    if (made.some(({ t }) => t.wrap)) {
      const three = flatPattern(p, { x: 0, y: 0, width: big, outer: square(big), holes: [], wrap: { right: big } });
      const x = big - D / 2;
      part(three, { x, y: big }, "FOLD AROUND THE CORNER", "AT THE TOP. THE BOTTOM IS MIRRORED", (at) => [
        ...run(at, [x - e - D / 2, x, x + e + D / 2], true, big + e, DIM),
        ...run(at, near([big - D / 2, big + e]), false, x - reach, -DIM),
      ]);
    }
  }

  const sized = cells.map((c) => ({ c, w: (c.box.x1 - c.box.x0) / c.scale + LEFT + RIGHT, h: (c.box.y1 - c.box.y0) / c.scale + BELOW + ABOVE + TITLE }));
  const columns = Math.min(set.columns, cells.length);
  const wide = Math.max(82, ...sized.map((c) => c.w), ...cells.map((c) => Math.max(textWidth(c.title, 4, true), textWidth(c.under, TEXT)) + 2 * PAD));
  const rows = Array.from({ length: Math.ceil(cells.length / columns) }, (_, i) => sized.slice(i * columns, (i + 1) * columns));
  const talls = rows.map((r) => Math.max(...r.map((c) => c.h)) + PAD);
  const notes = flatNotes(p, doc, left, made.filter(({ f }) => f.clash).map(({ t }) => t), others ? firstOf(plain!.mark) : null, made.some(({ f }) => f.reliefs.length > 0), made.some(({ f }) => f.odd.length > 0)).map((n, i, all) => wrapText(n, TEXT, Math.min(260, columns * wide - 2 * PAD - 8), i === all.length - 1));
  const notesTall = 14 + notes.reduce((v, l) => v + l.length * TEXT * LINE_HEIGHT + 1, 0) + PAD;
  const [W, H] = [columns * wide, talls.reduce((a, b) => a + b, 0) + notesTall];
  const page = (x: number, y: number): Vec2 => ({ x: x * k, y: y * k });
  const out: Entity[] = [line([page(0, 0), page(W, 0), page(W, H), page(0, H)], { penWeight: 0.35 }, true)];
  let top = H;
  rows.forEach((row, r) => {
    const bottom = top - talls[r];
    row.forEach(({ c, w }, i) => {
      const x0 = i * wide;
      const zero = { x: x0 + (wide - w) / 2 + LEFT, y: bottom + TITLE + BELOW };
      out.push(...c.draw((q) => page(zero.x + (q.x - c.box.x0) / c.scale, zero.y + (q.y - c.box.y0) / c.scale)));
      out.push(text(page(x0 + PAD, bottom + 13), c.title.length > 60 ? `${c.title.slice(0, 57)}...` : c.title, Math.min(4, (4 * (wide - 2 * PAD)) / textWidth(c.title, 4, true)), { bold: true }));
      out.push(text(page(x0 + PAD, bottom + 8.5), c.under, TEXT), text(page(x0 + PAD, bottom + 4.5), `SCALE: ${detailScale(c.scale, doc)}`, TEXT));
      if (i) out.push(line([page(x0, bottom), page(x0, top)], { penWeight: 0.18 }));
    });
    out.push(line([page(0, bottom), page(W, bottom)], { penWeight: 0.18 }));
    top = bottom;
  });
  let y = notesTall - 8;
  out.push(text(page(PAD, y), `FLAT PATTERNS${p.name ? `: ${p.name.toUpperCase()}` : ""}`, 4, { bold: true }));
  y -= 6;
  notes.forEach((lines, i) => {
    out.push(text(page(PAD, y), `${i + 1}.  ${lines.join("\n      ")}`, TEXT, i === notes.length - 1 ? { bold: true, color: WARN } : {}));
    y -= lines.length * TEXT * LINE_HEIGHT + 1;
  });
  const placed = out.map((e) => transformEntity(e, T));
  placed[0] = { ...(placed[0] as PolylineEntity), panelFlats: { ...set, k, shapes: placed.length } };
  return placed;
}

/** What a square window shows of a pattern. */
function clipped(f: FlatPattern, b: FlatPattern["box"]): { areas: Vec2[][]; cuts: [Vec2, Vec2][]; folds: [Vec2, Vec2][] } {
  const seg = (a: Vec2, c: Vec2): [Vec2, Vec2] | null => {
    let [t0, t1] = [0, 1];
    const d = { x: c.x - a.x, y: c.y - a.y };
    for (const [p, q] of [[-d.x, a.x - b.x0], [d.x, b.x1 - a.x], [-d.y, a.y - b.y0], [d.y, b.y1 - a.y]]) {
      if (Math.abs(p) < 1e-12) {
        if (q < 0) return null;
      } else if (p < 0) t0 = Math.max(t0, q / p);
      else t1 = Math.min(t1, q / p);
    }
    return t1 - t0 > 1e-9 ? [{ x: a.x + d.x * t0, y: a.y + d.y * t0 }, { x: a.x + d.x * t1, y: a.y + d.y * t1 }] : null;
  };
  const rings = [f.outer, ...f.holes];
  // Cut to the window side by side: right for one outline crossing it once, which is all that is drawn here.
  const area = (ring: Vec2[]): Vec2[] => {
    let out = ring;
    for (const [in_, at] of [
      [(q: Vec2) => q.x >= b.x0, (p: Vec2, q: Vec2) => (b.x0 - p.x) / (q.x - p.x)],
      [(q: Vec2) => q.x <= b.x1, (p: Vec2, q: Vec2) => (b.x1 - p.x) / (q.x - p.x)],
      [(q: Vec2) => q.y >= b.y0, (p: Vec2, q: Vec2) => (b.y0 - p.y) / (q.y - p.y)],
      [(q: Vec2) => q.y <= b.y1, (p: Vec2, q: Vec2) => (b.y1 - p.y) / (q.y - p.y)],
    ] as [(q: Vec2) => boolean, (p: Vec2, q: Vec2) => number][])
      out = out.flatMap((q, i) => {
        const p = out[(i + out.length - 1) % out.length];
        const t = in_(p) !== in_(q) ? at(p, q) : 0;
        return [...(in_(p) !== in_(q) ? [{ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }] : []), ...(in_(q) ? [q] : [])];
      });
    return out;
  };
  const outer = area(f.outer);
  const holes = f.holes.map(area).filter((r) => r.length > 2);
  // A hole that fills one corner of the window: the window with that corner taken out.
  const areas = holes.length ? cornerOut(outer, holes[0]) : [outer];
  return {
    areas,
    cuts: [...rings.flatMap((r) => r.map((a, i): [Vec2, Vec2] => [a, r[(i + 1) % r.length]])), ...f.slits].flatMap(([a, c]) => seg(a, c) ?? []).reduce<[Vec2, Vec2][]>((l, v, i, all) => (i % 2 ? [...l, [all[i - 1], v]] : l), []),
    folds: f.folds.flatMap((c) => { const s = seg(c.a, c.b); return s ? [s] : []; }),
  };
}
/** A square less the square in its upper right corner, as two rectangles. */
function cornerOut(all: Vec2[], hole: Vec2[]): Vec2[][] {
  const box = (r: Vec2[]) => ({ x0: Math.min(...r.map((q) => q.x)), y0: Math.min(...r.map((q) => q.y)), x1: Math.max(...r.map((q) => q.x)), y1: Math.max(...r.map((q) => q.y)) });
  const [a, h] = [box(all), box(hole)];
  const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  return [rect(a.x0, a.y0, a.x1, h.y0), rect(a.x0, h.y0, h.x0, a.y1)];
}

// ------------------------------------------------------------- finding and following

export interface FoundFlats {
  carrier: PolylineEntity;
  members: Entity[];
  set: PanelFlats;
  place: Transform2D;
}
export const FLATS_CHANGED = "These flat patterns were changed by hand (scaled, or a part moved, added or removed), so they can't be drawn again.";
const ZERO: Transform2D = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/** The set of flat patterns this object belongs to. "changed" when it was scaled, mirrored or altered by hand. */
export function flatsOf(doc: CadDocument, e: Entity | undefined): FoundFlats | "changed" | null {
  const group = e?.groups?.at(-1);
  if (!group) return null;
  const members = doc.entities.filter((x) => x.groups?.at(-1) === group);
  const carriers = members.filter((x): x is PolylineEntity => x.kind === "polyline" && !!x.panelFlats);
  if (!carriers.length) return null;
  const [carrier] = carriers;
  const { k, shapes, ...set } = carrier.panelFlats!;
  if (carriers.length > 1 || members.length !== shapes || carrier.points.length !== 4) return "changed";
  const [o, r] = carrier.points;
  // A fill without an outline comes back from a DXF as a polygon.
  const now = members.filter((x) => x.kind === "polyline" || x.kind === "polygon");
  for (const units of new Set<UnitSystem>([doc.units, "architectural", "mm"])) {
    const was = flatShapes({ ...doc, units }, set, ZERO, { newId: () => "x", layerId: "x", k, groups: ["x"] }).filter((x): x is PolylineEntity => x.kind === "polyline");
    const width = was[0].points[1].x;
    const [c, s] = [(r.x - o.x) / width, (r.y - o.y) / width];
    if (Math.abs(Math.hypot(c, s) - 1) > 1e-6 || was.length !== now.length) continue;
    const place: Transform2D = { a: c, b: s, c: -s, d: c, e: o.x, f: o.y };
    if (was.every((x, i) => x.points.length === now[i].points.length && x.points.every((q, j) => dist(apply(place, q), now[i].points[j]) <= 1e-6 * width + 1e-3))) return { carrier, members, set, place };
  }
  return "changed";
}

/** The sets that belong to a panel layout. Ones changed by hand are left out. */
export function flatsFor(doc: CadDocument, layout: Id): FoundFlats[] {
  return doc.entities.flatMap((e) => {
    const v = e.kind === "polyline" && e.panelFlats?.layout === layout ? flatsOf(doc, e) : null;
    return v && v !== "changed" ? [v] : [];
  });
}

/** The set drawn again for a changed layout, and the sheets that show it. */
export const flatsAgain = (doc: CadDocument, v: FoundFlats, set: PanelFlats, newId: () => Id, was?: CadDocument): { shapes: Entity[]; layouts?: Layout[] } => setAgain(doc, v, (T, look) => flatShapes(doc, set, T, look), newId, was);

/** A new set of flat patterns, as one step after `before`, on the sheet or on one of its own. */
export function placeFlats(doc: CadDocument, ctx: PrimContext | undefined, layout: PanelLayout, id: Id, at: Vec2 | null, look: DetailsLook, columns: number | undefined, before: Op[] = []): PlacedDetails {
  const counts = columns ? [columns] : [8, 6, 5, 4, 3, 2, 1];
  return placeSet(doc, ctx, { label: "Flat Patterns", tab: "Flat Patterns", counts, draw: (n, k, to) => flatShapes(doc, { of: layout, layout: id, columns: n, short: true }, { ...ZERO, e: to.x, f: to.y }, { ...look, k }) }, at, look, before);
}
