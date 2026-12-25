// SVG to PNG with resvg. Node only: the web app never imports this, so it never bundles the native module.
import { createRequire } from "node:module";
import { CommandError } from "./registry";

const nodeRequire = createRequire(import.meta.url);

export interface PngResult {
  format: "png";
  width: number;
  height: number;
  bytes: number;
  base64: string;
}

/** Validate a `width` argument (pixels, default 1600). */
export function pngWidth(v: unknown): number {
  const w = v === undefined ? 1600 : Number(v);
  if (!Number.isInteger(w) || w < 16 || w > 8000) throw new CommandError("bad_args", '"width" must be an integer from 16 to 8000.', { argument: "width" });
  return w;
}

/** Load resvg and check `background` on a 1×1 probe, so a PNG request can fail before any work is done. */
export function checkRasterizer(background: string): void {
  rasterize('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>', 1, background);
}

export function rasterize(svg: string, width: number, background: string): PngResult {
  let Resvg: typeof import("@resvg/resvg-js").Resvg;
  try {
    ({ Resvg } = nodeRequire("@resvg/resvg-js") as typeof import("@resvg/resvg-js"));
  } catch (e) {
    throw new CommandError("internal", `PNG output needs @resvg/resvg-js, which could not be loaded: ${(e as Error).message}`);
  }
  let img: ReturnType<InstanceType<typeof Resvg>["render"]>;
  let png: Uint8Array;
  // Arial and Helvetica have no ⌀, and resvg then sets the whole text in another font. Ø stands in, as in the PDF.
  svg = svg.replaceAll("⌀", "Ø");
  try {
    img = new Resvg(svg, { fitTo: { mode: "width", value: width }, ...(background === "none" ? {} : { background }) }).render();
    png = img.asPng();
  } catch (e) {
    throw new CommandError("bad_args", `Could not rasterise PNG: ${(e as Error).message}`);
  }
  return { format: "png", width: img.width, height: img.height, bytes: png.length, base64: Buffer.from(png).toString("base64") };
}
