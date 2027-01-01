// Every tool: one call that should work, then the same call with each field spoiled in turn. The bad
// values come from the tool's own schema, so a new field is tried without anyone writing a case for it.
import { AGENT_TOOLS } from "../../src/agent/toolDefs";
import { call, no, report, store } from "./world";
import { on } from "./fixtures";

type Args = Record<string, any>;
interface Good {
  on: string;
  args: Args | (() => Args | Promise<Args>);
  /** Calls that have to come first. */
  first?: [string, Args][];
}

const id = (name: string) => store().doc.entities.find((e) => e.tags?.includes(name))?.id ?? name;
const sheetTextId = async () => (await call("edit_sheet_text", { layout: "S1" })).data?.texts?.[0]?.id ?? "none";
const plate = "plate with notes and a sheet";
const solids = { at: { x: 0, y: 400 }, name: "box3d", solids: [{ kind: "box", x: 0, y: 0, z: 0, w: 400, d: 300, h: 200, name: "body" }] };
const wall3d = { at: { x: 0, y: 4000 }, name: "w3d", from: "aluminum-composite" };
const table = { at: { x: 0, y: 400 }, name: "tab", rows: [["A", "1"], ["B", "2"]] };
const square = { shapes: [{ kind: "rect", name: "a", from: { x: 300, y: 0 }, to: { x: 400, y: 100 } }, { kind: "rect", name: "b", from: { x: 350, y: 50 }, to: { x: 450, y: 150 } }] };
const cross = { shapes: [{ kind: "line", name: "h", a: { x: 300, y: 0 }, b: { x: 500, y: 0 } }, { kind: "line", name: "v", a: { x: 300, y: 0 }, b: { x: 300, y: 200 } }, { kind: "line", name: "c", a: { x: 400, y: -50 }, b: { x: 400, y: 50 } }] };

const GOOD: Record<string, Good> = {
  list_entities: { on: plate, args: { kind: "line", limit: 10, bbox: { minX: 0, minY: 0, maxX: 500, maxY: 500 } } },
  add_shapes: { on: plate, args: { shapes: [{ kind: "circle", center: { x: 0, y: 0 }, r: 20, name: "c2", penWeight: 0.5 }, { kind: "text", text: "Hi", position: { x: 0, y: -20 }, size: 5 }, { kind: "slot", center: { x: 60, y: -60 }, length: 40, width: 10, rotation: 90, layer: "Layer 1" }] } },
  move_rotate_scale: { on: plate, args: () => ({ ids: [id("plate")], dx: 10, dy: 5, angleDeg: 30, scale: 2 }) },
  select: { on: plate, args: () => ({ ids: [id("plate")] }) },
  delete_entities: { on: plate, args: () => ({ ids: [id("hole")] }) },
  set_layer: { on: plate, args: { name: "Extra", work: "pocket", depth: "3/8 in", ids: ["hole"] } },
  undo: { on: plate, first: [["add_shapes", square]], args: { steps: 1 } },
  copy_entities: { on: plate, args: () => ({ ids: [id("hole")], dx: 30, count: 3, name: "holes" }) },
  arrange: { on: plate, args: () => ({ items: [id("plate"), id("edge")], direction: "row", gap: 20 }) },
  draw_solids: { on: "empty drawing", args: solids },
  edit_solids: { on: "empty drawing", first: [["draw_solids", solids]], args: { name: "box3d", change: [{ solid: "body", w: 500 }] } },
  draw_wall_view: { on: "empty drawing", args: { ...wall3d, width: 1200, height: 900, notes: true } },
  edit_wall_view: { on: "empty drawing", first: [["draw_wall_view", wall3d]], args: { name: "w3d", change: [{ layer: 0, thickness: 6 }], width: 1500 } },
  draw_panels: { on: "empty drawing", args: { name: "p", width: 6000, height: 3000, panelWidth: 1200, panelHeight: 1500, joint: 12, openings: [{ x: 500, y: 500, width: 900, height: 900 }] } },
  edit_panels: { on: "composite wall", args: { name: "north", panelWidth: "3 ft", joint: "1/2 in" } },
  draw_panel_details: { on: "composite wall", args: { panels: "north", name: "det", insulation: 50 } },
  edit_panel_details: { on: "composite wall", first: [["draw_panel_details", { panels: "north", name: "det" }]], args: { name: "det", fill: "sealant", scale: 4 } },
  draw_panel_flats: { on: "composite wall", args: { panels: "north", name: "flat" } },
  draw_folded_panel: { on: "empty drawing", args: { panel: "P-1", width: "40 in", height: "24 in", fold: "1 in", left: "2 in", second: "1/2 in", secondTop: "0 in", notchFold: "0 in", bend: "0.1 in", clearance: "0 in", quantity: 3, notches: [{ at: "top-right", width: "8 in", height: "6 in" }], openings: [{ x: "10 in", y: "8 in", width: "5 in", height: "5 in" }], holes: [{ x: "2 in", y: "2 in", d: "1/4 in", fixed: true }], replace: true } },
  draw_panel_sections: { on: "composite wall", args: { panels: "north", name: "sec", scale: 4, insulation: 50, sheathing: 16, studs: 400, spacing: 600, columns: 2 } },
  edit_panel_sections: { on: "wall with fastening layout and sections", args: { name: "sec", scale: 4, insulation: 75 } },
  draw_panel_fixings: { on: "composite wall", args: { panels: "north", name: "fix", spacing: 600 } },
  edit_panel_fixings: { on: "wall with fastening layout and sections", args: { name: "fix", spacing: 500 } },
  read_panels: { on: "PDF of panels in the folder", args: { path: "panels.pdf", page: 1, numbers: "M-", only: ["M-1"], printed: 48, hole: "5/16 in", replace: true } },
  run_cut_list_job: { on: "PDF of colored panels in the folder", args: { path: "colors.pdf", color: "oak", asked: "Oak cut list with cutting files, 1 inch folds, then 1/2 inch folded again, 10 percent waste, sheets of 48 by 96 that may be turned, 1/4 cutter, 1/2 edge, first panels 48 by 24", pages: [1], cuts: true, fold: "1 in", second: "1/2 in", waste: 10, sheet: "48 x 96 in", gap: "1/4 in", margin: "1/2 in", turn: true, first: "48 x 24 in", folder: "oak job" } },
  run_hole_job: { on: "PDF of panels with and without holes in the folder", args: { path: "wall.pdf", panels: ["all"], asked: "Holes for all panels, 2 inches from the sides", page: 1, sides: "2 in", folder: "holes job" } },
  run_trim_job: { on: "PDF of panels in the folder", args: { path: "panels.pdf", asked: "Estimate the cornice, 2 inch folds, sheets of 62 by 196 inches", name: "Cornice", units: "in", joint: "3/4 in", longest: "10 ft", buildings: [{ name: "Main", prefix: "M-" }], profiles: [{ name: "Cornice", height: "14 in", pieces: [{ name: "top", face: "4+8+2" }, { name: "bottom", face: "6+2", back: "2 in", deep: "4 in" }], between: ["joint"], below: "free" }], runs: [{ building: "Main", name: "North", ref: "page 1", profile: "Cornice", length: "20 ft", ends: ["outside", "inside"] }], soffits: [{ building: "Main", name: "Canopy", across: "24; 48", deep: "30", joined: ["front"] }], unread: ["the west end"], fold: "2 in", sheet: "62 x 196 in", folder: "trim job" } },
  read_cut_list: { on: "PDF of colored panels in the folder", args: { path: "colors.pdf", color: "oak", pages: [1] } },
  correct_cut_list: { on: "PDF of colored panels in the folder", first: [["read_cut_list", { path: "colors.pdf", color: "oak" }]], args: { action: "set_size", panel: "P-2", width: "31 1/2 in" } },
  place_cut_list: { on: "PDF of colored panels in the folder", first: [["read_cut_list", { path: "colors.pdf", color: "oak" }]], args: { replace: true } },
  set_cut_extras: { on: "PDF of colored panels in the folder", first: [["read_cut_list", { path: "colors.pdf", color: "oak" }]], args: { said: "1 inch folds, then 1/2 inch folded again, 10 percent waste, sheets of 48 by 96", fold: "1 in", second: "1/2 in", waste: 10, sheet: "48 x 96 in", gap: "1/4 in", margin: "1/2 in", turn: true } },
  export_cut_list: { on: "PDF of colored panels in the folder", first: [["read_cut_list", { path: "colors.pdf", color: "oak" }]], args: { path: "oak.xlsx" } },
  check_pdf: { on: "PDF of colored panels in the folder", args: { path: "colors.pdf", asked: "48 x 24 panels", pages: [1] } },
  copy_holes: { on: "drilled panels", args: { from: ["M-1"], to: ["M-2"], edges: { bottom: 75 }, spacing: 700, fixed: 5, replace: true } },
  dimension_holes: { on: "drilled panels", args: { panels: ["M-1"], each: true } },
  check_holes: { on: "drilled panels", args: { panels: ["M-1"], edge: 20, thickness: 10, fixed: 5 } },
  export_panel_list: { on: "composite wall", args: { panels: "north", path: "l.xlsx" } },
  export_panel_cuts: { on: "composite wall", args: { panels: "north", path: "c.zip", hole: 8, side: "back", units: "in" } },
  check_cutting: { on: plate, args: () => ({ ids: [id("plate"), id("hole")], units: "mm", gap: 0.5, cutter: 6, meant: ["slant"] }) },
  relieve_corners: { on: plate, first: [["add_shapes", { shapes: [{ kind: "rect", from: { x: 60, y: 60 }, to: { x: 90, y: 80 }, name: "slot" }] }]], args: { ids: ["slot"], cutter: "1/8 in", style: "tbone" } },
  recut_panels: { on: "saved job and a changed PDF in the folder", args: { folder: "saved job", asked: "One P-1 is damaged", panels: [{ panel: "P-1", count: 1 }] } },
  carry_job: { on: "saved job and a changed PDF in the folder", args: { folder: "saved job", path: "job-new.pdf", asked: "One more panel", oldPath: "job-old.pdf" } },
  compare_versions: { on: "saved job and a changed PDF in the folder", args: { oldPath: "job-old.pdf", newPath: "job-new.pdf", out: "compared.pdf", scale: 48 } },
  export_cut_sheets: { on: plate, args: () => ({ ids: [id("plate"), id("hole")], units: "mm", gap: 0.5, cutter: 6, width: 1220, height: 2440, space: 12, margin: 12, turn: "any", copies: 2, meant: ["slant"], path: "sheets.zip" }) },
  export_cutting: { on: plate, args: () => ({ ids: [id("plate"), id("hole")], units: "in", gap: 0.5, cutter: 6, meant: ["slant"], path: "cut.dxf" }) },
  list_notes: { on: "notes from the user", args: {} },
  answer_note: { on: "notes from the user", args: { note: 1, did: "Made it higher." } },
  add_revision: { on: plate, args: { text: "Changed", no: "5", date: "2026-01-31" } },
  edit_revision: { on: plate, args: { no: "1", text: "Changed words", date: "2026-02-01" } },
  draw_revision: { on: plate, args: () => ({ around: [id("plate")], no: "1", arc: 6 }) },
  add_sheet_text: { on: plate, args: { layout: "S1", text: "Note", at: { x: 20, y: 80 }, height: 3, width: 50, align: "left" } },
  edit_sheet_text: { on: plate, args: async () => ({ layout: "S1", id: await sheetTextId(), text: "Other", height: 4, width: 60 }) },
  find_replace_text: { on: plate, args: { find: "steel", replace: "iron", matchCase: false, wholeWords: true } },
  edit_underlay: { on: "drawing over a picture", args: { at: { x: 5, y: 5 }, width: 500, fade: 0.3 } },
  add_table: { on: "empty drawing", args: { ...table, widths: [30, 30], size: 3, lines: "grid", title: "T", header: true } },
  edit_table: { on: "empty drawing", first: [["add_table", table]], args: { name: "tab", set: [{ row: 0, column: 1, text: "9" }], size: 4 } },
  add_callouts: { on: plate, args: { callouts: [{ text: "Hole", tip: { x: 50, y: 50 }, at: { x: 250, y: 80 } }] } },
  add_view_dimensions: { on: "empty drawing", first: [["draw_solids", solids]], args: { view: "box3d", dimensions: [{ measure: "width" }, { measure: "height", side: "left" }] } },
  set_style: { on: plate, args: () => ({ changes: [{ ids: [id("plate")], color: "#112233", penWeight: 0.7, dash: "dashed", fill: "solid" }] }) },
  offset: { on: plate, args: () => ({ id: id("plate"), distance: 5, side: { x: -50, y: -50 } }) },
  fillet: { on: "empty drawing", first: [["add_shapes", cross]], args: () => ({ id1: id("h"), pick1: { x: 450, y: 0 }, id2: id("v"), pick2: { x: 300, y: 150 }, radius: 20 }) },
  chamfer: { on: "empty drawing", first: [["add_shapes", cross]], args: () => ({ id1: id("h"), pick1: { x: 450, y: 0 }, id2: id("v"), pick2: { x: 300, y: 150 }, d1: 20, d2: 30 }) },
  trim: { on: "empty drawing", first: [["add_shapes", cross]], args: () => ({ id: id("h"), pick: { x: 480, y: 0 } }) },
  extend: { on: "empty drawing", first: [["add_shapes", { shapes: [{ kind: "line", name: "s", a: { x: 0, y: 0 }, b: { x: 50, y: 0 } }, { kind: "line", name: "wall", a: { x: 100, y: -50 }, b: { x: 100, y: 50 } }] }]], args: () => ({ id: id("s"), pick: { x: 45, y: 0 } }) },
  split: { on: plate, args: () => ({ id: id("edge"), at: { x: 100, y: 130 } }) },
  boolean: { on: "empty drawing", first: [["add_shapes", square]], args: () => ({ op: "union", ids: [id("a"), id("b")] }) },
  add_dimensions: { on: plate, args: { dimensions: [{ type: "horizontal", p1: { x: 0, y: 0 }, p2: { x: 200, y: 0 }, offset: -20 }] } },
  dimension_plan: { on: "empty drawing", first: [["add_rooms", { rooms: [{ name: "Office", x: 0, y: 0, width: 4000, height: 3000 }], thickness: 115 }]], args: { openings: "edges" } },
  schedule_openings: { on: "empty drawing", first: [["add_walls", { walls: [{ a: { x: 0, y: 0 }, b: { x: 4000, y: 0 }, thickness: 115, name: "w1" }] }], ["insert_symbols", { symbols: [{ symbol: "door-single", position: { x: 1000, y: 0 }, wallId: "w1" }, { symbol: "window", position: { x: 3000, y: 0 }, wallId: "w1" }] }]], args: { doorHeight: 2032, windowHeight: 1200, windowSill: 900, doors: "each", set: [{ mark: "A", type: "CASEMENT", remarks: "TEMPERED", height: 1000, sill: 1000, newMark: "B" }] } },
  draw_roof: { on: "empty drawing", first: [["add_rooms", { rooms: [{ name: "Cabin", x: 0, y: 0, width: 6000, height: 4000 }], thickness: 115 }]], args: { form: "gable", rise: 6, ridge: "x", plate: 2500, heel: 150, eave: 400, rake: 300, extras: [{ name: "Porch", from: { x: 2000, y: -1500 }, to: { x: 4000, y: -115 }, form: "shed", rise: 3, plate: 2100 }], at: { x: 12000, y: 0 } } },
  draw_elevations: { on: "empty drawing", first: [["add_rooms", { rooms: [{ name: "Cabin", x: 0, y: 0, width: 6000, height: 4000 }], thickness: 115 }], ["draw_roof", {}]], args: { sides: ["bottom", "right"], siding: "board-batten", roofing: "standing-seam", ground: 250 } },
  draw_section: { on: "empty drawing", first: [["add_rooms", { rooms: [{ name: "Cabin", x: 0, y: 0, width: 6000, height: 4000 }], thickness: 115 }], ["draw_roof", {}]], args: { look: "right", cut: 2500, ceiling: "flat", footing: 900, insulation: 300 } },
  draw_wall_section: { on: "empty drawing", first: [["add_rooms", { rooms: [{ name: "Cabin", x: 0, y: 0, width: 6000, height: 4000 }], thickness: 115 }], ["draw_roof", {}]], args: { side: "bottom", cut: 2500, details: true, siding: "lap-siding", roofing: "shingles", ceiling: "flat", footing: 900 } },
  draw_window_types: { on: "empty drawing", first: [["add_walls", { walls: [{ a: { x: 0, y: 0 }, b: { x: 4000, y: 0 }, thickness: 115, name: "w1" }] }], ["insert_symbols", { symbols: [{ symbol: "door-single", position: { x: 1000, y: 0 }, wallId: "w1" }, { symbol: "window", position: { x: 3000, y: 0 }, wallId: "w1" }] }]], args: { doors: true, notes: true } },
  draw_interiors: { on: "empty drawing", first: [["add_rooms", { rooms: [{ name: "Bath", x: 0, y: 0, width: 3000, height: 2500 }], thickness: 115 }], ["insert_symbols", { symbols: [{ symbol: "toilet", position: { x: 1500, y: 2140 } }] }]], args: { rooms: ["Bath"], look: ["up", "left"], cabinets: false } },
  schedule_rooms: { on: "empty drawing", first: [["add_rooms", { rooms: [{ name: "Cabin", x: 0, y: 0, width: 6000, height: 4000 }], thickness: 115 }]], args: { set: [{ room: "Cabin", floor: "TILE", height: 2500 }], usual: true, numbers: true } },
  draw_foundation: { on: "empty drawing", first: [["add_rooms", { rooms: [{ name: "Cabin", x: 0, y: 0, width: 6000, height: 4000 }], thickness: 115 }]], args: { footing: 900, notes: true } },
  draw_framing: { on: "empty drawing", first: [["add_rooms", { rooms: [{ name: "Cabin", x: 0, y: 0, width: 6000, height: 4000 }], thickness: 115 }], ["draw_roof", {}]], args: { frame: "rafters", spacing: 600, notes: true } },
  mark_views: { on: plate, args: () => ({ titles: [{ name: "PLATE", number: "1", under: [id("plate")], scale: "FULL SIZE" }, { name: "SIDE", at: { x: 400, y: 0 } }], marks: [{ kind: "section", view: "SIDE", from: { x: 100, y: -20 }, to: { x: 100, y: 160 }, look: "right", whole: true }, { kind: "elevation", view: "SIDE", at: { x: -60, y: 60 }, look: "right", small: true }, { kind: "detail", view: "PLATE", at: { x: 260, y: 160 }, center: { x: 180, y: 110 }, radius: 15 }, { kind: "detail", view: "PLATE", at: { x: 260, y: 60 }, around: [id("edge")] }], grid: { x: [0, 200], y: [0, 130], xLabels: ["1", "2"], yLabels: ["A", "B"], whole: false } }) },
  add_rooms: { on: "empty drawing", args: { rooms: [{ name: "Office", x: 0, y: 0, width: 4000, height: 3000 }], thickness: 115 } },
  add_walls: { on: "empty drawing", args: { walls: [{ a: { x: 0, y: 0 }, b: { x: 4000, y: 0 }, thickness: 115, name: "w1" }] } },
  set_wall_style: { on: "empty drawing", first: [["add_walls", { walls: [{ a: { x: 0, y: 0 }, b: { x: 4000, y: 0 }, name: "w1" }] }]], args: () => ({ walls: [{ ids: [id("w1")], style: "insulated" }] }) },
  tag_rooms: { on: "empty drawing", first: [["add_rooms", { rooms: [{ name: "", x: 0, y: 0, width: 4000, height: 3000 }] }]], args: { rooms: [{ name: "Store", at: { x: 2000, y: 1500 }, size: 3 }] } },
  set_sheet: { on: plate, args: { paper: "a3", landscape: true, titleBlock: { title: "T", sheetNo: "1" } } },
  add_layout: { on: plate, args: { name: "S2", scale: 2, center: { x: 100, y: 50 } } },
  edit_viewports: { on: plate, args: { layout: "S1", viewports: [{ x: 10, y: 50, w: 100, h: 80, center: { x: 0, y: 0 }, scale: 2 }] } },
  insert_symbols: { on: "rooms", args: { symbols: [{ symbol: "north", position: { x: 6000, y: 1000 }, rotationDeg: 0, scale: 1 }] } },
  measure: { on: plate, args: () => ({ ids: [id("plate")] }) },
  set_document: { on: plate, args: { units: "mm", standard: "ISO", scale: 2, dimensions: { decimals: 1, textHeight: 3, arrowSize: 3 } } },
  view_drawing: { on: plate, args: { maxSize: 512, layout: "S1" } },
  new_drawing: { on: "empty drawing", args: { type: "part", units: "mm" } },
  export: { on: plate, args: { path: "e.pdf", format: "pdf", paper: "a4", landscape: true, scale: 2 } },
  save_drawing: { on: plate, args: { path: "s.tcad" } },
  open_drawing: { on: "empty drawing", first: [["add_shapes", square], ["save_drawing", { path: "o.tcad" }]], args: { path: "o.tcad" } },
  delete_file: { on: plate, first: [["save_drawing", { path: "d.tcad" }]], args: { path: "d.tcad" } },
};

const isLength = (s: any) => Array.isArray(s?.type) && s.type.includes("number");
/** Fields where text is a name of something, so a wrong one must be refused. */
const REFERENCES = ["panels", "layout", "view", "part", "to", "id", "id1", "id2", "wallId", "no", "symbol", "layer", "inside"];

/** Bad values for one field. refuse: it must not be accepted. harmless: accepting it does no damage. */
function spoil(key: string, s: any, value: unknown, tool: string): { value: unknown; why: string; refuse: boolean; harmless: boolean }[] {
  const out: { value: unknown; why: string; refuse: boolean; harmless: boolean }[] = [];
  const add = (v: unknown, why: string, refuse = true, harmless = false) => out.push({ value: v, why, refuse, harmless });
  if (s.enum) add("nosuch", "not one of the choices");
  else if (isLength(s)) {
    add("abc", "not a size");
    add(0, "zero", s.exclusiveMinimum === 0);
    add(-100, "below zero", s.exclusiveMinimum === 0 || s.minimum === 0);
    add(1e9, "a thousand kilometres", false);
    add(0.001, "almost nothing", false);
  } else if (s.type === "number" || s.type === "integer") {
    add("abc", "not a number");
    add(0, "zero", s.exclusiveMinimum === 0 || s.minimum > 0, key === "limit");
    add(-5, "below zero", s.exclusiveMinimum === 0 || s.minimum >= 0, key === "limit");
    add(1e9, "huge", s.maximum !== undefined);
    if (s.type === "integer") add(1.5, "not a whole number", false);
  } else if (s.type === "string") {
    add(123, "a number for text", false);
    add("", "empty", false);
    const isNewName = key === "name" && !tool.startsWith("edit_");
    const names = REFERENCES.includes(key) && !(key === "no" && tool === "add_revision") && !(tool === "edit_revision" && key === "to") && !(tool === "mark_views"); // a mark may point to a view that is drawn later
    if (names || (key === "name" && !isNewName)) add("nosuch", "a name that does not exist", true);
    add("x".repeat(3000), "3000 letters", false);
  } else if (s.type === "boolean") add("yes", "text for yes or no", false);
  else if (s.type === "array") {
    add([], "an empty list", !!s.minItems, true);
    add("abc", "text for a list");
    if (Array.isArray(value)) add([...value, ...value], "everything twice", false);
  } else add("abc", "text for an object");
  return out;
}

/** The fields of the good call, three levels down: path, schema, value. */
function fields(schema: any, value: unknown, path: (string | number)[] = []): { path: (string | number)[]; schema: any; value: unknown }[] {
  if (path.length > 4 || !value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.length ? fields(schema.items, value[0], [...path, 0]) : [];
  let s = schema;
  if (s?.anyOf) {
    const o = value as Args;
    s = s.anyOf.find((b: any) => Object.keys(o).every((k) => k in (b.properties ?? {})) && ["kind", "type"].every((k) => !b.properties?.[k]?.const || b.properties[k].const === o[k])) ?? s.anyOf[0];
  }
  return Object.entries(value as Args).flatMap(([k, v]) => {
    const sub = s?.properties?.[k];
    if (!sub || sub.const) return [];
    return [{ path: [...path, k], schema: sub, value: v }, ...fields(sub, v, [...path, k])];
  });
}

const changed = (args: Args, path: (string | number)[], value: unknown) => {
  const copy = structuredClone(args);
  let o: any = copy;
  for (const p of path.slice(0, -1)) o = o[p];
  if (value === undefined) delete o[path.at(-1)!];
  else o[path.at(-1)!] = value;
  return copy;
};

async function ready(g: Good): Promise<Args> {
  await on(g.on);
  for (const [t, a] of g.first ?? []) await call(t, a);
  return structuredClone(typeof g.args === "function" ? await g.args() : g.args);
}

async function sweep(tool: string) {
  const def = AGENT_TOOLS.find((t) => t.name === tool)!;
  const schema = def.inputSchema as any;
  const g = GOOD[tool];
  if (!g) {
    // No good call written for it: still try it empty and with a field it doesn't have.
    if (!["get_drawing_info", "zoom_fit", "list_files", "list_revisions", "send_instructions"].includes(tool)) return report(tool, {}, "the sweep has no good call for this tool", "one in bench/sweep/every-tool.ts", "low");
    await on(plate);
    await call(tool, {});
    // Tools without any fields may ignore one.
    return void (await call(tool, { nosuch: 1 }));
  }
  let args = await ready(g);
  const good = await call(tool, args);
  if (!good.ok) return report(tool, args, `the plain call is refused: ${good.error}`, "it works", "medium");
  // Twice in a row: it may refuse, it may not break.
  await call(tool, args);
  // With nothing drawn: the same.
  await on("empty drawing");
  await call(tool, args);
  args = await ready(g);
  await no(tool, { ...args, nosuchfield: 1 }, "a field the tool doesn't have", "low");
  for (const key of schema.required ?? []) {
    args = await ready(g);
    if (key in args) await no(tool, changed(args, [key], undefined), `'${key}' is missing`, "medium");
  }
  // A field the description offers must be one the tool takes.
  for (const f of fields(schema, args)) {
    for (const bad of spoil(String(f.path.at(-1)), f.schema, f.value, tool)) {
      args = await ready(g);
      const spoiled = changed(args, f.path, bad.value);
      // Accepting a harmless value, such as an empty list, is right: a small model sends them, and nothing goes wrong.
      if (bad.refuse && !bad.harmless) await no(tool, spoiled, `${f.path.join(".")}: ${bad.why}`, "medium");
      else await call(tool, spoiled);
    }
  }
}

export const everyTool: Record<string, () => Promise<void>> = Object.fromEntries(AGENT_TOOLS.map((t) => [t.name, () => sweep(t.name)]));

/** Fields the schema offers that the good calls above never send: the tool must at least know them. */
export async function knownFields(tool: string) {
  const g = GOOD[tool];
  const schema = AGENT_TOOLS.find((t) => t.name === tool)!.inputSchema as any;
  if (!g) return;
  for (const [key, s] of Object.entries<any>(schema.properties ?? {})) {
    const args = await ready(g);
    if (key in args) continue;
    const sample = s.enum?.[0] ?? (isLength(s) || s.type === "number" || s.type === "integer" ? Math.max(s.minimum ?? 2, 2) : s.type === "boolean" ? true : s.type === "string" ? "x" : undefined);
    if (sample === undefined) continue;
    const r = await call(tool, { ...args, [key]: sample });
    if (!r.ok && /unknown (field|argument)|not a field|doesn't take/i.test(r.error) && new RegExp(`['"]${key}['"]`).test(r.error)) report(tool, { ...args, [key]: sample }, `the schema offers '${key}' but the tool says: ${r.error}`, "a field in the schema is taken", "high");
  }
}
