// Arrange ▸ Dimension Floor Plan, Dimension Rooms, Window Types and Inside Walls. There is nothing to ask: dimensions take the building of the selected walls, or all of them.
import { host } from "../api/host";
import { execute } from "../api/registry";
import { isRoomTag } from "./roomTags";
import { postNotice } from "./notices";
import { storeSession } from "./storeSession";
import { useDocumentStore } from "./useDocumentStore";

export const dimensionFloorPlan = () => dimension("draw.planDims");
export const dimensionRooms = () => dimension("draw.roomDims");

function dimension(command: string) {
  const { doc, selection } = useDocumentStore.getState();
  const ids = doc.entities.filter((e) => e.kind === "wall" && selection.has(e.id)).map((e) => e.id);
  draw(command, ids.length ? { ids } : {});
}

/** Views of the inside walls: of the rooms whose names are selected, or of every kitchen, bath and laundry. */
export function drawInteriors() {
  const { doc, selection } = useDocumentStore.getState();
  const rooms = doc.entities.flatMap((e) => (isRoomTag(e) && selection.has(e.id) ? [e.room.name] : []));
  draw("draw.interiors", rooms.length ? { rooms } : {});
}

export const drawTypes = (doors: boolean) => draw("draw.openingTypes", { doors });

function draw(command: string, args: Record<string, unknown>) {
  const r = execute(storeSession, command, args);
  if (!r.ok) return postNotice(r.error.message, "error");
  const { notes } = r.data as { notes?: string[] };
  if (notes?.length) postNotice(notes.join(" "));
  host().emit("fit");
}
