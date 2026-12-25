// Arrange ▸ Dimension Floor Plan. There is nothing to ask: it takes the building of the selected walls, or all of them.
import { host } from "../api/host";
import { execute } from "../api/registry";
import { postNotice } from "./notices";
import { storeSession } from "./storeSession";
import { useDocumentStore } from "./useDocumentStore";

export function dimensionFloorPlan() {
  const { doc, selection } = useDocumentStore.getState();
  const ids = doc.entities.filter((e) => e.kind === "wall" && selection.has(e.id)).map((e) => e.id);
  const r = execute(storeSession, "draw.planDims", ids.length ? { ids } : {});
  if (!r.ok) return postNotice(r.error.message, "error");
  const { notes } = r.data as { notes?: string[] };
  if (notes?.length) postNotice(notes.join(" "));
  host().emit("fit");
}
