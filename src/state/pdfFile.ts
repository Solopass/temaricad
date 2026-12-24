// Opening a PDF in the app window. pdf.js is only loaded when a PDF is chosen; its fonts and tables are served by tools/pdfFiles.ts.
import { type PdfPicture, pageAsPicture, pdfProblem } from "../io/pdfPage";

export interface OpenPdf {
  pages: number;
  read(page: number): Promise<PdfPicture>;
  close(): void;
}

export async function openPdf(data: Uint8Array): Promise<OpenPdf> {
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
      close: () => void task.destroy().finally(close),
    };
  } catch (e) {
    close();
    throw new Error(pdfProblem(e));
  }
}
