// CNC cutting: a DXF with only the shapes to cut, what a shop would send back (kernel/cutPaths, io/cutShapes), and room
// for the cutter in inside corners (state/cornerRelief).
import { type CutCheck, type CutExport, checkCut, cutLayerName, cutShapesDxf } from "../../io/cutShapes";
import { MAX_PIECES, MAX_SHEET, cutSheetFiles, cutSheets, usualGap, usualMargin, usualSheet } from "../../io/cutSheets";
import { toBase64 } from "../../io/base64";
import { type TurnChoice, TURNS } from "../../kernel/nest";
import { MAX_GAP, USUAL_CUTTER, cutPaths, sizesOf } from "../../kernel/cutPaths";
import { AT_CORNER, planRelief, planSquare } from "../../state/cornerRelief";
import { MM_PER } from "../../kernel/units";
import { CommandError, editableEntities, entityById, idsArg, layerByRef, lengthArg, pointArg, register } from "../registry";
import type { SessionLike } from "../session";

const CHOICE = {
  ids: { type: "array", items: { type: "string" }, minItems: 1, description: "Only these shapes. Default: everything on the layers that show and plot." },
  layers: { type: "array", items: { type: "string" }, minItems: 1, description: "Only these layers, by name or id." },
  units: { enum: ["in", "mm"], description: "Units of the file. Default: inches in a drawing in feet or inches, else mm." },
  gap: { description: `Close gaps between line ends up to this wide, a number in mm or a text with a unit. Default 0.01 mm, at most ${MAX_GAP} mm.` },
  cutter: { description: `Width of the cutter, a number in mm or a text with a unit; 0 for a laser or another beam. With it, notes also name slots it doesn't fit in, holes to drill and inside corners it leaves round. Default: only the room between parts is checked, for a cutter of ${USUAL_CUTTER} mm.` },
};
const MAX_CUTTER = 100;
const MIN_CUTTER = 0.5;

function choice(s: SessionLike, a: Record<string, unknown>): CutExport {
  if (a.ids !== undefined && a.layers !== undefined) throw new CommandError("bad_args", "Give ids or layers, not both.", { argument: "layers" });
  const gap = a.gap === undefined ? undefined : lengthArg(a.gap, s.doc.units, "gap");
  if (gap !== undefined && !(gap >= 0 && gap <= MAX_GAP)) throw new CommandError("bad_args", `"gap" must be from 0 to ${MAX_GAP} mm.`, { argument: "gap" });
  const cutter = a.cutter === undefined ? undefined : lengthArg(a.cutter, s.doc.units, "cutter");
  if (cutter !== undefined && !(cutter >= 0 && cutter <= MAX_CUTTER)) throw new CommandError("bad_args", `"cutter" must be from 0 to ${MAX_CUTTER} mm.`, { argument: "cutter" });
  return {
    ...(a.ids !== undefined ? { ids: new Set(idsArg(a.ids, "ids").map((id) => entityById(s, id).id)) } : {}),
    ...(a.layers !== undefined ? { layers: new Set((a.layers as unknown[]).map((l) => layerByRef(s, l).id)) } : {}),
    ...(a.units !== undefined ? { unit: a.units as "in" | "mm" } : {}),
    ...(gap !== undefined ? { gap } : {}),
    ...(cutter !== undefined ? { cutter } : {}),
  };
}

const MOST = 20;
const r2 = (v: number) => Math.round(v * 1000) / 1000;
const sizes = (s: SessionLike, r: CutCheck) => sizesOf(r.paths, s.doc.layers, (mm) => `${r.unit === "in" ? +(mm / MM_PER.in).toFixed(4) : r2(mm)} ${r.unit}`).slice(0, MOST);
const told = (s: SessionLike, r: CutCheck) => ({
  ready: r.ready,
  units: r.unit,
  width: r.width,
  height: r.height,
  area: r.size2,
  parts: r.parts,
  holes: r.holes,
  openLines: r.open,
  ...(r.paths.some((p) => p.closed) ? { sizes: sizes(s, r) } : {}),
  ...(r.works.length ? { work: r.works.map((w) => ({ layer: s.doc.layers.find((l) => l.id === w.layerId)!.name, work: w.kind, ...(w.depth ? { depth: r.unit === "in" ? +(w.depth / MM_PER.in).toFixed(4) : w.depth } : {}), shapes: w.shapes })) } : {}),
  ...(r.notes.length ? { notes: r.notes.slice(0, MOST).map((n) => ({ type: n.type, message: n.message, ids: n.ids.slice(0, MOST), at: { x: r2(n.at.x), y: r2(n.at.y) } })) } : {}),
  problems: r.problems.slice(0, MOST).map((p) => ({ type: p.type, ...(p.fixed ? { fixed: true } : {}), message: p.message, ids: p.ids.slice(0, MOST), ...(p.at ? { at: { x: r2(p.at.x), y: r2(p.at.y) } } : {}) })),
  ...(r.problems.length > MOST ? { moreProblems: r.problems.length - MOST } : {}),
});

register({
  name: "cut.check",
  summary:
    "Is it ready to cut on a CNC machine? Looks for open outlines, lines drawn twice or on top of each other, outlines that cross, and dashed lines, and says what a cutting file leaves out (texts, dimensions, tables). `fixed` marks what export.cut takes care of by itself; ready is true when nothing else is left. `notes` point out what may be meant and may be wrong, and don't change ready: shapes that look 25.4 times too small because inches were drawn as mm, the outline of a part on a layer that isn't cut through, edges that slant (a missing corner causes that too), parts too close together for a cutter, thin leftovers of material, and grooves that would split a part if cut through. Layers count as cut through unless layer.set gives them work (pocket, engrave, drill) and depth; `work` lists those, and they take nothing off the area. Compare width, height, area (square units, holes taken off) and `sizes` (every part, hole and pocket over all, with its middle in the drawing) with what the part should have.",
  mutates: false,
  args: { type: "object", properties: CHOICE, additionalProperties: false },
  run: (s, a) => told(s, checkCut(s.doc, s.index.ctx, choice(s, a))),
});

register({
  name: "export.cut",
  summary:
    "A clean DXF for a CNC router, laser, plasma or waterjet: only the shapes to cut, at full size, as closed outlines of lines and arcs and true circles, on the layers they are drawn on, with nothing else in it. Lines that meet are joined, curves become arcs, doubles go in once. Gives the answer of cut.check too: when ready is false the file has a fault that a shop would send back.",
  mutates: false,
  args: { type: "object", properties: { ...CHOICE, keepPlace: { type: "boolean", description: "Leave the shapes where they are in the drawing. Default: the lower left corner goes to 0,0." }, plainNames: { type: "boolean", description: "Keep the layer names as they are. Default: layers with work set by layer.set get the work and depth behind their name, such as Shelf_pocket_0.375in." } }, additionalProperties: false },
  run(s, a) {
    const r = checkCut(s.doc, s.index.ctx, choice(s, a));
    if (!r.paths.length) throw new CommandError("no_result", r.problems.map((p) => p.message).join(" "));
    const plainNames = a.plainNames === true;
    const content = cutShapesDxf(s.doc, r, { keepPlace: a.keepPlace === true, plainNames });
    const names = plainNames ? [] : r.works.map((w) => cutLayerName(s.doc.layers.find((l) => l.id === w.layerId)!, r.unit));
    return { format: "dxf", ...told(s, r), ...(names.length ? { layerNames: names } : {}), bytes: new TextEncoder().encode(content).length, content };
  },
});

register({
  name: "export.cutsheets",
  summary:
    "The parts of export.cut laid out on sheets of material, so that less is wasted: a zip with a full-size DXF for every sheet, 0,0 at the lower left corner of the sheet, with a picture of all sheets and instructions. Every part keeps its holes, pockets and engravings. Parts are fitted by their real shape, into notches and large holes too. It is a good arrangement, not proven to be the best. The sheet's outline is not in the files, so that it isn't cut. Fails when cut.check isn't ready or a part fits on no sheet. For a shop that lays parts out itself or wants one part per file, use export.cut. Returns base64 in `base64`; on the command line use --out sheets.zip.",
  mutates: false,
  args: {
    type: "object",
    properties: {
      ...CHOICE,
      width: { description: "Sheet from left to right, a number in mm or a text with a unit. Default 48 in, or 1220 mm in a file in mm." },
      height: { description: "Sheet from bottom to top. Default 96 in, or 2440 mm in a file in mm." },
      space: { description: "Room between two parts, at least the width of the cutter. Default 1/2 in or 12 mm, or twice a wider cutter; 1/4 in or 6 mm for a beam (cutter 0)." },
      margin: { description: "Room left free along the edge of the sheet. Default 1/2 in or 12 mm; 1/4 in or 6 mm for a beam." },
      turn: { enum: [...TURNS], description: "How parts may be turned. half (default): only end for end, so that wood grain keeps its direction. any: quarter turns too, for material without grain; often saves material. none: as drawn." },
      copies: { type: "integer", minimum: 1, maximum: MAX_PIECES, description: "How many of every part. Default 1." },
      plainNames: { type: "boolean", description: "Keep the layer names as they are, without work and depth." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const o = choice(s, a);
    const r = checkCut(s.doc, s.index.ctx, o);
    const cutter = o.cutter ?? USUAL_CUTTER;
    const length = (name: string, usual: number, min: number) => {
      if (a[name] === undefined) return usual;
      const v = lengthArg(a[name], s.doc.units, name);
      if (!(v >= min && v <= MAX_SHEET)) throw new CommandError("bad_args", `"${name}" must be from ${r2(min)} to ${MAX_SHEET} mm.`, { argument: name });
      return v;
    };
    const [w, h] = usualSheet(r.unit);
    const n = cutSheets(r, {
      width: length("width", w, 10),
      height: length("height", h, 10),
      gap: length("space", usualGap(r.unit, cutter), o.cutter ?? 0),
      margin: length("margin", usualMargin(r.unit, cutter), 0),
      turn: (a.turn as TurnChoice | undefined) ?? "half",
      copies: (a.copies as number | undefined) ?? 1,
    });
    if (!n.sheets.length) throw new CommandError("no_result", [...n.problems.map((p) => p.message), ...(r.paths.length && !r.ready ? r.problems.filter((p) => !p.fixed).map((p) => p.message) : [])].slice(0, MOST).join(" "));
    const { zip, files } = cutSheetFiles(s.doc, r, n, a.plainNames === true);
    const u = (mm: number) => (r.unit === "in" ? +(mm / MM_PER.in).toFixed(4) : r2(mm));
    return {
      format: "zip",
      units: r.unit,
      sheet: { width: u(n.width), height: u(n.height), margin: u(n.margin), space: u(n.gap), turn: n.turn },
      parts: n.parts,
      sheets: n.sheets.map((x, i) => ({ file: files[i], parts: x.parts })),
      used: +n.used.toFixed(3),
      ...(n.stray.length ? { warnings: [`Left out, because they lie on no part: ${n.stray.slice(0, MOST).join(", ")}.`] } : {}),
      bytes: zip.length,
      base64: toBase64(zip),
    };
  },
});

register({
  name: "corners.relieve",
  summary:
    "Make room in inside corners, so that a part with square corners fits after a round cutter has cut them. Only for joints, and only when that is wanted: it changes the shape of the part. Works on the inside corners of holes, notches, slots and layers set to pocket, never on the outside corners of a part. `dogbone` is a round bite across the corner, just reaching it; `tbone` a half round bite into the longer side, hidden behind the shoulder of the part that goes in. A dogbone without room becomes a T-bone. The bite is a little wider than the cutter. `left` lists the corners that stay as they are, and why. Make the check with cut.check before and after. With remove the corners are square again, which is also the way to another cutter.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      cutter: { description: "Width of the cutter, a number in mm or a text with a unit. Needed unless remove is true." },
      style: { enum: ["dogbone", "tbone"], description: "Default: dogbone." },
      ids: { type: "array", items: { type: "string" }, minItems: 1, description: "Only the corners of these shapes, such as the slots another part goes into. Default: all shapes that show and plot." },
      layers: { type: "array", items: { type: "string" }, minItems: 1, description: "Only what is on these layers is cut. Needed when the drawing also has lines that aren't, such as the edge of the sheet around the parts, on layers that show and plot." },
      at: { type: "array", minItems: 1, description: `Only the corners at these points, within ${AT_CORNER} mm.` },
      remove: { type: "boolean", description: "Take the extra room out again." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const ids = a.ids === undefined ? undefined : new Set(editableEntities(s, a.ids).map((e) => e.id));
    const layers = a.layers === undefined ? undefined : new Set((a.layers as unknown[]).map((l) => layerByRef(s, l).id));
    if (a.at !== undefined && (!Array.isArray(a.at) || !a.at.length)) throw new CommandError("bad_args", '"at" must be a list of points.', { argument: "at" });
    const at = a.at === undefined ? undefined : (a.at as unknown[]).map((p, i) => pointArg(p, s.doc.units, `at[${i}]`));
    const places = { ...(ids ? { ids } : {}), ...(layers ? { layers } : {}), ...(at ? { at } : {}) };
    if (a.remove === true) {
      const r = planSquare(s.doc, places);
      if (!r.patch) throw new CommandError("no_result", r.locked ? "The corners with extra room are locked." : "There are no corners with extra room there.");
      s.commit(r.patch);
      return { square: r.count, ...(r.locked ? { locked: r.locked } : {}) };
    }
    if (a.cutter === undefined) throw new CommandError("bad_args", 'Give the width of the cutter as "cutter".', { argument: "cutter" });
    const cutter = lengthArg(a.cutter, s.doc.units, "cutter");
    if (!(cutter >= MIN_CUTTER && cutter <= MAX_CUTTER)) throw new CommandError("bad_args", `"cutter" must be from ${MIN_CUTTER} to ${MAX_CUTTER} mm.`, { argument: "cutter" });
    const r = planRelief(s.doc, s.index.ctx, { ...places, cutter, style: a.style === "tbone" ? "tbone" : "dogbone" });
    const left = r.left.slice(0, MOST).map((c) => ({ at: { x: r2(c.at.x), y: r2(c.at.y) }, why: c.why, ids: c.ids.slice(0, MOST) }));
    if (!r.patch) throw new CommandError("no_result", left.length ? `No corner got more room: ${[...new Set(r.left.map((c) => c.why))].join("; ")}.` : "There are no inside corners there. Those of holes, notches and pockets count, not the outside corners of a part.");
    s.commit(r.patch);
    const thin = cutPaths(s.doc, s.index.ctx, { ...(layers ? { layers } : {}), cutter }).notes.filter((n) => n.type === "thin");
    return {
      corners: r.done.length,
      dogbones: r.done.filter((c) => c.bite === "dogbone").length,
      tbones: r.done.filter((c) => c.bite === "tbone").length,
      ...(r.switched ? { switched: r.switched } : {}),
      ...(r.joined ? { joined: r.joined } : {}),
      changed: [...new Set(r.done.map((c) => c.ids[0]))],
      ...(left.length ? { left } : {}),
      ...(r.left.length > MOST ? { moreLeft: r.left.length - MOST } : {}),
      ...(thin.length ? { thin: thin.slice(0, MOST).map((n) => n.message) } : {}),
    };
  },
});
