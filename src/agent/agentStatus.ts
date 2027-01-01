// What the agent is doing, in words a person can follow. Pure: the badge and the Agent panel
// both show the same line, and pass in the time.
import type { RunView } from "./agentRun";
import type { AgentStep, BridgeStatus } from "./bridgeClient";

type A = Record<string, unknown>;

const many = (v: unknown, one: string, plural = `${one}s`) => (Array.isArray(v) && v.length ? (v.length === 1 ? `1 ${one}` : `${v.length} ${plural}`) : plural);
/** Ids inside a list of changes, e.g. set_style's [{ids: [...]}, ...]. */
const idsIn = (v: unknown) => (Array.isArray(v) ? v.flatMap((c) => (Array.isArray((c as A | null)?.ids) ? ((c as A).ids as unknown[]) : [])) : v);
const named = (v: unknown) => (typeof v === "string" && v ? ` ${v.length > 40 ? `${v.slice(0, 39)}…` : v}` : "");

const PHRASES: Record<string, (a: A) => string> = {
  get_drawing_info: () => "looking over the drawing",
  list_entities: () => "looking through the objects",
  add_shapes: (a) => `drawing ${many(a.shapes, "shape")}`,
  move_rotate_scale: (a) => `moving or resizing ${many(a.ids, "object")}`,
  select: (a) => (Array.isArray(a.ids) && !a.ids.length ? "clearing the selection" : `selecting ${many(a.ids, "object")}`),
  delete_entities: (a) => `deleting ${many(a.ids, "object")}`,
  set_layer: (a) => `switching to layer${named(a.name)}`,
  undo: () => "undoing its own work",
  zoom_fit: () => "zooming to fit",
  copy_entities: (a) => `copying ${many(a.ids, "object")}`,
  arrange: (a) => `lining up ${many(a.items, "object")}`,
  edit_solids: () => "changing a 3D view",
  draw_wall_view: () => "drawing a 3D wall",
  draw_panels: () => "laying out wall panels",
  edit_panels: () => "changing a panel layout",
  draw_panel_details: () => "drawing panel details",
  draw_panel_flats: () => "drawing flat patterns",
  draw_folded_panel: (a) => `drawing panel${named(a.panel) || " as it is cut"}`,
  draw_panel_sections: () => "drawing panel wall sections",
  draw_panel_fixings: () => "drawing fastening layout",
  read_panels: (a) => `reading panels from${named(a.path) || " the PDF"}`,
  run_cut_list_job: (a) => `doing the whole cut list job of${named(a.path) || " the PDF"}`,
  run_trim_job: () => "estimating folded trim",
  run_hole_job: (a) => `putting holes on the panels of${named(a.path) || " the PDF"}`,
  carry_job: (a) => `carrying the job forward with${named(a.path) || " the new PDF"}`,
  recut_panels: () => "making files to cut damaged panels again",
  read_cut_list: (a) => `counting panels in${named(a.path) || " the PDF"}`,
  place_cut_list: () => "putting the counted panels on the drawing",
  correct_cut_list: () => "correcting the cut list",
  set_cut_extras: () => "adding folded edges, waste or a sheet size to the cut list",
  export_cut_list: (a) => `exporting the cut list${named(a.path)}`,
  check_pdf: (a) => `checking${named(a.path) || " the PDF"} before the job`,
  copy_holes: (a) => `copying holes to ${many(a.to, "panel")}`,
  dimension_holes: () => "dimensioning the holes of the panels",
  check_holes: () => "checking the holes of the panels",
  export_panel_list: (a) => `exporting panel list${named(a.path)}`,
  export_panel_cuts: (a) => `exporting cutting files${named(a.path)}`,
  relieve_corners: (a) => (a.remove === true ? "making corners square again" : "making room in inside corners"),
  check_cutting: () => "checking what will be cut",
  export_cutting: (a) => `exporting shapes to cut${named(a.path)}`,
  export_cut_sheets: (a) => `nesting parts onto sheets${named(a.path)}`,
  compare_versions: (a) => `comparing${named(a.oldPath)} with${named(a.newPath)}`,
  edit_panel_sections: () => "changing panel wall sections",
  edit_panel_fixings: () => "changing fastening layout",
  list_notes: () => "reading your notes",
  answer_note: (a) => `${a.question ? "asking about" : "finishing"} ${typeof a.note === "number" ? `note ${a.note}` : "a note"}`,
  list_revisions: () => "checking revisions",
  add_revision: (a) => `starting revision${named(a.no)}`,
  edit_revision: (a) => (a.remove ? `removing revision${named(a.no)}` : `changing revision${named(a.no)}`),
  draw_revision: (a) => `marking revision${named(a.no)}`,
  add_sheet_text: () => "adding notes on a sheet",
  edit_sheet_text: (a) => (a.remove ? "removing notes from a sheet" : a.id ? "changing notes on a sheet" : "reading notes on a sheet"),
  find_replace_text: (a) => (a.replace !== undefined ? "replacing text" : "finding text"),
  edit_underlay: (a) => (a.remove ? "removing background picture" : "checking or adjusting background picture"),
  edit_panel_details: () => "changing panel details",
  add_table: () => "adding a table",
  edit_table: () => "changing a table",
  add_callouts: (a) => `adding ${many(a.callouts, "callout")}`,
  add_view_dimensions: (a) => `adding ${many(a.dimensions, "dimension")} to a 3D view`,
  edit_wall_view: () => "changing a 3D wall",
  draw_solids: (a) => `drawing a 3D view of ${many(a.solids, "piece")}`,
  set_style: (a) => `styling ${many(idsIn(a.changes), "object")}`,
  offset: () => "making a parallel copy",
  fillet: () => "rounding a corner",
  chamfer: () => "bevelling a corner",
  trim: () => "trimming an object",
  extend: () => "extending an object",
  split: () => "splitting an object",
  boolean: (a) => `combining ${many(a.ids, "shape")}`,
  add_dimensions: (a) => `adding ${many(a.dimensions, "dimension")}`,
  dimension_plan: () => "dimensioning the floor plan",
  schedule_openings: () => "listing the doors and windows",
  draw_window_types: () => "drawing the window types",
  draw_interiors: () => "drawing the inside walls",
  schedule_rooms: () => "listing the rooms and their finishes",
  draw_roof: () => "drawing the roof plan",
  draw_elevations: () => "drawing the outside views",
  draw_wall_section: () => "drawing the wall section",
  draw_foundation: () => "drawing the foundation plan",
  draw_framing: () => "drawing the roof framing plan",
  draw_section: () => "cutting the building through",
  mark_views: () => "adding titles and marks",
  add_rooms: (a) => `building ${many(a.rooms, "room")}`,
  add_walls: (a) => `drawing ${many(a.walls, "wall")}`,
  set_wall_style: (a) => `setting the layers of ${many(idsIn(a.walls), "wall")}`,
  tag_rooms: (a) => `labelling ${many(a.rooms, "room")}`,
  set_sheet: () => "setting up the sheet",
  add_layout: (a) => `adding layout${named(a.name)}`,
  edit_viewports: (a) => `arranging ${many(a.viewports, "viewport")}`,
  insert_symbols: (a) => `placing ${many(a.symbols, "symbol")}`,
  measure: (a) => `measuring ${many(a.ids, "object")}`,
  set_document: () => "changing the drawing settings",
  view_drawing: () => "looking at a picture of the drawing",
  new_drawing: () => "starting a new drawing",
  open_drawing: (a) => `opening${named(a.path) || " a drawing"}`,
  save_drawing: (a) => `saving${named(a.path) || " the drawing"}`,
  export: (a) => `exporting${named(a.path) || " the drawing"}`,
  delete_file: (a) => `deleting file${named(a.path)}`,
  send_instructions: () => "sending instructions for you to check",
  list_files: () => "looking at the agent folder",
};

/** A tool call in a few words. Tools this version doesn't know keep their own name. */
export function describeStep(tool: string, args?: unknown): string {
  const phrase = Object.hasOwn(PHRASES, tool) ? PHRASES[tool] : undefined;
  return phrase ? phrase(args && typeof args === "object" ? (args as A) : {}) : tool.replaceAll("_", " ");
}

export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

export type RunStatusInput = Pick<RunView, "phase" | "doing" | "turn" | "maxTurns" | "heard" | "outcome"> & {
  startedAt: number;
  doingAt: number;
  heardAt: number;
};
export interface BridgeStatusInput {
  enabled: boolean;
  status: BridgeStatus;
  steps: AgentStep[];
  asking: boolean;
}

export interface AgentStatus {
  /** Changes only when the agent does something else, so it can be read aloud. */
  text: string;
  /** How long that has been going on. Empty for the first seconds. */
  time: string;
  /** "step 3 of 40", or empty. */
  progress: string;
  tone: "busy" | "ready" | "attention" | "waiting";
}

export const WAITING_FOR_MODEL = "waiting for the model";
/** A model that is already loaded normally answers sooner than this. */
const SLOW_START = 8_000;
/** Words normally stream steadily; a longer gap is worth mentioning. */
const QUIET = 20_000;

/** The status line, or null when there is nothing to show. */
export function agentStatus(run: RunStatusInput, bridge: BridgeStatusInput, now: number): AgentStatus | null {
  const since = (t: number) => (now - t >= 3000 ? elapsed(now - t) : "");
  const busy = run.phase !== "idle";
  const progress = busy && run.turn > 0 ? (run.maxTurns > 0 ? `step ${run.turn} of ${run.maxTurns}` : `step ${run.turn}`) : "";
  if (bridge.asking) return { text: "waiting for you: Allow or Deny", time: "", progress, tone: "attention" };
  if (busy) {
    const waited = now - run.doingAt;
    let text = run.doing;
    if (run.phase !== "stopping") {
      if (!run.heard && waited >= SLOW_START) text = `${run.doing} (it may still be loading)`;
      else if ((run.doing === "thinking" || run.doing === "writing") && now - run.heardAt >= QUIET) return { text: `${run.doing}, but quiet`, time: since(run.heardAt), progress, tone: "waiting" };
    }
    return { text, time: since(run.doingAt), progress, tone: run.doing.startsWith(WAITING_FOR_MODEL) || run.phase !== "working" ? "waiting" : "busy" };
  }
  if (bridge.enabled) {
    if (bridge.status !== "connected") return { text: bridge.status === "connecting" ? "connecting" : "not connected yet", time: "", progress: "", tone: "waiting" };
    const last = bridge.steps.at(-1);
    if (!last) return { text: "connected, no steps yet", time: "", progress: "", tone: "ready" };
    if (last.state === "running") return { text: last.text, time: since(last.at), progress: "", tone: "busy" };
    // An agent started elsewhere only shows up here when it uses a tool.
    const ago = now - last.endedAt;
    return { text: last.state === "failed" ? `last step failed: ${last.text}` : `last step: ${last.text}`, time: ago >= 3000 ? `${elapsed(ago)} ago` : "", progress: "", tone: last.state === "failed" ? "attention" : "ready" };
  }
  return run.outcome ? { text: run.outcome, time: "", progress: "", tone: run.outcome === "finished" ? "ready" : "attention" } : null;
}
