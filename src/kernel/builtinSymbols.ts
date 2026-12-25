// Built-in starter symbols. Copied into a drawing the first time they are placed,
// so saved files never depend on them.
import type { Entity, SymbolDef } from "./types";

const L = (id: string, ax: number, ay: number, bx: number, by: number): Entity => ({ id, layerId: "", kind: "line", a: { x: ax, y: ay }, b: { x: bx, y: by } });

const W = 914.4; // 36" nominal opening

const C = (id: string, x: number, y: number, r: number): Entity => ({ id, layerId: "", kind: "circle", center: { x, y }, r });
const R = (id: string, x0: number, y0: number, x1: number, y1: number): Entity => ({
  id,
  layerId: "",
  kind: "polygon",
  points: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }],
});
const E = (id: string, x: number, y: number, rx: number, ry: number): Entity => ({ id, layerId: "", kind: "ellipse", center: { x, y }, rx, ry, rotation: 0 });
const T = (id: string, x: number, y: number, text: string, height = 2.5): Entity => ({ id, layerId: "", kind: "text", position: { x, y }, text, height, rotation: 0, align: "center" });
const def = (id: string, name: string, entities: Entity[]): SymbolDef => ({ id: `builtin:${id}`, name, origin: { x: 0, y: 0 }, entities });

/** A blade of a ceiling fan, turned by `deg`. */
const blade = (deg: number): Entity => {
  const a = (deg * Math.PI) / 180;
  const at = (x: number, y: number) => ({ x: x * Math.cos(a) - y * Math.sin(a), y: x * Math.sin(a) + y * Math.cos(a) });
  return { id: `b${deg}`, layerId: "", kind: "polygon", points: [at(150, -20), at(600, -70), at(600, 70), at(150, 20)] };
};
const filled = (id: string, x0: number, y0: number, x1: number, y1: number): Entity => ({ ...R(id, x0, y0, x1, y1), style: { fill: "solid" } });

/** A dashed line at `at` from `from` to `to`, in pieces: a symbol in a wall takes the line type of the wall. */
const dashes = (id: string, from: number, to: number, at: number, n = 5, upright = false): Entity[] => {
  const step = (to - from) / (n - 0.4);
  return Array.from({ length: n }, (_, i) => {
    const [p, q] = [from + i * step, from + (i + 0.6) * step];
    return upright ? L(`${id}${i}`, at, p, at, q) : L(`${id}${i}`, p, at, q, at);
  });
};
/** How far the fold of a half open bifold door stands out: its leaves are a quarter of the opening wide. */
const FOLD = Math.sqrt(0.5 ** 2 - 0.22 ** 2) * W;

/** Fixtures, furniture and electrical symbols. Origin at the centre, top (back) toward +y, millimetres. */
export const FIXTURE_SYMBOLS: SymbolDef[] = [
  def("tub", "Bathtub", [R("o", -762, -380, 762, 380), R("i", -700, -320, 700, 320), E("d", -520, 0, 40, 40)]),
  def("toilet", "Toilet", [R("t", -200, 280, 200, 360), E("b", 0, 0, 180, 250)]),
  def("vanity", "Vanity", [R("c", -610, -280, 610, 280), E("s", 0, 0, 230, 150)]),
  def("sink", "Sink", [R("c", -380, -280, 380, 280), E("b", 0, -20, 280, 190), C("d", 0, -20, 25)]),
  def("stove", "Stove", [R("o", -380, -330, 380, 330), C("b1", -190, -150, 100), C("b2", 190, -150, 100), C("b3", -190, 150, 100), C("b4", 190, 150, 100)]),
  def("fridge", "Refrigerator", [R("o", -380, -380, 380, 380), L("l", -380, 150, 380, 150), T("t", 0, -40, "REF")]),
  def("bed", "Bed (queen)", [R("m", -760, -1010, 760, 1010), R("p1", -660, 600, -60, 940), R("p2", 60, 600, 660, 940), L("f", -760, 520, 760, 520)]),
  def("outlet", "Outlet (duplex)", [C("c", 0, 0, 100), L("a", -100, 0, 100, 0), L("b", 0, 100, 0, 200)]),
  def("switch", "Switch", [C("c", 0, 0, 80), T("s", 0, 130, "S")]),
  def("light", "Ceiling Light", [C("c", 0, 0, 150), L("a", -150, -150, 150, 150), L("b", -150, 150, 150, -150)]),
  def("recessed", "Recessed Light", [C("c", 0, 0, 120), C("i", 0, 0, 50)]),
  def("smoke", "Smoke Detector", [C("c", 0, 0, 150), T("s", 0, -40, "SD")]),
  def("outlet-gfci", "Outlet (GFCI)", [C("c", 0, 0, 100), L("a", -100, 0, 100, 0), L("b", 0, 100, 0, 200), T("t", 0, -240, "GFCI", 1.6)]),
  def("outlet-240", "Outlet (240 V)", [C("c", 0, 0, 100), L("a", -100, 35, 100, 35), L("d", -100, -35, 100, -35), L("b", 0, 100, 0, 200), T("t", 0, -240, "240 V", 1.6)]),
  def("switch-3way", "Switch (3-way)", [C("c", 0, 0, 80), T("s", 0, 130, "S3")]),
  def("wall-light", "Wall Light", [C("c", 0, 0, 110), L("a", -78, -78, 78, 78), L("b", -78, 78, 78, -78), L("w", 0, 110, 0, 200), L("p", -90, 200, 90, 200)]),
  def("fan-light", "Ceiling Fan with Light", [C("c", 0, 0, 150), ...[0, 90, 180, 270].map((d) => blade(d))]),
  def("exhaust", "Exhaust Fan", [R("o", -160, -160, 160, 160), T("t", 0, -45, "EF")]),
  def("panel", "Electrical Panel", [filled("o", -200, 0, 200, 100)]),
  def("smoke-co", "Smoke and CO Alarm", [C("c", 0, 0, 170), T("s", 0, -35, "S/CO", 1.8)]),
  def("washer", "Washer", [R("o", -343, -380, 343, 380), C("c", 0, -40, 250), T("t", 0, -85, "W")]),
  def("dryer", "Dryer", [R("o", -343, -380, 343, 380), T("t", 0, -45, "D")]),
  def("dishwasher", "Dishwasher", [R("o", -305, -305, 305, 305), T("t", 0, -45, "DW")]),
  def("water-heater", "Water Heater", [C("c", 0, 0, 280), T("t", 0, -45, "WH")]),
];

export const BUILTIN_SYMBOLS: SymbolDef[] = [
  ...FIXTURE_SYMBOLS,
  {
    id: "builtin:door-single",
    name: "Door (single swing)",
    origin: { x: 0, y: 0 },
    opening: { width: W },
    entities: [
      L("leaf", -W / 2, 0, -W / 2, W),
      { id: "swing", layerId: "", kind: "arc", center: { x: -W / 2, y: 0 }, r: W, start: 0, end: Math.PI / 2 },
    ],
  },
  {
    id: "builtin:door-double",
    name: "Door (double swing)",
    origin: { x: 0, y: 0 },
    opening: { width: 2 * W },
    entities: [
      L("l1", -W, 0, -W, W),
      { id: "s1", layerId: "", kind: "arc", center: { x: -W, y: 0 }, r: W, start: 0, end: Math.PI / 2 },
      L("l2", W, 0, W, W),
      { id: "s2", layerId: "", kind: "arc", center: { x: W, y: 0 }, r: W, start: Math.PI / 2, end: Math.PI },
    ],
  },
  {
    // Two panels side by side in their tracks, for a patio or a closet.
    id: "builtin:door-sliding",
    name: "Door (sliding)",
    origin: { x: 0, y: 0 },
    opening: { width: 2 * W, depth: "fixed" },
    entities: [R("p1", -W, 0, 50, 38), R("p2", -50, -38, W, 0)],
  },
  {
    // The leaf, and dashed the pocket in the wall that it slides into.
    id: "builtin:door-pocket",
    name: "Door (pocket)",
    origin: { x: 0, y: 0 },
    opening: { width: W, depth: "fixed" },
    entities: [R("leaf", -W / 2, -18, W / 2, 18), ...dashes("a", (-3 * W) / 2, -W / 2, 28), ...dashes("b", (-3 * W) / 2, -W / 2, -28), L("end", (-3 * W) / 2, -28, (-3 * W) / 2, 28)],
  },
  {
    // Two pairs of leaves, half folded.
    id: "builtin:door-bifold",
    name: "Door (bifold)",
    origin: { x: 0, y: 0 },
    opening: { width: 2 * W },
    entities: [L("a1", -W, 0, -0.78 * W, FOLD), L("a2", -0.78 * W, FOLD, -0.56 * W, 0), L("b1", W, 0, 0.78 * W, FOLD), L("b2", 0.78 * W, FOLD, 0.56 * W, 0)],
  },
  {
    // The door shut, and dashed where it hangs under the ceiling when it is open: 7 ft deep.
    id: "builtin:door-garage",
    name: "Door (garage, overhead)",
    origin: { x: 0, y: 0 },
    opening: { width: 9 * 304.8, depth: "fixed" },
    entities: [
      R("leaf", -4.5 * 304.8, -25, 4.5 * 304.8, 25),
      ...dashes("t", -4.5 * 304.8, 4.5 * 304.8, 7 * 304.8, 12),
      ...dashes("l", 150, 7 * 304.8, -4.5 * 304.8, 9, true),
      ...dashes("r", 150, 7 * 304.8, 4.5 * 304.8, 9, true),
    ],
  },
  {
    id: "builtin:window",
    name: "Window",
    origin: { x: 0, y: 0 },
    opening: { width: W, depth: "fixed" },
    entities: [L("g", -W / 2, 0, W / 2, 0), L("s1", -W / 2, 38, W / 2, 38), L("s2", -W / 2, -38, W / 2, -38)],
  },
  {
    id: "builtin:north",
    name: "North Arrow",
    origin: { x: 0, y: 0 },
    entities: [
      { id: "c", layerId: "", kind: "circle", center: { x: 0, y: 0 }, r: 300 },
      { id: "t", layerId: "", kind: "polygon", points: [{ x: 0, y: 300 }, { x: 120, y: -200 }, { x: 0, y: -100 }, { x: -120, y: -200 }], style: { fill: "solid" } },
      L("n", -60, 380, -60, 520),
      L("n2", -60, 520, 60, 380),
      L("n3", 60, 380, 60, 520),
    ],
  },
  {
    id: "builtin:section",
    name: "Section Mark",
    origin: { x: 0, y: 0 },
    entities: [
      { id: "c", layerId: "", kind: "circle", center: { x: 0, y: 0 }, r: 250 },
      L("h", -250, 0, 250, 0),
      { id: "a", layerId: "", kind: "polygon", points: [{ x: 250, y: 0 }, { x: 450, y: 0 }, { x: 250, y: 200 }], style: { fill: "solid" } },
    ],
  },
];

