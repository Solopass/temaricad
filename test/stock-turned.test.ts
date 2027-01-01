// With pieces that may be turned, both ways of one piece could be laid, so that more were placed than wanted.
import { expect, test } from "bun:test";
import { stockSheets } from "../src/kernel/stockSheets";
test("turned pieces are placed as often as wanted, never more", () => {
  let bad = 0, short = 0;
  let seed = 7; const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let r = 0; r < 300; r++) {
    const pieces = Array.from({ length: 1 + rnd(7) }, () => ({ width: 200 + rnd(2000), height: 200 + rnd(1300), count: 1 + rnd(5) }));
    const s = stockSheets(pieces, { width: 4978.4, height: 1574.8, gap: 6, margin: 0, lay: "any" }, 500);
    const got = pieces.map(() => 0);
    for (const l of s.layouts) for (const p of l.places) { if (p.piece === undefined) bad++; else got[p.piece] += l.times; }
    pieces.forEach((p, i) => { if (!s.tooLarge.some((q) => q.piece === i) && got[i] !== p.count) short++; });
    expect(s.sheets).toBe(s.layouts.reduce((k, l) => k + l.times, 0));
  }
  expect([bad, short]).toEqual([0, 0]);
});
