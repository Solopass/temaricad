// Every `tcad` command: one call that should work, then the same call with each value spoiled in turn.
// After every call that changes the drawing, the standing checks of world.ts run (saves and reopens the
// same, exports, one undo step, exact undo and redo). A new command only needs a line in GOOD.
import { execute, listCommands, type Envelope } from "../../src/api/commands/index";
import "../../src/api/commands/png";
import { storeSession } from "../../src/state/storeSession";
import { newDocument, useDocumentStore } from "../../src/state/useDocumentStore";
import { rasterize } from "../../src/api/rasterize";
import { buildPdf } from "../../src/io/pdfWriter";
import type { CadDocument } from "../../src/kernel/types";
import { checkChange, nonFinite, report, skip, snapshot, start, store, type Sure } from "./world";

type Args = Record<string, any>;

/** A command that replaces the drawing or moves through its history, so the undo checks don't apply. */
const REPLACES = ["undo", "redo", "import.dxf"];

const said = (name: string, args: unknown) => `${name} ${JSON.stringify(args)}`.slice(0, 300);

/** One command with the standing checks. */
export function cmd(name: string, args: Args = {}): Envelope | null {
  if (skip.has(said(name, args))) return null;
  console.log("RUN " + said(name, args));
  const before = snapshot();
  const depth = store().undoStack.length;
  const t = performance.now();
  const r = execute(storeSession, name, structuredClone(args));
  const ms = performance.now() - t;
  if (ms > 10_000) report(name, args, `took ${Math.round(ms / 1000)} s`, "an answer or a refusal within seconds", "medium");
  if (!r.ok && r.error.code === "internal") report(name, args, `${r.error.code}: ${r.error.message}`, "a refusal in plain words", "high");
  else if (!r.ok && /\bundefined\b|\bNaN\b|\[object |Cannot read|is not a function/.test(r.error.message)) report(name, args, `message has internal words: ${r.error.message}`, "the value named as the person gave it", "low");
  if (r.ok) {
    const bad = nonFinite(r.data, "result");
    if (bad) report(name, args, `the answer has a number that is not finite: ${bad}`, "finite numbers", "high");
  }
  const after = snapshot();
  if (after !== before) {
    if (!r.ok) report(name, args, `refused (${r.error.message.slice(0, 120)}) but the drawing changed`, "a refused call changes nothing", "high");
    else if (!REPLACES.includes(name)) checkChange(name, args, before, after, store().undoStack.length - depth);
  }
  return r;
}

/** Must work; returns its data. Used for setting up, too. */
function must(name: string, args: Args = {}): any {
  const r = cmd(name, args);
  if (r && !r.ok) report(name, args, `the sweep's own setup was refused: ${r.error.message}`, "it works", "low");
  return r?.ok ? r.data : {};
}

// ---------------------------------------------------------------- drawings to start from

type Ids = Record<string, any>;

const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAfbLI3wAAAABJRU5ErkJggg==";
/** One page of 72 x 72 points with a square on it. */
const PAGE_PDF = btoa(buildPdf([{ width: 72, height: 72, ops: ["10 10 20 20 re f"] }]));
export const DXF_LINE = "0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n100\n21\n50\n0\nENDSEC\n0\nEOF\n";

/** Two invented panels with their numbers and holes, as a PDF page shows them. */
const PANEL_PAGE = {
  width: 800, height: 600, pictured: 0,
  shapes: [100, 300].map((x) => ({ pts: [{ x, y: 100 }, { x: x + 180, y: 100 }, { x: x + 180, y: 300 }, { x, y: 300 }], closed: true, fill: null, stroke: "#000000" })).concat([1, 2, 3].map((i) => ({ pts: [{ x: 10, y: i * 10 }, { x: 90, y: i * 10 }], closed: false, fill: null, stroke: "#000000" }))),
  dots: [110, 270, 310, 470].flatMap((x) => [110, 290].map((y) => ({ c: { x, y }, r: 1.2, fill: "#000000", stroke: null }))),
  texts: [["M-1", 190], ["M-2", 390]].map(([text, x]) => ({ text, c: { x, y: 200 }, w: 20, h: 8, angle: 0 })),
};

const builders: Record<string, () => Ids> = {
  empty: () => {
    must("doc.set", { units: "mm" });
    return {};
  },
  "drilled panels": () => {
    must("doc.set", { units: "mm" });
    must("draw.rect", { id: "P1", from: [0, 0], to: [1500, 1400] });
    must("draw.text", { text: "M-1", at: [300, 300], height: 2 });
    for (const [i, x] of [50, 750, 1450].entries()) for (const [j, y] of [60, 700, 1340].entries()) must("draw.circle", { center: [x, y], r: i === 1 && j === 1 ? 2.5 : 5 });
    must("draw.polyline", { id: "P2", points: [[1510, 0], [3610, 0], [3610, 900], [2600, 900], [2600, 2000], [1510, 2000]], closed: true });
    must("draw.text", { text: "M-2", at: [1800, 300], height: 2 });
    return {};
  },
  "notched part": () => {
    must("doc.set", { units: "mm" });
    must("draw.polyline", { id: "N1", points: [[0, 0], [300, 0], [300, 100], [160, 100], [160, 60], [140, 60], [140, 100], [0, 100]], closed: true });
    must("draw.rect", { id: "N2", from: [30, 30], to: [80, 48] });
    return {};
  },
  shapes: () => {
    must("doc.set", { units: "mm" });
    must("layer.add", { id: "extra", name: "Extra" });
    must("draw.line", { id: "L1", from: [0, 0], to: [1000, 0] });
    must("draw.line", { id: "L2", from: [500, -300], to: [500, 300] });
    must("draw.line", { id: "L3", from: [1200, -300], to: [1200, 300] });
    must("draw.line", { id: "L4", from: [1000, 0], to: [1000, 400] });
    must("draw.rect", { id: "R1", from: [0, 500], to: [400, 800] });
    must("draw.rect", { id: "R2", from: [200, 650], to: [600, 950] });
    must("draw.circle", { id: "C1", center: [900, 700], r: 100 });
    must("draw.arc", { id: "A1", center: [1400, 700], r: 100, startDeg: 0, endDeg: 135 });
    must("draw.ellipse", { id: "E1", center: [1800, 700], rx: 150, ry: 60 });
    must("draw.polyline", { id: "P1", points: [[0, 1100], [200, 1300], [400, 1100]] });
    must("draw.spline", { id: "S1", points: [[600, 1100], [800, 1300], [1000, 1100], [1200, 1300]] });
    must("draw.text", { id: "T1", text: 'PLATE <A> & "B" 6 mm Ø', at: [0, 1400], height: 50 });
    must("draw.dim", { id: "D1", type: "horizontal", from: [0, 0], to: [1000, 0], offset: -200 });
    must("draw.hatch", { id: "H1", at: [900, 700], pattern: "ansi31" });
    must("tag.add", { ids: ["C1"], tags: ["round"] });
    return {};
  },
  sheet: () => {
    builders.shapes();
    const l = must("layout.add", { name: "S1", title: "Plan" });
    const t = must("sheet.text", { layout: "S1", text: "GENERAL NOTES\n1. All steel.", at: [15, 250] });
    must("revisions.add", { text: "First issue" });
    return { viewport: l.viewport?.id, text: t.id };
  },
  noted: () => {
    must("doc.set", { units: "mm" });
    must("draw.rect", { id: "R1", from: [0, 0], to: [400, 300] });
    must("note.add", { text: "Make this higher", on: ["R1"] });
    must("note.add", { text: "Skip this corner", box: [[500, 0], [900, 300]] });
    must("note.ask", { no: 2, text: "All of it?" });
    must("note.add", { text: "Add a hole", at: [100, 100] });
    must("note.done", { no: 3, did: "Added it.", check: true });
    return {};
  },
  "two viewports": () => {
    const i = builders.sheet();
    must("viewport.add", { layout: "S1", x: 10, y: 50, w: 100, h: 80, scale: 2, center: [0, 0] });
    return i;
  },
  walls: () => {
    must("doc.set", { units: "mm" });
    must("draw.wall", { id: "W1", from: [0, 0], to: [4000, 0], thickness: 115 });
    must("draw.wall", { id: "W2", from: [4000, 0], to: [4000, 3000], thickness: 115 });
    must("draw.wall", { id: "W3", from: [4000, 3000], to: [0, 3000], thickness: 115 });
    must("draw.wall", { id: "W4", from: [0, 3000], to: [0, 0], thickness: 115 });
    const r = must("room.tag", { name: "Office", at: [2000, 1500], id: "K1" });
    return { room: r.created?.[0] ?? "K1" };
  },
  roof: () => {
    const i = builders.openings();
    must("draw.roof", {});
    return i;
  },
  openings: () => {
    const i = builders.walls();
    must("opening.add", { wall: "W1", symbol: "builtin:door-single", at: 1000 });
    must("opening.add", { wall: "W3", symbol: "builtin:window", at: 2000 });
    return i;
  },
  views: () => {
    const i = builders.shapes();
    must("draw.viewTitle", { name: "PLAN", at: [0, -600] });
    must("draw.mark", { kind: "elevation", view: "PLAN", at: [3000, 0], look: "left" });
    return i;
  },
  symbols: () => {
    builders.shapes();
    must("symbol.make", { ids: ["C1"], name: "Hole" });
    must("group", { ids: ["L1", "L2"], id: "G" });
    return { placed: store().doc.entities.find((e) => e.kind === "symbol")?.id };
  },
  panels: () => {
    must("doc.set", { units: "mm" });
    const p = must("draw.panels", { name: "north", width: 6000, height: 3000, panelWidth: 1200, panelHeight: 1500, openings: [{ x: 500, y: 500, width: 900, height: 900, name: "W1" }] });
    return { panels: p.group };
  },
  drawings: () => {
    const { panels } = builders.panels();
    const d = must("draw.details", { layout: panels, at: [0, -6000] });
    const f = must("draw.fixings", { layout: panels, at: [8000, 0] });
    const s = must("draw.sections", { layout: panels, at: [0, -12000] });
    must("draw.flats", { layout: panels, at: [8000, -8000] });
    return { panels, details: d.group, fixings: f.group, sections: s.group };
  },
  solids: () => {
    must("doc.set", { units: "mm" });
    const s = must("draw.solids", { at: [0, 0], solids: [{ kind: "box", x: 0, y: 0, z: 0, w: 400, d: 300, h: 200, name: "body" }] });
    const w = must("draw.wall3d", { at: [0, 3000], from: "aluminum-composite" });
    const t = must("draw.table", { at: [0, -500], rows: [["A", "1"], ["B", "2"]] });
    return { solids: s.group, wall3d: w.group, table: t.group };
  },
  picture: () => {
    builders.shapes();
    must("underlay.set", { image: PIXEL, at: [0, 0], width: 500 });
    return {};
  },
  "cut list": () => {
    must("cutlist.set", { pdf: { name: "sheet.pdf", bytes: 1000, print: "0123456789abcdef" }, panel: "1:100,100", width: 900 });
    return {};
  },
  page: () => {
    builders.shapes();
    // 300 dots per inch, as the page itself would come in.
    must("underlay.set", { image: `data:image/png;base64,${rasterize('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"/>', 300, "#ffffff").base64}`, paper: 25.4 / 300, printed: 100, at: [0, 0] });
    return {};
  },
  history: () => {
    builders.shapes();
    must("undo");
    return {};
  },
};

const made = new Map<string, { doc: CadDocument; ids: Ids; undo: unknown; redo: unknown }>();

/** Start a fresh copy of a fixture. */
export function fresh(name: string): Ids {
  let f = made.get(name);
  if (!f) {
    start(newDocument(), name);
    const ids = builders[name]();
    f = { doc: structuredClone(store().doc), ids, undo: store().undoStack, redo: store().redoStack };
    made.set(name, f);
  }
  start(f.doc, name);
  // Loading forgets the history; this one is only worth something with it.
  if (name === "history") useDocumentStore.setState({ undoStack: f.undo as never, redoStack: f.redo as never });
  return f.ids;
}

// ---------------------------------------------------------------- one good call per command

const at = (x: number, y: number) => ({ at: [x, y] });
type Good = [fixture: string, args: Args | ((ids: Ids) => Args)];

export const GOOD: Record<string, Good> = {
  // Needs the open window (window.ts); here it must say so in plain words.
  "agent.instructions": ["empty", { task: "a shelf", instructions: "1. draw it" }],
  arrange: ["shapes", { items: ["R1", "C1"], direction: "row", gap: 50 }],
  "array.linear": ["shapes", { ids: ["C1"], by: [300, 0], count: 3 }],
  "array.polar": ["shapes", { ids: ["C1"], center: [0, 0], count: 4, totalDeg: 360 }],
  audit: ["shapes", {}],
  bbox: ["shapes", { ids: ["R1", "C1"] }],
  boolean: ["shapes", { op: "union", ids: ["R1", "R2"] }],
  chamfer: ["shapes", { first: { id: "L1", ...at(800, 0) }, second: { id: "L4", ...at(1000, 200) }, d1: 50, d2: 50 }],
  check: ["shapes", { limit: 20 }],
  copy: ["shapes", { ids: ["R1"], by: [0, 1000], count: 2 }],
  delete: ["shapes", { ids: ["R1"] }],
  "details.edit": ["drawings", (i) => ({ id: i.details, fill: "sealant", scale: 4 })],
  "details.info": ["drawings", (i) => ({ id: i.details })],
  "doc.dimStyle": ["shapes", { decimals: 1, textHeight: 3, arrowSize: 3 }],
  "doc.info": ["sheet", {}],
  "doc.set": ["shapes", { units: "inches", standard: "ISO" }],
  "doc.sheet": ["sheet", { paper: "a3", landscape: true }],
  "doc.titleBlock": ["sheet", { title: "T", drawnBy: "me", sheetNo: "1", form: "strip", parties: [{ role: "Client", name: "X" }] }],
  "draw.add": ["empty", { entity: { kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 10 } } }],
  "draw.arc": ["empty", { center: [0, 0], r: 50, startDeg: 0, endDeg: 90 }],
  "draw.callout": ["shapes", { text: "Hole", tip: [900, 700], at: [1600, 1000] }],
  "draw.circle": ["empty", { center: [0, 0], r: 50, layer: "layer-1", tags: ["c"] }],
  "draw.details": ["panels", (i) => ({ layout: i.panels, at: [0, -6000], scale: 4 })],
  "draw.dim": ["shapes", { type: "vertical", from: [1000, 0], to: [1000, 400], offset: 100 }],
  "draw.planDims": ["walls", { openings: "center" }],
  "draw.roomDims": ["roof", {}],
  "draw.schedule": ["openings", { doorHeight: 2032, windowHeight: 1200, windowSill: 900, doors: "type", set: [{ mark: "A", type: "CASEMENT", height: 1000 }] }],
  "draw.openingTypes": ["openings", { doors: true, notes: true, titles: true }],
  "draw.interiors": ["roof", { rooms: ["Office"], look: ["up", "left"], cabinets: true, marks: true, titles: true }],
  "draw.roomSchedule": ["roof", { set: [{ room: "Office", floor: "WOOD", height: 2450, number: "A1" }], usual: true, numbers: true }],
  "draw.roof": ["walls", { form: "hip", rise: 8, eave: 400, extras: [{ from: [1000, -2000], to: [3000, -58], form: "gable" }] }],
  "draw.elevations": ["roof", { sides: ["bottom", "left"], siding: "brick-veneer", roofing: "tile", ground: 300, trim: 60 }],
  "draw.section": ["roof", { look: "left", cut: 1500, ceiling: "open", ground: 250, footing: 800, roofDepth: 200, insulation: 300 }],
  "draw.wallSection": ["roof", { side: "bottom", cut: 1500, details: true, siding: "brick-veneer", roofing: "tile", ceiling: "open", ground: 250, footing: 800, roofDepth: 200, insulation: 300 }],
  "draw.foundation": ["roof", { footing: 800, ground: 250, notes: false }],
  "draw.framing": ["roof", { frame: "rafters", spacing: 400, notes: false }],
  "draw.viewTitle": ["shapes", { name: "PLAN", at: [0, -600] }],
  "draw.mark": ["shapes", { kind: "section", view: "PLAN", from: [0, 200], to: [1000, 200], look: "up" }],
  "draw.grid": ["walls", { x: [0, 4000], y: [0, 3000] }],
  "views.list": ["views", {}],
  "views.edit": ["views", { view: "PLAN", number: "3", name: "ROOF PLAN" }],
  "draw.dim3d": ["solids", (i) => ({ view: i.solids, measure: "width" })],
  "draw.ellipse": ["empty", { center: [0, 0], rx: 50, ry: 20, rotationDeg: 30 }],
  "draw.fixings": ["panels", (i) => ({ layout: i.panels, spacing: 600, at: [8000, 0] })],
  "draw.flats": ["panels", (i) => ({ layout: i.panels, at: [8000, 0], columns: 3 })],
  "draw.foldedPanel": ["empty", { panel: "P-1", width: "900 mm", height: "600 mm", fold: "25 mm", top: "30 mm", second: "12 mm", secondLeft: 0, notchFold: 0, bend: "2 mm", clearance: "3 mm", quantity: 2, notches: [{ at: "top-left", width: "100 mm", height: "80 mm" }], openings: [{ x: "300 mm", y: "200 mm", width: "100 mm", height: "100 mm" }], holes: [{ x: "50 mm", y: "50 mm", d: "6 mm" }] }],
  "draw.guide": ["empty", { point: [0, 0], angle: 45 }],
  "draw.hatch": ["shapes", { at: [200, 550], pattern: "ansi31", scale: 1 }],
  "draw.line": ["empty", { from: [0, 0], to: [100, 50] }],
  "draw.panels": ["empty", { width: 6000, height: 3000, panelWidth: 1200, panelHeight: 1500, joint: 12, openings: [{ x: 500, y: 500, width: 900, height: 900 }] }],
  "draw.polygon": ["empty", { center: [0, 0], radius: 100, sides: 6 }],
  "draw.polyline": ["empty", { points: [[0, 0], [100, 0], [100, 100]], closed: true }],
  "draw.rect": ["empty", { from: [0, 0], to: [200, 100], cornerRadius: 10 }],
  "draw.revision": ["sheet", { around: ["R1"], no: "1", arc: 6 }],
  "draw.sections": ["panels", (i) => ({ layout: i.panels, scale: 4, insulation: 50, studs: 400, at: [0, -6000] })],
  "draw.solids": ["empty", { at: [0, 0], solids: [{ kind: "box", x: 0, y: 0, z: 0, w: 400, d: 300, h: 200 }] }],
  "draw.spline": ["empty", { points: [[0, 0], [100, 100], [200, 0]] }],
  "draw.table": ["empty", { rows: [["A", "1"], ["B", "2"]], at: [0, 0], widths: [30, 30], title: "T", header: true }],
  "draw.text": ["empty", { text: "Hi", at: [0, 0], height: 5, width: 40 }],
  "draw.wall": ["empty", { from: [0, 0], to: [4000, 0], thickness: 115 }],
  "draw.wall3d": ["empty", { at: [0, 0], from: "aluminum-composite", width: 1200, height: 900, notes: true }],
  "export.dxf": ["sheet", {}],
  "export.pdf": ["sheet", { layout: "S1", paper: "a4", landscape: true }],
  "export.png": ["sheet", { width: 600 }],
  "export.svg": ["sheet", { layout: "S1" }],
  extend: ["shapes", { id: "L1", at: [990, 0], boundaries: ["L3"] }],
  fillet: ["shapes", { first: { id: "L1", ...at(800, 0) }, second: { id: "L4", ...at(1000, 200) }, radius: 50 }],
  "fixings.edit": ["drawings", (i) => ({ id: i.fixings, spacing: 500 })],
  get: ["shapes", { id: "R1" }],
  group: ["shapes", { ids: ["R1", "C1"] }],
  history: ["history", {}],
  "pdf.import": ["empty", { sheet: PANEL_PAGE, scales: [48], printed: 48, only: ["Circles"], replace: true, under: true }],
  "panels.read": ["empty", { sheet: PANEL_PAGE, scales: [48], printed: 48, numbers: "M-", only: ["M-1"], holes: "8 mm", drawn: true, replace: true, picture: { image: PIXEL, paper: 280 } }],
  "draw.holeDims": ["drilled panels", { panels: ["M-1"], each: true, whole: true }],
  "holes.check": ["drilled panels", { panels: ["M-1"], edge: 20, thickness: 10, fixed: 5 }],
  "holes.copy": ["drilled panels", { from: ["M-1"], to: ["M-2"], edges: { bottom: 75 }, spacing: 700, fixed: 5, replace: true }],
  "import.dxf": ["shapes", { text: DXF_LINE, merge: true }],
  join: ["shapes", { ids: ["L1", "L4"] }],
  "layer.active": ["shapes", { layer: "Extra" }],
  "layer.add": ["shapes", { name: "New", color: "#112233", scale: 1, work: "engrave", depth: 1 }],
  "layer.delete": ["shapes", { layer: "Extra" }],
  "layer.list": ["shapes", {}],
  "layer.set": ["shapes", { layer: "Extra", name: "Other", visible: false, work: "pocket", depth: "3/8\"" }],
  "layout.add": ["sheet", { name: "S2", scale: 2, center: [0, 0] }],
  "layout.delete": ["sheet", { layout: "S1" }],
  "layout.list": ["sheet", {}],
  "layout.set": ["sheet", { layout: "S1", name: "S9", title: "New", number: "9" }],
  list: ["shapes", { kind: "line", limit: 10, bbox: [0, 0, 2000, 2000] }],
  lock: ["shapes", { ids: ["R1"], locked: true }],
  measure: ["shapes", { id: "R1" }],
  mirror: ["shapes", { ids: ["R1"], from: [0, 0], to: [0, 100] }],
  move: ["shapes", { ids: ["R1"], by: [10, 20] }],
  offset: ["shapes", { id: "R1", distance: 20, side: [-100, -100] }],
  "opening.add": ["walls", { wall: "W1", symbol: "builtin:door-single", at: 1000 }],
  "cut.check": ["shapes", { ids: ["R1"], units: "mm", gap: 0.5, cutter: 6 }],
  "cutlist.set": ["cut list", { panel: ["1:100,100"], width: 1000, height: 500, color: "oak" }],
  "cutlist.omit": ["cut list", { panel: "1:100,100", area: true, color: "oak" }],
  "cutlist.keep": ["cut list", { panel: "1:100,100", area: true, color: "oak" }],
  "cutlist.add": ["cut list", { page: 2, color: "oak", box: [10, 10, 60, 40], width: 1000, height: 500 }],
  "cutlist.site": ["cut list", { site: [{ no: 1, page: 1, side: "width", from: 50, to: 350, at: 100, measured: 5000, who: "last", moves: [["1:300,100", 20]] }] }],
  "cutlist.clear": ["cut list", { panel: "1:100,100" }],
  "cutlist.extra": ["cut list", { fold: "25mm", top: "40mm", second: "12mm", secondBottom: 0, waste: 10, sheet: "1220 x 2440 mm", gap: "6mm", margin: "10mm", turn: true, color: "oak" }],
  "cutlist.fixes": ["cut list", {}],
  "cutlist.draw": ["cut list", { color: "oak", replace: true, sheets: [{ page: 1, width: 800, height: 600 }], list: { units: "in", scales: [{ page: 1, scale: 48 }], pieces: [100, 300].map((x) => ({ key: `1:${x},100`, id: "P-1", page: 1, width: 1200, height: 600, box: { minX: x - 35, minY: 82, maxX: x + 35, maxY: 118 }, shape: [{ x: 0, y: 0 }, { x: 1200, y: 0 }, { x: 1200, y: 600 }, { x: 0, y: 600 }] })) } }],
  "panels.number": ["drilled panels", { sheet: true }],
  "corners.relieve": ["notched part", { ids: ["N1", "N2"], cutter: 6, style: "tbone", at: [[140, 60], [30, 30]], layers: ["layer-1"] }],
  "export.cut": ["shapes", { layers: ["Extra"], units: "in", gap: 0.5, keepPlace: true, plainNames: true }],
  "export.cutsheets": ["shapes", { ids: ["R1"], units: "in", width: 2000, height: 3000, space: 10, margin: 10, turn: "any", copies: 2, cutter: 6 }],
  "panels.cut": ["drilled panels", { side: "back", units: "mm", hole: 8, sheet: "2440 x 1220 mm", gap: "6mm", margin: "10mm", turn: true }],
  "panels.edit": ["panels", (i) => ({ id: i.panels, panelWidth: 1000, joint: 12 })],
  "panels.export": ["panels", (i) => ({ id: i.panels })],
  "panels.info": ["panels", (i) => ({ id: i.panels })],
  purge: ["shapes", { symbols: true, layers: true, zeroLength: true }],
  "note.add": ["sheet", { text: "Make this higher", box: [[0, 0], [500, 500]] }],
  "note.answer": ["noted", { no: 1, text: "600 mm" }],
  "note.ask": ["noted", { no: 1, text: "How high?" }],
  "note.done": ["noted", { no: 1, did: "It is 600 mm high.", check: true }],
  "note.list": ["noted", { all: true }],
  "note.remove": ["noted", { no: 1 }],
  redo: ["history", {}],
  render: ["sheet", { as: "png", width: 600 }],
  "revisions.add": ["sheet", { text: "Second", no: "2", date: "2026-01-31" }],
  "revisions.edit": ["sheet", { no: "1", text: "Changed", date: "2026-02-01" }],
  "revisions.list": ["sheet", {}],
  "revisions.remove": ["sheet", { no: "1" }],
  "room.add": ["empty", { rooms: [{ name: "Office", x: 0, y: 0, width: 4000, height: 3000 }], thickness: 115 }],
  "room.check": ["walls", {}],
  "room.list": ["walls", {}],
  "room.tag": ["walls", { name: "Store", at: [1000, 1000], height: 3 }],
  "room.update": ["walls", (i) => ({ id: i.room, name: "Den", showArea: false })],
  rotate: ["shapes", { ids: ["R1"], about: [0, 0], deg: 30 }],
  scale: ["shapes", { ids: ["R1"], about: [0, 0], factor: 2 }],
  "sections.edit": ["drawings", (i) => ({ id: i.sections, scale: 4, insulation: 75 })],
  "sheet.text": ["sheet", { layout: "S1", text: "Note", at: [20, 80], height: 3, width: 50 }],
  "sheet.text.delete": ["sheet", (i) => ({ layout: "S1", id: i.text })],
  "sheet.text.edit": ["sheet", (i) => ({ layout: "S1", id: i.text, text: "Other", height: 4 })],
  "sheet.texts": ["sheet", { layout: "S1" }],
  "sheets.index": ["sheet", { at: [0, 0], title: "SHEETS" }],
  "sheets.update": ["sheet", {}],
  "solids.edit": ["solids", (i) => ({ id: i.solids, change: [{ solid: "body", w: 500 }] })],
  "solids.info": ["solids", (i) => ({ id: i.solids })],
  "solids.match": ["solids", (i) => ({ id: i.solids, corners: { "left front bottom": [0, 0], "right front bottom": [400, 0], "right back bottom": [550, 120], "left front top": [0, 200], "right front top": [400, 200], "right back top": [550, 320] } })],
  split: ["shapes", { id: "L1", at: [300, 0] }],
  style: ["shapes", { ids: ["R1"], color: "#112233", penWeight: 0.7, dash: "dashed", fill: "solid" }],
  "symbol.explode": ["symbols", (i) => ({ ids: [i.placed] })],
  "symbol.list": ["symbols", {}],
  "symbol.make": ["shapes", { ids: ["R1"], name: "Box" }],
  "symbol.place": ["symbols", { symbol: "Hole", at: [0, 0], scale: 1, rotationDeg: 45 }],
  "table.edit": ["solids", (i) => ({ id: i.table, set: [{ row: 0, column: 1, text: "9" }] })],
  "table.info": ["solids", (i) => ({ id: i.table })],
  "tag.add": ["shapes", { ids: ["R1"], tags: ["box"] }],
  "tag.list": ["shapes", {}],
  "tag.remove": ["shapes", { ids: ["C1"], tags: ["round"] }],
  "text.find": ["sheet", { find: "steel", matchCase: false, wholeWords: true }],
  "text.replace": ["sheet", { find: "steel", replace: "iron" }],
  "to-layer": ["shapes", { ids: ["R1"], layer: "Extra" }],
  trim: ["shapes", { id: "L1", at: [800, 0], cutters: ["L2"] }],
  "underlay.export": ["page", { pdf: PAGE_PDF, page: 1, keepLabels: true }],
  "underlay.info": ["picture", {}],
  "underlay.remove": ["picture", {}],
  "underlay.set": ["picture", { at: [5, 5], width: 500, fade: 0.3 }],
  undo: ["history", {}],
  ungroup: ["symbols", { ids: ["L1", "L2"] }],
  "view.fit": ["shapes", {}],
  "viewport.add": ["sheet", { layout: "S1", x: 10, y: 50, w: 100, h: 80, center: [0, 0], scale: 2 }],
  "viewport.delete": ["two viewports", (i) => ({ layout: "S1", viewport: i.viewport })],
  "viewport.layer": ["sheet", (i) => ({ layout: "S1", viewport: i.viewport, layer: "Extra", frozen: true })],
  "viewport.list": ["sheet", { layout: "S1" }],
  "viewport.set": ["sheet", (i) => ({ layout: "S1", viewport: i.viewport, x: 20, scale: 4 })],
  "wall.style": ["walls", { ids: ["W1"], style: "insulated" }],
  "wall.styles": ["walls", {}],
  "wall3d.edit": ["solids", (i) => ({ id: i.wall3d, width: 1500 })],
  "wall3d.info": ["solids", (i) => ({ id: i.wall3d })],
  "wall3d.list": ["solids", {}],
  "wall3d.notes": ["solids", (i) => ({ id: i.wall3d, callouts: true, dims: true })],
};

// ---------------------------------------------------------------- spoiled values

interface Bad {
  value: unknown;
  why: string;
  /** It must be refused; otherwise it only must not break anything. */
  refuse: boolean;
}

/** Fields that name something already in the drawing. */
const REFERENCES = ["id", "ids", "layer", "layout", "viewport", "wall", "view", "part", "boundaries", "cutters", "items", "around", "no", "symbol"];

const isPoint = (v: unknown) => (Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === "number")) || (!!v && typeof v === "object" && Object.keys(v).sort().join() === "x,y");

function spoil(command: string, key: string, schema: any, value: unknown): Bad[] {
  const out: Bad[] = [];
  const add = (value: unknown, why: string, refuse = false) => out.push({ value, why, refuse });
  const names = REFERENCES.includes(key) && !(key === "no" && command === "revisions.add") && !(key === "layer" && /^layer\.add$/.test(command)) && command !== "draw.mark"; // a mark may point to a view that is drawn later
  if (schema?.enum) add("nosuch", "not one of the choices", true);
  else if (isPoint(value) && key !== "widths") {
    add("abc", "not a point", true);
    add(["a", "b"], "letters for numbers", true);
    add([1], "one number", true);
    add([Infinity, 0], "infinite", true);
    add([1e12, -1e12], "very far away");
  } else if (typeof value === "number") {
    add("abc", "not a number", true);
    add(Infinity, "infinite", true);
    for (const n of [0, -100, 0.001, 1.5, 1e12]) add(n, String(n));
  } else if (typeof value === "string") {
    add({}, "an object for text", true);
    if (names) add("nosuch", "a name that does not exist", true);
    for (const s of ["", "x".repeat(3000), 'a <&> "q" \'s\' \\ %%d ü 中\nsecond line']) add(s, JSON.stringify(s.slice(0, 20)));
  } else if (typeof value === "boolean") add("yes", "text for yes or no", true);
  else if (Array.isArray(value)) {
    add(123, "a number for a list", true);
    add([], "an empty list");
    if (names) add(["nosuch"], "an id that does not exist", true);
    add([...value, ...value], "everything twice");
  } else if (value && typeof value === "object") add("abc", "text for an object");
  return out;
}

/** The values of the good call, three levels down: path, schema, value. */
function fields(schema: any, value: unknown, path: (string | number)[] = []): { path: (string | number)[]; schema: any; value: unknown }[] {
  if (path.length > 3 || !value || typeof value !== "object" || isPoint(value)) return [];
  if (Array.isArray(value)) return value.length && typeof value[0] === "object" ? fields(schema?.items, value[0], [...path, 0]) : [];
  return Object.entries(value as Args).flatMap(([k, v]) => {
    const sub = schema?.properties?.[k];
    return [{ path: [...path, k], schema: sub, value: v }, ...fields(sub, v, [...path, k])];
  });
}

const changed = (args: Args, path: (string | number)[], value: unknown) => {
  const copy = structuredClone(args);
  let o: any = copy;
  for (const p of path.slice(0, -1)) o = o[p];
  o[path.at(-1)!] = value;
  return copy;
};

function no(name: string, args: Args, why: string, sure: Sure) {
  const r = cmd(name, args);
  if (r?.ok) report(name, args, `accepted: ${JSON.stringify(r.data).slice(0, 140)}`, `a refusal (${why})`, sure);
}

function ready(name: string): Args {
  const [fixture, args] = GOOD[name];
  const ids = fresh(fixture);
  return structuredClone(typeof args === "function" ? args(ids) : args);
}

function sweep(name: string) {
  const def = listCommands().find((c) => c.name === name)!;
  const schema = def.args as any;
  if (!GOOD[name]) return report(name, {}, "the sweep has no good call for this command", "one in bench/sweep/commands.ts", "low");
  let args = ready(name);
  const good = cmd(name, args);
  if (name === "agent.instructions") return;
  if (good && !good.ok) return report(name, args, `the plain call is refused: ${good.error.message}`, "it works", "medium");
  // Twice in a row: it may refuse, it may not break.
  cmd(name, args);
  fresh("empty");
  cmd(name, args);
  args = ready(name);
  no(name, { ...args, nosuchfield: 1 }, "a field the command doesn't have", "low");
  for (const key of schema.required ?? []) {
    args = ready(name);
    delete args[key];
    no(name, args, `'${key}' is missing`, "medium");
  }
  for (const f of fields(schema, ready(name))) {
    for (const bad of spoil(name, String(f.path.at(-1)), f.schema, f.value)) {
      const spoiled = changed(ready(name), f.path, bad.value);
      if (bad.refuse) no(name, spoiled, `${f.path.join(".")}: ${bad.why}`, "medium");
      else cmd(name, spoiled);
    }
  }
}

/** One group per command, named "tcad:<command>". */
export const commandGroups: Record<string, () => Promise<void>> = Object.fromEntries(listCommands().map((c) => [`tcad:${c.name}`, async () => sweep(c.name)]));
