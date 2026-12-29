// pdf.import: a whole page of a PDF as objects of the drawing (state/drawingFromPdf).
import { ImportProblem, drawingFromPdf } from "../../state/drawingFromPdf";
import { CommandError, register } from "../registry";
import { newId } from "../session";
import { sheetArg } from "./readPanels";

register({
  name: "pdf.import",
  summary:
    "Import a page of a PDF that a drawing program made as objects you can edit: lines, shapes, circles, arcs and texts at true size, on layers (the PDF's own, or by kind). The page corner goes to 0,0, or onto the PDF behind the drawing if it is the same page. Dimensions come as lines and texts, not as live dimensions. A scan can't be imported.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      pdf: { type: "string", description: "The PDF, by file name, on the command line. Default: the one behind the drawing." },
      page: { type: "integer", minimum: 1, description: "Which page. Needed when the PDF has more than one." },
      printed: { type: "number", exclusiveMinimum: 0, description: "The scale the page was printed at: model mm per mm of paper (48 = 1/4\" = 1'-0\"). Default: what the dimensions on the page say, else the one scale written on it." },
      only: { type: "array", items: { type: "string" }, minItems: 1, description: "Only these layers, by the names that the report gives. Default: all of them." },
      replace: { type: "boolean", description: "Replace what was imported from this page before." },
      sheet: { type: "object", description: "What the page shows. Filled in from pdf; leave it out." },
      scales: { type: "array", items: { type: "number" }, description: "Filled in from pdf; leave it out." },
      under: { type: "boolean", description: "Filled in from pdf; leave it out." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    if (a.sheet === undefined) throw new CommandError("bad_args", "Give pdf: the name of a PDF file. In the app: File > Import PDF as Drawing.", { argument: "pdf" });
    const sheet = sheetArg(a.sheet);
    try {
      const r = drawingFromPdf(s.doc, s.index.ctx ?? {}, sheet, { scale: a.printed as number | undefined, named: ((a.scales as number[] | undefined) ?? []).filter((k) => k > 0), only: a.only as string[] | undefined, replace: a.replace === true, onUnder: a.under === true }, newId);
      s.commit({ label: "Import PDF", ops: r.ops });
      return { created: r.created, ...(r.removed ? { removed: r.removed } : {}), scale: Math.round(r.scale * 1000) / 1000, layers: r.layers, ...(r.notes.length ? { notes: r.notes } : {}) };
    } catch (e) {
      if (e instanceof ImportProblem) throw new CommandError("no_result", e.message);
      throw e;
    }
  },
});
