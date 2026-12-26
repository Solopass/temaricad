// draw.table: a table, or a spec block with labels on the left and values on the right.
// table.info and table.edit read and change one.
import { MAX_COLUMNS, TABLE_FIELDS, TABLE_LINES, layoutTable, readTable } from "../../kernel/table";
import type { TableSpec } from "../../kernel/types";
import { addPatch } from "../../state/ops";
import { type FoundTable, redrawTable, tableOf, tableShapes } from "../../state/tables";
import { CommandError, assertLayerWritable, editableEntities, entityById, layerByRef, pointArg, register } from "../registry";
import { type SessionLike, newId } from "../session";
import { styleArg } from "./draw";
import { reading } from "./solids";
import { tagsArg } from "./tags";

const CELL = "a cell is text, with \\n for a new line";
const FIELDS = {
  widths: { type: "array", maxItems: MAX_COLUMNS, items: { type: ["number", "null"] }, description: "Width of each column in paper mm; long text wraps to it. null or left out: as wide as its longest text." },
  height: { type: "number", exclusiveMinimum: 0, description: "Text height in paper mm. Default 3." },
  lines: { enum: [...TABLE_LINES], description: "none (default): a spec block; rows: a line under each row; grid: a table with all its lines." },
  title: { type: "string", description: "Bold text above it." },
  header: { type: "boolean", description: "The first row is a bold heading." },
  align: { type: "array", items: { enum: ["left", "center", "right"] }, description: "For each column. Default left." },
  gap: { type: "number", minimum: 0, description: "Extra space between rows, paper mm." },
};

/** `\n` typed as two characters is a line break too. */
const cell = (v: unknown) => (typeof v === "string" ? v.replace(/\\([n\\])/g, (_m, c: string) => (c === "n" ? "\n" : "\\")) : v);
const cells = (rows: unknown) => (Array.isArray(rows) ? rows.map((r) => (Array.isArray(r) ? r.map(cell) : r)) : rows);
const fieldsOf = (a: Record<string, unknown>) => Object.fromEntries(TABLE_FIELDS.filter((k) => a[k] !== undefined).map((k) => [k, k === "rows" ? cells(a[k]) : k === "title" ? cell(a[k]) : a[k]]));

/** Size on the drawing, and the widths columns got. */
const sizeOf = (t: TableSpec, k: number) => {
  const p = layoutTable(t);
  return { width: p.width * k, height: p.height * k, widths: p.widths };
};

register({
  name: "draw.table",
  summary: `Text in columns: a spec block (labels on the left, values on the right), a numbered list, or with lines: grid a table such as a sheet index or schedule. rows is a list of rows, each a list of cells; ${CELL}. Text longer than its column wraps by itself. Change it later with table.edit.`,
  mutates: true,
  args: {
    type: "object",
    properties: {
      rows: { type: "array", minItems: 1, items: { type: "array", items: { type: ["string", "number", "null"] } } },
      at: { description: "The top left corner: [x, y], \"x,y\" or {x, y}." },
      ...FIELDS,
      group: { type: "string", description: "Id for the group (generated when omitted)." },
      layer: { type: "string", description: "Layer id or name (the active layer when omitted)." },
      style: { type: "object", description: "Optional {color}." },
      tags: { type: "array", items: { type: "string" } },
    },
    required: ["rows", "at"],
    additionalProperties: false,
  },
  run(s, a) {
    const at = pointArg(a.at, s.doc.units, "at");
    const layer = layerByRef(s, a.layer ?? s.doc.activeLayerId);
    assertLayerWritable(layer);
    const spec = reading("rows", () => readTable(fieldsOf(a)));
    const group = typeof a.group === "string" && a.group ? a.group : newId("g");
    if (s.doc.entities.some((e) => e.groups?.includes(group))) throw new CommandError("bad_args", `A group with id "${group}" already exists.`, { id: group });
    const k = layer.scale || 1;
    const shapes = tableShapes(spec, at, { newId, layerId: layer.id, k, groups: [group], tags: a.tags === undefined ? [] : tagsArg(a.tags), color: styleArg(a).style?.color });
    s.commit(addPatch(s.doc, "Table", shapes));
    return { group, created: shapes.map((e) => e.id), ...sizeOf(spec, k) };
  },
});

function tableArg(s: SessionLike, ref: unknown): FoundTable {
  const e = s.doc.entities.find((x) => x.groups?.at(-1) === ref) ?? entityById(s, String(ref));
  const t = tableOf(s.doc, e);
  if (!t) throw new CommandError("bad_args", `"${String(ref)}" is not a table made by draw.table.`, { id: ref });
  if (t === "changed") throw new CommandError("bad_args", "This table was changed by hand (things added to or removed from its group, or mirrored), so it can't be drawn again.", { id: ref });
  return t;
}
const ID = { type: "string", description: "The table's group id, or the id of any text or line in it." };

register({
  name: "table.info",
  summary: "What a table made by draw.table holds: its rows and settings.",
  mutates: false,
  args: { type: "object", properties: { id: ID }, required: ["id"], additionalProperties: false },
  run(s, a) {
    const t = tableArg(s, a.id);
    return { group: t.carrier.groups!.at(-1), at: [t.at.x, t.at.y], ...t.spec };
  },
});

register({
  name: "table.edit",
  summary: `Change a table made by draw.table; it is laid out again where it stands. set: [{row, column (both from 0), text}]. add: [{before: a row number, or left out for the end, cells: [...]}]. remove: row numbers. Rows are counted as they were before the change. Or rows: all new ones. The other settings as in draw.table; null takes one off. ${CELL[0].toUpperCase()}${CELL.slice(1)}.`,
  mutates: true,
  args: {
    type: "object",
    properties: {
      id: ID,
      set: { type: "array", minItems: 1, items: { type: "object", properties: { row: { type: "integer", minimum: 0 }, column: { type: "integer", minimum: 0 }, text: { type: ["string", "number"] } }, required: ["row", "column", "text"], additionalProperties: false } },
      add: { type: "array", minItems: 1, items: { type: "object", properties: { cells: { type: "array" }, before: { type: "integer", minimum: 0 } }, required: ["cells"], additionalProperties: false } },
      remove: { type: "array", minItems: 1, items: { type: "integer", minimum: 0 } },
      rows: { type: "array", minItems: 1, items: { type: "array" } },
      ...Object.fromEntries(Object.entries(FIELDS).map(([k, v]) => [k, "type" in v ? { ...v, type: [...[v.type].flat(), "null"] } : { ...v, enum: [...v.enum, null] }])),
    },
    required: ["id"],
    additionalProperties: false,
  },
  run(s, a) {
    const t = tableArg(s, a.id);
    const { id: _id, set, add, remove, ...rest } = a;
    const lists = [set, add, remove].some((v) => v !== undefined);
    if (!lists && !Object.keys(rest).length) throw new CommandError("bad_args", "Give set, add, remove, rows or a setting to change.");
    if (lists && rest.rows !== undefined) throw new CommandError("bad_args", '"rows" replaces all rows: don\'t give set, add or remove with it.', { argument: "rows" });
    if (t.spec.openings && (lists || rest.rows !== undefined)) throw new CommandError("bad_args", "The rows of a door or window schedule come from the plan, and would be written over. Change them with draw.schedule, which takes heights, types, remarks and numbers in set.", { id: a.id });
    if (t.spec.rooms && (lists || rest.rows !== undefined)) throw new CommandError("bad_args", "The rows of a room finish schedule come from the rooms, and would be written over. Change them with draw.roomSchedule, which takes finishes, ceiling heights and remarks in set.", { id: a.id });
    editableEntities(s, t.members.map((e) => e.id));
    const old = t.spec.rows;
    const row = (n: unknown, arg: string) => (typeof n === "number" && Number.isInteger(n) && old[n] ? n : (() => { throw new CommandError("not_found", `${arg}: no row ${String(n)}. It has rows 0 to ${old.length - 1}.`, { argument: arg }); })());
    // Checked before the row is filled up to there.
    const column = (n: number, arg: string) => (Number.isInteger(n) && n >= 0 && n < MAX_COLUMNS ? n : (() => { throw new CommandError("bad_args", `${arg}: no column ${n}. Columns count from 0, and a table has at most ${MAX_COLUMNS}.`, { argument: arg }); })());
    const kept: (unknown[] | null)[] = old.map((r) => [...r]);
    for (const [i, c] of ((set ?? []) as { row: number; column: number; text: unknown }[]).entries()) kept[row(c.row, `set[${i}]`)]![column(c.column, `set[${i}]`)] = cell(c.text);
    const added = ((add ?? []) as { cells: unknown[]; before?: number }[]).map((r, i) => ({ at: r.before === undefined ? old.length : row(r.before, `add[${i}].before`), cells: r.cells.map(cell) }));
    for (const [i, n] of ((remove ?? []) as unknown[]).entries()) kept[row(n, `remove[${i}]`)] = null;
    const rows = [...kept, null].flatMap((r, i) => [...added.filter((x) => x.at === i).map((x) => x.cells), ...(r ? [Array.from(r, (c) => c ?? "")] : [])]);
    const next = { ...t.spec, rows, ...fieldsOf(rest) } as Record<string, unknown>;
    for (const [k, v] of Object.entries(next)) if (v === null) delete next[k];
    const spec = reading("rows", () => readTable(next));
    const { patch, shapes } = redrawTable(s.doc, t, spec, newId);
    s.commit(patch);
    return { group: t.carrier.groups!.at(-1), created: shapes.map((e) => e.id), rows: spec.rows.length, ...sizeOf(spec, s.doc.layers.find((l) => l.id === t.carrier.layerId)?.scale || 1) };
  },
});
