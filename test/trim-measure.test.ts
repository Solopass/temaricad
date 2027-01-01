// Runs measured on a PDF: the lengths, what is kept in the job, and the files. Invented sizes only.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { routeCall } from "../bridge/route";
import { type AgentHost, runAgentTool } from "../src/agent/tools";
import { unzipSync, strFromU8 } from "fflate";
import { pdfPrint } from "../src/io/pdfStamp";
import { applyMark, measured, riseFactor, snapOn, type TrimMark } from "../src/kernel/trimMeasure";
import { computeTrim } from "../src/kernel/trim";
import { jobFileText, readJobFile, readJobZip } from "../src/state/jobFile";
import { estimate, exampleTrim, trimFiles, trimQuestions, trimZip } from "../src/state/trimJob";
import { MARKED_RUNS_FILE } from "../src/state/trimMarks";
import { pdfOf } from "./sheets";

// The agent's tool, through the bridge as an AI calls it.
async function agentFolder() {
  const dir = mkdtempSync(join(tmpdir(), "agent-trim-"));
  const host: AgentHost = { confirm: async () => false, zoomFit: () => {}, renderPng: async () => ({ png: new Uint8Array(), bbox: null }) };
  const wire = (v: unknown) => JSON.parse(JSON.stringify(v));
  return {
    call: async (args: object) => JSON.parse((await routeCall({ call: async (n, a) => wire(await runAgentTool(n, wire(a), host)) }, dir, "run_trim_job", args)).text),
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}

// 1/8" = 1'-0" is 96: 72 points are an inch of paper, so 8 feet.
const mark = (part: Partial<TrimMark> = {}): TrimMark => ({ page: 1, ends: [[100, 200], [280, 200]], scale: 96, ...part });

describe("measuring trim runs", () => {
  test("a length, joints from either end of the clicking, and a rise", () => {
    expect(measured(mark()).length).toBeCloseTo(20 * 304.8, 3);
    const m = measured(mark({ joints: [[208, 201], [172, 199]] }));
    expect(m.joints.map((j) => +(j / 304.8).toFixed(3))).toEqual([8, 12]);
    expect(riseFactor("6:12")).toBeCloseTo(Math.sqrt(1.25), 9);
    expect(riseFactor("6")).toBeCloseTo(riseFactor("6/12"), 9);
    expect(() => riseFactor("steep")).toThrow("rise");
  });
  test("is written into the run like a typed length, and a typed one stays", () => {
    const run = { building: "Main", name: "North", profile: "Cornice", length: "" };
    const got = applyMark(run, mark({ joints: [[172, 200]] }), "in");
    const job = exampleTrim();
    job.trim.runs = [got];
    const out = computeTrim(job.trim, {});
    expect(out.problems).toEqual([]);
    expect(out.runs[0].length).toBeCloseTo(20 * 304.8, 3);
    expect(out.runs[0].panels).toHaveLength(2);
    const typed = applyMark({ ...got, length: "21'" }, { ...got.at!, typed: true, scale: 48 }, "in");
    expect(typed.length).toBe("21'");
    expect(applyMark(typed, typed.at!, "in", true).length).not.toBe("21'");
  });
  test("a click takes a corner, then a crossing, then a spot on a line", () => {
    const lines = [{ pts: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }, { pts: [{ x: 50, y: -20 }, { x: 50, y: 20 }] }];
    expect(snapOn(lines, { x: 98, y: 3 }, 6)).toEqual({ x: 100, y: 0 });
    expect(snapOn(lines, { x: 52, y: 2 }, 6)).toEqual({ x: 50, y: 0 });
    expect(snapOn(lines, { x: 20, y: 4 }, 6)).toEqual({ x: 20, y: 0 });
    expect(snapOn(lines, { x: 20, y: 40 }, 6)).toEqual({ x: 20, y: 40 });
  });
  test("the ZIP keeps the PDF and shows the runs on it; a typed over length is pointed out", () => {
    const bytes = pdfOf("North elevation", "Second page");
    const job = exampleTrim();
    job.pdf = "drawings.pdf";
    job.trim.print = pdfPrint(bytes);
    job.trim.runs = [applyMark(job.trim.runs[0], mark(), "in", true)];
    const e = estimate(job);
    const run = trimFiles(job, e, null, bytes);
    expect(run.files.map((f) => f.name)).toContain(MARKED_RUNS_FILE);
    const zip = trimZip(run, { name: "drawings.pdf", bytes });
    const files = unzipSync(zip);
    expect(files["drawings.pdf"].length).toBe(bytes.length);
    const back = readJobZip(zip, "job.zip");
    expect(back.pdf?.name).toBe("drawings.pdf");
    expect(back.job.trim!.runs[0].at).toEqual(job.trim.runs[0].at);
    expect(strFromU8(files[MARKED_RUNS_FILE]).startsWith("%PDF")).toBe(true);
    expect(() => readJobZip(trimZip(run, { name: "drawings.pdf", bytes: pdfOf("Another") }), "job.zip")).toThrow("measured on");
    job.trim.runs[0] = { ...job.trim.runs[0], length: "25'", at: { ...job.trim.runs[0].at!, typed: true } };
    const looks = trimQuestions(job, estimate(job), null).filter((q) => !q.ask).map((q) => q.text).join("\n");
    expect(looks).toContain("was measured on page 1");
    expect(looks).toContain("check one written dimension");
  });
  test("damaged points are refused", () => {
    const job = exampleTrim();
    job.trim.runs[0].at = { page: 1, ends: [[1, 2]] as never, scale: 96 };
    expect(() => readJobFile(jobFileText(job))).toThrow("measured points");
  });
});

describe("run_trim_job", () => {
  test("writes the folder from what the AI read, keeps rules to the user's words, and goes on with it", async () => {
    const { call, close } = await agentFolder();
    const first = { asked: "Estimate the cornice with 2 inch folds", name: "Cornice", units: "in", joint: "3/4 in", longest: "10 ft", buildings: [{ name: "Main" }], profiles: [{ name: "Cornice", pieces: [{ face: "14" }] }], runs: [{ building: "Main", name: "North", ref: "page 1", profile: "Cornice", length: "20 ft", ends: ["end", "end"] }], fold: "2 in", unread: ["the south side"], folder: "trim" };
    await expect(call({ ...first, sheet: "62 x 196 in" })).rejects.toThrow("does not stand in asked");
    const done = await call(first);
    expect(done.files).toContain("Cornice estimate.xlsx");
    expect(JSON.stringify(done.lookAt)).toContain("the south side");
    const again = await call({ asked: "Sheets are 62 x 196 inches", sheet: "62 x 196 in", folder: "trim" });
    expect(JSON.stringify(again.numbers)).toContain("Full sheets");
    close();
  });
});
