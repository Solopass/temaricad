// Ready-made drawings. New still starts a blank architectural sheet; these are
// the other ways to begin, so a metric sheet or a room does not have to be
// built from an empty page.
import type { CadDocument, Entity, SymbolDef, WallEntity } from "../kernel/types";
import { ensureSymbolOps } from "./symbols";
import { newDocument } from "./useDocumentStore";

export interface DrawingTemplate {
  id: string;
  label: string;
  /** One line in the template list. */
  blurb: string;
  fileName: string;
  create(): CadDocument;
}

const FT = 304.8;
const IN = 25.4;

const wall = (id: string, ax: number, ay: number, bx: number, by: number, openings?: WallEntity["openings"]): WallEntity => ({
  id,
  layerId: "layer-1",
  kind: "wall",
  a: { x: ax, y: ay },
  b: { x: bx, y: by },
  thickness: 6 * IN,
  justify: "center",
  ...(openings ? { openings } : {}),
});

/** A4, millimetres, ISO, drawn at 1:100. */
function metricSheet(): CadDocument {
  const doc = newDocument();
  doc.units = "mm";
  doc.standard = "ISO";
  doc.layers = [{ ...doc.layers[0], name: "1:100", scale: 100 }];
  doc.sheet = { paperId: "a4", landscape: true, pagesX: 1, pagesY: 1 };
  doc.titleBlock = { title: "", drawnBy: "", date: "", scale: "1:100", sheetNo: "1" };
  return doc;
}

/** A 12 by 10 foot room with a 3-foot door in the middle of the south wall. */
function oneRoom(): CadDocument {
  const doc = newDocument();
  const w = 12 * FT;
  const d = 10 * FT;
  const doorAt = w / 2;
  const walls: Entity[] = [
    wall("south", 0, 0, w, 0, [{ id: "door", at: doorAt, width: 36 * IN, symbolId: "builtin:door-single" }]),
    wall("east", w, 0, w, d),
    wall("north", w, d, 0, d),
    wall("west", 0, d, 0, 0),
  ];
  doc.entities = walls;
  doc.symbols = [...doc.symbols, ...ensureSymbolOps(doc, "builtin:door-single").map((o) => (o as { after: SymbolDef }).after)];
  doc.titleBlock = { title: "One room", drawnBy: "", date: "", scale: "", sheetNo: "1" };
  return doc;
}

export const TEMPLATES: DrawingTemplate[] = [
  {
    id: "architectural",
    label: "Architectural sheet",
    blurb: "Letter, landscape, 1/4\" = 1'-0\". The same drawing New starts.",
    fileName: "Untitled.tcad",
    create: () => newDocument(),
  },
  {
    id: "metric",
    label: "Metric sheet",
    blurb: "A4, landscape, millimetres, ISO, drawn at 1:100.",
    fileName: "Untitled.tcad",
    create: metricSheet,
  },
  {
    id: "room",
    label: "One-room plan",
    blurb: "A 12 by 10 foot room with a door, on an architectural sheet.",
    fileName: "One room.tcad",
    create: oneRoom,
  },
];

export function templateById(id: string): DrawingTemplate | undefined {
  return TEMPLATES.find((t) => t.id === id);
}
