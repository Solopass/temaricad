// The parts of an AutoCAD 2000 or 2004 file that hold no drawing of their own but that other programs look for:
// handles, owners, subclass markers, the fixed tables, and the paper-space sheets with their LAYOUT objects.
// `dxfCodec.ts` writes plain records; `structureDxf` turns them into a complete file.
import { type TextLook, fontFile } from "../kernel/fonts";

type Pair = [number, string];

interface Record0 {
  type: string;
  items: Pair[];
}

export interface DxfSheet {
  /** Tab name, already safe for a DXF. */
  name: string;
  /** Paper size in millimetres. */
  paper: { w: number; h: number };
  viewports: DxfViewport[];
  /** Paper-space entities (the title block), as plain records. */
  body: string[];
  /** TEMARICAD extended data for the LAYOUT object. */
  tags: string[];
}

/** Sizes and points are in drawing units. */
export interface DxfViewport {
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  viewHeight: number;
  locked: boolean;
  /** DXF names of the layers frozen in this window. */
  frozen: string[];
  tags: string[];
}

export interface DxfStructureOptions {
  /** Pictures show an outline. */
  pictureFrames?: boolean;
  sheets: DxfSheet[];
  /** Text styles besides Standard and BOLD. */
  fonts?: Map<string, TextLook>;
  /** The page the model sits on, in millimetres, and its TEMARICAD extended data. */
  page: { paper: { w: number; h: number }; tags: string[] };
  imperial: boolean;
  /** Dimension variables of the Standard dimension style. */
  dimVars: Pair[];
  /** Makes a text safe for the file. */
  safe(text: string): string;
  /** First line of the file, if any. */
  comment: string;
}

/** Layer the windows' frames go on: AutoCAD never plots it. */
const FRAME_LAYER = "DEFPOINTS";

/** Codes every entity shares; they come before its own subclass. */
const COMMON = new Set([8, 6, 62, 370, 420, 48, 60, 67, 410]);

/** Not a DXF code: marks a record of `dxfCodec` with the id of a group it belongs to, outermost first. */
export const GROUP_CODE = "-1";

const TABLE_RECORD: Record<string, string> = {
  LTYPE: "AcDbLinetypeTableRecord",
  LAYER: "AcDbLayerTableRecord",
  APPID: "AcDbRegAppTableRecord",
};

const SUBCLASS: Record<string, string[]> = {
  LINE: ["AcDbLine"],
  CIRCLE: ["AcDbCircle"],
  ARC: ["AcDbCircle"],
  TEXT: ["AcDbText"],
  INSERT: ["AcDbBlockReference"],
  POINT: ["AcDbPoint"],
  LWPOLYLINE: ["AcDbPolyline"],
  ELLIPSE: ["AcDbEllipse"],
  SPLINE: ["AcDbSpline"],
  MTEXT: ["AcDbMText"],
  SOLID: ["AcDbTrace"],
};

function recordsOf(lines: string[]): Record0[] {
  const out: Record0[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i]);
    if (code === 0) out.push({ type: lines[i + 1], items: [] });
    else out[out.length - 1]?.items.push([code, lines[i + 1]]);
  }
  return out;
}

const num = (v: number) => {
  const s = (Number.isFinite(v) ? Math.round(v * 1e8) / 1e8 : 0).toString();
  return s.includes(".") || s.includes("e") ? s : `${s}.0`;
};

/** Smallest box holding every point the records name, or null. */
function extent(recs: Record0[]) {
  let box: { x0: number; y0: number; x1: number; y1: number } | null = null;
  for (const r of recs) {
    if (r.type === "HATCH") continue; // its first point is a placeholder at the origin
    for (let i = 0; i + 1 < r.items.length; i++) {
      const [c, v] = r.items[i];
      if ((c !== 10 && (c !== 11 || r.type === "MTEXT" || r.type === "ELLIPSE")) || // a direction, not a point
        r.items[i + 1][0] !== c + 10) continue;
      const x = Number(v);
      const y = Number(r.items[i + 1][1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      box = box ? { x0: Math.min(box.x0, x), y0: Math.min(box.y0, y), x1: Math.max(box.x1, x), y1: Math.max(box.y1, y) } : { x0: x, y0: y, x1: x, y1: y };
    }
  }
  return box;
}

/** What other programs need to be told of before a file has pictures. */
export const IMAGE_CLASSES: Pair[][] = (
  [
    ["IMAGE", "AcDbRasterImage", 127, 1],
    ["IMAGEDEF", "AcDbRasterImageDef", 0, 0],
    ["IMAGEDEF_REACTOR", "AcDbRasterImageDefReactor", 1, 0],
    ["RASTERVARIABLES", "AcDbRasterVariables", 0, 0],
  ] as const
).map(([type, cls, flags, entity]) => [[1, type], [2, cls], [3, "ISM"], [90, String(flags)], [91, "1"], [280, "0"], [281, String(entity)]]);

/** Complete a file made of plain HEADER, TABLES, BLOCKS and ENTITIES records. */
export function structureDxf(lines: string[], o: DxfStructureOptions): string[] {
  const out: string[] = [];
  const p = (...items: (string | number)[]) => {
    for (let i = 0; i + 1 < items.length; i += 2) out.push(String(items[i]), String(items[i + 1]));
  };
  const put = (items: Pair[]) => {
    for (const [c, v] of items) out.push(String(c), v);
  };
  const pt = (code: number, x: number, y: number, z?: number) => {
    p(code, num(x), code + 10, num(y));
    if (z !== undefined) p(code + 20, num(z));
  };
  const tagged = (tags: string[]) => {
    if (tags.length) p(1001, "TEMARICAD", ...tags.flatMap((t) => [1000, t]));
  };
  let last = 0;
  const handle = () => (++last).toString(16).toUpperCase();

  // Split the plain file into its sections.
  const sections = new Map<string, Record0[]>();
  let header: Pair[] = [];
  let current: Record0[] | null = null;
  for (const r of recordsOf(lines)) {
    if (r.type === "SECTION") {
      const name = r.items[0][1];
      if (name === "HEADER") header = r.items.slice(1);
      sections.set(name, (current = []));
    } else if (r.type === "ENDSEC") current = null;
    else current?.push(r);
  }
  const tableRows = (type: string) => (sections.get("TABLES") ?? []).filter((r) => r.type === type);
  const model = sections.get("ENTITIES") ?? [];
  const blocks: { head: Record0; body: Record0[] }[] = [];
  for (const r of sections.get("BLOCKS") ?? []) {
    if (r.type === "BLOCK") blocks.push({ head: r, body: [] });
    else if (r.type !== "ENDBLK") blocks[blocks.length - 1].body.push(r);
  }

  // Every file has a model space and at least one paper space, even when the drawing has no sheets.
  const sheets: DxfSheet[] = o.sheets.length ? o.sheets : [{ name: "Layout1", paper: o.page.paper, viewports: [], body: [], tags: [] }];
  const spaces = [
    { block: "*Model_Space", sheet: undefined as DxfSheet | undefined, record: handle(), layout: handle(), firstViewport: undefined as string | undefined },
    ...sheets.map((sheet, i) => ({ block: i ? `*Paper_Space${i - 1}` : "*Paper_Space", sheet, record: handle(), layout: handle(), firstViewport: undefined as string | undefined })),
  ];
  const root = handle();
  const groupDict = handle();
  const layoutDict = handle();
  const plotStyleDict = handle();
  const plotStyle = handle();
  const layerHandle = new Map<string, string>();
  const groups = new Map<string, { h: string; members: string[] }>();
  const groupOf = (id: string) => groups.get(id) ?? groups.set(id, { h: handle(), members: [] }).get(id)!;

  // The objects that name picture files: one for each file, and one that ties each placed picture to it.
  const pictures = new Map<string, { h: string; size: Pair[]; ties: { h: string; image: string }[] }>();
  const imageDict = handle();
  const imageVars = handle();
  const placeImage = (items: Pair[], image: string): Pair[] =>
    items.flatMap(([c, v]): Pair[] => {
      if (c !== 340) return [[c, v]];
      let def = pictures.get(v);
      if (!def) pictures.set(v, (def = { h: handle(), size: items.filter(([q]) => q === 13 || q === 23), ties: [] }));
      const tie = { h: handle(), image };
      def.ties.push(tie);
      return [[340, def.h], [360, tie.h]];
    });

  const entities = (recs: Record0[], owner: string, paper: boolean) => {
    for (const all of recs) {
      const h = handle();
      const own = all.items.filter(([c]) => c === Number(GROUP_CODE)).map(([, id]) => groupOf(id));
      const r = own.length ? { type: all.type, items: all.items.filter(([c]) => c !== Number(GROUP_CODE)) } : all;
      for (const q of own) q.members.push(h);
      p(0, r.type, 5, h);
      if (own.length) p(102, "{ACAD_REACTORS", ...own.flatMap((q) => [330, q.h]), 102, "}");
      p(330, owner);
      const markers = SUBCLASS[r.type];
      if (!markers) {
        // HATCH, DIMENSION and IMAGE come with their markers.
        const items = r.type === "IMAGE" ? placeImage(r.items, h) : r.items;
        put(paper ? items.flatMap((q): Pair[] => (q[0] === 100 && q[1] === "AcDbEntity" ? [q, [67, "1"]] : [q])) : items);
        continue;
      }
      p(100, "AcDbEntity");
      if (paper) p(67, 1);
      let n = 0;
      while (n < r.items.length && COMMON.has(r.items[n][0])) n++;
      put(r.items.slice(0, n));
      for (const s of markers) p(100, s);
      const data = r.items.findIndex(([c]) => c === 1001);
      const end = data < 0 ? r.items.length : data;
      for (const [c, v] of r.items.slice(n, end)) {
        if (r.type === "ARC" && c === 50) p(100, "AcDbArc");
        p(c, v);
      }
      if (r.type === "TEXT") p(100, "AcDbText");
      put(r.items.slice(end));
    }
  };

  const viewport = (owner: string, id: number, v: DxfViewport) => {
    const h = handle();
    p(0, "VIEWPORT", 5, h, 330, owner, 100, "AcDbEntity", 67, 1, 8, FRAME_LAYER, 100, "AcDbViewport");
    pt(10, v.x + v.w / 2, v.y + v.h / 2, 0);
    p(40, num(v.w), 41, num(v.h), 68, id, 69, id);
    pt(12, v.cx, v.cy);
    pt(13, 0, 0);
    pt(14, 10, 10);
    pt(15, 10, 10);
    pt(16, 0, 0, 1);
    pt(17, 0, 0, 0);
    p(42, "50.0", 43, "0.0", 44, "0.0", 45, num(v.viewHeight), 50, "0.0", 51, "0.0", 72, 100);
    for (const name of v.frozen) if (layerHandle.has(name)) p(331, layerHandle.get(name)!);
    p(90, 32768 | (v.locked ? 16384 : 0), 1, "", 281, 0, 71, 0, 74, 0);
    pt(110, 0, 0, 0);
    pt(111, 1, 0, 0);
    pt(112, 0, 1, 0);
    p(79, 0, 146, "0.0");
    tagged(v.tags);
    return h;
  };
  /** A paper space's own overall view, its windows and its title block. */
  const paperSpace = (s: (typeof spaces)[number]) => {
    const sheet = s.sheet!;
    if (!o.sheets.length) return;
    const k = o.imperial ? 1 / 25.4 : 1;
    const [w, h] = [sheet.paper.w * k, sheet.paper.h * k];
    s.firstViewport = viewport(s.record, 1, { x: -w * 0.05, y: -h * 0.05, w: w * 1.1, h: h * 1.1, cx: w / 2, cy: h / 2, viewHeight: h * 1.1, locked: false, frozen: [], tags: [] });
    sheet.viewports.forEach((v, i) => viewport(s.record, i + 2, v));
    entities(recordsOf(sheet.body), s.record, true);
  };

  // Header. The next free handle is only known at the end.
  if (o.comment) p(999, o.comment);
  p(0, "SECTION", 2, "HEADER");
  put(header);
  const box = extent(model) ?? { x0: 0, y0: 0, x1: 1, y1: 1 };
  p(9, "$EXTMIN");
  pt(10, box.x0, box.y0, 0);
  p(9, "$EXTMAX");
  pt(10, box.x1, box.y1, 0);
  p(9, "$HANDSEED", 5, "0");
  const seedAt = out.length - 1;
  p(0, "ENDSEC");

  p(0, "SECTION", 2, "CLASSES");
  // The count of objects came with 2004.
  const old = header.some(([, v]) => v === "AC1015");
  for (const [type, cls] of [["ACDBDICTIONARYWDFLT", "AcDbDictionaryWithDefault"], ["ACDBPLACEHOLDER", "AcDbPlaceHolder"], ["LAYOUT", "AcDbLayout"]]) p(0, "CLASS", 1, type, 2, cls, 3, "ObjectDBX Classes", 90, 0, ...(old ? [] : [91, 1]), 280, 0, 281, 0);
  if ([model, ...blocks.map((b) => b.body), ...sheets.map((s) => recordsOf(s.body))].some((recs) => recs.some((r) => r.type === "IMAGE"))) for (const c of IMAGE_CLASSES) p(0, "CLASS", ...c.flat());
  p(0, "ENDSEC");

  // Tables.
  p(0, "SECTION", 2, "TABLES");
  const table = (name: string, count: number, rows: (owner: string) => void) => {
    const h = handle();
    p(0, "TABLE", 2, name, 5, h, 330, 0, 100, "AcDbSymbolTable", 70, count);
    if (name === "DIMSTYLE") p(100, "AcDbDimStyleTable");
    rows(h);
    p(0, "ENDTAB");
  };
  const row = (type: string, owner: string, cls: string, h = handle()) => p(0, type, type === "DIMSTYLE" ? 105 : 5, h, 330, owner, 100, "AcDbSymbolTableRecord", 100, cls);
  const plain = (r: Record0, owner: string) => {
    const h = handle();
    row(r.type, owner, TABLE_RECORD[r.type], h);
    if (r.type === "LAYER") layerHandle.set(r.items.find(([c]) => c === 2)![1], h);
    const data = r.items.findIndex(([c]) => c === 1001);
    const end = data < 0 ? r.items.length : data;
    for (const [c, v] of r.items.slice(0, end)) {
      p(c, v);
      if (r.type === "LTYPE" && c === 49) p(74, 0);
    }
    if (r.type === "LAYER") p(390, plotStyle);
    put(r.items.slice(end));
  };
  table("VPORT", 1, (own) => {
    row("VPORT", own, "AcDbViewportTableRecord");
    const w = Math.max(box.x1 - box.x0, 1e-3) * 1.1;
    const h = Math.max(box.y1 - box.y0, w / 1.6, 1e-3) * 1.1;
    p(2, "*Active", 70, 0);
    pt(10, 0, 0);
    pt(11, 1, 1);
    pt(12, (box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2);
    pt(13, 0, 0);
    pt(14, 10, 10);
    pt(15, 10, 10);
    pt(16, 0, 0, 1);
    pt(17, 0, 0, 0);
    p(40, num(h), 41, "1.6", 42, "50.0", 43, "0.0", 44, "0.0", 50, "0.0", 51, "0.0", 71, 0, 72, 1000, 73, 1, 74, 3, 75, 0, 76, 0, 77, 0, 78, 0);
  });
  const ltypes = tableRows("LTYPE");
  table("LTYPE", ltypes.length + 2, (own) => {
    for (const name of ["ByBlock", "ByLayer"]) {
      row("LTYPE", own, TABLE_RECORD.LTYPE);
      p(2, name, 70, 0, 3, "", 72, 65, 73, 0, 40, "0.0");
    }
    for (const r of ltypes) plain(r, own);
  });
  const layers = tableRows("LAYER");
  const addFrames = o.sheets.length > 0 && !layers.some((r) => r.items.some(([c, v]) => c === 2 && v === FRAME_LAYER));
  table("LAYER", layers.length + (addFrames ? 1 : 0), (own) => {
    for (const r of layers) plain(r, own);
    if (addFrames) {
      row("LAYER", own, TABLE_RECORD.LAYER);
      p(2, FRAME_LAYER, 70, 0, 62, 7, 6, "CONTINUOUS", 290, 0, 390, plotStyle);
      tagged(["role=sheet"]);
    }
  });
  table("STYLE", 2 + (o.fonts?.size ?? 0), (own) => {
    row("STYLE", own, "AcDbTextStyleTableRecord");
    p(2, "Standard", 70, 0, 40, "0.0", 41, "1.0", 50, "0.0", 71, 0, 42, "2.5", 3, "arial.ttf", 4, "");
    row("STYLE", own, "AcDbTextStyleTableRecord");
    p(2, "BOLD", 70, 0, 40, "0.0", 41, "1.0", 50, "0.0", 71, 0, 42, "2.5", 3, "arialbd.ttf", 4, "");
    for (const [name, look] of o.fonts ?? []) {
      row("STYLE", own, "AcDbTextStyleTableRecord");
      p(2, name, 70, 0, 40, "0.0", 41, "1.0", 50, "0.0", 71, 0, 42, "2.5", 3, fontFile(look), 4, "");
      p(1001, "ACAD", 1000, o.safe(look.font ?? "Arial"), 1071, (look.bold ? 0x2000000 : 0) + (look.italic ? 0x1000000 : 0));
    }
  });
  table("VIEW", 0, () => {});
  table("UCS", 0, () => {});
  const apps = tableRows("APPID");
  table("APPID", apps.length + 1, (own) => {
    row("APPID", own, TABLE_RECORD.APPID);
    p(2, "ACAD", 70, 0);
    for (const r of apps) plain(r, own);
  });
  table("DIMSTYLE", 1, (own) => {
    row("DIMSTYLE", own, "AcDbDimStyleTableRecord");
    p(2, "Standard", 70, 0);
    put(o.dimVars);
  });
  const blockRecords = blocks.map((b) => ({ ...b, name: b.head.items.find(([c]) => c === 2)![1], record: handle() }));
  table("BLOCK_RECORD", spaces.length + blocks.length, (own) => {
    for (const s of spaces) {
      row("BLOCK_RECORD", own, "AcDbBlockTableRecord", s.record);
      p(2, s.block, 340, s.layout);
    }
    for (const b of blockRecords) {
      row("BLOCK_RECORD", own, "AcDbBlockTableRecord", b.record);
      p(2, b.name, 340, 0);
    }
  });
  p(0, "ENDSEC");

  // Blocks. The first sheet's contents go with the entities; the others live in their own block.
  p(0, "SECTION", 2, "BLOCKS");
  const block = (record: string, paper: boolean, items: Pair[], body: () => void) => {
    p(0, "BLOCK", 5, handle(), 330, record, 100, "AcDbEntity");
    if (paper) p(67, 1);
    p(8, "0", 100, "AcDbBlockBegin");
    put(items);
    p(1, "");
    body();
    p(0, "ENDBLK", 5, handle(), 330, record, 100, "AcDbEntity");
    if (paper) p(67, 1);
    p(8, "0", 100, "AcDbBlockEnd");
  };
  spaces.forEach((s, i) => {
    block(s.record, i > 0, [[2, s.block], [70, "0"], [10, "0.0"], [20, "0.0"], [30, "0.0"], [3, s.block]], () => {
      if (i > 1) paperSpace(s);
    });
  });
  for (const b of blockRecords) block(b.record, false, b.head.items.filter(([c]) => c !== 8), () => entities(b.body, b.record, false));
  p(0, "ENDSEC");

  p(0, "SECTION", 2, "ENTITIES");
  entities(model, spaces[0].record, false);
  paperSpace(spaces[1]);
  p(0, "ENDSEC");

  // Objects: the dictionaries that lead to one LAYOUT for the model and one for each sheet.
  p(0, "SECTION", 2, "OBJECTS");
  const names = spaces.map((s) => s.sheet?.name ?? "Model");
  p(0, "DICTIONARY", 5, root, 330, 0, 100, "AcDbDictionary", 281, 1, 3, "ACAD_GROUP", 350, groupDict, 3, "ACAD_LAYOUT", 350, layoutDict, 3, "ACAD_PLOTSTYLENAME", 350, plotStyleDict);
  if (pictures.size) p(3, "ACAD_IMAGE_DICT", 350, imageDict, 3, "ACAD_IMAGE_VARS", 350, imageVars);
  p(0, "DICTIONARY", 5, groupDict, 330, root, 100, "AcDbDictionary", 281, 1);
  const grouped = [...groups].map(([id, q]) => ({ id, ...q }));
  grouped.forEach((q, i) => p(3, `*A${i + 1}`, 350, q.h));
  p(0, "DICTIONARY", 5, layoutDict, 330, root, 100, "AcDbDictionary", 281, 1);
  spaces.forEach((s, i) => p(3, names[i], 350, s.layout));
  for (const q of grouped) {
    p(0, "GROUP", 5, q.h, 330, groupDict, 100, "AcDbGroup", 300, "", 70, 1, 71, 1);
    for (const m of q.members) p(340, m);
    tagged([`id=${o.safe(q.id)}`]);
  }
  p(0, "ACDBDICTIONARYWDFLT", 5, plotStyleDict, 330, root, 100, "AcDbDictionary", 281, 1, 3, "Normal", 350, plotStyle, 100, "AcDbDictionaryWithDefault", 340, plotStyle);
  p(0, "ACDBPLACEHOLDER", 5, plotStyle, 330, plotStyleDict);
  spaces.forEach((s, i) => {
    const paper = s.sheet?.paper ?? o.page.paper;
    const k = o.imperial ? 1 / 25.4 : 1;
    p(0, "LAYOUT", 5, s.layout, 330, layoutDict, 100, "AcDbPlotSettings", 1, "", 2, "none_device", 4, `${paper.w.toFixed(2)}_x_${paper.h.toFixed(2)}_MM`, 6, "");
    for (const c of [40, 41, 42, 43]) p(c, "0.0");
    p(44, num(paper.w), 45, num(paper.h));
    for (const c of [46, 47, 48, 49, 140, 141]) p(c, "0.0");
    // 1:1 on the sheet, plotted as laid out. 72: paper units, 74: what to plot (5 = the layout).
    p(142, "1.0", 143, "1.0", 70, i ? 688 : 1712, 72, o.imperial ? 0 : 1, 73, 0, 74, i ? 5 : 1, 7, "", 75, 16, 147, "1.0", 148, "0.0", 149, "0.0");
    p(100, "AcDbLayout", 1, names[i], 70, 1, 71, i);
    pt(10, 0, 0);
    pt(11, paper.w * k, paper.h * k);
    pt(12, 0, 0, 0);
    pt(14, 0, 0, 0);
    pt(15, paper.w * k, paper.h * k, 0);
    p(146, "0.0");
    pt(13, 0, 0, 0);
    pt(16, 1, 0, 0);
    pt(17, 0, 1, 0);
    p(76, 0, 330, s.record);
    if (s.firstViewport) p(331, s.firstViewport);
    tagged(s.sheet ? s.sheet.tags : o.page.tags);
  });
  if (pictures.size) {
    p(0, "DICTIONARY", 5, imageDict, 330, root, 100, "AcDbDictionary", 281, 1);
    [...pictures.values()].forEach((d, i) => p(3, `Picture ${i + 1}`, 350, d.h));
    p(0, "RASTERVARIABLES", 5, imageVars, 330, root, 100, "AcDbRasterVariables", 90, 0, 70, o.pictureFrames ? 1 : 0, 71, 1, 72, 0);
    for (const [file, d] of pictures) {
      p(0, "IMAGEDEF", 5, d.h, 102, "{ACAD_REACTORS", 330, imageDict, ...d.ties.flatMap((t) => [330, t.h]), 102, "}", 330, imageDict, 100, "AcDbRasterImageDef", 90, 0, 1, file);
      const [w, h] = d.size.map(([, v]) => v);
      p(10, w, 20, h, 11, "1.0", 21, "1.0", 280, 1, 281, 0);
      for (const t of d.ties) p(0, "IMAGEDEF_REACTOR", 5, t.h, 330, t.image, 100, "AcDbRasterImageDefReactor", 90, 2, 330, t.image);
    }
  }
  p(0, "ENDSEC", 0, "EOF");
  out[seedAt] = handle();
  return out;
}
