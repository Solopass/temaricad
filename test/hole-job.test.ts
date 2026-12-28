// `tcad job sheet.pdf --holes`: panels without holes get them by the pattern of the others, with every file and question. Invented sheets only.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { edgesArg } from "../src/state/jobFile";
import { run } from "../src/cli/run";
import { marksIn } from "../src/state/holeJob";
import { Sheet, pdfOf } from "./sheets";

setDefaultTimeout(60_000);
const dir = mkdtempSync(join(tmpdir(), "tcad-hole-job-"));
afterAll(() => rmSync(dir, { recursive: true }));

/** Holes 2" from the sides, `low` and `high` from the bottom and the top; the fixed one is in the middle column of the top row. */
const drill = (s: Sheet, x: number, y: number, w: number, h: number, cols: number, low = 2.5, high = 2.5) => {
  for (let i = 0; i < cols; i++) for (const Y of [y + low, y + h - high]) s.dot([x + 2 + (i * (w - 4)) / (cols - 1), Y], 1.2, i === (cols - 1) >> 1 && Y > y + h / 2 ? "0 0 1" : "0 0 0");
};
/**
 * A wall of two rows with a window between its parts. Holes stand 3" from the foot of the wall, 2" beneath the window and
 * 2 1/2" from joints. K-1 to K-8 have theirs, K-9 to K-14 have none: K-13 is a strip, and K-14 says so.
 */
function wall(words = "FIXED HOLE") {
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
  return pdfOf(s);
}
const job = (args: string[]) => {
  const r = run(["job", ...args]);
  const out = JSON.parse(r.stdout.trim().split("\n").at(-1)!);
  if (!out.ok) throw new Error(out.error.message);
  return out.data;
};

test("a range means the numbers of the sheet that lie in it, and a wrong end is told", () => {
  const on = ["K-1", "K-2", "K-2A", "K-3", "K-10", "M-2"];
  expect(marksIn(["K-2 to K-3"], on)).toEqual(["K-2", "K-2A", "K-3"]);
  expect(marksIn(["k2 - K-2A, M-2"], on)).toEqual(["K-2", "K-2A", "M-2"]);
  expect(() => marksIn(["K-2 to K-31"], on)).toThrow("There is no panel K-31");
  expect(() => marksIn(["K-2 to M-2"], on)).toThrow("not numbers of one row");
});

test("distances are read as inches, for all panels or for some", () => {
  expect(edgesArg("sides=2, top=2 1/2; K-1, K-2: bottom=80mm")).toEqual([{ edges: { left: 50.8, right: 50.8, top: 63.5 } }, { for: ["K-1", "K-2"], edges: { bottom: 80 } }]);
  expect(() => edgesArg("above=2")).toThrow("must be like");
});

test("each kind of edge gets the distance it has on the drilled panels, and all files come from one run", () => {
  const pdf = join(dir, "wall.pdf");
  const out = join(dir, "holes");
  writeFileSync(pdf, wall());
  expect(() => job([pdf, "--out", out, "--holes", "K-9 to K-99"])).toThrow("There is no panel K-99 on this page. Without holes are: K-9, K-10, K-11, K-12 and K-13");
  expect(existsSync(out)).toBe(false);
  const d = job([pdf, "--out", out, "--holes", "all"]);
  const down = Object.fromEntries(d.panels.map((p: { panel: string; down: string }) => [p.panel, p.down]));
  expect(down).toEqual({ "K-9": '2 1/2" + 19 1/2" + 3"', "K-10": '2" + 20 1/2" + 2 1/2"', "K-11": '2 1/2" + 19" + 2 1/2"', "K-12": '2 1/2" + 19" + 2 1/2"' });
  expect(d.panels.map((p: { columns: number; across: string }) => `${p.columns}: ${p.across}`)).toEqual(Array(4).fill('3: 2" + 2 @ 27" + 2"'));
  expect(d.withoutHoles).toEqual(["K-13"]);
  expect(d.questions).toMatch(/K-13 is a strip with no room for two lines of holes\. Does it get holes, and where\? I left it without\./);
  expect(d.questions).toContain("How thick are the panels?");
  expect(readdirSync(out).sort()).toEqual(["Cutting files.zip", "Drawing.tcad", "Hole list.xlsx", "Questions marked.pdf", "Questions to send.txt", "Read this first.txt", "job.json", "wall with holes.pdf"]);
  const files = Object.keys(unzipSync(new Uint8Array(readFileSync(join(out, "Cutting files.zip")))));
  expect(files.filter((f) => f.endsWith(".dxf")).map((f) => /K-\d+/.exec(f)![0]).sort()).toEqual(["K-10", "K-11", "K-12", "K-9"]);
  const list = unzipSync(new Uint8Array(readFileSync(join(out, "Hole list.xlsx"))));
  expect(Object.values(list).map((x) => strFromU8(x)).join("")).toContain("K-12");
  expect(readFileSync(join(out, "Read this first.txt"), "utf8")).toMatch(/24 holes on 4 panels: K-9, K-10, K-11 and K-12\.[\s\S]*the foot of a wall: 3" \(2 of 2 panels/);

  // ---- After an answer ----
  const no = Number(/^(\d+)\. How thick/m.exec(d.questions)![1]);
  appendFileSync(join(out, "Drawing.tcad"), "\n");
  const again = job([out, "--edges", "K-9: bottom=4", "--leave", "K-11", "--answered", String(no)]);
  expect(again.changes).toEqual(["K-9: 3 holes moved.", "K-11: no holes any more."]);
  expect(again.questions).not.toContain("How thick");
  expect(again.kept).toContain("Drawing changed by hand.tcad");
  expect(existsSync(join(out, "Drawing changed by hand.tcad"))).toBe(true);
  // Nothing new, nothing changed.
  expect(job([out]).changes).toEqual([]);
});

test("without the width of the holes there are no cutting files, and it is asked", () => {
  const pdf = join(dir, "bare.pdf");
  const out = join(dir, "bare");
  writeFileSync(pdf, wall(""));
  const d = job([pdf, "--out", out, "--holes", "K-9 to K-12"]);
  expect(d.questions).toContain("how wide the holes are that its black and blue dots stand for");
  expect(d.files).not.toContain("Cutting files.zip");
  const again = job([out, "--hole-size", "black=5/16, blue=7/32"]);
  expect(again.questions).not.toContain("how wide the holes");
  expect(again.files).toContain("Cutting files.zip");
});

test("a note about the fixed hole that the drilled panels don't follow is asked", () => {
  const pdf = join(dir, "note.pdf");
  writeFileSync(pdf, wall("FIXED HOLE AT CENTER OF PANEL"));
  // With two rows the top one is as near to the middle as any.
  expect(job([pdf, "--out", join(dir, "note"), "--holes", "K-9"]).questions).not.toContain("about the fixed hole");
  const tall = new Sheet(48).text([200, -60], `SCALE: 1/4" = 1'-0"`).dot([400, 260], 3).text([445, 260], '5/16" SLIDING HOLE').dot([400, 200], 3, "0 0 1").text([418, 207], '7/32" FIXED HOLE').text([424, 193], "AT TOP CENTER");
  for (let i = 0; i < 4; i++) {
    tall.rect(i * 60.5, 0, 60, 60).text([i * 60.5 + 30, 40], `K-${i + 1}`);
    if (i < 3) for (const x of [2, 30, 58]) for (const y of [2.5, 30, 57.5]) tall.dot([i * 60.5 + x, y], 1.2, x === 30 && y === 30 ? "0 0 1" : "0 0 0");
  }
  tall.dim(0, 60, -14, '60"').dim(60.5, 120.5, -14, '60"').dim(0, 60, -14, '60"', true);
  writeFileSync(pdf, pdfOf(tall));
  const d = job([pdf, "--out", join(dir, "tall"), "--holes", "all"]);
  expect(d.questions).toMatch(/The sheet says about the fixed hole: ".*TOP CENTER".*it is in a lower row\. I followed the drilled panels on K-4\. Which one is right\?/);
  expect(() => job([pdf, "--out", join(dir, "both"), "--holes", "all", "--fold", '1"'])).toThrow("a job of their own");
});
