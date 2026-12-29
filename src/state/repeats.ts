// The same part of a building drawn twice: the bay beside a match line, a screen wall that two sheets show. Its panels would be
// counted twice. Grid lines tell it: they have the same names in the same order, so the two places can be laid on each other,
// and then the color has to cover the same parts. Single panels need not agree: the two sheets often draw other joints, and
// cut the wall off at other places. Whoever gave the job decides; nothing is left out here.
//
// Panels that the sheet numbers can also be drawn again on their own, as details (kernel/detailCopies).
import type { Box } from "../kernel/colorFaces";
import { detailCopies } from "../kernel/detailCopies";
import { joinTexts } from "../kernel/sheetDims";
import type { CutPage } from "./cutList";

/** A counted panel, in points of its page. */
export interface RepeatPiece {
  key: string;
  page: number;
  box: Box;
}
export interface Repeat {
  /** The place to keep: where more of the wall goes on. */
  a: RepeatSide;
  /** The place to leave out, if it is the same wall. */
  b: RepeatSide;
  /** Names of the grid lines that both places have there, as on the first one. */
  grids: string[];
  /** Instead: the number of a panel that is drawn a second time on its own. `a` is it in the wall, `b` the copy. */
  mark?: string;
}
export interface RepeatSide {
  page: number;
  /** Around the part that both show. */
  box: Box;
  /** The panels that lie in it, at least by half. On the place to keep a longer one can lie in it by less. */
  keys: string[];
}
interface Mark {
  name: string;
  x: number;
}
/** Grid bubbles beside each other, above or below a view. */
interface Row {
  page: number;
  y: number;
  marks: Mark[];
}
interface Side {
  p: CutPage;
  K: number;
  rows: Row[];
  /** Whether a match line says that a wall goes on on another sheet. */
  match: boolean;
  /** Levels such as "SECOND FLOOR", y in points. */
  levels: { name: string; y: number }[];
}

/** Grid lines at the same distance, mm. Our own choice, as are the next ones. */
const SAME = 30;
/** So far apart two sheets put the end of the same wall, mm: near a match line it is only roughly drawn. */
const OFF = 350;
/** Heights of the same part, and levels. */
const HEIGHT = 40;
/** Panels with no more than this between them are one part of the color, mm. */
const JOINT = 80;
/** A single part tells it only when it is this large, mm². */
const LARGE = 2e6;

const plain = (s: string) => s.toUpperCase().replace(/^([A-Z]+)\.(?=\d)/, "$1").replace(/\.$/, "");
const wide = (b: Box) => b.maxX - b.minX;
const high = (b: Box) => b.maxY - b.minY;
const area = (b: Box) => Math.max(0, wide(b)) * Math.max(0, high(b));
const around = (bs: Box[]): Box => ({ minX: Math.min(...bs.map((b) => b.minX)), minY: Math.min(...bs.map((b) => b.minY)), maxX: Math.max(...bs.map((b) => b.maxX)), maxY: Math.max(...bs.map((b) => b.maxY)) });
const times = (b: Box, k: number): Box => ({ minX: b.minX * k, minY: b.minY * k, maxX: b.maxX * k, maxY: b.maxY * k });

function sideOf(p: CutPage, K: number): Side {
  const texts = joinTexts(p.sheet.texts).filter((t) => t.text.length < 40);
  const rows: Row[] = [];
  for (const t of texts) {
    // K.4 and K4 are one grid line, 1.5 and 15 are two.
    if (!/^(?:[A-Z]{1,2}\.?\d{0,2}|\d{1,2})(?:\.\d{1,2})?\.?$/i.test(t.text) || Math.abs(t.angle) > 0.05) continue;
    const d = p.sheet.dots.find((q) => q.r > 4 && q.r < 40 && q.stroke !== null && Math.hypot(q.c.x - t.c.x, q.c.y - t.c.y) < 0.4 * q.r && t.w < 2.2 * q.r);
    if (!d) continue;
    const row = rows.find((q) => Math.abs(q.y - d.c.y) < 0.6 * d.r);
    if (!row) rows.push({ page: p.page, y: d.c.y, marks: [{ name: plain(t.text), x: d.c.x }] });
    else if (!row.marks.some((m) => Math.abs(m.x - d.c.x) < 1)) row.marks.push({ name: plain(t.text), x: d.c.x });
  }
  for (const r of rows) r.marks.sort((a, b) => a.x - b.x);
  const levels = texts.filter((t) => Math.abs(t.angle) < 0.05 && /\b(?:LEVEL|FLOOR|ROOF|PARAPET|GRADE|STEEL|JOIST|SLAB|CANOPY|EAVE|[TB]\.?\s?O\.?)\b/i.test(t.text)).map((t) => ({ name: t.text.toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim(), y: t.c.y }));
  return { p, K, rows, levels, match: texts.some((t) => /^\W*MATCH\s*-?\s*LINE/i.test(t.text)) };
}

/** `K`: mm of the building for a point of each page. */
export function repeatsOf(pages: { p: CutPage; K: number }[], pieces: RepeatPiece[]): Repeat[] {
  const sides = pages.filter(({ p }) => pieces.some((q) => q.page === p.page)).map(({ p, K }) => sideOf(p, K));
  const out: Repeat[] = [];
  sides.forEach((a, i) => sides.slice(i).forEach((b) => {
    const up = heights(a, b);
    for (const ra of a.rows) for (const rb of a === b ? a.rows.slice(a.rows.indexOf(ra) + 1) : b.rows) for (const s of offsets(a, ra, b, rb)) {
      const r = lying(a, ra, b, rb, s.dx, s.names.length, up, pieces);
      if (!r || out.some((q) => [q.a, q.b].every((x) => [r.a, r.b].some((y) => y.page === x.page && x.keys.some((k) => y.keys.includes(k)))))) continue;
      const on = r.a.page === a.p.page ? r.a.box : r.b.box;
      const near = s.names.filter((m) => m.x > on.minX - 2000 / a.K && m.x < on.maxX + 2000 / a.K);
      out.push({ ...r, grids: (near.length ? near : s.names).map((m) => m.name) });
    }
  }));
  return out;
}

/** How much higher the second page has the same levels, mm, where two of them agree. */
function heights(a: Side, b: Side): number[] {
  if (a === b) return [];
  const all = a.levels.flatMap((m) => b.levels.flatMap((q) => (q.name === m.name ? [{ name: m.name, dy: q.y * b.K - m.y * a.K }] : [])));
  return all.filter((s) => all.some((q) => q.name !== s.name && Math.abs(q.dy - s.dy) < HEIGHT)).map((s) => s.dy);
}

/** How far the second row lies from the first, mm, where names agree: two at the same distance, or the only one that sheets with match lines share. */
function offsets(a: Side, ra: Row, b: Side, rb: Row): { dx: number; names: Mark[] }[] {
  const pairs = ra.marks.flatMap((m) => rb.marks.flatMap((q) => (q.name === m.name ? [{ m, q, dx: q.x * b.K - m.x * a.K }] : [])));
  const sets = pairs.map((s) => pairs.filter((q) => Math.abs(q.dx - s.dx) < SAME)).filter((s) => new Set(s.map((q) => q.m.name)).size > 1).sort((p, q) => q.length - p.length);
  const done = new Set<(typeof pairs)[number]>();
  const out = sets.flatMap((s) => {
    if (s.some((q) => done.has(q))) return [];
    for (const q of s) done.add(q);
    return [{ dx: s.reduce((t, q) => t + q.dx, 0) / s.length, names: s.map((q) => q.m) }];
  });
  // The opposite wall has the same names the other way round, so that none fits together with another one.
  if (!out.length && pairs.length === 1 && a !== b && a.match && b.match) return [{ dx: pairs[0].dx, names: [pairs[0].m] }];
  return out;
}

interface Placed {
  key: string;
  /** Mm of the building, on the first page's place. */
  box: Box;
}
/** What the color covers, panels side by side as one. */
function parts(ps: Placed[]): { box: Box; of: Placed[] }[] {
  let out: { box: Box; of: Placed[] }[] = [];
  for (const p of ps) {
    const mine = out.filter((q) => q.of.some((o) => o.box.minX < p.box.maxX + JOINT && o.box.maxX > p.box.minX - JOINT && o.box.minY < p.box.maxY + JOINT && o.box.maxY > p.box.minY - JOINT));
    out = [...out.filter((q) => !mine.includes(q)), { of: [...mine.flatMap((q) => q.of), p], box: around([...mine.map((q) => q.box), p.box]) }];
  }
  return out;
}

/** Whether the color below one row covers what it does below the other. */
function lying(a: Side, ra: Row, b: Side, rb: Row, dx: number, names: number, up: number[], pieces: RepeatPiece[]): Omit<Repeat, "grids"> | null {
  // A view goes down to the next row of grid lines.
  const below = (s: Side, r: Row, by: number): Placed[] => pieces.filter((q) => q.page === s.p.page && q.box.maxY < r.y && q.box.maxX > r.marks[0].x - 6000 / s.K && q.box.minX < r.marks.at(-1)!.x + 6000 / s.K && !s.rows.some((o) => o !== r && o.marks.length > 1 && o.y < r.y && o.y > q.box.maxY && o.marks[0].x < q.box.maxX && o.marks.at(-1)!.x > q.box.minX)).map((q) => { const m = times(q.box, s.K); return { key: q.key, box: { ...m, minX: m.minX - by, maxX: m.maxX - by } }; });
  const all = [below(a, ra, 0), below(b, rb, dx)];
  if (all.some((ps) => !ps.length)) return null;
  // Only what both sheets reach.
  const [ha, hb] = all.map((ps) => around(ps.map((p) => p.box)));
  const [lo, hi] = [Math.max(ha.minX, hb.minX), Math.min(ha.maxX, hb.maxX)];
  if (hi - lo < 200) return null;
  const [pa, pb] = all.map((ps) => parts(ps.flatMap((p) => (Math.min(p.box.maxX, hi) - Math.max(p.box.minX, lo) > 20 ? [{ key: p.key, box: { ...p.box, minX: Math.max(p.box.minX, lo), maxX: Math.min(p.box.maxX, hi) } }] : []))));
  const pairs = pa.flatMap((p) => pb.flatMap((q) => (Math.abs(high(p.box) - high(q.box)) < HEIGHT && Math.abs(p.box.minX - q.box.minX) < OFF && Math.abs(p.box.maxX - q.box.maxX) < OFF && Math.min(p.box.maxX, q.box.maxX) - Math.max(p.box.minX, q.box.minX) > 0.5 * Math.min(wide(p.box), wide(q.box)) ? [{ p, q, dy: q.box.minY - p.box.minY }] : [])));
  let best: typeof pairs = [];
  for (const s of pairs) {
    const mine = pairs.filter((q) => Math.abs(q.dy - s.dy) < HEIGHT);
    const level = (v: typeof pairs) => Number(v.some((q) => up.some((y) => Math.abs(y - q.dy) < 2 * HEIGHT)));
    if (mine.length > best.length || (mine.length === best.length && level(mine) > level(best))) best = mine;
  }
  if (!best.length) return null;
  const levelled = best.some((s) => up.some((y) => Math.abs(y - s.dy) < 2 * HEIGHT));
  const [{ p, q }] = best;
  const alone = names > 1 && area(p.box) > LARGE && Math.abs(wide(p.box) - wide(q.box)) < HEIGHT;
  // Two parts of other heights at the right distance, one at the right level, or one large one of the same size.
  if (!(levelled || alone || new Set(best.map((s) => Math.round(high(s.p.box) / HEIGHT))).size > 1 || best.length > 2)) return null;
  const share = (of: { box: Box }[], mine: { box: Box }[]) => mine.reduce((s, x) => s + area(x.box), 0) / of.reduce((s, x) => s + area(x.box), 0);
  const [ma, mb] = [[...new Set(best.map((s) => s.p))], [...new Set(best.map((s) => s.q))]];
  if (Math.min(share(pa, ma), share(pb, mb)) < 0.6) return null;
  const side = (s: Side, by: number, ms: { box: Box; of: Placed[] }[], whole: Placed[]) => {
    const box = around(ms.map((m) => m.box));
    const size = new Map(whole.map((w) => [w.key, area(w.box)]));
    const of = ms.flatMap((m) => m.of);
    return { page: s.p.page, box: times({ ...box, minX: box.minX + by, maxX: box.maxX + by }, 1 / s.K), keys: of.filter((w) => area(w.box) > 0.5 * size.get(w.key)!).map((w) => w.key), all: of.map((w) => w.key), cut: of.filter((w) => area(w.box) < 0.95 * size.get(w.key)!).length };
  };
  const [x, y] = [side(a, 0, ma, all[0]), side(b, dx, mb, all[1])];
  const [keep, drop] = x.cut < y.cut ? [y, x] : [x, y];
  return drop.keys.length ? { a: { page: keep.page, box: keep.box, keys: keep.keys.length ? keep.keys : keep.all }, b: { page: drop.page, box: drop.box, keys: drop.keys } } : null;
}

/** Numbered panels that are drawn again on their own. `all` has every outline of the color, also those that don't count. */
export function copiesOf(pages: { p: CutPage; K: number }[], all: (RepeatPiece & { out?: boolean })[]): Repeat[] {
  const texts = new Map(pages.map(({ p }) => [p.page, joinTexts(p.sheet.texts).filter((t) => /^[A-Z]{1,3}-\d+[A-Z]?$/.test(t.text))]));
  const K = new Map(pages.map(({ p, K }) => [p.page, K]));
  const drawn = all.map((q) => {
    const marks = new Set((texts.get(q.page) ?? []).filter((t) => t.c.x > q.box.minX && t.c.x < q.box.maxX && t.c.y > q.box.minY && t.c.y < q.box.maxY).map((t) => t.text));
    return { page: q.page, mark: !q.out && marks.size === 1 ? [...marks][0] : "", box: times(q.box, K.get(q.page)!) };
  });
  const copies = [...detailCopies(drawn)];
  return [...new Set(copies.map(([i]) => drawn[i].mark))].map((mark) => {
    const mine = copies.filter(([i]) => drawn[i].mark === mark);
    const side = (ks: number[]): RepeatSide => ({ page: all[ks[0]].page, box: around(ks.map((k) => all[k].box)), keys: ks.map((k) => all[k].key) });
    return { a: side([mine[0][1]]), b: side(mine.map(([i]) => i)), grids: [], mark };
  });
}
