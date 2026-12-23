// What ties the sheets of a set together: the sheet index, and the sheet number in the circles that point to details.
import { type PrimContext, entityBBox } from "../kernel/prims";
import type { BBox, CadDocument, Id, PolylineEntity, TableSpec } from "../kernel/types";
import { detailLetter } from "../kernel/panelDetails";
import { around } from "./fitSheet";
import type { Op, Patch } from "./ops";
import { panelsOf, redrawPanels } from "./panels";
import { redrawTable, tableOf } from "./tables";
import { sheetList, sheetNumber } from "./titleBlock";

const BLANK = "-";
export const indexRows = (doc: CadDocument): string[][] => [["SHEET", "TITLE"], ...sheetList(doc).map((s) => [s.number || BLANK, s.title.toUpperCase()])];

/** The box around some groups or shapes; a panel layout brings its table. */
export function boxOf(doc: CadDocument, ctx: PrimContext | undefined, ids: string[]): BBox | null {
  const want = new Set(ids);
  const tables = new Set(doc.entities.flatMap((e) => (e.kind === "text" && e.table?.panels && want.has(e.table.panels) ? [e.groups!.at(-1)!] : [])));
  const boxes = doc.entities.flatMap((e) => (want.has(e.id) || e.groups?.some((g) => want.has(g) || tables.has(g)) ? (entityBBox(e, ctx) ?? []) : []));
  return boxes.length ? around(boxes) : null;
}

/** The drawing after a step that only adds and removes shapes and sets its properties. */
export const after = (doc: CadDocument, patch: Patch): CadDocument =>
  patch.ops.reduce((d, op): CadDocument => {
    if (op.op === "add") return { ...d, entities: [...d.entities.slice(0, op.index), op.entity, ...d.entities.slice(op.index)] };
    if (op.op === "remove") return { ...d, entities: d.entities.filter((e) => e.id !== op.entity.id) };
    return op.op === "docProps" ? { ...d, ...op.after } : d;
  }, doc);

/** The number of the sheet that shows the middle of this box, in the window closest up. */
function sheetShowing(doc: CadDocument, layerId: Id, b: BBox): string | undefined {
  const [x, y] = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2];
  const hits = (doc.layouts ?? []).flatMap((l) =>
    l.viewports.filter((v) => !v.layerOverrides?.[layerId]?.frozen && Math.abs(x - v.cx) <= (v.w * v.scale) / 2 && Math.abs(y - v.cy) <= (v.h * v.scale) / 2).map((v) => ({ l, scale: v.scale })),
  );
  const best = hits.sort((p, q) => p.scale - q.scale)[0];
  return best && sheetNumber(doc, best.l);
}

/** Brings the sheet indexes and the references to details up to date, as one step. Null: nothing to change. */
export function sheetRefs(doc: CadDocument, ctx: PrimContext | undefined, newId: () => Id): { patch: Patch; indexes: number; layouts: number } | null {
  const ops: Op[] = [];
  let now = doc;
  const step = (patch: Patch) => {
    ops.push(...patch.ops);
    now = after(now, patch);
  };
  let [indexes, layouts] = [0, 0];
  for (const e of doc.entities) {
    if (e.kind === "text" && e.table?.sheets) {
      const t = tableOf(now, e);
      const rows = indexRows(doc);
      if (!t || t === "changed" || JSON.stringify(t.spec.rows) === JSON.stringify(rows)) continue;
      step(redrawTable(now, t, { ...t.spec, rows } as TableSpec, newId).patch);
      indexes++;
    }
    if (e.kind === "polyline" && (e.panels?.marks || e.panels?.cuts)) {
      const group = e.groups?.at(-1);
      const sheetOf = (is: (x: PolylineEntity) => boolean) => {
        const set = doc.entities.find((x): x is PolylineEntity => x.kind === "polyline" && !!group && is(x));
        const box = set && entityBBox(set, ctx);
        return box ? sheetShowing(doc, set.layerId, box) : undefined;
      };
      const v = panelsOf(now, now.entities.find((x) => x.id === e.id));
      if (!v || v === "changed") continue;
      const { detailSheet: _old, cuts: old, ...rest } = v.layout;
      // Walls of the same kind of panel may share one set of details.
      const { marks, system } = v.layout;
      const sheet = marks ? (sheetOf((x) => x.panelDetails?.layout === group) ?? sheetOf((x) => x.panelDetails?.system === system && [...marks].every((l) => x.panelDetails!.details.some((d) => detailLetter(d) === l))) ?? v.layout.detailSheet) : undefined;
      const at = sheetOf((x) => x.panelView?.kind === "sections" && x.panelView.layout === group);
      const cuts = old?.map(({ name, x }) => ({ name, x, ...(at ? { sheet: at } : {}) }));
      if (v.layout.detailSheet === sheet && JSON.stringify(cuts) === JSON.stringify(old)) continue;
      step(redrawPanels(now, v, { ...rest, ...(sheet ? { detailSheet: sheet } : {}), ...(cuts ? { cuts } : {}) }, newId).patch);
      layouts++;
    }
  }
  return ops.length ? { patch: { label: "Update Sheet References", ops }, indexes, layouts } : null;
}
