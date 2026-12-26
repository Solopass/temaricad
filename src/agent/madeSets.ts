// What the drawing holds that one tool draws and another changes: panel layouts, their details, sections and fastening layouts, 3D walls and views, tables.
// A model that sees only lines and counts tries to change these line by line, or draws them again.
import type { CadDocument, Entity } from "../kernel/types";
import { wallThickness } from "../kernel/wallBuild";
import { round } from "./common";

type Told = Record<string, unknown>;

/** The tool that changes what this shape is part of, by the shape that carries its settings. */
function carried(e: Entity): { tool: string; tell: (doc?: CadDocument) => Told } | null {
  if (e.kind === "text" && e.table) {
    // The list of a panel layout follows the layout and goes by its name.
    if (e.table.panels) return null;
    if (e.table.openings) { const { openings, rows } = e.table; return { tool: "schedule_openings", tell: () => ({ what: openings === "window" ? "window schedule" : "door schedule", rows: rows.length - 1 }) }; }
    if (e.table.rooms) { const { rows } = e.table; return { tool: "schedule_rooms", tell: () => ({ what: "room finish schedule", rows: rows.length - 1 }) }; }
    const { rows } = e.table;
    return { tool: "edit_table", tell: () => ({ what: "table", rows: rows.length, firstRow: rows[0]?.join(" | ").slice(0, 80) }) };
  }
  if (e.kind !== "polyline") return null;
  if (e.roof) {
    const r = e.roof;
    return { tool: "draw_roof", tell: () => ({ what: "roof plan", form: r.form, rise: round(r.slope * 12), plate: round(r.plate), eave: round(r.eave), rake: round(r.rake), ...(r.extras?.length ? { extras: r.extras.length } : {}) }) };
  }
  if (e.elevation) {
    const { side, siding, roofing } = e.elevation;
    return { tool: "draw_elevations", tell: () => ({ what: "outside view", side, siding, roofing }) };
  }
  if (e.wallCut) {
    const { view, side, cut, ceiling } = e.wallCut;
    return { tool: "draw_wall_section", tell: () => ({ what: view === "wall" ? "wall section" : `${view} detail of a wall section`, side, cut: round(cut), ceiling }) };
  }
  if (e.foundation) {
    const { footing } = e.foundation;
    return { tool: "draw_foundation", tell: () => ({ what: "foundation plan", footing: round(footing) }) };
  }
  if (e.framing) {
    const { frame, spacing } = e.framing;
    return { tool: "draw_framing", tell: () => ({ what: "roof framing plan", frame, spacing: round(spacing) }) };
  }
  if (e.interior) {
    const { look, cabinets } = e.interior;
    return { tool: "draw_interiors", tell: () => ({ what: "view of an inside wall", look, cabinets }) };
  }
  if (e.openingTypes) {
    const { doors } = e.openingTypes;
    return { tool: "draw_window_types", tell: () => ({ what: doors ? "drawings of the window and door types" : "drawings of the window types" }) };
  }
  if (e.section) {
    const { look, cut, ceiling } = e.section;
    return { tool: "draw_section", tell: () => ({ what: "building section", look, cut: round(cut), ceiling }) };
  }
  if (e.panels) {
    const p = e.panels;
    return {
      tool: "edit_panels",
      tell: () => ({
        what: "panel layout",
        ...(p.name ? { title: p.name } : {}),
        width: round(p.width),
        height: round(p.height),
        panelWidth: round(p.panelWidth),
        panelHeight: round(p.panelHeight),
        ...(p.openings?.length ? { openings: p.openings.slice(0, 20).map((o) => ({ ...(o.name ? { name: o.name } : {}), kind: o.kind ?? (/\b(door|entry|entrance)/i.test(o.name ?? "") ? "door" : "window"), x: round(o.x), y: round(o.y), width: round(o.width), height: round(o.height) })) } : {}),
      }),
    };
  }
  if (e.view3d?.wall) {
    const { wall } = e.view3d;
    return {
      tool: "edit_wall_view",
      tell: () => ({ what: "3D wall", width: round(wall.width), height: round(wall.height), thickness: round(wallThickness(wall)), layers: wall.layers.map((l) => ({ layer: l.name ?? l.kind, ...(l.thickness === undefined ? {} : { thickness: round(l.thickness) }) })) }),
    };
  }
  if (e.view3d) return { tool: "edit_solids", tell: () => ({ what: "3D view" }) };
  if (e.panelDetails) return { tool: "edit_panel_details", tell: () => ({ what: "panel details" }) };
  if (e.panelView) {
    const { kind, of, layout } = e.panelView;
    const wall = (doc?: CadDocument) => { const c = doc?.entities.find((x) => x.kind === "polyline" && x.panels && x.groups?.at(-1) === layout); return c ? { panels: nameOf(c) } : {}; };
    if (kind === "fixings") return { tool: "edit_panel_fixings", tell: (doc) => ({ what: "fastening layout", ...wall(doc) }) };
    return { tool: "edit_panel_sections", tell: (doc) => ({ what: "wall sections", ...wall(doc), cuts: (of.cuts ?? []).map((c) => ({ name: c.name, x: round(c.x) })) }) };
  }
  return null;
}

/** Name of a set: what its shapes are called, or the id of the one that carries the settings. */
const nameOf = (e: Entity) => e.tags?.[0] ?? e.id;

/** Everything in the drawing that goes by one name and has its own tool to change it. */
export function madeSets(doc: CadDocument) {
  const all = doc.entities.flatMap((e) => {
    const c = e.bufferOf ? null : carried(e);
    // Two copies can share a name; then only the id says which one.
    return c ? [{ e, name: nameOf(e), changeWith: c.tool, ...(c.tell(doc) as { what: string }) }] : [];
  });
  return all.map(({ e, ...s }) => ({ ...s, name: all.filter((x) => x.name === s.name).length > 1 ? e.id : s.name }));
}

/** The end of a message about a wrong name: the sets this tool changes. */
export function namesFor(doc: CadDocument, tool: string): string {
  const names = madeSets(doc).flatMap((s) => (s.changeWith === tool ? [JSON.stringify(s.name)] : []));
  return names.length ? ` The drawing has ${names.slice(0, 20).join(", ")}.` : "";
}

/** What else belongs to a panel layout and has no settings of its own to tell. */
function following(e: Entity): { tool: string; what: string } | null {
  if (e.kind === "text" && e.table?.panels) return { tool: "edit_panels", what: "panel list" };
  if (e.kind === "polyline" && e.panelFlats) return { tool: "edit_panels", what: "flat patterns" };
  return null;
}

export interface SetRef {
  name: string;
  changeWith: string;
  what: string;
  group: string;
}

/** The set that this shape carries the settings of. */
export function setOf(e: Entity): SetRef | null {
  const c = e.bufferOf ? null : carried(e);
  const f = c || e.bufferOf ? null : following(e);
  const group = e.groups?.at(-1);
  if (group === undefined || !(c || f)) return null;
  return { name: nameOf(e), group, ...(c ? { changeWith: c.tool, what: String(c.tell().what) } : { changeWith: f!.tool, what: f!.what }) };
}

/** The sets that these shapes belong to, with the tool for each. `all`: lists and flat patterns too, which go by the layout. */
export function setsAmong(doc: CadDocument, shown: Entity[], all = false): SetRef[] {
  const groups = new Set(shown.map((e) => e.groups?.at(-1)).filter((g) => g !== undefined));
  if (!groups.size) return [];
  return doc.entities.flatMap((e) => {
    if (!groups.has(e.groups?.at(-1) as string) || !(all || carried(e))) return [];
    const s = setOf(e);
    return s ? [s] : [];
  });
}
