// The dimensions of a PDF page: which text says how long which stretch is. From them comes the true scale of the page, and
// sizes that are more exact than its lines, which programs round when they print.
import { POINT_MM, type SheetPage, type SheetText } from "./sheetPage";
import { type Vec2, dist } from "./vec";

export type SheetUnits = "in" | "mm";

/** One dimension: from `a` to `b` along x or y, in points, and what it says, in mm. */
export interface SheetDim {
  up: boolean;
  /** Where its line lies across: y for one along x. */
  at: number;
  a: number;
  b: number;
  value: number;
  text: string;
  /** The text stands between its ends. One that stands beside them was only taken because it fits. */
  inside: boolean;
}

/** Sizes written side by side can come as one text: `28 1/2" 28 1/2"`. */
function apart(t: SheetText): SheetText[] {
  const parts = [...t.text.matchAll(/[^"”″]+["”″]/g)];
  if (parts.length < 2 || parts.map((m) => m[0]).join("").length < t.text.trimEnd().length || parts.some((m) => lengthIn(m[0], "in") === null)) return [t];
  const step = t.w / t.text.length;
  return parts.map((m) => {
    const lead = m[0].length - m[0].trimStart().length;
    const n = m[0].length - lead;
    const off = (m.index + lead + n / 2) * step - t.w / 2;
    return { ...t, text: m[0].trim(), w: n * step, c: { x: t.c.x + Math.cos(t.angle) * off, y: t.c.y + Math.sin(t.angle) * off } };
  });
}

/** Fractions written with one number above the other come as texts of their own: `63 "`, `1` and `2` are 63 1/2". */
function stacked(texts: SheetText[]): SheetText[] {
  const bare = texts.filter((t) => /^\d{1,2}$/.test(t.text.trim()));
  if (bare.length < 2) return texts;
  /** Where `p` lies as seen from `t`, along its writing and up from it. */
  const from = (t: SheetText, p: Vec2) => {
    const [c, s, x, y] = [Math.cos(t.angle), Math.sin(t.angle), p.x - t.c.x, p.y - t.c.y];
    return { along: x * c + y * s, up: y * c - x * s };
  };
  const turned = (a: SheetText, b: SheetText) => Math.abs(Math.sin(a.angle - b.angle)) > 0.02 || Math.cos(a.angle - b.angle) < 0;
  // Only looks at what lies near: a sheet can have thousands of texts.
  const cell = 24;
  const grid = new Map<string, SheetText[]>();
  const key = (x: number, y: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
  for (const t of texts) {
    const reach = [Math.abs(Math.cos(t.angle)) * t.w / 2 + cell, Math.abs(Math.sin(t.angle)) * t.w / 2 + cell];
    if (Math.max(...reach) > 40 * cell) continue;
    for (let x = Math.floor((t.c.x - reach[0]) / cell); x <= Math.floor((t.c.x + reach[0]) / cell); x++)
      for (let y = Math.floor((t.c.y - reach[1]) / cell); y <= Math.floor((t.c.y + reach[1]) / cell); y++) (grid.get(`${x},${y}`) ?? grid.set(`${x},${y}`, []).get(`${x},${y}`)!).push(t);
  }
  const gone = new Set<SheetText>();
  const made = new Map<SheetText, SheetText>();
  for (const top of bare) {
    if (gone.has(top)) continue;
    const near = grid.get(key(top.c.x, top.c.y)) ?? [];
    const low = near.find((q) => {
      if (q === top || gone.has(q) || !/^(2|4|8|16|32|64)$/.test(q.text.trim()) || Number(top.text) >= Number(q.text) || Number(top.text) % 2 === 0 || turned(top, q) || Math.abs(q.h / top.h - 1) > 0.1) return false;
      const d = from(top, q.c);
      return d.up < -0.55 * top.h && d.up > -1.5 * top.h && Math.abs(d.along) < 0.5 * top.h;
    });
    if (!low) continue;
    const mid = { x: (top.c.x + low.c.x) / 2, y: (top.c.y + low.c.y) / 2 };
    const wide = Math.max(top.w, low.w);
    // The number before it, which may already have the inch mark that stands behind.
    const host = near.filter((q) => q !== top && q !== low && !gone.has(q) && /^\D{0,2}[\d'’′ -]*["”″]?/.test(q.text) && /[\d"”″]/.test(q.text) && !turned(top, q) && q.h > 0.95 * top.h && q.h < 2.6 * top.h).map((q) => ({ q, d: from(q, mid) })).filter(({ q, d }) => !/\/\d/.test((made.get(q) ?? q).text) && Math.abs(d.up) < 0.45 * q.h && d.along > -q.w / 2 - wide && d.along < q.w / 2 + wide / 2 + 0.5 * q.h)
      // Two sizes can be written over each other: the fraction goes with the number that ends where it begins.
      .map((f) => ({ ...f, off: Math.abs(f.d.up) + Math.abs(/\d\s*$/.test(f.q.text) ? f.d.along - wide / 2 - f.q.w / 2 : f.d.along) })).sort((a, b) => a.off - b.off)[0];
    if (!host) continue;
    const { q, d } = host;
    const old = made.get(q) ?? q;
    const m = /^(.*?\d)?\s*(["”″].*)?$/.exec(old.text);
    if (!m) continue;
    const text = `${m[1] ? `${m[1]} ` : ""}${top.text.trim()}/${low.text.trim()}${m[2] ?? ""}`;
    // Reaches from the number to the end of the fraction.
    const [a, b] = [Math.min(-q.w / 2, d.along - wide / 2), Math.max(q.w / 2, d.along + wide / 2)];
    const by = (a + b) / 2;
    made.set(q, { ...old, text, w: b - a, c: { x: q.c.x + Math.cos(q.angle) * by, y: q.c.y + Math.sin(q.angle) * by } });
    gone.add(top).add(low);
  }
  return gone.size ? texts.filter((t) => !gone.has(t)).map((t) => made.get(t) ?? t) : texts;
}

/** Texts that were written in pieces, put together again, and those that belong apart: one line or one size each. */
export function joinTexts(texts: SheetText[]): SheetText[] {
  const left = (t: SheetText) => ({ x: t.c.x - (Math.cos(t.angle) * t.w) / 2, y: t.c.y - (Math.sin(t.angle) * t.w) / 2 });
  const out: SheetText[] = [];
  const rows = new Map<string, SheetText[]>();
  for (const t of stacked(texts).flatMap(apart)) {
    const key = `${Math.round(t.angle * 50)} ${Math.round(t.h * 2)} ${Math.round((t.c.y * Math.cos(t.angle) - t.c.x * Math.sin(t.angle)) / Math.max(1, t.h * 0.3))}`;
    rows.set(key, [...(rows.get(key) ?? []), t]);
  }
  for (const row of rows.values()) {
    const along = (t: SheetText) => { const p = left(t); return p.x * Math.cos(t.angle) + p.y * Math.sin(t.angle); };
    row.sort((p, q) => along(p) - along(q));
    let last: SheetText | null = null;
    for (const t of row) {
      // The same text twice in one place is bold print of a kind.
      if (last && last.text === t.text && dist(last.c, t.c) < 0.2 * t.h) continue;
      const gap: number = last ? along(t) - along(last) - last.w : Infinity;
      // What ends with an inch mark is a whole size: the next one beside it is another.
      // A space in type of one width is 0.6 of its height.
      if (last && gap > -0.3 * t.h && gap < 0.65 * t.h && !/["”″]\s*$/.test(last.text)) {
        const w: number = along(t) + t.w - along(last);
        const p = left(last);
        last.text += (gap > 0.15 * t.h || (/\d$/.test(last.text) && /^\d+\/\d/.test(t.text))) && !/\s$/.test(last.text) ? ` ${t.text}` : t.text;
        last.w = w;
        last.c = { x: p.x + (Math.cos(t.angle) * w) / 2, y: p.y + (Math.sin(t.angle) * w) / 2 };
      } else out.push((last = { ...t }));
    }
  }
  for (const t of out) t.text = t.text.trim().replace(/\s+/g, " ");
  return out;
}

const plain = (s: string) => s.replace(/[“”″]|''/g, '"').replace(/[‘’′]/g, "'").replace(/⁄/g, "/").replace(/[–—]/g, "-").trim();
const FEET = /^(?:(\d+)\s*'(?:\s*-?\s*(?=[\d.]))?)?(?:(?:(\d+)[\s-]+)?(\d+)\/(\d+)\s*"|(\d+(?:\.\d+)?|\.\d+)\s*")?$/;

/** What a text says when it is nothing but a length, in mm. Null for anything else. */
export function lengthIn(text: string, units: SheetUnits): number | null {
  const t = plain(text).replace(/^\(\s*(.*?)\s*\)$/, "$1").replace(/\s*(TYP|O\.?C|CLR|CLEAR|REF|V\.?I\.?F|N\.?T\.?S|F\.?[OS]|D\.?O)\.?$/i, "").replace(/^(?:[±~]|\+\s*\/\s*-)\s*|\s*(?:±|\+\s*\/\s*-)$/g, "").trim();
  if (!t) return null;
  if (units === "mm") {
    const m = /^(\d{1,5}(?:[.,]\d+)?)\s*(mm|cm|m)?$/.exec(t);
    if (!m) return null;
    const v = Number(m[1].replace(",", "."));
    return v > 0 ? v * (m[2] === "m" ? 1000 : m[2] === "cm" ? 10 : 1) : null;
  }
  const m = FEET.exec(t);
  if (!m || Number(m[4] ?? 1) === 0) return null;
  const v = Number(m[1] ?? 0) * 12 + Number(m[2] ?? 0) + (m[3] ? Number(m[3]) / Number(m[4]) : 0) + Number(m[5] ?? 0);
  return v > 0 ? v * 25.4 : null;
}

/** Inches when lengths with inch or foot marks are written on the page. */
export function unitsOf(texts: SheetText[]): SheetUnits {
  const inches = texts.filter((t) => lengthIn(t.text, "in") !== null).length;
  const mm = texts.filter((t) => /^\d{2,5}$/.test(t.text)).length;
  return inches >= 3 || inches >= mm ? "in" : "mm";
}

export interface Stretch {
  up: boolean;
  at: number;
  a: number;
  b: number;
}
const along = (p: Vec2, up: boolean) => (up ? p.y : p.x);
const across = (p: Vec2, up: boolean) => (up ? p.x : p.y);

/** Level and upright straight pieces of the page, pieces of one line that touch put together. */
export function stretches(page: SheetPage, use: (s: SheetPage["shapes"][number]) => boolean = () => true): Stretch[] {
  const all: Stretch[] = [];
  for (const s of page.shapes) {
    if (!use(s) || (!s.stroke && !s.fill)) continue;
    const n = s.pts.length;
    for (let i = 0; i < (s.closed ? n : n - 1); i++) {
      const [p, q] = [s.pts[i], s.pts[(i + 1) % n]];
      for (const up of [false, true]) if (Math.abs(across(p, up) - across(q, up)) < 0.06 && Math.abs(along(p, up) - along(q, up)) > 0.3) all.push({ up, at: (across(p, up) + across(q, up)) / 2, a: Math.min(along(p, up), along(q, up)), b: Math.max(along(p, up), along(q, up)) });
    }
  }
  all.sort((p, q) => Number(p.up) - Number(q.up) || p.at - q.at || p.a - q.a);
  const out: Stretch[] = [];
  for (const s of all) {
    let joined = false;
    for (let i = out.length - 1; i >= 0 && !joined; i--) {
      const o = out[i];
      if (o.up !== s.up || s.at - o.at > 0.06) break;
      if (s.a <= o.b + 0.1 && s.b >= o.a - 0.1) {
        o.a = Math.min(o.a, s.a);
        o.b = Math.max(o.b, s.b);
        joined = true;
      }
    }
    if (!joined) out.push({ ...s });
  }
  return out;
}

/** The marks that end dimension lines: slashes, arrowheads and dots. `up` is missing where the mark fits both ways. */
interface End {
  p: Vec2;
  up?: boolean;
}
const between = (p: Vec2, q: Vec2): Vec2 => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
function ends(page: SheetPage): End[] {
  const out: End[] = [];
  const halves: Vec2[] = [];
  for (const s of page.shapes) {
    const n = s.pts.length;
    if (n > 7 || s.dashed) continue;
    const xs = s.pts.map((p) => p.x);
    const ys = s.pts.map((p) => p.y);
    const [w, h] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
    if (Math.max(w, h) > 20 || Math.max(w, h) < 1) continue;
    const middle = { x: (Math.max(...xs) + Math.min(...xs)) / 2, y: (Math.max(...ys) + Math.min(...ys)) / 2 };
    // A slash is one stroke, or the thin box around one.
    const slanted = Math.min(w, h) > 0.35 * Math.max(w, h);
    if (n === 2) {
      if (slanted) out.push({ p: middle });
      continue;
    }
    // The thin box around a slash can come as two thin triangles.
    if (n === 3 && s.closed && slanted && Math.abs((s.pts[1].x - s.pts[0].x) * (s.pts[2].y - s.pts[0].y) - (s.pts[2].x - s.pts[0].x) * (s.pts[1].y - s.pts[0].y)) < 0.2 * (w * w + h * h)) {
      const other = halves.findIndex((q) => dist(q, middle) < 0.25 * Math.max(w, h));
      if (other < 0) halves.push(middle);
      else out.push({ p: between(halves.splice(other, 1)[0], middle) });
      continue;
    }
    if (n === 3) {
      // An arrowhead: two long sides that meet at the tip. Filled, or just the two strokes.
      const open = !s.closed;
      const tip = open ? s.pts[1] : s.pts.reduce((best, p) => (Math.min(...s.pts.filter((q) => q !== p).map((q) => dist(p, q))) > Math.min(...s.pts.filter((q) => q !== best).map((q) => dist(best, q))) ? p : best));
      const [q, r] = s.pts.filter((p) => p !== tip);
      const back = { x: (q.x + r.x) / 2 - tip.x, y: (q.y + r.y) / 2 - tip.y };
      if (Math.abs(dist(tip, q) / dist(tip, r) - 1) > 0.15 || dist(q, r) > 1.5 * Math.hypot(back.x, back.y)) continue;
      if (Math.abs(back.y) < 0.1 * Math.abs(back.x)) out.push({ p: tip, up: false });
      else if (Math.abs(back.x) < 0.1 * Math.abs(back.y)) out.push({ p: tip, up: true });
    } else if (n === 4 && s.closed && slanted) {
      const [e, f] = [dist(s.pts[0], s.pts[1]), dist(s.pts[1], s.pts[2])];
      if (Math.min(e, f) < 0.35 * Math.max(e, f)) out.push({ p: middle });
    }
  }
  return out;
}

/** A point turned around the corner of the page. */
export const spin = (p: Vec2, a: number): Vec2 => ({ x: p.x * Math.cos(a) - p.y * Math.sin(a), y: p.x * Math.sin(a) + p.y * Math.cos(a) });
/** Slopes that are closer than this are one, in radians: the corners of what is drawn are rounded. */
export const SAME_SLOPE = 0.003;
/** How far a text is turned from level or upright, from -45 to 45 degrees. */
export const slopeOf = (angle: number) => angle - (Math.round(angle / (Math.PI / 2)) * Math.PI) / 2;

/**
 * The page turned until a slope is level, so that the dimensions written along it can be read like any others. Only the
 * texts turned that way come along, and of the lines only those `near` what is looked at: a page has tens of thousands.
 */
export function turnedPage(page: SheetPage, texts: SheetText[], angle: number, near: (p: Vec2) => boolean): { page: SheetPage; texts: SheetText[] } {
  return {
    page: { ...page, shapes: page.shapes.filter((s) => s.pts.some(near)).map((s) => ({ ...s, pts: s.pts.map((p) => spin(p, -angle)) })) },
    texts: texts.filter((t) => Math.abs(slopeOf(t.angle - angle)) < 2 * SAME_SLOPE && near(t.c)).map((t) => ({ ...t, c: spin(t.c, -angle), angle: t.angle - angle })),
  };
}

export interface SheetDims {
  units: SheetUnits;
  dims: SheetDim[];
  /** The lines the dimensions stand on. */
  lines: Stretch[];
  /** Model mm per mm of paper, as the dimensions have it, and how many agree out of how many. Null when too few do. */
  scale: { value: number; agree: number; of: number } | null;
}

/** How much a drawn length may differ from the written one and still be the same, mm of the building. */
export const slack = (length: number, scale: number) => Math.max(0.3 * POINT_MM * scale, length * 0.003);

/** Finds the dimensions. `scale` (model mm per mm of paper) when it is known; otherwise the dimensions tell it. */
export function readDims(page: SheetPage, texts: SheetText[], scale?: number, units: SheetUnits = unitsOf(texts)): SheetDims {
  const long = stretches(page, (s) => !s.dashed);
  const rows = [false, true].map((up) => {
    const own = ends(page).filter((e) => e.up === undefined || e.up === up).map((e) => ({ at: across(e.p, up), s: along(e.p, up) })).sort((p, q) => p.at - q.at);
    const out: { at: number; s: number[] }[] = [];
    for (const e of own) {
      const last = out.at(-1);
      if (last && e.at - last.at < 0.5) last.s.push(e.s);
      else out.push({ at: e.at, s: [e.s] });
    }
    for (const r of out) r.s = r.s.sort((p, q) => p - q).filter((v, i, all) => !i || v - all[i - 1] > 0.2);
    return out.filter((r) => r.s.length > 1);
  });
  const drawn = [false, true].map((up) => long.filter((s) => s.up === up));

  /** The lines at one height, found quickly: a sheet has tens of thousands. */
  const linesAt = (up: boolean, at: number): Stretch[] => {
    const all = drawn[+up];
    let [lo, hi] = [0, all.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (all[mid].at <= at - 0.5) lo = mid + 1;
      else hi = mid;
    }
    let end = lo;
    while (end < all.length && all[end].at < at + 0.5) end++;
    return all.slice(lo, end);
  };

  interface Pick {
    d: SheetDim;
    off: number;
    line: number;
  }
  /** The stretches between two ends that a text can stand for. */
  const picks = (t: SheetText, value: number): Pick[] => {
    const out: Pick[] = [];
    const level = Math.abs(Math.sin(t.angle)) < 0.05;
    if (!level && Math.abs(Math.cos(t.angle)) > 0.05) return out;
    for (const up of [false, true]) {
      const [half, deep] = level === !up ? [t.w / 2, t.h / 2] : [t.h / 2, t.w / 2];
      const [s, c] = [along(t.c, up), across(t.c, up)];
      const r = rows[+up];
      const reach = deep + 1.1 * t.h;
      let i = r.findIndex((x) => x.at >= c - reach);
      if (i < 0) continue;
      for (; i < r.length && r[i].at <= c + reach; i++) {
        const { at, s: v } = r[i];
        for (let k = 1; k < v.length; k++) {
          const [a, b] = [v[k - 1], v[k]];
          const inside = s > a && s < b;
          if (!inside && (s < a - half - 2.5 * t.h || s > b + half + 2.5 * t.h)) continue;
          // Its line runs from end to end, but for the place of the text and the box around it.
          const gap = inside && Math.abs(at - c) < deep ? [s - half - 1.4 * t.h, s + half + 1.4 * t.h] : [b, b];
          const need = Math.max(0, Math.min(gap[0], b) - a) + Math.max(0, b - Math.max(gap[1], a));
          let have = 0;
          for (const l of linesAt(up, at)) have += Math.max(0, Math.min(l.b, gap[0], b) - Math.max(l.a, a)) + Math.max(0, Math.min(l.b, b) - Math.max(l.a, gap[1], a));
          // On a short stretch the line can stay outside: it comes to each end from beyond.
          const beyond = () => linesAt(up, at).some((l) => Math.abs(l.b - a) < 1 && l.b - l.a > 1.5) && linesAt(up, at).some((l) => Math.abs(l.a - b) < 1 && l.b - l.a > 1.5);
          if (need > 0.5 && have < 0.8 * need && (inside || !beyond())) continue;
          // On one hardly longer than its text the line shows only as a bit at each end.
          const bits = () => linesAt(up, at).some((l) => Math.abs(l.a - a) < 0.5 && l.b - l.a > 1.5 && l.b < s) && linesAt(up, at).some((l) => Math.abs(l.b - b) < 0.5 && l.b - l.a > 1.5 && l.a > s);
          out.push({ d: { up, at, a, b, value, text: t.text, inside }, off: Math.abs(at - c), line: need > 0.5 || (inside && Math.abs(at - c) < deep && bits()) ? 1 : 0 });
        }
      }
    }
    return out.sort((p, q) => Number(q.d.inside) - Number(p.d.inside) || q.line - p.line || p.off - q.off);
  };
  const sized = texts.flatMap((t) => {
    const v = lengthIn(t.text, units);
    return v === null ? [] : [{ t, picks: picks(t, v) }];
  });

  // The scale: what most of the dimensions agree on.
  const ratios = sized.flatMap(({ picks: [p] }) => (p?.d.inside && p.d.b - p.d.a > 12 ? [p.d.value / ((p.d.b - p.d.a) * POINT_MM)] : [])).sort((p, q) => p - q);
  let best = { from: 0, n: 0 };
  ratios.forEach((r, i) => {
    let j = i;
    while (j < ratios.length && ratios[j] <= r * 1.012) j++;
    if (j - i > best.n) best = { from: i, n: j - i };
  });
  const own = best.n >= 3 && best.n * 3 >= ratios.length ? { value: ratios[best.from + (best.n >> 1)], agree: best.n, of: ratios.length } : null;
  const k = scale ?? own?.value;

  const dims: SheetDim[] = [];
  const lines: Stretch[] = [];
  const left: { t: SheetText; p: Pick }[] = [];
  for (const { t, picks: ps } of sized) {
    const fits = ({ d }: Pick) => k !== undefined && Math.abs((d.b - d.a) * POINT_MM * k - d.value) <= slack(d.value, k);
    // One that says what is drawn is surely the right one. Beside its line a text is only believed when it fits.
    const p = ps.find(fits) ?? (ps[0]?.d.inside && ps[0].line && ps[0].off < 1 ? ps[0] : undefined);
    // Beside a stretch that has a text of its own, a text between two ends of its own belongs there, whatever is drawn.
    const taken = !!p && !p.d.inside && ps[0].d.inside && !!ps[0].line && ps[0].off < 1 && sized.some((q) => q.t !== t && q.picks.some(({ d }) => d.inside && Math.abs(d.at - p.d.at) < 0.1 && Math.abs(d.a - p.d.a) < 0.1 && Math.abs(d.b - p.d.b) < 0.1));
    if (p) dims.push(taken ? ps[0].d : p.d);
    else if (ps[0]?.d.inside && ps[0].line) left.push({ t, p: ps[0] });
    for (const q of p ? [p, ...ps.filter((x) => x.d.inside && x.off < 1)] : ps.filter((x) => x.d.inside)) lines.push({ up: q.d.up, at: q.d.at, a: q.d.a, b: q.d.b });
  }
  // A text over the middle of a line that no other text explains belongs to it, and says something else than what is drawn.
  for (const { t, p: { d } } of left) {
    const taken = dims.some((q) => q.up === d.up && Math.abs(q.at - d.at) < 0.5 && q.a < d.b - 0.5 && q.b > d.a + 0.5);
    if (!taken && Math.abs(along(t.c, d.up) - (d.a + d.b) / 2) < Math.max(0.1 * (d.b - d.a), 0.5 * t.h)) dims.push(d);
  }
  return { units, dims, lines, scale: own };
}
