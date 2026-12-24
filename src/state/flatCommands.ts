// Arrange ▸ Panel Flat Patterns: draws the patterns of the selected panel layout. There is nothing to ask: they come from
// the layout, and follow it.
import { host } from "../api/host";
import { execute } from "../api/registry";
import { postNotice } from "./notices";
import { flatsFor, placeFlats } from "./panelFlats";
import { viewsFor } from "./panelViews";
import { selectedPanels } from "./panels";
import { canEditLayer } from "./selection";
import { storeSession } from "./storeSession";
import { newId, useDocumentStore } from "./useDocumentStore";

export function drawFlatPatterns() {
  const { doc, selection, index, commit } = useDocumentStore.getState();
  const all = doc.entities.filter((e) => e.kind === "polyline" && e.panels);
  const found = selectedPanels(doc, selection) ?? (all.length === 1 ? selectedPanels(doc, new Set([all[0].id])) : null);
  if (typeof found === "string") return postNotice(found);
  if (!found) return postNotice(all.length ? "Select the panel layout first." : "There is no panel layout in this drawing. Make one with Arrange ▸ Panel Layout.");
  const id = found.carrier.groups!.at(-1)!;
  if (flatsFor(doc, id).length) return postNotice("This layout has flat patterns already. They follow it when you change the layout.");
  const layer = doc.layers.find((l) => l.id === doc.activeLayerId);
  if (!layer || !canEditLayer(doc, layer.id)) return postNotice("The active layer is locked or frozen.", "error");
  try {
    const made = placeFlats(doc, index.ctx, found.layout, id, null, { newId, layerId: layer.id, k: layer.scale || 1, groups: [newId("g")] }, undefined);
    commit(made.patch);
    if (made.sheet) postNotice(made.sheet);
    host().emit("fit");
  } catch (e) {
    postNotice((e as Error).message, "error");
  }
}

/** Arrange ▸ Wall Sections and Fastening Layout: like the flat patterns, there is nothing to ask. */
export function drawPanelView(kind: "sections" | "fixings") {
  const { doc, selection } = useDocumentStore.getState();
  const all = doc.entities.filter((e) => e.kind === "polyline" && e.panels);
  const found = selectedPanels(doc, selection) ?? (all.length === 1 ? selectedPanels(doc, new Set([all[0].id])) : null);
  if (typeof found === "string") return postNotice(found);
  if (!found) return postNotice(all.length ? "Select the panel layout first." : "There is no panel layout in this drawing. Make one with Arrange ▸ Panel Layout.");
  const id = found.carrier.groups!.at(-1)!;
  if (viewsFor(doc, id, kind).length) return postNotice(`This layout has ${kind === "sections" ? "wall sections" : "a fastening layout"} already. ${kind === "sections" ? "They follow" : "It follows"} it when you change the layout.`);
  const r = execute(storeSession, `draw.${kind}`, { layout: id });
  if (!r.ok) return postNotice(r.error?.message ?? "That didn't work.", "error");
  const { sheet } = r.data as { sheet?: string };
  if (sheet) postNotice(sheet);
  host().emit("fit");
}
