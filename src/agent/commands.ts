// Agent tools that run the `tcad` commands (src/api/commands) on the open drawing.
// The adapter adds what those commands leave out: the agent's undo label, its stricter
// limits (checked by each tool first), and one undo step for a whole call, or no change.
import { execute } from "../api/commands";
import { NEVER_SAVED, UNDO_LIMIT, type SessionLike } from "../api/session";
import { snapshotStore, storeSession } from "../state/storeSession";
import { useDocumentStore } from "../state/useDocumentStore";
import { type Args, type Handler, drawable, editable, fail, findLayer, guardEditable, idsArg, layerScaleOf, numArg, obj, onlyKeys, pointArg, round, sizeWarnings, store } from "./common";
import { AGENT_LABEL, WALL_STYLE_IDS } from "./toolDefs";

/** The open drawing, with every step named as the agent's: its undo and ownObjects go by that name. */
const agentSession: SessionLike = Object.create(storeSession, {
  commit: { value: (p: Parameters<SessionLike["commit"]>[0]) => storeSession.commit({ ...p, label: AGENT_LABEL + p.label }) },
});

type RunCommand = (command: string, args: Args) => unknown;

/** Run `fn` for each item of a[key] as one undo step called `label`. If one fails, nothing in the call is done. */
function asOneStep<T>(a: Args, key: string, max: number, label: string, fn: (item: Args, run: RunCommand) => T): T[] {
  guardEditable(store().doc);
  const items = a[key];
  if (!Array.isArray(items) || !items.length || items.length > max) return fail(`'${key}' must be an array of 1 to ${max} items`);
  const { undoStack: before, savedTop } = store();
  const restore = snapshotStore();
  const run: RunCommand = (command, args) => {
    const r = execute(agentSession, command, args);
    return r.ok ? r.data : fail(r.error.message);
  };
  const out: T[] = [];
  for (const [i, raw] of items.entries()) {
    try {
      out.push(fn(obj(raw, "item"), run));
    } catch (e) {
      if (store().undoStack !== before) restore();
      fail(`${key}[${i}]: ${(e as Error).message} (nothing in this call was done)`);
    }
  }
  const had = new Set(before);
  const added = store().undoStack.filter((p) => !had.has(p));
  if (added.length) {
    const undoStack = [...before, { label: AGENT_LABEL + label, ops: added.flatMap((p) => p.ops) }].slice(-UNDO_LIMIT);
    // As in commitPatch: a saved state that fell off the full stack can't be reached by undo any more.
    const lost = undoStack.length <= before.length && (savedTop === null || (savedTop !== NEVER_SAVED && !undoStack.includes(savedTop)));
    useDocumentStore.setState({ undoStack, savedTop: lost ? NEVER_SAVED : savedTop });
  }
  return out;
}

interface RoomResult {
  id: string;
  name: string;
  area: number | null;
  areaText: string | null;
}

export const COMMAND_HANDLERS: Record<string, Handler> = {
  tag_rooms(a) {
    onlyKeys(a, ["rooms"], "tag_rooms");
    const rooms = asOneStep(a, "rooms", 100, "room tags", (r, run) => {
      const changing = r.id !== undefined;
      onlyKeys(r, changing ? ["id", "name", "at", "showArea"] : ["name", "at", "labelAt", "size", "showArea"], "room");
      const { doc } = store();
      const at = pointArg(r, "at", !changing);
      const args: Args = { ...(r.name === undefined ? {} : { name: r.name }), ...(at ? { at } : {}), ...(r.showArea === undefined ? {} : { showArea: r.showArea }) };
      let done: RoomResult;
      if (changing) {
        if (!Object.keys(args).length) fail("Give name, at or showArea to change");
        const [e] = editable(doc, idsArg({ ids: [r.id] }));
        done = run("room.update", { id: e.id, ...args }) as RoomResult;
        // The command would keep the name and drop the area.
        if (at && done.area === null) fail("'at' is not inside a closed room. Close the gaps in the walls or pick another point.");
      } else {
        const layer = findLayer(doc, doc.activeLayerId) ?? fail("There is no layer to draw on.");
        drawable(layer);
        const labelAt = pointArg(r, "labelAt", false);
        // The command takes paper mm; the agent works in model mm.
        const height = r.size === undefined ? {} : { height: numArg(r, "size", { pos: true }) / layerScaleOf(doc, layer.id) };
        done = run("room.tag", { ...args, ...(labelAt ? { labelAt } : {}), ...height }) as RoomResult;
      }
      return done.id;
    });
    // Read at the end: a later item may have changed an earlier one.
    const data = execute(agentSession, "room.list");
    const all = data.ok ? (data.data as { rooms: RoomResult[] }).rooms : [];
    const ids = new Set(rooms);
    return { rooms: all.filter((r) => ids.has(r.id)).map((r) => ({ id: r.id, name: r.name, ...(r.area === null ? {} : { areaMm2: round(r.area), area: r.areaText }) })), ...sizeWarnings() };
  },

  set_wall_style(a) {
    onlyKeys(a, ["walls"], "set_wall_style");
    const changed = asOneStep(a, "walls", 100, "wall style", (w, run) => {
      onlyKeys(w, ["ids", "style"], "wall");
      if (typeof w.style !== "string" || ![...WALL_STYLE_IDS, "none"].includes(w.style)) fail(`'style' must be one of ${[...WALL_STYLE_IDS, "none"].join(", ")}`);
      // Stricter than the command, which also takes walls on a hidden layer.
      const ids = editable(store().doc, idsArg(w)).map((e) => e.id);
      if (!ids.length) fail("'ids' is empty");
      return (run("wall.style", { ids, ...(w.style === "none" ? { clear: true } : { style: w.style }) }) as { changed: string[] }).changed;
    });
    const ids = new Set(changed.flat());
    return { changed: store().doc.entities.flatMap((e) => (e.kind === "wall" && ids.has(e.id) ? [{ id: e.id, thickness: round(e.thickness) }] : [])) };
  },
};
