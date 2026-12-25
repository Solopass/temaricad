// The drawing on top of the PDF page that lies behind it: the same place, the same scale, as lines. The drawing keeps only a
// picture of the page, so whoever calls this brings the PDF; here it is checked to be the right one.
import { buildDisplayList } from "../io/plot";
import { pagePixels } from "../io/pdfPage";
import { plotOver } from "../io/pdfPlotter";
import { PdfProblem } from "../io/pdfRead";
import { openPage, pdfPrint } from "../io/pdfStamp";
import { type PrimContext, entityBBox } from "../kernel/prims";
import type { CadDocument, CircleEntity } from "../kernel/types";
import { type PdfSource, printedAt, underlayBox } from "../kernel/underlay";
import { type CoveredWord, type MovedNumber, coveredWords } from "./coveredWords";
import { HOLE_TAG } from "./panelHoles";
import { READ_TAG } from "./panelsFromPdf";
import { withScaleLines } from "./scaleLines";

/** Why there is no PDF to draw on, or null. */
export function noPdfBehind(doc: CadDocument): string | null {
  if (!doc.underlay) return "There is no PDF behind this drawing. Put one there first.";
  return doc.underlay.paper ? null : "What lies behind this drawing is a picture, not a page of a PDF.";
}

/** What to remember of a PDF, to find it again and to know it. */
export const pdfSource = (bytes: Uint8Array, name: string, path: string | null, page: number): PdfSource => ({ name, ...(path ? { path } : {}), page, bytes: bytes.length, print: pdfPrint(bytes) });
export const isSamePdf = (bytes: Uint8Array, source: PdfSource): boolean => bytes.length === source.bytes && pdfPrint(bytes) === source.print;

export interface OntoPdf {
  pdf: Uint8Array;
  page: number;
  /** Objects on the page, and those that lie beside it. */
  drawn: number;
  outside: number;
  /** Panel numbers of the page that moved aside for new holes, and words that a new hole lies on. */
  moved: MovedNumber[];
  covered: CoveredWord[];
  notes: string[];
}

/** Throws a PdfProblem with what is wrong. `page` is for drawings that don't remember which page it was; `read` adds what was read from the page too; `keepLabels` leaves panel numbers where they are, also under new holes. */
export function drawingOntoPdf(all: CadDocument, ctx: PrimContext, bytes: Uint8Array, o: { page?: number; monochrome?: boolean; read?: boolean; keepLabels?: boolean } = {}): OntoPdf {
  const none = noPdfBehind(all);
  if (none) throw new PdfProblem(none);
  // What was read from the page is on it already, and drawn a second time it would only blur.
  const read = o.read ? 0 : all.entities.filter((e) => e.tags?.includes(READ_TAG)).length;
  const doc = read ? { ...all, entities: all.entities.filter((e) => !e.tags?.includes(READ_TAG)) } : all;
  const u = doc.underlay!;
  const number = u.pdf?.page ?? o.page;
  const page = openPage(bytes, number ?? 1);
  if (number === undefined && page.pages > 1) throw new PdfProblem(`That PDF has ${page.pages} pages, and the drawing doesn't know which one is behind it. Choose the PDF and its page again under View ▸ Picture or PDF Behind Drawing (it keeps its place), or say which with page.`);
  const { w, h, paper } = pagePixels(page.width, page.height);
  if (w !== u.w || h !== u.h || Math.abs(paper - u.paper!) > 1e-6 * paper) throw new PdfProblem(`Page ${number ?? 1} of that PDF has another size than the page behind the drawing, so the drawing would land in the wrong place.`);

  const scale = printedAt(u)!;
  // The picture is a whole number of pixels high and starts at the top, so the page's lower edge is a little above that of the picture.
  const box = underlayBox(u);
  const mm = (points: number) => ((points * 25.4) / 72) * scale;
  const shows = { minX: box.minX, minY: box.maxY - mm(page.height), maxX: box.minX + mm(page.width), maxY: box.maxY };
  const off = new Set(doc.layers.filter((l) => !l.visible || l.frozen || l.plot === false).map((l) => l.id));
  let [drawn, outside] = [0, 0];
  for (const e of doc.entities) {
    const b = e.kind !== "guide" && !e.bufferOf && !off.has(e.layerId) && entityBBox(e, ctx);
    if (!b) continue;
    if (b.maxX < shows.minX || b.minX > shows.maxX || b.maxY < shows.minY || b.minY > shows.maxY) outside++;
    else drawn++;
  }
  if (!drawn) throw new PdfProblem(outside ? "Nothing you drew lies on the page of the PDF." : read ? "Everything in the drawing was read from this PDF, so there is nothing new to put on it." : "The drawing has nothing visible to put on the PDF.");
  const list = buildDisplayList(withScaleLines(doc, { scale }), ctx, Math.max(1e-4, 0.02 * scale));
  // At true size a rivet hole is too small to see on a sheet, so the sheet draws dots, and new holes get the same ones.
  let dots = 0;
  const holes: { c: CircleEntity; r: number }[] = [];
  for (const e of doc.entities) {
    if (e.kind !== "circle" || !e.tags?.includes(HOLE_TAG) || off.has(e.layerId)) continue;
    const r = Math.max(e.r, ((u.dots ?? 0) / 2) * scale);
    holes.push({ c: e, r });
    if (r === e.r) continue;
    dots++;
    const ring = Array.from({ length: 24 }, (_, i) => ({ x: e.center.x + r * Math.cos((i * Math.PI) / 12), y: e.center.y + r * Math.sin((i * Math.PI) / 12) }));
    list.marks.push({ t: "fill", rings: [ring], color: e.style?.color ?? doc.layers.find((l) => l.id === e.layerId)?.color ?? "#000000" });
  }
  // With what was read drawn again, a number that moved would be there twice.
  const { moves, moved, covered } = coveredWords(all, ctx, page, holes, { x: shows.minX, y: shows.minY }, mm(1), !!(o.keepLabels || o.read));
  const { ops, look } = plotOver(list, shows, scale, { scale, monochrome: o.monochrome });
  const notes = [
    ...(outside ? [`${outside === 1 ? "1 object lies" : `${outside} objects lie`} beside the page and ${outside === 1 ? "is" : "are"} left out.`] : []),
    ...(read ? [`${read === 1 ? "1 object" : `${read} objects`} read from this PDF ${read === 1 ? "is" : "are"} left out, because the page shows ${read === 1 ? "it" : "them"} already. If you moved or changed any of them, that is not on the copy.`] : []),
    ...(dots ? [`${dots === 1 ? "The new hole is" : `The ${dots} new holes are`} marked with dots as wide as those the sheet has, because at true size they could not be seen.`] : []),
    ...(moved.length ? [`${moved.length === 1 ? "The panel number" : "The panel numbers"} ${listed(moved.map((m) => m.panel))} stood where a new hole goes. On the copy ${moved.length === 1 ? "it stands" : "they stand"} a little further on, on the same panel.`] : []),
    ...(covered.length ? [`New holes lie on ${covered.length === 1 ? "a word" : "words"} of the PDF that ${covered.length === 1 ? "was" : "were"} left in place: ${listed(covered.map(named))}. Check that ${covered.length === 1 ? "it" : "they"} can still be read.`] : []),
    ...(page.signed ? ["The PDF has a digital signature. PDF programs will say that the copy was changed after signing."] : []),
  ];
  return { pdf: page.add(ops, look, moves), page: number ?? 1, drawn, outside, moved, covered, notes };
}

const listed = (all: string[]) => (all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all.at(-1)}` : all[0]);
const named = ({ text, panel }: CoveredWord) => {
  if (text && text === panel) return `the number ${text}`;
  return `${text ? `"${text}"` : "a word"}${panel ? ` on ${panel}` : ""}`;
};

/** Whether a file about to be replaced is the PDF that `made` was made from: that one must stay as it is. */
export const isOriginalOf = (file: Uint8Array, made: Uint8Array): boolean => file.length > 0 && file.length < made.length && file.every((v, i) => v === made[i]);
export const KEEP_ORIGINAL = "That is the original PDF, which stays as it is. Choose another name for the copy.";
