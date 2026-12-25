// What a replay looks for in the drawing itself.
import { store } from "../sweep/world";

const wall = () => store().doc.entities.flatMap((e) => (e.kind === "polyline" && e.view3d?.wall ? [e.view3d.wall] : []));

/** One wall in 3D whose layers have a label with their thickness: all of them, or `last`, which has to be at the very back. */
export function layerNotes(last?: string): boolean {
  const walls = wall(), notes = store().doc.entities.flatMap((e) => (e.kind === "text" && e.callout?.on ? [{ part: e.callout.on.part, text: e.text }] : []));
  const layers = walls[0]?.layers ?? [], back = layers.at(-1);
  if (walls.length !== 1 || (last && back?.name !== last)) return false;
  return (last ? [back] : layers).every((l) => notes.some((n) => n.part === l?.name && /\d/.test(n.text)));
}

/** How many rooms' labels the drawing has. */
export const roomLabels = () => store().doc.entities.filter((e) => e.kind === "text" && e.room).length;
