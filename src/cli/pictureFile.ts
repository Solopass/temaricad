// underlay.set and import.dxf take pictures as data URLs. On the command line (and over MCP) each may also be a file name.
// For underlay.set that file may be a PDF: one page of it is drawn as a picture.
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { isPdf } from "../io/pdfPage";
import { imageSize } from "../kernel/underlay";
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
  return { image, paper, page: undefined, ...(lines ? { lines } : {}), ...(!sized && scales.length === 1 ? { printed: scales[0] } : {}) };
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
