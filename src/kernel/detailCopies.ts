// A panel drawn a second time on its own, as a detail: beside the wall, sometimes bigger. It would be counted and cut twice.
// The number on it tells: two panels can well have one number, but then both stand in a wall. One that stands apart from every
// other panel and repeats a number of one that doesn't is such a copy, as far as a program can tell. Whoever gave the job
// decides; nothing is left out here.

/** A panel by its number, its box in mm of the building. */
export interface NumberedBox {
  mark: string;
  page: number;
  box: { minX: number; minY: number; maxX: number; maxY: number };
}

/** Nothing closer than this, mm: joints between panels of a wall are far narrower. Our own choice, as are the next two. */
const APART = 300;
/** Sizes of one panel drawn twice differ by no more than this, mm. */
const SAME = 20;
/** A bigger drawing of it has both sides bigger by the same, to within this share. */
const RATIO = 0.03;

/** Each copy with the panel that it repeats, both as places in `all`. Panels without a number (mark "") only count as neighbors. */
export function detailCopies(all: NumberedBox[]): Map<number, number> {
  const near = (a: NumberedBox, b: NumberedBox) => a.page === b.page && a.box.minX < b.box.maxX + APART && a.box.maxX > b.box.minX - APART && a.box.minY < b.box.maxY + APART && a.box.maxY > b.box.minY - APART;
  const alone = all.map((a) => !all.some((b) => b !== a && near(a, b)));
  const size = (p: NumberedBox) => [p.box.maxX - p.box.minX, p.box.maxY - p.box.minY];
  const out = new Map<number, number>();
  all.forEach((copy, i) => {
    if (!alone[i] || !copy.mark) return;
    const [w, h] = size(copy);
    const of = all.findIndex((q, k) => {
      if (alone[k] || q.mark !== copy.mark) return false;
      const [x, y] = size(q);
      return (Math.abs(w - x) < SAME && Math.abs(h - y) < SAME) || (w / x > 1.2 && Math.abs(w / x / (h / y) - 1) < RATIO);
    });
    if (of >= 0) out.set(i, of);
  });
  return out;
}
