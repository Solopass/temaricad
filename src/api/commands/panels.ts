// draw.panels: a wall face divided into panels, numbered, with a table of their sizes.
// panels.info and panels.edit read and change it.
import { MATERIAL_IDS } from "../../kernel/materials";
import { ACROSS, CORNER_KINDS, ENDS, FACES, PANEL_FIELDS, type PanelLayout, type PanelPicture, type PanelSystem, SYSTEM_IDS, UP, layoutPanels, newLayoutSettings, readPanels, shapeText, sizeText, systemSettings } from "../../kernel/panels";
import { panelWorkbook } from "../../kernel/panelList";
import { sheetOrder } from "../../kernel/panelOrder";
import type { PolylineEntity } from "../../kernel/types";
import { CHANGED, type FoundPanels, OFF_SHEET, newPanels, panelTables, panelsOf, placePanels, redrawPanels, wallFromShapes } from "../../state/panels";
import { type PartOptions, drawnParts, partFiles, renumber } from "../../state/panelParts";
import { toBase64 } from "../../io/base64";
import { toldSheets, withFullSheets } from "../../state/fullSheets";
import type { CutStock } from "../../kernel/cutFixes";
import { stockArg } from "./cutList";
import { copiedHolesOf, fixingFor } from "../../state/panelViews";
import { SIDES, type Side, cuttingFiles } from "../../io/cutFiles";
import { writeXlsx } from "../../io/xlsx";
import { CommandError, assertLayerWritable, editableEntities, entityById, layerByRef, lengthArg, pointArg, register } from "../registry";
import { type SessionLike, newId } from "../session";
import { reading } from "./solids";
import { tagsArg } from "./tags";

const L = (description: string) => ({ description: `${description} mm or unit text.` });
const FIELDS = {
  width: L("Width of the wall."),
  height: L("Height of the wall."),
  outline: { type: "array", minItems: 3, maxItems: 60, items: {}, description: "For a wall that isn't a rectangle, such as a gable, a sloping top or a stepped one: its corners [[x, y], ...] in order around it, from the left end and the bottom of the wall. Takes the place of width and height. Panels are cut along it." },
  face: { enum: [...FACES], description: "soffit: the underside of an overhang instead of a wall. Draw it as a reflected ceiling plan, the way the floor plan lies: x along the front, y towards the building. The flat patterns are turned over to show the finished face. Openings are then lights and vents, grids cross it, and elevation is the height of the underside. Default wall." },
  tilt: { type: "number", minimum: -60, maximum: 60, description: "Degrees a wall leans from upright, positive when its top leans outwards, or a soffit slopes from level. Give all sizes along the face; levels stay real heights." },
  panelWidth: L("Width of a full panel: its face, without the joint. With even: the widest allowed."),
  panelHeight: L("Height of a full panel. With even: the tallest allowed."),
  joint: L("Space between two panels. The default comes with the system."),
  edge: L("Space between the panels and the edges of the wall. Default 0."),
  gap: L("Space between the panels and an opening. Default: the joint."),
  across: { enum: [...ACROSS], description: "even (default): all the same width, no wider than panelWidth. left: full panels from the left, the cut one at the right; right: the other way round; center: equal cut panels at both ends, never slivers." },
  up: { enum: [...UP], description: "The same for the height: even (default), bottom, top or center." },
  columns: { type: "array", description: "Widths of the first columns from the left, when they differ; full panels follow. Goes with across: left and around: notch." },
  rows: { type: "array", description: "Heights of the first rows from the bottom; full panels follow. Goes with up: bottom and around: notch." },
  around: { enum: ["notch", "joints"], description: "joints (default): joints run along the sides of every opening, so all panels stay rectangles. notch: panels are cut around openings." },
  openings: { type: "array", items: { type: "object" }, description: "Windows and doors: [{x, y, width, height, name, kind}], kind window or door (left out: a door when it stands at the bottom). x and y of the lower left corner, from the lower left corner of the wall." },
  numbers: { enum: ["same", "each"], description: "each (default): every panel has its own number, and the table lists equal panels together. same: panels of one size and shape share a number." },
  prefix: { type: "string", description: "Put before every number, e.g. \"A-\"." },
  start: { type: "integer", minimum: 0, description: "First number. Default 1." },
  sizes: { type: "boolean", description: "Write the size under each number." },
  dims: { type: "boolean", description: "false leaves out the dimensions, which run from joint to joint." },
  color: { type: "string", description: "Colour of the panels, #rrggbb." },
  material: { enum: [...MATERIAL_IDS], description: "Material of the panels." },
  textHeight: { type: "number", exclusiveMinimum: 0, description: "Height of the numbers, paper mm. Default 3. They shrink to fit small panels." },
  name: { type: "string", description: "Name of the wall, for the title, e.g. \"North elevation\"." },
  finish: { type: "string", description: "Finish and colour in words, for the notes, e.g. \"M1 Alzinc Jade\"." },
  system: { enum: [...SYSTEM_IDS], description: "Kind of panel. Sets joint, returns, fold, sheet, trim and weight to usual values, which can each be given too. composite (default): aluminum composite with edges folded back 1\"; phenolic: flat boards, 10 mm; plain: none of these." },
  returns: { type: "array", maxItems: 2, items: {}, description: "Depth of the edges folded back, one fold or two, measured outside. The table then gives flat sizes too. Default for composite: [1\"]." },
  fold: L("What each fold takes off the flat size; found with a test bend. Default for composite: 0.08\"."),
  sheet: { type: "array", minItems: 2, maxItems: 2, items: {}, description: "[width, length] of the sheets the panels are cut from. Panels that don't fit are reported." },
  trim: L("Lost along every edge of a sheet."),
  direction: { enum: ["up", "across"], description: "Which way the finish or grain runs, shown by an arrow on each panel. It runs along the length of a sheet." },
  weight: { type: "number", exclusiveMinimum: 0, description: "Weight of the sheet, kg per m², for the weights in the table." },
  notes: { type: "boolean", description: "false leaves out the title and notes under the drawing." },
  marks: { type: "string", description: "Letters of the close-up details to show in circles, e.g. \"ABCD\". draw.details sets them." },
  grids: { type: "array", items: { type: "object" }, description: "Gridlines of the building that cross the wall, so installers can find each panel: [{name, x}], x from the left end of the wall." },
  levels: { type: "array", items: { type: "object" }, description: "Floors: [{name, y}], y from the bottom of the wall, e.g. {name: \"Level 2\", y: \"14'\"}." },
  corners: { type: "object", properties: Object.fromEntries(ENDS.map((e) => [e, { type: ["object", "null"], properties: { kind: { enum: [...CORNER_KINDS] }, size: {} }, required: ["kind"], additionalProperties: false }])), additionalProperties: false, description: "What happens at the ends of the wall: {left, right}, each {kind, size}. wraps: the end panels go on around an outside corner for size, in one folded piece (composite). covered: the next wall's panels do, and cover the first size of this wall. inside: an inside corner; the panels stop a joint before it. meets: panels of another kind go on in the same plane; these stop a joint before them." },
  cuts: { type: "array", items: { type: "object", properties: { name: { type: "string" }, x: {}, sheet: { type: "string" } }, required: ["name", "x"], additionalProperties: false }, description: "Where the wall is cut for sections: each {name, x from the left end}. draw.sections sets them." },
  elevation: { description: "Height of the bottom of the wall in the building's levels, e.g. 100'. The levels are then written with it. mm or unit text." },
  verified: { type: "boolean", description: "true once the wall and openings were measured on site. Until then a note says not to fabricate. Only set it when the user says so." },
};

const pick = (a: Record<string, unknown>) => Object.fromEntries(PANEL_FIELDS.filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));
const read = (s: SessionLike, raw: unknown) => reading("panels", () => readPanels(raw, (v, name) => lengthArg(v, s.doc.units, name)));

/** The list of panels, in mm and as the table writes them. */
const told = (s: SessionLike, pic: PanelPicture, p: PanelLayout) => {
  const order = sheetOrder(p, pic);
  return {
  ...(order?.sheets.length ? { order: { sheets: order.sheets.length, sheet: order.sheet, used: +order.used.toFixed(3), ...(order.tooLarge.length ? { tooLarge: order.tooLarge } : {}) } } : {}),
  count: pic.panels.length,
  panels: pic.types.map((t) => ({ number: t.mark, count: t.count, width: t.width, height: t.height, flat: t.flat, ...(t.wrap ? { aroundCorner: t.wrap } : {}), ...(t.weight ? { weight: t.weight } : {}), size: `${sizeText(t.width, s.doc.units)} x ${sizeText(t.height, s.doc.units)}`, area: t.area, ...(t.cuts?.length ? { cutOuts: t.cuts } : {}), ...(t.cuts ? {} : { seeDrawing: true }), ...(t.panel.shaped ? { shape: shapeText(t.panel, s.doc.units), corners: t.panel.outer.map((q) => [+(q.x - t.panel.x).toFixed(3), +(q.y - t.panel.y).toFixed(3)]) } : {}) })),
  ...(pic.warnings.length ? { warnings: pic.warnings } : {}),
  };
};

register({
  name: "draw.panels",
  summary:
    "A wall face seen flat, divided into panels with joints between them, as on a layout sheet for wall panels. The program places the panels, cuts them at the edges and around openings, numbers them, and makes a table of numbers, counts and sizes. " +
    "Give width and height, an outline for a wall that isn't a rectangle, or from: shapes already drawn (the largest is the wall, the ones inside it are windows and doors). With face: soffit it lays out the underside of an overhang. Change it later with panels.edit; the numbers and the table follow.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      at: { description: "Where the lower left corner of the wall goes: [x, y], \"x,y\" or {x, y}. Best left out: it then goes on the sheet with its table and notes, clear of the title block, and in an empty drawing the paper grows or the scale gets smaller until all of it fits. With from: where the wall is." },
      from: { type: "array", minItems: 1, items: { type: "string" }, description: "Ids of the outline of a wall and what is in it." },
      ...FIELDS,
      table: { type: "boolean", description: "false leaves out the table. It goes beside or below the wall and can be moved." },
      group: { type: "string", description: "Id for the group (generated when omitted)." },
      layer: { type: "string", description: "Layer id or name (the active layer when omitted)." },
      tags: { type: "array", items: { type: "string" } },
    },
    required: ["panelWidth", "panelHeight"],
    additionalProperties: false,
  },
  run(s, a) {
    const layer = layerByRef(s, a.layer ?? s.doc.activeLayerId);
    assertLayerWritable(layer);
    const drawn = a.from === undefined ? undefined : reading("from", () => wallFromShapes((a.from as string[]).map((id) => entityById(s, id)), s.index.ctx));
    const { at: drawnAt, ...wall } = drawn ?? {};
    const at = a.at === undefined ? (drawnAt ?? null) : pointArg(a.at, s.doc.units, "at");
    const mm = (k: string) => (a[k] === undefined ? undefined : lengthArg(a[k], s.doc.units, k));
    const start = newLayoutSettings({ ...a, panelWidth: mm("panelWidth"), panelHeight: mm("panelHeight") }, s.doc.units, a.system as PanelSystem | undefined);
    // A wall of another size than the one drawn is a plain rectangle again, unless it has an outline of its own.
    if (drawn?.outline && (a.width !== undefined || a.height !== undefined)) throw new CommandError("bad_args", "The wall drawn there isn't a rectangle, so its width and height come from its outline. Leave them out.");
    const p = read(s, { ...start, ...wall, ...pick(a) });
    const group = typeof a.group === "string" && a.group ? a.group : newId("g");
    if (s.doc.entities.some((e) => e.groups?.includes(group))) throw new CommandError("bad_args", `A group with id "${group}" already exists.`, { id: group });
    const look = { newId, layerId: layer.id, k: layer.scale || 1, groups: [group], tags: a.tags === undefined ? [] : tagsArg(a.tags) };
    const made = reading("panels", () => placePanels(s.doc, s.index.ctx, p, at, look, a.table !== false, new Set((a.from as string[] | undefined) ?? [])));
    s.commit(made.patch);
    const [corner] = (made.shapes[0] as PolylineEntity).points;
    const list = told(s, made.pic, p);
    const warnings = [...(list.warnings ?? []), ...(made.off ? [OFF_SHEET] : [])];
    return { group, at: [corner.x, corner.y], ...(made.sheet ? { sheet: made.sheet } : {}), ...(made.table.length ? { table: made.table[0].groups![0] } : {}), created: [...made.shapes, ...made.table].map((e) => e.id), ...list, ...(warnings.length ? { warnings } : {}) };
  },
});

export function panelsArg(s: SessionLike, ref: unknown): FoundPanels {
  const e = s.doc.entities.find((x) => x.groups?.at(-1) === ref) ?? s.doc.entities.find((x) => x.groups?.includes(ref as string) && panelsOf(s.doc, x)) ?? entityById(s, String(ref));
  // Its table stands for the layout too.
  const listed = s.doc.entities.find((x) => x.kind === "text" && x.table?.panels && x.groups?.at(-1) === e.groups?.at(-1));
  const of = listed?.kind === "text" ? s.doc.entities.find((x) => x.groups?.at(-1) === listed.table!.panels) : undefined;
  const v = panelsOf(s.doc, of ?? e);
  if (!v) throw new CommandError("bad_args", `"${String(ref)}" is not a panel layout made by draw.panels.`, { id: ref });
  if (v === "changed") throw new CommandError("bad_args", CHANGED, { id: ref });
  return v;
}
const ID = { type: "string", description: "The layout's group id, or the id of any shape in it or its table." };
export const groupOf = (v: FoundPanels) => v.carrier.groups!.at(-1)!;

register({
  name: "panels.info",
  summary: "What a panel layout is made from (mm), and its list of panels with exact sizes.",
  mutates: false,
  args: { type: "object", properties: { id: ID }, required: ["id"], additionalProperties: false },
  run(s, a) {
    const v = panelsArg(s, a.id);
    // Drawn as a new one would be: nothing is put in the drawing.
    const { pic } = newPanels(s.doc, v.layout, { x: 0, y: 0 }, { newId, layerId: v.carrier.layerId, k: 1, groups: ["g"] }, false);
    const { panels, ...rest } = told(s, pic, v.layout);
    return { group: groupOf(v), at: [v.place.e, v.place.f], layout: v.layout, tables: panelTables(s.doc, groupOf(v)).map((t) => t.carrier.groups!.at(-1)), ...rest, panels };
  },
});

register({
  name: "panels.edit",
  summary: "Change a panel layout made by draw.panels and draw it again where it stands, with its table. Give only what changes, as in draw.panels; null takes a setting off. openings, columns and rows replace the whole list. Panels are numbered again. Words typed into the table by hand are replaced; its look stays, and its place too unless the wall grows over it: then the table, details and flat patterns move out of the way.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      id: ID,
      ...Object.fromEntries(Object.entries(FIELDS).map(([k, v]) => [k, "type" in v ? { ...v, type: [v.type, "null"] } : "enum" in v ? { ...v, enum: [...v.enum, null] } : v])),
      table: { type: "boolean", description: "false removes its table, true adds one." },
    },
    required: ["id"],
    additionalProperties: false,
  },
  run(s, a) {
    const v = panelsArg(s, a.id);
    const change = pick(a);
    if (!Object.keys(change).length && a.table === undefined) throw new CommandError("bad_args", "Give something to change.");
    if (v.layout.outline && a.outline === undefined && (a.width !== undefined || a.height !== undefined)) throw new CommandError("bad_args", "This wall has an outline, which gives its width and height. Give a new outline, or outline: null for a rectangle.");
    // Another kind of panel brings its own sizes.
    const next: Record<string, unknown> = { ...v.layout, ...(a.system ? systemSettings(a.system as PanelSystem, s.doc.units) : {}), ...change };
    for (const [k, x] of Object.entries(next)) if (x === null) k === "joint" ? (next[k] = systemSettings((next.system as PanelSystem | null | undefined) ?? "plain", s.doc.units).joint) : delete next[k];
    const p: PanelLayout = read(s, next);
    editableEntities(s, [...v.members, ...panelTables(s.doc, groupOf(v)).flatMap((t) => t.members)].map((e) => e.id));
    const r = reading("panels", () => redrawPanels(s.doc, v, p, newId, a.table as boolean | undefined));
    s.commit(r.patch);
    const list = told(s, r.pic, p);
    const warnings = [...(list.warnings ?? []), ...(r.off ? [OFF_SHEET] : [])];
    return { group: groupOf(v), created: r.shapes.map((e) => e.id), tables: r.tables, ...list, ...(warnings.length ? { warnings } : {}) };
  },
});

register({
  name: "panels.export",
  summary: "The panel list as an Excel workbook (.xlsx): a row for every panel with its sizes, weight and place on the building, the sheets to order, and which panels are cut from which sheet. Returns base64 in `base64`; on the command line use --out list.xlsx.",
  mutates: false,
  args: { type: "object", properties: { id: ID }, required: ["id"], additionalProperties: false },
  run(s, a) {
    const v = panelsArg(s, a.id);
    const sheets = panelWorkbook(v.layout, layoutPanels(v.layout, s.doc.units), s.doc.units);
    const data = writeXlsx(sheets);
    return { format: "xlsx", sheets: sheets.map((x) => x.name), bytes: data.length, base64: toBase64(data) };
  },
});

function drawnCut(s: SessionLike, o: PartOptions, stock?: CutStock) {
  const d = drawnParts(s.doc, s.index.ctx);
  if (!d.groups.length && !d.flats.length) throw new CommandError("not_found", "There are no numbered panels on this drawing. Read them with panels.read or cutlist.draw, or give the id of a panel layout.");
  const r = partFiles(s.doc, d, o);
  if (!r.files.length) throw new CommandError("no_result", `There is nothing to cut. ${r.left.map((l) => `${l.panels.slice(0, 20).join(", ")}: ${l.why}`).join(" ")}`);
  const { zip, sheets } = withFullSheets(s.doc, r, stock ? { stock } : {});
  return { format: "zip", side: r.side, panels: r.panels, inFiles: r.files.reduce((n, f) => n + f.count, 0), holes: r.holes, layers: r.layers, files: r.files.map((f) => ({ ...f, width: +f.width.toFixed(2), height: +f.height.toFixed(2) })), ...(r.left.length ? { left: r.left.map(({ panels, why }) => ({ panels, why })) } : {}), check: r.check, ...(sheets ? { fullSheets: { ...toldSheets(sheets), list: sheets.files } } : {}), bytes: zip.length, base64: toBase64(zip) };
}

register({
  name: "panels.number",
  summary: "Give drawn panels that share a number and are not cut alike, such as two of one size with different holes, a letter behind it: P-1, P-1A, P-1B. The most common kind keeps the plain number, and the letter goes again once the holes are the same. Only numbers from a cut list change; those that the sheet itself has belong to whoever drew it, so say sheet: true for them. Run it after the holes are done and before panels.cut.",
  mutates: true,
  args: { type: "object", properties: { sheet: { type: "boolean", description: "true: also change numbers that stand on the sheet itself. Only when whoever gave the job agrees." } }, additionalProperties: false },
  run(s, a) {
    const r = renumber(s.doc, drawnParts(s.doc, s.index.ctx), a.sheet === true);
    if (r.ops.length) s.commit({ label: "Number Panels", ops: r.ops });
    return { changed: r.changed };
  },
});

register({
  name: "panels.cut",
  summary:
    "Files for the shop that cuts the panels, as one .zip: a full-size DXF of every panel, unfolded, with a cutting list (Excel) and instructions. Each kind of work has its own layer: CUT, SLIT, VGROOVE (middle of the fold grooves), DRILL, and for phenolic boards RIVET_FIXED and RIVET_SLIDE. The rivet holes come from the fastening layout, so make that first with draw.fixings; without it the files have none. Folded panels are shown from the back, already mirrored, because the grooves are cut from there. " +
    "`layers` lists the layers that something is on. Panels that share a number are one file. Without id: files for the numbered panels that are drawn, from panels.read, cutlist.draw draw.foldedPanel or by hand, with their holes as drawn; `left` names those without a file and why, and `check` what to look at first. When the size of a full sheet is known (sheet, or cutlist.extra), the folder 'Full sheets' has the same panels laid out, a DXF for every way a sheet is cut; what may still change is on sheets of its own that say DO NOT CUT YET. Returns base64 in `base64`; on the command line use --out panels.zip.",
  mutates: false,
  args: {
    type: "object",
    properties: {
      id: { ...ID, description: "The panel layout: its group id, or the id of any shape in it. Default: the numbered panels that are drawn." },
      side: { enum: [...SIDES], description: "Which side the files show. Default: back for panels with folded edges, face for flat ones." },
      units: { enum: ["in", "mm"], description: "Units of the files. Default: inches in a drawing in feet or inches, else mm." },
      hole: L("Width of the hole drilled in inside corners of folded panels; flat panels get inside corners as round as this hole. Default 1/4\" or 6 mm for folded, 1/2\" or 10 mm for flat panels."),
      clipHole: L("Optional diameter of clip mounting holes drilled in folded edges (up to 50 mm) when a fastening layout exists (CLIP_HOLE layer)."),
      sheet: { description: 'Without id: also a file for every full sheet, with the panels laid out on it. The size of a sheet with its unit, like 48" x 96". Default: what cutlist.extra gave for the color of the panels.' },
      gap: { description: "Room for the cutter between two pieces on a sheet, with its unit. Without it the sheets are marked as not to be cut yet." },
      margin: { description: 'What is trimmed off each edge of a full sheet, or stays free there, with its unit; 0 for nothing; edges that differ like 1/4", top=1/2". Without it the sheets are marked as not to be cut yet.' },
      turn: { type: "boolean", description: "true: pieces may lie turned by a quarter on the sheet. Only when the finish has no direction." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const hole = a.hole === undefined ? undefined : lengthArg(a.hole, s.doc.units, "hole");
    if (hole !== undefined && !(hole > 0 && hole <= 50)) throw new CommandError("bad_args", '"hole" must be greater than zero and at most 50 mm.');
    const clipHole = a.clipHole === undefined ? undefined : lengthArg(a.clipHole, s.doc.units, "clipHole");
    if (clipHole !== undefined && !(clipHole > 0 && clipHole <= 50)) throw new CommandError("bad_args", '"clipHole" must be greater than zero and at most 50 mm.');
    if (a.id === undefined) return drawnCut(s, { ...(a.side ? { side: a.side as Side } : {}), ...(a.units ? { unit: a.units as "in" | "mm" } : {}), ...(hole ? { hole } : {}) }, stockArg(a));
    if (["sheet", "gap", "margin", "turn"].some((k) => a[k] !== undefined)) throw new CommandError("bad_args", "Full sheets are for panels drawn with a number. Leave out id, or sheet, gap, margin and turn.", { argument: "sheet" });
    const v = panelsArg(s, a.id);
    const pic = layoutPanels(v.layout, s.doc.units);
    const copiedHoles = copiedHolesOf(s.doc, s.index.ctx, v.carrier, pic);
    const r = cuttingFiles(v.layout, pic, s.doc.units, { ...(copiedHoles.size ? { copiedHoles } : {}), ...(a.side ? { side: a.side as Side } : {}), ...(a.units ? { unit: a.units as "in" | "mm" } : {}), ...(hole ? { hole } : {}), ...(clipHole ? { clipHole } : {}), fixing: fixingFor(s.doc, groupOf(v), v.layout) });
    const warnings = [
      ...(r.left.length ? [`Left out, because their folded edges run into each other: ${r.left.join(", ")}. Make the edges shallower or move a joint.`] : []),
      ...(r.unlike.length ? [`Left out, because the panels with this number have different holes: ${r.unlike.join(", ")}. Number every panel on its own.`] : []),
      ...(r.tooLarge.length ? [`Larger than the sheet: ${r.tooLarge.join(", ")}.`] : []),
      ...(v.layout.system === "phenolic" || r.clips ? [r.fasteners] : []),
      ...(v.layout.verified ? [] : [`The ${v.layout.face ?? "wall"} is not marked as measured on site, so the instructions say not to cut yet.`]),
    ];
    if (!r.files.length) throw new CommandError("bad_args", `There is nothing to cut. ${warnings[0]}`);
    return { format: "zip", side: r.side, ...(r.rivets ? { rivetHoles: r.rivets } : {}), ...(r.clips ? { clipHoles: r.clips } : {}), layers: r.layers, files: r.files.map((f) => ({ ...f, width: +f.width.toFixed(2), height: +f.height.toFixed(2) })), ...(warnings.length ? { warnings } : {}), bytes: r.zip.length, base64: toBase64(r.zip) };
  },
});
