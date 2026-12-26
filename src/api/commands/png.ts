// PNG output, rasterised from the SVG export with resvg. Kept out of the main
// command index so the web app never bundles the native module; only the CLI
// (and so MCP) imports this file.
import { getCommand, register } from "../registry";
import { pngWidth, rasterize } from "../rasterize";

register({
  name: "export.png",
  summary: "PNG picture of the drawing (rasterised from the SVG export). Returns base64 in `base64`; with the CLI use --out. Also works with --live: the CLI fetches the window's SVG and rasterises it here.",
  mutates: false,
  args: {
    type: "object",
    properties: {
      width: { type: "integer", minimum: 16, maximum: 8000, description: "Pixels wide. Default 1600." },
      background: { type: "string", description: 'CSS color behind the drawing, or "none" for transparent. Default white.' },
      scale: { type: "number", exclusiveMinimum: 0, description: "Model mm per paper mm. Default: fit." },
      layout: { type: "string" },
      monochrome: { type: "boolean" },
      underlay: { type: "boolean", description: "Show the picture behind the drawing too. Default false." },
      notes: { type: "boolean", description: "Show the notes for the AI with their numbers. Default false." },
      margin: { type: "number" },
      titleBlock: { type: "boolean", description: "Draw the title block (default on for a layout, off for model space)." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const { width, background, ...svgArgs } = a;
    const w = pngWidth(width);
    const svg = getCommand("export.svg")!.run(s, { ...svgArgs, background: "none" }) as { content: string };
    return rasterize(svg.content, w, background === undefined ? "#ffffff" : String(background));
  },
});
