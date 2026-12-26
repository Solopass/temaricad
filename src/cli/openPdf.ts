// Opening a PDF without a window, for the programs of their own that `tcad compare`, `tcad cutlist` and `tcad firstcheck` start.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { type PageCanvas, pageAsPicture, pageAsPixels, pdfProblem, scalesOn } from "../io/pdfPage";
import { readSheet } from "../io/pdfSheet";
import type { OpenPdf } from "../state/pdfFile";
import { pdfFolders } from "./pdfPage";

export async function openHere(path: string): Promise<OpenPdf> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { createCanvas } = await import("@napi-rs/canvas");
  const make = (w: number, h: number) => createCanvas(w, h) as unknown as PageCanvas;
  try {
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(path)), ...pdfFolders(), verbosity: 0 }).promise;
    return {
      pages: pdf.numPages,
      read: (n) => pageAsPicture(pdf, n, pdfjs.OPS, make),
      pixels: (n, k) => pageAsPixels(pdf, n, k, make),
      sheet: async (n, most) => ({ sheet: await readSheet(pdf, n, pdfjs.OPS, most), scales: await scalesOn(await pdf.getPage(n)) }),
      close: () => void pdf.cleanup(),
    };
  } catch (e) {
    throw new Error(`"${basename(path)}": ${pdfProblem(e)}`);
  }
}
