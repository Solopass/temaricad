// A picture behind the drawing to trace over, and turning a 3D view to match one.
import { boxCorners, matchView } from "../../kernel/matchView";
import { viewSpace } from "../../kernel/solidItems";
import { MAX_FADE, type Underlay, imageSize, printedAt, readSource, scaleUnderlay, underlayBox } from "../../kernel/underlay";
import { linesNear, readPacked } from "../../kernel/underlayLines";
import { isPdf } from "../../io/pdfPage";
import { PdfProblem } from "../../io/pdfRead";
import { drawingOntoPdf, isSamePdf, noPdfBehind } from "../../state/ontoPdf";
import type { Op } from "../../state/ops";
import { CommandError, editableEntities, lengthArg, pointArg, register } from "../registry";
import type { SessionLike } from "../session";
import { ID, reading, redrawView, viewArg } from "./solids";

const POINT = { description: '[x, y], "x,y" or {x, y}.' };
const r = (v: number) => Math.round(v * 1000) / 1000;
const about = (u: Underlay) => ({ at: [r(u.at.x), r(u.at.y)], width: r(u.w * u.size), height: r(u.h * u.size), pixels: [u.w, u.h], mmPerPixel: u.size, ...(u.paper ? { printed: r(printedAt(u)!) } : {}), ...(u.pdf ? { pdf: { name: u.pdf.name, ...(u.pdf.path ? { path: u.pdf.path } : {}), page: u.pdf.page } } : {}), fade: u.fade, hidden: !!u.hidden, ...(u.lines ? { snaps: !!linesNear(u) } : {}) });
const put = (s: SessionLike, label: string, next: Underlay | undefined, image?: string) => {
  const { underlay, underlayImage } = s.doc;
  const swap = image !== undefined || !next;
  const op: Op = { op: "docProps", before: { underlay, ...(swap ? { underlayImage } : {}) }, after: { underlay: next, ...(swap ? { underlayImage: image } : {}) } };
  s.commit({ label, ops: [op] });
};

register({
  name: "underlay.set",
  summary:
    "Put a picture or a page of a PDF behind the drawing to trace over, or change the one that is there. It is saved in the drawing and never plotted; export.svg and export.png show it with underlay: true. scale sets its true size from two points in it (model mm, as it lies now) and the real length between them. A PDF page has its true size as soon as printed is right: check one known dimension.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      image: { type: "string", description: "PNG or JPEG as a data URL (data:image/png;base64,...). With the CLI: a file name, also of a PDF." },
      page: { type: "integer", minimum: 1, description: "Which page of a PDF file. Needed when it has more than one." },
      printed: { type: "number", exclusiveMinimum: 0, description: "The scale the PDF page was printed at: model mm per mm of paper (48 = 1/4\" = 1'-0\", 100 = 1:100). Default: the scale written on the page if there is just one, else the scale of the active layer." },
      paper: { type: "number", exclusiveMinimum: 0, description: "Mm of paper per pixel. Filled in when image is a PDF file; leave it out otherwise." },
      lines: { type: "object", description: "The lines of the page, for the cursor to snap to in the app. Filled in when image is a PDF file; leave it out otherwise." },
      pdf: { type: "object", description: "Which PDF file it is, for underlay.export. Filled in when image is a PDF file; leave it out otherwise." },
      snap: { type: "boolean", description: "Whether the cursor snaps to the lines of a PDF page in the app. Default true." },
      at: { ...POINT, description: `Where its lower left corner goes. ${POINT.description}` },
      width: { description: "How wide it is on the drawing (a length)." },
      scale: { type: "object", properties: { from: POINT, to: POINT, length: { description: "The real length between them." } }, required: ["from", "to", "length"], additionalProperties: false },
      fade: { type: "number", minimum: 0, maximum: MAX_FADE, description: "0 shows it as it is; 0.5 (default) half faded." },
      hidden: { type: "boolean" },
    },
    additionalProperties: false,
  },
  run(s, a) {
    if (!Object.keys(a).length) throw new CommandError("bad_args", "Give image, at, width, scale, printed, fade, snap or hidden.");
    if ([a.width, a.scale, a.printed].filter((v) => v !== undefined).length > 1) throw new CommandError("bad_args", "Give only one of width, scale and printed.", { argument: "scale" });
    if (a.page !== undefined) throw new CommandError("bad_args", "page needs image to be a PDF file, given by name on the command line.", { argument: "page" });
    if ((a.paper !== undefined || a.lines !== undefined || a.pdf !== undefined) && a.image === undefined) throw new CommandError("bad_args", "paper, lines and pdf go with image.", { argument: "paper" });
    const units = s.doc.units;
    let u = s.doc.underlay;
    if (a.image !== undefined) {
      const size = imageSize(String(a.image));
      if (!size) throw new CommandError("bad_args", '"image" must be a PNG or JPEG picture of at most 15 MB, as a data URL.', { argument: "image" });
      // Another picture starts where the last one was, as wide as that; the first one is a page wide.
      // A page of a PDF keeps the scale of the page before it, so that the sheets of one set lie on each other.
      const drawn = s.doc.layers.find((l) => l.id === s.doc.activeLayerId)?.scale || 1;
      const wide = u ? u.w * u.size : 280 * drawn;
      const paper = a.paper as number | undefined;
      const lines = readPacked(a.lines);
      const pdf = paper ? readSource(a.pdf) : null;
      u = { at: u?.at ?? { x: 0, y: 0 }, size: paper ? paper * ((u && printedAt(u)) ?? drawn) : wide / size.w, ...size, ...(paper ? { paper } : {}), ...(pdf ? { pdf } : {}), ...(lines ? { lines } : {}), ...(u?.noSnap ? { noSnap: true } : {}), fade: u?.fade ?? 0.5 };
    }
    if (!u) throw new CommandError("not_found", "There is no picture behind this drawing. Give image.", { argument: "image" });
    if (a.printed !== undefined) {
      if (!u.paper) throw new CommandError("bad_args", "Only a page of a PDF knows its size on paper. Give width or scale.", { argument: "printed" });
      u = { ...u, size: u.paper * (a.printed as number) };
    }
    if (a.width !== undefined) {
      const w = lengthArg(a.width, units, "width");
      if (!(w > 0)) throw new CommandError("bad_args", '"width" must be above zero.', { argument: "width" });
      u = { ...u, size: w / u.w };
    }
    if (a.scale !== undefined) {
      const k = a.scale as Record<string, unknown>;
      const [from, to, length] = [pointArg(k.from, units, "scale.from"), pointArg(k.to, units, "scale.to"), lengthArg(k.length, units, "scale.length")];
      if (!(length > 0) || Math.hypot(to.x - from.x, to.y - from.y) < 1e-9) throw new CommandError("bad_args", '"scale" needs two different points and a length above zero.', { argument: "scale" });
      u = scaleUnderlay(u, from, to, length);
    }
    if (a.at !== undefined) u = { ...u, at: pointArg(a.at, units, "at") };
    if (a.fade !== undefined) u = { ...u, fade: a.fade as number };
    if (a.snap !== undefined) {
      const { noSnap: _n, ...rest } = u;
      u = a.snap ? rest : { ...rest, noSnap: true };
    }
    if (a.hidden !== undefined) {
      const { hidden: _h, ...shown } = u;
      u = a.hidden ? { ...shown, hidden: true } : shown;
    }
    put(s, "Picture Behind Drawing", u, a.image as string | undefined);
    return about(u);
  },
});

register({
  name: "underlay.info",
  summary: "Where the picture behind the drawing lies, and its size. picture is null when there is none.",
  mutates: false,
  args: { type: "object", properties: {}, additionalProperties: false },
  run: (s) => (s.doc.underlay ? { picture: about(s.doc.underlay), box: underlayBox(s.doc.underlay) } : { picture: null }),
});

register({
  name: "underlay.export",
  summary:
    "A copy of the PDF behind the drawing with the drawing added to its page: at the right place and scale, as sharp lines, everything already in the PDF unchanged, except that a panel number moves aside on its panel where a new hole would cover it. `moved` lists those (by: how far, x and y), `covered` the other words that a new hole lies on. What shows and plots is added; hide the layers that should stay out. Returns base64 in `base64`; with the CLI use --out. The original is never written to.",
  mutates: false,
  args: {
    type: "object",
    properties: {
      pdf: { type: "string", description: "The original PDF. With the CLI: a file name, only needed when the PDF is no longer where it was. Otherwise base64." },
      page: { type: "integer", minimum: 1, description: "Which page is behind the drawing. Only for drawings made before this was remembered." },
      changed: { type: "boolean", description: "true: use the PDF although it is not the same file as the one behind the drawing any more. Its page must still have the same size." },
      monochrome: { type: "boolean", description: "Draw everything black." },
      read: { type: "boolean", description: "true: also draw the panels and holes that panels.read took from this page. Default: they are left out, because the page shows them already." },
      keepLabels: { type: "boolean", description: "true: leave every word of the page where it is. Default: a panel number that a new hole would cover moves to a free spot on its panel." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const none = noPdfBehind(s.doc);
    if (none) throw new CommandError("not_found", none);
    const source = s.doc.underlay!.pdf;
    if (a.pdf === undefined) throw new CommandError("bad_args", `Give pdf: the original PDF${source ? ` "${source.name}"` : ""}. The drawing keeps only a picture of it.`, { argument: "pdf" });
    if (a.page !== undefined && source && a.page !== source.page) throw new CommandError("bad_args", `Page ${source.page} is the one behind the drawing.`, { argument: "page" });
    let bytes: Uint8Array;
    try {
      bytes = Uint8Array.from(atob(String(a.pdf)), (c) => c.charCodeAt(0));
    } catch {
      throw new CommandError("bad_args", '"pdf" must be a PDF file as base64.', { argument: "pdf" });
    }
    if (!isPdf(bytes)) throw new CommandError("bad_args", "That is not a PDF.", { argument: "pdf" });
    if (source && a.changed !== true && !isSamePdf(bytes, source)) throw new CommandError("bad_args", `That is not the same file as the "${source.name}" that was put behind the drawing: another PDF, or another version. Give changed: true to use it anyway, and check afterwards that everything lies in the right place.`, { argument: "pdf" });
    try {
      const r = drawingOntoPdf(s.doc, s.index.ctx ?? {}, bytes, { page: a.page as number | undefined, monochrome: a.monochrome === true, read: a.read === true, keepLabels: a.keepLabels === true });
      let out = "";
      for (let i = 0; i < r.pdf.length; i += 8190) out += btoa(String.fromCharCode(...r.pdf.subarray(i, i + 8190)));
      return { format: "pdf", page: r.page, drawn: r.drawn, outside: r.outside, ...(r.moved.length ? { moved: r.moved } : {}), ...(r.covered.length ? { covered: r.covered } : {}), ...(r.notes.length ? { notes: r.notes } : {}), bytes: r.pdf.length, base64: out };
    } catch (e) {
      if (e instanceof PdfProblem) throw new CommandError("no_result", e.message);
      throw e;
    }
  },
});

register({
  name: "underlay.remove",
  summary: "Take the picture behind the drawing away.",
  mutates: true,
  args: { type: "object", properties: {}, additionalProperties: false },
  run(s) {
    if (!s.doc.underlay) throw new CommandError("not_found", "There is no picture behind this drawing.");
    put(s, "Remove Picture", undefined);
    return { removed: true };
  },
});

register({
  name: "solids.match",
  summary:
    'Turn a 3D view and put it so that it lies on a picture. corners: where corners of the box around the whole view lie on the drawing, by name: {"left front bottom": [x, y], "right front top": [x, y], ...}. Each name is left or right, front or back, bottom or top. A corner of one solid: "<its name>: left front bottom". Give 5 or more (4 also works when the picture looks straight at it). Returns off, how far they are off on average (mm): if that is large, the sizes of the view are not those in the picture.',
  mutates: true,
  args: { type: "object", properties: { id: ID, corners: { type: "object" } }, required: ["id", "corners"], additionalProperties: false },
  run(s, a) {
    const v = viewArg(s, a.id);
    editableEntities(s, v.members.map((e) => e.id));
    const { all, parts } = viewSpace(v.recipe);
    const pts = Object.entries(a.corners as object).map(([name, at]) => {
      const cut = name.lastIndexOf(":");
      const part = cut < 0 ? all : parts.get(name.slice(0, cut).trim());
      if (!part) throw new CommandError("bad_args", `corners: the view has no solid "${name.slice(0, cut).trim()}". It has ${[...parts.keys()].join(", ") || "none with a name"}.`, { argument: "corners" });
      const known = boxCorners(part);
      const words = name.slice(cut + 1).trim().toLowerCase().split(/[\s-]+/).sort().join(" ");
      const c = known.find((k) => k.name.split(" ").sort().join(" ") === words);
      if (!c) throw new CommandError("bad_args", `corners: there is no corner "${name}". They are: ${known.map((k) => k.name).join(", ")}.`, { argument: "corners" });
      return { p: c.p, at: pointArg(at, s.doc.units, `corners.${name}`) };
    });
    const m = reading("corners", () => matchView(all, pts, typeof v.recipe.view === "string" ? undefined : v.recipe.view));
    const done = redrawView(s, { ...v, placement: { a: m.k, b: 0, c: 0, d: m.k, e: m.dx, f: m.dy } }, { ...v.recipe, view: m.view });
    return { ...done, view: m.view, scale: m.k, off: r(m.off) };
  },
});
