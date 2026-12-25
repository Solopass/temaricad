// underlay.set and import.dxf take pictures as data URLs. On the command line (and over MCP) each may also be a file name.
// For underlay.set that file may be a PDF: one page of it is drawn as a picture.
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { isPdf } from "../io/pdfPage";
import { type PdfSource, imageSize } from "../kernel/underlay";
import { pdfSource } from "../state/ontoPdf";
import { readPdfPage } from "./pdfPage";

const MAX_BYTES = 15_000_000;
const MAX_PDF = 200_000_000;

/** The same arguments with the picture read from its file. Throws with what is wrong. */
export function withPicture(command: string, args: Record<string, unknown>, cwd = process.cwd()): Record<string, unknown> {
  if (command === "underlay.set") return typeof args.image === "string" ? { ...args, ...readUnderlayFile(args.image, args, cwd) } : args;
  if (command === "import.dxf" && args.pictures && typeof args.pictures === "object")
    return { ...args, pictures: Object.fromEntries(Object.entries(args.pictures).map(([name, at]) => [name, typeof at === "string" ? readImage(at, cwd) : at])) };
  return args;
}

/**
 * underlay.export takes the original PDF as base64. Here it may be a file name, and left out it is looked for where the
 * drawing says it was, and beside the drawing. Throws when it is gone.
 */
export function withOriginal(args: Record<string, unknown>, source: Partial<PdfSource> | undefined, drawing: string | null, cwd = process.cwd()): Record<string, unknown> {
  let path: string | undefined;
  if (typeof args.pdf === "string") path = find(args.pdf, cwd);
  else if (args.pdf !== undefined || !source?.name) return args;
  else {
    const places = [...(source.path ? [source.path] : []), ...(drawing ? [resolve(cwd, dirname(drawing), source.name)] : [])];
    path = places.find((p) => existsSync(p) && statSync(p).isFile());
    if (!path) throw new Error(`The PDF behind the drawing, "${source.name}", is not where it was. Say where it is with pdf.`);
  }
  if (statSync(path).size > MAX_PDF) throw new Error(`"${basename(path)}" is larger than 200 MB.`);
  return { ...args, pdf: readFileSync(path).toString("base64") };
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
