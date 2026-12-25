// Minimal PDF 1.4 writer: vector pages with lines, fills, pictures and text in the standard fonts.
// Everything written is one byte per character (text uses WinAnsi octal escapes), so
// string length == byte length and the xref offsets are exact.
import { zlibSync } from "fflate";
import type { PdfImage } from "./pdfImage";

export interface PdfPage {
  /** Page size in points (1/72 in). */
  width: number;
  height: number;
  /** Content stream operators (already in PDF syntax). */
  ops: string[];
}

/** Number formatting: short, no exponents, no "-0". */
export const n = (v: number): string => {
  // PDF numbers have no exponent form: refuse values too big for fixed notation.
  if (!Number.isFinite(v) || Math.abs(v) >= 1e20) throw new Error(`PDF: invalid number ${v}`);
  const s = v.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
  return s === "-0" ? "0" : s;
};

// WinAnsi (cp1252) codes for characters outside Latin-1 that we use; Latin-1 maps to itself.
const WIN_ANSI_EXTRA: Record<string, number> = { "€": 0x80, "•": 0x95, "–": 0x96, "—": 0x97, "™": 0x99, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94 };
// Symbols with no WinAnsi glyph get a close stand-in.
const SUBSTITUTE: Record<string, string> = { "⌀": "Ø", "Δ": "D", "≈": "~", "′": "'", "″": '"' };

/** A PDF literal string in WinAnsi encoding, ASCII-only bytes. */
export function pdfString(text: string): string {
  let out = "(";
  for (const raw of text) {
    const ch = SUBSTITUTE[raw] ?? raw;
    let code = ch.codePointAt(0)!;
    if (code >= 0x80 && code <= 0x9f) code = 0x3f; // C1 controls differ in WinAnsi
    if (code > 255) code = WIN_ANSI_EXTRA[ch] ?? 0x3f; // '?'
    if (ch === "(" || ch === ")" || ch === "\\") out += "\\" + ch;
    else if (code < 32 || code > 126) out += "\\" + code.toString(8).padStart(3, "0");
    else out += String.fromCharCode(code);
  }
  return out + ")";
}

/** A pattern pages paint with (`/Pattern cs /name scn`). */
export interface PdfPattern {
  name: string;
  /** What goes inside the pattern's << >>. */
  dict: string;
  /** Tiling patterns only: which of `tiles` it repeats. */
  tile?: string;
}
/** Shapes drawn once and shared by every pattern that repeats them. */
export interface PdfTile {
  name: string;
  w: number;
  h: number;
  ops: string[];
}

/** Bytes as a string with one character for each. */
function binary(data: Uint8Array): string {
  let raw = "";
  for (let i = 0; i < data.length; i += 8192) raw += String.fromCharCode(...data.subarray(i, i + 8192));
  return raw;
}

/** A stream object, packed when that is asked for and makes it smaller. */
export function streamObject(dict: string, body: string, compress?: boolean): string {
  if (compress && body.length > 200) {
    const packed = zlibSync(pdfBytes(body), { level: 6 });
    const raw = binary(packed);
    return `<< ${dict}/Filter /FlateDecode /Length ${raw.length} >>\nstream\n${raw}\nendstream`;
  }
  return `<< ${dict}/Length ${body.length} >>\nstream\n${body}\nendstream`;
}

/** The fonts, patterns, pictures and see-through levels a drawing uses. */
export interface PdfResources {
  /** besides Helvetica (F1) and its bold (F2) */
  fonts?: Map<string, string>;
  patterns?: PdfPattern[];
  tiles?: PdfTile[];
  images?: { name: string; image: PdfImage }[];
  /** see-through levels, by name */
  clear?: Map<string, number>;
}

/** Adds what a drawing uses with `add`, which gives each object its number, and returns the dictionary that names it all. */
export function resourceDict(add: (body: string) => number, info: PdfResources, compress?: boolean): string {
  const fonts = [...new Map([["Helvetica", "F1"], ["Helvetica-Bold", "F2"], ...(info.fonts ?? [])])]
    .map(([base, name]) => `/${name} ${add(`<< /Type /Font /Subtype /Type1 /BaseFont /${base} /Encoding /WinAnsiEncoding >>`)} 0 R`)
    .join(" ");
  const tiles = new Map(
    (info.tiles ?? []).map((t) => {
      return [t.name, add(streamObject(`/Type /XObject /Subtype /Form /BBox [0 0 ${n(t.w)} ${n(t.h)}] /Resources << >> `, t.ops.join("\n"), compress))];
    }),
  );
  const patterns = (info.patterns ?? []).map((p) => {
    const id = p.tile === undefined ? add(`<< /Type /Pattern ${p.dict} >>`) : add(`<< /Type /Pattern ${p.dict} /Resources << /XObject << /T ${tiles.get(p.tile)} 0 R >> >> /Length 5 >>\nstream\n/T Do\nendstream`);
    return `/${p.name} ${id} 0 R`;
  });
  const stream = (dict: string, data: Uint8Array) => add(`<< ${dict} /Length ${data.length} >>\nstream\n${binary(data)}\nendstream`);
  const images = (info.images ?? []).map(({ name, image }) => {
    const mask = image.mask && stream(image.mask.dict, image.mask.data);
    return `/${name} ${stream(`${image.dict}${mask ? ` /SMask ${mask} 0 R` : ""}`, image.data)} 0 R`;
  });
  const imageRes = images.length ? ` /XObject << ${images.join(" ")} >>` : "";
  const clearRes = info.clear?.size ? ` /ExtGState << ${[...info.clear].map(([name, v]) => `/${name} << /ca ${n(v)} >>`).join(" ")} >>` : "";
  const patternRes = patterns.length ? ` /Pattern << ${patterns.join(" ")} >>` : "";
  return `<< /Font << ${fonts} >>${patternRes}${imageRes}${clearRes} >>`;
}

/** Serialise pages to a PDF file as a string with one character per byte. `compress` packs the drawing, to about a tenth. */
export function buildPdf(pages: PdfPage[], info: { title?: string; producer?: string; compress?: boolean } & PdfResources = {}): string {
  const objects: string[] = []; // 1-based object bodies
  const add = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  const catalog = add(""); // placeholder, filled below
  const pagesObj = add("");
  const resources = resourceDict(add, info, info.compress);
  const infoObj = add(`<< /Producer ${pdfString(info.producer ?? "TemariCad")} /Title ${pdfString(info.title ?? "Drawing")} >>`);
  const kids: number[] = [];
  for (const p of pages) {
    const content = add(streamObject("", p.ops.join("\n"), info.compress));
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${n(p.width)} ${n(p.height)}] /Resources ${resources} /Contents ${content} 0 R >>`));
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objects[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;

  // The second line tells mail programs and the like that the file is not text.
  let out = info.compress ? "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n" : "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${infoObj} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}

/** Bytes for saving (every char is one byte). */
export const pdfBytes = (pdf: string): Uint8Array => Uint8Array.from(pdf, (c) => c.charCodeAt(0));
