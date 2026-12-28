// draw.foldedPanel: the shop drawing of one panel as it is cut, from its size, folds, notches and holes, or from a panel that
// is on the drawing or in a counted cut list.
import { MAX_FOLD, MAX_SIDE, SECOND, SIDES, type CutFold, type PerSide, firstOf, joinFolds } from "../../kernel/cutFixes";
import { isImperial } from "../../kernel/panels";
import { depthIn } from "../../kernel/panelShape";
import { lengthText } from "../../kernel/readPanels";
import { pointInRings, ringArea } from "../../kernel/regionOps";
import type { Vec2 } from "../../kernel/vec";
import type { CutList } from "../../state/cutList";
import { foldsFor, foldsOf, originOf } from "../../state/cutPanels";
import { flatPieces } from "../../state/flatPiece";
import { type FoldedPanel, FoldedPanelProblem, drawFoldedPanel } from "../../state/foldedPanel";
import { DOUBT_TAG, MAX_HOLE } from "../../state/panelHoles";
import { type PartGroup, drawnParts, kindsOf } from "../../state/panelParts";
import { CommandError, assertLayerWritable, layerByRef, lengthArg, register } from "../registry";
import { type SessionLike, newId } from "../session";
import { secondArgs } from "./cutList";
import { tagsArg } from "./tags";

const L = (description: string) => ({ type: ["number", "string"], description });
const PLACES = ["bottom-left", "bottom-right", "top-left", "top-right", ...SIDES] as const;
const bad = (message: string, argument: string) => new CommandError("bad_args", message, { argument });
const plain = (mark: string) => mark.toUpperCase().replace(/[\s.-]/g, "");

/** A size of a real part. In a drawing in feet and inches a number alone could be either, so it is asked about. */
function sizeOf(s: SessionLike, v: unknown, name: string, most = MAX_SIDE): number {
  const none = v === 0 || (typeof v === "string" && /^\s*0+(\.0+)?\s*$/.test(v));
  if (none) return 0;
  if (isImperial(s.doc.units) && (typeof v === "number" || (typeof v === "string" && !/["'″”′’a-z]/i.test(v)))) throw bad(`Give "${name}" with its unit, like 1 1/2" or 38mm.`, name);
  const n = lengthArg(v, s.doc.units, name);
  if (!(n >= 0 && n <= most)) throw bad(`"${name}" must be from 0 to ${most >= 1000 ? `${most / 1000} m` : `${most} mm`}.`, name);
  return n;
}
const above = (n: number, name: string) => { if (n > 0) return n; throw bad(`"${name}" must be greater than zero.`, name); };
const listOf = (v: unknown, name: string): Record<string, unknown>[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every((x) => x && typeof x === "object" && !Array.isArray(x))) throw bad(`"${name}" must be a list of objects.`, name);
  return v as Record<string, unknown>[];
};
const only = (o: Record<string, unknown>, keys: string[], name: string) => {
  const other = Object.keys(o).find((k) => !keys.includes(k));
  if (other) throw bad(`"${name}" has no "${other}". It takes ${keys.join(", ")}.`, name);
};

interface Box { x0: number; y0: number; x1: number; y1: number }

/** The face from its size, its notches and its windows. */
function faceOf(s: SessionLike, a: Record<string, unknown>): Vec2[][] {
  const [W, H] = [above(sizeOf(s, a.width, "width"), "width"), above(sizeOf(s, a.height, "height"), "height")];
  const boxes: { name: string; box: Box }[] = [];
  /** Per side, along it from left to right or bottom to top. */
  const at: Record<string, { from: number; to: number; deep: number }[]> = { left: [], right: [], top: [], bottom: [] };
  const corner: Record<string, { w: number; h: number }> = {};
  for (const [i, n] of listOf(a.notches, "notches").entries()) {
    const name = `notches[${i}]`;
    only(n, ["at", "width", "height", "from"], name);
    const where = String(n.at);
    if (!(PLACES as readonly string[]).includes(where)) throw bad(`"${name}.at" must be one of ${PLACES.join(", ")}.`, name);
    const [w, h] = [above(sizeOf(s, n.width, `${name}.width`), `${name}.width`), above(sizeOf(s, n.height, `${name}.height`), `${name}.height`)];
    if (where.includes("-")) {
      if (n.from !== undefined) throw bad(`"${name}" is at a corner, so it takes no "from".`, name);
      const [x0, y0] = [where.endsWith("left") ? 0 : W - w, where.startsWith("bottom") ? 0 : H - h];
      corner[where] = { w, h };
      boxes.push({ name, box: { x0, y0, x1: x0 + w, y1: y0 + h } });
    } else {
      const flat = where === "top" || where === "bottom";
      const [long, size] = flat ? [W, w] : [H, h];
      if (n.from === undefined) throw bad(`Say where "${name}" is with from: the distance from the ${flat ? "left" : "bottom"} edge of the panel to the notch, or "middle".`, name);
      const from = n.from === "middle" ? (long - size) / 2 : sizeOf(s, n.from, `${name}.from`);
      if (!(from > 0 && from + size < long)) throw bad(`"${name}" doesn't fit on that side${from === 0 ? ". One at a corner is named by it, like top-left" : ""}.`, name);
      at[where].push({ from, to: from + size, deep: flat ? h : w });
      boxes.push({ name, box: where === "bottom" ? { x0: from, x1: from + w, y0: 0, y1: h } : where === "top" ? { x0: from, x1: from + w, y0: H - h, y1: H } : where === "left" ? { x0: 0, x1: w, y0: from, y1: from + h } : { x0: W - w, x1: W, y0: from, y1: from + h } });
    }
  }
  const windows = listOf(a.openings, "openings").map((o, i) => {
    const name = `openings[${i}]`;
    only(o, ["x", "y", "width", "height"], name);
    const [x, y, w, h] = [sizeOf(s, o.x, `${name}.x`), sizeOf(s, o.y, `${name}.y`), above(sizeOf(s, o.width, `${name}.width`), `${name}.width`), above(sizeOf(s, o.height, `${name}.height`), `${name}.height`)];
    if (!(x > 0 && y > 0 && x + w < W && y + h < H)) throw bad(`"${name}" doesn't lie inside the panel. What reaches an edge is a notch.`, name);
    const box = { x0: x, y0: y, x1: x + w, y1: y + h };
    boxes.push({ name, box });
    return box;
  });
  for (const { name, box: b } of boxes) if (b.x1 - b.x0 >= W || b.y1 - b.y0 >= H) throw bad(`"${name}" is as large as the panel. Give the size of what is left.`, name);
  boxes.forEach((p, i) => boxes.slice(i + 1).forEach((q) => {
    if (p.box.x0 <= q.box.x1 && q.box.x0 <= p.box.x1 && p.box.y0 <= q.box.y1 && q.box.y0 <= p.box.y1) throw bad(`"${p.name}" and "${q.name}" meet. They must stay apart.`, p.name);
  }));
  // Around the outside, counter-clockwise, each side beginning behind its corner.
  const side = (name: string, start: string, along: (t: number, deep: number) => Vec2, long: number, back: boolean): Vec2[] => {
    const c = corner[start];
    const cuts = at[name].map((n) => (back ? { from: long - n.to, to: long - n.from, deep: n.deep } : n)).sort((p, q) => p.from - q.from);
    // The corner before this side: two sides of its notch, or one point.
    const first = c ? (name === "top" || name === "bottom" ? [along(0, c.h), along(c.w, c.h), along(c.w, 0)] : [along(0, c.w), along(c.h, c.w), along(c.h, 0)]) : [along(0, 0)];
    return [...first, ...cuts.flatMap((n) => [along(n.from, 0), along(n.from, n.deep), along(n.to, n.deep), along(n.to, 0)])];
  };
  const outer = [
    ...side("bottom", "bottom-left", (t, d) => ({ x: t, y: d }), W, false),
    ...side("right", "bottom-right", (t, d) => ({ x: W - d, y: t }), H, false),
    ...side("top", "top-right", (t, d) => ({ x: W - t, y: H - d }), W, true),
    ...side("left", "top-left", (t, d) => ({ x: d, y: H - t }), H, true),
  ];
  return [outer, ...windows.map((b) => [{ x: b.x0, y: b.y0 }, { x: b.x0, y: b.y1 }, { x: b.x1, y: b.y1 }, { x: b.x1, y: b.y0 }])];
}

type Base = Pick<FoldedPanel, "rings" | "holes" | "fold" | "bend" | "count" | "mark" | "doubts"> & { from?: string };
const settled = (f: ReturnType<typeof foldsFor>) => (f === null ? { fold: null } : f === "none" ? { fold: { left: 0, right: 0, top: 0, bottom: 0 } } : { fold: f.fold, ...(f.bend === undefined ? {} : { bend: f.bend }) });

/** A panel that is on the drawing already, with everything that is known about it. */
function fromDrawing(s: SessionLike, g: PartGroup): Base {
  const kinds = kindsOf(g.parts);
  if (kinds.length > 1) throw new CommandError("no_result", `The ${g.parts.length} panels with number ${g.mark} are not alike: they have different sizes, shapes or holes. Give each kind its own number first.`, { panel: g.mark });
  const [p] = kinds[0];
  const folds = g.parts.map((q) => foldsOf(s.doc, q.panel.e));
  if (new Set(folds.map((f) => JSON.stringify(f))).size > 1) throw new CommandError("no_result", `The edges of panel ${g.mark} fold back on some of them and not on others. Give the folds.`, { panel: g.mark });
  if (p.holes.some((h) => h.d < 1.5)) throw new CommandError("no_result", `Nobody has said how wide the holes of panel ${g.mark} are.`, { panel: g.mark });
  const doubts = [...new Set(g.parts.flatMap((q) => originOf(q.panel.e)?.doubt ?? []))];
  if (g.parts.some((q) => q.panel.holes.some((h) => h.circles.some((c) => c.tags?.includes(DOUBT_TAG))))) doubts.push("Places of holes are not certain.");
  return { mark: g.mark, count: g.parts.length, rings: p.rings, holes: p.holes.map((h) => ({ c: h.c, d: h.d, ...(h.fixed ? { fixed: true } : {}) })), ...settled(folds[0]), doubts, from: "the panels on the drawing" };
}
function fromList(s: SessionLike, a: Record<string, unknown>, panel: string): Base {
  const list = a.list as CutList;
  const mine = list.pieces.filter((p) => !p.out && plain(p.id) === plain(panel));
  if (!mine.length) throw new CommandError("not_found", `There is no panel ${panel} in this cut list. There are: ${list.sizes.slice(0, 30).map((q) => q.id).join(", ")}${list.sizes.length > 30 ? " and more" : ""}.`, { panel });
  const { shape } = mine[0];
  const [x0, y0] = [Math.min(...shape.map((p) => p.x)), Math.min(...shape.map((p) => p.y))];
  const ring = shape.map((p) => ({ x: p.x - x0, y: p.y - y0 }));
  const given = foldsFor(s.doc, (a.pdf as { print?: string } | undefined)?.print, typeof a.color === "string" ? a.color : undefined);
  const doubts = [...new Set(mine.flatMap((p) => p.doubt ?? []))];
  return { mark: mine[0].id, count: mine.length, rings: [ringArea(ring) < 0 ? ring.reverse() : ring], holes: [], ...(given === null && list.fold ? { fold: list.fold } : settled(given)), doubts, from: "the cut list" };
}

register({
  name: "draw.foldedPanel",
  summary:
    "The shop drawing of one panel in one step, ready for the cutting file: the flat piece at full size with its corners cut out, the lines to fold along on a layer that isn't cut through, notches, holes, dimensions of the flat size and the face, the number with the quantity, and notes. " +
    "Give the size of the visible face with width and height, or leave them out and give panel: the number of a panel on the drawing (from cutlist.draw, panels.read or by hand), or with --pdf and --color one in the cut list of a PDF. " +
    "Folds are only what is given with fold, left, right, top and bottom: each is what that side adds to the sheet. What nobody gave is never assumed: it isn't drawn, stands in red on the drawing and in notGiven. Seen from the finished face. Then panels.cut makes the files for the shop, or export.cut one DXF.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      panel: { type: "string", description: "The number of the panel, like P-3. Without a size it says which panel to take." },
      width: L("Width of the visible face."),
      height: L("Height of the visible face."),
      fold: L("What the folded edge adds on every side, as whoever ordered it said. 0: none. left, right, top and bottom go before it."),
      ...Object.fromEntries(SIDES.map((k) => [k, L(`What the folded edge at the ${k} adds.`)])),
      second: L('What a second fold adds to that, inward behind the face, on every side that folds: fold 1" and second 1/2" make the sheet 1 1/2" larger there. Left out: edges fold once.'),
      ...Object.fromEntries(SIDES.map((k) => [SECOND[k], L(`The second fold at the ${k} only. 0: that side folds once.`)])),
      notchFold: L("What the folded edges of notches and openings add. They fold once. Left out: drawn without, and said so."),
      bend: L("What one fold takes off, when the shop has said it. It moves the fold lines inside by half of it."),
      clearance: L("How far the folded edges at the top and bottom stop short of the corners. Default 4 mm. 0: plain square corners."),
      quantity: { type: "integer", minimum: 1, maximum: 100000, description: "How many to cut." },
      notches: { type: "array", maxItems: 40, items: { type: "object" }, description: 'Pieces cut out of a corner or a side of the face: {at, width, height, from}. at: top-left, top-right, bottom-left, bottom-right, or left, right, top, bottom. from, for a side: how far the notch is from the left edge (from the bottom edge for left and right), or "middle".' },
      openings: { type: "array", maxItems: 40, items: { type: "object" }, description: "Windows inside the face: {x, y, width, height}, x and y from its lower left corner." },
      holes: { type: "array", maxItems: 500, items: { type: "object" }, description: "Holes to drill: {x, y, d, fixed}, from the lower left corner of the face to the middle, d the width. fixed: true for the one that holds the panel in place." },
      list: { type: "object", description: "A counted cut list. The CLI and the app fill it in." },
      pdf: { description: "The PDF of the cut list. With the CLI: a file name." },
      color: { type: "string", description: "The type and color in that cut list, by words of its name in the color key." },
      replace: { type: "boolean", description: "Draw it anew when there is a drawing of a panel with this number already." },
      group: { type: "string", description: "Id for the group (generated when omitted)." },
      layer: { type: "string", description: "Layer id or name for dimensions and words (the active layer when omitted)." },
      tags: { type: "array", items: { type: "string" } },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const layer = layerByRef(s, a.layer ?? s.doc.activeLayerId);
    assertLayerWritable(layer);
    const panel = a.panel === undefined ? null : String(a.panel).replace(/\s+/g, " ").trim();
    if (panel !== null && (!panel || panel.length > 40)) throw bad('"panel" must be a number like P-3.', "panel");
    const sized = a.width !== undefined || a.height !== undefined;
    let base: Base;
    if (sized) {
      if (a.width === undefined || a.height === undefined) throw bad("Give both width and height of the visible face.", a.width === undefined ? "width" : "height");
      base = { mark: panel, count: null, rings: faceOf(s, a), holes: [], fold: null, doubts: [] };
    } else {
      if (!panel) throw bad("Give the size of the visible face with width and height, or the number of a panel with panel.", "width");
      if (a.notches !== undefined || a.openings !== undefined) throw bad("Notches and openings go with width and height. A panel that is taken by its number has its own.", "notches");
      if (a.list !== undefined) base = fromList(s, a, panel);
      else {
        const g = drawnParts(s.doc, s.index.ctx).groups.find((x) => plain(x.mark) === plain(panel));
        if (!g) throw new CommandError("not_found", `There is no panel ${panel} on this drawing. Give its size with width and height, or say which cut list it is in with pdf and color.`, { panel });
        base = fromDrawing(s, g);
      }
    }
    const { rings } = base;

    // ---- Folds: only what was said ----
    const first: Partial<PerSide> = Object.fromEntries(SIDES.flatMap((k) => (base.fold?.[k] === undefined ? [] : [[k, firstOf(base.fold, k)]])));
    const all = a.fold === undefined ? undefined : sizeOf(s, a.fold, "fold", MAX_FOLD);
    for (const k of SIDES) {
      if (a[k] !== undefined) first[k] = sizeOf(s, a[k], k, MAX_FOLD);
      else if (all !== undefined) first[k] = all;
    }
    const fold: Partial<CutFold> = joinFolds(first, secondArgs(a, first, (v, name) => sizeOf(s, v, name, MAX_FOLD), base.fold));
    const bend = a.bend === undefined ? base.bend : sizeOf(s, a.bend, "bend", 50);
    const holes = [...base.holes, ...listOf(a.holes, "holes").map((h, i) => {
      const name = `holes[${i}]`;
      only(h, ["x", "y", "d", "fixed"], name);
      if (h.d === undefined) throw bad(`Give the width of "${name}" with d.`, name);
      const [c, d] = [{ x: sizeOf(s, h.x, `${name}.x`), y: sizeOf(s, h.y, `${name}.y`) }, above(sizeOf(s, h.d, `${name}.d`, MAX_HOLE), `${name}.d`)];
      if (!pointInRings(c, rings) || depthIn(rings, c) < d / 2) throw bad(`"${name}" reaches over an edge of the panel. x and y go from the lower left corner of the visible face.`, name);
      return { c, d, ...(h.fixed === true ? { fixed: true } : {}) };
    })];
    holes.forEach((p, i) => { if (holes.slice(i + 1).some((q) => Math.hypot(p.c.x - q.c.x, p.c.y - q.c.y) < (p.d + q.d) / 2)) throw bad("Two holes run into each other.", "holes"); });
    const p: FoldedPanel = {
      mark: base.mark, count: a.quantity === undefined ? base.count : (a.quantity as number), rings, holes, doubts: base.doubts,
      fold: Object.keys(fold).length ? fold : null,
      ...(a.notchFold === undefined ? {} : { inner: sizeOf(s, a.notchFold, "notchFold", MAX_FOLD) }),
      ...(bend === undefined ? {} : { bend }),
      ...(a.clearance === undefined ? {} : { clear: sizeOf(s, a.clearance, "clearance", 50) }),
    };

    const old = p.mark ? flatPieces(s.doc, s.index.ctx).filter((f) => f.mark && plain(f.mark) === plain(p.mark!)) : [];
    if (old.length && a.replace !== true) throw bad(`There is a drawing of panel ${p.mark} already. Say replace: true to draw it anew.`, "replace");
    const groups = new Set(old.map((f) => f.group));
    const gone = new Set(s.doc.entities.filter((e) => old.some((f) => f.e.id === e.id) || e.groups?.some((g) => groups.has(g))).map((e) => e.id));
    const held = new Set(s.doc.layers.filter((l) => l.locked).map((l) => l.id));
    if (s.doc.entities.some((e) => gone.has(e.id) && (e.locked || held.has(e.layerId)))) throw new CommandError("locked", "The drawing of this panel is locked. Unlock it first.");
    const group = typeof a.group === "string" && a.group ? a.group : newId("g");
    if (s.doc.entities.some((e) => !gone.has(e.id) && e.groups?.includes(group))) throw bad(`A group with id "${group}" already exists.`, "group");
    try {
      const r = drawFoldedPanel(s.doc, s.index.ctx, p, { newId, layerId: layer.id, group, tags: a.tags === undefined ? [] : tagsArg(a.tags), gone });
      s.commit(r.patch);
      const text = (mm: number) => lengthText(mm, isImperial(s.doc.units) ? "in" : "mm");
      const size = (w: number, h: number) => ({ width: +w.toFixed(3), height: +h.toFixed(3), text: `${text(w)} x ${text(h)}` });
      const { box } = r.flat;
      const deep = Math.max(0, ...SIDES.map((k) => fold[k] ?? 0));
      const { width, height } = r.facts.face;
      const warnings = [
        ...(deep && Math.min(width, height) < 3 * deep ? [`The face is narrow for edges of ${text(deep)}: ask the shop whether it can be folded.`] : []),
        ...r.facts.doubts.map((d) => `Not certain: ${d}`),
      ];
      return {
        ...(p.mark ? { panel: p.mark } : {}), ...(p.count === null ? {} : { quantity: p.count }), ...(base.from ? { from: base.from } : {}),
        face: size(width, height), flat: size(box.x1 - box.x0, box.y1 - box.y0),
        folds: r.facts.folds ?? "not given", foldLines: r.flat.folds.length, holes: holes.length,
        ...(r.facts.missing.length ? { notGiven: r.facts.missing } : {}),
        ...(r.sheet ? { sheet: r.sheet } : {}), group, created: r.shapes.map((e) => e.id),
        ...(warnings.length ? { warnings } : {}),
        next: "panels.cut makes the files for the shop, seen from the back when edges fold. export.cut makes one DXF as drawn, seen from the finished face.",
      };
    } catch (e) {
      if (e instanceof FoldedPanelProblem) throw new CommandError("no_result", e.message);
      throw e;
    }
  },
});
