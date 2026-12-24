// Words on the sheets themselves, and finding and replacing words anywhere in the drawing.
import type { Layout, TextEntity } from "../../kernel/types";
import { addPatch, removePatch, replacePatch } from "../../state/ops";
import { canSelect } from "../../state/selection";
import { layoutPaper } from "../../state/sheetModel";
import { type FindOptions, type Hit, findText, finder, replaceText } from "../../state/findText";
import { sheetAsDrawing, sheetPatch } from "../../state/sheetText";
import { CommandError, assertLayerWritable, layerByRef, pointArg, register } from "../registry";
import { type SessionLike, newId } from "../session";
import { PLAIN_TEXT, TEXT_LOOK, idArg, readText, styleArg } from "./draw";

const LAYOUT = { type: "string", description: "Layout id or name (see layout.list)." };
const AT = { description: "Baseline anchor point of the first line, paper mm from the lower left corner of the sheet: [x, y], \"x,y\" or {x, y}." };
const LOOK = { ...TEXT_LOOK, layer: { type: "string", description: "Layer id or name." }, style: { type: "object", description: "Optional {color, bold}." } };

function sheetOf(s: SessionLike, ref: unknown): Layout {
  const l = s.doc.layouts?.find((x) => x.id === ref || x.name === ref);
  if (!l) throw new CommandError("not_found", `No layout "${String(ref)}". Try layout.list.`, { layout: ref });
  return l;
}

function wordsOn(s: SessionLike, l: Layout, id: unknown): TextEntity {
  const sheet = sheetAsDrawing(s.doc, l);
  const e = sheet.entities.find((x) => x.id === id);
  if (e?.kind !== "text") throw new CommandError("not_found", `No text "${String(id)}" on "${l.name}" that can be changed. Try sheet.texts.`, { id });
  if (!canSelect(sheet, e)) throw new CommandError("locked", `The text "${e.id}" is locked, or on a locked or hidden layer.`, { id: e.id });
  return e;
}

const offPaper = (s: SessionLike, l: Layout, e: TextEntity) => {
  const { w, h } = layoutPaper(s.doc, l);
  const { x, y } = e.position;
  return x < 0 || y < 0 || x > w || y > h ? { warnings: [`It starts outside the paper, which is ${w.toFixed(0)} x ${h.toFixed(0)} mm.`] } : {};
};

register({
  name: "sheet.text",
  summary: "Put words on a sheet (a layout) itself, such as general notes, at a place in paper mm whatever the scales of its windows. Use \\n for a new line; with `width` the lines of a paragraph break by themselves, and lines that start with \"1. \" hang under their words.",
  mutates: true,
  args: { type: "object", properties: { layout: LAYOUT, text: { type: "string", minLength: 1 }, at: AT, ...LOOK, id: { type: "string" } }, required: ["layout", "text", "at"], additionalProperties: false },
  run(s, a) {
    const l = sheetOf(s, a.layout);
    const layer = layerByRef(s, a.layer ?? s.doc.activeLayerId);
    assertLayerWritable(layer);
    const id = idArg(a.id);
    if (s.doc.entities.some((e) => e.id === id) || s.doc.layouts?.some((x) => [...(x.entities ?? []), ...(x.notes ?? [])].some((e) => e.id === id))) throw new CommandError("bad_args", `An object with id "${id}" already exists.`, { id });
    const e: TextEntity = { id, layerId: layer.id, kind: "text", position: pointArg(a.at, s.doc.units, "at"), ...readText(a, PLAIN_TEXT), ...styleArg(a) };
    s.commit(sheetPatch(s.doc, l.id, addPatch(s.doc, "New Text", [e])));
    return { id, layout: l.name, ...offPaper(s, l, e) };
  },
});

register({
  name: "sheet.texts",
  summary: "The words on a sheet itself that can be changed, with their ids.",
  mutates: false,
  args: { type: "object", properties: { layout: LAYOUT }, required: ["layout"], additionalProperties: false },
  run(s, a) {
    const l = sheetOf(s, a.layout);
    return { layout: l.name, texts: sheetAsDrawing(s.doc, l).entities.map((e) => e.kind === "text" && { id: e.id, text: e.text, at: [e.position.x, e.position.y], height: e.height, align: e.align, ...(e.wrap ? { width: e.wrap } : {}), layer: s.doc.layers.find((x) => x.id === e.layerId)?.name }) };
  },
});

register({
  name: "sheet.text.edit",
  summary: "Change words on a sheet: the text, place, height, width, alignment, layer or style. What is left out stays.",
  mutates: true,
  args: { type: "object", properties: { layout: LAYOUT, id: { type: "string" }, text: { type: "string", minLength: 1 }, at: AT, ...LOOK }, required: ["layout", "id"], additionalProperties: false },
  run(s, a) {
    const l = sheetOf(s, a.layout);
    const e = wordsOn(s, l, a.id);
    const layer = a.layer === undefined ? undefined : layerByRef(s, a.layer);
    if (layer) assertLayerWritable(layer);
    const { wrap: _w, hang: _h, ...rest } = e;
    const next: TextEntity = { ...rest, ...readText(a, e), ...(a.at === undefined ? {} : { position: pointArg(a.at, s.doc.units, "at") }), ...(layer ? { layerId: layer.id } : {}), ...(a.style === undefined ? {} : { style: { ...e.style, ...styleArg(a).style } }) };
    if (JSON.stringify(next) !== JSON.stringify(e)) s.commit(sheetPatch(s.doc, l.id, replacePatch("Edit Text", [[e, next]])));
    return { id: e.id, ...offPaper(s, l, next) };
  },
});

register({
  name: "sheet.text.delete",
  summary: "Take words off a sheet.",
  mutates: true,
  args: { type: "object", properties: { layout: LAYOUT, id: { type: "string" } }, required: ["layout", "id"], additionalProperties: false },
  run(s, a) {
    const l = sheetOf(s, a.layout);
    const e = wordsOn(s, l, a.id);
    s.commit(sheetPatch(s.doc, l.id, removePatch(sheetAsDrawing(s.doc, l), "Delete", [e.id])));
    return { removed: e.id };
  },
});

const FIND = {
  find: { type: "string", minLength: 1, description: "The words, as they are written. A space also finds a line break." },
  matchCase: { type: "boolean", description: "Capitals must be the same too. Default false." },
  wholeWords: { type: "boolean", description: "Not inside longer words. Default false." },
};
const SEARCHED = "text, callouts, room names, dimension texts, tables, symbols, the words on sheets, sheet titles and the title block";

function finding(a: Record<string, unknown>): FindOptions & { find: string } {
  if (typeof a.find !== "string" || !finder(a.find)) throw new CommandError("bad_args", '"find" must have at least one letter or sign.', { argument: "find" });
  return { find: a.find, matchCase: a.matchCase === true, wholeWords: a.wholeWords === true };
}
const told = (s: SessionLike, h: Hit) => ({ text: h.text, count: h.count, where: h.where, ...(h.entity ? { id: h.entity } : {}), ...(h.sheet ? { layout: s.doc.layouts?.find((l) => l.id === h.sheet)?.name } : {}), ...(h.locked ? { locked: h.locked } : {}) });
const total = (hits: Hit[]) => hits.reduce((n, h) => n + h.count, 0);

register({
  name: "text.find",
  summary: `Find words anywhere: ${SEARCHED}.`,
  mutates: false,
  args: { type: "object", properties: FIND, required: ["find"], additionalProperties: false },
  run(s, a) {
    const { find, ...o } = finding(a);
    const hits = findText(s.doc, find, o);
    return { found: total(hits), places: hits.map((h) => told(s, h)) };
  },
});

register({
  name: "text.replace",
  summary: `Replace words everywhere, as one step: ${SEARCHED}. Locked words and words that the program draws from its own settings (panel layouts, details, the sheet index) are left alone and listed in \`skipped\`.`,
  mutates: true,
  args: { type: "object", properties: { ...FIND, replace: { type: "string", description: "The new words; empty takes the old ones out." } }, required: ["find", "replace"], additionalProperties: false },
  run(s, a) {
    const { find, ...o } = finding(a);
    if (typeof a.replace !== "string") throw new CommandError("bad_args", '"replace" must be text.', { argument: "replace" });
    const r = replaceText(s.doc, find, a.replace, o, newId);
    if (r.patch.ops.length) s.commit(r.patch);
    return { replaced: r.count, ...(r.skipped.length ? { skipped: r.skipped.map((h) => told(s, h)) } : {}) };
  },
});
