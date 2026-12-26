// Opening a PDF in the app window. pdf.js is only loaded when a PDF is chosen; its fonts and tables are served by tools/pdfFiles.ts.
import { type PagePixels, type PdfPicture, pageAsPicture, pageAsPixels, pdfProblem, scalesOn } from "../io/pdfPage";
import { readSheet } from "../io/pdfSheet";
import type { SheetPage } from "../kernel/sheetPage";

export interface OpenPdf {
  pages: number;
  read(page: number): Promise<PdfPicture>;
  /** The page as shapes and texts, and the scales written on it. */
  sheet(page: number, most?: number): Promise<{ sheet: SheetPage; scales: number[] }>;
  /** The page drawn at so many pixels per point. */
  pixels(page: number, k: number): Promise<PagePixels>;
  close(): void;
}

/** Opens a PDF. Tests, which have no window, put their own way in its place. */
export const pdfOpener = { open: inWindow };
export const openPdf = (data: Uint8Array): Promise<OpenPdf> => pdfOpener.open(data);

async function inWindow(data: Uint8Array): Promise<OpenPdf> {
  const [pdfjs, { default: PdfWorker }] = await Promise.all([import("pdfjs-dist/legacy/build/pdf.mjs"), import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker")]);
  const port = new PdfWorker();
  const worker = pdfjs.PDFWorker.create({ port });
  const files = new URL("pdfjs/", document.baseURI).href;
  const close = () => {
    worker.destroy();
    port.terminate();
  };
  // The app's security policy lets no WebAssembly run: pdf.js then uses its plain versions.
  const task = pdfjs.getDocument({ data, worker, useWasm: false, wasmUrl: files, cMapUrl: files, cMapPacked: true, standardFontDataUrl: files, verbosity: 0 });
  try {
    const pdf = await task.promise;
    return {
      pages: pdf.numPages,
      read: (n) => pageAsPicture(pdf, n, pdfjs.OPS, (width, height) => Object.assign(document.createElement("canvas"), { width, height })),
      pixels: (n, k) => pageAsPixels(pdf, n, k, (width, height) => Object.assign(document.createElement("canvas"), { width, height })),
      sheet: async (n, most) => ({ sheet: await readSheet(pdf, n, pdfjs.OPS, most), scales: await scalesOn(await pdf.getPage(n)) }),
      close: () => void task.destroy().finally(close),
    };
  } catch (e) {
    close();
    throw new Error(pdfProblem(e));
  }
}
