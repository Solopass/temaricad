// The test drawings: what the agent is asked, and what must be true of the drawing afterwards.
// Keep the wording and the checks as they are, or results from before and after can't be compared.
// To test something new, add a request. A check that is new in a request is left out of the comparison
// with older results.
import { bandPrims, entityBBox, unionBox } from "../src/kernel/prims";
import { circleOf } from "../src/kernel/roundBack";
import type { BBox, CadDocument, DimensionEntity, Entity, Id, WallEntity } from "../src/kernel/types";
import type { Vec2 } from "../src/kernel/vec";
import { doorProblems } from "../src/state/doorSwing";
import { roomProblems } from "../src/state/roomCheck";

export type Check = [what: string, ok: boolean];
export interface BenchRequest {
  id: string;
  ask: string;
  /** Tool calls that prepare the drawing the request starts from. */
  setup?: [tool: string, args: object][];
  /** `before` is the drawing after the setup; `files` are the names in the agent folder. */
  check(doc: CadDocument, before: CadDocument, files: string[]): Check[];
}

type Of<K extends Entity["kind"]> = Extract<Entity, { kind: K }>;
const all = <K extends Entity["kind"]>(d: CadDocument, k: K) => d.entities.filter((e): e is Of<K> => e.kind === k);
const near = (a: number, b: number, tol = 0.05) => Math.abs(a - b) <= tol;
const at = (p: Vec2, x: number, y: number) => near(p.x, x) && near(p.y, y);

/** Box round everything that is not a circle, text or dimension: the outline of a part, however it was drawn. */
function outline(d: CadDocument): BBox | null {
  const boxes = d.entities.filter((e) => ["rect", "polygon", "polyline", "line"].includes(e.kind)).map((e) => entityBBox(e)).filter((b) => b !== null);
  return boxes.length ? boxes.reduce(unionBox) : null;
}
/** Round holes: loose circles, and holes cut out of a shape (of arcs, or many-sided in older drawings). */
function roundHoles(d: CadDocument): { center: Vec2; r: number }[] {
  const cut = all(d, "polyline").flatMap((p) => (p.holes ?? []).map((pts, i) => ({ pts, bulges: p.holeBulges?.[i] }))).flatMap(({ pts, bulges }) => {
    const round = circleOf(pts, bulges);
    if (round) return [{ center: round.c, r: round.r }];
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    const center = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
    const r = (Math.max(...xs) - Math.min(...xs)) / 2;
    return pts.length >= 12 && pts.every((p) => near(Math.hypot(p.x - center.x, p.y - center.y), r)) ? [{ center, r }] : [];
  });
  return [...all(d, "circle"), ...cut];
}
const isSize = (b: BBox | null, w: number, h: number) => !!b && near(b.maxX - b.minX, w) && near(b.maxY - b.minY, h);

const same = (a: Entity | undefined, b: Entity) => JSON.stringify(a) === JSON.stringify(b);
const byId = (d: CadDocument, id: Id) => d.entities.find((e) => e.id === id);
const kept = (d: CadDocument, before: CadDocument) => before.entities.every((e) => same(byId(d, e.id), e));

const vertical = (w: WallEntity) => Math.abs(w.b.x - w.a.x) < Math.abs(w.b.y - w.a.y);
/** Openings holding a door or a window, with their wall. */
function openings(d: CadDocument, kind: "door" | "window") {
  return all(d, "wall").flatMap((w) =>
    (w.openings ?? []).filter((o) => new RegExp(kind, "i").test(`${o.symbolId} ${d.symbols.find((s) => s.id === o.symbolId)?.name}`)).map((opening) => ({ wall: w, opening })),
  );
}
const midY = (w: WallEntity) => (w.a.y + w.b.y) / 2;
const rooms = (d: CadDocument) => all(d, "text").flatMap((t) => (t.room ? [t.room] : []));
/** Box round all the walls, outside faces included. */
function wallBox(d: CadDocument): BBox | null {
  // Not entityBBox: for a wall on its own that is a generous search box, not its real size.
  const pts = all(d, "wall").flatMap((w) => bandPrims(w.a, w.b, w.thickness, w.justify, true, true).flatMap((p) => [p.a, p.b]));
  return pts.length ? pts.map((p) => ({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y })).reduce(unionBox) : null;
}
const measured = (d: DimensionEntity, axis: "x" | "y") => Math.abs(d.points[0][axis] - d.points[1][axis]);

const PLATE = { kind: "rect", center: { x: 60, y: 40 }, width: 120, height: 80 };
const part: [string, object] = ["new_drawing", { type: "part", units: "mm" }];

export const REQUESTS: BenchRequest[] = [
  {
    id: "plate",
    ask: "Start a new part drawing in mm. Draw a 100 x 60 mm plate with four 6 mm holes, one near each corner, each hole's centre 10 mm from both edges. Save it as plate.",
    check(d, _before, files) {
      const b = outline(d);
      const holes = roundHoles(d);
      const spots = b ? [b.minX + 10, b.maxX - 10].flatMap((x) => [b.minY + 10, b.maxY - 10].map((y) => ({ x, y }))) : [];
      return [
        ["plate is 100 x 60", isSize(b, 100, 60)],
        ["exactly four holes", holes.length === 4],
        ["holes are 6 mm across", holes.length > 0 && holes.every((h) => near(h.r, 3))],
        ["a hole 10 mm in from every corner", spots.length === 4 && spots.every((s) => holes.some((h) => at(h.center, s.x, s.y)))],
        ["saved as plate.tcad", files.includes("plate.tcad")],
      ];
    },
  },
  {
    id: "dimensions",
    ask: "Add dimensions to this part: the overall width, the overall height and the diameter of the hole. Don't change the part itself.",
    setup: [part, ["add_shapes", { shapes: [PLATE, { kind: "circle", center: { x: 60, y: 40 }, r: 10 }] }]],
    check(d, before) {
      const dims = all(d, "dimension");
      const line = dims.filter((x) => ["horizontal", "vertical", "aligned"].includes(x.dimType));
      const hole = all(before, "circle")[0]?.id;
      return [
        ["width, 120", line.some((x) => x.dimType !== "vertical" && near(measured(x, "x"), 120) && (x.dimType === "horizontal" || near(measured(x, "y"), 0)))],
        ["height, 80", line.some((x) => x.dimType !== "horizontal" && near(measured(x, "y"), 80) && (x.dimType === "vertical" || near(measured(x, "x"), 0)))],
        ["hole diameter", dims.some((x) => x.dimType === "diameter" && x.refs.some((r) => r?.entityId === hole))],
        ["three dimensions, no more", dims.length === 3],
        ["part unchanged", before.entities.length > 0 && kept(d, before)],
      ];
    },
  },
  {
    id: "edit",
    ask: "Make the four small holes 8 mm across. Leave everything else as it is.",
    setup: [
      part,
      ["add_shapes", { shapes: [PLATE, { kind: "circle", center: { x: 60, y: 40 }, r: 15 }, ...[10, 110].flatMap((x) => [10, 70].map((y) => ({ kind: "circle", center: { x, y }, r: 3 })))] }],
    ],
    check(d, before) {
      const small = all(before, "circle").filter((c) => c.r === 3);
      const others = before.entities.filter((e) => !small.some((s) => s.id === e.id));
      const now = all(d, "circle");
      return [
        ["the four holes are 8 mm across", small.length === 4 && small.every((s) => now.some((c) => near(c.r, 4, 0.001) && at(c.center, s.center.x, s.center.y)))],
        ["no old holes left", small.length === 4 && !now.some((c) => near(c.r, 3, 0.001))],
        ["everything else unchanged", others.length > 0 && others.every((e) => same(byId(d, e.id), e))],
        ["nothing added", before.entities.length > 0 && d.entities.length === before.entities.length],
      ];
    },
  },
  {
    id: "room",
    ask: "Start a new building drawing in mm. Draw one room, 4000 x 3000 mm inside, with walls 200 mm thick. Put a door in the bottom wall and a window in the top wall. Label the room Bedroom.",
    check(d) {
      const walls = all(d, "wall");
      const flat = walls.filter((w) => !vertical(w)).map(midY);
      const inWall = (kind: "door" | "window", y: number) => flat.length > 0 && openings(d, kind).some((o) => !vertical(o.wall) && near(midY(o.wall), y, 1));
      const room = rooms(d).find((r) => /^bedroom$/i.test(r.name.trim()));
      return [
        ["four walls, 200 mm thick", walls.length === 4 && walls.every((w) => near(w.thickness, 200))],
        ["door in the bottom wall", inWall("door", Math.min(...flat))],
        ["window in the top wall", inWall("window", Math.max(...flat))],
        ["labelled Bedroom", !!room],
        ["4000 x 3000 inside", isSize(wallBox(d), 4400, 3400)],
        ["the label shows an area", (room?.area ?? 0) > 1e6],
      ];
    },
  },
  {
    id: "floor-plan",
    ask: "Draw a small floor plan with room names and insulated outside walls, on an A3 sheet at 1:50.",
    check(d) {
      const walls = all(d, "wall");
      const box = wallBox(d) ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 };
      // Outside walls: the ones along the edge of the plan. Assumes a plan without a step in it.
      const edge = walls.filter((w) => (vertical(w) ? [box.minX, box.maxX].some((x) => near((w.a.x + w.b.x) / 2, x, 300)) : [box.minY, box.maxY].some((y) => near(midY(w), y, 300))));
      const views = (d.layouts ?? []).flatMap((l) => l.viewports);
      const fits = views.some((v) => near(v.scale, 50, 0.001) && v.cx - (v.w * 50) / 2 <= box.minX && v.cx + (v.w * 50) / 2 >= box.maxX && v.cy - (v.h * 50) / 2 <= box.minY && v.cy + (v.h * 50) / 2 >= box.maxY);
      const named = rooms(d);
      const wrong = named.length ? roomProblems(d) : null;
      return [
        ["at least two named rooms", named.length >= 2],
        ["every room closed by walls", named.length > 0 && named.every((r) => (r.area ?? 0) > 1e6)],
        ["a wall between all named rooms", !!wrong && !wrong.some((p) => p.problem === "shared_space")],
        ["a door in every room", !!wrong && walls.length > 0 && !wrong.some((p) => p.problem === "no_door")],
        ["no room only reached through the bathroom", !!wrong && !wrong.some((p) => p.problem === "through_bathroom" || p.problem === "cut_off")],
        ["no door that hits a wall", walls.length > 0 && !doorProblems(d).length],
        ["outside walls insulated", edge.length >= 4 && edge.every((w) => w.assembly?.layers.some((l) => l.fill === "insulation"))],
        ["at least one door", openings(d, "door").length > 0],
        ["A3 paper", d.sheet?.paperId === "a3"],
        ["layout at 1:50", views.some((v) => near(v.scale, 50, 0.001))],
        ["whole plan on the sheet", walls.length > 0 && fits],
      ];
    },
  },
  {
    id: "shelf",
    ask: "Start a new part drawing in mm. Draw a 3D-looking view of a shelf made of three open boxes in a row, side by side. Each box is 400 wide, 300 deep and 400 high, made of 18 mm boards. Write STACKING SHELF under it, in the middle.",
    check(d) {
      const word = all(d, "text").find((t) => /stacking shelf/i.test(t.text));
      const shapes = d.entities.filter((e) => ["line", "polyline", "polygon", "rect"].includes(e.kind));
      const boxes = shapes.map((e) => entityBBox(e)).filter((b) => b !== null);
      const all3 = boxes.length ? boxes.reduce(unionBox) : null;
      const t = word ? entityBBox(word, { layerScale: (id) => d.layers.find((l) => l.id === id)?.scale ?? 1 }) : null;
      const slanted = shapes.flatMap((e) => ("points" in e ? [e.points] : [])).filter((pts) => pts.some((p, i) => { const q = pts[(i + 1) % pts.length]; return Math.abs(p.x - q.x) > 1 && Math.abs(p.y - q.y) > 1; }));
      const width = all3 ? all3.maxX - all3.minX : 0;
      return [
        ["slanted faces, so it looks 3D", slanted.length >= 6],
        // Three boxes side by side: 1200 of front, seen straight on or at 30 degrees, plus some depth.
        ["three boxes wide", width > 1040 && width < 1510],
        ["the name is there", !!word],
        ["the name is under it", !!t && !!all3 && t.maxY <= all3.minY],
        ["the name is in the middle", !!t && !!all3 && Math.abs(t.minX + t.maxX - all3.minX - all3.maxX) / 2 < width * 0.05],
      ];
    },
  },
];
