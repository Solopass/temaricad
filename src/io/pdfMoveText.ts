// Moves a word of a PDF page to another place on it, with the box drawn around it. Nothing is painted over: the drawing
// operators of that word get another place, so its font, its size and everything else on the page stay as they are.
// Wherever it isn't certain which operators belong to the word, the word can't be moved.
import type { BBox } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { Lexer, latin } from "./pdfRead";

type M = readonly number[];
/** First `a`, then `b`. */
const by = (a: M, b: M): M => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
const to = (m: M, x: number, y: number): Vec2 => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });
const inverse = (m: M): M => {
  const d = m[0] * m[3] - m[1] * m[2];
  return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
};
const around = (a: BBox, b: BBox): BBox => ({ minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) });
const common = (a: BBox, b: BBox): BBox => ({ minX: Math.max(a.minX, b.minX), minY: Math.max(a.minY, b.minY), maxX: Math.min(a.maxX, b.maxX), maxY: Math.min(a.maxY, b.maxY) });
/** A path can have more points than a call can have arguments. */
const boxOf = (ps: Vec2[]): BBox => ps.reduce((b, p) => around(b, { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }), NOTHING);
const grown = (b: BBox, d: number): BBox => ({ minX: b.minX - d, minY: b.minY - d, maxX: b.maxX + d, maxY: b.maxY + d });
const within = (a: BBox, b: BBox) => a.minX >= b.minX && a.maxX <= b.maxX && a.minY >= b.minY && a.maxY <= b.maxY;
const has = (b: BBox, p: Vec2) => p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY;
const middle = (b: BBox): Vec2 => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
const sides = (b: BBox) => [b.maxX - b.minX, b.maxY - b.minY].sort((a, c) => a - c);
const NOTHING: BBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
const EVERYWHERE: BBox = { minX: -Infinity, minY: -Infinity, maxX: Infinity, maxY: Infinity };

/** What limits the drawing: a box, or null for a shape that isn't one. */
type Clip = BBox | null;
interface Item {
  /** Where its operators start and end. */
  from: number;
  to: number;
  m: M;
  clip: Clip;
}
/** Text from one placing to the next. */
interface Run extends Item {
  at: Vec2;
  line: M;
  /** It is drawn as plain letters, placed by itself. */
  plain: boolean;
}
interface Path extends Item {
  box: BBox;
  parts: BBox[];
}
export interface PageItems {
  runs: Run[];
  paths: Path[];
}

/** Goes on after the bytes of a small picture: up to an EI with only plain text after it. */
export function skipPicture(x: Lexer) {
  for (x.p++; x.p < x.b.length; x.p++) if (/^\sEI(\s[\s\x20-\x7e]*)?$/.test(latin(x.b, x.p, Math.min(x.b.length, x.p + 12)))) break;
  x.p += 3;
}

const BUILD = new Set(["m", "l", "c", "v", "y", "re", "h"]);
const PAINT = new Set(["S", "s", "f", "F", "f*", "B", "B*", "b", "b*"]);

/** The texts and shapes of a page's contents. `start` leads from the page's coordinates to those that words are given in. */
export function pageItems(content: Uint8Array, start: M): PageItems {
  const x = new Lexer(content);
  const runs: Run[] = [];
  const paths: Path[] = [];
  let g = { m: start, clip: EVERYWHERE as Clip, leading: 0, mode: 0 };
  const saved: (typeof g)[] = [];
  let [text, line]: M[] = [[1, 0, 0, 1, 0, 0], [1, 0, 0, 1, 0, 0]];
  let run: Run | null = null;
  let row: Vec2[] = [];
  let parts: Vec2[][] = [];
  let begun = -1;
  let clips = false;
  let args: string[] = [];
  let from = -1;
  const num = (i: number) => Number(args[args.length - i]);
  const place = (m: M) => {
    line = text = m;
    run = null;
  };
  const down = (dx: number, dy: number) => place(by([1, 0, 0, 1, dx, dy], line));
  const show = (plain: boolean) => {
    if (run) {
      run.to = x.p;
      run.plain &&= plain && !g.mode;
      return;
    }
    run = { from, to: x.p, m: g.m, clip: g.clip, at: to(by(text, g.m), 0, 0), line, plain: plain && !g.mode };
    runs.push(run);
  };
  const point = (px: number, py: number) => void row.push(to(g.m, px, py));
  const endPath = (paints: boolean) => {
    if (row.length) parts.push(row);
    if (parts.length) {
      const boxes = parts.map(boxOf);
      const box = boxes.reduce(around);
      if (paints) paths.push({ from: begun, to: clips ? -1 : x.p, m: g.m, clip: g.clip, box, parts: boxes });
      if (clips) {
        const e = 1e-3 * (1 + sides(box)[1]);
        const near = (a: number, b: number) => Math.abs(a - b) < e;
        const square = parts.length === 1 && parts[0].every((p) => (near(p.x, box.minX) || near(p.x, box.maxX)) && (near(p.y, box.minY) || near(p.y, box.maxY))) && [box.minX, box.maxX].every((x) => [box.minY, box.maxY].every((y) => parts[0].some((p) => near(p.x, x) && near(p.y, y))));
        const c = g.clip;
        g = { ...g, clip: square && c ? common(box, c) : null };
      }
    }
    [row, parts, begun, clips] = [[], [], -1, false];
  };
  for (;;) {
    x.skip();
    const at = x.p;
    const t = x.token();
    if (!t) break;
    if (from < 0) from = at;
    if (/^[-+.\d(<>[\]/]/.test(t)) {
      args.push(t);
      continue;
    }
    if (BUILD.has(t) && begun < 0) begun = from;
    if (t === "q") saved.push(g);
    else if (t === "Q") g = saved.pop() ?? g;
    else if (t === "cm") g = { ...g, m: by([6, 5, 4, 3, 2, 1].map(num), g.m) };
    else if (t === "BT") place([1, 0, 0, 1, 0, 0]);
    else if (t === "ET") run = null;
    else if (t === "Tm") place([6, 5, 4, 3, 2, 1].map(num));
    else if (t === "Td") down(num(2), num(1));
    else if (t === "TD") {
      g = { ...g, leading: -num(1) };
      down(num(2), num(1));
    } else if (t === "TL") g = { ...g, leading: num(1) };
    else if (t === "T*") down(0, -g.leading);
    else if (t === "Tr") g = { ...g, mode: num(1) };
    else if (t === "Tj" || t === "TJ") show(true);
    else if (t === "'" || t === '"') {
      down(0, -g.leading);
      show(false);
    } else if (t === "m") {
      if (row.length) parts.push(row);
      row = [];
      point(num(2), num(1));
    } else if (t === "l") point(num(2), num(1));
    else if (t === "c") for (const i of [6, 4, 2]) point(num(i), num(i - 1));
    else if (t === "v" || t === "y") for (const i of [4, 2]) point(num(i), num(i - 1));
    else if (t === "re") {
      if (row.length) parts.push(row);
      const [a, b, w, h] = [4, 3, 2, 1].map(num);
      row = [];
      for (const [p, q] of [[a, b], [a + w, b], [a + w, b + h], [a, b + h]]) point(p, q);
      parts.push(row);
      row = [];
    } else if (t === "W" || t === "W*") clips = true;
    else if (PAINT.has(t)) endPath(true);
    else if (t === "n") endPath(false);
    else if (t === "ID") skipPicture(x);
    args = [];
    from = -1;
  }
  return { runs, paths };
}

/** A word that can be moved. */
export interface HeldWord {
  runs: Run[];
  paths: Path[];
  /** With the box around it. */
  box: BBox;
  /** Shapes a little larger around it, which stay. When one isn't the panel it stands on, it is a frame that would be left empty. */
  loose: BBox[];
  /** Outside of this it would be cut off. */
  room: BBox;
}

/** The operators that draw `word` and nothing else. Null when that isn't certain. `words`: the places of all words of the page. */
export function holdWord(items: PageItems, word: BBox, words: BBox[]): HeldWord | null {
  const high = sides(word)[0];
  const flat = word.maxX - word.minX >= word.maxY - word.minY;
  const near = grown(word, 0.15 * high);
  const others = words.filter((w) => w !== word);
  // Another word below it, or one written twice.
  if (others.some((w) => has(near, middle(w)) || has(w, middle(word)))) return null;
  const runs = items.runs.filter((r) => has(near, r.at));
  if (!runs.length || !runs.every((r) => r.plain)) return null;
  // Words in line with it that don't start anywhere may be written by the same operator.
  const [c, k] = [middle(word), flat ? ("y" as const) : ("x" as const)];
  for (const w of others) {
    if (Math.abs(middle(w)[k] - c[k]) > 0.6 * high) continue;
    const own = grown(w, 0.15 * sides(w)[0]);
    if (!items.runs.some((r) => !runs.includes(r) && has(own, r.at))) return null;
  }
  // Boxes behind numbers are often all as wide as the longest one needs.
  const [far, close] = [2 * high, 0.9 * high];
  const about = flat ? { minX: word.minX - far, minY: word.minY - close, maxX: word.maxX + far, maxY: word.maxY + close } : { minX: word.minX - close, minY: word.minY - far, maxX: word.maxX + close, maxY: word.maxY + far };
  const frame = grown(word, 4 * high);
  const loose: BBox[] = [];
  const core = grown(word, -0.2 * high);
  const paths: Path[] = [];
  let bits = 0;
  for (const p of items.paths) {
    if (!within(p.box, about)) {
      // A box around the word that is drawn together with other shapes.
      if (within(p.box, frame) && within(core, p.box)) loose.push(p.box);
      if (p.parts.length > 1 && p.parts.some((b) => within(b, about) && within(core, b))) return null;
      continue;
    }
    if (within(core, p.box)) {
      if (p.to < 0) return null;
      paths.push(p);
    } else {
      const [thin, long] = sides(p.box);
      // A line under it, or the upper side of a frame.
      if ((flat ? p.box.maxX - p.box.minX : p.box.maxY - p.box.minY) > 0.5 * sides(word)[1]) return null;
      if (thin < 0.5 * long) bits++;
    }
  }
  // A frame in pieces.
  if (bits > 3) return null;
  const box = paths.map((p) => p.box).reduce(around, word);
  if (others.some((w) => has(box, middle(w)))) return null;
  let room = EVERYWHERE;
  for (const { clip } of [...runs, ...paths]) {
    if (!clip) return null;
    room = common(room, clip);
  }
  return { runs, paths, box, loose, room };
}

const exact = (v: number) => String(Number(v.toFixed(6)));

/** The contents with those words moved by `by`. */
export function moveWords(content: Uint8Array, moves: { word: HeldWord; by: Vec2 }[]): Uint8Array {
  const add: { at: number; text: string }[] = [];
  for (const { word, by: d } of moves) {
    const shift = (m: M): Vec2 => {
      const i = inverse(m);
      return { x: i[0] * d.x + i[2] * d.y, y: i[1] * d.x + i[3] * d.y };
    };
    for (const r of word.runs) {
      const s = shift(r.m);
      const line = (x: number, y: number) => ` ${[...r.line.slice(0, 4), r.line[4] + x, r.line[5] + y].map(exact).join(" ")} Tm `;
      // Afterwards the line starts where it did, for what is placed from there.
      add.push({ at: r.from, text: line(s.x, s.y) }, { at: r.to, text: line(0, 0) });
    }
    for (const p of word.paths) {
      const s = shift(p.m);
      add.push({ at: p.from, text: ` q 1 0 0 1 ${exact(s.x)} ${exact(s.y)} cm ` }, { at: p.to, text: " Q " });
    }
  }
  add.sort((a, b) => a.at - b.at);
  const out = new Uint8Array(content.length + add.reduce((n, a) => n + a.text.length, 0));
  let [from, at] = [0, 0];
  for (const a of add) {
    out.set(content.subarray(from, a.at), at);
    at += a.at - from;
    from = a.at;
    for (let i = 0; i < a.text.length; i++) out[at++] = a.text.charCodeAt(i);
  }
  out.set(content.subarray(from), at);
  return out;
}
