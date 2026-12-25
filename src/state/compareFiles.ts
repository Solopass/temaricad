// Two whole files next to each other: which pages belong together, and the new version with its changes marked.
import { type DisplayList, type Mark, PAPER_SIZES } from "../io/plot";
import { plotOver, plotSheets } from "../io/pdfPlotter";
import { openPage } from "../io/pdfStamp";
import { pdfBytes } from "../io/pdfWriter";
import { type ComparedDrawing, type ComparedPage, type ComparedView, changeMarks, comparePages, matchPages } from "./compareVersions";
import { Session, newId } from "../api/session";
import { decodeDxf, importDxf } from "../io/dxfCodec";
import { parseDocument } from "../io/nativeJson";
import type { CadDocument, UnitSystem } from "../kernel/types";
import type { Patch } from "./ops";
import type { ListedChange } from "./compareVersions";
import type { OpenPdf } from "./pdfFile";
import { marksOf } from "./revisionMarks";
import { latestRevision, markRevision, nextRevision, outlineAround, startRevision, today } from "./revisions";

export interface ComparedPages {
  /** From 1. Null: there is no such page in this version. */
  old: number | null;
  now: number | null;
  view: ComparedPage | null;
}
export interface FilesOptions {
  /** Only these pages, old and new. Without them all pages are paired by their words. */
  pages?: [number, number][];
  scale?: number;
  /** Before each pair: how many are done, and of how many. False stops. */
  on?(done: number, all: number): boolean | void;
}

export async function pairPages(old: OpenPdf, now: OpenPdf): Promise<[number | null, number | null][]> {
  if (old.pages === 1 && now.pages === 1) return [[1, 1]];
  const words = async (f: OpenPdf) => {
    const out: string[][] = [];
    for (let n = 1; n <= f.pages; n++) out.push((await f.sheet(n)).sheet.texts.map((t) => t.text));
    return out;
  };
  return matchPages(await words(old), await words(now)).map(([a, b]) => [a === null ? null : a + 1, b === null ? null : b + 1]);
}

export async function comparePair(old: OpenPdf, now: OpenPdf, [a, b]: [number, number], scale?: number): Promise<ComparedPage> {
  for (const [f, n, which] of [[old, a, "old"], [now, b, "new"]] as const) if (!Number.isInteger(n) || n < 1 || n > f.pages) throw new Error(`The ${which} PDF has ${f.pages === 1 ? "only one page" : `only ${f.pages} pages`}, so there is no page ${n}.`);
  const page = async (f: OpenPdf, n: number) => ({ ...(await f.sheet(n)), pixels: (k: number) => f.pixels(n, k) });
  return comparePages(await page(old, a), await page(now, b), { name: `Page ${b}`, ...(scale ? { scale } : {}) });
}

export async function compareFiles(old: OpenPdf, now: OpenPdf, o: FilesOptions = {}): Promise<ComparedPages[]> {
  const pairs = o.pages ?? (await pairPages(old, now));
  const out: ComparedPages[] = [];
  for (const [a, b] of pairs) {
    if (o.on?.(out.length, pairs.length) === false) break;
    out.push({ old: a, now: b, view: a !== null && b !== null ? await comparePair(old, now, [a, b], o.scale) : null });
  }
  return out;
}

export interface DrawingFile {
  name: string;
  bytes: Uint8Array;
}
/** Reads two drawings, DXF or .tcad. A DXF that doesn't say its units is taken to have those of the other version. */
export function readDrawings(old: DrawingFile | CadDocument, now: DrawingFile | CadDocument, units?: UnitSystem): { old: CadDocument; now: CadDocument; notes: string[] } {
  const notes: string[] = [];
  const read = (f: DrawingFile | CadDocument, which: string, as?: UnitSystem) => {
    if (!("bytes" in f)) return { doc: f, sure: true, notes: [] as string[] };
    if (/\.dwg$/i.test(f.name)) throw new Error(`"${f.name}" is a DWG. Convert it to DXF first.`);
    const dxf = /\.dxf$/i.test(f.name) ? importDxf(decodeDxf(f.bytes), as ? { units: as } : {}) : null;
    const r = dxf ?? parseDocument(new TextDecoder().decode(f.bytes));
    return { doc: r.doc, sure: dxf?.unitsDetected ?? true, notes: r.warnings.map((w) => `${which} version: ${w}`) };
  };
  let [a, b] = [read(old, "Old", units), read(now, "New", units)];
  if (!units && a.sure !== b.sure) [a, b] = a.sure ? [a, read(now, "New", a.doc.units)] : [read(old, "Old", b.doc.units), b];
  notes.push(...a.notes, ...b.notes);
  return { old: a.doc, now: b.doc, notes };
}

/** Clouds with the number of a revision around every change in the model, as one step to undo. A revision that has no marks yet is used, or else a new one starts. */
export function cloudChanges(doc: CadDocument, changes: ListedChange[], what: string): { patch: Patch; no: string; clouds: number } {
  const s = new Session();
  s.load(doc);
  const last = latestRevision(doc);
  const no = last && !marksOf(doc).some((m) => m.no === last.no) ? last.no : nextRevision(doc);
  if (no !== last?.no) s.commit(startRevision(s.doc, { no, date: today(), text: what }, newId));
  let clouds = 0;
  for (const c of changes) {
    if (!c.box) continue;
    s.commit(markRevision(s.doc, s.index, no, { outline: outlineAround(s.doc, c.box) }, newId).patch);
    clouds++;
  }
  return { patch: { label: "Clouds around Changes", ops: s.state.undoStack.flatMap((p) => p.ops) }, no, clouds };
}

const scaled = (m: Mark, k: number): Mark => {
  const to = (p: { x: number; y: number }) => ({ x: p.x * k, y: p.y * k });
  return m.t === "stroke" ? { ...m, pts: m.pts.map(to) } : m.t === "text" ? { ...m, pos: to(m.pos), height: m.height * k } : m;
};
const MM = 25.4 / 72;

/** The new PDF as it is, with what is gone in red, what is new in green, and numbered clouds. Throws a PdfProblem. */
export function markedPdf(bytes: Uint8Array, pages: ComparedPages[]): { pdf: Uint8Array; notes: string[] } {
  let pdf = bytes;
  let signed = false;
  for (const { now, view } of pages) {
    if (!view?.changes.length || now === null) continue;
    const page = openPage(pdf, now);
    signed ||= page.signed;
    const marks = changeMarks(view).map((m) => scaled(m, MM));
    const { ops, look } = plotOver({ marks, bbox: null }, { minX: 0, minY: 0, maxX: page.width * MM, maxY: page.height * MM }, 1, { scale: 1 });
    pdf = page.add(ops, look);
  }
  return { pdf, notes: signed ? ["The PDF has a digital signature. PDF programs will say that the copy was changed after signing."] : [] };
}

/** Pale, so that the changes stand out. */
export const pale = (l: DisplayList): Mark[] => l.marks.flatMap((m): Mark[] => (m.t === "stroke" || m.t === "text" || m.t === "dot" ? [{ ...m, color: "#9a9a9a" }] : m.t === "fill" ? [{ t: "fill", rings: m.rings, color: m.blank ? "#ffffff" : "#e4e4e4" }] : [m]));

/** A view of a drawing on a large sheet of paper, the new version pale and its changes on top. */
export function viewOnPaper(v: ComparedView, now: DisplayList): { marks: Mark[]; paper: { w: number; h: number } } {
  const [w, h] = [Math.max(1e-6, v.box.maxX - v.box.minX), Math.max(1e-6, v.box.maxY - v.box.minY)];
  // 36" x 24", or upright.
  const paper = h > w ? { w: 609.6, h: 914.4 } : { w: 914.4, h: 609.6 };
  const k = Math.min((paper.w - 50) / w, (paper.h - 50) / h);
  const to = (p: { x: number; y: number }) => ({ x: paper.w / 2 + (p.x - (v.box.minX + v.box.maxX) / 2) * k, y: paper.h / 2 + (p.y - (v.box.minY + v.box.maxY) / 2) * k });
  const placed = [...pale(now), ...changeMarks(v)].map((m): Mark => {
    switch (m.t) {
      case "stroke":
        return { ...m, pts: m.pts.map(to) };
      case "fill":
        return { ...m, rings: m.rings.map((r) => r.map(to)) };
      case "image":
        return { ...m, at: [to(m.at[0]), to(m.at[1]), to(m.at[2])], rings: m.rings.map((r) => r.map(to)) };
      case "dot":
        return { ...m, p: to(m.p) };
      case "text":
        return { ...m, pos: to(m.pos), height: m.height * k };
    }
  });
  return { marks: placed, paper };
}

/** A PDF with a page for each view that has changes with a place. */
export function markedDrawing(r: ComparedDrawing, title: string): Uint8Array {
  const some = r.views.flatMap((v, i) => (i === 0 || v.changes.length ? [{ v, i }] : []));
  const sheets = some.map(({ v, i }) => {
    const { marks, paper } = viewOnPaper(v, r.now[i]);
    return { dl: { marks, bbox: null }, paper };
  });
  return pdfBytes(plotSheets(sheets, { title: `${title}, changes marked`, paper: PAPER_SIZES[0], landscape: true, scale: 1 }).pdf);
}
