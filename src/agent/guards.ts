// Steps that a local model takes without seeing what they do to the drawing: a layout on top of another one, a room
// built inside a room, a sheet that cuts a drawing in half, a few lines deleted out of a panel layout.
import type { BBox, CadDocument, Entity, Id, PaperViewport, TextEntity, WallEntity } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { bandOffsets } from "../kernel/prims";
import { pointInRings } from "../kernel/regionOps";
import { viewOf } from "../state/solidViews";
import { isRoomName, roomProblems } from "../state/roomCheck";
import { isRoomTag, roomRings } from "../state/roomTags";
import { bboxOf, fail, round, store } from "./common";
import { setOf, setsAmong } from "./madeSets";

const q = (s: string) => JSON.stringify(s);
const meet = (a: BBox, b: BBox, by = 1) => Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX) > by && Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY) > by;

/** The walls of all panel layouts, without their dimensions and lists. */
const faces = (doc: CadDocument) => doc.entities.flatMap((e) => { const box = e.kind === "polyline" && e.panels && !e.bufferOf ? bboxOf([e]) : null; return box ? [{ e, box }] : []; });

/** Refuse a panel layout that came out on top of another one. `id` is the group of the new one. */
export function refuseStacked(group: Id) {
  const all = faces(store().doc);
  const mine = all.find((f) => f.e.groups?.at(-1) === group);
  const under = mine && all.find((f) => f !== mine && meet(f.box, mine.box));
  if (!under) return;
  const name = setOf(under.e)!.name;
  fail(`The panel layout ${q(name)} already stands there, so nothing was drawn. To change it: edit_panels {"name": ${q(name)}, ...what changes}. For a second wall leave out "at": the app finds a free place.`);
}

/** A warning when shapes were drawn by hand on a panel layout: its panels and list don't know about them. */
export function drawnOnPanels(added: Entity[]): string[] {
  const { doc } = store();
  const hits = faces(doc).filter((f) => added.some((e) => { const b = e.kind === "text" || e.kind === "dimension" ? null : bboxOf([e]); return b && meet(b, f.box); }));
  return hits.slice(0, 3).map(({ e }) => {
    const name = setOf(e)!.name;
    return `These shapes lie on the panel layout ${q(name)}, but its panels and its list don't follow them. For a door or window there, undo this and give all openings, the old ones too: edit_panels {"name": ${q(name)}, "openings": [...]}. With only the name it returns the openings it has.`;
  });
}

/** Names or areas of rooms written as plain text, which don't follow the walls and aren't checked. */
export function roomsAsText(added: Entity[]): string[] {
  const { doc, index } = store();
  if (doc.entities.filter((e) => e.kind === "wall" && !e.bufferOf).length < 4) return [];
  const words = added.filter((e): e is TextEntity => e.kind === "text" && !e.room && (AREA.test(e.text) || isRoomName(e.text)) && !!roomRings(e.position, doc, index.ctx));
  if (!words.length) return [];
  return [`${words.slice(0, 6).map((e) => q(e.text.replace(/\s+/g, " "))).join(", ")} ${words.length > 1 ? "are" : "is"} plain text inside a room. Names and areas of rooms come from tag_rooms (add_rooms writes them by itself): the program then works out the area and checks the doors. Delete ${words.slice(0, 20).map((e) => e.id).join(", ")} and use tag_rooms.`];
}
const AREA = /\d\s*(m²|m2|sq\.?\s?(ft|m)\b|sf\b|ft²|square (feet|met))/i;

/** Refuse to take single shapes out of something that one tool draws as a whole. */
export function refusePartial(doc: CadDocument, ents: Entity[]) {
  const ids = new Set(ents.map((e) => e.id));
  for (const s of setsAmong(doc, ents, true)) {
    const members = doc.entities.filter((e) => e.groups?.at(-1) === s.group);
    if (members.every((e) => ids.has(e.id))) continue;
    // A part of a 3D scene that goes by its own name can be taken out by it.
    const view = viewOf(doc, members[0]);
    const part = view && view !== "changed" ? [...new Set(view.recipe.solids.map((x) => x.part))].find((p) => p && ents.every((e) => e.tags?.includes(p))) : undefined;
    if (part) fail(`${q(part)} is a part of the 3D view ${q(s.name)}, so nothing was deleted. To take it out: edit_solids {"name": ${q(s.name)}, "remove": [${q(part)}]}. To draw it anew just call draw_solids with the same name and "at".`);
    fail(`Some of these shapes are part of ${q(s.name)}, which ${s.changeWith} draws as a whole, so nothing was deleted. Change it with ${s.changeWith} {"name": ${q(s.name)}, ...}. To delete all of it: delete_entities {"ids": [${q(s.name)}]}.`);
  }
}

/** Panel layouts and tables place their words for the scale they were drawn at: at another one the words lie over each other. */
export function refuseRescale(doc: CadDocument, scale: number) {
  const layers = new Set(doc.layers.filter((l) => !l.locked && !l.frozen && l.scale !== scale).map((l) => l.id));
  const s = setsAmong(doc, doc.entities.filter((e) => layers.has(e.layerId)), true).find((x) => !x.what.startsWith("3D"));
  if (!s) return;
  const now = doc.layers.find((l) => l.id === doc.activeLayerId)?.scale ?? 1;
  fail(`The ${s.what} ${q(s.name)} was laid out for the scale 1:${+now.toFixed(4)}, and its words would lie over each other at 1:${scale}, so nothing was changed. ${now === 1 && scale > 4 ? `If its words are too small to read: delete_entities {"ids": [${q(s.name)}]}, set the scale, then draw it again.` : "Keep the scale. To make it larger or smaller on paper use add_layout with show and scale, or export with fit."}`);
}

// ---------------------------------------------------------------- rooms

export interface RoomBox { name?: string; x: number; y: number; width: number; height: number }
interface Known { name: string; rings: Vec2[][] }
const roomsNow = (): Known[] => {
  const { doc, index } = store();
  return doc.entities.flatMap((e) => { const rings = isRoomTag(e) && !e.bufferOf ? roomRings(e.room.seed, doc, index.ctx) : null; return rings && isRoomTag(e) ? [{ name: e.room.name, rings }] : []; });
};
const STEPS = 16;
/** Does the box take floor of this room? Looked at in a grid, a little inside the box. */
function takes(b: RoomBox, r: Known): boolean {
  for (let i = 0; i <= STEPS; i++)
    for (let j = 0; j <= STEPS; j++) {
      const p = { x: b.x + 5 + ((b.width - 10) * i) / STEPS, y: b.y + 5 + ((b.height - 10) * j) / STEPS };
      if (pointInRings(p, r.rings)) return true;
    }
  return false;
}
const overlap = (a: RoomBox, b: RoomBox) => a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1 && a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1;

/** Refuse new rooms that would stand in a room that is there already, and say where there is place beside it. */
export function refuseRoomInRoom(rooms: RoomBox[]) {
  const there = roomsNow();
  if (!there.length) return;
  for (const [i, b] of rooms.entries()) {
    const under = there.find((r) => takes(b, r));
    if (!under) continue;
    const spot = besideRoom(b, under, there, rooms.filter((_, k) => k !== i));
    fail(
      `${b.name ? q(b.name) : `rooms[${i}]`} would take floor of the room ${q(under.name)}, so nothing was drawn. ` +
        (spot ? `Next to it there is place at x ${round(spot.x)}, y ${round(spot.y)} (outside the wall that is there, which both rooms then share). ` : "Place it outside the rooms that are there. ") +
        `Only to divide ${q(under.name)} into two rooms: add_walls and tag_rooms.`,
    );
  }
}

function besideRoom(b: RoomBox, r: Known, there: Known[], others: RoomBox[]): Vec2 | null {
  if (!r.rings[0]?.length) return null;
  const xs = r.rings[0].map((p) => p.x), ys = r.rings[0].map((p) => p.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const walls = store().doc.entities.filter((e): e is WallEntity => e.kind === "wall");
  /** How thick the wall is that this point lies on the face of. */
  const wallAt = (p: Vec2): number => {
    for (const w of walls) {
      const l = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
      const [ux, uy] = [(w.b.x - w.a.x) / l, (w.b.y - w.a.y) / l];
      const [u, n] = [(p.x - w.a.x) * ux + (p.y - w.a.y) * uy, -(p.x - w.a.x) * uy + (p.y - w.a.y) * ux];
      if (u >= 0 && u <= l && bandOffsets(w.thickness, w.justify).some((o) => Math.abs(o - n) < 2)) return w.thickness;
    }
    return 100;
  };
  const [mx, my] = [(x0 + x1) / 2, (y0 + y1) / 2];
  const spots = [
    { x: x1 + wallAt({ x: x1, y: my }), y: y0 },
    { x: x0, y: y1 + wallAt({ x: mx, y: y1 }) },
    { x: x0, y: y0 - wallAt({ x: mx, y: y0 }) - b.height },
    { x: x0 - wallAt({ x: x0, y: my }) - b.width, y: y0 },
  ];
  return spots.find((s) => { const at = { ...b, ...s }; return !there.some((k) => takes(at, k)) && !others.some((o) => overlap(at, o)); }) ?? null;
}

const areas = () => new Map(store().doc.entities.flatMap((e) => (isRoomTag(e) && e.room.area !== undefined ? [[e.id, { name: e.room.name, area: e.room.area }] as const] : [])));
/** Runs `fn`; says which rooms have lost floor by it. */
export function watchRooms<T>(fn: () => T): { done: T; warnings: string[] } {
  const before = areas();
  // Two names in one space are waiting for the wall between them.
  for (const p of roomProblems(store().doc, store().index.ctx)) if (p.problem === "shared_space") for (const id of p.ids) before.delete(id);
  const done = fn();
  const after = areas();
  const m2 = (mm2: number) => `${(mm2 / 1e6).toFixed(2)} m²`;
  const warnings = [...before].flatMap(([id, was]) => {
    const now = after.get(id);
    return now && now.area < was.area * 0.98 ? [`The room ${q(was.name)} got smaller: ${m2(was.area)} before, ${m2(now.area)} now. If it should stay as it was, undo this and build outside its walls.`] : [];
  });
  return { done, warnings };
}

/** Room labels that a wall runs through. */
export function crossedLabels(): string[] {
  const { doc } = store();
  const walls = doc.entities.filter((e): e is WallEntity => e.kind === "wall");
  return doc.entities.flatMap((e) => {
    if (!isRoomTag(e) || e.bufferOf) return [];
    const b = bboxOf([e]);
    if (!b || !walls.some((w) => crosses(w, b))) return [];
    return [`A wall runs through the label of ${q(e.room.name)}. Move it: tag_rooms {"rooms": [{"id": ${q(e.id)}, "at": {x, y}}]} with a point in the middle of the free floor of that room.`];
  });
}
/** Does the middle line of the wall pass through the box? */
function crosses(w: WallEntity, b: BBox): boolean {
  let [t0, t1] = [0, 1];
  for (const [a, d, lo, hi] of [[w.a.x, w.b.x - w.a.x, b.minX, b.maxX], [w.a.y, w.b.y - w.a.y, b.minY, b.maxY]]) {
    if (Math.abs(d) < 1e-9) {
      if (a < lo || a > hi) return false;
      continue;
    }
    const [p, r] = [(lo - a) / d, (hi - a) / d];
    t0 = Math.max(t0, Math.min(p, r));
    t1 = Math.min(t1, Math.max(p, r));
  }
  return t0 < t1;
}

// ---------------------------------------------------------------- sheets

/** What the windows of a sheet cut in half. */
export function cutOff(layout: { name: string; viewports: PaperViewport[] }): string[] {
  const { doc } = store();
  const groups = new Map<Id, BBox>();
  const hidden = new Set(doc.layers.filter((l) => !l.visible || l.frozen).map((l) => l.id));
  const sets = setsAmong(doc, doc.entities, true);
  const wanted = new Set(sets.map((s) => s.group));
  const members = new Map<Id, Entity[]>();
  for (const e of doc.entities) { const g = e.groups?.at(-1); if (g && wanted.has(g) && !hidden.has(e.layerId)) members.set(g, [...(members.get(g) ?? []), e]); }
  for (const [g, list] of members) { const b = bboxOf(list); if (b) groups.set(g, b); }
  const whole = new Set<string>();
  const cut = new Map<string, { sides: string[]; what: string }>();
  for (const v of layout.viewports) {
    const [w, h] = [(v.w * v.scale) / 2, (v.h * v.scale) / 2];
    const win = { minX: v.cx - w, maxX: v.cx + w, minY: v.cy - h, maxY: v.cy + h };
    // Half a millimetre on paper is not worth a word.
    const by = v.scale / 2;
    for (const s of sets) {
      const b = groups.get(s.group);
      if (!b || !meet(b, win, by)) continue;
      const sides = [b.minX < win.minX - by && "left", b.maxX > win.maxX + by && "right", b.maxY > win.maxY + by && "top", b.minY < win.minY - by && "bottom"].filter((x): x is string => !!x);
      if (sides.length) cut.set(s.group, { sides, what: `${s.what} ${q(s.name)}` });
      else whole.add(s.group);
    }
  }
  const lost = [...cut].filter(([g]) => !whole.has(g)).map(([, c]) => c);
  if (!lost.length) return [];
  const first = sets.find((s) => s.what === "panel layout") ?? sets[0];
  return [
    `The sheet ${q(layout.name)} cuts off ${lost.slice(0, 5).map((c) => `the ${c.what} at the ${c.sides.join(" and ")}`).join(", ")}. ` +
      `Make a sheet for one thing at a time: add_layout {"name": "Sheet for ${first.name}", "show": [${q(first.name)}]} picks the place and a scale that fits. Panel details and flat patterns have sheets of their own already.`,
  ];
}
