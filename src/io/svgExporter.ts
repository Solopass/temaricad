// True-size SVG: one paper millimetre per SVG unit, with width/height in mm.
import type { BBox } from "../kernel/types";
import { imageSize } from "../kernel/underlay";
import { SvgPaints, digits } from "./svgPaint";
import { faceOf } from "../kernel/fonts";
import { LINE_HEIGHT, textLines } from "../kernel/textMetrics";
import type { DisplayList, Mark } from "./plot";
import { PEN_BY_COLOR } from "./plot";
import type { TitleMark } from "../state/titleBlock";

export interface PlotStyle {
  /** Model mm per paper mm (48 = 1/4" = 1'-0"). */
  scale: number;
  /** Paper margin around the drawing, mm. */
  margin?: number;
  /** Plot everything black. */
  monochrome?: boolean;
  /** Use the colour → pen width table instead of each object's pen. */
  penByColor?: boolean;
  /** Title block in paper millimetres. Drawn in the lower-right corner of the sheet (or under the drawing when there is no sheet). */
  titleBlock?: TitleMark;
  /**
   * A paper-space sheet in mm. The display list is already in paper millimetres (origin lower left),
   * so the SVG is exactly this size, framed with a border, instead of fitting to the drawing.
   */
  sheet?: { w: number; h: number };
  /** CSS colour behind the drawing, or "none" for transparent. Default "#ffffff". */
  background?: string;
  /** The picture behind the drawing, in model mm. */
  underlay?: { href: string; box: BBox; opacity: number };
  /** Notes for the AI, drawn over everything. Only for pictures to look at. */
  notes?: { no: number; box: BBox; color: string }[];
}

const esc = (s: string) => s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// Fixed notation only (SVG attributes read "1e+21" oddly, and NaN/Infinity not at all).
const f = (v: number): string => {
  if (!Number.isFinite(v)) return "0";
  if (Math.abs(v) >= 1e21) return BigInt(Math.round(v)).toString();
  const s = v.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
  return s === "-0" ? "0" : s;
};

export function penFor(m: { pen: number; color: string }, st: PlotStyle): number {
  return st.penByColor ? (PEN_BY_COLOR[m.color.toLowerCase()] ?? m.pen) : m.pen;
}
export const colorFor = (c: string, st: PlotStyle) => esc(st.monochrome ? "#000000" : String(c));

export function exportSvg(dl: DisplayList, st: PlotStyle): string {
  const margin = st.margin ?? 10;
  const tb = st.titleBlock;
  const sheet = st.sheet;
  const b = sheet ? { minX: 0, minY: 0, maxX: sheet.w, maxY: sheet.h } : (dl.bbox ?? { minX: 0, minY: 0, maxX: 100, maxY: 100 });
  const s = sheet ? 1 : st.scale;
  const gap = 4;
  // Without a sheet the block goes in a strip under the drawing, wide enough to hold it.
  const drawW = (b.maxX - b.minX) / s + 2 * margin;
  const W = sheet ? sheet.w : tb ? Math.max(drawW, tb.w + 2 * margin) : drawW;
  const strip = !sheet && tb ? tb.h + gap : 0;
  const H = (sheet ? sheet.h : (b.maxY - b.minY) / s + 2 * margin) + strip;
  // Model (y up) → paper (y down) in mm.
  const X = (x: number) => (x - b.minX) / s + (sheet ? 0 : margin + (W - drawW) / 2);
  const Y = (y: number) => (b.maxY - y) / s + (sheet ? 0 : margin);

  const body: string[] = [];
  const paints = new SvgPaints(st.monochrome);
  const clips = new Map<string, string>();
  const cuts: string[] = [];
  /** A <clipPath> id for a paper-mm rectangle (y up, as the display list has it). */
  const clipId = (c: [number, number, number, number]) => {
    const key = c.join(",");
    let id = clips.get(key);
    if (!id) {
      id = `vp${clips.size}`;
      clips.set(key, id);
    }
    return id;
  };
  const mark = (m: Mark) => {
    switch (m.t) {
      case "stroke": {
        if (m.pts.length < 2) return;
        const d = m.pts.map((p, i) => `${i ? "L" : "M"}${f(X(p.x))} ${f(Y(p.y))}`).join("") + (m.closed ? "Z" : "");
        const dash = m.dash ? ` stroke-dasharray="${m.dash.map(f).join(" ")}"` : "";
        body.push(`<path d="${d}" fill="none" stroke="${colorFor(m.color, st)}" stroke-width="${f(penFor(m, st))}" stroke-linecap="round" stroke-linejoin="round"${dash}/>`);
        return;
      }
      case "fill": {
        if (!m.rings.length) return;
        const d = m.rings.map((r) => r.map((p, i) => `${i ? "L" : "M"}${f(X(p.x))} ${f(Y(p.y))}`).join("") + "Z").join("");
        // A material over its plain colour, so no light can show through where tiles meet.
        if (m.paint?.t !== "fade") body.push(`<path d="${d}" fill="${m.paint ? paints.plain(m.paint.color) : m.blank ? m.color : colorFor(m.color, st)}" fill-rule="evenodd"/>`);
        const look = m.paint && paints.fill(m.paint, (p) => ({ x: X(p.x), y: Y(p.y) }));
        if (look) body.push(`<path d="${d}" fill="${look}" fill-rule="evenodd"/>`);
        return;
      }
      case "image": {
        const d = m.rings.map((r) => r.map((p, i) => `${i ? "L" : "M"}${f(X(p.x))} ${f(Y(p.y))}`).join("") + "Z").join("");
        const [o, u, v] = m.at.map((p) => ({ x: X(p.x), y: Y(p.y) }));
        // The picture is drawn at its own size, from its upper left corner down.
        const { w, h } = imageSize(m.href) ?? { w: 1, h: 1 };
        const map = [(u.x - o.x) / w, (u.y - o.y) / w, (o.x - v.x) / h, (o.y - v.y) / h, v.x, v.y].map(digits).join(" ");
        const id = `pic${cuts.length}`;
        cuts.push(`<clipPath id="${id}"><path d="${d}" clip-rule="evenodd"/></clipPath>`);
        body.push(`<g clip-path="url(#${id})"><image href="${esc(m.href)}" width="${w}" height="${h}" preserveAspectRatio="none" transform="matrix(${map})"${m.opacity < 1 ? ` opacity="${f(m.opacity)}"` : ""}/></g>`);
        return;
      }
      case "dot":
        body.push(`<circle cx="${f(X(m.p.x))}" cy="${f(Y(m.p.y))}" r="${f(m.r)}" fill="${colorFor(m.color, st)}"/>`);
        return;
      case "text": {
        const anchor = m.align === "left" ? "start" : m.align === "center" ? "middle" : "end";
        const deg = (-m.angle * 180) / Math.PI;
        const lines = textLines(m.str);
        const step = LINE_HEIGHT * m.height;
        const face = faceOf(m.look?.font);
        const family = m.look?.font ? face.family.replace(/"/g, "'") : "Helvetica, Arial, sans-serif";
        const start = body.length;
        lines.forEach((line, i) => {
          const px = m.pos.x + Math.sin(m.angle) * step * i;
          const py = m.pos.y - Math.cos(m.angle) * step * i;
          // Stretched text is drawn at the origin of its own scaled frame.
          const wf = (m.widthFactor ?? 1) * face.squeeze;
          const at = wf === 1 ? `x="${f(X(px))}" y="${f(Y(py))}"` : `x="0" y="0"`;
          const turn = wf === 1 ? `rotate(${f(deg)} ${f(X(px))} ${f(Y(py))})` : `translate(${f(X(px))} ${f(Y(py))}) rotate(${f(deg)}) scale(${f(wf)} 1)`;
          body.push(
            `<text ${at} font-family="${family}"${m.look?.bold ? ' font-weight="bold"' : ""}${m.look?.italic ? ' font-style="italic"' : ""} font-size="${f((m.height * face.grow) / s)}"${/^ |  | $/.test(line) ? ' xml:space="preserve"' : ""} text-anchor="${anchor}" fill="${colorFor(m.color, st)}" transform="${turn}">${esc(line)}</text>`,
          );
        });
        if (m.clip) body.splice(start, body.length - start, `<g clip-path="url(#${clipId(m.clip)})">`, ...body.slice(start), "</g>");
        return;
      }
    }
  };
  const under = st.underlay;
  if (under) {
    const { minX, minY, maxX, maxY } = under.box;
    body.push(`<image href="${esc(under.href)}" x="${f(X(minX))}" y="${f(Y(maxY))}" width="${f((maxX - minX) / s)}" height="${f((maxY - minY) / s)}" preserveAspectRatio="none" opacity="${f(under.opacity)}"/>`);
  }
  for (const m of dl.marks) mark(m);
  for (const n of st.notes ?? []) {
    const [x, y, w, h] = [X(n.box.minX), Y(n.box.maxY), (n.box.maxX - n.box.minX) / s, (n.box.maxY - n.box.minY) / s];
    if (w || h) body.push(`<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" fill="none" stroke="${n.color}" stroke-width="0.5" stroke-dasharray="2 1"/>`);
    body.push(`<circle cx="${f(x)}" cy="${f(y)}" r="2.6" fill="${n.color}"/><text x="${f(x)}" y="${f(y + 1.2)}" font-family="Helvetica, Arial, sans-serif" font-weight="bold" font-size="3.4" text-anchor="middle" fill="#ffffff">${n.no}</text>`);
  }
  if (sheet) body.push(`<rect x="0" y="0" width="${f(W)}" height="${f(H)}" fill="none" stroke="${colorFor("#000000", st)}" stroke-width="0.4"/>`);
  if (tb) {
    // Same corner as the PDF: 8 mm in from the lower-right of the sheet (or strip).
    const ox = W - tb.w - (sheet ? 8 : margin);
    const oy = H - (sheet ? 8 : gap / 2);
    const bx = (x: number) => ox + x;
    const by = (y: number) => oy - y;
    const ink = colorFor("#000000", st);
    for (const [p, q] of tb.lines) body.push(`<path d="M${f(bx(p.x))} ${f(by(p.y))}L${f(bx(q.x))} ${f(by(q.y))}" fill="none" stroke="${ink}" stroke-width="0.4"/>`);
    for (const t of tb.texts) {
      body.push(`<text x="${f(bx(t.pos.x))}" y="${f(by(t.pos.y))}" font-family="Helvetica, Arial, sans-serif" font-size="${f(t.h)}" text-anchor="${t.align === "center" ? "middle" : "start"}" ${t.bold ? ' font-weight="bold"' : ""} fill="${t.color ? colorFor(t.color, st) : ink}">${esc(t.str)}</text>`);
    }
  }
  const defs = clips.size || cuts.length || paints.defs.length
    ? `<defs>${paints.defs.join("")}${cuts.join("")}${[...clips].map(([key, id]) => {
        const [cx, cy, cw, ch] = key.split(",").map(Number);
        return `<clipPath id="${id}"><rect x="${f(X(cx))}" y="${f(Y(cy + ch))}" width="${f(cw / s)}" height="${f(ch / s)}"/></clipPath>`;
      }).join("")}</defs>\n`
    : "";
  const bg = st.background === undefined ? "#ffffff" : st.background;
  const bgRect = bg !== "none" ? `<rect width="100%" height="100%" fill="${esc(bg)}"/>\n` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg"${paints.defs.length ? ` xmlns:xlink="http://www.w3.org/1999/xlink"` : ""} width="${f(W)}mm" height="${f(H)}mm" viewBox="0 0 ${f(W)} ${f(H)}">
${defs}${bgRect}${body.join("\n")}
</svg>
`;
}
