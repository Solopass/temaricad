// .tcad: the native file. A small wrapper around the CadDocument; the
// document's own `version` is the schema version (migrated before validation).
import { scheduleFields } from "../kernel/openingTags";
import { readAiNotes } from "../kernel/aiNotes";
import { readTitleBlock } from "../kernel/titleBlock";
import { readPictures, readPlaced } from "../kernel/picture";
import { readCutFixes } from "../kernel/cutFixes";
import { isImage, readUnderlay } from "../kernel/underlay";
import { readDxfSource } from "./dxfKeep";
import { detailDefaults, readDetails } from "../kernel/panelDetails";
import { readView } from "../kernel/panelView";
import { readPanels } from "../kernel/panels";
import { readRoof } from "../kernel/roof";
import { readFinish } from "../kernel/roomFinish";
import { readElevation } from "../state/elevations";
import { readWallCut } from "../state/framedWalls";
import { readFoundation } from "../state/foundations";
import { readInterior } from "../state/interiors";
import { readFraming } from "../state/framings";
import { readTypes } from "../state/openingTypes";
import { readSection } from "../state/sections";
import { readTable } from "../kernel/table";
import { cleanFill } from "../kernel/materials";
import { patternById } from "../kernel/hatch";
import { DOCUMENT_VERSION, LAYER_WORK, type CadDocument, type LayerCut, type Entity, type EntityKind, type Layout, type PaperViewport, type SavedView, type TextEntity } from "../kernel/types";
import { STANDARDS, readDimLook, readDimSettings } from "../kernel/dimensions";
import { readSavedRecipe } from "../kernel/wallBuild";
import { normalizeSheet } from "../state/sheetModel";

export const FILE_EXT = "tcad";

interface TcadFile {
  format: "tcad";
  app: string;
  savedAt: string;
  document: CadDocument;
}

export function serializeDocument(doc: CadDocument): string {
  const document = { ...doc, entities: doc.entities.filter((e) => !e.bufferOf) };
  const file: TcadFile = { format: "tcad", app: "TemariCad", savedAt: new Date().toISOString(), document };
  return JSON.stringify(file);
}

export class FileFormatError extends Error {}

/** Upgrade older documents to the current schema, one version at a time. */
const MIGRATIONS: Record<number, (d: Record<string, unknown>) => Record<string, unknown>> = {
  // 1 → 2 goes here when the schema changes.
};

const KINDS = new Set<EntityKind>(["text", "line", "polyline", "doubleLine", "wall", "rect", "circle", "arc", "ellipse", "polygon", "spline", "guide", "dimension", "symbol"]);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isPos = (v: unknown) => isNum(v) && v > 0;
const isPt = (p: unknown) => !!p && typeof p === "object" && isNum((p as { x: unknown }).x) && isNum((p as { y: unknown }).y);
const isPts = (v: unknown, min: number) => Array.isArray(v) && v.length >= min && v.every(isPt);
const UNITS = new Set<string>(["architectural", "engineering", "inches", "feet", "mm", "cm", "m"]);
const ALIGNS = new Set(["left", "center", "right"]);
const JUSTIFY = new Set(["center", "left", "right"]);
const DIM_TYPES = new Set(["horizontal", "vertical", "aligned", "angular", "radius", "diameter", "centerMark"]);

/**
 * Check (and where harmless, repair) an entity's fields. Returns false if it
 * can't be drawn safely; optional numbers that are missing get their defaults.
 */
function readViews(raw: unknown): SavedView[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: SavedView[] = [];
  for (const v of raw) {
    if (!v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    if (typeof o.id === "string" && typeof o.name === "string" && typeof o.cx === "number" && Number.isFinite(o.cx) && typeof o.cy === "number" && Number.isFinite(o.cy) && typeof o.zoom === "number" && Number.isFinite(o.zoom) && o.zoom > 0) {
      out.push({ id: o.id, name: o.name, cx: o.cx, cy: o.cy, zoom: o.zoom });
    }
  }
  return out.length ? out : undefined;
}

function readOverrides(raw: unknown): PaperViewport["layerOverrides"] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: NonNullable<PaperViewport["layerOverrides"]> = {};
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (id === "__proto__" || id === "constructor" || id === "prototype") continue;
    if (!v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    const frozen = o.frozen === true;
    const color = typeof o.color === "string" && o.color ? o.color : undefined;
    if (frozen || color) out[id] = { ...(frozen ? { frozen } : {}), ...(color ? { color } : {}) };
  }
  return Object.keys(out).length ? out : undefined;
}

function readLayouts(raw: unknown): Layout[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const num = (o: Record<string, unknown>, k: string) => (typeof o[k] === "number" && Number.isFinite(o[k] as number) ? (o[k] as number) : NaN);
  const out: Layout[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    if (typeof o.id !== "string" || !o.id || typeof o.name !== "string" || !Array.isArray(o.viewports)) continue;
    const viewports: PaperViewport[] = [];
    for (const vp of o.viewports) {
      if (!vp || typeof vp !== "object") continue;
      const p = vp as Record<string, unknown>;
      const x = num(p, "x");
      const y = num(p, "y");
      const w = num(p, "w");
      const h = num(p, "h");
      const cx = num(p, "cx");
      const cy = num(p, "cy");
      const scale = num(p, "scale");
      if (typeof p.id === "string" && p.id.length > 0 && w > 0 && h > 0 && scale > 0 && [x, y, cx, cy].every(Number.isFinite)) {
        const ov = readOverrides(p.layerOverrides);
        viewports.push({ id: p.id, x, y, w, h, cx, cy, scale, ...(p.locked === true ? { locked: true } : {}), ...(ov ? { layerOverrides: ov } : {}) });
      }
    }
    const entities = Array.isArray(o.entities) ? (o.entities as Entity[]).filter((e) => entityOk(e) && e.kind !== "guide") : undefined;
    const p = o.paper as { w?: unknown; h?: unknown } | undefined;
    const paper = p && isPos(p.w) && isPos(p.h) ? { w: p.w as number, h: p.h as number } : undefined;
    const notes = Array.isArray(o.notes) ? (o.notes as Entity[]).filter((e): e is TextEntity => entityOk(e) && e.kind === "text") : [];
    if (viewports.length || entities) out.push({ id: o.id, name: o.name, ...(typeof o.title === "string" && o.title ? { title: o.title } : {}), ...(typeof o.number === "string" && o.number ? { number: o.number } : {}), viewports, ...(entities ? { entities } : {}), ...(notes.length ? { notes } : {}), ...(paper ? { paper } : {}) });
  }
  return out.length ? out : undefined;
}

/**
 * Checks (and normalizes in place) one entity. Ids must be non-empty. Pass `inSymbol` for a
 * symbol definition's contents, whose layerId is conventionally "" (they draw on the placing
 * instance's layer).
 */
export function entityOk(e: Entity, inSymbol = false): boolean {
  if (!e || typeof e !== "object" || typeof e.id !== "string" || !e.id || typeof e.layerId !== "string" || (!inSymbol && !e.layerId) || !KINDS.has(e.kind)) return false;
  const any = e as unknown as Record<string, unknown>;
  delete any.bufferOf;
  delete any.bufferInst;
  if (e.locked !== undefined && typeof e.locked !== "boolean") delete any.locked;
  if (e.tags !== undefined) {
    // Commas and line breaks would break the comma-delimited DXF tags= XDATA (tagsArg refuses them too).
    const t = Array.isArray(e.tags) ? [...new Set(e.tags.filter((x): x is string => typeof x === "string" && x.trim() !== "" && !/[,\r\n]/.test(x)).map((x) => x.trim()))] : [];
    if (t.length) e.tags = t;
    else delete any.tags;
  }
  if (any.revision !== undefined && (typeof any.revision !== "string" || !any.revision.trim())) delete any.revision;
  if (any.view !== undefined) {
    const v = any.view as { part?: unknown; of?: unknown } | null;
    if (e.kind !== "text" || !v || !["number", "name", "scale", "sheet"].includes(v.part as string) || (v.of !== undefined && (typeof v.of !== "string" || !v.of))) delete any.view;
  }
  if (e.kind !== "dimension" && typeof any.groupId === "string") {
    e.groups = [any.groupId as string, ...(Array.isArray(e.groups) ? e.groups : [])];
    delete any.groupId;
  }
  if (e.groups !== undefined) {
    const ids = Array.isArray(e.groups) ? e.groups.filter((id) => typeof id === "string") : [];
    if (ids.length) e.groups = ids;
    else delete any.groups;
  }
  if (e.style !== undefined && (!e.style || typeof e.style !== "object" || Array.isArray(e.style))) delete any.style;
  const ending = (k: "startEnding" | "endEnding") => {
    const v = e.style?.[k];
    if (v !== undefined && v !== "arrow" && v !== "open" && v !== "tick" && v !== "dot") delete (e.style as Record<string, unknown>)[k];
  };
  if (e.style) {
    ending("startEnding");
    ending("endEnding");
    const st = e.style as Record<string, unknown>;
    for (const k of ["color", "dash"]) if (st[k] !== undefined && typeof st[k] !== "string") delete st[k];
    if (st.fill !== undefined && (typeof st.fill !== "string" || !patternById(st.fill))) delete st.fill;
    if (st.bold !== true) delete st.bold;
    cleanFill(st);
    for (const k of ["penWeight", "fillScale", "endingSize"]) if (st[k] !== undefined && !isPos(st[k])) delete st[k];
  }
  const def = (k: string, v: unknown) => {
    if (any[k] === undefined) any[k] = v;
  };
  switch (e.kind) {
    case "line":
      return isPt(e.a) && isPt(e.b);
    case "doubleLine":
      def("justify", "center");
      def("capStart", true);
      def("capEnd", true);
      return isPt(e.a) && isPt(e.b) && isPos(e.width) && JUSTIFY.has(e.justify);
    case "wall":
      def("justify", "center");
      if (e.openings !== undefined && !(Array.isArray(e.openings) && e.openings.every((o) => !!o && typeof o.id === "string" && o.id.length > 0 && !o.id.includes(":") && isNum(o.at) && isPos(o.width) && (o.symbolId === undefined || (typeof o.symbolId === "string" && o.symbolId.length > 0))))) delete any.openings;
      else if (e.openings) {
        // Opening ids must be unique on a wall (grips edit by id): a repeated one gets a fresh suffix.
        const seen = new Set<string>();
        e.openings = e.openings.map((o) => {
          let id = o.id;
          for (let k = 2; seen.has(id); k++) id = `${o.id}_${k}`;
          seen.add(id);
          const { mark, height, sill, type, remarks, ...rest } = o;
          if ([mark, height, sill, type, remarks].every((v) => v === undefined)) return id === o.id ? o : { ...o, id };
          return { ...rest, id, ...scheduleFields({ mark, height, sill, type, remarks }) };
        });
      }
      if (any.assembly !== undefined) {
        const a = any.assembly as { name?: unknown; layers?: unknown } | null;
        const ok = !!a && typeof a === "object" && Array.isArray(a.layers) && a.layers.length > 0 && a.layers.every((l) => l && typeof l.name === "string" && isPos(l.thickness) && (l.fill === undefined || (typeof l.fill === "string" && !!patternById(l.fill))));
        // A damaged assembly is dropped; the wall stays a plain wall.
        if (!ok) delete any.assembly;
        else if (typeof a!.name !== "string") a!.name = "Custom";
      }
      return isPt(e.a) && isPt(e.b) && isPos(e.thickness) && JUSTIFY.has(e.justify);
    case "polyline":
      def("closed", false);
      // bulges[i] is segment i: n-1 entries for an open polyline, n for a closed one (a missing tail reads as 0).
      if (e.bulges !== undefined && !(Array.isArray(e.bulges) && e.bulges.every(isNum) && Array.isArray(e.points) && (e.bulges.length === e.points.length || e.bulges.length === e.points.length - 1))) delete any.bulges;
      if (e.holes !== undefined && !(Array.isArray(e.holes) && e.closed && e.holes.every((h) => isPts(h, 3)))) delete any.holes;
      if (e.holeBulges !== undefined && !(Array.isArray(e.holeBulges) && e.holeBulges.length === e.holes?.length && e.holeBulges.every((b, i) => Array.isArray(b) && b.every(isNum) && (!b.length || b.length === e.holes![i].length)))) delete any.holeBulges;
      if (any.view3d !== undefined) {
        // Damaged: the shapes stay, as plain shapes.
        const recipe = readSavedRecipe(any.view3d);
        const { outline, shapes } = (any.view3d ?? {}) as { outline?: unknown; shapes?: unknown };
        if (recipe && isPts(outline, 3) && isPos(shapes)) any.view3d = { ...recipe, outline, shapes };
        else delete any.view3d;
      }
      if (any.panels !== undefined) {
        const { shapes, ...layout } = (any.panels ?? {}) as Record<string, unknown>;
        // Damaged: the panels stay, as plain shapes.
        try {
          if (!Number.isInteger(shapes)) throw new Error();
          any.panels = { ...readPanels(layout), shapes };
        } catch {
          delete any.panels;
        }
      }
      if (any.panelDetails !== undefined) {
        const { shapes, k, ...spec } = (any.panelDetails ?? {}) as Record<string, unknown>;
        try {
          if (!Number.isInteger(shapes) || !isPos(k)) throw new Error();
          any.panelDetails = { ...readDetails(spec, detailDefaults(spec.system === "phenolic" ? "phenolic" : "composite", "mm")), k, shapes };
        } catch {
          delete any.panelDetails;
        }
      }
      if (any.panelFlats !== undefined) {
        const { of, layout, columns, short, k, shapes } = (any.panelFlats ?? {}) as Record<string, unknown>;
        try {
          if (!Number.isInteger(shapes) || !isPos(k) || !Number.isInteger(columns) || (columns as number) < 1) throw new Error();
          any.panelFlats = { of: readPanels(of), ...(typeof layout === "string" ? { layout } : {}), columns, ...(short === true ? { short } : {}), k, shapes };
        } catch {
          delete any.panelFlats;
        }
      }
      if (any.panelView !== undefined) {
        const { k, shapes, ...view } = (any.panelView ?? {}) as Record<string, unknown>;
        try {
          if (!Number.isInteger(shapes) || !isPos(k)) throw new Error();
          any.panelView = { ...readView(view), k, shapes };
        } catch {
          delete any.panelView;
        }
      }
      if (any.roof !== undefined) {
        const { origin, shapes } = (any.roof ?? {}) as { origin?: unknown; shapes?: unknown };
        const roof = readRoof(any.roof);
        if (roof && isPts([origin], 1) && isPos(shapes)) any.roof = { ...roof, origin, shapes };
        else delete any.roof;
      }
      if (any.elevation !== undefined) {
        const view = readElevation(any.elevation);
        if (view) any.elevation = view;
        else delete any.elevation;
      }
      if (any.section !== undefined) {
        const view = readSection(any.section);
        if (view) any.section = view;
        else delete any.section;
      }
      if (any.wallCut !== undefined) {
        const view = readWallCut(any.wallCut);
        if (view) any.wallCut = view;
        else delete any.wallCut;
      }
      if (any.foundation !== undefined) {
        const plan = readFoundation(any.foundation);
        if (plan) any.foundation = plan;
        else delete any.foundation;
      }
      if (any.interior !== undefined) {
        const view = readInterior(any.interior);
        if (view) any.interior = view;
        else delete any.interior;
      }
      if (any.framing !== undefined) {
        const plan = readFraming(any.framing);
        if (plan) any.framing = plan;
        else delete any.framing;
      }
      if (any.openingTypes !== undefined) {
        const types = readTypes(any.openingTypes);
        if (types) any.openingTypes = types;
        else delete any.openingTypes;
      }
      return isPts(e.points, 2) && typeof e.closed === "boolean";
    case "polygon":
      if (any.mask !== undefined) {
        if (any.mask && typeof any.mask === "object") any.mask = (any.mask as { frame?: unknown }).frame ? { frame: true } : {};
        else delete any.mask;
      }
      if (any.picture !== undefined) {
        const picture = readPlaced(any.picture);
        if (picture && (any.points as unknown[])?.length === 4) any.picture = picture;
        else delete any.picture;
      }
      return isPts(e.points, 3);
    case "spline":
      def("closed", false);
      if (e.degree !== undefined && !(typeof e.degree === "number" && Number.isInteger(e.degree) && e.degree >= 1)) delete any.degree;
      if (e.knots !== undefined && !(Array.isArray(e.knots) && e.knots.every(isNum))) delete any.knots;
      if (e.weights !== undefined && !(Array.isArray(e.weights) && e.weights.every(isPos) && Array.isArray(e.points) && e.weights.length === e.points.length)) delete any.weights;
      return typeof e.closed === "boolean" && isPts(e.points, e.closed ? 3 : 2) && (e.mode === "bspline" || e.mode === "interpolated");
    case "rect":
      def("rotation", 0);
      def("cornerRadius", 0);
      return isPt(e.center) && isPos(e.width) && isPos(e.height) && isNum(e.rotation) && isNum(e.cornerRadius) && e.cornerRadius >= 0;
    case "circle":
      return isPt(e.center) && isPos(e.r);
    case "arc":
      return isPt(e.center) && isPos(e.r) && isNum(e.start) && isNum(e.end);
    case "ellipse":
      def("rotation", 0);
      if ((e.start === undefined) !== (e.end === undefined) || (e.start !== undefined && !(isNum(e.start) && isNum(e.end)))) {
        delete any.start;
        delete any.end;
      }
      return isPt(e.center) && isPos(e.rx) && isPos(e.ry) && isNum(e.rotation);
    case "guide":
      return isPt(e.point) && isPt(e.dir) && (e.dir.x !== 0 || e.dir.y !== 0);
    case "dimension":
      if (!Array.isArray(e.refs)) any.refs = [];
      else any.refs = e.refs.map((r) => (r && typeof r === "object" && typeof r.entityId === "string" && typeof r.handle === "string" ? r : null));
      if (e.textShift !== undefined && !isPt(e.textShift)) delete any.textShift;
      if (e.textOverride !== undefined && typeof e.textOverride !== "string") delete any.textOverride;
      if (!Array.isArray(e.points)) return false;
      {
        const refs = any.refs as unknown[];
        const n = e.points.length;
        if (refs.length > n) refs.length = n;
        while (refs.length < n) refs.push(null);
      }
      if (any.look !== undefined) {
        const look = readDimLook(any.look);
        if (look) any.look = look;
        else delete any.look; // damaged: the drawing's own dimension style
      }
      cleanSolidDim(any);
      return DIM_TYPES.has(e.dimType) && isPts(e.points, e.dimType === "centerMark" ? 1 : e.dimType === "angular" ? 4 : 2) && isPt(e.linePoint);
    case "symbol":
      def("rotation", 0);
      def("scaleX", 1);
      def("scaleY", 1);
      return typeof e.symbolId === "string" && isPt(e.position) && isNum(e.rotation) && isNum(e.scaleX) && isNum(e.scaleY) && e.scaleX !== 0 && e.scaleY !== 0;
    case "text":
      def("rotation", 0);
      def("align", "left");
      if (any.widthFactor !== undefined && !isPos(any.widthFactor)) delete any.widthFactor;
      if (any.wrap !== undefined && !isPos(any.wrap)) delete any.wrap;
      if (any.hang !== undefined && (any.hang !== true || any.wrap === undefined)) delete any.hang;
      if (any.room !== undefined) {
        const r = any.room as Record<string, unknown> | null;
        // A malformed room tag degrades to plain text instead of failing the entity.
        if (!r || typeof r !== "object" || typeof r.name !== "string" || !isPt(r.seed)) delete any.room;
        else {
          if (typeof r.showArea !== "boolean") delete r.showArea;
          if (typeof r.area !== "number" || !Number.isFinite(r.area)) delete r.area;
          if (typeof r.number !== "string" || !r.number) delete r.number;
          const finish = readFinish(r.finish);
          if (finish) r.finish = finish;
          else delete r.finish;
        }
      }
      if (any.table !== undefined) {
        const t = any.table as Record<string, unknown> | null;
        // A damaged table leaves its words and lines.
        try {
          if (!isPt(t?.corner) || !Number.isInteger(t?.shapes)) throw new Error();
          any.table = { ...readTable(t), corner: t!.corner, shapes: t!.shapes };
        } catch {
          delete any.table;
        }
      }
      if (any.callout !== undefined) {
        const c = any.callout as Record<string, unknown> | null;
        // A damaged arrow leaves the words.
        if (!c || typeof c !== "object" || !isPts(c.points, 1)) delete any.callout;
        else if (c.on !== undefined) {
          const on = c.on as Record<string, unknown> | null;
          if (!on || typeof on !== "object" || typeof on.view !== "string" || typeof on.part !== "string" || !Array.isArray(on.at) || on.at.length !== 2 || !on.at.every(isNum)) delete c.on;
        }
      }
      return isPt(e.position) && typeof e.text === "string" && isPos(e.height) && isNum(e.rotation) && ALIGNS.has(e.align);
  }
}

/** Slanted dimensions: a damaged one becomes a plain dimension between its points. */
function cleanSolidDim(e: Record<string, unknown>) {
  const s = e.solid as Record<string, unknown> | undefined;
  const name = (v: unknown) => v === undefined || typeof v === "string";
  if (s !== undefined && !(s && typeof s === "object" && typeof s.view === "string" && ["x", "y", "z"].includes(s.along as string) && ["left", "right", "top", "bottom"].includes(s.side as string) && isNum(s.off) && name(s.from) && name(s.to))) delete e.solid;
  if (e.slant !== undefined && !(isPts(e.slant, 2) && (e.slant as unknown[]).length === 2 && e.dimType === "aligned")) {
    delete e.slant;
    delete e.solid;
  }
  if (e.real !== undefined && !(isNum(e.real) && (e.real as number) >= 0)) delete e.real;
}

export interface LoadResult {
  doc: CadDocument;
  /** Things that were repaired or dropped while loading. */
  warnings: string[];
}

/** Symbol definitions with their contents checked like top-level objects. */
function symbols(d: CadDocument, warnings: string[]) {
  if (!Array.isArray(d.symbols)) return [];
  let bad = 0;
  let dup = 0;
  const seen = new Set<string>();
  const out = d.symbols
    .filter((s) => s && typeof s.id === "string" && s.id.length > 0 && Array.isArray(s.entities) && isPt(s.origin))
    .filter((s) => {
      if (seen.has(s.id)) {
        dup++;
        return false;
      }
      seen.add(s.id);
      return true;
    })
    .map((s) => {
      const ok = s.entities.filter((e) => entityOk(e, true));
      bad += s.entities.length - ok.length;
      const copy = { ...s, name: typeof s.name === "string" ? s.name : s.id, entities: ok };
      if (s.opening !== undefined && !(s.opening && typeof s.opening === "object" && isPos((s.opening as { width?: unknown }).width))) delete copy.opening;
      return copy;
    });
  if (dup) warnings.push(`${dup} symbol(s) with a repeated id were left out.`);
  if (bad) warnings.push(`${bad} damaged object(s) inside symbols were left out.`);
  return out;
}

export function parseDocument(text: string): LoadResult {
  let file: Partial<TcadFile>;
  try {
    file = JSON.parse(text);
  } catch {
    throw new FileFormatError("This file is damaged or is not a TemariCad drawing.");
  }
  if (!file || typeof file !== "object" || Array.isArray(file) || !file.document || typeof file.document !== "object" || Array.isArray(file.document)) {
    throw new FileFormatError("Not a TemariCad drawing (.tcad).");
  }
  if (file.format !== "tcad" || !file.document) throw new FileFormatError("Not a TemariCad drawing (.tcad).");
  let raw = file.document as unknown as Record<string, unknown>;
  let v = typeof raw.version === "number" ? raw.version : 1;
  if (v > DOCUMENT_VERSION) throw new FileFormatError("This drawing was saved by a newer version of TemariCad.");
  while (v < DOCUMENT_VERSION) {
    const step = MIGRATIONS[v];
    if (!step) throw new FileFormatError(`Don't know how to upgrade a version ${v} drawing.`);
    raw = step(raw);
    v++;
  }
  const d = raw as unknown as CadDocument;
  const warnings: string[] = [];
  const seenLayers = new Set<string>();
  let dupLayers = 0;
  const layers = (Array.isArray(d.layers) ? d.layers.filter((l) => l && typeof l.id === "string" && l.id.length > 0) : []).filter((l) => {
    if (seenLayers.has(l.id)) {
      dupLayers++;
      return false;
    }
    seenLayers.add(l.id);
    return true;
  });
  if (dupLayers) warnings.push(`${dupLayers} layer(s) with a repeated id were left out.`);
  if (!layers.length) {
    layers.push({ id: "layer-1", name: "Layer 1", visible: true, locked: false, scale: 1 });
    warnings.push("The drawing had no layers; one was added.");
  }
  for (const l of layers) {
    if (!(Number.isFinite(l.scale) && l.scale > 0)) l.scale = 1;
    if (typeof l.name !== "string" || !l.name) l.name = "Layer";
    if (typeof l.visible !== "boolean") l.visible = true;
    if (typeof l.locked !== "boolean") l.locked = false;
    if (typeof l.color !== "string") delete l.color;
    if (typeof l.dash !== "string") delete l.dash;
    if (typeof l.frozen !== "boolean") delete l.frozen;
    if (typeof l.plot !== "boolean") delete l.plot;
    if (l.cut !== undefined) {
      const c = l.cut as Partial<LayerCut> | null;
      const deep = c?.kind !== "through" && typeof c?.depth === "number" && Number.isFinite(c.depth) && c.depth > 0;
      if (c && LAYER_WORK.includes(c.kind as LayerCut["kind"])) l.cut = { kind: c.kind!, ...(deep ? { depth: c.depth } : {}) };
      else delete l.cut;
    }
    if (!(typeof l.lineWeight === "number" && Number.isFinite(l.lineWeight) && l.lineWeight > 0)) delete l.lineWeight;
  }
  const layerIds = new Set(layers.map((l) => l.id));
  const seenIds = new Set<string>();
  let dupEntities = 0;
  let buffers = 0;
  const entities = (Array.isArray(d.entities) ? d.entities : []).filter((e) => {
    if (e?.bufferOf) {
      buffers++;
      return false;
    }
    const ok = entityOk(e);
    if (ok && seenIds.has(e.id)) {
      dupEntities++;
      return false;
    }
    if (ok) seenIds.add(e.id);
    if (ok && !layerIds.has(e.layerId)) e.layerId = layers[0].id;
    return ok;
  });
  const dropped = (Array.isArray(d.entities) ? d.entities.length : 0) - entities.length;
  if (dropped - dupEntities - buffers > 0) warnings.push(`${dropped - dupEntities - buffers} damaged object(s) were left out.`);
  if (dupEntities) warnings.push(`${dupEntities} object(s) with a repeated id were left out.`);
  const doc: CadDocument = {
    version: DOCUMENT_VERSION,
    units: UNITS.has(d.units) ? d.units : "architectural",
    standard: Object.prototype.hasOwnProperty.call(STANDARDS, d.standard) ? d.standard : "ANSI",
    ...(readDimSettings(d.dimStyle) ? { dimStyle: readDimSettings(d.dimStyle) } : {}),
    layers,
    activeLayerId: layerIds.has(d.activeLayerId) ? d.activeLayerId : layers[0].id,
    entities,
    symbols: symbols(d, warnings),
    sheet: normalizeSheet(d.sheet),
    ...(readTitleBlock(d.titleBlock) ? { titleBlock: readTitleBlock(d.titleBlock) } : {}),
    ...(readViews(d.views) ? { views: readViews(d.views) } : {}),
    ...(readLayouts(d.layouts) ? { layouts: readLayouts(d.layouts) } : {}),
  };
  const notes = readAiNotes(d.aiNotes);
  if (notes) doc.aiNotes = notes;
  if (Array.isArray(d.aiNotes) && d.aiNotes.length > (notes?.length ?? 0)) warnings.push(`${d.aiNotes.length - (notes?.length ?? 0)} damaged note(s) for the AI were left out.`);
  const source = readDxfSource(d.dxfSource);
  if (source) doc.dxfSource = source;
  const pictures = readPictures(d.pictures);
  if (pictures) doc.pictures = pictures;
  else delete doc.pictures;
  const fixes = readCutFixes(d.cutFixes);
  if (fixes.length) doc.cutFixes = fixes;
  else delete doc.cutFixes;
  const [picture, image] = [readUnderlay(d.underlay), d.underlayImage];
  if (picture && isImage(image)) Object.assign(doc, { underlay: picture, underlayImage: image });
  else if (d.underlay || image) warnings.push("The picture behind the drawing was damaged and left out.");
  return { doc, warnings };
}
