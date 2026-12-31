// `tcad job sheet.pdf --holes`: panels without holes get them by the pattern of the others, with every file and question. Invented sheets only.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { edgesArg, holeSizes } from "../src/state/jobFile";
import { run } from "../src/cli/run";
import { marksIn } from "../src/state/holeJob";
import { wall } from "./holeSheets";
import { Sheet, pdfOf } from "./sheets";

setDefaultTimeout(60_000);
const dir = mkdtempSync(join(tmpdir(), "tcad-hole-job-"));
afterAll(() => rmSync(dir, { recursive: true }));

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
  // How thick they are decides how far holes may stand apart, so a tick without the amount settles nothing.
  expect(job([out, "--answered", String(no)]).questions).toContain("How thick");
  appendFileSync(join(out, "Drawing.tcad"), "\n");
  const again = job([out, "--edges", "K-9: bottom=4", "--leave", "K-11", "--thickness", "3/8"]);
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

test("summary says nothing was found when all questions are answered", () => {
  const pdf = join(dir, "all-answered.pdf");
  const out = join(dir, "all-answered");
  writeFileSync(pdf, wall());
  const first = job([pdf, "--out", out, "--holes", "all", "--thickness", "3/8"]);
  const nums = [...first.questions.matchAll(/^(\d+)\. /gm)].map((m) => m[1]);
  expect(nums.length).toBeGreaterThan(0);
  job([out, "--answered", nums.join(",")]);
  const summary = readFileSync(join(out, "Read this first.txt"), "utf8");
  expect(summary).toContain("TO ASK: nothing was found.");
  expect(summary).not.toContain("TO ASK: 0 question");
});

test("clearing a detected hole size with unknown keeps cutting files off and asks for it", () => {
  expect(holeSizes("black=unknown, blue=7/32")).toEqual({ black: 0, blue: (7 / 32) * 25.4 });
  const pdf = join(dir, "clear-size.pdf");
  const out = join(dir, "clear-size");
  writeFileSync(pdf, wall());
  const d = job([pdf, "--out", out, "--holes", "K-9", "--hole-size", "black=unknown"]);
  expect(d.questions).toContain("how wide the holes are that its black dots stand for");
  expect(d.files).not.toContain("Cutting files.zip");
});

test("a panel on a slope gets its holes along its own edges", () => {
  // Apart from the wall: 60" along a slope of 1 in 5, its ends plumb, 24" high square to the slope.
  const rise = 0.2;
  const k = 1 / Math.hypot(1, rise);
  const [run_, ends] = [60 * k, 24 / k];
  const pdf = join(dir, "slope.pdf");
  const out = join(dir, "slope");
  writeFileSync(pdf, wall("FIXED HOLE", (s) => { s.poly([[300, 0], [300 + run_, run_ * rise], [300 + run_, run_ * rise + ends], [300, ends]]).text([300 + run_ / 2, (run_ * rise + ends) / 2], "K-15"); }));
  const d = job([pdf, "--out", out, "--holes", "K-15", "--edges", "sides=2, top=2, bottom=3", "--hole-size", "black=5/16, blue=7/32", "--thickness", "3/8"]);
  expect(d.panels).toEqual([expect.objectContaining({ panel: "K-15", columns: 3, across: '2" + 2 @ 28" + 2"', down: '2" + 19" + 3"' })]);
  expect(d.panels[0].size).toBe('60" x 24"');
  const kept = JSON.parse(readFileSync(join(out, "job.json"), "utf8"));
  expect(JSON.stringify(kept)).toContain('"K-15"');
  const read = readFileSync(join(out, "Read this first.txt"), "utf8");
  expect(read).toContain("K-15 stands at an angle. Its dimensions run along its own edges");
  expect(read).not.toMatch(/too near the edge|over its edge/);
  const files = unzipSync(new Uint8Array(readFileSync(join(out, "Cutting files.zip"))));
  expect(Object.keys(files).filter((f) => f.endsWith(".dxf")).map((f) => /K-\d+/.exec(f)![0])).toEqual(["K-15"]);
  // Run again, nothing moves.
  expect(job([out]).changes).toEqual([]);
});

test("hole job forwards hardware and notches out into summary edge counts", () => {
  const pdf = join(dir, "hw.pdf");
  const out = join(dir, "hw");
  writeFileSync(pdf, wall("FIXED HOLE"));
  job([pdf, "--out", out, "--holes", "K-12", "--hole-size", "black=5/16, blue=7/32", "--thickness", "3/8", "--profile", "left,right", "--notches", "out"]);
  const read = readFileSync(join(out, "Read this first.txt"), "utf8");
  expect(read).toContain("EDGES AND HARDWARE");
  expect(read).toContain("Notches left out of edge/profile counts (--notches out).");
});
