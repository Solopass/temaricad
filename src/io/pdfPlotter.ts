// Vector PDF plot: the display list on sheets of paper at a plot scale, tiled
// across several pages when the drawing is bigger than one sheet.
import { type Paint, grayOf, tint } from "../kernel/materials";
import { asTransform, multiply } from "../kernel/transform";
import type { Vec2 } from "../kernel/vec";
import { MIN_TILE, digits, tileSize } from "./svgPaint";
import type { BBox } from "../kernel/types";
import type { DisplayList, Mark, PaperSize } from "./plot";
import { type PdfImage, pdfImage } from "./pdfImage";
import { type PdfPage, type PdfPattern, type PdfResources, type PdfTile, buildPdf, n, pdfString } from "./pdfWriter";
import { type PlotStyle, colorFor, penFor } from "./svgExporter";
import { pdfFace } from "../kernel/fonts";
import { LINE_HEIGHT, textLines, textWidth } from "../kernel/textMetrics";
import type { TitleMark } from "../state/titleBlock";

const PT = 72 / 25.4; // points per mm
/** Refuse plots that would need more sheets than this. */
export const MAX_SHEETS = 100;

export interface PdfOptions extends PlotStyle {
  /** Pack the drawing (what every saved PDF gets); left out, the file stays readable text. */
  compress?: boolean;
  paper: PaperSize;
  landscape: boolean;
  /** Fit the drawing on one sheet (overrides `scale`). */
  fit?: boolean;
  title?: string;
  /** The drawing's own page in model mm: it plots as it stands there, not in the middle of the paper. */
  page?: BBox;
  /** Title block in paper millimetres, drawn in the corner of every sheet. */
  titleBlock?: TitleMark;
}

export interface PdfResult {
  pdf: string;
  pages: number;
  /** The scale actually used (model mm per paper mm). */
  scale: number;
}

export interface SheetLayout {
  scale: number;
  cols: number;
  rows: number;
  sheetW: number;
  sheetH: number;
  areaW: number;
  areaH: number;
  margin: number;
}

/** Sheet arrangement from the drawing's extent alone (cheap: no geometry). */
export function sheetLayout(b: BBox, o: PdfOptions): SheetLayout {
  const margin = o.margin ?? 10;
  const sheetW = o.landscape ? o.paper.h : o.paper.w;
  const sheetH = o.landscape ? o.paper.w : o.paper.h;
  const areaW = sheetW - 2 * margin;
  const areaH = sheetH - 2 * margin - 6; // room for a sheet label
  const dw = Math.max(b.maxX - b.minX, 1e-6);
  const dh = Math.max(b.maxY - b.minY, 1e-6);
  const scale = o.fit ? Math.max(dw / areaW, dh / areaH) : o.scale;
  if (!(scale > 0) || !Number.isFinite(scale) || !(areaW > 0) || !(areaH > 0)) {
    throw new Error("Invalid plot settings: the scale must be positive and the margins must leave room on the sheet.");
  }
  if (o.page && !o.fit) return { scale, cols: 1, rows: 1, sheetW, sheetH, areaW: sheetW, areaH: sheetH, margin: 0 };
  const cols = Math.max(1, Math.ceil(dw / scale / areaW - 1e-9));
  const rows = Math.max(1, Math.ceil(dh / scale / areaH - 1e-9));
  return { scale, cols, rows, sheetW, sheetH, areaW, areaH, margin };
}

function rgb(hex: string): [number, number, number] {
  if (typeof hex !== "string") return [0, 0, 0];
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [0, 0, 0];
  const h = m[1];
  const v = h.length === 3 ? h.split("").map((c) => parseInt(c + c, 16)) : [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return v.map((x) => (Number.isFinite(x) ? x / 255 : 0)) as [number, number, number];
}

/** Materials and fades as PDF patterns. The shapes of a material are stored once per colour. */
class PdfPaints {
  private readonly patterns = new Map<string, PdfPattern>();
  private readonly tiles = new Map<string, PdfTile>();
  constructor(private readonly gray = false) {}

  plain(color: string): string {
    return this.gray ? grayOf(color) : color;
  }

  /** Fonts by their names in the file. */
  private readonly fonts = new Map([["Helvetica", "F1"], ["Helvetica-Bold", "F2"]]);
  font(base: string): string {
    let name = this.fonts.get(base);
    if (!name) this.fonts.set(base, (name = `F${this.fonts.size + 1}`));
    return name;
  }

  resources() {
    return { fonts: this.fonts, patterns: [...this.patterns.values()], tiles: [...this.tiles.values()], images: [...this.images.values()].flatMap((i) => i ?? []), clear: this.clear };
  }

  private readonly images = new Map<string, { name: string; image: PdfImage } | null>();
  private readonly clear = new Map<string, number>();
  /** The name of a picture, stored once however often it is placed. Null when it can't be read. */
  image(href: string): string | null {
    let have = this.images.get(href);
    if (have === undefined) {
      const image = pdfImage(href);
      this.images.set(href, (have = image && { name: `I${this.images.size}`, image }));
    }
    return have?.name ?? null;
  }
  /** The name of a see-through level. */
  opacity(v: number): string {
    const name = `G${Math.round(v * 100)}`;
    this.clear.set(name, v);
    return name;
  }

  private add(dict: string, tile?: string): string {
    const key = `${tile}|${dict}`;
    let p = this.patterns.get(key);
    if (!p) this.patterns.set(key, (p = { name: `P${this.patterns.size}`, dict, ...(tile ? { tile } : {}) }));
    return p.name;
  }

  /** The pattern to paint with, or null when the plain colour is enough. `to` maps drawing points to page points. */
  name(p: Paint, to: (p: Vec2) => Vec2): string | null {
    const parts = (c: string) => rgb(this.plain(c)).map(n).join(" ");
    if (p.t === "fade") {
      const [a, b] = [to(p.from), to(p.to)];
      const [c0, c1] = p.colors.map(parts);
      return this.add(`/PatternType 2 /Shading << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [${n(a.x)} ${n(a.y)} ${n(b.x)} ${n(b.y)}] /Extend [true true] /Function << /FunctionType 2 /Domain [0 1] /C0 [${c0}] /C1 [${c1}] /N 1 >> >>`);
    }
    const T = multiply(asTransform(to), p.map);
    if (tileSize(p, T) < MIN_TILE * PT) return null;
    const m = p.material;
    const tile = `${m.id}${p.color}`;
    if (!this.tiles.has(tile)) {
      const ops = m.shapes().map((s) => {
        const path = s.pts.map((q, i) => `${q.x.toFixed(1)} ${q.y.toFixed(1)} ${i ? "l" : "m"}`).join(" ");
        const c = parts(tint(p.color, s.shade));
        return s.width ? `${c} RG ${n(s.width)} w ${path} S` : `${c} rg ${path} h f`;
      });
      this.tiles.set(tile, { name: tile, w: m.w, h: m.h, ops });
    }
    return this.add(`/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 ${m.w} ${m.h}] /XStep ${m.w} /YStep ${m.h} /Matrix [${[T.a, T.b, T.c, T.d, T.e, T.f].map(digits).join(" ")}]`, tile);
  }
}

/** A mark's extent in model mm (text approximated by its width/height). */
function markBox(m: Mark): BBox {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const grow = (x: number, y: number) => {
    if (x < b.minX) b.minX = x;
    if (y < b.minY) b.minY = y;
    if (x > b.maxX) b.maxX = x;
    if (y > b.maxY) b.maxY = y;
  };
  if (m.t === "stroke") for (const p of m.pts) grow(p.x, p.y);
  else if (m.t === "fill" || m.t === "image") for (const r of m.rings) for (const p of r) grow(p.x, p.y);
  else if (m.t === "dot") grow(m.p.x, m.p.y);
  else {
    const w = Math.max(textWidth(m.str, m.height, m.look) * (m.widthFactor ?? 1), textLines(m.str).length * LINE_HEIGHT * m.height) + m.height;
    grow(m.pos.x - w, m.pos.y - w);
    grow(m.pos.x + w, m.pos.y + w);
  }
  return b;
}

export function plotPdf(dl: DisplayList, o: PdfOptions): PdfResult {
  const b = dl.bbox ?? { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  const L = sheetLayout(b, o);
  const { scale, cols, rows, sheetW, sheetH, areaW, areaH, margin } = L;
  const total = cols * rows;
  if (total > MAX_SHEETS) throw new Error(`This would need ${total} sheets. Choose a smaller scale, a bigger sheet, or Fit to one sheet.`);
  const paperW = (b.maxX - b.minX) / scale;
  const paperH = (b.maxY - b.minY) / scale;
  const page = o.fit ? undefined : o.page;
  /** Room for the sheet label. */
  const foot = page ? 0 : 6;
  const boxes = dl.marks.map(markBox);

  const pages: PdfPage[] = [];
  const paints = new PdfPaints(o.monochrome);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      // Paper coordinates of this tile's lower-left corner (paper y up, from the drawing's bottom).
      const tx = c * areaW;
      const ty = (rows - 1 - r) * areaH;
      // Centre a single-sheet plot on the page.
      const offX = total === 1 ? (page ? (b.minX - page.minX) / scale : (areaW - paperW) / 2) : 0;
      const offY = total === 1 ? (page ? (b.minY - page.minY) / scale : (areaH - paperH) / 2) : 0;
      const X = (x: number) => (margin + offX + (x - b.minX) / scale - tx) * PT;
      const Y = (y: number) => (margin + foot + offY + (y - b.minY) / scale - ty) * PT;
      // This tile in model coordinates, for skipping marks that can't appear on it.
      const tile = { minX: b.minX + tx * scale, maxX: b.minX + (tx + areaW) * scale, minY: b.minY + ty * scale, maxY: b.minY + (ty + areaH) * scale };
      const ops: string[] = [];
      ops.push("q", `${n(margin * PT)} ${n((margin + foot) * PT)} ${n(areaW * PT)} ${n(areaH * PT)} re W n`, "1 J 1 j");
      dl.marks.forEach((m, i) => {
        const mb = boxes[i];
        if (total > 1 && (mb.maxX < tile.minX || mb.minX > tile.maxX || mb.maxY < tile.minY || mb.minY > tile.maxY)) return;
        ops.push(...markOps(m, X, Y, scale, o, paints));
      });
      ops.push("Q");
      if (total > 1 || (o.title && !page)) {
        const label = `${o.title ?? "Drawing"}${total > 1 ? `  —  sheet ${r * cols + c + 1} of ${total} (row ${r + 1}, column ${c + 1})` : ""}`;
        ops.push("0 g", `BT /F1 7 Tf ${n(margin * PT)} ${n(margin * PT)} Td ${pdfString(label)} Tj ET`);
      }
      if (o.titleBlock) ops.push(...titleBlockOps(o.titleBlock, sheetW, o.monochrome));
      pages.push({ width: sheetW * PT, height: sheetH * PT, ops: withoutRepeats(ops) });
    }
  return { pdf: buildPdf(pages, { title: o.title, compress: o.compress, ...paints.resources() }), pages: total, scale };
}

/** A sheet to plot: `dl` is already in paper millimetres (a layout, with each viewport clipped). */
export interface PaperSheet {
  dl: DisplayList;
  paper: { w: number; h: number };
  titleBlock?: TitleMark;
}

/** One PDF page for each sheet, the size of its paper. The title block sits in the corner. */
export function plotSheets(sheets: PaperSheet[], o: Omit<PdfOptions, "titleBlock">): PdfResult {
  const X = (x: number) => x * PT;
  const Y = (y: number) => y * PT;
  const paints = new PdfPaints(o.monochrome);
  const pages = sheets.map(({ dl, paper, titleBlock }): PdfPage => {
    const ops = ["q", "1 J 1 j"];
    for (const m of dl.marks) ops.push(...markOps(m, X, Y, 1, o, paints));
    ops.push("Q");
    ops.push(`${n(0.4 * PT)} w 0 G 0 0 ${n(paper.w * PT)} ${n(paper.h * PT)} re S`);
    if (titleBlock) ops.push(...titleBlockOps(titleBlock, paper.w, o.monochrome));
    return { width: paper.w * PT, height: paper.h * PT, ops: withoutRepeats(ops) };
  });
  return { pdf: buildPdf(pages, { title: o.title, compress: o.compress, ...paints.resources() }), pages: pages.length, scale: 1 };
}
export const plotPaper = (dl: DisplayList, paper: { w: number; h: number }, { titleBlock, ...o }: PdfOptions): PdfResult => plotSheets([{ dl, paper, ...(titleBlock ? { titleBlock } : {}) }], o);

/** The marks as they go on top of a page: `page` is what of the model shows on it, at `scale`. Points from its lower left corner. */
export function plotOver(dl: DisplayList, page: BBox, scale: number, o: PlotStyle): { ops: string[]; look: PdfResources } {
  const paints = new PdfPaints(o.monochrome);
  const X = (x: number) => ((x - page.minX) / scale) * PT;
  const Y = (y: number) => ((y - page.minY) / scale) * PT;
  const ops = ["1 J 1 j"];
  for (const m of dl.marks) {
    const b = markBox(m);
    if (b.maxX >= page.minX && b.minX <= page.maxX && b.maxY >= page.minY && b.minY <= page.maxY) ops.push(...markOps(m, X, Y, scale, o, paints));
  }
  return { ops: withoutRepeats(ops), look: paints.resources() };
}

/** Title block in the lower-right of the paper, in the same arrangement as the sheet. */
function titleBlockOps(block: TitleMark, sheetW: number, gray = false): string[] {
  const ox = (sheetW - block.w - 8) * PT;
  const oy = 8 * PT;
  const X = (x: number) => ox + x * PT;
  const Y = (y: number) => oy + y * PT;
  // 0.4 mm, like the SVG sheet border and title block (the page is in points).
  const ops = ["0 G", "0 g", `${n(0.4 * PT)} w`];
  for (const [a, b] of block.lines) ops.push(`${n(X(a.x))} ${n(Y(a.y))} m ${n(X(b.x))} ${n(Y(b.y))} l S`);
  for (const t of block.texts) {
    const size = t.h * PT;
    const w = textWidth(t.str, size, !!t.bold);
    const shift = t.align === "center" ? -w / 2 : 0;
    ops.push(`${rgb(gray ? "#000000" : (t.color ?? "#000000")).map(n).join(" ")} rg BT /${t.bold ? "F2" : "F1"} ${n(size)} Tf 1 0 0 1 ${n(X(t.pos.x))} ${n(Y(t.pos.y))} Tm ${n(shift)} 0 Td ${pdfString(t.str)} Tj ET`);
  }
  return ops;
}

/** Places of dots, to 0.004 mm. */
const dot = (v: number) => n(Math.round(v * 100) / 100);

/** Leaves out colours and pens that are already set: a dotted area has thousands in one colour. */
function withoutRepeats(ops: string[]): string[] {
  let fill = "";
  let pen = "";
  return ops.filter((op) => {
    if (op === "q" || op === "Q" || op.endsWith(" scn") || / [gGw]$/.test(op)) fill = pen = "";
    else if (op.endsWith(" rg")) return op !== fill && !!(fill = op);
    else if (op.endsWith(" d")) return op !== pen && !!(pen = op);
    return true;
  });
}

function markOps(m: Mark, X: (x: number) => number, Y: (y: number) => number, scale: number, o: PlotStyle, paints: PdfPaints): string[] {
  switch (m.t) {
    case "stroke": {
      if (m.pts.length < 2) return [];
      const [r, g, bl] = rgb(colorFor(m.color, o));
      const path = m.pts.map((p, i) => `${n(X(p.x))} ${n(Y(p.y))} ${i ? "l" : "m"}`).join(" ");
      const dash = m.dash ? `[${m.dash.map((d) => n(d * PT)).join(" ")}] 0 d` : "[] 0 d";
      return [`${n(r)} ${n(g)} ${n(bl)} RG ${n(penFor(m, o) * PT)} w ${dash}`, `${path}${m.closed ? " h" : ""} S`];
    }
    case "fill": {
      const [r, g, bl] = rgb(m.paint ? paints.plain(m.color) : m.blank ? m.color : colorFor(m.color, o));
      const path = m.rings.map((ring) => ring.map((p, i) => `${n(X(p.x))} ${n(Y(p.y))} ${i ? "l" : "m"}`).join(" ") + " h").join(" ");
      const look = m.paint && paints.name(m.paint, (p) => ({ x: X(p.x), y: Y(p.y) }));
      // A material goes over its plain colour, so nothing shows through where tiles meet.
      return [...(look && m.paint?.t === "fade" ? [] : [`${n(r)} ${n(g)} ${n(bl)} rg`, `${path} f*`]), ...(look ? [`/Pattern cs /${look} scn`, `${path} f*`] : [])];
    }
    case "image": {
      const name = paints.image(m.href);
      const [q, u, v] = m.at.map((p) => ({ x: X(p.x), y: Y(p.y) }));
      const path = m.rings.map((ring) => ring.map((p, i) => `${n(X(p.x))} ${n(Y(p.y))} ${i ? "l" : "m"}`).join(" ") + " h").join(" ");
      if (!name) return ["0.5 G", `${path} S`]; // damaged: where it belongs
      return ["q", `${path} W* n`, ...(m.opacity < 1 ? [`/${paints.opacity(m.opacity)} gs`] : []), `${[u.x - q.x, u.y - q.y, v.x - q.x, v.y - q.y, q.x, q.y].map(n).join(" ")} cm /${name} Do`, "Q"];
    }
    case "dot": {
      const [r, g, bl] = rgb(colorFor(m.color, o));
      const d = m.r * 2 * PT;
      return [`${n(r)} ${n(g)} ${n(bl)} rg`, `${dot(X(m.p.x) - d / 2)} ${dot(Y(m.p.y) - d / 2)} ${dot(d)} ${dot(d)} re f`];
    }
    case "text": {
      const size = (m.height / scale) * PT;
      if (size < 0.5) return [];
      const [r, g, bl] = rgb(colorFor(m.color, o));
      const c = Math.cos(m.angle);
      const s = Math.sin(m.angle);
      const step = LINE_HEIGHT * m.height;
      const face = pdfFace(m.look ?? {});
      const wf = (m.widthFactor ?? 1) * face.squeeze; // stretches the text matrix's x axis, and the alignment shift with it
      const ops = m.clip ? ["q", `${n(X(m.clip[0]))} ${n(Y(m.clip[1]))} ${n(X(m.clip[0] + m.clip[2]) - X(m.clip[0]))} ${n(Y(m.clip[1] + m.clip[3]) - Y(m.clip[1]))} re W n`, `${n(r)} ${n(g)} ${n(bl)} rg`] : [`${n(r)} ${n(g)} ${n(bl)} rg`];
      textLines(m.str).forEach((line, i) => {
        const w = textWidth(line, size, m.look) / face.squeeze; // the shift is stretched too
        const shift = m.align === "left" ? 0 : m.align === "center" ? -w / 2 : -w;
        const px = m.pos.x + s * step * i;
        const py = m.pos.y - c * step * i;
        ops.push(`BT /${paints.font(face.name)} ${n(size * face.grow)} Tf ${n(c * wf)} ${n(s * wf)} ${n(-s)} ${n(c)} ${n(X(px))} ${n(Y(py))} Tm ${n(shift)} 0 Td ${pdfString(line)} Tj ET`);
      });
      if (m.clip) ops.push("Q");
      return ops;
    }
  }
}
