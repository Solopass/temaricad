// The paper of the approval set: frame, the narrow strip down the right edge, view titles, tables and the box to sign in.
// Everything is drawn as marks in paper mm and printed by io/pdfPlotter.
import type { PaperSheet } from "../io/pdfPlotter";
import type { Mark } from "../io/plot";
import { textWidth, wrapText } from "../kernel/textMetrics";
import type { Vec2 } from "../kernel/vec";

export const INK = "#000000";
export const GRAY = "#8a8a8a";
export const BLUE = "#0a4fb0";
export const RED = "#b00018";
/** Smallest words on a sheet, so that a print at half size still reads. */
export const SMALL = 3;

export const text = (str: string, x: number, y: number, h: number, more: { bold?: boolean; align?: "center" | "right"; color?: string; turned?: boolean } = {}): Mark =>
  ({ t: "text", pos: { x, y }, angle: more.turned ? Math.PI / 2 : 0, str, height: h, align: more.align ?? "left", color: more.color ?? INK, ...(more.bold ? { look: { bold: true } } : {}) });
export const rect = (x: number, y: number, w: number, h: number): Vec2[] => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
export const stroke = (pts: Vec2[], pen: number, color = INK, closed = true): Mark => ({ t: "stroke", pts, closed, pen, color });
export const line = (x0: number, y0: number, x1: number, y1: number, pen = 0.25, color = INK): Mark => stroke([{ x: x0, y: y0 }, { x: x1, y: y1 }], pen, color, false);
export const fill = (pts: Vec2[], color = INK): Mark => ({ t: "fill", rings: [pts], color, blank: true });
export const widthOf = (s: string, h: number, bold = false) => textWidth(s, h, bold && { bold: true });
/** Letters no higher than `h`, and no wider than `room`, unless that makes them unreadable: then the words are cut short. */
export function fit(str: string, h: number, room: number, bold = false): { str: string; h: number } {
  const height = Math.max(Math.min(SMALL, h), Math.min(h, room / Math.max(1e-6, widthOf(str, 1, bold))));
  let out = str;
  while (out.length > 4 && widthOf(out, height, bold) > room + 0.01) out = `${out.replace(/\.\.\.$/, "").slice(0, -1).trimEnd()}...`;
  return { str: out, h: height };
}
export function fitText(str: string, x: number, y: number, h: number, room: number, more: Parameters<typeof text>[4] = {}): Mark {
  const f = fit(str, h, room, more.bold);
  return text(f.str, x, y, f.h, more);
}
/** Lines from `y` downwards. Gives back where the next line would stand. */
export function para(marks: Mark[], str: string, x: number, y: number, h: number, room: number, more: Parameters<typeof text>[4] = {}): number {
  for (const l of wrapText(str, h, room, more.bold ? { bold: true } : false)) {
    marks.push(text(l, x, y - h, h, more));
    y -= h * 1.5;
  }
  return y;
}

export interface Paper {
  w: number;
  h: number;
}
export const paperOf = (units: "in" | "mm"): Paper => (units === "in" ? { w: 914.4, h: 609.6 } : { w: 841, h: 594 });
export const MARGIN = 10;
export const STRIP = 70;
/** Where the content of a sheet goes. */
export const roomOf = (p: Paper) => ({ x0: MARGIN + 6, y0: MARGIN + 6, x1: p.w - MARGIN - STRIP - 6, y1: p.h - MARGIN - 6 });

export interface Strip {
  company?: string;
  address?: string;
  phone?: string;
  logo?: string;
  log: { rev: string; date: string; what: string }[];
  title: string;
  job: string;
  jobAddress?: string;
  drawnBy?: string;
  ref?: string;
  scale: string;
  date: string;
  number: string;
  revision: string;
}

/** The frame and the strip down the right edge, its words turned to be read from the right side. */
export function frame(paper: Paper, s: Strip): Mark[] {
  const marks: Mark[] = [];
  const { w: W, h: H } = paper;
  const x = W - MARGIN - STRIP;
  marks.push(stroke(rect(MARGIN, MARGIN, W - 2 * MARGIN, H - 2 * MARGIN), 0.9), line(x, MARGIN, x, H - MARGIN, 0.9));
  // Boxes from the top down. Words run upwards, one line beside the other from left to right.
  let top = H - MARGIN;
  const box = (tall: number) => {
    const b = top - tall;
    marks.push(line(x, b, W - MARGIN, b, 0.5));
    const at = { bottom: b, top, tall };
    top = b;
    return at;
  };
  const turned = (str: string, column: number, at: { bottom: number; tall: number }, h: number, more: { bold?: boolean; color?: string } = {}) => {
    const f = fit(str, h, at.tall - 6, more.bold);
    marks.push(text(f.str, x + column, at.bottom + at.tall / 2, f.h, { ...more, align: "center", turned: true }));
  };
  const unit = (H - 2 * MARGIN) / 590;

  const who = box(118 * unit);
  if (s.logo) {
    const size = logoSize(s.logo);
    if (size) {
      // Turned as the words are: the picture's width runs upwards.
      const k = Math.min((who.tall - 10) / size.w, 34 / size.h);
      const [lw, lh] = [size.w * k, size.h * k];
      const bx = x + 8;
      const by = who.bottom + (who.tall - lw) / 2;
      const at: [Vec2, Vec2, Vec2] = [{ x: bx + lh, y: by }, { x: bx + lh, y: by + lw }, { x: bx, y: by }];
      marks.push({ t: "image", href: s.logo, at, rings: [rect(bx, by, lh, lw)], opacity: 1 });
    }
  }
  if (s.company) turned(s.company, s.logo ? 50 : 22, who, 7, { bold: true });
  if (s.address) turned(s.address, 58, who, 3.2);
  if (s.phone) turned(s.phone, 65, who, 3.2);

  const log = box(125 * unit);
  turned("SUBMITTAL DATES AND LOG", 66, log, 3.2, { bold: true });
  // Columns: rev, date, what; the rows stand beside one another.
  const cols: [number, string][] = [[0.0, "REV"], [0.12, "DATE"], [0.38, "DESCRIPTION"]];
  const tall = log.tall - 6;
  for (const [f, name] of cols) marks.push(text(name, x + 56, log.bottom + 3 + f * tall, SMALL, { bold: true, turned: true }));
  marks.push(line(x + 58, log.bottom, x + 58, log.top, 0.25));
  s.log.slice(-6).forEach((r, i) => {
    const cx = x + 48 - i * 7;
    marks.push(text(r.rev, cx, log.bottom + 3, SMALL, { turned: true }), text(r.date, cx, log.bottom + 3 + 0.12 * tall, SMALL, { turned: true }), text(fit(r.what, SMALL, tall * 0.6).str, cx, log.bottom + 3 + 0.38 * tall, SMALL, { turned: true }));
  });

  const sheet = box(80 * unit);
  marks.push(text("SHEET TITLE:", x + 12, sheet.bottom + sheet.tall / 2, SMALL, { align: "center", turned: true }));
  turned(s.title, 46, sheet, 9, { bold: true });

  const job = box(130 * unit);
  turned(s.job, s.jobAddress ? 36 : 44, job, 11, { bold: true });
  if (s.jobAddress) turned(s.jobAddress, 50, job, 4.5, { bold: true });

  const by = box(55 * unit);
  [["DWN.", s.drawnBy ?? ""], ["CHK.", ""], ["SCALE:", s.scale], ["DATE:", s.date], ["REF. NO.", s.ref ?? ""]].forEach(([name, v], i) => {
    const cx = x + 10 + i * 13;
    marks.push(text(name, cx, by.bottom + 3, SMALL, { bold: true, turned: true }));
    const f = fit(v, 3.4, by.tall - 6 - widthOf(name, SMALL, true) - 4);
    marks.push(text(f.str, cx, by.bottom + 6 + widthOf(name, SMALL, true), f.h, { turned: true }));
    if (i) marks.push(line(cx - 8, by.bottom, cx - 8, by.top, 0.18));
  });

  const no = box(45 * unit);
  turned(s.number, 46, no, 24, { bold: true });
  const rev = { bottom: MARGIN, tall: top - MARGIN };
  turned(`REVISION ${s.revision}`, 40, rev, 4.5, { bold: true });
  return marks;
}

/** Width and height in pixels of a PNG or JPEG data URL. */
export function logoSize(href: string): { w: number; h: number } | null {
  const m = /^data:image\/(png|jpe?g);base64,(.*)$/s.exec(href);
  if (!m) return null;
  let raw: string;
  try {
    raw = atob(m[2].slice(0, 200000));
  } catch {
    return null;
  }
  const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  if (m[1] === "png") {
    if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null;
    const view = new DataView(bytes.buffer);
    const [w, h] = [view.getUint32(16), view.getUint32(20)];
    return w > 0 && h > 0 ? { w, h } : null;
  }
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  for (let i = 2; i + 1 < bytes.length; ) {
    if (bytes[i] !== 0xff) { i++; continue; }
    while (i + 1 < bytes.length && bytes[i + 1] === 0xff) i++;
    if (i + 1 >= bytes.length) break;
    const k = bytes[i + 1];
    if (k === 0xd8 || k === 0xd9 || k === 0x00 || k === 0x01 || (k >= 0xd0 && k <= 0xd7)) { i += 2; continue; }
    if (i + 3 >= bytes.length) break;
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (len < 2) break;
    if (k >= 0xc0 && k <= 0xcf && k !== 0xc4 && k !== 0xc8 && k !== 0xcc) {
      if (i + 8 >= bytes.length) break;
      const [w, h] = [(bytes[i + 7] << 8) | bytes[i + 8], (bytes[i + 5] << 8) | bytes[i + 6]];
      return w > 0 && h > 0 ? { w, h } : null;
    }
    i += 2 + len;
  }
  return null;
}

/** The number of a view in a triangle, its name over a double rule, and where it comes from and at what scale below. */
export function viewTitle(marks: Mark[], x: number, y: number, no: string, name: string, from: string, scale: string, wide: number) {
  const side = 17;
  const high = side * Math.sqrt(0.75);
  marks.push(stroke([{ x, y }, { x: x + side, y }, { x: x + side / 2, y: y + high }], 0.7), text(no, x + side / 2, y + 3, 5.5, { bold: true, align: "center" }));
  const left = x + side + 3;
  const room = wide - side - 3;
  const f = fit(name.toUpperCase(), 5.5, room, true);
  marks.push(text(f.str, left, y + 9, f.h, { bold: true }), line(left - 1, y + 7.4, x + wide, y + 7.4, 0.7), line(left - 1, y + 6.2, x + wide, y + 6.2, 0.25));
  const re = fit(`RE: ${from}`, SMALL, room * 0.6);
  marks.push(text(re.str, left, y + 2, re.h), text(`SCALE: ${scale}`, x + wide, y + 2, SMALL, { align: "right" }));
}

/** How high a row of a table is: cells may hold several lines. */
export const rowHeight = (cells: string[], row = 6.4, h = 3.2) => Math.max(row, Math.max(...cells.map((c) => c.split("\n").length)) * h * 1.45 + 1.8);

/** A table with a heading row on a grey ground. `x` is its left edge, `y` its top. Gives back where it ends. */
export function table(marks: Mark[], x: number, y: number, widths: number[], rows: string[][], o: { bold?: number[]; right?: number[]; row?: number; h?: number; head?: boolean } = {}): number {
  const h = o.h ?? 3.2;
  const total = widths.reduce((a, b) => a + b, 0);
  const head = o.head ?? true;
  marks.push(line(x, y, x + total, y, 0.35));
  rows.forEach((cells, i) => {
    const row = rowHeight(cells, o.row, h);
    y -= row;
    if (head && i === 0) marks.push(fill(rect(x, y, total, row), "#e8e8e8"));
    let cx = x;
    cells.forEach((c, k) => {
      const bold = (head && i === 0) || o.bold?.includes(i);
      const right = o.right?.includes(k);
      c.split("\n").forEach((part, n, all) => {
        if (!part) return;
        const f = fit(part, h, widths[k] - 2, bold);
        const base = y + (row - all.length * h * 1.45) / 2 + (all.length - 1 - n) * h * 1.45 + 1;
        marks.push(text(f.str, right ? cx + widths[k] - 1 : cx + 1, base, f.h, { bold, ...(right ? { align: "right" as const } : {}) }));
      });
      cx += widths[k];
    });
    const strong = i === rows.length - 1 || (head && i === 0);
    marks.push(line(x, y, x + total, y, strong ? 0.35 : 0.13, strong ? INK : GRAY));
  });
  return y;
}

/** The box to answer in. */
export function signatureBox(marks: Mark[], x: number, y: number, wide: number, check = "Nothing is made until this is signed. Check the sizes, colors and counts, mark any change on the sheets, and tick one box."): number {
  const top = y;
  let at = top - 6;
  at = para(marks, "ANSWER OF THE APPROVER", x + 4, at, 4.5, wide - 8, { bold: true });
  at = para(marks, check, x + 4, at - 1, 3.2, wide - 8);
  at -= 3;
  for (const answer of ["APPROVED", "APPROVED WITH THE CHANGES MARKED", "NOT APPROVED, CHANGE AND SEND AGAIN"]) {
    marks.push(stroke(rect(x + 4, at - 5, 5, 5), 0.35), text(answer, x + 12, at - 4, 3.6, { bold: true }));
    at -= 9;
  }
  at -= 3;
  for (const name of ["NAME", "COMPANY", "SIGNATURE", "DATE"]) {
    marks.push(text(name, x + 4, at - 6, SMALL), line(x + 30, at - 7, x + wide - 4, at - 7, 0.25));
    at -= 12;
  }
  at -= 3;
  marks.push(text("STAMP", x + 4, at - 4, SMALL, { color: GRAY }));
  at -= 45;
  marks.push(stroke(rect(x, at, wide, top - at), 0.5));
  return at;
}

export const sheetOf = (paper: Paper, marks: Mark[]): PaperSheet => ({ dl: { marks, bbox: null }, paper });
