// Titles under views, the marks that point to them, and gridlines (state/viewMarks).
import { MARK_TAGS } from "../../kernel/openingTags";
import type { BBox, Entity } from "../../kernel/types";
import { addPatch, replacePatch } from "../../state/ops";
import { boxOf } from "../../state/sheetIndex";
import { LOOKS, type Look, type MarkSpec, type ViewTitle, findTitle, gridLabels, gridShapes, markShapes, nextNumber, sheetOfTitle, titleShapes, viewTitles } from "../../state/viewMarks";
import { CommandError, assertLayerWritable, layerByRef, lengthArg, pointArg, register } from "../registry";
import { type SessionLike, newId } from "../session";

const POINT = '[x, y], "x,y" or {x, y}; each coordinate is mm or unit text.';
const IDS = (what: string) => ({ type: "array", minItems: 1, items: { type: "string" }, description: what });
const LAYER = { type: "string", description: "Layer id or name (the active layer when omitted). Its scale sets the size." };
const COLOR = { type: "string", pattern: "^#[0-9a-fA-F]{6}$" };

function makeOn(s: SessionLike, a: Record<string, unknown>) {
  const layer = layerByRef(s, a.layer === undefined ? s.doc.activeLayerId : a.layer);
  assertLayerWritable(layer);
  return { layer, newId, ...(a.color === undefined ? {} : { color: a.color as string }) };
}
function boxOfIds(s: SessionLike, ids: unknown, argument: string): BBox {
  const list = ids as string[];
  const missing = list.find((id) => !s.doc.entities.some((e) => e.id === id || e.groups?.includes(id)));
  if (missing !== undefined) throw new CommandError("not_found", `No object or group with id "${missing}".`, { argument, id: missing });
  const b = boxOf(s.doc, s.index.ctx, list);
  if (!b) throw new CommandError("bad_args", "These objects have no size.", { argument });
  return b;
}
const told = (s: SessionLike, t: ViewTitle) => ({ group: t.group, number: t.number, name: t.name, sheet: sheetOfTitle(s.doc, t) ?? null });
const words = (v: unknown, name: string, most: number) => {
  const t = String(v).trim();
  if (!t || t.length > most || /[\r\n]/.test(t)) throw new CommandError("bad_args", `"${name}" must be one line of 1 to ${most} letters.`, { argument: name });
  return t;
};

register({
  name: "views.list",
  summary: "The titled views of the drawing with their numbers, names and the sheets that show them, and how many marks point to each.",
  mutates: false,
  args: { type: "object", properties: {}, additionalProperties: false },
  run(s) {
    const titles = viewTitles(s.doc);
    const marks = (t: ViewTitle) => new Set(s.doc.entities.flatMap((e) => (e.kind === "text" && e.view?.of !== undefined && findTitle(titles, e.view.of) === t ? [e.groups?.at(-1) ?? e.id] : []))).size;
    return { views: titles.map((t) => ({ ...told(s, t), marks: marks(t) })) };
  },
});

/** The one titled view that is meant, by group, name or number. */
function titleRef(s: SessionLike, asked: string): ViewTitle | undefined {
  const titles = viewTitles(s.doc);
  const title = findTitle(titles, asked);
  const twice = titles.filter((t) => [t.name, t.number].some((w) => w.toLowerCase() === asked.toLowerCase()));
  if (!title && twice.length > 1) throw new CommandError("bad_args", `${twice.length} views are called "${asked}". Give the group of the one you mean: ${twice.map((t) => `${t.group} (${t.name}, sheet ${sheetOfTitle(s.doc, t) ?? "-"})`).join(", ")}.`, { argument: "view" });
  return title;
}

register({
  name: "views.edit",
  summary: "Give a titled view another number or name. The marks that point to it follow.",
  mutates: true,
  args: {
    type: "object",
    properties: { view: { type: ["string", "number"], description: "Its group, its name, or its number when only one view has that." }, number: { type: ["string", "number"] }, name: { type: "string" } },
    required: ["view"],
    additionalProperties: false,
  },
  run(s, a) {
    if (a.number === undefined && a.name === undefined) throw new CommandError("bad_args", 'Give "number", "name" or both.');
    const t = titleRef(s, words(a.view, "view", 80));
    if (!t) throw new CommandError("not_found", `No view is called "${a.view}". views.list tells what there is.`, { argument: "view" });
    const next = { number: a.number === undefined ? undefined : words(a.number, "number", 8), name: a.name === undefined ? undefined : words(a.name, "name", 80) };
    const changes = s.doc.entities.flatMap((e): [Entity, Entity][] => {
      if (e.kind !== "text" || !e.view || e.view.of !== undefined || e.groups?.at(-1) !== t.group) return [];
      const text = e.view.part === "number" ? next.number : e.view.part === "name" ? next.name : undefined;
      return text === undefined || text === e.text ? [] : [[e, { ...e, text }]];
    });
    if (changes.length) {
      assertLayerWritable(layerByRef(s, t.layerId));
      s.commit(replacePatch("Change View Title", changes));
    }
    return { ...told(s, viewTitles(s.doc).find((x) => x.group === t.group)!), changed: changes.length > 0 };
  },
});

register({
  name: "draw.viewTitle",
  summary:
    'Put a title under a view, as on professional sheets: its number in a circle, its name over a line, and its scale. The scale follows the window that shows it. Marks made with draw.mark point to it and follow its number and sheet. Change number or name later with views.edit. Named "view title".',
  mutates: true,
  args: {
    type: "object",
    properties: {
      name: { type: "string", description: "Such as FLOOR PLAN or SOUTH ELEVATION." },
      number: { type: ["string", "number"], description: "Such as 1, or A for a section. Default: the next free number on its sheet." },
      at: { description: `Left end of the title: ${POINT}` },
      under: IDS("Or the objects or groups of the view: the title goes below their lower left corner."),
      scale: { type: "string", maxLength: 40, description: 'Other words in place of the scale, such as "NOT TO SCALE"; "" for none.' },
      layer: LAYER,
      color: COLOR,
    },
    required: ["name"],
    additionalProperties: false,
  },
  run(s, a) {
    if ((a.at === undefined) === (a.under === undefined)) throw new CommandError("bad_args", 'Give either "at" or "under", for where the title goes.');
    const make = makeOn(s, a);
    const name = words(a.name, "name", 80);
    const k = make.layer.scale || 1;
    const box = a.under === undefined ? null : boxOfIds(s, a.under, "under");
    const at = box ? { x: box.minX, y: box.minY - 14 * k } : pointArg(a.at, s.doc.units, "at");
    const number = a.number === undefined ? nextNumber(s.doc, make.layer.id, at) : words(a.number, "number", 8);
    const { group, shapes, width } = titleShapes(s.doc, { number, name, at, ...(a.scale === undefined ? {} : { scale: (a.scale as string).trim() }) }, make);
    s.commit(addPatch(s.doc, "View Title", shapes));
    const t = viewTitles(s.doc).find((x) => x.group === group)!;
    return { ...told(s, t), created: shapes.map((e) => e.id), bbox: { minX: at.x, minY: at.y - 5.5 * k, maxX: at.x + width * k, maxY: at.y + 6.5 * k } };
  },
});

register({
  name: "draw.mark",
  summary:
    "Put a mark that sends the reader to another view: the number of that view over the number of its sheet. section: a cut line from, to, with an arrow at both ends the way it looks. elevation: at, and the way it looks. detail: at, and around or center with radius for the dashed line around what is enlarged. " +
    'The numbers follow by themselves when the view or its sheet gets another number. The view may be drawn later. Named "section mark", "elevation mark" or "detail mark".',
  mutates: true,
  args: {
    type: "object",
    properties: {
      kind: { enum: ["section", "elevation", "detail"] },
      view: { type: ["string", "number"], description: "The view it points to: the group of its title, its name (SOUTH ELEVATION), or its number when only one view has that." },
      from: { description: `section: start of the cut line. ${POINT}` },
      to: { description: "section: its end." },
      look: { enum: Object.keys(LOOKS), description: "section, elevation: the way it looks on the page." },
      whole: { type: "boolean", description: "section: draw the whole cut line and not only its ends." },
      at: { description: "elevation, detail: middle of the circle." },
      small: { type: "boolean", description: "elevation: a smaller circle, as usual inside rooms." },
      around: IDS("detail: objects or groups the dashed rectangle goes around."),
      center: { description: "detail: or the middle of a dashed circle." },
      radius: { type: ["number", "string"], description: "detail: its radius." },
      layer: LAYER,
      color: COLOR,
    },
    required: ["kind", "view"],
    additionalProperties: false,
  },
  run(s, a) {
    const make = makeOn(s, a);
    const kind = a.kind as MarkSpec["kind"];
    const uses = { section: ["from", "to", "look", "whole"], elevation: ["at", "look", "small"], detail: ["at", "around", "center", "radius"] };
    const other = ["from", "to", "look", "whole", "at", "small", "around", "center", "radius"].find((k) => a[k] !== undefined && !uses[kind].includes(k));
    if (other) throw new CommandError("bad_args", `A ${kind} mark takes no "${other}", only ${uses[kind].join(", ")}.`, { argument: other });
    const point = (k: string) => {
      if (a[k] === undefined) throw new CommandError("bad_args", `A ${kind} mark needs "${k}".`, { argument: k });
      return pointArg(a[k], s.doc.units, k);
    };
    const look = () => {
      if (a.look === undefined) throw new CommandError("bad_args", `A ${kind} mark needs "look": up, down, left or right.`, { argument: "look" });
      return a.look as Look;
    };
    const asked = words(a.view, "view", 80);
    const title = titleRef(s, asked);
    const of = title?.group ?? asked;
    let spec: MarkSpec;
    if (kind === "section") {
      const [from, to] = [point("from"), point("to")];
      const [dx, dy] = [to.x - from.x, to.y - from.y];
      if (Math.hypot(dx, dy) < 1e-6) throw new CommandError("bad_args", "The cut line has no length.", { argument: "to" });
      const l = LOOKS[look()];
      if (Math.abs(dx * l.y - dy * l.x) < Math.hypot(dx, dy) * 0.1) throw new CommandError("bad_args", `This cut line runs ${a.look}, so it can't look that way. Look to one of its sides.`, { argument: "look" });
      spec = { kind, of, from, to, look: look(), whole: a.whole === true };
    } else if (kind === "elevation") spec = { kind, of, at: point("at"), look: look(), small: a.small === true };
    else {
      if (a.around !== undefined && a.center !== undefined) throw new CommandError("bad_args", 'Give either "around" or "center" with "radius".', { argument: "center" });
      if ((a.center === undefined) !== (a.radius === undefined)) throw new CommandError("bad_args", '"center" and "radius" go together.', { argument: "radius" });
      const pad = 2 * (make.layer.scale || 1);
      const b = a.around === undefined ? undefined : boxOfIds(s, a.around, "around");
      const r = a.radius === undefined ? 0 : lengthArg(a.radius, s.doc.units, "radius");
      if (a.radius !== undefined && !(r > 0)) throw new CommandError("bad_args", '"radius" must be greater than zero.', { argument: "radius" });
      spec = { kind, of, at: point("at"), ...(b ? { around: { minX: b.minX - pad, minY: b.minY - pad, maxX: b.maxX + pad, maxY: b.maxY + pad } } : {}), ...(r ? { round: { center: point("center"), r } } : {}) };
    }
    const { group, shapes } = markShapes(spec, make);
    s.commit(addPatch(s.doc, `${kind[0].toUpperCase()}${kind.slice(1)} Mark`, shapes));
    return {
      group,
      name: MARK_TAGS[kind],
      ...(title ? { view: told(s, title) } : { note: `No view is called "${asked}" yet. The mark fills in its numbers once draw.viewTitle has made it.` }),
      created: shapes.map((e) => e.id),
    };
  },
});

register({
  name: "draw.grid",
  summary: 'Draw the gridlines of a building with their circles: upright lines at the places in x with the circles above, level lines at those in y with the circles at the left. By default 1, 2, 3 across and A, B, C up the side, without I and O. Named "gridline".',
  mutates: true,
  args: {
    type: "object",
    properties: {
      x: { type: "array", minItems: 1, maxItems: 200, items: { type: ["number", "string"] }, description: "Where the upright lines stand: x of each, from left to right." },
      y: { type: "array", minItems: 1, maxItems: 200, items: { type: ["number", "string"] }, description: "Where the level lines lie: y of each, from the bottom up." },
      xLabels: { type: "array", items: { type: "string" }, description: "Other labels, one for each line." },
      yLabels: { type: "array", items: { type: "string" } },
      lettersAcross: { type: "boolean", description: "Letters across and numbers up the side." },
      of: IDS("What the lines belong to. Default: all walls, else the whole drawing on the layers that show."),
      whole: { type: "boolean", description: "Default true: the lines run through the plan. false: only beside it." },
      gap: { type: "number", minimum: 4, maximum: 200, description: "Paper mm from the plan to the circles. Default 30, clear of the outside dimensions." },
      layer: LAYER,
      color: COLOR,
    },
    additionalProperties: false,
  },
  run(s, a) {
    if (a.x === undefined && a.y === undefined) throw new CommandError("bad_args", 'Give "x", "y" or both: the places of the lines.');
    const make = makeOn(s, a);
    const across = a.lettersAcross === true;
    const lines = (k: "x" | "y", letters: boolean) => {
      const at = ((a[k] ?? []) as unknown[]).map((v, i) => lengthArg(v, s.doc.units, `${k}[${i}]`)).sort((p, q) => p - q);
      if (at.some((v, i) => i && v - at[i - 1] < 1e-6)) throw new CommandError("bad_args", `Two lines of "${k}" are in the same place.`, { argument: k });
      const own = a[`${k}Labels`] as string[] | undefined;
      if (own && own.length !== at.length) throw new CommandError("bad_args", `"${k}Labels" has ${own.length} labels for ${at.length} lines.`, { argument: `${k}Labels` });
      const labels = own?.map((w, i) => words(w, `${k}Labels[${i}]`, 6)) ?? gridLabels(at.length, letters ? "letters" : "numbers");
      return at.map((v, i) => ({ at: v, label: labels[i] }));
    };
    const [x, y] = [lines("x", across), lines("y", !across)];
    const shown = new Set(s.doc.layers.filter((l) => l.visible && !l.frozen).map((l) => l.id));
    const seen = s.doc.entities.filter((e) => shown.has(e.layerId) && !e.bufferOf);
    const walls = seen.filter((e) => e.kind === "wall");
    const ids = (a.of as string[] | undefined) ?? (walls.length ? walls : seen).map((e) => e.id);
    const span = (list: { at: number }[]) => [list[0]?.at ?? 0, list.at(-1)?.at ?? 0];
    const found = ids.length ? boxOfIds(s, ids, "of") : { minX: span(x)[0], maxX: span(x)[1], minY: span(y)[0], maxY: span(y)[1] };
    // A line outside the walls still gets the others to cross it.
    const box = { minX: Math.min(found.minX, ...x.map((l) => l.at)), maxX: Math.max(found.maxX, ...x.map((l) => l.at)), minY: Math.min(found.minY, ...y.map((l) => l.at)), maxY: Math.max(found.maxY, ...y.map((l) => l.at)) };
    const { group, shapes } = gridShapes({ x, y, box, whole: a.whole !== false, gap: (a.gap ?? 30) as number }, make);
    s.commit(addPatch(s.doc, "Gridlines", shapes));
    return { group, x: x.map((l) => l.label), y: y.map((l) => l.label), created: shapes.map((e) => e.id) };
  },
});
