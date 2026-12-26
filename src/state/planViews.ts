// What plans of the foundation and of the framing have in common: lines in the coordinates of the floor plan drawn beside
// it, strings of dimensions on four sides, words in a column at the right that point into the plan, and numbered notes below.
import { porchPosts } from "../kernel/elevation";
import { type Rect, type RoofSide, type RoofSpec, roofParts } from "../kernel/roof";
import { LINE_HEIGHT, textWidth, wrapText } from "../kernel/textMetrics";
import type { DimensionEntity, Entity, Id, Layer, PolylineEntity, StyleRef, TextEntity } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { POST } from "./elevations";
import { wordColumn } from "./panelDetails";

export interface PlanAt {
  /** From the floor plan to this one. */
  by: Vec2;
  layer: Layer;
  newId(prefix?: string): Id;
  group?: Id;
}
export const TEXT = 2.5;
const WORDS = 58;
const AWAY = 8;
const ROW = 8;

export interface PorchPlace {
  rect: Rect;
  name: string;
  /** The side of the house it stands at. */
  side: RoofSide;
  /** Its sides at the house, where it has no posts. */
  joined: RoofSide[];
  /** Middles of the posts, and how thick they are. */
  posts: Vec2[];
  post: number;
}
export function porchPlaces(roof: RoofSpec): PorchPlace[] {
  const facing: Record<RoofSide, RoofSide> = { bottom: "top", top: "bottom", left: "right", right: "left" };
  return porchPosts(roof, roofParts(roof), POST).map(({ x, joined, post, posts }) => {
    const mid = { x: (x.minX + x.maxX) / 2, y: (x.minY + x.maxY) / 2 };
    return {
      rect: { minX: x.minX, minY: x.minY, maxX: x.maxX, maxY: x.maxY },
      name: (x.name ?? "PORCH").toUpperCase(),
      side: joined.length ? facing[joined[0]] : "bottom",
      joined, post,
      posts: posts.map((c) => ({ x: c.x + (Math.sign(mid.x - c.x) * post) / 2, y: c.y + (Math.sign(mid.y - c.y) * post) / 2 })),
    };
  });
}

/** Short words for what a plan was made from, to notice a change later. */
export function fingerprint(v: unknown): string {
  const s = JSON.stringify(v, (_k, x) => (typeof x === "number" ? Math.round(x * 100) / 100 : x));
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

export function planPen(o: PlanAt, tag: string) {
  const k = o.layer.scale || 1;
  const group = o.group ?? o.newId("g");
  const shapes: Entity[] = [];
  const base = () => ({ id: o.newId(), layerId: o.layer.id, groups: [group], tags: [tag] });
  const to = (p: Vec2): Vec2 => ({ x: p.x + o.by.x, y: p.y + o.by.y });
  const add = <T extends Entity>(e: T): T => (shapes.push(e), e);
  /** Everything but words and dimensions. */
  const box: Rect = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const grow = (pts: Vec2[]) => {
    for (const p of pts) Object.assign(box, { minX: Math.min(box.minX, p.x), minY: Math.min(box.minY, p.y), maxX: Math.max(box.maxX, p.x), maxY: Math.max(box.maxY, p.y) });
  };
  const line = (points: Vec2[], style: StyleRef, closed = false): PolylineEntity => {
    grow(points);
    return add({ ...base(), kind: "polyline", points: points.map(to), closed, style });
  };
  const circle = (c: Vec2, r: number, style: StyleRef) => {
    grow([{ x: c.x - r, y: c.y - r }, { x: c.x + r, y: c.y + r }]);
    return add({ ...base(), kind: "circle", center: to(c), r, style });
  };
  const text = (words: string, at: Vec2, more: Partial<TextEntity> = {}): TextEntity => add({ ...base(), kind: "text", text: words, position: to(at), height: TEXT, rotation: 0, align: "left", ...more });

  /** Points along one side of the plan, measured from one to the next, `row` rows away from it. */
  const string = (side: RoofSide, at: number[], from: number, row: number) => {
    const flat = side === "bottom" || side === "top";
    const out = side === "bottom" || side === "left" ? -1 : 1;
    const v = [...at].sort((a, b) => a - b).filter((x, i, all) => !i || x - all[i - 1] > 5);
    const p = (u: number, w: number): Vec2 => (flat ? { x: u, y: w } : { x: w, y: u });
    for (let i = 1; i < v.length; i++) {
      const d: DimensionEntity = { ...base(), kind: "dimension", dimType: flat ? "horizontal" : "vertical", points: [to(p(v[i - 1], from)), to(p(v[i], from))], refs: [null, null], linePoint: to(p((v[i - 1] + v[i]) / 2, from + out * row * ROW * k)) };
      add(d);
    }
  };

  return {
    k, group, shapes, box, line, circle, text, string,
    /**
     * What is measured of a house: on every side its own corners and porches, and the whole length at the bottom and the left.
     * `whole` is what the strings stand outside of. Gives back how much room they take on each side.
     */
    measure(outers: Vec2[][], porches: PorchPlace[], whole: Rect): Record<RoofSide, number> {
      const pts = outers.flat();
      const ends = (v: number[]) => [Math.min(...v), Math.max(...v)];
      const [[x0, x1], [y0, y1]] = [ends(pts.map((p) => p.x)), ends(pts.map((p) => p.y))];
      const near = (a: number, b: number) => Math.abs(a - b) < 5;
      const at: Record<RoofSide, number[]> = { bottom: [], top: [], left: [], right: [] };
      for (const r of outers)
        r.forEach((p, i) => {
          const q = r[(i + 1) % r.length];
          if (near(p.x, q.x)) at[near(Math.max(p.y, q.y), y1) && !near(Math.min(p.y, q.y), y0) ? "top" : "bottom"].push(p.x);
          else at[near(Math.max(p.x, q.x), x1) && !near(Math.min(p.x, q.x), x0) ? "right" : "left"].push(p.y);
        });
      for (const { rect: r, side } of porches) {
        const level = side === "bottom" || side === "top";
        at[side].push(...(level ? [r.minX, r.maxX] : [r.minY, r.maxY]));
        // How far it comes out, at the nearer side when it stands in a corner of the house.
        if (level) {
          const y = side === "bottom" ? r.minY : r.maxY;
          at[y > y0 && y < y1 && x1 - r.maxX < r.minX - x0 ? "right" : "left"].push(y);
        } else {
          const x = side === "left" ? r.minX : r.maxX;
          at[x > x0 && x < x1 && y1 - r.maxY < r.minY - y0 ? "top" : "bottom"].push(x);
        }
      }
      const measured = (side: RoofSide, from: number) => {
        const all = side === "bottom" || side === "top" ? [x0, x1] : [y0, y1];
        const list = [...at[side], ...all].sort((a, b) => a - b).filter((v, i, l) => !i || !near(v, l[i - 1]));
        const own = list.length > 2;
        if (own) string(side, list, from, 1.2);
        // The whole length, unless the first string tells it already.
        const total = (side === "bottom" || side === "left") && !(own && list.findIndex((v) => near(v, all[1])) - list.findIndex((v) => near(v, all[0])) === 1);
        if (total) string(side, all, from, own ? 2.2 : 1.2);
        return +own + +total;
      };
      const deep = (n: number) => (n ? (n * ROW + 5) * k : 0);
      return { bottom: deep(measured("bottom", whole.minY)), left: deep(measured("left", whole.minX)), top: deep(measured("top", whole.maxY)), right: deep(measured("right", whole.maxX)) };
    },
    /** Words under each other from `x` on, each with a line to what it is about. Gives back their right end and how far up and down they reach. */
    column(x: number, words: { text: string; tip: Vec2 }[], y0: number, y1: number) {
      const list = words.map((n) => ({ text: wrapText(n.text, TEXT, WORDS), tip: { x: n.tip.x / k, y: n.tip.y / k }, y: 0 }));
      const [low, high] = wordColumn(list, y0 / k, y1 / k);
      for (const n of list) text(n.text.join("\n"), { x: x + AWAY * k, y: n.y * k }, { callout: { points: [to({ x: n.tip.x * k, y: n.tip.y * k })] }, style: { penWeight: 0.18, endingSize: 2.2 } });
      const wide = Math.max(0, ...list.flatMap((n) => n.text.map((l) => textWidth(l, TEXT))));
      return { right: x + (AWAY + wide) * k, low: low * k, high: high * k };
    },
    /** Words in a white box, so that lines below them don't run through. `at` is the middle. */
    label(lines: string[], at: Vec2, more: { frame?: boolean; bold?: true; height?: number } = {}) {
      const h = more.height ?? TEXT;
      const style: StyleRef = more.bold ? { bold: true } : {};
      const [w, t] = [(Math.max(...lines.map((l) => textWidth(l, h, { bold: more.bold }))) / 2 + (more.frame ? 2 : 0.6)) * k, ((lines.length - 1) * h * LINE_HEIGHT + h) * k / 2 + (more.frame ? 1.6 : 0.5) * k];
      add({ ...base(), kind: "polyline", points: [{ x: at.x - w, y: at.y - t }, { x: at.x + w, y: at.y - t }, { x: at.x + w, y: at.y + t }, { x: at.x - w, y: at.y + t }].map(to), closed: true, style: { fill: "solid", fillColor: "#ffffff", penWeight: 0.18, ...(more.frame ? {} : { noOutline: true }) } });
      text(lines.join("\n"), { x: at.x, y: at.y + (((lines.length - 1) * h * LINE_HEIGHT) / 2 - 0.36 * h) * k }, { align: "center", height: h, ...(more.bold ? { style } : {}) });
    },
    /** A ruled table with a heading and a first row of names, from `top` down. Gives back the height it needs. */
    table(heading: string, rows: string[][], x: number, top: number): number {
      const high = 5.5 * k;
      const wide = rows[0].map((_c, i) => (Math.max(...rows.map((r, n) => textWidth(r[i], TEXT, n ? {} : { bold: true }))) + 4) * k);
      const right = x + wide.reduce((a, b) => a + b, 0);
      const size = 3.5;
      text(heading, { x, y: top - size * k }, { height: size, style: { bold: true } });
      const from = top - (size + 2.5) * k;
      const rule = (a: Vec2, b: Vec2, penWeight: number) => add({ ...base(), kind: "polyline", points: [a, b].map(to), closed: false, style: { penWeight } });
      const low = from - rows.length * high;
      for (let n = 0; n <= rows.length; n++) rule({ x, y: from - n * high }, { x: right, y: from - n * high }, n < 2 || n === rows.length ? 0.35 : 0.18);
      let at = x;
      rule({ x, y: from }, { x, y: low }, 0.35);
      wide.forEach((w, i) => {
        rows.forEach((r, n) => r[i] && text(r[i], { x: at + 2 * k, y: from - (n + 0.5) * high - 0.36 * TEXT * k }, n ? {} : { style: { bold: true } }));
        at += w;
        rule({ x: at, y: from }, { x: at, y: low }, i === wide.length - 1 ? 0.35 : 0.18);
      });
      return top - low;
    },
    /** A heading and numbered notes from `top` down. Gives back the height they need. */
    notes(heading: string, list: string[], x: number, top: number, wide: number): number {
      const size = 3.5;
      let y = top - size * k;
      text(heading, { x, y }, { height: size, style: { bold: true } });
      list.forEach((n, i) => {
        const words = wrapText(n, TEXT, wide - 6);
        y -= (TEXT * LINE_HEIGHT + 0.8) * k;
        text(`${i + 1}.`, { x, y });
        text(words.join("\n"), { x: x + 6 * k, y });
        y -= (words.length - 1) * TEXT * LINE_HEIGHT * k;
      });
      return top - y + TEXT * 0.4 * k;
    },
  };
}
