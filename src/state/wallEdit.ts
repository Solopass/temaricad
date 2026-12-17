// Door swing, from the menu or the shortcut. The swing grip does the same for one opening.
import type { Entity, WallEntity } from "../kernel/types";
import { WALL_STYLES, wallStyleRef } from "../kernel/wallStyles";
import { replacePatch } from "./ops";
import { editableSelected } from "./selection";
import { useDocumentStore } from "./useDocumentStore";

/** Toggle the swing of every opening on the selected walls. */
export function flipDoorSwings() {
  const { doc, selection } = useDocumentStore.getState();
  const pairs: [Entity, Entity][] = [];
  for (const e of editableSelected(doc, selection)) {
    if (e.kind !== "wall" || !e.openings?.length) continue;
    const after: WallEntity = { ...e, openings: e.openings.map((o) => ({ ...o, swingFlip: !o.swingFlip })) };
    pairs.push([e, after]);
  }
  if (pairs.length) useDocumentStore.getState().commit(replacePatch("Flip Door Swing", pairs));
}

/** Give the selected walls a built-in assembly (thickness becomes the layer total), or clear it with null. */
export function setWallStyle(styleId: string | null) {
  const { doc, selection } = useDocumentStore.getState();
  const preset = styleId ? wallStyleRef(styleId) : undefined;
  if (styleId && !preset) return;
  const pairs: [Entity, Entity][] = [];
  for (const e of editableSelected(doc, selection)) {
    if (e.kind !== "wall") continue;
    const after: WallEntity = { ...e };
    if (preset) {
      after.assembly = { name: preset.name, layers: preset.layers.map((l) => ({ ...l })) };
      after.thickness = preset.layers.reduce((t, l) => t + l.thickness, 0);
    } else delete after.assembly;
    // Already in this style: no undo step for it.
    if (JSON.stringify(e.assembly ?? null) !== JSON.stringify(after.assembly ?? null) || e.thickness !== after.thickness) pairs.push([e, after]);
  }
  if (pairs.length) useDocumentStore.getState().commit(replacePatch(preset ? "Wall Style" : "Plain Wall", pairs));
}

export const WALL_STYLE_CHOICES = WALL_STYLES.map((s) => ({ id: s.id, name: s.name }));
