// Panel types that are painted in one color, told apart by what the sheet says at the walls: a callout such as "ACM # M2"
// whose arrow points at a panel, or a type's code written on the panel itself. Where nothing says it, the list asks.
import { pointInRing } from "../kernel/regionOps";
import { joinTexts } from "../kernel/sheetDims";
import type { SheetPage, SheetText } from "../kernel/sheetPage";
import { type Vec2, dist } from "../kernel/vec";

/** A place on a page that the sheet says is of the type with this code. */
export interface TypeMark {
  at: Vec2;
  code: string;
  /** The color the callout names in quotes, such as TITANIUM. */
  color?: string;
}

const CODE = /\b[A-Z]{1,2}-?\d{1,2}\b/g;
/** The codes in a name of the color key: "FUNDERMAX COLOR P1,P2" has P1 and P2. */
export const codesIn = (name: string) => [...new Set(name.toUpperCase().match(CODE) ?? [])];

/** The codes a callout names: those of the color key, and any other written as "# M2" or "TYPE M2". */
function named(text: string, known: Set<string>): string[] {
  const t = text.toUpperCase();
  const given = [...t.matchAll(/(?:#|\bTYPE)\s*([A-Z]{1,2}-?\d{1,2})\b/g)].map((m) => m[1]);
  return [...new Set([...given, ...(t.match(CODE) ?? []).filter((c) => known.has(c))])];
}

/** The color a name or a callout gives in quotes. */
export const colorWord = (text: string) => /["“”]\s*([^"“”]+?)\s*["“”]/.exec(text)?.[1].toUpperCase();

const ARROW = 20;
const WHITE = "#ffffff";
/** The far ends of the lines that lead away from an arrowhead or a dot, with what each points at. */
function leaders(sheet: SheetPage): { tail: Vec2; tip: Vec2 }[] {
  const grid = new Map<string, Vec2[]>();
  const cell = (p: Vec2, dx = 0, dy = 0) => `${Math.floor(p.x / 8) + dx},${Math.floor(p.y / 8) + dy}`;
  const tip = (p: Vec2) => (grid.get(cell(p)) ?? grid.set(cell(p), []).get(cell(p))!).push(p);
  for (const s of sheet.shapes) {
    if (!s.closed || !s.fill || s.fill === WHITE || s.pts.length < 3 || s.pts.length > 4) continue;
    if (s.pts.every((p) => dist(p, s.pts[0]) <= ARROW)) s.pts.forEach(tip);
  }
  for (const d of sheet.dots) if (d.fill && d.fill !== WHITE && d.r < 4) tip(d.c);
  const at = (p: Vec2) => {
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (grid.get(cell(p, dx, dy))?.some((q) => dist(p, q) <= 1.5)) return true;
    return false;
  };
  return sheet.shapes.flatMap((s) => {
    if (s.closed || !s.stroke || s.stroke === WHITE || s.pts.length < 2 || s.pts.length > 6) return [];
    const [a, b] = [s.pts[0], s.pts[s.pts.length - 1]];
    if (dist(a, b) < 12) return [];
    return [...(at(a) ? [{ tail: b, tip: a }] : []), ...(at(b) ? [{ tail: a, tip: b }] : [])];
  });
}

const found = new WeakMap<SheetPage, { key: string; marks: TypeMark[] }>();
/** What a page says about types. `known` are the codes of the color key. */
export function typeMarks(sheet: SheetPage, known: Set<string>): TypeMark[] {
  const key = [...known].sort().join(" ");
  const last = found.get(sheet);
  if (last?.key === key) return last.marks;
  const texts = joinTexts(sheet.texts).filter((t) => Math.abs(t.angle) < 0.05);
  const marks: TypeMark[] = [];
  // A code written on the panel itself, alone or before a panel's own number: "M5" or "M5-12".
  for (const t of texts) {
    const own = /^\(?([A-Z]{1,2}-?\d{1,2})(?:[-.]\d{1,4})?\)?$/.exec(t.text.trim().toUpperCase())?.[1];
    if (own && known.has(own)) marks.push({ at: t.c, code: own });
  }
  // A callout and the lines written under it are one block, and its leader can start at any of them.
  const blocks = texts.flatMap((t) => {
    const codes = named(t.text, known);
    if (!codes.length) return [];
    const lines: SheetText[] = [t];
    for (const u of [...texts].sort((a, b) => b.c.y - a.c.y)) {
      const above = lines[lines.length - 1];
      if (u !== t && u.c.y < above.c.y && above.c.y - u.c.y < 1.8 * t.h && Math.abs(u.c.x - t.c.x) < (u.w + t.w) / 2 && !named(u.text, known).length) lines.push(u);
    }
    const color = colorWord(lines.map((l) => l.text).join(" "));
    return [{ codes, color, h: t.h, minX: Math.min(...lines.map((l) => l.c.x - l.w / 2)), maxX: Math.max(...lines.map((l) => l.c.x + l.w / 2)), minY: Math.min(...lines.map((l) => l.c.y - l.h / 2)), maxY: Math.max(...lines.map((l) => l.c.y + l.h / 2)) }];
  });
  if (blocks.length) {
    for (const { tail, tip } of leaders(sheet)) {
      let best: (typeof blocks)[number] | undefined;
      let near = Infinity;
      for (const b of blocks) {
        const [dx, dy] = [Math.max(b.minX - tail.x, 0, tail.x - b.maxX), Math.max(b.minY - tail.y, 0, tail.y - b.maxY)];
        if (dx <= 3 * b.h && dy <= 1.2 * b.h && dx + dy < near) [best, near] = [b, dx + dy];
      }
      if (best) for (const code of best.codes) marks.push({ at: tip, code, ...(best.color ? { color: best.color } : {}) });
    }
  }
  found.set(sheet, { key, marks });
  return marks;
}

/** A panel, as far as its type goes. */
export interface Typed {
  page: number;
  area: string;
  ring: Vec2[];
  /** True size, mm. */
  width: number;
  height: number;
  /** The type someone gave it. */
  given?: string;
  /** Drawn with ribs: corrugated sheet. */
  ribbed?: boolean;
}

/** How far a ring is from a point, 0 inside it. */
function from(ring: Vec2[], p: Vec2): number {
  if (pointInRing(p, ring)) return 0;
  return Math.min(...ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
  }));
}

/**
 * The type of each panel. `mains` are the types that the color key has for this color, `typeOf` the type a code stands for
 * (null for a code of another color). Null as a whole when the color is of one type; null for a panel when the sheet doesn't say.
 */
export function panelTypes(panels: Typed[], mains: string[], typeOf: (code: string) => string | null, marks: Map<number, TypeMark[]>): (string | null)[] | null {
  const said = panels.map(() => new Set<string>());
  const pages = new Set(panels.map((p) => p.page));
  for (const page of pages) {
    const mine = panels.flatMap((p, i) => (p.page === page ? [i] : []));
    for (const m of marks.get(page) ?? []) {
      const type = typeOf(m.code);
      if (type === null) continue;
      let best = -1;
      let near = 4;
      for (const i of mine) {
        const d = from(panels[i].ring, m.at);
        if (d <= near) [best, near] = [i, d];
      }
      if (best >= 0) said[best].add(type);
    }
  }
  panels.forEach((p, i) => { if (p.given) said[i] = new Set([p.given]); });
  if (new Set([...mains, ...said.flatMap((s) => [...s])]).size < 2) return null;
  const main = mains.length === 1 ? mains[0] : undefined;
  // What the callouts of one wall name.
  const wall = new Map<string, Set<string>>();
  panels.forEach((p, i) => { const w = wall.get(p.area) ?? wall.set(p.area, new Set()).get(p.area)!; for (const t of said[i]) w.add(t); });
  const narrow = (p: Typed) => Math.min(p.width, p.height);
  const types = panels.map((p, i) => {
    if (said[i].size) return said[i].size === 1 ? [...said[i]][0] : null;
    if (main !== undefined) {
      // A type that the key doesn't have is told of one strip, and those like it on the same wall are of it too.
      const like = panels.findIndex((q, j) => q.area === p.area && said[j].size === 1 && !said[j].has(main) && Math.abs(narrow(q) - narrow(p)) < 5);
      return like < 0 ? main : [...said[like]][0];
    }
    const w = wall.get(p.area)!;
    return w.size === 1 ? [...w][0] : null;
  });
  // A pattern settles the rest: where the callouts name one type only on ribbed panels, and on no plain one, the other
  // ribbed panels are of it too. Plain says nothing, as trims and caps are drawn plain whatever they are.
  const on = (ribbed: boolean) => new Set(panels.flatMap((p, i) => (!!p.ribbed === ribbed ? [...said[i]] : [])));
  const [rib, plain] = [on(true), on(false)];
  const only = rib.size === 1 && !plain.has([...rib][0]) ? [...rib][0] : null;
  return types.map((t, i) => (t === null && !said[i].size && panels[i].ribbed ? only : t));
}
