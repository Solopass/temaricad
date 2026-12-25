// One page of a PDF as a picture to trace over. The app and the command line both use this; each gives pdf.js its own files and canvas.
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { MAX_IMAGE } from "../kernel/underlay";
import { type PackedLines, packLines } from "../kernel/underlayLines";
import { type Ops, pageLines } from "./pdfLines";
import { PRINT_SCALES } from "../state/scales";

/** PDF points are 1/72 inch. */
const MM_PER_POINT = 25.4 / 72;
/** Sharp enough to read small print on a full sheet, and still quick to draw and small to save. */
const DPI = 300;
const LONGEST = 6000;
/** Characters of a PNG above which the page is a scan or photo, which JPEG packs better. */
const BIG = 6_000_000;

export interface PdfPicture {
  image: string;
  w: number;
  h: number;
  /** Mm of paper per pixel. */
  paper: number;
  /** The scales written on the page, model mm per paper mm. */
  scales: number[];
  /** What to snap to. A scan has none. */
  lines?: PackedLines;
}
export interface PageCanvas {
  width: number;
  height: number;
  toDataURL(type: string, quality?: number): string;
}

export const isPdf = (bytes: Uint8Array): boolean => new TextDecoder("latin1").decode(bytes.subarray(0, 1024)).includes("%PDF-");

/** A page as pixels, to compare it with another. `k`: pixels per point. */
export interface PagePixels {
  w: number;
  h: number;
  k: number;
  /** Red, green, blue and a fourth, for each pixel from the top left. */
  rgba: Uint8ClampedArray;
}
/** Draws page `n` at `k` pixels per point. */
export async function pageAsPixels(pdf: PDFDocumentProxy, n: number, k: number, make: (w: number, h: number) => PageCanvas): Promise<PagePixels> {
  const page = await pdf.getPage(n);
  const viewport = page.getViewport({ scale: k });
  const [w, h] = [Math.max(1, Math.ceil(viewport.width - 1e-6)), Math.max(1, Math.ceil(viewport.height - 1e-6))];
  const canvas = make(w, h) as HTMLCanvasElement;
  try {
    await page.render({ canvas, viewport, background: "#fff" }).promise;
    return { w, h, k, rgba: canvas.getContext("2d")!.getImageData(0, 0, w, h).data };
  } finally {
    canvas.width = canvas.height = 0;
    page.cleanup();
  }
}

/** What to say when pdf.js can't open a file. */
export function pdfProblem(e: unknown): string {
  if ((e as Error)?.name === "PasswordException") return "That PDF is locked with a password. Save a copy without one first.";
  if ((e as Error)?.name === "InvalidPDFException") return "That PDF could not be read. It may be damaged.";
  return `That PDF could not be opened: ${(e as Error)?.message || "unknown reason"}`;
}

/** The pixels a page gets. The scale is the same both ways and exact, so sizes stay true; a leftover part of a pixel is white paper. */
export function pagePixels(width: number, height: number): { k: number; w: number; h: number; paper: number } {
  const long = Math.max(width, height);
  const k = Math.min(LONGEST, Math.max(1, Math.round((long * DPI) / 72))) / long;
  const px = (v: number) => Math.max(1, Math.ceil(v * k - 1e-6));
  return { k, w: px(width), h: px(height), paper: MM_PER_POINT / k };
}

const inches = (s: string): number =>
  s.trim().split(/[\s-]+/).reduce((sum, part) => {
    const [a, b] = part.split("/").map(Number);
    return sum + (b === undefined ? a : a / b);
  }, 0);

/** The usual scales that a page's text names, such as 1/4" = 1'-0" or SCALE 1:100. A bare 1:12 is a slope more often than a scale. */
export function scalesIn(text: string): number[] {
  const t = text.replace(/[\u201c\u201d\u2033]|''/g, '"').replace(/[\u2018\u2019\u2032]/g, "'").replace(/\u2044/g, "/").replace(/[\u2013\u2014]/g, "-");
  const found = new Set<number>();
  for (const m of t.matchAll(/(?<![\d/.'-])((?:\d+[\s-]+)?\d+\/\d+|\d+)\s*"\s*=\s*(\d+)\s*'(?:\s*-?\s*(\d+)\s*")?/g)) found.add((Number(m[2]) * 12 + Number(m[3] ?? 0)) / inches(m[1]));
  for (const m of t.matchAll(/(?<!\bnot\s+)\bscale\b[^\d.]{0,30}1\s*:\s*(\d+)(?![\d.:])/gi)) found.add(Number(m[1]));
  return PRINT_SCALES.map(([, k]) => k).filter((k) => [...found].some((f) => Math.abs(f - k) < 1e-6 * k));
}

async function textOf(page: PDFPageProxy): Promise<string> {
  try {
    const { items } = await page.getTextContent();
    return items.map((i) => ("str" in i ? i.str + (i.hasEOL ? "\n" : "") : "")).join("");
  } catch {
    return ""; // the page can still be traced
  }
}

export const scalesOn = async (page: PDFPageProxy): Promise<number[]> => scalesIn(await textOf(page));

/** Draws page `n` (from 1). `OPS` is the table of pdf.js; `make` gives an empty canvas of that size. */
export async function pageAsPicture(pdf: PDFDocumentProxy, n: number, OPS: Ops, make: (w: number, h: number) => PageCanvas): Promise<PdfPicture> {
  const page = await pdf.getPage(n);
  const full = page.getViewport({ scale: 1 });
  const { k, w, h, paper } = pagePixels(full.width, full.height);
  const canvas = make(w, h);
  try {
    await page.render({ canvas: canvas as HTMLCanvasElement, viewport: page.getViewport({ scale: k }), background: "#fff" }).promise;
    let image = canvas.toDataURL("image/png");
    for (const q of [0.88, 0.7, 0.5]) {
      if (image.length <= (q === 0.88 ? BIG : MAX_IMAGE)) break;
      image = canvas.toDataURL("image/jpeg", q);
    }
    if (image.length > MAX_IMAGE || !image.startsWith("data:image/")) throw new Error("That page is too large to put behind the drawing.");
    const lines = packLines(await pageLines(pdf, page, OPS, k, w, h));
    return { image, w, h, paper, scales: await scalesOn(page), ...(lines ? { lines } : {}) };
  } finally {
    canvas.width = canvas.height = 0; // gives the memory back at once
    page.cleanup();
  }
}
