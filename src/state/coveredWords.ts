// Words of the PDF page behind the drawing that lie where a new hole goes. A panel number can stand anywhere on its panel,
// so it moves aside. Any other word may belong to the very place it stands at, so it stays and the person is told.
import type { HeldWord } from "../io/pdfMoveText";
import type { OpenPage, WordMove } from "../io/pdfStamp";
import { dimStyleOf } from "../kernel/dimensions";
import { MARK } from "../kernel/panelNumber";
import { depthIn } from "../kernel/panelShape";
import type { PrimContext } from "../kernel/prims";
import type { BBox, CadDocument, CircleEntity } from "../kernel/types";
import { printedAt } from "../kernel/underlay";
import { unpackLines } from "../kernel/underlayLines";
import type { Vec2 } from "../kernel/vec";
import { thingsOn, through } from "./holeDims";
import { type HolePanel, findHoles } from "./panelHoles";

// Paper mm, our own choices.
/** Free room around a number at its new place. */
const CLEAR = 0.6;
/** How far a number may go. */
const FARTHEST = 40;
const STEP = 0.5;

export interface CoveredWord {
  /** Null for drawings that don't know it: their panels were read before the words were kept. */
  text: string | null;
  /** The panel it stands on. */
  panel: string | null;
}
export interface MovedNumber {
  panel: string;
  /** How far, model mm. */
  by: Vec2;
}
export interface CoveredWords {
  moves: WordMove[];
  moved: MovedNumber[];
  /** Words that stay under a hole. */
  covered: CoveredWord[];
}

const middle = (b: BBox): Vec2 => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
const has = (b: BBox, p: Vec2) => p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY;
const grown = (b: BBox, d: number): BBox => ({ minX: b.minX - d, minY: b.minY - d, maxX: b.maxX + d, maxY: b.maxY + d });
const moved = (b: BBox, d: Vec2): BBox => ({ minX: b.minX + d.x, minY: b.minY + d.y, maxX: b.maxX + d.x, maxY: b.maxY + d.y });
const plain = (s: string) => s.replace(/\s+/g, "").toUpperCase();

/**
 * `doc`: with what was read from the page. `holes`: the new ones, `r` as large as they are drawn. `corner`: where the lower
 * left corner of the page lies, `mm`: model mm per point of the page.
 */
export function coveredWords(doc: CadDocument, ctx: PrimContext, page: OpenPage, holes: { c: CircleEntity; r: number }[], corner: Vec2, mm: number, keep: boolean): CoveredWords {
  const out: CoveredWords = { moves: [], moved: [], covered: [] };
  const u = doc.underlay!;
  if (!u.words || !holes.length) return out;
  // Both in points of the page, for its operators, and on the drawing.
  const boxes = unpackLines(u.words).map(({ pts: [a, b] }): BBox => {
    const k = (u.paper! * 72) / 25.4;
    return { minX: Math.min(a.x, b.x) * k, maxX: Math.max(a.x, b.x) * k, minY: page.height - Math.max(a.y, b.y) * k, maxY: page.height - Math.min(a.y, b.y) * k };
  });
  const texts = u.wordTexts?.length === boxes.length ? u.wordTexts : null;
  const here = (b: BBox): BBox => ({ minX: corner.x + b.minX * mm, minY: corner.y + b.minY * mm, maxX: corner.x + b.maxX * mm, maxY: corner.y + b.maxY * mm });

  const hit = boxes.flatMap((word, i) => {
    const b = here(word);
    // The letters themselves are lower than their line.
    const t = grown(b, -0.14 * Math.min(b.maxX - b.minX, b.maxY - b.minY));
    const over = holes.some(({ c, r }) => Math.hypot(c.center.x - Math.max(t.minX, Math.min(t.maxX, c.center.x)), c.center.y - Math.max(t.minY, Math.min(t.maxY, c.center.y))) < r);
    return over ? [{ word, box: b, text: texts?.[i].trim() ?? null }] : [];
  });
  if (!hit.length) return out;

  const found = findHoles(doc, ctx);
  const on = (p: Vec2) => found.panels.filter((x) => has(x.box, p) && depthIn(x.rings, p) > 0).sort((a, b) => (a.box.maxX - a.box.minX) * (a.box.maxY - a.box.minY) - (b.box.maxX - b.box.minX) * (b.box.maxY - b.box.minY))[0];
  const k = printedAt(u)!;
  // The outline of a panel hardly larger than its number is no box of the number, and what is no outline is one.
  const [slack, same] = [2 * mm, (a: BBox, b: BBox) => (["minX", "minY", "maxX", "maxY"] as const).every((v) => Math.abs(a[v] - b[v]) < slack)];
  const frames = (held: HeldWord) => {
    const whole = grown(here(held.box), slack);
    return found.panels.some((p) => p.box.minX > whole.minX && p.box.minY > whole.minY && p.box.maxX < whole.maxX && p.box.maxY < whole.maxY) || held.loose.some((b) => !found.panels.some((p) => same(p.box, here(b))));
  };
  const movable: { panel: HolePanel; held: HeldWord; box: BBox }[] = [];
  for (const { word, box, text } of hit) {
    const panel = on(middle(box));
    const held = !keep && text && panel?.mark && MARK.test(text) && plain(text) === plain(panel.mark) ? page.hold(word, boxes) : null;
    if (held && !frames(held)) movable.push({ panel, held, box });
    else out.covered.push({ text, panel: panel?.mark ?? null });
  }
  if (!movable.length) return out;

  const near = movable.map((m) => m.box).reduce((a, b) => ({ minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) }));
  const things = thingsOn(doc, ctx, found, new Set(), grown(near, (FARTHEST + 5) * k), k, dimStyleOf(doc));
  const wide = Math.max(...holes.map((h) => h.r));
  const spots: Vec2[] = [];
  for (let x = -FARTHEST; x <= FARTHEST; x += STEP) for (let y = -FARTHEST; y <= FARTHEST; y += STEP) if (x || y) spots.push({ x: x * k, y: y * k });
  spots.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));
  for (const { panel, held, box } of movable) {
    const whole = here(held.box);
    const room = here(held.room);
    const own = grown(whole, 0.3 * k);
    const corners = (b: BBox): Vec2[] => [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY }];
    // The number of a narrow panel reaches over its edges. It can only slide along them, over the same lines and panels.
    const under = corners(whole).map(on);
    const sticks = under.some((p) => p !== panel);
    const crossed = new Set(sticks ? things.search(whole).filter((t) => t.is === "line" && through(t.a!, t.b!, whole)) : []);
    const spot = spots.find((d) => {
      if (sticks && ((d.x && d.y) || on(middle(moved(box, d))) !== panel)) return false;
      const to = moved(whole, d);
      if (to.minX < room.minX || to.minY < room.minY || to.maxX > room.maxX || to.maxY > room.maxY) return false;
      if (corners(to).some((p, i) => on(p) !== under[i])) return false;
      const free = grown(to, CLEAR * k);
      if (holes.some(({ c }) => has(grown(to, wide + CLEAR * k), c.center))) return false;
      // What belongs to the number itself goes along with it.
      return things.search(free).every((t) => (t.is === "words" ? has(box, middle(t)) : t.is === "line" && (crossed.has(t) || (has(own, t.a!) && has(own, t.b!)) || !through(t.a!, t.b!, free))));
    });
    if (!spot) {
      out.covered.push({ text: panel.mark, panel: panel.mark });
      continue;
    }
    out.moves.push({ word: held, by: { x: spot.x / mm, y: spot.y / mm } });
    out.moved.push({ panel: panel.mark!, by: spot });
    things.insert({ is: "words", ...moved(whole, spot) });
  }
  return out;
}
