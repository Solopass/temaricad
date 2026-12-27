// Panels that a sheet shows only as an outline: drawn with the line that the panels of a color have, right beside one of them,
// but not filled in. Often the drafter forgot the color, so whoever gave the job has to say. They are never counted by themselves.
import { type Box, colorIn, outlinesOn, textBox } from "../kernel/colorFaces";
import { panelAt } from "../kernel/cutFixes";
import { joinTexts } from "../kernel/sheetDims";
import type { SheetText } from "../kernel/sheetPage";
import type { Vec2 } from "../kernel/vec";
import type { CutPage } from "./cutList";

export interface OutlinedPanel {
  /** "page:x,y", its middle, as corrections name a panel. */
  key: string;
  page: number;
  ring: Vec2[];
  box: Box;
  /** As drawn, mm. */
  width: number;
  height: number;
  /** The keys of the counted panels it lies beside, or that the outlines beside it do. */
  beside: string[];
}
interface Known {
  key: string;
  box: Box;
  /** Left out, so that only its place is taken. */
  out: boolean;
}

/** Narrower than this is a joint, a trim or a line, mm. Our own choice, as are the next ones. */
const LEAST = 50;
/** With fewer panels than this drawn as closed outlines the page doesn't tell what line they have. */
const TELLING = 5;
/** Paler than this is paper. */
const PAPER = 244;

const wide = (b: Box) => b.maxX - b.minX;
const high = (b: Box) => b.maxY - b.minY;
const area = (b: Box) => wide(b) * high(b);
const common = (a: Box, b: Box) => Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX)) * Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY));
const equal = (a: Box, b: Box, by: number) => (["minX", "maxX", "minY", "maxY"] as const).every((e) => Math.abs(a[e] - b[e]) < by);

/** Whether `b` lies along one side of `a`, over at least half of that side. */
function besides(a: Box, b: Box, gap: number): boolean {
  const [x, y] = [Math.max(a.minX - b.maxX, b.minX - a.maxX), Math.max(a.minY - b.maxY, b.minY - a.maxY)];
  return (Math.abs(x) < gap && -y > 0.5 * high(a)) || (Math.abs(y) < gap && -x > 0.5 * wide(a));
}

/** `K`: mm of the building for a point of paper. `joint`: between panels, in points. `known`: every piece of the page that was found. */
export function outlinedPanels(p: CutPage, K: number, joint: number, known: Known[], texts: SheetText[] = joinTexts(p.sheet.texts)): OutlinedPanel[] {
  const used = known.filter((q) => !q.out);
  if (used.length < TELLING) return [];
  const all = outlinesOn(p.sheet, { least: LEAST / K, most: 6500 / K }).filter((o) => !o.picture && o.line !== null);
  // ---- The line that the counted panels are drawn with ----
  const lines = new Map<string, number>();
  let told = 0;
  for (const q of used) {
    const mine = new Set(all.filter((o) => equal(o.box, q.box, 0.15)).map((o) => o.line!));
    if (mine.size) told++;
    for (const l of mine) lines.set(l, (lines.get(l) ?? 0) + 1);
  }
  if (told < Math.max(TELLING, 0.5 * used.length)) return [];
  const own = new Set([...lines].filter(([, c]) => c > 0.5 * told).map(([l]) => l));
  const most = [Math.max(...used.map((q) => Math.min(wide(q.box), high(q.box)))), Math.max(...used.map((q) => Math.max(wide(q.box), high(q.box))))].map((v) => 1.1 * v);
  const drawn = all.filter((o, i) => own.has(o.line!) && !all.slice(0, i).some((q) => own.has(q.line!) && equal(q.box, o.box, 0.5)));
  const gap = Math.max(1, 2 * joint + 0.6);
  const could = drawn.filter((o) => {
    const { box } = o;
    if (Math.min(wide(box), high(box)) > most[0] || Math.max(wide(box), high(box)) > most[1]) return false;
    if (known.some((q) => common(q.box, box) > 0.05 * Math.min(area(q.box), area(box)))) return false;
    // A box around words is a label, and one around other outlines a frame: a window, a door.
    if (texts.some((t) => common(textBox(t), box) > 0.2 * area(box)) || drawn.some((q) => q !== o && area(q.box) < 0.9 * area(box) && common(q.box, box) > 0.9 * area(q.box))) return false;
    // White under the bubble of a detail says nothing about what is beneath it.
    if (p.sheet.dots.some((d) => d.r > 4 && common({ minX: d.c.x - d.r, maxX: d.c.x + d.r, minY: d.c.y - d.r, maxY: d.c.y + d.r }, box) > 0.3 * area(box))) return false;
    const fill = p.sheet.shapes[o.no]?.fill;
    const seen = !fill || fill === "#ffffff" ? colorIn(p.look, o.pts, p.sheet) : null;
    return !!seen && seen.rgb.every((v) => v >= PAPER);
  });
  // Those beside a counted panel, then those beside them: a whole corner of a wall can lack its color.
  const out: OutlinedPanel[] = [];
  let near = used.map((q) => ({ box: q.box, keys: [q.key] }));
  for (let left = could; left.length; ) {
    const now = left.flatMap((o) => { const keys = [...new Set(near.filter((q) => besides(o.box, q.box, gap)).flatMap((q) => q.keys))]; return keys.length ? [{ o, box: o.box, keys }] : []; });
    if (!now.length) break;
    for (const { o, box, keys } of now) out.push({ key: panelAt(p.page, { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 }), page: p.page, ring: o.pts, box, width: wide(box) * K, height: high(box) * K, beside: keys });
    left = left.filter((o) => !now.some((q) => q.o === o));
    near = now;
  }
  return out;
}
