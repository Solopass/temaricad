// What plans of the foundation and of the framing have in common: lines in the coordinates of the floor plan drawn beside
// it, strings of dimensions on four sides, words in a column at the right that point into the plan, and numbered notes below.
import type { Rect } from "../kernel/roof";
import { LINE_HEIGHT, textWidth, wrapText } from "../kernel/textMetrics";
import type { DimensionEntity, Entity, Id, Layer, PolylineEntity, StyleRef, TextEntity } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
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
export type PlanSide = "bottom" | "top" | "left" | "right";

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

  return {
    k, group, shapes, box, line, circle, text,
    /** Points along one side of the plan, measured from one to the next, `row` rows away from it. Fewer than two are nothing to measure. */
    string(side: PlanSide, at: number[], from: number, row: number) {
      const flat = side === "bottom" || side === "top";
      const out = side === "bottom" || side === "left" ? -1 : 1;
      const v = [...at].sort((a, b) => a - b).filter((x, i, all) => !i || x - all[i - 1] > 5);
      const p = (u: number, w: number): Vec2 => (flat ? { x: u, y: w } : { x: w, y: u });
      for (let i = 1; i < v.length; i++) {
        const d: DimensionEntity = { ...base(), kind: "dimension", dimType: flat ? "horizontal" : "vertical", points: [to(p(v[i - 1], from)), to(p(v[i], from))], refs: [null, null], linePoint: to(p((v[i - 1] + v[i]) / 2, from + out * row * ROW * k)) };
        add(d);
      }
      return v.length > 1;
    },
    /** Words under each other from `x` on, each with a line to what it is about. Gives back their right end and how far up and down they reach. */
    column(x: number, words: { text: string; tip: Vec2 }[], y0: number, y1: number) {
      const list = words.map((n) => ({ text: wrapText(n.text, TEXT, WORDS), tip: { x: n.tip.x / k, y: n.tip.y / k }, y: 0 }));
      const [low, high] = wordColumn(list, y0 / k, y1 / k);
      for (const n of list) text(n.text.join("\n"), { x: x + AWAY * k, y: n.y * k }, { callout: { points: [to({ x: n.tip.x * k, y: n.tip.y * k })] }, style: { penWeight: 0.18, endingSize: 2.2 } });
      const wide = Math.max(0, ...list.flatMap((n) => n.text.map((l) => textWidth(l, TEXT))));
      return { right: x + (AWAY + wide) * k, low: low * k, high: high * k };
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
