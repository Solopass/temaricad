// Opening a 3D view from the selection, and putting a new or changed one on the drawing.
import { type SolidsRecipe, MAX_SOLIDS, countSolids, pictureOf } from "../kernel/solidItems";
import { postNotice } from "./notices";
import { addPatch } from "./ops";
import { canEditLayer, canSelect } from "./selection";
import { type FoundView, pictureBox, redrawPatch, viewOf, viewShapes } from "./solidViews";
import { newId, useDocumentStore } from "./useDocumentStore";

const store = () => useDocumentStore.getState();

/** Shows the 3D View window: for the selected view, or for a new one when no view is selected. */
export function openSolidView() {
  window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "view3d.open" }));
}

/** Shows the 3D Wall window for a new wall, or the selected view in its own window. */
export function openWallView() {
  window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "wall3d.open" }));
}

/** The one view in the selection. null = none; a text says why it can't be opened. */
export function selectedView(): FoundView | string | null {
  const { doc, selection } = store();
  const seen = new Map<string, FoundView | "changed">();
  for (const e of doc.entities) {
    const g = selection.has(e.id) ? e.groups?.at(-1) : undefined;
    if (!g || seen.has(g)) continue;
    const v = viewOf(doc, e);
    if (v) seen.set(g, v);
  }
  if (!seen.size) return null;
  if (seen.size > 1) return "Select one 3D view at a time to change it.";
  const [v] = seen.values();
  if (v === "changed") return "This 3D view was changed by hand (reshaped, or shapes added to or removed from its group), so it can't be redrawn.";
  if (v.members.some((e) => !canSelect(doc, e))) return "Part of this 3D view is locked, or on a hidden or locked layer. Unlock it and show its layers first.";
  return v;
}

/** Why this can't be drawn, or null when it can. */
export function recipeProblem(recipe: SolidsRecipe): string | null {
  const n = countSolids(recipe.solids);
  if (!n) return "Add a piece first.";
  if (n > MAX_SOLIDS) return `A 3D view holds at most ${MAX_SOLIDS} pieces, counting repeats. This has ${n}.`;
  const { doc } = store();
  const shut = recipe.solids.find((s) => s.layer && doc.layers.some((l) => l.id === s.layer) && !canEditLayer(doc, s.layer));
  if (shut) return `Layer "${doc.layers.find((l) => l.id === shut.layer)!.name}" is locked or frozen.`;
  return null;
}

/** Redraws `view`, or draws a new one with its middle at `at`. False when it couldn't. */
export function applySolidView(view: FoundView | null, recipe: SolidsRecipe, at: { x: number; y: number }): boolean {
  const { doc, commit, setSelection } = store();
  try {
    const problem = recipeProblem(recipe);
    if (problem) throw new Error(problem);
    if (view) {
      const { patch, shapes } = redrawPatch(doc, view, recipe, newId);
      commit(patch);
      setSelection(shapes.map((e) => e.id));
      return true;
    }
    if (!canEditLayer(doc, doc.activeLayerId)) throw new Error("The active layer is locked or frozen.");
    const pic = pictureOf(recipe);
    if (!pic.areas.length) throw new Error("Nothing of these pieces can be seen.");
    const box = pictureBox(pic);
    const m = { a: 1, b: 0, c: 0, d: 1, e: at.x - (box.minX + box.maxX) / 2, f: at.y - (box.minY + box.maxY) / 2 };
    const ents = viewShapes(doc, recipe, pic, m, { newId, layerId: doc.activeLayerId, groups: [newId("g")], tags: [] });
    commit(addPatch(doc, recipe.wall ? "3D Wall" : "3D View", ents));
    setSelection(ents.map((e) => e.id));
    return true;
  } catch (e) {
    postNotice((e as Error).message, "error");
    return false;
  }
}
