// Finds the boards or panels of one color on a page of a PDF: what is seen (the pixels) tells the color and what lies on
// top, and the lines of the page tell the exact edges. Everything is in points of paper from the lower left corner, y up.
//
// Two ways, one after the other. Shapes drawn as closed outlines are taken as they are. What is left of the color is
// divided by its level and upright lines, for boards drawn with loose lines between them or cut out around windows.
import RBush from "rbush";
import { booleanPolygons, pointInRing, ringArea } from "./regionOps";
import type { SheetPage, SheetShape, SheetText } from "./sheetPage";
import { type Vec2, dist } from "./vec";

/** The page as it is seen, `k` pixels per point, from its upper left corner. */
export interface PageLook {
  w: number;
  h: number;
  k: number;
  rgba: Uint8ClampedArray | Uint8Array;
}
export type Rgb = [number, number, number];
export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
export interface Face {
  /** Counterclockwise. */
  ring: Vec2[];
  box: Box;
  /** Drawn as one closed shape. */
  own: boolean;
  /** How much of it shows the color, 0 to 1. What lies under labels is not counted. Null when labels cover all of it. */
  seen: number | null;
  /** Its whole outline, when something drawn over one side covers a part of it. */
  whole?: Vec2[];
  /** Drawn on a painted wall with the kind of line its boards have, so it is one, however little of it shows. */
  board?: true;
  /** Where the picture that colors it ends, when that isn't at its outline. */
  colorEnd?: Box;
  /** On a painted wall: not painted, only hatched with lines that together look like the color. */
  hatched?: true;
  /** It lies on a wall that is drawn with ribs: corrugated sheet. */
  ribbed?: true;
  /** A double line crosses it, so it may be two panels. */
  crossed?: true;
}
export interface Faces {
  faces: Face[];
  /** Places where the color shows but no panel was found, with their area in square points, largest first. */
  loose: { box: Box; area: number }[];
  /** The gap between neighbors, in points. 0 when there is none. */
  joint: number;
}
export interface FaceOptions {
  /** Smaller than this across is no panel, in points. */
  least: number;
  /** Larger than this no panel is, in points. */
  most: number;
  /** Only what lies in here. */
  within?: Box;
  /** Also outlines whose last corner isn't drawn, closed in both ways. Only for who looks at the color to tell which way is right. */
  corners?: boolean;
}

/** Pixels per point that a page is looked at with: joints are often a third of a point wide. */
export const lookAt = (width: number, height: number): number => Math.min(4, Math.max(1, Math.sqrt(32_000_000 / (width * height))));

export const boxOf = (pts: Vec2[]): Box => pts.reduce((b, p) => ({ minX: Math.min(b.minX, p.x), minY: Math.min(b.minY, p.y), maxX: Math.max(b.maxX, p.x), maxY: Math.max(b.maxY, p.y) }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
const wide = (b: Box) => b.maxX - b.minX;
const high = (b: Box) => b.maxY - b.minY;
const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX)) * Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY));
const boxArea = (b: Box) => wide(b) * high(b);
const grow = (b: Box, by: number): Box => ({ minX: b.minX - by, minY: b.minY - by, maxX: b.maxX + by, maxY: b.maxY + by });
export const textBox = (t: SheetText): Box => {
  const [c, s] = [Math.abs(Math.cos(t.angle)), Math.abs(Math.sin(t.angle))];
  const [x, y] = [(t.w * c + t.h * 0.8 * s) / 2, (t.w * s + t.h * 0.8 * c) / 2];
  return { minX: t.c.x - x, maxX: t.c.x + x, minY: t.c.y - y, maxY: t.c.y + y };
};

/** Points on a straight side say nothing. Counterclockwise. */
export function cornersOf(pts: Vec2[], off = 0.05): Vec2[] {
  let out = pts.filter((p, i) => dist(p, pts[(i + pts.length - 1) % pts.length]) > 1e-3);
  for (let again = true; again && out.length > 3; ) {
    again = false;
    for (let i = 0; i < out.length && out.length > 3; i++) {
      const [a, p, b] = [out[(i + out.length - 1) % out.length], out[i], out[(i + 1) % out.length]];
      const l = dist(a, b);
      if (l < 1e-6 || Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / l < off) {
        out.splice(i--, 1);
        again = true;
      }
    }
  }
  if (ringArea(out) < 0) out = out.reverse();
  return out;
}

const near = (d: PageLook["rgba"], i: number, [r, g, b]: Rgb, off: number) => Math.abs(d[i] - r) <= off && Math.abs(d[i + 1] - g) <= off && Math.abs(d[i + 2] - b) <= off;

const hexNear = (c: string, rgb: Rgb, off: number) => /^#[0-9a-f]{6}$/i.test(c) && near([1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as unknown as Uint8Array, 0, rgb, off);

/** What a shape is colored with: the color that most of its pixels have, or lie around, and how far they lie from it. */
export function colorIn(look: PageLook, pts: Vec2[], page: { height: number }): { rgb: Rgb; spread: number } | null {
  const b = boxOf(pts);
  const px: number[] = [];
  const step = Math.max(1 / look.k, Math.sqrt(boxArea(b) / 3000));
  const rect = pts.length === 4 && Math.abs(ringArea(pts)) > 0.99 * boxArea(b);
  for (let y = b.minY + step / 2; y < b.maxY; y += step)
    for (let x = b.minX + step / 2; x < b.maxX; x += step) {
      const [i, j] = [Math.floor(x * look.k), Math.floor((page.height - y) * look.k)];
      if (i >= 0 && j >= 0 && i < look.w && j < look.h && (rect || pointInRing({ x, y }, pts))) px.push((j * look.w + i) * 4);
    }
  if (px.length < 4) return null;
  const d = look.rgba;
  // The fullest box of colors, and then the middle of what lies around it. Texts and lines on the shape fall away.
  const bins = new Map<number, number>();
  for (const i of px) {
    const key = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4);
    bins.set(key, (bins.get(key) ?? 0) + 1);
  }
  const top = [...bins].reduce((a, q) => (q[1] > a[1] ? q : a))[0];
  let rgb: Rgb = [((top >> 8) << 4) + 8, (((top >> 4) & 15) << 4) + 8, ((top & 15) << 4) + 8];
  let mine: number[] = [];
  for (const reach of [28, 28]) {
    mine = px.filter((i) => near(d, i, rgb, reach));
    if (!mine.length) return null;
    rgb = [0, 1, 2].map((c) => {
      const v = mine.map((i) => d[i + c]).sort((p, q) => p - q);
      return v[v.length >> 1];
    }) as Rgb;
  }
  const spread = Math.sqrt(mine.reduce((s, i) => s + (d[i] - rgb[0]) ** 2 + (d[i + 1] - rgb[1]) ** 2 + (d[i + 2] - rgb[2]) ** 2, 0) / mine.length / 3);
  return { rgb, spread };
}

interface Outline {
  pts: Vec2[];
  box: Box;
  /** Color and width of its line. */
  line: string | null;
  picture?: true;
  /** Which shape of the page it is. */
  no: number;
  /** The sides that the page doesn't draw, for one that is closed by eye. */
  open?: [Vec2, Vec2][];
}
const lineOf = (s: SheetShape) => (s.stroke === null ? null : `${s.stroke} ${(s.width ?? 0).toFixed(2)}`);

const convex = (pts: Vec2[]) => {
  const turns = pts.map((p, i) => { const [q, r] = [pts[(i + 1) % pts.length], pts[(i + 2) % pts.length]]; return Math.sign((q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x)); });
  return turns.every((t) => t === turns[0] && t);
};

const level = (pts: Vec2[]) => pts.every((p, i) => !i || Math.min(Math.abs(p.x - pts[i - 1].x), Math.abs(p.y - pts[i - 1].y)) < 0.06);
/** Whether no two sides of an outline with level and upright sides touch each other, but for those that follow one another. */
const simple = (pts: Vec2[]) => {
  const side = pts.map((p, i) => boxOf([p, pts[(i + 1) % pts.length]]));
  return side.every((a, i) => side.every((b, j) => j <= i + 1 || (i === 0 && j === side.length - 1) || a.maxX < b.minX - 0.01 || b.maxX < a.minX - 0.01 || a.maxY < b.minY - 0.01 || b.maxY < a.minY - 0.01));
};

/** Closed shapes and pictures that can be a panel, by their corners. */
export function outlinesOn(page: SheetPage, o: FaceOptions): Outline[] {
  const out: Outline[] = [];
  const add = (raw: Vec2[], line: string | null, no: number, picture?: true, open?: [Vec2, Vec2][]) => {
    const box = boxOf(raw);
    if (Math.min(wide(box), high(box)) < o.least || Math.max(wide(box), high(box)) > o.most) return;
    if (o.within && overlap(box, o.within) < 0.5 * boxArea(box)) return;
    const pts = cornersOf(raw);
    if (pts.length < 3 || Math.abs(ringArea(pts)) < 0.15 * boxArea(box)) return;
    out.push({ pts, box, line, no, ...(picture ? { picture } : {}), ...(open ? { open } : {}) });
  };
  for (const [no, s] of page.shapes.entries()) {
    if (s.dashed || s.cut || s.pts.length > 60) continue;
    // Programs color walls with triangles that have no line of their own.
    if (s.pts.length === 3 && s.fill !== null && (s.stroke === null || s.stroke === s.fill)) continue;
    // Some programs leave the last side of a shape to be closed by eye.
    const back = !s.closed && s.pts.length > 3 && dist(s.pts[0], s.pts[s.pts.length - 1]) < 0.2;
    // Boards cut off by a window or the end of the wall are often drawn with three sides.
    const [a, b, c, d] = s.pts;
    const three = !s.closed && s.pts.length === 4 && dist(a, b) > 1 && dist(c, d) > 1 && Math.abs(dist(a, b) - dist(c, d)) < 0.1 && Math.abs(dist(b, c) - dist(a, d)) < 0.1;
    // One end can be plumb and the other square to the slope. Whether the fourth side shows is looked at later.
    const four = !s.closed && s.pts.length === 4 && convex(s.pts) && [[dist(a, b), dist(c, d)], [dist(b, c), dist(a, d)]].every(([p, q]) => Math.min(p, q) > 1 && Math.max(p, q) < 1.3 * Math.min(p, q));
    if (three || four) add(s.pts, lineOf(s), no, undefined, [[d, a]]);
    else if (o.corners && !s.closed && !back && s.pts.length > 3 && s.pts.length < 9 && level(s.pts)) {
      // Cut out at a corner by a window, and the two sides along the window are not drawn.
      const [from, to] = [s.pts[s.pts.length - 1], s.pts[0]];
      if (Math.min(Math.abs(from.x - to.x), Math.abs(from.y - to.y)) > 0.2) for (const c of [{ x: from.x, y: to.y }, { x: to.x, y: from.y }]) if (simple([...s.pts, c])) add([...s.pts, c], lineOf(s), no, undefined, [[from, c], [c, to]]);
    } else if (s.closed || back) add(back ? s.pts.slice(0, -1) : s.pts, lineOf(s), no);
  }
  for (const p of page.pictures ?? []) add(p, null, Infinity, true);
  return out;
}

export function colorFaces(page: SheetPage, look: PageLook, color: { rgb: Rgb; spread: number }, texts: SheetText[], o: FaceOptions): Faces {
  const { k, w, h } = look;
  const reach = Math.min(40, Math.max(18, color.spread * 2.6));
  const INK = 0;
  const YES = 1;
  const UNDER = 2;
  // ---- What each pixel says: the color, something else, or a label that hides what is there ----
  const says = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < says.length; i++, j += 4) if (near(look.rgba, j, color.rgb, reach)) says[i] = YES;
  const col = (x: number) => Math.min(w - 1, Math.max(0, Math.floor(x * k)));
  const row = (y: number) => Math.min(h - 1, Math.max(0, Math.floor((page.height - y) * k)));
  const cover = (b: Box, inside: (p: Vec2) => boolean = () => true) => {
    for (let j = row(b.maxY); j <= row(b.minY); j++) for (let i = col(b.minX); i <= col(b.maxX); i++) if (inside({ x: (i + 0.5) / k, y: page.height - (j + 0.5) / k })) says[j * w + i] = UNDER;
  };
  const written = texts.map((t) => ({ ...grow(textBox(t), 0.6), t }));
  const writtenTree = new RBush<(typeof written)[number]>().load(written);
  for (const b of written) cover(b);
  // Bubbles, tags and the white boxes behind texts.
  const light = (c: string | null) => c === "#ffffff";
  // Holes for screws and rivets are part of a board.
  for (const d of page.dots) if (d.r < 2.5) cover({ minX: d.c.x - d.r, minY: d.c.y - d.r, maxX: d.c.x + d.r, maxY: d.c.y + d.r }, (p) => dist(p, d.c) < d.r + 0.8 / k);
  for (const d of page.dots) if (writtenTree.search({ minX: d.c.x - d.r, minY: d.c.y - d.r, maxX: d.c.x + d.r, maxY: d.c.y + d.r }).some((q) => dist(q.t.c, d.c) < d.r && q.t.h > 0.25 * d.r)) cover(boxOf([{ x: d.c.x - d.r, y: d.c.y - d.r }, { x: d.c.x + d.r, y: d.c.y + d.r }]), (p) => dist(p, d.c) < d.r + 0.5);
  for (const s of page.shapes) {
    if (!s.closed || s.pts.length > 80) continue;
    const b = boxOf(s.pts);
    if (boxArea(b) > 8000 || (!light(s.fill) && !s.curved)) continue;
    // A white box can come as two triangles.
    const half = s.pts.length === 3;
    const mine = writtenTree.search(b).filter((q) => (half ? overlap(q, b) > 0.8 * boxArea(q) : pointInRing(q.t.c, s.pts)));
    if (mine.length && mine.reduce((sum, q) => sum + boxArea(q), 0) * (s.curved ? 14 : 3.5) > boxArea(b)) cover(grow(b, 0.5), s.curved ? (p) => pointInRing(p, s.pts) : undefined);
  }
  // Arrowheads and the thick bars of section marks lie on a board, they don't divide it.
  const dark = (c: string | null) => !!c && /^#[0-5].[0-5].[0-5].$/.test(c) && !near([1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as unknown as Uint8Array, 0, color.rgb, 40);
  for (const s of page.shapes) {
    if (s.pts.length > 12) continue;
    const b = boxOf(s.pts);
    if (Math.max(wide(b), high(b)) > 30) continue;
    if (s.closed && dark(s.fill) && boxArea(b) < 160) cover(grow(b, 0.7), Math.abs(ringArea(s.pts)) > 0.95 * boxArea(b) ? undefined : (p) => pointInRing(p, s.pts) || s.pts.some((q, i) => near2(p, q, s.pts[(i + 1) % s.pts.length], 0.7)));
    else if (s.stroke && dark(s.stroke) && (s.width ?? 0) > 1.2) for (let i = 1; i < s.pts.length; i++) cover(grow(boxOf([s.pts[i - 1], s.pts[i]]), s.width! / 2 + 0.7), (p) => near2(p, s.pts[i - 1], s.pts[i], s.width! / 2 + 0.7));
  }
  const at = (x: number, y: number) => says[row(y) * w + col(x)];
  // Where the page paints the color as filled shapes, those tell what is under labels and thin lines, and exactly where it ends.
  const paint = painted(page, look, color.rgb, says, reach, (s) => s.pts.length <= 12 && dark(s.fill) && boxArea(boxOf(s.pts)) < 160);
  /** What a place is made of. Without such shapes, what it shows. */
  const is = paint ? paint.is : says;
  const made = (x: number, y: number) => is[row(y) * w + col(x)];

  // ---- Closed outlines ----
  /** An edge that shows: along it, or right beside it, is something else than the color. */
  const step = 1.2 / k;
  const shows = (a: Vec2, b: Vec2): number => {
    const l = dist(a, b);
    const n = Math.max(3, Math.min(60, Math.round(l)));
    const across = { x: (-(b.y - a.y) / l) * step, y: ((b.x - a.x) / l) * step };
    let [yes, of] = [0, 0];
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      const v = [at(p.x, p.y), at(p.x + across.x, p.y + across.y), at(p.x - across.x, p.y - across.y)];
      if (v.includes(UNDER)) continue;
      of++;
      if (v.includes(INK)) yes++;
    }
    return of ? yes / of : 1;
  };
  /** How much of the color shows right inside of a side. */
  const colored = (a: Vec2, b: Vec2, deep: number): number => {
    const l = dist(a, b);
    const n = Math.max(4, Math.min(60, Math.round(l * k)));
    // Counterclockwise: inside lies to the left.
    // A little deeper too: a trim or a thick line may run along the end of a wall.
    const tries = [0.35 + 1 / k, 0.6 + 2 / k, Math.min(2.4, deep)].map((d) => {
      const to = { x: (-(b.y - a.y) / l) * d, y: ((b.x - a.x) / l) * d };
      let [yes, of] = [0, 0];
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n;
        const v = made(a.x + (b.x - a.x) * t + to.x, a.y + (b.y - a.y) * t + to.y);
        if (v === UNDER) continue;
        of++;
        if (v === YES) yes++;
      }
      return of ? yes / of : 1;
    });
    return Math.max(...tries);
  };
  /** How much of a shape shows the color. Null when labels hide it. */
  const part = (pts: Vec2[], b: Box): { seen: number | null } => {
    const inner = Math.min(0.6, 0.2 * Math.min(wide(b), high(b)));
    const s = Math.max(0.7 / k, Math.sqrt(boxArea(b) / 900));
    let [yes, no, under, all] = [0, 0, 0, 0];
    const rect = pts.length === 4 && Math.abs(ringArea(pts)) > 0.99 * boxArea(b);
    for (let y = b.minY + inner; y <= b.maxY - inner; y += s)
      for (let x = b.minX + inner; x <= b.maxX - inner; x += s) {
        if (!rect && !pointInRing({ x, y }, pts)) continue;
        const v = made(x, y);
        if (at(x, y) === UNDER) under++;
        if (v === YES) yes++;
        else if (v !== UNDER) no++;
        all++;
      }
    // Hidden, but painted with something else beneath the label, is not hidden.
    return { seen: all && (under < 0.93 * all || no > yes) ? yes / (yes + no) : null };
  };
  type Own = Face & { area: number; edge: number; line: string | null; no: number; picture?: true };
  let own: Own[] = [];
  /** Whether the outline of another board begins right beyond a side. Then there is a joint, however faint it shows. */
  const next = (c: Outline, side: Box) => outlines.some((q) => q !== c && q.line === c.line && (high(side) > wide(side)
    ? Math.min(Math.abs(q.box.minX - side.minX), Math.abs(q.box.maxX - side.minX)) < 0.7 && Math.min(q.box.maxY, side.maxY) - Math.max(q.box.minY, side.minY) > 0.8 * high(side) && overlap(q.box, c.box) < 0.1 * boxArea(c.box)
    : Math.min(Math.abs(q.box.minY - side.minY), Math.abs(q.box.maxY - side.minY)) < 0.7 && Math.min(q.box.maxX, side.maxX) - Math.max(q.box.minX, side.minX) > 0.8 * wide(side) && overlap(q.box, c.box) < 0.1 * boxArea(c.box)));
  /**
   * Whether the color goes on beyond a side that isn't drawn, or was painted over: between two windows a board is wider than
   * the lines around it, and a larger one can lie over the line of a smaller one.
   */
  const goesOn = (c: Outline) => (c.picture ? [] : c.pts.map((p, i): [Vec2, Vec2] => [p, c.pts[(i + 1) % c.pts.length]])).some(([a, b]) => {
    const l = dist(a, b);
    if (!c.open?.some((s) => s.every((p) => [a, b].some((q) => dist(p, q) < 0.1))) && (shows(a, b) > 0.3 || paint?.over({ ...boxOf([a, b]), no: c.no }) !== false || next(c, boxOf([a, b])))) return false;
    const [x, y] = [(b.y - a.y) / l, (a.x - b.x) / l];
    const way = pointInRing({ x: (a.x + b.x) / 2 + x * 0.2, y: (a.y + b.y) / 2 + y * 0.2 }, c.pts) ? -1 : 1;
    const n = Math.max(8, Math.min(80, Math.round(l)));
    let yes = 0;
    for (let i = 0; i < n; i++) {
      const p = { x: a.x + ((b.x - a.x) * (i + 0.5)) / n, y: a.y + ((b.y - a.y) * (i + 0.5)) / n };
      // A joint that another board draws is an end as well.
      if ([0, 0.2, 0.4, 0.6, 1, 1.4].every((d) => at(p.x + way * x * d, p.y + way * y * d) !== INK && (d < 0.2 || made(p.x + way * x * d, p.y + way * y * d) === YES))) yes++;
    }
    return yes > 0.1 * n && (yes / n) * l > 2;
  });
  /** Of the two ways to close a corner that isn't drawn, whether this one is right: the board has the corner when its color is there. */
  const cornered = (c: Outline) => {
    if (c.open?.length !== 2) return true;
    const b = boxOf(c.open.flat());
    let yes = 0;
    for (let i = 0; i < 9; i++) for (let j = 0; j < 9; j++) if (made(b.minX + ((i + 0.5) / 9) * wide(b), b.minY + ((j + 0.5) / 9) * high(b)) === YES) yes++;
    return pointInRing({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }, c.pts) === (yes > 40);
  };
  const same = new Set<string>();
  const under: Outline[] = [];
  /** Those that something drawn over one side covers partly. */
  const wholes: Outline[] = [];
  const outlines = outlinesOn(page, { ...o, corners: true });
  for (const c of outlines) {
    const key = [c.box.minX, c.box.minY, c.box.maxX, c.box.maxY].map((v) => Math.round(v * 4)).join(" ") + ` ${c.pts.length}`;
    if (same.has(key)) continue;
    const { seen } = part(c.pts, c.box);
    if (seen === null) under.push(c);
    if (seen === null || seen < 0.5) continue;
    // Painted over: an older layout beneath the one that shows.
    if (isUnder(c) || !cornered(c) || goesOn(c)) continue;
    const l = c.pts.map((p, i) => dist(p, c.pts[(i + 1) % c.pts.length]));
    const shown = c.pts.map((p, i) => shows(p, c.pts[(i + 1) % c.pts.length]));
    // Each side has to be seen, not just most of the way round: triangles that color a wall share an edge with it.
    if (shown.some((v) => v < 0.6) || shown.reduce((sum, v, i) => sum + v * l[i], 0) < 0.8 * l.reduce((p, q) => p + q, 0)) continue;
    // Something drawn over one side of it leaves a smaller piece, which its lines give.
    const bare = c.pts.filter((p, i) => colored(p, c.pts[(i + 1) % c.pts.length], 0.12 * Math.min(wide(c.box), high(c.box))) < 0.5 && colored(p, c.pts[(i + 1) % c.pts.length], 0.06 * Math.max(wide(c.box), high(c.box))) < 0.5).length;
    if (bare === 1 && c.pts.length === 4 && Math.abs(ringArea(c.pts)) > 0.985 * boxArea(c.box)) wholes.push(c);
    if (bare) continue;
    same.add(key);
    own.push({ ring: c.pts, box: c.box, own: true, seen, area: Math.abs(ringArea(c.pts)), edge: Math.min(...shown), line: c.line, no: c.no, ...(c.picture ? { picture: true as const } : {}) });
  }
  own.sort((a, b) => b.area - a.area);
  const ownTree = new RBush<Box & { f: Own }>().load(own.map((f) => ({ ...f.box, f })));
  const common = (a: Own, b: Own) => {
    const over = overlap(a.box, b.box);
    if (!over || (a.area > 0.985 * boxArea(a.box) && b.area > 0.985 * boxArea(b.box))) return over;
    return booleanPolygons([a.ring], [b.ring], "intersect").reduce((sum, r) => sum + ringArea(r), 0);
  };
  function isUnder(c: Outline) {
    return !!paint && c.line !== null && page.shapes[c.no]?.fill === null && c.pts.filter((p, i) => !paint.over({ ...boxOf([p, c.pts[(i + 1) % c.pts.length]]), no: c.no })).length > 0.5 * c.pts.length;
  }
  const gone = new Set<Own>();
  /** Drawn twice, once as long as many others and once cut short: the one like the others counts. */
  const alike = (f: Own) => own.filter((q) => q.line === f.line && Math.abs(wide(q.box) - wide(f.box)) < 0.15 && Math.abs(high(q.box) - high(f.box)) < 0.15).length;
  const likeOthers = (f: Own, q: Own) => {
    if (f.line !== q.line || (["minX", "maxX", "minY", "maxY"] as const).filter((e) => Math.abs(f.box[e] - q.box[e]) < 0.1).length !== 3 || common(f, q) < 0.9 * Math.max(f.area, q.area)) return false;
    const n = alike(f);
    return n > 9 && n > 5 * alike(q);
  };
  // The same panel is often drawn twice a hair apart: itself, and the frame or trim behind it. The one drawn as most panels
  // of this color are counts, and one that a picture or a filling ends at before that.
  const often = new Map<string | null, number>();
  for (const f of own) if (!f.picture) often.set(f.line, (often.get(f.line) ?? 0) + 1);
  const twin = (a: Own, b: Own) => (["minX", "maxX", "minY", "maxY"] as const).every((e) => Math.abs(a.box[e] - b.box[e]) < 2) && common(a, b) > 0.88 * Math.max(a.area, b.area);
  const exact = (a: Own, b: Own) => (["minX", "maxX", "minY", "maxY"] as const).every((e) => Math.abs(a.box[e] - b.box[e]) < 0.1);
  const filled = (f: Own) => ownTree.search(f.box).some(({ f: q }) => q.picture && q !== f && exact(q, f));
  for (const f of own) {
    if (f.picture || gone.has(f)) continue;
    for (const { f: q } of ownTree.search(f.box)) {
      if (q === f || q.picture || gone.has(q) || exact(f, q) || !twin(f, q)) continue;
      const [a, b] = [filled(f), filled(q)];
      const better = a !== b ? a : (often.get(f.line) ?? 0) > 2 * (often.get(q.line) ?? 0);
      if (better) gone.add(q);
    }
  }
  // Where pictures end exactly at the outlines of the panels, one without such an outline tells the size better than a frame near it.
  const pictures = own.filter((f) => f.picture);
  const lined = (f: Own) => ownTree.search(f.box).some(({ f: q }) => !q.picture && exact(q, f));
  if (pictures.length > 3 && pictures.filter(lined).length > 0.6 * pictures.length)
    for (const f of pictures) if (!lined(f)) for (const { f: q } of ownTree.search(f.box)) if (!q.picture && twin(f, q)) gone.add(q);
  for (const f of own) {
    if (gone.has(f)) continue;
    for (const { f: q } of ownTree.search(f.box)) if (q !== f && !gone.has(q) && likeOthers(f, q)) gone.add(q);
    // One around several others is the wall, and the picture behind panels that have outlines.
    const inside = ownTree.search(f.box).map((x) => x.f).filter((q) => q !== f && !gone.has(q) && (q.area < f.area || (f.picture && !q.picture)) && common(q, f) > 0.9 * q.area);
    const full = inside.reduce((sum, q) => (inside.some((r) => r !== q && r.area > q.area && common(q, r) > 0.8 * q.area) ? sum : sum + q.area), 0);
    // A newer layout drawn over it.
    if (paint && f.line && inside.some((q) => q.line === f.line && q.no > f.no)) gone.add(f);
    else if (full > (inside.length > 1 || f.picture ? 0.55 : 0.97) * f.area) gone.add(f);
    else if (inside.some((q) => (q.edge > f.edge + 0.15 && q.area > 0.3 * f.area) || (q.area > 0.6 * f.area && (q.seen ?? 0) > (f.seen ?? 0) + 0.05))) gone.add(f);
    else for (const q of inside) gone.add(q);
  }
  own = own.filter((f) => !gone.has(f));
  // Two that lie half on each other can't both be there. The one that shows more counts, and on a painted wall the one drawn
  // last: the other one is an older layout beneath it.
  const first = (f: Own, q: Own) => (paint && f.line && f.line === q.line && Math.abs((f.seen ?? 0) - (q.seen ?? 0)) < 0.05 ? f.no > q.no : (f.seen ?? 0) >= (q.seen ?? 0));
  for (const f of own) for (const { f: q } of ownTree.search(f.box)) if (q !== f && !gone.has(f) && !gone.has(q) && common(f, q) > 0.5 * Math.min(f.area, q.area)) gone.add(first(f, q) ? q : f);
  own = own.filter((f) => !gone.has(f));

  // Outlines that a label hides count when they stand in line with a neighbor that shows, and are drawn like it.
  const placed = new RBush<Box & { f: Own }>().load(own.map((f) => ({ ...f.box, f })));
  for (let again = true; again; ) {
    again = false;
    for (const c of under) {
      const close = placed.search(grow(c.box, 1.2)).map((x) => x.f);
      if (close.some((f) => overlap(f.box, c.box) > 0.1 * boxArea(c.box))) continue;
      const level = (f: Own) => Math.abs(f.box.minY - c.box.minY) < 0.1 && Math.abs(f.box.maxY - c.box.maxY) < 0.1;
      const plumb = (f: Own) => Math.abs(f.box.minX - c.box.minX) < 0.1 && Math.abs(f.box.maxX - c.box.maxX) < 0.1;
      if (c.picture || !close.some((f) => f.line === c.line && (level(f) || plumb(f)))) continue;
      const f: Own = { ring: c.pts, box: c.box, own: true, seen: null, area: Math.abs(ringArea(c.pts)), edge: 1, line: c.line, no: c.no };
      own.push(f);
      placed.insert({ ...f.box, f });
      again = true;
    }
  }

  // Boards of one wall are drawn with one kind of line. Others on them are dimensions, leaders and section marks.
  const kinds = new Map<string, number>();
  for (const f of own) if (f.line) kinds.set(f.line, (kinds.get(f.line) ?? 0) + 1);
  const joints = own.length > 3 ? new Set([...kinds].filter(([, v]) => v > 0.02 * own.length).map(([key]) => key)) : null;
  const sides = straight(page.shapes, joints);
  const ribbing = ribs(page.shapes, sides);
  const segs = new RBush<Box & Seg>().load(sides.filter((s) => !ribbing.lines.has(s)));
  // Where the page paints the wall, the outline of a board that ends at a window or goes on beneath something else tells the
  // board together with what is painted there.
  const cutOff = new Map<Own, Vec2[]>();
  const boards = new Set<Own>();
  if (paint && joints) {
    for (const f of own) if (f.line && joints.has(f.line)) {
      boards.add(f);
      // A trim painted over one side of it: the color ends a little before the outline does.
      const lapped = (p: Vec2, q: Vec2) => {
        const l = dist(p, q);
        const at = [0.2, 0.35, 0.5, 0.65, 0.8].map((t) => ({ x: p.x + (q.x - p.x) * t - ((q.y - p.y) / l) * 0.7, y: p.y + (q.y - p.y) * t + ((q.x - p.x) / l) * 0.7 }));
        return at.filter((v) => made(v.x, v.y) !== YES && paint.at(v)).length > 3;
      };
      if (f.ring.length === 4 && f.seen !== null && f.ring.some((p, i) => lapped(p, f.ring[(i + 1) % 4]))) cutOff.set(f, f.ring);
    }
    const parts = outlines.filter((c) => c.line && joints.has(c.line) && Math.abs(ringArea(c.pts)) > 0.985 * boxArea(c.box)).map((c) => ({ c, area: boxArea(c.box) })).sort((a, b) => b.c.no - a.c.no);
    for (const { c } of parts) {
      if (placed.search(c.box).some(({ f }) => overlap(f.box, c.box) > 0.5 * Math.min(boxArea(c.box), boxArea(f.box))) || isUnder(c) || !cornered(c) || goesOn(c)) continue;
      const pts = within(c.box, (x, y) => made(x, y) === YES);
      if (!pts) continue;
      const box = boxOf(pts);
      if (Math.min(wide(box), high(box)) < o.least || Math.abs(ringArea(pts)) < 0.25 * boxArea(box)) continue;
      // The end of a board beneath a panel of this color.
      if (placed.search(box).some(({ f }) => overlap(f.box, box) > 0.5 * boxArea(box))) continue;
      const f: Own = { ring: pts, box, own: true, seen: 1, area: Math.abs(ringArea(pts)), edge: 1, line: c.line, no: c.no };
      own.push(f);
      boards.add(f);
      placed.insert({ ...box, f });
      if (pts.length > 4) continue;
      const all = within(c.box, (x, y) => paint.at({ x, y }));
      if (all?.length === 4 && boxArea(boxOf(all)) > f.area + 0.3 * Math.min(wide(box), high(box))) cutOff.set(f, all);
    }
  }

  // What is only hatched is no board, so no joint is between it and one.
  const bare = new Set(paint ? own.filter((f) => onlyLines(f.ring, f.box)) : []);

  // ---- The gap between neighbors ----
  const gaps: number[] = [];
  for (const f of own)
    for (const { f: q } of placed.search({ ...f.box, maxX: f.box.maxX + 2, maxY: f.box.maxY + 2 })) {
      if (q === f) continue;
      const [x, y] = [q.box.minX - f.box.maxX, q.box.minY - f.box.maxY];
      if (x > 0.03 && y < -0.5) gaps.push(x);
      else if (y > 0.03 && x < -0.5) gaps.push(y);
    }
  gaps.sort((a, b) => a - b);
  const joint = gaps.length > 2 ? gaps[gaps.length >> 1] : 0;

  // ---- What is left of the color ----
  const left = is.slice();
  for (const f of own) {
    const b = grow(f.box, 0.6);
    const rect = f.area > 0.985 * boxArea(f.box);
    for (let j = row(b.maxY); j <= row(b.minY); j++) for (let i = col(b.minX); i <= col(b.maxX); i++) if (rect || pointInRing({ x: (i + 0.5) / k, y: page.height - (j + 0.5) / k }, f.ring)) left[j * w + i] = INK;
  }
  // What a label hides and a hair of color above it are no boards of their own.
  const usual = own.map((f) => Math.min(wide(f.box), high(f.box))).sort((a, b) => a - b)[own.length >> 1] ?? 0;
  const blobs = patches(left, w, h, k, page.height, o.within);
  const found: Face[] = [];
  const foundTree = new RBush<Box & { f: Face }>();
  // Two patches can reach around each other, and then both have the boards between them.
  for (const b of blobs) for (const f of divide(b)) if (!foundTree.search(f.box).some(({ f: q }) => overlap(q.box, f.box) > 0.9 * Math.max(boxArea(q.box), boxArea(f.box)))) {
    found.push(f);
    foundTree.insert({ ...f.box, f });
  }
  evened();
  for (const f of found) closedByLines(f);
  for (const f of found) {
    // Three sides in common, and the fourth goes on beneath what covers it.
    const c = wholes.filter((q) => overlap(q.box, f.box) > 0.95 * boxArea(f.box) && (["minX", "maxX", "minY", "maxY"] as const).filter((e) => Math.abs(q.box[e] - f.box[e]) < 0.5 + joint).length === 3).sort((p, q) => boxArea(p.box) - boxArea(q.box))[0];
    if (c) f.whole = c.pts;
  }
  // A picture has no outline of its own.
  const inLines = new Map<Own, Box>();
  for (const f of own) if (f.picture && !lined(f)) {
    const was = f.box;
    closedByLines(f);
    if ((["minX", "maxX", "minY", "maxY"] as const).some((e) => Math.abs(f.box[e] - was[e]) > 0.4)) inLines.set(f, was);
  }
  const faces: Face[] = [...own.map((f) => ({ ring: f.ring, box: f.box, own: true, seen: f.seen, ...(boards.has(f) ? { board: true as const } : {}), ...((inLines.get(f) ?? ends(f)) ? { colorEnd: (inLines.get(f) ?? ends(f))! } : {}), ...(cutOff.has(f) ? { whole: cutOff.get(f)! } : {}) })), ...found];
  if (paint) {
    const only = faces.filter((f, i) => (i < own.length ? bare.has(own[i]) : onlyLines(f.ring, f.box)));
    // Where most of a sheet is hatched, that is how it shows this color.
    if (only.length < 0.3 * faces.length) for (const f of only) f.hatched = true;
  }

  const boxed = (f: Face, box: Box) => {
    f.box = box;
    f.ring = [{ x: box.minX, y: box.minY }, { x: box.maxX, y: box.minY }, { x: box.maxX, y: box.maxY }, { x: box.minX, y: box.maxY }];
    delete f.colorEnd;
    delete f.whole;
  };
  const ribOf = (b: Box) => ribbing.boxes.find((r) => overlap(r, b) > 0.5 * boxArea(b));
  for (const f of faces) {
    const rib = ribOf(f.box);
    if (!rib) continue;
    f.ribbed = true;
    // Seen from the side, the end of a corrugated sheet is as wavy as its profile, and where one shape of paint ends and the
    // next begins it can be a hair out. The sheet is cut straight, at the crests.
    const [lo, hi, at] = rib.up ? (["minY", "maxY", "y"] as const) : (["minX", "maxX", "x"] as const);
    const [from, to, across] = rib.up ? (["minX", "maxX", "x"] as const) : (["minY", "maxY", "y"] as const);
    const deep = 0.55 * rib.pitch;
    const straight = (p: Vec2) => p[at] - f.box[lo] < deep || f.box[hi] - p[at] < deep || p[across] - f.box[from] < 1.2 || f.box[to] - p[across] < 1.2;
    if (f.ring.length > 4 && f.box[hi] - f.box[lo] > deep && Math.abs(ringArea(f.ring)) > 0.9 * boxArea(f.box) && f.ring.every(straight)) boxed(f, f.box);
  }
  // Where the paint stops in the troughs of such an end, the sheet goes on to the crests, as far as its ribs do.
  for (const f of faces) {
    const rib = f.ribbed && f.ring.length === 4 ? ribOf(f.box) : undefined;
    if (!rib) continue;
    const [lo, hi] = rib.up ? (["minY", "maxY"] as const) : (["minX", "maxX"] as const);
    const deep = 0.55 * rib.pitch;
    const box = { ...f.box };
    if (box[lo] - rib[lo] > 0.3 && box[lo] - rib[lo] < deep) box[lo] = rib[lo];
    if (rib[hi] - box[hi] > 0.3 && rib[hi] - box[hi] < deep) box[hi] = rib[hi];
    if (box[lo] !== f.box[lo] || box[hi] !== f.box[hi]) boxed(f, box);
  }
  // The lines of a color of their own, not the edge of a shape of paint, and not white, which shows what is hidden behind.
  const lines = (up: boolean, area: Box) => segs.search(area).filter((g) => {
    const { stroke, fill } = page.shapes[g.no];
    return g.up === up && g.joint && stroke !== fill && stroke !== "#ffffff";
  });
  // The same, whatever kind of line it is, as long as it isn't dashed.
  const drawn = (up: boolean, area: Box) => segs.search(area).filter((g) => {
    const { stroke, fill, dashed } = page.shapes[g.no];
    return g.up === up && stroke !== null && !dashed && stroke !== fill && stroke !== "#ffffff";
  });
  const reaches = (g: Box & Seg, from: number, to: number) => Math.min(to, g.up ? g.maxY : g.maxX) - Math.max(from, g.up ? g.minY : g.minX);
  // The line runs on the paint of this color from end to end.
  const paintedBoth = (g: Box & Seg) => !!paint && [0.02, 0.25, 0.5, 0.75, 0.98].every((t) => paint.at(g.up ? { x: g.minX - 1.5, y: g.minY + t * (g.maxY - g.minY) } : { x: g.minX + t * (g.maxX - g.minX), y: g.minY - 1.5 }));
  // Paint can end a little short of the joint along the ribs. Where no joint line is at the end of a panel and one runs
  // just beyond it, the sheet goes on to that line.
  for (const f of faces) {
    const rib = f.ribbed && f.ring.length === 4 ? ribOf(f.box) : undefined;
    if (!rib) continue;
    const [lo, hi, from, to] = rib.up ? (["minX", "maxX", "minY", "maxY"] as const) : (["minY", "maxY", "minX", "maxX"] as const);
    const box = { ...f.box };
    for (const [side, way] of [[lo, -1], [hi, 1]] as const) {
      const [a, b] = [f.box[side] - way * 0.6, f.box[side] + way * 3];
      const at = lines(rib.up, { ...f.box, [lo]: Math.min(a, b), [hi]: Math.max(a, b) })
        .filter((g) => !!page.shapes[g.no].width && reaches(g, f.box[from], f.box[to]) > 0.9 * (f.box[to] - f.box[from]))
        .map((g) => (g[lo] - f.box[side]) * way);
      if (at.length && at.every((d) => d > 0.6)) box[side] = f.box[side] + way * Math.min(...at);
    }
    if (box[lo] !== f.box[lo] || box[hi] !== f.box[hi]) boxed(f, box);
  }
  // Where programs paint one ribbed sheet as several shapes, with no joint between them, it is one sheet. Upright on level
  // ribs, any line of its own is a joint if it runs from side to side, as the dashes of a section mark don't. Along the ribs
  // only a line with a width is one.
  const merged = new Set<Face>();
  for (const rib of ribbing.boxes) {
    // Along first, so a panel painted in rows is put together before its sides are compared, and once more for what the
    // sides brought together.
    for (const up of [rib.up, !rib.up, rib.up]) {
      // `up` is which way the joint between two shapes would run.
      const [lo, hi, from, to] = up ? (["minX", "maxX", "minY", "maxY"] as const) : (["minY", "maxY", "minX", "maxX"] as const);
      const along = up === rib.up;
      const joint = (edge: number, a: number, b: number) => {
        const at = up ? { minX: edge - 0.6, maxX: edge + 0.6, minY: a, maxY: b } : { minX: a, maxX: b, minY: edge - 0.6, maxY: edge + 0.6 };
        // Along the ribs a line with a width stops them being put together, of whatever kind it is.
        return (along ? drawn(up, at).filter((g) => !!page.shapes[g.no].width) : lines(up, at)).some((g) => reaches(g, a, b) > 0.9 * (b - a));
      };
      const mine = faces.filter((f) => !merged.has(f) && f.ribbed && f.ring.length === 4 && overlap(rib, f.box) > 0.5 * boxArea(f.box)).sort((a, b) => a.box[from] - b.box[from] || a.box[lo] - b.box[lo]);
      for (const f of mine) {
        if (merged.has(f)) continue;
        for (;;) {
          const g = mine.find((g) => g !== f && !merged.has(g) && Math.abs(g.box[from] - f.box[from]) < 0.6 && Math.abs(g.box[to] - f.box[to]) < 0.6 && g.box[lo] - f.box[hi] > -0.6 && g.box[lo] - f.box[hi] < (along ? 1.5 : 0.6));
          if (!g || joint(f.box[hi], f.box[from], f.box[to]) || joint(g.box[lo], f.box[from], f.box[to])) break;
          boxed(f, { minX: f.box.minX, minY: f.box.minY, maxX: Math.max(f.box.maxX, g.box.maxX), maxY: Math.max(f.box.maxY, g.box.maxY) });
          merged.add(g);
        }
      }
    }
  }
  // What lies within a panel of such a wall is a part of its sheet: a crest, or paint laid twice.
  const sheets = faces.filter((f) => !merged.has(f)).sort((a, b) => boxArea(b.box) - boxArea(a.box));
  for (const [i, f] of sheets.entries()) if (sheets.slice(0, i).reduce((sum, g) => sum + (g.ribbed && !merged.has(g) && g.ring.length === 4 ? overlap(g.box, f.box) : 0), 0) > 0.9 * boxArea(f.box)) merged.add(f);
  for (let i = faces.length - 1; i >= 0; i--) if (merged.has(faces[i])) faces.splice(i, 1);

  // Two lines close beside each other that run down a whole wall and cross this panel from side to side: the edges of a joint.
  const doubled = (f: Face, up: boolean, drawn: (Box & Seg)[]): [number, number] | undefined => {
    const [lo, hi, from, to] = up ? (["minX", "maxX", "minY", "maxY"] as const) : (["minY", "maxY", "minX", "maxX"] as const);
    const side = f.box[to] - f.box[from];
    const whole = drawn.filter((g) => g[lo] - f.box[lo] > o.least && f.box[hi] - g[lo] > o.least && reaches(g, f.box[from], f.box[to]) > 0.98 * side && (up ? g.maxY - g.minY : g.maxX - g.minX) > 3 * side && paintedBoth(g)).sort((a, b) => a[lo] - b[lo]);
    const i = whole.findIndex((g, j) => j > 0 && g[lo] - whole[j - 1][lo] > 0.2 && g[lo] - whole[j - 1][lo] < 1.6 && lineOf(page.shapes[g.no]) === lineOf(page.shapes[whole[j - 1].no]));
    return i < 0 ? undefined : [whole[i - 1][lo], whole[i][lo]];
  };
  // A joint drawn with both its edges, one line down the whole of a painted wall, divides the sheets it crosses.
  for (const up of [true, false]) {
    const [lo, hi] = up ? (["minX", "maxX"] as const) : (["minY", "maxY"] as const);
    for (let i = 0; i < faces.length; i++) {
      const f = faces[i];
      if (f.ring.length !== 4 || Math.abs(ringArea(f.ring)) < 0.999 * boxArea(f.box)) continue;
      const pair = doubled(f, up, lines(up, f.box));
      if (!pair) continue;
      const rest = { ...f, box: { ...f.box } };
      boxed(rest, { ...f.box, [lo]: pair[1] });
      boxed(f, { ...f.box, [hi]: pair[0] });
      faces.push(rest);
    }
  }
  // Where those lines are not of the kind the joints of this sheet have, they may still be one. The panel is left whole and
  // marked.
  for (const f of faces) if (f.ribbed && f.ring.length === 4 && [true, false].some((up) => doubled(f, up, drawn(up, f.box)))) f.crossed = true;
  // What shows the color and is no panel.
  for (const f of found) for (let j = row(f.box.maxY + 0.6); j <= row(f.box.minY - 0.6); j++) for (let i = col(f.box.minX - 0.6); i <= col(f.box.maxX + 0.6); i++) if (f.ring.length === 4 || pointInRing({ x: (i + 0.5) / k, y: page.height - (j + 0.5) / k }, f.ring)) left[j * w + i] = INK;
  for (let i = 0; i < left.length; i++) if (paint?.lines[i]) left[i] = INK;
  const loose = patches(left, w, h, k, page.height, o.within).flatMap((b) => {
    let n = 0;
    for (let j = row(b.maxY); j <= row(b.minY); j++) for (let i = col(b.minX); i <= col(b.maxX); i++) if (left[j * w + i] === YES) n++;
    const area = n / k / k;
    return area > 2 * o.least * o.least && area > 0.25 * o.least * Math.max(wide(b), high(b)) ? [{ box: b, area }] : [];
  }).sort((a, b) => b.area - a.area);
  return { faces, loose, joint };

  /**
   * Where one line stands for the joint between two boards, one of them comes out larger by the joint. Boards laid in rows or
   * columns have one height or width, and that tells which.
   */
  function evened() {
    if (!joint || boards.size < 10) return;
    const all = new RBush<Box & { f: Face }>().load([...own, ...found].map((f) => ({ ...f.box, f })));
    for (const [lo, hi, a, b] of [["minY", "maxY", "minX", "maxX"], ["minX", "maxX", "minY", "maxY"]] as const) {
      const sizes = [...boards].map((f) => f.box[hi] - f.box[lo]).sort((p, q) => p - q);
      const usualSize = sizes[sizes.length >> 1];
      if (sizes.filter((v) => Math.abs(v - usualSize) < 0.06).length < 0.6 * sizes.length) continue;
      for (const f of found) {
        const more = (f.box[hi] - f.box[lo] - usualSize) / joint;
        const off = Math.round(more);
        if (f.ring.length !== 4 || off < 1 || off > 2 || Math.abs(more - off) > 0.25) continue;
        const touches = (e: "lo" | "hi") => all.search(grow(f.box, 0.1)).some(({ f: q }) => q !== f && Math.min(q.box[b], f.box[b]) - Math.max(q.box[a], f.box[a]) > 0.3 * (f.box[b] - f.box[a]) && Math.abs(e === "lo" ? q.box[hi] - f.box[lo] : q.box[lo] - f.box[hi]) < 0.1);
        const [low, high1] = [touches("lo"), touches("hi")];
        if (Number(low) + Number(high1) !== off) continue;
        const box = { ...f.box, [lo]: f.box[lo] + (low ? joint : 0), [hi]: f.box[hi] - (high1 ? joint : 0) };
        Object.assign(f, { box, ring: [{ x: box.minX, y: box.minY }, { x: box.maxX, y: box.minY }, { x: box.maxX, y: box.maxY }, { x: box.minX, y: box.maxY }] });
      }
    }
  }

  /**
   * Four loose lines of one kind that meet at the corners are an outline too. The color can end a hair before them, and a mark
   * drawn over one side leaves a nick, but the panel is what the lines close in.
   */
  function closedByLines(f: Face) {
    if (Math.abs(ringArea(f.ring)) < 0.93 * boxArea(f.box)) return;
    const near1 = segs.search(grow(f.box, 1)).filter((s) => page.shapes[s.no].stroke !== null && !page.shapes[s.no].dashed);
    for (const line of new Set(near1.map((s) => lineOf(page.shapes[s.no])))) {
      const mine = near1.filter((s) => lineOf(page.shapes[s.no]) === line);
      /** Where a line of this kind runs along all of a side, the place nearest to it first. */
      const along = (up: boolean, edge: number, lo: number, hi: number): number | undefined =>
        distinct(mine.filter((s) => s.up === up && Math.abs((up ? s.minX : s.minY) - edge) < 1).map((s) => (up ? s.minX : s.minY)))
          .sort((p, q) => Math.abs(p - edge) - Math.abs(q - edge))
          .find((v) => {
            const on = mine.filter((s) => s.up === up && Math.abs((up ? s.minX : s.minY) - v) < 0.06).map((s) => (up ? [s.minY, s.maxY] : [s.minX, s.maxX])).sort((p, q) => p[0] - q[0]);
            let [have, end] = [0, lo];
            for (const [a, b] of on) if (Math.min(b, hi) > end) {
              have += Math.min(b, hi) - Math.max(a, end);
              end = Math.min(b, hi);
            }
            return have > 0.95 * (hi - lo);
          });
      const b = f.box;
      const [minX, maxX, minY, maxY] = [along(true, b.minX, b.minY, b.maxY), along(true, b.maxX, b.minY, b.maxY), along(false, b.minY, b.minX, b.maxX), along(false, b.maxY, b.minX, b.maxX)];
      if (minX === undefined || maxX === undefined || minY === undefined || maxY === undefined) continue;
      const to = { minX, minY, maxX, maxY };
      // The line of a neighbor beyond the joint runs along a side as well, but no line of this panel ends at it.
      const moved = (["minX", "maxX", "minY", "maxY"] as const).filter((e) => Math.abs(to[e] - b[e]) > 0.1);
      const met = moved.every((e) => mine.some((s) => s.up !== e.endsWith("X") && (e.endsWith("X") ? [minY, maxY].some((v) => Math.abs(s.minY - v) < 0.06) : [minX, maxX].some((v) => Math.abs(s.minX - v) < 0.06)) && Math.abs(s[e] - to[e]) < 0.06));
      if (moved.length > 1 || !met) continue;
      f.box = to;
      f.ring = [{ x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY }];
      return;
    }
  }

  /** Whether most of a shape is hatched and nothing in it is painted. */
  function onlyLines(pts: Vec2[], b: Box): boolean {
    let [hatch, all] = [0, 0];
    const s = Math.max(1 / k, Math.sqrt(boxArea(b) / 400));
    for (let y = b.minY + s / 2; y < b.maxY; y += s) for (let x = b.minX + s / 2; x < b.maxX; x += s) {
      if (!pointInRing({ x, y }, pts)) continue;
      all++;
      if (paint!.lines[row(y) * w + col(x)] && !paint!.at({ x, y })) hatch++;
    }
    return hatch > 0.5 * all;
  }

  /** The largest piece of a box that is of the color, ending at the sides of shapes and lines. */
  function within(b: Box, yes: (x: number, y: number) => boolean): Vec2[] | null {
    const places: [number[], number[]] = [[b.minX, b.maxX], [b.minY, b.maxY]];
    for (const s of segs.search(b)) {
      const at0 = s.up ? s.minX : s.minY;
      const [lo, hi] = s.up ? [b.minX, b.maxX] : [b.minY, b.maxY];
      if (at0 > lo + 0.06 && at0 < hi - 0.06) places[s.up ? 0 : 1].push(at0);
    }
    const [xs, ys] = places.map((v) => { const all = distinct(v); all[all.length - 1] = Math.max(...v); return all; });
    const nx = xs.length - 1;
    const good = new Set<number>();
    for (let j = 0; j < ys.length - 1; j++) for (let i = 0; i < nx; i++) {
      let n = 0;
      for (const u of [0.25, 0.5, 0.75]) for (const v of [0.25, 0.5, 0.75]) if (yes(xs[i] + u * (xs[i + 1] - xs[i]), ys[j] + v * (ys[j + 1] - ys[j]))) n++;
      if (n > 4) good.add(j * nx + i);
    }
    let best: number[] = [];
    while (good.size) {
      const start = good.values().next().value!;
      const mine = [start];
      good.delete(start);
      for (const c of mine) for (const q of [c - nx, c + nx, ...(c % nx ? [c - 1] : []), ...((c + 1) % nx ? [c + 1] : [])]) if (good.delete(q)) mine.push(q);
      const size = (all: number[]) => all.reduce((t, c) => t + (xs[(c % nx) + 1] - xs[c % nx]) * (ys[Math.floor(c / nx) + 1] - ys[Math.floor(c / nx)]), 0);
      if (!best.length || size(mine) > size(best)) best = mine;
    }
    const raw = best.length ? around(best, nx, xs, ys) : null;
    // Pixels end up to one beside the true edge.
    return raw && smoothed(raw, 1.2 / k);
  }

  function ends(f: Own): Box | null {
    if (f.picture) return null;
    const close = (by: number) => (q: Outline) => (["minX", "maxX", "minY", "maxY"] as const).every((e) => Math.abs(q.box[e] - f.box[e]) < by);
    const near1 = outlines.filter((q) => q.picture && close(2)(q) && Math.min(f.area, boxArea(q.box)) > 0.88 * Math.max(f.area, boxArea(q.box)));
    return near1.length && !near1.some(close(0.4)) ? near1[0].box : null;
  }

  /** Divides a patch of color by the lines on it. */
  function divide(b: Box): Face[] {
    const area = grow(b, 1.5);
    // Lines that show, and edges where the color ends.
    const walls: Seg[] = [];
    const places: [number[], number[]] = [[], []];
    for (const s of segs.search(area)) {
      const [p, q] = s.up ? [Math.max(s.minY, area.minY), Math.min(s.maxY, area.maxY)] : [Math.max(s.minX, area.minX), Math.min(s.maxX, area.maxX)];
      if (q - p < 0.8) continue;
      const at0 = s.up ? s.minX : s.minY;
      const n = Math.max(3, Math.min(80, Math.round((q - p) * 1.5)));
      let [ink, edge, of] = [0, 0, 0];
      for (let i = 0; i < n; i++) {
        const v = p + ((i + 0.5) / n) * (q - p);
        const on = (d: number) => (s.up ? at(at0 + d, v) : at(v, at0 + d));
        const [m, l, r] = [on(0), on(-step), on(step)];
        const [far, off] = [-2 * step, 2 * step].map((d) => (s.up ? made(at0 + d, v) : made(v, at0 + d)));
        if (m === UNDER || (l === UNDER && r === UNDER)) continue;
        of++;
        if (m === INK || l === INK || r === INK) ink++;
        if ((far === YES) !== (off === YES)) edge++;
      }
      // All of it under a label: a line like those of the other boards, drawn after the wall was painted, is there.
      if (!of ? !s.joint || !joints || !paint?.over(s) : ink < 0.7 * of && edge < 0.7 * of) continue;
      places[s.up ? 0 : 1].push(at0);
      if (s.joint) walls.push({ ...s, ...(s.up ? { minY: p, maxY: q } : { minX: p, maxX: q }) });
    }
    const xs = distinct([b.minX, ...places[0], b.maxX].filter((v) => v >= area.minX && v <= area.maxX));
    const ys = distinct([b.minY, ...places[1], b.maxY].filter((v) => v >= area.minY && v <= area.maxY));
    const [nx, ny] = [xs.length - 1, ys.length - 1];
    if (nx < 1 || ny < 1 || nx * ny > 4_000_000) return [];
    const find = (all: number[], v: number) => {
      let [lo, hi] = [0, all.length - 1];
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (all[mid] <= v) lo = mid;
        else hi = mid;
      }
      return Math.abs(all[lo] - v) <= Math.abs(all[hi] - v) ? lo : hi;
    };
    /** Whether a line runs along the left and the lower side of each cell. */
    const [upright, level] = [new Float32Array((nx + 1) * ny), new Float32Array(nx * (ny + 1))];
    for (const s of walls) {
      if (s.up) {
        const i = find(xs, s.minX);
        for (let j = Math.max(0, find(ys, s.minY) - 1); j < ny && ys[j] < s.maxY; j++) upright[j * (nx + 1) + i] += Math.max(0, Math.min(ys[j + 1], s.maxY) - Math.max(ys[j], s.minY)) / (ys[j + 1] - ys[j]);
      } else {
        const j = find(ys, s.minY);
        for (let i = Math.max(0, find(xs, s.minX) - 1); i < nx && xs[i] < s.maxX; i++) level[j * nx + i] += Math.max(0, Math.min(xs[i + 1], s.maxX) - Math.max(xs[i], s.minX)) / (xs[i + 1] - xs[i]);
      }
    }
    const wallAt = (i: number, j: number, up: boolean) => (up ? upright[j * (nx + 1) + i] : level[j * nx + i]) > 0.5;
    // ---- What each cell shows ----
    const cell = new Uint8Array(nx * ny);
    const NO = 0;
    const OPEN = 2;
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const [cw, ch] = [xs[i + 1] - xs[i], ys[j + 1] - ys[j]];
        const least = 2.2 / k;
        if (cw < least || ch < least) {
          cell[j * nx + i] = OPEN;
          continue;
        }
        const [mx, my] = [Math.min(cw * 0.3, 1.1 / k), Math.min(ch * 0.3, 1.1 / k)];
        const [sx, sy] = [Math.max(1, Math.min(14, Math.round((cw - 2 * mx) * k))), Math.max(1, Math.min(14, Math.round((ch - 2 * my) * k)))];
        let [yes, under, all] = [0, 0, 0];
        // Of a narrow one the lines beside it may cover half: one clear row of pixels is enough.
        const [thinX, thinY] = [cw * k < 5, ch * k < 5];
        const [inX, inY] = [new Uint8Array(sx), new Uint8Array(sy)];
        for (let u = 0; u < sx; u++)
          for (let v = 0; v < sy; v++) {
            const [x, y] = [xs[i] + mx + ((u + 0.5) / sx) * (cw - 2 * mx), ys[j] + my + ((v + 0.5) / sy) * (ch - 2 * my)];
            const s = is[row(y) * w + col(x)];
            const l = left[row(y) * w + col(x)];
            all++;
            if (s === UNDER) under++;
            else if (l === YES) {
              yes++;
              inX[u]++;
              inY[v]++;
            }
          }
        const clear = (thinX && inX.some((q) => q >= 0.7 * sy)) || (thinY && inY.some((q) => q >= 0.7 * sx));
        cell[j * nx + i] = under > 0.6 * all && yes < 0.3 * all ? OPEN : clear || yes >= 0.5 * (all - under) && yes ? YES : NO;
      }
    // ---- Cells with no line between them are one board ----
    const of = Int32Array.from(cell, (_, i) => i);
    const root = (i: number): number => {
      while (of[i] !== i) i = of[i] = of[of[i]];
      return i;
    };
    const joins = (use: (a: number, b: number) => boolean) => {
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          const c = j * nx + i;
          if (i + 1 < nx && !wallAt(i + 1, j, true) && use(c, c + 1)) of[root(c)] = root(c + 1);
          if (j + 1 < ny && !wallAt(i, j + 1, false) && use(c, c + nx)) of[root(c)] = root(c + nx);
        }
    };
    joins((a, c) => cell[a] === YES && cell[c] === YES);
    // What is hidden or too thin to see belongs to the board on both sides of it, or to the one between it and a line.
    const reachFrom = (i: number, j: number, up: boolean, dir: 1 | -1): number | "line" | null => {
      for (;;) {
        const edge = dir > 0 ? 1 : 0;
        if (up ? wallAt(i, j + edge, false) : wallAt(i + edge, j, true)) return "line";
        if (up) j += dir;
        else i += dir;
        if (i < 0 || j < 0 || i >= nx || j >= ny) return null;
        const c = j * nx + i;
        if (cell[c] === YES) return root(c);
        if (cell[c] === NO) return null;
      }
    };
    const join: [number, number][] = [];
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const c = j * nx + i;
        if (cell[c] !== OPEN) continue;
        for (const up of [false, true]) {
          const [p, q] = [reachFrom(i, j, up, -1), reachFrom(i, j, up, 1)];
          if (p === null || q === null) {
            // Too thin to see at the end of a wall: the painted shapes tell that the board goes on to there.
            const v = p ?? q;
            if (typeof v === "number" && (up ? ys[j + 1] - ys[j] : xs[i + 1] - xs[i]) < 2.2 / k && paint?.at({ x: (xs[i] + xs[i + 1]) / 2, y: (ys[j] + ys[j + 1]) / 2 })) join.push([c, v]);
            continue;
          }
          if (p === "line" && q === "line") continue;
          for (const v of [p, q]) if (typeof v === "number") join.push([c, v]);
        }
      }
    const kept = new Set<number>();
    for (const [c, v] of join) {
      of[root(c)] = root(v);
      kept.add(c);
    }
    // Hidden cells that only touch other hidden ones: all that a label covers between lines is a board when color lies beside it.
    joins((a, c) => cell[a] === OPEN && cell[c] === OPEN && !kept.has(a) && !kept.has(c));
    const groups = new Map<number, number[]>();
    for (let c = 0; c < cell.length; c++) if (cell[c] !== NO) (groups.get(root(c)) ?? groups.set(root(c), []).get(root(c))!).push(c);
    const out: Face[] = [];
    for (const cells of groups.values()) {
      const sure = cells.some((c) => cell[c] === YES);
      const box = cells.reduce((q, c) => ({ minX: Math.min(q.minX, xs[c % nx]), maxX: Math.max(q.maxX, xs[(c % nx) + 1]), minY: Math.min(q.minY, ys[Math.floor(c / nx)]), maxY: Math.max(q.maxY, ys[Math.floor(c / nx) + 1]) }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
      if (Math.min(wide(box), high(box)) < o.least || Math.max(wide(box), high(box)) > o.most) continue;
      if (!sure && (Math.min(wide(box), high(box)) < 0.6 * usual || !closedIn(cells, box))) continue;
      const raw = around(cells, nx, xs, ys);
      if (!raw) continue;
      const ring = smoothed(raw, Math.max(0.3, 1.7 * joint));
      const { seen } = part(ring, box);
      const pts = fitted(ring);
      const fit = boxOf(pts);
      if (Math.min(wide(fit), high(fit)) < Math.max(o.least, 1.1) || Math.abs(ringArea(pts)) < 0.25 * boxArea(fit)) continue;
      out.push({ ring: pts, box: fit, own: false, seen: sure ? seen : null });
    }
    return out;

    /** A place under a label is a board when lines or color close it in on all sides and there is color beside it. */
    function closedIn(cells: number[], box: Box): boolean {
      if (cells.reduce((s, c) => s + (xs[(c % nx) + 1] - xs[c % nx]) * (ys[Math.floor(c / nx) + 1] - ys[Math.floor(c / nx)]), 0) < 0.97 * boxArea(box)) return false;
      const d = Math.max(1.5 * joint, 1) + 1.5 / k;
      const beside = (list: [number, number][]) => list.some(([x, y]) => at(x, y) === YES);
      const xm = [0.1, 0.3, 0.5, 0.7, 0.9].map((t) => box.minX + t * wide(box));
      const ym = [0.2, 0.5, 0.8].map((t) => box.minY + t * high(box));
      const sides = [beside(xm.map((x) => [x, box.minY - d])), beside(xm.map((x) => [x, box.maxY + d])), beside(ym.map((y) => [box.minX - d, y])), beside(ym.map((y) => [box.maxX + d, y]))].filter(Boolean).length;
      const mine = new Set(cells);
      const lines = cells.every((c) => {
        const [i, j] = [c % nx, Math.floor(c / nx)];
        return (mine.has(c - 1) || wallAt(i, j, true)) && (mine.has(c + 1) || wallAt(i + 1, j, true)) && (mine.has(c - nx) || wallAt(i, j, false)) && (mine.has(c + nx) || wallAt(i, j + 1, false));
      });
      return lines && sides >= 1;
    }

    /** Where a board has no line of its own and ends at the outline of its neighbor, the joint is still between them. */
    function fitted(ring: Vec2[]): Vec2[] {
      const pts = cornersOf(ring);
      if (!joint) return pts;
      const all = boxOf(pts);
      // A trim along its end leaves small steps there.
      const almost = Math.abs(ringArea(pts)) > 0.93 * boxArea(all);
      const moved = pts.map((p) => ({ ...p }));
      pts.forEach((p, i) => {
        const j = (i + 1) % pts.length;
        const q = pts[j];
        const up = Math.abs(p.x - q.x) < 1e-6;
        // Counterclockwise: outside lies to the right.
        const out = up ? { x: q.y > p.y ? 1 : -1, y: 0 } : { x: 0, y: q.x > p.x ? -1 : 1 };
        const [lo, hi] = up ? [Math.min(p.y, q.y), Math.max(p.y, q.y)] : [Math.min(p.x, q.x), Math.max(p.x, q.x)];
        const edge = up ? p.x : p.y;
        const to = (v: number) => { for (const m of [moved[i], moved[j]]) up ? (m.x = v) : (m.y = v); };
        // Its own two lines, above and below or left and right, both stop here.
        const stops = (almost ? (up ? [all.minY, all.maxY] : [all.minX, all.maxX]) : [lo, hi]).map((v) => segs.search(up ? grow({ minX: edge, maxX: edge, minY: v, maxY: v }, 0.7) : grow({ minX: v, maxX: v, minY: edge, maxY: edge }, 0.7)).flatMap((s) => {
          if (!s.joint || s.up === up) return [];
          const [a, b] = up ? [s.minX, s.maxX] : [s.minY, s.maxY];
          const end = (up ? out.x : out.y) > 0 ? b : a;
          return Math.abs(end - edge) < 0.7 && b - a > 1 ? [end] : [];
        }));
        const stop = stops[0].find((v) => stops[1].some((u) => Math.abs(u - v) < 0.04));
        if (stop !== undefined) return to(stop);
        // What was cut away around a neighbor that touches this one, without a joint between.
        const cut = 0.6 + 1.5 / k;
        const span = (from: number, to: number) => (up ? { minX: Math.min(from, to), maxX: Math.max(from, to), minY: lo, maxY: hi } : { minX: lo, maxX: hi, minY: Math.min(from, to), maxY: Math.max(from, to) });
        const way = up ? out.x : out.y;
        if (paint && !segs.search(span(edge - 0.1, edge + 0.1)).some((s) => s.up === up)) {
          const beside = placed.search(span(edge, edge + way * cut)).flatMap(({ f }) => {
            const mine = up ? (way > 0 ? f.box.minX : f.box.maxX) : way > 0 ? f.box.minY : f.box.maxY;
            const on = up ? Math.min(hi, f.box.maxY) - Math.max(lo, f.box.minY) : Math.min(hi, f.box.maxX) - Math.max(lo, f.box.minX);
            return (mine - edge) * way > 0.45 && (mine - edge) * way < cut && on > 0.5 * (hi - lo) ? [mine] : [];
          });
          // Its own paint has to end right there: walls painted as a whole run on beneath the joints.
          if (beside.length && paint.ends(up ? { x: edge, y: (lo + hi) / 2 } : { x: (lo + hi) / 2, y: edge }, up, way, beside[0])) {
            for (const v of [moved[i], moved[j]]) up ? (v.x = beside[0]) : (v.y = beside[0]);
            return;
          }
        }
        let have = 0;
        for (const { f } of placed.search(up ? { minX: p.x - 0.1, maxX: p.x + 0.1, minY: lo, maxY: hi } : { minX: lo, maxX: hi, minY: p.y - 0.1, maxY: p.y + 0.1 })) {
          if (bare.has(f)) continue;
          const mine = up ? (out.x > 0 ? f.box.minX : f.box.maxX) : out.y > 0 ? f.box.minY : f.box.maxY;
          if (Math.abs(mine - (up ? p.x : p.y)) < 0.1) have += up ? Math.min(hi, f.box.maxY) - Math.max(lo, f.box.minY) : Math.min(hi, f.box.maxX) - Math.max(lo, f.box.minX);
        }
        // Or at the line of a neighbor that isn't a closed shape. Its own line, or a single one between both, is its end.
        if (have < 0.3 * (hi - lo)) {
          const [ours, theirs] = [[0], [0]];
          for (const s of segs.search(up ? { minX: p.x - 0.1, maxX: p.x + 0.1, minY: lo, maxY: hi } : { minX: lo, maxX: hi, minY: p.y - 0.1, maxY: p.y + 0.1 })) {
            if (!s.joint || s.up !== up) continue;
            const on = up ? Math.min(hi, s.maxY) - Math.max(lo, s.minY) : Math.min(hi, s.maxX) - Math.max(lo, s.minX);
            const b = boxOf(page.shapes[s.no].pts);
            const far = up ? (out.x > 0 ? b.maxX - p.x : p.x - b.minX) : out.y > 0 ? b.maxY - p.y : p.y - b.minY;
            (Math.min(wide(b), high(b)) > o.least && far > 0.1 ? theirs : ours)[0] += on;
          }
          if (theirs[0] > 0.6 * (hi - lo) && ours[0] < 0.3 * (hi - lo)) have = theirs[0];
        }
        if (have < 0.3 * (hi - lo)) {
          // The color often runs a hair past the ends of the boards: those above and below tell where they are.
          const beside = placed.search(grow(up ? { minX: p.x - 0.7, maxX: p.x + 0.7, minY: lo, maxY: hi } : { minX: lo, maxX: hi, minY: p.y - 0.7, maxY: p.y + 0.7 }, 2 * joint)).map(({ f }) => (up ? (out.x > 0 ? f.box.maxX - p.x : p.x - f.box.minX) : out.y > 0 ? f.box.maxY - p.y : p.y - f.box.minY)).filter((v) => v < -0.03 && v > -0.7);
          if (beside.length) for (const v of [moved[i], moved[j]]) up ? (v.x = p.x + out.x * Math.max(...beside)) : (v.y = p.y + out.y * Math.max(...beside));
          return;
        }
        // Boards that are painted one by one end where their paint does, whatever the usual joint is.
        to(paint?.stop({ x: up ? edge : (lo + hi) / 2, y: up ? (lo + hi) / 2 : edge }, up, up ? out.x : out.y) ?? edge - (up ? out.x : out.y) * joint);
      });
      return cornersOf(moved);
    }
  }
}

/**
 * The color as the page paints it: walls are filled first, and lines, screws, labels and trims come over them. `is` holds for
 * each pixel 1 where the color was painted and nothing else after it, 2 where a label lies on something that can't be told, and
 * 0 elsewhere. `lines` is 1 where the color only seems to be, as a hatch looks like it; `is` is 1 there too. Null when the color isn't painted that way, as with pictures.
 */
function painted(page: SheetPage, look: PageLook, rgb: Rgb, says: Uint8Array, reach: number, mark: (s: SheetShape) => boolean): { is: Uint8Array; lines: Uint8Array; over(s: Box & { no: number }): boolean; at(p: Vec2): boolean; ends(p: Vec2, up: boolean, way: number, edge: number): boolean; stop(p: Vec2, up: boolean, way: number): number | null } | null {
  const { k, w, h } = look;
  const mine = (c: string) => hexNear(c, rgb, Math.min(reach, 14));
  const fills = page.shapes.flatMap((s, no) => (s.fill !== null && s.fill !== "pattern" ? [{ s, no, color: mine(s.fill), light: s.fill === "#ffffff" || (!mine(s.fill) && mark(s)) }] : []));
  if (!fills.some((f) => f.color)) return null;
  const [is, lines] = [new Uint8Array(w * h), new Uint8Array(w * h)];
  const hatches = hatching(page, look, says, rgb);
  const hatch = (before: number) => {
    while (hatches.length && hatches[0].no < before) for (const [from, to] of hatches.shift()!.spans) for (let i = from; i < to; i++) if (is[i] !== 1) is[i] = lines[i] = 1;
  };
  for (const { s, no, color, light } of fills) {
    hatch(no);
    if (light && s.pts.length > 80) continue;
    eachRow(s.pts, (x) => x * k, (y) => (page.height - y) * k, w, h, (from, to) => {
      // White on a label's place is the label, and arrowheads and section marks were found with the labels.
      if (light) { for (let i = from; i < to; i++) if (says[i] !== 2) is[i] = lines[i] = 0; } else is.fill(color ? 1 : 0, from, to), lines.fill(0, from, to);
    });
  }
  hatch(Infinity);
  // Pictures have no place in the order of the shapes: there only what shows is certain.
  for (const p of page.pictures ?? []) eachRow(p, (x) => x * k, (y) => (page.height - y) * k, w, h, (from, to) => { for (let i = from; i < to; i++) (is[i] = says[i]), (lines[i] = 0); });
  let [yes, both] = [0, 0];
  for (let i = 0; i < is.length; i++) {
    // Close lines that look like the color say nothing about how the walls are painted.
    if (says[i] !== 1 || lines[i]) continue;
    // The soft edge of a dark line can look like a gray wall: only a patch counts.
    if (is[i] !== 1 && ![i - 1, i + 1, i - w, i + w].every((j) => says[j] === 1)) continue;
    yes++;
    if (is[i] === 1) both++;
  }
  // Another part of the same color can be a picture, and then the shapes don't tell where it ends.
  if (both < 0.97 * yes) return null;
  const tree = new RBush<Box & { s: SheetShape; no: number }>().load(fills.filter((f) => f.color).map(({ s, no }) => ({ ...boxOf(s.pts), s, no })));
  const on = (p: Vec2) => tree.search({ minX: p.x, maxX: p.x, minY: p.y, maxY: p.y }).filter((q) => pointInRing(p, q.s.pts));
  /** Where the paint in front of a place on the side of a neighbor ends, a joint away at most. */
  const stop = (p: Vec2, up: boolean, way: number) => {
    const back = (q: Box) => ((up ? p.x : p.y) - (up ? (way > 0 ? q.maxX : q.minX) : way > 0 ? q.maxY : q.minY)) * way;
    const all = tree.search(grow({ minX: p.x, maxX: p.x, minY: p.y, maxY: p.y }, 0.7)).filter((q) => Math.min(wide(q), high(q)) > 1);
    const d = all.map(back).filter((v) => v > 0.08 && v < 0.7);
    return d.length && all.every((q) => back(q) > 0.08 || back(q) < -1 || !pointInRing({ x: p.x - (up ? way * 0.02 : 0), y: p.y - (up ? 0 : way * 0.02) }, q.s.pts)) ? (up ? p.x : p.y) - way * Math.min(...d) : null;
  };
  return { is, lines, stop, over: (s) => on({ x: (s.minX + s.maxX) / 2, y: (s.minY + s.maxY) / 2 }).every((q) => q.no < s.no), at: (p) => on(p).length > 0, ends: (p, up, way, edge) => tree.search({ minX: p.x - 1, maxX: p.x + 1, minY: p.y - 1, maxY: p.y + 1 }).some((q) => Math.abs((up ? (way > 0 ? q.maxX : q.minX) : way > 0 ? q.maxY : q.minY) - edge) < 0.1) };
}

/** How far the pixels of a hatch may lie from the color. */
const HATCH = 31;
/** Where slanted lines side by side, all in one direction, look like the color: runs of pixels, and which shape of the page comes first there. */
function hatching(page: SheetPage, look: PageLook, says: Uint8Array, rgb: Rgb): { no: number; spans: [number, number][] }[] {
  const { w, h, k } = look;
  const out: { no: number; spans: [number, number][] }[] = [];
  type Line = { no: number; a: Vec2; b: Vec2; angle: number; stroke: string };
  let run: Line[] = [];
  const end = () => {
    const spans: [number, number][] = [];
    if (run.length > 4) for (const [i, { a, b, angle }] of run.entries()) {
      // As wide as it is far from the next one, so that the lines fill what they hatch.
      const q = run[i + 1] ?? run[i - 1];
      const half = Math.max(1 / k, 0.6 * apart(run[i], q));
      const [x, y] = [-Math.sin(angle) * half, Math.cos(angle) * half];
      eachRow([{ x: a.x + x, y: a.y + y }, { x: b.x + x, y: b.y + y }, { x: b.x - x, y: b.y - y }, { x: a.x - x, y: a.y - y }], (v) => v * k, (v) => (page.height - v) * k, w, h, (from, to) => void spans.push([from, to]));
    }
    // By what shows, or by the color of the lines when they lie far apart.
    let [yes, all] = [0, 0];
    for (const [from, to] of spans) for (let i = from; i < to; i++) if (says[i] !== 2) {
      all++;
      // Between thin lines the color is mixed with what lies behind, however exact it is elsewhere.
      if (near(look.rgba, i * 4, rgb, HATCH)) yes++;
    }
    if (run.length && (yes > 0.4 * all || hexNear(run[0].stroke, rgb, 14))) out.push({ no: run[0].no, spans });
    run = [];
  };
  const beyond = (p: Line, q: Line) => (q.a.x - p.a.x) * Math.sin(p.angle) - (q.a.y - p.a.y) * Math.cos(p.angle);
  const apart = (p: Line, q: Line) => Math.abs(beyond(p, q));
  /** Hatch lines go on to one side. Bits of a slanted rail lie behind one another. */
  const goesOn = (q: Line) => run.length < 1 || (apart(run.at(-1)!, q) > 0.02 && (run.length < 2 || beyond(run[0], run[1]) * beyond(run.at(-1)!, q) > 0));
  for (const [no, s] of page.shapes.entries()) {
    if (s.pts.length !== 2 || s.closed || s.stroke === null || dist(s.pts[0], s.pts[1]) < 0.2) continue;
    const [a, b] = s.pts;
    let angle = Math.atan2(b.y - a.y, b.x - a.x);
    if (angle < 0) angle += Math.PI;
    if (Math.min(Math.abs(Math.sin(angle)), Math.abs(Math.cos(angle))) < 0.1) { end(); continue; }
    const line = { no, a, b, angle, stroke: s.stroke };
    const last = run.at(-1);
    // Short lines are rounded, so their direction is told less well.
    if (last && (last.stroke !== s.stroke || Math.abs(Math.sin(last.angle - angle)) > 0.06 + 0.06 / Math.min(dist(a, b), dist(last.a, last.b)) || apart(last, line) > 4 || !goesOn(line))) end();
    run.push(line);
  }
  end();
  return out;
}

/** The pixels whose middle lies in a shape, as runs from one index of the page to another. */
function eachRow(pts: Vec2[], px: (x: number) => number, py: (y: number) => number, w: number, h: number, run: (from: number, to: number) => void) {
  const q = pts.map((p) => ({ x: px(p.x), y: py(p.y) }));
  const b = boxOf(q);
  for (let j = Math.max(0, Math.ceil(b.minY - 0.5)); j < Math.min(h, b.maxY - 0.5); j++) {
    const y = j + 0.5;
    const cuts: number[] = [];
    for (let i = 0; i < q.length; i++) {
      const [a, c] = [q[i], q[(i + 1) % q.length]];
      if (a.y > y !== c.y > y) cuts.push(a.x + ((y - a.y) / (c.y - a.y)) * (c.x - a.x));
    }
    cuts.sort((a, c) => a - c);
    for (let i = 0; i + 1 < cuts.length; i += 2) {
      const [from, to] = [Math.max(0, Math.ceil(cuts[i] - 0.5)), Math.min(w, Math.ceil(cuts[i + 1] - 0.5))];
      if (to > from) run(j * w + from, j * w + to);
    }
  }
}

/** Whether a point lies near a line. */
const near2 = (p: Vec2, a: Vec2, b: Vec2, off: number) => {
  const l = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  const t = l ? Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l)) : 0;
  return dist(p, { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) }) <= off;
};

interface Seg extends Box {
  up: boolean;
  /** Which shape of the page it belongs to: later ones are drawn over earlier ones. */
  no: number;
  /** Can be the edge of a panel, not only the end of a color. */
  joint: boolean;
}
/** The level and upright sides of all shapes. */
function straight(shapes: SheetShape[], joints: Set<string> | null): (Box & Seg)[] {
  const out: (Box & Seg)[] = [];
  for (const [no, s] of shapes.entries()) {
    const n = s.pts.length;
    if (n > 200) continue;
    for (let i = 0; i < (s.closed ? n : n - 1); i++) {
      const [p, q] = [s.pts[i], s.pts[(i + 1) % n]];
      const [dx, dy] = [Math.abs(p.x - q.x), Math.abs(p.y - q.y)];
      if (Math.min(dx, dy) > 0.06 || Math.max(dx, dy) < 0.8) continue;
      const up = dy > dx;
      const mid = up ? (p.x + q.x) / 2 : (p.y + q.y) / 2;
      const joint = s.stroke !== null && !s.dashed && (!joints || joints.has(lineOf(s)!));
      out.push(up ? { up, no, joint, minX: mid, maxX: mid, minY: Math.min(p.y, q.y), maxY: Math.max(p.y, q.y) } : { up, no, joint, minY: mid, maxY: mid, minX: Math.min(p.x, q.x), maxX: Math.max(p.x, q.x) });
    }
  }
  return withoutDashes(out);
}

/**
 * Corrugated sheet is drawn with its ribs: tight bundles of three lines or more, evenly spaced, all over a wall. They are a
 * pattern and no joints. Only hairlines are taken for ribs, and only where lines with a width of their own, the joints,
 * run beside them: where all lines look the same, none can be told from a joint.
 */
function ribs(shapes: SheetShape[], sides: (Box & Seg)[]): { lines: Set<Box & Seg>; boxes: (Box & { up: boolean; pitch: number })[] } {
  const lines = new Set<Box & Seg>();
  const boxes: (Box & { up: boolean; pitch: number })[] = [];
  const hair = (s: Seg) => !shapes[s.no].width;
  for (const up of [false, true]) {
    const [lo, hi, at] = up ? (["minY", "maxY", "minX"] as const) : (["minX", "maxX", "minY"] as const);
    // Lines of the same length in the same place, one above the other.
    const long = sides.filter((s) => s.up === up && shapes[s.no].stroke && s[hi] - s[lo] >= 30).sort((a, b) => a[lo] - b[lo]);
    const runs: (Box & Seg)[][] = [];
    let open: (Box & Seg)[][] = [];
    for (const s of long) {
      // Those that begin too far back can take no more.
      open = open.filter((r) => s[lo] - r[0][lo] < 3);
      const run = open.find((r) => Math.abs(r[0][hi] - s[hi]) < 3);
      if (run) run.push(s);
      else {
        runs.push([s]);
        open.push(runs[runs.length - 1]);
      }
    }
    for (const run of runs) {
      if (run.length < 12 || run.every(hair)) continue;
      run.sort((a, b) => a[at] - b[at]);
      const bundles: (Box & Seg)[][] = [[run[0]]];
      for (let i = 1; i < run.length; i++) run[i][at] - run[i - 1][at] > 1.5 ? bundles.push([run[i]]) : bundles[bundles.length - 1].push(run[i]);
      const tight = bundles.filter((b) => b[b.length - 1][at] - b[0][at] < 4 && distinct(b.filter(hair).map((s) => s[at])).length >= 3);
      if (tight.length < 4) continue;
      const gaps = tight.slice(1).map((b, i) => b[0][at] - tight[i][0][at]);
      const usual = [...gaps].sort((a, b) => a - b)[gaps.length >> 1];
      if (gaps.filter((g) => Math.abs(g - usual) < 0.2 * usual).length < 0.6 * gaps.length) continue;
      for (const b of tight) for (const s of b) if (hair(s)) lines.add(s);
      const [from, to] = [tight[0][0][at] - usual / 2, tight[tight.length - 1][0][at] + usual / 2];
      // The ribs run from crest to crest: the whole length of the sheets.
      const ends = tight.flat().filter(hair);
      const [start, stop] = [Math.min(...ends.map((s) => s[lo])), Math.max(...ends.map((s) => s[hi]))];
      boxes.push({ up, pitch: usual, ...(up ? { minX: from, maxX: to, minY: start, maxY: stop } : { minX: start, maxX: stop, minY: from, maxY: to }) });
    }
  }
  return { lines, boxes };
}

/** Dashed lines often come as a row of short lines. They are hidden edges and section marks, not joints between panels. */
function withoutDashes(all: (Box & Seg)[]): (Box & Seg)[] {
  const rows = new Map<string, (Box & Seg)[]>();
  for (const s of all) {
    if (!s.joint || Math.max(wide(s), high(s)) >= 12) continue;
    const key = `${s.up} ${Math.round((s.up ? s.minX : s.minY) * 10)}`;
    (rows.get(key) ?? rows.set(key, []).get(key)!).push(s);
  }
  for (const row of rows.values()) {
    const [lo, hi] = row[0].up ? (["minY", "maxY"] as const) : (["minX", "maxX"] as const);
    row.sort((a, b) => a[lo] - b[lo]);
    let run = [row[0]];
    const end = () => {
      if (run.length > 2) for (const s of run) s.joint = false;
    };
    for (let i = 1; i < row.length; i++) {
      const [a, b] = [row[i - 1], row[i]];
      const [l, gap] = [Math.min(a[hi] - a[lo], b[hi] - b[lo]), b[lo] - a[hi]];
      // Joints between boards in a row are much narrower than the boards, and those of every other row are further apart than long.
      if (Math.abs(b[lo] - a[lo]) < 0.1) {
        run.push(b); // drawn twice
        continue;
      }
      // Dashes of a few points can be as far apart as they are long.
      if (gap > 0.25 * l && gap < (l < 4 ? 1.2 : 0.8) * l && Math.max(a[hi] - a[lo], b[hi] - b[lo]) < 1.3 * l) run.push(b);
      else {
        end();
        run = [b];
      }
    }
    end();
  }
  return all;
}

function distinct(v: number[]): number[] {
  v.sort((a, b) => a - b);
  const out: number[] = [];
  for (const x of v) if (!out.length || x - out[out.length - 1] > 0.06) out.push(x);
  return out;
}

/** Places of the color that hang together, a joint or a label apart at most. */
function patches(m: Uint8Array, w: number, h: number, k: number, height: number, within?: Box): Box[] {
  // Looked at in squares of about two points.
  const s = Math.max(1, Math.round(2 * k));
  const [cw, ch] = [Math.ceil(w / s), Math.ceil(h / s)];
  const count = new Uint16Array(cw * ch);
  const hidden = new Uint16Array(cw * ch);
  const [i0, i1, j0, j1] = within ? [Math.max(0, Math.floor(within.minX * k)), Math.min(w, Math.ceil(within.maxX * k)), Math.max(0, Math.floor((height - within.maxY) * k)), Math.min(h, Math.ceil((height - within.minY) * k))] : [0, w, 0, h];
  for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) {
    const v = m[j * w + i];
    if (v === 1) count[Math.floor(j / s) * cw + Math.floor(i / s)]++;
    else if (v === 2) hidden[Math.floor(j / s) * cw + Math.floor(i / s)]++;
  }
  const full = 0.3 * s * s;
  const seen = new Uint8Array(cw * ch);
  const out: Box[] = [];
  for (let c = 0; c < count.length; c++) {
    if (seen[c] || count[c] < full) continue;
    const todo = [c];
    seen[c] = 1;
    let [x0, x1, y0, y1] = [cw, 0, ch, 0];
    while (todo.length) {
      const q = todo.pop()!;
      const [x, y] = [q % cw, Math.floor(q / cw)];
      if (count[q] >= full) [x0, x1, y0, y1] = [Math.min(x0, x), Math.max(x1, x), Math.min(y0, y), Math.max(y1, y)];
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const [a, b] = [x + dx, y + dy];
        const t = b * cw + a;
        if (a < 0 || b < 0 || a >= cw || b >= ch || seen[t] || (count[t] < full && hidden[t] < full)) continue;
        seen[t] = 1;
        todo.push(t);
      }
    }
    // The exact ends, by pixel.
    let [a, b, d, e] = [w, 0, h, 0];
    for (let j = Math.max(0, (y0 - 1) * s); j < Math.min(h, (y1 + 2) * s); j++) for (let i = Math.max(0, (x0 - 1) * s); i < Math.min(w, (x1 + 2) * s); i++) if (m[j * w + i] === 1) [a, b, d, e] = [Math.min(a, i), Math.max(b, i + 1), Math.min(d, j), Math.max(e, j + 1)];
    out.push({ minX: a / k, maxX: b / k, minY: height - e / k, maxY: height - d / k });
  }
  return out;
}

/** The outline around cells of a grid that hang together. Null when it can't be followed. */
function around(cells: number[], nx: number, xs: number[], ys: number[]): Vec2[] | null {
  const mine = new Set(cells);
  const next = new Map<number, number[]>();
  const at = (i: number, j: number) => j * (nx + 1) + i;
  const go = (a: number, b: number) => (next.get(a) ?? next.set(a, []).get(a)!).push(b);
  for (const c of cells) {
    const [i, j] = [c % nx, Math.floor(c / nx)];
    if (!mine.has(c - nx)) go(at(i, j), at(i + 1, j));
    if (i === nx - 1 || !mine.has(c + 1)) go(at(i + 1, j), at(i + 1, j + 1));
    if (!mine.has(c + nx)) go(at(i + 1, j + 1), at(i, j + 1));
    if (i === 0 || !mine.has(c - 1)) go(at(i, j + 1), at(i, j));
  }
  let best: Vec2[] | null = null;
  while (next.size) {
    const start = next.keys().next().value!;
    const ring: Vec2[] = [];
    let p = start;
    do {
      const to = next.get(p);
      if (!to) return best;
      ring.push({ x: xs[p % (nx + 1)], y: ys[Math.floor(p / (nx + 1))] });
      const q = to.pop()!;
      if (!to.length) next.delete(p);
      p = q;
    } while (p !== start);
    if (!best || Math.abs(ringArea(ring)) > Math.abs(ringArea(best))) best = ring;
  }
  return best;
}

/** Without steps smaller than `least`: teeth where two lines end a hair apart. Of the two sides beside a step the longer one stays. */
function smoothed(ring: Vec2[], least: number): Vec2[] {
  let pts = cornersOf(ring);
  while (pts.length > 4) {
    const n = pts.length;
    let i = 0;
    for (let j = 1; j < n; j++) if (dist(pts[j], pts[(j + 1) % n]) < dist(pts[i], pts[(i + 1) % n])) i = j;
    const [a, b, c, d] = [pts[(i + n - 1) % n], pts[i], pts[(i + 1) % n], pts[(i + 2) % n]];
    if (dist(b, c) >= least) break;
    const up = Math.abs(b.x - c.x) < 1e-6;
    // The step runs along one axis; the sides beside it lie at two places on that axis.
    const level = dist(a, b) >= dist(c, d) ? b : c;
    const out = pts.map((p) => ({ ...p }));
    for (const j of dist(a, b) >= dist(c, d) ? [(i + 1) % n, (i + 2) % n] : [(i + n - 1) % n, i]) up ? (out[j].y = level.y) : (out[j].x = level.x);
    const next = cornersOf(out);
    if (next.length >= n) break;
    pts = next;
  }
  return pts;
}
