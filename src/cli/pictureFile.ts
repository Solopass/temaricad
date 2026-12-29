// underlay.set and import.dxf take pictures as data URLs. On the command line (and over MCP) each may also be a file name.
// For underlay.set that file may be a PDF: one page of it is drawn as a picture. For cutlist.* it says which PDF is meant.
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { isPdf } from "../io/pdfPage";
import { type PdfSource, imageSize } from "../kernel/underlay";
import { fixesOf } from "../kernel/cutFixes";
import type { PrimContext } from "../kernel/prims";
import type { CadDocument } from "../kernel/types";
import type { CutList } from "../state/cutList";
import { type CutPageSize, numbersOn, originOf } from "../state/cutPanels";
import { isSamePdf, pdfSource } from "../state/ontoPdf";
import { cutListCommand } from "./cutList";
import { readPdfPage, readPdfSheet } from "./pdfPage";

const MAX_BYTES = 15_000_000;
const MAX_PDF = 200_000_000;

/** The same arguments with the picture read from its file. Throws with what is wrong. */
export function withPicture(command: string, args: Record<string, unknown>, cwd = process.cwd()): Record<string, unknown> {
  if (command === "underlay.set") return typeof args.image === "string" ? { ...args, ...readUnderlayFile(args.image, args, cwd) } : args;
  if (command === "import.dxf" && args.pictures && typeof args.pictures === "object")
    return { ...args, pictures: Object.fromEntries(Object.entries(args.pictures).map(([name, at]) => [name, typeof at === "string" ? readImage(at, cwd) : at])) };
  if (command.startsWith("cutlist.") && command !== "cutlist.draw" && typeof args.pdf === "string") {
    // Only which PDF it is counts. One that isn't here can still be known to the drawing by its name.
    const path = resolve(cwd, args.pdf);
    if (!existsSync(path) || !statSync(path).isFile()) return args;
    if (!isPdf(startOf(path))) throw new Error(`"${basename(path)}" is not a PDF.`);
    const { page: _p, ...pdf } = pdfSource(new Uint8Array(readFileSync(path)), basename(path), path, 1);
    return { ...args, pdf };
  }
  return args;
}

/**
 * underlay.export takes the original PDF as base64. Here it may be a file name, and left out it is looked for where the
 * drawing says it was, and beside the drawing. Throws when it is gone.
 */
export function withOriginal(args: Record<string, unknown>, source: Partial<PdfSource> | undefined, drawing: string | null, cwd = process.cwd()): Record<string, unknown> {
  let path: string;
  if (typeof args.pdf === "string") path = find(args.pdf, cwd);
  else if (args.pdf !== undefined || !source?.name) return args;
  else path = findOriginal(source, drawing, cwd);
  if (statSync(path).size > MAX_PDF) throw new Error(`"${basename(path)}" is larger than 200 MB.`);
  return { ...args, pdf: readFileSync(path).toString("base64") };
}

/**
 * panels.read takes what a page shows, not a file. Here pdf may be a file name; left out, it is the PDF behind the drawing.
 * When nothing lies behind the drawing yet, the page is put there too.
 */
export function withSheet(args: Record<string, unknown>, behind: { pdf?: Partial<PdfSource> } | null | undefined, drawing: string | null, cwd = process.cwd()): Record<string, unknown> {
  if (args.sheet !== undefined) return args;
  let path: string;
  let page = args.page as number | undefined;
  if (page !== undefined && !(Number.isInteger(page) && page >= 1)) throw new Error('"page" must be a whole number from 1.');
  const bytesOf = (p: string) => new Uint8Array(readFileSync(p));
  // The open window doesn't tell the fingerprint of its PDF, only its name and page.
  const same = (p: string, pdf: Partial<PdfSource>) => (pdf.print === undefined ? basename(p) === pdf.name : isSamePdf(bytesOf(p), pdf as PdfSource));
  if (args.pdf === undefined) {
    if (!behind?.pdf?.name) throw new Error("Say which PDF to read with pdf.");
    path = findOriginal(behind.pdf, drawing, cwd);
    if (!same(path, behind.pdf)) throw new Error(`"${behind.pdf.name}" was changed since it was put behind the drawing. Put it there again first.`);
    if (page !== undefined && page !== behind.pdf.page) throw new Error(`Page ${behind.pdf.page} is the one behind the drawing.`);
    page = behind.pdf.page;
  } else path = find(String(args.pdf), cwd);
  if (!isPdf(startOf(path))) throw new Error(`"${basename(path)}" is not a PDF.`);
  if (statSync(path).size > MAX_PDF) throw new Error(`"${basename(path)}" is larger than 200 MB.`);
  if (behind?.pdf && args.pdf !== undefined && (!same(path, behind.pdf) || (page ?? 1) !== behind.pdf.page)) throw new Error(`Another PDF or page lies behind this drawing: page ${behind.pdf.page} of "${behind.pdf.name}". Use a new drawing for each page, or take the other one away with underlay.remove.`);
  if (behind && !behind.pdf) throw new Error("A picture lies behind this drawing, or a PDF that it doesn't remember. Take it away with underlay.remove, or use a new drawing.");
  const { sheet, scales } = readPdfSheet(path, page);
  const { pdf: _p, page: _n, ...rest } = args;
  if (behind) return { ...rest, sheet, scales, pdf: undefined, page: undefined };
  const { image, paper, lines } = readPdfPage(path, page);
  return { ...rest, sheet, scales, picture: { image, paper, ...(lines ? { lines } : {}), pdf: pdfSource(bytesOf(path), basename(path), path, page ?? 1) }, pdf: undefined, page: undefined };
}

/** pdf.import takes what a page shows too. Nothing is put behind the drawing; a page that lies there is drawn over. */
export function withImport(args: Record<string, unknown>, behind: { pdf?: Partial<PdfSource> } | null | undefined, drawing: string | null, cwd = process.cwd()): Record<string, unknown> {
  if (args.sheet !== undefined) return args;
  let page = args.page as number | undefined;
  if (page !== undefined && !(Number.isInteger(page) && page >= 1)) throw new Error('"page" must be a whole number from 1.');
  if (args.pdf === undefined && !behind?.pdf?.name) throw new Error("Say which PDF to import with pdf.");
  const path = args.pdf === undefined ? findOriginal(behind!.pdf!, drawing, cwd) : find(String(args.pdf), cwd);
  if (!isPdf(startOf(path))) throw new Error(`"${basename(path)}" is not a PDF.`);
  if (statSync(path).size > MAX_PDF) throw new Error(`"${basename(path)}" is larger than 200 MB.`);
  if (args.pdf === undefined) page ??= behind!.pdf!.page;
  const under = behind?.pdf;
  const same = !!under && (under.print === undefined ? basename(path) === under.name : isSamePdf(new Uint8Array(readFileSync(path)), under as PdfSource)) && (page ?? 1) === under.page;
  const { sheet, scales } = readPdfSheet(path, page, true);
  const { pdf: _p, page: _n, ...rest } = args;
  return { ...rest, sheet, scales, ...(same ? { under: true } : {}) };
}

/**
 * cutlist.draw takes a list that was counted, not a file. Here pdf is a file name, and color says what to count. The
 * drawing's own corrections and numbers count too. A single page is put behind an empty drawing as well.
 */
export function withCutList(args: Record<string, unknown>, { doc, index }: { doc: CadDocument; index: { ctx?: PrimContext } }, drawing: string | null, cwd = process.cwd(), behind = true): Record<string, unknown> {
  if (args.list !== undefined) return args;
  const kept = doc.cutFixes?.length === 1 ? doc.cutFixes[0].pdf : undefined;
  const drawn = doc.entities.flatMap((e) => originOf(e) ?? []);
  const source = doc.underlay?.pdf ?? kept ?? (drawn.every((d) => d.print === drawn[0].print) ? drawn[0]?.pdf : undefined);
  if (args.pdf === undefined && !source) throw new Error("Say which PDF to count with pdf.");
  const path = args.pdf === undefined ? findOriginal(source!, drawing, cwd) : find(String(args.pdf), cwd);
  if (!isPdf(startOf(path))) throw new Error(`"${basename(path)}" is not a PDF.`);
  if (statSync(path).size > MAX_PDF) throw new Error(`"${basename(path)}" is larger than 200 MB.`);
  const { color: named, pages, scale, skip, keep, prefix, pdf: _p, ...rest } = args;
  // Panels that are drawn again are of the color that they were.
  const colors = [...new Set(drawn.map((d) => d.color))];
  const color = named === undefined && args.replace === true && colors.length === 1 ? colors[0] : named;
  if (typeof color !== "string" || !color.trim() || /^all$/i.test(color.trim())) throw new Error('Say which type and color to draw with color. "tcad cutlist sheet.pdf" names them.');
  const words = (v: unknown) => (Array.isArray(v) ? v.map(String) : String(v).split(/[\s,;]+/).filter(Boolean));
  const numbers = pages === undefined ? undefined : words(pages).map(Number);
  if (numbers && !(numbers.length && numbers.every((k) => Number.isInteger(k) && k >= 1))) throw new Error('"pages" must be page numbers, like 2,4.');
  if (scale !== undefined && !(typeof scale === "number" && scale > 0)) throw new Error('"scale" must be a number above zero, like 64.');
  const bytes = new Uint8Array(readFileSync(path));
  const { page: _n, ...pdf } = pdfSource(bytes, basename(path), path, 1);
  const fixes = fixesOf(doc.cutFixes, pdf);
  const known = [...new Set(drawn.flatMap((d) => (d.print === pdf.print ? [d.color] : [])))];
  const made = cutListCommand({ pdf: path, color, raw: true, ...(numbers ? { pages: numbers } : {}), ...(scale ? { scale } : {}), ...(skip === undefined ? {} : { skip: words(skip) }), ...(keep === undefined ? {} : { keep: words(keep) }), ...(prefix === undefined ? {} : { prefix: String(prefix) }), ...(fixes ? { fixes } : {}), numbers: known.map((c) => ({ color: c, list: numbersOn(doc, pdf.print, c, index.ctx) })) }) as { list: CutList; color: string; sheets: CutPageSize[] };
  const on = [...new Set(made.list.pieces.filter((p) => !p.out).map((p) => p.page))];
  const picture = behind && !doc.underlay && on.length === 1 ? readPdfPage(path, on[0]) : null;
  return { ...rest, ...made, pdf, ...(picture ? { picture: { image: picture.image, paper: picture.paper, ...(picture.lines ? { lines: picture.lines } : {}), pdf: { ...pdf, page: on[0] } } } : {}) };
}

/** The same for draw.foldedPanel, which takes one panel of the list by its number. Only when a PDF or a color is named. */
export function withListedPanel(args: Record<string, unknown>, session: Parameters<typeof withCutList>[1], drawing: string | null, cwd = process.cwd()): Record<string, unknown> {
  if (args.pdf === undefined && args.color === undefined) return args;
  if (args.width !== undefined || args.height !== undefined) throw new Error("Give the size of the panel, or the PDF and color of a cut list that it is in, not both.");
  const { sheets: _s, ...rest } = withCutList(args, session, drawing, cwd, false);
  return rest;
}

function findOriginal(source: Partial<PdfSource>, drawing: string | null, cwd: string): string {
  const places = [...(source.path ? [source.path] : []), ...(drawing ? [resolve(cwd, dirname(drawing), source.name!)] : [])];
  const path = places.find((p) => existsSync(p) && statSync(p).isFile());
  if (!path) throw new Error(`The PDF behind the drawing, "${source.name}", is not where it was. Say where it is with pdf.`);
  return path;
}

function find(file: string, cwd: string): string {
  const path = resolve(cwd, file);
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`There is no file "${file}".`);
  return path;
}

function startOf(path: string): Uint8Array {
  const f = openSync(path, "r");
  try {
    const bytes = new Uint8Array(1024);
    return bytes.subarray(0, readSync(f, bytes));
  } finally {
    closeSync(f);
  }
}

function readUnderlayFile(file: string, args: Record<string, unknown>, cwd: string): Record<string, unknown> {
  if (file.startsWith("data:")) return { image: file };
  const path = find(file, cwd);
  if (!isPdf(startOf(path))) return { image: readImage(file, cwd) };
  if (statSync(path).size > MAX_PDF) throw new Error(`"${file}" is larger than 200 MB.`);
  const { page } = args;
  if (page !== undefined && !(Number.isInteger(page) && (page as number) >= 1)) throw new Error('"page" must be a whole number from 1.');
  const { image, paper, scales, lines } = readPdfPage(path, page as number | undefined);
  // The scale the page itself names is used unless a size is given.
  const sized = ["printed", "width", "scale"].some((k) => args[k] !== undefined);
  const pdf = pdfSource(new Uint8Array(readFileSync(path)), basename(path), path, (page as number | undefined) ?? 1);
  return { image, paper, pdf, page: undefined, ...(lines ? { lines } : {}), ...(!sized && scales.length === 1 ? { printed: scales[0] } : {}) };
}

function readImage(file: string, cwd: string): string {
  if (file.startsWith("data:")) return file;
  const path = find(file, cwd);
  if (statSync(path).size > MAX_BYTES) throw new Error(`"${file}" is larger than 15 MB.`);
  const bytes = readFileSync(path);
  const image = `data:image/${bytes[0] === 0xff ? "jpeg" : "png"};base64,${bytes.toString("base64")}`;
  if (!imageSize(image)) throw new Error(`"${file}" is not a PNG or JPEG picture.`);
  return image;
}
