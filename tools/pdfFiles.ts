// The files pdf.js reads while it opens a PDF (fonts that PDFs leave out, tables for Asian text, decoders for scans), served as pdfjs/<name>.
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Plugin } from "vite";

const root = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
const files = new Map(
  ["cmaps", "standard_fonts", "wasm"].flatMap((dir) =>
    readdirSync(join(root, dir))
      .filter((name) => dir !== "wasm" || name.endsWith("_nowasm_fallback.js") || /^LICENSE_.*(JBIG2|OPENJPEG)$/.test(name))
      .map((name) => [name === "LICENSE" ? `LICENSE_${dir}` : name, join(root, dir, name)] as const),
  ),
);

export function pdfFiles(): Plugin {
  return {
    name: "temaricad-pdf-files",
    configureServer(server) {
      server.middlewares.use("/pdfjs", (req, res, next) => {
        const file = files.get((req.url ?? "").split("?")[0].slice(1));
        if (!file) return next();
        res.setHeader("Content-Type", file.endsWith(".js") ? "text/javascript" : "application/octet-stream");
        res.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const [name, file] of files) this.emitFile({ type: "asset", fileName: `pdfjs/${name}`, source: readFileSync(file) });
    },
  };
}
