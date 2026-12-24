// Callouts: text with an arrow. One object, so the two move together and the line always meets the words.
import type { PolylineEntity, TextEntity } from "./types";
import { LINE_HEIGHT, shownText, textLines, textWidth } from "./textMetrics";
import { type Vec2, add, rotate, sub } from "./vec";

type CalloutText = Pick<TextEntity, "position" | "text" | "height" | "wrap" | "hang" | "rotation" | "align" | "widthFactor" | "callout" | "style">;

/** From the arrow tip to beside the text. `k` is the layer's scale. Empty for text without an arrow. */
export function calloutPath(e: CalloutText, k: number): Vec2[] {
  const points = e.callout?.points;
  if (!points?.length) return [];
  const h = e.height * k;
  const wf = e.widthFactor ?? 1;
  const shown = shownText(e);
  const lines = textLines(shown);
  /** Left and right end of a line of the text, along its baseline. */
  const span = (w: number): [number, number] => (e.align === "left" ? [0, w] : e.align === "center" ? [-w / 2, w / 2] : [-w, 0]);
  const block = span(textWidth(shown, h, e.style) * wf);
  const from = rotate(sub(points[points.length - 1], e.position), -e.rotation).x;
  const left = from < (block[0] + block[1]) / 2;
  // The line meets the first line of the text on the left and the last one on the right, at half the height of a capital.
  const row = left ? 0 : lines.length - 1;
  const own = span(textWidth(lines[row], h, e.style) * wf);
  const end = { x: left ? own[0] - 0.5 * h : own[1] + 0.5 * h, y: 0.36 * h - row * LINE_HEIGHT * h };
  const place = (p: Vec2) => add(e.position, rotate(p, e.rotation));
  // Without a corner of its own the line gets a short level piece next to the text.
  const shoulder = points.length === 1 ? [place({ x: end.x + (left ? -1.5 : 1.5) * h, y: end.y })] : [];
  return [...points, ...shoulder, place(end)];
}

/** The line of a callout as a shape of its own, for everything that draws or exports lines. */
export function calloutLine(e: TextEntity, k: number): PolylineEntity | null {
  const points = calloutPath(e, k);
  if (!points.length) return null;
  return { id: e.id, layerId: e.layerId, kind: "polyline", points, closed: false, style: { ...e.style, startEnding: e.style?.startEnding ?? "arrow", fill: undefined } };
}

/** The text and its line after moving every point of the line with `f`. */
export const mapCallout = (e: Pick<TextEntity, "callout">, f: (p: Vec2) => Vec2): Pick<TextEntity, "callout"> => (e.callout ? { callout: { ...e.callout, points: e.callout.points.map(f) } } : {});
