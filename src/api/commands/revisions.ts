// Revisions: the list in the title block, and the clouds and triangles that show what changed.
import type { Vec2 } from "../../kernel/vec";
import { REVISION_SHOWS, type RevisionShow, marksOf, revisionShow } from "../../state/revisionMarks";
import { changeRevision, latestRevision, markRevision, nextRevision, outlineAround, removeRevision, revisionPlaces, revisionRows, startRevision, today } from "../../state/revisions";
import { boxOf } from "../../state/sheetIndex";
import { CommandError, pointArg, register } from "../registry";
import { type SessionLike, newId } from "../session";
import { reading } from "./solids";

const NO = { type: "string", description: "Number of the revision, as in the list." };
const POINT = '[x, y], "x,y" or {x, y}; each coordinate is mm or unit text.';
const textOf = (v: unknown) => (v === undefined ? undefined : String(v).trim());

function known(s: SessionLike, no: unknown): string {
  const n = String(no).trim();
  const have = [...revisionRows(s.doc).map((r) => r.no), ...marksOf(s.doc).map((m) => m.no)];
  if (!have.includes(n)) throw new CommandError("not_found", `No revision "${n}". ${have.length ? `There are ${[...new Set(have)].join(", ")}.` : "Start one with revisions.add."}`, { argument: "no" });
  return n;
}

/** What a revision has on the drawing. */
function told(s: SessionLike, no: string) {
  const show = revisionShow(s.doc, no);
  return { ...(show ? { show } : {}), ...revisionPlaces(s.doc, no) };
}

register({
  name: "revisions.list",
  summary: "The revisions of the drawing, oldest first, with how many marks each has, how much of them shows (cloud, triangle or none) and on which sheets they are.",
  mutates: false,
  args: { type: "object", properties: {}, additionalProperties: false },
  run(s) {
    const rows = revisionRows(s.doc);
    const lost = [...new Set(marksOf(s.doc).map((m) => m.no))].filter((no) => !rows.some((r) => r.no === no));
    return { revisions: rows.map((r) => ({ ...r, ...told(s, r.no) })), ...(lost.length ? { notInList: lost.map((no) => ({ no, ...told(s, no) })) } : {}) };
  },
});

register({
  name: "revisions.add",
  summary: "Start a revision: adds a line to the list in the title block. The clouds of earlier revisions are put away and their triangles stay, so that clouds show only what changed last. Then mark the changes with draw.revision.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      text: { type: "string", minLength: 1, description: 'What changed, in a few words: "WINDOW W3 MOVED".' },
      no: { type: "string", description: "Left out: the next one after the last (1, 2, 3 or A, B, C)." },
      date: { type: "string", description: "Left out: today, as 2026-01-31." },
    },
    required: ["text"],
    additionalProperties: false,
  },
  run(s, a) {
    if (!textOf(a.text)) throw new CommandError("bad_args", '"text" must say what changed.', { argument: "text" });
    const row = { no: textOf(a.no) ?? nextRevision(s.doc), date: textOf(a.date) ?? today(), text: textOf(a.text)! };
    s.commit(reading("no", () => startRevision(s.doc, row, newId)));
    return row;
  },
});

register({
  name: "revisions.edit",
  summary: "Change a revision: its number (the marks change along), date or words, or how much of its marks shows. show: cloud (with the triangle), triangle (alone, as usual for earlier revisions) or none.",
  mutates: true,
  args: {
    type: "object",
    properties: { no: NO, to: { type: "string", minLength: 1, description: "Its new number." }, date: { type: "string" }, text: { type: "string" }, show: { enum: [...REVISION_SHOWS] } },
    required: ["no"],
    additionalProperties: false,
  },
  run(s, a) {
    const no = known(s, a.no);
    if (Object.keys(a).length < 2) return { ...revisionRows(s.doc).find((r) => r.no === no), no, ...told(s, no) };
    if (a.show !== undefined && !marksOf(s.doc).some((m) => m.no === no)) throw new CommandError("bad_args", `Revision ${no} has no marks to show.`, { argument: "show" });
    const change = { to: textOf(a.to), date: textOf(a.date), text: textOf(a.text), show: a.show as RevisionShow | undefined };
    s.commit(reading("no", () => changeRevision(s.doc, no, change, newId)));
    const now = change.to ?? no;
    return { ...revisionRows(s.doc).find((r) => r.no === now), no: now, ...told(s, now) };
  },
});

register({
  name: "revisions.remove",
  summary: "Take a revision out of the list, with all its clouds and triangles.",
  mutates: true,
  args: { type: "object", properties: { no: NO }, required: ["no"], additionalProperties: false },
  run(s, a) {
    const no = known(s, a.no);
    const { marks } = told(s, no);
    s.commit(removeRevision(s.doc, no));
    return { removed: no, marks };
  },
});

register({
  name: "draw.revision",
  summary:
    "Mark what a revision changed: a cloud with a numbered triangle beside it. Give around (ids or groups that changed), box (two opposite corners) or points (an outline); or at alone, for a triangle without a cloud. " +
    "Sizes follow the scale of the sheet that shows the place. The number must be in the list: start one with revisions.add. Marks go on their own layer.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      around: { type: "array", minItems: 1, items: { type: "string" }, description: "Ids of objects or groups; one cloud goes around all of them." },
      box: { type: "array", minItems: 2, maxItems: 2, items: {}, description: `Two opposite corners: ${POINT}` },
      points: { type: "array", minItems: 3, items: {}, description: "Corners of an outline around the change." },
      at: { description: `Middle of the triangle: ${POINT} Left out: beside the cloud, where it covers least.` },
      no: { type: "string", description: "Left out: the last one in the list." },
      arc: { type: "number", minimum: 1, maximum: 50, description: "Width of the arcs in paper mm. Default 4 to 10, by the size of the cloud." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const { doc } = s;
    const ways = ["around", "box", "points"].filter((k) => a[k] !== undefined);
    if (ways.length > 1 || (!ways.length && a.at === undefined)) throw new CommandError("bad_args", "Give one of around, box and points, or at alone.");
    const row = a.no === undefined ? latestRevision(doc) : revisionRows(doc).find((r) => r.no === textOf(a.no));
    if (!row) throw new CommandError("not_found", a.no === undefined ? "The drawing has no revisions yet. Start one with revisions.add." : `No revision "${String(a.no)}" in the list. Start it with revisions.add.`, { argument: "no" });
    const list = (k: string) => (a[k] as unknown[]).map((p, i) => pointArg(p, doc.units, `${k}[${i}]`));
    let outline: Vec2[] | undefined;
    if (a.points) outline = list("points");
    else if (a.box) {
      const [p, q] = list("box");
      outline = [p, { x: q.x, y: p.y }, q, { x: p.x, y: q.y }];
    } else if (a.around) {
      const ids = a.around as string[];
      const missing = ids.find((id) => !doc.entities.some((e) => e.id === id || e.groups?.includes(id)));
      if (missing !== undefined) throw new CommandError("not_found", `No object or group with id "${missing}".`, { argument: "around", id: missing });
      const b = boxOf(doc, s.index.ctx, ids);
      if (!b) throw new CommandError("bad_args", "These objects have no size to go around.", { argument: "around" });
      outline = outlineAround(doc, b);
    }
    const made = reading(ways[0] ?? "at", () => markRevision(doc, s.index, row.no, { outline, ...(a.at === undefined ? {} : { at: pointArg(a.at, doc.units, "at") }), arc: a.arc as number | undefined }, newId));
    s.commit(made.patch);
    return { no: row.no, group: made.group, created: made.shapes.map((e) => e.id), sheets: revisionPlaces(s.doc, row.no, made.group).sheets };
  },
});
