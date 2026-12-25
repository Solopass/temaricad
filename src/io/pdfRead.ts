// Reads the structure of a PDF: its index, its objects and its pages. pdf.js draws pages but doesn't hand these out.
// Values stay as they are written in the file, so what is not understood here is written back unchanged.
import { unzlibSync } from "fflate";

/** Numbers, names with their /, strings with their brackets and references ("12 0 R") are the text itself. */
export type Val = string | Val[] | Dict;
export type Dict = Map<string, Val>;
export interface Stream {
  dict: Dict;
  data: Uint8Array;
}

/** What is wrong with a file, in words for the person. */
export class PdfProblem extends Error {}
const damaged = () => new PdfProblem("The index of that PDF is damaged, so nothing can be added to it safely. Open it in a PDF program, save a new copy, and use that one.");

const SPACE = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([..."()<>[]{}/%"].map((c) => c.charCodeAt(0)));
const REF = /^(\d+) (\d+) R$/;
const MAX_DEPTH = 100;

export const latin = (b: Uint8Array, from = 0, to = b.length): string => {
  let out = "";
  for (let i = from; i < to; i += 8192) out += String.fromCharCode(...b.subarray(i, Math.min(to, i + 8192)));
  return out;
};

export class Lexer {
  constructor(
    readonly b: Uint8Array,
    public p = 0,
  ) {}

  skip() {
    for (; this.p < this.b.length; this.p++) {
      const c = this.b[this.p];
      if (c === 37) while (this.p + 1 < this.b.length && this.b[this.p + 1] !== 10 && this.b[this.p + 1] !== 13) this.p++;
      else if (!SPACE.has(c)) return;
    }
  }

  /** The next word, or a bracket. "" at the end. */
  token(): string {
    this.skip();
    const from = this.p;
    const c = this.b[this.p];
    if (c === undefined) return "";
    if (c === 40) this.string();
    else if ((c === 60 || c === 62) && this.b[this.p + 1] === c) this.p += 2;
    else if (c === 60) {
      while (this.p < this.b.length && this.b[this.p] !== 62) this.p++;
      this.p++;
    } else if (c !== 47 && DELIM.has(c)) this.p++;
    else for (this.p++; this.p < this.b.length && !SPACE.has(this.b[this.p]) && !DELIM.has(this.b[this.p]); ) this.p++;
    return latin(this.b, from, Math.min(this.p, this.b.length));
  }

  private string() {
    for (let open = 0; this.p < this.b.length; ) {
      const c = this.b[this.p++];
      if (c === 92) this.p++;
      else if (c === 40) open++;
      else if (c === 41 && --open === 0) return;
    }
  }

  value(depth = 0): Val {
    if (depth > MAX_DEPTH) throw damaged();
    const t = this.token();
    if (t === "<<") {
      const out: Dict = new Map();
      for (;;) {
        const key = this.token();
        if (key === ">>") return out;
        if (key[0] !== "/") throw damaged();
        // Letters may be written as #41.
        out.set(key.replace(/#(4[1-9a-f]|5[0-9a]|6[1-9a-f]|7[0-9a])/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))), this.value(depth + 1));
      }
    }
    if (t === "[") {
      const out: Val[] = [];
      for (;;) {
        this.skip();
        if (this.b[this.p] === 93) {
          this.p++;
          return out;
        }
        out.push(this.value(depth + 1));
      }
    }
    if (!t || [">>", ">", "]", ")", "{", "}"].includes(t)) throw damaged();
    if (/^\d+$/.test(t)) {
      const back = this.p;
      const gen = this.token();
      if (/^\d+$/.test(gen) && this.token() === "R") return `${Number(t)} ${Number(gen)} R`;
      this.p = back;
    }
    return t;
  }
}

export const write = (v: Val): string => (typeof v === "string" ? v : Array.isArray(v) ? `[${v.map(write).join(" ")}]` : `<< ${[...v].map(([k, x]) => `${k} ${write(x)}`).join(" ")} >>`);

type Place = { at: number } | { within: number; index: number } | null;

export interface PdfPageAt {
  num: number;
  gen: number;
  dict: Dict;
  /** What the page has of its own or from the pages above it. */
  get(key: string): Val | undefined;
}

export class PdfFile {
  private readonly places = new Map<number, Place>();
  private readonly packs = new Map<number, Val[]>();
  /** The newest trailer, with what older ones add. */
  readonly trailer: Dict = new Map();
  /** Where the newest index starts, as the file writes it. */
  readonly start: number;
  /** Bytes before the PDF itself, which its offsets don't count. */
  readonly base: number;
  /** The newest index is a stream, so the next one must be, too. */
  readonly packed: boolean;
  /** The first object number that is free. */
  readonly size: number;

  constructor(readonly bytes: Uint8Array) {
    const from = Math.max(0, bytes.length - 2048);
    const tail = latin(bytes, from);
    const m = /startxref\s+(\d+)(?![\s\S]*startxref)/.exec(tail);
    if (!m) throw damaged();
    this.start = Number(m[1]);
    const head = latin(bytes, 0, 1024).indexOf("%PDF-");
    this.base = this.indexAt(this.start) ? 0 : head;
    if (this.base < 0 || !this.indexAt(this.start + this.base)) throw damaged();
    this.packed = new Lexer(bytes, this.start + this.base).token() !== "xref";
    const seen = new Set<number>();
    const next = [this.start];
    while (next.length) {
      const at = next.shift()!;
      if (seen.has(at)) continue;
      seen.add(at);
      const t = this.section(at + this.base);
      for (const [k, v] of t) if (!this.trailer.has(k)) this.trailer.set(k, v);
      for (const k of ["/XRefStm", "/Prev"]) {
        const v = t.get(k);
        if (typeof v === "string" && /^\d+$/.test(v)) next.push(Number(v));
      }
    }
    if (this.trailer.has("/Encrypt")) throw new PdfProblem("That PDF is protected (encrypted), so nothing can be added to it. Ask for a copy without protection, or make one with a PDF program if you are allowed to.");
    this.size = Math.max(Number(this.trailer.get("/Size")) || 0, ...[...this.places.keys()].reduce((a, k) => (k >= a[0] ? [k + 1] : a), [1]));
  }

  private indexAt(at: number): boolean {
    if (at < 0 || at >= this.bytes.length) return false;
    const x = new Lexer(this.bytes, at);
    const t = x.token();
    return t === "xref" || (/^\d+$/.test(t) && /^\d+$/.test(x.token()) && x.token() === "obj");
  }

  private put(num: number, place: Place) {
    if (!this.places.has(num)) this.places.set(num, place);
  }

  /** Reads one index; older ones only add what newer ones don't have. */
  private section(at: number): Dict {
    if (!this.indexAt(at)) throw damaged();
    const x = new Lexer(this.bytes, at);
    if (x.token() === "xref") {
      for (;;) {
        const t = x.token();
        if (t === "trailer") break;
        let first = Number(t);
        const count = Number(x.token());
        if (!Number.isInteger(first) || !Number.isInteger(count)) throw damaged();
        for (let i = 0; i < count; i++) {
          const [offset, gen, kind] = [Number(x.token()), x.token(), x.token()];
          if ((kind !== "n" && kind !== "f") || !Number.isInteger(offset)) throw damaged();
          // Some programs count from 1 but still write the free object 0.
          if (i === 0 && first === 1 && kind === "f" && gen === "65535") first = 0;
          this.put(first + i, kind === "n" ? { at: offset } : null);
        }
      }
      const t = x.value();
      if (!(t instanceof Map)) throw damaged();
      return t;
    }
    const s = this.objectAt(at);
    const data = isStream(s) ? decoded(s, (v) => v) : null;
    if (!isStream(s) || !data) throw damaged();
    const w = s.dict.get("/W");
    if (!Array.isArray(w) || w.length < 3) throw damaged();
    const [a, b, c] = w.map(Number);
    const index = s.dict.get("/Index") ?? ["0", s.dict.get("/Size") ?? "0"];
    if (!Array.isArray(index) || !(a >= 0 && b > 0 && c >= 0)) throw damaged();
    const num = (from: number, n: number) => data.subarray(from, from + n).reduce((v, q) => v * 256 + q, 0);
    let p = 0;
    for (let i = 0; i + 1 < index.length; i += 2)
      for (let k = 0; k < Number(index[i + 1]) && p + a + b + c <= data.length; k++, p += a + b + c) {
        const kind = a ? num(p, a) : 1;
        const second = num(p + a, b);
        this.put(Number(index[i]) + k, kind === 1 ? { at: second } : kind === 2 ? { within: second, index: num(p + a + b, c) } : null);
      }
    return s.dict;
  }

  /** The object written at this place, whatever its number unless `num` says which it must be. */
  private objectAt(at: number, num?: number): Val | Stream {
    const x = new Lexer(this.bytes, at);
    const n = x.token();
    x.token();
    if (x.token() !== "obj" || (num !== undefined && Number(n) !== num)) throw damaged();
    const v = x.value();
    if (!(v instanceof Map)) return v;
    if (x.token() !== "stream") return v;
    let from = x.p;
    if (this.bytes[from] === 13) from++;
    if (this.bytes[from] === 10) from++;
    const length = Number(this.resolve(v.get("/Length")));
    if (length >= 0 && new Lexer(this.bytes, from + length).token() === "endstream") return { dict: v, data: this.bytes.subarray(from, from + length) };
    // A wrong length: up to where it says it ends.
    const word = "endstream";
    for (let i = from; i + word.length <= this.bytes.length; i++) {
      if (this.bytes[i] === 101 && latin(this.bytes, i, i + word.length) === word) return { dict: v, data: this.bytes.subarray(from, i) };
    }
    throw damaged();
  }

  /** An object by its number; undefined when the file has none. */
  object(num: number): Val | Stream | undefined {
    const place = this.places.get(num);
    if (!place) return undefined;
    if ("at" in place) return this.objectAt(place.at + this.base, num);
    let pack = this.packs.get(place.within);
    if (!pack) {
      const home = this.places.get(place.within);
      const s = home && "at" in home ? this.objectAt(home.at + this.base, place.within) : undefined;
      const data = isStream(s) ? decoded(s, (v) => this.resolve(v)) : null;
      if (!isStream(s) || !data) throw damaged();
      const x = new Lexer(data);
      const first = Number(this.resolve(s.dict.get("/First")));
      const starts = Array.from({ length: Number(this.resolve(s.dict.get("/N"))) || 0 }, () => (x.token(), Number(x.token())));
      pack = starts.map((q) => new Lexer(data, first + q).value());
      this.packs.set(place.within, pack);
    }
    return pack[place.index];
  }

  /** The value itself, following references. A stream is not a value. */
  resolve(v: Val | undefined): Val | undefined {
    for (let i = 0; i < 20; i++) {
      const m = typeof v === "string" && REF.exec(v);
      if (!m) return v === "null" ? undefined : v;
      const o = this.object(Number(m[1]));
      if (isStream(o)) return undefined;
      v = o;
    }
    return undefined;
  }
  dict(v: Val | undefined): Dict {
    const d = this.resolve(v);
    return d instanceof Map ? d : new Map();
  }
  stream(v: Val): Stream | undefined {
    const m = typeof v === "string" && REF.exec(v);
    const o = m && this.object(Number(m[1]));
    return o && isStream(o) ? o : undefined;
  }

  /** Every page in order, up to page `last`. */
  pages(last = Infinity): PdfPageAt[] {
    const out: PdfPageAt[] = [];
    const seen = new Set<string>();
    const walk = (ref: Val, above: Dict[]) => {
      if (out.length >= last) return;
      const m = typeof ref === "string" && REF.exec(ref);
      if (!m || above.length > MAX_DEPTH) throw damaged();
      const dict = this.dict(ref);
      const kids = this.resolve(dict.get("/Kids"));
      if (Array.isArray(kids) && this.resolve(dict.get("/Type")) !== "/Page") {
        if (seen.has(ref as string)) throw damaged();
        seen.add(ref as string);
        for (const k of kids) walk(k, [dict, ...above]);
      } else if (dict.size) out.push({ num: Number(m[1]), gen: Number(m[2]), dict, get: (key) => [dict, ...above].map((d) => this.resolve(d.get(key))).find((v) => v !== undefined) });
    };
    walk(this.dict(this.trailer.get("/Root")).get("/Pages") ?? "", []);
    return out;
  }
}

const isStream = (v: unknown): v is Stream => !!v && typeof v === "object" && "data" in v;

/** A stream unpacked. Null when it is packed in a way that isn't read here. */
export function decoded(s: Stream, resolve: (v: Val | undefined) => Val | undefined): Uint8Array | null {
  if (s.dict.has("/F")) return null; // its contents are in another file
  const list = (v: Val | undefined): (Val | undefined)[] => {
    const r = resolve(v);
    return r === undefined ? [] : Array.isArray(r) ? r.map(resolve) : [r];
  };
  const filters = list(s.dict.get("/Filter"));
  const parms = list(s.dict.get("/DecodeParms"));
  let data: Uint8Array = s.data;
  try {
    for (const [i, f] of filters.entries()) {
      if (f === "/ASCII85Decode" || f === "/A85") data = ascii85(data);
      else if (f === "/FlateDecode" || f === "/Fl") {
        data = unzlibSync(data);
        const p = parms[i];
        const num = (k: string, or: number) => (p instanceof Map ? Number(resolve(p.get(k)) ?? or) : or);
        const predictor = num("/Predictor", 1);
        if (predictor >= 10) data = unpredicted(data, num("/Columns", 1), Math.max(1, (num("/Colors", 1) * num("/BitsPerComponent", 8)) >> 3));
        else if (predictor !== 1) return null;
      } else return null;
    }
    return data;
  } catch {
    return null;
  }
}

function ascii85(b: Uint8Array): Uint8Array {
  const out: number[] = [];
  let group: number[] = [];
  const flush = () => {
    const n = group.length;
    let v = [...group, 84, 84, 84, 84].slice(0, 5).reduce((a, d) => a * 85 + d, 0);
    const four = [0, 0, 0, 0];
    for (let i = 3; i >= 0; i--) [four[i], v] = [v % 256, Math.floor(v / 256)];
    out.push(...four.slice(0, n - 1));
    group = [];
  };
  for (const c of b) {
    if (c === 126) break;
    if (c === 122 && !group.length) out.push(0, 0, 0, 0);
    else if (c >= 33 && c <= 117) {
      group.push(c - 33);
      if (group.length === 5) flush();
    }
  }
  if (group.length > 1) flush();
  return Uint8Array.from(out);
}

/** Undoes the PNG filters, for rows of `columns` bytes. */
function unpredicted(b: Uint8Array, columns: number, step: number): Uint8Array {
  const wide = columns * step;
  const rows = Math.ceil(b.length / (wide + 1));
  const out = new Uint8Array(rows * wide);
  for (let r = 0; r < rows; r++) {
    const kind = b[r * (wide + 1)];
    for (let i = 0; i < wide; i++) {
      const at = r * wide + i;
      const [left, up, corner] = [i >= step ? out[at - step] : 0, r ? out[at - wide] : 0, r && i >= step ? out[at - wide - step] : 0];
      const p = left + up - corner;
      const [x, y, z] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
      out[at] = (b[r * (wide + 1) + 1 + i] ?? 0) + (kind === 1 ? left : kind === 2 ? up : kind === 3 ? (left + up) >> 1 : kind === 4 ? (x <= y && x <= z ? left : y <= z ? up : corner) : 0);
    }
  }
  return out;
}
