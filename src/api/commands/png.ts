// PNG output, rasterised from the SVG export with resvg. Kept out of the main
// command index so the web app never bundles the native module; only the CLI
// (and so MCP) imports this file.
import { createRequire } from "node:module";
import { CommandError, getCommand, register } from "../registry";

const nodeRequire = createRequire(import.meta.url);

register({
  name: "export.png",
  summary: "PNG picture of the drawing (rasterised from the SVG export). Returns base64 in `base64`; with the CLI use --out. CLI and MCP only, not --live.",
  mutates: false,
  args: {
    type: "object",
    properties: {
      width: { type: "integer", minimum: 16, maximum: 8000, description: "Pixels wide. Default 1600." },
      background: { type: "string", description: 'CSS color behind the drawing, or "none" for transparent. Default white.' },
      scale: { type: "number", exclusiveMinimum: 0, description: "Model mm per paper mm. Default: fit." },
      layout: { type: "string" },
      monochrome: { type: "boolean" },
      margin: { type: "number" },
      titleBlock: { type: "boolean", description: "Draw the title block (default on for a layout, off for model space)." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const { width, background, ...svgArgs } = a;
    const w = width === undefined ? 1600 : Number(width);
    if (!Number.isInteger(w) || w < 16 || w > 8000) throw new CommandError("bad_args", '"width" must be an integer from 16 to 8000.', { argument: "width" });
    const svg = getCommand("export.svg")!.run(s, svgArgs) as { content: string };
    let Resvg: typeof import("@resvg/resvg-js").Resvg;
    try {
      ({ Resvg } = nodeRequire("@resvg/resvg-js") as typeof import("@resvg/resvg-js"));
    } catch (e) {
      throw new CommandError("internal", `PNG output needs @resvg/resvg-js, which could not be loaded: ${(e as Error).message}`);
    }
    const bg = background === undefined ? "#ffffff" : String(background);
    const img = new Resvg(svg.content, { fitTo: { mode: "width", value: w }, ...(bg === "none" ? {} : { background: bg }) }).render();
    const png = img.asPng();
    return { format: "png", width: img.width, height: img.height, bytes: png.length, base64: Buffer.from(png).toString("base64") };
  },
});
