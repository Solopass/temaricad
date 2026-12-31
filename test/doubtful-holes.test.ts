// Holes that are to be compared with the sheet before anyone drills. Invented panels only.
import { expect, test } from "bun:test";
import { doubtfulHoles, type PanelPart } from "../src/state/panelParts";
import { brief } from "../src/agent/cutTools";

/** A panel 1600 wide with holes this far from its left and right edge. */
const part = (mark: string, left: number, right: number): PanelPart => ({
  mark, width: 1600, height: 600, panel: { holes: [] } as unknown as PanelPart["panel"],
  rings: [[{ x: 0, y: 0 }, { x: 1600, y: 0 }, { x: 1600, y: 600 }, { x: 0, y: 600 }]],
  holes: [left, 1600 - right].flatMap((x) => [50, 550].map((y) => ({ c: { x, y }, d: 8, fixed: false }))),
});
const even = ["A", "B", "C", "D", "E", "F", "G", "H"].map((m) => part(m, 50, 50));

test("a pattern that sits to one side, unlike the rest, is named", () => {
  expect(doubtfulHoles([...even, part("M-1", 46.6, 55)])).toEqual(["M-1"]);
});

test("holes meant to differ from side to side are not", () => {
  expect(doubtfulHoles([...even, part("M-2", 50, 80)])).toEqual([]);
  expect(doubtfulHoles([part("A", 46, 55), part("B", 46, 55), part("C", 50, 50)])).toEqual([]);
});

test("a long line is cut at a word", () => {
  expect(brief("one two three", 40)).toBe("one two three");
  expect(brief("one two, three four", 10)).toBe("one two …");
});
