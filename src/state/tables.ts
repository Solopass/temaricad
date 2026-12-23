// Tables in the drawing: a group of texts and lines. The first text carries what the table is made from,
// so it can be opened, changed and drawn again where it stands.
import { layoutTable } from "../kernel/table";
import type { CadDocument, Entity, Id, TableSpec, TextEntity } from "../kernel/types";
import { type Vec2, add, rotate, sub } from "../kernel/vec";
import type { Op, Patch } from "./ops";
import { canSelect } from "./selection";

const LINE_PEN = 0.18;

export interface TableLook {
  newId(): Id;
  layerId: Id;
  /** The scale of that layer. */
  k: number;
  /** Outermost first; the last one is the table's own group. */
  groups: Id[];
  tags?: string[];
  color?: string;
  rotation?: number;
}

/** The shapes of a table with its top left corner at `at`. */
export function tableShapes(t: TableSpec, at: Vec2, look: TableLook): Entity[] {
  const pic = layoutTable(t);
  const turn = look.rotation ?? 0;
  const put = (p: Vec2) => add(at, rotate({ x: p.x * look.k, y: p.y * look.k }, turn));
  const base = () => ({ id: look.newId(), layerId: look.layerId, groups: look.groups, ...(look.tags?.length ? { tags: look.tags } : {}) });
  const color = look.color ? { color: look.color } : {};
  const texts = pic.texts.map((x): TextEntity => {
    const style = { ...color, ...(x.bold ? { bold: true as const } : {}) };
    return { ...base(), kind: "text", position: put(x.at), text: x.text, height: x.height, rotation: turn, align: x.align, ...(Object.keys(style).length ? { style } : {}) };
  });
  const lines = pic.lines.map(([a, b]): Entity => ({ ...base(), kind: "line", a: put(a), b: put(b), style: { ...color, penWeight: LINE_PEN } }));
  texts[0] = { ...texts[0], table: { ...t, corner: rotate(sub(at, texts[0].position), -turn), shapes: texts.length + lines.length } };
  return [...texts, ...lines];
}

export interface FoundTable {
  carrier: TextEntity;
  members: Entity[];
  spec: TableSpec;
  /** Top left corner. */
  at: Vec2;
}

/** The table this object belongs to. "changed" when shapes were added to its group or taken out of it by hand, or it was mirrored. */
export function tableOf(doc: CadDocument, e: Entity | undefined): FoundTable | "changed" | null {
  const group = e?.groups?.at(-1);
  if (!group) return null;
  const members = doc.entities.filter((x) => x.groups?.at(-1) === group);
  const carriers = members.filter((x): x is TextEntity => x.kind === "text" && !!x.table);
  if (!carriers.length) return null;
  const [carrier] = carriers;
  const { corner, shapes, ...spec } = carrier.table!;
  const first = layoutTable(spec).texts[0];
  // A mirrored table reads from the other end, so it can't be drawn again either.
  if (carriers.length > 1 || members.length !== shapes || carrier.align !== first.align) return "changed";
  // A table that was scaled has larger letters now; everything else grows with them.
  const s = carrier.height / first.height;
  const grown: TableSpec = Math.abs(s - 1) < 1e-9 ? spec : { ...spec, height: spec.height * s, ...(spec.widths ? { widths: spec.widths.map((w) => w * s) } : {}), ...(spec.gap === undefined ? {} : { gap: spec.gap * s }) };
  return { carrier, members, spec: grown, at: add(carrier.position, rotate({ x: corner.x * s, y: corner.y * s }, carrier.rotation)) };
}

/** Draw a table again from a changed description, in its place in the drawing order. */
export function redrawTable(doc: CadDocument, t: FoundTable, spec: TableSpec, newId: () => Id): { patch: Patch; shapes: Entity[] } {
  const { carrier } = t;
  const layer = doc.layers.find((l) => l.id === carrier.layerId);
  const shapes = tableShapes(spec, t.at, { newId, layerId: carrier.layerId, k: layer?.scale ?? 1, groups: carrier.groups!, tags: carrier.tags, color: carrier.style?.color, rotation: carrier.rotation });
  const gone = new Set(t.members.map((e) => e.id));
  const start = doc.entities.findIndex((e) => gone.has(e.id));
  const removes: Op[] = doc.entities.flatMap((entity, index) => (gone.has(entity.id) ? [{ op: "remove" as const, entity, index }] : [])).reverse();
  return { patch: { label: "Change Table", ops: [...removes, ...shapes.map((entity, i): Op => ({ op: "add", entity, index: start + i }))] }, shapes };
}

/** Shows the Table window: for the selected table, or for a new one. */
export function openTable() {
  window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "table.open" }));
}

/** The table in the selection; a text says why it can't be opened. */
export function selectedTable(doc: CadDocument, selection: ReadonlySet<Id>): FoundTable | string | null {
  const t = tableOf(doc, doc.entities.find((e) => selection.has(e.id) && !!e.groups?.length && tableOf(doc, e)));
  if (t === "changed") return "This table was changed by hand (things added to or removed from its group, or mirrored), so it can't be drawn again.";
  if (t?.members.some((e) => !canSelect(doc, e))) return "Part of this table is locked, or on a hidden or locked layer. Unlock it first.";
  return t;
}
