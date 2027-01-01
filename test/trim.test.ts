import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { run } from "../src/cli/run";
import { computeTrim, type TrimTyped } from "../src/kernel/trim";
import { stockOf } from "../src/state/cutStock";
import { isTrimJob, jobFileText, readJobFile, readJobZip } from "../src/state/jobFile";
import { estimate, exampleTrim, listsOf, sheetPlan, sheetsOf, trimFiles, trimQuestions, trimZip, type TrimJobFile } from "../src/state/trimJob";

const IN = 25.4;
const close = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(0.006);
const with_ = (part: Partial<TrimTyped>): TrimJobFile => {
  const job = exampleTrim();
  return { ...job, trim: { ...job.trim, ...part } };
};
const count = (job: TrimJobFile) => {
  const e = estimate(job);
  const plan = sheetPlan(job, e);
  return { e, sheets: e.rules.stock ? sheetsOf(plan, listsOf(plan).map(stockOf), e.result.buildings.length) : null };
};
const dir = mkdtempSync(join(tmpdir(), "trim-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("folded trim", () => {
  test("the example, worked by hand", () => {
    const { e } = count(exampleTrim());
    const [b] = e.result.buildings;
    const run_ = e.result.runs[0];
    // Two lengths would do for 20 ft, but the mitred ends make them longer than 10 ft.
    expect(run_.panels.map((v) => +(v / IN).toFixed(3))).toEqual([79.5, 79.5, 81.5]);
    expect(b.totals.panels).toBe(6);
    close(b.totals.coverage, 36.74);
    close(b.totals.horizontal, 20);
    expect(b.totals.verticalNo).toBe(2);
    close(b.totals.vertical, 3.67);
    expect([b.totals.outsideEnds, b.totals.insideEnds]).toEqual([1, 1]);
    close(b.totals.outsideMitres + b.totals.insideMitres, 1.83);
    close(b.totals.edges, 91.17);
    close(b.totals.outside, 40.08);
    // 2" folds: the first top piece is cut 83 1/2 x 18.
    expect(b.sizes.some((s) => Math.abs(s.cutLength / IN - 83.5) < 0.01 && Math.abs(s.cutWidth / IN - 18) < 0.01)).toBe(true);
    expect(b.sizes.map((s) => s.id)).toEqual(["M-1", "M-2", "M-3", "M-4", "M-5"]);
  });

  test("with no joint and no set back, the edges add up", () => {
    const job = with_({ joint: "0", profiles: [{ name: "Cornice", pieces: [{ face: "14" }, { face: "8" }] }] });
    const t = computeTrim(job.trim).buildings[0].totals;
    close(t.edges, 2 * t.horizontal + 2 * t.vertical + 2 * (t.outsideMitres + t.insideMitres) + t.outside);
  });

  test("an open gap has outside edges on both sides of it", () => {
    const profiles = [{ ...exampleTrim().trim.profiles[0], between: ["open" as const] }];
    const t = count(with_({ profiles })).e.result.buildings[0].totals;
    expect(t.horizontal).toBe(0);
    close(t.open, 20);
    close(t.outside, (4 * 240.5) / 12);
  });

  test("a soffit", () => {
    const job = with_({ joint: "1/2", runs: [], soffits: [{ building: "Main", name: "Canopy", across: "24; 48; 24", deep: "30 x 2", joined: ["front", "left", "right"] }] });
    const t = count(job).e.result.buildings[0].totals;
    expect(t.panels).toBe(6);
    close(t.soffits, 40);
    close(t.coverage, 40);
    close(t.horizontal, (97 * 2) / 12);
    close(t.vertical, (60.5 * 4) / 12);
    expect(t.verticalNo).toBe(4);
    close(t.outside, 8);
    close(t.edges, 62);
  });

  test("a metric job", () => {
    const t = computeTrim({ units: "mm", joint: "20", longest: "3000", buildings: [{ name: "A" }], profiles: [{ name: "p", pieces: [{ face: "200+100" }] }], runs: [{ building: "A", name: "r", profile: "p", length: "6000" }] }).buildings[0].totals;
    expect(t.panels).toBe(2);
    close(t.coverage, 1.794);
    close(t.edges, 13.16);
    close(t.vertical, 0.3);
  });

  test("drawn panels, and what can't be counted", () => {
    const runs = (pieces: string, length = "20'") => with_({ joint: "1", runs: [{ building: "Main", name: "N", profile: "Cornice", length, pieces }] });
    expect(computeTrim(runs("60 x 3; rest").trim).runs[0].panels.map((v) => +(v / IN).toFixed(2))).toEqual([59.5, 59, 59, 59.5]);
    for (const bad of [runs("60; 60"), runs("rest; rest"), runs("300; rest"), runs("", "twenty")]) {
      const e = estimate(bad);
      expect(e.result.problems.length).toBeGreaterThan(0);
      expect(() => trimFiles(bad, e, null)).toThrow();
    }
  });

  test("what nobody said is asked, not assumed", () => {
    const job: TrimJobFile = { pdf: "", trim: { buildings: [{ name: "Main" }], profiles: [{ name: "p", pieces: [{ face: "10" }] }], runs: [{ building: "Main", name: "r", profile: "p", length: "30'" }] } };
    const { e, sheets } = count(job);
    expect(sheets).toBeNull();
    expect(e.result.buildings[0].totals.panels).toBe(1);
    const asked = trimQuestions(job, e, sheets).filter((q) => q.ask).map((q) => q.text).join("\n");
    for (const words of ["fold", "joint", "How long can one panel be", "full sheets", "color", "How do these runs end", "perimeter extrusion"]) expect(asked).toContain(words);
  });

  test("with no longest panel, it says what shorter ones would take", () => {
    const job = with_({ longest: undefined });
    const { e, sheets } = count(job);
    expect(sheets!.other).toBeDefined();
    expect(trimQuestions(job, e, sheets).some((q) => q.text.includes("two lengths fit on a sheet"))).toBe(true);
  });

  test("saved, opened and saved again, it is the same", () => {
    const job: TrimJobFile = { ...exampleTrim(), answered: ["What color is the trim, and does the finish have a direction? I counted it as one color."] };
    const { e, sheets } = count(job);
    const zip = trimZip(trimFiles(job, e, sheets));
    const back = readJobZip(zip, "job.zip");
    expect(isTrimJob(back.job)).toBe(true);
    expect(back.pdf).toBeNull();
    expect(jobFileText(back.job)).toBe(jobFileText(job));
    const names = Object.keys(unzipSync(zip)).sort();
    expect(names).toEqual(["Example cornice estimate.xlsx", "Questions to send.txt", "Read this first.txt", "Sheet layouts.pdf", "job.json"]);
    expect(strFromU8(unzipSync(zip)["Questions to send.txt"])).not.toContain("What color");
    expect(() => readJobFile('{"pdf":"","trim":{"runs":1}}')).toThrow('"trim" needs');
  });

  test("tcad trim writes the files, and tcad job says which command it is", () => {
    writeFileSync(join(dir, "job.json"), jobFileText(exampleTrim()));
    const r = JSON.parse(run(["trim", dir]).stdout);
    expect(r.ok).toBe(true);
    expect(r.data.buildings[0].panels).toBe(6);
    expect(readFileSync(join(dir, "Read this first.txt"), "utf8")).toContain("Measure every run on site");
    expect(run(["job", dir]).stdout).toContain("tcad trim");
  });
});
