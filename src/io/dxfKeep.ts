// A drawing opened from another program's DXF keeps that file. Exporting puts the changes into it instead of writing
// a new one, so everything else comes out as it went in: fonts, leaders, tables, pictures, title blocks, settings.
//
//  keepSource   on import: packs the file and notes which record each thing in the drawing came from.
//  exportKept   on export: a record whose objects are as they were stays. One whose object was moved, recoloured or
//               reworded has just those values changed. Any other change, and everything new, is written by `exportDxf`
//               as a small file of its own, whose records are then fitted in here with new handles and names.
import { deflateSync, inflateSync, strFromU8, strToU8 } from "fflate";
import { transformEntity, translateEntity } from "../kernel/edit";
import { isPicture } from "../kernel/cover";
import { FADE } from "../kernel/materials";
import type { PictureEntity } from "../kernel/picture";
import type { PrimContext } from "../kernel/prims";
import type { CadDocument, DxfSource, Entity, Id, Layer, PaperViewport, SymbolDef, TextEntity } from "../kernel/types";
import { LINE_HEIGHT, NOTE_NUMBER, shownText, textLines } from "../kernel/textMetrics";
import type { Vec2 } from "../kernel/vec";
import { normalizeSheet, onSheet, sheetEntities } from "../state/sheetModel";
import { type DxfExportOptions, type DxfImportOptions, type DxfOrigins, type SheetPlace, LTYPES, PART_GROUP, type Pair, decodeXText, dxfWeight, encodeText, escMtext, mtextWords, exactColor, exportDxf, hexToAci, importDxf, pairs, stableJson, xChunks } from "./dxfCodec";
import { IMAGE_CLASSES } from "./dxfFile";
import { pageTag } from "./dxfPage";

// ---------------------------------------------------------------- on import

/** Changes with anything about a thing that a DXF record holds. Locks are ours, and groups have records of their own. */
function mark(v: object): string {
  const { locked: _l, groups: _g, visible: _v, ...rest } = v as Record<string, unknown>;
  const text = stableJson("kind" in v ? rest : v);
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}
const symbolMark = (s: SymbolDef) => mark({ origin: s.origin, entities: s.entities.map(mark), opening: s.opening });

/** Everything a DXF can hold of a drawing. */
const wholeMark = (d: CadDocument) =>
  mark({
    objects: d.entities.filter((e) => !e.bufferOf).map((e) => [e.id, e.groups ?? [], mark(e)]),
    layers: d.layers.map((l) => [l.id, mark(l)]),
    symbols: d.symbols.map((s) => [s.id, s.name, symbolMark(s)]),
    layouts: (d.layouts ?? []).map((l) => [l.id, l.name, l.viewports.map((v) => [v.id, mark(v)])]),
  });

/** The texts that lie on sheets. */
const sheetWords = (d: CadDocument) => sheetEntities(d).filter((e): e is TextEntity => e.kind === "text");

const pageMark = (d: CadDocument) => JSON.stringify(normalizeSheet(d.sheet));

const pack = (text: string) => btoa(strFromU8(deflateSync(strToU8(text)), true));
const unpack = (file: string) => strFromU8(inflateSync(strToU8(atob(file), true)));

/** Null for a file we can't put changes into: older than AutoCAD 2000, or without the handles and tables those have. */
export function keepSource(text: string, doc: CadDocument, from: DxfOrigins, opts: DxfImportOptions): DxfSource | null {
  if (!DxfText.open(text)) return null;
  const symbolObjects = doc.symbols.flatMap((s) => s.entities);
  return {
    file: pack(text),
    ...(opts.units ? { units: opts.units } : {}),
    ...(opts.scale !== undefined ? { scale: opts.scale } : {}),
    objects: [...doc.entities, ...symbolObjects].flatMap((e): [Id, number, string][] => (from.objects.has(e.id) ? [[e.id, from.objects.get(e.id)!, mark(e)]] : [])),
    layers: doc.layers.map((l) => [l.id, from.layers.get(l.id) ?? l.name, mark(l)]),
    symbols: doc.symbols.flatMap((s): [Id, string, string][] => (from.blocks.has(s.id) ? [[s.id, from.blocks.get(s.id)!, symbolMark(s)]] : [])),
    windows: (doc.layouts ?? []).flatMap((l) => l.viewports).flatMap((v): [Id, number, string][] => (from.windows.has(v.id) ? [[v.id, from.windows.get(v.id)!, mark(v)]] : [])),
    layouts: [...from.layouts],
    groups: [...from.groups],
    whole: wholeMark(doc),
    sheets: true,
    words: sheetWords(doc).flatMap((e): [Id, number, string][] => (from.objects.has(e.id) ? [[e.id, from.objects.get(e.id)!, mark(e)]] : [])),
    page: pageMark(doc),
  };
}

/** The saved form, or undefined when it is damaged: the drawing then exports as one of ours. */
export function readDxfSource(raw: unknown): DxfSource | undefined {
  const o = raw as DxfSource | undefined;
  if (!o || typeof o !== "object" || typeof o.file !== "string") return undefined;
  const rows = (v: unknown, second: "string" | "number", third: boolean) => Array.isArray(v) && v.every((r) => Array.isArray(r) && typeof r[0] === "string" && typeof r[1] === second && (!third || typeof r[2] === "string"));
  if (!rows(o.objects, "number", true) || !rows(o.layers, "string", true) || !rows(o.symbols, "string", true) || !rows(o.windows, "number", true) || !rows(o.layouts, "string", false) || !rows(o.groups, "number", false)) return undefined;
  if (o.words !== undefined && !rows(o.words, "number", true)) return undefined;
  if (o.sheets !== undefined && o.sheets !== true) return undefined;
  if (typeof o.whole !== "string" || (o.page !== undefined && typeof o.page !== "string")) return undefined;
  if (o.scale !== undefined && !(Number.isFinite(o.scale) && o.scale > 0)) return undefined;
  return o;
}

// ---------------------------------------------------------------- a DXF as records

interface Raw {
  type: string;
  items: Pair[];
  at: number;
}
interface Part {
  name: string;
  head: Raw;
  recs: Raw[];
}
/** An entity with the records that belong to it: VERTEX, ATTRIB, SEQEND. */
type Unit = Raw[];

const get = (r: Raw, code: number) => r.items.find(([c]) => c === code)?.[1].trim();
const num = (r: Raw, code: number, def = 0) => {
  const v = parseFloat(get(r, code) ?? "");
  return Number.isFinite(v) ? v : def;
};
const up = (s: string | undefined) => (s ?? "").toUpperCase();
/** Codes that hold another record's handle. */
const isPointer = (c: number) => (c >= 320 && c <= 369) || (c >= 390 && c <= 399) || c === 480 || c === 481 || c === 1005;
const handleOf = (r: Raw) => up(get(r, r.type === "DIMSTYLE" ? 105 : 5));
const fmt = (v: number) => {
  const s = Number(v.toPrecision(15)).toString();
  return s.includes(".") || s.includes("e") ? s : `${s}.0`;
};

function unitsOf(recs: Raw[]): Unit[] {
  const out: Unit[] = [];
  for (const r of recs) {
    const open = out[out.length - 1];
    if (open && (open[0].type === "POLYLINE" || open[0].type === "INSERT") && ["VERTEX", "ATTRIB", "SEQEND"].includes(r.type) && open[open.length - 1].type !== "SEQEND") open.push(r);
    else out.push([r]);
  }
  return out;
}

class DxfText {
  parts: Part[] = [];
  /** Anything before the first section: comments. */
  lead: Pair[] = [];
  version = 0;

  static open(text: string): DxfText | null {
    const f = new DxfText();
    let part: Part | null = null;
    let rec: Raw | null = null;
    for (const [at, pair] of pairs(text).entries()) {
      if (pair[0] !== 0) {
        (rec ? rec.items : f.lead).push(pair);
        continue;
      }
      const type = pair[1].trim();
      rec = { type, items: [], at };
      if (type === "SECTION") f.parts.push((part = { name: "", head: rec, recs: [] }));
      else if (type === "ENDSEC" || type === "EOF") part = null;
      else part?.recs.push(rec);
    }
    for (const p of f.parts) p.name = up(get(p.head, 2));
    f.version = parseInt((f.variable("$ACADVER")?.[1] ?? "").replace(/\D+/, ""), 10) || 0;
    if (f.version < 1015 || f.lead.some(([, v]) => v === OURS)) return null;
    if (!["TABLES", "BLOCKS", "ENTITIES", "OBJECTS"].every((n) => f.parts.filter((p) => p.name === n).length === 1)) return null;
    if (!["LTYPE", "LAYER", "STYLE", "APPID", "DIMSTYLE", "BLOCK_RECORD"].every((t) => f.table(t))) return null;
    if (!f.block("*MODEL_SPACE")?.handle || !handleOf(f.part("OBJECTS").recs[0] ?? f.parts[0].head)) return null;
    return f;
  }

  part(name: string): Part {
    return this.parts.find((p) => p.name === name)!;
  }
  /** A header variable's value. */
  variable(name: string): Pair | undefined {
    const items = this.parts.find((p) => p.name === "HEADER")?.head.items ?? [];
    const i = items.findIndex(([c, v]) => c === 9 && v.trim() === name);
    return i < 0 ? undefined : items[i + 1];
  }
  /** A table's own record and its rows. */
  table(type: string): { head: Raw; rows: Raw[]; end: number } | null {
    const recs = this.part("TABLES").recs;
    const start = recs.findIndex((r) => r.type === "TABLE" && up(get(r, 2)) === type);
    if (start < 0) return null;
    let end = start + 1;
    while (end < recs.length && recs[end].type !== "ENDTAB") end++;
    return { head: recs[start], rows: recs.slice(start + 1, end), end };
  }
  row(type: string, name: string): Raw | undefined {
    return this.table(type)?.rows.find((r) => up(get(r, 2)) === up(name));
  }
  addRow(type: string, r: Raw) {
    const t = this.table(type)!;
    this.part("TABLES").recs.splice(t.end, 0, r);
    const count = t.head.items.find(([c]) => c === 70);
    if (count) count[1] = String((parseInt(count[1], 10) || 0) + 1);
  }
  /** A block's table row, by name, with its handle. */
  block(name: string) {
    const row = this.row("BLOCK_RECORD", name);
    return row && { row, handle: handleOf(row) };
  }
  /** Where a block's contents are among the BLOCKS records. */
  span(name: string): { from: number; to: number } | null {
    const recs = this.part("BLOCKS").recs;
    const from = recs.findIndex((r) => r.type === "BLOCK" && up(get(r, 2)) === up(name));
    if (from < 0) return null;
    let to = from + 1;
    while (to < recs.length && recs[to].type !== "ENDBLK") to++;
    return { from, to };
  }
  body(name: string): Raw[] {
    const s = this.span(name);
    return s ? this.part("BLOCKS").recs.slice(s.from + 1, s.to) : [];
  }
  setBody(name: string, body: Raw[]) {
    const s = this.span(name);
    if (s) this.part("BLOCKS").recs.splice(s.from + 1, s.to - s.from - 1, ...body);
  }

  text(eol: string): string {
    const out: string[] = [];
    // Files before 2007 are in a Windows code page: other characters are spelled out.
    const safe = this.version < 1021 ? encodeText : (s: string) => s;
    const put = ([c, v]: Pair) => out.push(String(c).padStart(3), safe(v));
    const rec = (r: Raw) => {
      put([0, r.type]);
      r.items.forEach(put);
    };
    this.lead.forEach(put);
    for (const p of this.parts) {
      rec(p.head);
      p.recs.forEach(rec);
      put([0, "ENDSEC"]);
    }
    put([0, "EOF"]);
    return out.join(eol) + eol;
  }
}

/** Our own complete exports say so in a comment. They need no keeping: they hold everything a drawing has. */
export const OURS = "Written by TemariCad";

// ---------------------------------------------------------------- changing values in a record

/** Codes every entity has ahead of its own. */
const OWN_CODES = new Set([5, 330, 100, 102, 360, 67, 410, 8, 6, 62, 370, 420, 430, 440, 48, 60, 347, 348, 92, 310, 390, 284]);

/** Set the first value of a code, or add it: among the common ones after the layer, or at the end of the entity's own. */
function set(r: Raw, code: number, value: string | null) {
  const inner = r.items.findIndex(([c]) => c === 101); // a second object inside this one, with the same codes
  const i = r.items.findIndex(([c], n) => c === code && (inner < 0 || n < inner));
  if (value === null) {
    if (i >= 0) r.items.splice(i, 1);
    return;
  }
  if (i >= 0) {
    r.items[i] = [code, value];
    return;
  }
  const layer = r.items.findIndex(([c]) => c === 8);
  const data = r.items.findIndex(([c]) => c === 1001 || c === 101);
  r.items.splice(OWN_CODES.has(code) && layer >= 0 ? layer + 1 : data < 0 ? r.items.length : data, 0, [code, value]);
}

/** What a dictionary has under a name. */
const entryOf = (r: Raw, name: string) => {
  const i = r.items.findIndex(([c, v]) => c === 3 && up(v.trim()) === name);
  return i < 0 ? "" : r.items[i + 1]?.[1].trim();
};

/** Add values at the end, ahead of any extended data. */
function append(r: Raw, ...values: Pair[]) {
  const data = r.items.findIndex(([c]) => c === 1001);
  r.items.splice(data < 0 ? r.items.length : data, 0, ...values);
}

/** Replace our `key=` values in a record's extended data. */
function setTag(r: Raw, key: string, value: string | null) {
  const isOurs = (at: number) => r.items[at]?.[0] === 1001 && up(r.items[at][1].trim()) === "TEMARICAD";
  let at = r.items.findIndex((_, i) => isOurs(i));
  if (at >= 0) {
    let end = at + 1;
    while (end < r.items.length && r.items[end][0] !== 1001) end++;
    const rest = r.items.slice(at + 1, end).filter(([, v]) => !v.startsWith(`${key}=`));
    r.items.splice(at + 1, end - at - 1, ...rest);
    if (!rest.length && value === null) r.items.splice(at, 1);
  }
  if (value === null) return;
  if (at < 0) {
    at = r.items.length;
    r.items.push([1001, "TEMARICAD"]);
  }
  r.items.splice(at + 1, 0, ...xChunks(key, value).map((t): Pair => [1000, encodeText(t)]));
}

const tagsOf = (r: Raw) => {
  const out: string[] = [];
  let on = false;
  for (const [c, v] of r.items) {
    if (c === 1001) on = up(v.trim()) === "TEMARICAD";
    else if (on && c === 1000) out.push(v);
  }
  return out;
};

/** Point codes to add to when an entity moves. */
const POINTS: Record<string, number[]> = {
  LINE: [10, 11],
  XLINE: [10],
  RAY: [10],
  POINT: [10],
  CIRCLE: [10],
  ARC: [10],
  ELLIPSE: [10],
  SPLINE: [10, 11],
  TEXT: [10, 11],
  ATTRIB: [10, 11],
  MTEXT: [10],
  INSERT: [10],
  LWPOLYLINE: [10],
  VERTEX: [10],
  SOLID: [10, 11, 12, 13],
  TRACE: [10, 11, 12, 13],
  "3DFACE": [10, 11, 12, 13],
  LEADER: [10],
  OLE2FRAME: [10, 11],
  DIMENSION: [10, 11, 12, 13, 14, 15, 16],
};
/** These keep their points in a system that an extrusion direction turns round. */
const TURNED = new Set(["CIRCLE", "ARC", "TEXT", "ATTRIB", "INSERT", "LWPOLYLINE", "VERTEX", "SOLID", "TRACE", "HATCH"]);

/** Move a record by `d` in the file's units. False when we don't know how. */
function shift(r: Raw, d: Vec2): boolean {
  if (!d.x && !d.y) return true;
  const turned = num(r, 230, 1) < 0;
  const by = { x: turned && TURNED.has(r.type) ? -d.x : d.x, y: d.y };
  const move = (i: number, code: number) => {
    if (r.items[i + 1]?.[0] !== code + 10) return;
    r.items[i] = [code, fmt(parseFloat(r.items[i][1]) + by.x)];
    r.items[i + 1] = [code + 10, fmt(parseFloat(r.items[i + 1][1]) + by.y)];
  };
  if (r.type === "SEQEND" || r.type === "POLYLINE") return true;
  if (r.type === "WIPEOUT" || r.type === "ACAD_TABLE" || r.type === "IMAGE" || r.type.endsWith("UNDERLAY")) {
    // Only the first point is a place. The others are directions, pixels, or what a cell holds.
    move(r.items.findIndex(([c]) => c === 10), 10);
    return true;
  }
  if (r.type === "HATCH") {
    // The outline (each path says what kind of edges it has), then the pattern's lines, then the seed points.
    let where: "head" | "path" | "pattern" | "seeds" = "head";
    let edge = 0;
    for (let i = 0; i < r.items.length; i++) {
      const [c, v] = r.items[i];
      if (c === 91) where = "path";
      else if (c === 92 && where === "path") edge = parseInt(v, 10) & 2 ? 9 : 0;
      else if (c === 72 && where === "path" && edge !== 9) edge = parseInt(v, 10);
      else if (c === 75) where = "pattern";
      else if (c === 98) where = "seeds";
      else if (c === 450 || c === 1001) break;
      else if (c === 10 && (where === "path" || where === "seeds")) move(i, c);
      else if (c === 11 && where === "path" && (edge === 1 || edge === 4)) move(i, c);
      else if (c === 43 && where === "pattern" && r.items[i + 1]?.[0] === 44) {
        r.items[i] = [43, fmt(parseFloat(v) + by.x)];
        r.items[i + 1] = [44, fmt(parseFloat(r.items[i + 1][1]) + by.y)];
      }
    }
    return true;
  }
  if (r.type === "MULTILEADER" || r.type === "MLEADER") {
    let inside = false;
    r.items.forEach(([c, v], i) => {
      if (c === 300 && v.startsWith("CONTEXT_DATA")) inside = true;
      else if (c === 301) inside = false;
      else if (inside && (c === 10 || c === 12 || c === 15 || c === 110)) move(i, c);
    });
    return true;
  }
  const codes = POINTS[r.type];
  if (!codes) return false;
  // The second object in an attribute has its place in 10, the one in an MTEXT in 11.
  const place = r.type === "MTEXT" ? 11 : 10;
  const inner = r.items.findIndex(([c]) => c === 101);
  r.items.forEach(([c], i) => {
    if (inner >= 0 && i > inner ? c === place : codes.includes(c)) move(i, c);
  });
  return true;
}

// ---------------------------------------------------------------- what changed

/** Codes ahead of all the words of an MTEXT: a font, a width, a colour. */
const LEAD = /^(?:\{|\\[ACFHQTWfhcaqtp][^;\\]*;|\\[LlOoKk])*/;
const near = (a: number, b: number) => Math.abs(a - b) <= 1e-6 + 1e-9 * Math.max(Math.abs(a), Math.abs(b));
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return near(a, b);
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object") {
    const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
    return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => same(x[k], y[k]));
  }
  return false;
}
const bare = (e: Entity) => ({ ...e, style: e.style ?? {}, locked: undefined, groups: undefined, id: "" });

function anchor(e: Entity): Vec2 {
  switch (e.kind) {
    case "line":
    case "doubleLine":
    case "wall":
      return e.a;
    case "polyline":
    case "polygon":
    case "spline":
    case "dimension":
      return e.points[0];
    case "guide":
      return e.point;
    case "symbol":
    case "text":
      return e.position;
    default:
      return e.center;
  }
}

/** A picture's corners as a DXF can have them: opposite sides alike. */
const isStraight = ([a, b, c, d]: Vec2[]) => {
  const slack = 1e-6 * Math.max(Math.abs(c.x - a.x), Math.abs(c.y - a.y), 1);
  return Math.abs(b.x - a.x - (c.x - d.x)) < slack && Math.abs(b.y - a.y - (c.y - d.y)) < slack;
};

/** Sizes on this object follow its layer's scale: words, dimensions, patterns, arrows. */
const followsScale = (e: Entity) => e.kind === "text" || e.kind === "dimension" || e.kind === "symbol" || !!e.style?.startEnding || !!e.style?.endEnding || (!!e.style?.fill && e.style.fill !== "solid" && e.style.fill !== FADE);

/** From a text's first line to where an MTEXT with this attachment is placed. */
function mtextOffset(t: TextEntity, h: number, attach: number): Vec2 {
  const step = LINE_HEIGHT * h * (textLines(shownText(t)).length - 1);
  const top = attach <= 3 ? 0.72 * h : attach <= 6 ? (0.72 * h - step) / 2 : -step;
  return { x: -Math.sin(t.rotation) * top, y: Math.cos(t.rotation) * top };
}

// ---------------------------------------------------------------- on export

/** The kept file with the drawing's changes in it, or null when that can't be done. */
export function exportKept(doc: CadDocument, ctx: PrimContext, opts: DxfExportOptions): string | null {
  const src = doc.dxfSource!;
  let text: string;
  let file: DxfText | null;
  try {
    text = unpack(src.file);
    file = DxfText.open(text);
  } catch {
    return null; // damaged
  }
  if (!file) return null;
  const f = file;
  const newPage = src.page !== undefined && src.page !== pageMark(doc);
  const wordMarks = new Map((src.words ?? []).map(([id, at, m]) => [id, { at, m }]));
  const words = sheetWords(doc).filter((e) => wordMarks.has(e.id) || doc.layouts!.some((l) => l.notes?.includes(e)));
  const sameWords = words.length === wordMarks.size && words.every((e) => wordMarks.get(e.id)?.m === mark(e));
  if (wholeMark(doc) === src.whole && !newPage && sameWords) return f.version < 1021 ? encodeText(text) : text;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const entities = doc.entities.filter((e) => !e.bufferOf);

  const base = importDxf(text, { units: src.units, scale: src.scale });
  const k = base.from.mmPerUnit;
  // An older or newer TemariCad may have read the file differently: then its reading says nothing about ours.
  const marks = new Map([...src.objects.map(([id, at, m]) => [id, { at, m }] as const), ...wordMarks]);
  const baseObjects = new Map([...base.doc.entities, ...base.doc.symbols.flatMap((s) => s.entities), ...sheetWords(base.doc)].filter((e) => marks.get(e.id)?.m === mark(e)).map((e) => [e.id, e]));
  const idsAt = new Map<number, Id[]>();
  for (const [id, at] of src.objects) idsAt.set(at, [...(idsAt.get(at) ?? []), id]);

  // ------------------------------------------------ handles
  let last = parseInt(f.variable("$HANDSEED")?.[1] ?? "0", 16) || 0;
  for (const p of f.parts) for (const r of p.recs) last = Math.max(last, parseInt(handleOf(r), 16) || 0);
  if (last > Number.MAX_SAFE_INTEGER / 2) return null;
  const newHandle = () => (++last).toString(16).toUpperCase();
  /** Handles of records that are taken out. */
  const gone = new Set<string>();
  const drop = (u: Unit) =>
    u.forEach((r) => {
      gone.add(handleOf(r));
      r.items.forEach(([c, v], i) => {
        if (c === 360 && inBraces(r, i)) gone.add(up(v.trim())); // its own dictionary
      });
    });

  // ------------------------------------------------ layers
  const layerSource = new Map(src.layers.map(([id, name, m]) => [id, { name, m }]));
  const baseLayers = new Map(base.doc.layers.filter((l) => layerSource.get(l.id)?.m === mark(l)).map((l) => [l.id, l]));
  const usedLayers = new Set([...f.table("LAYER")!.rows.map((r) => up(get(r, 2))), ...src.layers.map(([, n]) => up(n))]);
  const unique = (raw: string, used: Set<string>, empty: string) => {
    const clean = raw.replace(/[<>/\\":;?*|,=`\x00-\x1f]+/g, "_").trim().slice(0, 200) || empty;
    let name = clean;
    for (let i = 2; used.has(up(name)); i++) name = `${clean} (${i})`;
    used.add(up(name));
    return name;
  };
  const layerNames = new Map<Id, string>();
  const renamed = new Map<string, string>();
  for (const l of doc.layers) {
    const was = layerSource.get(l.id);
    const old = baseLayers.get(l.id);
    if (!was) layerNames.set(l.id, unique(l.name, usedLayers, "LAYER"));
    else if (old && old.name !== l.name && was.name !== "0") {
      layerNames.set(l.id, unique(l.name, usedLayers, "LAYER"));
      renamed.set(up(was.name), layerNames.get(l.id)!);
    } else layerNames.set(l.id, was.name);
  }
  const layers = new Map(doc.layers.map((l) => [l.id, l]));
  const scaleNow = (id: Id) => layers.get(id)?.scale ?? 1;
  const scaleWas = (id: Id) => baseLayers.get(id)?.scale ?? scaleNow(id);

  // ------------------------------------------------ which records stay, change or go
  type Fate = "stay" | "gone" | "changed" | "redraw";
  interface Item {
    unit: Unit;
    ids: Id[];
    /** Records drawn for this one: parts before it, the arrows and fills after it. */
    lead: Unit[];
    tail: Unit[];
    /** Records we know nothing about, which stay where they are. */
    after: Unit[];
    fate: Fate;
  }
  /** Ids to be written by `exportDxf`. */
  const only = new Set<Id>();
  const dashNames = new Set<string>();
  let dashScale = parseFloat(f.variable("$LTSCALE")?.[1] ?? "1");
  if (!(dashScale > 0)) dashScale = 1;

  /** Change the unit's values to match the drawing. False when it takes more than that. */
  const patch = (item: Item, now: Map<Id, Entity>, inBlock: boolean, k = base.from.mmPerUnit): boolean => {
    if (item.lead.length || item.tail.length || item.ids.some((id) => !baseObjects.has(id))) return false;
    const unit = item.unit.map((r): Raw => ({ ...r, items: r.items.map(([c, v]): Pair => [c, v]) }));
    const moves: { block: string; d: Vec2 }[] = [];
    const parts = unit.flatMap((r, i) => {
      const own = i === 0 || r.type === "ATTRIB" ? item.ids.filter((id) => marks.get(id)!.at === r.at) : [];
      return own.length ? [{ r, own }] : [];
    });
    if (parts.reduce((n, p) => n + p.own.length, 0) !== item.ids.length) return false;
    for (const { r, own } of parts) {
      const old = own.map((id) => baseObjects.get(id)!);
      const cur = own.map((id) => now.get(id));
      if (cur.every((e) => !e) && r.type === "ATTRIB") {
        set(r, 70, String(num(r, 70) | 1)); // an invisible attribute
        continue;
      }
      if (cur.some((e) => !e)) return false;
      const [a, b] = [old[0], cur[0]!];
      if (a.kind !== b.kind) return false;
      const words = a.kind === "text" && b.kind === "text" && !b.room && !b.callout && old.length === 1;
      const flipped = num(r, 230, 1) < 0;
      // Its words and lines have colours and sizes of their own in there.
      const callout = r.type === "MULTILEADER";
      if (callout && old.some((e, i) => !same(e.style ?? {}, cur[i]!.style ?? {}))) return false;
      const reworded = callout ? old.findIndex((e, i) => e.kind === "text" && e.text !== (cur[i] as TextEntity).text) : -1;
      const free = a.kind === "symbol" && b.kind === "symbol" && old.length === 1 && !flipped && unit.length === 1 && r.type === "INSERT";
      const turned = r.type === "IMAGE" && isPicture(a) && isPicture(b) && old.length === 1 && !b.picture.note && isStraight(b.points);
      const scales = inBlock ? { was: 1, is: 1 } : { was: scaleWas(a.layerId), is: scaleNow(b.layerId) };
      if (!words && scales.was !== scales.is && old.some(followsScale) && !(a.kind === "symbol" && scaleNow(a.layerId) === scaleWas(a.layerId))) return false;
      const d = { x: anchor(b).x - anchor(a).x, y: anchor(b).y - anchor(a).y };
      const look = (e: Entity, to: Entity): Entity => {
        const { color: _c, dash: _d, penWeight: _p, ...rest } = e.style ?? {};
        const { color, dash, penWeight } = to.style ?? {};
        return { ...e, layerId: to.layerId, tags: to.tags, style: { ...rest, color, dash, penWeight } } as Entity;
      };
      const reached = old.every((e, i) => {
        const to = cur[i]!;
        if (e.layerId !== a.layerId || to.layerId !== b.layerId || !same(e.style?.color, a.style?.color) || !same(to.style?.color, b.style?.color)) return false;
        let t = look(translateEntity(e, d), to);
        if (words && t.kind === "text" && to.kind === "text") t = { ...t, text: to.text, height: to.height, rotation: to.rotation, wrap: to.wrap, hang: to.hang };
        if (i === reworded && t.kind === "text") t = { ...t, text: (to as TextEntity).text };
        if (turned) t = { ...t, points: (to as PictureEntity).points } as Entity;
        if (free && t.kind === "symbol" && to.kind === "symbol") t = { ...t, rotation: to.rotation, scaleX: to.scaleX, scaleY: to.scaleY };
        return same(bare(t), bare(to));
      });
      if (!reached) return false;

      if (a.layerId !== b.layerId) set(r, 8, layerNames.get(b.layerId) ?? "0");
      if (a.style?.color !== b.style?.color) {
        const c = b.style?.color;
        set(r, 420, null);
        set(r, 430, null);
        const exact = c ? exactColor(c) : undefined;
        if (exact !== undefined) set(r, 420, String(exact));
        set(r, 62, c ? String(hexToAci(c)) : null);
      }
      if (a.style?.dash !== b.style?.dash) {
        const lt = b.style?.dash ? LTYPES[b.style.dash] : undefined;
        if (lt) dashNames.add(lt.dxf);
        set(r, 6, lt ? `\0${lt.dxf}` : b.style?.dash ? "Continuous" : null);
        const s = scales.is / dashScale;
        set(r, 48, lt && !near(s, 1) ? fmt(s) : null);
      }
      if (a.style?.penWeight !== b.style?.penWeight) set(r, 370, b.style?.penWeight ? String(dxfWeight(b.style.penWeight)) : null);
      if (!same(a.tags, b.tags)) setTag(r, "tags", b.tags?.length ? b.tags.join(",") : null);

      if (reworded >= 0) {
        const at = r.items.findIndex(([c, v]) => c === 304 && v.trim() !== "LEADER_LINE{");
        const codes = LEAD.exec(r.items[at]?.[1] ?? "")![0];
        if (at < 0) return false;
        r.items[at] = [304, encodeText(codes + textLines((cur[reworded] as TextEntity).text).map(escMtext).join("\\P") + "}".repeat(codes.split("{").length - 1))];
        const wide = r.items.findIndex(([c], i) => i > at && c === 43);
        if (wide > 0 && !(cur[reworded] as TextEntity).wrap) r.items[wide] = [43, "0.0"];
      }

      let by = d;
      if (words && a.kind === "text" && b.kind === "text") {
        const mtext = r.type === "MTEXT";
        const simple = r.type === "TEXT" || r.type === "ATTRIB";
        // An attribute of several lines has a second copy of its words inside.
        const inner = r.items.findIndex(([c]) => c === 101);
        const reshaped = !same({ ...bare(a), position: 0, style: 0, layerId: 0, tags: 0 }, { ...bare(b), position: 0, style: 0, layerId: 0, tags: 0 });
        if (mtext && inner >= 0 && reshaped) r.items = r.items.filter(([c], i) => i < inner || c >= 1000); // its columns
        if ((!mtext && !simple) || (simple && inner >= 0 && reshaped)) return false;
        const tall = b.height * scales.is;
        const grown = !near(tall, a.height * scales.was);
        if (simple && b.wrap) return false; // takes a paragraph
        if (b.text !== a.text || (b.hang !== a.hang && textLines(b.text).some((l) => NOTE_NUMBER.test(l)))) {
          if (simple) {
            if (/[\r\n]/.test(b.text)) return false;
            set(r, 1, b.text.replace(/%%(?=[uok]|\d{3})/gi, "%%%%%%"));
          } else {
            const raw = r.items.filter(([c]) => c === 3 || c === 1).map(([, v]) => v).join("");
            // Codes ahead of the words (a font, a width) hold for all of them.
            const codes = LEAD.exec(raw)![0].replace(/\\p[^;\\]*;/g, (p) => (b.hang || /i-/.test(p) ? "" : p));
            const all = codes + mtextWords(b) + "}".repeat(codes.split("{").length - 1);
            const at = r.items.findIndex(([c]) => c === 3 || c === 1);
            r.items = r.items.filter(([c]) => c !== 3 && c !== 1);
            const cut: string[] = [];
            for (let rest = encodeText(all); rest || !cut.length; ) {
              // Never through the middle of a code: \U+00B0 is seven characters long.
              const n = rest.length <= 250 ? 250 : 250 - (/\\[^\\]{0,6}$/.exec(rest.slice(0, 250))?.[0].length ?? 0);
              cut.push(rest.slice(0, n));
              rest = rest.slice(n);
            }
            r.items.splice(at, 0, ...cut.map((v, i): Pair => [i === cut.length - 1 ? 1 : 3, v]));
          }
        }
        if (grown) {
          if (mtext && r.items.some(([c, v]) => (c === 1 || c === 3) && /\\H/.test(v))) return false;
          set(r, 40, fmt((tall * 0.72) / k));
        }
        const wide = ((b.wrap ?? 0) * scales.is) / k;
        if (mtext && !near(wide, num(r, 41))) set(r, 41, fmt(wide));
        if (!near(a.rotation, b.rotation)) {
          if (flipped) return false;
          if (mtext) for (const c of [11, 21, 31]) set(r, c, null);
          set(r, 50, fmt((b.rotation * 180) / Math.PI));
        }
        if (mtext) {
          const attach = num(r, 71, 1);
          const [p, q] = [mtextOffset(a, a.height * scales.was, attach), mtextOffset(b, tall, attach)];
          by = { x: d.x + q.x - p.x, y: d.y + q.y - p.y };
        } else if (r.items.some(([c]) => c === 11) && (grown || b.text !== a.text || !near(a.rotation, b.rotation))) {
          // The first point only matters without the second, which programs work out again.
          if (num(r, 72) === 3 || num(r, 72) === 5) return false; // stretched between both
        }
      }
      if (free && b.kind === "symbol" && a.kind === "symbol") {
        if (!near(a.rotation, b.rotation)) set(r, 50, fmt((b.rotation * 180) / Math.PI));
        if (!near(a.scaleX, b.scaleX)) set(r, 41, fmt(b.scaleX));
        if (!near(a.scaleY, b.scaleY)) set(r, 42, fmt(b.scaleY));
        if (!near(Math.abs(a.scaleX), Math.abs(b.scaleX))) set(r, 43, fmt(Math.abs(b.scaleX)));
      }
      if (turned && isPicture(b)) {
        // The size of one pixel across and up.
        const [o, u, , v] = b.points;
        const { w, h } = b.picture;
        for (const [c, x, y] of [[11, (u.x - o.x) / w, (u.y - o.y) / w], [12, (v.x - o.x) / h, (v.y - o.y) / h]]) {
          if (near(num(r, c), x / k) && near(num(r, c + 10), y / k)) continue;
          set(r, c, fmt(x / k));
          set(r, c + 10, fmt(y / k));
        }
      }
      const step = { x: by.x / k, y: by.y / k };
      if (r.type === "POLYLINE") for (const v of unit) shift(v, num(r, 230, 1) < 0 ? { x: -step.x, y: step.y } : step);
      else if (!shift(r, step)) return false;
      if (r.type === "DIMENSION" && (step.x || step.y)) {
        const name = get(r, 2);
        if (name && f.span(name)) moves.push({ block: name, d: step });
      }
    }
    // A dimension's picture is a block in the drawing's own coordinates: it moves too.
    const pictures = moves.map((m) => ({ m, body: f.body(m.block).map((r): Raw => ({ ...r, items: r.items.map(([c, v]): Pair => [c, v]) })) }));
    for (const { m, body } of pictures) if (!body.every((r) => shift(r, m.d))) return false;
    for (const { m, body } of pictures) f.setBody(m.block, body);
    item.unit = unit;
    return true;
  };

  const plan = (recs: Raw[], list: Entity[], inBlock: boolean): { first: Unit[]; items: Item[] } => {
    const now = new Map(list.map((e) => [e.id, e]));
    const first: Unit[] = [];
    const items: Item[] = [];
    let lead: Unit[] = [];
    let follow = 0;
    const loose = (u: Unit[]) => (items.length ? items[items.length - 1].after : first).push(...u);
    for (const unit of unitsOf(recs)) {
      if (!inBlock && get(unit[0], 67) === "1") {
        loose([unit]); // on the open sheet
        continue;
      }
      const ids = unit.flatMap((r) => idsAt.get(r.at) ?? []);
      const tags = tagsOf(unit[0]);
      const prev = items[items.length - 1];
      if (ids.length) {
        items.push({ unit, ids, lead, tail: [], after: [], fate: "stay" });
        lead = [];
        const n = Number(tags.find((t) => /^n=\d+$/.test(t))?.slice(2)) || 0;
        follow = tags.includes("role=wall") ? n : tags.includes("role=room") ? n - 1 : 0;
      } else if (tags.includes("role=part")) lead.push(unit);
      else {
        loose(lead);
        lead = [];
        if (prev && (follow > 0 || tags.some((t) => t.startsWith("role=")))) prev.tail.push(unit);
        else loose([unit]);
        follow--;
      }
    }
    loose(lead);
    // Walls are drawn into one another: when one changes, the rest are drawn again too.
    const isSame = (id: Id) => !!now.get(id) && mark(now.get(id)!) === marks.get(id)!.m;
    const wallsMoved = list.some((e) => e.kind === "wall" && !marks.has(e.id)) || items.some((i) => tagsOf(i.unit[0]).includes("role=wall") && !i.ids.every(isSame));
    for (const item of items) {
      const cur = item.ids.map((id) => now.get(id));
      const rescaled = !inBlock && cur.some((e) => e && e.kind !== "symbol" && followsScale(e) && scaleNow(e.layerId) !== scaleWas(e.layerId));
      if (cur.every((e) => !e)) item.fate = "gone";
      else if (item.ids.every(isSame) && !rescaled && !(wallsMoved && cur.some((e) => e?.kind === "wall"))) item.fate = "stay";
      else item.fate = patch(item, now, inBlock) ? "changed" : "redraw";
      if (item.fate === "redraw") item.ids.forEach((id) => only.add(id));
    }
    for (const e of list) if (!marks.has(e.id)) only.add(e.id);
    return { first, items };
  };

  // ------------------------------------------------ words on the file's own sheets
  /** Texts to be written on a sheet: new ones, and those whose record can't hold what became of them. */
  const wordsToWrite = new Map<Id, TextEntity[]>();
  const write = (sheet: Id, e: TextEntity) => wordsToWrite.set(sheet, [...(wordsToWrite.get(sheet) ?? []), e]);
  if (!sameWords) {
    const now = new Map<Id, Entity>(words.map((e) => [e.id, e]));
    const sheetOf = new Map((base.doc.layouts ?? []).flatMap((l) => onSheet(l).map((e) => [e.id, l.id] as const)));
    const wordsAt = new Map<number, Id[]>();
    for (const [id, { at }] of wordMarks) wordsAt.set(at, [...(wordsAt.get(at) ?? []), id]);
    const same = (id: Id) => !!now.get(id) && mark(now.get(id)!) === wordMarks.get(id)!.m;
    for (const p of [f.part("ENTITIES"), f.part("BLOCKS")]) {
      const out: Unit[] = [];
      for (const unit of unitsOf(p.recs)) {
        out.push(unit);
        const ids = unit.flatMap((r) => wordsAt.get(r.at) ?? []);
        const sheet = sheetOf.get(ids[0]);
        if (!sheet || ids.every(same) || !doc.layouts?.some((l) => l.id === sheet)) continue;
        const mm = base.from.places.get(sheet)?.mm;
        const item: Item = { unit, ids, lead: [], tail: [], after: [], fate: "stay" };
        const own = ids.length === 1 && wordMarks.get(ids[0])!.at === unit[0].at;
        if ((!own || now.get(ids[0])) && patch(item, now, true, mm)) out[out.length - 1] = item.unit;
        else if (own) {
          // Its arrow was drawn just before it.
          drop(out.pop()!);
          if (tagsOf(unit[0]).some((t) => t.startsWith("parts="))) while (out.length && tagsOf(out[out.length - 1][0]).some((t) => t === "role=part" || t === "role=ending")) drop(out.pop()!);
          const e = now.get(ids[0]);
          if (e) write(sheet, e as TextEntity);
        } else {
          // Words of a block's attributes: one that no longer fits is hidden, and stands beside the block as a text.
          const fits = (id: Id) => same(id) || !now.get(id) || patch({ ...item, unit }, new Map<Id, Entity>([...ids.flatMap((x) => (baseObjects.has(x) ? [[x, baseObjects.get(x)!] as const] : [])), [id, now.get(id)!]]), true, mm);
          const loose = ids.filter((id) => !fits(id));
          if (!patch(item, new Map([...now].filter(([id]) => !loose.includes(id))), true, mm)) continue;
          out[out.length - 1] = item.unit;
          for (const id of loose) write(sheet, now.get(id) as TextEntity);
        }
      }
      p.recs = out.flat();
    }
    for (const l of doc.layouts ?? []) for (const e of l.notes ?? []) if (!wordMarks.has(e.id)) write(l.id, e);
  }

  const model = plan(f.part("ENTITIES").recs, entities, false);

  const symbolSource = new Map(src.symbols.map(([id, name, m]) => [id, { name, m }]));
  const usedBlocks = new Set(f.table("BLOCK_RECORD")!.rows.map((r) => up(get(r, 2))));
  const blockNames = new Map(doc.symbols.map((s) => [s.id, symbolSource.get(s.id)?.name ?? unique(s.name || s.id, usedBlocks, "BLOCK")]));
  const newSymbols = doc.symbols.filter((s) => !symbolSource.has(s.id));
  const editedSymbols = doc.symbols.filter((s) => symbolSource.has(s.id) && symbolSource.get(s.id)!.m !== symbolMark(s));
  const symbolPlans = editedSymbols.map((s) => ({ s, ...plan(f.body(blockNames.get(s.id)!), s.entities, true) }));
  for (const s of [...newSymbols, ...editedSymbols]) only.add(s.id);

  // ------------------------------------------------ sheets
  const windowSource = new Map(src.windows.map(([id, at, m]) => [id, { at, m }]));
  const baseWindows = new Map((base.doc.layouts ?? []).flatMap((l) => l.viewports).filter((v) => windowSource.get(v.id)?.m === mark(v)).map((v) => [v.id, v]));
  const sheetSource = new Map(src.layouts);
  const layouts = doc.layouts ?? [];
  /** Those texts in the paper's own units, which can differ from the drawing's and count from another corner. */
  const onPaper = (sheet: Id) => {
    const on = base.from.places.get(sheet) ?? { mm: k, x: 0, y: 0 };
    const s = k / on.mm;
    return (wordsToWrite.get(sheet) ?? []).map((e) => transformEntity(e, { a: s, b: 0, c: 0, d: s, e: on.x * k, f: on.y * k }) as TextEntity);
  };
  const newSheets = layouts.filter((l) => !sheetSource.has(l.id));
  const grownSheets = layouts.filter((l) => sheetSource.has(l.id)).map((l) => ({ ...l, viewports: l.viewports.filter((v) => !windowSource.has(v.id)), entities: undefined, notes: onPaper(l.id) })).filter((l) => l.viewports.length || l.notes.length);
  const lostSheets = src.layouts.filter(([id]) => !layouts.some((l) => l.id === id));
  const windowsNow = new Map(layouts.flatMap((l) => l.viewports).map((v) => [v.id, v]));

  // ------------------------------------------------ what we have to write ourselves
  const layersWanted = doc.layers.filter((l) => !layerSource.has(l.id) || (!f.row("LAYER", layerSource.get(l.id)!.name) && mark(l) !== layerSource.get(l.id)!.m));
  const own = [...only].length || newSheets.length || grownSheets.length || layersWanted.length || dashNames.size || doc.layers.some((l) => l.dash);
  const ours = own
    ? DxfText.open(
        exportDxf({ ...doc, dxfSource: undefined, layouts: [...newSheets, ...grownSheets] }, ctx, {
          titleBlock: (l) => (newSheets.some((n) => n.id === l.id) ? opts.titleBlock?.(l) : undefined),
          part: { only, layerNames, blockNames, mmPerUnit: k, dashScale },
        }),
      )
    : null;
  if (own && !ours) return null;

  const handles = new Map<string, string>();
  const mapped = (h: string) => {
    const key = up(h.trim());
    if (key === "0" || !key) return "0";
    return handles.get(key) ?? handles.set(key, newHandle()).get(key)!;
  };
  const objectOf = new Map<string, Id>();
  if (ours) {
    handles.set(ours.block("*MODEL_SPACE")!.handle, f.block("*MODEL_SPACE")!.handle);
    for (const g of ours.part("OBJECTS").recs) {
      const id = g.type === "GROUP" ? tagsOf(g).find((t) => t.startsWith(`id=${PART_GROUP}`)) : undefined;
      if (id) for (const [c, h] of g.items) if (c === 340) objectOf.set(up(h), id.slice(3 + PART_GROUP.length));
    }
  }

  // The files of our pictures: the file's own object for one it has already, else ours.
  const newDefs: Raw[] = [];
  const objects0 = f.part("OBJECTS").recs;
  if (ours) {
    for (const g of ours.part("OBJECTS").recs) {
      if (g.type !== "IMAGEDEF") continue;
      const there = objects0.find((r) => r.type === "IMAGEDEF" && up(decodeXText(get(r, 1) ?? "")) === up(decodeXText(get(g, 1) ?? "")));
      if (there) handles.set(handleOf(g), handleOf(there));
      else newDefs.push(g);
    }
  }

  /** Names our records use, as this file has them; a row that is missing is added. */
  const names = new Map<string, string>();
  const named = (type: "LTYPE" | "STYLE" | "DIMSTYLE", name: string): string => {
    const key = `${type}/${up(name)}`;
    const have = names.get(key);
    if (have) return have;
    const row = ours!.row(type, name);
    if (!row || (type === "LTYPE" && ["CONTINUOUS", "BYLAYER", "BYBLOCK"].includes(up(name)))) return name;
    const looks = (r: Raw) => (type === "STYLE" ? [up(get(r, 3)), up(get(r, 1000)), up(get(r, 1071))] : r.items.filter(([c]) => c !== 2 && c !== 3 && c !== 5 && c !== 70 && c !== 74 && c !== 100 && c !== 105 && !isPointer(c)).map(([c, v]) => (Number.isFinite(Number(v)) ? `${c}:${Math.round(Number(v) * 1e6)}` : `${c}:${v}`)));
    const wish = type === "LTYPE" ? name : type === "STYLE" && up(name) !== "STANDARD" ? `TemariCad ${up(name) === "BOLD" ? "Bold" : name}` : "TemariCad";
    let made = wish;
    for (let i = 2; ; i++) {
      const there = f.row(type, made);
      if (there && same(looks(there), looks(row))) break;
      if (!there) {
        const r = adopt(row, handleOf(f.table(type)!.head));
        r.items = r.items.map(([c, v]): Pair => (c === 2 ? [c, made] : [c, v]));
        if (type === "DIMSTYLE") r.items.push([340, handleOf(f.row("STYLE", named("STYLE", "Standard"))!)]);
        f.addRow(type, r);
        break;
      }
      made = `${wish} ${i}`;
    }
    names.set(key, made);
    return made;
  };
  let pictureNo = 0;
  const pictures = new Map<string, string>();
  const pictureName = (name: string) => {
    let n = pictures.get(up(name));
    if (!n) {
      do n = `*D${++pictureNo}`;
      while (usedBlocks.has(n));
      usedBlocks.add(n);
      pictures.set(up(name), n);
    }
    return n;
  };
  /** Names of this file's layers and blocks as it spells them: a few have \\U+XXXX for a character. */
  const spelled = new Map([...layerNames.values(), ...blockNames.values()].map((n) => [decodeXText(n), n]));
  /** One of our records, with this file's handles and names. */
  function adopt(r: Raw, owner: string): Raw {
    const items: Pair[] = [];
    let owned = false;
    let reactors = false;
    for (const [c, coded] of r.items) {
      const v = decodeXText(coded);
      if (c === 102 && v === "{ACAD_REACTORS") reactors = true;
      if (reactors) {
        if (c === 102 && v === "}") reactors = false;
        continue;
      }
      if ((c === 8 || (c === 2 && r.type === "INSERT")) && spelled.has(v)) items.push([c, spelled.get(v)!]);
      else if (c === 5 || c === 105) items.push([c, mapped(v)]);
      else if (c === 330 && !owned) {
        owned = true;
        items.push([c, owner]);
      } else if (c === 390) continue; // our plot style
      else if (isPointer(c)) items.push([c, mapped(v)]);
      else if (c === 6 && r.type !== "LTYPE" && r.type !== "LAYOUT") items.push([c, named("LTYPE", v)]);
      else if (c === 2 && (r.type === "DIMENSION" || r.type === "INSERT") && v.startsWith("*D")) items.push([c, pictureName(v)]);
      else if (c === 3 && r.type === "DIMENSION") items.push([c, named("DIMSTYLE", v)]);
      else if (c === 7 && (r.type === "TEXT" || r.type === "MTEXT")) items.push([c, named("STYLE", v)]);
      else items.push([c, v]);
    }
    if ((r.type === "TEXT" || r.type === "MTEXT") && !items.some(([c]) => c === 7)) items.splice(items.findIndex(([c]) => c === 40) + 1, 0, [7, named("STYLE", "Standard")]);
    return { type: r.type, items, at: -1 };
  }

  if (ours?.part("OBJECTS").recs.some((g) => g.type === "IMAGEDEF")) {
    const root = objects0[0];
    let dict = objects0.find((r) => r.type === "DICTIONARY" && handleOf(r) === up(entryOf(root, "ACAD_IMAGE_DICT")));
    if (!dict && newDefs.length) {
      const h = newHandle();
      append(root, [3, "ACAD_IMAGE_DICT"], [350, h]);
      dict = { type: "DICTIONARY", items: [[5, h], [330, handleOf(root)], [100, "AcDbDictionary"], [281, "1"]], at: -1 };
      objects0.push(dict);
    }
    const taken = new Set(dict?.items.filter(([c]) => c === 3).map(([, v]) => up(v)));
    for (const g of newDefs) {
      const r = adopt(g, handleOf(dict!));
      append(dict!, [3, unique("Picture", taken, "Picture")], [350, handleOf(r)]);
      objects0.push(r);
    }
    for (const g of ours.part("OBJECTS").recs) if (g.type === "IMAGEDEF_REACTOR") objects0.push(adopt(g, mapped(get(g, 330)!)));
    let classes = f.part("CLASSES");
    if (!classes) f.parts.splice(1, 0, (classes = { name: "CLASSES", head: { type: "SECTION", items: [[2, "CLASSES"]], at: -1 }, recs: [] }));
    for (const items of IMAGE_CLASSES) if (!classes.recs.some((r) => up(get(r, 1)) === items[0][1])) classes.recs.push({ type: "CLASS", items: items.filter(([c]) => c !== 91 || f.version > 1015), at: -1 });
  }

  /** Our records for each object in one of our spaces or blocks. */
  const drawnIn = (recs: Raw[]) => {
    const out = new Map<Id, Unit[]>();
    for (const u of unitsOf(recs)) {
      const id = objectOf.get(handleOf(u[0]));
      if (id !== undefined) out.set(id, [...(out.get(id) ?? []), u]);
    }
    return out;
  };
  /** The handle of the main record of each object, for groups. */
  const mainHandle = new Map<Id, string>();

  const assemble = (p: { first: Unit[]; items: Item[] }, list: Entity[], drawn: Map<Id, Unit[]>, owner: string): Raw[] => {
    const itemOf = new Map(p.items.flatMap((i) => i.ids.map((id) => [id, i] as const)));
    const out: Unit[] = [...p.first];
    const write = (id: Id, item?: Item) => {
      const made = (drawn.get(id) ?? []).map((u) => u.map((r) => adopt(r, owner)));
      const main = made.find((u) => !tagsOf(u[0]).includes("role=part"));
      if (!main) return;
      const h = item && handleOf(item.unit[0]);
      if (item && h && gone.has(h)) {
        // It takes the old one's handle, so whatever refers to that still finds it.
        gone.delete(h);
        set(main[0], 5, h);
        // Groups and the like that the old one was in.
        const old = item.unit[0].items;
        const from = old.findIndex(([c, v]) => c === 102 && v.trim() === "{ACAD_REACTORS");
        if (from >= 0) main[0].items.splice(main[0].items.findIndex(([c]) => c === 5) + 1, 0, ...old.slice(from, old.findIndex(([c, v], i) => i > from && c === 102 && v.trim() === "}") + 1));
        const style = get(item.unit[0], 7);
        const bold = !!list.find((e) => e.id === id)?.style?.bold === !!baseObjects.get(id)?.style?.bold;
        if (style && bold && ["TEXT", "MTEXT"].includes(main[0].type) && ["TEXT", "MTEXT"].includes(item.unit[0].type)) set(main[0], 7, style);
      }
      mainHandle.set(id, handleOf(main[0]));
      out.push(...made);
    };
    const done = new Set<Item>();
    /** Loose records stay behind the one they followed. */
    const waiting = new Map<Item, Item[]>();
    p.items.forEach((item, i) => {
      if (item.fate !== "gone") return;
      [item.unit, ...item.lead, ...item.tail].forEach(drop);
      let host: Item | undefined;
      for (let j = i - 1; j >= 0 && !host; j--) if (p.items[j].fate !== "gone") host = p.items[j];
      if (host) waiting.set(host, [...(waiting.get(host) ?? []), item]);
      else out.push(...item.after);
    });
    for (const e of list) {
      const item = itemOf.get(e.id);
      if (!item) {
        write(e.id);
        continue;
      }
      if (done.has(item)) {
        if (item.fate === "redraw") write(e.id, item);
        continue;
      }
      done.add(item);
      if (item.fate === "redraw") {
        [item.unit, ...item.lead, ...item.tail].forEach(drop);
        write(e.id, item);
      } else {
        for (const id of item.ids) mainHandle.set(id, handleOf(item.unit[0]));
        out.push(...item.lead, item.unit, ...item.tail);
      }
      out.push(...item.after);
      for (const w of waiting.get(item) ?? []) out.push(...w.after);
    }
    return out.flat();
  };

  /** The file's own drawing order for a space or block holds until something is moved in front of or behind something else here. */
  const keepOrder = (list: Entity[], space: string) => {
    for (const r of f.part("OBJECTS").recs) {
      if (r.type !== "SORTENTSTABLE") continue;
      const from = r.items.findIndex(([c, v]) => c === 100 && v === "AcDbSortentsTable");
      if (from < 0 || up(r.items.slice(from).find(([c]) => c === 330)?.[1] ?? "") !== up(space)) continue;
      const sortBy = new Map(r.items.flatMap(([c, v], i): [string, string][] => (c === 331 && r.items[i + 1]?.[0] === 5 ? [[up(v), r.items[i + 1][1]]] : [])));
      const keys = list.flatMap((e) => {
        const h = mainHandle.get(e.id);
        return h ? [parseInt(sortBy.get(up(h)) ?? h, 16)] : [];
      });
      if (keys.some((v, i) => i > 0 && v < keys[i - 1])) r.items = r.items.filter(([c], i) => i < from || (c !== 331 && c !== 5));
    }
  };
  f.part("ENTITIES").recs = assemble(model, entities, drawnIn(ours?.part("ENTITIES").recs ?? []), f.block("*MODEL_SPACE")!.handle);
  keepOrder(entities, f.block("*MODEL_SPACE")!.handle);
  for (const p of symbolPlans) {
    const name = blockNames.get(p.s.id)!;
    f.setBody(name, assemble(p, p.s.entities, drawnIn(ours!.body(name)), f.block(name)!.handle));
    keepOrder(p.s.entities, f.block(name)!.handle);
    const old = base.doc.symbols.find((s) => s.id === p.s.id);
    const head = f.part("BLOCKS").recs[f.span(name)!.from];
    if (old && !same(old.origin, p.s.origin)) {
      set(head, 10, fmt(p.s.origin.x / k));
      set(head, 20, fmt(p.s.origin.y / k));
    }
  }

  // ------------------------------------------------ new blocks: symbols, and the pictures of new dimensions
  const addBlock = (name: string, called: string, row: Raw, recs: Raw[]) => {
    const h = mapped(handleOf(row));
    const r = adopt(row, handleOf(f.table("BLOCK_RECORD")!.head));
    set(r, 2, called);
    f.addRow("BLOCK_RECORD", r);
    f.part("BLOCKS").recs.push(...recs.map((q) => {
      const a = adopt(q, h);
      if (q.type === "BLOCK") a.items = a.items.map(([c, v]): Pair => ((c === 2 || c === 3) && up(v) === up(name) ? [c, called] : [c, v]));
      return a;
    }));
  };
  const wholeBlock = (name: string) => {
    const s = ours!.span(name)!;
    return ours!.part("BLOCKS").recs.slice(s.from, s.to + 1);
  };
  for (const s of newSymbols) {
    const name = blockNames.get(s.id)!;
    addBlock(name, name, ours!.block(encodeText(name))!.row, wholeBlock(encodeText(name)));
  }
  for (let made = 0; made < pictures.size; ) {
    const [name, called] = [...pictures][made++];
    if (ours!.span(name)) addBlock(name, called, ours!.block(name)!.row, wholeBlock(name));
  }

  // ------------------------------------------------ layers
  const layerHandle = (id: Id) => {
    const row = f.row("LAYER", layerNames.get(id) ?? "");
    return row && handleOf(row);
  };
  if (renamed.size) {
    const rename = (r: Raw) => {
      for (const it of r.items) if (it[0] === 8 && renamed.has(up(it[1].trim()))) it[1] = renamed.get(up(it[1].trim()))!;
    };
    for (const n of ["ENTITIES", "BLOCKS"]) f.part(n).recs.forEach(rename);
  }
  const oursUsesLayer = new Set(entities.filter((e) => only.has(e.id)).map((e) => e.layerId));
  for (const l of doc.layers) {
    const was = layerSource.get(l.id);
    const row = was && f.row("LAYER", was.name);
    if (!row) {
      if (!layersWanted.includes(l)) continue;
      const r = ours!.row("LAYER", encodeText(layerNames.get(l.id)!));
      if (r) f.addRow("LAYER", adopt(r, handleOf(f.table("LAYER")!.head)));
      continue;
    }
    const old: Partial<Layer> = baseLayers.get(l.id) ?? {};
    if (renamed.has(up(was.name))) set(row, 2, layerNames.get(l.id)!);
    if (mark(l) !== was.m) {
      if (l.color !== old.color || l.visible !== old.visible) {
        const c = l.color === old.color ? Math.abs(num(row, 62, 7)) : l.color ? hexToAci(l.color) : 7;
        if (l.color !== old.color) {
          set(row, 430, null);
          const exact = l.color ? exactColor(l.color) : undefined;
          const at = row.items.findIndex(([x]) => x === 62);
          set(row, 420, null);
          if (exact !== undefined) row.items.splice(at + 1, 0, [420, String(exact)]);
        }
        set(row, 62, String(l.visible ? c : -c));
      }
      if (l.locked !== !!old.locked || !!l.frozen !== !!old.frozen) set(row, 70, String((num(row, 70) & ~5) | (l.locked ? 4 : 0) | (l.frozen ? 1 : 0)));
      if (l.dash !== old.dash) set(row, 6, l.dash && LTYPES[l.dash] ? named("LTYPE", LTYPES[l.dash].dxf) : "Continuous");
      if (l.lineWeight !== old.lineWeight) set(row, 370, l.lineWeight ? String(dxfWeight(l.lineWeight)) : "-3");
      if ((l.plot === false) !== (old.plot === false)) set(row, 290, l.plot === false ? "0" : "1");
    }
    // Sizes of words and patterns are saved against the layer's scale.
    if (l.scale !== (old.scale ?? 1) || (l.scale !== 1 && oursUsesLayer.has(l.id))) setTag(row, "scale", l.scale === 1 ? null : String(l.scale));
  }
  // A patched object's new dash was noted by our name for it.
  for (const p of [f.part("ENTITIES"), f.part("BLOCKS")]) for (const r of p.recs) for (const it of r.items) if (it[0] === 6 && it[1].startsWith("\0")) it[1] = named("LTYPE", it[1].slice(1));

  // ------------------------------------------------ sheets
  const objects = f.part("OBJECTS");
  const byHandle = new Map(objects.recs.map((r) => [handleOf(r), r]));
  const entry = (dict: Raw | undefined, name: string) => {
    const i = dict ? dict.items.findIndex(([c, v]) => c === 3 && up(v.trim()) === up(name)) : -1;
    return i < 0 ? undefined : { i, handle: up(dict!.items[i + 1]?.[1].trim()) };
  };
  const dictionary = (name: string) => {
    const e = entry(objects.recs[0], name);
    return e && byHandle.get(e.handle);
  };
  const layoutDict = dictionary("ACAD_LAYOUT");
  if (newSheets.length && !layoutDict) return null;
  const layoutObject = (name: string) => objects.recs.find((r) => r.type === "LAYOUT" && r.items.slice(r.items.findIndex(([c, v]) => c === 100 && v === "AcDbLayout")).find(([c]) => c === 1)?.[1].trim() === name);
  const tabOrder = (r: Raw) => parseInt(r.items.slice(r.items.findIndex(([c, v]) => c === 100 && v === "AcDbLayout")).find(([c]) => c === 71)?.[1] ?? "0", 10) || 0;
  /** Where a sheet's own records are: with the entities for the open one, in its block for the rest. */
  const spaceOf = (layout: Raw) => {
    const at = layout.items.findIndex(([c, v]) => c === 100 && v === "AcDbLayout");
    const handle = layout.items.slice(at).filter(([c]) => c === 330).map(([, v]) => up(v.trim())).find((h) => f.table("BLOCK_RECORD")!.rows.some((r) => handleOf(r) === h));
    const row = f.table("BLOCK_RECORD")!.rows.find((r) => handleOf(r) === handle);
    return row && { handle: handle!, name: get(row, 2)! };
  };

  const everywhere = () => [f.part("ENTITIES"), f.part("BLOCKS")];
  for (const [id, { at, m }] of windowSource) {
    const place = everywhere().find((p) => p.recs.some((r) => r.at === at));
    const r = place?.recs.find((x) => x.at === at);
    if (!place || !r) continue;
    const v = windowsNow.get(id);
    if (!v) {
      gone.add(handleOf(r));
      place.recs = place.recs.filter((x) => x !== r);
    } else if (mark(v) !== m) changeWindow(r, v, baseWindows.get(id), (src.sheets && base.from.papers.get(id)) || { mm: k, x: 0, y: 0 });
  }
  function changeWindow(r: Raw, v: PaperViewport, old: PaperViewport | undefined, on: SheetPlace) {
    if (!old || !same([old.x, old.y, old.w, old.h], [v.x, v.y, v.w, v.h])) {
      set(r, 10, fmt((v.x + v.w / 2) / on.mm + on.x));
      set(r, 20, fmt((v.y + v.h / 2) / on.mm + on.y));
      set(r, 40, fmt(v.w / on.mm));
      set(r, 41, fmt(v.h / on.mm));
    }
    if (!old || !same([old.cx, old.cy], [v.cx, v.cy])) {
      set(r, 12, fmt(v.cx / k - num(r, 17)));
      set(r, 22, fmt(v.cy / k - num(r, 27)));
    }
    if (!old || !near(old.h * old.scale, v.h * v.scale)) set(r, 45, fmt((v.h * v.scale) / k));
    if (!!old?.locked !== !!v.locked) set(r, 90, String((num(r, 90) & ~16384) | (v.locked ? 16384 : 0)));
    if (same(old?.layerOverrides ?? {}, v.layerOverrides ?? {})) return;
    const over = Object.entries(v.layerOverrides ?? {});
    const at = r.items.findIndex(([c]) => c === 331 || c === 341);
    r.items = r.items.filter(([c]) => c !== 331 && c !== 341);
    const frozen = over.filter(([, o]) => o.frozen).flatMap(([l]): Pair[] => (layerHandle(l) ? [[331, layerHandle(l)!]] : []));
    r.items.splice(at >= 0 ? at : r.items.findIndex(([c]) => c === 90), 0, ...frozen);
    const colors = Object.fromEntries(over.flatMap(([l, o]) => (o.color && layerNames.has(l) ? [[layerNames.get(l)!, o.color]] : [])));
    setTag(r, "colors", Object.keys(colors).length ? JSON.stringify(colors) : null);
  }

  const ourSheet = (i: number) => {
    const names = ours!.part("OBJECTS").recs.filter((r) => r.type === "LAYOUT");
    const layout = names[i + 1]; // the model comes first
    const space = `*Paper_Space${i ? i - 1 : ""}`;
    return { layout, space, recs: i ? ours!.body(space) : ours!.part("ENTITIES").recs.filter((r) => get(r, 67) === "1"), row: ours!.block(space)!.row };
  };
  /** The layer that window frames are on, when this file has none. */
  const frameLayer = () => {
    if (!f.row("LAYER", "DEFPOINTS")) f.addRow("LAYER", adopt(ours!.row("LAYER", "DEFPOINTS")!, handleOf(f.table("LAYER")!.head)));
  };
  newSheets.forEach((l, i) => {
    const s = ourSheet(i);
    frameLayer();
    let n = 0;
    while (usedBlocks.has(`*PAPER_SPACE${n}`)) n++;
    usedBlocks.add(`*PAPER_SPACE${n}`);
    const shell = wholeBlock(s.space);
    addBlock(s.space, `*Paper_Space${n}`, s.row, [shell[0], ...s.recs, shell[shell.length - 1]]);
    const r = adopt(s.layout, handleOf(layoutDict!));
    const taken = new Set(["MODEL", ...layoutDict!.items.filter(([c]) => c === 3).map(([, v]) => up(v.trim()))]);
    const name = unique(l.name, taken, "Layout");
    const from = r.items.findIndex(([c, v]) => c === 100 && v === "AcDbLayout");
    const put = (code: number, v: string) => {
      const at = r.items.findIndex(([c], j) => j > from && c === code);
      r.items[at] = [code, v];
    };
    put(1, name);
    put(71, String(1 + Math.max(...objects.recs.filter((q) => q.type === "LAYOUT").map(tabOrder))));
    objects.recs.push(r);
    append(layoutDict!, [3, name], [350, handleOf(r)]);
  });
  grownSheets.forEach((l, i) => {
    const layout = layoutObject(sheetSource.get(l.id)!);
    const space = layout && spaceOf(layout);
    if (!space) return;
    if (l.viewports.length) frameLayer();
    const open = up(space.name) === "*PAPER_SPACE";
    const have = open ? f.part("ENTITIES").recs : f.body(space.name);
    const windows = have.filter((r) => r.type === "VIEWPORT" && up(get(r, 330)) === space.handle);
    let no = Math.max(1, ...windows.map((r) => num(r, 69)));
    const add = ourSheet(newSheets.length + i).recs.filter((r) => r.type === "VIEWPORT" && num(r, 69) > 1).map((r) => {
      const a = adopt(r, space.handle);
      set(a, 69, String(++no));
      set(a, 68, String(no));
      return a;
    });
    const at = windows.length ? have.indexOf(windows[windows.length - 1]) + 1 : have.length;
    const words = ourSheet(newSheets.length + i).recs.filter((r) => r.type !== "VIEWPORT").map((r) => adopt(r, space.handle));
    const next = [...have.slice(0, at), ...add, ...have.slice(at), ...words];
    if (open) f.part("ENTITIES").recs = next;
    else f.setBody(space.name, next);
  });
  for (const l of layouts) {
    const was = sheetSource.get(l.id);
    const shown = base.doc.layouts?.find((b) => b.id === l.id)?.name;
    const layout = was !== undefined && shown !== undefined && shown !== l.name ? layoutObject(was) : undefined;
    const e = layout && entry(layoutDict, was!);
    if (!layout || !e) continue;
    const name = unique(l.name, new Set(["MODEL", ...layoutDict!.items.filter(([c]) => c === 3).map(([, v]) => up(v.trim()))]), "Layout");
    layoutDict!.items[e.i] = [3, name];
    const from = layout.items.findIndex(([c, v]) => c === 100 && v === "AcDbLayout");
    const at = layout.items.findIndex(([c], j) => j > from && c === 1);
    layout.items[at] = [1, name];
    for (const r of f.part("ENTITIES").recs) for (const it of r.items) if (it[0] === 410 && it[1].trim() === was) it[1] = name;
  }
  for (const [, name] of lostSheets) {
    const layout = layoutObject(name);
    const space = layout && spaceOf(layout);
    // The open sheet's block is one every file must have.
    if (!layout || !space || up(space.name) === "*PAPER_SPACE") continue;
    const s = f.span(space.name);
    if (s) f.part("BLOCKS").recs.splice(s.from, s.to - s.from + 1).forEach((r) => gone.add(handleOf(r)));
    const row = f.block(space.name)!.row;
    const t = f.table("BLOCK_RECORD")!;
    f.part("TABLES").recs = f.part("TABLES").recs.filter((r) => r !== row);
    set(t.head, 70, String(num(t.head, 70) - 1));
    gone.add(space.handle);
    gone.add(handleOf(layout));
  }

  if (newPage) {
    const model = objects.recs.find((r) => r.type === "LAYOUT" && up(spaceOf(r)?.name) === "*MODEL_SPACE");
    // Small files have no tabs; every file has layer 0.
    const holder = model ?? f.row("LAYER", "0") ?? f.table("LAYER")!.rows[0];
    if (holder) setTag(holder, "page", pageTag(doc));
  }

  // ------------------------------------------------ groups
  const groupDict = dictionary("ACAD_GROUP");
  const members = new Map<Id, Id[]>();
  for (const e of entities) for (const g of e.groups ?? []) members.set(g, [...(members.get(g) ?? []), e.id]);
  const idsOfHandle = new Map(unitsAtStart());
  function unitsAtStart(): [string, Id[]][] {
    return model.items.map((i) => [handleOf(i.unit[0]), i.ids]);
  }
  const react = new Map<string, string[]>();
  const link = (g: Raw, ids: Id[]) => {
    const hs = [...new Set(ids.flatMap((id) => mainHandle.get(id) ?? []))];
    append(g, ...hs.map((h): Pair => [340, h]));
    for (const h of hs) react.set(h, [...(react.get(h) ?? []), handleOf(g)]);
  };
  const live = new Set(entities.map((e) => e.id));
  for (const [id, at] of src.groups) {
    const g = objects.recs.find((r) => r.at === at);
    if (!g) continue;
    const was = g.items.filter(([c]) => c === 340).flatMap(([, h]) => idsOfHandle.get(up(h.trim())) ?? []);
    const now = members.get(id) ?? [];
    const left = was.filter((x) => live.has(x));
    if (was.length && !now.length) gone.add(handleOf(g));
    else if (left.length !== now.length || left.some((x) => !now.includes(x))) {
      g.items = g.items.filter(([c, h]) => c !== 340 || !idsOfHandle.has(up(h.trim())));
      link(g, now);
    }
  }
  if (groupDict)
    for (const [id, ids] of members) {
      if (src.groups.some(([g]) => g === id)) continue;
      const h = newHandle();
      const g: Raw = { type: "GROUP", at: -1, items: [[5, h], [330, handleOf(groupDict)], [100, "AcDbGroup"], [300, ""], [70, "1"], [71, "1"]] };
      link(g, ids);
      setTag(g, "id", id);
      objects.recs.push(g);
      let n = 1;
      while (entry(groupDict, `*A${n}`)) n++;
      append(groupDict, [3, `*A${n}`], [350, h]);
    }
  if (react.size)
    for (const r of f.part("ENTITIES").recs) {
      const add = react.get(handleOf(r))?.filter((h) => !r.items.some(([c, v]) => c === 330 && up(v.trim()) === h));
      if (!add?.length) continue;
      const at = r.items.findIndex(([c, v]) => c === 102 && v.trim() === "{ACAD_REACTORS");
      const refs = add.map((h): Pair => [330, h]);
      if (at >= 0) r.items.splice(at + 1, 0, ...refs);
      else r.items.splice(r.items.findIndex(([c]) => c === 5) + 1, 0, [102, "{ACAD_REACTORS"], ...refs, [102, "}"]);
    }

  tidy(f, gone);

  // ------------------------------------------------ the header, and the note that some of this is ours
  const tagged = f.parts.some((p) => p.recs.some((r) => r.items.some(([c, v]) => c === 1001 && up(v.trim()) === "TEMARICAD")));
  if (tagged && !f.row("APPID", "TEMARICAD")) f.addRow("APPID", { type: "APPID", at: -1, items: [[5, newHandle()], [330, handleOf(f.table("APPID")!.head)], [100, "AcDbSymbolTableRecord"], [100, "AcDbRegAppTableRecord"], [2, "TEMARICAD"], [70, "0"]] });
  if (f.version < 1018 && ours) {
    const v = f.variable("$ACADVER")!;
    v[1] = "AC1018"; // 24-bit colours and fades came with 2004
    f.version = 1018;
  }
  const seed = f.variable("$HANDSEED");
  const next = (last + 1).toString(16).toUpperCase();
  if (seed) seed[1] = next;
  else f.parts.find((p) => p.name === "HEADER")?.head.items.push([9, "$HANDSEED"], [5, next]);
  return f.text(eol);
}

/** Take out what belonged to deleted records, and every mention of them. */
function tidy(f: DxfText, gone: Set<string>) {
  gone.delete("");
  if (!gone.size) return;
  const objects = f.part("OBJECTS");
  const ref = (v: string) => gone.has(up(v.trim()));
  // Dictionaries of deleted records, what is in those, and links from dimensions to deleted shapes.
  for (let before = -1; before !== gone.size; ) {
    before = gone.size;
    for (const r of objects.recs) {
      const owner = r.items.find(([c], i) => c === 330 && !inBraces(r, i));
      if ((owner && ref(owner[1])) || (r.type === "DIMASSOC" && r.items.some(([c, v]) => (c === 331 || c === 330) && ref(v)))) gone.add(handleOf(r));
    }
  }
  objects.recs = objects.recs.filter((r) => !gone.has(handleOf(r)));
  for (const r of objects.recs) {
    if (r.type.startsWith("DICTIONARY") || r.type === "ACDBDICTIONARYWDFLT") {
      for (let i = r.items.length - 1; i > 0; i--) if (r.items[i - 1][0] === 3 && (r.items[i][0] === 350 || r.items[i][0] === 360) && ref(r.items[i][1])) r.items.splice(i - 1, 2);
    } else if (r.type === "GROUP") r.items = r.items.filter(([c, v]) => c !== 340 || !ref(v));
    else if (r.type === "SORTENTSTABLE") for (let i = r.items.length - 1; i > 0; i--) if (r.items[i - 1][0] === 331 && r.items[i][0] === 5 && ref(r.items[i - 1][1])) r.items.splice(i - 1, 2);
  }
  for (const p of f.parts)
    for (const r of p.recs) {
      if (!r.items.some(([c, v]) => isPointer(c) && ref(v))) continue;
      if (r.type === "HATCH") {
        // No longer tied to its outline.
        for (const it of r.items) {
          if (it[0] === 71) it[1] = "0";
          else if (it[0] === 97) it[1] = "0";
        }
        const path = r.items.findIndex(([c]) => c === 91);
        r.items = r.items.filter(([c], i) => c !== 330 || i < path);
      }
      if (r.type === "LEADER" && r.items.some(([c, v]) => c === 340 && ref(v))) {
        set(r, 73, "3");
        r.items = r.items.filter(([c, v]) => c !== 340 || !ref(v));
      }
      r.items = r.items.filter(([c, v], i) => !((c === 330 || c === 360) && ref(v) && inBraces(r, i)));
      for (let i = r.items.length - 1; i > 0; i--) if (r.items[i][0] === 102 && r.items[i][1].trim() === "}" && r.items[i - 1][0] === 102) r.items.splice(i - 1, 2);
    }
}

/** Is this value in a {…} list of an application? */
function inBraces(r: Raw, i: number): boolean {
  for (let j = i - 1; j >= 0; j--) if (r.items[j][0] === 102) return r.items[j][1].trim() !== "}";
  return false;
}
