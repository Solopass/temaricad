// panels.read: panels and holes from a page of a PDF (kernel/readPanels, state/panelsFromPdf).
import { type FromPdf, panelsFromPdf } from "../../state/panelsFromPdf";
import { MAX_HOLE } from "../../state/panelHoles";
import { SheetProblem, lengthText } from "../../kernel/readPanels";
import type { SheetPage } from "../../kernel/sheetPage";
import { imageSize, readSource } from "../../kernel/underlay";
import { readPacked } from "../../kernel/underlayLines";
import { CommandError, lengthArg, register } from "../registry";
import { newId } from "../session";

const r1 = (v: number) => Math.round(v * 10) / 10;

/** The page, checked: it can come from outside. */
export function sheetArg(v: unknown): SheetPage {
  const s = v as SheetPage;
  const num = (...n: unknown[]) => n.every((x) => typeof x === "number" && Math.abs(x) < 1e6);
  const color = (c: unknown) => c === null || typeof c === "string";
  const name = (l: unknown) => l === undefined || (typeof l === "string" && l.length <= 200);
  const ok =
    s && typeof s === "object" && num(s.width, s.height, s.pictured) && s.width > 0 && s.height > 0 && Array.isArray(s.shapes) && Array.isArray(s.dots) && Array.isArray(s.texts) &&
    s.shapes.every((x) => x && name(x.layer) && Array.isArray(x.pts) && x.pts.length > 1 && x.pts.every((p) => p && num(p.x, p.y)) && typeof x.closed === "boolean" && color(x.fill) && color(x.stroke)) &&
    s.dots.every((d) => d && name(d.layer) && d.c && num(d.c.x, d.c.y, d.r) && color(d.fill) && color(d.stroke)) &&
    s.texts.every((t) => t && name(t.layer) && typeof t.text === "string" && t.c && num(t.c.x, t.c.y, t.w, t.h, t.angle));
  if (!ok) throw new CommandError("bad_args", "Give pdf: the name of a PDF file. (sheet is filled in from it.)", { argument: "pdf" });
  return s;
}

/** What was read, in words and numbers, for whoever asked. */
export function readReport(r: FromPdf) {
  const { reading: read } = r;
  const say = (mm: number) => lengthText(mm, read.units);
  return {
    created: r.panels.length + r.panels.reduce((n, p) => n + p.panel.holes.length, 0),
    ...(r.removed ? { removed: r.removed } : {}),
    scale: Math.round(read.scale * 1000) / 1000,
    dimensions: { found: read.dims.found, agree: read.dims.agree },
    holes: read.kinds.map((k) => ({ dots: k.color, count: k.count, size: k.size === null ? null : say(k.size), from: k.from ?? "not known", ...(k.words ? { words: k.words } : {}), ...(k.fixed ? { fixed: true } : {}) })),
    panels: r.panels.map(({ panel: p, id }) => ({
      panel: p.mark,
      id,
      size: `${say(p.width)} x ${say(p.height)}`,
      // Where the texts said something else than the lines, both are told.
      ...(Math.abs(p.width - p.drawn.width) > 0.8 || Math.abs(p.height - p.drawn.height) > 0.8 ? { drawn: `${say(p.drawn.width)} x ${say(p.drawn.height)}` } : {}),
      ...(p.written.every(Boolean) ? {} : { sizeFrom: p.written.some(Boolean) ? `lines, ${p.written[0] ? "height" : "width"} only` : "lines" }),
      ...(p.ring.length === 4 ? {} : { corners: p.ring.length }),
      holes: p.holes.length,
      ...(p.none ? { says: p.none } : {}),
    })),
    doubts: r.doubts.map((d) => ({ type: d.type, ...(d.panels.length ? { panels: d.panels.map((n) => n || "(no number)") } : {}), message: d.text, ...(d.id ? { id: d.id } : {}), ...(d.at ? { at: { x: r1(d.at.x), y: r1(d.at.y) } } : {}) })),
    ...(read.notes.length ? { notes: read.notes } : {}),
  };
}

register({
  name: "panels.read",
  summary:
    "Read panels and holes from a page of a PDF that a drawing program made: closed outlines at true size with their panel numbers, and holes as circles as wide as the sheet says, ready for holes.copy, holes.check and underlay.export. The page is put behind the drawing if nothing is there. Sizes come from the dimensions on the page where there are any, else from its lines. `doubts` lists what the sheet leaves open or contradicts, with panels and places, and must be shown to the person before anyone cuts or drills. A scan has no lines, so nothing can be read from it.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      pdf: { type: "string", description: "The PDF, by file name, on the command line. Default: the one behind the drawing." },
      page: { type: "integer", minimum: 1, description: "Which page. Needed when the PDF has more than one." },
      printed: { type: "number", exclusiveMinimum: 0, description: "The scale the page was printed at: model mm per mm of paper (48 = 1/4\" = 1'-0\"). Default: what the dimensions on the page say, else the scale written on it." },
      numbers: { type: "string", description: 'How panel numbers begin, such as "M-". Default: the kind of number that most outlines have.' },
      only: { type: "array", items: { type: "string" }, minItems: 1, description: "Only these panel numbers. Default: all of them." },
      holes: { description: 'Width of the holes: one length for all, or by the color of the dots, {"black": "5/16 in", "blue": "7/32 in"}; "open" for circles that are not filled. Default: from the legend, a note, or as drawn.' },
      drawn: { type: "boolean", description: "true: take all sizes from the lines, not from the dimensions." },
      replace: { type: "boolean", description: "Replace what was read from this page before." },
      sheet: { type: "object", description: "What the page shows. Filled in from pdf; leave it out." },
      scales: { type: "array", items: { type: "number" }, description: "Filled in from pdf; leave it out." },
      picture: { type: "object", description: "Filled in from pdf; leave it out." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    if (a.sheet === undefined) throw new CommandError("bad_args", "Give pdf: the name of a PDF file. In the app: Arrange > Panels from PDF.", { argument: "pdf" });
    const sheet = sheetArg(a.sheet);
    const { units } = s.doc;
    const width = (v: unknown, name: string) => {
      if (v === 0 && name !== "holes" && name !== "holes.all") return 0;
      const n = lengthArg(v, units, name);
      if (!(n >= 1 && n <= MAX_HOLE)) throw new CommandError("bad_args", `"${name}" must be from 1 to ${MAX_HOLE} mm.`, { argument: "holes" });
      return n;
    };
    const holes = a.holes === undefined ? undefined : typeof a.holes === "object" && a.holes ? Object.fromEntries(Object.entries(a.holes).map(([k, v]) => [k.toLowerCase(), width(v, `holes.${k}`)])) : { all: width(a.holes, "holes") };
    if (holes && !Object.keys(holes).length) throw new CommandError("bad_args", 'Give holes one width, or a width for a color, such as {"black": "5/16 in"}.', { argument: "holes" });
    const picture = a.picture as { image?: unknown; paper?: unknown; lines?: unknown; pdf?: unknown } | undefined;
    const size = picture && imageSize(String(picture.image));
    if (picture && (!size || !(typeof picture.paper === "number" && picture.paper > 0 && picture.paper < 1e4))) throw new CommandError("bad_args", "The picture of the page is damaged.", { argument: "picture" });
    if (!picture && !s.doc.underlay) throw new CommandError("not_found", "There is no PDF behind this drawing.");
    const [lines, pdf] = [readPacked(picture?.lines), readSource(picture?.pdf)];
    let r: FromPdf;
    try {
      r = panelsFromPdf(
        s.doc, s.index.ctx ?? {}, sheet,
        { scale: a.printed as number | undefined, named: ((a.scales as number[] | undefined) ?? []).filter((k) => k > 0), numbers: a.numbers as string | undefined, only: a.only as string[] | undefined, holes, drawn: a.drawn === true, replace: a.replace === true },
        newId,
        picture ? { ...size!, paper: picture.paper as number, ...(pdf ? { pdf } : {}), ...(lines ? { lines } : {}) } : undefined,
      );
    } catch (e) {
      if (e instanceof SheetProblem) throw new CommandError("no_result", e.message);
      throw e;
    }
    const colors = r.reading.kinds.map((k) => k.color);
    const none = Object.keys(holes ?? {}).filter((k) => k !== "all" && !colors.includes(k));
    if (none.length) throw new CommandError("bad_args", `The page has no ${none.join(" or ")} holes. ${colors.length ? `There are ${[...new Set(colors)].join(" and ")} ones.` : "No holes were found on it."}`, { argument: "holes" });
    const ops = picture ? r.ops.map((o) => (o.op === "docProps" ? { ...o, before: { ...o.before, underlayImage: s.doc.underlayImage }, after: { ...o.after, underlayImage: String(picture.image) } } : o)) : r.ops;
    s.commit({ label: "Panels from PDF", ops });
    return readReport(r);
  },
});
