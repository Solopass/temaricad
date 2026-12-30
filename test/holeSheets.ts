// An invented wall of panels on a PDF sheet: most have their holes, some have none.
import { Sheet, pdfOf } from "./sheets";

/** Holes 2" from the sides, `low` and `high` from the bottom and the top; the fixed one is in the middle column of the top row. */
const drill = (s: Sheet, x: number, y: number, w: number, h: number, cols: number, low = 2.5, high = 2.5) => {
  for (let i = 0; i < cols; i++) for (const Y of [y + low, y + h - high]) s.dot([x + 2 + (i * (w - 4)) / (cols - 1), Y], 1.2, i === (cols - 1) >> 1 && Y > y + h / 2 ? "0 0 1" : "0 0 0");
};
/**
 * A wall of two rows with a window between its parts. Holes stand 3" from the foot of the wall, 2" beneath the window and
 * 2 1/2" from joints. K-1 to K-8 have theirs, K-9 to K-14 have none: K-13 is a strip, and K-14 says so.
 */
export function wall(words = "FIXED HOLE", more: (s: Sheet) => void = () => {}) {
  const s = new Sheet(48).text([200, -60], `SCALE: 1/4" = 1'-0"`).text([980, -60], "E-1", 18);
  if (words) s.dot([400, 260], 3).text([445, 260], '5/16" SLIDING HOLE').dot([400, 240], 3, "0 0 1").text([425 + 1.4 * words.length, 240], `7/32" ${words}`);
  let no = 1;
  const put = (x: number, y: number, w: number, h: number, cols: number, low = 2.5, high = 2.5) => {
    s.rect(x, y, w, h).text([x + w / 2, y + h / 2], `K-${no++}`);
    if (cols) drill(s, x, y, w, h, cols, low, high);
  };
  // Drilled: two columns of panels, each 24" high at the foot, one above it, and one above the window with one beneath.
  for (const [x, w] of [[0, 60], [60.5, 40]] as const) {
    const cols = w > 50 ? 3 : 2;
    put(x, 0, w, 24, cols, 3);
    put(x, 24.5, w, 26, cols, 2.5, 2);
    put(x, 100, w, 24, cols);
    put(x, 124.5, w, 24, cols);
  }
  // Without holes, of other sizes.
  put(101, 0, 58, 25, 0);
  put(101, 25.5, 58, 25, 0);
  put(101, 100, 58, 24, 0);
  put(101, 124.5, 58, 24, 0);
  put(159.5, 0, 5.5, 25, 0);
  put(159.5, 25.5, 30, 25, 0);
  s.text([174.5, 32], "NO HOLES", 5);
  s.dim(0, 60, -14, '60"').dim(60.5, 100.5, -14, '40"').dim(101, 159, -14, '58"').dim(0, 24, -14, '24"', true);
  more(s);
  return pdfOf(s);
}
