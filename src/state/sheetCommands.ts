// Layout ▸ Sheet Index and Update Sheet References, for the open drawing.
import { execute } from "../api/registry";
import { activeLayout } from "./layouts";
import { postNotice } from "./notices";
import { activeScale, sheetBounds } from "./sheetModel";
import { storeSession } from "./storeSession";
import { useDocumentStore } from "./useDocumentStore";

const run = (name: string, args: Record<string, unknown>) => {
  const r = execute(storeSession, name, args);
  if (!r.ok) postNotice(r.error?.message ?? "That didn't work.", "error");
  return r.ok ? (r.data as Record<string, unknown>) : null;
};

/** A table of all sheets, in the upper left corner of what the open sheet shows. */
export function insertSheetIndex() {
  const { doc } = useDocumentStore.getState();
  const vp = activeLayout(doc)?.viewports[0];
  const page = sheetBounds(doc);
  const k = activeScale(doc);
  const at = vp ? [vp.cx - (vp.w / 2 - 10) * vp.scale, vp.cy + (vp.h / 2 - 10) * vp.scale] : [page.minX + 15 * k, page.maxY - 15 * k];
  const made = run("sheets.index", { at });
  if (made) useDocumentStore.getState().setSelection(useDocumentStore.getState().doc.entities.filter((e) => e.groups?.includes(made.group as string)).map((e) => e.id));
}

export function updateSheetRefs() {
  const r = run("sheets.update", {});
  if (r) postNotice(r.indexes || r.layouts ? "The sheet index and the references to details are up to date." : "Nothing to change: everything was up to date.");
}
