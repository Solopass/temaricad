// Adds a drawing on top of a page of an existing PDF, and moves words of that page out of its way when asked to. The file stays as it is, byte for byte; what is new goes after its
// end, with a new version of that one page (an "incremental update", as PDF programs do it themselves).
import type { BBox } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { type HeldWord, type PageItems, holdWord, moveWords, pageItems, skipPicture } from "./pdfMoveText";
import { type Dict, Lexer, PdfFile, type PdfPageAt, PdfProblem, type Val, decoded, latin, write } from "./pdfRead";
import { type PdfResources, pdfBytes, n, resourceDict, streamObject } from "./pdfWriter";

export interface PageSize {
  /** Points of paper as the page is seen, turned the way it is shown. */
  width: number;
  height: number;
}
export interface WordMove {
  word: HeldWord;
  by: Vec2;
}
export interface OpenPage extends PageSize {
  pages: number;
  /** The file has a digital signature, which will say that it was changed. */
  signed: boolean;
  /** The file with these drawing operators on the page. They are in points from the lower left corner of what is seen. */
  add(ops: string[], look: PdfResources, moves?: WordMove[]): Uint8Array;
  /** One of the page's `words`, given as places in the same points, to be moved. Null when that can't be done safely. */
  hold(word: BBox, words: BBox[]): HeldWord | null;
}

/** Opens page `page` (from 1) to draw on it. Throws a PdfProblem with what is wrong. */
export function openPage(bytes: Uint8Array, page: number): OpenPage {
  const file = new PdfFile(bytes);
  const all = file.pages();
  const at = all[page - 1];
  if (!at) throw new PdfProblem(`That PDF has only ${all.length} page${all.length === 1 ? "" : "s"}, and page ${page} is the one behind the drawing.`);
  const view = seen(file, at);
  const form = file.dict(file.dict(file.trailer.get("/Root")).get("/AcroForm"));
  const own = contentsOf(file, at);
  let items: PageItems | null = null;
  const hold = (word: BBox, words: BBox[]) => {
    if (!own.whole) return null;
    const [a, b, c, d, e, f] = view.matrix;
    const s = a * d - b * c;
    items ??= pageItems(own.whole, [d / s, -b / s, -c / s, a / s, (c * f - d * e) / s, (b * e - a * f) / s]);
    return holdWord(items, word, words);
  };
  return { hold, width: view.width, height: view.height, pages: all.length, signed: (Number(file.resolve(form.get("/SigFlags"))) & 1) === 1, add: (ops, look, moves = []) => updated(file, at, own, view, ops, look, moves) };
}

type Box = [number, number, number, number];

/** What shows of a page: the same rules as pdf.js, which drew the picture behind the drawing. */
function seen(file: PdfFile, page: PdfPageAt) {
  const box = (key: string): Box | null => {
    const v = page.get(key);
    const b = Array.isArray(v) && v.length === 4 ? v.map((q) => Number(file.resolve(q))) : [];
    if (b.length !== 4 || !b.every(Number.isFinite)) return null;
    const out: Box = [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])];
    return out[2] > out[0] && out[3] > out[1] ? out : null;
  };
  const media = box("/MediaBox") ?? [0, 0, 612, 792];
  const crop = box("/CropBox") ?? media;
  const both: Box = [Math.max(media[0], crop[0]), Math.max(media[1], crop[1]), Math.min(media[2], crop[2]), Math.min(media[3], crop[3])];
  const [x0, y0, x1, y1] = both[2] > both[0] && both[3] > both[1] ? both : media;
  const turn = Number(page.get("/Rotate") ?? 0);
  const rotate = turn % 90 === 0 ? ((turn % 360) + 360) % 360 : 0;
  const unit = Number(file.resolve(page.dict.get("/UserUnit"))) || 1;
  const u = unit > 0 ? unit : 1;
  const [w, h] = [(x1 - x0) * u, (y1 - y0) * u];
  const k = 1 / u;
  // From points as the page is seen to the page's own coordinates.
  const matrix = { 0: [k, 0, 0, k, x0, y0], 90: [0, k, -k, 0, x1, y0], 180: [-k, 0, 0, -k, x1, y1], 270: [0, -k, k, 0, x0, y1] }[rotate]!;
  return { width: rotate % 180 ? h : w, height: rotate % 180 ? w : h, matrix };
}

/**
 * What the page's own drawing leaves open: `open` saved states it never puts back, and the places where it puts one back
 * that was never saved. Readers skip those, which they could no longer do inside our own q and Q.
 */
export function balance(content: Uint8Array): { open: number; extra: number[] } {
  const x = new Lexer(content);
  let open = 0;
  const extra: number[] = [];
  for (let t = x.token(); t; t = x.token()) {
    if (t === "q") open++;
    else if (t === "Q") {
      if (open) open--;
      else extra.push(x.p - 1);
    } else if (t === "ID") skipPicture(x);
  }
  return { open, extra };
}

interface Contents {
  /** As the page names them. */
  list: Val[];
  /** All of them, readable. Null when they are packed in a rare way. */
  whole: Uint8Array | null;
  /** Something had to be put right in it. */
  mended: boolean;
  /** Saved states it leaves open. */
  open: number;
}
function contentsOf(file: PdfFile, page: PdfPageAt): Contents {
  const own = page.dict.get("/Contents");
  const list = own === undefined ? [] : Array.isArray(file.resolve(own)) ? (file.resolve(own) as Val[]) : [own];
  const parts = list.map((ref) => {
    const s = file.stream(ref);
    return s ? decoded(s, (v) => file.resolve(v)) : null;
  });
  // Contents packed in a rare way are taken to be in order.
  if (!parts.every((p) => p !== null)) return { list, whole: null, mended: false, open: 0 };
  const whole = joined(parts.flatMap((p) => [p!, Uint8Array.of(10)]));
  const { open, extra } = balance(whole);
  for (const i of extra) whole[i] = 32;
  return { list, whole, mended: extra.length > 0, open };
}

function updated(file: PdfFile, page: PdfPageAt, own: Contents, view: { width: number; height: number; matrix: number[] }, ops: string[], look: PdfResources, moves: WordMove[]): Uint8Array {
  const objects = new Map<number, { gen: number; body: string }>();
  let next = file.size;
  const add = (body: string) => {
    objects.set(next, { gen: 0, body });
    return next++;
  };

  // The drawing is a form of its own, so its fonts and patterns can't clash with those of the page.
  const exact = (v: number) => String(Number(v.toFixed(8)));
  const form = add(streamObject(`/Type /XObject /Subtype /Form /BBox [0 0 ${n(view.width)} ${n(view.height)}] /Matrix [${view.matrix.map(exact).join(" ")}] /Resources ${resourceDict(add, look, true)} `, ops.join("\n"), true));
  const resources: Dict = new Map(file.dict(page.get("/Resources")));
  const pictures: Dict = new Map(file.dict(resources.get("/XObject")));
  let name = "/TemariCad";
  for (let i = 2; pictures.has(name); i++) name = `/TemariCad${i}`;
  pictures.set(name, `${form} 0 R`);
  resources.set("/XObject", pictures);

  // Only a page with something to put right or to move gets new contents.
  const contents = own.whole && (own.mended || moves.length) ? [`${add(streamObject("", latin(moves.length ? moveWords(own.whole, moves) : own.whole), true))} 0 R`] : own.list;
  const before = add(streamObject("", "q"));
  const after = add(streamObject("", `${"Q ".repeat(1 + own.open)}q ${name} Do Q`));
  const dict: Dict = new Map(page.dict);
  dict.set("/Resources", resources);
  dict.set("/Contents", [`${before} 0 R`, ...contents, `${after} 0 R`]);
  objects.set(page.num, { gen: page.gen, body: write(dict) });
  return joined([file.bytes, pdfBytes(tail(file, objects, next))]);
}

function joined(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
  return out;
}

/** The new objects, and an index of them of the same kind as the file's own. */
function tail(file: PdfFile, objects: Map<number, { gen: number; body: string }>, next: number): string {
  const from = file.bytes.length - file.base;
  let out = "\n";
  const rows: { num: number; at: number; gen: number }[] = [];
  for (const [num, { gen, body }] of [...objects].sort((a, b) => a[0] - b[0])) {
    rows.push({ num, at: from + out.length, gen });
    out += `${num} ${gen} obj\n${body}\nendobj\n`;
  }
  const xref = from + out.length;
  if (file.packed) rows.push({ num: next, at: xref, gen: 0 });
  const runs: (typeof rows)[] = [];
  for (const r of rows) {
    const run = runs.at(-1);
    if (run && run.at(-1)!.num === r.num - 1) run.push(r);
    else runs.push([r]);
  }
  const about: Dict = new Map([["/Size", String(next + (file.packed ? 1 : 0))]]);
  for (const k of ["/Root", "/Info", "/ID"]) if (file.trailer.has(k)) about.set(k, file.trailer.get(k)!);
  about.set("/Prev", String(file.start));
  // The second half of the ID stands for this version of the file.
  const id = file.resolve(about.get("/ID"));
  if (Array.isArray(id) && id.length === 2) about.set("/ID", [id[0], `<${pdfPrint(pdfBytes(out)).padEnd(32, "0")}>`]);
  if (file.packed) {
    const bytes = rows.map(({ at, gen }) => String.fromCharCode(1, (at >>> 24) & 255, (at >>> 16) & 255, (at >>> 8) & 255, at & 255, (gen >> 8) & 255, gen & 255)).join("");
    about.set("/Type", "/XRef").set("/W", ["1", "4", "2"]).set("/Index", runs.flatMap((r) => [String(r[0].num), String(r.length)])).set("/Length", String(bytes.length));
    out += `${next} 0 obj\n${write(about)}\nstream\n${bytes}\nendstream\nendobj\n`;
  } else {
    // Object 0 is free in every index; some readers count on finding it first.
    out += "xref\n0 1\n0000000000 65535 f \n";
    for (const r of runs) out += `${r[0].num} ${r.length}\n${r.map(({ at, gen }) => `${String(at).padStart(10, "0")} ${String(gen).padStart(5, "0")} n \n`).join("")}`;
    out += `trailer\n${write(about)}\n`;
  }
  return `${out}startxref\n${xref}\n%%EOF\n`;
}

/** A short fingerprint, to tell whether a file is still the same one. Not proof against someone who wants to fool it. */
export function pdfPrint(b: Uint8Array): string {
  let [p, q] = [0xdeadbeef, 0x41c6ce57];
  for (let i = 0; i < b.length; i++) {
    p = Math.imul(p ^ b[i], 2654435761);
    q = Math.imul(q ^ b[i], 1597334677);
  }
  p = Math.imul(p ^ (p >>> 16), 2246822507) ^ Math.imul(q ^ (q >>> 13), 3266489909);
  q = Math.imul(q ^ (q >>> 16), 2246822507) ^ Math.imul(p ^ (p >>> 13), 3266489909);
  return [q, p].map((v) => (v >>> 0).toString(16).padStart(8, "0")).join("");
}
